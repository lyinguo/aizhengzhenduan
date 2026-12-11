# 3. 查看器专用全屏

2026-12-11。已核对参照站的全屏入口；当前内置浏览器点击原站会提示不支持原生全屏。此前本项目仅有适应窗口，确有功能缺口。

新增查看器全屏和退出按钮：优先请求浏览器原生Fullscreen API，宿主不支持或拒绝时进入占满窗口的CSS模式。保留切片、图层、统计、ROI和保存入口，隐藏页标题及底部导览；支持Esc、按钮退出、原生fullscreenchange同步和卸载清理。锁定并恢复原body overflow，没有调用goHome或重新打开切片。

验收：前端构建、静态翻译检查通过；`tools/test_fullscreen.cjs`验证原生成功、API不存在、策略禁用、Promise拒绝及实际目标不匹配；原有模型播放回归通过。浏览器实际进入window回退，查看器边界为(0,0,1280,720)，等于完整窗口。进入前后缩略图中心均为(88,66)，没有复位；原0.17倍率因容器尺寸变化调整至0.16，退出恢复0.17及完全相同的缩略视口。全屏内框选1218×609像素ROI、真实统计200个已分类网格；Esc退出仍保留ROI，清除正常；再次进入并使用退出按钮成功恢复body overflow。真实原生全屏在当前宿主未实测，只有API契约测试，不能声称跨浏览器全部通过。

截图`D:/code-lv/outputs/wish-parity-round2/round3-03-fullscreen.jpg`。本项只更新Web，后端/worker/数据库/模型容器不变；后端沿用第2项119通过、1可选跳过的回归结果。Web镜像`lamina-workbench-web:gaps03-fullscreen-20261211`，SHA256 `75df76ed6a42af859005d036bfce3d28beb90d98c9094c9d624c2da6910deab5`。部署回滚配置`compose.before-gaps03-fullscreen.json`。
