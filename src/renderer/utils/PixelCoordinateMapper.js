/**
 * Enhanced Pixel Coordinate Mapping System
 * Provides accurate conversion between image pixels and geographic coordinates
 * Integrates with existing map and OCR systems for geographic positioning
 */

class PixelCoordinateMapper {
    constructor(options = {}) {
        this.config = {
            // Default tile size in pixels
            tileSize: options.tileSize || 256,

            // Cache settings
            cacheEnabled: options.cacheEnabled !== false,
            cacheMaxSize: options.cacheMaxSize || 1000,
            cacheTimeout: options.cacheTimeout || 300000, // 5 minutes

            // Precision settings
            precision: options.precision || 8, // decimal places for coordinates

            // Multi-resolution support
            maxZoom: options.maxZoom || 20,
            minZoom: options.minZoom || 0,

            // Image mapping settings
            imageBounds: options.imageBounds || null, // { north, south, east, west }
            imageSize: options.imageSize || null, // { width, height }

            // Coordinate system settings
            coordinateSystem: options.coordinateSystem || 'WGS84',

            // Debug settings
            debug: options.debug || false
        };

        // Cache for coordinate conversions
        this.cache = new Map();

        // Performance tracking
        this.metrics = {
            conversions: 0,
            cacheHits: 0,
            cacheMisses: 0,
            errors: 0,
            averageTime: 0
        };

        // Initialize with coordinate service
        this.coordinateService = window.coordinateService || null;

        console.log('🗺️ PixelCoordinateMapper initialized with config:', this.config);
    }

    /**
     * Set image bounds for pixel-to-coordinate mapping
     * @param {Object} bounds - Geographic bounds { north, south, east, west }
     * @param {Object} imageSize - Image dimensions { width, height }
     */
    setImageBounds(bounds, imageSize) {
        if (!bounds || !imageSize) {
            throw new Error('Both bounds and imageSize are required');
        }

        if (typeof bounds.north !== 'number' || typeof bounds.south !== 'number' ||
            typeof bounds.east !== 'number' || typeof bounds.west !== 'number') {
            throw new Error('Invalid bounds format. Required: { north, south, east, west }');
        }

        if (typeof imageSize.width !== 'number' || typeof imageSize.height !== 'number') {
            throw new Error('Invalid imageSize format. Required: { width, height }');
        }

        this.config.imageBounds = bounds;
        this.config.imageSize = imageSize;

        // Calculate pixel-to-degree ratios
        this.pixelToLatRatio = (bounds.north - bounds.south) / imageSize.height;
        this.pixelToLngRatio = (bounds.east - bounds.west) / imageSize.width;

        if (this.config.debug) {
            console.log('📐 Image bounds set:', bounds);
            console.log('📏 Image size set:', imageSize);
            console.log('🔢 Pixel ratios:', {
                latRatio: this.pixelToLatRatio,
                lngRatio: this.pixelToLngRatio
            });
        }
    }

