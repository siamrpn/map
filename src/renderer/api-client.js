/**
 * 统一的API客户端 (重构版本)
 * 封装所有后端API调用，提供统一的错误处理和响应格式
 *
 * @version 2.0.0
 * @date 2025-10-09
 * @author Claude Code (重构优化)
 *
 * [REFACTOR-2025] 基于原api-client.js重构
 * - 整合配置文件
 * - 整合错误处理器
 * - 添加详细注释
 * - 保持100%向后兼容
 */

// 配置和错误处理器 (使用全局对象)
let CONFIG = window.APP_CONFIG || {};
let ErrorHandler = window.ErrorHandler || {};

console.log('🔄 [REFACTOR-2025] API客户端模块加载中...');

/**
 * === API配置 (整合自config/index.js) ===
 */
const DEFAULT_CONFIG = {
  // 后端服务地址
  baseURL: '',

  // OCR服务配置
  OCR_API_BASE: '/api/ocr',
  OCR_ENDPOINTS: {
    health: '/health',
    processImage: '/process_image',
    getScreenshot: '/get-screenshot'
  },

  // 地图API服务
  MAP_API_BASE: '/api/map',
  MAP_ENDPOINTS: {
    regionScreenshot: '/api/map/region-screenshot',
    pixelToCoordinate: '/api/map/pixel-to-coordinate'
  },

  // MBTiles瓦片服务
  TILE_API_BASE: '/api/tile',
  TILE_ENDPOINTS: {
    getTile: '/api/tile'
  },

  // 超时设置 (毫秒)
  REQUEST_TIMEOUT: 30000,
  TILE_LOAD_TIMEOUT: 10000,

  // 重试配置
  MAX_RETRY_COUNT: 3,
  RETRY_DELAY: 1000,

  // API端点配置
  endpoints: {
    // SiamRPN目标跟踪服务
    siamrpn: {
      track: '/api/siamrpn/track',
      init: '/api/siamrpn/init',
      status: '/api/siamrpn/status'
    },

    // 图片处理服务
    imageProcessing: {
      upload: '/api/image/upload',
      process: '/api/image/process',
      extract_text: '/api/image/extract-text',
      extract_locations: '/api/image/extract-locations'
    },

    // 地图服务
    map: {
      export: '/api/map/export',
      coordinate_convert: '/api/map/coordinate-convert',
      tile_analysis: '/api/map/tile-analysis'
    },

    // 坐标转换服务
    coordinate: {
      latlng_to_tile: '/api/coordinate/latlng-to-tile',
      tile_to_latlng: '/api/coordinate/tile-to-latlng',
      latlng_to_pixel: '/api/coordinate/latlng-to-pixel',
      pixel_to_latlng: '/api/coordinate/pixel-to-latlng',
      latlng_to_mercator: '/api/coordinate/latlng-to-mercator',
      mercator_to_latlng: '/api/coordinate/mercator-to-latlng',
      distance: '/api/coordinate/distance',
      around_tiles: '/api/coordinate/around-tiles',
      batch_convert: '/api/coordinate/batch-convert'
    },

    // 通用服务
    common: {
      health: '/api/health',
      upload: '/api/upload'
    }
  }
};
// [FIX-2025] 合并CONFIG，确保endpoints始终存在
const API_CONFIG = { ...DEFAULT_CONFIG, ...CONFIG };

/**
 * === API客户端基类 ===
 */
class APIClient {
  constructor(config = {}) {
    this.config = { ...API_CONFIG, ...config };
    this.isOnline = navigator.onLine;
    this.requestQueue = [];
    this.isProcessingQueue = false;

    // 设置网络状态监听
    this.setupNetworkMonitoring();

    console.log('✅ API客户端初始化完成:', this.config.baseURL || this.config.OCR_API_BASE);
  }

  /**
   * 设置网络状态监听
   */
  setupNetworkMonitoring() {
    window.addEventListener('online', () => {
      console.log('🌐 网络连接已恢复，开始处理队列中的请求');
      this.isOnline = true;
      this.processRequestQueue();
    });

    window.addEventListener('offline', () => {
      console.log('📴 网络连接断开，请求将被加入队列');
      this.isOnline = false;
    });
  }

