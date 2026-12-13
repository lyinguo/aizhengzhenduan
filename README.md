# 癌症AI平台

2026-12-10 第二轮已部署正式站：真实SHG/HER2、研究肺癌分割、九类组织/五类细胞、本机Qwen报告、分析依据证据图及动态双语。见[完整16项验收表](docs/parity-round2/status.md)、[启动与实际测试入口](docs/parity-round2/production-deployment.md)、[未完全解决的问题及影响](docs/parity-round2/remaining-blockers.md)。肺癌漏检、跨器官覆盖与模型质量限制如实保留，不能理解为16项效果全部通过。

2026-12-10 功能修复：ROI 统计/裁剪/解读、报告队列与历史、局部证据、PDF/MD/HTML、演示筛选、自动导览、界面中英文和 PNG。
逐项范围、跳过的模型资源依赖和测试步骤见 [功能修复与验收说明](docs/functional-fixes-20261210.md)。
实际测试数据和浏览器操作记录见 [本次验收记录](docs/validation-20261210.md)。

面向数字病理科研与教学的全切片（WSI）Web 平台：浏览器内导入、浏览、标注、分析与复核全切片，
并提供完整的管理后台（门户内容 CMS、数据集管理、模型管理与训练台）。

> 站点所有输出**仅供科研与教学使用**，不构成诊断意见。

## 1. 架构

```text
浏览器 (React + TypeScript + Tailwind + OpenSeadragon)
   │  同源 /api
   ▼
Nginx (apps/web 容器)  ──反代──▶  FastAPI (api 容器)
                                   │            │
                          MySQL 8.0 (容器)   数据卷 /data
                                   ▲            ▲
                              worker 容器（分析任务 + 训练任务）
```

- **前后端分离**：前端 SPA（`apps/web`），后端 FastAPI（`services/backend`，前缀 `/api/v1`）。
- **数据库**：MySQL 8.0，全部在 Docker 内（`mysql_data` 卷）；业务、权限、任务队列、训练记录、门户内容都在 MySQL。
- **任务队列**：数据库即队列，worker 用 `SELECT ... FOR UPDATE SKIP LOCKED` 领取任务，租约 45 秒、每 10 秒续租。
- **部署**：`docker compose up -d --build`；CPU 与 CUDA 两种分析配置（`--profile cuda`）。
- **模型**：运行时只读取服务器上的本地权重。模型来源及授权以各版本登记信息为准。

## 2. 目录

```text
apps/web/                前端（门户 + 管理后台）
services/backend/        FastAPI 后端、worker、算法与训练
  app/core/              配置、数据库、鉴权、错误模型
  app/models/            SQLAlchemy 实体（MySQL）
  app/routers/           接口：auth/portal/projects/slides/uploads/jobs/datasets/models/admin/system
  app/services/          切片读取、瓦片、分析算法、模型仓库、训练、推理、解读、初始化
infra/                   MySQL 初始化脚本、Nginx 配置
tools/                   generate_demo_slide / download_models / doctor
tests/                   单元测试（黄金样例、切片几何、训练闭环）
docker-compose.yml       MySQL + api + worker(+cuda) + web
```

## 3. 快速开始（Docker Compose）

```bash
cp .env.example .env          # 按需修改密码与镜像源
docker compose up -d --build  # 首次启动会初始化数据并预计算演示结果（数分钟）
docker compose logs -f api
```

- 门户：`http://localhost:8080/`
- 查看器：`http://localhost:8080/viewer`
- 登录页位于 `http://localhost:8080/login`，原 `/console/login` 入口仍可使用。登录成功后进入首页。
- 管理后台位于 `http://localhost:8080/console`。沿用现有用户。首次初始化使用配置的管理员账号，部署前请更换示例账号密码。
- 接口文档：`http://localhost:8080/api/docs`

### 五个预置模型的本地加载

