# Web Review · 网页可视化验收

让 Codex 或 Claude Code 用真实浏览器操作网页，按步骤检查结果。对话只展示视频卡片，截图仅保留在完整报告和原始证据中。

> 用 Chrome DevTools MCP 测试搜索框。先筛选，再清空，确认列表和顺序恢复。给我视频和可交互卡片。

## 安装

宿主需要 Node.js 22.12 或更高版本。安装 `browser-review` 即可，无需全局命令或项目构建。一个宿主只启用一个安装来源。

**Codex**

```sh
codex plugin marketplace add https://github.com/wcpe/plugin-marketplaces.git
codex plugin add browser-review@wcpe
```

**Claude Code**

```text
/plugin marketplace add https://github.com/wcpe/plugin-marketplaces.git
/plugin install browser-review@wcpe
```

从 0.5.0 或更早版本升级时，先刷新市场索引，再更新 `browser-review@wcpe`。Codex 用 `codex plugin marketplace upgrade wcpe` 刷新，Claude Code 用 `/plugin marketplace update wcpe`。更新插件后新开会话，试试“用 Playwright 验收内置演示页，展示检查点和回放”。

## 使用

- 默认用 Playwright。指定 Chrome DevTools MCP 时，由它负责导航、点击和输入，Playwright 负责定位、断言和录制。每次使用独立 Chromium 页面，不接管个人标签页。
- 默认录屏并截图，也可选单一模式。播放器支持步骤跳转、分段循环、倍速、鼠标和点击提示、平滑聚焦、全屏、原片和带效果视频下载。
- 可提供 [YAML 验收计划](skills/browser-visual-acceptance/assets/plan.yaml)、JSON 或计划对象。查看[完整字段和交付流程](skills/browser-visual-acceptance/SKILL.md)。只校验时将 `run_browser_review` 的 `validateOnly` 设为 `true`，不会访问网页。
- 复核后用 `create_browser_cards` 生成交付报告。有可播放视频时按清单顺序内联播放。只有明确要求宿主视频卡片时才用 `show_browser_review`。
- 从 0.6.0 起，纯截图交付的 `cards.json` 使用 `defaultDisplay: "report"`，`inline` 和 `host` 均为空。视频缺失或播放失败时说明限制并提供完整报告与原始证据链接，不生成或嵌入截图卡片。

**隐私**　隔离窗口不会撤销服务端写入。录屏和报告会保留页面所显示的内容。不要将账号口令、会话数据或私有地址放入示例或公开报告。登录准备须在录制前完成。

## 本地运行条件

插件启动和回看无需联网。首次采集优先复用兼容的 Playwright、Chrome DevTools MCP、Chromium、FFmpeg 和 ffprobe。缺少组件时，在用户缓存中按需准备，可能需要 npm 和网络。Linux 还需要浏览器运行库和字体。`WEB_REVIEW_OFFLINE=1` 禁止自动下载依赖，网页仍按计划访问。

## 维护

从 0.5.1 起，仓库根目录就是插件根目录。[Codex 清单](.codex-plugin/plugin.json) 和 [Claude Code 清单](.claude-plugin/plugin.json) 共用 [技能](skills) 和 [运行时](runtime)。在仓库根目录运行 `node --test tests/*.test.mjs` 完成测试。

本地市场会复制整个插件目录，包括 Git 忽略的文件。试装已提交的版本时，先导出干净副本，避免把工作区中的录屏、配置和依赖复制到插件缓存。以下命令使用独立的 Codex 目录，不影响已启用的正式版。

```sh
(
  set -e
  preview=$(mktemp -d)
  export CODEX_HOME="$preview/codex"
  mkdir -p "$CODEX_HOME" "$preview/plugin"
  git archive HEAD | tar -x -C "$preview/plugin"
  codex plugin marketplace add "$preview/plugin"
  codex plugin add browser-review@browser-review-local
  codex plugin list -m browser-review-local
)
```

0.5.0 起移除独立 CLI 和 npm workspace。录屏、报告与回放共用一份源码。本地集成可从 [review.mjs](runtime/review.mjs) 导入 `readPlan`、`startReview` 和 `render`，从 [player.mjs](runtime/player.mjs) 导入 `renderReview` 离线重建报告。原有验收目录和视频卡片编号仍可使用。旧截图卡片编号不再展示，请查看原报告。

只有更新第三方 SDK、校验器或 YAML 解析器时才使用 [tools](tools)。执行 `npm ci --prefix tools --ignore-scripts` 后，用 `node tools/vendor.mjs` 刷新依赖及许可证，或加 `--check` 核对。该步骤不包含插件源码，安装、日常开发和运行测试均可跳过。
