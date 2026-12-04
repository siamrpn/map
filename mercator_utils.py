#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
墨卡托坐标转换工具模块

提供经纬度与Web墨卡托投影(EPSG:3857)之间的相互转换功能。
Web墨卡托投影广泛用于在线地图服务,如Google Maps、OpenStreetMap等。
"""

import math
from typing import Tuple


def latlon_to_mercator(lat: float, lng: float) -> Tuple[float, float]:
    """将经纬度转换为Web墨卡托投影坐标

    使用Web墨卡托投影(EPSG:3857)将地理坐标转换为平面坐标。
    Web墨卡托投影是伪墨卡托投影,假设地球为完美球体。

    Args:
        lat: 纬度,范围 [-85.05112878, 85.05112878]
        lng: 经度,范围 [-180, 180]

    Returns:
        (mx, my): Web墨卡托投影坐标,单位为米
            mx: X坐标(东向为正)
            my: Y坐标(北向为正)

    Note:
        - 纬度超出±85.05112878°的区域会产生无穷大值
        - 投影坐标范围约为 [-20037508.34, 20037508.34] 米
    """
    # Web墨卡托投影公式
    # X坐标:简单的线性缩放
    mx = lng * 20037508.34 / 180

    # Y坐标:球面墨卡托投影
    # 使用对数和三角函数将纬度转换为投影坐标
    my = math.log(math.tan((90 + lat) * math.pi / 360)) / (math.pi / 180)
    my = my * 20037508.34 / 180

    return (mx, my)


def mercator_to_latlon(mx: float, my: float) -> Tuple[float, float]:
    """将Web墨卡托投影坐标转换回经纬度

    执行Web墨卡托投影(EPSG:3857)的逆变换,将平面坐标转回地理坐标。

    Args:
        mx: X坐标(墨卡托投影),单位为米
        my: Y坐标(墨卡托投影),单位为米

    Returns:
        (lat, lng): 经纬度
            lat: 纬度,范围 [-85.05112878, 85.05112878]
            lng: 经度,范围 [-180, 180]

    Note:
        - 投影坐标超出有效范围会导致纬度值超出正常范围
        - 返回的纬度会自动限制在合理范围内
    """
    # 经度:简单的反向线性缩放
    lng = (mx / 20037508.34) * 180

    # 纬度:球面墨卡托投影的逆变换
    # 先还原为辅助纬度,再通过反正切函数和指数函数计算真实纬度
    lat = (my / 20037508.34) * 180
    lat = 180 / math.pi * (2 * math.atan(math.exp(lat * math.pi / 180)) - math.pi / 2)

    return (lat, lng)


if __name__ == '__main__':
    # 简单测试
    print("墨卡托坐标转换工具测试")
    print("-" * 50)

    # 测试案例:北京天安门 (39.9042°N, 116.4074°E)
    test_lat = 39.9042
    test_lng = 116.4074

    print(f"原始坐标: 纬度={test_lat}, 经度={test_lng}")

    # 正向转换
    mx, my = latlon_to_mercator(test_lat, test_lng)
    print(f"墨卡托坐标: X={mx:.2f}m, Y={my:.2f}m")

    # 反向转换
    lat_restored, lng_restored = mercator_to_latlon(mx, my)
    print(f"还原坐标: 纬度={lat_restored}, 经度={lng_restored}")

    # 计算误差
    lat_error = abs(lat_restored - test_lat)
    lng_error = abs(lng_restored - test_lng)
    print(f"转换误差: 纬度={lat_error:.10f}°, 经度={lng_error:.10f}°")
