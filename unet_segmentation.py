# -*- coding: utf-8 -*-
"""
U-Net语义分割服务
基于333.py移植,用于提取地图路径像素坐标
"""

import os
import numpy as np
from PIL import Image
from collections import Counter
import cv2
import colorsys

# DBSCAN聚类（可选依赖）
try:
    from sklearn.cluster import DBSCAN
    SKLEARN_AVAILABLE = True
except ImportError:
    SKLEARN_AVAILABLE = False
    print("[WARN] sklearn未安装,DBSCAN颜色聚类将不可用")

# TensorFlow相关导入 (延迟导入以支持可选依赖)
try:
    import tensorflow as tf
    from tensorflow.keras.models import load_model
    TENSORFLOW_AVAILABLE = True
except ImportError:
    TENSORFLOW_AVAILABLE = False
    print("[WARN] TensorFlow未安装,U-Net功能将不可用")


# ==================== 自定义损失函数和指标 ====================

def iou_loss(y_true, y_pred):
    """IoU损失函数 (Intersection over Union)"""
    y_true = tf.cast(y_true, tf.float32)
    y_pred = tf.cast(y_pred, tf.float32)
    intersection = tf.reduce_sum(y_true * y_pred)
    union = tf.reduce_sum(y_true) + tf.reduce_sum(y_pred) - intersection
    iou = intersection / (union + tf.keras.backend.epsilon())
    return 1 - iou


def iou_metric(y_true, y_pred):
    """IoU指标 (评价分割质量)"""
    y_true = tf.cast(y_true, tf.float32)
    y_pred = tf.cast(y_pred, tf.float32)
    y_pred = tf.cast(y_pred > 0.3, tf.float32)
    intersection = tf.reduce_sum(y_true * y_pred)
    union = tf.reduce_sum(y_true) + tf.reduce_sum(y_pred) - intersection
    return intersection / (union + tf.keras.backend.epsilon())


def dice_coefficient(y_true, y_pred):
    """Dice系数指标 (另一种分割质量评价)"""
    y_true = tf.cast(y_true, tf.float32)
    y_pred = tf.cast(y_pred, tf.float32)
    y_pred = tf.cast(y_pred > 0.3, tf.float32)
    numerator = 2 * tf.reduce_sum(y_true * y_pred)
    denominator = tf.reduce_sum(y_true) + tf.reduce_sum(y_pred)
    return numerator / (denominator + tf.keras.backend.epsilon())


# ==================== U-Net分割服务类 ====================

def rgb_to_hsv_array(rgb_colors):
    """将RGB颜色数组转换为HSV颜色空间"""
    hsv_colors = []
    for color in rgb_colors:
        r, g, b = color[0] / 255.0, color[1] / 255.0, color[2] / 255.0
        h, s, v = colorsys.rgb_to_hsv(r, g, b)
        hsv_colors.append([h * 360, s * 100, v * 100])
    return np.array(hsv_colors)


def merge_similar_colors_hsv(colors_hsv, cluster_sizes, hue_threshold=8, saturation_threshold=10, value_threshold=10):
    """在HSV颜色空间中合并相似的颜色"""
    n_colors = len(colors_hsv)
    visited = [False] * n_colors
    merged_colors = []
    merged_sizes = []

    for i in range(n_colors):
        if visited[i]:
            continue

        current_group = [i]
        visited[i] = True
        total_size = cluster_sizes[i]
        total_color = colors_hsv[i].copy() * cluster_sizes[i]

        for j in range(i + 1, n_colors):
            if visited[j]:
                continue

            h_diff = min(abs(colors_hsv[i][0] - colors_hsv[j][0]),
                         360 - abs(colors_hsv[i][0] - colors_hsv[j][0]))
            s_diff = abs(colors_hsv[i][1] - colors_hsv[j][1])
            v_diff = abs(colors_hsv[i][2] - colors_hsv[j][2])

            if h_diff <= hue_threshold and s_diff <= saturation_threshold and v_diff <= value_threshold:
                current_group.append(j)
                visited[j] = True
                total_size += cluster_sizes[j]
                total_color += colors_hsv[j] * cluster_sizes[j]

        merged_color = total_color / total_size
        merged_colors.append(merged_color)
        merged_sizes.append(total_size)

    return np.array(merged_colors), np.array(merged_sizes)


