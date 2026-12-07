/* ═══════════════════════════════════════════════════════
   GLOBAL STATE & CORE UTILS (全局状态与核心工具)
═══════════════════════════════════════════════════════ */
let DB = {
  items: [], categories: [], accounts: [], trash: [], recent: [],
  settings: {
    blockMainland: true, thumbSize: 180, nineCols: '4', nineRatio: '1/1', nineSort: 'video-newest',
    theme: 'auto'
  },
  version: '1.3'
};

/* ═══════════════════════════════════════════════════════
   APP CONFIG (版本与远程更新配置)
═══════════════════════════════════════════════════════ */
const APP_VERSION = '1.7.2';
// ⬇ 填入你的 GitHub 用户名/仓库名，例如 'buku-lhy/cailiao-ku'
const GITHUB_REPO = 'bstbuku-ship-it/Reference-Material-Library';
const TUTORIAL_URL = 'https://bstbuku-ship-it.github.io/Reference-Material-Library-Tutorial/';

// 创作者工作台专属数据隔离池 (workspace.json)
let WS = {
  scripts: [], tasks: [], notes: [], intakes: [], weekly: {},
  order: ['scripts', 'tasks', 'notes', 'intakes', 'weekly'], collapsed: {}
};

let dirHandle = null;
window.blobCache = {}; // 内存 URL 对象缓存池，彻底避免 Base64 代码导致大屏卡顿
window.stripBlobCache = {}; // 详情预览条专用缓存：永远 0.85 压缩小图，不跟图片质量下拉框

// 🆕 v1.5-fix：缓存上限与淘汰。两个缓存各最多保留 300 个 URL，超限时释放最久未用、
// 且当前没有任何 <img> 正在显示的 URL（避免正在看的图被误释放）。
const MAX_BLOB_CACHE = 300;
// 🆕 v1.6.0：批量加载保护——打开画廊／详情时一次性加载一批图，加载完重渲染才显示；
// 加载过程中淘汰会把这批刚加载的图又释放掉（它们的格子还是占位图，不受“正在显示”保护）。
// 加载期间先护住这批图的 id，加载完（重渲染后正在显示的图自有保护）再放开。Map 计引用数，
// 画廊和详情同时在加载同一批图也不会互相提前放开。
const _protectedBlobIds = new Map(); // id -> 引用数
function _protectBlobIds(ids) { ids.forEach(id => _protectedBlobIds.set(id, (_protectedBlobIds.get(id) || 0) + 1)); }
function _unprotectBlobIds(ids) { ids.forEach(id => { const n = (_protectedBlobIds.get(id) || 0) - 1; if (n <= 0) _protectedBlobIds.delete(id); else _protectedBlobIds.set(id, n); }); }
function _collectInUseBlobUrls() {
  try {
    const set = new Set();
    document.querySelectorAll('img').forEach(im => { const src = im.getAttribute('src'); if (src && src.startsWith('blob:')) set.add(src); });
    return set;
  } catch (e) { return new Set(); }
}
function _evictCacheIfNeeded(cache) {
  const keys = Object.keys(cache);
  if (keys.length <= MAX_BLOB_CACHE) return;
  const inUse = _collectInUseBlobUrls();
  let over = keys.length - MAX_BLOB_CACHE;
  for (const k of keys) {
    if (over <= 0) break;
    if (_protectedBlobIds.has(k)) continue; // 正在批量加载、马上要显示的图，不淘汰
    const url = cache[k];
    if (inUse.has(url)) continue;
    try { URL.revokeObjectURL(url); } catch (e) {}
    delete cache[k]; over--;
  }
}
// 🆕 v1.5-fix：展示缓存专用写入。只释放展示缓存自己的旧 URL，绝不碰原图缓存
// （此前 setShotBlob 经 revokeShotBlob 会连带释放原图缓存，见审计 A-01）。
function revokeDisplayBlob(id) {
  if (!id) return;
  const url = window.blobCache[id];
  if (url) { try { URL.revokeObjectURL(url); } catch (e) {} delete window.blobCache[id]; }
}
function setDisplayShotBlob(id, fileOrBlob) {
  revokeDisplayBlob(id);
  window.blobCache[id] = URL.createObjectURL(fileOrBlob);
  _evictCacheIfNeeded(window.blobCache);
  return window.blobCache[id];
}

// 修复：blobCache 内存泄漏治理 —— 统一的 Object URL 释放入口
// 任何"永久性"丢弃某个 shot.id 对应的图片资源时都必须调用，避免 URL.createObjectURL 泄漏内存
function revokeShotBlob(id) {
  if (!id) return;
  const url = window.blobCache[id];
  if (url) { try { URL.revokeObjectURL(url); } catch(e) {} delete window.blobCache[id]; }
  revokeOrigBlob(id); // 🆕 v1.5：原图缓存也要一并释放，避免内存泄漏
  if (window.stripBlobCache && window.stripBlobCache[id]) { try { URL.revokeObjectURL(window.stripBlobCache[id]); } catch(e) {} delete window.stripBlobCache[id]; } // 🆕 v1.6.0：详情预览条缓存也一并释放
}
function revokeItemBlobs(item) {
  if (!item || !item.shots) return;
  item.shots.forEach(s => revokeShotBlob(s.id));
}
// 重新生成某 id 的 Object URL 前，先释放旧的引用，避免同一 id 反复覆盖造成的悬空泄漏
function setShotBlob(id, fileOrBlob) {
  // 🆕 v1.5-fix：只释放展示缓存，不再连带释放原图缓存（见 A-01）。
  // 永久丢弃某张图时请用 revokeShotBlob()（同时释放两边）。
  const url = setDisplayShotBlob(id, fileOrBlob);
  return url;
}

let selectedId = null, currentFilter = { type: 'all' }, currentView = 'lib';
let saveTimer = null;
let editingItemId = null, formTags = [], ctxCatId = null, ctxCardId = null, ctxCardImgId = null;

// 高级交互与画廊多选缓存
let trashSelectedIds = new Set();
let galleryShots = [], galleryIndex = 0, currentNineGridItemId = null, galleryItemId = null;
let nineGridSelectedIds = new Set(), nineLastClickedIdx = -1;
// 🆕 2026-11-30：链接卡片的框选集合，用链接地址做身份（同一素材里链接不重复，
// 删一个链接也不会让其余选中项错位）；和截图的选中互斥，只能二选一。
let nineLinkSelectedUrls = new Set();
let nineCtxCurrentIdx = -1; // 记录右键点击的是九宫格的哪张图
let linkCtxUrl = ''; // 记录右键点击的是画廊里的哪条链接（链接右键菜单用）

