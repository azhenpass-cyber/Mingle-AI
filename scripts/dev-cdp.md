# 调试工具（D01~D04 用法）

> 目标：把“临时写 Node/PowerShell 脚本 + 固定等 30 秒”换成一条命令；只连本机 CDP，不碰正式数据。
> 脚本：`scripts/dev-cdp.mjs`（调试）、`scripts/dev-app.mjs`（开发热更新）、`scripts/prepare-test-data.mjs`（测试数据）。
> 纯逻辑测试：`npm run test:dev-tools`（14 项，不启动 Electron）。

## 为什么现在慢

之前每次调试都要：临时写脚本 → 启动 Electron → `Start-Sleep 30` → 再看状态；提示词要等 6 张图全部生成完才能检查；改一行 CSS 要 `npm run build` 再重启。  
本工具把这几步拆成可组合的子命令，并用 **事件/状态轮询代替固定等待**。

## 安全边界

- `launch` 必须显式 `--data <独立测试目录>`，不会默认指向正式数据；`launch` / `dev:app` 的 `--data` 与 `prepare-test-data` 的 `--out` 会拒绝正式数据目录（`%APPDATA%\Mingle AI`）和 `release-package/`，避免误改正式数据或发布版。
- `prepare-test-data` 默认只读正式数据，拒绝 `--source` 与 `--out` 相同（Windows 大小写、软链/联接点也按同一目录处理）；`--out` 同样拒绝正式数据/发布包目录。
- `close` 只关闭本工具记录过 PID 的实例；关闭窗口前会通过页面核对数据目录，与启动记录不一致时只结束记录的 PID，不会去关用户正在用的发布版或 ComfyUI。
- 不输出 API Key；日志只记端口/PID/页面 URL/状态摘要。
- `send`/`set-model`/`stop`/`eval` 会先核对页面数据目录；如果目标窗口是正式数据或发布包，会直接拒绝，避免误改用户正在用的实例。`eval` 会执行你给的 JS（可改数据），只用于测试实例。

## D01 常用命令

```powershell
# 1) 启动独立测试实例（最小化，不抢窗口）；数据目录里需有可用聊天接口
node scripts/dev-cdp.mjs launch --data E:\codex\不重要\_agent-test-cdp --minimized

# 2) 发一条消息并等到“模型回复结束 + 图片任务为空”
node scripts/dev-cdp.mjs send --prompt "继续推进剧情" --wait

# 只想要提示词（D02 dryRun 下不用等图片）
node scripts/dev-cdp.mjs send --prompt "继续" --wait --until prompt

# 3) 看最近 5 轮提示词和验收冲突项（首标签/标签数/角色名/faceless/无衣物/标题长度/张数）
node scripts/dev-cdp.mjs prompts --last 5
node scripts/dev-cdp.mjs prompts --last 5 --json

# 4) 截图、切模型、停止、关闭自己启动的实例
node scripts/dev-cdp.mjs screenshot --out E:\codex\不重要\_agent-test-cdp\shot.png
node scripts/dev-cdp.mjs set-model --model "gemini-3.8-flash"
node scripts/dev-cdp.mjs stop
node scripts/dev-cdp.mjs close
```

其它：`attach --port` 连接已开实例、`state` 看 state.json 摘要、`wait --until done|images|prompt`、`eval --expr` 执行页面表达式排查（可改数据，慎用）。  
`attach` 到非本工具 `launch` 的实例（例如 `npm run dev:app` 启动的）时，`state`/`prompts`/`send`/`wait` 需要加 `--data <数据目录>`（或设置 `MINGLE_USER_DATA_DIR`），否则读不到 `state.json`。

### 等待逻辑

- 不固定 `sleep`：每 400~500ms 轮询“停止按钮是否存在”（生成中）+ 需要时读取 `state.json`。
- 只认本轮新回复：点击发送前记录时间，最后一条消息必须是 `assistant`/`error`（`greeting` 问候语和用户消息不算），`createdAt` 不早于开始时间 500ms 以上，避免把上一轮刚结束的回复或新会话问候语当成本轮结果。
- `--until done`：本轮回复结束（不再 streaming），且没有 queued/running 图片任务。
- `--until images`：同上，并确认本轮已有图片块。
- `--until prompt`：本轮回复结束且已有图片块，不等待图片任务完成（D02 dryRun 时最快）。
- 本轮生成失败（错误消息/error 字段）会立即报错退出；本轮已结束但没有图片块时，`prompt`/`images` 会提前报错，不再空等到超时。
- 超时（默认 180 秒）会打印最后状态并以退出码 2 结束，不会静默挂住。
- 发送后 4 秒内没进入生成，会读界面提示并报错（例如“没配置聊天接口”“被免责声明挡住”）。

### 限制

