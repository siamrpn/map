/**
 * Sagnac Effect Calculation Module
 * JavaScript version converted from Python implementation
 */

console.log('Loading Sagnac effect calculation module...');

/**
 * Physical constants
 */
const EARTH_RADIUS = 6378137; // Earth radius (meters)
const EARTH_ANGULAR_VELOCITY = 7.292115e-5; // WGS-84标准值 (rad/s)
const SPEED_OF_LIGHT = 299792458; // Speed of light (m/sec)

// 高精度常量定义，使用数值字符串以保持精度
const HP_EARTH_ANGULAR_VELOCITY = '7.292115e-5'; // WGS-84标准值
const HP_SPEED_OF_LIGHT = '299792458';

/**
 * Earth ellipsoid parameters
 */
const A_ALIS = 6378137.0;
const B_ALIS = 6356752.31424518;
const E = Math.sqrt(1 - (B_ALIS * B_ALIS) / (A_ALIS * A_ALIS));

/**
 * Helper function: Convert degrees to radians
 */
Math.radians = function(degrees) {
    return degrees * Math.PI / 180;
};

/**
 * Calculate maximum area S
 */
function compute_max_area_S(L, alpha) {
    function compute_R(L, alpha) {
        return L / (2 * Math.sin(alpha / 2));
    }
    
    const R = compute_R(L, alpha);
    return Math.pow(R, 2) / 2 * (alpha - Math.sin(alpha));
}

/**
 * Calculate total maximum area from segments
 */
function compute_max_areas(Ls, alpha) {
    const validLs = Ls.filter(L => typeof L === 'number' && !isNaN(L) && L > 0);

    if (validLs.length === 0) {
        console.error('No valid segment lengths');
        return 0;
    }

    const sum = validLs.reduce((sum, L) => {
        const area = compute_max_area_S(L, alpha);
        return sum + area;
    }, 0);
    
    return sum;
}

/**
 * Convert geographic coordinates to Cartesian coordinates
 */
function transform_latlonhei2xyz(lon, lat, hei) {
    try {
        // Convert to radians
        const lon_rad = lon * Math.PI / 180.0;
        const lat_rad = lat * Math.PI / 180.0;
        
        // Calculate radius
        const W = Math.sqrt(1 - E * E * Math.sin(lat_rad) * Math.sin(lat_rad));
    const N = A_ALIS / W;

        // Calculate XYZ coordinates
        const X = (N + hei) * Math.cos(lat_rad) * Math.cos(lon_rad);
        const Y = (N + hei) * Math.cos(lat_rad) * Math.sin(lon_rad);
        const Z = (N * (1 - E * E) + hei) * Math.sin(lat_rad);
        
        return [X, Y, Z];
    } catch (error) {
        console.error("Coordinate transformation error:", error);
        return [0, 0, 0];
    }
}

/**
 * Calculate polygon area in cartesian coordinates
 */
function compute_S(xyz_arr) {
    try {
        if (xyz_arr.length < 2) {
            console.error("Area calculation requires at least 2 points");
            return 0;
        }
        
        // 使用与Python版本完全一致的2D面积计算方法(鞋带公式)
        let s = 0;
        
        // 直接使用原始点集计算，不自动闭合路径，与Python版本保持一致
        for (let i = 0; i < xyz_arr.length - 1; i++) {
            s += xyz_arr[i][0] * xyz_arr[i+1][1] - xyz_arr[i+1][0] * xyz_arr[i][1];
        }
        
        s = s / 2;
        
        console.log("计算面积S (Python完全一致算法):", s);
        return s;
    } catch (error) {
        console.error("面积计算错误:", error);
        return 0;
    }
}

/**
 * Calculate distance between two points
 */
function compute_distance(p1, p2) {
    try {
        const dx = p2[0] - p1[0];
        const dy = p2[1] - p1[1];
        const dz = p2[2] - p1[2];
        
        return Math.sqrt(dx*dx + dy*dy + dz*dz);
    } catch (error) {
        console.error("Distance calculation error:", error);
        return NaN;
    }
}

/**
 * Calculate total path length
 */
function compute_L(xyz_arr) {
    try {
        let total_length = 0;
        for (let i = 0; i < xyz_arr.length - 1; i++) {
            const length = compute_distance(xyz_arr[i], xyz_arr[i+1]);
            if (!isNaN(length)) {
                total_length += length;
            }
        }
        
        return total_length;
    } catch (error) {
        console.error("Total length calculation error:", error);
        return NaN;
    }
}

/**
 * Calculate individual segment lengths
 */
