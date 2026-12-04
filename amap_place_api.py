#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
高德地图Place API封装
用于地名查询和地理编码
"""

import requests
import time
from typing import List, Dict, Optional


class AmapPlaceAPI:
    """高德地图Place API客户端"""

    def __init__(self, api_key: str):
        """
        初始化高德API客户端

        Args:
            api_key: 高德地图API密钥
        """
        self.api_key = api_key
        self.base_url = "https://restapi.amap.com/v3/geocode/geo"
        self.place_url = "https://restapi.amap.com/v3/place/text"
        self.quota_exceeded = False
        self._cache = {}
        self._last_request_time = 0
        self._min_interval = 0.1  # 100ms请求间隔，避免QPS超限

        print(f"[AmapPlaceAPI] 已初始化，API Key: {api_key[:8]}...")

    def _rate_limit(self):
        """请求频率限制"""
        now = time.time()
        elapsed = now - self._last_request_time
        if elapsed < self._min_interval:
            time.sleep(self._min_interval - elapsed)
        self._last_request_time = time.time()

    def geocode(self, address: str) -> List[Dict]:
        """
        地理编码：地名转经纬度

        Args:
            address: 地名/地址

        Returns:
            [{'lng': float, 'lat': float, 'province': str, 'city': str, 'district': str}, ...]
        """
        if not address:
            return []

        # 检查缓存
        cache_key = f"geocode:{address}"
        if cache_key in self._cache:
            return self._cache[cache_key]

        # 检查配额
        if self.quota_exceeded:
            print(f"[AmapPlaceAPI] 配额已耗尽，跳过查询: {address}")
            return []

        self._rate_limit()

        try:
            params = {
                'key': self.api_key,
                'address': address,
                'output': 'json'
            }

            response = requests.get(self.base_url, params=params, timeout=10)
            data = response.json()

            if data.get('status') == '1' and data.get('geocodes'):
                results = []
                for geo in data['geocodes']:
                    location = geo.get('location', '')
                    if location:
                        lng, lat = map(float, location.split(','))
                        results.append({
                            'lng': lng,
                            'lat': lat,
                            'province': geo.get('province', ''),
                            'city': geo.get('city', ''),
                            'district': geo.get('district', ''),
                            'formatted_address': geo.get('formatted_address', '')
                        })

                # 缓存结果
                self._cache[cache_key] = results
                return results

            elif data.get('info') == 'DAILY_QUERY_OVER_LIMIT':
                print(f"[AmapPlaceAPI] 日配额已耗尽!")
                self.quota_exceeded = True
                return []

            elif data.get('info') == 'QPS_HAS_EXCEEDED_THE_LIMIT':
                print(f"[AmapPlaceAPI] QPS超限，等待重试...")
                time.sleep(1)
                return self.geocode(address)  # 递归重试

            else:
                print(f"[AmapPlaceAPI] 查询失败: {data.get('info', 'unknown error')}")
                return []

        except Exception as e:
            print(f"[AmapPlaceAPI] 请求异常: {e}")
            return []

    def search_place(self, keywords: str, city: str = None) -> List[Dict]:
        """
        关键词搜索POI

        Args:
            keywords: 搜索关键词
            city: 城市名（可选）

        Returns:
            POI列表
        """
        if not keywords:
            return []

        if self.quota_exceeded:
            return []

        self._rate_limit()

        try:
            params = {
                'key': self.api_key,
                'keywords': keywords,
                'output': 'json',
                'offset': 10,
                'page': 1
            }
            if city:
                params['city'] = city

            response = requests.get(self.place_url, params=params, timeout=10)
            data = response.json()

            if data.get('status') == '1' and data.get('pois'):
                results = []
                for poi in data['pois']:
                    location = poi.get('location', '')
                    if location:
                        lng, lat = map(float, location.split(','))
                        results.append({
                            'name': poi.get('name', ''),
                            'lng': lng,
                            'lat': lat,
                            'address': poi.get('address', ''),
                            'pname': poi.get('pname', ''),  # 省份
                            'cityname': poi.get('cityname', ''),  # 城市
                            'adname': poi.get('adname', ''),  # 区县
                            'type': poi.get('type', '')
                        })
                return results

            elif data.get('info') == 'DAILY_QUERY_OVER_LIMIT':
                self.quota_exceeded = True

            return []

        except Exception as e:
            print(f"[AmapPlaceAPI] 搜索异常: {e}")
            return []