// 视觉颜色标签算法分配
const TAG_PALETTE = [
  ['#EAF3DE','#3B6D11'],['#FAEEDA','#854F0B'],['#E6F1FB','#185FA5'],
  ['#FBEAF0','#993556'],['#EEEDFE','#534AB7'],['#E5F8F1','#0D6E4A'],
  ['#FFF3E0','#7C4400'],['#F0F4FF','#2D3F8B']
];
let tagColorMap = {}, tagColorIdx = 0;
function tagColor(t) { if(!tagColorMap[t]) tagColorMap[t] = TAG_PALETTE[tagColorIdx++ % TAG_PALETTE.length]; return tagColorMap[t]; }
function tagHtml(t, q) { const [bg,fc] = tagColor(t); const label = q ? highlightMatch(t, q) : escapeHtml(t); return `<span class="tag" style="background:${bg};color:${fc}">${label}</span>`; }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2,5); }
function sanitizeName(n) { return (n||'未命名').replace(/[\\/:*?"<>|]/g, '_').slice(0, 30); }
// 🆕 v1.7.2 安全修复：文件后缀只保留字母数字、截断 10 字符，不合规用 jpg。
// 后缀可能来自导入备份，带斜杠的后缀拼进 zip 内文件名会形成穿越路径。
function cleanExt(ext) { const e = String(ext || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10); return e || 'jpg'; }
function pad2(n) { return String(n).padStart(2,'0'); }

// 🆕 v1.5-fix：HTML 转义。所有拼进 innerHTML / HTML 属性的用户数据都必须过它，
// 否则标题里的引号会跳出属性、注入 data-act 等属性被 dispatcher 当成 handler 执行。
function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
// 🆕 v1.5-fix：安全 JSON 解析。丢弃 __proto__/constructor/prototype 键，
// 防止外部备份文件借 Object.assign 替换 DB/WS 自身的原型。
function safeJsonParse(text) {
  return JSON.parse(text, (k, v) => (k === '__proto__' || k === 'constructor' || k === 'prototype') ? undefined : v);
}
// 🆕 v1.7.2 安全修复：导入备份/读取数据文件时逐字段清洗。编号只许安全字符
// （不合规重新生成，堵住编号注入页面）；文字强制转字符串并截长；
// 数组字段不是数组就丢弃；链接只留 http/https。原地清洗，保留其他未知字段兼容旧数据。
function _cleanId(v) { return (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)) ? v : uid(); }
function _cleanStr(v, max) { return (typeof v === 'string' ? v : (v == null ? '' : String(v))).slice(0, max); }
function _cleanNum(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
// 🆕 v1.7.2 安全修复（审计 L-03/L-04）：内网/本地地址判断，与 link-thumb.js
// 后台抓封面同一套规则（含尾点域名 localhost. 也算内网）。封面图地址入库前、
// 渲染前都过这道校验，内网地址的封面图丢弃不用，免得渲染卡片时浏览器
// 向内网发图片请求（导入备份里塞内网 thumb 也一样拦）。
function _isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '::' || h.indexOf('::ffff:') === 0 || h.indexOf('fe80:') === 0 || (h.indexOf('fc') === 0 && h.indexOf(':') > 0) || (h.indexOf('fd') === 0 && h.indexOf(':') > 0)) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = +m[1], b = +m[2], c = +m[3];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
  }
  return false;
}
function _isSafeThumbUrl(u) {
  if (typeof u !== 'string' || u.length > 2048 || !/^https?:\/\//i.test(u)) return false;
  try { return !_isPrivateHost(new URL(u).hostname); } catch (e) { return false; }
}
function sanitizeLinkRecord(l) {
  if (!l || typeof l !== 'object') return null;
  const url = _cleanStr(l.url, 2048).trim();
  if (!url || /^(javascript|data|vbscript|file):/i.test(url)) return null;
  l.url = url;
  l.name = _cleanStr(l.name, 200);
  if (l.authorName !== undefined) l.authorName = _cleanStr(l.authorName, 200);
  if (l.thumb !== undefined && !_isSafeThumbUrl(l.thumb)) delete l.thumb;
  if (l.thumbStatus !== undefined && l.thumbStatus !== 'ok' && l.thumbStatus !== 'failed') delete l.thumbStatus;
  if (l.authorStatus !== undefined && l.authorStatus !== 'ok' && l.authorStatus !== 'failed') delete l.authorStatus;
  if (l.thumbFetchedAt !== undefined) l.thumbFetchedAt = _cleanNum(l.thumbFetchedAt);
  if (l.addedAt !== undefined) l.addedAt = _cleanNum(l.addedAt);
  l.thumbBroken = !!l.thumbBroken;
  if (l.thumbBrokenAt !== undefined) l.thumbBrokenAt = _cleanNum(l.thumbBrokenAt);
  if (l.authorFetchedAt !== undefined) l.authorFetchedAt = _cleanNum(l.authorFetchedAt);
  return l;
}
function sanitizeShotRecord(s) {
  if (!s || typeof s !== 'object') return null;
  s.id = _cleanId(s.id);
  s.ext = cleanExt(s.ext);
  if (s.type !== 'reel') delete s.type;
  if (s.url !== undefined) { const u = _cleanStr(s.url, 2048).trim(); if (/^https?:\/\//i.test(u)) s.url = u; else delete s.url; }
  if (s.fileName !== undefined) {
    const base = _cleanStr(s.fileName, 200).split(/[\\/]/).pop();
    if (base && base !== '.' && base !== '..') s.fileName = base.slice(0, 120); else delete s.fileName;
  }
  s.pinned = !!s.pinned;
  if (s.addedAt !== undefined) s.addedAt = _cleanNum(s.addedAt);
  if (s.dataUrl !== undefined && !(typeof s.dataUrl === 'string' && /^data:image\//i.test(s.dataUrl) && s.dataUrl.length <= 20 * 1024 * 1024)) delete s.dataUrl;
  return s;
}
function sanitizeItemRecord(it) {
  if (!it || typeof it !== 'object') return null;
  it.id = _cleanId(it.id);
  it.title = _cleanStr(it.title, 200);
  it.categoryId = _cleanStr(it.categoryId, 64);
  it.tags = Array.isArray(it.tags) ? it.tags.slice(0, 50).map(t => _cleanStr(t, 50)).filter(Boolean) : [];
  it.links = Array.isArray(it.links) ? it.links.slice(0, 500).map(sanitizeLinkRecord).filter(Boolean) : [];
  it.shots = Array.isArray(it.shots) ? it.shots.slice(0, 2000).map(sanitizeShotRecord).filter(Boolean) : [];
  if (it.coverLinkUrl !== undefined) it.coverLinkUrl = _cleanStr(it.coverLinkUrl, 2048);
  if (it.createdAt !== undefined) it.createdAt = _cleanNum(it.createdAt);
  return it;
}
function sanitizeCategoryRecord(c) {
  if (!c || typeof c !== 'object') return null;
  c.id = _cleanId(c.id);
  c.name = _cleanStr(c.name, 100);
  return c;
}
function sanitizeTrashRecord(t) {
  if (!t || typeof t !== 'object') return null;
  t.id = _cleanId(t.id);
  if (t.type === 'item') { if (!sanitizeItemRecord(t.data)) return null; }
  else if (t.type === 'shot') { if (!sanitizeShotRecord(t.data)) return null; }
  else return null;
  t.originalTitle = _cleanStr(t.originalTitle, 200);
  t.deletedAt = _cleanNum(t.deletedAt);
  return t;
}
function sanitizeDatabaseShape() {
  if (Array.isArray(DB.items)) DB.items = DB.items.map(sanitizeItemRecord).filter(Boolean);
  if (Array.isArray(DB.categories)) DB.categories = DB.categories.map(sanitizeCategoryRecord).filter(Boolean);
  if (Array.isArray(DB.trash)) DB.trash = DB.trash.map(sanitizeTrashRecord).filter(Boolean);
}
// 🆕 v1.5-fix：搜索防抖。输入时只重置计时器，停 180ms 后才重渲染网格。
let _searchRenderTimer = null;
function scheduleLibrarySearchRender() {
  clearTimeout(_searchRenderTimer);
  _searchRenderTimer = setTimeout(() => { if (typeof renderLibraryGrid === 'function') renderLibraryGrid(); }, 180);
}
// 搜索框一键清空：有字才显示右端小叉，没字就藏起来
function updateSearchClearBtn() {
  const inp = document.getElementById('search');
  const wrap = document.getElementById('search-wrap');
  const btn = document.getElementById('search-clear');
  if (!inp || !wrap || !btn) return;
  const has = inp.value.trim().length > 0;
  btn.classList.toggle('show', has);
  wrap.classList.toggle('has-text', has);
}
function dateStr8(ts) { const d = new Date(ts||Date.now()); return `${d.getFullYear()}${pad2(d.getMonth()+1)}${pad2(d.getDate())}`; }
// 生成可读的物理文件名：素材名_日期_序号.扩展名（新规则，替代原先纯随机 ID 命名）
function buildShotFileName(item, shot, seq) {
  return `${sanitizeName(item.title)}_${dateStr8(shot.addedAt)}_${pad2(seq)}.${cleanExt(shot.ext)}`;
}
// 兼容旧数据：若 shot 尚未有可读文件名，则回退到旧的 id.ext 命名
function shotFileName(shot) { return shot.fileName || `${shot.id}.${cleanExt(shot.ext)}`; }
// 回收站内文件始终使用 id 命名，避免不同素材间可读文件名重复冲突
function shotTrashFileName(shot) { return `${shot.id}.${cleanExt(shot.ext)}`; }
// 目录/素材/分类命名重复检测
function isDuplicateCategoryName(name, excludeId) {
  const n = name.trim().toLowerCase();
  return DB.categories.some(c => c.id !== excludeId && c.name.trim().toLowerCase() === n);
}
function isDuplicateItemTitle(title, categoryId, excludeId) {
  const t = title.trim().toLowerCase();
  return DB.items.some(it => it.id !== excludeId && it.categoryId === categoryId && (it.title||'').trim().toLowerCase() === t);
}

// 全局微提示气泡
function showToast(msg, type='success', opts) {
  opts = opts || {};
  const severe = opts.severe === true || type === 'error'; // 🆕 v1.3：错误类默认视为严重提示，额外多停留 2 秒
  const duration = 2900 + (severe ? 2000 : 0);
  const c = document.getElementById('toast-container');
  // 🆕 v1.3：同时最多保留 4 条气泡，超出时把最旧的挤掉，避免连续报错时气泡无限堆叠
  const existing = c.querySelectorAll('.toast');
  if (existing.length >= 4) existing[0].remove();
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.innerHTML = `<i class="ti ${type==='error'?'ti-alert-circle':type==='warning'?'ti-alert-triangle':'ti-check'}"></i> ${escapeHtml(msg)}`;
  c.appendChild(t); setTimeout(()=>t.remove(), duration);
}

/* ═══════════════════════════════════════════════════════
   LINK PARSING & CORS HANDLING (外网智能提取解析)
═══════════════════════════════════════════════════════ */
const PLATFORMS = {
  facebook: { key:'FB', fullName:'Facebook', bg:'#DBEAFE', color:'#1E40AF', icon:'ti-brand-facebook' },
  instagram: { key:'IG', fullName:'Instagram', bg:'#FCE7F3', color:'#9D174D', icon:'ti-brand-instagram' },
  youtube: { key:'YT', fullName:'YouTube', bg:'#FEE2E2', color:'#991B1B', icon:'ti-brand-youtube' },
  pinterest: { key:'PIN', fullName:'Pinterest', bg:'#FFE9EB', color:'#E60023', icon:'ti-brand-pinterest' },
  twitter: { key:'X', fullName:'X', bg:'#E5E7EB', color:'#111827', icon:'ti-brand-x' },
  web: { key:'WEB', fullName:'网站', bg:'#F3F4F6', color:'#374151', icon:'ti-link' }
};

// 🆕 2026-12-01：链接显示名——真实作者名（后台从公开页面读到的，存在 l.authorName）
// > 链接地址里带的用户名（l.name，如 instagram.com/用户名/reel/… 的第一节）
// > 平台全名（Instagram / Facebook / YouTube / Pinterest；不知名网站显示域名）。
// 读不到作者名时绝不编一个“关联视频源”之类的假名字；以前存进库里的那几个假名字
// （关联视频源／关联视频／关联原视频）显示时一律按“没读到”处理。
const _LINK_BAD_NAMES = ['关联视频源', '关联视频', '关联原视频'];
// 🆕 2026-12-02：Facebook 公共页面读到的名字经常是乱码；Instagram 则恢复读取作者名。
function _isUnreliableNamePlatform(url) {
  // Facebook 公共页面经常返回乱码/帖子正文，继续只显示平台名；
  // Instagram 在 1.7.0 中大多能正确读取作者名，恢复这条读取链路。
  return detectPlatform(url || '') === PLATFORMS.facebook;
}
function linkDisplayName(l) {
  if (!l) return '';
  if (_isUnreliableNamePlatform(l.url)) return detectPlatform(l.url).fullName; // 老数据里存的乱码名字也一并不显示
  if (l.authorName && _LINK_BAD_NAMES.indexOf(l.authorName) === -1) return l.authorName;
  if (l.name && l.name !== l.url && _LINK_BAD_NAMES.indexOf(l.name) === -1) return l.name;
  const plat = detectPlatform(l.url || '');
  if (plat === PLATFORMS.web) {
    try { const h = new URL(l.url.startsWith('http') ? l.url : 'https://' + l.url).hostname.replace(/^www\./, ''); if (h) return h; } catch (e) {}
    return '网站';
  }
  return plat.fullName || plat.key;
}

// 🆕 v1.7.2：大陆网站黑名单——知名大陆站点约一百来个域名写死在代码里，
 // 另加 .cn／.中国 后缀一律拦截。贴这类链接直接拒绝添加，不抓封面；
 // 库里已有的这类旧链接不删数据，只是同样不再抓封面。
const MAINLAND_DOMAINS = [
  'douyin.com','iesdouyin.com','kuaishou.com','gifshow.com','xiaohongshu.com','xhslink.com',
  'taobao.com','tmall.com','1688.com','alibaba.com','aliyun.com','alipay.com','antgroup.com',
  'jd.com','pinduoduo.com','yangkeduo.com','suning.com','vip.com','dangdang.com','kaola.com',
  'mogujie.com','goofish.com','zhuanzhuan.com','58.com','ganji.com','baixings.com',
  'weibo.com','bilibili.com','b23.tv','zhihu.com','douban.com','jianshu.com','csdn.net',
  'segmentfault.com','oschina.net','gitee.com','yuque.com','shimo.im',
  'baidu.com','sogou.com','so.com','360.com','qq.com','tencent.com','foxmail.com',
  '126.com','163.com','netease.com','yeah.net','iqiyi.com','youku.com','mgtv.com','le.com',
  'pptv.com','huya.com','douyu.com','ximalaya.com','kugou.com','ixigua.com','huoshan.com',
  'pipix.com','pearvideo.com','meipai.com','toutiao.com','bytedance.com','volcengine.com',
  'dingtalk.com','sohu.com','sina.com','ifeng.com','caixin.com','yicai.com','huanqiu.com',
  'ithome.com','xinhuanet.com','cctv.com','meituan.com','ele.me','didichuxing.com','amap.com',
  'ctrip.com','qunar.com','fliggy.com','tuniu.com','ly.com','elong.com','eastmoney.com',
  'xueqiu.com','unionpay.com','zhipin.com','lagou.com','51job.com','zhaopin.com','liepin.com',
  'ke.com','lianjia.com','anjuke.com','fang.com','dongchedi.com','guazi.com','xueersi.com',
  'yuanfudao.com','zuoyebang.com','icourse163.org','mi.com','xiaomi.com','huawei.com',
  'huaweicloud.com','oppo.com','qiniu.com','upyun.com','tiktok.com'
];
function _hostnameOf(s) {
  // 尾点域名（douyin.com.）和不带尾点是同一个主机，去掉尾点再判断，
  // 免得大陆黑名单和平台识别被尾点绕过。
  try { return new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s).hostname.toLowerCase().replace(/\.+$/, ''); }
  catch (e) { return ''; }
}
function isBlockedPlatform(s) {
  const h = _hostnameOf(String(s || '').trim());
  if (!h) return false;
  if (h.endsWith('.cn') || h === 'cn' || h.endsWith('.xn--fiqs8s') || h.endsWith('.中国')) return true;
  return MAINLAND_DOMAINS.some(d => h === d || h.endsWith('.' + d));
}

function detectPlatform(url) {
  if (/facebook\.com|fb\.com|fb\.watch/i.test(url)) return PLATFORMS.facebook;
  if (/instagram\.com/i.test(url)) return PLATFORMS.instagram;
  if (/youtube\.com|youtu\.be/i.test(url)) return PLATFORMS.youtube;
  if (/pinterest\.[a-z.]+|pin\.it/i.test(url)) return PLATFORMS.pinterest;
  if (/(^|\/\/|\.)(x\.com|twitter\.com)(\/|$)/i.test(url)) return PLATFORMS.twitter;
  return PLATFORMS.web;
}

function isVideoLink(url) { 
  // 🆕 2026-12-01：脸书视频地址 facebook.com/.../videos/<编号>/ 和 fb.watch 短链接也认成视频链接
  return /\/(reel|reels|watch|shorts|p)(\/|\?|$)/i.test(url) || /youtu\.be/i.test(url)
    || /(?:facebook|fb)\.com\/(?:[^?#]*\/)?videos\/\d+/i.test(url) || /(?:^|\/\/|\.)fb\.watch(?:\/|$)/i.test(url);
}

function extractNameFromUrl(url) {
  try {
    const u = new URL(url.startsWith('http') ? url : 'https://'+url);
    // YouTube：地址里没有用户名，作者名靠 oEmbed 读，这里不编名字
    if (/youtube\.com|youtu\.be/i.test(u.hostname)) return '';
    if (/(^|\.)fb\.watch$/i.test(u.hostname)) return ''; // 🆕 2026-12-01：fb.watch 短链接第一节是短码、不是用户名
    const parts = u.pathname.split('/').filter(Boolean);
    if(isVideoLink(url)) {
      // instagram.com/用户名/reel/xxx → 第一节就是用户名；p/xxx、watch 这类没有用户名
      if(parts[0] && !['reel','reels','watch','shorts','p','videos'].includes(parts[0])) return parts[0];
      return ''; // 🆕 2026-12-01：没有用户名就留空，不再写“关联视频源”假名字
    }
    return parts.pop() || u.hostname;
  } catch { return ''; }
}

/* ═══════════════════════════════════════════════════════
   FILE SYSTEM ACCESS API (本地物理硬盘文件引擎)
═══════════════════════════════════════════════════════ */
// 利用底层 indexedDB 永久记忆用户授权过的盘符路径
const FsStore = {
  _dbPromise: null,
  async init() {
    // 🆕 v1.5-fix：缓存 IndexedDB 连接，不再每次 get/set 都重新 open；
    // open 出错/被阻塞时返回 null，不再让调用方无限挂起（见 A-11）。
    if (!this._dbPromise) {
      this._dbPromise = new Promise(r => {
        try {
          const req = indexedDB.open('LHY_FS_V3', 1);
          req.onupgradeneeded = e => e.target.result.createObjectStore('kv');
          req.onsuccess = e => r(e.target.result);
          req.onerror = () => r(null);
          req.onblocked = () => r(null);
        } catch (e) { r(null); }
      });
    }
    return this._dbPromise;
  },
  async get(k) { const db = await this.init(); if (!db) return null; return new Promise(r => { const req = db.transaction('kv','readonly').objectStore('kv').get(k); req.onsuccess = e => r(e.target.result); req.onerror = () => r(null); }); },
  async set(k, v) { const db = await this.init(); if (!db) return; return new Promise(r => { try { const tx = db.transaction('kv','readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => r(); tx.onerror = () => r(); } catch (e) { r(); } }); }
};

// 递归穿透读取目标物理文件夹
async function getDirHandleByPath(baseHandle, path, create = false) {
  let curr = baseHandle;
  for (const part of path.split('/').filter(Boolean)) { 
    try { curr = await curr.getDirectoryHandle(part, { create }); } 
    catch (e) { return null; } 
  }
  return curr;
}

// 基于素材名称和ID动态生成物理存储路径
function getItemFolderPath(item) {
  const cat = DB.categories.find(c => c.id === item.categoryId);
  return `素材截图/${sanitizeName(cat ? cat.name : '未分类')}/${sanitizeName(item.title)}_${item.id}`;
}

async function chooseFolder() {
  if (!('showDirectoryPicker' in window)) { showToast('当前浏览器内核过旧，不支持直接读写本地硬盘，请使用电脑端的 Chrome 或 Edge 浏览器', 'error'); return; }
  try {
    dirHandle = await window.showDirectoryPicker({ mode:'readwrite' });
    await FsStore.set('root_dir', dirHandle);
    await setupWorkspace();
    showToast('✅ 成功接管本地硬盘数据目录！', 'success');
  } catch(e) {}
}

async function setupWorkspace() {
  // 静默建立基建目录体系
  await getDirHandleByPath(dirHandle, '素材截图', true);
  await getDirHandleByPath(dirHandle, '已删除（回收站）', true);
  
  const fIcon = document.getElementById('folder-icon');
  if(fIcon) fIcon.className = 'ti ti-folder-check';
  const fText = document.getElementById('folder-status-text');
  if(fText) {
    fText.textContent = dirHandle.name;
    fText.style.color = 'var(--tx)';
  }
  
  const fBanner = document.getElementById('folder-banner');
  if(fBanner) fBanner.style.display = 'none';
  
  const setPath = document.getElementById('set-folder-path');
  if(setPath) setPath.textContent = dirHandle.name;
  
  await loadFromFolder();
  computeAndRenderDiskUsage(); // 🆕 v1.3：连接成功后异步统计一次本地占用空间，不阻塞主流程
  runTrashAutoCleanIfNeeded(); // 🆕 v1.4：按用户在设置里配置的保留天数/体积上限，静默清理过期回收站内容（默认关闭，不影响没开启的人）
  maybeEagerLoadAllImages(); // 🆕 v1.6.0：节省内存关着时，打开插件就把库里所有图片全部加载好；开着时不跑
}

// 🆕 v1.3：递归统计已连接文件夹的总占用空间，GB/MB 自动切换单位（不满 1GB 显示 MB）
function formatBytesAuto(bytes) {
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return gb.toFixed(2) + ' GB';
  const mb = bytes / (1024 ** 2);
  return mb.toFixed(1) + ' MB';
}
async function getDirSizeRecursive(handle, includeThumbs = false) {
  let total = 0;
  for await (const entry of handle.values()) {
    // 🆕 v1.5-fix：默认不统计 .thumbs 缩略图目录（它是原图的派生缓存，计入会重复计费）；
    // 清理记账等需要真实占用时传 includeThumbs=true。
    if (!includeThumbs && entry.kind === 'directory' && entry.name === '.thumbs') continue;
    if (entry.kind === 'file') {
      try { const f = await entry.getFile(); total += f.size; } catch (e) {}
    } else if (entry.kind === 'directory') {
      try { total += await getDirSizeRecursive(entry, includeThumbs); } catch (e) {}
    }
    // 🆕 v1.5-fix：每处理 500 个条目让出一次主线程，避免大库统计时界面长时间卡死。
    _dirSizeYieldCount++;
    if (_dirSizeYieldCount % 500 === 0) await new Promise(r => setTimeout(r, 0));
  }
  return total;
}
let _dirSizeYieldCount = 0;
let _diskUsageComputing = false;
let _diskUsageCache = { bytes: 0, at: 0 };
const DISK_USAGE_CACHE_MS = 5 * 60 * 1000; // 🆕 v1.5-fix：磁盘占用统计缓存 5 分钟，手动刷新可绕过（见 A-08）
async function computeAndRenderDiskUsage(force = false) {
  if (!dirHandle || _diskUsageComputing) return;
  const el = document.getElementById('disk-usage-text');
  if (!force && _diskUsageCache.at && Date.now() - _diskUsageCache.at < DISK_USAGE_CACHE_MS) {
    if (el) el.textContent = formatBytesAuto(_diskUsageCache.bytes);
    return;
  }
  _diskUsageComputing = true;
  if (el) el.textContent = '统计中...';
  try {
    const bytes = await getDirSizeRecursive(dirHandle);
    _diskUsageCache = { bytes, at: Date.now() };
    if (el) el.textContent = formatBytesAuto(bytes);
    maybeSuggestThumbs(bytes); // 🆕 2026-11-26：超过 1GB 且缩略图没开时弹窗建议打开
  } catch (e) {
    if (el) el.textContent = '统计失败';
  } finally {
    _diskUsageComputing = false;
  }
}

// 🆕 2026-11-26：存的资源超过 1GB 时建议打开缩略图（默认关闭）。只在缩略图没开、且用户没点过忽略时弹一次。
const THUMB_SUGGEST_BYTES = 1024 ** 3;
function maybeSuggestThumbs(totalBytes) {
  ensureDefaults();
  if (DB.settings.thumbQuality !== 'orig') return false; // 已经在用缩略图就不用再建议
  if (DB.settings.thumbSuggestDismissed) return false;
  if (!(totalBytes > THUMB_SUGGEST_BYTES)) return false;
  const m = document.getElementById('thumb-suggest-modal');
  if (!m || m.classList.contains('show')) return false;
  m.classList.add('show');
  return true;
}
function enableThumbsFromSuggest() {
  ensureDefaults();
  DB.settings.thumbQuality = 1; // 从“原图”切到 1.0 缩略图
  const q = document.getElementById('set-thumb-quality');
  if (q) q.value = '1';
  clearDisplayBlobCacheOnly();
  refreshVisibleImagesAfterThumbSettingChange();
  scheduleSave();
  const m = document.getElementById('thumb-suggest-modal');
  if (m) m.classList.remove('show');
  showToast('✅ 缩略图已开启', 'success');
}
function dismissThumbSuggest() {
  ensureDefaults();
  DB.settings.thumbSuggestDismissed = true;
  scheduleSave();
  const m = document.getElementById('thumb-suggest-modal');
  if (m) m.classList.remove('show');
}
// 🆕 2026-11-26：下次再提醒——只关这次弹窗，什么都不记；下次打开插件、第一次算占用时超 1GB 还会再弹
function remindThumbSuggestLater() {
  const m = document.getElementById('thumb-suggest-modal');
  if (m) m.classList.remove('show');
}

// 🆕 v1.6.0：节省内存——默认关闭。关着时，打开插件就把库里所有图片全部加载好（包括还没翻到的卡片），
// 随时备用；是原图还是缩略图，看图片质量下拉框选了什么。开着时不预加载：主页封面照常滚动加载，
// 点卡片进详情只加载封面，打开画廊才加载剩下的图片。后台分批跑，不堵界面；切设置会立刻停掉这一轮。
let _eagerLoadToken = 0;
let _memSuggestShownThisSession = false;
async function maybeEagerLoadAllImages() {
  ensureDefaults();
  if (DB.settings.saveMemory) return;
  if (!dirHandle) return;
  const token = ++_eagerLoadToken;
  const t0 = Date.now();
  const jobs = [];
  (DB.items || []).forEach(it => (it.shots || []).forEach(s => { if (s && s.type !== 'reel') jobs.push([it, s]); }));
  if (!jobs.length) return;
  let next = 0;
  const workers = [];
  for (let w = 0; w < Math.min(SHOT_LOAD_CONCURRENCY, jobs.length); w++) {
    workers.push((async () => {
      while (next < jobs.length) {
        if (token !== _eagerLoadToken) return;
        const [it, s] = jobs[next++];
        try { await ensureDisplayBlob(it, s, 'nine'); } catch (e) {}
      }
    })());
  }
  await Promise.all(workers);
  if (token !== _eagerLoadToken) return;
  maybeSuggestMemorySaver(Date.now() - t0, jobs.length);
}
// 🆕 v1.6.0：加载吃力提醒——全量预加载花太久，或内存占用已经很高时，提醒用户打开节省内存或缩略图。
// 只在还有省内存手段没开时弹；一会话只弹一次；点过“不再提醒”就不再弹。
function maybeSuggestMemorySaver(elapsedMs, totalShots) {
  ensureDefaults();
  if (_memSuggestShownThisSession || DB.settings.memSuggestDismissed) return false;
  if (DB.settings.saveMemory) return false;
  let heapRatio = 0;
  try { if (window.performance && performance.memory) heapRatio = performance.memory.usedJSHeapSize / performance.memory.jsHeapSizeLimit; } catch (e) {}
  if (!(elapsedMs > 30000 || heapRatio > 0.85)) return false;
  _memSuggestShownThisSession = true;
  const m = document.getElementById('memory-suggest-modal');
  if (!m || m.classList.contains('show')) return false;
  const thumbBtn = document.getElementById('mem-suggest-thumb-btn');
  if (thumbBtn) thumbBtn.style.display = (DB.settings.thumbQuality === 'orig') ? '' : 'none'; // 已经在用缩略图就只留“打开节省内存”
  m.classList.add('show');
  return true;
}
function enableMemorySaverFromSuggest() {
  ensureDefaults();
  DB.settings.saveMemory = true;
  const el = document.getElementById('set-memory-enabled');
  if (el) el.className = 'switch on';
  _eagerLoadToken++; // 停掉正在跑的全量预加载
  scheduleSave();
  const m = document.getElementById('memory-suggest-modal');
  if (m) m.classList.remove('show');
  showToast('✅ 节省内存已开启', 'success');
}
function enableThumbsFromMemorySuggest() {
  ensureDefaults();
  DB.settings.thumbQuality = 1;
  const q = document.getElementById('set-thumb-quality');
  if (q) q.value = '1';
  clearDisplayBlobCacheOnly();
  refreshVisibleImagesAfterThumbSettingChange();
  scheduleSave();
  const m = document.getElementById('memory-suggest-modal');
  if (m) m.classList.remove('show');
  showToast('✅ 缩略图已开启', 'success');
}
function dismissMemorySuggest() {
  ensureDefaults();
  DB.settings.memSuggestDismissed = true;
  scheduleSave();
  const m = document.getElementById('memory-suggest-modal');
  if (m) m.classList.remove('show');
}
function remindMemorySuggestLater() {
  const m = document.getElementById('memory-suggest-modal');
  if (m) m.classList.remove('show');
}

async function restoreFolderAccess() {
  const handle = await FsStore.get('root_dir');
  if (!handle) { showToast('未找到上次连接过的文件夹记录，请重新选择/连接文件夹', 'warning'); return; }
  try {
    const perm = await handle.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') { dirHandle = handle; await setupWorkspace(); }
    else { showToast('⚠️ 未获得文件夹访问授权，可能是在浏览器弹窗里点了拒绝，请重新点击"恢复连接"并在弹窗中选择允许', 'warning'); }
  } catch(e) {
    showToast('⚠️ 恢复连接失败，请尝试重新点击"选择/连接文件夹"手动连接', 'error');
  }
}

async function loadFromFolder() {
  try {
    const fh = await getDirHandleByPath(dirHandle, '', false);
    if (fh) {
      // 提取核心母库
      const dbFile = await fh.getFileHandle('database.json', { create: false }).catch(()=>null);
      if (dbFile) {
        try {
          DB = Object.assign(DB, safeJsonParse(await (await dbFile.getFile()).text()));
        } catch(parseErr) {
          showToast('❌ 数据文件解析失败：database.json 格式异常或已损坏，素材可能显示不完整，请检查该文件或恢复备份', 'error');
        }
      }
      // 提取独立创作者工作台
      const wsFile = await fh.getFileHandle('workspace.json', { create: false }).catch(()=>null);
      if (wsFile) {
        try {
          WS = Object.assign(WS, safeJsonParse(await (await wsFile.getFile()).text()));
        } catch(parseErr) {
          showToast('❌ 工作台数据文件解析失败：workspace.json 格式异常或已损坏', 'error');
        }
      }
    }
  } catch(e) { showToast('⚠️ 读取本地文件夹时发生异常，部分数据可能未能加载', 'error'); }
  
  // 安全阀保护：结构兼容性防崩溃补全
  if(!DB.accounts) DB.accounts = [];
  if(!DB.recent) DB.recent = [];
  if(!DB.trash || !Array.isArray(DB.trash)) DB.trash = [];
  // 🆕 v1.5-fix：形状兜底。外部文件里的 items/categories 若不是数组，后续渲染会崩溃（见 A-12）。
  if(!Array.isArray(DB.items)) DB.items = [];
  if(!Array.isArray(DB.categories)) DB.categories = [];
  sanitizeDatabaseShape(); // 🆕 v1.7.2：数据文件逐字段清洗，防恶意备份注入/渲染崩溃
  if(!WS.order) WS.order = ['scripts', 'tasks', 'notes', 'intakes', 'weekly'];
  if(!WS.collapsed) WS.collapsed = {};

  await migrateLegacyBase64();
  // 🆕 v1.5：不再开机就预加载全库原图（见上方"图片按需加载引擎"注释），主页/九宫格/回收站各自按需加载
  
  ensureDefaults(); applySettings();

  // 2026-11-26：PIN 锁屏功能已完整删除，直接进入大库界面。
  switchView('lib');
}

// 自动静默任务：清洗老 JSON 里的 Base64 图片残骸并写成硬盘上的真实 JPG
async function migrateLegacyBase64() {
  if (!dirHandle) return;
  let migrated = false;
  for (const item of DB.items) {
    if (!item.shots) continue;
    let itemDir = null;
    for (const shot of item.shots) {
      if (shot.dataUrl && shot.dataUrl.startsWith('data:image')) {
        if (!itemDir) itemDir = await getDirHandleByPath(dirHandle, getItemFolderPath(item), true);
        const match = /^data:(image\/\w+);base64,(.+)$/.exec(shot.dataUrl);
        if (match) {
          shot.ext = match[1].split('/')[1].replace('jpeg', 'jpg');
          // 安全审计 2026-11-26（S-06）：atob 在 try 外面，备份里一段坏 base64 会抛错、中断整个迁移，
          // 坏 dataUrl 还留在库里。解码失败说明这段数据已损坏、无法恢复，直接清掉；写文件失败则保留 dataUrl。
          let bytes = null;
          try { bytes = atob(match[2]); } catch (e) { bytes = null; }
          if (bytes === null) { delete shot.dataUrl; migrated = true; continue; }
          const array = new Uint8Array(bytes.length);
          for (let i=0; i<bytes.length; i++) array[i] = bytes.charCodeAt(i);
          try {
            const fh = await itemDir.getFileHandle(`${shot.id}.${cleanExt(shot.ext)}`, { create: true });
            const w = await fh.createWritable(); await w.write(array); await w.close();
            setShotBlob(shot.id, new Blob([array], { type: match[1] }));
            delete shot.dataUrl; migrated = true;
          } catch(e) {}
        }
      }
    }
  }
  if (migrated) scheduleSave();
}

// 运行时性能优化：提取物理硬盘文件建立高速内存映射网（告别网页卡顿）
// 修复5：文件夹关联自愈 —— 素材改名后如果物理文件夹曾经因为旧版本逻辑未能同步改名，
// 这里按素材 id 后缀（文件夹命名规则固定为 "标题_id"，id 不会变）反向扫描分类目录找回文件夹，
// 找到后立即把物理文件夹改名为当前标题对应的规范路径，此后即可正常直接命中，无需再次扫描
async function findAndHealItemDir(item) {
  if (!dirHandle) return null;
  const cat = DB.categories.find(c => c.id === item.categoryId);
  const catPath = `素材截图/${sanitizeName(cat ? cat.name : '未分类')}`;
  const catDir = await getDirHandleByPath(dirHandle, catPath, false);
  if (!catDir) return null;
  const suffix = `_${item.id}`;
  try {
    for await (const [name, handle] of catDir.entries()) {
      if (handle.kind === 'directory' && name.endsWith(suffix)) {
        const canonicalName = `${sanitizeName(item.title)}_${item.id}`;
        if (name !== canonicalName) {
          const ok = await moveFs(dirHandle, `${catPath}/${name}`, `${catPath}/${canonicalName}`, false);
          if (ok) return await getDirHandleByPath(dirHandle, `${catPath}/${canonicalName}`, false);
        }
        return handle;
      }
    }
  } catch(e) {}
  return null;
}

// ═══════════════════════════════════════════════════════
// 🆕 v1.5：图片按需加载引擎（懒加载 + 可选缩略图），替换掉原来开机就把全库原图读进内存的 preloadImageBlobs()。
// 现在：① 主页卡片只在滚动到视野附近才读封面图；② 打开某个素材夹子（九宫格）时只读它自己的图；
// ③ 回收站只在真正打开回收站视图时才读；④ 开启了"缩略图"设置的话，以上场景读到的都是缩小压缩过的
// 缩略图（会缓存一份到磁盘 .thumbs 子文件夹，下次不用重新生成），原图只在真正需要原图质量的场景
// （放大查看 / 导出 / 复制 / 保存）才现读现解码，不会因为生成缩略图而把原图也一起长期留在内存里。
// ═══════════════════════════════════════════════════════
window.origBlobCache = {}; // 原图 Blob URL 缓存，只在真正需要原图质量时才填充
function revokeOrigBlob(id) {
  if (!id) return;
  const url = window.origBlobCache[id];
  if (url) { try { URL.revokeObjectURL(url); } catch (e) { } delete window.origBlobCache[id]; }
}
function setOrigShotBlob(id, fileOrBlob) {
  revokeOrigBlob(id);
  window.origBlobCache[id] = URL.createObjectURL(fileOrBlob);
  _evictCacheIfNeeded(window.origBlobCache);
  return window.origBlobCache[id];
}

const THUMB_CARD_WIDTH = 220; // 主页卡片缩略图宽度
const THUMB_NINE_WIDTH = 480; // 九宫格缩略图宽度，比卡片宽一截，细节保留更多（"质量高一些"）

async function getItemDirHandleSafe(item) {
  let itemDir = await getDirHandleByPath(dirHandle, getItemFolderPath(item), false);
  if (!itemDir) itemDir = await findAndHealItemDir(item);
  return itemDir;
}
async function getShotFileHandle(dir, shot) {
  try { return await dir.getFileHandle(shotFileName(shot)); }
  catch (e) { try { return await dir.getFileHandle(`${shot.id}.${cleanExt(shot.ext)}`); } catch (e2) { return null; } }
}
async function getTrashDirHandleForEntry(t) {
  if (t.type === 'item') return await getDirHandleByPath(dirHandle, `已删除（回收站）/${sanitizeName(t.data.title)}_${t.data.id}`, false);
  return await getDirHandleByPath(dirHandle, '已删除（回收站）', false);
}
async function getTrashShotFileHandle(dir, shot, isItemType) {
  try { return await dir.getFileHandle(isItemType ? shotFileName(shot) : shotTrashFileName(shot)); }
  catch (e) { try { return await dir.getFileHandle(`${shot.id}.${cleanExt(shot.ext)}`); } catch (e2) { return null; } }
}

// 读原图：放大查看 / 导出 / 复制 / 保存都走这个，保证拿到没压缩过的真实原图
async function ensureOriginalBlob(item, shot) {
  if (!shot || shot.type === 'reel') return null;
  if (window.origBlobCache[shot.id]) return window.origBlobCache[shot.id];
  if (!dirHandle || !item) return null;
  const dir = await getItemDirHandleSafe(item);
  if (!dir) return null;
  const fh = await getShotFileHandle(dir, shot);
  if (!fh) return null;
  return setOrigShotBlob(shot.id, await fh.getFile());
}
async function ensureOriginalBlobTrash(trashEntry, shot) {
  if (!shot || shot.type === 'reel') return null;
  if (window.origBlobCache[shot.id]) return window.origBlobCache[shot.id];
  if (!dirHandle) return null;
  const dir = await getTrashDirHandleForEntry(trashEntry);
  if (!dir) return null;
  const fh = await getTrashShotFileHandle(dir, shot, trashEntry.type === 'item');
  if (!fh) return null;
  return setOrigShotBlob(shot.id, await fh.getFile());
}

// 🆕 v1.5-fix2：把“原图文件 -> JPEG 缩略图 Blob”的生成逻辑抽成独立 helper，
// 主库与回收站共用同一套生成与兜底（见“回收站缩略图”）。
async function makeThumbBlob(srcFile, width, quality) {
  try {
    // 解码期直接降采样，避免先全尺寸解码再缩小造成的内存峰值；
    // 不支持 resize 选项的格式回退到全尺寸解码。
    let bitmap;
    try { bitmap = await createImageBitmap(srcFile, { resizeWidth: width, resizeQuality: 'high' }); }
    catch (e) { bitmap = await createImageBitmap(srcFile); }
    // 小图不放大：目标宽只往小取，避免把小图强行放大存进缩略图。
    const w = Math.max(1, Math.min(width, bitmap.width));
    const h = Math.max(1, Math.round(w * (bitmap.height / bitmap.width)));
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d'); ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close(); // 解码用的位图立刻释放——这是能省内存的关键，不会因为生成缩略图而把原图长期留在内存里
    return await new Promise(res => canvas.toBlob(res, 'image/jpeg', quality));
  } catch (e) {
    return null;
  }
}

// 🆕 v1.6.0：磁盘缩略图可能是写了一半的坏文件（插件中途关掉／写入被打断）：只看文件在不在就
// 直接用，格子就会显示一张解不出来的坏图（放大读原图又能看）。所有缩略图都是 canvas.toBlob
// 生成的 JPEG，一定以 FF D8 开头、以 FF D9 结尾；对不上就当坏文件删掉、重新生成。
async function isValidJpegFile(file) {
  try {
    if (!file || file.size < 100) return false;
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    if (head[0] !== 0xFF || head[1] !== 0xD8) return false;
    const tail = new Uint8Array(await file.slice(file.size - 2).arrayBuffer());
    return tail[0] === 0xFF && tail[1] === 0xD9;
  } catch (e) { return false; }
}

// 生成/读取展示用图片（受"缩略图"设置控制），用于卡片网格、九宫格、封面预览等所有"浏览"场景
async function ensureDisplayBlob(item, shot, kind) {
  if (!shot || shot.type === 'reel') return null;
  if (window.blobCache[shot.id]) return window.blobCache[shot.id];
  ensureDefaults();
  if (!dirHandle || !item) return null;
  const dir = await getItemDirHandleSafe(item);
  if (!dir) return null;
  const srcFh = await getShotFileHandle(dir, shot);
  if (!srcFh) return null;
  const srcFile = await srcFh.getFile();

  // 🆕 v1.6.0：图片质量下拉框——选“原图”直接显示原图（卡片、画廊都一样）；选数字用压缩小图。
  // 详情预览条不走这里（ensureStripBlob，永远 0.85 压缩小图，不跟下拉框）。
  if (DB.settings.thumbQuality === 'orig') {
    // 🆕 v1.5-fix：原图时展示缓存与原图缓存各持一份独立的 Object URL，
    // 绝不共用同一个 URL（此前共用导致切设置后原图缓存指向已释放 URL，见 A-01）。
    setOrigShotBlob(shot.id, srcFile);
    return setDisplayShotBlob(shot.id, srcFile);
  }

  const quality = (typeof DB.settings.thumbQuality === 'number' ? DB.settings.thumbQuality : 1);
  const width = kind === 'nine' ? THUMB_NINE_WIDTH : THUMB_CARD_WIDTH;
  // 🆕 v1.5-fix：缓存名带上源文件的大小与修改时间，源文件在磁盘上被替换后旧缩略图不再被误用（见 A-07）。
  const fingerprint = `${srcFile.size}_${srcFile.lastModified || 0}`;
  const cacheName = `${shot.id}_${kind}_q${Math.round(quality * 100)}_${fingerprint}.jpg`;
  const thumbDir = await getDirHandleByPath(dirHandle, `${getItemFolderPath(item)}/.thumbs`, true);

  // 磁盘上已经缓存过这一档参数的缩略图了，直接读出来用，不用重新生成
  if (thumbDir) {
    try {
      const cachedFh = await thumbDir.getFileHandle(cacheName, { create: false });
      const cachedFile = await cachedFh.getFile();
      if (await isValidJpegFile(cachedFile)) return setShotBlob(shot.id, cachedFile);
      // 缓存文件坏了（写了一半／坏数据）：删掉，往下走重新生成，不让格子一直显示坏图
      try { await thumbDir.removeEntry(cacheName); } catch (e) {}
    } catch (e) { /* 还没生成过，往下走生成流程 */ }
  }

  try {
    const thumbBlob = await makeThumbBlob(srcFile, width, quality);
    if (!thumbBlob) return setShotBlob(shot.id, srcFile); // 生成失败兜底：直接显示原图，不让格子空着
    if (thumbDir) {
      try {
        const w2 = await (await thumbDir.getFileHandle(cacheName, { create: true })).createWritable(); await w2.write(thumbBlob); await w2.close();
        // 清掉同一张图同一场景下的旧指纹缓存，避免 .thumbs 里越攒越多
        try {
          for await (const [n, h2] of thumbDir.entries()) {
            if (h2.kind === 'file' && n.startsWith(`${shot.id}_${kind}_`) && n !== cacheName) await thumbDir.removeEntry(n).catch(() => {});
          }
        } catch (e) {}
      } catch (e) { }
    }
    return setShotBlob(shot.id, thumbBlob);
  } catch (e) {
    return setShotBlob(shot.id, srcFile); // 解码失败兜底（极少数损坏文件）：直接用原图，不因为缩略图失败导致图片完全不显示
  }
}

async function ensureDisplayBlobTrash(trashEntry, shot) {
  // 🆕 v1.5-fix2：回收站封面也走缩略图缓存（此前直接读原图）。回收站条目尚未真正
  // 物理删除，封面必须可见；缩略图存在该条目自己的文件夹（item 型）或回收站根目录
  // （shot 型）下的 .thumbs/ 里，恢复/彻底删除时随条目一起处理。
  if (!shot || shot.type === 'reel') return null;
  if (window.blobCache[shot.id]) return window.blobCache[shot.id];
  ensureDefaults();
  if (!dirHandle) return null;
  const dir = await getTrashDirHandleForEntry(trashEntry);
  if (!dir) return null;
  const fh = await getTrashShotFileHandle(dir, shot, trashEntry.type === 'item');
  if (!fh) return null;
  const srcFile = await fh.getFile();

  if (DB.settings.thumbQuality === 'orig') {
    // 与主库一致：展示缓存与原图缓存各持一份独立 URL，绝不共用（见 A-01）。
    setOrigShotBlob(shot.id, srcFile);
    return setDisplayShotBlob(shot.id, srcFile);
  }

  const quality = (typeof DB.settings.thumbQuality === 'number' ? DB.settings.thumbQuality : 1);
  const width = THUMB_CARD_WIDTH;
  const fingerprint = `${srcFile.size}_${srcFile.lastModified || 0}`;
  const cacheName = `${shot.id}_card_q${Math.round(quality * 100)}_${fingerprint}.jpg`;
  const folderPath = trashEntry.type === 'item'
    ? `已删除（回收站）/${sanitizeName(trashEntry.data.title)}_${trashEntry.data.id}`
    : '已删除（回收站）';
  const thumbDir = await getDirHandleByPath(dirHandle, `${folderPath}/.thumbs`, true);

  if (thumbDir) {
    try {
      const cachedFh = await thumbDir.getFileHandle(cacheName, { create: false });
      const cachedFile = await cachedFh.getFile();
      if (await isValidJpegFile(cachedFile)) return setShotBlob(shot.id, cachedFile);
      // 缓存文件坏了（写了一半／坏数据）：删掉，往下走重新生成，不让回收站封面一直显示坏图
      try { await thumbDir.removeEntry(cacheName); } catch (e) {}
    } catch (e) { /* 还没生成过，往下走生成流程 */ }
  }

  try {
    const thumbBlob = await makeThumbBlob(srcFile, width, quality);
    if (!thumbBlob) return setShotBlob(shot.id, srcFile);
    if (thumbDir) {
      try {
        const w2 = await (await thumbDir.getFileHandle(cacheName, { create: true })).createWritable(); await w2.write(thumbBlob); await w2.close();
        try {
          for await (const [n, h2] of thumbDir.entries()) {
            if (h2.kind === 'file' && n.startsWith(`${shot.id}_card_`) && n !== cacheName) await thumbDir.removeEntry(n).catch(() => {});
          }
        } catch (e) {}
      } catch (e) { }
    }
    return setShotBlob(shot.id, thumbBlob);
  } catch (e) {
    return setShotBlob(shot.id, srcFile);
  }
}

// 主页卡片懒加载：只加载"封面图"（首选 pinned，否则第一张非动图），滚动到视野附近才触发
function getItemCoverShot(item) {
  return (item.shots || []).find(s => s.pinned && s.type !== 'reel') || (item.shots || []).find(s => s.type !== 'reel');
}
async function ensureCardCoverLoaded(item) {
  const shot = getItemCoverShot(item);
  if (!shot) return null;
  return await ensureDisplayBlob(item, shot, 'card');
}

// 打开某个素材夹子（九宫格）/ 详情面板时，把它自己的图一次性加载好
const SHOT_LOAD_CONCURRENCY = 4; // 🆕 v1.5-fix：九宫格打开时最多 4 路并发读盘解码，避免 200 张图同时全开（见 A-06）
async function ensureItemDisplayBlobsLoaded(item, kind) {
  if (!item || !item.shots) return;
  const shots = item.shots.filter(s => s.type !== 'reel');
  // 加载期间护住这批图，不让缓存淘汰把刚加载好的前面几张又释放掉（见 _protectedBlobIds）
  const ids = shots.map(s => s.id);
  _protectBlobIds(ids);
  try {
    let next = 0;
    const workers = [];
    for (let w = 0; w < Math.min(SHOT_LOAD_CONCURRENCY, shots.length); w++) {
      workers.push((async () => {
        while (next < shots.length) {
          const s = shots[next++];
          try { await ensureDisplayBlob(item, s, kind); } catch (e) {}
        }
      })());
    }
    await Promise.all(workers);
  } finally {
    _unprotectBlobIds(ids);
  }
}

// 🆕 v1.6.0：详情预览条（shots-grid）专用加载——永远 0.85 压缩小图，不跟图片质量下拉框，
// 也不跟节省内存开关；不管用户怎么选都一次性全部加载好。那个位置显示的图片本身就很小，
// 不需要原图；用户点开缩略图才是原图（大图查看走原图）。
// 用独立的 stripBlobCache，不进 blobCache，否则 0.85 会抢占画廊／卡片按下拉框加载的图。
function revokeStripBlob(id) {
  if (!id || !window.stripBlobCache) return;
  const url = window.stripBlobCache[id];
  if (url) { try { URL.revokeObjectURL(url); } catch (e) {} delete window.stripBlobCache[id]; }
}
function setStripShotBlob(id, fileOrBlob) {
  revokeStripBlob(id);
  window.stripBlobCache[id] = URL.createObjectURL(fileOrBlob);
  _evictCacheIfNeeded(window.stripBlobCache);
  return window.stripBlobCache[id];
}
async function ensureStripBlob(item, shot) {
  if (!shot || shot.type === 'reel') return null;
  if (window.stripBlobCache[shot.id]) return window.stripBlobCache[shot.id];
  ensureDefaults();
  if (!dirHandle || !item) return null;
  const dir = await getItemDirHandleSafe(item);
  if (!dir) return null;
  const srcFh = await getShotFileHandle(dir, shot);
  if (!srcFh) return null;
  const srcFile = await srcFh.getFile();
  const cacheName = `${shot.id}_strip_q85_${srcFile.size}_${srcFile.lastModified || 0}.jpg`;
  const thumbDir = await getDirHandleByPath(dirHandle, `${getItemFolderPath(item)}/.thumbs`, true);
  if (thumbDir) {
    try {
      const cachedFh = await thumbDir.getFileHandle(cacheName, { create: false });
      const cachedFile = await cachedFh.getFile();
      if (await isValidJpegFile(cachedFile)) return setStripShotBlob(shot.id, cachedFile);
      // 缓存文件坏了（写了一半／坏数据）：删掉，往下走重新生成，不让详情预览条一直显示坏图
      try { await thumbDir.removeEntry(cacheName); } catch (e) {}
    } catch (e) { /* 还没生成过，往下走生成流程 */ }
  }
  try {
    const thumbBlob = await makeThumbBlob(srcFile, THUMB_NINE_WIDTH, 0.85);
    if (!thumbBlob) return setStripShotBlob(shot.id, srcFile);
    if (thumbDir) {
      try {
        const w2 = await (await thumbDir.getFileHandle(cacheName, { create: true })).createWritable(); await w2.write(thumbBlob); await w2.close();
        try {
          for await (const [n, h2] of thumbDir.entries()) {
            if (h2.kind === 'file' && n.startsWith(`${shot.id}_strip_`) && n !== cacheName) await thumbDir.removeEntry(n).catch(() => {});
          }
        } catch (e) {}
      } catch (e) { }
    }
    return setStripShotBlob(shot.id, thumbBlob);
  } catch (e) {
    return setStripShotBlob(shot.id, srcFile);
  }
}
async function ensureItemStripBlobsLoaded(item) {
  if (!item || !item.shots) return;
  const shots = item.shots.filter(s => s.type !== 'reel');
  // 加载期间护住这批图，不让缓存淘汰把刚加载好的前面几张又释放掉（见 _protectedBlobIds）
  const ids = shots.map(s => s.id);
  _protectBlobIds(ids);
  try {
    let next = 0;
    const workers = [];
    for (let w = 0; w < Math.min(SHOT_LOAD_CONCURRENCY, shots.length); w++) {
      workers.push((async () => {
        while (next < shots.length) {
          const s = shots[next++];
          try { await ensureStripBlob(item, s); } catch (e) {}
        }
      })());
    }
    await Promise.all(workers);
  } finally {
    _unprotectBlobIds(ids);
  }
}


// 修复11：写入并发锁 —— 防止两次异步硬盘写入交叉执行导致"后写覆盖新数据"的竞态问题
// 原则：不阻塞用户操作/UI，只是把写入请求串行化排队，用户完全无感知
let isSaving = false;
let savePending = false;

// 核心主宰：将变更后的虚拟态数据写入硬盘固化
async function saveToFolder() {
  if (isSaving) { savePending = true; return; } // 已有写入在进行中，标记"待再次保存"后直接返回，不产生并发
  isSaving = true;
  try {
    await _doSaveToFolder();
  } finally {
    isSaving = false;
    if (savePending) { savePending = false; saveToFolder(); } // 写入期间又有新变更，自动补一次保存，确保最终一致
  }
}

// 🆕 v1.5-fix：上次成功写盘的文本。内容无变化时跳过写盘，避免每次操作都全量重写两个文件（见 A-08）。
let _lastSavedDbText = null, _lastSavedWsText = null;
async function _doSaveToFolder() {
  // 🆕 v1.5-fix：一次 JSON.stringify + replacer 剥离 dataUrl，不再做两次全量深拷贝
  // （深拷贝只是为了删 dataUrl，replacer 同样效果且不污染内存中的 DB）。
  const stripDataUrl = (k, v) => (k === 'dataUrl' ? undefined : v);
  const dbText = JSON.stringify(DB, stripDataUrl, 2);
  const wsText = JSON.stringify(WS, null, 2);

  if (dirHandle) {
    if (dbText === _lastSavedDbText && wsText === _lastSavedWsText) {
      const st0 = document.getElementById('save-status');
      if (st0) st0.innerHTML = '<i class="ti ti-check"></i> 硬盘同步完成';
      return;
    }
    try {
      const fhDB = await dirHandle.getFileHandle('database.json', { create: true });
      const wDB = await fhDB.createWritable(); await wDB.write(dbText); await wDB.close();

      const fhWS = await dirHandle.getFileHandle('workspace.json', { create: true });
      const wWS = await fhWS.createWritable(); await wWS.write(wsText); await wWS.close();

      _lastSavedDbText = dbText; _lastSavedWsText = wsText;
      const st = document.getElementById('save-status');
      if(st) st.innerHTML = '<i class="ti ti-check"></i> 硬盘同步完成';
      return;
    } catch(e) {
      const st = document.getElementById('save-status');
      if(st) st.innerHTML = '<i class="ti ti-alert-circle"></i> 硬盘写入遇阻';
    }
  }

  // 防御性保底机制（加 try/catch，避免 localStorage 配额超限时无声崩溃）
  if (dbText === _lastSavedDbText && wsText === _lastSavedWsText) return;
  try {
    localStorage.setItem('lhy_v1_db', dbText);
    localStorage.setItem('lhy_v1_ws', wsText);
    _lastSavedDbText = dbText; _lastSavedWsText = wsText;
    const st = document.getElementById('save-status');
    if(st) st.innerHTML = '<i class="ti ti-check"></i> 网页沙盒缓存中';
  } catch(e) {
    const st = document.getElementById('save-status');
    if(st) st.innerHTML = '<i class="ti ti-alert-circle"></i> 沙盒缓存容量已满';
    showToast('⚠️ 网页临时存储容量已满，建议尽快连接本地文件夹进行物理保存', 'error');
  }
}

function scheduleSave() {
  const st = document.getElementById('save-status');
  if(st) st.innerHTML = '<i class="ti ti-loader-2" style="animation:spin 1s linear infinite"></i> 同步深层存储...';
  clearTimeout(saveTimer); saveTimer = setTimeout(saveToFolder, 800);
}

// 物理引擎：文件搬运工 (用于目录重命名及移入/移出回收站)
// 🆕 v1.5-fix：递归复制目录（含子目录，如 .thumbs），此前只复制顶层文件，
// 改名/进回收站/恢复时会把子目录丢掉（见 A-07）。
async function copyDirRecursive(srcHandle, destHandle) {
  for await (const [n, h] of srcHandle.entries()) {
    if (h.kind === 'file') {
      const w = await (await destHandle.getFileHandle(n, { create: true })).createWritable();
      await w.write(await h.getFile()); await w.close();
    } else if (h.kind === 'directory') {
      await copyDirRecursive(h, await destHandle.getDirectoryHandle(n, { create: true }));
    }
  }
}
async function moveFs(base, srcPath, destPath, isFile = false) {
  const sParts = srcPath.split('/'); const sName = sParts.pop();
  const sDir = await getDirHandleByPath(base, sParts.join('/'), false); if (!sDir) return false;
  const dParts = destPath.split('/'); const dName = dParts.pop();
  const dDir = await getDirHandleByPath(base, dParts.join('/'), true); if (!dDir) return false;
  
  try {
    if (isFile) {
      const w = await (await dDir.getFileHandle(dName, { create: true })).createWritable();
      await w.write(await (await sDir.getFileHandle(sName)).getFile()); await w.close();
      await sDir.removeEntry(sName);
    } else {
      const srcHandle = await sDir.getDirectoryHandle(sName);
      // 【严重bug修复】必须先在目标父目录下创建一个和 dName 同名的子目录，再把文件写进这个子目录里——
      // 之前的写法漏掉了这一步，文件被直接摊平写进了父目录（比如分类目录本身），导致改名后所有图片"找不到"。
      const destHandle = await dDir.getDirectoryHandle(dName, { create: true });
      await copyDirRecursive(srcHandle, destHandle);
      await sDir.removeEntry(sName, { recursive: true }).catch(() => { });
    }
    return true;
  } catch (e) { return false; }
}


function ensureDefaults() {
  // 2026-11-26：分享与画布功能已彻底删除。旧版本升级上来时，把残留的分享记录、密钥、画布项目清掉，下次保存就不再写回（分享从没往本地写过文件，只有数据库里的记录）。
  let _cleanedLegacy = false;
  if (DB.shareHistory) { delete DB.shareHistory; _cleanedLegacy = true; }
  if (DB.settings && (DB.settings.shareApiKey || DB.settings.shareDeviceId)) { delete DB.settings.shareApiKey; delete DB.settings.shareDeviceId; _cleanedLegacy = true; }
  if (DB.canvasProjects) { delete DB.canvasProjects; _cleanedLegacy = true; }
  if (DB.canvasTemplates) { delete DB.canvasTemplates; _cleanedLegacy = true; }
  // 2026-11-26：PIN 锁屏功能已完整删除。旧版本升级上来时，把残留的 PIN 也清掉，下次保存就不再写回。
  if (DB.settings && DB.settings.pin !== undefined) { delete DB.settings.pin; _cleanedLegacy = true; }
  if (_cleanedLegacy) scheduleSave();
  if(document.getElementById('logo-ver')) document.getElementById('logo-ver').textContent = 'v ' + APP_VERSION; // 版本号统一从 APP_VERSION 动态同步，避免手改遗漏
  document.title = '素材参考库 v' + APP_VERSION; // 🆕 v1.3：标签页标题也一并同步，此前一直是写死的 v1.2
  if (!DB.settings) DB.settings = {};
  if (!DB.compareHistory) DB.compareHistory = []; // 兼容旧数据字段（对比模式功能已下线，此处仅防止旧存档报错）
  if (DB.settings.blockMainland === undefined) DB.settings.blockMainland = true;
  if (!DB.settings.thumbSize) DB.settings.thumbSize = 180;
  if (!DB.settings.nineCols) DB.settings.nineCols = '4';
  if (!DB.settings.nineSort) DB.settings.nineSort = 'video-newest';
  if (!DB.settings.nineRatio) DB.settings.nineRatio = '1/1';
  if (!DB.settings.theme) DB.settings.theme = 'auto';
  if (!DB.settings.sortMode) DB.settings.sortMode = 'default';
  if (!Array.isArray(DB.settings.searchHistory)) DB.settings.searchHistory = []; // 🆕 v1.3：搜索框最近记录（最多保留 3 条）
  if (!DB.settings.trashAutoClean) DB.settings.trashAutoClean = { enabled: false, days: 30, sizeMB: 0 }; // 🆕 v1.4：回收站自动清理，默认关闭
  if (DB.settings.thumbEnabled === false) DB.settings.thumbQuality = 'orig'; // 以前开关关着（默认）→ 原图
  if (DB.settings.thumbQuality === undefined) DB.settings.thumbQuality = (DB.settings.thumbEnabled === true) ? 1 : 'orig'; // 以前开着 → 1.0；全新安装 → 原图
  if (DB.settings.thumbEnabled !== undefined) delete DB.settings.thumbEnabled; // 旧开关字段不再使用
  if (DB.settings.saveMemory === undefined) DB.settings.saveMemory = false; // 🆕 v1.6.0：节省内存默认关闭，打开插件就把所有图片全部加载好
  if (DB.settings.memSuggestDismissed === undefined) DB.settings.memSuggestDismissed = false; // 加载吃力提醒：点过“不再提醒”就不再弹
  if (DB.settings.skippedUpdateVersion === undefined) DB.settings.skippedUpdateVersion = ''; // 🆕 v1.5-fix：用户点“暂时忽略”的版本号，见 A-09
  const sortLbl = document.getElementById('sort-btn-label'); if (sortLbl) sortLbl.textContent = SORT_LABELS[DB.settings.sortMode] || '排序方式';
}

// 应用全局系统参数
function applySettings() {
  document.documentElement.style.setProperty('--thumb-min', (DB.settings.thumbSize || 180) + 'px');
  let tTheme = DB.settings.theme;
  if (tTheme === 'auto') tTheme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.body.className = tTheme;
  document.querySelectorAll('.thm-btn').forEach(b => b.classList.remove('active'));
  if (document.getElementById('thm-' + DB.settings.theme)) document.getElementById('thm-' + DB.settings.theme).classList.add('active');
}

function updateSetting(key, val) {
  ensureDefaults(); DB.settings[key] = val;
  applySettings();
  scheduleSave();
}

// 🆕 2026-11-30：画廊排版（列数／裁切比例）有两处入口——画廊工具栏和设置 → 外观主题，
// 改任意一处都要把另一处的值同步过来，不然两边显示的不一样。
function syncNineLayoutControls() {
  if (document.getElementById('nine-col-quick')) document.getElementById('nine-col-quick').value = DB.settings.nineCols;
  if (document.getElementById('nine-sort-quick')) document.getElementById('nine-sort-quick').value = DB.settings.nineSort || 'video-newest';
  if (document.getElementById('nine-sort-quick')) document.getElementById('nine-sort-quick').value = DB.settings.nineSort || 'video-newest';
  if (document.getElementById('nine-rat-quick')) document.getElementById('nine-rat-quick').value = DB.settings.nineRatio;
  if (document.getElementById('set-nine-cols')) document.getElementById('set-nine-cols').value = DB.settings.nineCols;
  if (document.getElementById('set-nine-ratio')) document.getElementById('set-nine-ratio').value = DB.settings.nineRatio;
}

function toggleSetting(key) {
  ensureDefaults(); DB.settings[key] = !DB.settings[key];
  if (key === 'blockMainland') {
    const el = document.getElementById('set-block-mainland');
    if (el) el.className = DB.settings[key] ? 'switch on' : 'switch';
  }
  scheduleSave(); showToast(DB.settings[key] ? '规则已开启生效' : '规则已关闭拦截', 'success');
}

function setTheme(mode) { updateSetting('theme', mode); }

// 🆕 v1.5：缩略图设置。改设置后清空当前内存里的展示缓存，让当前看到的画面立刻按新设置刷新
// （不影响 origBlobCache 原图缓存，那份和缩略图设置无关，不用跟着清）。
function clearDisplayBlobCacheOnly() {
  // 🆕 v1.5-fix：释放展示缓存时，若某个原图缓存项存的是同一个 URL（缩略图关闭时的
  // 旧别名写法），必须一并删键，否则原图缓存会指向已释放的 URL（见 A-01）。
  // 新的缩略图关闭分支不再产生别名，这里是给旧会话状态的兜底。
  const revoked = new Set();
  Object.keys(window.blobCache).forEach(id => {
    revoked.add(window.blobCache[id]);
    try { URL.revokeObjectURL(window.blobCache[id]); } catch (e) { }
    delete window.blobCache[id];
  });
  Object.keys(window.origBlobCache).forEach(id => {
    if (revoked.has(window.origBlobCache[id])) delete window.origBlobCache[id];
  });
}

function refreshVisibleImagesAfterThumbSettingChange() {
  if (currentView === 'lib') renderLibraryGrid();
  const nineModal = document.getElementById('nine-grid-modal');
  if (nineModal && nineModal.classList.contains('show') && currentNineGridItemId) {
    const item = DB.items.find(i => i.id === currentNineGridItemId);
    if (item) { renderNineGrid(); ensureItemDisplayBlobsLoaded(item, 'nine').then(() => renderNineGrid()); }
  }
  renderDetailPanel();
}
function toggleSaveMemory() {
  ensureDefaults();
  DB.settings.saveMemory = !DB.settings.saveMemory;
  const el = document.getElementById('set-memory-enabled');
  if (el) el.className = DB.settings.saveMemory ? 'switch on' : 'switch';
  if (DB.settings.saveMemory) {
    _eagerLoadToken++; // 打开省内存：正在跑的全量预加载立刻停
  } else {
    maybeEagerLoadAllImages(); // 关掉省内存：补一次全量预加载，全部图片一次加载好
  }
  scheduleSave();
  showToast(DB.settings.saveMemory ? '✅ 节省内存已开启：详情只加载封面，打开画廊才加载剩下的图片' : '节省内存已关闭：打开插件就把所有图片全部加载好', 'success');
}
function setThumbQuality(v) {
  ensureDefaults();
  DB.settings.thumbQuality = (v === 'orig') ? 'orig' : (parseFloat(v) || 1);
  clearDisplayBlobCacheOnly();
  refreshVisibleImagesAfterThumbSettingChange();
  scheduleSave();
}

// 🆕 v1.4：回收站自动清理设置
function toggleTrashAutoClean() {
  ensureDefaults();
  if (!DB.settings.trashAutoClean) DB.settings.trashAutoClean = { enabled: false, days: 30, sizeMB: 0 };
  DB.settings.trashAutoClean.enabled = !DB.settings.trashAutoClean.enabled;
  const el = document.getElementById('set-trash-clean-enabled');
  if (el) el.className = DB.settings.trashAutoClean.enabled ? 'switch on' : 'switch';
  updateTrashCleanSubRowsUI();
  scheduleSave();
  showToast(DB.settings.trashAutoClean.enabled ? '✅ 回收站自动清理已开启（下次连接文件夹时生效）' : '回收站自动清理已关闭', 'success');
}
function setTrashCleanDays(v) { ensureDefaults(); DB.settings.trashAutoClean.days = parseInt(v, 10) || 0; scheduleSave(); }
function setTrashCleanSize(v) { ensureDefaults(); DB.settings.trashAutoClean.sizeMB = parseInt(v, 10) || 0; scheduleSave(); }
function updateTrashCleanSubRowsUI() {
  const on = DB.settings.trashAutoClean && DB.settings.trashAutoClean.enabled;
  ['trash-clean-sub-row', 'trash-clean-sub-row2'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.style.opacity = on ? '1' : '.45'; el.style.pointerEvents = on ? 'auto' : 'none'; }
  });
}

function openSettings() {
  ensureDefaults();
  const sbm = document.getElementById('set-block-mainland'); 
  if (sbm) sbm.className = DB.settings.blockMainland ? 'switch on' : 'switch';
  
  syncSettingsThemeSeg();
  let _ver = APP_VERSION;
  try { if (window.chrome && chrome.runtime && chrome.runtime.getManifest) _ver = chrome.runtime.getManifest().version; } catch (e) {}
  if (document.getElementById('set-about-ver')) document.getElementById('set-about-ver').textContent = 'v' + _ver;
  switchSettingsTab('theme');
  if (dirHandle && document.getElementById('set-folder-path')) document.getElementById('set-folder-path').textContent = dirHandle.name;
  
  if (document.getElementById('set-thumb-quality')) document.getElementById('set-thumb-quality').value = String(DB.settings.thumbQuality);
  if (document.getElementById('set-memory-enabled')) document.getElementById('set-memory-enabled').className = DB.settings.saveMemory ? 'switch on' : 'switch';
  syncNineLayoutControls(); // 🆕 2026-11-30：设置 → 外观主题里的画廊排版列数／裁切比例
  
  const tac = DB.settings.trashAutoClean || { enabled: false, days: 30, sizeMB: 0 };
  if (document.getElementById('set-trash-clean-enabled')) document.getElementById('set-trash-clean-enabled').className = tac.enabled ? 'switch on' : 'switch';
  if (document.getElementById('set-trash-clean-days')) document.getElementById('set-trash-clean-days').value = String(tac.days);
  if (document.getElementById('set-trash-clean-size')) document.getElementById('set-trash-clean-size').value = String(tac.sizeMB);
  updateTrashCleanSubRowsUI();
  
  if(document.getElementById('settings-modal')) document.getElementById('settings-modal').classList.add('show');
}
function closeSettings() { if(document.getElementById('settings-modal')) document.getElementById('settings-modal').classList.remove('show'); }

// 🆕 v1.6.0：设置 → 关于 → 更新日志——单独弹窗，叠在设置上面，关了回到设置（分层由 MutationObserver 自动处理）。
function openChangelogModal() { const m = document.getElementById('changelog-modal'); if (m) { m.style.zIndex = '1020'; m.classList.add('show'); const b = m.querySelector('.modal-body'); if (b) b.scrollTop = 0; } }
// 🆕 v1.7.2：设置 → 版本与更新 → 使用教程，点开在线图文教程（新标签页）。
function openTutorial() { openExternalLink(TUTORIAL_URL); }
function closeChangelogModal() { const m = document.getElementById('changelog-modal'); if (m) m.classList.remove('show'); }

// 2026-11-27：弹窗分层——后弹出的弹窗按打开顺序叠在上面（z-index 递增），下面的弹窗保留显示，
// 只被上层更浅的遮罩盖住变灰；关掉上层后自动回到下层，不用重开设置。
// 用 MutationObserver 跟住所有 .modal-overlay 的 show 变化，任何弹窗都自动分层，不用改各处调用。
const __modalShowOrder = [];
let __modalSyncing = false; // 🆕 2026-12-01：分层计算里改 class 会再触发 Observer，加一道重入锁，不让它自己调自己
function __syncModalLayers() {
  if (__modalSyncing) return;
  __modalSyncing = true;
  try {
  for (let i = __modalShowOrder.length - 1; i >= 0; i--) {
    if (!__modalShowOrder[i].classList.contains('show')) __modalShowOrder.splice(i, 1);
  }
  document.querySelectorAll('.modal-overlay.show').forEach(el => { if (!__modalShowOrder.includes(el)) __modalShowOrder.push(el); });
  __modalShowOrder.forEach((el, i) => { el.style.zIndex = String(1000 + i * 10); el.classList.toggle('modal-child', i > 0); });
  } finally { __modalSyncing = false; }
}
if (typeof MutationObserver !== 'undefined') {
  const __modalObserver = new MutationObserver(muts => { if (muts.some(m => m.attributeName === 'class')) __syncModalLayers(); });
  document.querySelectorAll('.modal-overlay').forEach(el => __modalObserver.observe(el, { attributes: true, attributeFilter: ['class'] }));
  __syncModalLayers();
}

// 🆕 2026-11-26：设置左侧导航——点导航换一页
function switchSettingsTab(tab) {
  document.querySelectorAll('#settings-modal .set-nav-item').forEach(el => el.classList.toggle('active', el.dataset.tab === tab));
  document.querySelectorAll('#settings-modal .set-panel').forEach(el => el.classList.toggle('active', el.id === 'set-panel-' + tab));
}

// 🆕 2026-11-26：设置里主题分段选择（浅色/深色/跟随系统），和旧下拉框同一个值
function setThemeModeSeg(mode) {
  if (mode !== 'light' && mode !== 'dark' && mode !== 'auto') return;
  setTheme(mode);
  syncSettingsThemeSeg();
}
function syncSettingsThemeSeg() {
  document.querySelectorAll('#settings-modal .set-seg-btn').forEach(el => el.classList.toggle('active', el.dataset.mode === DB.settings.theme));
}

// UI 统一卡片图片渲染代理组件
function getShotSrc(shot) { return window.blobCache[shot.id] || shot.dataUrl || ''; }
function getShotImgHtml(shot, styleStr="width:100%;height:100%;object-fit:cover; pointer-events:none;") {
  if (shot.type === 'reel') {
    const ytMatch = shot.url && shot.url.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([^"&?\/\s]{11})/);
    if (ytMatch) {
      return `<div style="position:relative;width:100%;height:100%;"><img src="https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg" style="${styleStr}"><div class="reel-preview-wrap"><i class="ti ti-brand-youtube" style="color:#ef4444"></i></div></div>`;
    }
    return `<div style="position:relative;width:100%;height:100%;background:linear-gradient(135deg,var(--s3),var(--s1));"><div class="reel-preview-wrap"><i class="ti ti-player-play-filled" style="color:var(--tx)"></i></div></div>`;
  }
  const src = window.blobCache[shot.id] || (window.stripBlobCache && window.stripBlobCache[shot.id]) || shot.dataUrl;
  // 安全审计 2026-11-26（S-01）：src 直接拼进 <img src="...">，导入的备份文件可借 dataUrl 里的引号跳出属性注入脚本。
  // 只放行本地 blob: 与 data:image:，其余一律不渲染；再转义一次做纵深防御。
  if (src) {
    if (!/^(blob:|data:image\/)/i.test(src)) return `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:32px;color:var(--txm);background:var(--s3);${styleStr}"><i class="ti ti-photo-off"></i></div>`;
    return `<img src="${escapeHtml(src)}" style="${styleStr}">`;
  }
  return `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:32px;color:var(--txm);background:var(--s3);${styleStr}"><i class="ti ti-photo-off"></i></div>`;
}

/* ═══════════════════════════════════════════════════════
   ROUTING & VIEW SWITCHER (全局视图路由调度器)
═══════════════════════════════════════════════════════ */
// 🆕 v1.5：补全搜索框"最近 3 次记录"功能的实际逻辑（此前只有 HTML/CSS 和默认设置，处理函数一直没写，点了没反应）
function renderSearchHistoryDropdown() {
  const box = document.getElementById('search-history');
  if (!box) return;
  ensureDefaults();
  const hist = DB.settings.searchHistory || [];
  const input = document.getElementById('search');
  const curVal = input ? input.value.trim() : '';
  if (!hist.length || curVal) { box.classList.remove('show'); return; } // 已经在打字了就不用"最近记录"打扰
  box.innerHTML = `<div class="sh-label">最近搜索</div>` + hist.map(h =>
    `<div class="sh-item" data-act="h_pickSearchHistory" data-evt="click" data-act-args="${JSON.stringify([h]).replace(/"/g, "&quot;")}"><i class="ti ti-clock"></i><span>${escapeHtml(h)}</span></div>`
  ).join('');
  box.classList.add('show');
}
function recordSearchHistory(term) {
  term = (term || '').trim();
  if (!term) return;
  ensureDefaults();
  let hist = (DB.settings.searchHistory || []).filter(h => h !== term);
  hist.unshift(term);
  DB.settings.searchHistory = hist.slice(0, 3);
  scheduleSave();
}
function pickSearchHistory(term) {
  const input = document.getElementById('search');
  if (input) input.value = term;
  updateSearchClearBtn();
  if (typeof renderLibraryGrid === 'function') renderLibraryGrid();
  const box = document.getElementById('search-history');
  if (box) box.classList.remove('show');
  recordSearchHistory(term); // 用过的移到最前面
}

function switchView(viewName) {
  currentView = viewName;
  
  document.querySelectorAll('.view-panel').forEach(e => e.classList.remove('active'));
  if(document.getElementById('view-' + viewName)) document.getElementById('view-' + viewName).classList.add('active');
  
  document.querySelectorAll('#sidebar .cat-item').forEach(e => e.classList.remove('active'));
  if (document.querySelector('.nav-' + viewName)) document.querySelector('.nav-' + viewName).classList.add('active');
  else if (viewName === 'trash' && document.getElementById('nav-trash')) document.getElementById('nav-trash').classList.add('active');

  if (viewName === 'lib') { currentFilter = { type: 'all' }; if(typeof renderLibrary === 'function') renderLibrary(); }
  if (viewName === 'trash') { trashSelectedIds.clear(); if(typeof renderTrashView === 'function') renderTrashView(); }
}

function filterByCategory(id, el) {
  currentView = 'lib'; currentFilter = { type: 'category', value: id };
  document.querySelectorAll('.view-panel').forEach(e => e.classList.remove('active'));
  if(document.getElementById('view-lib')) document.getElementById('view-lib').classList.add('active');
  document.querySelectorAll('#sidebar .cat-item').forEach(e => e.classList.remove('active'));
  if(el) el.classList.add('active');
  if(typeof renderLibrary === 'function') renderLibrary();
}

function renderSidebarStats() {
  const items = DB.items;
  const cats = DB.categories;

  // 🆕 v1.5-fix：一次遍历算完各分类计数（此前每个分类都 filter 一遍全库，见 A-05）。
  const counts = new Map();
  items.forEach(it => { counts.set(it.categoryId, (counts.get(it.categoryId) || 0) + 1); });

  const list = document.getElementById('cat-list');
  if(list){
      list.innerHTML = cats.map(c => {
        const cnt = counts.get(c.id) || 0;
        const isAct = currentFilter.type === 'category' && currentFilter.value === c.id;
        return `<div class="cat-item${isAct?' active':''}" data-act="__h101" data-evt="click" data-act-args="${JSON.stringify([c.id]).replace(/"/g, "&quot;")}" data-act2="__h102" data-evt2="contextmenu" data-act-args2="${JSON.stringify([c.id]).replace(/"/g, "&quot;")}"><i class="ti ti-folder"></i><span class="cat-name">${escapeHtml(c.name)}</span><span class="cat-count">${cnt}</span></div>`;
      }).join('');
  }

  if (document.getElementById('count-trash')) document.getElementById('count-trash').textContent = DB.trash.length;
}

/* ═══════════════════════════════════════════════════════
   VIEW 1: LIBRARY (素材大库渲染与控制器)
═══════════════════════════════════════════════════════ */
function renderLibrary() {
  renderSidebarStats();
  
  let title = '全部素材展示';
  if (currentFilter.type === 'category') title = ((DB.categories).find(x => x.id === currentFilter.value) || {}).name || '孤岛分类';
  
  if(document.getElementById('main-title')) document.getElementById('main-title').textContent = title;
  
  renderLibraryGrid(); 
  // 2026-11-30：三个框选绑定挪到这里——原来在 renderLibraryGrid() 末尾，库是空的或没连文件夹时
  // 它会提前 return，绑定一次都没跑过；挪出来后不管有没有卡片都能绑上（里面都有“只绑定一次”守卫）。
  bindLibGridMarquee(); // 🆕 2026-11-26：空白处框选，只绑定一次
  bindNineGridMarquee(); // 🆕 2026-11-27：画廊里也支持空白处框选，只绑定一次
  bindTrashGridMarquee(); // 🆕 2026-11-30：回收站里也支持空白处框选，只绑定一次
}

function renderLibraryGrid() {
  let items = DB.items;
  const sInput = document.getElementById('search');
  const q = sInput ? sInput.value.toLowerCase().trim() : '';
  
  if (q) items = items.filter(it => (it.title||'').toLowerCase().includes(q) || (it.tags||[]).some(t => t.toLowerCase().includes(q)) || (it.links||[]).some(l=>l.url.toLowerCase().includes(q) || (l.name||'').toLowerCase().includes(q)));
  if (currentFilter.type === 'category') items = items.filter(it => it.categoryId === currentFilter.value);
  items = sortItemsList(items, DB.settings.sortMode || 'default');

  // 🆕 v1.5-fix2：无限滚动。过滤条件/搜索词/排序变化时重置为第一页（60 张），
  // 滚到底部自动追加下一页；全部过滤结果仍记在 libDisplayedIds 里供区间多选使用。
  const signature = `${q}|${currentFilter.type}:${currentFilter.value}|${DB.settings.sortMode || 'default'}`;
  if (signature !== libFilterSignature) { libFilterSignature = signature; libVisibleLimit = LIB_PAGE_SIZE; }
  libFilteredCount = items.length;
  const visibleItems = items.slice(0, libVisibleLimit);
  
  if(document.getElementById('main-count')) document.getElementById('main-count').textContent = items.length + ' 项独立档案';
  
  const grid = document.getElementById('grid'), emp = document.getElementById('empty-state'), gate = document.getElementById('folder-gate-state');

  // 核心要求：未连接文件夹时，主界面居中强制显示"请先连接文件夹"引导，替代原有空状态创建面板
  if (!dirHandle) {
    if(grid) grid.innerHTML = '';
    if(emp) emp.style.display = 'none';
    if(gate) {
      gate.style.display = 'flex';
      const hasSavedHandle = !!document.getElementById('btn-restore-folder') && document.getElementById('btn-restore-folder').style.display !== 'none';
      if(document.getElementById('btn-gate-restore-folder')) document.getElementById('btn-gate-restore-folder').style.display = hasSavedHandle ? 'flex' : 'none';
      if(document.getElementById('btn-gate-choose-folder')) document.getElementById('btn-gate-choose-folder').style.display = hasSavedHandle ? 'none' : 'flex';
    }
    if(document.getElementById('detail')) document.getElementById('detail').style.display = 'none';
    return;
  }
  if(gate) gate.style.display = 'none';

  if (!items.length) { 
    if(grid) grid.innerHTML = ''; 
    if(emp) emp.style.display = 'flex'; 
    if(document.getElementById('detail')) document.getElementById('detail').style.display = 'none'; 
    return; 
  }
  
  if(emp) emp.style.display = 'none'; 
  if(document.getElementById('detail')) document.getElementById('detail').style.display = 'flex';
  
  libDisplayedIds = items.map(it => it.id); // 供 shift 区间多选使用

  if(grid) {
    grid.innerHTML = visibleItems.map(it => {
      // 🆕 2026-11-30：封面可以是视频的封面缩略图——被设为封面的链接优先于图片封面
      const coverLink = getItemCoverLink(it);
      const pinned = (it.shots||[]).find(s=>s.pinned) || (it.shots||[])[0];
      const isVid = pinned && pinned.type === 'reel';
      // 🆕 v1.7.2 封面默认规则：没设封面就用第一条（有图片先图片、没图片用链接第一条）；
      // 第一条链接封面图还没抓回来时，先用后面第一条能显示的顶上（getItemCoverLink 已处理），
      // 一条能显示的都没有时用第一条链接的平台图标占位，不留空白。
      const firstLink = (it.links || [])[0];
      const thHtml = coverLink
        ? `<img class="card-cover-link-img" data-cover-link-url="${escapeHtml(coverLink.url)}" src="${escapeHtml(coverLink.thumb)}" style="width:100%;height:100%;object-fit:cover;">`
        : (pinned ? getShotImgHtml(pinned)
          : (firstLink ? `<i class="ti ${detectPlatform(firstLink.url).icon}" style="font-size:36px;color:var(--txm)"></i>`
            : `<i class="ti ti-photo" style="font-size:36px;color:var(--txm)"></i>`));
      const reelOverlay = coverLink ? '' : (isVid && pinned.url.match(/youtu/) ? '' : (isVid ? `<div class="reel-preview-wrap"><i class="ti ti-player-play-filled"></i></div>` : ''));
      
      // 🆕 v1.4：命中搜索关键字时，把标题/标签里匹配到的片段高亮出来，方便一眼定位
      // 安全审计 2026-11-27（C-01）：没搜索词时标题原样拼进 innerHTML，导入备份里带 <img onerror> 的标题会直接执行；无搜索词也要转义。
      const displayTitle = q ? highlightMatch(it.title || '尚未命名', q) : escapeHtml(it.title || '尚未命名');

      return `<div class="card${selectedId === it.id ? ' selected' : ''}${libSelectedIds.has(it.id) ? ' multi-selected' : ''}" draggable="false" data-id="${escapeHtml(it.id)}"
        data-act="__h103" data-evt="click" data-act-args="${JSON.stringify([it.id]).replace(/"/g, "&quot;")}" data-act2="__h104" data-evt2="dblclick" data-act-args2="${JSON.stringify([it.id]).replace(/"/g, "&quot;")}" data-act3="__h105" data-evt3="contextmenu" data-act-args3="${JSON.stringify([it.id]).replace(/"/g, "&quot;")}">
        <div class="card-thumb">${thHtml}${reelOverlay}</div>
        <div class="card-body">
          <div class="card-title" title="${escapeHtml(it.title)}">${displayTitle}</div>
          <div class="card-tags">${(it.tags||[]).slice(0,4).map(t => tagHtml(t, q)).join('')}</div>
        </div>
      </div>`;
    }).join('');
  }
  setupLibGridLazyLoad(); // 🆕 v1.5：卡片封面图懒加载，滚动到视野附近才去读
  // 🆕 v1.7.2：链接封面图加载失败（地址过期／对方删图／防盗链）时标记这条封面已失效，
  // 封面自动落到下一条能显示的，并静默补抓一次新封面，用户无感知。
  document.querySelectorAll('.card-cover-link-img').forEach(img => {
    img.addEventListener('error', () => {
      const card = img.closest('.card');
      markLinkThumbBroken(card && card.getAttribute('data-id'), img.getAttribute('data-cover-link-url'));
    });
  });
  bindLibGridScroll(); // 🆕 v1.5-fix2：无限滚动的滚动监听（只绑定一次）
  scheduleLibGridLoadMore(); // 🆕 v1.5-fix2：内容不足一屏时也自动补下一页，避免滚不动
  renderDetailPanel();
  updateLibBatchBar(); // 🆕 v1.4：每次重渲染都同步一下批量操作条的状态（数量/显隐）
}

// 🆕 v1.5：主页卡片封面图懒加载引擎。每次重渲染网格都会把 DOM 节点全部换掉，所以每次都要重新绑定观察器。
let libGridObserver = null;
const LIB_PAGE_SIZE = 60; // 🆕 v1.5-fix2：无限滚动每页张数
let libVisibleLimit = LIB_PAGE_SIZE;
let libFilterSignature = null;
let libFilteredCount = 0;
let libScrollBound = false;
let libLoadMoreScheduled = false;
let libScrollRaf = 0;
// 🆕 v1.5-fix2：滚动到底部附近自动追加一页；滚到底部后重渲染会换掉全部 DOM，
// 因此先记下滚动位置、渲染完再恢复，避免滚回顶部。
function onLibGridScroll() {
  if (libScrollRaf) return;
  libScrollRaf = requestAnimationFrame(() => {
    libScrollRaf = 0;
    // 拖拽期间必须保持当前已加载卡片的 DOM 稳定，否则分页重绘会移除占位节点，
    // 导致拖拽结束时无法还原准确的插入锚点。
    if (document.body.classList.contains('custom-sort-active')) return;
    const rootEl = document.getElementById('grid-wrapper');
    if (!rootEl || libVisibleLimit >= libFilteredCount) return;
    if (rootEl.scrollTop + rootEl.clientHeight < rootEl.scrollHeight - 600) return;
    const st = rootEl.scrollTop;
    libVisibleLimit += LIB_PAGE_SIZE;
    renderLibraryGrid();
    rootEl.scrollTop = st;
  });
}
function bindLibGridScroll() {
  if (libScrollBound) return;
  const rootEl = document.getElementById('grid-wrapper');
  if (!rootEl) return;
  rootEl.addEventListener('scroll', onLibGridScroll, { passive: true });
  libScrollBound = true;
}
function scheduleLibGridLoadMore() {
  if (document.body.classList.contains('custom-sort-active') || libLoadMoreScheduled) return;
  libLoadMoreScheduled = true;
  requestAnimationFrame(() => {
    libLoadMoreScheduled = false;
    if (document.body.classList.contains('custom-sort-active')) return;
    const rootEl = document.getElementById('grid-wrapper');
    if (!rootEl || libVisibleLimit >= libFilteredCount) return;
    if (rootEl.scrollHeight - rootEl.scrollTop - rootEl.clientHeight < 600) {
      libVisibleLimit += LIB_PAGE_SIZE;
      renderLibraryGrid();
    }
  });
}
function setupLibGridLazyLoad() {
  if (libGridObserver) { libGridObserver.disconnect(); }
  const rootEl = document.getElementById('grid-wrapper');
  libGridObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      libGridObserver.unobserve(entry.target);
      loadCardCoverInto(entry.target);
    });
  }, { root: rootEl, rootMargin: '800px 0px', threshold: 0.01 });

  document.querySelectorAll('#grid .card').forEach(el => {
    const item = DB.items.find(i => i.id === el.getAttribute('data-id'));
    if (!item || getItemCoverLink(item)) return; // 封面是链接图的不用懒加载图片
    const shot = getItemCoverShot(item);
    if (!shot || window.blobCache[shot.id]) return; // 没有封面图，或者已经加载过了，不用再观察
    libGridObserver.observe(el);
  });
}
async function loadCardCoverInto(cardEl) {
  const item = DB.items.find(i => i.id === cardEl.getAttribute('data-id'));
  if (!item || getItemCoverLink(item)) return; // 封面是链接图的不用再换成图片
  const shot = getItemCoverShot(item);
  if (!shot) return;
  await ensureDisplayBlob(item, shot, 'card');
  const thumbEl = cardEl.querySelector('.card-thumb');
  if (thumbEl && window.blobCache[shot.id]) thumbEl.innerHTML = getShotImgHtml(shot);
}

// 🆕 v1.4：搜索关键字高亮。沿用现有代码里"标题/标签不做 HTML 转义直接拼接"的一贯做法，这里同样只做正则替换，不引入新的转义行为。
function highlightMatch(text, q) {
  // 🆕 v1.5-fix：先转义原文与查询词，再在转义后的文本上加 <mark>，避免标题里的
  // HTML 被原样拼进页面（见 A-03）。查询词同样转义后参与匹配（如 & -> &amp;）。
  const safe = escapeHtml(text || '');
  if (!q) return safe;
  try {
    const safeQ = escapeHtml(q);
    const re = new RegExp('(' + safeQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig');
    return safe.replace(re, '<mark class="hl-mark">$1</mark>');
  } catch (e) { return safe; }
}

/* ═══════════════════════════════════════════════════════
   修复建议4：轻量撤销机制 (Ctrl+Z)
   仅覆盖"纯元数据"编辑（标题/分类/标签/链接/备注），不覆盖涉及物理文件增删移动的操作
   （上传图片、删除入回收站、彻底删除、整理文件名等），避免撤销后数据库记录与硬盘文件不一致
═══════════════════════════════════════════════════════ */
let undoStack = [];
function pushUndoSnapshot(itemId, label) {
  const it = DB.items.find(x => x.id === itemId); if (!it) return;
  undoStack.push({
    itemId, label,
    prevTitle: it.title, prevCategoryId: it.categoryId,
    prevTags: [...(it.tags || [])], prevLinks: JSON.parse(JSON.stringify(it.links || [])),
    prevCoverLinkUrl: it.coverLinkUrl || '', // 🆕 2026-12-01：撤销时封面链接也一起恢复
  });
  if (undoStack.length > 30) undoStack.shift();
}
async function performUndo() {
  if (!undoStack.length) { showToast('没有可撤销的编辑操作了', 'warning'); return; }
  const u = undoStack.pop();
  const it = DB.items.find(x => x.id === u.itemId);
  if (!it) { showToast('无法撤销：对应素材已不存在（可能已被删除）', 'error'); return; }

  // 如果标题或分类发生过变化，物理文件夹也要同步撤销改名，避免图片路径和数据库记录脱节
  if (dirHandle && (it.title !== u.prevTitle || it.categoryId !== u.prevCategoryId)) {
    const curPath = getItemFolderPath(it);
    const restoredPath = getItemFolderPath({ ...it, title: u.prevTitle, categoryId: u.prevCategoryId });
    if (curPath !== restoredPath) await moveFs(dirHandle, curPath, restoredPath, false).catch(() => {});
  }

  it.title = u.prevTitle; it.categoryId = u.prevCategoryId; it.tags = u.prevTags; it.links = u.prevLinks;
  it.coverLinkUrl = u.prevCoverLinkUrl || ''; // 🆕 2026-12-01：封面链接跟着恢复
  touchRecent(it.id);
  renderLibrary(); renderSidebarStats(); renderDetailPanel();
  if (currentNineGridItemId === it.id) renderNineGrid();
  scheduleSave();
  showToast(`↩️ 已撤销：${u.label}`);
}

// 🆕 v1.7.2：「最近使用优先」只算修改、不算查看。增删图片/链接、改名、改属性、
// 设封面、拖拽排序、合并、还原等改变素材数据的动作才把素材提到最近使用最前面；
// 点开详情、打开画廊、预览、搜索选中、复制、导出都不算（以前点一下查看就跑前面）。
function touchRecent(id) {
  if (!id) return;
  if (!Array.isArray(DB.recent)) DB.recent = [];
  DB.recent = DB.recent.filter(x => x !== id);
  DB.recent.unshift(id);
  if (DB.recent.length > 8) DB.recent.length = 8;
}
// 素材移入回收站/被合并掉时，从最近使用里拿掉，免得占着名额；还原时再 touchRecent。
function forgetRecent(id) {
  if (Array.isArray(DB.recent)) DB.recent = DB.recent.filter(x => x !== id);
}

function selectItem(id) {
  selectedId = id;
  updateGridSelectionClasses();
  renderDetailPanel();
}

// 只更新卡片的选中态样式，不重建整个网格的DOM节点。
// 原因：如果每次单击都用 grid.innerHTML = ... 整体重新生成卡片，
// 浏览器判定"双击"的依据——两次点击是否命中同一个DOM元素——就会失效
// （第二次点击命中的其实是第一次点击后新造出来的节点），导致 dblclick 永远不触发。
function updateGridSelectionClasses() {
  const grid = document.getElementById('grid');
  if (!grid) return;
  grid.querySelectorAll('.card[data-id]').forEach(el => {
    const id = el.getAttribute('data-id');
    el.classList.toggle('selected', selectedId === id);
    el.classList.toggle('multi-selected', libSelectedIds.has(id));
  });
}

/* ═══════════════════════════════════════════════════════
   修复4：主界面卡片多选 + 拖拽整体重排（类似手机相册批量拖动排序）
═══════════════════════════════════════════════════════ */
let libSelectedIds = new Set();
let libLastClickedId = null;
let libDisplayedIds = [];
let libDragIds = [];

function handleCardClick(id, event) {
  if (event.ctrlKey || event.metaKey) {
    // Ctrl/Cmd+点击：多选切换，不影响右侧详情面板当前锁定的档案
    if (libSelectedIds.has(id)) libSelectedIds.delete(id); else libSelectedIds.add(id);
    libLastClickedId = id;
    updateGridSelectionClasses();
    updateLibBatchBar();
    return;
  }
  if (event.shiftKey && libLastClickedId && libDisplayedIds.length) {
    const a = libDisplayedIds.indexOf(libLastClickedId), b = libDisplayedIds.indexOf(id);
    if (a !== -1 && b !== -1) {
      const [min, max] = a < b ? [a, b] : [b, a];
      for (let i = min; i <= max; i++) libSelectedIds.add(libDisplayedIds[i]);
      updateGridSelectionClasses();
      updateLibBatchBar();
      return;
    }
  }
  // 普通单击：只打开右侧详情，不进多选、不弹批量条；
  // 多选只由 Ctrl/Cmd+点击、Shift 区间或空白处框选产生（2026-11-26 改：原来单击就累加进多选，太敏感）
  selectItem(id);
}

// 🆕 2026-11-26：主界面 Ctrl+A 全选当前列表（当前分类／搜索筛出来的卡片）；锚点落在最后一张，之后 Shift+点击可从末尾往回圈
function selectAllLibItems() {
  if (!libDisplayedIds.length) return;
  libSelectedIds = new Set(libDisplayedIds);
  libLastClickedId = libDisplayedIds[libDisplayedIds.length - 1];
  updateGridSelectionClasses();
  updateLibBatchBar();
}

// 🆕 2026-11-26：空白处框选（橡皮筋多选）。在网格空白处按下鼠标拖出一个框，
// 框住的卡片全部进多选、批量条才出现；空白处单击一下则取消已有的多选。
let libMarqueeBound = false;
function bindLibGridMarquee() {
  const wrap = document.getElementById('grid-wrapper');
  if (!wrap || libMarqueeBound) return;
  libMarqueeBound = true;
  wrap.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest('.card') || e.target.closest('#lib-batch-bar') || e.target.closest('button') || e.target.closest('.empty-state')) return;
    if (!document.querySelector('#grid .card')) return;
    e.preventDefault(); // 防止拖动时选中页面文字
    const startX = e.clientX, startY = e.clientY;
    let rectEl = null, moved = false;
    const onMove = (ev) => {
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
      if (!moved) {
        moved = true;
        rectEl = document.createElement('div');
        rectEl.id = 'lib-marquee';
        document.body.appendChild(rectEl);
      }
      const x = Math.min(startX, ev.clientX), y = Math.min(startY, ev.clientY);
      const w = Math.abs(dx), h = Math.abs(dy);
      rectEl.style.left = x + 'px'; rectEl.style.top = y + 'px';
      rectEl.style.width = w + 'px'; rectEl.style.height = h + 'px';
      const r = { left: x, top: y, right: x + w, bottom: y + h };
      const hit = new Set();
      document.querySelectorAll('#grid .card[data-id]').forEach(el => {
        const b = el.getBoundingClientRect();
        if (b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) hit.add(el.getAttribute('data-id'));
      });
      libSelectedIds = hit;
      updateGridSelectionClasses();
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (rectEl) rectEl.remove();
      if (!moved) {
        // 空白处单击：取消已有的多选
        if (libSelectedIds.size) { libSelectedIds.clear(); updateGridSelectionClasses(); updateLibBatchBar(); }
      } else {
        updateLibBatchBar();
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

// 🆕 2026-11-30：画廊（九宫格）里也支持空白处框选，和主界面一样。
// 在九宫格空白处按下鼠标拖出一个框，框住的小图全部进选中，工具栏的选中数跟着变；
// 空白处单击一下则取消已有的选中。只在九宫格模式下生效，思维导图模式没有小图、不框选；
// 从小图上按下去的是拖图排序，不触发框选。
// 🆕 2026-11-30：链接卡片也能框选，但只在同类之间生效——一次框选只能选截图或
// 只能选链接，两种混在一起框选不成功（框住的什么都不选，并提示一句），因为
// 两边的批量操作不一样（截图是导出／扔回收站，链接是批量复制），混选没法做事。
let nineMarqueeBound = false;
function bindNineGridMarquee() {
  const container = document.getElementById('nine-container');
  if (!container || nineMarqueeBound) return;
  nineMarqueeBound = true;
  container.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (nineViewMode === 'mindmap') return;
    if (e.target.closest('.nine-item') || e.target.closest('button')) return;
    if (!container.querySelector('.nine-item[data-nine-idx]') && !container.querySelector('.nine-link-item')) return;
    e.preventDefault(); // 防止拖动时选中页面文字
    const startX = e.clientX, startY = e.clientY;
    let rectEl = null, moved = false, mixed = false;
    const onMove = (ev) => {
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
      if (!moved) {
        moved = true;
        rectEl = document.createElement('div');
        rectEl.id = 'lib-marquee';
        rectEl.style.zIndex = '1100'; // 画廊弹窗遮罩是 1000，橡皮筋框必须盖在它上面才看得见
        document.body.appendChild(rectEl);
      }
      const x = Math.min(startX, ev.clientX), y = Math.min(startY, ev.clientY);
      const w = Math.abs(dx), h = Math.abs(dy);
      rectEl.style.left = x + 'px'; rectEl.style.top = y + 'px';
      rectEl.style.width = w + 'px'; rectEl.style.height = h + 'px';
      const r = { left: x, top: y, right: x + w, bottom: y + h };
      const hit = new Set();
      container.querySelectorAll('.nine-item[data-nine-idx]').forEach(el => {
        const b = el.getBoundingClientRect();
        if (b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) hit.add(parseInt(el.getAttribute('data-nine-idx'), 10));
      });
      const hitLinks = new Set();
      container.querySelectorAll('.nine-link-item[data-link-url]').forEach(el => {
        const b = el.getBoundingClientRect();
        if (b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) hitLinks.add(el.getAttribute('data-link-url'));
      });
      mixed = hit.size > 0 && hitLinks.size > 0;
      if (mixed) {
        // 截图和链接混在一起：框选不成功，什么都不选
        nineGridSelectedIds = new Set();
        nineLinkSelectedUrls = new Set();
      } else if (hitLinks.size > 0) {
        nineLinkSelectedUrls = hitLinks;
        nineGridSelectedIds = new Set();
      } else {
        nineGridSelectedIds = hit;
        nineLinkSelectedUrls = new Set();
      }
      updateNineItemSelectionUI();
      updateNineLinkSelectionUI();
      updateNineGridToolbar(); // 拖的时候工具栏的选中数跟着变
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (rectEl) rectEl.remove();
      if (!moved) {
        // 空白处单击：取消已有的选中（截图和链接都取消）
        if (nineGridSelectedIds.size || nineLinkSelectedUrls.size) { nineGridSelectedIds.clear(); nineLinkSelectedUrls.clear(); updateNineItemSelectionUI(); updateNineLinkSelectionUI(); updateNineGridToolbar(); }
      } else {
        if (mixed) showToast('截图和链接不能一起框选', 'error');
        updateNineGridToolbar();
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

// 🆕 2026-11-30：回收站里也支持空白处框选，和主界面、画廊同一套橡皮筋。
// 在回收站空白处按下鼠标拖出一个框，框住的残骸卡片全部进选中，工具栏的锁定数跟着变；
// 空白处单击一下则取消已有的选中。从卡片上按下去的是点选／勾选，不触发框选。
let trashMarqueeBound = false;
function bindTrashGridMarquee() {
  // 绑在回收站的滚动容器上（和主界面绑 #grid-wrapper 一个道理）：容器撑满整个视图，
  // 卡片下面的空白处也在容器里，框选从那起也能起框；只绑 #trash-grid 的话下面空白处点不到。
  const wrap = document.querySelector('#view-trash .grid-container');
  if (!wrap || trashMarqueeBound) return;
  trashMarqueeBound = true;
  wrap.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest('.trash-card') || e.target.closest('button') || e.target.closest('.empty-state')) return;
    if (!wrap.querySelector('.trash-card[data-id]')) return;
    e.preventDefault(); // 防止拖动时选中页面文字
    const startX = e.clientX, startY = e.clientY;
    let rectEl = null, moved = false;
    const onMove = (ev) => {
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
      if (!moved) {
        moved = true;
        rectEl = document.createElement('div');
        rectEl.id = 'lib-marquee';
        document.body.appendChild(rectEl);
      }
      const x = Math.min(startX, ev.clientX), y = Math.min(startY, ev.clientY);
      const w = Math.abs(dx), h = Math.abs(dy);
      rectEl.style.left = x + 'px'; rectEl.style.top = y + 'px';
      rectEl.style.width = w + 'px'; rectEl.style.height = h + 'px';
      const r = { left: x, top: y, right: x + w, bottom: y + h };
      const hit = new Set();
      wrap.querySelectorAll('.trash-card[data-id]').forEach(el => {
        const b = el.getBoundingClientRect();
        if (b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) hit.add(el.getAttribute('data-id'));
      });
      trashSelectedIds = hit;
      updateTrashToolbar();
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (rectEl) rectEl.remove();
      if (!moved) {
        // 空白处单击：取消已有的选中
        if (trashSelectedIds.size) { trashSelectedIds.clear(); updateTrashToolbar(); }
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

function libCardDragStart(id, e) {
  if (!libSelectedIds.has(id)) { libSelectedIds.clear(); libSelectedIds.add(id); renderLibraryGrid(); }
  libDragIds = Array.from(libSelectedIds);
  e.dataTransfer.effectAllowed = 'move';
  if (e.target && e.target.classList) e.target.classList.add('lib-dragging');
}
function libCardDragEnd(e) { if (e.target && e.target.classList) e.target.classList.remove('lib-dragging'); libDragIds = []; }
function libCardDragOver(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
function libCardDrop(targetId, e) {
  e.preventDefault();
  if (!libDragIds.length || libDragIds.includes(targetId)) { libDragIds = []; return; }

  // 手动拖拽排序只在"默认排序"下才有意义，若当前是别的排序方式，自动切换过去
  if ((DB.settings.sortMode || 'default') !== 'default') {
    DB.settings.sortMode = 'default';
    const lbl = document.getElementById('sort-btn-label'); if (lbl) lbl.textContent = SORT_LABELS['default'];
    showToast('ℹ️ 已自动切换为"默认排序"以便手动拖拽排序');
  }

  const draggedSet = new Set(libDragIds);
  const draggedItems = DB.items.filter(it => draggedSet.has(it.id)); // 保持被拖拽项相互间的相对顺序
  const remaining = DB.items.filter(it => !draggedSet.has(it.id));
  const targetIdx = remaining.findIndex(it => it.id === targetId);
  if (targetIdx === -1) { libDragIds = []; return; }
  remaining.splice(targetIdx, 0, ...draggedItems);
  DB.items = remaining;

  libDragIds = []; libSelectedIds.clear();
  draggedItems.slice().reverse().forEach(it => touchRecent(it.id));
  renderLibraryGrid(); scheduleSave();
  showToast('✅ 已调整素材顺序');
}

// 🆕 v1.4：主页卡片批量操作条（多选本身早就支持 Ctrl/Cmd 与 Shift，只是一直缺一个看得见的批量入口）
function updateLibBatchBar() {
  const bar = document.getElementById('lib-batch-bar');
  const countEl = document.getElementById('lib-batch-count');
  if (!bar) return;
  const n = libSelectedIds.size;
  if (n > 0) { bar.classList.add('show'); if (countEl) countEl.textContent = `已选 ${n} 项`; }
  else { bar.classList.remove('show'); }
}
function clearLibBatchSelection() { libSelectedIds.clear(); renderLibraryGrid(); }

// 🆕 2026-11-26：批量删除确认弹窗。主界面批量删除只是把选中项移入回收站（不是彻底删除），
// 所以不用像回收站彻底删除那样输入「删除」两字确认，点一下确定删除就行。
// 2026-11-27：通用确认弹窗——复用批量删除弹窗的样式，替代全部原生 confirm()。
// 标题、正文、确认按钮文字与回调都由调用方传入；不传回调时走原来的批量删除逻辑。
// 弹窗分层见 __syncModalLayers：从设置里打开时叠在设置上面，关掉后回到设置。
let __pendingGenericConfirm = null;
let __pendingGenericCancel = null;
function openGenericConfirm(opts) {
  opts = opts || {};
  const titleEl = document.getElementById('generic-confirm-title');
  const bodyEl = document.getElementById('batch-delete-text');
  const btnEl = document.getElementById('generic-confirm-btn');
  if (titleEl) titleEl.textContent = opts.title || '删除操作';
  if (bodyEl) bodyEl.textContent = opts.body || '';
  if (btnEl) {
    btnEl.innerHTML = '<i class="ti ti-' + (opts.danger === false ? 'check' : 'trash') + '"></i> ' + escapeHtml(opts.confirmLabel || '确定删除');
    btnEl.classList.toggle('danger', opts.danger !== false);
  }
  __pendingGenericConfirm = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;
  __pendingGenericCancel = typeof opts.onCancel === 'function' ? opts.onCancel : null;
  const modal = document.getElementById('batch-delete-modal');
  if (modal) modal.classList.add('show');
}
function openBatchDeleteModal() {
  const n = libSelectedIds.size;
  if (!n) return;
  openGenericConfirm({ title: '删除操作', body: `即将删除 ${n} 项内容，移至回收站。`, confirmLabel: '确定删除', danger: true, onConfirm: () => executeBatchDelete() });
}
function cancelBatchDeleteModal() {
  const modal = document.getElementById('batch-delete-modal');
  if (modal) modal.classList.remove('show');
  const cb = __pendingGenericCancel; __pendingGenericConfirm = null; __pendingGenericCancel = null;
  if (cb) { try { cb(); } catch (e) {} }
}
async function confirmBatchDeleteModal() {
  const modal = document.getElementById('batch-delete-modal');
  if (modal) modal.classList.remove('show');
  const cb = __pendingGenericConfirm; __pendingGenericConfirm = null; __pendingGenericCancel = null;
  if (cb) { try { await cb(); } catch (err) { console.error(err); showToast('操作失败，请重试', 'error'); } return; }
  await executeBatchDelete();
}
async function executeBatchDelete() {
  const ids = Array.from(libSelectedIds); if (!ids.length) return;
  for (const id of ids) {
    const item = DB.items.find(i => i.id === id); if (!item) continue;
    const trashObj = { id: uid(), type: 'item', data: item, deletedAt: Date.now() };
    if (dirHandle) await moveFs(dirHandle, getItemFolderPath(item), `已删除（回收站）/${sanitizeName(item.title)}_${item.id}`, false);
    DB.trash.push(trashObj);
  }
  const idSet = new Set(ids);
  ids.forEach(id => forgetRecent(id));
  DB.items = DB.items.filter(i => !idSet.has(i.id));
  if (idSet.has(selectedId)) selectedId = null;
  libSelectedIds.clear();
  renderLibrary(); scheduleSave();
  showToast(`✅ 已将 ${ids.length} 项档案移入回收站`);
}

// 🆕 2026-11-26：批量合并——把选中的多项合并为一项，名字由用户输入，原图都会保留。
// 合并底是选中的多项里图片最多的那一项（不是第一项），它的文件夹改成新名字，
// 其余项的图片搬进来。图片数按实际图片张数算（视频只有链接没有文件，不算）。
function _mergeBaseItem(ids) {
  let base = null, best = -1;
  for (const id of ids) {
    const it = DB.items.find(i => i.id === id);
    if (!it) continue;
    const n = (it.shots || []).filter(s => s.type !== 'reel').length;
    if (n > best) { best = n; base = it; }
  }
  return base;
}
function openMergeModal() {
  const ids = Array.from(libSelectedIds);
  if (ids.length < 2) { showToast('请至少选择两项再合并', 'warning'); return; }
  const base = _mergeBaseItem(ids);
  const input = document.getElementById('f-merge-name');
  if (input) input.value = base ? base.title : '';
  const confirmInput = document.getElementById('f-merge-confirm');
  if (confirmInput) confirmInput.value = '';
  const tip = document.getElementById('merge-tip');
  if (tip) tip.textContent = `将选中的 ${ids.length} 项合并为一项，请输入合并后的文件夹名称，原图都会保留。`;
  // 🆕 v1.6.0：合并选分类——选中的几项不在同一个分类、或都没分类时，让用户选一个分类（可新建）；
  // 都在同一个分类时不弹，直接沿用那个分类
  const cats = new Set(ids.map(id => { const it = DB.items.find(i => i.id === id); return it ? (it.categoryId || '') : ''; }));
  const needPick = cats.size > 1 || (cats.size === 1 && cats.has(''));
  const catRow = document.getElementById('merge-cat-row');
  const catSel = document.getElementById('f-merge-category');
  const catNew = document.getElementById('f-merge-category-new');
  if (catRow && catSel) {
    if (!needPick) {
      catRow.style.display = 'none';
    } else {
      catRow.style.display = 'block';
      catSel.innerHTML = '';
      DB.categories.forEach(c => { const o = document.createElement('option'); o.value = c.id; o.textContent = c.name; catSel.appendChild(o); });
      const oNew = document.createElement('option'); oNew.value = '__new__'; oNew.textContent = '＋新建分类…'; catSel.appendChild(oNew);
      const oNone = document.createElement('option'); oNone.value = ''; oNone.textContent = '不分组（保持无分类）'; catSel.appendChild(oNone);
      const baseCat = base ? (base.categoryId || '') : '';
      catSel.value = (baseCat && DB.categories.some(c => c.id === baseCat)) ? baseCat : '';
      if (catNew) { catNew.value = ''; catNew.style.display = catSel.value === '__new__' ? 'block' : 'none'; }
      if (tip) tip.textContent += '这几项需要选一个分类：下面选一个，合并后的素材放进去（可以新建）。';
    }
  }
  const modal = document.getElementById('merge-modal');
  if (modal) modal.classList.add('show');
  if (input) { input.focus(); input.select(); }
}
function closeMergeModal() { const m = document.getElementById('merge-modal'); if (m) m.classList.remove('show'); }
// 🆕 v1.6.0：合并选分类——下拉框选到「＋新建分类…」时才显示新分类名称输入框
function onMergeCategoryChange() {
  const sel = document.getElementById('f-merge-category');
  const newInput = document.getElementById('f-merge-category-new');
  if (sel && newInput) newInput.style.display = sel.value === '__new__' ? 'block' : 'none';
}
async function confirmMergeSelected() {
  const input = document.getElementById('f-merge-name');
  const name = input ? input.value.trim() : '';
  if (!name) { showToast('请输入合并后的名称', 'warning'); return; }
  const ids = Array.from(libSelectedIds);
  if (ids.length < 2) { closeMergeModal(); return; }
  const base = _mergeBaseItem(ids);
  if (!base) { closeMergeModal(); return; }
  if (!base.shots) base.shots = [];
  if (!base.tags) base.tags = [];
  if (!base.links) base.links = [];
  // 合并是不可逆操作（来源文件夹会被删掉），点确定之前必须先输入「确认合并」四字确认，没输对就什么都不动
  const confirmInput = document.getElementById('f-merge-confirm');
  const typed = confirmInput ? confirmInput.value.trim() : '';
  if (typed !== '确认合并') { showToast('输入内容不匹配，请重新输入「确认合并」四个字', 'warning'); return; }
  // 🆕 v1.6.0：合并选分类——弹了分类选择时按用户选的定；没弹时沿用底那项的分类
  let targetCatId = base.categoryId || '';
  const catRow = document.getElementById('merge-cat-row');
  if (catRow && catRow.style.display !== 'none') {
    const catSel = document.getElementById('f-merge-category');
    const v = catSel ? catSel.value : '';
    if (v === '__new__') {
      const catNew = document.getElementById('f-merge-category-new');
      const newName = catNew ? catNew.value.trim() : '';
      if (!newName) { showToast('请输入新分类的名称', 'warning'); return; }
      if (DB.categories.some(c => (c.name || '').trim().toLowerCase() === newName.toLowerCase())) { showToast(`已存在同名分类「${newName}」`, 'error'); return; }
      targetCatId = uid();
      DB.categories.push({ id: targetCatId, name: newName });
    } else {
      targetCatId = v || '';
    }
  }
  if (isDuplicateItemTitle(name, targetCatId, base.id)) { showToast(`该分类下已存在同名素材「${name}」，请换一个名称`, 'error'); return; }
  closeMergeModal();
  // 先改名搬文件夹（改名失败就什么都不动，直接退出）
  const oldTitle = base.title;
  const oldCatId = base.categoryId;
  const oldPath = getItemFolderPath(base);
  base.title = name;
  base.categoryId = targetCatId;
  const newPath = getItemFolderPath(base);
  if (dirHandle && oldPath !== newPath) {
    const ok = await renameItemFolderWithFiles(base, oldPath, newPath);
    if (!ok) { base.title = oldTitle; base.categoryId = oldCatId; showToast('合并失败：文件夹改名未成功，什么都没改', 'error'); return; }
  }
  let failedShots = 0;
  // 🆕 2026-11-26：合并后只留一个封面——先点的那项的封面。原来搬图时把来源项的 pinned 也一起搬过来了，
  // 合并完一项里就有两个 pinned，九宫格里两个图都带封面样式。先点的那项的封面按“有 pinned 的非视频、没有就第一张非视频”算。
  const _firstItem = DB.items.find(i => i.id === ids[0]);
  const _firstCover = (_firstItem && (_firstItem.shots || []).find(s => s.pinned && s.type !== 'reel')) || (_firstItem && (_firstItem.shots || []).find(s => s.type !== 'reel'));
  const _firstCoverId = _firstCover ? _firstCover.id : null;
  // 序号从底那项的图片张数往后接（只数图片，视频不占序号），保证合并后文件名连续不跳号；
  // 文件名里的日期取每张图当初存进来那天（shot.addedAt），改名只换名字部分，日期不动
  let seq = (base.shots || []).filter(s => s.type !== 'reel').length;
  const removedIds = [];
  for (const id of ids) {
    if (id === base.id) continue;
    const src = DB.items.find(i => i.id === id);
    if (!src) continue;
    const srcPath = getItemFolderPath(src);
    for (const shot of (src.shots || [])) {
      if (shot.type === 'reel') { base.shots.push(shot); continue; } // 视频只有链接没有本地文件，直接并记录
      seq++;
      const newFName = buildShotFileName(base, shot, seq);
      let moved = false;
      if (dirHandle) {
        moved = await moveFs(dirHandle, srcPath + '/' + shotFileName(shot), getItemFolderPath(base) + '/' + newFName, true);
      } else { moved = true; } // 没连文件夹时只有数据库记录，直接合并不搬文件
      if (moved) { shot.fileName = newFName; base.shots.push(shot); }
      else failedShots++;
    }
    base.tags = [...new Set([...(base.tags || []), ...(src.tags || [])])];
    const seenLinks = new Set((base.links || []).map(l => JSON.stringify(l)));
    (src.links || []).forEach(l => { const key = JSON.stringify(l); if (!seenLinks.has(key)) { seenLinks.add(key); base.links.push(l); } });
    // 删掉来源文件夹（里面只剩缩略图缓存），并从库里移除
    if (dirHandle) {
      const parts = srcPath.split('/'); const folderName = parts.pop();
      const parent = await getDirHandleByPath(dirHandle, parts.join('/'), false);
      if (parent) await parent.removeEntry(folderName, { recursive: true }).catch(() => {});
    }
    removedIds.push(src.id);
  }
  // 🆕 2026-11-26：合并后只留一个封面（先点的那项的封面；它那张图没搬过来就退回底里的第一张非视频图）
  (base.shots || []).forEach(s => { s.pinned = false; });
  const _cover = (base.shots || []).find(s => s.id === _firstCoverId) || (base.shots || []).find(s => s.type !== 'reel');
  if (_cover) _cover.pinned = true;
  const removedSet = new Set(removedIds);
  DB.items = DB.items.filter(i => !removedSet.has(i.id));
  removedIds.forEach(id => forgetRecent(id));
  touchRecent(base.id);
  if (removedSet.has(selectedId)) selectedId = base.id;
  libSelectedIds.clear();
  renderLibrary(); scheduleSave();
  showToast(`✅ 已将 ${removedIds.length + 1} 项合并为「${name}」${failedShots ? `，${failedShots} 张原图未能搬迁` : ''}`);
}

function renderDetailPanel() {
  const items = DB.items;
  const item = items.find(x => x.id === selectedId);
  const p = document.getElementById('detail-placeholder'), c = document.getElementById('detail-content');
  if (!item) { if(p) p.style.display = 'flex'; if(c) c.style.display = 'none'; return; }
  if(p) p.style.display = 'none'; if(c) c.style.display = 'flex';
  
  const pinned = (item.shots||[]).find(s=>s.pinned) || (item.shots||[])[0];
  const cvI = document.getElementById('cover-img'), cvIc = document.getElementById('cover-icon');

  // 🆕 2026-11-30：封面是视频链接的封面图时，详情大图也用这张
  const coverLink = getItemCoverLink(item);
  if (coverLink) {
    if (cvI) { cvI.src = coverLink.thumb; cvI.style.display = 'block'; }
    if (cvIc) cvIc.style.display = 'none';
  } else if (pinned) {
    if (pinned.type === 'reel') {
      const ytm = pinned.url && pinned.url.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([^"&?\/\s]{11})/);
      if (ytm && cvI) { cvI.src = `https://i.ytimg.com/vi/${ytm[1]}/hqdefault.jpg`; cvI.style.display = 'block'; if(cvIc) cvIc.style.display = 'none'; }
      else if(cvI) { cvI.style.display = 'none'; if(cvIc){ cvIc.style.display = 'block'; cvIc.className = 'ti ti-player-play-filled'; cvIc.style.color = 'var(--tx)';} }
    } else {
      if(cvI) {
        const cached = window.blobCache[pinned.id] || pinned.dataUrl;
        cvI.src = cached || ''; cvI.style.display = 'block';
        if (!cached) {
          // 🆕 v1.5：详情面板封面图按需加载（可能还没被主页卡片的懒加载触发过）
          ensureDisplayBlob(item, pinned, 'card').then(url => {
            if (url && selectedId === item.id && document.getElementById('cover-img')) document.getElementById('cover-img').src = url;
          });
        }
      }
      if(cvIc) cvIc.style.display = 'none';
    }
  } else {
    if(cvI) cvI.style.display = 'none';
    if(cvIc) {
      cvIc.style.display = 'block'; cvIc.style.color = 'var(--txm)';
      const firstLink = (item.links || [])[0];
      cvIc.className = 'ti ' + (firstLink ? detectPlatform(firstLink.url).icon : 'ti-photo');
    }
  }
  if (cvI) cvI.onerror = () => {
    if (coverLink && cvI.src === coverLink.thumb) markLinkThumbBroken(item.id, coverLink.url);
  };

  if(document.getElementById('detail-title')) document.getElementById('detail-title').textContent = item.title;
  if(document.getElementById('detail-tags')) document.getElementById('detail-tags').innerHTML = (item.tags||[]).map(tagHtml).join('');
  
  const lList = document.getElementById('links-list');
  if(lList) {
    lList.innerHTML = (item.links||[]).map((l, i) => {
      const plat = detectPlatform(l.url), isVid = isVideoLink(l.url), pName = linkDisplayName(l);
      // 🆕 2026-11-30：链接左边的头像换成抓到的封面缩略图（不是以前的 FB Graph 头像，
      // 那个已按 Whitaker 决定 A 移除、不再调 Graph API）；拿不到封面时仍显示平台图标。
      // 图盖在图标上面（图标在下层当兜底），图加载失败就隐藏、露出图标。
      const thumb = _linkHasThumb(l) ? l.thumb : '';
      const avatarHtml = `<i class="${isVid ? 'ti ti-player-play-filled' : plat.icon}"></i>${thumb ? `<img class="link-avatar-img" data-link-url="${escapeHtml(l.url)}" src="${escapeHtml(thumb)}" alt="">` : ''}`;
      return `<div class="link-row">
        <div class="link-avatar" style="background:${plat.bg};color:${plat.color}">${avatarHtml}</div>
        <div class="link-info"><div class="link-name" title="${escapeHtml(pName)}">${escapeHtml(pName)}</div><div class="link-url" title="${escapeHtml(l.url)}">${escapeHtml(l.url)}</div></div>
        <i class="ti ti-copy link-action" title="复制此链接" data-act="__h111" data-evt="click" data-act-args="${JSON.stringify([i]).replace(/"/g, "&quot;")}"></i>
        <i class="ti ti-external-link link-action" title="跨时空跳出至外网" data-act="__h112" data-evt="click" data-act-args="${JSON.stringify([l.url.startsWith('http') ? l.url : 'https://' + l.url]).replace(/"/g, "&quot;")}"></i>
        <i class="ti ti-x link-action danger" title="抹除此链接" data-act="__h113" data-evt="click" data-act-args="${JSON.stringify([i]).replace(/"/g, "&quot;")}"></i>
      </div>`;
    }).join('');
    // 🆕 v1.7.2：头像里的封面图加载失败＝地址多半过期，标记失效并静默补抓，
    // 同时露出下面的平台图标占位。
    lList.querySelectorAll('.link-avatar-img').forEach(img => {
      img.addEventListener('error', () => {
        img.style.display = 'none';
        markLinkThumbBroken(item.id, img.getAttribute('data-link-url'));
      });
    });
  }
  
  const sGrid = document.getElementById('shots-grid');
  if(sGrid) {
    sGrid.innerHTML = (item.shots||[]).slice(0, 9).map((s, i) => {
      const isP = s.pinned || (i === 0 && !item.shots.some(x=>x.pinned));
      const shotOnClickAttr = s.type === 'reel'
        ? ` data-act="__h114" data-evt="click" data-act-args="${JSON.stringify([s.url.startsWith('http') ? s.url : 'https://' + s.url]).replace(/"/g, "&quot;")}"`
        : ` data-act="__h115" data-evt="click" data-act-args="${JSON.stringify([item.id, i]).replace(/"/g, "&quot;")}"`;
      return `<div class="shot-thumb${isP?' pinned':''}"${shotOnClickAttr}>
        ${getShotImgHtml(s, '')}
        <div class="shot-overlay"><button class="shot-btn-sm pin" data-act="__h116" data-evt="click" data-act-args="${JSON.stringify([i]).replace(/"/g, "&quot;")}">${isP?'主核封面':'设为门面'}</button><button class="shot-btn-sm" style="background:var(--dr)" data-act="__h117" data-evt="click" data-act-args="${JSON.stringify([i]).replace(/"/g, "&quot;")}"><i class="ti ti-trash"></i></button></div>
      </div>`;
    }).join('');
  }
  
  const sLen = (item.shots||[]).length;
  if(document.getElementById('shots-more')) {
      document.getElementById('shots-more').innerHTML = sLen > 9 ? `<div class="det-label-btn" style="display:inline-flex; padding:6px 12px; margin-top:8px; width:100%; justify-content:center;">+ 还有 ${sLen-9} 张，点击查看全部画廊</div>` : '';
  }
  
  if(document.getElementById('add-link-row')) document.getElementById('add-link-row').style.display = 'flex';
  if(document.getElementById('shot-upload-btn')) document.getElementById('shot-upload-btn').style.display = 'flex';
  if(document.getElementById('detail-footer')) document.getElementById('detail-footer').style.display = 'flex';

  // 🆕 v1.6.0：详情预览条（shots-grid）不管用户怎么选都一次性全部加载好，永远 0.85 压缩小图；
  // 只有加载后确实多出了缓存（有图从没缓存变成有缓存），且仍是当前素材时才重画一次——
  // 没新缓存就不重画，避免加载失败／缓存没写入时反复重画。
  const _dpShots = (item.shots || []).filter(s => s.type !== 'reel');
  const _dpMissing = () => _dpShots.filter(s => !window.stripBlobCache[s.id]).length;
  if (_dpShots.length && _dpMissing() > 0) {
    const _dpBefore = _dpMissing();
    ensureItemStripBlobsLoaded(item).then(() => {
      if (selectedId === item.id && _dpMissing() < _dpBefore) renderDetailPanel();
    }).catch(() => {});
  }

  // 🆕 v1.7.2：详情里链接没封面（或封面已失效）的静默补抓，抓到后头像换成封面图；
  // 同一条链接同一会话最多试一次、失败后 30 分钟内不重试，不会反复触发。
  // 🆕 2026-12-01：封面已有的老链接也走一遍，补读作者名（requestLinkThumb 内部会判断
  // 该不该抓，没封面没作者名才发请求，什么都不缺的直接返回）。
  (item.links || []).forEach((l, i) => { requestLinkThumb(item.id, i, { silent: true }); });
}

// 🆕 v1.7.2：批量粘贴链接——从一段文本里提取全部 http(s) 网址。
// 换行、空格分隔，混在文字里也能提取；网址尾部标点和不配对的右括号去掉
// （如「看这个 https://example.com/a。」句号不算网址的一部分，
// 括号包住的网址 (https://example.com/a) 右括号也不算；
// 网址本身带配对括号的 https://example.com/a_(b) 保留）。
function extractUrlsFromText(text) {
  if (!text) return [];
  const raw = String(text).match(/https?:\/\/[^\s<>"'`，。；：！？、…·「」『』【】《》〈〉（）]+/gi) || [];
  const urls = [];
  for (const m of raw) {
    let u = m.replace(/&amp;/gi, '&');
    let changed = true;
    while (u && changed) {
      changed = false;
      const last = u[u.length - 1];
      if ('.,;:!?'.includes(last)) { u = u.slice(0, -1); changed = true; continue; }
      const pairs = { ')': '(', ']': '[', '}': '{' };
      if (pairs[last]) {
        const opens = u.split(pairs[last]).length - 1;
        const closes = u.split(last).length - 1;
        if (closes > opens) { u = u.slice(0, -1); changed = true; }
      }
    }
    // 只剩协议头、没有域名的不算网址
    if (/^https?:\/\/[^/?#\s]+/i.test(u)) urls.push(u);
  }
  return urls;
}

// 🆕 v1.7.2：添加链接新规矩——五平台和已授权网站直接加；没授权的其他网站
// 先不加，弹插件自己的弹窗汇总域名和条数，用户点「授权并添加」后再走浏览器
// 自带的权限确认窗，允许才加、拒绝或点「不添加」都不加入（不留图标占位）。
// 单条和批量、详情添加框和画廊粘贴都走这一条路。库里已有的旧链接不受影响。
let __pendingLinkAuth = null;
const __linkAuthQueue = [];

// 真正把链接写进素材（调用前已确认五平台/已授权/刚授权通过）。
// orderMap 记录本批链接的原始次序：授权后补加的链接插回原来的位置，
// 不会因为先加了五平台链接就把粘贴顺序打乱。
function _addLinksNow(it, urls, opts) {
  opts = opts || {};
  it.links = it.links || [];
  const existing = new Set(it.links.map(l => l.url));
  const addedUrls = [];
  for (const url of urls) {
    if (existing.has(url)) continue;
    existing.add(url);
    const rec = { url, name: extractNameFromUrl(url), addedAt: Date.now() };
    let inserted = false;
    if (opts.orderMap && opts.orderMap.has(url)) {
      const myOrder = opts.orderMap.get(url);
      const pos = it.links.findIndex(l => opts.orderMap.has(l.url) && opts.orderMap.get(l.url) > myOrder);
      if (pos >= 0) { it.links.splice(pos, 0, rec); inserted = true; }
    }
    if (!inserted) it.links.push(rec);
    addedUrls.push(url);
  }
  if (addedUrls.length > 0) {
    // 先把这批链接记入「本会话已试」，免得下面重画详情/画廊时静默补抓
    // 把整批一起打出去、绕过排队限并发；排队抓取带 batch 标记不受此限。
    addedUrls.forEach(u => _linkThumbSessionTried.add(u));
    touchRecent(it.id);
    renderDetailPanel(); renderLibraryGrid();
    if (currentNineGridItemId === it.id) renderNineGrid();
    scheduleSave();
    if (opts.single && addedUrls.length === 1) {
      const idx = it.links.findIndex(l => l.url === addedUrls[0]);
      if (idx >= 0) requestLinkThumb(it.id, idx, { userInitiated: true, permGranted: true });
    } else {
      _fetchBatchThumbs(it.id, addedUrls);
    }
  }
  return addedUrls;
}

// 批量抓封面：传进来的链接都已确认可抓（五平台/已授权/刚授权通过），
// 排队限并发静默抓（最多 3 条同时），卡片逐个补上封面。
function _fetchBatchThumbs(itemId, urls) {
  (async () => {
    let i = 0;
    const worker = async () => {
      while (i < urls.length) {
        const url = urls[i++];
        const item = DB.items.find(x => x.id === itemId); if (!item) return;
        const idx = (item.links || []).findIndex(l => l.url === url);
        if (idx >= 0) await requestLinkThumb(itemId, idx, { silent: true, batch: true, permGranted: true });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  })();
}

// 添加链接统一入口：先分类——大陆黑名单跳过、重复跳过、五平台/已授权直接加、
// 没授权的其他网站汇总弹插件自己的弹窗。opts.single 表示单条（提示口径不同），
// opts.onDone(result) 在全部处理完（含授权弹窗决定后）回调汇总提示。
// 单次最多加 100 条（审计 L-05，用户定）：粘超过 100 条，超出的直接不加，
// 汇总提示写清超出几条；100 条以内和单条行为不变。
const MAX_LINKS_PER_BATCH = 100;
async function addLinksWithAuth(it, urls, opts) {
  opts = opts || {};
  const result = { added: 0, dup: 0, blocked: 0, unauthorized: 0, overLimit: 0 };
  if (!it || !urls || !urls.length) { if (opts.onDone) opts.onDone(result); return result; }
  if (urls.length > MAX_LINKS_PER_BATCH) {
    result.overLimit = urls.length - MAX_LINKS_PER_BATCH;
    urls = urls.slice(0, MAX_LINKS_PER_BATCH);
  }
  // 授权弹窗还开着时又粘了链接：排队等当前弹窗处理完再走，不叠弹窗不丢链接。
  if (__pendingLinkAuth) { __linkAuthQueue.push({ it, urls, opts }); return result; }
  it.links = it.links || [];
  const existing = new Set(it.links.map(l => l.url));
  const seen = new Set();
  const candidates = [];
  for (const url of urls) {
    if (existing.has(url) || seen.has(url)) { result.dup++; continue; }
    seen.add(url);
    if (isBlockedPlatform(url)) { result.blocked++; continue; }
    candidates.push(url);
  }
  const orderMap = new Map(candidates.map((u, i) => [u, i]));
  const immediate = [];
  const groups = new Map(); // pattern -> { pattern, host, urls }
  for (const url of candidates) {
    if (_isDefaultLinkHost(url)) { immediate.push(url); continue; }
    const pattern = _linkOriginPattern(url);
    if (!pattern) { result.unauthorized++; continue; }
    if (!groups.has(pattern)) groups.set(pattern, { pattern, host: _hostnameOf(url), urls: [] });
    groups.get(pattern).urls.push(url);
  }
  // 已授权的域名直接加，没授权的留给弹窗汇总。
  const pendingGroups = [];
  await Promise.all(Array.from(groups.values()).map(async (g) => {
    let granted = false;
    if (typeof chrome !== 'undefined' && chrome.permissions && chrome.permissions.contains) {
      granted = await chrome.permissions.contains({ origins: [g.pattern] }).catch(() => false);
    }
    if (granted) immediate.push(...g.urls); else pendingGroups.push(g);
  }));
  immediate.sort((a, b) => orderMap.get(a) - orderMap.get(b));
  pendingGroups.sort((a, b) => orderMap.get(a.urls[0]) - orderMap.get(b.urls[0]));
  if (immediate.length) result.added += _addLinksNow(it, immediate, { single: !!opts.single, orderMap }).length;
  if (!pendingGroups.length) { if (opts.onDone) opts.onDone(result); return result; }
  __pendingLinkAuth = {
    itemId: it.id, groups: pendingGroups,
    patterns: pendingGroups.map(g => g.pattern),
    pendingUrls: pendingGroups.flatMap(g => g.urls),
    result, opts, orderMap
  };
  _openLinkAuthModal(__pendingLinkAuth);
  return result;
}

function _openLinkAuthModal(ctx) {
  const listEl = document.getElementById('link-auth-list');
  if (listEl) {
    // 同一域名不同协议（http/https）合并成一行显示，条数相加。
    const byHost = new Map();
    for (const g of ctx.groups) byHost.set(g.host, (byHost.get(g.host) || 0) + g.urls.length);
    listEl.innerHTML = Array.from(byHost.entries()).map(([host, n]) =>
      `<div class="link-auth-row"><span class="link-auth-host">${escapeHtml(host)}</span>` +
      `<span class="link-auth-count">${n} 条链接</span></div>`).join('');
  }
  const modal = document.getElementById('link-auth-modal');
  if (modal) modal.classList.add('show');
}

function _closeLinkAuthModal() {
  const modal = document.getElementById('link-auth-modal');
  if (modal) modal.classList.remove('show');
}

function _finishLinkAuth(ctx) {
  if (ctx.opts && ctx.opts.onDone) ctx.opts.onDone(ctx.result);
  const next = __linkAuthQueue.shift();
  if (next) addLinksWithAuth(next.it, next.urls, next.opts);
}

// 点「不添加」或叉叉：没授权的链接全部不加入，汇总提示跳过条数。
function cancelLinkAuthModal() {
  const ctx = __pendingLinkAuth; if (!ctx) { _closeLinkAuthModal(); return; }
  __pendingLinkAuth = null;
  _closeLinkAuthModal();
  ctx.result.unauthorized += ctx.pendingUrls.length;
  _finishLinkAuth(ctx);
}

// 点「授权并添加」：先关自己的弹窗，再触发浏览器自带的权限确认窗
// （申请必须在点击手势里同步发出，所以 request 之前不许 await）。
// 浏览器里点允许才把链接加上并抓封面，点拒绝则全部不加。
async function confirmLinkAuthModal() {
  const ctx = __pendingLinkAuth; if (!ctx) { _closeLinkAuthModal(); return; }
  __pendingLinkAuth = null;
  _closeLinkAuthModal();
  let granted = false;
  if (typeof chrome !== 'undefined' && chrome.permissions && chrome.permissions.request) {
    granted = await chrome.permissions.request({ origins: ctx.patterns }).catch(() => false);
  }
  if (granted) {
    const it = DB.items.find(x => x.id === ctx.itemId);
    const added = it ? _addLinksNow(it, ctx.pendingUrls, { single: !!ctx.opts.single, orderMap: ctx.orderMap }) : [];
    ctx.result.added += added.length;
    ctx.result.dup += ctx.pendingUrls.length - added.length;
  } else {
    ctx.result.unauthorized += ctx.pendingUrls.length;
  }
  _finishLinkAuth(ctx);
}

function _batchAddSummaryToast(result) {
  const parts = [`已添加 ${result.added} 条链接`];
  if (result.overLimit) parts.push(`超过单次上限 ${MAX_LINKS_PER_BATCH} 条，超出 ${result.overLimit} 条未添加`);
  if (result.dup) parts.push(`跳过重复 ${result.dup} 条`);
  if (result.blocked) parts.push(`大陆网址不支持 ${result.blocked} 条`);
  if (result.unauthorized) parts.push(`未授权跳过 ${result.unauthorized} 条`);
  showToast('🔗 ' + parts.join('，'), result.added ? 'success' : 'warning');
}

function addLinkFromInput() {
  const input = document.getElementById('link-input');
  const v = input.value.trim(); if(!v) return;
  const errBox = document.getElementById('tiktok-error');
  const it = DB.items.find(x=>x.id===selectedId); if(!it) return;
  // 🆕 v1.7.2：一次粘多条（或混在文字里）批量识别添加；
  // 没授权的其他网站汇总弹授权弹窗，不授权不添加。单条保持原提示口径。
  const urls = extractUrlsFromText(v);
  if (urls.length > 1 || (urls.length === 1 && urls[0] !== v)) {
    input.value=''; input.classList.remove('error'); errBox.style.display='none';
    _autoGrowLinkInput();
    addLinksWithAuth(it, urls, { onDone: _batchAddSummaryToast });
    return;
  }
  if(isBlockedPlatform(v)) { input.classList.add('error'); errBox.textContent = '⛔ 不支持粘贴大陆的网址'; errBox.style.display='block'; return; }
  it.links=it.links||[];
  // 重复检测：同一素材下不允许添加重复链接
  if (it.links.some(l => l.url === v)) {
    input.classList.add('error');
    errBox.textContent = '⚠️ 该链接已存在，不允许重复添加';
    errBox.style.display='block';
    return;
  }
  input.value=''; input.classList.remove('error'); errBox.style.display='none'; _autoGrowLinkInput();
  addLinksWithAuth(it, [v], { single: true, onDone: (result) => {
    if (result.unauthorized) showToast('⚠️ 未授权访问该网站，链接未添加', 'warning');
  } });
}

// 🆕 v1.7.2：添加链接框改多行（一次粘多条不被单行框截断），
// 回车添加、Shift+回车换行；内容多时框自动长高（最多 90px，超出滚动）。
function _autoGrowLinkInput() {
  const input = document.getElementById('link-input'); if (!input) return;
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 90) + 'px';
}
if (document.getElementById('link-input')) {
  const _linkInput = document.getElementById('link-input');
  _linkInput.addEventListener('input', _autoGrowLinkInput);
  _linkInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addLinkFromInput(); }
  });
}
function removeLink(i) {
  const it = DB.items.find(x => x.id === selectedId); if (!it) return;
  pushUndoSnapshot(it.id, '删除链接');
  it.links.splice(i, 1);
  // 🆕 2026-12-01：删掉的正是封面链接，封面链接跟着清掉；详情、主页卡片、画廊都重画，主页卡片不再留着旧封面
  if (it.coverLinkUrl && !it.links.some(l => l.url === it.coverLinkUrl)) it.coverLinkUrl = '';
  touchRecent(it.id);
  renderDetailPanel(); renderLibraryGrid();
  if (currentNineGridItemId === it.id) renderNineGrid();
  scheduleSave();
}

// 🆕 2026-11-30：链接封面缩略图——把链接发给后台 Service Worker 抓公开封面（og:image 等），
// 抓到的地址存在链接记录里（thumb / thumbStatus / thumbFetchedAt），画廊里按它显示。
// 🆕 v1.7.2：没抓到封面的链接，打开画廊/详情就静默补抓（以前失败后 24 小时不重试，
// 封面会一直空白，用户只能删掉重贴）；同一条链接同一会话最多试一次、
// 两次尝试间隔至少 30 分钟，防刷、防被平台限流。封面图地址过期（加载失败）也走同一流程。
const _linkThumbInflight = new Set();
const _linkThumbSessionTried = new Set();
const THUMB_RETRY_COOLDOWN = 30 * 60 * 1000;
// 🆕 v1.7.2：链接抓封面新规矩——脸书、IG、推特(X)、YouTube、Pinterest 五平台
// 默认支持（manifest 里写死授权）；其他网站第一次贴时先弹插件自己的弹窗汇总，
// 授权后才添加并抓封面，不授权不添加。静默补抓（打开详情/画廊）不弹授权，
// 只抓已授权的网站，库里旧链接没授权保留数据不抓。
const DEFAULT_LINK_DOMAINS = [
  'facebook.com','fb.com','fb.watch','instagram.com','x.com','twitter.com',
  'youtube.com','youtu.be','pinterest.com','pinterest.co.uk','pinterest.ca',
  'pinterest.com.au','pinterest.de','pinterest.fr','pinterest.es','pinterest.it','pin.it'
];
function _isDefaultLinkHost(url) {
  const h = _hostnameOf(String(url || ''));
  return !!h && DEFAULT_LINK_DOMAINS.some(d => h === d || h.endsWith('.' + d));
}
function _linkOriginPattern(url) {
  try { const u = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url); return u.protocol + '//' + u.hostname + '/*'; }
  catch (e) { return null; }
}
function thumbFailText(reason) {
  switch (reason) {
    case 'login-required': return '对方没提供公开封面，可能要登录才能看';
    case 'timeout': return '对方网站超时没响应';
    case 'invalid-url': return '链接格式不对';
    case 'fetch-failed': return '连不上对方网站';
    case 'no-thumb': return '没找到公开封面';
    case 'blocked-host': return '该地址不抓取封面';
    default:
      if (typeof reason === 'string' && reason.indexOf('http-') === 0) return '对方网站返回 ' + reason.slice(5);
      return '没找到公开封面';
  }
}
async function requestLinkThumb(itemId, linkIdx, opts) {
  const silent = !!(opts && opts.silent);
  const item = DB.items.find(x => x.id === itemId); if (!item) return;
  const link = (item.links || [])[linkIdx]; if (!link) return;
  // 存着的封面图是内网地址（旧数据/导入备份塞的）：丢弃不用，走补抓重新抓一张。
  if (link.thumb && !_isSafeThumbUrl(link.thumb)) { delete link.thumb; link.thumbBroken = false; }
  const needThumb = !link.thumb || !!link.thumbBroken;
  // 🆕 2026-12-01：作者名没读到过、或上次读失败已超过 24 小时，就再读一次——
  // 哪怕封面已经有了（老链接只有封面、没有作者名，也要补读一次作者名）。
  // authorParserVersion 用于让旧版本曾跳过 IG 作者名读取的记录，在本次升级后补读一次。
  const needAuthor = !_isUnreliableNamePlatform(link.url) && !link.authorName &&
    (link.authorParserVersion !== 2 || !(link.authorFetchedAt && Date.now() - link.authorFetchedAt < 24 * 3600 * 1000));
  if (!needThumb && !needAuthor) return;
  // 静默补抓的节流：同一会话试过就不再试；上次失败未满 30 分钟也不重试
  // （封面图刚失效触发的补抓带 force，不受冷却限制，但仍受同会话一次限制）。
  if (silent && !(opts && opts.batch) && _linkThumbSessionTried.has(link.url)) return;
  if (silent && !(opts && opts.force) && needThumb && link.thumbStatus === 'failed' &&
      link.thumbFetchedAt && Date.now() - link.thumbFetchedAt < THUMB_RETRY_COOLDOWN) return;
  const url = link.url; if (!url || _linkThumbInflight.has(url)) return;
  // 🆕 v1.7.2：大陆网址不抓封面（库里已有的旧链接也不抓，数据保留）。
  if (isBlockedPlatform(url)) return;
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
  // 🆕 v1.7.2：非五平台网站先确认授权。新添加的链接在加入前已走完授权流程
  // （addLinksWithAuth），这里带 permGranted 直接抓；静默补抓只查是否已授权，
  // 没授权就跳过、不弹窗（库里旧链接保留数据）。
  let _permPromise = null;
  if (!_isDefaultLinkHost(url) && chrome.permissions && !(opts && opts.permGranted)) {
    const pattern = _linkOriginPattern(url);
    if (!pattern) return;
    _permPromise = (opts && opts.userInitiated)
      ? chrome.permissions.request({ origins: [pattern] }).catch(() => false)
      : chrome.permissions.contains({ origins: [pattern] }).catch(() => false);
  }
  _linkThumbInflight.add(url);
  try {
    if (_permPromise && !(await _permPromise)) {
      if (opts && opts.userInitiated && !silent) showToast('⚠️ 未授权访问该网站，未抓取封面', 'warning');
      return;
    }
    _linkThumbSessionTried.add(url);
    const res = await chrome.runtime.sendMessage({ type: 'fetch-link-thumb', url });
    // 作者名和封面图同一趟回来：作者名读到了就存下来（详情和画廊的名字都靠它），
    // 没封面但读到了作者名也不丢——作者名照样存。
    if (res && res.author && !_isUnreliableNamePlatform(url)) { link.authorName = res.author; link.authorStatus = 'ok'; }
    else { link.authorStatus = 'failed'; }
    link.authorFetchedAt = Date.now();
    link.authorParserVersion = 2;
    // 抓回来的封面图地址再过一道内网校验（审计 L-04，后台已拦、这里兜底）：
    // 内网地址丢弃不用，按没抓到处理，图标占位、之后走补抓。
    const gotThumb = !!(res && res.ok && res.thumb && _isSafeThumbUrl(res.thumb));
    if (gotThumb) {
      link.thumb = res.thumb; link.thumbStatus = 'ok'; link.thumbFetchedAt = Date.now();
      link.thumbBroken = false; delete link.thumbBrokenAt;
    } else if (needThumb) {
      link.thumbStatus = 'failed'; link.thumbFetchedAt = Date.now();
      if (!silent) showToast(`⚠️ ${detectPlatform(url).key} 链接拿不到封面图（${thumbFailText(res && res.reason)}），先用图标占位`, 'warning');
    }
    scheduleSave();
    if (currentNineGridItemId === itemId) renderNineGrid();
    // 🆕 v1.7.2：补抓成功后原地更新——这条成了素材封面（包括第一条补抓成功、
    // 封面从顶上的第二条换回第一条）就刷新主页卡片；正在看详情也一起刷新
    // （头像换封面图、作者名更新）。renderLibraryGrid 内部会连详情一起重画。
    if (res && ((gotThumb && getItemCoverLink(item) === link) ||
        (selectedId === itemId && (gotThumb || res.author)))) {
      renderLibraryGrid();
    }
  } catch (e) {
    link.authorStatus = 'failed'; link.authorFetchedAt = Date.now(); link.authorParserVersion = 2;
    if (needThumb) { link.thumbStatus = 'failed'; link.thumbFetchedAt = Date.now(); }
    scheduleSave();
  } finally { _linkThumbInflight.delete(url); }
}

function copyAllLinks() {
  const item = (DB.items).find(x=>x.id===selectedId);
  if(!item || !item.links || item.links.length === 0) return showToast('此项目节点暂无任何外部链接信标', 'warning');
  navigator.clipboard.writeText(item.links.map(l=>l.url).join('\n')).then(() => showToast('✅ 节点内所有关联外链已一键复制')).catch(()=>showToast('浏览器限制了本次复制操作','error'));
}

// 安全审计 2026-11-26（S-05）：只许打开 http(s) 外链。直接 window.open(用户存的链接) 会放行 javascript: 等危险协议，
// 且不加 noopener 会让对方页面拿到 window.opener。非法协议直接拦下不打开。
function openExternalLink(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) { showToast('⚠️ 仅支持打开 http(s) 链接', 'warning'); return; }
  // 🆕 v1.7.2：扩展里优先用 chrome.tabs.create 开新标签页（有 tabs 权限，
  // 不受弹窗拦截影响）；不在扩展环境或调用失败时回落 window.open。
  if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
    try {
      const p = chrome.tabs.create({ url });
      if (p && p.catch) p.catch(() => window.open(url, '_blank', 'noopener'));
      return;
    } catch (e) { /* 回落下面 */ }
  }
  window.open(url, '_blank', 'noopener');
}

function copySingleLink(idx) {
  const item = (DB.items).find(x=>x.id===selectedId);
  const link = item && (item.links||[])[idx]; if(!link) return;
  navigator.clipboard.writeText(link.url).then(() => showToast('✅ 链接已复制')).catch(()=>showToast('浏览器限制了本次复制操作','error'));
}

async function uploadShots() { if (!dirHandle) { showToast('尚未连接本地文件夹，无法自动保存，请先在左侧连接文件夹', 'error'); return; } document.getElementById('shot-file-input').click(); }

async function handleShotUpload(e) {
  const files = Array.from(e.target.files); const item = DB.items.find(i => i.id === selectedId); if (!item || !files.length) return;
  item.shots = item.shots || []; let count = 0;
  
  if (dirHandle) {
    const itemDir = await getDirHandleByPath(dirHandle, getItemFolderPath(item), true);
    let seq = item.shots.filter(s => s.type !== 'reel').length + 1;
    const newShots = [];
    for (const f of files) {
      const sId = uid(); const ext = (f.name.split('.').pop() || 'jpg').toLowerCase();
      const shot = { id: sId, ext, pinned: false, addedAt: Date.now() };
      let fName = buildShotFileName(item, shot, seq);
      try {
        const fh = await itemDir.getFileHandle(fName, { create: true });
        const w = await fh.createWritable(); await w.write(f); await w.close();
        shot.fileName = fName;
        newShots.push(shot);
        // 2026-11-27：显示用的地址必须从刚写好的那份文件生成，不能拿桌面原文件 f——
        // 原文件一删，blob: 地址就失效，详情面板再打开就是空白（缓存还留着失效地址）。
        setShotBlob(sId, await fh.getFile()); count++; seq++;
      } catch(err) {}
    }
    // 🆕 2026-11-30：新图按当前排序方式放队首还是队尾（最新在前就放最前面），整批一起放
    appendShotsBySort(item, newShots);
    if (count > 0 && !item.shots.some(s => s.pinned)) item.shots[0].pinned = true;
    e.target.value = ''; renderDetailPanel(); renderLibraryGrid();
    // 实时刷新素材预览（九宫格）弹窗，无需手动重进
    if (document.getElementById('nine-grid-modal') && document.getElementById('nine-grid-modal').classList.contains('show') && currentNineGridItemId === item.id) {
      renderNineGrid(); updateNineGridToolbar();
    }
    if (count > 0) touchRecent(item.id);
    scheduleSave(); showToast(`✅ 解压完成，共导入 ${count} 张图片`);
  }
}

// 核心修复：仅"外部文件"拖入（本地文件管理器 / 剪贴板文件）才触发全局入库提示与逻辑
// 🆕 v1.4：整块「外部文件拖拽入库」功能已按需求下线（拖入图片不再自动物理存档）。
// 原因：放大图片查看时用鼠标左右拖动会误触这套逻辑。如需要文件级入库，请使用「新增素材档案」弹窗里的正常选择/粘贴上传方式。

// 🆕 v1.3：设为封面时，把该图片真正移到 shots 数组最前面（而不仅仅打个 pinned 标记），
// 这样九宫格画廊、大图浏览等任何按数组顺序展示的地方，封面图都会始终排在第一张
function setPinnedShotAndReorder(item, idx) {
  if (!item || !item.shots || idx < 0 || idx >= item.shots.length) return;
  const [shot] = item.shots.splice(idx, 1);
  shot.pinned = true;
  item.shots.forEach(s => { s.pinned = false; });
  item.shots.unshift(shot);
  // 🆕 2026-11-30：点了图片的“设为封面”，链接封面就让位
  item.coverLinkUrl = '';
}

function pinShot(idx) { const it=DB.items.find(x=>x.id===selectedId); if(it && it.shots && idx >= 0 && idx < it.shots.length) { setPinnedShotAndReorder(it, idx); touchRecent(it.id); renderDetailPanel(); renderLibraryGrid(); scheduleSave(); } }

async function deleteCurrentItem(isCtx = false) {

  const id = isCtx ? ctxCardId : selectedId; const item = DB.items.find(i => i.id === id); if (!item) return;
  // 2026-11-27：原生 confirm() 改走插件通用确认弹窗。
  openGenericConfirm({ title: '删除操作', body: '即将删除 1 项内容，移至回收站。', confirmLabel: '确定删除', danger: true, onConfirm: async () => {
    const trashObj = { id: uid(), type: 'item', data: item, deletedAt: Date.now() };
    if (dirHandle) await moveFs(dirHandle, getItemFolderPath(item), `已删除（回收站）/${sanitizeName(item.title)}_${item.id}`, false);
    DB.trash.push(trashObj); DB.items = DB.items.filter(i => i.id !== item.id);
    forgetRecent(item.id);
    if(selectedId === id) selectedId = null;
    renderLibrary(); scheduleSave(); showToast('记录连带原图已安全封存在系统回收站内');
  }});
}

async function deleteShot(idx) {

  const item = DB.items.find(i => i.id === selectedId); if (!item) return;
  const shot = item.shots[idx];
  const trashObj = { id: uid(), type: 'shot', data: shot, originalItemId: item.id, originalTitle: item.title, deletedAt: Date.now() };
  if (dirHandle && shot.type !== 'reel') await moveFs(dirHandle, `${getItemFolderPath(item)}/${shotFileName(shot)}`, `已删除（回收站）/${shotTrashFileName(shot)}`, true);
  
  DB.trash.push(trashObj); item.shots.splice(idx, 1);
  if (item.shots.length > 0 && !item.shots.some(s => s.pinned)) item.shots[0].pinned = true;
  touchRecent(item.id);
  renderDetailPanel(); renderLibraryGrid(); scheduleSave(); showToast('该图片已移入回收站');
}

const SORT_LABELS = {
  'default': '排序方式', 'name-asc': '名字 A-Z', 'name-desc': '名字 Z-A',
  'count-desc': '数量：多→少', 'count-asc': '数量：少→多',
  'created-desc': '日期：新→旧', 'created-asc': '日期：旧→新',
  'recent': '最近使用优先'
};
function toggleSortDropdown(e) {
  // 注意：全局有一个 document 级别的 click 监听器会在每次点击后关闭所有 .ctx-menu（用于点击外部收起菜单）。
  // 该监听器和本函数都绑定在 document 上，仅 stopPropagation() 无法阻止"同一节点上、按注册顺序排在后面"的
  // 监听器执行，导致菜单刚被打开又被立刻关闭（表现为点击排序按钮没有反应）。
  // 用 stopImmediatePropagation() 阻止本次点击事件继续触发其他监听器，才能让菜单正常保持打开。
  e.stopPropagation();
  if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  const dd = document.getElementById('sort-dropdown'); if (!dd) return;
  const isShown = dd.classList.contains('show');
  document.querySelectorAll('.ctx-menu').forEach(m => m.classList.remove('show'));
  if (!isShown) dd.classList.add('show');
}
function applySortMode(mode) {
  DB.settings.sortMode = mode;
  const lbl = document.getElementById('sort-btn-label'); if (lbl) lbl.textContent = SORT_LABELS[mode] || '排序方式';
  if(document.getElementById('sort-dropdown')) document.getElementById('sort-dropdown').classList.remove('show');
  scheduleSave(); renderLibraryGrid();
}
function sortItemsList(items, mode) {
  const arr = items.slice();
  switch (mode) {
    case 'name-asc': return arr.sort((a,b) => (a.title||'').localeCompare(b.title||'', 'zh'));
    case 'name-desc': return arr.sort((a,b) => (b.title||'').localeCompare(a.title||'', 'zh'));
    case 'count-desc': return arr.sort((a,b) => (b.shots||[]).length - (a.shots||[]).length);
    case 'count-asc': return arr.sort((a,b) => (a.shots||[]).length - (b.shots||[]).length);
    case 'created-desc': return arr.sort((a,b) => (b.createdAt||0) - (a.createdAt||0));
    case 'created-asc': return arr.sort((a,b) => (a.createdAt||0) - (b.createdAt||0));
    case 'recent': {
      // 🆕 v1.5-fix：预建 Map 查排名，不再每次比较都 indexOf（见 A-05）。
      const rankMap = new Map((DB.recent || []).map((id, i) => [id, i]));
      return arr.sort((a,b) => {
        const ra = rankMap.has(a.id) ? rankMap.get(a.id) : Infinity;
        const rb = rankMap.has(b.id) ? rankMap.get(b.id) : Infinity;
        return ra - rb;
      });
    }
    default: return arr;
  }
}

/* ═══════════════════════════════════════════════════════
   CONTEXT MENU ENGINE (全局右键菜单定位调度系统) ← 核心修复
═══════════════════════════════════════════════════════ */
function showContextMenu(e, menuId, id) {
  e.preventDefault();
  e.stopPropagation();
  // 先隐藏所有已展开的菜单
  document.querySelectorAll('.ctx-menu').forEach(m => m.classList.remove('show'));
  // 设置目标 ID 上下文
  if (menuId === 'ctx-cat' && id) ctxCatId = id;
  if (menuId === 'ctx-card' && id) { ctxCardImgId = id; ctxCardId = id; }
  // 修复：如果当前正停留在某个具体分类目录内，主界面空白处右键不再显示"新建分类目录"，
  // 只保留"登记全新素材"（并会智能预选当前目录，见 openAddModal），避免用户重复选择目录
  if (menuId === 'ctx-grid') {
    const newCatItem = document.querySelector('#ctx-grid .ctx-item[data-act="__h91"]');
    if (newCatItem) newCatItem.style.display = (currentFilter && currentFilter.type === 'category') ? 'none' : 'flex';
  }
  // 🆕 v1.3：九宫格右键菜单——多选时把"另存到桌面"文案换成"打包导出选中项(N)"，避免用户以为批量导出只能走顶部工具栏按钮
  if (menuId === 'ctx-nine') {
    const saveLabel = document.getElementById('ctx-nine-save-label');
    const isBatch = nineGridSelectedIds.size > 1 && nineGridSelectedIds.has(nineCtxCurrentIdx);
    if (saveLabel) {
      saveLabel.innerHTML = isBatch
        ? `<i class="ti ti-package"></i> 打包导出选中项 (${nineGridSelectedIds.size})`
        : `<i class="ti ti-download"></i> 将此图另存到桌面`;
    }
    // 2026-11-30：多选时扔进回收站也是批量操作，文案跟着选中的张数变，单张时才写“这张图”
    const trashItem = document.getElementById('ctx-nine-trash-item');
    if (trashItem) {
      trashItem.innerHTML = isBatch
        ? `<i class="ti ti-trash"></i> 把这 ${nineGridSelectedIds.size} 张图扔进回收站`
        : `<i class="ti ti-trash"></i> 把这张图扔进回收站`;
    }
    // 复制剪贴板 / 设为封面 只支持单张操作，多选时隐藏这两项，避免误导
    const copyItem = document.getElementById('ctx-nine-copy-item');
    const pinItem = document.getElementById('ctx-nine-pin-item');
    if (copyItem) copyItem.style.display = isBatch ? 'none' : 'flex';
    if (pinItem) pinItem.style.display = isBatch ? 'none' : 'flex';
  }
  // 🆕 2026-11-30：链接右键菜单——有封面图才能“设为封面”，已经是封面时只显示“取消封面”
  // 🆕 2026-12-01：多选时复制／打开／删除三项都按选中的条数批量处理（跟图片右键菜单一样）
  if (menuId === 'ctx-link') {
    const item = DB.items.find(i => i.id === currentNineGridItemId);
    const link = item && (item.links || []).find(l => l.url === linkCtxUrl);
    const hasThumb = !!(link && link.thumb && /^https?:\/\//i.test(link.thumb));
    const isCover = !!(item && item.coverLinkUrl === linkCtxUrl);
    const targets = getLinkCtxTargets();
    const isBatch = targets.length > 1;
    const copyItem = document.getElementById('ctx-link-copy-item');
    if (copyItem) copyItem.innerHTML = isBatch ? `<i class="ti ti-copy"></i> 批量复制 ${targets.length} 个链接` : `<i class="ti ti-copy"></i> 复制链接`;
    const openItem = document.getElementById('ctx-link-open-item');
    if (openItem) openItem.innerHTML = isBatch ? `<i class="ti ti-external-link"></i> 批量打开 ${targets.length} 个链接` : `<i class="ti ti-external-link"></i> 在新标签页打开`;
    const delItem = document.getElementById('ctx-link-del-item');
    if (delItem) delItem.innerHTML = isBatch ? `<i class="ti ti-trash"></i> 删除这 ${targets.length} 条链接` : `<i class="ti ti-trash"></i> 删除这条链接`;
    const pinItem = document.getElementById('ctx-link-pin-item');
    const unpinItem = document.getElementById('ctx-link-unpin-item');
    if (pinItem) pinItem.style.display = (!isBatch && hasThumb && !isCover) ? 'flex' : 'none';
    if (unpinItem) unpinItem.style.display = (!isBatch && isCover) ? 'flex' : 'none';
  }
  const menu = document.getElementById(menuId);
  if (!menu) return;
  // 先显示再定位（需要知道菜单尺寸）
  menu.classList.add('show');
  let x = e.clientX, y = e.clientY;
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  // 防止菜单超出视口边界
  requestAnimationFrame(() => {
    const r = menu.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) menu.style.left = (x - r.width) + 'px';
    if (r.bottom > window.innerHeight - 8) menu.style.top = (y - r.height) + 'px';
  });
}

// 分类目录右键 → 修改名称
function ctxRename() {
  if(document.getElementById('ctx-cat')) document.getElementById('ctx-cat').classList.remove('show');
  const cat = DB.categories.find(c => c.id === ctxCatId);
  if (!cat) return;
  if(document.getElementById('cat-modal-title')) document.getElementById('cat-modal-title').textContent = '修改分类名称';
  if(document.getElementById('f-cat-name')) document.getElementById('f-cat-name').value = cat.name;
  if(document.getElementById('cat-modal')) document.getElementById('cat-modal').classList.add('show');
}

// 分类目录右键 → 强制删除
async function ctxDelete() {
  if(document.getElementById('ctx-cat')) document.getElementById('ctx-cat').classList.remove('show');
  const cat = DB.categories.find(c => c.id === ctxCatId);
  if (!cat) return;
  // 2026-11-27：原生 confirm() 改走插件通用确认弹窗。
  openGenericConfirm({ title: '删除操作', body: `确定删除分类「${cat.name}」？该分类下的素材将变为「未分类」，文件不会被删除。`, confirmLabel: '确定删除', danger: true, onConfirm: () => {
  const affectedCount = DB.items.filter(it => it.categoryId === ctxCatId).length;
  DB.items.forEach(it => { if (it.categoryId === ctxCatId) it.categoryId = ''; });
  DB.categories = DB.categories.filter(c => c.id !== ctxCatId);
  if (currentFilter.type === 'category' && currentFilter.value === ctxCatId) currentFilter = { type: 'all' };
  ctxCatId = null;
  scheduleSave(); renderLibrary(); showToast('✅ 分类目录已强制清除');
  }});
}

// 卡片右键 → 编辑属性
function cardCtxEdit() {
  if(document.getElementById('ctx-card')) document.getElementById('ctx-card').classList.remove('show');
  openEditModal(true);
}

/* ═══════════════════════════════════════════════════════
   IMPORT ENGINE (数据导入与图片粘贴系统)
═══════════════════════════════════════════════════════ */
function openImport() {
  if(document.getElementById('import-modal')) document.getElementById('import-modal').classList.add('show');
}

function triggerImportJSON() {
  const inp = document.getElementById('import-json-input');
  if(inp) inp.click();
}

function triggerImportWSJSON() {
  const inp = document.getElementById('import-ws-json-input');
  if(inp) inp.click();
}

async function handleImportJSON(e) {
  const file = e.target.files[0]; if (!file) return;
  if (file.size > 50 * 1024 * 1024) { e.target.value = ''; showToast('❌ 文件太大（超过 50MB），不是正常的素材备份', 'error'); return; }
  try {
    const text = await file.text();
    const data = safeJsonParse(text);
    const itemCount = (data.items || []).length;
    const catCount = (data.categories || []).length;
    // 2026-11-27：原生 confirm() 改走插件通用确认弹窗；取消时清空文件选择。
    const _importInput = e.target;
    openGenericConfirm({ title: '导入确认', body: `检测到 ${itemCount} 条素材 / ${catCount} 个分类。已存在相同 ID 的记录将被自动跳过，安全合并。`, confirmLabel: '确定导入', danger: false,
      onConfirm: () => {
        let newItems = 0, newCats = 0;
        if (Array.isArray(data.categories)) {
          data.categories.map(sanitizeCategoryRecord).filter(Boolean).forEach(c => { if (!DB.categories.find(x => x.id === c.id)) { DB.categories.push(c); newCats++; } });
        }
        if (Array.isArray(data.items)) {
          data.items.map(sanitizeItemRecord).filter(Boolean).forEach(it => { if (!DB.items.find(x => x.id === it.id)) { DB.items.unshift(it); newItems++; } });
        }
        _importInput.value = '';
        if(document.getElementById('import-modal')) document.getElementById('import-modal').classList.remove('show');
        scheduleSave(); renderLibrary();
        showToast(`✅ 成功导入 ${newItems} 条素材、${newCats} 个分类`);
      },
      onCancel: () => { _importInput.value = ''; }
    });
  } catch(err) {
    e.target.value = '';
    showToast('❌ JSON 文件解析失败：格式不匹配或文件已损坏', 'error');
  }
}

async function handleImportWSJSON(e) {
  const file = e.target.files[0]; if (!file) return;
  if (file.size > 50 * 1024 * 1024) { e.target.value = ''; showToast('❌ 文件太大（超过 50MB），不是正常的工作台备份', 'error'); return; }
  try {
    const text = await file.text();
    const data = safeJsonParse(text);
    if (!data.workspace || typeof data.workspace !== 'object') { e.target.value = ''; showToast('❌ 文件格式不正确，非工作台备份文件', 'error'); return; }
    // 🆕 v1.7.2：工作台字段形状校验，不是数组/对象的丢弃，防渲染崩溃
    ['scripts','tasks','notes','intakes','order'].forEach(k => { if (data.workspace[k] !== undefined && !Array.isArray(data.workspace[k])) delete data.workspace[k]; });
    ['weekly','collapsed'].forEach(k => { if (data.workspace[k] !== undefined && (typeof data.workspace[k] !== 'object' || data.workspace[k] === null || Array.isArray(data.workspace[k]))) delete data.workspace[k]; });
    // 2026-11-27：原生 confirm() 改走插件通用确认弹窗；取消时清空文件选择。
    const _wsInput = e.target;
    openGenericConfirm({ title: '导入确认', body: '当前工作台数据将被此备份覆盖。', confirmLabel: '确定导入', danger: false,
      onConfirm: () => {
        WS = Object.assign(WS, data.workspace);
        _wsInput.value = '';
        if(document.getElementById('import-modal')) document.getElementById('import-modal').classList.remove('show');
        scheduleSave();
        showToast('✅ 工作台数据已成功恢复');
      },
      onCancel: () => { _wsInput.value = ''; }
    });
  } catch(err) {
    e.target.value = '';
    showToast('❌ 工作台备份文件解析失败', 'error');
  }
}

// 全局监听 Ctrl+V 粘贴图片（选中素材后在主库界面直接生效）
document.addEventListener('paste', async (e) => {
  if (currentView !== 'lib' || !selectedId) return;
  const active = document.activeElement;
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
  const clipItems = e.clipboardData ? Array.from(e.clipboardData.items) : [];
  const imgItems = clipItems.filter(i => i.type.startsWith('image/'));

  // 修复3：剪贴板粘贴的是纯文本链接时，直接写入"外部网址关联视频链接"栏位
  if (!imgItems.length) {
    // 🆕 v1.7.2：同步读剪贴板文本（不用 getAsString 回调），保住粘贴手势，
    // 这样其他网站第一次贴链接时能正常弹出授权窗。
    const v = ((e.clipboardData && e.clipboardData.getData('text/plain')) || '').trim();
    if (!v) return;
    // 🆕 v1.7.2：一次粘多条（或混在文字里）批量识别添加；没授权的其他网站
    // 汇总弹授权弹窗，不授权不添加。文本里没有网址保持原样不处理，避免误吞普通文本粘贴。
    const urls = extractUrlsFromText(v);
    if (!urls.length) return;
    const item = DB.items.find(i => i.id === selectedId); if (!item) return;
    if (urls.length > 1 || urls[0] !== v) {
      e.preventDefault();
      addLinksWithAuth(item, urls, { onDone: _batchAddSummaryToast });
      return;
    }
    if (isBlockedPlatform(v)) { showToast('❌ 不支持粘贴大陆的网址', 'error'); return; }
    item.links = item.links || [];
    if (item.links.some(l => l.url === v)) { showToast('该链接已存在，未重复添加', 'warning'); return; }
    e.preventDefault();
    addLinksWithAuth(item, [v], { single: true, onDone: (result) => {
      if (result.added) showToast(`🔗 已将剪贴板链接关联到「${item.title}」`);
      else if (result.unauthorized) showToast('⚠️ 未授权访问该网站，链接未添加', 'warning');
    } });
    return;
  }
  e.preventDefault();

  // 核心要求：未连接本地文件夹，一律不允许保存/入库任何素材图片
  if (!dirHandle) { showToast('🚨 必须先连接本地文件夹，才能粘贴图片入库！', 'error'); return; }

  const item = DB.items.find(i => i.id === selectedId); if (!item) return;
  item.shots = item.shots || [];
  let count = 0;
  let seq = item.shots.filter(s => s.type !== 'reel').length + 1;
  const newShots = [];

  for (const ci of imgItems) {
    const file = ci.getAsFile(); if (!file) continue;
    const sId = uid();
    const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    const shot = { id: sId, ext, pinned: false, addedAt: Date.now() };

    // 强制写入物理文件（不再降级为 dataUrl 存入 JSON）
    try {
      const itemDir = await getDirHandleByPath(dirHandle, getItemFolderPath(item), true);
      const fName = buildShotFileName(item, shot, seq);
      const fh = await itemDir.getFileHandle(fName, { create: true });
      const w = await fh.createWritable(); await w.write(file); await w.close();
      shot.fileName = fName;
      newShots.push(shot);
      // 2026-11-27：显示用的地址必须从刚写好的那份文件生成，不能拿剪贴板原文件（见上传处同款修复）。
      setShotBlob(sId, await fh.getFile());
      count++; seq++;
    } catch(err) {}
  }

  if (count > 0) {
    // 🆕 2026-11-30：新图按当前排序方式放队首还是队尾（最新在前就放最前面），整批一起放
    appendShotsBySort(item, newShots);
    if (!item.shots.some(s => s.pinned)) item.shots[0].pinned = true;
    touchRecent(item.id);
    renderDetailPanel(); renderLibraryGrid();
    // 实时刷新素材预览（九宫格）弹窗，无需手动重进
    if (document.getElementById('nine-grid-modal') && document.getElementById('nine-grid-modal').classList.contains('show') && currentNineGridItemId === item.id) {
      renderNineGrid(); updateNineGridToolbar();
    }
    scheduleSave();
    showToast(`📋 已粘贴 ${count} 张图片到「${item.title}」`);
  }
});

// 主库卡片缩略图右键四项操作处理器
async function handleCardImgCtx(action) {
  if(document.getElementById('ctx-card-img')) document.getElementById('ctx-card-img').classList.remove('show');
  if (!ctxCardImgId) return;
  const item = DB.items.find(x => x.id === ctxCardImgId);
  if (!item) return;
  
  // 取封面图（首选 pinned，否则第一张非 reel）
  const shot = (item.shots || []).find(s => s.pinned && s.type !== 'reel')
            || (item.shots || []).find(s => s.type !== 'reel');
  
  if (action === 'save') {
    if (!shot) return showToast('该素材暂无图片可保存', 'warning');
    const url = await ensureOriginalBlob(item, shot) || window.blobCache[shot.id] || shot.dataUrl; // 🆕 v1.5：保存要原图
    if (!url) return showToast('图片资源未能读取，请确保已连接硬盘', 'warning');
    const a = document.createElement('a');
    a.href = url; a.download = `${sanitizeName(item.title)}.${cleanExt(shot.ext)}`; a.click();
    showToast('✅ 封面图已下载');
  }
  
  if (action === 'copy') {
    if (!shot) return showToast('该素材暂无图片可复制', 'warning');
    const url = await ensureOriginalBlob(item, shot) || window.blobCache[shot.id] || shot.dataUrl; // 🆕 v1.5：复制要原图
    if (!url) return showToast('图片资源未能读取，请确保已连接硬盘', 'warning');
    try {
      const img = new Image(); img.crossOrigin = 'anonymous'; img.src = url;
      img.onload = () => {
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        c.getContext('2d').drawImage(img, 0, 0);
        c.toBlob(b => navigator.clipboard.write([new ClipboardItem({'image/png': b})])
          .then(() => showToast('✅ 封面图已复制到剪贴板'))
          .catch(() => showToast('浏览器限制了剪贴板写入权限', 'error')));
      };
    } catch(e) { showToast('复制失败：' + e.message, 'error'); }
  }
  
  if (action === 'delete') {
    // 2026-11-27：原生 confirm() 改走插件通用确认弹窗。
    openGenericConfirm({ title: '删除操作', body: '即将删除 1 项内容，移至回收站。', confirmLabel: '确定删除', danger: true, onConfirm: async () => {
      const trashObj = { id: uid(), type: 'item', data: item, deletedAt: Date.now() };
      if (dirHandle) await moveFs(dirHandle, getItemFolderPath(item), `已删除（回收站）/${sanitizeName(item.title)}_${item.id}`, false);
      DB.trash.push(trashObj); DB.items = DB.items.filter(i => i.id !== item.id);
      forgetRecent(item.id);
      if (selectedId === ctxCardImgId) selectedId = null;
      ctxCardImgId = null;
      renderLibrary(); scheduleSave(); showToast('记录已移入回收站');
    }});
    return;
  }
}

/* ═══════════════════════════════════════════════════════
   VIEW 3: TRASH (物理防丢回收站)
═══════════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════════
   VIEW 4: ANALYTICS (全局数据透视分析中心)
═══════════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════════
   VIEW 5: TRASH (黑洞物理回收站修复与控制)
═══════════════════════════════════════════════════════ */
function renderTrashView() {
  const grid = document.getElementById('trash-grid');
  const e = document.getElementById('trash-empty-state');
  if(!grid || !e) return;
  
  const allT = DB.trash.slice().sort((a,b) => b.deletedAt - a.deletedAt);
  if(document.getElementById('trash-count')) document.getElementById('trash-count').textContent = allT.length + ' 项残骸';
  
  if (allT.length === 0) { grid.innerHTML = ''; e.style.display = 'flex'; updateTrashToolbar(); return; }
  e.style.display = 'none';
  
  grid.innerHTML = allT.map(t => {
    let title, imgHtml;
    if (t.type === 'item') {
      title = `[卡片崩塌] ${t.data.title}`;
      const pinned = (t.data.shots||[]).find(s=>s.pinned) || (t.data.shots||[])[0];
      imgHtml = pinned ? getShotImgHtml(pinned, '') : `<i class="ti ti-layout-grid" style="font-size:40px;color:var(--txm)"></i>`;
    } else {
      title = `[细胞碎片] 脱离自母体: ${t.originalTitle}`;
      imgHtml = getShotImgHtml(t.data, '');
    }
    const isSelected = trashSelectedIds.has(t.id);
    
    return `<div class="card trash-card ${isSelected ? 'trash-sel selected' : ''}" data-id="${escapeHtml(t.id)}" data-act="__h118" data-evt="click" data-act-args="${JSON.stringify([t.id]).replace(/"/g, "&quot;")}">
      <div class="trash-cb-wrap"><input type="checkbox" class="tc-cb" ${isSelected ? 'checked' : ''} data-act="__h119" data-evt="click" data-act-args="${JSON.stringify([t.id]).replace(/"/g, "&quot;")}"></div>
      <div class="card-thumb" style="background:var(--s3)">${imgHtml}</div>
      <div class="card-body">
        <div class="card-title" style="color:var(--dr)" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
        <div style="font-size:10px; color:var(--txm); margin-top:8px; border-top:1px dashed var(--bd); padding-top:6px;"><i class="ti ti-clock-x"></i> 处刑时间: ${new Date(t.deletedAt).toLocaleString()}</div>
      </div>
    </div>`;
  }).join('');
  updateTrashToolbar();
  loadTrashThumbnails(allT); // 🆕 v1.5：只有真正打开回收站视图时才去读这些图（懒加载），而不是开机就全部预加载
}

// 🆕 v1.5-fix：回收站封面懒加载。只加载滚动到视野附近的卡片封面（此前是打开视图就
// 逐张读完全部原图，见 A-02）。封面仍读原图（回收站不建缩略图缓存），但只读可见的。
let trashObserver = null;
function getTrashCoverShot(t) {
  if (t.type === 'item') return ((t.data.shots || []).find(s => s.pinned && s.type !== 'reel') || (t.data.shots || []).find(s => s.type !== 'reel')) || null;
  return (t.data && t.data.type !== 'reel') ? t.data : null;
}
async function loadTrashCoverInto(cardEl, entry) {
  const shot = getTrashCoverShot(entry);
  if (!shot) return;
  await ensureDisplayBlobTrash(entry, shot);
  const thumbEl = cardEl.querySelector('.card-thumb');
  if (thumbEl && window.blobCache[shot.id] && document.contains(cardEl)) thumbEl.innerHTML = getShotImgHtml(shot, '');
}
async function loadTrashThumbnails(entries) {
  if (trashObserver) { trashObserver.disconnect(); trashObserver = null; }
  const byId = new Map(entries.map(t => [t.id, t]));
  const rootEl = document.querySelector('#view-trash .grid-container');
  trashObserver = new IntersectionObserver((obsEntries, obs) => {
    obsEntries.forEach(en => {
      if (!en.isIntersecting) return;
      obs.unobserve(en.target);
      const entry = byId.get(en.target.getAttribute('data-id'));
      if (entry) loadTrashCoverInto(en.target, entry);
    });
  }, { root: rootEl || null, rootMargin: '800px 0px', threshold: 0.01 });
  document.querySelectorAll('#trash-grid .trash-card').forEach(el => {
    const entry = byId.get(el.getAttribute('data-id'));
    if (!entry) return;
    const shot = getTrashCoverShot(entry);
    if (!shot || window.blobCache[shot.id]) return;
    trashObserver.observe(el);
  });
}

function updateTrashToolbar() {
  const count = trashSelectedIds.size;
  if(document.getElementById('trash-sel-count')) document.getElementById('trash-sel-count').textContent = `准星已对准锁定 ${count} 个尸骸`;
  const chk = document.getElementById('trash-select-all');
  if (chk) chk.checked = (count > 0 && count === DB.trash.length);
  
  document.querySelectorAll('.trash-card').forEach(c => {
    const id = c.dataset.id; const isSel = trashSelectedIds.has(id);
    c.classList.toggle('trash-sel', isSel); c.classList.toggle('selected', isSel);
    const cb = c.querySelector('.tc-cb'); if (cb) cb.checked = isSel;
  });
}

function toggleTrashSelect(id) {
  if (trashSelectedIds.has(id)) trashSelectedIds.delete(id);
  else trashSelectedIds.add(id);
  updateTrashToolbar();
}

function toggleTrashSelectAll() {
  const chk = document.getElementById('trash-select-all');
  if(!chk) return;
  trashSelectedIds.clear();
  if (chk.checked) { DB.trash.forEach(t => trashSelectedIds.add(t.id)); }
  updateTrashToolbar();
}

async function restoreSelectedTrash() {
  if (trashSelectedIds.size === 0) return showToast('请先勾选需要还原的项目','warning');
  for (const tid of Array.from(trashSelectedIds)) {
    const idx = DB.trash.findIndex(x => x.id === tid);
    if (idx !== -1) {
      const t = DB.trash[idx];
      if (t.type === 'item') {
        if (dirHandle) await moveFs(dirHandle, `已删除（回收站）/${sanitizeName(t.data.title)}_${t.data.id}`, getItemFolderPath(t.data), false);
        DB.items.unshift(t.data);
        touchRecent(t.data.id);
      } else if (t.type === 'shot') {
        const item = DB.items.find(i => i.id === t.originalItemId);
        if (item) {
          if (dirHandle && t.data.type !== 'reel') await moveFs(dirHandle, `已删除（回收站）/${shotTrashFileName(t.data)}`, `${getItemFolderPath(item)}/${shotFileName(t.data)}`, true);
          // 🆕 2026-12-01：还原的这张图原来是封面，就重新当封面（其他图的封面标记清掉，并排回第一张）
          if (t.data.pinned && t.data.type !== 'reel') {
            item.shots.forEach(s => { s.pinned = false; });
            t.data.pinned = true;
            item.shots.unshift(t.data);
          } else {
            t.data.pinned = false;
            item.shots.push(t.data);
          }
          touchRecent(item.id);
        } else { showToast(`该图片所属的素材已被永久删除，请先一并勾选对应的素材再一起还原`, 'error'); continue; }
      }
      DB.trash.splice(idx, 1);
    }
  }
  trashSelectedIds.clear(); scheduleSave(); renderSidebarStats(); renderTrashView();
  renderLibraryGrid(); renderDetailPanel(); // 🆕 2026-12-01：还原完重画主页卡片和详情，封面跟着回来
  showToast('✅ 已成功还原，数据已恢复');
}

// 🆕 v1.3：永久删除二次确认弹窗（替代浏览器原生 prompt），返回 Promise<boolean>
let _confirmDeleteResolve = null;
function openConfirmDeleteModal(count) {
  const textEl = document.getElementById('confirm-delete-text');
  if (textEl) textEl.textContent = `⚠️ 即将永久删除 ${count} 项内容，硬盘上的原始文件也会被一并彻底删除，此操作不可恢复！`;
  const inp = document.getElementById('confirm-delete-input');
  if (inp) inp.value = '';
  const modal = document.getElementById('confirm-delete-modal');
  if (modal) modal.classList.add('show');
  return new Promise((resolve) => { _confirmDeleteResolve = resolve; });
}
function cancelConfirmDeleteModal() {
  const modal = document.getElementById('confirm-delete-modal');
  if (modal) modal.classList.remove('show');
  if (_confirmDeleteResolve) { _confirmDeleteResolve(false); _confirmDeleteResolve = null; }
}
function confirmConfirmDeleteModal() {
  const inp = document.getElementById('confirm-delete-input');
  const typed = inp ? inp.value.trim() : '';
  if (typed !== '删除') { showToast('输入内容不匹配，请重新输入「删除」两个字', 'warning'); return; }
  const modal = document.getElementById('confirm-delete-modal');
  if (modal) modal.classList.remove('show');
  if (_confirmDeleteResolve) { _confirmDeleteResolve(true); _confirmDeleteResolve = null; }
}

async function permanentDeleteSelectedTrash() {
  if (trashSelectedIds.size === 0) return;
  const count = trashSelectedIds.size;
  // 不可逆的物理删除操作，要求手动输入"删除"二字确认，比单纯点确定按钮更安全，避免手滑误删物理文件
  const confirmed = await openConfirmDeleteModal(count);
  if (!confirmed) return;
  for (const tid of Array.from(trashSelectedIds)) {
    const idx = DB.trash.findIndex(x => x.id === tid);
    if (idx !== -1) {
      const t = DB.trash[idx];
      if (dirHandle) {
        try {
          const dDir = await getDirHandleByPath(dirHandle, '已删除（回收站）', false);
          if (dDir) {
            if (t.type === 'item') await dDir.removeEntry(`${sanitizeName(t.data.title)}_${t.data.id}`, { recursive: true }).catch(() => { });
            else if (t.data.type !== 'reel') await dDir.removeEntry(shotTrashFileName(t.data)).catch(() => { });
          }
        } catch (e) { }
      }
      // 修复：彻底删除时同步释放内存中的 Object URL，避免 blobCache 泄漏
      if (t.type === 'item') revokeItemBlobs(t.data); else revokeShotBlob(t.data.id);
      DB.trash.splice(idx, 1);
    }
  }
  trashSelectedIds.clear(); scheduleSave(); renderSidebarStats(); renderTrashView(); showToast('✅ 已彻底删除，物理空间已释放');
}

// 🆕 v1.4：回收站自动清理。抽出跟上面手动"彻底删除"一致的物理清除逻辑，供自动清理复用，
// 区别只是不弹"输入删除二字确认"的对话框——因为这是用户自己在设置里主动开启的定时行为，不是一次性手滑操作。
async function purgeTrashEntriesByIds(ids) {
  let purged = 0;
  for (const tid of ids) {
    const idx = DB.trash.findIndex(x => x.id === tid);
    if (idx === -1) continue;
    const t = DB.trash[idx];
    if (dirHandle) {
      try {
        const dDir = await getDirHandleByPath(dirHandle, '已删除（回收站）', false);
        if (dDir) {
          if (t.type === 'item') await dDir.removeEntry(`${sanitizeName(t.data.title)}_${t.data.id}`, { recursive: true }).catch(() => { });
          else if (t.data.type !== 'reel') await dDir.removeEntry(shotTrashFileName(t.data)).catch(() => { });
        }
      } catch (e) { }
    }
    if (t.type === 'item') revokeItemBlobs(t.data); else revokeShotBlob(t.data.id);
    DB.trash.splice(idx, 1);
    purged++;
  }
  return purged;
}

// 🆕 v1.5-fix：单个回收站条目的磁盘占用（含量缩略图子目录），供按体积清理累减用。
async function getTrashEntrySize(t, dDir) {
  if (t.type === 'item') {
    const sub = await getDirHandleByPath(dDir, `${sanitizeName(t.data.title)}_${t.data.id}`, false);
    return sub ? await getDirSizeRecursive(sub, true) : 0;
  }
  if (t.data && t.data.type !== 'reel') {
    try { const fh = await dDir.getFileHandle(shotTrashFileName(t.data)); return (await fh.getFile()).size; }
    catch (e) { try { const fh2 = await dDir.getFileHandle(`${t.data.id}.${cleanExt(t.data.ext)}`); return (await fh2.getFile()).size; } catch (e2) { return 0; } }
  }
  return 0;
}

// 设置项：DB.settings.trashAutoClean = { enabled, days, sizeMB }（days/sizeMB 为 0 表示不启用该条件）
// 两个条件是"或"的关系：满足任意一个就清理，这样"保留天数"和"体积上限"可以按需只开一个或者两个都开。
async function runTrashAutoCleanIfNeeded() {
  const cfg = DB.settings.trashAutoClean;
  if (!cfg || !cfg.enabled || !DB.trash.length) return;
  let purgedCount = 0;

  // ① 按保留天数清理：超过设定天数没处理的回收站内容直接彻底清除
  if (cfg.days > 0) {
    const cutoff = Date.now() - cfg.days * 86400000;
    const expiredIds = DB.trash.filter(t => t.deletedAt < cutoff).map(t => t.id);
    if (expiredIds.length) purgedCount += await purgeTrashEntriesByIds(expiredIds);
  }

  // ② 按回收站占用体积清理：超出上限后，从最早删除的开始清。🆕 v1.5-fix：按“已删条目
  // 实际占用”累减，不再每清 5 项就把整个回收站目录重走一遍（见 A-08）。
  if (cfg.sizeMB > 0 && dirHandle) {
    try {
      const dDir = await getDirHandleByPath(dirHandle, '已删除（回收站）', false);
      if (dDir) {
        let totalBytes = await getDirSizeRecursive(dDir, true);
        const limitBytes = cfg.sizeMB * 1024 * 1024;
        const oldestFirst = DB.trash.slice().sort((a, b) => a.deletedAt - b.deletedAt);
        let guard = 0;
        while (totalBytes > limitBytes && oldestFirst.length && guard++ < 10000) {
          const batch = oldestFirst.splice(0, 5);
          let batchBytes = 0;
          for (const t of batch) {
            try { batchBytes += await getTrashEntrySize(t, dDir); } catch (e) {}
          }
          const ids = batch.map(t => t.id);
          const n = await purgeTrashEntriesByIds(ids);
          if (n === 0) break; // 保险丝，避免因意外情况死循环
          purgedCount += n;
          totalBytes = Math.max(0, totalBytes - batchBytes);
        }
      }
    } catch (e) { }
  }

  if (purgedCount > 0) {
    scheduleSave(); renderSidebarStats();
    if (currentView === 'trash') renderTrashView();
    showToast(`🧹 回收站自动清理：已彻底清除 ${purgedCount} 项过期/超量内容`, 'success');
  }
}

/* ═══════════════════════════════════════════════════════
   NINE GRID MODAL (高定无框画廊连选系统)
═══════════════════════════════════════════════════════ */
async function openNineGridModal(itemId) {
  const items = DB.items;
  const item = items.find(i => i.id === itemId); if (!item) return;
  
  currentNineGridItemId = itemId;
  nineGridSelectedIds.clear(); nineLinkSelectedUrls.clear(); nineLastClickedIdx = -1; nineCtxCurrentIdx = -1;
  ensureDefaults();

  // 🆕 2026-11-30：画廊默认就是按当前排序方式排（视频在前、图片最新在前）——
  // 没手动调过顺序的素材，打开就按这个排；手动拖过顺序的（customOrder）不再重排。
  if (!item.customOrder) sortShotsByMode(item);

  const total = (item.shots || []).filter(s => s.type !== 'reel').length;
  if(document.getElementById('nine-title')) document.getElementById('nine-title').textContent = `${item.title}`;
  
  syncNineLayoutControls(); // 🆕 2026-11-30：画廊工具栏和设置 → 外观主题两边的排版值一起同步
  
  updateNineGridToolbar();
  if(document.getElementById('nine-grid-modal')) document.getElementById('nine-grid-modal').classList.add('show');
  renderNineGrid(); // 先渲染一次骨架（没加载到的图会显示占位图标），不用等图片加载完才弹窗
  // 🆕 v1.5：只在真正打开这个素材夹子时才去读它自己的图片（懒加载），而不是开机时全部读完
  await ensureItemDisplayBlobsLoaded(item, 'nine');
  if (currentNineGridItemId === itemId) renderNineGrid(); // 加载完再刷新一次真正显示图片；用户已经切走/关掉了就不用再刷
  // 🆕 v1.7.2：画廊打开时，没封面或封面已失效的链接静默补抓
  // （同一会话最多一次、失败后 30 分钟内不重试，见 requestLinkThumb）。
  (item.links || []).forEach((l, i) => { if (!l.thumb || l.thumbBroken) requestLinkThumb(itemId, i, { silent: true }); });
}

// 无框复选与 Shift 区间连选核心引擎
function handleNineItemClick(idx, event) {
  if (event.button !== 0) return; // 限定只响应鼠标左键，规避右键弹出菜单导致的选中混乱
  // 🆕 2026-11-30：截图和链接的选中互斥，点截图先把链接那边的选中清掉
  if (nineLinkSelectedUrls.size) { nineLinkSelectedUrls.clear(); updateNineLinkSelectionUI(); }
  
  // Shift 区间连选魔法框架
  if (event.shiftKey && nineLastClickedIdx !== -1) {
    const min = Math.min(idx, nineLastClickedIdx);
    const max = Math.max(idx, nineLastClickedIdx);
    const items = DB.items;
    const item = items.find(i => i.id === currentNineGridItemId);
    if(item) {
        for (let i = min; i <= max; i++) { if (item.shots[i].type !== 'reel') nineGridSelectedIds.add(i); }
    }
  } else {
    // 正常单击反转选中状态
    if (nineGridSelectedIds.has(idx)) nineGridSelectedIds.delete(idx);
    else nineGridSelectedIds.add(idx);
    nineLastClickedIdx = idx;
  }
  
  // 2026-11-26：选中改绑 click（此前绑 mousedown，拖图出九宫格时 mousedown 先触发、把刚全选的图取消了勾选）。
  // 拖拽开始后浏览器不会再发 click，所以拖动不影响选中；只有真正点一下才切换选中。只切换 class，不动 DOM 结构，
  // 这样节点全程不被替换，双击等依赖同一节点的事件才能正常识别。
  updateNineItemSelectionUI();
  updateNineGridToolbar();
}

// 只更新选中态的视觉样式，不重建 DOM（配合上面的说明）
function updateNineItemSelectionUI() {
  const container = document.getElementById('nine-container');
  if (!container) return;
  container.querySelectorAll('.nine-item[data-nine-idx]').forEach(el => {
    const i = parseInt(el.getAttribute('data-nine-idx'), 10);
    el.classList.toggle('nine-selected', nineGridSelectedIds.has(i));
  });
}

// 只更新链接卡片选中态的视觉样式，不重建 DOM（和上面截图那套一样）
function updateNineLinkSelectionUI() {
  const container = document.getElementById('nine-container');
  if (!container) return;
  container.querySelectorAll('.nine-link-item[data-link-url]').forEach(el => {
    el.classList.toggle('nine-selected', nineLinkSelectedUrls.has(el.getAttribute('data-link-url')));
  });
}

// 🆕 2026-11-30：批量复制选中的链接卡片，一行一个链接，粘到别处能批量打开。
// 复制后选中保留（和截图的批量导出一样），方便再点一次或接着框选。
async function copySelectedLinks() {
  const urls = [...nineLinkSelectedUrls];
  if (!urls.length) return;
  try {
    await navigator.clipboard.writeText(urls.join('\n'));
    showToast(`✅ 已复制 ${urls.length} 个链接（一行一个）`);
  } catch (e) {
    showToast('浏览器限制了本次复制操作', 'error');
  }
}

// 🆕 2026-11-30：链接右键菜单——复制这一条链接。
function copyLinkByUrl(url) {
  document.getElementById('ctx-link')?.classList.remove('show');
  if (!url) return;
  navigator.clipboard.writeText(url)
    .then(() => showToast('✅ 链接已复制'))
    .catch(() => showToast('浏览器限制了本次复制操作', 'error'));
}

// 🆕 2026-12-01：链接右键菜单——多选时按选中的条数批量处理（跟图片的右键菜单一个道理）。
// 右键点的那条在多选范围内才算批量；否则只处理右键点的这一条。
function getLinkCtxTargets() {
  if (nineLinkSelectedUrls.size > 1 && nineLinkSelectedUrls.has(linkCtxUrl)) return Array.from(nineLinkSelectedUrls);
  return linkCtxUrl ? [linkCtxUrl] : [];
}

// 🆕 2026-11-30：链接右键菜单——删除这一条链接（只删链接记录，不动截图）。
function removeGalleryLinkByUrl(url) {
  removeGalleryLinksByUrls(url ? [url] : []);
}

// 🆕 2026-12-01：链接右键菜单——批量删除选中的多条链接（一次快照，可撤销一次全回）。
function removeGalleryLinksByUrls(urls) {
  document.getElementById('ctx-link')?.classList.remove('show');
  const item = DB.items.find(i => i.id === currentNineGridItemId);
  if (!item || !urls.length) return;
  const set = new Set(urls);
  const before = (item.links || []).length;
  pushUndoSnapshot(item.id, '删除链接');
  item.links = (item.links || []).filter(l => !set.has(l.url));
  const removed = before - item.links.length;
  if (!removed) return;
  // 🆕 2026-11-30：删掉的正是封面链接，封面回到图片
  if (item.coverLinkUrl && set.has(item.coverLinkUrl)) item.coverLinkUrl = '';
  touchRecent(item.id);
  urls.forEach(u => nineLinkSelectedUrls.delete(u));
  renderNineGrid(); updateNineGridToolbar();
  renderDetailPanel(); renderLibraryGrid(); scheduleSave();
  showToast(removed > 1 ? `✅ 已删除 ${removed} 条链接` : '✅ 已删除链接');
}

// 🆕 2026-12-01：链接右键菜单——批量打开选中的多条链接（每条一个新标签页）。
function openGalleryLinksByUrls(urls) {
  document.getElementById('ctx-link')?.classList.remove('show');
  urls.forEach(u => openExternalLink(u));
}

// 🆕 2026-11-30：画廊排序——选一次就是按时间重新排一遍（图片按 addedAt 排，
// 视频组不动、只换组的位置）。排好后还能在画廊里拖动手动调，手动调的是存的顺序，
// 下次再选排序才会重新按时间排。默认 video-newest：视频在前、图片最新在前。
function sortShotsByMode(item) {
  const mode = DB.settings.nineSort || 'video-newest';
  const newest = mode.endsWith('-newest');
  const shots = (item.shots || []).filter(s => s.type !== 'reel');
  const reels = (item.shots || []).filter(s => s.type === 'reel');
  shots.sort((a, b) => newest ? (b.addedAt || 0) - (a.addedAt || 0) : (a.addedAt || 0) - (b.addedAt || 0));
  item.shots = [...shots, ...reels];
}
function applyNineSort(item) {
  // 下拉框里选一次就是明确要按时间重排，之前手动调过的顺序就让位
  item.customOrder = false;
  sortShotsByMode(item);
  touchRecent(item.id);
  renderNineGrid(); renderDetailPanel(); renderLibraryGrid(); scheduleSave();
}

// 🆕 2026-11-30：新图入库时按当前排序方式放队首还是队尾（最新在前就放最前面）。
// 一次传多张时整批一起放，保持这批原来的顺序。
function appendShotsBySort(item, newShots) {
  if (!newShots.length) return;
  const mode = DB.settings.nineSort || 'video-newest';
  item.shots = mode.endsWith('-newest') ? [...newShots, ...(item.shots || [])] : [...(item.shots || []), ...newShots];
}

// 🆕 2026-11-30：链接卡片的拖拽——只在链接之间换位，拖到图片上什么都不做。
let linkDragUrl = '';
function linkDragStart(url, e) {
  linkDragUrl = url; e.dataTransfer.effectAllowed = 'move';
  if (e.target && e.target.classList) e.target.classList.add('nine-dragging');
}
function linkDragEnd(e) {
  if (e.target && e.target.classList) e.target.classList.remove('nine-dragging');
  linkDragUrl = '';
}
function linkDrop(url, e) {
  e.preventDefault();
  const item = DB.items.find(i => i.id === currentNineGridItemId);
  if (!item || !linkDragUrl || linkDragUrl === url) { linkDragUrl = ''; return; }
  const from = (item.links || []).findIndex(l => l.url === linkDragUrl);
  const to = (item.links || []).findIndex(l => l.url === url);
  if (from === -1 || to === -1) { linkDragUrl = ''; return; }
  const [moved] = item.links.splice(from, 1);
  item.links.splice(to, 0, moved);
  touchRecent(item.id);
  linkDragUrl = '';
  renderNineGrid(); renderDetailPanel(); scheduleSave();
  showToast('✅ 已调整链接顺序');
}

// 🆕 2026-11-30：视频的封面缩略图也能当素材封面（不限制只能是图片）。
// item.coverLinkUrl 存的是被设为封面的那条链接地址；删掉那条链接时要清掉。
// 🆕 v1.7.2 封面默认规则：用户设了封面（pinned 图片或 coverLinkUrl 指定链接）、
// 那条还在就用设的；没设封面默认用第一条（数据里图片和链接没有跨类型加入顺序，
// 近似为有图片先图片第一张、没图片用链接第一条）；第一条删了自动沿用第二条；
// 第一条是链接但封面图还没抓回来（或已失效）时，先用后面第一条能显示的顶上，
// 补抓成功后封面自动换回第一条。每个素材只要夹子里还有东西就始终有封面。
// 封面图能用才算有封面：地址必须是 http/https 且不是内网地址（审计 L-04，
// 库里旧数据没过清洗时渲染前也拦一道，内网封面图不渲染、图标占位）。
function _linkHasThumb(l) { return !!(l && l.thumb && !l.thumbBroken && _isSafeThumbUrl(l.thumb)); }
// 封面图加载失败（地址过期等）：标记失效，封面落到下一条能显示的，并静默补抓新封面。
function markLinkThumbBroken(itemId, url) {
  if (!itemId || !url) return;
  const item = DB.items.find(i => i.id === itemId); if (!item) return;
  const idx = (item.links || []).findIndex(l => l.url === url);
  const link = idx >= 0 ? item.links[idx] : null;
  if (!link || !link.thumb || link.thumbBroken) return;
  link.thumbBroken = true; link.thumbBrokenAt = Date.now();
  scheduleSave();
  if (currentNineGridItemId === itemId) renderNineGrid();
  renderLibraryGrid();
  requestLinkThumb(itemId, idx, { silent: true, force: true });
}
function getItemCoverLink(item) {
  if (!item) return null;
  const links = item.links || [];
  if (item.coverLinkUrl) {
    const picked = links.find(l => l.url === item.coverLinkUrl && _linkHasThumb(l));
    if (picked) return picked;
  }
  if ((item.shots || []).some(s => s.type !== 'reel')) return null;
  return links.find(_linkHasThumb) || null;
}
function setLinkCover(url) {
  document.getElementById('ctx-link')?.classList.remove('show');
  const item = DB.items.find(i => i.id === currentNineGridItemId);
  if (!item || !(item.links || []).some(l => l.url === url && _linkHasThumb(l))) return;
  item.coverLinkUrl = url;
  touchRecent(item.id);
  renderNineGrid(); renderDetailPanel(); renderLibraryGrid(); scheduleSave();
  showToast('⭐ 已设为该素材的专属封面');
}
function clearLinkCover() {
  document.getElementById('ctx-link')?.classList.remove('show');
  const item = DB.items.find(i => i.id === currentNineGridItemId);
  if (!item) return;
  item.coverLinkUrl = '';
  touchRecent(item.id);
  renderNineGrid(); renderDetailPanel(); renderLibraryGrid(); scheduleSave();
  // 🆕 v1.7.2：提示按实际回落说——有图回图片、没图回第一条链接、都没有就只说已取消
  const hasImg = (item.shots || []).some(s => s.type !== 'reel');
  showToast(hasImg ? '✅ 已取消指定封面，封面回到图片'
    : ((item.links || []).length ? '✅ 已取消指定封面，封面回到第一条链接' : '✅ 已取消指定封面'));
}

function toggleNineSelectAll() {
  const items = DB.items;
  const item = items.find(i => i.id === currentNineGridItemId); if (!item) return;
  
  const valids = item.shots.map((s, i) => s.type !== 'reel' ? i : -1).filter(i => i !== -1);
  if (nineGridSelectedIds.size === valids.length) nineGridSelectedIds.clear();
  else valids.forEach(i => nineGridSelectedIds.add(i));
  // 🆕 2026-11-30：全选只选截图，链接那边的选中清掉（两边互斥）
  nineLinkSelectedUrls.clear(); updateNineLinkSelectionUI();
  renderNineGrid(); updateNineGridToolbar();
}

// 绑定最高优先级的 Ctrl+A / Cmd+A 快捷键全局监听
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    if (document.getElementById('nine-grid-modal') && document.getElementById('nine-grid-modal').classList.contains('show')) {
      e.preventDefault(); toggleNineSelectAll();
    } else if (currentView === 'lib' && !document.querySelector('.modal-overlay.show') && !(e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]'))) {
      // 🆕 2026-11-26：主界面 Ctrl+A 全选当前列表（当前分类／搜索筛出来的卡片）；输入框里按 Ctrl+A 还是选文字
      e.preventDefault(); selectAllLibItems();
    }
  }
  // 修复建议14：纯键盘操作补充方案 —— 恰好选中一张图片时，Ctrl+方向键 可以左右移动它的位置，不依赖鼠标拖拽
  if ((e.ctrlKey || e.metaKey) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    const modalOpen = document.getElementById('nine-grid-modal') && document.getElementById('nine-grid-modal').classList.contains('show');
    if (modalOpen && nineGridSelectedIds.size === 1) {
      e.preventDefault();
      const item = DB.items.find(i => i.id === currentNineGridItemId); if (!item) return;
      const curIdx = Array.from(nineGridSelectedIds)[0];
      const targetIdx = e.key === 'ArrowLeft' ? curIdx - 1 : curIdx + 1;
      if (targetIdx < 0 || targetIdx >= item.shots.length) return;
      const [moved] = item.shots.splice(curIdx, 1);
      item.shots.splice(targetIdx, 0, moved);
      touchRecent(item.id);
      nineGridSelectedIds.clear(); nineGridSelectedIds.add(targetIdx);
      renderNineGrid(); updateNineGridToolbar(); scheduleSave();
    }
  }
});

function updateNineGridToolbar() {
  if(document.getElementById('nine-sel-count')) document.getElementById('nine-sel-count').textContent = nineGridSelectedIds.size;
  // 🆕 2026-11-30：链接框选时显示“复制选中链接”，截图的导出按钮先藏起来（两边互斥，同一时间只会有一边有选中）。
  const linkCount = nineLinkSelectedUrls.size;
  if(document.getElementById('nine-link-sel-count')) document.getElementById('nine-link-sel-count').textContent = linkCount;
  if(document.getElementById('btn-nine-copy-links')) document.getElementById('btn-nine-copy-links').style.display = linkCount > 0 ? '' : 'none';
  if(document.getElementById('btn-nine-export')) document.getElementById('btn-nine-export').style.display = linkCount > 0 ? 'none' : '';
  const items = DB.items;
  const item = items.find(i => i.id === currentNineGridItemId);
  const valids = item ? item.shots.map((s, i) => s.type !== 'reel' ? i : -1).filter(i => i !== -1) : [];
  
  // 共 X 张的总数同步刷新（上传/删除图片后都会调用本函数）
  if(document.getElementById('nine-total-count')) document.getElementById('nine-total-count').textContent = valids.length;
  // 🆕 2026-12-02：数量里把链接也算上——共 N 张 · M 条链接（没有链接就不显示后半截）
  const _linkCnt = item ? (item.links || []).length : 0;
  const _lcWrap = document.getElementById('nine-link-count-wrap');
  if (_lcWrap) {
    _lcWrap.style.display = _linkCnt > 0 ? '' : 'none';
    const _lcNum = document.getElementById('nine-link-count'); if (_lcNum) _lcNum.textContent = _linkCnt;
  }
  
  const isAll = nineGridSelectedIds.size > 0 && nineGridSelectedIds.size === valids.length;
  if(document.getElementById('btn-nine-select-all')) {
      document.getElementById('btn-nine-select-all').innerHTML = isAll ? `<i class="ti ti-x"></i> 取消全选` : `<i class="ti ti-checks"></i> 全选`;
  }
}

let nineViewMode = 'grid';
let nineDragSrcIdx = null;
let nineDragIds = []; // 修复4：拖拽的一批 shot.id（支持多选批量拖拽排序）

function toggleNineViewMode() {
  nineViewMode = nineViewMode === 'grid' ? 'mindmap' : 'grid';
  const btn = document.getElementById('btn-nine-view-mode');
  if (btn) btn.innerHTML = nineViewMode === 'mindmap' ? '<i class="ti ti-layout-grid"></i> 网格视图' : '<i class="ti ti-sitemap"></i> 思维导图';
  const colWrap = document.getElementById('nine-col-wrap'), ratWrap = document.getElementById('nine-rat-wrap');
  if (colWrap) colWrap.style.display = nineViewMode === 'mindmap' ? 'none' : 'flex';
  if (ratWrap) ratWrap.style.display = nineViewMode === 'mindmap' ? 'none' : 'flex';
  renderNineGrid();
}

function nineDragStart(idx, e) {
  const item = (DB.items).find(i => i.id === currentNineGridItemId);
  if (item && nineGridSelectedIds.has(idx)) {
    // 拖动的是已选中的一张：把当前所有选中项作为一个整体一起拖动，实现批量排序
    nineDragIds = Array.from(nineGridSelectedIds).map(i => item.shots[i] && item.shots[i].id).filter(Boolean);
  } else {
    nineDragIds = (item && item.shots[idx]) ? [item.shots[idx].id] : [];
  }
  nineDragSrcIdx = idx; e.dataTransfer.effectAllowed = 'move'; e.target.classList.add('nine-dragging');
}
function nineDragEnd(e) { e.target.classList.remove('nine-dragging'); nineDragSrcIdx = null; nineDragIds = []; }
function nineDragOver(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
function nineDrop(idx, e) {
  e.preventDefault();
  const item = DB.items.find(i => i.id === currentNineGridItemId);
  if (!item || !nineDragIds.length) { nineDragSrcIdx = null; nineDragIds = []; return; }
  const targetShot = item.shots[idx];
  if (!targetShot || nineDragIds.includes(targetShot.id)) { nineDragSrcIdx = null; nineDragIds = []; return; }

  // 以 shot.id 为准做整体块状搬移，避免多选拖拽时索引在过程中错位
  const draggedSet = new Set(nineDragIds);
  const draggedShots = item.shots.filter(s => draggedSet.has(s.id));
  const remaining = item.shots.filter(s => !draggedSet.has(s.id));
  const targetIdx = remaining.findIndex(s => s.id === targetShot.id);
  if (targetIdx === -1) { nineDragSrcIdx = null; nineDragIds = []; return; }
  remaining.splice(targetIdx, 0, ...draggedShots);
  item.shots = remaining;

  nineDragSrcIdx = null; nineDragIds = [];
  nineGridSelectedIds.clear();
  // 🆕 2026-11-30：手动拖过顺序的素材，下次打开画廊不再按时间重排
  item.customOrder = true;
  touchRecent(item.id);
  renderNineGrid(); updateNineGridToolbar(); renderDetailPanel(); scheduleSave();
  showToast('✅ 已调整图片顺序');
}

function renderNineGrid() {
  const items = DB.items;
  const item = items.find(i => i.id === currentNineGridItemId); if (!item) return;
  
  const container = document.getElementById('nine-container');
  if(!container) return;

  const visibleShots = (item.shots || []).filter(s => s.type !== 'reel');
  
  // 无图片、无链接时显示空状态提示（只有链接没有截图时也显示画廊，不弹空状态）
  if (visibleShots.length === 0 && !(item.links || []).length) {
    container.style.gridTemplateColumns = '1fr';
    container.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:60px 20px;color:var(--txm);gap:14px;">
      <i class="ti ti-photo-off" style="font-size:56px;opacity:0.35;"></i>
      <p style="font-size:13px;text-align:center;line-height:1.7;">该素材暂无任何图片<br>可在右侧面板上传，或直接按 <strong style="color:var(--tx)">Ctrl+V</strong> 粘贴图片</p>
      <button class="btn primary" style="height:34px;" data-act="__h120" data-evt="click" data-act-args="[]"><i class="ti ti-upload"></i> 立即上传图片</button>
    </div>`;
    return;
  }

  if (nineViewMode === 'mindmap' && visibleShots.length > 0) { container.classList.add('nine-container-mindmap'); renderNineMindmap(item, container); return; }
  container.classList.remove('nine-container-mindmap');
  
  container.style.gridTemplateColumns = `repeat(${DB.settings.nineCols}, 1fr)`;
  
  let styleStr = '';
  if (DB.settings.nineRatio !== 'auto') { try { const p = DB.settings.nineRatio.split('/'); styleStr = `aspect-ratio: ${(parseFloat(p[0]) / parseFloat(p[1])).toFixed(4)};`; } catch(e){} }
  
  // 🆕 2026-11-30：链接卡片排在截图后面（粘贴顺序），点一下在新标签页打开链接；
  // 右键弹出链接菜单（复制／打开／删除）。框选只在同类之间生效：链接卡片用自己的
  // 选中集合（nineLinkSelectedUrls），截图和链接混在一起框选不成功。
  // 链接卡片不参与拖动排序：没有 data-nine-idx，拖拽、选中数都按这个属性认截图。
  // 封面地址只放行 http(s)，再转义一次——封面是从对方网站上抓回来的，不可信。
  const linkTiles = (item.links || []).map((l) => {
    const plat = detectPlatform(l.url);
    const name = linkDisplayName(l);
    const thumb = _linkHasThumb(l) ? l.thumb : '';
    const isSel = nineLinkSelectedUrls.has(l.url);
    const isCover = getItemCoverLink(item) === l;
    // 🆕 2026-12-01：视频链接（脸书、油管）的卡片中间加小播放按钮；文章链接、没封面图的占位图标不加；
    // IG 的封面图里自带一个播放按钮，不再重复加，免得两个叠在一起。
    const showPlay = !!thumb && isVideoLink(l.url) && (plat === PLATFORMS.facebook || plat === PLATFORMS.youtube);
    return `<div class="nine-item nine-link-item${isSel ? ' nine-selected' : ''}" style="${styleStr}" title="${escapeHtml(l.url)}" data-link-url="${escapeHtml(l.url)}" draggable="false"
      data-act="__h170" data-evt="click" data-act-args="${JSON.stringify([l.url.startsWith('http') ? l.url : 'https://' + l.url]).replace(/"/g, '&quot;')}"
      data-act6="__h175" data-evt6="contextmenu" data-act-args6="${JSON.stringify([l.url]).replace(/"/g, '&quot;')}">
      ${thumb ? `<img class="nine-link-thumb-img" src="${escapeHtml(thumb)}" style="width:100%;height:100%;object-fit:cover;pointer-events:none;" alt="">` : ''}
      <div class="nine-link-ph" style="display:${thumb ? 'none' : 'flex'};"><i class="${plat.icon}"></i></div>
      ${showPlay ? `<div class="nine-link-play"><i class="ti ti-player-play-filled"></i></div>` : ''}
      <div class="nine-sel-icon"><i class="ti ti-check"></i></div>
      ${isCover ? `<div class="nine-badge-cover"><i class="ti ti-star"></i> 封面</div>` : ''}
      <div class="nine-link-chip"><i class="${plat.icon}"></i><span>${escapeHtml(plat.key)} · ${escapeHtml(name)}</span></div>
    </div>`;
  }).join('');

  const shotTiles = (item.shots || []).map((s, idx) => {
    if (s.type === 'reel') return ''; // 九宫格矩阵中绝不显示纯视频卡片
    const isSel = nineGridSelectedIds.has(idx);
    
    return `<div class="nine-item ${isSel ? 'nine-selected' : ''}" style="${styleStr}" draggable="false" title="单击选中 / 双击或点放大镜查看大图" data-nine-idx="${idx}"
      data-act="__h121" data-evt="click" data-act-args="${JSON.stringify([idx]).replace(/"/g, "&quot;")}" 
      data-act6="__h126" data-evt6="contextmenu" data-act-args6="${JSON.stringify([idx]).replace(/"/g, "&quot;")}"
      data-act7="__h133" data-evt7="dblclick" data-act-args7="${JSON.stringify([item.id, idx]).replace(/"/g, "&quot;")}">
      
      ${getShotImgHtml(s, 'width:100%;height:100%;object-fit:cover; pointer-events:none;')}
      <div class="nine-zoom-hint" data-act="__h127" data-evt="mousedown" data-act-args="[]" data-act2="__h128" data-evt2="click" data-act-args2="${JSON.stringify([item.id, idx]).replace(/"/g, "&quot;")}" title="点击大图预览"><i class="ti ti-zoom-in"></i></div>
      <div class="nine-sel-icon"><i class="ti ti-check"></i></div>
      
      ${s.pinned ? `<div class="nine-badge-cover"><i class="ti ti-star"></i> 首选核心门面</div>` : ''}
    </div>`;
  }).join('');
  // 🆕 2026-11-30：画廊排序——视频在前就链接组排在前面，图片在前就截图组排在前面。
  const nineSortMode = DB.settings.nineSort || 'video-newest';
  container.innerHTML = nineSortMode.startsWith('video') ? linkTiles + shotTiles : shotTiles + linkTiles;
  // 🆕 v1.7.2：封面图加载失败（地址过期等）标记失效并静默补抓，
  // 卡片先换平台图标占位，抓到新封面后原地填回。
  container.querySelectorAll('.nine-link-thumb-img').forEach(img => {
    img.addEventListener('error', () => {
      img.style.display = 'none';
      const ph = img.parentElement && img.parentElement.querySelector('.nine-link-ph');
      if (ph) ph.style.display = 'flex';
      const pb = img.parentElement && img.parentElement.querySelector('.nine-link-play');
      if (pb) pb.style.display = 'none'; // 封面没加载出来，占位图标上不放播放按钮
      const tile = img.closest('.nine-link-item');
      markLinkThumbBroken(item.id, tile && tile.getAttribute('data-link-url'));
    });
  });
}

// 思维导图展示模式：中间为封面图，左右两侧按日期分组展示上传批次
function renderNineMindmap(item, container) {
  container.style.gridTemplateColumns = '1fr';
  const shotsWithIdx = (item.shots || []).map((s, idx) => ({ s, idx })).filter(x => x.s.type !== 'reel');
  
  // 按日期分组
  const groups = {};
  shotsWithIdx.forEach(({ s, idx }) => {
    const d = dateStr8(s.addedAt || Date.now());
    if (!groups[d]) groups[d] = [];
    groups[d].push({ s, idx });
  });
  const dateKeys = Object.keys(groups).sort();
  
  const coverEntry = shotsWithIdx.find(x => x.s.pinned) || shotsWithIdx[0];
  // 安全审计 2026-11-27（C-03）：coverSrc 直接拼进 src="..."，导入备份里 dataUrl 带引号可跳出属性注入；只放行 blob:/data:image:，再转义一次（与 getShotImgHtml 同一白名单）。
  const _coverRaw = coverEntry ? getShotSrc(coverEntry.s) : '';
  const coverSrc = (_coverRaw && /^(blob:|data:image\/)/i.test(_coverRaw)) ? _coverRaw : '';
  
  const renderNode = (dateKey) => {
    const list = groups[dateKey];
    const visible = list.slice(0, 6);
    const extra = list.length - visible.length;
    const dLabel = `${dateKey.slice(0,4)}-${dateKey.slice(4,6)}-${dateKey.slice(6,8)}`;
    return `<div class="mindmap-node">
      <div class="mindmap-node-date"><i class="ti ti-calendar-event"></i> ${dLabel} · 共 ${list.length} 张</div>
      <div class="mindmap-thumbs">
        ${visible.map(({s, idx}) => `<div class="mindmap-thumb" data-act="__h129" data-evt="click" data-act-args="${JSON.stringify([item.id, idx]).replace(/"/g, "&quot;")}" title="点击预览">${getShotImgHtml(s, 'width:100%;height:100%;object-fit:cover;')}</div>`).join('')}
        ${extra > 0 ? `<div class="mindmap-thumb more">+${extra}</div>` : ''}
      </div>
    </div>`;
  };
  
  const leftKeys = dateKeys.filter((_, i) => i % 2 === 0);
  const rightKeys = dateKeys.filter((_, i) => i % 2 === 1);
  
  // 安全审计 2026-11-27（C-02）：中央标题原样拼进 innerHTML，恶意标题会执行；改为转义（见下行 escapeHtml）。
  container.innerHTML = `<div class="mindmap-wrap">
    <div class="mindmap-col left">${leftKeys.map(renderNode).join('')}</div>
    <div class="mindmap-center">
      <div class="mindmap-spine"></div>
      ${coverSrc ? `<img class="mindmap-center-img" src="${escapeHtml(coverSrc)}">` : `<div class="mindmap-center-img" style="width:280px;height:280px;display:flex;align-items:center;justify-content:center;"><i class="ti ti-photo" style="font-size:40px;color:var(--txm)"></i></div>`}
      <div class="mindmap-center-label">${escapeHtml(item.title)}</div>
    </div>
    <div class="mindmap-col right">${rightKeys.map(renderNode).join('')}</div>
  </div>`;
}

function closeNineGridModal() { if(document.getElementById('nine-grid-modal')) document.getElementById('nine-grid-modal').classList.remove('show'); }

// 画廊单图独立右键暗网系统控制台
async function handleNineCtx(action) {
  if(document.getElementById('ctx-nine')) document.getElementById('ctx-nine').classList.remove('show');

  const item = DB.items.find(x => x.id === currentNineGridItemId);
  if (!item || nineCtxCurrentIdx === -1) return;
  
  const shot = item.shots[nineCtxCurrentIdx];
  // 若当前右键点击的图片本身在多选范围内，且多选数量 > 1，则视为"批量操作"
  const isBatch = nineGridSelectedIds.size > 1 && nineGridSelectedIds.has(nineCtxCurrentIdx);
  const targetIdxs = isBatch ? Array.from(nineGridSelectedIds) : [nineCtxCurrentIdx];
  
  if (action === 'delete') {
    for (const idx of targetIdxs.slice().sort((a,b)=>b-a)) {
      const s = item.shots[idx]; if (!s || s.type === 'reel') continue;
      if (dirHandle) await moveFs(dirHandle, `${getItemFolderPath(item)}/${shotFileName(s)}`, `已删除（回收站）/${shotTrashFileName(s)}`, true);
      DB.trash.push({ id: uid(), type: 'shot', data: s, originalItemId: item.id, originalTitle: item.title, deletedAt: Date.now() });
      item.shots.splice(idx, 1);
    }
    if (item.shots.length && !item.shots.some(x => x.pinned)) item.shots[0].pinned = true;
    touchRecent(item.id);
    nineGridSelectedIds.clear();
    
    scheduleSave(); renderNineGrid(); updateNineGridToolbar(); renderDetailPanel(); renderLibraryGrid();
    showToast(isBatch ? `✅ 已批量移入回收站，共 ${targetIdxs.length} 张` : '✅ 该图片已移入回收站');
  }
  
  if (action === 'pin') {
    setPinnedShotAndReorder(item, nineCtxCurrentIdx);
    touchRecent(item.id);
    nineGridSelectedIds.clear(); nineCtxCurrentIdx = -1; // 数组顺序已变化，清空索引缓存避免后续误选
    scheduleSave(); renderNineGrid(); renderDetailPanel(); renderLibraryGrid();
    showToast('⭐ 已设为该素材的专属封面');
  }
  
  if (action === 'save') {
    if (isBatch) {
      showToast(`📦 正在打包 ${targetIdxs.length} 张图片...`, 'success');
      try {
        const zip = new JSZip();
        let fc = 0;
        for (const idx of targetIdxs) {
          const s = item.shots[idx]; if (!s || s.type === 'reel') continue;
          const url = await ensureOriginalBlob(item, s) || window.blobCache[s.id] || s.dataUrl; if (!url) continue; // 🆕 v1.5：打包保存要原图
          const resp = await fetch(url); const blob = await resp.blob();
          zip.file(`${sanitizeName(item.title)}_${fc+1}.${cleanExt(s.ext)}`, blob); fc++;
        }
        const content = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(content); a.download = `${sanitizeName(item.title)}-${dateStr8(Date.now())}.zip`; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      } catch(e) { showToast('打包失败：' + e.message, 'error'); }
    } else {
      const url = await ensureOriginalBlob(item, shot) || window.blobCache[shot.id] || shot.dataUrl; // 🆕 v1.5：单张保存要原图
      if (url) { const a = document.createElement('a'); a.href = url; a.download = `${sanitizeName(item.title)}_单独切面提取备份.${cleanExt(shot.ext)}`; a.click(); }
    }
  }
  
  if (action === 'copy') {
    try {
      const clipItems = [];
      const failedSeqs = []; // 修复建议13：记录复制失败的具体张数，而不是只说成功了几张
      let seq = 0;
      for (const idx of targetIdxs) {
        seq++;
        const s = item.shots[idx]; if (!s || s.type === 'reel') continue;
        const url = await ensureOriginalBlob(item, s) || window.blobCache[s.id] || s.dataUrl; if (!url) { failedSeqs.push(seq); continue; } // 🆕 v1.5：复制要原图
        const blob = await new Promise((resolve) => {
          const img = new Image(); img.crossOrigin = 'anonymous'; img.src = url;
          img.onload = () => {
            const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
            c.getContext('2d').drawImage(img, 0, 0);
            c.toBlob(b => resolve(b));
          };
          img.onerror = () => resolve(null);
        });
        if (blob) clipItems.push(new ClipboardItem({'image/png': blob})); else failedSeqs.push(seq);
      }
      if (!clipItems.length) return showToast('未能读取到有效图片数据', 'error');
      await navigator.clipboard.write(clipItems);
      let msg = clipItems.length > 1 ? `✅ 已将 ${clipItems.length} 张图片复制到系统剪贴板` : '✅ 已复制到系统剪贴板';
      if (failedSeqs.length) msg += `（其中第 ${failedSeqs.join('、')} 张读取失败，未能复制）`;
      showToast(msg, failedSeqs.length ? 'warning' : 'success');
    } catch(e) { showToast('浏览器安全限制导致复制失败，可以尝试右键另存图片', 'error'); }
  }
}

// 🆕 v1.3：主页卡片右键"打包导出整个素材"——把该素材下所有非动图切面打包成 zip 下载到本地
// （2026-11-28 恢复：11 月 26 日删分享代码时被连带删掉了，菜单还在、函数没了，点它只在控制台报错、界面上一点动静没有）
async function exportWholeItem(item) {
  if (!item) return;
  const shots = (item.shots || []).filter(s => s.type !== 'reel');
  if (!shots.length) { showToast('该素材暂无图片可导出', 'warning'); return; }

  showToast(`📦 正在打包 ${shots.length} 张图片，请稍候...`, 'success');
  try {
    const zip = new JSZip();
    let fileCount = 0;
    for (const s of shots) {
      const url = await ensureOriginalBlob(item, s) || window.blobCache[s.id] || s.dataUrl; // 🆕 v1.5：导出必须用原图
      if (!url) continue;
      let blob;
      if (url.startsWith('blob:')) {
        const resp = await fetch(url); blob = await resp.blob();
      } else if (url.startsWith('data:')) {
        const arr = url.split(','); const mime = arr[0].match(/:(.*?);/)[1];
        const bStr = atob(arr[1]); const n = bStr.length;
        const u8 = new Uint8Array(n); for (let k = 0; k < n; k++) u8[k] = bStr.charCodeAt(k);
        blob = new Blob([u8], { type: mime });
      } else continue;
      zip.file(`${sanitizeName(item.title)}_${fileCount + 1}.${cleanExt(s.ext)}`, blob);
      fileCount++;
    }
    if (!fileCount) { showToast('未能读取到任何有效图片数据', 'error'); return; }
    const content = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(content);
    a.download = `${sanitizeName(item.title)}-${dateStr8(Date.now())}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    showToast(`✅ 已导出 ${fileCount} 张图片`, 'success');
  } catch (e) {
    showToast('打包失败：' + e.message, 'error');
  }
}

// 批量导出 ZIP 包引擎
async function exportNineGridSelected() {
  if (nineGridSelectedIds.size === 0) return showToast('请先选中需要打包的图片', 'warning');
  const items = DB.items;
  const item = items.find(i => i.id === currentNineGridItemId); if (!item) return;
  
  showToast(`📦 正在打包 ${nineGridSelectedIds.size} 张图片，请稍候...`, 'success');
  
  try {
    const zip = new JSZip();
    const now = new Date();
    const dateStr = `${pad2(now.getMonth()+1)}${pad2(now.getDate())}`;
    const zipName = `${sanitizeName(item.title)}-${dateStr}.zip`;
    
    let fileCount = 0;
    for (const idx of nineGridSelectedIds) {
      const shot = item.shots[idx];
      if (!shot || shot.type === 'reel') continue;
      const url = await ensureOriginalBlob(item, shot) || window.blobCache[shot.id] || shot.dataUrl; // 🆕 v1.5：打包导出要原图
      if (!url) continue;
      
      try {
        let blob;
        if (url.startsWith('blob:')) {
          const resp = await fetch(url);
          blob = await resp.blob();
        } else if (url.startsWith('data:')) {
          const arr = url.split(','); const mime = arr[0].match(/:(.*?);/)[1];
          const bStr = atob(arr[1]); const n = bStr.length;
          const u8 = new Uint8Array(n); for(let k=0;k<n;k++) u8[k]=bStr.charCodeAt(k);
          blob = new Blob([u8], {type: mime});
        } else continue;
        
        const ext = cleanExt(shot.ext);
        zip.file(`${sanitizeName(item.title)}_${fileCount+1}.${ext}`, blob);
        fileCount++;
      } catch(e) {}
    }
    
    if (fileCount === 0) return showToast('未能读取到有效图片数据', 'error');
    
    const content = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(content); a.download = zipName; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    
    nineGridSelectedIds.clear(); renderNineGrid(); updateNineGridToolbar();
    showToast(`✅ 已打包 ${fileCount} 张图片 → ${zipName}`);
  } catch(e) {
    showToast('打包失败：' + e.message, 'error');
  }
}

/* ═══════════════════════════════════════════════════════
   LIGHTBOX (单图极致沉浸放大系统)
═══════════════════════════════════════════════════════ */
function openGallery(itemId, idx) {
  const items = DB.items;
  const item = items.find(i => i.id === itemId); if (!item) return;
  galleryItemId = itemId;
  galleryShots = (item.shots || []).filter(s => s.type !== 'reel'); // 排掉视频废件不渲染
  if (galleryShots.length === 0) return;
  
  // 修正点击的序号偏移（由于踢出了视频产生的底层数组索引差异）
  const rawShot = item.shots[idx];
  galleryIndex = galleryShots.findIndex(s => s.id === rawShot.id);
  if (galleryIndex === -1) galleryIndex = 0;
  
  resetGalleryZoom();
  renderLightbox(); if(document.getElementById('lightbox')) document.getElementById('lightbox').classList.add('show');
}

function renderLightbox() {
  const s = galleryShots[galleryIndex]; if (!s) return;
  resetGalleryZoom(); // 🆕 v1.3：切换图片时重置缩放，避免带着上一张的放大倍数看新图
  const imgEl = document.getElementById('lightbox-img');
  if (imgEl) {
    // 🆕 v1.5：放大查看必须是原图质量（尤其配合滚轮缩放看细节，缩略图放大会糊）。
    // 先用已经有的缩略图/缓存垫一下（切图不留白），原图读好了再无感换上去。
    imgEl.src = window.origBlobCache[s.id] || window.blobCache[s.id] || s.dataUrl || '';
    if (!window.origBlobCache[s.id]) {
      const item = DB.items.find(i => i.id === galleryItemId);
      ensureOriginalBlob(item, s).then(url => {
        if (url && galleryShots[galleryIndex] === s && document.getElementById('lightbox-img')) {
          document.getElementById('lightbox-img').src = url;
        }
      });
    }
  }
  if(document.getElementById('lightbox-counter')) document.getElementById('lightbox-counter').textContent = `${galleryIndex + 1} / ${galleryShots.length}`;
  if(document.getElementById('lightbox-strip')) {
      // 🆕 v1.5-fix2：缩略条只渲染当前前后各 15 张（此前全量），切图时把当前缩略图滚到中间。
      const stripStart = Math.max(0, galleryIndex - 15);
      const stripEnd = Math.min(galleryShots.length, galleryIndex + 16);
      const stripEl = document.getElementById('lightbox-strip');
      stripEl.innerHTML = galleryShots.slice(stripStart, stripEnd).map((shot, k) => {
        const i = stripStart + k;
        return `<div class="lb-strip-thumb ${i === galleryIndex ? 'active' : ''}" data-act="__h130" data-evt="click" data-act-args="${JSON.stringify([i]).replace(/"/g, "&quot;")}">${getShotImgHtml(shot, 'width:100%;height:100%;object-fit:cover; pointer-events:none;')}</div>`;
      }).join('');
      const act = stripEl.querySelector('.lb-strip-thumb.active');
      if (act) { try { act.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) {} }
  }
}

function navGallery(dir, e) { if(e) e.stopPropagation(); if (galleryShots.length) { galleryIndex = (galleryIndex + dir + galleryShots.length) % galleryShots.length; renderLightbox(); } }
function closeLightbox() { if(document.getElementById('lightbox')) document.getElementById('lightbox').classList.remove('show'); resetGalleryZoom(); }

// 🆕 v1.3：大图查看模式下，鼠标滚轮缩放查看细节（左右切图、关闭等其他交互保持不变）
// 🆕 v1.6.0：滚轮以鼠标位置为中心局部放大（不是只会居中放大）；放大后按住拖动可上下左右看局部；
// 拖动不再出原生拖拽小图＋红叉（那是浏览器以为要把图片拖走）；键盘左右键切图。
let galleryZoom = 1;
let galleryPanX = 0, galleryPanY = 0; // 放大后的平移（像素），跟着拖动走
let galleryDragging = false, galleryDragStartX = 0, galleryDragStartY = 0, galleryDragPanX = 0, galleryDragPanY = 0;
const GALLERY_ZOOM_MIN = 1, GALLERY_ZOOM_MAX = 4, GALLERY_ZOOM_STEP = 0.15;
function applyGalleryTransform() {
  const img = document.getElementById('lightbox-img');
  if (!img) return;
  img.style.transform = `translate(${galleryPanX.toFixed(1)}px, ${galleryPanY.toFixed(1)}px) scale(${galleryZoom.toFixed(2)})`;
  img.style.cursor = galleryZoom > 1 ? (galleryDragging ? 'grabbing' : 'grab') : 'zoom-in';
}
function clampGalleryPan() {
  const img = document.getElementById('lightbox-img');
  if (!img) return;
  // 平移最多到图片边缘刚好贴住容器中心：图永远盖着屏幕中心，拖不出去，也拖不丢。
  // 注意不能按“图片比容器大才许动”来夹——小倍数放大时图比容器小，那样会把跟随鼠标的平移清零。
  const maxX = (img.offsetWidth * galleryZoom) / 2;
  const maxY = (img.offsetHeight * galleryZoom) / 2;
  galleryPanX = Math.max(-maxX, Math.min(maxX, galleryPanX));
  galleryPanY = Math.max(-maxY, Math.min(maxY, galleryPanY));
}
function resetGalleryZoom() {
  galleryZoom = 1; galleryPanX = 0; galleryPanY = 0; galleryDragging = false;
  applyGalleryTransform();
}
(function initGalleryWheelZoom() {
  const img = document.getElementById('lightbox-img');
  if (!img) return; // 静态元素，页面加载时就存在，此处一次性绑定即可，无需在每次 renderLightbox 时重复绑定
  img.addEventListener('wheel', function (e) {
    e.preventDefault(); e.stopPropagation();
    const box = document.getElementById('lightbox');
    if (!box) return;
    const oldZoom = galleryZoom;
    const delta = e.deltaY > 0 ? -GALLERY_ZOOM_STEP : GALLERY_ZOOM_STEP;
    galleryZoom = Math.min(GALLERY_ZOOM_MAX, Math.max(GALLERY_ZOOM_MIN, galleryZoom + delta));
    if (galleryZoom === oldZoom) return; // 已经到顶／到底了，不用动
    // 以鼠标位置为中心：先算鼠标离图片布局中心的距离，再按缩放比换算平移，
    // 保证鼠标指的那一点放大后还在鼠标下面（居中放大是把这一点推走了）。
    const boxR = box.getBoundingClientRect();
    const cx = e.clientX - (boxR.left + img.offsetLeft + img.offsetWidth / 2);
    const cy = e.clientY - (boxR.top + img.offsetTop + img.offsetHeight / 2);
    const ratio = galleryZoom / oldZoom;
    galleryPanX = cx - (cx - galleryPanX) * ratio;
    galleryPanY = cy - (cy - galleryPanY) * ratio;
    if (galleryZoom === 1) { galleryPanX = 0; galleryPanY = 0; }
    clampGalleryPan();
    applyGalleryTransform();
  }, { passive: false });
  // 放大后拖动看局部：只在放大了以后才拖，没放大拖了也没用
  img.addEventListener('pointerdown', function (e) {
    if (galleryZoom <= 1) return;
    if (e.button !== undefined && e.button !== 0) return; // 只响应左键
    galleryDragging = true;
    galleryDragStartX = e.clientX; galleryDragStartY = e.clientY;
    galleryDragPanX = galleryPanX; galleryDragPanY = galleryPanY;
    try { img.setPointerCapture(e.pointerId); } catch (err) {}
    img.style.cursor = 'grabbing';
    e.preventDefault();
  });
  img.addEventListener('pointermove', function (e) {
    if (!galleryDragging) return;
    galleryPanX = galleryDragPanX + (e.clientX - galleryDragStartX);
    galleryPanY = galleryDragPanY + (e.clientY - galleryDragStartY);
    clampGalleryPan();
    applyGalleryTransform();
  });
  function endGalleryDrag() {
    if (!galleryDragging) return;
    galleryDragging = false;
    applyGalleryTransform();
  }
  img.addEventListener('pointerup', endGalleryDrag);
  img.addEventListener('pointercancel', endGalleryDrag);
  // 原生图片拖拽会出小缩略图＋红叉（浏览器以为要把图片拖走），直接禁掉，拖动只走上面的平移
  img.addEventListener('dragstart', function (e) { e.preventDefault(); });
})();

document.addEventListener('click', e => { 
  if(e.target.id === 'lightbox') closeLightbox(); 
  document.querySelectorAll('.ctx-menu').forEach(m => m.classList.remove('show')); 
});

/* ═══════════════════════════════════════════════════════
   MODALS: ADD / EDIT / CATEGORY LOGIC
═══════════════════════════════════════════════════════ */
function openAddModal() {
  if (!dirHandle) { showToast('🚨 必须先连接本地文件夹，才能新增素材档案！', 'error'); return; }
  editingItemId = null; formTags = [];
  if(document.getElementById('f-title')) document.getElementById('f-title').value = ''; 
  // 智能识别：如果当前正停留在某个具体分类目录里，新增素材时自动预选该分类，无需重复手动选择
  const smartCatId = (currentFilter && currentFilter.type === 'category') ? currentFilter.value : '';
  selectCategoryOption(smartCatId);
  if(document.getElementById('add-modal-title')) document.getElementById('add-modal-title').innerHTML = '新增素材档案';
  renderFormTags(); if(document.getElementById('add-modal')) document.getElementById('add-modal').classList.add('show');
}

function openEditModal(isCtx = false) {
  const id = isCtx ? ctxCardId : selectedId; const it = DB.items.find(x => x.id === id); if (!it) return;
  editingItemId = it.id; formTags = [...(it.tags || [])];
  
  if(document.getElementById('f-title')) document.getElementById('f-title').value = it.title;
  selectCategoryOption(it.categoryId || '');
  if(document.getElementById('add-modal-title')) document.getElementById('add-modal-title').innerHTML = '编辑素材属性';
  renderFormTags(); if(document.getElementById('add-modal')) document.getElementById('add-modal').classList.add('show');
}
function closeItemModal() { if(document.getElementById('add-modal')) document.getElementById('add-modal').classList.remove('show'); const l = document.getElementById('f-category-list'); if (l) l.classList.remove('show'); const ts = document.getElementById('tag-suggest-list'); if (ts) ts.classList.remove('show'); }

function renderFormTags() {
  const wrap = document.getElementById('tag-input-wrap'); if(!wrap) return;
  Array.from(wrap.querySelectorAll('.tag-chip')).forEach(e => e.remove());
  formTags.forEach((t, i) => {
    const d = document.createElement('div'); d.className = 'tag-chip';
    // 安全审计 2026-11-26（S-02）：标签是用户输入，直接拼 innerHTML 会注入脚本，改为转义后拼接。
    d.innerHTML = `${escapeHtml(t)} <i class="ti ti-x tag-chip-del" data-act="__h131" data-evt="click" data-act-args="${JSON.stringify([i]).replace(/"/g, "&quot;")}"></i>`;
    wrap.insertBefore(d, document.getElementById('tag-text-input'));
  });
}
if(document.getElementById('tag-text-input')) document.getElementById('tag-text-input').addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault(); const v = e.target.value.trim().replace(/,$/, '');
    if (v && !formTags.includes(v)) { formTags.push(v); renderFormTags(); }
    e.target.value = '';
    renderTagSuggestions();
  }
});

