/* v3-social.js — Social layer: GP feed, reactions, comments, ATP boost, multimedia
 *
 * Data:    bc.data.fetch('market') → worker(15s) → #MARKET chain fallback
 * Cache:   bc_v3_social_posts_v1 (localStorage, 30min TTL, optimistic)
 * React:   REACT|gpTxid|emoji|addr|ts     → #gp_<txid12>
 * Comment: COMMENT|id|gpTxid|body|addr|ts → #gp_<txid12>
 * Boost:   ATP|postId|gpTxid|...|lockSats|expiresAt|...|honor → #SOCIAL_BOOST
 * Media:   [img:URL] [video:URL] [file:TXID] auto-detect image URLs in GP body
 *
 * Tabs: Feed | Trending | Mine
 * Deep link: /v3/social/<gpTxid> → open specific GP post
 */
(function () {
  'use strict';

  // ── State ──────────────────────────────────────────────────────────────────
  let _root = null, _bc = null, _ctx = null;
  let _tab = 'feed', _posts = [], _boosts = {}, _detail = null;
  let _loading = false, _detailLoading = false, _src = '', _catFilter = 'ALL', _page = 0;
  let _wsUnsub = null;
  let _geoFilter = '';   // /social/geo/<hash> — district post feed (plan § 1.3)
  let _tagFilter = '';   // /social/tag/<name> — tag post feed
  let _miniMap = null;   // map-core mountMiniMap handle (detail view)
  const PAGE = 20;
  const CACHE_KEY = 'bc_v3_social_posts_v1', BOOSTS_KEY = 'bc_v3_social_boosts_v1';
  const REACTIONS = ['👍', '🔥', '💯', '🎯', '💰', '🤝', '👏', '❤️'];
  const CAT_ICONS = { Social: '💬', Work: '💼', Event: '🗓', Locked: '🔒', Market: '🛒' };

  // BUG FIX #41 (2026-08-14, found live in exploratory testing — see
  // 52-long-tour-bugs.md Act 37): bc.data.fetch('market') never carries GP
  // (post) records in any form _normalizePosts can parse — the worker
  // snapshot's own `tasks[]` are TK-type only, and there is no `gp`/`spaces`
  // key at all (same indexer-schema-drift class BUG #23 found in taskboard.js,
  // never fixed here). Feed/Trending were permanently empty as a result.
  // Discover already solved an equivalent problem by reading a *different*,
  // dedicated snapshot (`/public-index/snapshot/map`) whose cell previews and
  // recentPins DO carry a full `data` field with the raw `GP|...` string —
  // mirror that fetch here (same worker-base resolution as discover.js) and
  // extract type==='GP' entries directly instead of relying on 'market'.
  const _workerBase = () => {
    try {
      const o = window.__v3?.bc?.net?.customIndexBase?.();
      if (o) return o;
      const h = String(window.location.hostname || '').toLowerCase();
      return (h === 'localhost' || h === '127.0.0.1') ? 'https://1bitclaw.com/public-index' : '/public-index';
    } catch { return 'https://1bitclaw.com/public-index'; }
  };
  async function _fetchMapGpPosts() {
    try {
      const r = await fetch(`${_workerBase()}/snapshot/map`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return [];
      const snap = await r.json();
      const seen = new Set();
      const out = [];
      const consider = p => {
        if (!p || p.type !== 'GP' || !p.txid || seen.has(p.txid)) return;
        seen.add(p.txid);
        const post = _parseGP(p.data || p.raw, p.txid, p.txTimestamp || (p.timestamp ? Math.floor(p.timestamp / 1000) : 0));
        if (post) out.push(post);
      };
      Object.values(snap?.cells || {}).forEach(cell => (cell.previews || []).forEach(consider));
      (snap?.recentPins || snap?.recent || []).forEach(consider);
      return out;
    } catch { return []; }
  }

  const bc = () => _bc || window.__v3?.bc;
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const num = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
  const ago = ms => {
    const s = Math.floor((Date.now() - ms) / 1000);
    if (s < 60) return s + 's'; if (s < 3600) return Math.floor(s / 60) + 'm';
    if (s < 86400) return Math.floor(s / 3600) + 'h'; return Math.floor(s / 86400) + 'd';
  };
  const until = ms => {
    const s = Math.floor((ms - Date.now()) / 1000);
    if (s <= 0) return 'expired';
    if (s < 3600) return Math.floor(s / 60) + 'm left';
    if (s < 86400) return Math.floor(s / 3600) + 'h left';
    return Math.floor(s / 86400) + 'd left';
  };
  const myAddr = () => bc()?.identity?.getAddress?.() ?? bc()?.wallet?.getAddress?.() ?? '';
  const decodeRaw = tx => {
    if (tx?.asm && tx.asm.includes('OP_RETURN')) return bc()?.v2data?._decodeOpReturn?.(tx.asm) || null;
    for (const v of tx?.vout || []) {
      const asm = v?.scriptPubKey?.asm || '';
      if (asm.includes('OP_RETURN')) { const r = bc()?.v2data?._decodeOpReturn?.(asm); if (r) return r; }
    }
    return null;
  };

  // Native-popup sweep fix (same class as taskboard.js BUG #33/#36): every
  // alert() below was a blocking native dialog, invisible to browser-
  // automation tooling and freezing the tab until dismissed, for routine
  // "queued to Outbox" confirmations as well as guard/error messages.
  // Non-blocking DOM toast, anchored inside #v3 so var(--c-*) theme vars
  // resolve (same fix as BUG #25) with a body fallback if #v3 isn't mounted.
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('v3so-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'v3so-toast-box';
        box.style.cssText = 'position:fixed;bottom:70px;right:16px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        (document.getElementById('v3') || document.body).appendChild(box);
      }
      const el = document.createElement('div');
      el.style.cssText = 'background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:8px;padding:10px 14px;font-size:12px;max-width:320px;white-space:pre-wrap;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.4);pointer-events:auto;';
      el.textContent = msg;
      box.appendChild(el);
      setTimeout(() => {
        el.style.transition = 'opacity .3s';
        el.style.opacity = '0';
        setTimeout(() => el.remove(), 300);
      }, ms || 4500);
    } catch {}
  }

  // Lazy map-core loader for the detail mini-map (Leaflet is loaded on demand
  // by liquid_fast.html's __bcEnsureLeaflet); same pattern as taskboard.
  function _ensureMapCore() {
    const leafletReady = typeof window.__bcEnsureLeaflet === 'function'
      ? window.__bcEnsureLeaflet().catch(() => null)
      : Promise.resolve(window.L || null);
    if (window.BitClawMapCore) return leafletReady.then(() => window.BitClawMapCore);
    return leafletReady.then(() => new Promise(resolve => {
      const src = '/modules/map-core.js';
      if (document.querySelector(`script[src="${src}"]`)) {
        const t0 = Date.now();
        const poll = () => {
          if (window.BitClawMapCore || Date.now() - t0 > 8000) { resolve(window.BitClawMapCore || null); return; }
          setTimeout(poll, 100);
        };
        poll();
        return;
      }
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve(window.BitClawMapCore || null);
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    }));
  }

  // Clickable #tags in ALREADY-ESCAPED text → discover tag-view (matrix 1.4)
  function _linkifyTags(escapedText) {
    return String(escapedText || '').replace(/#([\p{L}\p{N}][\p{L}\p{N}_-]{1,23})/gu, (m, t) =>
      `<a href="javascript:void 0" onclick="event.stopPropagation();window.__v3so.openTag(${jsq(t)})" style="color:var(--c-accent,#58a6ff);text-decoration:none;font-weight:600">${m}</a>`);
  }

  // ── Cache ──────────────────────────────────────────────────────────────────
  function _saveCache() {
    try {
      const slim = _posts.slice(0, 100).map(({ txid, id, pfRef, lat, lon, geo, title, body, cat, sats, ttl, ts, raw, reactions }) =>
        ({ txid, id, pfRef, lat, lon, geo, title, body, cat, sats, ttl, ts, raw, reactions }));
      localStorage.setItem(CACHE_KEY, JSON.stringify({ posts: slim, src: _src, ts: Date.now() }));
    } catch {}
  }
  function _loadCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (!c || Date.now() - c.ts > 30 * 60 * 1000) return false;
      _posts = (c.posts || []).map(p => ({ ...p, reactions: p.reactions || {}, comments: [] }));
      _src = 'cache';
      return _posts.length > 0;
    } catch { return false; }
  }
  function _saveBoosts(b) { try { localStorage.setItem(BOOSTS_KEY, JSON.stringify(b)); } catch {} }
  function _loadBoostsLocal() { try { return JSON.parse(localStorage.getItem(BOOSTS_KEY) || '{}') || {}; } catch { return {}; } }

  // ── Parse ──────────────────────────────────────────────────────────────────
  function _parseGP(raw, txid, time, extra = {}) {
    if (!raw) return null;
    const p = String(raw).split('|');
    if (p[0] !== 'GP') return null;
    return {
      txid: txid || '', id: p[1] || '', pfRef: p[2] || '',
      lat: Number(p[3]) || 0, lon: Number(p[4]) || 0, geo: p[5] || '',
      title: p[6] || '', body: p[7] || '', cat: p[8] || 'Social',
      sats: num(p[9]), ttl: num(p[10]), ts: num(p[11] || time),
      raw, reactions: {}, comments: [], ...extra,
    };
  }
  function _normalizePosts(data) {
    if (!data) return [];
    let items = [];
    if (Array.isArray(data.gp)) items = data.gp;
    else if (Array.isArray(data.spaces)) items = data.spaces.filter(s => s.raw?.startsWith('GP|'));
    else if (Array.isArray(data.tasks)) items = data.tasks.filter(t => (t.raw || t.body || '').startsWith('GP|'));
    return items.map(t => _parseGP(t.raw || t.body || '', t.txid, t.ts || t.time)).filter(Boolean);
  }

  // ── Media ──────────────────────────────────────────────────────────────────
  const IMG_EXT = /https?:\/\/[^\s<>"]+\.(?:jpg|jpeg|png|gif|webp|svg)(?:\?[^\s<>"]*)?/gi;
  function _parseMedia(body) {
    if (!body) return { text: '', media: [] };
    const media = []; let text = body;
    text = text.replace(/\[img:(https?:\/\/[^\]]+)\]/gi, (_, u) => { media.push({ type: 'img', src: u }); return ''; });
    text = text.replace(/\[video:(https?:\/\/[^\]]+)\]/gi, (_, u) => { media.push({ type: 'video', src: u }); return ''; });
    text = text.replace(/\[file:([0-9a-f]{64})\]/gi, (_, t) => { media.push({ type: 'file', txid: t }); return ''; });
    text = text.replace(IMG_EXT, u => { if (!media.find(m => m.src === u)) media.push({ type: 'img', src: u }); return ''; });
    return { text: text.trim(), media };
  }
  function _mediaCard(media) {
    const first = media[0];
    if (first.type === 'img') return `<img class="v3so-card-img" src="${esc(first.src)}" loading="lazy" onerror="this.style.display='none'" onclick="event.stopPropagation()">`;
    if (first.type === 'file') return `<div class="v3so-card-file" onclick="event.stopPropagation()">📎 Media attached</div>`;
    return '';
  }
  function _mediaDetail(media) {
    return `<div class="v3so-media">${media.map(m => {
      if (m.type === 'img') return `<img class="v3so-media-img" src="${esc(m.src)}" loading="lazy" onerror="this.style.display='none'">`;
      if (m.type === 'video') return `<video class="v3so-media-vid" src="${esc(m.src)}" controls preload="none"></video>`;
      if (m.type === 'file') return `<div class="v3so-media-file" id="v3so-file-${esc(m.txid)}">
        <span>📎 <code style="font-size:10px">${esc(m.txid.slice(0, 12))}…</code></span>
        <button class="v3so-btn ghost" style="font-size:10px;padding:2px 7px" onclick="window.__v3so.loadFile(${jsq(m.txid)})">Load</button>
      </div>`;
      return '';
    }).join('')}</div>`;
  }

  // ── Load posts ─────────────────────────────────────────────────────────────
  async function _loadPosts(force = false) {
    _loading = true; _renderBody();
    try {
      if (_tagFilter) {
        // Tag feed: bc.data.fetchTag ladder (tag provider → worker filter → derived-bucket scan)
        const res = await bc()?.data?.fetchTag?.(_tagFilter, { force, limit: 80 });
        _posts = (res?.spaces || [])
          .filter(s => String(s.raw || '').startsWith('GP|'))
          .map(s => _parseGP(s.raw, s.txid, s.time)).filter(Boolean);
        _src = res?._source || 'chain';
      } else {
        // {geo} routes through a discovered regional #geo_ indexer when one covers it
        const [data, mapPosts] = await Promise.all([
          bc()?.data?.fetch('market', { force, limit: 60, ...(_geoFilter ? { geo: _geoFilter } : {}) }),
          _fetchMapGpPosts(),
        ]);
        // BUG FIX #41: 'market' never actually carries GP posts (see comment
        // above _fetchMapGpPosts) — _normalizePosts(data) is kept as a
        // forward-compatible no-op in case a future indexer version adds
        // gp/spaces support, but the map-snapshot fetch is the real source
        // right now. Merge + dedupe by txid, map-snapshot posts win ties
        // since they carry a verified raw record.
        const merged = new Map();
        _normalizePosts(data).forEach(p => merged.set(p.txid, p));
        mapPosts.forEach(p => merged.set(p.txid, p));
        _posts = [...merged.values()];
        if (_geoFilter) _posts = _posts.filter(p => String(p.geo || '').toLowerCase().startsWith(_geoFilter));
        _src = mapPosts.length ? 'worker' : (data?._source || 'chain');
        if (!_geoFilter) _saveCache();
      }
    } catch { if (!_posts.length) _posts = []; }
    _loading = false; _renderBody();
  }

  // ── Load reactions + comments + reviews for a post ─────────────────────────
  // fetchHistoryWithData (not fetchHistory + decodeRaw): history rows carry no
  // vout/asm, so the old decodeRaw(historyRow) was always null — reactions and
  // comments NEVER loaded from chain, only optimistically/WS (pre-existing bug,
  // found 2026-07-10 while adding reviews). zeroConf so a just-sent reaction/
  // review shows up on refresh immediately.
  async function _loadReactions(post) {
    _detailLoading = true; _renderBody();
    try {
      const anchor = bc()?.util?.addressFromHashtag?.('#gp_' + post.txid.slice(0, 12));
      if (!anchor) return;
      const rows = await bc()?.v2data?.fetchHistoryWithData?.(anchor, { zeroConf: true }) || [];
      post.reactions = {}; post.comments = [];
      const reviewsByAddr = {};   // one review per address — latest wins
      const addr = myAddr();
      for (const row of rows) {
        const raw = row?.op_return; if (!raw) continue;
        const p = raw.split('|');
        if (p[0] === 'REACT' && p[1] === post.txid) {
          post.reactions[p[2]] = (post.reactions[p[2]] || 0) + 1;
          if (p[3] === addr) { post._myReactions = post._myReactions || new Set(); post._myReactions.add(p[2]); }
        } else if (p[0] === 'COMMENT' && p[2] === post.txid) {
          post.comments.push({ id: p[1], body: p[3], addr: p[4], ts: Number(p[5]) });
        } else if (p[0] === 'REVIEW' && p[1] === post.txid) {
          // REVIEW|gpTxid|stars|text|addr|ts → #gp_<txid12>
          const stars = Math.max(1, Math.min(5, Number(p[2]) || 0));
          const rAddr = p[4] || '';
          if (!stars || !rAddr) continue;
          const prev = reviewsByAddr[rAddr];
          if (!prev || Number(p[5]) >= prev.ts) reviewsByAddr[rAddr] = { stars, text: p[3] || '', addr: rAddr, ts: Number(p[5]) || 0 };
        }
      }
      post.reviews = Object.values(reviewsByAddr).sort((a, b) => b.ts - a.ts);
    } catch {}
    _detailLoading = false; _renderBody();
  }

  function _avgStars(p) {
    const rs = p?.reviews || [];
    if (!rs.length) return 0;
    return rs.reduce((s, r) => s + r.stars, 0) / rs.length;
  }
  function _starsHtml(n, size = 13) {
    const full = Math.round(n);
    return `<span style="font-size:${size}px;letter-spacing:1px;color:var(--c-orange,#f59e0b)">${'★'.repeat(full)}<span style="opacity:.25">${'★'.repeat(5 - full)}</span></span>`;
  }

  // ── Load ATP boosts ────────────────────────────────────────────────────────
  async function _loadBoosts(force = false) {
    if (!force) {
      _boosts = _loadBoostsLocal();
      if (Object.keys(_boosts).length) return;
    } else { _boosts = {}; }
    try {
      const anchor = bc()?.util?.addressFromHashtag?.('#SOCIAL_BOOST');
      if (!anchor) return;
      // fetchHistoryWithData — same decodeRaw(historyRow)-always-null bug as
      // _loadReactions had; boosts never loaded from chain either.
      const rows = await bc()?.v2data?.fetchHistoryWithData?.(anchor) || [];
      const now = Date.now() / 1000, boosts = {};
      for (const row of rows) {
        const raw = row?.op_return; if (!raw?.startsWith('ATP|')) continue;
        const p = raw.split('|');
        // ATP|postId|gpTxid|title|url|posterAddr|lockAddr|lockSats|expiresAt|ts|honor|lockVout|iconRef
        const gpTxid = p[2], lockSats = Number(p[7]), expiresAt = Number(p[8]);
        if (!gpTxid || expiresAt < now) continue;
        if (!boosts[gpTxid]) boosts[gpTxid] = [];
        boosts[gpTxid].push({ postId: p[1], lockSats, expiresAt, posterAddr: p[5] });
      }
      _boosts = boosts; _saveBoosts(boosts);
    } catch {}
  }
  function _boostScore(p) {
    const now = Date.now() / 1000;
    return (_boosts[p.txid] || []).reduce((s, b) => s + b.lockSats * Math.max(0, b.expiresAt - now) / 86400, 0);
  }

  // ── ATP Boost action ───────────────────────────────────────────────────────
  async function _boostPost(txid) {
    const _bcc = bc(); const addr = myAddr();
    if (!addr) { _toast('Connect wallet to boost'); return; }
    const satsEl = document.getElementById('v3so-boost-sats');
    const daysEl = document.getElementById('v3so-boost-days');
    const sats = parseInt(satsEl?.value || '2000', 10);
    const days = parseInt(daysEl?.value || '7', 10);
    if (!sats || sats < 500) { _toast('Minimum 500 sats'); return; }
    if (!days || days < 1 || days > 90) { _toast('1–90 days'); return; }

    const postId = 'sboost_' + Date.now().toString(36);
    const expiresAt = Math.floor(Date.now() / 1000) + days * 86400;
    let lockAddr = addr;
    const wif = _bcc?.wallet?.getWif?.();
    if (wif && _bcc?.v2keys) {
      try { const k = await _bcc.v2keys.deriveChildKey(wif, ':social_boost:' + postId); lockAddr = k.address; } catch {}
    }
    const post = _posts.find(p => p.txid === txid) || _detail;
    const title = ((post?.title || post?.body || '').slice(0, 40)).replace(/\|/g, ' ');
    const ts = Math.floor(Date.now() / 1000);
    const record = `ATP|${postId}|${txid}|${title}|https://1bitclaw.com/e/${txid}|${addr}|${lockAddr}|${sats}|${expiresAt}|${ts}|honor|0|`;
    try {
      await _bcc?.outbox?.addDraft?.({
        id: postId + '_pay', label: `Boost GP: ${sats} sats locked (${days}d)`,
        type: 'payout_intent', source: 'v3-social',
        meta: { to_addr: lockAddr, amount_sats: sats, action: 'social_boost_lock', postId, gpTxid: txid, expiresAt },
      });
      await _bcc?.outbox?.addDraft?.({
        id: postId + '_atp', label: `Boost GP → #SOCIAL_BOOST`,
        record, anchors: ['#SOCIAL_BOOST', '#MARKET', '#gp_' + txid.slice(0, 12)],
        source: 'v3-social', meta: { postId, gpTxid: txid, lockSats: sats, expiresAt },
      });
      if (!_boosts[txid]) _boosts[txid] = [];
      _boosts[txid].push({ postId, lockSats: sats, expiresAt, posterAddr: addr });
      _saveBoosts(_boosts);
      _renderBody();
      _toast(`✓ Boost queued!\n${sats} sats × ${days} days → Outbox\nScore +${Math.round(sats * days)} points`);
    } catch (e) { _toast('Error: ' + (e?.message || e)); }
  }

  async function _reclaimBoost(postId, gpTxid) {
    const _bcc = bc(); const wif = _bcc?.wallet?.getWif?.();
    if (!wif) { _toast('WIF wallet required to reclaim'); return; }
    const addr = myAddr();
    let lockAddr = addr;
    try { const k = await _bcc?.v2keys?.deriveChildKey?.(wif, ':social_boost:' + postId); if (k) lockAddr = k.address; } catch {}
    await _bcc?.outbox?.addDraft?.({
      id: 'reclaim_' + postId, label: 'Reclaim boost sats',
      type: 'payout_intent', source: 'v3-social',
      meta: { from_addr: lockAddr, to_addr: addr, action: 'social_boost_reclaim', postId, gpTxid },
    });
    if (_boosts[gpTxid]) { _boosts[gpTxid] = _boosts[gpTxid].filter(b => b.postId !== postId); _saveBoosts(_boosts); }
    _toast('✓ Reclaim queued → Outbox'); _renderBody();
  }

  // ── FILE| on-chain media loader ────────────────────────────────────────────
  async function _loadFile(txid) {
    const el = document.getElementById('v3so-file-' + txid); if (!el) return;
    el.innerHTML = '📎 Loading…';
    try {
      const tx = await bc()?.v2data?.fetchTx?.(txid);
      const raw = decodeRaw(tx);
      if (!raw?.startsWith('FILE|')) { el.innerHTML = '📎 Not a FILE record'; return; }
      const p = raw.split('|');
      // FILE|fileId|total|index|mimeType|sha256|encB64
      const total = Number(p[2]) || 1;
      if (total > 1) { el.innerHTML = `📎 Multi-chunk file (${total} chunks) — download not yet supported`; return; }
      const mimeType = p[4] || 'application/octet-stream';
      const b64 = p[6] || '';
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: mimeType });
      const url = URL.createObjectURL(blob);
      if (mimeType.startsWith('image/')) {
        el.outerHTML = `<img class="v3so-media-img" src="${url}">`;
      } else if (mimeType.startsWith('video/')) {
        el.outerHTML = `<video class="v3so-media-vid" src="${url}" controls></video>`;
      } else {
        el.innerHTML = `<a href="${url}" download="${esc(p[1] || 'file')}" style="color:var(--c-accent)">📎 Download ${esc(mimeType)}</a>`;
      }
    } catch (e) { el.innerHTML = '📎 Load error: ' + esc(e?.message || String(e)); }
  }

  // ── WS integration ─────────────────────────────────────────────────────────
  // watchAnchor()/unwatchAnchor() (not sub()+onMsg()) — ANCHOR_EVENT/FREE_POST
  // frames dispatch to the anchor-scoped callback list, never to onMsg's
  // generic MSG-only listeners (see core.js bc.ws._onMsg); the old wiring here
  // never actually received a live ANCHOR_EVENT, same latent gap discover.js had.
  function _setupWs() {
    const ws = bc()?.ws; if (!ws?.available) return;
    const mkt = bc()?.util?.addressFromHashtag?.('#MARKET');
    if (!mkt) return;
    ws.watchAnchor(mkt, _handleWsMsg);
    _wsUnsub = () => { ws.unwatchAnchor(mkt, _handleWsMsg); };
  }
  // FREE_POST (free-posting-mesh-geoshard-plan.md Part A) rides the same
  // anchor: channel — an ephemeral GP shows up in the feed with a badge; a
  // synthetic 'eph:<eh>' txid keeps every existing txid-keyed code path
  // (open/react/comment) working without special-casing, while ephemeral
  // posts gate react/comment off in _renderDetail (no real record to anchor to yet).
  async function _handleFreePost(m) {
    const b = bc();
    const norm = await b?.freepost?.normalize?.(m);
    if (!norm || norm.record.split('|')[0] !== 'GP') return;
    if (_posts.find(x => x.eh === norm.eh)) return;
    const post = _parseGP(norm.record, 'eph:' + norm.eh, null, { ephemeral: true, eh: norm.eh, authorAddr: norm.addr, mine: norm.mine });
    if (!post) return;
    _posts.unshift(post); _saveCache();
    if (_tab === 'feed' && !_detail) _renderBody();
  }
  function _subscribeDetailAnchor(post) {
    const ws = bc()?.ws; if (!ws?.available || !post) return;
    const gpAnchor = bc()?.util?.addressFromHashtag?.('#gp_' + post.txid.slice(0, 12));
    if (gpAnchor) ws.sub(['anchor:' + gpAnchor]);
  }
  function _unsubDetailAnchor(post) {
    const ws = bc()?.ws; if (!ws?.available || !post) return;
    const gpAnchor = bc()?.util?.addressFromHashtag?.('#gp_' + post.txid.slice(0, 12));
    if (gpAnchor) ws.unsub(['anchor:' + gpAnchor]);
  }
  function _handleWsMsg(msg) {
    // Live feed arrivals on the #MARKET anchor: channel — raw ANCHOR_EVENT (on-chain,
    // confirmed) or FREE_POST (ephemeral, Part A). Both dispatch here via watchAnchor().
    if (msg?.type === 'FREE_POST') { _handleFreePost(msg).catch(() => {}); return; }
    if (msg?.type === 'ANCHOR_EVENT' && msg.txid) {
      (async () => {
        const tx = await bc()?.v2data?.fetchTx?.(msg.txid).catch(() => null);
        const raw = tx ? decodeRaw(tx) : null;
        if (!raw || !raw.startsWith('GP|')) return;
        const confirmed = _parseGP(raw, msg.txid, msg.ts ? Math.floor(msg.ts / 1000) : null);
        if (!confirmed) return;
        const idx = _posts.findIndex(x => x.ephemeral && x.raw === raw);
        if (idx !== -1) {
          try { bc()?.freepost?.markSuperseded(_posts[idx].eh, msg.txid); } catch {}
          _posts.splice(idx, 1, confirmed);
        } else if (!_posts.find(x => x.txid === confirmed.txid)) {
          _posts.unshift(confirmed);
        } else return;
        _saveCache();
        if (_tab === 'feed' && !_detail) _renderBody();
      })();
      return;
    }
    const p = msg?.payload; if (!p) return;
    // Reaction to currently open post
    if (_detail && p.type === 'REACT' && p.gpTxid === _detail.txid && p.emoji) {
      _detail.reactions[p.emoji] = (_detail.reactions[p.emoji] || 0) + 1; _renderBody();
    }
    // New comment to currently open post
    if (_detail && p.type === 'COMMENT' && p.gpTxid === _detail.txid) {
      _detail.comments = _detail.comments || [];
      _detail.comments.push({ id: p.id, body: p.body, addr: p.addr, ts: p.ts || Math.floor(Date.now() / 1000) });
      _renderBody();
    }
    // New review to currently open post (one per addr — latest wins)
    if (_detail && p.type === 'REVIEW' && p.gpTxid === _detail.txid && p.addr) {
      _detail.reviews = (_detail.reviews || []).filter(r => r.addr !== p.addr);
      _detail.reviews.unshift({ stars: Math.max(1, Math.min(5, Number(p.stars) || 0)), text: p.text || '', addr: p.addr, ts: p.ts || Math.floor(Date.now() / 1000) });
      _renderBody();
    }
  }

  // ── CSS ─────────────────────────────────────────────────────────────────────
  function _injectCSS() {
    if (document.getElementById('v3so-css')) return;
    const s = document.createElement('style'); s.id = 'v3so-css';
    s.textContent = `
#v3so{padding:16px;max-width:760px;margin:0 auto;}
.v3so-tabs{display:flex;border-bottom:1px solid var(--c-border,#21262d);margin-bottom:16px;}
.v3so-tab{padding:8px 18px;font-size:13px;cursor:pointer;border:none;background:transparent;color:var(--c-text2,#8b949e);border-bottom:2px solid transparent;}
.v3so-tab:hover{color:var(--c-text,#e6edf3);}
.v3so-tab.on{color:var(--c-accent,#58a6ff);border-bottom-color:var(--c-accent,#58a6ff);}
.v3so-toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px;}
.v3so-filter{padding:4px 10px;border-radius:99px;font-size:11px;font-weight:600;cursor:pointer;border:1px solid var(--c-border,#30363d);background:transparent;color:var(--c-text2,#8b949e);}
.v3so-filter.on{background:var(--c-accent,#58a6ff);color:#000;border-color:var(--c-accent,#58a6ff);}
.v3so-list{display:flex;flex-direction:column;gap:12px;}
.v3so-card{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;overflow:hidden;cursor:pointer;transition:border-color .15s;}
.v3so-card:hover{border-color:var(--c-accent,#58a6ff);}
.v3so-card-body{padding:14px 16px;}
.v3so-card-img{width:100%;max-height:220px;object-fit:cover;display:block;}
.v3so-card-file{padding:6px 14px;font-size:11px;color:var(--c-text3,#6b7280);background:rgba(255,255,255,.03);border-top:1px solid var(--c-border,#30363d);}
.v3so-card-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:8px;}
.v3so-cat{font-size:11px;font-weight:700;color:var(--c-accent,#58a6ff);}
.v3so-ts{font-size:10px;color:var(--c-text3,#6b7280);}
.v3so-title{font-size:14px;font-weight:700;color:var(--c-text,#e6edf3);margin-bottom:5px;line-height:1.35;}
.v3so-body{font-size:12px;color:var(--c-text2,#8b949e);line-height:1.5;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;}
.v3so-footer{display:flex;align-items:center;gap:10px;margin-top:10px;flex-wrap:wrap;}
.v3so-geo{font-size:10px;color:var(--c-text3,#6b7280);}
.v3so-sats{font-size:11px;font-weight:700;color:var(--c-green,#22c55e);}
.v3so-reacts{display:flex;gap:4px;flex-wrap:wrap;}
.v3so-react-pill{display:flex;align-items:center;gap:3px;padding:2px 8px;border-radius:99px;background:rgba(255,255,255,.05);font-size:11px;cursor:pointer;border:1px solid transparent;transition:border-color .1s;user-select:none;}
.v3so-react-pill:hover{border-color:var(--c-border,#30363d);}
.v3so-react-pill.mine{background:rgba(88,166,255,.12);border-color:var(--c-accent,#58a6ff);}
.v3so-react-count{font-size:10px;color:var(--c-text3,#6b7280);}
.v3so-empty{color:var(--c-text3,#6b7280);font-size:13px;padding:32px 0;text-align:center;}
.v3so-src{font-size:10px;color:var(--c-text3,#6b7280);display:flex;gap:4px;align-items:center;}
.v3so-dot{width:6px;height:6px;border-radius:50%;background:var(--c-green,#22c55e);}
.v3so-dot.chain{background:var(--c-orange,#f59e0b);}
.v3so-dot.cache{background:var(--c-text3,#6b7280);}
.v3so-boost-badge{font-size:10px;color:var(--c-orange,#f59e0b);font-weight:700;margin-right:4px;}
/* Skeleton */
@keyframes v3so-sh{0%{background-position:-200% 0}100%{background-position:200% 0}}
.v3so-skel{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:14px 16px;}
.v3so-skel-line{height:12px;border-radius:4px;margin-bottom:8px;background:linear-gradient(90deg,var(--c-border,#30363d) 25%,var(--c-bg3,#21262d) 50%,var(--c-border,#30363d) 75%);background-size:200% 100%;animation:v3so-sh 1.4s infinite;}
/* Detail */
.v3so-detail{max-width:640px;}
.v3so-detail-cat{display:flex;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap;}
.v3so-detail-title{font-size:18px;font-weight:800;color:var(--c-text,#e6edf3);margin-bottom:10px;line-height:1.3;}
.v3so-detail-body{font-size:13px;color:var(--c-text2,#8b949e);line-height:1.65;margin-bottom:14px;white-space:pre-wrap;word-break:break-word;}
.v3so-detail-meta{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--c-text3,#6b7280);margin-bottom:14px;}
.v3so-react-bar{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;align-items:center;}
.v3so-emoji-pick{display:flex;gap:5px;flex-wrap:wrap;margin-top:8px;}
.v3so-emoji-btn{width:32px;height:32px;border-radius:7px;border:1px solid var(--c-border,#30363d);background:var(--c-bg3,#0d1117);cursor:pointer;font-size:16px;display:flex;align-items:center;justify-content:center;}
.v3so-emoji-btn:hover{border-color:var(--c-accent,#58a6ff);}
/* Comments */
.v3so-comment-form{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:8px;padding:12px;margin-top:10px;}
.v3so-comment-form textarea{width:100%;background:var(--c-bg3,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:8px;font-size:12px;outline:none;font-family:inherit;resize:vertical;min-height:52px;box-sizing:border-box;}
.v3so-comments-list{display:flex;flex-direction:column;gap:8px;margin-top:8px;}
.v3so-comment{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:8px;padding:10px 12px;}
.v3so-comment-meta{font-size:10px;font-family:monospace;color:var(--c-text3,#6b7280);margin-bottom:4px;}
.v3so-comment-body{font-size:12px;color:var(--c-text,#e6edf3);white-space:pre-wrap;word-break:break-word;}
/* Reviews */
.v3so-star{background:transparent;border:none;font-size:22px;cursor:pointer;padding:0 2px;color:var(--c-border2,#30363d);transition:color .1s;line-height:1;}
.v3so-star.on{color:var(--c-orange,#f59e0b);}
.v3so-star:hover{color:var(--c-orange,#f59e0b);}
/* Buttons */
.v3so-btn{padding:6px 14px;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;border:none;}
.v3so-btn.pri{background:var(--c-accent,#58a6ff);color:#000;}
.v3so-btn.ghost{background:transparent;color:var(--c-text2,#8b949e);border:1px solid var(--c-border2,#21262d);}
.v3so-btn.warn{background:var(--c-orange,#f59e0b);color:#000;}
.v3so-status{font-size:11px;}
.v3so-status.ok{color:var(--c-green,#22c55e);}
.v3so-status.err{color:var(--c-red,#ef4444);}
/* Media */
.v3so-media{margin:12px 0;display:flex;flex-direction:column;gap:8px;}
.v3so-media-img{max-width:100%;max-height:480px;object-fit:contain;border-radius:8px;border:1px solid var(--c-border,#30363d);}
.v3so-media-vid{max-width:100%;max-height:360px;border-radius:8px;border:1px solid var(--c-border,#30363d);}
.v3so-media-file{display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:8px;font-size:12px;color:var(--c-text2,#8b949e);}
/* Boost */
.v3so-boost-box{margin-top:16px;background:var(--c-bg2,#161b22);border:1px solid rgba(245,158,11,.3);border-radius:8px;padding:12px;}
.v3so-boost-box input{background:var(--c-bg3,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:6px 8px;font-size:12px;outline:none;width:80px;text-align:center;}
.v3so-boost-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;}
.v3so-boost-score{font-size:11px;color:var(--c-orange,#f59e0b);font-weight:600;}
.v3so-loadmore{text-align:center;padding:16px 0;}
.v3so-eph-badge{font-size:9px;font-weight:700;background:rgba(247,147,26,.15);color:var(--c-accent,#f7931a);border-radius:4px;padding:2px 6px;}
.v3so-promote-btn{background:var(--c-accent,#f7931a);border:none;color:#000;font-weight:700;border-radius:7px;padding:8px 16px;cursor:pointer;font-size:13px;font-family:inherit;margin-bottom:10px}
.v3so-my-boosts{margin-top:20px;padding-top:16px;border-top:1px solid var(--c-border,#30363d);}
.v3so-boost-item{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--c-text2);margin-bottom:6px;padding:6px 10px;background:var(--c-bg2);border-radius:6px;border:1px solid var(--c-border);}
`;
    document.head.appendChild(s);
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  function _render() {
    if (!_root) return;
    _root.innerHTML = `<div id="v3so">
      <div class="v3so-tabs">
        <button class="v3so-tab ${_tab === 'feed' ? 'on' : ''}" onclick="window.__v3so.tab('feed')">🌊 Feed</button>
        <button class="v3so-tab ${_tab === 'trending' ? 'on' : ''}" onclick="window.__v3so.tab('trending')">🔥 Trending</button>
        <button class="v3so-tab ${_tab === 'mine' ? 'on' : ''}" onclick="window.__v3so.tab('mine')">👤 Mine</button>
      </div>
      <div id="v3so-body">${_renderTab()}</div>
    </div>`;
    if (_detail?.geo) _mountDetailMiniMap();
  }
  function _renderBody() {
    const b = document.getElementById('v3so-body');
    if (!b) { _render(); return; }
    b.innerHTML = _renderTab();
    if (_detail?.geo) _mountDetailMiniMap();
  }
  function _renderTab() {
    if (_detail) return _renderDetail(_detail);
    if (_loading && !_posts.length) return _renderSkeleton();
    if (_tab === 'feed') return _renderFeed();
    if (_tab === 'trending') return _renderTrending();
    if (_tab === 'mine') return _renderMine();
    return '';
  }
  function _renderSkeleton() {
    const sk = `<div class="v3so-skel"><div class="v3so-skel-line" style="width:30%"></div><div class="v3so-skel-line" style="width:82%"></div><div class="v3so-skel-line" style="width:60%"></div></div>`;
    return `<div class="v3so-list">${sk.repeat(5)}</div>`;
  }

  // ── Feed ───────────────────────────────────────────────────────────────────
  function _renderFeed() {
    const cats = ['ALL', ...new Set(_posts.map(p => p.cat).filter(Boolean).sort())];
    const filtered = _posts.filter(p => _catFilter === 'ALL' || p.cat === _catFilter)
      .sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const page = filtered.slice(0, (_page + 1) * PAGE);
    const srcCls = _src === 'worker' ? '' : _src === 'cache' ? 'cache' : 'chain';
    const srcDot = _src ? `<span class="v3so-dot ${srcCls}"></span>${_src}` : '';
    const catBtns = cats.map(c => `<button class="v3so-filter ${_catFilter === c ? 'on' : ''}" onclick="window.__v3so.setCat(${jsq(c)})">${esc(c)}</button>`).join('');
    const scopeChip = (_geoFilter || _tagFilter) ? `
      <div class="v3so-toolbar" style="margin-top:-6px">
        <span style="display:inline-flex;align-items:center;gap:6px;background:rgba(245,158,11,.12);color:var(--c-orange,#f59e0b);border-radius:99px;padding:4px 10px;font-size:11px;font-weight:700">
          ${_geoFilter ? `📍 ${esc(_geoFilter)} district` : `#${esc(_tagFilter)}`}
          <button onclick="window.__v3so.clearScope()" style="background:transparent;border:none;color:inherit;cursor:pointer;font-size:12px;padding:0">✕</button>
        </span>
        <button class="v3so-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3so.openScopeMap()">🗺 Map</button>
      </div>` : '';
    return `
      <div class="v3so-toolbar">
        <div class="v3so-src">${srcDot}</div>
        <div style="flex:1"></div>
        ${_loading ? `<span style="font-size:11px;color:var(--c-text3)">↺</span>` : ''}
        <button class="v3so-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3so.reload()">↻</button>
        <button class="v3so-btn pri" style="font-size:11px;padding:4px 10px" onclick="window.__v3so.newPost()">+ New Post</button>
      </div>
      ${scopeChip}
      <div class="v3so-toolbar" style="margin-top:-6px">${catBtns}</div>
      <div class="v3so-list">${page.length ? page.map(_postCard).join('') : '<div class="v3so-empty">No posts found.</div>'}</div>
      ${filtered.length > page.length ? `<div class="v3so-loadmore"><button class="v3so-btn ghost" onclick="window.__v3so.loadMore()">Load more (${filtered.length - page.length} remaining)</button></div>` : ''}
    `;
  }

  // ── Trending ───────────────────────────────────────────────────────────────
  function _renderTrending() {
    const sorted = [..._posts].sort((a, b) => {
      const sa = _boostScore(a) + Object.values(a.reactions || {}).reduce((s, v) => s + v, 0) * 100;
      const sb = _boostScore(b) + Object.values(b.reactions || {}).reduce((s, v) => s + v, 0) * 100;
      return sb - sa;
    }).slice(0, 30);
    const addr = myAddr();
    const myBoostEntries = addr ? Object.entries(_boosts).flatMap(([gpTxid, list]) =>
      list.filter(b => b.posterAddr === addr).map(b => ({ ...b, gpTxid }))) : [];

    return `
      <div class="v3so-toolbar">
        <span style="font-size:11px;color:var(--c-text3)">Score = ⚡ boost (sats×days) + reactions×100</span>
        <div style="flex:1"></div>
        <button class="v3so-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3so.reloadBoosts()">↻ Boosts</button>
      </div>
      <div class="v3so-list">${sorted.length ? sorted.map((p, i) => {
        const score = _boostScore(p);
        return _postCard(p, `<span style="color:var(--c-text3);margin-right:4px">${i + 1}.</span>${score > 0 ? `<span class="v3so-boost-badge">⚡${Math.round(score)}</span>` : ''}`);
      }).join('') : '<div class="v3so-empty">No trending posts yet.</div>'}</div>
      ${myBoostEntries.length ? `<div class="v3so-my-boosts">
        <div style="font-size:12px;font-weight:600;color:var(--c-text2);margin-bottom:8px">My active boosts</div>
        ${myBoostEntries.map(b => {
          const expired = b.expiresAt < Date.now() / 1000;
          return `<div class="v3so-boost-item">
            <span style="font-family:monospace;font-size:9px;color:var(--c-text3)">${esc(b.gpTxid.slice(0, 12))}…</span>
            <span>${esc(b.lockSats)} sats</span>
            <span style="color:${expired ? 'var(--c-red,#ef4444)' : 'var(--c-text3)'}">${until(b.expiresAt * 1000)}</span>
            <div style="flex:1"></div>
            ${expired ? `<button class="v3so-btn warn" style="font-size:10px;padding:2px 7px" onclick="window.__v3so.reclaimBoost(${jsq(b.postId)},${jsq(b.gpTxid)})">Reclaim</button>` : ''}
          </div>`;
        }).join('')}
      </div>` : ''}
    `;
  }

  // ── Mine ───────────────────────────────────────────────────────────────────
  function _renderMine() {
    const addr = myAddr();
    if (!addr) return `<div class="v3so-empty">Connect wallet to see your posts.</div>`;
    const mine = _posts.filter(p => p.pfRef === addr || p.pfRef?.endsWith(addr.slice(-6)) || p.resultAddr === addr);
    return `
      <div class="v3so-toolbar">
        <button class="v3so-btn pri" style="font-size:11px;padding:4px 10px" onclick="window.__v3so.newPost()">+ New Post</button>
        <div style="flex:1"></div>
        <button class="v3so-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3so.reload()">↻</button>
      </div>
      <div class="v3so-list">${mine.length ? mine.map(_postCard).join('') : '<div class="v3so-empty">No posts found. Your address: <code style="font-size:10px">' + esc(addr.slice(0, 16)) + '…</code></div>'}</div>
    `;
  }

  // ── Post card ──────────────────────────────────────────────────────────────
  function _postCard(p, prefix = '') {
    const icon = CAT_ICONS[p.cat] || '📍';
    const reacts = _reactSummary(p);
    const { text, media } = _parseMedia(p.body);
    const totalReacts = Object.values(p.reactions || {}).reduce((s, v) => s + v, 0);
    return `<div class="v3so-card" onclick="window.__v3so.open(${jsq(p.txid)})">
      ${media.length ? _mediaCard(media) : ''}
      <div class="v3so-card-body">
        <div class="v3so-card-head">
          <div class="v3so-cat">${prefix}${icon} ${esc(p.cat)}${p.ephemeral ? ` <span class="v3so-eph-badge" title="signed envelope, not on chain">⚡</span>` : ''}</div>
          <div class="v3so-ts">${p.ts ? ago(p.ts * 1000) + ' ago' : ''}</div>
        </div>
        ${p.title ? `<div class="v3so-title">${esc(p.title)}</div>` : ''}
        ${text ? `<div class="v3so-body">${_linkifyTags(esc(text))}</div>` : ''}
        <div class="v3so-footer">
          ${p.geo ? `<span class="v3so-geo" style="cursor:pointer" onclick="event.stopPropagation();window.__v3so.showOnMap(${jsq(p.txid)})">📍 ${esc(p.geo)}</span>` : ''}
          ${p.sats ? `<span class="v3so-sats">💰 ${p.sats} sats</span>` : ''}
          ${totalReacts ? `<div class="v3so-reacts" onclick="event.stopPropagation()">${reacts}</div>` : ''}
          ${p.comments?.length ? `<span style="font-size:10px;color:var(--c-text3)">💬 ${p.comments.length}</span>` : ''}
          ${p.pfRef ? `<span onclick="event.stopPropagation()">${bc()?.profiles?.chipHtml?.(p.pfRef, { size: 12 }) || ''}</span>` : ''}
          <span style="font-family:monospace;font-size:9px;color:var(--c-text3)">${esc(p.txid?.slice(0, 10))}…</span>
        </div>
      </div>
    </div>`;
  }

  // Patches chip <span>s in place once bc.profiles.resolve() completes for
  // their addr (docs/profile-redesign.md §A4). Registered in mount/unmount.
  function _onProfileChip(e) {
    const { cid, profile, hasContactOverride } = e?.detail || {};
    if (!cid || !profile) return;
    if (profile.name && !hasContactOverride) {
      const el = _root?.querySelector(`[data-bc-chip-id="${cid}"] .bc-pf-chip-name`);
      if (el) el.textContent = profile.name;
    }
    if (profile.verified) {
      const v = _root?.querySelector(`[data-bc-chip-id="${cid}"] .bc-pf-chip-verified`);
      if (v) v.textContent = ' ✓';
    }
  }

  function _reactSummary(p, interactive = false) {
    const totals = {};
    Object.entries(p.reactions || {}).forEach(([e, c]) => { totals[e] = (totals[e] || 0) + c; });
    return Object.entries(totals).map(([emoji, count]) => {
      const mine = p._myReactions?.has(emoji) || false;
      const cb = interactive
        ? `onclick="window.__v3so.react(${jsq(p.txid)},${jsq(emoji)})" `
        : `onclick="window.__v3so.open(${jsq(p.txid)})" `;
      return `<span class="v3so-react-pill ${mine ? 'mine' : ''}" ${cb}>${esc(emoji)}<span class="v3so-react-count">${count}</span></span>`;
    }).join('');
  }

  // ── Detail view ────────────────────────────────────────────────────────────
  function _renderDetail(p) {
    const icon = CAT_ICONS[p.cat] || '📍';
    const addr = myAddr();
    const { text, media } = _parseMedia(p.body);
    // React/comment/boost anchor to #gp_<realTxid12> — an ephemeral post has no
    // real txid yet, so those stay off until it's promoted (A.5).
    const emojiPicker = (addr && !p.ephemeral) ? REACTIONS.map(e =>
      `<button class="v3so-emoji-btn" title="${e}" onclick="window.__v3so.react(${jsq(p.txid)},${jsq(e)})">${e}</button>`
    ).join('') : '';
    const reacts = _reactSummary(p, true);
    const boostScore = _boostScore(p);

    const commentsHtml = p.comments?.length
      ? `<div class="v3so-comments-list">${p.comments.slice().sort((a, b) => a.ts - b.ts).map(c =>
        `<div class="v3so-comment">
          <div class="v3so-comment-meta">${esc(c.addr?.slice(0, 14))}… ${c.ts ? '· ' + ago(c.ts * 1000) + ' ago' : ''}</div>
          <div class="v3so-comment-body">${esc(c.body)}</div>
        </div>`
      ).join('')}</div>` : '';

    const avg = _avgStars(p);
    return `<div class="v3so-detail">
      <button class="v3so-btn ghost" onclick="window.__v3so.closeDetail()" style="margin-bottom:14px">← Back</button>
      <div class="v3so-detail-cat">
        <span class="v3so-cat" style="font-size:14px">${icon} ${esc(p.cat)}</span>
        ${p.ephemeral ? `<span class="v3so-eph-badge">⚡ ephemeral</span>` : ''}
        ${p.geo ? `<span class="v3so-geo">📍 ${esc(p.geo)}</span>` : ''}
        ${p.sats ? `<span class="v3so-sats">💰 ${p.sats} sats</span>` : ''}
        ${avg > 0 ? `<span title="${p.reviews.length} review(s)">${_starsHtml(avg)} <span style="font-size:11px;color:var(--c-text3)">${avg.toFixed(1)} (${p.reviews.length})</span></span>` : ''}
        ${boostScore > 0 ? `<span class="v3so-boost-score">⚡ Boosted: ${Math.round(boostScore)}</span>` : ''}
      </div>
      ${p.title ? `<div class="v3so-detail-title">${esc(p.title)}</div>` : ''}
      ${media.length ? _mediaDetail(media) : ''}
      ${text ? `<div class="v3so-detail-body">${_linkifyTags(esc(text))}</div>` : ''}
      ${p.geo ? `<div id="v3so-minimap" style="height:150px;border:1px solid var(--c-border,#30363d);border-radius:8px;overflow:hidden;margin-bottom:12px"></div>` : ''}
      ${p.ephemeral ? `<div style="font-size:12px;color:var(--c-text3);margin-bottom:10px">⚡ Ephemeral — signed, PoW-stamped, not on chain. Reactions/comments/boost need a real txid — promote it first.</div>` : ''}
      ${p.ephemeral && p.mine ? `<button class="v3so-promote-btn" onclick="window.__v3so.promotePost(${jsq(p.txid)})">⬆ Promote to chain</button><div id="v3so-promote-status" class="v3so-status"></div>` : ''}
      <div class="v3so-detail-meta">
        ${p.ts ? `<span>${new Date(p.ts * 1000).toLocaleString()}</span>` : ''}
        ${p.pfRef ? `<span>from ${bc()?.profiles?.chipHtml?.(p.pfRef, { size: 14 }) || esc(p.pfRef.slice(0, 14)) + '…'}</span>` : ''}
        ${(p.txid && !p.ephemeral) ? `<a href="https://whatsonchain.com/tx/${esc(p.txid)}" target="_blank" rel="noopener" style="color:var(--c-accent)">↗ WoC</a>` : ''}
      </div>

      ${_detailLoading ? `<div style="font-size:11px;color:var(--c-text3);margin-bottom:12px">Loading reactions… ↺</div>` : ''}
      <div class="v3so-react-bar">
        ${reacts || `<span style="font-size:11px;color:var(--c-text3)">No reactions yet</span>`}
      </div>
      ${addr ? `<div>
        <div style="font-size:11px;color:var(--c-text2);margin-bottom:6px">React:</div>
        <div class="v3so-emoji-pick">${emojiPicker}</div>
      </div>` : ''}

      ${_renderReviews(p)}

      <div style="margin-top:18px">
        <div style="font-size:12px;font-weight:600;color:var(--c-text2);margin-bottom:4px">
          Comments${p.comments?.length ? ` (${p.comments.length})` : ''}
          <button class="v3so-btn ghost" style="font-size:10px;padding:2px 7px;margin-left:6px" onclick="window.__v3so.reloadReactions()">↻ Refresh</button>
        </div>
        ${commentsHtml}
        ${(addr && !p.ephemeral) ? `<div class="v3so-comment-form">
          <textarea id="v3so-comment-txt" placeholder="Add a comment…"></textarea>
          <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
            <button class="v3so-btn pri" onclick="window.__v3so.sendComment(${jsq(p.txid)})">Send</button>
            <div id="v3so-comment-status" class="v3so-status"></div>
          </div>
        </div>` : (!p.ephemeral ? `<div style="font-size:12px;color:var(--c-text3);margin-top:8px">Connect wallet to comment.</div>` : '')}
      </div>

      ${addr ? `<div class="v3so-boost-box">
        <div style="font-size:12px;font-weight:600;color:var(--c-orange,#f59e0b)">⚡ Boost in Trending</div>
        <div style="font-size:11px;color:var(--c-text3);margin:4px 0 8px">Lock sats for N days → higher rank. Refundable after expiry.</div>
        <div class="v3so-boost-row">
          <input id="v3so-boost-sats" type="number" min="500" value="2000" title="sats to lock">
          <span style="font-size:11px;color:var(--c-text2)">sats for</span>
          <input id="v3so-boost-days" type="number" min="1" max="90" value="7" title="days">
          <span style="font-size:11px;color:var(--c-text2)">days</span>
          <button class="v3so-btn warn" onclick="window.__v3so.boostPost(${jsq(p.txid)})">⚡ Boost</button>
        </div>
      </div>` : ''}

      <div style="margin-top:14px;display:flex;gap:8px">
        ${p.geo ? `<button class="v3so-btn ghost" onclick="window.__v3so.showOnMap(${jsq(p.txid)})">🗺 Show on Map</button>` : ''}
        <button class="v3so-btn ghost" onclick="window.__v3so.copyLink(${jsq(p.txid)})">🔗 Copy Link</button>
      </div>
    </div>`;
  }

  // ── Reviews (REVIEW|gpTxid|stars|text|addr|ts → #gp_<txid12>) ──────────────
  // Same anchor bucket the reactions/comments already live in — one extra
  // record type, no new anchors, no format change to GP itself.
  let _reviewStars = 0;   // star picker state for the open detail
  function _renderReviews(p) {
    const addr = myAddr();
    const mine = addr ? (p.reviews || []).find(r => r.addr === addr) : null;
    const picked = _reviewStars || mine?.stars || 0;
    const list = (p.reviews || []).map(r => `
      <div class="v3so-comment">
        <div class="v3so-comment-meta">${_starsHtml(r.stars, 12)} · ${esc(r.addr?.slice(0, 14))}… ${r.ts ? '· ' + ago(r.ts * 1000) + ' ago' : ''}</div>
        ${r.text ? `<div class="v3so-comment-body">${esc(r.text)}</div>` : ''}
      </div>`).join('');
    const stars = [1, 2, 3, 4, 5].map(n =>
      `<button class="v3so-star${n <= picked ? ' on' : ''}" data-star="${n}" onclick="window.__v3so.pickStar(${n})">★</button>`).join('');
    return `<div style="margin-top:18px">
      <div style="font-size:12px;font-weight:600;color:var(--c-text2);margin-bottom:4px">
        Reviews${p.reviews?.length ? ` (${p.reviews.length})` : ''}
      </div>
      ${list ? `<div class="v3so-comments-list">${list}</div>` : `<div style="font-size:11px;color:var(--c-text3)">No reviews yet.</div>`}
      ${addr ? `<div class="v3so-comment-form">
        <div style="display:flex;gap:2px;margin-bottom:8px" id="v3so-star-row">${stars}</div>
        <textarea id="v3so-review-txt" placeholder="${mine ? 'Update your review…' : 'Leave a review (optional text)…'}">${esc(mine?.text || '')}</textarea>
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
          <button class="v3so-btn pri" onclick="window.__v3so.submitReview(${jsq(p.txid)})">${mine ? 'Update Review' : 'Submit Review'}</button>
          <div id="v3so-review-status" class="v3so-status"></div>
        </div>
      </div>` : `<div style="font-size:12px;color:var(--c-text3);margin-top:8px">Connect wallet to review.</div>`}
    </div>`;
  }

  // Detail mini-map (map-core mountMiniMap — plan Phase 4)
  async function _mountDetailMiniMap() {
    const p = _detail;
    const el = document.getElementById('v3so-minimap');
    if (!p?.geo || !el) return;
    const mc = await _ensureMapCore();
    if (!mc?.mountMiniMap || !document.getElementById('v3so-minimap')) return;
    if (_miniMap) { try { _miniMap.destroy(); } catch {} _miniMap = null; }
    _miniMap = mc.mountMiniMap(el, {
      geohash: String(p.geo).toLowerCase(),
      lat: p.lat || undefined, lon: p.lon || undefined,
      item: { kind: 'need', cat: p.cat, sats: p.sats },
      onOpen: () => window.__v3so.showOnMap(p.txid),
    });
  }

  // ── Deep link handler ──────────────────────────────────────────────────────
  async function _handleDeepLink(txid) {
    let p = _posts.find(x => x.txid === txid);
    if (!p) {
      try {
        const tx = await bc()?.v2data?.fetchTx?.(txid);
        const raw = decodeRaw(tx);
        if (raw?.startsWith('GP|')) p = _parseGP(raw, txid, tx?.time);
      } catch {}
    }
    if (p) { _detail = p; if (!_posts.find(x => x.txid === p.txid)) _posts.push(p); }
  }

  // ── Public API ─────────────────────────────────────────────────────────────
  // BUG #9 fix (same class as taskboard.js's BUG #26): this used to be
  // `window.__v3so = {...}` directly, a top-level statement that only runs
  // ONCE on first script load. unmount() (below) does `delete window.__v3so`
  // on every navigation away, so after the first Social visit-and-leave every
  // onclick="window.__v3so.xxx()" handler in the whole module silently threw
  // "Cannot read properties of undefined" forever after, with no visible
  // error. Fixed the same way taskboard.js's mount() does it: this object is
  // now a plain const, and mount() below does `window.__v3so = _v3soApi;` as
  // its first line, so the namespace is live again on every mount.
  const _v3soApi = {
    tab(t) {
      _tab = t; _detail = null; _page = 0;
      if (t === 'feed' && !_posts.length && !_loading) { _loadPosts(); return; }
      if (t === 'trending') _loadBoosts().then(() => _renderBody());
      else _renderBody();
    },
    reload() { _loadPosts(true); },
    reloadBoosts() { _loadBoosts(true).then(() => _renderBody()); },
    reloadReactions() { if (_detail) _loadReactions(_detail); },
    setCat(c) { _catFilter = c; _page = 0; _renderBody(); },
    loadMore() { _page++; _renderBody(); },
    openTag(t) {
      // #tag chip anywhere → the canonical tag-view lives in discover (matrix 1.4)
      _ctx?.navigate?.('discover', ['tag', String(t || '').toLowerCase()]);
    },
    clearScope() {
      _geoFilter = ''; _tagFilter = '';
      _ctx?.setParams?.([]);
      _posts = [];
      _loadPosts();
    },
    openScopeMap() {
      if (_geoFilter) _ctx?.navigate?.('discover', ['geo', _geoFilter]);
      else if (_tagFilter) _ctx?.navigate?.('discover', ['tag', _tagFilter]);
      else _ctx?.navigate?.('discover');
    },
    showOnMap(txid) {
      const p = _posts.find(x => x.txid === txid) || _detail;
      if (p?.txid) _ctx?.navigate?.('discover', ['item', p.txid]);
      else if (p?.geo) _ctx?.navigate?.('discover', ['geo', String(p.geo).slice(0, 4)]);
    },
    open(txid) {
      const prev = _detail;
      const p = _posts.find(x => x.txid === txid);
      if (!p) return;
      if (prev) _unsubDetailAnchor(prev);
      _detail = p; _reviewStars = 0; _ctx?.setParams?.([p.txid]); _renderBody();
      _subscribeDetailAnchor(p);
      _loadReactions(p);
    },
    closeDetail() {
      if (_detail) _unsubDetailAnchor(_detail);
      _detail = null; _reviewStars = 0; _ctx?.setParams?.([]); _renderBody();
    },
    newPost() { _ctx?.navigate?.('post-need'); },
    async promotePost(txid) {
      const p = _posts.find(x => x.txid === txid) || _detail;
      if (!p?.ephemeral || !p.eh) return;
      const st = document.getElementById('v3so-promote-status');
      if (st) { st.textContent = '⟳ Promoting…'; st.className = 'v3so-status'; }
      try {
        await bc()?.freepost?.promote?.(p.eh, { sats: p.sats || 0, meta: { geo: p.geo, title: p.title, cat: p.cat } });
        if (st) { st.textContent = '✓ Queued to Outbox — open Outbox to broadcast.'; st.className = 'v3so-status ok'; }
      } catch (e) {
        if (st) { st.textContent = '⚠ ' + (e.message || 'Promote failed'); st.className = 'v3so-status err'; }
      }
    },

    async react(txid, emoji) {
      const p = _posts.find(x => x.txid === txid); if (!p) return;
      const addr = myAddr(); if (!addr) { _toast('Connect wallet to react'); return; }
      if (!p.reactions) p.reactions = {};
      p.reactions[emoji] = (p.reactions[emoji] || 0) + 1;
      if (!p._myReactions) p._myReactions = new Set();
      p._myReactions.add(emoji);
      const id = 'react_' + Date.now().toString(36);
      const record = `REACT|${txid}|${emoji}|${addr}|${Math.floor(Date.now() / 1000)}`;
      await bc()?.outbox?.addDraft?.({ id, label: `React ${emoji} to GP`, record,
        anchors: ['#gp_' + txid.slice(0, 12), '#MARKET'], source: 'v3-social', meta: { gpTxid: txid, emoji } });
      _renderBody();
    },

    async sendComment(gpTxid) {
      const st = s => { const el = document.getElementById('v3so-comment-status'); if (el) { el.textContent = s; el.className = 'v3so-status ' + (s.startsWith('✓') ? 'ok' : 'err'); } };
      const body = document.getElementById('v3so-comment-txt')?.value?.trim();
      if (!body) { st('Write something first'); return; }
      const addr = myAddr(); if (!addr) { st('Connect wallet'); return; }
      const p = _detail; if (!p) return;
      const id = 'comment_' + Date.now().toString(36);
      const safeBody = body.replace(/\|/g, ' ');
      const record = p.pfRef
        ? `BT|${id}|[Re: ${(p.title || p.body || '').slice(0, 30).replace(/\|/g, ' ')}] ${safeBody}|${p.pfRef}|${addr}|${Math.floor(Date.now() / 1000)}`
        : `COMMENT|${id}|${gpTxid}|${safeBody}|${addr}|${Math.floor(Date.now() / 1000)}`;
      const anchors = p.pfRef ? [p.pfRef] : ['#gp_' + gpTxid.slice(0, 12)];
      await bc()?.outbox?.addDraft?.({ id, label: 'Comment on GP', record, anchors, source: 'v3-social', meta: { gpTxid } });
      if (!p.comments) p.comments = [];
      p.comments.push({ id, body, addr, ts: Math.floor(Date.now() / 1000) });
      st('✓ Queued → Outbox');
      document.getElementById('v3so-comment-txt').value = '';
      setTimeout(() => _renderBody(), 1400);
    },

    pickStar(n) {
      _reviewStars = n;
      document.querySelectorAll('#v3so-star-row .v3so-star').forEach(el =>
        el.classList.toggle('on', Number(el.getAttribute('data-star')) <= n));
    },

    async submitReview(gpTxid) {
      const st = s => { const el = document.getElementById('v3so-review-status'); if (el) { el.textContent = s; el.className = 'v3so-status ' + (s.startsWith('✓') ? 'ok' : 'err'); } };
      const p = _detail; if (!p || p.txid !== gpTxid) return;
      const addr = myAddr(); if (!addr) { st('Connect wallet'); return; }
      const mine = (p.reviews || []).find(r => r.addr === addr);
      const stars = _reviewStars || mine?.stars || 0;
      if (!stars) { st('Pick 1–5 stars first'); return; }
      const text = (document.getElementById('v3so-review-txt')?.value?.trim() || '').replace(/\|/g, ' ').slice(0, 280);
      const ts = Math.floor(Date.now() / 1000);
      const id = 'review_' + Date.now().toString(36);
      // REVIEW|gpTxid|stars|text|addr|ts → #gp_<txid12>; one review per address,
      // a re-submit supersedes (reader keeps the latest ts per addr).
      const record = `REVIEW|${gpTxid}|${stars}|${text}|${addr}|${ts}`;
      try {
        await bc()?.outbox?.addDraft?.({
          id, label: `Review ${stars}★ on GP`, record,
          anchors: ['#gp_' + gpTxid.slice(0, 12)],
          source: 'v3-social', meta: { gpTxid, stars },
        });
        // Optimistic local update (same convention as react/sendComment)
        p.reviews = (p.reviews || []).filter(r => r.addr !== addr);
        p.reviews.unshift({ stars, text, addr, ts });
        _reviewStars = 0;
        st('✓ Queued → Outbox');
        setTimeout(() => _renderBody(), 1200);
      } catch (e) { st('Error: ' + (e?.message || e)); }
    },

    boostPost(txid) { _boostPost(txid); },
    reclaimBoost(postId, gpTxid) { _reclaimBoost(postId, gpTxid); },
    loadFile(txid) { _loadFile(txid); },

    copyLink(txid) {
      const url = `${location.origin || 'https://1bitclaw.com'}/e/${txid}`;
      try { navigator.clipboard?.writeText?.(url); } catch {}
    },
  };

  // ── Mount / Unmount ────────────────────────────────────────────────────────
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['social'] = {
    meta:{
      title:'Social', icon:'💬', version:'1.0.0',
      deepLinks:{base:'/social',params:['gpTxid'],example:'/social/abc123...'},
      soul:"# Social Soul — v3-social.js\n\n**Module:** `deploy/modules/v3-social.js`\n**ML manifest key:** `social`\n\n## Concept\n\nGP (Geo Post) feed with reactions and comments. Each post = an on-chain GP| record with geolocation.\n\n## GP Record\n\n```\nGP|id|pfRef|lat|lon|geo6|title|body|cat|sats|ttl|ts\n→ anchors: #MARKET, #GP, geoAnchor(geo4) — two-level sha256\n```\n\n## Reactions\n\n```\nREACT|gpTxid|emoji|reactorAddr|ts → gpAnchor (1 sat)\n```\n\n## Comments / ATP boost\n\nComments: BT-like record anchored to post.\nATP boost: `ATP|postId|...` lock TX — boosts the post's ranking.\n\n## Snapshot\n\n`/public-index/snapshot/market` → GP + AG records from the Hetzner indexer (Hetzner 204.168.177.98).\n\n## Deep Links\n\n`/v3/social/<gpTxid>` → open a GP post with its reactions\n`/e/<txid>` → entity link → auto-routes to this module for GP|\n\n## Outbox (Yours Wallet OK)\n\n- Post GP: `addDraft({record:'GP|...', anchors:['#MARKET','#GP',geoAddr]})`\n- React: `addDraft({record:'REACT|...', anchors:[gpAnchor]})`\n- Comment: `addDraft({record:'BT|...', anchors:[gpAnchor]})`\n- Boost lock: `addDraft({record:'ATP|...', sats:lockSats})`\n"
    },
    async mount(container, ctx) {
      window.__v3so = _v3soApi; // BUG #9 fix — see the comment above _v3soApi's definition
      _injectCSS();
      _root = container; _bc = ctx?.bitclaw; _ctx = ctx;
      _tab = 'feed'; _detail = null; _loading = false; _catFilter = 'ALL'; _page = 0;
      _geoFilter = ''; _tagFilter = '';

      // Deep links: /social/<gpTxid> (detail) · /social/geo/<hash> · /social/tag/<name>
      const p = Array.isArray(ctx?.params) ? ctx.params : [];
      const deepRef = p[0] || null;
      const isScoped = (deepRef === 'geo' || deepRef === 'tag') && p[1];
      if (deepRef === 'geo' && p[1]) _geoFilter = String(p[1]).toLowerCase();
      else if (deepRef === 'tag' && p[1]) _tagFilter = (_bc?.util?.normalizeTag?.(p[1])) || String(p[1]).toLowerCase();

      // Show cached posts immediately (optimistic) — not for scoped feeds
      const hasCached = isScoped ? false : _loadCache();
      _boosts = _loadBoostsLocal();

      if (deepRef && /^[0-9a-f]{64}$/i.test(deepRef)) {
        await _handleDeepLink(deepRef);
        if (_detail) _loadReactions(_detail);
      }
      window.addEventListener('bc:profiles:chip', _onProfileChip);
      _render();
      _setupWs();

      if (!deepRef || isScoped) {
        if (!hasCached) await _loadPosts();
        else _loadPosts(); // background refresh, don't await
      }
    },

    unmount() {
      if (_wsUnsub) { _wsUnsub(); _wsUnsub = null; }
      if (_detail) _unsubDetailAnchor(_detail);
      if (_miniMap) { try { _miniMap.destroy(); } catch {} _miniMap = null; }
      window.removeEventListener('bc:profiles:chip', _onProfileChip);
      _root = null; _bc = null; _ctx = null;
      delete window.__v3so;
    },

    meta: {
      title: 'Social', icon: '💬', color: '#3b82f6', version: '2.0.0',
      deepLinks: {
        base: '/social', params: ['gpTxid'], example: '/social/<gp_txid>',
        soul: `# Social Soul — v3-social.js\n\n**Module:** \`deploy/modules/v3-social.js\`\n**ML manifest key:** \`social\`\n\n## Concept\nGP feed with reactions, comments, ATP timelock boost for Trending, multimedia.\n\n## GP Record\n\`\`\`\nGP|id|pfRef|lat|lon|geo6|title|body|cat|sats|ttl|ts → #MARKET, #gp_<txid12>\n\`\`\`\n\n## Media\n\`[img:URL]\` \`[video:URL]\` \`[file:TXID]\` auto-detect image URLs in body field\n\n## Reactions\n\`REACT|gpTxid|emoji|addr|ts → #gp_<txid12>\`\n\n## Comments\n\`COMMENT|id|gpTxid|body|addr|ts → #gp_<txid12>\`\nIf the post has a pfRef → we send it directly as \`BT|\`.\n\n## ATP Boost (Trending)\n\`ATP|postId|gpTxid|title|url|posterAddr|lockAddr|lockSats|expiresAt|ts|honor|0| → #SOCIAL_BOOST\`\npayout_intent lockAddr (honor system)\nScore = lockSats × remaining_days + reactions × 100\nReclaim: payout_intent from lockAddr back to owner\n\n## Cache\n\`bc_v3_social_posts_v1\` — 30min TTL, optimistic (shows immediately, updates in the background)\n\`bc_v3_social_boosts_v1\` — ATP boost cache\n\n## WS channels\n- mount: \`anchor:#MARKET\`\n- open detail: \`anchor:#gp_<txid12>\`\n\n*Last updated: 2026-06-01*`,
      },
    },
  };

  // MCP opt-in (infra/mcp/ui-capabilities.mjs, round-6): comment/review/react
  // only exist on the detail of ONE post — open it first via open_view
  // "/social/<gpTxid>", then the fields/actions below drive that post's own
  // buttons. All three stop at an Outbox draft (bc().outbox.addDraft —
  // react/sendComment/submitReview verified by body, none broadcasts).
  // Runtime-arg actions: sendComment / submitReview take the OPEN post's
  // gpTxid (the same one used to open the route); react takes [gpTxid, emoji];
  // pickStar takes 1..5 — "give it N stars" means pickStar, the star row is
  // NOT a text field. newPost() just navigates to the post-need composer
  // (already opted in round-5) — kept so "post something" resolves inside
  // social too. DELIBERATELY EXCLUDED: boostPost / reclaimBoost (lock or
  // return sats via an ATP contract) and promotePost (sends an ephemeral post
  // to the relay) — money/broadcast, needs-explicit-confirm only (plan §10.8).
  window.BitClawV2Modules['social'].mcpFields = {
    commentText: '#v3so-comment-txt',
    reviewText: '#v3so-review-txt',
  };
  window.BitClawV2Modules['social'].mcpActions = {
    newPost: '__v3so.newPost',
    sendComment: '__v3so.sendComment',
    pickStar: '__v3so.pickStar',
    submitReview: '__v3so.submitReview',
    react: '__v3so.react',
  };
})();
