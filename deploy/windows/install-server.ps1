param(
  [string]$BinaryPath = (Join-Path $PSScriptRoot '..\..\target\release\sac-server.exe'),
  [string]$InstallRoot = "$env:ProgramFiles\THCSKL\School App Control Server",
  [string]$DataRoot = "$env:ProgramData\THCSKL\SchoolAppControl",
  [string]$TaskName = 'THCSKL School App Control API'
)

$ErrorActionPreference = 'Stop'
$BinaryPath = [IO.Path]::GetFullPath($BinaryPath)
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
$DataRoot = [IO.Path]::GetFullPath($DataRoot)

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Mở PowerShell bằng Run as administrator rồi chạy lại script.'
}
if (-not (Test-Path -LiteralPath $BinaryPath -PathType Leaf)) {
  throw "Không tìm thấy $BinaryPath. Trước tiên chạy: cargo build --release -p sac-server"
}

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  $deadline = (Get-Date).AddSeconds(15)
  do {
    Start-Sleep -Milliseconds 300
    $state = (Get-ScheduledTask -TaskName $TaskName).State
  } while ($state -eq 'Running' -and (Get-Date) -lt $deadline)
}

New-Item -ItemType Directory -Force -Path $InstallRoot, "$DataRoot\data" | Out-Null
& icacls.exe $DataRoot /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
Copy-Item -LiteralPath $BinaryPath -Destination (Join-Path $InstallRoot 'sac-server.exe') -Force

if (-not (Get-NetFirewallRule -DisplayName 'THCSKL School App Control API LAN' -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName 'THCSKL School App Control API LAN' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8787 -Profile Any -RemoteAddress LocalSubnet | Out-Null
} else {
  Set-NetFirewallRule -DisplayName 'THCSKL School App Control API LAN' -Profile Any -Enabled True | Out-Null
  Get-NetFirewallRule -DisplayName 'THCSKL School App Control API LAN' | Get-NetFirewallAddressFilter | Set-NetFirewallAddressFilter -RemoteAddress LocalSubnet | Out-Null
}
if (-not (Get-NetFirewallRule -DisplayName 'THCSKL School App Control Discovery LAN' -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName 'THCSKL School App Control Discovery LAN' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 8788 -Profile Any -RemoteAddress LocalSubnet | Out-Null
} else {
  Set-NetFirewallRule -DisplayName 'THCSKL School App Control Discovery LAN' -Profile Any -Enabled True | Out-Null
  Get-NetFirewallRule -DisplayName 'THCSKL School App Control Discovery LAN' | Get-NetFirewallAddressFilter | Set-NetFirewallAddressFilter -RemoteAddress LocalSubnet | Out-Null
}

$runnerPath = Join-Path $DataRoot 'run-server.ps1'
$runner = @"
`$ErrorActionPreference = 'Stop'
`$env:SAC_LISTEN = '0.0.0.0:8787'
`$env:SAC_DATABASE_URL = 'sqlite://$($DataRoot.Replace('\','/'))/data/sac.db'
`$env:RUST_LOG = 'sac_server=info,tower_http=info'
Set-Location -LiteralPath '$InstallRoot'
& '$InstallRoot\sac-server.exe'
"@
Set-Content -LiteralPath $runnerPath -Value $runner -Encoding UTF8

$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action = New-ScheduledTaskAction -Execute $powerShell -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$runnerPath`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$taskPrincipal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $taskPrincipal -Settings $settings -Description 'Starts the THCSKL School App Control API when Windows starts.' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Write-Host "API đã được cài để tự khởi động cùng Windows."
Write-Host "Database: $DataRoot\data\sac.db"
Write-Host 'API đang nghe trong mạng riêng ở cổng TCP 8787; khám phá máy chủ dùng UDP 8788.'
Write-Host 'Chỉ dùng trên mạng LAN của trường, không mở hai cổng này ra Internet.'
