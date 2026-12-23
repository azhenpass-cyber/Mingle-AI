import assert from 'node:assert/strict';
import {
  buildImageInstruction,
  parseImageCountPolicy,
  parseImageBlocks,
  splitImageContent,
  stripImageBlocks,
} from '../src/chatImages.js';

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

test('数量策略：off/auto/story/严格数字/软上限', () => {
  assert.deepEqual(parseImageCountPolicy('off'), { mode: 'off', count: 0 });
  assert.deepEqual(parseImageCountPolicy('auto'), { mode: 'auto', count: 0 });
  assert.deepEqual(parseImageCountPolicy('story'), { mode: 'story', count: 0 });
  assert.deepEqual(parseImageCountPolicy('6'), { mode: 'fixed', count: 6 });
  assert.deepEqual(parseImageCountPolicy('soft:4'), { mode: 'soft', count: 4 });
  assert.deepEqual(parseImageCountPolicy('unknown'), { mode: 'auto', count: 0 });
});

test('严格固定模式保留原有硬性凑图要求', () => {
  const text = buildImageInstruction('3');
  assert.match(text, /硬性要求/);
  assert.match(text, /必须插入 3 个/);
  assert.match(text, /即使用户只回复了数字、选项或一两个字的短句，也要照常配满 3 张/);
});

test('固定上限软模式：最多 N 张且允许减少/0 张', () => {
  const text = buildImageInstruction('soft:4');
  assert.match(text, /本轮最多配 4 张图/);
  assert.match(text, /可以少配甚至 0 张/);
  assert.doesNotMatch(text, /硬性要求：本轮回复正文中必须插入/);
});

test('仅剧情模式：普通问答允许 0 张，剧情按篇幅自然配图', () => {
  const text = buildImageInstruction('story');
  assert.match(text, /仅剧情配图/);
  assert.match(text, /不要配图（0 个 img 块）/);
  assert.match(text, /不要为了凑数强行配图/);
});

test('自动模式说明自然配图并允许短问答不配', () => {
  const text = buildImageInstruction('auto');
  assert.match(text, /根据篇幅和剧情自行决定/);
  assert.match(text, /普通短问答可以少配或不配/);
});

test('聊天配图提示词统一标签风格：旧 moss 入参也按 tags，不出现 Moss 自然语言/英文词', () => {
  for (const count of ['auto', 'story', 'soft:4', '3']) {
    const text = buildImageInstruction(count, { promptMode: 'moss' });
    assert.match(text, /个英文标签/);
    assert.equal(text.includes('Moss 自然语言'), false);
    assert.equal(text.includes('英文词'), false);
  }
});

test('多个图片块按正文位置顺序解析并拆段', () => {
  const content = [
    '第一段文字。',
    '```img',
    '{"title":"第一幕","prompt":"photorealistic first scene"}',
    '```',
    '中间段落。',
    '```img',
    '{"title":"第二幕","prompt":"photorealistic second scene"}',
    '```',
    '最后段落。',
  ].join('\n');
  const blocks = parseImageBlocks(content);
  assert.deepEqual(blocks.map((item) => item.title), ['第一幕', '第二幕']);
  const segments = splitImageContent(content);
  assert.deepEqual(segments.map((item) => item.type), ['text', 'image', 'text', 'image', 'text']);
  assert.equal(segments[1].block.title, '第一幕');
  assert.equal(segments[3].block.title, '第二幕');
  assert.equal(stripImageBlocks(content), '第一段文字。\n\n中间段落。\n\n最后段落。');
});

test('可选字段：negativePrompt / width / height / seed 安全解析', () => {
  const content = [
    '```img',
    JSON.stringify({
      title: '傍晚车站',
      prompt: 'photorealistic train station at dusk',
      negativePrompt: 'blurry, low quality',
      width: 831,
      height: 1217,
      seed: 12345,
    }),
    '```',
    '```img',
    JSON.stringify({ title: '随机种子', prompt: 'photorealistic garden', seed: -1, width: 8192, height: 10 }),
    '```',
  ].join('\n');
  const blocks = parseImageBlocks(content);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].negativePrompt, 'blurry, low quality');
  assert.equal(blocks[0].width, 832);
  assert.equal(blocks[0].height, 1216);
  assert.equal(blocks[0].seed, 12345);
  assert.equal(blocks[1].seed, undefined);
  assert.equal(blocks[1].width, 4096);
  assert.equal(blocks[1].height, 64);
});

test('普通 Markdown 代码块里的 ```img 示例不会被误识别', () => {
  const content = [
    '下面只是格式说明，不是真配图：',
    '```markdown',
    '```img',
    '{"title":"示例","prompt":"this is documentation example"}',
    '```',
    '```',
    '正文结束。',
  ].join('\n');
  const blocks = parseImageBlocks(content);
  assert.equal(blocks.length, 0);
});

test('代码块外真正的 ```img 仍能解析', () => {
  const content = [
    '```js',
    'const example = "```img";',
    '```',
    '真实配图：',
    '```img',
    '{"title":"真实","prompt":"photorealistic real image"}',
    '```',
  ].join('\n');
  const blocks = parseImageBlocks(content);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].title, '真实');
});

test('流式未闭合图片块暂不显示，结束后可解析', () => {
  const partial = '正文开始\n```img\n{"title":"未完","prompt":"photorealistic partial scene"}';
  assert.equal(splitImageContent(partial, true).filter((item) => item.type === 'image').length, 0);
  const done = `${partial}\n\`\`\``;
  assert.equal(splitImageContent(done, true).filter((item) => item.type === 'image').length, 1);
  assert.equal(parseImageBlocks(done)[0].title, '未完');
});

test('旧版 <image> 块兼容解析', () => {
  const content = '旧格式：\n<image>【标题：旧画面】\nimage###photorealistic legacy scene###\n</image>';
  const blocks = parseImageBlocks(content);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].title, '旧画面');
  assert.equal(blocks[0].prompt, 'photorealistic legacy scene');
});

console.log(`\n${passed} tests passed.`);