    /**
     * Convert image pixel coordinates to geographic coordinates
     * @param {number} pixelX - X coordinate in image pixels
     * @param {number} pixelY - Y coordinate in image pixels
     * @param {Object} options - Conversion options
     * @returns {Promise<Object>} Geographic coordinates { lat, lng }
     */
    async imagePixelToLatLng(pixelX, pixelY, options = {}) {
        const startTime = Date.now();

        try {
            if (!this.config.imageBounds || !this.config.imageSize) {
                throw new Error('Image bounds not set. Call setImageBounds() first.');
            }

            // Validate input
            if (typeof pixelX !== 'number' || typeof pixelY !== 'number') {
                throw new Error('Invalid pixel coordinates. Must be numbers.');
            }

            // Handle NaN and Infinity
            if (!isFinite(pixelX) || !isFinite(pixelY)) {
                throw new Error('Pixel coordinates must be finite numbers.');
            }

            // Handle negative coordinates (allow but warn)
            if (pixelX < 0 || pixelY < 0) {
                console.warn('⚠️ Negative pixel coordinates detected:', { pixelX, pixelY });
            }

            // Check bounds with tolerance for edge cases
            const tolerance = 1; // 1 pixel tolerance
            if (pixelX > this.config.imageSize.width + tolerance ||
                pixelY > this.config.imageSize.height + tolerance) {
                console.warn('⚠️ Pixel coordinates outside image bounds:', {
                    pixelX,
                    pixelY,
                    imageSize: this.config.imageSize
                });

                // Clamp to bounds if too far outside
                if (options.clampToBounds !== false) {
                    pixelX = Math.max(0, Math.min(pixelX, this.config.imageSize.width));
                    pixelY = Math.max(0, Math.min(pixelY, this.config.imageSize.height));
                    console.log('🔧 Clamped to bounds:', { pixelX, pixelY });
                }
            }

            // Generate cache key
            const cacheKey = `imagePixel_${pixelX}_${pixelY}`;

            // Check cache
            if (this.config.cacheEnabled) {
                const cached = this._getFromCache(cacheKey);
                if (cached) {
                    this.metrics.cacheHits++;
                    return cached;
                }
                this.metrics.cacheMisses++;
            }

            // Convert image pixels to geographic coordinates
            // Note: Image Y coordinates are typically top-down, geo coordinates are bottom-up
            const lng = this.config.imageBounds.west + (pixelX * this.pixelToLngRatio);
            const lat = this.config.imageBounds.north - (pixelY * this.pixelToLatRatio);

            // Validate calculated coordinates
            if (!isFinite(lat) || !isFinite(lng)) {
                throw new Error('Calculated coordinates are not finite numbers');
            }

            // Warn about coordinates outside valid geographic bounds
            if (lat < -90 || lat > 90) {
                console.warn('⚠️ Calculated latitude outside valid range [-90, 90]:', lat);
                if (options.clampCoordinates !== false) {
                    lat = Math.max(-90, Math.min(90, lat));
                    console.log('🔧 Clamped latitude to valid range:', lat);
                }
            }

            if (lng < -180 || lng > 180) {
                console.warn('⚠️ Calculated longitude outside valid range [-180, 180]:', lng);
                if (options.clampCoordinates !== false) {
                    lng = Math.max(-180, Math.min(180, lng));
                    console.log('🔧 Clamped longitude to valid range:', lng);
                }
            }

            const result = {
                lat: this._roundToPrecision(lat),
                lng: this._roundToPrecision(lng),
                metadata: {
                    source: 'imagePixel',
                    pixelX,
                    pixelY,
                    imageSize: this.config.imageSize,
                    imageBounds: this.config.imageBounds,
                    conversionTime: Date.now() - startTime
                }
            };

            // Cache result
            if (this.config.cacheEnabled) {
                this._setCache(cacheKey, result);
            }

            this._updateMetrics(Date.now() - startTime, true);

            if (this.config.debug) {
                console.log('🎯 Image pixel to lat/lng:', { pixelX, pixelY }, '→', result);
            }

            return result;

        } catch (error) {
            this._updateMetrics(Date.now() - startTime, false);
            console.error('❌ Image pixel to lat/lng conversion failed:', error);
            throw error;
        }
    }

