param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "AIRiskAssessment"),
    [string]$BackendUrl = "",
    [string]$ExtensionId = "",
    [string]$PublicKeyFile = ""
)

$ErrorActionPreference = "Stop"

function Convert-BytesToChromeId([byte[]]$InputBytes) {
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hash = $sha256.ComputeHash($InputBytes)
    } finally {
        $sha256.Dispose()
    }
    $chars = New-Object char[] 32
    for ($i = 0; $i -lt 16; $i++) {
        $hi = ($hash[$i] -shr 4) -band 0x0F
        $lo = $hash[$i] -band 0x0F
        $chars[$i * 2]     = [char]([int][char]'a' + $hi)
        $chars[$i * 2 + 1] = [char]([int][char]'a' + $lo)
    }
    return -join $chars
}

function Convert-PemToPublicKeyBundle([string]$PemText) {
    $lines = $PemText -split "`r?`n" | Where-Object {
        $trimmed = $_.Trim()
        $trimmed -and (-not $trimmed.StartsWith("-----"))
    }
    $spkiBase64 = ($lines -join "").Trim()
    $spkiBytes = [Convert]::FromBase64String($spkiBase64)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $sha256.ComputeHash($spkiBytes)
    } finally {
        $sha256.Dispose()
    }
    $keyId = ([System.BitConverter]::ToString($hashBytes) -replace "-", "").ToLowerInvariant().Substring(0, 16)
    return [ordered]@{
        keyId               = $keyId
        alg                 = "RSA-OAEP-256+AES-256-GCM"
        publicKeySpkiBase64 = $spkiBase64
        publicKeyPem        = $PemText.Trim()
    }
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptDir
$extDir = Join-Path $repoRoot "extension"
$extManifestPath = Join-Path $extDir "manifest.json"
$writerCsPath = Join-Path $scriptDir "NativeLogWriter.cs"
$uploaderCsPath = Join-Path $scriptDir "ScheduledLogUploader.cs"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$taskName = "AIRiskAssessmentLogSync"

$binDir = Join-Path $InstallDir "bin"
if (-not (Test-Path $binDir)) {
    New-Item -ItemType Directory -Path $binDir -Force | Out-Null
}

# Stop scheduled task if currently mid-run so binaries can be updated cleanly
Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue

# 1. Compile writer & windowless scheduled uploader using built-in Windows .NET C# compiler
$cscCandidates = @(
    "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$cscPath = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $cscPath) {
    throw "Could not locate built-in Windows C# compiler (csc.exe)."
}

$frameworkDir = Split-Path -Parent $cscPath
$sysWebExtDll = Join-Path $frameworkDir "System.Web.Extensions.dll"

$writerExePath = Join-Path $binDir "airisk-writer.exe"
& $cscPath /nologo /optimize+ /target:exe "/out:$writerExePath" $writerCsPath
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $writerExePath)) {
    throw "Failed to compile airisk-writer.exe"
}

$uploaderExePath = Join-Path $binDir "airisk-uploader.exe"
& $cscPath /nologo /optimize+ /target:winexe "/reference:$sysWebExtDll" "/out:$uploaderExePath" $uploaderCsPath
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $uploaderExePath)) {
    throw "Failed to compile airisk-uploader.exe"
}

# 2. Initialize or update config.json for the scheduled uploader
$configPath = Join-Path $InstallDir "config.json"
$resolvedBackendUrl = if ($BackendUrl) { $BackendUrl.Trim() } else { "http://localhost:8000/api/logs/batch" }

if (-not (Test-Path $configPath)) {
    $configObj = [ordered]@{
        backendUrl     = $resolvedBackendUrl
        timeoutSeconds = 30
    }
    [System.IO.File]::WriteAllText($configPath, ($configObj | ConvertTo-Json -Depth 4), $utf8NoBom)
} elseif ($BackendUrl) {
    $existingConfig = Get-Content -Raw -Path $configPath | ConvertFrom-Json
    $existingConfig.backendUrl = $resolvedBackendUrl
    [System.IO.File]::WriteAllText($configPath, ($existingConfig | ConvertTo-Json -Depth 4), $utf8NoBom)
} else {
    $existingConfig = Get-Content -Raw -Path $configPath | ConvertFrom-Json
    if ($existingConfig.backendUrl) {
        $resolvedBackendUrl = $existingConfig.backendUrl
    }
}

# 3. Provision backend public key for client-side log encryption (public_key.json)
$publicKeyPath = Join-Path $InstallDir "public_key.json"
$publicKeyStatus = "Not provisioned (start backend and re-run install-dev.ps1)"
$publicKeyBundle = $null

