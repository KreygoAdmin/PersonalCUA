@echo off
cd /d "%~dp0"

echo Starting Browser Agent...
start "Browser Agent" cmd /k "npm run start"

echo Starting Orchestrator...
cd /d "%~dp0\..\orchestrator"
if not exist "node_modules" (
  echo Installing orchestrator dependencies...
  npm install
)
start "Orchestrator" cmd /k "npm run start"
