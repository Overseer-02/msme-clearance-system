@echo off
cd /d "%~dp0"
echo Starting Cabuyao MSME Compliance Portal locally...
start "" http://localhost:3000
node server.js
pause
