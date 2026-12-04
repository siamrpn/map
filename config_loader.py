#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
配置文件加载器
支持从config.yml读取配置，并提供默认值
"""

import yaml
import os
from typing import Any, Dict


class Config:
    """配置管理类"""

    def __init__(self, config_path: str = "config.yml"):
        """
        初始化配置

        Args:
            config_path: 配置文件路径
        """
        self.config_path = config_path
        self._config = self._load_config()

    def _load_config(self) -> Dict:
        """加载配置文件"""
        if not os.path.exists(self.config_path):
            print(f"[WARN] 配置文件 {self.config_path} 不存在，使用默认配置")
            return self._get_default_config()

        try:
            with open(self.config_path, 'r', encoding='utf-8') as f:
                config = yaml.safe_load(f)
                print(f"[INFO] 已加载配置文件: {self.config_path}")
                return config or {}
        except Exception as e:
            print(f"[ERROR] 加载配置文件失败: {e}，使用默认配置")
            return self._get_default_config()

    def _get_default_config(self) -> Dict:
        """获取默认配置"""
        return {
            'ocr': {
                'paddle_threshold': 0.75,
                'easy_threshold': 0.3,
                'endpoint_radius_ratio': 0.12,
                'endpoint_radius_min': 100,
                'endpoint_radius_max': 300,
                'endpoint_detection_method': 'farthest',
                # 路径采样OCR配置
                'path_sampling_enabled': True,
                'path_sampling_interval': 120,
                'path_distance_threshold': 60,
                'sample_point_radius_ratio': 0.15
            },
            'amap': {
                'daily_quota': 5000000,
                'timeout': 10,
                'enabled': True,
                'cache_size': {
                    'geocode': 500,
                    'regeo': 1000,
                    'search_around': 500,
                    'district': 200
                }
            },
            'services': {
                'ocr_port': 5000,
                'tile_port': 8001,
                'frontend_port': 8000
            },
            'mbtiles': {
                'path': 'china_map.mbtiles',
                'timeout': 30
            },
            'unet': {
                'enabled': False,
                'model_path': 'models/best_model_20251010_213120.h5'
            },
            'logging': {
                'level': 'INFO',
                'format': '[%(asctime)s] [%(levelname)s] %(message)s',
                'date_format': '%Y-%m-%d %H:%M:%S',
                'file': ''
            },
            'performance': {
                'enabled': False,
                'report_path': 'performance_report.json',
                'print_metrics': False
            },
            'debug': {
                'save_debug_images': True,
                'debug_image_dir': '.',
                'verbose': True
            }
        }

    def get(self, key: str, default: Any = None) -> Any:
        """
        获取配置值（支持点号分隔的多级key）

        Args:
            key: 配置键，支持 "section.subsection.key" 格式
            default: 默认值

        Returns:
            配置值

        Example:
            config.get('ocr.paddle_threshold')  # 返回 0.75
            config.get('amap.daily_quota')      # 返回 5000000
        """
        keys = key.split('.')
        value = self._config

        for k in keys:
            if isinstance(value, dict) and k in value:
                value = value[k]
            else:
                return default

        return value

    def get_section(self, section: str) -> Dict:
        """
        获取整个配置段

        Args:
            section: 配置段名称

        Returns:
            配置字典
        """
        return self._config.get(section, {})

    def reload(self):
        """重新加载配置文件"""
        self._config = self._load_config()
        print("[INFO] 配置已重新加载")


# 全局配置实例
_config_instance = None


def get_config(config_path: str = "config.yml") -> Config:
    """
    获取全局配置实例（单例模式）

    Args:
        config_path: 配置文件路径

    Returns:
        Config实例
    """
    global _config_instance
    if _config_instance is None:
        _config_instance = Config(config_path)
    return _config_instance


# 测试代码
if __name__ == "__main__":
    config = get_config()

    print("\n=== OCR配置 ===")
    print(f"PaddleOCR阈值: {config.get('ocr.paddle_threshold')}")
    print(f"端点半径比例: {config.get('ocr.endpoint_radius_ratio')}")

    print("\n=== 高德API配置 ===")
    print(f"每日配额: {config.get('amap.daily_quota')}")
    print(f"超时时间: {config.get('amap.timeout')}秒")
    print(f"是否启用: {config.get('amap.enabled')}")

    print("\n=== 服务端口配置 ===")
    print(f"OCR服务端口: {config.get('services.ocr_port')}")
    print(f"瓦片服务端口: {config.get('services.tile_port')}")
    print(f"前端服务端口: {config.get('services.frontend_port')}")

    print("\n=== 完整OCR配置段 ===")
    ocr_config = config.get_section('ocr')
    for key, value in ocr_config.items():
        print(f"  {key}: {value}")
