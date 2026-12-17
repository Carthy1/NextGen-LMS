@echo off
rem Starts the LIMS server on this PC (the central host). Keep this window open, or install it as a service (see docs\DEPLOYMENT.md).
cd /d "%~dp0"
if not exist node_modules ( echo Installing dependencies... & call npm install --omit=dev )
node server\index.js
pause
