/**
 * 地图截图模块 - 基于高德地图标准 XYZ 瓦片
 * 使用与主地图一致的 Web Mercator 像素和瓦片坐标。
 * 全局暴露给window对象
 */
(function(window) {
'use strict';

const TILE_SIZE = 256;
const MAX_MERCATOR_LAT = 85.05112878;
const AMAP_MAX_ZOOM = 18;
const AMAP_TILE_SERVERS = ['01', '02', '03', '04'];
const PLACEHOLDER = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * 经纬度转像素坐标（在指定缩放级别下）
 * @param {number} lat - 纬度
 * @param {number} lng - 经度
 * @param {number} zoom - 缩放级别
 * @returns {{x: number, y: number}} 世界像素坐标
 */
function latLngToPixel(lat, lng, zoom) {
    const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
    const sinLat = Math.sin(clampedLat * Math.PI / 180);
    const worldSize = TILE_SIZE * Math.pow(2, zoom);

    return {
        x: ((lng + 180) / 360) * worldSize,
        y: (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldSize
    };
}

function getAmapTileUrls(z, x, y) {
    const tileCount = Math.pow(2, z);
    const wrappedX = ((x % tileCount) + tileCount) % tileCount;

    return AMAP_TILE_SERVERS.map(server =>
        `https://webrd${server}.is.autonavi.com/appmaptile` +
        `?lang=zh_cn&size=1&scale=1&style=8` +
        `&x=${wrappedX}&y=${y}&z=${z}`
    );
}

function createPlaceholderImage(resolve) {
    const placeholder = new Image();
    placeholder.onload = () => resolve(placeholder);
    placeholder.src = PLACEHOLDER;
}

/**
 * 加载高德瓦片图像；主源失败时依次尝试其余子域。
 * @param {number} z - 缩放级别
 * @param {number} x - X坐标
 * @param {number} y - Y坐标
 * @returns {Promise<HTMLImageElement>} 瓦片图像
 */
function loadTileImage(z, x, y) {
    const tileCount = Math.pow(2, z);
    if (y < 0 || y >= tileCount) {
        return new Promise(createPlaceholderImage);
    }

    const tileUrls = getAmapTileUrls(z, x, y);
    let index = 0;

    return new Promise((resolve) => {
        const tryNext = () => {
            if (index >= tileUrls.length) {
                console.warn(`[截图] 所有高德瓦片源失败: ${z}/${x}/${y}，使用透明占位符`);
                createPlaceholderImage(resolve);
                return;
            }

            const sourceNumber = index + 1;
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
                if (index > 0) {
                    console.log(`[截图] 瓦片 ${z}/${x}/${y} 切换到高德备用源${sourceNumber}成功`);
                }
                resolve(img);
            };
            img.onerror = () => {
                console.warn(`[截图] 高德瓦片源${sourceNumber}失败: ${z}/${x}/${y}`);
                index++;
                tryNext();
            };
            img.src = tileUrls[index];
        };

        tryNext();
    });
}

function validateCaptureOptions(lat, lng, zoom, width, height) {
    const values = [lat, lng, zoom, width, height];
    if (!values.every(Number.isFinite)) {
        throw new Error('地图截图参数必须是有效数字');
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw new Error('地图截图经纬度超出有效范围');
    }
    if (!Number.isInteger(zoom) || zoom < 0 || zoom > AMAP_MAX_ZOOM) {
        throw new Error(`高德地图截图缩放级别必须是0到${AMAP_MAX_ZOOM}之间的整数`);
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width > 8192 || height > 8192) {
        throw new Error('地图截图宽高必须是1到8192之间的整数');
    }
}

/**
 * 使用高德地图瓦片生成地图截图
 * @param {number} lat - 中心纬度
 * @param {number} lng - 中心经度
 * @param {number} zoom - 缩放级别
 * @param {number} width - 截图宽度
 * @param {number} height - 截图高度
 * @returns {Promise<string>} Base64编码的PNG图像
 */
async function captureMapFromAmapTiles(lat, lng, zoom, width = 800, height = 600) {
    validateCaptureOptions(lat, lng, zoom, width, height);
    console.log(`[截图] 开始生成高德地图截图: 中心(${lat}, ${lng}), zoom=${zoom}, 尺寸=${width}x${height}`);

    try {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            throw new Error('浏览器不支持Canvas截图');
        }

        ctx.fillStyle = '#f0f0f0';
        ctx.fillRect(0, 0, width, height);

        const centerPixel = latLngToPixel(lat, lng, zoom);
        const viewTopLeftX = centerPixel.x - width / 2;
        const viewTopLeftY = centerPixel.y - height / 2;

        const startTileX = Math.floor(viewTopLeftX / TILE_SIZE);
        const startTileY = Math.floor(viewTopLeftY / TILE_SIZE);
        const endTileX = Math.floor((viewTopLeftX + width - 1) / TILE_SIZE);
        const endTileY = Math.floor((viewTopLeftY + height - 1) / TILE_SIZE);

        console.log(`[截图] 需要加载瓦片范围: X[${startTileX}-${endTileX}], Y[${startTileY}-${endTileY}]`);

        const tilePromises = [];
        for (let x = startTileX; x <= endTileX; x++) {
            for (let y = startTileY; y <= endTileY; y++) {
                tilePromises.push(
                    loadTileImage(zoom, x, y).then(img => ({ img, x, y }))
                );
            }
        }

        const tiles = await Promise.all(tilePromises);
        console.log(`[截图] 成功加载 ${tiles.length} 个瓦片`);

        tiles.forEach(({ img, x, y }) => {
            const pixelX = x * TILE_SIZE - viewTopLeftX;
            const pixelY = y * TILE_SIZE - viewTopLeftY;
            ctx.drawImage(img, pixelX, pixelY, TILE_SIZE, TILE_SIZE);
        });

        const dataUrl = canvas.toDataURL('image/png', 0.95);
        console.log(`[截图] 截图生成成功，大小: ${Math.round(dataUrl.length / 1024)}KB`);
        return dataUrl;
    } catch (error) {
        console.error('[截图] 生成失败:', error);
        throw error;
    }
}

/**
 * 从当前地图视图生成截图
 * @param {Object} mapInstance - Leaflet地图实例
 * @param {number} width - 截图宽度
 * @param {number} height - 截图高度
 * @returns {Promise<string>} Base64编码的PNG图像
 */
async function captureCurrentMapView(mapInstance, width = 800, height = 600) {
    if (!mapInstance) {
        throw new Error('地图实例未初始化');
    }

    const center = mapInstance.getCenter();
    const zoom = mapInstance.getZoom();
    return captureMapFromAmapTiles(center.lat, center.lng, zoom, width, height);
}

// 保留原有通用方法名，兼容现有截图调用方。
const captureMapFromMBTiles = captureMapFromAmapTiles;

window.MapScreenshot = {
    captureMapFromAmapTiles,
    captureMapFromMBTiles,
    captureCurrentMapView
};

console.log('[截图模块] 高德地图截图模块已加载');

})(window);