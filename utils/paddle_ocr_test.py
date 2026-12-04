# -*- coding: utf-8 -*-
"""
PaddleOCR 稳定版本
使用传统API格式，最大兼容性
"""

from rapidocr_onnxruntime import RapidOCR
import numpy as np
from PIL import Image
from typing import List, Dict, Union, Tuple
import sys
import io
import cv2

# 修复Windows控制台GBK编码问题
# 设置stdout为UTF-8编码，遇到无法编码的字符用?替代
if sys.platform == 'win32':
    try:
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    except Exception:
        pass  # 某些环境可能不支持，忽略错误

sys.path.append(r"./utils")
from edge_sharpening import sharpen_image
from collections import defaultdict
import jionlp as jio


def remove_outliers(points: List[Tuple[int, int]], sigma: float = 3) -> List[Tuple[int, int]]:
    """
    使用3σ法则去除离群值
    """
    points_array = np.array(points)
    mean_x = np.mean(points_array[:, 0])
    mean_y = np.mean(points_array[:, 1])
    std_x = np.std(points_array[:, 0])
    std_y = np.std(points_array[:, 1])
    z_scores_x = np.abs((points_array[:, 0] - mean_x) / std_x)
    z_scores_y = np.abs((points_array[:, 1] - mean_y) / std_y)
    valid_indices = (z_scores_x < sigma) & (z_scores_y < sigma)
    filtered_points = list(map(tuple, points_array[valid_indices]))
    return filtered_points


