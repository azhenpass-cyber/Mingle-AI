import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DEFAULT_IMAGE_RULE, normalizeImageRule } from '../src/imageRule.js';
import { buildImageFillInstruction, buildImageInstruction } from '../src/chatImages.js';
import { defaults } from '../src/appCore.js';

const BASELINE_INSTRUCTION_HASHES = {
  "auto|moss|non|nochars": "d77da2c53bea4fb8281eba7e2608675a7dffe7ecdc6271c0c18d2ba3996330b6",
  "auto|moss|non|twochars": "0192d624834d77bae7810a9c940dcc41694b6cc2c9cd9afee5fa84af9385f9be",
  "auto|moss|real|nochars": "5340462fd5796d711718abe6b2ac9f9ab719fb3301226e183b3f470ce20745f2",
  "auto|moss|real|twochars": "8f7fb41112c1f663380c840c775b420249984ca0ec947de62a4d0a2e2fb4201a",
  "auto|tags|non|nochars": "e518a77cef7f215cc3fc768e8b0e02029c1b42598549873a821dd9a8c1aebb29",
  "auto|tags|non|twochars": "21364428995a5be35063168fa0f95ddcafe79c2a76fce8e2a74e3ff330381692",
  "auto|tags|real|nochars": "a8ef4fe616c3b6594832d19ba0a7720d8151525f2ea31daecd6ac89e01c00000",
  "auto|tags|real|twochars": "3e17d7ea95e18ef56dfdd1916e05b108be2d6b38fc2b99c0bf915905e20712c7",
  "story|moss|non|nochars": "e87eab6dd31be6872aaa64235caa57cb143d9b42c4b8985232dedef6e122996c",
  "story|moss|non|twochars": "e68f74c21ed78a9770ec4f1b301bb0867aa068a8bc2a10e2cda263f8c33b236b",
  "story|moss|real|nochars": "a31559df3eb1f4042b2b93d765bcbd139a9d0494e7053e8d4ce208407f5f01e1",
  "story|moss|real|twochars": "75f094d6747b73a08565acf4474dc760f8fde9ee2e69432ea797bd1d33d803f7",
  "story|tags|non|nochars": "b6b0954adb56757eda980ddf08323a28a717070e9e8078f97998f291e938f645",
  "story|tags|non|twochars": "b226282f539e473beea6f035231115be3388c6d405af97580dea21b5e1e533b1",
  "story|tags|real|nochars": "0412c7587b01c040e778f13adfd32a63b6006069a913544f10737918c089b8ef",
  "story|tags|real|twochars": "e5d138861547abcc7a5407aa6aca992b17c77abc94fe14d5bded8461f3fda1c5",
  "soft:4|moss|non|nochars": "726029e952ae9c427d6fe6fcea1ea1472910b37f2ac1c9fac749ed55bda6073d",
  "soft:4|moss|non|twochars": "c89360173818de89385c097dd322b82dec59950be986ca4cab857a888634fb2f",
  "soft:4|moss|real|nochars": "2a40ae301d15c125308f8a323a7ff8f9e466db1c1bdd9ee85323ca4c4210f407",
  "soft:4|moss|real|twochars": "254b054859c426f3fb46f478da7adaa4dd1cf411c40b9b9940cc70b6f4fec928",
  "soft:4|tags|non|nochars": "3d39e7c8e232d1432d9f490d108a2e237e4b828e623414bfb9d1db14eae58c9b",
  "soft:4|tags|non|twochars": "75a042b82ca03a3facf6c6157bab2350e64d68e33999b6a2467129e4c94490ff",
  "soft:4|tags|real|nochars": "003e5778cd0325a22cd14dc9501f589e5e6c47d0a1b31a1f7f612ae2ae9d88d4",
  "soft:4|tags|real|twochars": "7efe3d047dd4b4afff3e34a4fc59d7656ee7ebd25bb19de12eda1e46d18928fd",
  "3|moss|non|nochars": "6c565c30e5700d65ed65d45b38b6c0c121b47ee622da5e182641aa8e29571204",
  "3|moss|non|twochars": "5e7bfe38febfb695da272dcb83d2b982d2e2af6c9f97fa733c7d8195dedace02",
  "3|moss|real|nochars": "39745c3f4a25d42acdc2dc5c55c58257616992ba7e8291d5f2d9022b7a7cd68e",
  "3|moss|real|twochars": "30d43d857c7161cea7b2c51c89b0dca6b7fc0cca04f96b8ccfa738e41eb7ed71",
  "3|tags|non|nochars": "b0ea79bea62fa375e5dcb43d388a60825acef5cdcaf371c5fe407d2bc11e50d8",
  "3|tags|non|twochars": "ed5aca88daa602401a2cab5512cbfc84388514477fc2867a37d4e6e4874ccfff",
  "3|tags|real|nochars": "52a4c42ec1e6d9c49c82daecf6d71bace6272e155c06f0a2b6240e648d617fa5",
  "3|tags|real|twochars": "0f4d5a79b2e44021d723c00cc45eb71eeaea8da7eaea863c4d417f8d59d5553c"
};
const BASELINE_FILL_HASHES = {
  "auto|moss|non|nochars": "4d55a7ba3cefd9cf5ccd58d765e7fc845ad10d83793c9a8c4ee190753b1374f7",
  "auto|moss|non|twochars": "5e0af72a4b304912de14dc43b02a6e3e341bbec498fb965b6db91f18ffe502cb",
  "auto|moss|real|nochars": "79753ce5ffa9767704e7a51b3d26452f113c588f456f2a49c0125dbc5e76384e",
  "auto|moss|real|twochars": "060d9f6bd70cb04f76593ee8b226fd85c9db3f2decd58576481d4c4c038175e7",
  "auto|tags|non|nochars": "9d0bff7cb7abeecb30dc26409e58073bcc3374725da69bf699fc17cfed458bc9",
  "auto|tags|non|twochars": "850d05f0431524d2deb05dc9b3eb6eb19f8fc37206a277f4e74d405b7a001316",
  "auto|tags|real|nochars": "9eca4a8c7a48aab3cf05e093321b39eec53124c729377b954de87613d670c550",
  "auto|tags|real|twochars": "9a17d99ad36c0b262591e943e2b1399097304034e24a3ac74711bb23abb00e73",
  "story|moss|non|nochars": "4d55a7ba3cefd9cf5ccd58d765e7fc845ad10d83793c9a8c4ee190753b1374f7",
  "story|moss|non|twochars": "5e0af72a4b304912de14dc43b02a6e3e341bbec498fb965b6db91f18ffe502cb",
  "story|moss|real|nochars": "79753ce5ffa9767704e7a51b3d26452f113c588f456f2a49c0125dbc5e76384e",
  "story|moss|real|twochars": "060d9f6bd70cb04f76593ee8b226fd85c9db3f2decd58576481d4c4c038175e7",
  "story|tags|non|nochars": "9d0bff7cb7abeecb30dc26409e58073bcc3374725da69bf699fc17cfed458bc9",
  "story|tags|non|twochars": "850d05f0431524d2deb05dc9b3eb6eb19f8fc37206a277f4e74d405b7a001316",
  "story|tags|real|nochars": "9eca4a8c7a48aab3cf05e093321b39eec53124c729377b954de87613d670c550",
  "story|tags|real|twochars": "9a17d99ad36c0b262591e943e2b1399097304034e24a3ac74711bb23abb00e73",
  "soft:4|moss|non|nochars": "4d55a7ba3cefd9cf5ccd58d765e7fc845ad10d83793c9a8c4ee190753b1374f7",
  "soft:4|moss|non|twochars": "5e0af72a4b304912de14dc43b02a6e3e341bbec498fb965b6db91f18ffe502cb",
  "soft:4|moss|real|nochars": "79753ce5ffa9767704e7a51b3d26452f113c588f456f2a49c0125dbc5e76384e",
  "soft:4|moss|real|twochars": "060d9f6bd70cb04f76593ee8b226fd85c9db3f2decd58576481d4c4c038175e7",
  "soft:4|tags|non|nochars": "9d0bff7cb7abeecb30dc26409e58073bcc3374725da69bf699fc17cfed458bc9",
  "soft:4|tags|non|twochars": "850d05f0431524d2deb05dc9b3eb6eb19f8fc37206a277f4e74d405b7a001316",
  "soft:4|tags|real|nochars": "9eca4a8c7a48aab3cf05e093321b39eec53124c729377b954de87613d670c550",
  "soft:4|tags|real|twochars": "9a17d99ad36c0b262591e943e2b1399097304034e24a3ac74711bb23abb00e73",
  "3|moss|non|nochars": "4d55a7ba3cefd9cf5ccd58d765e7fc845ad10d83793c9a8c4ee190753b1374f7",
  "3|moss|non|twochars": "5e0af72a4b304912de14dc43b02a6e3e341bbec498fb965b6db91f18ffe502cb",
  "3|moss|real|nochars": "79753ce5ffa9767704e7a51b3d26452f113c588f456f2a49c0125dbc5e76384e",
  "3|moss|real|twochars": "060d9f6bd70cb04f76593ee8b226fd85c9db3f2decd58576481d4c4c038175e7",
  "3|tags|non|nochars": "9d0bff7cb7abeecb30dc26409e58073bcc3374725da69bf699fc17cfed458bc9",
  "3|tags|non|twochars": "850d05f0431524d2deb05dc9b3eb6eb19f8fc37206a277f4e74d405b7a001316",
  "3|tags|real|nochars": "9eca4a8c7a48aab3cf05e093321b39eec53124c729377b954de87613d670c550",
  "3|tags|real|twochars": "9a17d99ad36c0b262591e943e2b1399097304034e24a3ac74711bb23abb00e73"
};