// 🆕 v1.4：标签自动补全 / 热门标签推荐。
// 打分规则：同分类下用过的标签优先（权重 x3），其次按全局使用频率排序；已经加过的标签不会重复推荐。
function computeTagSuggestions(prefix, limit) {
  limit = limit || 9;
  const catEl = document.getElementById('f-category');
  const catId = catEl ? catEl.value : '';
  const freqAll = {}, freqCat = {};
  DB.items.forEach(it => {
    (it.tags || []).forEach(t => {
      freqAll[t] = (freqAll[t] || 0) + 1;
      if (catId && it.categoryId === catId) freqCat[t] = (freqCat[t] || 0) + 1;
    });
  });
  const p = (prefix || '').trim().toLowerCase();
  const candidates = Object.keys(freqAll).filter(t => !formTags.includes(t) && (!p || t.toLowerCase().includes(p)));
  candidates.sort((a, b) => ((freqCat[b]||0)*3 + freqAll[b]) - ((freqCat[a]||0)*3 + freqAll[a]));
  return candidates.slice(0, limit);
}
function renderTagSuggestions() {
  const list = document.getElementById('tag-suggest-list'); if (!list) return;
  const input = document.getElementById('tag-text-input');
  const suggestions = computeTagSuggestions(input ? input.value : '');
  if (!suggestions.length) { list.classList.remove('show'); return; }
  list.innerHTML = suggestions.map(t => `<div class="custom-select-option" data-act="__h134" data-evt="click" data-act-args="${JSON.stringify([t]).replace(/"/g, "&quot;")}"><i class="ti ti-tag" style="font-size:12px;color:var(--txm);margin-right:4px;"></i>${escapeHtml(t)}</div>`).join('');
  positionTagSuggestList();
  list.classList.add('show');
}
function positionTagSuggestList() {
  const trigger = document.getElementById('tag-input-wrap');
  const list = document.getElementById('tag-suggest-list');
  if (!trigger || !list) return;
  const r = trigger.getBoundingClientRect();
  const margin = 8;
  list.style.left = Math.max(margin, r.left) + 'px';
  list.style.width = r.width + 'px';
  const spaceBelow = window.innerHeight - r.bottom - margin;
  const spaceAbove = r.top - margin;
  if (spaceBelow >= 120 || spaceBelow >= spaceAbove) {
    list.style.top = (r.bottom + 4) + 'px'; list.style.bottom = 'auto';
    list.style.maxHeight = Math.max(120, Math.min(260, spaceBelow)) + 'px';
  } else {
    list.style.top = 'auto'; list.style.bottom = (window.innerHeight - r.top + 4) + 'px';
    list.style.maxHeight = Math.max(120, Math.min(260, spaceAbove)) + 'px';
  }
}
function pickTagSuggestion(t) {
  if (!formTags.includes(t)) { formTags.push(t); renderFormTags(); }
  const input = document.getElementById('tag-text-input');
  if (input) { input.value = ''; input.focus(); }
  renderTagSuggestions();
}
(function bindTagSuggestEvents() {
  const input = document.getElementById('tag-text-input');
  if (input) { input.addEventListener('focus', renderTagSuggestions); input.addEventListener('input', renderTagSuggestions); }
})();
document.addEventListener('click', e => {
  const wrap = document.getElementById('tag-input-wrap');
  const list = document.getElementById('tag-suggest-list');
  const insideWrap = wrap && wrap.contains(e.target);
  const insideList = list && list.contains(e.target);
  if (!insideWrap && !insideList) { if (list) list.classList.remove('show'); }
});
document.addEventListener('scroll', function (e) {
  const list = document.getElementById('tag-suggest-list');
  if (list && list.classList.contains('show') && e.target !== list) list.classList.remove('show');
}, true);
window.addEventListener('resize', function () {
  const list = document.getElementById('tag-suggest-list');
  if (list && list.classList.contains('show')) list.classList.remove('show');
});

