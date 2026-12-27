@echo off
set "PROJECT_DIR=C:\Users\yyex1\Desktop\记账apk"
cd /d "%PROJECT_DIR%"
echo 当前目录：%CD%
git status
git push -u origin main
pause
