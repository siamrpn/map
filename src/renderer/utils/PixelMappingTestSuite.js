/**
 * Comprehensive Test Suite for Pixel Coordinate Mapping System
 * Tests accuracy and integration with existing coordinate systems
 */

class PixelMappingTestSuite {
    constructor() {
        this.testResults = [];
        this.pixelMapper = window.pixelMapper;
        this.mapInstance = window.mapInstance;
        this.leafletIntegration = window.leafletPixelIntegration;

        // Test data sets
        this.testCases = {
            // Beijing area for testing
            beijingBounds: {
                north: 40.0,
                south: 39.8,
                east: 116.5,
                west: 116.3
            },
            beijingImageSize: {
                width: 1024,
                height: 768
            },

            // Test coordinates within Beijing
            testCoordinates: [
                { lat: 39.9085, lng: 116.3975, name: 'Forbidden City' },
                { lat: 39.9061, lng: 116.3917, name: 'Tiananmen Square' },
                { lat: 39.9163, lng: 116.3971, name: 'Beihai Park' },
                { lat: 39.8955, lng: 116.4014, name: 'Temple of Heaven' }
            ],

            // Test pixels within image bounds
            testPixels: [
                { x: 512, y: 384, name: 'Center' },
                { x: 0, y: 0, name: 'Top-left' },
                { x: 1024, y: 768, name: 'Bottom-right' },
                { x: 256, y: 192, name: 'Quarter point' }
            ],

            // Test zoom levels
            testZooms: [8, 10, 12, 15, 18],

            // Test tile coordinates
            testTiles: [
                { tileX: 103, tileY: 49, pixelX: 128, pixelY: 128, zoom: 10 },
                { tileX: 206, tileY: 99, pixelX: 64, pixelY: 192, zoom: 11 },
                { tileX: 1651, tileY: 794, pixelX: 32, pixelY: 64, zoom: 14 }
            ]
        };

        console.log('🧪 PixelMappingTestSuite initialized');
    }

    /**
     * Run all tests and generate comprehensive report
     */
    async runAllTests() {
        console.log('🚀 Starting comprehensive pixel mapping tests...');
        const startTime = Date.now();

        try {
            // Basic functionality tests
            await this.testBasicPixelMapping();
            await this.testTilePixelMapping();
            await this.testCoordinateConversions();

            // Accuracy tests
            await this.testRoundTripAccuracy();
            await this.testMultiResolutionSupport();

            // Integration tests
            await this.testLeafletIntegration();
            await this.testOCRIntegration();
            await this.testAPIIntegration();

            // Performance tests
            await this.testPerformance();

            // Edge case tests
            await this.testEdgeCases();

        } catch (error) {
            this.addTestResult('CRITICAL', 'Test Suite Execution', false,
                `Test suite failed with error: ${error.message}`);
        }

        const totalTime = Date.now() - startTime;
        this.generateTestReport(totalTime);
        return this.testResults;
    }

    /**
     * Test basic pixel to coordinate mapping
     */
    async testBasicPixelMapping() {
        console.log('📍 Testing basic pixel mapping...');

        try {
            // Setup image bounds
            this.pixelMapper.setImageBounds(
                this.testCases.beijingBounds,
                this.testCases.beijingImageSize
            );

            // Test pixel to lat/lng conversion
            for (const testPixel of this.testCases.testPixels) {
                try {
                    const result = await this.pixelMapper.imagePixelToLatLng(
                        testPixel.x, testPixel.y
                    );

                    this.addTestResult('BASIC', `Pixel to LatLng (${testPixel.name})`,
                        result && typeof result.lat === 'number' && typeof result.lng === 'number',
                        `Pixel (${testPixel.x}, ${testPixel.y}) -> (${result.lat}, ${result.lng})`
                    );

                } catch (error) {
                    this.addTestResult('BASIC', `Pixel to LatLng (${testPixel.name})`, false,
                        `Error: ${error.message}`);
                }
            }

            // Test lat/lng to pixel conversion
            for (const testCoord of this.testCases.testCoordinates) {
                try {
                    const result = await this.pixelMapper.latLngToImagePixel(
                        testCoord.lat, testCoord.lng
                    );

                    this.addTestResult('BASIC', `LatLng to Pixel (${testCoord.name})`,
                        result && typeof result.pixelX === 'number' && typeof result.pixelY === 'number',
                        `LatLng (${testCoord.lat}, ${testCoord.lng}) -> (${result.pixelX}, ${result.pixelY})`
                    );

                } catch (error) {
                    this.addTestResult('BASIC', `LatLng to Pixel (${testCoord.name})`, false,
                        `Error: ${error.message}`);
                }
            }

        } catch (error) {
            this.addTestResult('BASIC', 'Basic Pixel Mapping Setup', false,
                `Setup failed: ${error.message}`);
        }
    }

