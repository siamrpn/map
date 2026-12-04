/**
 * Leaflet Integration for Enhanced Pixel Coordinate Mapping
 * Extends existing map functionality with comprehensive pixel mapping features
 */

class LeafletPixelIntegration {
    constructor(mapInstance, options = {}) {
        this.map = mapInstance;
        this.pixelMapper = window.pixelMapper || new PixelCoordinateMapper();

        this.config = {
            // OCR integration settings
            ocrEnabled: options.ocrEnabled !== false,
            ocrDisplayMarkers: options.ocrDisplayMarkers !== false,

            // Image overlay settings
            imageOverlayEnabled: options.imageOverlayEnabled !== false,
            imageOpacity: options.imageOpacity || 0.7,

            // Coordinate display settings
            showCoordinateTooltips: options.showCoordinateTooltips !== false,
            coordinateFormat: options.coordinateFormat || 'decimal', // 'decimal' or 'dms'

            // Multi-resolution settings
            adaptiveZoom: options.adaptiveZoom !== false,
            zoomThreshold: options.zoomThreshold || 0.5,

            // Performance settings
            updateThrottleMs: options.updateThrottleMs || 100,
            maxMarkers: options.maxMarkers || 1000,

            // Debug settings
            debug: options.debug || false
        };

        // State management
        this.state = {
            imageOverlay: null,
            imageBounds: null,
            imageSize: null,
            ocrMarkers: [],
            coordinateMarkers: [],
            isImageMappingActive: false,
            currentZoom: this.map.getZoom()
        };

        // Event handlers
        this.eventHandlers = new Map();

        // Performance tracking
        this.performance = {
            lastUpdate: Date.now(),
            updateCount: 0,
            averageUpdateTime: 0
        };

        this.initialize();
        console.log('🗺️ LeafletPixelIntegration initialized with map:', this.map);
    }

    /**
     * Initialize the integration with the Leaflet map
     */
    initialize() {
        if (!this.map) {
            throw new Error('Map instance is required');
        }

        // Setup event listeners
        this.setupMapEvents();

        // Add custom controls
        this.addCustomControls();

        // Initialize coordinate display
        this.initializeCoordinateDisplay();

        console.log('✅ Leaflet pixel integration initialized');
    }

    /**
     * Setup map event listeners
     */
    setupMapEvents() {
        // Zoom change handler
        const zoomHandler = this.throttle(() => {
            this.handleZoomChange();
        }, this.config.updateThrottleMs);

        this.map.on('zoomend', zoomHandler);
        this.eventHandlers.set('zoomend', zoomHandler);

        // Mouse move handler for coordinate display
        if (this.config.showCoordinateTooltips) {
            const mouseMoveHandler = this.throttle((e) => {
                this.updateCoordinateDisplay(e);
            }, this.config.updateThrottleMs);

            this.map.on('mousemove', mouseMoveHandler);
            this.eventHandlers.set('mousemove', mouseMoveHandler);
        }

        // Click handler for coordinate conversion
        const clickHandler = (e) => {
            this.handleMapClick(e);
        };

        this.map.on('click', clickHandler);
        this.eventHandlers.set('click', clickHandler);

        console.log('📡 Map event listeners setup complete');
    }

    /**
     * Add custom controls to the map
     */
    addCustomControls() {
        // Pixel coordinate control
        const PixelCoordinateControl = L.Control.extend({
            onAdd: (map) => {
                const container = L.DomUtil.create('div', 'pixel-coordinate-control');
                container.innerHTML = `
                    <div class="pixel-control-content">
                        <button id="toggle-pixel-mapping" title="Toggle Pixel Mapping">
                            📍 Pixel Mapping
                        </button>
                        <button id="clear-pixel-markers" title="Clear All Markers">
                            🗑️ Clear
                        </button>
                        <div id="coordinate-display" class="coordinate-display">
                            <span id="current-coordinates">Click to get coordinates</span>
                        </div>
                    </div>
                `;

                // Prevent map events when interacting with control
                L.DomEvent.disableClickPropagation(container);
                L.DomEvent.disableScrollPropagation(container);

                // Setup button handlers
                this.setupControlHandlers(container);

                return container;
            }
        });

        this.pixelControl = new PixelCoordinateControl({ position: 'topright' });
        this.pixelControl.addTo(this.map);

        console.log('🎛️ Custom controls added to map');
    }

