$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
Push-Location $repoRoot
try {
  cargo build --release -p sac-server
  if ($LASTEXITCODE -ne 0) { throw 'Build API thất bại.' }
  cargo build --release -p sac-agent
  if ($LASTEXITCODE -ne 0) { throw 'Build Windows Agent thất bại.' }
  & (Join-Path $PSScriptRoot 'create-app-icon.ps1')
  if ($LASTEXITCODE -ne 0) { throw 'Tạo icon ứng dụng thất bại.' }
  npm run tauri build -- --no-bundle
  if ($LASTEXITCODE -ne 0) { throw 'Build ứng dụng desktop thất bại.' }
  $releaseRoot = Join-Path $repoRoot 'release'
  $package = Join-Path $releaseRoot 'THCSKL-Windows'
  New-Item -ItemType Directory -Force -Path $package | Out-Null
  Copy-Item (Join-Path $repoRoot 'target\release\sac-admin-desktop.exe') (Join-Path $package 'THCSKL.exe') -Force
  Copy-Item (Join-Path $repoRoot 'target\release\sac-server.exe') (Join-Path $package 'sac-server.exe') -Force
  Copy-Item (Join-Path $repoRoot 'target\release\sac-agent.exe') (Join-Path $package 'sac-agent.exe') -Force
  Copy-Item (Join-Path $repoRoot 'target\release\sac-screen-client.exe') (Join-Path $package 'sac-screen-client.exe') -Force
  Copy-Item (Join-Path $PSScriptRoot 'install-server.ps1') $package -Force
  Copy-Item (Join-Path $PSScriptRoot 'start-server-lan.ps1') $package -Force
  Copy-Item (Join-Path $PSScriptRoot 'start-server-lan.cmd') $package -Force
  Copy-Item (Join-Path $PSScriptRoot 'install-agent.ps1') $package -Force
  Copy-Item (Join-Path $PSScriptRoot 'enroll-online.ps1') $package -Force
  Copy-Item (Join-Path $PSScriptRoot 'apply-game-blocking.ps1') $package -Force
  Copy-Item (Join-Path $PSScriptRoot 'remove-game-blocking.ps1') $package -Force
  Copy-Item (Join-Path $PSScriptRoot 'game-blocklist.json') $package -Force
  Copy-Item (Join-Path $PSScriptRoot 'README-package.md') (Join-Path $package 'README.txt') -Force
  $archive = Join-Path $repoRoot 'dist\THCSKL-Windows.zip'
  Compress-Archive -Path $package -DestinationPath $archive -Force
  Write-Host "API: $repoRoot\target\release\sac-server.exe"
  Write-Host "Agent: $repoRoot\target\release\sac-agent.exe"
  Write-Host "Screen Client: $repoRoot\target\release\sac-screen-client.exe"
  Write-Host "Ứng dụng desktop: $repoRoot\target\release\sac-admin-desktop.exe"
  Write-Host "Gói triển khai: $archive"
} finally {
  Pop-Location
}
