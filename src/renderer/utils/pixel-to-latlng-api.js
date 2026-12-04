/**
 * 像素坐标转经纬度 API
 * 整合了多种转换方法，提供统一接口
 *
 * 使用方法：
 * const api = new PixelToLatLngAPI();
 * const result = await api.convert(pixelX, pixelY, options);
 */

class PixelToLatLngAPI {
    constructor() {
        this.initialized = false;
        this.mapInstance = null;
        console.log('📍 PixelToLatLngAPI 初始化');
    }

    /**
     * 设置地图实例（用于Leaflet API方法）
     * @param {Object} mapInstance - Leaflet地图实例
     */
    setMapInstance(mapInstance) {
        this.mapInstance = mapInstance;
        this.initialized = true;
        console.log('✅ 地图实例已设置');
    }

    /**
     * 方法1：使用Leaflet API转换（推荐）
     * @param {number} pixelX - 像素X坐标
     * @param {number} pixelY - 像素Y坐标
     * @param {number} zoom - 缩放级别（可选，默认使用当前地图缩放）
     * @returns {Object} { lat, lng, method: 'leaflet' }
     */
    convertWithLeaflet(pixelX, pixelY, zoom = null) {
        if (!this.mapInstance) {
            throw new Error('地图实例未设置，请先调用 setMapInstance()');
        }

        const currentZoom = zoom || this.mapInstance.getZoom();
        const point = L.point(pixelX, pixelY);
        const latLng = this.mapInstance.unproject(point, currentZoom);

        return {
            lat: latLng.lat,
            lng: latLng.lng,
            method: 'leaflet',
            zoom: currentZoom
        };
    }

    /**
     * 方法2：瓦片像素 → 经纬度（手动计算）
     * @param {number} pixelX - 瓦片图像中的像素X坐标
     * @param {number} pixelY - 瓦片图像中的像素Y坐标
     * @param {number} zoom - 缩放级别
     * @returns {Object} { lat, lng, method: 'tile_pixel' }
     */
    convertTilePixelToLatLng(pixelX, pixelY, zoom) {
        // 步骤1：像素 → Web Mercator坐标
        const mercatorX = pixelX * Math.pow(2, 18 - zoom);
        const mercatorY = pixelY * Math.pow(2, 18 - zoom);

        // 步骤2：Web Mercator → WGS84经纬度
        const { lat, lng } = this.webMercatorToWGS84(mercatorX, mercatorY);

        return {
            lat,
            lng,
            mercator: { x: mercatorX, y: mercatorY },
            method: 'tile_pixel',
            zoom
        };
    }

