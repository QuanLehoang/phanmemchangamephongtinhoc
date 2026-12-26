param(
  [Parameter(Mandatory=$true)][string]$ApiBase,
  [Parameter(Mandatory=$true)][string]$AgentToken,
  [Parameter(Mandatory=$true)][string]$ScreenToken,
  [string]$BinaryPath = (Join-Path $PSScriptRoot '..\..\target\release\sac-agent.exe'),
  [string]$InstallRoot = "$env:ProgramFiles\THCSKL\School App Control Agent",
  [string]$DataRoot = "$env:ProgramData\THCSKL\Agent",
  [string]$TaskName = 'THCSKL School App Control Agent',
  [switch]$SkipGameBlocking
)

$ErrorActionPreference = 'Stop'
$BinaryPath = [IO.Path]::GetFullPath($BinaryPath)
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
$DataRoot = [IO.Path]::GetFullPath($DataRoot)
if (-not ([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Mở PowerShell bằng Run as administrator rồi chạy lại script.'
}
try { $parsed = [Uri]$ApiBase } catch { throw 'Địa chỉ API không hợp lệ.' }
$privateLanApi = $false
if ($parsed.Scheme -eq 'http') {
  $address = $null
  if ([Net.IPAddress]::TryParse($parsed.Host, [ref]$address) -and $address.AddressFamily -eq [Net.Sockets.AddressFamily]::InterNetwork) {
    $octets = $address.GetAddressBytes()
    $privateLanApi = ($octets[0] -eq 10) -or ($octets[0] -eq 172 -and $octets[1] -ge 16 -and $octets[1] -le 31) -or ($octets[0] -eq 192 -and $octets[1] -eq 168) -or ($octets[0] -eq 127)
  }
}
if ($parsed.Scheme -ne 'https' -and $parsed.Host -notin @('localhost','127.0.0.1','::1') -and -not $privateLanApi) { throw 'API từ xa phải dùng HTTPS; chỉ cho phép HTTP đến IP riêng trong LAN.' }
if ($AgentToken.Length -lt 32) { throw 'Agent token không hợp lệ.' }
if ($ScreenToken.Length -lt 32) { throw 'Mã chia sẻ màn hình không hợp lệ.' }
if (-not (Test-Path -LiteralPath $BinaryPath -PathType Leaf)) { throw "Không tìm thấy agent: $BinaryPath. Chạy cargo build --release -p sac-agent trước." }
$screenBinary = Join-Path $PSScriptRoot 'sac-screen-client.exe'
if (-not (Test-Path -LiteralPath $screenBinary -PathType Leaf)) { throw "Không tìm thấy screen client: $screenBinary." }
if (-not $SkipGameBlocking) {
  $blocker = Join-Path $PSScriptRoot 'apply-game-blocking.ps1'
  $manifest = Join-Path $PSScriptRoot 'game-blocklist.json'
  if (-not (Test-Path -LiteralPath $blocker -PathType Leaf)) { throw "Không tìm thấy script AppLocker: $blocker" }
  & $blocker -ManifestPath $manifest
}

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path $InstallRoot, $DataRoot, "$env:ProgramData\THCSKL\Quarantine\requests" | Out-Null
& icacls.exe $DataRoot /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
& icacls.exe "$env:ProgramData\THCSKL\Quarantine" /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
Copy-Item -LiteralPath $BinaryPath -Destination (Join-Path $InstallRoot 'sac-agent.exe') -Force
Copy-Item -LiteralPath $screenBinary -Destination (Join-Path $InstallRoot 'sac-screen-client.exe') -Force
$config = @{ api_base=$ApiBase.TrimEnd('/'); token=$AgentToken } | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $DataRoot 'agent.json'), $config, [Text.UTF8Encoding]::new($false))
$runnerPath = Join-Path $DataRoot 'run-agent.ps1'
$runner = @"
`$env:SAC_AGENT_CONFIG = '$DataRoot\agent.json'
`$env:SAC_QUARANTINE_DIR = '$env:ProgramData\THCSKL\Quarantine'
& '$InstallRoot\sac-agent.exe'
"@
Set-Content -LiteralPath $runnerPath -Value $runner -Encoding UTF8

# Screen capture and remote input must run in the logged-in student's desktop session,
# not in the SYSTEM service session. Its separate token is limited to screen endpoints.
$screenRoot = Join-Path $env:ProgramData 'THCSKL\ScreenClient'
New-Item -ItemType Directory -Force -Path $screenRoot | Out-Null
$screenConfigPath = Join-Path $screenRoot 'screen.json'
$screenConfig = @{ api_base=$ApiBase.TrimEnd('/'); token=$ScreenToken } | ConvertTo-Json -Compress
[IO.File]::WriteAllText($screenConfigPath, $screenConfig, [Text.UTF8Encoding]::new($false))
& icacls.exe $screenRoot /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
$runKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'
if (-not (Test-Path $runKey)) { New-Item -Path $runKey -Force | Out-Null }
$screenClientPath = Join-Path $InstallRoot 'sac-screen-client.exe'
Set-ItemProperty -Path $runKey -Name 'THCSKL Screen Sharing' -Value "`"$screenClientPath`" `"$screenConfigPath`""
& icacls.exe $DataRoot /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action = New-ScheduledTaskAction -Execute $powerShell -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$runnerPath`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Blocks known game binaries, quarantines executable downloads, and sends requests for review.' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host 'Windows Agent đã được cài và cấu hình tự chạy khi Windows khởi động.'
Write-Host 'Agent theo dõi file .exe và .msi trong thư mục Downloads của các hồ sơ Windows.'
Write-Host 'Screen Client chạy trong phiên người dùng; học sinh phải chấp thuận từng yêu cầu xem/điều khiển.'
Write-Host 'Vùng cách ly được giới hạn quyền truy cập cho SYSTEM và Administrators.'
