# -*- coding: utf-8 -*-
"""根据已知链路端点及有序路径像素计算中间点。"""

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple


EARTH_RADIUS_M = 6371008.8
DEFAULT_CLOSED_PATH_TOLERANCE_M = 1.0


def _normalize_lnglat(point: Any, label: str) -> Dict[str, Any]:
    """将字典或 ``[lng, lat]`` 标准化为端点字典。"""
    if isinstance(point, dict):
        if 'lng' not in point or 'lat' not in point:
            raise ValueError(f"{label}必须包含lng和lat")
        name = point.get('name', label)
        lng = point['lng']
        lat = point['lat']
    elif isinstance(point, (list, tuple)) and len(point) >= 2:
        name = label
        lng, lat = point[0], point[1]
    else:
        raise ValueError(f"{label}格式错误，应为{{lng, lat}}或[lng, lat]")

    try:
        lng = float(lng)
        lat = float(lat)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label}经纬度必须是数字") from exc

    if not math.isfinite(lng) or not math.isfinite(lat):
        raise ValueError(f"{label}经纬度必须是有限数字")
    if not -180 <= lng <= 180:
        raise ValueError(f"{label}经度超出范围[-180, 180]")
    if not -90 <= lat <= 90:
        raise ValueError(f"{label}纬度超出范围[-90, 90]")

    return {'name': str(name), 'lng': lng, 'lat': lat}


def normalize_endpoint_pair(endpoints: Any) -> List[Dict[str, Any]]:
    """标准化链路起点、终点。"""
    if isinstance(endpoints, dict):
        if 'start' not in endpoints or 'end' not in endpoints:
            raise ValueError("path_endpoints必须同时包含start和end")
        raw_start = endpoints['start']
        raw_end = endpoints['end']
    elif isinstance(endpoints, (list, tuple)) and len(endpoints) == 2:
        raw_start, raw_end = endpoints
    else:
        raise ValueError("path_endpoints必须包含且仅包含两个端点")

    return [
        _normalize_lnglat(raw_start, '起点'),
        _normalize_lnglat(raw_end, '终点'),
    ]


def select_endpoint_pair(
    path_endpoints: Any = None,
    known_stations: Optional[Sequence[Any]] = None,
    allow_known_stations_fallback: bool = True,
) -> Tuple[Optional[List[Dict[str, Any]]], Optional[str]]:
    """选择用于中点计算的端点。

    新版界面会把链路端点放在 ``path_endpoints``，把 ``known_stations``
    明确作为非起终点站点。旧客户端仍可通过默认回退行为，将恰好两个
    ``known_stations`` 当作端点。
    """
    if path_endpoints is not None:
        return normalize_endpoint_pair(path_endpoints), 'path_endpoints'

    if not allow_known_stations_fallback:
        return None, None

    stations = list(known_stations or [])
    if len(stations) == 2:
        return normalize_endpoint_pair(stations), 'known_stations'

    return None, None


def calculate_path_midpoint_pixel(
    curve_path_pixels: Sequence[Sequence[float]],
) -> Dict[str, Any]:
    """计算沿有序路径累计像素长度达到50%的点。"""
    if curve_path_pixels is None or len(curve_path_pixels) < 2:
        raise ValueError("至少需要两个有序路径像素点")

    points: List[Tuple[float, float]] = []
    for index, point in enumerate(curve_path_pixels):
        if not isinstance(point, (list, tuple)) or len(point) < 2:
            raise ValueError(f"路径点{index}格式错误")
        try:
            x = float(point[0])
            y = float(point[1])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"路径点{index}坐标必须是数字") from exc
        if not math.isfinite(x) or not math.isfinite(y):
            raise ValueError(f"路径点{index}坐标必须是有限数字")
        points.append((x, y))

    segment_lengths = [
        math.hypot(curr[0] - prev[0], curr[1] - prev[1])
        for prev, curr in zip(points, points[1:])
    ]
    total_length = sum(segment_lengths)
    if total_length <= 0:
        raise ValueError("路径总长度为0，无法计算中间点")

    target_length = total_length / 2.0
    accumulated = 0.0

    for segment_index, segment_length in enumerate(segment_lengths):
        next_accumulated = accumulated + segment_length
        if segment_length > 0 and next_accumulated >= target_length:
            segment_fraction = (target_length - accumulated) / segment_length
            start = points[segment_index]
            end = points[segment_index + 1]
            x = start[0] + (end[0] - start[0]) * segment_fraction
            y = start[1] + (end[1] - start[1]) * segment_fraction
            return {
                'pixel': [x, y],
                'path_fraction': 0.5,
                'path_length_pixels': total_length,
                'segment_index': segment_index,
                'segment_fraction': segment_fraction,
            }
        accumulated = next_accumulated

    return {
        'pixel': [points[-1][0], points[-1][1]],
        'path_fraction': 0.5,
        'path_length_pixels': total_length,
        'segment_index': len(points) - 2,
        'segment_fraction': 1.0,
    }


