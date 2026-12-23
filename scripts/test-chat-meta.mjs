import assert from 'node:assert/strict';
import {
  extractChapterInfo,
  hasCompleteZw,
  stripIncompleteAuxTail,
  stripOldPartialAfterLastZw,
  unclosedAuxTag,
} from '../src/chatMeta.js';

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

const EMPTY_INFO = { volume: '', chapter: '', scene: '', time: '', location: '', title: '', label: '' };

test('chatMeta: unclosedAuxTag 只报告尾部未闭合的辅助标签', () => {
  assert.equal(unclosedAuxTag(null), null);
  assert.equal(unclosedAuxTag(undefined), null);
  assert.equal(unclosedAuxTag(''), null);
  assert.equal(unclosedAuxTag('普通文本'), null);

  for (const tag of ['tuiyan', 'ztl', 'mph_actor_v1', 'options']) {
    assert.equal(unclosedAuxTag(`正文<${tag}>片段`), tag);
    assert.equal(unclosedAuxTag(`正文<${tag} attr="1">片段`), tag);
    assert.equal(unclosedAuxTag(`正文</${tag}>`), null);
    assert.equal(unclosedAuxTag(`正文<${tag}/>`), null);
    assert.equal(unclosedAuxTag(`正文<${tag}>a</${tag}>`), null);
    assert.equal(unclosedAuxTag(`正文<${tag} />`), null);
  }

  assert.equal(unclosedAuxTag('正文<TUIYAN>片段'), 'tuiyan');
  assert.equal(unclosedAuxTag('<tuiyan>a</tuiyan><options>x'), 'options');
  assert.equal(unclosedAuxTag('<tuiyan>a</tuiyan><ztl>x'), 'ztl');
  assert.equal(unclosedAuxTag('<tuiyan>a<options>b'), 'options');
  assert.equal(unclosedAuxTag('<tuiyan>a</tuiyan>'), null);

  // <zw> 是正文标签，不算辅助标签，但会作为边界参与“最近标签”判断。
  assert.equal(unclosedAuxTag('<zw>正文'), null);
  assert.equal(unclosedAuxTag('<zw>正文</zw>'), null);
  assert.equal(unclosedAuxTag('<zw>正文</zw><tuiyan>半'), 'tuiyan');
  assert.equal(unclosedAuxTag('<tuiyan>正文<zw>块</zw>'), null);
});

test('chatMeta: stripIncompleteAuxTail 截断尾部未闭合辅助块并去掉尾空白', () => {
  assert.equal(stripIncompleteAuxTail(null), '');
  assert.equal(stripIncompleteAuxTail(undefined), '');
  assert.equal(stripIncompleteAuxTail(''), '');
  assert.equal(stripIncompleteAuxTail('正文  '), '正文');
  assert.equal(stripIncompleteAuxTail('正文<tuiyan>半截'), '正文');
  assert.equal(stripIncompleteAuxTail('正文<tuiyan>完整</tuiyan>  '), '正文<tuiyan>完整</tuiyan>');
  assert.equal(stripIncompleteAuxTail('正文<zw>没有闭合'), '正文<zw>没有闭合');
  assert.equal(stripIncompleteAuxTail('<tuiyan>只有开标签'), '');
  assert.equal(stripIncompleteAuxTail('前文  <options a="1">后'), '前文');
  assert.equal(stripIncompleteAuxTail('<mph_actor_v1 x="1"/>'), '<mph_actor_v1 x="1"/>');
  assert.equal(stripIncompleteAuxTail('<tuiyan>a</tuiyan><options>半截'), '<tuiyan>a</tuiyan>');
});

test('chatMeta: hasCompleteZw 识别完整配对的正文块', () => {
  assert.equal(hasCompleteZw(null), false);
  assert.equal(hasCompleteZw(undefined), false);
  assert.equal(hasCompleteZw(''), false);
  assert.equal(hasCompleteZw('普通文本'), false);
  assert.equal(hasCompleteZw('<zw>正文</zw>'), true);
  assert.equal(hasCompleteZw('前<ZW data-x="1">正文</ZW>后'), true);
  assert.equal(hasCompleteZw('<zw/>'), false);
  assert.equal(hasCompleteZw('<zw />'), false);
  assert.equal(hasCompleteZw('<zw>未闭合'), false);
  assert.equal(hasCompleteZw('</zw>'), false);
  assert.equal(hasCompleteZw('<zw>a</zw><zw>b'), true);
  assert.equal(hasCompleteZw('</zw><zw>a</zw>'), true);
  assert.equal(hasCompleteZw('<zw>a</tuiyan>'), false);
});