let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log('PASS  ' + name);
  } catch (error) {
    console.error('FAIL  ' + name);
    throw error;
  }
};
const hashOf = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const appearancesSets = [[], [{ name: '角色甲', aliases: ['甲'] }, { name: '角色乙', aliases: ['乙'] }]];
const baselineCases = [];
for (const count of ['auto', 'story', 'soft:4', '3']) {
  for (const promptMode of ['moss', 'tags']) {
    for (const realism of [false, true]) {
      for (const [index, appearances] of appearancesSets.entries()) {
        baselineCases.push({
          key: count + '|' + promptMode + '|' + (realism ? 'real' : 'non') + '|' + (index === 0 ? 'nochars' : 'twochars'),
          count, promptMode, realism, appearances,
        });
      }
    }
  }
}

test('imageRule: DEFAULT_IMAGE_RULE 字段与默认值', () => {
  assert.deepEqual(DEFAULT_IMAGE_RULE, {
    version: 1,
    minWords: 25,
    maxWords: 60,
    forbidStacking: true,
    styleConsistency: true,
    forbidFixedAppearance: true,
    allowOptionalFields: true,
    customInstruction: '',
  });
  assert.equal(Object.isFrozen(DEFAULT_IMAGE_RULE), true);
});

test('imageRule: normalize 缺失/非法值回退默认且不共享引用', () => {
  for (const raw of [undefined, null, 'text', 42, [], {}]) {
    assert.deepEqual(normalizeImageRule(raw), { ...DEFAULT_IMAGE_RULE });
  }
  const normalized = normalizeImageRule(undefined);
  assert.notEqual(normalized, DEFAULT_IMAGE_RULE);
  normalized.customInstruction = 'changed';
  assert.equal(DEFAULT_IMAGE_RULE.customInstruction, '');
});