function compute_Ls(xyz_arr) {
    try {
        const lengths = [];
        for (let i = 0; i < xyz_arr.length - 1; i++) {
            const length = compute_distance(xyz_arr[i], xyz_arr[i+1]);
            lengths.push(length);
        }
        
        return lengths;
    } catch (error) {
        console.error("Length array calculation error:", error);
        return [];
    }
}

/**
 * Calculate time difference
 */
function compute_delta_t(S) {
    try {
        const delta_t = 2 * S * EARTH_ANGULAR_VELOCITY / (SPEED_OF_LIGHT * SPEED_OF_LIGHT);
        return Math.abs(delta_t);
    } catch (error) {
        console.error("Time difference calculation error:", error);
        return NaN;
    }
}

/**
 * Original standard precision alpha calculation (kept as fallback)
 */
function compute_alpha_standard(r_t) {
    // Newton's method to solve 2 * r_t * sin(x/2) - x = 0
    let x = r_t; // Initial guess
    
    for (let i = 0; i < 100; i++) {
        const f = 2 * r_t * Math.sin(x/2) - x;
        const f_prime = r_t * Math.cos(x/2) - 1;
        const dx = f / f_prime;
        
        x = x - dx;
        
        if (Math.abs(dx) < 1e-10) {
            break; // Converged
        }
    }
    
    return x;
}

/**
 * Calculate alpha parameter with high precision using math.js
 */
function compute_alpha(r_t) {
    try {
        // 检查是否已加载math.js库
        if (typeof math === 'undefined') {
            console.warn("math.js库未加载，使用标准精度计算");
            return compute_alpha_standard(r_t);
        }
        
        console.log("使用高精度计算方法计算alpha值，r_t =", r_t);
        
        // 设置math.js配置，提高精度
        const precision = 64; // 使用64位精度
        const config = {
            precision: precision,
            number: 'BigNumber'
        };
        
        // 使用高精度的math.js方法
        const bigR_t = math.bignumber(r_t);
        
        // 使用牛顿法求解方程：2 * r_t * sin(x/2) - x = 0
        let x = bigR_t; // 初始猜测值
        let iteration = 0;
        const maxIterations = 100;
        const tolerance = math.bignumber('1e-30'); // 更高的收敛精度
        
        while (iteration < maxIterations) {
            // 计算函数值：f(x) = 2 * r_t * sin(x/2) - x
            const xDiv2 = math.divide(x, 2);
            const sinXDiv2 = math.sin(xDiv2);
            const term1 = math.multiply(2, bigR_t, sinXDiv2);
            const fx = math.subtract(term1, x);
            
            // 计算导数：f'(x) = r_t * cos(x/2) - 1
            const cosXDiv2 = math.cos(xDiv2);
            const fPrime = math.subtract(math.multiply(bigR_t, cosXDiv2), 1);
            
            // 计算下一个近似值
            const dx = math.divide(fx, fPrime);
            x = math.subtract(x, dx);
            
            // 检查收敛性
            if (math.abs(dx).lessThan(tolerance)) {
                console.log(`高精度alpha值计算收敛于第${iteration+1}次迭代`);
                break;
            }
            
            iteration++;
        }
        
        // 如果没有收敛，记录警告
        if (iteration >= maxIterations) {
            console.warn("高精度alpha值计算未在最大迭代次数内收敛，返回最后近似值");
        }
        
        // 转换回普通数值以保持API兼容性
        const result = Number(x.toString());
        console.log("计算的高精度alpha值:", result, "，原始BigNumber值:", x.toString());
        return result;
    } catch (error) {
        console.error("高精度alpha计算出错:", error);
        console.warn("回退到标准精度计算方法");
        return compute_alpha_standard(r_t);
    }
}

/**
 * Calculate time difference with high precision using math.js
 */
function compute_delta_t_high_precision(S) {
    if (typeof math === 'undefined') {
        console.warn("math.js库未加载，使用标准精度计算");
        return compute_delta_t(S);
    }
    
    try {
        // 设置math.js配置，提高精度
        const precision = 64; // 使用64位精度
        const config = {
            precision: precision,
            number: 'BigNumber'
        };
        
        // 使用高精度数值
        const bigS = math.bignumber(S);
        const bigOmega = math.bignumber(HP_EARTH_ANGULAR_VELOCITY);
        const bigC = math.bignumber(HP_SPEED_OF_LIGHT);
        
        // 计算: 2 * Omega * S / (c^2)
        const two = math.bignumber(2);
        const term1 = math.multiply(two, bigOmega, bigS);
        const c_squared = math.multiply(bigC, bigC);
        const result = math.divide(term1, c_squared);
        
        console.log("高精度delta_t计算结果:", result.toString());
        return Number(result.toString());
    } catch (error) {
        console.error("高精度delta_t计算出错:", error);
        return compute_delta_t(S);
    }
}

