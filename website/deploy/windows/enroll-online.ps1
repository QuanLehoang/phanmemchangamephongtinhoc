# Cài Agent + Screen Client cho MỘT máy trạm vào backend online (Cloudflare Workers).
# Đăng ký máy vào phòng bằng mã phòng 10 chữ số, nhận token rồi gọi install-agent.ps1.
#
# Ví dụ (mở PowerShell Run as administrator tại thư mục bộ cài):
#   powershell -ExecutionPolicy Bypass -File .\enroll-online.ps1 `
#     -ApiBase 'https://school-app-control-api.lehoangquan19082012.workers.dev' `
#     -RoomCode '0123456789' -Username 'thcskl'
#
# -Hostname mặc định là tên máy Windows hiện tại (khớp với tên đăng ký trong web).
# Chạy lại lệnh này để cài lại/đổi kết nối — máy trùng hostname sẽ được gán lại phòng cũ.

param(
  [Parameter(Mandatory=$true)][string]$ApiBase,
  [Parameter(Mandatory=$true)][string]$RoomCode,
  [string]$Username = 'thcskl',
  [string]$Password,
  [string]$Hostname = $env:COMPUTERNAME,
  [string]$BinaryDir = $PSScriptRoot,
  [switch]$SkipGameBlocking
)

$ErrorActionPreference = 'Stop'
try { $parsed = [Uri]$ApiBase } catch { throw 'Địa chỉ API không hợp lệ.' }
if ($parsed.Scheme -ne 'https' -and $parsed.Host -notin @('localhost','127.0.0.1','::1')) {
  $address = $null
  $privateLan = [Net.IPAddress]::TryParse($parsed.Host, [ref]$address) -and $address.AddressFamily -eq [Net.Sockets.AddressFamily]::InterNetwork -and (
    $address.GetAddressBytes()[0] -eq 10 -or
    ($address.GetAddressBytes()[0] -eq 172 -and $address.GetAddressBytes()[1] -ge 16 -and $address.GetAddressBytes()[1] -le 31) -or
    ($address.GetAddressBytes()[0] -eq 192 -and $address.GetAddressBytes()[1] -eq 168) -or
    $address.GetAddressBytes()[0] -eq 127)
  if (-not $privateLan) { throw 'API từ xa phải dùng HTTPS; chỉ cho phép HTTP đến IP riêng trong LAN.' }
}
if ($RoomCode -notmatch '^\d{10}$') { throw 'Mã phòng phải gồm 10 chữ số (lấy trên web ở mục phòng máy).' }

if (-not $Password) {
  $secure = Read-Host 'Mật khẩu quản trị THCSKL' -AsSecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $Password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

$base = $ApiBase.TrimEnd('/')
Write-Host "==> Đăng nhập $Username trên $base ..."
$login = Invoke-RestMethod -Uri "$base/api/auth/login" -Method Post -ContentType 'application/json' -Body (@{ username = $Username; password = $Password } | ConvertTo-Json)
Remove-Variable Password -ErrorAction SilentlyContinue
$headers = @{ Authorization = "Bearer $($login.token)" }

Write-Host "==> Đăng ký máy '$Hostname' vào phòng bằng mã phòng ..."
$enroll = Invoke-RestMethod -Uri "$base/api/enroll" -Method Post -Headers $headers -ContentType 'application/json' -Body (@{ room_code = $RoomCode; hostname = $Hostname } | ConvertTo-Json)
Write-Host "    Máy $($enroll.hostname) -> phòng $($enroll.room)"

$installer = Join-Path $BinaryDir 'install-agent.ps1'
if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { throw "Không tìm thấy install-agent.ps1 tại $BinaryDir (giải nén đầy đủ bộ THCSKL-Windows)." }
$installArgs = @{
  ApiBase     = $base
  AgentToken  = $enroll.agent_token
  ScreenToken = $enroll.screen_token
  BinaryPath  = (Join-Path $BinaryDir 'sac-agent.exe')
}
if ($SkipGameBlocking) { $installArgs.SkipGameBlocking = $true }
Write-Host "==> Cài Agent + Screen Client ..."
& $installer @installArgs

Write-Host ''
Write-Host '============================================================'
Write-Host "Đã cài xong cho máy $($enroll.hostname) (phòng $($enroll.room))."
Write-Host "Mã máy trạm (học sinh đăng nhập): $($enroll.device_code)"
Write-Host 'Lưu mã này để học sinh dùng khi Đăng nhập học sinh trên cùng máy.'
Write-Host 'Kiểm tra trên web: máy phải chuyển sang Online trong vòng 2 phút.'
Write-Host '============================================================'
