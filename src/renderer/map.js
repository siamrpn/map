// 初始化地图实例
let mapInstance = null;
let mapInitialized = false;
let markers = [];
let lines = [];
let clickListeners = [];
let currentTileLayer = null; // 当前瓦片图层

const AMAP_TILE_SERVERS = ['01', '02', '03', '04'];
const AMAP_MIN_ZOOM = 3;
const AMAP_MAX_ZOOM = 18;

function getAmapTileUrls(coords) {
    return AMAP_TILE_SERVERS.map(server =>
        `https://webrd${server}.is.autonavi.com/appmaptile` +
        `?lang=zh_cn&size=1&scale=1&style=8` +
        `&x=${coords.x}&y=${coords.y}&z=${coords.z}`
    );
}

// 获取瓦片URL列表（根据数据源模式动态生成）
function getTileUrls(coords, useMongoDBSource) {
    if (useMongoDBSource) {
        // MongoDB模式: 仅使用本地MBTiles，不使用任何在线地图
        return [
            `/api/tile/${coords.z}/${coords.x}/${coords.y}` // 仅本地MBTiles
        ];
    } else {
        // 高德地图使用标准 XYZ/Web Mercator 瓦片编号，可与本地 XYZ MBTiles 共用地图投影。
        return getAmapTileUrls(coords);
    }
}

// 创建智能瓦片图层 - 多重降级机制
const smartTileLayer = L.TileLayer.extend({
    createTile: function(coords, done) {
        const tile = document.createElement('img');
        tile.setAttribute('role', 'presentation');

        // 动态获取瓦片URL列表
        const useMongoDBSource = window.app && window.app.useMongoDBSource;
        if (!useMongoDBSource && (coords.z < AMAP_MIN_ZOOM || coords.z > AMAP_MAX_ZOOM)) {
            console.warn(
                `瓦片层级超出数据源范围: z=${coords.z}, ` +
                `允许范围=${AMAP_MIN_ZOOM}-${AMAP_MAX_ZOOM}`
            );
            this.createPlaceholderTile(tile, coords);
            done(null, tile);
            return tile;
        }
        const tileUrls = getTileUrls(coords, useMongoDBSource);

        let currentIndex = 0;

        const tryLoadTile = () => {
            if (currentIndex >= tileUrls.length) {
                // 所有瓦片源都失败，使用网格占位符
                this.createPlaceholderTile(tile, coords);
                done(null, tile);
                return;
            }

            const url = tileUrls[currentIndex];
            const startTime = Date.now();

            // 使用AbortController实现真正的超时控制
            const controller = new AbortController();
            // 增加超时时间：在线5秒，本地10秒（因为数据库查询可能较慢）
            const timeout = useMongoDBSource ? 10000 : (currentIndex === 0 ? 5000 : 10000);
            const timeoutId = setTimeout(() => {
                controller.abort();
            }, timeout);

            fetch(url, {
                signal: controller.signal,
                cache: 'default',  // 标准HTTP缓存策略（成功响应才缓存，服务器Cache-Control控制有效期）
                mode: 'cors'
            })
                .then(response => {
                    clearTimeout(timeoutId);
                    if (response.ok) {
                        return response.blob();
                    }
                    throw new Error(`HTTP ${response.status}`);
                })
                .then(blob => {
                    const loadTime = Date.now() - startTime;
                    if (useMongoDBSource) {
                        console.log(`🗺️ 使用本地MBTiles瓦片 (${loadTime}ms) - ${coords.z}/${coords.x}/${coords.y}`);
                    } else if (currentIndex === 0) {
                        console.log(`🌐 使用高德地图瓦片 (${loadTime}ms) - ${coords.z}/${coords.x}/${coords.y}`);
                    } else {
                        console.log(`🔄 高德瓦片切换到备用源${currentIndex + 1} (${loadTime}ms) - ${coords.z}/${coords.x}/${coords.y}`);
                    }
                    tile.src = URL.createObjectURL(blob);
                    done(null, tile);
                })
                .catch(error => {
                    clearTimeout(timeoutId);
                    currentIndex++;

                    // 改进错误日志，区分超时和其他错误
                    const errorType = error.name === 'AbortError' ? '超时' : error.message;

                    if (currentIndex < tileUrls.length) {
                        console.warn(`瓦片源${currentIndex}失败(${errorType})，尝试下一个源 - ${coords.z}/${coords.x}/${coords.y}`);
                        setTimeout(() => tryLoadTile(), 100); // 小延迟避免连续失败
                    } else {
                        console.warn(`所有瓦片源失败 (${coords.z}/${coords.x}/${coords.y}): 最后错误=${errorType}`);
                        this.createPlaceholderTile(tile, coords);
                        done(null, tile);
                    }
                });
        };

        tryLoadTile();
        return tile;
    },

    // 创建网格占位符瓦片
    createPlaceholderTile: function(tile, coords) {
        const canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 256;
        const ctx = canvas.getContext('2d');

        // 浅灰色背景
        ctx.fillStyle = '#f5f5f5';
        ctx.fillRect(0, 0, 256, 256);

        // 绘制网格
        ctx.strokeStyle = '#ddd';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 256; i += 32) {
            ctx.beginPath();
            ctx.moveTo(i, 0);
            ctx.lineTo(i, 256);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(0, i);
            ctx.lineTo(256, i);
            ctx.stroke();
        }

        // 绘制瓦片信息
        ctx.fillStyle = '#666';
        ctx.font = '12px Arial';
        ctx.textAlign = 'center';
        ctx.fillText(`Z${coords.z}`, 128, 120);
        ctx.fillText(`X${coords.x}`, 128, 140);
        ctx.fillText(`Y${coords.y}`, 128, 160);

        // 离线标识
        ctx.fillStyle = '#999';
        ctx.font = '10px Arial';
        ctx.fillText('离线模式', 128, 180);

        tile.src = canvas.toDataURL();
    }
});

