# Registers the LIMS server to start automatically when the central host boots (run once, as Administrator).
# Uses Windows Task Scheduler so no extra software is needed. Re-run to update.
param([string]$Root = (Split-Path -Parent $PSScriptRoot))
$node = (Get-Command node -ErrorAction Stop).Source
$action = New-ScheduledTaskAction -Execute $node -Argument "server\index.js" -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
Register-ScheduledTask -TaskName "LIMS Server" -Action $action -Trigger $trigger -Settings $settings -User "SYSTEM" -RunLevel Highest -Force | Out-Null
New-NetFirewallRule -DisplayName "LIMS (TCP 3000)" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private,Domain -ErrorAction SilentlyContinue | Out-Null
Start-ScheduledTask -TaskName "LIMS Server"
Write-Host "LIMS installed as a startup task and started. Open http://localhost:3000"
