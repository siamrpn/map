/**
 * GeoJSON文件导入导出处理模块
 * 支持光纤链路路径的GeoJSON格式转换
 */

console.log('Loading GeoJSON Handler module...');

// GeoJSON处理器类
class GeoJSONHandler {
    constructor() {
        this.version = '1.0.0';
        this.supportedTypes = ['FeatureCollection', 'Feature', 'LineString', 'Point'];
    }

    /**
     * 将当前路径数据导出为GeoJSON格式
     * @param {Array} paths - 路径数组
     * @param {Object} options - 导出选项
     * @returns {Object} GeoJSON对象
     */
    exportToGeoJSON(paths = window.paths || [], options = {}) {
        console.log(`导出 ${paths.length} 条路径到GeoJSON`);

        const geoJSON = {
            type: "FeatureCollection",
            metadata: {
                generator: "光纤链路分析系统",
                version: this.version,
                timestamp: new Date().toISOString(),
                projection: "WGS84",
                description: options.description || "光纤链路路径数据"
            },
            features: []
        };

        paths.forEach((path, index) => {
            if (!path.points || path.points.length === 0) return;

            // [v3.8.27] 修复：OCR路径使用lineCoordinates导出完整的线，手动路径使用points
            // lineCoordinates格式: [[lng, lat], ...]
            // points格式: [{lat, lng}, ...]
            let lineCoordinates;
            const isOcrPath = path.isOcrPath || path.properties?.source === 'ocr';

            if (path.lineCoordinates && path.lineCoordinates.length > 0) {
                // 有lineCoordinates：使用完整的线坐标
                lineCoordinates = path.lineCoordinates.map(coord => {
                    // coord可能是[lng, lat]数组格式
                    const lng = Array.isArray(coord) ? coord[0] : coord.lng;
                    const lat = Array.isArray(coord) ? coord[1] : coord.lat;
                    return [
                        parseFloat(lng.toFixed(8)),
                        parseFloat(lat.toFixed(8))
                    ];
                });
                console.log(`[GeoJSON导出] 路径"${path.properties?.name || path.id}": 使用lineCoordinates (${lineCoordinates.length}个点)`);
            } else {
                // 没有lineCoordinates：使用points
                lineCoordinates = path.points.map(point => {
                    const lng = point.lng !== undefined ? point.lng : (point[0] !== undefined ? point[0] : 0);
                    const lat = point.lat !== undefined ? point.lat : (point[1] !== undefined ? point[1] : 0);
                    return [
                        parseFloat(lng.toFixed(8)),
                        parseFloat(lat.toFixed(8))
                    ];
                });
                console.log(`[GeoJSON导出] 路径"${path.properties?.name || path.id}": 使用points (${lineCoordinates.length}个点)`);
            }

            // 创建LineString特征（与参考代码格式一致）
            const lineFeature = {
                type: "Feature",
                properties: {
                    name: path.name || path.properties?.name || `路径${index + 1}`,
                    length: path.length || this.calculatePathLength(path.points) / 1000, // 转换为公里
                    r_t: path.r_t || path.sagnacAlpha || 1.0,
                    bound: path.sagnacBound !== undefined ? path.sagnacBound : 0,
                    delta_t: path.sagnacEffect !== undefined ? path.sagnacEffect : 0,
                    // 保留扩展字段（可选）
                    id: path.id || `path_${index}`,
                    color: path.properties?.color || '#3388ff',
                    weight: path.properties?.weight || 5,
                    opacity: path.properties?.opacity || 0.7,
                    node_count: lineCoordinates.length,  // [v3.8.27] 使用实际线坐标数量
                    created_at: path.created_at || new Date().toISOString(),
                    fiber_type: path.properties?.fiber_type || 'single_mode',
                    sagnac_area: path.sagnacArea || 0,
                    sagnac_direction: path.sagnacDirection || 'N/A',
                    source: isOcrPath ? 'ocr' : (path.properties?.source || 'manual')  // [v3.8.27] 保存source标记
                },
                geometry: {
                    type: "LineString",
                    coordinates: lineCoordinates  // [v3.8.27] 使用正确的坐标源
                }
            };

            geoJSON.features.push(lineFeature);

            // [v3.8.27] 为标记点创建Point特征（OCR只有起点终点，手动有全部）
            // 始终导出Point特征，以便导入时能正确重建标记
            path.points.forEach((point, pointIndex) => {
                // GeoJSON标准格式：[经度, 纬度] = [lng, lat]
                const lng = point.lng !== undefined ? point.lng : (point[0] !== undefined ? point[0] : 0);
                const lat = point.lat !== undefined ? point.lat : (point[1] !== undefined ? point[1] : 0);

                const pointFeature = {
                    type: "Feature",
                    properties: {
                        id: point.id || `${path.id}_node_${pointIndex}`,
                        name: point.name || (pointIndex === 0 ? '起点' : (pointIndex === path.points.length - 1 ? '终点' : `节点${pointIndex + 1}`)),
                        path_id: path.id || `path_${index}`,
                        node_index: pointIndex,
                        editable: point.properties?.editable !== false,
                        draggable: true,
                        created_at: point.created_at || new Date().toISOString()
                    },
                    geometry: {
                        type: "Point",
                        coordinates: [
                            parseFloat(lng.toFixed(8)),
                            parseFloat(lat.toFixed(8))
                        ]
                    }
                };

                geoJSON.features.push(pointFeature);
            });
        });

        console.log(`✅ GeoJSON导出完成，包含 ${geoJSON.features.length} 个特征`);
        return geoJSON;
    }