test('imageRule: 词数边界、非法输入与 min>max 交换', () => {
  assert.equal(normalizeImageRule({ minWords: 1, maxWords: 999 }).minWords, 5);
  assert.equal(normalizeImageRule({ minWords: 1, maxWords: 999 }).maxWords, 200);
  assert.deepEqual([normalizeImageRule({ minWords: 80, maxWords: 20 }).minWords, normalizeImageRule({ minWords: 80, maxWords: 20 }).maxWords], [20, 80]);
  assert.equal(normalizeImageRule({ minWords: 'abc', maxWords: 60 }).minWords, 25);
  assert.equal(normalizeImageRule({ minWords: '', maxWords: null }).maxWords, 60);
  assert.deepEqual([normalizeImageRule({ minWords: 20, maxWords: 20 }).minWords, normalizeImageRule({ minWords: 20, maxWords: 20 }).maxWords], [20, 20]);
});

test('imageRule: 开关归一化、字符串限制与 trim', () => {
  const rule = normalizeImageRule({
    forbidStacking: false, styleConsistency: 0, forbidFixedAppearance: 'false', allowOptionalFields: 'true',
    customInstruction: '  ' + 'x'.repeat(700) + '  ',
  });
  assert.equal(rule.forbidStacking, false);
  assert.equal(rule.styleConsistency, false);
  assert.equal(rule.forbidFixedAppearance, false);
  assert.equal(rule.allowOptionalFields, true);
  assert.equal(rule.customInstruction.length, 600);
  assert.equal(normalizeImageRule({ customInstruction: '  柔和光线  ' }).customInstruction, '柔和光线');
});

