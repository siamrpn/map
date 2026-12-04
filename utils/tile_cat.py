from pymongo import MongoClient
import base64
from PIL import Image
import io
import math
import matplotlib.pyplot as plt
import cv2
import numpy as np

def concat_images(images, direction='horizontal'):
    """
    拼接图片
    :param images: 图片列表
    :param direction: 'horizontal' 或 'vertical'
    :return: 拼接后的图片
    """
    # 确保所有图片的模式相同
    if not all(im.mode == images[0].mode for im in images):
        images = [im.convert(images[0].mode) for im in images]
    
    if direction == 'horizontal':
        # 横向拼接
        width = sum(im.width for im in images)  # 总宽度
        height = max(im.height for im in images)  # 最大高度
        
        # 创建新图片
        result = Image.new(images[0].mode, (width, height))
        
        # 粘贴图片
        x_offset = 0
        for im in images:
            result.paste(im, (x_offset, 0))
            x_offset += im.width
            
    else:  # vertical
        # 纵向拼接
        width = max(im.width for im in images)   # 最大宽度
        height = sum(im.height for im in images)  # 总高度
        
        # 创建新图片
        result = Image.new(images[0].mode, (width, height))
        
        # 粘贴图片
        y_offset = 0
        for im in images:
            result.paste(im, (0, y_offset))
            y_offset += im.height
            
    return result
# 图像拼接
def pinjie(im_list,shape):
    ims = []
    imss=[]
    im_list = [im_list[i:i+shape[0]] for i in range(0, len(im_list), shape[0])]
    ims = list(map(lambda x:concat_images(x,'vertical'),im_list))
    imss = concat_images(ims,'horizontal')

    return imss

def get_tiles(xy, z, shape, client):
    """
    获取并拼接瓦片
    :param xy: 中心瓦片坐标 {'x': x, 'y': y}
    :param z: 缩放级别
    :param shape: 瓦片矩阵大小 (width, height)
    :param client: MongoDB客户端
    :return: 拼接后的图片
    """
    # 计算瓦片范围
    x_start = xy['x'] - int(shape[0]/2)
    y_start = xy['y'] - int(shape[1]/2)
    x_end = x_start + shape[0]
    y_end = y_start + shape[1]
    
    # 计算最终图片大小
    tile_w = shape[0] * 256
    tile_h = shape[1] * 256
    
    # 创建新图片
    result_img = Image.new(mode="RGB", size=(tile_w, tile_h))
    
    try:
        db = client['mapdb']
        collection = db['tiles']
        
        # 获取指定范围内的所有瓦片
        tiles = collection.find({
            'x': {'$gte': x_start, '$lt': x_end},
            'y': {'$gte': y_start, '$lt': y_end},
            'z': z
        })
        
        # 创建瓦片字典，用于快速查找
        tile_dict = {}
        for tile in tiles:
            tile_dict[(tile['x'], tile['y'])] = tile['data']
        
        # 遍历并拼接瓦片
        for i in range(shape[0]):
            for j in range(shape[1]):
                x = x_start + i
                y = y_start + j
                
                # 检查是否有该瓦片
                if (x, y) in tile_dict:
                    try:
                        # 读取瓦片图片
                        img_data = io.BytesIO(tile_dict[(x, y)])
                        tile_img = Image.open(img_data)
                        
                        # 确保图片模式正确
                        if tile_img.mode not in ['RGB', 'RGBA']:
                            tile_img = tile_img.convert('RGB')
                        
                        # 粘贴到结果图片上
                        result_img.paste(tile_img, box=(i * 256, j * 256))
                        
                    except Exception as e:
                        print(f"处理瓦片 ({x}, {y}) 时出错: {str(e)}")
                        # 如果处理单个瓦片出错，继续处理其他瓦片
                        continue
        
        return result_img,x_start,y_start
        
    except Exception as e:
        print(f"获取瓦片错误: {str(e)}")
        # 发生错误时返回空白图片
        return Image.new(mode="RGB", size=(tile_w, tile_h)),x_start,y_start
    
