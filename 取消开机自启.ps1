$ErrorActionPreference = 'Stop'
foreach ($taskName in @('JinCangPriceRadar', 'JinCangPriceRadarSync')) {
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  }
}
Write-Host '已取消锦仓报价雷达登录启动与定时恢复。'
