#!/usr/bin/env node
/**
 * D01：Mingle AI 统一 CDP 调试工具（无新增依赖）。
 *
 * 用法：node scripts/dev-cdp.mjs <launch|attach|state|send|wait|prompts|set-model|stop|screenshot|eval|close|help> [选项]
 * 说明见 scripts/dev-cdp.md。安全约定：
 *  - 只连本机回环端口；launch 必须显式 --data <独立测试目录>，防止碰正式数据；
 *  - close 只关自己 launch 启动的实例（记录 PID），不杀用户正在运行的发布版；
 *  - 不输出 API Key、不把密码/密钥写进日志或截图目录。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  summarizeState, findSession, extractPromptRounds, formatPromptReport, activeImageTasks,
  isRoundFinished, roundBlocksOf, describeWaitState, parseCliArgs, boolOption, normalizePort,
  samePath, isProtectedDataDir,
} from './dev-tools-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const requireFromRepo = createRequire(path.join(repoRoot, 'package.json'));
const recordRoot = path.join(os.tmpdir(), 'mingle-dev-cdp');
const DEFAULT_PORT = 9227;
const DEFAULT_TIMEOUT = 180;
const CDP_TIMEOUT = 20000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...args) => console.log(...args);
const fail = (message, code = 1) => { console.error(`错误：${message}`); process.exit(code); };

function recordFile(port) { return path.join(recordRoot, `port-${port}.json`); }
function waitFile(port) { return path.join(recordRoot, `wait-${port}.json`); }
function logFile(port) { return path.join(recordRoot, `electron-${port}.log`); }

function readJsonFileSync(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function writeJsonFileSync(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}
function removeFileSync(file) { try { fs.unlinkSync(file); } catch { /* ignore */ } }

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function fetchJson(url, timeoutMs = 2000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return { ok: false, status: response.status, body: null };
    return { ok: true, status: response.status, body: await response.json() };
  } finally {
    clearTimeout(timer);
  }
}

async function listTargets(port) {
  let result;
  try {
    result = await fetchJson(`http://127.0.0.1:${port}/json/list`, 3000);
  } catch {
    // 端口没人监听/连接被拒：交给 connect() 报“没有可用的页面目标”，不要暴露 fetch failed。
    return [];
  }
  if (!result.ok || !Array.isArray(result.body)) return [];
  return result.body;
}

async function pickPageTarget(port) {
  const targets = await listTargets(port);
  return targets.find((target) => target && target.type === 'page' && target.webSocketDebuggerUrl) || null;
}

