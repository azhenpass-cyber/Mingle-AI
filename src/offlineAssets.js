/**
 * 离线前端库替换：把角色卡 HTML 中常见 CDN 地址替换为内联本地库，
 * 避免状态栏/剧情助手面板依赖网络加载 Tailwind、js-yaml、jQuery、FontAwesome。
 */
let offlineLibsPromise = null;

/** 按需加载离线前端库，替换卡片 HTML 中常见 CDN 脚本/样式（Tailwind / js-yaml / jQuery / FontAwesome）。 */
export function loadOfflineLibs() {
  if (!offlineLibsPromise) {
    offlineLibsPromise = Promise.all([
      import('./vendor/tailwind.browser.txt?raw'),
      import('./vendor/js-yaml.min.txt?raw'),
      import('./vendor/jquery.min.txt?raw'),
      import('./vendor/font-awesome.offline.css.txt?raw'),
    ]).then(([tailwind, yaml, jquery, fontawesome]) => ({
      tailwind: tailwind.default || '',
      yaml: yaml.default || '',
      jquery: jquery.default || '',
      fontawesome: fontawesome.default || '',
    }));
  }
  return offlineLibsPromise;
}

const OFFLINE_LIB_RULES = [
  {
    test: (source) => /cdn\.tailwindcss\.com/i.test(source),
    replace: (source, libs) => source.replace(/<script\b[^>]*\bsrc\s*=\s*["'][^"']*cdn\.tailwindcss\.com[^"']*["'][^>]*>\s*<\/script>/gi, () => `<script>${libs.tailwind}<\/script>`),
  },
  {
    test: (source) => /(?:jsdelivr\.net\/npm\/js-yaml@|unpkg\.com\/js-yaml@)/i.test(source),
    replace: (source, libs) => source.replace(/<script\b[^>]*\bsrc\s*=\s*["'][^"']*(?:jsdelivr\.net\/npm\/js-yaml@|unpkg\.com\/js-yaml@)[^"']*["'][^>]*>\s*<\/script>/gi, () => `<script>${libs.yaml}<\/script>`),
  },
  {
    test: (source) => /(?:code\.jquery\.com\/jquery-|jsdelivr\.net\/npm\/jquery@|cdnjs\.cloudflare\.com\/ajax\/libs\/jquery\/)/i.test(source),
    replace: (source, libs) => source.replace(/<script\b[^>]*\bsrc\s*=\s*["'][^"']*(?:code\.jquery\.com\/jquery-|jsdelivr\.net\/npm\/jquery@|cdnjs\.cloudflare\.com\/ajax\/libs\/jquery\/)[^"']*["'][^>]*>\s*<\/script>/gi, () => `<script>${libs.jquery}<\/script>`),
  },
  {
    test: (source) => /(?:font-awesome@|font-awesome\/[0-9]|fontawesome)/i.test(source) && /<link\b[^>]*>/i.test(source),
    replace: (source, libs) => source.replace(/<link\b[^>]*\bhref\s*=\s*["'][^"']*(?:font-awesome@|font-awesome\/[0-9]|fontawesome)[^"']*["'][^>]*>/gi, () => `<style>${libs.fontawesome}</style>`),
  },
];

export function needsOfflineLibReplace(source) {
  return OFFLINE_LIB_RULES.some((rule) => rule.test(String(source || '')));
}

export function replaceExternalLibsOffline(source, libs) {
  let out = String(source || '');
  for (const rule of OFFLINE_LIB_RULES) {
    if (rule.test(out)) out = rule.replace(out, libs);
  }
  return out;
}