  /**
   * [REFACTOR-2025] 基础HTTP请求方法
   * 整合错误处理器
   *
   * @param {string} method - HTTP方法 ('GET', 'POST', 'PUT', 'DELETE')
   * @param {string} endpoint - API端点路径
   * @param {*} data - 请求数据
   * @param {object} options - 请求选项
   * @returns {Promise<object>} 响应对象
   */
  async request(method, endpoint, data = null, options = {}) {
    const config = {
      method: method.toUpperCase(),
      headers: {
        'Content-Type': 'application/json',
        ...options.headers
      },
      ...options
    };

    // 处理请求数据
    if (data) {
      if (data instanceof FormData) {
        // FormData请求，移除Content-Type让浏览器自动设置
        delete config.headers['Content-Type'];
        config.body = data;
      } else if (typeof data === 'object') {
        config.body = JSON.stringify(data);
      } else {
        config.body = data;
      }
    }

    const url = this.config.baseURL + endpoint;

    // 如果离线且不是关键请求，加入队列
    if (!this.isOnline && !options.critical) {
      return this.queueRequest(method, endpoint, data, options);
    }

    try {
      console.log(`🔄 发送${method.toUpperCase()}请求到:`, url);

      const response = await this.fetchWithTimeout(
        url,
        config,
        options.timeout || this.config.REQUEST_TIMEOUT
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const contentType = response.headers.get('content-type');
      let responseData;

      if (contentType && contentType.includes('application/json')) {
        responseData = await response.json();
      } else if (contentType && contentType.includes('text/')) {
        responseData = await response.text();
      } else {
        responseData = await response.blob();
      }

      console.log('✅ API请求成功:', endpoint);
      return { success: true, data: responseData, status: response.status };

    } catch (error) {
      console.error('❌ API请求失败:', endpoint, error);

      // [REFACTOR-2025] 使用统一错误处理器
      if (ErrorHandler && ErrorHandler.handleAPIError) {
        return ErrorHandler.handleAPIError(error, `API请求 (${endpoint})`, {
          showMessage: options.showErrorMessage !== false,
          logToConsole: true
        });
      }

      // Fallback错误处理
      return {
        success: false,
        error: error.message,
        status: error.status || 0,
        endpoint: endpoint
      };
    }
  }

  /**
   * 带超时的fetch
   */
  fetchWithTimeout(url, options, timeout) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('请求超时'));
      }, timeout);

      fetch(url, options)
        .then(response => {
          clearTimeout(timer);
          resolve(response);
        })
        .catch(error => {
          clearTimeout(timer);
          reject(error);
        });
    });
  }

  /**
   * 将请求加入队列（离线时使用）
   */
  queueRequest(method, endpoint, data, options) {
    return new Promise((resolve, reject) => {
      this.requestQueue.push({
        method,
        endpoint,
        data,
        options,
        resolve,
        reject,
        timestamp: Date.now()
      });

      console.log('📝 请求已加入队列:', endpoint, '队列长度:', this.requestQueue.length);
    });
  }

  /**
   * 处理请求队列
   */
  async processRequestQueue() {
    if (this.isProcessingQueue || this.requestQueue.length === 0) {
      return;
    }

    this.isProcessingQueue = true;
    console.log('⚙️ 开始处理请求队列:', this.requestQueue.length, '个请求');

    while (this.requestQueue.length > 0 && this.isOnline) {
      const queuedRequest = this.requestQueue.shift();

      try {
        const result = await this.request(
          queuedRequest.method,
          queuedRequest.endpoint,
          queuedRequest.data,
          queuedRequest.options
        );
        queuedRequest.resolve(result);
      } catch (error) {
        queuedRequest.reject(error);
      }

      // 避免过于频繁的请求
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    this.isProcessingQueue = false;
    console.log('✅ 请求队列处理完成');
  }

  /**
   * HTTP方法快捷方法
   */
  get(endpoint, options = {}) {
    return this.request('GET', endpoint, null, options);
  }

  post(endpoint, data = null, options = {}) {
    return this.request('POST', endpoint, data, options);
  }

  put(endpoint, data = null, options = {}) {
    return this.request('PUT', endpoint, data, options);
  }

  delete(endpoint, options = {}) {
    return this.request('DELETE', endpoint, null, options);
  }

  /**
   * 上传文件
   */
  async uploadFile(file, endpoint = null, additionalData = {}, onProgress = null) {
    const uploadEndpoint = endpoint || this.config.endpoints.common.upload;

    const formData = new FormData();
    formData.append('file', file);

    // 添加额外数据
    Object.keys(additionalData).forEach(key => {
      formData.append(key, additionalData[key]);
    });

    const options = {
      headers: {
        // 不设置Content-Type，让浏览器自动设置multipart/form-data边界
      }
    };

    // 如果支持进度回调
    if (onProgress && typeof onProgress === 'function') {
      options.onProgress = onProgress;
    }

    return this.post(uploadEndpoint, formData, options);
  }

  /**
   * 健康检查
   */
  async healthCheck() {
    try {
      const result = await this.get(this.config.endpoints.common.health, {
        timeout: 5000,
        critical: true
      });
      return result.success;
    } catch (error) {
      console.warn('⚠️ 后端服务健康检查失败:', error);
      return false;
    }
  }
}