    /**
     * Test tile pixel mapping functionality
     */
    async testTilePixelMapping() {
        console.log('🗂️ Testing tile pixel mapping...');

        for (const testTile of this.testCases.testTiles) {
            try {
                // Test tile pixel to lat/lng
                const coordResult = await this.pixelMapper.tilePixelToLatLng(
                    testTile.tileX, testTile.tileY,
                    testTile.pixelX, testTile.pixelY,
                    testTile.zoom
                );

                this.addTestResult('TILE', `Tile Pixel to LatLng (${testTile.zoom})`,
                    coordResult && typeof coordResult.lat === 'number',
                    `Tile (${testTile.tileX},${testTile.tileY}) Pixel (${testTile.pixelX},${testTile.pixelY}) -> (${coordResult.lat}, ${coordResult.lng})`
                );

                // Test reverse conversion
                if (coordResult && coordResult.lat && coordResult.lng) {
                    const tileResult = await this.pixelMapper.latLngToTilePixel(
                        coordResult.lat, coordResult.lng, testTile.zoom
                    );

                    this.addTestResult('TILE', `LatLng to Tile Pixel (${testTile.zoom})`,
                        tileResult && typeof tileResult.tileX === 'number',
                        `LatLng (${coordResult.lat}, ${coordResult.lng}) -> Tile (${tileResult.tileX},${tileResult.tileY}) Pixel (${tileResult.pixelX},${tileResult.pixelY})`
                    );
                }

            } catch (error) {
                this.addTestResult('TILE', `Tile Pixel Mapping (${testTile.zoom})`, false,
                    `Error: ${error.message}`);
            }
        }
    }

    /**
     * Test coordinate conversion accuracy
     */
    async testCoordinateConversions() {
        console.log('🎯 Testing coordinate conversion accuracy...');

        // Compare with existing coordinate service
        for (const testCoord of this.testCases.testCoordinates) {
            for (const zoom of [10, 15, 18]) {
                try {
                    // Get result from pixel mapper
                    const pixelResult = await this.pixelMapper.latLngToTilePixel(
                        testCoord.lat, testCoord.lng, zoom
                    );

                    // Get result from existing coordinate service (if available)
                    if (window.coordinateService) {
                        const apiResult = await window.coordinateService.latLngToPixel(
                            testCoord.lat, testCoord.lng, zoom
                        );

                        if (apiResult.success) {
                            const tileXMatch = Math.abs(pixelResult.tileX - apiResult.data.tileX) <= 1;
                            const tileYMatch = Math.abs(pixelResult.tileY - apiResult.data.tileY) <= 1;

                            this.addTestResult('ACCURACY', `Coordinate Conversion Match (${testCoord.name}, z${zoom})`,
                                tileXMatch && tileYMatch,
                                `Pixel: (${pixelResult.tileX},${pixelResult.tileY}) vs API: (${apiResult.data.tileX},${apiResult.data.tileY})`
                            );
                        }
                    }

                } catch (error) {
                    this.addTestResult('ACCURACY', `Coordinate Conversion (${testCoord.name}, z${zoom})`, false,
                        `Error: ${error.message}`);
                }
            }
        }
    }