class PaddleOCRProcessor:
    def __init__(self):
        """初始化PaddleOCR - v3.8.10优化：降低检测阈值以适应地图图片"""
        try:
            # [v3.8.10] 地图OCR优化：降低检测阈值，适应地图图片特点（字体小、颜色淡、对比度低）
            self.ocr = RapidOCR(
                det_db_thresh=0.1,
                det_db_box_thresh=0.3,
                det_db_unclip_ratio=2.0,
                det_limit_side_len=99999,
                det_limit_type="max",
                use_dilation=True,
            )
            print("[OK] RapidOCR初始化成功 (ONNX Runtime推理, 无AVX-512限制)")
        except Exception as e:
            print(f"[WARN] RapidOCR初始化失败: {e}")
            self.ocr = RapidOCR()

    def process_image(self,
                     image: Union[np.ndarray, Image.Image],
                     use_sharpen: bool = False,
                     confidence_threshold: float = 0.75
                     ) -> List[Dict]:
        """
        处理图像并返回OCR结果 - 使用传统PaddleOCR格式
        """
        # 转换图像格式
        if isinstance(image, Image.Image):
            if image.mode != 'RGB':
                if image.mode == 'RGBA':
                    bg = Image.new('RGB', image.size, (255, 255, 255))
                    bg.paste(image, mask=image.split()[3])
                    image = bg
                else:
                    image = image.convert('RGB')
            # 转numpy
            image = np.array(image, dtype=np.uint8)
        elif isinstance(image, np.ndarray):
            # 确保uint8类型
            if image.dtype != np.uint8:
                image = image.astype(np.uint8)
            # 关键修复: 处理4通道RGBA图像，转换为3通道RGB
            # PaddleOCR无法处理4通道图像，会报"could not execute a primitive"错误
            if len(image.shape) == 3 and image.shape[2] == 4:
                print(f"[OCR] 检测到4通道RGBA图像(shape={image.shape})，转换为RGB...")
                # 使用OpenCV转换 RGBA -> RGB
                image = cv2.cvtColor(image, cv2.COLOR_RGBA2RGB)
                print(f"[OCR] RGBA->RGB转换完成，新形状: {image.shape}")
        else:
            raise ValueError(f"不支持的图像类型: {type(image)}")

        # 禁用图片尺寸限制，保持原始分辨率以检测大文本
        # 注释掉原来的缩放逻辑
        h, w = image.shape[:2]

        # 验证图片有效性
        if h < 10 or w < 10:
            print(f"[ERROR] 图片尺寸过小: {w}x{h}")
            return results

        print(f"[OCR] 处理图片尺寸: {w}x{h} (保持原始分辨率)")

        # 确保图片是连续内存
        if not image.flags['C_CONTIGUOUS']:
            image = np.ascontiguousarray(image)

        results = []

        # 处理原图 - 使用传统PaddleOCR API
        try:
            # 调用OCR - RapidOCR返回 (result, elapse)
            ocr_result, _ = self.ocr(image)

            if ocr_result is None:
                print(f"[OCR] 识别结果为空")
                return results

            # RapidOCR直接返回扁平列表，格式: [[box, text, score], ...]
            first_page = ocr_result

            # 输出检测框总数
            total_boxes = len(first_page)
            print(f"[OCR DEBUG] 检测到 {total_boxes} 个文本框")

            # 收集所有检测框信息用于分析
            all_boxes_info = []

            # 遍历识别的每一行文本
            for idx, line in enumerate(first_page, 1):
                if line is None:
                    continue

                try:
                    # RapidOCR格式: [box, text, score]
                    if isinstance(line, (list, tuple)) and len(line) >= 3:
                        box = line[0]
                        text = str(line[1])
                        score = float(line[2])

                        # 计算文本框大小（用于优先级判断）
                        box_area = 0
                        box_width = 0
                        box_height = 0
                        if box and len(box) == 4:
                            # box: [[x1,y1], [x2,y2], [x3,y3], [x4,y4]]
                            box_array = np.array(box)
                            box_width = np.max(box_array[:, 0]) - np.min(box_array[:, 0])
                            box_height = np.max(box_array[:, 1]) - np.min(box_array[:, 1])
                            box_area = box_width * box_height

                        # 收集所有检测框信息（包括低置信度的）
                        all_boxes_info.append({
                            'text': text,
                            'confidence': score,
                            'box_area': box_area,
                            'box_width': box_width,
                            'box_height': box_height,
                            'box_coords': box
                        })

                        if score >= confidence_threshold:
                            results.append({
                                'text': text,
                                'confidence': score,
                                'box': box,
                                'box_area': box_area,
                                'box_width': box_width,
                                'box_height': box_height,
                                'is_sharpened': False
                            })
                except Exception as line_error:
                    print(f"[WARN] 处理单行结果失败: {line_error}")
                    continue

            # 按面积排序所有检测框，输出详细信息
            all_boxes_info.sort(key=lambda x: x['box_area'], reverse=True)

            print(f"\n{'='*80}")
            print(f"[OCR 完整检测框分析] 共 {len(all_boxes_info)} 个检测框")
            print(f"{'='*80}")

            # 输出前30个最大的文本框（关键：查看是否包含"常州"、"无锡"）
            print(f"\n[前30个最大文本框]:")
            for idx, box_info in enumerate(all_boxes_info[:30], 1):
                text_display = box_info['text'][:20] if len(box_info['text']) > 20 else box_info['text']
                print(f"{idx:2d}. {text_display} | "
                      f"conf:{box_info['confidence']:.3f} | "
                      f"area:{box_info['box_area']:8.0f}px | "
                      f"size:{box_info['box_width']:.0f}x{box_info['box_height']:.0f}")

            # 单独检查是否包含"常州"或"无锡"
            target_texts = ['常州', '无锡', '常', '州', '无', '锡']
            found_targets = [box for box in all_boxes_info if any(t in box['text'] for t in target_texts)]

            if found_targets:
                print(f"\n[关键发现] 找到包含目标文字的检测框 ({len(found_targets)} 个):")
                for idx, box_info in enumerate(found_targets, 1):
                    print(f"{idx}. 文本: {box_info['text']:20s} | "
                          f"置信度: {box_info['confidence']:.3f} | "
                          f"面积: {box_info['box_area']:8.0f}px² | "
                          f"面积排名: {all_boxes_info.index(box_info) + 1}/{len(all_boxes_info)}")
            else:
                print(f"\n[关键发现] 未找到包含 '常州' 或 '无锡' 的检测框！")
                print(f"[分析] 这说明PaddleOCR在检测阶段就漏掉了大文本城市名")

            # 统计置信度分布
            high_conf = sum(1 for b in all_boxes_info if b['confidence'] >= 0.9)
            mid_conf = sum(1 for b in all_boxes_info if 0.75 <= b['confidence'] < 0.9)
            low_conf = sum(1 for b in all_boxes_info if b['confidence'] < 0.75)

            print(f"\n[置信度分布]:")
            print(f"  高置信度 (>=0.90): {high_conf} 个")
            print(f"  中置信度 (0.75-0.89): {mid_conf} 个")
            print(f"  低置信度 (<0.75): {low_conf} 个")

            print(f"{'='*80}\n")

            print(f"[OCR] 识别到 {len(results)} 个高置信度候选 (阈值>={confidence_threshold})")

        except RuntimeError as e:
            error_str = str(e)
            print(f"[ERROR] OCR识别失败(RuntimeError): {e}")
            import traceback
            traceback.print_exc()
            if "could not execute a primitive" in error_str or "Unknown exception" in error_str:
                raise
            return results
        except Exception as e:
            print(f"[ERROR] OCR其他异常: {e}")
            import traceback
            traceback.print_exc()
            return results

        return results

    def process_image_multiscale(self,
                                  image: Union[np.ndarray, Image.Image],
                                  use_sharpen: bool = False,
                                  confidence_threshold: float = 0.75,
                                  scales: List[float] = None
                                  ) -> List[Dict]:
        """
        [v3.8.18] 多尺度OCR检测 - 在多个缩放尺度下做OCR，合并去重结果

        原理：不同尺度下PaddleOCR检测到的文字不同
        - 原图：适合正常大小文字
        - 放大1.5倍：适合小文字（地图上的乡镇名）
        - 缩小0.7倍：适合大文字（省市名）

        Args:
            image: 输入图像
            use_sharpen: 是否锐化
            confidence_threshold: 置信度阈值
            scales: 缩放比例列表，默认[1.0, 1.5, 0.7]

        Returns:
            合并去重后的OCR结果列表
        """
        if scales is None:
            scales = [1.0, 1.5, 0.7]

        # 转换图像格式为numpy数组
        if isinstance(image, Image.Image):
            if image.mode != 'RGB':
                if image.mode == 'RGBA':
                    bg = Image.new('RGB', image.size, (255, 255, 255))
                    bg.paste(image, mask=image.split()[3])
                    image = bg
                else:
                    image = image.convert('RGB')
            image_array = np.array(image, dtype=np.uint8)
        else:
            image_array = image.copy()
            if image_array.dtype != np.uint8:
                image_array = image_array.astype(np.uint8)
            if len(image_array.shape) == 3 and image_array.shape[2] == 4:
                image_array = cv2.cvtColor(image_array, cv2.COLOR_RGBA2RGB)

        h, w = image_array.shape[:2]
        print(f"[多尺度OCR] 原图尺寸: {w}x{h}, 缩放尺度: {scales}")

        all_results = []
        seen_texts = set()  # 用于去重

        for scale in scales:
            print(f"\n[多尺度OCR] === 处理尺度 {scale}x ===")

            if scale == 1.0:
                # 原图直接处理
                scaled_image = image_array
            else:
                # 缩放图像
                new_w = int(w * scale)
                new_h = int(h * scale)
                # 限制最大尺寸，避免内存爆炸
                max_size = 4000
                if new_w > max_size or new_h > max_size:
                    ratio = max_size / max(new_w, new_h)
                    new_w = int(new_w * ratio)
                    new_h = int(new_h * ratio)
                    print(f"[多尺度OCR] 尺寸超限，调整为: {new_w}x{new_h}")

                scaled_image = cv2.resize(image_array, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
                print(f"[多尺度OCR] 缩放后尺寸: {new_w}x{new_h}")

            # 确保内存连续
            if not scaled_image.flags['C_CONTIGUOUS']:
                scaled_image = np.ascontiguousarray(scaled_image)

            # 调用单尺度OCR
            try:
                scale_results = self.process_image(
                    scaled_image,
                    use_sharpen=use_sharpen,
                    confidence_threshold=confidence_threshold
                )

                print(f"[多尺度OCR] 尺度{scale}x 识别到 {len(scale_results)} 个文本")

                # 合并结果，去重
                for result in scale_results:
                    text = result.get('text', '').strip()
                    if text and text not in seen_texts:
                        # 如果不是原图，需要把box坐标缩放回原图尺寸
                        if scale != 1.0 and result.get('box'):
                            original_box = []
                            for pt in result['box']:
                                original_box.append([pt[0] / scale, pt[1] / scale])
                            result['box'] = original_box
                            # 同时缩放box相关的尺寸信息
                            if 'box_width' in result:
                                result['box_width'] = result['box_width'] / scale
                            if 'box_height' in result:
                                result['box_height'] = result['box_height'] / scale
                            if 'box_area' in result:
                                result['box_area'] = result['box_area'] / (scale * scale)

                        result['scale'] = scale  # 记录来自哪个尺度
                        all_results.append(result)
                        seen_texts.add(text)
                        print(f"[多尺度OCR]   [新] {text} (尺度{scale}x)")
                    elif text in seen_texts:
                        print(f"[多尺度OCR]   [重复跳过] {text}")

            except Exception as e:
                print(f"[多尺度OCR] 尺度{scale}x 处理失败: {e}")
                continue

        print(f"\n[多尺度OCR] === 汇总 ===")
        print(f"[多尺度OCR] 总计识别到 {len(all_results)} 个不重复文本")

        # 按置信度排序
        all_results.sort(key=lambda x: x.get('confidence', 0), reverse=True)

        return all_results


def clean_location_text(text: str) -> str:
    """清理文本，只保留地名"""
    text = text.strip()
    text = ''.join([char for char in text if '\u4e00' <= char <= '\u9fff'])
    return text


def process_ocr(image: Union[np.ndarray, Image.Image],
                use_sharpen: bool = False,
                confidence_threshold: float = 0.75
                ) -> List[str]:
    """处理图像并返回清理后的地名列表"""
    processor = PaddleOCRProcessor()
    results = processor.process_image(image, use_sharpen, confidence_threshold)

    location_names = []
    for result in results:
        cleaned_text = clean_location_text(result['text'])
        if cleaned_text:
            location_names.append(cleaned_text)

    return list(set(location_names))


def get_location(image):
    """从图片中提取地名并返回经纬度"""
    location_names = process_ocr(image, use_sharpen=False, confidence_threshold=0.75)
    from search_loc_name import search_district_fuzzy

    print("正在连接MongoDB...")
    from pymongo import MongoClient
    client = MongoClient('mongodb://localhost:27017/')
    print("识别到的地名：")
    data = []
    province = defaultdict(int)
    from tqdm import tqdm

    for i, name in tqdm(enumerate(sorted(location_names)), desc="正在处理地名", total=len(location_names)):
        if len(name) <= 1:
            continue
        parse_name = jio.parse_location(name)
        if parse_name['county'] is not None:
            results = search_district_fuzzy(parse_name['county'], client)
        elif parse_name['orig_location'] is not None:
            results = search_district_fuzzy(parse_name['orig_location'], client)
        else:
            try:
                results = search_district_fuzzy(name, client)
            except Exception as e:
                print(f"发生错误: {str(e)}")
                continue
        if results is not None:
            for doc in results:
                doc.pop('_id', None)
                data.append(doc)
                province[jio.parse_location(doc['mergeName'])['province']] += 1

    max_province = max(province, key=province.get)
    filtered_data = list(filter(lambda x: jio.parse_location(x['mergeName'])['province'] == max_province, data))
    lnglats = [(d['lng'], d['lat']) for d in filtered_data]
    data_lnglat = np.array(remove_outliers(lnglats))
    map_lng, map_lat = np.mean(data_lnglat[:, 0]), np.mean(data_lnglat[:, 1])
    return map_lng, map_lat


if __name__ == "__main__":
    # 测试代码
    image_path = r"E:\project\map\utils\image1.png"
    test_image = Image.open(image_path)

    map_lng, map_lat = get_location(test_image)
    print(map_lng, map_lat)

    if 'client' in locals():
        client.close()
        print("\nMongoDB连接已关闭")