test('chatMeta: stripOldPartialAfterLastZw 只在尾部留下未闭合辅助块时回退到最后完整 zw', () => {
  assert.equal(stripOldPartialAfterLastZw(null), '');
  assert.equal(stripOldPartialAfterLastZw('正文  '), '正文');
  assert.equal(stripOldPartialAfterLastZw('<zw>正文</zw>  '), '<zw>正文</zw>');
  assert.equal(stripOldPartialAfterLastZw('<zw>正文</zw><tuiyan>半截'), '<zw>正文</zw>');
  assert.equal(
    stripOldPartialAfterLastZw('<zw>正文</zw><tuiyan>完整</tuiyan>'),
    '<zw>正文</zw><tuiyan>完整</tuiyan>',
  );
  assert.equal(
    stripOldPartialAfterLastZw('<tuiyan>旧块<zw>正文</zw><options>新块'),
    '<tuiyan>旧块<zw>正文</zw>',
  );
  assert.equal(
    stripOldPartialAfterLastZw('<zw>a</zw><zw>b</zw><ztl>x'),
    '<zw>a</zw><zw>b</zw>',
  );
  assert.equal(stripOldPartialAfterLastZw('<tuiyan>只有半截'), '<tuiyan>只有半截');
  assert.equal(stripOldPartialAfterLastZw('<zw>未闭合<tuiyan>半截'), '<zw>未闭合<tuiyan>半截');
  assert.equal(
    stripOldPartialAfterLastZw('<tuiyan>半截<zw>正文</zw><options>新半截</options>'),
    '<tuiyan>半截<zw>正文</zw><options>新半截</options>',
  );
});

test('chatMeta: extractChapterInfo 空输入与异常输入回退空结构', () => {
  assert.deepEqual(extractChapterInfo(null), EMPTY_INFO);
  assert.deepEqual(extractChapterInfo(undefined), EMPTY_INFO);
  assert.deepEqual(extractChapterInfo(''), EMPTY_INFO);
  assert.deepEqual(extractChapterInfo('   \n  '), EMPTY_INFO);
  assert.deepEqual(extractChapterInfo(123), EMPTY_INFO);
  assert.deepEqual(extractChapterInfo({ toString() { throw new Error('boom'); } }), EMPTY_INFO);
  assert.equal(Object.keys(extractChapterInfo('x')).length, 7);
});

test('chatMeta: extractChapterInfo 章节优先级为 当前坐标 > 当前章 > 普通章标题', () => {
  const priority = extractChapterInfo('第1章 普通标题\n当前章：第2章 显式标题\n[当前坐标 (地点)]：第3章 坐标标题');
  assert.equal(priority.chapter, '3');
  assert.equal(priority.scene, '坐标标题');
  assert.equal(priority.label, '第3章 · 坐标标题');
  assert.equal(priority.title, '第3章 · 坐标标题');

  // 优先级与出现顺序无关。
  const reversed = extractChapterInfo('[当前坐标]：第3章 坐标标题\n当前章：第2章 显式标题\n第1章 普通标题');
  assert.equal(reversed.chapter, '3');

  const explicit = extractChapterInfo('第1章 普通标题\n当前章：第2章 显式标题');
  assert.equal(explicit.chapter, '2');
  assert.equal(explicit.scene, '显式标题');
  assert.equal(explicit.label, '第2章 · 显式标题');

  // 多条普通章标题取最后一条。
  const fallback = extractChapterInfo('第1章 甲\n第2章 乙');
  assert.equal(fallback.chapter, '2');
  assert.equal(fallback.scene, '乙');
  assert.equal(fallback.label, '第2章 · 乙');
});

test('chatMeta: extractChapterInfo 解析当前坐标、当前章与裸编号写法', () => {
  const inlineCoord = extractChapterInfo('[当前坐标 (学院)]：→ [第5.2节：广场]');
  assert.equal(inlineCoord.chapter, '5.2');
  assert.equal(inlineCoord.scene, '广场');
  assert.equal(inlineCoord.label, '第5.2节 · 广场');

  // 当前坐标下一行（可隔空行）的章节行。
  const nextLine = extractChapterInfo('[当前坐标 (学院)]\n\n→ 第4.1节：码头\n第9章 未来标题');
  assert.equal(nextLine.chapter, '4.1');
  assert.equal(nextLine.scene, '码头');
  assert.equal(nextLine.label, '第4.1节 · 码头');
  assert.equal(nextLine.title, '第4.1节 · 码头');

  const sectionMarker = extractChapterInfo('本章：第 8.2 节 广场');
  assert.equal(sectionMarker.chapter, '8.2');
  assert.equal(sectionMarker.scene, '广场');
  assert.equal(sectionMarker.label, '第8.2节 · 广场');

  const bareMarker = extractChapterInfo('当前章：4.2 标题');
  assert.equal(bareMarker.chapter, '4.2');
  assert.equal(bareMarker.scene, '标题');
  assert.equal(bareMarker.label, '第4.2节 · 标题');

  const bareChapter = extractChapterInfo('当前章：4 标题');
  assert.equal(bareChapter.chapter, '4');
  assert.equal(bareChapter.label, '第4章 · 标题');

  // 普通兜底只接受“第X章”，单独的“第X节”标题不会成为当前章节。
  assert.deepEqual(extractChapterInfo('→ [第5.1节：站台]'), EMPTY_INFO);

  // 当前坐标后没有紧跟可解析章节时，继续正常兜底。
  const fallbackAfterBadCoord = extractChapterInfo('[当前坐标]\n\n时间：夜\n第2章 回落');
  assert.equal(fallbackAfterBadCoord.chapter, '2');
  assert.equal(fallbackAfterBadCoord.scene, '回落');
  assert.equal(fallbackAfterBadCoord.time, '夜');
});