// 素材改名时使用：不仅把物理文件夹改名，还把文件夹内每张图片的文件名前缀也同步改成新标题，
// 保证在文件管理器里手动查看时，文件夹名和里面的文件名都是一致的最新标题
async function renameItemFolderWithFiles(item, oldPath, newPath) {
  const sParts = oldPath.split('/'); const sName = sParts.pop();
  const sDir = await getDirHandleByPath(dirHandle, sParts.join('/'), false); if (!sDir) return false;
  const dParts = newPath.split('/'); const dName = dParts.pop();
  const dParentDir = await getDirHandleByPath(dirHandle, dParts.join('/'), true); if (!dParentDir) return false;
  try {
    const srcHandle = await sDir.getDirectoryHandle(sName);
    const destHandle = await dParentDir.getDirectoryHandle(dName, { create: true });
    let seq = 0;
    for (const shot of item.shots || []) {
      if (shot.type === 'reel') continue;
      seq++;
      const oldFName = shotFileName(shot);
      let fh;
      try { fh = await srcHandle.getFileHandle(oldFName); } catch(e) { continue; } // 找不到对应原文件就跳过，不阻断整体流程
      const file = await fh.getFile();
      const newFName = buildShotFileName(item, shot, seq); // 此时 item.title 已经是新标题，文件名会自动带上新前缀
      const w = await (await destHandle.getFileHandle(newFName, { create: true })).createWritable();
      await w.write(file); await w.close();
      shot.fileName = newFName;
    }
    await sDir.removeEntry(sName, { recursive: true }).catch(() => {});
    return true;
  } catch(e) { return false; }
}

