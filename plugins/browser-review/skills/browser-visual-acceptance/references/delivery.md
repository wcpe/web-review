# 交付和复核

预览在 `run_browser_review` 返回的 `report` 路径，结构化记录为本轮目录中的 `review.json`。初始画面、操作和关键检查点均需核对。画面不会自动打码。鼠标轨迹在实测坐标之间插值。

1. 复核后调用 `create_browser_cards({runId})`。返回的 `report` 指向交付目录的完整报告，同目录有 `cards.json`。已生成时直接读取已有清单，不要为重建卡片重复操作页面。
2. `defaultDisplay` 为 `inline` 时，按 `inline[].file` 相对交付目录取出各段，并按 `startMs`、`endMs` 核对完整性。旧清单缺少该字段时仍优先使用 `inline`。在 Codex 中按 `$visualize` 的规范把每段原样复制到本轮可视化目录，使用不同文件名，按顺序在最终答复中嵌入，优先宽版。不要用文件链接、`card.html`、`index.html` 或 `reviewId` 代替内联片段。
3. 仅当用户明确要求 MCP 卡片或宿主弹窗时，按 `host[].reviewId` 顺序调用 `show_browser_review`。宿主和内联的分段可能不同。工具不可用、只显示截图或无法播放时改用内联回放。录屏验收要确认进度和画面都在推进。
4. 附上完整报告、适用的 `review.mp4` 和关键 PNG。`defaultDisplay` 为 `report`、内联不可用或播放失败时说明限制，附已有独立卡片和原始证据，不自动调用 MCP 展示工具。播放器支持原视频和带效果下载。采集目录的 `native.mp4` 保留原生可变帧率录像。压缩预览不能替代原片。纯截图模式不宣称验证了动效。
