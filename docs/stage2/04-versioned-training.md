# 版本化真实训练（第二阶段模块 3）

支持 ResNet18、ResNet34、MobileNetV3、原生 28px PathMNIST ResNet18 分类训练，以及 LungUNet 像素分割训练。按模型真实能力开放 full/head/scratch；不提供未实现的 LoRA。其他模型保留推理能力，训练入口明确阻塞。

训练固定数据集修订 ID、清单哈希、基础权重 ID/哈希、类别和预处理契约。后台 worker 真正反向传播，记录步数、Loss、逐 Epoch 验证指标、设备与输出。使用验证集选择最佳权重；不读取测试集进行训练或选优。暂停在 Epoch 边界保存优化器、随机数、历史、最佳模型；恢复继续真实检查点。取消、损坏版本、设备不可用均明确失败。产出版本为 pending_evaluation，不能当作上架成功。

## 实际验收

- 服务器完整回归 183 passed、零跳过；包含实际 CPU 梯度更新、暂停/恢复、哈希篡改和接口契约测试。
- 数据来源：[MedMNIST 官方信息](https://github.com/MedMNIST/MedMNIST/blob/main/medmnist/info.py)、[Zenodo PathMNIST](https://zenodo.org/records/10519652)。使用官方三种划分各前 360 张，共 1080 张、9 类；没有把仅下载的 test.npz 当训练数据。
- tools/prepare_pathmnist_subset.py 通过严格 HTTP Range/NPY 解码生成真实小样本 ZIP，来源范围哈希及“未验证完整 NPZ MD5”声明随数据版本保留。完整 NPZ 下载遇到 IncompleteRead，不能声称已校验完整原始包。
- 实际数据版本 566c5fd3-0638-4d36-8c4e-946216a8121f，清单 baae3c44a6f1669b07737d7259e0b9191c245b7254b69ddcd21ae8468ad22a58。
- 真实训练 84e28f0a-f390-4bd6-b0c0-6e9815e1b8d0，CPU/head/2 Epoch/24 steps，训练 Loss 0.0000011897 → 0.0000011818；验证 Accuracy .975、macro F1 .9745。基础模型已预训练，低 Loss 不表示从零学得能力，也不宣称临床准确率。
- 产出 a562be25-316b-4cc0-b343-c5884eee24f9；待独立测试及发布审核。
- 浏览器实际读取成功训练记录；联调发现 MySQL 排序大 JSON 报 1038，已改为只排序 ID 再取版本，避免要求增大服务全局内存。
- 上传 API 成功真实解码 1080 图像。当前自动化浏览器文件选择能打开、setFiles 超时；该步骤不能写成浏览器上传验收通过，继续专项排查。训练配置与记录页面实际联调另行保留截图。

数据集、权重、原始日志与截图均存放 Git 外；代码库仅包含实现、测试和脱敏验收说明。