def interpolate_lnglat(
    start: Dict[str, Any],
    end: Dict[str, Any],
    fraction: float,
) -> List[float]:
    """按比例线性插值经纬度，并处理跨180°经线的情况。"""
    if not 0 <= fraction <= 1:
        raise ValueError("插值比例必须位于[0, 1]")

    start_point = _normalize_lnglat(start, '起点')
    end_point = _normalize_lnglat(end, '终点')
    lng_delta = end_point['lng'] - start_point['lng']
    if lng_delta > 180:
        lng_delta -= 360
    elif lng_delta < -180:
        lng_delta += 360

    lng = start_point['lng'] + lng_delta * fraction
    if lng > 180:
        lng -= 360
    elif lng < -180:
        lng += 360
    lat = start_point['lat'] + (end_point['lat'] - start_point['lat']) * fraction
    return [lng, lat]


def interpolate_path_lnglat_by_pixel_length(
    curve_path_pixels: Sequence[Sequence[float]],
    endpoints: Any,
    sample_interval_pixels: float = 10.0,
) -> Dict[str, Any]:
    """Map an ordered pixel path to endpoint coordinates by cumulative-length fraction.

    This is an endpoint-only fallback. It preserves path ordering and guarantees exact
    start/end coordinates, but it cannot recover the real geographic bends without
    additional georeferencing anchors.
    """
    endpoint_pair = normalize_endpoint_pair(endpoints)
    if curve_path_pixels is None or len(curve_path_pixels) < 2:
        raise ValueError("至少需要两个有序路径像素点")

    try:
        sample_interval = float(sample_interval_pixels)
    except (TypeError, ValueError) as exc:
        raise ValueError("路径采样间隔必须是数字") from exc
    if not math.isfinite(sample_interval) or sample_interval <= 0:
        raise ValueError("路径采样间隔必须是大于0的有限数字")

    points: List[Tuple[float, float]] = []
    for index, point in enumerate(curve_path_pixels):
        if not isinstance(point, (list, tuple)) or len(point) < 2:
            raise ValueError(f"路径点{index}格式错误")
        try:
            x = float(point[0])
            y = float(point[1])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"路径点{index}坐标必须是数字") from exc
        if not math.isfinite(x) or not math.isfinite(y):
            raise ValueError(f"路径点{index}坐标必须是有限数字")
        points.append((x, y))

    segment_lengths = [
        math.hypot(curr[0] - prev[0], curr[1] - prev[1])
        for prev, curr in zip(points, points[1:])
    ]
    total_length = sum(segment_lengths)
    if total_length <= 0:
        raise ValueError("路径总长度为0，无法进行端点插值")

    sampled_distances = [0.0]
    next_sample_distance = sample_interval
    accumulated = 0.0
    for segment_length in segment_lengths:
        accumulated += segment_length
        while next_sample_distance < accumulated:
            sampled_distances.append(next_sample_distance)
            next_sample_distance += sample_interval
    if sampled_distances[-1] != total_length:
        sampled_distances.append(total_length)

    path_lnglat = [
        [round(value, 6) for value in interpolate_lnglat(
            endpoint_pair[0],
            endpoint_pair[1],
            distance / total_length,
        )]
        for distance in sampled_distances
    ]
    path_lnglat[0] = [endpoint_pair[0]['lng'], endpoint_pair[0]['lat']]
    path_lnglat[-1] = [endpoint_pair[1]['lng'], endpoint_pair[1]['lat']]

    return {
        'path_lnglat': path_lnglat,
        'path_start': path_lnglat[0],
        'path_end': path_lnglat[-1],
        'point_count': len(path_lnglat),
        'mapping_params': None,
        'method': 'endpoint_path_fraction_interpolation',
        'is_georeferenced_path': False,
        'path_length_pixels': total_length,
    }


