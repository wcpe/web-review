# 交付和复核

预览在采集目录的 `preview/index.html`，结构化记录为 `review.json`。先看初始帧、操作后界面和关键检查点，涉及隐私时检查完整录像。报告不会自动遮挡输入。播放时的鼠标轨迹为实测坐标间的插值。

复核后生成的 `delivery/cards.json` 包含两组独立清单。MCP 返回同样的 host、inline 和报告路径。

1. 优先按 host 顺序向本插件 MCP 的 `show_browser_review` 逐次传入本次 `reviewId`。宿主支持交互后无需重复内联。点击封面可在支持的宿主打开模态框。
2. 若本会话缺该工具、只回文字或无法展示，用可视化技能将 inline 清单中的各段原样复制到当前对话的可视化目录，按顺序在最终答复展示。宿主与内联的分段边界可不同，按时间范围核对完整性。两者都不可用时提供独立卡片和报告，并说明限制。
3. 附上完整 `delivery/index.html`、适用的 `review.mp4`、关键 PNG。播放器提供原视频与带效果下载。采集目录的 `native.mp4` 保留 Chromium 原生可变帧率视频。压缩预览不能替代原片。仅截图模式不应宣称验证了动效。
4. 交付失败时检查 `delivery` 是否已有报告和卡片。已有 `review.json`、`settings.json` 和原始素材时，可用 `web-review preview 采集目录 --out 新预览目录` 重建报告。复核后用 `web-review cards 采集目录 --out 新交付目录` 生成卡片。两个命令都不重放输入。CLI 和宿主用同一系统账号读取 `~/.local/share/browser-review/cards/`。
