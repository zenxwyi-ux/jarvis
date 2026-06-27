@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo.
echo ============================================
echo          JARVIS-OS v2.0
echo     AI Assistant Orchestrator
echo ============================================
echo.

REM ─── Cleanup only our ports ───
echo [Port Cleanup] Freeing port 3001...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3001 " ^| findstr "LISTENING"') do (
    taskkill /PID %%a /F >nul 2>&1 && echo   Killed PID %%a
)
timeout /t 1 /nobreak >nul

REM ─── Check prerequisites ───
where bun >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Bun is not installed. Install from https://bun.sh
    pause
    exit /b 1
)

where curl >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [WARN] curl not found - will use PowerShell for health checks
)

REM ─── Start Ollama (if available) ───
set "OLLAMA_PATH="
where ollama >nul 2>nul && set OLLAMA_PATH=ollama
if not defined OLLAMA_PATH if exist "%LOCALAPPDATA%\Programs\Ollama\ollama.exe" set "OLLAMA_PATH=%LOCALAPPDATA%\Programs\Ollama\ollama.exe"
if not defined OLLAMA_PATH if exist "%PROGRAMFILES%\Ollama\ollama.exe" set "OLLAMA_PATH=%PROGRAMFILES%\Ollama\ollama.exe"

if defined OLLAMA_PATH (
    echo [Ollama] Found at !OLLAMA_PATH!
    setx OLLAMA_ORIGINS "*" >nul 2>&1
    echo [Ollama] Starting server...
    start /b "" "!OLLAMA_PATH!" serve >nul 2>&1
    
    echo [Ollama] Waiting for server...
    set "OLLAMA_READY="
    for /l %%i in (1,1,15) do (
        >nul 2>&1 curl -s http://localhost:11434 && set OLLAMA_READY=1 && goto :ollama_ok
        >nul 2>&1 powershell -Command "try{$r=Invoke-WebRequest -Uri 'http://localhost:11434' -TimeoutSec 2;$r.StatusCode}catch{}" && set OLLAMA_READY=1 && goto :ollama_ok
        timeout /t 2 /nobreak >nul
    )
    :ollama_ok
    if defined OLLAMA_READY (echo [Ollama] Ready) else (echo [Ollama] Not responding - continuing anyway)
) else (
    REM Check if Ollama is already running on port 11434 (installed but not on PATH)
    >nul 2>&1 powershell -Command "try{$r=Invoke-WebRequest -Uri 'http://localhost:11434' -TimeoutSec 2;$r.StatusCode}catch{}" && (
        echo [Ollama] Already running on port 11434
    ) || (
        echo [Ollama] Not found - cloud-only mode ^(type /setprovider groq in chat^)
    )
)
echo.

REM ─── Check for Python STT server ───
where python >nul 2>nul
if %ERRORLEVEL% equ 0 (
    if exist "tools\whisper-server.py" (
        echo [STT] Starting Whisper server...
        start "JARVIS STT" /min cmd /c "python tools\whisper-server.py"
        timeout /t 2 /nobreak >nul
    )
)

REM ─── Start JARVIS Server ───
echo.
echo [JARVIS] Starting server...
echo   Server:    http://localhost:3001
echo   WebSocket: ws://localhost:3001/ws
echo   API:       http://localhost:3001/api/health
echo.

start "JARVIS Server" /min cmd /c "bun run src\server\server.ts"

REM ─── Health check ───
echo [Health] Waiting for server...
set "SERVER_READY="
for /l %%i in (1,1,10) do (
    >nul 2>&1 curl -s http://localhost:3001/api/health && set SERVER_READY=1 && goto :server_ok
    timeout /t 2 /nobreak >nul
)
:server_ok

echo.
echo ============================================
if defined SERVER_READY (
    echo  JARVIS is ready at http://localhost:3001
) else (
    echo  Server may still be starting...
    echo  Check at http://localhost:3001/api/health
)
echo ============================================
echo.
echo Quick commands in chat:
echo   /help           Show all commands
echo   /search [q]     Web search
echo   /setprovider p  Switch AI provider
echo   /clear          Clear history
echo.

exit /b 0
