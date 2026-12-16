# dsh-read-aloud · 语音朗读

给 [DeepSeekRuntime](https://github.com/deepseek-ai/deepseek-harness)（DSH）的助手回复加一个**语音朗读**按钮：点一下，用微软 Edge 朗读服务把文字念出来。免费、无需 API key、无需注册账号。

## 功能

- **每条回复单独朗读**：操作条常驻「朗读这条」，只念这一条的内容（不串到其它消息，也不念时间戳、思考过程、工具调用和代码块）。
- **固定入口**：输入框工具栏右侧还有一个常驻的扬声器按钮，一键朗读最新回复。
- **自动朗读**：设置里打开「自动朗读新回复」后，每条新回复生成完自动朗读（默认关闭；刷新页面不会重播历史消息）。
- **进度条**：朗读时按钮变成「暂停 / 进度条 / 百分比 / 停止」，拖动进度条就能跳到任意位置，向前向后都行。
- **断点续读**：暂停、停止、刷新页面或重启应用后，再次点击「继续朗读」会从上次中断的位置接着念；读完后自动清空，下次从头开始。每条回复的进度独立保存。
- **长回复完整朗读**：长文自动按句切成约 300 字的片段，边播边预取下一段，从头到尾完整朗读，不会中途截断。
- **朗读净化**：自动去掉 Markdown 噪音（代码块、链接、标题符号、表格线、加粗星号、URL 等）。
- **设置**：20 个中文神经音色（含粤语、台湾、东北话、陕西话等）和语速 0.5–2.0；启用自动朗读；点「试听」验证网络和音色。改动自动保存。
- **默认安全**：不自动出声，同一时间只会有一条回复在播。

## 安装

> 需要 DeepSeekRuntime 的 **Plugins（插件）** 管理器。当前已在 DeepSeekRuntime `0.3.0-rc.2` 上测试。

### 方式一：从 GitHub 仓库安装（推荐）

打开侧边栏的 **Plugins** 页面，选择安装 / 添加外部插件，填入仓库地址：

```
https://github.com/akaicyou260/dsh-read-aloud
```

### 方式二：下载 Release 压缩包安装

到 Releases 页面下载 `dsh-read-aloud-x.y.z.tgz`，在插件管理器里选择它，或把它的绝对路径填进去：

```
https://github.com/akaicyou260/dsh-read-aloud/releases/download/v0.2.0/dsh-read-aloud-0.2.0.tgz
```

### 方式三：从本地目录安装

把本仓库克隆或解压到任意目录，在插件管理器里填入该目录的绝对路径。

### 方式四：命令行（如果已安装 dsh CLI）

```bash
dsh plugin --profile desktop add https://github.com/akaicyou260/dsh-read-aloud
```

安装完成后按提示刷新 Web 页面；桌面应用若提示需要重启，重启一次即可。

安装后：
- 每条助手回复下方的操作条会出现「朗读这条」；
- 输入框工具栏右侧出现扬声器按钮；
- **设置 → 语音朗读** 里可以调音色、语速和自动朗读。

> 说明：插件第一次加载时会由 DSH 的包管理器安装它的依赖 `ws`（纯 JS，无构建/安装脚本）。

## 使用

| 操作 | 效果 |
|---|---|
| 点「朗读这条」 | 从上次中断处继续；没有记录时从头朗读 |
| 朗读中 | 按钮变成进度条：`[暂停] ━━●━━ 37% [停止]`，可直接拖动进度条跳转 |
| 点暂停 | 暂停在当前句段；再点一次继续 |
| 点停止 | 停止并保存进度，按钮变成「继续朗读」 |
| 读完 | 自动清除进度，按钮恢复「朗读这条」 |
| 输入框右侧扬声器 | 朗读最新一条回复；再点一次停止 |
| 设置 → 自动朗读新回复 | 新回复生成完自动朗读 |

进度条按字符位置估算百分比（不是精确到毫秒的音频时间）；跳到未合成的片段时，会先花 1–2 秒合成再继续。

## 设置

**设置 → 语音朗读**：

| 项 | 说明 |
|---|---|
| 音色 | 默认 `zh-CN-XiaoxiaoNeural`（晓晓）。列表来自 Edge 在线音色表，拉取失败时回退到内置的 20 个中文音色。 |
| 语速 | 1.0 为正常语速，范围 0.5–2.0。 |
| 自动朗读新回复 | 默认关闭。打开后新回复自动朗读，历史消息不会重播。 |
| 试听 | 用一句示例话验证当前音色和网络。 |

改动自动保存（没有「保存」按钮），直接关闭设置面板即可。设置文件位于 `~/.dsh/read-aloud.json`；断点进度保存在浏览器 `localStorage` 的 `dsh-read-aloud:resume` 键中。

Installation has no build scripts: the only dependency is `ws` (pure JavaScript, no install hooks), and the plugin carries its own small Edge Read Aloud client in `lib/edge-tts.mjs`.

## 实现

| 半 | 文件 | 职责 |
|---|---|---|
| Host | `index.js` | 注册 `/read-aloud/*` 路由：`/status`、`/voices`、`/settings`、`/speak`。调用 `lib/edge-tts.mjs` 合成 MP3，失败自动重试 3 次，带 12 条 LRU 缓存。 |
| Host | `lib/edge-tts.mjs` | 自带的轻量 Edge Read Aloud 协议客户端（WebSocket + `Sec-MS-GEC`），只依赖 `ws`，无安装脚本。 |
| Client | `client.js` | 通过插槽在 `conversation.chat.assistant-actions`（每条回复按钮）、`conversation.input.right`（朗读最新）、`conversation.chat.turnTail`（自动朗读）和 `settings.section`（设置页）注册界面；负责分段、播放、进度与断点续读。 |

HTTP 面（同一 Web origin）：

```
GET  /read-aloud/status     当前音色 / 语速 / 自动朗读 / 缓存条数
GET  /read-aloud/voices     中文音色列表（缓存 10 分钟）
POST /read-aloud/settings   { voice?, rate?, auto? }
POST /read-aloud/speak      { text, voice?, rate? } -> audio/mpeg
```

## 已知限制与隐私

- 需要能访问微软 Edge 朗读服务（在线合成，离线不可用）。
- 朗读文本会发送到微软 Edge 在线朗读服务；插件本身不收集、不上传任何数据。
- 协议客户端参考了 MIT 许可的 [msedge-tts](https://github.com/Migushthe2nd/MsEdgeTTS)。如果某次 Edge 连接中断，插件会自动重试该片段。

## 开发与测试

```bash
# 需要 Node.js >= 20
node tests/run.cjs
# 或
npm test
```

测试覆盖：

- 长文按自然边界切段，每段 ≤ 300 字且拼回原文不丢字；
- 从会话数据按 messageId / turn 精确取出某一条回复的正文（跳过思考、工具调用、工具结果）；
- 播放引擎（无头模拟浏览器 Audio / 合成接口）：完整播放、暂停 / 继续、前进 / 后退拖动、停止后继续朗读、切换消息时停止上一条。

打包：

```bash
pnpm pack
```

生成 `dsh-read-aloud-<version>.tgz`，包含 `index.js`、`client.js`、`lib/edge-tts.mjs`、`cordis.patch.yml`、`locale/*.json`、`icon.svg`、`README.md`、`LICENSE`、`CHANGELOG.md`。

## License

[MIT](LICENSE)
