// MBTiles瓦片服务器 - 端口8001（纯Node.js版本，无需额外依赖）
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 8001;
// 使用相对路径
const MBTILES_PATH = path.join(__dirname, 'china_map.mbtiles');

console.log('🗺️ MBTiles瓦片服务启动中...\n');

// 检查MBTiles文件是否存在
if (!fs.existsSync(MBTILES_PATH)) {
    console.error(`❌ 未找到MBTiles文件: ${MBTILES_PATH}`);
    console.log('请确保 china_map.mbtiles 文件在项目根目录');
    process.exit(1);
}

const fileSize = (fs.statSync(MBTILES_PATH).size / 1024 / 1024 / 1024).toFixed(2);
console.log(`✅ 找到MBTiles文件 (${fileSize} GB)`);

// 尝试加载SQLite驱动
let db = null;
let usingSqlite = false;

try {
    const Database = require('better-sqlite3');
    db = new Database(MBTILES_PATH, { readonly: true });
    usingSqlite = true;
    console.log('✅ 使用better-sqlite3驱动\n');
} catch (e) {
    try {
        const sqlite3 = require('sqlite3').verbose();
        db = new sqlite3.Database(MBTILES_PATH, sqlite3.OPEN_READONLY);
        usingSqlite = true;
        console.log('✅ 使用sqlite3驱动\n');
    } catch (e2) {
        console.warn('⚠️ SQLite驱动不可用，将返回备用瓦片');
        console.log('💡 提示：运行 npm install better-sqlite3 或 npm install sqlite3 安装驱动\n');
    }
}

// 内存缓存
const tileCache = new Map();
const MAX_CACHE_SIZE = 1000;

// 1x1 透明PNG（备用瓦片）
const transparentPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQIHWNgAAIAAAUAAY27m/MAAAAASUVORK5CYII=',
    'base64'
);

// 创建HTTP服务器
const server = http.createServer(async (req, res) => {
    // 添加CORS头
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    // 处理OPTIONS预检请求
    if (req.method === 'OPTIONS') {
        res.writeHead(200);
        res.end();
        return;
    }

    const urlPath = req.url;
    console.log(`${new Date().toLocaleTimeString()} - ${req.method} ${urlPath}`);

    // 健康检查端点
    if (urlPath === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
            status: 'ok',
            service: 'MBTiles瓦片服务',
            port: PORT,
            file: path.basename(MBTILES_PATH),
            fileSize: `${fileSize} GB`,
            driver: usingSqlite ? 'SQLite' : 'Fallback',
            cache: `${tileCache.size}/${MAX_CACHE_SIZE}`,
            timestamp: new Date().toISOString()
        }, null, 2));
        return;
    }

    // 瓦片查询端点 /api/tile/:z/:x/:y
    const tileMatch = urlPath.match(/^\/api\/tile\/(\d+)\/(\d+)\/(\d+)$/);
    if (!tileMatch) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found\n使用方法: /api/tile/{z}/{x}/{y}');
        return;
    }

    const [, z, x, y] = tileMatch;
    const cacheKey = `${z}/${x}/${y}`;

    try {
        // 检查缓存
        if (tileCache.has(cacheKey)) {
            console.log(`  💾 缓存命中: ${cacheKey}`);
            const cachedTile = tileCache.get(cacheKey);
            res.writeHead(200, {
                'Content-Type': 'image/png',
                'Cache-Control': 'max-age=86400',
                'Content-Length': cachedTile.length
            });
            res.end(cachedTile);
            return;
        }

        // 如果有SQLite驱动，从数据库读取
        if (usingSqlite && db) {
            // MBTiles使用TMS坐标系统，需要转换Y坐标
            const tmsY = Math.pow(2, parseInt(z)) - 1 - parseInt(y);
            const query = 'SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?';

            if (db.prepare) {
                // better-sqlite3 (同步)
                try {
                    const stmt = db.prepare(query);
                    const row = stmt.get(parseInt(z), parseInt(x), parseInt(tmsY));

                    if (row && row.tile_data) {
                        const tileData = row.tile_data;
                        console.log(`  🗺️ 查询成功: ${cacheKey} (${tileData.length} bytes)`);

                        // 添加到缓存
                        if (tileCache.size < MAX_CACHE_SIZE) {
                            tileCache.set(cacheKey, tileData);
                        }

                        res.writeHead(200, {
                            'Content-Type': 'image/png',
                            'Cache-Control': 'max-age=86400',
                            'Content-Length': tileData.length
                        });
                        res.end(tileData);
                        return;
                    } else {
                        console.log(`  ⚠️ 瓦片不存在: ${cacheKey}`);
                    }
                } catch (dbError) {
                    console.error(`  ❌ 数据库查询错误: ${dbError.message}`);
                }
            } else {
                // sqlite3 (异步) - 不在这个简化版本中实现
                console.log(`  ⚠️ sqlite3异步模式暂不支持，返回备用瓦片`);
            }
        }

        // 返回备用瓦片（透明PNG）
        res.writeHead(200, {
            'Content-Type': 'image/png',
            'Cache-Control': 'max-age=3600',
            'Content-Length': transparentPng.length
        });
        res.end(transparentPng);

    } catch (error) {
        console.error(`  ❌ 服务错误: ${error.message}`);
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('500 Internal Server Error');
    }
});

// 启动服务器
server.listen(PORT, '0.0.0.0', () => {
    console.log('='.repeat(60));
    console.log('✅ MBTiles瓦片服务已启动');
    console.log('='.repeat(60));
    console.log(`🌍 服务地址: http://localhost:${PORT}`);
    console.log(`📊 健康检查: http://localhost:${PORT}/health`);
    console.log(`🗺️ 瓦片API: http://localhost:${PORT}/api/tile/{z}/{x}/{y}`);
    console.log(`\n示例瓦片: http://localhost:${PORT}/api/tile/10/849/389 (北京)`);
    console.log('='.repeat(60));
    console.log('\n按 Ctrl+C 停止服务\n');
});

server.on('error', (error) => {
    console.error('\n❌ 服务器启动失败:', error.message);
    if (error.code === 'EADDRINUSE') {
        console.log(`\n端口 ${PORT} 已被占用，请检查是否有其他程序使用该端口`);
        console.log('检查方法: netstat -ano | findstr :8001\n');
    }
    process.exit(1);
});

// 优雅关闭
process.on('SIGINT', () => {
    console.log('\n\n🛑 正在关闭服务...');
    if (db && typeof db.close === 'function') {
        try {
            db.close();
            console.log('✅ 数据库连接已关闭');
        } catch (e) {
            console.warn('⚠️ 关闭数据库时出现警告');
        }
    }
    server.close(() => {
        console.log('✅ 服务器已关闭');
        process.exit(0);
    });
});