    /**
     * Test round-trip accuracy
     */
    async testRoundTripAccuracy() {
        console.log('🔄 Testing round-trip accuracy...');

        // Setup image bounds
        this.pixelMapper.setImageBounds(
            this.testCases.beijingBounds,
            this.testCases.beijingImageSize
        );

        for (const testCoord of this.testCases.testCoordinates) {
            try {
                // Convert lat/lng -> pixel -> lat/lng
                const pixelResult = await this.pixelMapper.latLngToImagePixel(
                    testCoord.lat, testCoord.lng
                );

                const backToCoord = await this.pixelMapper.imagePixelToLatLng(
                    pixelResult.pixelX, pixelResult.pixelY
                );

                // Calculate accuracy (should be very close)
                const latError = Math.abs(testCoord.lat - backToCoord.lat);
                const lngError = Math.abs(testCoord.lng - backToCoord.lng);
                const maxError = Math.max(latError, lngError);

                this.addTestResult('ACCURACY', `Round-trip accuracy (${testCoord.name})`,
                    maxError < 0.001, // 0.001 degree tolerance (~111m)
                    `Original: (${testCoord.lat}, ${testCoord.lng}) -> Final: (${backToCoord.lat}, ${backToCoord.lng}), Error: ${maxError.toFixed(6)}`
                );

            } catch (error) {
                this.addTestResult('ACCURACY', `Round-trip test (${testCoord.name})`, false,
                    `Error: ${error.message}`);
            }
        }
    }

    /**
     * Test multi-resolution support
     */
    async testMultiResolutionSupport() {
        console.log('📏 Testing multi-resolution support...');

        for (const zoom of this.testCases.testZooms) {
            try {
                // Test resolution info calculation
                const resolutionInfo = this.pixelMapper.getResolutionInfo(zoom, 39.9);

                this.addTestResult('RESOLUTION', `Resolution Info (zoom ${zoom})`,
                    resolutionInfo && typeof resolutionInfo.metersPerPixel === 'number',
                    `Zoom ${zoom}: ${resolutionInfo.metersPerPixel.toFixed(2)} m/px, Scale: ${resolutionInfo.scale}`
                );

                // Test optimal zoom calculation
                const bounds = this.testCases.beijingBounds;
                const containerSize = { width: 800, height: 600 };
                const optimalZoom = this.pixelMapper.calculateOptimalZoom(bounds, containerSize);

                this.addTestResult('RESOLUTION', `Optimal Zoom Calculation`,
                    typeof optimalZoom === 'number' && optimalZoom >= 0 && optimalZoom <= 20,
                    `Optimal zoom for Beijing bounds: ${optimalZoom}`
                );

            } catch (error) {
                this.addTestResult('RESOLUTION', `Multi-resolution test (zoom ${zoom})`, false,
                    `Error: ${error.message}`);
            }
        }
    }

    /**
     * Test Leaflet integration
     */
    async testLeafletIntegration() {
        console.log('🗺️ Testing Leaflet integration...');

        if (!this.leafletIntegration) {
            this.addTestResult('INTEGRATION', 'Leaflet Integration', false,
                'LeafletPixelIntegration not found');
            return;
        }

        try {
            // Test state access
            const state = this.leafletIntegration.getState();
            this.addTestResult('INTEGRATION', 'Leaflet State Access',
                typeof state === 'object',
                `State keys: ${Object.keys(state).join(', ')}`
            );

            // Test performance metrics
            const metrics = this.leafletIntegration.getPerformanceMetrics();
            this.addTestResult('INTEGRATION', 'Leaflet Performance Metrics',
                typeof metrics === 'object',
                `Metrics available: ${Object.keys(metrics).join(', ')}`
            );

            // Test image overlay setup (if map is available)
            if (this.mapInstance) {
                const dummyImageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+P+/HgAFdQIY6wUVlgAAAABJRU5ErkJggg==';

                try {
                    await this.leafletIntegration.setupImageOverlay(
                        dummyImageUrl,
                        this.testCases.beijingBounds,
                        { fitBounds: false }
                    );

                    this.addTestResult('INTEGRATION', 'Image Overlay Setup', true,
                        'Image overlay created successfully');

                } catch (error) {
                    this.addTestResult('INTEGRATION', 'Image Overlay Setup', false,
                        `Error: ${error.message}`);
                }
            }

        } catch (error) {
            this.addTestResult('INTEGRATION', 'Leaflet Integration', false,
                `Error: ${error.message}`);
        }
    }

