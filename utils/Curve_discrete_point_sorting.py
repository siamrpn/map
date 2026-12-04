import numpy as np
from scipy.spatial import KDTree
import cv2

from shapely.geometry import LineString,Point
import sys  # 导入sys模块
sys.setrecursionlimit(3000)  # 将默认的递归深度修改为3000

def find_curve_path(points, distance_limit):
    if len(points) == 0:
        return []

    # 构建KDTree
    tree = KDTree(points)
    # 初始化曲线路径
    curve_path = [points[0]]
    remaining_points = set(range(len(points)))
    remaining_points.remove(0)

    # 递归函数来扩展曲线路径
    def extend_curve(current_point_index):
        # 查找当前点附近的点
        nearby_points = tree.query_ball_point(points[current_point_index], distance_limit)

        # 过滤掉已经包含在路径中的点
        nearby_points = [p for p in nearby_points if p in remaining_points]

        if not nearby_points:
            # 如果没有更多的邻近点,结束递归
            return

        # 选择最近的点添加到路径中
        next_point_index = min(nearby_points, key=lambda p: np.linalg.norm(points[p] - points[current_point_index]))
        curve_path.append(points[next_point_index])
        remaining_points.remove(next_point_index)

        # 递归地扩展路径
        extend_curve(next_point_index)

    # 从第一个点开始扩展路径
    extend_curve(0)

    return curve_path

def find_curve_path_set_endpoint(points,endpoint,distance_limit):
    if len(points) == 0:
        return []
    points_list=[[x,y] for x,y in points]
    endpoint_index=[num for num,i in enumerate(points_list) if i==list(endpoint)][0]
    # 构建KDTree
    tree = KDTree(points)
    # 初始化曲线路径
    curve_path = [points[endpoint_index]]
    remaining_points = set(range(len(points)))
    remaining_points.remove(endpoint_index)

    # 递归函数来扩展曲线路径
    def extend_curve(current_point_index):
        # 查找当前点附近的点
        nearby_points = tree.query_ball_point(points[current_point_index], distance_limit)

        # 过滤掉已经包含在路径中的点
        nearby_points = [p for p in nearby_points if p in remaining_points]

        if not nearby_points:
            # 如果没有更多的邻近点,结束递归
            return

        # 选择最近的点添加到路径中
        next_point_index = min(nearby_points, key=lambda p: np.linalg.norm(points[p] - points[current_point_index]))
        curve_path.append(points[next_point_index])
        remaining_points.remove(next_point_index)

        # 递归地扩展路径
        extend_curve(next_point_index)

    # 从第一个点开始扩展路径
    extend_curve(endpoint_index)

    return curve_path

if __name__ == "__main__":
    from draw import show_img_2d
    from color_separation import *
    # from sklearn.impute import IterativeImputer
    img = cv2.imread('../image/image_page_1_img_0.jpeg')
    img2 = img.copy()


    img = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    img3 = color_separation_hsv(img,[[0,5],[160,180]],[[150,255]],[[150,255]],skeleton=False)
    # show_img_2d(img3)
    xs1, ys1 = np.where(img3 == 255)
    img=color_separation_hsv(img,[[0,5],[160,180]],[[150,255]],[[150,255]])

    distance_limit = 3
    xs,ys=np.where(img==255)
    path_s=LineString([Point(x,y) for x,y in zip(xs,ys)])
    img2[xs1, ys1]=255

    # print(path_s)
    show_img_2d(img)

    # D:\project\python\sagnac2\v3\res\_RS_13\result.jpg

    curve_path = find_curve_path(np.array([[x,y] for x,y in zip(xs,ys)]), distance_limit)
    curve_path =find_curve_path_set_endpoint(np.array([[x,y] for x,y in zip(xs,ys)]),curve_path[-1],distance_limit)
    xs = np.flip(np.array(curve_path)[:, 0])
    ys = np.flip(np.array(curve_path)[:, 1])
    img_z=np.zeros_like(img2)
    img_z[xs,ys]=255
    show_img_2d(img_z)
    print(curve_path)
