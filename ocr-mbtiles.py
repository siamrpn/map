# -*- coding: utf-8 -*-
"""
光纤链路专用OCR服务 (Fiber Link OCR Service)

专门用于光纤链路识别的高级OCR服务。

核心功能:
1. 路径采样OCR: 沿光纤路径多点采样识别地名
2. 端点OCR: 识别链路起点和终点地名
3. SIFT+FLANN瓦片匹配: 精准坐标转换
4. 智能降级策略: RANSAC仿射变换锚点坐标转换 (最新)
5. bbox_center锚点支持: OCR地名边界框中心点 (最新)
6. 地图截图服务: 地图区域截图

技术栈:
- OCR: PaddleOCR
- 瓦片匹配: SIFT+FLANN+RANSAC
- 坐标转换: Web墨卡托投影 (EPSG:3857)
- 地名匹配: MBTiles + 高德API

端口: 5000
版本: 3.0 (光纤链路专用版)
状态: 生产使用中

作者: Claude Code
最后更新: 2025-11-27
"""

# === Windows环境UTF-8编码支持 ===
# 必须在最开始设置，避免GBK编码错误
import sys
import io as _io
if sys.platform == 'win32':
    sys.stdout = _io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    sys.stderr = _io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

# === 标准库导入 ===
import base64
import io
import math
import os
import sqlite3
import sys
import threading
import time
from collections import defaultdict

# [!] 重要：禁用PaddlePaddle和TensorFlow的OneDNN，避免冲突
# 必须在导入任何深度学习库之前设置！
os.environ['FLAGS_use_mkldnn'] = 'false'  # 禁用PaddlePaddle OneDNN
os.environ['TF_ENABLE_ONEDNN_OPTS'] = '0'  # 禁用TensorFlow OneDNN
print("[INFO] 已禁用PaddlePaddle OneDNN (FLAGS_use_mkldnn=false)")
print("[INFO] 已禁用TensorFlow OneDNN (TF_ENABLE_ONEDNN_OPTS=0)")

# === 第三方库导入 ===
import cv2
import jionlp as jio
import numpy as np
from dotenv import load_dotenv
from scipy.optimize import minimize, differential_evolution
from flask import Flask, request, jsonify, make_response
from PIL import Image

# === 本地模块导入 ===
sys.path.append("./utils")
from amap_place_api import AmapPlaceAPI
from config_loader import get_config
from multi_map_api import init_multi_map_api, search_location_multi_api, get_multi_api_manager
from utils.Curve_discrete_point_sorting import find_curve_path, find_curve_path_set_endpoint
from utils.color_separation import color_separation_hsv
from utils.path_graph_extractor import (
    PathSelectionError,
    extract_main_path_bfs,
    scale_path_selection_to_image,
    select_path_between_points,
)
from skimage import morphology  # 骨架化需要
from utils.paddle_ocr_test import PaddleOCRProcessor, clean_location_text, remove_outliers
from utils.tile_cat import get_tiles, matching
from mercator_utils import latlon_to_mercator, mercator_to_latlon
from path_midpoint_calculator import (
    calculate_endpoint_midpoint_lnglat,
    calculate_path_midpoint_lnglat,
    constrain_path_lnglat_to_endpoints,
    interpolate_path_lnglat_by_pixel_length,
    select_endpoint_pair,
)

# [v3.8.17] 添加坐标转换工具
sys.path.append(os.path.join(os.path.dirname(__file__), 'The_project_to_be_transplanted/utils'))
from CoordTransform import LngLatTransfer

# [v3.8.17] 添加OCR配置类
from ocr_config import OCRConfig

# 加载环境变量
load_dotenv()

# 加载配置文件
config = get_config()

# === 尝试导入U-Net分割服务（可选依赖） ===
try:
    from unet_segmentation import TENSORFLOW_AVAILABLE, UNetSegmentationService
    UNET_AVAILABLE = bool(TENSORFLOW_AVAILABLE)
except Exception:
    UNET_AVAILABLE = False
    print("[WARN] U-Net服务不可用 (TensorFlow未安装或unet_segmentation.py缺失)")

# === Flask应用初始化 ===
app = Flask(__name__)

@app.after_request
def add_cors_headers(response):
    response.headers['Access-Control-Allow-Origin'] = '*'
    response.headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS'
    response.headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Requested-With'
    return response

@app.before_request
def handle_options():
    if request.method == 'OPTIONS':
        resp = make_response('', 200)
        resp.headers['Access-Control-Allow-Origin'] = '*'
        resp.headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS'
        resp.headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Requested-With'
        return resp

# === 全局变量 ===
# 文件路径
MBTILES_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'china_map.mbtiles')
# U-Net模型路径从config读取，别tm硬编码！
UNET_MODEL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), config.get('unet.model_path', 'models/best_model_20251010_213120.h5'))

# 验证MBTiles文件存在
if not os.path.exists(MBTILES_PATH):
    print(f"[WARN] MBTiles文件不存在: {MBTILES_PATH}")

# 全局实例
mbtiles_conn = None  # MBTiles数据库连接（主线程初始化检查用）
_mbtiles_local = threading.local()  # [v3.8.3] 线程本地存储，每个线程独立连接

# [v3.8.17] 坐标转换器实例
# 用于GCJ-02（火星坐标）→ WGS-84（GPS坐标）转换
# MBTiles数据库存储的是GCJ-02坐标，需要转换为WGS-84传给前端Leaflet
_coord_converter = LngLatTransfer()
ocr_processor = None  # OCR处理器实例
amap_api = None  # 高德API客户端（向后兼容）
unet_service = None  # U-Net服务实例（可选）
multi_api_manager = None  # [*] 多API管理器（高德+百度+腾讯并行查询）

# 线程锁
ocr_lock = threading.Lock()  # OCR处理锁，防止并发访问
screenshot_lock = threading.Lock()  # 地图截图任务锁

# 地图截图任务存储
screenshot_tasks = {}
SCREENSHOT_TASK_EXPIRE_SECONDS = 3600  # [v3.8.3] 截图任务过期时间（1小时）


def cleanup_expired_screenshot_tasks():
    """[v3.8.3] 清理过期的截图任务，防止内存泄漏

    删除条件：已完成且超过1小时的任务
    调用时机：创建新任务时自动调用
    """
    now = time.time()
    expired_ids = []

    for task_id, task in screenshot_tasks.items():
        # 只清理已完成的任务
        if task.get('status') == 'completed':
            completed_at = task.get('completed_at', task.get('created_at', 0))
            if now - completed_at > SCREENSHOT_TASK_EXPIRE_SECONDS:
                expired_ids.append(task_id)
        # 清理超过2小时还未完成的任务（可能是僵尸任务）
        elif now - task.get('created_at', 0) > SCREENSHOT_TASK_EXPIRE_SECONDS * 2:
            expired_ids.append(task_id)

    for task_id in expired_ids:
        del screenshot_tasks[task_id]

    if expired_ids:
        print(f"[截图任务] 清理了{len(expired_ids)}个过期任务")


# ============================================================
# 初始化函数
# ============================================================

def init_mbtiles():
    """初始化MBTiles连接"""
    global mbtiles_conn
    try:
        print(f"正在连接MBTiles: {MBTILES_PATH}")
        mbtiles_conn = sqlite3.connect(MBTILES_PATH, check_same_thread=False)
        cursor = mbtiles_conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM regions")
        count = cursor.fetchone()[0]
        print(f"[OK] MBTiles连接成功, regions表有 {count} 条地名数据")
        return True
    except Exception as e:
        print(f"[ERROR] MBTiles连接失败: {e}")
        return False


def get_mbtiles_conn():
    """[v3.8.3] 获取当前线程的MBTiles连接（线程安全）

    每个线程首次调用时会创建独立连接，后续调用复用该连接。
    这样避免了多线程共享同一连接导致的游标混乱问题。
    """
    if not hasattr(_mbtiles_local, 'conn') or _mbtiles_local.conn is None:
        _mbtiles_local.conn = sqlite3.connect(MBTILES_PATH, check_same_thread=False)
    return _mbtiles_local.conn


def init_ocr():
    """初始化OCR处理器(全局单例)"""
    global ocr_processor
    try:
        print("[INFO] 正在初始化PaddleOCR模型...")
        ocr_processor = PaddleOCRProcessor()
        print("[OK] PaddleOCR初始化成功")
        return True
    except Exception as e:
        print(f"[ERROR] PaddleOCR初始化失败: {e}")
        return False

def init_unet():
    """初始化U-Net服务(可选)"""
    global unet_service

    unet_service = None

    if not UNET_AVAILABLE:
        print("[INFO] U-Net服务不可用,跳过初始化")
        return False

    if not os.path.exists(UNET_MODEL_PATH):
        print(f"[WARN] U-Net模型文件不存在: {UNET_MODEL_PATH}")
        print("[INFO] U-Net功能将不可用")
        return False

    try:
        print("[INFO] 正在初始化U-Net模型...")
        service = UNetSegmentationService(UNET_MODEL_PATH)
        if not service.model_loaded or service.model is None:
            print('[ERROR] U-Net模型未成功加载')
            return False
        unet_service = service
        print("[OK] U-Net初始化成功")
        return True
    except Exception as e:
        print(f"[ERROR] U-Net初始化失败: {e}")
        return False


def skeletonize_mask(mask):
    """
    [v3.8.33] 骨架化处理 - 和原版D:\\map_v3一致

    为什么需要骨架化？
    - UNet+HSV分割出的路径是"宽线"（好几像素宽）
    - find_curve_path用distance_limit=10串联点
    - 宽线上的点横向分布，排序时容易横跳，导致大量点丢失
    - 骨架化把宽线变成单像素细线，点之间距离1-2像素
    - 这样排序时所有点都能被正确串联

    流程：
    1. 膨胀（填补小空洞）
    2. 连通域分析（保留最大区域，去除噪点）
    3. 骨架化（细化成单像素宽度）

    Args:
        mask: 二值掩膜（bool或uint8）

    Returns:
        skeleton: 骨架化后的掩膜（uint8, 0或255）
    """
    # 转换为uint8
    mask_uint8 = (mask.astype(np.uint8) * 255) if mask.max() <= 1 else mask.astype(np.uint8)

    # 1. 膨胀（填补小空洞）
    kernel = np.ones((3, 3), np.uint8)
    dilated = cv2.dilate(mask_uint8, kernel, iterations=1)

    # 2. 连通域分析，保留最大区域
    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(dilated, connectivity=8)

    if num_labels <= 1:
        print("[骨架化] 没有检测到连通区域")
        return mask_uint8

    # 找到最大的非背景区域
    areas = [stats[i, cv2.CC_STAT_AREA] for i in range(num_labels)]
    areas[0] = 0  # 背景区域面积设为0
    max_index = np.argmax(areas)

    print(f"[骨架化] 连通域数量: {num_labels - 1}, 最大区域面积: {areas[max_index]}")

    # 只保留最大区域
    image_filtered = np.zeros_like(dilated)
    image_filtered[labels == max_index] = 1

    # 3. 骨架化
    skeleton = morphology.skeletonize(image_filtered > 0)
    skeleton_uint8 = skeleton.astype(np.uint8) * 255

    print(f"[骨架化] 完成: {np.sum(mask_uint8 > 0)} -> {np.sum(skeleton_uint8 > 0)} 像素")

    return skeleton_uint8


def _legacy_order_curve_path(points_array, distance_limit=10):
    """保留旧排序逻辑，作为回退方案。"""
    if points_array is None or len(points_array) == 0:
        return []

    sorted_path = find_curve_path(points_array, distance_limit)
    if len(sorted_path) < 2:
        return np.array(sorted_path).tolist()

    sorted_path = np.array(
        find_curve_path_set_endpoint(
            points_array,
            sorted_path[-1],
            distance_limit
        )
    )
    sorted_path = np.flip(sorted_path, axis=0)
    return sorted_path.tolist()


def order_curve_path(
    binary_mask=None,
    points_array=None,
    distance_limit=10,
    order_method='bfs',
    min_points=10,
    already_skeletonized=False,
    path_selection=None,
    return_metadata=False,
):
    """
    统一路径排序入口：
    - bfs: 基于骨架图图搜索提取主路径，天然抑制环路
    - legacy: 旧版KDTree近邻排序
    """
    if points_array is None and binary_mask is not None:
        ys, xs = np.where(binary_mask > 0)
        points_array = np.array([[int(x), int(y)] for x, y in zip(xs, ys)])

    if points_array is None or len(points_array) == 0:
        empty_result = ([], 'empty', None)
        return empty_result if return_metadata else empty_result[:2]

    if path_selection is not None:
        if binary_mask is None:
            raise PathSelectionError(
                'NO_PATH_MASK',
                '人工起终点选路需要完整的链路掩膜',
            )
        selected = select_path_between_points(
            binary_mask,
            path_selection['start_pixel'],
            path_selection['end_pixel'],
            max_snap_distance=path_selection.get('max_snap_distance_pixels', 120),
            connectivity=8,
        )
        selected_path = selected.pop('path')
        result = (selected_path, 'manual_bfs', selected)
        return result if return_metadata else result[:2]

    if order_method == 'bfs' and binary_mask is not None:
        bfs_mask = (binary_mask > 0).astype(np.uint8) * 255
        if not already_skeletonized:
            bridge_kernel = np.ones((3, 3), np.uint8)
            bfs_mask = cv2.dilate(bfs_mask, bridge_kernel, iterations=1)
            bfs_mask = morphology.skeletonize(bfs_mask > 0).astype(np.uint8) * 255

        bfs_path = extract_main_path_bfs(bfs_mask, connectivity=8)
        if len(bfs_path) >= min_points:
            result = (bfs_path, 'bfs', None)
            return result if return_metadata else result[:2]
        print(f"[路径排序] [WARN] BFS路径点过少({len(bfs_path)})，回退legacy排序")

    legacy_path = _legacy_order_curve_path(points_array, distance_limit=distance_limit)
    result = (legacy_path, 'legacy', None)
    return result if return_metadata else result[:2]

# ========================================
# [v3.8.17] 公共辅助函数
# ========================================

def normalize_province_name(province: str) -> str:
    """标准化省份名称（去除后缀）

    艹，这个函数把省份名称标准化，去掉那些SB的后缀！
    之前这个逻辑重复了4次，老王我终于把它提取出来了！

    Args:
        province: 原始省份名称（如"湖北省"、"广西壮族自治区"）

    Returns:
        标准化后的省份名称（如"湖北"、"广西"）
    """
    return (province.replace('省', '').replace('市', '')
            .replace('壮族自治区', '').replace('维吾尔自治区', '')
            .replace('回族自治区', '').replace('自治区', ''))


def calculate_bbox_center(bbox: list) -> tuple:
    """计算边界框中心点

    艹，这个函数计算边界框的中心坐标，别tm传空列表进来！
    之前这个逻辑重复了4次，老王我终于把它提取出来了！

    Args:
        bbox: 边界框坐标列表 [[x1,y1], [x2,y2], ...]

    Returns:
        (center_x, center_y) 中心点坐标
    """
    if not bbox:
        raise ValueError("艹，边界框不能为空！")

    x_coords = [p[0] for p in bbox]
    y_coords = [p[1] for p in bbox]
    return (sum(x_coords) / len(x_coords), sum(y_coords) / len(y_coords))


# ========================================
# [*] 地名过滤相关辅助函数
# ========================================

# 地名黑名单（非地名词汇）[v3.8.9] 扩展黑名单，过滤更多误识别词汇
PLACE_NAME_BLACKLIST = {
    # 距离单位
    '公里', '米', '千米', '厘米', '分米', 'km', 'KM',
    # 通用设施
    '新华书店', '邮政储蓄', '农业银行', '工商银行', '建设银行',
    '中国银行', '邮政', '加油站', '电信', '移动', '联通',
    # 方向词
    '东', '南', '西', '北', '中', '上', '下', '左', '右',
    # 其他
    '路', '街', '巷', '号', '栋', '楼', '层',
    # [v3.8.9] 新增：道路/建设相关词汇
    '在建', '高速', '国道', '省道', '县道', '乡道', '公路',
    '立交', '收费站', '服务区', '隧道', '大桥', '特大桥',
    # [v3.8.9] 新增：地图图例/标注词汇
    '展区', '景区', '园区', '片区', '山区', '林区', '矿区',
    '开发区', '保护区', '风景区', '示范区', '试验区',
    # [v3.8.9] 新增：常见OCR误识别词汇
    '欢流空', '资乐', '一资乐', '在建一',
    # [v3.8.9] 新增：通用描述词
    '入口', '出口', '起点', '终点', '方向', '往', '至', '经',
    '左转', '右转', '直行', '掉头', '环岛', '匝道'
}
def is_valid_place_name(text, province=None, check_blacklist=True, check_province=True):
    """
    验证地名有效性（增强版）

    Args:
        text: 地名文本
        province: 所在省份（用于省份一致性检查）
        check_blacklist: 是否检查黑名单
        check_province: 是否检查省份一致性

    Returns:
        (is_valid, reason): (是否有效, 原因)
    """
    # 1. 长度检查
    if len(text) < 2:
        return False, "长度太短"
    if len(text) > 10:
        return False, "长度太长"

    # 2. 黑名单检查
    if check_blacklist:
        # 完全匹配
        if text in PLACE_NAME_BLACKLIST:
            return False, f"黑名单词汇"
        # 包含检查（单字黑名单词不单独过滤，但如果整体匹配则过滤）
        for blackword in PLACE_NAME_BLACKLIST:
            if len(blackword) > 1 and blackword in text:
                # 但保留以黑名单词结尾的地名（如"XX路"、"XX街"是地名）
                if text.endswith(blackword) and len(text) > len(blackword):
                    continue
                return False, f"包含黑名单词'{blackword}'"

    # 3. 省份一致性检查（使用JioNLP解析）
    if check_province and province:
        try:
            location = jio.parse_location(text, town_village=True)
            if location:
                # 提取省份
                parsed_province = location.get('province', '')
                if parsed_province and province:
                    # 标准化省份名称（去除"省"、"市"、"自治区"等后缀）
                    省份映射 = {
                        '湖北': '湖北省',
                        '广西': '广西壮族自治区',
                        '辽宁': '辽宁省',
                        '北京': '北京市',
                        '上海': '上海市',
                        '天津': '天津市',
                        '重庆': '重庆市'
                    }

                    # 尝试匹配
                    # [v3.8.17] 使用公共函数
                    province_normalized = normalize_province_name(province)
                    parsed_normalized = normalize_province_name(parsed_province)

                    if province_normalized != parsed_normalized:
                        return False, f"省份不匹配(识别:{parsed_province}, 预期:{province})"
        except Exception as e:
            # JioNLP解析失败不影响结果
            pass

    return True, "有效"


# ========================================
# [*] 两阶段查询 - 地名分类与省份约束 (v3.6新增)
# ========================================

# 地名优先级后缀/关键词
HIGH_PRIORITY_SUFFIXES = ['省', '市', '县', '区']  # 县级以上，高可信度，用于确定省份
MEDIUM_PRIORITY_SUFFIXES = ['镇', '乡', '街道']     # 乡镇级，需要省份约束
SCENIC_KEYWORDS = ['景区', '风景区', '公园', '旅游区', '度假村', '森林公园', '仙境', '湖']  # 景区类，不做JioNLP解析

# ========================================
# [*] v3.8 多证据投票机制 - 省份识别
# ========================================

# 餐饮/店名排除词 - 这些词出现时，不把省份关键词作为地理位置证据
# 例如："北京烤鸭" 不应该认为是在北京
PROVINCE_EXCLUDE_PATTERNS = [
    # 餐饮类
    '烤鸭', '火锅', '拉面', '小吃', '刀削面', '饺子', '面馆', '菜馆',
    '餐厅', '饭店', '酒楼', '美食', '小笼', '汤包', '牛肉面', '凉皮',
    '肉夹馍', '臊子面', '米线', '过桥', '酸菜鱼', '烧烤', '串串',
    # 商业类
    '超市', '商店', '便利店', '百货', '购物', '专卖',
    # 服务类
    '宾馆', '酒店', '旅馆', '客栈', '民宿',
    # 其他可能的误导词
    '特产', '名吃', '风味', '老字号'
]

# 投票权重配置
# [v3.8.17] 投票权重配置（已移到OCRConfig）
# 艹，这些硬编码的魔法数字终于被老王我干掉了！
VOTE_WEIGHTS = OCRConfig.VOTE_WEIGHTS


class ProvinceVoter:
    """
    省份投票器 - 多证据投票确定主要省份

    解决问题：
    1. "北京烤鸭" 不应该让系统认为在北京
    2. 单一证据可能误判，多证据投票更准确
    3. 支持跨省地图，相邻省份也会有票数
    """

    def __init__(self):
        self.votes = {}  # {省份: 票数}
        self.evidence = []  # 记录投票证据，用于调试

    def vote(self, province, weight, source, detail=""):
        """
        为省份投票

        Args:
            province: 省份名（如"安徽省"或"安徽"）
            weight: 投票权重
            source: 证据来源（如"ocr_text", "high_priority"）
            detail: 详细信息（如具体地名）
        """
        if not province:
            return

        # 标准化省份名
        normalized = normalize_province_name(province)
        if not normalized:
            return

        # 累加票数
        self.votes[normalized] = self.votes.get(normalized, 0) + weight

        # 记录证据
        self.evidence.append({
            'province': normalized,
            'weight': weight,
            'source': source,
            'detail': detail
        })

    def get_winner(self, min_votes=OCRConfig.MIN_VOTES_THRESHOLD):  # [v3.8.17] 使用配置类
        """
        获取投票胜出的省份

        Args:
            min_votes: 最小票数阈值，低于此值认为证据不足

        Returns:
            (winner_province, confidence, all_votes):
                winner_province: 胜出省份（标准化名，如"安徽"）
                confidence: 置信度（0-1）
                all_votes: 所有省份的票数字典
        """
        if not self.votes:
            return None, 0, {}

        # 找出票数最高的省份
        sorted_votes = sorted(self.votes.items(), key=lambda x: x[1], reverse=True)
        winner, winner_votes = sorted_votes[0]

        # 计算总票数
        total_votes = sum(self.votes.values())

        # 置信度 = 胜出省份票数 / 总票数
        confidence = winner_votes / total_votes if total_votes > 0 else 0

        # 如果票数不足，返回None
        if winner_votes < min_votes:
            return None, 0, self.votes

        return winner, confidence, self.votes

    def print_results(self):
        """打印投票结果（调试用）"""
        print(f"\n[v3.8省份投票] 投票统计:")
        for province, votes in sorted(self.votes.items(), key=lambda x: x[1], reverse=True):
            print(f"  {province}: {votes:.2f}票")

        winner, confidence, _ = self.get_winner()
        if winner:
            print(f"[v3.8省份投票] 胜出: {winner} (置信度={confidence:.1%})")
        else:
            print(f"[v3.8省份投票] 无明确胜出省份（证据不足）")

        if self.evidence:
            print(f"[v3.8省份投票] 证据明细:")
            for e in self.evidence:
                print(f"  - {e['source']}: {e['province']}+{e['weight']:.1f} ({e['detail']})")


def classify_place_name(name):
    """
    分类地名优先级 (两阶段查询核心函数)

    解决问题：同名地点（如街口镇、中洲镇）在全国多处存在，
    需要先确定主要省份，再用省份约束过滤。

    [*] v3.6.1修复：必须先检查景区关键词，再检查行政区划后缀！
    否则"云溪仙境景区"会因为以"区"结尾被错误分到高优先级。

    Args:
        name: 地名文本

    Returns:
        (priority, query_name):
            priority: 'high'/'medium'/'low'/'default'
            query_name: 查询关键词
    """
    # [*] 1. 最先检查景区类（避免"云溪仙境景区"被当成"区"级行政区划）
    for keyword in SCENIC_KEYWORDS:
        if keyword in name:
            return 'low', name  # 直接用原名搜索，不解析

    # 2. 高优先级：县级以上行政区划（省、市、县、区）
    for suffix in HIGH_PRIORITY_SUFFIXES:
        if name.endswith(suffix):
            return 'high', name

    # 3. 中优先级：乡镇级行政区划（镇、乡、街道）
    for suffix in MEDIUM_PRIORITY_SUFFIXES:
        if name.endswith(suffix):
            return 'medium', name

    # 4. 默认：其他地名，正常JioNLP解析
    return 'default', name


def extract_province_from_mergename(merge_name):
    """
    从mergeName提取省份

    Args:
        merge_name: 完整地名，如"安徽省黄山市徽州区"

    Returns:
        省份名（如"安徽省"）或None
    """
    if not merge_name:
        return None

    # 按优先级顺序查找省份后缀
    for suffix in ['省', '壮族自治区', '维吾尔自治区', '回族自治区', '自治区']:
        idx = merge_name.find(suffix)
        if idx > 0:
            return merge_name[:idx + len(suffix)]

    # 直辖市特殊处理
    for city in ['北京市', '上海市', '天津市', '重庆市']:
        if merge_name.startswith(city):
            return city

    return None


def normalize_province_name(province):
    """
    标准化省份名（去除后缀，方便比较）

    Args:
        province: 省份名，如"浙江省"

    Returns:
        标准化后的省份名，如"浙江"
    """
    if not province:
        return ''

    for suffix in ['省', '市', '壮族自治区', '维吾尔自治区', '回族自治区', '自治区']:
        province = province.replace(suffix, '')

    return province


def extract_province_from_ocr_texts(ocr_texts, voter=None):
    """
    从OCR识别的文本列表中直接提取省份关键词
    例如: "安徽超威电" -> 安徽省

    [*] v3.8更新：添加排除词过滤，避免"北京烤鸭"被误判为北京
    [*] v3.8更新：支持投票器，将提取结果作为投票证据

    Args:
        ocr_texts: OCR识别的文本列表
        voter: ProvinceVoter实例，如果提供则将结果作为投票证据

    Returns:
        (province, confidence): 省份名和置信度
    """
    province_keywords = [
        '北京', '上海', '天津', '重庆',
        '河北', '山西', '辽宁', '吉林', '黑龙江',
        '江苏', '浙江', '安徽', '福建', '江西', '山东',
        '河南', '湖北', '湖南', '广东', '海南',
        '四川', '贵州', '云南', '陕西', '甘肃', '青海',
        '台湾', '内蒙古', '广西', '西藏', '宁夏', '新疆'
    ]
    province_standard = {
        '北京': '北京市', '上海': '上海市', '天津': '天津市', '重庆': '重庆市',
        '河北': '河北省', '山西': '山西省', '辽宁': '辽宁省', '吉林': '吉林省',
        '黑龙江': '黑龙江省', '江苏': '江苏省', '浙江': '浙江省', '安徽': '安徽省',
        '福建': '福建省', '江西': '江西省', '山东': '山东省', '河南': '河南省',
        '湖北': '湖北省', '湖南': '湖南省', '广东': '广东省', '海南': '海南省',
        '四川': '四川省', '贵州': '贵州省', '云南': '云南省', '陕西': '陕西省',
        '甘肃': '甘肃省', '青海': '青海省', '台湾': '台湾省',
        '内蒙古': '内蒙古自治区', '广西': '广西壮族自治区',
        '西藏': '西藏自治区', '宁夏': '宁夏回族自治区', '新疆': '新疆维吾尔自治区'
    }
    found_provinces = {}

    for text in ocr_texts:
        if not text:
            continue

        # [*] v3.8: 检查是否命中排除词（餐饮/商业/服务类）
        is_excluded = any(exclude in text for exclude in PROVINCE_EXCLUDE_PATTERNS)
        if is_excluded:
            # 找到了省份关键词但被排除（如"北京烤鸭"）
            for keyword in province_keywords:
                if keyword in text:
                    print(f"[省份提取] 跳过'{text}' (命中排除词，可能是店名而非地名)")
                    break
            continue

        for keyword in province_keywords:
            if keyword in text:
                province = province_standard.get(keyword)
                if province:
                    # 以省份关键词开头的文本置信度更高
                    if text.startswith(keyword):
                        print(f"[省份提取] 从OCR文本'{text}'中提取到省份: {province} (高置信度)")
                        # [*] v3.8: 投票
                        if voter:
                            voter.vote(province, VOTE_WEIGHTS['ocr_text'], 'ocr_text', text)
                        return province, 1.0
                    else:
                        found_provinces[province] = found_provinces.get(province, 0) + 1

    if found_provinces:
        best_province = max(found_provinces, key=found_provinces.get)
        count = found_provinces[best_province]
        confidence = min(0.8, 0.5 + count * 0.1)
        print(f"[省份提取] 从OCR文本中提取到省份: {best_province} (置信度={confidence:.1f})")
        # [*] v3.8: 投票（降低权重因为不是开头匹配）
        if voter:
            voter.vote(best_province, VOTE_WEIGHTS['ocr_text'] * 0.5, 'ocr_text', f"包含关键词x{count}")
        return best_province, confidence

    return None, 0


def filter_results_by_province(results, target_province):
    """
    按省份过滤查询结果

    Args:
        results: 查询结果列表 [{'mergeName': ...}, ...]
        target_province: 目标省份，如"浙江省"或"浙江"

    Returns:
        过滤后的结果列表
    """
    if not target_province or not results:
        return results

    target_normalized = normalize_province_name(target_province)

    filtered = []
    for r in results:
        merge_name = r.get('mergeName', '')
        result_province = extract_province_from_mergename(merge_name)

        if result_province:
            result_normalized = normalize_province_name(result_province)
            if target_normalized == result_normalized:
                filtered.append(r)

    return filtered


