# 结直肠图块训练数据

在后台「模型训练」点击「新建训练」，选择组织分析或肿瘤分析。确认训练、验证、测试数量后，可通过「查看样本与标注」核查图块。原有的 28 像素版本可通过「使用本机结直肠九分类数据训练」进入。只有本地权重和数据同时通过检查时才会出现此入口。

## 公开数据与适用范围

使用 [MedMNIST+ 公开发布](https://zenodo.org/records/10519652) 的 PathMNIST 224 像素版本，遵循 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。原作者为 Yang 等，来源包括 Kather 等的 NCT-CRC-HE-100K 与 CRC-VAL-HE-7K。参见[官方标签定义](https://github.com/MedMNIST/MedMNIST/blob/main/medmnist/info.py)。只选取与本平台任务对应的五类，保留原始划分和样本索引。

|原标签|组织分析|肿瘤分析|
|---|---|---|
|adipose|adipose|other|
|lymphocytes|lymphocyte|other|
|normal colon mucosa|normal|other|
|cancer-associated stroma|stroma|other|
|colorectal adenocarcinoma epithelium|tumor|tumor|

仅用于组织图块分类。other 表示其余四种组织，不代表患者无肿瘤。不将碎屑标为坏死。两个任务共用图块，28 像素和 224 像素版本也可能同源，不能合并计算独立样本量或交叉作为外部验证。没有逐像素分割真值，无法确认患者级独立性。

## 管理员复现

在已配置项目数据库、数据目录及本地预置权重的后端环境，从仓库根目录运行。输出文件请放在仓库外的独立目录，使用新文件名。命令只导入数据，不启动训练。

```bash
python tools/prepare_pathmnist_subset.py /tmp/pathmnist-plus.zip --side 224 --count 200
PYTHONPATH=services/backend python tools/import_pathmnist_training.py /tmp/pathmnist-plus.zip --admin-id "$ADMIN_ID"
```

按官方训练、验证、测试三个分区各取前 200 张，读取全部标签并校验 ZIP CRC。图片按 HTTPS 字节区间读取，记录区间和导出图片摘要，未校验整个 12.6 GB 文件的 MD5。只使用管理员自己从官方来源准备的文件。导入经过标准格式校验、解码、去重、版本冻结和当前权重匹配检查。同名同来源版本复用，同名冲突中止。两个版本均匹配才提交数据库事务。

## 2026-12-14 运行记录

600 张中保留 345 张，其中训练 107、验证 111、测试 127。服务器 GPU 以本地 ResNet18 为起点，冻结主干，微调输出层 3 轮，每批 16 张，学习率 0.001。测试在隔离数据库中运行，完成后重新加载权重并单独评估测试集。未发布测试权重，未更改当前演示模型。

|任务|初始验证准确率|最终验证准确率|测试准确率|测试宏平均 F1|
|---|---|---|---|---|
|组织五分类|33.33%|66.67%|75.59%|0.6323|
|腺癌上皮与其他组织|57.66%|75.68%|82.68%|0.7413|

初始指标基于已适配目标类别的分类头。这些指标仅描述本次公开子集的结果，不能用于评价整片分析或临床诊断能力。
