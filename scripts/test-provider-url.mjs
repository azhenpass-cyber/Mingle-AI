import assert from 'node:assert/strict';
import { defaultGeneratePath, normalizeProviderBaseUrl } from '../src/providerUrl.js';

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

test('providerUrl: 空输入返回空字符串', () => {
  assert.equal(normalizeProviderBaseUrl('', 'openai'), '');
  assert.equal(normalizeProviderBaseUrl('   ', 'openai'), '');
  assert.equal(normalizeProviderBaseUrl(null, 'openai'), '');
  assert.equal(normalizeProviderBaseUrl(undefined, 'openai'), '');
  assert.equal(normalizeProviderBaseUrl('', 'gemini'), '');
});

test('providerUrl: 普通接口只在无路径域名后补 /v1', () => {
  assert.equal(normalizeProviderBaseUrl('https://api.example.com', 'openai'), 'https://api.example.com/v1');
  assert.equal(normalizeProviderBaseUrl('https://api.example.com/', 'anthropic'), 'https://api.example.com/v1');
  assert.equal(normalizeProviderBaseUrl(' https://api.example.com/ ', ''), 'https://api.example.com/v1');
  assert.equal(normalizeProviderBaseUrl('HTTPS://API.EXAMPLE.COM:443', 'openai'), 'https://api.example.com/v1');
  // 带查询参数时，/v1 加在路径位置，查询串保留。
  assert.equal(normalizeProviderBaseUrl('https://api.example.com?x=1', 'openai'), 'https://api.example.com/v1?x=1');

  // 已有路径保持原样，仅去掉末尾斜杠。
  assert.equal(normalizeProviderBaseUrl('https://api.example.com/v1/', 'openai'), 'https://api.example.com/v1');
  assert.equal(normalizeProviderBaseUrl('https://api.example.com/v1beta', 'openai'), 'https://api.example.com/v1beta');
  assert.equal(normalizeProviderBaseUrl('https://api.example.com/openai/', 'openai'), 'https://api.example.com/openai');
  assert.equal(normalizeProviderBaseUrl('https://api.example.com/v1?x=1', 'openai'), 'https://api.example.com/v1?x=1');
  assert.equal(normalizeProviderBaseUrl('https://api.example.com/api///', 'openai'), 'https://api.example.com/api');
});

test('providerUrl: 专用接口不补 /v1，大小写不敏感，且不校验 URL', () => {
  for (const kind of ['gemini', 'gemini-image', 'ollama', 'comfyui', 'sd-webui', 'nai']) {
    assert.equal(normalizeProviderBaseUrl('https://api.example.com', kind), 'https://api.example.com', `kind=${kind}`);
    assert.equal(normalizeProviderBaseUrl('https://api.example.com///', kind), 'https://api.example.com', `kind=${kind}`);
    assert.equal(normalizeProviderBaseUrl('https://api.example.com/v1/', kind), 'https://api.example.com/v1', `kind=${kind}`);
    assert.equal(normalizeProviderBaseUrl('api.example.com/base///', kind), 'api.example.com/base', `kind=${kind}`);
  }
  assert.equal(normalizeProviderBaseUrl('  http://x/api/  ', 'COMFYUI'), 'http://x/api');
  assert.equal(normalizeProviderBaseUrl('https://api.example.com', 'Gemini'), 'https://api.example.com');
  assert.equal(normalizeProviderBaseUrl('http://127.0.0.1:8188///', 'comfyui'), 'http://127.0.0.1:8188');
});

test('providerUrl: 非法 URL、非 HTTP 协议与相对路径原样保留（仅去尾斜杠）', () => {
  assert.equal(normalizeProviderBaseUrl('api.example.com', 'openai'), 'api.example.com');
  assert.equal(normalizeProviderBaseUrl('localhost:11434', 'openai'), 'localhost:11434');
  assert.equal(normalizeProviderBaseUrl('ftp://example.com/x//', 'openai'), 'ftp://example.com/x');
  assert.equal(normalizeProviderBaseUrl('/relative/path///', 'openai'), '/relative/path');
  assert.equal(normalizeProviderBaseUrl('http://[invalid', 'openai'), 'http://[invalid');
  assert.equal(normalizeProviderBaseUrl('not a url/', 'openai'), 'not a url');
});

test('providerUrl: defaultGeneratePath 按接口类型返回默认路径', () => {
  assert.equal(defaultGeneratePath('comfyui'), '/prompt');
  assert.equal(defaultGeneratePath('sd-webui'), '/sdapi/v1/txt2img');
  assert.equal(defaultGeneratePath('nai'), '/ai/generate-image');
  assert.equal(defaultGeneratePath('custom-image'), '/');
  assert.equal(defaultGeneratePath('openai'), '/v1/images/generations');
  assert.equal(defaultGeneratePath('gemini'), '/v1/images/generations');
  assert.equal(defaultGeneratePath(), '/v1/images/generations');
  assert.equal(defaultGeneratePath(''), '/v1/images/generations');
  assert.equal(defaultGeneratePath(null), '/v1/images/generations');
  assert.equal(defaultGeneratePath('COMFYUI'), '/v1/images/generations');
});

console.log(`\n${passed} provider-url tests passed.`);
