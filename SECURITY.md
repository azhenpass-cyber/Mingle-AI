# 安全与发布说明

本文说明 Mingle AI 仓库中哪些内容会被版本管理、哪些不会，以及公开到 GitHub 后如何降低被投毒或误传恶意文件的风险。

## 一、仓库里有什么

本仓库只跟踪**源码、配置模板、示例素材、测试脚本和项目文档**。

以下内容已通过 `.gitignore` 排除，不会进入 Git 历史：

- `node_modules/`：依赖目录，由 `npm ci` 重新安装
- `dist/`、`release/`、`release-package/`：构建产物与 Windows 便携包
- `*.exe`、`*.msi`、`*.zip`、`*.7z`、`*.rar`、`*.asar`、`*.dll`、`*.pak`：可执行文件/压缩包
- `state.json`、`images/`、`plugins/`、`plugin-data/`：运行时用户数据
- `.env`、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`.npmrc`：可能的密钥与本地配置
- `workflows/*.local.json`、`workflows/*.private.json`：个人保存的完整提示词/敏感工作流变体（`workflows/moss-real-api.json` 示例已脱敏为中性占位提示词，可随仓库跟踪）
- `改动记录/参考项目分析/_logs/`：参考项目克隆日志（含本机路径）
- 本地测试目录与基线快照

> 说明：`改动记录/` 下的分析文档可能提到开发时的本机路径（如 `E:\codex\...`），但不包含 API 密钥、聊天记录或用户数据。若公开仓库不希望出现这些路径，可在推送前清理或将其加入本地忽略。

### 已实施的安全加固（2026-12-23 第一批）

- 主窗口只允许停留在应用自己的 `dist/index.html`：增加 `will-navigate` / `will-redirect` 拦截与全局 `web-contents-created` 兜底，并禁止挂载 `<webview>`。
- 全部 IPC 注册统一走 `trustedHandle` / `trustedOn`（`main.cjs` + `security.cjs`）：只接受当前主窗口主 frame、且 URL 为应用页面的调用。
- 最小 CSP（`index.html`）：`object-src 'none'; base-uri 'none'; form-action 'none'`；未限制 `script-src`，避免阻断插件 `new Function`。
- 插件 ZIP 解析迁到 `security.cjs`，增加文件 64MB / 单条目 32MB / 总量 256MB / 压缩比 500 倍上限，并使用 `maxOutputLength` 兜底。
- 移除 `plugin:install-file` 任意路径读取通道；`preload.cjs` 不再暴露 `pluginInstallFile`。
- 新增 `scripts/test-security.mjs` 14 项无 GUI 测试，`npm test` 现为 131 项。
- 发布流程：`npm run dist:zip` 固定带 `--publish never`；`npm run release:checksum` 生成 `release-package/SHA256SUMS.txt`（ZIP 与 exe 的 SHA-256）。
- 插件权限确认弹窗增加“插件与宿主同权限运行，可访问本机数据与已保存接口密钥”的知情提示。
- 仍待处理：插件与宿主同主世界（`window.mingle` 对插件可见）、完整 CSP、代码签名、`image:save` 主进程 fetch 收紧、`will-frame-navigate` 子 frame 导航；详见 `改动记录/2026-12-23 安全加固方案.md`。

> 重要：上述导航/IPC/CSP 属于纵深防御，**不是插件隔离**。插件代码仍与宿主页面同权限运行，请只安装可信来源的插件。

### 关于成人内容与 GitHub 政策

GitHub 的 [Sexually Obscene Content](https://docs.github.com/en/site-policy/acceptable-use-policies/github-sexually-obscene-content) 政策禁止色情内容，以及包括文字、图片、动画、计算机生成图像在内的露骨性行为描写；私人仓库同样受 GitHub 服务条款与可接受使用政策约束。艺术、教育、历史、新闻等语境可能有例外，但露骨的性描写本身风险很高，可能被移除内容或限制账号。

因此：

- 仓库只保留脱敏后的 `workflows/moss-real-api.json`（正向提示词为中性占位文本）。
- 完整成人提示词保存在本地忽略文件 `workflows/*.local.json` / `workflows/*.private.json`，不提交、不推送。
- 不要把成人图片、截图或含露骨描写的聊天记录提交到仓库。

## 二、上传到 GitHub 会不会“被传病毒”

需要区分三件事：

1. **Git 仓库本身**：Git 只保存源码和文档，不会自动运行代码。别人把仓库 clone 下来，也不会因为仓库里有源码就自动中毒。
2. **别人向你的仓库写文件**：GitHub 上只有你授予写权限的协作者才能直接推送；其他人只能 fork 或提交 Pull Request / Issue。PR 不会自动进入你的 `main` 分支，只有你点击合并才会改变仓库内容。Issue 里的附件或链接更不会进入仓库。
3. **发布的可执行文件**：真正有风险的是别人下载并运行的 `Mingle AI.exe` / ZIP。GitHub 的恶意软件扫描不是杀毒保证；任何未签名的 Windows 程序都可能被 SmartScreen 拦截，也可能被第三方篡改后重新分发。

因此建议：

- **仓库里不要放 EXE / 安装包 / ZIP**；本项目已通过 `.gitignore` 排除。
- 如需提供下载，把**你自己从可信提交构建**的包放到 GitHub Releases；不要合并或转存别人提供的 EXE/ZIP。
- 当前程序未做代码签名，Windows 会提示“发布者未知”。后续可考虑代码签名，并为每个 Release 附上 SHA-256 校验值。
- 用户如果担心可执行文件，可以按 README 从源码执行 `npm ci && npm run build` 后自行运行。
- 不要把 API 密钥、聊天记录、`state.json`、`images/` 或 `plugin-data/` 提交到仓库；本项目默认不会提交它们。

## 三、协作与仓库安全建议

如果公开仓库：

- 开启 GitHub 账号的 **2FA**。
- 保护 `main` 分支：禁止直接 push、要求 PR 审核、要求状态检查通过。
- 只给可信的人 Write 权限；不要随意添加 collaborator。
- 不要合并来源不明的二进制文件、可执行脚本或大体积压缩包。
- 审查依赖变更（`package.json` / `package-lock.json`）和新增的安装脚本。
- 如果以后启用 GitHub Actions：
  - 使用最小权限的 `permissions`；
  - 第三方 Action 固定到完整 commit SHA，而不是浮动 tag；
  - 不要在 `pull_request_target` 中检出并执行不可信 PR 代码或暴露 Secrets；
  - 需要密钥时使用 GitHub Secrets，不要写进仓库。
- 为 Release 和 Tag 开启保护，避免他人替换发布物。
- 不要把 API key 贴到公开 Issue；反馈 ZIP 默认也不包含当前对话文本与界面截图（需用户手动勾选）。

## 四、漏洞或安全问题反馈

如果你发现安全问题：

- 不要在公开 Issue 里粘贴 API 密钥、聊天内容或用户数据。
- 通过私下渠道联系仓库维护者，并提供最小复现步骤、版本号和必要日志。
- 如果怀疑某个下载包被篡改，请停止运行，记录文件名与 SHA-256，并与官方 Release 的校验值比对。

## 五、提交者身份提示

Git 提交会记录作者姓名和邮箱。如果不想公开个人邮箱，可在本仓库设置 GitHub 提供的 noreply 邮箱，例如：

```powershell
git config user.name "你的 GitHub 用户名"
git config user.email "你的 GitHub 用户名@users.noreply.github.com"
```

或者使用 GitHub 的隐私邮箱设置。提交前可用 `git log --format="%an <%ae>"` 检查。
