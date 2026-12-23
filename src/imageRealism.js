/** 写实工作流识别与写实锁定：写实模型固定输出写实真人摄影，禁止二次元/插画风格。 */

export function isRealisticWorkflow(workflow) {
  if (!workflow) return false;
  const text = `${workflow.name || ''} ${workflow.category || ''} ${workflow.id || ''}`;
  return /写实|真实|摄影|photo|realistic|moss[-_\s]?real/i.test(text);
}

export function applyRealismLock(prompt, negativePrompt, enabled) {
  const originalPrompt = String(prompt || '').trim();
  if (!enabled) return { prompt: originalPrompt, negativePrompt };
  let p = originalPrompt;
  const realismLead = 'photorealistic, realistic photo, real person, natural skin texture';
  // 去掉可能把模型拉向二次元/插画的风格词
  p = p.replace(/\b(anime|cartoon|illustration|manga|cel shading|3d render|2\.5d|semi-realistic|stylized)\b/gi, '')
    .replace(/二次元|动漫|卡通|插画|漫画/g, '')
    .replace(/\s*,\s*,+/g, ', ')
    .replace(/^[\s,，]+|[\s,，]+$/g, '')
    .trim();
  if (!/\bphotorealistic\b/i.test(p)) {
    p = p ? `${realismLead}, ${p}` : realismLead;
  } else if (!/\brealistic photo\b|\breal person\b/i.test(p)) {
    p = p.replace(/^photorealistic\s*[,，]?\s*/i, `${realismLead}, `);
  }
  const existing = (negativePrompt === undefined || negativePrompt === null ? '' : String(negativePrompt))
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const lower = new Set(existing.map((item) => item.toLowerCase()));
  if (!existing.some((item) => /worst quality|low quality|lowres/i.test(item))) {
    existing.unshift('worst quality', 'low quality', 'lowres', 'blurry');
  }
  for (const token of ['anime', 'cartoon', 'illustration', '2d', 'cel shading', 'painting', 'drawing', '3d render', 'doll', 'plastic skin', 'oversmooth']) {
    if (!lower.has(token)) {
      existing.push(token);
      lower.add(token);
    }
  }
  return { prompt: p, negativePrompt: existing.join(', ') };
}

export function buildRealismInstruction(enabled) {
  if (!enabled) return '';
  return '写实固定（最高优先级）：当前工作流是写实模型，prompt 必须以 photorealistic 开头，写成真实真人摄影（real person, natural skin texture, cinematic lighting）；禁止 anime、cartoon、illustration、2D、3D render、doll 等二次元/插画风格词，也不要在 characters/标题里要求二次元画风。';
}
