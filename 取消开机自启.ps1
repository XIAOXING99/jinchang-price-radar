$ErrorActionPreference = 'Stop'
Unregister-ScheduledTask -TaskName 'JinCangPriceRadar' -Confirm:$false
Unregister-ScheduledTask -TaskName 'JinCangPriceRadarSync' -Confirm:$false
Write-Host '已取消锦仓报价雷达开机自启。'
