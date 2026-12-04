@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
title 光纤链路识别系统 - 完整服务启动器

echo ============================================================
echo   光纤链路识别系统 - 完整服务启动器
echo   老王出品，必属精品！
echo ============================================================
echo.

REM 获取脚本所在目录
set "SCRIPT_DIR=%~dp0"
cd /d "%SCRIPT_DIR%"

echo [INFO] 工作目录: %SCRIPT_DIR%
echo.

REM ============================================================
REM 服务端口配置
REM ============================================================
set "PORT_TILE=8001"
set "PORT_HTTP=8000"
set "PORT_OCR=5000"
set "PORT_UNET=8003"
set "MAX_RETRIES=12"
set "RETRY_DELAY=5"

echo [配置] 服务端口:
echo   - 瓦片服务器:   %PORT_TILE%
echo   - HTTP服务:     %PORT_HTTP%
echo   - OCR服务:      %PORT_OCR%
echo   - U-Net服务:    %PORT_UNET% (可选)
echo.

REM ============================================================
REM 创建日志目录
REM ============================================================
if not exist "logs" mkdir logs
echo [INFO] 日志目录: %SCRIPT_DIR%logs
echo.

REM ============================================================
REM 检查Python环境
REM ============================================================
echo [检查] 验证Python环境...
python --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python未安装或未添加到PATH！
    pause
    exit /b 1
)
echo [OK] Python环境正常
echo.

REM ============================================================
REM 检查必要文件
REM ============================================================
echo [检查] 验证服务文件...
set "FILES_OK=1"

if not exist "mbtiles_tile_server_8001.py" (
    echo [ERROR] 找不到: mbtiles_tile_server_8001.py
    set "FILES_OK=0"
)
if not exist "ocr-mbtiles.py" (
    echo [ERROR] 找不到: ocr-mbtiles.py
    set "FILES_OK=0"
)

if "%FILES_OK%"=="0" (
    echo [ERROR] 必要文件缺失，无法启动！
    pause
    exit /b 1
)
echo [OK] 服务文件检查通过
echo.

REM ============================================================
REM 清理已有进程
REM ============================================================
echo [清理] 检查并关闭已有进程...
for %%p in (%PORT_TILE% %PORT_HTTP% %PORT_OCR% %PORT_UNET%) do (
    for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":%%p" ^| findstr "LISTENING" 2^>nul') do (
        echo [清理] 关闭端口%%p进程: %%a
        taskkill /F /PID %%a >nul 2>&1
    )
)
echo [OK] 端口清理完成
echo.

echo ============================================================
echo   启动所有服务
echo ============================================================
echo.

REM ============================================================
REM 1. 启动瓦片服务器 (端口 8001)
REM ============================================================
echo [1/4] 启动瓦片服务器 (端口 %PORT_TILE%)...
start "瓦片服务器-%PORT_TILE%" /min cmd /c "cd /d "%SCRIPT_DIR%" && python mbtiles_tile_server_8001.py > logs\tile_server.log 2>&1"
timeout /t 3 >nul
echo [OK] 瓦片服务器已启动
echo.

REM ============================================================
REM 2. 启动HTTP服务 (端口 8000)
REM ============================================================
echo [2/4] 启动HTTP静态服务 (端口 %PORT_HTTP%)...
start "HTTP服务-%PORT_HTTP%" /min cmd /c "cd /d "%SCRIPT_DIR%" && python -m http.server %PORT_HTTP% > logs\http_server.log 2>&1"
timeout /t 2 >nul
echo [OK] HTTP服务已启动
echo.

REM ============================================================
REM 3. 启动OCR服务 (端口 5000)
REM ============================================================
echo [3/4] 启动OCR识别服务 (端口 %PORT_OCR%)...
echo [INFO] OCR服务初始化较慢，请耐心等待（约30秒）
start "OCR服务-%PORT_OCR%" /min cmd /c "cd /d "%SCRIPT_DIR%" && python ocr-mbtiles.py > logs\ocr_service.log 2>&1"
echo [OK] OCR服务启动中...
echo.

