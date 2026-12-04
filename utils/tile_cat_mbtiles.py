# -*- coding: utf-8 -*-
"""
瓦片拼接工具 - MBTiles版本
适配MBTiles (SQLite) 数据库而不是MongoDB
"""

import sqlite3
import base64
from PIL import Image
import io
import math
import cv2
import numpy as np


def get_tiles_from_mbtiles(center_tile_xy, z, shape, mbtiles_conn, include_geo_info=False):
    """
    从MBTiles获取并拼接瓦片

    参数:
    center_tile_xy: 中心瓦片坐标 {'x': x, 'y': y}
    z: 缩放级别
    shape: 瓦片矩阵大小 (width, height)
    mbtiles_conn: SQLite连接对象
    include_geo_info: 是否返回包含经纬度信息的字典 (默认False保持向后兼容)

    返回:
    - 如果 include_geo_info=False: (拼接后的图片, x_start, y_start)
    - 如果 include_geo_info=True: {
          'image': 拼接后的图片,
          'tile_coords': {'x_start': x_start, 'y_start': y_start, 'zoom': z},
          'geo_bounds': {
              'north_west': {'lng': ..., 'lat': ...},
              'south_east': {'lng': ..., 'lat': ...},
              'center': {'lng': ..., 'lat': ...}
          },
          'pixel_to_latlng': 转换函数
      }
    """
    # 计算瓦片范围
    x_start = center_tile_xy['x'] - int(shape[0]/2)
    y_start = center_tile_xy['y'] - int(shape[1]/2)
    x_end = x_start + shape[0]
    y_end = y_start + shape[1]

    # 计算最终图片大小
    tile_w = shape[0] * 256
    tile_h = shape[1] * 256

    # 创建新图片
    result_img = Image.new(mode="RGB", size=(tile_w, tile_h))

    try:
        cursor = mbtiles_conn.cursor()

        # 创建瓦片字典，用于快速查找
        tile_dict = {}

        # 统计瓦片获取情况
        success_count = 0
        missing_count = 0
        error_count = 0

        # 从MBTiles获取指定范围内的所有瓦片
        for i in range(shape[0]):
            for j in range(shape[1]):
                x = x_start + i
                y = y_start + j

                # MBTiles使用TMS坐标系统(y轴翻转)
                # 需要将XYZ坐标转换为TMS坐标
                # TMS y = (2^zoom - 1) - XYZ y
                tms_y = (2 ** z - 1) - y

                try:
                    # 查询瓦片数据
                    cursor.execute("""
                        SELECT tile_data FROM tiles
                        WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?
                    """, (z, x, tms_y))

                    tile_row = cursor.fetchone()

                    if tile_row:
                        try:
                            # 读取瓦片图片
                            img_data = io.BytesIO(tile_row[0])
                            tile_img = Image.open(img_data)

                            # 确保图片模式正确
                            if tile_img.mode not in ['RGB', 'RGBA']:
                                tile_img = tile_img.convert('RGB')
                            elif tile_img.mode == 'RGBA':
                                # 转换RGBA到RGB,白色背景
                                bg = Image.new('RGB', tile_img.size, (255, 255, 255))
                                bg.paste(tile_img, mask=tile_img.split()[3])
                                tile_img = bg

                            # 粘贴到结果图片上
                            result_img.paste(tile_img, box=(i * 256, j * 256))
                            success_count += 1

                        except Exception as e:
                            print(f"[瓦片处理错误] ({x}, {y}, {z}): {str(e)}")
                            # 用空白瓦片填充
                            blank_tile = Image.new('RGB', (256, 256), (240, 240, 240))
                            result_img.paste(blank_tile, box=(i * 256, j * 256))
                            error_count += 1
                    else:
                        # 瓦片不存在，用空白瓦片填充
                        # print(f"[瓦片缺失] ({x}, {y}, {z})")
                        blank_tile = Image.new('RGB', (256, 256), (240, 240, 240))
                        result_img.paste(blank_tile, box=(i * 256, j * 256))
                        missing_count += 1

                except Exception as query_error:
                    print(f"[瓦片查询错误] ({x}, {y}, {z}): {str(query_error)}")
                    # 用空白瓦片填充
                    blank_tile = Image.new('RGB', (256, 256), (240, 240, 240))
                    result_img.paste(blank_tile, box=(i * 256, j * 256))
                    error_count += 1

        # 输出统计信息
        total_tiles = shape[0] * shape[1]
        if missing_count > 0 or error_count > 0:
            print(f"[瓦片统计] 总计:{total_tiles}, 成功:{success_count}, 缺失:{missing_count}, 错误:{error_count}")

        # [*] 根据参数决定返回格式
        if not include_geo_info:
            # 向后兼容: 返回原始格式
            return result_img, x_start, y_start

        # 新格式: 返回包含经纬度信息的字典
        # 计算地图边界的经纬度
        nw_latlng = tileXYToLatLng(x_start, y_start, z)
        se_latlng = tileXYToLatLng(x_end, y_end, z)
        center_latlng = tileXYToLatLng(
            x_start + shape[0] / 2,
            y_start + shape[1] / 2,
            z
        )

        # 创建像素到经纬度的转换函数
        def pixel_to_latlng(pixel_x, pixel_y):
            """
            将图片上的像素坐标转换为经纬度

            参数:
            pixel_x, pixel_y: 图片上的像素坐标 (0-1535)

            返回:
            {'lng': lng, 'lat': lat}
            """
            return pixelToLatLng(pixel_x, pixel_y, x_start, y_start, z)

        return {
            'image': result_img,
            'tile_coords': {
                'x_start': x_start,
                'y_start': y_start,
                'x_end': x_end,
                'y_end': y_end,
                'zoom': z,
                'shape': shape
            },
            'geo_bounds': {
                'north_west': nw_latlng,
                'south_east': se_latlng,
                'center': center_latlng,
                'width_deg': se_latlng['lng'] - nw_latlng['lng'],
                'height_deg': nw_latlng['lat'] - se_latlng['lat']
            },
            'pixel_to_latlng': pixel_to_latlng,
            'image_size': {
                'width': tile_w,
                'height': tile_h
            }
        }

    except Exception as e:
        print(f"获取瓦片错误: {str(e)}")
        # 发生错误时返回
        if not include_geo_info:
            return Image.new(mode="RGB", size=(tile_w, tile_h)), x_start, y_start
        else:
            # 返回空数据结构
            return {
                'image': Image.new(mode="RGB", size=(tile_w, tile_h)),
                'tile_coords': {'x_start': x_start, 'y_start': y_start, 'zoom': z},
                'geo_bounds': None,
                'pixel_to_latlng': None,
                'image_size': {'width': tile_w, 'height': tile_h}
            }