管理员登录后进入「后台工作台 → 预置模型库」，在对应卡片选择「本地加载」。填入 API 容器可见的绝对目录，再点击「加载并测试」。只有模型前向推理和输出检查都通过才保存该项路径、版本、检查时间、依赖版本与输入输出摘要。重新打开可查看上次通过的记录。失败时保留旧配置。

| 卡片 | 默认目录 | CPU 检查 |
|---|---|---|
| 组织分析 | `/data/models/presets/tissue_semantic` | 类别概率及归一化 |
| 虚拟SHG成像 | `/data/models/presets/virtual_shg` | 单通道强度图 |
| 细胞核分析 | `/data/models/presets/nuclei_segmentation` | 本机私有 HoVer-NeXt 服务加载同一目录，核对权重、类别和实例轮廓 |
| HER2虚拟染色 | `/data/models/presets/virtual_her2` | RGB 预测图 |
| 肿瘤分析 | `/data/models/presets/tumor_heatmap` | 提取分类器的 tumor 概率 |

路径限定在 `DATA_ROOT/models/presets` 的直接子目录，拒绝链接及网址。将同一个宿主目录只读挂载到 API、相关分析 worker 和本机细胞服务的 `/data/models/presets`，例如 `/srv/presets:/data/models/presets:ro`。细胞服务使用内部网络名 `hovernext` 或 `hovernext-lizard`。服务端在独立的可写准备环境中，用已登记权重与有权使用的本地 H&E 图块生成标准目录，保留原始登记文件。例子如下。

```sh
python -m app.services.local_presets prepare virtual_shg --weights /existing/model_SHG.pth --sample /existing/he.png
```

该命令只创建新目录，包括 `pretrained/model.pth`、256 × 256 的 `test.png`、`config.yaml` 和可执行的 `deploy.sh`、`test.sh`。配置包含 kind、model、version、weights、sha256、test_image 与 dependencies。可以复制到同级新目录并调整本地依赖版本约束。脚本是固定的离线命令行入口，使用后台运行环境执行。test 只验证，deploy 验证后写入配置。页面验证脚本模板并直接调用同一套 Python 逻辑，不执行目录中的任意代码。没有安装依赖或权重时应在服务器上单独准备，网页下载接口已关闭。

加载仅针对该预置版本和登记摘要。新任务使用匹配的本地配置，单独发布的训练版本及已运行的任务保持原状。两个分类入口可共享相同摘要，路径各自保存。换权重需按版本登记、评估、发布流程操作。加载验证不更改已有门户演示图，也不代表模型准确率达标。

GPU 分析：

```bash
docker compose --profile cuda up -d --build
```

> 国内网络：Docker Hub 不可达时，在 `.env` 中把 `MYSQL_IMAGE` / `PYTHON_IMAGE` / `NODE_IMAGE` / `NGINX_IMAGE`
> 改为可达镜像（例如 `docker.m.daocloud.io/library/mysql:8.0`）。HF 权重默认走 `HF_ENDPOINT=https://hf-mirror.com`。
> 若构建时容器内 DNS 不可用（`Temporary failure in name resolution`），加 `--network=host` 构建镜像：
> `docker build --network=host -t lamina-workbench-api:latest services/backend`、
> `docker build --network=host -f apps/web/Dockerfile -t lamina-workbench-web:latest .`，
> 之后用 `docker compose up -d --no-build`。

## 4. 本地开发

```bash
# 后端
cd services/backend
python -m venv .venv && source .venv/bin/activate
pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt
export DATA_ROOT=./data DATABASE_URL="mysql+pymysql://lamina:lamina@127.0.0.1:3306/lamina?charset=utf8mb4"
uvicorn app.main:app --reload --port 8000
python -m app.worker --device cpu          # 另开终端

# 前端
cd apps/web && npm install && npm run dev  # http://127.0.0.1:5173 ，/api 代理到 8000
```

自检与测试：

