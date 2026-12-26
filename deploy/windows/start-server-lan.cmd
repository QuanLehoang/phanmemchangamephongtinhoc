@echo off
setlocal
set "THCSKL_LAN_SCRIPT=%~dp0start-server-lan.ps1"
powershell.exe -NoProfile -Command "$ErrorActionPreference = 'Stop'; $quote = [char]34; $arguments = '-NoProfile -NoExit -ExecutionPolicy Bypass -File ' + $quote + $env:THCSKL_LAN_SCRIPT + $quote; Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -ArgumentList $arguments"
if errorlevel 1 pause