def pixel_to_tile_position(pixel_x, pixel_y, start_tile_x, start_tile_y):
    """
    将合成图上的像素坐标转换为瓦片坐标和瓦片内像素位置
    
    参数:
    pixel_x (int): 合成图上的x像素坐标
    pixel_y (int): 合成图上的y像素坐标
    start_tile_x (int): 瓦片起始x坐标
    start_tile_y (int): 瓦片起始y坐标
    
    返回:
    dict: {
        'tile_x': 瓦片x坐标,
        'tile_y': 瓦片y坐标,
        'pixel_x': 瓦片内的x像素坐标(0-255),
        'pixel_y': 瓦片内的y像素坐标(0-255)
    }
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

def tile_position_to_pixel(tile_x, tile_y, pixel_in_tile_x, pixel_in_tile_y, start_tile_x, start_tile_y):
    """
    将瓦片坐标和瓦片内像素位置转换为合成图上的像素坐标
    
    参数:
    tile_x (int): 瓦片x坐标
    tile_y (int): 瓦片y坐标
    pixel_in_tile_x (int): 瓦片内的x像素坐标(0-255)
    pixel_in_tile_y (int): 瓦片内的y像素坐标(0-255)
    start_tile_x (int): 瓦片起始x坐标
    start_tile_y (int): 瓦片起始y坐标
    
    返回:
    tuple: (pixel_x, pixel_y) 合成图上的像素坐标
    """
    # 验证瓦片内像素坐标的范围
    if not (0 <= pixel_in_tile_x < 256 and 0 <= pixel_in_tile_y < 256):
        raise ValueError("瓦片内像素坐标必须在0-255范围内")
        
    # 计算相对瓦片位置
    relative_tile_x = tile_x - start_tile_x
    relative_tile_y = tile_y - start_tile_y
    
    # 计算合成图上的像素坐标
    pixel_x = relative_tile_x * 256 + pixel_in_tile_x
    pixel_y = relative_tile_y * 256 + pixel_in_tile_y
    
    return (pixel_x, pixel_y)

def tileXYToLatLng(x,y,z):
    n = math.pow(2, z)
    lng = x / n * 360 - 180
    lat = math.atan(math.sinh(math.PI * (1 - 2 * y / n))) * 180 / math.pi
    return dict(lng=lng,lat=lat,z=z)

def visualize_matching_result(template_img, target_img, result,path):
    """
    可视化特征匹配结果
    
    参数:
    template_img: 模板图片
    target_img: 目标图片
    result: 匹配结果字典，包含 'corners' 和 'homography'
    
    返回:
    img_with_box: 绘制了匹配结果的图像
    """
    # 转换图像为numpy数组
    img_to_show = np.array(target_img)
    template_to_show = np.array(template_img)
    
    # 获取corners并确保形状正确
    corners = np.array(result['corners']).reshape(4, 2)
    
    # 获取模板图片尺寸
    template_h, template_w = template_to_show.shape[:2]
    template_corners = np.float32([[0, 0], [template_w, 0], 
                                 [template_w, template_h], [0, template_h]])
    
    # 在大图上绘制匹配区域
    img_with_box = img_to_show.copy()
    
    # 绘制四边形
    cv2.polylines(img_with_box, [corners.astype(np.int32)], True, (0,0,0), 50)
    
    # 创建图像
    plt.figure(figsize=(20, 7))
    
    # 显示模板图片
    plt.subplot(131)
    plt.imshow(cv2.cvtColor(template_to_show, cv2.COLOR_BGR2RGB))
    plt.title('模板图片')
    
    # 在模板上画出角点
    for corner in template_corners:
        cv2.circle(template_to_show, tuple(corner.astype(int)), 15, (0, 255, 255), -1)
        cv2.circle(template_to_show, tuple(corner.astype(int)), 20, (0, 0, 0), 2)
    
    # 显示匹配结果
    plt.subplot(132)
    plt.imshow(cv2.cvtColor(img_with_box, cv2.COLOR_BGR2RGB))
    plt.title('匹配结果')
    
    # 在转换后的角点位置画圆点
    for corner in corners:
        cv2.circle(img_with_box, tuple(corner.astype(int)), 15, (0, 255, 255), -1)
        cv2.circle(img_with_box, tuple(corner.astype(int)), 20, (0, 0, 0), 2)
    
    # 绘制匹配区域边界
    cv2.polylines(img_with_box, [corners.astype(np.int32)], True, (255, 255,255), 10)
    
    plt.tight_layout()
    plt.savefig(path, dpi=300)  # 增加DPI以提高清晰度
    plt.close()
    
    return img_with_box


def matching(template, image):
    """
    使用传统模板匹配方法
    
    Args:
        template: 模板图像
        image: 待搜索图像
        
    Returns:
        与原函数相同格式的结果字典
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
        
        # 构造返回结果，保持与原函数相同的格式
        result = {
            'corners': [corners],  # 保持与原函数相同的嵌套结构
            'homography': H.tolist(),
            'matches': 1,  # 传统模板匹配只有一个匹配位置
            'matched_points': (
                [[[0.0, 0.0]], [[float(w), 0.0]], [[float(w), float(h)]], [[0.0, float(h)]]],
                [corners]
            ),
            'mask': [[1]],  # 简单掩码
            'confidence': float(max_val)  # 使用匹配度作为置信度
        }
        
        return result
        
    except Exception as e:
        print(e)
        return None

if __name__ == '__main__':
    # from utils.matching import matching
    import cv2
    import numpy as np
    client = MongoClient('mongodb://localhost:27017/')
    shape = (7,7)
    x=5799
    y=3139
    z=13
    merge_img,x_start,y_start = get_tiles(dict(x=x,y=y),z,shape,client)
    merge_img2,x_start,y_start = get_tiles(dict(x=x,y=y),z,(4,4),client)
    result = matching(template=np.array(merge_img2), image=np.array(merge_img))
    result_image = visualize_matching_result(merge_img2, merge_img,result, path="H:/img/test.png")
    # 检查图像数据
