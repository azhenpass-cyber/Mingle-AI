import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseVariableLiteral,
  extractVariableCalls,
  applyVariableCall,
  applyUpdateVariableText,
  parseInitVarContent,
  collectInitialStatData,
  buildStatusVariables,
  usesStatusPlaceholder,
  stripVariableDataTags,
} from '../src/statusVariables.js';
import { toSimplifiedChinese, simplifyDeep, simplifyPersona, simplifyWorldBook, simplifyRegexRule, simplifyRegexRules } from '../src/chineseConvert.js';
import { migrateCardScopes, regexRulesForPersona, scopedWorldBooksForPersona, inferWorldBookOwnerId, activeWorldBooksForPersona } from '../src/cardScope.js';
import { applyRegexRules } from '../src/texttools.js';
import { replaceExternalLibsOffline, needsOfflineLibReplace } from '../src/offlineAssets.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('parseVariableLiteral：字符串/数字/布尔/数组/对象安全解析，不执行 JS', () => {
  assert.equal(parseVariableLiteral("'你好\n世界'"), '你好\n世界');
  assert.equal(parseVariableLiteral('"a\\"b"'), 'a"b');
  assert.equal(parseVariableLiteral('42'), 42);
  assert.equal(parseVariableLiteral('-3.5'), -3.5);
  assert.equal(parseVariableLiteral('true'), true);
  assert.equal(parseVariableLiteral('null'), null);
  assert.deepEqual(parseVariableLiteral("['a', 2, true]"), ['a', 2, true]);
  assert.deepEqual(parseVariableLiteral("{name: '阿振', level: 2}"), { name: '阿振', level: 2 });
});

test('extractVariableCalls：引号内括号与 // 注释不干扰', () => {
  const calls = extractVariableCalls(`
    _.set('世界.時間', '09:15', '09:20'); // 注释 _.add('x', 99)
    _.add('心之所向.好感度', 5);
    _.set('狐咲.心聲', 'a(b)c', '新(值)'); // 带括号
  `);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].name, 'set');
  assert.deepEqual(calls[0].args, ['世界.時間', '09:15', '09:20']);
  assert.deepEqual(calls[1].args, ['心之所向.好感度', 5]);
  assert.deepEqual(calls[2].args, ['狐咲.心聲', 'a(b)c', '新(值)']);
});

test('applyVariableCall：set 取第三参数为最新值，支持 add/insert/remove', () => {
  const state = { 世界: { 时间: '09:15' }, 心之所向: { 好感度: 200 }, 列表: ['a'], 物品: {} };
  applyVariableCall(state, { name: 'set', args: ['世界.時間', '09:15', '09:35'] });
  applyVariableCall(state, { name: 'add', args: ['心之所向.好感度', 5] });
  applyVariableCall(state, { name: 'insert', args: ['列表', 'b'] });
  applyVariableCall(state, { name: 'insert', args: ['物品', '鑰匙', 'x'] });
  applyVariableCall(state, { name: 'remove', args: ['列表', 'a'] });
  assert.equal(state.世界.时间, '09:35');
  assert.equal(state.心之所向.好感度, 205);
  assert.deepEqual(state.列表, ['b']);
  assert.equal(state.物品.钥匙, 'x');
  assert.equal(applyVariableCall(state, { name: 'set', args: ['简单', 'v'] }).简单, 'v');
});

test('applyUpdateVariableText：兼容直接 set(path,value) 与 stat_data. 前缀', () => {
  const state = {};
  applyUpdateVariableText(state, `<UpdateVariable>
    <Analysis>世界.時間: Yes</Analysis>
    _.set('stat_data.世界.時間', '09:15', '09:25');
    _.add('心之所向.好感度', 3);
  </UpdateVariable>`);
  assert.equal(state.世界.时间, '09:25');
  assert.equal(state.心之所向.好感度, 3);
});

