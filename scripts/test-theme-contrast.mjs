import assert from 'node:assert/strict';
import fs from 'node:fs';

/**
 * T43 主题可读性 / 字号基线 / 免责声明选择器静态检查（无 Electron、无网络）。
 * - 解析 src/paper.css 中五套主题变量，按 WCAG 相对亮度计算关键前景/背景对比度；
 * - 检查 ink 夜墨浅色硬编码清理、停止按钮/Toast 按钮、免责声明选择器与字号基线；
 * - 覆盖 src/groupChat.css 与 src/firstRun.css 的字号/对比度/纸本圆角与层级（第二批）。
 */

const read = (relativePath) => fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
const paperCss = read('src/paper.css');
const themesCss = read('src/themes.css');
const chatCss = read('src/chat.css');
const dialogsCss = read('src/dialogs.css');
const disclaimerCss = read('src/disclaimer.css');
const drawerCss = read('src/groupMemberDrawer.css');
const groupChatCss = read('src/groupChat.css');
const firstRunCss = read('src/firstRun.css');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}`);
    throw error;
  }
}

function parseThemeVars(name) {
  const block = paperCss.match(new RegExp(`html\\[data-theme="${name}"\\]\\s*\\{([\\s\\S]*?)\\}`));
  assert.ok(block, `paper.css 缺少主题变量块：${name}`);
  const vars = {};
  for (const raw of block[1].split(';')) {
    const match = raw.match(/--([\w-]+)\s*:\s*(.+)$/);
    if (match) vars[match[1]] = match[2].trim();
  }
  return vars;
}

const themeNames = ['paper', 'mist', 'sand', 'ink', 'classic'];
const themeVars = Object.fromEntries(themeNames.map((name) => [name, parseThemeVars(name)]));

function parseColor(value) {
  const text = String(value || '').trim();
  const hex = text.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (hex) {
    let body = hex[1];
    if (body.length === 3) body = body.split('').map((c) => c + c).join('');
    return { r: parseInt(body.slice(0, 2), 16), g: parseInt(body.slice(2, 4), 16), b: parseInt(body.slice(4, 6), 16), a: 1 };
  }
  const rgb = text.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (rgb) {
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: rgb[4] === undefined ? 1 : Number(rgb[4]) };
  }
  throw new Error(`无法解析颜色：${value}`);
}

function composite(fg, bg) {
  const f = typeof fg === 'string' ? parseColor(fg) : fg;
  const b = typeof bg === 'string' ? parseColor(bg) : bg;
  if (f.a >= 1) return f;
  return {
    r: f.r * f.a + b.r * (1 - f.a),
    g: f.g * f.a + b.g * (1 - f.a),
    b: f.b * f.a + b.b * (1 - f.a),
    a: 1,
  };
}

function luminance(color) {
  const c = typeof color === 'string' ? parseColor(color) : color;
  const channel = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

function contrastRatio(fgValue, bgValue) {
  const bg = typeof bgValue === 'string' ? parseColor(bgValue) : bgValue;
  const fg = composite(fgValue, bg);
  const l1 = Math.max(luminance(fg), luminance(bg));
  const l2 = Math.min(luminance(fg), luminance(bg));
  return (l1 + 0.05) / (l2 + 0.05);
}

/** 半透明 soft 背景先叠到底层背景上，再与前景计算。 */
function contrastOnSoft(fg, soft, base) {
  const baseColor = parseColor(base);
  const softColor = composite(soft, baseColor);
  return contrastRatio(fg, softColor);
}

function assertContrast(label, ratio, min = 4.5) {
  assert.ok(ratio >= min, `${label} 对比度 ${ratio.toFixed(2)}:1 < ${min}:1`);
}

function ruleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match ? match[1] : '';
}

test('paper.css 五套主题均定义 muted / muted-strong / success / danger / seal 变量', () => {
  for (const name of themeNames) {
    const vars = themeVars[name];
    for (const key of ['t-muted', 't-muted-strong', 't-danger', 't-danger-soft', 't-success', 't-success-soft', 'p-seal', 'p-seal-soft', 'p-seal-ink']) {
      assert.ok(vars[key], `${name} 缺少 --${key}`);
    }
  }
  // themes.css 仍保留基础变量，不被本次改动破坏
  assert.match(themesCss, /html\[data-theme="paper"\]/);
  assert.match(themesCss, /html\[data-theme="ink"\]/);
});

test('五套主题 --t-muted 在 bg/surface/surface-2/surface-3/sidebar 上 ≥ 4.5:1', () => {
  for (const name of themeNames) {
    const v = themeVars[name];
    for (const bgKey of ['t-bg', 't-surface', 't-surface-2', 't-surface-3', 'p-sidebar']) {
      const ratio = contrastRatio(v['t-muted'], v[bgKey]);
      assertContrast(`${name} muted on ${bgKey}`, ratio);
    }
  }
});

test('五套主题 --t-muted-strong 在 bg/sidebar/surface-3 上 ≥ 4.5:1', () => {
  for (const name of themeNames) {
    const v = themeVars[name];
    for (const bgKey of ['t-bg', 'p-sidebar', 't-surface-3']) {
      assertContrast(`${name} muted-strong on ${bgKey}`, contrastRatio(v['t-muted-strong'], v[bgKey]));
    }
  }
});

test('五套主题 --t-danger on --t-danger-soft（含 ink 半透明软底）≥ 4.5:1', () => {
  for (const name of themeNames) {
    const v = themeVars[name];
    const ratio = contrastOnSoft(v['t-danger'], v['t-danger-soft'], v['t-surface']);
    assertContrast(`${name} danger on danger-soft`, ratio);
  }
  // ink/危险色在 surface-2 / surface-3 上也要可用
  const ink = themeVars.ink;
  for (const bgKey of ['t-surface-2', 't-surface-3']) {
    assertContrast(`ink danger on danger-soft/${bgKey}`, contrastOnSoft(ink['t-danger'], ink['t-danger-soft'], ink[bgKey]));
  }
});

test('五套主题 --p-seal on --p-seal-soft（含 ink 半透明软底）≥ 4.5:1', () => {
  for (const name of themeNames) {
    const v = themeVars[name];
    const ratio = contrastOnSoft(v['p-seal'], v['p-seal-soft'], v['t-surface']);
    assertContrast(`${name} seal on seal-soft`, ratio);
  }
  const ink = themeVars.ink;
  for (const bgKey of ['t-surface-2', 't-surface-3']) {
    assertContrast(`ink seal on seal-soft/${bgKey}`, contrastOnSoft(ink['p-seal'], ink['p-seal-soft'], ink[bgKey]));
  }
});

test('五套主题 --t-success on --t-success-soft ≥ 4.5:1', () => {
  for (const name of themeNames) {
    const v = themeVars[name];
    const ratio = contrastOnSoft(v['t-success'], v['t-success-soft'], v['t-surface']);
    assertContrast(`${name} success on success-soft`, ratio);
  }
});

test('五套主题主色/反色与 accent-soft 组合 ≥ 4.5:1', () => {
  for (const name of themeNames) {
    const v = themeVars[name];
    assertContrast(`${name} accent-ink on accent`, contrastRatio(v['t-accent-ink'], v['t-accent']));
    assertContrast(`${name} seal-ink on seal`, contrastRatio(v['p-seal-ink'], v['p-seal']));
    assertContrast(`${name} accent on accent-soft`, contrastRatio(v['t-accent'], v['t-accent-soft']));
    assertContrast(`${name} seal on surface`, contrastRatio(v['p-seal'], v['t-surface']));
  }
});

test('ink 夜墨关键色：muted / danger / seal 在深色表面均 ≥ 4.5:1', () => {
  const ink = themeVars.ink;
  for (const key of ['t-muted', 't-muted-strong', 't-ink-2']) {
    for (const bgKey of ['t-bg', 't-surface', 't-surface-2', 't-surface-3', 'p-sidebar']) {
      assertContrast(`ink ${key} on ${bgKey}`, contrastRatio(ink[key], ink[bgKey]));
    }
  }
  assertContrast('ink p-seal on bg', contrastRatio(ink['p-seal'], ink['t-bg']));
  assertContrast('ink danger on surface', contrastRatio(ink['t-danger'], ink['t-surface']));
});

test('停止按钮：主题 danger 背景 + --t-surface 文字（白/深字自动达标记）', () => {
  assert.match(paperCss, /\.send-button\.stop[^{]*\{[^}]*background:\s*var\(--t-danger[^}]*color:\s*var\(--t-surface/);
  assert.match(chatCss, /\.send-button\.stop\{background:var\(--t-danger[^}]*color:var\(--t-surface/);
  for (const name of themeNames) {
    const v = themeVars[name];
    assertContrast(`${name} stop button`, contrastRatio(v['t-surface'], v['t-danger']));
  }
});

test('ink 硬编码清理：task-row/task-status/md th/md blockquote/msg-* 改用主题变量', () => {
  // chat.css 基础规则不再直接写死浅色
  assert.match(chatCss, /\.task-row\{[^}]*background:var\(--t-surface-2/);
  assert.match(chatCss, /\.task-status\{[^}]*background:var\(--t-surface-3/);
  assert.match(chatCss, /\.task-row\.done \.task-status\{[^}]*var\(--t-success-soft/);
  assert.match(chatCss, /\.md th\{[^}]*background:var\(--t-surface-3/);
  assert.match(chatCss, /\.md blockquote\{[^}]*background:var\(--t-surface-2/);
  assert.match(chatCss, /\.msg-model\{[^}]*background:var\(--t-surface-3/);
  assert.match(chatCss, /\.msg-streaming\{[^}]*color:var\(--p-seal/);
  assert.match(chatCss, /\.msg-error\{[^}]*background:var\(--t-danger-soft/);
  assert.match(chatCss, /\.msg-attachments span\{[^}]*background:var\(--t-surface-2[^}]*color:var\(--t-ink-2/);
  // paper.css 高优先级覆盖（所有主题，包括 ink/classic）
  for (const selector of ['task-row', 'task-status', 'md th', 'md blockquote', 'msg-model', 'msg-streaming', 'msg-error', 'msg-attachments span']) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`html\\[data-theme\\] body \\.app-frame \\.${escaped}[^{]*\\{[^}]*var\\(--`);
    assert.match(paperCss, re, `paper.css 缺少 ${selector} 的主题变量覆盖`);
  }
  // ink 模式下这些浅色不再作为唯一值（保留 fallback 可以，但不能再出现"硬编码 light 作为规则值"）
  for (const oldRule of [
    '.task-row{display:flex;align-items:center;gap:9px;padding:7px 9px;border-radius:7px;background:#f7f9f8}',
    '.task-status{flex:0 0 auto;padding:2px 7px;border-radius:9px;font-size:12px;font-weight:600;background:#e9efec;color:#56645e}',
    '.md th{background:#f3f6f4}',
    '.md blockquote{margin:0 0 9px;padding:6px 12px;border-left:3px solid #bcd6cd;background:#f4f8f6;color:#4b5c56;border-radius:0 6px 6px 0}',
    '.msg-model{font-style:normal;font-size:12px;padding:1px 6px;border-radius:8px;background:#eef3f1;color:#5f716b}',
    '.msg-attachments span{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:10px;background:#eef3f1;color:#4f625c;font-size:12px}',
  ]) {
    assert.ok(!chatCss.includes(oldRule), `chat.css 仍残留旧硬编码规则：${oldRule.slice(0, 40)}...`);
  }
});

test('Toast 按钮与图标继承主题前景色，不再使用固定灰绿', () => {
  assert.match(dialogsCss, /\.toast button\{[^}]*color:inherit/);
  assert.match(dialogsCss, /\.toast>svg\{[^}]*color:inherit/);
  assert.match(paperCss, /\.app-frame \.toast button \{ color: inherit; opacity: \.72; \}/);
  assert.match(paperCss, /\.app-frame \.toast > svg \{ color: inherit; \}/);
});

test('模型触发器在 ink 下有主题背景/文字（不再白底 + muted 字）', () => {
  assert.match(paperCss, /html\[data-theme\] \.model-hint\.model-picker-trigger \{[^}]*background:\s*var\(--t-surface-2\)[^}]*color:\s*var\(--t-ink-2\)/);
  assert.match(chatCss, /\.model-picker-trigger\{[^}]*background:var\(--t-surface/);
});

test('免责声明：paper.css 修正 .disclaimer-dialog 并保留 .disclaimer-card 兼容', () => {
  assert.match(paperCss, /html\[data-theme\] body \.app-frame \.disclaimer-dialog/);
  assert.match(paperCss, /html\[data-theme\] body \.app-frame \.disclaimer-card/);
  assert.match(paperCss, /\.disclaimer-dialog,\s*[\s\S]{0,120}\.disclaimer-card,\s*[\s\S]{0,120}\.first-run-card \{ border: 1px solid var\(--t-line-strong\); border-radius: 4px;/);
  assert.match(paperCss, /\.disclaimer-dialog h2,[\s\S]{0,160}font-family: var\(--p-serif\)/);
  assert.match(paperCss, /\.disclaimer-dialog \.disclaimer-check \{[^}]*border-radius: 4px/);
  // 按钮文字使用主题反色，ink 下不再是 #fff on light accent
  assert.match(disclaimerCss, /\.disclaimer-actions \.save-button \{[\s\S]*?color: var\(--t-accent-ink/);
  assert.match(disclaimerCss, /\.modal-backdrop\.disclaimer-backdrop \{\s*z-index: 240;/);
});

test('群聊正文选择器：paper.css 改为 .group-msg-bubble 且 14px 基线生效', () => {
  assert.match(paperCss, /html\[data-theme\] body \.app-frame \.group-msg-bubble \{ font-size: 14px; line-height: 1\.8; \}/);
  assert.ok(!paperCss.includes('group-msg-body'), 'paper.css 不应再保留不存在的 .group-msg-body');
  assert.ok(!paperCss.includes('group-msg-text'), 'paper.css 不应再保留不存在的 .group-msg-text');
  assert.match(chatCss, /\.md\{font-size:14px/);
});

test('字号基线：可点击控件 ≥12px，手机私聊/密语气泡 14px', () => {
  const bubble = ruleBody(drawerCss, '.gmd-msg-bubble');
  assert.match(bubble, /font-size:\s*14px/);
  const publish = ruleBody(drawerCss, '.gmd-publish-btn');
  assert.match(publish, /font-size:\s*12px/);
  assert.ok(!/font-size:\s*(1[01](\.\d+)?)px/.test(publish));
  assert.match(ruleBody(paperCss, 'html[data-theme] .tavo-list-title'), /font-size:\s*12px/);
  assert.match(paperCss, /html\[data-theme\] \.group-side-title \{[^}]*font-size: 12px/);
  // 群图重试/密语 chip 等位于 groupChat.css，已在第二批补充检查中覆盖
});

test('辅助/可选：纸本统一群聊模式/互动面板圆角与标题（不改 JS）', () => {
  assert.match(paperCss, /\.app-frame \.gcm-panel,\s*[\s\S]{0,160}\.app-frame \.gqi-panel \{ border: 1px solid var\(--t-line-strong\); border-radius: 4px;/);
  assert.match(paperCss, /\.app-frame \.gcm-title,\s*[\s\S]{0,120}\.app-frame \.gqi-panel-title \{ font-family: var\(--p-serif\); \}/);
});

test('侧栏弱文字改用 --t-muted-strong', () => {
  for (const snippet of [
    'html[data-theme] .tavo-search kbd { background: var(--t-surface-3); border-color: var(--t-line); color: var(--t-muted-strong);',
    'html[data-theme] .tavo-sidebar .session-row .session-copy small { font-size: 11px; color: var(--t-muted-strong); }',
    'html[data-theme] .tavo-sidebar .session-row .session-select time { font-family: var(--p-mono); font-size: 11px; color: var(--t-muted-strong); }',
    'html[data-theme] .group-side-preview { font-size: 11px; color: var(--t-muted-strong); }',
    'html[data-theme] .tavo-side-bottom .local-status { padding: 2px 2px; font-family: var(--p-mono); font-size: 11px; color: var(--t-muted-strong); }',
    'html[data-theme] .feedback-side-btn { display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 4px; border: 0; border-radius: 4px; background: transparent; color: var(--t-muted-strong);',
  ]) {
    assert.ok(paperCss.includes(snippet), `侧栏弱文字仍可能使用 --t-muted：${snippet.slice(0, 60)}...`);
  }
});

function rulesOf(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = re.exec(clean))) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    if (selector.startsWith('@')) continue;
    out.push({ selector, body: match[2] });
  }
  return out;
}

function selectorBody(css, selector) {
  const wanted = selector.replace(/\s+/g, ' ').trim();
  return rulesOf(css)
    .filter((rule) => rule.selector.split(',').map((part) => part.trim().replace(/\s+/g, ' ')).includes(wanted))
    .map((rule) => rule.body)
    .join(';');
}

function assertMinFontSize(label, body, min) {
  const sizes = [...body.matchAll(/font-size\s*:\s*([0-9.]+)px/g)].map((m) => Number(m[1]));
  assert.ok(sizes.length > 0, `${label} 缺少 font-size`);
  for (const size of sizes) assert.ok(size >= min, `${label} font-size ${size}px < ${min}px`);
  return sizes;
}

test('groupChat.css 字号：群图重试/密语 chip 12px，未读徽标与元信息 ≥11px', () => {
  assertMinFontSize('.group-msg-image-retry', selectorBody(groupChatCss, '.group-msg-image-retry'), 12);
  assertMinFontSize('.group-whisper-chip', selectorBody(groupChatCss, '.group-whisper-chip'), 12);
  assertMinFontSize('.group-avatar-unread', selectorBody(groupChatCss, '.group-avatar-unread'), 11);
  assertMinFontSize('.group-msg-image.is-error em', selectorBody(groupChatCss, '.group-msg-image.is-error em'), 11);
  assertMinFontSize('.group-msg-image.is-loading > span', selectorBody(groupChatCss, '.group-msg-image.is-loading > span'), 11);
  assertMinFontSize('.group-msg-image-cap', selectorBody(groupChatCss, '.group-msg-image-cap'), 11);
  assertMinFontSize('.group-msg-bubble', selectorBody(groupChatCss, '.group-msg-bubble'), 14);
  // 既有可点击控件保持 ≥12px
  for (const selector of ['.group-head-btn', '.group-msg-retry', '.group-send-btn', '.group-link-btn', '.group-primary-btn', '.group-secondary-btn', '.group-danger-btn', '.group-editor-tab', '.group-whisper-chip', '.group-msg-image-retry']) {
    assertMinFontSize(selector, selectorBody(groupChatCss, selector), 12);
  }
  // 全文件不存在 <11px 字号
  for (const rule of rulesOf(groupChatCss)) {
    for (const m of rule.body.matchAll(/font-size\s*:\s*([0-9.]+)px/g)) {
      assert.ok(Number(m[1]) >= 11, `groupChat.css ${rule.selector} 字号 ${m[1]}px < 11px`);
    }
  }
});

test('groupChat.css 对比度：头像/状态/图片失败提示改用主题变量', () => {
  const avatar = selectorBody(groupChatCss, '.group-avatar');
  assert.match(avatar, /color:var\(--t-accent/);
  assert.ok(!/color:#fff/.test(avatar), '.group-avatar 不应再使用固定白字');
  assert.match(selectorBody(groupChatCss, '.group-msg-image-retry'), /color:var\(--t-danger/);
  assert.match(selectorBody(groupChatCss, '.group-whisper-chip'), /color:var\(--t-muted-strong/);
  assert.match(selectorBody(groupChatCss, '.group-avatar-unread'), /background:var\(--p-seal[\s\S]*?color:var\(--p-seal-ink/);
  assert.match(selectorBody(groupChatCss, '.group-msg-image.is-error'), /background:var\(--t-danger-soft[\s\S]*?color:var\(--t-danger/);
  for (const name of themeNames) {
    const v = themeVars[name];
    assertContrast(`${name} group avatar accent/accent-soft`, contrastRatio(v['t-accent'], v['t-accent-soft']));
    assertContrast(`${name} muted-strong/danger-soft`, contrastOnSoft(v['t-muted-strong'], v['t-danger-soft'], v['t-surface']));
    assertContrast(`${name} muted/danger-soft`, contrastOnSoft(v['t-muted'], v['t-danger-soft'], v['t-surface']));
    assertContrast(`${name} danger/accent-soft`, contrastOnSoft(v['t-danger'], v['t-accent-soft'], v['t-surface']));
    assertContrast(`${name} ink-2/accent-soft`, contrastOnSoft(v['t-ink-2'], v['t-accent-soft'], v['t-surface']));
    assertContrast(`${name} muted-strong/accent-soft`, contrastOnSoft(v['t-muted-strong'], v['t-accent-soft'], v['t-surface']));
    assertContrast(`${name} p-seal-ink/seal`, contrastRatio(v['p-seal-ink'], v['p-seal']));
  }
  // 可选纸本统一：群编辑弹窗圆角/阴影/宋体标题
  const editor = selectorBody(groupChatCss, '.group-editor-dialog');
  assert.match(editor, /border:1px solid var\(--t-line-strong/);
  assert.match(editor, /border-radius:4px/);
  assert.match(editor, /box-shadow:8px 8px 0 var\(--p-hard/);
  assert.match(selectorBody(groupChatCss, '.group-editor-head h2'), /font-family:var\(--p-serif/);
});

test('firstRun.css 字号：可点击控件/标签 ≥12px，元信息 ≥11px', () => {
  for (const selector of ['.first-run-skip', '.first-run-link', '.first-run-path-tabs button', '.first-run-advanced-toggle', '.first-run-wizard .test-button', '.first-run-wizard .save-button', '.first-run-coach .test-button', '.first-run-success-actions button']) {
    assertMinFontSize(selector, selectorBody(firstRunCss, selector), 12);
  }
  for (const selector of ['.first-run-eyebrow', '.first-run-provider-top em', '.first-run-provider-check', '.first-run-character-tags em', '.first-run-coach-step', '.first-run-help-row', '.first-run-help-row b']) {
    assertMinFontSize(selector, selectorBody(firstRunCss, selector), 12);
  }
  for (const rule of rulesOf(firstRunCss)) {
    for (const m of rule.body.matchAll(/font-size\s*:\s*([0-9.]+)px/g)) {
      assert.ok(Number(m[1]) >= 11, `firstRun.css ${rule.selector} 字号 ${m[1]}px < 11px`);
    }
  }
});

test('firstRun.css 纸本/圆角/层级与免责声明一致', () => {
  const wizard = selectorBody(firstRunCss, '.first-run-wizard');
  assert.match(wizard, /border:1px solid var\(--t-line-strong/);
  assert.match(wizard, /border-radius:4px/);
  assert.match(wizard, /background:var\(--t-surface/);
  assert.match(wizard, /box-shadow:8px 8px 0 var\(--p-hard/);
  assert.match(wizard, /var\(--t-shadow/);
  const backdrop = selectorBody(firstRunCss, '.first-run-backdrop');
  assert.match(backdrop, /background:rgba\(20,17,13,\.42\)/);
  assert.match(backdrop, /z-index:120/);
  // 免责声明层级更高（240），首启向导位于其下，不互相遮挡
  assert.match(disclaimerCss, /\.modal-backdrop\.disclaimer-backdrop\s*\{\s*z-index:\s*240;/);
  assert.ok(240 > 120);
  assert.match(selectorBody(firstRunCss, '.first-run-head h2'), /font-family:var\(--p-serif/);
  assert.match(selectorBody(firstRunCss, '.first-run-head h2'), /font-weight:700/);
  assert.match(selectorBody(firstRunCss, '.first-run-panel-head h3'), /font-family:var\(--p-serif/);
  // 纸本 4px 圆角卡片/面板
  for (const selector of ['.first-run-skip', '.first-run-panel', '.first-run-provider', '.first-run-character', '.first-run-import-card', '.first-run-success', '.character-start-sample']) {
    assert.match(selectorBody(firstRunCss, selector), /border-radius:4px/, `${selector} 未统一为纸本 4px 圆角`);
  }
});

test('firstRun.css 主题对比度（ink/mist/classic 及全部主题状态背景）', () => {
  for (const name of themeNames) {
    const v = themeVars[name];
    // 选中接口 / 通过状态 / 提示块 / 完成提示使用 accent-soft 背景
    assertContrast(`${name} accent/accent-soft`, contrastRatio(v['t-accent'], v['t-accent-soft']));
    assertContrast(`${name} accent-ink/accent`, contrastRatio(v['t-accent-ink'], v['t-accent']));
    assertContrast(`${name} ink-2/accent-soft`, contrastOnSoft(v['t-ink-2'], v['t-accent-soft'], v['t-surface']));
    assertContrast(`${name} muted-strong/accent-soft`, contrastOnSoft(v['t-muted-strong'], v['t-accent-soft'], v['t-surface']));
    assertContrast(`${name} danger/accent-soft`, contrastOnSoft(v['t-danger'], v['t-accent-soft'], v['t-surface']));
    assertContrast(`${name} danger/danger-soft`, contrastOnSoft(v['t-danger'], v['t-danger-soft'], v['t-surface']));
    assertContrast(`${name} muted-strong/surface-2`, contrastRatio(v['t-muted-strong'], v['t-surface-2']));
    assertContrast(`${name} muted/input`, contrastRatio(v['t-muted'], v['t-input']));
    assertContrast(`${name} muted-strong/surface-3`, contrastRatio(v['t-muted-strong'], v['t-surface-3']));
  }
});

console.log(`\n${passed} theme/contrast/font source checks passed.`);
console.log('对比度基线（修复后）:');
for (const name of themeNames) {
  const v = themeVars[name];
  const row = {
    'muted/sidebar': contrastRatio(v['t-muted'], v['p-sidebar']),
    'muted/surface3': contrastRatio(v['t-muted'], v['t-surface-3']),
    'danger/soft': contrastOnSoft(v['t-danger'], v['t-danger-soft'], v['t-surface']),
    'seal/soft': contrastOnSoft(v['p-seal'], v['p-seal-soft'], v['t-surface']),
    'success/soft': contrastOnSoft(v['t-success'], v['t-success-soft'], v['t-surface']),
  };
  console.log(`  ${name}: ${Object.entries(row).map(([k, r]) => `${k}=${r.toFixed(2)}`).join('  ')}`);
}
console.log('\n第二批已覆盖：src/groupChat.css、src/firstRun.css（字号/对比度/纸本圆角与层级）已纳入上方断言。');
console.log('仍未做/风险：first-run-avatar 的内联背景色由 JS 决定（CSS 仅加文字阴影），极端浅色头像仍建议后续抽样；图片详情窄屏裁切与群费用面板纸本统一另见改动记录。');