test('imageRule: 默认 rule 与重构前 32 组 instruction/fill 输出哈希一致', () => {
  for (const item of baselineCases) {
    const instruction = buildImageInstruction(item.count, { promptMode: item.promptMode, realism: item.realism, appearances: item.appearances });
    const fill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, promptMode: item.promptMode, realism: item.realism, appearances: item.appearances, styleExamples: [] });
    assert.equal(hashOf(instruction), BASELINE_INSTRUCTION_HASHES[item.key], 'instruction ' + item.key);
    assert.equal(hashOf(fill), BASELINE_FILL_HASHES[item.key], 'fill ' + item.key);
  }
});

test('imageRule: 默认文案保留旧约束与可选字段', () => {
  const text = buildImageInstruction('story', { promptMode: 'moss' });
  for (const expected of [
    '约 25~60 个英文词', '禁止两个以上 img 块连续堆在一起', '位置自查', '风格一致：必须按照之前图片',
    '不要重复固定角色外貌', '"negativePrompt"', '不要指定 providerId 或 workflowId',
    '角色固定外貌由后台自动放在 prompt 最前面',
  ]) assert.equal(text.includes(expected), true, expected);
  const fill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0 });
  assert.equal(fill.includes('约 25~60 个英文词'), true);
  assert.equal(fill.includes('不要重复角色固定外貌'), true);
  assert.equal(fill.includes('角色固定外观由系统自动拼在 prompt 最前面'), true);
});

test('imageRule: forbidStacking false 去掉堆叠强约束但保留段落定位', () => {
  const rule = normalizeImageRule({ forbidStacking: false });
  const story = buildImageInstruction('story', { rule });
  assert.equal(story.includes('禁止两个以上 img 块连续堆在一起'), false);
  assert.equal(story.includes('位置自查'), false);
  assert.equal(story.includes('每个 img 块放在它所描写的剧情段落之后'), true);
  const soft = buildImageInstruction('soft:4', { rule });
  assert.equal(soft.includes('把所有图堆在一起'), false);
  const enabled = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, forbidStacking: true } });
  assert.equal(enabled.includes('禁止两个以上 img 块连续堆在一起'), true);
  assert.equal(enabled.includes('位置自查'), true);
});