- `--minimized` 启动时 CDP 仍可用；`Page.captureScreenshot` 在最小化/后台时可能黑图或超时。脚本会尝试通过 CDP 把窗口还原再截一次；仍失败时请去掉 `--minimized` 再启动。
- `send` 依赖界面文案/类名（`.composer textarea`、`.session-row`、`.model-picker-trigger`）；如果改了聊天输入区结构，需要同步改 `scripts/dev-cdp.mjs` 里的选择器。

## D02 提示词测试模式（不出图）

仅开发/测试生效，三重条件缺一不可：

1. Electron 以 `MINGLE_DEV_TOOLS=1` 启动（`dev-cdp launch` 默认会设置；`--no-devtools` 可关）；
2. `state.settings.imageDryRun === true`（`prepare-test-data` 默认写入）；
3. 正式运行（未设置 `MINGLE_DEV_TOOLS`）永远不生效。

效果：模型照常回复并解析 `img` 块/提示词，但**不创建生图任务、不弹提示词确认、自动补图也跳过**；“补足剩余”“重试/改词重画”入口同样被拦截（只提示先关 dryRun）；`prompts` 可直接检查提示词与标签冲突。确认提示词后，关掉 dryRun（重新准备数据或改 `state.json` 的 `settings.imageDryRun=false`）再对少量图真出图。

## D04 一条命令准备测试数据

```powershell
node scripts/prepare-test-data.mjs --out E:\codex\不重要\_agent-test-cdp `
  --worldbook E:\codex\不重要\worldbook-v2-newformat.json --worldbooks only `
  --provider 主接口 --model gemini-3.8-flash --count 6

# 只看计划不写文件（目标已有 state.json 也可预览，不会覆盖）
node scripts/prepare-test-data.mjs --out E:\codex\不重要\_agent-test-cdp --print-only
```

默认：保留接口、角色卡、预设、世界书；清空会话、图片、生图任务、外观档案；设置 `imageRuleSource=worldbook`、`chatImageCount=6`、`imageDryRun=true`、免责声明已确认。  
可选项：`--keep-sessions`、`--keep-images`（连同 `images/` 文件一起保留；默认不复制图片）、`--keep-archives`、`--worldbooks only|keep`（`only` 未配 `--worldbook` 时清空全部世界书并提示）、`--no-dry-run`、`--prompt-confirm`、`--max-tokens`、`--force`（目标已有 state.json 时必须显式覆盖）。  
不会修改源数据、不会输出 Key；头像目录和 `Local State` 会复制（角色卡头像与接口密钥解密才不丢）。只保留会话、不保留图片时会提示会话里的图片块会缺图。

## D03 渲染进程热更新

```powershell
npm run dev:app -- --data E:\codex\不重要\_agent-test-dev --minimized
# 等价于：启动 Vite(5173) + Electron(MINGLE_DEV_URL=http://127.0.0.1:5173/)
```

- 不传 `--data`（且未设置 `MINGLE_USER_DATA_DIR`）时默认用系统临时目录 `%TEMP%\mingle-dev-app-data`；正式数据目录和 `release-package/` 会被拒绝。
- React/CSS 改动热更新，不用 `npm run build`；只有 `main.cjs`/`preload.cjs` 改动需要重启。
- 不设置 `MINGLE_DEV_URL` 时仍加载 `dist/index.html`，生产行为不变；开发地址只接受本机回环端口（安全模块白名单）。
- 生产构建（`vite build`）不会写入开发地址；`MINGLE_DEV_URL` 只在启动进程的环境变量里生效。

## 常见问题

| 现象 | 原因/处理 |
| --- | --- |
| `launch` 报“没有等到 CDP 页面目标” | 看同目录日志；常见是 `dist` 没构建（先 `npm run build`）或数据目录被另一个实例锁住 |
| `launch` / `prepare-test-data` 报“正式数据或发布包目录” | 换独立测试目录（`%TEMP%` 或 `E:\codex\不重要\_agent-test-*`）；工具不会直接操作正式数据/发布版 |
| `send` 后 4 秒报“没有进入生成” | 测试数据没配置聊天接口，或界面被弹窗挡住（加 `--accept-disclaimer`） |
| `send`/`wait` 超时，提示读不到 `state.json` | 连的不是本工具 `launch` 的实例（例如 `dev:app`）：加 `--data <数据目录>` 或设置 `MINGLE_USER_DATA_DIR` |
| 端口被占用 | `--port 9228` 换端口；不要和用户已开的 9227 冲突 |
| `prompts` 说没有会话 | 测试数据清空了会话：先 `send --new --prompt ...` 建新会话，或 `--keep-sessions` 重备数据 |
| 关闭卡住 | `close --force`（只作用于本工具记录的 PID） |
