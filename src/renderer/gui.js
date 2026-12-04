// 地图应用的GUI模块
console.log('GUI模块加载中...');

// 确保需要的全局变量已初始化
window.guiModule = window.guiModule || {};
window.paths = window.paths || [];

// 初始化Vue应用
window.guiModule.initApp = function() {
  console.log('初始化Vue应用...');

  if (!window.Vue) {
    console.error('Vue未加载！');
    return;
  }

  try {
    // 添加全局错误处理
    window.addEventListener('error', (event) => {
      // 忽略ResizeObserver错误（这是浏览器内部问题，不影响功能）
      if (event.message && event.message.includes('ResizeObserver')) {
        event.preventDefault();
        return;
      }

      console.error('全局错误:', event.error);
      console.error('错误信息:', event.message);
      console.error('发生错误的文件:', event.filename);
      console.error('错误行号:', event.lineno);
      console.error('错误列号:', event.colno);
    });

    console.log('已添加全局错误监听');

    // 确保PathDisplayManager已加载
    if (!window.pathDisplayManager) {
      console.error('PathDisplayManager未加载！');
      return;
    }

    // 校正路径的Leaflet图层引用（存在Vue外部，避免循环引用被Proxy代理）
    window._correctedPathLayers = new Map();

    const app = Vue.createApp({
      data() {
        return {
          // 基础配置
          activeTab: 'map',

          // 地图参数
          latitude: 30.5928,
          longitude: 114.3055,
          zoomLevel: 12,
          r_t: 1.1,

          // 地图源切换状态
          useMongoDBSource: false,

          // 坐标拾取
          coordPickMode: false,
          pickedCoord: null,

          // MongoDB相关状态
          tileQuery: {
            z: 15,
            x: 0,
            y: 0
          },
          tileData: [],

          // OCR相关配置
          pathSamplingEnabled: true,
          pathExtractionMethod: 'hsv',  // 路径提取方法: 'hsv'(颜色分离) 或 'unet'(深度学习)
          geocodeSearchText: '',      // 地名查询输入
          geocodeLoading: false,      // 查询加载状态
          geocodeResults: [],         // 查询结果列表
          pathEndpointsEnabled: false,
          pathEndpoints: {
            start: { name: '链路起点', lng: '', lat: '' },
            end: { name: '链路终点', lng: '', lat: '' }
          },
          knownStationsEnabled: false,
          knownStations: [],              // 非起终点站点 [{name, lng, lat}, ...]
          knownStationInput: { name: '', lng: '', lat: '' },
          knownStationResults: [],
          // 路径相关
          paths: [],
          isAddingPath: false,
          currentPath: null,

          // 路径管理编辑相关
          isPathManagementMode: false,
          selectedPathIndex: -1,
          pathEditMarkers: [],
          _editMarkersCreationId: 0,  // [v3.8.6] 用于取消旧的创建任务
          pathHighlightPolyline: null,

          // 图片相关
          imageFile: null,
          imageUrl: null,

          // 多图片管理
          uploadedImages: [],
          selectedImageIndex: -1,
          pathAnnotationDialog: {
            visible: false,
            imageId: null,
            mode: 'start',
            loading: false,
            error: '',
            imageWidth: 0,
            imageHeight: 0,
            startPixel: null,
            endPixel: null,
            startSnappedPixel: null,
            endSnappedPixel: null,
            selectedCurvePath: [],
            selectedCurvePathImageSize: null,
            branchPoints: [],
            snapDistances: null,
            hasBranch: false,
            previewConfirmed: false,
            extractionMethod: null,
            maskImage: null,
            maskImageSize: null
          },

          // OCR相关状态
          ocrSocket: null,
          ocrConnected: false,
          ocrProcessing: false,
          ocrResults: null,
          ocrError: null,
          useMongoDBForOCR: false,  // OCR数据源选择（false=MBTiles, true=MongoDB）
          ocrDataSource: 'MBTiles (44,981条)',  // 当前数据源显示
          screenshotLoading: false,  // 截图加载状态

          // OCR队列管理
          ocrQueue: [],  // 待处理的OCR任务队列
          ocrQueueProcessing: false,  // 队列是否正在处理
          ocrQueueStats: {  // 队列统计信息
            total: 0,
            completed: 0,
            failed: 0
          },

          // OCR输出目录句柄（用于File System Access API）
          ocrOutputDirHandle: null,

          // 像素坐标转换器
          pixelConverter: {
            x: 400,
            y: 300,
            zoom: 10,
            loading: false,
            result: null,
            error: null
          },

          // 人工标注校正
          manualAnnotation: {
            active: false,
            hasCalibrationData: false,
            curvePathPixels: [],
            _origCurvePathPixels: [],
            _origStartPixel: null,
            imageWidth: 0,
            imageHeight: 0,
            initialParams: null,
            startLngLat: [0, 0],
            scaleOverall: 1.0,
            scaleX: 1.0,
            scaleY: 1.0,
            polylineLayer: null,
            startMarker: null,
            referencePoints: [],
            refInput: { lng: '', lat: '' },
            markingMode: false,
            selectedPixelIndex: -1,
            refMarkers: [],
            panStep: 0.05,
            isCalibrating: false,
            rotationAngle: 0,
          },

          // 路径管理对话框
          pathDialogVisible: false,
          editingPathIndex: -1,
          editingPathName: '',
        };
      },
      
      watch: {
        // 监听paths数组的变化
        paths: {
          handler(newPaths, oldPaths) {
            console.log('路径数组发生变化:', {
              newLength: newPaths.length,
              oldLength: oldPaths ? oldPaths.length : '未知'
            });
            
            // 检查每条路径的萨格纳克属性
            if (newPaths && newPaths.length > 0) {
              newPaths.forEach((path, index) => {
                console.log(`路径 ${index} (${path.name}) 检查:`, {
                  点数: path.points ? path.points.length : 0,
                  长度: path.length,
                  萨格纳克效应: path.sagnacEffect,
                  萨格纳克方向: path.sagnacDirection,
                  萨格纳克边界值: path.sagnacBound,
                  类型: {
                    effect: typeof path.sagnacEffect,
                    direction: typeof path.sagnacDirection,
                    bound: typeof path.sagnacBound
                  }
                });
              });
            }
          },
          deep: true
        },
        
        // 监听r_t参数变化
        r_t(newValue, oldValue) {
          console.log(`r_t参数变化: ${oldValue} -> ${newValue}`);
          
          // 如果有路径且参数明显变化，提示用户重新计算
          if (this.paths && this.paths.length > 0) {
            const diff = Math.abs(parseFloat(newValue) - parseFloat(oldValue));
            if (diff > 0.01) {
              // ElementPlus.ElMessage({
              //   message: `r_t参数已更改，您可能需要重新计算萨格纳克效应以应用新参数`,
              //   type: 'warning',
              //   duration: 5000
              // });
            }
          }
        }
      },
      
      mounted() {
        console.log('Vue应用已挂载');

        // 检查API客户端是否已加载（已禁用，不需要后端API）
        // if (window.apiClient) {
        //   console.log('API客户端已可用:', window.apiClient);
        // }
        console.log('前端模式：不依赖后端API');

        // 先应用Leaflet标记补丁，防止_latLngToNewLayerPoint错误
        this.patchLeafletMarker();

        this.initializeMap();

        // 初始化OCR连接 - 使用HTTP方式代替Socket.IO
        this.initOCRConnection();

        // 初始化像素坐标转换API
        this.initPixelToLatLngAPI();

        // 为已有的路径自动计算萨格纳克效应和迁移到统一显示系统
        this.$nextTick(() => {
          if (this.paths && this.paths.length > 0) {
            console.log(`页面加载完成，发现${this.paths.length}条路径，自动处理中...`);
            setTimeout(() => {
              this.paths.forEach((path, index) => {
                // 迁移到新的全局显示管理器（跳过，避免格式问题）
                // console.log(`迁移路径#${index} "${path.name}" 到全局显示管理器`);
                // window.pathDisplayManager.createDisplay(path.name, path);

                // 自动计算萨格纳克效应
                if (path.points && path.points.length >= 2 &&
                    (path.sagnacEffect === null || path.sagnacEffect === undefined)) {
                  console.log(`自动计算路径#${index} "${path.name}"的萨格纳克效应`);
                  this.calculateSagnacDirect(index);
                }
              });
            }, 1000); // 延长等待时间确保地图完全就绪
          }
        });

        // 监听坐标拾取事件
        window.addEventListener('coordPicked', (e) => {
          this.pickedCoord = e.detail;
          // 移除旧标记，添加新标记
          if (window._coordMarker && window.mapInstance) {
            window.mapInstance.removeLayer(window._coordMarker);
          }
          if (window.mapInstance) {
            window._coordMarker = L.marker([e.detail.lat, e.detail.lng], {
              icon: L.divIcon({
                className: '',
                html: '<div style="width:12px;height:12px;background:#e74c3c;border:2px solid #fff;border-radius:50%;box-shadow:0 0 4px rgba(0,0,0,0.5);"></div>',
                iconSize: [12, 12],
                iconAnchor: [6, 6]
              })
            })
              .addTo(window.mapInstance)
              .bindPopup(`纬度: ${e.detail.lat.toFixed(6)}<br>经度: ${e.detail.lng.toFixed(6)}`)
              .openPopup();
          }
        });
      },
      
      methods: {
         
          // 地名查询经纬度
          async searchGeocode() {
              if (!this.geocodeSearchText.trim()) {
                 alert('请输入地名');
                  return;
              }

              this.geocodeLoading = true;
              this.geocodeResults = [];

              try {
                  const response = await fetch(`/api/ocr/geocode?name=${encodeURIComponent(this.geocodeSearchText)}`);
                  const data = await response.json();

                  if (data.success) {
                      this.geocodeResults = data.results;
                     console.log(`[地名查询] 找到 ${data.count} 个结果`);
                  } else {
                      alert(data.error || '未找到结果');
                  }
              } catch (error) {
                  console.error('[地名查询] 失败:', error);
                   alert('查询失败: ' + error.message);
              } finally {
                  this.geocodeLoading = false;
              }
          },

          // 定位到查询结果
          locateGeocode(item) {
              if (this.map && item.lng && item.lat) {
                  this.map.setView([item.lat, item.lng], 12);
                  L.marker([item.lat, item.lng])
                      .addTo(this.map)
                      .bindPopup(`<b>${item.name}</b><br>${item.fullAddress}<br>经度: ${item.lng}<br>纬度: ${item.lat}`)
                      .openPopup();
                   console.log(`[地名查询] 已定位到: ${item.name}`);
              }
          },

        normalizeStationForRequest(station, label) {
          const rawLng = typeof station.lng === 'string' ? station.lng.trim() : station.lng;
          const rawLat = typeof station.lat === 'string' ? station.lat.trim() : station.lat;
          if (rawLng === '' || rawLng === null || rawLng === undefined ||
              rawLat === '' || rawLat === null || rawLat === undefined) {
            throw new Error(`请完整填写${label}的经度和纬度`);
          }
          const lng = Number(rawLng);
          const lat = Number(rawLat);
          if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
            throw new Error(`${label}的经度和纬度必须是数字`);
          }
          if (lng < -180 || lng > 180) {
            throw new Error(`${label}的经度必须在[-180, 180]范围内`);
          }
          if (lat < -90 || lat > 90) {
            throw new Error(`${label}的纬度必须在[-90, 90]范围内`);
          }
          return {
            name: String(station.name || label),
            lng,
            lat
          };
        },

        buildOCRLocationPayload(imageRecord = null) {
          const payload = {
            // known_stations 明确表示非起终点，禁止后端把恰好两个普通站点猜成端点。
            known_stations_are_non_endpoints: true
          };

          if (this.pathEndpointsEnabled) {
            payload.path_endpoints = {
              start: this.normalizeStationForRequest(this.pathEndpoints.start, '链路起点'),
              end: this.normalizeStationForRequest(this.pathEndpoints.end, '链路终点')
            };
          }

          if (this.knownStationsEnabled && this.knownStations.length > 0) {
            payload.known_stations = this.knownStations.map((station, index) =>
              this.normalizeStationForRequest(station, `非起终点站点${index + 1}`)
            );
          }

          const annotation = imageRecord?.pathAnnotation;
          if (annotation?.confirmed) {
            payload.path_selection = {
              color: 'red',
              method: 'manual_image_click',
              image_size: [annotation.imageWidth, annotation.imageHeight],
              start_pixel: [...annotation.start.clickedPixel],
              end_pixel: [...annotation.end.clickedPixel],
              max_snap_distance_pixels: annotation.maxSnapDistancePixels || 120
            };
            if (Array.isArray(annotation.selectedCurvePath) && annotation.selectedCurvePath.length >= 2) {
              payload.path_selection.selected_curve_path = annotation.selectedCurvePath.map(point => [...point]);
              payload.path_selection.selected_curve_path_image_size = annotation.selectedCurvePathImageSize
                ? [...annotation.selectedCurvePathImageSize]
                : [annotation.imageWidth, annotation.imageHeight];
              payload.path_selection.preview_extraction_method = annotation.extractionMethod || '';
            }
          }

          return payload;
        },

        buildOCRRequestSnapshot(imageRecord) {
          const annotationMethod = imageRecord?.pathAnnotation?.extractionMethod;
          const pathExtractionMethod = annotationMethod === 'unet'
            ? 'unet'
            : (annotationMethod && annotationMethod.startsWith('hsv') ? 'hsv' : this.pathExtractionMethod);
          return JSON.parse(JSON.stringify({
            path_sampling_enabled: this.pathSamplingEnabled,
            path_extraction_method: pathExtractionMethod,
            ...this.buildOCRLocationPayload(imageRecord)
          }));
        },

        swapPathEndpoints() {
          const start = { ...this.pathEndpoints.start };
          this.pathEndpoints.start = { ...this.pathEndpoints.end };
          this.pathEndpoints.end = start;
          this.uploadedImages.forEach(image => {
            const annotation = image.pathAnnotation;
            if (!annotation?.confirmed) return;
            const annotationStart = annotation.start;
            annotation.start = annotation.end;
            annotation.end = annotationStart;
            annotation.selectedCurvePath = [...annotation.selectedCurvePath].reverse();
          });
        },

        clearPathEndpoints() {
          this.pathEndpoints = {
            start: { name: '链路起点', lng: '', lat: '' },
            end: { name: '链路终点', lng: '', lat: '' }
          };
        },

        // 非起终点已知站点搜索
        async searchKnownStation() {
          if (!this.knownStationInput.name.trim()) {
            alert('请输入站点名称');
            return;
          }
          this.knownStationResults = [];
          try {
            const response = await fetch(`/api/ocr/geocode?name=${encodeURIComponent(this.knownStationInput.name)}`);
            const data = await response.json();
            if (data.success) {
              this.knownStationResults = data.results;
              console.log(`[已知站点] 找到 ${data.count} 个结果`);
            } else {
              alert(data.error || '未找到结果');
            }
          } catch (error) {
            console.error('[已知站点] 查询失败:', error);
            alert('查询失败: ' + error.message);
          }
        },

        // 从搜索结果选择并添加到列表
        selectKnownStation(item) {
          this.knownStations.push({
            name: item.name,
            lng: String(item.lng),
            lat: String(item.lat)
          });
          this.knownStationInput = { name: '', lng: '', lat: '' };
          this.knownStationResults = [];
          console.log(`[已知站点] 已添加: ${item.name} (${item.lng}, ${item.lat})，共 ${this.knownStations.length} 个`);
        },

        // 手动输入经纬度后添加
        addKnownStation() {
          if (!this.knownStationInput.lng || !this.knownStationInput.lat) {
            alert('请输入经度和纬度');
            return;
          }
          this.knownStations.push({
            name: this.knownStationInput.name || '自定义站点',
            lng: this.knownStationInput.lng,
            lat: this.knownStationInput.lat
          });
          console.log(`[已知站点] 手动添加: ${this.knownStationInput.name || '自定义'} (${this.knownStationInput.lng}, ${this.knownStationInput.lat})，共 ${this.knownStations.length} 个`);
          this.knownStationInput = { name: '', lng: '', lat: '' };
        },

        // 删除指定站点
        removeKnownStation(index) {
          const removed = this.knownStations.splice(index, 1)[0];
          console.log(`[已知站点] 已删除: ${removed.name}，剩余 ${this.knownStations.length} 个`);
        },

        // 清空所有已知站点
        clearKnownStations() {
          this.knownStations = [];
          this.knownStationInput = { name: '', lng: '', lat: '' };
          this.knownStationResults = [];
        },

        // 辅助方法：检查地图实例是否有效
        isMapInstanceValid() {
          return !!(
            window.mapInstance &&
            window.mapInstance._container &&
            window.mapInstance._loaded &&
            typeof window.mapInstance.getZoom === 'function'
          );
        },

        // 辅助方法：安全执行地图操作
        safeMapOperation(operation, fallback = null) {
          if (this.isMapInstanceValid()) {
            try {
              return operation(window.mapInstance);
            } catch (error) {
              console.error('地图操作失败:', error);
              return fallback;
            }
          } else {
            console.warn('地图实例无效，跳过操作');
            return fallback;
          }
        },

        // 地图相关方法
        initializeMap() {
          console.log('开始初始化地图...');

          // 防止重复初始化 - 如果已经有可用的地图实例，不再初始化
          if (window.mapInstance && window.mapInstance._container) {
            console.log('检测到已有可用的地图实例，跳过初始化');
            return;
          }

          // 先应用Leaflet标记补丁，彻底防止_latLngToNewLayerPoint错误
          this.patchLeafletMarker();

          // 等待DOM元素准备就绪
          this.$nextTick(() => {
            // 再次检查地图容器是否存在（使用map-container）
            const mapContainer = document.getElementById('map-container');
            if (!mapContainer) {
              console.error('地图容器#map-container未找到，延迟重试...');
              setTimeout(() => this.initializeMap(), 200);
              return;
            }

            try {
              if (!window.mapModule || typeof window.mapModule.initMap !== 'function') {
                console.error('地图模块未加载，延迟重试...');
                setTimeout(() => this.initializeMap(), 200);
                return;
              }

              const mapInstance = window.mapModule.initMap('map-container', {
                lat: this.latitude,
                lng: this.longitude,
                zoom: this.zoomLevel
              });

              if (mapInstance && mapInstance._container) {
                console.log('地图初始化成功，验证实例:', mapInstance);

                // 注意：不立即设置全局实例，等map.js内部完全就绪后再设置

                // 验证地图实例是否可用
                console.log('地图实例验证:', {
                  hasContainer: !!mapInstance._container,
                  hasGetZoom: typeof mapInstance.getZoom === 'function',
                  hasSetView: typeof mapInstance.setView === 'function',
                  currentZoom: mapInstance.getZoom ? mapInstance.getZoom() : 'N/A'
                });

                console.log('地图初始化流程已启动，等待完全就绪');
              } else {
                console.error('地图初始化失败 - initMap返回无效实例');
                // 延迟重试
                setTimeout(() => this.initializeMap(), 500);
              }
            } catch (error) {
              console.error('地图初始化错误:', error);
              // 延迟重试
              setTimeout(() => this.initializeMap(), 500);
            }
          });
        },

        // Leaflet标记补丁 - 彻底防止_latLngToNewLayerPoint错误
        patchLeafletMarker() {
          if (typeof L !== 'undefined' && L.Marker && !L.Marker._patched) {
            const originalUpdate = L.Marker.prototype.update;

            L.Marker.prototype.update = function() {
              try {
                // 全面检查地图状态
                if (!this._map) {
                  console.warn('标记更新：地图实例不存在，跳过更新');
                  return this;
                }

                if (!this._map._container) {
                  console.warn('标记更新：地图容器不存在，跳过更新');
                  return this;
                }

                if (!this._map._loaded) {
                  console.warn('标记更新：地图未加载完成，跳过更新');
                  return this;
                }

                // 检查关键内部方法
                if (typeof this._map._latLngToNewLayerPoint !== 'function') {
                  console.warn('标记更新：关键方法不存在，跳过更新');
                  return this;
                }

                // 检查地图的内部状态
                if (!this._map._size || !this._map._pixelOrigin) {
                  console.warn('标记更新：地图内部状态无效，跳过更新');
                  return this;
                }

                // 额外检查：确保地图zoom和center都有效
                if (typeof this._map.getZoom !== 'function' ||
                    typeof this._map.getCenter !== 'function') {
                  console.warn('标记更新：地图基础方法不可用，跳过更新');
                  return this;
                }

                return originalUpdate.call(this);
              } catch (e) {
                console.warn('标记更新被安全拦截:', e.message);
                return this;
              }
            };

            // 标记已打补丁
            L.Marker._patched = true;
            console.log('✅ Leaflet标记已打安全补丁');
          }

          // [v3.8.5] 补丁2: 修复_animateZoom期间的null引用错误
          // 问题: 缩放动画时图层的_map引用可能为null，导致_latLngToNewLayerPoint报错
          if (typeof L !== 'undefined' && L.Layer && !L.Layer._animateZoomPatched) {
            const originalOnAnimateZoom = L.Layer.prototype._onAnimateZoom;
            if (originalOnAnimateZoom) {
              L.Layer.prototype._onAnimateZoom = function(e) {
                try {
                  // 关键检查：确保_map存在且有效
                  if (!this._map) {
                    return; // 图层已从地图移除，静默返回
                  }
                  if (!this._map._container) {
                    return; // 地图容器已销毁
                  }
                  if (typeof this._map._latLngToNewLayerPoint !== 'function') {
                    return; // 关键方法不存在
                  }
                  // 安全调用原始方法
                  return originalOnAnimateZoom.call(this, e);
                } catch (err) {
                  // 静默处理错误，避免阻塞动画
                  console.warn('[Leaflet补丁] _onAnimateZoom被安全拦截:', err.message);
                }
              };
              L.Layer._animateZoomPatched = true;
              console.log('✅ Leaflet Layer._onAnimateZoom已打安全补丁');
            }

            // 补丁3: Renderer层面的_animateZoom保护
            if (L.Renderer && L.Renderer.prototype._onAnimateZoom) {
              const originalRendererOnAnimateZoom = L.Renderer.prototype._onAnimateZoom;
              L.Renderer.prototype._onAnimateZoom = function(e) {
                try {
                  if (!this._map || !this._map._container) {
                    return;
                  }
                  if (typeof this._map._latLngToNewLayerPoint !== 'function') {
                    return;
                  }
                  return originalRendererOnAnimateZoom.call(this, e);
                } catch (err) {
                  console.warn('[Leaflet补丁] Renderer._onAnimateZoom被安全拦截:', err.message);
                }
              };
              console.log('✅ Leaflet Renderer._onAnimateZoom已打安全补丁');
            }
          }
        },

        updateMap() {
          const requestedZoom = Number(this.zoomLevel);
          const safeZoom = this.useMongoDBSource
            ? requestedZoom
            : Math.max(3, Math.min(18, requestedZoom));

          if (!this.useMongoDBSource && safeZoom !== requestedZoom) {
            console.warn(`缩放级别${requestedZoom}超出当前地图源范围，已调整为${safeZoom}`);
            this.zoomLevel = safeZoom;
          }

          console.log('更新地图位置:', this.latitude, this.longitude, safeZoom);
          this.safeMapOperation(map => {
            map.setView([this.latitude, this.longitude], safeZoom);
          });
        },

        // 安全地添加标记，彻底防止_latLngToNewLayerPoint错误
        addMarkerSafely(lat, lng, pointNumber, retryCount = 0) {
          const maxRetries = 5;

          // 创建一个专门的地图就绪检查函数
          const isMapFullyReady = () => {
            try {
              if (!window.mapInstance) return false;
              if (!window.mapInstance._container) return false;
              if (!window.mapInstance._loaded) return false;
              if (typeof window.mapInstance.latLngToLayerPoint !== 'function') return false;
              if (typeof window.mapInstance.layerPointToLatLng !== 'function') return false;
              if (typeof window.mapInstance.getZoom !== 'function') return false;
              if (typeof window.mapInstance.getCenter !== 'function') return false;

              // 测试关键方法是否真的能工作
              const testLatLng = [30.5928, 114.3055];
              const testPoint = window.mapInstance.latLngToLayerPoint(testLatLng);
              if (!testPoint || typeof testPoint.x !== 'number' || typeof testPoint.y !== 'number') return false;

              // 反向测试
              const testLatLng2 = window.mapInstance.layerPointToLatLng(testPoint);
              if (!testLatLng2 || typeof testLatLng2.lat !== 'number' || typeof testLatLng2.lng !== 'number') return false;

              return true;
            } catch (e) {
              return false;
            }
          };

          if (!isMapFullyReady()) {
            console.warn(`地图未完全就绪，重试 ${retryCount + 1}/${maxRetries}`);

            if (retryCount < maxRetries) {
              // 递增延迟，给地图更多时间
              const delay = Math.min(1000, 200 * Math.pow(2, retryCount));
              setTimeout(() => {
                this.addMarkerSafely(lat, lng, pointNumber, retryCount + 1);
              }, delay);
            } else {
              console.error('地图就绪检查失败，无法添加标记');
            }
            return;
          }

          try {
            // 验证坐标
            if (isNaN(lat) || isNaN(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
              throw new Error(`无效坐标: lat=${lat}, lng=${lng}`);
            }

            console.log(`准备在坐标 [${lat}, ${lng}] 添加标记 #${pointNumber}`);

            // 使用 setTimeout(0) 确保在下一个事件循环中创建标记
            setTimeout(() => {
              try {
                // 再次检查地图状态
                if (!isMapFullyReady()) {
                  console.error('延迟检查时地图不再就绪');
                  if (retryCount < maxRetries) {
                    this.addMarkerSafely(lat, lng, pointNumber, retryCount + 1);
                  }
                  return;
                }

                // 创建标记 - 但先不添加到地图
                const marker = L.marker([lat, lng], {
                  icon: L.divIcon({
                    className: 'path-adding-marker leaflet-div-icon',
                    html: `<div style="
                      background: #E74C3C;
                      color: white;
                      border: 2px solid white;
                      border-radius: 50%;
                      width: 20px;
                      height: 20px;
                      text-align: center;
                      line-height: 16px;
                      font-weight: bold;
                      font-size: 10px;
                      box-shadow: 0 2px 4px rgba(0,0,0,0.3);
                      position: relative;
                    ">${pointNumber}</div>`,
                    iconSize: [20, 20],
                    iconAnchor: [10, 10]
                  }),
                  zoomAnimation: true,
                  fadeAnimation: true
                });

                if (!marker) {
                  throw new Error('标记创建失败');
                }

                // 在添加到地图前，给标记绑定错误处理
                const originalUpdate = marker.update;
                marker.update = function() {
                  try {
                    // 检查地图实例是否仍然可用
                    if (!this._map || !this._map._container || !this._map._loaded) {
                      console.warn('标记更新时地图不可用，跳过更新');
                      return this;
                    }

                    // 检查关键方法是否存在
                    if (typeof this._map._latLngToNewLayerPoint !== 'function') {
                      console.warn('地图缺少_latLngToNewLayerPoint方法，跳过更新');
                      return this;
                    }

                    return originalUpdate.call(this);
                  } catch (e) {
                    console.warn('标记更新时发生错误:', e.message);
                    return this;
                  }
                };

                // 现在安全地添加到地图
                marker.addTo(window.mapInstance);

                // 验证添加是否成功
                if (!window.mapInstance.hasLayer(marker)) {
                  throw new Error('标记添加验证失败');
                }

                // 保存标记
                if (!this.currentPath.markers) {
                  this.currentPath.markers = [];
                }
                this.currentPath.markers.push(marker);

                console.log(`✅ 成功添加标记编号: ${pointNumber}`);

              } catch (error) {
                console.error('延迟添加标记失败:', error.message);

                if (retryCount < maxRetries) {
                  console.log(`延迟添加失败，重试 (${retryCount + 1}/${maxRetries})`);
                  setTimeout(() => {
                    this.addMarkerSafely(lat, lng, pointNumber, retryCount + 1);
                  }, 500);
                }
              }
            }, 0);

          } catch (error) {
            console.error('标记创建准备失败:', error.message);

            if (retryCount < maxRetries) {
              setTimeout(() => {
                this.addMarkerSafely(lat, lng, pointNumber, retryCount + 1);
              }, 500);
            }
          }
        },
        
        addPath() {
          // [v3.8.8] 如果已经在添加路径模式，再次点击应该取消添加
          if (this.isAddingPath) {
            console.log('检测到正在添加路径模式，取消当前添加操作');
            this.cancelAddingPath();
            return;
          }

          // [v3.8.7] 如果正在编辑路径模式，先退出编辑模式
          if (this.isPathManagementMode) {
            console.log('检测到编辑模式冲突，先退出编辑模式');
            this.exitPathManagement();
          }

          console.log(`开始添加新路径，当前路径数量: ${this.paths.length}`);
          
          this.isAddingPath = true;
          this.currentPath = {
            name: `Path ${this.paths.length + 1}`,
            points: [],
            length: 0,
            sagnacEffect: null,
            sagnacDirection: null,
            sagnacBound: null,
            hasDEM: false,
            heights: null,
            mcMean: null,
            mcStd: null,
            mcMeanPs: null,
            mcStdPs: null,
            mcSamples: 0
          };
          
          console.log(`初始化新路径对象:`, this.currentPath);
          
          // 添加点击事件监听器到地图
          if (window.mapModule && typeof window.mapModule.addClickListener === 'function') {
            window.mapModule.addClickListener(this.handleMapClick);
            // ElementPlus.ElMessage.info('请在地图上点击添加路径点');
          } else {
            console.error('地图模块未初始化或缺少 addClickListener 方法');
            // ElementPlus.ElMessage.error('无法启动路径添加模式');
            this.isAddingPath = false;
          }
        },
        
        async handleMapClick(latlng) {
          if (!this.isAddingPath || !this.currentPath) return;

          // 添加点到当前路径
          const point = [latlng.lng, latlng.lat]; // 注意经度在前，纬度在后
          console.log(`添加点: [${point}], 点类型: ${typeof point}, 是否数组: ${Array.isArray(point)}`);

          // 防止重复点击同一位置
          const tolerance = 0.00001;
          const lastPoint = this.currentPath.points[this.currentPath.points.length - 1];
          if (lastPoint &&
            Math.abs(lastPoint[0] - point[0]) < tolerance &&
            Math.abs(lastPoint[1] - point[1]) < tolerance) {
            console.log('跳过重复点击的位置');
            return;
          }

          this.currentPath.points.push(point);
          console.log(`当前路径有 ${this.currentPath.points.length} 个点`);

          const pointNumber = this.currentPath.points.length; // 使用当前路径的点数量
          // 在地图上显示点，使用当前路径的点数量作为编号，确保地图实例存在
          this.addMarkerSafely(latlng.lat, latlng.lng, pointNumber);

          // 如果有多个点，计算新增线段长度
          if (this.currentPath.points.length > 1) {
            const lastIndex = this.currentPath.points.length - 1;
            const prevPoint = this.currentPath.points[lastIndex - 1];
            const currentPoint = this.currentPath.points[lastIndex];

            console.log(`计算线段: 从 [${prevPoint}] 到 [${currentPoint}]`);

            // 直接使用本地计算（不调用API）
            const length = this.calculateDistanceLocal(
              prevPoint[1], prevPoint[0],  // 纬度,经度
              currentPoint[1], currentPoint[0] // 纬度,经度
            );
            this.currentPath.length += length;
            console.log(`线段长度: ${length.toFixed(3)} km, 当前总长度: ${this.currentPath.length.toFixed(3)} km`);
          }
        },

        // 本地距离计算函数（备用）
        calculateDistanceLocal(lat1, lng1, lat2, lng2) {
          const R = 6371; // 地球半径(公里)
          const dLat = (lat2 - lat1) * Math.PI / 180;
          const dLon = (lng2 - lng1) * Math.PI / 180;
          const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
                   Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                   Math.sin(dLon/2) * Math.sin(dLon/2);
          const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
          return R * c;
        },

        completePath() {
          // 检查是否有至少两个点以形成有效路径
          if (!this.currentPath || this.currentPath.points.length < 2) {
            console.warn(`完成路径失败: 点数不足(${this.currentPath ? this.currentPath.points.length : 0}), 至少需要2个点`);
            return;
          }

          console.log(`准备完成路径 "${this.currentPath.name}"`);
          console.log(`路径点数量: ${this.currentPath.points.length}`);

          // 清除添加路径时的红色标记
          if (this.currentPath.markers && this.currentPath.markers.length > 0) {
            this.currentPath.markers.forEach(marker => {
              if (window.mapInstance) {
                window.mapInstance.removeLayer(marker);
              }
            });
            this.currentPath.markers = [];
            console.log('已清除添加路径时的红色标记');
          }

          // 使用全局显示管理器创建统一显示组件
          window.pathDisplayManager.createDisplay(this.currentPath.name, this.currentPath);

          // 添加当前路径到路径列表
          this.paths.push(this.currentPath);
          window.paths = this.paths;
          console.log(`路径已添加，总数: ${this.paths.length}`);

          // 确保路径长度已经计算（在添加点时已经计算过）
          console.log(`路径"${this.currentPath.name}"长度: ${this.currentPath.length ? this.currentPath.length.toFixed(3) : 'N/A'} km`);

          // 移除地图点击事件监听器
          if (window.mapModule && typeof window.mapModule.removeClickListener === 'function') {
            window.mapModule.removeClickListener(this.handleMapClick);
          }

          // 更新状态
          this.isAddingPath = false;
          const pathIndex = this.paths.length - 1;
          const addedPath = this.currentPath;
          this.currentPath = null;

          // 强制Vue刷新
          this.$forceUpdate();

          // 自动计算萨格纳克效应
          if (addedPath.points.length >= 2) {
            setTimeout(() => {
              this.calculateSagnacDirect(pathIndex);
            }, 100);
          }
        },


        clearPaths() {
          // 取消添加路径状态
          if (this.isAddingPath) {
            this.cancelAddingPath();
          }

          // 清除所有路径显示
          window.pathDisplayManager.clearAll();

          // 清空路径数组
          this.paths = [];
          window.paths = [];
          console.log('已清除所有路径');

          this.$forceUpdate();
        },

        cancelAddingPath() {
          if (this.currentPath && this.currentPath.markers) {
            this.currentPath.markers.forEach(marker => {
              if (window.mapInstance) {
                window.mapInstance.removeLayer(marker);
              }
            });
          }

          if (window.mapModule && typeof window.mapModule.removeClickListener === 'function') {
            window.mapModule.removeClickListener(this.handleMapClick);
          }

          this.isAddingPath = false;
          this.currentPath = null;
        },
        
        deletePath(index) {
          if (index >= 0 && index < this.paths.length) {
            const path = this.paths[index];
            console.log(`删除路径 #${index}: "${path.name || path.properties?.name}"`);

            try {
              // 方法1：尝试使用全局显示管理器移除路径显示
              const pathName = path.name || path.properties?.name;
              if (pathName && window.pathDisplayManager) {
                window.pathDisplayManager.removeDisplay(pathName);
              }

              // 方法2：如果是导入的路径，从pathLeafletObjects中移除
              if (window.pathLeafletObjects && path.id) {
                const leafletObjs = window.pathLeafletObjects.get(path.id);
                if (leafletObjs) {
                  // 安全地移除polyline
                  if (leafletObjs.polyline) {
                    this.safeMapOperation(map => {
                      map.removeLayer(leafletObjs.polyline);
                    });
                  }
                  // 安全地移除markers
                  if (leafletObjs.markers) {
                    this.safeMapOperation(map => {
                      leafletObjs.markers.forEach(marker => {
                        map.removeLayer(marker);
                      });
                    });
                  }
                  window.pathLeafletObjects.delete(path.id);
                  console.log(`✅ 已从地图删除导入路径的Leaflet对象`);
                }
              }

              // [v3.8.36] 方法3：如果路径有关联的Leaflet图层引用，直接删除
              if (path._leafletLayer) {
                this.safeMapOperation(map => {
                  map.removeLayer(path._leafletLayer);
                });
                console.log(`✅ 已删除路径关联的Leaflet图层`);
              }

              // 方法3b：校正路径的图层存在外部Map中
              if (path.id && window._correctedPathLayers && window._correctedPathLayers.has(path.id)) {
                const layer = window._correctedPathLayers.get(path.id);
                this.safeMapOperation(map => {
                  map.removeLayer(layer);
                });
                window._correctedPathLayers.delete(path.id);
                console.log(`✅ 已删除校正路径的Leaflet图层`);
              }

              // [v3.8.36] 方法4：清除所有OCR识别的路径图层（兜底方案）
              if (this.recognizedPathLayers && this.recognizedPathLayers.length > 0) {
                console.log(`[删除路径] 清除 ${this.recognizedPathLayers.length} 个OCR识别图层`);
                this.recognizedPathLayers.forEach(layer => {
                  if (window.mapInstance && layer) {
                    window.mapInstance.removeLayer(layer);
                  }
                });
                this.recognizedPathLayers = [];
              }

              // 清除该路径的编辑markers（如果有）
              if (this.selectedPathIndex === index) {
                this.clearPathEditMarkers();
                this.selectedPathIndex = -1;
                this.isPathManagementMode = false;
              }

              // 从数组中移除路径
              this.paths.splice(index, 1);

              // 同步到window.paths
              window.paths = this.paths;

              console.log(`✅ 路径已删除，剩余路径数量: ${this.paths.length}`);

              // 强制Vue刷新
              this.$forceUpdate();
            } catch (error) {
              console.error('删除路径时出错:', error);
              alert('删除路径失败: ' + error.message);
            }
          }
        },
        
        editPath(index) {
          console.log('选择路径进行编辑:', index);

          // [v3.8.7] 如果正在添加路径模式，先取消添加
          if (this.isAddingPath) {
            console.log('检测到添加模式冲突，先取消添加路径');
            this.cancelAddingPath();
          }

          if (this.isPathManagementMode) {
            this.selectPathForEdit(index);
          } else {
            // 如果不在管理模式，启动管理模式并选择该路径
            this.isPathManagementMode = true;
            this.pathDialogVisible = true;
            this.selectPathForEdit(index);
          }
        },

        selectPathForEdit(index) {
          if (index >= 0 && index < this.paths.length) {
            console.log(`选择路径 #${index} 进行编辑`);

            // 清除之前的编辑状态
            this.clearPathEditMarkers();

            // 设置当前编辑的路径
            this.selectedPathIndex = index;

            // 显示路径编辑标记（固定在地图上）
            this.showPathEditMarkers(index);

            // 自动缩放到路径
            this.viewPathOnMap(index);

            console.log(`路径 "${this.paths[index].name}" 已准备好编辑`);
          }
        },

        exitPathManagement() {
          console.log('退出路径管理模式');

          // 保存当前编辑的路径索引
          const editedPathIndex = this.selectedPathIndex;

          // 清除编辑状态
          this.clearPathEditMarkers();

          // 退出管理模式
          this.isPathManagementMode = false;
          this.selectedPathIndex = -1;

          // 重新计算被编辑路径的萨格纳克效应
          if (editedPathIndex >= 0 && editedPathIndex < this.paths.length) {
            console.log(`重新计算路径#${editedPathIndex}的萨格纳克效应`);
            this.calculateSagnacDirect(editedPathIndex);
          }

          // 关闭路径管理对话框
          this.pathDialogVisible = false;

          console.log('已退出路径管理模式并关闭对话框');
        },

        showPathEditMarkers(index) {
          const path = this.paths[index];
          if (!path || !path.points) return;

          // [v3.8.6] 增加创建ID，让旧的创建任务自动失效
          const currentCreationId = ++this._editMarkersCreationId;

          // 清除之前的编辑标记
          this.clearPathEditMarkers();

          // 确保编辑标记数组存在
          if (!this.pathEditMarkers) {
            this.pathEditMarkers = [];
          }

          // 检查地图实例是否完全准备好
          if (!window.mapInstance ||
              !window.mapInstance._container ||
              !window.mapInstance._loaded ||
              typeof window.mapInstance.latLngToLayerPoint !== 'function') {
            console.warn('地图未完全准备好，延迟创建编辑标记');
            setTimeout(() => this.showPathEditMarkers(index), 300);
            return;
          }

          // 隐藏 PathDisplayManager 的普通标记，避免与编辑标记重叠
          if (window.pathDisplayManager) {
            window.pathDisplayManager.hideMarkers(path.name);
            this._hiddenDisplayPathName = path.name;
          }

          // 为每个点创建编辑标记
          path.points.forEach((point, pointIndex) => {
            // 延迟创建每个标记，避免地图实例问题
            setTimeout(() => {
              // [v3.8.6] 检查是否被新的创建任务取代
              if (this._editMarkersCreationId !== currentCreationId) {
                console.log(`编辑标记创建被取消: 链路点 ${pointIndex + 1}`);
                return;
              }

              try {
                // 再次检查地图状态
                if (!window.mapInstance || !window.mapInstance._container) {
                  console.warn(`跳过创建编辑标记 ${pointIndex + 1}：地图实例不可用`);
                  return;
                }

                // 先测试坐标转换是否正常
                try {
                  const testPoint = window.mapInstance.latLngToLayerPoint([point[1], point[0]]);
                  if (!testPoint || typeof testPoint.x !== 'number') {
                    throw new Error('坐标转换测试失败');
                  }
                } catch (testError) {
                  console.warn(`编辑标记 ${pointIndex + 1} 坐标转换失败:`, testError.message);
                  return;
                }

                // 直接使用Leaflet创建标记 - 加强错误处理
                const marker = L.marker([point[1], point[0]], {
                  icon: L.divIcon({
                    className: 'path-edit-marker leaflet-div-icon',
                    html: `<div style="
                      background: #FF6B6B;
                      color: white;
                      border: 3px solid white;
                      border-radius: 50%;
                      width: 28px;
                      height: 28px;
                      text-align: center;
                      line-height: 22px;
                      font-weight: bold;
                      font-size: 12px;
                      box-shadow: 0 3px 6px rgba(0,0,0,0.3);
                      cursor: pointer;
                      position: relative;
                    ">${pointIndex + 1}</div>`,
                    iconSize: [28, 28],
                    iconAnchor: [14, 14]
                  }),
                  // 启用拖拽和缩放动画
                  draggable: true,
                  zoomAnimation: true,
                  fadeAnimation: true
                });

                // 在添加到地图前，给标记绑定安全的更新方法
                const originalUpdate = marker.update;
                marker.update = function() {
                  try {
                    if (!this._map || !this._map._container || !this._map._loaded) {
                      console.warn('编辑标记更新：地图不可用，跳过更新');
                      return this;
                    }
                    if (typeof this._map._latLngToNewLayerPoint !== 'function') {
                      console.warn('编辑标记更新：缺少关键方法，跳过更新');
                      return this;
                    }
                    return originalUpdate.call(this);
                  } catch (e) {
                    console.warn('编辑标记更新失败，已安全跳过:', e.message);
                    return this;
                  }
                };

                // 添加到地图 - 加强错误处理
                if (window.mapInstance && marker) {
                  try {
                    marker.addTo(window.mapInstance);

                    // 绑定拖拽事件 - 实现点移动
                    marker.on('dragend', async (e) => {
                      const newLatLng = e.target.getLatLng();
                      console.log(`链路点 ${pointIndex + 1} 移动到新位置: [${newLatLng.lat}, ${newLatLng.lng}]`);

                      // 更新路径数据中的点坐标
                      await this.updatePathPoint(index, pointIndex, [newLatLng.lng, newLatLng.lat]);
                    });

                    // 绑定右键点击事件 - 实现点删除
                    marker.on('contextmenu', (e) => {
                      // 阻止浏览器默认右键菜单
                      L.DomEvent.preventDefault(e);
                      L.DomEvent.stopPropagation(e);

                      if (path.points.length > 2) {
                        console.log(`删除链路点 ${pointIndex + 1}`);
                        this.deletePathPoint(index, pointIndex);
                      } else {
                        console.warn('路径至少需要2个点，无法删除');
                      }
                    });

                    // 绑定提示信息
                    marker.bindPopup(`
                      <div style="text-align: center;">
                        <strong>${path.name}</strong><br>
                        链路点 ${pointIndex + 1}<br>
                        <small>拖拽移动 • 右键删除</small>
                      </div>
                    `, {
                      offset: [0, -10]
                    });

                    // 保存标记引用
                    this.pathEditMarkers.push(marker);

                    console.log(`✅ 成功创建编辑标记: 链路点 ${pointIndex + 1}`);
                  } catch (addError) {
                    console.error(`添加编辑标记到地图失败: 链路点 ${pointIndex + 1}`, addError);
                    // 即使添加失败，也不阻止其他标记的创建
                  }
                }
              } catch (error) {
                console.error(`创建编辑标记失败: 链路点 ${pointIndex + 1}`, error);
              }
            }, pointIndex * 50); // 交错创建，减少地图压力
          });

          // 延迟输出总结日志
          setTimeout(() => {
            console.log(`已为路径 "${path.name}" 创建 ${this.pathEditMarkers.length} 个编辑标记`);
          }, (path.points.length * 50) + 100);
        },

        async updatePathPoint(pathIndex, pointIndex, newPosition) {
          if (pathIndex >= 0 && pathIndex < this.paths.length) {
            const path = this.paths[pathIndex];
            if (pointIndex >= 0 && pointIndex < path.points.length) {
              console.log(`更新路径 ${pathIndex} 链路点 ${pointIndex} 位置: [${newPosition}]`);

              // 更新点位置
              path.points[pointIndex] = newPosition;

              // 使用全局显示管理器重新绘制路径（关键修复！）
              await window.pathDisplayManager.updateDisplay(path.name, path);

              // 编辑模式下隐藏重建后的普通标记，避免与编辑标记重叠
              if (this.pathEditMarkers && this.pathEditMarkers.length > 0 && window.pathDisplayManager) {
                window.pathDisplayManager.hideMarkers(path.name);
                this._hiddenDisplayPathName = path.name;
              }

              // 重新计算路径长度
              await this.recalculatePathLength(pathIndex);

              // 强制Vue更新
              this.$forceUpdate();

              console.log(`✅ 路径显示已同步更新`);
            }
          }
        },

        async deletePathPoint(pathIndex, pointIndex) {
          if (pathIndex >= 0 && pathIndex < this.paths.length) {
            const path = this.paths[pathIndex];
            if (pointIndex >= 0 && pointIndex < path.points.length && path.points.length > 2) {
              console.log(`删除路径 ${pathIndex} 链路点 ${pointIndex}`);

              // [v3.8.6] 立即清除编辑标记，防止用户继续交互
              this.clearPathEditMarkers();

              // 删除点
              path.points.splice(pointIndex, 1);

              try {
                // [v3.8.6] 等待显示更新完成
                await window.pathDisplayManager.updateDisplay(path.name, path);

                // [v3.8.6] 等待Leaflet稳定后再创建编辑标记
                await new Promise(resolve => setTimeout(resolve, 100));
                this.showPathEditMarkers(pathIndex);

                // 重新计算路径长度
                await this.recalculatePathLength(pathIndex);

                // 强制Vue更新
                this.$forceUpdate();

                console.log(`✅ 已删除点，路径显示已同步更新`);
              } catch (error) {
                console.error('删除点后更新显示失败:', error);
                // 即使失败也要重新显示编辑标记
                this.showPathEditMarkers(pathIndex);
              }
            }
          }
        },

        async recalculatePathLength(pathIndex) {
          const path = this.paths[pathIndex];
          if (!path || !path.points || path.points.length < 2) return;

          let totalLength = 0;
          for (let i = 0; i < path.points.length - 1; i++) {
            const p1 = path.points[i];
            const p2 = path.points[i + 1];

            try {
              if (typeof calculateDistance === 'function') {
                const segmentLength = await calculateDistance(
                  p1[1], p1[0],  // 纬度,经度
                  p2[1], p2[0]   // 纬度,经度
                );
                const length = typeof segmentLength === 'number' ? segmentLength : 0;
                totalLength += length;
              } else {
                // 使用本地计算
                const length = this.calculateDistanceLocal(p1[1], p1[0], p2[1], p2[0]);
                totalLength += length;
              }
            } catch (error) {
              console.error('路径长度计算失败:', error);
              // 使用本地fallback计算
              const length = this.calculateDistanceLocal(p1[1], p1[0], p2[1], p2[0]);
              totalLength += length;
            }
          }

          path.length = totalLength;
          console.log(`路径 ${pathIndex} 长度: ${totalLength.toFixed(3)} km`);
        },

        exitPathManagement() {
          console.log('退出路径管理模式');

          // 保存当前编辑的路径索引
          const editedPathIndex = this.selectedPathIndex;

          // 清除编辑状态
          this.clearPathEditMarkers();

          // 退出管理模式
          this.isPathManagementMode = false;
          this.selectedPathIndex = -1;

          // 重新计算被编辑路径的萨格纳克效应
          if (editedPathIndex >= 0 && editedPathIndex < this.paths.length) {
            console.log(`重新计算路径#${editedPathIndex}的萨格纳克效应`);
            this.calculateSagnacDirect(editedPathIndex);
          }

          // 关闭路径管理对话框
          this.pathDialogVisible = false;

          console.log('已退出路径管理模式并关闭对话框');
        },

        clearPathEditMarkers() {
          // 只清除编辑标记，不影响其他标记
          if (this.pathEditMarkers && this.pathEditMarkers.length > 0) {
            this.pathEditMarkers.forEach(marker => {
              try {
                if (marker && window.mapInstance) {
                  window.mapInstance.removeLayer(marker);
                }
              } catch (error) {
                console.warn('清除编辑标记时出错:', error);
              }
            });
            console.log(`已清除 ${this.pathEditMarkers.length} 个编辑标记`);
          }
          this.pathEditMarkers = [];

          // 恢复 PathDisplayManager 中被隐藏的普通标记
          if (this._hiddenDisplayPathName && window.pathDisplayManager) {
            window.pathDisplayManager.showMarkers(this._hiddenDisplayPathName);
            this._hiddenDisplayPathName = null;
          }
        },
        
        // 更新路径点并自动重新计算萨格纳克效应
        updatePathPoints(index, newPoints) {
          if (index >= 0 && index < this.paths.length) {
            console.log(`更新路径#${index}的点数据:`, newPoints);
            
            // 创建路径的副本
            const tempPath = {...this.paths[index]};
            
            // 更新点数据
            tempPath.points = newPoints;
            
            // 如果点数量发生变化，重新计算路径长度
            if (tempPath.points.length > 1) {
              let pathLength = 0;
              for (let i = 0; i < tempPath.points.length - 1; i++) {
                const p1 = tempPath.points[i];
                const p2 = tempPath.points[i + 1];
                
                if (typeof calculateDistance === 'function') {
                  const segmentLength = calculateDistance(
                    p1[1], p1[0],  // 纬度,经度
                    p2[1], p2[0]   // 纬度,经度
                  );
                  pathLength += segmentLength;
                }
              }
              tempPath.length = pathLength;
            }
            
            // 使用splice替换路径，确保Vue检测变化
            this.paths.splice(index, 1, tempPath);
            
            // 如果有足够的点，自动重新计算萨格纳克效应
            if (tempPath.points.length >= 3) {
              console.log(`路径点已更新，自动重新计算萨格纳克效应`);
              setTimeout(() => {
                this.calculateSagnacDirect(index);
              }, 100);
            } else {
              // 点数不足，清除萨格纳克计算结果
              tempPath.sagnacEffect = null;
              tempPath.sagnacDirection = null;
              tempPath.sagnacBound = null;
              this.paths.splice(index, 1, tempPath);
            }
          }
        },
        
        toggleCoordMode() {
          this.coordPickMode = !this.coordPickMode;
          window.isCoordPickMode = this.coordPickMode;
          if (!this.coordPickMode) {
            this.pickedCoord = null;
            if (window._coordMarker && window.mapInstance) {
              window.mapInstance.removeLayer(window._coordMarker);
              window._coordMarker = null;
            }
          }
        },

        copyCoord() {
          if (!this.pickedCoord) return;
          const text = `${this.pickedCoord.lat.toFixed(6)}, ${this.pickedCoord.lng.toFixed(6)}`;
          navigator.clipboard.writeText(text);
        },

        clearCoord() {
          this.pickedCoord = null;
          if (window._coordMarker && window.mapInstance) {
            window.mapInstance.removeLayer(window._coordMarker);
            window._coordMarker = null;
          }
        },

        zoomIn() {
          if (window.mapInstance) {
            window.mapInstance.zoomIn();
          }
        },
        
        zoomOut() {
          if (window.mapInstance) {
            window.mapInstance.zoomOut();
          }
        },
        
        locateMe() {
          if (navigator.geolocation) {
            // ElementPlus.ElMessage({
            //   message: '正在获取位置...',
            //   type: 'info',
            //   duration: 2000
            // });
            
            navigator.geolocation.getCurrentPosition(
              (position) => {
                const { latitude, longitude } = position.coords;
                this.latitude = latitude;
                this.longitude = longitude;
                
                if (window.mapInstance) {
                  window.mapInstance.setView([latitude, longitude], this.zoomLevel);
                  
                  // 添加标记
                  L.marker([latitude, longitude])
                    .addTo(window.mapInstance)
                    .bindPopup('您的位置')
                    .openPopup();
                }
                
                // ElementPlus.ElMessage({
                //   message: '已定位到您的位置',
                //   type: 'success',
                //   duration: 2000
                // });
              },
              (error) => {
                console.error('获取位置失败:', error);
                // ElementPlus.ElMessage.error('获取位置失败: ' + error.message);
              }
            );
          } else {
            // ElementPlus.ElMessage.error('您的浏览器不支持地理定位');
          }
        },
        
        // GeoJSON导出功能 - 使用新的GeoJSON处理器
        downloadGeoJSON() {
          if (!this.paths || this.paths.length === 0) {
            alert('没有可导出的路径数据');
            console.warn('没有可导出的路径数据');
            return;
          }

          try {
            // 调试：输出路径数据结构
            console.log('=== 调试路径数据 ===');
            console.log(`路径数量: ${this.paths.length}`);
            this.paths.forEach((path, index) => {
              console.log(`路径 ${index}:`, {
                id: path.id,
                name: path.name,
                pointsCount: path.points?.length || 0,
                firstPoint: path.points?.[0],
                properties: path.properties
              });
            });

            // 同步Vue的paths到window.paths
            window.paths = this.paths;

            // 使用新的GeoJSON处理器导出
            const options = {
              includeNodes: true,
              description: '光纤链路分析系统导出的路径数据'
            };

            console.log(`准备导出 ${this.paths.length} 条路径`);
            window.exportGeoJSON(options);

            console.log('✅ GeoJSON导出完成');
          } catch (error) {
            console.error('导出GeoJSON失败:', error);
            console.error('错误堆栈:', error.stack);
            alert('导出失败: ' + error.message);
          }
        },

        // GeoJSON导入功能 - 使用新的GeoJSON处理器
        importGeoJSON() {
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = '.geojson,.json';

          input.onchange = async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            try {
              const geoJSON = await window.geoJSONHandler.loadGeoJSONFromFile(file);
              const importedPaths = window.geoJSONHandler.importFromGeoJSON(geoJSON);

              console.log('=== GeoJSON导入调试 ===');
              console.log(`导入了 ${importedPaths.length} 条路径`);
              console.log('window.mapInstance:', window.mapInstance);
              console.log('L (Leaflet):', typeof L);

              // 创建一个独立的Map存储Leaflet对象，避免Vue监听导致循环引用
              if (!window.pathLeafletObjects) {
                window.pathLeafletObjects = new Map();
              }

              importedPaths.forEach((path, pathIdx) => {
                console.log(`处理路径 ${pathIdx}:`, path.properties.name);

                // 只把数据添加到Vue，不包含Leaflet对象
                const pathData = {
                  id: path.id,
                  points: path.points,
                  properties: path.properties,
                  created_at: path.created_at,
                  imported: path.imported,
                  sagnac_area: path.sagnac_area
                };
                this.paths.push(pathData);

                // Leaflet对象存储到全局Map中，不被Vue监听
                if (!window.mapInstance) {
                  console.error('ERROR: window.mapInstance 不存在！');
                  return;
                }

                if (!path.points || path.points.length < 2) {
                  console.warn(`路径 ${path.properties.name} 点数不足`);
                  return;
                }

                try {
                  const leafletObjects = {
                    polyline: null,
                    markers: []
                  };

                  // 创建线段（OCR路径用lineCoordinates，手动路径用points）
                  const latlngs = (path.lineCoordinates && path.lineCoordinates.length > 1)
                    ? path.lineCoordinates.map(coord => [coord[1], coord[0]])
                    : path.points.map(p => [p.lat, p.lng]);
                  console.log(`创建线段，点数: ${latlngs.length}`);
                  console.log('第一个点:', latlngs[0]);
                  console.log('最后一个点:', latlngs[latlngs.length - 1]);

                  leafletObjects.polyline = L.polyline(latlngs, {
                    color: path.properties.color || '#ff0000',  // 改为红色以便HSV二值化
                    weight: path.properties.weight || 3,
                    opacity: path.properties.opacity || 0.8
                  }).addTo(window.mapInstance);

                  console.log('线段创建成功:', leafletObjects.polyline);
                  console.log('线段的LatLngs:', leafletObjects.polyline.getLatLngs());

                  // 创建节点标记
                  path.points.forEach((point, index) => {
                    const marker = L.circleMarker([point.lat, point.lng], {
                      radius: 6,
                      fillColor: '#ff7800',
                      color: '#000',
                      weight: 1,
                      opacity: 1,
                      fillOpacity: 0.8
                    }).addTo(window.mapInstance);

                    marker.bindPopup(path.properties.name + '<br>节点 ' + (index + 1));
                    leafletObjects.markers.push(marker);
                  });
                  console.log(`创建了 ${path.points.length} 个标记`);

                  // 存储到全局Map
                  window.pathLeafletObjects.set(path.id, leafletObjects);

                } catch (err) {
                  console.error('创建地图元素失败:', err);
                }
              });

              window.paths = this.paths;
              this.$forceUpdate();

              console.log('=== 导入完成，状态检查 ===');
              console.log('Vue paths数量:', this.paths.length);
              console.log('window.paths数量:', window.paths.length);
              console.log('pathLeafletObjects数量:', window.pathLeafletObjects.size);
              console.log('地图中心:', window.mapInstance.getCenter());
              console.log('地图缩放:', window.mapInstance.getZoom());

              // 检查地图上的图层
              let layerCount = 0;
              window.mapInstance.eachLayer((layer) => {
                layerCount++;
              });
              console.log('地图上的图层总数:', layerCount);

              // 自动缩放到导入的路径
              try {
                const allPolylines = [];
                window.pathLeafletObjects.forEach((obj) => {
                  if (obj.polyline) {
                    allPolylines.push(obj.polyline);
                  }
                });

                if (allPolylines.length > 0) {
                  const group = L.featureGroup(allPolylines);
                  const bounds = group.getBounds();
                  window.mapInstance.fitBounds(bounds, { padding: [50, 50] });
                  console.log('✅ 地图已自动缩放到路径范围');
                  console.log('边界:', bounds);
                }
              } catch (err) {
                console.error('自动缩放失败:', err);
              }

              alert('✅ 成功导入 ' + importedPaths.length + ' 条路径\n' +
                    'Leaflet对象: ' + window.pathLeafletObjects.size + '个\n' +
                    '地图图层: ' + layerCount + '个\n' +
                    '已自动缩放到路径位置');

              // 自动计算Sagnac
              setTimeout(() => {
                importedPaths.forEach((path, i) => {
                  const pathIndex = this.paths.length - importedPaths.length + i;
                  if (this.paths[pathIndex].points.length >= 3) {
                    this.calculateSagnacDirect(pathIndex);
                  }
                });
              }, 300);

            } catch (error) {
              console.error('导入失败:', error);
              alert('导入失败: ' + error.message);
            }
          };

          input.click();
        },
        
        downloadCalculatedPaths() {
          if (!this.paths || this.paths.length === 0) {
            // ElementPlus.ElMessage.warning('没有可下载的路径数据');
            return;
          }
          
          try {
            // 准备CSV数据
            let csvContent = "路径名称,起点经度,起点纬度,终点经度,终点纬度,路径长度(km),萨格纳克效应(s),萨格纳克方向,萨格纳克边界值(s),DEM高程,不确定度(ps)\n";
            
            // 为每条路径添加一行数据
            this.paths.forEach(path => {
              const startPoint = path.points[0];
              const endPoint = path.points[path.points.length - 1];
              
              // 确保点存在
              if (startPoint && endPoint) {
                // 格式化Sagnac效应值
                let sagnacValue = 'N/A';
                if (typeof path.sagnacEffect === 'number') {
                  sagnacValue = path.sagnacEffect.toExponential(6);
                }

                // 格式化Sagnac边界值
                let boundValue = 'N/A';
                if (typeof path.sagnacBound === 'number') {
                  boundValue = path.sagnacBound.toExponential(3);
                }
                
                // 格式化数据
                const row = [
                  path.name || '未命名路径',
                  startPoint[0].toFixed(6),
                  startPoint[1].toFixed(6),
                  endPoint[0].toFixed(6),
                  endPoint[1].toFixed(6),
                  path.length ? path.length.toFixed(3) : 'N/A',
                  sagnacValue,
                  path.sagnacDirection || 'N/A',
                  boundValue,
                  path.hasDEM ? '有' : '无',
                  typeof path.mcStdPs === 'number' ? ('±' + path.mcStdPs.toFixed(5)) : 'N/A'
                ].join(',');
                
                csvContent += row + '\n';
              }
            });
            
            // 创建下载链接
            const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const date = new Date().toISOString().slice(0, 10);
            const link = document.createElement('a');
            link.href = url;
            link.download = `计算路径_${date}.csv`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            
            // ElementPlus.ElMessage.info('路径数据已成功下载');
          } catch (error) {
            console.error('下载路径数据失败:', error);
            // ElementPlus.ElMessage.error('下载路径数据失败');
          }
        },
        
        // 文件处理方法
        handleFileChange(file) {
          console.log('GeoJSON文件已选择:', file);
          this.geoJsonFile = file.raw;
        },
        
        uploadGeoJSON() {
          if (!this.geoJsonFile) {
            // ElementPlus.ElMessage.warning('请先选择GeoJSON文件');
            return;
          }
          console.log('上传GeoJSON文件');
          
          const reader = new FileReader();
          reader.onload = (e) => {
            try {
              const geoJson = JSON.parse(e.target.result);
              console.log('解析GeoJSON:', geoJson);
              
              if (geoJson.type !== 'FeatureCollection' || !Array.isArray(geoJson.features)) {
                throw new Error('无效的GeoJSON格式，需要FeatureCollection类型');
              }
              
              // 处理每个要素
              const importedPaths = [];
              let validPaths = 0;
              
              geoJson.features.forEach((feature, index) => {
                try {
                  if (feature.type !== 'Feature') return;
                  
                  // 支持LineString和Polygon类型
                  let coordinates = [];
                  if (feature.geometry.type === 'LineString') {
                    coordinates = feature.geometry.coordinates;
                  } else if (feature.geometry.type === 'Polygon') {
                    // 取第一个环（外环）
                    coordinates = feature.geometry.coordinates[0];
                  } else {
                    console.warn(`跳过非线型要素: ${feature.geometry.type}`);
                    return;
                  }
                  
                  if (!coordinates || coordinates.length < 2) {
                    console.warn(`跳过无效坐标的要素: ${index}`);
                    return;
                  }
                  
                  // 去除重复坐标点
                  coordinates = this.deduplicatePoints(coordinates);

                  // 创建路径对象
                  const newPath = {
                    name: feature.properties?.name || `Imported Path ${importedPaths.length + 1}`,
                    points: coordinates,
                    length: 0,
                    sagnacEffect: null,
                    sagnacDirection: null,
                    sagnacBound: null,
                    hasDEM: false,
                    heights: null,
                    mcMean: null,
                    mcStd: null,
                    mcMeanPs: null,
                    mcStdPs: null,
                    mcSamples: 0
                  };
                  
                  // 计算路径长度
                  if (newPath.points.length > 1) {
                    let pathLength = 0;
                    for (let i = 0; i < newPath.points.length - 1; i++) {
                      const p1 = newPath.points[i];
                      const p2 = newPath.points[i + 1];
                      
                      if (typeof calculateDistance === 'function') {
                        const segmentLength = calculateDistance(
                          p1[1], p1[0],  // 纬度,经度
                          p2[1], p2[0]   // 纬度,经度
                        );
                        pathLength += segmentLength;
                      }
                    }
                    newPath.length = pathLength;
                  }
                  
                  importedPaths.push(newPath);
                  validPaths++;
                } catch (featureError) {
                  console.error(`处理要素${index}失败:`, featureError);
                }
              });
              
              if (validPaths === 0) {
                // ElementPlus.ElMessage.warning('没有找到有效的路径数据');
                return;
              }
              
              // 添加导入的路径到当前路径列表
              const originalPathsCount = this.paths.length;
              importedPaths.forEach(path => {
                this.paths.push(path);
                // 使用PathDisplayManager创建显示组件
                window.pathDisplayManager.createDisplay(path.name, path);
              });
              
              // 自动为导入的路径计算萨格纳克效应
              setTimeout(() => {
                for (let i = 0; i < importedPaths.length; i++) {
                  const pathIndex = originalPathsCount + i;
                  if (this.paths[pathIndex].points.length >= 2) {
                    console.log(`为导入的路径#${pathIndex}自动计算萨格纳克效应`);
                    this.calculateSagnacDirect(pathIndex);
                  }
                }
              }, 200);
              
              // ElementPlus.ElMessage.success(`成功导入${validPaths}条路径`);
              
              // 如果有路径，自动打开路径管理对话框
              if (validPaths > 0) {
                this.pathDialogVisible = true;
              }
            } catch (error) {
              console.error('解析GeoJSON失败:', error);
              // ElementPlus.ElMessage.error('无效的GeoJSON文件: ' + error.message);
            }
          };
          
          reader.readAsText(this.geoJsonFile);
        },
        
        handleImageChange(file) {
          console.log('图片文件已选择:', file);
          this.imageFile = file.raw;
          this.imageUrl = URL.createObjectURL(file.raw);
        },
        
        showPathManager() {
          console.log('启动路径管理编辑模式');

          if (this.paths.length === 0) {
            console.log('没有可编辑的路径');
            return;
          }

          // [v3.8.7] 如果正在添加路径模式，先取消添加
          if (this.isAddingPath) {
            console.log('检测到添加模式冲突，先取消添加路径');
            this.cancelAddingPath();
          }

          // 进入路径管理模式
          this.isPathManagementMode = true;
          this.pathDialogVisible = true;

          // 默认选择第一条路径进行编辑
          this.selectPathForEdit(0);

          console.log('路径管理编辑模式已启动');
        },
        
        handlePathDialogOpen() {
          console.log('路径管理对话框打开');
          console.log(`当前有${this.paths.length}条路径`);
          
          // 检查路径数据
          this.paths.forEach((path, index) => {
            console.log(`路径 ${index} (${path.name}) 萨格纳克边界值:`, path.sagnacBound);
          });
          
          // 强制更新
          this.$nextTick(() => {
            this.$forceUpdate();
          });
        },
        
        handlePathDialogClose() {
          console.log('路径管理对话框关闭');

          // 如果在编辑模式，退出编辑模式
          if (this.isPathManagementMode) {
            this.exitPathManagement();
          }
        },
        
        editPathName(index) {
          this.editingPathIndex = index;
          this.editingPathName = this.paths[index].name;
        },
        
        savePathName() {
          if (this.editingPathIndex >= 0 && this.editingPathIndex < this.paths.length) {
            this.paths[this.editingPathIndex].name = this.editingPathName;
            this.editingPathIndex = -1;
            this.editingPathName = '';
            // ElementPlus.ElMessage.info('路径名称已更新');
          }
        },
        
        cancelEditPathName() {
          this.editingPathIndex = -1;
          this.editingPathName = '';
        },
        
        viewPathOnMap(index) {
          const path = this.paths[index];
          if (path && path.points.length > 0) {
            // 获取路径的边界框
            let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;

            path.points.forEach(point => {
              // 支持两种格式：对象 {lat, lng} 或数组 [lng, lat]
              const lng = point.lng !== undefined ? point.lng : point[0];
              const lat = point.lat !== undefined ? point.lat : point[1];

              if (lng !== undefined && lat !== undefined && !isNaN(lng) && !isNaN(lat)) {
                minLat = Math.min(minLat, lat);
                maxLat = Math.max(maxLat, lat);
                minLng = Math.min(minLng, lng);
                maxLng = Math.max(maxLng, lng);
              } else {
                console.warn('无效的点坐标:', point);
              }
            });

            // 设置地图视图以包含整个路径
            if (window.mapModule && typeof window.mapModule.getMap === 'function') {
              const map = window.mapModule.getMap();
              if (map && minLat !== 90 && maxLat !== -90) {
                map.fitBounds([
                  [minLat, minLng],
                  [maxLat, maxLng]
                ]);

                // ElementPlus.ElMessage.info(`已定位到路径: ${path.name}`);
              } else {
                console.error('无法定位路径：边界框无效');
              }
            }
          }
        },
        
        recalculateSagnac(index) {
          const path = this.paths[index];
          console.log("用户手动触发重新计算萨格纳克效应，路径索引:", index);
          console.log("路径信息:", path);
          
          if (!path || !path.points || path.points.length < 3) {
            // 删除消息提醒
            // ElementPlus.ElMessage.warning('路径点数不足，无法计算萨格纳克效应（至少需要3个点）');
            return;
          }
          
          // 记录计算前的状态
          console.log("计算前的路径状态:", {
            index: index,
            name: path.name,
            pointsCount: path.points.length,
            sagnacEffect: path.sagnacEffect,
            sagnacDirection: path.sagnacDirection,
            sagnacBound: path.sagnacBound
          });
          
          console.log("准备调用calculateSagnacDirect函数");
          // 直接使用path_sagnac_compute_r_t计算方法
          this.calculateSagnacDirect(index);
          console.log("calculateSagnacDirect函数调用完成");
        },
        
        // 使用直接路径方法计算萨格纳克效应
        async calculateSagnacDirect(index) {
          try {
            console.log(`开始计算路径#${index}的萨格纳克效应`);
            const path = this.paths[index];

            if (!path) {
              console.error(`计算萨格纳克效应失败: 路径索引${index}不存在`);
              return;
            }

            console.log(`路径#${index} "${path.name}" 点数: ${path.points.length}`);

            // 检查是否有足够的点（现在支持两点路径）
            if (path.points.length < 2) {
              console.warn(`计算萨格纳克效应失败: 路径#${index} "${path.name}" 点数不足(${path.points.length})`);
              path.sagnacEffect = null;
              path.sagnacDirection = "N/A";
              path.sagnacBound = null;
              path.sagnacArea = 0;
              path.sagnacAlpha = 0;
              return;
            }

            // 直接传递原始点数组，不进行格式转换
            // 原始点格式为 [lng, lat]，sagnac_compute.js中已经能处理这种格式
            const points = path.points;

            console.log(`原始点数据:`, points.map((p, i) => `点${i+1}: [${p}]`));

            // 更新日志，强调无需闭合路径即可计算
            if (path.points.length === 2) {
              console.log(`检测到两点路径，根据萨格纳克效应的新理解，无需闭合即可计算`);
            }

            // === DEM高程获取 ===
            let heights = null;
            try {
              // 提取坐标 [lng, lat] 用于DEM查询
              const coords = points.map(p => {
                if (Array.isArray(p)) return [p[0], p[1]]; // [lng, lat]
                if (typeof p === 'object') return [p.lng, p.lat];
                return p;
              });
              console.log(`正在查询DEM高程数据 (${coords.length}个点)...`);

              if (window.electron && window.electron.getDemElevations) {
                // Electron模式：走IPC
                const demResult = await window.electron.getDemElevations(coords);
                if (demResult && demResult.status === 'ok' && demResult.elevations) {
                  heights = demResult.elevations;
                  console.log(`DEM高程获取成功(IPC):`, heights.map((h, i) => `点${i+1}: ${h.toFixed(1)}m`).join(', '));
                } else {
                  console.warn(`DEM高程查询失败(IPC): ${demResult ? demResult.message : '无响应'}，使用默认高程0`);
                }
              } else {
                // 浏览器模式：走HTTP接口
                const ocrBase = (window.APP_CONFIG && window.APP_CONFIG.OCR_API_BASE) || '/api/ocr';
                const resp = await fetch(`${ocrBase}/dem-elevations`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ coordinates: coords })
                });
                const demResult = await resp.json();
                if (demResult && demResult.status === 'ok' && demResult.elevations) {
                  heights = demResult.elevations;
                  console.log(`DEM高程获取成功(HTTP):`, heights.map((h, i) => `点${i+1}: ${h.toFixed(1)}m`).join(', '));
                } else {
                  console.warn(`DEM高程查询失败(HTTP): ${demResult ? demResult.message : '无响应'}，使用默认高程0`);
                }
              }
            } catch (demError) {
              console.warn(`DEM查询异常: ${demError.message}，使用默认高程0`);
            }

            // 计算萨格纳克效应（传递DEM高程）
            console.log(`调用path_sagnac_compute_r_t计算萨格纳克效应...`);
            const result = window.path_sagnac_compute_r_t(points, this.r_t, { heights: heights });
            console.log(`萨格纳克计算结果:`, result);

            // 检查结果是否有效
            if (!result) {
              console.error(`计算萨格纳克效应失败: 返回结果为空`);
              path.sagnacEffect = 0;
              path.sagnacDirection = "east";
              path.sagnacBound = 0;
              path.sagnacArea = 0;
              path.sagnacAlpha = 0;
              return;
            }

            // 提取结果
            const { timeDiff, direction, bound, S, alpha } = result;
            console.log(`提取结果: 时间差=${timeDiff}, 方向=${direction}, 边界=${JSON.stringify(bound)}, 面积=${S}, alpha=${alpha}`);

            // 设置路径的萨格纳克效应属性
            const tempPath = { ...path };
            tempPath.sagnacEffect = timeDiff !== null && timeDiff !== undefined ? Number(timeDiff) : 0;
            tempPath.sagnacDirection = direction || "east";
            tempPath.sagnacArea = S !== null && S !== undefined ? Number(S) : 0;
            tempPath.sagnacAlpha = alpha !== null && alpha !== undefined ? alpha : 0;
            tempPath.hasDEM = !!heights;
            tempPath.heights = heights;

            // 增强边界值处理逻辑
            console.log(`处理边界值，原始边界数据:`, bound);
            if (bound !== null && bound !== undefined && (typeof bound === 'number' || typeof bound === 'object')) {
                console.log(`边界值有效，类型:`, typeof bound);
                tempPath.sagnacBound = typeof bound === 'number' ? bound : 0;
            } else {
                console.warn(`边界值无效，设置为0`);
                tempPath.sagnacBound = 0;
            }

            // 确保sagnacBound始终有值
            if (tempPath.sagnacBound === null || tempPath.sagnacBound === undefined) {
              console.warn(`设置默认边界值`);
              tempPath.sagnacBound = 0;
            }

            // 先更新主计算结果（立即显示）
            console.log(`更新路径#${index}的萨格纳克效应:`, {
              effect: tempPath.sagnacEffect,
              direction: tempPath.sagnacDirection,
              bound: tempPath.sagnacBound,
              hasDEM: tempPath.hasDEM
            });

            this.paths.splice(index, 1, tempPath);
            this.$nextTick(() => {
              this.$forceUpdate();
            });

            console.log(`路径#${index}萨格纳克主计算完成，开始Monte Carlo分析...`);

            // === Monte Carlo 不确定度分析（异步，不阻塞主结果显示） ===
            const mcIndex = index;
            const mcHeights = heights;
            const mcR_t = this.r_t;
            setTimeout(() => {
              try {
                if (window.calculateMonteCarloUncertainty) {
                  const mcPoints = points.map(p => {
                    if (Array.isArray(p)) return [p[1], p[0]];
                    if (typeof p === 'object') return [p.lat, p.lng];
                    return p;
                  });
                  const mcResult = window.calculateMonteCarloUncertainty(
                    mcPoints, mcR_t,
                    { nSamples: 5000, gpsErrorM: 5.0, heights: mcHeights }
                  );
                  if (mcResult && this.paths[mcIndex]) {
                    const updatedPath = { ...this.paths[mcIndex] };
                    updatedPath.mcMean = mcResult.mean;
                    updatedPath.mcStd = mcResult.std;
                    updatedPath.mcMeanPs = mcResult.meanPs;
                    updatedPath.mcStdPs = mcResult.stdPs;
                    updatedPath.mcSamples = mcResult.nSamples;
                    this.paths.splice(mcIndex, 1, updatedPath);
                    console.log(`Monte Carlo完成: 均值=${mcResult.meanPs.toFixed(5)}ps, 1σ=${mcResult.stdPs.toFixed(5)}ps`);
                  }
                }
              } catch (mcError) {
                console.warn(`Monte Carlo分析异常: ${mcError.message}`);
              }
            }, 50);

          } catch (error) {
            console.error(`计算萨格纳克效应时出错:`, error);
            // 更新路径状态为错误
            if (this.paths[index]) {
              this.paths[index].sagnacEffect = null;
              this.paths[index].sagnacDirection = "计算错误";
              this.paths[index].sagnacBound = null;
              this.paths[index].sagnacArea = null;
              this.paths[index].sagnacAlpha = null;

              // 强制更新
              this.$forceUpdate();
            }
          }
        },
        
        exportMapImage() {
          const mapContainer = document.getElementById('map-container');
          if (!mapContainer) {
            // 删除消息提醒
            // ElementPlus.ElMessage.error('找不到地图容器');
            return;
          }
          
          // 删除消息提醒
          // ElementPlus.ElMessage.info('正在生成地图图片，请稍候...');
          
          // 使用html2canvas捕获地图区域
          html2canvas(mapContainer, {
            useCORS: true,  // 允许加载跨域图片
            scale: 2,       // 提高输出质量
            logging: false, // 不显示日志
            backgroundColor: null // 透明背景
          }).then(canvas => {
            try {
              // 转换为图片
              const imageData = canvas.toDataURL('image/png');
              
              // 创建下载链接
              const link = document.createElement('a');
              link.href = imageData;
              link.download = `地图_${new Date().toISOString().slice(0, 10)}.png`;
              document.body.appendChild(link);
              link.click();
              document.body.removeChild(link);
              
              // ElementPlus.ElMessage.info('地图图片已导出');
            } catch (error) {
              console.error('导出图片失败:', error);
              // 删除消息提醒
              // ElementPlus.ElMessage.error('导出图片失败');
            }
          }).catch(error => {
            console.error('生成地图图片失败:', error);
            // 删除消息提醒
            // ElementPlus.ElMessage.error('生成地图图片失败');
          });
        },
        
        // 删除所有路径
        clearAllPaths() {
          this.paths = [];
          window.pathDisplayManager.clearAll();
        },

        // 更新所有路径的RT值并重新计算
        updateAllPathsRT() {
          console.log("更新所有路径的RT值为:", this.rt_value);
          
          // 防止无效输入
          const rt = parseFloat(this.rt_value);
          if (isNaN(rt) || rt <= 0) {
            console.error("无效的RT值:", this.rt_value);
            // 删除消息提醒
            // ElementPlus.ElMessage.error('无效的RT值');
            return;
          }
          
          // 更新所有路径的RT值
          this.paths.forEach((path, index) => {
            console.log(`更新路径 #${index} "${path.name}" 的RT值为 ${rt}`);
            path.rt = rt;
            
            // 重新计算萨格纳克效应
            if (path.points && path.points.length >= 2) {
              this.calculateSagnacDirect(index);
            }
          });
          
          // 显示成功消息 - 删除消息提醒
          // ElementPlus.ElMessage.success('所有路径的RT值已更新并重新计算');
        },

        // MongoDB相关方法
        async fetchTileData() {
          // 检查API客户端是否可用
          if (!window.apiClient) {
            console.error('API客户端未初始化');
            ElementPlus.ElMessage.error('API客户端未初始化');
            return;
          }

          try {
            console.log('获取瓦片数据:', this.tileQuery);

            // 使用API客户端获取瓦片数据
            const result = await window.apiClient.get(
              `/api/tile/${this.tileQuery.z}/${this.tileQuery.x}/${this.tileQuery.y}`,
              {
                headers: { 'Accept': 'image/*' }
              }
            );

            if (result.success) {
              // 处理返回的瓦片数据
              const blob = result.data;
              const reader = new FileReader();

              reader.onloadend = () => {
                this.tileData = [{
                  z: this.tileQuery.z,
                  x: this.tileQuery.x,
                  y: this.tileQuery.y,
                  format: 'png', // 默认格式
                  size: blob.size || 0,
                  lastModified: new Date().toISOString(),
                  imageUrl: reader.result
                }];

                // 切换到MongoDB标签页
                this.activeTab = 'mongodb';
                ElementPlus.ElMessage.success('瓦片数据获取成功');
              };

              if (blob instanceof Blob) {
                reader.readAsDataURL(blob);
              } else {
                // 如果返回的不是Blob，可能是Base64或其他格式
                this.tileData = [{
                  z: this.tileQuery.z,
                  x: this.tileQuery.x,
                  y: this.tileQuery.y,
                  format: 'png',
                  size: 0,
                  lastModified: new Date().toISOString(),
                  imageUrl: typeof blob === 'string' ? blob : ''
                }];
                this.activeTab = 'mongodb';
                ElementPlus.ElMessage.success('瓦片数据获取成功');
              }
            } else {
              console.error('获取瓦片数据失败:', result.error);
              ElementPlus.ElMessage.error('获取瓦片数据失败，可能该瓦片不存在');
              this.tileData = [];
            }
          } catch (error) {
            console.error('获取瓦片数据失败:', error);
            ElementPlus.ElMessage.error('获取瓦片数据失败: ' + error.message);
            this.tileData = [];
          }
        },

        async fetchCurrentTiles() {
          // 检查地图实例是否存在
          if (!window.mapInstance) {
            console.error('地图实例不存在');
            ElementPlus.ElMessage.error('地图未初始化');
            return;
          }

          try {
            const center = window.mapInstance.getCenter();
            const zoom = window.mapInstance.getZoom();

            // 更新查询参数
            this.tileQuery.z = Math.floor(zoom);
            const tileCoords = this.latLngToTileXY(center.lat, center.lng, this.tileQuery.z);
            this.tileQuery.x = tileCoords.x;
            this.tileQuery.y = tileCoords.y;

            console.log('获取当前瓦片数据:', this.tileQuery);

            // 执行查询
            await this.fetchTileData();
          } catch (error) {
            console.error('获取当前瓦片数据失败:', error);
            ElementPlus.ElMessage.error('获取当前瓦片数据失败: ' + error.message);
          }
        },

        // 经纬度转瓦片坐标函数（使用统一API）
        async latLngToTileXY(lat, lng, zoom) {
          try {
            // 优先使用API服务
            if (window.coordinateService) {
              const result = await window.coordinateService.latLngToTile(lat, lng, zoom);
              if (result.success) {
                return result.data;
              }
            }

            // 回退到本地计算
            const n = Math.pow(2, zoom);
            const tileX = Math.floor((lng + 180) / 360 * n);
            const latRad = lat * Math.PI / 180;
            const tileY = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);

            return { x: tileX, y: tileY, z: zoom };
          } catch (error) {
            console.warn('API坐标转换失败，使用本地计算:', error);

            // 本地备用计算
            const n = Math.pow(2, zoom);
            const tileX = Math.floor((lng + 180) / 360 * n);
            const latRad = lat * Math.PI / 180;
            const tileY = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);

            return { x: tileX, y: tileY };
          }
        },

        switchMapSource() {
          // 切换地图数据源的逻辑
          console.log('切换地图数据源:', this.useMongoDBSource);

          // 高德在线瓦片与本地MBTiles均使用标准XYZ坐标，可直接切换。
          // 触发地图数据源切换事件
          window.dispatchEvent(new CustomEvent('mapSourceChanged', {
            detail: { useMongoDBSource: this.useMongoDBSource }
          }));
        },

        handleImageChange(file) {
          console.log('图片文件已选择:', file);
          this.imageFile = file.raw;
          this.imageUrl = URL.createObjectURL(file.raw);

          // 重置OCR状态
          this.resetOCRState();
        },

        // OCR相关方法
        initOCRConnection() {
          console.log('初始化OCR HTTP连接...');
          // 自动检查OCR服务状态
          this.checkOCRHealth();
        },

        // 检查OCR服务健康状态
        async checkOCRHealth() {
          try {
            console.log('检查OCR服务状态...');

            // 先尝试访问健康检查端点
            const response = await fetch('/api/ocr/health');

            if (response.ok) {
              this.ocrConnected = true;
              this.ocrError = null;
              console.log('OCR HTTP服务连接成功');
              return true;
            } else {
              throw new Error(`HTTP ${response.status}`);
            }
          } catch (error) {
            console.warn('OCR健康检查失败，将在使用时重试:', error.message);
            this.ocrConnected = false;
            this.ocrError = `健康检查失败: ${error.message}`;
            return false;
          }
        },

        // 处理图片上传并发送到OCR服务 - 使用HTTP API
        async processImageWithOCR() {
          if (!this.imageFile) {
            ElementPlus.ElMessage.warning('请先选择图片文件');
            return;
          }

          if (this.ocrProcessing) {
            ElementPlus.ElMessage.warning('正在处理中，请稍候...');
            return;
          }

          try {
            console.log('开始处理图片文件:', this.imageFile.name);
            this.ocrProcessing = true;
            this.ocrError = null;
            this.ocrResults = null;

            // 创建FormData对象
            const formData = new FormData();
            formData.append('image', this.imageFile);
            const locationPayload = this.buildOCRLocationPayload();
            Object.entries(locationPayload).forEach(([key, value]) => {
              formData.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
            });

            console.log('发送图片到双引擎OCR聚合服务...');

            // 发送HTTP请求到双引擎OCR聚合服务 (端口5002)
            const response = await fetch('/api/ocr/dual', {
              method: 'POST',
              body: formData
            });

            if (!response.ok) {
              throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const result = await response.json();
            console.log('OCR处理结果:', result);
            console.log('[DEBUG] recognized_texts:', result.recognized_texts);
            console.log('[DEBUG] places:', result.places);
            console.log('[DEBUG] places length:', result.places ? result.places.length : 0);

            if (result.error) {
              // 提供友好的错误提示
              let friendlyError = result.error;

              if (result.error.includes('未识别到文字') || result.error.includes('no text')) {
                friendlyError = '图片中未识别到文字。请确保:\n' +
                               '1. 图片包含清晰可见的文字\n' +
                               '2. 文字大小足够大(建议至少20像素高度)\n' +
                               '3. 图片不模糊、对比度适中\n' +
                               '4. 尝试使用更高分辨率的图片';
              } else if (result.error.includes('超时') || result.error.includes('timeout')) {
                friendlyError = 'OCR处理超时,可能是图片过大或服务繁忙。建议:\n' +
                               '1. 尝试裁剪图片或降低分辨率\n' +
                               '2. 稍后重试';
              } else if (result.error.includes('格式') || result.error.includes('format')) {
                friendlyError = '图片格式不支持。请使用 JPG、PNG、BMP 等常见格式';
              }

              throw new Error(friendlyError);
            }

            // 处理成功结果 - 显示识别到的地名
            const recognizedTexts = result.recognized_texts || [];
            const placesDetail = result.places || [];
            console.log('[DEBUG] placesDetail after assignment:', placesDetail);
            const textDisplay = recognizedTexts.length > 0
              ? recognizedTexts.join(', ')
              : '未识别到地名';

            this.ocrResults = {
              text: textDisplay,  // 保留文本框显示（逗号分隔格式）
              extracted_places: placesDetail.length > 0 ? placesDetail : recognizedTexts.map(name => ({
                name: name,
                lat: result.map_lat,
                lng: result.map_lng
              })),  // 表格数据
              map_lat: result.map_lat || null,
              map_lng: result.map_lng || null,
              map_image: result.map_image || null,
              location_name: placesDetail.length > 0 ? placesDetail[0].name : (recognizedTexts.length > 0 ? recognizedTexts[0] : null),
              coordinates: {
                lat: result.map_lat || 39.9085,
                lng: result.map_lng || 116.3975
              },
              confidence: 0.95,
              processing_time: 1500,
              matched_count: result.matched_count || 0
            };

            this.ocrError = null;
            ElementPlus.ElMessage.success('图片OCR处理完成');

            // 自动定位到识别的坐标
            if (this.ocrResults.coordinates) {
              const coords = this.ocrResults.coordinates;
              this.centerMapToCoordinates(coords.lat, coords.lng);
              console.log(`自动定位到坐标: ${coords.lat}, ${coords.lng}`);
            }

            ElementPlus.ElMessage.info(`识别到坐标: ${result.map_lat}, ${result.map_lng}`);

          } catch (error) {
            console.error('处理图片失败:', error);
            this.ocrError = `处理失败: ${error.message}`;
            this.ocrResults = null;
            ElementPlus.ElMessage.error(`图片处理失败: ${error.message}`);
          } finally {
            this.ocrProcessing = false;
          }
        },

        // 文件转base64
        fileToBase64(file) {
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = error => reject(error);
            reader.readAsDataURL(file);
          });
        },

        // 地图定位到指定坐标
        centerMapToCoordinates(lat, lng, zoom = 15) {
          if (!window.mapInstance) {
            console.error('地图实例不存在');
            return;
          }

          try {
            // 检查坐标有效性
            if (typeof lat !== 'number' || typeof lng !== 'number' ||
                lat < -90 || lat > 90 || lng < -180 || lng > 180) {
              console.error('坐标值无效:', lat, lng);
              ElementPlus.ElMessage.error('坐标值无效');
              return;
            }

            // 定位到指定坐标
            window.mapInstance.setView([lat, lng], zoom);

            // ⭐ 等待地图移动完成后再添加标记，避免_latLngToNewLayerPoint错误
            window.mapInstance.once('moveend', () => {
              try {
                // 再次检查mapInstance是否存在
                if (!window.mapInstance || !window.mapInstance._loaded) {
                  console.warn('地图移动完成但实例不可用，跳过添加标记');
                  return;
                }

                // 添加定位标记
                const locationMarker = L.marker([lat, lng], {
                  icon: L.divIcon({
                    className: 'ocr-location-marker',
                    html: '<div style="background-color: #ff4444; border-radius: 50%; width: 16px; height: 16px; border: 2px solid white; box-shadow: 0 0 4px rgba(0,0,0,0.5);"></div>',
                    iconSize: [16, 16],
                    iconAnchor: [8, 8]
                  })
                }).addTo(window.mapInstance);

                console.log('✅ 定位标记已添加');

                // 5秒后移除标记
                setTimeout(() => {
                  if (window.mapInstance && locationMarker) {
                    try {
                      window.mapInstance.removeLayer(locationMarker);
                      console.log('定位标记已移除');
                    } catch (e) {
                      console.warn('移除定位标记失败:', e.message);
                    }
                  }
                }, 5000);
              } catch (markerError) {
                console.error('添加定位标记失败:', markerError);
                // 不抛出错误，继续执行
              }
            });

            console.log(`地图已定位到: ${lat}, ${lng}`);
          } catch (error) {
            console.error('地图定位失败:', error);
            ElementPlus.ElMessage.error('地图定位失败');
          }
        },

        // 获取地图区域截图信息
        async getMapRegionScreenshot(bounds, zoom, width, height) {
          try {
            // 使用新的地图API服务
            const response = await fetch('/api/map/region-screenshot', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                bounds: bounds,
                zoom: zoom || window.mapInstance?.getZoom() || 15,
                width: width,
                height: height
              })
            });

            if (!response.ok) {
              throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const result = await response.json();

            if (result.success) {
              console.log('地图区域截图信息:', result.screenshot_info);
              return result.screenshot_info;
            } else {
              throw new Error(result.error || '获取截图信息失败');
            }
          } catch (error) {
            console.error('获取地图区域截图信息失败:', error);
            ElementPlus.ElMessage.error(`获取截图信息失败: ${error.message}`);
            return null;
          }
        },

        // 捕获当前地图视图为图片
        async captureCurrentMapView() {
          if (!window.mapInstance) {
            ElementPlus.ElMessage.error('地图未初始化');
            return null;
          }

          try {
            // 获取当前地图边界
            const bounds = window.mapInstance.getBounds();
            const currentBounds = {
              north: bounds.getNorth(),
              south: bounds.getSouth(),
              east: bounds.getEast(),
              west: bounds.getWest()
            };

            // 获取地图容器尺寸
            const mapContainer = window.mapInstance.getContainer();
            const width = mapContainer.offsetWidth;
            const height = mapContainer.offsetHeight;

            // 获取截图信息
            const screenshotInfo = await this.getMapRegionScreenshot(
              currentBounds,
              window.mapInstance.getZoom(),
              width,
              height
            );

            if (screenshotInfo) {
              // 使用html2canvas或类似库捕获地图视图
              // 这里返回截图参数，实际截图需要前端库支持
              const screenshotData = {
                bounds: currentBounds,
                size: { width, height },
                zoom: window.mapInstance.getZoom(),
                timestamp: new Date().toISOString(),
                info: screenshotInfo
              };

              console.log('地图截图数据准备完成:', screenshotData);
              ElementPlus.ElMessage.success('地图截图数据已准备');
              return screenshotData;
            }
          } catch (error) {
            console.error('捕获地图视图失败:', error);
            ElementPlus.ElMessage.error(`捕获地图视图失败: ${error.message}`);
            return null;
          }
        },

        // 像素坐标转地理坐标（使用与参考代码一致的算法）
        async convertPixelToCoordinate(x, y, mapBounds, zoom, startTileX = 0, startTileY = 0) {
          try {
            // 优先使用本地瓦片算法（与参考代码一致）
            console.log('使用瓦片像素转换算法（与参考代码一致）');
            const result = this.convertPixelToCoordinateLocal(x, y, zoom, startTileX, startTileY);

            if (result) {
              return result;
            }

            // 如果本地转换失败，尝试使用后端API
            const response = await fetch('/api/map/pixel-to-coordinate', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                x: x,
                y: y,
                zoom: zoom || window.mapInstance?.getZoom() || 15,
                mapBounds: mapBounds
              })
            });

            if (!response.ok) {
              throw new Error(`HTTP ${response.status}`);
            }

            const apiResult = await response.json();

            if (apiResult.success) {
              return apiResult.coordinates;
            } else {
              throw new Error(apiResult.error || '转换失败');
            }
          } catch (error) {
            console.warn('像素坐标转换失败:', error);
            return null;
          }
        },

        // 本地像素坐标转换（使用与参考代码完全一致的瓦片算法）
        convertPixelToCoordinateLocal(x, y, zoom, startTileX = 0, startTileY = 0) {
          if (typeof x !== 'number' || typeof y !== 'number') {
            console.error('像素坐标转换参数无效');
            return null;
          }

          try {
            const currentZoom = zoom || window.mapInstance?.getZoom() || 15;

            // ============================================
            // 步骤1: 像素 → 瓦片坐标 + 瓦片内像素
            // （与参考代码 pixel_to_tile_position 一致）
            // ============================================
            const tileX = Math.floor(x / 256) + startTileX;
            const tileY = Math.floor(y / 256) + startTileY;
            const pixelInTileX = x % 256;
            const pixelInTileY = y % 256;

            console.log(`像素(${x}, ${y}) → 瓦片(${tileX}, ${tileY}) + 瓦片内像素(${pixelInTileX}, ${pixelInTileY})`);

            // ============================================
            // 步骤2: 瓦片坐标 → 经纬度
            // （使用Leaflet的算法，与参考代码 tilePixelToLatLng 一致）
            // ============================================
            if (typeof L === 'undefined' || !L.CRS || !L.CRS.EPSG3857) {
              console.error('Leaflet未加载或EPSG3857不可用');
              return null;
            }

            // 计算全局像素坐标
            const globalPixelX = tileX * 256 + pixelInTileX;
            const globalPixelY = tileY * 256 + pixelInTileY;

            // 使用Leaflet的EPSG3857坐标系统
            const point = L.point(globalPixelX, globalPixelY);
            const scale = Math.pow(2, currentZoom);
            const normalizedPoint = point.divideBy(scale);
            const latLng = L.CRS.EPSG3857.pointToLatLng(
              normalizedPoint.multiplyBy(scale),
              currentZoom
            );

            // ============================================
            // 步骤3: 应用偏移修正（与参考代码一致）
            // ============================================
            const lat = latLng.lat - 0.15;
            const lng = latLng.lng - 0.23;

            console.log(`瓦片转换成功: 坐标(${lat.toFixed(6)}, ${lng.toFixed(6)})`);

            // 验证坐标有效性
            if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
              return {
                lat,
                lng,
                method: 'tile_pixel_reference',
                tileCoords: { tileX, tileY, pixelInTileX, pixelInTileY }
              };
            } else {
              console.error('转换后的坐标超出有效范围:', lat, lng);
              return null;
            }
          } catch (error) {
            console.error('本地像素坐标转换失败:', error);
            return null;
          }
        },

        // 自动路径标定集成 (Function 9 - Automation Integration)
        async autoGeneratePathFromPixels(pixelCoordinates, options = {}) {
          try {
            if (!pixelCoordinates || !Array.isArray(pixelCoordinates) || pixelCoordinates.length < 2) {
              throw new Error('需要至少2个像素坐标点');
            }

            console.log('🔄 开始自动路径生成:', pixelCoordinates);

            // 获取当前地图边界信息
            const mapBounds = window.mapInstance ? {
              north: window.mapInstance.getBounds().getNorth(),
              south: window.mapInstance.getBounds().getSouth(),
              east: window.mapInstance.getBounds().getEast(),
              west: window.mapInstance.getBounds().getWest(),
              width: window.mapInstance.getContainer().offsetWidth,
              height: window.mapInstance.getContainer().offsetHeight
            } : null;

            if (!mapBounds) {
              throw new Error('无法获取地图边界信息');
            }

            // 转换像素坐标为地理坐标
            const geoCoordinates = [];
            for (let i = 0; i < pixelCoordinates.length; i++) {
              const pixel = pixelCoordinates[i];

              try {
                const geoCoord = await this.convertPixelToCoordinate(
                  pixel.x,
                  pixel.y,
                  mapBounds,
                  window.mapInstance.getZoom()
                );

                if (geoCoord && geoCoord.lat && geoCoord.lng) {
                  geoCoordinates.push([geoCoord.lng, geoCoord.lat]);
                  console.log(`像素 (${pixel.x}, ${pixel.y}) → 坐标 (${geoCoord.lat}, ${geoCoord.lng})`);
                } else {
                  console.warn(`像素坐标转换失败: (${pixel.x}, ${pixel.y})`);
                }
              } catch (conversionError) {
                console.warn(`坐标转换错误:`, conversionError, pixel);
              }
            }

            // 去除重复的地理坐标点
            const uniqueGeoCoordinates = this.deduplicatePoints(geoCoordinates);

            if (uniqueGeoCoordinates.length < 2) {
              throw new Error('转换成功的坐标点不足，无法生成路径');
            }

            // 创建新路径
            const newPath = {
              id: Date.now(),
              name: options.pathName || `自动路径_${new Date().toLocaleTimeString()}`,
              points: uniqueGeoCoordinates,
              style: {
                color: options.pathColor || '#ff6b6b',
                weight: options.pathWeight || 3,
                opacity: options.pathOpacity || 0.8
              },
              metadata: {
                source: 'auto_generation',
                originalPixels: pixelCoordinates,
                generatedAt: new Date().toISOString(),
                mapBounds: mapBounds
              }
            };

            // 添加到路径列表
            this.paths.push(newPath);

            // 在地图上显示路径
            if (window.pathDisplayManager) {
              window.pathDisplayManager.updateAllPaths(this.paths);
            }

            // 计算萨格纳克效应
            if (options.calculateSagnac !== false) {
              setTimeout(() => {
                this.calculateSagnacDirect(this.paths.length - 1);
              }, 100);
            }

            // 自动定位到路径
            if (options.autoFocus !== false && geoCoordinates.length > 0) {
              const centerLat = geoCoordinates.reduce((sum, coord) => sum + coord[1], 0) / geoCoordinates.length;
              const centerLng = geoCoordinates.reduce((sum, coord) => sum + coord[0], 0) / geoCoordinates.length;
              this.centerMapToCoordinates(centerLat, centerLng, 14);
            }

            ElementPlus.ElMessage.success(`成功生成路径，包含${geoCoordinates.length}个节点`);
            console.log('✅ 自动路径生成完成:', newPath);

            return newPath;

          } catch (error) {
            console.error('❌ 自动路径生成失败:', error);
            ElementPlus.ElMessage.error(`自动路径生成失败: ${error.message}`);
            return null;
          }
        },

        // 批量处理像素坐标数据
        async processBatchPixelData(batchData, options = {}) {
          try {
            console.log('🔄 开始批量处理像素数据:', batchData);

            const results = [];
            const maxConcurrency = options.maxConcurrency || 3;

            // 分批处理避免过载
            for (let i = 0; i < batchData.length; i += maxConcurrency) {
              const batch = batchData.slice(i, i + maxConcurrency);

              const batchPromises = batch.map(async (data, index) => {
                try {
                  if (data.pixelCoordinates && Array.isArray(data.pixelCoordinates)) {
                    const path = await this.autoGeneratePathFromPixels(data.pixelCoordinates, {
                      pathName: data.name || `批量路径_${i + index + 1}`,
                      pathColor: data.color || this.getRandomPathColor(),
                      calculateSagnac: options.calculateSagnac !== false,
                      autoFocus: false // 批量处理时不自动聚焦
                    });

                    return { success: true, data: path, originalData: data };
                  } else {
                    throw new Error('无效的像素坐标数据');
                  }
                } catch (error) {
                  console.warn('批量处理项失败:', error, data);
                  return { success: false, error: error.message, originalData: data };
                }
              });

              const batchResults = await Promise.all(batchPromises);
              results.push(...batchResults);

              // 给UI一些时间更新
              if (i + maxConcurrency < batchData.length) {
                await new Promise(resolve => setTimeout(resolve, 100));
              }
            }

            const successCount = results.filter(r => r.success).length;
            const failureCount = results.filter(r => !r.success).length;

            ElementPlus.ElMessage.success(`批量处理完成: ${successCount}成功, ${failureCount}失败`);
            console.log('✅ 批量处理完成:', { successCount, failureCount, results });

            return results;

          } catch (error) {
            console.error('❌ 批量处理失败:', error);
            ElementPlus.ElMessage.error(`批量处理失败: ${error.message}`);
            return [];
          }
        },

        // 去除重复坐标点的工具函数
        deduplicatePoints(points, tolerance = 0.00001) {
          const unique = [];
          for (const point of points) {
            const isDuplicate = unique.some(existing =>
              Math.abs(existing[0] - point[0]) < tolerance &&
              Math.abs(existing[1] - point[1]) < tolerance
            );
            if (!isDuplicate) {
              unique.push(point);
            }
          }
          if (unique.length < points.length) {
            console.log(`去除重复点: ${points.length} → ${unique.length}`);
          }
          return unique;
        },

        // 智能路径优化
        optimizePath(pathIndex, options = {}) {
          try {
            if (pathIndex < 0 || pathIndex >= this.paths.length) {
              throw new Error('路径索引无效');
            }

            const path = this.paths[pathIndex];
            if (!path.points || path.points.length < 2) {
              throw new Error('路径点不足，无法优化');
            }

            console.log('🔧 开始路径优化:', path.name);

            let optimizedPoints = [...path.points];

            // 移除重复点
            if (options.removeDuplicates !== false) {
              optimizedPoints = this.deduplicatePoints(optimizedPoints, options.duplicateTolerance || 0.00001);
            }

            // 简化路径（道格拉斯-普克算法的简化版本）
            if (options.simplify !== false && optimizedPoints.length > 3) {
              const simplifyTolerance = options.simplifyTolerance || 0.0001; // 约10米的容差
              const simplified = this.simplifyPath(optimizedPoints, simplifyTolerance);

              if (simplified.length >= 2) {
                optimizedPoints = simplified;
                console.log(`路径简化: ${path.points.length} → ${optimizedPoints.length}`);
              }
            }

            // 更新路径
            path.points = optimizedPoints;
            path.metadata = path.metadata || {};
            path.metadata.optimized = true;
            path.metadata.optimizedAt = new Date().toISOString();
            path.metadata.originalPointCount = this.paths[pathIndex].points?.length || 0;

            // 更新显示
            if (window.pathDisplayManager) {
              window.pathDisplayManager.updateAllPaths(this.paths);
            }

            // 重新计算萨格纳克效应
            setTimeout(() => {
              this.calculateSagnacDirect(pathIndex);
            }, 100);

            ElementPlus.ElMessage.success(`路径优化完成: ${path.metadata.originalPointCount} → ${optimizedPoints.length}点`);
            console.log('✅ 路径优化完成:', path);

            return path;

          } catch (error) {
            console.error('❌ 路径优化失败:', error);
            ElementPlus.ElMessage.error(`路径优化失败: ${error.message}`);
            return null;
          }
        },

        // 简化路径算法（道格拉斯-普克算法简化版）
        simplifyPath(points, tolerance) {
          if (points.length <= 2) return points;

          const simplified = [points[0]];
          let prev = 0;

          for (let i = 1; i < points.length - 1; i++) {
            const distance = this.perpendicularDistance(points[i], points[prev], points[points.length - 1]);

            if (distance > tolerance) {
              simplified.push(points[i]);
              prev = i;
            }
          }

          simplified.push(points[points.length - 1]);
          return simplified;
        },

        // 计算点到线段的垂直距离
        perpendicularDistance(point, lineStart, lineEnd) {
          const [x0, y0] = point;
          const [x1, y1] = lineStart;
          const [x2, y2] = lineEnd;

          const A = x0 - x1;
          const B = y0 - y1;
          const C = x2 - x1;
          const D = y2 - y1;

          const dot = A * C + B * D;
          const lenSq = C * C + D * D;

          if (lenSq === 0) return Math.sqrt(A * A + B * B);

          const param = Math.max(0, Math.min(1, dot / lenSq));
          const xx = x1 + param * C;
          const yy = y1 + param * D;

          const dx = x0 - xx;
          const dy = y0 - yy;

          return Math.sqrt(dx * dx + dy * dy);
        },

        // 获取随机路径颜色
        getRandomPathColor() {
          const colors = ['#ff6b6b', '#4ecdc4', '#45b7d1', '#96ceb4', '#ffc048', '#ff7675', '#6c5ce7', '#fd79a8'];
          return colors[Math.floor(Math.random() * colors.length)];
        },

        // LineString标定功能 - 根据后端提供的像素坐标列表生成地图路径
        async createLineStringFromPixelData(pixelData, options = {}) {
          try {
            console.log('🔄 开始LineString标定:', pixelData);

            if (!pixelData || !Array.isArray(pixelData) || pixelData.length < 2) {
              throw new Error('需要至少2个像素坐标点用于LineString标定');
            }

            // 验证输入数据格式
            const validPixelData = pixelData.filter(point => {
              return point && typeof point.x === 'number' && typeof point.y === 'number';
            });

            if (validPixelData.length < 2) {
              throw new Error('有效的像素坐标点不足2个');
            }

            // 获取当前地图边界信息
            const mapBounds = window.mapInstance ? {
              north: window.mapInstance.getBounds().getNorth(),
              south: window.mapInstance.getBounds().getSouth(),
              east: window.mapInstance.getBounds().getEast(),
              west: window.mapInstance.getBounds().getWest(),
              width: window.mapInstance.getContainer().offsetWidth,
              height: window.mapInstance.getContainer().offsetHeight
            } : null;

            if (!mapBounds) {
              throw new Error('无法获取地图边界信息');
            }

            ElementPlus.ElMessage.info(`开始转换${validPixelData.length}个像素坐标点...`);

            // 转换像素坐标为地理坐标
            const geoCoordinates = [];
            for (let i = 0; i < validPixelData.length; i++) {
              const pixel = validPixelData[i];

              try {
                const geoCoord = await this.convertPixelToCoordinate(
                  pixel.x,
                  pixel.y,
                  mapBounds,
                  window.mapInstance.getZoom()
                );

                if (geoCoord && geoCoord.lat && geoCoord.lng) {
                  // 格式：[经度, 纬度] - GeoJSON标准格式
                  geoCoordinates.push([geoCoord.lng, geoCoord.lat]);
                  console.log(`✅ 像素 (${pixel.x}, ${pixel.y}) → 坐标 (${geoCoord.lat}, ${geoCoord.lng})`);
                } else {
                  console.warn(`❌ 像素坐标转换失败: (${pixel.x}, ${pixel.y})`);
                }
              } catch (conversionError) {
                console.warn(`❌ 坐标转换错误:`, conversionError, pixel);
              }
            }

            // 去除重复的地理坐标点
            const uniqueCoordinates = this.deduplicatePoints(geoCoordinates);

            if (uniqueCoordinates.length < 2) {
              throw new Error('转换成功的坐标点不足，无法生成LineString');
            }

            // 创建LineString路径
            const lineStringPath = {
              id: `linestring_${Date.now()}`,
              name: options.pathName || `LineString_${new Date().toLocaleTimeString()}`,
              points: uniqueCoordinates,
              type: 'LineString',
              style: {
                color: options.pathColor || '#e74c3c',
                weight: options.pathWeight || 4,
                opacity: options.pathOpacity || 0.9,
                dashArray: options.dashArray || null
              },
              metadata: {
                source: 'linestring_mapping',
                originalPixels: validPixelData,
                generatedAt: new Date().toISOString(),
                mapBounds: mapBounds,
                totalPoints: geoCoordinates.length,
                backend_source: options.backendSource || 'unknown'
              }
            };

            // 计算路径长度
            if (geoCoordinates.length > 1) {
              let totalLength = 0;
              for (let i = 0; i < geoCoordinates.length - 1; i++) {
                const p1 = geoCoordinates[i];
                const p2 = geoCoordinates[i + 1];

                try {
                  if (typeof calculateDistance === 'function') {
                    const segmentLength = await calculateDistance(p1[1], p1[0], p2[1], p2[0]);
                    totalLength += typeof segmentLength === 'number' ? segmentLength : 0;
                  } else {
                    const segmentLength = this.calculateDistanceLocal(p1[1], p1[0], p2[1], p2[0]);
                    totalLength += segmentLength;
                  }
                } catch (error) {
                  const segmentLength = this.calculateDistanceLocal(p1[1], p1[0], p2[1], p2[0]);
                  totalLength += segmentLength;
                }
              }
              lineStringPath.length = totalLength;
            }

            // 添加到路径列表
            this.paths.push(lineStringPath);

            // 在地图上显示路径
            if (window.pathDisplayManager) {
              window.pathDisplayManager.createDisplay(lineStringPath.name, lineStringPath);
            }

            // 计算萨格纳克效应
            if (options.calculateSagnac !== false && geoCoordinates.length >= 2) {
              setTimeout(() => {
                this.calculateSagnacDirect(this.paths.length - 1);
              }, 100);
            }

            // 自动定位到路径中心
            if (options.autoFocus !== false && geoCoordinates.length > 0) {
              const centerLat = geoCoordinates.reduce((sum, coord) => sum + coord[1], 0) / geoCoordinates.length;
              const centerLng = geoCoordinates.reduce((sum, coord) => sum + coord[0], 0) / geoCoordinates.length;
              this.centerMapToCoordinates(centerLat, centerLng, 14);
            }

            ElementPlus.ElMessage.success(`✅ LineString标定完成，生成路径包含${geoCoordinates.length}个节点`);
            console.log('✅ LineString标定完成:', lineStringPath);

            // 返回生成的路径
            return lineStringPath;

          } catch (error) {
            console.error('❌ LineString标定失败:', error);
            ElementPlus.ElMessage.error(`LineString标定失败: ${error.message}`);
            return null;
          }
        },

        // 批量LineString标定 - 处理多个LineString数据
        async batchCreateLineStrings(lineStringDataArray, options = {}) {
          try {
            console.log('🔄 开始批量LineString标定:', lineStringDataArray);

            if (!lineStringDataArray || !Array.isArray(lineStringDataArray) || lineStringDataArray.length === 0) {
              throw new Error('没有有效的LineString数据');
            }

            const results = [];
            const maxConcurrency = options.maxConcurrency || 2; // 降低并发数避免API过载

            // 分批处理
            for (let i = 0; i < lineStringDataArray.length; i += maxConcurrency) {
              const batch = lineStringDataArray.slice(i, i + maxConcurrency);

              const batchPromises = batch.map(async (lineStringData, index) => {
                try {
                  if (lineStringData.pixelCoordinates && Array.isArray(lineStringData.pixelCoordinates)) {
                    const pathOptions = {
                      pathName: lineStringData.name || `批量LineString_${i + index + 1}`,
                      pathColor: lineStringData.color || this.getRandomPathColor(),
                      pathWeight: lineStringData.weight || 4,
                      dashArray: lineStringData.dashArray || null,
                      calculateSagnac: options.calculateSagnac !== false,
                      autoFocus: false, // 批量处理时不自动聚焦
                      backendSource: lineStringData.source || 'batch_processing'
                    };

                    const path = await this.createLineStringFromPixelData(
                      lineStringData.pixelCoordinates,
                      pathOptions
                    );

                    return { success: true, data: path, originalData: lineStringData };
                  } else {
                    throw new Error('无效的像素坐标数据');
                  }
                } catch (error) {
                  console.warn('批量LineString处理项失败:', error, lineStringData);
                  return { success: false, error: error.message, originalData: lineStringData };
                }
              });

              const batchResults = await Promise.all(batchPromises);
              results.push(...batchResults);

              // 给系统一些时间处理
              if (i + maxConcurrency < lineStringDataArray.length) {
                await new Promise(resolve => setTimeout(resolve, 200));
              }
            }

            const successCount = results.filter(r => r.success).length;
            const failureCount = results.filter(r => !r.success).length;

            ElementPlus.ElMessage.success(`批量LineString标定完成: ${successCount}成功, ${failureCount}失败`);
            console.log('✅ 批量LineString标定完成:', { successCount, failureCount, results });

            return results;

          } catch (error) {
            console.error('❌ 批量LineString标定失败:', error);
            ElementPlus.ElMessage.error(`批量LineString标定失败: ${error.message}`);
            return [];
          }
        },

        // 从JSON文件导入LineString像素数据并生成路径
        async importLineStringFromJSON(jsonData) {
          try {
            console.log('📂 开始从JSON导入LineString数据:', jsonData);

            let lineStringData;

            // 处理不同的输入格式
            if (typeof jsonData === 'string') {
              lineStringData = JSON.parse(jsonData);
            } else if (typeof jsonData === 'object') {
              lineStringData = jsonData;
            } else {
              throw new Error('无效的JSON数据格式');
            }

            // 支持单个LineString和批量LineString
            if (Array.isArray(lineStringData)) {
              // 批量处理
              return await this.batchCreateLineStrings(lineStringData, {
                calculateSagnac: true,
                maxConcurrency: 2
              });
            } else if (lineStringData.pixelCoordinates) {
              // 单个LineString
              return await this.createLineStringFromPixelData(lineStringData.pixelCoordinates, {
                pathName: lineStringData.name || 'JSON导入路径',
                pathColor: lineStringData.color || '#e74c3c',
                calculateSagnac: true,
                autoFocus: true
              });
            } else {
              throw new Error('JSON数据缺少pixelCoordinates字段');
            }

          } catch (error) {
            console.error('❌ JSON导入LineString失败:', error);
            ElementPlus.ElMessage.error(`JSON导入失败: ${error.message}`);
            return null;
          }
        },

        // 初始化像素坐标转换API
        initPixelToLatLngAPI() {
          console.log('📍 初始化像素坐标转换API...');

          // 等待地图实例准备就绪
          const checkAndInit = () => {
            let retryCount = 0;
            const maxRetries = 40; // 增加重试次数到40次（20秒）

            const tryInit = () => {
              // 检查是否所有必需组件都已加载
              const pixelAPIReady = window.pixelToLatLngAPI && typeof window.pixelToLatLngAPI.setMapInstance === 'function';
              const mapReady = window.mapInstance && window.mapInstance._container && window.mapInstance._loaded;
              const leafletReady = typeof L !== 'undefined';

              if (pixelAPIReady && mapReady && leafletReady) {
                try {
                  // 设置地图实例
                  window.pixelToLatLngAPI.setMapInstance(window.mapInstance);

                  console.log('✅ 像素坐标转换API已初始化');
                  console.log('📖 可使用以下方法:');
                  console.log('   window.pixelToLatLngAPI.convert(x, y, options)');
                  console.log('   window.pixelToLatLngAPI.batchConvert(pixels, options)');
                  console.log('   window.pixelToLatLngAPI.getLatLngFromMapPixel(x, y)');

                  // 测试API是否正常工作
                  try {
                    const testResult = window.pixelToLatLngAPI.convertWithLeaflet(400, 300);
                    console.log('🧪 API测试成功:', testResult);
                  } catch (error) {
                    console.warn('⚠️ API测试失败:', error.message);
                  }
                } catch (error) {
                  console.error('❌ 像素坐标转换API初始化异常:', error);
                }
              } else {
                retryCount++;
                if (retryCount < maxRetries) {
                  console.log(`⏳ 像素坐标转换API等待依赖... (${retryCount}/${maxRetries})`, {
                    pixelAPIReady,
                    mapReady,
                    leafletReady
                  });
                  setTimeout(tryInit, 500);
                } else {
                  console.error(`❌ 像素坐标转换API初始化失败：已达到最大重试次数 (${maxRetries})`);
                  console.error('检查项:');
                  console.error('  - window.pixelToLatLngAPI:', typeof window.pixelToLatLngAPI);
                  console.error('  - window.mapInstance:', window.mapInstance);
                  console.error('  - Leaflet:', typeof L);
                }
              }
            };

            tryInit();
          };

          // 使用setTimeout确保在下一个事件循环中执行
          setTimeout(checkAndInit, 100);
        },

        // 重置OCR状态
        resetOCRState() {
          this.ocrProcessing = false;
          this.ocrResults = null;
          this.ocrError = null;
        },

        // 切换OCR数据源
        async switchOCRDataSource() {
          console.log('切换OCR数据源:', this.useMongoDBForOCR ? 'MongoDB' : 'MBTiles');

          // 显示当前没有MongoDB服务的提示
          if (this.useMongoDBForOCR) {
            ElementPlus.ElMessage.warning({
              message: 'MongoDB数据源需要安装并配置MongoDB数据库，当前使用MBTiles数据源',
              duration: 5000
            });

            //自动切换回MBTiles
            this.useMongoDBForOCR = false;
            this.ocrDataSource = 'MBTiles (44,981条)';
            return;
          } else {
            // 检测MBTiles OCR服务
            try {
              const response = await fetch('/api/ocr/health');
              if (response.ok) {
                const data = await response.json();
                this.ocrDataSource = `${data.version === 'mbtiles' ? 'MBTiles' : data.version} (${data.total_regions || 0}条)`;
                console.log('✅ OCR数据源:', data);
                ElementPlus.ElMessage.success(`使用${this.ocrDataSource}数据源`);
              }
            } catch (error) {
              console.error('检测OCR服务失败:', error);
              this.ocrDataSource = 'MBTiles';
            }
          }
        },

        getPathAnnotationImage() {
          const imageId = this.pathAnnotationDialog.imageId;
          return this.uploadedImages.find(image => image.id === imageId) || null;
        },

        getSelectedImageRecord() {
          if (this.selectedImageIndex < 0 || this.selectedImageIndex >= this.uploadedImages.length) {
            return null;
          }
          return this.uploadedImages[this.selectedImageIndex];
        },

        async loadImageNaturalSize(imageRecord) {
          if (imageRecord.naturalWidth > 0 && imageRecord.naturalHeight > 0) {
            return [imageRecord.naturalWidth, imageRecord.naturalHeight];
          }
          return new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => {
              imageRecord.naturalWidth = image.naturalWidth;
              imageRecord.naturalHeight = image.naturalHeight;
              resolve([image.naturalWidth, image.naturalHeight]);
            };
            image.onerror = () => reject(new Error('无法读取图片尺寸'));
            image.src = imageRecord.url;
          });
        },

        async openPathAnnotationDialog(index = this.selectedImageIndex) {
          if (index < 0 || index >= this.uploadedImages.length) {
            ElementPlus.ElMessage.warning('请先选择需要标注的图片');
            return;
          }
          if (!this.pathEndpointsEnabled) {
            ElementPlus.ElMessage.warning('请先启用并填写链路起终点经纬度');
            return;
          }
          try {
            this.buildOCRLocationPayload(this.uploadedImages[index]);
            const imageRecord = this.uploadedImages[index];
            const [width, height] = await this.loadImageNaturalSize(imageRecord);
            const annotation = imageRecord.pathAnnotation;
            this.pathAnnotationDialog = {
              visible: true,
              imageId: imageRecord.id,
              mode: annotation?.confirmed ? 'start' : 'start',
              loading: false,
              error: '',
              imageWidth: width,
              imageHeight: height,
              startPixel: annotation ? [...annotation.start.clickedPixel] : null,
              endPixel: annotation ? [...annotation.end.clickedPixel] : null,
              startSnappedPixel: annotation?.start?.snappedPixel ? [...annotation.start.snappedPixel] : null,
              endSnappedPixel: annotation?.end?.snappedPixel ? [...annotation.end.snappedPixel] : null,
              selectedCurvePath: annotation?.selectedCurvePath ? annotation.selectedCurvePath.map(point => [...point]) : [],
              selectedCurvePathImageSize: annotation?.selectedCurvePathImageSize
                ? [...annotation.selectedCurvePathImageSize]
                : null,
              branchPoints: annotation?.branchPoints ? annotation.branchPoints.map(point => [...point]) : [],
              snapDistances: annotation?.snapDistances ? { ...annotation.snapDistances } : null,
              hasBranch: annotation?.hasBranch === true,
              previewConfirmed: annotation?.confirmed === true,
              extractionMethod: annotation?.extractionMethod || null,
              maskImage: imageRecord.pathMaskDebug || null,
              maskImageSize: imageRecord.pathMaskDebugSize || null
            };
            this.$nextTick(() => this.drawPathAnnotationCanvas());
          } catch (error) {
            ElementPlus.ElMessage.error(error.message);
          }
        },

        setPathAnnotationMode(mode) {
          this.pathAnnotationDialog.mode = mode;
          this.pathAnnotationDialog.error = '';
        },

        handlePathAnnotationClick(event) {
          const canvas = this.$refs.pathAnnotationCanvas;
          if (!canvas || !this.pathAnnotationDialog.imageWidth || !this.pathAnnotationDialog.imageHeight) {
            return;
          }
          const rect = canvas.getBoundingClientRect();
          const x = Math.max(0, Math.min(
            this.pathAnnotationDialog.imageWidth - 1,
            Math.round((event.clientX - rect.left) / rect.width * this.pathAnnotationDialog.imageWidth)
          ));
          const y = Math.max(0, Math.min(
            this.pathAnnotationDialog.imageHeight - 1,
            Math.round((event.clientY - rect.top) / rect.height * this.pathAnnotationDialog.imageHeight)
          ));

          if (this.pathAnnotationDialog.mode === 'start') {
            this.pathAnnotationDialog.startPixel = [x, y];
            this.pathAnnotationDialog.startSnappedPixel = null;
            this.pathAnnotationDialog.mode = 'end';
          } else {
            this.pathAnnotationDialog.endPixel = [x, y];
            this.pathAnnotationDialog.endSnappedPixel = null;
          }
          this.pathAnnotationDialog.selectedCurvePath = [];
          this.pathAnnotationDialog.selectedCurvePathImageSize = null;
          this.pathAnnotationDialog.branchPoints = [];
          this.pathAnnotationDialog.snapDistances = null;
          this.pathAnnotationDialog.hasBranch = false;
          this.pathAnnotationDialog.previewConfirmed = false;
          this.pathAnnotationDialog.maskImage = null;
          this.pathAnnotationDialog.maskImageSize = null;
          const imageRecord = this.getPathAnnotationImage();
          if (imageRecord) {
            imageRecord.pathMaskDebug = null;
            imageRecord.pathMaskDebugSize = null;
          }
          this.pathAnnotationDialog.error = '';
          this.drawPathAnnotationCanvas();
        },

        drawPathAnnotationCanvas() {
          const canvas = this.$refs.pathAnnotationCanvas;
          const image = this.$refs.pathAnnotationImage;
          const dialog = this.pathAnnotationDialog;
          if (!canvas || !image || !dialog.imageWidth || !dialog.imageHeight) {
            return;
          }
          canvas.width = dialog.imageWidth;
          canvas.height = dialog.imageHeight;
          const ctx = canvas.getContext('2d');
          ctx.clearRect(0, 0, canvas.width, canvas.height);

          const drawPolyline = (points, color, width) => {
            if (!Array.isArray(points) || points.length < 2) return;
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineWidth = width;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(points[0][0], points[0][1]);
            for (let index = 1; index < points.length; index++) {
              ctx.lineTo(points[index][0], points[index][1]);
            }
            ctx.stroke();
            ctx.restore();
          };
          const drawPoint = (point, color, label, radius = 9) => {
            if (!point) return;
            ctx.save();
            ctx.fillStyle = color;
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(point[0], point[1], radius, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 12px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, point[0], point[1]);
            ctx.restore();
          };
          const drawSnapLine = (clicked, snapped) => {
            if (!clicked || !snapped) return;
            ctx.save();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.setLineDash([6, 5]);
            ctx.beginPath();
            ctx.moveTo(clicked[0], clicked[1]);
            ctx.lineTo(snapped[0], snapped[1]);
            ctx.stroke();
            ctx.restore();
          };

          drawPolyline(dialog.selectedCurvePath, '#00e5ff', 6);
          dialog.branchPoints.forEach(point => drawPoint(point, '#ff9800', 'J', 6));
          drawSnapLine(dialog.startPixel, dialog.startSnappedPixel);
          drawSnapLine(dialog.endPixel, dialog.endSnappedPixel);
          drawPoint(dialog.startPixel, '#2ecc71', 'S');
          drawPoint(dialog.endPixel, '#3498db', 'E');
          if (dialog.startSnappedPixel) drawPoint(dialog.startSnappedPixel, '#00a65a', 'S', 6);
          if (dialog.endSnappedPixel) drawPoint(dialog.endSnappedPixel, '#006dcc', 'E', 6);
        },

        async fileToDataURL(file) {
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = event => resolve(event.target.result);
            reader.onerror = () => reject(new Error('读取图片失败'));
            reader.readAsDataURL(file);
          });
        },

        async previewPathAnnotation() {
          const dialog = this.pathAnnotationDialog;
          const imageRecord = this.getPathAnnotationImage();
          if (!imageRecord) {
            dialog.error = '当前图片已不存在';
            return;
          }
          if (!dialog.startPixel || !dialog.endPixel) {
            dialog.error = '请先在图片上依次标记起点和终点';
            return;
          }

          dialog.loading = true;
          dialog.error = '';
          try {
            const imageData = await this.fileToDataURL(imageRecord.file);
            const response = await fetch('/api/ocr/preview_path_selection', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                image_data: imageData,
                path_extraction_method: this.pathExtractionMethod,
                path_selection: {
                  color: 'red',
                  method: 'manual_image_click',
                  image_size: [dialog.imageWidth, dialog.imageHeight],
                  start_pixel: dialog.startPixel,
                  end_pixel: dialog.endPixel,
                  max_snap_distance_pixels: 120
                }
              })
            });
            const result = await response.json().catch(() => ({}));
            const details = result.details || {};
            dialog.maskImage = result.path_mask_image
              ? 'data:image/png;base64,' + result.path_mask_image
              : null;
            dialog.maskImageSize = result.path_mask_image_size || null;
            imageRecord.pathMaskDebug = dialog.maskImage;
            imageRecord.pathMaskDebugSize = dialog.maskImageSize;
            dialog.extractionMethod = result.extraction_method || this.pathExtractionMethod;
            dialog.startSnappedPixel = result.start_snapped_pixel || details.start_snapped_pixel || null;
            dialog.endSnappedPixel = result.end_snapped_pixel || details.end_snapped_pixel || null;
            dialog.selectedCurvePath = result.selected_curve_path || [];
            dialog.selectedCurvePathImageSize = result.image_size
              || result.path_mask_image_size
              || [dialog.imageWidth, dialog.imageHeight];
            dialog.branchPoints = result.branch_points || [];
            dialog.snapDistances = result.snap_distance_pixels || details.snap_distance_pixels || null;
            dialog.hasBranch = result.has_branch === true;
            this.$nextTick(() => this.drawPathAnnotationCanvas());
            if (!response.ok || result.success === false) {
              const errorCode = result.error_code ? ` [${result.error_code}]` : '';
              throw new Error((result.error || `路径预览失败（HTTP ${response.status}）`) + errorCode);
            }
            dialog.previewConfirmed = true;
            this.$nextTick(() => this.drawPathAnnotationCanvas());
            ElementPlus.ElMessage.success(
              dialog.hasBranch ? '已选择分叉网络中的目标支路' : '路径预览成功'
            );
          } catch (error) {
            dialog.previewConfirmed = false;
            dialog.error = error.message;
            ElementPlus.ElMessage.error(error.message);
          } finally {
            dialog.loading = false;
          }
        },

        resetPathAnnotation() {
          const dialog = this.pathAnnotationDialog;
          dialog.mode = 'start';
          dialog.error = '';
          dialog.startPixel = null;
          dialog.endPixel = null;
          dialog.startSnappedPixel = null;
          dialog.endSnappedPixel = null;
          dialog.selectedCurvePath = [];
          dialog.selectedCurvePathImageSize = null;
          dialog.branchPoints = [];
          dialog.snapDistances = null;
          dialog.hasBranch = false;
          dialog.previewConfirmed = false;
          dialog.maskImage = null;
          dialog.maskImageSize = null;
          const imageRecord = this.getPathAnnotationImage();
          if (imageRecord) {
            imageRecord.pathMaskDebug = null;
            imageRecord.pathMaskDebugSize = null;
          }
          this.drawPathAnnotationCanvas();
        },

        confirmPathAnnotation() {
          const dialog = this.pathAnnotationDialog;
          const imageRecord = this.getPathAnnotationImage();
          if (!imageRecord || !dialog.previewConfirmed || !dialog.startPixel || !dialog.endPixel) {
            ElementPlus.ElMessage.warning('请先完成起终点标记并预览所选路径');
            return;
          }
          imageRecord.pathAnnotation = {
            color: 'red',
            method: 'manual_image_click',
            confirmed: true,
            imageWidth: dialog.imageWidth,
            imageHeight: dialog.imageHeight,
            maxSnapDistancePixels: 120,
            start: {
              clickedPixel: [...dialog.startPixel],
              snappedPixel: dialog.startSnappedPixel ? [...dialog.startSnappedPixel] : null
            },
            end: {
              clickedPixel: [...dialog.endPixel],
              snappedPixel: dialog.endSnappedPixel ? [...dialog.endSnappedPixel] : null
            },
            selectedCurvePath: dialog.selectedCurvePath.map(point => [...point]),
            selectedCurvePathImageSize: dialog.selectedCurvePathImageSize
              ? [...dialog.selectedCurvePathImageSize]
              : [dialog.imageWidth, dialog.imageHeight],
            branchPoints: dialog.branchPoints.map(point => [...point]),
            snapDistances: dialog.snapDistances ? { ...dialog.snapDistances } : null,
            hasBranch: dialog.hasBranch,
            extractionMethod: dialog.extractionMethod
          };
          dialog.visible = false;
          ElementPlus.ElMessage.success(`已保存图片“${imageRecord.name}”的链路起终点标注`);
        },

        clearSelectedPathAnnotation() {
          const imageRecord = this.getSelectedImageRecord();
          if (!imageRecord?.pathAnnotation) return;
          imageRecord.pathAnnotation = null;
          ElementPlus.ElMessage.success('已清除当前图片的链路标注');
        },

        // 多图片管理方法
        handleMultiImageUpload(event) {
          const files = event.target.files;
          if (files && files.length > 0) {
            console.log(`准备上传 ${files.length} 张图片`);

            Array.from(files).forEach((file, index) => {
              if (file.type.startsWith('image/')) {
                const imageData = {
                  id: Date.now() + index,
                  file: file,
                  name: file.name,
                  size: file.size,
                  url: URL.createObjectURL(file),
                  naturalWidth: 0,
                  naturalHeight: 0,
                  pathAnnotation: null,
                  pathMaskDebug: null,
                  pathMaskDebugSize: null,
                  processed: false,
                  ocrResult: null
                };
                this.uploadedImages.push(imageData);
              }
            });

            console.log(`成功添加 ${this.uploadedImages.length} 张图片`);
            // 自动选择第一张图片
            if (this.selectedImageIndex < 0 && this.uploadedImages.length > 0) {
              this.selectedImageIndex = 0;
            }

            // 清空input以允许重复选择相同文件
            event.target.value = '';
          }
        },

        selectImage(index) {
          if (index >= 0 && index < this.uploadedImages.length) {
            this.selectedImageIndex = index;
            console.log(`选中图片: ${this.uploadedImages[index].name}`);
          }
        },

        removeImage(index) {
          if (index >= 0 && index < this.uploadedImages.length) {
            const image = this.uploadedImages[index];
            console.log(`删除图片: ${image.name}`);

            // 释放URL对象内存
            URL.revokeObjectURL(image.url);

            // 删除对应的排队任务，避免索引变化后处理到其他图片
            this.ocrQueue = this.ocrQueue.filter(task => task.imageId !== image.id);
            if (this.pathAnnotationDialog.imageId === image.id) {
              this.pathAnnotationDialog.visible = false;
              this.pathAnnotationDialog.imageId = null;
            }

            // 从数组中移除
            this.uploadedImages.splice(index, 1);

            // 调整选中索引
            if (this.selectedImageIndex === index) {
              this.selectedImageIndex = this.uploadedImages.length > 0 ? Math.min(index, this.uploadedImages.length - 1) : -1;
            } else if (this.selectedImageIndex > index) {
              this.selectedImageIndex--;
            }

            console.log(`剩余图片数量: ${this.uploadedImages.length}`);
          }
        },

        clearAllImages() {
          if (this.uploadedImages.length === 0) {
            console.log('没有图片可清空');
            return;
          }

          // 释放所有URL对象内存
          this.uploadedImages.forEach(img => URL.revokeObjectURL(img.url));

          this.uploadedImages = [];
          this.selectedImageIndex = -1;
          this.ocrQueue = [];
          this.pathAnnotationDialog.visible = false;
          this.pathAnnotationDialog.imageId = null;
          this.ocrResults = null;
          this.ocrError = null;

          console.log('所有图片已清空');
        },

        // 将图片添加到OCR队列
        async processSelectedImage() {
          if (this.selectedImageIndex < 0 || this.selectedImageIndex >= this.uploadedImages.length) {
            console.warn('[OCR队列] 没有选中的图片');
            return;
          }

          const selectedImage = this.uploadedImages[this.selectedImageIndex];
          const imageIndex = this.selectedImageIndex;
          let requestPayload;
          try {
            requestPayload = this.buildOCRRequestSnapshot(selectedImage);
          } catch (error) {
            ElementPlus.ElMessage.error(error.message);
            return;
          }

          // 检查是否已在队列中
          const alreadyQueued = this.ocrQueue.some(task => task.imageId === selectedImage.id);
          if (alreadyQueued) {
            console.warn(`[OCR队列] 图片 "${selectedImage.name}" 已在队列中`);
            ElementPlus.ElMessage.warning(`图片 "${selectedImage.name}" 已在处理队列中`);
            return;
          }

          // 添加到队列
          this.ocrQueue.push({
            imageId: selectedImage.id,
            imageIndex: imageIndex,
            imageName: selectedImage.name,
            imageFile: selectedImage.file,
            requestPayload,
            addedAt: Date.now()
          });

          console.log(`[OCR队列] 图片 "${selectedImage.name}" 已加入队列，当前队列长度: ${this.ocrQueue.length}`);
          ElementPlus.ElMessage.info(`已添加到队列: ${selectedImage.name}`);

          // 启动队列处理
          this.processOCRQueue();
        },

        // 处理OCR队列
        async processOCRQueue() {
          // 如果队列正在处理或队列为空，直接返回
          if (this.ocrQueueProcessing || this.ocrQueue.length === 0) {
            return;
          }

          this.ocrQueueProcessing = true;
          this.ocrQueueStats.total = this.ocrQueue.length + this.ocrQueueStats.completed + this.ocrQueueStats.failed;

          console.log(`[OCR队列] 开始处理队列，共 ${this.ocrQueue.length} 个任务`);

          while (this.ocrQueue.length > 0) {
            const task = this.ocrQueue[0]; // 取队首任务
            const imageIndex = this.uploadedImages.findIndex(image => image.id === task.imageId);
            const selectedImage = imageIndex >= 0 ? this.uploadedImages[imageIndex] : null;

            if (!selectedImage) {
              console.warn(`[OCR队列] 图片ID ${task.imageId} 已不存在，跳过`);
              this.ocrQueue.shift();
              this.ocrQueueStats.failed++;
              continue;
            }

            console.log(`[OCR队列] 处理任务 ${this.ocrQueueStats.completed + this.ocrQueueStats.failed + 1}/${this.ocrQueueStats.total}: ${task.imageName}`);
            ElementPlus.ElMessage.info(`正在处理 ${this.ocrQueueStats.completed + this.ocrQueueStats.failed + 1}/${this.ocrQueueStats.total}: ${task.imageName}`);

            // 实际处理OCR
            const success = await this.processImageOCR(selectedImage, imageIndex, task.requestPayload);

            // 移除已处理的任务
            this.ocrQueue.shift();

            if (success) {
              this.ocrQueueStats.completed++;
            } else {
              this.ocrQueueStats.failed++;
            }

            // 每个任务之间等待500ms，避免服务器过载
            if (this.ocrQueue.length > 0) {
              await new Promise(resolve => setTimeout(resolve, 500));
            }
          }

          this.ocrQueueProcessing = false;
          console.log(`[OCR队列] 队列处理完成！成功: ${this.ocrQueueStats.completed}, 失败: ${this.ocrQueueStats.failed}`);
          ElementPlus.ElMessage.success(`队列处理完成！成功: ${this.ocrQueueStats.completed}, 失败: ${this.ocrQueueStats.failed}`);

          // 重置统计
          this.ocrQueueStats = { total: 0, completed: 0, failed: 0 };
        },

        // 实际执行OCR处理的核心函数
        async processImageOCR(selectedImage, imageIndex, requestPayload) {
          console.log(`[OCR] 开始处理图片: ${selectedImage.name}`);
          const taskPayload = requestPayload || this.buildOCRRequestSnapshot(selectedImage);

          // 图片预检查
          try {
            // 检查文件大小（不能为0或过大）
            if (!selectedImage.file || selectedImage.file.size === 0) {
              throw new Error('图片文件无效或为空');
            }
            if (selectedImage.file.size > 10 * 1024 * 1024) { // 10MB限制
              throw new Error('图片文件过大（超过10MB），请选择较小的图片');
            }

            // 检查文件类型
            if (!selectedImage.file.type.startsWith('image/')) {
              throw new Error('文件不是有效的图片格式');
            }

            console.log(`[OCR] 图片预检查通过 - 大小: ${(selectedImage.file.size / 1024).toFixed(2)}KB, 类型: ${selectedImage.file.type}`);
          } catch (preCheckError) {
            console.error('[OCR] 图片预检查失败:', preCheckError);
            this.ocrError = preCheckError.message;
            ElementPlus.ElMessage.error(preCheckError.message);
            return false;
          }

          // 重试机制
          const maxRetries = 3;
          let retryCount = 0;

          while (retryCount < maxRetries) {
            try {
              this.ocrProcessing = true;
              this.ocrError = null;
              this.ocrResults = null;

              console.log(`[OCR] 尝试 ${retryCount + 1}/${maxRetries} - 发送图片到OCR服务...`);

              // 压缩图片后再转换为Base64 (优化传输速度，保留文字清晰度)
              const compressedBlob = await new Promise((resolve) => {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                const img = new Image();

                img.onload = () => {
                  // ⭐ 使用JPEG有损压缩,快速处理并减小文件体积
                  // OCR需要高质量图片，不压缩尺寸
                  const maxWidth = 2400;  // 保持原始尺寸，最大2400px
                  let width = img.width;
                  let height = img.height;

                  // 记录原始尺寸
                  console.log(`[OCR压缩] 原始图片: ${img.width}x${img.height}, 文件名: ${selectedImage.name}`);

                  if (width > maxWidth) {
                    height = (height * maxWidth) / width;
                    width = maxWidth;
                  }

                  canvas.width = width;
                  canvas.height = height;
                  ctx.drawImage(img, 0, 0, width, height);

                  console.log(`[OCR压缩] 压缩后尺寸: ${width}x${height}`);
                  console.log(`[OCR压缩] 缩放比例: ${(width / img.width * 100).toFixed(1)}%`);

                  // ⭐ 使用PNG格式（无损压缩），保证OCR质量
                  canvas.toBlob((blob) => {
                    console.log(`[OCR压缩] 压缩前文件大小: ${(selectedImage.file.size / 1024).toFixed(2)}KB`);
                    console.log(`[OCR压缩] 压缩后文件大小: ${(blob.size / 1024).toFixed(2)}KB`);
                    console.log(`[OCR压缩] 压缩率: ${((1 - blob.size / selectedImage.file.size) * 100).toFixed(1)}%`);
                    console.log(`[OCR压缩] 格式: PNG (无损压缩)`);
                    resolve(blob);
                  }, 'image/png');
                };

                img.onerror = () => {
                  console.error(`[OCR压缩] 图片加载失败: ${selectedImage.name}`);
                  resolve(null);
                };

                img.src = URL.createObjectURL(selectedImage.file);
              });

              // 将压缩后的Blob转换为Base64
              const reader = new FileReader();
              const base64Data = await new Promise((resolve, reject) => {
                reader.onload = (e) => resolve(e.target.result);
                reader.onerror = reject;
                reader.readAsDataURL(compressedBlob);
              });

              console.log('[OCR] 使用Base64方式发送图片数据(已压缩)');

              // 创建AbortController用于超时控制
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 120000); // 120秒超时

              let response; // 在try外部声明，确保后续可以访问
              try {
                // 使用JSON方式发送到改进的OCR服务 (端口5000)
                 response = await fetch('/api/ocr/process_image', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json'
                  },
                   body: JSON.stringify({
                      image_data: base64Data,
                      ...taskPayload
                    }),
                  signal: controller.signal
                });

                clearTimeout(timeoutId); // 清除超时

                if (!response.ok) {
                  const errorText = await response.text();
                  console.error(`[OCR] 服务器返回错误 ${response.status}:`, errorText);
                  let errorPayload = null;
                  try {
                    errorPayload = JSON.parse(errorText);
                  } catch (_) {
                    errorPayload = null;
                  }
                  if (errorPayload?.path_mask_image) {
                    selectedImage.pathMaskDebug = 'data:image/png;base64,' + errorPayload.path_mask_image;
                    selectedImage.pathMaskDebugSize = errorPayload.path_mask_image_size || null;
                    console.warn('[manual path] Saved latest OCR mask for annotation dialog');
                  }
                  const serverMessage = errorPayload?.error || errorText.substring(0, 160) || response.statusText;
                  const serverCode = errorPayload?.error_code ? ` [${errorPayload.error_code}]` : '';
                  const requestError = new Error(`${serverMessage}${serverCode}`);
                  requestError.nonRetryable = response.status >= 400 && response.status < 500;
                  throw requestError;
                }
              } catch (fetchError) {
                clearTimeout(timeoutId); // 确保清除超时

                // 处理超时错误
                if (fetchError.name === 'AbortError') {
                  console.error('[OCR] 请求超时（120秒）');
                  throw new Error('OCR处理超时（120秒），请尝试使用更小的图片或稍后重试');
                }

                // 处理网络错误
                if (fetchError.message.includes('Failed to fetch') || fetchError.message.includes('NetworkError')) {
                  console.error('[OCR] 网络连接失败:', fetchError);
                  throw new Error('无法连接到OCR服务，请确认服务是否运行（/api/ocr）');
                }

                // 其他错误直接抛出
                throw fetchError;
              }

              const result = await response.json();
              selectedImage.pathMaskDebug = null;
              selectedImage.pathMaskDebugSize = null;
              console.log('[OCR] 处理成功,结果:', result);
              console.log('[OCR] 识别到的地名:', result.recognized_texts);
              console.log('[OCR] 匹配到的地点:', result.places);
              console.log('[OCR] 坐标:', `(${result.map_lng}, ${result.map_lat})`);

              // 使用高德地图瓦片生成截图
              let screenshotDataUrl = null;
              if (result.map_lat && result.map_lng && window.MapScreenshot) {
                try {
                  console.log('[截图] 开始生成高德地图截图...');
                  screenshotDataUrl = await window.MapScreenshot.captureMapFromAmapTiles(
                    result.map_lat,
                    result.map_lng,
                    10, // 使用10级缩放（显示更大区域）
                    1200,
                    900
                  );
                  console.log('[截图] 截图生成成功');
                } catch (screenshotError) {
                  console.error('[截图] 生成失败:', screenshotError);
                  screenshotDataUrl = null;
                }
              } else {
                console.warn('[截图] 跳过截图：坐标无效或截图模块未加载');
              }

            if (result.error) {
              // 提供友好的错误提示
              let friendlyError = result.error;

              if (result.error.includes('未识别到文字') || result.error.includes('no text')) {
                friendlyError = '图片中未识别到文字。请确保:\n' +
                               '1. 图片包含清晰可见的文字\n' +
                               '2. 文字大小足够大(建议至少20像素高度)\n' +
                               '3. 图片不模糊、对比度适中\n' +
                               '4. 尝试使用更高分辨率的图片';
              } else if (result.error.includes('超时') || result.error.includes('timeout')) {
                friendlyError = 'OCR处理超时,可能是图片过大或服务繁忙。建议:\n' +
                               '1. 尝试裁剪图片或降低分辨率\n' +
                               '2. 稍后重试';
              } else if (result.error.includes('格式') || result.error.includes('format')) {
                friendlyError = '图片格式不支持。请使用 JPG、PNG、BMP 等常见格式';
              }

              throw new Error(friendlyError);
            }

            // 保存结果到图片数据
            selectedImage.ocrResult = result;
            selectedImage.processed = true;

            // 处理成功结果 - 显示识别到的地名
            const recognizedTexts = result.recognized_texts || [];
            const placesDetail = result.places || [];
            const textDisplay = recognizedTexts.length > 0
              ? recognizedTexts.join(', ')
              : '未识别到地名';

            this.ocrResults = {
              text: textDisplay,
              extracted_places: placesDetail.length > 0 ? placesDetail : recognizedTexts.map(name => ({
                name: name,
                lat: result.map_lat,
                lng: result.map_lng
              })),
              map_lat: result.map_lat || null,
              map_lng: result.map_lng || null,
              map_image: screenshotDataUrl,  // 使用MBTiles截图

              // ⭐ 添加HSV处理后图像
              processed_image: result.processed_image
                ? 'data:image/png;base64,' + result.processed_image
                : null,
              curve_path: result.curve_path || [],
              image_shape: result.image_shape || [0, 0],
              endpoint_midpoint: result.endpoint_midpoint || result.path_midpoint || null,
              endpoint_midpoint_lnglat: result.endpoint_midpoint_lnglat || result.path_midpoint_lnglat || null,
              path_midpoint: result.path_midpoint || null,
              path_midpoint_pixel: result.path_midpoint_pixel || null,
              path_midpoint_lnglat: result.path_midpoint_lnglat || result.endpoint_midpoint_lnglat || null,

              location_name: placesDetail.length > 0 ? placesDetail[0].name : (recognizedTexts.length > 0 ? recognizedTexts[0] : null),
              coordinates: {
                lat: result.map_lat || 39.9085,
                lng: result.map_lng || 116.3975
              },
              confidence: result.confidence || 0.95,
              processing_time: result.processing_time || 1500,
              matched_count: result.matched_count || 0
            };

            if (this.ocrResults.endpoint_midpoint_lnglat) {
              const midpoint = this.ocrResults.endpoint_midpoint;
              console.log(
                `[起终点中间坐标] 经度纬度=(${this.ocrResults.endpoint_midpoint_lnglat.join(', ')}), ` +
                `端点距离=${midpoint?.endpoint_distance_m ?? '未知'}m, ` +
                `闭合链路=${midpoint?.is_closed_path === true}`
              );
              if (midpoint?.is_closed_path) {
                console.warn('[起终点中间坐标] 起点和终点重合；真实往返路径50%位置需要完整地理路径。');
              }
            }

            // 如果有处理后图像,在控制台显示日志
            if (this.ocrResults.processed_image) {
              const _method = result.extraction_method || taskPayload.path_extraction_method || 'hsv';
              console.log(`[${_method.toUpperCase()}] 收到处理后图像`);
              console.log(`[${_method.toUpperCase()}] 路径点数: ${this.ocrResults.curve_path.length}`);
              console.log(`[${_method.toUpperCase()}] 图像尺寸: ${this.ocrResults.image_shape[0]}×${this.ocrResults.image_shape[1]}`);
            }

            // 存储原始像素数据用于人工校正（不自动激活，用户点击"开始校准"后激活）
            if (result.curve_path && result.curve_path.length > 0 && result.initial_params) {
              this.manualAnnotation.curvePathPixels = result.curve_path;
              this.manualAnnotation._origCurvePathPixels = result.curve_path.slice();
              this.manualAnnotation._origStartPixel = result.initial_params.start_pixel.slice();
              this.manualAnnotation.imageWidth = result.image_shape?.[0] || 0;
              this.manualAnnotation.imageHeight = result.image_shape?.[1] || 0;
              this.manualAnnotation.initialParams = result.initial_params;
              this.manualAnnotation.startLngLat = [...result.initial_params.start_lnglat];
              this.manualAnnotation.scaleOverall = 1.0;
              this.manualAnnotation.scaleX = 1.0;
              this.manualAnnotation.scaleY = 1.0;
              this.manualAnnotation.rotationAngle = 0;
              this.manualAnnotation.hasCalibrationData = true;
              this.manualAnnotation.referencePoints = [];
            }

            // ⭐ 自动显示识别的路径 (LineString)
            // [v3.8.28] 修复：linestring是FeatureCollection，需要取features[0]
            const lineStringFeature = result.linestring?.features?.[0] || result.linestring;
            const hasLineString = lineStringFeature && lineStringFeature.geometry;
            console.log('[路径显示DEBUG] result.linestring:', result.linestring ? 'exists' : 'null');
            console.log('[路径显示DEBUG] lineStringFeature:', lineStringFeature ? 'exists' : 'null');
            console.log('[路径显示DEBUG] hasLineString:', hasLineString);

            if (hasLineString && !this.manualAnnotation.active) {
              console.log('[路径显示] 开始显示识别路径...');
              console.log(`[路径显示] 坐标点数: ${lineStringFeature.geometry.coordinates.length}`);

              // [v3.8.29] 先清除之前的OCR识别路径
              if (this.recognizedPathLayers && this.recognizedPathLayers.length > 0) {
                console.log(`[路径显示] 清除之前的 ${this.recognizedPathLayers.length} 个路径图层`);
                this.recognizedPathLayers.forEach(layer => {
                  if (window.mapInstance && layer) {
                    window.mapInstance.removeLayer(layer);
                  }
                });
                this.recognizedPathLayers = [];
              }

              try {
                // 使用Leaflet的geoJSON添加到地图
                // [v3.8.28] 修复：使用完整的FeatureCollection或单个Feature
                // [v3.8.29] 修复：过滤只显示LineString，Point用圆形标记显示
                // [v3.8.30] 修复：使用filter完全分离LineString和Point的渲染
                // [v3.8.31] 修复：直接提取LineString和Point，避免L.geoJSON的默认行为问题
                const geoJSONData = result.linestring;

                // 从FeatureCollection中提取各类型的feature
                let lineStringFeatures = [];
                let pointFeatures = [];

                if (geoJSONData.type === 'FeatureCollection' && geoJSONData.features) {
                  geoJSONData.features.forEach(f => {
                    if (f.geometry?.type === 'LineString') {
                      lineStringFeatures.push(f);
                    } else if (f.geometry?.type === 'Point') {
                      pointFeatures.push(f);
                    }
                  });
                } else if (geoJSONData.geometry?.type === 'LineString') {
                  lineStringFeatures.push(geoJSONData);
                }

                console.log(`[路径显示] LineString: ${lineStringFeatures.length}个, Point: ${pointFeatures.length}个`);

                // 1. 只渲染LineString
                // [v3.8.34] 添加filter和pointToLayer确保不渲染任何Point
                const lineStringLayer = L.geoJSON({
                  type: 'FeatureCollection',
                  features: lineStringFeatures
                }, {
                  filter: function(feature) {
                    return feature.geometry && feature.geometry.type === 'LineString';
                  },
                  pointToLayer: function(feature, latlng) {
                    return null;  // 不渲染任何Point
                  },
                  style: {
                    color: '#3388ff',
                    weight: 4,
                    opacity: 0.8
                  },
                  onEachFeature: (feature, layer) => {
                    const props = feature.properties || {};
                    const content = `
                      <div style="font-family: Arial, sans-serif;">
                        <h4 style="margin: 0 0 10px 0;">${props.name || '识别路径'}</h4>
                        <p style="margin: 5px 0;"><strong>方法:</strong> ${props.method || 'N/A'}</p>
                        <p style="margin: 5px 0;"><strong>长度:</strong> ${props.length || 'N/A'} km</p>
                        <p style="margin: 5px 0;"><strong>节点数:</strong> ${props.node_count || feature.geometry.coordinates.length}</p>
                      </div>
                    `;
                    layer.bindPopup(content);
                  }
                }).addTo(window.mapInstance);

                // [v3.8.33] 删除Point标记渲染（起点/终点），只保留曲线
                // 之前的Point标记会导致创建额外的2点直线，干扰显示
                console.log(`[路径显示] 跳过${pointFeatures.length}个Point标记渲染，只显示曲线`);

                // 自动缩放到路径范围
                const bounds = lineStringLayer.getBounds();
                if (bounds.isValid()) {
                  window.mapInstance.fitBounds(bounds, { padding: [50, 50] });
                  console.log('[路径显示] ✅ 路径已显示并缩放到合适范围');
                }

                // 保存图层引用以便后续管理
                if (!this.recognizedPathLayers) {
                  this.recognizedPathLayers = [];
                }
                this.recognizedPathLayers.push(lineStringLayer);
                // [v3.8.33] 删除pointLayer保存（已删除Point渲染）

                // 提示用户
                ElementPlus.ElMessage.success({
                  message: `✅ 识别路径已显示 (${lineStringFeature.geometry.coordinates.length}个节点)`,
                  duration: 3000
                });

                // [NEW] 自动弹出保存GeoJSON对话框
                try {
                  // [v3.8.28] 修复：直接使用后端返回的FeatureCollection
                  const geojsonData = result.linestring.type === 'FeatureCollection'
                    ? result.linestring
                    : {
                        type: "FeatureCollection",
                        metadata: {
                          generator: "OCR-MBTiles路径提取服务",
                          timestamp: new Date().toISOString(),
                          source_image: result.suggested_filename ? result.suggested_filename.replace('.geojson', '') : selectedImage.name
                        },
                        features: [lineStringFeature]
                      };

                  // 使用建议的文件名（和输入图片同名）
                  const suggestedFilename = result.suggested_filename || selectedImage.name.replace(/\.[^.]+$/, '.geojson');

                  // 保存GeoJSON（异步回调中无用户手势，跳过File System Access API直接下载）
                  if (window.geoJSONHandler) {
                    window.geoJSONHandler.downloadGeoJSON(geojsonData, suggestedFilename, false);
                    console.log(`[GeoJSON] 保存GeoJSON，文件名: ${suggestedFilename}`);
                  } else {
                    console.warn('[GeoJSON] geoJSONHandler未加载，无法保存');
                  }
                } catch (saveError) {
                  console.error('[GeoJSON] 保存失败:', saveError);
                }

              } catch (error) {
                console.error('[路径显示] 显示失败:', error);
                ElementPlus.ElMessage.error(`路径显示失败: ${error.message}`);
              }
            } else if (result.curve_path && result.curve_path.length > 0) {
              // 如果只有像素坐标,提示用户
              console.warn('[路径显示] 后端返回的是像素坐标,需要后端转换为经纬度');
              ElementPlus.ElMessage.warning({
                message: `检测到${result.curve_path.length}个路径点,但需要后端转换为经纬度才能显示`,
                duration: 3000
              });
            }

              this.ocrError = null;
              console.log(`✅ 图片 ${selectedImage.name} 处理完成`);

              // 自动定位到识别的坐标（仅当坐标有效时）
              if (this.ocrResults.coordinates &&
                  this.ocrResults.coordinates.lat &&
                  this.ocrResults.coordinates.lng &&
                  !isNaN(this.ocrResults.coordinates.lat) &&
                  !isNaN(this.ocrResults.coordinates.lng)) {
                const coords = this.ocrResults.coordinates;
                this.centerMapToCoordinates(coords.lat, coords.lng);
                console.log(`自动定位到坐标: ${coords.lat}, ${coords.lng}`);
              }

              // 成功处理,跳出重试循环
              this.ocrProcessing = false;
              return true; // 返回成功

            } catch (error) {
              retryCount++;
              console.error(`[OCR] 处理失败 (尝试 ${retryCount}/${maxRetries}):`, error);

              if (error.nonRetryable || retryCount >= maxRetries) {
                // 参数/人工选路等4xx错误无需重复请求；网络和服务端错误保留重试。
                const attemptText = error.nonRetryable ? '请求参数或人工选路无效' : `已重试${maxRetries}次`;
                this.ocrError = `处理失败 (${attemptText}): ${error.message}`;
                this.ocrResults = null;
                selectedImage.processed = false;
                ElementPlus.ElMessage.error(`图片处理失败: ${error.message}`);
                this.ocrProcessing = false;
                return false; // 返回失败
              } else {
                // 还有重试机会,等待后重试
                console.log(`[OCR] 等待1秒后重试...`);
                await new Promise(resolve => setTimeout(resolve, 1000)); // 缩短重试延迟
              }
            }
          }

          this.ocrProcessing = false;
          return false; // 重试失败
        },

        /**
         * 获取已完成的截图
         * @param {string} taskId - 截图任务ID
         * @param {number} maxRetries - 最大重试次数
         * @param {number} interval - 轮询间隔（毫秒）
         * @returns {Promise<string|null>} Base64图片数据
         */
        async fetchCompletedScreenshot(taskId, maxRetries = 20, interval = 500) {
          console.log(`[截图检索] 任务ID: ${taskId}, 最大重试: ${maxRetries}, 间隔: ${interval}ms`);

          for (let i = 0; i < maxRetries; i++) {
            try {
              console.log(`[截图检索] 尝试 ${i + 1}/${maxRetries}`);

              const response = await fetch(`/api/ocr/get-screenshot/${taskId}`, {
                method: 'GET',
                headers: {
                  'Content-Type': 'application/json'
                }
              });

              if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
              }

              const data = await response.json();
              console.log(`[截图检索] 响应状态: ${data.status}`);

              // 检查是否完成
              if (data.success && data.status === 'completed' && data.image_data) {
                console.log(`[截图检索] ✅ 截图已完成，大小: ${data.image_data.length} 字符`);
                return data.image_data;
              }

              // 如果状态是pending，继续等待
              if (data.status === 'pending') {
                console.log(`[截图检索] ⏳ 截图生成中，等待${interval}ms后重试`);
                await new Promise(resolve => setTimeout(resolve, interval));
                continue;
              }

              // 其他状态视为失败
              console.warn(`[截图检索] ⚠️ 未知状态: ${data.status}`);

            } catch (error) {
              console.error(`[截图检索] 请求失败:`, error);

              // 如果是最后一次重试，抛出错误
              if (i === maxRetries - 1) {
                throw new Error(`截图获取失败: ${error.message}`);
              }

              // 否则等待后继续重试
              await new Promise(resolve => setTimeout(resolve, interval));
            }
          }

          // 超过最大重试次数
          throw new Error(`截图获取超时（已重试${maxRetries}次）`);
        },

        // 批量处理所有图片 - 添加到队列
        async processAllImages() {
          if (this.uploadedImages.length === 0) {
            console.warn('[OCR队列] 没有图片可处理');
            ElementPlus.ElMessage.warning('没有图片可处理');
            return;
          }

          try {
            // 先校验公共起终点；每张图片的人工标注在入队时分别快照。
            this.buildOCRLocationPayload();
          } catch (error) {
            ElementPlus.ElMessage.error(error.message);
            return;
          }

          console.log(`[OCR队列] 批量添加 ${this.uploadedImages.length} 张图片到队列`);

          let addedCount = 0;
          for (let i = 0; i < this.uploadedImages.length; i++) {
            const image = this.uploadedImages[i];

            // 只添加未处理的图片
            if (!image.processed) {
              // 检查是否已在队列中
              const alreadyQueued = this.ocrQueue.some(task => task.imageId === image.id);
              if (!alreadyQueued) {
                this.ocrQueue.push({
                  imageId: image.id,
                  imageIndex: i,
                  imageName: image.name,
                  imageFile: image.file,
                  requestPayload: this.buildOCRRequestSnapshot(image),
                  addedAt: Date.now()
                });
                addedCount++;
              }
            }
          }

          console.log(`[OCR队列] 已添加 ${addedCount} 张图片到队列`);
          ElementPlus.ElMessage.success(`已添加 ${addedCount} 张图片到处理队列`);

          // 启动队列处理
          this.processOCRQueue();
        },

        // 像素坐标转换为经纬度（使用纯前端API）
        async convertPixelToCoordinates() {
          try {
            this.pixelConverter.loading = true;
            this.pixelConverter.error = null;
            this.pixelConverter.result = null;

            console.log('开始像素坐标转换:', {
              x: this.pixelConverter.x,
              y: this.pixelConverter.y,
              zoom: this.pixelConverter.zoom
            });

            // 检查API是否可用
            if (!window.pixelToLatLngAPI) {
              throw new Error('像素转换API未加载，请刷新页面');
            }

            // 使用纯前端API进行转换
            const result = await window.pixelToLatLngAPI.convert(
              this.pixelConverter.x,
              this.pixelConverter.y,
              {
                zoom: this.pixelConverter.zoom,
                preferredMethod: 'tile_pixel'  // 使用手动计算方法
              }
            );

            console.log('像素坐标转换结果:', result);

            // 设置结果
            this.pixelConverter.result = {
              lat: result.lat,
              lng: result.lng,
              input: {
                x: this.pixelConverter.x,
                y: this.pixelConverter.y,
                zoom: this.pixelConverter.zoom
              },
              method: result.method,
              mercator: result.mercator  // 包含墨卡托中间坐标
            };

            ElementPlus.ElMessage.success('坐标转换成功');

            // 自动在地图上标记转换结果
            if (window.mapInstance) {
              try {
                // 移除之前的转换标记
                if (this._pixelConversionMarker) {
                  window.mapInstance.removeLayer(this._pixelConversionMarker);
                }

                // 创建新标记
                this._pixelConversionMarker = L.marker([result.lat, result.lng], {
                  icon: L.divIcon({
                    className: 'pixel-conversion-marker',
                    html: `<div style="
                      background: #FF6B6B;
                      color: white;
                      border: 3px solid white;
                      border-radius: 50%;
                      width: 32px;
                      height: 32px;
                      text-align: center;
                      line-height: 26px;
                      font-weight: bold;
                      font-size: 14px;
                      box-shadow: 0 3px 6px rgba(0,0,0,0.4);
                    ">📍</div>`,
                    iconSize: [32, 32],
                    iconAnchor: [16, 16]
                  })
                }).addTo(window.mapInstance);

                // 添加弹出框
                this._pixelConversionMarker.bindPopup(`
                  <div style="text-align: center;">
                    <strong>像素转换结果</strong><br>
                    纬度: ${result.lat.toFixed(6)}°<br>
                    经度: ${result.lng.toFixed(6)}°<br>
                    <small>像素: (${this.pixelConverter.x}, ${this.pixelConverter.y})</small>
                  </div>
                `).openPopup();

                // 定位到结果
                window.mapInstance.setView([result.lat, result.lng], this.pixelConverter.zoom);
              } catch (mapError) {
                console.warn('在地图上标记转换结果失败:', mapError);
              }
            }

          } catch (error) {
            console.error('像素坐标转换失败:', error);
            this.pixelConverter.error = error.message;
            ElementPlus.ElMessage.error('坐标转换失败: ' + error.message);
          } finally {
            this.pixelConverter.loading = false;
          }
        },

        // === 人工标注校正方法 ===

        startCalibration() {
          if (!this.manualAnnotation.hasCalibrationData) return;
          this.manualAnnotation.active = true;
          this.manualAnnotation.referencePoints = [];
          // 清除蓝色OCR路径
          if (this.recognizedPathLayers && this.recognizedPathLayers.length > 0) {
            this.recognizedPathLayers.forEach(layer => {
              if (window.mapInstance) {
                try { window.mapInstance.removeLayer(layer); } catch(e) {}
              }
            });
            this.recognizedPathLayers = [];
          }
          this.$nextTick(() => {
            this.initAnnotationMarker();
          });
        },

        recalcPathFromPixels() {
          const ma = this.manualAnnotation;
          if (!ma.initialParams || !ma.curvePathPixels.length) return [];

          const { start_pixel, lng_per_pixel, lat_per_pixel } = ma.initialParams;
          const [startPx, startPy] = start_pixel;
          const [startLng, startLat] = ma.startLngLat;
          const { scaleOverall, scaleX, scaleY } = ma;

          // 直接用当前 curvePathPixels（已含旋转），1D 仿射映射
          return ma.curvePathPixels.map(([px, py]) => {
            const lng = startLng + (px - startPx) * lng_per_pixel * scaleX * scaleOverall;
            const lat = startLat + (py - startPy) * lat_per_pixel * scaleY * scaleOverall;
            return [lat, lng];
          });
        },

        updateAnnotationPolyline() {
          const latlngs = this.recalcPathFromPixels();
          if (!latlngs.length) return;

          const ma = this.manualAnnotation;
          const fp = latlngs[0], lp = latlngs[latlngs.length - 1];
          console.log(`[updateAnnotationPolyline] 点数=${latlngs.length} 首点=[lat=${fp[0].toFixed(6)},lng=${fp[1].toFixed(6)}] 尾点=[lat=${lp[0].toFixed(6)},lng=${lp[1].toFixed(6)}]`);
          if (ma.polylineLayer) {
            ma.polylineLayer.setLatLngs(latlngs);
          } else {
            ma.polylineLayer = Vue.markRaw(L.polyline(latlngs, {
              color: '#ff6600', weight: 6, opacity: 0.9
            }).addTo(window.mapInstance));

            // 链路点击事件：选点模式下点击链路绑定参考点
            ma.polylineLayer.on('click', (e) => {
              if (!ma.markingMode) return;
              L.DomEvent.stopPropagation(e);

              // 找到最近的曲线像素点索引
              const clickLat = e.latlng.lat;
              const clickLng = e.latlng.lng;
              const curLatlngs = this.recalcPathFromPixels();
              let minDist = Infinity, minIdx = 0;
              for (let i = 0; i < curLatlngs.length; i++) {
                const d = (curLatlngs[i][0] - clickLat) ** 2 + (curLatlngs[i][1] - clickLng) ** 2;
                if (d < minDist) { minDist = d; minIdx = i; }
              }

              this.completeReferencePoint(minIdx);
            });
          }
        },

        panAnnotation(direction) {
          const ma = this.manualAnnotation;
          const step = ma.panStep;
          switch (direction) {
            case 'left':  ma.startLngLat[0] -= step; break;
            case 'right': ma.startLngLat[0] += step; break;
            case 'up':    ma.startLngLat[1] += step; break;
            case 'down':  ma.startLngLat[1] -= step; break;
          }
          if (ma.startMarker) {
            ma.startMarker.setLatLng([ma.startLngLat[1], ma.startLngLat[0]]);
          }
          this.updateAnnotationPolyline();
        },

        initAnnotationMarker() {
          const ma = this.manualAnnotation;
          const [lng, lat] = ma.startLngLat;

          if (ma.startMarker) {
            window.mapInstance.removeLayer(ma.startMarker);
          }

          ma.startMarker = Vue.markRaw(L.marker([lat, lng], {
            draggable: true,
            title: '拖拽调整起点位置',
            icon: L.divIcon({
              className: '',
              html: '<div style="width:20px;height:20px;background:#e6a23c;border:2px solid #fff;border-radius:50%;box-shadow:0 2px 6px rgba(0,0,0,0.4);cursor:move;"></div>',
              iconSize: [20, 20],
              iconAnchor: [10, 10]
            })
          }).addTo(window.mapInstance));

          ma.startMarker.on('dragend', (e) => {
            const pos = e.target.getLatLng();
            ma.startLngLat = [pos.lng, pos.lat];
            this.updateAnnotationPolyline();
          });

          this.updateAnnotationPolyline();
        },

        async confirmAnnotation() {
          const latlngs = this.recalcPathFromPixels();
          if (latlngs.length < 2) {
            ElementPlus.ElMessage.warning('路径点不足');
            return;
          }

          // 转为 [lng, lat] 格式
          const allPoints = latlngs.map(([lat, lng]) => [lng, lat]);

          // 去除重复的坐标点
          const points = this.deduplicatePoints(allPoints);

          // 保存校正参数（cleanup前读取）
          const scaleX = this.manualAnnotation.scaleX;
          const scaleY = this.manualAnnotation.scaleY;
          const scaleOverall = this.manualAnnotation.scaleOverall;

          // 先清除校正模式的临时图层（橙色polyline + 起点marker）
          this.cleanupAnnotation();

          const pathId = `corrected_${Date.now()}`;
          const pathName = `校正路径_${new Date().toLocaleTimeString()}`;

          const newPath = {
            id: pathId,
            name: pathName,
            points: points,
            type: 'LineString',
            style: { color: '#ff6600', weight: 4, opacity: 0.9 },
            metadata: {
              source: 'manual_annotation',
              scaleX: scaleX,
              scaleY: scaleY,
              scaleOverall: scaleOverall,
              generatedAt: new Date().toISOString()
            }
          };

          let totalLength = 0;
          for (let i = 0; i < points.length - 1; i++) {
            totalLength += this.calculateDistanceLocal(points[i][1], points[i][0], points[i+1][1], points[i+1][0]);
          }
          newPath.length = totalLength;

          // 用L.geoJSON只画线，不创建逐点marker（校正路径点太多）
          // 图层引用存在Vue外部的Map中，避免Leaflet循环引用进入Vue响应式
          const geoLayer = L.geoJSON({
            type: "Feature",
            geometry: {
              type: "LineString",
              coordinates: points
            }
          }, {
            style: { color: '#ff6600', weight: 4, opacity: 0.9 },
            pointToLayer: () => null
          }).addTo(window.mapInstance);

          window._correctedPathLayers.set(pathId, geoLayer);

          this.paths.push(newPath);
          window.paths = this.paths;

          setTimeout(() => {
            this.calculateSagnacDirect(this.paths.length - 1);
          }, 100);

          // 保存校正后的路径为GeoJSON
          try {
            const geojsonData = {
              type: "FeatureCollection",
              metadata: {
                generator: "人工标注校正",
                timestamp: new Date().toISOString(),
                scaleX: scaleX,
                scaleY: scaleY,
                scaleOverall: scaleOverall
              },
              features: [{
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: points
                },
                properties: {
                  name: pathName,
                  source: 'manual_annotation',
                  length: totalLength
                }
              }]
            };

            const filename = `corrected_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.geojson`;

            if (window.geoJSONHandler) {
              window.geoJSONHandler.downloadGeoJSON(geojsonData, filename);
              console.log(`[GeoJSON] 弹出校正路径保存对话框，文件名: ${filename}`);
            }
          } catch (saveError) {
            console.error('[GeoJSON] 校正路径保存失败:', saveError);
          }

          ElementPlus.ElMessage.success('校正路径已确认并添加到路径列表');
        },

        cleanupAnnotation() {
          const ma = this.manualAnnotation;
          if (ma.polylineLayer && window.mapInstance) {
            try { window.mapInstance.removeLayer(ma.polylineLayer); } catch(e) {}
            ma.polylineLayer = null;
          }
          if (ma.startMarker && window.mapInstance) {
            try { window.mapInstance.removeLayer(ma.startMarker); } catch(e) {}
            ma.startMarker = null;
          }
          if (ma.refMarkers && ma.refMarkers.length > 0 && window.mapInstance) {
            ma.refMarkers.forEach(item => {
              if (Array.isArray(item)) {
                item.forEach(m => { try { window.mapInstance.removeLayer(m); } catch(e) {} });
              } else {
                try { window.mapInstance.removeLayer(item); } catch(e) {}
              }
            });
            ma.refMarkers = [];
          }
          ma.active = false;
          ma.hasCalibrationData = false;
          ma.referencePoints = [];
          ma.markingMode = false;
          ma.pendingRefLngLat = null;
        },

        cancelAnnotation() {
          this.cleanupAnnotation();
          ElementPlus.ElMessage.info('已取消校正');
        },

        addReferencePoint() {
          const ma = this.manualAnnotation;
          const lng = parseFloat(ma.refInput.lng);
          const lat = parseFloat(ma.refInput.lat);
          if (isNaN(lng) || isNaN(lat)) {
            ElementPlus.ElMessage.warning('请输入有效的经纬度');
            return;
          }
          // 中国范围硬限制：经度 73~136°E，纬度 17~54°N（大陆+近海实用范围）
          if (lng < 73 || lng > 136) {
            ElementPlus.ElMessage.error(`经度 ${lng} 超出中国范围 [73°E ~ 136°E]，已阻止`);
            return;
          }
          if (lat < 17 || lat > 54) {
            ElementPlus.ElMessage.error(`纬度 ${lat} 超出中国范围 [17°N ~ 54°N]，已阻止`);
            return;
          }

          // 进入选点模式：暂存经纬度，等待用户点击链路上对应位置
          ma.pendingRefLngLat = { lng, lat };
          ma.markingMode = true;
          ElementPlus.ElMessage.info('请在链路上点击该经纬度对应的位置');
        },

        completeReferencePoint(pixelIndex) {
          const ma = this.manualAnnotation;
          if (!ma.pendingRefLngLat) return;

          const { lng, lat } = ma.pendingRefLngLat;
          ma.referencePoints.push({ lng, lat, pixelIndex });
          ma.refInput = { lng: '', lat: '' };
          ma.pendingRefLngLat = null;
          ma.markingMode = false;

          // 在地图上显示参考点（红色）+ 链路上对应绿色标记
          const markers = [];
          const redMarker = Vue.markRaw(L.circleMarker([lat, lng], {
            radius: 8, color: '#f56c6c', fillColor: '#f56c6c', fillOpacity: 0.8
          }).addTo(window.mapInstance).bindTooltip(`参考点 (${lng.toFixed(4)}, ${lat.toFixed(4)}) → 链路点#${pixelIndex + 1}`));
          markers.push(redMarker);

          const latlngs = this.recalcPathFromPixels();
          let deviationMsg = '';
          if (pixelIndex >= 0 && pixelIndex < latlngs.length) {
            const [pLat, pLng] = latlngs[pixelIndex];
            const greenMarker = Vue.markRaw(L.circleMarker([pLat, pLng], {
              radius: 6, color: '#67c23a', fillColor: '#67c23a', fillOpacity: 0.9
            }).addTo(window.mapInstance).bindTooltip(`链路点#${pixelIndex + 1}`));
            markers.push(greenMarker);

            // 计算参考坐标与链路当前位置的偏差（米）
            const dLng = (lng - pLng) * 111320 * Math.cos(lat * Math.PI / 180);
            const dLat = (lat - pLat) * 111320;
            const deviationM = Math.sqrt(dLng * dLng + dLat * dLat).toFixed(0);
            console.log(`[refPoint#${pixelIndex}] 参考(${lng.toFixed(6)},${lat.toFixed(6)}) 链路(${pLng.toFixed(6)},${pLat.toFixed(6)}) 偏差=${deviationM}m`);
            deviationMsg = `，链路偏差 ${deviationM}m`;
            if (parseFloat(deviationM) < 50) {
              ElementPlus.ElMessage.warning(`参考点已绑定到链路点#${pixelIndex + 1}${deviationMsg}（偏差极小，校准效果有限，请确认参考坐标是否正确）`);
              markers._pixelIndex = pixelIndex;
              ma.refMarkers.push(markers);
              return;
            }
          }
          markers._pixelIndex = pixelIndex;
          ma.refMarkers.push(markers);

          ElementPlus.ElMessage.success(`参考点已绑定到链路点#${pixelIndex + 1}${deviationMsg}`);
        },

        cancelMarkingMode() {
          const ma = this.manualAnnotation;
          ma.markingMode = false;
          ma.pendingRefLngLat = null;
          ElementPlus.ElMessage.info('已取消选点');
        },

        removeReferencePoint(index) {
          this.manualAnnotation.referencePoints.splice(index, 1);
          if (this.manualAnnotation.refMarkers[index]) {
            const markers = this.manualAnnotation.refMarkers[index];
            if (Array.isArray(markers)) {
              markers.forEach(m => window.mapInstance.removeLayer(m));
            } else {
              window.mapInstance.removeLayer(markers);
            }
            this.manualAnnotation.refMarkers.splice(index, 1);
          }
        },

        importReferenceCSV(file) {
          const reader = new FileReader();
          reader.onload = (e) => {
            const lines = e.target.result.split('\n');
            let count = 0;
            let skipped = 0;
            lines.forEach(line => {
              const parts = line.trim().split(',');
              if (parts.length >= 2) {
                const lng = parseFloat(parts[0]);
                const lat = parseFloat(parts[1]);
                if (!isNaN(lng) && !isNaN(lat)) {
                  // 中国范围校验：经度 73~136°E，纬度 17~54°N
                  if (lng < 73 || lng > 136 || lat < 17 || lat > 54) {
                    skipped++;
                    return;
                  }
                  this.manualAnnotation.referencePoints.push({ lng, lat });
                  count++;
                }
              }
            });
            let msg = `导入 ${count} 个参考点`;
            if (skipped > 0) msg += `，${skipped} 个超出中国范围被过滤`;
            ElementPlus.ElMessage.success(msg);
          };
          reader.readAsText(file);
          return false;
        },

        applyRotation() {
          const ma = this.manualAnnotation;
          // 兼容旧状态：_origCurvePathPixels 未初始化时从 curvePathPixels 还原
          if (!ma._origCurvePathPixels.length && ma.curvePathPixels.length) {
            ma._origCurvePathPixels = ma.curvePathPixels.slice();
            if (ma.initialParams && !ma._origStartPixel) {
              ma._origStartPixel = ma.initialParams.start_pixel.slice();
            }
          }
          if (!ma._origCurvePathPixels.length) return;
          const angle = ma.rotationAngle || 0;
          if (angle === 0) {
            ma.curvePathPixels = ma._origCurvePathPixels.slice();
          } else {
            const n = ma._origCurvePathPixels.length;
            const cx = ma._origCurvePathPixels[Math.floor(n / 2)][0];
            const cy = ma._origCurvePathPixels[Math.floor(n / 2)][1];
            const rad = angle * Math.PI / 180;
            const cosA = Math.cos(rad);
            const sinA = Math.sin(rad);
            ma.curvePathPixels = ma._origCurvePathPixels.map(([px, py]) => {
              const dx = px - cx, dy = py - cy;
              return [cx + dx * cosA - dy * sinA, cy + dx * sinA + dy * cosA];
            });
          }
          if (ma.polylineLayer && window.mapInstance) {
            window.mapInstance.removeLayer(ma.polylineLayer);
            ma.polylineLayer = null;
          }
          this.updateAnnotationPolyline();
        },

        reversePathDirection() {
          const ma = this.manualAnnotation;
          // 兼容旧状态：与 applyRotation 保持一致的自动初始化
          if (!ma._origCurvePathPixels.length && ma.curvePathPixels.length) {
            ma._origCurvePathPixels = ma.curvePathPixels.slice();
            if (ma.initialParams && !ma._origStartPixel) {
              ma._origStartPixel = ma.initialParams.start_pixel.slice();
            }
          }
          if (!ma._origCurvePathPixels.length) {
            ElementPlus.ElMessage.warning('当前没有可翻转的路径');
            return;
          }
          const total = ma._origCurvePathPixels.length;
          ma._origCurvePathPixels = ma._origCurvePathPixels.slice().reverse();
          // 同步更新所有参考点的 pixelIndex（翻转后 index N → total-1-N）
          ma.referencePoints.forEach(rp => {
            if (rp.pixelIndex !== undefined) rp.pixelIndex = total - 1 - rp.pixelIndex;
          });
          // 从翻转后原始像素重算 curvePathPixels（保留当前旋转角）
          this.applyRotation();
          console.log('[reversePathDirection] 路径已翻转，总点数:', total);
          ElementPlus.ElMessage.success(`路径方向已翻转（${total} 个点），请重新校准`);
        },

        calculateCalibrationResidualStats(latlngs, referencePoints) {
          if (!Array.isArray(latlngs) || latlngs.length === 0 || !Array.isArray(referencePoints)) {
            return { count: 0, rmseMeters: NaN, meanMeters: NaN, maxMeters: NaN, perPointMeters: [] };
          }

          const perPointMeters = [];
          referencePoints.forEach(rp => {
            if (!Number.isFinite(rp.lng) || !Number.isFinite(rp.lat)) return;

            let candidateIndexes;
            if (rp.pixelIndex !== undefined && rp.pixelIndex !== null) {
              if (!Number.isInteger(rp.pixelIndex) || rp.pixelIndex < 0 || rp.pixelIndex >= latlngs.length) return;
              candidateIndexes = [rp.pixelIndex];
            } else {
              candidateIndexes = latlngs.keys();
            }

            let minDistanceMeters = Infinity;
            for (const index of candidateIndexes) {
              const point = latlngs[index];
              if (!Array.isArray(point) || point.length < 2) continue;
              const [lat, lng] = point;
              if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

              const meanLatRad = ((lat + rp.lat) / 2) * Math.PI / 180;
              const dLngMeters = (lng - rp.lng) * 111320 * Math.cos(meanLatRad);
              const dLatMeters = (lat - rp.lat) * 111320;
              const distanceMeters = Math.sqrt(dLngMeters ** 2 + dLatMeters ** 2);
              if (distanceMeters < minDistanceMeters) minDistanceMeters = distanceMeters;
            }

            if (Number.isFinite(minDistanceMeters)) perPointMeters.push(minDistanceMeters);
          });

          if (perPointMeters.length === 0) {
            return { count: 0, rmseMeters: NaN, meanMeters: NaN, maxMeters: NaN, perPointMeters: [] };
          }

          const sumMeters = perPointMeters.reduce((sum, value) => sum + value, 0);
          const sumSquaredMeters = perPointMeters.reduce((sum, value) => sum + value * value, 0);
          return {
            count: perPointMeters.length,
            rmseMeters: Math.sqrt(sumSquaredMeters / perPointMeters.length),
            meanMeters: sumMeters / perPointMeters.length,
            maxMeters: Math.max(...perPointMeters),
            perPointMeters
          };
        },

        isCalibrationResidualWorse(beforeStats, afterStats) {
          if (!beforeStats || !afterStats || beforeStats.count === 0 || afterStats.count !== beforeStats.count) return true;
          if (!Number.isFinite(beforeStats.rmseMeters) || !Number.isFinite(afterStats.rmseMeters)) return true;
          const toleranceMeters = Math.max(0.05, beforeStats.rmseMeters * 0.001);
          return afterStats.rmseMeters > beforeStats.rmseMeters + toleranceMeters;
        },

        formatCalibrationResidualComparison(beforeStats, afterStats) {
          if (!beforeStats || !afterStats || beforeStats.count === 0 || afterStats.count === 0) return '';
          const improvementMeters = beforeStats.rmseMeters - afterStats.rmseMeters;
          const improvementPercent = beforeStats.rmseMeters > 1e-9
            ? improvementMeters / beforeStats.rmseMeters * 100
            : 0;
          return `RMSE ${beforeStats.rmseMeters.toFixed(1)}m → ${afterStats.rmseMeters.toFixed(1)}m` +
            `（${improvementMeters >= 0 ? '改善' : '增加'} ${Math.abs(improvementPercent).toFixed(1)}%，最大残差 ${afterStats.maxMeters.toFixed(1)}m）`;
        },

        async autoCalibrate() {
          const ma = this.manualAnnotation;
          console.log('[autoCalibrate] 函数入口: referencePoints=', ma.referencePoints.length, 'isCalibrating=', ma.isCalibrating);
          if (ma.referencePoints.length === 0) {
            ElementPlus.ElMessage.warning('请先添加参考点');
            return;
          }
          if (ma.isCalibrating) {
            // 强制解锁（防止上次异常后卡死）
            console.warn('[autoCalibrate] isCalibrating=true，强制重置后继续');
            ma.isCalibrating = false;
          }
          // 检查参考点是否已绑定路径位置（pixelIndex）
          const hasAnyPixelIndex = ma.referencePoints.some(rp => rp.pixelIndex !== undefined);
          if (!hasAnyPixelIndex) {
            ElementPlus.ElMessage.warning('参考点尚未绑定到路径位置，请点击"添加"后在橙色路径上点击对应位置');
            return;
          }
          ma.isCalibrating = true;

          try {
            const calibrationSnapshot = {
              startLngLat: [...ma.startLngLat],
              lngPerPixel: ma.initialParams.lng_per_pixel,
              latPerPixel: ma.initialParams.lat_per_pixel,
              scaleX: ma.scaleX,
              scaleY: ma.scaleY,
              scaleOverall: ma.scaleOverall,
              origCurvePathPixels: ma._origCurvePathPixels.map(point => [...point]),
              rotationAngle: ma.rotationAngle
            };
            const beforeLatlngs = this.recalcPathFromPixels();
            const residualBefore = this.calculateCalibrationResidualStats(beforeLatlngs, ma.referencePoints);
            if (residualBefore.count === 0) {
              ElementPlus.ElMessage.error('没有有效的参考点可用于残差计算，校准已取消');
              return;
            }
            console.log('[autoCalibrate] 校准前残差:', residualBefore);

            // ── 本地锚点校准（所有参考点均有 pixelIndex，无需服务端）──
            const allHavePixelIndex = ma.referencePoints.every(rp => rp.pixelIndex !== undefined);
            const withIndex = ma.referencePoints.filter(rp => rp.pixelIndex !== undefined);
            console.log(`[autoCalibrate] 分支判断: 总参考点=${ma.referencePoints.length} 有pixelIndex=${withIndex.length} allHavePixelIndex=${allHavePixelIndex}`);
            if (allHavePixelIndex) {
              const { start_pixel, lng_per_pixel, lat_per_pixel } = ma.initialParams;
              const [px0, py0] = start_pixel;
              // 当前有效 per_pixel（含所有缩放）
              const lngPPeff = lng_per_pixel * ma.scaleX * ma.scaleOverall;
              const latPPeff = lat_per_pixel * ma.scaleY * ma.scaleOverall;
              const [startLng, startLat] = ma.startLngLat;

              const refs = ma.referencePoints.filter(
                rp => rp.pixelIndex >= 0 && rp.pixelIndex < ma.curvePathPixels.length
              );
              const anchors = refs.map(rp => {
                const [apx, apy] = ma.curvePathPixels[rp.pixelIndex];
                return { apx, apy, refLng: rp.lng, refLat: rp.lat };
              });

              const a_x = anchors.map(a => (a.apx - px0) * lngPPeff);
              const a_y = anchors.map(a => (a.apy - py0) * latPPeff);
              const b_x = anchors.map(a => a.refLng - startLng);
              const b_y = anchors.map(a => a.refLat - startLat);

              if (refs.length === 0) {
                ElementPlus.ElMessage.error('所有参考点的链路位置索引超出范围，无法校准');
                ma.isCalibrating = false;
                return;
              }

              let newSx, newDlng, newSy, newDlat;

              if (refs.length === 1) {
                // 1 个锚点：纯平移
                newSx = 1.0; newSy = 1.0;
                newDlng = b_x[0] - a_x[0];
                newDlat = b_y[0] - a_y[0];
              } else if (refs.length === 2) {
                // 2 个锚点：精确解
                const dax = a_x[1] - a_x[0], day = a_y[1] - a_y[0];
                if (Math.abs(dax) > 1e-12) {
                  newSx = (b_x[1] - b_x[0]) / dax;
                  newDlng = b_x[0] - a_x[0] * newSx;
                } else { newSx = 1.0; newDlng = ((b_x[0] - a_x[0]) + (b_x[1] - a_x[1])) / 2; }
                if (Math.abs(day) > 1e-12) {
                  newSy = (b_y[1] - b_y[0]) / day;
                  newDlat = b_y[0] - a_y[0] * newSy;
                } else { newSy = 1.0; newDlat = ((b_y[0] - a_y[0]) + (b_y[1] - a_y[1])) / 2; }
              } else {
                // 3+ 个锚点：最小二乘
                const n = refs.length;
                const sx  = a_x.reduce((s,v) => s+v, 0),  sx2 = a_x.reduce((s,v) => s+v*v, 0);
                const sbx = b_x.reduce((s,v) => s+v, 0),  sxbx = a_x.reduce((s,v,i) => s+v*b_x[i], 0);
                const dx = n*sx2 - sx*sx;
                if (Math.abs(dx) > 1e-18) { newSx = (n*sxbx - sx*sbx)/dx; newDlng = (sbx - sx*newSx)/n; }
                else { newSx = 1.0; newDlng = (sbx - sx * newSx) / n; }
                const sy  = a_y.reduce((s,v) => s+v, 0),  sy2 = a_y.reduce((s,v) => s+v*v, 0);
                const sby = b_y.reduce((s,v) => s+v, 0),  syby = a_y.reduce((s,v,i) => s+v*b_y[i], 0);
                const dy = n*sy2 - sy*sy;
                if (Math.abs(dy) > 1e-18) { newSy = (n*syby - sy*sby)/dy; newDlat = (sby - sy*newSy)/n; }
                else { newSy = 1.0; newDlat = (sby - sy * newSy) / n; }
              }

              console.log(`[autoCalibrate] 本地锚点计算完成: newSx=${newSx.toFixed(6)} newSy=${newSy.toFixed(6)} dlng=${newDlng.toFixed(6)} dlat=${newDlat.toFixed(6)} | lngPPeff=${lngPPeff.toExponential(3)} latPPeff=${latPPeff.toExponential(3)}`);

              // 检测退化的比例因子：两参考点在当前映射中经度/纬度差过小
              const MAX_SCALE = 50;
              const scaleDegenerate = Math.abs(newSx) > MAX_SCALE || Math.abs(newSy) > MAX_SCALE
                                   || newSx < 0 || newSy < 0;
              if (scaleDegenerate) {
                console.warn(`[autoCalibrate] 比例因子异常(newSx=${newSx.toFixed(2)}, newSy=${newSy.toFixed(2)})，退化为平均平移`);
                // 退化为纯平移：取所有锚点偏移的平均值，保持 scale=1
                const avgDlng = anchors.reduce((s, a, i) => s + (b_x[i] - a_x[i]), 0) / anchors.length;
                const avgDlat = anchors.reduce((s, a, i) => s + (b_y[i] - a_y[i]), 0) / anchors.length;
                newSx = 1.0; newSy = 1.0;
                newDlng = avgDlng; newDlat = avgDlat;
                const warnLng = Math.abs(avgDlng) * 111320 * Math.cos(ma.startLngLat[1] * Math.PI / 180);
                const warnLat = Math.abs(avgDlat) * 111320;
                ElementPlus.ElMessage.warning(
                  `锚点经/纬跨度过小导致比例因子异常，已退化为纯平移` +
                  `（平移 ${Math.sqrt(warnLng**2 + warnLat**2).toFixed(0)}m）`
                );
              }

              const proposedLngPerPixel = lngPPeff * newSx;
              const proposedLatPerPixel = latPPeff * newSy;
              const proposedStartLng = startLng + newDlng;
              const proposedStartLat = startLat + newDlat;
              const proposedLatlngs = ma.curvePathPixels.map(([px, py]) => [
                proposedStartLat + (py - py0) * proposedLatPerPixel,
                proposedStartLng + (px - px0) * proposedLngPerPixel
              ]);
              const residualAfter = this.calculateCalibrationResidualStats(proposedLatlngs, refs);
              if (this.isCalibrationResidualWorse(residualBefore, residualAfter)) {
                const comparison = this.formatCalibrationResidualComparison(residualBefore, residualAfter);
                console.error('[autoCalibrate] 本地校准后残差未降低，拒绝应用:', { residualBefore, residualAfter });
                ElementPlus.ElMessage.error(`校准后残差未降低，已保留原链路${comparison ? `（${comparison}）` : ''}`);
                return;
              }
              const residualComparison = this.formatCalibrationResidualComparison(residualBefore, residualAfter);
              console.log('[autoCalibrate] 本地校准残差比较:', residualComparison, residualAfter);

              // 应用结果：scale 吸收进 per_pixel，所有 scale 重置为 1
              ma.initialParams.lng_per_pixel = proposedLngPerPixel;
              ma.initialParams.lat_per_pixel = proposedLatPerPixel;
              ma.scaleX = ma.scaleY = ma.scaleOverall = 1.0;
              ma.startLngLat = [startLng + newDlng, startLat + newDlat];
              if (ma.startMarker) ma.startMarker.setLatLng([ma.startLngLat[1], ma.startLngLat[0]]);
              ma._origCurvePathPixels = ma.curvePathPixels.slice();
              ma.rotationAngle = 0;

              // 重绘 polyline
              if (ma.polylineLayer && window.mapInstance) {
                window.mapInstance.removeLayer(ma.polylineLayer);
                ma.polylineLayer = null;
              }
              this.updateAnnotationPolyline();

              // 更新绿色参考点标记
              const localLatlngs = this.recalcPathFromPixels();
              ma.refMarkers.forEach((markers, refIdx) => {
                if (!Array.isArray(markers) || markers.length < 2) return;
                const pidx = markers._pixelIndex !== undefined ? markers._pixelIndex
                  : (ma.referencePoints[refIdx] && ma.referencePoints[refIdx].pixelIndex);
                if (pidx === undefined || pidx < 0 || pidx >= localLatlngs.length) return;
                const [nLat, nLng] = localLatlngs[pidx];
                markers[1].setLatLng([nLat, nLng]);
              });

              // 飞到校准位置
              if (localLatlngs.length > 0 && window.mapInstance) {
                const pb = L.latLngBounds(localLatlngs);
                if (pb.isValid()) window.mapInstance.fitBounds(pb, { padding: [50, 50] });
              }

              // 显示结果
              const mLng = Math.abs(newDlng) * 111320 * Math.cos(ma.startLngLat[1] * Math.PI / 180);
              const mLat = Math.abs(newDlat) * 111320;
              const totalM = Math.sqrt(mLng**2 + mLat**2).toFixed(1);
              const isSmall = Math.abs(newDlng) < 1e-6 && Math.abs(newDlat) < 1e-6
                            && Math.abs(newSx - 1) < 1e-4 && Math.abs(newSy - 1) < 1e-4;
              if (isSmall) {
                ElementPlus.ElMessage.info(`校准结果与当前位置基本一致，链路无明显变化；${residualComparison}`);
              } else {
                ElementPlus.ElMessage.success(`校准完成，链路平移约 ${totalM}m scale(${newSx.toFixed(4)}, ${newSy.toFixed(4)})；${residualComparison}`);
                if (ma.polylineLayer) {
                  ma.polylineLayer.setStyle({ color: '#00ff00', weight: 8 });
                  setTimeout(() => { if (ma.polylineLayer) ma.polylineLayer.setStyle({ color: '#ff6600', weight: 6 }); }, 600);
                }
              }
              return;  // finally 仍会执行，isCalibrating 会被重置
            }

            // ── 以下为服务端校准（存在无 pixelIndex 的参考点时走此路径）──
            const ocrBase = (window.APP_CONFIG && window.APP_CONFIG.OCR_API_BASE) || '/api/ocr';
            const requestPayload = {
              curve_path_pixels: ma.curvePathPixels,
              current_params: {
                start_pixel: ma.initialParams.start_pixel,
                start_lnglat: ma.startLngLat,
                lng_per_pixel: ma.initialParams.lng_per_pixel * ma.scaleOverall,
                lat_per_pixel: ma.initialParams.lat_per_pixel * ma.scaleOverall,
                scale_x: ma.scaleX,
                scale_y: ma.scaleY
              },
              reference_points: ma.referencePoints.map(rp => ({
                lnglat: [rp.lng, rp.lat],
                pixel_index: rp.pixelIndex !== undefined ? rp.pixelIndex : null
              }))
            };
            // 诊断：每个参考点与链路当前坐标的偏差
            const latlngsNow = this.recalcPathFromPixels();
            ma.referencePoints.forEach((rp, i) => {
              if (rp.pixelIndex !== undefined && rp.pixelIndex < latlngsNow.length) {
                const [pLat, pLng] = latlngsNow[rp.pixelIndex];
                const dLng = (rp.lng - pLng) * 111320 * Math.cos(rp.lat * Math.PI / 180);
                const dLat = (rp.lat - pLat) * 111320;
                const devM = Math.sqrt(dLng * dLng + dLat * dLat).toFixed(1);
                console.log(`[autoCalibrate] 参考点#${i} 偏差=${devM}m  参考(${rp.lng.toFixed(6)},${rp.lat.toFixed(6)}) 链路(${pLng.toFixed(6)},${pLat.toFixed(6)})`);
              }
            });
            console.log('[autoCalibrate] 发送:', {
              curvePoints: requestPayload.curve_path_pixels.length,
              origPixelCount: ma._origCurvePathPixels.length,
              params: requestPayload.current_params,
              refPoints: requestPayload.reference_points
            });
            const _abortCtrl = new AbortController();
            const _fetchTimeout = setTimeout(() => {
              _abortCtrl.abort();
              console.error('[autoCalibrate] 请求超时（15s），已中止');
            }, 15000);
            let response;
            try {
              response = await fetch(`${ocrBase}/optimize_path`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(requestPayload),
                signal: _abortCtrl.signal
              });
            } finally {
              clearTimeout(_fetchTimeout);
            }

            if (!response.ok) {
              throw new Error(`服务器返回错误 HTTP ${response.status}: ${response.statusText}`);
            }

            const result = await response.json();
            console.log('[autoCalibrate] 响应:', result);
            if (result.success) {
              console.log('[autoCalibrate] 应用前:', {
                startLngLat: [...ma.startLngLat],
                scaleX: ma.scaleX, scaleY: ma.scaleY, scaleOverall: ma.scaleOverall,
                lng_per_pixel: ma.initialParams.lng_per_pixel,
                lat_per_pixel: ma.initialParams.lat_per_pixel
              });

              // Fix 2: 将 scale 变化吸收进 initialParams.per_pixel，避免 slider 钳位
              // 计算新的有效 per_pixel 值（包含优化后的 scale）
              const newLngPerPixel = ma.initialParams.lng_per_pixel * ma.scaleOverall * result.scale_x;
              const newLatPerPixel = ma.initialParams.lat_per_pixel * ma.scaleOverall * result.scale_y;
              ma.initialParams.lng_per_pixel = newLngPerPixel;
              ma.initialParams.lat_per_pixel = newLatPerPixel;
              // reset 所有 scale 为 1.0，slider 值始终在合法范围内
              ma.scaleX = 1.0;
              ma.scaleY = 1.0;
              ma.scaleOverall = 1.0;

              // 更新起点位置
              if (result.offset_lng !== undefined) {
                console.log('[autoCalibrate] offset_lng=', result.offset_lng, 'offset_lat=', result.offset_lat,
                            'typeof:', typeof result.offset_lng, typeof result.offset_lat);
                ma.startLngLat = [
                  ma.startLngLat[0] + result.offset_lng,
                  ma.startLngLat[1] + result.offset_lat
                ];
                if (ma.startMarker) {
                  ma.startMarker.setLatLng([ma.startLngLat[1], ma.startLngLat[0]]);
                }
              }

              console.log('[autoCalibrate] 应用后:', {
                startLngLat: [...ma.startLngLat],
                scaleX: ma.scaleX, scaleY: ma.scaleY, scaleOverall: ma.scaleOverall,
                lng_per_pixel: ma.initialParams.lng_per_pixel,
                lat_per_pixel: ma.initialParams.lat_per_pixel
              });
              console.log('[autoCalibrate] offset applied: dlng=', result.offset_lng, 'dlat=', result.offset_lat);
              console.log('[autoCalibrate] scale absorbed: result.scale_x=', result.scale_x, 'result.scale_y=', result.scale_y,
                          '-> newLngPerPixel=', newLngPerPixel, 'newLatPerPixel=', newLatPerPixel);

              // Fix 1: 删除旧 polyline 并重新创建，避免 setLatLngs 渲染问题
              if (ma.polylineLayer && window.mapInstance) {
                window.mapInstance.removeLayer(ma.polylineLayer);
                ma.polylineLayer = null;
              }
              // 校准后立即计算新坐标以供对比
              const _beforeUpdateLatlngs = this.recalcPathFromPixels();
              if (_beforeUpdateLatlngs.length) {
                const _bf = _beforeUpdateLatlngs[0];
                console.log(`[autoCalibrate] 即将更新polyline，新首点=[lat=${_bf[0].toFixed(6)},lng=${_bf[1].toFixed(6)}] startLngLat=${JSON.stringify(ma.startLngLat)}`);
              } else {
                console.warn('[autoCalibrate] 警告: recalcPathFromPixels返回空数组！curvePathPixels.length=', ma.curvePathPixels.length, 'initialParams=', ma.initialParams);
              }
              this.updateAnnotationPolyline();

              // 校准后以当前像素状态为旋转基准，避免再次调整旋转角时路径跳位
              ma._origCurvePathPixels = ma.curvePathPixels.slice();
              ma.rotationAngle = 0;

              // 二次校验：客户端本地精确解，确保参考点精确对齐
              // 对于 1 个参考点：修正 offset
              // 对于 2+ 个参考点：同时修正 offset + scale（与服务端锚点模式等价）
              const verifyLatlngs = this.recalcPathFromPixels();
              const validRefs = ma.referencePoints.filter(
                rp => rp.pixelIndex !== undefined && rp.pixelIndex >= 0 && rp.pixelIndex < verifyLatlngs.length
              );

              if (validRefs.length >= 2) {
                // 2+ 个参考点：解 offset + scale
                const { start_pixel, lng_per_pixel, lat_per_pixel } = ma.initialParams;
                const [px0, py0] = start_pixel;
                const [startLng, startLat] = ma.startLngLat;

                // 构建方程：ref_lng[i] = startLng + (anchor_px - px0) * lng_per_pixel * sx + dlng
                // 即：ref_lng[i] - startLng = dlng + a_x[i] * sx
                const anchors = validRefs.map(rp => {
                  const [apx, apy] = ma.curvePathPixels[rp.pixelIndex];
                  return { apx, apy, refLng: rp.lng, refLat: rp.lat };
                });

                const a_x = anchors.map(a => (a.apx - px0) * lng_per_pixel);
                const a_y = anchors.map(a => (a.apy - py0) * lat_per_pixel);
                const b_x = anchors.map(a => a.refLng - startLng);
                const b_y = anchors.map(a => a.refLat - startLat);

                // 2 点精确解 / 3+ 点最小二乘
                let newSx, newDlng, newSy, newDlat;

                if (validRefs.length === 2) {
                  // 2 点精确解
                  const dax = a_x[1] - a_x[0];
                  const day = a_y[1] - a_y[0];
                  if (Math.abs(dax) > 1e-12) {
                    newSx = (b_x[1] - b_x[0]) / dax;
                    newDlng = b_x[0] - a_x[0] * newSx;
                  } else {
                    newSx = 1.0;
                    newDlng = ((b_x[0] - a_x[0]) + (b_x[1] - a_x[1])) / 2;
                  }
                  if (Math.abs(day) > 1e-12) {
                    newSy = (b_y[1] - b_y[0]) / day;
                    newDlat = b_y[0] - a_y[0] * newSy;
                  } else {
                    newSy = 1.0;
                    newDlat = ((b_y[0] - a_y[0]) + (b_y[1] - a_y[1])) / 2;
                  }
                } else {
                  // 3+ 点最小二乘（正规方程 A^T A x = A^T b，解 [dlng, sx]）
                  // A = [[1, a_x[0]], [1, a_x[1]], ...], b = b_x
                  const n = a_x.length;
                  const sum_ax  = a_x.reduce((s, v) => s + v, 0);
                  const sum_ax2 = a_x.reduce((s, v) => s + v * v, 0);
                  const sum_bx  = b_x.reduce((s, v) => s + v, 0);
                  const sum_axbx = a_x.reduce((s, v, i) => s + v * b_x[i], 0);
                  const det_x = n * sum_ax2 - sum_ax * sum_ax;
                  if (Math.abs(det_x) > 1e-18) {
                    newSx   = (n * sum_axbx - sum_ax * sum_bx) / det_x;
                    newDlng = (sum_bx - sum_ax * newSx) / n;
                  } else {
                    newSx   = 1.0;
                    newDlng = (sum_bx - sum_ax * newSx) / n;
                  }
                  const sum_ay  = a_y.reduce((s, v) => s + v, 0);
                  const sum_ay2 = a_y.reduce((s, v) => s + v * v, 0);
                  const sum_by  = b_y.reduce((s, v) => s + v, 0);
                  const sum_ayby = a_y.reduce((s, v, i) => s + v * b_y[i], 0);
                  const det_y = n * sum_ay2 - sum_ay * sum_ay;
                  if (Math.abs(det_y) > 1e-18) {
                    newSy   = (n * sum_ayby - sum_ay * sum_by) / det_y;
                    newDlat = (sum_by - sum_ay * newSy) / n;
                  } else {
                    newSy   = 1.0;
                    newDlat = (sum_by - sum_ay * newSy) / n;
                  }
                  console.log(`[autoCalibrate] 二次校验(${n}点最小二乘): sx=${newSx.toFixed(8)} sy=${newSy.toFixed(8)} dlng=${newDlng.toFixed(8)} dlat=${newDlat.toFixed(8)}`);
                }

                // 应用：scale 吸收进 per_pixel，offset 加到 startLngLat
                const correctedLngPP = lng_per_pixel * newSx;
                const correctedLatPP = lat_per_pixel * newSy;
                const scaleChanged = Math.abs(correctedLngPP - lng_per_pixel) > 1e-12
                                   || Math.abs(correctedLatPP - lat_per_pixel) > 1e-12;
                const offsetChanged = Math.abs(newDlng) > 1e-8 || Math.abs(newDlat) > 1e-8;

                if (scaleChanged || offsetChanged) {
                  console.warn(`[autoCalibrate] 二次校验(精确解): sx=${newSx.toFixed(8)} sy=${newSy.toFixed(8)} dlng=${newDlng.toFixed(8)} dlat=${newDlat.toFixed(8)}`);
                  ma.initialParams.lng_per_pixel = correctedLngPP;
                  ma.initialParams.lat_per_pixel = correctedLatPP;
                  ma.startLngLat = [startLng + newDlng, startLat + newDlat];
                  if (ma.startMarker) {
                    ma.startMarker.setLatLng([ma.startLngLat[1], ma.startLngLat[0]]);
                  }
                  // 重绘 polyline
                  if (ma.polylineLayer && window.mapInstance) {
                    window.mapInstance.removeLayer(ma.polylineLayer);
                    ma.polylineLayer = null;
                  }
                  this.updateAnnotationPolyline();
                }
              } else if (validRefs.length === 1) {
                // 1 个参考点：仅修正 offset
                const rp = validRefs[0];
                const [calcLat, calcLng] = verifyLatlngs[rp.pixelIndex];
                const residualLng = rp.lng - calcLng;
                const residualLat = rp.lat - calcLat;
                if (Math.abs(residualLng) > 1e-6 || Math.abs(residualLat) > 1e-6) {
                  console.warn(`[autoCalibrate] 二次校验(offset): 参考点#${rp.pixelIndex} dlng=${residualLng.toFixed(8)} dlat=${residualLat.toFixed(8)}`);
                  ma.startLngLat = [ma.startLngLat[0] + residualLng, ma.startLngLat[1] + residualLat];
                  if (ma.startMarker) {
                    ma.startMarker.setLatLng([ma.startLngLat[1], ma.startLngLat[0]]);
                  }
                  if (ma.polylineLayer && window.mapInstance) {
                    window.mapInstance.removeLayer(ma.polylineLayer);
                    ma.polylineLayer = null;
                  }
                  this.updateAnnotationPolyline();
                }
              }

              const serverAfterLatlngs = this.recalcPathFromPixels();
              const serverResidualAfter = this.calculateCalibrationResidualStats(serverAfterLatlngs, ma.referencePoints);
              if (this.isCalibrationResidualWorse(residualBefore, serverResidualAfter)) {
                const comparison = this.formatCalibrationResidualComparison(residualBefore, serverResidualAfter);
                console.error('[autoCalibrate] 服务端校准后残差未降低，回滚参数:', {
                  residualBefore,
                  residualAfter: serverResidualAfter
                });
                ma.startLngLat = [...calibrationSnapshot.startLngLat];
                ma.initialParams.lng_per_pixel = calibrationSnapshot.lngPerPixel;
                ma.initialParams.lat_per_pixel = calibrationSnapshot.latPerPixel;
                ma.scaleX = calibrationSnapshot.scaleX;
                ma.scaleY = calibrationSnapshot.scaleY;
                ma.scaleOverall = calibrationSnapshot.scaleOverall;
                ma._origCurvePathPixels = calibrationSnapshot.origCurvePathPixels.map(point => [...point]);
                ma.rotationAngle = calibrationSnapshot.rotationAngle;
                if (ma.startMarker) {
                  ma.startMarker.setLatLng([ma.startLngLat[1], ma.startLngLat[0]]);
                }
                if (ma.polylineLayer && window.mapInstance) {
                  window.mapInstance.removeLayer(ma.polylineLayer);
                  ma.polylineLayer = null;
                }
                this.updateAnnotationPolyline();
                ElementPlus.ElMessage.error(`校准后残差未降低，已回滚原链路${comparison ? `（${comparison}）` : ''}`);
                return;
              }
              const serverResidualComparison = this.formatCalibrationResidualComparison(residualBefore, serverResidualAfter);
              console.log('[autoCalibrate] 服务端校准残差比较:', serverResidualComparison, serverResidualAfter);

              // 校准后更新绿色参考点标记到新位置，便于用户验证对齐
              const newLatlngs = serverAfterLatlngs;
              ma.refMarkers.forEach((markers, refIdx) => {
                if (!Array.isArray(markers) || markers.length < 2) return;
                const pixelIndex = markers._pixelIndex !== undefined
                  ? markers._pixelIndex
                  : (ma.referencePoints[refIdx] && ma.referencePoints[refIdx].pixelIndex);
                if (pixelIndex === undefined || pixelIndex < 0 || pixelIndex >= newLatlngs.length) return;

                const [newLat, newLng] = newLatlngs[pixelIndex];
                markers[1].setLatLng([newLat, newLng]);

                // 诊断：对比绿色（校准后链路位置）vs 红色（参考经纬度）
                const redLatLng = markers[0].getLatLng();
                const dist = Math.sqrt((newLat - redLatLng.lat) ** 2 + (newLng - redLatLng.lng) ** 2);
                console.log(`[autoCalibrate] 参考点#${pixelIndex}: 绿色=[${newLat.toFixed(6)}, ${newLng.toFixed(6)}], 红色=[${redLatLng.lat.toFixed(6)}, ${redLatLng.lng.toFixed(6)}], 偏差=${dist.toFixed(8)}`);
              });
              console.log('[autoCalibrate] 已更新绿色标记到校准后位置');

              // 路径首尾点验证
              const latlngs = newLatlngs;
              if (latlngs.length > 0) {
                console.log('[autoCalibrate] 路径首点:', latlngs[0], '尾点:', latlngs[latlngs.length - 1]);
              }

              // 自动飞行到校准后路径位置
              if (latlngs.length > 0 && window.mapInstance) {
                const pathBounds = L.latLngBounds(latlngs);
                if (pathBounds.isValid()) {
                  window.mapInstance.fitBounds(pathBounds, { padding: [50, 50] });
                }
              }

              // 检测校准变化量，若极小则提示用户
              const absOffLng = Math.abs(result.offset_lng || 0);
              const absOffLat = Math.abs(result.offset_lat || 0);
              const absScaleXDiff = Math.abs((result.scale_x || 1) - 1);
              const absScaleYDiff = Math.abs((result.scale_y || 1) - 1);
              console.log('[autoCalibrate] 变化量:', {
                offset_lng: result.offset_lng, offset_lat: result.offset_lat,
                scale_x: result.scale_x, scale_y: result.scale_y,
                absOffLng, absOffLat, absScaleXDiff, absScaleYDiff
              });
              const isMinimalChange = absOffLng < 0.0001 && absOffLat < 0.0001
                && absScaleXDiff < 0.001 && absScaleYDiff < 0.001;

              const perRef = result.per_ref_residuals
                ? result.per_ref_residuals.map((r, i) => `点${i+1}: ${r.toFixed(6)}`).join(', ')
                : '';
              // 检测方向反转（负缩放）
              if (result.scale_x < 0 || result.scale_y < 0) {
                ElementPlus.ElMessage.warning('检测到链路方向可能相反（缩放为负值），校准已尝试翻转。若路径仍不正确，请使用"翻转路径方向"按钮后重新校准。');
              }
              // 使用最终链路的米制残差判断，避免服务端结果被二次校验后仍显示旧残差
              const largeResiduals = serverResidualAfter.perPointMeters.filter(r => r > 10000);
              if (largeResiduals.length > 0) {
                ElementPlus.ElMessage.warning(`部分参考点最终残差超过10km；${serverResidualComparison}。建议检查参考点标注是否正确，或路径方向是否有误。`);
              } else if (isMinimalChange) {
                ElementPlus.ElMessage.info(`校准结果与当前位置基本一致；${serverResidualComparison}`);
              } else {
                const offsetMeterLng = Math.abs(result.offset_lng) * 111320 * Math.cos(ma.startLngLat[1] * Math.PI / 180);
                const offsetMeterLat = Math.abs(result.offset_lat) * 111320;
                const totalOffsetMeters = Math.sqrt(offsetMeterLng ** 2 + offsetMeterLat ** 2).toFixed(1);
                const scaleInfo = `scale(${result.scale_x.toFixed(4)}, ${result.scale_y.toFixed(4)})`;
                ElementPlus.ElMessage.success(`校准完成，链路平移约 ${totalOffsetMeters}m ${scaleInfo}；${serverResidualComparison}${perRef ? '（服务端度残差: ' + perRef + '）' : ''}`);
                // 闪烁绿色确认视觉反馈
                if (ma.polylineLayer) {
                  ma.polylineLayer.setStyle({ color: '#00ff00', weight: 8 });
                  setTimeout(() => {
                    if (ma.polylineLayer) ma.polylineLayer.setStyle({ color: '#ff6600', weight: 6 });
                  }, 600);
                }
              }
            } else {
              ElementPlus.ElMessage.error(`校准失败: ${result.error}`);
            }
          } catch (error) {
            const isNetworkError = error.message === 'Failed to fetch' || error.name === 'TypeError';
            if (isNetworkError) {
              ElementPlus.ElMessage.error('无法连接 OCR 服务，请确认已启动 ocr-mbtiles.py');
            } else {
              ElementPlus.ElMessage.error(`校准请求失败: ${error.message}`);
            }
            console.error('[autoCalibrate] 错误:', error);
          } finally {
            ma.isCalibrating = false;
          }
        }
      }
    });
    
    // 使用Element Plus组件
    if (typeof ElementPlus === 'undefined' || !ElementPlus) {
      console.error('ElementPlus未加载！延迟重试...');
      setTimeout(() => {
        if (window.guiModule && typeof window.guiModule.initApp === 'function') {
          window.guiModule.initApp();
        }
      }, 200);
      return;
    }

    console.log('ElementPlus已加载，注册组件...');
    for (const [key, component] of Object.entries(ElementPlus)) {
      app.component(key, component);
    }
    
    // 注册链路精度对比面板
    if (window.LinkComparisonPanel) {
      app.component('LinkComparisonPanel', window.LinkComparisonPanel);
    }

    // 挂载应用
    const mountedApp = app.mount('#app');
    window.app = mountedApp;
    
    console.log('Vue应用初始化完成');
    
  } catch (error) {
    console.error('Vue应用初始化失败:', error);
  }
};

