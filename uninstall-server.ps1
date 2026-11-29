param(
    [int]$Port = 8000,
    [switch]$DeleteData
)

$ErrorActionPreference = "SilentlyContinue"

$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataDir = Join-Path $repoRoot "backend\data"
$taskName = "AIRiskAssessmentBackend"
$firewallRuleName = "AI Risk Assessment Backend (TCP $Port)"

Stop-ScheduledTask -TaskName $taskName
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false

Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" |
    Where-Object { $_.CommandLine -like "*app.run_server*" -or $_.CommandLine -like "*app.main:app*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

Remove-NetFirewallRule -DisplayName $firewallRuleName

[Environment]::SetEnvironmentVariable("AIRISK_PORT", $null, "User")
[Environment]::SetEnvironmentVariable("AIRISK_OLLAMA_MODEL", $null, "User")
[Environment]::SetEnvironmentVariable("AIRISK_REQUIRE_ENCRYPTION", $null, "User")

if ($DeleteData -and (Test-Path $dataDir)) {
    Remove-Item -Path $dataDir -Recurse -Force
    Write-Host "Deleted backend data directory (SQLite DB + RSA keys): $dataDir" -ForegroundColor Yellow
} else {
    Write-Host "Kept database and RSA keys in $dataDir (pass -DeleteData to remove)." -ForegroundColor Cyan
}

Write-Host "Uninstalled AI Risk Assessment Server task." -ForegroundColor Green