// 当前绘制状态
window.isDrawingMode = false;
window.paths = [];
let currentPath = null;
let currentPathLayer = null;

// 初始化地图
function initMap(containerId, initialView = {lat: 30.5928, lng: 114.3055, zoom: 12}) {
    console.log('开始初始化地图，容器ID:', containerId);

    // 清理之前的实例（保留引用直到新实例创建成功）
    const oldInstance = mapInstance;
    if (oldInstance) {
        console.log('检测到已存在的地图实例，将在新实例创建后清理');
        // 不立即设为null，避免在创建新实例期间出现空引用
    }

    try {
        const mapContainer = document.getElementById(containerId);
        if (!mapContainer) {
            console.error(`地图容器元素 #${containerId} 未找到`);
            throw new Error(`地图容器元素 #${containerId} 未找到`);
        }

        console.log('找到地图容器:', mapContainer);

        // 检查Leaflet是否已加载
        if (typeof L === 'undefined') {
            console.error('Leaflet库未加载');
            throw new Error('Leaflet库未加载');
        }

        // 确保容器有正确的尺寸
        if (mapContainer.offsetWidth === 0 || mapContainer.offsetHeight === 0) {
            console.warn('地图容器尺寸为0，设置默认尺寸');
            mapContainer.style.width = '100%';
            mapContainer.style.height = '400px';
            mapContainer.style.minHeight = '400px';
        }

        // 清空容器内容（防止重复初始化）
        mapContainer.innerHTML = '';

        // 创建地图实例
        mapInstance = L.map(containerId, {
            center: [initialView.lat, initialView.lng],
            zoom: initialView.zoom,
            crs: L.CRS.EPSG3857,
            zoomControl: true,
            attributionControl: true,
            preferCanvas: false, // 使用SVG渲染以避免Canvas问题

            // 缩放动画设置 - 关键修复
            zoomAnimation: true,
            zoomAnimationThreshold: 4, // 在缩放级别变化大于4时才禁用动画
            fadeAnimation: true,
            markerZoomAnimation: true, // 启用标记缩放动画

            // 滚轮缩放设置
            scrollWheelZoom: true,
            smoothWheelZoom: false, // 禁用平滑滚轮缩放，使用标准缩放
            wheelPxPerZoomLevel: 60
        });

        // 等待地图容器完全准备
        setTimeout(() => {
            if (mapInstance && mapInstance._container) {
                // 使用高德地图标准 XYZ 瓦片。
                const tileLayer = new smartTileLayer('', {
                    minZoom: AMAP_MIN_ZOOM,
                    maxZoom: AMAP_MAX_ZOOM,
                    attribution: '&copy; 高德地图',
                    errorTileUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQIHWNgAAIAAAUAAY27m/MAAAAASUVORK5CYII=' // 1x1透明图
                });

                tileLayer.addTo(mapInstance);

                // 保存当前瓦片图层引用
                currentTileLayer = tileLayer;

                // 强制地图重新计算尺寸
                setTimeout(() => {
                    if (mapInstance) {
                        mapInstance.invalidateSize();
                        console.log('地图尺寸已重新计算');

                        // 等待地图完全稳定后再执行后续操作
                        setTimeout(() => {
                            if (mapInstance && mapInstance._container && typeof mapInstance.latLngToLayerPoint === 'function') {
                                // 测试地图方法是否正常工作
                                try {
                                    const testPoint = mapInstance.latLngToLayerPoint([30.5928, 114.3055]);
                                    if (testPoint && typeof testPoint.x === 'number') {
                                        console.log('地图方法测试通过');

                                        // 设置地图点击事件处理
                                        mapInstance.on('click', onMapClick);

                                        // 添加缩放事件监听来修复标记跟随问题
                                        mapInstance.on('zoomstart', function() {
                                            console.log('缩放开始: ', mapInstance.getZoom());
                                        });

                                        mapInstance.on('zoomend', function() {
                                            console.log('缩放结束: ', mapInstance.getZoom());

                                            // 修复地图显示问题 - 重新计算地图尺寸
                                            if (mapInstance && typeof mapInstance.invalidateSize === 'function') {
                                                setTimeout(() => {
                                                    mapInstance.invalidateSize();
                                                    console.log('✅ 地图尺寸已重新计算(缩放后)');
                                                }, 100);
                                            }

                                            // 强制更新所有标记位置 - 加强错误处理
                                            setTimeout(() => {
                                                if (mapInstance && mapInstance.eachLayer) {
                                                    mapInstance.eachLayer(function(layer) {
                                                        if (layer instanceof L.Marker) {
                                                            try {
                                                                // 强制重新计算标记位置
                                                                if (typeof layer.update === 'function') {
                                                                    layer.update();
                                                                }

                                                                // 如果标记有_icon且位置不正确，手动修正
                                                                if (layer._icon && layer._latlng && mapInstance.latLngToLayerPoint) {
                                                                    try {
                                                                        const pos = mapInstance.latLngToLayerPoint(layer._latlng);
                                                                        if (pos && layer._icon.style && typeof pos.x === 'number') {
                                                                            const iconAnchor = layer.options.icon ?
                                                                                layer.options.icon.options.iconAnchor : [0, 0];
                                                                            layer._icon.style.transform =
                                                                                `translate3d(${pos.x - (iconAnchor[0] || 0)}px, ${pos.y - (iconAnchor[1] || 0)}px, 0px)`;
                                                                        }
                                                                    } catch (posError) {
                                                                        console.warn('标记位置计算错误:', posError.message);
                                                                    }
                                                                }
                                                            } catch (e) {
                                                                console.warn('更新标记位置时出错:', e.message);
                                                            }
                                                        }
                                                    });
                                                }
                                            }, 50); // 小延迟确保缩放动画完成
                                        });

                                        // 添加地图移动事件处理 - 修复移动后显示问题
                                        mapInstance.on('moveend', function() {
                                            console.log('地图移动结束');

                                            // 修复地图显示问题 - 重新计算地图尺寸
                                            if (mapInstance && typeof mapInstance.invalidateSize === 'function') {
                                                setTimeout(() => {
                                                    mapInstance.invalidateSize();
                                                    console.log('✅ 地图尺寸已重新计算(移动后)');
                                                }, 100);
                                            }
                                        });

                                        // 设置地图已初始化标志
                                        mapInitialized = true;

                                        // 立即暴露全局实例（不再延迟）
                                        window.mapInstance = mapInstance;
                                        console.log('🌍 地图实例已安全暴露到全局');

                                        // 清理旧实例（在新实例完全就绪后）
                                        if (oldInstance && oldInstance !== mapInstance) {
                                            try {
                                                oldInstance.remove();
                                                console.log('✅ 已清理旧的地图实例');
                                            } catch (e) {
                                                console.warn('清理旧地图实例时出现警告:', e);
                                            }
                                        }

                                        console.log('✅ 地图初始化完全成功!');
                                    } else {
                                        throw new Error('地图方法测试失败');
                                    }
                                } catch (testError) {
                                    console.error('地图方法测试失败:', testError);
                                }
                            }
                        }, 200); // 额外延迟确保地图完全稳定
                    }
                }, 100);
            }
        }, 50);

        // 不立即暴露全局实例，等待完全就绪
        return mapInstance;
    } catch (error) {
        console.error('地图初始化失败:', error);
        // 不要立即设为null，保留旧实例（如果有的话）
        if (!oldInstance) {
            // 只有在从未有过实例的情况下才设为null
            mapInstance = null;
            mapInitialized = false;
        } else {
            console.warn('地图初始化失败，但保留旧实例以维持系统稳定');
            mapInstance = oldInstance;
            window.mapInstance = oldInstance;
        }
        return mapInstance; // 返回旧实例或null
    }
}

