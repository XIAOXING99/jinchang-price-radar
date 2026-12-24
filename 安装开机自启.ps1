$ErrorActionPreference = 'Stop'
Get-Command node -ErrorAction Stop | Out-Null
$taskName = 'JinCangPriceRadar'
$oldSyncTaskName = 'JinCangPriceRadarSync'
$userName = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'
$launcher = Join-Path $PSScriptRoot '启动服务-静默.vbs'

$action = New-ScheduledTaskAction -Execute $wscript -Argument ('//B //Nologo "' + $launcher + '"') -WorkingDirectory $PSScriptRoot
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $userName
$recoveryTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($logonTrigger, $recoveryTrigger) `
  -Principal $principal -Settings $settings -Description '登录后静默启动锦仓报价雷达，每五分钟检查服务并在退出后恢复' -Force | Out-Null
if (Get-ScheduledTask -TaskName $oldSyncTaskName -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $oldSyncTaskName -Confirm:$false
}
Start-ScheduledTask -TaskName $taskName
Write-Host '已启用静默登录启动与每五分钟服务恢复；采集间隔由报价雷达网页设置控制。'
