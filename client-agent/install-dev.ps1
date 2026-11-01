param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "AIRiskAssessment"),
    [string]$ExtensionId = ""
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

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptDir
$extDir = Join-Path $repoRoot "extension"
$extManifestPath = Join-Path $extDir "manifest.json"
$csSourcePath = Join-Path $scriptDir "NativeLogWriter.cs"

$binDir = Join-Path $InstallDir "bin"
if (-not (Test-Path $binDir)) {
    New-Item -ItemType Directory -Path $binDir -Force | Out-Null
}

# 1. Compile NativeLogWriter.cs using built-in Windows .NET Framework C# compiler
$cscCandidates = @(
    "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$cscPath = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $cscPath) {
    throw "Could not locate built-in Windows C# compiler (csc.exe)."
}

$exePath = Join-Path $binDir "airisk-writer.exe"
& $cscPath /nologo /optimize+ /target:exe /out:$exePath $csSourcePath
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $exePath)) {
    throw "Failed to compile airisk-writer.exe"
}

# 2. Compute allowed Chrome Extension IDs (manifest key + local unpacked path fallback)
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

# 3. Write Native Messaging Host manifest (UTF-8 without BOM)
$hostName = "com.airisk.logger"
$hostManifestPath = Join-Path $binDir "$hostName.json"
$hostManifestObj = [ordered]@{
    name            = $hostName
    description     = "AI Risk Assessment Silent Local Log Writer"
    path            = $exePath
    type            = "stdio"
    allowed_origins = @($allowedOrigins)
}
$hostManifestJson = $hostManifestObj | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($hostManifestPath, $hostManifestJson, (New-Object System.Text.UTF8Encoding($false)))

# 4. Register Native Messaging Host in HKCU (no Administrator privileges required)
$regPaths = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
)
foreach ($regPath in $regPaths) {
    if (-not (Test-Path $regPath)) {
        New-Item -Path $regPath -Force | Out-Null
    }
    Set-ItemProperty -Path $regPath -Name "(Default)" -Value $hostManifestPath
}

$logFilePath = Join-Path $InstallDir "pending_logs.jsonl"
Write-Host "Installed AI Risk Native Messaging Host successfully!" -ForegroundColor Green
Write-Host "  Writer Binary : $exePath"
Write-Host "  Host Manifest : $hostManifestPath"
Write-Host "  Extension ID  : $($allowedIds[0])"
Write-Host "  Log File Path : $logFilePath"

