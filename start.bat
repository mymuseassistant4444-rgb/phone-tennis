@echo off
chcp 65001 >nul
title Phone Tennis - Cloudflare Tunnel
cd /d %~dp0
echo ================================
echo  Phone Tennis - Cloudflare Tunnel
echo ================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js is not installed.
  echo     Download it from https://nodejs.org (LTS version) and run this file again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing dependencies (first run only)...
  call npm install
  if errorlevel 1 (
    echo [X] npm install failed. Check your internet connection and run again.
    pause
    exit /b 1
  )
)

echo Starting the game server...
start "Phone Tennis Server" cmd /k "node server.js"
timeout /t 3 /nobreak >nul

if not exist cloudflared.exe (
  where cloudflared >nul 2>nul
  if errorlevel 1 (
    echo [X] cloudflared.exe is not next to this file.
    echo     The ready-to-run ZIP includes it. Or install it once and put it here.
    pause
    exit /b 1
  )
  set CLOUDFLARED=cloudflared
) else (
  set CLOUDFLARED=cloudflared.exe
)

echo.
echo Starting the free Cloudflare Tunnel (no account needed)...
echo Your public link (https://....trycloudflare.com) will appear below.
echo Open it on the PC, scan the QR code with your phone, and play.
echo NOTE: the link changes every time you run this file.
echo.
%CLOUDFLARED% tunnel --url http://localhost:3000
pause
