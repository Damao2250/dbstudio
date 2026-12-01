@echo off
setlocal enabledelayedexpansion
rem ============================================================
rem Run a command inside the MSVC environment (Windows only).
rem
rem WHY THIS EXISTS:
rem   Git Bash / MSYS2 puts /usr/bin/link.exe (coreutils "link") on PATH.
rem   It shadows MSVC's link.exe, so cargo fails at the link step with:
rem       link: missing operand after '\377\376'
rem   When cargo fails, "tauri dev" silently keeps using the last
rem   successfully built binary -- the frontend updates but backend
rem   commands report "Command xxx not found".
rem
rem USAGE:
rem   scripts\_msvc.bat cargo test --lib
rem   scripts\_msvc.bat cargo build
rem ============================================================

set "VCVARS="

rem --- 1) try vswhere ---
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if exist "%VSWHERE%" (
  for /f "usebackq tokens=*" %%i in (`"%VSWHERE%" -latest -products * -property installationPath`) do (
    if exist "%%i\VC\Auxiliary\Build\vcvars64.bat" set "VCVARS=%%i\VC\Auxiliary\Build\vcvars64.bat"
  )
)

rem --- 2) probe common install layouts ---
if not defined VCVARS (
  for /d %%v in ("%ProgramFiles%\Microsoft Visual Studio\*") do (
    for /d %%e in ("%%v\*") do (
      if exist "%%e\VC\Auxiliary\Build\vcvars64.bat" set "VCVARS=%%e\VC\Auxiliary\Build\vcvars64.bat"
    )
  )
)
if not defined VCVARS (
  for /d %%v in ("%ProgramFiles(x86)%\Microsoft Visual Studio\*") do (
    for /d %%e in ("%%v\*") do (
      if exist "%%e\VC\Auxiliary\Build\vcvars64.bat" set "VCVARS=%%e\VC\Auxiliary\Build\vcvars64.bat"
    )
  )
)

if not defined VCVARS (
  echo [ERROR] vcvars64.bat not found.
  echo         Install Visual Studio Build Tools with the "Desktop development with C++" workload.
  exit /b 1
)

call "!VCVARS!" >nul
if errorlevel 1 (
  echo [ERROR] failed to initialize MSVC environment: !VCVARS!
  exit /b 1
)

cd /d "%~dp0.."
%*
