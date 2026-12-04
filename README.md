# 地图计算工具 (Map Calculation Tool) v3.8.36

基于 Vue 3 + Leaflet 的地图应用，用于光纤链路路径的 OCR 识别、坐标映射和萨格纳克（Sagnac）效应计算。

## 组成

| 服务 | 入口文件 | 端口 | 说明 |
|---|---|---|---|
| OCR 识别服务 | `ocr-mbtiles.py` | 5000 | Flask；RapidOCR 地名识别、HSV / U-Net 路径提取、坐标转换 |
| 瓦片服务 | `mbtiles-simple-8001.js`（Docker）/ `mbtiles_tile_server_8001.py`（本地） | 8001 | 读取 `china_map.mbtiles` 提供离线地图瓦片 |
| 前端 | `src/renderer/index.html` | 80（Docker）/ 8000（本地） | Vue 3 + Element Plus + Leaflet |

## 运行前准备（以下文件不在仓库中）

| 文件 | 放置位置 | 说明 |
|---|---|---|
| `china_map.mbtiles`（约 2.4 GB） | 项目根目录 | 离线地图瓦片，必需 |
| `best_model_20251010_213120.h5`（355 MB） | `models/` | U-Net 路径分割模型；缺失时 U-Net 功能不可用，其余功能正常 |
| `.env` | 项目根目录 | 复制 `.env.example` 后填写，至少需要 `AMAP_API_KEY` |

## 部署方式

### 方式一：Docker（推荐，用于服务器）

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

访问 `http://<服务器IP>/`。Nginx 将 `/api/tile/` 转发到瓦片服务，将 `/api/ocr/`、`/api/map/` 转发到 OCR 服务。

### 方式二：本地运行

```bash
pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
```

- Windows：双击 `启动所有服务.bat`，停止用 `stop_all_services.bat`
- Linux / macOS：`bash start_all.sh`

浏览器访问 `http://localhost:8000/src/renderer/index.html`。OCR 服务首次启动需加载模型，约 30–40 秒。

## 目录结构

```
ocr-mbtiles.py              OCR 主服务
unet_segmentation.py        U-Net 路径分割
path_midpoint_calculator.py 路径中点 / 端点插值
amap_place_api.py           高德地点检索
multi_map_api.py            高德 / 百度 / 腾讯多源地理编码
config_loader.py, config.yml, ocr_config.py   配置
mercator_utils.py           墨卡托坐标转换
utils/                      OCR、颜色分离、路径图提取、瓦片拼接等模块
The_project_to_be_transplanted/utils/         坐标系转换 (CoordTransform) 等依赖模块
src/renderer/               前端页面、脚本与第三方库
Dockerfile.*, docker-compose.prod.yml, nginx.prod.conf   部署配置
```

## 说明

- 仓库 `.gitignore` 采用白名单模式，只收录实际运行所需的文件。新增文件需要在 `.gitignore` 中放行后才能提交。
- 前端服务地址配置在 `src/renderer/api-client.js`。