class UNetSegmentationService:
    """U-Net语义分割服务"""

    def __init__(self, model_path=None, target_size=(256, 256)):
        """
        初始化U-Net服务

        参数:
        model_path: 模型文件路径 (.h5)
        target_size: 模型输入尺寸 (默认256x256)
        """
        self.model = None
        self.target_size = target_size
        self.model_loaded = False

        if not TENSORFLOW_AVAILABLE:
            print("[ERROR] TensorFlow未安装,无法加载U-Net模型")
            return

        if model_path and os.path.exists(model_path):
            try:
                self.load_model(model_path)
            except Exception as e:
                print(f"[ERROR] 模型加载失败: {e}")

    def load_model(self, model_path):
        """加载训练好的U-Net模型"""
        if not TENSORFLOW_AVAILABLE:
            raise RuntimeError("TensorFlow未安装")

        if not os.path.exists(model_path):
            raise FileNotFoundError(f"模型文件不存在: {model_path}")

        try:
            # 尝试加载完整模型
            self.model = load_model(model_path, custom_objects={
                'iou_loss': iou_loss,
                'iou_metric': iou_metric,
                'dice_coefficient': dice_coefficient
            }, compile=False)
            print(f"[OK] U-Net模型加载成功: {model_path}")
        except Exception as e:
            print(f"[WARN] 完整模型加载失败: {e}")
            print("[INFO] 尝试使用compile=False加载...")

            # 如果完整模型加载失败,尝试简化方式
            try:
                self.model = load_model(model_path, compile=False)
                print("[OK] 使用compile=False加载模型成功")
            except Exception as e2:
                print(f"[ERROR] 所有加载尝试都失败: {e2}")
                raise

        # 重新编译模型(使用简单的损失函数)
        self.model.compile(
            optimizer='adam',
            loss='binary_crossentropy',
            metrics=['accuracy']
        )

        self.model_loaded = True

    def preprocess_image(self, image):
        """
        预处理图像

        参数:
        image: PIL.Image对象 或 numpy数组

        返回:
        (image_array, original_size, original_img)
        """
        # 转换为PIL Image
        if isinstance(image, np.ndarray):
            image = Image.fromarray(image)

        # 保存原始尺寸
        original_size = image.size

        # 调整大小到模型输入尺寸
        img_resized = image.resize(self.target_size)

        # 转换为数组并归一化
        img_array = np.array(img_resized) / 255.0

        # 处理通道 (灰度→RGB, RGBA→RGB)
        if len(img_array.shape) == 2:
            img_array = np.stack([img_array] * 3, axis=-1)
        elif img_array.shape[2] == 4:  # RGBA
            img_array = img_array[:, :, :3]

        # 添加批次维度 [1, H, W, 3]
        img_array = np.expand_dims(img_array, axis=0)

        return img_array, original_size, image

    def predict_mask(self, image_array, threshold=0.1):
        """
        预测分割掩膜

        参数:
        image_array: 预处理后的图像数组
        threshold: 二值化阈值

        返回:
        binary_mask: 二值掩膜 (0或1)
        """
        if not self.model_loaded:
            raise RuntimeError("模型未加载")

        # U-Net预测
        prediction = self.model.predict(image_array, verbose=0)

        # 二值化预测结果
        binary_mask = (prediction[0, :, :, 0] > threshold).astype(np.uint8)

        return binary_mask

    def postprocess_mask(self, mask, original_size):
        """
        后处理掩膜(调整到原始尺寸)

        参数:
        mask: 预测的掩膜
        original_size: 原始图像尺寸 (width, height)

        返回:
        resized_mask: 调整后的掩膜
        """
        # 转换为PIL Image
        mask_img = Image.fromarray(mask * 255)

        # 调整到原始尺寸
        mask_img = mask_img.resize(original_size)

        return np.array(mask_img) / 255.0

    def add_black_mask_to_corner(self, mask, corner_size=(100, 100)):
        """
        在左上角添加黑色掩膜(去除可能的图例/标题干扰)

        参数:
        mask: 掩膜数组
        corner_size: 角落尺寸 (width, height)

        返回:
        处理后的掩膜
        """
        mask_copy = mask.copy()
        h, w = mask_copy.shape
        corner_h, corner_w = min(corner_size[0], h), min(corner_size[1], w)
        mask_copy[:corner_h, :corner_w] = 0  # 设置为黑色
        return mask_copy

    def get_dominant_color_from_mask(self, original_img, mask):
        """
        从掩膜区域提取主要颜色

        参数:
        original_img: 原始PIL图像
        mask: 掩膜数组

        返回:
        dominant_color: RGB颜色 [R, G, B]
        """
        # 转换为numpy数组
        if isinstance(original_img, Image.Image):
            img_array = np.array(original_img)
        else:
            img_array = original_img

        # 确保掩膜与图像尺寸相同
        if img_array.shape[:2] != mask.shape:
            mask_resized = np.array(
                Image.fromarray((mask * 255).astype(np.uint8)).resize(
                    (img_array.shape[1], img_array.shape[0])
                )
            )
            mask_binary = (mask_resized > 127).astype(bool)
        else:
            mask_binary = (mask > 0.5).astype(bool)

        # 获取掩膜区域内的像素
        masked_pixels = img_array[mask_binary]

        if len(masked_pixels) == 0:
            print("[WARN] 掩膜区域内没有像素,返回黑色")
            return np.array([0, 0, 0])

        # 统计每个RGB值的出现频率
        rgb_values = [tuple(pixel) for pixel in masked_pixels]
        color_counter = Counter(rgb_values)

        # 获取出现频率最高的RGB值
        dominant_color = np.array(color_counter.most_common(1)[0][0])

        return dominant_color

    def get_dominant_color_dbscan(self, original_img, mask, eps=0.05, min_samples=50, max_samples=10000):
        """
        [v3.8.24] 使用DBSCAN聚类提取主要颜色（更准确）- 照搬444.py

        参数:
        original_img: 原始PIL图像
        mask: 掩膜数组
        eps: DBSCAN的邻域半径 (444.py用0.05)
        min_samples: 形成核心点所需的最小样本数
        max_samples: 最大采样数量

        返回:
        (dominant_color_hsv, dominant_color_rgb): 元组，同时返回HSV和RGB
        """
        if not SKLEARN_AVAILABLE:
            print("[WARN] sklearn不可用，回退到简单颜色提取")
            rgb = self.get_dominant_color_from_mask(original_img, mask)
            # 转换为HSV
            r, g, b = rgb[0] / 255.0, rgb[1] / 255.0, rgb[2] / 255.0
            h, s, v = colorsys.rgb_to_hsv(r, g, b)
            hsv = np.array([h * 360, s * 100, v * 100])
            return hsv, rgb

        # 转换为numpy数组
        if isinstance(original_img, Image.Image):
            img_array = np.array(original_img)
        else:
            img_array = original_img

        # 确保掩膜与图像尺寸相同
        if img_array.shape[:2] != mask.shape:
            mask_resized = np.array(
                Image.fromarray((mask * 255).astype(np.uint8)).resize(
                    (img_array.shape[1], img_array.shape[0])
                )
            )
            mask_binary = (mask_resized > 127).astype(bool)
        else:
            mask_binary = (mask > 0.5).astype(bool)

        # 获取掩膜区域内的像素
        masked_pixels = img_array[mask_binary]

        if len(masked_pixels) == 0:
            print("[WARN] 掩膜区域内没有像素")
            return np.array([0, 0, 0]), np.array([0, 0, 0])

        # 如果像素数量太多，进行随机采样
        if len(masked_pixels) > max_samples:
            indices = np.random.choice(len(masked_pixels), max_samples, replace=False)
            sampled_pixels = masked_pixels[indices]
        else:
            sampled_pixels = masked_pixels

        # 归一化像素值到 [0, 1]
        sampled_pixels_normalized = sampled_pixels / 255.0

        print(f"[DBSCAN] 样本数量: {len(sampled_pixels_normalized)}, eps={eps}, min_samples={min_samples}")

        # DBSCAN聚类
        dbscan = DBSCAN(eps=eps, min_samples=min_samples)
        labels = dbscan.fit_predict(sampled_pixels_normalized)

        # 统计聚类结果
        unique_labels, cluster_sizes = np.unique(labels, return_counts=True)
        n_clusters = len(unique_labels) - (1 if -1 in unique_labels else 0)

        print(f"[DBSCAN] 找到 {n_clusters} 个簇，噪声点: {np.sum(labels == -1)}")

        if n_clusters == 0:
            # 如果没有簇，使用均值
            non_noise_pixels = sampled_pixels[labels != -1]
            if len(non_noise_pixels) > 0:
                rgb = np.mean(non_noise_pixels, axis=0).astype(int)
            else:
                rgb = np.mean(sampled_pixels, axis=0).astype(int)
            r, g, b = rgb[0] / 255.0, rgb[1] / 255.0, rgb[2] / 255.0
            h, s, v = colorsys.rgb_to_hsv(r, g, b)
            return np.array([h * 360, s * 100, v * 100]), rgb

        # 计算每个簇的中心
        cluster_centers_rgb = []
        valid_cluster_sizes = []

        for label in unique_labels:
            if label == -1:
                continue
            cluster_points = sampled_pixels[labels == label]
            cluster_center = np.mean(cluster_points, axis=0).astype(int)
            cluster_centers_rgb.append(cluster_center)
            idx = np.where(unique_labels == label)[0][0]
            valid_cluster_sizes.append(cluster_sizes[idx])

        cluster_centers_rgb = np.array(cluster_centers_rgb)
        valid_cluster_sizes = np.array(valid_cluster_sizes)

        # 转换为HSV并合并相似颜色 - 跟444.py一致
        cluster_centers_hsv = rgb_to_hsv_array(cluster_centers_rgb)

        # 打印每个簇的信息 - 跟444.py一致
        print("[DBSCAN] 聚类结果 (RGB -> HSV):")
        for i, (rgb, hsv, size) in enumerate(zip(cluster_centers_rgb, cluster_centers_hsv, valid_cluster_sizes)):
            print(f"  簇 {i}: RGB{tuple(rgb)} -> HSV({hsv[0]:.1f}, {hsv[1]:.1f}, {hsv[2]:.1f}), 像素数: {size}")

        merged_colors_hsv, merged_sizes = merge_similar_colors_hsv(
            cluster_centers_hsv, valid_cluster_sizes,
            hue_threshold=8, saturation_threshold=10, value_threshold=10
        )

        print(f"[DBSCAN] 合并后颜色数: {len(merged_colors_hsv)}")
        for i, (hsv, size) in enumerate(zip(merged_colors_hsv, merged_sizes)):
            print(f"  组 {i}: HSV({hsv[0]:.1f}, {hsv[1]:.1f}, {hsv[2]:.1f}), 总像素数: {size}")

        # [v3.8.26] 优先选择"红色"簇（H在红色范围 + 足够饱和度）
        # 红色的H值：0°~25° 或 340°~360°（色相环两端）
        # 问题：之前只看饱和度，选到了品红色(H=335°)而不是红色(H=10°)
        # [v3.8.27] 提高饱和度阈值到70，过滤掉水域边缘的低饱和度粉色
        MIN_SATURATION = 70  # 饱和度阈值（真正的红色路径S应该>70）

        def is_red_hue(h):
            """判断色相是否在红色范围"""
            return (0 <= h <= 25) or (340 <= h <= 360)

        if len(merged_sizes) > 0:
            # 找到红色簇（H在红色范围 + S足够高）
            red_indices = [i for i, hsv in enumerate(merged_colors_hsv)
                          if is_red_hue(hsv[0]) and hsv[1] >= MIN_SATURATION]

            if red_indices:
                # 从红色簇中选最大的
                red_sizes = [merged_sizes[i] for i in red_indices]
                best_idx_in_filtered = np.argmax(red_sizes)
                dominant_idx = red_indices[best_idx_in_filtered]
                dominant_color_hsv = merged_colors_hsv[dominant_idx]
                print(f"[DBSCAN] 选择红色簇(H在红色范围+S>={MIN_SATURATION}): 组{dominant_idx}, 像素数{merged_sizes[dominant_idx]}")
            else:
                # [v3.8.27] 没有红色簇，说明U-Net掩膜区域不包含红色路径
                # 此时应该回退到HSV方案，而不是选错误的颜色
                print(f"[DBSCAN] [!] U-Net掩膜区域内无红色簇(S>={MIN_SATURATION})，建议使用HSV方案")
                # 回退到最大簇（但标记为不可靠）
                dominant_idx = np.argmax(merged_sizes)
                dominant_color_hsv = merged_colors_hsv[dominant_idx]
                print(f"[DBSCAN] [!] 回退到最大簇: 组{dominant_idx}（可能不准确）")

            # HSV转回RGB
            h, s, v = dominant_color_hsv
            r, g, b = colorsys.hsv_to_rgb(h / 360, s / 100, v / 100)
            dominant_color_rgb = np.array([r * 255, g * 255, b * 255]).astype(int)

            print(f"[DBSCAN] 主要颜色: HSV({h:.1f}, {s:.1f}, {v:.1f}) -> RGB{tuple(dominant_color_rgb)}")
            return dominant_color_hsv, dominant_color_rgb

        return np.array([0, 0, 0]), np.array([0, 0, 0])

    def color_segmentation_direct(self, original_img, dominant_color, tolerance=10):
        """
        使用主颜色进行颜色分割(矢量化操作 - 高性能) - RGB空间
        [已废弃] 建议使用color_segmentation_hsv

        参数:
        original_img: 原始图像 (PIL.Image 或 numpy数组)
        dominant_color: 主颜色 RGB [R, G, B]
        tolerance: 容差(像素值差异阈值)

        返回:
        segmentation_mask: 分割掩膜 (True=路径, False=背景)
        """
        # 转换为numpy数组
        if isinstance(original_img, Image.Image):
            img_array = np.array(original_img)
        else:
            img_array = original_img

        # 矢量化操作: 计算所有像素与主颜色的差异
        diff = np.abs(img_array - dominant_color)

        # 所有通道差异都 <= tolerance 的像素视为路径
        segmentation_mask = np.all(diff <= tolerance, axis=2)

        return segmentation_mask

    def color_segmentation_hsv(self, original_img, dominant_color_hsv):
        """
        [v3.8.24] 使用HSV颜色空间进行分割 - 照搬444.py的color_segmentation_using_dominant_color
        比RGB分割更准确，特别是对于不同光照条件

        参数:
        original_img: 原始PIL图像
        dominant_color_hsv: 主要颜色 HSV [H(0-360), S(0-100), V(0-100)]

        返回:
        segmentation_mask: 分割掩膜 (True=路径, False=背景)
        """
        # 将图像转换为HSV
        if isinstance(original_img, Image.Image):
            hsv_img = original_img.convert('HSV')
        else:
            hsv_img = Image.fromarray(original_img).convert('HSV')

        hsv_array = np.array(hsv_img, dtype=np.float32)

        # 将HSV图像归一化到我们的范围 (PIL的HSV范围是0-255)
        h_normalized = hsv_array[:, :, 0] * 360.0 / 255.0  # H: 0-255 -> 0-360
        s_normalized = hsv_array[:, :, 1] * 100.0 / 255.0  # S: 0-255 -> 0-100
        v_normalized = hsv_array[:, :, 2] * 100.0 / 255.0  # V: 0-255 -> 0-100

        hsv_image = np.stack([h_normalized, s_normalized, v_normalized], axis=-1)

        # 获取主要颜色的HSV值
        h_dominant, s_dominant, v_dominant = dominant_color_hsv

        # 设置基础容差 - 跟444.py完全一致
        base_h_tolerance = 15  # H通道容差
        base_s_tolerance = 25  # S通道容差
        base_v_tolerance = 30  # V通道容差

        # 根据主要颜色的特性动态调整容差
        # 如果饱和度较低，可能需要更宽的容差
        if s_dominant < 30:
            s_tolerance_multiplier = 1.5
        else:
            s_tolerance_multiplier = 1.0

        # 如果明度较低或较高，可能需要调整容差
        if v_dominant < 20 or v_dominant > 80:
            v_tolerance_multiplier = 1.3
        else:
            v_tolerance_multiplier = 1.0

        # 计算最终容差
        h_tolerance = base_h_tolerance
        s_tolerance = base_s_tolerance * s_tolerance_multiplier
        v_tolerance = base_v_tolerance * v_tolerance_multiplier

        print(f"[HSV分割] 主色: HSV({h_dominant:.1f}, {s_dominant:.1f}, {v_dominant:.1f})")
        print(f"[HSV分割] 容差: H±{h_tolerance:.1f}, S±{s_tolerance:.1f}, V±{v_tolerance:.1f}")

        # 计算颜色差异（考虑色相的循环特性，0和360是同一个颜色）
        h_diff = np.minimum(
            np.abs(hsv_image[:, :, 0] - h_dominant),
            360.0 - np.abs(hsv_image[:, :, 0] - h_dominant)
        )
        s_diff = np.abs(hsv_image[:, :, 1] - s_dominant)
        v_diff = np.abs(hsv_image[:, :, 2] - v_dominant)

        # 使用容差条件创建分割掩膜
        segmentation_mask = (h_diff <= h_tolerance) & \
                            (s_diff <= s_tolerance) & \
                            (v_diff <= v_tolerance)

        print(f"[HSV分割] 分割出 {np.sum(segmentation_mask)} 个像素")
        return segmentation_mask

    def get_segmentation_coordinates(self, segmentation_mask):
        """
        获取分割结果中所有像素的坐标(矢量化操作)

        参数:
        segmentation_mask: 分割掩膜 (True/False数组)

        返回:
        coordinates: 坐标列表 [(x, y), ...]
        """
        # 使用NumPy的where函数一次性提取
        y_coords, x_coords = np.where(segmentation_mask)
        coordinates = list(zip(x_coords.tolist(), y_coords.tolist()))
        return coordinates

    def extract_path_pixels(self, image, tolerance=2, use_corner_mask=True):
        """
        [v3.8.24] 完整的路径像素提取流程 - 使用HSV分割（照搬444.py）

        参数:
        image: 输入图像 (PIL.Image 或 numpy数组)
        tolerance: 颜色分割容差 (HSV模式下此参数被忽略，使用动态容差)
        use_corner_mask: 是否使用角落掩膜

        返回:
        {
            'coordinates': [(x, y), ...],  # 路径像素坐标
            'mask': segmentation_mask,     # 最终分割掩膜
            'dominant_color': [R, G, B],   # 主颜色RGB
            'dominant_color_hsv': [H, S, V], # 主颜色HSV
            'unet_mask': binary_mask       # U-Net预测掩膜
        }
        """
        if not self.model_loaded:
            raise RuntimeError("U-Net模型未加载")

        print("[U-Net] 开始路径提取 (v3.8.24 - HSV分割)...")

        # 1. 预处理图像
        image_array, original_size, original_img = self.preprocess_image(image)
        print(f"[U-Net] 图像预处理完成: {original_size} → {self.target_size}")

        # 2. U-Net预测掩膜
        predicted_mask = self.predict_mask(image_array)
        print(f"[U-Net] 掩膜预测完成")

        # 3. 后处理掩膜(调整到原始尺寸)
        predicted_mask_resized = self.postprocess_mask(predicted_mask, original_size)
        print(f"[U-Net] 掩膜已调整到原始尺寸: {original_size}")

        # 4. 可选: 添加角落掩膜
        if use_corner_mask:
            masked_prediction = self.add_black_mask_to_corner(predicted_mask_resized)
            print(f"[U-Net] 已添加角落掩膜")
        else:
            masked_prediction = predicted_mask_resized

        # 5. 从U-Net候选区域动态提取主颜色。该方法内部会在DBSCAN不可用时降级。
        dominant_color_hsv, dominant_color_rgb = self.get_dominant_color_dbscan(
            original_img,
            masked_prediction
        )
        print(f"[U-Net] DBSCAN动态提取主颜色: RGB{tuple(dominant_color_rgb)}")

        # 6. [v3.8.24] 使用HSV颜色空间进行分割 - 跟444.py一致
        color_segmentation_mask = self.color_segmentation_hsv(
            original_img,
            dominant_color_hsv
        )

        # 7. 获取分割结果中所有像素的坐标
        coordinates = self.get_segmentation_coordinates(color_segmentation_mask)
        print(f"[U-Net] 提取到 {len(coordinates)} 个路径像素")

        return {
            'coordinates': coordinates,
            'mask': color_segmentation_mask,
            'dominant_color': dominant_color_rgb.tolist(),
            'dominant_color_hsv': dominant_color_hsv.tolist(),
            'unet_mask': predicted_mask,
            'pixel_count': len(coordinates)
        }