test('collectInitialStatData：读取启用世界书的 [InitVar] 停用条目，忽略停用世界书', () => {
  const book = {
    enabled: true,
    entries: [
      { name: '[InitVar]', enabled: false, content: JSON.stringify({ 世界: { 時間: '09:15' }, 心之所向: { 好感度: 200 } }) },
      { name: '[InitVar]', enabled: true, content: JSON.stringify({ 狐咲: { 心聲: '初始' } }) },
    ],
  };
  const disabledBook = { enabled: false, entries: [{ name: '[InitVar]', enabled: true, content: '{"bad":1}' }] };
  const init = collectInitialStatData([disabledBook, book]);
  assert.equal(init.世界.时间, '09:15');
  assert.equal(init.狐咲.心声, '初始');
  assert.equal(init.bad, undefined);
  assert.equal(parseInitVarContent('```json\n{"a":1}\n```').a, 1);
});

test('buildStatusVariables：合并 InitVar 与多轮 UpdateVariable，得到当前 stat_data', () => {
  const worldBooks = [{ enabled: true, entries: [{ name: '[InitVar]', enabled: false, content: '{"世界":{"時間":"09:15"},"狐咲":{"當前打扮":"睡衣"},"心之所向":{"好感度":200}}' }] }];
  const messages = [
    { role: 'assistant', content: '开场 <StatusPlaceHolderImpl/>' },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: `<UpdateVariable>_.set('世界.時間','09:15','09:35'); _.add('心之所向.好感度',5);</UpdateVariable>` },
  ];
  const data = buildStatusVariables({ messages, worldBooks, messageId: 'm3' });
  assert.equal(data.messageId, 'm3');
  assert.equal(data.stat_data.世界.时间, '09:35');
  assert.equal(data.stat_data.狐咲.当前打扮, '睡衣');
  assert.equal(data.stat_data.心之所向.好感度, 205);
  assert.equal(buildStatusVariables({ messages: [{ role: 'assistant', content: '普通文本' }], worldBooks: [] }), null);
});

test('卡格式隔离：只有带 <StatusPlaceHolderImpl/> 的卡才识别为变量状态栏卡', () => {
  assert.equal(usesStatusPlaceholder([{ content: '开场\n<StatusPlaceHolderImpl/>' }]), true);
  assert.equal(usesStatusPlaceholder([{ content: '▼ NPC状态栏\n```code\n【田中狐咲】\n- 好感A: 52/100\n```' }]), false);
  assert.equal(usesStatusPlaceholder([{ content: '普通角色卡回复' }]), false);
});

test('预览清理：去掉 Slate/UpdateVariable/RoundSummary/占位符等元数据标签', () => {
  const raw = '<Slate>Scene 009</Slate>正文本段<RoundSummary>摘要</RoundSummary><UpdateVariable>_.add("x",1)</UpdateVariable><arpg>选项</arpg><StatusPlaceHolderImpl/>';
  assert.equal(stripVariableDataTags(raw).replace(/\s+/g, ' ').trim(), '正文本段');
});