    /**
     * Setup control button handlers
     */
    setupControlHandlers(container) {
        // Toggle pixel mapping button
        const toggleButton = container.querySelector('#toggle-pixel-mapping');
        if (toggleButton) {
            toggleButton.addEventListener('click', () => {
                this.togglePixelMapping();
            });
        }

        // Clear markers button
        const clearButton = container.querySelector('#clear-pixel-markers');
        if (clearButton) {
            clearButton.addEventListener('click', () => {
                this.clearAllMarkers();
            });
        }
    }

    /**
     * Initialize coordinate display
     */
    initializeCoordinateDisplay() {
        // Create coordinate display container if it doesn't exist
        if (!document.querySelector('#coordinate-display-panel')) {
            const panel = document.createElement('div');
            panel.id = 'coordinate-display-panel';
            panel.className = 'coordinate-display-panel';
            panel.innerHTML = `
                <div class="panel-header">
                    <h4>Coordinate Information</h4>
                    <button id="close-coord-panel">×</button>
                </div>
                <div class="panel-content">
                    <div class="coord-row">
                        <label>Mouse Position:</label>
                        <span id="mouse-coordinates">-</span>
                    </div>
                    <div class="coord-row">
                        <label>Image Pixel:</label>
                        <span id="image-pixel-coordinates">-</span>
                    </div>
                    <div class="coord-row">
                        <label>Tile Info:</label>
                        <span id="tile-coordinates">-</span>
                    </div>
                    <div class="coord-row">
                        <label>Resolution:</label>
                        <span id="resolution-info">-</span>
                    </div>
                </div>
            `;

            document.body.appendChild(panel);

            // Setup close button
            const closeButton = panel.querySelector('#close-coord-panel');
            if (closeButton) {
                closeButton.addEventListener('click', () => {
                    panel.style.display = 'none';
                });
            }
        }
    }

    /**
     * Setup image overlay for pixel mapping
     * @param {string|HTMLImageElement} imageSource - Image source or element
     * @param {Object} bounds - Geographic bounds { north, south, east, west }
     * @param {Object} options - Overlay options
     */
    async setupImageOverlay(imageSource, bounds, options = {}) {
        try {
            // Validate bounds
            if (!this.pixelMapper.validateBounds(bounds)) {
                throw new Error('Invalid image bounds provided');
            }

            // Remove existing overlay
            if (this.state.imageOverlay) {
                this.map.removeLayer(this.state.imageOverlay);
            }

            // Get image dimensions
            let imageSize;
            if (typeof imageSource === 'string') {
                imageSize = await this.getImageDimensions(imageSource);
            } else if (imageSource instanceof HTMLImageElement) {
                imageSize = {
                    width: imageSource.naturalWidth,
                    height: imageSource.naturalHeight
                };
            } else {
                throw new Error('Invalid image source');
            }

            // Setup pixel mapper with image bounds
            this.pixelMapper.setImageBounds(bounds, imageSize);

            // Create Leaflet image overlay
            const leafletBounds = [
                [bounds.south, bounds.west],
                [bounds.north, bounds.east]
            ];

            this.state.imageOverlay = L.imageOverlay(imageSource, leafletBounds, {
                opacity: options.opacity || this.config.imageOpacity,
                interactive: options.interactive !== false,
                crossOrigin: options.crossOrigin || 'anonymous'
            });

            this.state.imageOverlay.addTo(this.map);

            // Store state
            this.state.imageBounds = bounds;
            this.state.imageSize = imageSize;
            this.state.isImageMappingActive = true;

            // Fit map to image bounds if requested
            if (options.fitBounds !== false) {
                this.map.fitBounds(leafletBounds, {
                    padding: options.padding || [20, 20]
                });
            }

            // Setup image overlay events
            this.setupImageOverlayEvents();

            console.log('🖼️ Image overlay setup complete:', {
                bounds,
                imageSize,
                overlayBounds: leafletBounds
            });

            return {
                overlay: this.state.imageOverlay,
                bounds: leafletBounds,
                imageSize
            };

        } catch (error) {
            console.error('❌ Failed to setup image overlay:', error);
            throw error;
        }
    }

