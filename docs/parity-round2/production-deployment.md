# 正式站部署、启动与实际复测入口

2026-12-10，正式站已部署本轮受测版本，不再需要访问隔离站18081。代码仓库main，基础功能提交为 `b50caa365809a7ace3fc9183f4016618af0e4c4b`，随后[门户导航缺陷已独立修复上线](portal-anchor-navigation-fix.md)，并按最新要求[恢复五重洞察及内嵌真实模型](five-perspectives.md)。当前准确源码提交以服务器 `deployment.json` 和仓库后续提交为准。完整16项结论见[最终验收表](status.md)，不应把上线成功理解为肺癌漏检或跨器官覆盖已经解决。

## 运行和启动

2026-12-11后续：[SHG/HER2完整覆盖与视野修复](stain-coverage-view-fix.md)。显示模式切换不再触发ROI定位；合成演示片已通过原API和真实权重补算6001×4503整片结果，两项覆盖100%。API/worker统一配置像素上限32000000，其余原数据保留。

2026-12-11后续：[修复演示突然放大](playback-view-fix.md)。顶部只轮播已保存模型并保持视野，四步引导手动执行。仅更新Web，API/worker、数据库及模型服务不变。

2026-12-11更新：[修复旧SHG/HER2叠加无显示及局部结果定位](legacy-stain-overlay-fix.md)，完整服务器101项回归、原链接实际浏览器及PNG导出验收通过；原预测和五项入口保留。