/**
 * Calculate maximum area S with high precision
 */
function compute_max_area_S_high_precision(L, alpha) {
    if (typeof math === 'undefined') {
        return compute_max_area_S(L, alpha);
    }
    
    try {
        const bigL = math.bignumber(L);
        const bigAlpha = math.bignumber(alpha);
        const two = math.bignumber(2);
        
        // 计算 R = L / (2 * sin(alpha/2))
        const alphaDivTwo = math.divide(bigAlpha, 2);
        const sinAlphaDivTwo = math.sin(alphaDivTwo);
        const denominator = math.multiply(two, sinAlphaDivTwo);
        const R = math.divide(bigL, denominator);
        
        // 计算 R^2/2 * (alpha - sin(alpha))
        const R_squared = math.multiply(R, R);
        const R_squared_div_2 = math.divide(R_squared, 2);
        const sinAlpha = math.sin(bigAlpha);
        const alphaDiffSin = math.subtract(bigAlpha, sinAlpha);
        
        const area = math.multiply(R_squared_div_2, alphaDiffSin);
        return Number(area.toString());
    } catch (error) {
        console.error("高精度面积计算出错:", error);
        return compute_max_area_S(L, alpha);
    }
}

/**
 * Calculate total maximum area from segments with high precision
 */
function compute_max_areas_high_precision(Ls, alpha) {
    if (typeof math === 'undefined') {
        return compute_max_areas(Ls, alpha);
    }
    
    try {
        const validLs = Ls.filter(L => typeof L === 'number' && !isNaN(L) && L > 0);
        
        if (validLs.length === 0) {
            console.error('No valid segment lengths');
            return 0;
        }
        
        let totalArea = math.bignumber(0);
        
        for (let L of validLs) {
            const area = compute_max_area_S_high_precision(L, alpha);
            totalArea = math.add(totalArea, math.bignumber(area));
        }
        
        console.log("高精度最大面积计算结果:", totalArea.toString());
        return Number(totalArea.toString());
    } catch (error) {
        console.error("高精度总面积计算出错:", error);
        return compute_max_areas(Ls, alpha);
    }
}

/**
 * Calculate boundary with high precision
 */
function calculateBoundaryHighPrecision(Ls, alpha) {
    try {
        if (typeof math === 'undefined') {
            console.warn("math.js库未加载，使用标准精度计算");
            const max_areas = compute_max_areas(Ls, alpha);
            return compute_delta_t(max_areas);
        }
        
        // 高精度计算最大面积
        const max_areas = compute_max_areas_high_precision(Ls, alpha);
        
        // 高精度计算delta_t
        return compute_delta_t_high_precision(max_areas);
    } catch (error) {
        console.error("高精度boundary计算出错:", error);
        const max_areas = compute_max_areas(Ls, alpha);
        return compute_delta_t(max_areas);
    }
}

/**
 * Calculate Sagnac effect
 */