def process_scenic_name(name):
    """
    景区类地名特殊处理

    问题：JioNLP把"云溪仙境景区"解析成"云溪区"，匹配到湖南岳阳
    方案：景区类地名不做JioNLP解析，直接全文搜索

    Args:
        name: 地名文本

    Returns:
        查询关键词（景区类返回原名，非景区类返回JioNLP解析结果）
    """
    for keyword in SCENIC_KEYWORDS:
        if keyword in name:
            # 不做JioNLP解析，直接用原名搜索
            return name

    # 非景区类，正常JioNLP解析
    try:
        parse_result = jio.parse_location(name)
        return parse_result.get('county') or parse_result.get('orig_location') or name
    except Exception:
        # [v3.8.3] JioNLP解析失败时回退到原名，不影响主流程
        return name


def match_known_station(name, known_stations):
    """检查地名是否匹配某个已知站点，返回站点信息或 None"""
    if not known_stations or not name:
        return None
    for station in known_stations:
        station_name = station['name']
        # 模糊匹配：站点名包含地名，或地名包含站点名
        if station_name in name or name in station_name:
            return station
    return None


def pick_closest_to_stations(results, known_stations):
    """多个候选时选距离已知站点最近的，超过阈值则丢弃"""
    if not results:
        return None
    if not known_stations:
        return results[0]

    station_coords = [(s['lng'], s['lat']) for s in known_stations]
    MAX_DISTANCE_KM = 500

    # 选距离最近的候选
    best = min(results, key=lambda r: min(
        haversine_km(r['lat'], r['lng'], s[1], s[0]) for s in station_coords
    ))

    # 验证距离：超过阈值则丢弃
    min_dist = min(haversine_km(best['lat'], best['lng'], s[1], s[0]) for s in station_coords)
    if min_dist > MAX_DISTANCE_KM:
        print(f"  [已知站点] 丢弃 {best.get('name','?')}: 距离{min_dist:.0f}km > {MAX_DISTANCE_KM}km")
        return None

    return best


def two_phase_location_query(location_names, name_to_bbox, ocr_voter=None, known_stations=None):
    """
    两阶段地名查询：先确定省份，再约束查询 (v3.8核心修复 - 多证据投票版)

    解决问题：
    - 云溪仙境景区 -> 被JioNLP解析成云溪区 -> 匹配到湖南岳阳（错误）
    - 街口镇、姜家镇、中洲镇 -> 同名地点取API第一个结果（错误）
    - [*] v3.8新增：多API返回同名地点时，使用投票机制确定正确省份

    策略：
    阶段1: 查询高优先级地名（县级以上）-> 确定主要省份（高权重投票）
    阶段2: 用省份约束过滤低优先级地名（乡镇/景区）（中/低权重投票）

    Args:
        location_names: OCR识别到的地名列表
        name_to_bbox: 地名到边界框的映射 {name: [[x1,y1], [x2,y2], ...]}
        ocr_voter: [*] v3.8新增 - 预先从OCR文本提取省份的投票器（可选）

    Returns:
        (all_locations, main_province, voter):
            all_locations: 所有查询到的位置 [{'name', 'mergeName', 'lng', 'lat', 'bbox_center', ...}]
            main_province: 主要省份名
            voter: [*] v3.8新增 - 包含所有投票证据的投票器
    """
    all_locations = []

    # [*] v3.8: 使用投票器替代简单字典计数
    # 如果外部已经传入voter（包含OCR文本投票），则复用；否则新建
    voter = ocr_voter if ocr_voter else ProvinceVoter()

    # ========== 分类地名 ==========
    high_priority_names = []   # 县级以上
    medium_priority_names = [] # 乡镇级
    low_priority_names = []    # 景区类 + 其他

    for name in location_names:
        priority, _ = classify_place_name(name)
        if priority == 'high':
            high_priority_names.append(name)
        elif priority == 'medium':
            medium_priority_names.append(name)
        else:
            low_priority_names.append(name)

    print(f"[两阶段查询] 地名分类完成:")
    print(f"  - 高优先级(县级以上): {len(high_priority_names)}个 {high_priority_names[:3]}")
    print(f"  - 中优先级(乡镇级): {len(medium_priority_names)}个 {medium_priority_names[:3]}")
    print(f"  - 低优先级(景区/其他): {len(low_priority_names)}个 {low_priority_names[:3]}")

    # ========== 阶段1：查询高优先级地名，确定主要省份 ==========
    print(f"\n[阶段1] 查询高优先级地名，确定主要省份...")

    for name in high_priority_names:
        # 先检查是否匹配已知站点
        matched_station = match_known_station(name, known_stations)
        if matched_station:
            loc = {
                'name': name,
                'mergeName': name,
                'lng': matched_station['lng'],
                'lat': matched_station['lat'],
                'source': 'known_station_match'
            }
            print(f"  [已知站点匹配] {name} -> 使用站点坐标 ({matched_station['lng']}, {matched_station['lat']})")
        else:
            # 高优先级地名���接查询，不需要JioNLP解析
            search_key = name
            results = search_location_mbtiles(search_key, province=None)

            if not results:
                continue
            loc = pick_closest_to_stations(results, known_stations)
            if loc is None:
                print(f"  [!] {name} -> 距离已知站点过远，跳过")
                continue

            # 添加bbox_center
            bbox = name_to_bbox.get(name)
            if bbox and len(bbox) == 4:
                center_x = sum([pt[0] for pt in bbox]) / len(bbox)
                center_y = sum([pt[1] for pt in bbox]) / len(bbox)
                loc['bbox_center'] = [center_x, center_y]
            else:
                loc['bbox_center'] = None

            all_locations.append(loc)

            # [*] v3.8: 使用投票器收集高优先级结果的投票
            # [v3.8.13] 短地名权重惩罚：防止"南县"等2字地名误判省份
            province = extract_province_from_mergename(loc.get('mergeName', ''))
            if province:
                vote_weight = VOTE_WEIGHTS['high_priority']
                if len(name) <= 2:
                    vote_weight *= 0.3  # 2字地名权重降为30%
                elif len(name) == 3:
                    vote_weight *= 0.7  # 3字地名权重降为70%
                voter.vote(province, vote_weight, 'high_priority', name)
                print(f"  [OK] {name} -> {loc.get('mergeName', '')} (省份: {province}, 权重: {vote_weight:.2f})")

    # 确定主要省份 - 关键改进：置信度低于50%时不强制使用省份约束
    main_province = None
    province_confidence = 0.0
    # [v3.8.17] 使用配置类，艹，这个硬编码的魔法数字终于被老王我干掉了！
    PROVINCE_CONFIDENCE_THRESHOLD = OCRConfig.PROVINCE_CONFIDENCE_THRESHOLD

    # [*] v3.8: 使用投票器获取最高票数省份
    winner_province, province_confidence, all_votes = voter.get_winner()
    if winner_province:
        main_province = winner_province + '省' if not winner_province.endswith(('省', '市', '区')) else winner_province
        # 获取该省份的总得分
        winner_score = all_votes.get(winner_province, 0)
        print(f"\n[阶段1结果] 主要省份: {main_province}")
        print(f"  - 总得分: {winner_score:.2f}")
        print(f"  - 置信度: {province_confidence:.1%}")
        print(f"  - 投票统计:")
        for prov_name, score in sorted(all_votes.items(), key=lambda x: x[1], reverse=True)[:5]:
            print(f"    * {prov_name}: {score:.2f}票")

        # [v3.8.16] 软省份约束：置信度低时不完全禁用，而是保留软约束
        soft_province = None
        if province_confidence < PROVINCE_CONFIDENCE_THRESHOLD:
            print(f"  - [!] 置信度低于{PROVINCE_CONFIDENCE_THRESHOLD:.0%}，启用软省份约束（优先尝试{main_province}）")
            soft_province = main_province  # 保留软约束
            main_province = None  # 强约束禁用
        # [v3.8.13] 最小投票来源数检查：至少需要2个不同地名投票才能确定省份
        if main_province and len(voter.evidence) < 2:
            print(f"  - [!] 投票来源数({len(voter.evidence)})<2，启用软省份约束")
            soft_province = main_province
            main_province = None
    else:
        print(f"\n[阶段1结果] [!] 无法确定主要省份，将不使用省份约束")
        soft_province = None

    # ========== 阶段2：用省份约束查询低优先级地名 ==========
    effective_province = main_province  # 强约束（置信度高）
    effective_soft_province = soft_province if not main_province else None  # 软约束（置信度低）
    print(f"\n[阶段2] 查询中/低优先级地名（强约束: {effective_province or '无'}, 软约束: {effective_soft_province or '无'}）...")

    # [*] v3.8: 分别处理中优先级和低优先级，使用不同权重投票
    for priority_level, names_list in [('medium', medium_priority_names), ('low', low_priority_names)]:
        vote_weight = VOTE_WEIGHTS['medium_priority'] if priority_level == 'medium' else VOTE_WEIGHTS['low_priority']
        vote_type = 'medium_priority' if priority_level == 'medium' else 'low_priority'

        for name in names_list:
            loc = None

            # 先检查是否匹配已知站点（优先使用用户提供的真实坐标）
            matched_station = match_known_station(name, known_stations)
            if matched_station:
                loc = {
                    'name': name,
                    'mergeName': name,
                    'lng': matched_station['lng'],
                    'lat': matched_station['lat'],
                    'source': 'known_station_match'
                }
                print(f"  [已知站点匹配] {name} -> 使用站点坐标 ({matched_station['lng']}, {matched_station['lat']})")
            else:
                # 根��地名类型决定搜索关键词
                search_key = process_scenic_name(name)

                # [v3.8.16] 传递省份约束（强约束+软约束）
                results = search_location_mbtiles(search_key, province=effective_province, soft_province=effective_soft_province)

                if results:
                    loc = pick_closest_to_stations(results, known_stations)
                    if loc is None:
                        print(f"  [!] {name} -> ���离已知站点过远，跳过")
                        continue
                else:
                    # 省份约束无结果时，尝试无约束查询但打印警告
                    if main_province:
                        results_no_constraint = search_location_mbtiles(search_key, province=None)
                        if results_no_constraint:
                            loc = pick_closest_to_stations(results_no_constraint, known_stations)
                            if loc is None:
                                print(f"  [!] {name} -> 距离已知站点过远，跳过")
                                continue
                            loc['province_mismatch'] = True
                            print(f"  [!] {name} -> {loc.get('mergeName', '')} (无省份约束结果，不参与投票)")
                        else:
                            print(f"  [X] {name} -> 未找到匹配")
                            continue
                    else:
                        print(f"  [X] {name} -> 未找到匹配")
                        continue

            # 添加bbox_center
            bbox = name_to_bbox.get(name)
            if bbox and len(bbox) == 4:
                center_x = sum([pt[0] for pt in bbox]) / len(bbox)
                center_y = sum([pt[1] for pt in bbox]) / len(bbox)
                loc['bbox_center'] = [center_x, center_y]
            else:
                loc['bbox_center'] = None

            all_locations.append(loc)

            # [*] v3.8: 中/低优先级结果也添加投票（省份不匹配的不投票）
            if not loc.get('province_mismatch'):
                province = extract_province_from_mergename(loc.get('mergeName', ''))
                if province:
                    voter.vote(province, vote_weight, vote_type, name)
            print(f"  [OK] {name} -> {loc.get('mergeName', '')} ({priority_level}, 权重: {vote_weight})")

    # [*] v3.8: 打印最终投票统计
    print(f"\n[两阶段查询完成] 共找到 {len(all_locations)} 个位置")
    print(f"[v3.8投票统计] 最终投票结果:")
    voter.print_results()

    # [v3.8.16] 返回投票器和软省份约束，供后续过滤使用
    return all_locations, main_province, voter, effective_soft_province


# ========================================
# [*] 端点检测相关辅助函数
# ========================================

def find_endpoints_from_curve_path(curve_path_pixels):
    """
    从路径像素点找最远两点作为端点

    Args:
        curve_path_pixels: 路径像素点列表 [(x1,y1), (x2,y2), ...]

    Returns:
        [(x1,y1), (x2,y2)]: 最远的两个端点
    """
    if len(curve_path_pixels) < 2:
        return curve_path_pixels

    points = np.array(curve_path_pixels)
    max_dist = 0
    endpoint1 = points[0]
    endpoint2 = points[0]

    # 暴力搜索最远两点
    for i, p1 in enumerate(points):
        for p2 in points[i+1:]:
            dist = math.sqrt((p1[0] - p2[0])**2 + (p1[1] - p2[1])**2)
            if dist > max_dist:
                max_dist = dist
                endpoint1 = tuple(p1)
                endpoint2 = tuple(p2)

    print(f"[端点检测] 端点1: {endpoint1}, 端点2: {endpoint2}, 距离: {max_dist:.1f}px")
    return [endpoint1, endpoint2]


