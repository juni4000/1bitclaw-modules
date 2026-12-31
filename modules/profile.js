/* v3-profile.js — Profile module: mine / browse / view
 *
 * Data strategy: worker /public-index/snapshot/profiles (15s timeout) → chain fallback
 * Deep link:  /v3/profile/<pfId|addr>  → ctx.params[0] = pfId or BSV address
 *
 * Tabs: Mine | Browse | View
 *   Mine   — own profiles from bc.profiles.list(), create/edit/publish PF
 *   Browse — public profiles from worker→chain, send BT
 *   View   — single profile (deep link target, or click from Browse)
 */
(function () {
  'use strict';

  /* ── Module state ───────────────────────────────────────────────────────── */
  let _root = null;
  let _bc   = null;
  let _ctx  = null;
  let _tab  = 'mine';          // 'mine' | 'browse' | 'view'
  let _editPfId = null;        // pfId being edited (null = create new)
  let _editMode = false;       // true when edit/create form is open
  let _viewProfile = null;     // profile object shown in View tab
  let _viewReputation = null;  // docs/profile-redesign.md §B2 — {tasksPosted,bidsSubmitted,tasksHired,domainsOwned,hostRolesAnnounced,boostSats} | null
  let _browseProfiles = [];    // fetched public profiles
  let _browseLoading = false;
  let _browseSource  = '';     // 'worker' | 'chain' | ''

  // Logo editor state
  let _logoMode    = 'draw';   // 'draw' | 'url'
  let _logoColor   = 0;        // current palette index
  let _logoDrawing = false;    // mouse is pressed on canvas

  /* ── Helpers ────────────────────────────────────────────────────────────── */
  const bc  = () => _bc || window.__v3?.bc;
  const $   = id => _root?.querySelector('#' + id);
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  const esc = s  => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const ago = ms => { const s = Math.floor((Date.now() - ms) / 1000); if (s < 60) return s + 's ago'; if (s < 3600) return Math.floor(s/60) + 'm ago'; if (s < 86400) return Math.floor(s/3600) + 'h ago'; return Math.floor(s/86400) + 'd ago'; };

  function _addr() { return bc()?.identity?.getAddress?.() || bc()?.wallet?.getAddress?.() || ''; }
  function _wif()  { return bc()?.wallet?.getWif?.() || ''; }

  // BUG #48 (52-long-tour-bugs.md): the PF| record is `|`-delimited with no
  // escaping, and every decoder (this file's own _parsePF, core.js's
  // _parsePFRecord, inbox.js's _getRecipientEciesPub, shell.js) just does a
  // naive .split('|'). A literal `|` anywhere in a free-text field (name,
  // skills, interests, geo, desc — anything the user actually types) silently
  // shifts every field after it, corrupting whichever field the pipe's other
  // half lands in — found live corrupting eciesPub itself with leftover desc
  // text on 3 real on-chain profiles. Strip rather than escape: escaping would
  // need every one of those independent decoders updated in lockstep to stay
  // correct, while a stripped `|` is simply never present to misparse in the
  // first place, at the cost of not being able to literally type a pipe
  // character into a profile field (an acceptable trade for identity data).
  function _noPipe(s) { return String(s ?? '').replace(/\|/g, '/'); }

  function _copyUrl(text) {
    try {
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text);
      else { const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); document.execCommand('copy'); document.body.removeChild(t); }
    } catch {}
  }

  // Non-blocking alert() replacement — native alert() freezes the tab and is
  // invisible to headless/automation testing. Anchored inside #v3 so theme
  // vars resolve, with a body fallback if #v3 isn't mounted yet.
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('v3pf-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'v3pf-toast-box';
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

  /* ── Logo pixel art — pack / unpack / editor ───────────────────────────── */
  // Compatible with index.html: 64×64 pixels, 4 neon colors, 2 bits/pixel
  // Packed = 1024 bytes = 2048 hex chars stored in PF field[10]
  const LOGO_PALETTE = ['#0a0a12', '#ff2d78', '#00e5ff', '#ccff00'];
  const LOGO_GRID    = 64;
  const LOGO_DISPLAY = 256; // canvas display size (4× scale)

  function _isLogoHex(v) {
    return typeof v === 'string' && v.length === 2048 && /^[0-9a-f]+$/i.test(v);
  }

  function _packLogo(canvas) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const scale = canvas.width / LOGO_GRID;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const packed = new Uint8Array(1024);
    const pal = LOGO_PALETTE.map(h => {
      const n = parseInt(h.slice(1), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    });
    for (let y = 0; y < LOGO_GRID; y++) {
      for (let x = 0; x < LOGO_GRID; x++) {
        const idx = (y * scale * canvas.width + x * scale) * 4;
        const r = data[idx], g = data[idx+1], b = data[idx+2];
        let best = 0, minD = Infinity;
        pal.forEach(([pr, pg, pb], i) => {
          const d = (r-pr)**2 + (g-pg)**2 + (b-pb)**2;
          if (d < minD) { minD = d; best = i; }
        });
        const pi = y * LOGO_GRID + x;
        packed[Math.floor(pi/4)] |= (best << ((3 - (pi%4)) * 2));
      }
    }
    return Array.from(packed).map(b => b.toString(16).padStart(2,'0')).join('');
  }

  function _unpackLogo(hex, canvas, dim) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const scale = dim / LOGO_GRID;
    canvas.width = canvas.height = dim;
    const bytes = hex.match(/.{2}/g).map(h => parseInt(h, 16));
    for (let i = 0; i < 4096; i++) {
      const ci = (bytes[Math.floor(i/4)] >> ((3 - (i%4)) * 2)) & 3;
      ctx.fillStyle = LOGO_PALETTE[ci];
      ctx.fillRect((i % LOGO_GRID) * scale, Math.floor(i / LOGO_GRID) * scale, scale, scale);
    }
  }

  function _clearLogo(canvas) {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = LOGO_PALETTE[0];
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  // Render logo hex or URL as <img> or <canvas data-url>
  function _logoImgTag(logo, size, cls = '') {
    if (!logo) return '';
    if (_isLogoHex(logo)) {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      try { _unpackLogo(logo, c, size); return `<img src="${c.toDataURL()}" width="${size}" height="${size}" class="${cls}" style="image-rendering:pixelated;border-radius:4px"/>`; }
      catch { return ''; }
    }
    return `<img src="${esc(logo)}" width="${size}" height="${size}" class="${cls}" style="border-radius:4px" onerror="this.style.display='none'"/>`;
  }

  function _initLogoEditor() {
    const canvas = document.getElementById('v3pf-logo-canvas');
    if (!canvas) return;
    canvas.width = canvas.height = LOGO_DISPLAY;

    // Pre-fill from existing profile hex logo
    const profiles = bc()?.profiles?.list?.() || [];
    const p = _editPfId ? (profiles.find(x => x.pfId === _editPfId) || {}) : {};
    if (_isLogoHex(p.logo)) {
      _unpackLogo(p.logo, canvas, LOGO_DISPLAY);
    } else {
      _clearLogo(canvas);
    }

    const scale = LOGO_DISPLAY / LOGO_GRID;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    function _draw(e) {
      if (!_logoDrawing) return;
      const rect = canvas.getBoundingClientRect();
      const scaleX = LOGO_DISPLAY / rect.width;
      const scaleY = LOGO_DISPLAY / rect.height;
      const x = Math.floor((e.clientX - rect.left) * scaleX / scale);
      const y = Math.floor((e.clientY - rect.top)  * scaleY / scale);
      if (x >= 0 && x < LOGO_GRID && y >= 0 && y < LOGO_GRID) {
        ctx.fillStyle = LOGO_PALETTE[_logoColor];
        ctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }
    function _touch(e) {
      e.preventDefault();
      const t = e.touches[0];
      if (t) _draw({ clientX: t.clientX, clientY: t.clientY });
    }

    canvas.onmousedown  = (e) => { _logoDrawing = true;  _draw(e); };
    canvas.onmousemove  = _draw;
    canvas.onmouseup    = () => { _logoDrawing = false; _updateLogoPreview(); };
    canvas.onmouseleave = () => { _logoDrawing = false; };
    canvas.ontouchstart = (e) => { _logoDrawing = true;  _touch(e); };
    canvas.ontouchmove  = _touch;
    canvas.ontouchend   = () => { _logoDrawing = false; _updateLogoPreview(); };

    // Palette buttons
    document.querySelectorAll('.v3pf-pal-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        _logoColor = parseInt(btn.dataset.ci);
        document.querySelectorAll('.v3pf-pal-btn').forEach(b => b.classList.remove('on'));
        btn.classList.add('on');
      });
    });
    document.getElementById('v3pf-logo-clear')?.addEventListener('click', () => {
      _clearLogo(canvas);
      _updateLogoPreview();
    });

    // Live preview when URL is typed
    document.getElementById('v3pf-logo-url')?.addEventListener('input', _updateLogoPreview);
  }

  /* ── Parse PF record → profile object ──────────────────────────────────── */
  function _parsePF(raw, txid, time) {
    // PF|pfId|type|name|skills|interests|geo|reward|ttl|addr|logo|desc|eciesPub
    const p = String(raw || '').split('|');
    if (p[0] !== 'PF') return null;
    return {
      pfId:      p[1] || '',
      type:      p[2] || 'person',
      name:      p[3] || '',
      skills:    p[4] || '',
      interests: p[5] || '',
      geo:       p[6] || '',
      reward:    Number(p[7]) || 0,
      ttl:       Number(p[8]) || 720,
      addr:      p[9] || '',
      logo:      p[10] || '',
      desc:      p[11] || '',
      eciesPub:  p[12] || '',
      txid:      txid || '',
      time:      time  || 0,
      _source:   'chain',
    };
  }

  /* ── Normalize snapshot profiles → array ───────────────────────────────── */
  function _normalizeSnapshot(data) {
    if (!data) return [];
    // Worker format: { profiles: { pfId: {...} }, spaces: [{raw, txid, time}] }
    if (data.profiles && typeof data.profiles === 'object') {
      return Object.values(data.profiles)
        .filter(p => p && (p.name || p.pfId))
        .map(p => ({ ...p, _source: data._source || 'worker' }));
    }
    // Chain fallback format: { spaces: [{raw, txid, time}] }
    if (Array.isArray(data.spaces)) {
      return data.spaces
        .map(s => _parsePF(s.raw, s.txid, s.time))
        .filter(Boolean);
    }
    return [];
  }

  /* ── CSS ────────────────────────────────────────────────────────────────── */
  function _injectCSS() {
    if (document.getElementById('v3pf-css')) return;
    const s = document.createElement('style');
    s.id = 'v3pf-css';
    s.textContent = `
#v3pf { padding: 16px; max-width: 760px; margin: 0 auto; }
.v3pf-tabs { display: flex; gap: 0; border-bottom: 1px solid var(--c-border, #21262d); margin-bottom: 20px; }
.v3pf-tab  { padding: 8px 18px; font-size: 13px; cursor: pointer; border: none; background: transparent; color: var(--c-text2, #8b949e); border-bottom: 2px solid transparent; transition: color .15s; }
.v3pf-tab:hover { color: var(--c-text, #e6edf3); }
.v3pf-tab.on { color: var(--c-accent, #58a6ff); border-bottom-color: var(--c-accent, #58a6ff); }

/* ── Profile cards ── */
.v3pf-list { display: flex; flex-direction: column; gap: 10px; }
.v3pf-card { background: var(--c-bg2, #161b22); border: 1px solid var(--c-border, #30363d); border-radius: 10px; padding: 14px 16px; display: flex; align-items: flex-start; gap: 12px; cursor: pointer; transition: border-color .15s; }
.v3pf-card:hover { border-color: var(--c-accent, #58a6ff); }
.v3pf-card.active { border-color: var(--c-green, #22c55e); }
.v3pf-avatar { width: 44px; height: 44px; border-radius: 50%; background: var(--c-bg3, #0d1117); display: flex; align-items: center; justify-content: center; font-size: 20px; flex-shrink: 0; overflow: hidden; }
.v3pf-avatar img { width: 100%; height: 100%; object-fit: cover; border-radius: 50%; }
.v3pf-info { flex: 1; min-width: 0; }
.v3pf-name { font-size: 14px; font-weight: 700; color: var(--c-text, #e6edf3); margin-bottom: 2px; }
.v3pf-meta { font-size: 11px; color: var(--c-text3, #6b7280); display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 4px; }
.v3pf-badge { background: rgba(88,166,255,.12); color: var(--c-accent, #58a6ff); border-radius: 99px; padding: 1px 8px; font-size: 10px; font-weight: 600; }
.v3pf-badge.green { background: rgba(34,197,94,.12); color: var(--c-green, #22c55e); }
.v3pf-badge.orange { background: rgba(245,158,11,.12); color: var(--c-orange, #f59e0b); }
.v3pf-skills { font-size: 11px; color: var(--c-text2, #8b949e); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.v3pf-actions { display: flex; gap: 6px; flex-shrink: 0; align-items: center; }

/* ── Buttons ── */
.v3pf-btn { padding: 5px 12px; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; border: none; transition: background .15s; }
.v3pf-btn.pri { background: var(--c-accent, #58a6ff); color: #000; }
.v3pf-btn.pri:hover { background: #79b8ff; }
.v3pf-btn.sec { background: var(--c-bg3, #0d1117); color: var(--c-text, #e6edf3); border: 1px solid var(--c-border, #30363d); }
.v3pf-btn.sec:hover { border-color: var(--c-accent, #58a6ff); }
.v3pf-btn.ghost { background: transparent; color: var(--c-text2, #8b949e); border: 1px solid var(--c-border2, #21262d); }
.v3pf-btn.ghost:hover { color: var(--c-text, #e6edf3); border-color: var(--c-border, #30363d); }

/* ── Form ── */
.v3pf-form { display: flex; flex-direction: column; gap: 14px; max-width: 520px; }
.v3pf-field { display: flex; flex-direction: column; gap: 5px; }
.v3pf-label { font-size: 12px; font-weight: 600; color: var(--c-text2, #8b949e); }
.v3pf-inp, .v3pf-ta, .v3pf-sel {
  background: var(--c-bg2, #161b22); border: 1px solid var(--c-border, #30363d);
  color: var(--c-text, #e6edf3); border-radius: 7px; padding: 8px 12px;
  font-size: 13px; outline: none; font-family: inherit; transition: border-color .15s;
}
.v3pf-inp:focus, .v3pf-ta:focus, .v3pf-sel:focus { border-color: var(--c-accent, #58a6ff); }
.v3pf-ta { resize: vertical; min-height: 68px; }
.v3pf-row { display: flex; gap: 10px; }
.v3pf-row > * { flex: 1; }
.v3pf-hint { font-size: 10px; color: var(--c-text3, #6b7280); margin-top: 2px; }

/* ── Status ── */
.v3pf-status { font-size: 12px; padding: 6px 0; }
.v3pf-status.ok  { color: var(--c-green, #22c55e); }
.v3pf-status.err { color: var(--c-red, #ef4444); }
.v3pf-empty { color: var(--c-text3, #6b7280); font-size: 13px; padding: 20px 0; text-align: center; }

/* ── View panel ── */
.v3pf-view { max-width: 520px; }
.v3pf-view-head { display: flex; align-items: flex-start; gap: 14px; margin-bottom: 16px; }
.v3pf-view-avatar { width: 56px; height: 56px; border-radius: 50%; background: var(--c-bg3, #0d1117); display: flex; align-items: center; justify-content: center; font-size: 26px; flex-shrink: 0; overflow: hidden; }
.v3pf-view-avatar img { width: 100%; height: 100%; object-fit: cover; border-radius: 50%; }
.v3pf-view-name { font-size: 18px; font-weight: 700; color: var(--c-text, #e6edf3); margin-bottom: 4px; }
.v3pf-kv { display: flex; flex-direction: column; gap: 8px; margin: 12px 0; }
.v3pf-kv-row { display: flex; gap: 8px; font-size: 12px; }
.v3pf-kv-key { color: var(--c-text3, #6b7280); min-width: 80px; flex-shrink: 0; }
.v3pf-kv-val { color: var(--c-text2, #8b949e); word-break: break-all; }

/* ── Logo editor ── */
.v3pf-logo-wrap { display: flex; gap: 14px; align-items: flex-start; flex-wrap: wrap; }
.v3pf-canvas-wrap { display: flex; flex-direction: column; gap: 6px; }
#v3pf-logo-canvas {
  width: 128px; height: 128px; cursor: crosshair;
  border: 1px solid var(--c-border, #30363d); border-radius: 6px;
  image-rendering: pixelated; image-rendering: crisp-edges;
  touch-action: none;
}
.v3pf-palette { display: flex; gap: 5px; }
.v3pf-pal-btn {
  width: 24px; height: 24px; border-radius: 4px; cursor: pointer;
  border: 2px solid transparent; transition: border-color .1s; flex-shrink: 0;
}
.v3pf-pal-btn.on { border-color: #fff; }
.v3pf-pal-btn:hover { border-color: rgba(255,255,255,.5); }
.v3pf-logo-tools { display: flex; flex-direction: column; gap: 6px; }
.v3pf-mode-toggle { display: flex; gap: 0; border: 1px solid var(--c-border, #30363d); border-radius: 6px; overflow: hidden; width: fit-content; }
.v3pf-mode-btn { padding: 5px 12px; font-size: 11px; font-weight: 600; cursor: pointer; border: none; background: transparent; color: var(--c-text2, #8b949e); transition: background .1s, color .1s; }
.v3pf-mode-btn.on { background: var(--c-accent, #58a6ff); color: #000; }
.v3pf-logo-preview { width: 44px; height: 44px; border-radius: 8px; border: 1px solid var(--c-border, #30363d); display: flex; align-items: center; justify-content: center; background: var(--c-bg3, #0d1117); overflow: hidden; font-size: 20px; }

/* ── Source indicator ── */
.v3pf-src { font-size: 10px; color: var(--c-text3, #6b7280); display: flex; align-items: center; gap: 4px; margin-bottom: 10px; }
.v3pf-src-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--c-green, #22c55e); }
.v3pf-src-dot.chain { background: var(--c-orange, #f59e0b); }
`;
    document.head.appendChild(s);
  }

  /* ── Render ─────────────────────────────────────────────────────────────── */
  function _render() {
    if (!_root) return;
    _root.innerHTML = `<div id="v3pf">
      <div class="v3pf-tabs">
        <button class="v3pf-tab ${_tab==='mine'?'on':''}"   onclick="window.__v3pf.tab('mine')">👤 Mine</button>
        <button class="v3pf-tab ${_tab==='browse'?'on':''}" onclick="window.__v3pf.tab('browse')">🌐 Browse</button>
        ${_tab==='view' ? `<button class="v3pf-tab on">🔍 View</button>` : ''}
      </div>
      <div id="v3pf-body">${_renderTab()}</div>
    </div>`;
    _bindEvents();
  }

  function _renderTab() {
    if (_tab === 'mine')   return _renderMine();
    if (_tab === 'browse') return _renderBrowse();
    if (_tab === 'view')   return _renderView();
    return '';
  }

  /* ── Mine tab ─────────────────────────────────────────────────────────────*/
  function _renderMine() {
    const profiles = bc()?.profiles?.list?.() || [];
    const active   = bc()?.profiles?.getActive?.();

    if (_editMode) return _renderEditForm(_editPfId);

    const cards = profiles.map(p => {
      const isActive = p.pfId === active?.pfId;
      const avatarContent = p.logo
        ? (_isLogoHex(p.logo) ? _logoImgTag(p.logo, 44) : `<img src="${esc(p.logo)}" onerror="this.style.display='none'" alt="" style="width:44px;height:44px;object-fit:cover"/>`)
        : (p.type === 'business' ? '🏢' : p.type === 'agent' ? '🤖' : '👤');
      return `<div class="v3pf-card ${isActive?'active':''}" onclick="window.__v3pf.viewOwn(${jsq(p.pfId)})">
        <div class="v3pf-avatar">${avatarContent}</div>
        <div class="v3pf-info">
          <div class="v3pf-name">${esc(p.name || '(unnamed)')}
            ${isActive ? '<span class="v3pf-badge green" style="margin-left:6px">active</span>' : ''}
          </div>
          <div class="v3pf-meta">
            <span>${esc(p.type || 'person')}</span>
            ${p.geo ? `<span>📍 ${esc(p.geo)}</span>` : ''}
            ${p.reward ? `<span>💰 ${esc(p.reward)} sats</span>` : ''}
          </div>
          ${p.skills ? `<div class="v3pf-skills">Skills: ${esc(p.skills)}</div>` : ''}
        </div>
        <div class="v3pf-actions" onclick="event.stopPropagation()">
          ${!isActive ? `<button class="v3pf-btn ghost" onclick="window.__v3pf.setActive(${jsq(p.pfId)})">Set active</button>` : ''}
          <button class="v3pf-btn sec" onclick="window.__v3pf.edit(${jsq(p.pfId)})">Edit</button>
          <button class="v3pf-btn ghost" onclick="window.__v3pf.wallet(${jsq(p.pfId)})" title="Per-profile sub-wallet: an isolated balance funded from your master wallet (used e.g. as a poker bankroll).">👛 Wallet</button>
          ${p.txid ? `<button class="v3pf-btn ghost" onclick="window.__v3pf.copyLink(${jsq(p.pfId)})">🔗</button>` : ''}
        </div>
        <div class="v3pf-wallet" id="v3pf-wallet-${esc(p.pfId)}" style="display:none;flex-basis:100%;margin-top:8px"></div>
      </div>`;
    }).join('');

    const empty = !profiles.length
      ? `<div class="v3pf-empty">No profiles yet. Create your first one below.</div>`
      : '';

    return `<div class="v3pf-list">${cards}${empty}</div>
      <div style="margin-top:14px">
        <button class="v3pf-btn pri" onclick="window.__v3pf.edit(null)">+ Create Profile</button>
      </div>`;
  }

  /* ── Edit / Create form ─────────────────────────────────────────────────── */
  function _renderEditForm(pfId) {
    const profiles = bc()?.profiles?.list?.() || [];
    const p = pfId ? (profiles.find(x => x.pfId === pfId) || {}) : {};
    const isNew = !pfId;

    const typeOpts = ['person','business','agent','project'].map(t =>
      `<option value="${t}"${(p.type||'person')===t?' selected':''}>${t[0].toUpperCase()+t.slice(1)}</option>`
    ).join('');

    return `<div class="v3pf-form" id="v3pf-edit-form">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px">
        <button class="v3pf-btn ghost" onclick="window.__v3pf.cancelEdit()">← Back</button>
        <span style="font-size:15px;font-weight:700;color:var(--c-text)">${isNew?'Create Profile':'Edit Profile'}</span>
      </div>

      <div class="v3pf-field">
        <label class="v3pf-label">Display Name *</label>
        <input id="v3pf-name" class="v3pf-inp" value="${esc(p.name||'')}" placeholder="Your name or alias"/>
      </div>

      <div class="v3pf-row">
        <div class="v3pf-field">
          <label class="v3pf-label">Type</label>
          <select id="v3pf-type" class="v3pf-sel">${typeOpts}</select>
        </div>
        <div class="v3pf-field">
          <label class="v3pf-label">Location (geohash)</label>
          <input id="v3pf-geo" class="v3pf-inp" value="${esc(p.geo||'')}" placeholder="e.g. w3gv4m"/>
          <div class="v3pf-hint">6-char geohash for your area</div>
        </div>
      </div>

      <div class="v3pf-field">
        <label class="v3pf-label">Skills</label>
        <input id="v3pf-skills" class="v3pf-inp" value="${esc(p.skills||'')}" placeholder="BSV, smart contracts, design…"/>
      </div>

      <div class="v3pf-field">
        <label class="v3pf-label">Interests / Looking for</label>
        <input id="v3pf-interests" class="v3pf-inp" value="${esc(p.interests||'')}" placeholder="freelance, collaboration…"/>
      </div>

      <div class="v3pf-row">
        <div class="v3pf-field">
          <label class="v3pf-label">Reward (sats)</label>
          <input id="v3pf-reward" class="v3pf-inp" type="number" value="${esc(p.reward||0)}" placeholder="0"/>
          <div class="v3pf-hint">Attention payment for contact</div>
        </div>
        <div class="v3pf-field">
          <label class="v3pf-label">TTL (hours)</label>
          <input id="v3pf-ttl" class="v3pf-inp" type="number" value="${esc(p.ttl||720)}" placeholder="720"/>
        </div>
      </div>

      <div class="v3pf-field">
        <label class="v3pf-label">Bio / Description</label>
        <textarea id="v3pf-desc" class="v3pf-ta" placeholder="What you do, what you offer…">${esc(p.desc||'')}</textarea>
      </div>

      <div class="v3pf-field">
        <label class="v3pf-label">Logo</label>
        <div class="v3pf-logo-wrap">
          <div class="v3pf-canvas-wrap">
            <canvas id="v3pf-logo-canvas" width="256" height="256"></canvas>
            <div class="v3pf-palette">
              ${LOGO_PALETTE.map((c,i) =>
                `<button class="v3pf-pal-btn ${i===0?'on':''}" data-ci="${i}"
                  style="background:${c}" title="Color ${i+1}"></button>`
              ).join('')}
              <button id="v3pf-logo-clear" class="v3pf-btn ghost" style="font-size:10px;padding:3px 8px;margin-left:4px">Clear</button>
            </div>
            <div class="v3pf-hint">64×64 pixel art · 4 neon colors · stored on-chain</div>
          </div>
          <div class="v3pf-logo-tools">
            <div class="v3pf-mode-toggle">
              <button class="v3pf-mode-btn ${_logoMode==='draw'?'on':''}" onclick="window.__v3pf.setLogoMode('draw')">✏ Draw</button>
              <button class="v3pf-mode-btn ${_logoMode==='url'?'on':''}"  onclick="window.__v3pf.setLogoMode('url')">🔗 URL</button>
            </div>
            <div id="v3pf-logo-url-wrap" style="display:${_logoMode==='url'?'block':'none'}">
              <input id="v3pf-logo-url" class="v3pf-inp" value="${_isLogoHex(p.logo)?'':esc(p.logo||'')}" placeholder="https://…" style="width:160px"/>
              <div class="v3pf-hint">Image URL (replaces pixel art)</div>
            </div>
            <div style="font-size:10px;color:var(--c-text3)">Preview:</div>
            <div class="v3pf-logo-preview" id="v3pf-logo-preview">👤</div>
          </div>
        </div>
      </div>

      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <button class="v3pf-btn pri" onclick="window.__v3pf.save()">Save &amp; Publish →</button>
        <button class="v3pf-btn ghost" onclick="window.__v3pf.cancelEdit()">Cancel</button>
        <div id="v3pf-save-status" class="v3pf-status"></div>
      </div>
    </div>`;
  }

  /* ── Browse tab ──────────────────────────────────────────────────────────── */
  function _renderBrowse() {
    const src = _browseSource === 'worker'
      ? `<span class="v3pf-src-dot"></span> worker index`
      : _browseSource === 'chain'
      ? `<span class="v3pf-src-dot chain"></span> blockchain`
      : '';

    if (_browseLoading) {
      return `<div class="v3pf-empty">Loading profiles… (worker or blockchain, up to 15s)</div>`;
    }

    const cards = _browseProfiles.map(p => {
      const browseAvatarContent = p.logo
        ? (_isLogoHex(p.logo) ? _logoImgTag(p.logo, 44) : `<img src="${esc(p.logo)}" onerror="this.style.display='none'" alt="" style="width:44px;height:44px;object-fit:cover"/>`)
        : (p.type === 'business' ? '🏢' : p.type === 'agent' ? '🤖' : '👤');
      return `<div class="v3pf-card" onclick="window.__v3pf.viewPublic(${jsq(JSON.stringify(p))})">
        <div class="v3pf-avatar">${browseAvatarContent}</div>
        <div class="v3pf-info">
          <div class="v3pf-name">${esc(p.name || '(unnamed)')}</div>
          <div class="v3pf-meta">
            <span class="v3pf-badge">${esc(p.type||'person')}</span>
            ${p.geo ? `<span>📍 ${esc(p.geo)}</span>` : ''}
            ${p.reward ? `<span>💰 ${esc(p.reward)} sats</span>` : ''}
            ${p.time ? `<span>${ago(p.time*1000)}</span>` : ''}
          </div>
          ${p.skills ? `<div class="v3pf-skills">${esc(p.skills)}</div>` : ''}
        </div>
        <div class="v3pf-actions" onclick="event.stopPropagation()">
          ${p.addr ? `<button class="v3pf-btn ghost" onclick="window.__v3pf.sendMsg(${jsq(p.addr)})">✉ BT</button>` : ''}
        </div>
      </div>`;
    }).join('');

    const empty = !_browseProfiles.length
      ? `<div class="v3pf-empty">No public profiles found.</div>`
      : '';

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        ${src ? `<div class="v3pf-src">${src}</div>` : '<div></div>'}
        <button class="v3pf-btn ghost" onclick="window.__v3pf.loadBrowse(true)">↻ Refresh</button>
      </div>
      <div class="v3pf-list">${cards}${empty}</div>`;
  }

  // §B2 — worker-only join (profiles_indexer.mjs); silently no-ops until the
  // indexer snapshot is reachable, same fallback posture as bc.data elsewhere.
  function _loadReputation() {
    _viewReputation = null;
    const addr = _viewProfile?.addr;
    if (!addr) return;
    bc()?.profiles?.getReputation?.(addr)?.then(rep => {
      if (_viewProfile?.addr === addr) { _viewReputation = rep; if (_tab === 'view') _renderBody(); }
    }).catch(() => {});
  }

  function _reputationBadges() {
    const r = _viewReputation;
    if (!r) return '';
    const chip = (label, n) => n ? `<span class="v3pf-badge" style="margin-right:6px">${label}: ${n}</span>` : '';
    const parts = [
      chip('📋 tasks posted', r.tasksPosted),
      chip('📨 bids sent', r.bidsSubmitted),
      chip('🤝 hired', r.tasksHired),
      chip('🌐 domains', r.domainsOwned),
      chip('🛰 host roles', r.hostRolesAnnounced),
      chip('⚡ boosted', r.boostSats ? r.boostSats + ' sats' : 0),
    ].filter(Boolean).join('');
    if (!parts) return '';
    return `<div style="margin-top:10px"><div style="font-size:10px;color:var(--c-text3);margin-bottom:4px">On-chain activity</div>${parts}</div>`;
  }

  /* ── View tab (single profile) ─────────────────────────────────────────── */
  function _renderView() {
    const p = _viewProfile;
    if (!p) return `<div class="v3pf-empty">Profile not found.</div>`;

    const avatar = p.logo
      ? (_isLogoHex(p.logo) ? _logoImgTag(p.logo, 56) : `<img src="${esc(p.logo)}" onerror="this.style.display='none'" alt="" style="width:56px;height:56px;object-fit:cover"/>`)
      : (p.type === 'business' ? '🏢' : p.type === 'agent' ? '🤖' : '👤');

    const kv = (k, v) => v ? `<div class="v3pf-kv-row"><span class="v3pf-kv-key">${k}</span><span class="v3pf-kv-val">${esc(v)}</span></div>` : '';

    const entityUrl = p.txid
      ? `${location.origin || 'https://1bitclaw.com'}/e/${p.txid}`
      : '';
    const profileUrl = `${location.origin || 'https://1bitclaw.com'}/profile/${p.pfId || p.addr || ''}`;

    return `<div class="v3pf-view">
      <button class="v3pf-btn ghost" onclick="window.__v3pf.backFromView()" style="margin-bottom:14px">← Back</button>
      <div class="v3pf-view-head">
        <div class="v3pf-view-avatar">${avatar}</div>
        <div>
          <div class="v3pf-view-name">${esc(p.name || '(unnamed)')}</div>
          <div class="v3pf-meta" style="margin-top:4px">
            <span class="v3pf-badge">${esc(p.type||'person')}</span>
            ${p.geo ? `<span>📍 ${esc(p.geo)}</span>` : ''}
            ${p.reward ? `<span class="v3pf-badge orange">💰 ${esc(p.reward)} sats</span>` : ''}
          </div>
        </div>
      </div>

      ${p.desc ? `<div style="font-size:13px;color:var(--c-text2);line-height:1.5;margin-bottom:12px">${esc(p.desc)}</div>` : ''}

      <div class="v3pf-kv">
        ${kv('Skills', p.skills)}
        ${kv('Interests', p.interests)}
        ${kv('Address', p.addr)}
        ${kv('TTL', p.ttl ? p.ttl + ' hrs' : '')}
        ${kv('TX', p.txid)}
      </div>
      ${_reputationBadges()}

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">
        ${p.addr ? `<button class="v3pf-btn pri" onclick="window.__v3pf.sendMsg(${jsq(p.addr)})">✉ Send Message</button>` : ''}
        ${p.txid ? `<button class="v3pf-btn ghost" onclick="window.open(${jsq('https://whatsonchain.com/tx/' + (p.txid))},'_blank','noopener')">↗ WoC</button>` : ''}
        <button class="v3pf-btn ghost" id="v3pf-copy-link" onclick="window.__v3pf.copyProfileLink()">🔗 Copy Link</button>
      </div>
      <div id="v3pf-copy-status" style="font-size:11px;color:var(--c-green);margin-top:6px;height:16px"></div>
      <div style="display:none" id="v3pf-link-data" data-entity="${esc(entityUrl)}" data-profile="${esc(profileUrl)}"></div>
    </div>`;
  }

  /* ── Event handlers ─────────────────────────────────────────────────────── */
  function _bindEvents() {
    if (document.getElementById('v3pf-logo-canvas')) {
      _initLogoEditor();
      _updateLogoPreview();
    }
  }

  function _updateLogoPreview() {
    const prev = document.getElementById('v3pf-logo-preview');
    if (!prev) return;
    if (_logoMode === 'url') {
      const url = document.getElementById('v3pf-logo-url')?.value?.trim();
      prev.innerHTML = url ? `<img src="${esc(url)}" style="width:44px;height:44px;object-fit:cover;border-radius:6px" onerror="this.style.display='none'"/>` : '👤';
    } else {
      const canvas = document.getElementById('v3pf-logo-canvas');
      if (canvas) {
        try { prev.innerHTML = `<img src="${canvas.toDataURL()}" style="width:44px;height:44px;image-rendering:pixelated;border-radius:6px"/>`; }
        catch { prev.innerHTML = '👤'; }
      }
    }
  }

  /* ── Public API (window.__v3pf) ─────────────────────────────────────────── */
  window.__v3pf = {
    tab(t) {
      _tab = t;
      if (t === 'browse' && !_browseProfiles.length && !_browseLoading) {
        _loadBrowse(false);
        return;
      }
      _render();
    },

    edit(pfId) {
      _editPfId  = pfId;   // null = create new, string = edit existing
      _editMode  = true;
      _logoMode  = 'draw';
      _logoColor = 0;
      _tab = 'mine';
      _renderBody();
    },

    // ── Per-profile sub-wallet panel (toggle under the card) ──────────────────
    async wallet(pfId) {
      const box = document.getElementById('v3pf-wallet-' + pfId);
      if (!box) return;
      if (box.style.display !== 'none' && box.dataset.open === '1') { box.style.display = 'none'; box.dataset.open = '0'; return; }
      box.style.display = 'block'; box.dataset.open = '1';
      const b = bc();
      if (!b?.wallet?.profileWallet) { box.innerHTML = '<div class="v3pf-empty">Sub-wallet needs a WIF wallet (not available in this mode).</div>'; return; }
      box.innerHTML = '<div class="v3pf-meta">👛 Loading sub-wallet…</div>';
      try {
        const bal = await b.wallet.profileBalance(pfId);
        box.innerHTML = `<div style="border:1px solid var(--c-border,#30363d);border-radius:8px;padding:10px;background:var(--c-bg2,#161b22)">
          <div class="v3pf-meta" style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px">
            <span>👛 <b>Profile sub-wallet</b></span>
            <span style="color:#ffd76e;font-weight:700">${bal.sats} sat <span class="v3pf-meta" style="font-weight:400">(${esc(bal.utxos)} utxo)</span></span>
          </div>
          <div class="v3pf-meta" style="margin:4px 0 8px;word-break:break-all"><code style="font-size:11px">${esc(bal.address)}</code></div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <input id="v3pf-w-amt-${esc(pfId)}" type="number" placeholder="sats" min="546" style="width:90px;background:var(--c-bg3,#0b1117);border:1px solid var(--c-border,#30363d);color:inherit;padding:4px 6px;border-radius:4px;font-size:12px">
            <button class="v3pf-btn pri" onclick="window.__v3pf.fundWallet(${jsq(pfId)})">⬇ Fund from master</button>
            <button class="v3pf-btn sec" onclick="window.__v3pf.withdrawWallet(${jsq(pfId)})">⬆ Withdraw to master</button>
            <span id="v3pf-w-status-${esc(pfId)}" class="v3pf-meta"></span>
          </div>
          <div class="v3pf-meta" style="font-size:11px;margin-top:6px;color:var(--c-text3,#8b949e)">Isolated balance for this profile (HD child of your master key). Poker can route stakes through it.</div>
        </div>`;
      } catch (e) { box.innerHTML = `<div class="v3pf-empty">Sub-wallet error: ${esc(e.message || String(e))}</div>`; }
    },
    async fundWallet(pfId) {
      const st = document.getElementById('v3pf-w-status-' + pfId);
      const amt = parseInt(document.getElementById('v3pf-w-amt-' + pfId)?.value || '0');
      if (!amt || amt < 546) { if (st) st.textContent = '✗ min 546 sat'; return; }
      if (st) st.textContent = '⏳ funding…';
      try { const txid = await bc().wallet.fundProfile(pfId, amt); if (st) st.innerHTML = `<span style="color:#3fb950">✓ ${txid.slice(0,12)}…</span>`; setTimeout(() => window.__v3pf.refreshWallet(pfId), 1500); }
      catch (e) { if (st) st.innerHTML = `<span style="color:#f85149">✗ ${esc(e.message||String(e))}</span>`; }
    },
    async withdrawWallet(pfId) {
      const st = document.getElementById('v3pf-w-status-' + pfId);
      const v = document.getElementById('v3pf-w-amt-' + pfId)?.value;
      const amt = v ? parseInt(v) : null;
      if (st) st.textContent = '⏳ withdrawing…';
      try { const txid = await bc().wallet.withdrawProfile(pfId, amt); if (st) st.innerHTML = `<span style="color:#3fb950">✓ ${txid.slice(0,12)}…</span>`; setTimeout(() => window.__v3pf.refreshWallet(pfId), 1500); }
      catch (e) { if (st) st.innerHTML = `<span style="color:#f85149">✗ ${esc(e.message||String(e))}</span>`; }
    },
    refreshWallet(pfId) { const box = document.getElementById('v3pf-wallet-' + pfId); if (box) { box.dataset.open = '0'; window.__v3pf.wallet(pfId); } },

    setLogoMode(mode) {
      _logoMode = mode;
      const urlWrap = document.getElementById('v3pf-logo-url-wrap');
      const canvas  = document.getElementById('v3pf-logo-canvas');
      if (urlWrap) urlWrap.style.display = mode === 'url' ? 'block' : 'none';
      if (canvas)  canvas.style.opacity  = mode === 'url' ? '0.35' : '1';
      document.querySelectorAll('.v3pf-mode-btn').forEach(b => b.classList.toggle('on', b.textContent.toLowerCase().includes(mode === 'draw' ? '✏' : '🔗') || b.textContent.includes(mode.slice(0,4))));
      _updateLogoPreview();
    },

    cancelEdit() {
      _editPfId = null;
      _editMode = false;
      _renderBody();
    },

    viewOwn(pfId) {
      const profiles = bc()?.profiles?.list?.() || [];
      const p = profiles.find(x => x.pfId === pfId);
      if (!p) return;
      _viewProfile = p;
      _tab = 'view';
      _ctx?.setParams?.([p.pfId || p.addr || '']);
      _loadReputation();
      _renderBody();
    },

    viewPublic(jsonStr) {
      try { _viewProfile = JSON.parse(jsonStr); } catch { return; }
      _tab = 'view';
      _ctx?.setParams?.([_viewProfile.pfId || _viewProfile.addr || '']);
      _loadReputation();
      _renderBody();
    },

    backFromView() {
      _viewProfile = null;
      _viewReputation = null;
      _tab = _browseProfiles.length ? 'browse' : 'mine';
      _ctx?.setParams?.([]);
      _renderBody();
    },

    setActive(pfId) {
      bc()?.profiles?.setActive?.(pfId);
      _renderBody();
    },

    async save() {
      const statusEl = document.getElementById('v3pf-save-status');
      const set = (msg, cls) => { if (statusEl) { statusEl.textContent = msg; statusEl.className = 'v3pf-status ' + (cls||''); } };

      // BUG #48: strip any literal `|` from every free-text field before it
      // ever reaches the record builder below — see _noPipe's comment.
      const name = _noPipe(document.getElementById('v3pf-name')?.value?.trim());
      if (!name) { set('Name is required', 'err'); return; }

      const type      = document.getElementById('v3pf-type')?.value || 'person';
      const geo       = _noPipe(document.getElementById('v3pf-geo')?.value?.trim() || '');
      const skills    = _noPipe(document.getElementById('v3pf-skills')?.value?.trim() || '');
      const interests = _noPipe(document.getElementById('v3pf-interests')?.value?.trim() || '');
      const reward    = parseInt(document.getElementById('v3pf-reward')?.value) || 0;
      const ttl       = parseInt(document.getElementById('v3pf-ttl')?.value) || 720;
      const desc = _noPipe(document.getElementById('v3pf-desc')?.value?.trim() || '');

      // Logo: pixel art (packed hex) OR URL
      let logo = '';
      if (_logoMode === 'url') {
        logo = _noPipe(document.getElementById('v3pf-logo-url')?.value?.trim() || '');
      } else {
        const canvas = document.getElementById('v3pf-logo-canvas');
        if (canvas) {
          try {
            const packed = _packLogo(canvas);
            // _packLogo always quantizes the WHOLE 256×256 canvas into a
            // fixed 1024-byte (2048 hex char) blob, even when the user
            // never touched the logo editor — an untouched/blank canvas
            // quantizes to the SAME single palette index for every pixel,
            // so every byte comes out identical (all-zero in practice).
            // Without this check, EVERY profile save (not just ones that
            // actually set a logo) embedded ~1KB of pure padding in the
            // PF| OP_RETURN — bloating the tx and wasting real fee sats on
            // every single publish/edit, logo or not. Skip it when the
            // packed bytes are uniform (nothing meaningfully drawn).
            const uniform = /^([0-9a-f]{2})\1*$/i.test(packed);
            if (!uniform) logo = packed;
          } catch {}
        }
      }

      const b = bc();
      let pfId = _editPfId;

      // Create local profile if new
      if (!pfId) {
        const p = await b?.profiles?.create?.({ name, type, geo, skills, interests, reward, ttl, desc, logo }).catch(() => null);
        if (!p) { set('Failed to create profile', 'err'); return; }
        pfId = p.pfId;
      } else {
        b?.profiles?.update?.(pfId, { name, type, geo, skills, interests, reward, ttl, desc, logo });
      }

      // BUG #47 (52-long-tour-bugs.md): ensureKeys() is what derives eciesPub
      // (core.js's _deriveProfileFields) — it must be awaited BEFORE reading the
      // profile back out, not before-and-discarded. This used to fetch `profile`
      // first and never look at it again except for a field ensureKeys itself
      // populates, so the freshly-derived eciesPub (and, latently, every other
      // ensureKeys-derived field — address/inboxAddr/gameAddrs — for anyone who
      // ever adds a second read of `profile` here) was silently thrown away.
      const updated = await b?.profiles?.ensureKeys?.(pfId).catch(() => null);
      const profile = updated || b?.profiles?.list?.().find(x => x.pfId === pfId) || {};
      // Identity anchor: PF is always published under the wallet's own root
      // address, never the derived per-profile address. Derived addresses
      // (profile.address / inboxAddr / gameAddrs.*) stay private-anchor-only
      // (mindmap, inbox, tamagotchi...) so WIF- and Yours-mode users publish
      // the same kind of identity and cross-module addr-attribution (TK/TR/DN/
      // ATP/MM_EDIT/HOST_REG) actually joins against the profile. See
      // docs/profile-redesign.md §A1. eciesPub is the one PF field that IS the
      // wallet's own root identity key (see core.js's _deriveProfileFields
      // comment) rather than a derived child key, so reading it off `profile`
      // here is consistent with that convention, not an exception to it.
      const addr = _addr();
      const eciesPub = profile.eciesPub || '';

      // PF|pfId|type|name|skills|interests|geo|reward|ttl|addr|logo|desc|eciesPub
      const record = `PF|${pfId}|${type}|${name}|${skills}|${interests}|${geo}|${reward}|${ttl}|${addr}|${logo}|${desc}|${eciesPub}`;

      const anchors = ['#PROFILES'];
      if (pfId) anchors.push('#pf_' + pfId);
      if (geo) { const ga = await b?.util?.geoAnchor?.(geo.slice(0, 4)); if (ga) anchors.push(ga); }

      try {
        await b?.outbox?.addDraft?.({
          id: 'pf_' + Date.now(),
          label: 'Publish profile: ' + name,
          record,
          anchors,
          source: 'v3-profile',
          meta: { pfId },
        });
        set('✓ Queued to outbox', 'ok');
        _editPfId = null; _editMode = false;
        setTimeout(() => { _renderBody(); }, 1200);
      } catch (e) {
        set('Error: ' + (e?.message || e), 'err');
      }
    },

    async loadBrowse(force) {
      _browseLoading = true;
      _browseSource  = '';
      if (_tab === 'browse') _renderBody();
      try {
        const data = await bc()?.data?.fetch('profiles', { force: !!force });
        _browseProfiles = _normalizeSnapshot(data);
        _browseSource = data?._source || 'chain';
      } catch {
        _browseProfiles = [];
      }
      _browseLoading = false;
      if (_tab === 'browse') _renderBody();
    },

    sendMsg(addr) {
      if (!addr) return;
      const b = bc();
      if (!b?.identity?.isConnected?.()) {
        _toast('Connect wallet first');
        _ctx?.navigate?.('wallet');
        return;
      }
      // Navigate to inbox with pre-filled address
      _ctx?.navigate?.('inbox', [addr]);
    },

    copyLink(pfId) {
      const url = `${location.origin || 'https://1bitclaw.com'}/profile/${pfId}`;
      _copyUrl(url);
    },

    copyProfileLink() {
      const dataEl = document.getElementById('v3pf-link-data');
      const url = dataEl?.dataset?.entity || dataEl?.dataset?.profile || '';
      if (!url) return;
      _copyUrl(url);
      const st = document.getElementById('v3pf-copy-status');
      if (st) { st.textContent = '✓ Copied!'; setTimeout(() => { st.textContent = ''; }, 1800); }
    },
  };

  window.__v3pf.loadBrowse = window.__v3pf.loadBrowse.bind(window.__v3pf);

  function _renderBody() {
    const body = document.getElementById('v3pf-body');
    if (!body) { _render(); return; }
    body.innerHTML = _renderTab();
    // Update tab active state
    _root?.querySelectorAll('.v3pf-tab').forEach(t => {
      t.classList.toggle('on', t.textContent.toLowerCase().includes(_tab));
    });
  }

  /* ── Deep link: open profile by pfId or address ─────────────────────────── */
  async function _handleDeepLink(ref) {
    if (!ref) return;
    // Check local profiles first
    const profiles = bc()?.profiles?.list?.() || [];
    const local = profiles.find(p => p.pfId === ref || p.address === ref || p.addr === ref);
    if (local) { _viewProfile = local; _tab = 'view'; _loadReputation(); return; }

    // Fetch from chain: address → history → find PF record
    try {
      let addr = ref;
      // If pfId format (pf_xxx) → derive anchor
      if (ref.startsWith('pf_')) {
        addr = bc()?.util?.addressFromHashtag?.('#pf_' + ref);
      }
      if (!addr) return;
      const txs = await bc()?.v2data?.fetchHistory?.(addr, { fresh: true }).catch(() => []);
      for (const { tx_hash } of (txs || []).slice(0, 10)) {
        const tx = await bc()?.v2data?.fetchTx?.(tx_hash).catch(() => null);
        for (const vout of tx?.vout || []) {
          if ((vout.value ?? vout.satoshis ?? 1) !== 0) continue;
          const asm = vout.scriptPubKey?.asm || '';
          if (!asm.includes('OP_RETURN')) continue;
          const decoded = bc()?.v2data?._decodeOpReturn?.(asm);
          if (!decoded?.startsWith('PF|')) continue;
          const p = _parsePF(decoded, tx_hash, tx?.time);
          if (p) { _viewProfile = p; _tab = 'view'; _loadReputation(); return; }
        }
      }
    } catch {}
  }

  /* ── Module entry ─────────────────────────────────────────────────────────*/
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['profile'] = {
    async mount(container, ctx) {
      _injectCSS();
      _root = container;
      _bc   = ctx?.bitclaw;
      _ctx  = ctx;
      _tab  = 'mine';
      _editPfId    = null;
      _viewProfile = null;
      _viewReputation = null;
      _browseProfiles = [];
      _browseLoading  = false;

      // Deep link: ctx.params[0] = pfId or BSV address
      const deepRef = Array.isArray(ctx?.params) ? ctx.params[0] : null;
      if (deepRef) {
        await _handleDeepLink(deepRef);
      }

      _render();

      // Auto-load browse in background so it's ready when user switches tab
      if (!deepRef) {
        setTimeout(() => {
          // Guard: module may have been unmounted before timeout fired
          if (_root && _tab !== 'browse' && window.__v3pf) window.__v3pf.loadBrowse(false);
        }, 600);
      }
    },

    unmount() {
      _root = null;
      _bc   = null;
      _ctx  = null;
      // Don't delete window.__v3pf — methods use closures and are safe no-ops when _root=null.
      // Deleting caused "Cannot read properties of undefined" on re-mount because
      // the IIFE only runs once and mount() doesn't re-create the API object.
    },

    meta: {
      title: 'Profile',
      icon: '👤',
      deepLinks: {
        base: '/profile',
        params: ['pfId | BSVaddress'],
        example: '/profile/pf_abc123',
      },
      soul: "# Profile Soul — v3-profile.js\n\n**Module:** `deploy/modules/v3-profile.js`  \n**ML manifest key:** `profile`  \n**Version:** ~39KB\n\n## Concept\n\nCreating, viewing, and editing profiles. PF record on the blockchain.\nPixel art logo editor (64×64, 2bpp).\n\n## PF Record\n\n```\nPF|pfId|type|name|skills|interests|geo6|reward|ttl|addr|logo|desc|eciesPub\n```\n\n- `logo` — 2048 hex chars (64×64 px, 2 bits per pixel, 4 colors)\n- `eciesPub` — public key for ECIES encryption (BT messages)\n- `addr` — BSV address of the profile (inbox)\n\n## Tabs: Mine / Browse / View\n\n**Mine** — your own profiles (creation, editing).  \n**Browse** — listing of all PF records from the `#PROFILES` anchor.  \n**View** — view a specific profile by pfId or addr.\n\n## Pixel Logo\n\n```js\n_packLogo(canvas)   // canvas 64×64 → 2048 hex chars\n_unpackLogo(hex, canvas, dim) // hex → canvas\nColors: 4 neon colors (palette)\n```\n\n## Deep Links\n\n```\n/v3/profile/<pfId|addr>  → View tab\n```\n*Last updated: 2026-05-30*\n",

    },
  };

  if (window.log) window.log('OK', 'v3-profile module ready');

  // ── MCP opt-in (infra/mcp/ui-capabilities.mjs) ────────────────────────────
  // Two plain literals, read out of this file by a regex — no server change is
  // needed for the assistant to type into these fields and press these buttons.
  // mcpFields maps a semantic name to a CSS selector for a real input already
  // in this module's markup; mcpActions maps a semantic name to the SAME
  // function this module's own onclick calls, so the module's own code path
  // computes the record and queues the draft, exactly as it does for a person.
  // Nothing here broadcasts: every write below ends in bc.outbox.addDraft and
  // the user still signs from the Outbox.
  window.BitClawV2Modules['profile'].mcpFields = {
    name: '#v3pf-name', desc: '#v3pf-desc', skills: '#v3pf-skills',
    interests: '#v3pf-interests', geo: '#v3pf-geo', logoUrl: '#v3pf-logo-url',
    reward: '#v3pf-reward', ttl: '#v3pf-ttl',
  };
  window.BitClawV2Modules['profile'].mcpActions = {
    tab: '__v3pf.tab', edit: '__v3pf.edit', save: '__v3pf.save',
    cancelEdit: '__v3pf.cancelEdit', setLogoMode: '__v3pf.setLogoMode',
  };
})();
