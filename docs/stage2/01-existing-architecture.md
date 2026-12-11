# 第二阶段现有任务与接入基线

2026-12-11。读取原16项、ViewerPage/sources/ProjectPanel、jobs.py、runtime_registry、datasets/models接口、worker/training及模型注册表。沿用原有数据库和worker；不重建系统，不改变五重洞察主入口或原任务定义。

|现有kind|任务及当前模型|当前输入/输出|原加载方式|
|---|---|---|---|
|tissue_mask|组织前景估计，现有图像算法|WSI/ROI→前景标签及覆盖率|worker既有算法|
|tissue_semantic|组织图块分类，ResNet18分类器|图块→类别概率/标签金字塔|当前健康分类部署或指定版本|
|tumor_heatmap|分类器目标类分数热图|图块→uint8热图及统计|复用分类器，不宣称TCGACancerMaps等价|
|nuclei_segmentation|HoVer-NeXt Lizard-Mitosis七类；保留旧SAM结果|区域→实例轮廓、类别/数量/面积|独立服务及配置检查点|
|virtual_shg|UW-LOCI真实SHG生成器|H&E区域→RGB/浮点研究预测|固定配置权重|
|virtual_her2|BCI Attention-U-Net|H&E区域→HER2研究预测|固定配置权重|
|lung_segmentation|ResNet18 U-Net四类肺组织|区域→像素掩码/统计|固定配置权重|
|fine_tissue|PathMNIST ResNet18九类结直肠|物理图块→九类图块预测|固定配置权重|
|patch_index|Phikon等图块特征索引|图块→向量索引|既有嵌入服务|
|similar_patches|既有特征索引检索|查询ROI+索引→相似图块位置|既有检索任务|

这些为现有10个API任务，包含五个主入口内的专用模型与辅助功能，并非新增10个门户类别。数据与模型的类别一对多以这些kind为唯一键。原16项还包含统计、ROI、报告、历史、语言及导出，不把它们伪装成可训练模型类别。

原前端通过/portal获取五个主卡，通过/portal/demo/slides读取已保存结果；公开分析权限委托到真实项目。创建任务使用/projects/{project}/slides/{slide}/jobs，worker运行并落库，查看器不自动重算旧结果。分类器可指定model_version_id；其他研究模型此前主要由环境配置选择。新发布流程必须冻结任务的真实版本，并保留历史结果。

已有分类训练存在严重隔离缺口：缺val时复用train、缺test时复用val，不能拿它作为独立评估。本阶段不可变数据版本和来源分组隔离先行；新训练链路不允许这些回退。已有部署的“健康”检查和实际设备检查保留，但新增门户绑定不修改正式部署。

研究资源：PathMNIST官方[信息文件](https://github.com/MedMNIST/MedMNIST/blob/main/medmnist/info.py)明确train/val/test来源及CC BY 4.0；权重、数据及其训练许可证分别记录。Torchvision[代码许可证](https://github.com/pytorch/vision/blob/main/LICENSE)不自动替代权重/训练数据授权。HoVer-NeXt和BCI非商业、SHG授权未明确等既有限制继续保留，未提供训练适配或配对真值时不开放假训练。
