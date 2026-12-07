@echo off
chcp 65001 >nul
title Trust WhatsApp Bot
cd /d "%~dp0"

echo ============================================
echo    بوت واتساب - ترست لمعدات المخابز
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [!] مفيش Node.js متسطّب على الجهاز.
  echo [!] هنفتح لك صفحة التحميل. نزّل النسخة LTS وثبّتها: Next ثم Next ثم Install.
  echo [!] وبعد ما تخلص، شغّل الملف ده تاني.
  echo.
  start "" https://nodejs.org/ar/download
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo [*] أول تشغيل: بننزّل الملفات المطلوبة. استنى دقيقة أو دقيقتين.
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo [!] حصلت مشكلة وانت بتنزّل الملفات. اتأكد إن النت شغال وجرب تاني.
    echo.
    pause
    exit /b 1
  )
  echo.
  echo [*] خلصنا التحميل.
  echo.
)

echo [*] بنشغّل البوت دلوقتي... سيب الشباك ده مفتوح ومتقفلوش.
echo [*] أول مرة هيطلع كود من 8 حروف. دخّله في واتساب:
echo     الاعدادات - الاجهزة المرتبطة - ربط جهاز - الربط بكود
echo.
call npm start
echo.
echo [!] البوت وقف. لو فيه رسالة خطأ فوق، صوّرها وابعتها.
echo.
pause
