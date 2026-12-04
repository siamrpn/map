@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

echo.
echo ============================================================
echo    Map OCR System - Stop All Services
echo    Author: laowang
echo ============================================================
echo.

echo Stopping services on ports: 5000, 8000, 8001, 8003
echo.

:: Stop services by port
set "KILLED=0"

for %%p in (5000 8000 8001 8003) do (
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr :%%p ^| findstr LISTENING 2^>nul') do (
        echo [STOP] Killing service on port %%p (PID: %%a)
        taskkill /F /PID %%a >nul 2>&1
        if !errorlevel! equ 0 (
            set /a KILLED+=1
        )
    )
)

echo.
if %KILLED% gtr 0 (
    echo [OK] Stopped %KILLED% service(s)
) else (
    echo [INFO] No services found running on target ports
)

echo.
echo ============================================================
echo   All services stopped.
echo ============================================================
echo.
pause