class Cdp {
  constructor(wsUrl) {
    if (typeof WebSocket !== 'function') throw new Error('当前 Node 没有内置 WebSocket，请使用 Node.js 22.12+。');
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.opened = false;
    this.closed = false;
    this.ws.addEventListener('open', () => { this.opened = true; });
    this.ws.addEventListener('message', (event) => {
      let payload;
      try { payload = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch { return; }
      if (payload.id && this.pending.has(payload.id)) {
        const entry = this.pending.get(payload.id);
        this.pending.delete(payload.id);
        if (payload.error) entry.reject(new Error(`${payload.error.message || 'CDP 调用失败'}（${payload.error.code || ''}）`));
        else entry.resolve(payload.result);
      }
    });
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const entry of this.pending.values()) entry.reject(new Error('CDP 连接已关闭。'));
      this.pending.clear();
    });
    this.ws.addEventListener('error', () => { /* close 事件会跟着来 */ });
  }

  async open(timeoutMs = CDP_TIMEOUT) {
    const deadline = Date.now() + timeoutMs;
    while (!this.opened && !this.closed && Date.now() < deadline) await sleep(30);
    if (!this.opened) throw new Error('CDP WebSocket 连接超时。');
  }

  send(method, params = {}, timeoutMs = CDP_TIMEOUT) {
    if (this.closed) return Promise.reject(new Error('CDP 连接已关闭。'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP ${method} 超时。`)); }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function connect(port) {
  const target = await pickPageTarget(port);
  if (!target) throw new Error(`端口 ${port} 上没有可用的页面目标（先 launch 或 attach，并确认窗口已打开）。`);
  const client = new Cdp(target.webSocketDebuggerUrl);
  await client.open();
  return { client, target };
}

async function evaluate(client, expression, timeoutMs = CDP_TIMEOUT) {
  const result = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, timeoutMs);
  if (result.exceptionDetails) {
    const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text || '脚本异常';
    throw new Error(detail.split('\n')[0]);
  }
  return result.result?.value;
}

const SELECTORS = {
  composer: '.composer textarea',
  sendButton: '.composer .send-button',
  stopButton: '.composer .send-button.stop',
  sessionRow: '.session-row',
  newChat: '.tavo-new-current',
  modelTrigger: '.model-picker-trigger',
  modelDialog: '.model-picker-dialog',
};

function jsClick(selector) {
  return `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing'; el.click(); return 'clicked'; })()`;
}

async function waitFor(client, expression, { timeoutMs = 4000, intervalMs = 100, label = '' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await evaluate(client, expression);
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(label ? `等待超时：${label}` : '等待超时。');
}

async function setReactInput(client, selector, value, { eventName = 'input' } = {}) {
  const expression = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return 'missing';
    const proto = Object.getPrototypeOf(el);
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value') || Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
    const setter = descriptor && descriptor.set;
    if (!setter) return 'no-setter';
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event(${JSON.stringify(eventName)}, { bubbles: true }));
    return 'ok';
  })()`;
  const result = await evaluate(client, expression);
  if (result !== 'ok') throw new Error(`写入输入框失败（${result}）：${selector}`);
}

async function selectSessionByTitle(client, title) {
  const needle = String(title);
  const expression = `(() => {
    const rows = [...document.querySelectorAll('.session-row')];
    const target = rows.find((row) => row.textContent.includes(${JSON.stringify(needle)}));
    if (!target) return 'not-found';
    const button = target.querySelector('.session-select') || target;
    button.click();
    return 'clicked';
  })()`;
  const result = await evaluate(client, expression);
  if (result === 'not-found') throw new Error(`找不到标题包含「${title}」的会话。`);
  await sleep(350);
}

async function ensureDisclaimerAccepted(client) {
  const isOpen = await evaluate(client, `Boolean(document.querySelector('.disclaimer-backdrop'))`);
  if (!isOpen) return false;
  await evaluate(client, jsClick('.disclaimer-check input'));
  await waitFor(client, `(() => { const btn = [...document.querySelectorAll('.disclaimer-actions .save-button')][0]; return Boolean(btn && !btn.disabled); })()`, { label: '免责声明勾选后按钮可用' });
  await evaluate(client, `(() => { const btn = [...document.querySelectorAll('.disclaimer-actions .save-button')][0]; btn.click(); return 'clicked'; })()`);
  await sleep(300);
  return true;
}

function statePathFor({ dataDir = '', record = null } = {}) {
  const dir = String(dataDir || record?.dataDir || process.env.MINGLE_USER_DATA_DIR || '').trim();
  if (!dir) throw new Error('没有数据目录：请加 --data <测试数据目录>（或先 launch）。');
  return { dir, file: path.join(dir, 'state.json') };
}

async function readStateQuiet(dir) {
  try { return JSON.parse(await fsp.readFile(path.join(dir, 'state.json'), 'utf8')); } catch { return null; }
}

function readRecordOrEmpty(port) { return readJsonFileSync(recordFile(port)) || {}; }

/* ---------------- launch / attach / close ---------------- */

async function commandLaunch(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const rawData = String(options.data || '').trim();
  if (!rawData) fail('launch 必须显式指定独立测试数据目录：--data <目录>（不要指向正式数据/发布包目录）。');
  const dataDir = path.resolve(rawData);
  if (isProtectedDataDir(dataDir, { repoRoot })) {
    fail(`--data 指向正式数据或发布包目录：${dataDir}\n请复制到独立测试目录（例如 %TEMP% 或 E:\\codex\\不重要\\_agent-test-*）再调试；本工具不会直接操作正式数据/发布版。`);
  }
  const timeoutMs = Math.max(10, Number(options.timeout) || 60) * 1000;
  const rawDevUrl = String(options['dev-url'] || '').trim();
  const devUrl = rawDevUrl ? requireFromRepo('./security.cjs').normalizeDevUrl(rawDevUrl) : '';
  if (rawDevUrl && !devUrl) fail('--dev-url 必须是带端口的本机回环 http(s) 地址（例如 http://127.0.0.1:5173/）。');
  const devTools = !boolOption(options['no-devtools'], false);
  const minimized = boolOption(options.minimized, false);

  if (!devUrl && !fs.existsSync(path.join(repoRoot, 'dist', 'index.html'))) {
    fail('dist/index.html 不存在：先运行 npm run build（或使用 --dev-url 配合 vite 开发服务器）。');
  }
  const old = readJsonFileSync(recordFile(port));
  if (old && pidAlive(old.pid)) fail(`端口 ${port} 已由本工具启动的实例占用（PID ${old.pid}），先执行 close --port ${port}。`);
  // 同一测试数据目录只能有一个实例（Electron 单实例锁会直接让后启动的进程退出）。
  try {
    for (const name of fs.readdirSync(recordRoot)) {
      if (!name.startsWith('port-') || !name.endsWith('.json')) continue;
      const record = readJsonFileSync(path.join(recordRoot, name));
      if (record && record.port !== port && pidAlive(record.pid) && samePath(record.dataDir, dataDir)) {
        fail(`测试数据目录 ${dataDir} 已有实例在运行（端口 ${record.port}，PID ${record.pid}）：先 close --port ${record.port}，或换 --data。`);
      }
    }
  } catch { /* 记录目录异常不影响启动 */ }
  const inUse = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1500).catch(() => null);
  if (inUse?.ok) fail(`端口 ${port} 已被其它进程占用，换一个 --port 或先关闭它。`);

  await fsp.mkdir(dataDir, { recursive: true });
  fs.mkdirSync(recordRoot, { recursive: true });
  const electronPath = requireFromRepo('electron');
  if (!fs.existsSync(electronPath)) fail(`找不到 Electron：${electronPath}（先在仓库根目录 npm install）。`);
  const fd = fs.openSync(logFile(port), 'a');
  const env = {
    ...process.env,
    MINGLE_USER_DATA_DIR: dataDir,
    ...(devUrl ? { MINGLE_DEV_URL: devUrl } : {}),
    ...(minimized ? { MINGLE_DEV_MINIMIZED: '1' } : {}),
    ...(devTools ? { MINGLE_DEV_TOOLS: '1' } : {}),
  };
  // 从 Electron 编辑器/某些工具链继承的环境会让 electron.exe 退化成 Node 运行（main.cjs 报 app undefined）。
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`], {
    cwd: repoRoot,
    env,
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: false,
  });
  child.unref();
  writeJsonFileSync(recordFile(port), {
    pid: child.pid, port, dataDir, devUrl, devTools, minimized, startedAt: new Date().toISOString(), logFile: logFile(port),
  });

  const deadline = Date.now() + timeoutMs;
  let target = null;
  while (Date.now() < deadline) {
    if (!pidAlive(child.pid)) break;
    target = await pickPageTarget(port).catch(() => null);
    if (target) break;
    await sleep(400);
  }
  if (!target) {
    tailLog(port, 12);
    try { process.kill(child.pid); } catch { /* ignore */ }
    removeFileSync(recordFile(port));
    fail('Electron 启动后没有等到 CDP 页面目标（窗口没起来/被单实例限制/页面报错，见上面的日志）。');
  }
  log(`已启动：PID=${child.pid}  端口=${port}  数据目录=${dataDir}`);
  log(`页面：${target.url}`);
  if (devUrl) log(`开发地址：${devUrl}`);
  log(`日志：${logFile(port)}`);
}

