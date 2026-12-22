@echo off
setlocal

set "SHORTCUT=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\1337-Profile-Hover-Server.lnk"

if exist "%SHORTCUT%" (
  del "%SHORTCUT%"
  echo Removed Windows startup shortcut.
) else (
  echo Startup shortcut was not installed.
)

powershell -NoProfile -Command ^
  "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*local-server.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"

echo Stopped any running local server.
pause
