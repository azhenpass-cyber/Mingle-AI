#!/usr/bin/env node
/**
 * D03：启动 Vite 开发服务器 + Electron（MINGLE_DEV_URL），React/CSS 改动 HMR，不用每次 build + 重启。
 * 只改 main.cjs/preload.cjs 才需要重启 Electron；正式运行不设置 MINGLE_DEV_URL，行为不变。
 *
 * 用法：node scripts/dev-app.mjs [--data <测试目录>] [--renderer-port 5173] [--cdp-port 9227] [--minimized] [--no-devtools]
 * 安全：使用独立测试数据目录（默认系统临时目录 %TEMP%/mingle-dev-app-data，可用 --data 或 MINGLE_USER_DATA_DIR 指定）；
 *       拒绝正式数据目录（%APPDATA%\\Mingle AI）和 release-package/。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, boolOption, normalizePort, isProtectedDataDir } from './dev-tools-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const requireFromRepo = createRequire(path.join(repoRoot, 'package.json'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...args) => console.log(...args);
const fail = (message) => { console.error(`错误：${message}`); shutdown(); process.exit(1); };

let viteProcess = null;
let electronProcess = null;

function shutdown() {
  for (const child of [electronProcess, viteProcess]) {
    if (child && !child.killed) {
      try { child.kill(); } catch { /* ignore */ }
    }
  }
}

process.on('SIGINT', () => { log('\n收到 Ctrl+C，退出。'); shutdown(); process.exit(0); });

async function waitVite(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!viteProcess || viteProcess.exitCode !== null) return false;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return true;
    } catch { /* 还没起来 */ }
    await sleep(500);
  }
  return false;
}

async function main() {
  const { options } = parseCliArgs(process.argv.slice(2));
  const rendererPort = normalizePort(options['renderer-port'], 5173);
  const cdpPort = normalizePort(options['cdp-port'] || options.port, 9227);
  const devUrl = `http://127.0.0.1:${rendererPort}/`;
  const dataDir = path.resolve(String(options.data || process.env.MINGLE_USER_DATA_DIR || path.join(os.tmpdir(), 'mingle-dev-app-data')));
  if (isProtectedDataDir(dataDir, { repoRoot })) {
    fail(`数据目录指向正式数据或发布包：${dataDir}\n请用 --data <独立测试目录>（或 MINGLE_USER_DATA_DIR）指定测试目录；本工具不会直接操作正式数据/发布版。`);
  }
  const electronPath = requireFromRepo('electron');
  const viteBin = path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) fail(`找不到 Vite：${viteBin}（先 npm install）。`);
  if (!fs.existsSync(electronPath)) fail(`找不到 Electron：${electronPath}（先 npm install）。`);
  fs.mkdirSync(dataDir, { recursive: true });

  log(`开发数据目录：${dataDir}`);
  log(`Vite：http://127.0.0.1:${rendererPort}/  CDP：${cdpPort}`);
  viteProcess = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(rendererPort), '--strictPort'], {
    cwd: repoRoot, stdio: 'inherit', env: process.env,
  });
  viteProcess.on('exit', (code) => {
    if (code !== null && code !== 0) { console.error(`Vite 退出（code=${code}）。`); shutdown(); process.exit(code || 1); }
  });
  const ready = await waitVite(devUrl);
  if (!ready) fail('Vite 开发服务器没有在 30 秒内就绪（端口被占用？看上面的输出）。');

  const env = {
    ...process.env,
    MINGLE_DEV_URL: devUrl,
    MINGLE_USER_DATA_DIR: dataDir,
    ...(boolOption(options.minimized, false) ? { MINGLE_DEV_MINIMIZED: '1' } : {}),
    ...(boolOption(options['no-devtools'], false) ? {} : { MINGLE_DEV_TOOLS: '1' }),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  log('启动 Electron（开发模式）…');
  electronProcess = spawn(electronPath, ['.', `--remote-debugging-port=${cdpPort}`], { cwd: repoRoot, stdio: 'inherit', env });
  electronProcess.on('exit', (code) => {
    log(`Electron 已退出（code=${code}）。`);
    shutdown();
    process.exit(typeof code === 'number' ? code : 0);
  });
  log('提示：改 React/CSS 会热更新；改 main.cjs/preload.cjs 需要重启本命令。');
}

main().catch((error) => fail(error?.message || String(error)));