    /**
     * Convert geographic coordinates to image pixel coordinates
     * @param {number} lat - Latitude
     * @param {number} lng - Longitude
     * @param {Object} options - Conversion options
     * @returns {Promise<Object>} Image pixel coordinates { pixelX, pixelY }
     */
    async latLngToImagePixel(lat, lng, options = {}) {
        const startTime = Date.now();

        try {
            if (!this.config.imageBounds || !this.config.imageSize) {
                throw new Error('Image bounds not set. Call setImageBounds() first.');
            }

            // Validate input
            if (typeof lat !== 'number' || typeof lng !== 'number') {
                throw new Error('Invalid coordinates. Must be numbers.');
            }

            // Generate cache key
            const cacheKey = `latLng_${lat}_${lng}`;

            // Check cache
            if (this.config.cacheEnabled) {
                const cached = this._getFromCache(cacheKey);
                if (cached) {
                    this.metrics.cacheHits++;
                    return cached;
                }
                this.metrics.cacheMisses++;
            }

            // Check if coordinates are within image bounds
            if (lat < this.config.imageBounds.south || lat > this.config.imageBounds.north ||
                lng < this.config.imageBounds.west || lng > this.config.imageBounds.east) {
                console.warn('⚠️ Coordinates outside image bounds:', { lat, lng });
            }

            // Convert geographic coordinates to image pixels
            const pixelX = (lng - this.config.imageBounds.west) / this.pixelToLngRatio;
            const pixelY = (this.config.imageBounds.north - lat) / this.pixelToLatRatio;

            const result = {
                pixelX: Math.round(pixelX),
                pixelY: Math.round(pixelY),
                metadata: {
                    source: 'latLng',
                    lat,
                    lng,
                    imageSize: this.config.imageSize,
                    imageBounds: this.config.imageBounds,
                    conversionTime: Date.now() - startTime
                }
            };

            // Cache result
            if (this.config.cacheEnabled) {
                this._setCache(cacheKey, result);
            }

            this._updateMetrics(Date.now() - startTime, true);

            if (this.config.debug) {
                console.log('🎯 Lat/lng to image pixel:', { lat, lng }, '→', result);
            }

            return result;

        } catch (error) {
            this._updateMetrics(Date.now() - startTime, false);
            console.error('❌ Lat/lng to image pixel conversion failed:', error);
            throw error;
        }
    }

    /**
     * Convert tile pixel coordinates to geographic coordinates
     * @param {number} tileX - Tile X coordinate
     * @param {number} tileY - Tile Y coordinate
     * @param {number} pixelX - Pixel X within tile
     * @param {number} pixelY - Pixel Y within tile
     * @param {number} zoom - Zoom level
     * @param {Object} options - Conversion options
     * @returns {Promise<Object>} Geographic coordinates
     */
    async tilePixelToLatLng(tileX, tileY, pixelX, pixelY, zoom, options = {}) {
        const startTime = Date.now();

        try {
            // Validate input
            if (!Number.isInteger(tileX) || !Number.isInteger(tileY) ||
                !Number.isInteger(pixelX) || !Number.isInteger(pixelY) ||
                !Number.isInteger(zoom)) {
                throw new Error('All tile parameters must be integers');
            }

            if (zoom < this.config.minZoom || zoom > this.config.maxZoom) {
                throw new Error(`Zoom level ${zoom} out of range [${this.config.minZoom}, ${this.config.maxZoom}]`);
            }

            // Generate cache key
            const cacheKey = `tilePixel_${tileX}_${tileY}_${pixelX}_${pixelY}_${zoom}`;

            // Check cache
            if (this.config.cacheEnabled) {
                const cached = this._getFromCache(cacheKey);
                if (cached) {
                    this.metrics.cacheHits++;
                    return cached;
                }
                this.metrics.cacheMisses++;
            }

            let result;

            // Try to use unified coordinate service if available
            if (this.coordinateService) {
                try {
                    const apiResult = await this.coordinateService.pixelToLatLng(
                        tileX, tileY, pixelX, pixelY, zoom
                    );

                    if (apiResult.success) {
                        result = {
                            ...apiResult.data,
                            metadata: {
                                source: 'coordinateService',
                                tileX, tileY, pixelX, pixelY, zoom,
                                conversionTime: Date.now() - startTime,
                                fromCache: apiResult.fromCache || false
                            }
                        };
                    }
                } catch (error) {
                    console.warn('🔄 Coordinate service failed, using local calculation:', error);
                }
            }

            // Fallback to local calculation
            if (!result) {
                result = this._localTilePixelToLatLng(tileX, tileY, pixelX, pixelY, zoom);
                result.metadata = {
                    source: 'local',
                    tileX, tileY, pixelX, pixelY, zoom,
                    conversionTime: Date.now() - startTime
                };
            }

            // Round to precision
            result.lat = this._roundToPrecision(result.lat);
            result.lng = this._roundToPrecision(result.lng);

            // Cache result
            if (this.config.cacheEnabled) {
                this._setCache(cacheKey, result);
            }

            this._updateMetrics(Date.now() - startTime, true);

            if (this.config.debug) {
                console.log('🎯 Tile pixel to lat/lng:',
                    { tileX, tileY, pixelX, pixelY, zoom }, '→', result);
            }

            return result;

        } catch (error) {
            this._updateMetrics(Date.now() - startTime, false);
            console.error('❌ Tile pixel to lat/lng conversion failed:', error);
            throw error;
        }
    }

