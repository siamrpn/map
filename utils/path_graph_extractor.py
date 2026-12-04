#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Graph-based path extraction utilities for skeleton masks."""

from collections import deque
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

Point = Tuple[int, int]


class PathSelectionError(ValueError):
    """Manual path selection failed with a stable frontend-facing error code."""

    def __init__(self, code: str, message: str, details: Optional[Dict[str, Any]] = None):
        super().__init__(message)
        self.code = code
        self.details = details or {}

_NEIGHBORS_4: Tuple[Tuple[int, int], ...] = (
    (-1, 0),
    (1, 0),
    (0, -1),
    (0, 1),
)

_NEIGHBORS_8: Tuple[Tuple[int, int], ...] = (
    (-1, 0),
    (1, 0),
    (0, -1),
    (0, 1),
    (-1, -1),
    (1, -1),
    (-1, 1),
    (1, 1),
)


def _normalize_binary_mask(mask: np.ndarray) -> np.ndarray:
    if mask is None:
        return np.zeros((0, 0), dtype=bool)
    if mask.dtype == np.bool_:
        return mask.copy()
    return mask > 0


def _neighbor_offsets(connectivity: int) -> Tuple[Tuple[int, int], ...]:
    return _NEIGHBORS_4 if connectivity == 4 else _NEIGHBORS_8


def _iter_neighbors(
    x: int,
    y: int,
    width: int,
    height: int,
    connectivity: int,
) -> Iterable[Point]:
    for dx, dy in _neighbor_offsets(connectivity):
        nx, ny = x + dx, y + dy
        if 0 <= nx < width and 0 <= ny < height:
            yield nx, ny


def _collect_points(mask_bool: np.ndarray) -> List[Point]:
    ys, xs = np.where(mask_bool)
    return list(zip(xs.tolist(), ys.tolist()))


def _snap_to_nearest_point(target: Point, points: List[Point]) -> Point:
    tx, ty = target
    return min(points, key=lambda p: (p[0] - tx) ** 2 + (p[1] - ty) ** 2)


def _coerce_point(value: Sequence[float], label: str) -> Point:
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise PathSelectionError(
            'INVALID_PATH_SELECTION',
            f'{label}必须是[x, y]格式的像素坐标',
        )
    try:
        x = float(value[0])
        y = float(value[1])
    except (TypeError, ValueError) as exc:
        raise PathSelectionError(
            'INVALID_PATH_SELECTION',
            f'{label}必须包含有效数字',
        ) from exc
    if not np.isfinite(x) or not np.isfinite(y):
        raise PathSelectionError(
            'INVALID_PATH_SELECTION',
            f'{label}必须包含有限数字',
        )
    return int(round(x)), int(round(y))


def _densify_ordered_path(points: Sequence[Point]) -> List[List[int]]:
    """Fill pixel gaps between ordered preview points without changing their order."""
    if not points:
        return []

    dense_path: List[List[int]] = [[int(points[0][0]), int(points[0][1])]]
    for start, end in zip(points, points[1:]):
        x0, y0 = start
        x1, y1 = end
        dx = abs(x1 - x0)
        dy = abs(y1 - y0)
        step_x = 1 if x0 < x1 else -1
        step_y = 1 if y0 < y1 else -1
        error = dx - dy

        while x0 != x1 or y0 != y1:
            doubled_error = 2 * error
            if doubled_error > -dy:
                error -= dy
                x0 += step_x
            if doubled_error < dx:
                error += dx
                y0 += step_y
            point = [int(x0), int(y0)]
            if point != dense_path[-1]:
                dense_path.append(point)

    return dense_path


