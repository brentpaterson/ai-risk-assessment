param(
    [string]$Model = "gemma2:9b",
    [int]$Port = 8000,
    [switch]$RequireEncryption,
    [switch]$SkipModelPull,
    [switch]$NoAutoStart
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$backendDir = Join-Path $repoRoot "backend"
$dataDir = Join-Path $backendDir "data"
$taskName = "AIRiskAssessmentBackend"
$firewallRuleName = "AI Risk Assessment Backend (TCP $Port)"

function Test-IsAdmin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Refresh-SessionPath {
    $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path = ($machinePath, $userPath | Where-Object { $_ }) -join ";"
}

function Find-Executable([string]$CommandName, [string[]]$CandidatePaths) {
    $cmd = Get-Command $CommandName -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($candidate in $CandidatePaths) {
        if ($candidate -and (Test-Path $candidate)) {
            return $candidate
        }
    }
    foreach ($pkgRoot in @(
        (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages"),
        "C:\Program Files\WinGet\Packages"
    )) {
        if (Test-Path $pkgRoot) {
            $match = Get-ChildItem -Path $pkgRoot -Filter "$CommandName.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($match) { return $match.FullName }
        }
    }
    return $null
}

function Get-PrimaryLanIp {
    try {
        $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object {
                $_.IPAddress -notlike "127.*" -and
                $_.IPAddress -notlike "169.254.*" -and
                $_.InterfaceAlias -notmatch "Loopback|vEthernet|WSL|VirtualBox|VMware"
            } |
            Sort-Object -Property InterfaceMetric
        if ($ips) {
            return ($ips | Select-Object -First 1).IPAddress
        }
    } catch {}

    try {
        $sock = New-Object System.Net.Sockets.Socket(
            [System.Net.Sockets.AddressFamily]::InterNetwork,
            [System.Net.Sockets.SocketType]::Dgram,
            [System.Net.Sockets.ProtocolType]::Udp
        )
        $sock.Connect("10.255.255.255", 1)
        $localIp = ([System.Net.IPEndPoint]$sock.LocalEndPoint).Address.ToString()
        $sock.Close()
        if ($localIp -and $localIp -notlike "127.*") { return $localIp }
    } catch {}

    return "localhost"
}

Write-Host "=== AI Risk Assessment - Server & Local LLM Setup ===" -ForegroundColor Cyan

# 1. Ensure uv is installed
$uvCandidates = @(
    (Join-Path $env:USERPROFILE ".local\bin\uv.exe"),
    (Join-Path $env:USERPROFILE ".cargo\bin\uv.exe"),
    (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\uv.exe"),
    "C:\Program Files\WinGet\Links\uv.exe"
)
$uvExe = Find-Executable "uv" $uvCandidates
if (-not $uvExe) {
    Write-Host "[1/6] Installing uv Python manager..." -ForegroundColor Yellow
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
        irm https://astral.sh/uv/install.ps1 | iex
    } catch {
        if (Get-Command winget -ErrorAction SilentlyContinue) {
            winget install --id astral-sh.uv -e --accept-package-agreements --accept-source-agreements
        }
    }
    Refresh-SessionPath
    $uvExe = Find-Executable "uv" $uvCandidates
    if (-not $uvExe) {
        throw "Could not find uv after installation. Open a new PowerShell window and re-run install-server.ps1."
    }
}
Write-Host "[1/6] Found uv: $uvExe" -ForegroundColor Green

# 2. Ensure Ollama is installed and running
$ollamaCandidates = @(
    (Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"),
    "C:\Program Files\Ollama\ollama.exe"
)
$ollamaExe = Find-Executable "ollama" $ollamaCandidates
if (-not $ollamaExe) {
    Write-Host "[2/6] Installing Ollama..." -ForegroundColor Yellow
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        winget install --id Ollama.Ollama -e --accept-package-agreements --accept-source-agreements
        Refresh-SessionPath
        $ollamaExe = Find-Executable "ollama" $ollamaCandidates
    }
    if (-not $ollamaExe) {
        Write-Host "  Could not auto-install Ollama. Please download from https://ollama.com/download and re-run." -ForegroundColor Red
        throw "Ollama is not installed."
    }
}
Write-Host "[2/6] Found Ollama: $ollamaExe" -ForegroundColor Green

# Start Ollama if not already listening on 11434
$ollamaReady = $false
try {
    Invoke-RestMethod -Uri "http://localhost:11434/api/tags" -TimeoutSec 2 | Out-Null
    $ollamaReady = $true
} catch {
    Write-Host "      Starting Ollama background service..." -ForegroundColor Yellow
    Start-Process -FilePath $ollamaExe -ArgumentList "serve" -WindowStyle Hidden
    for ($i = 0; $i -lt 15; $i++) {
        Start-Sleep -Seconds 1
        try {
            Invoke-RestMethod -Uri "http://localhost:11434/api/tags" -TimeoutSec 2 | Out-Null
            $ollamaReady = $true
            break
        } catch {}
    }
}

if (-not $ollamaReady) {
    Write-Host "      Warning: Ollama did not respond on http://localhost:11434 yet. Start the Ollama app manually if needed." -ForegroundColor Yellow
} elseif (-not $SkipModelPull) {
    Write-Host "      Pulling local LLM model '$Model' (this may take a few minutes the first time)..." -ForegroundColor Cyan
    & $ollamaExe pull $Model
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to pull Ollama model '$Model'."
    }
}

# 3. Sync Python virtual environment & dependencies
Write-Host "[3/6] Syncing Python backend dependencies..." -ForegroundColor Cyan
& $uvExe sync --directory $backendDir
if ($LASTEXITCODE -ne 0) {
    throw "uv sync failed for backend."
}

$venvPython = Join-Path $backendDir ".venv\Scripts\python.exe"
$venvPythonW = Join-Path $backendDir ".venv\Scripts\pythonw.exe"
if (-not (Test-Path $venvPython)) {
    throw "Expected virtual environment python at $venvPython"
}

# 4. Initialize SQLite DB and generate RSA-2048 encryption keypair
Write-Host "[4/6] Initializing SQLite database & RSA-2048 encryption keypair..." -ForegroundColor Cyan
$initScript = @"
import sys
sys.path.insert(0, r'$backendDir')
from app.database import init_db
from app.crypto import get_public_key_bundle
init_db()
pub = get_public_key_bundle()
print(pub['keyId'])
"@
$keyId = (& $venvPython -c $initScript | Select-Object -Last 1).Trim()
Write-Host "      Database ready & RSA keypair provisioned (keyId: $keyId)" -ForegroundColor Green

# 5. Open Windows Firewall for local network access (requires Administrator)
$firewallStatus = "Skipped (run as Admin to auto-open TCP port $Port)"
if (Test-IsAdmin) {
    try {
        $existingRule = Get-NetFirewallRule -DisplayName $firewallRuleName -ErrorAction SilentlyContinue
        if ($existingRule) {
            Remove-NetFirewallRule -DisplayName $firewallRuleName | Out-Null
        }
        New-NetFirewallRule `
            -DisplayName $firewallRuleName `
            -Direction Inbound `
            -Action Allow `
            -Protocol TCP `
            -LocalPort $Port `
            -Profile Private,Domain | Out-Null
        $firewallStatus = "Allowed Inbound TCP $Port (Private & Domain networks)"
    } catch {
        $firewallStatus = "Warning: could not update firewall ($($_.Exception.Message))"
    }
}
Write-Host "[5/6] Firewall: $firewallStatus" -ForegroundColor Green

# 6. Register background launcher & start server
if (-not (Test-Path $dataDir)) {
    New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
}

$requireEncVal = if ($RequireEncryption) { "true" } else { "false" }
$launcherCmdPath = Join-Path $dataDir "start-backend.cmd"
$launcherCmd = @"
@echo off
set AIRISK_HOST=0.0.0.0
set AIRISK_PORT=$Port
set AIRISK_OLLAMA_MODEL=$Model
set AIRISK_REQUIRE_ENCRYPTION=$requireEncVal
cd /d "$backendDir"
"$venvPythonW" -m app.run_server
"@
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($launcherCmdPath, $launcherCmd, $utf8NoBom)

if (-not $NoAutoStart) {
    Write-Host "[6/6] Registering background backend task ($taskName) and starting server..." -ForegroundColor Cyan

    # Stop any previous instance cleanly
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*app.run_server*" -or $_.CommandLine -like "*app.main:app*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

    $action = New-ScheduledTaskAction `
        -Execute $venvPythonW `
        -Argument "-m app.run_server" `
        -WorkingDirectory $backendDir

    # Persist environment settings into a tiny wrapper module launch via cmd /c or user env
    [Environment]::SetEnvironmentVariable("AIRISK_PORT", "$Port", "User")
    [Environment]::SetEnvironmentVariable("AIRISK_OLLAMA_MODEL", "$Model", "User")
    [Environment]::SetEnvironmentVariable("AIRISK_REQUIRE_ENCRYPTION", "$requireEncVal", "User")

    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $settings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 1) `
        -MultipleInstances IgnoreNew

    Register-ScheduledTask `
        -TaskName $taskName `
        -Description "Runs the AI Risk Assessment FastAPI backend, Ollama risk scorer, and Dashboard on port $Port." `
        -Action $action `
        -Trigger $trigger `
        -Settings $settings `
        -Force | Out-Null

    Start-ScheduledTask -TaskName $taskName

    # Verify backend responds
    $serverUp = $false
    for ($i = 0; $i -lt 15; $i++) {
        Start-Sleep -Seconds 1
        try {
            $health = Invoke-RestMethod -Uri "http://localhost:$Port/api/health" -TimeoutSec 2
            if ($health.status -eq "ok") {
                $serverUp = $true
                break
            }
        } catch {}
    }

    if ($serverUp) {
        Write-Host "      Backend & Dashboard are LIVE!" -ForegroundColor Green
    } else {
        Write-Host "      Warning: Backend did not respond yet. Check $dataDir\server.log" -ForegroundColor Yellow
    }
} else {
    Write-Host "[6/6] Skipped auto-start task (-NoAutoStart). Run manually with:" -ForegroundColor Yellow
    Write-Host "      uv run --directory backend uvicorn app.main:app --host 0.0.0.0 --port $Port"
}

$lanIp = Get-PrimaryLanIp
$lanUrl = "http://${lanIp}:$Port"

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Green
Write-Host " AI Risk Assessment Server Installed Successfully!" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green
Write-Host "  Dashboard URL    : $lanUrl"
Write-Host "  Local URL        : http://localhost:$Port"
Write-Host "  Ollama Model     : $Model"
Write-Host "  Encryption KeyId : $keyId"
Write-Host "  Server Log File  : $dataDir\server.log"
Write-Host ""
Write-Host "To install on OTHER computers on your network, run this in PowerShell:" -ForegroundColor Cyan
Write-Host "  irm $lanUrl/api/client/install.ps1 | iex" -ForegroundColor Yellow
Write-Host ""
Write-Host "Or download the offline ZIP package from:" -ForegroundColor Cyan
Write-Host "  $lanUrl/api/client/package.zip"
if (-not (Test-IsAdmin)) {
    Write-Host ""
    Write-Host "Note: Because this script ran without Admin rights, run this once in an" -ForegroundColor Yellow
    Write-Host "Administrator PowerShell window so other LAN computers can reach port ${Port}:" -ForegroundColor Yellow
    Write-Host "  New-NetFirewallRule -DisplayName `"$firewallRuleName`" -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Profile Private,Domain"
}