if ($PublicKeyFile -and (Test-Path $PublicKeyFile)) {
    $rawInput = (Get-Content -Raw -Path $PublicKeyFile).Trim()
    if ($rawInput.StartsWith("{")) {
        $publicKeyBundle = $rawInput | ConvertFrom-Json
    } else {
        $publicKeyBundle = Convert-PemToPublicKeyBundle $rawInput
    }
    $publicKeyStatus = "Loaded from $PublicKeyFile (keyId: $($publicKeyBundle.keyId))"
} else {
    try {
        $backendUri = [Uri]$resolvedBackendUrl
        $publicKeyUrl = "$($backendUri.Scheme)://$($backendUri.Authority)/api/crypto/public-key"
        $fetched = Invoke-RestMethod -Uri $publicKeyUrl -Method Get -TimeoutSec 5
        if ($fetched -and $fetched.publicKeySpkiBase64) {
            $publicKeyBundle = [ordered]@{
                keyId               = $fetched.keyId
                alg                 = $fetched.alg
                publicKeySpkiBase64 = $fetched.publicKeySpkiBase64
                publicKeyPem        = $fetched.publicKeyPem
            }
            $publicKeyStatus = "Fetched from $publicKeyUrl (keyId: $($fetched.keyId))"
        }
    } catch {
        # Fallback for single-machine local dev: read backend/data/keys/public_key.pem if present
        $localBackendPem = Join-Path $repoRoot "backend\data\keys\public_key.pem"
        if (Test-Path $localBackendPem) {
            $pemContent = Get-Content -Raw -Path $localBackendPem
            $publicKeyBundle = Convert-PemToPublicKeyBundle $pemContent
            $publicKeyStatus = "Loaded from local backend key (keyId: $($publicKeyBundle.keyId))"
        } elseif (Test-Path $publicKeyPath) {
            try {
                $existingKey = Get-Content -Raw -Path $publicKeyPath | ConvertFrom-Json
                $publicKeyStatus = "Kept existing key (keyId: $($existingKey.keyId))"
            } catch {}
        }
    }
}

if ($publicKeyBundle) {
    $keyJsonOut = ($publicKeyBundle | ConvertTo-Json -Depth 4 -Compress)
    [System.IO.File]::WriteAllText($publicKeyPath, $keyJsonOut, $utf8NoBom)
}

# 4. Compute allowed Chrome Extension IDs (manifest key + local unpacked path fallback)
$allowedIds = New-Object System.Collections.Generic.List[string]

if ($ExtensionId) {
    $allowedIds.Add($ExtensionId.Trim().ToLowerInvariant())
}

if (Test-Path $extManifestPath) {
    $extManifest = Get-Content -Raw -Path $extManifestPath | ConvertFrom-Json
    if ($extManifest.key) {
        $derBytes = [Convert]::FromBase64String($extManifest.key)
        $keyDerivedId = Convert-BytesToChromeId $derBytes
        if (-not $allowedIds.Contains($keyDerivedId)) {
            $allowedIds.Add($keyDerivedId)
        }
    }

    # Include path-derived unpacked IDs in case extension was loaded prior to adding "key"
    $resolvedExtPath = (Resolve-Path $extDir).Path.TrimEnd('\')
    $upperDrivePath = $resolvedExtPath.Substring(0, 1).ToUpperInvariant() + $resolvedExtPath.Substring(1)
    $lowerDrivePath = $resolvedExtPath.Substring(0, 1).ToLowerInvariant() + $resolvedExtPath.Substring(1)
    foreach ($candidatePath in @($upperDrivePath, $lowerDrivePath)) {
        $pathBytes = [System.Text.Encoding]::Unicode.GetBytes($candidatePath)
        $pathId = Convert-BytesToChromeId $pathBytes
        if (-not $allowedIds.Contains($pathId)) {
            $allowedIds.Add($pathId)
        }
    }
}

$allowedOrigins = $allowedIds | ForEach-Object { "chrome-extension://$_/" }

# 5. Write Native Messaging Host manifest (UTF-8 without BOM)
$hostName = "com.airisk.logger"
$hostManifestPath = Join-Path $binDir "$hostName.json"
$hostManifestObj = [ordered]@{
    name            = $hostName
    description     = "AI Risk Assessment Silent Local Log Writer"
    path            = $writerExePath
    type            = "stdio"
    allowed_origins = @($allowedOrigins)
}
$hostManifestJson = $hostManifestObj | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($hostManifestPath, $hostManifestJson, $utf8NoBom)

# 6. Register Native Messaging Host in HKCU (no Administrator privileges required)
$regPaths = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
)
foreach ($regPath in $regPaths) {
    if (-not (Test-Path $regPath)) {
        New-Item -Path $regPath -Force | Out-Null
    }
    Set-ItemProperty -Path $regPath -Name "(Default)" -Value $hostManifestPath
}

# 7. Register 6:00 AM / 6:00 PM Windows Scheduled Task (runs on next wake/boot if missed)
$taskAction = New-ScheduledTaskAction -Execute $uploaderExePath
$triggerMorning = New-ScheduledTaskTrigger -Daily -At "06:00"
$triggerEvening = New-ScheduledTaskTrigger -Daily -At "18:00"
$taskSettings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 5) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask `
    -TaskName $taskName `
    -Description "Uploads queued AI Risk Assessment prompt/response logs at 6:00 AM and 6:00 PM (or on next wake/boot if missed)." `
    -Action $taskAction `
    -Trigger @($triggerMorning, $triggerEvening) `
    -Settings $taskSettings `
    -Force | Out-Null

$logFilePath = Join-Path $InstallDir "pending_logs.jsonl"
Write-Host "Installed AI Risk Client Agent successfully!" -ForegroundColor Green
Write-Host "  Writer Binary   : $writerExePath"
Write-Host "  Uploader Binary : $uploaderExePath"
Write-Host "  Scheduled Task  : $taskName (Daily at 6:00 AM & 6:00 PM + StartWhenAvailable)"
Write-Host "  Backend URL     : $resolvedBackendUrl"
Write-Host "  Public Key      : $publicKeyStatus"
Write-Host "  Config File     : $configPath"
Write-Host "  Extension ID    : $($allowedIds[0])"
Write-Host "  Log File Path   : $logFilePath"
