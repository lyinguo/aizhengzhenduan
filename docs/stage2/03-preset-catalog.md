# 预置模型库与模型版本页

现有类别一对多ModelProfile已接入真实注册模型，保留原SAM/Phikon/分类器、SHG/HER2、HoVer-NeXt、肺分割及PathMNIST。新增三种Torchvision源码架构分别为ResNet18/34和MobileNetV3-Small，不假称源码即已下载病理预训练权重。每个模型可独立创建同类实例和版本；类别/架构不匹配被拒绝。

页面/console/catalog、/console/catalog/:id、/console/model-versions展示类别、架构、来源、代码/权重授权、输入输出、已登记版本、SHA256、真实本地/远程/缺失/哈希不符状态、训练记录和指标。尚无训练适配时明确不可训练，后续训练模块按实际适配开放；LoRA等未实现方式不提供可用入口。新建同架构模型不会伪造检查点。

PathMNIST加入真实原始net检查点转换、3×3原生卷积及28px/-1..1规范，分类器安全加载使用weights_only=True。加载检查确实运行前向，文件存在不等于健康；不支持的独立服务版本不声称已执行本地训练或新模型试推理。

服务器完整180项回归通过、零跳过，37.01秒；其中四种架构真实CPU前向、官方PathMNIST真实权重、篡改哈希拒绝以及类别隔离通过。前端生产构建、650静态文案/939词典通过。正式浏览器过滤fine_tissue，实际调用版本a3c5e0c4-5b1b-4a15-bf78-362718580e3c，返回loaded/real_forward_pass=true、shape[1,9]、SHA64774e5f…、cpu；随后创建独立模型10937646-bdc1-4110-becf-c0ac4f016891，同一类别同时显示基础模型和新模型，新模型无权重时明确显示无已登记权重。

训练尚在下一模块实施，本提交不宣称所有模型已可训练、已通过独立评估或可以上架。截图stage2-catalog-real-check.jpg在工作区，权重和数据不随Git分发。