test('源码检查：Markdown 注入 getChatMessages/getCurrentMessageId 与 stat_data，并隐藏 iframe 滚动条', () => {
  const md = read('src/markdown.jsx');
  assert.match(md, /window\.getCurrentMessageId/);
  assert.match(md, /window\.getChatMessages/);
  assert.match(md, /data:\{stat_data:c\.stat_data/);
  assert.match(md, /overflow:hidden!important/);
  assert.match(md, /box-sizing:border-box!important/);
  assert.match(md, /htmlContextKey/);
  assert.match(md, /sandbox', 'allow-scripts'/);
});

test('源码检查：仅在变量卡会话给最新 AI 回复补占位符，不套用到其它角色卡', () => {
  const app = read('src/App.jsx');
  assert.match(app, /usesStatusPlaceholder\(current\.messages \|\| \[\]\)/);
  assert.match(app, /message\.id === latestAssistantId/);
  assert.match(app, /StatusPlaceHolderImpl/);
  assert.match(app, /htmlContext=\{\{ messageId: message\.id, message: rawContent, stat_data: statusVars\?\.stat_data \|\| null/);
  const sessionModel = read('src/sessionModel.js');
  assert.match(sessionModel, /stripVariableDataTags/);
});

test('源码检查：角色扮演正文美化（【标签】/“台词”/（动作）与助手背景板）', () => {
  const md = read('src/markdown.jsx');
  const css = read('src/chat.css');
  const paper = read('src/paper.css');
  assert.match(md, /enhanceRoleplayText\(root\)/);
  assert.match(md, /md-rp-tag/);
  assert.match(md, /md-rp-quote/);
  assert.match(md, /md-rp-action/);
  assert.match(css, /\.md-rp-tag\{/);
  assert.match(css, /\.md-rp-quote\{/);
  assert.match(css, /\.message:not\(\.user\) \.message-content\{/);
  assert.match(paper, /html\[data-theme\] \.message:not\(\.user\) \.message-content/);
});

test('角色卡繁转简：转换卡文本/世界书/正则，保留 id/时间戳/dataURL，状态变量旧繁体路径兼容', () => {
  assert.equal(toSimplifiedChinese('狀態: 發情中 約三個月後 無 濃烈甜膩'), '状态: 发情中 约三个月后 无 浓烈甜腻');
  assert.equal(toSimplifiedChinese('狐咲 English 123'), '狐咲 English 123');
  assert.deepEqual(simplifyDeep({ id: 'id-狀態', createdAt: '狀態', name: '發情期', nested: ['狀態'], avatar: 'data:狀態' }), { id: 'id-狀態', createdAt: '狀態', name: '发情期', nested: ['状态'], avatar: 'data:狀態' });
  assert.equal(simplifyPersona({ name: '狐咲', systemPrompt: '狀態', id: 'x' }).systemPrompt, '状态');
  assert.equal(simplifyWorldBook({ entries: [{ content: '{"世界":{"時間":"09:15"}}' }] }).entries[0].content, '{"世界":{"时间":"09:15"}}');
  assert.equal(simplifyRegexRule({ pattern: '<StatusPlaceHolderImpl/>', replacement: "狀態: '發情中'" }).replacement, "状态: '发情中'");
  // 旧世界书 [InitVar] 仍是繁体 + 旧消息里的繁体路径/值，也应解析成简体并保持同一套 key
  const data = buildStatusVariables({
    worldBooks: [{ enabled: true, entries: [{ name: '[InitVar]', enabled: false, content: '{"世界":{"時間":"09:15"},"狐咲":{"當前打扮":"睡衣"},"心之所向":{"好感度":200}}' }] }],
    messages: [{ role: 'assistant', content: "<UpdateVariable>_.set('世界.時間','09:15','09:35'); _.add('心之所向.好感度',5);</UpdateVariable>" }],
  });
  assert.equal(data.stat_data.世界.时间, '09:35');
  assert.equal(data.stat_data.狐咲.当前打扮, '睡衣');
  assert.equal(data.stat_data.心之所向.好感度, 205);
  assert.equal(data.stat_data.世界.時間, undefined);
});

test('源码检查：导入/加载时对角色卡/世界书/正则做简体转换（而非仅状态栏渲染时转换）', () => {
  const app = read('src/App.jsx');
  const cardimport = read('src/cardimport.js');
  const status = read('src/statusVariables.js');
  const paper = read('src/paper.css');
  const themes = read('src/themes.css');
  assert.match(cardimport, /simplifyPersona\(rawPersona\)/);
  assert.match(cardimport, /simplifyWorldBook\(rawWorldBook\)/);
  assert.match(app, /mergePersonas\(saved\.personas\)\.map\(simplifyPersona\)/);
  assert.match(app, /normalizeWorldBook\)\.map\(simplifyWorldBook\)/);
  assert.match(app, /simplifyRegexRules\(saved\.regexRules/);
  assert.match(app, /simplifyRegexRules\(normalizeRegexImport\(rawCard\)\)/);
  assert.match(status, /toSimplifiedChinese\(args\[0\]\)/);
  assert.match(paper, /::selection \{ background: var\(--p-seal\); color: var\(--p-seal-ink\); \}/);
  assert.ok(!themes.includes('::selection{background:var(--t-accent-soft)'), '选中背景不能继续用 accent-soft');
});

test('角色卡隔离：世界书/正则按卡归属，其它卡的模板与 InitVar 不串入当前会话', () => {
  const personas = [
    { id: 'p-hu', name: '我的狐狸美母' },
    { id: 'p-sis', name: '姊姊与她的女儿' },
    { id: 'p-star', name: '星澄学园' },
  ];
  const worldBooks = [
    { id: 'w-hu', name: '-狐狸美母2', enabled: true, entries: [{ name: '[InitVar]', enabled: false, content: JSON.stringify({ 世界: { 时间: '09:15' }, 狐咲: { 心声: '狐' } }) }] },
    { id: 'w-sis', name: '-姊姊与她的女儿', enabled: true, entries: [{ name: '[InitVar]', enabled: false, content: JSON.stringify({ 世界: { 时间: '09:00' }, 彩音: { 心声: '姊' } }) }] },
    { id: 'w-star', name: '星澄学园_世界书_核心卡合并优化版', enabled: true, entries: [] },
    { id: 'w-shared', name: '生图词库', enabled: true, entries: [] },
  ];
  assert.equal(inferWorldBookOwnerId(worldBooks[0], personas), 'p-hu');
  assert.equal(inferWorldBookOwnerId(worldBooks[1], personas), 'p-sis');
  assert.equal(inferWorldBookOwnerId(worldBooks[3], personas), '');
  const sisBooks = scopedWorldBooksForPersona(worldBooks, personas[1], personas);
  assert.ok(sisBooks.some((b) => b.id === 'w-sis'));
  assert.ok(sisBooks.some((b) => b.id === 'w-shared'));
  assert.ok(!sisBooks.some((b) => b.id === 'w-hu'));
  assert.ok(!sisBooks.some((b) => b.id === 'w-star'));

  const rules = simplifyRegexRules([
    { id: 'r1', name: '状态栏', pattern: '<StatusPlaceHolderImpl/>', replacement: '<div>狐咲状态</div>', flags: 'g', enabled: true },
    { id: 'r2', name: '对 AI 隐藏状态栏', pattern: '<StatusPlaceHolderImpl/>', replacement: '', flags: 'g', enabled: true },
    { id: 'r3', name: '去除变量更新', pattern: '<UpdateVariable>[\s\S]*?</UpdateVariable>', replacement: '', flags: 'gm', enabled: true },
    { id: 'r4', name: '状态栏', pattern: '<StatusPlaceHolderImpl/>', replacement: '<div>彩音状态</div>', flags: 'g', enabled: true },
  ]);
  const migrated = migrateCardScopes({ personas, worldBooks, regexRules: rules });
  const huRule = migrated.regexRules.find((r) => r.id === 'r1');
  const sisRule = migrated.regexRules.find((r) => r.id === 'r4');
  const hideRule = migrated.regexRules.find((r) => r.id === 'r2');
  assert.equal(huRule.personaId, 'p-hu');
  assert.equal(sisRule.personaId, 'p-sis');
  assert.equal(hideRule.promptOnly, true);
  const sisActive = regexRulesForPersona(migrated.regexRules, 'p-sis');
  assert.ok(!sisActive.some((r) => r.id === 'r1'));
  assert.ok(sisActive.some((r) => r.id === 'r4'));
  assert.equal(applyRegexRules('正文<StatusPlaceHolderImpl/>', sisActive).includes('彩音'), true);
  assert.equal(applyRegexRules('正文<StatusPlaceHolderImpl/>', sisActive).includes('狐咲'), false);
  assert.equal(applyRegexRules('<StatusPlaceHolderImpl/>', sisActive).includes('<div>彩音状态</div>'), true);
  const sisStatus = buildStatusVariables({ messages: [{ role: 'assistant', content: '开场<StatusPlaceHolderImpl/>' }], worldBooks: sisBooks });
  assert.equal(sisStatus.stat_data.彩音.心声, '姊');
  assert.equal(sisStatus.stat_data.狐咲, undefined);
});

test('源码检查：按角色卡隔离正则/世界书/状态变量（不串卡）', () => {
  const app = read('src/App.jsx');
  const characters = read('src/characters.jsx');
  const cardImport = read('src/cardimport.js');
  const scope = read('src/cardScope.js');
  assert.match(app, /migrateCardScopes\(\{ personas: next\.personas/);
  assert.match(app, /cardWorldbookScopeMigrated/);
  assert.match(app, /enableBoundWorldBooks\(old\.worldBooks, target\.id\)/);
  assert.match(app, /if \(personaId\) imported\.enabled = true/);
  assert.match(app, /scopedWorldBooksForPersona\(st\.worldBooks, persona, st\.personas\)/);
  assert.match(app, /scopedWorldBooksForPersona\(stNow\.worldBooks/);
  assert.match(app, /scopedWorldBooksForPersona\(state\.worldBooks \|\| \[\], persona/);
  assert.match(app, /applyRegexRules\(segment\.text, personaRegexRules\)/);
  assert.match(app, /function importRegexRulesFromCard\(rawCard, personaId = ''\)/);
  assert.match(app, /function importWorldBook\(raw, filename = '', personaId = ''\)/);
  assert.match(characters, /onImportWorldBook\(worldBook, '', imported\?\.id\)/);
  assert.match(characters, /onImportRegex\?\.\(card, imported\?\.id\)/);
  assert.match(cardImport, /simplifyPersona/);
  assert.ok(scope.includes('promptOnly: true'));
});

test('切换聊天自动切换世界书：当前卡绑定书启用、其它卡绑定书停用、共享书保持原状态', () => {
  const books = [
    { id: 'hu', personaId: 'p-hu', enabled: false },
    { id: 'sis', personaId: 'p-sis', enabled: true },
    { id: 'shared-on', personaId: '', enabled: true },
    { id: 'shared-off', personaId: '', enabled: false },
  ];
  const forHu = activeWorldBooksForPersona(books, 'p-hu');
  assert.equal(forHu.find((b) => b.id === 'hu').enabled, true);
  assert.equal(forHu.find((b) => b.id === 'sis').enabled, false);
  assert.equal(forHu.find((b) => b.id === 'shared-on').enabled, true);
  assert.equal(forHu.find((b) => b.id === 'shared-off').enabled, false);
  const forSis = activeWorldBooksForPersona(forHu, 'p-sis');
  assert.equal(forSis.find((b) => b.id === 'hu').enabled, false);
  assert.equal(forSis.find((b) => b.id === 'sis').enabled, true);
  assert.equal(forSis.find((b) => b.id === 'shared-on').enabled, true);
  const backHu = activeWorldBooksForPersona(forSis, 'p-hu');
  assert.equal(backHu.find((b) => b.id === 'hu').enabled, true);
  assert.equal(backHu.find((b) => b.id === 'sis').enabled, false);
  const app = read('src/App.jsx');
  assert.match(app, /activeWorldBooksForPersona\(worldBooks, activePersonaId\)/);
  assert.match(app, /current\?\.personaId \|\| persona\?\.id/);
});

test('回归检查：外观/世界书面板/新导入提示词规则/手动勾选不串', () => {
  const app = read('src/App.jsx');
  const scope = read('src/cardScope.js');
  assert.match(app, /按角色卡自动切换/);
  assert.match(app, /conversationWorldBooks\.map\(/);
  assert.match(app, /collectCharacterAppearances\(projectionWorldBooks, st\.settings\)/);
  assert.match(app, /collectCharacterAppearances\(scopedWorldBooksForPersona\(stNow\.worldBooks, personaForArchive/);
  assert.match(app, /collectCharacterAppearances\(scopedWorldBooksForPersona\(stNow\.worldBooks, streamingPersona/);
  assert.match(app, /seedAppearanceArchive\(\{ worldBooks: scopedWorldBooksForPersona\(st\.worldBooks, persona/);
  assert.match(app, /inferPromptOnlyRule\(rule\)/);
  assert.ok(app.includes("}, [ready, current?.id, current?.personaId, persona?.id]);"), '切换世界书 effect 不应依赖 worldBooks，避免打断用户手动勾选/反复重渲染');
  assert.match(scope, /export function inferPromptOnlyRule/);
});

test('回归检查：```text 包裹的完整 HTML 文档也能渲染，并注入原文消息与世界书接口', () => {
  const md = read('src/markdown.jsx');
  const app = read('src/App.jsx');
  assert.match(md, /function looksLikeHtmlDocument/);
  assert.match(md, /looksLikeHtmlDocument\(source\)/);
  assert.match(md, /message:c\.message\|\|''/);
  assert.match(md, /window\.getWorldbook=function/);
  assert.match(md, /window\.getCharWorldbookNames=function/);
  assert.match(md, /return \[msg\];/, 'getChatMessages 需同步返回数组：兼容同步读取和 await 两种写法');
  assert.match(app, /htmlNeedsWorldbooks/);
  assert.match(app, /htmlContext=\{\{ messageId: message\.id, message: rawContent, stat_data/);
  assert.match(app, /Number\(Boolean\(b\.personaId\)\) - Number\(Boolean\(a\.personaId\)\)/, '世界书桥接应把本卡绑定书排在共享书前面作为主世界书');
  // 预览清理 maintext / Status_block
  assert.equal(stripVariableDataTags('<maintext>正文<Status_block>YAML</Status_block></maintext>尾').replace(/\s+/g, ' ').trim(), '正文 尾');
});

test('离线库替换：卡片 HTML 的 Tailwind/js-yaml/jQuery/FontAwesome CDN 全部替换为本地内联', () => {
  const html = `<html><head>
    <script src="https://cdn.tailwindcss.com"></script>
    <link href="https://cdn.jsdelivr.net/npm/font-awesome@4.7.0/css/font-awesome.min.css" rel="stylesheet" />
    <script src="https://cdn.jsdelivr.net/npm/js-yaml@4.1.0/dist/js-yaml.min.js"></script>
    <script src="https://code.jquery.com/jquery-3.6.0.min.js"></script>
  </head><body></body></html>`;
  assert.equal(needsOfflineLibReplace(html), true);
  const libs = { tailwind: '/*TW*/', yaml: '/*YAML*/', jquery: '/*JQ*/', fontawesome: '/*FA*/' };
  const out = replaceExternalLibsOffline(html, libs);
  assert.equal(/cdn\.tailwindcss\.com|jsdelivr\.net|code\.jquery\.com/i.test(out), false);
  assert.ok(out.includes('<script>/*TW*/</script>'));
  assert.ok(out.includes('<script>/*YAML*/</script>'));
  assert.ok(out.includes('<script>/*JQ*/</script>'));
  assert.ok(out.includes('<style>/*FA*/</style>'));
  const faCss = read('src/vendor/font-awesome.offline.css.txt');
  assert.equal(/url\((?!"?data:)/i.test(faCss), false, 'FontAwesome CSS 不应再引用外部字体 URL');
  assert.ok(faCss.includes('data:font/woff2;base64,'));
  const md = read('src/markdown.jsx');
  assert.match(md, /needsOfflineLibReplace\(source\)/);
  assert.match(md, /replaceExternalLibsOffline\(source, libs\)/);
});

test('沙箱 Storage 兼容：iframe 无 allow-same-origin 时注入内存 localStorage/sessionStorage', () => {
  const md = read('src/markdown.jsx');
  assert.match(md, /function buildSandboxStorageShim/);
  assert.match(md, /Object\.defineProperty\(window,name,\{configurable:true,get:function\(\)\{return s;\}\}\)/);
  assert.match(md, /install\('localStorage'\);install\('sessionStorage'\)/);
  assert.match(md, /\$\{buildSandboxStorageShim\(\)\}\$\{buildHtmlContextBridge\(context\)\}/);
  assert.ok(md.includes("iframe.setAttribute('sandbox', 'allow-scripts')"), '仍只授予 allow-scripts');
});

test('回归检查：取消自动补图（仅手动按钮触发），截断/停止消息始终显示续写', () => {
  const app = read('src/App.jsx');
  assert.equal(/if \(!msgLatest\?\.imageShortfall\) return;[\s\S]{0,120}fillMissingImages\(msgLatest\)/.test(app), false, '不应再自动调用 fillMissingImages');
  assert.equal(app.includes('数量不足自动补图'), false);
  assert.match(app, /onClick=\{\(\) => fillMissingImages\(message\)\}/);
  // 续写入口不依赖 regenerableId（最后一条消息）限制
  assert.match(app, /const showInlineContinue = message\.role === 'assistant' && !message\.streaming && \(message\.stopped \|\| message\.truncated\);/);
  assert.match(app, /message\.role === 'assistant' && !message\.greeting && \(message\.stopped \|\| message\.truncated\) && <button title="继续生成"/);
});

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
console.log(`\n${passed} status variable tests passed.`);