console.log('GUI模块加载完成');

// 自动初始化应用
document.addEventListener('DOMContentLoaded', function() {
  console.log('DOM加载完成，等待所有依赖就绪...');

  let retryCount = 0;
  const maxRetries = 30;  // 增加到30次（从10次）
  const retryInterval = 200;  // 增加到200ms（从100ms）
  // 总超时时间：30 × 200ms = 6秒

  const tryInit = () => {
    // 检查所有必需的依赖
    const ready = window.Vue &&
                  window.ElementPlus &&
                  window.guiModule &&
                  typeof window.guiModule.initApp === 'function';

    if (ready) {
      console.log('✅ 所有依赖就绪，开始初始化应用');
      // 额外显示CDN加载状态（如果可用）
      if (window.cdnLoadStatus) {
        console.log('📊 CDN加载状态:', window.cdnLoadStatus.getStatus());
      }
      window.guiModule.initApp();
    } else {
      retryCount++;
      if (retryCount < maxRetries) {
        // 使用CDN加载状态跟踪器提供更详细的信息
        const statusInfo = window.cdnLoadStatus ?
          window.cdnLoadStatus.getStatus() :
          {
            Vue: !!window.Vue,
            ElementPlus: !!window.ElementPlus,
            guiModule: !!window.guiModule
          };

        console.log(`⏳ 等待依赖就绪... (${retryCount}/${maxRetries})`, statusInfo);
        setTimeout(tryInit, retryInterval);
      } else {
        // 超时后显示详细的CDN加载状态
        const statusInfo = window.cdnLoadStatus ?
          window.cdnLoadStatus.getStatus() :
          {
            Vue: !!window.Vue,
            ElementPlus: !!window.ElementPlus,
            guiModule: !!window.guiModule
          };

        console.error(`❌ 依赖加载超时（已等待6秒）:`, statusInfo);
        console.error('💡 建议：检查网络连接或CDN可用性');

        // 额外提示：如果CDN跟踪器显示某些库未加载
        if (window.cdnLoadStatus) {
          const failed = [];
          if (!window.cdnLoadStatus.vue) failed.push('Vue');
          if (!window.cdnLoadStatus.elementPlus) failed.push('ElementPlus');
          if (!window.cdnLoadStatus.leaflet) failed.push('Leaflet');
          if (failed.length > 0) {
            console.error(`🔥 以下CDN资源加载失败: ${failed.join(', ')}`);
            console.error('💡 可能原因: 1) 网络连接问题 2) CDN服务不可用 3) 防火墙拦截');
          }
        }
      }
    }
  };

  setTimeout(tryInit, 100);  // 初始延迟增加到100ms
});