async function saveItemModal() {
  const tEl = document.getElementById('f-title');
  const t = tEl ? tEl.value.trim() : ''; if (!t) return showToast('标题必填', 'error');
  const cId = document.getElementById('f-category') ? document.getElementById('f-category').value : '';
  
  if (isDuplicateItemTitle(t, cId, editingItemId)) {
    return showToast(`❌ 该分类下已存在同名素材「${t}」，请更换一个名称`, 'error');
  }
  
  if (editingItemId) {
    const it = DB.items.find(x => x.id === editingItemId);
    pushUndoSnapshot(editingItemId, '编辑素材信息'); // 修复建议4：编辑前记录撤销快照
    const oldPath = getItemFolderPath(it);
    const prevTitle = it.title, prevCat = it.categoryId;
    const prevFileNames = (it.shots || []).map(s => s.fileName); // 用于搬迁失败时回滚文件名
    const titleChanged = it.title !== t;
    it.title = t; it.categoryId = cId; it.tags = [...formTags];
    const newPath = getItemFolderPath(it);
    if (dirHandle && oldPath !== newPath) {
      // 标题变了：连文件夹内每张图片的文件名前缀也一起同步改新；只是换分类目录：单纯搬迁文件夹即可，不用碰文件名
      const ok = titleChanged
        ? await renameItemFolderWithFiles(it, oldPath, newPath)
        : await moveFs(dirHandle, oldPath, newPath, false);
      if (!ok) {
        // 物理搬迁失败：回滚素材标题/分类/文件名，避免数据库与硬盘路径脱节导致图片"损坏"
        it.title = prevTitle; it.categoryId = prevCat;
        (it.shots || []).forEach((s, i) => { s.fileName = prevFileNames[i]; });
        showToast('❌ 物理文件夹搬迁失败，素材修改未生效，请检查硬盘权限后重试', 'error');
        return;
      }
      // 立即固化保存，避免防抖延迟期间刷新/断电导致物理路径与数据库记录不一致
      await saveToFolder();
      // 🆕 v1.5：文件夹搬迁只是换了磁盘路径，内存里已经缓存的 Blob URL 仍然有效，不需要重新加载
    }
  } else {
    if (!dirHandle) { showToast('🚨 必须先连接本地文件夹，才能保存新素材！', 'error'); return; }
    const it = { id: uid(), title: t, categoryId: cId, tags: [...formTags], links: [], shots: [], createdAt: Date.now() };
    DB.items.unshift(it); selectedId = it.id;
    await getDirHandleByPath(dirHandle, getItemFolderPath(it), true);
  }
  touchRecent(editingItemId || selectedId);
  closeItemModal(); switchView('lib'); scheduleSave();

  // 修复建议11：同分类内已阻止重名，这里针对"跨分类同名"给一个不阻断操作的轻提示，避免用户混淆到底是哪一个
  const sameNameElsewhere = DB.items.some(it => it.id !== editingItemId && it.categoryId !== cId && (it.title||'').trim().toLowerCase() === t.toLowerCase());
  if (sameNameElsewhere) showToast(`ℹ️ 提示：其他分类下也存在同名素材「${t}」，注意区分`, 'warning');
}