# 确保图像数据是正确的格式再进行转换

    result = matching(template=np.array(merge_img2),image=np.array(merge_img))
    corners = np.array(result['corners'])
    # 确保corners是正确的形状 (4, 2)
    corners = corners.reshape(4, 2)
    print("Corners shape:", corners.shape)
    print("Corners:", corners)
    
    # 获取单应性矩阵
    H = np.array(result['homography'])
    
    # 示例：在模板图片上定义一些点
    template_points = np.array([[i,2*i] for i in range(0,300)])
    

    def transform_points(points,H):
        transformed_points = []
        for point in points:
            # 将点转换为齐次坐标
            p = np.array([point[0], point[1], 1])
            # 应用变换
            p_transformed = H @ p
            # 转换回二维坐标
            p_transformed = p_transformed / p_transformed[2]
            transformed_points.append(p_transformed[:2])
        transformed_points = np.array(transformed_points,dtype=np.int32)
        return transformed_points
    transformed_points = transform_points(template_points,H)
    
    # 可视化匹配结果
    img_to_show = np.array(merge_img)
    template_to_show = np.array(merge_img2)
    
    # 绘制模板图片的四个角点
    template_h, template_w = template_to_show.shape[:2]
    template_corners = np.float32([[0, 0], [template_w, 0], [template_w, template_h], [0, template_h]])
    
    # 在大图上绘制匹配区域
    img_with_box = img_to_show.copy()
    template_to_show[template_points[:,1],template_points[:,0]] = [0,0,0]
    img_with_box[transformed_points[:,1],transformed_points[:,0]] = [0,0,0]
    # 绘制四边形
    cv2.polylines(img_with_box, [corners.astype(np.int32)], True, (0, 255, 0), 3)
    
    # 保存结果
    plt.figure(figsize=(20, 7))  # 增大图像尺寸
    
    # 显示模板图片
    plt.subplot(131)
    plt.imshow(cv2.cvtColor(template_to_show, cv2.COLOR_BGR2RGB))
    plt.title('模板图片')
    # 在模板上画出角点和示例点
    for corner in template_corners:
        # 黄色大圆圈表示角点
        cv2.circle(template_to_show, tuple(corner.astype(int)), 15, (0, 255, 255), -1)  # 黄色填充
        cv2.circle(template_to_show, tuple(corner.astype(int)), 20, (0, 0, 0), 2)   # 黑色边框
    # 在模板上画出示例点
    for i, point in enumerate(template_points):
        # 品红色大圆圈表示示例点
        cv2.circle(template_to_show, tuple(point.astype(int)), 15, (255, 0, 255), -1)  # 品红色填充
        cv2.circle(template_to_show, tuple(point.astype(int)), 20, (0, 0, 0), 2)   # 黑色边框
        # 添加黑色背景的白色标签
        label = f'P{i+1}'
        font = cv2.FONT_HERSHEY_SIMPLEX
        font_scale = 1.5
        thickness = 3
        # 先画黑色背景
        cv2.putText(template_to_show, label, (point[0]+20, point[1]), font, font_scale, (0, 0, 0), thickness + 2)
        # 再画白色文字
        cv2.putText(template_to_show, label, (point[0]+20, point[1]), font, font_scale, (255, 255, 255), thickness)
    
    # 显示匹配结果
    plt.subplot(132)
    plt.imshow(cv2.cvtColor(img_with_box, cv2.COLOR_BGR2RGB))
    plt.title('匹配结果')
    
    # 在转换后的角点位置画圆点
    for corner in corners:
        # 黄色大圆圈表示角点
        cv2.circle(img_with_box, tuple(corner.astype(int)), 15, (0, 255, 255), -1)  # 黄色填充
        cv2.circle(img_with_box, tuple(corner.astype(int)), 20, (0, 0, 0), 2)   # 黑色边框
    
    # 在转换后的示例点位置画圆点
    for i, point in enumerate(transformed_points):
        # 品红色大圆圈表示转换后的点
        cv2.circle(img_with_box, tuple(point.astype(int)), 15, (255, 0, 255), -1)  # 品红色填充
        cv2.circle(img_with_box, tuple(point.astype(int)), 20, (0, 0, 0), 2)   # 黑色边框
        # 添加黑色背景的白色标签
        label = f'P{i+1}'
        font = cv2.FONT_HERSHEY_SIMPLEX
        font_scale = 1.5
        thickness = 3
        # 先画黑色背景
        cv2.putText(img_with_box, label, (int(point[0])+20, int(point[1])), font, font_scale, (0, 0, 0), thickness + 2)
        # 再画白色文字
        cv2.putText(img_with_box, label, (int(point[0])+20, int(point[1])), font, font_scale, (255, 255, 255), thickness)
    
    # 绘制匹配区域边界
    cv2.polylines(img_with_box, [corners.astype(np.int32)], True, (255, 255, 0), 4)  # 加粗的黄色边界
    
    plt.tight_layout()
    # plt.savefig('matching_result.png', dpi=300)  # 增加DPI以提高清晰度
    plt.show()
    plt.close()
    
    # 打印转换前后的点坐标
    print("\n转换前的点坐标：")
    print(template_points)
    print("\n转换后的点坐标：")
    print(transformed_points)
    
    client.close()