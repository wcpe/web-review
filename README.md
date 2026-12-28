# Web Review · 网页可视化验收

`web-review` 使用 Playwright 或 Chrome DevTools MCP 执行网页验收计划，自动录屏、截图并记录检查点。先在本地复核素材，再生成可交互的回放卡片。两种驱动都会新建隔离的 Chromium 配置并在结束时清理。

主命令为 `web-review`，兼容原命令 `browser-review`。Codex 插件 ID、技能名、MCP 工具名和已有卡片目录保持不变。

## 安装

使用 Node.js 22.12+ 和 npm。视频需要 FFmpeg（libx264 和 AV1 解码）与 ffprobe。仅截图的采集和报告不需要视频工具，超出卡片容量的图片需用 FFmpeg 压缩。

先安装命令和浏览器。Linux 需要 Chromium 运行库与中文字体。已有本地仓库时从仓库根目录的 `npm ci` 开始执行。

```sh
git clone https://github.com/wcpe/web-review.git
cd web-review
npm ci
npx playwright install chromium --only-shell
npm install --global . --ignore-scripts
web-review --version
```

全局命令链接到这个目录，请保留源码和依赖。只用命令行时可直接[验证](#验证)。使用插件时，确认宿主的 PATH 能找到 `web-review`，然后选择下面的一种安装方式。市场分发技能和 MCP 配置，浏览器与命令仍在本机运行。

### Codex

```sh
codex plugin marketplace add https://github.com/wcpe/plugin-marketplaces.git
codex plugin add browser-review@wcpe
```

已有 WCPE 市场时，先用 `codex plugin marketplace upgrade wcpe` 刷新 Git 索引。新会话中使用 `$browser-visual-acceptance`。

### Claude Code

在 Claude Code 中执行以下命令。已添加市场时用 `/plugin marketplace update wcpe` 刷新索引。

```text
/plugin marketplace add https://github.com/wcpe/plugin-marketplaces.git
/plugin install browser-review@wcpe
```

### Codex 本地开发

也可直接从当前仓库安装插件。每个宿主只启用一个来源，避免重复注册同名工具。

```sh
codex plugin marketplace add "$PWD"
codex plugin add browser-review@browser-review-local
```

## 验证

```sh
npm test
web-review --help
web-review demo --driver devtools --out artifacts/first
# 复核 artifacts/first/preview/index.html 后再生成卡片
web-review cards artifacts/first
```

切换驱动用 `--driver playwright`。演示页只在本地临时端口提供。自己的项目参见[计划与断言](plugins/browser-review/skills/browser-visual-acceptance/references/plan.md)和[示例](plugins/browser-review/skills/browser-visual-acceptance/assets/plan.yaml)。MCP 按顺序使用 `run_browser_review`、`create_browser_cards` 和 `show_browser_review`，产物保存在用户目录下的 `.local/share/browser-review/runs/`。CLI 指定独立输出目录，退出码 2 表示存在失败检查。

## 隐私和交付

只执行获授权的操作。隔离浏览器不能回滚服务端写入。初始导航和就绪等待结束后才开始录制，页面影像会保留当时显示的数据。播放器不会自动打码。

- 把本机计划和验收产物放在已忽略的 `.local/` 或 `artifacts/` 中，避免将账号、密钥和真实环境地址写进示例。
- 交付前检查视频、截图、步骤文字和标题。报告和卡片可能内嵌完整媒体，即使只分享一个 HTML 文件也会包含画面。
- 回放在本地生成。调用展示工具会把已选卡片的内容交给当前宿主。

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

`index.html` 提供完整回放和过程截图。交付时额外生成 `card.html`、内联片段以及 `cards.json` 分段清单。默认按原画质打包，超限时以清单的 preview 标记为准。独立页面支持播放、分段定位、聚焦、步骤提示和视频下载。MCP 适配器从 `@browser-review/player/mcp` 导出 `registerReviewTools(server, cardDir)`，只按内容摘要读取已交付的卡片。插件 CLI 默认使用 `~/.local/share/browser-review/cards/`。点击封面时优先请求宿主模态框，无法打开时可直接在卡片内展开。