def constrain_path_lnglat_to_endpoints(
    path_lnglat: Sequence[Sequence[float]],
    endpoints: Any,
) -> List[List[float]]:
    """平滑校正地理路径，使首尾严格等于指定端点。

    已有瓦片匹配或OCR锚点映射负责提供路径形状。本函数不把路径重新
    插值成直线，而是按原路径累计长度，将起点误差和终点误差平滑分配
    到所有节点：路径起点应用全部起点误差，路径终点应用全部终点误差，
    中间节点按其路径长度比例混合两端误差。
    """
    endpoint_pair = normalize_endpoint_pair(endpoints)
    if path_lnglat is None or len(path_lnglat) < 2:
        raise ValueError("至少需要两个路径经纬度点")

    normalized_points: List[Tuple[float, float]] = []
    for index, point in enumerate(path_lnglat):
        if not isinstance(point, (list, tuple)) or len(point) < 2:
            raise ValueError(f"路径经纬度点{index}格式错误")
        try:
            lng = float(point[0])
            lat = float(point[1])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"路径经纬度点{index}坐标必须是数字") from exc
        if not math.isfinite(lng) or not math.isfinite(lat):
            raise ValueError(f"路径经纬度点{index}坐标必须是有限数字")
        if lng < -180 or lng > 180:
            raise ValueError(f"路径经纬度点{index}经度超出范围")
        if lat < -90 or lat > 90:
            raise ValueError(f"路径经纬度点{index}纬度超出范围")
        normalized_points.append((lng, lat))

    # 将经度展开为连续序列，避免跨180度经线时产生约360度的错误校正。
    unwrapped_points: List[Tuple[float, float]] = [normalized_points[0]]
    for lng, lat in normalized_points[1:]:
        previous_lng = unwrapped_points[-1][0]
        while lng - previous_lng > 180:
            lng -= 360
        while lng - previous_lng < -180:
            lng += 360
        unwrapped_points.append((lng, lat))

    segment_lengths = [
        math.hypot(curr[0] - prev[0], curr[1] - prev[1])
        for prev, curr in zip(unwrapped_points, unwrapped_points[1:])
    ]
    total_length = sum(segment_lengths)
    if total_length > 0:
        cumulative_lengths = [0.0]
        for segment_length in segment_lengths:
            cumulative_lengths.append(cumulative_lengths[-1] + segment_length)
        path_fractions = [distance / total_length for distance in cumulative_lengths]
    else:
        # 全部原始点重合时仍可生成受约束路径，按节点序号平滑展开。
        last_index = len(unwrapped_points) - 1
        path_fractions = [index / last_index for index in range(len(unwrapped_points))]

    desired_start_lng = endpoint_pair[0]['lng']
    source_start_lng = unwrapped_points[0][0]
    while desired_start_lng - source_start_lng > 180:
        desired_start_lng -= 360
    while desired_start_lng - source_start_lng < -180:
        desired_start_lng += 360

    # 终点选择与校正后路径末端最接近的等价经度，保持原路径跨经线方向。
    start_lng_offset = desired_start_lng - source_start_lng
    expected_end_lng = unwrapped_points[-1][0] + start_lng_offset
    desired_end_lng = endpoint_pair[1]['lng']
    while desired_end_lng - expected_end_lng > 180:
        desired_end_lng -= 360
    while desired_end_lng - expected_end_lng < -180:
        desired_end_lng += 360

    start_lng_error = desired_start_lng - unwrapped_points[0][0]
    start_lat_error = endpoint_pair[0]['lat'] - unwrapped_points[0][1]
    end_lng_error = desired_end_lng - unwrapped_points[-1][0]
    end_lat_error = endpoint_pair[1]['lat'] - unwrapped_points[-1][1]

    constrained_path: List[List[float]] = []
    for (lng, lat), fraction in zip(unwrapped_points, path_fractions):
        lng_error = start_lng_error + (end_lng_error - start_lng_error) * fraction
        lat_error = start_lat_error + (end_lat_error - start_lat_error) * fraction
        corrected_lng = lng + lng_error
        while corrected_lng > 180:
            corrected_lng -= 360
        while corrected_lng < -180:
            corrected_lng += 360
        constrained_path.append([corrected_lng, lat + lat_error])

    # 避免浮点计算影响接口契约，首尾直接采用用户输入的原始数值。
    constrained_path[0] = [endpoint_pair[0]['lng'], endpoint_pair[0]['lat']]
    constrained_path[-1] = [endpoint_pair[1]['lng'], endpoint_pair[1]['lat']]
    return constrained_path