function tailLog(port, lines = 10) {
  try {
    const raw = fs.readFileSync(logFile(port), 'utf8').trim().split(/\r?\n/);
    if (raw.length) {
      console.error('--- Electron 日志（末尾）---');
      console.error(raw.slice(-lines).join('\n'));
      console.error('--- 日志结束 ---');
    }
  } catch { /* ignore */ }
}

async function commandAttach(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const result = await connect(port).catch((error) => fail(error.message, 1));
  log(`已连接：${result.target.url}  (${port})`);
  result.client.close();
}

/** 读取当前 CDP 页面所属的数据目录，用于 close 前核对“这个窗口是不是本工具启动的实例”。 */
async function readPageDataDir(client) {
  try {
    const value = await evaluate(client, `(async () => {
      try {
        if (!window.mingle || typeof window.mingle.dataDirectoryInfo !== 'function') return '';
        const info = await window.mingle.dataDirectoryInfo();
        return info && typeof info.dir === 'string' ? info.dir : '';
      } catch { return ''; }
    })()`);
    return typeof value === 'string' ? value : '';
  } catch { return ''; }
}

/** 会改数据/操作页面的命令：若目标窗口属于正式数据/发布包，直接拒绝。 */
async function assertNotProtectedPage(client) {
  const pageDir = await readPageDataDir(client);
  if (pageDir && isProtectedDataDir(pageDir, { repoRoot })) {
    throw new Error(`目标窗口的数据目录是正式数据/发布包（${pageDir}）：拒绝执行会改数据的操作；请对独立测试实例操作。`);
  }
}

