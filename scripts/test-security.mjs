import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, format as formatUrl, pathToFileURL } from 'node:url';
import security from '../security.cjs';

const {
  isAllowedAppUrl,
  normalizeDevUrl,
  isAllowedDevUrl,
  isTrustedIpcSender,
  safeZipRelPath,
  readZipEntries,
  MAX_ZIP_FILE_BYTES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
  MAX_ZIP_RATIO,
} = security;

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const appIndexPath = path.join(repoRoot, 'dist', 'index.html');
const appIndexUrl = pathToFileURL(appIndexPath).href;

let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
};

/* ---------------- 测试用 ZIP 构造器（store / deflate / 自定义声明大小） ---------------- */
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(String(entry.name), 'utf8');
    const source = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    const method = Number.isInteger(entry.method) ? entry.method : 0;
    const flags = Number.isInteger(entry.flags) ? entry.flags : 0;
    const compressed = method === 8 ? zlib.deflateRawSync(source) : source;
    const declaredSize = Number.isFinite(entry.declaredSize) ? entry.declaredSize : source.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(declaredSize, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(declaredSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/* ---------------- IPC sender 测试用 mock ---------------- */
function makeFrame(url, options = {}) {
  return {
    url,
    processId: options.processId ?? 1,
    routingId: options.routingId ?? 1,
    isDestroyed: () => Boolean(options.destroyed),
  };
}
function makeWindow(frame, options = {}) {
  const contents = {
    mainFrame: frame,
    isDestroyed: () => Boolean(options.contentsDestroyed),
  };
  return {
    isDestroyed: () => Boolean(options.destroyed),
    webContents: contents,
  };
}
function makeEvent(win, frame) {
  return { sender: win.webContents, senderFrame: frame };
}

/* ---------------- isAllowedAppUrl ---------------- */
test('security: isAllowedAppUrl 允许应用自己的 dist/index.html（含 hash/query、编码、空格与 Windows 大小写）', () => {
  assert.equal(isAllowedAppUrl(appIndexUrl, appIndexPath), true);
  assert.equal(isAllowedAppUrl(`${appIndexUrl}#/settings`, appIndexPath), true);
  assert.equal(isAllowedAppUrl(`${appIndexUrl}?tab=plugins#x`, appIndexPath), true);
  assert.equal(isAllowedAppUrl(appIndexUrl.replace(/index\.html$/, '%69ndex.html'), appIndexPath), true);
  // Electron loadFile 在 Windows 上可能生成带反斜杠的 file URL（url.format），同样应放行。
  assert.equal(isAllowedAppUrl(formatUrl({ protocol: 'file', slashes: true, pathname: appIndexPath }), appIndexPath), true);
  const spacedPath = path.join(repoRoot, 'dist', 'my app', 'index.html');
  const spacedUrl = pathToFileURL(spacedPath).href;
  assert.match(spacedUrl, /%20/);
  assert.equal(isAllowedAppUrl(spacedUrl, spacedPath), true);
  if (process.platform === 'win32') {
    const caseUrl = appIndexUrl.replace(/^file:\/\/\/([A-Za-z]):(.*)$/, (_, drive, rest) => `file:///${drive.toLowerCase()}:${rest.toUpperCase()}`);
    assert.equal(isAllowedAppUrl(caseUrl, appIndexPath), true);
  }
});

test('security: isAllowedAppUrl 拒绝远程 URL、其它 file 路径、UNC 与自定义协议', () => {
  const denied = [
    'https://example.com/',
    'http://127.0.0.1:5173/',
    'ws://127.0.0.1:8188/',
    'file:///C:/Windows/win.ini',
    'file://server/share/index.html',
    'file://127.0.0.1/share/index.html',
    'file:////server/share/index.html',
    'mingle-plugin://comfyui/ui/panel.html',
    'mingle-image://images/a.png',
    'mingle-plugin-file://comfyui/global/chat/a.html',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'about:blank',
    `blob:${appIndexUrl}`,
  ];
  for (const url of denied) assert.equal(isAllowedAppUrl(url, appIndexPath), false, url);
});

test('security: isAllowedAppUrl 拒绝空值、非法 URL、尾斜杠与路径穿越', () => {
  assert.equal(isAllowedAppUrl('', appIndexPath), false);
  assert.equal(isAllowedAppUrl(null, appIndexPath), false);
  assert.equal(isAllowedAppUrl(undefined, appIndexPath), false);
  assert.equal(isAllowedAppUrl('not a url', appIndexPath), false);
  assert.equal(isAllowedAppUrl(appIndexPath, appIndexPath), false); // 裸路径不是 file URL
  assert.equal(isAllowedAppUrl(`${appIndexUrl}/`, appIndexPath), false);
  assert.equal(isAllowedAppUrl(`${appIndexUrl}/.`, appIndexPath), false);
  assert.equal(isAllowedAppUrl(`${appIndexUrl}/../secret/index.html`, appIndexPath), false);
  assert.equal(isAllowedAppUrl(appIndexUrl.replace(/index\.html$/, '%2e%2e/secret.html'), appIndexPath), false);
  assert.equal(isAllowedAppUrl(appIndexUrl.replace(/index\.html$/, 'index.html%00'), appIndexPath), false);
  assert.equal(isAllowedAppUrl(appIndexUrl, ''), false);
  assert.equal(isAllowedAppUrl(appIndexUrl, null), false);
  assert.equal(isAllowedAppUrl('file:///', appIndexPath), false);
  assert.equal(isAllowedAppUrl('file://', appIndexPath), false);
});

/* ---------------- isTrustedIpcSender ---------------- */
test('security: isTrustedIpcSender 允许当前主窗口主 frame 的应用页面', () => {
  const frame = makeFrame(appIndexUrl);
  const win = makeWindow(frame);
  assert.equal(isTrustedIpcSender(makeEvent(win, frame), win, appIndexPath), true);

  const hashedFrame = makeFrame(`${appIndexUrl}#/chat/1`);
  const hashedWin = makeWindow(hashedFrame);
  assert.equal(isTrustedIpcSender(makeEvent(hashedWin, hashedFrame), hashedWin, appIndexPath), true);
});

test('security: isTrustedIpcSender 拒绝非主窗口 sender、子 frame 与远程/其它 URL', () => {
  const frame = makeFrame(appIndexUrl);
  const win = makeWindow(frame);
  // sender 是另一个窗口的 webContents
  const otherFrame = makeFrame(appIndexUrl);
  const otherWin = makeWindow(otherFrame);
  assert.equal(isTrustedIpcSender({ sender: otherWin.webContents, senderFrame: otherFrame }, win, appIndexPath), false);
  assert.equal(isTrustedIpcSender({ sender: otherWin.webContents, senderFrame: frame }, win, appIndexPath), false);
  // sender 正确但 senderFrame 是子 frame（routingId 与主 frame 不同）
  const childFrame = makeFrame(appIndexUrl, { routingId: 2 });
  assert.equal(isTrustedIpcSender({ sender: win.webContents, senderFrame: childFrame }, win, appIndexPath), false);
  // senderFrame 为空/缺失
  assert.equal(isTrustedIpcSender({ sender: win.webContents, senderFrame: null }, win, appIndexPath), false);
  assert.equal(isTrustedIpcSender({ sender: win.webContents }, win, appIndexPath), false);
  // frame URL 不是应用自己的 dist/index.html
  const badUrls = [
    'https://example.com/',
    'http://127.0.0.1:5173/',
    'about:blank',
    pathToFileURL(path.join(repoRoot, 'dist', 'other.html')).href,
    'mingle-plugin://comfyui/ui/panel.html',
  ];
  for (const url of badUrls) {
    const badFrame = makeFrame(url);
    const badWin = makeWindow(badFrame);
    assert.equal(isTrustedIpcSender(makeEvent(badWin, badFrame), badWin, appIndexPath), false, url);
  }
});

test('security: isTrustedIpcSender 拒绝已销毁窗口/WebContents/主 frame 与缺失参数', () => {
  const frame = makeFrame(appIndexUrl);
  const destroyedWin = makeWindow(frame, { destroyed: true });
  assert.equal(isTrustedIpcSender(makeEvent(destroyedWin, frame), destroyedWin, appIndexPath), false);
  const destroyedContents = makeWindow(frame, { contentsDestroyed: true });
  assert.equal(isTrustedIpcSender(makeEvent(destroyedContents, frame), destroyedContents, appIndexPath), false);
  const destroyedFrame = makeFrame(appIndexUrl, { destroyed: true });
  const winWithDestroyedFrame = makeWindow(destroyedFrame);
  assert.equal(isTrustedIpcSender(makeEvent(winWithDestroyedFrame, destroyedFrame), winWithDestroyedFrame, appIndexPath), false);
  // 主 frame 对象已销毁，senderFrame 是另一个同 id 对象
  const mainFrameDestroyed = makeFrame(appIndexUrl, { destroyed: true });
  const senderFrame = makeFrame(appIndexUrl);
  const win2 = makeWindow(mainFrameDestroyed);
  assert.equal(isTrustedIpcSender({ sender: win2.webContents, senderFrame }, win2, appIndexPath), false);

  assert.equal(isTrustedIpcSender(null, win2, appIndexPath), false);
  assert.equal(isTrustedIpcSender({ sender: win2.webContents, senderFrame: frame }, null, appIndexPath), false);
  assert.equal(isTrustedIpcSender({ sender: null, senderFrame: frame }, win2, appIndexPath), false);
  assert.equal(isTrustedIpcSender({ sender: win2.webContents, senderFrame: frame }, { isDestroyed: () => false }, appIndexPath), false);
  const noMainFrameWin = { isDestroyed: () => false, webContents: { mainFrame: null, isDestroyed: () => false } };
  assert.equal(isTrustedIpcSender({ sender: noMainFrameWin.webContents, senderFrame: frame }, noMainFrameWin, appIndexPath), false);
  // 应用索引路径缺失时同样失败关闭
  assert.equal(isTrustedIpcSender(makeEvent(win2, frame), win2, ''), false);
});

test('security: isTrustedIpcSender 兼容主 frame 包装对象引用不同但 processId/routingId 一致的情况', () => {
  const mainFrame = makeFrame(appIndexUrl, { processId: 7, routingId: 1 });
  const win = makeWindow(mainFrame);
  const sameIds = makeFrame(appIndexUrl, { processId: 7, routingId: 1 });
  assert.notEqual(sameIds, mainFrame);
  assert.equal(isTrustedIpcSender({ sender: win.webContents, senderFrame: sameIds }, win, appIndexPath), true);
  const differentRouting = makeFrame(appIndexUrl, { processId: 7, routingId: 2 });
  assert.equal(isTrustedIpcSender({ sender: win.webContents, senderFrame: differentRouting }, win, appIndexPath), false);
  const differentProcess = makeFrame(appIndexUrl, { processId: 8, routingId: 1 });
  assert.equal(isTrustedIpcSender({ sender: win.webContents, senderFrame: differentProcess }, win, appIndexPath), false);
  const noIds = { url: appIndexUrl };
  assert.equal(isTrustedIpcSender({ sender: win.webContents, senderFrame: noIds }, win, appIndexPath), false);
});

/* ---------------- D03 开发服务器地址 ---------------- */
test('security: normalizeDevUrl 只接受带端口的本机 http(s) 地址', () => {
  assert.equal(normalizeDevUrl('http://127.0.0.1:5173/'), 'http://127.0.0.1:5173/');
  assert.equal(normalizeDevUrl('http://localhost:5173'), 'http://localhost:5173/');
  assert.equal(normalizeDevUrl('https://[::1]:5173/'), 'https://[::1]:5173/');
  for (const bad of ['', null, 'not a url', 'http://127.0.0.1/', 'http://example.com:5173/', 'https://10.0.0.1:5173/', 'file:///C:/app/index.html', 'ftp://127.0.0.1:5173/', '//127.0.0.1:5173/']) {
    assert.equal(normalizeDevUrl(bad), '', String(bad));
  }
});

test('security: isAllowedDevUrl 同源同路径才允许，devUrl 为空时保持原行为', () => {
  const devUrl = 'http://127.0.0.1:5173/';
  assert.equal(isAllowedDevUrl('http://127.0.0.1:5173/', devUrl), true);
  assert.equal(isAllowedDevUrl('http://127.0.0.1:5173/#/settings', devUrl), true);
  assert.equal(isAllowedDevUrl('http://127.0.0.1:5173/?x=1', devUrl), true);
  for (const bad of ['http://127.0.0.1:5174/', 'http://localhost:5173/', 'http://127.0.0.1:5173/sub', 'http://example.com:5173/', 'https://127.0.0.1:5173/']) {
    assert.equal(isAllowedDevUrl(bad, devUrl), false, bad);
  }
  assert.equal(isAllowedDevUrl('http://127.0.0.1:5173/', ''), false);
  assert.equal(isAllowedAppUrl(appIndexUrl, appIndexPath, devUrl), true);
  assert.equal(isAllowedAppUrl('http://127.0.0.1:5173/', appIndexPath, devUrl), true);
  assert.equal(isAllowedAppUrl('http://127.0.0.1:5174/', appIndexPath, devUrl), false);
  assert.equal(isAllowedAppUrl('http://127.0.0.1:5173/', appIndexPath, ''), false);
});

test('security: 开发模式下 isTrustedIpcSender 只信任配置的 dev URL', () => {
  const devUrl = 'http://127.0.0.1:5173/';
  const frame = makeFrame(devUrl);
  const win = makeWindow(frame);
  assert.equal(isTrustedIpcSender(makeEvent(win, frame), win, appIndexPath, devUrl), true);
  assert.equal(isTrustedIpcSender(makeEvent(win, frame), win, appIndexPath), false);
  const otherFrame = makeFrame('http://127.0.0.1:5174/');
  const otherWin = makeWindow(otherFrame);
  assert.equal(isTrustedIpcSender(makeEvent(otherWin, otherFrame), otherWin, appIndexPath, devUrl), false);
  const remoteFrame = makeFrame('https://example.com/');
  const remoteWin = makeWindow(remoteFrame);
  assert.equal(isTrustedIpcSender(makeEvent(remoteWin, remoteFrame), remoteWin, appIndexPath, devUrl), false);
});

/* ---------------- ZIP 限制 ---------------- */
test('security: ZIP 上限常量符合方案（64MB 文件 / 32MB 单条目 / 256MB 总量 / 500 倍压缩比）', () => {
  assert.equal(MAX_ZIP_FILE_BYTES, 64 * 1024 * 1024);
  assert.equal(MAX_ZIP_ENTRY_BYTES, 32 * 1024 * 1024);
  assert.equal(MAX_ZIP_TOTAL_BYTES, 256 * 1024 * 1024);
  assert.equal(MAX_ZIP_RATIO, 500);
});

test('security: readZipEntries 正常解析 store/deflate 条目并跳过目录', () => {
  const zip = buildZip([
    { name: 'manifest.json', data: JSON.stringify({ id: 'demo', name: 'Demo' }) },
    { name: 'entry.js', data: 'console.log("hello");', method: 8 },
    { name: 'ui/', data: '' },
  ]);
  const entries = readZipEntries(zip);
  assert.deepEqual(entries.map((entry) => entry.name), ['manifest.json', 'entry.js']);
  assert.equal(entries[0].data.toString('utf8'), '{"id":"demo","name":"Demo"}');
  assert.equal(entries[1].data.toString('utf8'), 'console.log("hello");');
});

test('security: readZipEntries 拒绝超大文件、超单条目、高压缩比与 zip bomb', () => {
  // 压缩包文件本身超 64MB（在解析前就拒绝）
  assert.throws(() => readZipEntries(Buffer.allocUnsafe(MAX_ZIP_FILE_BYTES + 1)), /插件包文件过大。/);
  // 中央目录声明的单条目未压缩大小超 32MB
  assert.throws(() => readZipEntries(buildZip([{ name: 'big.bin', data: 'x', method: 8, declaredSize: MAX_ZIP_ENTRY_BYTES + 1 }])), /压缩包内单个文件过大：big\.bin/);
  // 存储条目同样受单条目上限约束
  assert.throws(() => readZipEntries(buildZip([{ name: 'stored-big.bin', data: Buffer.from('x'), declaredSize: MAX_ZIP_ENTRY_BYTES + 1 }])), /压缩包内单个文件过大：stored-big\.bin/);
  // 4MB 零字节 deflate 后约 4KB，压缩比 > 500
  const ratioZip = buildZip([{ name: 'ratio.bin', data: Buffer.alloc(4 * 1024 * 1024, 0), method: 8 }]);
  assert.throws(() => readZipEntries(ratioZip), /压缩包压缩比异常/);
  // 声明大小伪造为 0，实际解压 33MB：由 inflateRawSync 的 maxOutputLength 兜底
  const bombZip = buildZip([{ name: 'bomb.bin', data: Buffer.alloc(MAX_ZIP_ENTRY_BYTES + 1024 * 1024, 0), method: 8, declaredSize: 0 }]);
  assert.throws(() => readZipEntries(bombZip), /压缩包解压后体积过大：bomb\.bin/);
});

test('security: readZipEntries 拒绝超条目数、超总量、加密与不支持的压缩方式', () => {
  assert.throws(() => readZipEntries(buildZip([{ name: 'a.txt', data: 'a' }, { name: 'b.txt', data: 'b' }]), { maxEntries: 1 }), /压缩包内文件数量过多。/);
  assert.throws(() => readZipEntries(buildZip([{ name: 'a.txt', data: Buffer.alloc(600) }, { name: 'b.txt', data: Buffer.alloc(600) }]), { maxBytes: 1000 }), /压缩包解压后体积过大。/);
  assert.throws(() => readZipEntries(buildZip([{ name: 'secret.txt', data: 'x', flags: 0x1 }])), /不支持加密的 ZIP 压缩包。/);
  assert.throws(() => readZipEntries(buildZip([{ name: 'weird.bin', data: 'x', method: 99 }])), /不支持的 ZIP 压缩方式：99/);
});

test('security: readZipEntries 拒绝损坏/截断/非 Buffer 输入，错误信息不含堆栈或本机路径', () => {
  assert.throws(() => readZipEntries('not a buffer'), /不是有效的 ZIP 压缩包。/);
  assert.throws(() => readZipEntries(null), /不是有效的 ZIP 压缩包。/);
  assert.throws(() => readZipEntries(Buffer.from('not a zip')), /不是有效的 ZIP 压缩包。/);
  assert.throws(() => readZipEntries(Buffer.alloc(0)), /不是有效的 ZIP 压缩包。/);
  const validZip = buildZip([{ name: 'a.txt', data: 'a' }]);
  assert.throws(() => readZipEntries(validZip.subarray(0, 40)), /不是有效的 ZIP 压缩包。/);
  const corruptCentral = Buffer.from(validZip);
  corruptCentral.writeUInt32LE(0, corruptCentral.indexOf(Buffer.from('PK\x01\x02', 'latin1')));
  assert.throws(() => readZipEntries(corruptCentral), /压缩包目录损坏。/);

  try {
    readZipEntries(buildZip([{ name: 'bomb.bin', data: Buffer.alloc(MAX_ZIP_ENTRY_BYTES + 1024 * 1024, 0), method: 8, declaredSize: 0 }]));
    assert.fail('应当拒绝超单条目解压');
  } catch (error) {
    assert.ok(error instanceof Error);
    const message = String(error.message);
    assert.ok(!message.includes(repoRoot), '错误信息不应包含仓库路径');
    assert.ok(!/[A-Za-z]:\\/.test(message), '错误信息不应包含 Windows 路径');
    assert.ok(!/\bat\s+\S+:\d+:\d+/.test(message), '错误信息不应包含堆栈');
  }
});

/* ---------------- safeZipRelPath ---------------- */
test('security: safeZipRelPath 拒绝路径穿越、盘符、NUL 与空段', () => {
  assert.equal(safeZipRelPath('ui/panel.html'), 'ui/panel.html');
  assert.equal(safeZipRelPath('ui\\panel.html'), 'ui/panel.html');
  assert.equal(safeZipRelPath('./entry.js'), 'entry.js');
  assert.equal(safeZipRelPath('/ui/panel.html'), 'ui/panel.html'); // 单个前导斜杠被规范化为相对路径
  assert.equal(safeZipRelPath('..'), '');
  assert.equal(safeZipRelPath('../secret.txt'), '');
  assert.equal(safeZipRelPath('ui/../../secret.txt'), '');
  assert.equal(safeZipRelPath('C:/Windows/win.ini'), '');
  assert.equal(safeZipRelPath('c:\\Windows\\win.ini'), '');
  assert.equal(safeZipRelPath('//server/share/x'), '');
  assert.equal(safeZipRelPath('ui//panel.html'), '');
  assert.equal(safeZipRelPath('a\0b'), '');
  assert.equal(safeZipRelPath(''), '');
  assert.equal(safeZipRelPath(null), '');
  assert.equal(safeZipRelPath(undefined), '');
});

/* ---------------- 静态接入检查（无 GUI） ---------------- */
test('security: 主进程 IPC 全部经过可信包装，导航拦截、CSP、ZIP 上限与 install-file 移除已接入', () => {
  const mainSource = fs.readFileSync(path.join(repoRoot, 'main.cjs'), 'utf8');
  const preloadSource = fs.readFileSync(path.join(repoRoot, 'preload.cjs'), 'utf8');
  const htmlSource = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

  // 所有通道注册都必须是 trustedHandle/trustedOn；裸 ipcMain.handle/on 只允许出现在包装器定义里（参数为 channel 变量）。
  assert.equal((mainSource.match(/ipcMain\.(?:handle|on)\(\s*['"]/g) || []).length, 0, '存在未包装的 IPC 注册');
  assert.equal((mainSource.match(/ipcMain\.handle\(channel/g) || []).length, 1);
  assert.equal((mainSource.match(/ipcMain\.on\(channel/g) || []).length, 1);
  // preload 暴露的每个通道在主进程都必须有且仅有一次可信包装；当前为 44 个 handle + 3 个 on
  // （T31 新增 app:data-root-info / app:comfy-detect / app:migrate-legacy-data；图片全屏新增 window:minimize）。
  const preloadChannels = [...preloadSource.matchAll(/ipcRenderer\.(?:invoke|send)\('([^']+)'/g)].map((match) => match[1]);
  const mainChannels = [...mainSource.matchAll(/^\s*trusted(?:Handle|On)\('([^']+)'/gm)].map((match) => match[1]);
  assert.deepEqual([...mainChannels].sort(), [...preloadChannels].sort(), 'preload 与主进程 IPC 通道不一致');
  assert.equal(new Set(mainChannels).size, mainChannels.length, '存在重复注册的 IPC 通道');
  assert.equal((mainSource.match(/^\s*trustedHandle\('/gm) || []).length, 44);
  assert.equal((mainSource.match(/^\s*trustedOn\('/gm) || []).length, 3);
  assert.ok(mainSource.includes('if (mainWindow && event.sender === mainWindow.webContents) activeGeneration = Boolean(active);'), 'app:generating 原有 sender 检查应保留');
  assert.ok(mainSource.includes("require('./security.cjs')"));
  assert.ok(mainSource.includes('const APP_INDEX_PATH = path.join(__dirname, \'dist\', \'index.html\')'));
  assert.ok(mainSource.includes('window.loadFile(APP_INDEX_PATH)'));
  for (const marker of ['will-navigate', 'will-redirect', 'web-contents-created', 'will-attach-webview']) {
    assert.ok(mainSource.includes(marker), `main.cjs 缺少 ${marker}`);
  }
  assert.ok(mainSource.includes('readZipEntries(buffer)'));
  assert.ok(mainSource.includes('MAX_ZIP_FILE_BYTES'));

  // plugin:install-file 已从主进程与 preload 移除
  assert.ok(!mainSource.includes('plugin:install-file'));
  assert.ok(!preloadSource.includes('plugin:install-file'));
  assert.ok(!preloadSource.includes('pluginInstallFile'));
  assert.ok(preloadSource.includes("pluginInstall: () => ipcRenderer.invoke('plugin:install')"));

  // 最小 CSP：位于 head 且不限制 script-src；构建前 index.html 已包含
  const cspMatch = htmlSource.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/);
  assert.ok(cspMatch, 'index.html 缺少 CSP meta');
  const csp = cspMatch[1];
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("base-uri 'none'"));
  assert.ok(csp.includes("form-action 'none'"));
  assert.ok(!/script-src/.test(csp), '阶段 1 CSP 不应限制 script-src');
  assert.ok(htmlSource.indexOf('Content-Security-Policy') < htmlSource.indexOf('type="module"'), 'CSP 应位于 module 脚本之前');

  // package.json：测试链、安全测试脚本与打包清单
  assert.equal(pkg.scripts['test:security'], 'node scripts/test-security.mjs');
  assert.ok(pkg.scripts.test.includes('npm run test:security'));
  assert.ok(pkg.build.files.includes('security.cjs'));
});

test('security: 正则 HTML 代码块使用最小沙箱 iframe，不授予 same-origin/弹窗/表单/顶层导航权限', () => {
  const markdownSource = fs.readFileSync(path.join(repoRoot, 'src', 'markdown.jsx'), 'utf8');
  // 只允许脚本在沙箱内执行（不透明源），禁止 same-origin 及所有危险能力。
  assert.ok(markdownSource.includes("iframe.setAttribute('sandbox', 'allow-scripts')"), '缺少最小 sandbox 属性');
  for (const forbidden of [
    'allow-same-origin', 'allow-top-navigation', 'allow-top-navigation-by-user-activation',
    'allow-popups', 'allow-popups-to-escape-sandbox', 'allow-forms', 'allow-modals',
    'allow-downloads', 'allow-pointer-lock', 'allow-presentation',
    'allow-storage-access-by-user-activation', 'allow-orientation-lock',
  ]) {
    assert.equal(markdownSource.includes(forbidden), false, `不应授予 iframe 权限：${forbidden}`);
  }
  assert.ok(markdownSource.includes("iframe.setAttribute('referrerpolicy', 'no-referrer')"));
  assert.ok(markdownSource.includes('iframe.srcdoc = withHtmlFrameSetup(htmlSource, frameId, frameContext)'));
  assert.ok(markdownSource.includes('frame.contentWindow === event.source'), 'postMessage 高度上报必须校验来源 iframe');
  assert.ok(markdownSource.includes('frame.dataset.frameId === data.id'), 'postMessage 高度上报必须校验 frame id');
  assert.ok(markdownSource.includes('Math.min(1200, Math.max(36, Math.ceil(height)))'), 'height 上报必须限幅');
});

console.log(`\n${passed} security tests passed.`);