/**
 * === 专用API服务类 ===
 */

/**
 * OCR图像识别服务
 * [REFACTOR-2025] 新增专用OCR服务类
 */
class OCRService extends APIClient {
  constructor(config = {}) {
    super({
      ...config,
      baseURL: API_CONFIG.OCR_API_BASE
    });
  }

  /**
   * 健康检查
   */
  async checkHealth() {
    try {
      const response = await fetch(this.config.baseURL + '/health', {
        method: 'GET'
      });
      return response.ok;
    } catch (error) {
      console.warn('OCR服务健康检查失败:', error);
      return false;
    }
  }

  /**
   * 处理图片 - 识别地名
   * [REFACTOR-2025] 统一OCR图片处理
   *
   * @param {File|Blob|string} imageData - 图片数据
   * @param {object} options - 选项
   * @returns {Promise<object>}
   */
  async processImage(imageData, options = {}) {
    try {
      const formData = new FormData();

      // 支持File/Blob/Base64多种格式
      if (imageData instanceof File || imageData instanceof Blob) {
        formData.append('image', imageData);
      } else if (typeof imageData === 'string') {
        // Base64格式
        const response = await fetch(imageData);
        const blob = await response.blob();
        formData.append('image', blob);
      } else {
        throw new Error('不支持的图片格式');
      }

      const response = await fetch(this.config.baseURL + '/process_image', {
        method: 'POST',
        body: formData
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const result = await response.json();

      if (result.error) {
        throw new Error(result.error);
      }

      console.log('✅ OCR图片处理成功');
      return { success: true, data: result };

    } catch (error) {
      console.error('❌ OCR图片处理失败:', error);

      if (ErrorHandler && ErrorHandler.handleAPIError) {
        return ErrorHandler.handleAPIError(error, 'OCR图片处理', {
          showMessage: options.showErrorMessage !== false
        });
      }

      return { success: false, error: error.message };
    }
  }

  /**
   * 获取截图任务结果
   */
  async getScreenshot(taskId) {
    try {
      const response = await fetch(
        `${this.config.baseURL}/get-screenshot/${taskId}`,
        {
          method: 'GET',
          headers: { 'Content-Type': 'application/json' }
        }
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      return { success: true, data };

    } catch (error) {
      return { success: false, error: error.message };
    }
  }
}

/**
 * 地图API服务
 * [REFACTOR-2025] 新增专用地图服务类
 */
class MapAPIService extends APIClient {
  constructor(config = {}) {
    super({
      ...config,
      baseURL: API_CONFIG.MAP_API_BASE
    });
  }

  /**
   * 获取地图区域截图
   */
  async getRegionScreenshot(bounds, zoom, width, height) {
    try {
      const response = await fetch(
        this.config.baseURL + '/api/map/region-screenshot',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bounds, zoom, width, height })
        }
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const result = await response.json();
      return { success: true, data: result };

    } catch (error) {
      if (ErrorHandler && ErrorHandler.handleAPIError) {
        return ErrorHandler.handleAPIError(error, '地图截图');
      }
      return { success: false, error: error.message };
    }
  }

  /**
   * 像素坐标转地理坐标
   */
  async pixelToCoordinate(x, y, zoom, mapBounds) {
    try {
      const response = await fetch(
        this.config.baseURL + '/api/map/pixel-to-coordinate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ x, y, zoom, mapBounds })
        }
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const result = await response.json();
      return { success: true, data: result.coordinates };

    } catch (error) {
      return { success: false, error: error.message };
    }
  }
}

/**
 * SiamRPN服务 (保持向后兼容)
 */
class SiamRPNService extends APIClient {
  constructor(config = {}) {
    super(config);
    this.trackingSession = null;
  }