    /**
     * 从GeoJSON数据导入路径
     * @param {Object} geoJSON - GeoJSON对象
     * @param {Object} options - 导入选项
     * @returns {Array} 导入的路径数组
     */
    importFromGeoJSON(geoJSON, options = {}) {
        console.log('开始导入GeoJSON数据');

        if (!geoJSON || geoJSON.type !== 'FeatureCollection') {
            throw new Error('无效的GeoJSON格式：必须是FeatureCollection类型');
        }

        const importedPaths = [];
        const nodeMap = new Map(); // 用于存储节点数据

        // 第一遍：处理Point特征（节点）
        geoJSON.features
            .filter(feature => feature.geometry.type === 'Point')
            .forEach(feature => {
                const pathId = feature.properties.path_id;
                if (pathId) {
                    if (!nodeMap.has(pathId)) {
                        nodeMap.set(pathId, []);
                    }

                    const [lng, lat] = feature.geometry.coordinates;
                    const node = {
                        id: feature.properties.id || `node_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
                        name: feature.properties.name || '导入节点',
                        lat: lat,
                        lng: lng,
                        properties: {
                            editable: feature.properties.editable !== false,
                            draggable: true
                        },
                        created_at: feature.properties.created_at || new Date().toISOString(),
                        node_index: feature.properties.node_index || 0
                    };

                    nodeMap.get(pathId).push(node);
                }
            });

        // 第二遍：处理LineString特征（路径）
        geoJSON.features
            .filter(feature => feature.geometry.type === 'LineString')
            .forEach((feature, index) => {
                const pathId = feature.properties.id || `imported_path_${Date.now()}_${index}`;
                const isOcrPath = feature.properties.source === 'ocr';

                // 获取画线用的坐标（始终使用LineString的全部坐标）
                const lineCoordinates = feature.geometry.coordinates;

                // 获取标记点
                let markerPoints = [];
                if (isOcrPath && nodeMap.has(pathId)) {
                    // OCR路径：只使用Point特征作为标记点（起点+终点）
                    markerPoints = nodeMap.get(pathId).sort((a, b) => (a.node_index || 0) - (b.node_index || 0));
                } else if (nodeMap.has(pathId)) {
                    // 手动路径有Point特征：每个点都是标记点
                    markerPoints = nodeMap.get(pathId).sort((a, b) => (a.node_index || 0) - (b.node_index || 0));
                } else {
                    // 没有Point特征：从LineString坐标创建标记点
                    markerPoints = lineCoordinates.map((coord, pointIndex) => {
                        const [lng, lat] = coord;
                        return {
                            id: `${pathId}_node_${pointIndex}`,
                            name: `节点${pointIndex + 1}`,
                            lat: lat,
                            lng: lng,
                            properties: {
                                editable: true,
                                draggable: true
                            },
                            created_at: new Date().toISOString()
                        };
                    });
                }

                const path = {
                    id: pathId,
                    points: markerPoints,           // 标记点（OCR只有2个，手动有全部）
                    lineCoordinates: lineCoordinates, // 画线坐标（始终是全部）
                    isOcrPath: isOcrPath,           // 标记是否OCR路径
                    properties: {
                        name: feature.properties.name || `导入路径${index + 1}`,
                        color: feature.properties.color || '#3388ff',
                        weight: feature.properties.weight || 5,
                        opacity: feature.properties.opacity || 0.7,
                        fiber_type: feature.properties.fiber_type || 'single_mode',
                        source: feature.properties.source || 'manual'
                    },
                    created_at: feature.properties.created_at || new Date().toISOString(),
                    imported: true,
                    sagnac_area: feature.properties.sagnac_area || 0
                };

                importedPaths.push(path);
                console.log(`✅ 导入路径: ${path.properties.name} (${path.points.length}个标记点, ${lineCoordinates.length}个线坐标, OCR=${isOcrPath})`);
            });

        console.log(`🎉 GeoJSON导入完成，共导入 ${importedPaths.length} 条路径`);
        return importedPaths;
    }

    /**
     * 下载GeoJSON文件（支持文件系统访问API）
     * @param {Object} geoJSON - GeoJSON对象
     * @param {string} filename - 文件名
     * @param {boolean} useFileSystemAPI - 是否使用File System Access API（仅Chrome/Edge支持）
     */
    async downloadGeoJSON(geoJSON, filename = null, useFileSystemAPI = true) {
        const defaultFilename = `fiber_links_${new Date().toISOString().split('T')[0]}.geojson`;
        const finalFilename = filename || defaultFilename;
        const jsonString = JSON.stringify(geoJSON, null, 2);

        // 检测是否支持File System Access API
        const supportsFileSystemAPI = 'showSaveFilePicker' in window;

        // 如果支持且用户选择使用File System Access API
        if (useFileSystemAPI && supportsFileSystemAPI) {
            try {
                console.log('🗂️ 使用File System Access API，打开文件保存对话框...');

                // 打开文件保存对话框
                const fileHandle = await window.showSaveFilePicker({
                    suggestedName: finalFilename,
                    types: [{
                        description: 'GeoJSON文件',
                        accept: {
                            'application/geo+json': ['.geojson'],
                            'application/json': ['.json']
                        }
                    }]
                });

                // 创建可写流
                const writable = await fileHandle.createWritable();

                // 写入数据
                await writable.write(jsonString);

                // 关闭文件
                await writable.close();

                console.log(`✅ GeoJSON文件已保存到用户选择的位置: ${fileHandle.name}`);
                return { success: true, method: 'filesystem-api', filename: fileHandle.name };

            } catch (error) {
                // 用户取消保存或其他错误
                if (error.name === 'AbortError') {
                    console.log('⚠️ 用户取消了文件保存');
                    return { success: false, cancelled: true };
                } else {
                    console.warn('⚠️ File System Access API失败，降级为传统下载:', error);
                    // 降级为传统下载方式
                    return this._downloadGeoJSONFallback(jsonString, finalFilename);
                }
            }
        } else {
            // 不支持或用户选择不使用File System Access API
            if (useFileSystemAPI && !supportsFileSystemAPI) {
                console.log('⚠️ 浏览器不支持File System Access API，使用传统下载方式');
            }
            return this._downloadGeoJSONFallback(jsonString, finalFilename);
        }
    }

    /**
     * 传统下载方式（降级方案）
     * @param {string} jsonString - JSON字符串
     * @param {string} filename - 文件名
     * @private
     */
    _downloadGeoJSONFallback(jsonString, filename) {
        const blob = new Blob([jsonString], { type: 'application/geo+json' });
        const url = URL.createObjectURL(blob);

        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);

        console.log(`📥 GeoJSON文件已下载到默认下载文件夹: ${filename}`);
        return { success: true, method: 'fallback-download', filename };
    }

    /**
     * 从文件加载GeoJSON
     * @param {File} file - 文件对象
     * @returns {Promise<Object>} GeoJSON对象
     */
    loadGeoJSONFromFile(file) {
        return new Promise((resolve, reject) => {
            if (!file) {
                reject(new Error('未选择文件'));
                return;
            }

            if (!file.name.toLowerCase().endsWith('.geojson') && !file.name.toLowerCase().endsWith('.json')) {
                reject(new Error('文件格式不支持，请选择.geojson或.json文件'));
                return;
            }

            const reader = new FileReader();

            reader.onload = (e) => {
                try {
                    const jsonText = e.target.result;
                    const geoJSON = JSON.parse(jsonText);

                    // 验证GeoJSON格式
                    if (!this.validateGeoJSON(geoJSON)) {
                        reject(new Error('无效的GeoJSON格式'));
                        return;
                    }

                    console.log(`📁 GeoJSON文件加载成功: ${file.name}`);
                    resolve(geoJSON);
                } catch (error) {
                    reject(new Error(`文件解析失败: ${error.message}`));
                }
            };

            reader.onerror = () => {
                reject(new Error('文件读取失败'));
            };

            reader.readAsText(file);
        });
    }

    /**
     * 验证GeoJSON格式
     * @param {Object} geoJSON - 待验证的对象
     * @returns {boolean} 是否有效
     */
    validateGeoJSON(geoJSON) {
        if (!geoJSON || typeof geoJSON !== 'object') {
            return false;
        }

        if (!this.supportedTypes.includes(geoJSON.type)) {
            console.warn(`不支持的GeoJSON类型: ${geoJSON.type}`);
            return false;
        }

        if (geoJSON.type === 'FeatureCollection') {
            if (!Array.isArray(geoJSON.features)) {
                return false;
            }
            // 检查每个特征
            return geoJSON.features.every(feature =>
                feature &&
                feature.type === 'Feature' &&
                feature.geometry &&
                feature.properties
            );
        }

        return true;
    }

    /**
     * 计算路径长度（米）
     * @param {Array} points - 点数组
     * @returns {number} 长度（米）
     */
    calculatePathLength(points) {
        if (!points || points.length < 2) return 0;

        let totalLength = 0;
        for (let i = 1; i < points.length; i++) {
            const distance = this.calculateDistance(
                points[i-1].lat, points[i-1].lng,
                points[i].lat, points[i].lng
            );
            totalLength += distance;
        }
        return totalLength;
    }

    /**
     * 计算两点间距离（哈弗辛公式）
     * @param {number} lat1 - 第一点纬度
     * @param {number} lng1 - 第一点经度
     * @param {number} lat2 - 第二点纬度
     * @param {number} lng2 - 第二点经度
     * @returns {number} 距离（米）
     */
    calculateDistance(lat1, lng1, lat2, lng2) {
        const R = 6371000; // 地球半径（米）
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLng = (lng2 - lng1) * Math.PI / 180;
        const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
                Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                Math.sin(dLng/2) * Math.sin(dLng/2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
        return R * c;
    }

    /**
     * 创建文件选择器并加载GeoJSON
     * @param {Function} onSuccess - 成功回调
     * @param {Function} onError - 错误回调
     */
    selectAndLoadGeoJSON(onSuccess, onError) {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.geojson,.json';
        input.style.display = 'none';

        input.onchange = async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            try {
                const geoJSON = await this.loadGeoJSONFromFile(file);
                if (onSuccess) {
                    onSuccess(geoJSON, file.name);
                }
            } catch (error) {
                console.error('GeoJSON加载失败:', error);
                if (onError) {
                    onError(error);
                }
            }
        };

        document.body.appendChild(input);
        input.click();
        document.body.removeChild(input);
    }
}

// 创建全局实例
window.geoJSONHandler = new GeoJSONHandler();

// 暴露便捷方法到全局
window.exportGeoJSON = async function(options = {}) {
    const geoJSON = window.geoJSONHandler.exportToGeoJSON(window.paths, options);
    const result = await window.geoJSONHandler.downloadGeoJSON(geoJSON);

    if (result.success) {
        if (result.method === 'filesystem-api') {
            console.log(`✅ 文件已保存到用户选择的位置: ${result.filename}`);
        } else {
            console.log(`✅ 文件已下载到默认下载文件夹: ${result.filename}`);
        }
    } else if (result.cancelled) {
        console.log('⚠️ 用户取消了保存操作');
    }

    return geoJSON;
};

window.importGeoJSON = function() {
    window.geoJSONHandler.selectAndLoadGeoJSON(
        (geoJSON, filename) => {
            try {
                const importedPaths = window.geoJSONHandler.importFromGeoJSON(geoJSON);

                // 添加到地图
                importedPaths.forEach(path => {
                    // 添加到全局路径数组
                    window.paths.push(path);

                    // 创建路径线
                    // [v3.8.23] 修复：OCR路径使用lineCoordinates画完整的线，手动路径使用points
                    // lineCoordinates: [lng, lat] 格式，需要转换为 [lat, lng]
                    // points: {lat, lng} 格式
                    let latLngs;
                    if (path.lineCoordinates && path.lineCoordinates.length > 0) {
                        // OCR路径或有完整坐标的路径：使用lineCoordinates画线
                        latLngs = path.lineCoordinates.map(coord => [coord[1], coord[0]]);
                        console.log(`[GeoJSON导入] 路径"${path.properties?.name || path.id}": 使用lineCoordinates画线 (${latLngs.length}个点)`);
                    } else {
                        // 手动路径：使用points画线
                        latLngs = path.points.map(p => [p.lat, p.lng]);
                        console.log(`[GeoJSON导入] 路径"${path.properties?.name || path.id}": 使用points画线 (${latLngs.length}个点)`);
                    }

                    const polyline = L.polyline(latLngs, {
                        color: path.properties.color,
                        weight: path.properties.weight,
                        opacity: path.properties.opacity
                    }).addTo(window.mapInstance);

                    path.polyline = polyline;

                    // 创建节点标记
                    // [v3.8.23] 只为points创建标记（OCR路径只有起点终点，手动路径有全部）
                    console.log(`[GeoJSON导入] 创建${path.points.length}个标记点 (isOcrPath=${path.isOcrPath})`);
                    path.points.forEach(point => {
                        const marker = window.createEditableMarker(point, path);
                        window.nodeMarkers.push(marker);
                    });

                    // 更新路径显示
                    window.updatePathDisplay(path);
                });

                // 触发导入完成事件
                window.dispatchEvent(new CustomEvent('geoJSONImported', {
                    detail: {
                        paths: importedPaths,
                        filename: filename,
                        count: importedPaths.length
                    }
                }));

                alert(`✅ 成功导入 ${importedPaths.length} 条路径从文件: ${filename}`);

            } catch (error) {
                console.error('导入路径到地图失败:', error);
                alert(`❌ 导入失败: ${error.message}`);
            }
        },
        (error) => {
            alert(`❌ 文件加载失败: ${error.message}`);
        }
    );
};

console.log('✅ GeoJSON Handler module loaded successfully');