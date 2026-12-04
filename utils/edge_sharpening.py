import cv2
import numpy as np
from PIL import Image

def sharpen_image(image):
    """
    对输入图像进行锐化处理
    
    Args:
        image: 输入图像 (PIL.Image 或 numpy.ndarray)
        
    Returns:
        锐化后的图像 (与输入格式相同)
    """
    # 定义锐化核
    kernel = np.array([[-1,-1,-1],
                      [-1, 9,-1],
                      [-1,-1,-1]])
    
    # 如果输入是PIL图像，转换为numpy数组
    is_pil = isinstance(image, Image.Image)
    if is_pil:
        image_array = np.array(image)
    else:
        image_array = image
    
    # 应用锐化
    sharpened = cv2.filter2D(image_array, -1, kernel)
    
    # 如果输入是PIL图像，转回PIL格式
    if is_pil:
        return Image.fromarray(sharpened)
    return sharpened

if __name__ == "__main__":
    import matplotlib.pyplot as plt

    # 设置中文显示
    plt.rcParams['font.family'] = ['SimHei']
    plt.rcParams['axes.unicode_minus'] = False
    
    # 读取图像
    image_path = r"E:\project\map\utils\image.png"
    image = Image.open(image_path)
    
    # 进行锐化处理
    sharpened_image = sharpen_image(image)
    
    # 显示对比
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(10, 5))
    
    ax1.imshow(image)
    ax1.set_title('原图')
    ax1.axis('off')
    
    ax2.imshow(sharpened_image)
    ax2.set_title('锐化后')
    ax2.axis('off')
    
    plt.tight_layout()
    plt.show() 