async function commandClose(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const record = readJsonFileSync(recordFile(port));
  if (!record?.pid) fail(`端口 ${port} 没有本工具的启动记录；不会去关闭其它程序。`);
  if (!pidAlive(record.pid)) { removeFileSync(recordFile(port)); log('实例已经退出，记录已清理。'); return; }
  if (!boolOption(options.force, false)) {
    // 先尝试优雅关闭窗口；但只对“数据目录与本记录一致”的页面发 window.close，
    // 防止端口被别的实例占用时误关用户正在用的窗口。不匹配时只结束本工具记录的 PID。
    let canGraceful = false;
    try {
      const { client } = await connect(port);
      const pageDir = await readPageDataDir(client);
      canGraceful = samePath(pageDir, record.dataDir);
      if (canGraceful) await evaluate(client, `(() => { window.close(); return 'requested'; })()`).catch(() => {});
      else console.warn('端口上的页面不是本工具记录的实例（数据目录不一致）：跳过窗口关闭，只结束记录的 PID。');
      client.close();
    } catch { /* 页面可能已经没了 */ }
    if (canGraceful) {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && pidAlive(record.pid)) await sleep(200);
      if (!pidAlive(record.pid)) { removeFileSync(recordFile(port)); log('实例已关闭（窗口正常退出）。'); return; }
    }
  }
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(record.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(record.pid, 'SIGTERM');
  } catch { /* 可能刚好退出 */ }
  await sleep(300);
  const stillAlive = pidAlive(record.pid);
  removeFileSync(recordFile(port));
  if (stillAlive) fail(`PID ${record.pid} 仍未退出，请手动检查。`);
  log('实例已关闭。');
}

/* ---------------- state / prompts ---------------- */

async function commandState(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const record = readRecordOrEmpty(port);
  const { dir, file } = statePathFor({ dataDir: options.data, record });
  let state;
  try { state = JSON.parse(await fsp.readFile(file, 'utf8')); } catch (error) { fail(`读取 state.json 失败：${error.message}`); }
  const summary = summarizeState(state, { dataDir: dir });
  if (boolOption(options.json, false)) { log(JSON.stringify(summary, null, 2)); return; }
  const c = summary.counts;
  log(`数据目录：${dir}`);
  log(`接口 ${c.providers} / 角色 ${c.personas} / 会话 ${c.sessions} / 图片 ${c.images} / 任务 ${c.imageTasks} / 世界书 ${c.worldBooks}`);
  log(`设置：当前接口=${summary.settings.activeProviderId || '-'} 生图=${summary.settings.activeImageProviderId || '-'} 张数=${summary.settings.chatImageCount} 规则来源=${summary.settings.imageRuleSource || '-'} dryRun=${summary.settings.imageDryRun} 提示词确认=${summary.settings.imagePromptConfirm}`);
  if (summary.lastSession) {
    const lm = summary.lastSession.lastMessage;
    log(`最近会话：${summary.lastSession.title || summary.lastSession.id}（${summary.lastSession.messages} 条）模型=${summary.lastSession.model || '-'}`);
    if (lm) log(`最后消息：${lm.role} ${lm.createdAt} streaming=${lm.streaming} 图片块=${lm.blocks}${lm.error ? ` 错误=${lm.error}` : ''}`);
  } else {
    log('最近会话：无');
  }
  log(`图片任务状态：${JSON.stringify(summary.imageTasks.byStatus)}`);
  if (summary.imageTasks.active.length) log(`进行中：${summary.imageTasks.active.map((task) => `${task.status}:${task.title || task.id}`).join(' | ')}`);
  log(`外观档案：${summary.appearanceArchives.length ? summary.appearanceArchives.length + ' 个' : '无'}`);
}

