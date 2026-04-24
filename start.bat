@echo off
setlocal
set ROOT=%~dp0

echo ============================================
echo  Geminicua - Single Server
echo ============================================
echo.

:: ── Dependencies ──────────────────────────────────────────────────────────────
echo [1/2] Checking dependencies...
cd /d "%ROOT%"
if not exist "node_modules" (
  echo Installing dependencies...
  npm install
  if errorlevel 1 ( echo ERROR: npm install failed & pause & exit /b 1 )
  echo Installing Playwright Chromium browser...
  node node_modules/.bin/playwright install chromium
  if errorlevel 1 ( echo ERROR: Playwright install failed & pause & exit /b 1 )
) else (
  echo Already installed.
)

:: ── .env check ────────────────────────────────────────────────────────────────
if not exist ".env" (
  echo.
  echo WARNING: .env not found.
  echo Copy .env.example to .env and add your GOOGLE_API_KEY.
  echo.
  pause
)

:: ── Launch ────────────────────────────────────────────────────────────────────
echo.
echo [2/2] Starting Geminicua...
start "Geminicua" cmd /k "cd /d "%ROOT%" && npm start"

echo.
echo Server launched. Open http://localhost:3000 in your browser.
echo.
endlocal
