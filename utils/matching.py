import cv2
import numpy as np
from typing import Tuple, Optional, Dict, List
import matplotlib.pyplot as plt

class FeatureTemplateMatcher:
    def __init__(self, 
                 min_matches: int = 10,
                 ratio_thresh: float = 0.7,
                 ransac_thresh: float = 5.0):
        """
        初始化特征模板匹配器
        
        Args:
            min_matches: 最小匹配点数
            ratio_thresh: SIFT特征匹配的比率阈值
            ransac_thresh: RANSAC算法的阈值
        """
        self.min_matches = min_matches
        self.ratio_thresh = ratio_thresh
        self.ransac_thresh = ransac_thresh
        
        # 初始化SIFT检测器
        self.sift = cv2.SIFT_create()
        
        # 初始化FLANN匹配器
        FLANN_INDEX_KDTREE = 1
        index_params = dict(algorithm=FLANN_INDEX_KDTREE, trees=5)
        search_params = dict(checks=50)
        self.matcher = cv2.FlannBasedMatcher(index_params, search_params)

    def find_template(self, 
                     image: np.ndarray, 
                     template: np.ndarray) -> Optional[Dict]:
        """
        在图像中查找模板
        
        Args:
            image: 待搜索图像
            template: 模板图像
            
        Returns:
            包含匹配结果的字典，如果没有找到则返回None
        """
        # 转换为灰度图
        # print(image)
        if len(image.shape) > 2:
            gray_image = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        else:
            gray_image = image
            
        if len(template.shape) > 2:
            gray_template = cv2.cvtColor(template, cv2.COLOR_BGR2GRAY)
        else:
            gray_template = template
            
        # 检测关键点和描述符
        kp_template, des_template = self.sift.detectAndCompute(gray_template, None)
        kp_image, des_image = self.sift.detectAndCompute(gray_image, None)
        
        if des_template is None or des_image is None:
            return None
            
        # 使用KNN匹配
        matches = self.matcher.knnMatch(des_template, des_image, k=2)
        
        # 应用比率测试筛选好的匹配
        good_matches = []
        for m, n in matches:
            if m.distance < self.ratio_thresh * n.distance:
                good_matches.append(m)
                
        if len(good_matches) < self.min_matches:
            return None
            
        # 获取匹配点的坐标
        template_pts = np.float32([kp_template[m.queryIdx].pt 
                                 for m in good_matches]).reshape(-1, 1, 2)
        image_pts = np.float32([kp_image[m.trainIdx].pt 
                              for m in good_matches]).reshape(-1, 1, 2)
        
        # 计算单应性矩阵
        H, mask = cv2.findHomography(template_pts, image_pts, 
                                   cv2.RANSAC, self.ransac_thresh)
        
        if H is None:
            return None
            
        # 获取模板图像的角点
        h, w = gray_template.shape
        template_corners = np.float32([[0, 0], [w-1, 0], 
                                     [w-1, h-1], [0, h-1]]).reshape(-1, 1, 2)
        
        # 计算变换后的角点位置
        transformed_corners = cv2.perspectiveTransform(template_corners, H)
        
        # 计算置信度
        inlier_ratio = np.sum(mask) / len(mask)  # RANSAC内点比例
        match_ratio = len(good_matches) / len(matches)  # 好的匹配点比例
        confidence = (inlier_ratio * 0.6 + match_ratio * 0.4)  # 加权平均
        result={
            'corners': transformed_corners.tolist(),
            'homography': H.tolist(),
            'matches': len(good_matches),
            'matched_points': (template_pts.tolist(), image_pts.tolist()),
            'mask': mask.tolist(),
            'confidence': confidence  # 添加置信度
        }
        # print(result)
        return result

    def draw_result(self, 
                   image: np.ndarray, 
                   template: np.ndarray, 
                   result: Dict) -> np.ndarray:
        """
        绘制匹配结果
        """
        # 复制图像以免修改原图
        output = image.copy()
        
        # 绘制角点和连线
        corners = np.int32(result['corners'])
        cv2.polylines(output, [corners], True, (0, 255, 0), 3)
        
        # 标注角点和置信度
        for i, corner in enumerate(corners):
            x, y = corner.ravel()
            cv2.circle(output, (int(x), int(y)), 5, (0, 0, 255), -1)
            cv2.putText(output, str(i+1), (int(x), int(y)), 
                       cv2.FONT_HERSHEY_SIMPLEX, 1, (255, 255, 255), 2)
        
        # 添加置信度显示
        confidence_text = f"Confidence: {result['confidence']:.2f}"
        cv2.putText(output, confidence_text, (10, 30), 
                   cv2.FONT_HERSHEY_SIMPLEX, 1, (0, 255, 0), 2)
        
        # BGR转RGB（matplotlib使用RGB格式）
        output_rgb = cv2.cvtColor(output, cv2.COLOR_BGR2RGB)
        return output_rgb