def _calculate_endpoint_distance_m(start: Any, end: Any) -> float:
    """使用 Haversine 公式计算两个经纬度端点之间的球面距离。"""
    start_point = _normalize_lnglat(start, '起点')
    end_point = _normalize_lnglat(end, '终点')

    start_lat = math.radians(start_point['lat'])
    end_lat = math.radians(end_point['lat'])
    lat_delta = end_lat - start_lat
    lng_delta = math.radians(end_point['lng'] - start_point['lng'])

    haversine = (
        math.sin(lat_delta / 2.0) ** 2
        + math.cos(start_lat)
        * math.cos(end_lat)
        * math.sin(lng_delta / 2.0) ** 2
    )
    haversine = min(1.0, max(0.0, haversine))
    central_angle = 2.0 * math.atan2(
        math.sqrt(haversine),
        math.sqrt(1.0 - haversine),
    )
    return EARTH_RADIUS_M * central_angle


def calculate_endpoint_midpoint_lnglat(
    endpoints: Any,
    closed_path_tolerance_m: float = DEFAULT_CLOSED_PATH_TOLERANCE_M,
) -> Dict[str, Any]:
    """仅根据链路起终点计算50%中间坐标。

    该计算不依赖 OCR 或路径像素。起终点在给定容差内重合时仍返回
    坐标，但会标记为闭合链路；此时该坐标不是往返路径累计长度50%的
    真实位置，后者必须依赖完整的地理路径。
    """
    endpoint_pair = normalize_endpoint_pair(endpoints)
    try:
        tolerance_m = float(closed_path_tolerance_m)
    except (TypeError, ValueError) as exc:
        raise ValueError("闭合链路判定容差必须是数字") from exc
    if not math.isfinite(tolerance_m) or tolerance_m < 0:
        raise ValueError("闭合链路判定容差必须是非负有限数字")

    endpoint_distance_m = _calculate_endpoint_distance_m(
        endpoint_pair[0], endpoint_pair[1]
    )
    is_closed_path = endpoint_distance_m <= tolerance_m
    midpoint_lnglat = interpolate_lnglat(endpoint_pair[0], endpoint_pair[1], 0.5)

    return {
        'lnglat': [round(value, 6) for value in midpoint_lnglat],
        'lng': round(midpoint_lnglat[0], 6),
        'lat': round(midpoint_lnglat[1], 6),
        'path_fraction': 0.5,
        'method': 'endpoint_linear_interpolation_50_percent',
        'start': endpoint_pair[0],
        'end': endpoint_pair[1],
        'endpoint_distance_m': round(endpoint_distance_m, 3),
        'is_closed_path': is_closed_path,
        'closed_path_tolerance_m': tolerance_m,
        'requires_georeferenced_path_for_true_midpoint': is_closed_path,
    }


def calculate_path_midpoint_lnglat(
    curve_path_pixels: Sequence[Sequence[float]],
    endpoints: Any,
) -> Dict[str, Any]:
    """计算链路中间像素及其估算经纬度。"""
    endpoint_result = calculate_endpoint_midpoint_lnglat(endpoints)
    pixel_result = calculate_path_midpoint_pixel(curve_path_pixels)

    return {
        'pixel': [round(value, 3) for value in pixel_result['pixel']],
        'lnglat': endpoint_result['lnglat'],
        'lng': endpoint_result['lng'],
        'lat': endpoint_result['lat'],
        'path_fraction': pixel_result['path_fraction'],
        'path_length_pixels': round(pixel_result['path_length_pixels'], 3),
        'segment_index': pixel_result['segment_index'],
        'segment_fraction': round(pixel_result['segment_fraction'], 6),
        'method': 'path_length_50_percent_endpoint_linear_interpolation',
        'endpoint_midpoint_method': endpoint_result['method'],
        'start': endpoint_result['start'],
        'end': endpoint_result['end'],
        'endpoint_distance_m': endpoint_result['endpoint_distance_m'],
        'is_closed_path': endpoint_result['is_closed_path'],
        'closed_path_tolerance_m': endpoint_result['closed_path_tolerance_m'],
        'requires_georeferenced_path_for_true_midpoint': endpoint_result[
            'requires_georeferenced_path_for_true_midpoint'
        ],
    }
