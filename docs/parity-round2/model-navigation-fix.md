# 正式环境复验：模型直达链接

正式CMS保留的模型键为 `virtual-shg` / `virtual-her2`，新默认列表使用 `shg` / `her2`。原页面会在异步加载CMS之前用占位列表校验URL，导致有效链接被重置为第一个组织模型。这是正式环境浏览器实测发现的功能问题。

现在等待真实切片和模型配置加载完成后再校验选择；优先按CMS键匹配，同时支持固定能力名称和默认短名，不改写原CMS数据。模型卡片切换仍保留当前视野。

单元检查覆盖旧CMS键、`shg` / `her2`短名、`virtual_her2`能力名、未知模型回退和空列表；生产构建、540项文案检查通过。正式18080实际刷新 `model=virtual-her2` 后，未点击模型卡即自动显示BCI真实HER2结果；`model=shg` 也直接选中UW-LOCI真实SHG结果。原图/预测对比及实际统计正常。

没有用虚拟染色图冒充实测SHG或IHC：模型质量限制仍在各功能文档和结果说明中保留。必要截图在工作目录 `outputs/wish-parity-round2/production-real-shg.jpg` 和 `production-real-her2.jpg`，不提交图像或模型权重。