async function commandPrompts(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const record = readRecordOrEmpty(port);
  const { dir, file } = statePathFor({ dataDir: options.data, record });
  let state;
  try { state = JSON.parse(await fsp.readFile(file, 'utf8')); } catch (error) { fail(`读取 state.json 失败：${error.message}`); }
  const last = Math.max(1, Number(options.last) || 10);
  const extracted = extractPromptRounds(state, {
    sessionId: String(options['session-id'] || ''),
    sessionTitle: String(options.session || ''),
    last,
  });
  const expectedImages = options.images ? Number(options.images) : 6;
  const personaNames = (Array.isArray(state.personas) ? state.personas : [])
    .map((persona) => String(persona?.name || '').trim())
    .filter(Boolean);
  if (boolOption(options.json, false)) {
    log(JSON.stringify({ dataDir: dir, session: extracted.session, personaNames, rounds: extracted.rounds }, null, 2));
    return;
  }
  log(formatPromptReport(extracted, { expectedImages, personaNames }));
}

/* ---------------- send / wait / stop ---------------- */

async function commandSend(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const timeoutMs = Math.max(10, Number(options.timeout) || DEFAULT_TIMEOUT) * 1000;
  const { client } = await connect(port).catch((error) => fail(error.message));
  try {
    await assertNotProtectedPage(client);
    if (options.session) await selectSessionByTitle(client, options.session);
    if (boolOption(options.new, false)) {
      const clicked = await evaluate(client, jsClick(SELECTORS.newChat));
      if (clicked === 'missing') throw new Error('找不到「用当前角色新建对话」按钮（可能还没有角色卡）。');
      await sleep(500);
    }
    if (boolOption(options['accept-disclaimer'], false)) {
      if (await ensureDisclaimerAccepted(client)) log('已勾选并接受免责声明（仅本次测试数据）。');
    }
    const promptText = String(options.prompt || '').trim();
    if (!promptText) throw new Error('缺少 --prompt <文本>。');
    await setReactInput(client, SELECTORS.composer, promptText);
    await waitFor(client, `(() => { const btn = [...document.querySelectorAll(${JSON.stringify(SELECTORS.sendButton)})].find((el) => !el.classList.contains('stop')); return Boolean(btn && !btn.disabled); })()`, { label: '发送按钮可用' });
    // 在点击发送之前记录时间：新回复的 createdAt 应 >= startedAt（容差 500ms），
    // 避免把上一轮刚结束的回复/新会话问候语误判为本轮完成。
    const startedAt = Date.now();
    const clickResult = await evaluate(client, `(() => {
      const btn = [...document.querySelectorAll(${JSON.stringify(SELECTORS.sendButton)})].find((el) => !el.classList.contains('stop'));
      if (!btn) return 'missing';
      if (btn.disabled) return 'disabled';
      btn.click();
      return 'clicked';
    })()`);
    if (clickResult !== 'clicked') throw new Error(`发送失败（${clickResult}）。`);
    log('已点击发送。');
    const record = readRecordOrEmpty(port);
    const dataDir = String(options.data || record.dataDir || process.env.MINGLE_USER_DATA_DIR || '').trim();
    const waitCtx = {
      port, startedAt, until: String(options.until || 'done'), sessionTitle: String(options.session || ''),
      dataDir, expectedImages: Number(options.images) || 0,
    };
    writeJsonFileSync(waitFile(port), waitCtx);
    if (boolOption(options.wait, false)) {
      const ok = await waitLoop({ ...waitCtx, timeoutMs });
      if (!ok) process.exitCode = 2;
    } else {
      log(`已记录等待上下文（${waitFile(port)}）；需要时执行 wait --port ${port} --until ${waitCtx.until}`);
    }
  } finally {
    client.close();
  }
}

