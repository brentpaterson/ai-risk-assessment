$ErrorActionPreference = "Stop"

$taskName = "AIRiskAssessmentLogSync"
$existingTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existingTask) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Removed scheduled task: $taskName" -ForegroundColor Yellow
}

$hostName = "com.airisk.logger"
$regPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"

if (Test-Path $regPath) {
    Remove-Item -Path $regPath -Recurse -Force
    Write-Host "Removed registry key: $regPath" -ForegroundColor Yellow
}

$binDir = Join-Path $env:LOCALAPPDATA "AIRiskAssessment\bin"
if (Test-Path $binDir) {
    Remove-Item -Path $binDir -Recurse -Force
    Write-Host "Removed client-agent binaries: $binDir" -ForegroundColor Yellow
}

Write-Host "Uninstalled AI Risk Client Agent. (Any existing log/config files in %LocalAppData%\AIRiskAssessment were left intact.)" -ForegroundColor Green
