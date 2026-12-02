$ErrorActionPreference = 'Stop'
$nodeCommand = Get-Command node -ErrorAction Stop
$taskName = 'JinCangPriceRadar'
$syncTaskName = 'JinCangPriceRadarSync'
$scriptPath = Join-Path $PSScriptRoot 'server.mjs'
$action = New-ScheduledTaskAction -Execute $nodeCommand.Source -Argument ('"' + $scriptPath + '"') -WorkingDirectory $PSScriptRoot
$hourlyTriggers = 0..23 | ForEach-Object { New-ScheduledTaskTrigger -Daily -At ('{0:00}:00' -f $_) }
$trigger = @((New-ScheduledTaskTrigger -AtLogOn -User ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name))) + $hourlyTriggers
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description '启动锦仓报价雷达本机服务及自动报价采集' -Force | Out-Null
$syncScriptPath = Join-Path $PSScriptRoot 'sync-once.mjs'
$syncAction = New-ScheduledTaskAction -Execute $nodeCommand.Source -Argument ('"' + $syncScriptPath + '"') -WorkingDirectory $PSScriptRoot
$syncTriggers = 0..23 | ForEach-Object { New-ScheduledTaskTrigger -Daily -At ('{0:00}:00' -f $_) }
$syncSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName $syncTaskName -Action $syncAction -Trigger $syncTriggers -Settings $syncSettings -Description '每小时检查并按设定间隔采集易车和汽车之家公开报价' -Force | Out-Null
Write-Host '已设置登录后启动网页服务，每小时检查服务是否需要重启，并按配置间隔自动采集报价。'