async function commandWait(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const stored = readJsonFileSync(waitFile(port)) || {};
  const timeoutMs = Math.max(10, Number(options.timeout) || DEFAULT_TIMEOUT) * 1000;
  const ctx = {
    ...stored,
    port,
    until: String(options.until || stored.until || 'done'),
    sessionTitle: String(options.session || stored.sessionTitle || ''),
    expectedImages: Number(options.images || stored.expectedImages || 0),
    dataDir: String(options.data || stored.dataDir || ''),
  };
  const ok = await waitLoop({ ...ctx, timeoutMs });
  if (!ok) process.exitCode = 2;
}

async function waitLoop({ port, startedAt, until, sessionTitle, timeoutMs, dataDir = '' }) {
  const { client } = await connect(port).catch((error) => fail(error.message));
  const record = readRecordOrEmpty(port);
  // 优先用调用方显式给的 --data / 上一次 send 记录的 dataDir；否则才退回启动记录或环境变量。
  const resolvedDataDir = String(dataDir || record.dataDir || process.env.MINGLE_USER_DATA_DIR || '').trim();
  const deadline = Date.now() + timeoutMs;
  const started = Number(startedAt) || 0;
  let lastPrint = 0;
  let lastState = null;
  let busySeen = false;
  let noGenerationCheckedAt = 0;
  try {
    while (Date.now() < deadline) {
      const busy = await evaluate(client, `Boolean(document.querySelector(${JSON.stringify(SELECTORS.stopButton)}))`).catch(() => false);
      if (busy) busySeen = true;
      if (!busy) {
        const state = resolvedDataDir ? await readStateQuiet(resolvedDataDir) : null;
        lastState = state;
        if (state) {
          const session = findSession(state, { sessionTitle });
          const finished = session ? isRoundFinished(session, { startedAtMs: started }) : false;
          const blocks = session ? roundBlocksOf(session) : [];
          const active = activeImageTasks(state);
          const last = session?.messages?.[session.messages.length - 1] || null;
          if (finished && last && (last.role === 'error' || last.error)) {
            const detail = String(last.error || last.content || '请求失败').replace(/\s+/g, ' ').slice(0, 160);
            throw new Error(`本轮生成失败：${detail}`);
          }
          // 本轮已经结束但没有任何图片块：prompt/images 模式不必再空等到超时。
          if (finished && blocks.length === 0 && active.length === 0 && until !== 'done') {
            const reason = last?.stopped ? '已停止' : last?.truncated ? '长度截断' : last?.filtered ? '内容被过滤' : '模型没有输出图片块';
            throw new Error(`本轮已结束（${reason}），但没有图片块：检查提示词/配图策略，或改用 --until done。`);
          }
          const ready = finished && (
            until === 'done' ? active.length === 0
              : until === 'prompt' ? blocks.length > 0
                : until === 'images' ? (active.length === 0 && blocks.length > 0)
                  : active.length === 0
          );
          if (ready) {
            log(`完成（until=${until}）：会话=${session?.title || '-'} 消息=${session?.messages?.length || 0} 图片块=${blocks.length} 进行中任务=${active.length}`);
            return true;
          }
          // 点了发送但一直没有进入生成：多半是没有聊天接口或被弹窗挡住。
          if (!busySeen && !finished && started > 0 && Date.now() - started > 4000 && Date.now() - noGenerationCheckedAt > 4000) {
            noGenerationCheckedAt = Date.now();
            const toast = await evaluate(client, `(() => { const el = document.querySelector('.toast-msg'); return el ? el.textContent : ''; })()`).catch(() => '');
            const modal = await evaluate(client, `Boolean(document.querySelector('.disclaimer-backdrop, .modal-backdrop'))`).catch(() => false);
            if (modal) throw new Error('页面被弹窗挡住（可能是免责声明/确认框）：先用 --accept-disclaimer 或手动处理。');
            if (toast) throw new Error(`发送后没有进入生成：${toast}`);
            throw new Error('发送后没有进入生成：检查是否配置了聊天接口、会话是否已选中。');
          }
        }
      }
      if (Date.now() - lastPrint > 5000) {
        lastPrint = Date.now();
        log(`…等待中（until=${until}${busy ? '，模型生成中' : ''}）`);
      }
      await sleep(busy ? 400 : 500);
    }
  } finally {
    client.close();
  }
  const summary = lastState ? describeWaitState(lastState, { sessionTitle }) : null;
  console.error(`等待超时（${Math.round(timeoutMs / 1000)}s，until=${until}）。最后状态：`);
  console.error(JSON.stringify(summary, null, 2));
  if (!busySeen && lastState === null) {
    console.error(resolvedDataDir
      ? `提示：读不到 ${path.join(resolvedDataDir, 'state.json')}（数据目录是否正确？）`
      : '提示：没有数据目录（attach 到非本工具启动的实例时请加 --data <数据目录>，或先 launch）。');
  }
  return false;
}