def scale_path_selection_to_image(
    path_selection: Dict[str, Any],
    target_image_size: Sequence[int],
) -> Dict[str, Any]:
    """Scale browser-click pixels from the source image to the processed image size."""
    if not isinstance(path_selection, dict):
        raise PathSelectionError('INVALID_PATH_SELECTION', 'path_selection必须是对象')

    if not isinstance(target_image_size, (list, tuple)) or len(target_image_size) != 2:
        raise PathSelectionError('INVALID_PATH_SELECTION', '目标图片尺寸无效')
    target_width, target_height = _coerce_point(target_image_size, '目标图片尺寸')
    if target_width <= 0 or target_height <= 0:
        raise PathSelectionError('INVALID_PATH_SELECTION', '目标图片宽高必须大于0')

    source_size = path_selection.get('image_size', target_image_size)
    source_width, source_height = _coerce_point(source_size, 'path_selection.image_size')
    if source_width <= 0 or source_height <= 0:
        raise PathSelectionError('INVALID_PATH_SELECTION', 'path_selection.image_size宽高必须大于0')

    start = _coerce_point(path_selection.get('start_pixel'), 'start_pixel')
    end = _coerce_point(path_selection.get('end_pixel'), 'end_pixel')
    for label, point in (('start_pixel', start), ('end_pixel', end)):
        if not (0 <= point[0] < source_width and 0 <= point[1] < source_height):
            raise PathSelectionError(
                'CLICK_OUTSIDE_IMAGE',
                f'{label}超出原图范围',
                {'point': list(point), 'image_size': [source_width, source_height]},
            )

    scale_x = target_width / source_width
    scale_y = target_height / source_height

    def scale_point(point: Point) -> List[int]:
        x = min(target_width - 1, max(0, int(round(point[0] * scale_x))))
        y = min(target_height - 1, max(0, int(round(point[1] * scale_y))))
        return [x, y]

    max_snap_distance = path_selection.get('max_snap_distance_pixels', 120)
    try:
        max_snap_distance = float(max_snap_distance)
    except (TypeError, ValueError) as exc:
        raise PathSelectionError(
            'INVALID_PATH_SELECTION',
            'max_snap_distance_pixels必须是数字',
        ) from exc
    if not np.isfinite(max_snap_distance) or max_snap_distance <= 0:
        raise PathSelectionError(
            'INVALID_PATH_SELECTION',
            'max_snap_distance_pixels必须大于0',
        )

    normalized = {
        'color': str(path_selection.get('color', 'red')),
        'method': str(path_selection.get('method', 'manual_image_click')),
        'image_size': [target_width, target_height],
        'source_image_size': [source_width, source_height],
        'start_pixel': scale_point(start),
        'end_pixel': scale_point(end),
        'source_start_pixel': list(start),
        'source_end_pixel': list(end),
        'max_snap_distance_pixels': max_snap_distance * ((scale_x + scale_y) / 2.0),
        'scale': [scale_x, scale_y],
    }

    selected_curve_path = path_selection.get('selected_curve_path')
    if selected_curve_path is not None:
        if not isinstance(selected_curve_path, (list, tuple)):
            raise PathSelectionError(
                'INVALID_CONFIRMED_PATH',
                'selected_curve_path必须是有序像素坐标数组',
            )
        if len(selected_curve_path) < 2:
            raise PathSelectionError(
                'INVALID_CONFIRMED_PATH',
                'selected_curve_path至少需要两个路径点',
            )

        path_source_size = path_selection.get(
            'selected_curve_path_image_size',
            source_size,
        )
        path_source_width, path_source_height = _coerce_point(
            path_source_size,
            'selected_curve_path_image_size',
        )
        if path_source_width <= 0 or path_source_height <= 0:
            raise PathSelectionError(
                'INVALID_CONFIRMED_PATH',
                'selected_curve_path_image_size宽高必须大于0',
            )

        path_scale_x = target_width / path_source_width
        path_scale_y = target_height / path_source_height
        scaled_path: List[Point] = []
        for index, raw_point in enumerate(selected_curve_path):
            point = _coerce_point(raw_point, f'selected_curve_path[{index}]')
            if not (0 <= point[0] < path_source_width and 0 <= point[1] < path_source_height):
                raise PathSelectionError(
                    'CONFIRMED_PATH_POINT_OUTSIDE_IMAGE',
                    f'selected_curve_path[{index}]超出路径图片范围',
                    {
                        'point': list(point),
                        'image_size': [path_source_width, path_source_height],
                    },
                )
            scaled_point = (
                min(target_width - 1, max(0, int(round(point[0] * path_scale_x)))),
                min(target_height - 1, max(0, int(round(point[1] * path_scale_y)))),
            )
            if not scaled_path or scaled_point != scaled_path[-1]:
                scaled_path.append(scaled_point)

        if len(scaled_path) < 2:
            raise PathSelectionError(
                'INVALID_CONFIRMED_PATH',
                'selected_curve_path缩放后没有足够的不同路径点',
            )

        def squared_distance(first: Point, second: Point) -> int:
            return (first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2

        scaled_start = tuple(normalized['start_pixel'])
        scaled_end = tuple(normalized['end_pixel'])
        forward_distance = (
            squared_distance(scaled_path[0], scaled_start)
            + squared_distance(scaled_path[-1], scaled_end)
        )
        reverse_distance = (
            squared_distance(scaled_path[-1], scaled_start)
            + squared_distance(scaled_path[0], scaled_end)
        )
        if reverse_distance < forward_distance:
            scaled_path.reverse()

        normalized.update({
            'selected_curve_path': _densify_ordered_path(scaled_path),
            'selected_curve_path_image_size': [target_width, target_height],
            'source_selected_curve_path_image_size': [
                path_source_width,
                path_source_height,
            ],
            'selected_curve_path_scale': [path_scale_x, path_scale_y],
            'preview_extraction_method': str(
                path_selection.get('preview_extraction_method', '')
            ),
        })

    return normalized


def snap_to_nearest_path_point(
    skeleton_mask: np.ndarray,
    target: Sequence[float],
) -> Tuple[Point, float]:
    """Return the nearest skeleton point and its Euclidean pixel distance."""
    mask_bool = _normalize_binary_mask(skeleton_mask)
    points = _collect_points(mask_bool)
    if not points:
        raise PathSelectionError('NO_PATH_PIXELS', '没有检测到可供吸附的链路像素')

    target_point = _coerce_point(target, '点击位置')
    snapped = _snap_to_nearest_point(target_point, points)
    distance = float(
        ((snapped[0] - target_point[0]) ** 2 + (snapped[1] - target_point[1]) ** 2) ** 0.5
    )
    return snapped, distance


def _bfs_distances(
    mask_bool: np.ndarray,
    start: Point,
    connectivity: int,
) -> Tuple[Dict[Point, int], Dict[Point, Point]]:
    height, width = mask_bool.shape
    q: deque[Point] = deque([start])
    dist: Dict[Point, int] = {start: 0}
    prev: Dict[Point, Point] = {}

    while q:
        cx, cy = q.popleft()
        for nx, ny in _iter_neighbors(cx, cy, width, height, connectivity):
            if not mask_bool[ny, nx]:
                continue
            nxt = (nx, ny)
            if nxt in dist:
                continue
            dist[nxt] = dist[(cx, cy)] + 1
            prev[nxt] = (cx, cy)
            q.append(nxt)

    return dist, prev


def find_graph_endpoints(skeleton_mask: np.ndarray, connectivity: int = 8) -> List[Point]:
    mask_bool = _normalize_binary_mask(skeleton_mask)
    if mask_bool.size == 0:
        return []

    height, width = mask_bool.shape
    endpoints: List[Point] = []
    points = _collect_points(mask_bool)

    for x, y in points:
        degree = 0
        for nx, ny in _iter_neighbors(x, y, width, height, connectivity):
            if mask_bool[ny, nx]:
                degree += 1
        if degree == 1:
            endpoints.append((x, y))

    return endpoints


def find_graph_branch_points(
    skeleton_mask: np.ndarray,
    connectivity: int = 8,
) -> List[Point]:
    """Return one representative point for each clustered graph branch area."""
    mask_bool = _normalize_binary_mask(skeleton_mask)
    if mask_bool.size == 0:
        return []

    height, width = mask_bool.shape
    candidates = set()
    for x, y in _collect_points(mask_bool):
        degree = sum(
            1
            for nx, ny in _iter_neighbors(x, y, width, height, connectivity)
            if mask_bool[ny, nx]
        )
        if degree >= 3:
            candidates.add((x, y))

    clusters: List[List[Point]] = []
    while candidates:
        seed = candidates.pop()
        queue = deque([seed])
        cluster = [seed]
        while queue:
            cx, cy = queue.popleft()
            for nx, ny in _iter_neighbors(cx, cy, width, height, 8):
                point = (nx, ny)
                if point in candidates:
                    candidates.remove(point)
                    queue.append(point)
                    cluster.append(point)
        clusters.append(cluster)

    representatives = []
    for cluster in clusters:
        center_x = sum(point[0] for point in cluster) / len(cluster)
        center_y = sum(point[1] for point in cluster) / len(cluster)
        representatives.append(
            min(cluster, key=lambda p: (p[0] - center_x) ** 2 + (p[1] - center_y) ** 2)
        )
    return sorted(representatives, key=lambda p: (p[1], p[0]))


def choose_endpoint_pair(endpoints: List[Point]) -> Optional[Tuple[Point, Point]]:
    if len(endpoints) < 2:
        return None

    best_pair: Optional[Tuple[Point, Point]] = None
    best_d2 = -1
    for i, p1 in enumerate(endpoints):
        for p2 in endpoints[i + 1 :]:
            d2 = (p1[0] - p2[0]) ** 2 + (p1[1] - p2[1]) ** 2
            if d2 > best_d2:
                best_d2 = d2
                best_pair = (p1, p2)
    return best_pair


def _choose_endpoint_pair_by_graph(
    mask_bool: np.ndarray,
    endpoints: List[Point],
    connectivity: int,
) -> Optional[Tuple[Point, Point]]:
    if len(endpoints) < 2:
        return None

    best_pair: Optional[Tuple[Point, Point]] = None
    best_dist = -1
    endpoint_set = set(endpoints)

    for start in endpoints:
        dist, _ = _bfs_distances(mask_bool, start, connectivity)
        for end in endpoint_set:
            if end == start:
                continue
            d = dist.get(end, -1)
            if d > best_dist:
                best_dist = d
                best_pair = (start, end)

    return best_pair


def bfs_shortest_path(
    skeleton_mask: np.ndarray,
    start: Point,
    goal: Point,
    connectivity: int = 8,
) -> List[Point]:
    mask_bool = _normalize_binary_mask(skeleton_mask)
    if mask_bool.size == 0:
        return []

    points = _collect_points(mask_bool)
    if not points:
        return []

    if not mask_bool[start[1], start[0]]:
        start = _snap_to_nearest_point(start, points)
    if not mask_bool[goal[1], goal[0]]:
        goal = _snap_to_nearest_point(goal, points)

    dist, prev = _bfs_distances(mask_bool, start, connectivity)
    if goal not in dist:
        return []

    path: List[Point] = [goal]
    cur = goal
    while cur != start:
        cur = prev[cur]
        path.append(cur)
    path.reverse()
    return path


def select_path_between_points(
    skeleton_mask: np.ndarray,
    start_pixel: Sequence[float],
    end_pixel: Sequence[float],
    max_snap_distance: float = 120.0,
    connectivity: int = 8,
) -> Dict[str, Any]:
    """Snap two clicks to a skeleton and return the ordered path between them."""
    start_clicked = _coerce_point(start_pixel, 'start_pixel')
    end_clicked = _coerce_point(end_pixel, 'end_pixel')
    start_snapped, start_distance = snap_to_nearest_path_point(skeleton_mask, start_clicked)
    end_snapped, end_distance = snap_to_nearest_path_point(skeleton_mask, end_clicked)

    if start_distance > max_snap_distance:
        raise PathSelectionError(
            'START_TOO_FAR_FROM_RED_PATH',
            f'起点距离红色链路过远（{start_distance:.1f}px）',
            {
                'distance_pixels': start_distance,
                'max_distance_pixels': max_snap_distance,
                'snap_distance_pixels': {
                    'start': start_distance,
                    'end': end_distance,
                },
                'start_clicked_pixel': list(start_clicked),
                'start_snapped_pixel': list(start_snapped),
                'end_clicked_pixel': list(end_clicked),
                'end_snapped_pixel': list(end_snapped),
            },
        )
    if end_distance > max_snap_distance:
        raise PathSelectionError(
            'END_TOO_FAR_FROM_RED_PATH',
            f'终点距离红色链路过远（{end_distance:.1f}px）',
            {
                'distance_pixels': end_distance,
                'max_distance_pixels': max_snap_distance,
                'snap_distance_pixels': {
                    'start': start_distance,
                    'end': end_distance,
                },
                'start_clicked_pixel': list(start_clicked),
                'start_snapped_pixel': list(start_snapped),
                'end_clicked_pixel': list(end_clicked),
                'end_snapped_pixel': list(end_snapped),
            },
        )
    if start_snapped == end_snapped:
        raise PathSelectionError(
            'SAME_SNAPPED_ENDPOINT',
            '起点和终点吸附到了同一个路径像素，请在图片上选择两个不同位置',
            {'snapped_pixel': list(start_snapped)},
        )

    path = bfs_shortest_path(
        skeleton_mask,
        start_snapped,
        end_snapped,
        connectivity=connectivity,
    )
    if not path:
        raise PathSelectionError(
            'ENDPOINTS_NOT_CONNECTED',
            '起点和终点不在同一条连通链路上',
            {
                'start_snapped_pixel': list(start_snapped),
                'end_snapped_pixel': list(end_snapped),
            },
        )

    branch_points = find_graph_branch_points(skeleton_mask, connectivity=connectivity)
    return {
        'path': path,
        'start_clicked_pixel': list(start_clicked),
        'start_snapped_pixel': list(start_snapped),
        'end_clicked_pixel': list(end_clicked),
        'end_snapped_pixel': list(end_snapped),
        'snap_distance_pixels': {
            'start': start_distance,
            'end': end_distance,
        },
        'has_branch': bool(branch_points),
        'branch_points': [list(point) for point in branch_points],
    }


def fallback_longest_reachable_path(
    skeleton_mask: np.ndarray,
    seed: Optional[Point] = None,
    connectivity: int = 8,
) -> List[Point]:
    mask_bool = _normalize_binary_mask(skeleton_mask)
    points = _collect_points(mask_bool)
    if not points:
        return []

    if seed is None:
        seed = points[0]
    elif not mask_bool[seed[1], seed[0]]:
        seed = _snap_to_nearest_point(seed, points)

    dist0, _ = _bfs_distances(mask_bool, seed, connectivity)
    farthest1 = max(dist0, key=dist0.get)
    dist1, prev1 = _bfs_distances(mask_bool, farthest1, connectivity)
    farthest2 = max(dist1, key=dist1.get)

    path: List[Point] = [farthest2]
    cur = farthest2
    while cur != farthest1:
        cur = prev1[cur]
        path.append(cur)
    path.reverse()
    return path


def extract_main_path_bfs(
    skeleton_mask: np.ndarray,
    prefer_start: Optional[Point] = None,
    connectivity: int = 8,
) -> List[Point]:
    mask_bool = _normalize_binary_mask(skeleton_mask)
    points = _collect_points(mask_bool)
    if len(points) < 2:
        return points

    endpoints = find_graph_endpoints(mask_bool, connectivity=connectivity)

    path: List[Point] = []
    if len(endpoints) >= 2:
        if prefer_start is not None:
            start = _snap_to_nearest_point(prefer_start, endpoints)
            start_dist, _ = _bfs_distances(mask_bool, start, connectivity)
            goal = max(endpoints, key=lambda p: start_dist.get(p, -1))
        else:
            pair = _choose_endpoint_pair_by_graph(mask_bool, endpoints, connectivity)
            if pair is not None:
                start, goal = pair
            else:
                start = min(endpoints, key=lambda p: (p[0], p[1]))
                goal = max(endpoints, key=lambda p: (p[0] - start[0]) ** 2 + (p[1] - start[1]) ** 2)

        path = bfs_shortest_path(mask_bool, start, goal, connectivity=connectivity)

    diameter_path = fallback_longest_reachable_path(mask_bool, seed=prefer_start, connectivity=connectivity)
    if not path:
        path = diameter_path

    if len(path) >= 2:
        first, last = path[0], path[-1]
        if (first[0], first[1]) > (last[0], last[1]):
            path.reverse()

    return path
