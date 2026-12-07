@echo off
setlocal
node "%~dp0versions\server.mjs" --open
set "code=%errorlevel%"
if not "%code%"=="0" pause
exit /b %code%