async function commandStop(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const { client } = await connect(port).catch((error) => fail(error.message));
  try {
    await assertNotProtectedPage(client);
    const result = await evaluate(client, `(() => {
      const btn = document.querySelector(${JSON.stringify(SELECTORS.stopButton)});
      if (!btn) return 'not-generating';
      btn.click();
      return 'stopped';
    })()`);
    log(result === 'stopped' ? '已点击停止。' : '当前没有在生成，未做操作。');
  } finally {
    client.close();
  }
}

/* ---------------- model / screenshot / eval ---------------- */

async function commandSetModel(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const model = String(options.model || '').trim();
  if (!model) fail('缺少 --model <模型名>。');
  const record = readRecordOrEmpty(port);
  const { dir, file } = statePathFor({ dataDir: options.data, record });
  const state = JSON.parse(await fsp.readFile(file, 'utf8'));
  const providerArg = String(options.provider || '').trim();
  const sessionTitle = String(options.session || '');
  const providers = (state.providers || []).filter((item) => item && item.type === 'chat');
  const session = findSession(state, { sessionTitle });
  const provider = providerArg
    ? providers.find((item) => item.id === providerArg || String(item.name || '').includes(providerArg))
    : providers.find((item) => item.id === (session?.providerId || state.settings.activeProviderId)) || providers[0];
  if (!provider) fail('state 里没有可用的聊天接口。');
  const { client } = await connect(port).catch((error) => fail(error.message));
  try {
    await assertNotProtectedPage(client);
    if (options.session) await selectSessionByTitle(client, options.session);
    const opened = await evaluate(client, jsClick(SELECTORS.modelTrigger));
    if (opened === 'missing') throw new Error('找不到模型选择器（可能还没打开会话）。');
    await waitFor(client, `Boolean(document.querySelector(${JSON.stringify(SELECTORS.modelDialog)}))`, { label: '模型选择弹窗' });
    const selectOk = await evaluate(client, `(() => {
      const select = document.querySelector('.model-picker-manual-provider');
      if (!select) return 'missing';
      const option = [...select.options].find((item) => item.value === ${JSON.stringify(provider.id)});
      if (!option) return 'no-option';
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), 'value').set;
      setter.call(select, ${JSON.stringify(provider.id)});
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return 'ok';
    })()`);
    if (selectOk !== 'ok') throw new Error(`选择接口失败（${selectOk}）。`);
    await sleep(120);
    await setReactInput(client, '.model-picker-manual input', model);
    await sleep(120);
    const submitted = await evaluate(client, `(() => {
      const form = document.querySelector('.model-picker-manual');
      const button = form && form.querySelector('button[type="submit"]');
      if (!button || button.disabled) return 'disabled';
      button.click();
      return 'ok';
    })()`);
    if (submitted !== 'ok') throw new Error(`提交模型失败（${submitted}）。`);
    await sleep(600);
    const after = await readStateQuiet(dir);
    const afterSession = after ? findSession(after, { sessionTitle }) : null;
    log(`已切换模型：${model}（接口 ${provider.name || provider.id}）。当前会话模型=${afterSession?.model || '（保存后生效）'}`);
  } finally {
    client.close();
  }
}

async function capturePng(client) {
  const result = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 30000);
  return Buffer.from(result.data, 'base64');
}

/** 最小化时部分系统无法截图：尝试通过 Browser 域把窗口还原成 normal。 */
async function restoreWindowForScreenshot(port, targetId) {
  const version = await fetchJson(`http://127.0.0.1:${port}/json/version`, 3000);
  const wsUrl = version?.body?.webSocketDebuggerUrl;
  if (!wsUrl) return false;
  const browser = new Cdp(wsUrl);
  await browser.open();
  try {
    const { windowId } = await browser.send('Browser.getWindowForTarget', { targetId }, 8000);
    if (!Number.isInteger(windowId)) return false;
    await browser.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }, 8000);
    return true;
  } catch {
    return false;
  } finally {
    browser.close();
  }
}