// 当前编辑模式
window.editMode = 'draw'; // 'draw', 'edit', 'delete'
window.selectedNode = null;
window.nodeMarkers = [];

// 地图点击事件处理
function onMapClick(e) {
    const { lat, lng } = e.latlng;

    // 坐标拾取模式：派发事件后直接返回，不进入绘图逻辑
    if (window.isCoordPickMode) {
        window.dispatchEvent(new CustomEvent('coordPicked', {
            detail: { lat, lng }
        }));
        return;
    }

    if (!window.isDrawingMode) return;

    if (window.editMode === 'draw') {
        addNodeToPath(lat, lng);
    }
}

// 添加节点到路径
function addNodeToPath(lat, lng) {
    if (!currentPath) {
        // 创建新路径
        currentPath = {
            id: `path_${Date.now()}`,
            points: [],
            properties: {
                name: `路径${window.paths.length + 1}`,
                color: '#3388ff',
                weight: 5,
                opacity: 0.7
            }
        };
        currentPathLayer = L.polyline([], {
            color: currentPath.properties.color,
            weight: currentPath.properties.weight,
            opacity: currentPath.properties.opacity
        }).addTo(mapInstance);
        window.paths.push(currentPath);

        console.log(`创建新路径: ${currentPath.properties.name}`);
    }

    // 添加点到当前路径
    const point = {
        id: `node_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        name: `节点${currentPath.points.length + 1}`,
        lat: lat,
        lng: lng,
        properties: {
            editable: true,
            draggable: true
        }
    };

    currentPath.points.push(point);

    // 创建可编辑的标记
    const marker = createEditableMarker(point, currentPath);
    window.nodeMarkers.push(marker);

    // 更新路径显示
    updatePathDisplay(currentPath);

    console.log(`添加节点: ${point.name} at [${lat.toFixed(6)}, ${lng.toFixed(6)}]`);

    // 触发节点添加事件
    window.dispatchEvent(new CustomEvent('nodeAdded', {
        detail: { node: point, path: currentPath }
    }));
}

// 创建可编辑的标记
function createEditableMarker(point, path) {
    const marker = L.marker([point.lat, point.lng], {
        draggable: point.properties.draggable,
        title: point.name
    }).addTo(mapInstance);

    // 绑定弹出窗口
    marker.bindPopup(`
        <div class="node-popup">
            <h4>${point.name}</h4>
            <p><strong>坐标:</strong> ${point.lat.toFixed(6)}, ${point.lng.toFixed(6)}</p>
            <div class="popup-buttons">
                <button onclick="editNode('${point.id}')">编辑</button>
                <button onclick="deleteNode('${point.id}')">删除</button>
            </div>
        </div>
    `);

    // 拖拽事件
    marker.on('dragend', function(e) {
        const newLatLng = e.target.getLatLng();
        updateNodePosition(point.id, newLatLng.lat, newLatLng.lng);
    });

    // 右键菜单
    marker.on('contextmenu', function(e) {
        showNodeContextMenu(e, point);
    });

    // 存储关联信息
    marker._nodeId = point.id;
    marker._pathId = path.id;

    return marker;
}

// 更新节点位置
function updateNodePosition(nodeId, newLat, newLng) {
    // 找到节点和路径
    const path = window.paths.find(p => p.points.some(point => point.id === nodeId));
    if (!path) return;

    const point = path.points.find(p => p.id === nodeId);
    if (!point) return;

    // 更新坐标
    point.lat = newLat;
    point.lng = newLng;

    // 更新路径显示
    updatePathDisplay(path);

    console.log(`节点 ${point.name} 移动到 [${newLat.toFixed(6)}, ${newLng.toFixed(6)}]`);

    // 触发节点更新事件
    window.dispatchEvent(new CustomEvent('nodeUpdated', {
        detail: { node: point, path: path }
    }));
}

// 更新路径显示
function updatePathDisplay(path) {
    if (!path.polyline) return;

    const latLngs = path.points.map(p => [p.lat, p.lng]);
    path.polyline.setLatLngs(latLngs);

    // 更新弹出窗口信息
    path.polyline.bindPopup(`
        <div class="path-popup">
            <h4>${path.properties.name}</h4>
            <p><strong>节点数:</strong> ${path.points.length}</p>
            <p><strong>路径长度:</strong> ${calculatePathLength(path.points).toFixed(2)} 米</p>
            <div class="popup-buttons">
                <button onclick="editPath('${path.id}')">编辑路径</button>
                <button onclick="deletePath('${path.id}')">删除路径</button>
            </div>
        </div>
    `);
}

// 完成路径绘制
function finishPath() {
    if (currentPath && currentPath.points.length > 0) {
        console.log('路径完成:', currentPath);
        currentPath = null;
        currentPathLayer = null;
    }
}

// 清除所有路径
function clearPaths() {
    // 清除地图上的所有路径图层
    window.paths.forEach(path => {
        if (path.polyline) {
            mapInstance.removeLayer(path.polyline);
        }
    });
    
    // 重置路径数组
    window.paths = [];
    currentPath = null;
    currentPathLayer = null;
}

// 计算路径长度（单位：米）
function calculatePathLength(points) {
    let length = 0;
    for (let i = 1; i < points.length; i++) {
        const p1 = L.latLng(points[i-1].lat, points[i-1].lng);
        const p2 = L.latLng(points[i].lat, points[i].lng);
        length += p1.distanceTo(p2);
    }
    return length;
}

// 经纬度转瓦片坐标（支持API统一调用）
async function latLngToTileXY(lat, lng, zoom) {
    try {
        // 优先使用统一API服务
        if (window.coordinateService) {
            const result = await window.coordinateService.latLngToTile(lat, lng, zoom);
            if (result.success) {
                return result.data;
            }
        }
    } catch (error) {
        console.warn('API坐标转换失败，使用本地计算:', error);
    }

    // 本地备用计算
    const n = Math.pow(2, zoom);
    const x = Math.floor((lng + 180) / 360 * n);
    const latRad = lat * Math.PI / 180;
    const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
    return { x, y, z: zoom };
}

// 瓦片坐标转换为经纬度坐标（支持API统一调用）
async function tileXYToLatLng(x, y, zoom) {
    try {
        // 优先使用统一API服务
        if (window.coordinateService) {
            const result = await window.coordinateService.tileToLatLng(x, y, zoom);
            if (result.success) {
                return result.data;
            }
        }
    } catch (error) {
        console.warn('API坐标转换失败，使用本地计算:', error);
    }

    // 本地备用计算
    const n = Math.pow(2, zoom);
    const lng = (x / n) * 360 - 180;
    const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n)));
    const lat = latRad * 180 / Math.PI;
    return { lat, lng };
}

// 计算两点之间的距离（支持API统一调用，哈弗辛公式，返回单位为千米）
async function calculateDistance(lat1, lng1, lat2, lng2) {
    try {
        // 优先使用统一API服务
        if (window.coordinateService) {
            const point1 = { lat: lat1, lng: lng1 };
            const point2 = { lat: lat2, lng: lng2 };
            const result = await window.coordinateService.calculateDistance(point1, point2);
            if (result.success) {
                return result.data.distanceKm; // 返回千米单位
            }
        }
    } catch (error) {
        console.warn('API距离计算失败，使用本地计算:', error);
    }

    // 本地备用计算
    const R = 6371; // 地球半径（千米）
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a =
        Math.sin(dLat/2) * Math.sin(dLat/2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLng/2) * Math.sin(dLng/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    return R * c;
}

// 获取周围瓦片（支持API统一调用）
async function getAroundTiles(tileXY, amount) {
    try {
        // 优先使用统一API服务
        if (window.coordinateService) {
            const result = await window.coordinateService.getAroundTiles(tileXY.x, tileXY.y, tileXY.z, amount);
            if (result.success) {
                return result.data.tiles;
            }
        }
    } catch (error) {
        console.warn('API周围瓦片计算失败，使用本地计算:', error);
    }

    // 本地备用计算
    const tiles = [];
    for (let i = -amount; i <= amount; i++) {
        for (let j = -amount; j <= amount; j++) {
            tiles.push({
                x: tileXY.x + i,
                y: tileXY.y + j,
                z: tileXY.z
            });
        }
    }
    return tiles;
}

// 编辑节点
function editNode(nodeId) {
    const path = window.paths.find(p => p.points.some(point => point.id === nodeId));
    if (!path) return;

    const point = path.points.find(p => p.id === nodeId);
    if (!point) return;

    const newName = prompt('请输入新的节点名称:', point.name);
    if (newName && newName !== point.name) {
        point.name = newName;

        // 更新标记
        const marker = window.nodeMarkers.find(m => m._nodeId === nodeId);
        if (marker) {
            marker.setTooltipContent(newName);
            marker.getPopup().setContent(`
                <div class="node-popup">
                    <h4>${point.name}</h4>
                    <p><strong>坐标:</strong> ${point.lat.toFixed(6)}, ${point.lng.toFixed(6)}</p>
                    <div class="popup-buttons">
                        <button onclick="editNode('${point.id}')">编辑</button>
                        <button onclick="deleteNode('${point.id}')">删除</button>
                    </div>
                </div>
            `);
        }

        console.log(`节点重命名为: ${newName}`);
    }
}

// 删除节点
function deleteNode(nodeId) {
    if (!confirm('确定要删除这个节点吗？')) return;

    const path = window.paths.find(p => p.points.some(point => point.id === nodeId));
    if (!path) return;

    // 删除节点
    path.points = path.points.filter(p => p.id !== nodeId);

    // 删除标记
    const markerIndex = window.nodeMarkers.findIndex(m => m._nodeId === nodeId);
    if (markerIndex !== -1) {
        const marker = window.nodeMarkers[markerIndex];
        mapInstance.removeLayer(marker);
        window.nodeMarkers.splice(markerIndex, 1);
    }

    // 如果路径没有节点了，删除路径
    if (path.points.length === 0) {
        deletePath(path.id);
    } else {
        // 更新路径显示
        updatePathDisplay(path);
    }

    console.log(`节点已删除: ${nodeId}`);
}

// 编辑路径
function editPath(pathId) {
    const path = window.paths.find(p => p.id === pathId);
    if (!path) return;

    const newName = prompt('请输入新的路径名称:', path.properties.name);
    if (newName && newName !== path.properties.name) {
        path.properties.name = newName;
        updatePathDisplay(path);
        console.log(`路径重命名为: ${newName}`);
    }
}

// 删除路径
function deletePath(pathId) {
    if (!confirm('确定要删除这条路径及其所有节点吗？')) return;

    const pathIndex = window.paths.findIndex(p => p.id === pathId);
    if (pathIndex === -1) return;

    const path = window.paths[pathIndex];

    // 删除路径上的所有标记
    window.nodeMarkers = window.nodeMarkers.filter(marker => {
        if (marker._pathId === pathId) {
            mapInstance.removeLayer(marker);
            return false;
        }
        return true;
    });

    // 删除路径线
    if (path.polyline) {
        mapInstance.removeLayer(path.polyline);
    }

    // 从数组中删除路径
    window.paths.splice(pathIndex, 1);

    // 如果删除的是当前路径，清空当前路径
    if (currentPath && currentPath.id === pathId) {
        currentPath = null;
        currentPathLayer = null;
    }

    console.log(`路径已删除: ${pathId}`);
}

// 显示节点右键菜单
function showNodeContextMenu(e, point) {
    e.originalEvent.preventDefault();

    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.style.position = 'absolute';
    menu.style.left = e.originalEvent.pageX + 'px';
    menu.style.top = e.originalEvent.pageY + 'px';
    menu.style.background = '#fff';
    menu.style.border = '1px solid #ccc';
    menu.style.borderRadius = '4px';
    menu.style.padding = '5px 0';
    menu.style.zIndex = '10000';

    menu.innerHTML = `
        <div onclick="editNode('${point.id}')" style="padding: 5px 15px; cursor: pointer;">编辑节点</div>
        <div onclick="deleteNode('${point.id}')" style="padding: 5px 15px; cursor: pointer;">删除节点</div>
        <div onclick="insertNodeBefore('${point.id}')" style="padding: 5px 15px; cursor: pointer;">在此前插入节点</div>
        <div onclick="insertNodeAfter('${point.id}')" style="padding: 5px 15px; cursor: pointer;">在此后插入节点</div>
    `;

    document.body.appendChild(menu);

    // 点击其他地方关闭菜单
    setTimeout(() => {
        document.addEventListener('click', function closeMenu() {
            if (menu.parentNode) {
                menu.parentNode.removeChild(menu);
            }
            document.removeEventListener('click', closeMenu);
        });
    }, 100);
}

// 在节点前插入新节点
function insertNodeBefore(nodeId) {
    const path = window.paths.find(p => p.points.some(point => point.id === nodeId));
    if (!path) return;

    const nodeIndex = path.points.findIndex(p => p.id === nodeId);
    if (nodeIndex === -1) return;

    const currentNode = path.points[nodeIndex];
    const prevNode = nodeIndex > 0 ? path.points[nodeIndex - 1] : null;

    // 计算插入位置（中点）
    let insertLat, insertLng;
    if (prevNode) {
        insertLat = (prevNode.lat + currentNode.lat) / 2;
        insertLng = (prevNode.lng + currentNode.lng) / 2;
    } else {
        // 如果是第一个节点，向北偏移一点
        insertLat = currentNode.lat + 0.001;
        insertLng = currentNode.lng;
    }

    // 创建新节点
    const newPoint = {
        id: `node_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        name: `节点${path.points.length + 1}`,
        lat: insertLat,
        lng: insertLng,
        properties: {
            editable: true,
            draggable: true
        }
    };

    // 插入到指定位置
    path.points.splice(nodeIndex, 0, newPoint);

    // 创建标记
    const marker = createEditableMarker(newPoint, path);
    window.nodeMarkers.push(marker);

    // 更新路径显示
    updatePathDisplay(path);

    console.log(`在节点 ${currentNode.name} 前插入新节点: ${newPoint.name}`);
}

