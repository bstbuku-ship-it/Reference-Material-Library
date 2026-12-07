// 素材参考库依赖“选择本地文件夹”这类原生弹窗（File System Access API），
// 而浏览器扩展的小弹窗（popup）在这种系统对话框弹出、抢走焦点时会被自动关闭，
// 导致选择文件夹功能失效。所以这里改为点击工具栏图标时，打开/切换到一个完整的浏览器标签页。
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('index.html');
  const existing = await chrome.tabs.query({ url });
  if (existing.length > 0) {
    const tab = existing[0];
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId != null) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
  } else {
    await chrome.tabs.create({ url });
  }
});

// 🆕 2026-11-30：链接封面缩略图——前台把粘贴的链接发过来，后台抓页面、提 og:image 这类公开封面再回过去。
// 抓页面要跨域读网页源码，靠 manifest 的 host_permissions（五平台默认授权，其他网站用户授权一次后才抓）。
// 同一个链接同时只抓一次（_linkThumbInflight）；抓到的封面存在链接记录里，不重复抓。
// 🆕 2026-12-01：同一趟还把作者名带回来（LinkThumb.fetchLinkThumb 返回的 author），
// 前台存在链接记录里（authorName），详情和画廊的名字都靠它；读不到就返回 null，不编假名字。
importScripts('link-thumb.js');
const _linkThumbInflight = new Map();
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // 🆕 v1.7.2 安全修复：只接受本扩展自己页面发来的消息，其他来源一律不理。
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (!msg || msg.type !== 'fetch-link-thumb' || !msg.url) return false;
  const url = String(msg.url);
  if (_linkThumbInflight.has(url)) {
    _linkThumbInflight.get(url).then(sendResponse);
    return true;
  }
  const p = LinkThumb.fetchLinkThumb(url).catch(() => ({ ok: false, reason: 'fetch-failed' }));
  _linkThumbInflight.set(url, p);
  p.then((r) => { _linkThumbInflight.delete(url); sendResponse(r); });
  return true; // 异步回包
});
