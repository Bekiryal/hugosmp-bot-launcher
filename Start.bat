@echo off
setlocal
cd /d "%~dp0"
set "APP_NODE=%~dp0runtime\node.exe"
if not exist "%APP_NODE%" set "APP_NODE=node"
"%APP_NODE%" --version >nul 2>nul
if errorlevel 1 (
  echo Node.js wurde nicht gefunden. Bitte den Installer aus einem GitHub Release verwenden oder Node.js 22.13+ installieren.
  pause
  exit /b 1
)
"%APP_NODE%" scripts\launcher.js start
if errorlevel 1 (
  echo.
  echo Start fehlgeschlagen. Pruefe Installation, Port und .env-Konfiguration.
  pause
  exit /b 1
)
endlocal
