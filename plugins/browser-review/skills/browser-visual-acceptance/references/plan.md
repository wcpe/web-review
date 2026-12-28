# 计划与录制

[可运行的 YAML 示例](../assets/plan.yaml)也可以转为同结构 JSON。MCP 传对象，CLI 传文件。示例仅在本机临时端口提供演示页，针对真实项目时用实际 URL、控件和验收预期替换整个场景。

- `url` 为获授权的 HTTP(S) 页面，或专用示例值 `demo`。不要在地址中放凭据。仅支持单个顶层标签页，隔离配置用完清理。
- `driver` 为 `playwright` 或 `devtools`。后者连接插件启动的浏览器，由 Chrome DevTools MCP 导航、点击、输入和按键，Playwright 共用定位、悬停、断言、录制。没有可接管的外部调试端口参数。
- `title` 必填，`summary` 可选，均会显示在卡片上。`evidence` 可选 `both`、`screenshots`、`video`。默认 1280×720，`viewport: {width: 390, height: 844}` 可测试窄屏布局，宽高使用 320 到 2560 的偶数。原生录屏上限 30 FPS，静态画面帧数可少于播放帧数。
- `ready` 可设置初始页面就绪控件，进入页面并等待就绪后开始录制。定位器用唯一 CSS 字符串或精确匹配的 `{role: button, name: 保存}`。建议对动态页面设置 `ready`。默认单项等待 5000 ms，可用 `timeoutMs` 调整。
- `trials` 顺序执行，每步有 `label`、可选 `actions`、必填 `checks`，可用 `settleMs` 设置断言后的观察时间。无动作可验证初始状态。
- 动作支持 `{click: "#save", zoom: 1.8}`、`{hover: ".help"}`、`{fill: "#name", value: 样例}`、`{press: Enter}`、`{wait: "#done"}`、`{waitMs: 300}`。缩放 1～3 倍，仅绑定实际采集到的指针事件。不要在测试表单中输入机密值。
- 检查项使用 `label`、`selector`，再选一项预期。可用 `text` 包含可见文字、`value` 精确值、`checked` 勾选状态、`visible` 可见性。隐藏也包含元素不存在，需证明消失时先验证初始可见。只有 `label` 表示人工复核。操作异常后停止后续输入，保留未测项。

CLI 覆盖参数可用 `--driver devtools` 或 `--evidence screenshots`。验收失败退出码 2，仍读取预览。运行异常退出码 1，检查目录再处理。运行 `web-review demo --out 新目录` 可验证本机安装。