# ==================== 工具函数 ====================

def visualize_result(original_img, result, output_path='unet_result.png'):
    """
    可视化U-Net分割结果

    参数:
    original_img: 原始图像
    result: extract_path_pixels的返回结果
    output_path: 输出图像路径
    """
    if isinstance(original_img, Image.Image):
        img_array = np.array(original_img).copy()
    else:
        img_array = original_img.copy()

    # 在原图上标记路径像素(红色)
    mask = result['mask']
    img_array[mask] = [255, 0, 0]  # 红色标记

    # 保存结果
    result_img = Image.fromarray(img_array)
    result_img.save(output_path)
    print(f"[可视化] 结果已保存: {output_path}")


# ==================== 测试代码 ====================

def test_unet_service():
    """测试U-Net服务"""
    # 模型路径 - 使用相对路径
    MODEL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'models', 'best_model_20250914_070253.h5')

    # 测试图像路径 - 使用相对路径
    TEST_IMAGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'test_images', '045.png')

    if not os.path.exists(MODEL_PATH):
        print(f"[ERROR] 模型文件不存在: {MODEL_PATH}")
        return

    if not os.path.exists(TEST_IMAGE):
        print(f"[ERROR] 测试图像不存在: {TEST_IMAGE}")
        return

    # 创建U-Net服务
    unet_service = UNetSegmentationService(MODEL_PATH)

    # 加载测试图像
    test_img = Image.open(TEST_IMAGE)
    print(f"[测试] 加载图像: {test_img.size}")

    # 提取路径像素
    result = unet_service.extract_path_pixels(test_img, tolerance=2)

    # 输出结果
    print(f"\n[结果] 路径像素数量: {result['pixel_count']}")
    print(f"[结果] 主颜色: RGB{tuple(result['dominant_color'])}")
    print(f"[结果] 前10个坐标: {result['coordinates'][:10]}")

    # 可视化结果
    visualize_result(test_img, result, 'unet_test_result.png')


if __name__ == "__main__":
    if TENSORFLOW_AVAILABLE:
        test_unet_service()
    else:
        print("[ERROR] 请先安装TensorFlow: pip install tensorflow")
