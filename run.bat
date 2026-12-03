@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js versi 18 atau lebih baru belum terpasang.
  echo Unduh dari https://nodejs.org/ lalu jalankan file ini lagi.
  pause
  exit /b 1
)
node server.js
pause
