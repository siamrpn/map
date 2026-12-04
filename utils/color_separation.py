import numpy as np
import cv2
try:
    from matplotlib import pyplot as plt
except ImportError:
    plt = None
try:
    from tqdm import trange, tqdm
except ImportError:
    trange = range
    def tqdm(x): return x
from functools import reduce

# 自定义骨架化函数（替代skimage）
def cv2_skeletonize(img):
    """使用形态学操作实现骨架化"""
    skel = np.zeros(img.shape, np.uint8)
    element = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
    temp = img.copy()
    while True:
        eroded = cv2.erode(temp, element)
        opened = cv2.dilate(eroded, element)
        temp_sub = cv2.subtract(temp, opened)
        skel = cv2.bitwise_or(skel, temp_sub)
        temp = eroded.copy()
        if cv2.countNonZero(temp) == 0:
            break
    return skel

def color_separation_hsv_simply(img,Hrange:np.array,Srange:np.array,Vrange:np.array):

    h_imgs=[cv2.inRange(img, np.array([hmin, 0, 0]), np.array([hmax, 255, 255])).copy() for hmin,hmax in Hrange]
    s_imgs = [cv2.inRange(img, np.array([0, smin, 0]), np.array([255, smax, 255])).copy() for smin,smax in Srange]
    v_imgs = [cv2.inRange(img, np.array([0,0 , vmin]), np.array([255,255 , vmax])).copy() for vmin,vmax in Vrange]
    np_or = lambda a, b: a | b
    np_and = lambda a, b: a & b
    hsv_imgs=[reduce(np_or,h_imgs),reduce(np_or,s_imgs),reduce(np_or,v_imgs)]
    hsv_img=reduce(np_and,hsv_imgs)
    return hsv_img

def color_separation_hsv(img,Hrange:np.array,Srange:np.array,Vrange:np.array,DI=1,skeleton=True):

    h_imgs=[cv2.inRange(img, np.array([hmin, 0, 0]), np.array([hmax, 255, 255])).copy() for hmin,hmax in Hrange]
    s_imgs = [cv2.inRange(img, np.array([0, smin, 0]), np.array([255, smax, 255])).copy() for smin,smax in Srange]
    v_imgs = [cv2.inRange(img, np.array([0,0 , vmin]), np.array([255,255 , vmax])).copy() for vmin,vmax in Vrange]
    np_or = lambda a, b: a | b
    np_and = lambda a, b: a & b
    hsv_imgs=[reduce(np_or,h_imgs),reduce(np_or,s_imgs),reduce(np_or,v_imgs)]
    hsv_img=reduce(np_and,hsv_imgs)
    kernel = np.array([
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1]
    ])


    img_temp7 = cv2.dilate(hsv_img, kernel=kernel, iterations=DI)

    #联通区域分析

    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(img_temp7, connectivity=8)
    areas = [stats[i][-1] for i in range(num_labels)]
    areas_sorted = sorted(areas, reverse=1)
    max_index = areas.index(areas_sorted[1])

    #骨架化

    image_filtered = np.zeros_like(img_temp7)
    image_filtered[labels == max_index] = 1
    if skeleton:
        # 使用自定义骨架化函数
        skeleton0 = cv2_skeletonize((image_filtered * 255).astype(np.uint8))
        skeleton = skeleton0

        return skeleton
    else:
        return image_filtered.astype(np.uint8)*255

def Color_distribution_draw(img,save_dir=None):
    def get_colors(img1):

        img_colors = cv2.cvtColor(img, cv2.COLOR_HSV2RGB).copy()
        # print(img_colors[:, :, 0].flatten())
        xs1,ys1,zs1 = img_colors[:, :, 0].flatten(),img_colors[:, :, 1].flatten(),img_colors[:, :, 2].flatten()
        # print(xs1)
        hex_colors = [np.array([x / 255, y / 255, z / 255, 1]) for x, y, z in zip(xs1, ys1, zs1)]
        return hex_colors

    def get_points(img):
        # 假设 img 是一个 NumPy 数组,其中每个元素是一个表示颜色的 (B, G, R) 元组
        # 转换为 (H, W, C) 格式,其中 C 是颜色通道数
        img_array = np.array(img)

        # 使用向量化操作直接从图像数组中提取坐标和颜色值
        xs = img_array[:, :, 0]
        ys = img_array[:, :, 1]
        zs = img_array[:, :, 2]

        return xs, ys, zs

    def img_show_save(elev, azim, img,num):

        hex_colors = get_colors(img)
        fig = plt.figure()  # 创建一个画布figure,然后在这个画布上加各种元素。
        # ax = Axes3D(fig) # 将画布作用于 Axes3D 对象上。
        ax = fig.add_subplot(projection='3d')
        ax.view_init(elev=elev, azim=azim)


        xs, ys, zs = get_points(img)
        # xs,ys,zs=cartesian_to_cylindrical(xs,ys,zs)
        ax.scatter(xs, ys, zs, c=hex_colors, marker='^')

        ax.set_xlabel('H label')  # 画出坐标轴
        ax.set_ylabel('S label')
        ax.set_zlabel('V label')

        # plt.show()
        a=save_dir.with_stem(save_dir.stem+"_"+str(num))
        plt.savefig(a)
        print(a)
    def img_show(elev, azim, img):

        hex_colors = get_colors(img)
        fig = plt.figure()  # 创建一个画布figure,然后在这个画布上加各种元素。
        # ax = Axes3D(fig) # 将画布作用于 Axes3D 对象上。
        ax = fig.add_subplot(projection='3d')
        ax.view_init(elev=elev, azim=azim)


        xs, ys, zs = get_points(img)
        # xs,ys,zs=cartesian_to_cylindrical(xs,ys,zs)
        ax.scatter(xs, ys, zs, c=hex_colors, marker='^')

        ax.set_xlabel('H label')  # 画出坐标轴
        ax.set_ylabel('S label')
        ax.set_zlabel('V label')
        plt.show()
    if save_dir:
        for i in range(4):

            img_show_save(0 * i, 90 * i, img,i)
        for i in range(4):
            img_show_save(90 * i, 0 * i, img,i+4)
    else:
        for i in range(4):

            img_show(0 * i, 90 * i, img)
        for i in range(4):
            img_show(90 * i, 0 * i, img)

if __name__ == "__main__":
    from pathlib import Path
    img_dir=Path(__file__).parents[0] / "img" / "link"
    img_dir1 = Path(__file__).parents[0] / "img" / "img0"
    # save_dir=img_dir / "img0"
    temp=[i for i in img_dir.iterdir()]
    for i in tqdm(temp,total=len(temp)):
        img = cv2.imread(str(i))
        img = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        # print(img[:,:,0].flatten())
        save_dir_img=img_dir1 / (i.stem + ".png")
        Color_distribution_draw(img,save_dir_img)


