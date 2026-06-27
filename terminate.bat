@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo        JARVIS TERMINATE
echo ============================================
echo.

REM ─── Kill only processes on port 3001 ───
echo [Port 3001] Searching for listeners...
set "FOUND="
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3001 " ^| findstr "LISTENING"') do (
    echo   Killing PID %%a
    taskkill /PID %%a /F >nul 2>&1
    set FOUND=1
)
if not defined FOUND echo   No listeners on port 3001

REM ─── Kill JARVIS-specific windows ───
echo.
echo [Processes] Closing JARVIS windows...
taskkill /FI "WINDOWTITLE eq JARVIS*" /F >nul 2>&1

REM ─── Kill STT python if running ───
echo.
echo [STT] Checking for whisper server...
for /f "tokens=2" %%a in ('tasklist /FI "IMAGENAME eq python.exe" /FO CSV /NH 2^>nul ^| findstr /I "whisper"') do (
    echo   Killing Python PID %%a
    taskkill /PID %%a /F >nul 2>&1
)

echo.
echo ============================================
echo All JARVIS processes terminated.
echo ============================================
echo.
