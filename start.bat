@echo off
setlocal
set ROOT=%~dp0

echo ============================================
echo  Geminicua - Browser Agent + Orchestrator
echo ============================================
echo.

:: ── Browser Agent ────────────────────────────────────────────────────────────
echo [1/4] Checking browser agent dependencies...
cd /d "%ROOT%gemini-3-flash"
if not exist "node_modules" (
  echo Installing browser agent dependencies...
  npm install
  if errorlevel 1 ( echo ERROR: npm install failed for browser agent & pause & exit /b 1 )
  echo Installing Playwright Chromium browser...
  node node_modules/.bin/playwright install chromium
  if errorlevel 1 ( echo ERROR: Playwright install failed & pause & exit /b 1 )
) else (
  echo Already installed.
)

:: ── .env check (browser agent) ───────────────────────────────────────────────
if not exist ".env" (
  echo.
  echo WARNING: gemini-3-flash\.env not found.
  echo Copy .env.example to .env and add your GOOGLE_API_KEY.
  echo.
  pause
)

:: ── Orchestrator ──────────────────────────────────────────────────────────────
echo.
echo [2/4] Checking orchestrator dependencies...
cd /d "%ROOT%orchestrator"
if not exist "node_modules" (
  echo Installing orchestrator dependencies...
  npm install
  if errorlevel 1 ( echo ERROR: npm install failed for orchestrator & pause & exit /b 1 )
) else (
  echo Already installed.
)

:: ── .env check (orchestrator) ────────────────────────────────────────────────
if not exist ".env" (
  echo.
  echo WARNING: orchestrator\.env not found.
  echo Copy .env.example to .env and add your GOOGLE_API_KEY.
  echo.
  pause
)

:: ── Launch ────────────────────────────────────────────────────────────────────
echo.
echo [3/4] Starting Browser Agent...
start "Browser Agent" cmd /k "cd /d "%ROOT%gemini-3-flash" && npm run start"

echo [4/4] Waiting for Browser Agent to be ready on http://localhost:3000...
:wait_loop
timeout /t 2 /nobreak >nul
curl -s -o nul -w "%%{http_code}" http://localhost:3000 | findstr /r "^[2345]" >nul 2>&1
if errorlevel 1 (
  echo   Still waiting...
  goto wait_loop
)
echo   Browser Agent is up.

echo Starting Orchestrator...
start "Orchestrator" cmd /k "cd /d "%ROOT%orchestrator" && npm run start"

echo.
echo Both services launched. Open http://localhost:3000 in your browser.
echo.
endlocal