// 在节点后插入新节点
function insertNodeAfter(nodeId) {
    const path = window.paths.find(p => p.points.some(point => point.id === nodeId));
    if (!path) return;

    const nodeIndex = path.points.findIndex(p => p.id === nodeId);
    if (nodeIndex === -1) return;

    const currentNode = path.points[nodeIndex];
    const nextNode = nodeIndex < path.points.length - 1 ? path.points[nodeIndex + 1] : null;

    // 计算插入位置（中点）
    let insertLat, insertLng;
    if (nextNode) {
        insertLat = (currentNode.lat + nextNode.lat) / 2;
        insertLng = (currentNode.lng + nextNode.lng) / 2;
    } else {
        // 如果是最后一个节点，向南偏移一点
        insertLat = currentNode.lat - 0.001;
        insertLng = currentNode.lng;
    }

    // 创建新节点
    const newPoint = {
        id: `node_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        name: `节点${path.points.length + 1}`,
        lat: insertLat,
        lng: insertLng,
        properties: {
            editable: true,
            draggable: true
        }
    };

    // 插入到指定位置
    path.points.splice(nodeIndex + 1, 0, newPoint);

    // 创建标记
    const marker = createEditableMarker(newPoint, path);
    window.nodeMarkers.push(marker);

    // 更新路径显示
    updatePathDisplay(path);

    console.log(`在节点 ${currentNode.name} 后插入新节点: ${newPoint.name}`);
}

// 设置编辑模式
function setEditMode(mode) {
    window.editMode = mode;
    console.log(`编辑模式切换为: ${mode}`);

    // 更新界面显示
    window.dispatchEvent(new CustomEvent('editModeChanged', {
        detail: { mode: mode }
    }));
}

// 暴露全局方法
window.finishPath = finishPath;
window.clearPaths = clearPaths;
window.latLngToTileXY = latLngToTileXY;
window.tileXYToLatLng = tileXYToLatLng;
window.getAroundTiles = getAroundTiles;
window.calculatePathLength = calculatePathLength;
window.calculateDistance = calculateDistance;

// 新增的全局方法
window.editNode = editNode;
window.deleteNode = deleteNode;
window.editPath = editPath;
window.deletePath = deletePath;
window.insertNodeBefore = insertNodeBefore;
window.insertNodeAfter = insertNodeAfter;
window.setEditMode = setEditMode;
window.addNodeToPath = addNodeToPath;
window.updateNodePosition = updateNodePosition;

function updateMapView(lat, lng, zoom) {
    if (!mapInstance) {
        console.error('地图尚未初始化，无法更新视图');
        return false;
    }

    try {
        mapInstance.setView([lat, lng], zoom);
        console.log(`地图视图已更新: 位置[${lat},${lng}], 缩放级别${zoom}`);
        return true;
    } catch (error) {
        console.error('更新地图视图失败:', error);
        return false;
    }
}

function addMarker(lat, lng, title = '标记') {
    if (!mapInstance) {
        console.error('地图尚未初始化，无法添加标记');
        return null;
    }

    try {
        const marker = L.marker([lat, lng]).addTo(mapInstance);
        if (title) {
            marker.bindPopup(title).openPopup();
        }
        markers.push(marker);
        console.log(`已添加标记: [${lat},${lng}], 标题: ${title}`);
        return marker;
    } catch (error) {
        console.error('添加标记失败:', error);
        return null;
    }
}

function drawLine(startLat, startLng, endLat, endLng, color = '#3388ff', weight = 5, opacity = 0.7) {
    if (!mapInstance) {
        console.error('地图尚未初始化，无法绘制线段');
        return null;
    }

    try {
        const polyline = L.polyline([
            [startLat, startLng],
            [endLat, endLng]
        ], {
            color: color,
            weight: weight,
            opacity: opacity
        }).addTo(mapInstance);

        lines.push(polyline);
        console.log(`已绘制线段: 从[${startLat},${startLng}]到[${endLat},${endLng}]`);
        return polyline;
    } catch (error) {
        console.error('绘制线段失败:', error);
        return null;
    }
}

function clearMarkers() {
    if (!mapInstance) {
        console.error('地图尚未初始化，无法清除标记');
        return false;
    }

    try {
        markers.forEach(marker => {
            mapInstance.removeLayer(marker);
        });
        markers = [];
        console.log('已清除所有标记');
        return true;
    } catch (error) {
        console.error('清除标记失败:', error);
        return false;
    }
}

function clearLines() {
    if (!mapInstance) {
        console.error('地图尚未初始化，无法清除线段');
        return false;
    }

    try {
        lines.forEach(line => {
            mapInstance.removeLayer(line);
        });
        lines = [];
        console.log('已清除所有线段');
        return true;
    } catch (error) {
        console.error('清除线段失败:', error);
        return false;
    }
}

function addClickListener(callback) {
    if (!mapInstance) {
        console.error('地图尚未初始化，无法添加点击监听器');
        return false;
    }

    try {
        const mapClickHandler = (e) => {
            callback({
                lat: e.latlng.lat,
                lng: e.latlng.lng
            });
        };

        mapInstance.on('click', mapClickHandler);
        clickListeners.push({
            callback: callback,
            handler: mapClickHandler
        });

        console.log('已添加地图点击监听器');
        return true;
    } catch (error) {
        console.error('添加点击监听器失败:', error);
        return false;
    }
}

function removeClickListener(callback) {
    if (!mapInstance) {
        console.error('地图尚未初始化，无法移除点击监听器');
        return false;
    }

    try {
        const listenerIndex = clickListeners.findIndex(listener => listener.callback === callback);

        if (listenerIndex !== -1) {
            const listener = clickListeners[listenerIndex];
            mapInstance.off('click', listener.handler);
            clickListeners.splice(listenerIndex, 1);
            console.log('已移除地图点击监听器');
            return true;
        } else {
            console.warn('未找到指定的点击监听器');
            return false;
        }
    } catch (error) {
        console.error('移除点击监听器失败:', error);
        return false;
    }
}

function getMap() {
    return mapInstance;
}

// 检查地图是否已初始化
function isMapInitialized() {
    return mapInstance !== null && mapInstance !== undefined;
}

// 重载瓦片图层（响应数据源切换）
function reloadTileLayer() {
    if (!mapInstance || !currentTileLayer) {
        console.warn('地图未初始化或无瓦片图层，跳过重载');
        return;
    }

    try {
        console.log('正在重载瓦片图层...');

        const useMongoDBSource = !!(window.app && window.app.useMongoDBSource);

        // 移除旧图层
        mapInstance.removeLayer(currentTileLayer);

        // 创建新图层
        const tileLayer = new smartTileLayer('', {
            ...(useMongoDBSource ? {} : { minZoom: AMAP_MIN_ZOOM, maxZoom: AMAP_MAX_ZOOM }),
            attribution: useMongoDBSource ? '&copy; 本地地图数据' : '&copy; 高德地图',
            errorTileUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQIHWNgAAIAAAUAAY27m/MAAAAASUVORK5CYII='
        });

        // 添加新图层
        tileLayer.addTo(mapInstance);
        currentTileLayer = tileLayer;

        console.log('瓦片图层重载完成');
    } catch (error) {
        console.error('重载瓦片图层失败:', error);
    }
}

// 监听地图数据源切换事件
window.addEventListener('mapSourceChanged', function(e) {
    console.log('收到地图数据源切换事件:', e.detail);
    reloadTileLayer();
});

// 暴露给全局
window.mapModule = {
    initMap,
    updateMapView,
    addMarker,
    drawLine,
    clearMarkers,
    clearLines,
    addClickListener,
    removeClickListener,
    isMapInitialized,
    getMap,
    latLngToTileXY,
    tileXYToLatLng,
    calculateDistance,
    getAroundTiles,
    calculatePathLength
};

// 暴露全局变量供其他模块调用
window.calculateDistance = calculateDistance; 