def find_endpoints_by_skeleton(mask, curve_path_pixels=None):
    """
    使用骨架化+形态学方法找端点（改进版）

    基于path_endpoint_locator.py的实现

    Args:
        mask: 二值掩码图像 (numpy数组)
        curve_path_pixels: 路径像素点（用于fallback）

    Returns:
        [(x1,y1), (x2,y2)]: 端点坐标
    """
    # 检查是否支持骨架化
    if not hasattr(cv2, 'ximgproc'):
        print("[端点检测-骨架化] cv2.ximgproc不可用，回退到最远点方法")
        if curve_path_pixels:
            return find_endpoints_from_curve_path(curve_path_pixels)
        return []

    try:
        # 步骤1：查找所有轮廓
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)

        if not contours:
            print("[端点检测-骨架化] 未找到轮廓，骨架端点检测失败")
            if curve_path_pixels:
                return find_endpoints_from_curve_path(curve_path_pixels)
            return []

        # 步骤2：选择最大轮廓（主路径）
        main_contour = max(contours, key=cv2.contourArea)
        print(f"[端点检测-骨架化] 主轮廓面积: {cv2.contourArea(main_contour):.0f} 像素平方")

        # 步骤3：创建只包含主路径的掩码
        main_mask = np.zeros_like(mask)
        cv2.drawContours(main_mask, [main_contour], -1, 255, thickness=cv2.FILLED)

        # 步骤4：骨架化
        skeleton = cv2.ximgproc.thinning(main_mask)
        print(f"[端点检测-骨架化] 骨架化完成")

        # 步骤5：查找骨架端点（只有1个邻居的像素）
        kernel = np.ones((3, 3), np.uint8)
        neighbors = cv2.filter2D(skeleton // 255, -1, kernel) * (skeleton // 255)
        endpoint_mask = (neighbors == 2)  # 1个邻居 + 自己 = 2

        # 步骤6：获取端点坐标
        endpoint_rows, endpoint_cols = np.where(endpoint_mask)
        endpoint_coords = [(int(col), int(row)) for row, col in zip(endpoint_rows, endpoint_cols)]

        print(f"[端点检测-骨架化] 检测到 {len(endpoint_coords)} 个骨架端点")

        if len(endpoint_coords) >= 2:
            # 从所有骨架端点中找距离最远的两个
            max_dist = 0
            endpoint1 = endpoint_coords[0]
            endpoint2 = endpoint_coords[0]

            for i, p1 in enumerate(endpoint_coords):
                for p2 in endpoint_coords[i+1:]:
                    dist = math.sqrt((p1[0] - p2[0])**2 + (p1[1] - p2[1])**2)
                    if dist > max_dist:
                        max_dist = dist
                        endpoint1 = p1
                        endpoint2 = p2

            print(f"[端点检测-骨架化] 选择最远的两个端点: {endpoint1}, {endpoint2}, 距离: {max_dist:.1f}px")
            return [endpoint1, endpoint2]

        elif len(endpoint_coords) == 1:
            print("[端点检测-骨架化] 只检测到1个骨架端点，回退到最远点方法")
            if curve_path_pixels:
                return find_endpoints_from_curve_path(curve_path_pixels)
            path_pixels = [tuple(point[0]) for point in main_contour]
            return find_endpoints_from_curve_path(path_pixels)
        else:
            print("[端点检测-骨架化] 未检测到骨架端点，回退到最远点方法")
            if curve_path_pixels:
                return find_endpoints_from_curve_path(curve_path_pixels)
            path_pixels = [tuple(point[0]) for point in main_contour]
            return find_endpoints_from_curve_path(path_pixels)

    except Exception as e:
        print(f"[端点检测-骨架化] 错误: {e}")
        print("[端点检测-骨架化] 回退到最远点方法")
        if curve_path_pixels:
            return find_endpoints_from_curve_path(curve_path_pixels)
        return []


# ============================================
# 路径采样OCR相关函数
# ============================================

def sample_points_along_path(curve_path_pixels, interval=120):
    """
    沿路径采样点

    用于识别链路沿线的所有地点，不只是起点和终点

    Args:
        curve_path_pixels: 路径像素点列表 [[x1,y1], [x2,y2], ...]
        interval: 采样间隔（像素），默认120px

    Returns:
        采样点列表 [(x1,y1), (x2,y2), ...]
    """
    if len(curve_path_pixels) < 2:
        return []

    sample_points = []
    accumulated_distance = 0.0

    # 第一个点总是采样点（起点）
    sample_points.append(tuple(curve_path_pixels[0]))
    last_sample_point = curve_path_pixels[0]

    # 沿路径遍历
    for i in range(1, len(curve_path_pixels)):
        prev_point = curve_path_pixels[i-1]
        curr_point = curve_path_pixels[i]

        # 计算当前点到上一个点的距离
        segment_dist = math.sqrt(
            (curr_point[0] - prev_point[0])**2 +
            (curr_point[1] - prev_point[1])**2
        )

        accumulated_distance += segment_dist

        # 如果累积距离超过间隔，取当前点作为采样点
        if accumulated_distance >= interval:
            sample_points.append(tuple(curr_point))
            accumulated_distance = 0.0
            last_sample_point = curr_point

    # 最后一个点总是采样点（终点）
    last_point = tuple(curve_path_pixels[-1])
    if last_point != sample_points[-1]:
        sample_points.append(last_point)

    print(f"[路径采样] 路径长度: {len(curve_path_pixels)}个像素点")
    print(f"[路径采样] 采样间隔: {interval}px")
    print(f"[路径采样] 采样点数: {len(sample_points)}个")

    return sample_points


def calculate_distance_to_path(point, curve_path_pixels):
    """
    计算点到路径的最短距离

    Args:
        point: 点坐标 (x, y)
        curve_path_pixels: 路径像素点列表 [[x1,y1], [x2,y2], ...]

    Returns:
        float: 最短距离（像素）
    """
    if not curve_path_pixels:
        return float('inf')

    min_dist = float('inf')
    px, py = point

    for path_point in curve_path_pixels:
        dist = math.sqrt((px - path_point[0])**2 + (py - path_point[1])**2)
        if dist < min_dist:
            min_dist = dist

    return min_dist


def filter_places_by_distance_to_path(places, curve_path_pixels, threshold=60):
    """
    过滤距离路径太远的地名

    只保留距离路径小于阈值的地名，过滤掉远离路径的无关地名

    Args:
        places: OCR识别的地名列表 [{'text': '北京', 'box': [[x1,y1], ...], ...}, ...]
        curve_path_pixels: 路径像素点列表 [[x1,y1], [x2,y2], ...]
        threshold: 距离阈值（像素），默认60px

    Returns:
        过滤后的地名列表
    """
    filtered_places = []

    print(f"\n[距离过滤] 开始过滤，阈值={threshold}px")
    print(f"[距离过滤] 原始地名数: {len(places)}")

    for place in places:
        # 计算地名边界框的中心点
        if 'box' in place and place['box']:
            # box格式: [[x1,y1], [x2,y2], [x3,y3], [x4,y4]]
            box = place['box']
            center_x = sum([p[0] for p in box]) / len(box)
            center_y = sum([p[1] for p in box]) / len(box)
        else:
            # 如果没有box信息，跳过
            continue

        # 计算中心点到路径的最短距离
        dist = calculate_distance_to_path((center_x, center_y), curve_path_pixels)

        # 判断是否保留
        if dist <= threshold:
            filtered_places.append(place)
            print(f"[距离过滤] [OK] 保留: '{place['text']}' (距离={dist:.1f}px)")
        else:
            print(f"[距离过滤] [X] 过滤: '{place['text']}' (距离={dist:.1f}px, 超过阈值)")

    print(f"[距离过滤] 过滤后地名数: {len(filtered_places)} (保留率={len(filtered_places)/len(places)*100 if places else 0:.1f}%)")

    return filtered_places


# ============================================
# [NEW] 路径像素→经纬度线性映射
# ============================================

def find_farthest_anchor_pair(anchors):
    """
    找到像素距离最远的两个锚点（精度更高）

    Args:
        anchors: 锚点列表，每个锚点包含 bbox_center, lng, lat, name

    Returns:
        (anchor1, anchor2): 距离最远的两个锚点
    """
    max_dist = 0
    best_pair = (anchors[0], anchors[1])

    for i, a1 in enumerate(anchors):
        for a2 in anchors[i+1:]:
            px1, py1 = a1['bbox_center']
            px2, py2 = a2['bbox_center']
            dist = ((px2-px1)**2 + (py2-py1)**2) ** 0.5
            if dist > max_dist:
                max_dist = dist
                best_pair = (a1, a2)

    print(f"[线性映射] 选择锚点: {best_pair[0].get('name', '?')} ↔ {best_pair[1].get('name', '?')} (距离={max_dist:.1f}px)")
    return best_pair


def create_pixel_to_lnglat_mapper(anchors):
    """
    根据锚点创建像素→经纬度的线性映射器

    Args:
        anchors: 锚点列表，每个锚点包含 bbox_center, lng, lat

    Returns:
        映射函数 (x, y) -> (lng, lat)，失败返回None
    """
    # 过滤有效锚点（必须有bbox_center）
    valid_anchors = [a for a in anchors if a.get('bbox_center')]

    if len(valid_anchors) < 2:
        print(f"[线性映射] 有效锚点不足: {len(valid_anchors)} < 2")
        return None

    # IQR 过滤：排除经纬度离群的锚点（防止 OCR 误读匹配到远处导致映射错误）
    if len(valid_anchors) >= 4:
        import numpy as np
        _lngs = np.array([a['lng'] for a in valid_anchors])
        _lats = np.array([a['lat'] for a in valid_anchors])

        def _iqr_bounds(values):
            q1, q3 = np.percentile(values, [25, 75])
            iqr = q3 - q1
            return q1 - 3.0 * iqr, q3 + 3.0 * iqr

        lng_lo, lng_hi = _iqr_bounds(_lngs)
        lat_lo, lat_hi = _iqr_bounds(_lats)

        filtered = [a for a in valid_anchors
                    if lng_lo <= a['lng'] <= lng_hi and lat_lo <= a['lat'] <= lat_hi]
        removed = len(valid_anchors) - len(filtered)
        if removed > 0 and len(filtered) >= 2:
            removed_names = [a.get('name', '?') for a in valid_anchors if a not in filtered]
            print(f"[线性映射IQR] 排除{removed}个坐标离群锚点: {removed_names[:10]}")
            print(f"[线性映射IQR] {len(valid_anchors)}个 -> {len(filtered)}个")
            valid_anchors = filtered

    # 选择最远的两个锚点
    anchor1, anchor2 = find_farthest_anchor_pair(valid_anchors)

    px1, py1 = anchor1['bbox_center']
    px2, py2 = anchor2['bbox_center']
    lng1, lat1 = anchor1['lng'], anchor1['lat']
    lng2, lat2 = anchor2['lng'], anchor2['lat']

    # 计算每像素对应的经纬度变化
    lng_per_pixel = (lng2 - lng1) / (px2 - px1) if px2 != px1 else 0
    lat_per_pixel = (lat2 - lat1) / (py2 - py1) if py2 != py1 else 0

    print(f"[线性映射] 经度/像素: {lng_per_pixel:.8f}, 纬度/像素: {lat_per_pixel:.8f}")

    def mapper(x, y):
        lng = lng1 + (x - px1) * lng_per_pixel
        lat = lat1 + (y - py1) * lat_per_pixel
        return lng, lat

    params_dict = {
        'start_pixel': [px1, py1],
        'start_lnglat': [lng1, lat1],
        'lng_per_pixel': lng_per_pixel,
        'lat_per_pixel': lat_per_pixel
    }

    return mapper, params_dict


def convert_path_to_lnglat(curve_path_pixels, anchors, sample_interval=10):
    """
    将路径像素坐标转换为经纬度坐标（带采样）

    Args:
        curve_path_pixels: 路径像素点列表 [[x1,y1], [x2,y2], ...]
        anchors: 锚点列表（带bbox_center和lng/lat）
        sample_interval: 采样间隔（像素），默认50px

    Returns:
        {
            'path_lnglat': [[lng,lat], ...],  # 采样后的经纬度序列
            'path_start': [lng, lat],          # 起点
            'path_end': [lng, lat],            # 终点
            'point_count': int                 # 点数
        }
        失败返回None
    """
    if not curve_path_pixels or len(curve_path_pixels) < 2:
        print("[线性映射] 路径像素点不足")
        return None

    result = create_pixel_to_lnglat_mapper(anchors)

    if result is None:
        return None

    mapper, mapping_params = result

    # 采样：每隔sample_interval像素取一个点
    sampled_pixels = []
    accumulated_dist = 0

    sampled_pixels.append(curve_path_pixels[0])  # 起点必选

    for i in range(1, len(curve_path_pixels)):
        prev = curve_path_pixels[i-1]
        curr = curve_path_pixels[i]
        dist = ((curr[0]-prev[0])**2 + (curr[1]-prev[1])**2) ** 0.5
        accumulated_dist += dist

        if accumulated_dist >= sample_interval:
            sampled_pixels.append(curr)
            accumulated_dist = 0

    # 终点必选
    if sampled_pixels[-1] != curve_path_pixels[-1]:
        sampled_pixels.append(curve_path_pixels[-1])

    # 转换为经纬度
    path_lnglat = []
    for x, y in sampled_pixels:
        lng, lat = mapper(x, y)
        path_lnglat.append([round(lng, 6), round(lat, 6)])

    print(f"[线性映射] 原始像素: {len(curve_path_pixels)} -> 采样: {len(sampled_pixels)} (间隔={sample_interval}px)")
    print(f"[线性映射] 经度范围: {min(p[0] for p in path_lnglat):.6f} ~ {max(p[0] for p in path_lnglat):.6f}")
    print(f"[线性映射] 纬度范围: {min(p[1] for p in path_lnglat):.6f} ~ {max(p[1] for p in path_lnglat):.6f}")

    return {
        'path_lnglat': path_lnglat,
        'path_start': path_lnglat[0],
        'path_end': path_lnglat[-1],
        'point_count': len(path_lnglat),
        'mapping_params': mapping_params
    }


def ocr_multiple_sample_points(image_array, sample_points, ocr_processor, radius=150):
      """
      在多个采样点周围做OCR（带提前终止优化）
      """
      print(f"\n[多点OCR] 开始在{len(sample_points)}个采样点周围OCR")
      print(f"[多点OCR] OCR半径: {radius}px")

      all_places = []
      seen_texts = set()

      # 提前终止优化
      consecutive_empty = 0
      max_consecutive_empty = OCRConfig.MAX_CONSECUTIVE_EMPTY  # [v3.8.17] 配置化：连续空结果终止阈值

      for i, point in enumerate(sample_points):
          print(f"\n[多点OCR] 采样点{i+1}/{len(sample_points)}: {point}")

          places = ocr_endpoint_region_with_distance(
              image_array, point, ocr_processor, radius=radius
          )

          print(f"[多点OCR] 采样点{i+1}识别到 {len(places)} 个地名")

          # 提前终止检测
          if len(places) == 0:
              consecutive_empty += 1
              if consecutive_empty >= max_consecutive_empty:
                  print(f"\n[多点OCR] >>> 提前终止: 连续{consecutive_empty}个采样点无文本，跳过剩余{len(sample_points)-i-1}个")
                  break
          else:
              consecutive_empty = 0

          # 去重并添加
          for place in places:
              text = place.get('text', '')
              if text and text not in seen_texts:
                  all_places.append(place)
                  seen_texts.add(text)
                  print(f"[多点OCR]   [OK] 新地名: {text}")
                  
              elif text in seen_texts:
                  print(f"[多点OCR]   - 重复跳过: {text}")

      print(f"\n[多点OCR] 总计识别到 {len(all_places)} 个不重复地名")
      return all_places


def is_near_edge(point, image_width, image_height, threshold=0.1):
    """
    检查点是否靠近图片边缘

    Args:
        point: 点坐标 (x, y)
        image_width: 图片宽度
        image_height: 图片高度
        threshold: 边缘阈值比例（默认10%）

    Returns:
        bool: True表示靠近边缘
    """
    x, y = point
    margin_x = image_width * threshold
    margin_y = image_height * threshold

    if x < margin_x or x > image_width - margin_x:
        return True
    if y < margin_y or y > image_height - margin_y:
        return True
    return False


def filter_edge_endpoints(endpoints, image_width, image_height, threshold=0.1):
    """
    过滤掉靠近图片边缘的端点

    Args:
        endpoints: 端点列表 [(x1,y1), (x2,y2)]
        image_width: 图片宽度
        image_height: 图片高度
        threshold: 边缘阈值比例

    Returns:
        filtered_endpoints: 过滤后的端点列表
        filtered_info: 过滤详情
    """
    filtered = []
    filtered_info = []

    for i, ep in enumerate(endpoints):
        is_edge = is_near_edge(ep, image_width, image_height, threshold)
        x, y = ep
        x_pct = (x / image_width) * 100
        y_pct = (y / image_height) * 100

        info = {
            'endpoint': ep,
            'index': i + 1,
            'x_percent': x_pct,
            'y_percent': y_pct,
            'is_near_edge': is_edge
        }

        if not is_edge:
            filtered.append(ep)
            print(f"[端点过滤] 端点{i+1} {ep} (x={x_pct:.1f}%, y={y_pct:.1f}%) [OK] 保留")
        else:
            print(f"[端点过滤] 端点{i+1} {ep} (x={x_pct:.1f}%, y={y_pct:.1f}%) [X] 过滤（靠近边缘）")

        filtered_info.append(info)

    return filtered, filtered_info


def calculate_adaptive_radius(image_width, image_height, ratio=None):
    """
    根据图片尺寸动态计算OCR半径

    Args:
        image_width: 图片宽度
        image_height: 图片高度
        ratio: 半径占图片最小边的比例（默认从配置读取）

    Returns:
        radius: 计算出的半径（范围由配置决定）
    """
    # 从配置文件读取参数
    if ratio is None:
        ratio = config.get('ocr.endpoint_radius_ratio', 0.18)

    min_radius = config.get('ocr.endpoint_radius_min', 150)
    max_radius = config.get('ocr.endpoint_radius_max', 400)

    min_dimension = min(image_width, image_height)
    radius = int(min_dimension * ratio)

    # 限制范围
    radius = max(min_radius, min(radius, max_radius))

    return radius


def crop_endpoint_region(image, endpoint, radius=100):
    """
    裁剪端点周围区域

    Args:
        image: numpy数组图像 (H, W, C)
        endpoint: 端点坐标 (x, y)
        radius: 裁剪半径

    Returns:
        cropped_image: 裁剪后的图像
        crop_offset: 裁剪区域相对原图的偏移 (offset_x, offset_y)
    """
    x, y = endpoint
    h, w = image.shape[:2]

    # 计算裁剪范围（防止越界）
    x_min = max(0, x - radius)
    x_max = min(w, x + radius)
    y_min = max(0, y - radius)
    y_max = min(h, y + radius)

    # 裁剪
    cropped = image[y_min:y_max, x_min:x_max]

    print(f"[图像裁剪] 端点{endpoint} -> 裁剪区域: ({x_min},{y_min})-({x_max},{y_max}), 尺寸: {cropped.shape[:2]}")

    return cropped, (x_min, y_min)


def ocr_endpoint_region_with_distance(image, endpoint, ocr_processor, radius=100):
    """
    OCR端点区域，返回按距离排序的地名

    Args:
        image: 完整图像 (numpy数组)
        endpoint: 端点坐标 (x, y)
        ocr_processor: OCR处理器
        radius: 裁剪半径

    Returns:
        [(地名, 距离), ...]: 按距离从近到远排序的地名列表
    """
    # 1. 裁剪端点区域
    cropped_img, (offset_x, offset_y) = crop_endpoint_region(image, endpoint, radius)

    if cropped_img.size == 0:
        print(f"[端点OCR] 裁剪区域为空")
        return []

    # 2. OCR识别（降低置信度阈值，获取更多候选地名）
    try:
        ocr_results = ocr_processor.process_image(
            cropped_img,
            use_sharpen=False,
            confidence_threshold=OCRConfig.ENDPOINT_OCR_CONFIDENCE  # [v3.8.17] 配置化：端点OCR置信度阈值
        )
    except Exception as e:
        print(f"[端点OCR] OCR失败: {e}")
        return []

    print(f"[端点OCR] 端点{endpoint}周围识别到 {len(ocr_results)} 个文本")

    # 🔍 调试日志：记录所有OCR原始结果
    if len(ocr_results) > 0:
        print(f"[调试] OCR原始结果详情:")
        for i, result in enumerate(ocr_results, 1):
            text = result.get('text', '').strip()
            confidence = result.get('confidence', 0)
            print(f"  [{i}] 文字: '{text}' | 置信度: {confidence:.3f}")

    # 3. 计算每个文本到端点的距离
    places_with_distance = []
    ex, ey = endpoint
    filtered_count = 0  # 统计被过滤的文字数量

    for result in ocr_results:
        text = result.get('text', '').strip()
        box = result.get('box', [])
        confidence = result.get('confidence', 0)

        if not text or len(text) < 2:
            filtered_count += 1
            print(f"[调试] 过滤: '{text}' (原因: 文字长度<2)")
            continue

        # 清理地名
        cleaned_text = clean_location_text(text)
        if not cleaned_text or len(cleaned_text) < 2:
            filtered_count += 1
            print(f"[调试] 过滤: '{text}' -> '{cleaned_text}' (原因: 清理后长度<2)")
            continue

        # [*] 增强验证：黑名单过滤
        is_valid, reason = is_valid_place_name(
            cleaned_text,
            province=None,  # 端点OCR时省份未知，跳过省份检查
            check_blacklist=True,
            check_province=False
        )
        if not is_valid:
            filtered_count += 1
            print(f"[调试] 过滤: '{cleaned_text}' (原因: {reason})")
            continue

        # 计算文本框中心（在裁剪图中的坐标）
        if box and len(box) == 4:
            box_array = np.array(box)
            center_x_crop = np.mean(box_array[:, 0])
            center_y_crop = np.mean(box_array[:, 1])

            # 转换为原图坐标
            center_x = center_x_crop + offset_x
            center_y = center_y_crop + offset_y

            # 转换box坐标到原图坐标（用于下游bbox_center计算）
            box_in_original = [[pt[0] + offset_x, pt[1] + offset_y] for pt in box]

            # 计算距离
            distance = math.sqrt((center_x - ex)**2 + (center_y - ey)**2)

            # [*] 返回字典格式，包含text、box、distance和confidence
            places_with_distance.append({
                'text': cleaned_text,
                'box': box_in_original,
                'distance': distance,
                'confidence': confidence
            })
            print(f"  - {cleaned_text}: 距离{distance:.1f}px")

    # 4. 按距离排序（从近到远）
    places_with_distance.sort(key=lambda x: x['distance'])

    # 🔍 调试日志：统计结果
    print(f"[调试] 端点OCR统计:")
    print(f"  - 原始识别: {len(ocr_results)}个文本")
    print(f"  - 过滤掉: {filtered_count}个")
    print(f"  - 保留地名: {len(places_with_distance)}个")
    if len(places_with_distance) > 0:
        print(f"  - 最近地名: '{places_with_distance[0]['text']}' (距离: {places_with_distance[0]['distance']:.1f}px)")

    return places_with_distance


def query_location_with_fallback(place_names_sorted, mbtiles_conn, province=None, soft_province=None, known_stations=None):
    """
    按距离顺序尝试查询坐标，直到成功

    [v3.8.25] 修复：返回值包含bbox_center，用于线性映射

    Args:
        place_names_sorted: [{'text': str, 'distance': float, 'box': [...], ...}, ...] 按距离排序的地名字典列表
        mbtiles_conn: MBTiles数据库连接
        province: 省份强约束（可选），用于过滤同名地点
        soft_province: 省份软约束（可选），优先尝试但允许回退

    Returns:
        {'lng': 经度, 'lat': 纬度, 'name': 地名, 'bbox_center': [x,y], ...} 或 None
    """
    if not place_names_sorted:
        return None

    constraint_info = []
    if province:
        constraint_info.append(f"强约束: {province}")
    if soft_province:
        constraint_info.append(f"软约束: {soft_province}")
    print(f"[距离回退查询] 开始查询 {len(place_names_sorted)} 个候选地名" + (f" ({', '.join(constraint_info)})" if constraint_info else ""))

    for place_item in place_names_sorted:
        # 支持字典格式和元组格式（向后兼容）
        if isinstance(place_item, dict):
            name = place_item.get('text', '')
            distance = place_item.get('distance', 0)
            box = place_item.get('box')  # [v3.8.25] 提取box信息
        else:
            # 兼容旧的元组格式 (name, distance)
            name, distance = place_item[0], place_item[1] if len(place_item) > 1 else 0
            box = None

        # 先检查是否匹配已知站点（优先使用用户提供的真实坐标）
        matched_station = match_known_station(name, known_stations)
        if matched_station:
            loc = {
                'name': name,
                'mergeName': name,
                'lng': matched_station['lng'],
                'lat': matched_station['lat'],
                'source': 'known_station_match'
            }
            print(f"  [已知站点匹配] '{name}' -> 使用站点坐标 ({matched_station['lng']}, {matched_station['lat']})")
        else:
            # 解析地名
            search_key = process_scenic_name(name)

            # [v3.8.16] 查询MBTiles（传递强约束和软约束）
            results = search_location_mbtiles(search_key, province=province, soft_province=soft_province)

            if results and len(results) > 0:
                loc = pick_closest_to_stations(results, known_stations)
                if loc is None:
                    print(f"  [!] '{name}' 距离已知站点过远，跳过")
                    continue
                print(f"  [OK] 查询成功: '{name}' (距离{distance:.1f}px) -> ({loc['lng']}, {loc['lat']})")
            else:
                print(f"  [X] 查询失败: '{name}' (距离{distance:.1f}px)")
                continue

        # 返回完整信息
        merge_name = loc.get('mergeName', loc['name'])
        parsed_province = jio.parse_location(merge_name).get('province', '')

        bbox_center = None
        if box and len(box) == 4:
            center_x = sum([pt[0] for pt in box]) / len(box)
            center_y = sum([pt[1] for pt in box]) / len(box)
            bbox_center = [center_x, center_y]

        return {
            'lng': loc['lng'],
            'lat': loc['lat'],
            'name': loc['name'],
            'mergeName': merge_name,
            'province': parsed_province,
            'source': loc.get('source', 'unknown'),
            'bbox_center': bbox_center
        }

    print(f"[距离回退查询] 所有地名查询失败")
    return None



# ========================================
# [*] Haversine球面距离计算
# ========================================

def haversine_km(lat1, lng1, lat2, lng2):
    """计算两点间的球面距离(km)"""
    R = 6371
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = math.sin(dlat/2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng/2)**2
    return R * 2 * math.atan2(math.sqrt(a), math.sqrt(1-a))


# ========================================
# [*] v3.6.2 智能中心坐标计算（IQR异常值剔除）
# ========================================

def calculate_smart_center(places):
    """
    智能计算中心坐标，使用IQR方法自动剔除地理异常值

    解决问题：
    - 省份约束失效时，省外同名地点（如吉林126°、湖南111°）会把中心拉偏
    - 3σ方法对极端离群值不够敏感（极端值会把标准差拉大）

    优势：
    - 不依赖省份名称，天然支持跨省地图
    - IQR方法对极端值鲁棒（四分位数不受极端值影响）
    - 自动保留边界区域（如浙江/安徽交界处的安徽黄山地名）

    Args:
        places: 包含lat/lng的位置列表 [{'lat': ..., 'lng': ...}, ...]
                或tuple格式 [(lng, lat), ...]

    Returns:
        (avg_lat, avg_lng, valid_places): 过滤后的中心坐标和有效位置列表
    """
    if not places:
        return None, None, []

    # 1. 提取所有经纬度（处理两种格式：dict和tuple）
    if isinstance(places[0], dict):
        lats = [p['lat'] for p in places]
        lngs = [p['lng'] for p in places]
    else:
        # tuple格式 (lng, lat)
        lngs = [p[0] for p in places]
        lats = [p[1] for p in places]

    def get_iqr_range(values):
        """计算IQR有效范围"""
        sorted_vals = sorted(values)
        n = len(sorted_vals)
        if n < 4:
            return min(values), max(values)  # 数据太少，不过滤
        q1 = sorted_vals[n // 4]
        q3 = sorted_vals[3 * n // 4]
        iqr = q3 - q1
        # [v3.8.17] 配置化：IQR倍数作为异常值边界（统计学标准）
        lower = q1 - OCRConfig.IQR_MULTIPLIER * iqr
        upper = q3 + OCRConfig.IQR_MULTIPLIER * iqr
        return lower, upper

    lat_lower, lat_upper = get_iqr_range(lats)
    lng_lower, lng_upper = get_iqr_range(lngs)

    # 2. 过滤异常点
    if isinstance(places[0], dict):
        valid_places = [
            p for p in places
            if lat_lower <= p['lat'] <= lat_upper
            and lng_lower <= p['lng'] <= lng_upper
        ]
    else:
        valid_places = [
            p for p in places
            if lat_lower <= p[1] <= lat_upper  # (lng, lat)
            and lng_lower <= p[0] <= lng_upper
        ]

    # 3. 如果过滤掉太多，回退到原始数据 [v3.8.17] 配置化：最小保留比例
    if len(valid_places) < len(places) * OCRConfig.IQR_MIN_KEEP_RATIO:
        print(f"[IQR] 过滤后只剩{len(valid_places)}/{len(places)}点（<{OCRConfig.IQR_MIN_KEEP_RATIO:.0%}），回退到原始数据")
        valid_places = places
    else:
        filtered_count = len(places) - len(valid_places)
        if filtered_count > 0:
            print(f"[IQR] 剔除{filtered_count}个地理异常点，保留{len(valid_places)}个")
            print(f"[IQR] 有效经度范围: [{lng_lower:.2f}, {lng_upper:.2f}]")
            print(f"[IQR] 有效纬度范围: [{lat_lower:.2f}, {lat_upper:.2f}]")

    # 4. 计算最终中心
    if isinstance(valid_places[0], dict):
        avg_lat = sum(p['lat'] for p in valid_places) / len(valid_places)
        avg_lng = sum(p['lng'] for p in valid_places) / len(valid_places)
    else:
        avg_lng = sum(p[0] for p in valid_places) / len(valid_places)
        avg_lat = sum(p[1] for p in valid_places) / len(valid_places)

    return avg_lat, avg_lng, valid_places


# ========================================
# [*] v3.6.3 瓦片缩放级别综合评分选择
# ========================================

def calculate_tile_composite_score(confidence, zoom, lng_span, lat_span):
    """
    瓦片选择综合评分 = 置信度(40%) + 覆盖率(60%)

    解决问题：
    - 高z（如z14）可能置信度高但范围太小，无法覆盖整个输入图
    - 低z（如z10）范围够大但可能模糊，置信度低

    Args:
        confidence: 模板匹配置信度 (0-1)
        zoom: 当前缩放级别 (10-14)
        lng_span: 输入图片的经度跨度（度）
        lat_span: 输入图片的纬度跨度（度）

    Returns:
        (composite_score, coverage_score): 综合评分和覆盖率评分
    """
    # 各z级别6x6网格的覆盖范围（经度方向，度）
    # 计算方式：单个瓦片宽度 = 360 / (2^z)，6x6网格约覆盖6倍
    # 注意：MBTiles只有z=10-13的瓦片数据！
    coverage_map = {
        10: 2.1,    # 6 * 0.35 deg
        11: 1.05,   # 6 * 0.175 deg
        12: 0.53,   # 6 * 0.088 deg
        13: 0.26,   # 6 * 0.044 deg
        # z=14不可用：MBTiles数据不包含该级别
    }

    # 1. 置信度分数 (0-1)
    confidence_score = confidence

    # 2. 覆盖率分数 (0-1)
    # 目标：瓦片覆盖范围刚好>=输入图片范围时得分最高
    max_span = max(lng_span, lat_span) if lng_span > 0 and lat_span > 0 else 0.5
    tile_coverage = coverage_map.get(zoom, 0.5)

    if tile_coverage >= max_span:
        # 覆盖足够，但不要太大（浪费精度）
        # 覆盖率 = 输入范围 / 瓦片范围，越接近1越好
        coverage_ratio = max_span / tile_coverage
        coverage_score = coverage_ratio  # 0-1之间
    else:
        # 覆盖不足，严重惩罚（瓦片装不下输入图）
        coverage_score = tile_coverage / max_span * 0.5  # 最高0.5

    # 3. 综合评分：置信度40% + 覆盖率60%
    composite_score = confidence_score * 0.4 + coverage_score * 0.6

    return composite_score, coverage_score


# ========================================
# [*] 智能降级策略辅助函数
# ========================================

def calculate_adaptive_ransac_threshold(src_points, dst_points, base_ratio=0.05):
    """
    根据锚点分布计算自适应RANSAC阈值

    Args:
        src_points: 像素坐标数组 (N, 2)
        dst_points: 墨卡托坐标数组 (N, 2)
        base_ratio: 阈值占平均距离的比例（默认5%）

    Returns:
        float: RANSAC重投影阈值（米）范围1000-3000
    """
    if len(src_points) < 2:
        return 3000  # 默认3km

    # 计算锚点之间的墨卡托距离（这个SB循环O(n^2)但锚点通常<10个，无所谓）
    merc_distances = []
    for i in range(len(dst_points)):
        for j in range(i+1, len(dst_points)):
            dist = np.linalg.norm(dst_points[i] - dst_points[j])
            merc_distances.append(dist)

    if not merc_distances:
        return 3000

    # 用中位数更稳健，避免被离群点干扰
    avg_distance = np.median(merc_distances)

    # 阈值设为平均距离的5%，限制在1000-3000米
    threshold = max(1000, min(avg_distance * base_ratio, 3000))

    return threshold


def evaluate_transformation_quality(M, src_points, dst_points, inliers):
    """
    评估仿射变换质量，返回评分和诊断信息

    检查项目：
    1. 内点比例 >= 70%
    2. 重投影误差中位数 < 3km
    3. 矩阵条件数 < 500（避免病态矩阵）
    4. 矩阵行列式 > 0.01（避免退化/翻转）

    Args:
        M: 2x3仿射变换矩阵
        src_points: 源点坐标 (N, 2)
        dst_points: 目标点坐标 (N, 2)
        inliers: RANSAC内点标记数组

    Returns:
        dict: {'score': 0-1评分, 'status': 状态码, 'accept': bool是否接受, ...}
    """
    if M is None or inliers is None:
        return {'score': 0, 'status': 'FAILED', 'accept': False, 'reason': 'RANSAC失败'}

    inlier_count = int(np.sum(inliers))
    inlier_ratio = inlier_count / len(src_points)

    # 1. 内点比例检查 [v3.8.17] 配置化：RANSAC内点比例阈值
    # 注意：降低阈值是因为OCR地名可能存在同名异地的问题，导致部分锚点匹配错误
    # RANSAC的目的就是从有噪声的数据中找到正确的变换
    if inlier_ratio < OCRConfig.RANSAC_INLIER_RATIO_MIN:
        return {
            'score': inlier_ratio,
            'status': 'LOW_INLIER_RATIO',
            'accept': False,
            'reason': f'内点比例{inlier_ratio:.0%}<{OCRConfig.RANSAC_INLIER_RATIO_MIN:.0%}',
            'inlier_count': inlier_count,
            'inlier_ratio': inlier_ratio
        }

    # 2. 重投影误差检查
    src_homo = np.column_stack([src_points, np.ones(len(src_points))])
    projected = (M @ src_homo.T).T
    errors = np.linalg.norm(projected - dst_points, axis=1)
    inlier_mask = inliers.flatten().astype(bool)
    inlier_errors = errors[inlier_mask]
    median_error = np.median(inlier_errors) if len(inlier_errors) > 0 else float('inf')

    # [v3.8.17] 配置化：RANSAC重投影误差阈值
    if median_error > OCRConfig.RANSAC_ERROR_THRESHOLD_KM * 1000:  # 转换为米
        return {
            'score': 0.5,
            'status': 'HIGH_ERROR',
            'accept': False,
            'reason': f'重投影误差{median_error:.0f}m>{OCRConfig.RANSAC_ERROR_THRESHOLD_KM}km',
            'inlier_count': inlier_count,
            'inlier_ratio': inlier_ratio,
            'median_error': median_error
        }

    # 3. 矩阵条件数检查（避免病态矩阵）
    M_2x2 = M[:2, :2]
    cond = np.linalg.cond(M_2x2)
    if cond > 500:
        return {
            'score': 0.6,
            'status': 'ILL_CONDITIONED',
            'accept': False,
            'reason': f'矩阵条件数{cond:.0f}>500',
            'inlier_count': inlier_count,
            'inlier_ratio': inlier_ratio,
            'condition_number': cond
        }

    # 4. 行列式检查（避免翻转或退化）
    # 老王说：det必须>0（正向变换），且不能太接近0（避免退化）
    det = np.linalg.det(M_2x2)
    if det <= 0:
        # 负数意味着坐标系翻转了，这tm肯定是锚点分布有问题
        return {
            'score': 0.6,
            'status': 'DEGENERATE',
            'accept': False,
            'reason': f'矩阵翻转det={det:.4f}<0，锚点分布可能有问题',
            'inlier_count': inlier_count,
            'inlier_ratio': inlier_ratio,
            'determinant': det
        }
    if abs(det) < 0.01:
        return {
            'score': 0.6,
            'status': 'DEGENERATE',
            'accept': False,
            'reason': f'矩阵退化|det|={abs(det):.4f}<0.01',
            'inlier_count': inlier_count,
            'inlier_ratio': inlier_ratio,
            'determinant': det
        }

    # 综合评分：内点比例权重0.5 + 误差权重0.5
    score = 0.5 * min(inlier_ratio / 0.9, 1.0) + 0.5 * max(1 - median_error / 3000, 0)
    status = 'GOOD' if score >= 0.7 else 'ACCEPTABLE'

    return {
        'score': score,
        'status': status,
        'accept': True,
        'inlier_count': inlier_count,
        'inlier_ratio': inlier_ratio,
        'median_error': median_error,
        'condition_number': cond,
        'determinant': det
    }


def search_location_mbtiles(keyword, province=None, soft_province=None):
    """
    查询地名坐标 - 使用多API并行查询，智能选择最优结果

    支持：高德API + 百度API + 腾讯API 并行查询
    智能降级：多API -> 单API -> MBTiles

    [v3.8.16] 新增软省份约束：
    - province: 强约束，必须匹配
    - soft_province: 软约束，优先匹配，无结果时回退无约束

    Args:
        keyword: 地名关键词
        province: 省份强约束（可选），用于过滤同名地点
        soft_province: 省份软约束（可选），优先尝试但允许回退

    Returns:
        [{'name': str, 'mergeName': str, 'lng': float, 'lat': float, 'source': str}, ...]
    """
    # [v3.8.16] 软省份约束处理：先尝试软约束，无结果再无约束
    if soft_province and not province:
        print(f"[软约束] 尝试用软约束查询: {keyword} (软约束: {soft_province})")
        soft_results = search_location_mbtiles(keyword, province=soft_province, soft_province=None)
        if soft_results:
            print(f"[软约束] {keyword} -> {soft_province} 命中 ({len(soft_results)}个结果)")
            return soft_results
        else:
            print(f"[软约束] {keyword} -> {soft_province} 无结果，回退无约束查询")
            # 继续执行无约束查询

    results = []
    
    # 1. 优先使用多API并行查询（如果已初始化）
    if multi_api_manager and multi_api_manager.apis:
        try:
            print(f"[MultiAPI] 并行查询地名: {keyword}" + (f" (省份约束: {province})" if province else ""))
            multi_results = search_location_multi_api(keyword)

            if multi_results:
                # [*] v3.6关键修复：多API结果也要应用省份约束！
                if province:
                    original_count = len(multi_results)
                    filtered_results = filter_results_by_province(multi_results, province)
                    if filtered_results:
                        print(f"[MultiAPI] 省份约束过滤: {original_count}个 -> {len(filtered_results)}个 (省份: {province})")
                        return filtered_results
                    else:
                        # [*] v3.6修复：省份过滤后无结果时，不返回错误省份的结果
                        # 让代码继续走到MBTiles查询，而不是返回其他省份的同名地点
                        print(f"[MultiAPI] [!] 省份约束'{province}'过滤后无结果，跳过MultiAPI结果，降级到MBTiles")
                        # 不return，继续往下走到MBTiles查询
                else:
                    print(f"[MultiAPI] 找到 {len(multi_results)} 个结果")
                    return multi_results
            else:
                print(f"[MultiAPI] 未找到结果，降级到MBTiles")
        except Exception as e:
            print(f"[MultiAPI] 查询失败: {e}")
            print(f"[降级] 使用MBTiles查询")
    
    # 2. 降级到单个高德API（向后兼容）
    elif amap_api and not amap_api.quota_exceeded:
        try:
            print(f"[高德API] 查询地名: {keyword}")
            amap_results = amap_api.geocode(keyword)
            
            if amap_results:
                for item in amap_results:
                    merge_name_parts = []
                    if item.get('province'):
                        merge_name_parts.append(item['province'])
                    if item.get('city') and item['city'] != item.get('province'):
                        merge_name_parts.append(item['city'])
                    if item.get('district'):
                        merge_name_parts.append(item['district'])
                    
                    merge_name = ''.join(merge_name_parts) if merge_name_parts else keyword
                    
                    results.append({
                        'name': keyword,
                        'mergeName': merge_name,
                        'lng': item['lng'],
                        'lat': item['lat'],
                        'source': 'amap'
                    })
                
                # [*] 省份约束过滤（与MultiAPI分支保持一致）
                if province and results:
                    filtered_results = filter_results_by_province(results, province)
                    if filtered_results:
                        print(f"[高德API] 省份约束过滤: {len(results)}个 -> {len(filtered_results)}个 (省份: {province})")
                        return filtered_results
                    else:
                        print(f"[高德API] 省份约束'{province}'过滤后无结果，降级到MBTiles")
                        # 不return，继续往下走到MBTiles查询
                else:
                    print(f"[高德API] 找到 {len(results)} 个结果")
                    return results
            else:
                print(f"[高德API] 未找到结果，降级到MBTiles")
        except Exception as e:
            print(f"[高德API] 查询失败: {e}")
            if "配额" in str(e) or "quota" in str(e).lower() or "QPS" in str(e).upper():
                print(f"[WARN] 高德API配额/QPS已耗尽")
                if amap_api:
                    amap_api.quota_exceeded = True
            print(f"[降级] 使用MBTiles查询")
    elif amap_api and amap_api.quota_exceeded:
        print(f"[INFO] 高德API配额已耗尽，使用MBTiles查询")
    
    # 3. 最终降级到MBTiles查询
    # [v3.8.3] 使用线程安全的连接获取方式
    conn = get_mbtiles_conn()
    if not conn:
        print(f"[MBTiles] 数据库未连接")
        return []

    try:
        cursor = conn.cursor()
        
        # 精确匹配
        query = "SELECT * FROM regions WHERE name = ?"
        cursor.execute(query, (keyword,))
        rows = cursor.fetchall()
        
        if not rows:
            # 模糊匹配
            query = "SELECT * FROM regions WHERE name LIKE ?"
            cursor.execute(query, (f'%{keyword}%',))
            rows = cursor.fetchall()
        
        for row in rows:
            # [v3.8.17] 坐标转换：MBTiles存储的是GCJ-02坐标，需转换为WGS-84
            # 验证结果：武汉市(GCJ-02) 1230米偏差 → (WGS-84转换后) 878米偏差
            gcj02_lng, gcj02_lat = row[5], row[6]
            wgs84_lng, wgs84_lat = _coord_converter.GCJ02_to_WGS84(gcj02_lng, gcj02_lat)

            results.append({
                'name': row[1],
                'mergeName': row[4],
                'lng': wgs84_lng,  # [v3.8.17] 已转换为WGS-84
                'lat': wgs84_lat,  # [v3.8.17] 已转换为WGS-84
                'source': 'mbtiles'
            })

        # [*] 省份约束过滤：如果提供了省份参数，只保留该省份的结果
        if province and results:
            original_count = len(results)
            # 标准化省份名（去除后缀）
            # [v3.8.17] 使用公共函数
            province_normalized = normalize_province_name(province)

            filtered_results = []
            for r in results:
                merge_name = r.get('mergeName', '')
                # 检查mergeName是否包含该省份
                if province in merge_name or province_normalized in merge_name:
                    filtered_results.append(r)

            if filtered_results:
                print(f"[MBTiles] 省份约束'{province}': {original_count}个 -> {len(filtered_results)}个")
                results = filtered_results
            else:
                # [v3.8.2修复] 省份过滤后无结果，返回空而非保留错误省份的结果
                # 这样可以防止同名地点(如天台山镇→浙江而非四川)污染坐标计算
                print(f"[MBTiles] [!] 省份约束'{province}'过滤后无结果，丢弃{original_count}个外省结果")
                results = []  # 关键修复：返回空而不是保留错误省份

        if results:
            print(f"[MBTiles] 找到 {len(results)} 个结果")
        else:
            print(f"[MBTiles] 未找到结果")

        return results
    except Exception as e:
        print(f"[ERROR] 查询地名错误: {e}")
        return []

def _decode_request_image_data(image_data):
    """Decode a data URL/base64 field into a normalized RGB PIL image."""
    if not isinstance(image_data, str) or not image_data.strip():
        raise PathSelectionError('INVALID_IMAGE_DATA', 'image_data不能为空')

    encoded = image_data.split(',', 1)[1] if ',' in image_data else image_data
    try:
        image_bytes = base64.b64decode(encoded, validate=True)
        image = Image.open(io.BytesIO(image_bytes))
        image.load()
    except Exception as exc:
        raise PathSelectionError('INVALID_IMAGE_DATA', '无法解析上传图片') from exc

    if image.mode == 'RGBA':
        background = Image.new('RGB', image.size, (255, 255, 255))
        background.paste(image, mask=image.getchannel('A'))
        return background
    if image.mode != 'RGB':
        return image.convert('RGB')
    return image


def _extract_red_path_mask_hsv(image):
    """Extract and skeletonize the dominant red path for manual-selection preview."""
    image_rgb = np.ascontiguousarray(np.array(image.convert('RGB')), dtype=np.uint8)
    image_hsv = cv2.cvtColor(image_rgb, cv2.COLOR_RGB2HSV)

    strategies = (
        ((0, 10), (170, 179), 200, 200),
        ((0, 20), (160, 179), 120, 120),
        ((0, 30), (155, 179), 20, 100),
        ((0, 15), (165, 179), 5, 100),
    )
    selected_mask = None
    for low_h, high_h, min_s, min_v in strategies:
        first = cv2.inRange(
            image_hsv,
            np.array([low_h[0], min_s, min_v], dtype=np.uint8),
            np.array([low_h[1], 255, 255], dtype=np.uint8),
        )
        second = cv2.inRange(
            image_hsv,
            np.array([high_h[0], min_s, min_v], dtype=np.uint8),
            np.array([high_h[1], 255, 255], dtype=np.uint8),
        )
        selected_mask = cv2.bitwise_or(first, second)
        if cv2.countNonZero(selected_mask) >= 100:
            break

    if selected_mask is None or cv2.countNonZero(selected_mask) == 0:
        raise PathSelectionError('NO_PATH_PIXELS', '没有检测到可供选择的红色链路')

    kernel = np.ones((3, 3), dtype=np.uint8)
    selected_mask = cv2.morphologyEx(selected_mask, cv2.MORPH_CLOSE, kernel, iterations=1)
    return skeletonize_mask(selected_mask)


def _extract_preview_path_mask(image, extraction_method):
    """Build a skeleton mask for the lightweight manual path preview endpoint."""
    requested_method = str(extraction_method or 'hsv').strip().lower()
    if requested_method == 'unet' and unet_service is not None:
        try:
            result = unet_service.extract_path_pixels(
                image,
                tolerance=config.get('unet.tolerance', 40),
                use_corner_mask=config.get('unet.use_corner_mask', True),
            )
            return skeletonize_mask(result['mask']), 'unet'
        except PathSelectionError:
            raise
        except Exception as exc:
            print(f"[人工选路预览] U-Net失败，回退HSV: {exc}")
            return _extract_red_path_mask_hsv(image), 'hsv_fallback'

    return _extract_red_path_mask_hsv(image), 'hsv'


def _encode_path_mask_preview(
    skeleton_mask,
    start_clicked=None,
    end_clicked=None,
    start_snapped=None,
    end_snapped=None,
):
    """Encode the latest recognized path mask as a visible PNG preview."""
    mask = np.asarray(skeleton_mask)
    if mask.ndim == 3:
        mask = np.max(mask, axis=2)
    mask = (mask > 0).astype(np.uint8) * 255
    if mask.size == 0:
        return None

    # Skeletons are usually only one pixel wide. Dilate only for visualization;
    # path selection still uses the original one-pixel skeleton.
    visible_mask = cv2.dilate(mask, np.ones((5, 5), dtype=np.uint8), iterations=1)
    preview = np.zeros((mask.shape[0], mask.shape[1], 3), dtype=np.uint8)
    preview[visible_mask > 0] = (0, 0, 255)

    def draw_point(point, color, label):
        if point is None:
            return
        x, y = int(round(point[0])), int(round(point[1]))
        if not (0 <= x < preview.shape[1] and 0 <= y < preview.shape[0]):
            return
        cv2.circle(preview, (x, y), 9, color, 2, lineType=cv2.LINE_AA)
        cv2.putText(
            preview,
            label,
            (x + 11, y - 8),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.65,
            color,
            2,
            lineType=cv2.LINE_AA,
        )

    def draw_snap_line(clicked, snapped):
        if clicked is None or snapped is None:
            return
        clicked_point = tuple(int(round(value)) for value in clicked[:2])
        snapped_point = tuple(int(round(value)) for value in snapped[:2])
        cv2.line(preview, clicked_point, snapped_point, (255, 255, 255), 2, cv2.LINE_AA)

    draw_snap_line(start_clicked, start_snapped)
    draw_snap_line(end_clicked, end_snapped)
    draw_point(start_clicked, (0, 255, 0), 'S')
    draw_point(end_clicked, (255, 128, 0), 'E')
    draw_point(start_snapped, (0, 180, 0), 'S snap')
    draw_point(end_snapped, (180, 80, 0), 'E snap')

    # Keep one deterministic server-side file so the latest failed preview can
    # also be retrieved directly from /opt/map-app when needed.
    debug_mask_path = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'debug_manual_path_mask.png',
    )
    cv2.imwrite(debug_mask_path, preview)
    encoded, buffer = cv2.imencode('.png', preview)
    if not encoded:
        return None
    return base64.b64encode(buffer.tobytes()).decode('utf-8')

def _downsample_preview_path(path_points, max_points=2000):
    """Limit preview JSON size while preserving exact first and last points."""
    if len(path_points) <= max_points:
        return path_points
    indices = np.linspace(0, len(path_points) - 1, max_points, dtype=np.int32)
    return [path_points[int(index)] for index in indices]


def _build_confirmed_path_mask(image_size, path_points):
    """Rasterize an ordered preview-confirmed path without re-segmenting the image."""
    width, height = int(image_size[0]), int(image_size[1])
    mask = np.zeros((height, width), dtype=np.uint8)
    if not path_points:
        return mask

    previous = tuple(int(value) for value in path_points[0][:2])
    mask[previous[1], previous[0]] = 255
    for point in path_points[1:]:
        current = tuple(int(value) for value in point[:2])
        cv2.line(mask, previous, current, 255, 1, lineType=cv2.LINE_8)
        previous = current
    return mask


@app.route('/health', methods=['GET', 'OPTIONS'])
def health():
    """健康检查"""
    if request.method == 'OPTIONS':
        return '', 200
    return jsonify({
        'status': 'ok',
        'version': 'mbtiles-ocr',
        'data_source': 'mbtiles-regions',
        'mbtiles_path': MBTILES_PATH,
        'unet': {
            'configured': bool(config.get('unet.enabled', False)),
            'available': bool(UNET_AVAILABLE),
            'initialized': bool(
                unet_service is not None
                and getattr(unet_service, 'model_loaded', False)
            ),
            'model_exists': os.path.exists(UNET_MODEL_PATH),
            'model_path': UNET_MODEL_PATH,
        }
    })

@app.route('/preview_path_selection', methods=['POST', 'OPTIONS'])
def preview_path_selection():
    """Preview the branch selected by two clicks before running the full OCR flow."""
    if request.method == 'OPTIONS':
        return '', 200

    normalized_selection = None
    skeleton_mask = None
    extraction_method = None
    try:
        data = request.get_json(silent=True) or {}
        if 'image_data' not in data:
            raise PathSelectionError('INVALID_IMAGE_DATA', '请求缺少image_data字段')
        if 'path_selection' not in data:
            raise PathSelectionError('INVALID_PATH_SELECTION', '请求缺少path_selection字段')

        image = _decode_request_image_data(data['image_data'])
        preview_max_width = 2000
        if image.width > preview_max_width:
            preview_ratio = preview_max_width / image.width
            preview_size = (preview_max_width, int(round(image.height * preview_ratio)))
            image = image.resize(preview_size, Image.Resampling.LANCZOS)
            print(f"[人工选路预览] 图片缩放到正式OCR尺寸: {preview_size}")
        normalized_selection = scale_path_selection_to_image(
            data['path_selection'],
            image.size,
        )
        skeleton_mask, extraction_method = _extract_preview_path_mask(
            image,
            data.get('path_extraction_method', 'hsv'),
        )
        selection = select_path_between_points(
            skeleton_mask,
            normalized_selection['start_pixel'],
            normalized_selection['end_pixel'],
            max_snap_distance=normalized_selection.get('max_snap_distance_pixels', 120),
            connectivity=8,
        )
        selected_path = selection.pop('path')
        path_mask_image = _encode_path_mask_preview(
            skeleton_mask,
            selection.get('start_clicked_pixel'),
            selection.get('end_clicked_pixel'),
            selection.get('start_snapped_pixel'),
            selection.get('end_snapped_pixel'),
        )
        selection.update({
            'success': True,
            'method': 'manual_image_click',
            'extraction_method': extraction_method,
            'image_size': normalized_selection['image_size'],
            'source_image_size': normalized_selection['source_image_size'],
            'source_start_pixel': normalized_selection['source_start_pixel'],
            'source_end_pixel': normalized_selection['source_end_pixel'],
            'selected_point_count': len(selected_path),
            'selected_curve_path': _downsample_preview_path(selected_path),
            'path_mask_image': path_mask_image,
            'path_mask_image_size': list(skeleton_mask.shape[1::-1]),
        })
        return jsonify(selection)
    except PathSelectionError as selection_error:
        payload = {
            'success': False,
            'error': str(selection_error),
            'error_code': selection_error.code,
            'details': selection_error.details,
            'extraction_method': extraction_method,
        }
        if skeleton_mask is not None and normalized_selection is not None:
            details = selection_error.details or {}
            payload.update({
                'image_size': normalized_selection['image_size'],
                'source_image_size': normalized_selection['source_image_size'],
                'source_start_pixel': normalized_selection['source_start_pixel'],
                'source_end_pixel': normalized_selection['source_end_pixel'],
                'path_mask_image': _encode_path_mask_preview(
                    skeleton_mask,
                    details.get('start_clicked_pixel', normalized_selection['start_pixel']),
                    details.get('end_clicked_pixel', normalized_selection['end_pixel']),
                    details.get('start_snapped_pixel'),
                    details.get('end_snapped_pixel'),
                ),
                'path_mask_image_size': list(skeleton_mask.shape[1::-1]),
            })
        return jsonify(payload), 400
    except Exception as exc:
        print(f"[人工选路预览] 失败: {exc}")
        return jsonify({
            'success': False,
            'error': '人工选路预览失败',
        }), 500

@app.route('/process_image', methods=['POST'])
def process_image_route():
    """处理图片上传请求"""
    global ocr_processor  # 声明全局变量以便后续重新初始化
    manual_path_mask_source = None

    print("\n" + "=" * 80)
    print("[ENTRY] *** process_image_route called ***")
    print("=" * 80)
    start_time = time.time()
    print("[DEBUG] 开始处理图片请求")
    print(f"[DEBUG] 请求时间: {time.strftime('%Y-%m-%d %H:%M:%S')}")

    try:
        # 支持三种上传方式
        image = None
        original_filename = None  # 保存原始文件名，用于生成GeoJSON文件名
        content_type = request.headers.get('Content-Type', '')
        print(f"[DEBUG] Content-Type: {content_type}")

        # 优先支持JSON格式(最稳定)
        request_path_sampling_enabled = None  # 用于存储请求参数中的path_sampling_enabled
        request_path_sampling_interval = None
        request_path_distance_threshold = None
        request_sample_point_radius_ratio = None
        request_path_extraction_method = None  # [*] 路径提取方法: 'hsv' 或 'unet'
        request_known_stations = []  # [*] 非起终点已知站点列表
        request_path_endpoints = None  # 可选：明确指定链路起点、终点经纬度
        request_path_selection = None  # 可选：用户在原图点击的链路像素起终点
        request_known_stations_are_non_endpoints = False  # 新版界面明确区分普通站点与链路端点

        if 'application/json' in content_type:
            print("[DEBUG] 检测到JSON格式")
            try:
                data = request.get_json()
                if not data or 'image_data' not in data:
                    print("[ERROR] JSON缺少image_data字段")
                    return jsonify({'error': 'JSON缺少image_data字段'}), 400

                # [*] 提取path_sampling_enabled参数（如果提供）
                if 'path_sampling_enabled' in data:
                    request_path_sampling_enabled = data['path_sampling_enabled']
                    print(f"[DEBUG] 请求参数path_sampling_enabled: {request_path_sampling_enabled}")

                # [*] 提取其他路径采样配置参数
                if 'path_sampling_interval' in data:
                    request_path_sampling_interval = data['path_sampling_interval']
                    print(f"[DEBUG] 请求参数path_sampling_interval: {request_path_sampling_interval}")

                if 'path_distance_threshold' in data:
                    request_path_distance_threshold = data['path_distance_threshold']
                    print(f"[DEBUG] 请求参数path_distance_threshold: {request_path_distance_threshold}")

                if 'sample_point_radius_ratio' in data:
                    request_sample_point_radius_ratio = data['sample_point_radius_ratio']
                    print(f"[DEBUG] 请求参数sample_point_radius_ratio: {request_sample_point_radius_ratio}")
                
                # [*] 提取路径提取方法参数
                if 'path_extraction_method' in data:
                    request_path_extraction_method = data['path_extraction_method']
                    print(f"[DEBUG] 请求参数path_extraction_method: {request_path_extraction_method}")

                # [*] 提取已知站点列表
                if 'known_stations' in data:
                    request_known_stations = data['known_stations']
                    print(f"[DEBUG] 请求参数known_stations: {len(request_known_stations)}个站点")

                if 'known_stations_are_non_endpoints' in data:
                    request_known_stations_are_non_endpoints = data['known_stations_are_non_endpoints'] is True
                    print(
                        "[DEBUG] known_stations角色: "
                        + ("非起终点站点" if request_known_stations_are_non_endpoints else "兼容旧版端点候选")
                    )

                if 'path_endpoints' in data:
                    request_path_endpoints = data['path_endpoints']
                    print("[DEBUG] 请求参数path_endpoints: 已提供链路起止坐标")

                if 'path_selection' in data:
                    request_path_selection = data['path_selection']
                    print("[DEBUG] 请求参数path_selection: 已提供图片点击起终点")

                base64_str = data['image_data']
                print(f"[DEBUG] Base64字符串长度: {len(base64_str)}")
                print(f"[DEBUG] Base64前50字符: {base64_str[:50]}")

                if base64_str.startswith('data:image/'):
                    base64_str = base64_str.split(",")[-1]
                    print(f"[DEBUG] 去除前缀后长度: {len(base64_str)}")

                # 添加详细的Base64解码错误捕获
                try:
                    image_bytes = base64.b64decode(base64_str)
                    print(f"[DEBUG] Base64解码成功, 大小: {len(image_bytes)} bytes")
                except Exception as b64_error:
                    print(f"[ERROR] Base64解码失败: {b64_error}")
                    import traceback
                    traceback.print_exc()
                    return jsonify({'error': f'Base64解码失败: {str(b64_error)}'}), 400

                # 添加详细的图像打开错误捕获
                try:
                    image = Image.open(io.BytesIO(image_bytes))
                    print(f"[INFO] 图像打开成功, 尺寸: {image.size}, 模式: {image.mode}")
                except Exception as img_error:
                    print(f"[ERROR] 图像打开失败: {img_error}")
                    import traceback
                    traceback.print_exc()
                    return jsonify({'error': f'图像打开失败: {str(img_error)}'}), 400

            except Exception as json_error:
                print(f"[ERROR] JSON解析失败: {json_error}")
                import traceback
                traceback.print_exc()
                return jsonify({'error': f'JSON解析失败: {str(json_error)}'}), 400

        else:
            # 方式2和3: FormData或URL-encoded (容易引发ClientDisconnected)
            try:
                if 'image' in request.files:
                    # 方式2: 文件上传(FormData)
                    print("[DEBUG] 检测到文件上传格式")
                    file = request.files['image']
                    if file.filename == '':
                        print("[ERROR] 文件名为空")
                        return jsonify({'error': '没有选择文件'}), 400
                    original_filename = file.filename  # 保存原始文件名
                    image_bytes = file.read()
                    print(f"[DEBUG] 文件大小: {len(image_bytes)} bytes")
                    image = Image.open(io.BytesIO(image_bytes))
                    print(f"[INFO] 收到文件上传: {file.filename}, 图片尺寸: {image.size}")

                elif 'image_data' in request.form:
                    # 方式3: URL-encoded Base64
                    print("[DEBUG] 检测到URL-encoded Base64格式")
                    base64_str = request.form['image_data']
                    if base64_str.startswith('data:image/'):
                        base64_str = base64_str.split(",")[-1]
                    image_bytes = base64.b64decode(base64_str)
                    print(f"[DEBUG] Base64解码后大小: {len(image_bytes)} bytes")
                    image = Image.open(io.BytesIO(image_bytes))
                    print(f"[INFO] 收到Base64数据, 图片尺寸: {image.size}")
                else:
                    print("[ERROR] 未找到图片数据")
                    return jsonify({'error': '没有上传文件'}), 400

                # [*] FormData方式中解析known_stations
                if 'known_stations' in request.form:
                    import json as _json
                    try:
                        request_known_stations = _json.loads(request.form['known_stations'])
                        print(f"[DEBUG] FormData known_stations: {len(request_known_stations)}个站点")
                    except Exception:
                        print("[WARN] known_stations JSON解析失败，忽略")

                if 'known_stations_are_non_endpoints' in request.form:
                    raw_non_endpoint_flag = request.form['known_stations_are_non_endpoints']
                    request_known_stations_are_non_endpoints = str(raw_non_endpoint_flag).strip().lower() in {
                        '1', 'true', 'yes', 'on'
                    }
                    print(
                        "[DEBUG] FormData known_stations角色: "
                        + ("非起终点站点" if request_known_stations_are_non_endpoints else "兼容旧版端点候选")
                    )

                if 'path_endpoints' in request.form:
                    import json as _json
                    try:
                        request_path_endpoints = _json.loads(request.form['path_endpoints'])
                        print("[DEBUG] FormData path_endpoints: 已提供链路起止坐标")
                    except Exception:
                        return jsonify({'error': 'path_endpoints JSON解析失败'}), 400

                if 'path_selection' in request.form:
                    import json as _json
                    try:
                        request_path_selection = _json.loads(request.form['path_selection'])
                        print("[DEBUG] FormData path_selection: 已提供图片点击起终点")
                    except Exception:
                        return jsonify({'error': 'path_selection JSON解析失败'}), 400

            except Exception as form_error:
                print(f"[ERROR] FormData解析失败(ClientDisconnected): {form_error}")
                print("[WARN] 请使用JSON格式上传(Content-Type: application/json)")
                return jsonify({'error': '请使用JSON格式上传图片数据'}), 400

        normalized_path_selection = None
        try:
            path_endpoint_pair, path_endpoint_source = select_endpoint_pair(
                request_path_endpoints,
                request_known_stations,
                allow_known_stations_fallback=not request_known_stations_are_non_endpoints,
            )
        except ValueError as endpoint_error:
            print(f"[ERROR] 链路端点参数无效: {endpoint_error}")
            return jsonify({'error': f'链路端点参数无效: {endpoint_error}'}), 400

        if path_endpoint_pair:
            print(
                f"[链路端点] 使用{path_endpoint_source}: "
                f"{path_endpoint_pair[0]['name']} -> {path_endpoint_pair[1]['name']}"
            )
        elif request_known_stations_are_non_endpoints and len(request_known_stations) != 0:
            print("[链路端点] 普通已知站点不参与端点推断，未提供链路起终点")
        elif len(request_known_stations) != 0:
            print("[链路端点] 兼容旧版输入：已知站点数量不是2，跳过中间点经纬度计算")

        # [*] 在处理前确定最终的配置参数（优先使用请求参数，其次使用config配置）
        print("\n" + "=" * 60)
        print("[配置] 确定最终参数")

        # 1. path_sampling_enabled
        # [v3.8.20] 强制使用配置文件的值，忽略请求参数
        path_sampling_enabled = config.get('ocr.path_sampling_enabled', False)
        print(f"[配置] path_sampling_enabled = {path_sampling_enabled} (强制使用config)")

        # 2. path_sampling_interval
        if request_path_sampling_interval is not None:
            path_sampling_interval = request_path_sampling_interval
            print(f"[配置] path_sampling_interval = {path_sampling_interval}px (来自请求参数)")
        else:
            path_sampling_interval = config.get('ocr.path_sampling_interval', 120)
            print(f"[配置] path_sampling_interval = {path_sampling_interval}px (来自config)")

        # 3. path_distance_threshold
        if request_path_distance_threshold is not None:
            path_distance_threshold = request_path_distance_threshold
            print(f"[配置] path_distance_threshold = {path_distance_threshold}px (来自请求参数)")
        else:
            path_distance_threshold = config.get('ocr.path_distance_threshold', 60)
            print(f"[配置] path_distance_threshold = {path_distance_threshold}px (来自config)")

        # 4. sample_point_radius_ratio
        if request_sample_point_radius_ratio is not None:
            sample_point_radius_ratio = request_sample_point_radius_ratio
            print(f"[配置] sample_point_radius_ratio = {sample_point_radius_ratio} (来自请求参数)")
        else:
            sample_point_radius_ratio = config.get('ocr.sample_point_radius_ratio', 0.15)
            print(f"[配置] sample_point_radius_ratio = {sample_point_radius_ratio} (来自config)")

        # 5. path_extraction_method（路径提取方法）
        if request_path_extraction_method is not None:
            path_extraction_method = request_path_extraction_method
            print(f"[配置] path_extraction_method = {path_extraction_method} (来自请求参数)")
        else:
            path_extraction_method = 'unet' if config.get('unet.enabled', False) else 'hsv'
            print(f"[配置] path_extraction_method = {path_extraction_method} (来自config)")

        # 6. path_order_method（路径点排序方法）
        path_order_method = str(config.get('path.order_method', 'bfs')).lower()
        if path_order_method not in ('bfs', 'legacy'):
            print(f"[配置] [WARN] 未知path.order_method={path_order_method}，回退为bfs")
            path_order_method = 'bfs'
        path_order_min_points = int(config.get('path.order_min_points', 10))
        print(f"[配置] path.order_method = {path_order_method}")
        print(f"[配置] path.order_min_points = {path_order_min_points}")

        print("=" * 60 + "\n")

        # OCR识别 - 使用全局processor
        if not ocr_processor:
            print("[ERROR] OCR处理器未初始化")
            return jsonify({'error': 'OCR服务未初始化'}), 500

        # [v3.8.15] 图像预处理和优化 - 禁用缩放测试
        # 重要：地图图片上的城市名文字通常较小，过度缩放会导致PaddleOCR检测不到
        # 测试：完全禁用缩放，看看原始分辨率下的识别效果
        max_width = 2000  # v3.8.15测试：禁用缩放，保留原始分辨率
        if image.width > max_width:
            ratio = max_width / image.width
            new_size = (max_width, int(image.height * ratio))
            image = image.resize(new_size, Image.Resampling.LANCZOS)
            print(f"[INFO] 图片已缩放: {new_size} (v3.8.11: max_width=2000)")

        # 人工点击坐标必须在所有图片缩放完成后再映射。否则大图在OCR阶段
        # 缩放到2000px宽时，点击坐标仍停留在原图尺度，会产生数百像素假误差。
        if request_path_selection is not None:
            normalized_path_selection = scale_path_selection_to_image(
                request_path_selection,
                image.size,
            )
            print(
                "[人工选路] 点击坐标已缩放到最终处理图片: "
                f"{normalized_path_selection['start_pixel']} -> "
                f"{normalized_path_selection['end_pixel']}; "
                f"scale={normalized_path_selection['scale']}"
            )
            confirmed_point_count = len(
                normalized_path_selection.get('selected_curve_path') or []
            )
            if confirmed_point_count >= 2:
                print(
                    "[人工选路] 已接收预览确认路径: "
                    f"{confirmed_point_count}个有序路径像素，正式处理将跳过二次分割"
                )

        # 确保图像格式正确并转换为RGB - 修复内存连续性问题
        if image.mode != 'RGB':
            if image.mode == 'RGBA':
                bg = Image.new('RGB', image.size, (255, 255, 255))
                bg.paste(image, mask=image.split()[3])
                image = bg
            else:
                image = image.convert('RGB')

        # 转换为numpy数组并确保内存连续
        image_array = np.ascontiguousarray(np.array(image), dtype=np.uint8)
        print(f"[DEBUG] 图像数组形状: {image_array.shape}, 是否连续: {image_array.flags['C_CONTIGUOUS']}")

        # [v3.8.11] 地图图像预处理：CLAHE对比度增强
        # 解决问题：地图上的城市名文字颜色淡、对比度低，PaddleOCR检测不到
        try:
            print("[v3.8.11] 开始CLAHE对比度增强...")
            # 转换到LAB色彩空间（L通道是亮度）
            lab = cv2.cvtColor(image_array, cv2.COLOR_RGB2LAB)
            l_channel, a_channel, b_channel = cv2.split(lab)

            # # 对L通道应用CLAHE（自适应直方图均衡化）
            # clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
            # cl = clahe.apply(l_channel)

            # 合并通道并转回RGB
            enhanced_lab = cv2.merge((l_channel, a_channel, b_channel))
            image_array = cv2.cvtColor(enhanced_lab, cv2.COLOR_LAB2RGB)

            # 确保内存连续
            image_array = np.ascontiguousarray(image_array, dtype=np.uint8)
            print(f"[v3.8.11] CLAHE增强完成，图像形状: {image_array.shape}")
        except Exception as clahe_error:
            print(f"[v3.8.11] CLAHE增强失败（不影响主流程）: {clahe_error}")

        # 使用锁保护OCR处理，并添加重试机制 + 超时处理
        max_retries = 2
        retry_count = 0
        ocr_results = None

        # 添加超时保护(最多等待30秒获取锁)
        lock_acquired = ocr_lock.acquire(timeout=30)

        if not lock_acquired:
            print("[ERROR] OCR锁获取超时,可能有其他请求正在处理")
            return jsonify({'error': 'OCR服务繁忙,请稍后重试'}), 503

        try:
            while retry_count <= max_retries:
                try:
                    print(f"[DEBUG] OCR尝试 {retry_count + 1}/{max_retries + 1}")
                    # OCR识别：开启锐化，降低置信度阈值以获取更多候选结果
                    ocr_results = ocr_processor.process_image(
                        image_array,
                        use_sharpen=False,  # [测试] 关闭锐化，和服务器一致
                        confidence_threshold=0.2  # 降低阈值以获取更多识别结果
                    )
                    print(f"[DEBUG] OCR处理完成，结果数量: {len(ocr_results)}")

                    # [*] 检查是否因为OCR内部错误返回空结果（需要重试）
                    if len(ocr_results) == 0 and retry_count == 0:
                        # 第一次尝试返回空结果，可能是PaddleOCR内部错误
                        # 等待1秒后重试
                        print("[WARN] OCR返回空结果，可能是内部错误，等待1秒后重试")
                        retry_count += 1
                        time.sleep(1)
                        continue

                    break  # 成功，跳出循环
                except RuntimeError as e:
                    error_str = str(e)
                    if "Unknown exception" in error_str or "could not execute a primitive" in error_str:
                        retry_count += 1
                        print(f"[WARN] OCR RuntimeError(尝试 {retry_count}/{max_retries + 1}): {e}")
                        if retry_count > max_retries:
                            print("[ERROR] OCR重试次数已耗尽")
                            return jsonify({'error': 'OCR识别失败(模型错误),请重试'}), 500

                        # 重要修复：Unknown exception通常是模型内部状态损坏
                        # 尝试重新初始化OCR处理器
                        print("[FIX] 尝试重新初始化OCR处理器...")
                        try:
                            # [v3.8.3] 先释放旧实例，防止内存泄漏
                            old_processor = ocr_processor
                            ocr_processor = None
                            if old_processor is not None:
                                del old_processor
                                import gc
                                gc.collect()  # 强制垃圾回收释放PaddlePaddle内存
                                print("[FIX] 旧OCR处理器已释放")

                            # 创建新实例
                            ocr_processor = PaddleOCRProcessor()
                            print("[FIX] OCR处理器重新初始化成功")
                        except Exception as reinit_error:
                            print(f"[ERROR] OCR处理器重新初始化失败: {reinit_error}")

                        time.sleep(1)  # 延长延迟时间给模型更多恢复时间
                    else:
                        raise  # 其他RuntimeError直接抛出
                except Exception as ocr_ex:
                    import traceback
                    print(f"[ERROR] OCR处理异常: {ocr_ex}")
                    traceback.print_exc()  # 打印完整堆栈
                    return jsonify({'error': f'OCR处理失败: {str(ocr_ex)}'}), 500
        finally:
            # 确保释放锁
            ocr_lock.release()
            print("[DEBUG] OCR锁已释放")

        if ocr_results is None:
            print("[ERROR] OCR处理返回None")
            return jsonify({'error': 'OCR识别失败'}), 500

        # 提取地名文本 [*] 重要修复：保留完整OCR结果（包含bbox），用于降级策略
        # [v3.8.9] 增加黑名单过滤，避免误识别词汇（如"展区"、"在建"等）
        print("[DEBUG] 开始提取地名文本")
        location_names = []
        ocr_results_with_bbox = []  # [*] 新增：保存完整OCR结果（含bbox）
        seen = set()
        filtered_by_blacklist = 0  # [v3.8.9] 统计被黑名单过滤的数量
        for result in ocr_results:
            cleaned_text = clean_location_text(result['text'])
            if cleaned_text and len(cleaned_text) >= 2 and cleaned_text not in seen:
                # [v3.8.9] 调用is_valid_place_name进行黑名单过滤
                is_valid, reason = is_valid_place_name(
                    cleaned_text,
                    province=None,  # 全图OCR时省份未知
                    check_blacklist=True,
                    check_province=False
                )
                if not is_valid:
                    filtered_by_blacklist += 1
                    print(f"[OCR过滤] '{cleaned_text}' -> 跳过 (原因: {reason})")
                    continue

                location_names.append(cleaned_text)
                seen.add(cleaned_text)
                # [*] 保存完整结果，包含bbox用于降级策略
                ocr_results_with_bbox.append({
                    'text': cleaned_text,
                    'box': result.get('box'),
                    'confidence': result.get('confidence', 0)
                })

        print(f"[OCR] 识别到 {len(location_names)} 个地名 (过滤了{filtered_by_blacklist}个黑名单词): {location_names[:5]}")

        # [*] 如果启用路径采样OCR，允许全图OCR没识别到地名（后续会用路径采样）
        if not location_names and not path_sampling_enabled and not path_endpoint_pair:
            print("[ERROR] 未识别到地名、未启用路径采样OCR且未提供两个链路端点")
            return jsonify({'error': '未识别到地名，且未提供两个链路端点'}), 400
        elif not location_names and path_endpoint_pair:
            print("[INFO] 全图OCR未识别到地名，使用已知链路端点继续计算中间点")
        elif not location_names and path_sampling_enabled:
            print("[INFO] 全图OCR未识别到地名，但启用了路径采样OCR，继续处理")

        # ============================================================
        # [*] v3.6核心修复：两阶段地名查询（省份约束）
        # 解决问题：同名地点（街口镇、中洲镇等）定位到错误省份
        # ============================================================
        all_locations = []
        known_station_coords = []  # 独立存储已知站点，不污染 all_locations
        map_lng = 0
        map_lat = 0
        endpoint_midpoint_result = None
        if path_endpoint_pair:
            endpoint_midpoint_result = calculate_endpoint_midpoint_lnglat(
                path_endpoint_pair
            )
            endpoint_midpoint_result['endpoint_source'] = path_endpoint_source
            map_lng = endpoint_midpoint_result['lng']
            map_lat = endpoint_midpoint_result['lat']
            print(
                f"[链路端点] 中间坐标: ({map_lng:.6f}, {map_lat:.6f}), "
                f"端点距离={endpoint_midpoint_result['endpoint_distance_m']:.3f}m, "
                f"闭合链路={endpoint_midpoint_result['is_closed_path']}"
            )

        # [*] 构建地名到bbox的映射
        name_to_bbox = {}
        for ocr_item in ocr_results_with_bbox:
            name_to_bbox[ocr_item['text']] = ocr_item.get('box')

        # 初始化main_province和soft_province（防止未定义错误）
        main_province = None
        soft_province = None  # [v3.8.16] 软省份约束
        ocr_extracted_province = None

        # 链路起终点和非起终点站点都作为OCR地名定位参考；端点另外用于中间点计算。
        known_station_candidates = []
        if path_endpoint_pair:
            known_station_candidates.extend(
                ('链路端点', endpoint) for endpoint in path_endpoint_pair
            )
        known_station_candidates.extend(
            ('非起终点站点', station) for station in request_known_stations
        )

        seen_known_stations = set()
        for station_role, station in known_station_candidates:
            if not isinstance(station, dict):
                print(f"[已知站点] 跳过格式错误的{station_role}: {station}")
                continue
            if station.get('lng') is None or station.get('lat') is None:
                print(f"[已知站点] 跳过缺少经纬度的{station_role}: {station}")
                continue

            station_name = str(station.get('name', station_role))
            station_lng = float(station['lng'])
            station_lat = float(station['lat'])
            station_key = (station_name, station_lng, station_lat)
            if station_key in seen_known_stations:
                continue
            seen_known_stations.add(station_key)

            known_station_coords.append({
                'name': station_name,
                'lng': station_lng,
                'lat': station_lat,
            })
            print(
                f"[已知站点] 记录{station_role}: {station_name} "
                f"({station_lng}, {station_lat})"
            )

        if known_station_coords:
            print(
                f"[已知站点] 共记录 {len(known_station_coords)} 个OCR定位参考站点"
                "（包含链路起终点和非起终点站点）"
            )

        if location_names:
            print("\n" + "=" * 60)
            print("[v3.8] 启用两阶段地名查询（多证据投票机制）")
            print("=" * 60)

            # [*] v3.8: 创建投票器，先从OCR文本中收集省份证据
            ocr_voter = ProvinceVoter()

            # [*] v3.8: 从OCR文本中直接提取省份关键词（如"安徽超威电"），添加到投票器
            ocr_extracted_province, ocr_province_confidence = extract_province_from_ocr_texts(location_names, voter=ocr_voter)
            if ocr_extracted_province and ocr_province_confidence >= 0.8:
                print(f"[v3.8] OCR文本直接提取省份: {ocr_extracted_province} (置信度={ocr_province_confidence:.1f})")
                print(f"[v3.8] OCR省份证据已加入投票（权重: {VOTE_WEIGHTS['ocr_text']}）")


            # [v3.8.16] 调用两阶段查询函数，传入投票器和已知站点
            all_locations, main_province, final_voter, soft_province = two_phase_location_query(location_names, name_to_bbox, ocr_voter=ocr_voter, known_stations=known_station_coords)

            # [*] v3.8: 使用投票结果覆盖main_province
            voted_province, voted_confidence, _ = final_voter.get_winner()
            if voted_province:
                # 标准化省份名（添加"省"后缀）
                voted_province_full = voted_province + '省' if not voted_province.endswith(('省', '市', '区')) else voted_province
                if main_province and main_province != voted_province_full and voted_confidence >= 0.5:
                    print(f"[v3.8投票结果] 覆盖省份: {main_province} -> {voted_province_full} (投票置信度: {voted_confidence:.1%})")
                    main_province = voted_province_full
                elif not main_province and voted_confidence >= 0.5:
                    main_province = voted_province_full
                    print(f"[v3.8投票结果] 确定省份: {main_province} (投票置信度: {voted_confidence:.1%})")

            # [*] v3.8: 保存ocr_extracted_province供后续过滤使用
            ocr_extracted_province = main_province if main_province else ocr_extracted_province

            print("=" * 60)

        # 统计有效bbox_center数量
        bbox_count = sum(1 for loc in all_locations if loc.get('bbox_center'))
        print(f"[DEBUG] 总共找到 {len(all_locations)} 个位置")
        print(f"[DEBUG] 其中 {bbox_count} 个位置有有效的bbox_center（可用于降级策略）")

        # [*] 如果启用路径采样OCR，允许没有结果（后续会用路径采样）
        if not all_locations and not path_sampling_enabled and not path_endpoint_pair:
            print("[ERROR] 未能匹配到有效地名且未提供两个链路端点")
            return jsonify({'error': '未能匹配到有效地名，且未提供两个链路端点'}), 400
        elif not all_locations and path_endpoint_pair:
            print("[INFO] 未匹配到地名坐标，使用已知链路端点继续计算中间点")
        elif not all_locations and path_sampling_enabled:
            print("[INFO] 未能匹配到有效地名，但启用了路径采样OCR，继续处理")

        # 选择主要省份并计算中心点
        filtered_locations = []  # 默认值
        clean_coords = []  # 默认值

        # 修复：只要有位置数据就计算坐标，不管省份是否确定（置信度低时main_province可能为None）
        if all_locations:
            print(f"[省份] 主要省份: {main_province or '未确定(置信度低)'}")

            # [*] v3.8: 如果投票确定了省份，用省份作为权重因子（而非强制排除）
            # 改进：支持跨省地图，相邻省份的地名也保留
            if ocr_extracted_province:
                ocr_province_normalized = normalize_province_name(ocr_extracted_province)

                # 定义相邻省份（跨省地图场景）- v3.8.3补全所有省份
                adjacent_provinces = {
                    # 华东地区
                    '安徽': ['江苏', '浙江', '江西', '湖北', '河南', '山东'],
                    '江苏': ['安徽', '浙江', '山东', '上海'],
                    '浙江': ['安徽', '江苏', '江西', '福建', '上海'],
                    '上海': ['江苏', '浙江'],
                    '福建': ['浙江', '江西', '广东'],
                    '山东': ['安徽', '江苏', '河南', '河北'],
                    # 华中地区
                    '湖北': ['安徽', '河南', '湖南', '江西', '重庆', '陕西'],
                    '湖南': ['湖北', '江西', '广东', '广西', '贵州', '重庆'],
                    '江西': ['安徽', '浙江', '福建', '广东', '湖南', '湖北'],
                    '河南': ['安徽', '山东', '河北', '山西', '陕西', '湖北'],
                    # 华北地区
                    '河北': ['山东', '河南', '山西', '内蒙古', '辽宁', '北京', '天津'],
                    '山西': ['河北', '河南', '陕西', '内蒙古'],
                    '北京': ['河北', '天津'],
                    '天津': ['河北', '北京'],
                    # 华南地区
                    '广东': ['江西', '湖南', '广西', '福建', '海南'],
                    '广西': ['广东', '湖南', '贵州', '云南'],
                    '海南': ['广东'],
                    # 西南地区
                    '四川': ['重庆', '云南', '贵州', '西藏', '青海', '甘肃', '陕西'],
                    '重庆': ['四川', '贵州', '湖南', '湖北', '陕西'],
                    '云南': ['四川', '贵州', '广西', '西藏'],
                    '贵州': ['四川', '重庆', '湖南', '广西', '云南'],
                    '西藏': ['四川', '云南', '青海', '新疆'],
                    # 西北地区
                    '陕西': ['四川', '重庆', '湖北', '河南', '山西', '内蒙古', '宁夏', '甘肃'],
                    '甘肃': ['四川', '青海', '新疆', '内蒙古', '宁夏', '陕西'],
                    '青海': ['四川', '西藏', '新疆', '甘肃'],
                    '宁夏': ['陕西', '甘肃', '内蒙古'],
                    '新疆': ['西藏', '青海', '甘肃', '内蒙古'],
                    # 东北地区
                    '辽宁': ['河北', '内蒙古', '吉林'],
                    '吉林': ['辽宁', '内蒙古', '黑龙江'],
                    '黑龙江': ['吉林', '内蒙古'],
                    # 内蒙古（跨多个区域）
                    '内蒙古': ['黑龙江', '吉林', '辽宁', '河北', '山西', '陕西', '宁夏', '甘肃', '新疆'],
                }

                adjacent_list = adjacent_provinces.get(ocr_province_normalized, [])

                province_filtered = []
                adjacent_filtered = []
                excluded = []

                for loc in all_locations:
                    loc_province = extract_province_from_mergename(loc.get('mergeName', ''))
                    loc_province_normalized = normalize_province_name(loc_province) if loc_province else ''

                    if loc_province_normalized == ocr_province_normalized:
                        # 主省份：优先保留
                        province_filtered.append(loc)
                    elif loc_province_normalized in adjacent_list:
                        # 相邻省份：也保留（支持跨省地图）
                        adjacent_filtered.append(loc)
                    elif not loc_province:
                        # [v3.8.19修复] 未知省份：需要进一步检查mergeName
                        # 如果mergeName也没有省份信息，说明这是垃圾识别结果，应该排除
                        merge_name = loc.get('mergeName', '')
                        if merge_name and any(x in merge_name for x in ['省', '市', '自治区']):
                            # mergeName包含省份信息，可能是本地MBTiles数据
                            province_filtered.append(loc)
                        else:
                            # mergeName不包含省份信息，这是垃圾地名，排除！
                            excluded.append(f"{loc.get('name')}(无省份信息)")
                    else:
                        # 不相邻的省份：排除
                        excluded.append(f"{loc.get('name')}({loc_province})")

                # 合并结果：主省份 + 相邻省份
                combined_filtered = province_filtered + adjacent_filtered

                if combined_filtered:
                    print(f"[v3.7.1省份过滤] 主省份({ocr_extracted_province}): {len(province_filtered)}个")
                    print(f"[v3.7.1省份过滤] 相邻省份: {len(adjacent_filtered)}个")
                    if excluded:
                        print(f"[v3.7.1省份过滤] 排除远距离省份: {', '.join(excluded[:10])}{'...' if len(excluded) > 10 else ''}")
                    print(f"[v3.7.1省份过滤] 原{len(all_locations)}个 -> 过滤后{len(combined_filtered)}个")
                    filtered_locations = combined_filtered
                else:
                    print(f"[v3.7.1省份过滤] 警告: 过滤后无结果，使用原始结果")
                    filtered_locations = all_locations
            else:
                # 过滤该省份的地名（两阶段查询已经做了大部分过滤，这里再确认一次）
                filtered_locations = [
                    loc for loc in all_locations
                    if not loc.get('province_mismatch')  # 排除标记为可能不匹配的
                ]

            # 如果过滤后没有了，就用全部结果
            if not filtered_locations:
                filtered_locations = all_locations

            if not filtered_locations:
                return jsonify({'error': '过滤后无有效数据'}), 400

            # 提取坐标
            coords = [(loc['lng'], loc['lat']) for loc in filtered_locations]

            # [*] v3.6.2: 使用IQR智能过滤替代3σ方法
            # IQR方法对极端离群值更鲁棒，天然支持跨省地图
            print(f"[坐标计算] 原始坐标数: {len(coords)}")
            map_lat, map_lng, valid_coords = calculate_smart_center(coords)

            # 如果IQR过滤失败，回退到原始median计算
            if map_lat is None or map_lng is None:
                coords_array = np.array(coords)
                map_lng = float(np.median(coords_array[:, 0]))
                map_lat = float(np.median(coords_array[:, 1]))
                print(f"[坐标计算] IQR过滤无效，回退到median计算")

            # 保留clean_coords变量供后续使用
            clean_coords = valid_coords if valid_coords else coords

            processing_time = int((time.time() - start_time) * 1000)

            print(f"[结果] 坐标: ({map_lng:.6f}, {map_lat:.6f}), 耗时: {processing_time}ms")
        else:
            # 没有province_count，使用默认坐标（将由路径采样OCR计算）
            processing_time = int((time.time() - start_time) * 1000)
            print(f"[INFO] 全图OCR未获得有效坐标，等待路径采样OCR，耗时: {processing_time}ms")

        # [*] 路径提取：U-Net深度学习 或 HSV颜色分离
        processed_image_base64 = None
        manual_path_mask_source = None  # 最近一次正式OCR人工选路所使用的识别掩码
        curve_path_pixels = []
        dominant_color = None  # U-Net提取的主颜色
        path_result = None     # [NEW] 线性映射结果（路径经纬度坐标）
        path_selection_result = None  # 人工点击吸附、分叉与选中路径元数据
        path_midpoint_result = None  # 已知链路端点推算的路径50%中间点
        confirmed_curve_path = (
            normalized_path_selection.get('selected_curve_path', [])
            if normalized_path_selection is not None
            else []
        )
        use_confirmed_curve_path = len(confirmed_curve_path) >= 2

        # 检查是否启用U-Net
        # [*] 使用请求参数覆盖config配置
        use_unet = (
            not use_confirmed_curve_path
            and (path_extraction_method == 'unet')
            and unet_service is not None
            and UNET_AVAILABLE
        )
        print(f"[DEBUG U-Net检查] path_extraction_method={path_extraction_method}, unet_service={unet_service is not None}, UNET_AVAILABLE={UNET_AVAILABLE}")
        print(f"[DEBUG U-Net检查] use_unet结果={use_unet}")

        if use_confirmed_curve_path:
            print("\n" + "=" * 60)
            print("[路径提取] 使用人工预览确认路径，跳过U-Net/HSV二次分割")
            print("=" * 60)
        elif use_unet:
            print("\n" + "=" * 60)
            print("[路径提取] 使用U-Net深度学习分割")
            print("=" * 60)
        else:
            if config.get('unet.enabled', False) and not unet_service:
                print("[WARN] U-Net已启用但服务未初始化，回退到HSV方法")
            print("\n" + "=" * 60)
            print("[路径提取] 使用HSV颜色分离")
            print("=" * 60)

        # [*] 新增：用于标记是否需要降级到HSV
        unet_failed = False

        try:
            if use_unet:
                # ========== U-Net深度学习路径提取 ==========
                print("[U-Net] 开始U-Net路径提取...", flush=True)

                # 读取U-Net配置参数（带默认值）
                unet_tolerance = config.get('unet.tolerance', 40)
                unet_use_corner_mask = config.get('unet.use_corner_mask', True)
                unet_corner_size = config.get('unet.corner_mask_size', 100)

                print(f"[U-Net] 配置: dynamic_color=DBSCAN, tolerance={unet_tolerance}, corner_mask={unet_use_corner_mask}")

                # 调用U-Net提取路径像素
                unet_result = unet_service.extract_path_pixels(
                    image,
                    tolerance=unet_tolerance,
                    use_corner_mask=unet_use_corner_mask
                )

                # 提取结果
                curve_path_pixels = unet_result['coordinates']  # [(x, y), ...]
                dominant_color = unet_result['dominant_color']   # [R, G, B]
                unet_mask = unet_result['mask']                 # 分割掩膜

                print(f"[U-Net] 提取到 {len(curve_path_pixels)} 个路径像素")
                print(f"[U-Net] 主颜色: RGB{tuple(dominant_color)}")

                # [v3.8.33] 骨架化处理（和原版D:\map_v3一致）
                # 解决问题：宽线排序时丢失大量点（5004->217）
                # 骨架化后：细线排序100%保留（825->825）
                print(f"[U-Net] 开始骨架化处理...")
                skeleton = skeletonize_mask(unet_mask)
                manual_path_mask_source = skeleton

                # 从骨架提取坐标（替换原始坐标）
                ys, xs = np.where(skeleton > 0)
                curve_path_pixels = [[int(x), int(y)] for x, y in zip(xs, ys)]
                print(f"[U-Net] 骨架化后: {len(curve_path_pixels)} 个像素")

                # [FIX] U-Net路径像素排序（优先BFS主路径，保留legacy回退）
                if len(curve_path_pixels) >= path_order_min_points:
                    print(f"[U-Net] 开始路径排序... method={path_order_method}")
                    points_array = np.array(curve_path_pixels)
                    curve_path_pixels, order_used, selection_meta = order_curve_path(
                        binary_mask=skeleton,
                        points_array=points_array,
                        distance_limit=10,
                        order_method=path_order_method,
                        min_points=path_order_min_points,
                        already_skeletonized=True,
                        path_selection=normalized_path_selection,
                        return_metadata=True,
                    )
                    if selection_meta is not None:
                        path_selection_result = selection_meta
                    print(f"[U-Net] 路径排序完成: {len(curve_path_pixels)} 个有序点 (method={order_used})")
                else:
                    print(f"[U-Net] [!] 路径点过少({len(curve_path_pixels)})，跳过排序")

                # [*] 检查U-Net是否成功提取路径，如果失败则标记降级
                if len(curve_path_pixels) < path_order_min_points:
                    print(f"[U-Net] [!] 路径像素数({len(curve_path_pixels)})<{path_order_min_points}，标记降级到HSV")
                    unet_failed = True

                # 创建可视化图像（黑色背景+白色路径）
                temp = np.zeros((image.height, image.width), dtype=np.uint8)
                if len(curve_path_pixels) > 0:
                    # 将坐标列表转换为数组并标记为白色
                    for x, y in curve_path_pixels:
                        if 0 <= x < image.width and 0 <= y < image.height:
                            temp[y, x] = 255

                    # 保存调试图像
                    cv2.imwrite('debug_unet_path.png', temp)
                    print(f"[DEBUG] U-Net路径图已保存: debug_unet_path.png")

                # 转换为Base64
                _, buffer = cv2.imencode('.png', temp)
                img_bytes = buffer.tobytes()
                processed_image_base64 = base64.b64encode(img_bytes).decode('utf-8')

                print(f"[U-Net] 路径提取完成，图像编码完成, Base64长度: {len(processed_image_base64)}")

                # [*] U-Net专用: 路径采样OCR（与HSV分支逻辑相同）
                if len(curve_path_pixels) > 0 and path_sampling_enabled:
                    print("\n" + "=" * 60)
                    print("[U-Net路径识别] 使用路径采样OCR（覆盖整条链路）")
                    print("=" * 60)

                    sampling_interval = path_sampling_interval
                    print(f"[配置] path_sampling_interval={sampling_interval}px")

                    sample_points = sample_points_along_path(curve_path_pixels, interval=sampling_interval)

                    if len(sample_points) >= 2:
                        sample_radius_ratio = sample_point_radius_ratio
                        print(f"[配置] sample_point_radius_ratio={sample_radius_ratio}")

                        min_edge = min(image_array.shape[0], image_array.shape[1])
                        sample_radius = int(min_edge * sample_radius_ratio)
                        sample_radius = max(100, min(sample_radius, 300))
                        print(f"[配置] 计算出采样点半径: {sample_radius}px")

                        # OCR识别
                        all_sample_places = ocr_multiple_sample_points(
                            image_array, sample_points, ocr_processor, radius=sample_radius
                        )
                        print(f"[U-Net路径采样] OCR返回: {len(all_sample_places)} 个地名")

                        distance_threshold = path_distance_threshold
                        filtered_sample_places = filter_places_by_distance_to_path(
                            all_sample_places, curve_path_pixels, threshold=distance_threshold
                        )
                        print(f"[U-Net路径采样] 距离过滤后: {len(filtered_sample_places)} 个地名")

                        if len(filtered_sample_places) >= 2:
                            print(f"\n[U-Net路径采样] 成功识别到 {len(filtered_sample_places)} 个链路地点")

                            # [v3.8.16] 查询坐标（传递强约束和软约束）
                            all_coords = []
                            for place in filtered_sample_places:
                                coord = query_location_with_fallback([place], mbtiles_conn, province=main_province, soft_province=soft_province, known_stations=known_station_coords)
                                if coord:
                                    if 'box' in place and place['box']:
                                        box = place['box']
                                        center_x = sum([pt[0] for pt in box]) / len(box)
                                        center_y = sum([pt[1] for pt in box]) / len(box)
                                        coord['bbox_center'] = [center_x, center_y]
                                    else:
                                        coord['bbox_center'] = None
                                    all_coords.append(coord)
                                    print(f"[U-Net坐标] {coord['name']}: ({coord['lng']:.6f}, {coord['lat']:.6f})")

                            if len(all_coords) >= 2:
                                # v3.6.2: 使用IQR智能过滤
                                map_lat, map_lng, _ = calculate_smart_center(all_coords)
                                if map_lat is None:
                                    map_lng = sum([c["lng"] for c in all_coords]) / len(all_coords)
                                    map_lat = sum([c["lat"] for c in all_coords]) / len(all_coords)
                                print(f"\n[U-Net中心点] 基于 {len(all_coords)} 个地点(IQR过滤): ({map_lng:.6f}, {map_lat:.6f})")

                                # [NEW] 路径像素→经纬度转换
                                path_result = convert_path_to_lnglat(curve_path_pixels, all_coords, sample_interval=10)
                                if path_result:
                                    print(f"[路径转换] 成功生成 {path_result['point_count']} 个链路坐标点")

                                print("[策略选择] U-Net路径采样OCR成功 [OK]")
                                print("=" * 60 + "\n")
                            else:
                                print("[U-Net路径采样] 坐标查询不足，回退到全图OCR方案")
                        else:
                            print("[U-Net路径采样] 有效地名不足，回退到全图OCR方案")
                    else:
                        print("[U-Net路径采样] 采样点不足，回退到全图OCR方案")
                elif len(curve_path_pixels) > 0:
                    # 非路径采样模式，使用端点OCR
                    print("\n" + "=" * 60)
                    print("[U-Net路径识别] 使用端点OCR（识别起点和终点）")
                    print("=" * 60)

                    # 1. 检测端点
                    detection_method = config.get('ocr.endpoint_detection_method', 'farthest')
                    print(f"[端点检测] 使用算法: {detection_method}")

                    if detection_method == 'skeleton':
                        endpoints = find_endpoints_by_skeleton(temp, curve_path_pixels)
                    else:
                        endpoints = find_endpoints_from_curve_path(curve_path_pixels)

                    # 2. 边缘过滤
                    print("\n[端点过滤] 检查端点是否靠近边缘...")
                    filtered_endpoints, filter_info = filter_edge_endpoints(
                        endpoints,
                        image_array.shape[1],  # width
                        image_array.shape[0],  # height
                        threshold=0.1  # 10%边缘阈值
                    )
                    print(f"[端点过滤] 过滤结果: {len(endpoints)}个端点 -> {len(filtered_endpoints)}个有效端点")

                    # 3. 端点OCR
                    if len(filtered_endpoints) == 2:
                        endpoint1, endpoint2 = filtered_endpoints

                        # 动态计算OCR半径
                        adaptive_radius = calculate_adaptive_radius(
                            image_array.shape[1],  # width
                            image_array.shape[0]   # height
                        )
                        print(f"[端点OCR] 图片尺寸: {image_array.shape[1]}x{image_array.shape[0]}, 使用动态半径: {adaptive_radius}px")

                        # 端点1 OCR
                        print(f"\n[端点1 OCR] 开始识别端点1周围地名...")
                        places_ep1 = ocr_endpoint_region_with_distance(
                            image_array, endpoint1, ocr_processor, radius=adaptive_radius
                        )

                        # 端点2 OCR
                        print(f"\n[端点2 OCR] 开始识别端点2周围地名...")
                        places_ep2 = ocr_endpoint_region_with_distance(
                            image_array, endpoint2, ocr_processor, radius=adaptive_radius
                        )

                        # [v3.8.16] 距离回退查询坐标（传递强约束和软约束）
                        print(f"\n[端点坐标查询] 开始查询端点坐标...")
                        coord_ep1 = query_location_with_fallback(places_ep1, mbtiles_conn, province=main_province, soft_province=soft_province, known_stations=known_station_coords)
                        coord_ep2 = query_location_with_fallback(places_ep2, mbtiles_conn, province=main_province, soft_province=soft_province, known_stations=known_station_coords)

                        # 5. 使用端点坐标计算中心点
                        if coord_ep1 and coord_ep2:
                            map_lng_endpoint = (coord_ep1['lng'] + coord_ep2['lng']) / 2
                            map_lat_endpoint = (coord_ep1['lat'] + coord_ep2['lat']) / 2

                            print(f"\n[端点中心点] 端点1: ({coord_ep1['lng']:.6f}, {coord_ep1['lat']:.6f}) - {coord_ep1['name']}")
                            print(f"[端点中心点] 端点2: ({coord_ep2['lng']:.6f}, {coord_ep2['lat']:.6f}) - {coord_ep2['name']}")
                            print(f"[端点中心点] 计算结果: ({map_lng_endpoint:.6f}, {map_lat_endpoint:.6f})")

                            # [v3.8.25] 合并U-Net端点OCR结果到all_locations（与HSV分支保持一致）
                            endpoint_coords = [coord_ep1, coord_ep2]
                            existing_names = {loc.get('name') for loc in all_locations}
                            for ep_coord in endpoint_coords:
                                if ep_coord.get('name') not in existing_names:
                                    all_locations.append(ep_coord)
                                    existing_names.add(ep_coord.get('name'))
                                    print(f"[U-Net合并] 添加端点地名: {ep_coord.get('name')} (bbox_center={ep_coord.get('bbox_center')})")

                            # 覆盖全图OCR计算的中心点
                            map_lng = map_lng_endpoint
                            map_lat = map_lat_endpoint

                            # [v3.8.25] 更新filtered_locations
                            filtered_locations = all_locations

                            print(f"[策略选择] 使用U-Net端点检测方案 [OK]")
                            print("=" * 60 + "\n")
                        else:
                            print(f"\n[端点中心点] 端点坐标查询失败，回退到全图OCR方案")
                            print(f"[策略选择] 使用全图OCR方案（备用）")
                            print("=" * 60 + "\n")
                    elif len(filtered_endpoints) == 1:
                        print(f"[端点过滤] 只有1个有效端点（原始{len(endpoints)}个，过滤后1个）")
                        print(f"[策略选择] 使用全图OCR方案（端点不足）")
                        print("=" * 60 + "\n")
                    else:
                        print(f"[端点过滤] 没有有效端点（原始{len(endpoints)}个，全部被过滤）")
                        print(f"[策略选择] 使用全图OCR方案（端点被过滤）")
                        print("=" * 60 + "\n")
                else:
                    print("[U-Net] 未提取到有效路径像素")
                    unet_failed = True

            # [*] 修改: 支持U-Net失败后降级到HSV
            if not use_unet or unet_failed:
                if unet_failed:
                    print("\n" + "=" * 60)
                    print("[降级] U-Net提取失败，自动降级到HSV颜色分离")
                    print("=" * 60)
                if use_confirmed_curve_path:
                    print("[人工选路] 正式处理复用预览确认路径，不重新执行HSV分割", flush=True)
                    flipped_img = _build_confirmed_path_mask(
                        image.size,
                        confirmed_curve_path,
                    )
                    xs, ys = np.where(flipped_img == 255)
                    print(f"[人工选路] 确认路径栅格化后包含 {len(xs)} 个白色像素")
                else:
                    # ========== HSV颜色分离路径提取（原有代码）==========
                    print("[HSV] 开始HSV颜色分离...", flush=True)

                    # 1. 转换颜色空间 (RGB -> HSV)
                    image_cv2 = cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR)
                    image_rgb = cv2.cvtColor(image_cv2, cv2.COLOR_BGR2RGB)
                    image_hsv = cv2.cvtColor(image_rgb, cv2.COLOR_RGB2HSV)

                    print(f"[HSV] 图像转换完成, HSV尺寸: {image_hsv.shape}")

                    # 打印HSV通道统计信息用于调试
                    h_mean = np.mean(image_hsv[:, :, 0])
                    s_mean = np.mean(image_hsv[:, :, 1])
                    v_mean = np.mean(image_hsv[:, :, 2])
                    print(f"[HSV统计] H均值={h_mean:.1f}, S均值={s_mean:.1f}, V均值={v_mean:.1f}")

                    # 2. HSV颜色分离 - 提取红色区域
                    # 参考代码参数对于浅红色/粉红色路径效果不佳
                    # 修改为更宽松的参数以适应实际地图路径

                    # 策略1: 参考代码参数 (优先尝试)
                    print("[HSV] 尝试参考代码参数: H=[0,10]∪[160,179], S=[150,255], V=[150,255]")
                    flipped_img = color_separation_hsv(
                        image_hsv,
                        [[0, 10], [160, 179]],
                        [[150, 255]],
                        [[150, 255]],
                        DI=1,
                        skeleton=True
                    )
                    xs, ys = np.where(flipped_img == 255)
                    print(f"[HSV] 参考代码参数检测到 {len(xs)} 个白色像素")

                    # 策略2: 扩展H范围 (浅红色/粉红色)
                    if len(xs) < 100:
                        print("[HSV] 像素太少,尝试扩展H范围: H=[0,20]∪[160,179], S=[150,255], V=[150,255]")
                        flipped_img = color_separation_hsv(
                            image_hsv,
                            [[0, 20], [160, 179]],  # 扩展到橙红色
                            [[150, 255]],
                            [[150, 255]],
                            DI=1,
                            skeleton=True
                        )
                        xs, ys = np.where(flipped_img == 255)
                        print(f"[HSV] 扩展H范围检测到 {len(xs)} 个白色像素")

                    # 策略3: 降低S要求 (低饱和度红色/橙红色)
                    if len(xs) < 100:
                        print("[HSV] 像素太少,尝试降低S要求: H=[0,30]∪[155,179], S=[20,255], V=[100,255]")
                        flipped_img = color_separation_hsv(
                            image_hsv,
                            [[0, 30], [155, 179]],  # 进一步扩展H范围
                            [[20, 255]],  # 大幅降低饱和度要求(适应S=30的路径)
                            [[100, 255]],  # 降低亮度要求
                            DI=2,
                            skeleton=True
                        )
                        xs, ys = np.where(flipped_img == 255)
                        print(f"[HSV] 降低S要求检测到 {len(xs)} 个白色像素")

                    # [v3.8.22] 策略4: 超低饱和度 (适应S均值<15的压缩图片)
                    # 修改：S从20降到5，H范围收紧到纯红色减少误识别
                    if len(xs) < 100:
                        print("[HSV] 像素太少,尝试超低S要求: H=[0,15]∪[165,179], S=[5,255], V=[100,255]")
                        flipped_img = color_separation_hsv(
                            image_hsv,
                            [[0, 15], [165, 179]],  # 收紧H范围到纯红色
                            [[5, 255]],  # 超低饱和度 (适应S均值=11)
                            [[100, 255]],  # 保持V要求
                            DI=2,
                            skeleton=True
                        )
                        xs, ys = np.where(flipped_img == 255)
                        print(f"[HSV] 超低S要求检测到 {len(xs)} 个白色像素")

                        # [v3.8.22] 形态学过滤：去除小噪点区域
                        if len(xs) > 100:
                            print("[HSV] 应用形态学过滤去除噪点...")
                            num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(flipped_img, connectivity=8)
                            min_area = 50
                            filtered_mask = np.zeros_like(flipped_img)
                            for i in range(1, num_labels):
                                area = stats[i, cv2.CC_STAT_AREA]
                                if area >= min_area:
                                    filtered_mask[labels == i] = 255
                            flipped_img = filtered_mask
                            xs, ys = np.where(flipped_img == 255)
                            print(f"[HSV] 形态学过滤后剩余 {len(xs)} 个像素")

                print(f"[HSV] 最终检测结果: {len(xs)} 个白色像素")

                # [*] 保存调试图像
                if len(xs) > 10:
                    cv2.imwrite('debug_hsv_binary.png', flipped_img)
                    print(f"[DEBUG] 二值化图已保存: debug_hsv_binary.png")
                    print(f"[DEBUG] 用户图片尺寸: {image.size}")
                    print(f"[DEBUG] 像素坐标范围: x=[{xs.min()}, {xs.max()}], y=[{ys.min()}, {ys.max()}]")

                # 4. 如果检测到足够的像素,提取路径
                if len(xs) > 10 or use_confirmed_curve_path:  # 已确认路径至少包含两个有效点
                    print("[HSV] 开始查找路径...")

                    # [v3.8.35] 统一路径排序入口：优先BFS主路径，失败时回退legacy
                    manual_path_mask_source = flipped_img
                    if use_confirmed_curve_path:
                        curve_path_list = confirmed_curve_path
                        order_used = 'preview_confirmed'
                        start_clicked = normalized_path_selection['start_pixel']
                        end_clicked = normalized_path_selection['end_pixel']
                        start_snapped = curve_path_list[0]
                        end_snapped = curve_path_list[-1]
                        start_distance = float(np.hypot(
                            start_clicked[0] - start_snapped[0],
                            start_clicked[1] - start_snapped[1],
                        ))
                        end_distance = float(np.hypot(
                            end_clicked[0] - end_snapped[0],
                            end_clicked[1] - end_snapped[1],
                        ))
                        max_snap_distance = normalized_path_selection.get(
                            'max_snap_distance_pixels',
                            120,
                        )
                        if start_distance > max_snap_distance:
                            raise PathSelectionError(
                                'START_TOO_FAR_FROM_CONFIRMED_PATH',
                                f'起点距离预览确认路径过远（{start_distance:.1f}px）',
                                {
                                    'distance_pixels': start_distance,
                                    'max_distance_pixels': max_snap_distance,
                                    'start_clicked_pixel': list(start_clicked),
                                    'start_snapped_pixel': list(start_snapped),
                                },
                            )
                        if end_distance > max_snap_distance:
                            raise PathSelectionError(
                                'END_TOO_FAR_FROM_CONFIRMED_PATH',
                                f'终点距离预览确认路径过远（{end_distance:.1f}px）',
                                {
                                    'distance_pixels': end_distance,
                                    'max_distance_pixels': max_snap_distance,
                                    'end_clicked_pixel': list(end_clicked),
                                    'end_snapped_pixel': list(end_snapped),
                                },
                            )
                        selection_meta = {
                            'start_clicked_pixel': list(start_clicked),
                            'start_snapped_pixel': list(start_snapped),
                            'end_clicked_pixel': list(end_clicked),
                            'end_snapped_pixel': list(end_snapped),
                            'snap_distance_pixels': {
                                'start': start_distance,
                                'end': end_distance,
                            },
                            'has_branch': False,
                            'branch_points': [],
                            'path_source': 'preview_confirmed',
                            'preview_extraction_method': normalized_path_selection.get(
                                'preview_extraction_method',
                                '',
                            ),
                        }
                    else:
                        points = np.array([[y, x] for x, y in zip(xs, ys)])  # [[x, y], ...]
                        curve_path_list, order_used, selection_meta = order_curve_path(
                            binary_mask=flipped_img,
                            points_array=points,
                            distance_limit=30,
                            order_method=path_order_method,
                            min_points=path_order_min_points,
                            path_selection=normalized_path_selection,
                            return_metadata=True,
                        )
                    if selection_meta is not None:
                        path_selection_result = selection_meta
                    curve_path = np.array(curve_path_list, dtype=np.int32)

                    print(f"[HSV] 路径提取完成, 共 {len(curve_path)} 个点 (method={order_used})")

                    # 5. 创建只包含路径的图像 (黑色背景+白色路径)
                    # [v3.8.26] curve_path格式是[[x, y], ...]，numpy索引需要[row, col]=[y, x]
                    temp = np.zeros_like(flipped_img)
                    if len(curve_path) > 0:
                        temp[curve_path[:, 1], curve_path[:, 0]] = 255  # [y, x] = [row, col]
                    else:
                        print("[HSV] [WARN] 排序后无有效路径点，返回空路径图")

                    # 保存曲线路径图
                    cv2.imwrite('debug_curve_path.png', temp)
                    print(f"[DEBUG] 曲线路径图已保存: debug_curve_path.png")

                    # [FIX] HSV路径图转Base64返回给前端（与U-Net保持一致）
                    _, buffer = cv2.imencode('.png', temp)
                    img_bytes = buffer.tobytes()
                    processed_image_base64 = base64.b64encode(img_bytes).decode('utf-8')
                    print(f"[HSV] 路径图编码完成, Base64长度: {len(processed_image_base64)}")

                    # 保存路径像素坐标
                    curve_path_pixels = curve_path.tolist()

                    # [*] 路径采样OCR 或 端点OCR（移入if len(xs)>10内部）
                    print("\n" + "=" * 60)

                    # 使用前面已确定的path_sampling_enabled配置
                    if path_sampling_enabled:
                        print("[路径识别] 使用路径采样OCR（覆盖整条链路）")
                        print("=" * 60)

                        # 使用前面已确定的path_sampling_interval配置
                        sampling_interval = path_sampling_interval
                        print(f"[配置] path_sampling_interval={sampling_interval}px")

                        sample_points = sample_points_along_path(curve_path_pixels, interval=sampling_interval)

                        if len(sample_points) >= 2:
                            # 使用前面已确定的sample_point_radius_ratio配置
                            sample_radius_ratio = sample_point_radius_ratio
                            print(f"[配置] sample_point_radius_ratio={sample_radius_ratio}")

                            min_edge = min(image_array.shape[0], image_array.shape[1])
                            sample_radius = int(min_edge * sample_radius_ratio)
                            sample_radius = max(100, min(sample_radius, 300))  # 限制在100-300px
                            print(f"[配置] 计算出采样点半径: {sample_radius}px")

                            # 在所有采样点周围OCR
                            all_sample_places = ocr_multiple_sample_points(
                                image_array, sample_points, ocr_processor, radius=sample_radius
                            )
                            print(f"[路径采样DEBUG] ocr_multiple_sample_points返回: {len(all_sample_places)} 个地名")

                            # 使用前面已确定的path_distance_threshold配置
                            distance_threshold = path_distance_threshold
                            print(f"[配置] path_distance_threshold={distance_threshold}px")

                            filtered_sample_places = filter_places_by_distance_to_path(
                                all_sample_places, curve_path_pixels, threshold=distance_threshold
                            )
                            print(f"[路径采样DEBUG] 距离过滤后剩余: {len(filtered_sample_places)} 个地名")

                            if len(filtered_sample_places) >= 2:
                                # 路径采样OCR成功
                                print(f"\n[路径采样] 成功识别到 {len(filtered_sample_places)} 个链路地点")

                                # [v3.8.16] 查询所有地名的坐标（传递强约束和软约束）
                                all_coords = []
                                for place in filtered_sample_places:
                                    coord = query_location_with_fallback([place], mbtiles_conn, province=main_province, soft_province=soft_province, known_stations=known_station_coords)
                                    if coord:
                                        # 计算并添加bbox_center
                                        if 'box' in place and place['box']:
                                            box = place['box']
                                            # 计算边界框的中心点
                                            center_x = sum([pt[0] for pt in box]) / len(box)
                                            center_y = sum([pt[1] for pt in box]) / len(box)
                                            coord['bbox_center'] = [center_x, center_y]
                                        else:
                                            coord['bbox_center'] = None

                                        all_coords.append(coord)
                                        print(f"[路径坐标] {coord['name']}: ({coord['lng']:.6f}, {coord['lat']:.6f})")

                                if len(all_coords) >= 2:
                                    # [v3.8.21] 合并路径采样OCR结果到全图OCR结果，而不是覆盖
                                    existing_names = {loc.get('name') for loc in all_locations}
                                    added_count = 0
                                    for path_coord in all_coords:
                                        if path_coord.get('name') not in existing_names:
                                            all_locations.append(path_coord)
                                            existing_names.add(path_coord.get('name'))
                                            added_count += 1

                                    print(f"[合并] 添加{added_count}个路径地名，总计{len(all_locations)}个")

                                    # 用合并后的结果重新计算中心点
                                    merged_coords = [(loc['lng'], loc['lat']) for loc in all_locations]
                                    map_lat, map_lng, _ = calculate_smart_center(merged_coords)
                                    if map_lat is None:
                                        map_lng = sum([c[0] for c in merged_coords]) / len(merged_coords)
                                        map_lat = sum([c[1] for c in merged_coords]) / len(merged_coords)

                                    print(f"[合并] 重新计算中心点: ({map_lng:.6f}, {map_lat:.6f}) 基于{len(all_locations)}个地名")

                                    # [NEW] 路径像素→经纬度转换（使用合并后的锚点）
                                    path_result = convert_path_to_lnglat(curve_path_pixels, all_locations, sample_interval=10)
                                    if path_result:
                                        print(f"[路径转换] 成功生成 {path_result['point_count']} 个链路坐标点")

                                    # 更新filtered_locations为合并后的结果
                                    filtered_locations = all_locations
                                    clean_coords = [[c['lng'], c['lat']] for c in all_locations]

                                    # 更新地名列表（合并）
                                    sampling_location_names = [place['text'] for place in filtered_sample_places]
                                    for name in sampling_location_names:
                                        if name not in location_names:
                                            location_names.append(name)

                                    print(f"[策略选择] 使用全图OCR+路径OCR合并方案 [OK]")
                                    print(f"[合并] location_names={len(location_names)}, filtered_locations={len(filtered_locations)}")

                                    print("=" * 60 + "\n")
                                else:
                                    print(f"\n[路径采样] 坐标查询失败（{len(all_coords)}/{ len(filtered_sample_places)}），回退到端点OCR")
                                    path_sampling_enabled = False  # 回退
                            else:
                                print(f"\n[路径采样] 距离过滤后地名不足（{len(filtered_sample_places)}），回退到端点OCR")
                                path_sampling_enabled = False  # 回退
                        else:
                            print(f"\n[路径采样] 采样点不足（{len(sample_points)}），回退到端点OCR")
                            path_sampling_enabled = False  # 回退

                    # 如果路径采样未启用或失败，使用端点OCR
                    if not path_sampling_enabled:
                        print("[路径识别] 使用端点OCR（识别起点和终点）")
                        print("=" * 60)

                        # 根据配置选择端点检测算法
                        detection_method = config.get('ocr.endpoint_detection_method', 'farthest')
                        print(f"[端点检测] 使用算法: {detection_method}")

                        if detection_method == 'skeleton':
                            # 使用骨架化+形态学端点检测
                            endpoints = find_endpoints_by_skeleton(temp, curve_path_pixels)
                        else:
                            # 使用最远两点法（默认）
                            endpoints = find_endpoints_from_curve_path(curve_path_pixels)

                        # [*] 应用边缘过滤
                        print("\n[端点过滤] 检查端点是否靠近边缘...")
                        filtered_endpoints, filter_info = filter_edge_endpoints(
                            endpoints,
                            image_array.shape[1],  # width
                            image_array.shape[0],  # height
                            threshold=0.1  # 10%边缘阈值
                        )
                        print(f"[端点过滤] 过滤结果: {len(endpoints)}个端点 -> {len(filtered_endpoints)}个有效端点")

                        if len(filtered_endpoints) == 2:
                            endpoint1, endpoint2 = filtered_endpoints

                            # 动态计算OCR半径
                            adaptive_radius = calculate_adaptive_radius(
                                image_array.shape[1],  # width
                                image_array.shape[0]   # height
                            )
                            print(f"[端点OCR] 图片尺寸: {image_array.shape[1]}x{image_array.shape[0]}, 使用动态半径: {adaptive_radius}px")

                            # 端点1 OCR
                            print(f"\n[端点1 OCR] 开始识别端点1周围地名...")
                            places_ep1 = ocr_endpoint_region_with_distance(
                                image_array, endpoint1, ocr_processor, radius=adaptive_radius
                            )

                            # 端点2 OCR
                            print(f"\n[端点2 OCR] 开始识别端点2周围地名...")
                            places_ep2 = ocr_endpoint_region_with_distance(
                                image_array, endpoint2, ocr_processor, radius=adaptive_radius
                            )

                            # [v3.8.16] 距离回退查询坐标（传递强约束和软约束）
                            print(f"\n[端点坐标查询] 开始查询端点坐标...")
                            coord_ep1 = query_location_with_fallback(places_ep1, mbtiles_conn, province=main_province, soft_province=soft_province, known_stations=known_station_coords)
                            coord_ep2 = query_location_with_fallback(places_ep2, mbtiles_conn, province=main_province, soft_province=soft_province, known_stations=known_station_coords)

                            # 使用端点坐标计算中心点
                            if coord_ep1 and coord_ep2:
                                # 端点方案成功
                                map_lng_endpoint = (coord_ep1['lng'] + coord_ep2['lng']) / 2
                                map_lat_endpoint = (coord_ep1['lat'] + coord_ep2['lat']) / 2

                                print(f"\n[端点中心点] 端点1: ({coord_ep1['lng']:.6f}, {coord_ep1['lat']:.6f}) - {coord_ep1['name']}")
                                print(f"[端点中心点] 端点2: ({coord_ep2['lng']:.6f}, {coord_ep2['lat']:.6f}) - {coord_ep2['name']}")

                                # [v3.8.21] 合并端点OCR结果到全图OCR结果，而不是覆盖
                                endpoint_coords = [coord_ep1, coord_ep2]

                                # 合并到all_locations（去重）
                                existing_names = {loc.get('name') for loc in all_locations}
                                for ep_coord in endpoint_coords:
                                    if ep_coord.get('name') not in existing_names:
                                        all_locations.append(ep_coord)
                                        existing_names.add(ep_coord.get('name'))
                                        print(f"[合并] 添加端点地名: {ep_coord.get('name')}")

                                # 用合并后的结果重新计算中心点
                                if len(all_locations) >= 2:
                                    merged_coords = [(loc['lng'], loc['lat']) for loc in all_locations]
                                    map_lat, map_lng, _ = calculate_smart_center(merged_coords)
                                    print(f"[合并] 重新计算中心点: ({map_lng:.6f}, {map_lat:.6f}) 基于{len(all_locations)}个地名")

                                    # 更新filtered_locations为合并后的结果
                                    filtered_locations = all_locations

                                print(f"[策略选择] 使用全图OCR+端点OCR合并方案 [OK]")
                                print("=" * 60 + "\n")
                            else:
                                print(f"\n[端点中心点] 端点坐标查询失败，回退到全图OCR方案")
                                print(f"[策略选择] 使用全图OCR方案（备用）")
                                print("=" * 60 + "\n")
                        elif len(filtered_endpoints) == 1:
                            print(f"[端点过滤] 只有1个有效端点（原始{len(endpoints)}个，过滤后1个）")
                            print(f"[策略选择] 使用全图OCR方案（端点不足）")
                            print("=" * 60 + "\n")
                        else:
                            print(f"[端点过滤] 没有有效端点（原始{len(endpoints)}个，全部被过滤）")
                            print(f"[策略选择] 使用全图OCR方案（端点被过滤）")
                            print("=" * 60 + "\n")

                else:
                    # [*] 像素不足分支：len(xs) <= 10
                    print("[HSV] 像素点太少,创建空白图像")
                    print("[策略选择] 路径检测失败，使用全图OCR方案（备用）")
                    # 未检测到足够的红色区域,返回空白图像
                    temp = np.zeros((image.height, image.width), dtype=np.uint8)

                    # 转换为Base64
                    _, buffer = cv2.imencode('.png', temp)
                    img_bytes = buffer.tobytes()
                    processed_image_base64 = base64.b64encode(img_bytes).decode('utf-8')

                    print(f"[HSV] 图像编码完成, Base64长度: {len(processed_image_base64)}")

        except PathSelectionError:
            raise
        except Exception as hsv_error:
            print(f"[ERROR] HSV处理失败: {hsv_error}")
            import traceback
            traceback.print_exc()
            # 失败时返回空白图像
            temp = np.zeros((260, 260), dtype=np.uint8)
            _, buffer = cv2.imencode('.png', temp)
            processed_image_base64 = base64.b64encode(buffer.tobytes()).decode('utf-8')

        # [*] 新增: 瓦片匹配 (参考 main_v2.py Line 96-99)
        cat_tiles_results = []
        best_tile_image_base64 = None  # 存储最佳匹配的地图图像
        best_match_info = None         # 存储最佳匹配信息
        best_composite_score = -1      # v3.6.3: 综合评分最高的匹配

        try:
            print("[瓦片匹配] 开始获取地图瓦片...", flush=True)

            # 1. 将经纬度转换为瓦片坐标 (使用zoom 13作为基准)
            from utils.tile_cat_mbtiles import latLngToTileXY, get_tiles_from_mbtiles, cornersToLatLng
            from utils.matching import matching  # RANSAC版本 - 使用SIFT+FLANN+RANSAC提高匹配鲁棒性
            print(f"[瓦片匹配] 模块导入成功, map_lat={map_lat}, map_lng={map_lng}", flush=True)

            import sys
            print(f"[瓦片匹配] 调用latLngToTileXY({map_lat}, {map_lng}, 13)...", flush=True)
            sys.stdout.flush()
            center_tile = latLngToTileXY(map_lat, map_lng, 13)
            print(f"[瓦片匹配] 中心瓦片坐标 (z=13): x={center_tile['x']}, y={center_tile['y']}", flush=True)
            sys.stdout.flush()

            # [*] v3.6.3: 提取IQR过滤后的地理跨度，用于综合评分
            # clean_coords在前面IQR过滤时已经计算好了
            print("[瓦片匹配] 准备提取地理跨度...", flush=True)
            sys.stdout.flush()
            try:
                if clean_coords and len(clean_coords) > 0:
                    print(f"[瓦片匹配] clean_coords有{len(clean_coords)}个坐标点", flush=True)
                    coord_lngs = [p[0] for p in clean_coords]
                    coord_lats = [p[1] for p in clean_coords]
                    geo_lng_span = max(coord_lngs) - min(coord_lngs)
                    geo_lat_span = max(coord_lats) - min(coord_lats)
                    print(f"[瓦片匹配] 地理跨度: 经度={geo_lng_span:.3f}°, 纬度={geo_lat_span:.3f}°", flush=True)
                else:
                    raise NameError("clean_coords为空")
            except NameError as e:
                # 默认值：大概是一个县级区域
                geo_lng_span = 0.5
                geo_lat_span = 0.5
                print(f"[瓦片匹配] 使用默认地理跨度: {geo_lng_span}° (原因: {e})", flush=True)
            except Exception as e:
                geo_lng_span = 0.5
                geo_lat_span = 0.5
                print(f"[瓦片匹配] 地理跨度计算异常: {e}, 使用默认值", flush=True)

            print(f"[瓦片匹配] 准备遍历zoom级别10-14...", flush=True)
            sys.stdout.flush()

            # 2. 获取多个缩放级别的瓦片并进行模板匹配 (10-14)
            print(f"[瓦片匹配] mbtiles_conn={mbtiles_conn is not None}, temp.shape={temp.shape if 'temp' in dir() else 'undefined'}", flush=True)
            sys.stdout.flush()
            # [*] MBTiles只有z=10-13的瓦片，不要尝试z=14！
            for z in range(10, 14):
                print(f"[瓦片匹配] 开始处理 z={z}...", flush=True)
                sys.stdout.flush()
                try:
                    # 重新计算当前zoom级别的中心瓦片
                    center_tile_z = latLngToTileXY(map_lat, map_lng, z)

                    # 获取6x6瓦片矩阵
                    tile_img, x_start, y_start = get_tiles_from_mbtiles(
                        center_tile_z,
                        z,
                        (6, 6),  # 6x6瓦片矩阵
                        mbtiles_conn
                    )

                    print(f"[瓦片匹配] Zoom {z}: 瓦片拼接完成 {tile_img.size}, 起始瓦片=({x_start}, {y_start})")

                    # 3. 模板匹配: 在拼接的地图瓦片中查找HSV分离后的路径图
                    # temp是HSV处理后的二值图, tile_img是拼接的地图瓦片
                    print(f"[瓦片匹配] 模板尺寸: {temp.shape}, 地图尺寸: {np.array(tile_img).shape}")
                    match_result = matching(temp, np.array(tile_img))

                    if match_result and match_result['confidence'] > 0.5:
                        # 将像素坐标转换为经纬度坐标
                        corners_latlng = cornersToLatLng(
                            match_result['corners'],
                            x_start,
                            y_start,
                            z
                        )

                        match_info = {
                            'zoom': z,
                            'corners': match_result['corners'],      # 像素坐标
                            'corners_latlng': corners_latlng,        # 经纬度坐标
                            'confidence': match_result['confidence'],
                            'start_tile': {'x': x_start, 'y': y_start}
                        }
                        cat_tiles_results.append(match_info)
                        print(f"[瓦片匹配] Zoom {z}: 匹配成功, 置信度={match_result['confidence']:.3f}")
                        print(f"[瓦片匹配] 角点经纬度: {corners_latlng}")

                        # [*] v3.6.3: 使用综合评分选择最佳缩放级别
                        # 综合评分 = 置信度(40%) + 覆盖率(60%)
                        composite_score, coverage_score = calculate_tile_composite_score(
                            match_result['confidence'], z, geo_lng_span, geo_lat_span
                        )
                        print(f"[瓦片评分] z{z}: 置信度={match_result['confidence']:.3f}, "
                              f"覆盖率={coverage_score:.3f}, 综合={composite_score:.3f}")

                        if composite_score > best_composite_score:
                            best_composite_score = composite_score
                            best_match_info = match_info
                            # 将tile_img (PIL Image)转换为base64
                            buffered = io.BytesIO()
                            tile_img.save(buffered, format="PNG")
                            best_tile_image_base64 = base64.b64encode(buffered.getvalue()).decode('utf-8')
                            print(f"[瓦片匹配] 更新最佳匹配: Zoom {z}, 综合评分={composite_score:.3f}")
                    else:
                        confidence = match_result['confidence'] if match_result else 0
                        print(f"[瓦片匹配] Zoom {z}: 匹配失败 (置信度={confidence:.3f} < 0.5)")

                except Exception as zoom_error:
                    print(f"[瓦片匹配] Zoom {z}: 处理失败: {zoom_error}")
                    continue

            print(f"[瓦片匹配] 完成, 共{len(cat_tiles_results)}个成功匹配")

        except Exception as tile_error:
            print(f"[ERROR] 瓦片匹配失败: {tile_error}")
            import traceback
            traceback.print_exc()
            cat_tiles_results = []
            print(f"[瓦片匹配] 异常处理完成，best_match_info={best_match_info}")

        # 打印瓦片匹配的最终状态
        print(f"[瓦片匹配状态] cat_tiles_results={len(cat_tiles_results)}个, best_match_info={'存在' if best_match_info else '空'}", flush=True)
        sys.stdout.flush()

        print("="*60, flush=True)
        print("[!!!DEBUG!!!] 瓦片匹配状态打印完成，准备进入v3.6.5回退参考图逻辑", flush=True)
        print("="*60, flush=True)
        sys.stdout.flush()

        # ========== v3.6.5: 匹配失败时生成回退参考图（动态范围版） ==========
        # 无论瓦片匹配是否成功，只要有有效坐标，就生成一个参考地图图片
        print("[v3.6.5] FALLBACK TILE GENERATION START", flush=True)
        print(f"[v3.6.5] best_tile_image_base64 is None: {best_tile_image_base64 is None}", flush=True)
        print(f"[v3.6.5] map_lng: {map_lng}, map_lat: {map_lat}", flush=True)
        sys.stdout.flush()
        if best_tile_image_base64 is None and map_lng and map_lat:
            print("[v3.6.5] IF CONDITION MET - entering try block...", flush=True)
            try:
                print("[v3.6.5] TRY BLOCK START - importing modules...", flush=True)
                from utils.tile_cat_mbtiles import latLngToTileXY as fallback_latLngToTileXY
                from utils.tile_cat_mbtiles import get_tiles_from_mbtiles as fallback_get_tiles
                print("[v3.6.5] IMPORTS DONE", flush=True)

                # [*] v3.6.5: 根据clean_coords的实际地理范围动态计算瓦片覆盖
                fallback_z = 11
                print(f"[v3.6.5] fallback_z={fallback_z}", flush=True)
                print(f"[v3.6.5] clean_coords exists: {clean_coords is not None}, len: {len(clean_coords) if clean_coords else 0}", flush=True)
                sys.stdout.flush()

                # 计算实际地理边界
                print(f"[v3.6.5] Checking clean_coords condition: {len(clean_coords)} >= 2", flush=True)
                if clean_coords and len(clean_coords) >= 2:
                    print("[v3.6.5] INSIDE IF - calculating bounds...", flush=True)
                    coord_lngs = [p[0] for p in clean_coords]
                    coord_lats = [p[1] for p in clean_coords]
                    print(f"[v3.6.5] coord_lngs count: {len(coord_lngs)}, coord_lats count: {len(coord_lats)}", flush=True)
                    min_lng, max_lng = min(coord_lngs), max(coord_lngs)
                    min_lat, max_lat = min(coord_lats), max(coord_lats)
                    print(f"[v3.6.5] Bounds: lng=[{min_lng:.4f}, {max_lng:.4f}], lat=[{min_lat:.4f}, {max_lat:.4f}]", flush=True)

                    # 添加10%边距确保完全覆盖
                    lng_margin = (max_lng - min_lng) * 0.1 + 0.02
                    lat_margin = (max_lat - min_lat) * 0.1 + 0.02
                    min_lng -= lng_margin
                    max_lng += lng_margin
                    min_lat -= lat_margin
                    max_lat += lat_margin

                    # [*] v3.8.1修复：直接使用IQR过滤后的中心坐标
                    # 修复问题：min/max计算会把异常值算进去，导致参考图偏移
                    actual_center_lng = map_lng
                    actual_center_lat = map_lat

                    print(f"[回退参考图] 路径实际范围: 经度[{min_lng:.4f}, {max_lng:.4f}], 纬度[{min_lat:.4f}, {max_lat:.4f}]", flush=True)
                    print(f"[回退参考图] 路径实际中心: ({actual_center_lng:.6f}, {actual_center_lat:.6f})", flush=True)
                    print(f"[回退参考图] IQR计算中心: ({map_lng:.6f}, {map_lat:.6f})", flush=True)

                    # 计算四个角的瓦片坐标
                    tile_sw = fallback_latLngToTileXY(min_lat, min_lng, fallback_z)
                    tile_ne = fallback_latLngToTileXY(max_lat, max_lng, fallback_z)

                    # 计算需要的瓦片范围
                    tiles_x = abs(tile_ne['x'] - tile_sw['x']) + 1
                    tiles_y = abs(tile_sw['y'] - tile_ne['y']) + 1

                    # 限制瓦片数量：最小4(保证基本覆盖)，最大8(更紧凑)
                    min_tiles = 4
                    max_tiles = 8
                    tiles_x = min(max(tiles_x, min_tiles), max_tiles)
                    tiles_y = min(max(tiles_y, min_tiles), max_tiles)

                    print(f"[回退参考图] 计算瓦片范围: {tiles_x}x{tiles_y}", flush=True)
                    fallback_center_tile = fallback_latLngToTileXY(actual_center_lat, actual_center_lng, fallback_z)
                else:
                    tiles_x, tiles_y = 6, 6
                    fallback_center_tile = fallback_latLngToTileXY(map_lat, map_lng, fallback_z)
                    actual_center_lng, actual_center_lat = map_lng, map_lat
                    print(f"[回退参考图] 无路径坐标，使用默认6x6范围", flush=True)

                print(f"[回退参考图] 开始生成z={fallback_z}参考图，范围{tiles_x}x{tiles_y}...", flush=True)
                print(f"[回退参考图] 中心瓦片: x={fallback_center_tile['x']}, y={fallback_center_tile['y']}", flush=True)

                fallback_tile_img, fb_x_start, fb_y_start = fallback_get_tiles(
                    fallback_center_tile, fallback_z, (tiles_x, tiles_y), mbtiles_conn
                )
                print(f"[回退参考图] 瓦片获取结果: {fallback_tile_img is not None}", flush=True)

                if fallback_tile_img:
                    buffered = io.BytesIO()
                    fallback_tile_img.save(buffered, format="PNG")
                    best_tile_image_base64 = base64.b64encode(buffered.getvalue()).decode('utf-8')
                    print(f"[回退参考图] 成功! z={fallback_z}, 中心:({actual_center_lng:.6f},{actual_center_lat:.6f}), 范围:{tiles_x}x{tiles_y}", flush=True)
                else:
                    print(f"[回退参考图] 失败: 瓦片获取返回None", flush=True)
            except Exception as e:
                print(f"[回退参考图] 生成失败: {e}", flush=True)
                import traceback
                traceback.print_exc()
        elif best_tile_image_base64:
            print(f"[回退参考图] 跳过: 已有瓦片匹配图片", flush=True)
        else:
            print(f"[回退参考图] 跳过: 坐标无效 (map_lng={map_lng}, map_lat={map_lat})", flush=True)
        # ========== v3.6.5 END ==========

        # [*] 坐标系统转换: 用户图坐标 -> 地图瓦片坐标 -> 经纬度
        curve_path_latlng = []
        linestring_geojson = None

        # [DEBUG] 打印转换前的状态 - 添加flush确保日志输出
        print(f"\n{'='*60}", flush=True)
        print(f"[坐标转换DEBUG] 进入坐标转换阶段", flush=True)
        print(f"[坐标转换DEBUG] best_match_info={'有' if best_match_info else '无'}", flush=True)
        print(f"[坐标转换DEBUG] curve_path_pixels={len(curve_path_pixels)}个", flush=True)
        print(f"[坐标转换DEBUG] filtered_locations={len(filtered_locations) if filtered_locations else 0}个", flush=True)

        if best_match_info and len(curve_path_pixels) > 0:
            print(f"[坐标转换] 开始转换 {len(curve_path_pixels)} 个路径点", flush=True)

            try:
                # 1. 提取匹配信息
                corners = best_match_info['corners'][0]  # [[x1,y1], [x2,y2], [x3,y3], [x4,y4]]
                start_tile = best_match_info['start_tile']
                zoom = best_match_info['zoom']

                # 2. 计算用户图在地图中的位置和缩放比例
                top_left_x = corners[0][0]       # 用户图左上角在地图中的x
                top_left_y = corners[0][1]       # 用户图左上角在地图中的y
                bottom_right_x = corners[2][0]   # 用户图右下角在地图中的x
                bottom_right_y = corners[2][1]   # 用户图右下角在地图中的y

                # 计算缩放比例
                matched_width = bottom_right_x - top_left_x
                matched_height = bottom_right_y - top_left_y
                scale_x = matched_width / image.width
                scale_y = matched_height / image.height

                print(f"[坐标转换] 用户图在地图中的位置: ({top_left_x:.1f}, {top_left_y:.1f})")
                print(f"[坐标转换] 缩放比例: x={scale_x:.3f}, y={scale_y:.3f}")

                # 3. 转换每个路径点
                from utils.tile_cat_mbtiles import pixelToLatLng

                for (user_x, user_y) in curve_path_pixels:
                    # 用户图坐标 -> 地图瓦片坐标
                    map_x = top_left_x + user_x * scale_x
                    map_y = top_left_y + user_y * scale_y

                    # 地图瓦片坐标 -> 经纬度
                    latlng = pixelToLatLng(
                        map_x, map_y,
                        start_tile['x'], start_tile['y'],
                        zoom
                    )

                    curve_path_latlng.append([latlng['lng'], latlng['lat']])

                print(f"[坐标转换] 完成, 共 {len(curve_path_latlng)} 个经纬度点")

                # 4. 生成GeoJSON LineString
                if len(curve_path_latlng) >= 2:
                    # 计算路径长度（km）
                    path_length_km = 0
                    for i in range(1, len(curve_path_latlng)):
                        lng1, lat1 = curve_path_latlng[i-1]
                        lng2, lat2 = curve_path_latlng[i]
                        import math
                        R = 6371
                        dlat = math.radians(lat2 - lat1)
                        dlng = math.radians(lng2 - lng1)
                        a = math.sin(dlat/2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng/2)**2
                        c = 2 * math.atan2(math.sqrt(a), math.sqrt(1-a))
                        path_length_km += R * c

                    path_id = f'ocr_path_{int(time.time())}'
                    start_point = curve_path_latlng[0]
                    end_point = curve_path_latlng[-1]

                    # [v3.8.35] 构建 FeatureCollection：只包含LineString，不包含Point
                    # OCR识别的路径只显示曲线，不需要端点标记
                    linestring_geojson = {
                        'type': 'FeatureCollection',
                        'features': [
                            # LineString 特征（用于画线）
                            {
                                'type': 'Feature',
                                'geometry': {
                                    'type': 'LineString',
                                    'coordinates': curve_path_latlng
                                },
                                'properties': {
                                    'name': '识别路径',
                                    'length': round(path_length_km, 3),
                                    'r_t': 1.0,
                                    'bound': 0,
                                    'delta_t': 0,
                                    'id': path_id,
                                    'color': '#3388ff',
                                    'weight': 5,
                                    'opacity': 0.7,
                                    'node_count': len(curve_path_latlng),
                                    'created_at': time.strftime('%Y-%m-%dT%H:%M:%SZ'),
                                    'fiber_type': 'single_mode',
                                    'sagnac_area': 0,
                                    'sagnac_direction': 'N/A',
                                    'source': 'ocr',
                                    'method': 'tile_matching',
                                    'confidence': best_match_info['confidence'],
                                    'zoom': zoom
                                }
                            }
                            # [v3.8.35] 删除起点/终点Point特征，OCR路径只显示曲线
                        ]
                    }
                    print(f"[坐标转换] GeoJSON生成完成, {len(curve_path_latlng)}个点, 长度{path_length_km:.2f}km (只含LineString)")
                else:
                    print(f"[WARN] 经纬度点不足({len(curve_path_latlng)}),无法生成LineString")

            except Exception as coord_error:
                print(f"[ERROR] 坐标转换失败: {coord_error}")
                import traceback
                traceback.print_exc()

        elif not best_match_info:
            # 瓦片匹配失败，跳过复杂的RANSAC，直接用终极降级
            print(f"[降级] 瓦片匹配失败，将使用简单线性映射", flush=True)

        elif len(curve_path_pixels) == 0:
            print(f"[WARN] 无法进行坐标转换: curve_path为空", flush=True)

        # [简单线性映射] 如果还没有生成linestring，使用简单线性映射
        # [v3.8.24] 修复：优先使用bbox_center锚点映射，而不是错误的边界假设
        print(f"[简单线性映射DEBUG] linestring_geojson is None: {linestring_geojson is None}", flush=True)
        print(f"[简单线性映射DEBUG] len(curve_path_pixels): {len(curve_path_pixels)}", flush=True)
        if linestring_geojson is None and len(curve_path_pixels) > 0:
            print(f"[简单线性映射] 开始处理 {len(curve_path_pixels)} 个路径点...", flush=True)

            curve_path_latlng = []
            mapping_method = None

            try:
                # [方案1] 优先使用bbox_center锚点映射（精确）
                # 检查filtered_locations或all_locations是否有bbox_center
                anchors_with_bbox = []
                if filtered_locations:
                    anchors_with_bbox = [loc for loc in filtered_locations if loc.get('bbox_center')]
                if len(anchors_with_bbox) < 2 and all_locations:
                    anchors_with_bbox = [loc for loc in all_locations if loc.get('bbox_center')]

                print(f"[简单线性映射DEBUG] anchors_with_bbox数量: {len(anchors_with_bbox)}", flush=True)
                if len(anchors_with_bbox) >= 2:
                    print(f"[简单线性映射] 找到 {len(anchors_with_bbox)} 个有bbox_center的锚点，使用锚点映射", flush=True)

                    # 使用已有的convert_path_to_lnglat函数
                    path_result = convert_path_to_lnglat(curve_path_pixels, anchors_with_bbox, sample_interval=10)

                    if path_result and path_result.get('path_lnglat'):
                        curve_path_latlng = path_result['path_lnglat']
                        mapping_method = 'anchor_linear_mapping'
                        print(f"[简单线性映射] 锚点映射成功! 生成 {len(curve_path_latlng)} 个坐标点", flush=True)
                    else:
                        print(f"[简单线性映射] 锚点映射失败，回退到边界假设方法", flush=True)
                else:
                    print(f"[简单线性映射] bbox_center锚点不足(<2)，尝试边界假设方法", flush=True)

                # [方案2] 回退：使用边界假设（不精确，但总比没有好）
                print(f"[简单线性映射DEBUG] 检查边界假设条件: curve_path_latlng={len(curve_path_latlng)}, clean_coords={len(clean_coords) if clean_coords else 0}", flush=True)
                if not curve_path_latlng and clean_coords and len(clean_coords) >= 2:
                    print(f"[简单线性映射] 使用边界假设方法（注意：可能不精确）", flush=True)
                    mapping_method = 'boundary_assumption'

                    # 获取图像尺寸
                    img_width, img_height = image.width, image.height

                    # 从clean_coords获取经纬度边界
                    # [v3.8.24] 修复：clean_coords可能是元组列表(lng,lat)或字典列表{lng,lat}
                    if isinstance(clean_coords[0], dict):
                        coord_lngs = [c['lng'] for c in clean_coords]
                        coord_lats = [c['lat'] for c in clean_coords]
                    else:
                        # 元组或列表格式: (lng, lat) 或 [lng, lat]
                        coord_lngs = [c[0] for c in clean_coords]
                        coord_lats = [c[1] for c in clean_coords]
                    min_lng, max_lng = min(coord_lngs), max(coord_lngs)
                    min_lat, max_lat = min(coord_lats), max(coord_lats)

                    # 扩展边界10%
                    lng_range = max_lng - min_lng
                    lat_range = max_lat - min_lat
                    min_lng -= lng_range * 0.1
                    max_lng += lng_range * 0.1
                    min_lat -= lat_range * 0.1
                    max_lat += lat_range * 0.1

                    print(f"[简单线性映射] 图像尺寸: {img_width}x{img_height}", flush=True)
                    print(f"[简单线性映射] 经度范围: [{min_lng:.4f}, {max_lng:.4f}]", flush=True)
                    print(f"[简单线性映射] 纬度范围: [{min_lat:.4f}, {max_lat:.4f}]", flush=True)

                    # 全部点转换（保持线的平滑度）
                    for px, py in curve_path_pixels:
                        norm_x = px / img_width
                        norm_y = py / img_height
                        lng = min_lng + norm_x * (max_lng - min_lng)
                        lat = max_lat - norm_y * (max_lat - min_lat)
                        curve_path_latlng.append([round(lng, 6), round(lat, 6)])

                    print(f"[简单线性映射] 转换完成，共 {len(curve_path_latlng)} 个坐标点", flush=True)

                if not curve_path_latlng and path_endpoint_pair and len(curve_path_pixels) >= 2:
                    path_result = interpolate_path_lnglat_by_pixel_length(
                        curve_path_pixels,
                        path_endpoint_pair,
                        sample_interval_pixels=10,
                    )
                    curve_path_latlng = path_result['path_lnglat']
                    mapping_method = path_result['method']
                    print(
                        "[端点路径映射] 缺少可靠地理锚点，使用路径累计长度比例插值；"
                        "首尾严格采用用户输入经纬度",
                        flush=True,
                    )

                print(f"[简单线性映射DEBUG] 最终 curve_path_latlng 长度: {len(curve_path_latlng)}", flush=True)
                if len(curve_path_latlng) >= 2:
                    # 计算路径长度（km）
                    path_length_km = 0
                    import math
                    for i in range(1, len(curve_path_latlng)):
                        lng1, lat1 = curve_path_latlng[i-1]
                        lng2, lat2 = curve_path_latlng[i]
                        R = 6371
                        dlat = math.radians(lat2 - lat1)
                        dlng = math.radians(lng2 - lng1)
                        a = math.sin(dlat/2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng/2)**2
                        c = 2 * math.atan2(math.sqrt(a), math.sqrt(1-a))
                        path_length_km += R * c

                    path_id = f'ocr_path_{int(time.time())}'
                    start_point = curve_path_latlng[0]
                    end_point = curve_path_latlng[-1]

                    # [v3.8.35] 构建 FeatureCollection：只包含LineString，不包含Point
                    # OCR识别的路径只显示曲线，不需要端点标记
                    linestring_geojson = {
                        'type': 'FeatureCollection',
                        'features': [
                            # LineString 特征（用于画线）
                            {
                                'type': 'Feature',
                                'geometry': {
                                    'type': 'LineString',
                                    'coordinates': curve_path_latlng
                                },
                                'properties': {
                                    'name': '识别路径',
                                    'length': round(path_length_km, 3),
                                    'r_t': 1.0,
                                    'bound': 0,
                                    'delta_t': 0,
                                    'id': path_id,
                                    'color': '#3388ff',
                                    'weight': 5,
                                    'opacity': 0.7,
                                    'node_count': len(curve_path_latlng),
                                    'created_at': time.strftime('%Y-%m-%dT%H:%M:%SZ'),
                                    'fiber_type': 'single_mode',
                                    'sagnac_area': 0,
                                    'sagnac_direction': 'N/A',
                                    'source': 'ocr',
                                    'method': mapping_method or 'simple_linear_mapping'
                                }
                            }
                            # [v3.8.35] 删除起点/终点Point特征，OCR路径只显示曲线
                        ]
                    }
                    print(f"[简单线性映射] GeoJSON生成完成, {len(curve_path_latlng)}个点, 长度{path_length_km:.2f}km, 方法={mapping_method} (只含LineString)", flush=True)
                else:
                    print(f"[简单线性映射] 跳过GeoJSON生成: curve_path_latlng 点数不足({len(curve_path_latlng)})", flush=True)

            except Exception as simple_error:
                print(f"[简单线性映射] 失败: {simple_error}", flush=True)
                import traceback
                traceback.print_exc()

        # 最终统一端点约束：无论采用瓦片匹配、OCR锚点还是端点比例映射，
        # 都沿整条路径平滑分配首尾校正量，避免仅替换首尾点产生长跳线。
        if path_endpoint_pair and len(curve_path_latlng) >= 2:
            curve_path_latlng = constrain_path_lnglat_to_endpoints(
                curve_path_latlng,
                path_endpoint_pair,
            )
            strict_start = curve_path_latlng[0]
            strict_end = curve_path_latlng[-1]

            if path_result is None:
                # 瓦片匹配分支原先只生成 curve_path_latlng/LineString，
                # 这里补齐统一响应字段，确保 path_start/path_end 也反映用户输入。
                path_result = {
                    'path_lnglat': curve_path_latlng,
                    'path_start': strict_start,
                    'path_end': strict_end,
                    'point_count': len(curve_path_latlng),
                    'mapping_params': None,
                    'method': 'tile_matching_endpoint_constrained',
                    'is_georeferenced_path': True,
                }
            else:
                path_result['path_lnglat'] = curve_path_latlng
                path_result['path_start'] = strict_start
                path_result['path_end'] = strict_end
                path_result['point_count'] = len(curve_path_latlng)

            if linestring_geojson and linestring_geojson.get('features'):
                for feature in linestring_geojson['features']:
                    geometry = feature.get('geometry') or {}
                    if geometry.get('type') != 'LineString':
                        continue
                    geometry['coordinates'] = curve_path_latlng
                    length_km = 0.0
                    for index in range(1, len(curve_path_latlng)):
                        lng1, lat1 = curve_path_latlng[index - 1]
                        lng2, lat2 = curve_path_latlng[index]
                        dlat = math.radians(lat2 - lat1)
                        dlng = math.radians(lng2 - lng1)
                        haversine = (
                            math.sin(dlat / 2.0) ** 2
                            + math.cos(math.radians(lat1))
                            * math.cos(math.radians(lat2))
                            * math.sin(dlng / 2.0) ** 2
                        )
                        central_angle = 2 * math.atan2(
                            math.sqrt(haversine),
                            math.sqrt(max(0.0, 1.0 - haversine)),
                        )
                        length_km += 6371.0 * central_angle
                    feature.setdefault('properties', {})['length'] = round(length_km, 3)
                    feature['properties']['endpoint_constraint'] = 'user_path_endpoints_smooth'

            print(
                f"[链路端点最终约束] 已平滑校正，首尾固定为: {strict_start} -> {strict_end}",
                flush=True,
            )

        # 创建地图截图任务(异步方式,不等待完成)
        map_image_base64 = None
        screenshot_task_id = None  # 初始化截图任务ID
        try:
            # 生成任务ID
            task_id = f"screenshot_{int(time.time() * 1000)}"

            # 创建截图任务
            with screenshot_lock:
                # [v3.8.3] 创建新任务前先清理过期任务
                cleanup_expired_screenshot_tasks()
                screenshot_tasks[task_id] = {
                    'lng': map_lng,
                    'lat': map_lat,
                    'zoom': 13,
                    'width': 800,
                    'height': 600,
                    'status': 'pending',
                    'image_data': None,
                    'created_at': time.time()
                }

            print(f"[地图截图] 创建任务: {task_id}")
            screenshot_task_id = task_id
        except Exception as screenshot_error:
            print(f"[地图截图] 截图失败: {screenshot_error}")

        # 按地名重要性排序 - 优先显示重要城市
        # [v3.8.17] 添加省份检查：省份不匹配的结果排到后面
        def get_location_priority(name, target_province=None):
            """计算地名重要性,返回优先级(数字越小越重要)

            Args:
                name: 地名
                target_province: 目标省份（如"福建省"），不匹配则降低优先级
            """
            # [v3.8.17] 省份匹配检查：不匹配的结果排到最后
            if target_province:
                # [v3.8.17] 使用公共函数
                province_normalized = normalize_province_name(target_province)
                # 检查mergeName或name是否包含目标省份
                if province_normalized not in name:
                    return 99  # 省份不匹配，优先级最低

            # 省会城市和直辖市 - 最高优先级
            major_cities = ['北京', '上海', '天津', '重庆', '西安', '成都', '武汉', '广州',
                          '深圳', '杭州', '南京', '郑州', '济南', '石家庄', '太原', '沈阳',
                          '长春', '哈尔滨', '合肥', '南昌', '长沙', '福州', '南宁', '昆明',
                          '贵阳', '拉萨', '兰州', '西宁', '银川', '乌鲁木齐', '呼和浩特', '海口']
            if any(city in name for city in major_cities):
                return 1
            # 地级市 - 第二优先级
            if '市' in name and '区' not in name and '县' not in name:
                return 2
            # 区 - 第三优先级
            if '区' in name:
                return 3
            # 县 - 第四优先级
            if '县' in name:
                return 4
            # 其他 - 最低优先级
            return 5

        # 对识别到的地名进行排序（如果有地名的话）
        if location_names:
            sorted_location_names = sorted(location_names, key=lambda x: (get_location_priority(x), len(x), x))
        else:
            sorted_location_names = []

        if path_endpoint_pair and len(curve_path_pixels) >= 2:
            try:
                path_midpoint_result = calculate_path_midpoint_lnglat(
                    curve_path_pixels,
                    path_endpoint_pair,
                )
                path_midpoint_result['endpoint_source'] = path_endpoint_source
                print(
                    f"[路径中间点] 像素={path_midpoint_result['pixel']}, "
                    f"起终点中间坐标={path_midpoint_result['lnglat']}, "
                    f"路径长度={path_midpoint_result['path_length_pixels']:.1f}px"
                )
            except ValueError as midpoint_error:
                print(f"[路径中间点] 计算失败: {midpoint_error}")
        elif path_endpoint_pair:
            print("[路径中间点] 路径像素点不足，仅返回起终点中间坐标")

        # 对返回的地点也按重要性排序（如果有地点的话）
        # [v3.8.17] 传入main_province，省份不匹配的结果排到后面
        if filtered_locations:
            sorted_places = sorted(filtered_locations, key=lambda x: (get_location_priority(x.get('mergeName', x['name']), main_province), x['name']))
        else:
            sorted_places = []

        # [*] 输出阶段距离过滤：不影响坐标映射，只过滤最终输出的 places
        if known_station_coords and sorted_places:
            station_coords = [(s['lng'], s['lat']) for s in known_station_coords]
            MAX_DISTANCE_KM = 500
            places_backup = sorted_places[:]
            sorted_places = [p for p in sorted_places
                             if min(haversine_km(p['lat'], p['lng'], s[1], s[0]) for s in station_coords) <= MAX_DISTANCE_KM]
            if not sorted_places:
                sorted_places = places_backup  # 全被过滤时回退
                print(f"[输出过滤] 全部地名距离>500km，跳过过滤")
            elif len(sorted_places) < len(places_backup):
                print(f"[输出过滤] 排除距离>500km的地名: {len(places_backup)}个 -> {len(sorted_places)}个")

        if sorted_location_names:
            print(f"[排序] 重要地名: {sorted_location_names[:5]}")

        # 旧客户端继续读取 path_midpoint；没有路径像素时回退为起终点中间坐标。
        legacy_midpoint_result = path_midpoint_result or endpoint_midpoint_result

        if path_selection_result is not None and normalized_path_selection is not None:
            path_selection_result.update({
                'method': 'manual_image_click',
                'image_size': normalized_path_selection['image_size'],
                'source_image_size': normalized_path_selection['source_image_size'],
                'source_start_pixel': normalized_path_selection['source_start_pixel'],
                'source_end_pixel': normalized_path_selection['source_end_pixel'],
                'selected_point_count': len(curve_path_pixels),
            })

        # 返回前端期待的格式
        response_data = {
            'map_lng': map_lng,
            'map_lat': map_lat,
            'province': main_province,
            'location_count': len(clean_coords),
            'recognized_locations': len(location_names),
            'recognized_texts': sorted_location_names,  # 返回排序后的地名
            'location_names': sorted_location_names,    # [*] 兼容旧字段名（测试脚本使用）
            'main_province': main_province,             # [*] 兼容旧字段名（测试脚本使用）
            'places': [{
                'name': loc['name'],
                'lat': loc['lat'],
                'lng': loc['lng'],
                'mergeName': loc.get('mergeName', loc['name']),  # 容错：没有mergeName时用name
                'bbox_center': loc.get('bbox_center')
            } for loc in sorted_places],  # 返回排序后的地点
            'confidence': 0.95,
            'processing_time': processing_time,
            'matched_count': len(filtered_locations),

            # [*] 添加HSV处理后图像
            'processed_image': processed_image_base64,  # HSV分离后的二值图
            'curve_path': curve_path_pixels,            # 已排序路径像素；人工选路时为所选分支
            'image_shape': [image.width, image.height], # 图像尺寸
            'path_selection': path_selection_result,    # 人工点击吸附、分叉检测与选路结果

            # [*] 添加坐标转换结果
            'linestring': linestring_geojson,           # GeoJSON LineString (经纬度)
            'curve_path_latlng': curve_path_latlng,     # 路径经纬度坐标数组

            # [NEW] 线性映射结果（基于OCR锚点的路径经纬度）
            'path_lnglat': path_result['path_lnglat'] if path_result else None,
            'path_start': path_result['path_start'] if path_result else None,
            'path_end': path_result['path_end'] if path_result else None,
            'path_point_count': path_result['point_count'] if path_result else 0,
            'initial_params': path_result.get('mapping_params') if path_result else None,

            # 起终点中间坐标不依赖OCR路径；路径像素中点作为附加信息返回。
            'endpoint_midpoint': endpoint_midpoint_result,
            'endpoint_midpoint_lnglat': (
                endpoint_midpoint_result['lnglat'] if endpoint_midpoint_result else None
            ),
            'path_midpoint': legacy_midpoint_result,
            'path_midpoint_pixel': path_midpoint_result['pixel'] if path_midpoint_result else None,
            'path_midpoint_lnglat': (
                endpoint_midpoint_result['lnglat'] if endpoint_midpoint_result else None
            ),

            # [*] 添加瓦片匹配结果
            'tile_matching_results': cat_tiles_results,  # 多个缩放级别的匹配结果
            'best_tile_image': best_tile_image_base64,   # 最佳匹配的地图瓦片图像
            'best_match_info': best_match_info           # 最佳匹配的详细信息
        }

        # [NEW] 返回建议的GeoJSON文件名（基于原始图片名）
        if original_filename:
            base_name = os.path.splitext(original_filename)[0]
            response_data['suggested_filename'] = f"{base_name}.geojson"

        # 添加截图任务ID(异步模式)
        if screenshot_task_id:
            response_data['screenshot_task_id'] = screenshot_task_id
            print(f"[返回] 包含截图任务ID: {screenshot_task_id}")

        # 添加地图截图(如果有 - 兼容旧模式)
        if map_image_base64:
            response_data['map_image'] = map_image_base64
            print(f"[返回] 包含地图截图, 大小: {len(map_image_base64)} 字符")
        else:
            print(f"[返回] 未包含地图截图(异步模式)")

        return jsonify(response_data)

    except PathSelectionError as selection_error:
        print(f"[人工选路] 失败 {selection_error.code}: {selection_error}")
        error_payload = {
            'error': str(selection_error),
            'error_code': selection_error.code,
            'details': selection_error.details,
        }
        if manual_path_mask_source is not None and normalized_path_selection is not None:
            details = selection_error.details or {}
            error_payload.update({
                'path_mask_image': _encode_path_mask_preview(
                    manual_path_mask_source,
                    details.get('start_clicked_pixel', normalized_path_selection['start_pixel']),
                    details.get('end_clicked_pixel', normalized_path_selection['end_pixel']),
                    details.get('start_snapped_pixel'),
                    details.get('end_snapped_pixel'),
                ),
                'path_mask_image_size': list(manual_path_mask_source.shape[1::-1]),
                'image_size': normalized_path_selection['image_size'],
                'source_image_size': normalized_path_selection['source_image_size'],
                'extraction_method': path_extraction_method,
            })
        return jsonify(error_payload), 400
    except Exception as e:
        print(f"[ERROR] 处理失败: {e}")
        import traceback
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500

@app.route('/optimize_path', methods=['POST'])
def optimize_path():
    """最近点匹配：调整平移和缩放系数让路径尽可能贴近参考点"""
    try:
        data = request.get_json()
        curve_path_pixels = data.get('curve_path_pixels', [])
        current_params = data.get('current_params', {})
        reference_points = data.get('reference_points', [])

        if not curve_path_pixels or not current_params or not reference_points:
            return jsonify({'success': False, 'error': '缺少必要参数'}), 400

        start_pixel = current_params['start_pixel']
        start_lnglat = current_params['start_lnglat']
        lng_per_pixel = current_params['lng_per_pixel']
        lat_per_pixel = current_params['lat_per_pixel']
        current_sx = current_params.get('scale_x', 1.0)
        current_sy = current_params.get('scale_y', 1.0)

        px0, py0 = start_pixel
        lng0, lat0 = start_lnglat

        ref_lnglats = [rp['lnglat'] for rp in reference_points]
        num_refs = len(ref_lnglats)

        # 解析估算初始偏移：用当前参数映射曲线，对每个参考点找最近曲线点，取偏差均值
        mapped_base = []
        for px, py in curve_path_pixels:
            mapped_base.append((
                lng0 + (px - px0) * lng_per_pixel * current_sx,
                lat0 + (py - py0) * lat_per_pixel * current_sy
            ))

        offset_estimates = []
        for ref_lng, ref_lat in ref_lnglats:
            best_d2 = float('inf')
            best_mlng, best_mlat = mapped_base[0]
            for mlng, mlat in mapped_base:
                d2 = (mlng - ref_lng)**2 + (mlat - ref_lat)**2
                if d2 < best_d2:
                    best_d2 = d2
                    best_mlng, best_mlat = mlng, mlat
            offset_estimates.append((ref_lng - best_mlng, ref_lat - best_mlat))

        est_dlng = sum(o[0] for o in offset_estimates) / len(offset_estimates)
        est_dlat = sum(o[1] for o in offset_estimates) / len(offset_estimates)

        # 防止恰好为零（极罕见），保证单纯形有效扰动
        if abs(est_dlng) < 1e-8:
            est_dlng = 1e-4
        if abs(est_dlat) < 1e-8:
            est_dlat = 1e-4

        print(f"[optimize_path] 参考点数: {num_refs}, 曲线点数: {len(curve_path_pixels)}")
        print(f"[optimize_path] lng_per_pixel={lng_per_pixel}, lat_per_pixel={lat_per_pixel}")
        print(f"[optimize_path] 当前缩放: sx={current_sx}, sy={current_sy}")
        print(f"[optimize_path] 估算偏移: dlng={est_dlng:.8f}, dlat={est_dlat:.8f}")

        # 诊断日志：曲线范围和每参考点偏差
        mb_lngs = [m[0] for m in mapped_base]
        mb_lats = [m[1] for m in mapped_base]
        print(f"[optimize_path] 曲线范围: lng=[{min(mb_lngs):.6f}, {max(mb_lngs):.6f}], lat=[{min(mb_lats):.6f}, {max(mb_lats):.6f}]")
        for i, (ref_lng, ref_lat) in enumerate(ref_lnglats):
            print(f"[optimize_path] 参考点{i}: ({ref_lng:.6f}, {ref_lat:.6f}), 偏差: ({offset_estimates[i][0]:.6f}, {offset_estimates[i][1]:.6f})")

        # 参考点 < 2：仅优化平移；>= 2：同时优化平移+缩放
        optimize_scale = num_refs >= 2

        if optimize_scale:
            # 检查是否所有参考点都有 pixel_index（前端用户手动选择的锚点）
            has_anchors = all(
                rp.get('pixel_index') is not None
                for rp in reference_points
            )

            if has_anchors:
                # ===== 锚点线性求解：直接用前端传来的 pixel_index =====
                print(f"[optimize_path] 使用锚点线性求解（{num_refs} 个锚点）")

                anchor_pixels = []
                for rp in reference_points:
                    idx = int(rp['pixel_index'])
                    idx = max(0, min(idx, len(curve_path_pixels) - 1))
                    anchor_pixels.append(tuple(curve_path_pixels[idx]))
                    print(f"[optimize_path] 锚点: pixel_index={idx}, pixel=({curve_path_pixels[idx][0]}, {curve_path_pixels[idx][1]}), ref=({rp['lnglat'][0]}, {rp['lnglat'][1]})")

                import numpy as np

                # 建立线性方程：
                # ref_lng[i] = (lng0 + dlng) + (anchor_px[i] - px0) * lng_per_pixel * sx
                # ref_lat[i] = (lat0 + dlat) + (anchor_py[i] - py0) * lat_per_pixel * sy
                # 即：ref_lng[i] - lng0 = dlng + a_x[i] * sx，其中 a_x[i] = (anchor_px[i] - px0) * lng_per_pixel
                # 即：ref_lat[i] - lat0 = dlat + a_y[i] * sy，其中 a_y[i] = (anchor_py[i] - py0) * lat_per_pixel

                a_x = [(ap[0] - px0) * lng_per_pixel for ap in anchor_pixels]
                a_y = [(ap[1] - py0) * lat_per_pixel for ap in anchor_pixels]
                b_x = [ref_lnglats[i][0] - lng0 for i in range(num_refs)]
                b_y = [ref_lnglats[i][1] - lat0 for i in range(num_refs)]

                if num_refs == 2:
                    # 2 点解析解
                    # b_x[0] = dlng + a_x[0] * sx
                    # b_x[1] = dlng + a_x[1] * sx
                    # => sx = (b_x[1] - b_x[0]) / (a_x[1] - a_x[0])
                    dax = a_x[1] - a_x[0]
                    day = a_y[1] - a_y[0]

                    if abs(dax) > 1e-12:
                        opt_sx = (b_x[1] - b_x[0]) / dax
                        opt_dlng = b_x[0] - a_x[0] * opt_sx
                    else:
                        opt_sx = current_sx
                        opt_dlng = (b_x[0] + b_x[1]) / 2 - (a_x[0] + a_x[1]) / 2 * opt_sx

                    if abs(day) > 1e-12:
                        opt_sy = (b_y[1] - b_y[0]) / day
                        opt_dlat = b_y[0] - a_y[0] * opt_sy
                    else:
                        opt_sy = current_sy
                        opt_dlat = (b_y[0] + b_y[1]) / 2 - (a_y[0] + a_y[1]) / 2 * opt_sy

                    print(f"[optimize_path] 2点解析解: sx={opt_sx:.6f}, sy={opt_sy:.6f}, dlng={opt_dlng:.8f}, dlat={opt_dlat:.8f}")
                else:
                    # 3+ 点最小二乘：A_mat @ [dlng, sx]^T = b_vec
                    A_lng = np.array([[1.0, ax] for ax in a_x])
                    b_lng = np.array(b_x)
                    res_lng, _, _, _ = np.linalg.lstsq(A_lng, b_lng, rcond=None)
                    opt_dlng, opt_sx = res_lng

                    A_lat = np.array([[1.0, ay] for ay in a_y])
                    b_lat = np.array(b_y)
                    res_lat, _, _, _ = np.linalg.lstsq(A_lat, b_lat, rcond=None)
                    opt_dlat, opt_sy = res_lat

                    print(f"[optimize_path] {num_refs}点最小二乘: sx={opt_sx:.6f}, sy={opt_sy:.6f}, dlng={opt_dlng:.8f}, dlat={opt_dlat:.8f}")

                # 每参考点残差
                per_ref_residuals = []
                total_residual = 0
                for i in range(num_refs):
                    pred_lng = (lng0 + opt_dlng) + a_x[i] * opt_sx
                    pred_lat = (lat0 + opt_dlat) + a_y[i] * opt_sy
                    d = ((pred_lng - ref_lnglats[i][0])**2 + (pred_lat - ref_lnglats[i][1])**2)**0.5
                    per_ref_residuals.append(float(d))
                    total_residual += d**2

                print(f"[optimize_path] 每参考点残差: {per_ref_residuals}")

                return jsonify({
                    'success': True,
                    'scale_x': float(opt_sx),
                    'scale_y': float(opt_sy),
                    'offset_lng': float(opt_dlng),
                    'offset_lat': float(opt_dlat),
                    'residual': float(total_residual),
                    'iterations': 0,
                    'per_ref_residuals': per_ref_residuals
                })

            # ===== 回退旧模式：无 pixel_index 时使用 nearest-point matching + differential_evolution =====
            print(f"[optimize_path] 回退旧模式（nearest-point matching）")

            # 从参考点直接估算 sx/sy 初始值
            nearest_pixels = []
            for ref_lng, ref_lat in ref_lnglats:
                best_d2 = float('inf')
                best_px, best_py = curve_path_pixels[0]
                for cpx, cpy in curve_path_pixels:
                    mlng = lng0 + (cpx - px0) * lng_per_pixel * current_sx
                    mlat = lat0 + (cpy - py0) * lat_per_pixel * current_sy
                    d2 = (mlng - ref_lng)**2 + (mlat - ref_lat)**2
                    if d2 < best_d2:
                        best_d2 = d2
                        best_px, best_py = cpx, cpy
                nearest_pixels.append((best_px, best_py))

            sx_est = current_sx
            sy_est = current_sy
            max_dpx = 0
            for i in range(num_refs):
                for j in range(i+1, num_refs):
                    dpx = nearest_pixels[j][0] - nearest_pixels[i][0]
                    if abs(dpx) > abs(max_dpx) and abs(dpx * lng_per_pixel) > 1e-10:
                        max_dpx = dpx
                        sx_est = (ref_lnglats[j][0] - ref_lnglats[i][0]) / (dpx * lng_per_pixel)

            max_dpy = 0
            for i in range(num_refs):
                for j in range(i+1, num_refs):
                    dpy = nearest_pixels[j][1] - nearest_pixels[i][1]
                    if abs(dpy) > abs(max_dpy) and abs(dpy * lat_per_pixel) > 1e-10:
                        max_dpy = dpy
                        sy_est = (ref_lnglats[j][1] - ref_lnglats[i][1]) / (dpy * lat_per_pixel)

            sx_est = max(0.01, min(abs(sx_est), 1000.0)) * (1 if sx_est >= 0 else -1)
            sy_est = max(0.01, min(abs(sy_est), 1000.0)) * (1 if sy_est >= 0 else -1)

            print(f"[optimize_path] nearest估算: sx_est={sx_est:.6f}, sy_est={sy_est:.6f}")

            px_xs = [p[0] for p in curve_path_pixels]
            px_ys = [p[1] for p in curve_path_pixels]
            px_span_x = max(px_xs) - min(px_xs)
            px_span_y = max(px_ys) - min(px_ys)

            ref_lng_span = max(r[0] for r in ref_lnglats) - min(r[0] for r in ref_lnglats)
            ref_lat_span = max(r[1] for r in ref_lnglats) - min(r[1] for r in ref_lnglats)

            if px_span_x > 1 and abs(lng_per_pixel) > 1e-10 and ref_lng_span > 0.001:
                sx_est_extent = ref_lng_span / (px_span_x * lng_per_pixel)
            else:
                sx_est_extent = sx_est

            if px_span_y > 1 and abs(lat_per_pixel) > 1e-10 and ref_lat_span > 0.001:
                sy_est_extent = ref_lat_span / (px_span_y * lat_per_pixel)
            else:
                sy_est_extent = sy_est

            if abs(sx_est_extent) > 1e-10 and 0.2 < abs(sx_est / sx_est_extent) < 5.0:
                sx_est = math.copysign(math.sqrt(abs(sx_est * sx_est_extent)), sx_est)
            elif abs(sx_est_extent) > 1e-10:
                sx_est = sx_est_extent

            if abs(sy_est_extent) > 1e-10 and 0.2 < abs(sy_est / sy_est_extent) < 5.0:
                sy_est = math.copysign(math.sqrt(abs(sy_est * sy_est_extent)), sy_est)
            elif abs(sy_est_extent) > 1e-10:
                sy_est = sy_est_extent

            # 基于估算缩放重新计算偏移
            mapped_est = []
            for px, py in curve_path_pixels:
                mapped_est.append((
                    lng0 + (px - px0) * lng_per_pixel * sx_est,
                    lat0 + (py - py0) * lat_per_pixel * sy_est
                ))
            offset_est_new = []
            for ref_lng, ref_lat in ref_lnglats:
                best_d2 = float('inf')
                best_mlng, best_mlat = mapped_est[0]
                for mlng, mlat in mapped_est:
                    d2 = (mlng - ref_lng)**2 + (mlat - ref_lat)**2
                    if d2 < best_d2:
                        best_d2 = d2
                        best_mlng, best_mlat = mlng, mlat
                offset_est_new.append((ref_lng - best_mlng, ref_lat - best_mlat))
            est_dlng_new = sum(o[0] for o in offset_est_new) / len(offset_est_new)
            est_dlat_new = sum(o[1] for o in offset_est_new) / len(offset_est_new)

            def objective(params):
                sx, sy, dlng, dlat = params
                mapped = []
                for px, py in curve_path_pixels:
                    lng = (lng0 + dlng) + (px - px0) * lng_per_pixel * sx
                    lat = (lat0 + dlat) + (py - py0) * lat_per_pixel * sy
                    mapped.append((lng, lat))

                total_error = 0
                nearest_indices = []
                for ref_lng, ref_lat in ref_lnglats:
                    min_d2 = float('inf')
                    min_idx = 0
                    for idx, (mlng, mlat) in enumerate(mapped):
                        d2 = (mlng - ref_lng) ** 2 + (mlat - ref_lat) ** 2
                        if d2 < min_d2:
                            min_d2 = d2
                            min_idx = idx
                    total_error += min_d2
                    nearest_indices.append(min_idx)

                if len(ref_lnglats) >= 2:
                    for i in range(len(ref_lnglats)):
                        for j in range(i + 1, len(ref_lnglats)):
                            ref_dx = ref_lnglats[j][0] - ref_lnglats[i][0]
                            ref_dy = ref_lnglats[j][1] - ref_lnglats[i][1]
                            mi, mj = nearest_indices[i], nearest_indices[j]
                            map_dx = mapped[mj][0] - mapped[mi][0]
                            map_dy = mapped[mj][1] - mapped[mi][1]
                            total_error += (ref_dx - map_dx) ** 2 + (ref_dy - map_dy) ** 2

                return total_error

            all_sx = [v for v in [abs(sx_est), abs(current_sx), abs(sx_est_extent)] if v > 1e-10]
            sx_lo = min(v * 0.05 for v in all_sx) if all_sx else 0.01
            sx_lo = max(sx_lo, 0.001)
            sx_hi = max(v * 20.0 for v in all_sx) if all_sx else 10.0
            sx_hi = max(sx_hi, 10.0)
            if sx_est < 0:
                sx_lo, sx_hi = -sx_hi, -sx_lo

            all_sy = [v for v in [abs(sy_est), abs(current_sy), abs(sy_est_extent)] if v > 1e-10]
            sy_lo = min(v * 0.05 for v in all_sy) if all_sy else 0.01
            sy_lo = max(sy_lo, 0.001)
            sy_hi = max(v * 20.0 for v in all_sy) if all_sy else 10.0
            sy_hi = max(sy_hi, 10.0)
            if sy_est < 0:
                sy_lo, sy_hi = -sy_hi, -sy_lo

            curve_lng_span = max(mb_lngs) - min(mb_lngs)
            curve_lat_span = max(mb_lats) - min(mb_lats)
            dlng_range = max(abs(est_dlng_new) * 3, curve_lng_span * 2, 0.1)
            dlat_range = max(abs(est_dlat_new) * 3, curve_lat_span * 2, 0.1)

            bounds = [
                (sx_lo, sx_hi),
                (sy_lo, sy_hi),
                (est_dlng_new - dlng_range, est_dlng_new + dlng_range),
                (est_dlat_new - dlat_range, est_dlat_new + dlat_range)
            ]

            result = differential_evolution(objective, bounds, seed=42, maxiter=500, tol=1e-12, polish=True, init='sobol')

            opt_sx, opt_sy, opt_dlng, opt_dlat = result.x
            print(f"[optimize_path] 结果: sx={opt_sx:.6f}, sy={opt_sy:.6f}, dlng={opt_dlng:.8f}, dlat={opt_dlat:.8f}, 残差={result.fun:.10f}, 迭代={result.nit}")

            per_ref_residuals = []
            for ref_lng, ref_lat in ref_lnglats:
                min_d = min(
                    ((lng0 + opt_dlng + (px - px0) * lng_per_pixel * opt_sx - ref_lng)**2 +
                     (lat0 + opt_dlat + (py - py0) * lat_per_pixel * opt_sy - ref_lat)**2)**0.5
                    for px, py in curve_path_pixels
                )
                per_ref_residuals.append(float(min_d))

            print(f"[optimize_path] 每参考点残差: {per_ref_residuals}")

            return jsonify({
                'success': True,
                'scale_x': float(opt_sx),
                'scale_y': float(opt_sy),
                'offset_lng': float(opt_dlng),
                'offset_lat': float(opt_dlat),
                'residual': float(result.fun),
                'iterations': int(result.nit),
                'per_ref_residuals': per_ref_residuals
            })
        else:
            # 1-ref 闭合解 — 直接用偏差均值作为 offset，不需要优化器
            # 如果有 pixel_index，用锚点精确计算偏移
            rp = reference_points[0]
            if rp.get('pixel_index') is not None:
                idx = max(0, min(int(rp['pixel_index']), len(curve_path_pixels) - 1))
                apx, apy = curve_path_pixels[idx]
                mapped_lng = lng0 + (apx - px0) * lng_per_pixel * current_sx
                mapped_lat = lat0 + (apy - py0) * lat_per_pixel * current_sy
                opt_dlng = ref_lnglats[0][0] - mapped_lng
                opt_dlat = ref_lnglats[0][1] - mapped_lat
                print(f"[optimize_path] 1-ref 锚点精确偏移: pixel_index={idx}")
            else:
                opt_dlng = est_dlng
                opt_dlat = est_dlat

            # 计算残差
            per_ref_residuals = []
            for ref_lng, ref_lat in ref_lnglats:
                min_d = min(
                    ((lng0 + opt_dlng + (px - px0) * lng_per_pixel * current_sx - ref_lng)**2 +
                     (lat0 + opt_dlat + (py - py0) * lat_per_pixel * current_sy - ref_lat)**2)**0.5
                    for px, py in curve_path_pixels
                )
                per_ref_residuals.append(float(min_d))

            residual = sum(r**2 for r in per_ref_residuals)

            print(f"[optimize_path] 1-ref 闭合解: dlng={opt_dlng:.8f}, dlat={opt_dlat:.8f}")
            print(f"[optimize_path] 每参考点残差: {per_ref_residuals}")

            return jsonify({
                'success': True,
                'scale_x': current_sx,
                'scale_y': current_sy,
                'offset_lng': float(opt_dlng),
                'offset_lat': float(opt_dlat),
                'residual': float(residual),
                'iterations': 0,
                'per_ref_residuals': per_ref_residuals
            })

    except Exception as e:
        print(f"[ERROR] optimize_path 失败: {e}")
        import traceback
        traceback.print_exc()
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/request-map-screenshot', methods=['POST'])
def request_map_screenshot():
    """创建地图截图任务"""
    try:
        data = request.get_json()
        lng = data.get('lng')
        lat = data.get('lat')
        zoom = data.get('zoom', 13)
        width = data.get('width', 800)
        height = data.get('height', 600)

        if not lng or not lat:
            return jsonify({'success': False, 'error': '缺少经纬度参数'}), 400

        # 生成任务ID
        task_id = f"screenshot_{int(time.time() * 1000)}"

        # 存储任务
        with screenshot_lock:
            # [v3.8.3] 创建新任务前先清理过期任务
            cleanup_expired_screenshot_tasks()
            screenshot_tasks[task_id] = {
                'lng': lng,
                'lat': lat,
                'zoom': zoom,
                'width': width,
                'height': height,
                'status': 'pending',
                'image_data': None,
                'created_at': time.time()
            }

        print(f"[截图任务] 创建任务: {task_id}, 坐标: ({lng}, {lat})")

        return jsonify({
            'success': True,
            'task_id': task_id,
            'message': '截图任务已创建'
        })

    except Exception as e:
        print(f"[ERROR] 创建截图任务失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/pending-screenshot-tasks', methods=['GET'])
def get_pending_tasks():
    """获取待处理的截图任务"""
    try:
        with screenshot_lock:
            pending = [
                {
                    'task_id': task_id,
                    'lng': task['lng'],
                    'lat': task['lat'],
                    'zoom': task['zoom'],
                    'width': task['width'],
                    'height': task['height']
                }
                for task_id, task in screenshot_tasks.items()
                if task['status'] == 'pending'
            ]

        return jsonify({'success': True, 'tasks': pending})

    except Exception as e:
        print(f"[ERROR] 获取待处理任务失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/upload-screenshot', methods=['POST'])
def upload_screenshot():
    """接收前端上传的截图"""
    try:
        data = request.get_json()
        task_id = data.get('task_id')
        image_data = data.get('image_data')

        if not task_id or not image_data:
            return jsonify({'success': False, 'error': '缺少任务ID或图片数据'}), 400

        # 更新任务状态
        with screenshot_lock:
            if task_id in screenshot_tasks:
                screenshot_tasks[task_id]['status'] = 'completed'
                screenshot_tasks[task_id]['image_data'] = image_data
                screenshot_tasks[task_id]['completed_at'] = time.time()

                # 可选：保存到文件
                if data.get('save_to_file', False):
                    save_screenshot_to_file(task_id, image_data)

                print(f"[截图任务] 任务完成: {task_id}")

                return jsonify({
                    'success': True,
                    'message': '截图已保存'
                })
            else:
                return jsonify({'success': False, 'error': '任务不存在'}), 404

    except Exception as e:
        print(f"[ERROR] 上传截图失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/get-screenshot/<task_id>', methods=['GET'])
def get_screenshot(task_id):
    """获取截图结果"""
    try:
        with screenshot_lock:
            task = screenshot_tasks.get(task_id)

        if not task:
            return jsonify({'success': False, 'error': '任务不存在'}), 404

        return jsonify({
            'success': True,
            'status': task['status'],
            'image_data': task.get('image_data')
        })

    except Exception as e:
        print(f"[ERROR] 获取截图失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500
    
    
@app.route('/dem-elevations', methods=['POST'])
def dem_elevations():
    """DEM高程查询接口 - 通过子进程调用dem_analysis环境"""
    import json
    import subprocess
    import traceback

    coordinates = []
    try:
        data = request.get_json()
        if not data or 'coordinates' not in data:
            return jsonify({'status': 'error', 'message': 'coordinates is required', 'elevations': []}), 400

        coordinates = data['coordinates']
        if not coordinates:
            return jsonify({'status': 'error', 'message': 'coordinates is empty', 'elevations': []}), 400

        # GCJ-02 → WGS-84 坐标转换（前端地图用高德GCJ-02，DEM用WGS-84）
        wgs84_coordinates = []
        for coord in coordinates:
            lng, lat = float(coord[0]), float(coord[1])
            wgs_lng, wgs_lat = _coord_converter.GCJ02_to_WGS84(lng, lat)
            wgs84_coordinates.append([wgs_lng, wgs_lat])
        print(f"[DEM] GCJ-02→WGS-84 转换: [{coordinates[0]}] → [{wgs84_coordinates[0]}]")
        coordinates = wgs84_coordinates

        # DEM文件路径和Python路径（本地配置）
        dem_path = data.get('dem_path', r'D:\NASA-DEM\NASA_DEM_WGS84_EGM96_CN_30.tif')
        dem_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'src', 'main', 'dem_service.py')

        print(f"[DEM] 查询 {len(coordinates)} 个点, dem_path={dem_path}")
        print(f"[DEM] dem_script={dem_script}, exists={os.path.exists(dem_script)}")

        # 查找dem_analysis环境的Python
        python_candidates = [
            r'D:\Anaconda\envs\dem_analysis\python.exe',
            os.path.expanduser('~/anaconda3/envs/dem_analysis/python.exe'),
            os.path.expanduser('~/miniconda3/envs/dem_analysis/python.exe'),
        ]
        python_path = None
        for p in python_candidates:
            if os.path.exists(p):
                python_path = p
                break

        if not python_path:
            print(f"[DEM] ERROR: dem_analysis环境未找到, 候选路径: {python_candidates}")
            return jsonify({'status': 'error', 'message': 'dem_analysis Python env not found', 'elevations': [0.0] * len(coordinates)})

        if not os.path.exists(dem_script):
            print(f"[DEM] ERROR: dem_service.py不存在: {dem_script}")
            return jsonify({'status': 'error', 'message': f'dem_service.py not found: {dem_script}', 'elevations': [0.0] * len(coordinates)})

        if not os.path.exists(dem_path):
            print(f"[DEM] ERROR: DEM文件不存在: {dem_path}")
            return jsonify({'status': 'error', 'message': f'DEM file not found: {dem_path}', 'elevations': [0.0] * len(coordinates)})

        print(f"[DEM] 使用Python: {python_path}")

        # 子进程调用
        input_json = json.dumps({'dem_path': dem_path, 'coordinates': coordinates})
        proc = subprocess.run(
            [python_path, dem_script],
            input=input_json,
            capture_output=True,
            text=True,
            timeout=15
        )

        if proc.returncode != 0:
            print(f"[DEM] 子进程错误 (exit={proc.returncode}): {proc.stderr}")
            return jsonify({'status': 'error', 'message': proc.stderr or f'Exit code: {proc.returncode}', 'elevations': [0.0] * len(coordinates)})

        print(f"[DEM] 子进程输出: {proc.stdout.strip()[:200]}")
        result = json.loads(proc.stdout.strip())
        return jsonify(result)

    except subprocess.TimeoutExpired:
        print(f"[DEM] 查询超时")
        return jsonify({'status': 'error', 'message': 'DEM query timeout', 'elevations': [0.0] * len(coordinates)})
    except Exception as e:
        print(f"[DEM] 异常: {e}")
        traceback.print_exc()
        return jsonify({'status': 'error', 'message': str(e), 'elevations': []}), 500


@app.route('/geocode', methods=['GET', 'POST'])
def geocode_place():
    """地名查询经纬度接口"""
    try:
        # 获取地名参数
        if request.method == 'GET':
            place_name = request.args.get('name', '').strip()
        else:
            data = request.get_json() or {}
            place_name = data.get('name', '').strip()

        if not place_name:
            return jsonify({'success': False, 'error': '请输入地名'}), 400

        print(f"[地名查询] 查询地名: {place_name}")

        results = []

        # 1. 优先使用高德API查询
        if amap_api and not amap_api.quota_exceeded:
            try:
                amap_results = amap_api.geocode(place_name)
                if amap_results:
                    for item in amap_results:
                        # 构建完整地址
                        address_parts = []
                        if item.get('province'):
                            address_parts.append(item['province'])
                        if item.get('city') and item['city'] != item.get('province'):
                            address_parts.append(item['city'])
                        if item.get('district'):
                            address_parts.append(item['district'])

                        full_address = ''.join(address_parts) if address_parts else place_name

                        results.append({
                            'name': place_name,
                            'fullAddress': full_address,
                            'lng': item['lng'],
                            'lat': item['lat'],
                            'source': 'amap'
                        })
                    print(f"[地名查询] 高德API找到 {len(results)} 个结果")
            except Exception as e:
                print(f"[地名查询] 高德API查询失败: {e}")

        # 2. 降级到MBTiles本地数据库
        if not results and mbtiles_conn:
            try:
                cursor = mbtiles_conn.cursor()
                cursor.execute("""
                    SELECT name, lng, lat, merge_name
                    FROM regions
                    WHERE name LIKE ?
                    LIMIT 10
                """, (f'%{place_name}%',))

                rows = cursor.fetchall()
                for row in rows:
                    results.append({
                        'name': row[0],
                        'fullAddress': row[3] if row[3] else row[0],
                        'lng': row[1],
                        'lat': row[2],
                        'source': 'mbtiles'
                    })
                print(f"[地名查询] MBTiles找到 {len(results)} 个结果")
            except Exception as e:
                print(f"[地名查询] MBTiles查询失败: {e}")

        if results:
            return jsonify({
                'success': True,
                'count': len(results),
                'results': results
            })
        else:
            return jsonify({
                'success': False,
                'error': f'未找到地名: {place_name}'
            }), 404

    except Exception as e:
        print(f"[ERROR] 地名查询失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500
    
    
    


def save_screenshot_to_file(task_id, image_data):
    """保存截图到文件"""
    try:
        # 解析Base64
        if image_data.startswith('data:image'):
            image_data = image_data.split(',')[1]

        # 解码
        image_bytes = base64.b64decode(image_data)

        # 保存路径
        output_dir = 'screenshots'
        os.makedirs(output_dir, exist_ok=True)
        output_path = os.path.join(output_dir, f'{task_id}.png')

        # 写入文件
        with open(output_path, 'wb') as f:
            f.write(image_bytes)

        print(f'[截图保存] {output_path}')
    except Exception as e:
        print(f'[ERROR] 保存截图失败: {e}')

if __name__ == '__main__':
    # ========================================
    # 初始化多API管理器（高德+百度+腾讯并行查询）
    # ========================================
    amap_key = os.getenv('AMAP_API_KEY')
    baidu_key = os.getenv('BAIDU_MAP_API_KEY')
    tencent_key = os.getenv('TENCENT_MAP_API_KEY')
    
    # 检查是否启用多API模式
    multi_api_enabled = config.get('multi_api.enabled', False)
    
    if multi_api_enabled and (amap_key or baidu_key or tencent_key):
        # 初始化多API管理器
        multi_api_manager = init_multi_map_api(
            amap_key=amap_key,
            baidu_key=baidu_key,
            tencent_key=tencent_key
        )
        print(f"[OK] 多API管理器已初始化")
        
        # 打印API状态
        for name, status in multi_api_manager.get_all_status().items():
            key_preview = "****" + (amap_key[-4:] if name == 'amap' and amap_key else 
                                    baidu_key[-4:] if name == 'baidu' and baidu_key else
                                    tencent_key[-4:] if name == 'tencent' and tencent_key else '????')
            print(f"  - {name}: {key_preview} (配额: {status['daily_quota']})")
    else:
        # 向后兼容：使用单个高德API
        if amap_key:
            amap_api = AmapPlaceAPI(amap_key)
            print(f"[OK] 高德API已初始化（单API模式）: {amap_key[:8]}...")
        else:
            print(f"[WARN] 未配置任何API密钥，将仅使用MBTiles")

    # 初始化MBTiles
    init_mbtiles()

    # 初始化OCR处理器(启动时加载一次)
    init_ocr()

    # 初始化U-Net服务(可选)
    init_unet()

    print("=" * 60)
    print("OCR服务 v3.1 (多API并行查询版)")
    if multi_api_enabled and multi_api_manager:
        api_count = len(multi_api_manager.apis)
        print(f"数据源: 多API并行({api_count}个) + MBTiles降级")
        print(f"API: " + ", ".join(multi_api_manager.apis.keys()))
    else:
        print(f"数据源: 高德API (优先) + MBTiles (备用)")
    if unet_service:
        print(f"U-Net模型: {UNET_MODEL_PATH}")
        print("模式: HSV (默认) + U-Net (可选)")
    else:
        print("模式: HSV (仅)")
    print("端口: 5000")
    print("=" * 60)

    app.run(host='0.0.0.0', port=5000, debug=False)