    /**
     * Process and display OCR results on the map
     * @param {Array} ocrResults - OCR detection results
     * @param {Object} options - Display options
     */
    async processAndDisplayOCR(ocrResults, options = {}) {
        try {
            if (!this.config.ocrEnabled) {
                console.warn('⚠️ OCR integration is disabled');
                return [];
            }

            const startTime = Date.now();

            // Process OCR results with pixel mapper
            const processOptions = {
                useImageBounds: this.state.isImageMappingActive,
                tileContext: options.tileContext
            };

            const enhancedResults = await this.pixelMapper.processOCRResults(ocrResults, processOptions);

            // Display markers for results with coordinates
            if (this.config.ocrDisplayMarkers) {
                await this.displayOCRMarkers(enhancedResults, options);
            }

            const processingTime = Date.now() - startTime;
            console.log(`🔍 Processed ${ocrResults.length} OCR results in ${processingTime}ms`);

            return enhancedResults;

        } catch (error) {
            console.error('❌ OCR processing and display failed:', error);
            throw error;
        }
    }

    /**
     * Display OCR results as markers on the map
     * @param {Array} ocrResults - Enhanced OCR results
     * @param {Object} options - Display options
     */
    async displayOCRMarkers(ocrResults, options = {}) {
        try {
            const markerOptions = {
                color: options.markerColor || '#FF6B6B',
                radius: options.markerRadius || 8,
                fillOpacity: options.fillOpacity || 0.7,
                showPopup: options.showPopup !== false,
                showTooltip: options.showTooltip !== false
            };

            for (const result of ocrResults) {
                if (result.geoLocation) {
                    const { lat, lng } = result.geoLocation;

                    // Create marker
                    const marker = L.circleMarker([lat, lng], {
                        color: markerOptions.color,
                        radius: markerOptions.radius,
                        fillOpacity: markerOptions.fillOpacity,
                        className: 'ocr-marker'
                    });

                    // Add popup with OCR information
                    if (markerOptions.showPopup && result.text) {
                        const popupContent = this.createOCRPopupContent(result);
                        marker.bindPopup(popupContent);
                    }

                    // Add tooltip
                    if (markerOptions.showTooltip && result.text) {
                        marker.bindTooltip(result.text, {
                            permanent: false,
                            direction: 'top'
                        });
                    }

                    marker.addTo(this.map);
                    this.state.ocrMarkers.push(marker);

                    // Limit number of markers for performance
                    if (this.state.ocrMarkers.length > this.config.maxMarkers) {
                        const oldMarker = this.state.ocrMarkers.shift();
                        this.map.removeLayer(oldMarker);
                    }
                }
            }

            console.log(`📍 Displayed ${this.state.ocrMarkers.length} OCR markers`);

        } catch (error) {
            console.error('❌ Failed to display OCR markers:', error);
        }
    }

    /**
     * Create popup content for OCR markers
     * @param {Object} ocrResult - OCR result with geo location
     * @returns {string} HTML content for popup
     */
    createOCRPopupContent(ocrResult) {
        const { text, confidence, geoLocation } = ocrResult;

        return `
            <div class="ocr-popup">
                <div class="ocr-text">
                    <strong>Text:</strong> ${text || 'N/A'}
                </div>
                ${confidence ? `<div class="ocr-confidence">
                    <strong>Confidence:</strong> ${Math.round(confidence * 100)}%
                </div>` : ''}
                <div class="ocr-coordinates">
                    <strong>Location:</strong><br>
                    Lat: ${geoLocation.lat.toFixed(6)}<br>
                    Lng: ${geoLocation.lng.toFixed(6)}
                </div>
                <div class="ocr-source">
                    <strong>Source:</strong> ${geoLocation.source}
                </div>
                ${geoLocation.centerPixel ? `<div class="ocr-pixel">
                    <strong>Pixel:</strong> ${geoLocation.centerPixel.x}, ${geoLocation.centerPixel.y}
                </div>` : ''}
            </div>
        `;
    }

