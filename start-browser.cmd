@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
node scripts/pair-browser.cjs
if errorlevel 1 echo See docs/browser.md for troubleshooting.
pause
