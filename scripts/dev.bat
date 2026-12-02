@echo off
rem Dev mode with hot reload. Same as "npm run tauri dev" but:
rem   1) initializes the MSVC environment (see _msvc.bat)
rem   2) frees a stale Vite port left behind by a previous crashed session
rem   3) warns if the dev port is blocked by a Windows reserved port range
rem
rem Without step 2 you get:
rem   Error: Port 1520 is already in use
rem   Error The "beforeDevCommand" terminated with a non-zero status code.
rem because killing the app window does not kill the node/Vite process.

set DEV_PORT=1520

rem Windows (Hyper-V / WinNAT / Docker) may reserve a block of TCP ports. Binding
rem a reserved port fails with "EACCES: permission denied ::1:1520" and no amount
rem of retrying helps. Probe the port with node (locale independent) and explain
rem the fix instead of letting Vite die with a cryptic error.
node -e "const s=require('net').createServer();s.on('error',e=>{console.log(e.code);process.exit(1)});s.listen(+process.argv[1],'127.0.0.1',()=>{s.close();process.exit(0)})" %DEV_PORT% >"%TEMP%\dbstudio-devport.txt" 2>&1
if errorlevel 1 (
  findstr /c:"EACCES" "%TEMP%\dbstudio-devport.txt" >nul && (
    echo [dev] ERROR: port %DEV_PORT% is blocked by a Windows reserved port range.
    echo [dev] See: netsh interface ipv4 show excludedportrange protocol=tcp
    echo [dev] Fix it in an admin shell:
    echo [dev]   net stop winnat ^&^& netsh int ipv4 set dynamicport tcp start=49152 num=16384 ^&^& net start winnat
    echo [dev] ...or pick another port in vite.config.ts and src-tauri/tauri.conf.json.
    exit /b 1
  )
)

for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":%DEV_PORT%" ^| findstr /c:"LISTENING"') do (
  echo [dev] freeing port %DEV_PORT% ^(pid %%p^)
  taskkill /f /pid %%p >nul 2>&1
)

for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":%DEV_PORT%" ^| findstr /c:"LISTENING"') do (
  echo [dev] freeing port %DEV_PORT% ^(pid %%p^)
  taskkill /f /pid %%p >nul 2>&1
)

call "%~dp0_msvc.bat" npx tauri dev
