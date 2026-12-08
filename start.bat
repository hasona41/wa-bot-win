@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title Trust WhatsApp Bot

echo ============================================
echo    Trust WhatsApp Bot
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 goto NONODE

if exist node_modules goto RUN

echo [*] First run: installing the required packages. This takes a minute or two.
echo.
call npm install --no-audit --no-fund
if errorlevel 1 goto NPMFAIL
echo.
echo [*] Packages installed.
echo.

:RUN
echo [*] Starting the bot. Keep this window open while it runs.
echo [*] A pairing code will appear below. On the phone that holds the
echo     WhatsApp account for this number, open:
echo     Settings - Linked devices - Link a device - Link with phone number instead
echo     and type the code.
echo.
call npm start
echo.
echo [!] The bot stopped. If an error is shown above, take a photo of this window.
echo.
pause
exit /b 0

:NONODE
echo [!] Node.js is not installed on this PC.
echo [!] Opening the download page now. Install the LTS version
echo     (Next, Next, Install), then run this file again.
echo.
start "" https://nodejs.org/en/download
echo.
pause
exit /b 1

:NPMFAIL
echo [!] Installing the packages failed. Check the internet connection and run this file again.
echo.
pause
exit /b 1
