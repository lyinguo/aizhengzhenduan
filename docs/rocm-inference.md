# AMD 显卡切片分析

阅片器的设备默认为自动选择。任务创建时，API 按任务类别和是否整片分块，检查最近 60 秒内有心跳且已通过设备计算检查的分析进程。自动模式没有合适的 GPU 时选择 CPU。明确指定 GPU 时缺少进程会报错。已排队或运行中的任务不会仅因更改前端选项自动迁移。

| 进程 | 范围 |
| --- | --- |
| worker-gpu0 | 组织分类、肿瘤热图 |
| worker-gpu1 | 整片 SHG |
| worker-gpu2 | 整片 HER2、整片九类组织 |
| worker-gpu3 | 局部虚拟染色、局部九类组织、肺组织分割、组织分类及热图 |

不同卡可以并行运行不同任务。每个任务由一个进程负责。当前 HoVer-NeXt 服务仍限 CPU。训练队列和模型发布与此路由独立。PyTorch ROCm 使用 cuda 设备接口，运行记录的 backend 字段标明 rocm。

## 单机部署

以项目已安装的 Python 3.12 镜像为基础，使用 `docker build --network=none -f services/backend/rocm/Dockerfile -t lamina-workbench-rocm:local services/backend` 构建。可用 CPU_IMAGE 和 ROCM_IMAGE 构建参数指定本机镜像。先确认 ROCm 镜像支持实际显卡架构并能执行卷积。构建复用 API 依赖及 ROCm PyTorch，启动不下载模型。

在原有私有 Compose 配置中，通过 services/backend/rocm/configure.py 的 configure(services, image) 添加进程。输入为已经解析的服务字典，要求包含 worker-native 及其本地依赖挂载。按机器实际 render 节点调整 GROUPS，每个进程只映射一个 render 节点和 /dev/kfd。配置文件可能包含数据库口令，只在服务器上保存。保留 CPU 进程用于回退。

## 验收

在断网的一次性 GPU 容器中使用独立的空 SQLite 库、临时 DATA_ROOT 和只读预置权重。TEST_GPU_PATCH 指向已获授权的 512×512 RGB TIFF。TEST_GPU_TASKS 是逗号分隔的任务类别，整片分块组设置 TEST_GPU_STREAM=1。挂载相应研究权重，启用 WSI_STREAMING_ENABLED 和 RESEARCH_MODELS_ENABLED。运行 tests/test_rocm_inference.py 验证 API、领取、预测、结果清单和 SHG 缓存复用。抽样数值对照仅用于设备迁移验收。