def matching(template, image):
    """
    主匹配函数 - 自动选择最佳匹配策略

    策略优先级:
    1. SIFT特征匹配 (适合纹理丰富的图像)
    2. 多尺度模板匹配 (适合二值图像, SIFT失败时自动切换)

    Args:
        template: 模板图像 (U-Net/HSV输出的二值路径图)
        image: 目标图像 (地图瓦片拼接图)

    Returns:
        匹配结果字典或None
    """
    # 策略1: 尝试SIFT特征匹配
    matcher = FeatureTemplateMatcher()
    try:
        result = matcher.find_template(template=template, image=image)
        if result is not None:
            print(f"[匹配] SIFT成功, 置信度={result['confidence']:.3f}")
            return result
        else:
            print(f"[匹配] SIFT失败 (特征点不足), 切换到模板匹配")
    except Exception as e:
        print(f"[匹配] SIFT异常: {e}, 切换到模板匹配")

    # 策略2: 多尺度模板匹配 (针对二值图像优化)
    try:
        result = multi_scale_template_matching(template, image)
        if result is not None:
            print(f"[匹配] 模板匹配成功, 置信度={result['confidence']:.3f}")
            return result
        else:
            print(f"[匹配] 模板匹配也失败了")
    except Exception as e:
        print(f"[匹配] 模板匹配异常: {e}")

    return None


