@echo off
chcp 65001 >nul
title Trust WhatsApp Bot
cd /d "%~dp0"

echo ============================================
echo    بوت واتساب - ترست لمعدات المخابز
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 goto NONODE

if not exist node_modules goto INSTALL
goto RUN

:INSTALL
echo [*] أول تشغيل: بننزّل الملفات المطلوبة. استنى شوية، ممكن تاخد دقيقة أو دقيقتين.
echo.
call npm install --no-audit --no-fund
if errorlevel 1 goto NPMFAIL
echo.
echo [*] خلصنا التحميل.
echo.

:RUN
echo [*] بنشغّل البوت دلوقتي... سيب الشباك ده مفتوح ومتقفلوش.
echo [*] أول مرة هيطلع كود من 8 حروف، دخّله في واتساب: الإعدادات - الأجهزة المرتبطة - ربط جهاز - الربط بكود.
echo.
call npm start
echo.
echo [!] البوت وقف. لو فيه رسالة خطأ فوق، صوّرها وابعتلي.
echo.
pause
exit /b 0

:NONODE
echo [!] مفيش Node.js متسطّب على الجهاز.
echo [!] هنفتح لك صفحة التحميل. نزّل النسخة LTS وثبّتها (Next - Next - Install).
echo [!] وبعد ما تخلص، شغّل الملف ده تاني.
echo.
start "" https://nodejs.org/ar/download
echo.
pause
exit /b 1

:NPMFAIL
echo [!] حصلت مشكلة وانت بتنزّل الملفات. اتأكد إن النت شغال وجرب تاني.
echo.
pause
exit /b 1
