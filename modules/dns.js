/* v3-dns.js — DNS: resolve, browse, register, manage names
 *
 * DNS Rules:
 *   - Epoch (default reg period): 100 days
 *   - After expiry: 10-day Dutch auction (10 BSV → 0, then free again)
 *   - Status: AVAILABLE → OWNED → AUCTION → AVAILABLE
 *   - Anchor: XPUB.deriveChild(sha256_hi('DNS:name')).deriveChild(sha256_lo('DNS:name'))
 *   - Records: DN|REG, DN|UPD, DN|RENEW, DN|XFER, DN|SELL, DN|BUY
 *   - All writes go through bc.outbox.addDraft → works for WIF + Yours Wallet
 *
 * Data: bc.dns.resolve() → worker(15s) + blockchain scan
 * Tabs: Resolve | Browse | Mine | Register
 */
(function () {
  'use strict';

  const DNS_EPOCH_DAYS    = 100;
  const DNS_AUCTION_DAYS  = 10;
  const DNS_AUCTION_MS    = DNS_AUCTION_DAYS * 24 * 3600 * 1000;
  const DNS_MAX_PRICE     = 1_000_000_000;  // 10 BSV
  /* ⚠️ This list is the REGISTRATION dropdown; bc.dns.navigate() in core.js is
     the RESOLVER. They had already drifted before this line was touched:
     'workflow' and 'tag' were resolvable but not registrable here, i.e. a name
     pointing at either could be followed but could not be created from the UI
     that exists to create them. Adding a type means adding it in BOTH places —
     there is no shared source, and the drift is silent in the direction that
     matters (the resolver never complains about a type nobody can register).
     2026-08-05 (P2.7): 'contract' added — a human-readable name for a live
     contract instance, the last of the three bridges (taskboard↔escrow already
     shipped 2026-06-11; bc.spv already backs proof-context verification). */
  const TARGET_TYPES      = ['manifest','profile','task','board','social','agent','contract','workflow','tag','app','url','content','subscription'];
  const TARGET_ICONS      = { manifest:'📦', profile:'👤', task:'📋', board:'🗺', social:'💬', agent:'🤖', contract:'⛓', workflow:'⚙', tag:'#️⃣', app:'🏗', url:'🔗', content:'🔐', subscription:'🗓' };

  let _root=null, _bc=null, _ctx=null;
  let _tab           = 'resolve';
  let _domains       = {};   // { name: {...} } from snapshot/chain
  let _loading       = false;
  let _src           = '';
  let _resolveResult = null;
  let _resolveInput  = '';
  let _saleEscrows   = {};   // { name: [{name,buyerAddr,sellerAddr,priceSats,instanceId,ts,txid}] }
  // Register form state
  let _regName       = '';
  let _regTargetType = 'profile';
  let _regTargetRef  = '';
  let _regDays       = DNS_EPOCH_DAYS;
  // Mine tab
  let _myNames       = [];
  let _myLoading     = false;

  const bc  = () => _bc || window.__v3?.bc;
  const esc = s => String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  // A value inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone is not enough there: the browser turns
  // &#39; back into ' before it runs the code, and a name with a quote, which anybody can write to the chain, ran as code (until 2026-12-31).
  const jsq = v => esc(JSON.stringify(String(v ?? '')));
  const now = () => Math.floor(Date.now()/1000);

  // Native-popup sweep (same class as BUG #33/#36 in taskboard.js): every
  // alert()/confirm() below was a blocking native dialog, invisible to
  // browser-automation tooling and freezing the whole tab until dismissed.
  // Non-blocking DOM toast/modal, anchored inside #v3 so var(--c-*) theme
  // vars resolve (same fix as BUG #25) with a body fallback if #v3 isn't
  // mounted yet, styled to this module's own v3dns-* palette.
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('v3dns-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'v3dns-toast-box';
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
  function _confirmAsync(msg) {
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:20px;max-width:420px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:16px;line-height:1.5">${esc(msg)}</div>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="v3dns-confirm-cancel" class="v3dns-btn ghost">Cancel</button>
              <button id="v3dns-confirm-ok" class="v3dns-btn pri">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const cleanup = (val) => { overlay.remove(); resolve(val); };
        overlay.querySelector('#v3dns-confirm-ok').onclick = () => cleanup(true);
        overlay.querySelector('#v3dns-confirm-cancel').onclick = () => cleanup(false);
        overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(false); });
        const keyHandler = e => {
          if (e.key === 'Enter') { document.removeEventListener('keydown', keyHandler); cleanup(true); }
          if (e.key === 'Escape') { document.removeEventListener('keydown', keyHandler); cleanup(false); }
        };
        document.addEventListener('keydown', keyHandler);
      } catch { resolve(false); }
    });
  }

  // Patches profile-target chips once bc.profiles.resolve() completes
  // (docs/profile-redesign.md §A4/§B1).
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

  /* ── sCrypt escrow (overlay_roadmap.md #2, atomic-ish DN sale) ─────────────
   * Buyer locks priceSats in MultiSigEscrow (buyer=this wallet, seller=owner,
   * arbiters default to buyer x3 — "no-keeper" refundDeadline fallback,
   * deadline = sale.until). A DN|ESCROW breadcrumb on the domain anchor lets
   * the seller see the funded escrow and do DN|XFER. Buyer then queues an
   * SC|I confirmPayment intent (no real-spend executor yet — honesty
   * boundary, mirrors overlay_roadmap.md #1). Same adapter/lib reused from
   * the Taskboard escrow (#1).
   */
  let _scryptLibLoadPromise = null;
  function _ensureScryptLib() {
    if (window.bc_scrypt_lib) return Promise.resolve(window.bc_scrypt_lib);
    if (_scryptLibLoadPromise) return _scryptLibLoadPromise;
    _scryptLibLoadPromise = new Promise(resolve => {
      const existing = document.querySelector('script[src*="scrypt-lib.js"]');
      if (existing) {
        const t0 = Date.now();
        const poll = () => {
          if (window.bc_scrypt_lib || Date.now() - t0 > 8000) { resolve(window.bc_scrypt_lib || null); return; }
          setTimeout(poll, 100);
        };
        poll();
        return;
      }
      const s = document.createElement('script');
      s.onload = () => resolve(window.bc_scrypt_lib || null);
      s.onerror = () => resolve(null);
      // ?v=<hash10> cache-buster (window.__bcModVer, core.js) — /modules/*.js
      // is immutable-cached; a bare URL pins a year-stale scrypt-lib copy.
      Promise.resolve(window.__bcModVer?.('/modules/scrypt-lib.js') ?? '').then((ver) => {
        s.src = '/modules/scrypt-lib.js' + (ver || '');
        document.head.appendChild(s);
      });
    });
    return _scryptLibLoadPromise;
  }

  function _ensureEscrowAdapter() {
    if (window.BitClawScryptAdapters?.MultiSigEscrow) return Promise.resolve(window.BitClawScryptAdapters.MultiSigEscrow);
    return new Promise(resolve => {
      const src = '/modules/scrypt-adapters/multisigescrow-adapter.js';
      if (document.querySelector(`script[src^="${src}"]`)) {
        const t0 = Date.now();
        const poll = () => {
          if (window.BitClawScryptAdapters?.MultiSigEscrow || Date.now() - t0 > 8000) { resolve(window.BitClawScryptAdapters?.MultiSigEscrow || null); return; }
          setTimeout(poll, 100);
        };
        poll();
        return;
      }
      const s = document.createElement('script');
      s.onload = () => resolve(window.BitClawScryptAdapters?.MultiSigEscrow || null);
      s.onerror = () => resolve(null);
      // ?v=<hash10> cache-buster (window.__bcModVer, core.js) — /modules/*.js
      // is immutable-cached; a bare URL pins a year-stale adapter copy.
      Promise.resolve(window.__bcModVer?.(src) ?? '').then((ver) => {
        s.src = src + (ver || '');
        document.head.appendChild(s);
      });
    });
  }

  // Scan the domain anchor for DN|ESCROW|<name>|buyerAddr|sellerAddr|priceSats|instanceId|ts breadcrumbs
  async function _scanEscrowRecords(name) {
    const n = bc()?.dns?.normalize?.(name) || String(name||'').toLowerCase().replace(/\.bit$/,'');
    const out = [];
    try {
      const addr = await bc()?.dns?.anchor?.(n);
      if (!addr) return out;
      const history = await bc()?.v2data?.fetchHistory?.(addr, { fresh: true });
      for (const row of (history || [])) {
        const txid = row.tx_hash || row.txid;
        if (!txid) continue;
        try {
          const tx = await bc()?.v2data?.fetchTx?.(txid, { fresh: false });
          for (const vout of tx?.vout || []) {
            if ((vout.value ?? vout.satoshis ?? 1) !== 0) continue;
            const asm = vout.scriptPubKey?.asm || '';
            if (!asm.includes('OP_RETURN')) continue;
            const decoded = bc()?.v2data?._decodeOpReturn?.(asm);
            if (!decoded?.startsWith('DN|ESCROW|')) continue;
            const p = decoded.split('|');
            if ((p[2]||'').toLowerCase() !== n) continue;
            out.push({ name: n, buyerAddr: p[3]||'', sellerAddr: p[4]||'', priceSats: Number(p[5]||0), instanceId: p[6]||'', ts: Number(p[7]||0), txid });
          }
        } catch {}
      }
    } catch {}
    out.sort((a,b) => b.ts - a.ts);
    return out;
  }

  // Background-load escrow breadcrumbs for a name and re-render when done.
  function _loadSaleEscrows(name) {
    const n = (name||'').toLowerCase().replace(/\.bit$/,'');
    if (!n) return;
    _scanEscrowRecords(n).then(list => {
      _saleEscrows[n] = list;
      if (_resolveInput === n) _renderBody();
    }).catch(() => {});
  }

  function _escrowKey(name) { return 'bc_v3_dns_escrow_' + name; }
  function _escrowState(name) {
    try { return JSON.parse(localStorage.getItem(_escrowKey(name)) || 'null'); } catch { return null; }
  }
  function _saveEscrowState(name, state) {
    try { localStorage.setItem(_escrowKey(name), JSON.stringify(state)); } catch {}
  }

  /* ── CSS ────────────────────────────────────────────────────────────────── */
  function _injectCSS() {
    if (document.getElementById('v3dns-css')) return;
    const s = document.createElement('style');
    s.id = 'v3dns-css';
    s.textContent = `
#v3dns { padding:16px; max-width:720px; margin:0 auto; }
.v3dns-tabs { display:flex; border-bottom:1px solid var(--c-border,#21262d); margin-bottom:18px; }
.v3dns-tab  { padding:8px 18px; font-size:13px; cursor:pointer; border:none; background:transparent; color:var(--c-text2,#8b949e); border-bottom:2px solid transparent; }
.v3dns-tab:hover { color:var(--c-text,#e6edf3); }
.v3dns-tab.on { color:var(--c-accent,#58a6ff); border-bottom-color:var(--c-accent,#58a6ff); }

/* Resolve box */
.v3dns-search-box { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:10px; padding:20px; margin-bottom:16px; }
.v3dns-search-row { display:flex; gap:8px; }
.v3dns-inp { flex:1; background:var(--c-bg3,#0d1117); border:1px solid var(--c-border,#30363d); color:var(--c-text,#e6edf3); border-radius:7px; padding:10px 14px; font-size:14px; outline:none; font-family:inherit; }
.v3dns-inp:focus { border-color:var(--c-accent,#58a6ff); }
.v3dns-btn { padding:8px 18px; border-radius:7px; font-size:13px; font-weight:700; cursor:pointer; border:none; }
.v3dns-btn.pri  { background:var(--c-accent,#58a6ff); color:#000; }
.v3dns-btn.sec  { background:var(--c-bg3,#0d1117); color:var(--c-text,#e6edf3); border:1px solid var(--c-border,#30363d); }
.v3dns-btn.ghost { background:transparent; color:var(--c-text2,#8b949e); border:1px solid var(--c-border2,#21262d); }
.v3dns-hint { font-size:11px; color:var(--c-text3,#6b7280); margin-top:8px; }

/* Result card */
.v3dns-result { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:10px; padding:16px 18px; margin-top:12px; }
.v3dns-result.found  { border-color:var(--c-green,#22c55e); }
.v3dns-result.not-found { border-color:var(--c-red,#ef4444); }
.v3dns-result-name { font-size:20px; font-weight:800; color:var(--c-text,#e6edf3); margin-bottom:8px; }
.v3dns-result-name .tld { color:var(--c-accent,#58a6ff); }
.v3dns-kv { display:flex; flex-direction:column; gap:6px; margin:10px 0; font-size:12px; }
.v3dns-kv-row { display:flex; gap:8px; }
.v3dns-kv-key { color:var(--c-text3,#6b7280); min-width:80px; flex-shrink:0; }
.v3dns-kv-val { color:var(--c-text2,#8b949e); word-break:break-all; font-family:monospace; }
.v3dns-actions { display:flex; gap:8px; margin-top:12px; flex-wrap:wrap; }

/* Domain list */
.v3dns-list { display:flex; flex-direction:column; gap:8px; }
.v3dns-domain-card { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:8px; padding:12px 14px; display:flex; align-items:center; gap:10px; cursor:pointer; transition:border-color .15s; }
.v3dns-domain-card:hover { border-color:var(--c-accent,#58a6ff); }
.v3dns-domain-name { font-size:14px; font-weight:700; color:var(--c-text,#e6edf3); flex:1; }
.v3dns-domain-target { font-size:11px; color:var(--c-text3,#6b7280); font-family:monospace; }
.v3dns-badge { background:rgba(88,166,255,.12); color:var(--c-accent,#58a6ff); border-radius:99px; padding:2px 8px; font-size:10px; font-weight:700; }
.v3dns-badge.exp { background:rgba(239,68,68,.12); color:var(--c-red,#ef4444); }
.v3dns-empty { color:var(--c-text3,#6b7280); font-size:13px; padding:24px 0; text-align:center; }
.v3dns-src { font-size:10px; color:var(--c-text3,#6b7280); display:flex; gap:4px; align-items:center; margin-bottom:10px; }
.v3dns-dot { width:6px; height:6px; border-radius:50%; background:var(--c-green,#22c55e); }
.v3dns-dot.chain { background:var(--c-orange,#f59e0b); }

/* Register / Mine form */
.v3dns-form { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:10px; padding:18px; max-width:520px; }
.v3dns-field { display:flex; flex-direction:column; gap:5px; margin-bottom:12px; }
.v3dns-label { font-size:12px; font-weight:600; color:var(--c-text2,#8b949e); }
.v3dns-finp { background:var(--c-bg3,#0d1117); border:1px solid var(--c-border,#30363d); color:var(--c-text,#e6edf3); border-radius:7px; padding:8px 12px; font-size:13px; outline:none; font-family:inherit; width:100%; box-sizing:border-box; }
.v3dns-finp:focus { border-color:var(--c-accent,#58a6ff); }
.v3dns-sel  { background:var(--c-bg3,#0d1117); border:1px solid var(--c-border,#30363d); color:var(--c-text,#e6edf3); border-radius:7px; padding:8px 12px; font-size:13px; outline:none; width:100%; box-sizing:border-box; }
.v3dns-fhint { font-size:10px; color:var(--c-text3,#6b7280); margin-top:2px; }
.v3dns-status { font-size:12px; margin-top:6px; }
.v3dns-status.ok  { color:var(--c-green,#22c55e); }
.v3dns-status.err { color:var(--c-red,#ef4444); }
.v3dns-avail { color:var(--c-green,#22c55e); font-size:11px; font-weight:600; }
.v3dns-taken { color:var(--c-red,#ef4444); font-size:11px; font-weight:600; }
.v3dns-auction { color:var(--c-orange,#f59e0b); font-size:11px; font-weight:600; }
.v3dns-mine-card { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:9px; padding:13px 15px; margin-bottom:8px; }
.v3dns-mine-head { display:flex; align-items:center; gap:8px; margin-bottom:6px; }
.v3dns-mine-name { font-size:14px; font-weight:700; color:var(--c-text,#e6edf3); }
.v3dns-mine-actions { display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; }
.v3dns-wallet-note { background:rgba(88,166,255,.08); border:1px solid rgba(88,166,255,.2); border-radius:8px; padding:10px 14px; font-size:12px; color:var(--c-text2,#8b949e); margin-bottom:14px; }
.v3dns-btn.warn { background:var(--c-orange,#f59e0b); color:#000; }
.v3dns-inline-form { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:8px; padding:14px; margin-top:10px; }
`;

    document.head.appendChild(s);
  }

  /* ── Normalize DNS snapshot ─────────────────────────────────────────────── */
  function _applySnapshot(data) {
    if (!data) return;
    // Worker format: { domains: { "alice": { txid, target, name, expiresAt, ... } } }
    if (data.domains && typeof data.domains === 'object') {
      Object.entries(data.domains).forEach(([name, rec]) => {
        if (name && rec && typeof rec === 'object') {
          _domains[name.toLowerCase()] = { ...rec, name };
        }
      });
      _src = 'worker';
    }
    // Chain fallback: spaces with raw records
    if (Array.isArray(data.spaces)) {
      data.spaces.forEach(s => {
        const p = String(s.raw||'').split('|');
        if (p[0] === 'DNS' || p[0] === 'DNAME') {
          const name = (p[1]||'').toLowerCase();
          if (name) _domains[name] = { name, txid:s.txid, target:p[2]||'', expiresAt:Number(p[3])||0, ts:s.time||0, _source:'chain' };
        }
      });
      _src = 'chain';
    }
  }

  /* ── Render ─────────────────────────────────────────────────────────────── */
  function _render() {
    if (!_root) return;
    const addr = bc()?.wallet?.getAddress?.();
    _root.innerHTML = `<div id="v3dns">
      <div class="v3dns-tabs">
        <button class="v3dns-tab ${_tab==='resolve' ?'on':''}" onclick="window.__v3dns.tab('resolve')">🔍 Resolve</button>
        <button class="v3dns-tab ${_tab==='browse'  ?'on':''}" onclick="window.__v3dns.tab('browse')">🌐 Browse</button>
        <button class="v3dns-tab ${_tab==='mine'    ?'on':''}" onclick="window.__v3dns.tab('mine')">👤 Mine</button>
        <button class="v3dns-tab ${_tab==='register'?'on':''}" onclick="window.__v3dns.tab('register')">+ Register</button>
      </div>
      <div id="v3dns-body">${_renderTab()}</div>
    </div>`;
  }

  function _renderTab() {
    if (_tab === 'resolve')  return _renderResolve();
    if (_tab === 'browse')   return _renderBrowse();
    if (_tab === 'mine')     return _renderMine();
    if (_tab === 'register') return _renderRegister();
    return '';
  }

  /* ── Expiry helpers ─────────────────────────────────────────────────────── */
  function _fmtExpiry(expiresAtSec) {
    if (!expiresAtSec) return '';
    const ms = expiresAtSec * 1000;
    const diff = ms - Date.now();
    const days = Math.floor(Math.abs(diff) / 86400000);
    if (diff > 0) return `exp. in ${days}d (${new Date(ms).toLocaleDateString()})`;
    const auctionLeft = Math.max(0, DNS_AUCTION_MS + diff);
    if (auctionLeft > 0) {
      const adays = Math.floor(auctionLeft / 86400000);
      const priceSats = Math.floor(DNS_MAX_PRICE * (auctionLeft / DNS_AUCTION_MS));
      return `auction: ${adays}d left, ${(priceSats/1e8).toFixed(3)} BSV`;
    }
    return `expired ${days}d ago — available`;
  }

  function _auctionPrice(expiresAtSec) {
    const diff = expiresAtSec * 1000 - Date.now();
    if (diff >= 0) return 0;
    const aLeft = DNS_AUCTION_MS + diff;
    if (aLeft <= 0) return 0;
    return Math.floor(DNS_MAX_PRICE * (aLeft / DNS_AUCTION_MS));
  }

  function _expiryWarn(expiresAtSec) {
    if (!expiresAtSec) return '';
    const days = Math.floor((expiresAtSec * 1000 - Date.now()) / 86400000);
    if (days < 0) return '<span style="color:var(--c-red)">⚠ expired</span>';
    if (days <= 7)  return `<span style="color:var(--c-red)">⚠ ${days}d left!</span>`;
    if (days <= 14) return `<span style="color:var(--c-orange)">⏰ ${days}d left</span>`;
    return '';
  }

  function _statusBadge(rec) {
    if (!rec) return '';
    const nowMs = Date.now();
    const exp = (rec.expiresAt || 0) * 1000;
    if (!rec.owner && !rec.targetRef && rec.status !== 'OWNED') return '<span class="v3dns-avail">✓ available</span>';
    if (rec.status === 'AUCTION') return '<span class="v3dns-auction">⏳ auction</span>';
    if (rec.status === 'OWNED' || exp > nowMs) {
      const days = Math.floor((exp - nowMs) / 86400000);
      return `<span class="v3dns-badge">${days}d left</span>`;
    }
    return '<span class="v3dns-taken">⚠ expired</span>';
  }

  // A name tied to the certificate of an app belongs to whoever holds that NFT (core.js _foldDN): it is sold and given away only with it.
  const _boundLine = d => d?.bound && /^[0-9a-f]{64}_\d{1,4}$/.test(d.bound.origin) ? `<div style="font-size:11px;color:var(--c-text2);margin-top:4px">Goes with the app: whoever holds <a href="/nft/i/${esc(d.bound.origin)}">its certificate</a> owns this name.</div>` : '';

  /* ── Mine tab ────────────────────────────────────────────────────────────── */
  function _renderMine() {
    const addr = bc()?.wallet?.getAddress?.();
    if (!addr) return `<div class="v3dns-empty">Connect wallet to see your DNS names.</div>`;
    if (_myLoading) return `<div class="v3dns-empty">Scanning your names… (blockchain query)</div>`;

    const myDomains = Object.values(_domains).filter(d => d.owner === addr || d.ownerAddr === addr);

    const cards = myDomains.map(d => {
      const n = d.name || '';
      const tType = d.targetType || '';
      const tRef = d.targetRef || d.target || '';
      const icon = TARGET_ICONS[tType] || '🔗';
      return `<div class="v3dns-mine-card">
        <div class="v3dns-mine-head">
          <span class="v3dns-mine-name">${esc(n)}<span style="color:var(--c-accent)">.bit</span></span>
          ${_statusBadge(d)}
          ${d.confirmed === false ? '<span class="v3dns-badge" style="background:rgba(245,158,11,.15);color:var(--c-orange)">0-conf</span>' : ''}
        </div>
        ${tType ? `<div style="font-size:11px;color:var(--c-text2)">${icon} ${esc(tType)}${tRef?' → '+_targetRefHtml(tType, tRef):''}</div>` : ''}
        ${d.expiresAt ? `<div style="font-size:10px;color:var(--c-text3);margin-top:3px">${_fmtExpiry(d.expiresAt)}</div>` : ''}
        ${_boundLine(d)}
        <div class="v3dns-mine-actions">
          <button class="v3dns-btn sec" style="font-size:11px;padding:4px 10px" onclick="window.__v3dns.editTarget(${jsq(n)})">✏ Update Target</button>
          <button class="v3dns-btn sec" style="font-size:11px;padding:4px 10px" onclick="window.__v3dns.renewName(${jsq(n)})">⟳ Renew</button>
          ${d.bound ? '' : `<button class="v3dns-btn sec" style="font-size:11px;padding:4px 10px" onclick="window.__v3dns.showSellFormMine(${jsq(n)})">💸 Sell</button>
          <button class="v3dns-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3dns.showXferFormMine(${jsq(n)})">↗ Xfer</button>`}
          <button class="v3dns-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3dns.copyDnsLink(${jsq(n)})">🔗 Link</button>
          <button class="v3dns-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3dns.resolve(${jsq(n)});window.__v3dns.tab('resolve')">🔍 View</button>
        </div>
      </div>`;
    }).join('');

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <span style="font-size:12px;color:var(--c-text3)">${myDomains.length} name${myDomains.length!==1?'s':''}</span>
        <div style="display:flex;gap:8px">
          <button class="v3dns-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3dns.scanMyNames()">↻ Scan Blockchain</button>
          <button class="v3dns-btn sec" style="font-size:11px;padding:4px 10px" onclick="window.__v3dns.tab('register')">+ Register New</button>
        </div>
      </div>
      ${cards || '<div class="v3dns-empty">No names found for your address.<br><small>Click "Scan Blockchain" to query the chain.</small></div>'}`;
  }

  /* ── Register tab ────────────────────────────────────────────────────────── */
  function _renderRegister() {
    const addr  = bc()?.wallet?.getAddress?.();
    const wMode = bc()?.wallet?.mode || 'wif';

    const walletNote = addr
      ? `<div class="v3dns-wallet-note">
          ${wMode === 'yours'
            ? '🔑 <b>Yours Wallet</b> — the transaction will be sent to Outbox for signing via Yours Wallet'
            : '🔑 <b>WIF Wallet</b> — the transaction will be added to Outbox and signed automatically'}
        </div>`
      : `<div class="v3dns-wallet-note" style="border-color:rgba(239,68,68,.3);color:var(--c-red)">
          ⚠ Connect wallet to register DNS names.
          <button class="v3dns-btn sec" style="margin-left:10px;font-size:11px;padding:3px 8px" onclick="__v3.nav('wallet')">Connect →</button>
        </div>`;

    const typeOptions = TARGET_TYPES.map(t =>
      `<option value="${t}"${_regTargetType===t?' selected':''}>${TARGET_ICONS[t]||''} ${t}</option>`
    ).join('');

    const refPlaceholder = {
      manifest: '64-hex ML manifest txid', profile: 'pf_abc123 or BSV address',
      task: '64-hex TK txid', board: 'mm_boardId', social: '64-hex GP txid',
      agent: '64-hex AG txid', app: 'appId', url: 'https://...',
      // P2.7: both forms resolve — see bc.dns.navigate's 'contract' branch.
      contract: 'SealedAuction/<instance txid>  — or just the txid',
      workflow: '64-hex MM_WF publish txid', tag: 'tag name (no #)',
      content: 'mm_boardId or content ref', subscription: 'subscription ref',
    }[_regTargetType] || 'reference';
    // Per-type note where the bare placeholder isn't enough to get it right.
    const refHint = {
      contract: 'Points at a live contract instance. <code>Name/txid</code> opens that contract\'s view directly; a bare txid is resolved through /e/ (one chain read) — both land in the same place.',
      workflow: 'The published workflow\'s txid — opens its read-only process proof, no wallet needed.',
      tag: 'Gives a tag a root-level pretty URL: /d/&lt;name&gt; → the discover tag view.',
    }[_regTargetType] || 'What this name points to';

    return `
      ${walletNote}
      <div class="v3dns-form">
        <div style="font-size:15px;font-weight:700;margin-bottom:14px;color:var(--c-text)">Register DNS Name</div>

        <div class="v3dns-field">
          <label class="v3dns-label">Name</label>
          <div style="display:flex;align-items:center;gap:8px">
            <input id="v3dns-reg-name" class="v3dns-finp" placeholder="mike"
              value="${esc(_regName)}" oninput="window.__v3dns.checkName(this.value)"
              style="max-width:200px"/>
            <span style="color:var(--c-accent);font-size:13px">.bit</span>
            <span id="v3dns-name-status" style="font-size:11px"></span>
          </div>
          <div class="v3dns-fhint">3–30 chars, lowercase, no spaces. 100-day default registration.</div>
        </div>

        <div class="v3dns-field">
          <label class="v3dns-label">Target Type</label>
          <select id="v3dns-reg-type" class="v3dns-sel" onchange="window.__v3dns.setRegType(this.value)">${typeOptions}</select>
        </div>

        <div class="v3dns-field">
          <label class="v3dns-label">Target Reference</label>
          <input id="v3dns-reg-ref" class="v3dns-finp" placeholder="${esc(refPlaceholder)}"
            value="${esc(_regTargetRef)}"/>
          <div class="v3dns-fhint">${refHint}</div>
        </div>

        <div class="v3dns-field">
          <label class="v3dns-label">Registration Period (days)</label>
          <input id="v3dns-reg-days" class="v3dns-finp" type="number" min="1" max="3650"
            value="${_regDays}" style="max-width:120px"/>
          <div class="v3dns-fhint">Default: 100 days. After expiry: 10-day Dutch auction (10 BSV → 0)</div>
        </div>

        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <button class="v3dns-btn pri" onclick="window.__v3dns.submitRegister()"${!addr?' disabled':''}>
            📤 Add to Outbox
          </button>
          <div id="v3dns-reg-status" class="v3dns-status"></div>
        </div>

        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--c-border);font-size:11px;color:var(--c-text3)">
          <b>Anchors broadcast:</b><br>
          • domain anchor (XPUB sha256-two-level) — source of truth<br>
          • #DNS — global feed for discover
        </div>
      </div>

      <div style="margin-top:16px;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:8px;padding:14px;font-size:12px;color:var(--c-text2)">
        <b>📋 DNS Lifecycle</b>
        <div style="margin-top:8px;display:flex;flex-direction:column;gap:4px;">
          <div>🟢 <b>AVAILABLE</b> — name is free, registration is free</div>
          <div>🔵 <b>OWNED</b> — registered, <code>expiresAt</code> is in the future</div>
          <div>🟡 <b>AUCTION</b> — expired, 10-day auction: price 10 BSV → 0 BSV</div>
          <div>🟢 <b>AVAILABLE</b> — free again after the auction</div>
        </div>
        <div style="margin-top:8px;color:var(--c-text3)">
          Target update: DN|UPD (0-conf, visible in the indexer in ~45s)<br>
          Renewal: DN|RENEW — extends expiresAt
        </div>
      </div>`;
  }

  /* ── Resolve tab ─────────────────────────────────────────────────────────── */
  function _renderResolve() {
    const resultHtml = _resolveResult ? _renderResult(_resolveResult) : '';
    return `
      <div class="v3dns-search-box">
        <div style="font-size:12px;font-weight:600;color:var(--c-text2);margin-bottom:10px">Resolve a name to an app or address</div>
        <div class="v3dns-search-row">
          <input id="v3dns-inp" class="v3dns-inp" placeholder="alice" value="${esc(_resolveInput)}"
            onkeydown="if(event.key==='Enter')window.__v3dns.resolve()"/>
          <span style="display:flex;align-items:center;padding:0 8px;font-size:13px;color:var(--c-text3)">.bit</span>
          <button class="v3dns-btn pri" onclick="window.__v3dns.resolve()">Resolve →</button>
        </div>
        <div class="v3dns-hint">BitClaw names are stored on BSV blockchain. Examples: alice, myapp, shop</div>
      </div>
      ${resultHtml}`;
  }

  // docs/profile-redesign.md §B1 — DN targetType==='profile' already routes to
  // the profile module (bc.dns.navigate/bc.util deep-link handling); this is
  // just the display side: /d/mike should show the *name*, not a bare pfId/
  // addr. targetRef for `profile` is either a raw BSV address (post-§A1, PF
  // now publishes under the wallet addr, so this is the common case going
  // forward) or a local `pf_xxx` id (older records / no on-chain lookup path
  // for those without a chain scan bc.profiles doesn't expose generically) —
  // only the address form can be resolved here without adding a new scan.
  const _BSV_ADDR_RE = /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/;
  function _targetRefHtml(tType, tRef) {
    if (tType === 'profile' && _BSV_ADDR_RE.test(tRef)) {
      return bc()?.profiles?.chipHtml?.(tRef, { size: 16 }) || esc(tRef);
    }
    return esc(tRef.slice(0, 60)) + (tRef.length > 60 ? '…' : '');
  }

  function _renderResult(rec) {
    if (rec?.status === 'UNKNOWN') return `<div class="v3dns-result not-found"><div style="font-size:16px;color:var(--c-text2)">Not checked</div>
        <div style="font-size:13px;color:var(--c-text3);margin-top:6px">It could not be found out whose name <b>${esc(_resolveInput)}.bit</b> is, or whether it is free. Try again in a minute.</div></div>`;
    if (!rec || rec._notFound || rec.status === 'AVAILABLE') {
      return `<div class="v3dns-result not-found">
        <div style="font-size:16px;color:var(--c-text2)">Available</div>
        <div style="font-size:13px;color:var(--c-text3);margin-top:6px"><b>${esc(_resolveInput)}.bit</b> is not registered.</div>
      </div>`;
    }

    const tType  = rec.targetType || '';
    const tRef   = rec.targetRef  || rec.target || '';
    const expired = rec.expiresAt && rec.expiresAt < now();
    const confirmed = rec.confirmed !== false;
    const src    = rec._source || '';
    const myAddr = bc()?.wallet?.getAddress?.() || '';
    const isMine = !!(myAddr && (rec.owner === myAddr || rec.ownerAddr === myAddr));

    const statusBadge = expired ? '<span class="v3dns-badge exp">expired</span>'
                      : !confirmed ? '<span class="v3dns-badge" style="background:rgba(245,158,11,.15);color:var(--c-orange)">0-conf</span>'
                      : rec.status === 'ACTIVE' ? '<span class="v3dns-badge">active</span>' : '';

    const srcLabel = src === 'chain'  ? '⛓ blockchain'
                   : src === 'worker' ? '⚡ worker index' : '';

    const typeIcon = TARGET_ICONS[tType] || '🔗';

    // Open button label by type
    const openLabel = { manifest:'▶ Open App', profile:'👤 View Profile', task:'📋 View Task',
                        board:'🗺 Open Board', social:'💬 View Post', agent:'🤖 View Agent',
                        app:'📦 Open App', url:'↗ Open URL', contact:'👥 Add Contact' }[tType] || '▶ Open';

    const canOpen = tRef && !expired;
    const isContent = tType === 'content' || tType === 'subscription';
    const openBtn = canOpen && !isContent
      ? `<button class="v3dns-btn pri" onclick="window.__v3dns.openTarget(${jsq(JSON.stringify(rec))})">
           ${typeIcon} ${openLabel}
         </button>`
      : canOpen && isContent
      ? `<button class="v3dns-btn pri" onclick="window.__v3dns.openContentAccess(${jsq(tRef)},${jsq(rec.name||_resolveInput)})">
           🔐 Access Content (WS key delivery)
         </button>`
      : '';

    return `<div class="v3dns-result found">
      <div class="v3dns-result-name">${esc(rec.name || _resolveInput)}<span class="tld">.bit</span> ${statusBadge}</div>
      ${srcLabel ? `<div style="font-size:10px;color:var(--c-text3);margin-bottom:8px">${srcLabel}</div>` : ''}
      <div class="v3dns-kv">
        ${tType ? `<div class="v3dns-kv-row"><span class="v3dns-kv-key">Type</span><span class="v3dns-kv-val">${typeIcon} ${esc(tType)}</span></div>` : ''}
        ${tRef  ? `<div class="v3dns-kv-row"><span class="v3dns-kv-key">Target</span><span class="v3dns-kv-val">${_targetRefHtml(tType, tRef)}</span></div>` : ''}
        ${rec.owner ? `<div class="v3dns-kv-row"><span class="v3dns-kv-key">Owner</span><span class="v3dns-kv-val" style="font-family:monospace">${esc(rec.owner)}</span></div>` : ''}
        ${rec.expiresAt ? `<div class="v3dns-kv-row"><span class="v3dns-kv-key">Expires</span><span class="v3dns-kv-val">${new Date(rec.expiresAt*1000).toLocaleDateString()}</span></div>` : ''}
        ${rec.txid ? `<div class="v3dns-kv-row"><span class="v3dns-kv-key">TX</span><span class="v3dns-kv-val" style="font-family:monospace">${esc(rec.txid.slice(0,20))}…</span></div>` : ''}
      </div>
      ${_boundLine(rec)}
      <div class="v3dns-actions">
        ${openBtn}
        ${rec.status === 'AUCTION' ? (() => {
          const price = _auctionPrice(rec.expiresAt);
          return `<button class="v3dns-btn warn" style="background:var(--c-orange);color:#000"
            onclick="window.__v3dns.buyAuction(${jsq(JSON.stringify(rec))})">
            ⚡ Buy Auction ${price > 0 ? (price/1e8).toFixed(3)+' BSV' : 'FREE'}
          </button>`;
        })() : ''}
        ${rec.sale && rec.sale.priceSats > 0 && !isMine && !expired && rec.status !== 'AUCTION'
          ? `<button class="v3dns-btn warn" style="background:var(--c-orange);color:#000"
              onclick="window.__v3dns.buyViaEscrow(${jsq(rec.name||_resolveInput)})">
              🔒 Buy via Escrow ${(rec.sale.priceSats/1e8).toFixed(4)} BSV
            </button>`
          : ''}
        ${isMine && !expired && !rec.bound ? `<button class="v3dns-btn sec" onclick="window.__v3dns.showSellForm(${jsq(rec.name||_resolveInput)})">💸 Sell</button>` : ''}
        ${isMine && !rec.bound ? `<button class="v3dns-btn sec" onclick="window.__v3dns.showXferForm(${jsq(rec.name||_resolveInput)})">↗ Transfer</button>` : ''}
        <button class="v3dns-btn ghost" onclick="window.__v3dns.copyDnsLink(${jsq(rec.name||_resolveInput)})">🔗 Copy Link</button>
        ${rec.txid ? `<button class="v3dns-btn ghost" onclick="window.open(${jsq('https://whatsonchain.com/tx/' + (rec.txid))},'_blank','noopener')">↗ WoC</button>` : ''}
      </div>
      ${_renderEscrowStatus(rec, myAddr, isMine)}
      <div id="v3dns-inline-form"></div>
    </div>`;
  }

  // Escrow status box — shown to seller (funded escrow waiting for XFER) and
  // buyer (own escrow, with confirmPayment release once owner === buyer).
  function _renderEscrowStatus(rec, myAddr, isMine) {
    const n = (rec.name || _resolveInput || '').toLowerCase();
    const escrows = _saleEscrows[n] || [];
    if (!escrows.length) return '';
    // Most recent escrow funded by anyone for this name
    const e = escrows[0];
    const iAmBuyer = myAddr && e.buyerAddr === myAddr;
    const iAmSeller = isMine || (myAddr && e.sellerAddr === myAddr);
    if (!iAmBuyer && !iAmSeller) return '';
    const released = !!_escrowState(n)?.released;
    return `<div class="v3dns-divider" style="margin:12px 0;border-top:1px solid var(--c-border,#30363d)"></div>
      <div style="font-size:12px;color:var(--c-text2)">
        🔒 <b>Escrow funded</b>: ${(e.priceSats/1e8).toFixed(4)} BSV by
        <span style="font-family:monospace">${esc(e.buyerAddr.slice(0,10))}…</span>
        for <span style="font-family:monospace">${esc(e.sellerAddr.slice(0,10))}…</span>
        (instance ${esc(e.instanceId.slice(0,10))}…)
      </div>
      <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
        ${iAmSeller && rec.owner === e.sellerAddr
          ? `<button class="v3dns-btn sec" onclick="window.__v3dns.releaseEscrow(${jsq(n)})">↗ Transfer to buyer to release escrow</button>`
          : ''}
        ${iAmBuyer && rec.owner === e.buyerAddr && !released
          ? `<button class="v3dns-btn pri" onclick="window.__v3dns.confirmEscrowPayment(${jsq(n)})">✅ Confirm Payment (release escrow)</button>`
          : ''}
        ${iAmBuyer && rec.owner === e.buyerAddr && released
          ? `<span class="v3dns-badge" style="background:rgba(34,197,94,.15);color:var(--c-green)">✓ confirmPayment intent queued</span>`
          : ''}
      </div>`;
  }

  // openTarget: deserialise JSON and call bc.dns.navigate
  window.__v3dns_openTarget = function(jsonStr) {
    try {
      const state = JSON.parse(jsonStr);
      window.__v3dns?.openTarget?.(state);
    } catch {}
  };

  // ── Content / Subscription access flow ───────────────────────────────────
  // WS-based key delivery: pay → WS CONTENT_REQUEST → receive CONTENT_KEY
  let _contentWs = null;

  function openContentAccess(contentId, contentName) {
    const el = document.getElementById('v3dns-inline-form');
    if (!el) return;
    const b = bc();
    const addr = b?.wallet?.getAddress?.();
    const wMode = b?.wallet?.mode || 'wif';
    if (!addr) { el.innerHTML = '<div class="v3dns-wallet-note" style="border-color:rgba(239,68,68,.3);color:var(--c-red)">⚠ Connect wallet to subscribe.</div>'; return; }

    el.innerHTML = `<div class="v3dns-inline-form" style="border-color:rgba(34,197,94,.3)">
      <div style="font-size:13px;font-weight:700;margin-bottom:10px;color:var(--c-text)">🔐 Subscribe to ${esc(contentName||contentId)}</div>
      <div id="v3dns-content-status" style="font-size:12px;color:var(--c-text2);margin-bottom:10px">
        Checking access…
      </div>
      <div id="v3dns-content-actions" style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="v3dns-btn pri" onclick="window.__v3dns.initiateContentAccess(${jsq(contentId)})">
          💳 Subscribe via Outbox
        </button>
        <button class="v3dns-btn ghost" onclick="document.getElementById('v3dns-inline-form').innerHTML=''">✕</button>
      </div>
      <div style="margin-top:8px;font-size:10px;color:var(--c-text3)">
        ${wMode === 'yours' ? '🔑 Yours Wallet → sign in the extension → the key arrives via WS' : '🔑 WIF → auto-sign → the key arrives via WS (< 1s)'}
      </div>
    </div>`;

    // Try to restore existing access from EK_GRANT scan
    _checkExistingAccess(contentId);
  }

  async function _checkExistingAccess(contentId) {
    const b = bc();
    const wif = b?.wallet?.getWif?.();
    if (!wif) return;
    // Scan for EK_GRANT with content:read scope
    try {
      const addr = b?.wallet?.getAddress?.();
      const txs = await b?.v2data?.fetchHistory?.(addr, { fresh: false });
      for (const { tx_hash } of (txs||[]).slice(0,30)) {
        const tx = await b?.v2data?.fetchTx?.(tx_hash).catch(()=>null);
        for (const vout of tx?.vout||[]) {
          const asm = vout?.scriptPubKey?.asm||'';
          if (!asm.includes('OP_RETURN')) continue;
          const d = b?.v2data?._decodeOpReturn?.(asm);
          if (!d?.startsWith('EK_GRANT|')) continue;
          const p = d.split('|');
          if (p[1] === contentId && p[2] === 'content:read' && p[3] === addr) {
            const expiresAt = Number(p[4]||0);
            const wrappedKey = p[6]||'';
            if (expiresAt > Math.floor(Date.now()/1000) && wrappedKey) {
              const st = document.getElementById('v3dns-content-status');
              if (st) st.innerHTML = `<span style="color:var(--c-green)">✅ Active subscription until ${new Date(expiresAt*1000).toLocaleDateString()} — decrypting…</span>`;
              // Recover the AES master key from the on-chain grant and show the content.
              await _decryptAndShowContent(contentId, wrappedKey, expiresAt);
              return;
            }
          }
        }
      }
    } catch {}
    const st = document.getElementById('v3dns-content-status');
    if (st) st.innerHTML = 'No active subscription found. Subscribe to get access.';
  }

  async function initiateContentAccess(contentId) {
    const b = bc();
    const addr = b?.wallet?.getAddress?.();
    if (!addr) return;
    const st = s => { const el=document.getElementById('v3dns-content-status'); if(el){el.innerHTML=s;} };
    st('Preparing subscription...');

    // 1. Get content descriptor from DNS/chain
    const contentState = await b?.dns?.resolve?.(contentId).catch(()=>null);
    if (!contentState || !contentState.targetRef) { st('❌ Content descriptor not found'); return; }

    // 2. Buyer's ECIES public key. Use the unified P-256 paidContent keypair so the
    //    advertised pubkey and our unwrap (below) are the SAME derivation — the profile
    //    eciesPub is a different (secp256k1, BT-inbox) key and would never unwrap here.
    const wif = b?.wallet?.getWif?.();
    let eciesPub = '';
    if (wif && b?.paidContent?.deriveEciesPub) {
      eciesPub = await b.paidContent.deriveEciesPub(wif).catch(() => '');
    }
    if (!eciesPub) eciesPub = b?.profiles?.getActive?.()?.eciesPub || '';

    // 3. Queue CONTENT_SUB intent
    const subRecord = `CONTENT_SUB|${contentId}|${addr}|${eciesPub}|30|${Math.floor(Date.now()/1000)}`;
    const contentAnchor = b?.util?.addressFromHashtag?.('#content:' + contentId);
    await b?.outbox?.addDraft?.({
      id: 'content_sub_' + Date.now().toString(36),
      label: `Subscribe to content: ${contentId}`,
      record: subRecord,
      anchors: [contentAnchor].filter(Boolean),
      source: 'v3-dns',
      meta: { contentId, action: 'subscribe' },
    });

    // 4. Open WS to content worker for instant key delivery
    st('💳 Subscription queued → Outbox. After payment, key delivered via WS...');
    _openContentWs(contentId, addr, eciesPub);
  }

  function _openContentWs(contentId, buyerAddr, buyerEciesPub) {
    // Endpoint via bc.net named-service layer (Network panel: services → content);
    // old shells without getServiceUrl keep the hardcoded default.
    const CONTENT_WS = _bc?.net?.getServiceUrl?.('content') || 'wss://tg-ws.1bitclaw.com';
    if (_contentWs && _contentWs.readyState < 2) _contentWs.close();

    try {
      const ws = new WebSocket(`${CONTENT_WS}/?role=content-client&addr=${encodeURIComponent(buyerAddr)}`);
      _contentWs = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'CONTENT_REQUEST', contentId, buyerAddr, buyerEciesPub, requestId: 'req_' + Date.now().toString(36) }));
      };

      ws.onmessage = (evt) => {
        let msg; try { msg = JSON.parse(evt.data); } catch { return; }

        if (msg.type === 'CONTENT_KEY') {
          const st = s => { const el=document.getElementById('v3dns-content-status'); if(el){el.innerHTML=s;} };
          st(`<span style="color:var(--c-green)">🔑 Key received via WS! Decrypting content…</span>`);
          // wrappedKey → ECIES decrypt with buyer's WIF privkey → AES master key
          _decryptAndShowContent(msg.contentId, msg.wrappedKey, msg.expiresAt);
        }

        if (msg.type === 'CONTENT_PENDING') {
          const st = s => { const el=document.getElementById('v3dns-content-status'); if(el){el.innerHTML=s;} };
          st(`⏳ Waiting for payment (${msg.priceSats} sats to ${(msg.paymentAddr||'').slice(0,16)}…). Worker is watching 0-conf.`);
        }
      };

      ws.onerror = () => {};
      ws.onclose = () => { _contentWs = null; };
    } catch (e) { console.warn('Content WS error:', e.message); }
  }

  // wrappedKey may arrive two ways: raw "eph|iv|ct" (UMS CONTENT_KEY push) or
  // UTF-8 hex of that string (EK_GRANT on-chain field). Normalise to the raw form.
  function _normalizeWrapped(w) {
    const s = String(w || '');
    if (s.includes('|')) return s;                       // already raw eph|iv|ct
    const clean = s.replace(/[^0-9a-f]/gi, '');
    if (clean && clean.length % 2 === 0) {
      try {
        const dec = new TextDecoder().decode(new Uint8Array(clean.match(/../g).map(x => parseInt(x, 16))));
        if (dec.includes('|')) return dec;
      } catch {}
    }
    return s;
  }

  // AES-GCM decrypt content in the project-standard "ivBase64:ciphertextBase64"
  // form using a base64 raw AES-256 key (the payload the master key wraps).
  async function _aesDecryptContent(encText, masterKeyB64) {
    const [ivB64, ctB64] = String(encText || '').split(':');
    if (!ivB64 || !ctB64) throw new Error('encrypted content is not in ivB64:ctB64 form');
    const rawKey = Uint8Array.from(atob(masterKeyB64), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['decrypt']);
    const iv = Uint8Array.from(atob(ivB64), c => c.charCodeAt(0));
    const ct = Uint8Array.from(atob(ctB64), c => c.charCodeAt(0));
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct));
  }

  // Recover the AES master key from a wrapped grant via the unified paidContent
  // ECIES (P-256, same derivation as deriveEciesPub above). Returns the base64
  // master key on success, '' on failure. Caches it for cross-session reuse.
  async function _recoverContentKey(contentId, wrapped) {
    const b = bc();
    const wif = b?.wallet?.getWif?.();
    if (!wif || !b?.paidContent?.unwrapKey) return '';
    try {
      const masterKeyB64 = await b.paidContent.unwrapKey(_normalizeWrapped(wrapped), wif);
      if (masterKeyB64) b?.store?.set?.('bc_v3_dns_contentkey_' + contentId, masterKeyB64);
      return masterKeyB64 || '';
    } catch { return ''; }
  }

  async function _decryptAndShowContent(contentId, wrappedKey, expiresAt) {
    const st = s => { const el=document.getElementById('v3dns-content-status'); if(el){el.innerHTML=s;} };
    // 1. ECIES unwrap → AES master key (real crypto, cached).
    const masterKeyB64 = await _recoverContentKey(contentId, wrappedKey);
    if (!masterKeyB64) {
      st(`<span style="color:var(--c-amber,#b45309)">⚠ Key delivered but could not be unwrapped with this wallet. Ensure you're in WIF mode with the subscribing wallet.</span>`);
      return;
    }
    const until = expiresAt ? ` until ${new Date(expiresAt*1000).toLocaleDateString()}` : '';
    // 2. Fetch the on-chain encrypted content payload referenced by the descriptor and
    //    AES-decrypt it. If the content payload isn't published yet, the key is still
    //    recovered + cached so it decrypts as soon as the content lands.
    try {
      const desc = await bc()?.dns?.resolve?.(contentId).catch(() => null);
      const encText = await _fetchContentPayload(desc?.targetRef || contentId);
      if (encText) {
        const plain = await _aesDecryptContent(encText, masterKeyB64);
        _renderDecryptedContent(contentId, plain, until);
        return;
      }
    } catch (e) { /* fall through to key-recovered state */ }
    st(`<span style="color:var(--c-green)">🔑 Access granted${until} — master key recovered &amp; cached.</span><br>
      <small style="color:var(--c-text3)">Encrypted content payload not found on-chain yet; it will decrypt automatically once published.</small>`);
  }

  // Fetch encrypted content bytes for a descriptor ref. Content is published as a
  // CN| OP_RETURN record (CN|id|ownerAddr|priceSats|periodDays|contentHash|paymentAddr|masterKeyHex|encText|ts);
  // returns the encrypted "ivB64:ctB64" body, or '' if no payload is on-chain.
  async function _fetchContentPayload(ref) {
    const b = bc();
    if (!ref || !/^[0-9a-f]{64}$/i.test(ref)) return '';
    try {
      const tx = await b?.v2data?.fetchTx?.(ref).catch(() => null);
      for (const vout of tx?.vout || []) {
        const asm = vout?.scriptPubKey?.asm || '';
        if (!asm.includes('OP_RETURN')) continue;
        const d = b?.v2data?._decodeOpReturn?.(asm) || '';
        if (d.startsWith('CN|')) {
          const parts = d.split('|');
          const enc = parts[8] || '';
          if (enc.includes(':')) return enc;
        }
      }
    } catch {}
    return '';
  }

  function _renderDecryptedContent(contentId, plain, until) {
    const el = document.getElementById('v3dns-inline-form');
    if (!el) return;
    el.innerHTML = `<div class="v3dns-inline-form" style="border-color:rgba(34,197,94,.3)">
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;color:var(--c-text)">🔓 ${esc(contentId)}${until?`<span style="font-weight:400;font-size:11px;color:var(--c-text3)"> — access${esc(until)}</span>`:''}</div>
      <div style="white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.55;color:var(--c-text);max-height:60vh;overflow:auto;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:6px;padding:10px">${esc(plain)}</div>
    </div>`;
  }

  /* ── Browse tab ──────────────────────────────────────────────────────────── */
  function _renderBrowse() {
    const srcDot = _src==='worker'
      ? '<span class="v3dns-dot"></span> worker'
      : _src==='chain' ? '<span class="v3dns-dot chain"></span> chain' : '';

    if (_loading) return `<div class="v3dns-empty">Loading DNS index… (up to 15s)</div>`;

    const domains = Object.values(_domains).sort((a,b) => (b.ts||0)-(a.ts||0));

    const cards = domains.map(rec => {
      const expired = rec.expiresAt && rec.expiresAt < now();
      const isTxid  = /^[0-9a-f]{64}$/i.test(rec.target||'');
      return `<div class="v3dns-domain-card" onclick="window.__v3dns.openRecord(${jsq(rec.name||'')})">
        <div style="font-size:18px">${isTxid?'📦':'🔗'}</div>
        <div style="flex:1;min-width:0">
          <div class="v3dns-domain-name">${esc(rec.name||'?')}<span style="color:var(--c-accent)">.bit</span>
            ${expired?'<span class="v3dns-badge exp" style="margin-left:6px">exp</span>':''}
          </div>
          <div class="v3dns-domain-target">${esc((rec.target||'').slice(0,40))}${(rec.target||'').length>40?'…':''}</div>
        </div>
        ${isTxid&&!expired?`<button class="v3dns-btn sec" style="font-size:11px;padding:4px 10px" onclick="event.stopPropagation();window.__v3dns.openApp(${jsq(rec.target)})">Open →</button>`:''}
      </div>`;
    }).join('');

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <div class="v3dns-src">${srcDot} ${domains.length} domains</div>
        <button class="v3dns-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3dns.loadBrowse(true)">↻ Refresh</button>
      </div>
      <div class="v3dns-list">${cards||'<div class="v3dns-empty">No DNS records found.</div>'}</div>`;
  }

  /* ── API ─────────────────────────────────────────────────────────────────── */
  // BUG #9 fix (same class as taskboard.js's BUG #26, and social.js's __v3so):
  // this used to be `window.__v3dns = {...}` directly, a top-level statement
  // that only runs ONCE on first script load. unmount() (below) does
  // `delete window.__v3dns` on every navigation away, so after the first DNS
  // visit-and-leave every onclick="window.__v3dns.xxx()" handler in the
  // whole module silently threw "Cannot read properties of undefined"
  // forever after, with no visible error. Fixed the same way taskboard.js's
  // mount() does it: this object is now a plain const, and mount() below
  // does `window.__v3dns = _v3dnsApi;` as its first line, so the namespace
  // is live again on every mount.
  /**
   * Validate + normalise a register/update submission.
   *
   * Extracted from submitRegister() (2026-09-12, MCP write-path) so the form
   * path and the assistant path (mcpBuildDraft, bottom of this file) enforce
   * the SAME rules — a name that the form refuses must not become queueable
   * just because it arrived from a tool call. Returns { error } rather than
   * throwing, so the form can render it as status text.
   *
   * Note what this deliberately does NOT do: compose the DN| record. That
   * lives in core.js's bc.dns.register/update, which also derives the domain
   * anchor — both paths go through it, so there is no second record builder.
   */
  function _dnsValidateReg({ name, type, ref, days } = {}) {
    const n = String(name || '').trim().toLowerCase().replace(/\.bit$/, '');
    const t = String(type || 'profile');
    const r = String(ref || '').trim();
    const d = parseInt(days) || DNS_EPOCH_DAYS;
    if (!n)                     return { error: 'Enter a name' };
    if (!/^[a-z0-9-]+$/.test(n)) return { error: 'Only a-z, 0-9, hyphens' };
    if (!r)                     return { error: 'Enter a target reference' };
    const myAddr = bc()?.wallet?.getAddress?.();
    if (!myAddr)                return { error: 'Connect wallet first' };
    return { name: n, type: t, ref: r, days: d, myAddr };
  }

  // Whose the name is now, asked on the chain: a record for somebody else's name would cost a fee and change nothing. → true: mine, false: free
  async function _isMine(name, myAddr) {
    const s = await bc()?.dns?.resolve?.(name, { force: true });
    if (s?.status === 'UNKNOWN') throw new Error('It could not be checked whether the name is free. Try again in a minute.');
    if (s?.status === 'ACTIVE' && s.owner !== myAddr) throw new Error('This name belongs to somebody else.');
    return s?.status === 'ACTIVE';
  }

  const _v3dnsApi = {
    tab(t) {
      _tab = t;
      if (t==='browse' && !Object.keys(_domains).length && !_loading) { this.loadBrowse(false); return; }
      _renderBody();
    },

    async resolve(nameOverride) {
      const inp = nameOverride || (document.getElementById('v3dns-inp')?.value||'').trim().toLowerCase().replace(/\.bit$/,'');
      _resolveInput = inp;
      if (!inp) return;

      _ctx?.setParams?.([inp]);
      _loading = true; _resolveResult = null; _renderBody();

      // bc.dns.resolve: worker(15s) → blockchain scan — always queries chain
      const b = bc();
      let result = null;
      if (b?.dns?.resolve) {
        result = await b.dns.resolve(inp, { force: true }).catch(() => null) || { status: 'UNKNOWN', name: inp };   // not an answer is not "free"
      } else {
        // Fallback: use bc.data only (old behaviour)
        try {
          const data = await b?.data?.fetch('dns', { force: true });
          _applySnapshot(data);
          const rec = _domains[inp];
          result = rec ? { ...rec, status: rec.expiresAt ? 'ACTIVE' : 'AVAILABLE', _source: 'worker' }
                       : { status: 'AVAILABLE', name: inp, targetType: '', targetRef: '' };
        } catch {}
      }

      _loading = false;
      _resolveResult = result || { _notFound: true, status: 'AVAILABLE', name: inp };
      // Also populate browse cache
      if (result && result.status !== 'AVAILABLE' && result.status !== 'UNKNOWN') _domains[inp] = { ...result, name: inp, target: result.targetRef };
      _renderBody();
      _loadSaleEscrows(inp);
    },

    openRecord(name) {
      _resolveInput = name.toLowerCase().replace(/\.bit$/,'');
      const rec = _domains[_resolveInput];
      if (rec) {
        _resolveResult = { ...rec, status: rec.status === 'AUCTION' ? 'AUCTION' : rec.expiresAt ? 'ACTIVE' : 'AVAILABLE', name: _resolveInput, targetRef: rec.targetRef || rec.target };
        _tab = 'resolve'; _renderBody();
        _loadSaleEscrows(_resolveInput);
      } else {
        _tab = 'resolve'; _renderBody();
        // Trigger full resolve (worker + chain)
        setTimeout(() => window.__v3dns?.resolve?.(_resolveInput), 100);
      }
    },

    openApp(txid) {
      if (!txid) return;
      window.open(`/liquid_fast?tx=${encodeURIComponent(txid)}`, '_blank', 'noopener,noreferrer');
    },

    // Open by targetType — uses bc.dns.navigate
    openTarget(stateOrJson) {
      const state = typeof stateOrJson === 'string' ? (() => { try { return JSON.parse(stateOrJson); } catch { return null; } })() : stateOrJson;
      if (!state) return;
      const b = bc();
      if (!b?.dns?.navigate) {
        const ref = state.targetRef || '';
        if (/^[0-9a-f]{64}$/i.test(ref)) this.openApp(ref);
        else if (ref.startsWith('http')) window.open(ref, '_blank', 'noopener');
        return;
      }
      const navigated = b.dns.navigate(state, _ctx);
      if (!navigated && state.targetRef) {
        const ref = state.targetRef;
        if (/^[0-9a-f]{64}$/i.test(ref)) this.openApp(ref);
        else if (ref.startsWith('http')) window.open(ref, '_blank', 'noopener');
      }
    },

    copyTarget(val) {
      try { navigator.clipboard?.writeText?.(val) || document.execCommand('copy',false,val); } catch{}
      _toast('Copied: ' + val.slice(0,40)+(val.length>40?'…':''));
    },

    // Copy 1bitclaw.com/d/<name> to clipboard
    copyDnsLink(name) {
      const n = (name||_resolveInput||'').replace(/\.bit$/,'');
      const url = `${location.origin || 'https://1bitclaw.com'}/d/${n}`;
      try { navigator.clipboard?.writeText?.(url) || document.execCommand('copy', false, url); } catch {}
      // Brief visual feedback
      const btn = _root?.querySelector('[onclick*="copyDnsLink"]');
      if (btn) { const orig=btn.textContent; btn.textContent='✓ Copied!'; setTimeout(()=>{btn.textContent=orig;},1500); }
    },

    // Show SELL inline form
    showSellForm(name) {
      const el = document.getElementById('v3dns-inline-form');
      if (!el) return;
      el.innerHTML = `<div class="v3dns-inline-form">
        <div style="font-size:13px;font-weight:700;margin-bottom:10px;color:var(--c-text)">💸 List ${esc(name)}.bit for Sale</div>
        <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
          <div>
            <label class="v3dns-label">Price (sats)</label>
            <input id="v3dns-sell-price" class="v3dns-finp" type="number" min="1" placeholder="1000000" style="width:140px"/>
          </div>
          <div>
            <label class="v3dns-label">Listing valid (days)</label>
            <input id="v3dns-sell-days" class="v3dns-finp" type="number" value="30" style="width:80px"/>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <button class="v3dns-btn pri" onclick="window.__v3dns.submitSell(${jsq(name)})">📤 List → Outbox</button>
            <button class="v3dns-btn ghost" onclick="document.getElementById('v3dns-inline-form').innerHTML=''">✕</button>
            <div id="v3dns-sell-status" class="v3dns-status"></div>
          </div>
        </div>
        <div class="v3dns-fhint" style="margin-top:8px">Publishes DN|SELL to the blockchain. The buyer contacts you → you do the XFER after payment.</div>
      </div>`;
    },

    async submitSell(name) {
      const st = s=>{const el=document.getElementById('v3dns-sell-status');if(el){el.textContent=s;el.className='v3dns-status '+(s.startsWith('✓')?'ok':'err');}};
      const price = parseInt(document.getElementById('v3dns-sell-price')?.value)||0;
      const days  = parseInt(document.getElementById('v3dns-sell-days')?.value)||30;
      if (!price) { st('Enter a price'); return; }
      st('Adding…');
      try {
        await bc()?.dns?.sell?.(name, price, days);
        st('✓ Queued → Outbox');
        // BUG FIX (2026-07-22, live-tested): unguarded — throws "Cannot set
        // properties of null" if the user navigates away (e.g. to Outbox to
        // broadcast the just-queued draft, the obvious next step) within the
        // 2s delay, since #v3dns-inline-form no longer exists on whatever
        // tab/module they've since navigated to. Broadcast itself already
        // succeeded by this point — this only cleared stale UI — so the fix
        // is just a null-check, no behavior change on the happy path.
        setTimeout(()=>{ const el=document.getElementById('v3dns-inline-form'); if (el) el.innerHTML=''; }, 2000);
      } catch(e) { st('Error: '+(e?.message||e)); }
    },

    // Show XFER inline form
    showXferForm(name) {
      const el = document.getElementById('v3dns-inline-form');
      if (!el) return;
      el.innerHTML = `<div class="v3dns-inline-form">
        <div style="font-size:13px;font-weight:700;margin-bottom:10px;color:var(--c-text)">↗ Transfer ${esc(name)}.bit</div>
        <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
          <div style="flex:1;min-width:200px">
            <label class="v3dns-label">Recipient BSV address</label>
            <input id="v3dns-xfer-addr" class="v3dns-finp" placeholder="1Abc..."/>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <button class="v3dns-btn pri" onclick="window.__v3dns.submitXfer(${jsq(name)})">📤 Transfer → Outbox</button>
            <button class="v3dns-btn ghost" onclick="document.getElementById('v3dns-inline-form').innerHTML=''">✕</button>
            <div id="v3dns-xfer-status" class="v3dns-status"></div>
          </div>
        </div>
        <div class="v3dns-fhint" style="margin-top:8px">Publishes DN|XFER. The new owner receives the name immediately. Irreversible.</div>
      </div>`;
    },

    async submitXfer(name) {
      const st = s=>{const el=document.getElementById('v3dns-xfer-status');if(el){el.textContent=s;el.className='v3dns-status '+(s.startsWith('✓')?'ok':'err');}};
      const toAddr = (document.getElementById('v3dns-xfer-addr')?.value||'').trim();
      if (!toAddr || !/^1[A-Za-z0-9]{25,34}$/.test(toAddr)) { st('Invalid BSV address'); return; }
      if (!(await _confirmAsync(`Transfer ${name}.bit to ${toAddr.slice(0,16)}…?\nThis is irreversible.`))) return;
      st('Adding…');
      try {
        await bc()?.dns?.transfer?.(name, toAddr);
        st('✓ Transfer queued → Outbox');
        // BUG FIX (2026-07-22): same null-deref class as submitSell above.
        setTimeout(()=>{ const el=document.getElementById('v3dns-inline-form'); if (el) el.innerHTML=''; _renderBody(); }, 2000);
      } catch(e) { st('Error: '+(e?.message||e)); }
    },

    // Mine tab versions — navigate to Resolve then show form.
    // BUG FIX (2026-07-22, live-tested): resolve() is a real async chain
    // scan (worker + blockchain fallback, easily >800ms — confirmed live at
    // ~6s under normal load) but this used to fire it without awaiting and
    // guess a flat 800ms setTimeout before opening the form. showSellForm/
    // showXferForm do `document.getElementById('v3dns-inline-form')` and
    // silently `return` if that container isn't in the DOM yet (only
    // rendered once resolve()'s result view mounts) — so clicking "💸 Sell"/
    // "↗ Xfer" from Mine was a silent dead click whenever the scan took
    // longer than 800ms, with zero error feedback to the user. Fixed by
    // actually awaiting resolve() before opening the form — no more guessing.
    async showSellFormMine(name) { this.tab('resolve'); await this.resolve(name); this.showSellForm(name); },
    async showXferFormMine(name) { this.tab('resolve'); await this.resolve(name); this.showXferForm(name); },

    // overlay_roadmap.md #2 — buyer locks priceSats in a MultiSigEscrow
    // (buyer=this wallet, seller=current owner, arbiters default to buyer x3
    // — "no-keeper" refundDeadline fallback). Publishes a DN|ESCROW breadcrumb
    // on the domain anchor so the seller can see the funded escrow and
    // transfer the name to release it.
    async buyViaEscrow(name) {
      const n = (name || _resolveInput || '').toLowerCase().replace(/\.bit$/, '');
      const rec = _resolveResult;
      if (!rec || !rec.sale || !rec.sale.priceSats) { _toast('No active sale listing for ' + n + '.bit'); return; }
      const buyerAddr = bc()?.wallet?.getAddress?.();
      if (!buyerAddr) { _toast('Connect wallet'); return; }
      const sellerAddr = rec.sale.ownerAddr || rec.owner;
      const priceSats = rec.sale.priceSats;
      if (_escrowState(n)) { _toast('An escrow for ' + n + '.bit already exists in this browser.'); return; }
      if (!(await _confirmAsync(`Lock ${(priceSats/1e8).toFixed(4)} BSV in escrow for ${n}.bit?\nSeller: ${sellerAddr}\nThe seller must transfer the name to you to release the funds.`))) return;

      const lib = await _ensureScryptLib();
      if (!lib) { _toast('Failed to load scrypt-lib'); return; }
      if (lib.init) lib.init(bc());
      const adapter = await _ensureEscrowAdapter();
      if (!adapter) { _toast('Failed to load MultiSigEscrow adapter'); return; }

      const buyerPkh  = lib.addrToPkh ? lib.addrToPkh(buyerAddr) : lib.getWalletContext().pkh;
      const sellerPkh = lib.addrToPkh ? lib.addrToPkh(sellerAddr) : null;
      if (!sellerPkh) { _toast('Could not derive seller pkh (addrToPkh missing)'); return; }

      const myPub = lib.getWalletContext().pubkey;
      if (!myPub) { _toast('No pubkey available for arbiters'); return; }
      const arbiters = [myPub, myPub, myPub];

      let deadline = rec.sale.until || 0;
      if (!deadline) {
        try {
          const info = await bc()?.v2data?.wocGet?.('/chain/info');
          deadline = (info?.blocks || 0) + 1000;
        } catch {}
        if (!deadline) deadline = 1000000;
      }

      const ctorArgs = { buyerAddr: buyerPkh, sellerAddr: sellerPkh, arbiters, deadline };
      let lockingScript;
      try {
        lockingScript = adapter.createLockingScript({}, ctorArgs);
      } catch (e) { _toast('Failed to build locking script: ' + (e?.message || e)); return; }

      let fundingTxid = '', fundingVout = 0;
      try {
        const utxos = await bc()?.bsv?.fetchUtxos?.(buyerAddr);
        const funding = (utxos || []).sort((a, b) => Number(b.satoshis||0) - Number(a.satoshis||0))[0];
        if (funding) { fundingTxid = funding.txid || ''; fundingVout = funding.vout || 0; }
      } catch {}

      let dnsAnchorAddr = null;
      try { dnsAnchorAddr = await bc()?.dns?.anchor?.(n); } catch {}

      const index = lib.buildDeployIndex({
        adapter, contractName: 'MultiSigEscrow', ownerPkh: buyerPkh,
        initState: ctorArgs, lockingScriptHex: lockingScript,
        boardId: '', nodeId: '', fundingTxid, fundingVout,
      });

      const id = 'scd_' + Date.now().toString(36);
      const ts = Math.floor(Date.now() / 1000);
      const baseAnchors = Array.from(new Set([...index.anchors, '#DNS', ...(dnsAnchorAddr ? [dnsAnchorAddr] : [])]));
      const draft = {
        id, type: 'scrypt_deploy',
        label: `Escrow for ${n}.bit purchase`,
        record: index.record,
        anchors: baseAnchors,
        contract: 'MultiSigEscrow',
        initState: ctorArgs,
        lockingScriptHex: lockingScript,
        satoshis: priceSats, sats: priceSats,
        source: 'v3-dns',
        meta: { contractName:'MultiSigEscrow', templateId: index.templateId, instanceId: index.instanceId,
                stateHash: index.stateHash, contractVout: 0, protocol: 'SC|D|1', dnsName: n, sellerAddr, buyerAddr },
      };
      await bc()?.outbox?.addDraft?.(draft);
      _saveEscrowState(n, { instanceId: index.instanceId, draftId: id, sellerAddr, buyerAddr, priceSats, deadline, ts });

      // DN|ESCROW breadcrumb so the seller can discover the funded escrow.
      const breadcrumb = `DN|ESCROW|${n}|${buyerAddr}|${sellerAddr}|${priceSats}|${index.instanceId}|${ts}`;
      await bc()?.outbox?.addDraft?.({
        id: 'dnesc_' + Date.now().toString(36),
        label: `Escrow notice for ${n}.bit`,
        record: breadcrumb,
        anchors: Array.from(new Set([...(dnsAnchorAddr ? [dnsAnchorAddr] : []), '#DNS'])),
        source: 'v3-dns', meta: { dnsName: n, instanceId: index.instanceId },
      });

      _saleEscrows[n] = [{ name: n, buyerAddr, sellerAddr, priceSats, instanceId: index.instanceId, ts, txid: '' }, ...(_saleEscrows[n] || [])];
      _renderBody();
      _toast(`MultiSigEscrow deploy queued → Outbox (${priceSats} sats).\nBroadcast both drafts from Outbox.\nThe seller will see the funded escrow (DN|ESCROW) and can transfer ${n}.bit to your address (${buyerAddr}) to release it.`);
    },

    // Seller side: pre-fills the Transfer form with the buyer's address from
    // the funded escrow, so transferring the name doubles as releasing escrow.
    releaseEscrow(name) {
      const n = (name || '').toLowerCase().replace(/\.bit$/, '');
      const e = (_saleEscrows[n] || [])[0];
      this.showXferForm(n);
      if (e?.buyerAddr) {
        setTimeout(() => {
          const inp = document.getElementById('v3dns-xfer-addr');
          if (inp) inp.value = e.buyerAddr;
        }, 50);
      }
    },

    // Buyer side: once the name has transferred to the buyer, queue an SC|I
    // confirmPayment intent breadcrumb (no real-spend executor for
    // MultiSigEscrow.confirmPayment yet — honesty boundary, mirrors
    // v3-taskboard.js acceptTask()).
    async confirmEscrowPayment(name) {
      const n = (name || '').toLowerCase().replace(/\.bit$/, '');
      const e = (_saleEscrows[n] || [])[0];
      const st = _escrowState(n);
      if (!e || !st) { _toast('No escrow found for ' + n + '.bit'); return; }

      const lib = await _ensureScryptLib();
      if (lib?.init) lib.init(bc());
      const adapter = await _ensureEscrowAdapter();
      if (!lib || !adapter) { _toast('Failed to load scrypt-lib/adapter'); return; }

      let instanceTxid = '';
      try { instanceTxid = bc()?.txHistory?.list?.()?.find?.(x => x.id === st.draftId)?.txid || ''; } catch {}

      const callIndex = lib.buildCallIndex({
        adapter, contractName: 'MultiSigEscrow', method: 'confirmPayment',
        actorPkh: lib.addrToPkh ? lib.addrToPkh(bc()?.wallet?.getAddress?.()) : '',
        instanceTxid, params: {}, recordKind: 'I',
      });
      const cid = 'sci_' + Date.now().toString(36);
      await bc()?.outbox?.addDraft?.({
        id: cid, label: `Escrow confirmPayment intent: ${n}.bit`,
        record: callIndex.record,
        anchors: Array.from(new Set([...callIndex.anchors, '#DNS'])),
        source: 'v3-dns', meta: { dnsName: n, instanceTxid, ...st },
      });
      _saveEscrowState(n, { ...st, released: true });
      _renderBody();
      _toast('confirmPayment intent queued → Outbox (SC|I breadcrumb).');
    },

    // Content access
    openContentAccess,
    initiateContentAccess,

    // Buy name during AUCTION period
    async buyAuction(stateJson) {
      const state = typeof stateJson==='string'?JSON.parse(stateJson):stateJson;
      if (!state) return;
      const price = _auctionPrice(state.expiresAt);
      const el = document.getElementById('v3dns-inline-form');
      if (!el) return;
      el.innerHTML = `<div class="v3dns-inline-form" style="border-color:var(--c-orange)">
        <div style="font-size:13px;font-weight:700;margin-bottom:10px;color:var(--c-orange)">
          ⚡ Buy ${esc(state.name)}.bit at Auction — ${price>0?(price/1e8).toFixed(3)+' BSV':'FREE'}
        </div>
        <div style="font-size:12px;color:var(--c-text2);margin-bottom:12px">
          ${price>0?`Pay <b>${price/1e8} BSV</b> to previous owner <code>${esc((state.owner||'').slice(0,20))}…</code><br>Then register the name to yourself.`:'Name expired for free — just register it.'}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="v3dns-btn warn" onclick="window.__v3dns.confirmBuyAuction(${jsq(JSON.stringify({state, price}))})">
            ⚡ Confirm Buy → Outbox
          </button>
          <button class="v3dns-btn ghost" onclick="document.getElementById('v3dns-inline-form').innerHTML=''">✕</button>
        </div>
        <div id="v3dns-buy-status" class="v3dns-status" style="margin-top:6px"></div>
      </div>`;
    },

    async confirmBuyAuction(jsonStr) {
      const st = s=>{const el=document.getElementById('v3dns-buy-status');if(el){el.textContent=s;el.className='v3dns-status '+(s.startsWith('✓')?'ok':'err');}};
      const {state, price} = JSON.parse(jsonStr);
      st('Adding to Outbox…');
      try {
        await bc()?.dns?.buyAuction?.(state.name, state.targetType||'profile', state.targetRef||'', 100, state.owner, price);
        st('✓ Queued → Outbox');
        setTimeout(()=>{document.getElementById('v3dns-inline-form').innerHTML=''; _renderBody();}, 2000);
      } catch(e) { st('Error: '+(e?.message||e)); }
    },

    async loadBrowse(force) {
      _loading = true; _renderBody();
      try {
        const data = await bc()?.data?.fetch('dns', { force: !!force });
        _applySnapshot(data);
      } catch {}
      _loading = false;
      _renderBody();
    },

    // Register form helpers
    setRegType(type) { _regTargetType = type; _renderBody(); },

    async checkName(val) {
      _regName = (val||'').toLowerCase().trim().replace(/\.bit$/,'');
      const el = document.getElementById('v3dns-name-status');
      if (!el || !_regName) return;
      if (_regName.length < 1 || _regName.length > 30 || !/^[a-z0-9-]+$/.test(_regName)) {
        el.innerHTML = '<span class="v3dns-taken">invalid</span>'; return;
      }
      el.textContent = '…';
      try {
        const res = await bc()?.dns?.resolve?.(_regName, { force: false });
        if (!res || res.status === 'UNKNOWN') el.textContent = 'not checked, try again';
        else if (res.status === 'AVAILABLE') el.innerHTML = '<span class="v3dns-avail">✓ available</span>';
        else if (res.status === 'AUCTION') el.innerHTML = `<span class="v3dns-auction">⏳ auction ${(res.priceSats/1e8||0).toFixed(3)} BSV</span>`;
        else el.innerHTML = '<span class="v3dns-taken">✗ taken</span>';
      } catch { el.innerHTML = '?'; }
    },

    async submitRegister() {
      const st = s => { const el = document.getElementById('v3dns-reg-status'); if(el){el.textContent=s;el.className='v3dns-status '+(s.startsWith('✓')?'ok':'err');} };
      const v = _dnsValidateReg({
        name: document.getElementById('v3dns-reg-name')?.value,
        type: document.getElementById('v3dns-reg-type')?.value,
        ref:  document.getElementById('v3dns-reg-ref')?.value,
        days: document.getElementById('v3dns-reg-days')?.value,
      });
      if (v.error) { st(v.error); return; }
      const { name, type, ref, days, myAddr } = v;
      st('Adding to Outbox…');
      try {
        // BUG #18 continued (Act 15 continuation, DNS ownership-hijack fix):
        // editTarget() (below) sends the user here in "edit my existing name"
        // mode — it makes the name field readonly and its own comment claims
        // "the submit button will still call bc.dns.update if name already
        // owned", but the code beneath that comment never actually branched
        // on ownership — this call always hit bc.dns.register(), every time,
        // for both a brand-new name AND an edit of an owned one. core.js's
        // fold now safely ignores a REG that doesn't own the name already
        // (the hijack case) or accepts it as a harmless same-owner overwrite,
        // but a same-owner REG still resets createdAt to now and expiresAt to
        // now+`days` — silently SHORTENING a name's real remaining expiry
        // any time the Edit form's leftover/default days value (100) is less
        // than what the name actually had left. Route through the real
        // update() path (no expiry side-effect) whenever this wallet already
        // owns the name being submitted, matching what editTarget() always
        // promised it would do.
        const isOwnedEdit = await _isMine(name, myAddr);
        if (isOwnedEdit) await bc()?.dns?.update?.(name, type, ref);
        else await bc()?.dns?.register?.(name, type, ref, days);
        _regName = ''; _regTargetRef = ''; _regTargetType = 'profile'; _regDays = DNS_EPOCH_DAYS;
        st('✓ Added to Outbox → broadcast when ready');
        setTimeout(() => _renderBody(), 1500);
      } catch(e) { st(e?.message||String(e)); }
    },

    editTarget(name) {
      // Pre-fill register form with current values for update
      const d = _domains[name.toLowerCase()];
      _regName       = name;
      _regTargetType = d?.targetType || 'profile';
      _regTargetRef  = d?.targetRef || d?.target || '';
      _tab = 'register';
      _renderBody();
      // Swap to "Update" mode — show DN|UPD note
      document.getElementById('v3dns-reg-name')?.setAttribute('readonly','');
      const btn = _root?.querySelector('#v3dns-reg-status');
      // The submit button will still call bc.dns.update if name already owned
    },

    async renewName(name) {
      const st = () => {};
      if (!bc()?.wallet?.getAddress?.()) { _toast('Connect wallet first'); return; }
      try {
        await bc()?.dns?.renew?.(name, DNS_EPOCH_DAYS);
        _toast(`✓ Renew queued for ${name}.bit (+${DNS_EPOCH_DAYS}d) → check Outbox`);
        _renderBody();
      } catch(e) { _toast('Error: ' + (e?.message||e)); }
    },

    // Scan blockchain for names owned by current wallet
    async scanMyNames() {
      const addr = bc()?.wallet?.getAddress?.();
      if (!addr) { _toast('Connect wallet first'); return; }
      _myLoading = true; _renderBody();
      try {
        // Which names may be mine: my private list on the chain (address derived from the key), the index, and what is on the page. Whose each of
        // them is now is asked one by one: a name may have been sold, or come with an app.
        const b = bc(), names = new Set(Object.values(_domains).filter(d => d.owner === addr).map(d => String(d.name).toLowerCase())), wif = b.wallet.getWif?.();
        for (const d of Object.values((await b.data?.fetch?.('dns', { force: true }).catch(() => null))?.domains || {})) if (d.owner === addr) names.add(String(d.name).toLowerCase());
        for (const a of Object.values((await b.data?.fetch?.('apps').catch(() => null))?.apps || {})) if (a.deed && a.authorAddr === addr) for (const n of [a.dnsName, ...(a.deed.names || []).map(x => x.name)]) if (n) names.add(String(n).toLowerCase());
        const idx = wif && b.v2keys ? (await b.v2keys.deriveChildKey(wif, ':dns_index').catch(() => null))?.address : '';
        const rows = idx ? await b.v2data.fetchHistory(idx, { fresh: true }).catch(() => []) : [];
        await Promise.all((rows || []).slice(-60).map(async r => {
          const hex = await b.v2data.fetchTxHex(r.tx_hash || r.txid).catch(() => null), tx = hex && await b.txEnvelope.parse({ rawtx: hex }); if (!tx?.ok) return;
          for (const x of tx.records) { const p = String(x.record || '').split('|'); if (p[0] === 'DN' && p[1] === 'IDX' && p[2]) names.add(p[2].toLowerCase()); }
        }));
        await Promise.all([...names].map(async n => { const s = await b.dns.resolve(n, { force: true }).catch(() => null); if (s?.owner) _domains[n] = { ...s, name: n, target: s.targetRef }; }));
      } catch {}
      _myLoading = false;
      _renderBody();
    },
  };

  function _renderBody() {
    const body = document.getElementById('v3dns-body');
    if (!body) { _render(); return; }
    _root?.querySelectorAll('.v3dns-tab').forEach(b => b.classList.toggle('on', b.getAttribute('onclick').includes(`'${_tab}'`)));
    body.innerHTML = _renderTab();
  }

  /* ── Module entry ────────────────────────────────────────────────────────── */
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['dns'] = {
    async mount(container, ctx) {
      window.__v3dns = _v3dnsApi; // BUG #9 fix — see the comment above _v3dnsApi's definition
      _injectCSS();
      _root=container; _bc=ctx?.bitclaw; _ctx=ctx;
      _tab='resolve'; _domains={}; _loading=false; _resolveResult=null; _resolveInput='';

      // Deep link: ctx.params[0] = name to resolve
      const deepName = Array.isArray(ctx?.params) ? ctx.params[0] : null;
      if (deepName) { _resolveInput = deepName.replace(/\.bit$/,''); }

      // P2.7 — one-shot handoff from another module ("give this thing a name").
      // Same pattern as bc_v3_cobuild_handoff / bc_v3_agent_prefill: written by
      // the sender, consumed and DELETED here, TTL-guarded so a stale entry from
      // a previous session can't hijack a later Register form.
      try {
        const raw = localStorage.getItem('bc_v3_dns_prefill');
        if (raw) {
          localStorage.removeItem('bc_v3_dns_prefill');
          const p = JSON.parse(raw);
          if (p && Date.now() - (Number(p.ts) || 0) < 15 * 60 * 1000 && TARGET_TYPES.includes(p.targetType)) {
            _tab = 'register';
            _regTargetType = p.targetType;
            _regTargetRef  = String(p.targetRef || '');
          }
        }
      } catch {}

      window.addEventListener('bc:profiles:chip', _onProfileChip);
      _render();

      // Pre-load DNS index in background
      setTimeout(() => window.__v3dns?.loadBrowse?.(false), 300);
      if (deepName) setTimeout(() => window.__v3dns?.resolve?.(), 400);
    },
    unmount() { window.removeEventListener('bc:profiles:chip', _onProfileChip); _root=null; _bc=null; _ctx=null; delete window.__v3dns; },
    meta: {
      title: 'DNS', icon: '🌐',
      deepLinks: { base:'/dns', params:['name'], example:'/dns/alice' , soul: "# DNS Soul — BitClaw DNS Documentation\n\n**Module:** `modules/v3-dns.js`  \n**ML manifest key:** `dns`  \n**Last updated:** 2026-05-29\n\n---\n\n## Concept\n\nBitClaw DNS — a decentralized naming system on BSV. Each name is stored on the blockchain as a series of `DN|*` records in OP_RETURN. Names are used as **universal links** for any entity in the system (app, profile, task, board, social post, URL).\n\n**Example:** `1bitclaw.com/d/mike` → resolve → profile Mike's Portfolio\n\n---\n\n## Anchor derivation (two-level BIP32 from sha256)\n\n```js\n// One XPUB for the whole system (same as for #HASHTAGS)\n// But DNS uses two levels of derivation:\nasync function dnsAnchor(name) {\n  const h = sha256('DNS:' + name.toLowerCase())   // 32 bytes\n  const idx1 = readUint31(h, 0)                    // first 4 bytes → uint31\n  const idx2 = readUint31(h, 4)                    // next 4 bytes → uint31\n  return XPUB.deriveChild(idx1).deriveChild(idx2).address\n}\n// Space: 2^62 — collisions are practically impossible\n// Normalization: name.toLowerCase().trim().replace(/\\.bit$/, '')\n```\n\n**Vs single-level XPUB (hashtags):**\n- `#MARKET` → `djb2('MARKET') % 2^31` → 2^31 space (32-bit)\n- `DNS:mike` → `sha256 → 2 × uint31` → 2^62 space ✅\n\n---\n\n## DNS Rules\n\n```\nEpoch (default registration term):     100 days\nAuction after expiry:                  10 days (Dutch auction)\nAuction starting price:                10 BSV (1,000,000,000 sats)\nAuction price:  priceSats = 10BSV × (time_remaining / 10_days)\nAfter the auction: the name is free\n```\n\n**Lifecycle:**\n```\nAVAILABLE → [DN|REG]   → OWNED  (until expiresAt)\nOWNED     → [DN|UPD]   → OWNED  (target changed, expiresAt unchanged)\nOWNED     → [DN|RENEW] → OWNED  (expiresAt extended)\nOWNED     → expired    → AUCTION (price: 10 BSV → 0 over 10 days)\nAUCTION   → [new DN|REG from a new owner] → OWNED (honor system)\nAUCTION   → 10 days   → AVAILABLE (free again)\n```\n\n---\n\n## Record Formats (OP_RETURN)\n\n```\nDN|REG|name|ownerAddr|targetType|targetRef|iconRef|createdAt|expiresAt\nDN|UPD|name|ownerAddr|targetType|targetRef|iconRef|timestamp\nDN|RENEW|name|ownerAddr|newExpiresAt|timestamp\nDN|SELL|name|ownerAddr|priceSats|until|timestamp\nDN|BUY|name|buyerAddr|priceSats|timestamp\nDN|XFER|name|fromAddr|toAddr|priceSats|timestamp\nDN|NOTICE|name|kind|deadline|timestamp\nDN|IDX|name|stateTxid|ownerAddr|expiresAt|targetType|targetRef|timestamp\n```\n\n**Anchors on every operation:**\n```\n1. domain anchor   = dnsAnchor(name)             ← source of truth\n2. global feed     = addressFromHashtag('#DNS')   ← discovery of all names\n3. owner index     = deriveChildKey(wif, ':dns_index').address  ← my names (WIF, optional)\n```\n\n---\n\n## targetType — universal mapping\n\n| targetType | targetRef | Opens |\n|-----------|-----------|-----------|\n| `manifest` | ML txid (64 hex) | App from the blockchain |\n| `profile` | `pf_<id>` or BSV addr | Profile view |\n| `task` | TK txid | Task Board |\n| `board` | `mm_<boardId>` | MindMap board |\n| `social` | GP txid | Social post |\n| `agent` | AG txid | Run-agent |\n| `app` | appId | Installed app |\n| `url` | `https://...` | External URL |\n\n---\n\n## bc.dns service (in v3-shell.js)\n\n```js\n// Anchor derivation\nbc.dns.anchor(name)          → Promise<BSV address>\nbc.dns.globalFeed()          → BSV address (#DNS anchor)\n\n// Resolve: worker(15s) → blockchain scan (always both)\nbc.dns.resolve(name, {force})  → { status, targetType, targetRef, owner, \n                                     expiresAt, confirmed, _source, _anchor }\n\n// Routing\nbc.dns.navigate(state, ctx)    → boolean (redirects to the right module)\n\n// Outbox operations (work for both WIF and Yours Wallet)\nbc.dns.register(name, targetType, targetRef, expiryDays, iconRef)\nbc.dns.update(name, targetType, targetRef, iconRef)\nbc.dns.renew(name, days)\nbc.dns.sell(name, priceSats, days)\nbc.dns.transfer(name, toAddr)\nbc.dns.buyAuction(name, targetType, targetRef, expiryDays, oldOwnerAddr, priceSats)\n```\n\n---\n\n## Resolve flow\n\n```\nbc.dns.resolve('mike')\n  │\n  ├─ [fast] bc.data.fetch('dns') → worker snapshot (15s timeout)\n  │          domains.mike → { targetType, targetRef, owner, ... }\n  │\n  └─ [authoritative] dnsAnchor('mike') → blockchain scan\n     bc.v2data.fetchHistory(anchor)\n     parse DN|REG, DN|UPD, DN|RENEW, DN|XFER\n     → resolveDnsState() → current owner + target\n\nThe chain result wins (source of truth).\nThe worker fills gaps when the chain is empty.\n0-conf records: confirmed=false (visible ~45s after broadcast)\n```\n\n---\n\n## DNS Indexer (Hetzner)\n\n**File:** `/root/bitclaw/indexers/dns/dns_indexer.mjs`  \n**Systemd:** `dns-indexer.service` (created 2026-05-30)  \n**Poll interval:** 45s  \n**Blockchain polling only** (no WebSocket)  \n**Snapshot:** `/root/bitclaw/indexers/data/dns.snapshot.json`  \n**Public endpoint:** `https://1bitclaw.com/public-index/snapshot/dns`\n\n**Management:**\n```bash\nsystemctl status dns-indexer\nsystemctl restart dns-indexer\njournalctl -u dns-indexer -f\n```\n\n**How it updates:**\n1. `fetchConfirmedHistoryByAddresses(all_anchors, checkpoints)` — WOC batch request with checkpoints\n2. `fetchUnconfirmedHistoryByAddresses(all_anchors)` — mempool 0-conf\n3. Dropped 0-conf → mark 'dropped'\n4. `dnsStore.ingestRecord()` — on DN|REG automatically adds the domain anchor to tracked\n5. buildSnapshot → push\n\n**Self-expanding:** finds DN|REG → adds `dnsAnchor(name)` to tracked anchors → the next cycle tracks the new domain.\n\n### ⚠️ Fixed bugs (2026-05-30)\n\n**Bug 1 — Wrong global hashtag:**  \n`DNS_GLOBAL_HASHTAG = '#BitClawDNS'` → **fix:** `'#DNS'`  \nFile: `/root/bitclaw/indexers/core/dns.mjs` line 7.\n\n**Bug 2 — Wrong derivation function:**  \n`ensureGlobalAnchor()` used `deriveDnsAnchorAddress(tag)` (two-level sha256, for domain names)  \n→ **fix:** `deriveHashtagAddress(tag)` (djb2, for hashtags)  \nFile: `/root/bitclaw/indexers/dns/dns_indexer.mjs` line 101.  \nImport: `import { deriveHashtagAddress } from '../core/anchors.mjs';`\n\n**Rule:** For the global feed anchor, always use `deriveHashtagAddress('#DNS')` → `1ATmEf19EsnHSFQJ1YM75DiBeZMLx81JmQ`.  \nFor a domain-specific anchor: `deriveDnsAnchorAddress(name)` (two-level sha256).\n\n---\n\n## Universal Links\n\n```\n1bitclaw.com/d/<name>      → DNS resolve → route by targetType  ✅ implemented\n1bitclaw.com/v3/dns/<name> → DNS module (Resolve tab pre-filled)\n```\n\n### `/d/*` Implementation (2026-05-30)\n\n**Cloudflare (`_redirects`):**\n```\n/d/* /liquid_fast?tx=<ML_TXID> 200\n```\n\n**`liquid_fast.html` detection:**\n```js\nconst _IS_DNS_REWRITE = pathname.startsWith('/d/');\nif (_IS_DNS_REWRITE) {\n  URL_PARAMS.set('tx', V3_ML_TXID);\n  URL_PARAMS.set('dns_name', pathname.split('/')[2] || '');\n}\n```\n\n**Shell (`v3-shell.js` → `_handleDnsLink(name)`):**\n```\nFast path A: fetch /public-index/snapshot/dns (3s cap) → check domains[name]\nFast path B: bc.util.dnsAnchor(name) → bc.v2data.fetchHistory(anchor) → parse DN|\n→ bc.dns.navigate(state, {navigate: Router.navigate})\n```\n\n**Critical**: `bc.v2data._decodeOpReturn(txObject)` — takes the **full TX object** (not an ASM string!).\n\n**Why NOT via bc.dns.resolve:** `bc.dns.resolve` → `bc.data.fetch('dns')` → 15s worker timeout → full #DNS chain scan (30 TXs) = 30-60s. The fast path goes straight to the domain anchor: 339ms WOC + 1-2s.\n\n### Test\n\n```bash\ncurl -s -I \"https://1bitclaw.com/d/knowledge\"\n# → HTTP/2 200 (rewrite, not redirect)\n\n# Confirmed TX:\n# DN|REG|knowledge|1EpJGq...|board|mm_arch_guide_2026\n# Block 951314, anchor 16KE6nM1umx4ANwj34DZRiCST6LK1m2iZb\n```\n\n---\n\n## IDX — fast lookup of your own names\n\n```\nDN|IDX|mike|<REG_txid>|ownerAddr|expiresAt|targetType|targetRef|ts\n→ to: deriveChildKey(wif, ':dns_index').address\n\nPurpose: instead of scanning the entire #DNS feed → scan a single WIF-derived address\n→ instant list of all your own names\n```\n\nSince the implementation of bc.dns.register/update/renew, IDX is broadcast automatically.\n\n---\n\n## SELL / XFER Protocol\n\n**SELL (for-sale listing):**\n```\nDN|SELL|mike|1OwnerAddr|5000000|<until_ts>|<ts>\n→ domain anchor + #DNS\n→ an announcement. The buyer gets in touch → the owner does an XFER after payment.\n```\n\n**XFER (direct transfer):**\n```\nDN|XFER|mike|1FromAddr|1ToAddr|0|<ts>\n→ domain anchor + #DNS\n→ immediate, irreversible\n```\n\n**Auction BUY:**\n```\nWhen status === 'AUCTION':\n  1. Buyer broadcasts payout_intent (payment to old owner, priceSats)\n  2. Buyer broadcasts a new DN|REG (takeover)\n  Honor system — the blockchain does not enforce payment\n```\n\n---\n\n## What's implemented in v3-dns.js\n\n| Tab | Function |\n|-----|---------|\n| 🔍 Resolve | Enter a name → worker + blockchain scan → result with Open/Sell/Xfer/Copy Link |\n| 🌐 Browse | All names from the snapshot |\n| 👤 Mine | My names (from the snapshot + IDX scan), Update/Renew/Sell/Xfer/Copy |\n| + Register | REG form → Outbox, wallet mode note (WIF/Yours) |\n\n**P0 implemented (2026-05-29):**\n- ✅ IDX anchor on REG/UPD/RENEW\n- ✅ SELL inline form in Resolve + Mine\n- ✅ XFER inline form in Resolve + Mine  \n- ✅ Auction BUY button (when AUCTION)\n- ✅ Copy Link `1bitclaw.com/d/name`\n- ✅ Expiry warnings in the Mine tab\n\n---\n\n## Deploy\n\n```bash\n# The module is part of the main patch script:\nnode broadcast-patch-v3-shell.mjs\n# manifestKey: 'dns'\n\n# Static only (CDN):\nnpx wrangler pages deploy deploy/ --project-name bitclaw\n```\n\n*Last updated: 2026-05-29*\n\n---\n\n## DNS Indexer — update mechanism\n\n**NO WebSocket.** Blockchain polling only:\n\n```\nsyncDns() every 45s:\n  1. fetchConfirmedHistoryByAddresses(all_tracked_anchors, checkpoints)\n     → WOC batch request with checkpoint → only new blocks\n  2. fetchUnconfirmedHistoryByAddresses(all_tracked_anchors)\n     → WOC mempool scan → 0-conf records (status='0conf')\n  3. Dropped 0-conf → mark 'dropped'\n  4. dnsStore.ingestRecord() → on DN|REG → automatically adds\n     dnsAnchor(name) to tracked anchors (self-expanding)\n  5. buildSnapshot → /public-index/snapshot/dns\n\nResult: 0-conf visible after ~45s, confirmed after ~90s\n```\n\n---\n\n## Encrypted Content + Paid Subscription\n\n### New targetType values\n\n| targetType | Description |\n|-----------|---------|\n| `content` | Encrypted content with a subscription price |\n| `subscription` | Subscription service (similar to content) |\n| `url` | External redirect (any URL) |\n\n### Encrypted Content Protocol\n\n```\nStructure:\n  CN|id|ownerAddr|priceSats|periodDays|contentHash|paymentAddr|masterKeyHex|ts\n\nAccess flow:\n  1. Client sees name.bit → type=content → ref=contentId\n  2. CONTENT_SUB|contentId|buyerAddr|eciesPub|periodDays|ts → Outbox\n  3. Payment priceSats → paymentAddr (payout_intent → Outbox)\n  4. WS: { type:'CONTENT_REQUEST', contentId, buyerAddr, buyerEciesPub }\n  5. Worker: eciesWrapKey(masterKeyHex, buyerEciesPub) → wrappedKey\n  6. WS response: { type:'CONTENT_KEY', wrappedKey, expiresAt }  ← < 1 second\n  7. Client: ECIES_decrypt(wrappedKey, WIF_privKey) → masterAES → decrypt content\n  8. Blockchain (in parallel): EK_GRANT|contentId|content:read|buyerAddr|expiresAt|r|wrappedKey\n```\n\n### Content Worker (Hetzner)\n\n**File:** `/root/bitclaw/content-worker.mjs`\n\n```bash\nCONTENT_WORKER_WIF=<WIF> \\\nCONTENT_WS_SECRET=<secret> \\\nnode /root/bitclaw/content-worker.mjs\n```\n\n**Functions:**\n- Monitors payment addresses for encrypted content\n- 0-conf fast path via WebSocket relay (< 1s key delivery)\n- Blockchain slow path: EK_GRANT with wrappedKey on-chain\n- Queue: `/root/bitclaw/indexers/data/content-access-queue.json`\n- Descriptors: `/root/bitclaw/indexers/data/content-<id>.json`\n\n### ECIES Key Wrapping\n\n```js\n// Worker wraps AES master key for subscriber:\nfunction eciesWrapKey(masterKeyHex, subscriberEciesPub) {\n  const ephemPriv = bsv.PrivateKey.fromRandom();\n  const shared = bsv.crypto.ECDH.computeSecret(ephemPriv, pubKey);\n  const aesKey = sha256(shared);\n  const {iv, enc, tag} = aesgcm_encrypt(masterKeyHex, aesKey);\n  return hex(ephemPub[33] + iv[12] + tag[16] + enc);\n}\n\n// Client decrypts:\nfunction eciesUnwrapKey(wrappedKeyHex, buyerPrivKey) {\n  const ephemPub = wrappedKeyHex.slice(0, 66);  // 33 bytes\n  const shared = ECDH(buyerPrivKey, ephemPub);\n  const aesKey = sha256(shared);\n  return aesgcm_decrypt(wrappedKeyHex.slice(66), aesKey);  // → masterAES\n}\n```\n\n### WS Protocol (via the tg-ws.1bitclaw.com relay)\n\n```\nClient → Worker:\n  { type:'CONTENT_REQUEST', contentId, buyerAddr, buyerEciesPub, requestId }\n\nWorker → Client (fast, < 1s):\n  { type:'CONTENT_KEY', requestId, contentId, wrappedKey, expiresAt }\n  { type:'CONTENT_PENDING', requestId, priceSats, paymentAddr }\n  { type:'CONTENT_ERROR', requestId, reason }\n```\n\n### EK_GRANT format (persistent on-chain proof)\n\n```\nEK_GRANT|<contentId>|content:read|<buyerAddr>|<expiresAt>|r|<wrappedKeyHex>\n→ anchor: addressFromHashtag('#content:' + contentId)\n```\n\nThe client scans their own inbox → finds EK_GRANT → decrypts wrappedKey → decrypts content.\nWorks on any device knowing only the WIF.\n\n---\n\n## Admin Panel Design (v3-dns.js — Pro Mode)\n\nThe panel is only available in Pro mode. It shows indexer state, registered names, and statistics.\n\n### Tab 1: Indexer Status\n\n```\n[ dns_indexer.mjs on Hetzner ]  ● ONLINE\n  Last scan: 28s ago\n  Poll interval: 45s\n  Tracked anchors: 312 (global #DNS + per-domain)\n  Snapshot size: 44 KB\n\nPending 0-conf: 3 records\n  • alice.bit → DN|REG → 0conf since 1 min\n  • bob.bit   → DN|UPD → 0conf since 3 min\n  • carl.bit  → DN|REG → DROPPED (RBF)\n\n[ /public-index/snapshot/dns ] [Refresh Snapshot]\n```\n\n### Tab 2: All Names\n\n```\nSearch: [ ________________ ]  Filter: [All ▾] [Active ▾]\n\n  Name         Owner             Expires      Target                  Status\n  ─────────────────────────────────────────────────────────────────────────────\n  alice         1AbcD...fGhI     2026-09-07   profile:pf_alice        ACTIVE\n  bob           1XyzW...vUTS     2026-08-15   url:https://bob.io      ACTIVE\n  carl          1QrsO...pqRs     EXPIRED      manifest:abc123         AUCTION ⏰\n  demo          —                —            —                       AVAILABLE\n\nTotal: 312 names  |  Active: 298  |  Auction: 8  |  Available: —\n\n[Export CSV]\n```\n\n### Tab 3: Content Subscriptions\n\n```\nContent Worker: [ ● ONLINE | ○ OFFLINE ]  (wss://tg-ws.1bitclaw.com, role=content-worker)\n\nActive Content IDs:\n  ID            Owner             Price      Subscribers   Last purchase\n  ─────────────────────────────────────────────────────────────────────\n  content_abc   1AbcD...          500 sats   12            5 min ago\n  content_def   1XyzW...          1000 sats  3             2 days ago\n\nQueue: /root/bitclaw/indexers/data/content-access-queue.json → 2 pending\n[Retry Pending]  [Flush Expired]\n```\n\n### Tab 4: Settings\n\n```\nDNS Epoch: 100 days  (env: DNS_EPOCH_DAYS, read-only)\nAuction Length: 10 days  (env: DNS_AUCTION_LENGTH)\nAuction Start Price: 10 BSV = 1,000,000,000 sats\n\nContent Worker:\n  WS URL: wss://tg-ws.1bitclaw.com\n  Auth Secret: ••••••••  (CONTENT_WS_SECRET, Hetzner env)\n\nAdmin Address: 1AbcD...fGhI  (owner of DNS infrastructure)\n[View Operator Balance]\n```\n\nImplementation: the Admin tab is shown if `bc.identity.getAddress() === snapshot?.adminAddr`. Data comes from the `bc.data.fetch('dns')` snapshot. Content queue status comes from a WS ping to `tg-ws.1bitclaw.com` with `role=content-admin`.\n\n---\n\n## Full list of implemented features (2026-05-29)\n\n| Feature | Where | Status |\n|------|-----|--------|\n| REG/UPD/RENEW | bc.dns (shell) | ✅ |\n| IDX broadcast on every operation | bc.dns (shell) | ✅ |\n| SELL listing | bc.dns + v3-dns.js | ✅ |\n| XFER transfer | bc.dns + v3-dns.js | ✅ |\n| Auction BUY | bc.dns + v3-dns.js | ✅ |\n| Copy Link (d/name) | v3-dns.js | ✅ |\n| Expiry warnings | v3-dns.js | ✅ |\n| Resolve: worker + blockchain | bc.dns + v3-dns.js | ✅ |\n| URL redirect | bc.dns.navigate | ✅ |\n| content/subscription type | v3-dns.js + bc.dns | ✅ |\n| WS key delivery (client side) | v3-dns.js | ✅ |\n| EK_GRANT scan restore | v3-dns.js | ✅ |\n| Content worker (server) | content-worker.mjs | ✅ |\n| ECIES key wrapping (server) | content-worker.mjs | ✅ |\n| Register form (Outbox) | v3-dns.js | ✅ |\n| Mine tab | v3-dns.js | ✅ |\n| 0-conf indicator | v3-dns.js | ✅ |\n| Lifecycle info UI | v3-dns.js | ✅ |\n| WIF + Yours Wallet support | bc.outbox (shell) | ✅ |\n\n*Last updated: 2026-05-29*\n"},
    },
  };

  // MCP opt-in (infra/mcp/ui-capabilities.mjs, round-6): additive registry
  // over the register form this module ALREADY renders — no new code path,
  // nothing broadcasts. submitRegister() routes through bc().dns.register/
  // update, which stops at an Outbox draft for the user to review + sign (the
  // same Outbox-review barrier as the post-need pilot). Typing into
  // #v3dns-reg-name fires checkName() oninput by itself, same as a person.
  // Form quirk: changing #v3dns-reg-type re-renders the form (setRegType), so
  // set type first, then name/ref/days. DELIBERATELY EXCLUDED: renewName /
  // showSellForm(Mine) / submitSell / showXferForm(Mine) / submitXfer /
  // buyAuction / confirmBuyAuction / buyViaEscrow / confirmEscrowPayment /
  // releaseEscrow — each spends sats or moves name ownership; that is
  // needs-explicit-confirm territory, not a quiet opt-in (plan §10.8).
  window.BitClawV2Modules['dns'].mcpFields = {
    name: '#v3dns-reg-name',
    type: '#v3dns-reg-type',
    ref: '#v3dns-reg-ref',
    days: '#v3dns-reg-days',
  };
  window.BitClawV2Modules['dns'].mcpActions = {
    openRegisterForm: ['__v3dns.tab', 'register'],
    submitRegister: '__v3dns.submitRegister',
  };

  // MCP write-path opt-in (2026-09-12). Unlike post-need/taskboard, this one
  // does NOT return a composed draft: the DN| record and the domain anchor
  // are built by core.js's bc.dns.register/update, which queues the draft (and
  // the owner-index mirror) itself. Re-composing it here to satisfy a uniform
  // return shape would be a second DNS record builder — exactly the drift this
  // whole design avoids. So the contract allows `{ queued: true }` and the
  // widget skips its own addDraft for that case.
  //
  // Only register/update are exposed. sell / transfer / auction / buy stay
  // out: they move ownership or money, and that decision keeps a human on the
  // existing button.
  window.BitClawV2Modules['dns'].mcpDraft = {
    register: {
      label: 'Register (or re-point) a .bit name — queues DN|REG, or DN|UPD when this wallet already owns it',
      recordType: 'DN|REG',
      required: ['name', 'ref'],
      queues: true,
      fields: {
        name: 'string — the name without .bit (a-z, 0-9, hyphens)',
        ref: 'string — what the name points at (a URL, a txid, a pfId, an address — depends on type)',
        type: 'string — target kind: profile | url | txid | app; default profile',
        days: 'int — registration length in days; default 100',
      },
    },
  };

  window.BitClawV2Modules['dns'].mcpBuildDraft = async function (kind, fields) {
    if (kind !== 'register') throw new Error(`dns has no draft kind '${kind}' — the only kind is 'register'`);
    const v = _dnsValidateReg(fields || {});
    if (v.error) throw new Error(v.error);
    const isOwnedEdit = await _isMine(v.name, v.myAddr);
    // Same ownership branch submitRegister() uses — a same-owner REG resets
    // expiresAt and would silently SHORTEN a name's remaining life (BUG #18).
    if (isOwnedEdit) await bc()?.dns?.update?.(v.name, v.type, v.ref);
    else await bc()?.dns?.register?.(v.name, v.type, v.ref, v.days);
    return {
      queued: true, action: isOwnedEdit ? 'update' : 'register',
      name: v.name, targetType: v.type, targetRef: v.ref, days: isOwnedEdit ? null : v.days,
      label: isOwnedEdit ? `DNS Update: ${v.name}.bit → ${v.type}` : `DNS Register: ${v.name}.bit → ${v.type}`,
      note: isOwnedEdit
        ? 'This wallet already owns the name, so an UPDATE was queued instead of a registration — an update re-points the name without touching its expiry.'
        : null,
    };
  };
})();
