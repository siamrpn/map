#!/bin/bash

echo "========================================"
echo "  地图 OCR 系统 - 自动启动"
echo "========================================"
echo ""

# 创建日志目录
mkdir -p logs

echo "[1/3] 启动瓦片地图服务..."
python3 mbtiles_tile_server_8001.py > logs/mbtiles.log 2>&1 &
MBTILES_PID=$!
echo "✅ 瓦片服务已启动 (PID: $MBTILES_PID)"
sleep 3

echo "[2/3] 启动 OCR 识别服务（需要约 40 秒加载模型）..."
python3 ocr-mbtiles.py > logs/ocr.log 2>&1 &
OCR_PID=$!
echo "✅ OCR 服务已启动 (PID: $OCR_PID)"
echo "   ⏳ 正在加载 OCR 模型，请稍候..."
sleep 40

echo "[3/3] 启动前端 HTTP 服务..."
python3 -m http.server 8000 > logs/http.log 2>&1 &
HTTP_PID=$!
echo "✅ HTTP 服务已启动 (PID: $HTTP_PID)"
sleep 2

echo ""
echo "✅ 所有服务已启动！"
echo ""
echo "📍 访问地址: http://localhost:8000/src/renderer/index.html"
echo ""
echo "💡 提示:"
echo "   - 服务已在后台运行"
echo "   - 查看日志: tail -f logs/*.log"
echo "   - 停止所有服务:"
echo "     kill $MBTILES_PID $OCR_PID $HTTP_PID"
echo ""

# 保存 PID 到文件
echo "$MBTILES_PID $OCR_PID $HTTP_PID" > .pids

# 自动打开浏览器
if [[ "$OSTYPE" == "darwin"* ]]; then
    open http://localhost:8000/src/renderer/index.html
elif command -v xdg-open &> /dev/null; then
    xdg-open http://localhost:8000/src/renderer/index.html
fi

echo "✨ 系统已就绪！"
