import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildContentPack,
  exportContentPack,
  parseContentPack,
  serializeContentPack,
  validateContentPack,
  ContentPackError,
  CONTENT_PACK_FORMAT,
} from '../src/contentPack.js';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString('base64');
const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`;

const CHARACTER = {
  id: 'character-lin',
  name: '林深',
  avatar: PNG_DATA_URL,
  color: '#337f74',
  category: '通用',
  description: '冷静的图书管理员',
  personality: ['冷静', '细心'],
  systemPrompt: '你是{{char}}，请保持角色设定。',
  greetings: ['你好，{{user}}。', '雨还在下。'],
  exampleMessages: [
    { role: 'user', content: '晚上好' },
    { role: 'assistant', content: '晚上好。' },
  ],
  voice: { providerId: '', voiceId: '' },
  imageStyle: { providerId: '', preset: '' },
  emotions: [
    { id: 'emo-neutral', label: 'neutral', image: PNG_DATA_URL },
    { id: 'emo-smile', label: 'smile', image: PNG_DATA_URL },
  ],
  defaultEmotion: 'neutral',
  background: PNG_DATA_URL,
  builtin: true,
  createdAt: '2026-12-23T00:00:00.000Z',
  updatedAt: '2026-12-23T00:00:00.000Z',
};

const PRESET = {
  id: 'preset-test',
  name: '测试预设',
  description: '测试用预设',
  entries: [
    { id: 'preset-entry-1', name: '启用条目', content: '内容一', enabled: true, role: 'system' },
    { id: 'preset-entry-2', name: '关闭条目', content: '内容二', enabled: false, role: 'system' },
  ],
  temperature: 0.7,
  maxTokens: 1024,
  createdAt: '2026-12-23T00:00:00.000Z',
  updatedAt: '2026-12-23T00:00:00.000Z',
};

const WORLDBOOK = {
  id: 'worldbook-test',
  name: '测试世界书',
  description: '测试用世界书',
  enabled: true,
  entries: [
    { id: 'lore-1', name: '常驻设定', keywords: ['魔法'], content: '魔法设定。', constant: true, enabled: true, priority: 10 },
    { id: 'lore-2', name: '关闭设定', keywords: ['剑'], content: '关闭的设定。', constant: false, enabled: false, priority: 0 },
  ],
  createdAt: '2026-12-23T00:00:00.000Z',
  updatedAt: '2026-12-23T00:00:00.000Z',
};

const REGEX_RULES = [
  { id: 'regex-1', name: '去括号', pattern: '（[^）]*）', replacement: '', flags: 'g', enabled: false },
];

const MANIFEST = {
  name: '测试内容包',
  version: '1.0.0',
  author: '测试作者',
  license: 'MIT',
  description: '用于核心测试的内容包',
  createdAt: '2026-12-23T00:00:00.000Z',
};

function makeInput(extra = {}) {
  const merged = {
    manifest: { ...MANIFEST },
    characters: [CHARACTER],
    presets: [PRESET],
    worldbooks: [WORLDBOOK],
    regex: REGEX_RULES,
    assets: [{ path: 'assets/cover.png', data: PNG_BYTES }],
    ...extra,
  };
  if (extra.manifest) merged.manifest = { ...MANIFEST, ...extra.manifest };
  return merged;
}

function makePack(extra = {}, options = {}) {
  return buildContentPack(makeInput(extra), options);
}

function makeText(extra = {}, options = {}) {
  return serializeContentPack(makePack(extra), options);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function assertError(result, code) {
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.code === code), `expected ${code}, got ${JSON.stringify(result.errors.map((item) => item.code))}`);
}

function contentEntry(pack, path) {
  return pack.manifest.contents.find((item) => item.path === path);
}

function fileEntry(pack, path) {
  return pack.files.find((item) => item.path === path);
}

function updateJsonFile(pack, matcher, mutate) {
  const file = pack.files.find(matcher);
  assert.ok(file, 'JSON file not found');
  const content = contentEntry(pack, file.path);
  const data = JSON.parse(file.data);
  mutate(data);
  file.data = JSON.stringify(data);
  content.bytes = Buffer.byteLength(file.data, 'utf8');
}

function updateAssetFile(pack, matcher, newBytes) {
  const file = pack.files.find(matcher);
  assert.ok(file, 'asset file not found');
  const content = contentEntry(pack, file.path);
  file.data = Buffer.from(newBytes).toString('base64');
  content.bytes = newBytes.length;
}

function renamePath(pack, matcher, newPath, newMediaType) {
  const file = pack.files.find(matcher);
  assert.ok(file, 'file not found');
  const content = contentEntry(pack, file.path);
  file.path = newPath;
  content.path = newPath;
  if (newMediaType !== undefined) content.mediaType = newMediaType;
}

test('正常包：构建、导出、解析、资源引用还原与默认开关', () => {
  const pack = makePack();
  assert.equal(pack.format, CONTENT_PACK_FORMAT);
  assert.equal(pack.manifest.name, MANIFEST.name);
  assert.equal(pack.manifest.license, 'MIT');
  assert.equal(pack.manifest.contents.length, pack.files.length);
  assert.equal(pack.files.length, 9);

  const charFile = pack.files.find((item) => item.path.startsWith('character/'));
  const charData = JSON.parse(charFile.data);
  assert.equal(charData.avatar, 'minglepack://assets/character-1-avatar.png');
  assert.equal(charData.background, 'minglepack://assets/character-1-background.png');
  assert.equal(charData.emotions[0].image, 'minglepack://assets/character-1-emotion-1.png');
  assert.equal(charData.emotions[1].image, 'minglepack://assets/character-1-emotion-2.png');
  assert.equal(charData.builtin, false);
  for (const assetPath of [
    'assets/character-1-avatar.png',
    'assets/character-1-background.png',
    'assets/character-1-emotion-1.png',
    'assets/character-1-emotion-2.png',
    'assets/cover.png',
  ]) {
    assert.ok(fileEntry(pack, assetPath), `missing ${assetPath}`);
  }
  for (const content of pack.manifest.contents) {
    const file = fileEntry(pack, content.path);
    assert.ok(file, `missing file ${content.path}`);
    const actualBytes = content.role === 'asset'
      ? Buffer.from(file.data, 'base64').length
      : Buffer.byteLength(file.data, 'utf8');
    assert.equal(content.bytes, actualBytes, `size mismatch ${content.path}`);
  }

  const text = serializeContentPack(pack, { pretty: true });
  const res = parseContentPack(text);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.errors.length, 0);
  const preview = res.preview;
  assert.equal(preview.manifest.name, '测试内容包');
  assert.equal(preview.manifest.version, '1.0.0');
  assert.equal(preview.manifest.author, '测试作者');
  assert.equal(preview.manifest.license, 'MIT');
  assert.equal(preview.counts.characters, 1);
  assert.equal(preview.counts.presets, 1);
  assert.equal(preview.counts.worldbooks, 1);
  assert.equal(preview.counts.regexRules, 1);
  assert.equal(preview.counts.assets, 5);
  assert.equal(preview.counts.files, 9);
  assert.equal(preview.characters[0].name, '林深');
  assert.equal(preview.characters[0].avatar, PNG_DATA_URL);
  assert.equal(preview.characters[0].background, PNG_DATA_URL);
  assert.equal(preview.characters[0].emotions.length, 2);
  assert.equal(preview.characters[0].emotions[0].image, PNG_DATA_URL);
  assert.equal(preview.characters[0].builtin, false);
  assert.equal(preview.presets[0].entries[1].enabled, false);
  assert.equal(preview.presets[0].builtin, false);
  assert.equal(preview.worldbooks[0].entries[1].enabled, false);
  assert.equal(preview.worldbooks[0].builtin, false);
  assert.equal(preview.regex[0].enabled, false);
  assert.equal(preview.regex[0].pattern, '（[^）]*）');
  assert.ok(res.warnings.some((item) => item.code === 'ASSET_UNUSED' && item.path === 'assets/cover.png'));
  const cover = preview.assets.find((item) => item.path === 'assets/cover.png');
  assert.equal(cover.referenced, false);
  assert.equal(cover.mediaType, 'image/png');
  assert.equal(cover.data, PNG_BASE64);
  assert.equal(validateContentPack(text).ok, true);
  assert.equal('preview' in validateContentPack(text), false);
});

test('复用现有 normalize：SillyTavern 角色卡、预设、世界书与正则', () => {
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'ST 角色',
      description: '来自 ST 的角色',
      personality: '冷静',
      scenario: '雨夜',
      first_mes: '你好，{{user}}。',
      alternate_greetings: ['又见面了。'],
      mes_example: '<START>\n{{user}}: 晚上好\n{{char}}: 晚上好。',
      system_prompt: '请保持角色。',
      character_book: { name: '内置设定', entries: { a: { keys: ['学院'], comment: '学院', content: '学院设定。' } } },
    },
  };
  const stPreset = {
    name: 'ST 预设',
    temperature: 0.7,
    openai_max_tokens: 1024,
    prompts: [
      { identifier: 'main', name: '主提示', role: 'system', content: '主提示内容' },
      { identifier: 'off', name: '关闭', role: 'system', content: '关闭内容' },
      { identifier: 'u', name: '示例', role: 'user', content: '用户示例' },
    ],
    prompt_order: [
      { character_id: 1, order: [{ identifier: 'main', enabled: true }, { identifier: 'off', enabled: false }] },
    ],
  };
  const stBook = {
    name: 'ST 世界书',
    entries: { 0: { key: '港口', comment: '港口', content: '港口设定', disable: true } },
  };
  const stRegex = { regex_scripts: [{ scriptName: '去括号', findRegex: '/（[^）]*）/g', replaceString: '', disabled: true }] };

  const pack = buildContentPack({
    manifest: { name: 'ST 兼容包', version: '1.0.0', author: '测试作者' },
    characters: [card],
    presets: [stPreset],
    worldbooks: [stBook],
    regex: [stRegex],
  });
  const res = parseContentPack(serializeContentPack(pack));
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  const preview = res.preview;
  assert.equal(preview.characters[0].name, 'ST 角色');
  assert.equal(preview.characters[0].greetings[0], '你好，{{user}}。');
  assert.equal(preview.characters[0].greetings[1], '又见面了。');
  assert.equal(preview.characters[0].exampleMessages.length, 2);
  assert.match(preview.characters[0].systemPrompt, /来自 ST 的角色/);
  assert.equal('license' in preview.manifest, false);
  assert.equal(preview.presets[0].entries.length, 3);
  assert.equal(preview.presets[0].entries[1].enabled, false);
  assert.equal(preview.presets[0].entries[2].role, 'user');
  assert.equal(preview.presets[0].temperature, 0.7);
  assert.equal(preview.worldbooks[0].entries[0].enabled, false);
  assert.equal(preview.regex[0].enabled, false);
  assert.equal(preview.regex[0].pattern, '（[^）]*）');
});

test('路径穿越、绝对路径与非法路径字符一律拒绝', () => {
  const pack = makePack();
  const badPaths = [
    'character/../evil.json',
    'character/./evil.json',
    'character//evil.json',
    'character\\evil.json',
    '/character/evil.json',
    'C:/character/evil.json',
    'character/%2e%2e/evil.json',
    'character/con.json',
    'character/.hidden.json',
  ];
  for (const bad of badPaths) {
    const tampered = clone(pack);
    renamePath(tampered, (item) => item.path.startsWith('character/'), bad);
    const res = parseContentPack(JSON.stringify(tampered));
    assert.equal(res.ok, false, `${bad} should be rejected`);
    assert.ok(res.errors.some((item) => item.code === 'PATH_INVALID'), `${bad}: ${JSON.stringify(res.errors.map((item) => item.code))}`);
  }
  const assetBad = clone(pack);
  renamePath(assetBad, (item) => item.path === 'assets/cover.png', 'assets/../../evil.png');
  assertError(parseContentPack(JSON.stringify(assetBad)), 'PATH_INVALID');
});

test('角色资源引用：穿越、缺失、外链与 SVG 均被拒绝', () => {
  const pack = makePack();
  const withAvatar = (ref) => {
    const tampered = clone(pack);
    updateJsonFile(tampered, (item) => item.path.startsWith('character/'), (data) => { data.avatar = ref; });
    return tampered;
  };
  assertError(parseContentPack(JSON.stringify(withAvatar('minglepack://assets/../evil.png'))), 'ASSET_REF_INVALID');
  assertError(parseContentPack(JSON.stringify(withAvatar('minglepack://assets/missing.png'))), 'ASSET_REF_MISSING');
  assertError(parseContentPack(JSON.stringify(withAvatar('https://example.com/a.png'))), 'ASSET_EXTERNAL');
  assertError(parseContentPack(JSON.stringify(withAvatar('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='))), 'ASSET_TYPE');
});

test('重复清单项与重复文件（含大小写）被拒绝', () => {
  const pack = makePack();
  const dupContent = clone(pack);
  dupContent.manifest.contents.push({ ...dupContent.manifest.contents.find((item) => item.path === 'assets/cover.png') });
  assertError(parseContentPack(JSON.stringify(dupContent)), 'PATH_DUPLICATE');

  const dupFile = clone(pack);
  const coverFile = dupFile.files.find((item) => item.path === 'assets/cover.png');
  dupFile.files.push({ ...coverFile });
  assertError(parseContentPack(JSON.stringify(dupFile)), 'PATH_DUPLICATE');

  const caseDup = clone(pack);
  const coverContent = caseDup.manifest.contents.find((item) => item.path === 'assets/cover.png');
  const cover = caseDup.files.find((item) => item.path === 'assets/cover.png');
  caseDup.manifest.contents.push({ ...coverContent, path: 'assets/Cover.png' });
  caseDup.files.push({ ...cover, path: 'assets/Cover.png' });
  assertError(parseContentPack(JSON.stringify(caseDup)), 'PATH_DUPLICATE');

  assert.throws(
    () => buildContentPack(makeInput({
      assets: [
        { path: 'assets/cover.png', data: PNG_BYTES },
        { path: 'assets/Cover.png', data: PNG_BYTES },
      ],
    })),
    (error) => error instanceof ContentPackError && error.code === 'PATH_DUPLICATE',
  );
});

test('清单与文件不一致：缺失、未声明、大小、角色、媒体类型与 manifest 字段', () => {
  const pack = makePack();
  const missing = clone(pack);
  missing.files = missing.files.filter((item) => item.path !== 'assets/cover.png');
  assertError(parseContentPack(JSON.stringify(missing)), 'FILE_MISSING');

  const undeclared = clone(pack);
  undeclared.files.push({ path: 'assets/extra.png', encoding: 'base64', data: PNG_BASE64 });
  assertError(parseContentPack(JSON.stringify(undeclared)), 'FILE_UNDECLARED');

  const wrongSize = clone(pack);
  contentEntry(wrongSize, 'assets/cover.png').bytes += 1;
  assertError(parseContentPack(JSON.stringify(wrongSize)), 'FILE_SIZE_MISMATCH');

  const wrongRole = clone(pack);
  contentEntry(wrongRole, 'character/1-character.json').role = 'preset';
  assertError(parseContentPack(JSON.stringify(wrongRole)), 'PATH_ROLE_MISMATCH');

  const wrongMedia = clone(pack);
  contentEntry(wrongMedia, 'character/1-character.json').mediaType = 'text/plain';
  assertError(parseContentPack(JSON.stringify(wrongMedia)), 'CONTENT_MEDIA_TYPE');

  const missingAuthor = clone(pack);
  delete missingAuthor.manifest.author;
  assertError(parseContentPack(JSON.stringify(missingAuthor)), 'MANIFEST_FIELD');

  const extraRoot = clone(pack);
  extraRoot.scripts = ['alert(1)'];
  assertError(parseContentPack(JSON.stringify(extraRoot)), 'PACK_UNKNOWN_FIELD');

  const extraManifest = clone(pack);
  extraManifest.manifest.entry = 'main.js';
  assertError(parseContentPack(JSON.stringify(extraManifest)), 'PACK_UNKNOWN_FIELD');

  const badVersion = clone(pack);
  badVersion.formatVersion = 2;
  assertError(parseContentPack(JSON.stringify(badVersion)), 'PACK_VERSION_UNSUPPORTED');

  const badFormat = clone(pack);
  badFormat.format = 'something-else';
  assertError(parseContentPack(JSON.stringify(badFormat)), 'PACK_FORMAT_INVALID');
});

test('资源大小/类型限制：超大、总量、伪装文件与限制调低', () => {
  const text = makeText();
  assertError(parseContentPack(text, { limits: { maxPackBytes: 100 } }), 'PACK_TOO_LARGE');
  assertError(parseContentPack(text, { limits: { maxFiles: 3 } }), 'FILE_COUNT_LIMIT');
  assertError(parseContentPack(text, { limits: { maxAssetBytes: 4 } }), 'ASSET_TOO_LARGE');
  assertError(parseContentPack(text, { limits: { maxAssetTotalBytes: 10 } }), 'ASSET_TOTAL_TOO_LARGE');
  assertError(parseContentPack(text, { limits: { maxJsonFileBytes: 10 } }), 'FILE_TOO_LARGE');
  assertError(parseContentPack(text, { limits: { maxJsonNodes: 50 } }), 'PACK_JSON_LIMIT');

  assert.throws(
    () => buildContentPack(
      makeInput({ assets: [{ path: 'assets/cover.png', data: new Uint8Array([1, 2, 3]) }] }),
      { limits: { maxAssetBytes: 2 } },
    ),
    (error) => error instanceof ContentPackError && error.code === 'ASSET_TOO_LARGE',
  );

  const svg = clone(makePack());
  renamePath(svg, (item) => item.path === 'assets/cover.png', 'assets/cover.svg', 'image/svg+xml');
  updateAssetFile(svg, (item) => item.path === 'assets/cover.svg', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
  assertError(parseContentPack(JSON.stringify(svg)), 'ASSET_TYPE');

  const fake = clone(makePack());
  updateAssetFile(fake, (item) => item.path === 'assets/cover.png', new TextEncoder().encode('<html><script>alert(1)</script></html>'));
  assertError(parseContentPack(JSON.stringify(fake)), 'ASSET_MAGIC_MISMATCH');
});

test('类 ZIP 炸弹限制：JSON 深度/节点与原型污染字段', () => {
  const pack = makePack();
  const deep = clone(pack);
  let nested = { leaf: 'ok' };
  for (let i = 0; i < 60; i += 1) nested = { next: nested };
  updateJsonFile(deep, (item) => item.path.startsWith('character/'), (data) => { data.deep = nested; });
  assertError(parseContentPack(JSON.stringify(deep)), 'PACK_JSON_LIMIT');

  const proto = clone(pack);
  const protoFile = proto.files.find((item) => item.path.startsWith('character/'));
  const protoContent = contentEntry(proto, protoFile.path);
  protoFile.data = '{"name":"x","__proto__":{"polluted":true},"systemPrompt":"","greetings":[],"exampleMessages":[]}';
  protoContent.bytes = Buffer.byteLength(protoFile.data, 'utf8');
  const res = parseContentPack(JSON.stringify(proto));
  assertError(res, 'PACK_KEY_FORBIDDEN');
  assert.equal(({}).polluted, undefined);
});

test('无脚本执行边界：脚本资源/脚本字段拒绝，文本载荷只作为数据', () => {
  const pack = makePack();
  for (const [ext, media] of [['js', 'text/javascript'], ['html', 'text/html'], ['svg', 'image/svg+xml'], ['exe', 'application/octet-stream']]) {
    const tampered = clone(pack);
    renamePath(tampered, (item) => item.path === 'assets/cover.png', `assets/evil.${ext}`, media);
    assertError(parseContentPack(JSON.stringify(tampered)), 'ASSET_TYPE');
  }
  const extraRoot = clone(pack);
  extraRoot.scripts = ['evil'];
  assertError(parseContentPack(JSON.stringify(extraRoot)), 'PACK_UNKNOWN_FIELD');

  globalThis.__contentPackExecuted = false;
  const payload = '(()=>{ globalThis.__contentPackExecuted = true; })()';
  const char = { ...CHARACTER, name: payload, systemPrompt: `process.exit(1); // ${payload}` };
  delete char.avatar;
  delete char.background;
  delete char.emotions;
  const packWithText = buildContentPack({
    manifest: { name: '文本载荷', version: '1.0.0', author: '测试作者' },
    characters: [char],
  });
  const res = parseContentPack(serializeContentPack(packWithText));
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.preview.characters[0].name, payload);
  assert.match(res.preview.characters[0].systemPrompt, /process\.exit\(1\)/);
  assert.equal(globalThis.__contentPackExecuted, false);

  const source = fs.readFileSync(new URL('../src/contentPack.js', import.meta.url), 'utf8');
  assert.equal(/\beval\s*\(/.test(source), false, 'contentPack.js 不应包含 eval 调用');
  assert.equal(/new\s+Function\s*\(/.test(source), false, 'contentPack.js 不应动态构造函数');
  assert.equal(/\bimport\s*\(/.test(source), false, 'contentPack.js 不应动态 import');
  assert.equal(/\brequire\s*\(/.test(source), false, 'contentPack.js 不应使用 require');
  assert.equal(/child_process/.test(source), false, 'contentPack.js 不应接触子进程');
  assert.equal(/\bnode:/.test(source), false, 'contentPack.js 不应依赖 Node 专属模块');
});

test('导出再导入 round-trip：序列化稳定，预览数据可重新打包', () => {
  const pack1 = makePack();
  const text1 = serializeContentPack(pack1, { pretty: true });
  const res1 = parseContentPack(text1);
  assert.equal(res1.ok, true, JSON.stringify(res1.errors));
  const text2 = serializeContentPack(res1.pack, { pretty: true });
  assert.equal(text2, text1);
  const res2 = parseContentPack(text2);
  assert.equal(res2.ok, true);
  assert.deepEqual(res2.preview, res1.preview);

  const rebuilt = buildContentPack({
    manifest: res1.preview.manifest,
    characters: res1.preview.characters,
    presets: res1.preview.presets,
    worldbooks: res1.preview.worldbooks,
    regex: res1.preview.regex,
    assets: res1.preview.assets.filter((asset) => !asset.referenced),
  });
  const res3 = parseContentPack(serializeContentPack(rebuilt));
  assert.equal(res3.ok, true, JSON.stringify(res3.errors));
  assert.deepEqual(res3.preview, res1.preview);

  const exported = exportContentPack(makeInput());
  assert.equal(parseContentPack(exported).ok, true);
});

test('manifest 默认值、许可证可选与空内容包拒绝', () => {
  const pack = buildContentPack({ characters: [CHARACTER] });
  assert.equal(pack.manifest.name, '林深');
  assert.equal(pack.manifest.version, '1.0.0');
  assert.equal(pack.manifest.author, '未知作者');
  assert.equal('license' in pack.manifest, false);
  assert.equal('createdAt' in pack.manifest, false);
  const res = parseContentPack(serializeContentPack(pack));
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.preview.characters.length, 1);
  assert.equal(res.preview.counts.assets, 4);
  assert.equal(res.preview.counts.files, 5);

  const empty = buildContentPack({ assets: [{ path: 'assets/cover.png', data: PNG_BYTES }] });
  assert.equal(empty.manifest.name, '未命名内容包');
  assert.equal(parseContentPack(serializeContentPack(empty)).ok, true);

  assert.throws(
    () => buildContentPack({}),
    (error) => error instanceof ContentPackError && error.code === 'CONTENTS_EMPTY',
  );
});

test('世界书裸条目数组、未知角色名与未知资源扩展名', () => {
  const pack = buildContentPack({
    manifest: { name: '世界书条目数组', version: '1.0.0', author: '测试作者' },
    worldbook: [
      { key: ['港口'], comment: '港口', content: '港口设定' },
      { key: ['学院'], comment: '学院', content: '学院设定', disable: true },
    ],
  });
  const res = parseContentPack(serializeContentPack(pack));
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.preview.worldbooks.length, 1);
  assert.equal(res.preview.worldbooks[0].entries.length, 2);
  assert.equal(res.preview.worldbooks[0].entries[1].enabled, false);

  const badRole = clone(makePack());
  contentEntry(badRole, 'character/1-character.json').role = 'constructor';
  assertError(parseContentPack(JSON.stringify(badRole)), 'CONTENTS_INVALID');

  const badExt = clone(makePack());
  renamePath(badExt, (item) => item.path === 'assets/cover.png', 'assets/cover.constructor', 'image/png');
  assertError(parseContentPack(JSON.stringify(badExt)), 'ASSET_TYPE');
});

test('正则无效与内容数量上限', () => {
  assert.throws(
    () => buildContentPack({
      manifest: { name: '无效正则', version: '1.0.0', author: '测试作者' },
      regex: [{ pattern: '[', replacement: '', flags: 'g' }],
    }),
    (error) => error instanceof ContentPackError && error.code === 'REGEX_INVALID',
  );

  const badRegex = clone(makePack());
  updateJsonFile(badRegex, (item) => item.path.startsWith('regex/'), (data) => { data[0].pattern = '['; });
  assertError(parseContentPack(JSON.stringify(badRegex)), 'REGEX_INVALID');

  assert.throws(
    () => buildContentPack(
      { manifest: { name: '数量超限', version: '1.0.0', author: '测试作者' }, characters: [CHARACTER, CHARACTER, CHARACTER] },
      { limits: { maxCharacters: 2 } },
    ),
    (error) => error instanceof ContentPackError && error.code === 'CONTENT_COUNT_LIMIT',
  );
});

let passed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
}
console.log(`\n${passed} tests passed.`);