```bash
python tools/doctor.py --device cpu
python -m pytest tests -q
```

## 5. 功能

**登录和退出**

- 首页、阅片器、报告打印和工作台使用同一个登录会话。访问演示数据、瓦片和报告接口也需要登录。
- 门户导航显示当前用户名。点击“退出登录”会让当前会话失效，同一浏览器同一站点的其他标签页也会退出。后台任务继续运行。
- 升级时 API 通过现有启动流程创建 `revoked_sessions` 表。该表只保存已注销会话的摘要和过期时间。登录时清理过期记录。

**门户演示**

- 首页和后台预置模型库展示组织分析、虚拟SHG成像、细胞核分析、HER2虚拟染色和肿瘤分析五张卡片。后台的“全部模型与版本”保留原有模型、权重与训练管理入口。
- 卡片读取 `GET /api/v1/portal/model-cards`。点击卡片只打开已保存的结果。优先展示与门户当前版本 ID 一致的任务，其次优先整片。未记录版本或仅有旧版本时标明“查看历史效果”。点击示例数量可查看同一功能下的其他演示切片。
- “加载验证通过”来自该版本最近的 CPU 部署加载和试推理检查。“服务可用”表示独立服务通过身份检查。“按需加载”表示配置权重已校验，不能据此推断模型常驻内存。
- 适用疾病只展示已确认的信息。管理员可在门户内容的站点设置中维护 `model_indications`，按任务标识、模型版本 ID 两层键保存字符串，例如 `{"tissue_semantic":{"<版本 ID>":"<已确认范围>"}}`。未配置或更换版本后显示“待确认”。
- 阅片器支持缩放、平移、结果切换、图层筛选、区域统计、历史结果和保存当前视图。推理入口位于后台的“切片与分析”。

**管理后台（/console）**
- 门户内容管理：站点设置、区块、统计卡、器官与癌种、标注统计与类别、模型展示、演示切片、流程步骤。
- 切片库：分片续传上传、导入校验、缩略图、归档。
- 数据集管理：数据集 CRUD、样本上传与预览、样例数据生成、重新划分、导出清单。
- 模型管理：模型注册表与版本、本地权重检查、**训练台（训练 / 评估 / 部署推理服务）**、在线试用推理。
- 任务中心：分析任务状态、取消、重试、结果查看与 ZIP 导出。
- 用户与权限、总览与审计。

**分析任务（worker）**

| kind | 说明 | 模型 |
| --- | --- | --- |
| `tissue_mask` | 组织前景估计（覆盖率、掩膜） | 颜色 + 3×3 邻域规则（无权重） |
| `tissue_semantic` | 组织语义分割（类别分布） | 训练台产出的图块分类器 |
| `tumor_heatmap` | 肿瘤分布热图 | 同上（阳性类别概率） |
| `nuclei_segmentation` | 细胞核实例分割与分型 | SAM ViT-B（Apache-2.0），缺失时回退分水岭 |
| `patch_index` / `similar_patches` | 图块嵌入索引与相似检索 | Phikon-v2（HF），缺失时回退 ResNet18 特征 |

**样例数据**：`tools/generate_demo_slide.py` 程序化生成 H&E 风格金字塔 TIFF（含 6 类组织真值区域、跨瓦片地标、奇数尺寸、0.25 µm/px 校准）；
训练台样例数据集由该切片按真值类别采样得到，无需外部数据。

## 6. 已知限制

- 细胞核分割与相似检索面向小区域（ROI ≤ 400 万像素）；全片任务仅支持组织前景、语义分割与热图。
- 语义分割/热图依赖已部署的分类模型；未部署时接口返回 `MODEL_NOT_DEPLOYED`。
- 未下载 SAM / Phikon 权重时自动回退到经典算法或 ResNet18 特征，结果中会标注实际使用的模型。
- GPU 路径（`--profile cuda`）需在具备 NVIDIA 驱动与容器运行时的主机上验证。