    /**
     * Test OCR integration
     */
    async testOCRIntegration() {
        console.log('👁️ Testing OCR integration...');

        // Create mock OCR results
        const mockOCRResults = [
            {
                text: 'Beijing',
                bbox: [100, 50, 200, 100],
                confidence: 0.95
            },
            {
                text: 'Forbidden City',
                point: { x: 512, y: 384 },
                confidence: 0.88
            },
            {
                text: 'Tiananmen',
                boundingBox: { left: 300, top: 200, right: 400, bottom: 250 },
                confidence: 0.92
            }
        ];

        try {
            // Setup image bounds for OCR processing
            this.pixelMapper.setImageBounds(
                this.testCases.beijingBounds,
                this.testCases.beijingImageSize
            );

            // Process OCR results
            const enhancedResults = await this.pixelMapper.processOCRResults(
                mockOCRResults,
                { useImageBounds: true }
            );

            this.addTestResult('OCR', 'OCR Results Processing',
                Array.isArray(enhancedResults) && enhancedResults.length === mockOCRResults.length,
                `Processed ${enhancedResults.length} OCR items`
            );

            // Check if geographic coordinates were added
            const itemsWithCoords = enhancedResults.filter(item => item.geoLocation);
            this.addTestResult('OCR', 'OCR Geographic Positioning',
                itemsWithCoords.length > 0,
                `${itemsWithCoords.length}/${enhancedResults.length} items have geographic coordinates`
            );

            // Test Leaflet OCR display (if integration available)
            if (this.leafletIntegration) {
                try {
                    await this.leafletIntegration.processAndDisplayOCR(
                        mockOCRResults,
                        { useImageBounds: true, showPopup: false }
                    );

                    this.addTestResult('OCR', 'OCR Leaflet Display', true,
                        'OCR results displayed on map successfully');

                } catch (error) {
                    this.addTestResult('OCR', 'OCR Leaflet Display', false,
                        `Error: ${error.message}`);
                }
            }

        } catch (error) {
            this.addTestResult('OCR', 'OCR Integration', false,
                `Error: ${error.message}`);
        }
    }

    /**
     * Test API integration
     */
    async testAPIIntegration() {
        console.log('🌐 Testing API integration...');

        if (!window.coordinateService) {
            this.addTestResult('API', 'Coordinate Service', false,
                'Coordinate service not available');
            return;
        }

        try {
            // Test coordinate service integration
            const testCoord = this.testCases.testCoordinates[0];
            const zoom = 15;

            // Test API call
            const apiResult = await window.coordinateService.latLngToPixel(
                testCoord.lat, testCoord.lng, zoom
            );

            this.addTestResult('API', 'Coordinate API Call',
                apiResult && apiResult.success,
                `API response: ${apiResult.success ? 'Success' : 'Failed'}`
            );

            // Test batch conversion
            const batchCoords = this.testCases.testCoordinates.map(coord => ({
                lat: coord.lat,
                lng: coord.lng,
                zoom: zoom
            }));

            const batchResults = await this.pixelMapper.batchConvert(
                batchCoords,
                'latlng',
                'tilePixel',
                { batchSize: 2 }
            );

            this.addTestResult('API', 'Batch Conversion',
                Array.isArray(batchResults) && batchResults.length === batchCoords.length,
                `Batch converted ${batchResults.length} coordinates`
            );

        } catch (error) {
            this.addTestResult('API', 'API Integration', false,
                `Error: ${error.message}`);
        }
    }