let quickAddCategoryTarget = false;
// 修复：自定义分类下拉选择器逻辑（原生 select 的下拉列表高度无法可靠跨浏览器控制，改用自定义列表）
function toggleCategoryDropdown() {
  const list = document.getElementById('f-category-list'); if (!list) return;
  const willShow = !list.classList.contains('show');
  list.classList.toggle('show');
  if (willShow) positionCategoryDropdown();
}
// 🆕 v1.3：下拉列表改为 position:fixed，坐标由触发按钮的实际屏幕位置动态计算，
// 这样无论外层弹窗多小、是否可滚动，列表都能完整显示在触发按钮正下方（空间不够则自动改往上展开），不会被裁切或压住下面的表单。
function positionCategoryDropdown() {
  const trigger = document.getElementById('f-category-trigger');
  const list = document.getElementById('f-category-list');
  if (!trigger || !list) return;
  const r = trigger.getBoundingClientRect();
  const margin = 8;
  list.style.left = Math.max(margin, r.left) + 'px';
  list.style.width = r.width + 'px';
  const spaceBelow = window.innerHeight - r.bottom - margin;
  const spaceAbove = r.top - margin;
  if (spaceBelow >= 160 || spaceBelow >= spaceAbove) {
    list.style.top = (r.bottom + 4) + 'px';
    list.style.bottom = 'auto';
    list.style.maxHeight = Math.max(160, Math.min(360, spaceBelow)) + 'px';
  } else {
    list.style.top = 'auto';
    list.style.bottom = (window.innerHeight - r.top + 4) + 'px';
    list.style.maxHeight = Math.max(160, Math.min(360, spaceAbove)) + 'px';
  }
}
// 弹窗内容滚动、或窗口尺寸变化时，触发按钮的位置会跟着变，此时直接收起下拉列表（比实时跟随更稳妥，不会有位置误差）
document.addEventListener('scroll', function (e) {
  const list = document.getElementById('f-category-list');
  if (list && list.classList.contains('show') && e.target !== list) list.classList.remove('show');
}, true);
window.addEventListener('resize', function () {
  const list = document.getElementById('f-category-list');
  if (list && list.classList.contains('show')) list.classList.remove('show');
});
function renderCategoryDropdown(selectedId) {
  const list = document.getElementById('f-category-list'); if (!list) return;
  const options = [{ id: '', name: '无分类归属' }, ...DB.categories, { id: '__new_category__', name: '+ 新建目录…' }];
  // 安全审计 2026-11-26（S-03）：分类名是用户输入，直接拼 innerHTML 会注入脚本，改为转义后拼接。
  list.innerHTML = options.map(c => `<div class="custom-select-option${c.id === (selectedId || '') ? ' active' : ''}" data-act="__h132" data-evt="click" data-act-args="${JSON.stringify([c.id]).replace(/"/g, "&quot;")}">${escapeHtml(c.name)}</div>`).join('');
}
function selectCategoryOption(id) {
  if (id === '__new_category__') {
    document.getElementById('f-category-list').classList.remove('show');
    handleCategorySelectChange({ value: '__new_category__' });
    return;
  }
  if(document.getElementById('f-category')) document.getElementById('f-category').value = id;
  const cat = DB.categories.find(c => c.id === id);
  if(document.getElementById('f-category-trigger-text')) document.getElementById('f-category-trigger-text').textContent = cat ? cat.name : '无分类归属';
  const list = document.getElementById('f-category-list'); if (list) { list.classList.remove('show'); renderCategoryDropdown(id); }
}
// 🆕 v1.4：#f-category-list 现在是顶层节点、不再是 #f-category-wrap 的子元素（见上方挪动位置的说明），
// 所以这里的"点击外部即收起"判断要同时把列表本身算作"内部"，否则点选项那一下会先被这里判定成"点了外部"而误关。
document.addEventListener('click', e => {
  const wrap = document.getElementById('f-category-wrap');
  const list = document.getElementById('f-category-list');
  const insideWrap = wrap && wrap.contains(e.target);
  const insideList = list && list.contains(e.target);
  if (!insideWrap && !insideList) { if (list) list.classList.remove('show'); }
});
function handleCategorySelectChange(sel) {
  if (sel.value === '__new_category__') {
    const revertId = editingItemId ? (DB.items.find(x=>x.id===editingItemId)||{}).categoryId||'' : '';
    if(document.getElementById('f-category')) document.getElementById('f-category').value = revertId;
    const cat = DB.categories.find(c => c.id === revertId);
    if(document.getElementById('f-category-trigger-text')) document.getElementById('f-category-trigger-text').textContent = cat ? cat.name : '无分类归属';
    openAddCategoryModal(true);
  }
}
function openAddCategoryModal(fromQuickAdd = false) {
  if (!dirHandle) { showToast('🚨 必须先连接本地文件夹，才能新建分类目录！', 'error'); return; }
  ctxCatId = null; quickAddCategoryTarget = fromQuickAdd; if(document.getElementById('f-cat-name')) document.getElementById('f-cat-name').value = ''; if(document.getElementById('cat-modal')) document.getElementById('cat-modal').classList.add('show'); }
