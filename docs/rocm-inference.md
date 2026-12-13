# GPU 切片识别与排队

工作台新建和重试的十种分析任务统一使用 GPU。兼容旧客户端提交的 auto 和 cpu，写入任务时固定为 cuda。AMD 通过 PyTorch ROCm 使用该设备接口，任务记录的 backend 为 rocm。已完成的历史结果保留原设备。CPU 辅助进程不再领取或执行识别任务，旧 CPU 任务取消后重试会创建独立的 GPU 任务。后台分析设备根据最近 60 秒内通过显卡自检的识别进程统计，排除训练、报告和未自检的进程。训练、评估、服务健康检查和报告生成独立调度。文件读取、解码、轮廓提取与结果写入仍会使用 CPU。

## 调度

四张卡各一个独立进程。配置 Redis 训练服务时默认将 GPU 1 分配给训练，GPU 0、2、3 用于切片分析。每张分析卡能处理组织分析、肿瘤热图、细胞核、肺分割、九类组织、SHG、HER2、前景估计、图块索引和相似检索。后端按创建时间和任务 ID 依次加锁领取，跳过已锁定行。每个进程一次只运行一项任务，完成后再领取下一项。空闲分析卡可以协助处理支持分块的任务。主机内存不超过 18 GiB 时，升级后的调度器最多同时领取两个分析主任务。整片分块保留原有范围与磁盘容量检查。

新任务在数据库排队。没有在线显卡时等待恢复。每张 32 GiB 卡领取前检查可用显存，低于 4 GiB 时清理空闲缓存并复查。在系统提供利用率的情况下，当前负载达到 95% 时暂缓领取。默认每两秒重查。上述阈值是准入条件，不能保证任意大小的模型都能装入显存。执行中发生推理错误会报告失败，可在任务中心手动重试。

阅片器、顶部通知与任务中心区分 GPU 排队、识别、等待磁盘和终态。离开页面不终止排队。切回原切片可查看运行进度，也可从任务中心取消。

## 单机部署

在仓库根目录构建 `docker build --network=none -f services/backend/rocm/Dockerfile -t lamina-workbench-rocm:local .`。仅使用已安装的 Python 3.12 API 基础镜像和 ROCm 镜像。通过 CPU_IMAGE 和 ROCM_IMAGE 指定镜像。前者需包含 /opt/hovernext 下的本地上游代码与依赖，后者须支持目标显卡。模型不随镜像发布。配置 HoVer-NeXt 的本地预置包、相应 profile 和研究服务，GPU 推理由独立子进程在当前卡上运行，权重 SHA256 与类别映射均须通过校验。

使用 services/backend/rocm/configure.py 的 configure(services, image) 在私有 Compose 中配置四个 GPU 进程，继承 worker-native 的环境与依赖挂载。每个进程仅映射一个 render 节点及 /dev/kfd。根据主机核对节点编号。可通过 training_index 选择训练卡，传入 None 保持所有卡用于切片分析。已有私有配置可在确认目标卡空闲后调用 assign_training(services, 1)，并只更新对应服务。训练卡与 CPU 训练进程共用 Redis，按设备分别排队。训练卡默认要求可用主机内存至少 2 GiB、显存至少 4 GiB，资源不足时保留排队状态。

训练页根据最近 60 秒内通过自检的训练进程选择设备。GPU 训练可用时默认选择 GPU，用户可以主动选择 CPU。提交指定 GPU 的任务时若训练进程已离线，接口会拒绝提交。不要将解析出的 Compose 凭据提交到仓库。

## 验收

在断网的一次性 GPU 容器中使用空 SQLite 库、临时 DATA_ROOT 和只读权重。测试容器不挂载线上数据卷。将五个本地预置包只读挂载在 /data/models/presets，并设置 DATA_ROOT=/data，保证细胞核模型能从临时环境找到同一份权重。TEST_GPU_PATCH 指向获授权的 512×512 RGB TIFF。TEST_GPU_TASKS 是逗号分隔的类别，整片分块组设置 TEST_GPU_STREAM=1。启用 WSI_STREAMING_ENABLED 和 RESEARCH_MODELS_ENABLED。运行 tests/test_rocm_inference.py 验证 API、领取、预测、结果和 SHG 缓存复用。tests/test_analysis_devices.py 覆盖显存不足、排队及恢复。小图验证不代表整片耗时或诊断准确率。
