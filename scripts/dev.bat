@echo off
rem Dev mode with hot reload. Same as "npm run tauri dev" but:
rem   1) initializes the MSVC environment (see _msvc.bat)
rem   2) frees a stale Vite port left behind by a previous crashed session
rem
rem Without step 2 you get:
rem   Error: Port 1420 is already in use
rem   Error The "beforeDevCommand" terminated with a non-zero status code.
rem because killing the app window does not kill the node/Vite process.

for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":1420" ^| findstr /c:"LISTENING"') do (
  echo [dev] freeing port 1420 ^(pid %%p^)
  taskkill /f /pid %%p >nul 2>&1
)

call "%~dp0_msvc.bat" npx tauri dev
