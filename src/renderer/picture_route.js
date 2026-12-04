/**
 * 图片路径处理模块
 * 简化版，仅提供基本功能
 */

// 模拟图片路径数据
const defaultImages = [
    {
        id: 'sample1',
        name: '示例图片1',
        path: './assets/sample1.jpg',
        lat: 30.596,
        lng: 114.302
    },
    {
        id: 'sample2',
        name: '示例图片2',
        path: './assets/sample2.jpg',
        lat: 30.587,
        lng: 114.310
    }
];

// 获取所有图片路径
function getAllPicturePaths() {
    return Promise.resolve(defaultImages);
}

// 根据ID获取图片
function getPictureById(id) {
    const picture = defaultImages.find(img => img.id === id);
    return Promise.resolve(picture || null);
}

// 添加新图片路径
function addPicturePath(imageData) {
    const newImage = {
        id: `img_${Date.now()}`,
        name: imageData.name || `图片_${Date.now()}`,
        path: imageData.path || '',
        lat: imageData.lat || 0,
        lng: imageData.lng || 0
    };
    
    defaultImages.push(newImage);
    return Promise.resolve(newImage);
}

// 更新图片位置
function updatePictureLocation(id, lat, lng) {
    const picture = defaultImages.find(img => img.id === id);
    if (picture) {
        picture.lat = lat;
        picture.lng = lng;
        return Promise.resolve(picture);
    }
    return Promise.reject(new Error('图片不存在'));
}

// 计算图片关联路径
function calculatePictureRoute(imageIds) {
    // 模拟计算过程
    return new Promise(resolve => {
        setTimeout(() => {
            const selectedImages = defaultImages.filter(img => imageIds.includes(img.id));
            const route = {
                type: 'LineString',
                coordinates: selectedImages.map(img => [img.lng, img.lat])
            };
            resolve(route);
        }, 500);
    });
}

// 暴露接口
window.pictureRouteAPI = {
    getAllPicturePaths,
    getPictureById,
    addPicturePath,
    updatePictureLocation,
    calculatePictureRoute
}; 