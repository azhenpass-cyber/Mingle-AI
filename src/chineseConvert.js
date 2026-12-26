/**
 * 轻量繁体→简体转换（仅用于变量状态栏 HTML 卡片显示，不改保存原文/其它角色卡）。
 * 覆盖状态栏模板、变量值与常见角色扮演用字；不确定的异体/多音字保持原样。
 */

const PAIRS = '狀状 態态 體体 發发 動动 聲声 傷伤 續续 時时 間间 慾欲 進进 當当 親亲 無无 戀恋 愛爱 階阶 魘魇 尋寻 漸渐 釋释 懷怀 過过 絲丝 質质 帶带 輕轻 隱隐 約约 內内 輪轮 後后 劇剧 痙痉 攣挛 絞绞 緊紧 來来 層层 兒儿 繼继 賴赖 會会 採采 鑽钻 窩窝 裡里 從从 經经 點点 亂乱 連连 絕绝 頂顶 細细 癱瘫 軟软 兩两 顫颤 瘋疯 膩腻 個个 濃浓 滿满 虛虚 徑径 與与 宮宫 識识 氣气 實实 樣样 這这 說说 們们 為为 嗎吗 麼么 還还 沒没 對对 開开 關关 聽听 問问 話话 語语 讓让 給给 長长 遠远 邊边 頭头 臉脸 頸颈 腳脚 膚肤 髮发 紅红 藍蓝 綠绿 黃黄 銀银 褲裤 襪袜 飾饰 妝妆 麗丽 嬌娇 難难 淚泪 樂乐 歡欢 興兴 奮奋 驚惊 嚇吓 緩缓 熱热 涼凉 溫温 燙烫 濕湿 潤润 響响 靜静 講讲 詞词 應应 該该 願愿 馬马 趕赶 離离 門门 廳厅 廚厨 廁厕 櫃柜 屜屉 鏡镜 燈灯 畫画 圖图 機机 電电 視视 腦脑 網网 絡络 訊讯 郵邮 號号 碼码 鍵键 盤盘 螢萤 戲戏 遊游 侶侣 齡龄 歲岁 鐘钟 週周 萬万 億亿 幾几 隻只 條条 張张 塊块 雙双 隊队 組组 團团 夥伙 眾众 國国 鎮镇 樓楼 牆墙 變变 見见 覺觉 現现 誰谁 卻却 雖虽 則则 並并 飛飞 壓压 脫脱 丟丢 撿捡 閉闭 睜睁 記记 憶忆 懼惧 風风 雲云 霧雾 陽阳 陰阴 樹树 葉叶 鳥鸟 魚鱼 貓猫 龍龙 蟲虫';

const MAP = (() => {
  const map = new Map();
  for (const pair of PAIRS.split(/\s+/).filter((item) => item.length === 2)) {
    const [trad, simp] = [...pair];
    map.set(trad, simp);
  }
  return map;
})();

export function toSimplifiedChinese(value) {
  return String(value ?? '').replace(/[一-鿿]/g, (ch) => MAP.get(ch) || ch);
}

function isSkippableString(value) {
  return typeof value === 'string' && (value.startsWith('data:') || value.length > 200000);
}

/** 递归把对象/数组里的文本转为简体（跳过 id/时间戳/dataURL 等非文本字段保持原值）。 */
export function simplifyDeep(value) {
  if (typeof value === 'string') return isSkippableString(value) ? value : toSimplifiedChinese(value);
  if (Array.isArray(value)) return value.map(simplifyDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === 'id' || key === 'createdAt' || key === 'updatedAt' || key === 'avatar' || key === 'avatarFile' || key === 'background') {
        out[key] = item;
        continue;
      }
      out[toSimplifiedChinese(key)] = simplifyDeep(item);
    }
    return out;
  }
  return value;
}

export function simplifyPersona(persona) {
  return persona && typeof persona === 'object' ? simplifyDeep(persona) : persona;
}

export function simplifyWorldBook(book) {
  return book && typeof book === 'object' ? simplifyDeep(book) : book;
}

export function simplifyRegexRule(rule) {
  if (!rule || typeof rule !== 'object') return rule;
  return {
    ...rule,
    name: toSimplifiedChinese(rule.name),
    pattern: toSimplifiedChinese(rule.pattern),
    replacement: toSimplifiedChinese(rule.replacement),
  };
}

export function simplifyRegexRules(rules) {
  return Array.isArray(rules) ? rules.map(simplifyRegexRule) : rules;
}