    /**
     * Handle zoom changes and adapt resolution
     */
    handleZoomChange() {
        const newZoom = this.map.getZoom();
        const zoomDiff = Math.abs(newZoom - this.state.currentZoom);

        if (zoomDiff >= this.config.zoomThreshold) {
            this.state.currentZoom = newZoom;

            // Update resolution info display
            this.updateResolutionDisplay();

            // Adapt marker sizes if needed
            if (this.config.adaptiveZoom) {
                this.adaptMarkersToZoom(newZoom);
            }

            if (this.config.debug) {
                console.log(`🔍 Zoom changed to ${newZoom}, resolution updated`);
            }
        }
    }

    /**
     * Update coordinate display on mouse move
     * @param {Object} e - Leaflet mouse event
     */
    async updateCoordinateDisplay(e) {
        try {
            const { lat, lng } = e.latlng;
            const zoom = this.map.getZoom();

            // Update mouse coordinates
            const mouseCoordElement = document.querySelector('#mouse-coordinates');
            if (mouseCoordElement) {
                const coordStr = this.formatCoordinates(lat, lng);
                mouseCoordElement.textContent = coordStr;
            }

            // Update tile information
            const tileCoordElement = document.querySelector('#tile-coordinates');
            if (tileCoordElement) {
                const tileInfo = await this.getTileInfo(lat, lng, zoom);
                tileCoordElement.textContent = tileInfo;
            }

            // Update image pixel coordinates if image mapping is active
            if (this.state.isImageMappingActive) {
                const imagePixelElement = document.querySelector('#image-pixel-coordinates');
                if (imagePixelElement) {
                    try {
                        const pixelCoords = await this.pixelMapper.latLngToImagePixel(lat, lng);
                        imagePixelElement.textContent = `${pixelCoords.pixelX}, ${pixelCoords.pixelY}`;
                    } catch (error) {
                        imagePixelElement.textContent = 'Outside bounds';
                    }
                }
            }

        } catch (error) {
            if (this.config.debug) {
                console.warn('⚠️ Failed to update coordinate display:', error);
            }
        }
    }

    /**
     * Handle map click events
     * @param {Object} e - Leaflet click event
     */
    async handleMapClick(e) {
        try {
            const { lat, lng } = e.latlng;
            const zoom = this.map.getZoom();

            // Create coordinate marker
            const marker = L.circleMarker([lat, lng], {
                color: '#4CAF50',
                radius: 6,
                fillOpacity: 0.8,
                className: 'coordinate-marker'
            });

            // Get comprehensive coordinate information
            const coordInfo = await this.getComprehensiveCoordinateInfo(lat, lng, zoom);

            // Create detailed popup
            const popupContent = this.createCoordinatePopupContent(coordInfo);
            marker.bindPopup(popupContent).openPopup();

            marker.addTo(this.map);
            this.state.coordinateMarkers.push(marker);

            // Limit number of coordinate markers
            if (this.state.coordinateMarkers.length > 20) {
                const oldMarker = this.state.coordinateMarkers.shift();
                this.map.removeLayer(oldMarker);
            }

            console.log('📍 Coordinate marker added:', { lat, lng, zoom });

        } catch (error) {
            console.error('❌ Failed to handle map click:', error);
        }
    }

    /**
     * Get comprehensive coordinate information
     * @param {number} lat - Latitude
     * @param {number} lng - Longitude
     * @param {number} zoom - Zoom level
     * @returns {Promise<Object>} Coordinate information
     */
    async getComprehensiveCoordinateInfo(lat, lng, zoom) {
        const info = {
            latlng: { lat, lng },
            zoom,
            timestamp: new Date().toISOString()
        };

        try {
            // Get tile pixel coordinates
            const tilePixel = await this.pixelMapper.latLngToTilePixel(lat, lng, zoom);
            info.tilePixel = tilePixel;

            // Get image pixel coordinates if available
            if (this.state.isImageMappingActive) {
                try {
                    const imagePixel = await this.pixelMapper.latLngToImagePixel(lat, lng);
                    info.imagePixel = imagePixel;
                } catch (error) {
                    info.imagePixel = { error: 'Outside image bounds' };
                }
            }

            // Get resolution information
            info.resolution = this.pixelMapper.getResolutionInfo(zoom, lat);

            // Get additional map information
            info.mapInfo = {
                bounds: this.map.getBounds(),
                center: this.map.getCenter(),
                zoom: this.map.getZoom(),
                maxZoom: this.map.getMaxZoom(),
                minZoom: this.map.getMinZoom()
            };

        } catch (error) {
            info.error = error.message;
        }

        return info;
    }

