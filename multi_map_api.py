#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
多地图API并行查询系统 (Multi-Map API Parallel Query System)

支持高德、百度、腾讯三大地图API并行查询，智能合并结果取最优。

核心功能:
1. 并行查询: 同时请求多个API，提高查询速度
2. 智能合并: 根据置信度评分选择最优结果
3. 自动降级: 单个API失败不影响整体，自动使用其他API结果
4. 配额管理: 独立管理每个API的配额和限流状态

作者: Claude Code (老王出品)
版本: 3.8.4
最后更新: 2025-12-01

v3.8.4更新:
- 添加API熔断器机制：连续失败3次自动禁用，60秒后尝试恢复
- 降低超时时间：高德5s、百度3s、腾讯5s
- 调整API权重：高德(1.0) > 百度(0.85) > 腾讯(0.7)

v3.8.5更新:
- 根据实测准确性大幅调整权重：高德(1.0) > 百度(0.6) > 腾讯(0.4)
- 实测8个地标：高德avg 313m、百度偶发7.9km偏差、腾讯37%失败率
- 百度API的SSL错误、超时、连接错误都会触发熔断
"""

import requests
import time
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import List, Dict, Optional, Tuple
from functools import lru_cache
from dataclasses import dataclass
from enum import Enum
import sys
import os

# [v3.8.17] 添加坐标转换工具
sys.path.append(os.path.join(os.path.dirname(__file__), 'The_project_to_be_transplanted/utils'))
from CoordTransform import LngLatTransfer


class APIProvider(Enum):
    """API提供商枚举"""
    AMAP = "amap"      # 高德地图
    BAIDU = "baidu"    # 百度地图
    TENCENT = "tencent"  # 腾讯地图


@dataclass
class GeoResult:
    """地理编码结果数据类"""
    name: str           # 地名
    lng: float          # 经度
    lat: float          # 纬度
    province: str       # 省份
    city: str           # 城市
    district: str       # 区县
    merge_name: str     # 完整地名（省市区）
    source: str         # 数据来源（amap/baidu/tencent）
    confidence: float   # 置信度评分 (0-100)
    raw_data: dict      # 原始API返回数据


# [v3.8.17] 创建全局坐标转换器实例
# 用于GCJ-02（火星坐标）→ WGS-84（GPS坐标）转换
_coord_converter = LngLatTransfer()


class APICircuitBreaker:
    """[v3.8.4] API熔断器 - 连续失败N次后暂时禁用该API

    原理：检测到连续失败后，暂停该API一段时间，避免无谓等待
    """
    def __init__(self, failure_threshold: int = 3, recovery_timeout: int = 60):
        self.failure_threshold = failure_threshold  # 连续失败多少次触发熔断
        self.recovery_timeout = recovery_timeout    # 熔断后多久尝试恢复（秒）
        self.failure_count = 0
        self.last_failure_time = None
        self.is_open = False  # True表示熔断中（不可用）
        self._lock = threading.Lock()

    def record_success(self):
        """记录成功，重置计数"""
        with self._lock:
            self.failure_count = 0
            self.is_open = False

    def record_failure(self, api_name: str = "API"):
        """记录失败，可能触发熔断"""
        with self._lock:
            self.failure_count += 1
            self.last_failure_time = time.time()
            if self.failure_count >= self.failure_threshold and not self.is_open:
                self.is_open = True
                print(f"[{api_name}] 熔断器触发！连续失败{self.failure_count}次，暂停{self.recovery_timeout}秒")

    def is_available(self, api_name: str = "API") -> bool:
        """检查API是否可用"""
        if not self.is_open:
            return True
        # 检查是否到了恢复时间
        with self._lock:
            if self.last_failure_time and time.time() - self.last_failure_time > self.recovery_timeout:
                print(f"[{api_name}] 熔断器恢复，尝试重新连接...")
                self.is_open = False
                self.failure_count = 0
                return True
        return False


class BaseMapAPI:
    """地图API基类 - 定义通用接口"""

    def __init__(self, api_key: str, provider: APIProvider, daily_quota: int = 5000):
        self.api_key = api_key
        self.provider = provider
        self.daily_quota = daily_quota
        self.request_count = 0
        self.quota_exceeded = False
        self.quota_reset_time = time.time() + 86400
        self.last_error = None
        self._lock = threading.Lock()
        # [v3.8.4] 添加熔断器
        self.circuit_breaker = APICircuitBreaker(failure_threshold=3, recovery_timeout=60)

    def _check_quota(self) -> bool:
        """检查配额状态"""
        current_time = time.time()

        # 检查是否需要重置配额
        if current_time >= self.quota_reset_time:
            with self._lock:
                self.request_count = 0
                self.quota_exceeded = False
                self.quota_reset_time = current_time + 86400
            print(f"[{self.provider.value}] 配额已重置")

        # 检查是否超限
        if self.quota_exceeded or self.request_count >= self.daily_quota:
            self.quota_exceeded = True
            return False

        return True

    def _increment_count(self):
        """增加请求计数（线程安全）"""
        with self._lock:
            self.request_count += 1

    def geocode(self, address: str) -> List[GeoResult]:
        """地理编码接口 - 子类必须实现"""
        raise NotImplementedError

    def get_status(self) -> dict:
        """获取API状态"""
        return {
            'provider': self.provider.value,
            'request_count': self.request_count,
            'daily_quota': self.daily_quota,
            'quota_exceeded': self.quota_exceeded,
            'last_error': self.last_error,
            'circuit_breaker_open': self.circuit_breaker.is_open  # [v3.8.4]
        }


class AmapAPI(BaseMapAPI):
    """高德地图API实现"""

    def __init__(self, api_key: str, daily_quota: int = 5000):
        super().__init__(api_key, APIProvider.AMAP, daily_quota)
        self.base_url = "https://restapi.amap.com/v3/geocode/geo"

    @lru_cache(maxsize=500)
    def geocode(self, address: str) -> List[GeoResult]:
        """高德地理编码"""
        if not self._check_quota():
            return []

        try:
            self._increment_count()

            params = {
                'key': self.api_key,
                'address': address,
                'output': 'json'
            }

            response = requests.get(self.base_url, params=params, timeout=5)  # [v3.8.4] 降低到5秒
            data = response.json()

            if data.get('status') != '1':
                error_msg = data.get('info', 'Unknown error')
                self.last_error = error_msg
                # QPS限制是临时的，不标记配额耗尽
                print(f"[高德API] 错误: {error_msg}")
                return []

            results = []
            for geocode in data.get('geocodes', []):
                location = geocode.get('location', '')
                if location and ',' in location:
                    lng, lat = location.split(',')
                    # [v3.8.17] 坐标转换：GCJ-02（火星坐标）→ WGS-84（GPS坐标）
                    lng, lat = _coord_converter.GCJ02_to_WGS84(float(lng), float(lat))

                    # 构建完整地名
                    province = geocode.get('province', '') or ''
                    city = geocode.get('city', '') or ''
                    district = geocode.get('district', '') or ''

                    # 处理直辖市情况
                    if city == province or not city:
                        city = province

                    merge_parts = []
                    if province:
                        merge_parts.append(province)
                    if city and city != province:
                        merge_parts.append(city)
                    if district:
                        merge_parts.append(district)
                    merge_name = ''.join(merge_parts)

                    results.append(GeoResult(
                        name=geocode.get('formatted_address', address),
                        lng=lng,  # [v3.8.17] 已在上方转换为WGS-84并转为float
                        lat=lat,
                        province=province,
                        city=city,
                        district=district,
                        merge_name=merge_name or address,
                        source='amap',
                        confidence=0,  # 稍后计算
                        raw_data=geocode
                    ))

            return results

        except Exception as e:
            self.last_error = str(e)
            print(f"[高德API] 请求异常: {e}")
            return []


class BaiduAPI(BaseMapAPI):
    """百度地图API实现"""

    def __init__(self, api_key: str, daily_quota: int = 5000):
        super().__init__(api_key, APIProvider.BAIDU, daily_quota)
        self.base_url = "https://api.map.baidu.com/geocoding/v3/"

    @lru_cache(maxsize=500)
    def geocode(self, address: str) -> List[GeoResult]:
        """百度地理编码"""
        if not self._check_quota():
            return []

        # [v3.8.4] 检查熔断器状态
        if not self.circuit_breaker.is_available("百度API"):
            return []

        try:
            self._increment_count()

            params = {
                'ak': self.api_key,
                'address': address,
                'output': 'json',
                'ret_coordtype': 'gcj02ll'  # 返回国测局坐标（和高德一致）
            }

            response = requests.get(self.base_url, params=params, timeout=3)  # [v3.8.4] 降低到3秒
            data = response.json()

            if data.get('status') != 0:
                error_msg = data.get('message', f"错误码: {data.get('status')}")
                self.last_error = error_msg
                # QPS限制是临时的，不标记配额耗尽
                print(f"[百度API] 错误: {error_msg}")
                return []

            result_data = data.get('result', {})
            location = result_data.get('location', {})

            if not location:
                return []

            lng = location.get('lng', 0)
            lat = location.get('lat', 0)
            # [v3.8.17] 坐标转换：GCJ-02（火星坐标）→ WGS-84（GPS坐标）
            # 百度API已配置返回gcj02ll格式（第257行）
            lng, lat = _coord_converter.GCJ02_to_WGS84(lng, lat)

            # 百度地理编码返回的信息较少，需要用逆地理编码补充
            # 这里简化处理，只返回基本信息
            results = [GeoResult(
                name=address,
                lng=lng,
                lat=lat,
                province='',  # 百度正向地理编码不返回行政区划
                city='',
                district='',
                merge_name=address,
                source='baidu',
                confidence=0,
                raw_data=result_data
            )]

            return results

        except requests.exceptions.SSLError as e:
            # [v3.8.4] SSL错误触发熔断
            self.last_error = f"SSL错误: {e}"
            print(f"[百度API] SSL错误: {e}")
            self.circuit_breaker.record_failure("百度API")
            return []
        except requests.exceptions.Timeout as e:
            # [v3.8.4] 超时错误触发熔断
            self.last_error = f"超时: {e}"
            print(f"[百度API] 请求超时")
            self.circuit_breaker.record_failure("百度API")
            return []
        except requests.exceptions.ConnectionError as e:
            # [v3.8.4] 连接错误触发熔断
            self.last_error = f"连接错误: {e}"
            print(f"[百度API] 连接错误: {e}")
            self.circuit_breaker.record_failure("百度API")
            return []
        except Exception as e:
            self.last_error = str(e)
            print(f"[百度API] 请求异常: {e}")
            self.circuit_breaker.record_failure("百度API")  # [v3.8.4]
            return []


class TencentAPI(BaseMapAPI):
    """腾讯地图API实现"""

    def __init__(self, api_key: str, daily_quota: int = 10000):
        super().__init__(api_key, APIProvider.TENCENT, daily_quota)
        self.base_url = "https://apis.map.qq.com/ws/geocoder/v1/"

    @lru_cache(maxsize=500)
    def geocode(self, address: str) -> List[GeoResult]:
        """腾讯地理编码"""
        if not self._check_quota():
            return []

        # [v3.8.4] 检查熔断器状态
        if not self.circuit_breaker.is_available("腾讯API"):
            return []

        try:
            self._increment_count()

            params = {
                'key': self.api_key,
                'address': address,
                'output': 'json'
            }

            response = requests.get(self.base_url, params=params, timeout=5)  # [v3.8.4] 降低到5秒
            data = response.json()

            if data.get('status') != 0:
                error_msg = data.get('message', f"错误码: {data.get('status')}")
                self.last_error = error_msg
                # QPS限制是临时的，不标记配额耗尽
                print(f"[腾讯API] 错误: {error_msg}")
                return []

            result_data = data.get('result', {})
            location = result_data.get('location', {})
            address_components = result_data.get('address_components', {})

            if not location:
                return []

            lng = location.get('lng', 0)
            lat = location.get('lat', 0)
            # [v3.8.17] 坐标转换：GCJ-02（火星坐标）→ WGS-84（GPS坐标）
            lng, lat = _coord_converter.GCJ02_to_WGS84(lng, lat)

            province = address_components.get('province', '') or ''
            city = address_components.get('city', '') or ''
            district = address_components.get('district', '') or ''

            # 处理直辖市
            if city == province or not city:
                city = province

            merge_parts = []
            if province:
                merge_parts.append(province)
            if city and city != province:
                merge_parts.append(city)
            if district:
                merge_parts.append(district)
            merge_name = ''.join(merge_parts)

            results = [GeoResult(
                name=result_data.get('title', address),
                lng=lng,
                lat=lat,
                province=province,
                city=city,
                district=district,
                merge_name=merge_name or address,
                source='tencent',
                confidence=0,
                raw_data=result_data
            )]

            return results

        except requests.exceptions.Timeout as e:
            # [v3.8.4] 超时错误触发熔断
            self.last_error = f"超时: {e}"
            print(f"[腾讯API] 请求超时")
            self.circuit_breaker.record_failure("腾讯API")
            return []
        except requests.exceptions.ConnectionError as e:
            # [v3.8.4] 连接错误触发熔断
            self.last_error = f"连接错误: {e}"
            print(f"[腾讯API] 连接错误: {e}")
            self.circuit_breaker.record_failure("腾讯API")
            return []
        except Exception as e:
            self.last_error = str(e)
            print(f"[腾讯API] 请求异常: {e}")
            self.circuit_breaker.record_failure("腾讯API")  # [v3.8.4]
            return []


class MultiMapAPIManager:
    """
    多地图API管理器

    并行查询多个API，智能合并结果选择最优
    """

    def __init__(self):
        self.apis: Dict[str, BaseMapAPI] = {}
        # [v3.8.5] 根据实测准确性调整API权重
        # 测试结论：高德最准(avg 313m) > 百度偶发严重错误(天安门偏7.9km) > 腾讯37%失败率
        self.api_weights = {
            'amap': 1.0,      # 高德权重最高（成功率100%，精度最优）
            'baidu': 0.6,     # 百度降权（偶发严重定位错误，level=门址导致偏差）
            'tencent': 0.4    # 腾讯最低（成功率仅63%，鉴权失败频繁）
        }
        self.executor = ThreadPoolExecutor(max_workers=3)

    def add_api(self, provider: str, api_key: str, daily_quota: int = 5000):
        """
        添加API提供商

        Args:
            provider: 'amap', 'baidu', 或 'tencent'
            api_key: API密钥
            daily_quota: 每日配额
        """
        provider = provider.lower()

        if provider == 'amap':
            self.apis['amap'] = AmapAPI(api_key, daily_quota)
        elif provider == 'baidu':
            self.apis['baidu'] = BaiduAPI(api_key, daily_quota)
        elif provider == 'tencent':
            self.apis['tencent'] = TencentAPI(api_key, daily_quota)
        else:
            print(f"[WARN] 不支持的API提供商: {provider}")
            return

        print(f"[MultiAPI] 已添加 {provider} API (配额: {daily_quota})")

    def _calculate_confidence(self, result: GeoResult, query_name: str) -> float:
        """
        计算结果置信度评分 (0-100)

        评分因素:
        1. 名称匹配度 (0-30分)
        2. 行政级别精确度 (0-25分)
        3. 信息完整度 (0-25分)
        4. API可靠性权重 (0-20分)
        """
        score = 0.0

        # 1. 名称匹配度 (30分满分)
        result_name = result.name or ''
        if query_name == result_name:
            score += 30  # 完全匹配
        elif query_name in result_name or result_name in query_name:
            score += 20  # 包含关系
        elif result.district and query_name in result.district:
            score += 15  # 区县匹配
        else:
            score += 5   # 模糊匹配

        # 2. 行政级别精确度 (25分满分)
        if result.district:
            if '区' in result.district or '县' in result.district:
                score += 25  # 区县级最精确
            elif '市' in result.district:
                score += 15  # 市级
            else:
                score += 10
        elif result.city:
            score += 10  # 只有市级
        elif result.province:
            score += 5   # 只有省级

        # 3. 信息完整度 (25分满分)
        completeness = 0
        if result.province:
            completeness += 7
        if result.city:
            completeness += 8
        if result.district:
            completeness += 10
        score += completeness

        # 4. API可靠性权重 (20分满分)
        api_weight = self.api_weights.get(result.source, 0.8)
        score += 20 * api_weight

        return min(100, score)  # 上限100分

    def geocode_parallel(self, address: str) -> Optional[GeoResult]:
        """
        并行查询所有API，返回最优结果

        Args:
            address: 地名/地址

        Returns:
            最优的GeoResult，如果全部失败返回None
        """
        if not self.apis:
            print("[MultiAPI] 错误: 没有配置任何API")
            return None

        # 过滤掉配额已耗尽的API
        # [v3.8.4] 过滤掉配额已耗尽或熔断中的API
        available_apis = {
            name: api for name, api in self.apis.items()
            if not api.quota_exceeded and api.circuit_breaker.is_available(name)
        }

        if not available_apis:
            print("[MultiAPI] 警告: 所有API配额已耗尽")
            return None

        print(f"[MultiAPI] 并行查询 '{address}' (使用: {list(available_apis.keys())})")

        # 并行提交查询任务
        futures = {}
        for name, api in available_apis.items():
            future = self.executor.submit(api.geocode, address)
            futures[future] = name

        # 收集所有结果
        all_results: List[GeoResult] = []

        for future in as_completed(futures, timeout=8):  # [v3.8.4] 降低总超时到8秒
            api_name = futures[future]
            try:
                results = future.result()
                if results:
                    for result in results:
                        # 计算置信度
                        result.confidence = self._calculate_confidence(result, address)
                        all_results.append(result)
                        print(f"  [{api_name}] {result.name} ({result.lng:.6f}, {result.lat:.6f}) 分数:{result.confidence:.1f}")
            except Exception as e:
                print(f"  [{api_name}] 查询失败: {e}")

        if not all_results:
            print(f"[MultiAPI] '{address}' 所有API查询均无结果")
            return None

        # 按置信度排序，取最高分
        all_results.sort(key=lambda x: x.confidence, reverse=True)
        best = all_results[0]

        print(f"[MultiAPI] 最优结果: {best.name} (来源:{best.source}, 分数:{best.confidence:.1f})")

        return best

    def geocode_batch(self, addresses: List[str]) -> List[Optional[GeoResult]]:
        """
        批量并行查询

        Args:
            addresses: 地名列表

        Returns:
            结果列表（与输入顺序对应）
        """
        results = []
        for addr in addresses:
            result = self.geocode_parallel(addr)
            results.append(result)
        return results

    def get_all_status(self) -> Dict[str, dict]:
        """获取所有API的状态"""
        return {name: api.get_status() for name, api in self.apis.items()}

    def reset_quota(self, provider: str = None):
        """
        重置API配额

        Args:
            provider: 指定API，为None则重置所有
        """
        if provider:
            if provider in self.apis:
                self.apis[provider].request_count = 0
                self.apis[provider].quota_exceeded = False
                print(f"[MultiAPI] 已重置 {provider} 配额")
        else:
            for name, api in self.apis.items():
                api.request_count = 0
                api.quota_exceeded = False
            print("[MultiAPI] 已重置所有API配额")


# ============================================================
# 便捷函数 - 用于直接替换原有的search_location_mbtiles
# ============================================================

_multi_api_manager: Optional[MultiMapAPIManager] = None


def init_multi_map_api(amap_key: str = None, baidu_key: str = None, tencent_key: str = None):
    """
    初始化多地图API管理器

    Args:
        amap_key: 高德API密钥
        baidu_key: 百度API密钥
        tencent_key: 腾讯API密钥
    """
    global _multi_api_manager

    _multi_api_manager = MultiMapAPIManager()

    if amap_key:
        _multi_api_manager.add_api('amap', amap_key, daily_quota=5000)
    if baidu_key:
        _multi_api_manager.add_api('baidu', baidu_key, daily_quota=5000)
    if tencent_key:
        _multi_api_manager.add_api('tencent', tencent_key, daily_quota=10000)

    api_count = len(_multi_api_manager.apis)
    print(f"[MultiAPI] 初始化完成，已配置 {api_count} 个API")

    return _multi_api_manager


def search_location_multi_api(keyword: str) -> List[Dict]:
    """
    使用多API查询地名坐标（兼容原有接口格式）

    Args:
        keyword: 地名关键词

    Returns:
        [{'name': str, 'mergeName': str, 'lng': float, 'lat': float, 'source': str}, ...]
    """
    global _multi_api_manager

    if not _multi_api_manager:
        print("[MultiAPI] 错误: 未初始化，请先调用init_multi_map_api()")
        return []

    result = _multi_api_manager.geocode_parallel(keyword)

    if not result:
        return []

    # 转换为兼容格式
    return [{
        'name': result.name,
        'mergeName': result.merge_name,
        'lng': result.lng,
        'lat': result.lat,
        'province': result.province,
        'city': result.city,
        'district': result.district,
        'source': result.source,
        'confidence': result.confidence
    }]


def get_multi_api_manager() -> Optional[MultiMapAPIManager]:
    """获取全局MultiAPI管理器实例"""
    return _multi_api_manager


# ============================================================
# 测试代码
# ============================================================

if __name__ == "__main__":
    import os
    from dotenv import load_dotenv

    load_dotenv()

    # 从环境变量读取API密钥
    amap_key = os.getenv('AMAP_API_KEY')
    baidu_key = os.getenv('BAIDU_MAP_API_KEY')
    tencent_key = os.getenv('TENCENT_MAP_API_KEY')

    print("=" * 60)
    print("多地图API并行查询系统测试")
    print("=" * 60)

    # 初始化
    manager = init_multi_map_api(
        amap_key=amap_key,
        baidu_key=baidu_key,
        tencent_key=tencent_key
    )

    if not manager.apis:
        print("\n[错误] 没有配置任何API密钥！")
        print("请在.env文件中配置以下任意一个或多个:")
        print("  AMAP_API_KEY=xxx")
        print("  BAIDU_MAP_API_KEY=xxx")
        print("  TENCENT_MAP_API_KEY=xxx")
        exit(1)

    # 测试查询
    test_names = ["黄州区", "武汉市", "新洲区", "黄冈"]

    print("\n" + "=" * 60)
    print("开始测试查询")
    print("=" * 60)

    for name in test_names:
        print(f"\n>>> 查询: {name}")
        result = search_location_multi_api(name)
        if result:
            r = result[0]
            print(f"    结果: {r['name']}")
            print(f"    坐标: ({r['lng']:.6f}, {r['lat']:.6f})")
            print(f"    来源: {r['source']} (置信度: {r['confidence']:.1f})")
            print(f"    完整地名: {r['mergeName']}")
        else:
            print("    无结果")

    # 打印API状态
    print("\n" + "=" * 60)
    print("API状态统计")
    print("=" * 60)

    for name, status in manager.get_all_status().items():
        print(f"\n{name}:")
        print(f"  请求数: {status['request_count']}/{status['daily_quota']}")
        print(f"  配额耗尽: {status['quota_exceeded']}")
        if status['last_error']:
            print(f"  最后错误: {status['last_error']}")
