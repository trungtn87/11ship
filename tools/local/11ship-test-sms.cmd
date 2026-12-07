@echo off
setlocal
chcp 65001 >nul
set "DBL=0"
echo %cmdcmdline% | find /i "%~nx0" >nul && set "DBL=1"
where node >nul 2>nul
if errorlevel 1 (
  echo Khong tim thay Node.js. Cai Node.js theo .node-version roi thu lai.
  set "code=1"
  goto finish
)
pushd "%~dp0..\.."
node scripts\test-sms-inbox.mjs
set "code=%errorlevel%"
popd
:finish
if "%DBL%"=="1" if not "%SHIP11_NO_PAUSE%"=="1" (
  echo.
  pause
)
exit /b %code%