  async initTracking(imageData, boundingBox) {
    const formData = new FormData();
    formData.append('image', imageData);
    formData.append('bbox', JSON.stringify(boundingBox));

    const result = await this.post(this.config.endpoints.siamrpn.init, formData);

    if (result.success) {
      this.trackingSession = result.data.session_id;
      console.log('SiamRPN跟踪会话初始化成功:', this.trackingSession);
    }

    return result;
  }

  async trackTarget(imageData) {
    if (!this.trackingSession) {
      throw new Error('跟踪会话未初始化');
    }

    const formData = new FormData();
    formData.append('image', imageData);
    formData.append('session_id', this.trackingSession);

    return this.post(this.config.endpoints.siamrpn.track, formData);
  }

  async getTrackingStatus() {
    if (!this.trackingSession) {
      return { success: false, error: '无活动跟踪会话' };
    }

    return this.get(`${this.config.endpoints.siamrpn.status}/${this.trackingSession}`);
  }
}

/**
 * 图片处理服务 (保持向后兼容)
 */
class ImageProcessingService extends APIClient {
  async extractText(imageData, options = {}) {
    const formData = new FormData();
    formData.append('image', imageData);
    formData.append('options', JSON.stringify(options));

    return this.post(this.config.endpoints.imageProcessing.extract_text, formData);
  }

  async extractLocations(imageData, options = {}) {
    const formData = new FormData();
    formData.append('image', imageData);
    formData.append('options', JSON.stringify(options));

    return this.post(this.config.endpoints.imageProcessing.extract_locations, formData);
  }

  async processImage(imageData, processingType, options = {}) {
    const formData = new FormData();
    formData.append('image', imageData);
    formData.append('type', processingType);
    formData.append('options', JSON.stringify(options));

    return this.post(this.config.endpoints.imageProcessing.process, formData);
  }
}

/**
 * 地图服务 (保持向后兼容)
 */
class MapService extends APIClient {
  async exportMap(mapImageData, coordinates, metadata = {}) {
    const formData = new FormData();
    formData.append('map_image', mapImageData);
    formData.append('coordinates', JSON.stringify(coordinates));
    formData.append('metadata', JSON.stringify(metadata));

    return this.post(this.config.endpoints.map.export, formData);
  }

  async convertCoordinates(coordinates, fromSystem, toSystem) {
    const data = { coordinates, from: fromSystem, to: toSystem };
    return this.post(this.config.endpoints.map.coordinate_convert, data);
  }

  async analyzeTiles(tileData) {
    return this.post(this.config.endpoints.map.tile_analysis, tileData);
  }
}

/**
 * 坐标转换服务 (保持向后兼容)
 */
class CoordinateService extends APIClient {
  constructor(config = {}) {
    super(config);
    this.cache = new Map();
    this.cacheMaxSize = 1000;
    this.cacheTimeout = 300000; // 5分钟
  }

  _getCacheKey(method, params) {
    return `${method}_${JSON.stringify(params)}`;
  }

  _getFromCache(key) {
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.timestamp < this.cacheTimeout) {
      return cached.data;
    }
    return null;
  }

  _setCache(key, data) {
    if (this.cache.size >= this.cacheMaxSize) {
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, { data, timestamp: Date.now() });
  }

