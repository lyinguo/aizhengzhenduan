# 问题8：实际算法版本统一

核验属实：旧Job.algorithm_version默认记录平台1.0.0，而结果摘要包含真实算法。列表和结果统一优先返回保存结果的algorithm_version，并单独返回application_version；旧行不改写，只有通用平台版本且尚无结果时算法返回空，不将平台版本冒充算法。新worker成功发布时保存真实算法版本。

前端查看器、任务列表与详情按原文显示算法标识，不送入动态翻译；查看器提供完整title。正式验收中曾观察到带前缀的版本字符串被误译，修正后复验通过。

新增2项版本核心测试通过。候选后端完整回归150通过、零跳过，34.58秒；前端生产构建及技术字段检查通过。正式浏览器在真实COAD切片沿用722×721 ROI重新调用HoVer-NeXt Lizard-Mitosis，任务d8114243-2b33-479a-aa10-98286a81eb5b成功，108实例。数据库、任务列表、详情及摘要均为hovernext-lizard-mitosis-tiny@cpu256-center224-v1。实际查看器与任务中心GDC项目的三条细胞历史任务也显示该原始标识。

截图audit10-algorithm-version-after.jpg、audit10-task-version-after.jpg保留在工作区输出目录，不随Git提交。不改变历史预测内容或将真实推理成功视为准确率验收。