async function commandScreenshot(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const { client, target } = await connect(port).catch((error) => fail(error.message));
  let png;
  try {
    try {
      png = await capturePng(client);
    } catch (firstError) {
      // 窗口最小化/后台时可能超时：还原窗口后再截一次。
      const restored = await restoreWindowForScreenshot(port, target.id).catch(() => false);
      if (!restored) throw firstError;
      await sleep(800);
      png = await capturePng(client);
    }
    const out = path.resolve(String(options.out || path.join(recordRoot, `screenshot-${new Date().toISOString().replace(/[:.]/g, '-')}.png`)));
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.writeFile(out, png);
    const stat = await fsp.stat(out);
    log(`截图已保存：${out}（${Math.round(stat.size / 1024)} KB）`);
  } finally {
    client.close();
  }
}

async function commandEval(options) {
  const port = normalizePort(options.port, DEFAULT_PORT);
  const expression = String(options.expr || '').trim();
  if (!expression) fail('缺少 --expr <JS>。只会执行你给的表达式，注意不要误改数据。');
  const { client } = await connect(port).catch((error) => fail(error.message));
  try {
    await assertNotProtectedPage(client);
    const value = await evaluate(client, expression);
    log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  } finally {
    client.close();
  }
}

/* ---------------- help ---------------- */

function printHelp() {
  log(`Mingle AI 调试工具（CDP）
用法：node scripts/dev-cdp.mjs <命令> [选项]

  launch    --data <测试目录> [--port 9227] [--minimized] [--dev-url <url>] [--no-devtools] [--timeout 60]
             用源码 Electron 启动独立测试实例，等待 CDP 就绪；必须显式给 --data，且拒绝正式数据/发布包目录。
  attach    [--port 9227]                         连接已启动实例
  state     [--data <目录>] [--json]              读取 state.json 摘要（会话/最后消息/任务/档案）
  send      --prompt <文本> [--session <标题子串>] [--new] [--wait] [--until done|images|prompt] [--timeout 180]
             [--images N] [--accept-disclaimer] [--data <目录>]    选/建会话、填输入框、点发送，可选等待完成
  wait      [--until done|images|prompt] [--timeout 180] [--session <标题>] [--data <目录>]   等待上一轮结束（事件轮询，不固定 sleep）
  prompts   [--last 10] [--json] [--session <标题>] [--images 6]   最近提示词 + 验收冲突检查
  set-model --model <名称> [--provider <id或名称>]  通过模型选择器切换当前会话模型
  stop      [--port]                              点停止本轮生成
  screenshot --out <png>                          截图保存
  eval      --expr <JS>                           执行页面表达式排查（可改数据，慎用；勿操作正式版）
  close     [--port] [--force]                    只关闭本工具 launch 的实例（关闭前核对页面数据目录）

示例：
  node scripts/dev-cdp.mjs launch --data E:\\codex\\不重要\\_agent-test-cdp --minimized
  node scripts/dev-cdp.mjs send --prompt "继续" --wait
  node scripts/dev-cdp.mjs prompts --last 3
  node scripts/dev-cdp.mjs screenshot --out E:\\codex\\不重要\\_agent-test-cdp\\shot.png
  node scripts/dev-cdp.mjs close

注意：launch 会拒绝正式数据/发布包目录；不要用本工具操作发布版窗口。`);
}

/* ---------------- main ---------------- */

async function main() {
  const { command, options } = parseCliArgs(process.argv.slice(2));
  if (!command || command === 'help' || options.help) { printHelp(); return; }
  switch (command) {
    case 'launch': await commandLaunch(options); break;
    case 'attach': await commandAttach(options); break;
    case 'state': await commandState(options); break;
    case 'send': await commandSend(options); break;
    case 'wait': await commandWait(options); break;
    case 'prompts': await commandPrompts(options); break;
    case 'set-model': await commandSetModel(options); break;
    case 'stop': await commandStop(options); break;
    case 'screenshot': await commandScreenshot(options); break;
    case 'eval': await commandEval(options); break;
    case 'close': await commandClose(options); break;
    default: fail(`未知命令：${command}（用 help 查看）。`);
  }
}

main().catch((error) => fail(error?.message || String(error)));
