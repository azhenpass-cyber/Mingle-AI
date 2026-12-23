import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dataPaths = require('../dataPaths.cjs');

let passed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
};

const makeTemp = (prefix = 'mingle-data-root-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const removeTemp = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } };

await test('dataPaths: MINGLE_USER_DATA_DIR 最高优先（即使打包且可写）', async () => {
  const temp = makeTemp();
  try {
    const envDir = path.join(temp, 'env-data');
    const plan = dataPaths.planDataRoot({
      envDir,
      isPackaged: true,
      execPath: path.join(temp, 'portable', 'Mingle AI.exe'),
      defaultUserDataDir: path.join(temp, 'appdata', 'mingle-ai-desktop'),
      canWriteDir: () => { throw new Error('环境变量目录不应被便携探测覆盖'); },
      isSystemDir: () => false,
    });
    assert.equal(plan.root, envDir);
    assert.equal(plan.mode, 'env');
    assert.equal(plan.fallbackReason, '');
    assert.equal(dataPaths.DATA_MODE_LABELS.env, '环境变量目录（MINGLE_USER_DATA_DIR）');
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: 打包版可写且非系统目录使用 exeDir/data', async () => {
  const temp = makeTemp();
  try {
    const execPath = path.join(temp, 'portable', 'Mingle AI.exe');
    const plan = dataPaths.planDataRoot({
      envDir: '',
      isPackaged: true,
      execPath,
      defaultUserDataDir: path.join(temp, 'appdata', 'mingle-ai-desktop'),
      canWriteDir: (dir) => dir === path.join(temp, 'portable', 'data'),
      isSystemDir: () => false,
      platform: 'win32',
    });
    assert.equal(plan.root, path.join(temp, 'portable', 'data'));
    assert.equal(plan.mode, 'portable');
    assert.equal(plan.portableDir, path.join(temp, 'portable', 'data'));
    assert.equal(plan.fallbackReason, '');
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: 系统/安装目录回退 AppData 并记录原因', async () => {
  const temp = makeTemp();
  try {
    const appDataRoot = path.join(temp, 'appdata', 'mingle-ai-desktop');
    const plan = dataPaths.planDataRoot({
      envDir: '',
      isPackaged: true,
      execPath: path.join(temp, 'Program Files', 'Mingle AI', 'Mingle AI.exe'),
      defaultUserDataDir: appDataRoot,
      canWriteDir: () => { throw new Error('系统目录不应尝试写入'); },
      isSystemDir: (dir) => /Program Files/i.test(dir),
      platform: 'win32',
    });
    assert.equal(plan.root, appDataRoot);
    assert.equal(plan.mode, 'appdata');
    assert.equal(plan.fallbackCode, 'system-dir');
    assert.match(plan.fallbackReason, /系统或安装目录/);
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: 解压目录不可写回退 AppData 并记录原因', async () => {
  const temp = makeTemp();
  try {
    const appDataRoot = path.join(temp, 'appdata', 'mingle-ai-desktop');
    const plan = dataPaths.planDataRoot({
      envDir: '',
      isPackaged: true,
      execPath: path.join(temp, 'portable', 'Mingle AI.exe'),
      defaultUserDataDir: appDataRoot,
      canWriteDir: () => false,
      isSystemDir: () => false,
      platform: 'win32',
    });
    assert.equal(plan.root, appDataRoot);
    assert.equal(plan.mode, 'appdata');
    assert.equal(plan.fallbackCode, 'not-writable');
    assert.match(plan.fallbackReason, /不可写/);
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: 开发模式默认使用系统用户目录', async () => {
  const temp = makeTemp();
  try {
    const appDataRoot = path.join(temp, 'appdata', 'mingle-ai-desktop');
    const plan = dataPaths.planDataRoot({
      envDir: '',
      isPackaged: false,
      execPath: path.join(temp, 'dev', 'electron.exe'),
      defaultUserDataDir: appDataRoot,
      canWriteDir: () => { throw new Error('开发模式不应探测便携目录'); },
      isSystemDir: () => { throw new Error('开发模式不应检查安装目录'); },
      platform: 'win32',
    });
    assert.equal(plan.root, appDataRoot);
    assert.equal(plan.mode, 'appdata');
    assert.equal(plan.fallbackReason, '');
    assert.equal(plan.fallbackCode, '');
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: 系统/安装目录识别的 Windows 常见位置', async () => {
  const temp = makeTemp();
  try {
    const programFiles = path.join(temp, 'Program Files');
    const windowsRoot = path.join(temp, 'Windows');
    const localAppData = path.join(temp, 'LocalAppData');
    const env = {
      ProgramFiles: programFiles,
      ProgramW6432: programFiles,
      'ProgramFiles(x86)': path.join(temp, 'Program Files (x86)'),
      SystemRoot: windowsRoot,
      windir: windowsRoot,
      LOCALAPPDATA: localAppData,
    };
    const options = { platform: 'win32', env };
    assert.equal(dataPaths.isSystemOrInstallDirectory(path.join(programFiles, 'Mingle AI'), options), true);
    assert.equal(dataPaths.isSystemOrInstallDirectory(path.join(programFiles, 'Mingle AI', 'data'), options), true);
    assert.equal(dataPaths.isSystemOrInstallDirectory(path.join(windowsRoot, 'System32'), options), true);
    assert.equal(dataPaths.isSystemOrInstallDirectory(path.join(localAppData, 'Programs', 'Mingle AI'), options), true);
    assert.equal(dataPaths.isSystemOrInstallDirectory(path.join(localAppData, 'Programs', 'Mingle AI', 'data'), options), true);
    assert.equal(dataPaths.isSystemOrInstallDirectory(path.join(temp, 'portable', 'data'), options), false);
    // 仅前缀相同但不在子目录内时不应误判
    assert.equal(dataPaths.isSystemOrInstallDirectory(`${programFiles}-portable${path.sep}data`, options), false);
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: ensureDataLayoutSync 创建全部分类目录并可重复调用', async () => {
  const temp = makeTemp();
  try {
    const root = path.join(temp, 'portable', 'data');
    assert.equal(dataPaths.ensureDataLayoutSync(root), path.resolve(root));
    for (const name of ['images', 'avatars', 'backups', 'plugins', 'plugin-data', 'logs', 'cache']) {
      assert.equal(fs.statSync(path.join(root, name)).isDirectory(), true, `${name} 应存在且为目录`);
    }
    dataPaths.ensureDataLayoutSync(root);
    assert.equal(fs.existsSync(path.join(root, 'state.json')), false, 'state.json 由首次保存创建，启动时不应预建空文件');
    assert.throws(() => dataPaths.ensureDataLayoutSync(''), /数据目录为空/);
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: 旧数据迁移计划只列出存在项，state.json 最后复制', async () => {
  const temp = makeTemp();
  try {
    const sourceDir = path.join(temp, 'legacy');
    const targetDir = path.join(temp, 'portable', 'data');
    fs.mkdirSync(path.join(sourceDir, 'images'), { recursive: true });
    fs.mkdirSync(path.join(sourceDir, 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(sourceDir, 'state.json'), '{"sessions":[]}');
    fs.writeFileSync(path.join(sourceDir, 'plugins-registry.json'), '{"plugins":{}}');
    // 故意创建一些不在清单里的文件/目录，确认不会被复制
    fs.writeFileSync(path.join(sourceDir, 'secret.txt'), 'do not copy');
    fs.mkdirSync(path.join(sourceDir, 'unrelated'), { recursive: true });
    dataPaths.ensureDataLayoutSync(targetDir);

    const plan = dataPaths.buildMigrationPlan({
      sourceDir,
      targetDir,
      exists: (file) => fs.existsSync(file),
    });
    assert.equal(plan.shouldPrompt, true);
    assert.equal(plan.reason, 'available');
    assert.equal(plan.sourceHasState, true);
    assert.equal(plan.targetHasState, false);
    assert.deepEqual(plan.items.map((item) => item.name), ['images', 'plugins', 'plugins-registry.json', 'state.json']);
    assert.equal(plan.items.at(-1).name, 'state.json');
    assert.equal(plan.items.find((item) => item.name === 'images').kind, 'dir');
    assert.equal(plan.items.find((item) => item.name === 'plugins-registry.json').kind, 'file');
    assert.equal(plan.skipped.includes('avatars'), true);
    assert.equal(plan.skipped.includes('backups'), true);
    assert.equal(plan.items.some((item) => item.name === 'unrelated'), false);
    // 计划不修改任何文件
    assert.equal(fs.existsSync(path.join(sourceDir, 'state.json')), true);
    assert.equal(fs.existsSync(path.join(targetDir, 'state.json')), false);
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: 迁移计划在目标已有 state.json 或旧目录无 state.json 时不提示', async () => {
  const temp = makeTemp();
  try {
    const sourceDir = path.join(temp, 'legacy');
    const targetDir = path.join(temp, 'target');
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, 'state.json'), '{}');
    fs.writeFileSync(path.join(targetDir, 'state.json'), '{}');
    let plan = dataPaths.buildMigrationPlan({ sourceDir, targetDir });
    assert.equal(plan.shouldPrompt, false);
    assert.equal(plan.targetHasState, true);
    assert.equal(plan.reason, 'target-has-state');

    const emptyLegacy = path.join(temp, 'empty-legacy');
    fs.mkdirSync(emptyLegacy, { recursive: true });
    plan = dataPaths.buildMigrationPlan({ sourceDir: emptyLegacy, targetDir: path.join(temp, 'new-target') });
    assert.equal(plan.shouldPrompt, false);
    assert.equal(plan.sourceHasState, false);
    assert.equal(plan.reason, 'no-legacy-state');
    assert.equal(dataPaths.buildMigrationPlan({ sourceDir: '', targetDir: '' }).reason, 'invalid-paths');
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: runMigrationPlan 复制存在项、保留旧目录、跳过已存在文件', async () => {
  const temp = makeTemp();
  try {
    const sourceDir = path.join(temp, 'legacy');
    const targetDir = path.join(temp, 'portable', 'data');
    const imageSource = path.join(sourceDir, 'images', 'a.png');
    const imageTarget = path.join(targetDir, 'images', 'a.png');
    const stateSource = path.join(sourceDir, 'state.json');
    fs.mkdirSync(path.join(sourceDir, 'images'), { recursive: true });
    fs.mkdirSync(path.join(sourceDir, 'plugin-data', 'p1'), { recursive: true });
    fs.writeFileSync(imageSource, 'legacy-image');
    fs.writeFileSync(path.join(sourceDir, 'plugin-data', 'p1', 'vars.json'), '{"x":1}');
    fs.writeFileSync(stateSource, '{"sessions":[1]}');
    fs.writeFileSync(path.join(sourceDir, 'plugins-registry.json'), '{"plugins":{}}');
    fs.writeFileSync(path.join(sourceDir, 'plugin-vars.json'), '{}');
    fs.writeFileSync(path.join(sourceDir, 'window-state.json'), '{"width":1000}');
    fs.writeFileSync(path.join(sourceDir, 'unrelated.txt'), 'should-not-copy');

    dataPaths.ensureDataLayoutSync(targetDir);
    // 目标已有一个同名图片：迁移不应覆盖它
    fs.writeFileSync(imageTarget, 'newer-target-image');

    const plan = dataPaths.buildMigrationPlan({ sourceDir, targetDir, exists: (file) => fs.existsSync(file) });
    const result = await dataPaths.runMigrationPlan(plan);
    assert.equal(fs.readFileSync(imageTarget, 'utf8'), 'newer-target-image', '目标已有文件不被覆盖');
    assert.equal(fs.readFileSync(path.join(targetDir, 'images', 'a.png'), 'utf8'), 'newer-target-image');
    assert.equal(fs.readFileSync(path.join(targetDir, 'state.json'), 'utf8'), '{"sessions":[1]}');
    assert.equal(fs.readFileSync(path.join(targetDir, 'plugin-data', 'p1', 'vars.json'), 'utf8'), '{"x":1}');
    assert.equal(fs.readFileSync(path.join(targetDir, 'window-state.json'), 'utf8'), '{"width":1000}');
    assert.equal(fs.existsSync(path.join(targetDir, 'unrelated.txt')), false, '清单外文件不复制');
    assert.equal(fs.readFileSync(stateSource, 'utf8'), '{"sessions":[1]}', '旧数据保留');
    assert.equal(fs.readFileSync(imageSource, 'utf8'), 'legacy-image', '旧图片保留');
    assert.equal(fs.existsSync(sourceDir), true, '旧目录不删除');
    assert.equal(result.copied.includes('state.json'), true);
    assert.equal(result.copied.includes('images'), true);
    assert.equal(result.skipped.includes('images/a.png'), true);
    assert.equal(fs.existsSync(path.join(targetDir, 'avatars')), true, '目标分类目录仍在');
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: 迁移标记读写与损坏容错；无计划时不执行复制', async () => {
  const temp = makeTemp();
  try {
    const root = path.join(temp, 'data');
    assert.equal(dataPaths.readMigrationMarker(root), null);
    const written = dataPaths.writeMigrationMarker(root, { declinedAt: '2026-12-23T00:00:00.000Z' });
    assert.equal(typeof written.at, 'string');
    const marker = dataPaths.readMigrationMarker(root);
    assert.equal(marker.declinedAt, '2026-12-23T00:00:00.000Z');
    assert.equal(fs.existsSync(dataPaths.migrationMarkerPath(root)), true);
    fs.writeFileSync(dataPaths.migrationMarkerPath(root), '{broken');
    assert.equal(dataPaths.readMigrationMarker(root), null);
    await assert.rejects(() => dataPaths.runMigrationPlan({ items: [], shouldPrompt: false }), /没有可迁移的旧数据/);
  } finally {
    removeTemp(temp);
  }
});

await test('dataPaths: ComfyUI 默认 URL 列表与 /system_stats 路径', async () => {
  assert.deepEqual(dataPaths.DEFAULT_COMFY_URLS, [
    'http://127.0.0.1:8188',
    'http://127.0.0.1:8189',
    'http://127.0.0.1:8190',
  ]);
  assert.equal(dataPaths.COMFY_STATS_PATH, '/system_stats');
  assert.equal(dataPaths.comfyStatsUrl('http://127.0.0.1:8188/'), 'http://127.0.0.1:8188/system_stats');
  assert.equal(dataPaths.comfyStatsUrl(''), '');
});

await test('dataPaths: detectComfyUI 依次探测并在后续地址成功时返回该地址与 stats', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, signal: init?.signal });
    if (calls.length === 1) throw new Error('ECONNREFUSED');
    if (calls.length === 2) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ system: { comfyui_version: '0.3.40' }, devices: [] }) };
  };
  const result = await dataPaths.detectComfyUI({
    fetchImpl,
    candidates: ['http://127.0.0.1:8188', 'http://127.0.0.1:8189', 'http://127.0.0.1:8190'],
    timeoutMs: 500,
  });
  assert.equal(result.reachable, true);
  assert.equal(result.url, 'http://127.0.0.1:8190');
  assert.deepEqual(result.stats, { system: { comfyui_version: '0.3.40' }, devices: [] });
  assert.equal(result.error, '');
  assert.equal(result.attempts.length, 3);
  assert.equal(result.attempts[0].ok, false);
  assert.equal(result.attempts[1].status, 500);
  assert.equal(result.attempts[2].ok, true);
  assert.deepEqual(calls.map((item) => item.url), [
    'http://127.0.0.1:8188/system_stats',
    'http://127.0.0.1:8189/system_stats',
    'http://127.0.0.1:8190/system_stats',
  ]);
  assert.ok(calls.every((item) => item.signal), '每次请求都应传入 AbortSignal');
});

await test('dataPaths: detectComfyUI 全部失败返回 reachable=false 与原因', async () => {
  const fetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const result = await dataPaths.detectComfyUI({ fetchImpl, candidates: ['http://127.0.0.1:8188', 'http://127.0.0.1:8189'], timeoutMs: 500 });
  assert.equal(result.reachable, false);
  assert.equal(result.url, '');
  assert.equal(result.stats, null);
  assert.equal(result.attempts.length, 2);
  assert.match(result.error, /未检测到本机 ComfyUI/);
  assert.match(result.error, /127\.0\.0\.1:8188/);
  assert.match(result.error, /127\.0\.0\.1:8189/);

  const invalidJson = await dataPaths.detectComfyUI({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } }),
    candidates: ['http://127.0.0.1:8188'],
    timeoutMs: 500,
  });
  assert.equal(invalidJson.reachable, false);
  assert.equal(invalidJson.attempts[0].error, '响应不是有效 JSON');
});