    /**
     * 方法3：瓦片坐标 + 瓦片内像素 → 经纬度
     * @param {number} tileX - 瓦片X坐标
     * @param {number} tileY - 瓦片Y坐标
     * @param {number} pixelX - 瓦片内像素X坐标（0-255）
     * @param {number} pixelY - 瓦片内像素Y坐标（0-255）
     * @param {number} zoom - 缩放级别
     * @returns {Object} { lat, lng, method: 'tile_coordinate' }
     */
    convertTileCoordinateToLatLng(tileX, tileY, pixelX, pixelY, zoom) {
        const tileSize = 256;
        const n = Math.pow(2, zoom);

        // 计算精确的瓦片位置（包含瓦片内偏移）
        const exactTileX = tileX + (pixelX / tileSize);
        const exactTileY = tileY + (pixelY / tileSize);

        // 经度（线性变换）
        const lng = (exactTileX / n) * 360 - 180;

        // 纬度（反墨卡托投影）
        const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * exactTileY / n)));
        const lat = latRad * 180 / Math.PI;

        return {
            lat,
            lng,
            tile: { x: tileX, y: tileY },
            pixelInTile: { x: pixelX, y: pixelY },
            method: 'tile_coordinate',
            zoom
        };
    }

    /**
     * 方法4：使用PixelCoordinateMapper（如果可用）
     * @param {number} tileX - 瓦片X坐标
     * @param {number} tileY - 瓦片Y坐标
     * @param {number} pixelX - 瓦片内像素X
     * @param {number} pixelY - 瓦片内像素Y
     * @param {number} zoom - 缩放级别
     * @returns {Promise<Object>}
     */
    async convertWithMapper(tileX, tileY, pixelX, pixelY, zoom) {
        if (!window.pixelMapper) {
            throw new Error('PixelCoordinateMapper未加载');
        }

        try {
            const result = await window.pixelMapper.tilePixelToLatLng(
                tileX, tileY, pixelX, pixelY, zoom
            );
            return {
                ...result,
                method: 'pixel_mapper'
            };
        } catch (error) {
            console.error('PixelCoordinateMapper转换失败:', error);
            throw error;
        }
    }

    /**
     * Web Mercator → WGS84 转换
     * @param {number} x - Mercator X坐标（米）
     * @param {number} y - Mercator Y坐标（米）
     * @returns {Object} { lat, lng }
     */
    webMercatorToWGS84(x, y) {
        const earthHalfCircumference = 20037508.34; // 地球赤道周长的一半（米）

        // 经度转换（线性）
        const lng = (x / earthHalfCircumference) * 180;

        // 纬度转换（反墨卡托投影）
        const latRad = (y / earthHalfCircumference) * Math.PI;
        const lat = (180 / Math.PI) * (2 * Math.atan(Math.exp(latRad)) - Math.PI / 2);

        return { lat, lng };
    }

    /**
     * 智能转换（自动选择最佳方法）
     * @param {number} pixelX - 像素X坐标
     * @param {number} pixelY - 像素Y坐标
     * @param {Object} options - 选项
     * @returns {Promise<Object>}
     */
    async convert(pixelX, pixelY, options = {}) {
        const {
            zoom = null,
            tileX = null,
            tileY = null,
            preferredMethod = 'auto'
        } = options;

        console.log(`🔄 开始转换像素坐标: (${pixelX}, ${pixelY})`, options);

        try {
            // 方法选择逻辑
            if (preferredMethod === 'leaflet' && this.mapInstance) {
                return this.convertWithLeaflet(pixelX, pixelY, zoom);
            }

            if (preferredMethod === 'tile_coordinate' && tileX !== null && tileY !== null && zoom !== null) {
                return this.convertTileCoordinateToLatLng(tileX, tileY, pixelX, pixelY, zoom);
            }

            if (preferredMethod === 'tile_pixel' && zoom !== null) {
                return this.convertTilePixelToLatLng(pixelX, pixelY, zoom);
            }

            if (preferredMethod === 'pixel_mapper' && tileX !== null && tileY !== null && zoom !== null) {
                return await this.convertWithMapper(tileX, tileY, pixelX, pixelY, zoom);
            }

            // 自动选择模式
            if (this.mapInstance) {
                // 优先使用Leaflet API
                console.log('📍 使用Leaflet API转换');
                return this.convertWithLeaflet(pixelX, pixelY, zoom);
            }

            if (tileX !== null && tileY !== null && zoom !== null) {
                // 使用瓦片坐标方法
                console.log('📍 使用瓦片坐标方法转换');
                return this.convertTileCoordinateToLatLng(tileX, tileY, pixelX, pixelY, zoom);
            }

            if (zoom !== null) {
                // 使用瓦片像素方法
                console.log('📍 使用瓦片像素方法转换');
                return this.convertTilePixelToLatLng(pixelX, pixelY, zoom);
            }

            throw new Error('无法确定转换方法，请提供足够的参数（zoom或tileX/tileY）');

        } catch (error) {
            console.error('❌ 坐标转换失败:', error);
            throw error;
        }
    }

    /**
     * 批量转换
     * @param {Array} pixels - 像素坐标数组 [{x, y}, ...]
     * @param {Object} options - 转换选项
     * @returns {Promise<Array>} 转换结果数组
     */
    async batchConvert(pixels, options = {}) {
        console.log(`🔄 批量转换 ${pixels.length} 个像素坐标`);

        const results = [];
        for (const pixel of pixels) {
            try {
                const result = await this.convert(pixel.x, pixel.y, options);
                results.push({
                    ...result,
                    originalPixel: pixel
                });
            } catch (error) {
                console.error(`像素 (${pixel.x}, ${pixel.y}) 转换失败:`, error);
                results.push({
                    error: error.message,
                    originalPixel: pixel
                });
            }
        }

        return results;
    }

    /**
     * 从当前地图获取像素的经纬度
     * @param {number} pixelX - 屏幕像素X
     * @param {number} pixelY - 屏幕像素Y
     * @returns {Object} { lat, lng }
     */
    getLatLngFromMapPixel(pixelX, pixelY) {
        if (!this.mapInstance) {
            throw new Error('地图实例未设置');
        }

        const point = L.point(pixelX, pixelY);
        const latLng = this.mapInstance.containerPointToLatLng(point);

        return {
            lat: latLng.lat,
            lng: latLng.lng,
            method: 'container_point'
        };
    }

    /**
     * 获取当前地图边界内某个相对位置的经纬度
     * @param {number} relativeX - 相对X位置（0-1）
     * @param {number} relativeY - 相对Y位置（0-1）
     * @returns {Object} { lat, lng }
     */
    getLatLngFromRelativePosition(relativeX, relativeY) {
        if (!this.mapInstance) {
            throw new Error('地图实例未设置');
        }

        const bounds = this.mapInstance.getBounds();
        const lng = bounds.getWest() + (bounds.getEast() - bounds.getWest()) * relativeX;
        const lat = bounds.getNorth() - (bounds.getNorth() - bounds.getSouth()) * relativeY;

        return {
            lat,
            lng,
            method: 'relative_position',
            relative: { x: relativeX, y: relativeY }
        };
    }
}

// 暴露到全局
window.PixelToLatLngAPI = PixelToLatLngAPI;

// 创建全局实例
window.pixelToLatLngAPI = new PixelToLatLngAPI();

console.log('📍 PixelToLatLngAPI 已加载');
console.log('🌍 全局实例: window.pixelToLatLngAPI');
console.log('');
console.log('📖 使用示例:');
console.log('');
console.log('// 方法1: Leaflet API (推荐)');
console.log('window.pixelToLatLngAPI.setMapInstance(window.mapInstance);');
console.log('const result1 = window.pixelToLatLngAPI.convert(400, 300);');
console.log('');
console.log('// 方法2: 瓦片像素转换');
console.log('const result2 = window.pixelToLatLngAPI.convert(1250, 1450, { zoom: 13 });');
console.log('');
console.log('// 方法3: 瓦片坐标转换');
console.log('const result3 = window.pixelToLatLngAPI.convert(128, 128, {');
console.log('    tileX: 6754,');
console.log('    tileY: 3000,');
console.log('    zoom: 13');
console.log('});');
console.log('');
console.log('// 方法4: 批量转换');
console.log('const pixels = [{x: 100, y: 200}, {x: 150, y: 250}];');
console.log('const results = await window.pixelToLatLngAPI.batchConvert(pixels, { zoom: 13 });');