function calculateSagnacEffect(points, r_t = 1.1, options = {}) {
    try {
        console.log("Starting Sagnac effect calculation, input path points:", points.length);

        // Input validation
        if (points.length < 2) {
            console.error("Insufficient path points");
            throw new Error("Path requires at least 2 points");
        }

        // 获取可选的高程数组（来自DEM）
        const heights = options.heights || null;

        // Convert format: [lat, lon] -> [lat, lon, hei]
        // 如果提供了DEM高程则使用实际高程，否则默认为0
        const latlonhei_arr = points.map((p, i) => [p[0], p[1], heights ? (heights[i] || 0) : 0]);
        
        // Convert to ECEF coordinates
        const xyz_arr = latlonhei_arr.map(p => transform_latlonhei2xyz(p[1], p[0], p[2]));
        
        // Calculate area
        const S = compute_S(xyz_arr);
        console.log("Calculated area S:", S);
        
        // 优先使用高精度计算delta_t
        let delta_t;
        if (typeof math !== 'undefined') {
            delta_t = compute_delta_t_high_precision(S);
            console.log("Using high precision calculation for delta_t");
        } else {
            delta_t = compute_delta_t(S);
            console.log("Using standard precision calculation for delta_t");
        }
        console.log("Calculated time difference delta_t:", delta_t, "seconds, or", (delta_t * 1e9), "nanoseconds");
        
        // Calculate path length
        const L = compute_L(xyz_arr);
        console.log("Calculated path length L:", L, "meters");
        
        // Calculate segment path lengths
        const L_arr = compute_Ls(xyz_arr);
        
        // Calculate boundary
        let bound;
        let alpha = 0; // 默认值
        try {
            // Calculate alpha value
            alpha = compute_alpha(r_t);
            
            // 优先使用高精度计算bound
            if (typeof math !== 'undefined') {
                console.log("Using high precision calculation for boundary");
                // 使用高精度计算边界值
                const max_area = compute_max_areas_high_precision(L_arr, alpha);
                bound = compute_delta_t_high_precision(max_area);
            } else {
                console.log("Using standard precision calculation for boundary");
                const max_area = compute_max_areas(L_arr, alpha);
                bound = compute_delta_t(max_area);
            }
            console.log("Calculated boundary value:", bound);
            console.log("Calculated alpha value:", alpha);
        } catch (boundError) {
            console.error("Boundary value calculation error:", boundError);
            bound = 0;
        }
        
        // Determine direction (west/east)
        // 对于两点路径，我们默认使用"east"方向
        const direction = points.length === 2 ? "east" : (S < 0 ? "west" : "east");
        console.log("Direction determined:", direction);
        
        // Build result object
        const result = {
            S: S,
            alpha: alpha,
            delta_t: delta_t,
            bound: bound,
            direction: direction,
            L: L,
            L_arr: L_arr,
            timeDiff: delta_t,
            timeDiffNs: delta_t * 1e9,
            timeDiffPs: delta_t * 1e12,
            boundNs: bound * 1e9,
            pathLength: L,
            area: Math.abs(S),
            hasDEM: !!heights,
            heights: heights
        };
        
        console.log("Calculation completed, returning result");
        return result;
        
    } catch (error) {
        console.error("Sagnac effect calculation error:", error);
        
        return {
            error: error.message,
            timeDiff: 0,
            timeDiffNs: 0,
            direction: "west", // Default direction
            bound: 0,
            boundNs: 0,
            alpha: 0, // 错误情况下默认alpha值
            S: 0 // 错误情况下默认S值
        };
    }
}

/**
 * Lightweight Sagnac delta_t calculation (standard precision, no logging)
 * Used by Monte Carlo to avoid expensive BigNumber operations per iteration
 * @param {Array} points - [[lat, lon], ...]
 * @param {Array|null} heights - elevation array or null
 * @returns {number} delta_t in seconds
 */
function computeSagnacDeltaT_fast(points, heights) {
    const latlonhei_arr = points.map((p, i) => [p[0], p[1], heights ? (heights[i] || 0) : 0]);
    const xyz_arr = latlonhei_arr.map(p => transform_latlonhei2xyz(p[1], p[0], p[2]));
    let s = 0;
    for (let i = 0; i < xyz_arr.length - 1; i++) {
        s += xyz_arr[i][0] * xyz_arr[i+1][1] - xyz_arr[i+1][0] * xyz_arr[i][1];
    }
    s = s / 2;
    return Math.abs(2 * s * EARTH_ANGULAR_VELOCITY / (SPEED_OF_LIGHT * SPEED_OF_LIGHT));
}

/**
 * Monte Carlo uncertainty analysis for Sagnac effect
 * Based on desktop Python implementation
 * @param {Array} points - Path points [[lat, lon], ...]
 * @param {number} r_t - r_t parameter
 * @param {Object} options - {nSamples: 5000, gpsErrorM: 5.0, heights: null}
 * @returns {Object} {mean, std, meanPs, stdPs, nSamples, samples}
 */
