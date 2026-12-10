# 第 9 项：真实生成式报告与追溯

状态：真实模型业务闭环已实现并通过本机流程验收；临床正确性、真实病例报告质量和并发容量没有据此获得验收。

后续已使用公开真实肺病理及结直肠组织/细胞结果完成报告复验，并上线正式18080。当前真实报告、两条来源任务、54条翻译追溯和六导出见[正式上线记录](production-deployment.md)。下面合成演示的早期验证不代表最终仅用合成数据，也不构成临床准确率验收。

## 本次实现

- 本机实际运行 Qwen3-4B Q4_K_M，通过固定版本 llama.cpp `b12977` 的 CPU 服务推理。模型为 Apache-2.0；llama.cpp 为 MIT。
- 输入包含选区、已保存的分析指标、模型信息、来源任务、覆盖限制及未经核验的补充资料；保存输入快照，不在日志中打印资料或 API 密钥。
- 每条观察引用 E 编号；按显示精度核验所引用证据的百分比，拦截错误百分比、无证据引用和已识别的组织面积/细胞比例混淆。最多要求模型重新生成一次，再失败则保存失败状态，不回退成规则正文。
- 原始指标表与模型生成正文分别展示。零面积类别不作为“已观测类别”送入语言模型。
- 持久化正文、权重哈希、提示版本、请求哈希、响应 ID、来源任务、token 用量、耗时与校验尝试。前端显示本机模型和人工复核提示；历史及三格式导出含追溯。
- 联调发现 Nginx 会保留已重建 API 容器的旧 IP，甚至访问复用该 IP 的模型服务；改为 Docker DNS 动态解析，实际检查 API 重建后代理及 `nginx -t`。

## 实际验收

| 层级 | 已执行结果 |
|---|---|
| 单元/后端回归 | 隔离容器 **41 passed in 8.25s**，包含 12 个生成约束测试及原报告、ROI、CPU 训练回归 |
| 前端 | TypeScript + Vite 构建和界面词典检查通过 |
| 真实模型 | 官方 2,497,280,256 字节 GGUF 校验通过；CPU 服务实际生成正文，记录响应 ID、token 用量 |
| 整片 | 浏览器提交、worker 生成、读取、刷新后历史及 PDF/MD/HTML 下载成功 |
| ROI | 实际框选 1422 × 642 ROI；最终 v5 报告使用 tumor 83.3992%、前景 100%、热图阈值区域 83.3992%，保留范围不足提示；三格式下载成功 |
| 追溯 | 浏览器展开权重哈希、提示版本、请求哈希、响应 ID 和来源任务，实际有值 |
| 数据范围 | 使用合成演示片已有分析结果进行真实模型业务验收；不是临床准确率验收 |

实测曾发现并加入回归：前景覆盖率与分类构成混淆；百分比四舍五入被过严拒绝；ROI 正文的面积/细胞比例混淆；零面积类别被误写成已检出。自动约束只覆盖已实现的检查，不能保证所有自然语言结论正确，仍须人工复核。

截图保存在本机 `outputs/wish-parity-round2/09-generative-report-accepted.jpg` 和 `09-generative-roi-final.jpg`；权重、下载报告和运行日志未提交仓库。

## 复现与部署

[Qwen 官方模型卡](https://huggingface.co/Qwen/Qwen3-4B-GGUF)；本次权重 SHA-256：

```text
7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5
```

```bash
python tools/download_report_model.py --output ./runtime/report.gguf
# 官方主机网络不可达时可用 --mirror https://hf-mirror.com，仍校验相同摘要。
docker compose -f docker-compose.yml -f compose.ai.yml --profile llm up -d --build
```

不提交的 `.env` 配置：

```dotenv
REPORT_LLM_BASE_URL=http://report-llm:8000/v1
REPORT_LLM_MODEL=lamina-report
REPORT_LLM_LOCAL=true
REPORT_LLM_MODEL_PATH=./runtime/report.gguf
REPORT_LLM_WEIGHTS_SHA256=7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5
REPORT_LLM_TIMEOUT_SECONDS=600
REPORT_LLM_MAX_TOKENS=1800
REPORT_LLM_API_KEY=replace-with-a-private-random-service-key
```

实际采用宿主机编译的固定版本 CPU 二进制装入独立镜像，运行在隔离 Compose 网络，模型服务未开放外部端口。仓库另提供同版本源码多阶段构建文件。模型单独只读挂载，排除在 Git 和 Docker 根构建上下文之外。

未配置模型时只提供明确标注的规则指标摘要；配置后服务失败会报错，不把规则摘要作为生成式成功结果。旧报告保留实际使用的引擎标记。
