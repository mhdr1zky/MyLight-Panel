@echo off
setlocal EnableExtensions
title MyLight Panel - Desktop Launcher
cd /d "%~dp0"

echo ========================================================
echo   MyLight Panel - Multi-Server SSH/SFTP Dashboard
echo ========================================================
echo.

:: 1. Cek apakah Node.js sudah terpasang
where node >nul 2>&1
if %ERRORLEVEL% neq 0 (
  echo [!] Node.js belum terpasang di komputer Anda.
  where winget >nul 2>&1
  if %ERRORLEVEL% equ 0 (
    echo.
    set /p INSTALL_NODE="Pasang Node.js LTS otomatis sekarang via winget? (Y/N): "
    if /I "%INSTALL_NODE%"=="Y" (
      winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
      echo.
      echo [OK] Jika instalasi selesai, TUTUP jendela ini lalu klik ganda start-windows.bat lagi.
      pause
      exit /b 0
    )
  )
  echo.
  echo Silakan unduh dan pasang Node.js LTS dari: https://nodejs.org/
  echo Setelah selesai, klik ganda start-windows.bat kembali.
  pause
  exit /b 1
)

:: 2. Cek versi Node.js (minimal 18)
for /f "tokens=1 delims=." %%v in ('node -v') do set "NODE_MAJOR=%%v"
set "NODE_MAJOR=%NODE_MAJOR:v=%"
if %NODE_MAJOR% LSS 18 (
  echo [!] Versi Node.js Anda terlalu lama (terdeteksi v%NODE_MAJOR%). Minimal Node.js 18+.
  echo Silakan perbarui dari: https://nodejs.org/
  pause
  exit /b 1
)

:: 3. Install dependensi otomatis jika belum ada
if not exist "node_modules" (
  echo [1/4] Memasang paket root...
  call npm.cmd install --no-audit --no-fund
  if %ERRORLEVEL% neq 0 goto :error
)

if not exist "server\node_modules" (
  echo [2/4] Memasang paket server...
  call npm.cmd --prefix server install --no-audit --no-fund
  if %ERRORLEVEL% neq 0 goto :error
)

if not exist "client\node_modules" (
  echo [3/4] Memasang paket tampilan (client)...
  call npm.cmd --prefix client install --no-audit --no-fund
  if %ERRORLEVEL% neq 0 goto :error
)

:: 4. Build otomatis jika belum pernah di-build
if not exist "server\dist\index.js" (
  echo [4/4] Mem-build server & tampilan untuk pertama kali (mohon tunggu)...
  call npm.cmd run build
  if %ERRORLEVEL% neq 0 goto :error
) else if not exist "client\dist\index.html" (
  echo [4/4] Mem-build tampilan untuk pertama kali (mohon tunggu)...
  call npm.cmd --prefix client run build
  if %ERRORLEVEL% neq 0 goto :error
)

:: 5. Baca port custom jika ada di .env (default 4100)
set "PANEL_PORT=4100"
if exist ".env" (
  for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
    if /I "%%A"=="PORT" set "PANEL_PORT=%%B"
  )
)

echo.
echo [OK] Menjalankan MyLight Panel di http://127.0.0.1:%PANEL_PORT%
echo      JANGAN tutup jendela ini selama memakai panel.
echo      (Untuk berhenti, tekan Ctrl+C atau jalankan stop-windows.bat)
echo.

:: Buka browser setelah jeda singkat agar server sempat menyala
start "" /b powershell -NoProfile -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:%PANEL_PORT%'"

call npm.cmd run start
pause
exit /b 0

:error
echo.
echo [ERROR] Terjadi masalah saat instalasi atau build.
echo Pastikan koneksi internet aktif lalu coba jalankan start-windows.bat lagi.
pause
exit /b 1
