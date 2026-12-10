# 第 2 项：H&E → HER2 虚拟染色的商业资源阻塞

核验日期：2026-12-10；本项目用途已确认为商业产品、收费服务或商业交付。

| 必填字段 | 实际结论 |
|---|---|
| 功能编号 | 2 |
| 功能名称 | H&E → HER2 虚拟染色，不是 HER2 状态二分类 |
| 当前完成情况 | 未实现；没有提供虚构的 IHC 图像。 |
| 已完成内容 | 找到 BCI 官方已训练转换权重；检查真实配对数据、输入分辨率、预处理、推理入口与许可证；继续核查 HER2match 和 PixCell。 |
| 缺少内容 | 可覆盖本项目商业开发、收费部署及必要验证的模型和配对数据授权。 |
| 失败原因 | BCI 数据使用条款禁止商业目的使用数据及派生工作；HER2match 数据为 CC BY-NC-SA 4.0；PixCell-1024 官方模型卡为 CC BY-NC-ND 4.0，明确排除产品开发与商业服务。不能用代码仓库可读或代码 BSD 许可证代替数据/权重用途核验。 |
| 已尝试方案 | BCI/PyramidPix2pix 官方权重与代码；HER2match 配对重染数据及独立训练可能性；PixCell 虚拟染色路径；MITEL-UNIUD/HE2HER2。 |
| 失败证据 | BCI v1.0 的 `trained_on_BCI.zip` 确实存在，GitHub 资产元数据为 75,031,230 字节；`BCI_LICENSE.md` 实际含非商业和派生使用限制。Zenodo 15797050 元数据的许可为 `cc-by-nc-sa-4.0`。PixCell 官方模型卡直接标注非商业；HEROHE 的 HE2HER2 是状态识别任务，并非图像转换任务。 |
| 替代方案 | 向相关权利人取得商业许可；或使用已有商业授权的配对 H&E/IHC 数据独立训练和验证。本轮没有发现已核验且可直接商业部署的替代转换资源。 |
| 下一步方案 | 核实商业权重及训练数据授权链后，适配倍率/归一化、滑窗推理、图像拼接、预测标识、保存与历史；用独立配对测试集检验结构和染色一致性。 |
| 整体影响 | 缺少 HER2 虚拟预测模态，影响完整多模态验收；不影响切片浏览、ROI、已有分类及报告。任何现有功能都不能据此输出真实 IHC 结果或实验 HER2 状态。 |
| 当前状态 | 待商业授权或合法替代资源；真实转换业务未完成。 |

## 原始来源

- [BCI 官方代码、预处理及训练/推理说明](https://github.com/bupt-ai-cz/BCI)
- [BCI 官方训练权重发布](https://github.com/bupt-ai-cz/BCI/releases/tag/v1.0)
- [BCI 数据许可](https://github.com/bupt-ai-cz/BCI/blob/main/BCI_LICENSE.md)
- [HER2match 原始数据及许可](https://zenodo.org/records/15797050)
- [PixCell-1024 官方模型卡和用途限制](https://huggingface.co/StonyBrook-CVLab/PixCell-1024)
- [HE2HER2 状态预测项目](https://github.com/MITEL-UNIUD/HE2HER2)：已排除任务不匹配的替代。

本记录不声称 BCI 权重缺失、不声称 GPU 不能运行，也没有伪造下载失败。实际阻塞是当前商业用途缺少充分授权。
