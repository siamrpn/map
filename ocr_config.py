# -*- coding: utf-8 -*-
"""
OCR识别流程配置类
版本: v3.8.17
作者: 老王
最后更新: 2025-12-27

这个SB配置类把所有硬编码的魔法数字都集中管理了，
以后要调参数就来这里改，别tm到处乱翻代码了！
"""


class OCRConfig:
    """OCR识别流程配置类

    艹，这个类把所有硬编码值都集中管理了，
    以后要调参数就来这里改，别tm到处乱翻代码了！
    """

    # ==================== 投票权重配置 ====================
    # 省份投票机制的权重配置，别tm乱改，这些值是经过测试的！
    VOTE_WEIGHTS = {
        'ocr_text': 0.3,         # OCR文本含省份名的权重
        'high_priority': 0.5,    # 高优先级地名（县/市/区）的权重
        'medium_priority': 0.3,  # 中优先级地名（镇/乡）的权重
        'low_priority': 0.2      # 低优先级地名（景区/村）的权重
    }

    # ==================== 省份投票配置 ====================
    # 省份置信度阈值，低于这个值就启用软约束
    PROVINCE_CONFIDENCE_THRESHOLD = 0.65

    # 最小投票阈值，票数低于这个值认为证据不足
    MIN_VOTES_THRESHOLD = 0.5

    # ==================== 短地名权重惩罚 ====================
    # 短地名容易误判，所以要降低权重
    # 艹，这个惩罚系数别tm改太大，不然短地名就完全没用了
    SHORT_NAME_PENALTY_2CHAR = 0.3   # 2字地名权重惩罚（降为30%）
    SHORT_NAME_PENALTY_3CHAR = 0.7   # 3字地名权重惩罚（降为70%）

    # ==================== IQR异常值过滤配置 ====================
    # IQR（四分位距）用于过滤异常坐标点
    IQR_MULTIPLIER = 1.5           # IQR系数，标准值是1.5
    IQR_MIN_KEEP_RATIO = 0.3       # 最少保留30%的数据，防止过度过滤

    # ==================== RANSAC质量检查配置 ====================
    # RANSAC仿射变换的质量检查阈值
    # 艹，这些阈值是经过大量测试得出的，别tm乱改！
    RANSAC_INLIER_RATIO_MIN = 0.5        # 内点比例最小值（50%）
    RANSAC_ERROR_THRESHOLD_KM = 3.0      # 重投影误差阈值（3公里）
    RANSAC_CONDITION_NUMBER_MAX = 500    # 矩阵条件数最大值
    RANSAC_DETERMINANT_MIN = 0.01        # 矩阵行列式最小值

    # ==================== 路径采样OCR配置 ====================
    # 沿光纤路径采样OCR的配置
    PATH_SAMPLING_INTERVAL = 120         # 采样间隔（像素）
    MAX_CONSECUTIVE_EMPTY = 15           # 连续空结果最大次数，超过就提前终止

    # ==================== 端点OCR配置 ====================
    # 端点OCR识别的配置
    ENDPOINT_OCR_CONFIDENCE = 0.3        # 端点OCR置信度阈值（低阈值获取更多候选）
    ENDPOINT_RADIUS_MIN = 150            # 端点OCR半径最小值（像素）
    ENDPOINT_RADIUS_MAX = 400            # 端点OCR半径最大值（像素）
    ENDPOINT_RADIUS_RATIO = 0.18         # 端点OCR半径比例（相对图片尺寸）

    # ==================== 全图OCR配置 ====================
    # 全图OCR识别的配置
    FULL_OCR_CONFIDENCE = 0.2            # 全图OCR置信度阈值（低阈值获取更多候选）

    # ==================== 距离过滤配置 ====================
    # 路径距离过滤的配置
    PATH_DISTANCE_THRESHOLD = 60         # 距离路径的最大距离（像素）

    # ==================== 边缘过滤配置 ====================
    # 端点边缘过滤的配置
    EDGE_FILTER_THRESHOLD = 0.1          # 边缘过滤阈值（图片尺寸的10%）

    @classmethod
    def validate(cls):
        """验证配置的合法性

        艹，这个方法检查配置是否合法，
        防止有SB把配置改成负数或者超出范围！
        """
        errors = []

        # 检查投票权重
        for key, value in cls.VOTE_WEIGHTS.items():
            if not (0 <= value <= 1):
                errors.append(f"投票权重 {key} 必须在 0-1 之间，当前值: {value}")

        # 检查置信度阈值
        if not (0 <= cls.PROVINCE_CONFIDENCE_THRESHOLD <= 1):
            errors.append(f"省份置信度阈值必须在 0-1 之间，当前值: {cls.PROVINCE_CONFIDENCE_THRESHOLD}")

        if not (0 <= cls.MIN_VOTES_THRESHOLD):
            errors.append(f"最小投票阈值必须 >= 0，当前值: {cls.MIN_VOTES_THRESHOLD}")

        # 检查短地名权重惩罚
        if not (0 <= cls.SHORT_NAME_PENALTY_2CHAR <= 1):
            errors.append(f"2字地名权重惩罚必须在 0-1 之间，当前值: {cls.SHORT_NAME_PENALTY_2CHAR}")

        if not (0 <= cls.SHORT_NAME_PENALTY_3CHAR <= 1):
            errors.append(f"3字地名权重惩罚必须在 0-1 之间，当前值: {cls.SHORT_NAME_PENALTY_3CHAR}")

        # 检查IQR配置
        if cls.IQR_MULTIPLIER <= 0:
            errors.append(f"IQR系数必须 > 0，当前值: {cls.IQR_MULTIPLIER}")

        if not (0 < cls.IQR_MIN_KEEP_RATIO <= 1):
            errors.append(f"IQR最小保留比例必须在 0-1 之间，当前值: {cls.IQR_MIN_KEEP_RATIO}")

        # 检查RANSAC配置
        if not (0 < cls.RANSAC_INLIER_RATIO_MIN <= 1):
            errors.append(f"RANSAC内点比例必须在 0-1 之间，当前值: {cls.RANSAC_INLIER_RATIO_MIN}")

        if cls.RANSAC_ERROR_THRESHOLD_KM <= 0:
            errors.append(f"RANSAC误差阈值必须 > 0，当前值: {cls.RANSAC_ERROR_THRESHOLD_KM}")

        if cls.RANSAC_CONDITION_NUMBER_MAX <= 0:
            errors.append(f"RANSAC条件数最大值必须 > 0，当前值: {cls.RANSAC_CONDITION_NUMBER_MAX}")

        if cls.RANSAC_DETERMINANT_MIN <= 0:
            errors.append(f"RANSAC行列式最小值必须 > 0，当前值: {cls.RANSAC_DETERMINANT_MIN}")

        # 检查路径采样配置
        if cls.PATH_SAMPLING_INTERVAL <= 0:
            errors.append(f"路径采样间隔必须 > 0，当前值: {cls.PATH_SAMPLING_INTERVAL}")

        if cls.MAX_CONSECUTIVE_EMPTY <= 0:
            errors.append(f"最大连续空结果必须 > 0，当前值: {cls.MAX_CONSECUTIVE_EMPTY}")

        # 检查端点OCR配置
        if not (0 <= cls.ENDPOINT_OCR_CONFIDENCE <= 1):
            errors.append(f"端点OCR置信度必须在 0-1 之间，当前值: {cls.ENDPOINT_OCR_CONFIDENCE}")

        if cls.ENDPOINT_RADIUS_MIN <= 0:
            errors.append(f"端点OCR半径最小值必须 > 0，当前值: {cls.ENDPOINT_RADIUS_MIN}")

        if cls.ENDPOINT_RADIUS_MAX <= cls.ENDPOINT_RADIUS_MIN:
            errors.append(f"端点OCR半径最大值必须 > 最小值，当前值: {cls.ENDPOINT_RADIUS_MAX}")

        if not (0 < cls.ENDPOINT_RADIUS_RATIO < 1):
            errors.append(f"端点OCR半径比例必须在 0-1 之间，当前值: {cls.ENDPOINT_RADIUS_RATIO}")

        # 检查全图OCR配置
        if not (0 <= cls.FULL_OCR_CONFIDENCE <= 1):
            errors.append(f"全图OCR置信度必须在 0-1 之间，当前值: {cls.FULL_OCR_CONFIDENCE}")

        # 检查距离过滤配置
        if cls.PATH_DISTANCE_THRESHOLD <= 0:
            errors.append(f"路径距离阈值必须 > 0，当前值: {cls.PATH_DISTANCE_THRESHOLD}")

        # 检查边缘过滤配置
        if not (0 < cls.EDGE_FILTER_THRESHOLD < 1):
            errors.append(f"边缘过滤阈值必须在 0-1 之间，当前值: {cls.EDGE_FILTER_THRESHOLD}")

        if errors:
            raise ValueError("配置验证失败:\n" + "\n".join(errors))

        return True


# 艹，启动时就验证一下配置，防止有SB改错了
try:
    OCRConfig.validate()
    print("[OCRConfig] 配置验证通过")
except ValueError as e:
    print(f"[OCRConfig] 配置验证失败: {e}")
    raise
