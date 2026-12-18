$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Mở PowerShell bằng Run as administrator để gỡ quy tắc AppLocker.'
}
Import-Module AppLocker -ErrorAction Stop
$policy = [xml](Get-AppLockerPolicy -Local -Xml)
$removed = 0
foreach ($collection in @($policy.AppLockerPolicy.RuleCollection)) {
  foreach ($rule in @($collection.ChildNodes | Where-Object { $_.NodeType -eq [Xml.XmlNodeType]::Element })) {
    $name = $rule.GetAttribute('Name')
    if ($name.StartsWith('THCSKL game block:') -or $name.StartsWith('THCSKL game default allow:')) {
      [void]$collection.RemoveChild($rule)
      $removed++
    }
  }
}
$policyPath = Join-Path $env:TEMP "thcskl-game-blocking-remove-$PID.xml"
try {
  $policy.Save($policyPath)
  Set-AppLockerPolicy -XmlPolicy $policyPath -ErrorAction Stop
  Write-Host "Đã gỡ $removed quy tắc game THCSKL khỏi chính sách AppLocker cục bộ."
} finally {
  Remove-Item -LiteralPath $policyPath -Force -ErrorAction SilentlyContinue
}
$effective = [xml](Get-AppLockerPolicy -Effective -Xml)
$remainingRules = @($effective.AppLockerPolicy.RuleCollection | ForEach-Object { $_.ChildNodes | Where-Object { $_.NodeType -eq [Xml.XmlNodeType]::Element } })
$statePath = "$env:ProgramData\THCSKL\Agent\applocker-service-state.json"
if ($remainingRules.Count -eq 0 -and (Test-Path -LiteralPath $statePath)) {
  $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
  $startupType = switch ($state.start_mode) { 'Auto' { 'Automatic' } 'Disabled' { 'Disabled' } default { 'Manual' } }
  Set-Service -Name AppIDSvc -StartupType $startupType
  if ($state.state -ne 'Running') { Stop-Service -Name AppIDSvc -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $statePath -Force
}
