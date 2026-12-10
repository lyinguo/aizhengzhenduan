# 第 1 项：SHG 当前研究用途阻塞记录

本记录替代“仅因商业用途不可用”的当前结论；此前商业核验保留为历史。用户最新确认用途为科研、教学或个人实验。

| 字段 | 实际结论 |
|---|---|
| 功能编号 | 1 |
| 功能名称 | H&E→SHG 真实虚拟染色 |
| 当前完成情况 | 未实现正式平台功能；资源下载核验完成，不计为模型业务验收 |
| 已完成内容 | 阅读作者公开网络和推理流程；核验官方发布、6 个分支及问题记录；实际下载真实权重和两张作者示例 TIFF |
| 缺少内容 | 尚未核实代码、权重与测试数据可用于本项目集成及再分发的明确条款；现有示例包中提取的是 H&E 输入，尚无已验证匹配的真实 SHG 验证对 |
| 失败原因 | 作者仓库的 GitHub 元数据为 license=null，根目录没有 LICENSE；公开演示说明允许下载运行的意图明确，但本次未找到覆盖平台改编、部署和再分发的资源条款，不能自行称其为 MIT/Apache 或把论文开放许可直接套用到外部权重 |
| 已尝试方案 | 检查 uw-loci/he_shg_synth_workflow 的 README、download.py、model_SHG.py、main.py、v0.1.0 发布和 API；查看分支许可元数据；检查 shg_he_registration、SEFA collagen 等替代方向是否满足 H&E 条件输入 |
| 失败证据 | 官方仓库 API license=null；发布没有附加模型许可文件；所查看分支许可元数据也为空。服务器 HEAD 曾返回 404，但本机真实 GET 返回 206 且下载成功，因此不能把 HEAD 404 作为权重失效证据 |
| 替代方案 | 注册算法需要已有 SHG，不能代替合成；无 H&E 条件的 SHG 生成/编辑不满足本任务。取得明确授权后独立适配原网络，或取得合法配对数据后训练独立模型 |
| 下一步方案 | 向权利人核实研究平台集成、代码改编、模型部署、结果分享和再分发范围；获取匹配的 H&E/SHG 验证对。未获明确指令，不代用户向作者发送邮件 |
| 整体影响 | SHG 分支不可验收，影响 16 项完整复现；切片浏览、现有分类、核分割、HER2、ROI、报告和导出无需依赖 SHG，继续运行。无等价的已验证替代功能；不导致其他核心流程停摆 |
| 当前状态 | 待资源许可核实及验证数据，未完成；不是“权重不存在”，也不是“科研用途一律被禁止” |

## 可复核资源与下载证据

- [作者仓库与公开使用步骤](https://github.com/uw-loci/he_shg_synth_workflow)
- [作者发布](https://github.com/uw-loci/he_shg_synth_workflow/releases/tag/v0.1.0)
- [相关论文](https://doi.org/10.1038/s42003-020-01151-5)
- [官方权重](https://uwmadison.box.com/shared/static/u0h4b39127w3dyrl9gjtcx7wwqm7l8e0.pth)：131,528,139 字节；本次实际下载 SHA-256 `db25debe9240fb08b51cbb9b589d7ecf9cfd347ddde22d18c6fa15ef96987381`。
- [作者测试包](https://uwmadison.box.com/shared/static/nu14p71zs3dxr2eqwf4ckzy1edctpesh.zip)：900,680,547 字节；按 HTTP Range 检查 12 个 TIFF 成员，实际提取 `20x_1.tif`（71,544,376 字节）与 `20x_2.tif`（95,431,594 字节），未把原始测试数据提交 Git。

下载证据保存在本机仓库外 `outputs/wish-parity-round2/resources`。没有添加普通着色替代项，也没有将代码阅读或资源下载当作 SHG 成功推理。