    /**
     * Create popup content for coordinate information
     * @param {Object} coordInfo - Coordinate information
     * @returns {string} HTML content for popup
     */
    createCoordinatePopupContent(coordInfo) {
        const { latlng, zoom, tilePixel, imagePixel, resolution } = coordInfo;

        return `
            <div class="coordinate-popup">
                <div class="coord-section">
                    <h4>Geographic Coordinates</h4>
                    <div>Lat: ${latlng.lat.toFixed(8)}</div>
                    <div>Lng: ${latlng.lng.toFixed(8)}</div>
                    <div>Zoom: ${zoom}</div>
                </div>

                ${tilePixel ? `<div class="coord-section">
                    <h4>Tile Information</h4>
                    <div>Tile: ${tilePixel.tileX}, ${tilePixel.tileY}</div>
                    <div>Pixel: ${tilePixel.pixelX}, ${tilePixel.pixelY}</div>
                </div>` : ''}

                ${imagePixel && !imagePixel.error ? `<div class="coord-section">
                    <h4>Image Pixel</h4>
                    <div>X: ${imagePixel.pixelX}</div>
                    <div>Y: ${imagePixel.pixelY}</div>
                </div>` : ''}

                ${resolution ? `<div class="coord-section">
                    <h4>Resolution</h4>
                    <div>Meters/Pixel: ${resolution.metersPerPixel.toFixed(2)}</div>
                    <div>Scale: ${resolution.scale}</div>
                </div>` : ''}

                <div class="coord-actions">
                    <button onclick="navigator.clipboard.writeText('${latlng.lat},${latlng.lng}')">
                        Copy Coordinates
                    </button>
                </div>
            </div>
        `;
    }

    /**
     * Toggle pixel mapping mode
     */
    togglePixelMapping() {
        this.state.isImageMappingActive = !this.state.isImageMappingActive;

        const toggleButton = document.querySelector('#toggle-pixel-mapping');
        if (toggleButton) {
            toggleButton.textContent = this.state.isImageMappingActive ?
                '📍 Mapping ON' : '📍 Mapping OFF';
            toggleButton.style.backgroundColor = this.state.isImageMappingActive ?
                '#4CAF50' : '#f44336';
        }

        // Show/hide coordinate display panel
        const panel = document.querySelector('#coordinate-display-panel');
        if (panel) {
            panel.style.display = this.state.isImageMappingActive ? 'block' : 'none';
        }

        console.log(`🔄 Pixel mapping ${this.state.isImageMappingActive ? 'enabled' : 'disabled'}`);
    }

    /**
     * Clear all markers from the map
     */
    clearAllMarkers() {
        // Clear OCR markers
        this.state.ocrMarkers.forEach(marker => {
            this.map.removeLayer(marker);
        });
        this.state.ocrMarkers = [];

        // Clear coordinate markers
        this.state.coordinateMarkers.forEach(marker => {
            this.map.removeLayer(marker);
        });
        this.state.coordinateMarkers = [];

        console.log('🗑️ All markers cleared from map');
    }

    // Utility methods

    formatCoordinates(lat, lng) {
        if (this.config.coordinateFormat === 'dms') {
            return this.toDMS(lat, lng);
        } else {
            return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
        }
    }

    toDMS(lat, lng) {
        const latDMS = this.convertToDMS(lat, lat >= 0 ? 'N' : 'S');
        const lngDMS = this.convertToDMS(lng, lng >= 0 ? 'E' : 'W');
        return `${latDMS}, ${lngDMS}`;
    }