    /**
     * Convert geographic coordinates to tile pixel coordinates
     * @param {number} lat - Latitude
     * @param {number} lng - Longitude
     * @param {number} zoom - Zoom level
     * @param {Object} options - Conversion options
     * @returns {Promise<Object>} Tile pixel coordinates
     */
    async latLngToTilePixel(lat, lng, zoom, options = {}) {
        const startTime = Date.now();

        try {
            // Validate input
            if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isInteger(zoom)) {
                throw new Error('Invalid input parameters');
            }

            if (zoom < this.config.minZoom || zoom > this.config.maxZoom) {
                throw new Error(`Zoom level ${zoom} out of range [${this.config.minZoom}, ${this.config.maxZoom}]`);
            }

            // Generate cache key
            const cacheKey = `latLngTile_${lat}_${lng}_${zoom}`;

            // Check cache
            if (this.config.cacheEnabled) {
                const cached = this._getFromCache(cacheKey);
                if (cached) {
                    this.metrics.cacheHits++;
                    return cached;
                }
                this.metrics.cacheMisses++;
            }

            let result;

            // Try to use unified coordinate service if available
            if (this.coordinateService) {
                try {
                    const apiResult = await this.coordinateService.latLngToPixel(lat, lng, zoom);

                    if (apiResult.success) {
                        result = {
                            ...apiResult.data,
                            metadata: {
                                source: 'coordinateService',
                                lat, lng, zoom,
                                conversionTime: Date.now() - startTime,
                                fromCache: apiResult.fromCache || false
                            }
                        };
                    }
                } catch (error) {
                    console.warn('🔄 Coordinate service failed, using local calculation:', error);
                }
            }

            // Fallback to local calculation
            if (!result) {
                result = this._localLatLngToTilePixel(lat, lng, zoom);
                result.metadata = {
                    source: 'local',
                    lat, lng, zoom,
                    conversionTime: Date.now() - startTime
                };
            }

            // Cache result
            if (this.config.cacheEnabled) {
                this._setCache(cacheKey, result);
            }

            this._updateMetrics(Date.now() - startTime, true);

            if (this.config.debug) {
                console.log('🎯 Lat/lng to tile pixel:', { lat, lng, zoom }, '→', result);
            }

            return result;

        } catch (error) {
            this._updateMetrics(Date.now() - startTime, false);
            console.error('❌ Lat/lng to tile pixel conversion failed:', error);
            throw error;
        }
    }

    /**
     * Process OCR results and add geographic coordinates
     * @param {Array} ocrResults - OCR detection results
     * @param {Object} options - Processing options
     * @returns {Promise<Array>} Enhanced OCR results with coordinates
     */
    async processOCRResults(ocrResults, options = {}) {
        const startTime = Date.now();

        try {
            if (!Array.isArray(ocrResults)) {
                throw new Error('OCR results must be an array');
            }

            const enhancedResults = [];

            for (const ocrItem of ocrResults) {
                try {
                    const enhanced = { ...ocrItem };

                    // Process bounding box if available
                    if (ocrItem.bbox || ocrItem.boundingBox) {
                        const bbox = ocrItem.bbox || ocrItem.boundingBox;

                        // Calculate center point of bounding box
                        let centerX, centerY;

                        if (Array.isArray(bbox) && bbox.length >= 4) {
                            // Format: [x, y, width, height] or [x1, y1, x2, y2]
                            if (bbox.length === 4) {
                                if (bbox[2] > bbox[0] && bbox[3] > bbox[1]) {
                                    // [x1, y1, x2, y2] format
                                    centerX = (bbox[0] + bbox[2]) / 2;
                                    centerY = (bbox[1] + bbox[3]) / 2;
                                } else {
                                    // [x, y, width, height] format
                                    centerX = bbox[0] + bbox[2] / 2;
                                    centerY = bbox[1] + bbox[3] / 2;
                                }
                            }
                        } else if (typeof bbox === 'object') {
                            // Object format: { x, y, width, height } or { left, top, right, bottom }
                            if ('width' in bbox && 'height' in bbox) {
                                centerX = bbox.x + bbox.width / 2;
                                centerY = bbox.y + bbox.height / 2;
                            } else if ('right' in bbox && 'bottom' in bbox) {
                                centerX = (bbox.left + bbox.right) / 2;
                                centerY = (bbox.top + bbox.bottom) / 2;
                            }
                        }

                        // Convert to geographic coordinates if center point found
                        if (typeof centerX === 'number' && typeof centerY === 'number') {
                            if (options.useImageBounds && this.config.imageBounds && this.config.imageSize) {
                                // Use image bounds for direct coordinate mapping
                                const coords = await this.imagePixelToLatLng(centerX, centerY);
                                enhanced.geoLocation = {
                                    lat: coords.lat,
                                    lng: coords.lng,
                                    centerPixel: { x: centerX, y: centerY },
                                    source: 'imageBounds'
                                };
                            } else if (options.tileContext) {
                                // Use tile context for coordinate mapping
                                const { tileX, tileY, zoom } = options.tileContext;
                                const coords = await this.tilePixelToLatLng(
                                    tileX, tileY, centerX, centerY, zoom
                                );
                                enhanced.geoLocation = {
                                    lat: coords.lat,
                                    lng: coords.lng,
                                    centerPixel: { x: centerX, y: centerY },
                                    tileContext: options.tileContext,
                                    source: 'tileContext'
                                };
                            }
                        }
                    }

                    // Process point coordinates if available
                    if (ocrItem.point || ocrItem.center) {
                        const point = ocrItem.point || ocrItem.center;

                        if (point.x !== undefined && point.y !== undefined) {
                            if (options.useImageBounds && this.config.imageBounds && this.config.imageSize) {
                                const coords = await this.imagePixelToLatLng(point.x, point.y);
                                enhanced.geoLocation = {
                                    lat: coords.lat,
                                    lng: coords.lng,
                                    centerPixel: point,
                                    source: 'imageBounds'
                                };
                            }
                        }
                    }

                    enhancedResults.push(enhanced);

                } catch (itemError) {
                    console.warn('⚠️ Failed to process OCR item:', itemError, ocrItem);
                    enhancedResults.push(ocrItem); // Add original item if processing fails
                }
            }

            const processingTime = Date.now() - startTime;

            if (this.config.debug) {
                console.log(`🔍 Processed ${ocrResults.length} OCR items in ${processingTime}ms`);
                console.log(`📍 Added coordinates to ${enhancedResults.filter(r => r.geoLocation).length} items`);
            }

            return enhancedResults;

        } catch (error) {
            console.error('❌ OCR processing failed:', error);
            throw error;
        }
    }

    /**
     * Batch convert multiple coordinates
     * @param {Array} coordinates - Array of coordinate objects
     * @param {string} fromType - Source coordinate type
     * @param {string} toType - Target coordinate type
     * @param {Object} options - Conversion options
     * @returns {Promise<Array>} Converted coordinates
     */
    async batchConvert(coordinates, fromType, toType, options = {}) {
        const startTime = Date.now();

        try {
            if (!Array.isArray(coordinates)) {
                throw new Error('Coordinates must be an array');
            }

            const results = [];
            const batchSize = options.batchSize || 100;

            // Process in batches to avoid overwhelming the system
            for (let i = 0; i < coordinates.length; i += batchSize) {
                const batch = coordinates.slice(i, i + batchSize);
                const batchResults = await Promise.all(
                    batch.map(async (coord, index) => {
                        try {
                            return await this._convertSingle(coord, fromType, toType, options);
                        } catch (error) {
                            console.warn(`⚠️ Batch conversion failed for item ${i + index}:`, error);
                            return { error: error.message, originalCoordinate: coord };
                        }
                    })
                );

                results.push(...batchResults);

                // Small delay between batches to prevent overload
                if (i + batchSize < coordinates.length) {
                    await new Promise(resolve => setTimeout(resolve, 10));
                }
            }

            const processingTime = Date.now() - startTime;

            if (this.config.debug) {
                console.log(`🔄 Batch converted ${coordinates.length} coordinates in ${processingTime}ms`);
            }

            return results;

        } catch (error) {
            console.error('❌ Batch conversion failed:', error);
            throw error;
        }
    }

    /**
     * Get resolution information for a zoom level
     * @param {number} zoom - Zoom level
     * @param {number} lat - Reference latitude (optional)
     * @returns {Object} Resolution information
     */
    getResolutionInfo(zoom, lat = 0) {
        const earthCircumference = 40075016.686; // meters at equator
        const tileSize = this.config.tileSize;

        // Calculate resolution at equator
        const resolution = earthCircumference / (tileSize * Math.pow(2, zoom));

        // Adjust for latitude (Web Mercator distortion)
        const latAdjustedResolution = resolution * Math.cos(lat * Math.PI / 180);

        return {
            zoom,
            resolution: resolution,
            latAdjustedResolution: latAdjustedResolution,
            metersPerPixel: latAdjustedResolution,
            tilesPerLevel: Math.pow(2, zoom),
            totalTiles: Math.pow(4, zoom),
            scale: `1:${Math.round(latAdjustedResolution * 96 / 0.0254)}`
        };
    }

    /**
     * Calculate optimal zoom level for given area
     * @param {Object} bounds - Geographic bounds
     * @param {Object} containerSize - Container dimensions
     * @returns {number} Optimal zoom level
     */
    calculateOptimalZoom(bounds, containerSize) {
        const { north, south, east, west } = bounds;
        const { width, height } = containerSize;

        // Calculate required resolution
        const latExtent = Math.abs(north - south);
        const lngExtent = Math.abs(east - west);

        const latResolution = latExtent / height;
        const lngResolution = lngExtent / width;

        // Use the larger resolution requirement
        const requiredResolution = Math.max(latResolution, lngResolution);

        // Calculate zoom level from resolution
        const earthCircumference = 40075016.686;
        const tileSize = this.config.tileSize;

        const zoom = Math.log2(earthCircumference / (requiredResolution * tileSize));

        // Clamp to valid range
        return Math.max(this.config.minZoom,
               Math.min(this.config.maxZoom, Math.floor(zoom)));
    }

    // Private helper methods

    _localTilePixelToLatLng(tileX, tileY, pixelX, pixelY, zoom) {
        const n = Math.pow(2, zoom);
        const exactTileX = tileX + (pixelX / this.config.tileSize);
        const exactTileY = tileY + (pixelY / this.config.tileSize);

        const lng = (exactTileX / n) * 360 - 180;
        const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * exactTileY / n)));
        const lat = latRad * 180 / Math.PI;

        return { lat, lng };
    }

    _localLatLngToTilePixel(lat, lng, zoom) {
        const n = Math.pow(2, zoom);
        const tileSize = this.config.tileSize;

        const tileX = (lng + 180) / 360 * n;
        const latRad = lat * Math.PI / 180;
        const tileY = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n;

        const pixelX = Math.floor((tileX - Math.floor(tileX)) * tileSize);
        const pixelY = Math.floor((tileY - Math.floor(tileY)) * tileSize);

        return {
            tileX: Math.floor(tileX),
            tileY: Math.floor(tileY),
            pixelX,
            pixelY,
            zoom
        };
    }

    async _convertSingle(coord, fromType, toType, options) {
        switch (`${fromType}_to_${toType}`) {
            case 'imagePixel_to_latlng':
                return await this.imagePixelToLatLng(coord.x, coord.y, options);
            case 'latlng_to_imagePixel':
                return await this.latLngToImagePixel(coord.lat, coord.lng, options);
            case 'tilePixel_to_latlng':
                return await this.tilePixelToLatLng(
                    coord.tileX, coord.tileY, coord.pixelX, coord.pixelY, coord.zoom, options
                );
            case 'latlng_to_tilePixel':
                return await this.latLngToTilePixel(coord.lat, coord.lng, coord.zoom, options);
            default:
                throw new Error(`Unsupported conversion: ${fromType} -> ${toType}`);
        }
    }

    _getCacheKey(method, params) {
        return `${method}_${JSON.stringify(params)}`;
    }

    _getFromCache(key) {
        const cached = this.cache.get(key);
        if (cached && Date.now() - cached.timestamp < this.config.cacheTimeout) {
            return cached.data;
        }
        return null;
    }

    _setCache(key, data) {
        if (this.cache.size >= this.config.cacheMaxSize) {
            const oldestKey = this.cache.keys().next().value;
            this.cache.delete(oldestKey);
        }
        this.cache.set(key, {
            data,
            timestamp: Date.now()
        });
    }

    _roundToPrecision(value) {
        return Math.round(value * Math.pow(10, this.config.precision)) / Math.pow(10, this.config.precision);
    }

    _updateMetrics(duration, success) {
        this.metrics.conversions++;
        if (success) {
            // Update average time
            const count = this.metrics.conversions;
            this.metrics.averageTime = ((this.metrics.averageTime * (count - 1)) + duration) / count;
        } else {
            this.metrics.errors++;
        }
    }

    // Public utility methods

    /**
     * Clear the coordinate conversion cache
     */
    clearCache() {
        this.cache.clear();
        console.log('🗑️ Pixel coordinate mapper cache cleared');
    }

    /**
     * Get performance metrics
     * @returns {Object} Performance metrics
     */
    getMetrics() {
        const cacheTotal = this.metrics.cacheHits + this.metrics.cacheMisses;
        return {
            ...this.metrics,
            cacheHitRate: cacheTotal > 0 ? this.metrics.cacheHits / cacheTotal : 0,
            successRate: this.metrics.conversions > 0 ?
                (this.metrics.conversions - this.metrics.errors) / this.metrics.conversions : 0
        };
    }

    /**
     * Update configuration
     * @param {Object} newConfig - New configuration options
     */
    updateConfig(newConfig) {
        this.config = { ...this.config, ...newConfig };
        console.log('⚙️ Pixel coordinate mapper config updated:', newConfig);
    }

    /**
     * Validate coordinate bounds
     * @param {Object} bounds - Bounds to validate
     * @returns {boolean} Whether bounds are valid
     */
    validateBounds(bounds) {
        if (!bounds || typeof bounds !== 'object') return false;

        const { north, south, east, west } = bounds;

        return typeof north === 'number' && typeof south === 'number' &&
               typeof east === 'number' && typeof west === 'number' &&
               north > south && east > west &&
               north <= 90 && south >= -90 &&
               east <= 180 && west >= -180;
    }

    /**
     * Comprehensive error recovery for edge cases
     * @param {Object} params - Parameters that caused error
     * @param {Error} error - Original error
     * @param {Object} options - Recovery options
     * @returns {Object|null} Recovered result or null
     */
    attemptErrorRecovery(params, error, options = {}) {
        console.warn('🔧 Attempting error recovery for:', { params, error: error.message });

        try {
            // Try to fix common issues
            if (params.pixelX !== undefined && params.pixelY !== undefined) {
                // Fix pixel coordinate issues
                let { pixelX, pixelY } = params;

                // Handle string numbers
                if (typeof pixelX === 'string') pixelX = parseFloat(pixelX);
                if (typeof pixelY === 'string') pixelY = parseFloat(pixelY);

                // Handle NaN by providing defaults
                if (isNaN(pixelX)) pixelX = 0;
                if (isNaN(pixelY)) pixelY = 0;

                // Ensure bounds are set
                if (!this.config.imageBounds || !this.config.imageSize) {
                    console.warn('No image bounds set, using default bounds for recovery');
                    this.setImageBounds(
                        { north: 90, south: -90, east: 180, west: -180 },
                        { width: 1024, height: 768 }
                    );
                }

                // Try conversion with fixed parameters
                const lng = this.config.imageBounds.west + (pixelX * this.pixelToLngRatio);
                const lat = this.config.imageBounds.north - (pixelY * this.pixelToLatRatio);

                if (isFinite(lat) && isFinite(lng)) {
                    console.log('✅ Error recovery successful');
                    return {
                        lat: this._roundToPrecision(Math.max(-90, Math.min(90, lat))),
                        lng: this._roundToPrecision(Math.max(-180, Math.min(180, lng))),
                        recovered: true,
                        originalError: error.message
                    };
                }
            }

            if (params.lat !== undefined && params.lng !== undefined) {
                // Fix coordinate issues
                let { lat, lng } = params;

                // Handle string numbers
                if (typeof lat === 'string') lat = parseFloat(lat);
                if (typeof lng === 'string') lng = parseFloat(lng);

                // Handle NaN by providing center coordinates
                if (isNaN(lat)) lat = 0;
                if (isNaN(lng)) lng = 0;

                // Clamp to valid ranges
                lat = Math.max(-90, Math.min(90, lat));
                lng = Math.max(-180, Math.min(180, lng));

                if (this.config.imageBounds && this.config.imageSize) {
                    const pixelX = (lng - this.config.imageBounds.west) / this.pixelToLngRatio;
                    const pixelY = (this.config.imageBounds.north - lat) / this.pixelToLatRatio;

                    if (isFinite(pixelX) && isFinite(pixelY)) {
                        console.log('✅ Error recovery successful');
                        return {
                            pixelX: Math.round(Math.max(0, Math.min(this.config.imageSize.width, pixelX))),
                            pixelY: Math.round(Math.max(0, Math.min(this.config.imageSize.height, pixelY))),
                            recovered: true,
                            originalError: error.message
                        };
                    }
                }
            }

        } catch (recoveryError) {
            console.error('❌ Error recovery failed:', recoveryError);
        }

        console.warn('⚠️ Error recovery unsuccessful');
        return null;
    }
}

// Export for global use
window.PixelCoordinateMapper = PixelCoordinateMapper;

// Create global instance
window.pixelMapper = new PixelCoordinateMapper({
    debug: window.location.search.includes('debug=true')
});

console.log('📍 PixelCoordinateMapper loaded and ready');
console.log('🌍 Global instance available as window.pixelMapper');

// Export module
window.pixelMappingModule = {
    PixelCoordinateMapper,
    pixelMapper: window.pixelMapper
};