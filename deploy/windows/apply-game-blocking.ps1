param(
  [string]$ManifestPath = (Join-Path $PSScriptRoot 'game-blocklist.json')
)

$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Mở PowerShell bằng Run as administrator để áp dụng AppLocker.'
}
if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) { throw "Không tìm thấy danh mục chặn game: $ManifestPath" }
Import-Module AppLocker -ErrorAction Stop
$manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
if ($manifest.version -ne 1 -or -not $manifest.games) { throw 'Danh mục chặn game không hợp lệ.' }

$appIdService = Get-Service -Name AppIDSvc -ErrorAction Stop
if (-not (Test-Path -LiteralPath "$env:ProgramData\THCSKL\Agent\applocker-service-state.json")) {
  $serviceInfo = Get-CimInstance Win32_Service -Filter "Name='AppIDSvc'"
  New-Item -ItemType Directory -Force -Path "$env:ProgramData\THCSKL\Agent" | Out-Null
  @{ start_mode = $serviceInfo.StartMode; state = $serviceInfo.State } | ConvertTo-Json -Compress | Set-Content -LiteralPath "$env:ProgramData\THCSKL\Agent\applocker-service-state.json" -Encoding UTF8
}
Set-Service -Name AppIDSvc -StartupType Automatic
if ($appIdService.Status -ne 'Running') { Start-Service -Name AppIDSvc -ErrorAction Stop }

function Get-StableRuleId([string]$Value) {
  $algorithm = [Security.Cryptography.SHA256]::Create()
  try { $hash = $algorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value)) }
  finally { $algorithm.Dispose() }
  return ([Guid]::new([byte[]]($hash[0..15]))).ToString('D')
}

function Add-PathRule([xml]$Document, [Xml.XmlElement]$Collection, [string]$Name, [string]$Path, [string]$Action) {
  $rule = $Document.CreateElement('FilePathRule')
  $rule.SetAttribute('Id', (Get-StableRuleId "THCSKL|$($Collection.GetAttribute('Type'))|$Action|$Name"))
  $rule.SetAttribute('Name', $Name)
  $rule.SetAttribute('Description', 'THCSKL game block profile')
  $rule.SetAttribute('UserOrGroupSid', 'S-1-1-0')
  $rule.SetAttribute('Action', $Action)
  $conditions = $Document.CreateElement('Conditions')
  $condition = $Document.CreateElement('FilePathCondition')
  $condition.SetAttribute('Path', $Path)
  [void]$conditions.AppendChild($condition)
  [void]$rule.AppendChild($conditions)
  [void]$Collection.AppendChild($rule)
}

$effective = [xml](Get-AppLockerPolicy -Effective -Xml)
$policy = New-Object System.Xml.XmlDocument
$root = $policy.CreateElement('AppLockerPolicy')
$root.SetAttribute('Version', '1')
[void]$policy.AppendChild($root)

$exeNames = @($manifest.games | ForEach-Object { $_.executable_names; $_.installer_names | Where-Object { $_ -match '\.exe$' } } | Sort-Object -Unique)
$msiNames = @($manifest.games | ForEach-Object { $_.installer_names | Where-Object { $_ -match '\.msi$' } } | Sort-Object -Unique)
$collections = @(
  @{ Type = 'Exe'; Names = $exeNames },
  @{ Type = 'Msi'; Names = $msiNames }
)

foreach ($item in $collections) {
  if ($item.Names.Count -eq 0) { continue }
  $effectiveCollection = @($effective.AppLockerPolicy.RuleCollection | Where-Object { $_.GetAttribute('Type') -eq $item.Type }) | Select-Object -First 1
  $existingRules = if ($effectiveCollection) { @($effectiveCollection.ChildNodes | Where-Object { $_.NodeType -eq [Xml.XmlNodeType]::Element }) } else { @() }
  $mode = if ($effectiveCollection -and $effectiveCollection.GetAttribute('EnforcementMode') -eq 'AuditOnly') { 'AuditOnly' } else { 'Enabled' }
  $collection = $policy.CreateElement('RuleCollection')
  $collection.SetAttribute('Type', $item.Type)
  $collection.SetAttribute('EnforcementMode', $mode)
  if ($existingRules.Count -eq 0) {
    Add-PathRule $policy $collection "THCSKL game default allow: $($item.Type)" '*' 'Allow'
  }
  foreach ($name in $item.Names) {
    Add-PathRule $policy $collection "THCSKL game block: $name" "*\$name" 'Deny'
  }
  [void]$root.AppendChild($collection)
  if ($mode -eq 'AuditOnly') { Write-Warning "Collection $($item.Type) hiện ở chế độ AuditOnly; Windows chỉ ghi log, chưa chặn chạy." }
}

$policyPath = Join-Path $env:TEMP "thcskl-game-blocking-$PID.xml"
try {
  $policy.Save($policyPath)
  Set-AppLockerPolicy -XmlPolicy $policyPath -Merge -ErrorAction Stop
  Write-Host "Đã áp dụng danh mục chặn game bằng AppLocker từ $ManifestPath"
} finally {
  Remove-Item -LiteralPath $policyPath -Force -ErrorAction SilentlyContinue
}
