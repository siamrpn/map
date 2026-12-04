/**
 * 路径显示管理器
 * 负责统一管理地图上路径的显示组件（标记和线段）
 * 避免Vue监听Leaflet对象导致的循环引用问题
 *
 * [v3.8.6] 修复路径编辑后消失的Bug：
 * 1. removeDisplay() 使用 hasLayer() 检查，只有成功移除才删除内部记录
 * 2. updateDisplay() 改为异步，等待 Leaflet 完成图层移除
 */
class PathDisplayManager {
  constructor() {
    // 使用Map存储每个路径的显示组件，以路径名称作为key
    this.displays = new Map();
  }

  /**
   * 为路径创建统一的显示组件（标记+线段）
   * @param {string} pathName - 路径名称（唯一标识符）
   * @param {Object} path - 路径数据对象
   * @param {Array} path.points - 路径点数组 [[lng, lat], [lng, lat], ...]
   * @param {string} path.name - 路径显示名称
   */
  createDisplay(pathName, path) {
    if (!window.mapInstance || !path || !path.points || path.points.length < 1) {
      console.error('PathDisplayManager: 无法创建路径显示 - 地图或路径数据无效');
      return false;
    }

    try {
      // 创建LayerGroup来统一管理标记和线段
      const layerGroup = L.layerGroup();
      const components = {
        layerGroup: layerGroup,
        markers: [],
        polylines: []
      };

      // 创建路径线段
      if (path.points.length >= 2) {
        const latlngs = path.points.map(point => [point[1], point[0]]); // 转换为Leaflet格式 [lat, lng]
        const polyline = L.polyline(latlngs, {
          color: '#ff0000',  // 改为红色以便HSV二值化
          weight: 3,
          opacity: 0.8,
          smoothFactor: 1.0
        });
        layerGroup.addLayer(polyline);
        components.polylines.push(polyline);
      }

      // 创建点标记
      path.points.forEach((point, index) => {
        const marker = L.marker([point[1], point[0]], {
          icon: L.divIcon({
            className: 'path-point-marker leaflet-div-icon',
            html: '<div class="path-marker">' + (index + 1) + '</div>',
            iconSize: [20, 20],
            iconAnchor: [10, 10]
          }),
          title: path.name + ' - 链路点 ' + (index + 1),
          zoomAnimation: true,
          fadeAnimation: true
        });

        marker.bindPopup(
          '<div style="text-align: center;">' +
            '<strong>' + path.name + '</strong><br>' +
            '链路点 ' + (index + 1) + '<br>' +
            '<small>坐标: ' + point[1].toFixed(6) + ', ' + point[0].toFixed(6) + '</small>' +
          '</div>'
        );

        layerGroup.addLayer(marker);
        components.markers.push(marker);
      });

      // 添加到地图
      layerGroup.addTo(window.mapInstance);

      // 存储到管理器
      this.displays.set(pathName, components);

      console.log('PathDisplayManager: 路径 "' + pathName + '" 显示组件创建成功');
      return true;

    } catch (error) {
      console.error('PathDisplayManager: 创建路径显示组件失败:', error);
      return false;
    }
  }

  /**
   * [v3.8.6] 移除路径的显示组件 - 修复：只有成功移除图层后才删除内部记录
   * @param {string} pathName - 路径名称
   */
  removeDisplay(pathName) {
    const components = this.displays.get(pathName);
    if (!components) {
      return false;
    }

    let removeSuccess = false;

    if (window.mapInstance) {
      try {
        // 先检查图层是否真的在地图上
        if (window.mapInstance.hasLayer(components.layerGroup)) {
          window.mapInstance.removeLayer(components.layerGroup);
          removeSuccess = true;
        } else {
          console.warn('PathDisplayManager: 路径 "' + pathName + '" 的图层不在地图上');
          removeSuccess = true; // 不在地图上也算移除成功
        }
      } catch (error) {
        console.error('PathDisplayManager: 移除路径显示组件失败:', error);
        removeSuccess = false;
      }
    }

    // 只有移除成功或图层本来就不存在时才从管理器删除
    if (removeSuccess) {
      this.displays.delete(pathName);
      console.log('PathDisplayManager: 路径 "' + pathName + '" 显示组件已移除');
    }

    return removeSuccess;
  }

  /**
   * [v3.8.6] 更新路径的显示组件 - 修复：改为异步，等待Leaflet完成图层操作
   * @param {string} pathName - 路径名称
   * @param {Object} path - 更新后的路径数据
   */
  async updateDisplay(pathName, path) {
    const components = this.displays.get(pathName);

    if (!components) {
      // 不存在就直接创建
      return this.createDisplay(pathName, path);
    }

    try {
      // 验证老的layerGroup是否仍在地图上
      if (window.mapInstance && window.mapInstance.hasLayer(components.layerGroup)) {
        window.mapInstance.removeLayer(components.layerGroup);
        // 给Leaflet时间完成移除操作，防止竞态条件
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      this.displays.delete(pathName);
    } catch (e) {
      console.warn('PathDisplayManager: 移除旧图层时出错:', e);
      // 强制清理内部记录
      this.displays.delete(pathName);
    }

    return this.createDisplay(pathName, path);
  }

  /**
   * 清除所有路径的显示组件
   */
  clearAll() {
    let clearCount = 0;
    this.displays.forEach((components, pathName) => {
      if (this.removeDisplay(pathName)) {
        clearCount++;
      }
    });
    console.log('PathDisplayManager: 已清除 ' + clearCount + ' 个路径显示组件');
    return clearCount;
  }

  /**
   * 隐藏路径的点标记（保留线段），用于编辑模式避免标记重叠
   * @param {string} pathName - 路径名称
   */
  hideMarkers(pathName) {
    const components = this.displays.get(pathName);
    if (!components || !components.markers) return;

    components.markers.forEach(marker => {
      try {
        if (components.layerGroup.hasLayer(marker)) {
          components.layerGroup.removeLayer(marker);
        }
      } catch (e) {}
    });
  }

  /**
   * 恢复路径的点标记显示
   * @param {string} pathName - 路径名称
   */
  showMarkers(pathName) {
    const components = this.displays.get(pathName);
    if (!components || !components.markers) return;

    components.markers.forEach(marker => {
      try {
        if (!components.layerGroup.hasLayer(marker)) {
          components.layerGroup.addLayer(marker);
        }
      } catch (e) {}
    });
  }

  /**
   * 检查路径是否已有显示组件
   * @param {string} pathName - 路径名称
   */
  hasDisplay(pathName) {
    return this.displays.has(pathName);
  }

  /**
   * 获取当前管理的路径数量
   */
  getDisplayCount() {
    return this.displays.size;
  }

  /**
   * 获取所有路径名称
   */
  getAllPathNames() {
    return Array.from(this.displays.keys());
  }
}

// 导出单例实例
window.PathDisplayManager = PathDisplayManager;
window.pathDisplayManager = new PathDisplayManager();

console.log('PathDisplayManager 模块已加载 [v3.8.6]');
