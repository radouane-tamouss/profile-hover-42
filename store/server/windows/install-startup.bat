@echo off
setlocal

call :find_node
if defined NODE_EXE goto :have_node

echo Node.js ^(v18+^) was not found on Windows.
where winget >nul 2>&1
if errorlevel 1 (
  echo winget is not available. Please install Node.js LTS from https://nodejs.org and run this script again.
  pause
  exit /b 1
)

echo Installing Node.js LTS via winget...
winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
call :find_node
if not defined NODE_EXE (
  echo Could not locate node.exe after installation.
  echo Try closing this window and running install-startup.bat again, or install from https://nodejs.org
  pause
  exit /b 1
)

:have_node
echo Using Node.js: %NODE_EXE%

set "SCRIPT_DIR=%~dp0"
set "TARGET=%SCRIPT_DIR%start-server.vbs"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "SHORTCUT=%STARTUP%\1337-Profile-Hover-Server.lnk"

powershell -NoProfile -Command ^
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('%SHORTCUT%');" ^
  "$s.TargetPath = 'wscript.exe';" ^
  "$s.Arguments = '\"%TARGET%\"';" ^
  "$s.WorkingDirectory = '%SCRIPT_DIR%';" ^
  "$s.Description = '1337 Discord Profile Hover local server';" ^
  "$s.Save()"

echo Installed Windows startup shortcut:
echo   %SHORTCUT%
echo.
echo Starting local server now...
wscript.exe "%TARGET%"
echo Done.
pause
exit /b 0

:find_node
set "NODE_EXE="
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe" & exit /b 0
if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe" & exit /b 0
if exist "%LocalAppData%\Programs\nodejs\node.exe" set "NODE_EXE=%LocalAppData%\Programs\nodejs\node.exe" & exit /b 0
for /f "delims=" %%I in ('where node 2^>nul') do (
  set "NODE_EXE=%%I"
  exit /b 0
)
exit /b 1