test('imageRule: styleConsistency false 省略风格一致条目', () => {
  const off = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, styleConsistency: false } });
  assert.equal(off.includes('风格一致：必须按照之前图片'), false);
  const on = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, styleConsistency: true } });
  assert.equal(on.includes('风格一致：必须按照之前图片'), true);
});

test('imageRule: forbidFixedAppearance false 去掉不重复外貌约束，保留 characters 与后台外观前缀', () => {
  const off = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, forbidFixedAppearance: false } });
  assert.equal(off.includes('不要重复固定角色外貌'), false);
  assert.equal(off.includes('不要重复固定外貌'), false);
  assert.equal(off.includes('characters：按本图人物从左到右'), true);
  assert.equal(off.includes('后台会按这个顺序自动拼接对应固定外观'), true);
  assert.equal(off.includes('角色固定外貌由后台自动放在 prompt 最前面'), true);
  const fillOff = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, rule: { ...DEFAULT_IMAGE_RULE, forbidFixedAppearance: false } });
  assert.equal(fillOff.includes('不要重复角色固定外貌'), false);
  assert.equal(fillOff.includes('角色固定外观由系统自动拼在 prompt 最前面'), true);
});

test('imageRule: allowOptionalFields false 省略可选字段但保留 providerId/workflowId 禁令', () => {
  const off = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, allowOptionalFields: false } });
  assert.equal(off.includes('"negativePrompt"'), false);
  assert.equal(off.includes('"width"/"height"'), false);
  assert.equal(off.includes('"seed"'), false);
  assert.equal(off.includes('不要指定 providerId 或 workflowId'), true);
  const on = buildImageInstruction('story', { rule: { ...DEFAULT_IMAGE_RULE, allowOptionalFields: true } });
  assert.equal(on.includes('"negativePrompt"'), true);
});

test('imageRule: minWords/maxWords 与 customInstruction 生效', () => {
  const rule = normalizeImageRule({ minWords: 12, maxWords: 34, customInstruction: '  光线柔和，不要文字  ' });
  const text = buildImageInstruction('story', { rule });
  assert.equal(text.includes('约 12~34 个英文词'), true);
  assert.equal(text.includes('约 25~60 个英文词'), false);
  assert.equal(text.endsWith('\n- 全局补充规则（不得违反上面的格式、数量和角色规则）：光线柔和，不要文字'), true);
  const fill = buildImageFillInstruction({ missing: 1, expected: 0, actual: 0, rule });
  assert.equal(fill.includes('约 12~34 个英文词'), true);
  assert.equal(fill.endsWith('\n- 全局补充规则（不得违反上面的格式、数量和角色规则）：光线柔和，不要文字'), true);
});

test('imageRule: 补图保留 styleExamples 并支持 rule；不传 rule 仍按默认', () => {
  const base = buildImageFillInstruction({ missing: 1, expected: 2, actual: 1, styleExamples: ['EXAMPLE_STYLE_1'] });
  assert.equal(base.includes('EXAMPLE_STYLE_1'), true);
  const off = buildImageFillInstruction({ missing: 1, expected: 2, actual: 1, styleExamples: ['EXAMPLE_STYLE_1'], rule: { ...DEFAULT_IMAGE_RULE, styleConsistency: false } });
  assert.equal(off.includes('EXAMPLE_STYLE_1'), true);
  const noRuleDefault = buildImageInstruction('auto', { promptMode: 'moss', realism: false, appearances: [] });
  assert.equal(hashOf(noRuleDefault), BASELINE_INSTRUCTION_HASHES['auto|moss|non|nochars']);
});

test('imageRule: 旧设置无 imageRule 时 normalize/defaults 回退默认', () => {
  assert.deepEqual(normalizeImageRule(undefined), { ...DEFAULT_IMAGE_RULE });
  assert.deepEqual(defaults.settings.imageRule, { ...DEFAULT_IMAGE_RULE });
  assert.notEqual(defaults.settings.imageRule, DEFAULT_IMAGE_RULE);
});

console.log('\n' + passed + ' image rule tests passed.');