def latLngToTileXY(lat, lng, zoom):
    """
    将经纬度转换为瓦片坐标

    参数:
    lat: 纬度
    lng: 经度
    zoom: 缩放级别

    返回:
    {'x': tile_x, 'y': tile_y}
    """
    n = 2 ** zoom
    x = int((lng + 180) / 360 * n)
    lat_rad = math.radians(lat)
    y = int((1 - math.asinh(math.tan(lat_rad)) / math.pi) / 2 * n)

    return {'x': x, 'y': y}


def tileXYToLatLng(x, y, z):
    """
    将瓦片坐标转换为经纬度

    参数:
    x: 瓦片x坐标
    y: 瓦片y坐标
    z: 缩放级别

    返回:
    {'lng': lng, 'lat': lat, 'z': z}
    """
    n = math.pow(2, z)
    lng = x / n * 360 - 180
    lat = math.atan(math.sinh(math.pi * (1 - 2 * y / n))) * 180 / math.pi
    return {'lng': lng, 'lat': lat, 'z': z}


def pixelToLatLng(pixel_x, pixel_y, start_tile_x, start_tile_y, zoom):
    """
    将合成图上的像素坐标转换为经纬度坐标

    参数:
    pixel_x: 合成图上的x像素坐标
    pixel_y: 合成图上的y像素坐标
    start_tile_x: 合成图左上角对应的瓦片x坐标
    start_tile_y: 合成图左上角对应的瓦片y坐标
    zoom: 缩放级别

    返回:
    {'lng': lng, 'lat': lat}
    """
    # 1. 计算像素在哪个瓦片内
    tile_offset_x = pixel_x // 256  # 从起始瓦片向右偏移几个瓦片
    tile_offset_y = pixel_y // 256  # 从起始瓦片向下偏移几个瓦片

    tile_x = start_tile_x + tile_offset_x
    tile_y = start_tile_y + tile_offset_y

    # 2. 计算像素在瓦片内的位置 (0-255)
    pixel_in_tile_x = pixel_x % 256
    pixel_in_tile_y = pixel_y % 256

    # 3. 计算该瓦片左上角的经纬度
    tile_nw = tileXYToLatLng(tile_x, tile_y, zoom)

    # 4. 计算该瓦片右下角的经纬度 (下一个瓦片的左上角)
    tile_se = tileXYToLatLng(tile_x + 1, tile_y + 1, zoom)

    # 5. 根据像素在瓦片内的位置,线性插值计算经纬度
    # 经度插值 (西 -> 东)
    lng = tile_nw['lng'] + (tile_se['lng'] - tile_nw['lng']) * (pixel_in_tile_x / 256.0)

    # 纬度插值 (北 -> 南)
    lat = tile_nw['lat'] + (tile_se['lat'] - tile_nw['lat']) * (pixel_in_tile_y / 256.0)

    return {'lng': lng, 'lat': lat}