    convertToDMS(coordinate, direction) {
        const absolute = Math.abs(coordinate);
        const degrees = Math.floor(absolute);
        const minutesFloat = (absolute - degrees) * 60;
        const minutes = Math.floor(minutesFloat);
        const seconds = (minutesFloat - minutes) * 60;
        return `${degrees}°${minutes}'${seconds.toFixed(2)}"${direction}`;
    }

    async getTileInfo(lat, lng, zoom) {
        try {
            const tileCoords = await this.pixelMapper.latLngToTilePixel(lat, lng, zoom);
            return `${tileCoords.tileX}/${tileCoords.tileY}/${zoom}`;
        } catch (error) {
            return 'Error';
        }
    }

    updateResolutionDisplay() {
        const resolutionElement = document.querySelector('#resolution-info');
        if (resolutionElement) {
            const center = this.map.getCenter();
            const resolution = this.pixelMapper.getResolutionInfo(this.state.currentZoom, center.lat);
            resolutionElement.textContent = `${resolution.metersPerPixel.toFixed(2)} m/px`;
        }
    }

    adaptMarkersToZoom(zoom) {
        const baseRadius = 8;
        const scaleFactor = Math.max(0.5, Math.min(2, zoom / 12));
        const newRadius = baseRadius * scaleFactor;

        this.state.ocrMarkers.forEach(marker => {
            if (marker.setRadius) {
                marker.setRadius(newRadius);
            }
        });
    }

    async getImageDimensions(imageSrc) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                resolve({
                    width: img.naturalWidth,
                    height: img.naturalHeight
                });
            };
            img.onerror = reject;
            img.src = imageSrc;
        });
    }

    setupImageOverlayEvents() {
        if (this.state.imageOverlay) {
            this.state.imageOverlay.on('click', (e) => {
                console.log('🖼️ Image overlay clicked:', e.latlng);
            });
        }
    }

    throttle(func, delay) {
        let timeoutId;
        let lastExecTime = 0;

        return function (...args) {
            const currentTime = Date.now();

            if (currentTime - lastExecTime > delay) {
                func.apply(this, args);
                lastExecTime = currentTime;
            } else {
                clearTimeout(timeoutId);
                timeoutId = setTimeout(() => {
                    func.apply(this, args);
                    lastExecTime = Date.now();
                }, delay - (currentTime - lastExecTime));
            }
        };
    }

    // Public API methods

    /**
     * Get current state of the integration
     * @returns {Object} Current state
     */
    getState() {
        return { ...this.state };
    }

    /**
     * Get performance metrics
     * @returns {Object} Performance metrics
     */
    getPerformanceMetrics() {
        return {
            ...this.performance,
            pixelMapperMetrics: this.pixelMapper.getMetrics()
        };
    }

    /**
     * Update configuration
     * @param {Object} newConfig - New configuration options
     */
    updateConfig(newConfig) {
        this.config = { ...this.config, ...newConfig };
        console.log('⚙️ Leaflet integration config updated:', newConfig);
    }

    /**
     * Cleanup and remove all event listeners
     */
    destroy() {
        // Remove event listeners
        this.eventHandlers.forEach((handler, event) => {
            this.map.off(event, handler);
        });
        this.eventHandlers.clear();

        // Remove controls
        if (this.pixelControl) {
            this.map.removeControl(this.pixelControl);
        }

        // Clear markers
        this.clearAllMarkers();

        // Remove image overlay
        if (this.state.imageOverlay) {
            this.map.removeLayer(this.state.imageOverlay);
        }

        console.log('🧹 Leaflet pixel integration destroyed');
    }
}

// Export for global use
window.LeafletPixelIntegration = LeafletPixelIntegration;

console.log('🗺️ LeafletPixelIntegration loaded and ready');

// Auto-initialize with existing map if available
if (window.mapInstance) {
    window.leafletPixelIntegration = new LeafletPixelIntegration(window.mapInstance);
    console.log('🔗 Auto-initialized with existing map instance');
}

// Export module
window.leafletPixelModule = {
    LeafletPixelIntegration,
    integration: window.leafletPixelIntegration
};