param(
  [string]$BinaryPath = (Join-Path $PSScriptRoot 'sac-server.exe'),
  [string]$DataRoot = (Join-Path $PSScriptRoot 'data')
)

$ErrorActionPreference = 'Stop'
$BinaryPath = [IO.Path]::GetFullPath($BinaryPath)
$DataRoot = [IO.Path]::GetFullPath($DataRoot)

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Mở PowerShell bằng Run as administrator rồi chạy lại script.'
}
if (-not (Test-Path -LiteralPath $BinaryPath -PathType Leaf)) {
  throw "Không tìm thấy $BinaryPath. Hãy giải nén đầy đủ bộ THCSKL-Windows."
}

$listener = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
  $addresses = ($listener | Select-Object -ExpandProperty LocalAddress -Unique) -join ', '
  throw "Cổng TCP 8787 đang được sử dụng tại $addresses. Nếu bạn đang chạy sac-server.exe trực tiếp, hãy đóng cửa sổ đó rồi mở lại start-server-lan.cmd."
}

New-Item -ItemType Directory -Force -Path $DataRoot | Out-Null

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

$env:SAC_LISTEN = '0.0.0.0:8787'
$env:SAC_DATABASE_URL = "sqlite://$($DataRoot.Replace('\','/'))/sac.db"
$env:RUST_LOG = 'sac_server=info,tower_http=info'
Set-Location -LiteralPath $PSScriptRoot
$lanAddresses = @(Get-NetIPConfiguration | ForEach-Object {
  $adapter = $_.InterfaceAlias
  $_.IPv4Address | Where-Object {
    $_.AddressState -eq 'Preferred' -and $_.IPAddress -match '^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)'
  } | ForEach-Object {
    [pscustomobject]@{ Adapter = $adapter; URL = "http://$($_.IPAddress):8787" }
  }
})
if ($lanAddresses.Count) {
  Write-Host 'Nhập địa chỉ của card mạng đang dùng trên các máy trạm:'
  foreach ($address in $lanAddresses) {
    Write-Host "  $($address.URL)  ($($address.Adapter))"
  }
} else {
  Write-Warning 'Chưa thấy IPv4 nội bộ. Kiểm tra kết nối Ethernet hoặc Wi-Fi của máy chủ.'
}
Write-Host 'Đang khởi động API trên TCP 8787 và khám phá LAN trên UDP 8788.'
Write-Host 'Giữ cửa sổ này mở trong lúc thử máy khác.'
& $BinaryPath
if ($LASTEXITCODE -ne 0) {
  throw "Máy chủ thoát với mã $LASTEXITCODE. Xem thông báo ngay phía trên."
}
