@echo off
rem Production build.
call "%~dp0_msvc.bat" npx tauri build
