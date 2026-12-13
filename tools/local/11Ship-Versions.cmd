@echo off
setlocal
set "SHIP11_VERSIONS_SERVER=%~dp0versions\server.mjs"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; & node.exe $env:SHIP11_VERSIONS_SERVER --open; exit $LASTEXITCODE"
set "code=%errorlevel%"
exit /b %code%