    /**
     * Test performance characteristics
     */
    async testPerformance() {
        console.log('⚡ Testing performance...');

        const performanceTests = [
            {
                name: 'Single Conversion',
                iterations: 100,
                operation: async () => {
                    return await this.pixelMapper.latLngToTilePixel(39.9085, 116.3975, 15);
                }
            },
            {
                name: 'Batch Conversion',
                iterations: 10,
                operation: async () => {
                    const coords = this.testCases.testCoordinates.map(c => ({
                        lat: c.lat, lng: c.lng, zoom: 15
                    }));
                    return await this.pixelMapper.batchConvert(coords, 'latlng', 'tilePixel');
                }
            }
        ];

        for (const test of performanceTests) {
            try {
                const startTime = Date.now();

                for (let i = 0; i < test.iterations; i++) {
                    await test.operation();
                }

                const totalTime = Date.now() - startTime;
                const avgTime = totalTime / test.iterations;

                this.addTestResult('PERFORMANCE', test.name,
                    avgTime < 50, // Should be under 50ms per operation
                    `${test.iterations} iterations: ${totalTime}ms total, ${avgTime.toFixed(2)}ms average`
                );

            } catch (error) {
                this.addTestResult('PERFORMANCE', test.name, false,
                    `Error: ${error.message}`);
            }
        }

        // Test cache performance
        const cacheMetrics = this.pixelMapper.getMetrics();
        this.addTestResult('PERFORMANCE', 'Cache Performance',
            cacheMetrics.cacheHitRate > 0 || cacheMetrics.conversions > 0,
            `Hit rate: ${(cacheMetrics.cacheHitRate * 100).toFixed(1)}%, Success rate: ${(cacheMetrics.successRate * 100).toFixed(1)}%`
        );
    }

    /**
     * Test edge cases and error handling
     */
    async testEdgeCases() {
        console.log('🧪 Testing edge cases...');

        const edgeCases = [
            {
                name: 'Invalid Coordinates',
                test: () => this.pixelMapper.latLngToTilePixel(91, 181, 15), // Out of range
                shouldFail: true
            },
            {
                name: 'Invalid Zoom Level',
                test: () => this.pixelMapper.latLngToTilePixel(39.9, 116.4, 25), // Too high zoom
                shouldFail: true
            },
            {
                name: 'No Image Bounds Set',
                test: () => {
                    const mapper = new PixelCoordinateMapper();
                    return mapper.imagePixelToLatLng(100, 100);
                },
                shouldFail: true
            },
            {
                name: 'Empty OCR Results',
                test: () => this.pixelMapper.processOCRResults([]),
                shouldFail: false
            },
            {
                name: 'Invalid Image Bounds',
                test: () => {
                    const mapper = new PixelCoordinateMapper();
                    return mapper.setImageBounds({ north: 'invalid' }, { width: 100, height: 100 });
                },
                shouldFail: true
            }
        ];

        for (const edgeCase of edgeCases) {
            try {
                await edgeCase.test();

                this.addTestResult('EDGE_CASE', edgeCase.name,
                    !edgeCase.shouldFail,
                    edgeCase.shouldFail ? 'Expected failure but succeeded' : 'Handled successfully'
                );

            } catch (error) {
                this.addTestResult('EDGE_CASE', edgeCase.name,
                    edgeCase.shouldFail,
                    edgeCase.shouldFail ? `Failed as expected: ${error.message}` : `Unexpected failure: ${error.message}`
                );
            }
        }
    }

    /**
     * Add a test result to the results array
     */
    addTestResult(category, testName, passed, details) {
        this.testResults.push({
            category,
            testName,
            passed,
            details,
            timestamp: new Date().toISOString()
        });

        const status = passed ? '✅' : '❌';
        console.log(`${status} [${category}] ${testName}: ${details}`);
    }

