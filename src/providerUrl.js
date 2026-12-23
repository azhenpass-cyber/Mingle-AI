/** 专用接口不使用统一的 /v1 前缀（它们各自有 /v1beta、/api、/sdapi 等路径）。 */
const SPECIAL_KINDS = new Set(['gemini', 'gemini-image', 'ollama', 'comfyui', 'sd-webui', 'nai']);

/**
 * 接口地址缺省自动补 /v1：
 * - 只处理没有写路径的域名，例如 https://api.example.com → https://api.example.com/v1
 * - 已有路径（/v1、/v1beta、/api、/openai 等）保持原样，只去掉末尾多余斜杠
 * - Gemini / ComfyUI / SD WebUI / NovelAI / Ollama 等专用接口不补 /v1
 */
export function normalizeProviderBaseUrl(baseUrl, kind = '') {
  const raw = String(baseUrl ?? '').trim();
  if (!raw) return '';
  if (SPECIAL_KINDS.has(String(kind).toLowerCase())) return raw.replace(/\/+$/, '');
  let url;
  try { url = new URL(raw); } catch { return raw.replace(/\/+$/, ''); }
  if (!['http:', 'https:'].includes(url.protocol)) return raw.replace(/\/+$/, '');
  const path = url.pathname.replace(/\/+$/, '');
  if (!path) url.pathname = '/v1';
  return url.toString().replace(/\/+$/, '');
}

export function defaultGeneratePath(kind = '') {
  switch (kind) {
    case 'comfyui': return '/prompt';
    case 'sd-webui': return '/sdapi/v1/txt2img';
    case 'nai': return '/ai/generate-image';
    case 'custom-image': return '/';
    default: return '/v1/images/generations';
  }
}
