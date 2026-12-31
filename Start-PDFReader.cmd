@echo off
setlocal EnableExtensions
title PDFReader
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js 18 or newer is required to run PDFReader.
  echo Install Node.js, then run this file again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\vite\bin\vite.js" (
  echo Installing PDFReader dependencies for first-time setup...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo npm install failed. Check your network connection and try again.
    echo.
    pause
    exit /b 1
  )
)

echo Building PDFReader...
call npm run build
if errorlevel 1 (
  echo.
  echo Build failed. Fix the errors shown above and run this file again.
  echo.
  pause
  exit /b 1
)

set "PDFREADER_URL=http://127.0.0.1:4173/"
echo.
echo Starting PDFReader at %PDFREADER_URL%
echo Keep this window open while you use the app. Press Ctrl+C to stop.
echo.

start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 1800; Start-Process '%PDFREADER_URL%'"
call npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
if errorlevel 1 (
  echo.
  echo PDFReader could not start. Port 4173 may already be in use.
  echo Close any other PDFReader window and try again.
  echo.
  pause
)
endlocal