REM ============================================================
REM 4. 启动U-Net服务 (端口 8003) - 可选
REM ============================================================
if exist "unet-segmentation-service.py" (
    echo [4/4] 启动U-Net分割服务 (端口 %PORT_UNET%)...
    start "U-Net服务-%PORT_UNET%" /min cmd /c "cd /d "%SCRIPT_DIR%" && python unet-segmentation-service.py > logs\unet_service.log 2>&1"
    echo [OK] U-Net服务已启动
) else (
    echo [4/4] U-Net服务文件不存在，跳过
)
echo.

REM ============================================================
REM 健康检查
REM ============================================================
echo ============================================================
echo   等待服务启动并进行健康检查
echo ============================================================
echo.

set "RETRY_COUNT=0"
set "ALL_HEALTHY=0"

:health_loop
set /a RETRY_COUNT+=1
if %RETRY_COUNT% gtr %MAX_RETRIES% goto health_done

echo [健康检查] 尝试 %RETRY_COUNT%/%MAX_RETRIES%...

REM 检查瓦片服务器
curl -s -o nul -w "%%{http_code}" http://localhost:%PORT_TILE%/health > temp_health.txt 2>nul
set /p TILE_STATUS=<temp_health.txt
if "%TILE_STATUS%"=="200" (
    echo   [OK] 瓦片服务器 :%PORT_TILE% - 正常
    set "TILE_OK=1"
) else (
    echo   [..] 瓦片服务器 :%PORT_TILE% - 等待中
    set "TILE_OK=0"
)

REM 检查OCR服务
curl -s -o nul -w "%%{http_code}" http://localhost:%PORT_OCR%/health > temp_health.txt 2>nul
set /p OCR_STATUS=<temp_health.txt
if "%OCR_STATUS%"=="200" (
    echo   [OK] OCR服务 :%PORT_OCR% - 正常
    set "OCR_OK=1"
) else (
    echo   [..] OCR服务 :%PORT_OCR% - 等待中
    set "OCR_OK=0"
)

REM 检查是否全部就绪
if "%TILE_OK%"=="1" if "%OCR_OK%"=="1" (
    set "ALL_HEALTHY=1"
    goto health_done
)

echo.
timeout /t %RETRY_DELAY% >nul
goto health_loop

:health_done
del temp_health.txt 2>nul

echo.
if "%ALL_HEALTHY%"=="1" (
    echo ============================================================
    echo   [SUCCESS] 所有核心服务启动成功！
    echo ============================================================
    echo.
    echo   服务地址:
    echo     瓦片服务器: http://localhost:%PORT_TILE%
    echo     HTTP服务:   http://localhost:%PORT_HTTP%
    echo     OCR服务:    http://localhost:%PORT_OCR%
    if exist "unet-segmentation-service.py" echo     U-Net服务:  http://localhost:%PORT_UNET%
    echo.
    echo   打开应用: http://localhost:%PORT_HTTP%/src/renderer/index.html
    echo.

    REM 自动打开浏览器
    echo [INFO] 正在打开浏览器...
    start "" "http://localhost:%PORT_HTTP%/src/renderer/index.html"
) else (
    echo ============================================================
    echo   [WARNING] 部分服务启动超时
    echo ============================================================
    echo.
    echo   请手动检查服务状态:
    echo     curl http://localhost:%PORT_TILE%/health
    echo     curl http://localhost:%PORT_OCR%/health
    echo.
    echo   查看日志:
    echo     logs\tile_server.log
    echo     logs\ocr_service.log
)

echo.
echo ============================================================
echo   按任意键关闭所有服务
echo ============================================================
echo.

pause

echo.
echo [关闭] 正在停止所有服务...
for %%p in (%PORT_TILE% %PORT_HTTP% %PORT_OCR% %PORT_UNET%) do (
    for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":%%p" ^| findstr "LISTENING" 2^>nul') do (
        taskkill /F /PID %%a >nul 2>&1
    )
)
echo [OK] 所有服务已停止

endlocal
pause
