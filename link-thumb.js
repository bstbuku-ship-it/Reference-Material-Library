// 链接封面缩略图提取器（纯函数，不依赖 chrome.*，后台 Service Worker 和 Node 测试都能用）。
// 设计说明：
// - Service Worker 里没有 DOMParser，所以解析用正则直接读 <meta> 标签——og:image 这类标签都在
//   <head> 里，格式固定，正则够用；不要为了 DOMParser 再搭一个 offscreen 文档。
// - 提取优先级：og:image → twitter:image → og:video:image → <video poster> → JSON-LD thumbnailUrl。
// - YouTube 不抓页面：视频编号直接拼 i.ytimg.com 的图（和插件里视频卡片封面同一做法）。
// - 脸书／IG 对没登录的请求，页面里有时也没有 og:image，抓不到是正常的，不绕登录、不伪装、不重试硬抓；
//   抓页面时不带浏览器的登录状态（credentials:'omit'），否则已登录脸书的浏览器会拿到没有封面标签的页面。
(function (root) {
  'use strict';
  var TIMEOUT_MS = 10000;               // 抓页面最多等 10 秒
  var MAX_HTML_BYTES = 3 * 1024 * 1024; // 页面超过 3MB 只读前 3MB（封面标签都在头部）
  var YT_ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([^"&?\/\s]{11})/;

  function extractYouTubeId(url) {
    var m = String(url || '').match(YT_ID_RE);
    return m ? m[1] : null;
  }

  // og:image 的 content 里常见 &amp; 这类转义（脸书的图地址带一长串参数就是这样）：
  // 不解开的话拼进 <img src> 会变成带字面 &amp; 的错地址，图加载不出来。
  function decodeHtmlEntities(s) {
    return String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  }

  // 从 HTML 里找 <meta property|name="key" content="...">，属性顺序不论，先后按 keys 数组的顺序。
  function metaContent(html, keys) {
    var wanted = {};
    keys.forEach(function (k) { wanted[k.toLowerCase()] = true; });
    var tagRe = /<meta\b[^>]*>/gi, m;
    // 先按优先级扫一遍：每一轮只找当前优先级的 key，避免排后面的先被命中
    for (var ki = 0; ki < keys.length; ki++) {
      var want = keys[ki].toLowerCase();
      tagRe.lastIndex = 0;
      while ((m = tagRe.exec(html)) !== null) {
        var tag = m[0];
        var keyM = tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i);
        var valM = tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i);
        if (keyM && valM && keyM[1].toLowerCase() === want && valM[1].trim()) return valM[1].trim();
      }
    }
    return null;
  }

  // 🆕 v1.7.2 安全修复：抓封面前拦截内网/本地地址，防止借插件请求内网服务（SSRF）。
  // 域名解析到内网 IP 的情况前端查不到，这里挡明写内网地址的。
  // 尾点域名（localhost.、example.local.）和不带尾点是同一个主机，
  // 判断前先去掉末尾的点，否则带尾点就能绕过拦截（审计 L-03）。
  function isPrivateHost(hostname) {
    var h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    if (h === '::1' || h === '::' || h.indexOf('::ffff:') === 0 || h.indexOf('fe80:') === 0 || h.indexOf('fc') === 0 && h.indexOf(':') > 0 || h.indexOf('fd') === 0 && h.indexOf(':') > 0) return true;
    var m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m) {
      var a = +m[1], b = +m[2], c = +m[3];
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

  // 封面图地址同样过内网校验（审计 L-04）：对方页面把 og:image 设成内网地址，
  // 渲染卡片时浏览器就会向内网发图片请求；内网地址的封面图直接丢弃不用。
  function resolveHttpUrl(u, baseUrl) {
    try {
      var abs = new URL(u, baseUrl);
      if (!/^https?:$/.test(abs.protocol)) return null;
      if (isPrivateHost(abs.hostname)) return null;
      return abs.href;
    } catch (e) { return null; }
  }

  // 🆕 2026-12-01：作者名提取——和封面图同一趟抓页面，不用另开标签页、不用登录。
  // 优先级：JSON-LD 的 author → <meta name="author"> → og:title / twitter:title → <title>。
  // og:title 常带后缀（"名字 (@账号) • Instagram photos and videos"、"名字 on Instagram: …"、
  // "标题 - YouTube"），cleanAuthorTitle 只取前面的名字那截；读不到、或读到的只是
  // "Instagram" 这类平台名，就返回 null（上层改显示平台全名，绝不编假名字）。
  // 脸书／IG 没登录时页面里根本没有作者信息，返回 null 是正常的，不绕登录、不伪装。
  function cleanAuthorTitle(t) {
    if (!t) return null;
    var s = decodeHtmlEntities(String(t)).replace(/\s+/g, ' ').trim();
    if (!s) return null;
    var m = s.match(/^(.+?)\s*\(@[^)]+\)/);
    if (m) s = m[1].trim();
    var onM = s.match(/^(.+?)\s+on\s+(Instagram|Facebook|YouTube|Pinterest)\b/i);
    if (onM) s = onM[1].trim();
    var parts = s.split(/\s*[•|–—-]\s*/);
    if (parts.length > 1) s = parts[0].trim();
    s = s.replace(/^["“”']+|["“”']+$/g, '').trim();
    if (/^@[A-Za-z0-9._]+$/.test(s)) s = s.slice(1);
    if (s.length < 2 || s.length > 80) return null;
    if (/^(instagram|facebook|youtube|pinterest|video|photo|reel|post|watch)$/i.test(s)) return null;
    if (/^https?:\/\//i.test(s) || /[\/\\<>]/.test(s)) return null;
    return s;
  }

  function jsonLdAuthor(html) {
    var re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi, m;
    while ((m = re.exec(html)) !== null) {
      var data;
      try { data = JSON.parse(m[1]); } catch (e) { continue; }
      var list = Array.isArray(data) ? data : [data];
      for (var i = 0; i < list.length; i++) {
        var d = list[i];
        if (!d || typeof d !== 'object') continue;
        if (Array.isArray(d['@graph'])) {
          for (var j = 0; j < d['@graph'].length; j++) {
            var g = d['@graph'][j];
            if (g && g.author) {
              if (typeof g.author === 'string' && g.author.trim()) return g.author.trim();
              if (g.author && typeof g.author.name === 'string' && g.author.name.trim()) return g.author.name.trim();
            }
          }
        }
        var a = d.author || d.creator;
        if (typeof a === 'string' && a.trim()) return a.trim();
        if (a && typeof a === 'object' && typeof a.name === 'string' && a.name.trim()) return a.name.trim();
        if (Array.isArray(a) && a.length && a[0] && typeof a[0].name === 'string' && a[0].name.trim()) return a[0].name.trim();
      }
    }
    return null;
  }

  function extractAuthorFromHtml(html, baseUrl) {
    if (!html) return null;
    var a = jsonLdAuthor(html);
    if (a) { var c = cleanAuthorTitle(a); if (c) return c; }
    var ma = metaContent(html, ['author']);
    if (ma) { var c2 = cleanAuthorTitle(ma); if (c2) return c2; }
    var t = metaContent(html, ['og:title', 'twitter:title']);
    if (t) { var c3 = cleanAuthorTitle(t); if (c3) return c3; }
    var titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleM) { var c4 = cleanAuthorTitle(titleM[1]); if (c4) return c4; }
    return null;
  }

  // YouTube 不抓页面：oEmbed 一次返回作者名（author_name）和标题，不用登录。
  // 抓不到（对方没回／超时）就返回 null，不影响封面图。
  async function fetchYouTubeAuthor(url) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 8000);
    try {
      var res = await fetch('https://www.youtube.com/oembed?url=' + encodeURIComponent(url) + '&format=json', { signal: ctrl.signal, headers: { 'Accept': 'application/json' } });
      if (!res.ok) return null;
      var j = await res.json();
      if (j && typeof j.author_name === 'string' && j.author_name.trim()) return j.author_name.trim().slice(0, 80);
      return null;
    } catch (e) { return null; }
    finally { clearTimeout(timer); }
  }

  // html：页面源码；baseUrl：抓完重定向后的最终地址（相对地址按它解析）。
  // 返回 {thumb, source} 或 null。source 说明封面是从哪来的：og:image / video-poster / json-ld。
  function extractThumbFromHtml(html, baseUrl) {
    if (!html) return null;
    var fromMeta = metaContent(html, ['og:image:secure_url', 'og:image', 'twitter:image:src', 'twitter:image', 'og:video:image']);
    if (fromMeta) {
      var r1 = resolveHttpUrl(decodeHtmlEntities(fromMeta), baseUrl);
      if (r1) return { thumb: r1, source: 'og:image' };
    }
    var posterM = html.match(/<video\b[^>]*\bposter\s*=\s*["']([^"']+)["']/i);
    if (posterM) {
      var r2 = resolveHttpUrl(decodeHtmlEntities(posterM[1]), baseUrl);
      if (r2) return { thumb: r2, source: 'video-poster' };
    }
    var ldRe = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi, lm;
    while ((lm = ldRe.exec(html)) !== null) {
      var t = lm[1].match(/"thumbnailUrl"\s*:\s*(?:\[\s*"([^"]+)")|"([^"]+)"/);
      if (t) {
        var r3 = resolveHttpUrl(decodeHtmlEntities(t[1] || t[2]), baseUrl);
        if (r3) return { thumb: r3, source: 'json-ld' };
      }
    }
    return null;
  }

  // 抓一个链接的封面。返回 {ok:true, thumb, source, author} 或 {ok:false, reason, author}。
  // author 是同一趟抓到的作者名（读不到就是 null，上层改显示平台全名）；
  // 没封面但读到了作者名时也把 author 带回去，别因为封面失败就丢了作者名。
  // reason：invalid-url（链接格式不对）/ timeout（10 秒没响应）/ http-404 之类（对方返回的状态码）
  //        / fetch-failed（连不上）/ no-thumb（页面里没找到公开封面）/ login-required（脸书／IG 这类要登录的站）。
  async function fetchLinkThumb(url) {
    var u;
    try { u = new URL(String(url || '').trim()); } catch (e) { return { ok: false, reason: 'invalid-url', author: null }; }
    if (!/^https?:$/.test(u.protocol)) return { ok: false, reason: 'invalid-url', author: null };
    if (isPrivateHost(u.hostname)) return { ok: false, reason: 'blocked-host', author: null };
    var ytId = extractYouTubeId(u.href);
    if (ytId) {
      var ytAuthor = await fetchYouTubeAuthor(u.href);
      return { ok: true, thumb: 'https://i.ytimg.com/vi/' + ytId + '/hqdefault.jpg', source: 'youtube', author: ytAuthor || null };
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS);
    try {
      // 🆕 2026-12-02：不带浏览器的 cookie（credentials:'omit'）。脸书对已登录的人返回不带封面标签的网页外壳，
      // 对没登录的人才返回带 og:image 的页面；抓封面本来就不该带上用户的登录状态。
      // 🆕 v1.7.2 安全修复：重定向每一跳都校验不是内网地址，防止公开链接 302 跳进内网；
      // 响应体流式读取，读满 3MB 就停，不再全量读入内存。
      // 实测（2026-12-07）：扩展后台里 redirect:'manual' 读不到跳转地址（status 0 不透明响应），
      // 所以先手动跟；遇到不透明响应就改自动跟随，拿到最终地址后再校验一次是不是内网，
      // 是内网就丢弃不解析（跳转请求本身浏览器已发出，这点残余风险见审计报告）。
      var res = null, curUrl = u.href;
      for (var hop = 0; hop <= 5; hop++) {
        res = await fetch(curUrl, { redirect: 'manual', credentials: 'omit', signal: ctrl.signal, headers: { 'Accept': 'text/html,application/xhtml+xml' } });
        if (res.status === 0 || res.type === 'opaqueredirect') {
          res = await fetch(curUrl, { redirect: 'follow', credentials: 'omit', signal: ctrl.signal, headers: { 'Accept': 'text/html,application/xhtml+xml' } });
          var fin;
          try { fin = new URL(res.url || curUrl); } catch (e2) { return { ok: false, reason: 'fetch-failed', author: null }; }
          if (!/^https?:$/.test(fin.protocol) || isPrivateHost(fin.hostname)) return { ok: false, reason: 'blocked-host', author: null };
          curUrl = fin.href;
          break;
        }
        if (res.status >= 300 && res.status < 400) {
          var loc = res.headers.get('location');
          if (!loc || hop === 5) return { ok: false, reason: 'fetch-failed', author: null };
          var next;
          try { next = new URL(loc, curUrl); } catch (e3) { return { ok: false, reason: 'fetch-failed', author: null }; }
          if (!/^https?:$/.test(next.protocol) || isPrivateHost(next.hostname)) return { ok: false, reason: 'blocked-host', author: null };
          curUrl = next.href;
          continue;
        }
        break;
      }
      if (!res.ok) return { ok: false, reason: 'http-' + res.status, author: null };
      var html = '';
      if (res.body && res.body.getReader) {
        var reader = res.body.getReader();
        var decoder = new TextDecoder('utf-8');
        var received = 0;
        while (received < MAX_HTML_BYTES) {
          var chunk = await reader.read();
          if (chunk.done) break;
          received += chunk.value.byteLength;
          html += decoder.decode(chunk.value, { stream: true });
        }
        try { await reader.cancel(); } catch (e4) {}
        html += decoder.decode();
      } else {
        html = await res.text();
      }
      if (html.length > MAX_HTML_BYTES) html = html.slice(0, MAX_HTML_BYTES);
      var found = extractThumbFromHtml(html, curUrl);
      var author = extractAuthorFromHtml(html, curUrl);
      if (found) return { ok: true, thumb: found.thumb, source: found.source, author: author || null };
      if (/facebook\.com|fb\.com|instagram\.com/i.test(u.hostname)) return { ok: false, reason: 'login-required', author: author || null };
      return { ok: false, reason: 'no-thumb', author: author || null };
    } catch (e) {
      return { ok: false, reason: (e && e.name === 'AbortError') ? 'timeout' : 'fetch-failed', author: null };
    } finally { clearTimeout(timer); }
  }

  var api = { isPrivateHost: isPrivateHost, extractYouTubeId: extractYouTubeId, extractThumbFromHtml: extractThumbFromHtml, extractAuthorFromHtml: extractAuthorFromHtml, fetchYouTubeAuthor: fetchYouTubeAuthor, fetchLinkThumb: fetchLinkThumb, TIMEOUT_MS: TIMEOUT_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.LinkThumb = api;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : null));