- 服务器现有Web端口8080，本机现有SSH隧道转发至18080：[首页](http://127.0.0.1:18080/)、[登录](http://127.0.0.1:18080/console/login)。现有账号和认证配置保留，没有更改密码。
- 当前发布目录 `/home/su/mzh/releases/functional-20261210-round2/`。正式运行配置是该目录内 `compose.runtime.json`，权限0600；包含现有私有配置，不提交Git。
- 当前已经运行。需要恢复服务时，在服务器执行下列命令；不需要重新下载权重或重建镜像。

```bash
/home/su/mzh/releases/functional-20261210-round2/start.sh
# 等同于：
docker compose -p lamina-workbench \
  -f /home/su/mzh/releases/functional-20261210-round2/compose.runtime.json \
  up -d --no-build
```

如本机18080隧道关闭，可在Windows终端运行以下命令并保持该终端打开；如果端口已有转发，不要重复占用。

```powershell
ssh -N -F NUL -o IdentitiesOnly=yes -o ExitOnForwardFailure=yes -i C:\Users\lyg\.ssh\su8040_key -p 8040 -L 18080:127.0.0.1:8080 su@123.206.96.155
```

## 可直接复测的真实公开研究项目

登录后打开项目 **公开研究样例（模型验收）**，ID `f0c368f8-7d60-4c37-8a4f-b04f8df56da3`。其中5张切片为公开研究数据，不是患者隐私数据；没有用静态结果图代替模型任务。

| 入口 | 实际保存内容 | 正式任务 |
|---|---|---|
| [SHG](http://127.0.0.1:18080/viewer?project=f0c368f8-7d60-4c37-8a4f-b04f8df56da3&slide=3b382185-3c15-4d27-8cfb-0bde127c189c&model=virtual-shg) | 作者HE原生768×768裁块；589824像素，CPU3.238秒；原始float32预测标准差0.09820；ZIP22文件 | 6ca496c5-3be8-4ad6-a45c-2cd294da27e0 |
| [HER2](http://127.0.0.1:18080/viewer?project=f0c368f8-7d60-4c37-8a4f-b04f8df56da3&slide=81882875-64e8-4f0a-9bce-ab14688e9212&model=virtual-her2) | BCI官方真实HE 1024×1024，CPU2.751秒；ZIP30文件；预测偏淡和纹理问题如实保留 | 09328ade-fa91-4060-a836-19cec8576384 |
| [肺34](http://127.0.0.1:18080/viewer?project=f0c368f8-7d60-4c37-8a4f-b04f8df56da3&slide=423f3596-1c9e-44a5-96ae-4d1b82783748&model=lung) | WSSS4LUAD真实图/原始索引GT；肿瘤IoU 0.662939；ZIP47文件 | d5bb67ac-ff5b-41aa-909a-7110af90c6c8 |
| [九类组织](http://127.0.0.1:18080/viewer?project=f0c368f8-7d60-4c37-8a4f-b04f8df56da3&slide=5e16e125-6651-4574-bfb7-27fc071dda16&model=fine) | 公开COAD HE 1024×1024；25图块；36/28/16/16/4为图块占比，不是细胞或原始像素面积 | 726f1b5a-e31f-4b0f-99bc-20fb0281b7e3 |
| [五类细胞与报告](http://127.0.0.1:18080/viewer?project=f0c368f8-7d60-4c37-8a4f-b04f8df56da3&slide=5e16e125-6651-4574-bfb7-27fc071dda16&model=nuclei) | 同一真实COAD；825实例，435肿瘤性/40炎性/11结缔/339死亡/0上皮；计数相符但分型无GT验收 | e4803e7b-7dec-420e-ac97-2c3c808441c2 |
| [肺08已知漏检](http://127.0.0.1:18080/viewer?project=f0c368f8-7d60-4c37-8a4f-b04f8df56da3&slide=e33f665d-7d91-4e71-a4ad-48e972588117&model=lung) | 专门保留的失败样例，肿瘤IoU 0；可直接重现未解决问题 | 95116498-9f71-497f-afc4-af418431ad55 |

实际操作：选择“原始切片/结果叠加/滑动对比”，缩放平移并框选矩形ROI，在“分析”提交相应真实模型；等待任务完成后看图例、范围及统计。没有保存结果的模型卡明确显示无结果，不会生成假图。巨幅切片先选ROI；SHG默认400万像素上限，其他专用模型默认1600万。

报告入口：在COAD页选择“AI解读”，历史中选择报告 `82abb7cd-69d7-4668-9a41-549bde9bb406`，可查看真实本机引擎、追溯和两张证据图；点击“定位证据区域”跳转。切换英文可查看动态报告、指标、补充资料与证据选择依据；“查看原文”返回保留原文。中英文各PDF、Markdown、HTML均实际导出。

- 实际引擎 `llm:lamina-report`，Qwen3-4B Q4_K_M，提示版本v7；两条来源任务为上述组织/细胞任务。
- 原始报告SHA-256 `22106602f14e0d83e5a607b8453fbdaf76c790412d73b4f358f53ac1bb3f4bc9`，翻译与导出后不变；最新54条翻译追溯，首次长报告英文约84.5秒，已有缓存可复用。
- 报告历史默认保留24小时；过期后需要按当前任务重新生成，不承诺长期归档。保存的切片和模型任务可用于重新生成。
- 中文PDF3页、英文PDF4页全部渲染检查，原文/语言切换及实际浏览器下载通过。任意医学机器译文仍须人工复核。

## 实际镜像与服务

| 服务 | 实际镜像 | 镜像ID |
|---|---|---|
| api / worker | lamina-workbench-api:stain-overlay-20261211 | 693445c78a6c17b16e6732052357408267112ee78ab07eeb5c0b8fd1e4b526e8 |
| web | lamina-workbench-web:stain-coverage-20261211 | 44d11c6661eb1f7ed30cccb44f88470a376349718a60b2020def0f57863afded |
| report-llm | lamina-report-llm:b12977 | bf168ef701f2ad4370784ce8c4eaf698cfb7020b82328d0d7df9c69be218e8bd |
| hovernext | lamina-hovernext:round2 | a7e6e6812ac54c6bd8bda99ca297a36b7988b7047d01c92acf30ad36bd3473de |
| mysql（原容器） | docker.m.daocloud.io/library/mysql:8.0 | 6cd09145362dfe6831b14545de3d5fd6cc75c37cfd6ef8561429c1fc73518b39 |

模型服务只有Compose内部网络，没有主机映射端口。权重只读挂载自 `/home/su/mzh/ai-assets-round2`，不在Git或应用镜像中。Nginx动态解析API容器地址，长翻译代理超时900秒。原MySQL和数据卷保留，未随修复重建；API更新前核对没有活动任务。

## 机器能力与验收边界

EPYC 7302，16核32线程，约31.2GiB内存；4×AMD MI50 32GB，ROCm6.3.3已安装。**应用PyTorch为CPU版本，本轮全部模型和LLM用CPU验收，MI50/ROCm没有调通验收结论。** 本机CPU报告服务8线程、8192上下文；一次采样约8.31 token/s，不是并发或吞吐容量基准。React/TypeScript、OpenSeadragon、FastAPI、SQLAlchemy/MySQL、数据库worker队列架构保留，没有重写应用。

完整服务器测试96 passed /32.62秒；前端构建、语言和元数据检查通过。真实推理与真实公开病理数据验收，与合成交互测试分开记录；不冒充临床准确率。

## 数据保留与回滚资料

| 数据 | 部署前 | 部署后 |
|---|---:|---:|
| users | 2 | 2 |
| projects | 2 | 3 |
| slides | 1 | 6 |
| dataset_items | 144 | 144 |
| jobs | 11 | 17 |
| training_runs | 4 | 4 |
| analysis_reports | 2 | 3 |

新增仅为上述公开研究验收项目、5张切片、6个任务和1份报告。最终核对无排队/运行中任务。

原目录 `/home/su/mzh/web` 保留。上线前备份位于 `/home/su/mzh/backups/functional-20261210-final/`：代码包1,183,437字节、压缩数据库32,160字节、原Compose、镜像及计数。旧镜像未删除。需要回滚代码时可使用保存的旧Compose启动原服务，**不需要覆盖数据库**：

```bash
docker compose -p lamina-workbench \
  -f /home/su/mzh/backups/functional-20261210-final/compose-before.json \
  up -d --no-build
```

该命令不自动删除新增数据，也不自动停止本轮新增内部模型服务。数据库备份仅作为灾难恢复资料，正常代码回滚不导入旧库，避免抹掉上线后的用户操作。隔离验收容器已经停止释放内存，文件、样本和卷保留；没有修改服务器其他业务容器。

最终发布清单由服务器 `deployment.json` 记录源码提交、归档摘要、当前镜像与验收状态。验收截图、下载报告、权重、日志及数据库不进入Git。
