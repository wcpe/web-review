# Web Review · 网页可视化验收

安装 `browser-review@wcpe` 后，直接让助手通过 Playwright 或 Chrome DevTools MCP 操作网页，录屏、截图并核对检查点。播放器支持步骤跳转、鼠标提示、缩放聚焦、原片和带效果视频下载。

## 安装

0.4.0 起，插件内置 MCP 服务、播放器和本地演示页。无需克隆源码或全局安装 `web-review`。宿主需要能运行 Node.js 22.12+。工具齐全时可以离线工作，缺少工具时首次采集会用到 npm 和网络。

### Codex

```sh
codex plugin marketplace add https://github.com/wcpe/plugin-marketplaces.git
codex plugin add browser-review@wcpe
```

已添加市场时用 `codex plugin marketplace upgrade wcpe` 刷新索引，再安装或更新插件。只启用一个安装来源，避免本地版和市场版重复注册工具。

### Claude Code

```text
/plugin marketplace add https://github.com/wcpe/plugin-marketplaces.git
/plugin install browser-review@wcpe
```

已添加市场时用 `/plugin marketplace update wcpe` 刷新索引。

## 第一次使用

在新会话里试一句“用 Playwright 跑一次内置网页验收示例，展示录屏、截图和可交互卡片”。示例只在本机临时端口提供，包含 3 个步骤、6 个检查点。指定 Chrome DevTools MCP 即可切换驱动。

也可直接向 `run_browser_review` 传入[验收计划](plugins/browser-review/skills/browser-visual-acceptance/references/plan.md)对象。先核对预览和敏感信息，再用 `create_browser_cards` 生成卡片。默认按 `inline[].file` 的顺序内联展示全部片段。仅当用户明确要求 MCP 卡片或宿主弹窗时才调用 `show_browser_review`。具体字段见 [YAML 示例](plugins/browser-review/skills/browser-visual-acceptance/assets/plan.yaml)。

## 浏览器和依赖复用

- MCP 服务随插件启动，列出工具、回看已生成卡片都无需下载。录制时优先查找本机兼容的 Playwright Core 和 Chrome DevTools MCP，支持全局安装、PATH、NODE_PATH 和 npm 的 npx 缓存。版本要求见[工具锁文件](src/tools-lock.json)。
- Playwright 负责启动独立浏览器、截图与原生录屏。DevTools 模式复用本机的官方 MCP 程序，为本轮页面启动独立连接。不会借用其他会话的进程、登录状态或个人标签页。
- 优先使用已有 Playwright Chromium、Chrome 或 Chromium 以及 PATH 中的 FFmpeg 和 ffprobe。缺少时只为当前操作准备必要组件。截图模式无需视频编码器，超出卡片容量的图片需要 FFmpeg 压缩。
- 缺失的工具通过锁定版本和完整性摘要缓存到用户缓存目录下的 `browser-review/`。插件禁用 npm 安装脚本。Chromium 由 Playwright 的安装器按需准备，使用其浏览器缓存。不会在被测仓库写入依赖，也不需要全局 npm 安装。
- 设置 `WEB_REVIEW_OFFLINE=1` 禁止自动准备缺失组件。离线开关只限制依赖下载，真实网页访问仍按计划执行。Linux 需有 Chromium 所需的系统运行库和字体。无法准备必要依赖时会在访问目标前停止。

## 隐私和交付

只执行获授权的操作。隔离浏览器不能回滚服务端写入。初始导航和就绪等待结束后才开始录制，页面影像会保留当时显示的数据。播放器不会自动打码。

- 把本机计划和验收产物放在已忽略的 `.local/` 或 `artifacts/` 中，避免将账号、密钥和真实环境地址写进示例。
- 交付前检查视频、截图、步骤文字和标题。报告和卡片可能内嵌完整媒体，即使只分享一个 HTML 文件也会包含画面。
- 回放在本地生成。调用展示工具会把已选卡片的内容交给当前宿主。


## 开发与兼容命令

开发者可在仓库中执行以下命令。构建产物随插件分发，市场安装不会触发构建。

```sh
npm ci
npm run build:plugin
npm run check:plugin
npm test
codex plugin marketplace add "$PWD"
codex plugin add browser-review@browser-review-local
```

旧的 `web-review` 和 `browser-review` 命令仍可选用。本地源码也支持 `node src/cli.mjs --help`。调整脚本、播放器或依赖后重新构建，提交更新的 `runtime/server.mjs` 和第三方版权声明。

## 独立回放

渲染器是 npm 工作区中的独立包，只直接依赖 Zod。使用现有采集目录可离线更新样式和交付物，不启动浏览器或访问被测站点。

```sh
web-review preview artifacts/first --out artifacts/preview-v2
web-review cards artifacts/first --out artifacts/delivery-v2
```

其他 Node 项目也可以直接导入渲染器。输入目录需要 `review.json` 和其中引用的相对路径素材。视频时间以毫秒计，步骤起止相对整段视频，检查与指针提示相对本步骤。纯截图可用每步的 `screenshots` PNG 列表替代顶层 `video`。

```js
import { renderReview } from '@browser-review/player'
const result = await renderReview({
  dir: 'artifacts/first', out: 'artifacts/report', evidence: 'both',
  // 复核后指定卡片存储目录。省略此项只生成报告。
  cardDir: 'artifacts/cards'
})
```

`index.html` 提供完整回放和过程截图。交付时额外生成 `card.html`、内联片段以及 `cards.json` 分段清单。默认按原画质打包，超限时以清单的 preview 标记为准。独立页面支持播放、分段定位、聚焦、步骤提示和视频下载。MCP 适配器从 `@browser-review/player/mcp` 导出 `registerReviewTools(server, cardDir)`，只按内容摘要读取已交付的卡片。插件 CLI 默认使用 `~/.local/share/browser-review/cards/`。`cards.json` 的 `defaultDisplay` 默认为 `inline`。内联片段不完整时标为 `report`，提供完整报告和原始证据。