await test('dataPaths: detectComfyUI 短超时会中止请求且不抛出到调用方', async () => {
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({}) }), 5000);
    init.signal.addEventListener('abort', () => {
      clearTimeout(timer);
      const error = new Error('The operation was aborted');
      error.name = 'AbortError';
      reject(error);
    });
  });
  const started = Date.now();
  const result = await dataPaths.detectComfyUI({
    fetchImpl,
    candidates: ['http://127.0.0.1:8188'],
    timeoutMs: 30,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.reachable, false);
  assert.equal(result.attempts[0].error, 'timeout');
  assert.ok(elapsed < 1500, `应在短超时后结束，实际 ${elapsed}ms`);
  assert.match(result.error, /未检测到本机 ComfyUI/);
});

await test('dataPaths: 便携目录首次启动复制旧 Local State 以解密 safeStorage 密钥', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mingle-localstate-'));
  try {
    const source = path.join(base, 'legacy');
    const target = path.join(base, 'portable', 'cache');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, 'Local State'), '{"os_crypt":{"encrypted_key":"legacy"}}', 'utf8');
    assert.equal(dataPaths.copyLegacyLocalState(source, target), true);
    assert.equal(fs.readFileSync(path.join(target, 'Local State'), 'utf8'), '{"os_crypt":{"encrypted_key":"legacy"}}');
    // 已有目标不覆盖；源缺失返回 false
    fs.writeFileSync(path.join(target, 'Local State'), 'existing', 'utf8');
    assert.equal(dataPaths.copyLegacyLocalState(source, target), false);
    assert.equal(fs.readFileSync(path.join(target, 'Local State'), 'utf8'), 'existing');
    assert.equal(dataPaths.copyLegacyLocalState(path.join(base, 'missing'), target), false);
    // 源与目标相同不复制
    assert.equal(dataPaths.copyLegacyLocalState(source, source), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

console.log(`\n${passed} data-root tests passed.`);