async function saveCatModal() {
  const n = document.getElementById('f-cat-name') ? document.getElementById('f-cat-name').value.trim() : ''; if (!n) return;
  let newCatId = null;
  
  if (isDuplicateCategoryName(n, ctxCatId)) {
    return showToast(`❌ 分类名称「${n}」已存在，请更换一个名称`, 'error');
  }
  
  if (ctxCatId) {
    const c = DB.categories.find(x => x.id === ctxCatId);
    if (c && c.name !== n) {
      const oCat = sanitizeName(c.name); const nCat = sanitizeName(n);
      const oldName = c.name;
      if (dirHandle) {
        const iMs = DB.items.filter(i => i.categoryId === c.id);
        // 先尝试物理搬迁文件夹，全部成功后才提交改名，避免物理文件与数据库脱节
        let allOk = true;
        const oldPaths = iMs.map(iM => `素材截图/${oCat}/${sanitizeName(iM.title)}_${iM.id}`);
        const newPaths = iMs.map(iM => `素材截图/${nCat}/${sanitizeName(iM.title)}_${iM.id}`);
        let movedCount = 0;
        for (let i = 0; i < iMs.length; i++) {
          const ok = await moveFs(dirHandle, oldPaths[i], newPaths[i], false);
          if (!ok) { allOk = false; break; }
          movedCount++;
        }
        if (!allOk) {
          // 回滚：把已经搬迁成功的文件夹搬回原位，确保物理文件与数据库状态保持一致
          for (let i = 0; i < movedCount; i++) { await moveFs(dirHandle, newPaths[i], oldPaths[i], false); }
          showToast('❌ 物理文件夹搬迁失败，分类名称未修改，请检查硬盘权限后重试', 'error');
          return;
        }
        c.name = n;
        const oDir = await getDirHandleByPath(dirHandle, `素材截图/${oCat}`, false);
        if (oDir) { let emp = true; for await (const e of oDir.entries()) { emp = false; break; } if (emp) await (await getDirHandleByPath(dirHandle, '素材截图')).removeEntry(oCat).catch(()=>{}); }
        // 立即固化保存，避免防抖延迟期间刷新/断电导致物理路径与数据库记录不一致
        await saveToFolder();
        // 🆕 v1.5：同上，文件夹搬迁不影响内存里已缓存的 Blob URL
      } else {
        c.name = n;
      }
    }
  } else { newCatId = uid(); DB.categories.push({ id: newCatId, name: n }); }
  if(document.getElementById('cat-modal')) document.getElementById('cat-modal').classList.remove('show'); 
  scheduleSave(); 
  if(typeof renderSidebarStats === 'function') renderSidebarStats();
  if (currentView === 'lib') renderLibrary();
  if (quickAddCategoryTarget && newCatId) {
    if (document.getElementById('f-category')) selectCategoryOption(newCatId);
  }
  quickAddCategoryTarget = false;
}

/* ═══════════════════════════════════════════════════════
   SYSTEM EXPORT (大基建报表输出与数据脱出)
═══════════════════════════════════════════════════════ */
function openExport() { if(document.getElementById('export-modal')) document.getElementById('export-modal').classList.add('show'); }

