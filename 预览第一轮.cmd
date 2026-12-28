@echo off
cd /d "%~dp0"
if not exist node_modules call npm.cmd ci
if errorlevel 1 goto failed
call npm.cmd run build
if errorlevel 1 goto failed
echo.
echo Preview: http://127.0.0.1:4174
echo Open this address in your browser. Keep this window open.
call npm.cmd run preview
goto end
:failed
echo Preview could not start. See the error above.
pause
:end
