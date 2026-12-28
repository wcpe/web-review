---
name: browser-visual-acceptance
description: 用 Playwright 或 Chrome DevTools MCP 执行网页真机验收，录屏、截图、核对检查点并在对话中内联展示可交互回放。也用于复核既有网页验收记录。
---

# 浏览器可视化验收

直接使用插件工具。默认 Playwright，指定 Chrome DevTools MCP 时用 `devtools`。两者都新建隔离 Chromium 页面。不要接管已有标签页，不自行录屏、拼帧或转码。

## 准备与执行

1. 明确授权范围、目标和独立验收标准。未经许可不写入、发送或购买。真实页面用实际地址和控件，只有明确演示时才使用[内置示例](assets/plan.yaml)。
2. 调用 `run_browser_review({plan})`。推荐 YAML，也支持 JSON 文本或对象。只校验时传 `validateOnly: true`，不会打开网页。读取文件时传内容，避免在计划里写入密码、令牌和会话数据。
3. 导航和就绪等待结束后开始采集。若明确要求登录后录制，使用本机获授权的登录准备流程。插件内的 `runtime/review.mjs` 支持本地调用 `startReview(plan, {beforeRecord})`。在回调中核对目标来源、完成登录并确认后台可见。准备失败时抛错终止。MCP 不接受代码，禁止将登录操作放入录制步骤。
4. 检查 `report`、关键帧、点击位置、检查结果和首尾画面。区分页面状态与后台持久化。保留失败、未测和待核对项。超时先核对本轮目录和已保存的素材，避免重复操作。画面不会自动打码，有敏感信息时暂停展示。

## 计划字段

- `url` 为获授权的 HTTP(S) 地址或 `demo`。仅支持单个顶层页面。填写 `title` 和可选的 `summary`。
- `driver` 选 `playwright` 或 `devtools`。后者由 Chrome DevTools MCP 导航、点击、输入和按键，Playwright 负责悬停、定位、断言和录制。
- `evidence` 默认 `both`，也可选 `screenshots` 或 `video`。默认 1280×720，`viewport` 的宽高使用 320 到 2560 之间的偶数。原生录屏上限 30 FPS。
- `ready` 指定就绪控件。定位器用唯一 CSS 字符串或精确的 `{role: button, name: 保存}`。默认单项超时 5000 ms，可调 `timeoutMs`。
- `trials` 按顺序执行。每步有 `label`、可选的 `actions`、必填的 `checks` 和可选的观察时间 `settleMs`。
- 动作支持 `{click: "#save", zoom: 1.8}`、`{hover: ".help"}`、`{fill: "#name", value: 样例}`、`{press: Enter}`、`{wait: "#done"}`、`{waitMs: 300}`。缩放 1～3 倍，绑定实际采集到的指针事件。
- 检查项提供 `label`、`selector` 和一项预期。`text` 匹配可见文字片段，`value` 精确比较，`checked` 和 `visible` 接受布尔值。判断消失前应先确认元素出现过。只填 `label` 时留给人工复核。操作异常后停止后续输入。

## 交付

1. 复核后调用 `create_browser_cards({runId})`。返回的 `report` 指向完整报告，交付目录内有 `cards.json`。已有清单时直接使用。鼠标在实测坐标之间插值。
2. **默认内联回放**。当 `defaultDisplay` 为 `inline` 或旧清单已有内联片段时，按 `inline[].file` 相对交付目录取出片段，核对起止时间。在 Codex 中用 `$visualize` 将各段原样复制到本轮可视化目录，逐段按顺序在最终回复中嵌入，优先宽版。确认播放时进度和画面都在推进。
3. 仅当用户明确要求 MCP 卡片或宿主弹窗时，按 `host[].reviewId` 调用 `show_browser_review`。宿主和内联的分段可能不同。宿主不支持或无法播放时回到内联回放。
4. 附完整报告、适用的 `review.mp4` 和关键截图。内联不可用或 `defaultDisplay` 为 `report` 时说明限制并附独立卡片和原始证据。采集目录保留 `native.mp4` 原生录像。压缩预览不能替代原片。纯截图不宣称验证动效。仅要求保存时不展示。
