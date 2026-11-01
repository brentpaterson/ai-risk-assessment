$ErrorActionPreference = "Stop"

$hostName = "com.airisk.logger"
$regPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"

if (Test-Path $regPath) {
    Remove-Item -Path $regPath -Recurse -Force
    Write-Host "Removed registry key: $regPath" -ForegroundColor Yellow
}

$binDir = Join-Path $env:LOCALAPPDATA "AIRiskAssessment\bin"
if (Test-Path $binDir) {
    Remove-Item -Path $binDir -Recurse -Force
    Write-Host "Removed writer binaries: $binDir" -ForegroundColor Yellow
}

Write-Host "Uninstalled AI Risk Native Messaging Host. (Any existing pending_logs.jsonl was left intact.)" -ForegroundColor Green