function exportJSON() {
  const exp = { items: DB.items, categories: DB.categories, accounts: DB.accounts, trash: DB.trash, settings: DB.settings, version: DB.version, exportedAt: new Date().toISOString() };
  downloadText(JSON.stringify(exp, null, 2), `素材参考库备份_${Date.now()}.json`, 'application/json');
  if(document.getElementById('export-modal')) document.getElementById('export-modal').classList.remove('show'); showToast('✅ JSON 数据已导出');
}
function exportWSJSON() {
  const exp = { workspace: WS, exportedAt: new Date().toISOString() };
  downloadText(JSON.stringify(exp, null, 2), `工作台备份_${Date.now()}.json`, 'application/json');
  if(document.getElementById('export-modal')) document.getElementById('export-modal').classList.remove('show'); showToast('✅ 工作台数据已导出');
}
function exportCSV() {
  // 安全审计 2026-11-26（S-04）：CSV 注入。标题/分类/标签是用户输入：①引号没转义会跳出字段；②开头是 = + - @ 等会被 Excel 当公式执行。
  // 统一用 csvCell 包起来：引号双写，危险开头前加单引号变纯文本。
  const csvCell = v => {
    let s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const head = ['标题名称', '所属分类', '标签', '链接数'];
  const rows = DB.items.map(it => [
    csvCell(it.title || ''),
    csvCell((DB.categories.find(c => c.id === it.categoryId) || {}).name || '无分类'),
    csvCell((it.tags || []).join(', ')),
    (it.links || []).length
  ]);
  downloadText('\uFEFF' + [head, ...rows].map(r => r.join(',')).join('\n'), `素材汇总报表_${Date.now()}.csv`, 'text/csv;charset=utf-8');
  if(document.getElementById('export-modal')) document.getElementById('export-modal').classList.remove('show'); showToast('✅ CSV 报表已生成');
}

// 🆕 v1.6.0：完整备份——把整个存放目录打成一个压缩包（卡片、分类、网址、设置、图片全都在里面）。
// 注意：以前的「备份全量 JSON」只导记录不含图片，不算完整备份；要整库搬走请用这个。
async function exportFullBackup() {
  if (!dirHandle) { showToast('请先连接本地文件夹', 'error'); return; }
  const modal = document.getElementById('export-modal');
  if (modal) modal.classList.remove('show');
  showToast('📦 正在打包整个文件夹，请稍候…', 'success');
  try {
    const zip = new JSZip();
    let fileCount = 0;
    async function walk(handle, prefix) {
      for await (const entry of handle.values()) {
        const path = prefix ? prefix + '/' + entry.name : entry.name;
        if (entry.kind === 'directory') {
          await walk(entry, path);
        } else {
          zip.file(path, await entry.getFile());
          fileCount++;
        }
      }
    }
    await walk(dirHandle, '');
    if (!fileCount) { showToast('文件夹是空的，没有可备份的内容', 'warning'); return; }
    const content = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(content);
    a.download = `素材参考库完整备份_${dateStr8(Date.now())}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    showToast(`✅ 完整备份已导出，共 ${fileCount} 个文件`);
  } catch (err) {
    console.error(err);
    showToast('❌ 打包失败：' + (err && err.message ? err.message : '未知错误'), 'error');
  }
}

function triggerImportFullBackup() {
  const inp = document.getElementById('import-zip-input');
  if (inp) { inp.value = ''; inp.click(); }
}

// 🆕 v1.6.0：完整恢复——先选备份包，再选一个存放文件夹，整个库导入到指定文件夹里。
async function handleImportFullBackup(e) {
  const file = e.target.files[0];
  if (e.target) e.target.value = '';
  if (!file) return;
  let zip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch (err) {
    showToast('❌ 这个文件不是有效的压缩包', 'error');
    return;
  }
  // 找到 database.json：允许包里多一层文件夹（比如直接把文件夹打了包）
  const names = Object.keys(zip.files).filter(n => !zip.files[n].dir);
  // 🆕 v1.7.2 安全修复：解压上限——条目数、声明总大小、单文件大小超限直接拒绝，
  // 防特制备份包（zip 炸弹）填满磁盘。声明大小读不到时靠写入时实际累计兜底。
  const MAX_BACKUP_ENTRIES = 20000, MAX_BACKUP_TOTAL = 2 * 1024 * 1024 * 1024, MAX_BACKUP_SINGLE = 1024 * 1024 * 1024;
  if (names.length > MAX_BACKUP_ENTRIES) { showToast('❌ 备份包文件数量异常（超过 20000 个），已拒绝导入', 'error'); return; }
  let _declaredTotal = 0;
  for (const n of names) {
    const sz = zip.files[n]._data && zip.files[n]._data.uncompressedSize;
    if (typeof sz === 'number' && sz > 0) {
      if (sz > MAX_BACKUP_SINGLE) { showToast('❌ 备份包里有异常大的文件，已拒绝导入', 'error'); return; }
      _declaredTotal += sz;
    }
  }
  if (_declaredTotal > MAX_BACKUP_TOTAL) { showToast('❌ 备份包解压后超过 2GB，已拒绝导入', 'error'); return; }
  let rootPrefix = '';
  if (!names.includes('database.json')) {
    const nested = names.filter(n => /^[^/]+\/database\.json$/.test(n));
    if (nested.length === 1) rootPrefix = nested[0].slice(0, -'database.json'.length);
    else { showToast('❌ 这个压缩包里没有 database.json，不是完整备份', 'error'); return; }
  }
  if (!('showDirectoryPicker' in window)) { showToast('当前浏览器内核过旧，不支持直接读写本地硬盘，请使用电脑端的 Chrome 或 Edge 浏览器', 'error'); return; }
  let destHandle;
  try {
    destHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (err) { return; } // 用户取消了选择，什么都不做
  let hasExisting = false;
  try { const f = await destHandle.getFileHandle('database.json', { create: false }); hasExisting = !!f; } catch (err) {}
  const doImport = async () => {
    try {
      showToast('📥 正在导入到选中的文件夹，请稍候…', 'success');
      let count = 0, writtenTotal = 0;
      for (const name of names) {
        const rel = rootPrefix ? name.slice(rootPrefix.length) : name;
        if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) continue;
        const blob = await zip.files[name].async('blob');
        // 🆕 v1.7.2：实际写入字节累计核对，超限立即中止（声明大小可能造假）
        if (blob.size > MAX_BACKUP_SINGLE || writtenTotal + blob.size > MAX_BACKUP_TOTAL) {
          showToast('❌ 备份包实际大小超过上限，已中止导入', 'error');
          return;
        }
        const parts = rel.split('/');
        const fileName = parts.pop();
        const dir = await getDirHandleByPath(destHandle, parts.join('/'), true);
        if (!dir) continue;
        const fh = await dir.getFileHandle(fileName, { create: true });
        const w = await fh.createWritable();
        await w.write(blob);
        await w.close();
        writtenTotal += blob.size;
        count++;
      }
      // 切到新文件夹：先把内存里旧库和图片缓存清掉，再按新文件夹重新加载
      DB = { items: [], categories: [], accounts: [], trash: [], recent: [], settings: { blockMainland: true, thumbSize: 180, nineCols: '4', nineRatio: '1/1', theme: 'auto' }, version: '1.3' };
      WS = { scripts: [], tasks: [], notes: [], intakes: [], weekly: {}, order: ['scripts', 'tasks', 'notes', 'intakes', 'weekly'], collapsed: {} };
      for (const cache of [window.blobCache, window.stripBlobCache, window.origBlobCache]) {
        if (!cache) continue;
        for (const k of Object.keys(cache)) { try { URL.revokeObjectURL(cache[k]); } catch (err) {} delete cache[k]; }
      }
      selectedId = null; currentView = 'lib'; currentFilter = { type: 'all' };
      dirHandle = destHandle;
      await FsStore.set('root_dir', dirHandle);
      const importModal = document.getElementById('import-modal');
      if (importModal) importModal.classList.remove('show');
      await setupWorkspace();
      renderLibrary();
      renderDetailPanel();
      showToast(`✅ 完整备份已导入到「${dirHandle.name}」，共 ${count} 个文件`);
    } catch (err) {
      console.error(err);
      showToast('❌ 导入失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    }
  };
  if (hasExisting) {
    openGenericConfirm({ title: '导入确认', body: '这个文件夹里已经有一个素材库，导入会用备份包里的内容覆盖它，继续吗？', confirmLabel: '确定导入', danger: true, onConfirm: doImport });
  } else {
    await doImport();
  }
}
function downloadText(txt, fn, type) {
  const b = new Blob([txt], { type }); const u = URL.createObjectURL(b);
  const a = document.createElement('a'); a.href = u; a.download = fn; a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}

// 绑定全局键盘操作逻辑体系
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { 
    closeLightbox(); closeNineGridModal(); 
  }
  // 🆕 v1.6.0：灯箱开着时，键盘左右键切换上一张／下一张（不用只点两边的箭头）。
  // 带 Ctrl/Cmd 的左右键是九宫格里移动位置的快捷键，这里只接不带修饰键的。
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const lb = document.getElementById('lightbox');
    if (lb && lb.classList.contains('show')) {
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')) return;
      e.preventDefault();
      navGallery(e.key === 'ArrowLeft' ? -1 : 1);
    }
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); openAddModal(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); scheduleSave(); showToast('手动保存触发成功','success'); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return; // 输入框内的 Ctrl+Z 交给浏览器原生文本撤销
    e.preventDefault(); performUndo();
  }
});

/* ═══════════════════════════════════════════════════════
   SIDEBAR TOGGLE (侧边栏收缩控制)
═══════════════════════════════════════════════════════ */
let sidebarCollapsed = false;
function toggleSidebar() {
  sidebarCollapsed = !sidebarCollapsed;
  const sidebar = document.getElementById('sidebar');
  const icon = document.getElementById('sidebar-toggle-icon');
  if (sidebar) sidebar.classList.toggle('collapsed', sidebarCollapsed);
  if (icon) icon.className = sidebarCollapsed ? 'ti ti-layout-sidebar-right' : 'ti ti-layout-sidebar';
}

let detailCollapsed = false;
function toggleDetailSidebar() {
  detailCollapsed = !detailCollapsed;
  const detail = document.getElementById('detail');
  const icon = document.getElementById('detail-toggle-icon');
  if (detail) detail.classList.toggle('collapsed', detailCollapsed);
  if (icon) icon.className = detailCollapsed ? 'ti ti-layout-sidebar' : 'ti ti-layout-sidebar-right';
}

// 修复建议5：窄屏（如平板竖屏）自动收起两侧栏，避免主内容被挤压；只在首次跨过断点时自动收一次，不会打架用户之后的手动展开
let autoCollapseApplied = false;
function applyResponsiveLayout() {
  if (window.innerWidth < 860 && !autoCollapseApplied) {
    autoCollapseApplied = true;
    if (!sidebarCollapsed) toggleSidebar();
    if (!detailCollapsed) toggleDetailSidebar();
  }
}
window.addEventListener('resize', () => { clearTimeout(window._responsiveTimer); window._responsiveTimer = setTimeout(applyResponsiveLayout, 200); });
// 快捷键 [ 切换侧边栏
document.addEventListener('keydown', e => {
  if (e.key === '[' && !e.ctrlKey && !e.metaKey) {
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')) return;
    toggleSidebar();
  }
});

/* ═══════════════════════════════════════════════════════
   UPDATE CHECKER (版本更新检测系统)
═══════════════════════════════════════════════════════ */
// 🆕 v1.5-fix：更新检查节流与缓存（见 A-09）。自动检查 6 小时最多跑一次网络请求；
// 手动检查 10 秒内最多 1 次；403/429 进入退避，恢复前不再发请求。
// 🆕 v1.5-fix2：只提示正式版。/releases/latest 只返回最新正式版（不含 prerelease/draft）。
let _updateCheckCache = { at: 0, data: null };
let _updateBackoffUntil = 0;
let _lastManualUpdateCheckAt = 0;
let _updateCheckInflight = false; // 🆕 2026-12-01：正在查更新时再点不再另起请求（见 checkForUpdate）
let _pendingUpdateVersion = '';
const UPDATE_CHECK_CACHE_MS = 6 * 60 * 60 * 1000;
const UPDATE_MANUAL_MIN_INTERVAL_MS = 10 * 1000;
function _parseReleaseVersion(tag) {
  // 🆕 v1.5-fix：只取开头的数字段（如 1.5.1），不再把 1.5.1-beta2 误算成 1.5.12。
  const m = /^v?(\d+(?:\.\d+)*)/.exec(String(tag || '').trim());
  return m ? m[1] : '';
}
function _isNewerVersion(remote, local) {
  const r = String(remote).split('.').map(Number);
  const l = String(local).split('.').map(Number);
  const len = Math.max(r.length, l.length);
  for (let i = 0; i < len; i++) {
    const rv = r[i] || 0, lv = l[i] || 0;
    if (rv > lv) return true;
    if (rv < lv) return false;
  }
  return false;
}
function _maybeShowUpdate(data, isManual) {
  const latestVer = data.latestVer;
  if (!latestVer) { if (isManual) showToast('✅ 暂无发布版本，当前已是最新', 'success'); return; }
  const skipped = (DB.settings && DB.settings.skippedUpdateVersion) || '';
  if (latestVer === skipped) {
    if (isManual) showToast('已暂时忽略 v' + latestVer + '，下个版本发布时再提示', 'warning');
    return;
  }
  if (_isNewerVersion(latestVer, APP_VERSION)) {
    showUpdateModal(latestVer, data.notes, data.downloadUrl);
  } else if (isManual) {
    showToast('✅ 当前已是最新版本 v' + APP_VERSION, 'success');
  }
}
async function checkForUpdate(isManual = false) {
  if (!GITHUB_REPO) {
    if (isManual) showToast('⚙️ 当前版本暂不支持在线更新检测', 'warning');
    return;
  }
  if (!navigator.onLine) {
    if (isManual) showToast('📵 当前离线，无法检测更新', 'warning');
    return;
  }
  const now = Date.now();
  if (!isManual && _updateCheckCache.data && now - _updateCheckCache.at < UPDATE_CHECK_CACHE_MS) {
    _maybeShowUpdate(_updateCheckCache.data, false);
    return;
  }
  // 静默检查也不另起一个请求：手动正在查时，静默那次直接让路，等手动那次的结果。
  if (!isManual && _updateCheckInflight) return;
  // 正在查时再点，先报“正在检查更新”——这句判断要放在“操作频繁”前面，
  // 不然查着查着再点只会报操作频繁，用户还是不知道到底在不在查。
  if (isManual && _updateCheckInflight) { showToast('正在检查更新，请稍等…', 'warning'); return; }
  if (isManual) {
    if (now - _lastManualUpdateCheckAt < UPDATE_MANUAL_MIN_INTERVAL_MS) { showToast('操作频繁，请稍后再试', 'warning'); return; }
    _lastManualUpdateCheckAt = now;
  }
  if (now < _updateBackoffUntil) {
    if (isManual) showToast(`更新检查受限，请约 ${Math.ceil((_updateBackoffUntil - now) / 60000)} 分钟后再试`, 'warning');
    return;
  }

  // 🆕 2026-12-01：真机上“检查更新”点了没反应、页面看着像卡死——旧代码只靠
  // AbortController 断开请求：请求一旦挂死不回包，按钮没有任何状态、也没有任何
  // 兜底提示，用户只能干等，反复点也只是重新挂死。现在加三重保险：
  // ① 正在查时再点直接提示“正在检查更新”，不再另起一个请求（判断在函数开头）；
  // ② 按钮点下就变灰写“检查中…”，查完一定恢复；
  // ③ 10 秒竞速超时（就算请求不认 abort 信号，竞速分支到时也一定返回），
  // 超时一定报一句，不会悄悄没下文。
  const _updBtn = document.getElementById('btn-check-update');
  _updateCheckInflight = true;
  if (isManual && _updBtn) { _updBtn.disabled = true; _updBtn.textContent = '检查中…'; }

  try {
    // 🆕 2026-12-01：真机上点“检查更新”没反应——之前是裸 fetch 没超时，网络一卡就永远等不到回应，
    // 按钮看着像卡死了。10 秒没回应就主动断掉、给一句话，10 秒后能再点。
    if (isManual) showToast('🔍 正在检查更新…', 'success');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    let _updTimeoutTimer = null;
    const _updTimeoutP = new Promise((_, reject) => { _updTimeoutTimer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} reject(new DOMException('The operation was aborted.', 'AbortError')); }, 10000); });
    let res;
    try {
      // 只取最新正式版（此前拉全部 releases 列表，含测试版）。
      // 竞速超时：请求本身不认 abort 信号也照样 10 秒返回，不会无限挂死。
      res = await Promise.race([
        fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
          headers: { 'Accept': 'application/vnd.github.v3+json' },
          signal: ctrl.signal
        }),
        _updTimeoutP
      ]);
    } finally {
      clearTimeout(timer);
      if (_updTimeoutTimer) clearTimeout(_updTimeoutTimer);
    }
    if (res.status === 404) {
      if (isManual) showToast('✅ 暂无发布版本，当前已是最新', 'success');
      return;
    }
    if (res.status === 403 || res.status === 429) {
      let waitMs = 60 * 60 * 1000;
      try {
        const reset = res.headers.get('x-ratelimit-reset');
        if (reset) waitMs = Math.max(60000, Number(reset) * 1000 - Date.now());
        const ra = res.headers.get('retry-after');
        if (ra) waitMs = Math.max(waitMs, Number(ra) * 1000);
      } catch (e) {}
      _updateBackoffUntil = Date.now() + waitMs;
      if (isManual) showToast(`❌ 更新检查受限（HTTP ${res.status}），约 ${Math.ceil(waitMs / 60000)} 分钟后恢复`, 'error');
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const rel = await res.json();
    const data0 = Array.isArray(rel) ? rel[0] : rel;
    if (!data0 || !data0.tag_name) {
      if (isManual) showToast('✅ 暂无发布版本，当前已是最新', 'success');
      return;
    }
    const latestVer = _parseReleaseVersion(data0.tag_name);
    const notes = (data0.body || '').trim() || '暂无更新说明。';
    // 资产优先找 .zip（仓库 workflow 实际发的就是 zip），再找 .html / 含“素材”的文件。
    const assets = data0.assets || [];
    const asset = assets.find(a => a.name.endsWith('.zip')) || assets.find(a => a.name.endsWith('.html') || a.name.includes('素材'));
    const downloadUrl = asset
      ? asset.browser_download_url
      : `https://github.com/${GITHUB_REPO}/releases/latest`;

    const data = { latestVer, notes, downloadUrl };
    _updateCheckCache = { at: Date.now(), data };
    _maybeShowUpdate(data, isManual);
  } catch (e) {
    // 🆕 2026-12-01：超时单独报一句，别跟别的网络错混在一起
    if (isManual) showToast(e && e.name === 'AbortError' ? '❌ 检测超时（10 秒没回应），请检查网络后重试' : '❌ 检测失败：' + (e.message || '网络错误'), 'error');
  } finally {
    // 不管成功、失败还是超时，按钮和“正在查”标记一定恢复，下次点一定有反应。
    _updateCheckInflight = false;
    if (isManual && _updBtn) { _updBtn.disabled = false; _updBtn.textContent = '检查更新'; }
  }
}

// 🆕 2026-12-01：更新提醒框的发布说明按“新增／优化／修复”分组画成淡色卡片（绿／蓝／红用插件现有的状态色），
// 标题加粗变色、带条数，条目保留“- ”前缀；发布说明自带的标题行（素材参考库 vX.Y.Z …）跳过不画；
// 没有分组标题的老说明（平铺的、“暂无更新说明。”）仍是纯文字，不硬分组。
// 说明文字是发布页上拉下来的外部文字：纯文字走 textContent，分组走 innerHTML 但每一段都先 escapeHtml，不执行。
const _UPD_GROUP_STYLE = {
  '新增': { color: 'var(--txgr)', bg: 'var(--bggr)' },
  '优化': { color: 'var(--txac)', bg: 'var(--bgac)' },
  '修复': { color: 'var(--txdr)', bg: 'var(--bgdr)' },
};
const _UPD_NOTES_PLAIN_CSS = 'font-size:12px;color:var(--tx2);line-height:1.7;white-space:pre-wrap;background:var(--s0);border-radius:var(--radius-xs);padding:12px 14px;border:0.5px solid var(--bd);font-family:var(--font);';
const _UPD_NOTES_GROUPED_CSS = 'font-size:12px;color:var(--tx2);line-height:1.7;font-family:var(--font);';
function parseUpdateNotes(notes) {
  const groups = [], intro = [];
  let cur = null;
  String(notes == null ? '' : notes).split(/\r?\n/).forEach(raw => {
    const line = raw.trim();
    if (!line) return;
    if (/^(新增|优化|修复)$/.test(line)) { cur = { name: line, lines: [] }; groups.push(cur); return; }
    if (!cur) {
      if (/^(?:#+\s*)?(?:素材参考库|v?\d+\.\d+)/i.test(line)) return; // 自带的标题行，框里已经有版本号了
      intro.push(line);
      return;
    }
    cur.lines.push(line);
  });
  return { groups, intro };
}
function renderUpdateNotes(box, notes) {
  if (!box) return;
  const parsed = parseUpdateNotes(notes);
  if (!parsed.groups.length) { // 老说明：纯文字
    box.style.cssText = _UPD_NOTES_PLAIN_CSS;
    box.textContent = notes;
    return;
  }
  box.style.cssText = _UPD_NOTES_GROUPED_CSS;
  let html = '';
  if (parsed.intro.length) html += `<div style="margin-bottom:8px;">${parsed.intro.map(t => escapeHtml(t)).join('<br>')}</div>`;
  parsed.groups.forEach(g => {
    if (!g.lines.length) return;
    const st = _UPD_GROUP_STYLE[g.name];
    const isBullet = t => /^[-*•]\s/.test(t);
    const count = g.lines.filter(isBullet).length || g.lines.length;
    html += `<div style="margin-bottom:8px;padding:10px 12px;border-radius:var(--radius-xs);background:${st.bg};">`
      + `<div style="font-weight:700;color:${st.color};margin-bottom:4px;">${escapeHtml(g.name)} · ${count} 条</div>`
      + g.lines.map(t => isBullet(t)
          ? `<div style="padding-left:1em;text-indent:-1em;">${escapeHtml(t)}</div>`
          : `<div>${escapeHtml(t)}</div>`).join('')
      + `</div>`;
  });
  box.innerHTML = html;
}

function showUpdateModal(newVer, notes, downloadUrl) {
  _pendingUpdateVersion = newVer;
  const el = id => document.getElementById(id);
  if (el('update-cur-ver')) el('update-cur-ver').textContent = APP_VERSION;
  if (el('update-new-ver')) el('update-new-ver').textContent = newVer;
  renderUpdateNotes(el('update-notes'), notes);
  if (el('update-download-btn')) {
    el('update-download-btn').onclick = () => {
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = `素材参考库_v${newVer}.html`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      el('update-modal').classList.remove('show');
      showToast('⬇️ 下载已开始，完成后替换旧文件即可', 'success');
    };
  }
  if (el('update-modal')) el('update-modal').classList.add('show');
}

/* ═══════════════════════════════════════════════════════
   SYSTEM BOOT (猎人系统总控启动点火程序)
═══════════════════════════════════════════════════════ */
async function bootSystem() {
  if ('showDirectoryPicker' in window) {
    const h = await FsStore.get('root_dir');
    if (h) {
      try {
        if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') { dirHandle = h; await setupWorkspace(); return; }
        else { 
            if(document.getElementById('folder-banner')) document.getElementById('folder-banner').classList.add('show'); 
            if(document.getElementById('btn-restore-folder')) document.getElementById('btn-restore-folder').style.display = 'flex'; 
            if(document.getElementById('btn-choose-folder')) document.getElementById('btn-choose-folder').style.display = 'none'; 
            if(document.getElementById('folder-banner-msg')) document.getElementById('folder-banner-msg').textContent = '已记住您的文件夹「' + h.name + '」，浏览器仅需重新授权一次（无需重新选择文件夹）。点击任意处或"恢复连接"即可。';
            // 浏览器出于安全考虑，每次重启后都需要重新确认硬盘授权，但文件夹本身已被记住，无需重新选择。
            // 这里监听页面上的第一次点击，借助该用户手势自动尝试恢复授权，减少手动点击"恢复连接"按钮的麻烦。
            const autoRestoreOnce = () => { document.removeEventListener('click', autoRestoreOnce, true); if (!dirHandle) restoreFolderAccess(); };
            document.addEventListener('click', autoRestoreOnce, true);
        }
      } catch (e) { if(document.getElementById('folder-banner')) document.getElementById('folder-banner').classList.add('show'); }
    } else { if(document.getElementById('folder-banner')) document.getElementById('folder-banner').classList.add('show'); }
  } else {
    if(document.getElementById('folder-banner')){
      document.getElementById('folder-banner').innerHTML = '<div class="folder-banner-text" style="color:var(--txdr)">提示：当前浏览器内核过旧，不支持直接访问本地硬盘，已自动切换为网页临时缓存模式。</div>';
      document.getElementById('folder-banner').classList.add('show');
    }
  }

  // Fallback 降级防御
  if (!dirHandle) {
    try {
      const localDB = localStorage.getItem('lhy_v1_db'); if (localDB) DB = Object.assign(DB, safeJsonParse(localDB));
      const localWS = localStorage.getItem('lhy_v1_ws'); if (localWS) WS = Object.assign(WS, safeJsonParse(localWS));
    } catch (e) { }
    
    // 数据缺省守护屏障补充
    if (!DB.accounts) DB.accounts = [];
    if (!DB.trash) DB.trash = [];
    if (!DB.recent) DB.recent = [];
    if (!WS.order) WS.order = ['scripts', 'tasks', 'notes', 'intakes', 'weekly'];
    if (!WS.collapsed) WS.collapsed = {};
    
    ensureDefaults(); applySettings();

    // 2026-11-26：PIN 锁屏功能已完整删除，直接进入大库界面。
    switchView('lib');
  }
}



// 🆕 v1.5-fix：“暂时忽略此版本”。把版本号记进设置，之后同一版本不再弹窗（见 A-09）。
function skipUpdateVersion() {
  ensureDefaults();
  if (_pendingUpdateVersion) {
    DB.settings.skippedUpdateVersion = _pendingUpdateVersion;
    scheduleSave();
    showToast('已忽略 v' + _pendingUpdateVersion + '，下个版本发布时再提示', 'success');
  }
  const m = document.getElementById('update-modal');
  if (m) m.classList.remove('show');
}

// 引擎点火！
bootSystem();
applyResponsiveLayout();
// 启动后延迟 3 秒静默检测版本更新
setTimeout(() => checkForUpdate(false), 3000);



/* ═══════════════════════════════════════════════════════════════════════
   v1.7.1：统一指针拖拽排序（主页素材 / 画廊图片 / 画廊链接）
   不使用 HTML5 Drag & Drop。按下后移动超过 5px 才进入拖拽，点击/双击/框选仍由原逻辑处理。
   ═══════════════════════════════════════════════════════════════════════ */
(function installSmoothPointerSorting() {
  if (window.__smoothPointerSortingInstalled) return;
  window.__smoothPointerSortingInstalled = true;

  const style = document.createElement('style');
  style.textContent = `
    .custom-sort-source-hidden { display:none !important; }
    .custom-sort-placeholder {
      box-sizing:border-box; min-width:0; min-height:42px;
      border:2px dashed var(--ac, #6b8cff); border-radius:12px;
      background:color-mix(in srgb, var(--ac, #6b8cff) 10%, transparent);
      opacity:.9; pointer-events:none;
    }
    .custom-sort-ghost {
      position:fixed !important; z-index:2147483000 !important;
      pointer-events:none !important; margin:0 !important;
      transform:scale(1.035); transform-origin:center center;
      opacity:.94; box-shadow:0 18px 48px rgba(0,0,0,.28);
      transition:transform .12s ease, box-shadow .12s ease;
      will-change:left,top,transform;
    }
    .custom-sort-moving { transition:transform 170ms cubic-bezier(.2,.75,.25,1) !important; }
    body.custom-sort-active { cursor:grabbing !important; user-select:none !important; }
  `;
  document.head.appendChild(style);

  let pending = null;
  let active = null;
  let suppressClickUntil = 0;

  function collectionFor(el) {
    if (el.matches('.card[data-id]') && el.closest('#grid')) {
      return { type:'home', itemId:null, container:el.parentElement, selector:'.card[data-id]' };
    }
    if (el.matches('.nine-item[data-nine-idx]') && el.closest('#nine-container')) {
      return { type:'shot', itemId:currentNineGridItemId, container:el.parentElement, selector:'.nine-item[data-nine-idx]' };
    }
    if (el.matches('.nine-link-item[data-link-url]') && el.closest('#nine-container')) {
      return { type:'link', itemId:currentNineGridItemId, container:el.parentElement, selector:'.nine-link-item[data-link-url]' };
    }
    return null;
  }

  function keyFor(el, type, itemId) {
    if (!el) return null;
    if (type === 'home') return el.getAttribute('data-id');
    if (type === 'shot') {
      const item = DB.items.find(x => x.id === (itemId || currentNineGridItemId));
      const shot = item && item.shots && item.shots[Number(el.getAttribute('data-nine-idx'))];
      return shot && shot.id ? shot.id : null;
    }
    return el.getAttribute('data-link-url');
  }

  function getDraggedKeys(el, collection) {
    const type = collection.type;
    const key = keyFor(el, type, collection.itemId);
    if (!key) return [];
    if (type === 'home' && libSelectedIds.has(key)) return Array.from(libSelectedIds);
    if (type === 'shot') {
      const idx = Number(el.getAttribute('data-nine-idx'));
      if (nineGridSelectedIds.has(idx)) {
        const item = DB.items.find(x => x.id === collection.itemId);
        return item && item.shots
          ? Array.from(nineGridSelectedIds).map(i => item.shots[i] && item.shots[i].id).filter(Boolean)
          : [key];
      }
    }
    if (type === 'link' && nineLinkSelectedUrls.has(key)) return Array.from(nineLinkSelectedUrls);
    return [key];
  }

  function nodesFor(collection) {
    if (!collection || !collection.container) return [];
    return Array.from(collection.container.querySelectorAll(collection.selector));
  }

  function capture(nodes) {
    const map = new Map();
    nodes.forEach(n => {
      if (!n.classList.contains('custom-sort-source-hidden')) map.set(n, n.getBoundingClientRect());
    });
    return map;
  }

  function animateFrom(before) {
    before.forEach((r, n) => {
      if (!n.isConnected || n.classList.contains('custom-sort-source-hidden')) return;
      const now = n.getBoundingClientRect();
      const dx = r.left - now.left, dy = r.top - now.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      n.style.transition = 'none';
      n.style.transform = `translate(${dx}px,${dy}px)`;
      n.getBoundingClientRect();
      n.classList.add('custom-sort-moving');
      n.style.transition = '';
      n.style.transform = '';
      requestAnimationFrame(() => {
        n.addEventListener('transitionend', () => {
          n.classList.remove('custom-sort-moving');
          n.style.transition = '';
        }, { once:true });
      });
    });
  }

  function startDrag(e) {
    const collection = pending.collection;
    const source = pending.source;
    const requestedKeys = new Set(pending.keys);
    const all = nodesFor(collection);

    // 仅将当前 DOM 中已加载、可见的项目纳入本次拖动。
    // 主页 Shift/Ctrl+A 选择集合可能覆盖尚未加载的分页数据，不能把那些项目偷偷一起移动。
    const selectedNodes = all.filter(n => requestedKeys.has(keyFor(n, collection.type, collection.itemId)));
    const sourceKey = keyFor(source, collection.type, collection.itemId);
    if (!selectedNodes.length || !sourceKey || !selectedNodes.some(n => keyFor(n, collection.type, collection.itemId) === sourceKey)) return false;
    const keys = selectedNodes.map(n => keyFor(n, collection.type, collection.itemId)).filter(Boolean);
    if (!keys.length) return false;

    // 主页拖动未选中项时，行为与旧版一致：把它设为唯一选中项。
    if (collection.type === 'home' && !libSelectedIds.has(sourceKey)) {
      libSelectedIds.clear();
      libSelectedIds.add(sourceKey);
      updateGridSelectionClasses();
      updateLibBatchBar();
    }

    const placeholderRect = selectedNodes[0].getBoundingClientRect();
    const sourceRect = source.getBoundingClientRect();
    const before = capture(all);
    const placeholder = document.createElement('div');
    placeholder.className = 'custom-sort-placeholder';
    placeholder.style.width = placeholderRect.width + 'px';
    placeholder.style.height = placeholderRect.height + 'px';
    placeholder.style.aspectRatio = getComputedStyle(selectedNodes[0]).aspectRatio || '';
    selectedNodes[0].parentNode.insertBefore(placeholder, selectedNodes[0]);
    selectedNodes.forEach(n => n.classList.add('custom-sort-source-hidden'));

    // 使用实际按下的卡片作为组合预览，确保鼠标抓取点与预览位置一致。
    const ghost = source.cloneNode(true);
    ghost.classList.remove('custom-sort-source-hidden','selected','multi-selected','nine-selected');
    ghost.classList.add('custom-sort-ghost');
    ghost.style.width = sourceRect.width + 'px';
    ghost.style.height = sourceRect.height + 'px';
    ghost.style.left = sourceRect.left + 'px';
    ghost.style.top = sourceRect.top + 'px';
    ghost.removeAttribute('data-act');
    ghost.removeAttribute('data-act2');
    ghost.removeAttribute('data-act3');
    document.body.appendChild(ghost);
    if (keys.length > 1) {
      const count = document.createElement('div');
      count.textContent = `+${keys.length - 1}`;
      count.style.cssText = 'position:absolute;right:8px;top:8px;padding:4px 9px;border-radius:20px;background:#2563eb;color:#fff;font-weight:700;font-size:13px;';
      ghost.appendChild(count);
    }

    animateFrom(before);
    document.body.classList.add('custom-sort-active');
    active = {
      collection, keys, selectedNodes, placeholder, ghost,
      offsetX:pending.offsetX, offsetY:pending.offsetY,
      pointerId:pending.pointerId
    };
    pending = null;
    moveGhost(e);
    return true;
  }

  function moveGhost(e) {
    if (!active) return;
    active.ghost.style.left = (e.clientX - active.offsetX) + 'px';
    active.ghost.style.top = (e.clientY - active.offsetY) + 'px';
  }

  function sameCollectionTarget(node, drag) {
    if (!drag || !node || node === drag.placeholder || node.classList.contains('custom-sort-source-hidden')) return false;
    if (drag.collection.type === 'home') return !!node.matches('.card[data-id]');
    if (drag.collection.type === 'shot') return !!node.matches('.nine-item[data-nine-idx]');
    return !!node.matches('.nine-link-item[data-link-url]');
  }

  function positionPlaceholder(e) {
    const collection = active.collection;
    const candidates = nodesFor(collection).filter(n => !n.classList.contains('custom-sort-source-hidden'));
    if (!candidates.length) return;
    let nearest = null, best = Infinity;
    candidates.forEach(n => {
      const r = n.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width/2);
      const dy = e.clientY - (r.top + r.height/2);
      const distance = dx*dx + dy*dy;
      if (distance < best) { best = distance; nearest = n; }
    });
    if (!nearest) return;
    const r = nearest.getBoundingClientRect();
    const after = (e.clientY > r.top + r.height/2) ||
      (Math.abs(e.clientY - (r.top+r.height/2)) < r.height*.35 && e.clientX > r.left+r.width/2);
    const before = capture(nodesFor(collection));
    if (after) nearest.parentNode.insertBefore(active.placeholder, nearest.nextSibling);
    else nearest.parentNode.insertBefore(active.placeholder, nearest);
    animateFrom(before);
  }

  function getInsertionAnchor(drag) {
    if (!drag || !drag.placeholder || !drag.placeholder.isConnected) return null;
    const collection = drag.collection;
    let node = drag.placeholder.nextElementSibling;
    while (node && !sameCollectionTarget(node, drag)) node = node.nextElementSibling;
    if (node) return { before:keyFor(node, collection.type, collection.itemId) };
    node = drag.placeholder.previousElementSibling;
    while (node && !sameCollectionTarget(node, drag)) node = node.previousElementSibling;
    if (node) return { after:keyFor(node, collection.type, collection.itemId) };
    // 没有任何未选中的同类目标时，不猜测插入位置，避免把分页外数据错误推到列表末尾。
    return null;
  }

  // 基于稳定 ID 先剔除移动项，再对剩余列表计算插入点，避免多选移动造成索引偏移。
  function buildStableReorderList(items, keyOf, movingKeys, anchor) {
    if (!Array.isArray(items) || !anchor) return null;
    const movingSet = new Set(movingKeys);
    const movedItems = items.filter(item => movingSet.has(keyOf(item)));
    if (!movedItems.length) return null;
    const remaining = items.filter(item => !movingSet.has(keyOf(item)));
    let insertAt = -1;
    if (anchor.before != null) insertAt = remaining.findIndex(item => keyOf(item) === anchor.before);
    if (insertAt < 0 && anchor.after != null) {
      const afterIndex = remaining.findIndex(item => keyOf(item) === anchor.after);
      if (afterIndex >= 0) insertAt = afterIndex + 1;
    }
    if (insertAt < 0) return null;
    remaining.splice(insertAt, 0, ...movedItems);
    return remaining;
  }

  function arraysHaveSameOrder(a, b) {
    return a.length === b.length && a.every((item, index) => item === b[index]);
  }

  function reorderData(drag, anchor) {
    if (!drag || !anchor || !drag.keys.length) return false;
    const collection = drag.collection;
    if (collection.type === 'home') {
      let sortModeChanged = false;
      if ((DB.settings.sortMode || 'default') !== 'default') {
        DB.settings.sortMode = 'default';
        sortModeChanged = true;
        const label = document.getElementById('sort-btn-label');
        if (label) label.textContent = SORT_LABELS['default'];
        showToast('ℹ️ 已自动切换为“默认排序”以便手动拖拽排序');
      }
      const reordered = buildStableReorderList(DB.items, item => item.id, drag.keys, anchor);
      if (!reordered) {
        if (sortModeChanged) { renderLibraryGrid(); scheduleSave(); }
        return false;
      }
      const changed = !arraysHaveSameOrder(DB.items, reordered);
      if (changed || sortModeChanged) {
        DB.items = reordered;
        libSelectedIds.clear();
        renderLibraryGrid();
        scheduleSave();
        showToast('✅ 已调整素材顺序');
      }
      return changed;
    }

    const item = DB.items.find(x => x.id === collection.itemId);
    if (!item) return false;
    const isShot = collection.type === 'shot';
    const sourceItems = isShot ? (item.shots || []) : (item.links || []);
    const keyOf = isShot ? (value => value.id) : (value => value.url);
    const reordered = buildStableReorderList(sourceItems, keyOf, drag.keys, anchor);
    if (!reordered) return false;
    const changed = !arraysHaveSameOrder(sourceItems, reordered);
    if (!changed) return false;

    if (isShot) {
      item.shots = reordered;
      item.customOrder = true;
      nineGridSelectedIds.clear();
    } else {
      item.links = reordered;
    }
    renderNineGrid();
    updateNineGridToolbar();
    renderDetailPanel();
    scheduleSave();
    showToast(isShot ? '✅ 已调整图片顺序' : '✅ 已调整链接顺序');
    return true;
  }

  function finishDrag(commit) {
    if (!active) return;
    const drag = active;
    const anchor = commit ? getInsertionAnchor(drag) : null;
    drag.ghost.remove();
    drag.placeholder.remove();
    drag.selectedNodes.forEach(node => node.classList.remove('custom-sort-source-hidden'));
    document.body.classList.remove('custom-sort-active');
    active = null;
    pending = null;

    if (commit) {
      // 即使当前列表没有可用的同类锚点，也要吞掉拖拽后的合成 click，避免误触详情/选中。
      suppressClickUntil = Date.now() + 350;
      if (anchor) {
        try {
          reorderData(drag, anchor);
        } catch (error) {
          console.error('Custom sorting commit failed:', error);
          showToast('⚠️ 排序提交失败，请重试', 'error');
        }
      }
    }
    // 取消拖动时恢复主页原本的自动补页行为。
    if (drag.collection.type === 'home' && !commit) scheduleLibGridLoadMore();
  }

  function onPointerDown(e) {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.pointerType === 'touch') return;
    const target = e.target && e.target.closest
      ? e.target.closest('.card[data-id], .nine-item[data-nine-idx], .nine-link-item[data-link-url]')
      : null;
    if (!target) return;
    if (e.target.closest('button, a, input, textarea, .nine-zoom-hint')) return;
    const collection = collectionFor(target);
    if (!collection) return;
    const keys = getDraggedKeys(target, collection);
    if (!keys.length) return;
    const rect = target.getBoundingClientRect();
    pending = {
      source:target, collection, keys,
      startX:e.clientX, startY:e.clientY,
      offsetX:e.clientX-rect.left, offsetY:e.clientY-rect.top,
      pointerId:e.pointerId
    };
  }

  function onPointerMove(e) {
    if (!pending && !active) return;
    const dragPointerId = active ? active.pointerId : pending.pointerId;
    if (dragPointerId != null && e.pointerId != null && dragPointerId !== e.pointerId) return;
    if (pending && !active) {
      if (Math.abs(e.clientX-pending.startX) < 5 && Math.abs(e.clientY-pending.startY) < 5) return;
      if (!startDrag(e)) { pending=null; return; }
      e.preventDefault();
    }
    if (!active) return;
    e.preventDefault();
    moveGhost(e);
    positionPlaceholder(e);
    // 靠近滚动容器边缘时轻量自动滚动；主页分页重绘在拖拽结束前会暂缓。
    const scroller = active.collection.type === 'home'
      ? document.getElementById('grid-wrapper')
      : document.getElementById('nine-container');
    if (scroller) {
      const bounds = scroller.getBoundingClientRect(), edge = 42, speed = 14;
      if (e.clientY < bounds.top+edge) scroller.scrollTop -= speed;
      else if (e.clientY > bounds.bottom-edge) scroller.scrollTop += speed;
    }
  }

  function onPointerUp(e) {
    if (active && (active.pointerId == null || e.pointerId == null || active.pointerId === e.pointerId)) finishDrag(true);
    else if (pending && (pending.pointerId == null || e.pointerId == null || pending.pointerId === e.pointerId)) pending = null;
  }

  document.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointermove', onPointerMove, { capture:true, passive:false });
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', e => {
    if (active && (active.pointerId == null || e.pointerId == null || active.pointerId === e.pointerId)) finishDrag(false);
    else pending = null;
  }, true);
  document.addEventListener('click', e => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);
})();