def cornersToLatLng(corners, start_tile_x, start_tile_y, zoom):
    """
    将匹配结果中的corners像素坐标转换为经纬度坐标

    参数:
    corners: 角点像素坐标 [[[x1,y1], [x2,y2], [x3,y3], [x4,y4]]]
    start_tile_x: 合成图左上角对应的瓦片x坐标
    start_tile_y: 合成图左上角对应的瓦片y坐标
    zoom: 缩放级别

    返回:
    [[[lng1,lat1], [lng2,lat2], [lng3,lat3], [lng4,lat4]]]
    """
    latlng_corners = []

    for corner_set in corners:  # corners = [[[x1,y1], [x2,y2], [x3,y3], [x4,y4]]]
        latlng_set = []
        for corner in corner_set:
            pixel_x, pixel_y = corner[0], corner[1]

            # 转换为经纬度
            latlng = pixelToLatLng(pixel_x, pixel_y, start_tile_x, start_tile_y, zoom)

            latlng_set.append([latlng['lng'], latlng['lat']])

        latlng_corners.append(latlng_set)

    return latlng_corners


def pixel_to_tile_position(pixel_x, pixel_y, start_tile_x, start_tile_y):
    """
    将合成图上的像素坐标转换为瓦片坐标和瓦片内像素位置

    参数:
    pixel_x: 合成图上的x像素坐标
    pixel_y: 合成图上的y像素坐标
    start_tile_x: 瓦片起始x坐标
    start_tile_y: 瓦片起始y坐标

    返回:
    {'tileX': tile_x, 'tileY': tile_y, 'pixelX': pixel_in_tile_x, 'pixelY': pixel_in_tile_y}
    """
    # 计算瓦片坐标
    tile_x = pixel_x // 256 + start_tile_x
    tile_y = pixel_y // 256 + start_tile_y

    # 计算瓦片内像素坐标
    pixel_in_tile_x = pixel_x % 256
    pixel_in_tile_y = pixel_y % 256

    return {
        'tileX': tile_x,
        'tileY': tile_y,
        'pixelX': pixel_in_tile_x,
        'pixelY': pixel_in_tile_y
    }


def matching(template, image):
    """
    使用模板匹配方法

    参数:
    template: 模板图像(NumPy数组)
    image: 待搜索图像(NumPy数组)

    返回:
    匹配结果字典或None
    """
    try:
        # 转换为灰度图
        if len(image.shape) > 2:
            gray_image = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        else:
            gray_image = image

        if len(template.shape) > 2:
            gray_template = cv2.cvtColor(template, cv2.COLOR_BGR2GRAY)
        else:
            gray_template = template

        # 进行模板匹配
        result = cv2.matchTemplate(gray_image, gray_template, cv2.TM_CCOEFF_NORMED)

        # 获取最佳匹配位置
        min_val, max_val, min_loc, max_loc = cv2.minMaxLoc(result)

        # 如果匹配度太低，返回None
        if max_val < 0.5:  # 可调整阈值
            return None

        # 获取模板尺寸
        h, w = gray_template.shape

        # 计算角点位置
        top_left = max_loc
        bottom_right = (top_left[0] + w, top_left[1] + h)
        corners = [
            [float(top_left[0]), float(top_left[1])],
            [float(bottom_right[0]), float(top_left[1])],
            [float(bottom_right[0]), float(bottom_right[1])],
            [float(top_left[0]), float(bottom_right[1])]
        ]

        # 构造单应性矩阵（简单的平移变换）
        H = np.array([
            [1.0, 0.0, float(top_left[0])],
            [0.0, 1.0, float(top_left[1])],
            [0.0, 0.0, 1.0]
        ])

        # 构造返回结果
        result = {
            'corners': [corners],
            'homography': H.tolist(),
            'matches': 1,
            'confidence': float(max_val)
        }

        return result

    except Exception as e:
        print(f"模板匹配错误: {e}")
        return None


if __name__ == '__main__':
    # 测试代码
    import sqlite3

    # 使用相对路径
    mbtiles_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'china_map.mbtiles')
    conn = sqlite3.connect(mbtiles_path)

    # 测试获取瓦片
    center = {'x': 5799, 'y': 3139}
    z = 13
    shape = (7, 7)

    merge_img, x_start, y_start = get_tiles_from_mbtiles(center, z, shape, conn)
    merge_img.save('test_tiles.png')
    print(f"瓦片拼接完成: {merge_img.size}, 起始瓦片: ({x_start}, {y_start})")

    conn.close()