    /**
     * Generate comprehensive test report
     */
    generateTestReport(totalTime) {
        const totalTests = this.testResults.length;
        const passedTests = this.testResults.filter(r => r.passed).length;
        const failedTests = totalTests - passedTests;
        const successRate = (passedTests / totalTests * 100).toFixed(1);

        // Group by category
        const byCategory = this.testResults.reduce((acc, result) => {
            if (!acc[result.category]) {
                acc[result.category] = { total: 0, passed: 0 };
            }
            acc[result.category].total++;
            if (result.passed) acc[result.category].passed++;
            return acc;
        }, {});

        console.log('\n📊 PIXEL MAPPING TEST REPORT');
        console.log('═'.repeat(50));
        console.log(`Total Tests: ${totalTests}`);
        console.log(`Passed: ${passedTests} (${successRate}%)`);
        console.log(`Failed: ${failedTests}`);
        console.log(`Total Time: ${totalTime}ms`);
        console.log('\n📋 Category Breakdown:');

        Object.entries(byCategory).forEach(([category, stats]) => {
            const categoryRate = (stats.passed / stats.total * 100).toFixed(1);
            console.log(`  ${category}: ${stats.passed}/${stats.total} (${categoryRate}%)`);
        });

        console.log('\n❌ Failed Tests:');
        this.testResults
            .filter(r => !r.passed)
            .forEach(r => {
                console.log(`  [${r.category}] ${r.testName}: ${r.details}`);
            });

        console.log('\n✅ Test completed!');

        // Store report for external access
        window.pixelMappingTestReport = {
            summary: {
                totalTests,
                passedTests,
                failedTests,
                successRate: parseFloat(successRate),
                totalTime,
                categories: byCategory
            },
            details: this.testResults,
            timestamp: new Date().toISOString()
        };

        return window.pixelMappingTestReport;
    }

    /**
     * Export test results as JSON
     */
    exportResults() {
        const dataStr = JSON.stringify(window.pixelMappingTestReport, null, 2);
        const dataBlob = new Blob([dataStr], { type: 'application/json' });

        const link = document.createElement('a');
        link.href = URL.createObjectURL(dataBlob);
        link.download = `pixel-mapping-test-results-${Date.now()}.json`;
        link.click();

        console.log('📁 Test results exported to JSON file');
    }

    /**
     * Quick validation test for development
     */
    async quickTest() {
        console.log('🔥 Running quick validation test...');

        try {
            // Setup
            this.pixelMapper.setImageBounds(
                this.testCases.beijingBounds,
                this.testCases.beijingImageSize
            );

            // Test basic conversion
            const pixelResult = await this.pixelMapper.imagePixelToLatLng(512, 384);
            console.log('Center pixel to coords:', pixelResult);

            const coordResult = await this.pixelMapper.latLngToImagePixel(39.9085, 116.3975);
            console.log('Forbidden City to pixel:', coordResult);

            // Test tile conversion
            const tileResult = await this.pixelMapper.latLngToTilePixel(39.9085, 116.3975, 15);
            console.log('Forbidden City to tile:', tileResult);

            console.log('✅ Quick test completed successfully');
            return true;

        } catch (error) {
            console.error('❌ Quick test failed:', error);
            return false;
        }
    }
}

// Export for global use
window.PixelMappingTestSuite = PixelMappingTestSuite;

// Create global test instance
window.pixelMappingTests = new PixelMappingTestSuite();

console.log('🧪 PixelMappingTestSuite loaded and ready');
console.log('💡 Usage:');
console.log('  - window.pixelMappingTests.runAllTests() - Run comprehensive tests');
console.log('  - window.pixelMappingTests.quickTest() - Run quick validation');
console.log('  - window.pixelMappingTests.exportResults() - Export test results');

// Export module
window.pixelMappingTestModule = {
    PixelMappingTestSuite,
    testSuite: window.pixelMappingTests
};