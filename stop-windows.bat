@echo off
setlocal EnableExtensions
title MyLight Panel - Stop
cd /d "%~dp0"

set "PANEL_PORT=4100"
if exist ".env" (
  for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
    if /I "%%A"=="PORT" set "PANEL_PORT=%%B"
  )
)

echo Menghentikan MyLight Panel di port %PANEL_PORT%...
set "FOUND=0"
for /f "tokens=5" %%P in ('netstat -aon ^| findstr /R ":%PANEL_PORT% .*LISTENING"') do (
  set "FOUND=1"
  taskkill /F /PID %%P >nul 2>&1
  echo [OK] Proses PID %%P dihentikan.
)

if "%FOUND%"=="0" (
  echo [INFO] MyLight Panel tidak sedang berjalan di port %PANEL_PORT%.
)

echo.
pause
