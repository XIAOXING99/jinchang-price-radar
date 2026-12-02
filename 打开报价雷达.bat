@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20 or newer is required.
  pause
  exit /b 1
)
node launcher.mjs
if errorlevel 1 (
  echo Startup failed. Send the error text from this window.
  pause
)