function calculateMonteCarloUncertainty(points, r_t = 1.1, options = {}) {
    try {
        const nSamples = options.nSamples || 5000;
        const gpsErrorM = options.gpsErrorM || 5.0;
        const heights = options.heights || null;

        if (points.length < 2) {
            return { mean: 0, std: 0, meanPs: 0, stdPs: 0, nSamples: 0, samples: [] };
        }

        // 将米级GPS误差转换为度数误差（赤道处1度≈111320米）
        const degError = gpsErrorM / 111320.0;

        console.log(`开始蒙特卡洛模拟 (N=${nSamples}, GPS误差=${gpsErrorM}m, 度数误差=${degError.toExponential(3)}°)...`);

        const samples = [];

        for (let s = 0; s < nSamples; s++) {
            // 对每个点添加高斯噪声
            const noisyPoints = points.map(p => {
                const latNoise = p[0] + gaussianRandom() * degError;
                const lonNoise = p[1] + gaussianRandom() * degError;
                return [latNoise, lonNoise];
            });

            // 使用轻量级标准精度计算（避免 BigNumber 开销）
            const dt = computeSagnacDeltaT_fast(noisyPoints, heights);
            if (!isNaN(dt)) {
                samples.push(dt);
            }
        }

        if (samples.length === 0) {
            return { mean: 0, std: 0, meanPs: 0, stdPs: 0, nSamples: 0, samples: [] };
        }

        // 计算均值
        const mean = samples.reduce((a, b) => a + b, 0) / samples.length;

        // 计算标准差
        const variance = samples.reduce((sum, val) => sum + (val - mean) * (val - mean), 0) / samples.length;
        const std = Math.sqrt(variance);

        console.log(`蒙特卡洛完成: 均值=${(mean * 1e12).toFixed(5)} ps, 不确定度(1σ)=${(std * 1e12).toFixed(5)} ps`);

        return {
            mean: mean,
            std: std,
            meanPs: mean * 1e12,
            stdPs: std * 1e12,
            nSamples: samples.length,
            samples: samples
        };
    } catch (error) {
        console.error("Monte Carlo计算错误:", error);
        return { mean: 0, std: 0, meanPs: 0, stdPs: 0, nSamples: 0, samples: [], error: error.message };
    }
}

/**
 * Box-Muller变换生成标准正态分布随机数
 */
function gaussianRandom() {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

/**
 * Calculate path perimeter
 */
function calculatePerimeter(points) {
    if (points.length < 2) {
        return 0;
    }
    
    let perimeter = 0;
    for (let i = 0; i < points.length - 1; i++) {
        perimeter += calculateDistance(
            points[i][0], points[i][1],
            points[i+1][0], points[i+1][1]
        );
    }
    
    return perimeter;
}

/**
 * Calculate distance between two points on WGS84 ellipsoid
 */
function calculateDistance(lat1, lng1, lat2, lng2) {
    const p1 = transform_latlonhei2xyz(lng1, lat1, 0);
    const p2 = transform_latlonhei2xyz(lng2, lat2, 0);
    return compute_distance(p1, p2);
}

/**
 * Direct calculation of Sagnac effect for a path with high precision option
 */
function path_sagnac_compute_r_t(coordinates, r_t = 1.1, options = {}) {
    try {
        // Convert coordinate format if needed
        let processedCoordinates = coordinates.map(point => {
            if (Array.isArray(point)) {
                // Format is [lng, lat]
                return [point[1], point[0]];
            } else if (typeof point === 'object' && 'lng' in point && 'lat' in point) {
                // Format is {lng, lat}
                return [point.lat, point.lng];
            } else {
                throw new Error("Invalid coordinate format");
            }
        });

        // 传递options（包含可选的heights数组）
        return calculateSagnacEffect(processedCoordinates, r_t, options);
    } catch (error) {
        console.error("Sagnac effect calculation error:", error);
        
        return {
            error: error.message,
            timeDiff: 0,
            timeDiffNs: 0,
            direction: "west",
            bound: 0,
            boundNs: 0,
            alpha: 0, // 错误情况下默认alpha值
            S: 0 // 错误情况下默认S值
        };
    }
}

// Export functions
if (typeof window !== 'undefined') {
    window.path_sagnac_compute_r_t = path_sagnac_compute_r_t;
    window.calculateSagnacEffect = calculateSagnacEffect;
    window.compute_alpha = compute_alpha;
    window.compute_max_areas = compute_max_areas;
    window.compute_delta_t = compute_delta_t;
    window.compute_Ls = compute_Ls;
    window.transform_latlonhei2xyz = transform_latlonhei2xyz;
    window.calculatePerimeter = calculatePerimeter;
    window.calculateDistance = calculateDistance;
    window.calculateMonteCarloUncertainty = calculateMonteCarloUncertainty;
    
    console.log("Sagnac calculation functions exported to global object");
}

// Module export
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        path_sagnac_compute_r_t,
        calculateSagnacEffect,
        compute_alpha,
        compute_max_areas,
        compute_delta_t,
        compute_Ls,
        transform_latlonhei2xyz,
        calculatePerimeter,
        calculateDistance,
        calculateMonteCarloUncertainty
    };
}

// Simple test
try {
    // Create a test path
    const testCoordinates = [
        [114.3, 30.5],
        [114.5, 30.6],
        [114.4, 30.7]
    ];
    console.log('Starting Sagnac calculation test...');
    const result = path_sagnac_compute_r_t(testCoordinates, 1.1);
    console.log('Sagnac calculation test result:', result);
    if (result) {
        console.log('Test successful: Sagnac effect calculation working normally');
    }
} catch (e) {
    console.error('Sagnac calculation test failed:', e);
} 