test('chatMeta: extractChapterInfo 跳过记忆锚点/推演区块，遇到新块或 tuiyan 边界恢复', () => {
  const skipped = extractChapterInfo(
    '[记忆锚点]\n第1章 旧事\n[宏观推演]\n第2章 未来\n[长篇进度]：第3卷 风起\n第4章 当前',
  );
  assert.equal(skipped.volume, '第3卷 风起');
  assert.equal(skipped.chapter, '4');
  assert.equal(skipped.scene, '当前');

  const reopenedByTuiyan = extractChapterInfo('记忆锚点\n第1章 旧\n<tuiyan>\n第2章 新');
  assert.equal(reopenedByTuiyan.chapter, '2');
  assert.equal(reopenedByTuiyan.scene, '新');

  const reopenedByClose = extractChapterInfo('记忆锚点\n第1章 旧\n</tuiyan>\n第2章 新');
  assert.equal(reopenedByClose.chapter, '2');

  const allSkipped = extractChapterInfo('[记忆锚点]\n第1章 旧事');
  assert.equal(allSkipped.chapter, '');
  assert.equal(allSkipped.label, '');
  assert.equal(allSkipped.title, '');

  const futureOnly = extractChapterInfo('[剧情预告]\n第9章 未来\n未来剧情走向\n第10章 仍然跳过');
  assert.equal(futureOnly.chapter, '');
});

test('chatMeta: extractChapterInfo 兼容 Markdown 标题并生成 label / title', () => {
  const markdown = extractChapterInfo('## 第3章 雨夜');
  assert.equal(markdown.chapter, '3');
  assert.equal(markdown.scene, '雨夜');
  assert.equal(markdown.label, '第3章 · 雨夜');

  const bold = extractChapterInfo('**第4章：晨光**');
  assert.equal(bold.chapter, '4');
  assert.equal(bold.scene, '晨光');

  const dashed = extractChapterInfo('第6章 - 标题');
  assert.equal(dashed.chapter, '6');
  assert.equal(dashed.scene, '标题');

  const noScene = extractChapterInfo('第7章');
  assert.equal(noScene.scene, '');
  assert.equal(noScene.label, '第7章');
  assert.equal(noScene.title, '第7章');

  const splitTitle = extractChapterInfo('第5章 雨夜 · 重逢 · 车站');
  assert.equal(splitTitle.label, '第5章 · 雨夜 · 重逢 · 车站');
  assert.equal(splitTitle.title, '第5章 · 雨夜');

  const longScene = '长'.repeat(60);
  const truncated = extractChapterInfo(`第8章 ${longScene}`);
  assert.equal(truncated.label.length, 48);
  assert.equal(truncated.title.length, 36);
  assert.ok(truncated.label.endsWith('…'));
  assert.ok(truncated.title.endsWith('…'));
});

test('chatMeta: extractChapterInfo 解析卷信息、时间与地点', () => {
  const volumeOnly = extractChapterInfo('📚 第2卷 风云\n时间：春');
  assert.equal(volumeOnly.volume, '📚 第2卷 风云');
  assert.equal(volumeOnly.chapter, '');
  assert.equal(volumeOnly.label, '📚 第2卷 风云');
  assert.equal(volumeOnly.title, '📚 第2卷 风云');
  assert.equal(volumeOnly.time, '春');

  // [长篇进度] 的卷信息优先于行首“第N卷”兜底。
  const progressWins = extractChapterInfo('第1卷 旧卷\n[长篇进度]：第2卷 新卷\n第3卷 另一行');
  assert.equal(progressWins.volume, '第2卷 新卷');

  const both = extractChapterInfo('[长篇进度]：第2卷 风起\n第3章 雨夜');
  assert.equal(both.volume, '第2卷 风起');
  assert.equal(both.chapter, '3');
  assert.equal(both.label, '第3章 · 雨夜');

  const inlineStatus = extractChapterInfo('⏰[时间]：傍晚 ⛰️[地点]：山道');
  assert.equal(inlineStatus.time, '傍晚');
  assert.equal(inlineStatus.location, '山道');

  const lastWins = extractChapterInfo('时间：清晨\n地点：甲\n时间：深夜\n地点：乙');
  assert.equal(lastWins.time, '深夜');
  assert.equal(lastWins.location, '乙');

  const noColon = extractChapterInfo('时间过得很快 地点不明');
  assert.equal(noColon.time, '');
  assert.equal(noColon.location, '');
});

console.log(`\n${passed} chat-meta tests passed.`);
