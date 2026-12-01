@echo off
rem Full check: frontend tsc + eslint + vitest, then backend cargo test.
call "%~dp0_msvc.bat" npm run check
if errorlevel 1 exit /b 1
call "%~dp0_msvc.bat" cargo test --manifest-path src-tauri\Cargo.toml --lib
