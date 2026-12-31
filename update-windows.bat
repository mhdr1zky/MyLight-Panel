@echo off
setlocal EnableExtensions
title MyLight Panel - Update
cd /d "%~dp0"

echo ========================================================
echo   Memperbarui MyLight Panel...
echo ========================================================
echo.

where git >nul 2>&1
if %ERRORLEVEL% neq 0 (
  echo [!] Git belum terpasang. Unduh versi terbaru dari GitHub secara manual.
  pause
  exit /b 1
)

echo [1/4] Mengambil pembaruan terbaru dari GitHub...
git pull --ff-only
if %ERRORLEVEL% neq 0 (
  echo [!] Gagal git pull. Pastikan tidak ada perubahan lokal yang bentrok.
  pause
  exit /b 1
)

echo [2/4] Memperbarui dependensi...
call npm.cmd install --no-audit --no-fund
call npm.cmd --prefix server install --no-audit --no-fund
call npm.cmd --prefix client install --no-audit --no-fund

echo [3/4] Mem-build ulang aplikasi...
call npm.cmd run build
if %ERRORLEVEL% neq 0 (
  echo [ERROR] Build gagal!
  pause
  exit /b 1
)

echo.
echo [4/4] Selesai! Jika MyLight Panel sedang berjalan, jalankan stop-windows.bat lalu start-windows.bat.
pause
