#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MBTiles瓦片服务器 - 端口8001
提供HTTP API访问MBTiles数据库中的地图瓦片
"""

from flask import Flask, send_file, jsonify, make_response
from flask_cors import CORS
import sqlite3
import io
import os
from datetime import datetime, timedelta
import hashlib
from threading import Lock
from functools import lru_cache

app = Flask(__name__)
CORS(app)  # 启用CORS

# 启用Flask缓存响应头
app.config['SEND_FILE_MAX_AGE_DEFAULT'] = 86400 * 365  # 瓦片缓存1年

# MBTiles数据库路径 - 使用相对路径
MBTILES_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'china_map.mbtiles')

# 检查文件是否存在
if not os.path.exists(MBTILES_PATH):
    print(f"[ERROR] 未找到MBTiles文件: {MBTILES_PATH}")
    exit(1)

file_size = os.path.getsize(MBTILES_PATH) / (1024**3)
print(f"[OK] 找到MBTiles文件 ({file_size:.2f} GB)")

# 数据库连接池（简化版）
db_lock = Lock()
conn = None

def get_db_connection():
    """获取数据库连接（线程安全）"""
    global conn
    if conn is None:
        with db_lock:
            if conn is None:
                conn = sqlite3.connect(MBTILES_PATH, check_same_thread=False)
                # 性能优化配置
                conn.execute("PRAGMA cache_size = -128000")  # 128MB 缓存
                conn.execute("PRAGMA temp_store = MEMORY")   # 临时数据存内存
                conn.execute("PRAGMA journal_mode = WAL")    # WAL 模式提升并发
                conn.execute("PRAGMA synchronous = NORMAL")  # 平衡性能和安全
                print("[OK] SQLite数据库连接成功（已优化）")
    return conn

# 初始化连接
try:
    conn = get_db_connection()
except Exception as e:
    print(f"[ERROR] 数据库连接失败: {e}")
    exit(1)

@app.route('/health', methods=['GET'])
def health():
    """健康检查"""
    cursor = conn.cursor()
    cursor.execute("SELECT COUNT(*) FROM tiles")
    tile_count = cursor.fetchone()[0]

    return jsonify({
        'status': 'ok',
        'service': 'MBTiles瓦片服务 (Python)',
        'port': 8001,
        'file': 'china_map.mbtiles',
        'fileSize': f'{file_size:.2f} GB',
        'tileCount': tile_count,
        'driver': 'sqlite3'
    })

@lru_cache(maxsize=1024)
def get_tile_data(z, x, tms_y):
    """
    从数据库获取瓦片数据（带缓存）
    使用 LRU 缓存热门瓦片，减少数据库查询
    """
    with db_lock:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT tile_data FROM tiles
            WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?
        """, (z, x, tms_y))
        result = cursor.fetchone()
        cursor.close()
        return result[0] if result else None

@app.route('/api/tile/<int:z>/<int:x>/<int:y>', methods=['GET'])
def get_tile(z, x, y):
    """
    获取瓦片
    MBTiles使用TMS坐标系统,需要转换
    """
    try:
        # XYZ → TMS 坐标转换
        tms_y = (2 ** z - 1) - y

        # 从缓存或数据库获取瓦片数据
        tile_data = get_tile_data(z, x, tms_y)

        if tile_data:
            # 返回瓦片图片
            tile_size = len(tile_data)

            # 生成ETag（基于z/x/y坐标，瓦片内容是固定的）
            etag = hashlib.md5(f"{z}/{x}/{y}".encode()).hexdigest()

            response = make_response(send_file(
                io.BytesIO(tile_data),
                mimetype='image/png',
                as_attachment=False
            ))

            # 区分空瓦片和有效瓦片（106字节是空瓦片的标准大小）
            if tile_size <= 150:  # 小于150字节视为空瓦片
                response.headers['X-Tile-Type'] = 'empty'
                response.headers['Cache-Control'] = 'public, max-age=86400, immutable'  # 空瓦片缓存1天
            else:
                response.headers['X-Tile-Type'] = 'valid'
                response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'  # 有效瓦片缓存1年

            response.headers['ETag'] = etag
            response.headers['Expires'] = (datetime.now() + timedelta(days=365)).strftime('%a, %d %b %Y %H:%M:%S GMT')

            return response
        else:
            # 瓦片不存在,返回透明1x1 PNG（短缓存）
            transparent_png = b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82'

            response = make_response(send_file(
                io.BytesIO(transparent_png),
                mimetype='image/png',
                as_attachment=False
            ))

            # 空瓦片缓存1小时（避免频繁查询不存在的瓦片）
            response.headers['Cache-Control'] = 'public, max-age=3600'

            return response

    except Exception as e:
        print(f"[ERROR] 瓦片获取失败 {z}/{x}/{y}: {e}")
        # 返回透明PNG
        transparent_png = b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82'

        response = make_response(send_file(
            io.BytesIO(transparent_png),
            mimetype='image/png',
            as_attachment=False
        ))

        response.headers['Cache-Control'] = 'no-cache'

        return response

if __name__ == '__main__':
    print("\n" + "="*60)
    print("[OK] MBTiles瓦片服务已启动 (Python版)")
    print("="*60)
    print(f"服务地址: http://localhost:8001")
    print(f"健康检查: http://localhost:8001/health")
    print(f"瓦片API: http://localhost:8001/api/tile/{{z}}/{{x}}/{{y}}")
    print(f"\n示例瓦片: http://localhost:8001/api/tile/10/849/389 (北京)")
    print("="*60)
    print("\n按 Ctrl+C 停止服务\n")

    app.run(host='0.0.0.0', port=8001, debug=False)