def multi_scale_template_matching(template, image, scales=None, method=cv2.TM_CCOEFF_NORMED):
    """
    多尺度模板匹配 - 专门针对二值路径图优化

    原理：在多个缩放比例下进行模板匹配，找到最佳匹配位置

    Args:
        template: 二值模板图像 (黑底白线)
        image: 目标图像 (彩色地图瓦片)
        scales: 缩放比例列表，默认 [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2]
        method: OpenCV模板匹配方法

    Returns:
        匹配结果字典或None
    """
    if scales is None:
        scales = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.5]

    # 转换为灰度图
    if len(image.shape) > 2:
        gray_image = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    else:
        gray_image = image.copy()

    if len(template.shape) > 2:
        gray_template = cv2.cvtColor(template, cv2.COLOR_BGR2GRAY)
    else:
        gray_template = template.copy()

    # 提取地图瓦片中的红色区域作为匹配目标
    # 因为用户路径是红色的，我们需要在地图中找红色区域
    if len(image.shape) > 2:
        # 转换到HSV提取红色
        hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
        # 红色在HSV中分布在两个区间
        lower_red1 = np.array([0, 50, 50])
        upper_red1 = np.array([10, 255, 255])
        lower_red2 = np.array([160, 50, 50])
        upper_red2 = np.array([180, 255, 255])
        mask1 = cv2.inRange(hsv, lower_red1, upper_red1)
        mask2 = cv2.inRange(hsv, lower_red2, upper_red2)
        red_mask = cv2.bitwise_or(mask1, mask2)

        # 如果检测到红色区域，用红色掩码作为匹配目标
        red_pixel_count = np.sum(red_mask > 0)
        if red_pixel_count > 100:
            print(f"[模板匹配] 检测到地图中{red_pixel_count}个红色像素，使用红色掩码匹配")
            gray_image = red_mask

    best_match = None
    best_confidence = 0.0
    best_scale = 1.0
    best_location = None

    h_orig, w_orig = gray_template.shape[:2]

    for scale in scales:
        # 缩放模板
        w_scaled = int(w_orig * scale)
        h_scaled = int(h_orig * scale)

        if w_scaled < 10 or h_scaled < 10:
            continue
        if w_scaled > gray_image.shape[1] or h_scaled > gray_image.shape[0]:
            continue

        scaled_template = cv2.resize(gray_template, (w_scaled, h_scaled))

        # 执行模板匹配
        try:
            result = cv2.matchTemplate(gray_image, scaled_template, method)
            min_val, max_val, min_loc, max_loc = cv2.minMaxLoc(result)

            # 对于TM_CCOEFF_NORMED，max_val是置信度
            confidence = max_val

            if confidence > best_confidence:
                best_confidence = confidence
                best_scale = scale
                best_location = max_loc
                best_match = {
                    'scale': scale,
                    'location': max_loc,
                    'confidence': confidence,
                    'template_size': (w_scaled, h_scaled)
                }
        except Exception as e:
            print(f"[模板匹配] 尺度{scale}匹配失败: {e}")
            continue

    # 置信度阈值检查 (模板匹配的阈值需要比SIFT低，因为方法不同)
    if best_match is None or best_confidence < 0.3:
        print(f"[模板匹配] 最佳置信度{best_confidence:.3f}<0.3，匹配失败")
        return None

    # 计算角点坐标
    x, y = best_location
    w, h = best_match['template_size']

    # 转换corners格式以兼容SIFT输出和cornersToLatLng函数
    # cornersToLatLng期望格式: [[[x1,y1], [x2,y2], [x3,y3], [x4,y4]]]
    # 每个corner直接是[x,y]而不是[[x,y]]
    corners = [
        [x, y],           # 左上
        [x + w, y],       # 右上
        [x + w, y + h],   # 右下
        [x, y + h]        # 左下
    ]

    return {
        'corners': [corners],  # 格式: [[[x1,y1], [x2,y2], [x3,y3], [x4,y4]]]
        'homography': None,    # 模板匹配没有单应性矩阵
        'matches': 0,          # 模板匹配没有特征点匹配
        'matched_points': None,
        'mask': None,
        'confidence': best_confidence,
        'method': 'template_matching',
        'scale': best_scale
    }


def main():
    # 读取图像
    template_path = r'E:\project\map\utils\image4.png'
    image_path = r'E:\project\map\utils\image.png'
    
    template = cv2.imread(template_path)
    image = cv2.imread(image_path)
    
    if template is None or image is None:
        print("错误：无法读取图像文件")
        print(f"模板图像路径: {template_path}")
        print(f"目标图像路径: {image_path}")
    else:
        matcher = FeatureTemplateMatcher()
        result = matcher.find_template(image, template)
        
        if result is not None:
            output = matcher.draw_result(image, template, result)
            
            # 使用matplotlib显示
            plt.figure(figsize=(12, 8))
            plt.imshow(output)
            plt.axis('off')
            plt.title(f'Template Matching Result (Confidence: {result["confidence"]:.2f})')
            plt.show()
            
            # 打印角点坐标和置信度
            print(f"\n匹配置信度: {result['confidence']:.2f}")
            print("\n模板角点坐标：")
            for i, corner in enumerate(result['corners']):
                print(f"角点 {i+1}: ({corner[0][0]:.2f}, {corner[0][1]:.2f})")
        else:
            print("未找到匹配")

if __name__ == "__main__":
    main()