  async latLngToTile(lat, lng, zoom, useCache = true) {
    const cacheKey = this._getCacheKey('latLngToTile', { lat, lng, zoom });

    if (useCache) {
      const cached = this._getFromCache(cacheKey);
      if (cached) return { success: true, data: cached, fromCache: true };
    }

    const result = await this.post(this.config.endpoints.coordinate.latlng_to_tile, { lat, lng, zoom });

    if (result.success && useCache) {
      this._setCache(cacheKey, result.data);
    }

    return result;
  }

  async tileToLatLng(x, y, zoom, useCache = true) {
    const cacheKey = this._getCacheKey('tileToLatLng', { x, y, zoom });

    if (useCache) {
      const cached = this._getFromCache(cacheKey);
      if (cached) return { success: true, data: cached, fromCache: true };
    }

    const result = await this.post(this.config.endpoints.coordinate.tile_to_latlng, { x, y, zoom });

    if (result.success && useCache) {
      this._setCache(cacheKey, result.data);
    }

    return result;
  }

  async calculateDistance(point1, point2, useCache = true) {
    const cacheKey = this._getCacheKey('distance', { point1, point2 });

    if (useCache) {
      const cached = this._getFromCache(cacheKey);
      if (cached) return { success: true, data: cached, fromCache: true };
    }

    const result = await this.post(this.config.endpoints.coordinate.distance, { point1, point2 });

    if (result.success && useCache) {
      this._setCache(cacheKey, result.data);
    }

    return result;
  }

  async getAroundTiles(x, y, zoom, radius = 1, useCache = true) {
    const cacheKey = this._getCacheKey('aroundTiles', { x, y, zoom, radius });

    if (useCache) {
      const cached = this._getFromCache(cacheKey);
      if (cached) return { success: true, data: cached, fromCache: true };
    }

    const result = await this.post(this.config.endpoints.coordinate.around_tiles, { x, y, zoom, radius });

    if (result.success && useCache) {
      this._setCache(cacheKey, result.data);
    }

    return result;
  }

  clearCache() {
    this.cache.clear();
    console.log('坐标转换缓存已清理');
  }

  getCacheStats() {
    return {
      size: this.cache.size,
      maxSize: this.cacheMaxSize,
      timeout: this.cacheTimeout
    };
  }
}

/**
 * === 创建全局API实例 ===
 */
window.apiClient = new APIClient();
window.ocrService = new OCRService(); // [REFACTOR-2025] 新增OCR服务
window.mapAPIService = new MapAPIService(); // [REFACTOR-2025] 新增地图服务
window.siamrpnService = new SiamRPNService();
window.imageProcessingService = new ImageProcessingService();
window.mapService = new MapService();
window.coordinateService = new CoordinateService();

// 暴露给全局使用
window.APIClient = APIClient;
window.OCRService = OCRService; // [REFACTOR-2025] 新增
window.MapAPIService = MapAPIService; // [REFACTOR-2025] 新增
window.SiamRPNService = SiamRPNService;
window.ImageProcessingService = ImageProcessingService;
window.MapService = MapService;
window.CoordinateService = CoordinateService;

console.log('✅ [REFACTOR-2025] API通信框架加载完成，可用服务:');
console.log('  - window.apiClient - 通用API客户端');
console.log('  - window.ocrService - OCR图像识别服务 [NEW]');
console.log('  - window.mapAPIService - 地图API服务 [NEW]');
console.log('  - window.siamrpnService - SiamRPN目标跟踪服务');
console.log('  - window.imageProcessingService - 图片处理服务');
console.log('  - window.mapService - 地图服务');
console.log('  - window.coordinateService - 坐标转换服务');

// 导出模块
window.apiModule = {
  APIClient,
  OCRService,
  MapAPIService,
  SiamRPNService,
  ImageProcessingService,
  MapService,
  CoordinateService,
  apiClient: window.apiClient,
  ocrService: window.ocrService,
  mapAPIService: window.mapAPIService,
  siamrpnService: window.siamrpnService,
  imageProcessingService: window.imageProcessingService,
  mapService: window.mapService,
  coordinateService: window.coordinateService
};
