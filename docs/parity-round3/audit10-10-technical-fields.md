# 问题10：技术字段错译

正式模型页已复现pytorch→燃烧炉、License unspecified→未指定驾驶证，另有模型键及BSD许可证文本被机器改写。修复后模型键、框架、ID、版本、权重路径和来源仓库按原文呈现；许可证是法律/技术声明，保留原始文本。空值/License unspecified等未知状态用审校词典显示“未声明许可证 / License unspecified”，不暗示已经获得授权。

保护通用技术值pytorch、torchvision、ONNX、ROCm及数值单位，不扩大为禁止翻译所有英文，因此医学描述仍保留原来的本地翻译机制。更新technicalText核心测试覆盖框架、许可证缺省、许可证原文及原数值/医学句子场景，全部通过；597项静态文案/871条词典检查、生产构建通过。

正式浏览器中文复验五个已有模型均显示pytorch，模型键未改写；SHG显示未声明许可证，BCI非商业许可证原文保留。英文复验为License unspecified，并恢复中文。截图audit10-translation-before.jpg及audit10-translation-after.jpg位于工作区输出目录，不随Git提交。仅Web部署，未改写数据库或许可证记录。
