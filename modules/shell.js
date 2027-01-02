/**
 * BitClaw v3 — Product Shell
 * Responsibility: layout, router, home, sidebar, header, status, module mounting.
 * NO scenario logic here. Scenarios live in v2-discover/post-need/run-agent/build-app.
 */
(function () {
  'use strict';

  const bc = window.bitclaw;
  if (!bc) { console.error('v3-shell: window.bitclaw not found'); return; }

  // Load guard — prevents double-execution (e.g. eager-load + navigation reload)
  // Second run would find polyfilled bc.* truthy and falsely mark them native.
  if (window.__v3_shell_active) { console.warn('[v3-shell] already active, skipping re-init'); return; }
  window.__v3_shell_active = true;

  /* ── Namespace polyfill (liquid_fast context lacks extended namespaces) ── */
  

  // bc.identity may be a getter returning a plain object — snapshot it and replace
  
  // ── v3 Outbox (full state-machine store, scoped per profile) ─────────────
  

  // ── TX History (persistent broadcast log, survives outbox cleanup) ─────────
  

  // ── v3 Settings (installed apps + outbox policy, localStorage-first, on-chain EK sync) ──
  

  // ── Contacts — shared addr book / groups, also writable from other modules ──
  // (Contracts/MindMap add contract participants here; v3-contacts.js owns the UI/import flow)
  

  // ── Approvals — shim over bc.outbox for v2 module compatibility ──────────
  

  

  

  

  

  // ── v3 Profiles (multi-profile, localStorage-backed) ─────────────────────
  

  // ── v3 Crypto utilities (AES-GCM, used for on-chain EK node encryption) ──
  

  /* ── Paid content access (overlay_roadmap.md #6 — unified Bookstore/MindMap) ───
   * Unified record format (replaces module-specific BOOK_GRANT/EK_GRANT shapes):
   *   EK_GRANT|id|scope|granteeAddr|expiresAt|mode|wrappedKeyHex
   *     scope: 'mindmap:<boardId>' | 'book:<bookId>' | 'dns:<name>'
   *     wrappedKeyHex: UTF-8 hex of ECIES-P256 wrapped AES key (eph|iv|ct, base64 parts)
   * Fast path: bc.ws CONTENT_ACCESS_REQUEST / CONTENT_GRANT (<1s).
   * Fallback: scan granteeAddr's history for EK_GRANT|...|scope|granteeAddr|... */
  

  /* ── SPV-lite: local PoW + independent header cross-check (overlay_roadmap.md #9) ──
   * NOT a full header-chain SPV (no genesis-rooted chain-of-work verification).
   * Per-instance check used by scrypt-lib's fetchMerkleContext() to reduce
   * single-API trust in WOC-reported block headers:
   *   1. Fetch the same header independently from bitails.io (raw 80-byte hex).
   *   2. Recompute sha256d(header) locally → must equal the claimed block hash
   *      (proves the header bytes, incl. merkleRoot, weren't altered in transit).
   *   3. Recompute the PoW target from `bits` and verify hash <= target
   *      (proves real hashpower was spent on exactly these header bytes).
   *   4. Compare header.merkleRoot against the WOC-derived proof's merkleRoot.
   * Forging all of this requires controlling both APIs AND re-mining a header —
   * materially harder than trusting one JSON response. */
  

  /* ── Child key derivation (same SHA256 algorithm as liquid_fast.html) ─── */
  

  /* ── bc.net — Provider selection for node / index / relay layers ─────────
   * Single source of truth for which endpoints the client talks to.
   *   node  = truth layer    (WOC-compatible "?path=" proxy)
   *   index = snapshot layer  (origin serving /public-index/snapshot/*)
   *   relay = realtime layer  (UMS WebSocket base, wss://…)
   * getProvider() / getProviderUrl() are dependency-free & synchronous (hot path),
   * never throw, and fall back to builtin == current prod endpoints (zero
   * regression). health()/discover() lazily use bc.v2data/bc.util at call time.
   * Persist: localStorage 'bc_v3_net_providers'. (EK cross-device sync: Phase 2)
   * ──────────────────────────────────────────────────────────────────────── */
  

  /* ── v2data — CORS-safe WOC / public-index access ────────────────────── */
  

  /* ── BSV Transaction Layer ──────────────────────────────────────────────── */
  

  /* ── Wallet namespace ───────────────────────────────────────────────────── */
  

  // ── Multi-wallet mode extension ────────────────────────────────────────────
  

  /* ── bc.mindmap — MindMap chain sync service ─────────────────────────── */
  

  // ── bc.data — Worker(15s) → Blockchain fallback data service ─────────────
  

  // ── bc.dns — DNS resolve + register/update + blockchain scan ──────────────
  

  // ── Pro mode: View Source badge + modal ──────────────────────────────────
  function _injectProBadge(modName, mod) {
    // Remove the old floating badge if it's still there
    document.getElementById('v3-pro-badge')?.remove(); document.getElementById('v3-pro-inline') && (document.getElementById('v3-pro-inline').style.display='none');

    // Remember the current module for the inline buttons
    window._v3CurrentMod = modName;

    const lq = window.__LQ__;
    const txid = lq?.manifest?.[modName] || null;
    const meta = mod?.meta || {};
    const version = meta.version || '';
    const hasSoul = !!_SOUL_MAP?.[modName] || !!(mod?.meta?.soul);

    // Update the inline buttons in the header (next to the Simple/Pro toggle)
    const inlineEl = document.getElementById('v3-pro-inline');
    const labelEl  = document.getElementById('v3-pro-mod-label');
    const soulBtn  = document.getElementById('v3-pro-soul-btn');
    const srcBtn   = document.getElementById('v3-pro-src-btn');

    if (inlineEl) {
      inlineEl.style.display = 'flex';
      if (labelEl) labelEl.textContent = modName + (txid ? ' '+txid.slice(0,6)+'…' : ' CDN');
      if (soulBtn) soulBtn.style.display = hasSoul ? '' : 'none';
      if (srcBtn)  srcBtn.style.display  = '';
    }
  }

  window.__v3_showSource = async function(modName) {
    const lq = window.__LQ__;
    const txid = lq?.manifest?.[modName] || null;
    const mod = window.BitClawV2Modules?.[modName.replace('-','_')] || window.BitClawV2Modules?.[modName];
    const meta = mod?.meta || {};

    // Worker/WS config analysis
    const knownConfig = {
      tamagotchi: {
        workers: ['mint-worker.mjs on Hetzner (204.168.177.98)'],
        ws: ['wss://tg-ws.1bitclaw.com (CF Durable Object relay)'],
        admin: ['MINT_WORKER_WIF (Hetzner env)', 'TG_WS_SECRET (CF DO auth)', 'TGZK_MINT_PRICE (on-chain)', 'MAX_PER_HOUR=10'],
        snapshot: '/public-index/snapshot/tamagotchi',
      },
      pixel: {
        workers: ['Cloudflare Worker: pixel-ws (wrangler)'],
        ws: ['wss://1bitclaw.com/pixel-ws'],
        admin: ['ROOM=mainnet', 'deployed_plots/pixelplot28_mainnet.json', 'scrypt_bundle.js'],
        snapshot: null,
      },
      dns: {
        workers: ['dns_indexer.mjs on Hetzner (45s poll)'],
        ws: ['wss://tg-ws.1bitclaw.com (content key delivery)'],
        admin: ['CONTENT_WS_SECRET', 'DNS_EPOCH_DAYS=100', 'DNS_AUCTION_LENGTH=10d'],
        snapshot: '/public-index/snapshot/dns',
      },
      mindmap: {
        workers: ['bc.mindmap.refreshFromChain() (shell service)'],
        ws: [],
        admin: ['WIF required for private boards (EK encryption)', 'bc_v3_mindmap_boards_v1'],
        snapshot: '/public-index/snapshot/mindmap (#MINDMAP anchor)',
      },
      'build-app': {
        workers: ['bc.data.fetch (15s timeout → chain fallback)'],
        ws: [],
        admin: ['CHUNK_LIMIT=90KB per TX', 'GZip: CompressionStream API', 'ATP2 boost: AtpLock time-lock contract'],
        snapshot: '/public-index/snapshot/apps',
      },
      taskboard: {
        workers: ['bc.data.fetch market snapshot'],
        ws: [],
        admin: [],
        snapshot: '/public-index/snapshot/market',
      },
      social: {
        workers: ['bc.data.fetch market snapshot'],
        ws: [],
        admin: [],
        snapshot: '/public-index/snapshot/market',
      },
      profile: {
        workers: ['bc.data.fetch profiles'],
        ws: [],
        admin: ['Pixel art logo: 64×64 2bpp hex (2048 chars in PF record)'],
        snapshot: '/public-index/snapshot/profiles',
      },
      discover: {
        workers: ['public-index snapshots'],
        ws: [],
        admin: [],
        snapshot: '/public-index/snapshot (market + apps + profiles)',
      },
      contacts: { workers: [], ws: [], admin: ['localStorage only: bc_v3_contacts, bc_v3_groups'], snapshot: null },
      facebox: { workers: [], ws: [], admin: ['CDN: @vladmandic/face-api, @scure/bip32, @noble/hashes, qrcode', 'XPUB derivation Method B (two-level sha256, 2^62 space)', 'SimHash 62-bit: 62 random projection vectors × 136 landmarks'], snapshot: null, cdnUrl: '/modules/facebox.js' },
      inbox: { workers: [], ws: [], admin: ['bc_v3_inbox_read (read tracking)'], snapshot: null },
      outbox: { workers: [], ws: [], admin: ['bc_v3_outbox, bc_v3_tx_history'], snapshot: null },
      policy: { workers: [], ws: [], admin: ['bc_v3_settings_<pfId>.outbox_policy'], snapshot: null },
      'post-need': { workers: [], ws: [], admin: ['geoAnchor() two-level sha256 for geo tx'], snapshot: null },
      'run-agent': { workers: [], ws: [], admin: ['bc_v3_my_agents (localStorage)'], snapshot: null },
    };
    // Soul file content (key points, embedded inline)
    const knownSouls = {
      'main':       { file:'shell-soul.md',     emoji:'🐚', summary:'Shell: bc.* services, routing, Pro mode, module loading' },
      'build-app':  { file:'build-app-soul.md', emoji:'🏗️', summary:'App builder: browse/publish/deploy, MODULE_SPEC, ATP boost, chunking' },
      'outbox':     { file:'outbox-soul.md',    emoji:'📤', summary:'TX queue: draft states, types, history, auto-policy' },
      'inbox':      { file:'inbox-soul.md',     emoji:'📥', summary:'BT messaging: ECIES-DH encrypt, UMS push, Sent, read receipts' },
      'profile':    { file:'profile-soul.md',   emoji:'👤', summary:'PF record: pixel logo 64×64, eciesPub, tabs: Mine/Browse/View' },
      'taskboard':  { file:'taskboard-soul.md', emoji:'✅', summary:'TK marketplace: post tasks, bid, lifecycle TK→TR→TC2/DR2' },
      'social':     { file:'social-soul.md',    emoji:'💬', summary:'GP feed: geo posts, REACT|, comments, market snapshot' },
      'contacts':   { file:'contacts-soul.md',  emoji:'👥', summary:'Local-first contacts: localStorage, import from chain, groups' },
      'policy':     { file:'policy-soul.md',    emoji:'🛡', summary:'Outbox auto-sign policy: global/per-entity mode+caps' },
      'run-agent':  { file:'run-agent-soul.md', emoji:'🤖', summary:'AG declarations: name/instruction/filters, bc_v3_my_agents' },
      'mindmap':    { file:'mindmap-package/mindmap_soul.md', emoji:'🗺', summary:'Flows — on-chain processes: money, roles, signatures, contracts' },
      'tamagotchi': { file:'tamagotchi-package/tamagotchi_soul.md', emoji:'🥚', summary:'ZK on-chain pet: mint flow, worker, admin panel, UMS fast path' },
      'pixel':      { file:'pixelplot-package/pixelplot_soul.md', emoji:'🎨', summary:'625 sCrypt UTXO plots: paint/rent/buy, pixel-ws CF DO, admin panel' },
      'dns':        { file:'dns-package/dns_soul.md', emoji:'🌐', summary:'DNS names: two-level sha256, SELL/XFER, content subscriptions, /d/ prefix' },
      'discover':   { file:'discover-package/discover_soul.md', emoji:'🔍', summary:'Discovery: GP/AG/Apps map with geohash, Leaflet integration' },
      'bookstore':  { file:'bookstore_package/bookstore-soul.md', emoji:'📚', summary:'Book store: state-coin listings, ECIES key delivery, worker delegation' },
      'facebox':    { file:'facebox-package/facebox-soul.md', emoji:'👁', summary:'Face identity wallet: SimHash 62-bit → BIP32 → BSV P2PKH. LIVE/PHOTO/SCAN modes.' },
      'kb':         { file:'kb-package/kb-soul.md', emoji:'🧠', summary:'Knowledge Base: period-keyed encrypted content, EK_GRANT subscription, Admin panel' },
    };
    const soulInfo = knownSouls[modName] || null;

    const cfg = knownConfig[modName] || {};

    // Existing modal cleanup
    document.getElementById('v3-source-modal')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'v3-source-modal';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.75);backdrop-filter:blur(2px);display:flex;align-items:flex-start;justify-content:center;padding:40px 20px;overflow-y:auto';
    overlay.innerHTML = `
      <div style="background:var(--c-bg,#080c14);border:1px solid var(--c-border,#21262d);border-radius:12px;width:100%;max-width:860px;overflow:hidden;font-family:monospace">
        <div style="background:var(--c-bg2,#0e1420);padding:14px 18px;display:flex;align-items:center;gap:12px;border-bottom:1px solid var(--c-border)">
          <span style="font-size:16px">${soulInfo?.emoji||meta.icon||'📦'}</span>
          <div style="flex:1">
            <div style="font-weight:700;font-size:14px;color:var(--c-text,#e2e8f0)">${meta.title||modName}${meta.version?' <span style="color:var(--c-text3);font-size:11px">v'+meta.version+'</span>':''}</div>
            <div style="font-size:10px;color:var(--c-text3)">${txid||'loaded from CDN'}</div>
          </div>
          ${soulInfo ? `<button onclick="window.__v3_showSoul(${jsq(modName)})" style="background:rgba(124,58,237,.2);border:1px solid rgba(124,58,237,.5);color:#c4b5fd;border-radius:6px;padding:4px 12px;font-size:11px;cursor:pointer;font-family:sans-serif">📖 Soul</button>` : ''}
          <button onclick="document.getElementById('v3-source-modal').remove()" style="background:transparent;border:none;color:var(--c-text2);font-size:18px;cursor:pointer;padding:4px 8px">✕</button>
        </div>

        <div style="padding:16px 18px;display:grid;grid-template-columns:1fr 1fr;gap:12px">
          <div>
            <div style="font-size:11px;color:var(--c-text3);font-weight:600;margin-bottom:6px;text-transform:uppercase;letter-spacing:.05em">Workers</div>
            ${(cfg.workers||[]).length ? cfg.workers.map(w=>`<div style="font-size:11px;color:var(--c-text2);padding:3px 0;border-bottom:1px solid var(--c-border)">⚙️ ${w}</div>`).join('')
              : '<div style="font-size:11px;color:var(--c-text3)">None</div>'}
            ${cfg.snapshot ? `<div style="font-size:10px;color:var(--c-accent);margin-top:6px">📊 ${cfg.snapshot}</div>` : ''}
          </div>
          <div>
            <div style="font-size:11px;color:var(--c-text3);font-weight:600;margin-bottom:6px;text-transform:uppercase;letter-spacing:.05em">WebSocket</div>
            ${(cfg.ws||[]).length ? cfg.ws.map(w=>`<div style="font-size:11px;color:#22c55e;padding:3px 0;border-bottom:1px solid var(--c-border)">⚡ ${w}</div>`).join('')
              : '<div style="font-size:11px;color:var(--c-text3)">None</div>'}
          </div>
          <div style="grid-column:1/-1">
            <div style="font-size:11px;color:var(--c-text3);font-weight:600;margin-bottom:6px;text-transform:uppercase;letter-spacing:.05em">Admin / Config</div>
            <div style="display:flex;flex-wrap:wrap;gap:5px">
              ${(cfg.admin||[]).map(a=>`<span style="background:rgba(124,58,237,.15);border:1px solid rgba(124,58,237,.3);border-radius:5px;padding:2px 8px;font-size:10px;color:#c4b5fd">${a}</span>`).join('')
                || '<span style="font-size:11px;color:var(--c-text3)">No special admin config</span>'}
            </div>
          </div>
        </div>

        <div style="padding:0 18px 14px">
          <div style="font-size:11px;color:var(--c-text3);font-weight:600;text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Source Code</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            ${txid ? `
              <button onclick="window.__v3_loadModuleSource(${jsq(modName)},${jsq(txid||'')})"
                style="background:var(--c-accent);border:none;color:#000;font-weight:700;font-size:12px;border-radius:6px;padding:7px 16px;cursor:pointer;font-family:inherit">
                📥 Load from Blockchain
              </button>
              <a href="https://whatsonchain.com/tx/${txid}" target="_blank" rel="noopener"
                style="display:inline-flex;align-items:center;font-size:12px;color:var(--c-accent);text-decoration:none;border:1px solid var(--c-border2);border-radius:6px;padding:6px 12px">
                ↗ View on WoC
              </a>` : ''}
            ${!txid && (cfg.cdnUrl||meta.cdnUrl) ? `
              <button onclick="window.__v3_loadModuleSourceCdn(${jsq(modName)},${jsq(cfg.cdnUrl||meta.cdnUrl||'')})"
                style="background:var(--c-accent);border:none;color:#000;font-weight:700;font-size:12px;border-radius:6px;padding:7px 16px;cursor:pointer;font-family:inherit">
                📥 Load from CDN
              </button>` : ''}
            ${!txid && !(cfg.cdnUrl||meta.cdnUrl) ? `
              <button onclick="window.__v3_loadModuleSourceCdn(${jsq(modName)},'/modules/${modName}.js')"
                style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text2);font-size:12px;border-radius:6px;padding:7px 16px;cursor:pointer;font-family:inherit">
                📥 Try CDN fallback (/modules/${modName}.js)
              </button>` : ''}
          </div>
          <div id="v3-source-code" style="background:var(--c-bg3,#0d1117);border:1px solid var(--c-border);border-radius:6px;padding:12px;font-size:10px;color:var(--c-text2);max-height:360px;overflow-y:auto;white-space:pre-wrap;word-break:break-all;line-height:1.5">
            ${txid ? '← Click "Load from Blockchain" above to fetch the source code' : (cfg.cdnUrl||meta.cdnUrl) ? '← Click "Load from CDN" above to fetch the source code' : '← Click "Try CDN fallback" above'}
          </div>
        </div>
      </div>`;
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    document.body.appendChild(overlay);
  };

  window.__v3_loadModuleSourceCdn = async function(modName, url) {
    const el = document.getElementById('v3-source-code');
    if (!el || !url) return;
    el.textContent = `Fetching ${url}…`;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const code = await r.text();
      el.textContent = code;
      const copyBtn = document.createElement('button');
      copyBtn.textContent = '📋 Copy Source';
      copyBtn.style.cssText = 'position:sticky;top:0;float:right;background:var(--c-accent);border:none;color:#000;font-weight:700;font-size:10px;border-radius:4px;padding:3px 10px;cursor:pointer;margin-bottom:4px';
      copyBtn.onclick = () => { navigator.clipboard?.writeText?.(code); copyBtn.textContent='✓ Copied!'; setTimeout(()=>copyBtn.textContent='📋 Copy Source',1500); };
      el.insertBefore(copyBtn, el.firstChild);
    } catch(e) { el.textContent = 'Error: ' + e.message; }
  };

  window.__v3_loadModuleSource = async function(modName, txid) {
    const el = document.getElementById('v3-source-code');
    if (!el || !txid) return;
    el.textContent = `Fetching ${txid.slice(0,16)}… from blockchain…`;
    try {
      const r = await fetch(`/api/woc?path=/tx/${txid}/hex`).catch(()=>null)
             || await fetch(`/api/tx?txid=${txid}`).catch(()=>null);
      const hex = (await r.text()).trim().replace(/^"|"$/g,'');
      const bytes = new Uint8Array(hex.match(/.{2}/g).map(b=>parseInt(b,16)));
      const text = new TextDecoder().decode(bytes);
      // Extract JS code from CD| record
      const cdIdx = text.indexOf('CD|');
      if (cdIdx >= 0) {
        const payload = text.slice(cdIdx);
        const parts = payload.split('|');
        const code = parts.slice(4).join('|');
        el.textContent = code;
        // Copy button
        const copyBtn = document.createElement('button');
        copyBtn.textContent = '📋 Copy Source';
        copyBtn.style.cssText = 'position:sticky;top:0;float:right;background:var(--c-accent);border:none;color:#000;font-weight:700;font-size:10px;border-radius:4px;padding:3px 10px;cursor:pointer;margin-bottom:4px';
        copyBtn.onclick = () => { navigator.clipboard?.writeText?.(code); copyBtn.textContent='✓ Copied!'; setTimeout(()=>copyBtn.textContent='📋 Copy Source',1500); };
        el.insertBefore(copyBtn, el.firstChild);
      } else {
        el.textContent = 'Could not find CD| record in TX';
      }
    } catch(e) { el.textContent = 'Error: ' + e.message; }
  };

  // ── Soul viewer ───────────────────────────────────────────────────────────
  // knownSouls is defined inside __v3_showSource closure, re-define here for standalone access
  const _SOUL_MAP = {
    'main':       { emoji:'🐚', summary:'Shell: bc.* services, routing, Pro mode, module loading' },
    'build-app':  { emoji:'🏗️', summary:'App builder: browse/publish/deploy, MODULE_SPEC, ATP boost, chunking' },
    'outbox':     { emoji:'📤', summary:'TX queue: draft states, types, history, auto-policy' },
    'inbox':      { emoji:'📥', summary:'BT messaging: ECIES-DH encrypt, UMS push, Sent, read receipts' },
    'profile':    { emoji:'👤', summary:'PF record: pixel logo 64×64, eciesPub, tabs: Mine/Browse/View' },
    'taskboard':  { emoji:'✅', summary:'TK marketplace: post tasks, bid, lifecycle TK→TR→TC2/DR2' },
    'social':     { emoji:'💬', summary:'GP feed: geo posts, REACT|, comments, market snapshot' },
    'contacts':   { emoji:'👥', summary:'Local-first contacts: localStorage, import from chain, groups' },
    'policy':     { emoji:'🛡', summary:'Outbox auto-sign policy: global/per-entity mode+caps' },
    'run-agent':  { emoji:'🤖', summary:'AG declarations: name/instruction/filters, bc_v3_my_agents' },
    'mindmap':    { emoji:'🗺', summary:'Flows — on-chain processes: money, roles, signatures, contracts' },
    'tamagotchi': { emoji:'🥚', summary:'ZK on-chain pet: mint flow, worker, admin panel, UMS fast path' },
    'pixel':      { emoji:'🎨', summary:'625 sCrypt UTXO plots: paint/rent/buy, pixel-ws CF DO, admin panel' },
    'dns':        { emoji:'🌐', summary:'DNS names: two-level sha256, SELL/XFER, content subscriptions, /d/ prefix' },
    'discover':   { emoji:'🔍', summary:'Discovery: GP/AG/Apps map with geohash, Leaflet integration' },
    'bookstore':  { emoji:'📚', summary:'Book store: state-coin listings, ECIES key delivery, worker delegation' },
    'facebox':    { emoji:'👁', summary:'Face identity wallet: SimHash 62-bit → BIP32 derivation → BSV P2PKH address. LIVE/PHOTO/SCAN modes.' },
    'kb':         { emoji:'🧠', summary:'Knowledge Base: period-keyed encrypted content, EK_GRANT subscription, Admin panel' },
  };

  window.__v3_showSoul = function(modName) {
    const info = _SOUL_MAP[modName] || { emoji:'📄', summary: modName };
    const lq = window.__LQ__;
    const txid = lq?.manifest?.[modName] || null;
    const mod  = window.BitClawV2Modules?.[modName.replace('-','_')] || window.BitClawV2Modules?.[modName];
    const meta = mod?.meta || {};
    const spec = meta.spec || '';  // build-app has MODULE_SPEC in meta.spec
    // Soul content: meta.soul (direct) OR meta.deepLinks.soul (legacy location in some modules)
    const soulText = meta.soul || meta.deepLinks?.soul || null;

    document.getElementById('v3-soul-modal')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'v3-soul-modal';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:10001;background:rgba(0,0,0,.8);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:30px 20px';
    overlay.innerHTML = `
      <div style="background:var(--c-bg,#080c14);border:1px solid rgba(124,58,237,.4);border-radius:12px;width:100%;max-width:720px;max-height:85vh;overflow:hidden;display:flex;flex-direction:column">
        <div style="background:rgba(124,58,237,.15);padding:12px 16px;display:flex;align-items:center;gap:10px;border-bottom:1px solid rgba(124,58,237,.3);flex-shrink:0">
          <span style="font-size:20px">${info.emoji}</span>
          <div style="flex:1">
            <div style="font-weight:700;font-size:14px;color:#c4b5fd">${meta.title||modName} — Soul</div>
            <div style="font-size:10px;color:rgba(196,181,253,.5)">${info.summary}</div>
          </div>
          ${txid ? `<a href="https://whatsonchain.com/tx/${txid}" target="_blank" rel="noopener" style="font-size:10px;color:#a78bfa;text-decoration:none;flex-shrink:0">↗ TX</a>` : ''}
          <button onclick="document.getElementById('v3-soul-modal').remove()" style="background:transparent;border:none;color:#8b949e;font-size:18px;cursor:pointer;padding:2px 6px;flex-shrink:0">✕</button>
        </div>
        <div style="padding:14px 16px;overflow-y:auto;flex:1">
          ${soulText ? `
          <!-- Full soul from meta.soul (embedded in module on blockchain) -->
          <div style="position:relative">
            <button onclick="navigator.clipboard?.writeText?.(window.BitClawV2Modules?.[${jsq(modName)}]?.meta?.soul||window.BitClawV2Modules?.[${jsq(modName.replace('-','_'))}]?.meta?.soul||'');this.textContent='✓ Copied';setTimeout(()=>this.textContent='📋 Copy',1500)"
              style="position:absolute;top:6px;right:6px;background:rgba(124,58,237,.3);border:1px solid rgba(124,58,237,.5);color:#c4b5fd;border-radius:4px;padding:2px 8px;font-size:9px;cursor:pointer;font-family:inherit;z-index:1">📋 Copy</button>
            <pre id="soul-md-${modName}" style="background:rgba(10,10,20,.6);border:1px solid rgba(124,58,237,.2);border-radius:8px;padding:14px;font-size:11px;color:#c4b5fd;white-space:pre-wrap;word-break:break-word;line-height:1.65;margin:0;font-family:'JetBrains Mono','Fira Code',monospace;max-height:60vh;overflow-y:auto"></pre>
          </div>
          <script>
          (function(){
            const pre = document.getElementById('soul-md-${modName}');
            if(!pre) return;
            const raw = ${JSON.stringify(soulText)};
            // Minimal markdown-to-styled rendering (headings, code, bold, lists)
            pre.innerHTML = raw
              .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
              .replace(/^(#{1}) (.+)$/gm,'<span style="color:#e2e8f0;font-size:14px;font-weight:700">$2</span>')
              .replace(/^(#{2}) (.+)$/gm,'<span style="color:#c4b5fd;font-size:12px;font-weight:700">$2</span>')
              .replace(/^(#{3}) (.+)$/gm,'<span style="color:#a78bfa;font-size:11px;font-weight:700">$2</span>')
              .replace(/\`\`\`[\w]*\n?([\s\S]*?)\`\`\`/gm,'<span style="display:block;background:rgba(0,0,0,.4);border-radius:4px;padding:8px;margin:4px 0;color:#94a3b8;font-size:10px">$1</span>')
              .replace(/\`([^\`]+)\`/g,'<code style="background:rgba(124,58,237,.2);color:#a78bfa;border-radius:3px;padding:0 3px">$1</code>')
              .replace(/\*\*([^*]+)\*\*/g,'<strong style="color:#e2e8f0">$1</strong>')
              .replace(/^(\| .+)$/gm,'<span style="display:block;font-size:10px;color:#7c8a9e">$1</span>')
              .replace(/^(- .+)$/gm,'<span style="display:block;padding-left:8px">$1</span>')
              .replace(/^(✅|❌|⚠️|🔑|📝|📤|📦|🗺|🌐|⚡|🔐|📎|🕐|🔗|👤|✅|🥚|🎨).+$/gm,'<span style="display:block">$&</span>');
          })();
          </scr` + `ipt>
          ` : `
          <!-- No meta.soul: module not yet loaded or soul not embedded -->
          <div style="background:rgba(124,58,237,.07);border:1px solid rgba(124,58,237,.2);border-radius:6px;padding:12px">
            <div style="font-size:11px;color:#c4b5fd;font-weight:600;margin-bottom:8px">${info.emoji} ${meta.title||modName}</div>
            <div style="font-size:12px;color:rgba(196,181,253,.8);line-height:1.6">${info.summary}</div>
            ${meta.version ? `<div style="margin-top:8px;font-size:10px;color:rgba(196,181,253,.4)">version ${meta.version}</div>` : ''}
          </div>
          <div style="margin-top:10px;font-size:11px;color:rgba(196,181,253,.5)">
            💡 No soul embedded in this module.<br>
            Add <code style="color:#7c3aed;font-size:10px">meta.soul</code> to the module's code — it will ship to the blockchain along with it.
          </div>`}
          ${spec ? `
          <div style="margin-top:10px">
            <div style="font-size:10px;color:rgba(196,181,253,.5);font-weight:600;margin-bottom:6px">EMBEDDED SPEC</div>
            <pre style="background:rgba(0,0,0,.4);border-radius:6px;padding:8px;font-size:10px;color:#94a3b8;white-space:pre-wrap;max-height:200px;overflow-y:auto">${spec.slice(0,2000)}${spec.length>2000?'\n…':''}</pre>
          </div>` : ''}
        </div>
      </div>`;
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    document.body.appendChild(overlay);
  };

  /* ── HTML escape helper ─────────────────────────────────────────────────── */
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return _escHtml(JSON.stringify(String(v ?? ''))); }
  function _escHtml(s) { return String(s === 0 ? 0 : s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  function _launchHref(txid) { return '/liquid_fast?tx=' + encodeURIComponent(txid); }
  const _marketCache = { at: 0, snapshot: null };

  async function _getPendingDraft(id) {
    if (!id) return null;
    if (typeof bc.approvals.getDraft === 'function') {
      try { return await bc.approvals.getDraft(id); } catch {}
    }
    const pending = await bc.approvals.listPending().catch(() => []);
    return pending.find(d => d.id === id) || null;
  }

  async function _updatePendingDraft(id, patch) {
    if (!id) return null;
    if (typeof bc.approvals.updateDraft === 'function') {
      try { return await bc.approvals.updateDraft(id, patch); } catch {}
    }
    const current = await _getPendingDraft(id);
    if (!current) return null;
    const next = typeof patch === 'function' ? patch({ ...current }) : { ...current, ...(patch || {}) };
    if (!next) return null;
    if (typeof bc.approvals.rejectDraft === 'function' && typeof bc.approvals.addDraft === 'function') {
      await bc.approvals.rejectDraft(id);
      bc.approvals.addDraft(next);
      return next;
    }
    return null;
  }

  /* ── Workflow gates: auto-wait + conf-gated sequence steps ─────────────────
   * Этап 1 (docs/plans/mindmap-workflow-ui-plan.md). Wait-type drafts used to
   * advance only via the manual "Check Chain"/"Mark Done" buttons, so an
   * unattended bundle stalled at its first wait step. Now:
   *   • UMS fast path: watchAnchor on the wait address → re-check on push
   *   • poll fallback every 3 min (WS down / missed push)
   *   • waitCondition.timeout enforcement (< 1e8 = seconds, else ms)
   *   • conf-gated steps (meta.requireConf + meta.awaitConfTxid set by
   *     core.js markSent) unblock once the prev txid has enough confirmations
   */
  /* ── Lazy contract_step materialization (v2 plan Фаза 2.2) ─────────────────
   * A bundle's `type:'contract_step'` draft (mindmap.js _buildDraft) is a
   * DEFERRED placeholder — contractName/methodName/paramMapping/conditions live
   * in draft.contractStep, no record. Unlike the DOCSIG check above, this is NOT
   * a security gate, so lazy-loading the CDN engine here is fine (same trust
   * model mindmap.js already uses for it) — but it must not depend on the
   * MindMap tab ever having been mounted, or a headless/outbox-only session
   * could never advance a bundle containing one of these. `_loadModule` (module
   * registry above) already does the CDN-hotfix/on-chain/integrity-verified
   * fetch dance for any named module — reuse it instead of duplicating a bare
   * <script src> loader (mindmap.js's own _ensureWorkflowEngine predates this
   * shared loader and doesn't go through the integrity check it does).
   */
  async function _ensureContractWorkflowEngine() {
    if (window.BitClawContractWorkflow) return true;
    try { await _loadModule('contract-workflow'); } catch {}
    return !!window.BitClawContractWorkflow;
  }

  // MindMap boards are plain JSON in localStorage (private boards are decrypted
  // into this same array once loaded in a session — see mindmap.js KEYS.boards).
  // Reading it directly here (rather than depending on mindmap.js's in-memory
  // state) is exactly what lets materialization work with no MindMap tab open.
  function _mmReadBoard(boardId) {
    try {
      const boards = JSON.parse(localStorage.getItem('bc_v3_mindmap_boards_v1') || '[]');
      return (Array.isArray(boards) ? boards : []).find(b => b.id === boardId) || null;
    } catch { return null; }
  }

  async function _materializeContractStep(draft) {
    const cs = draft.contractStep;
    if (!cs) throw new Error('contract step spec missing on this draft');
    // A1 (flows-contract-chains-fix-plan) — belt-and-suspenders: substitution
    // happens in core.js's _oResolvePlaceholders when the predecessor step is
    // marked sent, but if that predecessor hasn't sent yet the literal
    // '{{...}}' would otherwise survive into executeWorkflowStep and get
    // treated as a truthy instanceTxid (fetchTx fails, step silently falls
    // into the intent branch with a garbage contractUtxo). Refuse loudly
    // instead — same principle broadcastDraft already applies to record.
    if (String(cs.instanceTxid || '').includes('{{')) {
      throw new Error("instanceTxid did not resolve: the step that creates this instance hasn't been sent yet");
    }
    const brd = _mmReadBoard(draft.meta?.boardId);
    if (!brd) throw new Error('board data unavailable — open MindMap once for this board, then retry');
    const node = (brd.nodes || []).find(n => n.id === draft.meta?.nodeId);
    if (!node) throw new Error('node not found on the board — it may have been deleted or renamed');
    const ok = await _ensureContractWorkflowEngine();
    if (!ok || !window.BitClawContractWorkflow?.executeWorkflowStep) throw new Error('contract-workflow engine unavailable');
    // Reflect the EXACT spec this bundle step was compiled with onto a transient
    // node copy, rather than trusting the live board node's current actionSpec
    // (which may have been edited since compile time) — same "compiled state is
    // frozen" principle the rest of a bundle already relies on.
    const transientNode = {
      ...node,
      actionSpec: JSON.stringify({
        kind: cs.kind, contractName: cs.contractName, methodName: cs.methodName,
        contractNodeId: cs.contractNodeId, instanceTxid: cs.instanceTxid,
        conditions: cs.conditions, paramMapping: cs.paramMapping, executeMode: cs.executeMode,
      }),
    };
    const res = await window.BitClawContractWorkflow.executeWorkflowStep(transientNode, brd, bc);
    if (!res?.executed) throw new Error(res?.reason || 'contract step conditions not met yet — check ⛓ Contracts on the board');
    if (!res.draftId) throw new Error('engine did not return the materialized draft id');
    await bc.outbox.update(res.draftId, prev => ({ ...prev, meta: { ...(prev?.meta || {}), materializedFrom: draft.id } }));
    return res;
  }

  /* DOCSIG verification for wait gates (waitCondition.verify === 'docsig') —
   * self-contained copy of contract-workflow.js verifyDocSigRecord: the shell
   * must not depend on a lazily-CDN-loaded module for a security gate. Keep
   * the two in sync. Record: DOCSIG|1|docHash|signer|pubKey|sigDER|label|ts;
   * signed message: sha256('BITCLAW_DOCSIG|v1|<docHash>|<signer>|<ts>'). */
  function _verifyDocSigRecord(rec) {
    const SDK = bc.util?.sdk;
    const p = String(rec || '').split('|');
    if (p[0] !== 'DOCSIG' || p[1] !== '1' || p.length < 8 || !SDK?.ECDSA) return { ok: false };
    try {
      const docHash = p[2], signerAddr = p[3], pubKeyHex = p[4], sigHex = p[5], ts = p[7];
      const pubKey = SDK.PublicKey.fromString(pubKeyHex);
      if (pubKey.toAddress().toString() !== signerAddr) return { ok: false, signerAddr, docHash };
      const msgHash = SDK.Hash.sha256('BITCLAW_DOCSIG|v1|' + docHash + '|' + signerAddr + '|' + ts);
      const ok = SDK.ECDSA.verify(new SDK.BigNumber(msgHash), SDK.Signature.fromDER(sigHex, 'hex'), pubKey);
      return { ok: !!ok, signerAddr, docHash };
    } catch { return { ok: false }; }
  }

  // v2 plan Фаза 2.4 — state-gated wait: unlike every other wait kind, this one
  // doesn't watch for a record type at an address at all — it decodes a
  // contract's CURRENT state and compares one field. Closes Appendix A finding
  // #2 (wait ↛ contract state) and gives the undocumented "condition-node →
  // MM_TRIGGER → wait" hack a direct path.
  // cond = { verify:'state', instanceRef:'<nodeId|txid>', boardId?, contractName,
  //          field, op, value }
  // W6.3 (round-4 plan) — prefer the contracts-indexer's already-tracked HEAD
  // (bc.data.fetch('contracts') → state[instanceId].headTxid/lastLocking)
  // over a fresh fetchTx(instanceTxid) of THIS step's own instanceTxid, which
  // may have been compiled once and never refreshed — if the instance has
  // since been spent to a new UTXO, that frozen txid's own vout[0] may no
  // longer even BE the contract. The indexer tracks the CURRENT head
  // regardless of which txid this step happens to carry, so using it sidesteps
  // that staleness entirely instead of just re-fetching the same stale data
  // faster. Matched ONLY by exact equality on genesisTxid/headTxid — never a
  // fuzzy/derived match, since a wrong match here would silently evaluate the
  // condition against the WRONG contract instance. This only resolves the
  // instance if it was EITHER never spent (genesisTxid match) or its
  // instanceTxid still equals the CURRENT head (headTxid match) — an instance
  // that's moved through several intermediate heads since this step's
  // instanceTxid was compiled isn't covered (would need the indexer's full
  // call-history chain, out of scope for this bounded pass); the fallback
  // below still resolves that case exactly as before, just without the
  // freshness win.
  async function _stateWaitResolveLocking(instanceTxid) {
    try {
      const snap = await bc.data?.fetch?.('contracts');
      const stateMap = snap?.state || {};
      const hit = Object.values(stateMap).find(h => h && !h.stale && h.lastLocking && (h.genesisTxid === instanceTxid || h.headTxid === instanceTxid));
      if (hit) return { locking: hit.lastLocking, headTxid: hit.headTxid || instanceTxid, fromIndexer: true };
    } catch {}
    const tx = await bc.v2data.fetchTx(instanceTxid).catch(() => null);
    return { locking: tx?.vout?.[0]?.scriptPubKey?.hex || '', headTxid: instanceTxid, fromIndexer: false };
  }
  async function _evalStateWaitCondition(cond) {
    try {
      let instanceTxid = String(cond.instanceRef || '');
      if (!/^[0-9a-f]{64}$/i.test(instanceTxid)) {
        // Not a raw txid — treat instanceRef as a board nodeId and resolve its
        // txRef, same board-lookup _materializeContractStep uses (Фаза 2.2).
        const brd = _mmReadBoard(cond.boardId);
        const node = brd && (brd.nodes || []).find(n => n.id === instanceTxid);
        instanceTxid = node?.txRef?.txid || (node?.entityRef?.length === 64 ? node.entityRef : '') || '';
      }
      if (!/^[0-9a-f]{64}$/i.test(instanceTxid)) return { met: false, matches: [], reason: 'no resolvable contract instance yet' };
      const { locking, headTxid } = await _stateWaitResolveLocking(instanceTxid);
      if (!locking) return { met: false, matches: [], reason: 'contract instance TX not found yet' };
      const ok = await _ensureContractWorkflowEngine();
      const CWF = ok ? window.BitClawContractWorkflow : null;
      const adapter = CWF ? await CWF.ensureAdapter(cond.contractName || '') : null;
      if (!adapter?.decodeState || !CWF?.compareValues) return { met: false, matches: [], reason: 'adapter unavailable' };
      const state = adapter.decodeState(locking);
      const val = state?.[cond.field];
      if (val === undefined) return { met: false, matches: [], reason: `field '${cond.field}' not in state` };
      const met = CWF.compareValues(val, cond.op, cond.value);
      // matches carries the instance txid (not a record) so _autoCompleteWait's
      // matches[0].txid still becomes this step's txid / {{prev.txid}} value —
      // there is no "record" here, so step.extract's from:'rec'/'recjson' won't
      // resolve anything for a state-wait (from:'txid' still works fine).
      // headTxid (not the possibly-stale instanceTxid) so a downstream
      // {{prev.txid}} reference gets the CURRENT head when the indexer path hit.
      return { met, matches: met ? [{ rec: '', txid: headTxid }] : [] };
    } catch (e) { return { met: false, matches: [], reason: e?.message || 'state-wait error' }; }
  }

  // Browser signer attribution is centralized in core.js.
  // With `expected`, a record that does not even claim that signer costs no read; an unreadable coin throws (the wait stays unmet).
  async function _txSenderAddr(tx, expected) {
    const claimed = bc.txEnvelope?.senderAddr?.(tx) || null;
    return !claimed || (expected && claimed !== expected) ? claimed : bc.txEnvelope.provenSender(tx);
  }

  // W4.1 (product-round4-workflow-completeness-plan.md) — self-contained
  // 1Sat inscription parser, browser mirror of infra/lib/token-holding.mjs
  // (same ~15-line grammar; a THIRD deliberate copy, not a cross-module
  // import — shell.js can't assume contracts.js is loaded, it's a lazy
  // module, and infra/lib is Node-only). See token-holding.mjs's header for
  // the full reasoning on why this is chain-only (no ordinals-indexer
  // dependency) and why proto:'ordinal' gates on a content-fingerprint
  // instead of an outpoint (transfer-invariant — no provenance walk needed).
  function _readScriptPush1Sat(hex, pos) {
    let p = pos; const op = parseInt(hex.slice(p * 2, p * 2 + 2), 16); p += 1;
    let len = 0;
    if (op < 0x4c) len = op;
    else if (op === 0x4c) { len = parseInt(hex.slice(p * 2, p * 2 + 2), 16); p += 1; }
    else if (op === 0x4d) { len = parseInt(hex.slice(p * 2, p * 2 + 2), 16) | (parseInt(hex.slice(p * 2 + 2, p * 2 + 4), 16) << 8); p += 2; }
    else if (op === 0x4e) { len = parseInt(hex.slice(p * 2, p * 2 + 8).match(/../g).reverse().join(''), 16); p += 4; }
    else return { dataHex: '', next: pos, op };
    const dataHex = hex.slice(p * 2, (p + len) * 2); p += len;
    return { dataHex, next: p, op };
  }
  function _hexUtf8_1sat(h) {
    try { return new TextDecoder().decode(new Uint8Array(String(h || '').match(/../g).map(x => parseInt(x, 16)))); }
    catch { return ''; }
  }
  function _parseInscription1Sat(scriptHex) {
    let hex = String(scriptHex || '').toLowerCase();
    if (hex.startsWith('63036f726451')) hex = '00' + hex; // WOC drops the leading OP_FALSE
    if (!hex.startsWith('0063036f726451')) return null;    // OP_FALSE OP_IF "ord" OP_1
    let pos = 7;
    const ct = _readScriptPush1Sat(hex, pos); pos = ct.next;
    if (parseInt(hex.slice(pos * 2, pos * 2 + 2), 16) === 0x00) pos += 1; // separator OP_0
    const body = _readScriptPush1Sat(hex, pos);
    const contentType = _hexUtf8_1sat(ct.dataHex);
    let json = null;
    if (contentType.startsWith('application/bsv-20') || contentType.startsWith('text/plain')) {
      try { json = JSON.parse(_hexUtf8_1sat(body.dataHex)); } catch {}
    }
    return { contentType, contentHex: body.dataHex, json };
  }
  // djNft / P16 song: an application/json inscription whose "p" is "p16"
  // (docs/reviews/p16-liquid-module-nft-2026-11-12.md §2.2, §6.1).
  // Bonsai: an application/json inscription whose "p" is "bonsai" (docs/plans/bonsai-plan-2026-11-20.md §2.6)
  function _isBonsaiInscription(scriptHex) {
    const insc = _parseInscription1Sat(scriptHex);
    if (!insc || !String(insc.contentType || '').startsWith('application/json')) return false;
    try { const j = JSON.parse(_hexUtf8_1sat(insc.contentHex)); return !!j && typeof j === 'object' && j.p === 'bonsai'; } catch { return false; }
  }
  function _isP16Inscription(scriptHex) {
    const insc = _parseInscription1Sat(scriptHex);
    if (!insc || !String(insc.contentType || '').startsWith('application/json')) return false;
    // 'p16' (a P16 song), 'nau' (a NAUTILUS song: the inscription names the txids of its NAU_TAPE records) or 'ses' (a djNft
    // session: every device's song, the mix and the scenes), else false
    try { const j = JSON.parse(_hexUtf8_1sat(insc.contentHex)); return !!j && typeof j === 'object' && (j.p === 'p16' ? 'p16' : j.p === 'nau' ? 'nau' : j.p === 'ses' ? 'ses' : false); } catch { return false; }
  }
  async function _scanOrdinals1Sat(addr) {
    const out = [];
    let unspent = [];
    try { unspent = await bc.v2data.wocGet('/address/' + addr + '/unspent', { fresh: true }); } catch {}
    if (!Array.isArray(unspent)) unspent = [];
    const seen = new Set(); // `${txid}:${vout}`
    const candidates = unspent
      .filter(u => Number(u.value) <= 100000)
      .sort((a, b) => Number(a.value) - Number(b.value))
      .slice(0, 60)
      .map(u => ({ txid: u.tx_hash || u.txid, vout: Number(u.tx_pos ?? u.vout ?? 0) }))
      .filter(c => c.txid);
    for (const c of candidates) seen.add(c.txid + ':' + c.vout);

    // /unspent (WOC's own AND Bitails', confirmed by direct cross-check —
    // this is NOT the already-documented 0-conf staleness gotcha, it holds
    // for outputs with 24+ confirmations too) never lists an inscription
    // envelope's 1-sat output at all — the whole class of output gets
    // classified 'nonstandard' by these indexers' own script-type
    // detection and appears to be excluded from /unspent unconditionally,
    // not just while unconfirmed. Confirmed live: a wallet holding a real,
    // 24-confirmation, still-unspent BSV-20 mint (verified directly via
    // POST /utxos/spent, which DOES report it correctly) was invisible to
    // this function entirely, so _checkTokenHolding silently returned
    // met:false for a wallet that genuinely held the token — a real
    // false-negative in the token-gated workflow feature. Fixed by ALSO
    // scanning the address's full tx history for candidate outputs (which
    // /history returns regardless of the receiving script's classified
    // type, since it's indexed by txid/address involvement, not by
    // script-type), then batch-verifying real spent status via the same
    // POST /utxos/spent endpoint pixel.js's _resolveHead already trusts for
    // exactly this reason — /unspent's LISTING is unreliable, but WOC's
    // direct per-outpoint spent-check is not.
    try {
      // FIXED 2026-07-22 (custom-controlled-tokens live-test round): this was
      // a bare wocGet('/history') call — WOC's plain /history endpoint does
      // NOT include a not-yet-confirmed broadcast (same "missing zeroConf"
      // bug class already found+fixed in inbox.js's recipient scan and kb.js
      // — see bc.v2data.fetchHistory's own banner comment). Confirmed live:
      // a wallet that had JUST minted a real BSV20V2 token (0-conf) showed
      // "holding 0"/"not eligible" on wf-invite.js's token_holder eligibility
      // check for its own freshly-minted asset, because this exact scan
      // never looked at the mempool. bc.v2data.fetchHistory(addr,
      // {zeroConf:true}) merges in '/unconfirmed/history' the same way every
      // other zeroConf-aware caller in this file already does.
      const hist = await bc.v2data.fetchHistory(addr, { fresh: true, zeroConf: true });
      const histTxids = (Array.isArray(hist) ? hist : []).map(h => h.tx_hash || h.txid).filter(Boolean).slice(0, 100);
      const SDK = bc.util && bc.util.sdk;
      const expectedTailHex = SDK ? new SDK.P2PKH().lock(addr).toHex().toLowerCase() : null;
      const historyCandidates = [];
      for (const txid of histTxids) {
        const tx = await bc.v2data.fetchTx(txid).catch(() => null);
        if (!tx?.vout) continue;
        for (let vout = 0; vout < tx.vout.length; vout++) {
          if (seen.has(txid + ':' + vout)) continue;
          const scriptHex = String(tx.vout[vout]?.scriptPubKey?.hex || '').toLowerCase();
          if (!scriptHex) continue;
          // Only outputs actually paying THIS address (envelope script's
          // trailing P2PKH tail must match) — a history entry touches many
          // outputs that aren't ours (change to other parties, etc.).
          if (expectedTailHex && !scriptHex.endsWith(expectedTailHex)) continue;
          if (!_parseInscription1Sat(scriptHex)) continue;
          seen.add(txid + ':' + vout);
          historyCandidates.push({ txid, vout, scriptHex });
        }
      }
      if (historyCandidates.length) {
        let spentRes = [];
        try {
          // Direct WOC call (same as pixel.js's _resolveHead/_filterActuallySpent)
          // rather than the /api/woc GET-oriented proxy — unverified whether
          // it forwards POST bodies for this endpoint.
          const r = await fetch('https://api.whatsonchain.com/v1/bsv/main/utxos/spent', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ utxos: historyCandidates.map(c => ({ txid: c.txid, vout: c.vout })) }),
          });
          if (r.ok) spentRes = await r.json();
        } catch {}
        for (let i = 0; i < historyCandidates.length; i++) {
          if (!spentRes[i]?.spentIn) candidates.push(historyCandidates[i]);
        }
      }
    } catch {}

    for (const u of candidates) {
      const txid = u.txid; const vout = u.vout;
      if (!txid) continue;
      const scriptHex = u.scriptHex || (await bc.v2data.fetchTx(txid).catch(() => null))?.vout?.[vout]?.scriptPubKey?.hex || '';
      const insc = _parseInscription1Sat(scriptHex);
      if (!insc) continue;
      if (insc.json && (insc.json.p === 'bsv-20' || insc.json.p === 'bsv20')) {
        const op = insc.json.op || '';
        const id = insc.json.id || (op.includes('deploy') ? (txid + '_' + vout) : '');
        // txid/vout are additive (GorillaPool provenance cross-check below) —
        // pre-existing callers only ever read kind/id/sym/amt.
        out.push({ kind: 'ft', id, sym: insc.json.sym || insc.json.tick || '', amt: insc.json.amt || '0', txid, vout });
      } else {
        // contentType/outpoint are additive (C4 token-gate picker display) —
        // _checkTokenHolding only ever reads kind/contentHex/id/sym/amt.
        out.push({ kind: 'nft', contentHex: insc.contentHex, contentType: insc.contentType || '', outpoint: txid + ':' + vout, txid, vout });
      }
    }
    return out;
  }
  // ── Provenance cross-check (docs/plans/token-holding-provenance-gorillapool-crosscheck-2026-07-22.md) ──
  // _scanOrdinals1Sat/_checkTokenHolding above only verify "does a UTXO's
  // inscription TEXT match this assetId" — zero verification that the
  // inscription is a genuine descendant of the real genesis mint. A forged
  // {"p":"bsv-20","op":"transfer","id":"<real-id>",...} inscription on an
  // attacker's own 1-sat output would otherwise pass. GorillaPool's own
  // indexer (already registered as the 'bsv20-index' bc.net service, used
  // today only for balance DISPLAY in contracts.js) walks the real transfer
  // chain and answers "who currently owns this exact outpoint" — cheap,
  // free, per-outpoint cross-check layered ON TOP of (not instead of) the
  // raw scan above, which still does the candidate discovery.
  //
  // Verdicts:
  //   'confirmed'  — GorillaPool agrees: owner === claimAddr, still unspent.
  //   'disagree'   — GorillaPool ACTIVELY contradicts (different owner, or
  //                  shows already spent) — most conservative reading: don't
  //                  grant, this is exactly the forged-inscription case this
  //                  fix exists to catch.
  //   'trust-raw'  — GorillaPool unreachable/errored, OR responded but has
  //                  no affirmative opinion (owner untracked/null with no
  //                  spend) — never let a 3rd-party outage make a real
  //                  holder ineligible, fall back to trusting the raw scan
  //                  exactly as it worked before this fix. Always logged
  //                  (console), never silent, so a future debugging session
  //                  can tell which path was taken.
  async function _gorillaTxoCrossCheck(txid, vout) {
    const base = (bc.net?.getServiceUrl?.('bsv20-index') || 'https://ordinals.gorillapool.io').replace(/\/+$/, '');
    const outpoint = txid + '_' + vout;
    const url = base + '/api/txos/' + outpoint;
    try {
      const r = await fetch('/api/fetch?url=' + encodeURIComponent(url), { cache: 'no-store' });
      if (!r.ok) {
        console.warn('[token-holding] GorillaPool cross-check HTTP', r.status, 'for', outpoint, '— falling back to trusting the raw scan');
        return { status: 'unreachable' };
      }
      const data = await r.json();
      return { status: 'ok', owner: data?.owner || null, spend: data?.spend || '' };
    } catch (e) {
      console.warn('[token-holding] GorillaPool cross-check unreachable for', outpoint, '— falling back to trusting the raw scan:', e?.message || e);
      return { status: 'unreachable' };
    }
  }
  function _gorillaVerdict(cc, claimAddr) {
    if (!cc || cc.status !== 'ok') return 'trust-raw';
    if (cc.owner && cc.owner !== claimAddr) return 'disagree';
    if (cc.spend) return 'disagree';
    if (cc.owner === claimAddr) return 'confirmed';
    return 'trust-raw'; // owner untracked/null, no spend — inconclusive, not an active contradiction
  }
  // Cross-checks one candidate outpoint against GorillaPool and reports what
  // to do with it: {accept:boolean, verdict}. Logs every non-'confirmed'
  // outcome (visible fallback/disagreement, per the plan's explicit
  // requirement) but never throws — caller always gets a decision.
  async function _gorillaGate(item, claimAddr, label) {
    if (!item.txid || !Number.isFinite(item.vout)) return { accept: true, verdict: 'trust-raw' };
    const cc = await _gorillaTxoCrossCheck(item.txid, item.vout).catch(() => ({ status: 'unreachable' }));
    const verdict = _gorillaVerdict(cc, claimAddr);
    const outpoint = item.txid + '_' + item.vout;
    if (verdict === 'disagree') {
      console.warn('[token-holding] GorillaPool DISAGREES with raw scan for', label, outpoint,
        '— claimed address', claimAddr, 'GorillaPool owner', cc.owner, 'spend', cc.spend || '(none)', '— excluding candidate');
      return { accept: false, verdict };
    }
    if (verdict === 'trust-raw') {
      console.info('[token-holding] GorillaPool cross-check inconclusive/unreachable for', label, outpoint, '— trusting raw scan (existing behavior)');
    }
    return { accept: true, verdict };
  }
  async function _sha256HexOfContentHex(contentHex) {
    const bytes = new Uint8Array((String(contentHex || '').match(/../g) || []).map(x => parseInt(x, 16)));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  // Browser mirror of infra/lib/token-holding.mjs's checkTokenHolding — MUST
  // stay in lockstep (same proto semantics, same case-folding) or a headless
  // runner and a browser tab could disagree on whether the exact same
  // claimed address/asset satisfies the gate.
  async function _checkTokenHolding(addr, cond) {
    const proto = cond?.proto === 'ordinal' ? 'ordinal' : 'bsv20';
    const assetId = String(cond?.assetId || '').trim().toLowerCase();
    if (!addr || !assetId) return { met: false, amount: 0 };
    const min = Math.max(1, Number(cond?.min) || 1);
    let held = [];
    try { held = await _scanOrdinals1Sat(addr); } catch { held = []; }
    if (proto === 'bsv20') {
      let amount = 0n;
      for (const item of held) {
        if (item.kind !== 'ft') continue;
        const key = String(item.id || item.sym || '').toLowerCase();
        const symKey = String(item.sym || '').toLowerCase();
        if (key !== assetId && symKey !== assetId) continue;
        // Provenance cross-check (see _gorillaGate above) — only count this
        // candidate toward the balance if GorillaPool's own transfer-chain-
        // aware indexer doesn't actively contradict it.
        const gate = await _gorillaGate(item, addr, 'bsv20').catch(() => ({ accept: true, verdict: 'trust-raw' }));
        if (!gate.accept) continue;
        try { amount += BigInt(item.amt || '0'); } catch {}
      }
      const amt = Number(amount);
      return { met: amt >= min, amount: amt };
    }
    for (const item of held) {
      if (item.kind !== 'nft' || !item.contentHex) continue;
      let fp = ''; try { fp = await _sha256HexOfContentHex(item.contentHex); } catch {}
      if (fp !== assetId) continue;
      const gate = await _gorillaGate(item, addr, 'ordinal').catch(() => ({ accept: true, verdict: 'trust-raw' }));
      if (!gate.accept) continue;
      return { met: true, amount: 1 };
    }
    return { met: false, amount: 0 };
  }

  // W4.4 (product-round4-workflow-completeness-plan.md) — resolves current,
  // signer-verified WF_DELEG|1|wfId|role|fromAddr|toAddr|expiry|ts records for
  // this workflow into a Map(fromAddr → {toAddr, expiry, ts}), newest ts per
  // fromAddr wins (lets fromAddr revoke via self-delegation or supersede with
  // a fresh toAddr — no separate revoke record kind). Same funding-input
  // signer check as everywhere else: a WF_DELEG some random address
  // broadcasts about someone ELSE's fromAddr is never trusted. Only called
  // when cond.actors is a real (non-empty) list — an "open"/token-gated
  // assignment has no specific fromAddr slot to delegate away from.
  async function _resolveWfDelegations(cond, hist) {
    const map = new Map();
    if (!Array.isArray(cond.actors) || !cond.actors.length) return map;
    for (const row of hist.slice(0, 60)) {
      const txid = row.tx_hash || row.txid;
      const tx = await bc.v2data.fetchTx(txid).catch(() => null);
      if (!tx) continue;
      const rec = bc.v2data._decodeOpReturn(tx);
      if (!rec || !rec.startsWith('WF_DELEG|')) continue;
      const f = rec.split('|');
      if (f[1] !== '1' || f[2] !== String(cond.wfId)) continue;
      const fromAddr = f[4] || '', toAddr = f[5] || '';
      const expiry = parseInt(f[6], 10) || 0;
      const ts = parseInt(f[7], 10) || 0;
      if (!fromAddr || !toAddr) continue;
      const prev = map.get(fromAddr);
      if (prev && (prev.ts || 0) >= ts) continue; // not newer — skip the signer-check fetch
      if (await _txSenderAddr(tx, fromAddr) !== fromAddr) continue; // forged claim — not signed by fromAddr itself
      map.set(fromAddr, { toAddr, expiry, ts });
    }
    return map;
  }

  // v2 plan Фаза 3.3 — actor_done wait: gates on ≥ quorum.min DISTINCT
  // cryptographically-valid WF_STEP|done records for this exact step, not mere
  // record presence (same principle as the docsig wait above: anyone can
  // broadcast a WF_STEP naming any actorAddr — the funding input's actual
  // signer is what proves it was THAT address). Closes Appendix A finding #12
  // (headless attribution) architecturally: each actor publishes their own
  // WF_STEP from their own key, never from a shared runner/owner key.
  // cond = { verify:'actor_done', wfId, runId?, stepIdx, actors:[addr,…], minCount,
  //          tokenGate?:{proto,assetId,min} }  — W4.1 (round-4 plan): when set,
  //          `actors` is expected EMPTY (an "open", not pre-named, assignment)
  //          and a claimed address must ALSO currently hold the asset, checked
  //          at THIS evaluation (re-checked every poll — see the honest
  //          "held at claim time, not necessarily forever after" note this
  //          implies, same class of caveat as quorum's own point-in-time
  //          member snapshot).
  // W4.4 — a claimedAddr NOT directly in cond.actors may still count if it is
  // the CURRENT, non-expired delegate of one of cond.actors (_resolveWfDelegations
  // above) — non-transitive by construction (only cond.actors' own direct
  // delegate resolves; a delegate-of-a-delegate does nothing unless that
  // second delegate is itself a cond.actors member). The delegate signs the
  // WF_STEP with ITS OWN address (claimedAddr === the real signer, same as
  // every other actor) — delegation only widens WHO may satisfy an actor
  // slot, never who the crypto check trusts.
  async function _evalActorDoneWaitCondition(cond) {
    try {
      const wfAnchor = bc.util?.addressFromHashtag?.('#wf_' + String(cond.wfId || '').slice(0, 12));
      if (!wfAnchor) return { met: false, matches: [] };
      const hist = await bc.v2data.fetchHistory(wfAnchor, { fresh: true, zeroConf: true }).catch(() => []);
      const delegMap = await _resolveWfDelegations(cond, hist).catch(() => new Map());
      const validDoneBy = new Set();
      let weightSum = 0; // W4.7 (round-4 plan) — token-weighted quorum accumulator
      const matches = [];
      for (const row of hist.slice(0, 60)) {
        const txid = row.tx_hash || row.txid;
        const tx = await bc.v2data.fetchTx(txid).catch(() => null);
        if (!tx) continue;
        const rec = bc.v2data._decodeOpReturn(tx);
        if (!rec || !rec.startsWith('WF_STEP|')) continue;
        const p = rec.split('|');
        // WF_STEP|1|wfId|runId|stepIdx|actorAddr|event|payload_b64|ts
        if (p[1] !== '1' || p[2] !== String(cond.wfId) || String(p[4]) !== String(cond.stepIdx) || p[6] !== 'done') continue;
        if (cond.runId && p[3] !== cond.runId) continue; // optional — see mindmap.js _publishHeadlessWorkflow
        const claimedAddr = p[5];
        let delegatedFrom = null;
        if (Array.isArray(cond.actors) && cond.actors.length && !cond.actors.includes(claimedAddr)) {
          const nowSec = Math.floor(Date.now() / 1000);
          for (const a of cond.actors) {
            const d = delegMap.get(a);
            if (d && d.toAddr === claimedAddr && (!d.expiry || d.expiry > nowSec)) { delegatedFrom = a; break; }
          }
          if (!delegatedFrom) continue;
        }
        if (validDoneBy.has(claimedAddr)) continue; // distinct-count, like countValidDocSigners
        const senderAddr = await _txSenderAddr(tx, claimedAddr);
        if (senderAddr !== claimedAddr) continue; // cryptographic check, not "record exists"
        if (cond.tokenGate) {
          const held = await _checkTokenHolding(claimedAddr, cond.tokenGate).catch(() => ({ met: false }));
          if (!held.met) continue; // signed the step, but doesn't (or no longer) hold the asset
        }
        // W4.7 (round-4 plan) — token-weighted quorum, mirroring server.mjs's
        // actorDoneMet EXACTLY (same weight source: summed CURRENT bsv20
        // balance of cond.weightBy.tick via the token-holding scan; same
        // "after signer check, after tokenGate" ordering; same point-in-time
        // caveat). bsv20-only by design — weight is meaningless for a unique
        // ordinal. Conditions without weightBy behave identically to before.
        if (cond.weightBy && cond.weightBy.proto === 'bsv20' && (cond.weightBy.tick || cond.weightBy.assetId)) {
          const wTick = String(cond.weightBy.tick || cond.weightBy.assetId);
          const wHeld = await _checkTokenHolding(claimedAddr, { proto: 'bsv20', assetId: wTick, min: 1 }).catch(() => ({ amount: 0 }));
          weightSum += Math.max(0, Number(wHeld.amount) || 0);
        }
        validDoneBy.add(claimedAddr);
        matches.push(delegatedFrom ? { rec, txid, delegatedFrom } : { rec, txid });
      }
      const need = Math.max(1, Number(cond.minCount || 1));
      // W4.7 — both gates when minWeight is declared (see server.mjs mirror).
      const needWeight = Math.max(0, Number(cond.minWeight || 0));
      const weightOk = !(needWeight > 0 && cond.weightBy) || weightSum >= needWeight;
      return { met: validDoneBy.size >= need && weightOk, matches };
    } catch (e) { return { met: false, matches: [], reason: e?.message || 'actor-done wait error' }; }
  }

  // v2 plan Фаза 4.2 — pure time/height wait: no recordType/address to scan at
  // all, just "has the clock/chain caught up". Either bound may be set; if
  // both are, this is the AND of whichever are non-zero (matches mindmap.js's
  // isTimerWait comment). Reuses contract-workflow.js's fetchChainHeight (TTL
  // 3 min, same cache the ⛓ badges/conditions already share) instead of a new
  // height-fetch path.
  async function _evalTimerWaitCondition(cond) {
    try {
      const untilTs = Number(cond.untilTs || 0);
      const untilHeight = Number(cond.untilHeight || 0);
      let met = true;
      if (untilTs) met = met && (Math.floor(Date.now() / 1000) >= untilTs);
      if (untilHeight) {
        const ok = await _ensureContractWorkflowEngine();
        const CWF = ok ? window.BitClawContractWorkflow : null;
        const height = CWF ? await CWF.fetchChainHeight() : null;
        met = met && (height != null && height >= untilHeight);
      }
      // No record/txid backs a timer wait — from:'txid' extract rules resolve
      // to '' here (nothing sent/matched), same caveat as state-wait.
      return { met, matches: met ? [{ rec: '', txid: '' }] : [] };
    } catch (e) { return { met: false, matches: [], reason: e?.message || 'timer-wait error' }; }
  }

  // Фаза B3 (product-improvement-master-plan.md): mobile CSS for the actor-
  // step forms (form_input here; docsig/approval reuse this same v3-fi-*
  // class set where they render a form, see below). <600px → full-screen
  // bottom sheet instead of a centered box a phone keyboard would fight with —
  // same "full-screen sheet" pattern mindmap.js's mm-geo-modal already uses.
  function _ensureFormInputCss() {
    if (document.getElementById('v3-fi-css')) return;
    const style = document.createElement('style');
    style.id = 'v3-fi-css';
    // 2026-07-30 — scoped on the shared .v3-fi-modal CLASS, not on
    // #v3-forminput-modal's id. _collectDecisionChoice was written by copying
    // _collectFormValues, reuses every one of these .v3-fi-* class names and
    // calls this very function — but its element's id is #v3-decision-modal,
    // so under the old id-scoped selectors it matched NONE of these rules and
    // got no styling whatsoever: no position:fixed, no inset:0, no
    // z-index:10000, no backdrop, no centering. It rendered as a plain
    // unstyled block at the end of <body>, below the app, with its "Submit →
    // sign step" button sitting underneath the fixed outbox footer bar
    // (#v3-ft-bar) — i.e. a participant voting on a decision step saw a
    // mangled form and could not reliably click Submit at all. Found on the
    // first mainnet run of tests/demo/35-mindmap-docsig-quorum-demo.spec.js
    // (Playwright reported #v3-dec-ok as visible-but-pointer-intercepted,
    // which is exactly what an unpositioned modal under a fixed bar looks
    // like). Both ids are kept as-is — other code and specs key off them.
    style.textContent = `
      .v3-fi-modal{position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:16px}
      .v3-fi-modal .v3-fi-card{background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:16px;width:400px;max-width:94vw;max-height:80vh;overflow-y:auto}
      .v3-fi-modal .v3-fi-title{font-weight:700;font-size:13px;color:var(--c-text,#e6edf3);margin-bottom:10px}
      .v3-fi-modal .v3-fi-field{margin-bottom:9px}
      .v3-fi-modal .v3-fi-label{display:block;font-size:11px;color:var(--c-text2,#c9d1d9);margin-bottom:3px}
      .v3-fi-modal .v3-fi-inp{width:100%;box-sizing:border-box;padding:7px 9px;font-size:12px;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px}
      .v3-fi-modal .v3-fi-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
      .v3-fi-modal .v3-ccy-tab{padding:1px 8px;font-size:10px;font-weight:700;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text2,#8b949e);cursor:pointer}
      .v3-fi-modal .v3-ccy-tab:first-of-type{border-radius:5px 0 0 5px}
      .v3-fi-modal .v3-ccy-tab:last-of-type{border-radius:0 5px 5px 0;border-left:none}
      .v3-fi-modal .v3-ccy-tab.on{background:var(--c-accent,#f7931a);border-color:var(--c-accent,#f7931a);color:#000}
      .v3-fi-modal .v3-fi-cancel{padding:6px 14px;font-size:12px;background:none;border:1px solid var(--c-border,#30363d);color:var(--c-text2,#8b949e);border-radius:6px;cursor:pointer}
      .v3-fi-modal .v3-fi-ok{padding:6px 16px;font-size:12px;background:#238636;border:none;color:#fff;border-radius:6px;cursor:pointer}
      @media(max-width:599px){
        .v3-fi-modal{padding:0;align-items:flex-end}
        .v3-fi-modal .v3-fi-card{width:100%;max-width:100%;max-height:92vh;border-radius:16px 16px 0 0}
        .v3-fi-modal .v3-fi-title{font-size:15px}
        .v3-fi-modal .v3-fi-label{font-size:13px;margin-bottom:5px}
        .v3-fi-modal .v3-fi-inp{font-size:16px;padding:11px 12px}
        .v3-fi-modal .v3-fi-foot{flex-direction:column-reverse;gap:10px}
        .v3-fi-modal .v3-fi-cancel,.v3-fi-modal .v3-fi-ok{width:100%;box-sizing:border-box;padding:13px;font-size:14px}
        .v3-fi-modal .v3-ccy-tab{padding:4px 12px;font-size:12px}
      }
    `;
    document.head.appendChild(style);
  }

  // One modal form for a form_input workflow step (v2 Фаза 4.2 UI fix, mobile
  // sheet added Фаза B3): all fields at once instead of a native prompt()
  // chain. Resolves to { key: value } or null on cancel. Types honored:
  // number → <input number>, anything else → text.
  // `okLabel` (Фаза G3, flows-product-repositioning-plan-2026-08-20): the
  // button used to always read "Submit → sign step", which is right for a
  // form_input workflow step and wrong for every other caller — the funding
  // dialog does not sign a step, it queues a deposit.
  function _collectFormValues(fields, title, okLabel) {
    return new Promise((resolve) => {
      _ensureFormInputCss();
      const list = Array.isArray(fields) && fields.length ? fields : [{ key: 'value', label: 'Value', type: 'text' }];
      const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const old = document.getElementById('v3-forminput-modal');
      if (old) old.remove();
      const modal = document.createElement('div');
      modal.id = 'v3-forminput-modal';
      modal.className = 'v3-fi-modal';   // carries the shared modal chrome — see _ensureFormInputCss
      modal.innerHTML = `
        <div class="v3-fi-card">
          <div class="v3-fi-title">📝 ${esc(title || 'Workflow form')}</div>
          <form id="v3-fi-form">
            ${list.map((f, i) => {
              const key = f?.key || f?.label || 'value';
              // `note` renders explanation, not a field. A form that asks
              // "how many sats?" with no statement of how many are NEEDED is a
              // question nobody can answer correctly (Фаза G3).
              if (f?.type === 'note') {
                return `<div class="v3-fi-field"><div class="v3-fi-label" style="line-height:1.5;color:var(--c-text3,#8b949e)">${esc(f?.label || '')}</div></div>`;
              }
              const type = f?.type === 'number' ? 'number' : 'text';
              return `<div class="v3-fi-field">
                <label class="v3-fi-label">${esc(f?.label || key)}</label>
                <input class="v3-fi-inp" data-key="${esc(key)}" type="${type}" ${type === 'number' ? 'step="any"' : ''}
                  value="${f?.default != null ? esc(String(f.default)) : ''}" ${i === 0 ? 'autofocus' : ''}>
              </div>`;
            }).join('')}
            <div class="v3-fi-foot">
              <button type="button" id="v3-fi-cancel" class="v3-fi-cancel">Cancel</button>
              <button type="submit" id="v3-fi-ok" class="v3-fi-ok">${esc(okLabel || 'Submit → sign step')}</button>
            </div>
          </form>
        </div>`;
      document.body.appendChild(modal);
      const done = (result) => { modal.remove(); resolve(result); };
      modal.querySelector('#v3-fi-cancel').onclick = () => done(null);
      modal.onclick = (e) => { if (e.target === modal) done(null); };
      modal.querySelector('#v3-fi-form').onsubmit = (e) => {
        e.preventDefault();
        const values = {};
        modal.querySelectorAll('.v3-fi-inp').forEach(inp => { values[inp.dataset.key] = inp.value; });
        done(values);
      };
      try { modal.querySelector('.v3-fi-inp')?.focus(); } catch {}
    });
  }

  // docs/plans/workflow-voting-1000-plan.md §1.5/§3.1 — the `decision` step's
  // equivalent of _collectFormValues: radio-button option picker + optional
  // comment textarea, reusing the SAME modal CSS (_ensureFormInputCss) rather
  // than inventing new markup. Returns { option, reason } or null (cancelled).
  function _collectDecisionChoice(options, title, allowComment) {
    return new Promise((resolve) => {
      _ensureFormInputCss();
      const list = Array.isArray(options) && options.length ? options : [{ key: 'ok', label: 'OK' }];
      const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const old = document.getElementById('v3-decision-modal');
      if (old) old.remove();
      const modal = document.createElement('div');
      modal.id = 'v3-decision-modal';
      modal.className = 'v3-fi-modal';   // was missing entirely — see _ensureFormInputCss
      modal.innerHTML = `
        <div class="v3-fi-card">
          <div class="v3-fi-title">🗳 ${esc(title || 'Workflow decision')}</div>
          <form id="v3-dec-form">
            <div class="v3-fi-field">
              ${list.map((o, i) => `<label class="v3-fi-label" style="display:flex;align-items:center;gap:6px;margin:4px 0">
                <input type="radio" name="v3-dec-opt" value="${esc(o.key)}" ${i === 0 ? 'checked' : ''}> ${esc(o.label || o.key)}
              </label>`).join('')}
            </div>
            ${allowComment ? `<div class="v3-fi-field">
              <label class="v3-fi-label">Comment (optional)</label>
              <textarea class="v3-fi-inp" id="v3-dec-reason" rows="3" style="resize:vertical"></textarea>
            </div>` : ''}
            <div class="v3-fi-foot">
              <button type="button" id="v3-dec-cancel" class="v3-fi-cancel">Cancel</button>
              <button type="submit" id="v3-dec-ok" class="v3-fi-ok">Submit → sign step</button>
            </div>
          </form>
        </div>`;
      document.body.appendChild(modal);
      const done = (result) => { modal.remove(); resolve(result); };
      modal.querySelector('#v3-dec-cancel').onclick = () => done(null);
      modal.onclick = (e) => { if (e.target === modal) done(null); };
      modal.querySelector('#v3-dec-form').onsubmit = (e) => {
        e.preventDefault();
        const sel = modal.querySelector('input[name="v3-dec-opt"]:checked');
        const option = sel ? sel.value : list[0].key;
        const reason = allowComment ? (modal.querySelector('#v3-dec-reason')?.value || '') : '';
        done({ option, reason });
      };
    });
  }

  // Приложение Б.1 (marketing/plan-workflow.md) — expose the same one-modal
  // form shell.js uses for its own form_input steps to first-party modules
  // (mindmap.js, run-agent.js, …) via ctx.bitclaw/S.bc, so flows like
  // mindmap.js's "💰 Fund budget" and run-agent.js's Control Room can stop
  // chaining native prompt() calls without duplicating the modal markup.
  // Third-party sandboxed apps do NOT get this — they only see the
  // postMessage-proxied bitclaw bridge (window.__bcCtx, ~line 2156), which
  // this is deliberately not wired into (no DOM access across that boundary).
  // 2026-08-05 — docs/plans/headless-actions-ui-gap-plan-2026-08-05.md item 1.
  // "Send BSV to an address" had NO UI anywhere in this app: the Wallet page
  // offered Copy address / ↻ Refresh / Disconnect / key encryption and nothing
  // else, and every payment that exists is queued by some module on the user's
  // behalf (a workflow step, a bookstore purchase, an optical gift). A plain
  // "pay this address that much" was reachable only by hand-building a tx in
  // the console — which is exactly what tests/demo/45's Act 2 was doing, and
  // what hid the gap for so long.
  //
  // Validation is not decoration here: base58 has a checksum precisely so a
  // mistyped address fails loudly instead of sending real money to a hash
  // nobody holds the key for. Same lesson (and the same fromBase58Check check)
  // as contracts.js's _addrToPkh, which was written after a 2026-07-31 deploy
  // put 6000 sat somewhere unclaimable.
  //
  // Resolves to { toAddr, sats } or null (cancelled).
  function _collectSendPayment({ balanceSats = null, myAddr = '' } = {}) {
    return new Promise((resolve) => {
      _ensureFormInputCss();
      const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const old = document.getElementById('v3-send-modal');
      if (old) old.remove();
      const modal = document.createElement('div');
      modal.id = 'v3-send-modal';
      modal.className = 'v3-fi-modal';
      const balLine = balanceSats != null
        ? `Available: ${Number(balanceSats).toLocaleString('en-US')} sat (${(balanceSats / 1e8).toFixed(8)} BSV)`
        : 'Balance unknown — hit ↻ Refresh on the Wallet page first if you want a check against it.';
      modal.innerHTML = `
        <div class="v3-fi-card">
          <div class="v3-fi-title">💸 Send BSV</div>
          <form id="v3-send-form">
            <div class="v3-fi-field">
              <label class="v3-fi-label">Recipient address</label>
              <input class="v3-fi-inp" id="v3-send-addr" type="text" placeholder="1…" autocomplete="off" spellcheck="false" autofocus>
            </div>
            <div class="v3-fi-field">
              <label class="v3-fi-label">Amount
                <span style="float:right;font-weight:600">
                  <button type="button" id="v3-send-ccy-sat" class="v3-ccy-tab on">sat</button><button type="button" id="v3-send-ccy-usd" class="v3-ccy-tab">USD</button>
                </span>
              </label>
              <input class="v3-fi-inp" id="v3-send-sats" type="number" min="1" step="1" placeholder="1000">
              <div id="v3-send-conv" style="font-size:11px;color:var(--c-text2);margin-top:4px;min-height:14px"></div>
              <div style="font-size:10px;color:var(--c-text3,#8b949e);margin-top:2px">${esc(balLine)}</div>
            </div>
            <div id="v3-send-err" style="display:none;font-size:11px;color:var(--c-red,#f85149);margin-bottom:8px"></div>
            <div style="font-size:10px;color:var(--c-text3,#8b949e);line-height:1.5;margin-bottom:4px">
              This queues the payment in your Outbox — nothing is signed or sent until you broadcast it there.
            </div>
            <div class="v3-fi-foot">
              <button type="button" id="v3-send-cancel" class="v3-fi-cancel">Cancel</button>
              <button type="submit" id="v3-send-ok" class="v3-fi-ok">Review in Outbox →</button>
            </div>
          </form>
        </div>`;
      document.body.appendChild(modal);
      const done = (result) => { modal.remove(); resolve(result); };
      const errEl = modal.querySelector('#v3-send-err');
      const fail = (msg) => { errEl.textContent = msg; errEl.style.display = 'block'; };
      modal.querySelector('#v3-send-cancel').onclick = () => done(null);
      modal.onclick = (e) => { if (e.target === modal) done(null); };

      // ── P0-2: type the amount in dollars, send satoshis ───────────────────
      // The satoshi figure is computed HERE, at the moment of agreement, and
      // the rate that produced it is pinned into the draft — so the Outbox
      // card, the broadcast and the ledger all say the same dollar amount
      // forever, whatever the price does afterwards.
      //
      // Satoshis stay the default. Switching to USD is not allowed to be a
      // trapdoor: with no price available the toggle refuses and says so,
      // rather than silently accepting a number it cannot convert.
      let _ccy = 'sat';
      let _fxQuote = null;
      const amtEl = modal.querySelector('#v3-send-sats');
      const convEl = modal.querySelector('#v3-send-conv');
      const tabSat = modal.querySelector('#v3-send-ccy-sat');
      const tabUsd = modal.querySelector('#v3-send-ccy-usd');
      const _satsOf = () => {
        const raw = Number(amtEl.value);
        if (!Number.isFinite(raw) || raw <= 0) return null;
        if (_ccy === 'sat') return Math.floor(raw);
        return _fxQuote ? bc.fx.usdToSats(raw, _fxQuote.rate) : null;
      };
      const _paintConv = () => {
        const sats = _satsOf();
        if (sats == null) { convEl.textContent = ''; return; }
        convEl.textContent = _ccy === 'sat'
          ? (bc.fx?.fmtSats?.(sats, _fxQuote?.rate) || '')
          : `= ${sats.toLocaleString('en-US')} sat at ${bc.fx.fmtUsdAmount(_fxQuote.rate)}/BSV`;
      };
      amtEl.addEventListener('input', _paintConv);
      const _setCcy = async (next) => {
        if (next === 'usd') {
          _fxQuote = _fxQuote || await bc.fx?.quote?.();
          if (!_fxQuote) { fail('No exchange rate is available right now, so an amount in dollars cannot be converted. Enter satoshis instead.'); return; }
        }
        _ccy = next;
        tabSat.classList.toggle('on', next === 'sat');
        tabUsd.classList.toggle('on', next === 'usd');
        amtEl.step = next === 'usd' ? '0.01' : '1';
        amtEl.placeholder = next === 'usd' ? '9.99' : '1000';
        amtEl.value = '';
        errEl.style.display = 'none';
        convEl.textContent = '';
        amtEl.focus();
      };
      tabSat.onclick = () => _setCcy('sat');
      tabUsd.onclick = () => _setCcy('usd');
      // Warm the rate so the satoshi field can show its ≈$ without a click.
      bc.fx?.quote?.().then(q => { if (q && !_fxQuote) { _fxQuote = q; _paintConv(); } }).catch(() => {});
      modal.querySelector('#v3-send-form').onsubmit = async (e) => {
        e.preventDefault();
        errEl.style.display = 'none';
        const toAddr = String(modal.querySelector('#v3-send-addr').value || '').trim();
        const sats = _satsOf();
        if (_ccy === 'usd' && sats == null) return fail('Enter a dollar amount greater than zero.');
        if (!/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(toAddr)) {
          return fail('That is not a mainnet BSV address (it should start with 1 and be 26-35 base58 characters).');
        }
        // Checksum, not just shape — a single mistyped character passes the
        // regex above and would send real money into a void.
        try {
          const sdk = bc.util?.sdk;
          const d = sdk?.Utils?.fromBase58Check ? sdk.Utils.fromBase58Check(toAddr) : null;
          const bytes = d?.data || d;
          if (!bytes || bytes.length !== 20) return fail('Address failed its checksum — re-check every character (base58 is designed to catch exactly this).');
        } catch { return fail('Address failed its checksum — re-check every character (base58 is designed to catch exactly this).'); }
        if (!(sats > 0)) return fail('Enter a whole number of satoshis greater than zero.');
        // ~250 sat of headroom for the miner fee (a 1-input/2-output P2PKH tx
        // at 1 sat/KB is comfortably under that). WARN, don't block: the
        // balance shown here is whatever this device last managed to read, and
        // _fetchBalance sets 0 when the read FAILS — refusing outright would
        // block a perfectly fundable payment during a WOC outage. An
        // underfunded transaction is rejected by the network at no cost, so a
        // stale reading is the more expensive mistake of the two. (Contrast
        // the address check above, which is a hard stop on purpose: a bad
        // address is accepted by the network and the money is simply gone.)
        if (balanceSats != null && sats + 250 > balanceSats) {
          const proceedStale = await window.__v3._shellConfirmGeneric(
            `That is more than this device last read as your balance (${Number(balanceSats).toLocaleString('en-US')} sat, and the miner fee comes out of it too).\n\n`
            + `If that reading is just stale, queue it anyway — an underfunded transaction is rejected on broadcast and costs nothing.\n\nQueue it?`);
          if (!proceedStale) return;
        }
        if (myAddr && toAddr === myAddr) {
          const proceedSelf = await window.__v3._shellConfirmGeneric('That is your own address. Send to yourself anyway?');
          if (!proceedSelf) return;
        }
        // `fx` rides along ONLY when the person actually priced this in
        // dollars. Attaching a rate to an amount that was typed in satoshis
        // would invent an intent nobody expressed.
        done({ toAddr, sats, fx: _ccy === 'usd' ? _fxQuote : null, usd: _ccy === 'usd' ? Number(amtEl.value) : null });
      };
      try { modal.querySelector('#v3-send-addr')?.focus(); } catch {}
    });
  }

  bc.ui = { collectFormValues: _collectFormValues, collectDecisionChoice: _collectDecisionChoice, collectSendPayment: _collectSendPayment };

  // mindmap-workflow-productization-plan.md Фаза 4.3 — wait for a PAYMENT (sum
  // of this tx's vout values paid to cond.address) >= minSats, mirrors
  // infra/workflow-runner/server.mjs tickPaymentWaitStep exactly (same
  // "sum every vout to the watched address in one tx" semantics) so a browser
  // bundle and a headless MM_WF agree on when an invoice is "paid".
  async function _evalPaymentWaitCondition(cond) {
    if (!cond.address) return { met: false, matches: [] };
    const minSats = Math.max(1, Number(cond.minSats || 0));
    const history = await bc.v2data.fetchHistory(cond.address, { fresh: true, zeroConf: true }).catch(() => []);
    for (const row of history.slice(0, 20)) {
      const txid = row.tx_hash || row.txid;
      const tx = await bc.v2data.fetchTx(txid).catch(() => null);
      if (!tx || !Array.isArray(tx.vout)) continue;
      const paidSats = tx.vout.reduce((sum, o) => {
        const addrs = o.scriptPubKey?.addresses || (o.scriptPubKey?.address ? [o.scriptPubKey.address] : []);
        return addrs.includes(cond.address) ? sum + Math.round(Number(o.value || 0) * 1e8) : sum;
      }, 0);
      if (paidSats >= minSats) return { met: true, matches: [{ rec: '', txid, paidSats }] };
    }
    return { met: false, matches: [] };
  }

  // Bug-hunt 2026-07-23 (Class D) — bundle-mode counterpart of server.mjs's
  // tickDecisionStep/decisionMet, same field-for-field semantics (plurality
  // winner, single/quorum-all/majority/quorum-min actor-kind modes, cryptographic
  // sender check via _txSenderAddr — never "record exists"). A `decision` step's
  // waitCondition has neither `recordType` nor `address` (see mindmap.js
  // _wrapStepForActor), so before this fix it fell straight into
  // _evalWaitCondition's `if (!cond.address) return {met:false}` guard and could
  // NEVER resolve in bundle mode (headless workflow-runner was unaffected — it
  // already had tickDecisionStep wired).
  async function _evalDecisionWaitCondition(cond) {
    try {
      const wfAnchor = bc.util?.addressFromHashtag?.('#wf_' + String(cond.wfId || '').slice(0, 12));
      if (!wfAnchor) return { met: false, matches: [] };
      const hist = await bc.v2data.fetchHistory(wfAnchor, { fresh: true, zeroConf: true }).catch(() => []);
      const validVotes = new Map(); // actorAddr → { option, reason, ts, txid }
      const options = Array.isArray(cond.options) ? cond.options.map(o => o.key) : null;
      const actorKind = cond.actor?.kind || 'single';
      const allowedActors = actorKind === 'single'
        ? (cond.actor?.actorAddr ? [cond.actor.actorAddr] : null)
        : (Array.isArray(cond.actor?.actors) && cond.actor.actors.length ? cond.actor.actors : null);
      for (const row of hist.slice(0, 200)) {
        const txid = row.tx_hash || row.txid; if (!txid) continue;
        const tx = await bc.v2data.fetchTx(txid).catch(() => null);
        if (!tx) continue;
        const rec = bc.v2data._decodeOpReturn(tx);
        if (!rec || !rec.startsWith('WF_STEP|2|')) continue;
        const p = rec.split('|');
        if (p[2] !== String(cond.wfId) || String(p[4]) !== String(cond.stepIdx)) continue;
        if (cond.runId && p[3] !== cond.runId) continue;
        const claimedAddr = p[5], optionKey = p[6], reasonB64 = p[7] || '', ts = Number(p[8]) || row.time || 0;
        if (!claimedAddr || !optionKey) continue;
        if (options && !options.includes(optionKey)) continue;
        if (allowedActors && !allowedActors.includes(claimedAddr)) continue;
        if (await _txSenderAddr(tx, claimedAddr) !== claimedAddr) continue; // cryptographic check, not "record exists"
        const prev = validVotes.get(claimedAddr);
        if (!prev || ts >= prev.ts) validVotes.set(claimedAddr, { option: optionKey, reason: reasonB64, ts, txid, rec });
      }
      const counts = {};
      for (const v of validVotes.values()) counts[v.option] = (counts[v.option] || 0) + 1;
      const respondents = validVotes.size;
      const entries = Object.entries(counts);
      const winnerEntry = entries.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
      const winner = winnerEntry ? winnerEntry[0] : null;
      const winnerCount = winnerEntry ? winnerEntry[1] : 0;
      let met = false;
      if (actorKind === 'single') {
        met = respondents >= 1;
      } else if (cond.mode === 'quorum-all') {
        met = allowedActors ? respondents >= allowedActors.length : respondents >= Math.max(1, Number(cond.minCount || 1));
      } else if (cond.mode === 'majority') {
        const base = allowedActors ? allowedActors.length : respondents;
        met = base > 0 && winnerCount * 2 > base;
      } else { // 'quorum-min' (default)
        met = winnerCount >= Math.max(1, Number(cond.actor?.quorum ?? cond.minCount ?? 1));
      }
      if (!met || winner == null) return { met: false, matches: [] };
      const chosen = allowedActors?.length === 1 ? validVotes.get(allowedActors[0]) : null;
      const finalOption = actorKind === 'single' ? (chosen?.option ?? winner) : winner;
      const finalReason = actorKind === 'single' ? (chosen?.reason ?? '') : ([...validVotes.values()].find(v => v.option === winner)?.reason || '');
      const finalActor = actorKind === 'single' ? (allowedActors?.[0] || [...validVotes.keys()][0] || '') : '';
      const winnerMatch = [...validVotes.values()].find(v => v.option === finalOption) || {};
      return { met: true, matches: [{ rec: winnerMatch.rec || '', txid: winnerMatch.txid || '' }], decisionOption: finalOption, decisionReason: finalReason, decisionActor: finalActor };
    } catch (e) { return { met: false, matches: [], reason: e?.message || 'decision-wait error' }; }
  }

  // 🌐 Webhook, in-tab. The headless runner has execWebhookStep; the browser
  // bundle had NO way to call an HTTP endpoint at all, so mindmap.js marked the
  // card headlessOnly and refused to compile it here.
  //
  // This is deliberately NOT a new engine. A bundle step advances on markSent
  // of a broadcast, and a webhook broadcasts nothing — but a `type:'wait'`
  // draft already advances WITHOUT a transaction: _pollWorkflowGates evaluates
  // its condition and _autoCompleteWait calls markSent(id, txid, {rec}) with
  // the matched text, which core.js then feeds to the SAME step.extract rules.
  // So an HTTP call is just another wait verify: fetch, hand the response body
  // back as `rec`, and every existing piece downstream works unchanged —
  // extract:{from:'recjson', field:0, path:'…'} reads it exactly the way the
  // runner's own webhook step does (field:0 round-trips arbitrary text because
  // split('|').slice(0).join('|') is the identity).
  //
  // Requests go through /api/fetch, the same CORS proxy the agent sandbox uses,
  // which carries the SSRF guard (loopback/private ranges refused). A browser
  // tab cannot enforce the runner's no-redirect / body-cap rules itself, so
  // this is the weaker of the two executors by design — the runner remains the
  // place to run a webhook you do not trust.
  // Module-level, not inline: mindmap.js's own webhook validator uses this exact
  // literal (`if (!/\{\{/.test(url))`), and keeping it out of the function body
  // also keeps unit-tests/helpers/extract.mjs able to lift this function — its
  // brace counter reads a literal '{{' inside the body as two unclosed blocks.
  const _UNRESOLVED_PLACEHOLDER = /\{\{/;
  async function _evalHttpWaitCondition(cond) {
    try {
      const url = String(cond.url || '').trim();
      if (!url || _UNRESOLVED_PLACEHOLDER.test(url)) return { met: false, matches: [], reason: 'http-wait has an unresolved or empty url' };
      let parsed; try { parsed = new URL(url); } catch { return { met: false, matches: [], reason: 'http-wait url is not a valid URL' }; }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { met: false, matches: [], reason: `http-wait url must be http:// or https:// (got ${parsed.protocol})` };
      const resp = await fetch('/api/fetch?url=' + encodeURIComponent(url), { method: 'GET' });
      const body = await resp.text().catch(() => '');
      // A non-2xx is NOT "met" — the step stays pending and retries on the next
      // gate poll, which is the same shape a record-wait has when the record
      // has not appeared yet. A run should not proceed on a 500.
      if (!resp.ok) return { met: false, matches: [], reason: `http-wait got HTTP ${resp.status} from ${parsed.hostname}` };
      return { met: true, matches: [{ rec: body, txid: 'http_' + Date.now().toString(36), status: resp.status }] };
    } catch (e) { return { met: false, matches: [], reason: e?.message || 'http-wait error' }; }
  }

  async function _evalWaitCondition(cond) {
    if (!cond) return { met: false, matches: [] };
    if (cond.verify === 'state') return _evalStateWaitCondition(cond);
    if (cond.verify === 'actor_done') return _evalActorDoneWaitCondition(cond);
    if (cond.verify === 'timer') return _evalTimerWaitCondition(cond);
    if (cond.verify === 'http') return _evalHttpWaitCondition(cond);
    if (cond.verify === 'payment') return _evalPaymentWaitCondition(cond);
    if (cond.verify === 'decision') return _evalDecisionWaitCondition(cond);
    if (!cond.address) return { met: false, matches: [] };
    // zeroConf: the user is waiting on a just-sent record — surface it from the
    // mempool instead of making them wait ~10 min for a block.
    const history = await bc.v2data.fetchHistory(cond.address, { fresh: true, zeroConf: true }).catch(() => []);
    const matches = [];
    for (const row of history.slice(0, 20)) {
      const txid = row.tx_hash || row.txid;
      const tx = await bc.v2data.fetchTx(txid).catch(() => null);
      if (!tx) continue;
      const rec = bc.v2data._decodeOpReturn(tx);
      if (rec && rec.startsWith((cond.recordType || '') + '|')) matches.push({ rec, txid });
    }
    // docsig waits gate on CRYPTOGRAPHIC validity, not record presence:
    // ≥ minSigs DISTINCT valid signers over the expected docHash (optional
    // csv allowlist in cond.signers). A forged/tampered DOCSIG never advances
    // the workflow.
    if (cond.verify === 'docsig') {
      const want = String(cond.docHash || '').toLowerCase();
      const allow = String(cond.signers || '').split(',').map(s => s.trim()).filter(Boolean);
      const signers = new Set();
      const valid = [];
      for (const m of matches) {
        const v = _verifyDocSigRecord(m.rec);
        if (!v.ok) continue;
        if (want && String(v.docHash || '').toLowerCase() !== want) continue;
        if (allow.length && !allow.includes(v.signerAddr)) continue;
        signers.add(v.signerAddr);
        valid.push(m);
      }
      const need = Math.max(1, Number(cond.minSigs || 1));
      return { met: signers.size >= need, matches: valid };
    }
    return { met: matches.length > 0, matches };
  }

  const _wfGates = { timer: null, armed: new Set(), busy: false };

  function _waitTimeoutMs(cond) {
    const t = Number(cond?.timeout || 0);
    if (!t || t <= 0) return 0;
    return t >= 1e8 ? t : t * 1000;
  }

  async function _autoCompleteWait(draft, matches) {
    // The matched record's txid becomes this step's txid, so a following step's
    // {{prev.txid}} resolves to the record that satisfied the wait (e.g. the TR
    // bid a TC2 wants to reference) instead of a synthetic wait_done marker.
    const matchTxid = matches?.[0]?.txid || '';
    // v2 plan Фаза 1.3(b): a wait draft's own `.record` is null — its step.extract
    // rules (if any) need the record that actually satisfied the wait instead, so
    // pass it through explicitly. core.js markSent runs extraction against this.
    // paidSats (Фаза 4.3): only a payment-wait match carries it; extractOne's
    // from:'payment' reads it, everything else ignores the extra field.
    await bc.outbox.markSent(draft.id, matchTxid || ('wait_auto_' + Date.now().toString(36)), { rec: matches?.[0]?.rec || '', paidSats: matches?.[0]?.paidSats });
    try {
      bc.outbox.addAuditLog({
        label: '⏳→✅ Wait step auto-completed',
        detail: (draft.label || draft.id) + (matchTxid ? ' — matched TX ' + matchTxid.slice(0, 16) + '…' : ''),
        source: 'workflow-gates',
      });
    } catch {}
    _showCapabilityBanner('Wait condition met — next workflow step unblocked.', 'info');
  }

  async function _checkWaitDraft(id) {
    const draft = await bc.outbox.get(id).catch(() => null);
    if (!draft || draft.type !== 'wait') return;
    if (!['needs_approval', 'approved', 'auto_eligible'].includes(draft.status)) return;
    const cond = draft.waitCondition || draft.meta?.waitCondition;
    if (!cond) return;
    const toMs = _waitTimeoutMs(cond);
    if (toMs && draft.createdAt && Date.now() > draft.createdAt + toMs) {
      await bc.outbox.markFailed(id, 'wait timeout — condition not met within the configured window');
      try {
        bc.outbox.addAuditLog({ label: '⏳→❌ Wait step timed out', detail: draft.label || id, source: 'workflow-gates' });
      } catch {}
      _showCapabilityBanner('A wait step timed out — its bundle is paused. Check Outbox.', 'warn');
      return;
    }
    // state-waits (Фаза 2.4), actor_done waits (Фаза 3.3), timer waits
    // (Фаза 4.2), and decision waits (bug-hunt 2026-07-23 Class D) have no
    // address at all — only the address/recordType kind needs this "not
    // armed yet" guard.
    if (!['state', 'actor_done', 'timer', 'decision', 'http'].includes(cond.verify) && (!cond.address || String(cond.address).includes('{{'))) return;
    const res = await _evalWaitCondition(cond);
    if (res.met) await _autoCompleteWait(draft, res.matches);
  }

  async function _pollWorkflowGates() {
    if (_wfGates.busy) return;
    _wfGates.busy = true;
    try {
      const pending = await bc.outbox.listPending().catch(() => []);
      // 1) active wait steps: evaluate condition + timeout
      for (const d of pending) {
        if (d.type === 'wait') await _checkWaitDraft(d.id).catch(() => {});
      }
      // 2) conf-gated blocked steps: unblock once prev txid is confirmed
      for (const d of pending) {
        if (d.status !== 'blocked' || !d.meta?.awaitConfTxid) continue;
        const need = Math.max(1, Number(d.meta.requireConf || 1));
        const tx = await bc.v2data.fetchTx(d.meta.awaitConfTxid).catch(() => null);
        if ((tx?.confirmations || 0) >= need) {
          await bc.outbox.update(d.id, { status: 'needs_approval', meta: { ...d.meta, awaitConfTxid: null } });
          try {
            bc.outbox.addAuditLog({
              label: '⛓ Confirmation gate passed',
              detail: (d.label || d.id) + ' — ' + d.meta.awaitConfTxid.slice(0, 16) + '… has ' + need + '+ conf',
              source: 'workflow-gates',
            });
          } catch {}
        }
      }
      _armWaitWatches(pending);
    } finally { _wfGates.busy = false; }
  }

  function _armWaitWatches(pending) {
    if (!bc.ws?.watchAnchor) return;
    for (const d of (pending || [])) {
      if (d.type !== 'wait') continue;
      const cond = d.waitCondition || d.meta?.waitCondition;
      const addr = cond?.address;
      if (!addr || String(addr).includes('{{') || _wfGates.armed.has(addr)) continue;
      // bc.ws.watchAnchor has no unwatch — the armed set keeps this to ONE
      // subscription per address for the lifetime of the tab.
      _wfGates.armed.add(addr);
      const draftId = d.id;
      bc.ws.watchAnchor(addr, () => { _checkWaitDraft(draftId).catch(() => {}); });
    }
  }

  function _startWorkflowGates() {
    if (_wfGates.timer) return;
    // Приложение Б.4 (marketing/plan-workflow.md) — 180с было единственным
    // headless-независимым путём для conf-gated/state/actor_done/timer waits
    // (bc.ws.watchAnchor's fast path in _armWaitWatches only covers
    // address/recordType conditions with a known address). Cut to 35с —
    // within the plan's 30-45с target, still well above overlay-triggers'
    // own 45с (mindmap.js's separate in-tab condition-node poll, left
    // untouched by design — this timer and that one already scan different
    // things, so shortening this one doesn't create a duplicate scan).
    _wfGates.timer = setInterval(() => { _pollWorkflowGates().catch(() => {}); }, 35000);
    setTimeout(() => { _pollWorkflowGates().catch(() => {}); }, 9000);
    // Arm watches for wait drafts created while the tab is open, AND run an
    // immediate (debounced) gate poll — a freshly-added wait/conf-gated
    // draft used to sit up to 180с before its first check; now it's checked
    // within ~1с of the outbox event instead of waiting for the next tick.
    // Debounced (not per-event) because bc:outbox:updated can fire several
    // times in quick succession (e.g. a multi-step bundle draft); _pollWorkflowGates
    // itself is idempotent/cheap (busy-guarded, single listPending() call) so
    // this is a rate-limit on top of that guard, not a correctness fix.
    let _wfGatesDebounce = null;
    window.addEventListener('bc:outbox:updated', () => {
      bc.outbox.listPending().then(p => _armWaitWatches(p)).catch(() => {});
      clearTimeout(_wfGatesDebounce);
      _wfGatesDebounce = setTimeout(() => { _pollWorkflowGates().catch(() => {}); }, 1000);
    });
  }

  function _parseManifestDraft(record) {
    const parts = String(record || '').split('|');
    if (parts[0] !== 'ML' || parts.length < 5) return null;
    try {
      const head = parts.slice(0, 4).join('|');
      const manifest = JSON.parse(parts.slice(4).join('|') || '{}');
      return { head, manifest };
    } catch { return null; }
  }

  function _manifestMain(record) {
    const parsed = _parseManifestDraft(record);
    return parsed && parsed.manifest ? String(parsed.manifest.main || '') : '';
  }

  function _replaceManifestMain(record, txid) {
    const parsed = _parseManifestDraft(record);
    if (!parsed) return record;
    const manifest = { ...parsed.manifest, main: txid };
    return parsed.head + '|' + JSON.stringify(manifest);
  }

  async function _linkManifestDraftFromCd(draft, cdTxid) {
    const scaffold = draft && draft.scaffold;
    if (!scaffold || !scaffold.mlDraftId || !cdTxid) return null;
    return _updatePendingDraft(scaffold.mlDraftId, current => {
      const currentScaffold = current.scaffold || {};
      return {
        ...current,
        label: String(current.label || '').replace(/\s+\(ready\)$/,'') + ' (ready)',
        record: _replaceManifestMain(current.record, cdTxid),
        scaffold: {
          ...currentScaffold,
          requiresCdTxid: false,
          ready: true,
          cdTxid,
          updatedAt: Date.now(),
        },
      };
    });
  }

  async function _getMarketSnapshot(force = false) {
    const freshMs = 15000;
    if (!force && _marketCache.snapshot && (Date.now() - _marketCache.at) < freshMs) return _marketCache.snapshot;
    try {
      const snap = bc.v2data ? await bc.v2data.fetchSnapshot('market') : null;
      if (snap) {
        _marketCache.snapshot = snap;
        _marketCache.at = Date.now();
      }
      return snap || _marketCache.snapshot || null;
    } catch {
      return _marketCache.snapshot || null;
    }
  }

  async function _findAgentSnapshot(agentId) {
    if (!agentId) return null;
    const snap = await _getMarketSnapshot();
    const agents = Array.isArray(snap && snap.agents) ? snap.agents : [];
    return agents.find(a => String(a.id) === String(agentId)) || null;
  }

  async function _findPendingPayoutIntent(taskId) {
    const pending = await bc.approvals.listPending().catch(() => []);
    return pending.find(d => d.type === 'payout_intent' && d.meta && d.meta.task_id === taskId) || null;
  }

  function _payoutSummary(meta) {
    if (!meta) return '';
    const amt = Number(meta.amount_sats || 0);
    const who = meta.to_addr ? `${String(meta.to_addr).slice(0, 8)}…${String(meta.to_addr).slice(-4)}` : 'unknown';
    return `${amt || 0} sat → ${who}`;
  }

  function _parseAp2Draft(draft) {
    if (!draft || !draft.record || !String(draft.record).startsWith('AP2|')) return null;
    try {
      const payload = JSON.parse(String(draft.record).split('|').slice(2).join('|') || '{}');
      return {
        draft,
        task_id: payload.task_id || '',
        agent_id: payload.agent_id || '',
        proof_type: payload.proof_type || payload.event || '',
        payment_txid: payload.payment_txid || '',
        payout_amount_sats: Number(payload.payout_amount_sats || payload.amount_sats || 0),
        source_txid: payload.source_txid || '',
        record_type: payload.record_type || '',
        record_id: payload.record_id || '',
        summary: payload.summary || payload.message || '',
        created_at: Number(payload.created_at || 0),
        raw: payload,
      };
    } catch { return null; }
  }

  // (_parseAm2Draft removed — its only caller was the inline approvals view,
  // now replaced by the Outbox module. AM2 coordination drafts still render
  // there via the module's generic decoded/expanded card.)

  async function _findPendingPayoutProofDraft(taskId) {
    const pending = await bc.approvals.listPending().catch(() => []);
    for (const draft of pending) {
      const proof = _parseAp2Draft(draft);
      if (!proof) continue;
      if (proof.task_id === taskId && (proof.proof_type === 'payout_sent' || proof.raw.event === 'payout_sent')) return draft;
    }
    return null;
  }

  function _queuePayoutProofDraft(meta, paymentTxid) {
    if (!meta || !meta.task_id || !meta.agent_id || !paymentTxid) return null;
    const apId = 'ap2_' + Date.now().toString(36);
    const payload = {
      version: 2,
      id: apId,
      agent_id: meta.agent_id,
      task_id: meta.task_id,
      proof_type: 'payout_sent',
      event: 'payout_sent',
      source_txid: meta.submission_ref || '',
      record_type: 'PAYOUT',
      record_id: meta.intent_id || '',
      payment_txid: paymentTxid,
      payout_amount_sats: Number(meta.amount_sats || 0),
      summary: `Payout of ${Number(meta.amount_sats || 0)} sats sent`,
      created_at: Date.now(),
    };
    const anchors = ['#AGENTS', '#TASKBOARD', '#tk_' + String(meta.task_id).slice(0, 12), '#ag_' + String(meta.agent_id).slice(0, 12)];
    bc.approvals.addDraft({
      id: 'payout_proof_' + Date.now(),
      label: `Payout proof for ${String(meta.task_id).slice(0, 12)}…`,
      fee: '~0.001 BSV',
      type: 'ap2',
      plannedActionKind: 'emit_ap2',
      agentId: meta.agent_id,
      record: `AP2|${apId}|${JSON.stringify(payload)}`,
      anchors,
    });
    return apId;
  }

  /* ── OP_RETURN decoder helper (for inbox / discover) ───────────────────── */
  function _decodeOpReturn(asmOrHex) {
    try {
      // Handle "OP_RETURN <hex>" or "0 OP_RETURN <hex>" or raw hex
      let hexPart = asmOrHex;
      if (asmOrHex.includes('OP_RETURN')) {
        const parts = asmOrHex.split(' ');
        const idx = parts.lastIndexOf('OP_RETURN');
        hexPart = parts.slice(idx + 1).filter(p => /^[0-9a-fA-F]+$/.test(p) && p.length % 2 === 0).join('');
      }
      if (!hexPart) return null;
      const bytes = new Uint8Array(hexPart.match(/.{1,2}/g).map(b => parseInt(b, 16)));
      return new TextDecoder().decode(bytes);
    } catch { return null; }
  }

  /* ── The text records in the last transactions of an address ───────────── */
  // Every page opened with a remembered wallet asks for these: unread messages, my agents. Until 2026-12-31 each
  // transaction was asked from WhatsOnChain as JSON, by two callers at once and three times over: ~210 refusals (429) per
  // page, so the counts were never right; and it took the FIRST rows of a history that goes from old to new, so on a
  // wallet with more than 30 transactions a new message was never seen. Now: the newest rows, one question per
  // transaction, bytes that hash to the id, and what a mined transaction says is remembered for good.
  const _RECS_KEY = 'bc_v3_addr_records_v1', _recsAsked = new Map(), _histAsked = new Map();
  let _recsKept = null;      // txid → [block time, ...records]; [time] alone = an ordinary payment
  function _recsLoad() {
    if (_recsKept) return _recsKept;
    try { _recsKept = new Map(JSON.parse(localStorage.getItem(_RECS_KEY) || '[]')); } catch { _recsKept = new Map(); }
    return _recsKept;
  }
  let _recsTimer = 0;
  function _recsSave() {
    clearTimeout(_recsTimer); _recsTimer = setTimeout(() => {
      const rows = []; let room = 200000;           // the newest first in, up to ~200 KB; a very long record is read again
      for (const r of [..._recsKept].reverse()) { const n = JSON.stringify(r).length; if (n > 6000) continue; if ((room -= n) < 0) break; rows.unshift(r); }
      try { localStorage.setItem(_RECS_KEY, JSON.stringify(rows)); } catch { try { localStorage.removeItem(_RECS_KEY); } catch {} }
    }, 500);
  }
  // The bytes of a transaction as hex, but only when they hash to its id.
  async function _checkedHex(u, txid) {
    const d = await crypto.subtle.digest('SHA-256', await crypto.subtle.digest('SHA-256', u)), hex = b => { let s = ''; for (const x of b) s += (x < 16 ? '0' : '') + x.toString(16); return s; };
    return hex(new Uint8Array(d).reverse()) === txid ? hex(u) : '';
  }
  async function _readRecs(txid) {
    let hex = '', time = 0;
    try {
      const r = await fetch('https://junglebus.gorillapool.io/v1/transaction/get/' + txid, { signal: AbortSignal.timeout?.(10000) }), j = r.ok ? await r.json() : null;
      if (j?.transaction) hex = await _checkedHex(Uint8Array.from(atob(j.transaction), c => c.charCodeAt(0)), txid);
      if (hex && j.block_height > 0 && j.block_height < 5e7) time = Number(j.block_time) || 0;
    } catch { hex = ''; }
    if (!hex) {
      const h = await bc.v2data?.fetchTxHex?.(txid).catch(() => null);
      hex = h ? await _checkedHex(Uint8Array.from(h.match(/../g), x => parseInt(x, 16)), txid) : '';
      if (!hex) throw new Error('unread');
    }
    const out = [time];
    for (const v of _voutOfHex(hex)) {
      const text = v.value === 0 && v.scriptPubKey.asm ? _decodeOpReturn(v.scriptPubKey.asm) : '';
      if (text && text.includes('|')) out.push(text);
    }
    if (time) { _recsLoad().set(txid, out); _recsSave(); }
    return out;
  }
  function _txRecs(txid) {
    const kept = _recsLoad().get(txid); if (kept) return Promise.resolve(kept);
    if (!_recsAsked.has(txid)) { const p = _readRecs(txid); _recsAsked.set(txid, p); p.catch(() => {}).then(() => setTimeout(() => _recsAsked.delete(txid), 20000)); }
    return _recsAsked.get(txid);
  }
  // For modules that read one transaction (the Inbox page): { txid, time, records: ['BT|…'] }. Throws when it cannot be read.
  bc.txRecords = async (txid) => { const [time, ...records] = await _txRecs(txid); return { txid, time, records }; };
  // → records, oldest first. `incomplete` on the array says that some transactions could not be read just now.
  async function _fetchRecordsForAddress(address, limit = 30) {
    if (!_histAsked.has(address)) {
      const p = bc.v2data ? bc.v2data.fetchHistory(address, { fresh: true }) : (async () => {
        const r = await fetch(`https://api.whatsonchain.com/v1/bsv/main/address/${address}/history`);
        if (r.status === 404) return []; // address has no history — normal for fresh wallets
        if (!r.ok) throw new Error('WOC ' + r.status);
        return r.json();
      })();
      _histAsked.set(address, p); p.catch(() => {}).then(() => setTimeout(() => _histAsked.delete(address), 3000));
    }
    const txs = await _histAsked.get(address);
    if (!Array.isArray(txs) || !txs.length) return [];
    const age = t => (t.height > 0 ? t.height : Infinity), rows = [...txs].sort((a, b) => (age(a) === age(b) ? 0 : age(a) - age(b))).slice(-limit), read = new Array(rows.length);
    let next = rows.length - 1, unread = 0;         // the newest are read first
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next >= 0) { const i = next--; try { read[i] = await _txRecs(rows[i].tx_hash || rows[i].txid); } catch { unread++; } }
    }));
    const records = rows.flatMap((row, i) => (read[i] || []).slice(1).map(raw => { const parts = raw.split('|'); return { type: parts[0], parts, raw, txid: row.tx_hash || row.txid, time: read[i][0] }; }));
    if (unread) records.incomplete = unread;
    return records;
  }
  // N-12 (flows-combined-review-2026-08-29, P1#11) — core.js's fallback
  // bc.messages/bc.agents/bc.apps (installed when the native services aren't
  // present) call this SAME-named function, but they live in core.js's own
  // IIFE and this one is scoped to shell.js's — an unreachable global that
  // has never existed. Every call threw a ReferenceError, caught by those
  // fallbacks' generic `catch { return []; }` and shown to the user as "no
  // messages"/"no agents"/"no apps" instead of a fetch failure. Exposed on
  // the shared `bc` object so core.js can reach the real implementation.
  bc._fetchRecordsForAddress = _fetchRecordsForAddress;

  /* ── Event Bus ─────────────────────────────────────────────────────────── */
  const Bus = {
    _h: {},
    on(e, fn) { (this._h[e] = this._h[e] || []).push(fn); return () => this.off(e, fn); },
    off(e, fn) { this._h[e] = (this._h[e] || []).filter(f => f !== fn); },
    emit(e, d) { (this._h[e] || []).forEach(fn => { try { fn(d); } catch(ex) { console.error('Bus', e, ex); } }); },
  };

  // Forward native window events into bus
  // N-17 fix (2026-08-29) — 'agents:updated'/'inbox:updated' are never
  // dispatched under 'bc:' + that name anywhere, and 'profile:updated' is
  // the wrong name (the real event is 'bc:profiles:updated', plural, which
  // shell.js already listens for directly elsewhere) -- none of the three
  // has a Bus.on() consumer either. Kept only the two real, consumed events.
  ['wallet:updated','approvals:updated']
    .forEach(k => window.addEventListener('bc:' + k, e => Bus.emit(k, e.detail)));

  /* ── Shell State ───────────────────────────────────────────────────────── */
  const State = {
    _s: {
      mode: bc.store.get('bc_v3_mode') || 'simple',
      route: { page: 'home', params: [] },
      wallet: { connected: bc.identity.isConnected(), address: bc.identity.getAddress() },
      inboxCount: 0,
      approvalsCount: 0,
      activeAgentsCount: 0,
      activeProfileId: null,
      profiles: [],
      loading: false,
      detailsItem: null,
      appRegistrations: {},
      installedApps: [],
      balance: null,
    },
    get(k) { return k ? this._s[k] : { ...this._s }; },
    set(partial) {
      Object.assign(this._s, partial);
      Bus.emit('state:change', this._s);
      _updateHeader();
      _updateStatus();
    },
  };
  bc.state = State._s; // expose to modules

  /* ── Router ────────────────────────────────────────────────────────────── */
  // 'wf-invite'/'grant-invite' (2026-07-20): both are real Router.navigate()
  // targets (line ~1686/1698 for /e/<txid> deep links, and wf-invite.js's own
  // "My Processes" list item click) but were missing here — navigate()'s own
  // gate (`if (!ROUTES.includes(page) ...) page = 'home'`) silently bounced
  // every one of those navigations to the home screen. Found via a real
  // mainnet run of tests/demo/03-workflow-assign.spec.js: "My Processes"
  // correctly found a WF_ASSIGN, but clicking into it went to home instead
  // of the invite detail screen. Pre-existing bug, not something this
  // session's other changes touched.
  // 'wf-proof' (2026-12-11, live Playwright check): the same bug, missed then —
  // /e/<MM_WF|WF_RUN|WF_STEP|WF_PAY txid> and the proof page's own "copy link"
  // and certificate QR (/wf-proof/<wfId>/<runId>) all landed on home, so the
  // page that downloads a proof pack for /verify could not be opened at all.
  const ROUTES = ['home','solutions','discover','post-need','run-agent','build-app','inbox','outbox','approvals','policy','tamagotchi','pixel','flows','mindmap','contracts','profile','wallet','protocol','taskboard','dns','social','contacts','bookstore','kb','facebox','optical','clawroll','poker','battleship','durak','monopoly','play','wf-mine','wf-invite','grant-invite','wf-proof','messenger','vote-tools','invoice','pay','claim','ledger','payroll','datamarket','rental','djNft','djnft','bonsaft','ogtom','starling','zk-token','nft'];
  // Dynamic app routes (app-{id}) are handled by _mountModule; keep ROUTES for static pages only

  /* ── Legacy page-id aliases (flows-product-repositioning-plan-2026-08-20 §B1) ─
   * The Flows product's canonical page id is 'flows' and its canonical route is
   * /v3/flows[/<flowId>[/<stepId>]]. 'mindmap' stays a first-class INPUT — it is
   * the id ~21 call-sites across bookstore/contracts/core/wf-invite/shell still
   * pass, it is what every /v3/mindmap/<boardId> deep link already shared
   * on-chain resolves to, and it is still the module filename + manifest key.
   * Normalising here (rather than renaming those call-sites) is what makes the
   * rename a UI change instead of a protocol migration: nothing that was ever
   * published stops working, and there is exactly ONE place that knows the two
   * names are the same product.
   * ⚠️ Alias resolution is INPUT-only: _path()/pushState always emit the
   * canonical id, so the address bar converges on /v3/flows after one hop. */

  /* ── Фаза N1 (flows-product-repositioning-plan-2026-08-20) — rollback lever ─
   * `flowsProductUI` covers exactly the USER-FACING shell of the repositioning:
   * the navigation label, the canonical route the address bar converges on,
   * and the home-screen description. Nothing else.
   *
   * What it deliberately does NOT cover, and why:
   *   • alias resolution — /v3/mindmap must keep resolving whether the flag is
   *     on or off. Turning the flag off to roll back a label must not break
   *     links, and turning it on must not break them either; the alias is a
   *     compatibility guarantee, not a feature;
   *   • the BPMN removal — there is nothing to roll back TO. The compatibility
   *     suite found no external consumer (Фаза A2), the export was never a
   *     round-trip format, and a flag would only preserve the ability to
   *     re-ship a claim the product cannot keep;
   *   • anything on the wire. MM_WF, the anchors and the storage keys are
   *     untouched by this plan, so a UI rollback is a UI rollback: no run
   *     stops, no definition changes meaning, nothing needs re-publishing.
   *
   * Off by localStorage, so a rollback is one line in a console and does not
   * need a re-deploy: localStorage.setItem('bc_v3_flag_flowsProductUI','0'). */
  const FLAG_KEY = (name) => 'bc_v3_flag_' + name;
  // solutionsUI (docs/plans/solutions-first-ui-plan-2026-12-10.md §3.2): ready-made
  // solutions lead the sidebar and home; the contract catalogue, the blank Flows
  // editor and early solutions move to a Lab group. On since the 2026-12-11
  // rollout; one browser goes back with localStorage bc_v3_flag_solutionsUI='0'.
  const FLAG_DEFAULTS = { flowsProductUI: true, solutionsUI: true };
  function _flag(name) {
    let v = null;
    try { v = localStorage.getItem(FLAG_KEY(name)); } catch {}
    if (v === '1') return true;
    if (v === '0') return false;
    return !!FLAG_DEFAULTS[name];
  }
  function _setFlag(name, on) {
    try { localStorage.setItem(FLAG_KEY(name), on ? '1' : '0'); } catch {}
  }

  const PAGE_ALIAS = { mindmap: 'flows' };
  // djNft: the Router compares segments exactly, so a hand-typed /djnft would
  // land on home — accept it as an input alias (the address bar converges to
  // /djNft). A separate line on purpose: the Flows compat suites pin the
  // literal above (local-test/flows-compat-test.mjs, flows-dod-test.mjs).
  PAGE_ALIAS.djnft = 'djNft';
  const _canonPage = (p) => PAGE_ALIAS[p] || p;

  // Root-level routing: '' when served from /<page>, '/v3' for legacy /v3/<page> paths.
  // Detected once from the entry URL so pushState keeps the same scheme the user came in with.
  const V3_BASE = (location.pathname === '/v3' || location.pathname.startsWith('/v3/')) ? '/v3' : '';

  // The id of an app comes from an address, from a chain record or from somebody's manifest, and it ends up in markup and in onclick.
  const APP_ID_RE = /^[\w.-]{1,80}$/;

  const Router = {
    current: 'home',
    _returnAfterWallet: null,   // page to return to after wallet connect
    _returnAfterOutbox: null,   // page to return to after outbox action
    _path(page, params = []) {
      // encodeURIComponent per segment, but keep '@' and ',' literal — both are
      // legal in URL path segments (RFC 3986) and the map deep-link grammar's
      // @lat,lon,zoom token must stay human-readable/shareable, not %40…%2C….
      const segs = params.filter(s => s !== undefined && s !== null && s !== '')
        .map(s => encodeURIComponent(String(s)).replace(/%40/gi, '@').replace(/%2C/gi, ','));
      if (page === 'home') return V3_BASE || '/';
      // Installed apps live under /a/<appId> at root (Pages redirects can't match an app-* prefix)
      // N1 — with the flag off the address bar keeps emitting the legacy
      // segment. Resolution is unaffected in either direction (see PAGE_ALIAS):
      // /v3/flows and /v3/mindmap both open the same product whatever the flag
      // says, so a rollback can never strand a link someone has already shared.
      let pseg = (!V3_BASE && page.startsWith('app-')) ? 'a/' + page.slice(4) : page;
      if (pseg === 'flows' && !_flag('flowsProductUI')) pseg = 'mindmap';
      return V3_BASE + '/' + pseg + (segs.length ? '/' + segs.join('/') : '');
    },
    _segments() {
      let p = location.pathname;
      if (p === '/v3' || p.startsWith('/v3/')) p = p.slice(3);
      return p.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch { return s; } });
    },
    _route(parts) {
      if (parts[0] === 'a' && parts[1]) return { page: 'app-' + parts[1], params: parts.slice(2) };
      const raw = parts[0] ? _canonPage(parts[0]) : '';
      const page = (raw && (ROUTES.includes(raw) || raw.startsWith('app-'))) ? raw : 'home';
      return { page, params: page === 'home' ? [] : parts.slice(1) };
    },
    async navigate(page, push = true, params = []) {
      page = _canonPage(page);
      if (!ROUTES.includes(page) && !(page.startsWith('app-') && APP_ID_RE.test(page.slice(4)))) page = 'home';
      if (page === 'protocol' && State.get('mode') !== 'pro') page = 'home';
      // 2026-12-23: collection pages moved from Contracts to NFT Studio; links already shared keep working.
      if (page === 'contracts' && params?.[0] === 'collection' && params[1]) { page = 'nft'; params = [params[1]]; if (!push) try { history.replaceState({ page, params }, '', this._path(page, params)); } catch {} }
      // H3.2 (round-2 plan, G3-2 — dirty-state contract) — give the CURRENT
      // module a chance to block navigation away from unsaved work. Optional
      // hook: absent (the overwhelming majority of modules) → zero behavior
      // change, same as before this existed.
      if (page !== this.current && _currentModule?.beforeUnmount) {
        let verdict = null;
        try { verdict = _currentModule.beforeUnmount(); } catch {}
        if (verdict?.block) {
          const ok = await window.__v3._shellConfirmGeneric(verdict.reason || 'You have unsaved changes. Leave anyway?');
          if (!ok) {
            // A popstate (browser back/forward) already moved the address
            // bar out from under us before calling navigate(…, push:false)
            // — put it back so the URL stays truthful about what's still on
            // screen. Not a perfect back-button UX (there's no native
            // beforeunload-style veto for pushState navigation), but honest:
            // the visible page and the address bar never disagree.
            if (!push) {
              const cur = State.get('route') || {};
              try { history.pushState({ page: this.current, params: cur.params || [] }, '', this._path(this.current, cur.params || [])); } catch {}
            }
            return;
          }
        }
      }
      // Remember origin page when navigating to wallet so connect can return there
      if (page === 'wallet' && this.current && this.current !== 'wallet') {
        this._returnAfterWallet = this.current;
      } else if (page !== 'wallet') {
        this._returnAfterWallet = null;
      }
      // Remember origin page when navigating to outbox from a content page
      const _outboxSkip = ['home', 'outbox', 'wallet'];
      if (page === 'outbox' && this.current && !_outboxSkip.includes(this.current)) {
        this._returnAfterOutbox = this.current;
      } else if (page !== 'outbox') {
        this._returnAfterOutbox = null;
      }
      // H3.4 (round-2 plan) — the back-chip only makes sense while still on
      // the page an intent/backRef navigation actually sent you to; any
      // OTHER navigation (sidebar click, another deep link, the chip's own
      // "go back" which clears it itself first) drops it.
      if (_backChip && _backChip.forPage !== page) _backChip = null;
      this.current = page;
      /* Задача 2.1 (flows-beginner-clarity-plan-2026-08-23) — the shell knew
       * which page was mounted but never said so in the DOM, so no stylesheet
       * could react to it. One attribute, set on the canonical (post-alias) id,
       * is what lets a page opt out of a global chrome control — see the
       * `.v3-modetoggle` rule in the stylesheet, and Задача 2.2 for why Flows
       * needs to. Deliberately the canonical id: /v3/mindmap and /v3/flows are
       * the same product and must not need two selectors. */
      try { document.getElementById('v3')?.setAttribute('data-page', page); } catch {}
      const path = this._path(page, params);
      if (push && history.pushState) history.pushState({ page, params }, '', path);
      State.set({ route: { page, params } });
      Bus.emit('route:change', { page, params });
      _setWide(page);   // before the module measures its place
      _mountModule(page, params);
      try { bc.track?._open?.(page); } catch {}
      // Lab → Early access is its own row (key 'solutions-early'), not the Solutions row.
      _setSidebarActive(page === 'solutions' && params?.[0] === 'early' ? 'solutions-early' : page);
      _setHeaderTitle(page);
      _setSidebarOpen(false);
      _popCloseAll();
      _recentPush(page);
      _fabClosePopupEl();
      _fabUpdate();
      _updateBackChip();
    },
    // Modules call ctx.setParams([...]) when their internal selection changes
    // (board/task/post/etc.) so the address bar always holds a shareable deep link.
    setParams(params = []) {
      const page = this.current;
      if (!page || page === 'home') return;
      try { history.replaceState({ page, params }, '', this._path(page, params)); } catch {}
      State._s.route = { page, params };
    },
    init() {
      window.addEventListener('popstate', () => {
        if (location.pathname.startsWith('/d/')) { _handleDnsLink(location.pathname.split('/')[2]); return; }
        const r = this._route(this._segments());
        this.navigate(r.page, false, r.params);
      });
      // Universal entity deep link: ?entity=<txid> → fetch TX, detect type, route to module
      const entityParam = new URLSearchParams(location.search).get('entity');
      if (entityParam) { _handleEntityDeepLink(entityParam); return; }
      // /e/* rewrite: entity in pathname
      if (location.pathname.startsWith('/e/')) {
        const eTxid = location.pathname.replace(/^\/e\//, '').split('/')[0];
        if (eTxid && /^[0-9a-f]{64}$/i.test(eTxid)) { _handleEntityDeepLink(eTxid); return; }
      }
      // DNS name resolver: ?dns_name=<name> OR /d/<name> pathname
      const dnsNameParam = new URLSearchParams(location.search).get('dns_name');
      const dnsPart = location.pathname.startsWith('/d/') ? location.pathname.replace(/^\/d\//, '').split('/')[0] : '';
      const dnsName = dnsNameParam || dnsPart;
      if (dnsName) { _setWide(true); _handleDnsLink(dnsName); return; }   // most names lead to an app; navigate() sets it right for the others
      // Tag deep link: ?tag=<name> OR /t/<name> pathname → discover tag-view
      const tagParam = new URLSearchParams(location.search).get('tag');
      const tagPart = location.pathname.startsWith('/t/') ? location.pathname.replace(/^\/t\//, '').split('/')[0] : '';
      let tagName = tagParam || tagPart;
      if (tagName) {
        try { tagName = decodeURIComponent(tagName); } catch {}
        this.navigate('discover', false, ['tag', tagName]);
        return;
      }
      // v3path from query (302 redirect) OR location.pathname (/v3/* or root /* 200 rewrite).
      // Non-route first segments (e.g. /liquid_fast) land on home via _route().
      const _v3pathParam = new URLSearchParams(location.search).get('v3path') || '';
      const _rawSegments  = _v3pathParam
        ? _v3pathParam.split('/').filter(Boolean)
        : this._segments();
      const r = this._route(_rawSegments);
      this.navigate(r.page, false, r.params);
    },
  };

  // Listens for the bc.wallet "forgot passphrase" flow's navigate request
  // (see tools/split-core.mjs / docs/optimization-plan.md § 2.2 — bc.wallet moved to
  // v3-core.js and can no longer call Router directly).
  window.addEventListener('bc:navigate-request', (ev) => {
    try {
      const detail = ev?.detail || {};
      const page = detail.page || 'home';
      const params = Array.isArray(detail.params) ? detail.params : [];
      // H3.1/H3.4 (round-2 plan) — bc.intent.post() dispatches this SAME
      // event (core.js can't call Router directly), so a fresh intent's
      // backRef rides along here too. peek() only (never take()) — the
      // destination module's own mount() is the one-shot consumer of the
      // FULL intent object (action/payload/backRef); this is purely a
      // shell-level echo for the back-chip. A freshness check guards
      // against attaching a STALE, never-consumed intent (module never
      // called take()) to an unrelated navigate-request — this event also
      // fires for bc.wallet's forgot-passphrase flow, which posts no intent.
      const intent = bc.intent?.peek?.();
      if (intent?.backRef?.page && (Date.now() - (Number(intent.ts) || 0)) < 5000) {
        _backChip = { backRef: intent.backRef, forPage: page };
      }
      if (detail.path) {
        // round-4e: the widget asks for an EXACT deep link (may carry ?query=
        // that _path() would drop) — push the URL verbatim, then mount with
        // the same params without a second pushState.
        try { history.pushState({ page, params }, '', String(detail.path)); } catch {}
        Router.navigate(page, false, params);
      } else {
        Router.navigate(page, true, params);
      }
    } catch {}
  });

  /**
   * The transaction behind an /e/ link. The JSON route goes to WhatsOnChain, which answers 429 in bursts, and the link then stayed on
   * the home page. The raw bytes have more sources (cache, JungleBus), so when the JSON does not come, the outputs are read from them.
   */
  async function _entityTx(txid) {
    for (let i = 0; i < 3; i++) {
      const tx = await bc.v2data.fetchTx(txid).catch(() => null);
      if (tx?.vout?.length) return tx;
      const hex = await bc.v2data.fetchTxHex(txid).catch(() => null);
      if (hex) { try { return { txid, vout: _voutOfHex(hex) }; } catch (_) {} }
      await new Promise(r => setTimeout(r, 1500 * (i + 1)));
    }
    return null;
  }
  /** Outputs of a raw transaction in the shape the /e/ router reads: value and scriptPubKey {hex, asm of a data output}. */
  function _voutOfHex(hex) {
    let p = 8; // version
    const take = n => { if (p + n * 2 > hex.length) throw new Error('short tx'); const x = hex.slice(p, p + n * 2); p += n * 2; return x; };
    const le = n => (take(n).match(/../g) || []).reverse().reduce((a, b) => a * 256 + parseInt(b, 16), 0);
    const vi = () => { const f = le(1); return f < 253 ? f : le(f === 253 ? 2 : f === 254 ? 4 : 8); };
    for (let n = vi(); n > 0; n--) { take(36); take(vi()); take(4); }
    const out = [];
    for (let n = vi(), i = 0; i < n; i++) {
      const value = le(8) / 1e8, h = take(vi()), at = h.startsWith('006a') ? 4 : h.startsWith('6a') ? 2 : 0;
      let asm = '';
      if (at) {
        const push = [];
        for (let q = at; q < h.length;) {
          const num = k => { const x = (h.slice(q, q + k * 2).match(/../g) || []).reverse().reduce((a, b) => a * 256 + parseInt(b, 16), 0); q += k * 2; return x; };
          const op = num(1), len = op <= 75 ? op : op === 76 ? num(1) : op === 77 ? num(2) : op === 78 ? num(4) : 0;
          if (len) { push.push(h.slice(q, q + len * 2)); q += len * 2; }
        }
        asm = (at === 4 ? '0 ' : '') + 'OP_RETURN ' + push.join(' ');
      }
      out.push({ n: i, value, scriptPubKey: { hex: h, asm } });
    }
    return out;
  }
  async function _handleEntityDeepLink(txid) {
    Router.navigate('home', false, []);
    try {
      const tx = await _entityTx(txid);
      for (const vout of (tx?.vout || [])) {
        if ((vout.value ?? vout.satoshis ?? 1) !== 0) continue;
        const asm = vout.scriptPubKey?.asm || '';
        if (!asm.includes('OP_RETURN')) continue;
        const decoded = _decodeOpReturn(asm);
        // A Tamagotchi contract step (tgStep / tgRoll / tgPrice / tgBuy / tgGive / tgHeir): binary body, no '|' fields.
        // Any transaction of the pet's chain opens the pet (the page follows the chain to its current state).
        if (decoded && /^tg(Step|Roll|Price|Buy|Give|Heir)/.test(decoded)) { Router.navigate('tamagotchi', false, [txid]); return; }
        // A paint or a rent of a Pixel plot: 'UPDATE_49PX_PLOT261' or 'RENT_P3_1BLK', a comment may follow. It opens the picture at that plot.
        const plot = /^(?:UPDATE_\d+PX_PLOT|RENT_P)(\d{1,3})(?!\d)/.exec(decoded || ''); if (plot && +plot[1] < 625) { Router.navigate('pixel', false, [String(+plot[1])]); return; }
        if (!decoded || !decoded.includes('|')) continue;
        const type = decoded.split('|')[0];
        const parts = decoded.split('|');
        if (type === 'MM')          { Router.navigate('mindmap',   false, [parts[1]]);      return; }
        if (type === 'TK')          { Router.navigate('taskboard', false, [txid]);           return; }
        if (type === 'BZ' && /^[0-9a-f]{64}_\d{1,4}$/.test(parts[3] || '')) { Router.navigate('bonsaft', false, [parts[3]]); return; } // a care record opens its tree
        if (type === 'GP')          { Router.navigate('social',    false, [txid]);           return; }
        if (type === 'PF')          { Router.navigate('profile',   false, [parts[1] || txid]); return; }
        if (type === 'AG')          { Router.navigate('run-agent', false, [txid]);          return; }
        if (type === 'TGZK:NEW' || type === 'TGZK:OWN') { Router.navigate('tamagotchi', false, [txid]); return; }
        if (type === 'CD')          { Router.navigate('build-app', false, [txid]);          return; }
        // ML|<id>|1|1|<JSON manifest> → same detail view as CD (Build App reads
        // both a raw CD module and a manifest listing through the same appId).
        if (type === 'ML')          { Router.navigate('build-app', false, [parts[1] || txid]); return; }
        // MN|CREATE|gameId|… → monopoly game invite link (/e/<createTxid>).
        // gameId sits at parts[2] for EVERY MN subtype (CREATE/CHAIN_COMMIT/
        // CHECKPOINT/SETTLE all share that field position), so this one branch
        // already covers the whole family — not just CREATE.
        if (type === 'MN')          { Router.navigate('monopoly', false, [parts[2] || txid]); return; }
        // PK|V12TABLE|tableId|… (table announce) and PK|V12PLAYER|tableId|seat|…
        // (seat announce) both carry tableId at parts[2] — same destination.
        if (type === 'PK' && (parts[1] === 'TABLE' || parts[1] === 'V12PLAYER')) { Router.navigate('poker', false, [parts[2] || txid]); return; }
        // DK|CREATE|gameId|…, DK|JOIN|…, DK|COMMIT|…, DK|REVEAL|…, DK|WIN|… —
        // gameId is parts[2] for every Durak subtype (durak.js draftRecord call
        // sites all agree on this position).
        if (type === 'DK')          { Router.navigate('durak', false, [parts[2] || txid]); return; }
        // BB|CREATE|id|…, BB|JOIN|…, BB|COMMIT|…, BB|REVEAL|…, BB|WIN|id|… —
        // same story for Battleship (battleship.js draftRecord call sites).
        if (type === 'BB')          { Router.navigate('battleship', false, [parts[2] || txid]); return; }
        // CR|TABLE|id|…, CR|SETTLE|tableId|…, CR|RATE|tableId|… — Clawroll,
        // id/tableId always parts[2].
        if (type === 'CR')          { Router.navigate('clawroll', false, [parts[2] || txid]); return; }
        // DN|REG|name|…, DN|UPD|…, DN|RENEW|…, DN|SELL|…, DN|XFER|…, DN|ESCROW|…,
        // DN|IDX|… — every DNS record subtype carries `name` at parts[2]. Was
        // previously reachable only via /d/<name>; a raw /e/<txid> DNS record
        // link (e.g. from an explorer) now resolves too.
        if (type === 'DN')          { Router.navigate('dns', false, [parts[2] || txid]); return; }
        // SC|D|1|tid|contractName|ownerPkh|stateHash|instanceId|ts|boardId|nodeId|genesisBinding
        //   — a contract DEPLOY index record: this txid IS the instance genesis.
        // SC|I / SC|C are call breadcrumbs; those name the instance they acted
        // AGAINST in a later field, and the txid in hand is the breadcrumb, not
        // the instance — so they route by that field, not by `txid`.
        //
        // Added 2026-08-05 (P2.7). Every other entity type in this table has
        // been routable by bare txid for a while; contracts — the one family
        // whose entities are literally identified by txid everywhere in the UI —
        // were not, so pasting an instance into /e/ fell through to the generic
        // handler. The Contracts module's own deep link is /contracts/<Name>/<txid>,
        // and contractName is right there in the record, so no lookup is needed.
        if (type === 'SC' && parts[1] === 'D') {
          Router.navigate('contracts', false, [parts[4] || '', txid].filter(Boolean));
          return;
        }
        if (type === 'SC' && (parts[1] === 'I' || parts[1] === 'C')) {
          // SC|I|1|tid|instanceId|contractName|method|actorPkh|instanceTxid|…
          const instTxid = /^[0-9a-f]{64}$/i.test(parts[8] || '') ? parts[8] : '';
          Router.navigate('contracts', false, [parts[5] || '', instTxid || txid].filter(Boolean));
          return;
        }
        // CONTENT_REQ|boardId|scope|buyerAddr|… — an old paid-access request against
        // a MindMap board; boardId (the actual shareable entity) is parts[1].
        if (type === 'CONTENT_REQ') { Router.navigate('mindmap', false, [parts[1] || txid]); return; }
        // REACT|gpTxid|emoji|reactorAddr|ts and REVIEW|gpTxid|stars|text|addr|ts —
        // both point at a GP social post, gpTxid always parts[1].
        if (type === 'REACT' || type === 'REVIEW') { Router.navigate('social', false, [parts[1] || txid]); return; }
        // TR|id|bid|myAddr|sats — a bid on a taskboard task, id (the task) at parts[1].
        if (type === 'TR')          { Router.navigate('taskboard', false, [parts[1] || txid]); return; }
        // TC2|id|<JSON: {decision, task_id, ...}> / DR2|id|<JSON: {task_id, ...}> —
        // the task reference is inside the JSON payload (not a delimited field),
        // so it needs a parse; falls back to the record's own `id` field, then txid.
        if (type === 'TC2' || type === 'DR2') {
          let taskId = parts[1] || null;
          try { const j = JSON.parse(parts.slice(2).join('|')); if (j?.task_id) taskId = j.task_id; } catch {}
          Router.navigate('taskboard', false, [taskId || txid]); return;
        }
        // ATP|postId|appTxid|… (boost lock) and ATTEST|appTxid|… (community
        // up/down) — both reference an app listing; per CLAUDE.md § App
        // Discovery, ATP/ATTEST are currently only wired up for #APPS/
        // #APP_TOP_20, so appTxid (not postId) is the safer destination.
        if (type === 'ATP')         { Router.navigate('build-app', false, [parts[2] || txid]); return; }
        if (type === 'ATTEST')      { Router.navigate('build-app', false, [parts[1] || txid]); return; }
        // AG_HOST|agId|addr|ts — a runner announcing it hosts agent `agId`.
        // Honest limitation: run-agent.js has no per-agentId detail view yet
        // (only 'new'/'list'/'runtime' tabs — see its mount()), so this lands
        // on Control Room (where live host roles/runtime status live) rather
        // than a dead-end map/discover view. Tracked as a real gap, not
        // silently swallowed.
        if (type === 'AG_HOST')     { Router.navigate('run-agent', false, ['runtime']); return; }
        // WF_RUN|<wfId>|<runId>|<stepIdx>|<status>|<txid?>|<ts_sec> and
        // WF_STEP|1|<wfId>|<runId>|<stepIdx>|<actorAddr>|<event>|<payload_b64>|<ts>
        // — runner/actor progress breadcrumbs. Route to the same read-only
        // wf-proof module MM_WF uses (H4.1/H4.3, round-2 plan G4-1/G4-3),
        // now carrying runId + stepIdx so the page can focus that one row.
        if (type === 'WF_RUN')      { Router.navigate('wf-proof', false, ['', parts[1], parts[2], parts[3]]); return; }
        if (type === 'WF_STEP' && parts[1] === '1') { Router.navigate('wf-proof', false, ['', parts[2], parts[3], parts[4]]); return; }
        // WF_PAY|<wfId>|<runnerId>|<ts> — headless-runner funding breadcrumb
        // (mindmap.js). Not tied to one run, so no runId/stepIdx to pass.
        if (type === 'WF_PAY')      { Router.navigate('wf-proof', false, ['', parts[1]]); return; }
        // MM_TPL|<boardId>|<title>|<category>|<b64>|<ts> — community template
        // listing (G1 of the master plan: "a template can't be shared by
        // link"). No standalone template-detail page exists, so this opens
        // the Template Gallery focused on that card (mindmap.js mount()).
        if (type === 'MM_TPL')      { Router.navigate('mindmap', false, ['tpl', parts[1] || txid]); return; }
        // SC|D|1|tid|contractName|… (deploy TX = contract UTXO) → contracts detail + sandbox
        // SC|I|1|tid|iid|contractName|method|actor|instanceTxid|… → contracts by instance
        // SC|R|1|tid|… (community template) → Community tab
        if (type === 'SC') {
          const sub = parts[1];
          if (sub === 'D' && parts[4]) { Router.navigate('contracts', false, [parts[4], txid]); return; }
          if ((sub === 'I' || sub === 'C') && parts[5]) {
            const inst = /^[0-9a-f]{64}$/i.test(parts[8] || '') ? parts[8] : txid;
            Router.navigate('contracts', false, [parts[5], inst]); return;
          }
          if (sub === 'R') { Router.navigate('contracts', false, ['view', 'community']); return; }
          Router.navigate('contracts', false, []); return;
        }
        // BOOK_LIST|2|storeId|bookId|... → bookstore module, open book detail
        if (type === 'PVZ1' || type === 'PVZ1O') { const film = parts[type === 'PVZ1O' ? 4 : 2] || ''; Router.navigate('app-app_previz_mybupy0w', false, /^[0-9a-f]{20}$/.test(film) ? [film, 'v-' + txid.slice(0, 16)] : ['x-' + txid]); return; }   // a record of a film in Previz
        if (type === 'APP_PAY' && /^[\w.-]{1,80}$/.test(parts[2] || '')) { Router.navigate('app-' + parts[2], false, []); return; }
        if (type === 'BOOK_LIST')   { Router.navigate('bookstore', false, [parts[3] || txid]); return; }
        // BOOK_STORE|2|storeId|... → bookstore module, open store view
        if (type === 'BOOK_STORE')  { Router.navigate('bookstore', false, ['store', parts[2] || txid]); return; }
        // DM_LIST|1|productId|… → Data Market product; DM_SHOP|1|shopId|… → its shop view
        if (type === 'DM_LIST')     { Router.navigate('datamarket', false, ['p', parts[2] || txid]); return; }
        if (type === 'DM_SHOP')     { Router.navigate('datamarket', false, ['s', parts[2] || txid]); return; }
        // RN_ITEM → the rental item; RN_BOOK → that booking (both ids are transaction ids)
        if (type === 'RN_ITEM')     { Router.navigate('rental', false, ['i', txid]); return; }
        if (type === 'RN_BOOK')     { Router.navigate('rental', false, ['b', txid]); return; }
        // KB_META|kbId|... → kb module
        if (type === 'KB_META')     { Router.navigate('kb', false, [parts[1] || txid]); return; }
        // KB_CMT|commentId|kbId|ref|... → kb discuss thread
        if (type === 'KB_CMT')      { Router.navigate('kb', false, [parts[2], parts[3]]); return; }
        // WF_ASSIGN|1|wfId|runId|stepIdx|actorAddr|payload_b64|deadline|ts —
        // Фаза B1 (product-improvement-master-plan.md): invite-link to a
        // single workflow step. Routes to the lightweight wf-invite module
        // (NOT the full mindmap.js — a participant clicking a link from a
        // messenger shouldn't have to pull down a 676KB board editor just to
        // see "what do I need to do").
        if (type === 'WF_ASSIGN' && parts[1] === '1') {
          Router.navigate('wf-invite', false, [txid, parts[2], parts[3], parts[4], parts[5]]);
          return;
        }
        // EK_GRANT_INVITE|1|scope|boardId|toAddr|ivB64|encB64|expiresAt|ts —
        // H2.2 (round-2 plan, G2-2): a grant step's invite link. The actual
        // decrypt key rides in the URL FRAGMENT (#k=<hex>), which never
        // reaches this routing layer or any server — wf-invite.js's own
        // grant-invite screen reads the fragment directly (see its own
        // Fragment-safety comment; shell.js itself must stay hash-free per
        // new-module-guide.md § Fragment-safety / unit-tests/fragment-safety
        // .test.mjs's strict absence check on this exact file).
        if (type === 'EK_GRANT_INVITE' && parts[1] === '1') {
          Router.navigate('grant-invite', false, [txid, parts[2], parts[3], parts[4], parts[5], parts[6], parts[7]]);
          return;
        }
        // MM_WF|1|wfId|boardId|<b64json> (or, 2026-08-02 audit follow-up,
        // MM_WF|2|wfId|boardId|ownerAddr|total|idx|gen|<b64chunk> once a
        // definition needs chunking — mindmap.js's _publishHeadlessWorkflow
        // has the full wire-format rationale; wfId stays at parts[2] in
        // BOTH versions) — Фаза G4 (product-improvement-master-plan.md): a
        // published headless workflow definition. Routes to the lightweight,
        // read-only wf-proof module (NOT mindmap.js's 676KB board editor) —
        // a shareable "proof of execution" timeline for anyone who gets this
        // link, wallet or no wallet. A v2 link may land on chunk txid > 0
        // (not necessarily the lead chunk) — wf-proof's own _fetchDef only
        // decodes a lone chunk when it's a complete total:1 record, but it
        // still has wfId here to fall back to bc.data.fetchWorkflowDetail
        // for boardId/ownerAddr/status, same graceful degradation as every
        // other "chain-scan/worker missed it" fallback in that module.
        if (type === 'MM_WF' && (parts[1] === '1' || parts[1] === '2')) {
          Router.navigate('wf-proof', false, [txid, parts[2]]);
          return;
        }
        break;
      }
      // OGTOM: output 1 is the binary record 'OGT1' (a cat) or 'ZBR1' (a zebra) |kind|step|origin|…; the id is the origin (the mint for kind 0)
      {
        let r = String(tx?.vout?.[1]?.scriptPubKey?.hex || '').toLowerCase();
        if (r.startsWith('6a')) r = '00' + r;
        if (/^006a4c[0-9a-f]{2}(4f475431|5a425231)/.test(r)) {
          const origin = r.slice(16, 18) === '00' ? txid : (r.slice(26, 90).match(/../g) || []).reverse().join('');
          Router.navigate('ogtom', false, [origin]); return;
        }
      }
      // Starling: the binary record 'STL1' |kind|origin (txid in internal order, output number)|… follows the birds, so it is output 1, 2 or later;
      // a bird is named by the output it was born in, and an egg (kind 0, no origin yet) is output 0 of this very transaction
      for (const o of tx?.vout || []) {
        const hex = String(o?.scriptPubKey?.hex || '').toLowerCase(), m = /^(?:00)?6a(?:4c)?[0-9a-f]{2}53544c31[0-9a-f]{2}(?:([0-9a-f]{64})([0-9a-f]{8}))?/.exec(hex);
        // a note about a room where birds sit: 'STR1' |what|room (8 bytes)|…
        const room = /^(?:00)?6a(?:4c..|4d....|..)53545231[0-9a-f]{2}([0-9a-f]{16})/.exec(hex); if (room) { Router.navigate('starling', false, ['room', room[1]]); return; }
        if (!m) continue;
        const back = (h) => h.match(/../g).reverse().join('');
        Router.navigate('starling', false, [m[1] ? back(m[1]) + '_' + parseInt(back(m[2]), 16) : txid + '_0']); return;
      }
      // No OP_RETURN match → check for a 1Sat ordinal/BSV-20 inscription (lives in a 1-sat
      // output's locking script, not an OP_RETURN) → route to Contracts → My Assets token view.
      for (let i = 0; i < (tx?.vout || []).length; i++) {
        let hex = String(tx.vout[i]?.scriptPubKey?.hex || '').toLowerCase();
        if (hex.startsWith('63036f726451')) hex = '00' + hex; // WOC's JSON may drop the leading OP_FALSE (see _parseInscription1Sat)
        if (!hex.startsWith('0063036f726451')) continue;
        // A djNft song ({"p":"p16",…}, NAUTILUS {"p":"nau",…} or a session {"p":"ses",…}) opens the instrument, not the Contracts token view.
        const dj = _isP16Inscription(hex);
        if (dj) { Router.navigate('djNft', false, dj === 'nau' ? ['nautilus', txid + '_' + i] : dj === 'ses' ? ['session', txid + '_' + i] : [txid + '_' + i]); return; }
        if (_isBonsaiInscription(hex)) { Router.navigate('bonsaft', false, [txid + '_' + i]); return; }
        // A picture opens in NFT Studio (the types it shows: PNG, JPEG, WebP, GIF); BSV-20 tokens and the rest stay in Contracts.
        if (/^image\/(png|jpeg|webp|gif)$/.test(_parseInscription1Sat(hex)?.contentType || '')) { Router.navigate('nft', false, ['i', txid + '_' + i]); return; }
        Router.navigate('contracts', false, ['token', txid + '_' + i]); return;
      }
    } catch {}
    // The transactions that put the 625 plots of Pixel on the chain carry no text: the list of plots names them.
    try {
      const p = (await (await fetch('/pixel-board/deployed_plots/pixelplot28_mainnet.json')).json()).find(x => x.txid === txid.toLowerCase());
      if (p) { Router.navigate('pixel', false, [String(p.index)]); return; }
    } catch {}
    // Unrecognized TX type → discover 'item' view (centers the map on the record
    // and opens its popup). A bare [txid] param used to be silently ignored by
    // discover.mount — the link "worked" but showed nothing.
    Router.navigate('discover', false, ['item', txid]);
  }

  async function _handleDnsLink(name) {
    // Fast resolver: not the whole of bc.dns.resolve
    // (it would wait for the index first). Instead: 3s for the index, then the name's own address.
    if (!name) return;
    let cleanName = String(name).toLowerCase().replace(/\.bit$/, '').trim(); try { cleanName = decodeURIComponent(cleanName).toLowerCase(); } catch {}
    const main = document.getElementById('v3-main');
    // The name comes from the address and is shown in the page below: only what a name can be, never markup.
    if (!/^[\p{L}\p{N}._-]{1,64}$/u.test(cleanName)) { if (main) main.innerHTML = '<div class="v3-fallback"><h2>This is not a name</h2><p style="color:var(--c-text2);font-size:13px">Check the link.</p></div>'; return; }
    // /d/<name>/<more>: what follows the name goes to the app it leads to, e.g. the song a Millibar link plays.
    const rest = location.pathname.startsWith('/d/') ? Router._segments().slice(2) : [];
    const from = location.pathname, seq = ++_mountSeq, left = () => seq !== _mountSeq || location.pathname !== from;
    if (main) main.innerHTML = `<div class="v3-loading"><div class="v3-spin"></div><div style="margin-top:8px;font-size:12px;color:var(--c-text3)">Resolving <strong>${cleanName}</strong>…</div></div>`;

    try {
      let state = null;

      // Path A: worker snapshot (3s cap — only if already indexed)
      try {
        const raw = await Promise.race([
          fetch(bc.net?.customSnapshotUrl?.('dns') || '/public-index/snapshot/dns', { cache: 'no-store' }).then(r => r.ok ? r.json() : null),
          new Promise(r => setTimeout(() => r(null), 3000))
        ]);
        const d = raw?.domains?.[cleanName];
        if (d?.targetRef) {
          const now = Math.floor(Date.now() / 1000);
          state = { ...d, _source: 'worker', confirmed: true,
            status: d.expiresAt && d.expiresAt < now ? 'EXPIRED' : 'ACTIVE' };
        }
      } catch {}

      // Path B: the records at the name's own address, by the rules of names (bc.dns, max 15s). No answer is not "not registered".
      if (!state) {
        try { await window.__bcLoadSdk?.(); } catch {}   // the home screen opens names without it
        state = await Promise.race([bc.dns.resolve(cleanName, { chainOnly: true, force: true }), new Promise(r => setTimeout(r, 15000, null))]).catch(() => null);
        if (!state || state.status === 'UNKNOWN') throw new Error('no answer from the blockchain just now, try again in a minute');
      }
      if (left()) return;

      if (!state?.targetRef) {
        if (main) main.innerHTML = `<div style="padding:40px;text-align:center;color:var(--c-text3)">
          <div style="font-size:32px;margin-bottom:16px">🔍</div>
          <div style="font-size:16px;font-weight:700;color:var(--c-text);margin-bottom:8px">${cleanName}</div>
          <div>DNS name not registered.</div>
          <button onclick="__v3.nav('dns',${jsq(cleanName)})" style="margin-top:16px;padding:8px 16px;background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:6px;cursor:pointer">Register →</button>
        </div>`;
        return;
      }

      // What Build App registered until 2026-12-31 names the manifest and not the app; it opened the front page. The list knows whose it is.
      if (state.targetType === 'manifest') {
        const list = Object.values((await bc.data?.fetch?.('apps').catch(() => null))?.apps || {}), ref = String(state.targetRef).toLowerCase();
        const a = list.find(x => x.txid === ref || x.versions?.some?.(v => v.txid === ref)); if (a) state = { ...state, targetType: 'app', targetRef: a.appId };
      }
      if (left()) return;
      // An app keeps the short address it was opened by: that is the one people copy and send on.
      const navigated = bc.dns.navigate(state, { params: rest, navigate: (page, params) => Router.navigate(page, !page.startsWith('app-'), params || []) });
      // targetType==='url' opens the target in a NEW tab (bc.dns.navigate's window.open
      // call) and returns true without ever touching this tab's own view — left as-is,
      // THIS tab stayed stuck on the "Resolving…" spinner forever (real bug, found
      // 2026-07-21 live-testing D1: /d/health, a real registered url-type name, never
      // got past the spinner). Give this tab an honest resting state instead.
      if (navigated && state.targetType === 'url') {
        const href = String(state.targetRef || '').startsWith('http') ? state.targetRef : 'https://' + state.targetRef;
        if (main) main.innerHTML = `<div style="padding:40px;text-align:center;color:var(--c-text3)">
          <div style="font-size:32px;margin-bottom:16px">↗</div>
          <div style="font-size:16px;font-weight:700;color:var(--c-text);margin-bottom:8px">${cleanName}</div>
          <div>Opened in a new tab.</div>
          <a href="${_escHtml(href)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:16px;padding:8px 16px;background:var(--c-accent);color:#000;font-weight:700;border-radius:6px;text-decoration:none">Open again →</a>
        </div>`;
        return;
      }
      if (!navigated) Router.navigate('dns', false, [cleanName]);
    } catch (e) {
      if (left()) return;
      console.error('[dns-link]', e);
      if (main) main.innerHTML = `<div style="padding:40px;text-align:center;color:var(--c-text3)">
        <div style="font-size:32px;margin-bottom:12px">⚠️</div>
        <div>Could not resolve <strong>${cleanName}</strong>: ${_escHtml(e.message)}</div>
        <button onclick="__v3.nav('dns',${jsq(cleanName)})" style="margin-top:12px;padding:8px 16px;background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:6px;cursor:pointer">DNS module</button>
      </div>`;
    }
  }

  function _refreshInstalledSidebar() {
    const el = document.getElementById('v3-sb-installed-apps');
    if (!el) return;
    const apps = State.get('installedApps') || [];
    // Filter out built-ins already in sidebar
    const builtins = new Set(['tamagotchi', 'pixel', 'mindmap', 'bookstore', 'facebox', 'optical', 'clawroll', 'poker', 'battleship', 'durak', 'monopoly', 'messenger', 'djNft', 'p16', 'bonsaft', 'ogtom', 'starling']);
    const custom = apps.filter(a => a && !builtins.has(a.id) && APP_ID_RE.test(a.id));
    if (!custom.length) { el.innerHTML = ''; return; }
    el.innerHTML = custom.map(a => {
      const icon = _escHtml(a.icon || '📦');
      const pageId = 'app-' + a.id;
      return `<button class="v3-sb-item" data-page="${pageId}" onclick="__v3.nav(${jsq(pageId)})" title="${_escHtml(a.name)}">`
        + `<span class="ico">${icon}</span>${_escHtml(a.name.slice(0,14))}`
        + `</button>`;
    }).join('');
    _applyAppUpdateDots(); // re-render wiped any update dots — reapply from cache
  }

  // ── Top 7 sidebar — global app ranking by real AtpLock sats×time ────────────
  // docs/plans/top7-menu-real-locks-plan.md. Reads the apps snapshot's `top20`
  // (indexer aggregates unspent ATP2 lock UTXOs, score = Σ lockSats×remainingDays)
  // via the same bc.data.fetch('apps') call the update-dots already make — zero
  // extra requests. Shows 7 rows collapsed with a `▾ ещё N` expander to 20.
  let _top20Cache = null, _top7Expanded = false;
  let _provEnv = '';   // last-generated self-host .env (plan Phase 3 provision modal → Copy)
  try { _top7Expanded = localStorage.getItem('bc_v3_top7_expanded') === '1'; } catch {}
  function _renderTop7Rows() {
    const el = document.getElementById('v3-sb-top7');
    if (!el) return;
    const list = Array.isArray(_top20Cache) ? _top20Cache.filter(a => a && a.appId) : [];
    if (!list.length) return; // keep the placeholder button from _renderSidebarNav
    const builtinPages = new Set(MENU.map(m => m.page));
    const installed = new Set((State.get('installedApps') || []).map(a => a.id));
    const medals = ['🥇', '🥈', '🥉'];
    const shown = _top7Expanded ? list.slice(0, 20) : list.slice(0, 7);
    const row = (a, i) => {
      const rank = medals[i] || (i + 1) + '.';
      const icon = _escHtml(a.icon || '📦');
      const nav = builtinPages.has(a.appId) ? a.appId : (installed.has(a.appId) ? 'app-' + a.appId : 'build-app');
      const dim = i >= 7 ? 'opacity:.7;' : '';
      const kSats = a.totalSats ? ` title="${Number(a.totalSats).toLocaleString()} sats locked · ${_escHtml(a.boosters || 1)} booster(s)"` : '';
      return `<button class="v3-sb-item" style="${dim}" onclick="__v3.nav(${jsq(nav)})"${kSats}>`
        + `<span class="ico" style="font-size:12px;width:18px;text-align:center">${rank}</span>`
        + `<span style="margin-right:4px">${icon}</span>${_escHtml(String(a.name || a.appId).slice(0, 12))}</button>`;
    };
    let html = shown.map(row).join('');
    if (list.length > 7) {
      html += _top7Expanded
        ? `<button class="v3-sb-item" style="opacity:.55;font-size:11px" onclick="__v3.toggleTop7()">▴ less</button>`
        : `<button class="v3-sb-item" style="opacity:.55;font-size:11px" onclick="__v3.toggleTop7()">▾ ${Math.min(list.length, 20) - 7} more</button>`;
    }
    el.innerHTML = html;
  }
  async function _refreshTop7Sidebar() {
    if (!bc.data?.fetch) return;
    try {
      const snap = await bc.data.fetch('apps').catch(() => null);
      _paintHomePrices(snap?.apps);
      const top = Array.isArray(snap?.top20) ? snap.top20 : (Array.isArray(snap?.top7) ? snap.top7 : null);
      if (!top) return;
      _top20Cache = top;
      _renderTop7Rows();
    } catch {}
  }

  // ── "Update available" sidebar dot (docs/plans/third-party-dev-experience-plan.md § 3.2) ──
  // Compares each installed app's pinned ML txid against the latest valid ML
  // for that appId in the apps snapshot (bc.data.fetch('apps') — worker-first,
  // 90s-cached; the indexer already enforces same-author, so a hijacker's
  // manifest can never register as an "update" here). Display only: the
  // actual update action lives in Build App → Installed, one click, never
  // automatic. Null result (worker down, chain fallback shape) = no dots —
  // this is a hint, not a health check worth a 12s chain scan at boot.
  let _appUpdates = null; // appId → latest txid, only where it differs from installed
  async function _refreshAppUpdateDots() {
    const apps = (State.get('installedApps') || []).filter(a => a && a.txid);
    if (!apps.length || !bc.data?.fetch) return;
    try {
      const snap = await bc.data.fetch('apps').catch(() => null);
      const latest = (snap?.apps && typeof snap.apps === 'object' && !Array.isArray(snap.apps)) ? snap.apps : null;
      if (!latest) return;
      _appUpdates = {};
      for (const a of apps) {
        const id = a.id || a.appId;
        const l = latest[id];
        if (id && l?.txid && l.txid !== a.txid) _appUpdates[id] = l.txid;
      }
      _applyAppUpdateDots();
    } catch {}
  }
  function _applyAppUpdateDots() {
    if (!_appUpdates) return;
    document.querySelectorAll('#v3-sb-installed-apps .v3-sb-item').forEach(btn => {
      const id = (btn.dataset.page || '').replace(/^app-/, '');
      const has = !!_appUpdates[id];
      let dot = btn.querySelector('.v3-app-upd');
      if (has && !dot) {
        dot = document.createElement('span');
        dot.className = 'v3-app-upd';
        dot.textContent = '⬆';
        dot.title = 'Update available — Build App → Installed';
        dot.style.cssText = 'margin-left:auto;color:var(--c-orange,#f59e0b);font-size:10px;font-weight:700';
        btn.appendChild(dot);
      } else if (!has && dot) dot.remove();
    });
  }

  async function _lazyLoadInstalledApps() {
    // 1. Instant: load from localStorage
    const apps = await bc.settings.getInstalledApps().catch(() => []);
    State.set({ installedApps: apps });
    _refreshInstalledSidebar();
    // 1b. Background: update-available dots (§ 3.2) + Top 7 ranking — both read
    // the same cached apps snapshot, so they piggyback on one fetch.
    setTimeout(() => { _refreshAppUpdateDots(); _refreshTop7Sidebar(); }, 1500);
    // 2. Background: try chain sync after 3s (restores across devices)
    setTimeout(async () => {
      const wif = bc.wallet?.getWif?.();
      if (!wif) return;
      try {
        const onChain = await bc.settings.loadFromChain(null, wif);
        // Apply whenever chain data is newer — even if installed_apps is empty
        if (onChain && typeof onChain === 'object') {
          State.set({ installedApps: onChain.installed_apps || [] });
          _refreshInstalledSidebar();
          _refreshAppUpdateDots();
        }
      } catch {}
    }, 3000);
  }

  // ── an app gets the whole width ──
  // On the pages of apps and games the left panel waits behind the ☰ button, as it always did on a phone. Who wants it there presses
  // "Keep this panel open" in it once (bc_v3_side_keep). The header with the wallet stays. Everywhere else nothing changes.
  const _isAppPage = (page) => /^app-/.test(page) || MENU.some(m => m.page === page && (m.section === 'Apps' || m.section === 'Games'));
  const _sideKept = () => { try { return localStorage.getItem('bc_v3_side_keep') === '1'; } catch { return false; } };
  function _setWide(page) {
    const v3 = document.getElementById('v3'); if (!v3) return; const app = page === true || _isAppPage(String(page)), kept = _sideKept();
    v3.classList.toggle('v3-app-page', app); v3.classList.toggle('v3-wide', app && !kept);
    const b = document.getElementById('v3-sb-keep'); if (b) { b.textContent = kept ? 'Hide this panel in apps' : 'Keep this panel open'; b.setAttribute('aria-pressed', String(kept)); }
  }
  function _toggleSideKept() { const on = !_sideKept(); try { on ? localStorage.setItem('bc_v3_side_keep', '1') : localStorage.removeItem('bc_v3_side_keep'); } catch {} _setSidebarOpen(false); _setWide(true); window.dispatchEvent(new Event('resize')); }

  function _setSidebarOpen(open) {
    document.getElementById('v3-sb')?.classList.toggle('open', !!open);
    document.getElementById('v3-sb-backdrop')?.classList.toggle('open', !!open);
  }

  // Header menus (account, "more"). One open at a time; closed by an outside
  // click, Escape and any navigation (wired in init / Router.navigate).
  const _POPS = [['v3-acct-menu', 'v3-acct-chip'], ['v3-more-menu', 'v3-more-btn']];
  function _popCloseAll(exceptId) {
    for (const [menuId, btnId] of _POPS) {
      if (menuId === exceptId) continue;
      const el = document.getElementById(menuId);
      if (el) el.hidden = true;
      document.getElementById(btnId)?.setAttribute('aria-expanded', 'false');
    }
  }
  function _popToggle(menuId, btnId, force) {
    const el = document.getElementById(menuId);
    if (!el) return;
    const open = typeof force === 'boolean' ? force : el.hidden;
    _popCloseAll(menuId);
    el.hidden = !open;
    document.getElementById(btnId)?.setAttribute('aria-expanded', String(open));
  }

  // Recently opened pages — feeds the "Continue" row on the home screen. Per
  // browser, menu pages only; the three docked rows are always one click away
  // already, so they would only crowd out the pages worth remembering.
  const _RECENT_KEY = 'bc_v3_recent_pages';
  function _recentPages() {
    try {
      const a = JSON.parse(localStorage.getItem(_RECENT_KEY) || '[]');
      return Array.isArray(a) ? a.filter(p => typeof p === 'string') : [];
    } catch { return []; }
  }
  function _recentPush(page) {
    if (!page || page === 'home' || SIDEBAR_DOCK.includes(page)) return;
    if (!MENU.some(m => m.page === page)) return;
    try {
      localStorage.setItem(_RECENT_KEY, JSON.stringify([page].concat(_recentPages().filter(p => p !== page)).slice(0, 6)));
    } catch {}
  }

  // Home is rendered from a snapshot of State; re-render it in place when the
  // things it shows change underneath it (wallet, counters, business mode).
  function _refreshHome() {
    try {
      if (Router.current !== 'home') return;
      const main = document.getElementById('v3-main');
      if (!main || !main.querySelector('.v3-home')) return;
      const top = main.scrollTop;
      main.innerHTML = _homeHTML();
      _fillHome();
      main.scrollTop = top;
      _paintUsd(State.get('balance'));
    } catch {}
  }

  /* ── ctx factory (passed to each mounted module) ───────────────────────── */
  function makeCtx() {
    return {
      bitclaw: bc,
      params: [],
      get mode() { return State.get('mode'); },
      navigate: (page, params) => Router.navigate(page, true, params || []),
      setParams: (params) => Router.setParams(params || []),
      openDetails: (item) => { State.set({ detailsItem: item }); _renderDetails(item); },
      closeDetails: () => { State.set({ detailsItem: null }); _closeDetails(); },
      get shellState() { return State.get(); },
      setShellState: (partial) => State.set(partial),
      eventBus: Bus,
    };
  }

  // NOTE (2026-07-04): makeRestrictedCtx (the JS-only "restricted context" for
  // third-party apps) was REMOVED together with the legacy direct-<script>
  // injection path. It only guarded the ctx.bitclaw surface while the app code
  // ran in the top realm with full access to sessionStorage/localStorage —
  // i.e. it was not a security boundary. The only third-party mount path is
  // now _mountSandboxedApp() below.

  // ── Sandboxed iframe mount (docs/optimization-plan.md § 2.1) ─────────────
  // Real browser-enforced isolation for third-party apps: sandbox="allow-scripts"
  // WITHOUT allow-same-origin forces an opaque, unique origin on the iframe, so
  // it cannot reach this page's localStorage/sessionStorage/cookies (that's
  // where bc_v3_wif lives) no matter what its code does — this is a platform
  // guarantee, not something our JS enforces. All bc.* access instead goes
  // through postMessage: reads via BC_READ_REQUEST/BC_READ_RESPONSE (allowlisted
  // below, next to the existing BC_OUTBOX_REQUEST write bridge), writes via the
  // pre-existing BC_OUTBOX_REQUEST (still queued through bc.outbox — user
  // approves every broadcast, same as the legacy path).
  //
  // Untrusted app code is never spliced into the srcdoc HTML as raw text (which
  // would let a literal "</script" substring in the app's own source break out
  // of its <script> block) — it's JSON-encoded, then every remaining '<'
  // character in the resulting string literal is further escaped to its
  // 6-character JS unicode escape form (backslash + u + 003C), so the HTML
  // parser never sees a literal '<' anywhere in that stretch of text; the JS
  // engine still decodes it back to '<' at eval() time, inside the shim's own
  // <script> once the frame is alive — see _escapeForInlineScript() below.
  function _escapeForInlineScript(jsCode) {
    return JSON.stringify(String(jsCode)).replace(/</g, '\\u003C');
  }

  // ── Р9 (docs/reviews/p16-liquid-module-nft-2026-11-12.md §10) ───────────
  // BC_OUTBOX_REQUEST spreads the app's payload into the draft's meta. Some meta
  // keys are instructions to the shell, not data: meta.escrowOutput makes the
  // generic broadcast tail (core.js _broadcastItem, shell broadcastDraft) add a
  // payment to any address — invisible on the Outbox card and to the spending
  // caps, which only look at draft.sats — and others auto-approve a draft
  // (wfAssignment), mark ANOTHER draft as sent (materializedFrom/…DraftId) or
  // relax broadcast checks. A sandboxed third-party app may describe its draft,
  // never steer it, so these keys are dropped from its payload. First-party
  // frames (same origin) can call bc.outbox directly anyway and keep the old shape.
  const _SANDBOX_META_DENY = new Set([
    'escrowOutput', 'payees', 'paymentOutputs', 'extraOutputs', 'spendCoins',
    'wfAssignment', 'materializedFrom', 'materializedDraftId',
    'txPolicy', 'verifyBeforeBroadcast', 'allowExperimental', 'cosignReason',
    'wsRelay', 'awaitConfTxid', 'requireConf', 'inviteKeyHex',
  ]);
  function _sandboxDraftMeta(action, payload) {
    const meta = { action };
    for (const [k, v] of Object.entries(payload && typeof payload === 'object' ? payload : {})) {
      if (!_SANDBOX_META_DENY.has(k) && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') meta[k] = v;
    }
    meta.action = action;
    return meta;
  }

  // ── Sandboxed-frame registry (§ 2.1 bridge hardening, 2026-07-04) ────────
  // contentWindow → { appId, tokens, lastRefill }. The bridge listener below
  // resolves appId from THIS map (recorded at mount time), never from the
  // message payload — a frame cannot impersonate another app, and a
  // 'null'-origin message whose evt.source we didn't mount is dropped
  // entirely. WeakMap so a removed iframe's entry is GC'd with its window.
  const _sandboxFrames = new WeakMap();
  // Live iframe elements — WeakMap can't be iterated, and outbound pushes
  // (BC_WALLET_STATE below) need iteration. Pruned via isConnected on use.
  const _sandboxIframes = new Set();
  // Which sandboxed app is mounted in the main view right now — used by the
  // crash banner (§ 5.3) to make sure an error from a stale/background frame
  // never paints over whatever the user has since navigated to.
  let _currentSandboxAppId = null;

  // ── Crash visibility for sandboxed apps (§ 5.3) ──────────────────────────
  // Last uncaught error per appId, fed by BC_APP_ERROR from the sandbox shim.
  // Exposed same-origin for build-app.js's detail view (Pro mode) — like
  // __v3_appStoreUsage, this is a plain helper, not part of the bridge.
  const _appLastError = {};
  const _appErrorLogCount = {};
  window.__v3_appLastError = (appId) => _appLastError[appId] || null;
  function _showAppErrorBanner(appId) {
    const err = _appLastError[appId];
    if (!err || _currentSandboxAppId !== appId) return;
    const banner = document.getElementById('v3-app-security-banner');
    if (!banner) return; // app view not on screen anymore
    let el = document.getElementById('v3-app-error-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'v3-app-error-banner';
      el.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px 14px;background:#1a0d0d;border-bottom:1px solid rgba(248,81,73,.4);font-size:11px;color:#f85149;flex-shrink:0';
      banner.parentNode.insertBefore(el, banner.nextSibling);
    }
    const proDetail = State.get('mode') === 'pro' && (err.source || err.line)
      ? ` <span style="font-family:monospace;opacity:.7">${_escHtml(err.source)}:${_escHtml(err.line)}</span>` : '';
    const reloadBtn = Router.current === 'app-' + appId
      ? `<button onclick="__v3.nav(${jsq('app-' + appId)})" style="margin-left:auto;background:transparent;border:1px solid rgba(248,81,73,.4);color:#f85149;border-radius:5px;padding:2px 10px;font-size:10px;cursor:pointer;flex-shrink:0">↺ Reload app</button>`
      : '';
    el.innerHTML = `<span>💥</span><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">App error: ${_escHtml(err.message)}${proDetail}</span>${reloadBtn}`;
  }

  // Token bucket per frame for BC_READ_REQUEST: burst 30, sustained ~4/s.
  // Reads proxy to WOC/worker fetches — without this, one misbehaving app
  // could hammer the shared /api/woc proxy from inside its sandbox (§ 4.3).
  const _READ_RATE_CAP = 30, _READ_RATE_REFILL_MS = 250;
  function _takeReadToken(meta) {
    const now = Date.now();
    const refill = Math.floor((now - meta.lastRefill) / _READ_RATE_REFILL_MS);
    if (refill > 0) { meta.tokens = Math.min(meta.cap || _READ_RATE_CAP, meta.tokens + refill); meta.lastRefill = now; }
    if (meta.tokens <= 0) return false;
    meta.tokens--;
    return true;
  }

  // Wallet connect/disconnect after mount: push fresh state into every live
  // sandboxed frame so the shim's synchronous wallet.getAddress()/isConnected()
  // snapshot doesn't go stale (it's re-cached from this message).
  window.addEventListener('bc:wallet:updated', () => {
    let addr = null, connected = false;
    try { addr = bc.wallet?.getAddress?.() || null; connected = !!bc.wallet?.isConnected?.(); } catch {}
    for (const el of _sandboxIframes) {
      if (!el.isConnected) { _sandboxIframes.delete(el); continue; }
      try { el.contentWindow?.postMessage({ type: 'BC_WALLET_STATE', addr, connected }, '*'); } catch {}
    }
  });

  // ── Per-app persistent storage bridge (§ 1.2, permission 'store') ────────
  // Real localStorage — unlike the sandbox iframe's own (opaque-origin,
  // throws SecurityError) — namespaced per app so one app can never read or
  // clobber another's data. 128KB/app is a soft product limit (not a browser
  // constraint) to keep one misbehaving app from crowding out the shared
  // localStorage budget other first-party features rely on.
  const BC_STORE_QUOTA_BYTES = 128 * 1024;
  function _appStorePrefix(appId) { return 'bc_v3_app_' + appId + '::'; }
  function _appStoreKey(appId, key) { return _appStorePrefix(appId) + key; }
  function _appStoreUsageBytes(appId) {
    const prefix = _appStorePrefix(appId);
    let total = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) total += k.length + (localStorage.getItem(k) || '').length;
    }
    return total;
  }
  // Exposed for build-app.js's Installed tab (usage display) — not part of
  // the postMessage bridge, just a same-origin helper call.
  window.__v3_appStoreUsage = _appStoreUsageBytes;
  function _clearAppStore(appId) {
    const prefix = _appStorePrefix(appId);
    const doomed = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) doomed.push(k);
    }
    for (const k of doomed) localStorage.removeItem(k);
  }

  // ── Anchor-only WS fan-out for sandboxed apps (§ 1.5, permission 'ws') ───
  // bc.ws.watchAnchor has no matching "unwatch" (core.js), so this keeps ONE
  // parent-side watch per anchor no matter how many sandboxed frames ask for
  // it, and fans the event out to whichever live frames are still subscribed
  // — removed/navigated-away frames are pruned lazily via isConnected here,
  // same convention _sandboxIframes already uses elsewhere in this file.
  const _sandboxWsAnchors = new WeakMap(); // contentWindow → Set<address>
  const _watchedAnchors = new Set();
  const _WS_MAX_ANCHORS_PER_FRAME = 5;
  function _dispatchAnchorEventToFrames(addr, event) {
    for (const el of _sandboxIframes) {
      if (!el.isConnected) { _sandboxIframes.delete(el); continue; }
      const set = _sandboxWsAnchors.get(el.contentWindow);
      if (set?.has(addr)) { try { el.contentWindow.postMessage({ type: 'BC_WS_EVENT', anchor: addr, event }, '*'); } catch {} }
    }
  }
  function _ensureAnchorWatched(addr) {
    if (_watchedAnchors.has(addr) || !bc.ws?.watchAnchor) return;
    _watchedAnchors.add(addr);
    bc.ws.watchAnchor(addr, (event) => _dispatchAnchorEventToFrames(addr, event));
  }
  const _BSV_ADDR_RE = /^1[a-km-zA-HJ-NP-Z1-9]{25,34}$/;

  // What follows # in a link to an app. The browser never sends it to a server, so an app may put a key there (ctx.hash). Read from the address
  // at the moment the app opens: once the person goes to another page it is gone, and no other app can see it.
  function _linkHash() { return /^\/(a|d)\/[^/]/.test(location.pathname) && /^#[\w.~-]{1,300}$/.test(location.hash) ? location.hash.slice(1) : ''; }

  function _mountSandboxedApp(container, appId, txid, code, params, permissions, about, isTest) {
    const walletAddr = (() => { try { return bc.wallet?.getAddress?.() || null; } catch { return null; } })();
    const walletConnected = (() => { try { return !!bc.wallet?.isConnected?.(); } catch { return false; } })();
    const permSet = permissions instanceof Set ? permissions : new Set(permissions || []);
    const shim = `
      (function () {
        var __appId = ${JSON.stringify(appId)};
        var __params = ${JSON.stringify(params || [])};
        var __hash = ${JSON.stringify(isTest ? '' : _linkHash())};
        var __walletAddr = ${JSON.stringify(walletAddr)};
        var __walletConnected = ${JSON.stringify(!!walletConnected)};
        var __seq = 0, __pending = {};
        var __wsHandlers = {}; // anchor address -> [cb,...]
        var __trial = [], __full = [];
        // Crash visibility (docs/plans/third-party-dev-experience-plan.md § 5.3):
        // uncaught errors/rejections inside the sandbox are forwarded to the
        // host so the user sees an "app crashed" banner instead of a silently
        // dead iframe. Report-only; the parent resolves WHICH app from its own
        // mount-time frame registry, never from this (spoofable) message.
        window.addEventListener('error', function (e) {
          if (/^ResizeObserver loop/.test(String(e && e.message))) return;   // not a failure: the browser only measures again in the next frame (the chat under the app was opened, the phone was turned)
          try { window.parent.postMessage({ type: 'BC_APP_ERROR', message: String((e && (e.message || e.error)) || 'unknown error'), source: String((e && e.filename) || ''), line: (e && e.lineno) || 0 }, '*'); } catch (x) {}
        });
        window.addEventListener('unhandledrejection', function (e) {
          var r = e && e.reason;
          try { window.parent.postMessage({ type: 'BC_APP_ERROR', message: 'Unhandled rejection: ' + String((r && r.message) || r || 'unknown'), source: '', line: 0 }, '*'); } catch (x) {}
        });
        window.addEventListener('message', function (evt) {
          var msg = evt.data;
          if (!msg) return;
          // Parent pushes wallet state on connect/disconnect so the
          // synchronous mount-time snapshot below never goes stale.
          if (msg.type === 'BC_WALLET_STATE') {
            __walletAddr = msg.addr || null;
            __walletConnected = !!msg.connected;
            return;
          }
          if (msg.type === 'BC_FULL') { for (var f = 0; f < __full.length; f++) { try { __full[f](!!msg.on); } catch (e) {} } return; }
          if (msg.type === 'BC_TRIAL') { for (var t = 0; t < __trial.length; t++) { try { __trial[t](msg.left); } catch (e) {} } return; }
          if (msg.type === 'BC_WS_EVENT') {
            var cbs = __wsHandlers[msg.anchor] || [];
            for (var i = 0; i < cbs.length; i++) { try { cbs[i](msg.event); } catch (e) {} }
            return;
          }
          if ((msg.type === 'BC_READ_RESPONSE' || msg.type === 'BC_STORE_RESPONSE' || msg.type === 'BC_NFT_RESPONSE' || msg.type === 'BC_PAY_RESPONSE' || msg.type === 'BC_SAVE_RESPONSE' || msg.type === 'BC_FULL_RESPONSE' || msg.type === 'BC_LINK_RESPONSE' || msg.type === 'BC_MIC_RESPONSE') && __pending[msg.id]) {
            var p = __pending[msg.id]; delete __pending[msg.id];
            if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.result);
          }
        });
        function _bcRead(method, args) {
          return new Promise(function (resolve, reject) {
            var id = 'r' + (++__seq);
            __pending[id] = { resolve: resolve, reject: reject };
            window.parent.postMessage({ type: 'BC_READ_REQUEST', id: id, appId: __appId, method: method, args: args || [] }, '*');
          });
        }
        function _bcStore(op, key, value, fallback) {
          return new Promise(function (resolve, reject) {
            var id = 's' + (++__seq);
            __pending[id] = { resolve: resolve, reject: reject };
            window.parent.postMessage({ type: 'BC_STORE_REQUEST', id: id, appId: __appId, op: op, key: key, value: value, fallback: fallback }, '*');
          });
        }
        function _bcNft(op, data) {
          return new Promise(function (resolve, reject) {
            var id = 'n' + (++__seq);
            __pending[id] = { resolve: resolve, reject: reject };
            window.parent.postMessage({ type: 'BC_NFT_REQUEST', id: id, op: op, data: data }, '*');
          });
        }
        function _bcPay(op, data) {
          return new Promise(function (resolve, reject) {
            var id = 'p' + (++__seq);
            __pending[id] = { resolve: resolve, reject: reject };
            window.parent.postMessage({ type: 'BC_PAY_REQUEST', id: id, op: op, data: data }, '*');
          });
        }
        window.BitClawV2Modules = window.BitClawV2Modules || {};
        window.__bcCtx = {
          bitclaw: {
            v2data: {
              fetchHistory:         function (a)    { return _bcRead('v2data.fetchHistory', [a]); },
              fetchHistoryWithData: function (a, o) { return _bcRead('v2data.fetchHistoryWithData', [a, o]); },
              fetchRecords:         function (a, o) { return _bcRead('v2data.fetchRecords', [a, o]); },
              fetchTx:              function (a)    { return _bcRead('v2data.fetchTx', [a]); },
              fetchTxHex:           function (a)    { return _bcRead('v2data.fetchTxHex', [a]); },
            },
            util: {
              addressFromHashtag: function (a) { return _bcRead('util.addressFromHashtag', [a]); },
              geoAnchor:          function (h) { return _bcRead('util.geoAnchor', [h]); },
              dnsAnchor:          function (n) { return _bcRead('util.dnsAnchor', [n]); },
              tagAnchor:          function (t)    { return _bcRead('util.tagAnchor', [t]); },
              tagGeoAnchor:       function (t, g) { return _bcRead('util.tagGeoAnchor', [t, g]); },
              // Scoped to THIS app's own trusted appId — the parent resolves it
              // from the mount-time frame registry, not from anything sent here.
              appAnchor:          function (t) { return _bcRead('util.appAnchor', [t]); },
            },
            data: { fetch: function (t, o) { return _bcRead('data.fetch', [t, o]); } },
            identity: { getAddress: function () { return _bcRead('identity.getAddress', []); } },
            // Cached synchronously at mount time (parent snapshot) — these two
            // are the only bc.wallet reads apps historically call synchronously.
            wallet: { getAddress: function () { return __walletAddr; }, isConnected: function () { return __walletConnected; } },
            outbox: {
              addDraft: function (payload) {
                payload = payload || {};
                var action = (payload.meta && payload.meta.action) || 'draft';
                window.parent.postMessage({ type: 'BC_OUTBOX_REQUEST', appId: __appId, action: action, payload: payload }, '*');
              },
            },
            // Permission-gated (ML manifest "permissions": ["store","ws","navigate","nft","pay","save"]) —
            // docs/plans/third-party-dev-experience-plan.md § 1.2/1.5/1.6. Calling
            // these without the matching permission declared just gets an error
            // back (store, which has a response to reject) or is silently dropped
            // by the parent (ws/navigate, which are fire-and-forget postMessage —
            // there is no "not granted" round trip for those, matching how
            // ctx.navigate already behaved as a no-op in v1).
            store: {
              get:      function (k)    { return _bcStore('get', k); },
              set:      function (k, v) { return _bcStore('set', k, v); },
              getJSON:  function (k, f) { return _bcStore('getJSON', k, undefined, f); },
              setJSON:  function (k, v) { return _bcStore('setJSON', k, v); },
              remove:   function (k)    { return _bcStore('remove', k); },
            },
            // One picture → one NFT that comes to the person's own wallet. A draft in the Outbox, like everything else.
            nft: {
              mint:   function (p)  { return _bcNft('mint', p); },
              status: function (id) { return _bcNft('status', { id: id }); },
              fee:    function ()   { return _bcNft('fee', {}); },
            },
            // Pay the authors of records of this app. The site finds out who they are, shows the sums and asks the person.
            pay: {
              request: function (p)  { return _bcPay('request', p); },
              status:  function (id) { return _bcPay('status', { id: id }); },
            },
            // A file for the person: the frame itself may not download. { name, type, dataB64 }, or { self: true } = the whole app as one page that works offline.
            saveFile: function (p) {
              return new Promise(function (resolve, reject) {
                var id = 'f' + (++__seq);
                __pending[id] = { resolve: resolve, reject: reject };
                window.parent.postMessage({ type: 'BC_SAVE_REQUEST', id: id, data: p }, '*');
              });
            },
            // The kinds of files saveFile takes, for an app that wants to know before it offers one.
            saveTypes: ${JSON.stringify(Object.keys(BC_SAVE_TYPES))},
            // A page outside: the site shows the address and asks, then opens it in a new tab. false = the person said no.
            openLink: function (url) {
              return new Promise(function (resolve, reject) {
                var id = 'l' + (++__seq);
                __pending[id] = { resolve: resolve, reject: reject };
                window.parent.postMessage({ type: 'BC_LINK_REQUEST', id: id, url: String(url) }, '*');
              });
            },
            // A voice: the site records it in a window of its own, the app gets the finished sound or null. It never gets the microphone.
            mic: {
              record: function (o) {
                return new Promise(function (resolve, reject) {
                  var id = 'm' + (++__seq);
                  __pending[id] = { resolve: resolve, reject: reject };
                  window.parent.postMessage({ type: 'BC_MIC_REQUEST', id: id, title: String(o && o.title || ''), most: +(o && o.most) || 0 }, '*');
                });
              },
            },
            // The whole screen: the same as the button in the line above the app. The page goes full screen, not the frame; the line stays.
            screen: {
              full: function (on) {
                return new Promise(function (resolve, reject) {
                  var id = 'w' + (++__seq);
                  __pending[id] = { resolve: resolve, reject: reject };
                  window.parent.postMessage({ type: 'BC_FULL_REQUEST', id: id, on: on !== false }, '*');
                });
              },
              onChange: function (cb) { __full.push(cb); return function () { __full = __full.filter(function (x) { return x !== cb; }); }; }
            },
            // An app with free time (manifest price.trial): the callback gets the seconds left, once, about ten before the end.
            trial: { onEnding: function (cb) { __trial.push(cb); return function () { __trial = __trial.filter(function (x) { return x !== cb; }); }; } },
            // Narrower than first-party bc.ws on purpose: only on-chain anchor
            // events (0-conf + confirmed), never a personal addr: inbox — a
            // sandboxed app cannot watch another user's messages this way.
            ws: {
              available: ${JSON.stringify(permSet.has('ws'))},
              watchAnchor: function (addr, cb) {
                if (!__wsHandlers[addr]) __wsHandlers[addr] = [];
                __wsHandlers[addr].push(cb);
                window.parent.postMessage({ type: 'BC_WS_SUB', appId: __appId, anchors: [addr] }, '*');
              },
              unwatchAnchor: function (addr) {
                delete __wsHandlers[addr];
                window.parent.postMessage({ type: 'BC_WS_UNSUB', appId: __appId, anchors: [addr] }, '*');
              },
            },
            _isRestricted: true,
            _isSandboxed: true,
            _appId: __appId,
            _permissions: ${JSON.stringify([...permSet])},
          },
          params: __params,
          hash: __hash,
          get mode() { return 'simple'; },
          navigate: function (page, params) {
            window.parent.postMessage({ type: 'BC_NAV_REQUEST', appId: __appId, page: page, params: params || [] }, '*');
          },
          setParams: function (params) {
            window.parent.postMessage({ type: 'BC_SETPARAMS_REQUEST', appId: __appId, params: params || [] }, '*');
          },
          openDetails: function () {},
          closeDetails: function () {},
          get shellState() { return { mode: 'simple' }; },
          setShellState: function () {},
          // Not bridged in v1 — warn once instead of silently swallowing, so
          // an app author porting Bus-dependent code finds out immediately.
          eventBus: (function () {
            var warned = false;
            function _warn() {
              if (warned) return;
              warned = true;
              try { console.warn('[bc-sandbox] ctx.eventBus is not bridged into sandboxed apps (v1) — on/off/emit are no-ops.'); } catch (e) {}
            }
            return { on: _warn, off: _warn, emit: _warn };
          })(),
        };
        function _tryMount() {
          try {
            var all = window.BitClawV2Modules, names = Object.keys(all);
            // An author cannot know the appId in advance (it is made at publishing), so a module registered under any single name counts.
            var mod = all[__appId] || all['main'] || (names.length === 1 ? all[names[0]] : null);
            var root = document.getElementById('app-root');
            if (mod && mod.mount && root) {
              Promise.resolve(mod.mount(root, window.__bcCtx)).then(function () { window.parent.postMessage({ type: 'BC_APP_MOUNTED' }, '*'); });
              return;
            }
            throw new Error('the code did not register an app: window.BitClawV2Modules["main"] = { mount(root, ctx) { … } }');
          } catch (e) {
            var root2 = document.getElementById('app-root');
            if (root2) root2.textContent = 'App failed to mount: ' + (e && e.message || e);
            try { window.parent.postMessage({ type: 'BC_APP_ERROR', message: 'mount() threw: ' + String(e && e.message || e), source: '', line: 0 }, '*'); } catch (x) {}
          }
        }
        if (document.readyState === 'complete' || document.readyState === 'interactive') _tryMount();
        else document.addEventListener('DOMContentLoaded', _tryMount);
      })();
    `;
    const encodedAppCode = _escapeForInlineScript(code);
    // //# sourceURL gives eval'd app code a stable name in devtools stack
    // traces — without it every third-party app frame is an anonymous
    // "VMxxx" and debugging app crashes is miserable.
    const _srcName = 'bc-app-' + String(appId).replace(/[^\w.-]/g, '_') + '.js';
    const srcdoc = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' +
      'html,body{margin:0;padding:0;height:100%;background:#0b0f17;color:#e2e8f0;font-family:sans-serif}' +
      '</style></head><body><div id="app-root" style="height:100%;width:100%"></div>' +
      '<script>' + shim + '</script>' +
      '<script>try { eval(' + encodedAppCode + ' + "\\n//# sourceURL=' + _srcName + '"); } catch (e) { window.BitClawV2Modules = { main: { mount: function () { throw e; } } }; }</script>' +
      '</body></html>';

    const iframe = document.createElement('iframe');
    // Deliberately NO 'allow-same-origin' — that is the entire isolation
    // guarantee. allow-scripts is the minimum needed for the app to run at all.
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('allow', 'autoplay *');   // music may start by itself where the browser allows it to this site; nothing else is granted
    iframe.style.cssText = 'width:100%;height:100%;border:none;display:block;background:#0b0f17';
    iframe.setAttribute('title', 'Sandboxed app: ' + appId);
    iframe.srcdoc = srcdoc;
    container.innerHTML = '';
    container.appendChild(iframe);
    // Register the frame for the bridge: appId is bound to the contentWindow
    // HERE, at mount time — the message listener trusts only this binding.
    // permissions is likewise recorded here (never re-derived from a message
    // the frame could spoof) — this record IS the enforcement point for
    // store/ws/navigate below.
    if (iframe.contentWindow) {
      _sandboxFrames.set(iframe.contentWindow, { appId, tokens: _READ_RATE_CAP, lastRefill: Date.now(), permissions: permSet, about: about || {}, isTest: !!isTest, code });
      _sandboxIframes.add(iframe);
      for (const el of _sandboxIframes) if (!el.isConnected) _sandboxIframes.delete(el);
    }
    // § 5.3 — this app now owns the main view's crash banner; reset the
    // per-mount console-noise cap so a re-mounted app logs its first errors.
    _currentSandboxAppId = appId;
    _appErrorLogCount[appId] = 0;
  }

  /* ── Guard modules (Фаза 3, aaa-platform-master-plan-2026-08-10) ───────── */
  // outbox-cosign-gate.js and wallet-social-recovery-nudge.js are NOT
  // BitClawV2Modules entries — they publish window.BitClawCosignGate /
  // window.BitClawSocialRecoveryNudge instead, so _loadModule() below and the
  // __BC_CDN_HOTFIX__ list in liquid_fast.html never touch them. Without this
  // loader both call sites (broadcastDraft's cosign redirect, connectGeneratedWif's
  // recovery offer) sit behind `if (window.BitClawCosignGate)` / `?.` guards that
  // can never become true — a SILENT no-op, exactly the failure mode
  // outbox-cosign-gate.js's own header documents for the policy.caps path.
  // Same explicit <script src> pattern contracts.js's ensureScryptLib() uses for
  // scrypt-lib.js (the other non-module global in this codebase), including the
  // __bcModVer cache-buster — /modules/*.js is immutable-cached, so a bare URL
  // would pin whatever copy the browser saw first.
  const _GUARD_MODULES = {
    'outbox-cosign-gate.js': 'BitClawCosignGate',
    'wallet-social-recovery-nudge.js': 'BitClawSocialRecoveryNudge',
  };
  const _guardLoads = {};
  function _loadGuardModule(file) {
    const globalName = _GUARD_MODULES[file];
    if (window[globalName]) return Promise.resolve(window[globalName]);
    if (_guardLoads[file]) return _guardLoads[file];
    _guardLoads[file] = new Promise((resolve) => {
      const existing = document.querySelector('script[src*="' + file + '"]');
      if (existing) {
        const t0 = Date.now();
        const poll = () => {
          if (window[globalName] || Date.now() - t0 > 8000) { resolve(window[globalName] || null); return; }
          setTimeout(poll, 100);
        };
        poll();
        return;
      }
      const s = document.createElement('script');
      s.onload = () => resolve(window[globalName] || null);
      // Fail-open: a missing/blocked guard file must not brick broadcasting or
      // wallet generation. Both call sites already treat a null global as
      // "feature off" — that stays the honest degradation, and it is now
      // visible in the console instead of being indistinguishable from
      // "nobody configured a cosign threshold".
      s.onerror = () => { console.warn('[guard] ' + file + ' failed to load — feature unavailable this session'); resolve(null); };
      Promise.resolve(window.__bcModVer?.('/modules/' + file) ?? '').then((ver) => {
        s.src = '/modules/' + file + (ver || '');
        document.head.appendChild(s);
      });
    });
    return _guardLoads[file];
  }
  function _ensureGuardModules() {
    return Promise.all(Object.keys(_GUARD_MODULES).map(_loadGuardModule));
  }
  // Warm both at boot so the first broadcast/wallet-generation does not pay the
  // fetch latency; the awaits at the call sites are what make it correct.
  try { setTimeout(() => { _ensureGuardModules().catch(() => {}); }, 2000); } catch {}

  /* ── Module registry & lazy loader ────────────────────────────────────── */
  window.BitClawV2Modules = window.BitClawV2Modules || {};

  const _loading = {};
  bc.loadModule = name => _loadModule(name);   // for the services in core.js, which has no scope of its own to load a module from
  function _loadModule(name) {
    if (window.BitClawV2Modules[name]) return Promise.resolve();
    if (_loading[name]) return _loading[name];

    // CDN hotfix list: modules routed through /modules/*.js until blockchain TX is updated.
    // Populated via window.__BC_CDN_HOTFIX__ (set in liquid_fast.html) or manifest._cdn_hotfix[].
    const _hotfix = window.__BC_CDN_HOTFIX__ || window.__LQ__?.manifest?._cdn_hotfix || [];
    if (_hotfix.includes(name)) return _loadModuleCDN(name);

    // When running inside liquid_fast, prefer loading from blockchain via __LQ__ API.
    // window.__BC_MODULES_FROM_CDN__ (liquid_fast.html) inverts that preference:
    // every module resolves from this deploy (/modules/*.js, sha256-checked
    // against _integrity.json) and the on-chain copy becomes the fallback.
    const lq = window.__LQ__;
    const txid = lq?.manifest?.[name];
    if (lq?.loadCode && txid && /^[0-9a-f]{64}$/i.test(txid)) {
      if (window.__BC_MODULES_FROM_CDN__) {
        _loading[name] = _loadModuleCDN(name).catch(() => lq.loadCode(txid).then(code => {
          const s = document.createElement('script');
          s.textContent = code;
          document.body.appendChild(s);
        }));
        return _loading[name];
      }
      _loading[name] = lq.loadCode(txid).then(code => {
        const s = document.createElement('script');
        s.textContent = code;
        document.body.appendChild(s);
      }).catch(() => _loadModuleCDN(name));
      return _loading[name];
    }

    return _loadModuleCDN(name);
  }

  function _loadModuleCDN(name) {
    if (_loading[name + '__cdn']) return _loading[name + '__cdn'];
    const base = (() => {
      try {
        const scripts = document.querySelectorAll('script[src*="/modules/shell"]');
        if (scripts.length) {
          const src = scripts[scripts.length - 1].src;
          return src.replace(/shell\.js.*$/, '');
        }
      } catch {}
      return '/modules/';
    })();
    // Fetch + verify + eval (rather than a bare <script src>) so we can run the
    // same CDN integrity check (docs/optimization-plan.md § 1.3, gen-module-integrity.mjs)
    // that liquid_fast.html applies to shell_cdn/cdn-hotfix — this is the third
    // CDN entrypoint (lazy module load) and was previously unchecked.
    async function _fetchVerifyEval(filename) {
      // ?v=<hash> cache-buster (liquid_fast.html's _cacheBustSuffix / __LQ__.getCacheBustSuffix) —
      // keeps this third CDN entrypoint in sync with the other two so a deploy is never served
      // stale next to a fresh _integrity.json (see deploy/_headers' long-lived cache comment).
      const _suffix = window.__LQ__?.getCacheBustSuffix ? await window.__LQ__.getCacheBustSuffix(filename) : '';
      const resp = await fetch(base + filename + _suffix);
      if (!resp.ok) throw new Error('Failed to load ' + filename + ' (HTTP ' + resp.status + ')');
      const code = await resp.text();
      // P1#13 — hard-refuse (not skip) when the checker itself is unavailable.
      if (typeof window.__LQ__?.verifyModuleIntegrity !== 'function') throw new Error(filename + ': integrity checker unavailable — refusing to execute unverified code');
      const result = await window.__LQ__.verifyModuleIntegrity(filename, code);
      if (!result.ok) throw new Error(filename + ' failed CDN integrity check — refusing to execute');
      const s = document.createElement('script');
      s.textContent = code;
      document.body.appendChild(s);
    }

    _loading[name + '__cdn'] = _fetchVerifyEval(name + '.js');
    return _loading[name + '__cdn'];
  }

  let _currentModule = null;
  let _currentContainer = null;
  let _mountSeq = 0;
  // H3.4 (round-2 plan) — { backRef:{page,params}, forPage } or null. See
  // Router.navigate's own comment for the clearing rule.
  let _backChip = null;
  function _updateBackChip() {
    const el = document.getElementById('v3-backchip');
    if (!el) return;
    const ref = _backChip?.backRef;
    if (!ref?.page) { el.style.display = 'none'; return; }
    const lbl = document.getElementById('v3-backchip-lbl');
    if (lbl) lbl.textContent = 'back to ' + (PAGE_TITLES[ref.page] || ref.page);
    el.style.display = 'flex';
  }

  /* ── Line icons ────────────────────────────────────────────────────────────
   * One stroke set for the sidebar, the header and the home tiles (chrome
   * redesign 2026-11-13). Emoji render differently on every OS and sat badly
   * next to the type; MENU.icon keeps the emoji as the fallback (third-party
   * apps, the loading screen), and anything keyed here renders as SVG instead.
   * Keys are page ids, plus a few ui-* names for the chrome itself. */
  const _ICON = {
    contracts:  '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path d="M10 14l2 2 3-4"/>',
    flows:      '<rect x="3" y="4" width="6" height="5" rx="1"/><rect x="15" y="4" width="6" height="5" rx="1"/><rect x="9" y="15" width="6" height="5" rx="1"/><path d="M9 6.5h6M18 9v2a1 1 0 0 1-1 1h-5v3"/>',
    'wf-mine':  '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
    solutions:  '<path d="M12 3l2.5 5.4 5.9.7-4.4 4 1.2 5.8L12 16l-5.2 2.9L8 13.1l-4.4-4 5.9-.7z"/>',
    'solutions-early': '<path d="M9 3h6M10 3v6l-5 10a1.5 1.5 0 0 0 1.3 2h11.4A1.5 1.5 0 0 0 19 19l-5-10V3"/><path d="M7.5 14h9"/>',
    discover:   '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    taskboard:  '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3"/>',
    social:     '<path d="M4 5h16v11H9l-5 4z"/>',
    'post-need':'<path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>',
    play:       '<rect x="2" y="7" width="20" height="10" rx="5"/><path d="M7 10v4M5 12h4M15.5 11h.01M18 13h.01"/>',
    clawroll:   '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h.01M15 15h.01M12 12h.01M15 9h.01M9 15h.01"/>',
    poker:      '<rect x="4" y="5" width="10" height="14" rx="2"/><path d="M14 8l4.5 1.2a1 1 0 0 1 .7 1.2l-2.3 8.6a1 1 0 0 1-1.2.7L14 19.3"/>',
    'run-agent':'<rect x="5" y="8" width="14" height="11" rx="2"/><path d="M12 8V4M9.5 13v1M14.5 13v1M2 13v2M22 13v2"/>',
    'build-app':'<rect x="3" y="13" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/><rect x="8" y="3" width="8" height="8" rx="1"/>',
    dns:        '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
    inbox:      '<path d="M3 13l3-8h12l3 8v6H3z"/><path d="M3 13h5l1 3h6l1-3h5"/>',
    outbox:     '<path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"/>',
    profile:    '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
    contacts:   '<circle cx="9" cy="8" r="3.5"/><path d="M2 20c0-3.9 3.1-6 7-6s7 2.1 7 6M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.3c2.4.7 4 2.6 4 5.7"/>',
    messenger:  '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
    optical:    '<rect x="3" y="6" width="18" height="13" rx="2"/><circle cx="12" cy="12.5" r="3.5"/><path d="M8 6l1.5-2h5L16 6"/>',
    facebox:    '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    wallet:     '<path d="M17 7V4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1H5a2 2 0 0 1-2-1"/><path d="M16 13.5h.01"/>',
    policy:     '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    tamagotchi: '<path d="M12 3c3.5 0 7 5.5 7 10a7 7 0 0 1-14 0c0-4.5 3.5-10 7-10z"/>',
    pixel:      '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16"/>',
    kb:         '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.4 1 2.5h6c0-1.1.3-1.8 1-2.5A6 6 0 0 0 12 3z"/>',
    bookstore:  '<path d="M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2z"/><path d="M5 18a2 2 0 0 1 2-2h12M9 8h6"/>',
    starling:   '<path d="M2 20h20M5 17c1-6 4-11 9-11a3.6 3.6 0 0 1 3.5 2.7L21 10l-3.3 1.2C17 15 14 17 10 17z"/><path d="M10 17v3M12.5 16.8V20M14.4 9h.01"/>',
    'zk-token': '<circle cx="12" cy="12" r="8.5"/><path d="M9 8.5h6l-6 7h6"/>',
    djNft:      '<path d="M6 4v8M6 17v3M12 4v2M12 11v9M18 4v10M18 19v1"/><rect x="4" y="12" width="4" height="5" rx="1"/><rect x="10" y="6" width="4" height="5" rx="1"/><rect x="16" y="14" width="4" height="5" rx="1"/>',
    battleship: '<circle cx="12" cy="5" r="2"/><path d="M12 7v14M8 11h8M4 14c0 4 3.5 7 8 7s8-3 8-7"/>',
    monopoly:   '<path d="M4 21V10l8-6 8 6v11z"/><path d="M10 21v-6h4v6"/>',
    durak:      '<path d="M12 3l7 9-7 9-7-9z"/>',
    invoice:    '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
    datamarket: '<path d="M5 8h14l-1 13H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
    nft:        '<rect x="3" y="6" width="15" height="15" rx="2"/><path d="M7 3h12a2 2 0 0 1 2 2v12M3 17l4-4 4 4 3-3 4 4"/><circle cx="13" cy="11" r="1.3"/>',
    rental:     '<circle cx="7" cy="16" r="4"/><circle cx="18" cy="18" r="2"/><path d="M4 12V5h7l2 7h7v4M11 16h5"/>',
    ledger:     '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3v18M12 8h4M12 12h4"/>',
    payroll:    '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M6 12h.01M18 12h.01"/>',
    protocol:   '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    'ui-menu':  '<path d="M4 6h16M4 12h16M4 18h16"/>',
    'ui-more':  '<path d="M5 12h.01M12 12h.01M19 12h.01"/>',
    'ui-chev':  '<path d="M6 9l6 6 6-6"/>',
    'ui-chat':  '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
    'ui-full':  '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    'ui-biz':   '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h18"/>',
    'ui-net':   '<circle cx="12" cy="5" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="19" r="2"/><path d="M12 7v5M12 12l-5.5 5.4M12 12l5.5 5.4"/>',
    'ui-qr':    '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2h-2zM18 18h2v2h-2zM19 14h1M14 19h1"/>',
    'ui-send':  '<path d="M12 19V5M6 11l6-6 6 6"/>',
    'ui-out':   '<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',
    'ui-copy':  '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    'ui-code':  '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
    'ui-help':  '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 1-1 1.7M12 17h.01"/>',
    'ui-book':  '<path d="M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2z"/><path d="M12 7v7M9.5 9.5h5"/>',
    'ui-top':   '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8"/>',
    'ui-apps':  '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
    'ui-link':  '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    'ui-arrow': '<path d="M5 12h14M13 6l6 6-6 6"/>',
  };
  // SVG for a known key, else the (escaped) fallback glyph — an emoji from
  // MENU.icon or from a third-party app's manifest.
  // The public mirror of the main modules (gen-public-repo.mjs rebuilds it after every deploy): three links on the site lead there.
  const _GH_URL = 'https://github.com/juni4000/1bitclaw-modules';
  const _GH_ICON = '<svg class="v3-gh" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>';
  function _ic(name, fallback) {
    const d = _ICON[name];
    if (!d) return fallback == null ? '' : _escHtml(String(fallback));
    return '<svg class="v3-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  }

  /* ── Unified menu registry ─────────────────────────────────────────────────
   * Single source of truth for sidebar, home tiles and the loading-screen
   * icon/label map (_PAGE_META). Add a module here once and it shows up in all
   * three — no more drift between hardcoded lists.
   *   section: nav grouping (order set by SECTION_ORDER below)
   *   badge:   sidebar count badge id ('hosts' | 'inbox' | 'outbox')
   *   builtinApp: also installable/listed under "Apps" (informational flag)
   *   proOnly: only in the Pro sidebar section, never on home
   *   hidden: kept out of sidebar/home entirely; page/route still mounts for
   *           anyone who navigates or lands via a direct/deep link
   */
  const MENU = [
    // 'Workspace' — the platform's two flagship surfaces plus the screen where
    // you act on them. Contracts are the money rail, MindMap authors the
    // workflows that ride it, My Processes is where you participate; they used
    // to sit at slots 9/10 of Build and 12 of My Space, i.e. one product split
    // across three sections. Pinned first so they're above the fold on every
    // screen size — the sidebar scrolls, and Apps/Games (12 entries) were
    // burying them.
    // solutions-first-ui-plan-2026-12-10 §3.1 — with solutionsUI on, ready-made
    // solutions lead Workspace, and the builder surfaces (every contract,
    // solutions not yet proven) move to the Lab group. All routes stay; only what
    // is shown first changes. Flows came back from Lab on 2026-12-24 (owner's
    // decision): one row named "Flows", with My Flows opened from inside it.
    // NFT came first on 2027-01-02 (owner's decision), together with the showcase on the home screen.
    { page:'nft',        icon:'🖼', label:'NFT', section:'Workspace' },
    ...(_flag('solutionsUI') ? [{ page:'solutions', icon:'✦', label:'Solutions', section:'Workspace' }] : []),
    { page:'contracts',  icon:'⛓', label:'Smart Contracts', section:_flag('solutionsUI') ? 'Lab' : 'Workspace' },
    // flows-product-repositioning-plan-2026-08-20 §B1 — 'flows' is now the
    // CANONICAL page id and /v3/flows the canonical route. 'mindmap' survives as
    // an input alias (PAGE_ALIAS above), never as an output: the #MINDMAP anchor,
    // bc_v3_mindmap_* storage keys, the module filename and MM|/EK|/MM_WF record
    // parsing are all untouched, so every /v3/mindmap/<boardId> link ever shared
    // on-chain still opens the same flow — it just lands on the new URL.
    { page:'flows',      icon:'🗺', label:_flag('flowsProductUI') ? 'Flows' : 'MindMap', section:'Workspace' },
    // A row with `params` opens a page at a sub-view; `key` is its own id for
    // the icon and the active highlight, so it never shadows the page's own row.
    ...(_flag('solutionsUI') ? [{ page:'solutions', params:['early'], key:'solutions-early', icon:'🧪', label:'Early access', section:'Lab' }] : []),
    // Every flow where I am owner or participant. No row of its own: Flows → My Flows.
    { page:'wf-mine',    icon:'🧭', label:'My Flows',        section:'Workspace', hidden:true },
    { page:'discover',   icon:'🔍', label:'Discover',        section:'Explore' },
    { page:'taskboard',  icon:'📋', label:'Task Board',      section:'Market' },
    { page:'social',     icon:'💬', label:'Social',          section:'Market' },
    { page:'post-need',  icon:'📍', label:'Post Need',       section:'Market' },
    { page:'play',       icon:'🎮', label:'Play',            section:'Games' },
    { page:'clawroll',   icon:'🎲', label:'ClawRoll',        section:'Games', builtinApp:true },
    { page:'poker',      icon:'🃏', label:'Poker',           section:'Games', builtinApp:true },
    { page:'run-agent',  icon:'🤖', label:'Run Agent',       section:'Build', badge:'hosts' },
    { page:'build-app',  icon:'🏗', label:'Build App',       section:'Build' },
    { page:'dns',        icon:'🌐', label:'DNS',             section:'Build' },
    { page:'inbox',      icon:'📥', label:'Inbox',           section:'My Space', badge:'inbox' },
    { page:'outbox',     icon:'📤', label:'Outbox',          section:'My Space', badge:'outbox' },
    { page:'profile',    icon:'👤', label:'Profile',         section:'My Space' },
    { page:'contacts',   icon:'👥', label:'Contacts',        section:'My Space' },
    { page:'messenger',  icon:'🗨️', label:'Messenger',       section:'My Space', builtinApp:true, hidden:true },
    { page:'optical',    icon:'📡', label:'Optical',         section:'My Space', builtinApp:true },
    { page:'facebox',    icon:'👁', label:'FaceBox',         section:'My Space', builtinApp:true },
    { page:'wallet',     icon:'💰', label:'Wallet',          section:'My Space' },
    { page:'policy',     icon:'🛡', label:'Policy',          section:'My Space' },
    { page:'tamagotchi', icon:'🥚', label:'Tamagotchi',      section:'Apps', builtinApp:true },
    { page:'pixel',      icon:'🎨', label:'PixelPlot',       section:'Apps', builtinApp:true },
    { page:'kb',         icon:'🧠', label:'Knowledge Base',  section:'Apps' },
    { page:'bookstore',  icon:'📚', label:'Book Store',      section:'Apps', builtinApp:true },
    // P16 sampler + songs as 1Sat NFTs (docs/reviews/p16-liquid-module-nft-2026-11-12.md).
    // Rollout step 2: listed in the sidebar and the home catalogue (§8 G).
    { page:'djNft',      icon:'🎛', label:'djNft',           section:'Apps', builtinApp:true },
    // Bonsai: living 1Sat NFT trees (docs/plans/bonsai-plan-2026-11-20.md).
    { page:'bonsaft',    icon:'🌳', label:'Bonsai',          section:'Apps', builtinApp:true },
    // OGTOM: an on-chain cat in real time on a three.js console (ogtom-package, souls/ogtom-soul.md).
    { page:'ogtom',      icon:'🐈', label:'OGTOM',           section:'Apps', builtinApp:true },
    // Starling: birds that learn songs from each other; a meeting is one transaction of two contracts (starling-package, souls/starling-soul.md).
    { page:'starling',   icon:'🐦', label:'Starling',        section:'Apps', builtinApp:true },
    // ZkTokenR0: tokens whose every spend carries a RISC Zero proof (docs/guide/zk-token.md).
    { page:'zk-token',   icon:'🪙', label:'ZK Token',        section:'Apps' },
    { page:'battleship', icon:'🚢', label:'Battleship',      section:'Games', builtinApp:true },
    { page:'monopoly',   icon:'🎩', label:'Monopoly',        section:'Games', builtinApp:true },
    { page:'durak',      icon:'🂠', label:'Durak',           section:'Games', builtinApp:true },
    // P0-3 (business-platform-gaps-2026-09-25): 'Business' is its own section
    // rather than another line in My Space, because the gap the plan names is
    // that money work had no home here at all — it was expressed only in
    // satoshis, anchors and rails. The customer-facing half of this ('pay') is
    // deliberately NOT in the menu: nobody browses to someone else's bill.
    { page:'invoice',    icon:'🧾', label:'Invoices',        section:'Business' },
    { page:'datamarket', icon:'🛍', label:'Data Market',     section:'Business' },
    { page:'rental',     icon:'🚜', label:'Rental',          section:'Business' },
    { page:'ledger',     icon:'📒', label:'Journal',         section:'Business' },
    { page:'payroll',    icon:'💼', label:'Pay out',         section:'Business' },
    { page:'protocol',   icon:'⚙️', label:'Protocol',        section:'Protocol', proOnly:true },
  ];
  // Section render order. 'Protocol' is handled separately (Pro-only sidebar block).
  // 'Workspace' is first and styled larger (see .v3-sb-pin below); 'Apps'/'Games'
  // are collapsed by default so 12 leisure entries stop pushing everything else
  // below the fold — they're one click away, not gone.
  const SECTION_ORDER = ['Workspace','Business','Explore','Market','Lab','Build','My Space','Top 7','Apps','Games'];
  const PINNED_SECTION = 'Workspace';
  // Sidebar groups (chrome redesign 2026-11-13). MENU.section stays the data
  // model — business mode, check-deploy.mjs and the unit tests all key on it —
  // and the sidebar folds the eight sections into four groups, so the whole
  // menu fits one screen: 37 rows in 8 sections ran to ~1400px on a 900px
  // display and pushed Wallet below the fold. The last group is collapsed by
  // default and carries the section names as sub-labels.
  const SIDEBAR_GROUPS = [
    { id:'Workspace', label:'Workspace',    sections:['Workspace'] },
    { id:'Business',  label:'Business',     sections:['Business'] },
    { id:'Market',    label:'Market',       sections:['Explore','Market'] },
    // Empty (so not drawn) while solutionsUI is off.
    { id:'Lab',       label:'Lab',          sections:['Lab'], collapsible:true },
    { id:'More',      label:'Apps & tools', sections:['Build','My Space','Top 7','Apps','Games'], collapsible:true },
  ];
  // Pinned to the bottom of the sidebar, always in view: what a person checks
  // (Inbox, Outbox) and where the money is (Wallet).
  const SIDEBAR_DOCK = ['inbox','outbox','wallet'];
  const COLLAPSIBLE_SECTIONS = SIDEBAR_GROUPS.filter(g => g.collapsible).map(g => g.id);
  // Collapsed-by-default, remembered per browser. Read once at module scope so
  // the very first _renderSidebarNav() (inlined into SHELL_HTML) already honours it.
  const _sbCollapsed = (() => {
    const st = {};
    for (const s of COLLAPSIBLE_SECTIONS) {
      let v = null;
      try { v = localStorage.getItem('bc_v3_sb_collapsed_' + s); } catch {}
      // Lab starts open in Pro: the people who build things keep their way in.
      let pro = false;
      try { pro = localStorage.getItem('bc_v3_mode') === 'pro'; } catch {}
      st[s] = v === null ? !(s === 'Lab' && pro) : v === '1';
    }
    return st;
  })();

  // ── P1: business mode ─────────────────────────────────────────────────────
  // Owner decision 2026-09-25: the minimal form — one setting that hides the
  // leisure sections, not a separate brand or a second deployment. The reason
  // is narrow and real: Poker and Tamagotchi sitting one row above a company's
  // treasury costs trust with exactly the customer this product now wants, and
  // hiding them is a five-line change where a separate surface is a project.
  //
  // It hides, it does not disable: every game route still resolves, every link
  // still works, and a person who wants one turns the setting back off. A
  // setting that quietly broke URLs would be a different, worse feature.
  const _BUSINESS_MODE_KEY = 'bc_v3_business_mode';
  function _businessMode() {
    try { return localStorage.getItem(_BUSINESS_MODE_KEY) === '1'; } catch { return false; }
  }
  function _setBusinessMode(on) {
    try { localStorage.setItem(_BUSINESS_MODE_KEY, on ? '1' : '0'); } catch {}
    try { window.dispatchEvent(new CustomEvent('bc:businessmode:updated', { detail: { on } })); } catch {}
  }
  const _BUSINESS_HIDDEN_SECTIONS = ['Games'];
  function _menuVisible(m) {
    if (m.proOnly || m.hidden) return false;
    if (_businessMode() && _BUSINESS_HIDDEN_SECTIONS.includes(m.section)) return false;
    return true;
  }

  function _sbBadge(b) {
    if (!b) return '';
    const title = b === 'hosts' ? ' title="Running host roles (tables, listeners, agents)"' : '';
    return `<span class="bdg" id="v3-bdg-${b}" style="display:none"${title}>0</span>`;
  }
  // Sidebar navigation built from MENU. Keeps the installed-apps container inside
  // the Apps section; the Pro "Protocol" block stays static in SHELL_HTML.
  function _navCall(m) {
    return `__v3.nav('${m.page}'${m.params ? ', ' + m.params.map(x => `'${x}'`).join(', ') : ''})`;
  }
  function _sbRow(m) {
    return `<button class="v3-sb-item" data-page="${_escHtml(m.key || m.page)}" onclick="${_navCall(m)}"><span class="ico">${_ic(m.key || m.page, m.icon)}</span>${_escHtml(m.label)}${_sbBadge(m.badge)}</button>`;
  }
  function _renderSidebarNav() {
    return SIDEBAR_GROUPS.map(g => {
      let count = 0;
      const body = g.sections.map(sec => {
        const items = MENU.filter(m => m.section === sec && _menuVisible(m)).filter(m => !SIDEBAR_DOCK.includes(m.page));
        // 'Top 7' has no static MENU entries — it is filled at runtime by
        // _refreshTop7Sidebar() from the apps snapshot (top20 ATP2 locks). Render
        // its container even while empty so the placeholder shows.
        if (!items.length && sec !== 'Top 7') return '';
        count += items.length;
        const extra = sec === 'Apps' ? '<div id="v3-sb-installed-apps"></div>'
                    : sec === 'Top 7' ? `<div id="v3-sb-top7"><button class="v3-sb-item" style="opacity:.6" onclick="__v3.nav('build-app')" title="Lock sats on your app to claim a Top 7 slot"><span class="ico">${_ic('ui-top')}</span>Boost your app</button></div>`
                    : '';
        const sub = g.collapsible && g.sections.length > 1 ? `<div class="v3-sb-sublabel">${_escHtml(sec)}</div>` : '';
        return sub + items.map(_sbRow).join('') + extra;
      }).join('');
      if (!body) return '';
      // A collapsible group keeps its rows in the DOM (the installed-apps
      // container and the Top 7 runtime rows are looked up by id elsewhere) —
      // only the wrapper's max-height changes, so nothing that queries them breaks.
      const isPinned = g.id === PINNED_SECTION;
      const cls = 'v3-sb-section' + (isPinned ? ' v3-sb-pin' : '')
                + (g.collapsible ? ' v3-sb-coll' + (_sbCollapsed[g.id] ? ' closed' : '') : '');
      const label = g.collapsible
        ? `<button class="v3-sb-label v3-sb-labelbtn" data-sec="${_escHtml(g.id)}" onclick="__v3.toggleSection(${jsq(g.id)})" aria-expanded="${!_sbCollapsed[g.id]}">${_escHtml(g.label)}<span class="cnt">${count}</span><span class="chev">${_ic('ui-chev')}</span></button>`
        : `<div class="v3-sb-label">${_escHtml(g.label)}</div>`;
      return `<div class="${cls}" data-sec="${_escHtml(g.id)}">${label}<div class="v3-sb-rows">${body}</div></div>`;
    }).join('')
    // Static handbook (deploy/help/index.html) and Bible reader (deploy/bible/,
    // built from ~/projects/NZ) — plain pages, not router modules, so they're
    // <a target="_blank">, not __v3.nav(). They belong to no app group and sit last.
    + `<div class="v3-sb-section v3-sb-help"><a class="v3-sb-item" href="/help" target="_blank" rel="noopener"
         title="Handbook — flows, contracts, wallet, costs"><span class="ico">${_ic('ui-help')}</span>Help</a>
       <a class="v3-sb-item" href="/bible/" target="_blank" rel="noopener"
         title="Bible — Russian Synodal and KJV, search and cross-references"><span class="ico">${_ic('ui-book')}</span>Bible</a></div>`;
  }
  // The dock rows live outside #v3-sb-nav: business mode rebuilds the nav in
  // place, and these three (with their count badges) never change with it.
  function _renderSidebarDock() {
    return SIDEBAR_DOCK.map(p => MENU.find(m => m.page === p)).filter(Boolean).map(_sbRow).join('');
  }

  // Icon + label per page for the module loading screen — derived from the MENU
  // registry so it can never drift from the sidebar/home. Pages not in MENU
  // (aliases / utility routes) are added explicitly.
  const _PAGE_META = Object.assign(
    // Sub-view rows (`params`, e.g. Lab → Early access) are not pages of their own.
    Object.fromEntries(MENU.flatMap(m => m.params ? [] : [[m.page, [m.icon, m.label]]])),
    { wallet:['💰','Wallet'], approvals:['📤','Outbox'], home:['🏠','Home'] },
  );

  // Animated loading screen shown while a lazy module is fetched (chain or CDN).
  // Fades in after 120ms so already-loaded modules never flash it.
  function _loadingHTML(page, sublabel) {
    const [ico, name] = _PAGE_META[page] || ['📦', page];
    const lq = window.__LQ__;
    const onChain = !!(lq?.loadCode && lq?.manifest?.[page]) && !window.__BC_MODULES_FROM_CDN__;
    const sub = sublabel || (onChain ? 'fetching module from blockchain…' : 'loading module…');
    return `<div class="v3-mload">
      <div class="ml-ico">${ico}</div>
      <div class="ml-name">${_escHtml(name)}</div>
      <div class="ml-bar"><i></i></div>
      <div class="ml-sub">${_escHtml(sub)}</div>
    </div>`;
  }

  // Fetch an ML manifest TX, resolve its main module code (single TX or
  // chunked), and return it ready to hand to _mountSandboxedApp. Shared by
  // the installed-app route (app-<id> below) and window.__v3.previewApp()
  // (Browse "▶ Open", before install) — both are third-party code and must
  // go through the exact same sandboxed path; there is no unsandboxed
  // preview shortcut (docs/plans/third-party-dev-experience-plan.md § 2.2).
  async function _fetchAppCode(mlTxid, appId) {
    // NOT _wocFetch — that's a private helper inside core.js's own IIFE
    // closure (core.js explicitly documents itself as having no shared scope
    // with shell.js, only the window.bitclaw/bc object bridges them), so a
    // bare _wocFetch(...) call here throws ReferenceError. Same direct
    // /api/woc proxy fetch shell.js already uses successfully elsewhere
    // (see __v3_loadModuleSource above and the sCrypt tx-source fetch below).
    const mlHex = await fetch('/api/woc?path=/tx/'+mlTxid+'/hex').then(r => r.text()).then(t => t.trim().replace(/^"|"$/g,''));
    let mainTxid = null, mainChunks = null, manifestPermissions = null, price = 0, feeCents = 0, dns = '', name = '', icon = '', color = '';
    const lq = window.__LQ__;
    if (mlHex && mlHex.length > 10) {
      // extractOpReturn (liquid_fast.html, exposed via __LQ__) reads the actual
      // push-data length prefix from the script, bounded exactly to the
      // OP_RETURN's own bytes. A plain "decode the whole tx as UTF-8 and slice
      // from a guessed pipe offset to end-of-string" (what this used to do)
      // picks up every byte of every LATER output (anchor payments, change) as
      // trailing garbage past the JSON — which JSON.parse then rejects for
      // every real ML record, since the on-chain format always has >=1 output
      // after the OP_RETURN (docs/reference/opreturn-formats.md). Falls back
      // to the old best-effort scan only if __LQ__ isn't available at all.
      let mf = null;
      if (lq?.extractOpReturn && lq?.parseRecord) {
        try {
          const records = lq.extractOpReturn(mlHex);
          const mlRecord = records.find(r => r.startsWith('ML|'));
          if (mlRecord) mf = JSON.parse(lq.parseRecord(mlRecord).payload);
        } catch {}
      } else {
        const bytes = Uint8Array.from(mlHex.match(/../g).map(b => parseInt(b, 16)));
        const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        const mlIdx = text.indexOf('ML|');
        if (mlIdx >= 0) {
          const pipe4 = text.indexOf('|', text.indexOf('|', text.indexOf('|', text.indexOf('|', mlIdx) + 1) + 1) + 1);
          if (pipe4 >= 0) { try { mf = JSON.parse(text.slice(pipe4 + 1)); } catch {} }
        }
      }
      if (mf) {
        mainTxid = mf.main || null;
        mainChunks = Array.isArray(mf.mainChunks) ? mf.mainChunks.filter(t => typeof t === 'string') : null;
        manifestPermissions = mf.permissions;
        feeCents = bc.appStore?.mintFee?.(mf) || 0; dns = String(mf.dnsName || '').toLowerCase(); price = bc.appStore?.terms?.(mf) || 0;
        name = String(mf.name || '').slice(0, 60); icon = String(mf.icon || '').slice(0, 8); color = /^#[0-9a-f]{3,8}$/i.test(mf.color || '') ? mf.color : '';
      }
    }
    let code = null;
    if (mainTxid && lq?.loadCode) {
      code = await lq.loadCode(mainTxid);
    } else if (mainChunks && mainChunks.length && lq?.assembleChunkedCode) {
      code = await lq.assembleChunkedCode(mainChunks, appId);
    }
    if (!code) {
      if (mainChunks && mainChunks.length && !lq?.assembleChunkedCode) {
        throw new Error('Chunked app, but host runtime is missing assembleChunkedCode — try reloading the page.');
      }
      throw new Error(mainTxid || mainChunks ? 'Failed to load module code.' : 'No main module reference found in the app manifest.');
    }
    // Permissions come straight from THIS manifest fetch, not from anything
    // cached at install time — so an installed app is always gated by
    // whatever its pinned ML txid actually declares on-chain right now, never
    // by a value some other code path could have stored more permissively.
    return { code, mainTxid, mainChunks, price, name, icon, permissions: _parsePermissions(manifestPermissions), about: { mlTxid, feeCents, dns, name, icon, color, price, save: _parsePermissions(manifestPermissions).has('save') } };
  }

  // A paid app opens for its author and for who bought it. With free time in the manifest (price.trial) it opens for everybody at once, a line above
  // it counts, and the price is asked when the time is used up; without it the card with the price comes first, with a free look of five minutes.
  // `run` mounts the app into the container. The button on the card is the shell's own, outside the frame: an app cannot press it.
  async function _openApp(container, { appId, mlTxid, name, icon, price, about }, run) {
    if (!price) return run();
    const t = typeof price === 'number' ? { sats: price, cents: 0, trial: 0 } : price, words = !t.cents ? t.sats + ' sats' : t.cents < 100 ? t.cents + '¢' : '$' + (t.cents / 100).toFixed(2), here = () => container.isConnected, small = t.cents ? t.cents <= 25 : t.sats <= 500000;
    const access = () => bc.appStore.access({ appId, mlTxid, price }), playing = () => container.querySelector('iframe'); let over = null, line = null, counting = 0, bought = false, who = bc.wallet?.getAddress?.() || '';
    const free = () => { clearInterval(counting); counting = 0; line?.remove(); line = null; over?.remove(); over = null; };
    const stop = () => { window.removeEventListener('bc:txhistory:updated', paid); window.removeEventListener('bc:wallet:updated', came); };
    const paid = async () => {
      if (!here()) return stop(); if (bought || !(await access().catch(() => null))?.ok || bought || !here()) return;
      bought = true; stop(); const on = playing() && (over || line); free(); if (!on) run();
    };
    const came = () => { const me = bc.wallet?.getAddress?.() || ''; if (me === who) return; who = me; if (me) paid(); };   // the wallet was unlocked or connected after the page had opened
    window.addEventListener('bc:txhistory:updated', paid); window.addEventListener('bc:wallet:updated', came);
    const card = (left, note = '', above = false) => {
      const sudden = !!playing();                                                      // the app knows when this card comes and may have asked for a tap right there
      let box = container; if (above) { over?.remove(); over = box = document.createElement('div'); box.style.cssText = 'position:absolute;inset:0;background:var(--c-bg);z-index:3'; if (getComputedStyle(container).position === 'static') container.style.position = 'relative'; container.appendChild(box); } else free();
      box.innerHTML = `<div style="height:100%;overflow:auto;padding:32px 16px;box-sizing:border-box;text-align:center;font-size:14px;line-height:1.5">
        <div style="font-size:36px" data-i></div><div style="font-weight:700;font-size:18px;margin:8px 0" data-n></div>
        <div><b>${words}</b>, paid once, straight to the owner of the app. ${t.trial ? 'No time limit after that, and later' : 'Later'} versions are included.${about?.save ? ' You can keep a copy that works without the internet.' : ''}</div>
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin:18px 0">
          <button data-b style="background:var(--c-accent);color:#000;font-weight:700;border:none;border-radius:8px;padding:12px 20px;min-height:44px;cursor:pointer">${t.trial ? 'Unlock' : 'Buy'} for ${words}</button>
          ${above ? '<button data-l style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text);border-radius:8px;padding:12px 20px;min-height:44px;cursor:pointer">Not now</button>' : left > 0 && !t.trial ? `<button data-l style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text);border-radius:8px;padding:12px 20px;min-height:44px;cursor:pointer">Look for ${Math.max(1, Math.round(left / 60000))} minutes</button>` : ''}
        </div><div data-m role="status" style="color:var(--c-text2);font-size:13px">${note}</div>
        <div style="color:var(--c-text2);font-size:12px;margin-top:14px;overflow-wrap:anywhere"><span data-q></span><span data-o>Owner: …</span>. A payment cannot be taken back.</div></div>`;
      const $ = q => box.querySelector(q), say = $('[data-m]'), l = $('[data-l]'); $('[data-i]').textContent = icon || '📦'; $('[data-n]').textContent = name || appId;
      bc.appStore.owner({ appId, mlTxid }).then(o => { if (box.isConnected) $('[data-o]').textContent = 'Owner: ' + o.addr; }, () => {});
      if (t.cents) bc.appStore.quote(t).then(n => { if (box.isConnected) $('[data-q]').textContent = `${n} sats at today’s rate. `; }, () => {});
      if (l) l.onclick = above ? () => { over?.remove(); over = null; } : () => { if (left === 300000) bc.appStore.startTrial(appId); run(); setTimeout(() => { if (here() && !bought) card(0); }, left); };
      if (sudden) { const b = $('[data-b]'); b.disabled = true; b.style.opacity = '.55'; setTimeout(() => { b.disabled = false; b.style.opacity = ''; }, 600); }
      const inOutbox = () => { say.innerHTML = 'The payment is in the Outbox. Send it, and the app opens. <a href="#" data-g style="color:var(--c-accent)">Open the Outbox</a>'; $('[data-g]').onclick = e => { e.preventDefault(); Router.navigate('outbox'); }; };
      $('[data-b]').onclick = async ev => {
        const b = ev.target; if (!bc.wallet?.getAddress?.()) {
          say.innerHTML = 'Connect a wallet first. <button data-w style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text);border-radius:8px;padding:8px 14px;cursor:pointer">Connect a wallet</button>'; $('[data-w]').onclick = () => { _appWindow(false); (document.getElementById('v3-hdr-connect') || { click: () => Router.navigate('wallet') }).click(); }; return;
        }
        b.disabled = true; say.textContent = 'Checking the price…';
        try {
          const { addr } = await bc.appStore.owner({ appId, mlTxid }), d = await bc.appStore.buy({ appId, mlTxid, price: t, author: addr, name });
          // A few cents go at once: this press is the consent. More than that waits in the Outbox, and so does whatever an agent in the browser asked for.
          if (!small || !d?.id || d.meta?.viaWebMcp || !window.__v3?.broadcastDraft) return inOutbox();
          say.textContent = 'Paying…'; await window.__v3.broadcastDraft(d.id); const now = await bc.outbox.get(d.id).catch(() => null);
          if (now && !now.txid) { if (now.status === 'failed') throw new Error('Not paid: ' + (now.error || 'the network did not take it')); return inOutbox(); }
          say.textContent = 'Paid. Thank you.'; await paid();
        } catch (e) { b.disabled = false; say.textContent = e?.message || String(e); }
      };
    };
    if (about) about.ask = note => { if (!bought) card(0, note, true); };
    if (t.trial && bc.appStore.left(appId, t) > 0) {
      run(); let was = Date.now(), told = false, seen = false; const bar = document.getElementById('v3-app-security-banner');
      line = document.createElement('button'); line.type = 'button'; line.style.cssText = 'flex-shrink:0;background:var(--c-accent);color:#000;font-weight:700;border:none;border-radius:6px;padding:7px 12px;font-size:12px;cursor:pointer;font-variant-numeric:tabular-nums'; line.onclick = () => card(0, '', true);
      const show = n => { if (line) line.textContent = `Unlock for ${words} · ${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')} free`; }; show(bc.appStore.left(appId, t)); bar?.insertBefore(line, bar.querySelector('button'));
      counting = setInterval(async () => {
        if (!here() || !playing()) return free(); const now = Date.now(); if (over || !(seen ||= !document.hidden)) { was = now; return; }   // reading the price, or opened in a tab nobody has looked at yet
        bc.appStore.spend(appId, Math.min(90, (now - was) / 1000)); was = now; const n = bc.appStore.left(appId, t); show(n);
        if (n <= 10 && !told) { told = true; try { playing().contentWindow.postMessage({ type: 'BC_TRIAL', left: n }, '*'); } catch {} }
        if (n > 0) return; clearInterval(counting); const a = await access().catch(() => null); if (!here() || bought) return; if (a?.ok) { bought = true; stop(); return free(); }
        card(0, 'The free minutes are over. What you made is kept.');
      }, 1000);
      access().then(a => { if (a.ok) { bought = true; stop(); free(); } }, () => {}); return;
    }
    const a = await access(); if (!here()) return; if (a.ok) { bought = true; stop(); return run(); }
    card(a.trialMs, a.unsure ? 'Paid for it on another device a few minutes ago? Look again in about ten minutes, before you pay twice.' : a.trialMs ? '' : t.trial ? 'The free minutes are over. What you made is kept.' : 'The free look is over.');
  }

  // ── an app in the whole window, on the home screen, and as a file ──
  // The line with the author's warning stays above the frame: an app must not be able to pass for the site.
  // From the button it is the real full screen where the browser has one for pages (not on an iPhone). The page itself goes full screen, not the app: the line stays, and the site's own questions stay visible. An app gets no right to do it.
  function _appWindow(on, real) {
    const a = document.querySelector('#v3-main .v3-app'); if (!a) return; const was = a.classList.contains('v3-app-full'); a.classList.toggle('v3-app-full', !!on); if (was !== !!on) for (const f of a.querySelectorAll('iframe')) f.contentWindow?.postMessage({ type: 'BC_FULL', on: !!on }, '*'); const b = a.querySelector('[data-full]'); if (b) { b.textContent = on ? '✕' : '⛶'; b.title = on ? 'Back to the site' : 'Full screen'; b.setAttribute('aria-label', b.title); }
    if (real && on) document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.catch?.(() => {}); if (!on && document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {});
  }
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && document.querySelector('.v3-app-full')) _appWindow(false); });   // Esc
  // Add to Home Screen opens this very app: its own web manifest (functions/a/[[path]].js) and its own icon, for as long as the app is on the screen.
  function _homeScreen(app) {
    const h = document.head, link = h.querySelector('link[rel="manifest"]'), meta = h.querySelector('meta[name="theme-color"]'); h.querySelectorAll('[data-app-home]').forEach(x => x.remove()); if (link) link.href = app ? `/a/${encodeURIComponent(app.appId)}/app.webmanifest` : '/manifest.json'; if (meta) meta.content = app?.color || '#f7931a'; if (!app) return;
    const put = (tag, at) => { const e = Object.assign(document.createElement(tag), at); e.setAttribute('data-app-home', ''); h.appendChild(e); }; put('meta', { name: 'apple-mobile-web-app-title', content: app.name }); put('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' }); put('meta', { name: 'mobile-web-app-capable', content: 'yes' });
    try { const c = document.createElement('canvas'); c.width = c.height = 180; const g = c.getContext('2d'); g.fillStyle = app.color || '#16324f'; g.fillRect(0, 0, 180, 180); g.font = '112px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(app.icon || '📦', 90, 98); put('link', { rel: 'apple-touch-icon', href: c.toDataURL('image/png') }); } catch {}
  }
  // The buttons at the end of the line above an app.
  function _appButtons(appId, code, perms, about, price) {
    const bar = document.getElementById('v3-app-security-banner'); if (!bar) return; const app = { appId, name: about.name || appId, icon: about.icon, color: about.color }, b = (t, title, f) => { const e = document.createElement('button'); e.type = 'button'; e.textContent = t; e.title = title; e.setAttribute('aria-label', title); e.style.cssText = 'flex-shrink:0;background:transparent;color:inherit;border:1px solid #16c78466;border-radius:6px;min-width:32px;padding:6px 9px;font-size:12px;cursor:pointer'; e.onclick = f; bar.appendChild(e); return e; };
    if (perms.has('save')) b('Keep it', 'Keep this app on your computer or phone', () => _keepApp(app, code, price, about).catch(e => _showCapabilityBanner(e?.message || String(e), 'warn')));
    b('⛶', 'Full screen', () => _appWindow(!document.querySelector('.v3-app-full'), true)).setAttribute('data-full', ''); _homeScreen(app);
    if (new URLSearchParams(location.search).get('w') === '1') _appWindow(true);
  }
  // An app may keep its pictures and sound in transactions of their own and read them with fetchTxHex. The copy a person keeps takes along the big ones it has read.
  const _appFiles = new Map(), APP_FILES_MAX = 120e6;
  function _noteAppFile(appId, txid, size) { if (!_appFiles.has(appId)) _appFiles.set(appId, new Map()); const m = _appFiles.get(appId); let sum = size; for (const n of m.values()) sum += n; if (sum <= APP_FILES_MAX) m.set(String(txid), size); }
  const _hexToB64 = h => { let s = ''; for (let i = 0; i < h.length; i += 24000) s += btoa(h.slice(i, i + 24000).replace(/../g, x => String.fromCharCode(parseInt(x, 16)))); return s; };   // 24000 hex signs = 12000 bytes, a multiple of three: the pieces join into one base64
  async function _packAppFiles(appId, step) { const ids = [..._appFiles.get(appId)?.keys() || []], out = []; for (const id of ids) { let hex = null; for (let i = 0; i < 4 && !hex; i++) { hex = await bc.v2data.fetchTxHex(id).catch(() => null); if (!hex) await new Promise(r => setTimeout(r, 900 * (i + 1))); } if (!hex) throw new Error('a part of the app could not be read just now, try again in a minute'); out.push([id, _hexToB64(hex)]); step(out.length / ids.length); } return out; }
  // Both the button in that line and saveFile({ self: true }) end here: the shell's own question, then a file on a computer or the way to the home screen on a phone.
  async function _keepApp(app, code, price, about) {
    if (price && !(await bc.appStore.access({ appId: app.appId, mlTxid: about.mlTxid, price }))?.ok) { about.ask?.(); throw new Error('Unlock the app first'); }
    let big = 0; for (const n of _appFiles.get(app.appId)?.values() || []) big += n;
    document.getElementById('v3-keep')?.remove(); const d = document.createElement('div'), touch = matchMedia('(pointer: coarse)').matches, ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1); d.id = 'v3-keep'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
    d.style.cssText = 'position:fixed;inset:0;z-index:100001;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:16px';
    d.innerHTML = `<div style="max-width:380px;background:var(--c-surface,#161b22);color:var(--c-text,#e6edf3);border:1px solid var(--c-border2,#30363d);border-radius:12px;padding:20px;font-size:15px;line-height:1.5"><b data-n style="font-size:17px"></b><p style="margin:8px 0 16px">${!touch ? 'One file' + (big > 1e6 ? `, about ${Math.round(big * 4 / 3 / 1e6)} MB` : '') + '. It opens in the browser with a double click and needs neither this site nor the internet. Keep it on the desktop or anywhere you like.' : ios ? 'Press Share at the edge of the browser, then “Add to Home Screen”. The icon opens this app. The home screen has a memory of its own: connect your wallet there once.' : 'Open the menu of the browser (⋮), then “Add to Home screen”. The icon opens this app.'}</p><div style="display:flex;gap:8px;justify-content:flex-end">${touch ? '' : '<button data-x style="background:transparent;border:1px solid var(--c-border2,#30363d);color:inherit;border-radius:8px;padding:10px 16px;min-height:44px;cursor:pointer">Not now</button>'}<button data-y style="background:var(--c-accent,#f7931a);color:#000;font-weight:700;border:none;border-radius:8px;padding:10px 20px;min-height:44px;cursor:pointer">${touch ? 'OK' : 'Save the file'}</button></div></div>`;
    d.querySelector('[data-n]').textContent = touch ? app.name + ' on the home screen' : 'Keep ' + app.name + ' on this computer'; document.body.appendChild(d); d.querySelector('[data-y]').focus();
    return new Promise(done => {
      const end = ok => { d.remove(); removeEventListener('keydown', key); done(ok); }, key = e => { if (e.key === 'Escape') end(false); }; addEventListener('keydown', key); d.onclick = e => { if (e.target === d) end(false); }; const x = d.querySelector('[data-x]'); if (x) x.onclick = () => end(false);
      const y = d.querySelector('[data-y]'); y.onclick = async () => {
        if (touch) return end(true); let files = []; if (big) { y.disabled = true; try { files = await _packAppFiles(app.appId, k => { y.textContent = `Putting it together, ${Math.round(k * 100)}%`; }); } catch (e) { y.disabled = false; y.textContent = 'Try again'; d.querySelector('p').textContent = 'It was not saved: ' + (e?.message || e); return; } if (!d.isConnected) return; }
        _saveBlob(_fileName(app.name) + '.html', new Blob([_appFile(app, code, files)], { type: 'text/html' })); end(true);
      };
    });
  }
  const _fileName = s => String(s || '').normalize('NFC').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'file';
  function _saveBlob(name, blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 20000); }
  // The app as one page that needs neither the site nor the internet: the author's code and a small host with the same ctx. What needs the site says so.
  function _appFile(app, code, files = []) {
    const host = `(function () {
      var P = ${_escapeForInlineScript('bcapp_' + app.appId + '_')}, no = function () { return Promise.reject(new Error('This saved copy works without the site. Open the app on 1bitclaw.com for that.')); }, all = function (names) { var o = {}; names.forEach(function (n) { o[n] = no; }); return o; };
      var get = function (k) { try { return localStorage.getItem(P + k); } catch (e) { return null; } }, set = function (k, v) { try { localStorage.setItem(P + k, v); return Promise.resolve(true); } catch (e) { return Promise.reject(e); } };
      var ctx = { params: [], hash: '', mode: 'simple', navigate: function () {}, setParams: function () {}, openDetails: function () {}, closeDetails: function () {}, setShellState: function () {}, shellState: { mode: 'simple' }, eventBus: { on: function () {}, off: function () {}, emit: function () {} }, bitclaw: {
        _isRestricted: true, _isSandboxed: true, _offline: true, _permissions: ['store', 'save'], _appId: ${_escapeForInlineScript(app.appId)},
        v2data: all(['fetchHistory', 'fetchHistoryWithData', 'fetchTx', 'fetchTxHex', 'fetchRecords']), util: all(['addressFromHashtag', 'geoAnchor', 'dnsAnchor', 'tagAnchor', 'tagGeoAnchor', 'appAnchor']), data: { fetch: no }, identity: { getAddress: function () { return Promise.resolve(null); } }, wallet: { getAddress: function () { return null; }, isConnected: function () { return false; } },
        outbox: { addDraft: function () {} }, nft: all(['mint', 'status', 'fee']), pay: all(['request', 'status']), ws: { available: false, watchAnchor: function () {}, unwatchAnchor: function () {} }, trial: { onEnding: function () { return function () {}; } },
        screen: { full: function (on) { var d = document, e = d.documentElement; return Promise.resolve(on === false ? d.fullscreenElement && d.exitFullscreen() : e.requestFullscreen && e.requestFullscreen()).then(function () { return !!d.fullscreenElement; }); }, onChange: function (cb) { var f = function () { cb(!!document.fullscreenElement); }; document.addEventListener('fullscreenchange', f); return function () { document.removeEventListener('fullscreenchange', f); }; } },
        store: { get: function (k) { return Promise.resolve(get(k)); }, set: function (k, v) { return set(k, String(v)); }, getJSON: function (k, f) { var v = get(k); try { return Promise.resolve(v == null ? (f === undefined ? null : f) : JSON.parse(v)); } catch (e) { return Promise.resolve(f); } }, setJSON: function (k, v) { return set(k, JSON.stringify(v)); }, remove: function (k) { try { localStorage.removeItem(P + k); } catch (e) {} return Promise.resolve(true); } },
        saveTypes: ${JSON.stringify(Object.keys(BC_SAVE_TYPES))}, openLink: function (u) { if (!/^https?:\\/\\//i.test(u)) return Promise.reject(new Error('openLink: only http and https addresses')); window.open(u, '_blank', 'noopener,noreferrer'); return Promise.resolve(true); },
        saveFile: function (p) { if (!p || p.self) return Promise.reject(new Error('It is saved already.')); var b = p.blob || new Blob([Uint8Array.from(atob(p.dataB64), function (c) { return c.charCodeAt(0); })], { type: p.type }), a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = p.name; a.click(); return Promise.resolve(true); } } };
      // the records the app came with are in this file; one it had not read yet is asked from the chain
      ctx.bitclaw.v2data.fetchTxHex = function (id) { if (!/^[0-9a-f]{64}$/.test(id)) return Promise.resolve(null); var e = document.getElementById('tx-' + id); if (e) { var b = atob(e.textContent), h = '', i; for (i = 0; i < b.length; i++) h += (b.charCodeAt(i) + 256).toString(16).slice(1); return Promise.resolve(h); } return fetch('https://api.whatsonchain.com/v1/bsv/main/tx/' + id + '/hex').then(function (r) { return r.ok ? r.text() : null; }).then(function (t) { return t && /^[0-9a-f]+$/i.test(t.trim()) ? t.trim().toLowerCase() : null; }); };
      try { (0, eval)(JSON.parse(document.getElementById('app-code').textContent)); var m = window.BitClawV2Modules || {}, n = Object.keys(m), mod = m[ctx.bitclaw._appId] || m.main || m[n[0]]; Promise.resolve(mod.mount(document.getElementById('app-root'), ctx)).catch(function (e) { console.error(e); }); } catch (e) { document.getElementById('app-root').textContent = 'The app did not start: ' + (e && e.message || e); }
    })();`;
    const name = _escHtml(app.name), color = app.color || '#16324f', svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="${color}"/><text x="50" y="70" font-size="58" text-anchor="middle">${_escHtml(app.icon || '📦')}</text></svg>`;
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${name}</title><link rel="icon" href="data:image/svg+xml,${encodeURIComponent(svg)}"><style>html,body{margin:0;padding:0;height:100%;background:#0b0f17;color:#e2e8f0;font-family:sans-serif}</style></head><body><div id="app-root" style="height:100%;width:100%"></div><script id="app-code" type="application/json">${_escapeForInlineScript(code)}</script>${files.map(([id, b]) => /^[0-9a-f]{64}$/.test(id) ? `<script type="text/plain" id="tx-${id}">${b}</script>` : '').join('')}<script>${host}</script></body></html>`;
  }
  // What an app may hand to the person as a file: pictures, sound, video, text. Never a page or a program; the ending follows the type.
  const BC_SAVE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/midi': 'mid', 'video/webm': 'webm', 'video/mp4': 'mp4', 'text/plain': 'txt', 'text/csv': 'csv', 'application/json': 'json', 'application/x-subrip': 'srt', 'text/x-edl': 'edl' }, BC_SAVE_MAX = 40 * 1024 * 1024, BC_SAVE_BLOB = 1024 * 1024 * 1024;
  let _savedAt = 0;
  async function _sandboxSave(frame, p) {
    if (navigator.userActivation && !navigator.userActivation.isActive) throw new Error('saveFile: only right after a tap or a key');
    if (Date.now() - _savedAt < 1500) throw new Error('saveFile: one file at a time'); _savedAt = Date.now();
    if (p?.self) { if (frame.isTest) return _keepApp({ appId: 'test_app', name: 'My app' }, frame.code, null, {}); return _keepApp({ appId: frame.appId, name: frame.about.name, icon: frame.about.icon, color: frame.about.color }, frame.code, frame.about.price, frame.about); }
    const ext = Object.hasOwn(BC_SAVE_TYPES, String(p?.type)) ? BC_SAVE_TYPES[p.type] : ''; if (!ext) throw new Error('saveFile: type must be one of ' + Object.keys(BC_SAVE_TYPES).join(', ')); if (p.blob instanceof Blob) { if (!p.blob.size || p.blob.size > BC_SAVE_BLOB) throw new Error('saveFile: the blob is empty or over 1 GB'); _saveBlob(_fileName(String(p.name || '').replace(/\.[a-z0-9]{1,5}$/i, '')) + '.' + ext, new Blob([p.blob], { type: p.type })); return true; }   // a long video does not fit into a string
    const d = String(p.dataB64 || ''); if (!d || d.length > BC_SAVE_MAX * 1.4) throw new Error('saveFile: dataB64 is empty or over 40 MB'); let u; try { u = Uint8Array.from(atob(d), c => c.charCodeAt(0)); } catch { throw new Error('saveFile: dataB64 is not base64'); }
    _saveBlob(_fileName(String(p.name || '').replace(/\.[a-z0-9]{1,5}$/i, '')) + '.' + ext, new Blob([u], { type: p.type })); return true;
  }

  // A voice for an app (bc.mic.record). The window, the button and the microphone belong to the site: the app gets the finished sound only after Use it.
  const MIC_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  let _micClose = null;
  function _sandboxMic(appName, title, most) {
    if (_micClose) return Promise.reject(new Error('mic.record: the person is already recording'));
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return Promise.reject(new Error('mic.record: this browser cannot record sound'));
    const max = Math.min(120, Math.max(1, Math.round(+most) || 30)), say = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
    return new Promise((resolve) => {
      const box = document.createElement('div'), btn = 'min-height:44px;padding:8px 16px;border-radius:6px;font-size:15px;cursor:pointer;border:1px solid var(--c-border,#333);background:transparent;color:var(--c-text,#eee)', main = ';background:var(--c-accent,#6c5ce7);border-color:var(--c-accent,#6c5ce7);color:#fff';
      box.id = 'v3-mic'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Record a voice'); box.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px';
      box.innerHTML = `<div style="max-width:440px;width:100%;background:var(--c-bg2,#1a1a2e);border:1px solid var(--c-border,#333);border-radius:10px;padding:18px;color:var(--c-text,#eee);font-size:15px;line-height:1.5"><div style="font-size:18px;font-weight:600">${_escHtml(String(title || 'Record a voice').slice(0, 80))}</div><p style="margin:6px 0 14px">For the app “${_escHtml(String(appName).slice(0, 50))}”. It gets the recording only when you press Use it, and it cannot listen by itself.</p><div style="display:flex;align-items:center;gap:12px"><output data-mic-time style="font-variant-numeric:tabular-nums;font-size:22px;min-width:74px">${say(0)}</output><span style="flex:1;height:8px;border-radius:4px;background:rgba(127,127,127,.3);overflow:hidden"><i data-mic-level style="display:block;height:100%;width:0;background:var(--c-accent,#6c5ce7)"></i></span></div><p data-mic-say aria-live="polite" style="margin:10px 0 0;min-height:22px">Up to ${max} seconds.</p><audio data-mic-play controls hidden style="width:100%;margin-top:8px"></audio><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px"><button type="button" data-mic="rec" style="${btn}${main}">Record</button><button type="button" data-mic="use" hidden style="${btn}${main}">Use it</button><button type="button" data-mic="no" style="${btn};margin-left:auto">Cancel</button></div></div>`;
      (document.getElementById('v3') || document.body).appendChild(box); const q = (k) => box.querySelector(k), rec = q('[data-mic=rec]'), use = q('[data-mic=use]'), play = q('[data-mic-play]'), note = q('[data-mic-say]');
      let stream = null, mr = null, got = null, url = '', raf = 0, ac = null, over = false, busy = false;
      const rest = () => { cancelAnimationFrame(raf); for (const t of stream?.getTracks() || []) t.stop(); stream = null; ac?.close().catch(() => {}); ac = null; q('[data-mic-level]').style.width = 0; };
      const done = (x) => { if (over) return; over = true; _micClose = null; try { if (mr?.state === 'recording') mr.stop(); } catch {} rest(); if (url) URL.revokeObjectURL(url); document.removeEventListener('keydown', key, true); box.remove(); resolve(x); }, key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); } };
      _micClose = () => done(null); document.addEventListener('keydown', key, true); rec.focus();
      async function start() {
        if (busy) return; busy = true; play.pause(); play.hidden = true; use.hidden = true; note.textContent = 'The browser asks for the microphone…';
        try { const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); if (over) { for (const t of s.getTracks()) t.stop(); return; } stream = s; }
        catch (e) { note.textContent = e?.name === 'NotAllowedError' ? 'The browser does not let this page use the microphone. Allow it in the address line, then press Record again.' : 'No microphone was found.'; busy = false; return; }
        const type = MIC_TYPES.find((t) => MediaRecorder.isTypeSupported?.(t)) || '', parts = []; mr = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 64000 }); const t0 = performance.now(); let long = 0;
        mr.ondataavailable = (e) => { if (e.data?.size) parts.push(e.data); };
        mr.onstop = () => { rest(); busy = false; if (over) return; const t = (mr.mimeType || type || 'audio/mp4').split(';')[0], b = new Blob(parts, { type: t }); rec.textContent = 'Record again'; if (!b.size) { note.textContent = 'Nothing was recorded. Try again.'; return; } got = { b, t, long }; if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(b); play.src = url; play.hidden = false; use.hidden = false; note.textContent = 'Listen to it, then press Use it.'; use.focus(); };
        try { ac = new (window.AudioContext || window.webkitAudioContext)(); const an = ac.createAnalyser(), a = new Uint8Array(an.fftSize = 512); ac.createMediaStreamSource(stream).connect(an); var level = () => { an.getByteTimeDomainData(a); let m = 0; for (const v of a) m = Math.max(m, Math.abs(v - 128)); return m / 128; }; } catch { /* without the bar */ }
        const tick = () => { if (mr?.state !== 'recording') return; long = (performance.now() - t0) / 1000; q('[data-mic-time]').textContent = say(Math.min(max, long)); if (level) q('[data-mic-level]').style.width = Math.min(100, level() * 140) + '%'; if (long >= max) { mr.stop(); return; } raf = requestAnimationFrame(tick); };
        mr.start(250); rec.textContent = 'Stop'; note.textContent = 'Recording. Speak now.'; tick();
        setTimeout(() => { if (mr?.state === 'recording' && performance.now() - t0 >= max * 1000 - 60) mr.stop(); }, max * 1000 + 50); // a tab in the background draws no frames
      }
      box.addEventListener('click', async (e) => { const k = e.target.closest('button')?.dataset.mic; if (k === 'no') done(null); else if (k === 'rec') { if (mr?.state === 'recording') mr.stop(); else start(); } else if (k === 'use' && got) { const x = got; done({ type: x.t, bytes: new Uint8Array(await x.b.arrayBuffer()), seconds: +x.long.toFixed(2) }); } });
    });
  }

  async function _mountModule(page, params = []) {
    const main = document.getElementById('v3-main');
    if (!main) return;
    _micClose?.();

    const seq = ++_mountSeq;
    if (document.head.querySelector('[data-app-home]')) { _homeScreen(null); if (document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {}); }
    // Leaving a link-only screen (/pay, /claim) for a page the shell draws itself, such as the wallet: the menu comes back.
    if (page !== 'pay' && page !== 'claim') document.getElementById('v3')?.classList.remove('v3-guest');
    // Keep the chat drawer scoped to the section we're navigating into.
    try { window.__v3chat?._onNav(page, params); } catch {}

    // Unmount previous
    if (_currentModule && _currentModule.unmount) {
      try { _currentModule.unmount(); } catch {}
    }
    // Remove Pro badge from previous module
    document.getElementById('v3-pro-badge')?.remove(); document.getElementById('v3-pro-inline') && (document.getElementById('v3-pro-inline').style.display='none');
    document.getElementById('v3-source-modal')?.remove();

    // Home lives in shell
    if (page === 'home') {
      if (seq !== _mountSeq) return;
      main.innerHTML = _homeHTML();
      _bindHomeEvents();
      _currentModule = null;
      return;
    }

    // Show animated loading screen (module fetch can take seconds on cold start)
    main.innerHTML = _loadingHTML(page);

    // The homepage may have started without the BSV SDK (liquid_fast.html). Every other page needs it: without it
    // addressFromHashtag and the geo, tag and DNS anchors are null, and nothing can be read from the chain or signed.
    try { await window.__bcLoadSdk?.(); } catch (e) { console.warn('[shell] BSV SDK did not load:', e?.message || e); }
    if (seq !== _mountSeq) return;

    // Load + mount scenario module
    const moduleNames = {
      discover: 'discover', 'post-need': 'post-need',
      'run-agent': 'run-agent', 'build-app': 'build-app',
      inbox: 'inbox', outbox: 'outbox', approvals: 'outbox', policy: 'policy',
      tamagotchi: 'tamagotchi', pixel: 'pixel',
      // Flows: canonical page id, legacy id, one module file (see PAGE_ALIAS).
      flows: 'mindmap', mindmap: 'mindmap',
      contracts: 'contracts',
      profile: 'profile',
      taskboard: 'taskboard', dns: 'dns', social: 'social', contacts: 'contacts',
      bookstore: 'bookstore',
      kb: 'kb',
      facebox: 'facebox',
      optical: 'optical',
      clawroll: 'clawroll',
      poker: 'poker',
      battleship: 'battleship',
      durak: 'durak',
      monopoly: 'monopoly',
      play: 'play',
      messenger: 'messenger',
      // vote-deploy-runbook §2 "Minimal" path: direct-URL only (/v3/vote-tools[/<voteId>]),
      // sidebar entry deliberately deferred; same CDN-hotfix bootstrap as wf-invite.
      'vote-tools': 'vote-tools',
      // Фаза B1: reachable only via /e/<wf_assign_txid> (_handleEntityDeepLink) —
      // deliberately not in MENU/ROUTES, a participant is sent here by a link,
      // never by browsing the sidebar.
      'wf-invite': 'wf-invite',
      // Фаза B4: "My processes" — all workflows where I'm owner or actor.
      'wf-mine': 'wf-invite',
      // H2.2 (round-2 plan, G2-2): reachable only via /e/<EK_GRANT_INVITE
      // txid>#k=<hex> — same "link-only, not in MENU/ROUTES" rationale.
      'grant-invite': 'wf-invite',
      // Фаза G4: reached by link — /e/<mm_wf_txid> (_handleEntityDeepLink) and
      // /wf-proof/<wfId>/<runId> — never from the sidebar: not in MENU, but in
      // ROUTES (2026-12-11), because navigate() sends any other page to home.
      'wf-proof': 'wf-proof',
      // P0-3 (business-platform-gaps-2026-09-25): 'invoice' is the issuer's own
      // page and lives in the sidebar; 'pay' is the CUSTOMER's screen and
      // deliberately does not — it is reached only by the link on a bill
      // (/pay/<txid>), by someone who has never seen this product. Same
      // "link-only, not in MENU" rule as wf-invite, and the same module file.
      invoice: 'invoice',
      pay: 'invoice',
      // Held money (the Flows step "Money held until a date"): reached by the link its sender passes on, never from the menu.
      claim: 'claim',
      ledger: 'ledger',
      payroll: 'payroll',
      solutions: 'solutions',
      datamarket: 'datamarket',
      rental: 'rental',
      nft: 'nft',
      // Page id ≠ file name, like flows → mindmap: the route is /djNft, the
      // module file and BitClawV2Modules key stay 'p16' (on-chain ids use p16 too).
      djNft: 'p16', djnft: 'p16',
      // Bonsai (/bonsaft, docs/plans/bonsai-plan-2026-11-20.md): own module, its own page id = file name.
      bonsaft: 'bonsaft',
      // OGTOM (ogtom-package/build-ogtom.mjs builds deploy/modules/ogtom.js): its console also draws with window.__bcThree.
      ogtom: 'ogtom',
      // Starling (starling-package/build-starling.mjs builds deploy/modules/starling.js): draws with window.__bcThree as well.
      starling: 'starling',
      // ZkTokenR0 (docs/guide/zk-token.md): libraries and the verifier set load from /zk/zkt/, pinned by sha256.
      'zk-token': 'zk-token',
    };
    // Dynamic installed app page: app-{id}
    let modName = moduleNames[page];
    if (!modName && page.startsWith('app-')) {
      const appId = page.slice(4);
      const apps = State.get('installedApps') || [];
      let app = apps.find(a => a.id === appId) || (await bc.settings.getInstalledApps().catch(() => [])).find(a => a.id === appId); // a page opened by its link mounts before State has the list
      const guest = !app?.txid;
      if (guest) { // a link to an app this person has not installed: the public list knows it, and it opens in the same sandbox
        main.innerHTML = '<div class="v3-mload"><div class="ml-ico">📦</div><div class="ml-bar"><i></i></div><div class="ml-sub">looking for the app…</div></div>';
        const list = await bc.data?.fetch?.('apps').catch(() => null);
        if (seq !== _mountSeq) return;
        app = Object.hasOwn(list?.apps || {}, appId) ? { ...list.apps[appId], id: appId } : null;
        if (!app?.txid) {
          const off = Object.hasOwn(list?.hidden || {}, appId);
          main.innerHTML = `<div class="v3-fallback"><h2>${off ? 'This app was taken off the store' : list?.apps ? 'There is no such app' : 'The list of apps did not load'}</h2><p style="color:var(--c-text2);font-size:13px">${off ? 'A person looked at a complaint and removed it.' : list?.apps ? 'Check the link. An app that was published a minute ago appears here a little later.' : 'Try again in a minute.'}</p><button class="v3-btn-pri" onclick="__v3.nav('build-app')">See all apps</button></div>`;
          _currentModule = null; return;
        }
      }
      if (app?.txid) {
        main.innerHTML = `<div class="v3-mload">
          <div class="ml-ico">${_escHtml(app.icon || '📦')}</div>
          <div class="ml-name">${_escHtml(app.name || appId)}</div>
          <div class="ml-bar"><i></i></div>
          <div class="ml-sub">fetching app from blockchain…</div>
        </div>`;
        let loadError = null;
        try {
          const { code, mainTxid, mainChunks, permissions, price, name, icon, about } = await _fetchAppCode(app.txid, appId);
          if (seq !== _mountSeq) return;               // the person has gone to another page meanwhile
          // docs/optimization-plan.md § 2.1 — ALL third-party apps run inside a
          // sandbox="allow-scripts" iframe with NO allow-same-origin, so the
          // browser itself (not our JS) guarantees the app's code cannot read
          // sessionStorage/localStorage/cookies of this real page (opaque origin)
          // — that's where bc_v3_wif lives. Applies the same way whether the
          // app fit in one CD| TX (mainTxid) or was chunked (mainChunks,
          // >90KB) — app size must never be a reason to fall back to an
          // unsandboxed path. The old direct <script> injection path
          // ("legacy") was removed 2026-07-04; there is deliberately NO
          // opt-out — sandboxMode in stored app records is ignored (records
          // live in localStorage and are not a trust boundary).
          const displayTag = mainTxid ? _escHtml(mainTxid.slice(0, 12)) + '…' : `${(mainChunks||[]).length} chunks`;
          const permsTag = permissions.size ? ` May use: ${[...permissions].join(', ')}.` : '';
          main.innerHTML = `<div class="v3-app">
            <div id="v3-app-security-banner" class="v3-app-line">
              <span>🔒</span>
              <span class="v3-app-say" onclick="this.classList.toggle('all')">Made by its author, not by this site. It cannot see your wallet key; it can use the internet.${_escHtml(permsTag)}</span>
              ${guest ? '<button data-install title="Put it in your menu on the left" style="flex-shrink:0;background:transparent;color:inherit;border:1px solid #16c78466;border-radius:6px;padding:6px 10px;font-size:12px;cursor:pointer">Install</button>' : `<span class="v3-app-tag" style="font-family:monospace;color:#16c78444">${displayTag}</span>`}
            </div>
            <div id="v3-mod-container" class="v3-mod-wrap" style="flex:1;min-height:0"></div>
            <div id="v3-app-drafts" data-app="${_escHtml(appId)}" hidden></div></div>`;
          _appDrafts();
          const box = _currentContainer = document.getElementById('v3-mod-container');
          _currentModule = null; // lives inside the iframe, not reachable from here
          if (guest) main.querySelector('[data-install]').onclick = async e => { // the app goes on as it is, only the menu gets it
            const b = e.currentTarget; b.disabled = true;
            await window.__v3.installApp({ id: appId, appId, txid: app.txid, name: app.name || appId, icon: app.icon || '📦', version: app.version || '', sandboxMode: 'iframe' }).then(() => { b.textContent = 'Installed'; }, () => { b.disabled = false; });
          };
          about.name ||= app.name || appId; about.icon ||= app.icon || '📦'; _appButtons(appId, code, permissions, about, price);
          await _openApp(box, { appId, mlTxid: app.txid, name: about.name, icon: about.icon, price, about }, () => { box.innerHTML = ''; _mountSandboxedApp(box, appId, mainTxid || app.txid, code, params, permissions, about); });
          // Taken off the store after a complaint (a person decides, scripts/apps-moderate.mjs): whoever has it still has it, and is told why.
          bc.data?.fetch?.('apps').then(s => {
            const why = Object.hasOwn(s?.hidden || {}, appId) && { rights: 'a complaint about somebody else’s rights', illegal: 'illegal content', fraud: 'deceiving people: do not pay it and do not type any keys into it' }[s.hidden[appId]];
            const bar = why && box.isConnected && document.getElementById('v3-app-security-banner'); if (!bar) return;
            bar.style.cssText += ';background:#3b0d0d;color:#ffb4a9'; bar.children[0].textContent = '⚠'; bar.children[1].textContent = 'This app was taken off the store for ' + why + '.';
          }).catch(() => {});
          return;
        } catch (e) { console.warn('App load error', appId, e); loadError = e?.message || String(e); }
        // No unsandboxed fallback here on purpose — see
        // docs/plans/third-party-dev-experience-plan.md § 2.2. Opening
        // /liquid_fast?tx=<ML> would run untrusted app code in the top realm
        // next to bc_v3_wif; that path was removed 2026-07-04 and must not
        // come back as a "just this once" escape hatch for load failures.
        main.innerHTML = `<div style="padding:32px;text-align:center">
          <div style="font-size:32px;margin-bottom:12px">${_escHtml(app.icon || '📦')}</div>
          <div style="font-weight:700;font-size:18px;margin-bottom:8px">${_escHtml(app.name)}</div>
          <div style="color:var(--c-red);font-size:13px;margin-bottom:16px">Failed to load app${loadError ? ': ' + _escHtml(loadError) : ''}</div>
          <button onclick="__v3.nav(${jsq('app-' + appId)})" style="background:var(--c-accent);color:#000;font-weight:700;border:none;border-radius:8px;padding:10px 22px;cursor:pointer">Retry</button>
          <div style="margin-top:12px"${guest ? ' hidden' : ''}><button onclick="__v3.uninstallApp(${jsq(appId)})" style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text3);border-radius:6px;padding:5px 12px;font-size:12px;cursor:pointer">Uninstall</button></div>
        </div>`;
        _currentModule = null;
        return;
      }
    }
    if (modName) {
      try {
        // Maps need Leaflet, which liquid_fast.html no longer loads on every page.
        if (modName === 'discover' || modName === 'post-need' || modName === 'rental' ||
            modName === 'mindmap' || modName === 'taskboard' || modName === 'social') {
          try { await window.__bcEnsureLeaflet?.(); } catch {}
        }
        // v3-discover and v3-post-need depend on v3-map-core
        if (modName === 'discover' || modName === 'post-need') {
          await _loadModule('map-core').catch(() => {});
        }
        // invoice.js draws bills; invoice-core.js IS the bill — the record
        // format, the integer-cent arithmetic and the payment rule, shared
        // byte-for-byte with Node (the tests and any future ledger require()
        // the same file). Loaded first so the module never renders against a
        // missing format.
        // Bonsai draws with the shared three.js module (window.__bcThree); it must exist before bonsaft.js runs.
        if (modName === 'bonsaft' || modName === 'ogtom' || modName === 'starling') {
          await _loadModule('three');
        }
        if (modName === 'invoice') {
          await _loadModule('invoice-core').catch(() => {});
        }
        // Solutions: the registry (solutions-catalog.js) decides what is ready
        // from the templates' own payment steps, so both load first.
        if (modName === 'solutions') {
          await _loadModule('solutions-catalog').catch(() => {});
          if (!window.BitClawMindmapTemplates) await _loadModule('mindmap-templates').catch(() => {});
        }
        // Micropayments (micropayments-1c-store-plan Ф1): pay-core.js holds the
        // price/record/finality rules, oracle-rabin.js checks the signed BSV/USD
        // quote. Both are plain shared files, loaded before the modules that
        // price in cents; without them bookstore falls back to sats-only.
        if (modName === 'bookstore' || modName === 'datamarket' || modName === 'rental' || modName === 'nft') {
          await _loadModule('pay-core').catch(() => {});
          await _loadModule('oracle-rabin').catch(() => {});
        }
        // dm-core.js IS the Data Market's record format (shared with the
        // paywall worker and the datamarket indexer through a byte-identical mirror).
        if (modName === 'datamarket') {
          await _loadModule('dm-core').catch(() => {});
        }
        // NFT Studio: the listing contract is Data Market's OrdLock (dm-core, bclic-tx); its own rules are shared with the indexer.
        if (modName === 'nft') {
          await Promise.all(['dm-core', 'bclic-tx', 'nft-core', 'nft-tx'].map(m => _loadModule(m).catch(() => {})));
        }
        // Rental: record rules and transactions are shared with Node; the map is Discover's.
        if (modName === 'rental') {
          await Promise.all(['map-core', 'rental-core', 'rental-tx'].map(m => _loadModule(m).catch(() => {})));
        }
        // Same split for the journal: ledger-core.js IS the projection (pure,
        // byte-identical in Node), ledger.js only collects movements and draws.
        // It also reads invoice addresses, so it needs the invoice format too.
        if (modName === 'ledger') {
          await _loadModule('ledger-core').catch(() => {});
          await _loadModule('invoice-core').catch(() => {});
        }
        // Payroll plans runs (payroll-core) and reads suppliers' bills, which
        // are the same IV| records the customer screen reads (invoice-core).
        if (modName === 'payroll') {
          await _loadModule('payroll-core').catch(() => {});
          await _loadModule('invoice-core').catch(() => {});
        }
        await _loadModule(modName);
        if (seq !== _mountSeq) return; // navigated away while loading
        const mod = window.BitClawV2Modules[modName.replace('-', '_')] ||
                    window.BitClawV2Modules[modName];
        if (mod && mod.mount) {
          main.innerHTML = '<div id="v3-mod-container" class="v3-mod-wrap"></div>';
          _currentContainer = document.getElementById('v3-mod-container');
          // Link-only customer screens run without the app's navigation — see
          // the .v3-guest block. Set here rather than in the module so the
          // chrome is right before the module paints, not a frame after.
          document.getElementById('v3')?.classList.toggle('v3-guest', page === 'pay' || page === 'claim');
          const _ctx = makeCtx(); _ctx.params = params;
          // Фаза B1/B4: lets one module (wf-invite.js) serve two distinct
          // pages ('wf-invite' link-only screen vs 'wf-mine' browsable "My
          // Processes" tab) without guessing from params shape.
          _ctx.page = page;
          mod.mount(_currentContainer, _ctx);
          _currentModule = mod;
          // Pro mode: inject "View Source" button
          if (State.get('mode') === 'pro') _injectProBadge(modName, mod);
          return;
        }
      } catch (e) {
        console.error('Mount error', page, e);
        if (seq !== _mountSeq) return;
      }
    }

    // Fallback views
    main.innerHTML = _fallbackView(page);
    _currentModule = null;
  }

  /* ── CSS ───────────────────────────────────────────────────────────────── */
  const CSS = `
    #v3{position:fixed;inset:0;z-index:9000;display:flex;flex-direction:column;background:#0d1117;color:#e6edf3;font-family:'Inter',system-ui,sans-serif;font-size:14px;
      --c-bg:#0d1117;--c-bg2:#161b22;--c-bg3:#21262d;--c-border:#1c2333;--c-border2:#30363d;
      --c-text:#e6edf3;--c-text2:#8b949e;--c-text3:#7d8590;
      --c-accent:#f7931a;--c-accent2:#e07b10;
      --c-green:#3fb950;--c-red:#f85149;--c-blue:#58a6ff;
      --sw:220px;
    }
    /* Header */
    #v3 .v3-hdr{display:flex;align-items:center;gap:10px;height:50px;padding:0 16px;background:var(--c-bg2);border-bottom:1px solid var(--c-border);flex-shrink:0}
    #v3 .v3-hdr-logo{display:flex;align-items:center;text-decoration:none;color:inherit;line-height:1}
    #v3 .v3-hdr-logo img{height:32px;width:auto;object-fit:contain;display:block}
    #v3 .v3-hdr-title{font-size:13px;color:var(--c-text2);margin-left:4px}
    #v3 .v3-hdr-space{flex:1}
    #v3 .v3-hdr-balance{font-size:12px;font-weight:700;color:var(--c-accent);display:none;white-space:nowrap;font-variant-numeric:tabular-nums}
    #v3 .v3-dot{width:7px;height:7px;border-radius:50%;background:var(--c-text3);flex-shrink:0}
    #v3 .v3-dot.on{background:var(--c-green)}
    #v3 .v3-modetoggle{display:flex;border:1px solid var(--c-border2);border-radius:6px;overflow:hidden}
    /* Task 2.2 (flows-beginner-clarity-plan-2026-08-23) - Flows carries its
       own detail-level control inside the step inspector (Simple / Advanced /
       Expert). Showing the shell's Simple / Pro pair above it put TWO scales on
       one screen, both starting with the word "Simple", with no relationship
       between them: a beginner could not tell whether Pro was needed to reach
       Expert, why the header still said Simple after choosing Expert, or which
       of the two the product meant. The shell scale keeps working everywhere
       else — bc_v3_mode is untouched, this hides only its switch on this one
       page, and the three module features that used to read it now read the
       authoring mode instead (Task 2.3). */
    #v3[data-page="flows"] .v3-modetoggle,
    #v3[data-page="mindmap"] .v3-modetoggle{display:none}
    #v3 .v3-modetoggle button{background:transparent;border:none;color:var(--c-text2);font-size:11px;padding:4px 10px;cursor:pointer;font-weight:500;transition:background .12s,color .12s}
    #v3 .v3-modetoggle button.on{background:var(--c-accent);color:#000}
    #v3 .v3-menu-btn{display:none;align-items:center;justify-content:center;background:transparent;border:none;color:var(--c-text2);cursor:pointer;padding:4px}
    #v3 .v3-menu-btn .v3-ic{width:22px;height:22px}
    /* ── Chat drawer (module-chat-bugreport-plan.md Ph3) ── */
    #v3 .v3-chat-btn{position:relative}
    #v3 .v3-chat-btn:hover{color:var(--c-text);border-color:var(--c-accent)}
    #v3 .v3-chat-btn.on{color:var(--c-accent);border-color:var(--c-accent)}
    #v3 .v3-chat-badge{position:absolute;top:-6px;right:-6px;background:#f85149;color:#fff;font-size:9px;font-weight:700;min-width:15px;height:15px;line-height:15px;border-radius:8px;padding:0 3px;text-align:center}
    #v3ch-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:9998;opacity:0;pointer-events:none;transition:opacity .16s}
    #v3ch-backdrop.on{opacity:1;pointer-events:auto}
    #v3ch{position:fixed;top:0;right:0;bottom:0;width:min(380px,92vw);background:var(--c-bg,#0d1117);border-left:1px solid var(--c-border,#30363d);z-index:9999;display:flex;flex-direction:column;transform:translateX(102%);transition:transform .18s ease;box-shadow:-8px 0 32px rgba(0,0,0,.4)}
    #v3ch.on{transform:translateX(0)}
    #v3ch .v3ch-hd{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--c-border,#30363d);flex-shrink:0}
    #v3ch .v3ch-title{font-weight:700;font-size:13px;color:var(--c-text,#e6edf3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #v3ch .v3ch-online{font-size:10px;color:#3fb950;flex-shrink:0}
    #v3ch .v3ch-x{margin-left:auto;background:transparent;border:none;color:var(--c-text2,#8b949e);font-size:18px;cursor:pointer;line-height:1}
    #v3ch .v3ch-tabs{display:flex;gap:2px;padding:6px 10px;border-bottom:1px solid var(--c-border,#30363d);flex-shrink:0}
    #v3ch .v3ch-tab{flex:1;background:transparent;border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);border-radius:6px;padding:5px;font-size:11px;cursor:pointer;font-family:inherit}
    #v3ch .v3ch-tab.on{background:var(--c-accent,#e3b341);color:#000;border-color:var(--c-accent,#e3b341);font-weight:700}
    #v3ch .v3ch-body{flex:1;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
    #v3ch .v3ch-empty{color:var(--c-text2,#8b949e);font-size:12px;text-align:center;margin:auto;opacity:.7;line-height:1.6}
    #v3ch .v3ch-msg{font-size:12px;line-height:1.4;border-radius:8px;padding:6px 9px;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);max-width:92%}
    #v3ch .v3ch-msg.mine{align-self:flex-end;background:rgba(227,179,65,.1);border-color:rgba(227,179,65,.3)}
    #v3ch .v3ch-msg.bug{border-left:3px solid #f85149}
    #v3ch .v3ch-meta{display:flex;align-items:center;gap:6px;margin-bottom:2px}
    #v3ch .v3ch-who{font-weight:700;font-size:10px;color:var(--c-accent,#e3b341);font-family:monospace}
    #v3ch .v3ch-time{font-size:9px;color:var(--c-text2,#8b949e)}
    #v3ch .v3ch-sev{font-size:8px;font-weight:700;padding:1px 5px;border-radius:4px;text-transform:uppercase}
    #v3ch .v3ch-sev.high{background:#f85149;color:#fff}#v3ch .v3ch-sev.med{background:#d29922;color:#000}#v3ch .v3ch-sev.low{background:#3fb950;color:#000}
    #v3ch .v3ch-text{color:var(--c-text,#e6edf3);word-wrap:break-word;white-space:pre-wrap}
    #v3ch .v3ch-reply{font-size:9px;color:var(--c-text2,#8b949e);border-left:2px solid var(--c-border2);padding-left:5px;margin-bottom:3px;opacity:.75}
    #v3ch .v3ch-acts{display:flex;gap:8px;margin-top:3px}
    #v3ch .v3ch-act{background:none;border:none;color:var(--c-text2,#8b949e);font-size:9px;cursor:pointer;padding:0}
    #v3ch .v3ch-act:hover{color:var(--c-accent,#e3b341)}
    #v3ch .v3ch-ft{border-top:1px solid var(--c-border,#30363d);padding:8px 10px;flex-shrink:0}
    #v3ch .v3ch-ft textarea,#v3ch .v3ch-ft input,#v3ch .v3ch-ft select{width:100%;background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:6px 8px;font-size:12px;font-family:inherit;box-sizing:border-box}
    #v3ch .v3ch-ft textarea{resize:none;min-height:38px}
    #v3ch .v3ch-row{display:flex;gap:6px;align-items:flex-end;margin-top:6px}
    #v3ch .v3ch-send{background:var(--c-accent,#e3b341);color:#000;border:none;border-radius:6px;padding:8px 14px;font-weight:700;font-size:12px;cursor:pointer;flex-shrink:0}
    #v3ch .v3ch-send:disabled{opacity:.4;cursor:not-allowed}
    #v3ch .v3ch-notice{font-size:11px;color:#d29922;background:rgba(210,153,34,.1);border:1px solid rgba(210,153,34,.3);border-radius:6px;padding:7px 9px;text-align:center}
    #v3ch .v3ch-replybar{font-size:10px;color:var(--c-text2,#8b949e);display:flex;align-items:center;gap:6px;margin-bottom:5px}
    #v3ch .v3ch-replybar button{background:none;border:none;color:#f85149;cursor:pointer;font-size:11px}
    /* Layout */
    #v3 .v3-body{display:flex;flex:1;overflow:hidden}
    /* Sidebar */
    #v3 .v3-sb{width:var(--sw);flex-shrink:0;background:var(--c-bg2);border-right:1px solid var(--c-border);display:flex;flex-direction:column;overflow-y:auto;overflow-x:hidden}
    #v3 .v3-sb-backdrop{display:none}
    #v3 .v3-sb-section{padding:6px 0 2px}
    #v3 .v3-sb-label{font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--c-text3);padding:4px 14px 2px}
    #v3 .v3-sb-item{display:flex;align-items:center;gap:9px;padding:7px 14px;cursor:pointer;color:var(--c-text2);font-size:13px;border:none;background:transparent;width:100%;text-align:left;transition:background .1s,color .1s}
    #v3 .v3-sb-item:hover{background:var(--c-bg3);color:var(--c-text)}
    #v3 .v3-sb-item.on{background:rgba(247,147,26,.12);color:var(--c-accent);font-weight:600}
    #v3 .v3-sb-item .ico{font-size:15px;width:18px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}
    #v3 .v3-sb-item .ico .v3-ic{width:17px;height:17px}
    #v3 .v3-sb-sublabel{font-size:9px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:var(--c-text3);opacity:.75;padding:8px 14px 2px}
    #v3 .v3-sb-item .bdg{margin-left:auto;background:var(--c-red);color:#fff;font-size:10px;border-radius:10px;padding:1px 6px;font-weight:700}
    #v3 .v3-sb-item .pro{margin-left:auto;font-size:9px;color:var(--c-text3);border:1px solid var(--c-border2);border-radius:3px;padding:1px 4px}
    /* Help is an <a> (static /help page), not a nav button — kill link styling
       and separate it from the app sections above. */
    #v3 a.v3-sb-item{text-decoration:none;box-sizing:border-box}
    /* Pinned 'Workspace' block — the platform's flagship surfaces. Bigger rows +
       an accent rail so they read as a different tier from the 30 app entries. */
    #v3 .v3-sb-pin{padding-top:8px;border-bottom:1px solid var(--c-border);padding-bottom:8px;margin-bottom:2px}
    #v3 .v3-sb-pin .v3-sb-item{padding:9px 14px;font-size:14px;font-weight:500;color:var(--c-text)}
    #v3 .v3-sb-pin .v3-sb-item .ico{font-size:17px}
    #v3 .v3-sb-pin .v3-sb-item .ico .v3-ic{width:19px;height:19px}
    #v3 .v3-sb-pin .v3-sb-item.on{box-shadow:inset 2px 0 0 var(--c-accent)}
    /* Collapsible 'Apps'/'Games'. Rows stay in the DOM (ids are queried elsewhere) —
       only the wrapper collapses, so _refreshTop7Sidebar/installed-apps keep working. */
    #v3 .v3-sb-labelbtn{display:flex;align-items:center;gap:6px;width:100%;background:transparent;border:none;
      font-family:inherit;cursor:pointer;text-align:left}
    #v3 .v3-sb-labelbtn:hover{color:var(--c-text2)}
    #v3 .v3-sb-labelbtn .chev{transition:transform .15s;display:inline-flex}
    #v3 .v3-sb-labelbtn .chev .v3-ic{width:12px;height:12px}
    #v3 .v3-sb-labelbtn .cnt{margin-left:auto;font-size:9px;opacity:.7}
    #v3 .v3-sb-coll .v3-sb-rows{overflow:hidden;transition:max-height .18s ease;max-height:2600px}
    #v3 .v3-sb-coll.closed .v3-sb-rows{max-height:0}
    #v3 .v3-sb-coll.closed .v3-sb-labelbtn .chev{transform:rotate(-90deg)}
    #v3 .v3-sb-help{border-top:1px solid var(--c-border);margin-top:6px;padding-top:6px}
    /* Status panel */
    /* Sidebar foot: the dock (Inbox / Outbox / Wallet) plus the log row, stuck to
       the bottom so they stay in view when "Apps & tools" is expanded and the
       list scrolls. The status rows are diagnostics and show in Pro only. */
    #v3 .v3-sb-foot{margin-top:auto;position:sticky;bottom:0;z-index:1;background:var(--c-bg2);border-top:1px solid var(--c-border)}
    #v3.bc-dock-float .v3-sb-foot{padding-bottom:var(--bc-dock-h,0px)}
    #v3 .v3-sb-dock{padding:6px 0 2px}
    #v3 .v3-sb-status{padding:6px 12px 10px;display:flex;flex-direction:column;gap:5px}
    #v3 .v3-sb-statrows{flex-direction:column;gap:5px;padding-bottom:4px}
    #v3 .v3-sb-logrow{display:flex;align-items:stretch;gap:6px}
    #v3 .v3-sb-tg .v3-ic{width:15px;height:15px;color:var(--c-text2)}
    #v3 .v3-sb-log{flex:1;min-width:0;white-space:nowrap;background:var(--c-bg2);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:6px;padding:6px 5px;font-size:11px;cursor:pointer;font-family:inherit;text-align:left;transition:color .12s,border-color .12s}
    #v3 .v3-sb-log:hover{color:var(--c-text);border-color:var(--c-accent)}
    #v3 .v3-sb-tg{display:flex;align-items:center;justify-content:center;width:32px;flex:0 0 auto;background:var(--c-bg2);border:1px solid var(--c-border2);border-radius:6px;color:#229ED9;text-decoration:none;transition:color .12s,border-color .12s}
    #v3 .v3-sb-tg:hover{color:#2AABEE;border-color:#2AABEE}
    #v3 .v3-sb-tg svg{width:16px;height:16px;display:block}
    #v3 .v3-sb-gh{color:var(--c-text2)}
    #v3 .v3-sb-gh:hover{color:var(--c-text);border-color:var(--c-text2)}
    #v3 .v3-srow{display:flex;justify-content:space-between;font-size:11px}
    #v3 .v3-sval{font-weight:600}
    #v3 .v3-sval.ok{color:var(--c-green)}
    #v3 .v3-sval.warn{color:var(--c-accent)}
    #v3 .v3-sval.off{color:var(--c-text3)}
    /* Main */
    #v3 .v3-main{flex:1;overflow-y:auto;overflow-x:hidden}
    #v3 .v3-main::-webkit-scrollbar{width:5px}
    #v3 .v3-main::-webkit-scrollbar-thumb{background:var(--c-border2);border-radius:3px}
    /* Loading */
    #v3 .v3-loading{display:flex;align-items:center;justify-content:center;height:200px}
    #v3 .v3-spin{width:24px;height:24px;border:2px solid var(--c-border2);border-top-color:var(--c-accent);border-radius:50%;animation:v2spin .7s linear infinite}
    /* Module loading screen — fades in after 120ms so instant mounts never flash it */
    #v3 .v3-mload{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:13px;height:55vh;min-height:220px;opacity:0;animation:v3mlIn .35s ease .12s forwards}
    #v3 .v3-mload .ml-ico{font-size:44px;line-height:1;animation:v3mlPulse 1.3s ease-in-out infinite;filter:drop-shadow(0 0 18px rgba(247,147,26,.25))}
    #v3 .v3-mload .ml-name{font-size:15px;font-weight:700;color:var(--c-text);letter-spacing:.01em}
    #v3 .v3-mload .ml-bar{width:190px;height:3px;border-radius:2px;background:var(--c-bg3);overflow:hidden}
    #v3 .v3-mload .ml-bar i{display:block;height:100%;width:45%;border-radius:2px;background:linear-gradient(90deg,transparent,var(--c-accent),transparent);animation:v3mlSlide 1.1s linear infinite}
    #v3 .v3-mload .ml-sub{font-size:11px;color:var(--c-text3);font-family:'JetBrains Mono',monospace;animation:v3mlBlink 1.6s ease-in-out infinite}
    @keyframes v3mlIn{to{opacity:1}}
    @keyframes v3mlPulse{0%,100%{transform:scale(1) translateY(0);opacity:.85}50%{transform:scale(1.14) translateY(-3px);opacity:1}}
    @keyframes v3mlSlide{from{transform:translateX(-190px)}to{transform:translateX(190px)}}
    @keyframes v3mlBlink{0%,100%{opacity:.55}50%{opacity:1}}
    @keyframes v2spin{to{transform:rotate(360deg)}}
    /* Mod wrap */
    #v3 .v3-mod-wrap{min-height:100%}
    #v3 .v3-app-line{display:flex;align-items:center;gap:8px;padding:6px 14px;background:#0f1a10;border-bottom:1px solid #16c78444;font-size:11px;color:#8fd6b4;flex-shrink:0}
    #v3 .v3-app-say{flex:1 1 0;min-width:0;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis} #v3 .v3-app-say.all{white-space:normal}
    #v3 .v3-app-full{position:fixed;inset:0;z-index:7900;background:var(--c-bg)} #v3 .v3-app-full .v3-app-line{padding-top:max(6px,env(safe-area-inset-top))} #v3 .v3-app-full [data-install],#v3 .v3-app-full .v3-app-tag{display:none}
    @media (max-width:640px){#v3 .v3-app:not(.v3-app-full) .v3-app-line{flex-wrap:wrap} #v3 .v3-app:not(.v3-app-full) .v3-app-say{flex-basis:calc(100% - 30px)} #v3 .v3-app-line{padding-left:10px;padding-right:10px} #v3 .v3-app-tag{display:none}}
    #v3 .v3-app{height:100%;display:flex;flex-direction:column} /* a sandboxed app: its frame takes all the height under the banner, not the 150px a frame has by itself */
    /* Pro-only items */
    #v3 .pro-only{display:none}
    #v3.pro .pro-only{display:flex}
    /* Home */
    #v3 .v3-section-title{font-size:12px;font-weight:600;color:var(--c-text2);margin-bottom:10px;text-transform:uppercase;letter-spacing:.04em}
    /* legacy card styles kept for compat */
    #v3 .v3-actions{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:20px}
    #v3 .v3-acard{background:var(--c-bg2);border:1px solid var(--c-border);border-radius:10px;padding:18px 16px;cursor:pointer;display:flex;flex-direction:column;gap:7px;text-align:left;color:inherit;transition:border-color .15s}
    #v3 .v3-acard:hover{border-color:var(--c-accent)}
    #v3 .v3-acard .ae{font-size:26px}
    #v3 .v3-acard .an{font-weight:700;font-size:14px}
    #v3 .v3-acard .ad{font-size:12px;color:var(--c-text2);line-height:1.4}
    #v3 .v3-acard .ab{margin-top:2px;display:inline-block;background:var(--c-accent);color:#000;font-size:11px;font-weight:700;border-radius:5px;padding:4px 11px;width:fit-content}
    #v3 .v3-widgets{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
    #v3 .v3-widget{background:var(--c-bg2);border:1px solid var(--c-border);border-radius:8px;padding:12px;cursor:pointer;transition:border-color .1s}
    #v3 .v3-widget:hover{border-color:var(--c-border2)}
    #v3 .v3-wlabel{font-size:11px;color:var(--c-text2);margin-bottom:3px}
    #v3 .v3-wval{font-size:20px;font-weight:700}
    #v3 .v3-wval.ok{color:var(--c-green)}
    #v3 .v3-wval.warn{color:var(--c-accent)}
    #v3 .v3-wsub{font-size:10px;color:var(--c-text3);margin-top:2px}
    /* Home: the catalogue */
    #v3 .v3-home-group{margin-bottom:18px}
    #v3 .v3-home-ghdr{font-size:11px;font-weight:700;color:var(--c-text2);text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px}
    #v3 .v3-home-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:7px}
    #v3 .v3-tile{background:var(--c-bg2);border:1px solid var(--c-border);border-radius:12px;padding:12px 4px 10px;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:5px;color:inherit;transition:border-color .15s,transform .1s;min-height:74px;justify-content:center;position:relative;font-family:inherit}
    #v3 .v3-tile:hover{border-color:var(--c-accent);transform:translateY(-1px);background:rgba(255,255,255,.03)}
    #v3 .v3-tile:active{transform:translateY(0)}
    /* Rounded backing plate: evens out emoji baseline/size drift across OSes and
       reads better than a bare glyph floating in the tile. */
    #v3 .v3-tile-em{font-size:22px;line-height:1;width:42px;height:42px;display:flex;align-items:center;justify-content:center;background:var(--c-bg3);border:1px solid var(--c-border);border-radius:12px;color:var(--c-text2);transition:color .15s}
    #v3 .v3-tile-em .v3-ic{width:21px;height:21px}
    #v3 .v3-tile:hover .v3-tile-em{color:var(--c-accent)}
    #v3 .v3-tile-nm{font-size:10px;font-weight:600;color:var(--c-text);text-align:center;line-height:1.25;word-break:break-word;padding:0 2px}
    #v3 .v3-tile-badge{position:absolute;top:6px;right:6px;font-size:9px;font-weight:700;background:var(--c-accent);color:#000;border-radius:8px;padding:1px 5px;line-height:1.4}
    @media(min-width:480px){
      #v3 .v3-tile-nm{font-size:11px}
    }
    @media(min-width:700px){
      #v3 .v3-home-tiles{grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:8px}
      #v3 .v3-tile{padding:14px 6px 12px;min-height:82px}
      #v3 .v3-tile-em{font-size:24px}
    }
    /* Recent activity (bc.txHistory slice) */
    #v3 .v3-home-act{background:var(--c-bg2);border:1px solid var(--c-border);border-radius:12px;padding:2px 14px}
    #v3 .v3-act-row{display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid var(--c-border);font-size:12px}
    #v3 .v3-act-row:last-child{border-bottom:none}
    /* Details panel */
    #v3 .v3-details{position:fixed;top:50px;right:0;bottom:var(--bc-dock-h,0px);width:340px;background:var(--c-bg2);border-left:1px solid var(--c-border);transform:translateX(100%);transition:transform .2s;overflow-y:auto;z-index:1600}
    #v3 .v3-details.open{transform:translateX(0)}
    #v3 .v3-det-header{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--c-border)}
    #v3 .v3-det-close{background:transparent;border:none;color:var(--c-text2);cursor:pointer;font-size:18px;margin-left:auto}
    #v3 .v3-det-body{padding:16px}
    /* ── Outbox Drawer ── */
    #v3 .v3-footer{position:relative;flex-shrink:0;background:var(--c-bg2);border-top:1px solid var(--c-border);overflow:hidden;height:0;transition:height .18s ease}
    #v3 .v3-footer.has-items{height:48px}
    #v3-app-drafts{display:flex;align-items:center;gap:8px;flex-shrink:0;padding:8px 14px;background:var(--c-bg2);border-top:1px solid var(--c-border);animation:v3-ad .25s ease-out}#v3-app-drafts[hidden]{display:none}@keyframes v3-ad{from{transform:translateY(100%)}}
    #v3-app-drafts .v3-ad-t{flex:1;min-width:0;line-height:1.35}#v3-app-drafts b,#v3-app-drafts small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#v3-app-drafts b{font-size:14px;font-weight:600}#v3-app-drafts small{font-size:12px;color:var(--c-text2)}
    #v3-app-drafts button{flex-shrink:0;min-height:40px;padding:0 16px;border-radius:8px;border:1px solid var(--c-border);background:none;color:var(--c-text);font:600 14px/1 inherit;font-family:inherit;cursor:pointer}#v3-app-drafts [data-send]{background:var(--c-accent);border-color:var(--c-accent);color:#000;min-width:104px}#v3-app-drafts button:disabled{opacity:.55;cursor:default}
    #v3 .v3-footer.expanded{height:var(--drawer-h,340px);transition:none}
    /* Drag handle — sits at very top of drawer */
    #v3 .v3-ft-handle{position:absolute;top:0;left:0;right:0;height:4px;cursor:ns-resize;z-index:2;background:transparent}
    #v3 .v3-ft-handle:hover{background:var(--c-accent)}
    /* Summary bar */
    #v3 .v3-ft-bar{display:flex;align-items:center;gap:10px;padding:0 14px;height:48px;cursor:pointer;flex-shrink:0;user-select:none}
    #v3 .v3-ft-label{font-size:12px;font-weight:600;color:var(--c-text);flex-shrink:0}
    #v3 .v3-ft-chips{display:flex;gap:6px;flex:1;overflow:hidden}
    #v3 .v3-ft-chip{font-size:11px;padding:2px 8px;border-radius:20px;border:1px solid var(--c-border2);color:var(--c-text2);white-space:nowrap;cursor:pointer;transition:border-color .1s,color .1s}
    #v3 .v3-ft-chip:hover{border-color:var(--c-accent);color:var(--c-accent)}
    #v3 .v3-ft-actions{display:flex;gap:6px;flex-shrink:0}
    #v3 .v3-ft-btn{background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 10px;font-size:11px;cursor:pointer;font-family:inherit;transition:all .1s}
    #v3 .v3-ft-btn:hover{border-color:var(--c-accent);color:var(--c-accent)}
    #v3 .v3-ft-btn.approve{background:rgba(63,185,80,.14);border-color:rgba(63,185,80,.4);color:#7ee787}
    #v3 .v3-ft-btn.approve:hover{background:rgba(63,185,80,.24)}
    #v3 .v3-ft-btn.broadcast{background:rgba(247,147,26,.16);border-color:rgba(247,147,26,.45);color:var(--c-accent)}
    #v3 .v3-ft-btn.broadcast:hover{background:rgba(247,147,26,.28)}
    #v3 .v3-ft-btn[disabled]{opacity:.5;cursor:default;pointer-events:none}
    /* Drawer tabs */
    #v3 .v3-ft-tabs{display:flex;gap:0;padding:6px 14px 0;border-bottom:1px solid var(--c-border);flex-shrink:0;background:var(--c-bg2)}
    #v3 .v3-ft-tab{background:transparent;border:none;border-bottom:2px solid transparent;color:var(--c-text3);font-size:11px;font-weight:600;padding:4px 10px 5px;cursor:pointer;font-family:inherit;transition:color .12s;white-space:nowrap}
    #v3 .v3-ft-tab:hover{color:var(--c-text2)}
    #v3 .v3-ft-tab.on{color:var(--c-accent);border-bottom-color:var(--c-accent)}
    #v3 .v3-ft-tab-cnt{font-size:10px;font-weight:700;background:var(--c-bg3);border-radius:8px;padding:0 5px;margin-left:4px;color:var(--c-text3)}
    #v3 .v3-ft-tab.on .v3-ft-tab-cnt{background:rgba(247,147,26,.2);color:var(--c-accent)}
    /* Card list inside expanded drawer */
    #v3 .v3-ft-tray{overflow-y:auto;height:calc(100% - 96px);padding:0 14px 14px;display:flex;flex-direction:column;gap:8px}
    #v3 .v3-ft-tray::-webkit-scrollbar{width:4px}
    #v3 .v3-ft-tray::-webkit-scrollbar-thumb{background:var(--c-border2);border-radius:2px}
    /* Full detail card */
    #v3 .v3-ftc{background:var(--c-bg3);border:1px solid var(--c-border2);border-radius:8px;overflow:hidden;flex-shrink:0}
    #v3 .v3-ftc.status-sent{border-color:rgba(63,185,80,.3)}
    #v3 .v3-ftc.status-failed{border-color:rgba(248,81,73,.3)}
    #v3 .v3-ftc.status-broadcasting{border-color:rgba(234,179,8,.4)}
    #v3 .v3-ftc.status-wait{border-color:rgba(59,130,246,.35)}
    #v3 .v3-ftc.status-blocked{border-color:rgba(100,116,139,.25);opacity:.7}
    #v3 .v3-ftc-head{display:flex;align-items:center;flex-wrap:wrap;gap:3px 7px;padding:7px 10px;cursor:pointer}
    #v3 .v3-ftc-ico{font-size:14px;flex-shrink:0;width:18px;text-align:center}
    /* Label gets priority: it claims ≥130px, so secondary badges/meta wrap to a
       second line instead of crushing it to a few clipped characters. */
    #v3 .v3-ftc-label{flex:1 1 55%;min-width:130px;font-size:12px;font-weight:600;color:var(--c-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #v3 .v3-ftc-status{font-size:9px;padding:1px 6px;border-radius:10px;border:1px solid currentColor;flex-shrink:0;margin-left:auto}
    #v3 .v3-ftc-meta{font-size:9px;color:var(--c-text3);flex-shrink:0;overflow:hidden;text-overflow:ellipsis;max-width:120px;white-space:nowrap}
    #v3 .v3-ftc-body{border-top:1px solid var(--c-border);padding:10px 12px;display:flex;flex-direction:column;gap:7px}
    #v3 .v3-ftc-row{display:flex;gap:8px;font-size:11px}
    #v3 .v3-ftc-key{color:var(--c-text3);flex-shrink:0;width:62px}
    #v3 .v3-ftc-val{color:var(--c-text2);word-break:break-all;font-family:'JetBrains Mono',monospace;font-size:10px}
    #v3 .v3-ftc-record{background:rgba(0,0,0,.25);border-radius:5px;padding:6px 8px;font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--c-text2);word-break:break-all;white-space:pre-wrap;max-height:80px;overflow-y:auto}
    #v3 .v3-ftc-anchors{display:flex;flex-wrap:wrap;gap:4px}
    #v3 .v3-ftc-anchor{font-size:10px;padding:1px 6px;border-radius:10px;background:rgba(88,166,255,.1);border:1px solid rgba(88,166,255,.25);color:#58a6ff}
    #v3 .v3-ftc-actions{display:flex;gap:6px;padding-top:2px}
    #v3 .v3-ftc-btn{border:none;border-radius:5px;padding:5px 12px;font-size:11px;font-weight:600;cursor:pointer;font-family:inherit;transition:opacity .1s}
    #v3 .v3-ftc-btn:hover{opacity:.85}
    #v3 .v3-ftc-btn.broadcast{background:var(--c-accent);color:#000}
    #v3 .v3-ftc-btn.approve{background:rgba(63,185,80,.2);color:#7ee787;border:1px solid rgba(63,185,80,.4)}
    #v3 .v3-ftc-btn.remove{background:transparent;color:var(--c-text3);border:1px solid var(--c-border2)}
    #v3 .v3-ftc-btn.remove:hover{color:var(--c-red);border-color:var(--c-red)}
    #v3 .v3-ftc-txid{font-size:10px;color:var(--c-green);font-family:monospace;word-break:break-all}
    #v3 .v3-ftc-err{font-size:10px;color:var(--c-red)}
    /* Fallback view */
    #v3 .v3-fallback{padding:32px 20px;color:var(--c-text2)}
    #v3 .v3-fallback h2{font-size:18px;color:var(--c-text);margin-bottom:8px}
    /* Embedded mode — iframe with ?v3_embed=1: hide sidebar + header */
    #v3.v3-embedded .v3-hdr{display:none!important}
    #v3.v3-embedded .v3-sb{display:none!important}
    #v3.v3-embedded .v3-sb-backdrop{display:none!important}
    #v3.v3-embedded .v3-body{overflow:auto}
    #v3.v3-embedded .v3-main{overflow:auto}
    /* Fullscreen mode */
    /* ── guest chrome ────────────────────────────────────────────────────
       A customer opening /pay/<txid> from an email has never seen this
       product and did not come to browse it. Showing them Smart Contracts,
       Task Board and Run Agent beside their bill is noise at best and, at
       worst, the reason they close the tab. The page keeps the brand (they
       should be able to tell who is asking them for money) and drops the
       navigation. Nothing is disabled — the logo still leads into the app. */
    #v3.v3-guest .v3-sb{display:none!important}
    #v3.v3-guest .v3-sb-backdrop{display:none!important}
    #v3.v3-guest .v3-menu-btn{display:none!important}
    #v3.v3-guest .v3-modetoggle{display:none!important}
    #v3.v3-guest .v3-biz-btn{display:none!important}
    #v3.v3-guest .v3-hdr-wallet{display:none!important}
    #v3.v3-guest .v3-chat-btn{display:none!important}
    #v3.v3-guest .v3-fs-btn{display:none!important}
    #v3.v3-guest #v3-hdr-qr{display:none!important}
    #v3.v3-guest #v3-hdr-profile{display:none!important}
    #v3.v3-guest .v3-acct{display:none!important}
    #v3.v3-guest .v3-hdr-connect{display:none!important}
    #v3.v3-guest .v3-more{display:none!important}
    #v3.v3-guest #v3-footer{display:none!important}
    #v3.v3-fs .v3-hdr{display:none!important}
    #v3.v3-fs .v3-sb{display:none!important}
    #v3.v3-fs .v3-sb-backdrop{display:none!important}
    #v3.v3-fs .v3-footer{display:none!important}
    #v3.v3-fs .v3-body{overflow:hidden}
    #v3.v3-fs .v3-main{height:100vh;overflow-y:auto}
    /* Fullscreen exit button (overlay) */
    #v3-fs-exit{display:none;position:fixed;top:10px;right:12px;z-index:9999;background:rgba(13,17,23,.85);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:7px;padding:5px 12px;font-size:12px;cursor:pointer;font-family:inherit;backdrop-filter:blur(4px);transition:opacity .15s,color .1s}
    #v3-fs-exit:hover{color:var(--c-text);border-color:var(--c-accent)}
    #v3.v3-fs #v3-fs-exit{display:flex;align-items:center;gap:6px}
    /* Pro-mode inline tooling (soul / source / module label). These used to be
     * INLINE styles, which is why the 390px header fix of dd6d5e0 held in
     * Simple mode and broke the moment anyone switched to Pro: an inline style
     * cannot be reached by a media query, the same trap that commit hit with
     * the toast wrapper. Moved here so the @media block below can shrink them. */
    #v3 #v3-pro-inline{align-items:center;gap:6px;min-width:0;flex-wrap:wrap;padding:8px 10px 4px;border-top:1px solid var(--c-border);margin-top:4px}
    #v3 .v3-pro-ibtn{background:rgba(124,58,237,.15);border:1px solid rgba(167,139,250,.35);color:#a78bfa;border-radius:4px;padding:3px 7px;font-size:11px;cursor:pointer;font-family:inherit;flex:0 0 auto}
    #v3 #v3-pro-mod-label{font-size:10px;color:rgba(167,139,250,.7);font-family:monospace;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex-basis:100%}
    /* An app or a game on a big screen: the panel waits behind the menu button, see _setWide */
    #v3 .v3-sb-keep{display:none}
    @media(min-width:769px){
      #v3.v3-app-page .v3-sb-keep{display:block;flex:none;margin:8px 10px 2px;padding:7px 10px;border:1px solid var(--c-border2);border-radius:6px;background:transparent;color:var(--c-text2);font:inherit;font-size:12px;cursor:pointer}
      #v3.v3-app-page .v3-sb-keep:hover{color:var(--c-text);border-color:var(--c-accent)}
      #v3.v3-wide .v3-hdr{position:relative;z-index:1700}
      #v3.v3-wide .v3-menu-btn{display:flex}
      #v3.v3-wide .v3-sb{position:fixed;top:50px;left:0;bottom:0;z-index:2100;visibility:hidden;transform:translateX(-100%);transition:transform .2s,visibility .2s;box-shadow:0 12px 40px rgba(0,0,0,.45)}
      #v3.v3-wide .v3-sb.open{transform:translateX(0);visibility:visible}
      #v3.v3-wide .v3-sb-backdrop{display:block;position:fixed;inset:50px 0 0 0;background:rgba(0,0,0,.4);opacity:0;pointer-events:none;transition:opacity .2s;z-index:2050}
      #v3.v3-wide .v3-sb-backdrop.open{opacity:1;pointer-events:auto}
    }
    /* Mobile */
    @media(max-width:768px){
      #v3 .v3-hdr{position:relative;z-index:1700}
      #v3 .v3-sb{position:fixed;top:50px;left:0;bottom:0;z-index:2100;transform:translateX(-100%);transition:transform .2s;box-shadow:0 12px 40px rgba(0,0,0,.45)}
      #v3 .v3-sb.open{transform:translateX(0)}
      #v3 .v3-sb-backdrop{display:block;position:fixed;inset:50px 0 0 0;background:rgba(0,0,0,.48);backdrop-filter:blur(1px);opacity:0;pointer-events:none;transition:opacity .2s;z-index:2050}
      #v3 .v3-sb-backdrop.open{opacity:1;pointer-events:auto}
      #v3 .v3-menu-btn{display:flex}
      #v3 .v3-actions{grid-template-columns:1fr 1fr}
      #v3 .v3-widgets{grid-template-columns:1fr 1fr}
      /* --bc-dock-h is published by the MCP dock (liquid_fast.html); 0px when
         it is not mounted. At width:100% this sheet used to cover the dock
         ENTIRELY on a phone — and the assistant is what opens contract cards
         in here, so the panel that opened the card vanished behind it. */
      #v3 .v3-details{width:100%;z-index:2200;bottom:var(--bc-dock-h,0px)}
    }
    /* ── Floating outbox FAB (mobile) ─────────────────────────────────────── */
    #v3 .v3-fab{position:fixed;z-index:2400;width:48px;height:48px;border-radius:50%;
      border:1px solid rgba(247,147,26,.5);background:rgba(22,27,34,.55);color:var(--c-accent);
      backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);
      display:none;align-items:center;justify-content:center;cursor:grab;
      box-shadow:0 4px 16px rgba(0,0,0,.4);opacity:.78;transition:opacity .15s,transform .12s;
      touch-action:none;font-family:inherit;padding:0}
    #v3 .v3-fab:active{cursor:grabbing;transform:scale(.94)}
    #v3 .v3-fab.dragging{opacity:1;transition:none}
    #v3 .v3-fab .v3-fab-ico{font-size:20px;line-height:1;pointer-events:none}
    #v3 .v3-fab .v3-fab-badge{position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;
      border-radius:9px;background:var(--c-accent);color:#000;font-size:10px;font-weight:700;
      display:flex;align-items:center;justify-content:center;padding:0 5px;border:2px solid var(--c-bg);
      pointer-events:none}
    /* "Unread" — pulsing ring + full opacity */
    #v3 .v3-fab.unread{opacity:1;border-color:var(--c-accent);animation:v3fabPulse 1.6s ease-out infinite}
    @keyframes v3fabPulse{0%{box-shadow:0 0 0 0 rgba(247,147,26,.5),0 4px 16px rgba(0,0,0,.4)}
      70%{box-shadow:0 0 0 10px rgba(247,147,26,0),0 4px 16px rgba(0,0,0,.4)}
      100%{box-shadow:0 0 0 0 rgba(247,147,26,0),0 4px 16px rgba(0,0,0,.4)}}
    #v3 .v3-fab-pop{position:fixed;z-index:2401;width:min(280px,calc(100vw - 24px));
      background:var(--c-bg2);border:1px solid var(--c-border2);border-radius:12px;
      box-shadow:0 10px 34px rgba(0,0,0,.6);overflow:hidden;font-family:inherit}
    #v3 .v3-fab-pop-head{display:flex;align-items:center;justify-content:space-between;
      padding:10px 12px;border-bottom:1px solid var(--c-border);font-size:13px;font-weight:600;color:var(--c-text)}
    #v3 .v3-fab-pop-x{background:none;border:none;color:var(--c-text3);font-size:14px;cursor:pointer;padding:2px 6px}
    #v3 .v3-fab-pop-list{max-height:40vh;overflow-y:auto;padding:6px}
    #v3 .v3-fab-pop-row{display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:7px;font-size:12px;color:var(--c-text2)}
    #v3 .v3-fab-pop-row+.v3-fab-pop-row{border-top:1px solid var(--c-border)}
    #v3 .v3-fab-pop-row .st{width:7px;height:7px;border-radius:50%;flex-shrink:0}
    #v3 .v3-fab-pop-row .lb{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #v3 .v3-fab-pop-row .src{font-size:9px;color:var(--c-text3);flex-shrink:0}
    #v3 .v3-fab-pop-empty{padding:16px;text-align:center;color:var(--c-text3);font-size:12px}
    #v3 .v3-fab-pop-actions{display:flex;gap:6px;padding:8px 10px;border-top:1px solid var(--c-border)}
    #v3 .v3-fab-pop-btn{flex:1;border:1px solid var(--c-border2);background:var(--c-bg3);color:var(--c-text2);
      border-radius:7px;padding:8px;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit}
    #v3 .v3-fab-pop-btn.send{background:rgba(247,147,26,.16);border-color:rgba(247,147,26,.45);color:var(--c-accent)}
    #v3 .v3-fab-pop-btn[disabled]{opacity:.5;pointer-events:none}
    /* ── H3.4 (round-2 plan) — floating "back to process" chip, shell-level ── */
    #v3 .v3-backchip{position:fixed;left:50%;transform:translateX(-50%);top:8px;z-index:2405;
      display:none;align-items:center;gap:6px;max-width:min(320px,calc(100vw - 24px));
      background:rgba(22,27,34,.9);border:1px solid rgba(247,147,26,.5);color:var(--c-text);
      border-radius:999px;padding:6px 14px 6px 12px;font-size:12px;font-weight:600;cursor:pointer;
      backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);box-shadow:0 6px 20px rgba(0,0,0,.4);
      font-family:inherit}
    #v3 .v3-backchip:hover{border-color:var(--c-accent)}
    #v3 .v3-backchip .arrow{color:var(--c-accent);flex-shrink:0}
    #v3 .v3-backchip .lbl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #v3 .v3-backchip .x{margin-left:2px;color:var(--c-text3);font-size:11px;flex-shrink:0;padding:2px 4px}
    /* ── Chrome redesign 2026-11-13 ───────────────────────────────────────────
       Header: one account block instead of three separate things (profile
       chip, "Not connected" text, balance). People clicked the profile chip
       expecting to log in — it was the only account-looking control up there,
       and the real entry point was a button inside the home page. Without a
       wallet the block IS the entry point (Connect wallet, the one accent in
       the header); with one it shows balance + profile and opens a menu.
       Everything set once and forgotten (Simple/Pro, business mode,
       fullscreen, network) lives behind the "more" button. */
    #v3 .v3-ic{width:18px;height:18px;display:block;flex-shrink:0}
    #v3 .v3-hbtn{width:34px;height:32px;padding:0;display:inline-flex;align-items:center;justify-content:center;background:transparent;border:1px solid var(--c-border2);border-radius:8px;color:var(--c-text2);cursor:pointer;font-family:inherit;transition:color .12s,border-color .12s}
    #v3 .v3-hbtn:hover{color:var(--c-text);border-color:var(--c-accent)}
    #v3 .v3-hbtn[aria-expanded="true"]{color:var(--c-accent);border-color:var(--c-accent)}
    #v3 .v3-hdr-connect{height:32px;padding:0 14px;display:inline-flex;align-items:center;gap:7px;background:transparent;color:var(--c-accent);border:1px solid var(--c-accent);border-radius:8px;font-size:13px;font-weight:700;font-family:inherit;cursor:pointer;white-space:nowrap;transition:background .12s,color .12s}
    #v3 .v3-hdr-connect:hover{background:var(--c-accent);color:#000}
    #v3 .v3-hdr-connect .v3-ic{width:16px;height:16px}
    #v3 .v3-acct,#v3 .v3-more{position:relative;display:flex}
    #v3 .v3-acct-chip{height:32px;padding:0 9px 0 11px;display:inline-flex;align-items:center;gap:8px;background:var(--c-bg3);border:1px solid var(--c-border2);border-radius:8px;color:var(--c-text);font-size:12px;font-family:inherit;cursor:pointer;max-width:280px;transition:border-color .12s}
    #v3 .v3-acct-chip:hover,#v3 .v3-acct-chip[aria-expanded="true"]{border-color:var(--c-accent)}
    #v3 .v3-acct-chip #v3-hdr-profile{color:var(--c-text2);max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-left:1px solid var(--c-border2);padding-left:8px}
    #v3 .v3-acct-chip #v3-hdr-profile:empty{display:none}
    #v3 .v3-acct-chip .v3-ic{width:13px;height:13px;color:var(--c-text3)}
    #v3 .v3-pop{position:absolute;top:calc(100% + 8px);right:0;z-index:2300;width:268px;box-sizing:border-box;padding:6px;display:flex;flex-direction:column;gap:1px;background:var(--c-bg2);border:1px solid var(--c-border2);border-radius:12px;box-shadow:0 14px 40px rgba(0,0,0,.55)}
    #v3 .v3-pop[hidden]{display:none}
    #v3 .v3-pop-head{padding:8px 10px 10px;border-bottom:1px solid var(--c-border);margin-bottom:4px;min-width:0}
    #v3 .v3-acct-name{font-size:13px;font-weight:700;color:var(--c-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #v3 .v3-acct-addr{display:inline-flex;align-items:center;gap:6px;margin-top:3px;padding:0;background:none;border:none;color:var(--c-text2);font-family:'JetBrains Mono',monospace;font-size:11px;cursor:pointer}
    #v3 .v3-acct-addr:hover{color:var(--c-accent)}
    #v3 .v3-acct-addr .v3-ic{width:12px;height:12px}
    #v3 .v3-pop-item{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:8px 10px;background:transparent;border:none;border-radius:8px;color:var(--c-text);font-size:13px;font-family:inherit;text-align:left;text-decoration:none;cursor:pointer}
    #v3 .v3-pop-item:hover{background:var(--c-bg3)}
    #v3 .v3-pop-item .v3-ic{width:16px;height:16px;color:var(--c-text2)}
    #v3 .v3-pop-item .r{margin-left:auto;font-size:11px;color:var(--c-text3);max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #v3 .v3-pop-item kbd{margin-left:auto;font-size:10px;font-family:inherit;color:var(--c-text3);background:var(--c-bg3);border:1px solid var(--c-border2);border-radius:4px;padding:1px 6px}
    #v3 .v3-pop-item.danger{color:var(--c-red)}
    #v3 .v3-pop-item.danger .v3-ic{color:var(--c-red)}
    #v3 .v3-pop-sep{height:1px;background:var(--c-border);margin:4px 0}
    #v3 .v3-pop-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 10px;font-size:13px;color:var(--c-text)}
    #v3[data-page="flows"] .v3-mode-row,
    #v3[data-page="mindmap"] .v3-mode-row{display:none}
    #v3 .v3-switch{margin-left:auto;flex-shrink:0;width:28px;height:16px;border-radius:9px;background:var(--c-border2);position:relative;transition:background .12s}
    #v3 .v3-switch::after{content:'';position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#fff;transition:transform .12s}
    #v3 .v3-biz-btn.on .v3-switch{background:var(--c-accent)}
    #v3 .v3-biz-btn.on .v3-switch::after{transform:translateX(12px)}
    #v3 .v3-btn-pri{display:inline-flex;align-items:center;gap:8px;background:var(--c-accent);color:#000;border:none;border-radius:10px;padding:11px 20px;font-size:14px;font-weight:700;font-family:inherit;cursor:pointer;transition:background .12s}
    #v3 .v3-btn-pri:hover{background:var(--c-accent2)}
    /* Home: what a person can own here comes first (hs-*), then everything else. The green, blue and orange blocks carry colours of their own.
       --hx is the side margin of every block, so that their texts stand on one line on any width. */
    #v3 .v3-home{--hx:max(40px,calc((100vw - var(--sw) - 1360px)/2));--hy:64px;line-height:1.5}
    #v3 .v3-home *{box-sizing:border-box}
    #v3 .v3-home h1,#v3 .v3-home h2,#v3 .v3-home p{margin:0}
    #v3 .v3-home a{color:inherit;text-decoration:none}
    #v3 .v3-home a:focus-visible,#v3 .v3-home button:focus-visible,#v3 .v3-home summary:focus-visible{outline:3px solid #fff;outline-offset:2px}
    #v3 .hs-pic{display:block;width:100%;height:100%;object-fit:cover;background:#10161f}
    #v3 .hs-sec{padding:var(--hy) var(--hx) 0}
    #v3 .hs-top{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px 24px;margin-bottom:22px}
    #v3 .hs-top>div{flex:1 1 320px}
    #v3 .hs-top h1,#v3 .hs-top h2{font-size:30px;line-height:1.12;font-weight:800;letter-spacing:-.015em}
    #v3 .hs-top p{margin-top:8px;max-width:620px;font-size:16px;color:#9aa4ae;text-wrap:pretty}
    #v3 .v3-home a.hs-more{display:inline-flex;align-items:center;gap:6px;min-height:44px;font-size:15px;font-weight:600;color:var(--c-accent)}
    #v3 .hs-more:hover{text-decoration:underline;text-underline-offset:4px}
    #v3 .hs-more .v3-ic{width:16px;height:16px}
    #v3 .hs-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 22px;border:1px solid transparent;border-radius:10px;font-size:16px;font-weight:700;cursor:pointer;font-family:inherit;transition:filter .12s,background .12s}
    #v3 .hs-btn:hover{filter:brightness(1.1)}
    #v3 .v3-home .hs-btn.pri{background:var(--c-accent);color:#000}
    #v3 .v3-home .hs-btn.ink{background:#17110a;color:#fff}
    #v3 .v3-home .hs-btn.line{background:transparent;border-color:var(--c-accent);color:var(--c-accent)}
    /* the film */
    #v3 .hs-film{display:grid;grid-template-columns:minmax(0,11fr) minmax(0,19fr);background:#14331f;color:#fff}
    #v3 .hs-film-t{display:flex;flex-direction:column;justify-content:center;padding:40px 36px 40px var(--hx)}
    #v3 .hs-film h1,#v3 .hs-film h2{font-size:56px;line-height:1.02;font-weight:800;letter-spacing:-.03em}
    #v3 .hs-film p{font-size:17px;color:#cfe0d2;text-wrap:pretty}
    #v3 .hs-film h1+p,#v3 .hs-film h2+p{margin:16px 0 24px}
    #v3 .hs-film .hs-note{margin-top:28px;padding-top:18px;border-top:1px solid #3a5c45;font-size:14px}
    #v3 .hs-film .hs-note b{color:#fff}
    #v3 .hs-cta{display:flex;flex-wrap:wrap;gap:10px}
    #v3 .v3-home .hs-film .hs-btn.line{border-color:#8fb39a;color:#fff}
    #v3 .hs-film-p{display:flex;flex-direction:column;min-width:0}
    #v3 .v3-home a.hs-still{position:relative;display:block;flex:1 1 auto;min-height:clamp(420px,36vw,760px);overflow:hidden}
    #v3 .hs-still .hs-pic{position:absolute;inset:0;object-position:50% 40%}
    #v3 .hs-tag{position:absolute;left:16px;bottom:16px;padding:7px 12px;border-radius:8px;background:rgba(12,26,17,.86);font-size:14px;line-height:1.3}
    #v3 .hs-strip{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;padding:8px 8px 8px 0}
    #v3 .hs-strip>*{aspect-ratio:16/9;border-radius:6px}
    #v3 .v3-home a.hs-add{display:flex;align-items:center;justify-content:center;gap:6px;border:1.5px dashed #8fb39a;color:#fff;font-size:14px;font-weight:600;transition:background .12s}
    #v3 .hs-add:hover{background:#1d4429}
    #v3 .hs-add svg,#v3 .hs-make svg{width:16px;height:16px;flex:none}
    #v3 .hs-film.own{grid-template-columns:minmax(0,420px) minmax(0,1fr);margin:0 var(--hx);border-radius:16px;overflow:hidden}
    #v3 .hs-film.own .hs-film-t{padding:32px}
    #v3 .hs-film.own h2{font-size:38px;line-height:1.05}
    #v3 .hs-film.own p{font-size:16px}
    #v3 .v3-home .hs-film.own a.hs-still{min-height:340px}
    /* apps */
    #v3 .hs-apps{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
    #v3 .hs-four{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
    #v3 .v3-home a.hs-app{position:relative;display:block;overflow:hidden;aspect-ratio:16/10;border-radius:12px;background:#000;color:#fff}
    #v3 .v3-home a.hs-app.big{aspect-ratio:auto;min-height:340px}
    #v3 .hs-app .hs-pic{position:absolute;inset:0;transition:filter .15s}
    #v3 .hs-app:hover .hs-pic,#v3 .hs-pet:hover .hs-pic{filter:brightness(1.12)}
    #v3 .hs-app>span{position:absolute;left:0;right:0;bottom:0;padding:30px 14px 11px;background:linear-gradient(to top,rgba(0,0,0,.85),rgba(0,0,0,.58) 58%,rgba(0,0,0,0))}
    #v3 .hs-app b{display:block;font-size:17px;line-height:1.2}
    #v3 .hs-app small{display:block;margin-top:3px;font-size:13px;line-height:1.35;color:#e3e6ea}
    #v3 .hs-app.big>span{padding:56px 20px 18px}
    #v3 .hs-app.big b{font-size:26px}
    #v3 .hs-app.big small{font-size:15px}
    /* living NFTs */
    #v3 .hs-live{margin-top:var(--hy);padding:56px var(--hx);background:#0b1d30}
    #v3 .hs-pets{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:24px 20px}
    #v3 .v3-home a.hs-pet{display:flex;flex-direction:column;gap:14px}
    #v3 .hs-pet>.hs-pic,#v3 .hs-pet>.hs-six{aspect-ratio:1;height:auto;border-radius:12px;transition:filter .15s}
    #v3 .hs-six{display:flex;align-items:flex-end;justify-content:center;overflow:hidden;background:linear-gradient(to bottom,#8fd0f2 0 62%,#7cc36a 62% 100%)}
    #v3 .hs-six .hs-pic{width:92%;height:auto;aspect-ratio:1;object-fit:contain;background:none}
    #v3 .hs-pet b{display:block;font-size:19px;line-height:1.2}
    #v3 .hs-pet span span{display:block;margin-top:4px;font-size:15px;line-height:1.45;color:#b4c0cc;text-wrap:pretty}
    #v3 .hs-pet em{display:block;margin-top:8px;font-size:15px;line-height:1.35;font-style:normal;font-weight:600;color:var(--c-accent)}
    /* make your own */
    #v3 .hs-make{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:48px;align-items:center;padding:56px var(--hx);background:#f7931a;color:#17110a}
    #v3 .hs-make h2{font-size:42px;line-height:1.06;font-weight:800;letter-spacing:-.02em;text-wrap:balance}
    #v3 .hs-make h2+p{margin:14px 0 22px;max-width:440px;font-size:17px;text-wrap:pretty}
    #v3 .v3-home a.hs-six-pics{display:block}
    #v3 .hs-six-pics>span{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
    #v3 .hs-six-pics .hs-pic{aspect-ratio:1;height:auto;border-radius:10px;background:#c9761a}
    #v3 .hs-six-pics p{margin-top:12px;font-size:14px;text-decoration:underline;text-underline-offset:3px}
    /* what gets done here, and the rest */
    #v3 .v3-home-ws{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
    #v3 .v3-home a.v3-wscard{display:flex;flex-direction:column;gap:14px;padding:20px;border:1px solid var(--c-border2);border-radius:12px;background:var(--c-bg2);transition:border-color .15s,background .15s}
    #v3 .v3-wscard:hover{border-color:var(--c-accent);background:#1b2230}
    #v3 .v3-wscard .we{color:var(--c-accent);line-height:0}
    #v3 .v3-wscard .we .v3-ic{width:26px;height:26px}
    #v3 .v3-wscard .wn{display:block;font-size:17px;line-height:1.25;font-weight:700}
    #v3 .v3-wscard .wd{display:block;margin-top:5px;font-size:14px;color:#9aa4ae}
    #v3 .hs-minis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 32px}
    #v3 .v3-home a.hs-mini{display:flex;align-items:center;gap:14px;min-height:64px;padding:10px 4px;border-top:1px solid var(--c-border2);transition:background .12s}
    #v3 .hs-mini:hover{background:var(--c-bg2)}
    #v3 .hs-mini>.v3-ic{width:22px;height:22px;flex:none;color:#9aa4ae}
    #v3 .hs-mini b{display:block;font-size:15px}
    #v3 .hs-mini small{display:block;font-size:13px;line-height:1.4;color:#9aa4ae}
    #v3 .hs-start{padding:32px;border-radius:16px;background:var(--c-bg2)}
    #v3 .hs-start ol{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px 28px;margin:0;padding:0;list-style:none}
    #v3 .hs-start li{font-size:14px;color:#9aa4ae}
    #v3 .hs-start li b{display:block;margin-bottom:4px;font-size:16px;color:var(--c-text)}
    /* with a wallet */
    #v3 .v3-dash{display:flex;flex-wrap:wrap;align-items:center;gap:20px 48px;margin:32px var(--hx) 0;padding:22px 26px;border-radius:16px;background:var(--c-bg2)}
    #v3 .v3-dash h1{font-size:14px;font-weight:500;color:#9aa4ae}
    #v3 .v3-dbal{font-size:30px;line-height:1.15;font-weight:800;font-variant-numeric:tabular-nums}
    #v3 .v3-dusd{font-size:13px;color:#9aa4ae;min-height:18px}
    #v3 .v3-dact{display:flex;flex-wrap:wrap;gap:8px}
    #v3 .v3-dbtn{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 16px;border:1px solid var(--c-border2);border-radius:10px;background:transparent;color:var(--c-text);font:600 14px/1 inherit;font-family:inherit;cursor:pointer;transition:border-color .12s}
    #v3 .v3-dbtn:hover{border-color:var(--c-accent)}
    #v3 .v3-dbtn .v3-ic{width:17px;height:17px}
    #v3 .v3-dstats{display:flex;flex:1 1 360px;gap:8px}
    #v3 .v3-dstat{flex:1 1 0;min-width:0;min-height:56px;padding:6px 10px;border:0;border-radius:10px;background:transparent;color:inherit;font-family:inherit;text-align:left;cursor:pointer;transition:background .12s}
    #v3 .v3-dstat:hover{background:var(--c-bg3)}
    #v3 .v3-dstat .v{display:block;font-size:26px;line-height:1.1;font-weight:700;font-variant-numeric:tabular-nums}
    #v3 .v3-dstat.hot .v{color:var(--c-accent)}
    #v3 .v3-dstat .l{display:block;font-size:13px;line-height:1.35;color:#9aa4ae}
    #v3 .hs-mine{padding:40px var(--hx) 0}
    #v3 .hs-mine .hs-top{align-items:center;flex-wrap:nowrap;margin-bottom:16px}
    #v3 .hs-mine .hs-top>div{flex:1 1 auto}
    #v3 .hs-mine>.hs-row{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:16px}
    #v3 .v3-home a.hs-own{display:block;min-width:0}
    #v3 .hs-own .nf-img,#v3 .hs-own .nf-ph,#v3 .hs-wait{display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:1;object-fit:cover;border-radius:12px;background:var(--c-bg2);font-size:34px}
    #v3 .hs-own .nf-pet{object-fit:contain}
    #v3 .hs-own b{display:block;margin-top:8px;font-size:14px;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #v3 .hs-own small{display:block;font-size:13px;color:#9aa4ae;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #v3 .v3-home a.hs-new{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;aspect-ratio:1;border:1px dashed #4a5563;border-radius:12px;font-size:15px;font-weight:600}
    #v3 .hs-new:hover{background:var(--c-bg2)}
    #v3 .hs-new svg{width:26px;height:26px;color:var(--c-accent)}
    #v3 .hs-cont{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:20px var(--hx) 0;font-size:14px;color:#9aa4ae}
    #v3 .v3-home .hs-cont a{display:inline-flex;align-items:center;gap:8px;min-height:40px;padding:0 14px;border:1px solid var(--c-border2);border-radius:20px;color:var(--c-text);font-weight:600;transition:border-color .12s}
    #v3 .hs-cont a:hover{border-color:var(--c-accent)}
    #v3 .hs-cont .v3-ic{width:16px;height:16px;color:#9aa4ae}
    #v3 .hs-dash-gap{height:40px}
    #v3 .v3-home-all{margin-top:28px;border-top:1px solid var(--c-border2);padding-top:6px}
    #v3 .v3-home-all>summary{list-style:none;display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 4px;font-size:15px;font-weight:700;color:var(--c-text);cursor:pointer;user-select:none}
    #v3 .v3-home-all>summary::-webkit-details-marker{display:none}
    #v3 .v3-home-all>summary:hover{color:var(--c-accent)}
    #v3 .v3-home-all>summary .cnt{font-size:13px;font-weight:500;color:#9aa4ae}
    #v3 .v3-home-all>summary .chev{margin-left:auto;display:inline-flex;color:#9aa4ae;transition:transform .15s;transform:rotate(-90deg)}
    #v3 .v3-home-all[open]>summary .chev{transform:none}
    #v3 .v3-home-all>summary .v3-ic{width:18px;height:18px}
    #v3 .v3-home-foot{display:flex;flex-wrap:wrap;gap:8px 32px;margin-top:var(--hy);padding:20px var(--hx) 28px;border-top:1px solid var(--c-border);font-size:13px;color:#9aa4ae}
    #v3 .v3-home-foot span{flex:1 1 420px}
    #v3 .v3-home .v3-home-foot a{color:var(--c-text);text-decoration:underline;text-underline-offset:3px}
    @media(prefers-reduced-motion:reduce){#v3 .v3-home *{transition:none}}
    @media(max-width:1100px){
      #v3 .hs-film{grid-template-columns:minmax(0,7fr) minmax(0,8fr)}
      #v3 .hs-film-t{padding-right:24px}
      #v3 .hs-film h1{font-size:44px}
      #v3 .hs-strip{grid-template-columns:repeat(4,minmax(0,1fr))}
      #v3 .hs-strip>.hs-pic:nth-child(n+4){display:none}
      #v3 .v3-home a.hs-add{gap:4px;font-size:13px;white-space:nowrap}
      #v3 .hs-add svg{width:14px;height:14px}
      #v3 .hs-pets{grid-template-columns:repeat(2,minmax(0,1fr))}
      #v3 .hs-mine>.hs-row{grid-template-columns:repeat(3,minmax(0,1fr))}
      #v3 .hs-minis{grid-template-columns:repeat(2,minmax(0,1fr))}
    }
    @media(max-width:900px){
      #v3 .hs-film,#v3 .hs-film.own,#v3 .hs-apps,#v3 .hs-make{grid-template-columns:minmax(0,1fr)}
      #v3 .hs-film-p{order:-1}
      #v3 .hs-strip{padding:8px 8px 0}
      #v3 .hs-make{gap:28px}
      #v3 .hs-start ol{grid-template-columns:minmax(0,1fr)}
      #v3 .v3-home a.hs-app.big{min-height:0;aspect-ratio:16/10}
    }
    @media(max-width:768px){
      #v3 .v3-home{--hx:16px;--hy:40px}
      #v3 .hs-top{gap:8px 24px;margin-bottom:16px}
      #v3 .hs-top h1,#v3 .hs-top h2{font-size:25px}
      #v3 .hs-top p{font-size:15px}
      #v3 .hs-film-t,#v3 .hs-film.own .hs-film-t{padding:24px 16px 30px}
      #v3 .hs-film h1{font-size:40px}
      #v3 .hs-film p{font-size:16px}
      #v3 .hs-film .hs-note{margin-top:22px;padding-top:16px}
      #v3 .hs-cta .hs-btn{flex:1 1 100%}
      #v3 .v3-home a.hs-still,#v3 .v3-home .hs-film.own a.hs-still{min-height:0;height:67vw;max-height:420px}
      #v3 .hs-tag{left:12px;bottom:12px;font-size:13px}
      #v3 .hs-live,#v3 .hs-make{padding-top:36px;padding-bottom:36px}
      #v3 .hs-make h2{font-size:32px}
      #v3 .hs-make h2+p{font-size:16px}
      #v3 .hs-start{padding:24px 20px}
      #v3 .v3-dash{margin-top:16px;padding:18px 16px;gap:16px}
      #v3 .hs-mine{padding-top:28px}
    }
    /* A phone: a caption over a small picture covers half of it, so there it stands below. */
    @media(max-width:560px){
      #v3 .hs-strip{grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;padding:6px 6px 0}
      #v3 .hs-strip>.hs-pic:nth-child(n+3){display:none}
      #v3 .v3-home a.hs-app:not(.big){aspect-ratio:auto;overflow:visible;background:none}
      #v3 .hs-app:not(.big) .hs-pic{position:static;height:auto;aspect-ratio:16/10;border-radius:10px}
      #v3 .hs-app:not(.big)>span{position:static;display:block;padding:8px 0;background:none}
      #v3 .hs-app:not(.big) b{font-size:16px}
      #v3 .hs-app:not(.big) small{color:#9aa4ae}
      #v3 .hs-app.big b{font-size:22px}
      #v3 .v3-home a.hs-pet{gap:10px}
      #v3 .hs-pets{gap:24px 12px}
      #v3 .hs-pet b{font-size:17px}
      #v3 .hs-pet span span,#v3 .hs-pet em{font-size:14px}
      #v3 .hs-six-pics>span{gap:8px}
      #v3 .v3-home-ws,#v3 .hs-minis{grid-template-columns:minmax(0,1fr)}
      #v3 .v3-home a.v3-wscard{flex-direction:row;padding:16px}
      #v3 .hs-mine>.hs-row{gap:12px}
      #v3 .v3-dact{width:100%}
      #v3 .v3-dact .v3-dbtn{flex:1 1 0;justify-content:center;padding:0 10px}
      #v3 .v3-dstats{flex-basis:100%}
      #v3 .v3-dstat{padding:6px 4px}
    }
    /* Phone rules for the header. Kept LAST in the stylesheet on purpose: they
       override the base header rules above, and at equal specificity the later
       rule wins — placed before them, they silently did nothing. */
    @media(max-width:480px){
      #v3 .v3-actions{grid-template-columns:1fr}
      #v3 .v3-widgets{grid-template-columns:1fr}
      /* ── The header must not push its own controls off the screen ─────────
       * History: at 390px the old row (logo, title, profile, address,
       * Simple/Pro, business, chat, fullscreen) measured ~424px and its last
       * three controls sat past the right edge, untappable. The redesign fixes
       * the cause rather than the symptom: the mode switch, business mode and
       * fullscreen moved into the "more" menu, so the row is now logo +
       * account + chat + more. Controls stay flex:0 0 auto (a button that is
       * 60% present is not there); the page title, which the page itself
       * repeats, is dropped; the menus become fixed sheets so they cannot hang
       * off the left edge. Pinned by flows-split-guards.spec.js at 320px. */
      #v3 .v3-hdr{gap:6px;padding:0 8px}
      #v3 .v3-hdr-title{display:none}
      #v3 .v3-hdr-logo img{height:26px}
      #v3 .v3-hdr-space{min-width:0}
      #v3 .v3-hdr-connect,#v3 .v3-acct,#v3 .v3-chat-btn,#v3 .v3-more,#v3 .v3-menu-btn{flex:0 0 auto}
      #v3 .v3-acct-chip #v3-hdr-profile{display:none}
      #v3 .v3-pop{position:fixed;top:56px;right:8px;width:min(280px,calc(100vw - 16px))}
    }
    @media(max-width:340px){
      #v3 .v3-hdr{gap:4px;padding:0 4px}
      #v3 .v3-hdr-logo img{height:22px}
      #v3 .v3-menu-btn{padding:2px}
      #v3 .v3-hdr-connect{padding:0 10px}
      #v3 .v3-hide-xs{display:none}
      #v3 .v3-acct-chip{padding:0 6px 0 8px;gap:6px}
    }
  `;

  /* ── HTML skeleton ─────────────────────────────────────────────────────── */
  const SHELL_HTML = `
    <div class="v3-hdr">
      <button class="v3-menu-btn" onclick="__v3.toggleSidebar()" aria-label="Menu">${_ic('ui-menu')}</button>
      <a class="v3-hdr-logo" href="${V3_BASE || '/'}" onclick="event.preventDefault();__v3.nav('home')" title="BitClaw">
        <img src="/logo.png" alt="BitClaw">
      </a>
      <span class="v3-hdr-title" id="v3-hdr-title"></span>
      <div class="v3-hdr-space"></div>
      <!-- Account block. No wallet: the one accent button in the header. With a
           wallet: balance + profile, opening the account menu. _updateHeader()
           shows exactly one of the two. -->
      <button id="v3-hdr-connect" class="v3-hdr-connect" onclick="__v3.nav('wallet')" title="Connect or create a BSV wallet">${_ic('wallet')}<span>Connect<span class="v3-hide-xs"> wallet</span></span></button>
      <div class="v3-acct" id="v3-acct" style="display:none">
        <button class="v3-acct-chip" id="v3-acct-chip" onclick="__v3.toggleAcctMenu()" aria-haspopup="menu" aria-expanded="false" title="Account — wallet and profile">
          <span class="v3-dot" id="v3-dot"></span>
          <span class="v3-hdr-balance" id="v3-hdr-balance"></span>
          <span id="v3-hdr-profile"></span>
          ${_ic('ui-chev')}
        </button>
        <div class="v3-pop" id="v3-acct-menu" role="menu" hidden>
          <div class="v3-pop-head">
            <div class="v3-acct-name" id="v3-acct-name">Wallet</div>
            <button class="v3-acct-addr" onclick="__v3.copyAddress()" title="Copy address"><span id="v3-hdr-addr">Not connected</span>${_ic('ui-copy')}</button>
          </div>
          <button class="v3-pop-item" role="menuitem" onclick="__v3.nav('wallet')">${_ic('wallet')}Wallet</button>
          <button class="v3-pop-item" role="menuitem" id="v3-hdr-qr" onclick="__v3.showQR()" style="display:none">${_ic('ui-qr')}Deposit<span class="r">QR code</span></button>
          <button class="v3-pop-item" role="menuitem" onclick="__v3.sendPayment()">${_ic('ui-send')}Send BSV</button>
          <button class="v3-pop-item" role="menuitem" onclick="__v3.nav('profile')">${_ic('profile')}Switch profile</button>
          <div class="v3-pop-sep"></div>
          <button class="v3-pop-item danger" role="menuitem" onclick="__v3.confirmDisconnect()">${_ic('ui-out')}Disconnect</button>
        </div>
      </div>
      <button id="v3-chat-btn" class="v3-chat-btn v3-hbtn" title="Chat & bug reports for this section" aria-label="Chat" onclick="window.__v3chat&&window.__v3chat.toggle()">${_ic('ui-chat')}<span id="v3-chat-badge" class="v3-chat-badge" style="display:none">0</span></button>
      <!-- Set-once controls: mode, business mode, fullscreen, network. The Pro
           tooling for the mounted module (#v3-pro-inline) shows here too. -->
      <div class="v3-more">
        <button id="v3-more-btn" class="v3-more-btn v3-hbtn" onclick="__v3.toggleMoreMenu()" aria-haspopup="menu" aria-expanded="false" title="View and settings" aria-label="View and settings">${_ic('ui-more')}</button>
        <div class="v3-pop" id="v3-more-menu" role="menu" hidden>
          <div class="v3-pop-row v3-mode-row">
            <span>Interface</span>
            <div class="v3-modetoggle">
              <button id="v3-m-simple" onclick="__v3.setMode('simple')">Simple</button>
              <button id="v3-m-pro" onclick="__v3.setMode('pro')">Pro</button>
            </div>
          </div>
          <button id="v3-m-biz" class="v3-pop-item v3-pop-stay v3-biz-btn" role="menuitemcheckbox" title="Hides the games from the sidebar and the home screen. Their links keep working." onclick="__v3.toggleBusinessMode()">${_ic('ui-biz')}Business mode<span class="v3-switch"></span></button>
          <button class="v3-pop-item v3-fs-btn" role="menuitem" onclick="__v3.toggleFullscreen()" title="Fullscreen (F)">${_ic('ui-full')}Fullscreen<kbd>F</kbd></button>
          <button class="v3-pop-item" role="menuitem" onclick="__v3.netPanel()" title="Switch node / index / relay providers">${_ic('ui-net')}Network<span class="r" id="v3-more-net"></span></button>
          <div id="v3-pro-inline" style="display:none">
            <span id="v3-pro-mod-label"></span>
            <button id="v3-pro-soul-btn" class="v3-pro-ibtn" title="View soul (module docs)" onclick="window.__v3_showSoul(window._v3CurrentMod||'')">Module docs</button>
            <button id="v3-pro-src-btn"  class="v3-pro-ibtn" title="View source on-chain"   onclick="window.__v3_showSource(window._v3CurrentMod||'')">Source</button>
          </div>
        </div>
      </div>
    </div>
    <button id="v3-fs-exit" onclick="__v3.exitFullscreen()">⊠ <span style="font-size:11px">Exit &nbsp;<kbd style="font-size:10px;background:var(--c-bg3);border:1px solid var(--c-border2);border-radius:3px;padding:1px 5px">Esc</kbd></span></button>

    <div class="v3-body">
      <aside class="v3-sb" id="v3-sb">
        <!-- Wrapped so business mode can rebuild JUST the nav sections without
             touching the static Pro 'Protocol' block that follows them. -->
        <button id="v3-sb-keep" class="v3-sb-keep" type="button" onclick="__v3.toggleSideKept()">Keep this panel open</button>
        <div id="v3-sb-nav">${_renderSidebarNav()}</div>
        <div class="v3-sb-section pro-only">
          <div class="v3-sb-label">Protocol</div>
          <button class="v3-sb-item pro-only" data-page="protocol" onclick="__v3.nav('protocol')"><span class="ico">⚙️</span>Protocol<span class="pro">Pro</span></button>
          <button class="v3-sb-item pro-only" onclick="window.open('/liquid_fast','_blank')"><span class="ico">⚡</span>Liquid ↗<span class="pro">Pro</span></button>
        </div>
        <div class="v3-sb-foot">
          <div class="v3-sb-dock" id="v3-sb-dock">${_renderSidebarDock()}</div>
          <div class="v3-sb-status">
            <div class="v3-sb-statrows pro-only">
              <div class="v3-srow"><span style="color:var(--c-text2)">Wallet</span><span class="v3-sval off" id="v3-sp-wallet">—</span></div>
              <div class="v3-srow"><span style="color:var(--c-text2)">Agents</span><span class="v3-sval ok" id="v3-sp-agents">—</span></div>
              <div class="v3-srow"><span style="color:var(--c-text2)">Hosts</span><span class="v3-sval" id="v3-sp-hosts">0</span></div>
              <div class="v3-srow"><span style="color:var(--c-text2)">Network</span><span class="v3-sval" id="v3-sp-net" onclick="__v3.netPanel()" style="cursor:pointer" title="Switch node / index / relay providers">—</span></div>
              <div class="v3-srow"><span style="color:var(--c-text2)">Drafts</span><span class="v3-sval" id="v3-sp-drafts">0</span></div>
            </div>
            <div class="v3-sb-logrow">
              <button class="v3-sb-log" id="v3-sb-logbtn" onclick="__v3.toggleConsole()" title="Activity console — module loads + broadcasts">📜 Show log</button>
              <a class="v3-sb-tg" href="/dev" target="_blank" rel="noopener" title="Developer portal — build a third-party app" aria-label="Developer portal">${_ic('ui-code')}</a>
              <a class="v3-sb-tg v3-sb-gh" href="${_GH_URL}" target="_blank" rel="noopener" title="Source code of the main modules on GitHub" aria-label="Source code on GitHub">${_GH_ICON}</a>
              <a class="v3-sb-tg" href="https://t.me/bitclawcom" target="_blank" rel="noopener" title="Telegram: bitclawcom" aria-label="Telegram bitclawcom">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9.78 18.65l.28-4.23 7.68-6.92c.34-.31-.07-.46-.52-.19L7.74 13.3 3.64 12c-.88-.25-.89-.86.2-1.3l15.97-6.16c.73-.33 1.43.18 1.15 1.3l-2.72 12.81c-.19.91-.74 1.13-1.5.71L12.6 16.3l-1.99 1.93c-.23.23-.42.42-.83.42z"/></svg>
              </a>
            </div>
          </div>
        </div>
      </aside>
      <div class="v3-sb-backdrop" id="v3-sb-backdrop" onclick="__v3.closeSidebar()"></div>

      <main class="v3-main" id="v3-main"></main>
    </div>

    <div class="v3-footer" id="v3-footer">
      <div class="v3-ft-handle" id="v3-ft-handle" title="Drag to resize"></div>
      <div class="v3-ft-bar" id="v3-ft-bar" onclick="__v3.toggleFooter()">
        <span class="v3-ft-label" id="v3-ft-label">📤 0 pending</span>
        <div class="v3-ft-chips" id="v3-ft-chips"></div>
        <div class="v3-ft-actions">
          <button class="v3-ft-btn broadcast" id="v3-ft-bcast-all" onclick="event.stopPropagation();__v3.broadcastAllFooter()">📤 Send All</button>
          <span id="v3-ft-chevron" style="color:var(--c-text3);font-size:11px;margin-left:2px;transition:transform .18s">▲</span>
        </div>
      </div>
      <div class="v3-ft-tabs" id="v3-ft-tabs" style="display:none">
        <button class="v3-ft-tab on" id="v3-fttab-pending" onclick="__v3.setFtTab('pending')">Pending<span class="v3-ft-tab-cnt" id="v3-fttab-cnt-pending">0</span></button>
        <button class="v3-ft-tab" id="v3-fttab-sent" onclick="__v3.setFtTab('sent')">Sent<span class="v3-ft-tab-cnt" id="v3-fttab-cnt-sent">0</span></button>
        <button class="v3-ft-tab" id="v3-fttab-failed" onclick="__v3.setFtTab('failed')">Failed<span class="v3-ft-tab-cnt" id="v3-fttab-cnt-failed">0</span></button>
        <button class="v3-ft-tab" id="v3-fttab-all" onclick="__v3.setFtTab('all')">All<span class="v3-ft-tab-cnt" id="v3-fttab-cnt-all">0</span></button>
      </div>
      <div class="v3-ft-tray" id="v3-ft-tray"></div>
    </div>

    <!-- Floating outbox launcher (mobile) — draggable, shows pending + unread state -->
    <button class="v3-fab" id="v3-fab" style="display:none" aria-label="Outbox">
      <span class="v3-fab-ico">📤</span>
      <span class="v3-fab-badge" id="v3-fab-badge">0</span>
    </button>
    <div class="v3-fab-pop" id="v3-fab-pop" style="display:none">
      <div class="v3-fab-pop-head">
        <span id="v3-fab-pop-title">Outbox</span>
        <button class="v3-fab-pop-x" onclick="__v3.fabClosePopup()">✕</button>
      </div>
      <div class="v3-fab-pop-list" id="v3-fab-pop-list"></div>
      <div class="v3-fab-pop-actions">
        <button class="v3-fab-pop-btn send" id="v3-fab-pop-send" onclick="__v3.fabSendAll()">📤 Send All</button>
        <button class="v3-fab-pop-btn" onclick="__v3.fabOpenOutbox()">Open Outbox ↗</button>
      </div>
    </div>

    <!-- H3.4 (round-2 plan) — floating "back to process" chip after an
         intent handoff (bc.intent.post backRef) with somewhere to return to. -->
    <button class="v3-backchip" id="v3-backchip" style="display:none" onclick="__v3.backChipGo()">
      <span class="arrow">←</span><span class="lbl" id="v3-backchip-lbl">back</span>
      <span class="x" onclick="event.stopPropagation();__v3.backChipDismiss()">✕</span>
    </button>

    <div class="v3-details" id="v3-details">
      <div class="v3-det-header">
        <span id="v3-det-title" style="font-weight:600">Details</span>
        <button class="v3-det-close" onclick="__v3.closeDetails()">✕</button>
      </div>
      <div class="v3-det-body" id="v3-det-body"></div>
    </div>
  `;

  /* ── Home screen (lives in shell) ──────────────────────────────────────── */
  // A showcase of what a person can own here, then the rest (owner's decision, 2027-01-02): a film made in Previz, apps whose owner is whoever holds
  // their NFT, living NFTs, a collection of one's own pictures; below them the deals, the other pages and the whole catalogue. Plain files and plain
  // links: the page needs neither the BSV SDK nor any module, and looks the same without the network. What changes by itself is filled in after the
  // paint by _fillHome(): how much of the film is shot, what the apps cost, what the wallet holds.
  const HOME_FILM = '/d/previz/bf219a23e70d500af213';
  // cents and trial (seconds) are what the apps asked on 2027-01-02; the list of apps, when it comes, has the last word.
  const HOME_APPS = [
    { id:'app_tinfoil_myd85pa3',     name:'Tinfoil',     pic:'tinfoil',     to:'/d/tinfoil',     say:'A costume ball in a silver studio, 1967', cents:100, trial:600 },
    { id:'app_moongate_mycpbxd3',    name:'Moongate',    pic:'moongate',    to:'/d/moongate',    cents:1,   trial:300 },
    { id:'app_blacklight_mycu633n',  name:'Blacklight',  pic:'blacklight',  to:'/d/blacklight',  cents:100, trial:600 },
    { id:'app_redline_mycthu1i',     name:'Redline',     pic:'redline',     to:'/d/redline',     cents:100, trial:600 },
    { id:'app_night_train_mycjb8m4', name:'Night Train', pic:'night-train', to:'/d/night-train', cents:1,   trial:300 },
  ];
  const HOME_PETS = [
    { name:'Starling',   pic:'starling', to:'/starling',     say:'A bird that learns its songs from other birds.',         act:'Practise without a wallet' },
    { name:'OGTOM',      pic:'ogtom',    to:'/ogtom',        say:'A cat or a zebra in a pocket console.',                  act:'Try the demo cat' },
    { name:'Bonsai',     pic:'bonsai',   to:'/bonsaft/demo', say:'A tree that grows with block time. Age can’t be bought.', act:'Try the demo tree' },
    { name:'Tamagotchi', pic:'',         to:'/tamagotchi',   say:'Six animals and a 3D town to live in.',                  act:'See the pets' },
  ];
  // Ready solutions only (local-test/flows-solutions-page-test.mjs checks them against the readiness ledger), and Flows itself.
  const HOME_DEALS = [
    { page:'solutions', id:'safe-deal', icon:'policy',    name:'Safe deal',        say:'Buy something and pay only after you receive it. A dispute goes to an arbiter you both chose.' },
    { page:'solutions', id:'split',     icon:'payroll',   name:'Split a payment',  say:'Pay several people at once in fixed shares: a gig fee, a prize, a shared bill.' },
    { page:'solutions', id:'sign',      icon:'contracts', name:'Document signing', say:'The people you name sign in order, and anyone can check the signatures later.' },
    { page:'flows',     id:'',          icon:'flows',     name:'Flows',            say:'Collect approvals, move money in steps, leave a receipt anyone can check.' },
  ];
  const HOME_MORE = { discover:'Needs and offers on a map', taskboard:'Post work with a reward', datamarket:'Files, datasets and paid APIs', rental:'Tools and gear by the day', bookstore:'Books priced in cents', pixel:'One canvas, 625 contracts', invoice:'Bills a customer pays by a link', payroll:'Pay many people at once' };
  let _homeApps = null, _homeShot = '', _homeMine = null;   // what _fillHome() has learned, kept so that a redraw shows it at once

  function _homePrice(a) {
    const live = _homeApps && Object.hasOwn(_homeApps, a.id) ? _homeApps[a.id] : a;
    const cents = Number(live.cents) || 0, sats = Number(live.price) || 0, min = Math.round((Number(live.trial) || 0) / 60);
    const price = cents ? (cents < 100 ? cents + '¢' : '$' + (cents % 100 ? (cents / 100).toFixed(2) : cents / 100)) : sats ? sats.toLocaleString('en-US') + ' sat' : '';
    return (a.say ? a.say + '. ' : '') + (!price ? 'Free' : min ? `${min} min free, then ${price}` : price);
  }

  function _homeHTML() {
    const inboxCount = State.get('inboxCount');
    const approvalsCount = State.get('approvalsCount');
    // Agents, and running host roles (bc.hosts): both are managed in Run Agent.
    const hostsRunning = (() => { try { return (bc.hosts?.list?.() || []).filter(h => h.running).length; } catch { return 0; } })();
    const working = (State.get('activeAgentsCount') || 0) + hostsRunning;
    const walletState = State.get('wallet') || {};
    const walletOn = !!(walletState.connected || walletState.address);
    // Business mode hides the leisure sections (see _BUSINESS_HIDDEN_SECTIONS), and on this page that is the showcase.
    const show = !_businessMode();

    const plus = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
    // data-go: a plain click stays in this page (_homeClick); everything else a link can do still works.
    const go = (to, cls, body, more = '') => `<a href="${_escHtml(to)}" data-go class="${cls}"${more}>${body}</a>`;
    const pic = (name, alt, more = 'loading="lazy"') => `<img class="hs-pic" src="/img/home/${name}.webp" alt="${_escHtml(alt)}" decoding="async" ${more}>`;
    const head = (title, say, link = '', h = 'h2') => `<div class="hs-top"><div><${h}>${title}</${h}>${say ? `<p>${say}</p>` : ''}</div>${link}</div>`;
    const more = (text, to) => go(to, 'hs-more', text + _ic('ui-arrow'));

    // ── the film ──
    const still = `<div class="hs-film-p">
        ${go(HOME_FILM, 'hs-still', `<img class="hs-pic" src="/img/home/giant.webp" srcset="/img/home/giant-s.webp 860w, /img/home/giant.webp 1600w" sizes="(max-width:900px) 100vw, 64vw" fetchpriority="high" alt="A scene from The Selfish Giant: the red-bearded Giant in a green coat shouts at four children in his garden">
        <span class="hs-tag"><b>The Selfish Giant</b><span id="v3-home-shot">${_escHtml(_homeShot)}</span></span>`)}
        ${walletOn ? '' : `<div class="hs-strip">${[['After school', 1], ['My own garden is my own garden', 2], ['Winter moves in', 3], ['In every tree a little child', 4]].map(([t, i]) => pic('scene-' + i, 'A scene of the film: ' + t, '')).join('')}${go(HOME_FILM, 'hs-add', plus + 'Your scene')}</div>`}
      </div>`;
    const film = !show ? '' : `
      <section class="hs-film${walletOn ? ' own' : ''}">
        <div class="hs-film-t">
          <${walletOn ? 'h2' : 'h1'}>Make a film together</${walletOn ? 'h2' : 'h1'}>
          <p>${walletOn ? 'In Previz any AI turns a page of your script into a 3D scene. Add the next one to this film or start your own. Free.' : 'In Previz any AI turns a page of your script into a small 3D scene. Friends add theirs, you pick the best and save the film as a video.'}</p>
          <div class="hs-cta">${go(HOME_FILM, 'hs-btn pri', 'Watch the film')}${go('/d/previz', 'hs-btn line', 'Open Previz')}</div>
          ${walletOn ? '' : '<p class="hs-note"><b>Free, and watching needs no wallet.</b> Previz is an NFT too: whoever holds it owns the app.</p>'}
        </div>
        ${still}
      </section>`;

    // ── apps, living NFTs, one's own collection ──
    const app = (a, big) => go(a.to, 'hs-app' + (big ? ' big' : ''), `${big
      ? `<img class="hs-pic" src="/img/home/tinfoil.webp" srcset="/img/home/tinfoil-s.webp 760w, /img/home/tinfoil.webp 1280w" sizes="(max-width:900px) 100vw, 42vw" loading="lazy" decoding="async" alt="${_escHtml(a.name)}, a scene from the app">`
      : pic(a.pic, a.name + ', a scene from the app')}<span><b>${_escHtml(a.name)}</b><small data-home-price="${_escHtml(a.id)}">${_escHtml(_homePrice(a))}</small></span>`);
    const showcase = !show ? '' : `
      <section class="hs-sec">${head('Apps you can own', 'Previz is one of them. Whoever holds an app’s NFT owns the app: they publish its next versions and get its income.', more('All the apps', '/nft'))}
        <div class="hs-apps">${app(HOME_APPS[0], true)}<div class="hs-four">${HOME_APPS.slice(1).map(a => app(a)).join('')}</div></div>
      </section>
      <section class="hs-live">${head('Living NFTs', 'They hatch, grow and get hungry in real time. Each lives on the blockchain, not on our server.')}
        <div class="hs-pets">${HOME_PETS.map(p => go(p.to, 'hs-pet', `${p.pic ? pic(p.pic, p.name) : '<span class="hs-six"><img class="hs-pic" src="/tamagotchi-pet.webp" loading="lazy" decoding="async" alt="Six pets: fox, panda, bunny, raccoon, shiba and koala"></span>'}<span><b>${p.name}</b><span>${p.say}</span><em>${p.act}</em></span>`)).join('')}</div>
      </section>
      <section class="hs-make">
        <div><h2>Your pictures, your collection</h2>
          <p>Pick up to 10 pictures, give them a name and launch. It is one transaction, usually under 1¢. Then sell them or give them away by link, even to someone without a wallet.</p>
          ${go('/nft/new', 'hs-btn ink', 'Launch a collection')}</div>
        ${go('/nft/toolimals-vcjt4k0j8bkz', 'hs-six-pics', `<span>${['Drillhog', 'Pinch', 'Inchy', 'Dabs', 'Sawyer', 'Knock'].map((n, i) => pic('toolimal-' + (i + 1), n + ', a Toolimal')).join('')}</span><p>Toolimals, six NFTs launched here in one transaction</p>`)}
      </section>`;

    // ── what gets done here ──
    const sol = _flag('solutionsUI');
    const deals = (sol ? HOME_DEALS : [{ page:'contracts', id:'', icon:'contracts', name:'Smart Contracts', say:'Deploy and call contracts on the blockchain.' }, HOME_DEALS[3]]).map(d =>
      go('/' + d.page + (d.id ? '/' + d.id : ''), 'v3-wscard', `<span class="we">${_ic(d.icon)}</span><span><span class="wn">${d.name}</span><span class="wd">${d.say}</span></span>`)).join('');
    const done = `
      <section class="hs-sec"${sol ? ' id="v3-home-sol"' : ''}>${head('Get something done', 'Agreements and payments that prove themselves on-chain.', sol ? more('All solutions', '/solutions') : '', show || walletOn ? 'h2' : 'h1')}
        <div class="v3-home-ws"${sol ? ' id="v3-home-sol-cards"' : ''}>${deals}</div>
      </section>`;

    // ── the other pages, and the whole catalogue: the same MENU registry as the sidebar, so the two cannot drift ──
    const entry = (page) => MENU.find(m => m.page === page && !m.params && _menuVisible(m));
    const minis = (show ? ['discover', 'taskboard', 'datamarket', 'rental', 'bookstore', 'pixel'] : ['invoice', 'payroll', 'datamarket', 'rental', 'discover', 'taskboard']).map(entry).filter(Boolean)
      .map(m => go('/' + m.page, 'hs-mini', `${_ic(m.page, m.icon)}<span><b>${_escHtml(m.label)}</b><small>${HOME_MORE[m.page]}</small></span>`)).join('');
    // `ico` is ready-made markup: _ic() output (SVG, or an escaped emoji).
    const tile = (ico, nm, page, badge) =>
      `<button class="v3-tile" onclick="__v3.nav(${jsq(page)})">
        <div class="v3-tile-em">${ico}</div>
        <div class="v3-tile-nm">${_escHtml(nm)}</div>
        ${badge ? `<div class="v3-tile-badge">${badge}</div>` : ''}
      </button>`;
    const homeBadge = (m) => m.badge === 'inbox' ? (inboxCount || '') : m.badge === 'outbox' ? (approvalsCount || '') : '';
    const menuTile = (m) => m.params
      ? `<button class="v3-tile" onclick="${_navCall(m)}"><div class="v3-tile-em">${_ic(m.key || m.page, m.icon)}</div><div class="v3-tile-nm">${_escHtml(m.label)}</div></button>`
      : tile(_ic(m.page, m.icon), m.label, m.page, homeBadge(m));
    // Single-entry 'Explore' merges into 'Market'; 'Top 7' stays hidden until the apps snapshot actually delivers a ranking.
    const groups = SECTION_ORDER.filter(s => s !== 'Explore').map(sec => {
      let items = MENU.filter(m => m.section === sec && _menuVisible(m));
      if (sec === 'Market') items = MENU.filter(m => m.section === 'Explore' && _menuVisible(m)).concat(items);
      let tiles = items.map(menuTile);
      if (sec === 'Top 7') {
        const builtinPages = new Set(MENU.map(m => m.page));
        const installedIds = new Set((State.get('installedApps') || []).map(a => a.id));
        const top = Array.isArray(_top20Cache) ? _top20Cache.slice(0, 7) : [];
        tiles = top.map(a => tile(_escHtml(a.icon || '📦'), String(a.name || a.appId).slice(0, 14),
          builtinPages.has(a.appId) ? a.appId : (installedIds.has(a.appId) ? 'app-' + a.appId : 'build-app'), ''));
      }
      return tiles.length ? { sec, tiles } : null;
    }).filter(Boolean);
    // Installed third-party apps join the Apps group (same as the sidebar).
    const installed = (State.get('installedApps') || []).filter(a => a && APP_ID_RE.test(a.id || '') && !MENU.some(m => m.page === a.id));
    const appsGroup = groups.find(g => g.sec === 'Apps');
    if (appsGroup) for (const a of installed) appsGroup.tiles.push(tile(_escHtml(a.icon || '📦'), (a.name || a.id).slice(0, 14), 'app-' + a.id, ''));
    const allCount = groups.reduce((n, g) => n + (g.sec === 'Top 7' ? 0 : g.tiles.length), 0);
    const allOpen = (() => { try { return localStorage.getItem('bc_v3_home_all') === '1'; } catch { return false; } })();
    const rest = `
      <section class="hs-sec">${head('More on 1BitClaw', '')}
        <div class="hs-minis">${minis}</div>
        <details class="v3-home-all"${allOpen ? ' open' : ''} ontoggle="try{localStorage.setItem('bc_v3_home_all',this.open?'1':'0')}catch(e){}">
          <summary>${_ic('ui-apps')}All apps <span class="cnt">${allCount}</span><span class="chev">${_ic('ui-chev')}</span></summary>
${groups.map(g => `
          <div class="v3-home-group">
            <div class="v3-home-ghdr">${_escHtml(g.sec)}</div>
            <div class="v3-home-tiles">${g.tiles.join('')}</div>
          </div>`).join('')}
        </details>
      </section>`;

    // ── the person ──
    // "Continue" — the pages this browser opened last (see _recentPush).
    const recentLinks = _recentPages().map(entry).filter(Boolean).slice(0, 5).map(m => go('/' + m.page, '', _ic(m.page, m.icon) + _escHtml(m.label))).join('');
    const recent = recentLinks ? `<nav class="hs-cont" aria-label="Pages you opened last">Continue ${recentLinks}</nav>` : '';
    // Recent activity — last broadcasts from bc.txHistory. Hidden while empty.
    const hist = walletOn ? (bc.txHistory?.list?.() || []).slice(0, 5) : [];
    const activity = hist.length ? `
      <section class="hs-sec">${head('Recent activity', '', more('Outbox', '/outbox'))}
        <div class="v3-home-act">${hist.map(h => {
          const ago = h.broadcastedAt ? Math.round((Date.now() - h.broadcastedAt) / 1000) : 0;
          const agoStr = ago < 60 ? ago + 's' : ago < 3600 ? Math.round(ago / 60) + 'm' : ago < 86400 ? Math.round(ago / 3600) + 'h' : Math.round(ago / 86400) + 'd';
          const link = h.txid
            ? `<a href="https://whatsonchain.com/tx/${_escHtml(h.txid)}" target="_blank" rel="noopener" style="font-family:monospace;font-size:12px;color:var(--c-blue);flex-shrink:0">${_escHtml(h.txid.slice(0, 10))}…</a>`
            : `<span style="font-size:12px;color:var(--c-red);flex-shrink:0">${_escHtml(h.error || 'failed')}</span>`;
          return `<div class="v3-act-row">
            <span>${h.status === 'sent' ? '✅' : '❌'}</span>
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_escHtml(h.label || '')}</span>
            ${link}
            <span style="color:#9aa4ae;font-size:12px;flex-shrink:0">${agoStr} ago</span>
          </div>`;
        }).join('')}</div>
      </section>` : '';
    // Counters are always shown (a zero is an answer); the ones that want attention are highlighted.
    const stat = (n, label, page, hot) =>
      `<button class="v3-dstat${n && hot ? ' hot' : ''}" onclick="__v3.nav(${jsq(page)})"><span class="v">${Number(n) || 0}</span><span class="l">${label}</span></button>`;
    const bal = State.get('balance');
    const dash = walletOn ? `
      <section class="v3-dash">
        <div><h1>Balance</h1>
          <div class="v3-dbal" id="v3-home-balance">${bal != null ? (bal / 1e8).toFixed(8) + ' BSV' : '…'}</div>
          <div class="v3-dusd" id="v3-home-balance-usd"></div></div>
        <div class="v3-dact">
          <button class="v3-dbtn" onclick="__v3.showQR()">${_ic('ui-qr')}Deposit</button>
          <button class="v3-dbtn" onclick="__v3.sendPayment()">${_ic('ui-send')}Send</button>
          <button class="v3-dbtn" onclick="__v3.nav('wallet')">${_ic('wallet')}Wallet</button>
        </div>
        <div class="v3-dstats">
          ${stat(inboxCount, 'Unread in Inbox', 'inbox', true)}
          ${stat(approvalsCount, 'Waiting in Outbox', 'outbox', true)}
          ${stat(working, 'Agents and hosts', 'run-agent', false)}
        </div>
      </section>${recent}<div id="v3-home-mine">${_homeMineHTML(walletState.address)}</div>${show ? '<div class="hs-dash-gap"></div>' : ''}` : '';
    const start = walletOn ? '' : `
      <section class="hs-sec"><div class="hs-start">${head('When you want to buy or publish', '', go('/wallet', 'hs-btn line', 'Connect wallet'))}
        <ol>
          <li><b>Connect or create a wallet</b>Paste a key, generate a new one, or use a wallet extension.</li>
          <li><b>Add a few cents of BSV</b>Scan the deposit QR. A transaction usually costs a fraction of a cent.</li>
          <li><b>Check and send</b>What you publish waits in the Outbox for your review first.</li>
        </ol></div>
      </section>`;

    // On-chain proof, as something checkable (the manifest txid this page
    // booted from) rather than as a logo. Worded as "published on-chain", not
    // "loaded from chain" — modules are CDN-first, integrity-checked, with the
    // on-chain copy as fallback.
    const mlTxid = (window.__LQ__ && /^[0-9a-f]{64}$/.test(window.__LQ__.mlTxid || '')) ? window.__LQ__.mlTxid : '';
    const foot = `<footer class="v3-home-foot"><span>Every post, payment and app here is a BSV transaction: public and permanent.${mlTxid ? ` This site is published on-chain too: <a href="https://whatsonchain.com/tx/${mlTxid}" target="_blank" rel="noopener" title="The manifest this site booted from">${mlTxid.slice(0, 8)}…${mlTxid.slice(-6)}</a>` : ''}</span><a href="${_GH_URL}" target="_blank" rel="noopener" title="The code of the main modules, MIT licence. The site runs exactly these files.">Open source on GitHub</a></footer>`;

    return `<div class="v3-home">${walletOn
      ? dash + film + showcase + activity + done + rest
      : film + recent + showcase + done + rest + start}${foot}</div>`;
  }

  /** The row "My NFTs": what nft.js found for this address; grey squares while it looks, if there was something last time; nothing at all if there is nothing. */
  function _homeMineHTML(addr) {
    const got = _homeMine && _homeMine.addr === addr ? _homeMine : null, LS = 'bc_v3_home_mine';
    let n = got ? got.count : 0; if (!got) { try { const [a, c] = String(localStorage.getItem(LS) || '').split(':'); if (a === addr) n = Number(c) || 0; } catch {} }
    if (!addr || !n || _businessMode()) return '';
    const cells = got ? got.items.map(x => `<a class="hs-own" href="${_escHtml(x.href)}" data-go>${x.pic}<b>${_escHtml(x.name)}</b><small>${_escHtml(x.note)}</small></a>`).join('') : '<span class="hs-wait"></span>'.repeat(Math.min(5, n));
    return `<section class="hs-mine"><div class="hs-top"><div><h2>My NFTs</h2></div><a class="hs-more" href="/nft/mine" data-go>See all${n > 5 ? ' ' + n : ''}${_ic('ui-arrow')}</a></div>
      <div class="hs-row">${cells}<a class="hs-new" href="/nft/new" data-go><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Make one</a></div></section>`;
  }

  // A plain click on a link of this page opens it here, without loading the site again; with Ctrl, Cmd, Shift or the middle button it is an ordinary link.
  function _homeClick(e) {
    const a = e.target?.closest?.('.v3-home a[data-go]');
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const [page, ...params] = a.getAttribute('href').split('/').filter(Boolean);
    const main = document.getElementById('v3-main'); if (main) main.scrollTop = 0;
    if (page !== 'd') { Router.navigate(page, true, params); return; }
    history.pushState({}, '', a.getAttribute('href')); _handleDnsLink(params[0]);
  }

  let _homeBound = false;
  function _bindHomeEvents() {
    if (!_homeBound) { _homeBound = true; document.addEventListener('click', _homeClick); }
    _fillHome();
  }

  function _fillHome() {
    if (!_homeShot) fetch('https://api.1bitclaw.com/apps/film/' + HOME_FILM.split('/').pop(), { signal: AbortSignal.timeout?.(8000) }).then(r => r.ok ? r.json() : null).then(c => {
      const shot = Number(c?.shot), pages = Number(c?.pages); if (!(shot > 0 && pages >= shot)) return;
      _homeShot = shot < pages ? `, ${shot} of ${pages} scenes shot` : `, all ${pages} scenes shot`;
      const el = document.getElementById('v3-home-shot'); if (el) el.textContent = _homeShot;
    }).catch(() => {});
    const addr = (State.get('wallet') || {}).address;
    if (addr && !_businessMode() && !(_homeMine?.addr === addr && Date.now() - _homeMine.at < 60000)) _fillHomeMine(addr);
  }

  // Called when the list of apps has come (_refreshTop7Sidebar).
  function _paintHomePrices(apps) {
    _homeApps = apps && typeof apps === 'object' && !Array.isArray(apps) ? apps : _homeApps;
    for (const a of HOME_APPS) { const el = document.querySelector(`[data-home-price="${a.id}"]`); if (el) el.textContent = _homePrice(a); }
  }

  let _homeMineLoad = null;
  function _fillHomeMine(addr) {
    return _homeMineLoad ||= (async () => {
      await Promise.all([_loadModule('dm-core'), _loadModule('nft-core')]); await _loadModule('nft');
      const got = await window.BitClawV2Modules.nft.mine(bc, addr); if (!got) return;
      _homeMine = { addr, at: Date.now(), ...got };
      try { localStorage.setItem('bc_v3_home_mine', addr + ':' + got.count); } catch {}
      const box = document.getElementById('v3-home-mine'); if (box && (State.get('wallet') || {}).address === addr) box.innerHTML = _homeMineHTML(addr);
    })().catch(e => console.warn('[home] my NFTs', e?.message || e)).finally(() => { _homeMineLoad = null; });
  }

  /* ── Fallback view ─────────────────────────────────────────────────────── */
  const VIEW_LABELS = {
    inbox: 'Inbox', approvals: 'Outbox', profile: 'Profile',
    wallet: 'Wallet', protocol: 'Protocol Explorer',
  };

  function _fallbackView(page) {
    if (page === 'wallet') return _walletView();
    if (page === 'profile') return _profileView();
    if (page === 'inbox') return _inboxView();
    // 'approvals' now loads the outbox module (moduleNames), never reaches here —
    // the old inline _approvalsView was removed when the two surfaces merged.
    if (page === 'protocol') return _protocolView();
    const label = VIEW_LABELS[page] || page;
    return `<div class="v3-fallback"><h2>${_escHtml(label)}</h2><p style="color:var(--c-text3);font-size:13px">Not yet available in this build.</p></div>`;
  }

  /* ── Protocol info screen ──────────────────────────────────────────────── */
  function _protocolView() {
    // Re-sync the banner whenever Protocol is opened — one truth source
    _maybeShowFallbackBanner();
    // Grouped by domain — kept in sync with the record-type tables in CLAUDE.md.
    const groups = {
      'Core': [
        ['CD', 'On-chain code module (single TX or chunk array)'],
        ['ML', 'Module / app manifest'],
        ['PF', 'Profile'],
        ['EK', 'Encrypted settings / keys (v3_settings, mindmap…)'],
      ],
      'Messaging': [
        ['BT', 'Direct message (plaintext or ENC3 ECIES-DH)'],
        ['BT_READ', 'Read receipt'],
      ],
      'Market · Social · Agents': [
        ['GP', 'Geo Post — task / offer / geo-located'],
        ['TK', 'Task'],
        ['TR', 'Task response / bid'],
        ['TC2', 'Task completion / close'],
        ['DR2', 'Dispute / resolution'],
        ['REACT', 'Reaction (social feed)'],
        ['AG', 'Agent declaration'],
        ['ATP', 'Boost lock (app / post ranking)'],
      ],
      'DNS': [
        ['DN|REG', 'Register name'],
        ['DN|UPD', 'Update target'],
        ['DN|RENEW / SELL', 'Renew · list for sale'],
        ['DN|XFER / ESCROW', 'Transfer · MultiSig escrow sale'],
        ['DN|BIND', 'The name goes with the certificate of an app'],
      ],
      'MindMap': [
        ['MM', 'Public board snapshot'],
        ['MM_EDIT', 'Node edit attribution'],
        ['EK_GRANT / EK_REVOKE', 'Access grant (+ wrapped key) · revoke'],
        ['CONTENT_REQ', 'Paid-access request to a card (switched off)'],
        ['FILE', 'Encrypted file chunk'],
      ],
      'Contracts (sCrypt)': [
        ['SC|D', 'Contract deploy index (UTXO at vout 0)'],
        ['SC|I', 'Method intent / workflow breadcrumb'],
        ['SC|R', 'Community template / recipe index (published adapter, #SCRYPT)'],
        ['MINT', 'Minted token / NFT / contract instance'],
      ],
      'Ordinals': [
        ['ORD|MINT', 'NFT / file inscription breadcrumb (rides with the 1-sat inscription output)'],
        ['SC|D / SC|I (ordinal contracts)', 'ordinallock · ordinalswap · ordinalauction · permissionedordinal — also anchor to #ORD_MARKET'],
      ],
      'Infrastructure': [
        ['HOST_REG / HOST_STOP', 'Host role announce (+liveness coin) · spend-to-kill'],
        ['WORKER_REG', 'UMS service-agent registration'],
        ['WATCH_ADD / REMOVE', 'UMS dynamic anchor watch'],
        ['INDEX_HEARTBEAT', 'Indexer liveness + signed snapshot root (#idx_<id>)'],
        ['CN', 'Encrypted content subscription'],
      ],
      'Apps & Games': [
        ['TG_*', 'Tamagotchi (SELL / PLAY / MINT…)'],
        ['KR|EPOCH', 'Krill economy epoch (merkle balances)'],
        ['KR|AD', 'Krill ad-campaign escrow'],
        ['KR|WD', 'Krill withdraw / payout (on-chain)'],
        ['KR|HOLE / HOLE_SETTLE', 'Krill black-hole open · settle'],
        ['BOOK_GRANT / BS_*', 'Bookstore key grant · buy'],
        ['PK|', 'Poker V12 table / player breadcrumbs (#POKER_V12)'],
        ['DK|', 'Durak game state — CREATE/JOIN/COMMIT/REVEAL/WIN (#DURAK)'],
        ['MN|', 'Monopoly game state — CREATE/CHAIN_COMMIT/CHECKPOINT/SETTLE (#MONOPOLY)'],
        ['BB|', 'Battleship game state — CREATE/JOIN/COMMIT/REVEAL/WIN (#BATTLESHIP)'],
        ['CR|', 'Clawroll table / settle / rating — TABLE/SETTLE/RATE (#CLAWROLL)'],
      ],
    };
    const rows = Object.entries(groups).map(([g, items]) =>
      `<tr><td colspan="2" style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--c-text3);padding:14px 0 4px">${g}</td></tr>` +
      items.map(([t, desc]) =>
        `<tr><td style="font-family:monospace;font-size:12px;color:var(--c-accent);padding:4px 12px 4px 0;white-space:nowrap;vertical-align:top">${_escHtml(t)}</td><td style="font-size:12px;color:var(--c-text2)">${_escHtml(desc)}</td></tr>`
      ).join('')
    ).join('');
    const _svcEntries = Object.entries(bc._svcCap);
    const fallbackEntries = _svcEntries.length
      ? _svcEntries.map(([svc, level]) => {
          const color = level === 'native' ? 'var(--c-green)' : level === 'fallback_persistent' ? 'var(--c-accent)' : 'var(--c-red)';
          const label = level === 'native' ? 'native' : level === 'fallback_persistent' ? 'fallback · persistent' : 'fallback · ephemeral';
          return `<tr><td style="font-size:12px;padding:4px 12px 4px 0;color:var(--c-text2)">${svc}</td><td style="font-size:12px;color:${color}">${label}</td></tr>`;
        }).join('')
      : '<tr><td colspan="2" style="font-size:12px;color:var(--c-text3);padding:4px 0">Service tracking not initialized — shell may be loading from a stale version.</td></tr>';
    return `<div style="padding:20px;max-width:600px">
      <div style="font-weight:700;font-size:16px;margin-bottom:4px">Protocol Explorer</div>
      <div style="font-size:12px;color:var(--c-text3);margin-bottom:20px">BitClaw protocol record types active in this client</div>
      <div style="font-weight:600;font-size:12px;color:var(--c-text2);margin-bottom:8px">RECORD TYPES</div>
      <table style="width:100%;border-collapse:collapse;margin-bottom:24px">${rows}</table>
      <div style="font-weight:600;font-size:12px;color:var(--c-text2);margin-bottom:8px">SERVICE LAYER</div>
      <table style="width:100%;border-collapse:collapse">${fallbackEntries}</table>
      <div style="margin-top:20px;font-size:11px;color:var(--c-text3)">
        Record format: <code style="font-family:monospace">TYPE|id|&lt;json or pipe fields&gt;</code> in OP_RETURN<br>
        Hashtag anchors derived from XPUB <code style="font-family:monospace">xpub6Cw7…PpLxj</code>
      </div>
    </div>`;
  }

  /* ── Shared message composer modal ────────────────────────────────────── */
  function _openComposer(item) {
    const myAddr = bc.wallet ? bc.wallet.getAddress() : bc.identity.getAddress();
    if (!myAddr) { _showCapabilityBanner('Connect wallet to send messages.', 'warn'); Router.navigate('wallet'); return; }
    const raw = (item && item.raw) || {};
    const recipientAddr = raw.reply_addr || (raw.identity && (raw.identity.inbox_addr || raw.identity.owner_addr))
      || item?.addr || null;
    const recipientLabel = recipientAddr
      ? (recipientAddr.slice(0,8) + '…' + recipientAddr.slice(-4))
      : 'No address — cannot deliver';

    let el = document.getElementById('v3-composer-modal');
    if (!el) {
      el = document.createElement('div');
      el.id = 'v3-composer-modal';
      el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center';
      document.body.appendChild(el);
    }
    el.style.display = 'flex';
    el.innerHTML = `<div style="background:var(--c-bg);border:1px solid var(--c-border2);border-radius:12px;padding:24px;width:440px;max-width:94vw;box-shadow:0 8px 32px rgba(0,0,0,.5)">
      <div style="font-weight:700;font-size:15px;margin-bottom:14px">New Message</div>
      <div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">To</div>
      <div style="font-size:12px;font-family:monospace;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:6px;padding:7px 10px;margin-bottom:12px;word-break:break-all;color:${recipientAddr?'var(--c-text)':'var(--c-red)'}">${_escHtml(recipientLabel)}</div>
      ${item ? `<div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">Re</div>
      <div style="font-size:12px;color:var(--c-text2);margin-bottom:12px">${_escHtml(String(item.title||'').slice(0,60))}</div>` : ''}
      <div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">Message</div>
      <textarea id="v3-composer-body" rows="4" placeholder="Type your message…"
        style="width:100%;box-sizing:border-box;background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 10px;font-size:13px;outline:none;font-family:inherit;resize:vertical;margin-bottom:14px"></textarea>
      <div style="display:flex;gap:10px;justify-content:flex-end">
        <button onclick="document.getElementById('v3-composer-modal').style.display='none'"
          style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text2);border-radius:7px;padding:7px 16px;cursor:pointer;font-size:13px">Cancel</button>
        <button onclick="__v3.submitComposer(${jsq(recipientAddr||'')},${jsq(myAddr)})"
          style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:7px 18px;cursor:pointer;font-size:13px"${recipientAddr?'':' disabled'}>Queue →</button>
      </div>
    </div>`;
  }

  function _openCoordinationComposer(item, msgType = 'task_offer', opts = {}) {
    const agents = window.AgentRuntime && typeof window.AgentRuntime.listAll === 'function'
      ? window.AgentRuntime.listAll().map(a => ({ id: a.id, name: a.schema?.name || a.id }))
      : [];
    if (!agents.length) {
      _showCapabilityBanner('Create a local agent first before sending coordination messages.', 'warn');
      return;
    }
    const targetAgentId = opts.targetAgentId || (item && (item.id || (item.raw && item.raw.id))) || '';
    let el = document.getElementById('v3-coord-modal');
    if (!el) {
      el = document.createElement('div');
      el.id = 'v3-coord-modal';
      el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center';
      document.body.appendChild(el);
    }
    const currentTaskId = opts.taskId || State.get('detailsItem')?.task_id || State.get('detailsItem')?.id || '';
    const currentResponseId = opts.responseId || '';
    const currentAssignmentId = opts.assignmentId || '';
    const currentStatus = opts.status || 'open';
    const summaryDefault = opts.summary || '';
    el.style.display = 'flex';
    el.dataset.responseId = currentResponseId;
    el.dataset.assignmentId = currentAssignmentId;
    el.dataset.status = currentStatus;
    el.innerHTML = `<div style="background:var(--c-bg);border:1px solid var(--c-border2);border-radius:12px;padding:24px;width:460px;max-width:94vw;box-shadow:0 8px 32px rgba(0,0,0,.5)">
      <div style="font-weight:700;font-size:15px;margin-bottom:14px">Agent Coordination</div>
      <div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">From agent</div>
      <select id="v3-coord-from" style="width:100%;box-sizing:border-box;background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 10px;font-size:13px;outline:none;font-family:inherit;margin-bottom:12px">${agents.map(a => `<option value="${_escHtml(a.id)}">${_escHtml(a.name)} · ${_escHtml(a.id.slice(0, 12))}…</option>`).join('')}</select>
      <div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">Message type</div>
      <select id="v3-coord-type" style="width:100%;box-sizing:border-box;background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 10px;font-size:13px;outline:none;font-family:inherit;margin-bottom:12px">
        ${['task_offer','task_accept','task_decline','request_info','status_update','handoff'].map(t => `<option value="${t}"${t===msgType?' selected':''}>${t}</option>`).join('')}
      </select>
      <div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">Target agent</div>
      <div style="font-size:12px;font-family:monospace;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:6px;padding:7px 10px;margin-bottom:12px;word-break:break-all">${_escHtml(targetAgentId || 'No target')}</div>
      <div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">Task ID</div>
      <input id="v3-coord-task" type="text" value="${_escHtml(currentTaskId)}" placeholder="tk2_..." style="width:100%;box-sizing:border-box;background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 10px;font-size:13px;outline:none;font-family:inherit;margin-bottom:12px"/>
      ${(currentResponseId || currentAssignmentId) ? `<div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">Context</div>
      <div style="font-size:11px;color:var(--c-text2);line-height:1.6;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:7px;padding:8px 10px;margin-bottom:12px">
        ${currentResponseId ? `Reply to: <span style="font-family:monospace">${_escHtml(currentResponseId)}</span><br>` : ''}
        ${currentAssignmentId ? `Assignment: <span style="font-family:monospace">${_escHtml(currentAssignmentId)}</span><br>` : ''}
        Status: <b>${_escHtml(currentStatus)}</b>
      </div>` : ''}
      <div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">Summary</div>
      <textarea id="v3-coord-summary" rows="4" placeholder="What should the other agent do?"
        style="width:100%;box-sizing:border-box;background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 10px;font-size:13px;outline:none;font-family:inherit;resize:vertical;margin-bottom:14px">${_escHtml(summaryDefault)}</textarea>
      <div style="display:flex;gap:10px;justify-content:flex-end">
        <button onclick="document.getElementById('v3-coord-modal').style.display='none'"
          style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text2);border-radius:7px;padding:7px 16px;cursor:pointer;font-size:13px">Cancel</button>
        <button onclick="__v3.submitCoordinationComposer(${jsq(targetAgentId)})"
          style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:7px 18px;cursor:pointer;font-size:13px"${targetAgentId?'':' disabled'}>Queue →</button>
      </div>
    </div>`;
  }

  function _openCompletionDecisionModal(taskId, submissionTxid, decision = 'revision_requested') {
    const labels = {
      revision_requested: {
        title: 'Request Revision',
        body: 'Explain what needs to change before this task can be accepted.',
        cta: 'Queue Revision Request →',
        placeholder: 'What should the agent revise?',
        tone: 'var(--c-accent)',
      },
      rejected: {
        title: 'Reject Submission',
        body: 'Explain why this submission is being rejected. This closes the current review path without settlement.',
        cta: 'Queue Rejection →',
        placeholder: 'Why is this submission rejected?',
        tone: 'var(--c-red)',
      },
    };
    const cfg = labels[decision] || labels.revision_requested;
    let el = document.getElementById('v3-review-modal');
    if (!el) {
      el = document.createElement('div');
      el.id = 'v3-review-modal';
      el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:10010;display:flex;align-items:center;justify-content:center;padding:18px';
      document.body.appendChild(el);
    }
    el.dataset.taskId = taskId || '';
    el.dataset.submissionTxid = submissionTxid || '';
    el.dataset.decision = decision || 'revision_requested';
    el.style.display = 'flex';
    el.innerHTML = `<div style="background:var(--c-bg);border:1px solid var(--c-border2);border-radius:12px;padding:24px;width:460px;max-width:94vw;box-shadow:0 8px 32px rgba(0,0,0,.5)">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
        <div style="font-weight:700;font-size:15px">${_escHtml(cfg.title)}</div>
        <span style="font-size:10px;background:rgba(255,255,255,.06);color:${cfg.tone};border-radius:999px;padding:2px 8px;font-weight:700">${_escHtml(decision)}</span>
      </div>
      <div style="font-size:12px;color:var(--c-text2);line-height:1.55;margin-bottom:12px">${_escHtml(cfg.body)}</div>
      <div style="font-size:11px;color:var(--c-text3);margin-bottom:4px">Reason</div>
      <textarea id="v3-review-body" rows="4" placeholder="${_escHtml(cfg.placeholder)}"
        style="width:100%;box-sizing:border-box;background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 10px;font-size:13px;outline:none;font-family:inherit;resize:vertical;margin-bottom:14px"></textarea>
      <div style="display:flex;gap:10px;justify-content:flex-end">
        <button onclick="document.getElementById('v3-review-modal').style.display='none'"
          style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text2);border-radius:7px;padding:7px 16px;cursor:pointer;font-size:13px">Cancel</button>
        <button onclick="__v3.submitCompletionDecision()"
          style="background:${cfg.tone};border:none;color:${decision === 'rejected' ? '#fff' : '#000'};font-weight:700;border-radius:7px;padding:7px 18px;cursor:pointer;font-size:13px">${_escHtml(cfg.cta)}</button>
      </div>
    </div>`;
  }

  /* ── Capability / status banner ────────────────────────────────────────── */
  // bc.data marks worker snapshots older than 24h as _stale (bc:data:stale) —
  // surface that once per type per session so «200 from the worker» never
  // silently masquerades as fresh data.
  const _staleNotified = new Set();
  window.addEventListener('bc:data:stale', (e) => {
    const t = e?.detail?.type;
    if (!t || _staleNotified.has(t)) return;
    _staleNotified.add(t);
    const h = Math.round((e.detail.ageSec || 0) / 3600);
    _showCapabilityBanner(`Index data "${t}" is ~${h}h old — the indexer may be down; data may be incomplete.`, 'warn');
  });

  // >>> HOLD_LOCK (local-test/flows-hold-lock-test.mjs runs this region against the real scrypt-lib.js)
  // The lock behind the Flows step "Money held until a date": the recipient can take the money at any time, the payer only
  // from block `refundHeight`. It is the F2 template recovery_wallet (owner = recipient, backup = payer): the height is
  // checked from the sighash preimage (OP_PUSH_TX). Until 2026-12-24 this was a hand-written OP_CHECKLOCKTIMEVERIFY script,
  // which is a NOP on BSV since Genesis — the payer could take the money back at once.
  // Returns a scrypt_deploy-shaped draft for bc.bsv.buildScryptDeployTx, so both sides open it on the contract page.
  async function _holdLockDraft({ lib, sdk, recipient, payer, sats, tip, lockBlocks, boardId = '', nodeId = '', privateIndexAddr = '' }) {
    const A = lib && lib.scriptAsm;
    if (!A || !lib.ensureF2AdapterFromIdentity || !lib.buildDeployIndex) throw new Error('The contract library did not load — try again in a moment. Nothing was sent.');
    // P2PKH().lock() verifies the address checksum: a typo must not lock coins to nobody
    const pkhOf = (addr, who) => {
      let hex = '';
      try { hex = new sdk.P2PKH().lock(String(addr)).toHex(); } catch {}
      if (!/^1/.test(String(addr)) || !/^76a914[0-9a-f]{40}88ac$/.test(hex)) throw new Error(`The ${who}'s address is not valid (typo or wrong network). Nothing was sent.`); // never echo it: this text lands in innerHTML
      return hex.slice(6, 46);
    };
    const owner = pkhOf(recipient, 'recipient'), backup = pkhOf(payer, 'payer');
    if (owner === backup) throw new Error('The recipient is your own address — the money would be locked to yourself.');
    if (!(Number.isInteger(sats) && sats > 0)) throw new Error('Escrow priceSats must be > 0.');
    if (!(tip > 800000)) throw new Error('Could not fetch current block height for the escrow locktime.');
    const blocks = Math.floor(Number(lockBlocks));
    if (!(blocks >= 1 && blocks <= 5256000)) throw new Error('Set after how many blocks the money can go back to you (at least 1).');
    const refundHeight = tip + blocks;
    const inst = A.instantiateTemplate('recovery_wallet', { owner, backup, recoverAfter: String(refundHeight) }, { sha256Hex: A.sha256HexPure });
    if ((inst.warnings || []).length) throw new Error(inst.warnings.map(w => w.text).join(' '));
    const identity = A.f2TemplateIdentity('recovery_wallet', inst);
    const built = lib.f2BuildFromIdentity(identity);
    if (!built.ok) throw new Error('The lock could not be built: ' + built.error);
    const contract = A.f2ContractName('recovery_wallet', built.hex);
    await lib.ensureF2AdapterFromIdentity(contract, identity, { persist: true });
    const adapter = lib.getAdapter(contract);
    const lockingScriptHex = String(adapter?.createLockingScript({}) || '').toLowerCase();
    if (lockingScriptHex !== built.hex) throw new Error('The lock bytes did not match the template — nothing was sent.');
    const index = lib.buildDeployIndex({ adapter, contractName: contract, ownerPkh: backup, initState: {}, lockingScriptHex, boardId, nodeId, privateIndexAddr });
    return {
      type: 'scrypt_deploy', contract, initState: {}, lockingScriptHex, satoshis: sats, sats, record: index.record,
      // the recipient's own "my contracts" anchor: that is how the lock shows up on their side
      anchors: [...new Set([...index.anchors, '#scu_' + owner.slice(0, 12)])],
      meta: { contractName: contract, templateId: index.templateId, instanceId: index.instanceId, stateHash: index.stateHash, contractVout: 0, protocol: 'SC|D|1', f2Template: identity,
        escrow: { contract, recipient, payer, sats, refundHeight } },
    };
  }
  // <<< HOLD_LOCK
  // A contract this wallet has just funded, in the list the Contracts page reads
  function _rememberScryptInstance(draft, txid) {
    try {
      const key = 'bc_v3_scrypt_instances';
      const items = JSON.parse(localStorage.getItem(key) || '[]');
      if (items.find(i => i.txid === txid && (i.vout || 0) === 0)) return;
      items.unshift({
        txid, vout: 0, contract: draft.contract || draft.meta?.contractName || '',
        templateId: draft.meta?.templateId || '', instanceId: draft.meta?.instanceId || '', stateHash: draft.meta?.stateHash || '',
        step: 0, sats: Number(draft.satoshis || draft.sats || 1), active: true, source: 'scrypt_deploy', foundAt: Date.now(),
      });
      localStorage.setItem(key, JSON.stringify(items.slice(0, 200)));
    } catch {}
  }
  function _showCapabilityBanner(msg, level = 'info') {
    const color = { info: 'var(--c-text2)', warn: 'var(--c-accent)', error: 'var(--c-red)' }[level] || 'var(--c-text2)';
    let el = document.getElementById('v3-cap-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'v3-cap-banner';
      el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:8000;padding:6px 16px;font-size:12px;text-align:center;cursor:pointer';
      el.onclick = () => el.remove();
      document.body.appendChild(el);
    }
    el.style.background = 'var(--c-bg2)';
    el.style.borderBottom = '1px solid var(--c-border)';
    el.style.color = color;
    el.textContent = msg + '  ✕';
  }

  function _maybeShowFallbackBanner() {
    const ephemeral = Object.entries(bc._svcCap).filter(([,v]) => v === 'fallback_ephemeral').map(([k]) => k);
    const persistent = Object.entries(bc._svcCap).filter(([,v]) => v === 'fallback_persistent').map(([k]) => k);
    if (ephemeral.length) {
      _showCapabilityBanner('Standalone mode — ' + ephemeral.join(', ') + ' are ephemeral (refreshes will clear). ' + (persistent.length ? persistent.join(', ') + ' persist via localStorage.' : ''), 'warn');
    }
  }

  /* ── Inline wallet view ────────────────────────────────────────────────── */
  function _walletView() {
    const addr = bc.identity.getAddress();
    const mode = bc.wallet.mode || 'wif';
    const isYours = mode === 'yours';
    const isBrc100 = mode === 'brc100';
    const isWatch = mode === 'watch';
    const tabStyle = (active) => `background:${active?'rgba(247,147,26,.15)':'transparent'};border:1px solid ${active?'rgba(247,147,26,.5)':'var(--c-border)'};color:${active?'var(--c-accent)':'var(--c-text2)'};border-radius:999px;padding:5px 16px;font-size:12px;font-weight:700;cursor:pointer`;

    const modeSlider = `<div style="display:flex;gap:6px;margin-bottom:18px;flex-wrap:wrap">
      <button style="${tabStyle(mode==='wif')}" onclick="__v3.switchWalletMode('wif')">WIF Key</button>
      <button style="${tabStyle(isYours)}" onclick="__v3.switchWalletMode('yours')">Yours Wallet</button>
      <button style="${tabStyle(isBrc100)}" onclick="__v3.switchWalletMode('brc100')">BRC-100</button>
      <button style="${tabStyle(isWatch)}" onclick="__v3.switchWalletMode('watch')">👁 Watch-only</button>
    </div>`;

    // Watch-only — «горячая» половина связки с холодным устройством (D1в).
    // Ключа тут нет и не будет: черновик собирается локально, а подпись едет
    // на второе устройство оптическим каналом (Optical → SEND → SIGN).
    const watchPanel = `
      <div style="background:var(--c-bg3);border:1px solid var(--c-border2);border-radius:8px;padding:16px;display:flex;flex-direction:column;gap:10px">
        <div style="font-size:13px;font-weight:600;color:var(--c-text)">🔥 Hot device (watch-only)</div>
        <div style="font-size:12px;color:var(--c-text2);line-height:1.55">
          There is no private key on this device. It watches the balance and composes
          <b>unsigned</b> transactions; a second, offline device signs them — via
          <b>Optical → SEND</b>, with the reply received on the same tab.
          Compromising this device does not expose the key.
        </div>
        <label style="font-size:12px;font-weight:600;color:var(--c-text2)">BSV address to watch</label>
        <input id="v3-watch-in" placeholder="1…" autocomplete="off"
          style="background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 12px;font-size:13px;outline:none;font-family:inherit"/>
        <button onclick="__v3.connectWatch()" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:9px 18px;cursor:pointer;font-size:13px;width:fit-content">Watch</button>
        <div id="v3-watch-status" style="font-size:12px;color:var(--c-text3)"></div>
        <div style="font-size:11px;color:var(--c-text3);border-top:1px solid var(--c-border);padding-top:10px;margin-top:2px">
          The cold half is the same app on a second device, in <b>WIF</b> mode and in
          airplane mode. Pair them on the <b>Optical → PAIR</b> tab: the key fingerprints
          on both screens must match.
        </div>
      </div>`;

    if (!addr) {
      const wifPanel = `<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px">
        <label style="font-size:12px;font-weight:600;color:var(--c-text2)">WIF Private Key</label>
        <input id="v3-wif-in" type="password" placeholder="L1…" autocomplete="off"
          style="background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 12px;font-size:13px;outline:none;font-family:inherit"/>
      </div>
      <button onclick="__v3.connectWallet()" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:8px 18px;cursor:pointer;font-size:13px">Connect</button>
      <div style="display:flex;align-items:center;gap:10px;margin:16px 0 12px">
        <div style="flex:1;height:1px;background:var(--c-border)"></div>
        <span style="font-size:11px;color:var(--c-text3)">no wallet yet?</span>
        <div style="flex:1;height:1px;background:var(--c-border)"></div>
      </div>
      <button onclick="__v3.generateWif()" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text);font-weight:700;border-radius:7px;padding:8px 18px;cursor:pointer;font-size:13px">✨ Generate new wallet (WIF)</button>
      <div id="v3-wif-gen-panel" style="display:none;margin-top:14px"></div>`;

      const hasYours = !!window.yours;
      const yoursPanel = hasYours
        ? `<div style="font-size:12px;color:var(--c-text2);margin-bottom:16px">
             Yours Wallet extension detected. Your private key never leaves the extension.
           </div>
           <button onclick="__v3.connectWallet()" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:10px 20px;cursor:pointer;font-size:13px">Connect Yours Wallet</button>
           <div id="v3-yours-status" style="margin-top:10px;font-size:12px;color:var(--c-text3)"></div>`
        : `<div style="background:var(--c-bg3);border:1px solid var(--c-border2);border-radius:8px;padding:16px;display:flex;flex-direction:column;gap:10px">
             <div style="font-size:13px;font-weight:600;color:var(--c-text)">Extension not detected</div>
             <div style="font-size:12px;color:var(--c-text2);line-height:1.5">
               Yours Wallet is a BSV browser extension that signs transactions without exposing your private key.
             </div>
             <a href="https://www.yourswallet.io" target="_blank" rel="noopener"
                style="display:inline-flex;align-items:center;gap:6px;background:var(--c-accent);color:#000;font-weight:700;border-radius:7px;padding:9px 18px;font-size:13px;text-decoration:none;width:fit-content">
               Install Yours Wallet ↗
             </a>
             <div style="font-size:11px;color:var(--c-text3)">After installing, refresh this page then come back here.</div>
           </div>
           <div id="v3-yours-status" style="margin-top:10px;font-size:12px;color:var(--c-text3)"></div>`;

      const brc100Panel = `<div style="font-size:12px;color:var(--c-text2);margin-bottom:16px;line-height:1.5">
             BRC-100 standard wallet (e.g. Metanet Desktop). The wallet funds, signs and
             broadcasts transactions itself — your keys never leave it. Payments and posting work;
             contract spends and private mindmap/inbox keys remain WIF-only for now.
           </div>
           <button onclick="__v3.connectWallet()" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:10px 20px;cursor:pointer;font-size:13px">Connect BRC-100 Wallet</button>
           <div id="v3-brc100-status" style="margin-top:10px;font-size:12px;color:var(--c-text3)"></div>`;

      return `<div style="padding:24px;max-width:460px">
        <div style="font-weight:700;font-size:16px;margin-bottom:12px">Connect Wallet</div>
        <div style="font-size:12px;color:var(--c-text2);margin-bottom:16px">Choose how you want to sign transactions.</div>
        ${modeSlider}
        ${isWatch ? watchPanel : isBrc100 ? brc100Panel : isYours ? yoursPanel : wifPanel}
      </div>`;
    }

    const shortAddr = addr.slice(0,8) + '…' + addr.slice(-4);
    const _badge = (txt, accent) => accent
      ? `<span style="background:rgba(247,147,26,.15);border:1px solid rgba(247,147,26,.4);color:var(--c-accent);border-radius:999px;padding:2px 9px;font-size:11px;font-weight:700;margin-left:8px">${txt}</span>`
      : `<span style="background:rgba(255,255,255,.06);border:1px solid var(--c-border);color:var(--c-text2);border-radius:999px;padding:2px 9px;font-size:11px;font-weight:700;margin-left:8px">${txt}</span>`;
    const modeLabel = isBrc100 ? _badge('BRC-100', true) : isYours ? _badge('Yours', true) : _badge('WIF', false);
    const bal = State.get('balance');
    const balStr = bal != null ? (bal / 1e8).toFixed(8) + ' BSV' : '…';
    const history = bc.txHistory?.list() || [];
    const historyHtml = history.length ? `
      <div style="margin-top:16px">
        <div style="font-size:11px;font-weight:600;color:var(--c-text2);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">TX History</div>
        ${history.slice(0,10).map(h => {
          const ago = h.broadcastedAt ? Math.round((Date.now()-h.broadcastedAt)/1000) : 0;
          const agoStr = ago < 60 ? ago+'s ago' : ago < 3600 ? Math.round(ago/60)+'m ago' : Math.round(ago/3600)+'h ago';
          const color = h.status === 'sent' ? 'var(--c-green)' : 'var(--c-red)';
          const icon  = h.status === 'sent' ? '✅' : '❌';
          const txLink = h.txid
            ? `<a href="https://whatsonchain.com/tx/${_escHtml(h.txid)}" target="_blank" rel="noopener" style="font-family:monospace;font-size:9px;color:var(--c-blue);text-decoration:none">${_escHtml(h.txid.slice(0,14))}…</a>`
            : `<span style="font-size:10px;color:var(--c-text3)">${_escHtml(h.error||'no txid')}</span>`;
          return `<div style="display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid var(--c-border)">
            <span style="font-size:13px;margin-top:1px">${icon}</span>
            <div style="flex:1;min-width:0">
              <div style="font-size:12px;color:var(--c-text);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_escHtml(h.label)}</div>
              <div style="display:flex;gap:8px;align-items:center;margin-top:2px">${txLink}<span style="font-size:10px;color:var(--c-text3)">${agoStr}</span></div>
            </div>
            ${h.sats ? `<span style="font-size:10px;color:${color};font-weight:700;white-space:nowrap">${h.sats} sat</span>` : ''}
          </div>`;
        }).join('')}
        ${history.length > 10 ? `<div style="font-size:11px;color:var(--c-text3);padding-top:8px;text-align:center">+${history.length-10} more in Outbox history</div>` : ''}
      </div>` : '';
    // Key-security card (WIF mode only — Yours keeps the key in the extension).
    let secCard = '';
    if (bc.wallet?.mode === 'wif' && bc.wallet?.getWif?.()) {
      const enc = bc.wallet.hasEncrypted?.();
      secCard = enc
        ? `<div style="background:var(--c-bg2);border:1px solid rgba(34,197,94,.35);border-radius:10px;padding:14px 16px;margin-bottom:12px">
            <div style="font-size:12px;font-weight:700;color:var(--c-green);margin-bottom:4px">🔐 Key encrypted on this device</div>
            <div style="font-size:10px;color:var(--c-text3);margin-bottom:10px;line-height:1.5">Your private key is stored as AES-GCM ciphertext (PBKDF2 passphrase). Plaintext never persists; you unlock once per session.</div>
            <div style="display:flex;gap:8px">
              <button onclick="__v3.walletChangePassphrase()" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 11px;font-size:12px;cursor:pointer">Change passphrase</button>
              <button onclick="__v3.walletRemovePassphrase()" style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 11px;font-size:12px;cursor:pointer">Remove</button>
            </div>
          </div>`
        : `<div style="background:var(--c-bg2);border:1px solid rgba(245,158,11,.4);border-radius:10px;padding:14px 16px;margin-bottom:12px">
            <div style="font-size:12px;font-weight:700;color:var(--c-amber,#f59e0b);margin-bottom:4px">⚠ Key not encrypted</div>
            <div style="font-size:10px;color:var(--c-text3);margin-bottom:10px;line-height:1.5">Your key currently lives only in this browser session (cleared when the tab closes). Set a passphrase to keep it on this device safely (encrypted at rest).</div>
            <button onclick="__v3.walletSetPassphrase()" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:5px;padding:5px 13px;font-size:12px;cursor:pointer">🔐 Encrypt with passphrase</button>
          </div>`;
    }
    return `<div style="padding:24px;max-width:460px">
      <div style="display:flex;align-items:center;font-weight:700;font-size:16px;margin-bottom:12px">Wallet${modeLabel}</div>
      ${modeSlider}
      <div style="background:var(--c-bg2);border:1px solid var(--c-border);border-radius:10px;padding:18px;margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px">
          <div>
            <div style="font-size:11px;color:var(--c-text2);margin-bottom:4px">Address</div>
            <div style="font-family:'JetBrains Mono',monospace;font-size:11px;word-break:break-all">${_escHtml(addr)}</div>
          </div>
          <div style="text-align:right;flex-shrink:0;margin-left:12px">
            <div style="font-size:11px;color:var(--c-text2);margin-bottom:2px">Balance</div>
            <div id="v3-wallet-balance" style="font-size:18px;font-weight:800;color:var(--c-accent)">${balStr}</div>
            <div id="v3-wallet-balance-usd" style="font-size:12px;font-weight:600;color:var(--c-text2);margin-top:2px">${_escHtml(bc.fx?.fmtSats?.(bal) || '')}</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button id="v3-send-btn" onclick="__v3.sendPayment()" title="Pay any BSV address — queues the payment in your Outbox, where you review and broadcast it" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:5px;padding:4px 13px;font-size:12px;cursor:pointer">💸 Send</button>
          <button onclick="navigator.clipboard.writeText(${jsq(addr)})" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 11px;font-size:12px;cursor:pointer">Copy address</button>
          <button onclick="__v3.refreshBalance()" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 11px;font-size:12px;cursor:pointer">↻ Refresh</button>
          <button onclick="__v3.disconnectWallet()" style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 11px;font-size:12px;cursor:pointer">Disconnect</button>
        </div>
      </div>
      ${secCard}
      ${historyHtml}
    </div>`;
  }

  /* ── Inline profile view ───────────────────────────────────────────────── */
  function _profileView() {
    const p = bc.store.getJSON('bc_v3_profile') || {};
    const active = bc.profiles?.getActive?.() || {};
    const eciesPub = active.eciesPub || p.eciesPub || '';

    const field = (id, label, val, ph, type) => `<div style="display:flex;flex-direction:column;gap:5px;margin-bottom:12px">
      <label style="font-size:12px;font-weight:600;color:var(--c-text2)">${label}</label>
      <input id="${id}" type="${type||'text'}" value="${String(val||'').replace(/"/g,'&quot;')}" placeholder="${ph}"
        style="background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 12px;font-size:13px;outline:none;font-family:inherit"/>
    </div>`;

    const rowField = (id, label, val, ph, type) => `<div style="display:flex;flex-direction:column;gap:5px">
      <label style="font-size:12px;font-weight:600;color:var(--c-text2)">${label}</label>
      <input id="${id}" type="${type||'text'}" value="${String(val||'').replace(/"/g,'&quot;')}" placeholder="${ph}"
        style="background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 12px;font-size:13px;outline:none;font-family:inherit"/>
    </div>`;

    const typeOptions = ['person','business','agent','project'].map(t =>
      `<option value="${t}"${(p.type||'person')===t?' selected':''}>${t.charAt(0).toUpperCase()+t.slice(1)}</option>`
    ).join('');

    return `<div style="padding:24px;max-width:520px">
      <div style="font-weight:700;font-size:16px;margin-bottom:16px">Profile</div>
      ${field('v3-pf-name','Display Name *',p.name,'Your name or alias')}
      <div style="display:flex;gap:10px;margin-bottom:12px">
        <div style="flex:1">
          <label style="font-size:12px;font-weight:600;color:var(--c-text2);display:block;margin-bottom:5px">Type</label>
          <select id="v3-pf-type" style="background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 12px;font-size:13px;outline:none;font-family:inherit;width:100%">${typeOptions}</select>
        </div>
        ${rowField('v3-pf-geo','Location (geohash)',p.geo,'e.g. w3gv4m')}
      </div>
      ${field('v3-pf-skills','Skills',p.skills,'e.g. BSV, smart contracts, design')}
      ${field('v3-pf-interests','Interests',p.interests,'what you are looking for')}
      <div style="display:flex;gap:10px;margin-bottom:12px">
        ${rowField('v3-pf-reward','Reward (sats)',p.reward||'0','0','number')}
        ${rowField('v3-pf-ttl','TTL (hours)',p.ttl||'720','720','number')}
      </div>
      <div style="display:flex;flex-direction:column;gap:5px;margin-bottom:12px">
        <label style="font-size:12px;font-weight:600;color:var(--c-text2)">Description</label>
        <textarea id="v3-pf-desc" placeholder="Bio, services offered, what you're looking for…"
          style="background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 12px;font-size:13px;outline:none;font-family:inherit;resize:vertical;min-height:72px">${String(p.desc||'').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</textarea>
      </div>
      ${field('v3-pf-logo','Logo URL (optional)',p.logo,'https://…')}
      ${eciesPub ? `<div style="margin-bottom:12px">
        <div style="font-size:12px;font-weight:600;color:var(--c-text2);margin-bottom:4px">ECIES Public Key</div>
        <div style="font-family:monospace;font-size:10px;color:var(--c-text3);word-break:break-all;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:6px;padding:6px 10px">${_escHtml(eciesPub)}</div>
      </div>` : ''}
      <div style="display:flex;gap:10px;align-items:center">
        <button onclick="__v3.saveProfile()" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:8px 20px;cursor:pointer;font-size:13px">Save &amp; Publish Profile</button>
        <div id="v3-pf-save-note" style="font-size:12px;color:var(--c-green)"></div>
      </div>
    </div>`;
  }

  /* ── Inline inbox view ─────────────────────────────────────────────────── */
  function _inboxView() {
    const address = bc.identity.getAddress();
    if (!address) {
      return `<div style="padding:24px">
        <div style="font-weight:700;font-size:16px;margin-bottom:10px">Inbox</div>
        <div style="color:var(--c-text2);font-size:13px">Connect wallet to view inbox.</div>
        <button onclick="__v3.nav('wallet')" style="margin-top:12px;background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:6px;padding:7px 16px;cursor:pointer;font-size:13px">Connect Wallet</button>
      </div>`;
    }
    setTimeout(() => _loadInboxInner(address), 0);
    return `<div style="padding:20px">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
        <div style="font-weight:700;font-size:16px">Inbox</div>
        <div style="font-size:11px;color:var(--c-text3);font-family:monospace">${address.slice(0,8)}…${address.slice(-4)}</div>
      </div>
      <div id="v3-inbox-inner"><div class="v3-loading"><div class="v3-spin"></div></div></div>
    </div>`;
  }

  async function _loadInboxInner(address) {
    const el = document.getElementById('v3-inbox-inner');
    if (!el) return;
    try {
      const records = await _fetchRecordsForAddress(address, 40).catch(e => {
      // WOC returns 404 for addresses with no history — treat as empty
      if (e.message && e.message.includes('404')) return [];
      throw e;
    });
      const msgs = records
        .filter(r => r.type === 'BT')
        .map(r => ({
          txid: r.txid,
          msgId: r.parts[1] || '',
          body: r.parts[2] || '',
          recipientAddr: r.parts[3] || '',
          senderAddr: r.parts[4] || '',
          ts: parseInt(r.parts[5]) || r.time * 1000 || 0,
        }))
        .sort((a,b) => b.ts - a.ts);

      if (!msgs.length) {
        el.innerHTML = '<div style="color:var(--c-text2);font-size:13px;padding:8px 0">No messages yet. Your address: <code style="font-size:11px">' + _escHtml(address) + '</code></div>';
        return;
      }
      el.innerHTML = msgs.map(m => {
        const isIncoming = m.recipientAddr === address;
        const peer = isIncoming ? m.senderAddr : m.recipientAddr;
        const bodyDisplay = m.body.startsWith('ENC:') ? '[Encrypted message]' : m.body.slice(0, 120) + (m.body.length > 120 ? '…' : '');
        const dateStr = m.ts ? new Date(m.ts).toLocaleString() : '—';
        return `<div style="display:flex;gap:12px;padding:12px 14px;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:8px;margin-bottom:8px">
          <div style="font-size:20px">${isIncoming ? '📩' : '📤'}</div>
          <div style="flex:1">
            <div style="font-weight:600;font-size:13px">${isIncoming ? 'From' : 'To'}: <span style="font-family:monospace;font-size:11px">${_escHtml(peer.slice(0,14))}…</span></div>
            <div style="font-size:12px;color:var(--c-text2);margin-top:3px">${_escHtml(bodyDisplay)}</div>
          </div>
          <div style="font-size:10px;color:var(--c-text3);white-space:nowrap">${_escHtml(dateStr)}</div>
        </div>`;
      }).join('');
    } catch(e) {
      el.innerHTML = `<div style="color:var(--c-text3);font-size:12px;padding:8px 0">Failed to load: ${_escHtml(e.message)}</div>`;
    }
  }

  /* ── Approvals surface merged into the Outbox module ────────────────────────
   * The old inline `_approvalsView` (a second, simpler drafts list with its own
   * payout/wait/proof buttons) was removed: the `approvals` route now loads the
   * full Outbox module (see moduleNames), which renders every draft — including
   * wait-nodes (🔍 Check Chain / ✅ Mark Done via window.__v3) and payout_intent
   * — through one UI. `_loadApprovalsInner` is kept as a lightweight refresh
   * nudge because ~24 post-broadcast call sites still invoke it; it now just
   * fires the event the Outbox module already listens on. */
  function _loadApprovalsInner() {
    try { window.dispatchEvent(new CustomEvent('bc:outbox:updated')); } catch {}
  }

  /* ── Details panel ─────────────────────────────────────────────────────── */
  function _renderDetails(item) {
    const panel = document.getElementById('v3-details');
    const body = document.getElementById('v3-det-body');
    const title = document.getElementById('v3-det-title');
    if (!panel || !body || !item) return;
    title.textContent = item.title || 'Details';
    const mode = State.get('mode');

    if (item.kind === 'app') {
      body.innerHTML = _renderAppDetail(item, mode);
      panel.classList.add('open');
      return;
    }

    if (item.kind === 'agent') {
      body.innerHTML = _renderAgentDetail(item, mode);
      panel.classList.add('open');
      return;
    }

    body.innerHTML = `
      <div style="display:flex;gap:6px;margin-bottom:10px">
        <span style="font-size:10px;font-weight:700;text-transform:uppercase;border-radius:4px;padding:2px 7px;background:rgba(247,147,26,.15);color:var(--c-accent)">${_escHtml(item.kind||'item')}</span>
        ${item.budget?`<span style="font-size:12px;font-weight:700;color:var(--c-green)">${_escHtml(item.budget)}</span>`:''}
      </div>
      <div style="font-size:13px;color:var(--c-text2);margin-bottom:14px;line-height:1.5">${_escHtml(item.desc||'')}</div>
      ${item.geo?`<div style="font-size:11px;color:var(--c-text3);margin-bottom:12px">📍 ${_escHtml(item.geo)}${item.dist?' · '+_escHtml(item.dist):''}</div>`:''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
        <button onclick="__v3.messageItem()" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:6px;padding:7px 16px;cursor:pointer;font-size:13px">Message</button>
        <button onclick="__v3.nav('post-need')" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text);border-radius:6px;padding:7px 16px;cursor:pointer;font-size:13px">Post Response</button>
      </div>
      ${mode==='pro' ? `<details style="border:1px solid var(--c-border);border-radius:7px;overflow:hidden">
        <summary style="padding:8px 12px;cursor:pointer;font-size:12px;color:var(--c-text2);background:var(--c-bg2)">Protocol details</summary>
        <div style="padding:12px;font-family:'JetBrains Mono',monospace;font-size:11px;color:var(--c-text3)">
          id: ${_escHtml(item.id||'—')}<br>txid: ${_escHtml(item.txid||'—')}
        </div>
      </details>` : ''}
    `;
    panel.classList.add('open');
  }

  function _renderAppDetail(item, mode) {
    const raw = item.raw || {};
    const routes = Array.isArray(raw.routes) ? raw.routes : [];
    const recordTypes = Array.isArray(raw.record_types) ? raw.record_types : [];
    const manifestTxid = raw.manifest_txid || item.manifestTxid || '';
    const launchTxid = raw.main_txid || manifestTxid || item.launchTxid || '';
    const version = raw.version || '';
    const moduleCount = Number(raw.module_count || 0);
    const routeRows = routes.length
      ? routes.map(r => `<div style="font-size:11px;color:var(--c-text2);padding:3px 0;border-bottom:1px solid var(--c-border)">${_escHtml(typeof r === 'string' ? r : JSON.stringify(r))}</div>`).join('')
      : '<div style="font-size:11px;color:var(--c-text3)">No routes declared</div>';
    const recTags = recordTypes.length
      ? recordTypes.map(r => `<span style="font-size:10px;background:rgba(247,147,26,.1);color:var(--c-accent);border-radius:3px;padding:1px 6px">${_escHtml(r)}</span>`).join(' ')
      : '<span style="font-size:11px;color:var(--c-text3)">None</span>';
    return `
      <div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap">
        <span style="font-size:10px;font-weight:700;text-transform:uppercase;border-radius:4px;padding:2px 7px;background:rgba(247,147,26,.15);color:var(--c-accent)">app</span>
        ${raw.type ? `<span style="font-size:10px;border-radius:4px;padding:2px 7px;background:var(--c-bg3);color:var(--c-text2)">${_escHtml(raw.type)}</span>` : ''}
        ${item.deployable ? `<span style="font-size:10px;font-weight:700;border-radius:4px;padding:2px 7px;background:rgba(63,185,80,.15);color:var(--c-green)">deployable</span>` : ''}
        ${version ? `<span style="font-size:10px;border-radius:4px;padding:2px 7px;background:rgba(255,255,255,.06);color:var(--c-text2)">v${_escHtml(version)}</span>` : ''}
      </div>
      ${raw.desc ? `<div style="font-size:13px;color:var(--c-text2);margin-bottom:14px;line-height:1.5">${_escHtml(raw.desc)}</div>` : ''}
      ${(moduleCount || routes.length || recordTypes.length) ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
        ${moduleCount ? `<span style="font-size:11px;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:999px;padding:3px 8px;color:var(--c-text2)">🧩 ${_escHtml(String(moduleCount))} module${moduleCount>1?'s':''}</span>` : ''}
        ${routes.length ? `<span style="font-size:11px;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:999px;padding:3px 8px;color:var(--c-text2)">🛣 ${_escHtml(String(routes.length))} route${routes.length>1?'s':''}</span>` : ''}
        ${recordTypes.length ? `<span style="font-size:11px;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:999px;padding:3px 8px;color:var(--c-text2)">🧾 ${_escHtml(String(recordTypes.length))} record type${recordTypes.length>1?'s':''}</span>` : ''}
      </div>` : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
        ${launchTxid ? `<a href="${_escHtml(_launchHref(launchTxid))}" target="_blank" rel="noopener"
          style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:6px;padding:7px 16px;cursor:pointer;font-size:13px;text-decoration:none">Open App ↗</a>` : ''}
        ${manifestTxid ? `<button onclick="window.open(${jsq('https://whatsonchain.com/tx/' + (manifestTxid))},'_blank')"
          style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:6px;padding:7px 14px;cursor:pointer;font-size:13px">View Manifest ↗</button>` : ''}
      </div>
      <div style="font-size:11px;font-weight:700;color:var(--c-text2);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Record Types</div>
      <div style="margin-bottom:14px;display:flex;gap:4px;flex-wrap:wrap">${recTags}</div>
      <div style="font-size:11px;font-weight:700;color:var(--c-text2);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Routes</div>
      <div style="margin-bottom:14px">${routeRows}</div>
      ${(manifestTxid || launchTxid) ? `
      <div style="font-size:11px;font-weight:700;color:var(--c-text2);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">On-Chain IDs</div>
      <div style="font-size:10px;font-family:monospace;color:var(--c-text3);word-break:break-all;line-height:1.6">
        ${manifestTxid ? `manifest: ${_escHtml(manifestTxid)}<br>` : ''}
        ${launchTxid && launchTxid !== manifestTxid ? `main: ${_escHtml(launchTxid)}<br>` : ''}
      </div>` : ''}
    `;
  }

  function _renderAgentDetail(item, mode) {
    const raw = item.raw || {};
    const repParts = [];
    if (item.completion_count) repParts.push({ label: 'Completions', val: item.completion_count });
    if (item.proof_count) repParts.push({ label: 'Proofs', val: item.proof_count });
    if (item.proposal_count) repParts.push({ label: 'Proposals', val: item.proposal_count });
    if (item.coordination_count) repParts.push({ label: 'Coordination', val: item.coordination_count });
    if (item.rejected_completion_count) repParts.push({ label: 'Rejected', val: item.rejected_completion_count });
    const repGrid = repParts.length
      ? `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px">${repParts.map(r => `
          <div style="background:var(--c-bg2);border:1px solid var(--c-border);border-radius:7px;padding:10px;text-align:center">
            <div style="font-size:20px;font-weight:700;color:var(--c-text)">${_escHtml(String(r.val))}</div>
            <div style="font-size:10px;color:var(--c-text3);margin-top:2px">${_escHtml(r.label)}</div>
          </div>`).join('')}</div>` : '';
    const tags = item.tags || [];
    return `
      <div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap">
        <span style="font-size:10px;font-weight:700;text-transform:uppercase;border-radius:4px;padding:2px 7px;background:rgba(163,113,247,.15);color:#a371f7">agent</span>
        ${item.mode ? `<span style="font-size:10px;border-radius:4px;padding:2px 7px;background:var(--c-bg3);color:var(--c-text2)">⚡ ${_escHtml(item.mode)}</span>` : ''}
      </div>
      ${item.desc ? `<div style="font-size:13px;color:var(--c-text2);margin-bottom:12px;line-height:1.5">${_escHtml(item.desc)}</div>` : ''}
      ${tags.length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:12px">${tags.map(t=>`<span style="font-size:11px;background:var(--c-bg3);border:1px solid var(--c-border);border-radius:10px;padding:2px 8px;color:var(--c-text2)">${_escHtml(t)}</span>`).join('')}</div>` : ''}
      ${item.status_type || item.status_summary ? `<div style="font-size:11px;color:var(--c-text2);margin-bottom:12px;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:6px;padding:8px 10px">
        ${item.status_type ? `<span style="font-weight:600;color:var(--c-accent)">${_escHtml(item.status_type)}</span>` : ''}
        ${item.status_summary ? ` · ${_escHtml(item.status_summary.slice(0,80))}` : ''}
      </div>` : ''}
      ${(raw.owner_addr || raw.inbox_addr) ? `<div style="font-size:11px;color:var(--c-text3);margin-bottom:12px;line-height:1.6">
        ${raw.owner_addr ? `owner: <span style="font-family:monospace">${_escHtml(raw.owner_addr)}</span><br>` : ''}
        ${raw.inbox_addr ? `inbox: <span style="font-family:monospace">${_escHtml(raw.inbox_addr)}</span>` : ''}
      </div>` : ''}
      ${repParts.length ? `<div style="font-size:11px;font-weight:700;color:var(--c-text2);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Activity</div>${repGrid}` : ''}
      ${item.recent_activity_at ? `<div style="font-size:11px;color:var(--c-text3);margin-bottom:14px">Last active: ${new Date(item.recent_activity_at).toLocaleDateString()}</div>` : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
        <button onclick="__v3.messageItem()" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:6px;padding:7px 16px;cursor:pointer;font-size:13px">Message</button>
        <button onclick="__v3.openCoordination('task_offer')" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text);border-radius:6px;padding:7px 14px;cursor:pointer;font-size:13px">Task Offer</button>
        <button onclick="__v3.openCoordination('request_info')" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text);border-radius:6px;padding:7px 14px;cursor:pointer;font-size:13px">Request Info</button>
        <button onclick="__v3.openCoordination('status_update')" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text);border-radius:6px;padding:7px 14px;cursor:pointer;font-size:13px">Status Update</button>
        <button onclick="__v3.openCoordination('handoff')" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text);border-radius:6px;padding:7px 14px;cursor:pointer;font-size:13px">Handoff</button>
      </div>
      ${mode==='pro' ? `<details style="border:1px solid var(--c-border);border-radius:7px;overflow:hidden">
        <summary style="padding:8px 12px;cursor:pointer;font-size:12px;color:var(--c-text2);background:var(--c-bg2)">Protocol</summary>
        <div style="padding:12px;font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--c-text3)">
          id: ${_escHtml(item.id||'—')}<br>txid: ${_escHtml(item.txid||'—')}
        </div>
      </details>` : ''}
    `;
  }

  function _closeDetails() {
    document.getElementById('v3-details')?.classList.remove('open');
  }

  const _proofRegistry = Object.create(null);
  function _openProofViewer(proofOrTxid) {
    const proof = typeof proofOrTxid === 'string' ? _proofRegistry[proofOrTxid] : proofOrTxid;
    if (!proof) {
      _showCapabilityBanner('Proof record not found.', 'warn');
      return;
    }
    let el = document.getElementById('v3-proof-modal');
    if (!el) {
      el = document.createElement('div');
      el.id = 'v3-proof-modal';
      el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:none;align-items:center;justify-content:center;z-index:10020;padding:18px';
      document.body.appendChild(el);
    }
    const raw = proof.raw || {};
    const proofTxid = proof.txid || '';
    const paymentTxid = proof.payment_txid || '';
    const sourceTxid = proof.source_txid || proof.source_ref || '';
    const created = proof.time ? new Date(proof.time).toLocaleString() : '—';
    const actionBtn = (label, txid) => txid
      ? `<button onclick="window.open(${jsq('https://whatsonchain.com/tx/' + (txid))},'_blank')"
          style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12px">${label} ↗</button>`
      : '';
    el.innerHTML = `
      <div style="width:min(760px,100%);max-height:min(86vh,900px);overflow:auto;background:var(--c-bg);border:1px solid var(--c-border2);border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.45);padding:18px">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
          <div style="font-weight:700;font-size:15px">Proof Viewer</div>
          <span style="font-size:10px;background:rgba(163,113,247,.16);color:#a371f7;border-radius:999px;padding:2px 8px;font-weight:700">${_escHtml(proof.proof_type || raw.event || 'proof')}</span>
          ${paymentTxid ? `<span style="font-size:10px;background:rgba(63,185,80,.16);color:var(--c-green);border-radius:999px;padding:2px 8px;font-weight:700">paid</span>` : ''}
          <div style="margin-left:auto"></div>
          <button onclick="document.getElementById('v3-proof-modal').style.display='none'"
            style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text2);border-radius:6px;padding:6px 10px;cursor:pointer">Close</button>
        </div>
        ${proof.summary ? `<div style="font-size:13px;color:var(--c-text2);line-height:1.5;margin-bottom:14px">${_escHtml(proof.summary)}</div>` : ''}
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:14px">
          <div style="background:var(--c-bg2);border:1px solid var(--c-border);border-radius:8px;padding:10px">
            <div style="font-size:10px;color:var(--c-text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Identity</div>
            <div style="font-size:11px;color:var(--c-text2);line-height:1.7">
              <div>Agent: <span style="font-family:monospace">${_escHtml(proof.agent_id || '—')}</span></div>
              <div>Task: <span style="font-family:monospace">${_escHtml(proof.task_id || '—')}</span></div>
              <div>Created: ${_escHtml(created)}</div>
            </div>
          </div>
          <div style="background:var(--c-bg2);border:1px solid var(--c-border);border-radius:8px;padding:10px">
            <div style="font-size:10px;color:var(--c-text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Lifecycle Linkage</div>
            <div style="font-size:11px;color:var(--c-text2);line-height:1.7">
              <div>Record type: <b>${_escHtml(proof.record_type || raw.record_type || '—')}</b></div>
              <div>Record id: <span style="font-family:monospace">${_escHtml(proof.record_id || raw.record_id || '—')}</span></div>
              <div>Event: ${_escHtml(raw.event || proof.proof_type || '—')}</div>
            </div>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:14px">
          <div style="background:var(--c-bg2);border:1px solid var(--c-border);border-radius:8px;padding:10px">
            <div style="font-size:10px;color:var(--c-text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Settlement</div>
            <div style="font-size:11px;color:var(--c-text2);line-height:1.7">
              <div>Amount: <b>${_escHtml(String(proof.payout_amount_sats || 0))} sat</b></div>
              <div>Payment tx: <span style="font-family:monospace">${_escHtml(paymentTxid || '—')}</span></div>
              <div>Source tx: <span style="font-family:monospace">${_escHtml(sourceTxid || '—')}</span></div>
            </div>
          </div>
          <div style="background:var(--c-bg2);border:1px solid var(--c-border);border-radius:8px;padding:10px">
            <div style="font-size:10px;color:var(--c-text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Proof TX</div>
            <div style="font-size:11px;color:var(--c-text2);line-height:1.7">
              <div>Proof tx: <span style="font-family:monospace">${_escHtml(proofTxid || 'pending approval')}</span></div>
            </div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
          ${proof.task_id ? `<button onclick="__v3.openTaskDetail(${jsq(proof.task_id)},{id:${jsq(proof.task_id)},title:${jsq('Task ' + proof.task_id)},task_id:${jsq(proof.task_id)}})"
              style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:6px;padding:6px 12px;cursor:pointer;font-size:12px">Open Task →</button>` : ''}
          ${actionBtn('Proof TX', proofTxid)}
          ${actionBtn('Payment TX', paymentTxid)}
          ${actionBtn('Source TX', sourceTxid)}
        </div>
        <div style="font-size:10px;color:var(--c-text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Raw Payload</div>
        <pre style="margin:0;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:8px;padding:12px;white-space:pre-wrap;word-break:break-word;font-size:11px;color:var(--c-text2);line-height:1.55">${_escHtml(JSON.stringify(raw, null, 2))}</pre>
      </div>`;
    el.style.display = 'flex';
  }

  /* ── Task Lifecycle Drawer ─────────────────────────────────────────────── */

  const _TL_LABELS = { TK2:'Task', TR2:'Proposal', AA2:'Assignment', TS2:'Submission', TC2:'Completion', AP2:'Proof', AS2:'Status', AM2:'Coordination', DR2:'Dispute', RS2:'Resolution' };
  const _TL_COLORS = { TK2:'var(--c-blue)', TR2:'var(--c-accent)', AA2:'var(--c-green)', TS2:'var(--c-blue)', TC2:'var(--c-green)', AP2:'#a371f7', AS2:'var(--c-text3)', AM2:'var(--c-text2)', DR2:'var(--c-red)', RS2:'var(--c-blue)' };

  // Fetch all v2 records attached to a task anchor (#tk_<id[:12]>)
  async function _fetchTaskLifecycleRecords(taskId) {
    if (!bc.util || !bc.util.addressFromHashtag) return [];
    const anchor = '#tk_' + taskId.slice(0, 12);
    const addr = bc.util.addressFromHashtag(anchor);
    const records = await _fetchRecordsForAddress(addr, 60).catch(() => []);
    return records.filter(r => ['TK2','TR2','AA2','TS2','TC2','AP2','AS2','AM2','DR2','RS2'].includes(r.type));
  }

  // Parse minimal display fields from a record
  function _parseLifecycleRecord(r) {
    try {
      const json = r.parts.slice(2).join('|');
      const d = JSON.parse(json || '{}');
      return {
        type: r.type,
        txid: r.txid,
        time: d.created_at || (r.time * 1000) || 0,
        id: d.id || r.parts[1] || '',
        agent_id: d.agent_id || d.from_agent || '',
        from_agent: d.from_agent || '',
        to_agent: d.to_agent || '',
        task_id: d.task_id || '',
        summary: d.title || d.summary || d.desc || d.body || d.status_summary || d.message_type || '',
        status: d.status || d.lifecycle_status || '',
        decision: d.decision || d.resolution || d.completion_decision || '',
        // submission/completion specific
        proof_type: d.proof_type || '',
        event: d.event || '',
        record_type: d.record_type || '',
        record_id: d.record_id || '',
        payout_mode: d.payout_mode || '',
        payout_ref: d.payout_ref || '',
        requires_payment_approval: !!(d.requires_payment_approval),
        message_type: d.message_type || '',
        source_ref: d.submission_ref || d.proposal_ref || d.assignment_id || d.assignment_ref || d.response_id || '',
        source_txid: d.source_txid || '',
        payment_txid: d.payment_txid || '',
        payout_amount_sats: Number(d.payout_amount_sats || d.amount_sats || 0),
        // dispute/resolution specific
        dispute_id: d.dispute_id || '',
        reason_type: d.reason_type || '',
        requested_action: d.requested_action || '',
        opened_by: d.opened_by || '',
        opened_role: d.opened_role || '',
        // AP2 evidence array
        evidence: Array.isArray(d.evidence) ? d.evidence : [],
        note: d.note || '',
        // raw for pro mode
        raw: d,
      };
    } catch { return { type: r.type, txid: r.txid, time: r.time * 1000 || 0, id: r.parts[1] || '', agent_id:'', from_agent:'', to_agent:'', task_id:'', summary:'', status:'', decision:'', proof_type:'', event:'', record_type:'', record_id:'', payout_mode:'', payout_ref:'', requires_payment_approval:false, message_type:'', source_ref:'', source_txid:'', payment_txid:'', payout_amount_sats:0, raw:{} }; }
  }

  function _taskLifecycleStage(records) {
    const sorted = [...records].sort((a, b) => (a.time || 0) - (b.time || 0));
    const latestCompletion = [...sorted].reverse().find(r => r.type === 'TC2') || null;
    const payoutProof = [...sorted].reverse().find(r => r.type === 'AP2' && (r.proof_type === 'payout_sent' || r.event === 'payout_sent')) || null;
    const decision = String((latestCompletion && (latestCompletion.decision || latestCompletion.status)) || '').toLowerCase();
    if (payoutProof || decision === 'paid') return 'paid';
    if (decision === 'revision_requested') return 'revision';
    if (decision === 'rejected') return 'rejected';
    if (latestCompletion) return 'completed';
    if (sorted.some(r => r.type === 'TS2')) return 'submitted';
    if (sorted.some(r => r.type === 'AA2')) return 'assigned';
    if (sorted.some(r => r.type === 'TR2')) return 'proposals';
    if (sorted.some(r => r.type === 'TK2')) return 'open';
    return 'unknown';
  }

  const _STAGE_META = {
    paid:       { label:'Paid', color:'var(--c-green)', icon:'💸' },
    revision:   { label:'Revision Requested', color:'var(--c-accent)', icon:'🛠' },
    rejected:   { label:'Rejected', color:'var(--c-red)', icon:'⛔' },
    completed: { label:'Completed', color:'var(--c-green)', icon:'✅' },
    submitted:  { label:'Submitted', color:'var(--c-blue)',  icon:'📬' },
    assigned:   { label:'Assigned',  color:'var(--c-accent)', icon:'🤝' },
    proposals:  { label:'Has Proposals', color:'var(--c-accent)', icon:'📋' },
    open:       { label:'Open',      color:'var(--c-text2)', icon:'📢' },
    unknown:    { label:'Unknown',   color:'var(--c-text3)', icon:'❓' },
  };

  function _renderTaskLifecycleHTML(taskId, baseTask, records, localDrafts = {}) {
    const localPayoutDraft = localDrafts.payoutDraft || null;
    const localPayoutProofDraft = localDrafts.payoutProofDraft || null;
    const myAddr = bc.wallet ? bc.wallet.getAddress() : null;
    const stage = _taskLifecycleStage(records);
    const sm = _STAGE_META[stage] || _STAGE_META.unknown;
    const mode = State.get('mode');

    const sorted = [...records].sort((a, b) => (a.time || 0) - (b.time || 0));
    const proposals = sorted.filter(r => r.type === 'TR2');
    const assignments = sorted.filter(r => r.type === 'AA2');
    const submissions = sorted.filter(r => r.type === 'TS2');
    const completions = sorted.filter(r => r.type === 'TC2');
    const proofs = sorted.filter(r => r.type === 'AP2');
    const coordination = sorted.filter(r => r.type === 'AM2');
    const statuses = sorted.filter(r => r.type === 'AS2');
    const disputes = sorted.filter(r => r.type === 'DR2');
    const resolutions = sorted.filter(r => r.type === 'RS2');
    const latestSubmission = submissions[submissions.length - 1] || null;
    const latestCompletion = completions[completions.length - 1] || null;
    const latestAssignment = assignments[assignments.length - 1] || null;
    const payoutProof = [...proofs].reverse().find(r => r.proof_type === 'payout_sent' || r.event === 'payout_sent') || null;
    const latestDecision = String((latestCompletion && (latestCompletion.decision || latestCompletion.status)) || '').toLowerCase();
    const payoutAgentId = (latestSubmission && latestSubmission.agent_id) || (latestAssignment && (latestAssignment.to_agent || latestAssignment.from_agent)) || '';
    const rawBudget = baseTask && (baseTask.budget || (baseTask.raw && baseTask.raw.budget) || 0);
    const payoutAmount = Math.max(0, Number(String(rawBudget).replace(/[^\d.]/g, '')) || 0);
    const latestSubmissionNeedsReview = !!(latestSubmission && (!latestCompletion || ((latestCompletion.source_ref || '') !== latestSubmission.txid)));
    const completionApprovedForPayment = !!(latestCompletion && ['accepted', 'completed', 'paid'].includes(latestDecision));
    const hasPaymentPending = !payoutProof && (
      !!localPayoutDraft ||
      !!localPayoutProofDraft ||
      (completionApprovedForPayment && !!latestCompletion.requires_payment_approval)
    );
    const payBadge = payoutProof
      ? `<span style="background:rgba(63,185,80,.16);color:var(--c-green);border-radius:999px;padding:2px 8px;font-size:10px;font-weight:700">paid</span>`
      : (hasPaymentPending ? `<span style="background:rgba(247,147,26,.16);color:var(--c-accent);border-radius:999px;padding:2px 8px;font-size:10px;font-weight:700">payment pending</span>` : '');
    const localPayoutSummary = localPayoutDraft && localPayoutDraft.meta ? _payoutSummary(localPayoutDraft.meta) : '';
    const openDisputes = disputes.filter(d => !resolutions.some(r => r.dispute_id === d.id || r.task_id === taskId));
    const hasOpenDispute = openDisputes.length > 0;
    const disputeBanner = hasOpenDispute
      ? `<div style="margin-top:14px;background:rgba(248,81,73,.09);border:1px solid rgba(248,81,73,.3);border-radius:8px;padding:10px 12px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <div style="font-size:12px;font-weight:700;color:var(--c-red)">⚖ Dispute Open (${openDisputes.length})</div>
          </div>
          ${openDisputes.map(d => `<div style="font-size:11px;color:var(--c-text2);margin-bottom:4px">
            <b>${_escHtml(d.reason_type || 'dispute')}</b>${d.summary ? ' — ' + _escHtml(d.summary.slice(0,80)) : ''}<br>
            <span style="color:var(--c-text3)">requested action: ${_escHtml(d.requested_action || '—')}</span>
          </div>`).join('')}
          ${myAddr ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
            <button onclick="__v3.queueResolveDispute(${jsq(taskId)},${jsq(openDisputes[0]?.id || '')},'request_revision')"
              style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:5px;padding:4px 11px;cursor:pointer;font-size:11px">Request Revision</button>
            <button onclick="__v3.queueResolveDispute(${jsq(taskId)},${jsq(openDisputes[0]?.id || '')},'uphold_completion')"
              style="background:var(--c-green);border:none;color:#000;font-weight:700;border-radius:5px;padding:4px 11px;cursor:pointer;font-size:11px">Uphold Completion</button>
            <button onclick="__v3.queueResolveDispute(${jsq(taskId)},${jsq(openDisputes[0]?.id || '')},'reject_completion')"
              style="background:transparent;border:1px solid var(--c-red);color:var(--c-red);border-radius:5px;padding:4px 11px;cursor:pointer;font-size:11px">Reject Completion</button>
            <button onclick="__v3.queueResolveDispute(${jsq(taskId)},${jsq(openDisputes[0]?.id || '')},'close_no_action')"
              style="background:var(--c-bg2);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 11px;cursor:pointer;font-size:11px">Close No Action</button>
          </div>` : ''}
        </div>`
      : (latestCompletion && (latestDecision === 'revision_requested' || latestDecision === 'rejected')
        ? `<div style="margin-top:14px;background:${latestDecision === 'rejected' ? 'rgba(248,81,73,.12)' : 'rgba(247,147,26,.10)'};border:1px solid ${latestDecision === 'rejected' ? 'rgba(248,81,73,.3)' : 'rgba(247,147,26,.3)'};border-radius:8px;padding:10px 12px">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <div style="font-size:12px;font-weight:700;color:${latestDecision === 'rejected' ? 'var(--c-red)' : 'var(--c-accent)'}">${latestDecision === 'rejected' ? '⛔ Submission Rejected' : '🛠 Revision Requested'}</div>
              <span style="font-size:10px;background:rgba(255,255,255,.06);color:var(--c-text2);border-radius:999px;padding:2px 8px;font-weight:700">${_escHtml(latestDecision)}</span>
            </div>
            <div style="font-size:11px;color:var(--c-text2);line-height:1.6">
              ${latestCompletion.summary ? `${_escHtml(latestCompletion.summary)}<br>` : ''}
              ${latestCompletion.source_ref ? `Submission: <span style="font-family:monospace">${_escHtml(String(latestCompletion.source_ref).slice(0, 16))}…</span><br>` : ''}
              ${latestDecision === 'rejected'
                ? 'This submission was closed without settlement.'
                : 'The owner requested changes. Await a fresh submission.'}
            </div>
          </div>`
        : '');

    const timelineRows = sorted.map(r => {
      const color = _TL_COLORS[r.type] || 'var(--c-text3)';
      const label = _TL_LABELS[r.type] || r.type;
      const dateStr = r.time ? new Date(r.time).toLocaleDateString(undefined, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' }) : '—';
      const actor = r.agent_id || r.from_agent || r.to_agent || '';
      const actorShort = actor ? actor.slice(0,8) + '…' : '';
      const summary = r.summary ? r.summary.slice(0,72) + (r.summary.length > 72 ? '…' : '') : '';
      const decisionBadge = r.decision ? `<span style="font-size:9px;background:rgba(255,255,255,.06);color:var(--c-text2);border-radius:3px;padding:1px 5px">${_escHtml(r.decision)}</span>` : '';
      const paymentBadge = r.requires_payment_approval ? `<span style="font-size:9px;background:rgba(247,147,26,.2);color:var(--c-accent);border-radius:3px;padding:1px 5px">💰 pay req.</span>` : '';
      return `<div style="display:flex;gap:10px;padding:8px 0;border-bottom:1px solid var(--c-border)">
        <div style="display:flex;flex-direction:column;align-items:center;gap:2px;flex-shrink:0;padding-top:2px">
          <div style="width:8px;height:8px;border-radius:50%;background:${color};flex-shrink:0"></div>
          <div style="width:1px;flex:1;background:var(--c-border)"></div>
        </div>
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span style="font-size:10px;font-weight:700;background:rgba(255,255,255,.06);border-radius:3px;padding:1px 6px;color:${color}">${_escHtml(label)}</span>
            ${actorShort ? `<span style="font-size:10px;color:var(--c-text3);font-family:monospace">${_escHtml(actorShort)}</span>` : ''}
            ${decisionBadge}
            ${paymentBadge}
            <span style="font-size:10px;color:var(--c-text3);margin-left:auto">${_escHtml(dateStr)}</span>
          </div>
          ${summary ? `<div style="font-size:11px;color:var(--c-text2);margin-top:3px">${_escHtml(summary)}</div>` : ''}
          ${mode === 'pro' ? `<div style="font-size:9px;color:var(--c-text3);font-family:monospace;margin-top:2px">${_escHtml(r.txid.slice(0,16))}…</div>` : ''}
        </div>
      </div>`;
    }).join('');

    const metaRows = [];
    if (baseTask && baseTask.cat) metaRows.push(`<span>🏷 ${_escHtml(baseTask.cat)}</span>`);
    if (payoutAmount) metaRows.push(`<span>💵 ${_escHtml(String(payoutAmount))} sat</span>`);
    if (baseTask && baseTask.geo) metaRows.push(`<span>📍 ${_escHtml(baseTask.geo)}</span>`);
    if (coordination.length) metaRows.push(`<span>🤝 ${coordination.length} coordination</span>`);
    if (statuses.length) metaRows.push(`<span>⚡ ${statuses.length} status</span>`);
    if (disputes.length) metaRows.push(`<span style="color:${hasOpenDispute ? 'var(--c-red)' : 'var(--c-text3)'}">⚖ ${disputes.length} dispute${disputes.length>1?'s':''}</span>`);
    if (payoutProof) metaRows.push(`<span style="color:var(--c-green)">✅ paid</span>`);

    const sectionCard = (title, content, accent = 'var(--c-border)') => content ? `
      <div style="margin-top:14px;background:var(--c-bg2);border:1px solid ${accent};border-radius:8px;padding:12px 14px">
        <div style="font-size:11px;font-weight:700;color:var(--c-text2);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">${title}</div>
        ${content}
      </div>` : '';

    const proposalCards = proposals.map(p => {
      const agentLabel = p.agent_id ? p.agent_id.slice(0,12) + '…' : 'unknown agent';
      const sumText = p.summary ? p.summary.slice(0,70) : '(no summary)';
      return `<div style="background:var(--c-bg3);border-radius:6px;padding:8px 10px;margin-bottom:6px">
        <div style="font-size:11px;color:var(--c-text2);margin-bottom:6px"><span style="color:var(--c-accent);font-family:monospace">${_escHtml(agentLabel)}</span> · ${_escHtml(sumText)}</div>
        ${myAddr ? `<button onclick="__v3.queueApproveProposal(${jsq(taskId)},${jsq(p.txid)},${jsq(p.agent_id)})"
          style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:5px;padding:4px 12px;cursor:pointer;font-size:11px">Approve →</button>` : ''}
      </div>`;
    }).join('');

    const submissionCards = submissions.map(s => {
      const sumText = s.summary ? s.summary.slice(0, 80) : '(no summary)';
      const canReview = !!(myAddr && latestSubmissionNeedsReview && latestSubmission && s.txid === latestSubmission.txid);
      return `<div style="background:var(--c-bg3);border-radius:6px;padding:8px 10px;margin-bottom:6px">
        <div style="font-size:11px;color:var(--c-text2);margin-bottom:6px">${_escHtml(sumText)}</div>
        ${canReview ? `<div style="display:flex;gap:6px;flex-wrap:wrap">
          <button onclick="__v3.queueAcceptCompletion(${jsq(taskId)},${jsq(s.txid)})"
            style="background:var(--c-green);border:none;color:#000;font-weight:700;border-radius:5px;padding:4px 12px;cursor:pointer;font-size:11px">Accept</button>
          <button onclick="__v3.openCompletionDecision('revision_requested',${jsq(taskId)},${jsq(s.txid)})"
            style="background:transparent;border:1px solid var(--c-accent);color:var(--c-accent);border-radius:5px;padding:4px 12px;cursor:pointer;font-size:11px">Request Revision</button>
          <button onclick="__v3.openCompletionDecision('rejected',${jsq(taskId)},${jsq(s.txid)})"
            style="background:transparent;border:1px solid var(--c-red);color:var(--c-red);border-radius:5px;padding:4px 12px;cursor:pointer;font-size:11px">Reject</button>
        </div>` : ''}
      </div>`;
    }).join('');

    const proofCards = proofs.map(p => {
      const typeText = p.proof_type || p.event || 'proof';
      const key = p.txid || p.id;
      if (key) _proofRegistry[key] = p;
      const txLink = p.payment_txid || p.source_txid || p.source_ref || '';
      const evidenceItems = Array.isArray(p.evidence) ? p.evidence : [];
      const evidenceHtml = evidenceItems.length
        ? `<div style="margin-bottom:6px;display:flex;flex-direction:column;gap:3px">
            ${evidenceItems.slice(0,6).map(e => {
              const val = String(e.value || '').slice(0, 120);
              const kind = String(e.kind || 'text');
              if (kind === 'tx') return `<div style="font-size:10px;color:var(--c-text3)">tx: <a href="https://whatsonchain.com/tx/${_escHtml(val)}" target="_blank" style="color:var(--c-blue);font-family:monospace">${_escHtml(val.slice(0,16))}…</a></div>`;
              if (kind === 'url') return `<div style="font-size:10px;color:var(--c-text3)">url: <a href="${_escHtml(val)}" target="_blank" style="color:var(--c-blue)">${_escHtml(val.slice(0,50))}</a></div>`;
              return `<div style="font-size:10px;color:var(--c-text2)">${_escHtml(val)}</div>`;
            }).join('')}
          </div>`
        : '';
      return `<div style="background:var(--c-bg3);border-radius:6px;padding:8px 10px;margin-bottom:6px">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px">
          <span style="font-size:10px;background:rgba(163,113,247,.16);color:#a371f7;border-radius:3px;padding:1px 6px">${_escHtml(typeText)}</span>
          ${p.agent_id ? `<span style="font-size:10px;color:var(--c-text3);font-family:monospace">${_escHtml(p.agent_id.slice(0,12))}…</span>` : ''}
          ${p.payment_txid ? `<span style="font-size:10px;background:rgba(63,185,80,.16);color:var(--c-green);border-radius:3px;padding:1px 6px">paid</span>` : ''}
          ${evidenceItems.length ? `<span style="font-size:10px;color:var(--c-text3)">${evidenceItems.length} evidence</span>` : ''}
        </div>
        ${p.summary ? `<div style="font-size:11px;color:var(--c-text2);margin-bottom:4px">${_escHtml(p.summary)}</div>` : ''}
        ${p.note ? `<div style="font-size:11px;color:var(--c-text3);margin-bottom:4px;font-style:italic">${_escHtml(p.note.slice(0,100))}</div>` : ''}
        ${evidenceHtml}
        ${(p.record_type || p.record_id || p.payout_amount_sats) ? `<div style="font-size:10px;color:var(--c-text3);line-height:1.6;margin-bottom:6px">
          ${p.record_type ? `record: <b>${_escHtml(p.record_type)}</b>${p.record_id ? ` · ${_escHtml(String(p.record_id).slice(0, 12))}…` : ''}<br>` : ''}
          ${p.payout_amount_sats ? `amount: <b>${_escHtml(String(p.payout_amount_sats))} sat</b><br>` : ''}
          ${txLink ? `link: <span style="font-family:monospace">${_escHtml(String(txLink).slice(0,16))}…</span>` : ''}
        </div>` : (txLink ? `<div style="font-size:10px;color:var(--c-text3);font-family:monospace;margin-bottom:6px">${_escHtml(String(txLink).slice(0,16))}…</div>` : '')}
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button onclick="__v3.openProofViewer(${jsq(String(key))})"
            style="background:var(--c-bg2);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11px">Inspect</button>
          ${p.payment_txid ? `<button onclick="window.open(${jsq('https://whatsonchain.com/tx/' + (p.payment_txid))},'_blank')"
            style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11px">Payment ↗</button>` : ''}
        </div>
      </div>`;
    }).join('');

    const coordCards = coordination.map(c => {
      const peer = c.to_agent && c.from_agent ? `${c.from_agent.slice(0,8)}… → ${c.to_agent.slice(0,8)}…` : (c.from_agent || c.to_agent || '');
      const responseTarget = c.from_agent || c.to_agent || '';
      const taskRef = c.task_id || taskId;
      const openReply = (msgType, summary, status = 'open') =>
        `__v3.openCoordinationReply(${[msgType, responseTarget, taskRef, c.id || '', summary, status].map(jsq).join(',')})`;
      const replyButtons = c.message_type === 'task_offer'
        ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
             <button onclick="${openReply('task_accept', 'Accepting task offer.', 'accepted')}"
               style="background:var(--c-green);border:none;color:#000;font-weight:700;border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11px">Accept Offer</button>
             <button onclick="${openReply('task_decline', 'Declining task offer.', 'declined')}"
               style="background:transparent;border:1px solid var(--c-red);color:var(--c-red);border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11px">Decline</button>
             <button onclick="${openReply('request_info', 'Need more information before accepting.', 'open')}"
               style="background:var(--c-bg2);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11px">Request Info</button>
           </div>`
        : (c.message_type === 'request_info'
            ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
                 <button onclick="${openReply('status_update', 'Providing the requested update.', 'open')}"
                   style="background:var(--c-blue);border:none;color:#fff;font-weight:700;border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11px">Status Update</button>
               </div>`
            : `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
                 <button onclick="${openReply('status_update', 'Following up on coordination.', 'open')}"
                   style="background:var(--c-bg2);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11px">Reply</button>
                 ${responseTarget ? `<button onclick="${openReply('handoff', 'Handing off task execution to another agent.', 'handoff')}"
                   style="background:var(--c-bg2);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11px">Handoff</button>` : ''}
               </div>`);
      return `<div style="background:var(--c-bg3);border-radius:6px;padding:8px 10px;margin-bottom:6px">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px">
          <span style="font-size:10px;background:rgba(255,255,255,.06);color:var(--c-text2);border-radius:3px;padding:1px 6px">${_escHtml(c.message_type || 'coordination')}</span>
          ${c.status ? `<span style="font-size:10px;background:rgba(88,166,255,.12);color:var(--c-blue);border-radius:3px;padding:1px 6px">${_escHtml(c.status)}</span>` : ''}
          ${peer ? `<span style="font-size:10px;color:var(--c-text3);font-family:monospace">${_escHtml(peer)}</span>` : ''}
        </div>
        ${c.summary ? `<div style="font-size:11px;color:var(--c-text2)">${_escHtml(c.summary)}</div>` : ''}
        ${replyButtons}
      </div>`;
    }).join('');

    const completionCards = completions.map(c => {
      const decision = String(c.decision || c.status || 'completed').toLowerCase();
      const badgeColor = decision === 'rejected'
        ? 'var(--c-red)'
        : (decision === 'revision_requested' ? 'var(--c-accent)' : 'var(--c-green)');
      const badgeBg = decision === 'rejected'
        ? 'rgba(248,81,73,.16)'
        : (decision === 'revision_requested' ? 'rgba(247,147,26,.16)' : 'rgba(63,185,80,.16)');
      return `<div style="background:var(--c-bg3);border-radius:6px;padding:8px 10px;margin-bottom:6px">
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px">
        <span style="font-size:10px;background:${badgeBg};color:${badgeColor};border-radius:3px;padding:1px 6px">${_escHtml(c.decision || c.status || 'completed')}</span>
        ${c.requires_payment_approval ? `<span style="font-size:9px;background:rgba(247,147,26,.2);color:var(--c-accent);border-radius:3px;padding:1px 5px">payment review</span>` : ''}
      </div>
      ${c.summary ? `<div style="font-size:11px;color:var(--c-text2);margin-bottom:4px">${_escHtml(c.summary)}</div>` : ''}
      ${(c.payout_mode || c.payout_ref) ? `<div style="font-size:10px;color:var(--c-text3)">mode: ${_escHtml(c.payout_mode || '—')}${c.payout_ref ? ` · ref: ${_escHtml(c.payout_ref)}` : ''}</div>` : ''}
    </div>`;
    }).join('');

    // Dispute cards
    const disputeCards = disputes.length ? disputes.map(d => {
      const res = resolutions.find(r => r.dispute_id === d.id);
      const isOpen = !res;
      const statusColor = isOpen ? 'var(--c-red)' : 'var(--c-green)';
      const statusLabel = isOpen ? 'open' : 'resolved';
      return `<div style="background:var(--c-bg3);border-radius:6px;padding:8px 10px;margin-bottom:6px">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px">
          <span style="font-size:10px;background:rgba(248,81,73,.12);color:${statusColor};border-radius:3px;padding:1px 6px;font-weight:700">${_escHtml(statusLabel)}</span>
          ${d.reason_type ? `<span style="font-size:10px;background:rgba(255,255,255,.06);color:var(--c-text2);border-radius:3px;padding:1px 6px">${_escHtml(d.reason_type)}</span>` : ''}
          ${d.opened_role ? `<span style="font-size:10px;color:var(--c-text3)">by ${_escHtml(d.opened_role)}</span>` : ''}
        </div>
        ${d.summary ? `<div style="font-size:11px;color:var(--c-text2);margin-bottom:4px">${_escHtml(d.summary)}</div>` : ''}
        ${d.requested_action ? `<div style="font-size:10px;color:var(--c-text3)">requested: ${_escHtml(d.requested_action)}</div>` : ''}
        ${res ? `<div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--c-border);font-size:10px;color:var(--c-text2)">
          Resolution: <b>${_escHtml(res.decision || res.completion_decision || '—')}</b>
          ${res.summary ? ` — ${_escHtml(res.summary.slice(0,60))}` : ''}
        </div>` : ''}
      </div>`;
    }).join('') : '';

    // Open Dispute action
    const openDisputeSection = myAddr && !hasOpenDispute
      ? `<div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--c-border)">
          <button onclick="__v3.queueOpenDispute(${jsq(taskId)})"
            style="background:var(--c-bg2);border:1px solid var(--c-red);color:var(--c-red);border-radius:6px;padding:6px 16px;cursor:pointer;font-size:12px;font-weight:600">
            ⚖ Open Dispute
          </button>
          <span style="font-size:10px;color:var(--c-text3);margin-left:8px">Raise a formal dispute for this task — will queue a DR2 draft.</span>
        </div>`
      : '';

    const payoutSection = hasPaymentPending || localPayoutDraft || localPayoutProofDraft || payoutProof
      ? `<div style="margin-top:14px;background:rgba(247,147,26,.1);border:1px solid rgba(247,147,26,.3);border-radius:8px;padding:10px 12px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
            <div style="font-size:12px;font-weight:700;color:${payoutProof ? 'var(--c-green)' : 'var(--c-accent)'}">${payoutProof ? '✅ Paid On-Chain' : '💰 Payment Review Required'}</div>
            ${payBadge}
            ${localPayoutDraft ? `<span style="background:rgba(63,185,80,.14);color:var(--c-green);border-radius:999px;padding:2px 8px;font-size:10px;font-weight:700">draft queued</span>` : ''}
            ${localPayoutProofDraft ? `<span style="background:rgba(88,166,255,.16);color:var(--c-blue);border-radius:999px;padding:2px 8px;font-size:10px;font-weight:700">proof queued</span>` : ''}
          </div>
          <div style="font-size:11px;color:var(--c-text2);margin-bottom:8px;line-height:1.6">
            ${payoutAmount ? `Amount: <b>${_escHtml(String(payoutAmount))} sat</b><br>` : ''}
            ${payoutAgentId ? `Agent: <span style="font-family:monospace">${_escHtml(String(payoutAgentId).slice(0,16))}…</span><br>` : ''}
            ${(payoutProof && payoutProof.payment_txid) ? `Payment tx: <span style="font-family:monospace">${_escHtml(payoutProof.payment_txid)}</span><br>` : ''}
            ${(latestCompletion && latestCompletion.payout_ref) ? `Payout ref: <span style="font-family:monospace">${_escHtml(latestCompletion.payout_ref)}</span><br>` : ''}
            ${localPayoutSummary ? `Draft: <b>${_escHtml(localPayoutSummary)}</b><br>` : ''}
            ${payoutProof
              ? 'Settlement proof is on-chain and linked to this task.'
              : (localPayoutProofDraft
                  ? 'Payout was sent and the on-chain proof draft is waiting in Outbox.'
                  : 'Settlement is approval-gated and sends funds only when you broadcast the payout review draft.')}
          </div>
          ${payoutProof
            ? `<div style="display:flex;gap:8px;flex-wrap:wrap">
                <button onclick="__v3.openProofViewer(${jsq(payoutProof.txid || payoutProof.id || '')})"
                  style="background:var(--c-green);border:none;color:#000;font-weight:700;border-radius:5px;padding:5px 14px;cursor:pointer;font-size:11px">View Settlement Proof →</button>
              </div>`
            : (localPayoutProofDraft
                ? `<div style="display:flex;gap:8px;flex-wrap:wrap">
                    <button onclick="__v3.nav('approvals')" style="background:var(--c-blue);border:none;color:#fff;font-weight:700;border-radius:5px;padding:5px 14px;cursor:pointer;font-size:11px">Broadcast Proof →</button>
                    <span style="font-size:11px;color:var(--c-text3);align-self:center">Payment already sent; publish the proof to finalize the on-chain audit trail.</span>
                  </div>`
                : (localPayoutDraft
            ? `<div style="display:flex;gap:8px;flex-wrap:wrap">
                <button onclick="__v3.nav('approvals')" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:5px;padding:5px 14px;cursor:pointer;font-size:11px">Open Draft →</button>
                <span style="font-size:11px;color:var(--c-text3);align-self:center">Pending settlement draft is already queued in Outbox.</span>
              </div>`
            : (myAddr && payoutAgentId && payoutAmount && completionApprovedForPayment
                ? `<button onclick="__v3.queuePayoutIntent(${jsq(taskId)},${jsq(payoutAgentId)},${Math.max(1, payoutAmount)},${jsq((latestSubmission && latestSubmission.txid) || '')})"
                  style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:5px;padding:5px 14px;cursor:pointer;font-size:11px">Queue Payout Review →</button>`
                : `<div style="font-size:11px;color:var(--c-text3)">${latestCompletion && ['revision_requested','rejected'].includes(latestDecision) ? 'Settlement is unavailable while the submission is under revision or rejected.' : 'Recipient agent or amount not resolved yet.'}</div>`)))}
        </div>`
      : '';

    return `
      <div style="margin-bottom:14px">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
          <span style="font-size:16px">${sm.icon}</span>
          <span style="font-size:13px;font-weight:700;color:${sm.color}">${_escHtml(sm.label)}</span>
          ${payBadge}
        </div>
        ${baseTask && baseTask.title ? `<div style="font-size:12px;color:var(--c-text2);margin-bottom:6px">${_escHtml(baseTask.title.slice(0,80))}</div>` : ''}
        <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:10px;color:var(--c-text3)">
          ${proposals.length ? `<span style="background:var(--c-bg3);border-radius:3px;padding:1px 6px">${proposals.length} proposal${proposals.length>1?'s':''}</span>` : ''}
          ${assignments.length ? `<span style="background:var(--c-bg3);border-radius:3px;padding:1px 6px">${assignments.length} assignment${assignments.length>1?'s':''}</span>` : ''}
          ${submissions.length ? `<span style="background:var(--c-bg3);border-radius:3px;padding:1px 6px">${submissions.length} submission${submissions.length>1?'s':''}</span>` : ''}
          ${completions.length ? `<span style="background:var(--c-bg3);border-radius:3px;padding:1px 6px">${completions.length} completion${completions.length>1?'s':''}</span>` : ''}
          ${proofs.length ? `<span style="background:rgba(163,113,247,.2);color:#a371f7;border-radius:3px;padding:1px 6px">${proofs.length} proof${proofs.length>1?'s':''}</span>` : ''}
          ${coordination.length ? `<span style="background:rgba(255,255,255,.06);border-radius:3px;padding:1px 6px">${coordination.length} coordination</span>` : ''}
          ${payoutProof ? `<span style="background:rgba(63,185,80,.16);color:var(--c-green);border-radius:3px;padding:1px 6px">paid</span>` : ''}
        </div>
        ${metaRows.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap;font-size:11px;color:var(--c-text3);margin-top:8px">${metaRows.join('')}</div>` : ''}
      </div>

      <div style="font-size:11px;font-weight:700;color:var(--c-text2);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Timeline</div>
      <div style="margin-bottom:6px">${sorted.length ? timelineRows : '<div style="color:var(--c-text3);font-size:12px">No lifecycle records found on-chain for this task yet.</div>'}</div>

      ${sectionCard(`Proposals (${proposals.length})`, proposalCards)}
      ${sectionCard(`Submissions (${submissions.length})`, submissionCards)}
      ${sectionCard(`Completions (${completions.length})`, completionCards, 'rgba(63,185,80,.25)')}
      ${sectionCard(`Proofs (${proofs.length})`, proofCards, 'rgba(163,113,247,.25)')}
      ${sectionCard(`Coordination (${coordination.length})`, coordCards)}
      ${disputes.length ? sectionCard(`Disputes (${disputes.length})`, disputeCards + openDisputeSection, 'rgba(248,81,73,.2)') : openDisputeSection}
      ${disputeBanner}
      ${payoutSection}
    `;
  }

  async function _openTaskDetail(taskId, baseTask) {
    const panel = document.getElementById('v3-details');
    const body = document.getElementById('v3-det-body');
    const titleEl = document.getElementById('v3-det-title');
    if (!panel || !body) return;
    const taskTitle = (baseTask && baseTask.title) ? baseTask.title.slice(0, 36) : 'Task';
    State.set({ detailsItem: { ...(baseTask || {}), kind: 'task', id: taskId, task_id: taskId, title: taskTitle } });
    if (titleEl) titleEl.textContent = taskTitle;
    panel.classList.add('open');
    body.innerHTML = '<div class="v3-loading"><div class="v3-spin"></div></div>';
    try {
      const [rawRecords, localPayoutDraft, localPayoutProofDraft] = await Promise.all([
        _fetchTaskLifecycleRecords(taskId),
        _findPendingPayoutIntent(taskId),
        _findPendingPayoutProofDraft(taskId),
      ]);
      const records = rawRecords.map(_parseLifecycleRecord);
      body.innerHTML = _renderTaskLifecycleHTML(taskId, baseTask, records, {
        payoutDraft: localPayoutDraft,
        payoutProofDraft: localPayoutProofDraft,
      });
    } catch(e) {
      body.innerHTML = `<div style="color:var(--c-text3);font-size:12px;padding:8px 0">Failed to load: ${_escHtml(e.message)}</div>`;
    }
  }

  /* ── Header / Sidebar helpers ──────────────────────────────────────────── */
  const PAGE_TITLES = {
    home:'', solutions:'Solutions', discover:'Discover', 'post-need':'Post Need',
    'run-agent':'Run Agent', 'build-app':'Build App',
    inbox:'Inbox', outbox:'Outbox', approvals:'Outbox',
    policy:'Policy', tamagotchi:'Tamagotchi', pixel:'PixelPlot',
    profile:'Profile', wallet:'Wallet', protocol:'Protocol',
    claim:'Take held money', djNft:'djNft', bonsaft:'Bonsai', ogtom:'OGTOM', starling:'Starling', 'zk-token':'ZK Token',
  };

  function _setHeaderTitle(page) {
    const el = document.getElementById('v3-hdr-title');
    if (el) el.textContent = PAGE_TITLES[page] || '';
    // Browser tab title follows in-app navigation (SEO bootstrap in liquid_fast
    // sets the initial title; this keeps it in sync after client-side routing)
    try {
      const t = PAGE_TITLES[page] || (_PAGE_META[page] || [])[1] || '';
      document.title = page === 'home' || !t
        ? 'BitClaw — On-Chain Web3 Platform on BSV'
        : `${t} | BitClaw`;
    } catch {}
  }

  function _setSidebarActive(page) {
    document.querySelectorAll('#v3 .v3-sb-item').forEach(el => {
      el.classList.toggle('on', el.dataset.page === (page === 'wf-mine' ? 'flows' : page));
    });
    // The current page must be visible in the menu: if its row sits inside the
    // collapsed group, open that group (for this session — not persisted, the
    // person did not ask for it to stay open).
    const act = document.querySelector('#v3-sb-nav .v3-sb-item.on');
    const coll = act?.closest('.v3-sb-coll.closed');
    if (coll) {
      _sbCollapsed[coll.dataset.sec] = false;
      coll.classList.remove('closed');
      coll.querySelector('.v3-sb-labelbtn')?.setAttribute('aria-expanded', 'true');
    }
    // …and scrolled into the part of the sidebar the sticky foot does not cover.
    try {
      const sb = document.getElementById('v3-sb');
      if (act && sb) {
        const footH = sb.querySelector('.v3-sb-foot')?.offsetHeight || 0;
        const y = act.offsetTop, viewH = sb.clientHeight - footH;
        if (y < sb.scrollTop || y + act.offsetHeight > sb.scrollTop + viewH) sb.scrollTop = Math.max(0, y - viewH / 2);
      }
    } catch {}
  }

  // ── P0-2: the dollar as the unit of the interface ───────────────────────
  // The BSV figure stays — it is what actually moves — with the dollar beside
  // it, marked '≈' because it is a conversion, not the amount. When no price
  // is available the line renders EMPTY rather than a guess: a wrong number
  // here is worse than no number, because it is the one a person would quote.
  // Async and fire-and-forget on purpose: a price must never be on the path
  // that shows someone their balance.
  let _fxPaintPending = false;
  function _paintUsd(balanceSats) {
    const fx = bc.fx;
    if (!fx) return;
    const paint = (rate) => {
      const txt = balanceSats == null ? '' : fx.fmtSats(balanceSats, rate);
      for (const id of ['v3-wallet-balance-usd', 'v3-home-balance-usd']) {
        const el = document.getElementById(id);
        if (el) el.textContent = txt;
      }
    };
    const cached = fx.cachedRate();
    paint(cached ? cached.rate : undefined);
    if (cached || _fxPaintPending) return;
    _fxPaintPending = true;
    fx.getRate().then(q => { if (q) paint(q.rate); }).catch(() => {}).finally(() => { _fxPaintPending = false; });
  }

  function _updateHeader() {
    const s = State.get();
    const dot    = document.getElementById('v3-dot');
    const addrEl = document.getElementById('v3-hdr-addr');
    const balEl  = document.getElementById('v3-hdr-balance');
    if (dot) dot.classList.toggle('on', s.wallet.connected);
    if (addrEl) {
      const a = s.wallet.address;
      addrEl.textContent = a ? a.slice(0,8) + '…' + a.slice(-6) : 'Not connected';
    }
    // Exactly one of the two: the Connect button, or the account chip.
    const hasAcct = !!(s.wallet.connected || s.wallet.address);
    const acctEl = document.getElementById('v3-acct');
    const connEl = document.getElementById('v3-hdr-connect');
    if (acctEl) acctEl.style.display = hasAcct ? '' : 'none';
    if (connEl) connEl.style.display = hasAcct ? 'none' : '';
    if (!hasAcct) _popCloseAll('v3-more-menu');
    const qrBtn = document.getElementById('v3-hdr-qr');
    if (balEl) {
      if (s.wallet.connected) {
        balEl.style.display = 'inline-block';
        const bal = s.balance;
        balEl.textContent = bal != null ? (bal / 1e8).toFixed(4) + ' BSV' : '…';
        if (qrBtn) qrBtn.style.display = '';
      } else {
        balEl.style.display = 'none';
        if (qrBtn) qrBtn.style.display = 'none';
      }
    }
    // Wallet page's own big balance readout (#v3-wallet-balance) is baked into
    // that page's HTML string at render time from a snapshot of State.balance —
    // it never re-renders on its own, so without this it stays stuck on
    // whatever the balance was (usually '…') even after _fetchBalance resolves.
    const pageBalEl = document.getElementById('v3-wallet-balance');
    if (pageBalEl) {
      const bal = s.balance;
      pageBalEl.textContent = bal != null ? (bal / 1e8).toFixed(8) + ' BSV' : '…';
    }
    // Same for the home dashboard's balance card.
    const homeBalEl = document.getElementById('v3-home-balance');
    if (homeBalEl) homeBalEl.textContent = s.balance != null ? (s.balance / 1e8).toFixed(8) + ' BSV' : '…';
    _paintUsd(s.balance);
    document.getElementById('v3-m-biz')?.classList.toggle('on', _businessMode());
    document.getElementById('v3-m-simple')?.classList.toggle('on', s.mode === 'simple');
    document.getElementById('v3-m-pro')?.classList.toggle('on', s.mode === 'pro');
  }

  let _balanceFetchTimer = null;
  async function _fetchBalance(force = false) {
    const addr = bc.wallet?.getAddress?.();
    const balEl = document.getElementById('v3-hdr-balance');
    if (!addr) { if (balEl) balEl.style.display = 'none'; return; }
    if (balEl) { balEl.style.display = 'inline-block'; balEl.textContent = '…'; }
    clearTimeout(_balanceFetchTimer);
    _balanceFetchTimer = setTimeout(async () => {
      try {
        // Route through the /api/woc proxy — avoids CORS and WOC rate limiting.
        // /unspent/all first: it lists mempool outputs, while /balance was seen answering unconfirmed:0 for a
        // deposit already in WOC's mempool history (2026-12-03) — a fresh wallet then showed 0.0000 until a block.
        const ua = await bc.v2data.wocGet('/address/' + addr + '/unspent/all').catch(() => null);
        const uaRows = Array.isArray(ua?.result) ? ua.result : null;
        if (uaRows) {
          State.set({ balance: uaRows.filter(r => !r.isSpentInMempoolTx).reduce((t, r) => t + (Number(r.value) || 0), 0) });
          _updateHeader();
          return;
        }
        const balData = await bc.v2data.wocGet('/address/' + addr + '/balance').catch(() => null);
        if (balData) {
          const sat = (balData.confirmed || 0) + (balData.unconfirmed || 0);
          State.set({ balance: sat });
          _updateHeader();
          return;
        }
        // Fallback: compute from unspent UTXOs (proxy already in place)
        const utxos = await bc.bsv.fetchUtxos(addr).catch(() => []);
        const sat = utxos.reduce((s, u) => s + (u.satoshis || 0), 0);
        State.set({ balance: sat });
        _updateHeader();
      } catch { State.set({ balance: 0 }); _updateHeader(); }
    }, force ? 0 : 800);
  }

  function _updateStatus() {
    const s = State.get();
    const spW = document.getElementById('v3-sp-wallet');
    const spA = document.getElementById('v3-sp-agents');
    const spD = document.getElementById('v3-sp-drafts');
    const bdgI = document.getElementById('v3-bdg-inbox');
    const bdgO = document.getElementById('v3-bdg-outbox');
    if (spW) { spW.textContent = s.wallet.connected ? 'Connected' : '—'; spW.className = 'v3-sval ' + (s.wallet.connected?'ok':'off'); }
    if (spA) spA.textContent = s.activeAgentsCount + ' active';
    if (spD) spD.textContent = s.approvalsCount;
    // Host roles (bc.hosts): running count + restorable saved
    const spH = document.getElementById('v3-sp-hosts');
    const bdgH = document.getElementById('v3-bdg-hosts');
    if (spH || bdgH) {
      let run = 0, saved = 0;
      try { for (const h of (bc.hosts?.list?.() || [])) (h.running ? run++ : saved++); } catch {}
      if (spH) { spH.textContent = saved ? `${run} · ${saved} saved` : String(run); spH.className = 'v3-sval' + (run ? ' ok' : ''); }
      if (bdgH) { bdgH.style.display = run ? '' : 'none'; bdgH.textContent = run; }
    }
    if (bdgI) { bdgI.style.display = s.inboxCount ? '' : 'none'; bdgI.textContent = s.inboxCount; }
    if (bdgO) { bdgO.style.display = s.approvalsCount ? '' : 'none'; bdgO.textContent = s.approvalsCount; }
    // Network chip (bc.net): active relay provider + connection state
    const spN = document.getElementById('v3-sp-net');
    if (spN && bc.net) {
      try {
        const relay = bc.net.getProvider('relay');
        let lbl = 'default';
        if (relay) {
          if (relay.builtin) lbl = 'BitClaw';
          else { try { lbl = new URL(relay.url.replace(/^wss?:/i, 'https:')).hostname.replace(/^www\./, ''); } catch { lbl = 'custom'; } }
        }
        spN.textContent = lbl;
        spN.className = 'v3-sval ' + (bc.ws?.connected ? 'ok' : 'off');
        const moreNet = document.getElementById('v3-more-net');
        if (moreNet) moreNet.textContent = lbl;
      } catch {}
    }
    const pfBadge = document.getElementById('v3-hdr-profile');
    if (pfBadge) {
      const active = bc.profiles?.getActive?.();
      if (active) {
        const pfName = active.name || active.pfId.slice(0, 8);
        pfBadge.textContent = pfName;
        pfBadge.style.display = '';
        const nameEl = document.getElementById('v3-acct-name');
        if (nameEl) nameEl.textContent = pfName;
      }
    }
  }

  /* ── Network provider panel (bc.net) — rendered into #v3-net-modal ────── */
  function _netPanelHtml() {
    const META = { node:['🔗','Node — truth (chain reader)'], index:['🗂','Index — snapshots (accelerator)'], relay:['📡','Relay — realtime (UMS)'] };
    const layers = (bc.net?.LAYERS) || ['node','index','relay'];
    let body = '';
    for (const L of layers) {
      const active = bc.net.getProvider(L);
      body += `<div style="margin:14px 0 4px;font-weight:600;font-size:12px;color:var(--c-text,#e6edf3)">${META[L][0]} ${_escHtml(META[L][1])}</div>`;
      for (const p of bc.net.list(L)) {
        const on  = p.id === active.id;
        const tag = p.builtin ? 'builtin' : (p.discovered ? 'on-chain' : 'custom');
        const rm  = (p.builtin || p.discovered) ? '' :
          `<button onclick="__v3.netRemove(${jsq(L)},${jsq(p.id)})" title="Remove" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:#f85149;border-radius:5px;font-size:10px;padding:2px 6px;cursor:pointer">✕</button>`;
        const price = p.priceSatsDay ? ` · 💰 ${_escHtml(p.priceSatsDay)} sat/d` : '';
        const geoTags = (p.anchors || []).filter(a => /^#geo_/i.test(a)).slice(0, 4);
        const geo = geoTags.length ? ` · 📍${_escHtml(geoTags.map(g => g.replace(/^#geo_/i, '')).join(','))}` : '';
        // Trust badge (bc.net trust cache): 🛡 verified · ❔ unverified · ⛔ failed verify
        const t = p.trust;
        const trust = (L === 'index' && !p.builtin)
          ? (t?.blacklisted
              ? `<span title="FAILED verification: ${_escHtml(t.error || 'bad signature / SPV mismatch')} — requires explicit confirm" style="font-size:11px">⛔</span>`
              : t?.verified
                ? `<span title="Verified: BC_SNAP1 signature + SPV sample OK (${new Date(t.ts||0).toLocaleString()})" style="font-size:11px">🛡</span>`
                : `<span title="Unverified third-party indexer — data still checkable against chain (✓ to verify)" style="font-size:11px;opacity:.6">❔</span>`)
          : '';
        const sub = (L === 'index' && p.operatorAddr && p.svcId)
          ? `<button onclick="event.preventDefault();__v3.netSubscribe(${jsq(p.svcId)},${jsq(p.operatorAddr)},${jsq(p.label||p.svcId)},${jsq(p.id)})" title="Support this indexer — pay the operator for the priority tier${p.priceSatsDay?(' ('+_escHtml(p.priceSatsDay)+' sat/day)'):''}" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:#3fb950;border-radius:5px;font-size:10px;padding:2px 6px;cursor:pointer">💳</button>` : '';
        const ver = (L === 'index' && (p.discovered || p.custom) && /^https?:/i.test(p.url || ''))
          ? `<button onclick="event.preventDefault();__v3.netVerify(${jsq(L)},${jsq(p.id)})" title="SPV-verify sample txids from this indexer (verdict is remembered)" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:#58a6ff;border-radius:5px;font-size:10px;padding:2px 6px;cursor:pointer">✓</button>` : '';
        const _isHttpIdx = L === 'index' && /^https?:/i.test(p.url || '');
        // Coverage/freshness card (plan B1) — filled async from /health by
        // _netFillCoverage() after render; degrades to the last snapshot's
        // self-describe. Only for real http index providers.
        const cov = _isHttpIdx
          ? `<div id="v3-net-cov-${_escHtml(p.id)}" style="font-size:10px;color:var(--c-text2,#8b949e);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">…</div>` : '';
        // 📌 pin this indexer for a specific kind (plan B2)
        const pin = _isHttpIdx
          ? `<button onclick="event.preventDefault();__v3.netPinKind(${jsq(p.id)})" title="Use this indexer for a specific data kind (per-kind routing)" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:#d29922;border-radius:5px;font-size:10px;padding:2px 6px;cursor:pointer">📌</button>` : '';
        // ➕📡 ask this indexer to watch a custom anchor — developer-facing paid-watch (plan D1)
        const watch = _isHttpIdx
          ? `<button onclick="event.preventDefault();__v3.netWatchAnchor(${jsq(p.id)})" title="Ask this indexer to watch a custom anchor (your app's feed). Free or paid per the operator's tariff." style="background:transparent;border:1px solid var(--c-border2,#30363d);color:#3fb950;border-radius:5px;font-size:10px;padding:2px 6px;cursor:pointer">➕📡</button>` : '';
        body += `<label style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid ${on?'#3fb950':(t?.blacklisted?'#f85149':'var(--c-border2,#30363d)')};border-radius:7px;margin:4px 0;background:var(--c-bg2,#161b22);cursor:pointer${t?.blacklisted?';opacity:.75':''}">
          <input type="radio" name="net-${L}" ${on?'checked':''} onclick="__v3.netSetPrimary(${jsq(L)},${jsq(p.id)})" style="cursor:pointer">
          <div style="flex:1;min-width:0">
            <div style="font-size:12px;color:var(--c-text,#e6edf3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${trust?trust+' ':''}${_escHtml(p.label||p.url)}</div>
            <div style="font-size:10px;color:var(--c-text3,#6b7280);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_escHtml(p.url)} · ${tag}${p.operatorAddr?(' · '+_escHtml(p.operatorAddr.slice(0,10))+'…'):''}${price}${geo}</div>
            ${cov}
          </div>
          <span id="v3-net-h-${_escHtml(p.id)}" onclick="event.preventDefault();__v3.netHealth(${jsq(L)},${jsq(p.id)})" title="Health check" style="font-size:11px;min-width:30px;text-align:right;cursor:pointer">⚪</span>
          ${ver}${pin}${watch}${sub}${rm}
        </label>`;
      }
      body += `<button onclick="__v3.netAddCustom(${jsq(L)})" style="background:transparent;border:1px dashed var(--c-border2,#30363d);color:var(--c-text2,#8b949e);border-radius:6px;font-size:11px;padding:4px 10px;cursor:pointer;margin:2px 0">+ Add ${L} provider</button>`;
    }
    /* named app services (workers by kind): mint quotes, content keys, token index, … */
    const svcAll = bc.net?.listServices ? bc.net.listServices() : {};
    const svcKinds = Object.keys(svcAll).sort();
    if (svcKinds.length) {
      body += `<div style="margin:18px 0 2px;font-weight:600;font-size:12px;color:var(--c-text,#e6edf3)">🧩 Services — app workers</div>
        <div style="font-size:10px;color:var(--c-text3,#6b7280);margin-bottom:2px">mint / content keys / token index — workers by kind; on-chain discovery: WORKER_REG with svc:&lt;kind&gt;</div>`;
      for (const K of svcKinds) {
        const active = bc.net.getService(K);
        body += `<div style="margin:8px 0 2px;font-size:11px;font-weight:600;color:var(--c-text2,#8b949e)">${_escHtml(K)}</div>`;
        for (const p of (svcAll[K] || [])) {
          const on  = !!(active && p.id === active.id);
          const tag = p.builtin ? (p.external ? 'builtin · external' : 'builtin') : (p.discovered ? 'on-chain' : 'custom');
          const rm  = (p.builtin || p.discovered) ? '' :
            `<button onclick="__v3.netSvcRemove(${jsq(K)},${jsq(p.id)})" title="Remove" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:#f85149;border-radius:5px;font-size:10px;padding:2px 6px;cursor:pointer">✕</button>`;
          const svcPrice = p.priceSatsDay ? ` · 💰 ${_escHtml(p.priceSatsDay)} sat/d` : '';
          // Custom workers monetize through the SAME SUB records as indexers
          // (infra/lib/paid.mjs server-side) — 💳 works for any discovered svc.
          const svcSub = (p.operatorAddr && p.svcId)
            ? `<button onclick="event.preventDefault();__v3.netSvcSubscribe(${jsq(K)},${jsq(p.id)})" title="Support this worker — pay the operator${p.priceSatsDay?(' ('+_escHtml(p.priceSatsDay)+' sat/day)'):''}" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:#3fb950;border-radius:5px;font-size:10px;padding:2px 6px;cursor:pointer">💳</button>` : '';
          body += `<label style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid ${on?'#3fb950':'var(--c-border2,#30363d)'};border-radius:7px;margin:4px 0;background:var(--c-bg2,#161b22);cursor:pointer">
            <input type="radio" name="net-svc-${K}" ${on?'checked':''} onclick="__v3.netSvcPrimary(${jsq(K)},${jsq(p.id)})" style="cursor:pointer">
            <div style="flex:1;min-width:0">
              <div style="font-size:12px;color:var(--c-text,#e6edf3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_escHtml(p.label||p.url)}</div>
              <div style="font-size:10px;color:var(--c-text3,#6b7280);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_escHtml(p.url)} · ${tag}${p.operatorAddr?(' · '+_escHtml(p.operatorAddr.slice(0,10))+'…'):''}${svcPrice}</div>
            </div>
            <span id="v3-net-h-svc-${K}-${_escHtml(p.id)}" onclick="event.preventDefault();__v3.netSvcHealth(${jsq(K)},${jsq(p.id)})" title="Health check" style="font-size:11px;min-width:30px;text-align:right;cursor:pointer">⚪</span>
            ${svcSub}${rm}
          </label>`;
        }
        body += `<button onclick="__v3.netSvcAdd(${jsq(K)})" style="background:transparent;border:1px dashed var(--c-border2,#30363d);color:var(--c-text2,#8b949e);border-radius:6px;font-size:11px;padding:4px 10px;cursor:pointer;margin:2px 0">+ Add ${K} endpoint</button>`;
      }
    }
    return `<div style="background:var(--c-bg,#0d1117);border:1px solid var(--c-border2,#30363d);border-radius:12px;max-width:560px;width:100%;max-height:86vh;overflow:auto;padding:18px 20px;box-shadow:0 12px 48px rgba(0,0,0,.6)">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
        <div style="font-size:16px;font-weight:700;color:var(--c-text,#e6edf3)">🌐 Network</div>
        <button onclick="document.getElementById('v3-net-modal')?.remove()" style="background:transparent;border:none;color:var(--c-text3,#6b7280);font-size:22px;cursor:pointer;line-height:1">×</button>
      </div>
      <div style="font-size:11px;color:var(--c-text3,#6b7280);margin-bottom:6px;line-height:1.5">Providers by layer. Data lives on-chain — a provider is only an accelerator: on failure it falls back, and it can't tamper with the data. Each index row shows its coverage + freshness; 📌 pin one for a specific kind, ➕📡 ask it to index your app's anchor. <a href="#" id="v3-net-disc" onclick="__v3.netDiscover();return false" style="color:#58a6ff">Discover from chain ↻</a> · <a href="#" onclick="__v3.netProvision();return false" style="color:#3fb950" title="Provision keys, get a ready .env + steps, download the kit — register on-chain and set your tariff">⚒ Run your own — earn sats</a> · <a href="/dev#selfhost" target="_blank" rel="noopener" style="color:#8b949e" title="Roles, trust model, 5-minute quickstart, kit download">📖 Self-host guide</a></div>
      ${body}
      <div style="margin-top:14px;padding-top:10px;border-top:1px solid var(--c-border2,#30363d);display:flex;gap:8px;align-items:center;font-size:11px;color:var(--c-text3,#6b7280)">
        <span style="flex:1">Cross-device sync (EK, profile):</span>
        <button onclick="__v3.netSync()" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);border-radius:6px;font-size:11px;padding:4px 10px;cursor:pointer">☁ Save to chain</button>
        <button onclick="__v3.netLoad()" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);border-radius:6px;font-size:11px;padding:4px 10px;cursor:pointer">⬇ Load</button>
      </div>
      ${(() => {
        const li = bc.lightIndex?.status?.() || { running: false };
        return `<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--c-border2,#30363d);font-size:11px;color:var(--c-text3,#6b7280)">
          <div style="display:flex;gap:8px;align-items:center">
            <span style="flex:1">⚡ Light indexer (this tab is the server, zero hosting):</span>
            ${li.running
              ? `<span style="color:#3fb950">● ${_escHtml(li.kind)} · ${_escHtml(li.items)} rec · served ${_escHtml(li.served)}</span>
                 <button onclick="__v3.netLightStop()" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:#f85149;border-radius:6px;font-size:11px;padding:4px 10px;cursor:pointer">■ Stop</button>`
              : `<button onclick="__v3.netLightStart()" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);border-radius:6px;font-size:11px;padding:4px 10px;cursor:pointer">▶ Start</button>`}
          </div>
          ${li.running ? `<div style="margin-top:4px;opacity:.8">anchors: ${_escHtml((li.anchors||[]).join(', '))} · peers get the snapshot via UMS (SNAP_REQ)</div>` : ''}
        </div>`;
      })()}
      ${(() => {
        // Direct P2P (bc.rtc) — game/collab traffic travels peer↔peer instead of
        // through the relay when both sides can hole-punch. Accelerator over ws:
        // the relay stays the fallback + signaling path. WIF wallets only (Yours
        // can't sign the identity binding). webrtc-mesh-plan.md.
        const rtc = bc.rtc;
        if (!rtc) return '';
        const on = !!rtc.enabled, ok = !!rtc.available;
        return `<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--c-border2,#30363d);font-size:11px;color:var(--c-text3,#6b7280)">
          <div style="display:flex;gap:8px;align-items:center">
            <span style="flex:1">🔗 Direct P2P (WebRTC) — gameplay skips the relay${ok ? '' : ' <span style="color:#f85149">· unavailable in this browser</span>'}:</span>
            ${ok ? `<button onclick="__v3.netRtcToggle()" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:${on ? '#3fb950' : 'var(--c-text2,#8b949e)'};border-radius:6px;font-size:11px;padding:4px 10px;cursor:pointer">${on ? '● On (disable)' : '○ Off (enable)'}</button>` : ''}
          </div>
          <div style="margin-top:4px;opacity:.8">${on ? 'Poker/battleship/durak traffic goes peer-to-peer; unreachable peers fall back to the relay automatically.' : 'Off — all traffic goes through the UMS relay. Enable for direct, uncensorable live play.'}</div>
        </div>`;
      })()}</div>`;
  }

  /* ── Chat drawer controller (module-chat-bugreport-plan.md Ф3) ─────────────
   * Self-contained: builds its own DOM lazily, scopes to the current module
   * (#tag_chat_<page>), plus a global bug room (#tag_bugreport) and, on entity
   * deep-links, an entity thread (#tag_chat_e_<txid>). All posting goes through
   * bc.chat → bc.freepost (wallet-signed, WIF-only). History from the indexer,
   * live + catch-up from the relay ring; dedupe by envelope hash. */
  window.__v3chat = (function () {
    let _built = false, _openF = false, _tab = 'module', _page = 'general', _params = [];
    let _room = null, _handle = null, _present = new Set(), _presenceHooked = false, _unread = 0;
    const _msgs = [];                 // {eh, addr, ts, parsed, mine}
    const _seen = new Set();
    let _parent = null;               // eh being replied to
    const $ = (id) => document.getElementById(id);
    const myAddr = () => { try { return bc.wallet?.getAddress?.() || ''; } catch { return ''; } };
    const canPost = () => (bc.wallet?.mode || 'wif') === 'wif' && !!(bc.wallet?.getWif && bc.wallet.getWif());
    const isTxid = (s) => typeof s === 'string' && /^[0-9a-f]{16,64}$/i.test(s);
    const nick = (a) => a === myAddr() ? 'you' : (a ? a.slice(0, 6) + '…' + a.slice(-4) : '?');
    const hhmm = (ts) => { try { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); } catch { return ''; } };

    function _build() {
      if (_built) return;
      const root = document.getElementById('v3') || document.body;
      const bd = document.createElement('div'); bd.id = 'v3ch-backdrop'; bd.onclick = () => api.close();
      const el = document.createElement('div'); el.id = 'v3ch';
      el.innerHTML =
        '<div class="v3ch-hd"><span class="v3ch-title" id="v3ch-title">Chat</span><span class="v3ch-online" id="v3ch-online"></span><button class="v3ch-x" title="Close" onclick="window.__v3chat.close()">✕</button></div>' +
        '<div class="v3ch-tabs" id="v3ch-tabs"></div>' +
        '<div class="v3ch-body" id="v3ch-body"></div>' +
        '<div class="v3ch-ft" id="v3ch-ft"></div>';
      root.appendChild(bd); root.appendChild(el);
      _built = true;
    }

    // Presence: count co-subscribers of the current room's anchor channel.
    function _hookPresence() {
      if (_presenceHooked || !bc.ws?.onMsg) return;
      _presenceHooked = true;
      bc.ws.onMsg((m) => {
        if (!_room || !m || !m.channel || m.channel !== 'anchor:' + _room.addr) return;
        if (m.type === 'CHANNEL_PRESENCE') _present = new Set(m.addrs || []);
        else if (m.type === 'CHANNEL_PRESENCE_JOIN') _present.add(m.addr);
        else if (m.type === 'CHANNEL_PRESENCE_LEAVE') _present.delete(m.addr);
        else return;
        _renderOnline();
      });
    }
    function _renderOnline() { const o = $('v3ch-online'); if (o) { const n = _present.size + 1; o.textContent = n > 1 ? '● ' + n + ' online' : ''; } }

    function _roomTags() {
      const tabs = [{ id: 'module', label: '💬 ' + (_page === 'home' || _page === 'general' ? 'Lobby' : _page) }];
      tabs.push({ id: 'bug', label: '🐞 Bugs' });
      if (isTxid(_params?.[0])) tabs.push({ id: 'thread', label: '🧵 Thread' });
      return tabs;
    }
    async function _resolveRoom() {
      if (!bc.chat) return null;
      if (_tab === 'bug') return bc.chat.bugRoom();
      if (_tab === 'thread' && isTxid(_params?.[0])) return bc.chat.entityRoom(_params[0]);
      return bc.chat.roomFor(_page === 'home' ? 'general' : _page);
    }

    async function _openRoom() {
      if (_handle) { try { _handle.close(); } catch {} _handle = null; }
      _msgs.length = 0; _seen.clear(); _present = new Set();
      const room = await _resolveRoom();
      _room = room;
      _renderTabs(); _renderFooter(); _renderOnline();
      if (!room) { _renderBody('<div class="v3ch-empty">Chat module not loaded.<br>Reload the page.</div>'); return; }
      $('v3ch-title') && ($('v3ch-title').textContent = room.tag);
      _renderBody('<div class="v3ch-empty">Loading history…</div>');
      _hookPresence();
      try {
        _handle = await bc.chat.open(room.tag, _onMsg, { limit: 200 });
      } catch (e) { _renderBody('<div class="v3ch-empty">Relay offline — messages will appear when reconnected.</div>'); return; }
      if (!_msgs.length) _renderBody('<div class="v3ch-empty">' + (_tab === 'bug' ? 'No bug reports yet.<br>Be the first to report one 👇' : 'No messages yet.<br>Say hi 👇') + '</div>');
      else _renderMessages();
    }

    function _onMsg(norm) {
      if (!norm || _seen.has(norm.eh)) return;
      _seen.add(norm.eh);
      _msgs.push({ eh: norm.eh, addr: norm.addr, ts: norm.ts * 1000 || Date.now(), parsed: norm.parsed || bc.chat.parse(norm.record), mine: norm.mine });
      _msgs.sort((a, b) => a.ts - b.ts);
      if (_openF) _renderMessages();
      else { _unread++; _renderBadge(); }
    }

    function _renderTabs() {
      const t = $('v3ch-tabs'); if (!t) return;
      t.innerHTML = _roomTags().map(x => '<button class="v3ch-tab' + (x.id === _tab ? ' on' : '') + '" onclick="window.__v3chat.switchTab(' + jsq(x.id) + ')">' + _escHtml(x.label) + '</button>').join('');
    }
    function _renderBody(html) { const b = $('v3ch-body'); if (b) b.innerHTML = html; }
    function _renderMessages() {
      const b = $('v3ch-body'); if (!b) return;
      const nearBottom = b.scrollHeight - b.scrollTop - b.clientHeight < 60;
      b.innerHTML = _msgs.map(_msgHTML).join('');
      if (nearBottom) b.scrollTop = b.scrollHeight;
    }
    function _msgHTML(m) {
      const p = m.parsed || {};
      const mine = m.addr === myAddr();
      const pinBtn = mine && bc.chat?.mine?.(m.eh) ? '<button class="v3ch-act" title="Pin on-chain (permanent)" onclick="window.__v3chat.pin(' + jsq(m.eh) + ')">📌 pin</button>' : '';
      if (p.kind === 'bug') {
        return '<div class="v3ch-msg bug' + (mine ? ' mine' : '') + '">' +
          '<div class="v3ch-meta"><span class="v3ch-sev ' + _escHtml(p.sev || 'med') + '">' + _escHtml(p.sev || 'med') + '</span><span class="v3ch-who">' + _escHtml(nick(m.addr)) + '</span><span class="v3ch-time">' + hhmm(m.ts) + '</span></div>' +
          '<div class="v3ch-text"><b>' + _escHtml(p.title || '') + '</b>' + (p.body ? '\n' + _escHtml(p.body) : '') + '</div>' +
          '<div class="v3ch-acts">' + pinBtn + '</div></div>';
      }
      const replyTo = p.parentEh ? '<div class="v3ch-reply">↳ reply</div>' : '';
      return '<div class="v3ch-msg' + (mine ? ' mine' : '') + '">' + replyTo +
        '<div class="v3ch-meta"><span class="v3ch-who">' + _escHtml(nick(m.addr)) + '</span><span class="v3ch-time">' + hhmm(m.ts) + '</span></div>' +
        '<div class="v3ch-text">' + _escHtml(p.text || '') + '</div>' +
        '<div class="v3ch-acts"><button class="v3ch-act" onclick="window.__v3chat.reply(' + jsq(m.eh) + ')">↳ reply</button>' + pinBtn + '</div></div>';
    }

    function _renderFooter() {
      const f = $('v3ch-ft'); if (!f) return;
      if (!canPost()) { f.innerHTML = '<div class="v3ch-notice">🔑 Connect a WIF wallet to post (signing needs a local key).</div>'; return; }
      if (_tab === 'bug') {
        f.innerHTML =
          '<select id="v3ch-sev"><option value="low">low</option><option value="med" selected>medium</option><option value="high">high</option></select>' +
          '<input id="v3ch-title" placeholder="Bug title" maxlength="140" style="margin-top:6px">' +
          '<textarea id="v3ch-body-in" placeholder="What happened? Steps to reproduce…"></textarea>' +
          '<div class="v3ch-row"><button class="v3ch-send" style="width:100%" onclick="window.__v3chat.submitBug()">🐞 Report bug</button></div>';
        return;
      }
      const rb = _parent ? '<div class="v3ch-replybar">↳ replying <button onclick="window.__v3chat.reply(null)">✕ cancel</button></div>' : '';
      f.innerHTML = rb +
        '<div class="v3ch-row"><textarea id="v3ch-in" placeholder="Message… (Enter to send)" onkeydown="window.__v3chat._key(event)"></textarea>' +
        '<button class="v3ch-send" onclick="window.__v3chat.send()">Send</button></div>';
    }
    function _renderBadge() {
      const b = $('v3-chat-badge'); if (!b) return;
      if (_unread > 0) { b.textContent = _unread > 99 ? '99+' : String(_unread); b.style.display = ''; }
      else b.style.display = 'none';
    }

    const api = {
      _onNav(page, params) { _page = page || 'general'; _params = params || []; if (_openF && _tab !== 'bug') { if (_tab === 'thread' && !isTxid(_params?.[0])) _tab = 'module'; _openRoom(); } else { _renderTabs?.(); } },
      toggle() { _openF ? this.close() : this.open(); },
      async open() {
        if (!bc.chat) { window.__v3._shellToast('Chat unavailable — reload the page.'); return; }
        _build(); _openF = true; _unread = 0; _renderBadge();
        $('v3ch')?.classList.add('on'); $('v3ch-backdrop')?.classList.add('on'); $('v3-chat-btn')?.classList.add('on');
        await _openRoom();
      },
      close() {
        _openF = false;
        $('v3ch')?.classList.remove('on'); $('v3ch-backdrop')?.classList.remove('on'); $('v3-chat-btn')?.classList.remove('on');
      },
      switchTab(t) { if (t === _tab) return; _tab = t; _parent = null; _openRoom(); },
      reply(eh) { _parent = eh || null; _renderFooter(); if (eh) $('v3ch-in')?.focus(); },
      _key(e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(); } },
      async send() {
        const inp = $('v3ch-in'); if (!inp || !_room) return;
        const text = inp.value.trim(); if (!text) return;
        inp.value = ''; const parent = _parent; _parent = null; _renderFooter();
        try { await bc.chat.send(_room.tag, text, { parentEh: parent }); }
        catch (e) { inp.value = text; window.__v3._shellToast('Send failed: ' + (e?.message || e)); }
      },
      async submitBug() {
        const t = $('v3ch-title')?.value?.trim(); if (!t) { window.__v3._shellToast('Bug title required'); return; }
        const sev = $('v3ch-sev')?.value || 'med'; const body = $('v3ch-body-in')?.value || '';
        try {
          await bc.chat.report({ module: _page === 'home' ? 'general' : _page, sev, title: t, body });
          $('v3ch-title').value = ''; $('v3ch-body-in').value = '';
        } catch (e) { window.__v3._shellToast('Report failed: ' + (e?.message || e)); }
      },
      async pin(eh) {
        try { await bc.chat.pin(eh); window.__v3._shellToast('📌 Queued an on-chain draft in your outbox — approve it to make this permanent.'); }
        catch (e) { window.__v3._shellToast('Pin failed: ' + (e?.message || e)); }
      },
    };
    return api;
  })();

  /* ── Public API (window.__v3) ──────────────────────────────────────────── */
  window.__v3 = {
    bc,
    // P2.7 (2026-08-05) — the /e/<txid> resolver, exposed so an in-app caller
    // can use it without a full page navigation. bc.dns.navigate() needs it for
    // targetType:'contract' with a bare txid: mapping a txid to its contract
    // requires a chain read, navigate() is synchronous, and this function
    // already does that lookup correctly for every entity type. Previously it
    // was reachable ONLY by loading a /e/ URL, so any in-app "open this entity"
    // had to hard-navigate the page and lose module state.
    openEntity(txid) { return _handleEntityDeepLink(txid); },
    // W4.1 (round-4 plan) — exposed so wf-invite.js (a separate lazy module,
    // no cross-module imports in this codebase) can show/verify token_holder
    // eligibility for an "open" (actorAddr:'*') WF_ASSIGN without duplicating
    // the 1Sat inscription parser a fourth time. Same function
    // _evalActorDoneWaitCondition itself calls — a "yes, eligible" from this
    // is exactly what the wait condition will accept.
    checkTokenHolding: _checkTokenHolding,
    // C4 follow-up (token-gate authoring UX) — exposed so mindmap.js's
    // token_holder actor form can offer a "pick from my wallet" list instead
    // of asking the author to hand-compute a sha256 content fingerprint.
    // Same scanner + fingerprint _checkTokenHolding itself uses — an asset
    // picked from this list is by construction one the gate check accepts.
    scanOrdinals1Sat(addr) { return _scanOrdinals1Sat(addr); },
    ordinalContentFingerprint(contentHex) { return _sha256HexOfContentHex(contentHex); },
    // W4.4 (round-4 plan) — exposed for wf-invite.js: resolve a workflow's
    // current WF_DELEG map (same function _evalActorDoneWaitCondition's own
    // authorization check calls), and queue the two record shapes that
    // create/undo one. Both are signed by the CONNECTED wallet (fromAddr is
    // never taken as a parameter — you can only hand off your OWN authority),
    // so the crypto check downstream never has anything to reject that this
    // helper itself would have produced.
    resolveWfDelegations(cond, hist) { return _resolveWfDelegations(cond, hist); },
    async delegateWfActor({ wfId, toAddr, role = '', expiry = 0 }) {
      const fromAddr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.();
      if (!fromAddr) throw new Error('connect a wallet first — a delegation is signed by the address handing off its own authority');
      if (!wfId || !toAddr) throw new Error('wfId and toAddr are required');
      if (toAddr === fromAddr) throw new Error('delegating to yourself has no effect — use revokeWfDelegation to cancel an earlier delegation instead');
      const ts = Math.floor(Date.now() / 1000);
      const rec = `WF_DELEG|1|${wfId}|${role}|${fromAddr}|${toAddr}|${expiry || 0}|${ts}`;
      return bc.outbox.addDraft({
        type: 'tx', label: `Delegate workflow step to ${toAddr.slice(0, 10)}…`,
        record: rec,
        anchors: ['#wf_' + String(wfId).slice(0, 12), '#WF'],
        meta: { wfId, role, fromAddr, toAddr, expiry: expiry || 0 },
      });
    },
    async revokeWfDelegation({ wfId, role = '' }) {
      const fromAddr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.();
      if (!fromAddr) throw new Error('connect a wallet first');
      if (!wfId) throw new Error('wfId is required');
      const ts = Math.floor(Date.now() / 1000);
      // Self-delegation (fromAddr===toAddr) is the revoke convention — newest
      // ts always wins in _resolveWfDelegations, so this simply supersedes
      // whatever the last real delegation was.
      const rec = `WF_DELEG|1|${wfId}|${role}|${fromAddr}|${fromAddr}|0|${ts}`;
      return bc.outbox.addDraft({
        type: 'tx', label: 'Revoke workflow delegation',
        record: rec,
        anchors: ['#wf_' + String(wfId).slice(0, 12), '#WF'],
        meta: { wfId, role, fromAddr, toAddr: fromAddr, expiry: 0, revoke: true },
      });
    },
    // W4.4 — used by wf-invite.js to check "is the connected wallet a
    // currently-valid delegate for this step's named actor" (never the actor
    // itself — that's the plain isMe check already done locally). Fetches
    // the workflow's own #wf_<wfId12> history and reuses the SAME
    // _resolveWfDelegations the wait-condition evaluator itself calls, so
    // this "you're eligible" hint can never disagree with what actually
    // executing the step would accept.
    async isDelegateFor({ wfId, actorAddr, myAddr }) {
      if (!wfId || !actorAddr || !myAddr || actorAddr === myAddr) return { met: false };
      const wfAnchor = bc.util?.addressFromHashtag?.('#wf_' + String(wfId).slice(0, 12));
      if (!wfAnchor) return { met: false };
      const hist = await bc.v2data.fetchHistory(wfAnchor, { fresh: true }).catch(() => []);
      const delegMap = await _resolveWfDelegations({ wfId, actors: [actorAddr] }, hist).catch(() => new Map());
      const d = delegMap.get(actorAddr);
      const nowSec = Math.floor(Date.now() / 1000);
      const met = !!d && d.toAddr === myAddr && (!d.expiry || d.expiry > nowSec);
      return { met, delegatedFrom: met ? actorAddr : null };
    },
    nav(page, ...params) {
      const p = (params.length === 1 && Array.isArray(params[0])) ? params[0] : params;
      Router.navigate(page, true, p);
    },
    // Preview an app straight from its ML manifest txid, before install —
    // Build App's Browse "▶ Open" uses this instead of window.open on
    // /liquid_fast?tx=<ML>, which used to run the app's code unsandboxed in
    // a new same-origin tab (full access to bc_v3_wif in localStorage, since
    // localStorage is shared across tabs of the same origin). Goes through
    // the exact same sandboxed iframe path as an installed app — there is no
    // unsandboxed preview shortcut, same rule as _mountModule's app-<id>
    // route (docs/plans/third-party-dev-experience-plan.md § 2.2).
    // Build App → Create → Run: unpublished code in the very same frame, so what works there works for the people who install it.
    mountTestApp(container, code, permissions, feeCents) {
      if (!container) return;
      _mountSandboxedApp(container, 'test_app', '', String(code || ''), [], _parsePermissions(permissions), { feeCents: bc.appStore?.mintFee?.({ mintFee: { cents: Number(feeCents) } }) || 0 }, true);
    },
    async previewApp(mlTxid, appId, meta = {}) {
      const main = document.getElementById('v3-main');
      if (!main || !mlTxid) return;
      if (_currentModule && _currentModule.unmount) { try { _currentModule.unmount(); } catch {} }
      _currentModule = null;
      const seq = ++_mountSeq;
      const label = meta.name || appId || mlTxid.slice(0, 12);
      main.innerHTML = `<div class="v3-mload">
        <div class="ml-ico">${_escHtml(meta.icon || '📦')}</div>
        <div class="ml-name">${_escHtml(label)} (preview)</div>
        <div class="ml-bar"><i></i></div>
        <div class="ml-sub">fetching app from blockchain…</div>
      </div>`;
      const previewAppId = appId || ('preview_' + mlTxid.slice(0, 12));
      try {
        const { code, mainTxid, mainChunks, permissions, price, name, icon, about } = await _fetchAppCode(mlTxid, previewAppId);
        if (seq !== _mountSeq) return;
        const displayTag = mainTxid ? _escHtml(mainTxid.slice(0, 12)) + '…' : `${(mainChunks || []).length} chunks`;
        const permsTag = permissions.size ? ` May use: ${[...permissions].join(', ')}.` : '';
        main.innerHTML = `<div class="v3-app">
          <div id="v3-app-security-banner" class="v3-app-line">
            <span>🔒</span>
            <span class="v3-app-say" onclick="this.classList.toggle('all')">Made by its author, not by this site. It cannot see your wallet key; it can use the internet.${_escHtml(permsTag)} Not installed.</span>
            <span class="v3-app-tag" style="font-family:monospace;color:#16c78444">${displayTag}</span>
          </div>
          <div id="v3-mod-container" class="v3-mod-wrap" style="flex:1;min-height:0"></div></div>`;
        const box = _currentContainer = document.getElementById('v3-mod-container');
        _currentModule = null;
        about.name ||= meta.name || label; about.icon ||= meta.icon || '📦'; _appButtons(previewAppId, code, permissions, about, price);
        await _openApp(box, { appId: previewAppId, mlTxid, name: about.name, icon: about.icon, price, about }, () => { box.innerHTML = ''; _mountSandboxedApp(box, previewAppId, mainTxid || mlTxid, code, [], permissions, about); });
      } catch (e) {
        if (seq !== _mountSeq) return;
        main.innerHTML = `<div style="padding:32px;text-align:center">
          <div style="font-size:32px;margin-bottom:12px">${_escHtml(meta.icon || '📦')}</div>
          <div style="font-weight:700;font-size:18px;margin-bottom:8px">${_escHtml(label)}</div>
          <div style="color:var(--c-red);font-size:13px;margin-bottom:16px">Failed to load app: ${_escHtml(e?.message || String(e))}</div>
          <button data-again style="background:var(--c-accent);color:#000;font-weight:700;border:none;border-radius:8px;padding:10px 22px;cursor:pointer">Try again</button>
        </div>`;
        main.querySelector('[data-again]').onclick = () => window.__v3.previewApp(mlTxid, appId, meta);
      }
    },
    // Called by outbox module — returns to the page that opened outbox (if any)
    outboxReturn() {
      const ret = Router._returnAfterOutbox;
      if (ret) { Router._returnAfterOutbox = null; Router.navigate(ret); }
    },
    get outboxReturnPage() { return Router._returnAfterOutbox; },
    setMode(mode) {
      bc.store.set('bc_v3_mode', mode);
      State.set({ mode });
      document.getElementById('v3')?.classList.toggle('pro', mode === 'pro');
      Bus.emit('mode:change', { mode });
      // Update badge for currently mounted module
      document.getElementById('v3-pro-badge')?.remove(); document.getElementById('v3-pro-inline') && (document.getElementById('v3-pro-inline').style.display='none');
      if (mode === 'pro' && _currentModule) {
        const mods = window.BitClawV2Modules || {};
        const entry = Object.entries(mods).find(([,v]) => v === _currentModule);
        if (entry) _injectProBadge(entry[0], _currentModule);
      }
    },
    // Business mode: hide the leisure sections from the sidebar. Every route
    // stays live — a hidden app is one the person chose not to see, not one
    // that stopped working. Re-renders the nav in place so the change is
    // visible immediately rather than on the next navigation.
    toggleBusinessMode(force) {
      const next = typeof force === 'boolean' ? force : !_businessMode();
      _setBusinessMode(next);
      const nav = document.getElementById('v3-sb-nav');
      if (nav) {
        nav.innerHTML = _renderSidebarNav();
        // The nav carries two runtime-filled containers; rebuilding it empties
        // them, so both are refilled rather than left blank until the next
        // navigation.
        try { _refreshInstalledSidebar(); } catch {}
        try { _refreshTop7Sidebar(); } catch {}
        try { _setSidebarActive(State.get('page')); } catch {}
      }
      document.getElementById('v3-m-biz')?.classList.toggle('on', next);
      document.getElementById('v3-m-biz')?.setAttribute('aria-checked', String(next));
      _refreshHome();
      _showCapabilityBanner(next
        ? 'Business mode on — games are hidden from the sidebar. Their links still work.'
        : 'Business mode off — games are back in the sidebar.', 'info');
    },
    toggleSidebar(force) {
      const next = typeof force === 'boolean'
        ? force
        : !document.getElementById('v3-sb')?.classList.contains('open');
      _setSidebarOpen(next);
    },
    closeSidebar() { _setSidebarOpen(false); },
    toggleSideKept: _toggleSideKept,
    toggleAcctMenu(force) { _popToggle('v3-acct-menu', 'v3-acct-chip', force); },
    toggleMoreMenu(force) { _popToggle('v3-more-menu', 'v3-more-btn', force); },
    closeMenus() { _popCloseAll(); },
    async copyAddress() {
      const addr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.() || '';
      if (!addr) return;
      try { await navigator.clipboard.writeText(addr); _showCapabilityBanner('Address copied: ' + addr, 'info'); }
      catch { _showCapabilityBanner(addr, 'info'); }
    },
    // The wallet page's own Disconnect is one click on a page that shows the
    // backup controls; from a header menu it is one click from anywhere, and
    // in WIF mode it removes the key from this browser — so this one asks.
    confirmDisconnect() {
      _popCloseAll();
      if (!window.confirm('Disconnect this wallet from this browser?\n\nIf the key is stored only here, back it up first (Wallet page) — without a backup the funds cannot be recovered.')) return;
      this.disconnectWallet();
    },
    toggleTop7() {
      _top7Expanded = !_top7Expanded;
      try { localStorage.setItem('bc_v3_top7_expanded', _top7Expanded ? '1' : '0'); } catch {}
      _renderTop7Rows();
    },
    // Collapse/expand a sidebar section (Apps, Games). Toggles a class only —
    // the rows stay in the DOM so anything holding a reference to them (the
    // installed-apps container, Top 7 runtime rows) is unaffected.
    toggleSection(sec) {
      if (!COLLAPSIBLE_SECTIONS.includes(sec)) return;
      _sbCollapsed[sec] = !_sbCollapsed[sec];
      try { localStorage.setItem('bc_v3_sb_collapsed_' + sec, _sbCollapsed[sec] ? '1' : '0'); } catch {}
      const el = document.querySelector(`#v3-sb .v3-sb-coll[data-sec="${sec}"]`);
      if (el) {
        el.classList.toggle('closed', _sbCollapsed[sec]);
        el.querySelector('.v3-sb-labelbtn')?.setAttribute('aria-expanded', String(!_sbCollapsed[sec]));
      }
    },
    /* ── Network (bc.net) provider switcher ── */
    netPanel() {
      document.getElementById('v3-net-modal')?.remove();
      const wrap = document.createElement('div');
      wrap.id = 'v3-net-modal';
      wrap.style.cssText = 'position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px';
      wrap.onclick = e => { if (e.target === wrap) wrap.remove(); };
      wrap.innerHTML = _netPanelHtml();
      document.body.appendChild(wrap);
      this._netFillCoverage();
    },
    _netRefresh() { const w = document.getElementById('v3-net-modal'); if (w) { w.innerHTML = _netPanelHtml(); this._netFillCoverage(); } },
    /* B1: fill each index provider's coverage/freshness line from bc.net.coverage
     * (/health capabilities). Fire-and-forget per provider — a slow/dead box just
     * leaves its placeholder as a dash; never blocks the panel. */
    async _netFillCoverage() {
      const list = (bc.net?.list?.('index')) || [];
      for (const p of list) {
        const el = document.getElementById('v3-net-cov-' + p.id);
        if (!el) continue;
        (async () => {
          let h = null; try { h = await bc.net.coverage(p); } catch {}
          const el2 = document.getElementById('v3-net-cov-' + p.id);
          if (!el2) return;
          if (!h) { el2.textContent = '— coverage unavailable'; el2.style.color = 'var(--c-text3,#6b7280)'; return; }
          const bits = [];
          if (h.kinds?.length) bits.push(h.kinds.slice(0, 6).join(', '));
          if (h.tip) bits.push('tip ' + h.tip);
          if (h.count) bits.push(h.count.toLocaleString() + ' items');
          // freshness
          if (h.generatedAt) {
            const ageSec = Math.max(0, Math.floor(Date.now() / 1000) - (h.generatedAt > 1e12 ? Math.floor(h.generatedAt / 1000) : h.generatedAt));
            const stale = ageSec > 24 * 3600;
            const ageStr = ageSec < 90 ? 'just now' : ageSec < 3600 ? Math.round(ageSec / 60) + 'm ago' : ageSec < 86400 ? Math.round(ageSec / 3600) + 'h ago' : Math.round(ageSec / 86400) + 'd ago';
            bits.push((stale ? '⚠️ ' : '') + 'updated ' + ageStr);
            el2.style.color = stale ? '#d29922' : 'var(--c-text2,#8b949e)';
          }
          const shard = [];
          if (h.geoPrefixes?.length) shard.push('📍' + h.geoPrefixes.slice(0, 4).join(','));
          if (h.tags?.length) shard.push('#' + h.tags.slice(0, 3).join(',#'));
          if (h.freeMaxItems) shard.push('free-tier ' + h.freeMaxItems);
          if (h.premiumAnchors) shard.push('premium ' + h.premiumAnchors);
          const line = bits.join(' · ') + (shard.length ? '  ·  ' + shard.join(' · ') : '');
          el2.textContent = line || '—';
          el2.title = line;
        })();
      }
    },
    async netSetPrimary(layer, id) {
      // Trust gate (plan Part B): unverified 3rd-party index providers get an
      // explicit warning; providers with a FAILED verify need a hard confirm
      // (+force) and are re-verified in the background either way.
      const p = (bc.net.list(layer) || []).find(x => x.id === id);
      const t = p?.trust;
      if (p && layer === 'index' && !p.builtin) {
        if (t?.blacklisted) {
          if (!(await this._shellConfirmGeneric(`⛔ "${p.label || p.id}" previously FAILED verification:\n${t.error || 'bad signature / SPV mismatch'}\n\nA failed verify means cryptographic proof the served data didn't match the chain. Use it as primary anyway?`))) { this._netRefresh(); return; }
          bc.net.setPrimary(layer, id, { force: true });
          bc.net.verifyProvider?.(layer, id).catch(() => {});
          this._netRefresh(); try { _updateStatus(); } catch {} return;
        }
        if (!t?.verified) {
          if (!(await this._shellConfirmGeneric(`❔ "${p.label || p.id}" is an unverified third-party indexer.\n\nEvery record it serves is still checkable against the chain (SPV), and a background verify will run now — but it hasn't proven itself yet. Select as primary?`))) { this._netRefresh(); return; }
          bc.net.verifyProvider?.(layer, id).catch(() => {});
        }
      }
      bc.net.setPrimary(layer, id); this._netRefresh(); try { _updateStatus(); } catch {}
    },
    netRemove(layer, id) { bc.net.remove(layer, id); this._netRefresh(); },
    /* B2: pin this index provider for a specific data kind (per-kind routing).
     * Blank input clears any pin for that kind. */
    async netPinKind(id) {
      const p = (bc.net.list('index') || []).find(x => x.id === id);
      if (!p) return;
      const kinds = ((bc.net.presetKinds?.() || bc.net.SNAPSHOT_KINDS) || []).join(', ');
      const cur = bc.net.kindPins?.() || {};
      const pinnedHere = Object.keys(cur).filter(k => cur[k] === id);
      const kind = ((await this._shellPromptAsync(
        `Use "${p.label || p.url}" for which data kind?\n\nKnown: ${kinds}\n` +
        (pinnedHere.length ? `Currently pinned here: ${pinnedHere.join(', ')}\n` : '') +
        `\nEnter a kind (blank = clear this provider's pins):`,
        pinnedHere[0] || '')) || '').trim();
      if (!kind) { for (const k of pinnedHere) bc.net.setKindPrimary(k, null); this._netRefresh(); return; }
      bc.net.setKindPrimary(kind, id);
      try { bc.data?.invalidate?.(kind); } catch {}
      this._netRefresh();
      this._shellToast(`"${kind}" now routes to ${p.label || p.url}. Other kinds keep the global index primary.`);
    },
    /* D1: developer-facing paid-watch — ask this indexer to watch a custom anchor
     * (your app's feed). Free or paid per the operator's tariff. */
    async netWatchAnchor(id) {
      const p = (bc.net.list('index') || []).find(x => x.id === id);
      if (!p) return;
      let cov = null; try { cov = await bc.net.coverage(p); } catch {}
      const minSats = cov?.watchMinSats || 0;
      const svcId = p.svcId || p.id;
      const anchor = ((await this._shellPromptAsync(
        `Ask "${p.label || p.url}" to index a custom anchor (your app's feed).\n` +
        `It gets added to this indexer's scan set and served in its snapshot.\n` +
        (minSats ? `Operator's watch fee: ≥ ${minSats} sat.\n` : `This operator honors watches for free.\n`) +
        `\nAnchor (e.g. #myapp or a #tag_<name>):`, '')) || '').trim();
      if (!anchor) return;
      const paySats = minSats
        ? Number((await this._shellPromptAsync(`Pay the operator how many sats? (≥ ${minSats} to be honored)`, String(minSats))) || 0)
        : Number((await this._shellPromptAsync('Pay the operator how many sats? (0 = free)', '0')) || 0);
      try {
        await bc.net.watchAnchorOnService({ id: svcId, operatorAddr: p.operatorAddr, url: p.url }, anchor, 'app', Math.max(0, Math.floor(paySats)));
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        this._shellToast(`Watch request for "${anchor}" queued to Outbox` + (paySats ? ` (${paySats} sat → operator)` : '') + `.\nApprove to broadcast. Records appear in the indexer within a scan or two — read them with bc.data.fetchCustom('${anchor}', { svc }).`);
      } catch (e) { this._shellToast('Watch request failed: ' + (e?.message || e)); }
    },
    /* named app services (workers by kind) */
    netSvcPrimary(kind, id) { bc.net.setServicePrimary(kind, id); this._netRefresh(); },
    netSvcRemove(kind, id) { bc.net.removeServiceCustom(kind, id); this._netRefresh(); },
    async netSvcAdd(kind) {
      const url = await this._shellPromptAsync(`Custom "${kind}" service endpoint (wss:// or https://):`);
      if (url && url.trim()) { bc.net.addServiceCustom({ kind, url: url.trim() }); this._netRefresh(); }
    },
    // 💳 for a custom svc worker — same SUB machinery as indexers (one control
    // anchor #idx_<svcId>, one payment TX, same operator dashboard).
    async netSvcSubscribe(kind, id) {
      const p = (bc.net.listServices(kind) || []).find(x => x.id === id);
      if (!p || !p.operatorAddr || !p.svcId) return;
      let pricing = null;
      try { pricing = await bc.net.servicePricing(p); } catch {}
      const priceDay = pricing?.priceSatsDay || p.priceSatsDay || 0;
      const label = p.label || p.svcId;
      const days = Number((await this._shellPromptAsync(`Support worker "${label}" (${kind})${priceDay ? `\nOperator tariff: ${priceDay} sat/day` : ''}\n\nPeriod (days):`, '30')) || 0);
      if (!days) return;
      const suggested = priceDay ? priceDay * days : 1000;
      const paySats = Number((await this._shellPromptAsync(`Pay the operator how many sats?${priceDay ? `\n${priceDay} sat/day × ${days}d = ${suggested} sat (priority)` : ''}\n(0 = free/honor tier)`, String(suggested))) || 0);
      const tier = priceDay > 0 && paySats >= priceDay * days ? 'priority' : 'standard';
      try {
        await bc.net.subscribe({ id: p.svcId, operatorAddr: p.operatorAddr, label }, { tier, days, paySats });
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        this._shellToast(`Subscription (${tier}) queued to Outbox` + (paySats ? ` (${paySats} sat → operator)` : '') + '. Approve to broadcast.');
      } catch (e) { this._shellToast('Subscribe failed: ' + (e?.message || e)); }
    },
    async netSvcHealth(kind, id) {
      const el = document.getElementById(`v3-net-h-svc-${kind}-${id}`);
      if (el) el.textContent = '⏳';
      let h; try { h = await bc.net.serviceHealth(kind, id); } catch { h = { alive: false }; }
      const el2 = document.getElementById(`v3-net-h-svc-${kind}-${id}`);
      if (el2) el2.textContent = h.alive ? '🟢' : '🔴';
    },
    async netAddCustom(layer) {
      const scheme = layer === 'relay' ? 'wss' : 'https';
      const hint = { node:'WOC-compatible "?path=" proxy (e.g. https://my.proxy/api/woc)', index:'indexer origin (e.g. https://my-indexer.fly.dev)', relay:'UMS WebSocket base (e.g. wss://my-ums.fly.dev)' }[layer] || '';
      const url = ((await this._shellPromptAsync('Add ' + layer + ' provider URL (' + scheme + '://…)\n' + hint)) || '').trim();
      if (!url) return;
      // Layer-appropriate scheme check (plan Phase 3.3): relays are wss/ws,
      // node/index are http(s). A bad scheme just silently never connects, so
      // catch it here instead of after it's saved.
      const okScheme = layer === 'relay' ? /^wss?:\/\//i.test(url) : /^https?:\/\//i.test(url);
      if (!okScheme) { this._shellToast(`A ${layer} provider URL must start with ${scheme}://\n\nGot: ${url}`); return; }
      bc.net.addCustom({ layer, url }); this._netRefresh();
    },
    /* ── Self-host provision modal (plan Phase 3 — replaces the __v3ra_infraProvision
     * prompt()/alert() chain, F3). One real form → provisions a scoped key in THIS
     * browser (master WIF never leaves) → renders a ready .env + a numbered
     * checklist whose FIRST step is "download the kit" (F10/Phase 3A). Reachable
     * from the Network panel and Control Room's + Provision button. */
    netProvision(type) {
      document.getElementById('v3-provision-modal')?.remove();
      const kinds = (bc.net?.presetKinds?.() || bc.net?.SNAPSHOT_KINDS || []);
      const opts = kinds.map(k => `<option value="${_escHtml(k)}">${_escHtml(k)}</option>`).join('') + '<option value="__custom__">— custom (list anchors) —</option>';
      const t = type === 'worker' ? 'worker' : 'indexer';
      const inp = 'width:100%;box-sizing:border-box;background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:7px 9px;font-size:13px;margin-top:3px';
      const lbl = 'font-size:12px;font-weight:600;color:var(--c-text2,#8b949e);margin-top:12px;display:block';
      const dim = 'font-weight:400;color:var(--c-text3,#6b7280)';
      const wrap = document.createElement('div');
      wrap.id = 'v3-provision-modal';
      wrap.style.cssText = 'position:fixed;inset:0;z-index:9100;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px';
      wrap.onclick = e => { if (e.target === wrap) wrap.remove(); };
      wrap.innerHTML = `<div style="background:var(--c-bg,#0d1117);border:1px solid var(--c-border2,#30363d);border-radius:12px;max-width:560px;width:100%;max-height:88vh;overflow:auto;padding:18px 20px;box-shadow:0 12px 48px rgba(0,0,0,.6)">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
          <div style="font-size:16px;font-weight:700;color:var(--c-text,#e6edf3)">⚒ Run your own — earn sats</div>
          <button onclick="document.getElementById('v3-provision-modal')?.remove()" style="background:transparent;border:none;color:var(--c-text3,#6b7280);font-size:22px;cursor:pointer;line-height:1">×</button>
        </div>
        <div style="font-size:11px;color:var(--c-text3,#6b7280);margin-bottom:6px;line-height:1.5">Provision a scoped key in THIS browser (your master WIF never leaves it), get a ready <code>.env</code> + steps. Data stays on-chain — your service is an accelerator, and priority subscribers pay you. <a href="/dev#selfhost" target="_blank" rel="noopener" style="color:#58a6ff">📖 Self-host guide</a></div>
        <label style="${lbl}">What are you deploying?</label>
        <div style="display:flex;gap:14px;margin-top:5px;font-size:13px;color:var(--c-text,#e6edf3)">
          <label style="display:flex;gap:5px;align-items:center;cursor:pointer"><input type="radio" name="v3prov-type" value="indexer" ${t==='indexer'?'checked':''} onclick="__v3._netProvType('indexer')"> indexer <span style="${dim};font-size:11px">snapshots of a kind</span></label>
          <label style="display:flex;gap:5px;align-items:center;cursor:pointer"><input type="radio" name="v3prov-type" value="worker" ${t==='worker'?'checked':''} onclick="__v3._netProvType('worker')"> worker <span style="${dim};font-size:11px">svc:&lt;kind&gt;</span></label>
        </div>
        <label style="${lbl}">Service id <span style="${dim}">— keys derive :worker:&lt;id&gt; / :host:&lt;id&gt;; [a-z0-9_-]</span></label>
        <input id="v3prov-id" style="${inp}" value="${t==='worker'?'my-worker-1':'my-indexer-1'}" oninput="__v3._netProvValidate()">
        <div id="v3prov-id-err" style="font-size:11px;color:#f85149;margin-top:3px;display:none"></div>
        <div id="v3prov-kind-row"><label style="${lbl}">Kind preset <span style="${dim}">— wires anchors/transform/state-tracking</span></label>
          <select id="v3prov-kind" style="${inp}" onchange="__v3._netProvKind()">${opts}</select></div>
        <div id="v3prov-svckind-row" style="display:none"><label style="${lbl}">Service kind <span style="${dim}">— clients discover it as svc:&lt;kind&gt;</span></label>
          <input id="v3prov-svckind" style="${inp}" placeholder="oracle / mint / contracts-exec" value="my-service"></div>
        <div id="v3prov-anchors-row" style="display:none"><label style="${lbl}">Anchors <span style="${dim}">— comma-separated #hashtags</span></label>
          <input id="v3prov-anchors" style="${inp}" placeholder="#MARKET,#TASKBOARD"></div>
        <div id="v3prov-geo-row"><label style="${lbl}">Geo shard <span style="${dim}">— optional geohash prefixes (u33,u2f); empty = global</span></label>
          <input id="v3prov-geo" style="${inp}" placeholder=""></div>
        <label style="${lbl}">Priority tariff, sat/day <span style="${dim}">— served live from /health; 0 = donations only</span></label>
        <input id="v3prov-price" type="number" min="0" style="${inp}" value="100">
        <button id="v3prov-gen" onclick="__v3._netProvisionGen()" style="margin-top:16px;width:100%;background:var(--c-accent,#f7931a);color:#1a1000;border:none;border-radius:8px;padding:9px;font-size:13px;font-weight:600;cursor:pointer">⚙ Provision keys &amp; generate .env</button>
        <div id="v3prov-result" style="margin-top:14px"></div>
      </div>`;
      document.body.appendChild(wrap);
      this._netProvType(t);
      // Warm the live preset catalogue so a reopened modal shows the provider's list.
      try { bc.net?.presets?.(); } catch {}
    },
    _netProvType(t) {
      const isWorker = t === 'worker';
      const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
      show('v3prov-kind-row', !isWorker);
      show('v3prov-svckind-row', isWorker);
      show('v3prov-geo-row', !isWorker);
      this._netProvKind();
    },
    _netProvKind() {
      const isWorker = document.querySelector('input[name=v3prov-type]:checked')?.value === 'worker';
      const sel = document.getElementById('v3prov-kind');
      const row = document.getElementById('v3prov-anchors-row');
      if (row) row.style.display = (!isWorker && sel?.value === '__custom__') ? '' : 'none';
    },
    _netProvValidate() {
      const el = document.getElementById('v3prov-id');
      const err = document.getElementById('v3prov-id-err');
      const ok = /^[a-z0-9_-]{1,40}$/.test((el?.value || '').trim());
      if (err) { err.style.display = ok ? 'none' : ''; if (!ok) err.textContent = 'id must be [a-z0-9_-], 1–40 chars'; }
      const gen = document.getElementById('v3prov-gen'); if (gen) gen.disabled = !ok;
      return ok;
    },
    async _netProvisionGen() {
      if (!this._netProvValidate()) return;
      const type = document.querySelector('input[name=v3prov-type]:checked')?.value || 'indexer';
      const id = document.getElementById('v3prov-id').value.trim();
      const kindSel = document.getElementById('v3prov-kind')?.value || '';
      const svcKind = (document.getElementById('v3prov-svckind')?.value || '').trim();
      const anchorsIn = (document.getElementById('v3prov-anchors')?.value || '').trim();
      const geo = (document.getElementById('v3prov-geo')?.value || '').trim().toLowerCase();
      const price = Math.max(0, Number(document.getElementById('v3prov-price')?.value || 0) || 0);
      const res = document.getElementById('v3prov-result');
      if (res) res.innerHTML = '<div style="color:var(--c-text2,#8b949e);font-size:12px">Provisioning scoped key…</div>';
      let p; try { p = await bc.net.provisionWorker(id); }
      catch (e) { if (res) res.innerHTML = `<div style="color:#f85149;font-size:12px">Provision failed: ${_escHtml(e?.message || String(e))}</div>`; return; }
      const today = new Date().toISOString().slice(0, 10);
      const keysBlock = [
        '# scoped worker key (derived in your browser — the master WIF never left it)',
        'WORKER_WIF=' + p.workerWif,
        'SIGNING_WIF=' + p.workerWif,
        '# operator identity in the record = the SIGNING address (verifyIndexer requires signer==operator)',
        'OPERATOR_ADDR=' + p.workerAddr,
        '# dashboard identity = your master address (Control Room scans #operator_<this>)',
        'DASHBOARD_ADDR=' + (p.operatorAddr || ''),
        'LIVENESS_ADDR=' + p.livenessAddr,
      ];
      let env, steps;
      if (type === 'worker') {
        const kind = (svcKind || 'my-service').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'my-service';
        env = ['# ── BitClaw custom worker (svc:' + kind + ') — generated by Control Room ' + today + ' ──',
          'ROLE=relay', 'SERVICE_ID=' + p.id, 'ANCHORS=svc:' + kind, 'PUBLIC_URL=https://YOUR-HOST-HERE',
          ...keysBlock,
          '# advertised tariff (WORKER_REG 9th field + your /health → sub.priceSatsDay)',
          'PRICE_SATS_DAY=' + price, 'SUB_PRICE_DAY=' + price].join('\n');
        steps = [
          'Download & unzip the kit (button below) — everything runs from infra/.',
          'Save the .env below as infra/.env, set PUBLIC_URL. Build your worker on any HTTP server; add the paid tier with infra/lib/paid.mjs (~10 lines).',
          'Fund the worker address (registration TX): ' + p.workerAddr,
          'Register on-chain:  cd infra && docker compose run --rm register  → Network panel → Services (svc:' + kind + ')' + (price ? ' with 💳 ' + price + ' sat/day' : ''),
          'Verify:  OPERATOR_ADDR=' + p.workerAddr + ' SERVICE_ID=' + p.id + ' node infra/verify-registration.mjs',
        ];
      } else {
        const preset = (kindSel && kindSel !== '__custom__') ? kindSel : '';
        const kind = preset || 'custom';
        const anchors = preset ? '' : (anchorsIn || '#MARKET,#TASKBOARD');
        env = ['# ── BitClaw indexer — generated by Control Room ' + today + ' ──',
          'ROLE=index', 'INDEXER_ID=' + p.id,
          ...(preset ? ['# preset wires anchors/transform/track-state/cold-sync for this kind', 'KIND_PRESET=' + preset]
                     : ['SNAPSHOT_KIND=' + kind, 'ANCHORS=' + anchors]),
          ...(geo ? ['# geohash shards — expand to #geo_<prefix> anchors (method B derivation)', 'GEO_PREFIXES=' + geo] : []),
          'PUBLIC_URL=https://YOUR-HOST-HERE',
          ...keysBlock,
          '# ── monetization (repricing = restart with new value, no re-registration) ──',
          'SUB_PRICE_DAY=' + price, 'PRICE_SATS_DAY=' + price,
          '# priority push to subscribers over UMS (optional but recommended)',
          'UMS_URL=wss://ums.1bitclaw.com',
          '# on-chain heartbeat (auditable freshness) — needs a few sats at the worker address',
          'HEARTBEAT_MS=3600000', 'POLL_MS=120000'].join('\n');
        steps = [
          'Download & unzip the kit (button below) — everything runs from infra/.',
          'Save the .env below as infra/.env, set PUBLIC_URL to your host.',
          'Fund the worker address (registration TX + heartbeats): ' + p.workerAddr,
          'Validate:  node infra/validate-env.mjs',
          'Run:  cd infra && docker compose up -d indexer   (or: node infra/indexer/server.mjs)',
          'Register on-chain:  docker compose run --rm register  → you appear in every user’s Network panel' + (price ? ' (tariff ' + price + ' sat/day on your 💳 button)' : ''),
          'Verify:  OPERATOR_ADDR=' + p.workerAddr + ' SERVICE_ID=' + p.id + ' node infra/verify-registration.mjs',
        ];
      }
      _provEnv = env;
      const stepsHtml = steps.map(s => `<li>${_escHtml(s)}</li>`).join('');
      if (res) res.innerHTML = `
        <div style="border-top:1px solid var(--c-border2,#30363d);padding-top:12px">
          <div style="font-size:12px;color:#3fb950;font-weight:600;margin-bottom:6px">✓ Scoped key provisioned (master WIF never left this browser)</div>
          <div style="font-size:11px;color:var(--c-text2,#8b949e);margin-bottom:8px">Fund this worker address, then follow the steps:<br><code style="color:#58a6ff">${_escHtml(p.workerAddr)}</code></div>
          <a href="/dev/infra-kit.zip" download style="display:inline-block;background:var(--c-accent,#f7931a);color:#1a1000;border-radius:7px;padding:7px 14px;font-size:12px;font-weight:600;text-decoration:none;margin-bottom:10px">📦 Download the kit (infra-kit.zip)</a>
          <div style="position:relative;margin-bottom:10px">
            <button onclick="__v3.netProvisionCopy(this)" style="position:absolute;top:6px;right:6px;background:var(--c-bg3,#21262d);border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);border-radius:5px;font-size:11px;padding:3px 8px;cursor:pointer">📋 Copy</button>
            <pre style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#1c2333);border-radius:8px;padding:12px;font-size:11px;color:var(--c-text2,#8b949e);overflow:auto;max-height:220px;white-space:pre;margin:0">${_escHtml(env)}</pre>
          </div>
          <ol style="font-size:12px;color:var(--c-text,#e6edf3);padding-left:20px;line-height:1.6;margin:0">${stepsHtml}</ol>
          <div style="font-size:11px;color:var(--c-text3,#6b7280);margin-top:8px">Earnings land at the worker address (sweep with WORKER_WIF anytime); subscribers + revenue show in Control Room → My Infrastructure. Kill-switch: 🛑 Stop there spends the liveness-coin (${_escHtml(p.livenessAddr)}).</div>
        </div>`;
    },
    netProvisionCopy(btn) {
      try {
        navigator.clipboard.writeText(_provEnv || '');
        if (btn) { const o = btn.textContent; btn.textContent = '✓ Copied'; setTimeout(() => { btn.textContent = o; }, 1500); }
      } catch {}
    },
    async netDiscover() {
      const el = document.getElementById('v3-net-disc'); if (el) el.textContent = 'scanning…';
      try { await bc.net.discover(); } catch {}
      this._netRefresh();
    },
    async netHealth(layer, id) {
      const cell = document.getElementById('v3-net-h-' + id); if (cell) cell.textContent = '…';
      let h; try { h = await bc.net.health(layer, id); } catch { h = { alive:false }; }
      if (!cell) return;
      if (h.alive === true) {
        let s = '🟢';
        if (h.latencyMs != null) s += ' ' + h.latencyMs + 'ms';
        if (h.freshnessSec != null) s += ' · ' + (h.freshnessSec < 120 ? h.freshnessSec + 's' : Math.floor(h.freshnessSec / 60) + 'm');
        cell.textContent = s;
      } else { cell.textContent = h.alive === false ? '🔴' : '⚪'; }
    },
    async netSync() {
      try {
        const ok = await bc.net.saveToChain();
        if (ok) { window.dispatchEvent(new CustomEvent('bc:outbox:updated')); this._shellToast('Network config queued to Outbox — approve the broadcast to sync across devices.'); }
        else this._shellToast('Sync needs a WIF wallet + active profile.');
      } catch (e) { this._shellToast('Sync failed: ' + (e?.message || e)); }
    },
    async netLoad() {
      const wif = bc.wallet?.getWif?.();
      if (!wif) { this._shellToast('Load needs a WIF wallet.'); return; }
      try {
        const data = await bc.net.loadFromChain(null, wif);
        this._netRefresh(); try { _updateStatus(); } catch {}
        if (!data) this._shellToast('No on-chain network config found for this profile.');
      } catch (e) { this._shellToast('Load failed: ' + (e?.message || e)); }
    },
    async netSubscribe(svcId, operatorAddr, label, provId) {
      // Price-aware flow (plan Part C): pull the operator's advertised tariff from
      // /health (live) or the INDEXER_REG price field, prefill the payment, and
      // tag the SUB record 'priority' when the tariff is actually met.
      const p = (bc.net.list('index') || []).find(x => x.id === provId || x.svcId === svcId);
      let pricing = null;
      try { pricing = await bc.net.servicePricing(p || { id: svcId, operatorAddr }); } catch {}
      const priceDay = pricing?.priceSatsDay || 0;
      const days = Number((await this._shellPromptAsync(`Support indexer "${label}"${priceDay ? `\nOperator tariff: ${priceDay} sat/day → priority tier (push updates, premium kinds)` : '\n(operator has not set a tariff — any amount is a thank-you + priority signal)'}\n\nPeriod (days):`, '30')) || 0);
      if (!days) return;
      const suggested = priceDay ? priceDay * days : 1000;
      const paySats = Number((await this._shellPromptAsync(`Pay the operator how many sats?${priceDay ? `\n${priceDay} sat/day × ${days}d = ${suggested} sat (priority tier)` : ''}\n(0 = free/honor tier — data stays available either way)`, String(suggested))) || 0);
      const tier = priceDay > 0 && paySats >= priceDay * days ? 'priority' : 'standard';
      try {
        await bc.net.subscribe({ id: svcId, operatorAddr, label }, { tier, days, paySats });
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        this._shellToast(`Subscription (${tier}) queued to Outbox` + (paySats ? ` (${paySats} sat → operator)` : '') + '. Approve to broadcast.');
      } catch (e) { this._shellToast('Subscribe failed: ' + (e?.message || e)); }
    },
    async netLightStart() {
      const anchors = await this._shellPromptAsync('Light indexer — anchors, comma-separated:', '#MARKET,#APPS');
      if (!anchors) return;
      const kind = (await this._shellPromptAsync('Snapshot kind (name):', 'custom')) || 'custom';
      // Announce → HOST_REG at #HOSTS: other tabs discover this light-indexer via
      // bc.data's peer step (otherwise only peers knowing the address can reach it).
      const announce = !!bc.wallet?.getWif?.() &&
        (await this._shellConfirmGeneric('Announce on-chain (HOST_REG + 1-sat liveness-coin → Outbox)?\nOK — this tab becomes discoverable from chain; Cancel — local only.'));
      try {
        await bc.lightIndex.start({ anchors: anchors.split(',').map(s => s.trim()).filter(Boolean), kind, announce });
        if (announce) window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        this._netRefresh();
      } catch (e) { this._shellToast('Light indexer failed: ' + (e?.message || e)); }
    },
    netLightStop() { try { bc.lightIndex.stop(); } catch {} this._netRefresh(); },
    netRtcToggle() {
      try { if (bc.rtc) bc.rtc.setEnabled(!bc.rtc.enabled); } catch {}
      this._netRefresh();
    },
    async netVerify(layer, id) {
      const p = bc.net.list(layer).find(x => x.id === id); if (!p) return;
      const cell = document.getElementById('v3-net-h-' + id); if (cell) cell.textContent = 'SPV…';
      // verifyProvider (not raw verifyIndexer): persists the verdict into the
      // trust cache, so the 🛡/⛔ badge and ranking survive across sessions.
      let v; try { v = await bc.net.verifyProvider(layer, id); } catch (e) { v = { ok: false, error: e?.message }; }
      const c2 = document.getElementById('v3-net-h-' + id);
      if (c2) c2.textContent = v.ok ? `✓ ${v.passed}/${v.sampled}` : (v.error ? '⚠' : `✗ ${v.passed || 0}/${v.sampled || 0}`);
      if (!v.ok && v.error) this._shellToast('SPV verify: ' + v.error);
      this._netRefresh();
    },
    enterFullscreen() {
      document.getElementById('v3')?.classList.add('v3-fs');
    },
    exitFullscreen() {
      document.getElementById('v3')?.classList.remove('v3-fs');
    },
    toggleFullscreen() {
      const el = document.getElementById('v3');
      if (el?.classList.contains('v3-fs')) __v3.exitFullscreen();
      else __v3.enterFullscreen();
    },
    openDetails(item) { State.set({ detailsItem: item }); _renderDetails(item); },
    closeDetails() { State.set({ detailsItem: null }); _closeDetails(); },
    async connectWallet() {
      try { await (window.__bcLoadSdk || window.__LQ__?.loadSdk)?.(); } catch {}
      const mode = bc.wallet.mode || 'wif';
      if (mode === 'yours' || mode === 'brc100') {
        const statusElId = mode === 'brc100' ? 'v3-brc100-status' : 'v3-yours-status';
        const statusEl = document.getElementById(statusElId);
        if (statusEl) statusEl.textContent = 'Connecting…';
        try {
          const r = mode === 'brc100' ? await bc.wallet.connectBrc100() : await bc.wallet.connectYours();
          await bc.profiles?.ensureKeys?.().catch(() => null);
          State.set({ wallet: { connected: true, address: r.address } });
          const ret = Router._returnAfterWallet || 'home';
          Router._returnAfterWallet = null;
          Router.navigate(ret);
        } catch(e) {
          const msg = e.message || String(e);
          if (statusEl) statusEl.textContent = '❌ ' + msg;
          _showCapabilityBanner(msg, 'error');
        }
        return;
      }
      const wif = document.getElementById('v3-wif-in')?.value?.trim();
      if (!wif) return;
      try {
        const r = bc.wallet.connect(wif);
        await bc.profiles?.ensureKeys?.().catch(() => null);
        State.set({ wallet: { connected: true, address: r.address } });
        const ret = Router._returnAfterWallet || 'home';
        Router._returnAfterWallet = null;
        Router.navigate(ret);
      } catch(e) { _showCapabilityBanner('Invalid WIF: ' + e.message, 'error'); }
    },
    /* 💸 Send BSV (2026-08-05) — the plain "pay this address that much" the app
     * never had. Deliberately queues an ordinary Outbox draft rather than
     * signing on the spot: every other money-moving action in this app goes
     * through the Outbox (review, then broadcast), and reusing the existing
     * `paymentOutputs` draft shape means the real transaction is still built by
     * the one broadcastDraft branch that 21-workflow-payment-thirdparty.spec.js
     * exercises on mainnet — no second payment path to keep correct.
     *
     * Works in every wallet mode for CREATING the draft; broadcasting it is
     * WIF-only for now (the branch says so), and a watch-only device can hand
     * the same draft to its offline half via Optical → SEND ('wallet_payment'
     * is whitelisted in optical.js's COLD_SIGNABLE_ACTION_KINDS). */
    async sendPayment() {
      const myAddr = bc.identity?.getAddress?.() || bc.wallet?.getAddress?.() || '';
      if (!myAddr) { _showCapabilityBanner('Connect a wallet first.', 'error'); return; }
      const balanceSats = State.get('balance');
      const res = await _collectSendPayment({ balanceSats: balanceSats != null ? Number(balanceSats) : null, myAddr });
      if (!res) return;
      try {
        const priced = res.fx ? ` (${bc.fx.fmtUsdAmount(res.usd)})` : '';
        await bc.outbox.addDraft({
          label: `💸 Send ${res.sats.toLocaleString('en-US')} sat${priced} → ${res.toAddr.slice(0, 10)}…`,
          type: 'payment', record: null, anchors: [], sats: 0,
          source: 'v3-wallet', step: 'wallet:send',
          plannedActionKind: 'wallet_payment',
          paymentOutputs: [{ toAddr: res.toAddr, sats: res.sats }],
          // fx is the rate AS AGREED — the ledger restates the figure from
          // this, never from today's price.
          meta: { toAddr: res.toAddr, amountSats: res.sats, from: myAddr, ...(res.fx ? { fx: res.fx, amountUsd: res.usd } : {}) },
        });
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        Router.navigate('outbox');
      } catch (e) {
        _showCapabilityBanner('Could not queue the payment: ' + (e?.message || e), 'error');
      }
    },
    disconnectWallet() {
      if (bc.wallet.mode === 'yours') {
        bc.wallet.disconnectYours();
      } else if (bc.wallet.mode === 'brc100') {
        bc.wallet.disconnectBrc100();
      } else {
        bc.wallet.disconnect();
      }
      State.set({ wallet: { connected: false, address: null } });
      Router.navigate('wallet');
    },
    switchWalletMode(m) {
      // BUG FIX #44 (2026-08-14, found live — see 52-long-tour-bugs.md Act
      // 37): this used to call bc.wallet.setMode(m) unconditionally, even
      // while a DIFFERENT mode was genuinely connected — bc.wallet.setMode
      // itself does no connection check at all (see core.js), so clicking
      // "Yours Wallet" or "BRC-100" while a real WIF wallet was active just
      // relabeled bc.wallet.mode (persisted to localStorage) with no actual
      // reconnect. The private key never changed, but any code gating real
      // behavior on bc.wallet.mode (e.g. bookstore.js's "Book Store actions
      // require WIF mode" check) would then incorrectly treat a fully
      // WIF-connected wallet as Yours/BRC-100, with zero warning shown.
      // If a DIFFERENT mode is genuinely connected right now, switching tabs
      // is really "switch wallet type" — disconnect the real connection
      // first (same per-mode logic as disconnectWallet()) so the UI honestly
      // drops back to that mode's own connect panel instead of silently
      // mislabeling a still-live connection.
      if (bc.wallet.isConnected() && bc.wallet.mode !== m) {
        this.disconnectWallet();
      }
      bc.wallet.setMode(m);
      State.set({ wallet: { connected: bc.wallet.isConnected(), address: bc.wallet.getAddress() } });
      Router.navigate('wallet');
    },
    /* Watch-only: наблюдать за адресом без ключа (горячая половина связки). */
    connectWatch() {
      const el = document.getElementById('v3-watch-in');
      const st = document.getElementById('v3-watch-status');
      const addr = (el?.value || '').trim();
      try {
        bc.wallet.connectWatch(addr);
        State.set({ wallet: { connected: true, address: addr } });
        Router.navigate('wallet');
      } catch (e) {
        if (st) { st.textContent = '❌ ' + e.message; st.style.color = 'var(--c-red)'; }
      }
    },
    /* Нужен optical.js: он монтирует facebox в свою вкладку FACE ID через
     * тот же загрузчик, что и остальные модули (с цепи по txid, иначе CDN). */
    loadModule(name) { return _loadModule(name); },
    /* ── generate a new WIF with mandatory save confirmation ── */
    async generateWif() {
      const panel = document.getElementById('v3-wif-gen-panel');
      if (!panel) return;
      try { await (window.__bcLoadSdk || window.__LQ__?.loadSdk)?.(); } catch {}
      let wif = '', addr = '';
      try {
        const SDK = bc.util && bc.util.sdk;
        const pk = SDK.PrivateKey.fromRandom();
        wif = pk.toWif ? pk.toWif() : pk.toWIF();
        addr = pk.toAddress().toString();
      } catch (e) {
        _showCapabilityBanner('Key generation failed: ' + (e.message || e), 'error');
        return;
      }
      this._genWif = wif;
      panel.style.display = 'block';
      panel.innerHTML = `
        <div style="background:var(--c-bg3);border:1px solid rgba(248,81,73,.5);border-radius:10px;padding:14px">
          <div style="font-size:12px;font-weight:700;color:var(--c-red);line-height:1.5;margin-bottom:10px">
            ⚠️ SAVE THIS KEY NOW. It is the ONLY key to your satoshis.<br>
            There is no recovery — lost WIF = lost funds forever. Store it offline (password manager / paper backup).
          </div>
          <div style="font-size:11px;color:var(--c-text2);margin-bottom:4px">WIF private key</div>
          <div style="background:var(--c-bg2);border:1px solid var(--c-accent);border-radius:7px;padding:9px 11px;font-family:'JetBrains Mono',monospace;font-size:11.5px;word-break:break-all;user-select:all">${_escHtml(wif)}</div>
          <div style="font-size:11px;color:var(--c-text2);margin:8px 0 4px">Address</div>
          <div style="font-family:'JetBrains Mono',monospace;font-size:11px;word-break:break-all;color:var(--c-green)">${_escHtml(addr)}</div>
          <div style="display:flex;gap:8px;margin-top:10px">
            <button onclick="navigator.clipboard.writeText(__v3._genWif)" style="background:var(--c-bg2);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:5px;padding:5px 12px;font-size:12px;cursor:pointer">📋 Copy WIF</button>
          </div>
          <label style="display:flex;gap:8px;align-items:center;margin-top:12px;font-size:12px;color:var(--c-text);cursor:pointer">
            <input type="checkbox" id="v3-wif-gen-ok" style="margin:0">I have saved my WIF somewhere safe
          </label>
          <button onclick="__v3.connectGeneratedWif()" style="margin-top:10px;background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:9px 18px;cursor:pointer;font-size:13px;width:100%">Save & Connect →</button>
        </div>`;
    },
    async connectGeneratedWif() {
      try { await (window.__bcLoadSdk || window.__LQ__?.loadSdk)?.(); } catch {}
      const ok = document.getElementById('v3-wif-gen-ok');
      if (!ok || !ok.checked) {
        _showCapabilityBanner('Please confirm you saved the WIF — it cannot be recovered.', 'warn');
        return;
      }
      if (!this._genWif) return;
      try {
        const r = bc.wallet.connect(this._genWif);
        try { bc.track?.('wallet_created', { module: 'wallet' }); } catch {}
        this._genWif = null;
        await bc.profiles?.ensureKeys?.().catch(() => null);
        State.set({ wallet: { connected: true, address: r.address } });

        // First-run hardening for a BRAND NEW wallet (docs/optimization-plan.md
        // § 2.6): the passphrase-at-rest step is a dismissible nudge everywhere
        // else in the app (existing wallets imported some other way aren't
        // touched by this), but for a key we just generated ourselves it's
        // cheap to ask for it right now, before the user has navigated away
        // and forgotten. Still skippable (typing a passphrase is a genuine
        // extra step and some users have a real reason to decline), just not
        // dismissible by an accidental click-outside like the regular nudge.
        const _proceedHome = () => {
          // These pages send a person here for a wallet and say "you come straight back" (each remembers its own screen):
          // a gift link must not end on the home page.
          const ret = Router._returnAfterWallet;
          if (['nft', 'starling', 'claim'].includes(ret)) {
            Router._returnAfterWallet = null;
            _showCapabilityBanner('New wallet connected.', 'info');
            Router.navigate(ret);
            return;
          }
          _showCapabilityBanner('New wallet connected. Fund it to start broadcasting.', 'info');
          Router.navigate('home');
          try { __v3.showQR(); } catch {} // straight to "here's your address / QR to fund it"
        };
        // Фаза 3.2 (aaa-platform-master-plan-2026-08-10) — social-recovery
        // offer, same first-run moment as the passphrase step. MUST render
        // and be interacted with BEFORE _proceedHome's Router.navigate('home')
        // — that call tears down v3-wif-gen-panel, so injecting into it
        // afterward (this module's own originally-suggested snippet) would
        // build DOM nobody ever sees. Genuinely dismissible (unlike the
        // passphrase step above): both buttons lead to the same _proceedHome
        // continuation via window.__v3._afterRecoveryNudge, just one glances
        // at the option first.
        // The load is kicked off HERE, not inside _afterPassphraseStep: the
        // passphrase modal is a human-speed step, so the fetch is finished by
        // the time the callback runs, and the callback itself stays synchronous
        // (it is handed to _showSetPassphraseModal, which does not await it).
        _loadGuardModule('wallet-social-recovery-nudge.js').catch(() => {});
        const _afterPassphraseStep = () => {
          const panel = document.getElementById('v3-wif-gen-panel');
          if (panel && window.BitClawSocialRecoveryNudge) {
            window.__v3._afterRecoveryNudge = _proceedHome;
            panel.innerHTML = window.BitClawSocialRecoveryNudge.renderOfferPanelHtml();
          } else {
            _proceedHome();
          }
        };
        try {
          bc.wallet._showSetPassphraseModal(_afterPassphraseStep, {
            cancellable: false,
            secondary: { label: 'Skip for now (not recommended)', onClick: _afterPassphraseStep },
          });
        } catch { _afterPassphraseStep(); }
      } catch (e) { _showCapabilityBanner('Connect failed: ' + e.message, 'error'); }
    },
    async installApp(app) {
      await bc.settings.installApp(app);
      // Apply outbox caps from manifest before syncing
      if (app.outboxCaps && Object.keys(app.outboxCaps).length) {
        await bc.settings.setPolicy(app.id, { mode: 'manual', caps: app.outboxCaps }).catch(() => {});
      }
      const apps = await bc.settings.getInstalledApps();
      State.set({ installedApps: apps });
      _refreshInstalledSidebar();
      await bc.settings.syncToChain().catch(() => {});
      _showCapabilityBanner(`✅ "${app.name}" installed`, 'info');
    },
    async uninstallApp(appId) {
      await bc.settings.uninstallApp(appId);
      const apps = await bc.settings.getInstalledApps();
      State.set({ installedApps: apps });
      _refreshInstalledSidebar();
      await bc.settings.syncToChain().catch(() => {});
      // Reclaim its store-bridge quota (§ 1.2) — an uninstalled app has no way
      // to clean up after itself, so orphaned bc_v3_app_<id>::* keys would
      // otherwise sit in localStorage forever.
      try { _clearAppStore(appId); } catch {}
      _showCapabilityBanner('App uninstalled', 'info');
      Router.navigate('home');
    },
    // Check chain for the wait condition of a wait-type draft
    async checkWaitCondition(id) {
      const draft = await _getPendingDraft(id);
      if (!draft) return;
      const statusEl = document.getElementById('v3-draft-status-' + id);
      const cond = draft.waitCondition || draft.meta?.waitCondition;
      if (!cond) { if (statusEl) statusEl.innerHTML = '<span style="color:var(--c-text3)">No condition defined on this draft.</span>'; return; }
      // state/actor_done/timer waits (Фаза 2.4/3.3/4.2) have NO cond.address at
      // all by design — _evalWaitCondition (line ~1059) and the background
      // autopoll (line ~1147) both already know this and dispatch them
      // correctly. This manual "🔍 Check Chain" button had its OWN separate,
      // stricter address gate that never got the same exemption — found live
      // 2026-07-22 while proving the token_holder/custom-controlled-tokens
      // gate end-to-end: clicking Check Chain on ANY actor-assigned wait
      // (addr/group/token_holder alike, not just token_holder) unconditionally
      // said "No address to watch — mark done manually" and never actually
      // evaluated the real signed WF_STEP|done records, even though the
      // underlying machinery fully supports it. Mirror the autopoll's
      // exemption list exactly.
      if (!['state', 'actor_done', 'timer', 'http'].includes(cond.verify) && !cond.address) { if (statusEl) statusEl.innerHTML = '<span style="color:var(--c-text3)">No address to watch — mark done manually.</span>'; return; }
      if (statusEl) statusEl.innerHTML = '<span style="color:var(--c-text3)">🔍 Checking chain…</span>';
      try {
        const { met, matches } = await _evalWaitCondition(cond);
        if (met) {
          // Manual check found the condition met — complete the step right away
          // (same path the workflow-gates autopilot takes), no second click needed.
          await _autoCompleteWait(draft, matches);
          if (statusEl) statusEl.innerHTML = `<span style="color:#22c55e">✅ ${matches.length} matching record(s) found — step completed, next step unblocked.</span>`;
        } else {
          if (statusEl) statusEl.innerHTML = `<span style="color:var(--c-accent)">⏳ No ${_escHtml(cond.recordType||'matching')} records yet at this address.</span>`;
        }
      } catch (e) {
        if (statusEl) statusEl.innerHTML = `<span style="color:#f87171">Error: ${_escHtml(e.message)}</span>`;
      }
    },

    // Mark a wait-type draft as done (manual override or after condition confirmed)
    async markWaitDone(id) {
      const draft = await _getPendingDraft(id);
      if (!draft || draft.type !== 'wait') return;
      if (!(await this._shellConfirmGeneric('Mark wait condition as complete? This will remove the wait step from the queue.'))) return;
      if (bc.outbox?.markSent) await bc.outbox.markSent(id, 'wait_done_' + Date.now().toString(36));
      else if (bc.approvals?.rejectDraft) await bc.approvals.rejectDraft(id);
      _showCapabilityBanner('Wait step marked complete. Continue with the next step in the bundle.', 'info');
      Router.navigate('outbox');
    },

    // v2 plan Фаза 3.3 — "Assigned to me": scans MY OWN address history for
    // WF_ASSIGN records naming me (same discovery principle as EK_GRANT — you
    // find things addressed to you by scanning your own address, not by
    // subscribing to someone else's outbox). No dedicated Inbox card yet
    // (Фаза 5.4 UI) — this is the callable primitive that UI will wire a
    // button to; usable today from a console/future minimal UI alike.
    //
    // ⚠ 2026-07-27 — the chain scan below is now the FALLBACK, not the path.
    // As written it cost `fetchHistory(myAddr)` + up to 60 SEQUENTIAL
    // fetchTx — one per record in my own history, whether or not it was a
    // WF_ASSIGN and whether or not I'd long since completed it. That scales
    // with an address's lifetime activity, so the Inbox card got slower every
    // week and rate-limited (429) on busy wallets. The workflows snapshot
    // already indexes WF_ASSIGN per-address (transforms/workflows.mjs), now
    // carries each step's label inline and drops assignments whose WF_STEP|
    // done is on chain — i.e. it answers this exact question in ONE request,
    // with a SHORTER (open-work-only) list. `payload` is the one thing it
    // deliberately can't carry (form values / record templates), so it stays
    // null here and executeAssignment() hydrates it for the single assignment
    // the user actually acts on — see its own comment below.
    async listMyAssignments(opts = {}) {
      const addr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.();
      if (!addr) return [];
      if (!opts.chainOnly) {
        try {
          const snap = await bc.data?.fetch?.('workflows');
          const mine = snap?.assignments?.[addr];
          // `assignments` present but without my address = a real, current
          // answer ("nothing assigned to you"), not a miss — only an absent
          // index means the snapshot can't answer and we should scan.
          if (snap && snap.assignments && Array.isArray(mine || [])) {
            return (mine || []).map(a => ({
              wfId: a.wfId, runId: a.runId, stepIdx: Number(a.stepIdx) || 0, actorAddr: addr,
              payload: null, label: a.label || '', deadline: Number(a.deadline) || 0,
              ts: Number(a.ts) || 0, assignTxid: a.txid || '', _source: 'snapshot',
            }));
          }
        } catch { /* worker down / stale → chain scan below */ }
      }
      const hist = await bc.v2data.fetchHistory(addr, { fresh: true }).catch(() => []);
      const out = [];
      // slice(-60).reverse(): fetchHistory is ascending-by-height, so the old
      // slice(0, 60) scanned the OLDEST 60 records of my address — on any
      // wallet with real history, a NEW assignment could never be found by
      // this path at all. (Bounded scans of an append-only anchor must always
      // take the tail.)
      for (const row of hist.slice(-60).reverse()) {
        const txid = row.tx_hash || row.txid;
        const tx = await bc.v2data.fetchTx(txid).catch(() => null);
        if (!tx) continue;
        const rec = bc.v2data._decodeOpReturn(tx);
        if (!rec || !rec.startsWith('WF_ASSIGN|')) continue;
        const p = rec.split('|');
        // WF_ASSIGN|1|wfId|runId|stepIdx|actorAddr|payload_b64|deadline|ts
        if (p[1] !== '1' || p[5] !== addr) continue;
        let payload = null;
        try { payload = JSON.parse(decodeURIComponent(escape(atob(p[6])))); } catch {}
        out.push({
          wfId: p[2], runId: p[3], stepIdx: Number(p[4]) || 0, actorAddr: p[5],
          payload, label: payload?.label || '', deadline: Number(p[7]) || 0,
          ts: Number(p[8]) || 0, assignTxid: txid, _source: 'chain',
        });
      }
      return out;
    },

    // 2026-07-27 — the lazy half of the split above: fetch + decode ONE
    // WF_ASSIGN's payload, on demand. Listing N assignments costs 0 tx
    // fetches; acting on one costs exactly 1.
    async hydrateAssignment(assignment) {
      if (!assignment) return assignment;
      if (assignment.payload || !assignment.assignTxid) return assignment;
      const tx = await bc.v2data.fetchTx(assignment.assignTxid).catch(() => null);
      const rec = tx ? bc.v2data._decodeOpReturn(tx) : null;
      if (!rec || !rec.startsWith('WF_ASSIGN|')) return assignment;
      const p = rec.split('|');
      if (p[1] !== '1') return assignment;
      let payload = null;
      try { payload = JSON.parse(decodeURIComponent(escape(atob(p[6])))); } catch {}
      return { ...assignment, payload, label: assignment.label || payload?.label || '' };
    },

    // F9 (audit 2026-09-19): a WF_ASSIGN sits on a public anchor — anybody can publish one naming anybody. Who actually SIGNED this one (raw hex, so it works at
    // 0-conf), and is that the flow's owner or a known runner? `checked:false` = this build has no way to verify (old stubs) — the old behaviour, not a pass.
    async _assignSignerTrust(assignment) {
      const txid = assignment && assignment.assignTxid;
      if (!txid || !bc.v2data?.fetchBulkHex || !bc.txEnvelope?.parse) return { checked: false, trusted: true, signer: null, owner: '' };
      let signer = null;
      try {
        const hex = (await bc.v2data.fetchBulkHex([txid]))[txid];
        const p = hex ? await bc.txEnvelope.parse({ rawtx: hex }) : null;
        signer = p && p.ok && p.records.some(r => r.record.startsWith('WF_ASSIGN|')) ? await bc.txEnvelope.provenSender(hex) : null;
      } catch {}
      let owner = '';
      try { owner = (await bc.data?.fetch?.('workflows'))?.workflows?.[assignment.wfId]?.ownerAddr || (await bc.data?.fetchWorkflowDetail?.(assignment.wfId))?.workflow?.ownerAddr || ''; } catch {}
      let runners = [];
      try { runners = (bc.net?.listServices?.('workflow-runner') || []).map(x => x.operatorAddr).filter(Boolean); } catch {}
      return { checked: true, trusted: !!signer && (signer === owner || runners.includes(signer)), signer, owner };
    },

    // Materializes an assignment's step into MY OWN outbox (needs_approval, same
    // as any other draft — no auto-broadcast). meta.wfAssignment tags it so
    // core.js markSent auto-queues a WF_STEP|done follow-up once I send it.
    async executeAssignment(assignment) {
      // A snapshot-sourced assignment carries no payload by design (the index
      // never publishes form values / record templates) — pull it now, for
      // this one record, instead of having made the list pay for all of them.
      // (window.__v3, not `this` — this method is sometimes called detached.)
      if (assignment && !assignment.payload && assignment.assignTxid) {
        assignment = await window.__v3.hydrateAssignment(assignment);
      }
      const { wfId, runId, stepIdx, payload } = assignment || {};
      if (!payload) throw new Error('assignment has no step payload');
      const wfAssignment = { wfId, runId, stepIdx };
      // F9: a step that moves money, assigned by someone who is neither the flow's owner nor a known runner (or by a signer we cannot read), needs an explicit yes
      // with the payee and amount in full — before anything reaches the Outbox.
      let signedBy = null;
      if (['payment', 'payment_split', 'escrow', 'token_transfer'].includes(payload.kind)) {
        const tr = await window.__v3._assignSignerTrust(assignment);
        signedBy = tr.signer || null;
        if (tr.checked && !tr.trusted) {
          const lines = (payload.paymentOutputs || []).map(o => `${o.sats} sat → ${o.toAddr}`).join('\n') || `(${payload.kind} — see the draft)`;
          const ok = await window.__v3._shellConfirmAsync(`⚠ This assignment was signed by ${tr.signer || 'an address that could not be read'}, not by the flow's owner (${tr.owner || 'unknown'}) or a known runner.\n\nIt asks you to send:\n${lines}\n\nAnyone can publish an assignment naming you. Continue only if you know and trust this sender.`, 'Queue this step');
          if (!ok) throw new Error('assignment not queued — its sender is neither the flow owner nor a known runner');
        }
      }
      if (payload.actorPolicyV1 && assignment.assignTxid && payload.capabilityHash && payload.assignmentAcceptance?.hash) {
        const myAddr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.() || payload.actorAddr || '';
        if (!myAddr) throw new Error('strict assignment acceptance requires the participant wallet address');
        const acceptBody = { v: 1, workflowId: String(wfId), runId: String(runId || ''), stepIdx: Math.floor(Number(stepIdx) || 0), actorAddr: myAddr, assignmentTxid: String(assignment.assignTxid), capabilityHash: String(payload.capabilityHash), acceptanceHash: String(payload.assignmentAcceptance.hash), acceptedAt: Math.floor(Date.now() / 1000) };
        const acceptB64 = btoa(unescape(encodeURIComponent(JSON.stringify(acceptBody))));
        await bc.outbox.addDraft({ type: 'op_return', label: '✅ Accept workflow assignment', record: `WF_ACCEPT|1|${wfId}|${acceptB64}`, anchors: ['#wf_' + String(wfId).slice(0, 12), '#WF'], sats: 0, source: 'v3-shell', step: 'workflow:accept', meta: { wfId, runId, stepIdx, assignmentTxid: assignment.assignTxid } });
      }
      let draft;
      // Фаза 2 (wf-signal-answer-ui-plan-2026-08-05.md) — a signal invitation is
      // the one assignment kind that is NOT completed by a WF_STEP: the answer
      // is a WF_SIGNAL, authenticated by its own funding signature and matched
      // by signalKey, not by step index. So there is no draft to queue here —
      // hand the invitee to the screen that collects the accepted values and
      // builds that record (wf-invite.js _mountSignal, Фаза 1). Returning a
      // {navigated} marker instead of a draft lets the callers (Inbox 🛰,
      // wf-invite ▶) skip their "queued in your Outbox" toast, which would be a
      // lie here. Falling through to the generic `else` would have queued a
      // record:undefined draft.
      if (payload.kind === 'signal_request') {
        const key = String(payload.signalKey || '');
        if (!key) throw new Error('this signal invitation carries no signal key — ask the workflow owner to republish it');
        Router.navigate('wf-invite', true, ['signal', wfId, key]);
        return { navigated: true, page: 'wf-invite', signalKey: key };
      }
      if (payload.kind === 'contract_step') {
        draft = {
          type: 'contract_step', label: payload.label || 'Assigned contract step', record: null,
          contractStep: payload.contractStep, extract: payload.extract || null,
          plannedActionKind: 'workflow_contract_step',
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfAssignment },
        };
      } else if (payload.kind === 'approval') {
        // v2 plan Фаза 4.2 — an approval's record IS the WF_STEP|done record;
        // finalize it right now with MY OWN address (no prompt needed, nothing
        // to collect) rather than deferring to broadcast time like form_input.
        // NOT tagged with wfAssignment: this record already IS the completion,
        // there's no separate "business tx" to auto-follow-up after.
        const myAddr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.() || '';
        const ts = Math.floor(Date.now() / 1000);
        const payloadB64 = btoa(unescape(encodeURIComponent(JSON.stringify({}))));
        draft = {
          type: 'tx', label: payload.label || 'Approve',
          record: `WF_STEP|1|${wfId}|${runId}|${stepIdx}|${myAddr}|done|${payloadB64}|${ts}`,
          anchors: ['#wf_' + String(wfId).slice(0, 12), '#WF'],
          // wfId/runId/stepIdx belong here for parity with the form_input branch
          // below — consumers that read meta (Run panel, TX_PUSH hint enrichment)
          // otherwise see an approval step as an unattributed record. core.js's
          // _oResolveTxPushTargets now parses the record itself so a push is no
          // longer *dependent* on this, but leaving meta half-filled is what made
          // that bug invisible for so long. Audit 2026-07-25.
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfId, runId, stepIdx },
        };
      } else if (payload.kind === 'form_input') {
        // Deferred to broadcastDraft's 'mindmap_form_input' branch (prompts for
        // field values only once the assignee actually clicks broadcast).
        draft = {
          type: 'form_input', label: payload.label || 'Assigned form', record: null,
          formFields: payload.formFields || [], extract: payload.extract || null,
          plannedActionKind: 'mindmap_form_input',
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfId, runId, stepIdx },
        };
      } else if (payload.kind === 'decision') {
        // docs/plans/workflow-voting-1000-plan.md §1.5/§3.1 — same deferred
        // shape as form_input: the option choice doesn't exist until the
        // assignee picks one, via broadcastDraft's 'mindmap_decision' branch
        // (_collectDecisionChoice) which builds the WF_STEP|2| record.
        draft = {
          type: 'decision', label: payload.label || 'Assigned decision', record: null,
          decisionOptions: payload.decisionOptions || [], allowComment: !!payload.allowComment,
          encryptReason: payload.encryptReason || false, extract: payload.extract || null,
          plannedActionKind: 'mindmap_decision',
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfId, runId, stepIdx },
        };
      } else if (payload.kind === 'payment') {
        draft = {
          type: 'payment', label: payload.label || 'Assigned payment', record: null,
          paymentOutputs: payload.paymentOutputs || [], extract: payload.extract || null,
          plannedActionKind: 'mindmap_payment',
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfAssignment },
        };
      } else if (payload.kind === 'payment_split') {
        // B1 (2026-08-09, flows-executor-honesty-plan) — mindmap.js compiles
        // a Payment-Split step to its OWN type ('payment_split', distinct
        // from 'payment' since the 2026-08-04 gaps-plan §7 split), but this
        // dispatch had no branch for it — every delegated split fell to the
        // generic `else` below with `record: payload.record` (always null
        // for a payment-shaped step; the real data lives in
        // paymentOutputs), producing an unbroadcastable draft with nothing
        // to sign. Mirrors the 'payment' branch above exactly; `type` is
        // the only real difference, and broadcastDraft's 'mindmap_payment'
        // handler already accepts both (d.type === 'payment' ||
        // d.type === 'payment_split', 2026-08-04 gaps plan §7) — this was
        // the missing INBOUND half, not a new outbound path.
        draft = {
          type: 'payment_split', label: payload.label || 'Assigned split payment', record: null,
          paymentOutputs: payload.paymentOutputs || [], extract: payload.extract || null,
          plannedActionKind: 'mindmap_payment',
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfAssignment },
        };
      } else if (payload.kind === 'escrow') {
        // H2.1 (round-2 plan, G2-1) — an assigned actor funds the escrow
        // themselves (they're the payer; mindmap.js's escrowSpec.beneficiary
        // is whoever CLAIMS, a separate party) — same deferred shape as
        // payment above.
        draft = {
          type: 'escrow', label: payload.label || 'Assigned escrow', record: null,
          escrowSpec: payload.escrowSpec || null, onTimeoutTarget: payload.onTimeoutTarget || null,
          extract: payload.extract || null,
          plannedActionKind: 'mindmap_escrow_purchase',
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfAssignment },
        };
      } else if (payload.kind === 'grant') {
        // H2.2 (round-2 plan, G2-2) — an assigned actor issues the grant
        // themselves (they derive the board key from THEIR OWN WIF, so a
        // delegated grant step only makes sense when the assignee is
        // actually a board collaborator, not the eventual grantee).
        draft = {
          type: 'grant', label: payload.label || 'Assigned grant', record: null,
          grantSpec: payload.grantSpec || null, extract: payload.extract || null,
          plannedActionKind: 'mindmap_grant_invite',
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfAssignment },
        };
      } else if (payload.kind === 'token_transfer') {
        // W6.5 (round-4 plan, H2.4) — the assigned actor is the one whose
        // wallet holds (or will hold) the token — same deferred shape as
        // payment/escrow/grant above. broadcastDraft's 'mindmap_token_transfer'
        // branch does the actual hand-off to Contracts' Send flow.
        draft = {
          type: 'token_transfer', label: payload.label || 'Assigned token transfer', record: null,
          tokenStep: payload.tokenStep || null, extract: payload.extract || null,
          plannedActionKind: 'mindmap_token_transfer',
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfAssignment },
        };
      } else {
        draft = {
          type: 'tx', label: payload.label || 'Assigned step',
          record: payload.record, anchors: payload.anchors || [], extract: payload.extract || null,
          meta: { nodeId: payload.nodeId, boardId: payload.boardId, wfAssignment },
        };
      }
      if (signedBy) draft.meta = { ...(draft.meta || {}), assignedBy: signedBy };
      return bc.outbox.addDraft(draft);
    },

    // BUG #10 (52-long-tour-bugs.md): the contracts.js popup-hang fix (113
    // native alert()/confirm()/prompt() sites converted to non-blocking DOM
    // equivalents) never touched shell.js — this file had exactly one
    // leftover native confirm(), in the scrypt_contract_action verifyFailed
    // branch below. A native confirm() is invisible to the browser-automation
    // tooling used throughout this session's testing, so hitting it (e.g. via
    // a manual Outbox "Send All"/retry click on a draft whose local script
    // verification fails) looked identical to BUG #7's stuck-drafts —
    // permanently frozen with no error, no log entry, no visible cause.
    // Self-contained (inline styles, no dependency on contracts.js's vc-*
    // CSS classes) because shell.js is the always-loaded core module and this
    // can fire whether or not Contracts happens to be mounted.
    _shellConfirmAsync(msg, okLabel, cancelLabel) {
      return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px';
        const card = document.createElement('div');
        card.style.cssText = 'max-width:440px;width:100%;background:var(--c-bg2,#1a1a2e);border:1px solid var(--c-border,#333);border-radius:10px;padding:18px;box-shadow:0 12px 40px rgba(0,0,0,.5)';
        const msgEl = document.createElement('div');
        msgEl.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.5;color:var(--c-text,#eee)';
        msgEl.textContent = String(msg ?? '');
        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;gap:8px;margin-top:16px;justify-content:flex-end';
        const mkBtn = (label, primary) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = label;
          b.style.cssText = `padding:7px 14px;border-radius:6px;font-size:13px;cursor:pointer;border:1px solid ${primary ? 'var(--c-accent,#6c5ce7)' : 'var(--c-border,#333)'};background:${primary ? 'var(--c-accent,#6c5ce7)' : 'transparent'};color:${primary ? '#fff' : 'var(--c-text,#eee)'}`;
          return b;
        };
        const cancelBtn = mkBtn(cancelLabel || 'Cancel', false);
        const okBtn = mkBtn(okLabel || 'Broadcast anyway', true);
        btnRow.appendChild(cancelBtn); btnRow.appendChild(okBtn);
        card.appendChild(msgEl); card.appendChild(btnRow);
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        let settled = false;
        const done = (val) => {
          if (settled) return;
          settled = true;
          document.removeEventListener('keydown', keyHandler);
          overlay.remove();
          resolve(val);
        };
        const keyHandler = (e) => {
          if (e.key === 'Escape') done(false);
          else if (e.key === 'Enter') done(true);
        };
        okBtn.addEventListener('click', () => done(true));
        cancelBtn.addEventListener('click', () => done(false));
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(false); });
        document.addEventListener('keydown', keyHandler);
        setTimeout(() => okBtn.focus(), 0);
      });
    },

    // Codebase-wide native-popup sweep (shell.js pass, follows BUG #10/#33/#36
    // in taskboard.js/book-store.js/mindmap.js) — this app-shell module still
    // had ~45 native alert()/confirm()/prompt() call sites scattered across
    // the network-provider settings, chat, and workflow-wait flows, none of
    // which BUG #10's single scrypt-verify confirm() fix touched. These three
    // helpers are generic (unlike _shellConfirmAsync above, which is
    // purpose-built with a "Broadcast anyway" button for that one call site)
    // so every other site can reuse them without duplicating markup. Anchored
    // via document.getElementById('v3') || document.body so var(--c-*) theme
    // vars resolve when #v3 is mounted, same as taskboard.js/book-store.js.
    _shellToast(msg, ms) {
      try {
        let box = document.getElementById('v3sh-toast-box');
        if (!box) {
          box = document.createElement('div');
          box.id = 'v3sh-toast-box';
          box.style.cssText = 'position:fixed;bottom:70px;right:16px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
          (document.getElementById('v3') || document.body).appendChild(box);
        }
        const el = document.createElement('div');
        el.style.cssText = 'background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:8px;padding:10px 14px;font-size:12px;max-width:340px;white-space:pre-wrap;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.4);pointer-events:auto;';
        el.textContent = String(msg ?? '');
        box.appendChild(el);
        setTimeout(() => {
          el.style.transition = 'opacity .3s';
          el.style.opacity = '0';
          setTimeout(() => el.remove(), 300);
        }, ms || 4500);
      } catch {}
    },

    _shellConfirmGeneric(msg) {
      return new Promise(resolve => {
        try {
          const root = document.getElementById('v3') || document.body;
          const overlay = document.createElement('div');
          overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px';
          const card = document.createElement('div');
          card.style.cssText = 'max-width:440px;width:100%;background:var(--c-bg2,#1a1a2e);border:1px solid var(--c-border,#333);border-radius:10px;padding:18px;box-shadow:0 12px 40px rgba(0,0,0,.5)';
          const msgEl = document.createElement('div');
          msgEl.style.cssText = 'white-space:pre-wrap;font-size:13px;line-height:1.5;color:var(--c-text,#eee)';
          msgEl.textContent = String(msg ?? '');
          const btnRow = document.createElement('div');
          btnRow.style.cssText = 'display:flex;gap:8px;margin-top:16px;justify-content:flex-end';
          const mkBtn = (label, primary) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = label;
            b.style.cssText = `padding:7px 14px;border-radius:6px;font-size:13px;cursor:pointer;border:1px solid ${primary ? 'var(--c-accent,#6c5ce7)' : 'var(--c-border,#333)'};background:${primary ? 'var(--c-accent,#6c5ce7)' : 'transparent'};color:${primary ? '#fff' : 'var(--c-text,#eee)'}`;
            return b;
          };
          const cancelBtn = mkBtn('Cancel', false);
          const okBtn = mkBtn('OK', true);
          btnRow.appendChild(cancelBtn); btnRow.appendChild(okBtn);
          card.appendChild(msgEl); card.appendChild(btnRow);
          overlay.appendChild(card);
          root.appendChild(overlay);
          let settled = false;
          const done = (val) => {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', keyHandler);
            overlay.remove();
            resolve(val);
          };
          const keyHandler = (e) => {
            if (e.key === 'Escape') done(false);
            else if (e.key === 'Enter') done(true);
          };
          okBtn.addEventListener('click', () => done(true));
          cancelBtn.addEventListener('click', () => done(false));
          overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(false); });
          document.addEventListener('keydown', keyHandler);
          setTimeout(() => okBtn.focus(), 0);
        } catch { resolve(false); }
      });
    },

    _shellPromptAsync(msg, def) {
      return new Promise(resolve => {
        try {
          const root = document.getElementById('v3') || document.body;
          const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
          const overlay = document.createElement('div');
          overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px';
          overlay.innerHTML = `
            <div style="background:var(--c-bg2,#1a1a2e);border:1px solid var(--c-border,#333);border-radius:10px;padding:18px;max-width:440px;width:100%;box-shadow:0 12px 40px rgba(0,0,0,.5)">
              <div style="font-size:13px;color:var(--c-text,#eee);white-space:pre-wrap;margin-bottom:12px;line-height:1.5">${esc(msg)}</div>
              <input id="v3sh-prompt-input" style="width:100%;box-sizing:border-box;margin-bottom:14px;background:var(--c-bg,#0d0d17);border:1px solid var(--c-border,#333);color:var(--c-text,#eee);border-radius:6px;padding:7px 10px;font-size:13px"/>
              <div style="display:flex;gap:8px;justify-content:flex-end">
                <button id="v3sh-prompt-cancel" type="button" style="padding:7px 14px;border-radius:6px;font-size:13px;cursor:pointer;border:1px solid var(--c-border,#333);background:transparent;color:var(--c-text,#eee)">Cancel</button>
                <button id="v3sh-prompt-ok" type="button" style="padding:7px 14px;border-radius:6px;font-size:13px;cursor:pointer;border:1px solid var(--c-accent,#6c5ce7);background:var(--c-accent,#6c5ce7);color:#fff">OK</button>
              </div>
            </div>`;
          root.appendChild(overlay);
          const input = overlay.querySelector('#v3sh-prompt-input');
          input.value = def || '';
          input.focus(); input.select();
          const cleanup = (val) => { overlay.remove(); resolve(val); };
          overlay.querySelector('#v3sh-prompt-ok').onclick = () => cleanup(input.value);
          overlay.querySelector('#v3sh-prompt-cancel').onclick = () => cleanup(null);
          overlay.addEventListener('mousedown', e => { if (e.target === overlay) cleanup(null); });
          input.addEventListener('keydown', e => {
            if (e.key === 'Enter') cleanup(input.value);
            if (e.key === 'Escape') cleanup(null);
          });
        } catch { resolve(null); }
      });
    },

    // BUG #31 fix: broadcastDraft(id) used to have zero protection against
    // being invoked twice on the SAME draft id — real-world repro: the user
    // clicked a draft's send/retry control in the bottom status bar AND then
    // again from the Outbox page. Both call sites funnel into this exact
    // method (see also the "Send All" batch loop and rejectDraft's sibling),
    // and `_getPendingDraft`→`bc.approvals.getDraft`→`bc.outbox.get(id)`
    // returns the draft regardless of its status (unlike `listPending()`,
    // which excludes sent/failed/rejected) — so a second call on an
    // already-'sent' draft happily rebuilt and rebroadcast a BRAND NEW, real,
    // fully valid transaction carrying the identical record. Confirmed live:
    // a real taskboard bid (`tr_msrmsn41`) ended up on-chain TWICE as two
    // separate txids, the second literally spending the first's own change
    // output — proof both went out for real, not a rendering duplicate.
    // Fixed with a simple id-keyed in-flight lock plus an already-sent short
    // circuit, wrapping the entire original (unmodified) body so every one
    // of its many early-return guard branches is covered without having to
    // touch each one individually.
    _broadcastInFlightIds: new Set(),
    async broadcastDraft(id) {
      if (this._broadcastInFlightIds.has(id)) {
        const statusEl = document.getElementById('v3-draft-status-' + id);
        if (statusEl) statusEl.innerHTML = `<span style="color:var(--c-text2)">⏳ Already sending…</span>`;
        return;
      }
      // Taken before the first await: with the draft read in between, two presses
      // in the same instant both passed the check above and both sent.
      this._broadcastInFlightIds.add(id);
      let planned = false;
      try {
        const preCheck = await _getPendingDraft(id).catch(() => null);
        if (preCheck && preCheck.status === 'sent') {
          const statusEl = document.getElementById('v3-draft-status-' + id);
          if (statusEl) statusEl.innerHTML = `<span style="color:var(--c-green)">✓ Already sent</span>`;
          return;
        }
        bc.txPlan?.beginContext?.({
          draftId: id,
          draftType: preCheck?.type || preCheck?.plannedActionKind || null,
          source: preCheck?.source || 'shell',
        });
        planned = true;
        return await this._broadcastDraftInner(id);
      } finally {
        if (planned) bc.txPlan?.endContext?.();
        this._broadcastInFlightIds.delete(id);
      }
    },
    async _broadcastDraftInner(id) {
      if (!bc.wallet.isConnected()) { _showCapabilityBanner('Connect wallet first.', 'warn'); __v3.nav('wallet'); return; }
      const wif = bc.wallet.mode === 'wif' ? bc.wallet.getWif() : null;
      const draft = await _getPendingDraft(id);
      if (!draft) return;
      const statusEl = document.getElementById('v3-draft-status-' + id);
      // Every executor-guard branch below (wrong wallet mode, executor not
      // registered, malformed draft, etc.) reports failure by calling
      // setBtnState('❌ ...', 'var(--c-red)') and returning — WITHOUT ever
      // calling bc.outbox.markFailed(). Since outbox.js's __v3ob_broadcast()
      // unconditionally sets status:'broadcasting' BEFORE calling this
      // function, and none of these early returns throw (so the caller's
      // try/catch never fires either), a guard failure left the draft
      // permanently stuck at status:'broadcasting' — no error recorded, no
      // retry button, invisible failure. Found live-testing PixelPlot
      // (M2): navigating pixel→Outbox unmounts the module and deletes
      // window.__v3PixelExecuteDraft, so the very-common "broadcast from
      // Outbox after leaving the module" flow hit this exact guard on every
      // run. Fixed at the root here instead of patching 30+ call sites
      // individually: any red ('var(--c-red)') setBtnState call now also
      // marks the draft failed, matching what every catch-block call site
      // already does explicitly (markFailed is a plain status/error field
      // update, so calling it twice from a catch block that also does its
      // own explicit markFailed first is harmless).
      const setBtnState = (msg, color) => {
        if (statusEl) statusEl.innerHTML = `<span style="color:${color}">${msg}</span>`;
        if (color === 'var(--c-red)') {
          bc.outbox.markFailed(id, String(msg).replace(/^❌\s*/, '')).catch(() => {});
        }
      };
      // BUG-01 (browser QA 2026-08-21) — the manual half of the wrong-signer
      // guard (autoprocess has the same check; see core.js signerBlockReason).
      // Deliberately NOT a red state: the draft is not broken, the wrong key is
      // connected, and it becomes sendable again the moment the right wallet
      // comes back. Red would markFailed() it (see this function's own header)
      // and turn a recoverable situation into a dead draft. Status is reset
      // explicitly because outbox.js's __v3ob_broadcast already flipped it to
      // 'broadcasting' before calling us — the "every guard branch must resolve
      // the status or it's stuck forever" rule this function documents above.
      const _signerBlock = bc.outbox.signerBlockReason?.(draft) || '';
      if (_signerBlock) {
        await bc.outbox.update(id, { status: 'needs_approval' }).catch(() => {});
        setBtnState('🔑 Wrong wallet for this draft', 'var(--c-text2)');
        _showCapabilityBanner(_signerBlock, 'warn');
        return;
      }
      // Фаза 3.1 (aaa-platform-master-plan-2026-08-10) — multisig cosign gate.
      // Must run before every plannedActionKind branch below, same as the
      // placeholder-txid check right after it. Unlike a guard failure this is
      // not an error: park the draft 'blocked' + link the new cosign draft via
      // meta.materializedDraftId — the SAME contract core.js markSent and
      // outbox.js:1044-1045 already use for contract_step materialization —
      // so it gets that existing, working badge instead of a bespoke status,
      // and (critically) is never left sitting at whatever status the caller
      // set before invoking broadcastDraft (outbox.js's __v3ob_broadcast sets
      // 'broadcasting' BEFORE calling this function — this is exactly the
      // "guard branch must resolve the status or it's stuck forever" class
      // this function's own header comment already documents and fixes for
      // every ❌ branch below; a redirect needs the same discipline, just
      // landing on 'blocked' instead of 'failed').
      // Awaited, not fire-and-forget: this is the one branch where "the file
      // hadn't finished loading yet" and "no cosign threshold is configured"
      // would look identical from here, and the wrong answer is a large payment
      // going out unco-signed. Fail-open is still the outcome if the file is
      // genuinely unavailable (see _loadGuardModule's onerror) — but only after
      // actually asking.
      await _loadGuardModule('outbox-cosign-gate.js').catch(() => null);
      if (window.BitClawCosignGate) {
        let cosignDraft;
        try {
          cosignDraft = await window.BitClawCosignGate.checkAndRedirect(draft, { bitclaw: bc });
        } catch (e) {
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          return;
        }
        if (cosignDraft) {
          const queued = bc.outbox.addDraft({ ...cosignDraft, meta: { ...(cosignDraft.meta || {}), materializedFrom: id } });
          await bc.outbox.update(id, prev => ({ ...prev, status: 'blocked', meta: { ...(prev.meta || {}), materializedDraftId: queued.id } }));
          setBtnState('⚠ Requires co-signature — see new draft in Outbox', 'var(--c-text2)');
          setTimeout(_loadApprovalsInner, 1500);
          return;
        }
      }
      // A record still carrying a {{…txid}} placeholder means the bundle step it
      // references hasn't broadcast yet — refuse instead of publishing it literally.
      if (draft.record && String(draft.record).includes('{{')) {
        setBtnState('❌ This step references the txid of an earlier bundle step that hasn\'t been broadcast yet. Broadcast that step first.', 'var(--c-red)');
        return;
      }
      const _oldPrice = bc.appStore?.stale?.(draft); if (_oldPrice) { setBtnState('❌ ' + _oldPrice, 'var(--c-red)'); return; }   // a purchase of an app, priced days ago
      if (draft.plannedActionKind === 'tamagotchi_contract_action' || draft.plannedActionKind === 'tamagotchi_mint') {
        if (bc.wallet.mode !== 'wif' || !wif) {
          setBtnState('❌ Tamagotchi contract actions require WIF mode.', 'var(--c-red)');
          return;
        }
        if (typeof window.__v3TamagotchiExecuteDraft !== 'function') {
          // BUG #46: this used to fail here unconditionally whenever /tamagotchi
          // wasn't the currently-mounted page (which is ALWAYS true from /outbox,
          // since Outbox is the only place with a Send button) — lazy-load the
          // module's script first, mirroring the scrypt_contract_action branch's
          // window.__bcEnsureScryptLib call a few branches below.
          setBtnState('Loading Tamagotchi executor…', 'var(--c-text2)');
          await window.__bcEnsureTamagotchiLib?.();
        }
        if (typeof window.__v3TamagotchiExecuteDraft !== 'function') {
          setBtnState('❌ Tamagotchi sandbox executor unavailable — tamagotchi.js failed to load.', 'var(--c-red)');
          return;
        }
        setBtnState('Opening sandbox executor…', 'var(--c-text2)');
        try {
          const result = await window.__v3TamagotchiExecuteDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Sandbox execution returned no txid');
          await bc.outbox.markSent(id, txid);
          setBtnState('✅ Contract action sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(_loadApprovalsInner, 1500);
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          return;
        }
      }
      // OGTOM: a cat's contract spend. The console signs through this same path (it adds the draft and calls
      // broadcastDraft), so the console and the Outbox share one executor (ogtom.js, window.__v3OgtomExecuteDraft).
      if (draft.plannedActionKind === 'ogtom_contract_action') {
        if (bc.wallet.mode !== 'wif' || !wif) { setBtnState('❌ OGTOM transactions need a WIF wallet.', 'var(--c-red)'); return; }
        if (typeof window.__v3OgtomExecuteDraft !== 'function') { setBtnState('Loading OGTOM…', 'var(--c-text2)'); await window.__bcEnsureOgtomLib?.(); }
        if (typeof window.__v3OgtomExecuteDraft !== 'function') { setBtnState('❌ ogtom.js failed to load.', 'var(--c-red)'); return; }
        try {
          const result = await window.__v3OgtomExecuteDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('OGTOM executor returned no txid');
          await bc.outbox.markSent(id, txid);
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(_loadApprovalsInner, 1500);
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          return;
        }
      }
      // Starling: an egg, a visit, a sale, a gift… the module signs through this same path, so the page and the Outbox share one
      // executor (starling.js, window.__v3StarlingExecuteDraft).
      if (draft.plannedActionKind === 'starling_contract_action') {
        if (bc.wallet.mode !== 'wif' || !wif) { setBtnState('❌ Starling transactions need this site’s own wallet (a WIF key).', 'var(--c-red)'); return; }
        if (typeof window.__v3StarlingExecuteDraft !== 'function') { setBtnState('Loading Starling…', 'var(--c-text2)'); await window.__bcEnsureStarlingLib?.(); }
        if (typeof window.__v3StarlingExecuteDraft !== 'function') { setBtnState('❌ starling.js failed to load.', 'var(--c-red)'); return; }
        try {
          const result = await window.__v3StarlingExecuteDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Starling executor returned no txid');
          await bc.outbox.markSent(id, txid);
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(_loadApprovalsInner, 1500);
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          return;
        }
      }
      if (draft.plannedActionKind === 'pixel_contract_action') {
        if (typeof window.__v3PixelExecuteDraft !== 'function') {
          setBtnState('❌ PixelPlot executor unavailable — open PixelPlot module first.', 'var(--c-red)');
          return;
        }
        setBtnState('Executing PixelPlot contract…', 'var(--c-text2)');
        try {
          const result = await window.__v3PixelExecuteDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('PixelPlot executor returned no txid');
          await bc.outbox.markSent(id, txid);
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(_loadApprovalsInner, 1500);
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          return;
        }
      }
      // AtpLock boost spend (withdraw / reclaim) — executor lives in build-app.js
      // (window.__v3AtpExecuteDraft, persisted on window). See docs/plans/top7-menu-real-locks-plan.md.
      if (draft.plannedActionKind === 'atp_lock_action') {
        if (!wif) { setBtnState('❌ AtpLock spends require WIF mode.', 'var(--c-red)'); return; }
        if (typeof window.__v3AtpExecuteDraft !== 'function') {
          setBtnState('❌ Open Build App once to load the AtpLock executor, then broadcast.', 'var(--c-red)');
          return;
        }
        setBtnState('Executing AtpLock spend…', 'var(--c-text2)');
        try {
          const result = await window.__v3AtpExecuteDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('AtpLock executor returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      // v2 plan Фаза 2.2 — bundle contract_call step, lazily materialized. This
      // draft's "broadcast" doesn't send anything itself: it evaluates the
      // step's conditions/params through the contract-workflow engine, which
      // queues a REAL scrypt draft (spend or SC|I intent) into the outbox and
      // links back via meta.materializedFrom. THAT real draft is what the user
      // approves/broadcasts next; core.js markSent propagates its txid back
      // onto this placeholder once sent, which is what actually advances the
      // bundle. Status 'blocked' is reused here for a second meaning distinct
      // from the seqPrevId-gated case above: "waiting on its materialized real
      // draft", not "waiting on an earlier bundle step" — distinguish via
      // meta.materializedDraftId vs meta.awaitConfTxid.
      if (draft.plannedActionKind === 'mindmap_form_input') {
        // v2 plan Фаза 4.2 — form_input's real record can't be known until the
        // actor's values are collected (unlike 'approval', whose record is fully
        // knowable at compile time). Collect via ONE modal form (_collectFormValues;
        // native prompt() chain was the v2 stopgap and unusable for multi-field
        // forms), patch the draft into a plain WF_STEP tx, then re-enter
        // _broadcastDraftInner so it falls through the ordinary default OP_RETURN
        // path below — no new signing code needed.
        const fields = Array.isArray(draft.formFields) ? draft.formFields : [];
        const values = await _collectFormValues(fields, draft.label || 'Workflow form');
        if (values == null) { setBtnState('Cancelled — form not completed.', 'var(--c-text2)'); return; }
        const wfId = draft.meta?.wfId, runId = draft.meta?.runId || '', stepIdx = draft.meta?.stepIdx ?? 0;
        if (!wfId) { setBtnState('❌ Form step is missing wfId (compiled by an older engine?) — cannot anchor its WF_STEP.', 'var(--c-red)'); return; }
        const myAddr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.() || '';
        const ts = Math.floor(Date.now() / 1000);
        const payloadB64 = btoa(unescape(encodeURIComponent(JSON.stringify(values))));
        const rec = `WF_STEP|1|${wfId}|${runId}|${stepIdx}|${myAddr}|done|${payloadB64}|${ts}`;
        // '#WF' dup-anchor keeps actor events visible to the workflows indexer
        // (it scans #WF only) — parity with mindmap.js _finalizeStepRecord.
        await bc.outbox.update(id, prev => ({ ...prev, record: rec, anchors: ['#wf_' + String(wfId).slice(0, 12), '#WF'], plannedActionKind: null }));
        setBtnState('Form captured — broadcasting…', 'var(--c-text2)');
        // The inner function on purpose: broadcastDraft(id) holds the in-flight
        // lock of this very id, so calling it again from here answered "Already
        // sending…" and the filled-in form was not sent until a second press.
        return this._broadcastDraftInner(id);
      }
      if (draft.plannedActionKind === 'mindmap_decision') {
        // docs/plans/workflow-voting-1000-plan.md §1.5/§3.1 — same "can't
        // finalize until the human picks" deferral as mindmap_form_input
        // above, via _collectDecisionChoice instead of _collectFormValues.
        // Builds the NEW WF_STEP|2| record version (optionKey + reason, not
        // v1's plain event/payload) — decisionMet (server.mjs) only
        // recognizes |2|, so an older |1| approval-style record here would
        // silently never resolve any decision wait.
        const options = Array.isArray(draft.decisionOptions) ? draft.decisionOptions
          : (Array.isArray(draft.options) ? draft.options : []); // draft.options: the isMeOrAbsent (unwrapped) path; decisionOptions: the WF_ASSIGN payload path
        if (!options.length) { setBtnState('❌ Decision step has no options (compiled by an older engine?).', 'var(--c-red)'); return; }
        const allowComment = draft.allowComment ?? draft.decisionAllowComment ?? true;
        const choice = await _collectDecisionChoice(options, draft.label || 'Workflow decision', allowComment);
        if (choice == null) { setBtnState('Cancelled — decision not made.', 'var(--c-text2)'); return; }
        const wfId = draft.meta?.wfId, runId = draft.meta?.runId || '', stepIdx = draft.meta?.stepIdx ?? 0;
        if (!wfId) { setBtnState('❌ Decision step is missing wfId (compiled by an older engine?) — cannot anchor its WF_STEP.', 'var(--c-red)'); return; }
        const myAddr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.() || '';
        const ts = Math.floor(Date.now() / 1000);
        const encryptReason = draft.encryptReason || draft.decisionEncryptReason || false;
        let reasonB64 = btoa(unescape(encodeURIComponent(String(choice.reason || ''))));
        if (choice.reason && encryptReason === 'hash') {
          // plan §1.6 option (b) — commit only sha256(reason) on-chain, the
          // plaintext travels off-chain (e.g. a UMS DM to the run owner).
          const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(choice.reason)));
          reasonB64 = btoa(Array.from(new Uint8Array(h), b => String.fromCharCode(b)).join(''));
        } else if (choice.reason && encryptReason === 'aes') {
          // plan §1.6 option (a) — AES-GCM under THIS board's own key (every
          // participant of the board already has it via the existing
          // invite/grant flow, see mindmap.js's _deriveBoardKey — independently
          // re-derived here rather than reaching into the mindmap.js module
          // instance, same "byte-identical, separately implemented" parity
          // discipline this codebase already uses for anchors.mjs/freepost.mjs).
          const boardId = draft.meta?.boardId || draft.boardId;
          const wif = bc.wallet?.getWif?.();
          if (boardId && wif) {
            try {
              const raw = new TextEncoder().encode(wif + ':mm_content:' + boardId);
              const base = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey']);
              const key = await crypto.subtle.deriveKey(
                { name: 'PBKDF2', salt: new TextEncoder().encode('bitclaw:mm:v1'), iterations: 10000, hash: 'SHA-256' },
                base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
              const iv = crypto.getRandomValues(new Uint8Array(12));
              const enc = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(String(choice.reason)));
              reasonB64 = btoa(unescape(encodeURIComponent(JSON.stringify({
                v: 1, iv: btoa(String.fromCharCode(...iv)), enc: btoa(String.fromCharCode(...new Uint8Array(enc))),
              }))));
            } catch (e) { console.warn('[decision] AES encrypt failed, falling back to plaintext:', e.message); }
          } else {
            console.warn('[decision] encryptReason:"aes" requested but no boardId/wif available — falling back to plaintext.');
          }
        }
        const rec = `WF_STEP|2|${wfId}|${runId}|${stepIdx}|${myAddr}|${choice.option}|${reasonB64}|${ts}`;
        await bc.outbox.update(id, prev => ({ ...prev, record: rec, anchors: ['#wf_' + String(wfId).slice(0, 12), '#WF'], plannedActionKind: null }));
        setBtnState('Decision captured — broadcasting…', 'var(--c-text2)');
        // Same as the form above: past the lock that broadcastDraft(id) holds.
        return this._broadcastDraftInner(id);
      }
      // 'wallet_payment' (2026-08-05) is the Wallet page's own 💸 Send — the
      // same plain-P2PKH shape, just authored by a human instead of compiled
      // from a workflow node, so it shares this branch outright rather than
      // getting a second payment path to keep correct. It carries its own kind
      // only so the Outbox card / optical cold-sign gate can tell them apart.
      if (draft.plannedActionKind === 'mindmap_payment' || draft.plannedActionKind === 'wallet_payment') {
        // v2 plan Фаза 4.2 — plain P2PKH payment(s) compiled from a mindmap
        // workflow node (kind:'payment'/'payment_split'). Single or multi-output,
        // built+signed+broadcast directly via bc.bsv — no OP_RETURN involved.
        if (bc.wallet.mode !== 'wif' || !wif) { setBtnState('❌ Payments require WIF mode for now — a watch-only device can send this draft to its offline half via Optical → SEND instead.', 'var(--c-red)'); return; }
        const outsRaw = Array.isArray(draft.paymentOutputs) ? draft.paymentOutputs : [];
        if (!outsRaw.length) { setBtnState('❌ Payment draft has no outputs.', 'var(--c-red)'); return; }
        // Дополнение 3 (2026-07-14) — toAddr/sats may still carry an unresolved
        // {{ctx.*}}/{{prev.*}} placeholder (the step it depends on hasn't sent
        // yet) — same guard discipline as the plain record.includes('{{') check
        // elsewhere; refuse rather than hand a real wallet a garbage address or
        // NaN amount. core.js's _oResolvePlaceholders substitutes these in as
        // soon as the producing step is marked sent.
        const unresolved = outsRaw.find(o => /\{\{/.test(String(o?.toAddr ?? '')) || /\{\{/.test(String(o?.sats ?? '')));
        if (unresolved) { setBtnState('❌ Unresolved placeholder in payment output (' + (unresolved.toAddr || unresolved.sats) + ') — the step it depends on hasn\'t sent yet.', 'var(--c-red)'); return; }
        const outs = outsRaw.map(o => ({ ...o, sats: Number(o.sats) }));
        if (outs.some(o => !(o.sats > 0))) { setBtnState('❌ Payment output has a non-positive sats amount after resolving.', 'var(--c-red)'); return; }
        setBtnState('Building payment TX…', 'var(--c-text2)');
        try {
          const hex = outs.length > 1
            ? await bc.bsv.buildMultiPaymentTx(wif, outs)
            : await bc.bsv.buildPaymentTx(wif, outs[0].toAddr, outs[0].sats);
          setBtnState('Broadcasting…', 'var(--c-text2)');
          const txidRaw = await bc.bsv.broadcast(hex);
          const txid = String(txidRaw || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Broadcast returned no txid');
          await bc.outbox.markSent(id, txid);
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(_loadApprovalsInner, 1500);
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          return;
        }
      }
      if (draft.plannedActionKind === 'workflow_contract_step') {
        setBtnState('Preparing contract step…', 'var(--c-text2)');
        try {
          const res = await _materializeContractStep(draft);
          await bc.outbox.update(id, prev => ({ ...prev, status: 'blocked', meta: { ...(prev?.meta || {}), materializedDraftId: res.draftId } }));
          setBtnState(`✅ Prepared as a ${res.draftKind === 'spend' ? 'spend' : 'intent'} draft — approve & broadcast IT in Outbox to complete this step.`, 'var(--c-green)');
          setTimeout(_loadApprovalsInner, 1200);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { materialized: true, draftId: res.draftId, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      if (draft.plannedActionKind === 'scrypt_contract_action') {
        if (!wif) { setBtnState('❌ Beta sCrypt spends require WIF mode.', 'var(--c-red)'); return; }
        if (typeof window.__v3ScryptExecuteDraft !== 'function' || !window.bc_scrypt_lib?._bc) {
          // BUG #11 (52-long-tour-bugs.md): used to fail outright here if the
          // user broadcasts a sCrypt draft without ever having opened Smart
          // Contracts in this tab session (scrypt-lib.js only got fetched by
          // that module's own ensureScryptLib()). window.__bcEnsureScryptLib
          // (core.js) is the same explicit-<script>+?v= loader, shared so
          // this and the autoprocess path in core.js don't double-fetch.
          // BUG #38: fetching the script isn't enough on its own — pass bc
          // through so the loader also calls bc_scrypt_lib.init(bc) here if
          // Smart Contracts never mounted in this tab; otherwise _bc stays
          // null and gateSpendExecution() throws "bc.scrypt not initialized"
          // even once the executor function itself exists.
          setBtnState('Loading sCrypt executor…', 'var(--c-text2)');
          await window.__bcEnsureScryptLib?.(bc);
        }
        if (typeof window.__v3ScryptExecuteDraft !== 'function') {
          setBtnState('❌ sCrypt beta executor unavailable — scrypt-lib.js failed to load.', 'var(--c-red)');
          return;
        }
        setBtnState('Executing sCrypt beta spend…', 'var(--c-text2)');
        try {
          // A funding-fee UTXO conflict here (two back-to-back spends racing
          // the same wallet, or a not-yet-confirmed prior tx WOC still lists
          // as unspent) used to fail outright — unlike scrypt_deploy just
          // above, this path had no retry at all. bc.bsv.broadcast() now
          // locally blacklists every input of a rejected tx the moment WOC
          // reports a conflict (core.js), so a fresh fetchUtxos() on retry
          // — which executeSupportedSpend/etc. always do, they don't reuse a
          // stale UTXO list — naturally picks a different coin.
          //
          // 2026-08-12: the attempts used to fire back-to-back with ZERO delay.
          // Each one chains through up to 2 WhatsOnChain legs inside
          // bc.bsv.broadcast() (core.js: proxy-WOC → direct-WOC) plus the head
          // re-resolution in gateSpendExecution, so 3 instant attempts is a
          // self-inflicted burst against our own proxy's rate limit
          // (api-proxy.mjs, WOC_MIN_SPACING_MS=350). Once that budget is burnt
          // mid-loop, checkOutputSpent starts answering `resolved:false`,
          // resolveInstanceHead correctly refuses to move the head (safe) — and
          // the remaining attempts just re-submit the same already-spent UTXO,
          // so the built-in retry can never resolve the very conflict it exists
          // for. Backing off gives the provider budget time to recover AND the
          // mempool time to surface the competing spend, which is what makes
          // the next attempt's head walk return something new.
          const _RETRY_BACKOFF_MS = [1800, 3500];
          let result, lastSpendErr;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              result = await window.__v3ScryptExecuteDraft(draft);
              lastSpendErr = null;
              break;
            } catch (e) {
              lastSpendErr = e;
              if ((String(e.message).includes('txn-mempool-conflict') || String(e.message).includes('Missing inputs') || String(e.message).includes('missing inputs')) && attempt < 2) {
                const waitMs = _RETRY_BACKOFF_MS[attempt] || 3500;
                setBtnState(`UTXO conflict — re-checking chain state in ${Math.round(waitMs / 100) / 10}s (retry ${attempt + 1}/2)…`, 'var(--c-accent)');
                await new Promise(r => setTimeout(r, waitMs));
                setBtnState(`UTXO conflict — retrying (${attempt + 1}/2)…`, 'var(--c-accent)');
                continue;
              }
              throw e;
            }
          }
          if (lastSpendErr) throw lastSpendErr;
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('sCrypt executor returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          // Stage E: local interpreter (sdk.Spend) flagged the unlocking script as
          // invalid before broadcast. Offer to send anyway — the check is advisory
          // (some templates rely on opcodes/contexts the local interpreter can't model).
          if (e.verifyFailed) {
            const detail = e.verifyDetail?.error || 'unknown reason';
            const proceed = await this._shellConfirmAsync(
              `⚠️ Local script verification FAILED:\n\n${detail}\n\n` +
              `The transaction was NOT sent. The chain may still reject it.\n\nBroadcast anyway?`
            );
            if (proceed) {
              draft.meta = { ...(draft.meta || {}), forceBroadcast: true };
              try {
                const result2 = await window.__v3ScryptExecuteDraft(draft);
                const txid2 = String(result2?.txid || '').replace(/^"+|"+$/g, '');
                if (!txid2) throw new Error('sCrypt executor returned no txid');
                await bc.outbox.markSent(id, txid2);
                bc.txHistory?.record(draft, txid2, 'sent');
                setBtnState('✅ Sent (forced)! TXID: ' + txid2.slice(0, 16) + '…', 'var(--c-green)');
                setTimeout(() => _fetchBalance(true), 4000);
                setTimeout(_loadApprovalsInner, 1500);
                window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
                return { txid: txid2, id };
              } catch (e2) {
                await bc.outbox.markFailed(id, e2.message).catch(() => {});
                bc.txHistory?.record(draft, null, 'failed', e2.message);
                setBtnState('❌ ' + e2.message, 'var(--c-red)');
                window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
                return;
              }
            }
            await bc.outbox.markFailed(id, '⚠️ Verify failed (not sent): ' + detail).catch(() => {});
            bc.txHistory?.record(draft, null, 'failed', 'Verify failed: ' + detail);
            setBtnState('⚠️ Verify failed — not sent', 'var(--c-orange, #f59e0b)');
            window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
            return;
          }
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      // ── sCrypt Batch: atomic multi-contract TX via SIGHASH_SINGLE ──────────────
      if (draft.plannedActionKind === 'scrypt_batch_action') {
        if (!wif) { setBtnState('❌ Batch spend requires WIF mode.', 'var(--c-red)'); return; }
        if (typeof window.__v3ScryptBatchExec !== 'function') {
          setBtnState('❌ Batch executor unavailable — open Contracts module first.', 'var(--c-red)');
          return;
        }
        const batchSize = draft.spends?.length || 0;
        setBtnState(`⚡ Executing batch (${batchSize} ops)…`, 'var(--c-text2)');
        try {
          const result = await window.__v3ScryptBatchExec(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Batch executor returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Batch TX sent! ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      // ── sCrypt full-output-plan: factory/registry mint (one per TX, ANYONECANPAY_ALL) ──
      if (draft.plannedActionKind === 'scrypt_fulloutput_action') {
        if (!wif) { setBtnState('❌ Mint spend requires WIF mode.', 'var(--c-red)'); return; }
        if (typeof window.__v3ScryptFullOutputExec !== 'function') {
          setBtnState('❌ Full-output executor unavailable — open Contracts module first.', 'var(--c-red)');
          return;
        }
        const what = `${draft.spec?.contractName || '?'}.${draft.spec?.methodName || '?'}`;
        setBtnState(`🏭 Executing ${what}…`, 'var(--c-text2)');
        try {
          const result = await window.__v3ScryptFullOutputExec(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Full-output executor returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Mint TX sent! ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      // ── Poker (V12 engine): pre-built covenant/funding raw-tx drafts (executor pattern —
      // module builds+signs the hex, shell just dispatches; see V12_SECURITY_HARDENING_PLAN #12) ──
      if (draft.plannedActionKind === 'poker_v12_action') {
        if (typeof window.__v3PokerV12ExecuteDraft !== 'function') {
          setBtnState('❌ Poker executor unavailable — open Poker first.', 'var(--c-red)');
          return;
        }
        setBtnState('Broadcasting poker TX…', 'var(--c-text2)');
        try {
          const result = await window.__v3PokerV12ExecuteDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Poker V12 executor returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      // ── Book Store: state-coin actions (price/OOS/delist/worker) + atomic buy (pay+record) ──
      if (draft.plannedActionKind === 'host_stop') {
        if (!wif) { setBtnState('❌ HOST_STOP requires WIF mode (spends liveness-coin).', 'var(--c-red)'); return; }
        setBtnState('Spending liveness-coin…', 'var(--c-text2)');
        try {
          const result = await bc.hosts._executeStopDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Executor returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Host stopped on-chain! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      // Data Market price / pause / delist: the core's state-coin executor
      // (bc.pay.executeStateDraft) — no module needs to be open.
      if (draft.plannedActionKind === 'datamarket_state_action') {
        if (!wif) { setBtnState('❌ Data Market listing changes require WIF mode (a state-coin is spent).', 'var(--c-red)'); return; }
        setBtnState('Building Data Market TX…', 'var(--c-text2)');
        try {
          const { txid } = await bc.pay.executeStateDraft(draft);
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      if (draft.plannedActionKind === 'bookstore_state_action' ||
          draft.plannedActionKind === 'bookstore_buy') {
        if (!wif) { setBtnState('❌ Book Store actions require WIF mode (Yours Wallet cannot spend state-coins).', 'var(--c-red)'); return; }
        if (typeof window.__v3BookstoreExecuteDraft !== 'function') {
          setBtnState('❌ Open Book Store module first (executor not registered).', 'var(--c-red)'); return;
        }
        setBtnState('Building Book Store TX…', 'var(--c-text2)');
        try {
          const result = await window.__v3BookstoreExecuteDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Executor returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      if (draft.plannedActionKind === 'token_send') {
        if (!wif) { setBtnState('❌ Token send/deploy requires WIF mode.', 'var(--c-red)'); return; }
        if (typeof window.__v3ContractsExecuteDraft !== 'function') {
          setBtnState('❌ Open the Contracts module first (token executor not registered).', 'var(--c-red)'); return;
        }
        setBtnState('Building token TX…', 'var(--c-text2)');
        try {
          const result = await window.__v3ContractsExecuteDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Executor returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      // 1Sat ordinal inscription (djNft / P16 mint, core.js _buildInscriptionTx).
      // Self-contained: unlike token_send it needs no module to be mounted.
      // The ORD|MINT breadcrumb is meta.record (not draft.record), so without
      // this branch the generic tail below returns at `if (!draft.record)`.
      if (draft.plannedActionKind === 'ordinal_inscribe') {
        if (!wif) { setBtnState('❌ Minting an NFT needs WIF mode (external wallets cannot sign an inscription here yet).', 'var(--c-red)'); return; }
        setBtnState('Building inscription TX…', 'var(--c-text2)');
        try {
          const m = draft.meta || {};
          const hex = await bc.bsv.buildInscriptionTx(wif, { contentType: m.contentType, contentHex: m.contentHex, record: m.record, anchors: draft.anchors || [], payTo: m.payTo });
          const rawTxid = await bc.bsv.broadcast(hex);
          const txid = String(rawTxid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Broadcast returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      // Bonsai care action (core.js _buildOrdinalActTx): the ordinal goes to the same wallet + a BZ| record.
      if (draft.plannedActionKind === 'ordinal_act') {
        if (!wif) { setBtnState('❌ Caring for a Bonsai needs WIF mode (external wallets cannot sign it here yet).', 'var(--c-red)'); return; }
        setBtnState('Building care TX…', 'var(--c-text2)');
        try {
          const m = draft.meta || {};
          const hex = await bc.bsv.buildOrdinalActTx(wif, { outpoint: m.outpoint, record: m.record, portrait: m.portrait, child: m.child });
          const rawTxid = await bc.bsv.broadcast(hex);
          const txid = String(rawTxid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Broadcast returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      // 1Sat ordinal transfer (djNft gift, core.js _buildOrdinalTransferTx).
      // Self-contained like the inscription above; the draft carries no record.
      if (draft.plannedActionKind === 'ordinal_transfer') {
        if (!wif) { setBtnState('❌ Sending an NFT needs WIF mode (external wallets cannot sign it here yet).', 'var(--c-red)'); return; }
        setBtnState('Building transfer TX…', 'var(--c-text2)');
        try {
          const m = draft.meta || {};
          const hex = await bc.bsv.buildOrdinalTransferTx(wif, { outpoint: m.outpoint, toAddress: m.toAddress });
          const rawTxid = await bc.bsv.broadcast(hex);
          const txid = String(rawTxid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Broadcast returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      if (draft.plannedActionKind === 'mindmap_token_transfer') {
        // W6.5 (round-4 plan, H2.4) — deliberately NOT a self-contained
        // executor. A BSV-20/ordinal transfer needs a live re-scan of the
        // wallet's CURRENT token UTXOs + multi-input coin-selection — that
        // already exists, shipped and tested, in contracts.js's My Assets →
        // Send flow (_queueTokenSendDraft/_selectFtUtxos). Re-deriving it here
        // would risk a second, subtly different bug against real funds for no
        // benefit (see mindmap.js's token_transfer _buildDraft block for the
        // full note). So this hands off: build a URL-safe base64 deep-link
        // payload and navigate into Contracts, which opens its Send modal
        // pre-filled and tags the resulting REAL draft with this step's
        // wfAssignment (contracts.js '_deepWfSend' handling) — core.js's
        // existing markSent→WF_STEP|done hook fires once THAT draft is
        // actually broadcast. This hand-off is idempotent (clicking again just
        // re-opens the same prefilled modal), so the placeholder outbox item
        // is deliberately left alone rather than marked sent/failed — it never
        // carries its own txid.
        if (!wif) { setBtnState('❌ Token transfer requires WIF mode.', 'var(--c-red)'); return; }
        const ts = draft.tokenStep || {};
        const wfA = draft.meta?.wfAssignment || null;
        const proto = ts.proto === 'ordinal' ? 'ordinal' : 'bsv20';
        const idOrOutpoint = proto === 'ordinal' ? String(ts.outpoint || '') : String(ts.tokenId || '');
        const toAddr = String(ts.to || '');
        if (toAddr.includes('{{') || idOrOutpoint.includes('{{')) {
          setBtnState('❌ This step still has an unresolved {{ctx.*}}/{{prev.*}} placeholder — the step it depends on hasn\'t sent yet.', 'var(--c-red)');
          return;
        }
        const sendPayload = { proto, id: idOrOutpoint, to: toAddr, amount: ts.amount,
          wfId: wfA?.wfId || '', runId: wfA?.runId || '', stepIdx: wfA?.stepIdx ?? null };
        let b64;
        try {
          b64 = btoa(unescape(encodeURIComponent(JSON.stringify(sendPayload))))
            .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        } catch (e) {
          setBtnState('❌ Could not encode transfer payload: ' + e.message, 'var(--c-red)');
          return;
        }
        setBtnState('↪ Opening Contracts → My Assets to finish this transfer…', 'var(--c-text2)');
        __v3.nav('contracts', ['wfsend', b64]);
        return;
      }
      if (draft.plannedActionKind === 'clawroll_channel') {
        if (!wif) { setBtnState('❌ ClawRoll channels require WIF mode.', 'var(--c-red)'); return; }
        if (typeof window.__crChannelExecuteDraft !== 'function') {
          setBtnState('❌ Open ClawRoll module first (channel executor not registered).', 'var(--c-red)'); return;
        }
        setBtnState('Building channel TX (sig exchange over UMS)…', 'var(--c-text2)');
        try {
          const result = await window.__crChannelExecuteDraft(draft);
          const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Channel executor returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          setBtnState('✅ Sent! TXID: ' + txid.slice(0, 16) + '…', 'var(--c-green)');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }
      if (['mindmap_cltv_purchase', 'mindmap_cltv_claim', 'mindmap_cltv_reclaim'].includes(draft.plannedActionKind)) {
        // Paid access to a card (switched off 2026-12-24). The purchase paid into a lock that held nothing, the owner never saw the
        // request and no key ever reached the buyer; "claim" and "reclaim" never spent the lock, they paid this wallet from itself.
        // Drafts queued before that day are still in people's Outboxes: refuse them, nothing is sent.
        const why = draft.plannedActionKind === 'mindmap_cltv_purchase'
          ? 'Buying access to a card is switched off: the key was never delivered to buyers. Nothing was sent, no money left your wallet — ask the owner to give you access instead.'
          : 'This draft is from the old paid access. It would only have moved your own money to yourself, so it was not sent. You can delete it.';
        await bc.outbox.markFailed(id, why).catch(() => {});
        setBtnState('❌ ' + why, 'var(--c-red)');
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        return;
      }
      if (draft.plannedActionKind === 'mindmap_escrow_purchase') {
        if (!wif) { setBtnState('❌ Locking money needs a wallet key kept in this browser (WIF).', 'var(--c-red)'); return; }
        setBtnState('Building the lock…', 'var(--c-text2)');
        try {
          const spec = draft.escrowSpec || {};
          const payer = bc.wallet?.getAddress?.();
          if (!payer) throw new Error('Could not resolve the connected wallet address.');
          const recipient = String(spec.beneficiary || '').trim();
          if (recipient.includes('{{')) {
            throw new Error('Escrow beneficiary is still an unresolved {{ctx.*}}/{{prev.*}} placeholder — the step it depends on hasn\'t sent yet.');
          }
          const lib = await window.__bcEnsureScryptLib?.(bc);
          // The refund height counts from NOW, so it is set here (at broadcast), not when the flow was compiled.
          const info = await bc.v2data.wocGet('/chain/info').catch(() => null);
          const lock = await _holdLockDraft({
            lib, sdk: bc.util?.sdk, recipient, payer, sats: Math.floor(Number(spec.priceSats) || 0), tip: Number(info?.blocks) || 0, lockBlocks: spec.lockBlocks,
            boardId: draft.meta?.boardId || '', nodeId: draft.meta?.nodeId || '',
            privateIndexAddr: await lib?.getPrivateIndexAddress?.().catch(() => null) || '',
          });
          const hex = await bc.bsv.buildScryptDeployTx(wif, lock);
          setBtnState('Broadcasting…', 'var(--c-text2)');
          const txid = String(await bc.bsv.broadcast(hex) || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Broadcast returned no txid');
          // meta first: markSent hands the finished item to the flow
          await bc.outbox.update(id, prev => ({ ...prev, meta: { ...(prev?.meta || {}), ...lock.meta } }));
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record({ ...draft, meta: { ...(draft.meta || {}), ...lock.meta } }, txid, 'sent');
          _rememberScryptInstance(lock, txid);
          const e = lock.meta.escrow;
          setBtnState(`✅ ${e.sats} sat locked. The recipient can take it now; from block ${e.refundHeight} you can take it back.`, 'var(--c-green)');
          const url = `https://1bitclaw.com/claim/${txid}`;
          // not awaited: the flow must not wait for this window
          window.__v3._shellConfirmAsync?.(`🔒 ${e.sats} sat locked.\n\nSend this link to the recipient:\n${url}\n\nThey open it, connect the wallet of the address you entered and press "Take the money". The network fee comes out of the locked money.\n\nIf they never take it, open the same link from block ${e.refundHeight} and take the money back.`, 'Copy the link for the recipient', 'Close')
            ?.then(ok => { if (ok) navigator.clipboard?.writeText(url).catch(() => {}); });
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(()=>{});
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          return;
        }
      }

      if (draft.plannedActionKind === 'mindmap_grant_invite') {
        // H2.2 (round-2 plan, G2-2) — closes the ctxPrivate cold-actor gap:
        // generate a ONE-TIME AES key that will travel only in the invite
        // link's URL fragment (never on-chain, never sent anywhere), wrap
        // the board's real content key with it, publish the wrapped blob
        // on-chain (useless without the fragment secret), and hand the raw
        // invite key back to the UI (draft.meta.inviteKeyHex, LOCAL only —
        // never broadcast) so a "copy invite link" button can build
        // /e/<txid>#k=<hex>.
        if (!wif) { setBtnState('❌ WIF required to derive the board key.', 'var(--c-red)'); return; }
        const spec = draft.grantSpec || {};
        const toAddr = String(spec.toAddr || '');
        if (toAddr.includes('{{')) {
          setBtnState('❌ Grant toAddr is still an unresolved {{ctx.*}}/{{prev.*}} placeholder — the step it depends on hasn\'t sent yet.', 'var(--c-red)');
          return;
        }
        const boardId = draft.meta?.boardId;
        if (!boardId) { setBtnState('❌ Grant: missing boardId.', 'var(--c-red)'); return; }
        setBtnState('Deriving board key + building invite…', 'var(--c-text2)');
        try {
          // Same PBKDF2 board-key derivation as mindmap.js's private
          // _deriveBoardKey (no shared module between the two closures —
          // same "no shared module" duplication already accepted elsewhere,
          // e.g. the escrow PKH helpers above). MUST match exactly, or a
          // granted actor and the board owner would derive different keys.
          const raw = new TextEncoder().encode(wif + ':mm_content:' + boardId);
          const base = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey']);
          const boardKey = await crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: new TextEncoder().encode('bitclaw:mm:v1'), iterations: 10000, hash: 'SHA-256' },
            base, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'],
          );
          const boardKeyRaw = await crypto.subtle.exportKey('raw', boardKey);
          const boardKeyHex = Array.from(new Uint8Array(boardKeyRaw)).map(b => b.toString(16).padStart(2, '0')).join('');

          // One-time invite key — 256-bit AES-GCM, same shape as
          // contracts.js's Co-Build session key (_cbNewKeyHex).
          const inviteKeyBytes = crypto.getRandomValues(new Uint8Array(32));
          const inviteKeyHex = Array.from(inviteKeyBytes).map(b => b.toString(16).padStart(2, '0')).join('');
          const inviteKey = await crypto.subtle.importKey('raw', inviteKeyBytes, 'AES-GCM', false, ['encrypt']);
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const encBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, inviteKey, new TextEncoder().encode(boardKeyHex));
          const ivB64 = btoa(String.fromCharCode(...iv));
          const encB64 = btoa(String.fromCharCode(...new Uint8Array(encBuf)));

          const nowSec = Math.floor(Date.now() / 1000);
          const expiresAt = nowSec + Math.max(1, Number(spec.expiryDays) || 30) * 86400;
          // EK_GRANT_INVITE|1|scope|boardId|toAddr|ivB64|encB64|expiresAt|ts —
          // the wrapped blob is meaningless without the fragment key, so
          // publishing it on a public anchor leaks nothing beyond "someone
          // was granted something for this board".
          const record = `EK_GRANT_INVITE|1|${spec.scope || 'board'}|${boardId}|${toAddr}|${ivB64}|${encB64}|${expiresAt}|${nowSec}`;
          const grantAnchor = '#mm_grants_' + String(boardId).slice(0, 12);
          const anchors = [grantAnchor, ...(toAddr ? [toAddr] : [])];

          const hex = await bc.bsv.buildOpReturnTx(wif, record, anchors);
          const txidRaw = await bc.bsv.broadcast(hex);
          const txid = String(txidRaw || '').replace(/^"+|"+$/g, '');
          if (!txid) throw new Error('Broadcast returned no txid');
          await bc.outbox.markSent(id, txid);
          // Local-only — the raw invite key NEVER gets written back through
          // anything that could reach the chain/server; addDraft/update's
          // meta merge stays entirely client-side (see core.js bc.outbox).
          await bc.outbox.update(id, prev => ({ ...prev, meta: { ...(prev?.meta || {}), inviteKeyHex, inviteExpiresAt: expiresAt } }));
          setBtnState('✅ Sent! Copy the invite link from Outbox to share the key with ' + (toAddr ? toAddr.slice(0, 10) + '…' : 'the recipient') + '.', 'var(--c-green)');
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id, inviteKeyHex };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }

      if (draft.type === 'scrypt_deploy') {
        // lockingScriptHex is no longer stored on the draft (contracts.js's
        // deploy handler — a multi-MB compiled script sitting PENDING in
        // bc_v3_outbox/localStorage could blow the browser's quota on its
        // own); bc.bsv.buildScryptDeployTx(Yours) recomputes it from
        // contract+initState right before building the TX. Only refuse here
        // if NEITHER path can produce a script.
        if (!draft.lockingScriptHex && !(draft.contract && draft.initState)) {
          // Must markFailed before returning — an early return here used to
          // leave the item stuck at 'broadcasting' forever (no further status
          // change, no network activity), since nothing else was watching this
          // draft. Root cause was bc.outbox.addDraft() silently dropping
          // lockingScriptHex (not on its field whitelist) — fixed in core.js —
          // but this branch failing loud instead of hanging silently is the
          // right defense regardless of what causes a future missing field.
          await bc.outbox.markFailed(id, 'Missing contract locking script.').catch(() => {});
          setBtnState('❌ Missing contract locking script.', 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
        setBtnState('Building sCrypt deploy TX…', 'var(--c-text2)');
        try {
          let txid;
          for (let attempt = 0; attempt < 3; attempt++) {
            const hex = wif
              ? await bc.bsv.buildScryptDeployTx(wif, draft)
              : await bc.bsv.buildScryptDeployTxYours(bc.wallet.getAddress(), draft);
            setBtnState('Broadcasting deploy…', 'var(--c-text2)');
            try {
              const raw = await bc.bsv.broadcast(hex);
              txid = String(raw || '').replace(/^"+|"+$/g, '');
              break;
            } catch (e) {
              if ((String(e.message).includes('txn-mempool-conflict') || String(e.message).includes('Missing inputs')) && attempt < 2) {
                setBtnState(`UTXO conflict — retrying (${attempt + 1}/2)…`, 'var(--c-accent)');
                continue;
              }
              throw e;
            }
          }
          if (!txid) throw new Error('Broadcast returned no txid');
          await bc.outbox.markSent(id, txid);
          bc.txHistory?.record(draft, txid, 'sent');
          _rememberScryptInstance(draft, txid);
          // A2 (flows-contract-chains-fix-plan) — write the instance txid back
          // onto the board node this deploy step targeted (contract-workflow.js
          // deploy path stores it in meta.bindNodeId). Without this, the
          // "contractNodeId → live txRef" path stays unresolved until someone
          // pastes the txid in by hand.
          try {
            if (draft.meta?.boardId && draft.meta?.bindNodeId) {
              bc.mindmap?.bindInstance?.({
                boardId: draft.meta.boardId,
                nodeId: draft.meta.bindNodeId,
                txid,
                contractName: draft.contract || draft.meta?.contractName || '',
                instanceId: draft.meta?.instanceId || '',
              });
            }
          } catch {}
          setBtnState('✅ sCrypt deploy sent! Contract UTXO: ' + txid.slice(0, 16) + '…:0', 'var(--c-green)');
          _showCapabilityBanner('Contract deployed. vout 0 is the live sCrypt UTXO; SC|D anchors are indexed in the same TX.', 'info');
          setTimeout(() => _fetchBalance(true), 4000);
          setTimeout(_loadApprovalsInner, 1500);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return { txid, id };
        } catch (e) {
          await bc.outbox.markFailed(id, e.message).catch(() => {});
          bc.txHistory?.record(draft, null, 'failed', e.message);
          setBtnState('❌ ' + e.message, 'var(--c-red)');
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
          return;
        }
      }

      if (draft.type === 'payout_intent') {
        const meta = draft.meta || {};
        if (!meta.to_addr || !Number(meta.amount_sats || 0)) {
          setBtnState('❌ Missing recipient or amount.', 'var(--c-red)');
          return;
        }
        const payS = bc.wallet.signer();
        if (!payS.canPayment) { setBtnState('❌ This wallet mode cannot sign a payment TX (WIF or BRC-100 required).', 'var(--c-red)'); return; }
        setBtnState('Building payment…', 'var(--c-text2)');
        try {
          let txid;
          if (payS.selfBroadcasts) {
            setBtnState('Submitting payout via wallet…', 'var(--c-text2)');
            txid = await payS.submitPayment(meta.to_addr, Number(meta.amount_sats || 0));
          } else
          for (let attempt = 0; attempt < 3; attempt++) {
            const hex = await payS.buildPayment(meta.to_addr, Number(meta.amount_sats || 0));
            setBtnState('Broadcasting payout…', 'var(--c-text2)');
            try {
              txid = await bc.bsv.broadcast(hex);
              txid = String(txid || '').replace(/^"+|"+$/g, '');
              break;
            } catch (e) {
              if ((String(e.message).includes('txn-mempool-conflict') || String(e.message).includes('Missing inputs')) && attempt < 2) {
                setBtnState(`UTXO conflict — retrying (${attempt + 1}/2)…`, 'var(--c-accent)');
                continue;
              }
              throw e;
            }
          }
          if (!txid) throw new Error('Broadcast returned no txid');
          _queuePayoutProofDraft(meta, txid);
          await bc.approvals.approveDraft(id);
          setBtnState(`✅ Payout sent! TXID: ${txid.slice(0, 16)}…`, 'var(--c-green)');
          _showCapabilityBanner('Payout sent. Broadcast the queued proof draft to mark settlement on-chain.', 'info');
          setTimeout(_loadApprovalsInner, 1000);
        } catch (e) {
          setBtnState('❌ ' + e.message, 'var(--c-red)');
        }
        return;
      }
      // Wait-node: no TX to broadcast — handled by checkWaitCondition / markWaitDone
      if (draft.type === 'wait') {
        setBtnState('⏳ This is a wait step — use "Check Chain" or "Mark Done".', 'var(--c-text3)');
        return;
      }
      // 📡 Free Post (2026-09-05) — publish the SAME record+anchors over the
      // relay as a signed FREE_POST envelope instead of building a transaction.
      // Deliberately inside broadcastDraft rather than beside it: the person is
      // approving "publish this", and free-ness must not route it around the
      // approval, the Outbox card or the bundle's markSent advance.
      if (draft.type === 'freepost') {
        if (!draft.record) { setBtnState('❌ Free post has no record.', 'var(--c-red)'); return; }
        if (draft.record.includes('{{')) { setBtnState('❌ Record still has an unresolved {{ctx.*}}/{{prev.*}} placeholder — the step it depends on hasn\'t completed yet.', 'var(--c-red)'); return; }
        const fpAnchors = (draft.anchors || []).map(String);
        if (!fpAnchors.length) { setBtnState('❌ A free post is delivered only to subscribers of its anchors — this one has none.', 'var(--c-red)'); return; }
        // The relay derives anchor addresses itself and refuses raw addresses
        // ('no_valid_anchor'), the opposite of the on-chain path where the
        // browser resolves them before building outputs.
        const fpBad = fpAnchors.find(a2 => /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(a2));
        if (fpBad) { setBtnState(`❌ Anchor ${fpBad.slice(0, 10)}… is a resolved address — free posts carry anchor TAGS (#MARKET, #geo_w5q6).`, 'var(--c-red)'); return; }
        if (!bc.ws?.connected) { setBtnState('❌ Free posts go over the relay — no live connection right now.', 'var(--c-red)'); return; }
        // bc.util.freepost signs an arbitrary message, which a Yours/BRC-100
        // wallet cannot do. Say which wallet mode is needed rather than letting
        // the signer fail with something generic.
        if (bc.wallet?.mode !== 'wif') { setBtnState('❌ Free posts need a WIF-mode wallet — an external wallet cannot sign an arbitrary envelope.', 'var(--c-red)'); return; }
        setBtnState('Mining PoW + publishing…', 'var(--c-text2)');
        try {
          const { eh } = await bc.freepost.publish(draft.record, fpAnchors);
          // 'fp_<eh>' and never a 64-hex string: there is no transaction, and
          // anything downstream reading run/bundle txids must not be fooled
          // into treating this as one. Same marker shape the headless runner
          // writes (execFreePostStep).
          const marker = 'fp_' + String(eh || '').slice(0, 24);
          await bc.outbox.markSent(draft.id, marker, { rec: draft.record });
          bc.txHistory?.record?.(draft, marker, 'sent');
          setBtnState('📡 Published (ephemeral — not on chain, ~24h)', 'var(--c-green)');
        } catch (e) {
          // rate_addr / rate_ip / duplicate / disabled / no_valid_anchor come
          // straight from the relay — these are cadence/config problems and a
          // generic failure would send the user looking in the wrong place.
          await bc.outbox.markFailed?.(draft.id, e.message);
          setBtnState('❌ Relay refused: ' + _escHtml(e.message || 'unknown'), 'var(--c-red)');
        }
        return;
      }
      if (!draft.record) return;
      if (draft.scaffold && draft.scaffold.step === 'ml' && _manifestMain(draft.record) === 'REPLACE_WITH_CD_TXID') {
        setBtnState('Broadcast the CD draft first — manifest main is still a placeholder.', 'var(--c-accent)');
        return;
      }
      setBtnState('Building TX…', 'var(--c-text2)');
      try {
        // Build + broadcast with UTXO retry on mempool conflict (stale WOC entries)
        let txid;
        const extraOut = draft.meta?.payees || draft.meta?.escrowOutput || null;
        const _signer = bc.wallet.signer();
        // Self-broadcasting wallets (BRC-100) fund+sign+broadcast internally and
        // return a txid; the hex-build + UTXO-retry loop below doesn't apply.
        if (_signer.selfBroadcasts) {
          setBtnState('Submitting via wallet…', 'var(--c-text2)');
          txid = await _signer.submitOpReturn(draft.record, draft.anchors || [], extraOut);
        } else
        for (let attempt = 0; attempt < 3; attempt++) {
          const hex = await _signer.buildOpReturn(draft.record, draft.anchors || [], extraOut);
          setBtnState('Broadcasting…', 'var(--c-text2)');
          try {
            // Use requestBroadcast only in iframe context (parent wallet signing);
            // otherwise go direct so we don't double-hit the proxy on conflict retries.
            let txidRaw;
            if (window.parent !== window && bc.api && bc.api.requestBroadcast) {
              const res = await bc.api.requestBroadcast(hex);
              txidRaw = typeof res === 'object' ? res.txid : res;
            } else {
              txidRaw = await bc.bsv.broadcast(hex);
            }
            txid = String(txidRaw||'').replace(/^"+|"+$/g,'');
            break;
          } catch (e) {
            if ((String(e.message).includes('txn-mempool-conflict') || String(e.message).includes('Missing inputs')) && attempt < 2) {
              setBtnState(`UTXO conflict — retrying (${attempt+1}/2)…`, 'var(--c-accent)');
              continue;
            }
            throw e;
          }
        }
        if (!txid) throw new Error('Broadcast returned no txid');
        let refreshDelay = 2000;
        const markDraftSent = async () => {
          if (bc.outbox?.markSent) await bc.outbox.markSent(id, txid);
          else await bc.approvals.approveDraft(id);
        };
        if (draft.scaffold && draft.scaffold.step === 'cd') {
          const linked = await _linkManifestDraftFromCd(draft, txid);
          await markDraftSent();
          setBtnState(
            linked
              ? '✅ CD broadcast! Linked manifest draft updated with main → ' + txid.slice(0,16) + '…'
              : '✅ CD broadcast! TXID: ' + txid.slice(0,16) + '…',
            'var(--c-green)'
          );
          _showCapabilityBanner(linked ? 'Manifest draft updated — broadcast step 3 next.' : 'Module code broadcasted.', 'info');
          refreshDelay = 1200;
        } else if (draft.scaffold && draft.scaffold.step === 'ml') {
          await markDraftSent();
          const href = _launchHref(txid);
          setBtnState(`✅ Manifest live. <a href="${href}" target="_blank" rel="noopener" style="color:var(--c-accent);font-weight:700;text-decoration:none">Launch App ↗</a>`, 'var(--c-green)');
          _showCapabilityBanner('App deployed — launch ready.', 'info');
          refreshDelay = 12000;
        } else if (draft.scaffold && draft.scaffold.step === 'app') {
          await markDraftSent();
          setBtnState('✅ Registry broadcast! TXID: ' + txid.slice(0,16) + '…', 'var(--c-green)');
          _showCapabilityBanner('App registry step complete — next broadcast module code.', 'info');
          refreshDelay = 1500;
        } else {
          await markDraftSent();
          setBtnState('✅ Broadcast! TXID: ' + txid.slice(0,16) + '…', 'var(--c-green)');
        }
        bc.txHistory?.record(draft, txid, 'sent');
        // Universal WS relay: a module marks draft.meta.wsRelay → AFTER broadcast
        // we forward the same record + txid to the channel's subscribers (live == on-chain, verifiable).
        try {
          if (draft.meta?.wsRelay && bc.ws?.connected) {
            // UMS only forwards the 'data' field → put txid+record inside it
            const _wsFrame = { ...draft.meta.wsRelay, from: bc.wallet?.getAddress?.(),
              ts: Math.floor(Date.now() / 1000), data: { txid, record: draft.record } };
            bc.ws._emit?.(_wsFrame);
            // rtc fast-path (webrtc-mesh-plan.md Phase 5): a board-scoped live frame
            // also goes peer-to-peer to meshed co-editors (mindmap joins bc.rtc keyed
            // by 'board:'+id + a presence protocol). No-op when rtc is off or no mesh
            // exists — the relay emit above stays the source of truth (late joiners,
            // background watchers, on-chain coupling all keep working unchanged).
            try { if (_wsFrame.board && bc.rtc?.enabled) bc.rtc.broadcast('board:' + _wsFrame.board, _wsFrame); } catch {}
          }
        } catch {}
        // Refresh balance after broadcast (UTXO consumed)
        setTimeout(() => _fetchBalance(true), 4000);
        setTimeout(_loadApprovalsInner, refreshDelay);
        // Notify outbox UI module regardless of which view is active
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        return { txid, id };
      } catch(e) {
        bc.txHistory?.record(draft, null, 'failed', e.message);
        setBtnState('❌ ' + e.message, 'var(--c-red)');
        // Notify on failure too so status card updates
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
      }
    },
    async rejectDraft(id) {
      await bc.approvals.rejectDraft(id);
      _loadApprovalsInner();
    },
    messageItem() {
      const item = State.get('detailsItem');
      _openComposer(item);
    },
    openComposer(item) { _openComposer(item); },
    openProofViewer(proofTxid) { _openProofViewer(proofTxid); },
    openCompletionDecision(decision, taskId, submissionTxid) {
      _openCompletionDecisionModal(taskId, submissionTxid, decision || 'revision_requested');
    },
    openCoordination(msgType) {
      const item = State.get('detailsItem');
      _openCoordinationComposer(item, msgType || 'task_offer');
    },
    openCoordinationReply(msgType, targetAgentId, taskId, responseId = '', summary = '', status = 'open') {
      _openCoordinationComposer({ id: targetAgentId }, msgType || 'status_update', {
        targetAgentId,
        taskId,
        responseId,
        summary,
        status,
      });
    },
    submitCompletionDecision() {
      const modal = document.getElementById('v3-review-modal');
      if (!modal) return;
      const taskId = modal.dataset.taskId || '';
      const submissionTxid = modal.dataset.submissionTxid || '';
      const decision = modal.dataset.decision || 'revision_requested';
      const reason = document.getElementById('v3-review-body')?.value?.trim() || '';
      if (!taskId || !submissionTxid) {
        _showCapabilityBanner('Task or submission reference missing.', 'warn');
        return;
      }
      __v3.queueCompletionDecision(taskId, submissionTxid, decision, reason);
      modal.style.display = 'none';
    },
    submitComposer(recipientAddr, myAddr) {
      const body = document.getElementById('v3-composer-body')?.value?.trim();
      if (!body) return;
      if (!recipientAddr) { _showCapabilityBanner('No recipient address — cannot send.', 'error'); return; }
      const msgId = 'bt_' + Date.now().toString(36);
      // BUG FIX (2026-09-11): this wrote Date.now() — MILLISECONDS — into the
      // BT timestamp field, where inbox.js, contacts.js and social.js all
      // write unix SECONDS. Any reader multiplying by 1000 dated such a
      // message to ~year 57000 and pinned it to the top of the thread list
      // forever. (Readers now tolerate both, but the record itself has one
      // correct shape — see docs/reference/opreturn-formats.md.)
      const record = `BT|${msgId}|${body}|${recipientAddr}|${myAddr}|${Math.floor(Date.now() / 1000)}`;
      bc.approvals.addDraft({ id: 'msg_' + Date.now(), label: 'Message: ' + body.slice(0,40), fee: '~0.0001 BSV', type: 'message', record, anchors: [recipientAddr] });
      document.getElementById('v3-composer-modal').style.display = 'none';
      _showCapabilityBanner('Message queued → Outbox', 'info');
      setTimeout(() => Router.navigate('approvals'), 800);
    },
    submitCoordinationComposer(targetAgentId) {
      const fromAgent = document.getElementById('v3-coord-from')?.value?.trim() || '';
      const msgType = document.getElementById('v3-coord-type')?.value?.trim() || 'task_offer';
      const taskId = document.getElementById('v3-coord-task')?.value?.trim() || '';
      const summary = document.getElementById('v3-coord-summary')?.value?.trim() || '';
      const modal = document.getElementById('v3-coord-modal');
      const responseId = modal?.dataset.responseId || '';
      const assignmentId = modal?.dataset.assignmentId || '';
      const status = modal?.dataset.status || 'open';
      if (!fromAgent || !targetAgentId) { _showCapabilityBanner('Pick source and target agents.', 'warn'); return; }
      const id = 'am2_' + Date.now().toString(36);
      const payload = {
        version: 2,
        id,
        message_type: msgType,
        from_agent: fromAgent,
        to_agent: targetAgentId,
        task_id: taskId || null,
        response_id: responseId || null,
        assignment_id: assignmentId || null,
        status: status || 'open',
        summary,
        created_at: Date.now(),
      };
      const anchors = ['#AGENTS', '#ag_' + fromAgent.slice(0, 12), '#ag_' + targetAgentId.slice(0, 12)];
      if (taskId) anchors.push('#TASKBOARD', '#tk_' + taskId.slice(0, 12));
      bc.approvals.addDraft({
        id: 'coord_' + Date.now(),
        label: `${msgType} → ${targetAgentId.slice(0, 12)}…`,
        fee: '~0.001 BSV',
        type: 'am2',
        plannedActionKind: 'send_am2',
        agentId: fromAgent,
        record: `AM2|${id}|${JSON.stringify(payload)}`,
        anchors,
      });
      if (modal) modal.style.display = 'none';
      _showCapabilityBanner('Coordination draft queued → Outbox', 'info');
      setTimeout(() => Router.navigate('approvals'), 800);
    },
    openTaskDetail(taskId, baseTask) { _openTaskDetail(taskId, baseTask); },

    // Queue an AA2 draft — owner approving a TR2 proposal
    queueApproveProposal(taskId, proposalTxid, agentId) {
      const wif = bc.wallet ? bc.wallet.getWif() : null;
      if (!wif) { _showCapabilityBanner('Connect wallet to queue actions.', 'warn'); return; }
      const myAddr = bc.wallet.getAddress();
      const id = 'aa2_' + Date.now().toString(36);
      const payload = JSON.stringify({
        version: 2, id, task_id: taskId, from_agent: agentId,
        proposal_ref: proposalTxid, status: 'assigned',
        created_at: Date.now(),
      });
      bc.approvals.addDraft({
        id: 'approve_proposal_' + Date.now(),
        label: 'Approve proposal for task ' + taskId.slice(0,12) + '…',
        fee: '~0.001 BSV', type: 'aa2',
        record: `AA2|${id}|${payload}`,
        anchors: ['#TASKBOARD', '#tk_' + taskId.slice(0,12), '#ag_' + agentId.slice(0,12)],
      });
      _showCapabilityBanner('Assignment draft queued → Outbox', 'info');
      setTimeout(() => Router.navigate('approvals'), 600);
    },

    // Queue a TC2 draft — owner accepting a TS2 submission
    queueAcceptCompletion(taskId, submissionTxid) {
      __v3.queueCompletionDecision(taskId, submissionTxid, 'accepted');
    },

    queueCompletionDecision(taskId, submissionTxid, decision = 'accepted', summary = '') {
      const id = 'tc2_' + Date.now().toString(36);
      const payload = JSON.stringify({
        version: 2, id, task_id: taskId,
        submission_ref: submissionTxid, decision,
        summary: summary || '',
        created_at: Date.now(),
      });
      const label = decision === 'accepted'
        ? 'Accept completion for task '
        : (decision === 'revision_requested' ? 'Request revision for task ' : 'Reject submission for task ');
      bc.approvals.addDraft({
        id: decision + '_completion_' + Date.now(),
        label: label + taskId.slice(0,12) + '…',
        fee: '~0.001 BSV', type: 'tc2',
        record: `TC2|${id}|${payload}`,
        anchors: ['#TASKBOARD', '#tk_' + taskId.slice(0,12)],
      });
      const msg = decision === 'accepted'
        ? 'Completion acceptance queued → Outbox'
        : (decision === 'revision_requested' ? 'Revision request queued → Outbox' : 'Rejection queued → Outbox');
      _showCapabilityBanner(msg, 'info');
      setTimeout(() => Router.navigate('approvals'), 600);
    },

    // Queue a TC2 draft — owner rejecting a submission
    queueRejectCompletion(taskId, submissionTxid, summary = '') {
      __v3.queueCompletionDecision(taskId, submissionTxid, 'rejected', summary);
    },

    async queueOpenDispute(taskId) {
      const reason = await this._shellPromptAsync('Dispute reason (brief):', 'submission_quality');
      if (!reason) return;
      const summary = (await this._shellPromptAsync('Dispute summary:', '')) || '';
      const requestedAction = (await this._shellPromptAsync('Requested action (revision / refund / close):', 'revision')) || 'revision';
      const myAddr = bc.wallet ? bc.wallet.getAddress() : null;
      const id = 'dr2_' + Date.now().toString(36);
      const payload = JSON.stringify({
        id, v: 2,
        task_id: taskId,
        opened_by: myAddr || '',
        opened_role: 'owner',
        reason_type: reason,
        requested_action: requestedAction,
        summary,
        status: 'open',
        created_at: Date.now(),
      });
      bc.approvals.addDraft({
        id: 'open_dispute_' + Date.now(),
        label: 'Open dispute for task ' + taskId.slice(0,12) + '…',
        fee: '~0.0003 BSV', type: 'dr2',
        record: `DR2|${id}|${payload}`,
        anchors: ['#TASKBOARD', '#tk_' + taskId.slice(0,12)],
      });
      _showCapabilityBanner('Dispute queued — broadcast from Outbox to publish on-chain.', 'info');
    },

    async queueResolveDispute(taskId, disputeId, decision) {
      const summary = (await this._shellPromptAsync('Resolution summary (optional):', '')) || '';
      const myAddr = bc.wallet ? bc.wallet.getAddress() : null;
      const id = 'rs2_' + Date.now().toString(36);
      const payload = JSON.stringify({
        id, v: 2,
        dispute_id: disputeId,
        task_id: taskId,
        resolved_by: myAddr || '',
        decision,
        completion_decision: decision,
        summary,
        created_at: Date.now(),
      });
      bc.approvals.addDraft({
        id: 'resolve_dispute_' + Date.now(),
        label: `Resolve dispute (${decision}) for task ${taskId.slice(0,12)}…`,
        fee: '~0.0003 BSV', type: 'rs2',
        record: `RS2|${id}|${payload}`,
        anchors: ['#TASKBOARD', '#tk_' + taskId.slice(0,12)],
      });
      _showCapabilityBanner('Resolution queued — broadcast from Outbox.', 'info');
    },

    // Queue a metadata-only draft noting payout review intent
    async queuePayoutIntent(taskId, agentId, amountSats, submissionRef = '') {
      const agent = await _findAgentSnapshot(agentId);
      const toAddr = (agent && (agent.owner_addr || agent.inbox_addr || agent.agent_addr)) || '';
      const sats = Math.max(1, Math.floor(Number(amountSats) || 0));
      if (!toAddr) { _showCapabilityBanner('Recipient address not resolved for payout.', 'error'); return; }
      if (!sats) { _showCapabilityBanner('Payout amount missing.', 'warn'); return; }
      const id = 'po_' + Date.now().toString(36);
      bc.approvals.addDraft({
        id: 'payout_intent_' + Date.now(),
        label: 'Payout review for task ' + taskId.slice(0,12) + '…',
        fee: '~0.0003 BSV + payout', type: 'payout_intent',
        record: null,
        meta: {
          task_id: taskId,
          intent_id: id,
          status: 'pending_review',
          created_at: Date.now(),
          agent_id: agentId || '',
          to_addr: toAddr,
          amount_sats: sats,
          submission_ref: submissionRef || '',
        },
        anchors: [],
      });
      _showCapabilityBanner('Payout review drafted — funds move only when you broadcast settlement.', 'info');
      setTimeout(() => Router.navigate('approvals'), 600);
    },

    async saveProfile() {
      const p = {
        name:      document.getElementById('v3-pf-name')?.value?.trim()      || '',
        type:      document.getElementById('v3-pf-type')?.value              || 'person',
        skills:    document.getElementById('v3-pf-skills')?.value?.trim()    || '',
        interests: document.getElementById('v3-pf-interests')?.value?.trim() || '',
        geo:       document.getElementById('v3-pf-geo')?.value?.trim()       || '',
        reward:    document.getElementById('v3-pf-reward')?.value            || '0',
        ttl:       document.getElementById('v3-pf-ttl')?.value               || '720',
        desc:      document.getElementById('v3-pf-desc')?.value?.trim()      || '',
        logo:      document.getElementById('v3-pf-logo')?.value?.trim()      || '',
      };
      if (!p.name) { _showCapabilityBanner('Enter a name.', 'warn'); return; }
      bc.store.setJSON('bc_v3_profile', p);
      let active = bc.profiles?.getActive?.();
      if (!active && bc.profiles?.create) active = await bc.profiles.create({ name: p.name }).catch(() => null);
      if (active?.pfId) {
        active = await bc.profiles?.ensureKeys?.(active.pfId).catch(() => active) || active;
        bc.profiles.update(active.pfId, { name: p.name, skills: p.skills, interests: p.interests, geo: p.geo });
        await bc.profiles.saveMyProfile?.(p).catch(() => {});
      }
      const pfId = active?.pfId || bc.store.get('bc_v3_pfid') || (() => { const id = 'pf_' + Date.now().toString(36); bc.store.set('bc_v3_pfid', id); return id; })();
      const myAddr = active?.inboxAddr || active?.address || (bc.wallet ? bc.wallet.getAddress() : bc.identity.getAddress());
      const ttlSecs = (parseInt(p.ttl) || 720) * 3600;
      // PF|id|type|name|skills|interests|geo6|reward|ttl|inbox|logo|desc|eciesPubB64
      const record = `PF|${pfId}|${p.type}|${p.name}|${p.skills}|${p.interests}|${p.geo}|${p.reward}|${ttlSecs}|${myAddr||''}|${p.logo}|${p.desc}|${active?.eciesPub || ''}`;
      if (bc.outbox) {
        bc.outbox.addDraft({
          label: 'Profile update: ' + p.name,
          type: 'tx', record,
          anchors: ['#PROFILES', '#pf_' + pfId],
          fee: '~1 sat',
          source: 'v3-profile',
          step: 'profile:save',
          meta: { pfId, name: p.name },
        });
      } else {
        bc.approvals.addDraft({ id: 'pf_'+Date.now(), label: 'Publish profile: '+p.name, fee: '~0.001 BSV', type: 'profile', record, anchors: ['#PROFILES', '#' + (p.geo||'GLOBAL').slice(0,4).toUpperCase()] });
      }
      const note = document.getElementById('v3-pf-save-note');
      if (note) { note.textContent = '✅ Queued for broadcast'; setTimeout(() => { note.textContent = ''; }, 3000); }
      _showCapabilityBanner('Profile queued — approve in Outbox to broadcast.', 'info');
    },
  };

  /* ── bc.ws — Universal Message System ─────────────────────────────────────
   * Fast path: wss://ums.1bitclaw.com WebSocket relay
   * Fallback: blockchain scan (always the source of truth)
   * Auth: sign(addr + ':' + ts) with secp256k1 private key
   * Channels: addr:<bsvAddr> | board:<boardId> | pf:<pfId> | anchor:<bsvAddr>
   * ─────────────────────────────────────────────────────────────────────── */
  

  /* ── Auto-processing loop ──────────────────────────────────────────────── */
  

  /* ── bc.hosts — unified host-role registry ───────────────────────────────
   * Any module registers a "server role for this tab": poker table-host,
   * bookstore key-grantor, mindmap anchor-watcher, agent runtime. The
   * registry survives navigation and reload (bc_v3_hosts_registry); restore
   * happens via BitClawV2Modules[module].restoreHost(saved, entry).
   *
   * On-chain liveness (optional, WIF only):
   *   announce(id) → HOST_REG|hostId|module|kind|operatorAddr|livenessAddr|expiresAt|ts
   *                  anchors: #HOSTS + livenessAddr (1-sat liveness-coin) + operatorAddr
   *   queueStop(id) → host_stop draft: spends the liveness-coin, writes
   *                  HOST_STOP|hostId|reason|ts + 1 sat #HOSTS (tombstone) — atomically.
   *   Coin not spent ⟺ role active. livenessAddr = deriveChildKey(wif, ':host:'+id):
   *   only the operator can spend it; XPUB anchors won't work for the coin (no keys).
   *   Boot: a spent coin ⇒ the role is dropped from the registry (remote kill-switch).
   */
  bc.hosts = (() => {
    const _KEY = 'bc_v3_hosts_registry';
    const _live = {};     // id → def (with status/stop/persist functions)
    const _meta = {};     // id → { events, lastEventAt, lastDetail, since }
    const _cbs = [];
    const _watched = new Set();   // livenessAddr with an active UMS watch

    const _loadReg = () => bc.store.getJSON(_KEY, {}) || {};
    const _saveReg = r => bc.store.setJSON(_KEY, r);
    const _hex = s => Array.from(new TextEncoder().encode(String(s))).map(b => b.toString(16).padStart(2, '0')).join('');
    const _emit = () => {
      window.dispatchEvent(new CustomEvent('bc:hosts:updated'));
      _cbs.forEach(fn => { try { fn(); } catch {} });
      try { _updateStatus(); } catch {}
    };

    function _persistEntry(def) {
      const reg = _loadReg();
      const prev = reg[def.id] || {};
      let saved = prev.saved || null;
      try { if (def.persist) saved = def.persist(); } catch (e) { console.warn('[bc.hosts] persist()', def.id, e); }
      reg[def.id] = {
        id: def.id, module: def.module, kind: def.kind || prev.kind || 'service',
        title: def.title || prev.title || def.id, agId: def.agId || prev.agId || null,
        since: _meta[def.id]?.since || prev.since || Date.now(),
        saved,
        livenessAddr: def.livenessAddr || prev.livenessAddr || null,
        announced: prev.announced || false,   // false | 'pending' | 'live'
        ts: Date.now(),
      };
      _saveReg(reg);
      return reg[def.id];
    }

    // null = unknown (no coin in registry / network issue), true = alive, false = spent
    async function _checkCoin(entry) {
      if (!entry?.livenessAddr || !entry.announced) return null;
      try {
        const u = await bc.v2data.wocGet('/address/' + entry.livenessAddr + '/unspent', { fresh: true });
        if (!Array.isArray(u)) return null;
        if (u.length > 0) return true;
        // 'pending' = HOST_REG not broadcast yet — an empty address doesn't mean "dead"
        return entry.announced === 'live' ? false : null;
      } catch { return null; }
    }

    function _watchLiveness(entry) {
      const addr = entry?.livenessAddr;
      if (!addr || _watched.has(addr) || !bc.ws?.available) return;
      _watched.add(addr);
      // Spending the liveness-coin from any device = a stop command for this tab (<1s)
      bc.ws.watchAnchor(addr, async () => {
        const reg = _loadReg();
        const e = reg[entry.id];
        if (!e) return;
        const alive = await _checkCoin(e);
        if (alive === false) {
          console.warn('[bc.hosts] liveness-coin spent — stopping role', entry.id);
          api.stop(entry.id, { forget: true, reason: 'liveness-coin spent (remote stop)' }).catch(() => {});
        } else if (alive === true && e.announced !== 'live') {
          e.announced = 'live'; reg[entry.id] = e; _saveReg(reg); _emit();
        }
      });
    }

    function _showRestoreBanner(entries) {
      document.getElementById('v3-hosts-banner')?.remove();
      const el = document.createElement('div');
      el.id = 'v3-hosts-banner';
      el.style.cssText = 'position:fixed;top:58px;left:50%;transform:translateX(-50%);z-index:8500;max-width:92vw;background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);border-radius:8px;padding:8px 14px;font-size:12px;color:var(--c-text,#e6edf3);display:flex;gap:10px;align-items:center;box-shadow:0 6px 24px rgba(0,0,0,.5)';
      const names = entries.slice(0, 3).map(e => e.title || e.id).join(', ') + (entries.length > 3 ? '…' : '');
      el.innerHTML = `<span>♻ ${entries.length} host role${entries.length > 1 ? 's' : ''} from last session: <b>${_escHtml(names)}</b></span>
        <button id="v3-hosts-restore" style="background:var(--c-accent,#f7931a);color:#000;border:none;border-radius:5px;padding:4px 12px;font-size:12px;font-weight:700;cursor:pointer">♻ Restore</button>
        <button id="v3-hosts-later" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);border-radius:5px;padding:4px 10px;font-size:12px;cursor:pointer">Later</button>`;
      document.body.appendChild(el);
      el.querySelector('#v3-hosts-later').onclick = () => el.remove();
      el.querySelector('#v3-hosts-restore').onclick = async () => {
        const btn = el.querySelector('#v3-hosts-restore');
        btn.disabled = true; btn.textContent = 'Restoring…';
        for (const e of entries) {
          try { await api.restore(e.id); }
          catch (err) { console.warn('[bc.hosts] restore failed', e.id, err); }
        }
        el.remove();
      };
    }

    const api = {
      // def: { id, module, kind, title, agId?, status?():{running,detail}, stop?(), persist?(), livenessAddr? }
      register(def) {
        if (!def?.id || !def?.module) throw new Error('bc.hosts.register: id and module required');
        _live[def.id] = def;
        _meta[def.id] = _meta[def.id] || { events: 0, lastEventAt: 0, lastDetail: '', since: Date.now() };
        const entry = _persistEntry(def);
        if (entry.livenessAddr && entry.announced) _watchLiveness(entry);
        _emit();
        return {
          id: def.id,
          save:  () => api.save(def.id),
          touch: d => api.touch(def.id, d),
          stop:  o => api.stop(def.id, o),
        };
      },

      // Drop the live role without calling def.stop() (the module already shut everything down itself)
      unregister(id, opts = {}) {
        delete _live[id]; delete _meta[id];
        if (opts.forget) { const reg = _loadReg(); delete reg[id]; _saveReg(reg); }
        _emit();
      },

      // Re-save the persist() snapshot (call after significant state changes)
      save(id) { const def = _live[id]; if (def) _persistEntry(def); },

      // Role event counter — cheap, updates the sidebar/Control Room
      touch(id, detail) {
        const m = _meta[id]; if (!m) return;
        m.events++; m.lastEventAt = Date.now();
        if (detail) m.lastDetail = String(detail).slice(0, 120);
        _emit();
      },

      get(id) { return api.list().find(h => h.id === id) || null; },

      list() {
        const reg = _loadReg();
        const out = [];
        for (const [id, def] of Object.entries(_live)) {
          let st = null;
          try { st = def.status ? def.status() : null; } catch {}
          const e = reg[id] || {};
          const m = _meta[id] || {};
          out.push({
            id, module: def.module, kind: def.kind || e.kind || 'service',
            title: def.title || e.title || id, agId: def.agId || e.agId || null,
            running: st ? st.running !== false : true,
            since: m.since || e.since || null,
            events: m.events || 0, lastEventAt: m.lastEventAt || 0,
            detail: (st && st.detail) || m.lastDetail || '',
            livenessAddr: e.livenessAddr || null, announced: e.announced || false,
          });
        }
        for (const [id, e] of Object.entries(reg)) {
          if (_live[id]) continue;
          out.push({
            id, module: e.module, kind: e.kind, title: e.title, agId: e.agId || null,
            running: false, restorable: true,
            since: e.since || null, events: 0, lastEventAt: 0,
            detail: 'saved — not running',
            livenessAddr: e.livenessAddr || null, announced: e.announced || false,
          });
        }
        return out;
      },

      // Graceful local stop. forget=true — also remove from the persisted registry (Leave/Delete).
      async stop(id, opts = {}) {
        const def = _live[id];
        if (def?.stop) { try { await def.stop(opts); } catch (e) { console.warn('[bc.hosts] stop()', id, e); } }
        delete _live[id]; delete _meta[id];
        if (opts.forget) { const reg = _loadReg(); delete reg[id]; _saveReg(reg); }
        _emit();
      },

      // Restore a saved role: load the module → module.restoreHost(saved, entry)
      // (the module calls bc.hosts.register again internally)
      async restore(id) {
        if (_live[id]) return true;
        const entry = _loadReg()[id];
        if (!entry) return false;
        // Shell-owned roles (no external module to load)
        if (entry.kind === 'light-indexer' && bc.lightIndex) {
          if (!entry.saved?.anchors?.length) throw new Error('light-indexer: no persisted anchors');
          await bc.lightIndex.start(entry.saved);
          return !!_live[id];
        }
        await _loadModule(entry.module);
        const mod = window.BitClawV2Modules[entry.module] || window.BitClawV2Modules[String(entry.module).replace(/-/g, '_')];
        if (!mod?.restoreHost) throw new Error(`Module "${entry.module}" has no restoreHost()`);
        await mod.restoreHost(entry.saved, entry);
        return !!_live[id];
      },

      onChange(cb)  { _cbs.push(cb); },
      offChange(cb) { const i = _cbs.indexOf(cb); if (i >= 0) _cbs.splice(i, 1); },

      // ── On-chain liveness ────────────────────────────────────────────────
      // Derived address of the role's liveness-coin (only the WIF owner can spend it)
      async livenessAddr(id) {
        const wif = bc.wallet?.getWif?.();
        if (!wif || !bc.v2keys) return null;
        return (await bc.v2keys.deriveChildKey(wif, ':host:' + id)).address;
      },

      // HOST_REG + liveness-coin → outbox draft (a plain OP_RETURN, anchors carry the coin)
      async announce(id, opts = {}) {
        const wif = bc.wallet?.getWif?.();
        if (!wif) throw new Error('HOST_REG requires WIF mode');
        const reg = _loadReg();
        let e = reg[id] || (_live[id] && _persistEntry(_live[id]));
        if (!e) throw new Error('Unknown host role: ' + id);
        const operatorAddr = bc.wallet.getAddress();
        const livenessAddr = await api.livenessAddr(id);
        e.livenessAddr = livenessAddr;
        if (!e.announced) e.announced = 'pending';   // 'live' after the coin is first detected
        reg[id] = e; _saveReg(reg);
        const rec = ['HOST_REG', id, e.module, e.kind, operatorAddr, livenessAddr, opts.expiresAt || 0, Date.now()].join('|');
        const draft = bc.outbox.addDraft({
          label: `Host register: ${e.title || id}`, type: 'tx', record: rec,
          anchors: ['#HOSTS', livenessAddr, operatorAddr],
          sats: 0, source: 'hosts', step: 'host:reg',
          meta: { hostId: id, livenessAddr },
        });
        _watchLiveness(e);
        _emit();
        return { draft, livenessAddr, record: rec };
      },

      // HOST_STOP → outbox draft. If there's a liveness-coin — an atomic spend+tombstone
      // via the host_stop executor; otherwise a plain OP_RETURN tombstone.
      async queueStop(id, reason = 'manual') {
        const reg = _loadReg();
        const e = reg[id] || (_live[id] && _persistEntry(_live[id]));
        if (!e) throw new Error('Unknown host role: ' + id);
        const rec = ['HOST_STOP', id, reason, Date.now()].join('|');
        const hasCoin = !!(e.livenessAddr && e.announced);
        return bc.outbox.addDraft({
          label: `Host stop: ${e.title || id}`, type: 'tx', record: rec,
          anchors: hasCoin ? [] : ['#HOSTS'],
          plannedActionKind: hasCoin ? 'host_stop' : null,
          sats: 0, source: 'hosts', step: 'host:stop',
          meta: { hostId: id, livenessAddr: e.livenessAddr || null, reason },
        });
      },

      // Executor: in = [liveness-coin (derived key), funding UTXO] →
      // out = [OP_RETURN HOST_STOP, 1 sat #HOSTS tombstone, change]
      async _executeStopDraft(item) {
        const SDK = bc.util?.sdk;
        if (!SDK) throw new Error('BSV SDK not available');
        const wif = bc.wallet?.getWif?.();
        if (!wif) throw new Error('WIF required to spend liveness-coin');
        const { Transaction, P2PKH, Script, PrivateKey } = SDK;
        const meta = item.meta || {};
        const hostId = meta.hostId;
        if (!hostId) throw new Error('host_stop draft missing meta.hostId');
        const mainPk = PrivateKey.fromWif(wif);
        const me = mainPk.toAddress().toString();
        const child = await bc.v2keys.deriveChildKey(wif, ':host:' + hostId);
        const childPk = PrivateKey.fromWif(child.wif);
        const coins = ((await bc.v2data.wocGet('/address/' + child.address + '/unspent', { fresh: true }).catch(() => [])) || [])
          .map(u => ({ txid: u.tx_hash, vout: Number(u.tx_pos), satoshis: Number(u.value) }));
        // Greedy multi-UTXO funding (2026-07-20): was fetchUtxos(me)[0]-only,
        // so a wallet whose largest coin was small threw a false "Low funds"
        // even with plenty of sats spread across several coins.
        const funds = (await bc.bsv.fetchUtxos(me)).filter(u => Number(u.satoshis) > 1); // 1-sat coins may be NFTs, never money
        const recHex = _hex(item.record);
        const liveSats = coins.reduce((s, c) => s + c.satoshis, 0);
        const fundingUtxos = [];
        let fundSats = 0, fee = 0, change = -1;
        for (const f of funds) {
          fundingUtxos.push(f); fundSats += f.satoshis;
          const estSize = 10 + (coins.length + fundingUtxos.length) * 150 + 3 * 35 + Math.ceil(recHex.length / 2);
          fee = Math.ceil(estSize * 0.1) + 300;
          change = liveSats + fundSats - 1 - fee;
          if (change >= 546) break;
        }
        if (change < 546) throw new Error(`Low funds for HOST_STOP: ${liveSats + fundSats} sats in across ${fundingUtxos.length} funding UTXO(s), need ~${1 + fee + 546}`);

        const _src = async txid => {
          try {
            const r = await fetch('/api/woc?path=/tx/' + txid + '/hex');
            const hx = (await r.text()).trim().replace(/^"|"$/g, '');
            return hx.length > 10 ? Transaction.fromHex(hx) : null;
          } catch { return null; }
        };
        const _addInput = async (tx, utxo, pk) => {
          const st = await _src(utxo.txid);
          if (st) tx.addInput({ sourceTransaction: st, sourceOutputIndex: utxo.vout, unlockingScriptTemplate: new P2PKH().unlock(pk) });
          // No parent tx → unlock() needs explicit sourceSatoshis + lockingScript, or sign() throws
          else tx.addInput({ sourceTXID: utxo.txid, sourceOutputIndex: utxo.vout, sourceSatoshis: utxo.satoshis, unlockingScriptTemplate: new P2PKH().unlock(pk, 'all', false, utxo.satoshis, new P2PKH().lock(pk.toAddress().toString())) });
        };

        const tx = new Transaction();
        for (const c of coins) await _addInput(tx, c, childPk);
        for (const f of fundingUtxos) await _addInput(tx, f, mainPk);
        tx.addOutput({ satoshis: 0, lockingScript: Script.fromASM('OP_FALSE OP_RETURN ' + recHex) });
        tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(bc.util.addressFromHashtag('#HOSTS')) });
        tx.addOutput({ satoshis: change, lockingScript: new P2PKH().lock(me) });
        await tx.sign();
        const txid = String(await bc.bsv.broadcast(tx.toHex()) || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('HOST_STOP broadcast returned no txid');
        // add the funding UTXOs to the spent tracker, so the next build doesn't pick them up
        try {
          const list = JSON.parse(localStorage.getItem('bc_v3_spent_utxos') || '[]');
          for (const f of fundingUtxos) list.push({ k: `${f.txid}:${f.vout}`, t: Date.now() });
          localStorage.setItem('bc_v3_spent_utxos', JSON.stringify(list));
        } catch {}
        // The role was stopped on-chain — shut it down locally and forget it
        api.stop(hostId, { forget: true, reason: 'HOST_STOP broadcast: ' + txid.slice(0, 12) }).catch(() => {});
        return { txid };
      },

      // Boot: check liveness-coins, drop dead roles, offer to restore
      async _boot() {
        const reg = _loadReg();
        const ids = Object.keys(reg);
        if (!ids.length) return;
        let changed = false;
        for (const id of ids) {
          const alive = await _checkCoin(reg[id]);
          if (alive === false) {
            console.warn('[bc.hosts] liveness-coin spent — dropping saved role', id);
            delete reg[id]; changed = true;
          } else if (alive === true) {
            if (reg[id].announced !== 'live') { reg[id].announced = 'live'; changed = true; }
            _watchLiveness(reg[id]);
          }
        }
        if (changed) _saveReg(reg);
        const restorable = Object.values(reg).filter(e => !_live[e.id]);
        _emit();
        if (restorable.length) _showRestoreBanner(restorable);
      },
    };
    return api;
  })();

  /* ── bc.device — идентичность УСТРОЙСТВА (не кошелька) ───────────────────
   * Решение D1(в): у горячего устройства свой identity-ключ, холодное хранит
   * список доверенных. Ключ генерируется случайно при первом запуске, НИКОГДА
   * не тратит деньги и не имеет отношения к bc_v3_wif.
   *
   * Зачем отдельный ключ, а не ключ кошелька:
   *   - горячее устройство может быть watch-only (ключа кошелька там нет),
   *     но подписать конверт всё равно обязано (§2.1) — иначе evil-maid
   *     показывает холодному устройству свой черновик;
   *   - побочно снимается проблема D5: у Yours и BRC-100 signMessage == null,
   *     то есть конверт их ключом не подписать в принципе. Ключ устройства
   *     есть всегда, независимо от режима кошелька.
   *
   * Дока: docs/plans/facebox-optical-transfer-analysis.md §12.3, §13.4.
   */
  bc.device = (() => {
    const _KEY = 'bc_v3_device_key';
    const _NAME = 'bc_v3_device_name';
    const _TRUSTED = 'bc_v3_trusted_devices';
    const MAX_TRUSTED = 8;
    let _priv = null;

    const _sdk = () => bc.util && bc.util.sdk;

    /** Ключ устройства: из localStorage или новый случайный. */
    function _key() {
      if (_priv) return _priv;
      const SDK = _sdk();
      if (!SDK) return null;
      let hex = bc.store.get(_KEY);
      if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
        const rnd = new Uint8Array(32);
        crypto.getRandomValues(rnd);
        hex = Array.from(rnd).map(b => b.toString(16).padStart(2, '0')).join('');
        bc.store.set(_KEY, hex);
      }
      try { _priv = SDK.PrivateKey.fromString(hex, 'hex'); } catch { return null; }
      return _priv;
    }

    const _norm = p => String(p || '').toLowerCase();

    async function _fp(pubkeyHex) {
      const bytes = new Uint8Array((pubkeyHex.match(/../g) || []).map(h => parseInt(h, 16)));
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      return Array.from(d.subarray(0, 8)).map(b => b.toString(16).padStart(2, '0'))
        .join('').toUpperCase().replace(/(.{4})/g, '$1 ').trim();
    }

    const api = {
      /** Публичный ключ устройства, 33 B compressed hex. */
      getPubKeyHex() {
        const k = _key();
        try { return k ? k.toPublicKey().toString() : null; } catch { return null; }
      },

      /** Подпись произвольного sha256 ключом УСТРОЙСТВА → DER hex. */
      async signMessage(msgHashBytes) {
        const SDK = _sdk(), k = _key();
        if (!SDK || !k) return null;
        return SDK.ECDSA.sign(new SDK.BigNumber(Array.from(msgHashBytes)), k).toDER('hex');
      },

      /** Человекочитаемое имя этого устройства. */
      getName() { return bc.store.get(_NAME) || ''; },
      setName(n) {
        bc.store.set(_NAME, String(n || '').slice(0, 40));
        window.dispatchEvent(new CustomEvent('bc:device:updated'));
      },

      fingerprint: _fp,
      async myFingerprint() {
        const p = api.getPubKeyHex();
        return p ? _fp(p) : null;
      },

      /** Полезная нагрузка для конверта device.pair (§13.4). */
      pairPayload(role) {
        return {
          v: 1,
          pubkey: api.getPubKeyHex(),
          name: api.getName() || 'Device',
          role: role === 'cold' ? 'cold' : 'hot',
          ts: Date.now(),
        };
      },

      /* ── список доверенных ── */
      listTrusted() { return bc.store.getJSON(_TRUSTED, []) || []; },
      trustedPubkeys() { return new Set(api.listTrusted().map(d => _norm(d.pubkey))); },
      isTrusted(pub) { return api.trustedPubkeys().has(_norm(pub)); },

      /**
       * Добавить доверенное устройство. Вызывается ТОЛЬКО из явного действия
       * пользователя на вкладке PAIR — никогда автоматически при приёме (§13.4).
       */
      async addTrusted(pubkeyHex, name, role) {
        const pub = _norm(pubkeyHex);
        if (!/^0[23][0-9a-f]{64}$/.test(pub)) throw new Error('Expected a 33-byte compressed pubkey');
        if (pub === _norm(api.getPubKeyHex())) throw new Error('That is this device\'s own key');
        const list = api.listTrusted();
        const existing = list.find(d => _norm(d.pubkey) === pub);
        if (existing) {                        // повторное спаривание обновляет, не дублирует
          existing.name = name || existing.name;
          existing.role = role || existing.role;
        } else {
          if (list.length >= MAX_TRUSTED) throw new Error('Device limit reached (' + MAX_TRUSTED + ')');
          list.push({ pubkey: pub, name: name || 'Device', role: role || 'hot',
                      addedAt: Date.now(), fingerprint: await _fp(pub) });
        }
        bc.store.setJSON(_TRUSTED, list);
        window.dispatchEvent(new CustomEvent('bc:device:updated'));
        return list;
      },

      removeTrusted(pubkeyHex) {
        const pub = _norm(pubkeyHex);
        bc.store.setJSON(_TRUSTED, api.listTrusted().filter(d => _norm(d.pubkey) !== pub));
        window.dispatchEvent(new CustomEvent('bc:device:updated'));
      },

      /** ⚠️ Сбрасывает идентичность устройства — все спаривания станут недействительны. */
      resetIdentity() {
        _priv = null;
        bc.store.set(_KEY, '');
        bc.store.setJSON(_TRUSTED, []);
        window.dispatchEvent(new CustomEvent('bc:device:updated'));
      },
    };
    return api;
  })();

  /* ── bc.optical — оптический канал «экран → камера» ──────────────────────
   * Тонкий фасад над модулем optical-core.js (кодек: фонтанные коды + конверт
   * BCO1). Тяжёлый код грузится ЛЕНИВО, при первом обращении.
   *
   * Почему фасад здесь, а не в core.js (§4.1 плана):
   *   - _loadModule() определён в shell и умеет грузить модуль С БЛОКЧЕЙНА
   *     (__LQ__.loadCode по txid из ML-манифеста) с откатом на CDN. Тащить
   *     эту логику в core = дублировать её.
   *   - core.js — самый денежный файл проекта; трогаем его только ради
   *     compose/sign-рефакторинга.
   *   - прецедент: сервисы shell, лениво подгружающие свой модуль —
   *     _loadModule('contract-workflow'), ('map-core'), ('agent-runtime').
   *
   * Дока: docs/plans/facebox-optical-transfer-analysis.md §4, §12, §14.
   *
   *   await bc.optical.send({ kind, body, sign, encrypt })  → { transport, envelope, stream? }
   *   bc.optical.onReceive(kind, handler)                    → отписка
   *   await bc.optical.ingest(envelopeBytes)                 → маршрутизация в обработчик
   */
  bc.optical = (() => {
    const _handlers = new Map();     // kind → Set<fn>
    let _corePromise = null;

    /** Ленивая загрузка ядра. Идемпотентно, переживает unmount модулей. */
    async function core() {
      if (window.BitClawOpticalCore) return window.BitClawOpticalCore;
      if (!_corePromise) {
        _corePromise = _loadModule('optical-core')
          .then(() => {
            if (!window.BitClawOpticalCore) throw new Error('optical-core loaded but did not register');
            return window.BitClawOpticalCore;
          })
          .catch(e => { _corePromise = null; throw e; });
      }
      return _corePromise;
    }

    /** Подписант конверта — ключ УСТРОЙСТВА, не кошелька (§12.3).
     * Возвращает null, пока Фаза 2 (bc.device) не реализована: конверт уйдёт
     * неподписанным, и приёмник отвергнет kind'ы из SIGNATURE_REQUIRED — это
     * правильное поведение, а не деградация. */
    function _signer() {
      const d = bc.device;
      if (!d || !d.getPubKeyHex || !d.signMessage) return null;
      const pub = d.getPubKeyHex();
      if (!pub) return null;
      return { pubkeyHex: pub, sign: (hashBytes) => d.signMessage(hashBytes) };
    }

    async function _verifySig(pubkeyHex, sigHex, hashBytes) {
      const SDK = bc.util && bc.util.sdk;
      if (!SDK) return false;
      try {
        const pub = SDK.PublicKey.fromString(pubkeyHex);
        const sig = SDK.Signature.fromDER(sigHex, 'hex');
        return SDK.ECDSA.verify(new SDK.BigNumber(Array.from(hashBytes)), sig, pub);
      } catch { return false; }
    }

    /* ── Шифрование self→self (§2, решение по F9 ревью §15) ─────────────────
     * Оптический канал ШИРОКОВЕЩАТЕЛЬНЫЙ: экран видят все, у кого есть прямая
     * видимость. Приватная доска MindMap или список контактов, улетевшие
     * открытым светом, — это ровно та утечка, от которой канал должен был
     * защищать. Поэтому self→self шифруется по умолчанию, когда есть WIF.
     *
     * ⚠️ Почему НЕ bc.crypto.encrypt напрямую: он ориентирован на текст/JSON и
     * возвращает base64 — +33% к объёму, а объём тут решает, влезет ли конверт
     * в статический QR (§9.2). Ключ берём тот же (bc.crypto.deriveKey), но
     * работаем с сырыми байтами: IV(12) ‖ ciphertext — тот же wire-формат, что
     * у bc.crypto, только без base64-обёртки.
     *
     * Namespace 'optical' изолирует от bookstore-грантов и mindmap-синка.
     */
    const _ENC_NS = 'optical';

    async function _encKey() {
      const wif = bc.wallet && bc.wallet.getWif && bc.wallet.getWif();
      if (!wif || !bc.crypto || !bc.crypto.deriveKey) return null;
      try { return await bc.crypto.deriveKey(wif, _ENC_NS); } catch { return null; }
    }

    async function _encryptBytes(bytes) {
      const key = await _encKey();
      if (!key) throw new Error('encryption requires a WIF wallet on this device');
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
      const out = new Uint8Array(12 + ct.length);
      out.set(iv, 0); out.set(ct, 12);
      return out;
    }

    async function _decryptBytes(bytes) {
      const key = await _encKey();
      if (!key) throw new Error('encrypted envelope, but there is no WIF on this device to decrypt it');
      // GCM-тег сам аутентифицирует — неверный ключ даёт исключение, а не мусор.
      return new Uint8Array(await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12)));
    }

    const api = {
      /** Готово ли ядро (без принудительной загрузки). */
      get ready() { return !!window.BitClawOpticalCore; },

      /** Явно прогреть ядро — например при открытии вкладки. */
      preload() { return core().then(() => true).catch(() => false); },

      /**
       * Упаковать полезную нагрузку и выбрать транспорт.
       * @returns {{transport:'static'|'stream', envelope:Uint8Array, stream?:object}}
       */
      async send(opts) {
        const OC = await core();
        const body = opts.body instanceof Uint8Array
          ? opts.body
          : new TextEncoder().encode(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
        // encrypt: функция → своя схема · true → self→self AES-GCM ·
        // false → явный отказ · не задано → см. PRIVATE_KINDS ниже.
        let encrypt = null;
        if (typeof opts.encrypt === 'function') encrypt = opts.encrypt;
        else if (opts.encrypt === true) encrypt = _encryptBytes;
        else if (opts.encrypt !== false && api.PRIVATE_KINDS.has(opts.kind) && await _encKey()) encrypt = _encryptBytes;
        const envelope = await OC.packEnvelope(opts.kind, body, {
          gzip: opts.gzip !== false,
          encrypt,
          signer: opts.sign === false ? null : _signer(),
          ts: opts.ts,
        });
        const transport = OC.chooseTransport(envelope.length);
        return {
          transport, envelope,
          stream: transport === 'stream' ? OC.createStream(envelope, opts) : null,
        };
      },

      /** Приёмник потока (камера кормит его декодированными кадрами). */
      async receiver() { return (await core()).createReceiver(); },

      /**
       * Разобрать конверт, проверить политику и отдать зарегистрированному
       * обработчику. Неизвестное устройство ОТКЛОНЯЕТСЯ (§13.4) — добавление
       * в доверенные только явным действием на вкладке PAIR.
       */
      async ingest(envelopeBytes, opts) {
        const OC = await core();
        // Дешифратор по умолчанию — тот же self→self ключ. Без него конверт с
        // флагом encrypted был бы отвергнут как «нет дешифратора», и приём
        // собственных зашифрованных данных не работал бы вовсе.
        const uo = Object.assign({ decrypt: _decryptBytes }, opts || {});
        const env = await OC.unpackEnvelope(envelopeBytes, uo);
        if (!env.ok) return { accepted: false, reason: env.error, env };
        // device.pair — ЕДИНСТВЕННЫЙ kind, приходящий от ещё НЕ доверенного
        // устройства (иначе спаривание невозможно: курица и яйцо). Подпись у
        // него всё равно обязательна и проверяется — это самоподпись, она
        // доказывает владение ключом. В доверенные устройство попадает только
        // явным действием пользователя на вкладке PAIR (§13.4).
        const skipTrust = env.kind === 'device.pair';
        const trusted = (!skipTrust && bc.device && bc.device.trustedPubkeys)
          ? bc.device.trustedPubkeys() : null;
        const policy = await OC.verifyPolicy(env, { verifySig: _verifySig, trusted });
        if (!policy.accept) return { accepted: false, reason: policy.reason, env, policy };
        const hs = _handlers.get(env.kind);
        if (!hs || !hs.size) return { accepted: true, delivered: false, reason: 'no handler for ' + env.kind, env };
        const meta = {
          kind: env.kind, ts: env.ts, stale: env.stale, signed: env.signed,
          encrypted: env.encrypted,
          senderPubkeyHex: env.senderPubkeyHex, size: env.body.length,
        };
        for (const h of hs) { try { await h(env.body, meta); } catch (e) { console.warn('[optical] handler', env.kind, e); } }
        return { accepted: true, delivered: true, env, meta };
      },

      /** @returns {function} отписка */
      onReceive(kind, handler) {
        if (!_handlers.has(kind)) _handlers.set(kind, new Set());
        _handlers.get(kind).add(handler);
        return () => { const s = _handlers.get(kind); if (s) s.delete(handler); };
      },

      /** Обработчики переживают unmount модуля — снимать вручную. */
      handlers(kind) { return Array.from(_handlers.get(kind) || []); },

      /* Kind'ы, которые по умолчанию шифруются self→self (F9). Транзакционные
       * СЮДА НЕ ВХОДЯТ намеренно: `draft.unsigned` едет на второе устройство,
       * которое может быть watch-half без WIF, а данные там и так публичные
       * (транзакция всё равно уйдёт в открытую цепь); `tx.signed` — тем более.
       * Шифруем то, что до цепи может и не дойти: личные доски, контакты,
       * файлы, произвольный JSON. */
      PRIVATE_KINDS: new Set(['mindmap.board', 'contacts.book', 'profile.card',
                              'file.raw', 'json.generic', 'outbox.batch']),

      /** Доступно ли self→self шифрование на этом устройстве (есть WIF). */
      async canEncrypt() { return !!(await _encKey()); },
      _encryptBytes, _decryptBytes,
    };
    return api;
  })();

  /* ── bc.lightIndex — in-tab light indexer (zero servers) ─────────────────
   * The most web3 answer to "who runs the daemons": a browser tab. Scans the
   * chosen anchors via the node layer, builds a bc.data-compatible snapshot,
   * and serves it to peers over UMS (SNAP_REQ → SNAP_RES). Registered as a
   * bc.hosts role (kind 'light-indexer') → liveness, Control Room, restore
   * banner all come for free. Chain stays the source of truth: a peer snapshot
   * carries txids, so everything is SPV-checkable like any other indexer.
   *
   *   bc.lightIndex.start({ anchors:['#MARKET'], kind:'market' })
   *   bc.lightIndex.fetchFromPeer(peerAddr, 'market')   // consumer side
   */
  

  /* ── Privacy-safe usage events (bc.track) ───────────────────────────────
   * Anonymous per-tab counts of module opens, time, a few actions, drafts
   * and broadcasts. Never sends WIF, addresses, txids, or user content.
   * DNT / GPC: send nothing. /ev failures never reach the UI. */
  function _evInit() {
    if (bc.track) return;
    const ENDPOINT = '/ev';
    const ALLOWED = { module_open:1, module_time:1, action:1, tx_drafted:1, tx_broadcast:1, wallet_connected:1, wallet_created:1, error:1 };
    const q = [];
    let sid = '';
    let timer = 0;
    let curMod = '';
    let t0 = 0;
    let acc = 0;
    let visible = true;
    let wasConnected = false;

    function dnt() {
      try {
        if (navigator.globalPrivacyControl) return true;
        const v = navigator.doNotTrack || window.doNotTrack || navigator.msDoNotTrack;
        return v === '1' || v === 'yes';
      } catch { return false; }
    }
    function sessionId() {
      if (sid) return sid;
      try { sid = sessionStorage.getItem('bc_ev_sid') || ''; } catch {}
      if (!/^[A-Za-z0-9_-]{8,40}$/.test(sid)) {
        const buf = new Uint8Array(12);
        try { crypto.getRandomValues(buf); } catch { for (let i = 0; i < buf.length; i++) buf[i] = (Math.random() * 256) | 0; }
        sid = Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
        try { sessionStorage.setItem('bc_ev_sid', sid); } catch {}
      }
      return sid;
    }
    function modName(v) {
      const s = String(v || '').toLowerCase().replace(/^v3-/, '').replace(/[^a-z0-9-]/g, '').slice(0, 32);
      return s || (curMod || 'shell');
    }
    function actId(v) {
      return String(v || '').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 48);
    }
    function scrub(msg) {
      return String(msg || '').replace(/[\u0000-\u001f]/g, '')
        .replace(/\b[0-9a-f]{64}\b/gi, '[txid]')
        .replace(/\b[13][a-km-zA-HJ-NP-Z1-9]{25,34}\b/g, '[addr]')
        .replace(/\b(?:wif|priv(?:ate)?[_-]?key)\b[:\s]*\S+/gi, '[key]')
        .slice(0, 80);
    }
    function flush(useBeacon) {
      if (dnt() || !q.length) { q.length = 0; return; }
      const body = JSON.stringify({ sid: sessionId(), events: q.splice(0, 20) });
      try {
        if (useBeacon && navigator.sendBeacon) {
          navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }));
          return;
        }
        fetch(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
      } catch {}
    }
    function enqueue(ev) {
      if (dnt()) return;
      q.push(ev);
      if (q.length >= 10) flush(false);
      else if (!timer) timer = setTimeout(() => { timer = 0; flush(false); }, 4000);
    }
    function track(event, fields) {
      try {
        if (!ALLOWED[event] || dnt()) return;
        const f = fields || {};
        const ev = { e: event, m: modName(f.module || f.m || curMod) };
        if (event === 'module_open') ev.r = '/' + ev.m;
        if (event === 'module_time') {
          const s = Math.round(Number(f.seconds ?? f.s) || 0);
          if (s < 1) return;
          ev.s = Math.min(86400, s);
        }
        if (event === 'action' || event === 'tx_drafted' || event === 'tx_broadcast') ev.a = actId(f.action || f.a);
        if (event === 'error') { ev.k = actId(f.kind || f.k || 'error').slice(0, 32) || 'error'; ev.a = scrub(f.message || f.a); }
        enqueue(ev);
      } catch {}
    }
    track.action = function (module, action) { track('action', { module, action }); };
    track._open = function (page) {
      try {
        flushTime();
        curMod = modName(page);
        t0 = Date.now();
        acc = 0;
        visible = document.visibilityState !== 'hidden';
        track('module_open', { module: curMod, route: '/' + curMod });
      } catch {}
    };
    function flushTime() {
      if (!curMod) return;
      const now = Date.now();
      if (visible) acc += now - t0;
      const sec = Math.round(acc / 1000);
      if (sec >= 1) track('module_time', { module: curMod, seconds: sec });
      curMod = '';
      acc = 0;
    }
    bc.track = track;

    try {
      if (bc.outbox && typeof bc.outbox.addDraft === 'function' && !bc.outbox.addDraft._ev) {
        const origAdd = bc.outbox.addDraft.bind(bc.outbox);
        const wrappedAdd = function (d) {
          try {
            const src = modName(d?.source || curMod);
            const kind = String(d?.record || '').split('|')[0].toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 16);
            const action = actId(src + '.' + (kind || 'draft'));
            track('action', { module: src, action });
            track('tx_drafted', { module: src, action });
          } catch {}
          return origAdd(d);
        };
        wrappedAdd._ev = true;
        bc.outbox.addDraft = wrappedAdd;
      }
      if (bc.outbox && typeof bc.outbox.markSent === 'function' && !bc.outbox.markSent._ev) {
        const origSent = bc.outbox.markSent.bind(bc.outbox);
        const wrappedSent = async function (id, txid, opts) {
          const result = await origSent(id, txid, opts);
          try {
            const src = modName(result?.source || curMod);
            track('tx_broadcast', { module: src, action: actId(src + '.sent') });
          } catch {}
          return result;
        };
        wrappedSent._ev = true;
        bc.outbox.markSent = wrappedSent;
      }
    } catch {}

    try { wasConnected = !!(bc.wallet?.isConnected?.() || bc.identity?.isConnected?.()); } catch {}
    window.addEventListener('bc:wallet:updated', () => {
      try {
        const now = !!(bc.wallet?.isConnected?.() || bc.identity?.isConnected?.());
        if (now && !wasConnected) track('wallet_connected', { module: curMod || 'wallet' });
        wasConnected = now;
      } catch {}
    });
    window.addEventListener('error', (e) => {
      try { track('error', { module: curMod || 'shell', kind: 'runtime', message: e?.message || 'error' }); } catch {}
    });
    window.addEventListener('unhandledrejection', (e) => {
      try { track('error', { module: curMod || 'shell', kind: 'promise', message: e?.reason?.message || String(e?.reason || 'rejection') }); } catch {}
    });
    document.addEventListener('visibilitychange', () => {
      try {
        if (document.visibilityState === 'hidden') {
          if (curMod && visible) { acc += Date.now() - t0; visible = false; }
          const sec = Math.round(acc / 1000);
          if (curMod && sec >= 1) { track('module_time', { module: curMod, seconds: sec }); acc = 0; }
          flush(true);
        } else {
          visible = true;
          t0 = Date.now();
        }
      } catch {}
    });
    window.addEventListener('pagehide', () => { try { flushTime(); flush(true); } catch {} });
  }

  /* ── Init ──────────────────────────────────────────────────────────────── */
  async function init() {
    try { _evInit(); } catch {}
    // Inject CSS
    if (!document.getElementById('v3-styles')) {
      const style = document.createElement('style');
      style.id = 'v3-styles';
      style.textContent = CSS;
      document.head.appendChild(style);
    }

    // Create app root
    if (!document.getElementById('v3')) {
      const app = document.createElement('div');
      app.id = 'v3';
      app.innerHTML = SHELL_HTML;
      document.body.appendChild(app);
      document.body.style.overflow = 'hidden';
    }

    // Embedded mode: iframe with ?v3_embed=1 — hide sidebar + header
    if (new URLSearchParams(location.search).get('v3_embed') === '1') {
      document.getElementById('v3')?.classList.add('v3-embedded');
    }

    // Apply initial mode
    const mode = State.get('mode');
    document.getElementById('v3')?.classList.toggle('pro', mode === 'pro');
    document.getElementById('v3-m-simple')?.classList.toggle('on', mode === 'simple');
    document.getElementById('v3-m-pro')?.classList.toggle('on', mode === 'pro');

    // Load initial counts
    const [inbox, approvals, agents] = await Promise.all([
      bc.messages.getInbox().then(m => m.filter(x => x.unread).length).catch(() => 0),
      bc.approvals.listPending().then(a => a.length).catch(() => 0),
      bc.agents.listMyAgents().then(a => a.filter(x => x.status==='active').length).catch(() => 0),
    ]);
    State.set({ inboxCount: inbox, approvalsCount: approvals, activeAgentsCount: agents,
                wallet: { connected: bc.wallet ? bc.wallet.isConnected() : bc.identity.isConnected(), address: bc.wallet ? bc.wallet.getAddress() : bc.identity.getAddress() } });

    // Bus listeners
    // Ask the wallet, not the event: setPassphrase ({encrypted}) and setMode ({mode}) carry no address, and reading
    // `connected` from the event flipped the header back to "Connect wallet" right after a new wallet was encrypted.
    Bus.on('wallet:updated', () => State.set({ wallet: { connected: bc.wallet ? bc.wallet.isConnected() : bc.identity.isConnected(), address: bc.wallet ? bc.wallet.getAddress() : bc.identity.getAddress() } }));
    Bus.on('approvals:updated', async () => {
      const c = await bc.approvals.listPending().then(a=>a.length).catch(()=>0);
      State.set({ approvalsCount: c });
    });
    // BUG FIX (2026-09-11): inboxCount was seeded ONCE, right above, and never
    // touched again — a message arriving over UMS while the user sat on any
    // other page never lit the 📥 badge, and reading one never cleared it.
    // inbox.js now emits `bc:inbox:updated` with the count it just computed
    // (every load, every live arrival, every thread it marks read); fall back
    // to bc.messages.getInbox() when the event carries no number, e.g. when
    // some other surface dispatches it.
    window.addEventListener('bc:inbox:updated', async (e) => {
      const n = Number(e?.detail?.unread);
      if (Number.isFinite(n)) { State.set({ inboxCount: n }); return; }
      const c = await bc.messages.getInbox().then(m => m.filter(x => x.unread).length).catch(() => null);
      if (c !== null) State.set({ inboxCount: c });
    });

    // Load profiles into STATE
    try {
      const profileList = bc.profiles.list();
      const activeProfile = bc.profiles.getActive();
      State.set({ profiles: profileList, activeProfileId: activeProfile?.pfId || null });
    } catch {}

    window.addEventListener('bc:profiles:updated', () => {
      const profileList = bc.profiles.list();
      const activeProfile = bc.profiles.getActive();
      State.set({ profiles: profileList, activeProfileId: activeProfile?.pfId || null });
      _updateStatus();
    });
    window.addEventListener('bc:activeprofile:changed', () => {
      const activeProfile = bc.profiles.getActive();
      State.set({ activeProfileId: activeProfile?.pfId || null });
      _updateStatus();
      // Only reset to home if not on a deep-link route (profile switch should reset, initial load should not)
      const onDeepLink = Router._route(Router._segments()).page !== 'home';
      if (!onDeepLink) Router.navigate('home');
    });

    // Eager-load agent runtime so AgentRuntime is available before run-agent mounts
    // and auto-restore active agents after any navigation/reload.
    try {
      await _loadModule('agent-runtime');
      window.AgentRuntime?.restoreRunning?.(bc);
    } catch {}

    // bc.hosts boot: liveness-coin check (spent ⇒ drop) + restore banner.
    // Delayed so the wallet/WS have time to come up (needed for checkCoin and UMS watch).
    setTimeout(() => bc.hosts?._boot?.().catch(() => {}), 1800);
    window.addEventListener('bc:hosts:updated', () => { try { _updateStatus(); } catch {} });
    window.addEventListener('bc:net:updated',   () => { try { _updateStatus(); } catch {} });
    // H1.2 (round-2 plan G1-2): a pin (global primary or per-kind) got evicted
    // because it died (blacklisted / expired / liveness-coin spent) — surface
    // it instead of silently riding chain-fallback forever. Click opens the
    // Network panel where the user can pick a new one.
    window.addEventListener('bc:net:pin-evicted', (e) => {
      const d = e?.detail || {};
      const REASON = { blacklisted: 'failed verification', expired: 'registration expired', 'liveness-coin spent': 'went offline' };
      const what = d.kind ? `"${d.kind}" indexer pin` : `${d.layer || 'index'} pin`;
      _showGlobalToast(`⚠️ ${what} evicted (${REASON[d.reason] || d.reason || 'dead'}) — choose a new one`, () => { window.__v3?.netPanel?.(); });
    });
    // F8 (аудит Flows 2026-09-19): состояние снимка workflows не сошлось с подписью — данные отброшены; сказать об этом, а не молча показать пустую панель или чужие данные.
    // (contracts.js слушает то же событие для снимка contracts; для Flows слушателя не было.) Не чаще раза в минуту на провайдера.
    const _sigFailToastAt = {};
    window.addEventListener('bc:data:sig-fail', (e) => {
      const d = e?.detail || {};
      if (d.type !== 'workflows') return;
      const k = String(d.provider || '');
      if (Date.now() - (_sigFailToastAt[k] || 0) < 60000) return;
      _sigFailToastAt[k] = Date.now();
      _showGlobalToast(`⚠️ Flow run data from ${d.provider || 'an indexer'} failed its signature check (${d.error || 'bad signature'}) and was ignored`, () => { window.__v3?.netPanel?.(); });
    });
    // Live-refresh the open Network panel when background auto-verify verdicts land
    let _netTrustRefreshT = null;
    window.addEventListener('bc:net:trust', () => {
      if (!document.getElementById('v3-net-modal')) return;
      clearTimeout(_netTrustRefreshT);
      _netTrustRefreshT = setTimeout(() => { try { window.__v3?._netRefresh?.(); } catch {} }, 400);
    });

    // Show capability banner if any services are in ephemeral fallback mode
    _maybeShowFallbackBanner();

    // Start auto-processing loop (processes outbox items matching policy)
    bc.autoprocess.start();

    // Workflow gates: auto-advance wait steps + conf-gated sequence steps
    _startWorkflowGates();

    // Wire global outbox footer + floating FAB
    window.addEventListener('bc:outbox:updated', () => { _updateFooter(); _fabUpdate(); });
    // Bug #11 investigation (2026-08-30): every real bc.outbox.* mutation
    // (remove/reject/recover/update/markSent, checked in core.js) already
    // calls _oEmit(), which dispatches 'bc:outbox:updated' — so the footer
    // above is NOT actually reading a stale in-memory snapshot; _updateFooter()
    // itself re-fetches bc.outbox.list() live on every call. The stale-badge
    // repro that prompted this ticket came from cleaning up outbox items via
    // a direct localStorage.setItem('bc_v3_outbox', ...) edit during testing
    // rather than through bc.outbox's own API — which of course never fires
    // the event, since it bypasses the service layer entirely. That's not a
    // path any real UI in this app takes (grepped: nothing else writes
    // bc_v3_outbox directly), so it isn't a reachable product bug as such.
    // Kept as a cheap defensive backstop anyway: if bc_v3_outbox ever changes
    // by some means that skips _oEmit() (a future bug elsewhere, a browser
    // extension, cross-tab writes), the footer still self-corrects instead of
    // staying wrong until a full reload.
    window.addEventListener('storage', (e) => { if (e.key === 'bc_v3_outbox') { _updateFooter(); _fabUpdate(); } });
    _updateFooter();
    _fabInit();
    window.addEventListener('resize', () => _fabUpdate());

    // Fetch balance on wallet connect/disconnect
    window.addEventListener('bc:wallet:updated', () => { _updateHeader(); _fetchBalance(); _refreshHome(); });
    _fetchBalance();
    // The first home render can precede the counters / wallet state loaded
    // above; bring it up to date once.
    _refreshHome();

    // Header menus: an outside click closes them, and so does choosing an item
    // (rows marked v3-pop-stay are switches and keep the menu open).
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      if (!t.closest('.v3-acct, .v3-more')) { _popCloseAll(); return; }
      if (t.closest('.v3-pop-item') && !t.closest('.v3-pop-stay')) _popCloseAll();
    });

    // Fullscreen keyboard: Esc exits, F toggles
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { __v3.exitFullscreen(); _popCloseAll(); _setSidebarOpen(false); }
      // A module that uses F itself (djNft: a pad key) claims it with preventDefault.
      if ((e.key === 'f' || e.key === 'F') && !e.defaultPrevented) {
        const tag = document.activeElement?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          __v3.toggleFullscreen();
        }
      }
    });

    // Этап 5 (contract-state-tracking-plan.md, 2026-07-08): global toast for
    // contracts_indexer.mjs push notifications (hint:'CONTRACT_EVENT') — fires
    // regardless of which module is currently open, since contract state can
    // change while the user is elsewhere. Best-effort (memory
    // `woc-outspend-dead`): active/stale reflect the indexer's SC|I/SC|C
    // breadcrumb tracker + spot-verify, not an authoritative UTXO walk.
    let _globalToastTimer = null;
    // ⚠️ BUG FIXED 2026-07-27 (found live by tests/demo/34-workflow-masterclass):
    // hiding this toast used to only set opacity:0. The element stayed in the
    // layout at z-index:99999 with pointer-events enabled, so an INVISIBLE
    // toast permanently swallowed every click landing in the bottom-right
    // corner of the viewport — exactly where the outbox's broadcast button
    // renders. Symptom: clicks silently do nothing until a full reload.
    // Always pair opacity with pointer-events, and drop the element entirely
    // once the fade transition has finished.
    function _hideGlobalToast(toast) {
      if (!toast) return;
      toast.style.opacity = '0';
      toast.style.pointerEvents = 'none';
      setTimeout(() => { if (toast.style.opacity === '0') toast.remove(); }, 400);
    }
    function _showGlobalToast(msg, onClick) {
      let toast = document.getElementById('v3-global-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'v3-global-toast';
        toast.style.cssText = 'position:fixed;bottom:80px;right:16px;z-index:99999;background:var(--c-bg2,#161b22);border:1px solid rgba(88,166,255,.5);border-radius:8px;padding:10px 14px;font-size:12px;color:var(--c-text,#e6edf3);box-shadow:0 4px 20px rgba(0,0,0,.5);max-width:280px;transition:opacity .3s;cursor:pointer;pointer-events:auto';
        document.body.appendChild(toast);
      }
      // 2026-09-19 (аудит Flows, F1): текст тоста приходит из событий релея (WF_EVENT/CONTRACT_EVENT — hint и payload задаёт ЛЮБОЙ
      // авторизованный отправитель) и из полей чужих записей. Раньше он шёл в innerHTML — исполнение кода в origin, где лежит bc_v3_wif.
      // Теперь только текстовые узлы: разметка в msg остаётся буквальным текстом.
      toast.textContent = '';
      const _ico = document.createElement('span'); _ico.style.marginRight = '6px'; _ico.textContent = '⛓';
      toast.append(_ico, document.createTextNode(String(msg == null ? '' : msg)));
      toast.onclick = () => { _hideGlobalToast(toast); onClick?.(); };
      toast.style.opacity = '1';
      toast.style.pointerEvents = 'auto';
      clearTimeout(_globalToastTimer);
      _globalToastTimer = setTimeout(() => _hideGlobalToast(toast), 8000);
    }
    bc.ws?.onMsg?.((msg) => {
      if (msg?.hint !== 'CONTRACT_EVENT' || !msg.payload?.headTxid) return;
      const p = msg.payload;
      const label = `${p.contractName || 'Contract'}: ${p.method || 'state change'}${p.stale ? ' ⚠ possibly stale' : ''} — you're a participant`;
      _showGlobalToast(label, () => { _handleEntityDeepLink(p.headTxid).catch(() => {}); });
    });

    // Этап 4.3 (mindmap-workflow-ui-plan.md): a workflow condition fired
    // server-side (SC|COND). Live push + catch-up for events missed while the
    // tab was closed (WF_CATCHUP → file-backed buffer on the relay).
    // Фаза 6.3 (mindmap-workflow-productization-plan.md) — this used to only
    // recognize SCCOND_EVENT's {condId,boardId,reasons,ts} shape (ev?.condId
    // gate), so infra/workflow-runner's notifyOwner (WF_DONE/WF_FAILED/
    // WF_NEEDS_MANUAL/WF_FORGERY_ATTEMPT/WF_REDEFINE_ATTEMPT — {type,wfId,
    // boardId,detail,ts}) never produced a toast, even live with the tab
    // open: the payload also arrives as a JSON STRING here (ums.send's
    // generic MSG path doesn't unwrap it the way SCCOND_EVENT's dedicated
    // `data:` field does), which silently failed the same condId check.
    const _seenWfEvents = new Set();
    function _handleWfEvent(ev) {
      if (typeof ev === 'string') { try { ev = JSON.parse(ev); } catch { return; } }
      if (!ev || (!ev.condId && !ev.wfId)) return;
      const key = (ev.condId || ev.wfId) + ':' + (ev.ts || 0);
      if (_seenWfEvents.has(key)) return;
      _seenWfEvents.add(key);
      if (ev.condId) {
        _showGlobalToast(
          `🔀 Workflow condition fired: ${String(ev.condId).slice(0, 14)}…${ev.boardId ? ' — open board' : ''}`,
          () => { if (ev.boardId) Router.navigate('mindmap', true, [ev.boardId]); }
        );
      } else {
        const ICO = { WF_DONE: '✅', WF_FAILED: '❌', WF_NEEDS_MANUAL: '⚠️', WF_FORGERY_ATTEMPT: '🚨', WF_REDEFINE_ATTEMPT: '🚨' };
        const LBL = { WF_DONE: 'completed', WF_FAILED: 'failed', WF_NEEDS_MANUAL: 'needs attention' };
        _showGlobalToast(
          `${ICO[ev.type] || '🛰'} Workflow ${String(ev.wfId).slice(0, 14)}…: ${LBL[ev.type] || ev.detail || ev.type || 'event'}`,
          () => { if (ev.boardId) Router.navigate('mindmap', true, [ev.boardId]); }
        );
      }
    }
    // F1 часть 2 (аудит Flows 2026-09-19; решение D5): релей отдаёт MSG с любым hint любому клиенту, и кто угодно мог слать «события workflow». Принимаем только от источников, которым
    // положено: сам релей ('ums-server' — SCCOND-уведомления), раннер (id/адрес оператора из WORKER_REG svc:workflow-runner), свои вкладки. Остальное — тихий сброс.
    // Ограничение: раннер, зарегистрировавшийся в #WORKERS кем угодно, попадает в список — идентичность раннера решается D5-A (policy.runners); до тех пор это фильтр от случайных отправителей.
    function _wfEventSenderOk(from) {
      if (!from) return false;
      if (from === 'ums-server') return true;
      try { if (from === (bc.wallet?.getAddress?.() || bc.identity?.getAddress?.())) return true; } catch {}
      try { return (bc.net?.listServices?.('workflow-runner') || []).some(x => x && (x.id === from || x.operatorAddr === from)); } catch { return false; }
    }
    bc.ws?.onMsg?.((msg) => {
      if (msg?.hint === 'WF_EVENT' && _wfEventSenderOk(msg.from)) _handleWfEvent(msg.data ?? msg.payload ?? {});
    });
    window.addEventListener('bc:ws:authed', async () => {
      try {
        const res = await bc.ws.request('WF_CATCHUP', {}, { timeout: 8000 });
        const fresh = (res?.events || []).filter(e => Date.now() - (e.ts || 0) < 86400000);
        // Show only the most recent missed event as a toast — enough to pull
        // the user back to the board; the Run panel has the full picture.
        const trusted = fresh.filter(e => _wfEventSenderOk(e._from));   // F1 ч.2: буфер релея помнит отправителя (`_from`); записи без него (до обновления релея) не показываются
        if (trusted.length) _handleWfEvent(trusted[trusted.length - 1]);
      } catch {}
    });

    // Start router
    Router.init();
    _lazyLoadInstalledApps();

    // Apply startup_page from user settings (runs after wallet loads)
    setTimeout(async () => {
      const startupPage = localStorage.getItem('bc_v3_startup_page');
      // N-16 fix (2026-08-29) — URL_PARAMS was never declared anywhere in
      // this file; every other call site here builds it inline from
      // location.search.
      const _urlParams = new URLSearchParams(location.search);
      if (startupPage && Router._route(Router._segments()).page === 'home' && !_urlParams.get('entity') && !_urlParams.get('dns_name')) {
        // Only apply if not already on a specific deep link
        Router.navigate(startupPage, false, []);
      }
      // UMS-accelerated background preload:
      // After wallet connects, request preload of user's preferred modules via bc.ws
      // N-17 fix (2026-08-29) — 'bc:wallet:ready' is never dispatched
      // anywhere (core.js:8335's own comment on the same dead name), and
      // every wallet-connect path dispatches on `window`, not `document` —
      // this preload hint never fired. Real event is 'bc:wallet:updated' on
      // `window` (core.js's own auto-connect listener already uses it); the
      // addr/bc.ws.connected guard below still keeps this a no-op on most
      // firings, and `_preloadHintSent` keeps it a one-time hint per session.
      let _preloadHintSent = false;
      window.addEventListener('bc:wallet:updated', async () => {
        if (_preloadHintSent) return;
        const addr = bc.wallet?.getAddress?.();
        if (!addr || !bc.ws?.connected) return;
        const ms = await bc.settings.getModuleSettings().catch(() => null);
        if (!ms?.preload?.length) return;
        _preloadHintSent = true;
        // Hint to UMS: client wants these modules pre-cached
        bc.ws.send(addr, JSON.stringify({
          type: 'MODULE_PRELOAD_HINT', modules: ms.preload, addr
        }), { hint: 'preload_hint' }).catch(() => {});
      });
    }, 100);
  }

  // ── BC_READ_REQUEST allowlist (docs/optimization-plan.md § 2.1) ──────────
  // The ONLY bc.* surface reachable from a sandboxed iframe's read bridge.
  // Deliberately a static map of bound calls, not dynamic property-path
  // traversal — a method string that isn't a key here is rejected outright,
  // so this list IS the security boundary for reads (writes still go through
  // bc.outbox.addDraft, which always requires user approval before anything
  // broadcasts). Keep this in sync with docs/optimization-plan.md § 2.1 and
  // deploy/modules/build-app.js's MODULE_SPEC (Sandbox API v1 section).
  //
  // geoAnchor/dnsAnchor/appAnchor and fetchHistoryWithData
  // (docs/plans/third-party-dev-experience-plan.md § 1.3/1.4) are always
  // available — same tier as the original 7 reads, not gated by the ML
  // manifest's optional `permissions` array (that gate only applies to
  // store/ws/navigate below, which touch persistence, realtime fan-out, and
  // routing rather than a bounded, deterministic on-chain-address derivation).
  const BC_READ_ALLOWLIST = {
    'v2data.fetchHistory':         (args) => bc.v2data.fetchHistory(...args),
    'v2data.fetchHistoryWithData': (args) => bc.v2data.fetchHistoryWithData(...args),
    'v2data.fetchRecords':         (args) => bc.v2data.fetchRecords(...args),
    'v2data.fetchTx':              (args) => bc.v2data.fetchTx(...args),
    'v2data.fetchTxHex':           (args) => /^[0-9a-f]{64}$/.test(args[0]) ? bc.v2data.fetchTxHex(args[0]) : null,
    'util.addressFromHashtag':     (args) => bc.util.addressFromHashtag(...args),
    'util.geoAnchor':              (args) => bc.util.geoAnchor(...args),
    'util.dnsAnchor':              (args) => bc.util.dnsAnchor(...args),
    'util.tagAnchor':              (args) => bc.util.tagAnchor(...args),
    'util.tagGeoAnchor':           (args) => bc.util.tagGeoAnchor(...args),
    // Single-argument on the app side (appAnchor(tag)) — the appId is NEVER
    // taken from the app; it's the trusted per-frame appId resolved below from
    // the mount-time _sandboxFrames registry, so one app can't derive into (or
    // collide with) another app's anchor namespace by lying about its identity.
    'util.appAnchor':              (args, trustedAppId) => bc.util.appAnchor(trustedAppId, args[0]),
    'data.fetch':                  (args) => bc.data.fetch(...args),
    'identity.getAddress':         (args) => bc.identity.getAddress(...args),
    'wallet.getAddress':           (args) => bc.wallet.getAddress(...args),
    'wallet.isConnected':          (args) => bc.wallet.isConnected(...args),
  };

  // ── Known sandbox permissions (docs/plans/third-party-dev-experience-plan.md § 1.7) ──
  // The ONLY values an ML manifest's `permissions` array may grant. Absence of
  // the field (or an unrecognized entry in it) grants nothing beyond the base
  // read/outbox bridge above — old manifests published before this existed
  // keep working exactly as before, just without store/ws/navigate.
  const BC_KNOWN_PERMISSIONS = new Set(['store', 'ws', 'navigate', 'nft', 'pay', 'save']);
  function _parsePermissions(raw) {
    return new Set(Array.isArray(raw) ? raw.filter(p => BC_KNOWN_PERMISSIONS.has(p)) : []);
  }

  // ── bc.nft for apps (permission 'nft') ───────────────────────────────────
  // An app brings a picture and a name, nothing else: the owner is always the wallet that sends it, and there is no field for an address, a
  // price or a record. The only payment is the fee the author wrote into the manifest, see _sandboxNftFee. The person sees the picture in the Outbox and sends it, or not. The record names the app in its own field, not as a
  // collection: a collection would belong to whoever minted first.
  const BC_NFT_TYPES = { 'image/png': '89504e470d0a1a0a', 'image/jpeg': 'ffd8ff', 'image/gif': '47494638', 'image/webp': '52494646' };
  const BC_NFT_MAX_BYTES = 300 * 1024, BC_NFT_MAX_HEX = 1600000 /* all pictures waiting together, as text: Safari keeps about 2.6 million characters for the whole site */, BC_NFT_MAX_WAITING = 5;
  function _sandboxNftDraft(appId, p) {
    const type = String(p?.contentType || ''), magic = Object.hasOwn(BC_NFT_TYPES, type) ? BC_NFT_TYPES[type] : '';
    if (!magic) throw new Error('nft.mint: contentType must be one of ' + Object.keys(BC_NFT_TYPES).join(', '));
    const b64 = String(p.dataB64 || ''), tooBig = () => new Error(`nft.mint: the picture is over ${BC_NFT_MAX_BYTES / 1024} KB`);
    if (b64.length > BC_NFT_MAX_BYTES * 1.4) throw tooBig();
    let hex = ''; try { hex = Array.from(atob(b64), c => c.charCodeAt(0).toString(16).padStart(2, '0')).join(''); } catch { throw new Error('nft.mint: dataB64 is not base64'); }
    if (hex.length / 2 > BC_NFT_MAX_BYTES) throw tooBig();
    if (!hex.startsWith(magic)) throw new Error('nft.mint: the data is not ' + type);
    const name = [...String(p.name || '').normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069|]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 60).join('').trim() || 'Untitled';
    return {
      id: 'app_nft_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), label: `Make an NFT: “${name}”`, type: 'tx',
      plannedActionKind: 'ordinal_inscribe', source: 'app:' + appId, step: appId + ':nft_mint', appId, sats: 2, fee: '≈ ' + Math.ceil((hex.length / 2 + 700) * 0.1 + 400) + ' sat',
      anchors: ['#MINT'], meta: { action: 'nft_mint', name, contentType: type, contentHex: hex, record: `ORD|MINT|${name}||${appId}` },
    };
  }
  // The author's fee for every NFT made in the app (manifest `mintFee: { cents }`). The app itself has no say: the cents are read from its
  // manifest on the chain, the money goes to whoever owns the app now (core.js bc.appStore.owner), the rate is the site's own quote.
  async function _sandboxNftFee(about, isTest, appId) {
    const cents = Number(about?.feeCents) || 0; if (!cents) return { cents: 0, sats: 0, to: '' };
    if (!isTest) {
      about.author = (await bc.appStore.owner({ appId, mlTxid: about.mlTxid }).catch(() => null))?.addr || null;   // asked every time: the app may be sold while it is open
      if (!about.author) throw new Error('the author of this app could not be read, try again in a minute');
      if (about.author === bc.wallet?.getAddress?.()) return { cents: 0, sats: 0, to: about.author };   // one's own app
    }
    if (!window.bc_pay) { await _loadModule('pay-core').catch(() => {}); await _loadModule('oracle-rabin').catch(() => {}); }   // an app opened by its link is the first page
    const { sats } = await bc.pay.priceOf({ ccy: 'USD', priceMinor: cents });
    if (!(sats >= 1000 && sats <= 5000000)) throw new Error('the exchange rate looks wrong, try again later');
    return { cents, sats, to: about.author || '' };
  }
  // The link that opens the app with this NFT. The short name only when it really leads to this app.
  async function _sandboxNftLink(appId, about, txid) {
    const name = about?.dns || '';
    if (/^[a-z0-9-]{1,63}$/.test(name) && !about.dnsOk) about.dnsOk = await Promise.race([bc.dns.resolve(name).then(s => s?.status === 'ACTIVE' && s.targetType === 'app' && s.targetRef === appId, () => false), new Promise(r => setTimeout(r, 5000, false))]);
    return location.origin + (about?.dnsOk ? '/d/' + name : '/a/' + appId) + '/' + txid;
  }
  async function _sandboxNft(appId, op, data, about = {}) {
    if (op === 'fee') return _sandboxNftFee(about, false, appId).then(({ cents, sats }) => ({ cents, sats }));
    const mine = x => x && x.source === 'app:' + appId && x.meta?.action === 'nft_mint';
    if (op === 'mint') {
      if (!bc.wallet?.isConnected?.()) throw new Error('nft.mint: no wallet is connected');
      const draft = _sandboxNftDraft(appId, data), fee = await _sandboxNftFee(about, false, appId);
      if (fee.sats) { draft.sats += fee.sats; draft.label += ` · ${fee.cents}¢ to the owner of the app`; draft.meta.payTo = { address: fee.to, satoshis: fee.sats }; draft.meta.payFor = `${fee.cents}¢ to the owner of the app this was made in`; }
      const waiting = await bc.outbox.listPending(); if (waiting.reduce((n, x) => n + (x.meta?.contentHex?.length || 0), draft.meta.contentHex.length) > BC_NFT_MAX_HEX) throw new Error('nft.mint: the pictures waiting in the Outbox take too much room. Send or remove them first');
      if (waiting.filter(mine).length >= BC_NFT_MAX_WAITING) throw new Error(`nft.mint: ${BC_NFT_MAX_WAITING} pictures of this app already wait in the Outbox. Send or remove them first`);
      await bc.outbox.addDraft(draft); _updateFooter();
      return { id: draft.id };
    }
    if (op === 'status') {
      const id = String(data?.id || ''), item = await bc.outbox.get(id), done = (bc.txHistory?.list?.() || []).find(x => x.id === id && x.status === 'sent');
      const txid = mine(done) ? done.txid : mine(item) ? item.txid || null : null;
      if (txid) return { status: mine(done) ? 'sent' : item.status, txid, link: await _sandboxNftLink(appId, about, txid) };
      return mine(item) ? { status: item.status, txid: null } : null;
    }
    throw new Error('Unknown nft op: ' + op);
  }

  // ── bc.pay for apps (permission 'pay') ───────────────────────────────────
  // An app names records, never addresses: the money goes to whoever provably signed the record, and the record must sit at an address of this very
  // app. The site itself shows who gets how much and asks; then the payment waits in the Outbox, and no Policy sends it by itself (agentHold).
  const BC_PAY = { works: 24, cents: 500, total: 1000, waiting: 3 };
  let _payAsked = false;
  let _linkAsked = false;
  async function _sandboxPayDraft(appId, p) {
    const list = Array.isArray(p?.for) ? p.for : [], tag = String(p?.tag || '').slice(0, 80);
    if (!list.length || list.length > BC_PAY.works) throw new Error(`pay.request: name 1 to ${BC_PAY.works} records`);
    if (!list.every(x => /^[0-9a-f]{64}$/.test(x?.txid || '') && Number.isInteger(x.cents) && x.cents >= 1 && x.cents <= BC_PAY.cents)) throw new Error(`pay.request: every record needs a txid and whole cents, 1 to ${BC_PAY.cents}`);
    if (new Set(list.map(x => x.txid)).size !== list.length) throw new Error('pay.request: the same record twice');
    const total = list.reduce((a, x) => a + x.cents, 0); if (total > BC_PAY.total) throw new Error(`pay.request: ${BC_PAY.total / 100} dollars at most at once`);
    const anchor = await bc.util.appAnchor(appId, tag), me = bc.wallet.getAddress(), SDK = bc.util.sdk, people = new Map(); if (!anchor) throw new Error('pay.request: tag is missing');
    const lock = new SDK.P2PKH().lock(anchor).toHex();
    for (const { txid, cents } of list) {
      const hex = await bc.v2data.fetchTxHex(txid).catch(() => null); if (!hex) throw new Error('one of the records could not be read just now, try again');
      const tx = SDK.Transaction.fromHex(hex); if (tx.id('hex') !== txid) throw new Error('a provider returned another transaction, try again');
      if (!tx.outputs.some(o => o.lockingScript.toHex() === lock)) throw new Error('pay.request: a record that does not belong to this app');
      const addr = await bc.txEnvelope.provenSender(hex); if (!addr) throw new Error('nobody can be named as the author of a record, so nobody is paid for it');
      if (addr === me) throw new Error('this wallet wrote one of these records itself');
      const who = people.get(addr) || { address: addr, cents: 0, satoshis: 0, works: [] }; who.cents += cents; who.works.push(txid); people.set(addr, who);
    }
    if (!window.bc_pay) { await _loadModule('pay-core').catch(() => {}); await _loadModule('oracle-rabin').catch(() => {}); }
    const { sats } = await bc.pay.priceOf({ ccy: 'USD', priceMinor: total }), rate = sats / total;
    if (!(rate >= 100 && rate <= 1000000)) throw new Error('the exchange rate looks wrong, try again later');
    const payees = [...people.values()]; for (const w of payees) w.satoshis = Math.round(rate * w.cents);
    return {
      id: 'app_pay_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), label: `Pay ${total}¢ to ${payees.length === 1 ? 'one person' : payees.length + ' people'}`, type: 'tx', source: 'app:' + appId, step: appId + ':pay', appId, sats: 0,
      record: `APP_PAY|1|${appId}|${total}|${list.map(x => x.txid + ':' + x.cents).join(',')}`, anchors: [anchor], meta: { action: 'app_pay', agentHold: true, payees },
    };
  }
  async function _sandboxPay(appId, op, data, appName) {
    const mine = x => x && x.source === 'app:' + appId && x.meta?.action === 'app_pay';
    if (op === 'request') {
      if (!bc.wallet?.isConnected?.()) throw new Error('pay.request: no wallet is connected');
      if (_payAsked) throw new Error('pay.request: the person is already being asked');
      if ((await bc.outbox.listPending()).filter(mine).length >= BC_PAY.waiting) throw new Error(`pay.request: ${BC_PAY.waiting} payments of this app already wait in the Outbox`);
      _payAsked = true;
      try {
        const d = await _sandboxPayDraft(appId, data), sum = d.meta.payees.reduce((a, w) => a + w.satoshis, 0);
        const ok = await window.__v3._shellConfirmGeneric(`The app “${String(appName || appId).slice(0, 50)}” asks you to pay:\n\n${d.meta.payees.map(w => `${w.cents}¢  to  ${w.address}`).join('\n')}\n\nTogether ${sum.toLocaleString('en-US')} sat. Each address signed the work it is paid for. The app chose whom and how much: pay only if you agree.\n\nOK puts it into your Outbox, Send there pays.`);
        if (!ok) return null;
        await bc.outbox.addDraft(d); _updateFooter();
        return { id: d.id, sats: sum, payees: d.meta.payees };
      } finally { _payAsked = false; }
    }
    if (op === 'status') {
      const id = String(data?.id || ''), item = await bc.outbox.get(id), done = (bc.txHistory?.list?.() || []).find(x => x.id === id && x.status === 'sent');
      if (mine(done)) return { status: 'sent', txid: done.txid };
      return mine(item) ? { status: item.status, txid: item.txid || null } : null;
    }
    throw new Error('Unknown pay op: ' + op);
  }

  /* ── App registration + generic outbox bridge from iframes ────────────── */
  window.addEventListener('message', (evt) => {
    // Accept same-origin or sandboxed iframes (origin === 'null')
    const isSameOrigin = evt.origin === window.location.origin;
    const isSandboxed  = evt.origin === 'null';
    if (!isSameOrigin && !isSandboxed) return;

    const msg = evt.data;
    if (!msg) return;
    const _replyTarget = isSandboxed ? '*' : window.location.origin;

    // § 2.1 hardening: a 'null'-origin sender must be a frame WE mounted —
    // anything else ('null'-origin popups, frames spawned by other code) is
    // dropped. appId for sandboxed senders comes from the mount-time registry
    // binding, NEVER from the (self-declared, spoofable) message field — so
    // one sandboxed app can't impersonate another in registrations or draft
    // attribution. Same-origin senders are first-party code and keep the old
    // contract (msg.appId honored).
    let _frameMeta = null;
    if (isSandboxed) {
      _frameMeta = evt.source ? _sandboxFrames.get(evt.source) : null;
      if (!_frameMeta) return;
    }
    const _trustedAppId = isSandboxed ? _frameMeta.appId : (msg.appId || 'custom_app');

    // BC_APP_ERROR — crash visibility (§ 5.3). Sandboxed-only: first-party
    // code has real devtools/console paths and doesn't need this. appId comes
    // from the mount-time frame registry (spoof-proof); a background frame
    // can record its error but only the currently-mounted app paints a banner.
    // A test run from Build App (mountTestApp): what the frame reports goes to that page, and its drafts are shown there, not queued.
    if (_frameMeta?.isTest && ['BC_APP_MOUNTED', 'BC_APP_ERROR', 'BC_OUTBOX_REQUEST'].includes(msg.type)) {
      const p = msg.payload || {};
      window.dispatchEvent(new CustomEvent('bc:app:test', { detail: { appId: _frameMeta.appId,
        kind: { BC_APP_MOUNTED: 'mounted', BC_APP_ERROR: 'error', BC_OUTBOX_REQUEST: 'draft' }[msg.type],
        message: String(msg.message || '').slice(0, 300), line: Number(msg.line) || 0, label: String(p.label || msg.action || '').slice(0, 120), record: String(p.record || '').slice(0, 400) } }));
      if (msg.type === 'BC_OUTBOX_REQUEST') evt.source.postMessage({ type: 'BC_OUTBOX_ACK', action: msg.action, queued: true }, '*');
      return;
    }
    if (msg.type === 'BC_APP_MOUNTED') return;
    if (msg.type === 'BC_APP_ERROR') {
      if (!isSandboxed) return;
      const appId = _frameMeta.appId;
      _appLastError[appId] = {
        message: String(msg.message || 'unknown error').slice(0, 300),
        source: String(msg.source || '').slice(0, 160),
        line: Number(msg.line) || 0,
        ts: Date.now(),
      };
      // Cap console noise from a crash-looping app; the banner keeps updating.
      _appErrorLogCount[appId] = (_appErrorLogCount[appId] || 0) + 1;
      if (_appErrorLogCount[appId] <= 5) console.warn('[bc-app] sandboxed app error:', appId, _appLastError[appId].message);
      _showAppErrorBanner(appId);
      return;
    }

    // BC_READ_REQUEST — sandboxed-iframe read bridge (§ 2.1). method must be
    // an exact key in BC_READ_ALLOWLIST above; anything else is rejected, not
    // silently coerced or partially matched.
    if (msg.type === 'BC_READ_REQUEST') {
      const { id, method } = msg;
      const args = Array.isArray(msg.args) ? msg.args : [];
      // raw transactions never change and are kept by our proxy and by the browser, and an app may have its pictures there: they have a count of their own
      if (isSandboxed && !_takeReadToken(method === 'v2data.fetchTxHex' ? (_frameMeta.files ||= { tokens: 100, cap: 100, lastRefill: Date.now() }) : _frameMeta)) {
        evt?.source?.postMessage?.({ type: 'BC_READ_RESPONSE', id, error: 'Rate limit exceeded — too many read requests, slow down' }, _replyTarget);
        return;
      }
      const fn = BC_READ_ALLOWLIST[method];
      if (!fn) {
        evt?.source?.postMessage?.({ type: 'BC_READ_RESPONSE', id, error: `Method not allowed: ${method}` }, _replyTarget);
        return;
      }
      Promise.resolve().then(() => fn(args, _trustedAppId))
        .then((result) => { if (isSandboxed && method === 'v2data.fetchTxHex' && typeof result === 'string' && result.length >= 100000) _noteAppFile(_trustedAppId, args[0], result.length / 2); evt?.source?.postMessage?.({ type: 'BC_READ_RESPONSE', id, result }, _replyTarget); })
        .catch((e) => { evt?.source?.postMessage?.({ type: 'BC_READ_RESPONSE', id, error: e?.message || String(e) }, _replyTarget); });
      return;
    }

    // BC_STORE_REQUEST — per-app localStorage bridge (§ 1.2). Sandboxed-only
    // (same-origin senders already have real localStorage) and gated on the
    // 'store' permission the app declared in its ML manifest — an app that
    // didn't ask for persistence doesn't get it just because it found the
    // message shape.
    if (msg.type === 'BC_STORE_REQUEST') {
      const { id, op, key } = msg;
      const reply = (result, error) => evt?.source?.postMessage?.({ type: 'BC_STORE_RESPONSE', id, result, error }, _replyTarget);
      if (!isSandboxed) { reply(null, 'store bridge is sandboxed-app only'); return; }
      if (!_frameMeta.permissions.has('store')) { reply(null, "Permission not granted: 'store' (declare it in the ML manifest's permissions array)"); return; }
      if (typeof key !== 'string' || !key) { reply(null, 'store: key required'); return; }
      const appId = _frameMeta.appId;
      const storageKey = _appStoreKey(appId, key);
      try {
        if (op === 'get') { reply(localStorage.getItem(storageKey)); return; }
        if (op === 'getJSON') {
          const raw = localStorage.getItem(storageKey);
          reply(raw != null ? JSON.parse(raw) : (msg.fallback ?? null));
          return;
        }
        if (op === 'remove') { localStorage.removeItem(storageKey); reply(true); return; }
        if (op === 'set' || op === 'setJSON') {
          const value = op === 'setJSON' ? JSON.stringify(msg.value) : String(msg.value ?? '');
          const existing = localStorage.getItem(storageKey);
          const existingSize = existing != null ? storageKey.length + existing.length : 0;
          const newSize = storageKey.length + value.length;
          if (_appStoreUsageBytes(appId) - existingSize + newSize > BC_STORE_QUOTA_BYTES) {
            reply(null, `Storage quota exceeded (${BC_STORE_QUOTA_BYTES / 1024}KB max per app)`);
            return;
          }
          localStorage.setItem(storageKey, value);
          reply(true);
          return;
        }
        reply(null, 'Unknown store op: ' + op);
      } catch (e) { reply(null, e?.message || String(e)); }
      return;
    }

    if (msg.type === 'BC_NFT_REQUEST') {
      const reply = (result, error) => evt.source?.postMessage?.({ type: 'BC_NFT_RESPONSE', id: msg.id, result, error }, _replyTarget);
      if (!isSandboxed) return reply(null, 'the nft bridge is for sandboxed apps');
      if (!_frameMeta.permissions.has('nft')) return reply(null, "Permission not granted: 'nft' (declare it in the ML manifest's permissions array)");
      if (!_takeReadToken(_frameMeta)) return reply(null, 'Rate limit exceeded — too many requests, slow down');
      if (_frameMeta.isTest) { // Build App → Run: checked like the real thing, shown there, not queued
        try {
          if (msg.op === 'fee') { _sandboxNftFee(_frameMeta.about, true).then(f => reply({ cents: f.cents, sats: f.sats }), e => reply(null, e.message)); return; }
          if (msg.op !== 'mint') return reply({ status: 'test', txid: null });
          const d = _sandboxNftDraft(_frameMeta.appId, msg.data), c = _frameMeta.about.feeCents; if (c) d.label += ` · ${c}¢ to the author of the app`;
          window.dispatchEvent(new CustomEvent('bc:app:test', { detail: { appId: _frameMeta.appId, kind: 'draft', message: '', line: 0, label: d.label, record: d.meta.record } }));
          reply({ id: 'test' });
        } catch (e) { reply(null, e?.message || String(e)); }
        return;
      }
      _sandboxNft(_frameMeta.appId, msg.op, msg.data, _frameMeta.about).then(x => reply(x), e => reply(null, e?.message || String(e)));
      return;
    }

    if (msg.type === 'BC_PAY_REQUEST') {
      const reply = (result, error) => evt.source?.postMessage?.({ type: 'BC_PAY_RESPONSE', id: msg.id, result, error }, _replyTarget);
      if (!isSandboxed) return reply(null, 'the pay bridge is for sandboxed apps');
      if (!_frameMeta.permissions.has('pay')) return reply(null, "Permission not granted: 'pay' (declare it in the ML manifest's permissions array)");
      if (!_takeReadToken(_frameMeta)) return reply(null, 'Rate limit exceeded — too many requests, slow down');
      if (_frameMeta.isTest) return reply(null, 'pay works in the published app only: here there are no records of it yet');
      _sandboxPay(_frameMeta.appId, msg.op, msg.data, _frameMeta.about.name).then(x => reply(x), e => reply(null, e?.message || String(e)));
      return;
    }

    // A file for the person (permission 'save'), see _sandboxSave.
    if (msg.type === 'BC_SAVE_REQUEST') {
      const reply = (result, error) => evt.source?.postMessage?.({ type: 'BC_SAVE_RESPONSE', id: msg.id, result, error }, _replyTarget);
      if (!isSandboxed) return reply(null, 'saveFile is for sandboxed apps');
      if (!_frameMeta.permissions.has('save')) return reply(null, "Permission not granted: 'save' (declare it in the ML manifest's permissions array)");
      _sandboxSave(_frameMeta, msg.data).then(x => reply(x), e => reply(null, e?.message || String(e))); return;
    }

    // A page outside, asked for by the app right after a tap: the person sees the whole address first, and the page gets no handle to this one.
    if (msg.type === 'BC_LINK_REQUEST') {
      const reply = (result, error) => evt.source?.postMessage?.({ type: 'BC_LINK_RESPONSE', id: msg.id, result, error }, _replyTarget);
      if (!isSandboxed) return reply(null, 'openLink is for sandboxed apps');
      if (navigator.userActivation && !navigator.userActivation.isActive) return reply(null, 'openLink: only right after a tap or a key');
      let u; try { u = new URL(String(msg.url).slice(0, 2000)); } catch { return reply(null, 'openLink: this is not an address'); }
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) return reply(null, 'openLink: only http and https addresses');
      if (_linkAsked) return reply(null, 'openLink: the person is already being asked'); _linkAsked = true;
      window.__v3._shellConfirmGeneric(`The app “${String(_frameMeta.about?.name || _frameMeta.appId).slice(0, 50)}” wants to open a page in a new tab:\n\n${u.hostname}\n\n${u.href.slice(0, 300)}${u.href.length > 300 ? '…' : ''}\n\nThis page is not part of 1BitClaw. Never type the key of your wallet there.`)
        .then(ok => { if (ok) window.open(u.href, '_blank', 'noopener,noreferrer'); reply(!!ok); }, e => reply(null, e?.message || String(e))).finally(() => { _linkAsked = false; }); return;
    }

    // A voice, asked for by the open app right after a tap: the site's own window records it, see _sandboxMic.
    if (msg.type === 'BC_MIC_REQUEST') {
      const reply = (result, error) => evt.source?.postMessage?.({ type: 'BC_MIC_RESPONSE', id: msg.id, result, error }, _replyTarget);
      if (!isSandboxed) return reply(null, 'mic.record is for sandboxed apps');
      if (![...document.querySelectorAll('#v3-main iframe')].some(f => f.contentWindow === evt.source)) return reply(null, 'mic.record works for the app that is open');
      if (navigator.userActivation && !navigator.userActivation.isActive) return reply(null, 'mic.record: only right after a tap or a key');
      _sandboxMic(String(_frameMeta.about?.name || _frameMeta.appId || 'this app'), msg.title, msg.most).then(x => reply(x), e => reply(null, e?.message || String(e))); return;
    }

    // The whole screen, asked for by the app: what the button ⛶ above it does, and only for the app that is open. Getting out is always allowed.
    if (msg.type === 'BC_FULL_REQUEST') {
      const reply = (result, error) => evt.source?.postMessage?.({ type: 'BC_FULL_RESPONSE', id: msg.id, result, error }, _replyTarget), app = document.querySelector('#v3-main .v3-app');
      if (!isSandboxed || _frameMeta.isTest || ![...(app?.querySelectorAll('iframe') || [])].some(f => f.contentWindow === evt.source)) return reply(null, 'screen.full works in the published app, on its own page');
      if (msg.on && navigator.userActivation && !navigator.userActivation.isActive) return reply(null, 'screen.full: only right after a tap or a key');
      _appWindow(!!msg.on, true); return reply(!!msg.on);
    }

    // BC_WS_SUB / BC_WS_UNSUB — anchor-only realtime bridge (§ 1.5), gated on
    // the 'ws' permission. Silently no-ops (not an error reply — this is a
    // fire-and-forget channel, matching bc.ws.sub's own fire-and-forget shape
    // for first-party modules) if the permission wasn't declared, the anchor
    // isn't a valid P2PKH address, or the frame is already at its cap.
    if (msg.type === 'BC_WS_SUB' || msg.type === 'BC_WS_UNSUB') {
      if (!isSandboxed || !_frameMeta.permissions.has('ws')) return;
      const anchors = Array.isArray(msg.anchors) ? msg.anchors.filter(a => typeof a === 'string' && _BSV_ADDR_RE.test(a)) : [];
      const set = _sandboxWsAnchors.get(evt.source) || new Set();
      if (msg.type === 'BC_WS_SUB') {
        for (const addr of anchors) {
          if (set.size >= _WS_MAX_ANCHORS_PER_FRAME && !set.has(addr)) continue;
          set.add(addr);
          _ensureAnchorWatched(addr);
        }
      } else {
        for (const addr of anchors) set.delete(addr);
      }
      _sandboxWsAnchors.set(evt.source, set);
      return;
    }

    // BC_NAV_REQUEST / BC_SETPARAMS_REQUEST — navigation bridge (§ 1.6), gated
    // on the 'navigate' permission. BC_NAV_REQUEST is validated against the
    // same route allowlist real navigation uses (ROUTES/'app-' prefix) before
    // Router.navigate ever runs — an app can only send the user to another
    // real page, never to an arbitrary string. BC_SETPARAMS_REQUEST only
    // takes effect while THIS app's own route is still the active one, so a
    // background/stale frame can't rewrite the address bar out from under
    // whatever the user has actually navigated to since.
    if (msg.type === 'BC_NAV_REQUEST') {
      if (!isSandboxed || !_frameMeta.permissions.has('navigate')) return;
      const page = typeof msg.page === 'string' ? msg.page : '';
      const navParams = Array.isArray(msg.params) ? msg.params.map(String) : [];
      if (page && (ROUTES.includes(page) || page.startsWith('app-'))) Router.navigate(page, true, navParams);
      return;
    }
    if (msg.type === 'BC_SETPARAMS_REQUEST') {
      if (!isSandboxed || !_frameMeta.permissions.has('navigate')) return;
      if (Router.current === 'app-' + _frameMeta.appId) {
        Router.setParams(Array.isArray(msg.params) ? msg.params.map(String) : []);
      }
      return;
    }

    // BC_REGISTER — app announces itself (icon, actions for footer chips).
    // Keyed by the trusted appId — a sandboxed app can only ever write its
    // OWN registration slot, not overwrite another app's icon/actions.
    if (msg.type === 'BC_REGISTER') {
      const regs = State.get('appRegistrations') || {};
      regs[_trustedAppId] = { icon: msg.icon, color: msg.color, actions: msg.actions || {} };
      State.set({ appRegistrations: regs });
      _updateFooter();
      return;
    }

    // BC_OUTBOX_REQUEST — generic bridge: any app/iframe can queue a draft
    // without needing its own postMessage handler.
    // Apps that have their own handler (v3-tamagotchi, v3-pixel) will intercept
    // first and never reach here; this catches everything else.
    if (msg.type === 'BC_OUTBOX_REQUEST') {
      const action  = msg.action  || 'unknown';
      const payload = msg.payload || {};
      const appId   = _trustedAppId;
      const record  = payload.record || null;

      // Reject if no record and no known action type
      if (!record && !payload.label) {
        evt?.source?.postMessage?.({ type: 'BC_OUTBOX_ACK', action, queued: false, error: 'No record or label provided' },
          isSandboxed ? '*' : window.location.origin);
        return;
      }

      // These two decide who owns an app or a name. Under a label like "Save my score" they would give away what the person has.
      if (isSandboxed && /^\s*(ML|DN)\s*\|/i.test(String(record || ''))) {
        evt?.source?.postMessage?.({ type: 'BC_OUTBOX_ACK', action, queued: false, error: 'An app may not write ML| or DN| records' }, '*');
        return;
      }

      bc.outbox.addDraft({
        label:   payload.label || (appId + ': ' + action),
        // Always a plain record. The type chooses what the Send button does: 'payout_intent' paid any address an app named, under any label.
        type:    isSandboxed ? 'tx' : payload.type || 'tx',
        record:  record,
        anchors: payload.anchors || [],
        sats:    Number(payload.sats || 0),
        fee:     payload.fee || '',
        source:  'app:' + appId,
        step:    appId + ':' + action,
        appId:   appId,
        meta:    isSandboxed ? _sandboxDraftMeta(action, payload) : { action, ...payload },
      });

      _updateFooter();
      evt?.source?.postMessage?.({ type: 'BC_OUTBOX_ACK', action, queued: true },
        isSandboxed ? '*' : window.location.origin);
      return;
    }
  });

  /* ── Global outbox footer ─────────────────────────────────────────────── */
  let _footerExpanded = false;

  function _footerIcon(item) {
    const regs = State.get('appRegistrations') || {};
    const reg = regs[item.source?.replace('v3-','')];
    if (reg) {
      const step = item.step?.split(':')?.[1];
      return reg.actions?.[step]?.icon || reg.icon || '📤';
    }
    // built-in fallbacks
    if (item.source === 'v3-tamagotchi') {
      const step = item.step?.split(':')?.[1];
      return { mint:'✨', buy:'🥚', sell:'🏷', play:'🎮' }[step] || '🥚';
    }
    if (item.source === 'v3-pixel') {
      return item.step?.includes('paint') ? '■' : '🔑';
    }
    if (item.source === 'v3-mindmap') {
      if (item.type === 'wait') return '⏳';
      // 📡 before the record-type icon below: a free post's record IS a normal
      // record (GP|, WX|, …), so without this it would render with the icon of
      // an on-chain write it is not.
      if (item.type === 'freepost') return '📡';
      const kind = item.plannedActionKind || '';
      const step = item.step?.split(':')?.[1] || '';
      if (kind === 'mindmap_snapshot' || step === 'snapshot')   return '📸';
      if (kind === 'mindmap_private_sync' || step === 'private_board' || step === 'private_index') return '🔒';
      if (kind === 'mindmap_share')        return '🔗';
      if (kind === 'mindmap_wait')         return '⏳';
      // record type based icon
      const rec = (item.record || '').split('|')[0];
      const recIcons = { TK:'📋', TR:'📨', TC2:'✅', DR2:'⚠️', RS2:'🔧', AP2:'💰', AA2:'🤝',
                         GP:'📍', BT:'💬', AM2:'🤖', AA:'🤖', EK_GRANT:'🔓', EK_REVOKE:'🚫',
                         MM:'🗺', EK:'🔒', APP_INIT:'📦', APP_INVITE:'📦', APP_INVITE_ACCEPT:'📦' };
      return recIcons[rec] || '🗺';
    }
    return '📤';
  }

  function _footerRowMeta(item) {
    const meta = item.meta || {};
    const parts = [];
    if (item.sats) parts.push(item.sats + ' sats');
    if (meta.hoursLeft) parts.push('⏱ ' + meta.hoursLeft + 'h');
    if (meta.plotId) parts.push('plot ' + meta.plotId);
    if (meta.pixelCount) parts.push(meta.pixelCount + 'px');
    if (meta.durationBlocks) parts.push(meta.durationBlocks + ' blocks');
    return parts.join(' · ');
  }

  function _footerAppLabel(source) {
    const map = {
      'v3-tamagotchi': '🥚 Tamagotchi',
      'v3-pixel':      '🎨 Pixel',
      'v3-run-agent':  '🤖 Agent',
      'v3-build-app':  '🏗 Build',
      'v3-inbox':      '📥 Inbox',
      'v3-policy':     '🛡 Policy',
      'v3-mindmap':    '🗺 MindMap',
    };
    return map[source] || source || '📤 Other';
  }

  const _STATUS_COLOR = {
    needs_approval: 'var(--c-accent)', approved: '#3b82f6', auto_eligible: '#a855f7',
    broadcasting: '#eab308', sent: 'var(--c-green)', failed: 'var(--c-red)',
    blocked: '#64748b', draft: 'var(--c-text3)', wait: '#3b82f6', wait_done: 'var(--c-green)',
  };
  const _STATUS_LABEL = {
    needs_approval: 'Needs Approval', approved: 'Approved', auto_eligible: 'Auto',
    broadcasting: 'Broadcasting…', sent: '✅ Sent', failed: '❌ Failed',
    blocked: '⏸ Blocked', draft: 'Draft', wait: '⏳ Waiting', wait_done: '✅ Done',
  };

  function _ftCardStatusStyle(status) {
    const c = _STATUS_COLOR[status] || 'var(--c-text3)';
    return `color:${c};border-color:${c}`;
  }

  function _ftEsc(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // Human-readable label for the first pipe-field of an OP_RETURN record
  const _REC_TYPE_LABELS = {
    TK:'Task', TR:'Bid/Response', TC2:'Task Decision', DR2:'Dispute', RS2:'Resolution', AP2:'Payout Proof',
    AA2:'Agent Approval', AM2:'Agent Message', GP:'Geo Post', BT:'Message', PF:'Profile',
    EK_GRANT:'Access Grant', EK_REVOKE:'Access Revoke', MM:'MindMap Board', EK:'Encrypted Data',
    CD:'Code Deploy', ML:'Manifest', APP_INIT:'App Init', APP_INVITE:'App Invite', APP_INVITE_ACCEPT:'App Accept',
    HOST_REG:'Host Register', HOST_STOP:'Host Stop',
    // Tamagotchi
    TG_MINT:'🥚 Mint', TG_BUY:'🛒 Buy', TG_SELL:'🏷 Sell', TG_PLAY:'🎮 Play',
    TG_FEED:'🍖 Feed', TG_CLEAN:'🛁 Clean', TG_SLEEP:'💤 Sleep', TG_WAKE:'☀️ Wake',
    TG_EVOLVE:'✨ Evolve', TG_REVIVE:'💊 Revive', TG_TRANSFER:'📦 Transfer',
    TGZK_MINT_QUOTE:'🥚 Mint Quote', TGZK_MINTED:'✨ Minted',
    // PixelPlot
    PIXEL_CLAIM:'🔑 Claim', PIXEL_PAINT:'🎨 Paint', PIXEL_TRANSFER:'📦 Transfer',
  };

  function _ftRecordTypeLabel(item) {
    if (item.type === 'wait') return 'Wait Step';
    // Says what it costs and what it gives up, because the record text alone
    // is indistinguishable from the paid version of the same post.
    if (item.type === 'freepost') return 'Free Post (ephemeral, off-chain)';
    if (item.type === 'payout_intent') return 'Payout Intent';
    if (!item.record) return null;
    const t = item.record.split('|')[0];
    return _REC_TYPE_LABELS[t] || t || null;
  }

  // For known record types, the index of the most descriptive field (the one a
  // person would want to read at a glance). Used before the generic scan below.
  const _REC_LABEL_FIELD = {
    GP: 6, TK: 3, PF: 3, AG: 3, BT: 2, MM: 1, CD: 1, HOST_REG: 1, DN: 2,
  };
  function _ftFieldUsable(p) {
    if (!p || p.length < 2 || p.length > 60) return false;
    if (!/[a-zA-Z]/.test(p)) return false;                  // must contain letters
    if (/^[0-9a-fA-F]{16,}$/.test(p)) return false;         // hex id / hash
    if (/^(ENC\d|GZB64\b)/.test(p)) return false;           // encrypted / gzipped marker
    if (/^[A-Za-z0-9+/]{40,}={0,2}$/.test(p)) return false; // long base64 blob
    if (/[{}();]|=>|function\b/.test(p)) return false;      // looks like code
    if (/^1[a-km-zA-HJ-NP-Z1-9]{25,33}$/.test(p)) return false; // BSV address
    return true;
  }
  // Pull a human-readable snippet out of a pipe-delimited OP_RETURN record
  // (e.g. a GP title, a profile name, a DNS name) so drawer cards show meaning
  // without being expanded. Tries the type-specific field first, then a scan.
  function _ftRecordSnippet(record) {
    const parts = String(record || '').split('|');
    if (parts.length < 2) return '';
    const trunc = p => (p.length > 46 ? p.slice(0, 46) + '…' : p);
    // 1. Type-specific descriptive field (trusted — single words are fine here)
    const idx = _REC_LABEL_FIELD[parts[0]];
    if (idx != null && _ftFieldUsable(parts[idx])) return trunc(parts[idx]);
    // 2. Generic scan: only accept a phrase (has a space) so we never surface a
    //    bare id/hash. No phrase → '' → _ftDisplayLabel uses the type label.
    const pick = parts.slice(1).filter(_ftFieldUsable).find(p => /\s/.test(p));
    return pick ? trunc(pick) : '';
  }

  // Generic/placeholder labels that carry no real info — treat them like a missing
  // label so we derive something meaningful from the record instead. ('Draft' is
  // the default bc.outbox.addDraft assigns to every label-less draft.)
  const _GENERIC_LABELS = new Set(['', '—', 'Draft', 'Draft created']);
  // Title shown in a drawer card head. Falls back from explicit label → step →
  // a record snippet → the record-type label → a short txid, so it is never blank.
  function _ftDisplayLabel(item) {
    if (item.label && !_GENERIC_LABELS.has(item.label)) return item.label;
    const snip = item.record ? _ftRecordSnippet(item.record) : '';
    if (snip) return snip;
    const rt = _ftRecordTypeLabel(item);
    if (rt) return rt;
    if (item.step) return item.step;
    if (item.txid) return 'TX ' + item.txid.slice(0, 12) + '…';
    return item.label || '—';
  }

  function _ftRenderCard(item) {
    const id   = _ftEsc(item.id);
    const icon = _footerIcon(item);
    const statusLabel = _STATUS_LABEL[item.status] || item.status || '—';
    const statusStyle = _ftCardStatusStyle(item.status);
    const isSent    = item.status === 'sent';
    const isFailed  = item.status === 'failed';
    const isWait    = item.type === 'wait';
    const isBlocked = item.status === 'blocked';
    const canBroadcast = ['needs_approval','approved','auto_eligible'].includes(item.status) && !isWait;
    const canApprove   = false; // removed — broadcast directly from needs_approval

    // Record type human-readable label
    const recTypeLabel = _ftRecordTypeLabel(item);
    const displayLabel = _ftDisplayLabel(item);
    // Show the type badge unless the title already equals it (avoid duplication)
    const recTypeBadge = recTypeLabel && displayLabel !== recTypeLabel
      ? `<span style="font-size:9px;padding:1px 5px;border-radius:8px;background:rgba(139,92,246,.15);color:#a78bfa;border:1px solid rgba(139,92,246,.3);margin-left:4px;flex-shrink:0">${_ftEsc(recTypeLabel)}</span>`
      : '';

    // Sequence info badge
    const seqBadge = (item.seqTotal > 1)
      ? `<span style="font-size:9px;padding:1px 5px;border-radius:8px;background:rgba(59,130,246,.12);color:#60a5fa;border:1px solid rgba(59,130,246,.25);margin-left:4px;flex-shrink:0">step ${_escHtml(item.seqStep||'?')}/${_escHtml(item.seqTotal)}</span>`
      : '';

    // Wait condition info
    const waitCond = item.waitCondition || item.meta?.waitCondition;
    const waitHtml = isWait && waitCond
      ? `<div style="background:rgba(59,130,246,.06);border:1px solid rgba(59,130,246,.18);border-radius:5px;padding:5px 8px;margin:4px 0;font-size:10px;color:#93c5fd">
           ⏳ Waiting for <b>${_ftEsc(waitCond.recordType||'event')}</b>${waitCond.description ? ': ' + _ftEsc(waitCond.description.slice(0,50)) : ''}
           ${waitCond.address ? `<div style="font-family:monospace;font-size:9px;color:var(--c-text3);margin-top:2px">${_ftEsc(waitCond.address.slice(0,28))}…</div>` : ''}
         </div>`
      : '';

    // Record preview
    const recPreview = item.record
      ? `<div class="v3-ftc-row"><span class="v3-ftc-key">Record</span><div class="v3-ftc-record">${_ftEsc(item.record)}</div></div>`
      : '';

    // Anchors
    const anchorsHtml = (item.anchors || []).length
      ? `<div class="v3-ftc-row"><span class="v3-ftc-key">Anchors</span><div class="v3-ftc-anchors">${
          (item.anchors || []).map(a => `<span class="v3-ftc-anchor">${_ftEsc(a)}</span>`).join('')
        }</div></div>`
      : '';

    const satsHtml = item.sats
      ? `<div class="v3-ftc-row"><span class="v3-ftc-key">Sats</span><span class="v3-ftc-val">${item.sats.toLocaleString()} sats</span></div>`
      : '';

    const feeHtml = !isWait && item.fee
      ? `<div class="v3-ftc-row"><span class="v3-ftc-key">Fee</span><span class="v3-ftc-val">${_ftEsc(item.fee)}</span></div>`
      : '';

    const sourceHtml = item.source
      ? `<div class="v3-ftc-row"><span class="v3-ftc-key">Source</span><span class="v3-ftc-val">${_ftEsc(item.source)}</span></div>`
      : '';

    const txidHtml = item.txid && !item.txid.startsWith('wait_done')
      ? `<div class="v3-ftc-row"><span class="v3-ftc-key">TXID</span><a class="v3-ftc-txid" href="https://whatsonchain.com/tx/${_ftEsc(item.txid)}" target="_blank" rel="noopener">${_ftEsc(item.txid)}</a></div>`
      : '';

    const errHtml = item.error
      ? `<div class="v3-ftc-row"><span class="v3-ftc-key">Error</span><span class="v3-ftc-err">${_ftEsc(item.error)}</span></div>`
      : '';

    // MindMap-specific: navigate to board and select it
    const boardId = item.meta?.boardId;
    const mmNavBtn = (item.source === 'v3-mindmap' && boardId)
      ? `<button class="v3-ftc-btn" style="background:rgba(247,147,26,.15);border:1px solid rgba(247,147,26,.3);color:var(--c-accent)" onclick="event.stopPropagation();__v3._openMindmapBoard(${jsq(boardId)})">🗺 Open Board</button>`
      : '';

    const actionBtns = [
      isWait    ? `<button class="v3-ftc-btn approve" onclick="event.stopPropagation();__v3.checkWaitCondition('${id}')">🔍 Check Chain</button>` : '',
      isWait    ? `<button class="v3-ftc-btn approve" onclick="event.stopPropagation();__v3.markWaitDone('${id}')">✅ Done</button>` : '',
      isBlocked ? `<span style="font-size:11px;color:var(--c-text3);padding:5px 0">⏸ Waiting for previous step</span>` : '',
      canBroadcast ? `<button class="v3-ftc-btn broadcast" onclick="event.stopPropagation();__v3.footerBroadcast('${id}')">📤 Broadcast</button>` : '',
      canApprove   ? `<button class="v3-ftc-btn approve"   onclick="event.stopPropagation();__v3.approveFooterItem('${id}')">✓ Approve</button>` : '',
      isFailed     ? `<button class="v3-ftc-btn broadcast" onclick="event.stopPropagation();__v3.footerBroadcast('${id}')">🔁 Retry</button>` : '',
      mmNavBtn,
      `<button class="v3-ftc-btn remove" onclick="event.stopPropagation();__v3.dismissFooterItem('${id}')">✕ Remove</button>`,
    ].filter(Boolean).join('');

    // Expand/collapse per-card body (stored in _ftExpanded)
    const bodyOpen = _ftExpanded[item.id];
    const bodyStyle = bodyOpen ? '' : 'display:none';
    const chevron   = bodyOpen ? '▾' : '▸';

    const metaLabel = _footerRowMeta(item);
    return `<div class="v3-ftc status-${_ftEsc(item.status)}${isWait?' status-wait':''}" id="v3ftc-${id}">
      <div class="v3-ftc-head" onclick="__v3.footerToggleCard('${id}')">
        <span class="v3-ftc-ico">${icon}</span>
        <span class="v3-ftc-label">${_ftEsc(displayLabel)}</span>
        ${recTypeBadge}${seqBadge}
        <span class="v3-ftc-meta" style="margin-left:4px">${metaLabel ? _ftEsc(metaLabel) + ' · ' : ''}${_ftEsc(_footerAppLabel(item.source||'').replace(/^[^\s]+\s/,''))}</span>
        <span class="v3-ftc-status" style="${statusStyle}">${statusLabel}</span>
        <span style="color:var(--c-text3);font-size:12px;margin-left:6px">${chevron}</span>
      </div>
      <div class="v3-ftc-body" style="${bodyStyle}">
        ${waitHtml}${recPreview}${anchorsHtml}${satsHtml}${feeHtml}${sourceHtml}${txidHtml}${errHtml}
        <div class="v3-ftc-actions">${actionBtns}</div>
      </div>
    </div>`;
  }

  const _ftExpanded = {};
  let _ftTab = 'pending'; // 'pending' | 'sent' | 'failed' | 'all'
  let _broadcastAllRunning = false;

  /* ── Floating outbox FAB (mobile) ──────────────────────────────────────────
     One widget in the shell covers all modules: a draggable semi-transparent
     icon with a pending badge and an "unread" state; tap → popup. */
  const _FAB_POS_KEY = 'bc_v3_fab_pos';
  const _FAB_SEEN_KEY = 'bc_v3_fab_seen_at';
  let _fabSeenAt = Number(localStorage.getItem(_FAB_SEEN_KEY) || 0);
  let _fabDragMoved = false;

  function _fabIsMobile() { return window.matchMedia('(max-width:599px)').matches; }

    /* How much of the bottom the MCP dock owns right now (liquid_fast.html
     publishes it; 0 when the dock is not mounted). The FAB clamp already
     refuses to go under the header — the dock is the same kind of boundary at
     the other end, and without this the button can be parked where it
     permanently sits on the Copilot's controls (2026-09-03, same audit as the
     .v3-details overlap). */
  function _dockH() {
    try {
      const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bc-dock-h'));
      return Number.isFinite(v) && v > 0 ? v : 0;
    } catch { return 0; }
  }

  function _fabRestorePos(fab) {
    let pos = null;
    try { pos = JSON.parse(localStorage.getItem(_FAB_POS_KEY) || 'null'); } catch {}
    const m = 8, w = 48, h = 48;
    const maxX = window.innerWidth - w - m, maxY = window.innerHeight - h - m - _dockH();
    let x = pos ? pos.x : maxX;                       // default — right edge
    let y = pos ? pos.y : Math.round(window.innerHeight * 0.62);
    x = Math.max(m, Math.min(maxX, x));
    y = Math.max(56, Math.min(maxY, y));              // below the header
    fab.style.left = x + 'px';
    fab.style.top  = y + 'px';
    fab.style.right = 'auto';
  }

  function _fabInit() {
    const fab = document.getElementById('v3-fab');
    if (!fab) return;
    _fabRestorePos(fab);

    // Drag (touch + pointer). Tap without movement → popup.
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    const start = (px, py) => {
      dragging = true; _fabDragMoved = false;
      sx = px; sy = py;
      const r = fab.getBoundingClientRect();
      ox = r.left; oy = r.top;
      fab.classList.add('dragging');
    };
    const move = (px, py) => {
      if (!dragging) return;
      const dx = px - sx, dy = py - sy;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) _fabDragMoved = true;
      const m = 8, w = 48, h = 48;
      let nx = Math.max(m, Math.min(window.innerWidth - w - m, ox + dx));
      let ny = Math.max(56, Math.min(window.innerHeight - h - m - _dockH(), oy + dy));
      fab.style.left = nx + 'px'; fab.style.top = ny + 'px'; fab.style.right = 'auto';
    };
    const end = () => {
      if (!dragging) return;
      dragging = false; fab.classList.remove('dragging');
      const r = fab.getBoundingClientRect();
      try { localStorage.setItem(_FAB_POS_KEY, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) })); } catch {}
      if (!_fabDragMoved) _fabOpenPopup();
    };

    fab.addEventListener('touchstart', e => { const t = e.touches[0]; start(t.clientX, t.clientY); }, { passive: true });
    fab.addEventListener('touchmove',  e => { const t = e.touches[0]; move(t.clientX, t.clientY); e.preventDefault(); }, { passive: false });
    fab.addEventListener('touchend',   () => end());
    fab.addEventListener('mousedown',  e => { start(e.clientX, e.clientY); });
    document.addEventListener('mousemove', e => move(e.clientX, e.clientY));
    document.addEventListener('mouseup',   () => end());

    _fabUpdate();
  }

  async function _fabUpdate() {
    const fab = document.getElementById('v3-fab');
    if (!fab) return;
    const page = Router.current;
    // Show on mobile when there's pending items and we're not on the Outbox page itself
    let pending = [];
    try { pending = (await bc.outbox.listPending()).filter(x => x.type !== 'system_log'); } catch {}
    const count = pending.length;
    const show = _fabIsMobile() && count > 0 && page !== 'outbox';
    fab.style.display = show ? 'flex' : 'none';
    if (!show) { _fabClosePopupEl(); return; }
    const badge = document.getElementById('v3-fab-badge');
    if (badge) badge.textContent = count > 99 ? '99+' : String(count);
    const unread = pending.some(x => (x.createdAt || 0) > _fabSeenAt);
    fab.classList.toggle('unread', unread);
    // If the popup is open — refresh its content
    if (document.getElementById('v3-fab-pop')?.style.display === 'block') _fabRenderPopup(pending);
  }

  function _fabMarkSeen() {
    _fabSeenAt = Date.now();
    try { localStorage.setItem(_FAB_SEEN_KEY, String(_fabSeenAt)); } catch {}
    document.getElementById('v3-fab')?.classList.remove('unread');
  }

  // ── QR Code renderer (pure canvas, no external libs) ──────────────────────
  // Renders a scannable QR for a BSV address using a dynamic <script> injection
  // of qrcode-generator (MIT, ~7KB minified) loaded lazily from jsDelivr CDN.
  // Fallback: displays address as large readable text if CDN unavailable.
  function _renderQRCanvas(text, container) {
    const size = 220;
    const doRender = () => {
      try {
        // qrcode-generator API. Type number 0 = auto-size.
        //
        // It used to be pinned at 4, which holds 62 bytes at error level M —
        // enough for a bare 34-character address and NOT enough for a BIP-21
        // payment URI (`bitcoin:<addr>?amount=…&label=…` runs ~80). qr.make()
        // throws on overflow, so the caller silently got the text fallback
        // instead of a scannable code — which is what an invoice's QR needs to
        // be, since the amount is the whole point of putting it there.
        const qr = window.qrcode(0, 'M');
        qr.addData(text);
        qr.make();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        const cells = qr.getModuleCount();
        const cell = Math.floor(size / cells);
        const off = Math.floor((size - cells * cell) / 2);
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, size, size);
        ctx.fillStyle = '#000000';
        for (let r = 0; r < cells; r++) {
          for (let c = 0; c < cells; c++) {
            if (qr.isDark(r, c)) ctx.fillRect(off + c * cell, off + r * cell, cell, cell);
          }
        }
        canvas.style.cssText = 'border-radius:6px;display:block';
        container.innerHTML = '';
        container.appendChild(canvas);
      } catch (e) {
        // Fallback: text-based display
        container.innerHTML = `<div style="padding:12px;text-align:center;font-size:9px;font-family:monospace;color:#333;word-break:break-all;line-height:1.4">${_escHtml(text)}</div>`;
      }
    };
    if (window.qrcode) { doRender(); return; }
    // Lazy-load qrcode-generator from CDN
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
    s.onload = doRender;
    s.onerror = () => {
      container.innerHTML = `<div style="padding:16px;text-align:center;font-size:10px;font-family:monospace;color:#333;word-break:break-all">${_escHtml(text)}</div>`;
    };
    document.head.appendChild(s);
  }
  // Фаза B1 (product-improvement-master-plan.md): exposed so any lazy-loaded
  // module (mindmap.js Run panel, wf-invite.js) can render a QR without
  // duplicating the CDN-load/fallback dance — one implementation, one CDN hit.
  window.__v3_renderQR = _renderQRCanvas;

  function _fabRenderPopup(pending) {
    const list = document.getElementById('v3-fab-pop-list');
    const title = document.getElementById('v3-fab-pop-title');
    const sendBtn = document.getElementById('v3-fab-pop-send');
    if (title) title.textContent = `Outbox · ${pending.length} pending`;
    if (sendBtn) { if (_broadcastAllRunning) sendBtn.setAttribute('disabled',''); else sendBtn.removeAttribute('disabled'); }
    if (!list) return;
    if (!pending.length) { list.innerHTML = `<div class="v3-fab-pop-empty">Nothing pending 🎉</div>`; return; }
    const color = { needs_approval:'#f7931a', approved:'#3b82f6', auto_eligible:'#a855f7', blocked:'#8b949e', broadcasting:'#eab308', failed:'#f85149' };
    list.innerHTML = pending.slice(0, 8).map(x => `
      <div class="v3-fab-pop-row">
        <span class="st" style="background:${color[x.status] || '#8b949e'}"></span>
        <span class="lb">${_escHtml(x.label || x.step || x.id)}</span>
        <span class="src">${_escHtml((x.source || '').replace('v3-', ''))}</span>
      </div>`).join('') + (pending.length > 8 ? `<div class="v3-fab-pop-empty">+${pending.length - 8} more…</div>` : '');
  }

  function _fabPositionPopup() {
    const fab = document.getElementById('v3-fab');
    const pop = document.getElementById('v3-fab-pop');
    if (!fab || !pop) return;
    const r = fab.getBoundingClientRect();
    pop.style.display = 'block';
    const pw = pop.offsetWidth, ph = pop.offsetHeight, m = 8;
    let left = Math.min(r.left, window.innerWidth - pw - m);
    left = Math.max(m, left);
    let top = r.top - ph - 10;                          // above the icon
    // …otherwise below it, but never under the MCP dock: the popup lists
    // pending drafts and its own actions, so landing it behind the dock is the
    // same defect as the FAB itself.
    if (top < 56) top = Math.min(r.bottom + 10, window.innerHeight - ph - m - _dockH());
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }

  async function _fabOpenPopup() {
    let pending = [];
    try { pending = (await bc.outbox.listPending()).filter(x => x.type !== 'system_log'); } catch {}
    _fabRenderPopup(pending);
    _fabPositionPopup();
    _fabMarkSeen();
    // Close on click outside the popup
    setTimeout(() => {
      const onDoc = ev => {
        if (ev.target.closest('#v3-fab-pop') || ev.target.closest('#v3-fab')) return;
        _fabClosePopupEl();
        document.removeEventListener('mousedown', onDoc);
        document.removeEventListener('touchstart', onDoc);
      };
      document.addEventListener('mousedown', onDoc);
      document.addEventListener('touchstart', onDoc);
    }, 0);
  }

  function _fabClosePopupEl() {
    const pop = document.getElementById('v3-fab-pop');
    if (pop) pop.style.display = 'none';
  }

  // Under an app: what it put into the Outbox and is not sent yet. Without it a person has to leave the app to press Send. The button belongs to the
  // site, the app cannot reach it, and it wakes up only after half a second: an app that changes the text under a finger gains nothing.
  // Money (payments, NFTs) is sent from the Outbox only, where everything about it is shown.
  let _appDraftSeen = '';
  async function _appDrafts() {
    const bar = document.getElementById('v3-app-drafts'); if (!bar) return;
    const src = 'app:' + bar.dataset.app, list = (await bc.outbox.list().catch(() => [])).filter(x => x.source === src && ['needs_approval', 'approved', 'auto_eligible', 'broadcasting', 'failed'].includes(x.status));
    if (!bar.isConnected) return; const d = list[0], seen = d ? [d.id, d.status, list.length].join() : ''; if (seen === _appDraftSeen && bar.hidden === !d && bar.firstChild) return; _appDraftSeen = seen; bar.hidden = !d; if (!d) { bar.innerHTML = ''; return; }
    const plain = d.type === 'tx' && !d.plannedActionKind && !d.meta?.agentHold && !d.meta?.payees && !(Number(d.sats) > 1000), busy = d.status === 'broadcasting', why = d.status === 'failed' ? String(d.lastError || d.error || 'the network did not take it') : '';
    bar.innerHTML = `<span class="v3-ad-t"><b>${_escHtml(String(d.label || 'A record').slice(0, 90))}</b><small id="v3-draft-status-${_escHtml(d.id)}">${why ? 'Not sent: ' + _escHtml(why.slice(0, 120)) : (plain ? 'Waits for you. On the chain it cannot be deleted' : 'It spends money: look at it in the Outbox') + (list.length > 1 ? `, and ${list.length - 1} more` : '')}</small></span><button data-out>Outbox</button>${plain ? `<button data-send disabled>${busy ? 'Sending…' : why ? 'Try again' : 'Send'}</button>` : ''}`;
    bar.querySelector('[data-out]').onclick = () => window.__v3.nav('outbox'); const b = bar.querySelector('[data-send]'); if (!b || busy) return; setTimeout(() => { b.disabled = false; }, 500);
    b.onclick = async e => { if (!e.isTrusted) return; b.disabled = true; b.textContent = 'Sending…'; await window.__v3.broadcastDraft(d.id).catch(() => {}); const now = await bc.outbox.get(d.id).catch(() => null); if (now && now.status === d.status && b.isConnected) { b.disabled = false; b.textContent = 'Try again'; } else _appDrafts(); };
  }
  window.addEventListener('bc:outbox:updated', () => _appDrafts());

  async function _updateFooter() {
    _appDrafts();
    const footer = document.getElementById('v3-footer');
    const label  = document.getElementById('v3-ft-label');
    const chips  = document.getElementById('v3-ft-chips');
    const tray   = document.getElementById('v3-ft-tray');
    const tabBar = document.getElementById('v3-ft-tabs');
    if (!footer) return;

    // Outbox queue items (active drafts)
    const outboxAll = (await bc.outbox.list().catch(() => [])).filter(x => x.type !== 'system_log');
    const outboxActive = outboxAll.filter(x => x.status !== 'rejected');

    // TX history (completed broadcasts)
    const history = bc.txHistory?.list() || [];

    // Merge: outbox items tagged pending/broadcasting/approved + history items tagged sent/failed
    const pending = outboxActive.filter(x => !['sent','failed'].includes(x.status));
    const sentFromHistory   = history.filter(x => x.status === 'sent');
    const failedFromHistory = history.filter(x => x.status === 'failed');

    const counts = {
      pending: pending.length,
      sent:    sentFromHistory.length,
      failed:  failedFromHistory.length,
      all:     pending.length + history.length,
    };

    // Nothing to show at all
    if (!pending.length && !history.length) {
      footer.classList.remove('has-items', 'expanded');
      _footerExpanded = false;
      if (tray)   tray.innerHTML = '';
      if (tabBar) tabBar.style.display = 'none';
      const chevron = document.getElementById('v3-ft-chevron');
      if (chevron) chevron.style.transform = '';
      return;
    }

    footer.classList.add('has-items');
    if (_footerExpanded) footer.classList.add('expanded');
    else footer.classList.remove('expanded');

    // Summary bar label
    const labelText = pending.length
      ? `📤 ${pending.length} pending`
      : failedFromHistory.length
        ? `❌ ${failedFromHistory.length} failed`
        : `✅ ${sentFromHistory.length} sent`;
    if (label && !_broadcastAllRunning) label.textContent = labelText;

    // Send-all / Approve-all only when there's something to send
    const bcastBtn   = document.getElementById('v3-ft-bcast-all');
    const approveBtn = document.querySelector('#v3-ft-bar .v3-ft-btn.approve');
    if (bcastBtn)   bcastBtn.style.display   = pending.length ? '' : 'none';
    if (approveBtn) approveBtn.style.display = pending.some(x => x.status === 'needs_approval') ? '' : 'none';

    // Per-app chips (only for pending items)
    const bySource = {};
    pending.forEach(x => { bySource[x.source || 'other'] = (bySource[x.source || 'other'] || 0) + 1; });
    if (chips) chips.innerHTML = Object.entries(bySource).map(([src, cnt]) =>
      `<span class="v3-ft-chip">${_footerAppLabel(src)} ×${cnt}</span>`
    ).join('');

    // Tab counts
    ['pending','sent','failed','all'].forEach(t => {
      const cnt = document.getElementById(`v3-fttab-cnt-${t}`);
      if (cnt) cnt.textContent = counts[t];
      const btn = document.getElementById(`v3-fttab-${t}`);
      if (btn) btn.classList.toggle('on', _ftTab === t);
    });

    // Show tab bar only when expanded
    if (tabBar) tabBar.style.display = _footerExpanded ? '' : 'none';

    if (!_footerExpanded) { if (tray) tray.innerHTML = ''; }
    else {
      // Items to show based on active tab
      let items = [];
      if (_ftTab === 'pending') items = pending;
      else if (_ftTab === 'sent')    items = sentFromHistory;
      else if (_ftTab === 'failed')  items = failedFromHistory;
      else items = [...pending, ...history]; // 'all': queue first, then full history

      if (tray) {
        tray.innerHTML = items.length
          ? items.map(item => _ftRenderCard(item)).join('')
          : `<div style="text-align:center;color:var(--c-text3);font-size:12px;padding:24px">No ${_ftTab} transactions</div>`;
      }
    }

    const chevron = document.getElementById('v3-ft-chevron');
    if (chevron) chevron.style.transform = _footerExpanded ? 'rotate(180deg)' : '';
  }

  // ── Drag-to-resize for outbox drawer ───────────────────────────────────
  (function _initDrawerDrag() {
    let _dragging = false;
    let _startY   = 0;
    let _startH   = 0;
    const MIN_H = 48;
    const MAX_H = () => Math.round(window.innerHeight * 0.75);

    function _getHandle() { return document.getElementById('v3-ft-handle'); }
    function _getFooter() { return document.getElementById('v3-footer'); }

    function _setHeight(px) {
      const h = Math.min(Math.max(px, MIN_H), MAX_H());
      const footer = _getFooter();
      if (!footer) return;
      footer.style.setProperty('--drawer-h', h + 'px');
      if (h > MIN_H) {
        footer.classList.add('has-items', 'expanded');
        _footerExpanded = true;
      } else {
        footer.classList.remove('expanded');
        _footerExpanded = false;
      }
    }

    function onMouseMove(e) {
      if (!_dragging) return;
      const dy = _startY - (e.clientY || e.touches?.[0]?.clientY || _startY);
      _setHeight(_startH + dy);
      _updateFooter();
    }

    function onMouseUp() {
      if (!_dragging) return;
      _dragging = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup',   onMouseUp);
      document.removeEventListener('touchmove', onMouseMove);
      document.removeEventListener('touchend',  onMouseUp);
    }

    window.addEventListener('DOMContentLoaded', () => {
      const handle = _getHandle();
      if (!handle) return;
      handle.addEventListener('mousedown', (e) => {
        const footer = _getFooter();
        if (!footer) return;
        e.preventDefault();
        _dragging = true;
        _startY = e.clientY;
        _startH = footer.offsetHeight;
        document.body.style.cursor = 'ns-resize';
        document.body.style.userSelect = 'none';
        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup',   onMouseUp);
      });
      handle.addEventListener('touchstart', (e) => {
        const footer = _getFooter();
        if (!footer) return;
        _dragging = true;
        _startY = e.touches[0].clientY;
        _startH = footer.offsetHeight;
        document.addEventListener('touchmove', onMouseMove, { passive: false });
        document.addEventListener('touchend',  onMouseUp);
      });
    });
  })();

  // Expose footer controls on __v3
  Object.assign(window.__v3, {
    toggleFooter() {
      const footer = document.getElementById('v3-footer');
      _footerExpanded = !_footerExpanded;
      if (_footerExpanded && footer) {
        // Restore last height or default 340px
        const h = parseInt(getComputedStyle(footer).getPropertyValue('--drawer-h')) || 340;
        footer.style.setProperty('--drawer-h', Math.max(h, 200) + 'px');
      }
      _updateFooter();
    },
    // Sequentially broadcast every pending draft. (The old approveAllFooter()
    // was dead code — nothing in the UI referenced it after the approval step
    // was removed from the outbox.)
    // Queue: strictly in order within a sequence/bundle (the next step gets
    // unblocked by the previous one's markSent); solo drafts are independent,
    // but we still send them one at a time to avoid UTXO mempool conflicts.
    async broadcastAllFooter() {
      if (!bc.wallet.isConnected()) { _showCapabilityBanner('Connect wallet first.', 'warn'); this.nav('wallet'); return; }
      if (_broadcastAllRunning) return;
      _broadcastAllRunning = true;
      const label = document.getElementById('v3-ft-label');
      const btn   = document.getElementById('v3-ft-bcast-all');
      const setLbl = t => { if (label) label.textContent = t; };
      if (btn) btn.setAttribute('disabled', '');
      const done = new Set();   // processed (sent or failed) — no repeats within this pass
      let sent = 0, failed = 0, guard = 0;
      try {
        while (guard++ < 200) {
          const all = (await bc.outbox.list().catch(() => [])).filter(x => x.type !== 'system_log');
          // Auto-approve everything waiting for approval (leave blocked sequence steps alone — they'll become needs_approval on their own)
          for (const x of all.filter(x => x.status === 'needs_approval' && !done.has(x.id))) {
            await bc.outbox.approve(x.id).catch(() => {});
          }
          const items = (await bc.outbox.list().catch(() => [])).filter(x => x.type !== 'system_log');
          const ready = items.filter(x =>
            !done.has(x.id) && x.type !== 'wait' &&
            ['approved', 'auto_eligible'].includes(x.status)
          );
          if (!ready.length) break;
          // Order: first by group (seqId/bundleId), then by step, then by creation time
          ready.sort((a, b) =>
            String(a.seqId || a.bundleId || '').localeCompare(String(b.seqId || b.bundleId || '')) ||
            ((a.seqStep || 0) - (b.seqStep || 0)) ||
            ((a.createdAt || 0) - (b.createdAt || 0))
          );
          const next = ready[0];
          setLbl(`📤 Sending ${sent + failed + 1}… (${ready.length} left)`);
          let res;
          try { res = await this.broadcastDraft(next.id); } catch (_) { res = null; }
          done.add(next.id);
          // Re-read the status: sent → success, otherwise count this pass as a failure
          const after = await bc.outbox.get(next.id).catch(() => null);
          if (res?.txid || after?.status === 'sent') sent++; else failed++;
          // Pause so WOC sees the spent UTXO before the next TX (fewer mempool conflicts)
          await new Promise(r => setTimeout(r, 700));
        }
        setLbl(failed ? `✅ ${sent} sent · ⚠ ${failed} failed` : `✅ ${sent} sent`);
        if (failed) _showCapabilityBanner(`${failed} draft(s) failed — open Outbox to retry. Dependent sequence steps are paused.`, 'warn');
      } finally {
        _broadcastAllRunning = false;
        if (btn) btn.removeAttribute('disabled');
        setTimeout(_updateFooter, 1200);
      }
    },
    async approveFooterItem(id) {
      // Approve step removed — broadcast directly
      await window.__v3.footerBroadcast(id);
    },
    async dismissFooterItem(id) {
      await bc.outbox.remove(id).catch(() => {});
      _updateFooter();
    },
    // H3.4 (round-2 plan) — floating "back to process" chip actions.
    backChipGo() {
      const ref = _backChip?.backRef;
      _backChip = null; _updateBackChip();
      if (ref?.page) Router.navigate(ref.page, true, ref.params || []);
    },
    backChipDismiss() { _backChip = null; _updateBackChip(); },
    // ── Floating FAB popup actions ──
    fabClosePopup() { _fabClosePopupEl(); },
    fabOpenOutbox() { _fabClosePopupEl(); this.nav('outbox'); },
    async fabSendAll() {
      await this.broadcastAllFooter();
      _fabUpdate();
    },
    // Broadcast from drawer card (delegates to shell broadcastDraft)
    async footerBroadcast(id) {
      await window.__v3.broadcastDraft(id);
      _updateFooter();
    },
    // Toggle individual card expanded/collapsed in drawer
    footerToggleCard(id) {
      _ftExpanded[id] = !_ftExpanded[id];
      _updateFooter();
    },
    // Switch drawer tab
    /* N1 — the rollback lever, reachable without a re-deploy:
         __v3.setFlag('flowsProductUI', false)  → back to the MindMap label and
         the /v3/mindmap canonical path. Links, data and wire formats are
         unaffected either way. */
    flag(name) { return _flag(name); },
    setFlag(name, on) { _setFlag(name, on); location.reload(); },
    setFtTab(tab) {
      _ftTab = tab;
      _updateFooter();
    },
    // Navigate to Flows and set the active flow by id. Name kept for callers.
    _openMindmapBoard(boardId) {
      if (boardId) {
        try { localStorage.setItem('bc_v3_mindmap_active_board_v1', JSON.stringify(boardId)); } catch {}
      }
      this.nav('flows');
    },
    // Refresh BSV balance manually
    refreshBalance() { _fetchBalance(true); },
    walletSetPassphrase() { try { bc.wallet._showSetPassphraseModal(() => Router.navigate('wallet')); } catch (e) {} },
    walletChangePassphrase() {
      bc.wallet._secModal({
        title: '🔐 Change passphrase', fields: 2, ph1: 'Current passphrase', ph2: 'New passphrase (min 6)',
        ok: 'Change', busy: 'Re-encrypting…',
        onSubmit: async (cur) => {
          const np = document.getElementById('v3-sec-p2')?.value || '';
          if (np.length < 6) throw new Error('New passphrase must be at least 6 characters');
          await bc.wallet.changePassphrase(cur, np);
        },
        onDone: () => Router.navigate('wallet'),
      });
    },
    walletRemovePassphrase() {
      bc.wallet._secModal({
        title: '🔓 Remove encryption', desc: 'Enter your passphrase to remove at-rest encryption. The key will live only for this session afterwards.',
        ph1: 'Passphrase', ok: 'Remove', busy: 'Verifying…',
        onSubmit: async (p) => { await bc.wallet.removePassphrase(p); },
        onDone: () => Router.navigate('wallet'),
      });
    },

    // Sidebar "Show log" → expands the SHARED console (liquid terminal-panel)
    // as an overlay over #v3-main: the whole log() stream converges there — module
    // loading (SYS/BUILD/FETCH) and every module's broadcast results (bridgeShellActivityLog).
    // The button text (Show/Hide) is synced by setShellLogOverlay itself in the loader.
    // Outside the liquid loader (no toggleFastConsole) — falls back to the broadcast modal.
    toggleConsole() {
      if (typeof window.toggleFastConsole === 'function') { window.toggleFastConsole(); return; }
      this.showLog();
    },

    // Broadcast / TX log — a narrow slice of bc.txHistory (fallback for toggleConsole
    // outside the liquid loader; a modal listing every broadcast).
    showLog() {
      document.getElementById('v3-log-modal')?.remove();
      const history = bc.txHistory?.list() || [];
      const rows = history.length ? history.map(h => {
        const ago = h.broadcastedAt ? Math.round((Date.now() - h.broadcastedAt) / 1000) : 0;
        const agoStr = ago < 60 ? ago + 's ago' : ago < 3600 ? Math.round(ago / 60) + 'm ago' : Math.round(ago / 3600) + 'h ago';
        const color = h.status === 'sent' ? 'var(--c-green)' : 'var(--c-red)';
        const icon = h.status === 'sent' ? '✅' : '❌';
        const txLink = h.txid
          ? `<a href="https://whatsonchain.com/tx/${_escHtml(h.txid)}" target="_blank" rel="noopener" style="font-family:monospace;font-size:9px;color:var(--c-blue);text-decoration:none">${_escHtml(h.txid.slice(0, 14))}…</a>`
          : `<span style="font-size:10px;color:var(--c-text3)">${_escHtml(h.error || 'no txid')}</span>`;
        return `<div style="display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid var(--c-border)">
          <span style="font-size:13px;margin-top:1px">${icon}</span>
          <div style="flex:1;min-width:0">
            <div style="font-size:12px;color:var(--c-text);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_escHtml(h.label || '')}</div>
            <div style="display:flex;gap:8px;align-items:center;margin-top:2px">${txLink}<span style="font-size:10px;color:var(--c-text3)">${agoStr}</span></div>
          </div>
          ${h.sats ? `<span style="font-size:10px;color:${color};font-weight:700;white-space:nowrap">${h.sats} sat</span>` : ''}
        </div>`;
      }).join('') : `<div style="font-size:12px;color:var(--c-text3);padding:24px 0;text-align:center">No broadcasts yet</div>`;
      const overlay = document.createElement('div');
      overlay.id = 'v3-log-modal';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:10500;background:rgba(0,0,0,.6);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:20px';
      overlay.innerHTML = `
        <div style="background:var(--c-bg);border:1px solid var(--c-border2);border-radius:14px;width:520px;max-width:96vw;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,.5)">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid var(--c-border)">
            <div style="font-weight:700;font-size:15px">📜 Broadcast log<span style="font-size:11px;color:var(--c-text3);font-weight:400;margin-left:8px">${history.length} TX</span></div>
            <button onclick="document.getElementById('v3-log-modal').remove()" style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text2);border-radius:7px;padding:4px 12px;cursor:pointer;font-size:13px">✕</button>
          </div>
          <div style="overflow:auto;padding:8px 20px 16px">${rows}</div>
        </div>`;
      overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
      document.body.appendChild(overlay);
    },

    showQR() {
      const addr = bc.wallet?.getAddress?.();
      if (!addr) return;
      document.getElementById('v3-qr-modal')?.remove();

      // Pure-JS minimal QR for BSV address (~34 chars, version 3, Error L).
      // We use a <canvas> + the browser's built-in TextEncoder to produce a
      // scannable QR. For simplicity we use Google Chart API (no server — only
      // if online) with a local canvas fallback showing the address as large text.
      const overlay = document.createElement('div');
      overlay.id = 'v3-qr-modal';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:10500;background:rgba(0,0,0,.75);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:20px';
      overlay.innerHTML = `
        <div style="background:#fff;border-radius:16px;padding:24px;display:flex;flex-direction:column;align-items:center;gap:14px;max-width:320px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.5)">
          <div style="font-size:13px;font-weight:700;color:#000;letter-spacing:.02em">Deposit BSV</div>
          <div id="v3-qr-img" style="width:240px;height:240px;display:flex;align-items:center;justify-content:center;background:#f5f5f5;border-radius:8px">
            <span style="font-size:12px;color:#888">Loading QR…</span>
          </div>
          <div style="font-family:monospace;font-size:11px;color:#333;word-break:break-all;text-align:center;background:#f5f5f5;border-radius:6px;padding:8px 12px;cursor:pointer" id="v3-qr-addr" title="Click to copy">${_escHtml(addr)}</div>
          <div style="display:flex;gap:8px">
            <button id="v3-qr-copy" style="background:#f7931a;border:none;color:#000;font-weight:700;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">📋 Copy Address</button>
            <button onclick="document.getElementById('v3-qr-modal').remove()" style="background:transparent;border:2px solid #ddd;color:#333;font-weight:600;border-radius:8px;padding:8px 14px;cursor:pointer;font-size:13px">✕</button>
          </div>
          <div id="v3-qr-note" style="font-size:10px;color:#999">Bitcoin SV mainnet address</div>
        </div>`;
      overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
      document.body.appendChild(overlay);

      // While the QR is open, watch for the deposit: the header balance otherwise refreshes only on wallet events,
      // so a newcomer waiting for their first cents kept seeing 0.0000 until a reload.
      const _balBefore = Number(State.get('balance')) || 0;
      const _depPoll = setInterval(async () => {
        if (!document.body.contains(overlay)) { clearInterval(_depPoll); return; }
        // /unspent/all lists mempool outputs too; WOC's /balance was seen answering unconfirmed:0 for a deposit
        // already in its mempool history (2026-12-03), so it is only the fallback here.
        const u = await bc.v2data.wocGet('/address/' + addr + '/unspent/all', { fresh: true }).catch(() => null);
        const rows = Array.isArray(u?.result) ? u.result : (Array.isArray(u) ? u : null);
        let sat = rows ? rows.filter(r => !r.isSpentInMempoolTx).reduce((t, r) => t + (Number(r.value) || 0), 0) : null;
        if (sat == null) {
          const b = await bc.v2data.wocGet('/address/' + addr + '/balance', { fresh: true }).catch(() => null);
          if (!b) return;
          sat = (b.confirmed || 0) + (b.unconfirmed || 0);
        }
        if (sat <= _balBefore) return;
        clearInterval(_depPoll);
        State.set({ balance: sat }); _updateHeader();
        const note = document.getElementById('v3-qr-note');
        if (note) { note.textContent = '✓ Received ' + (sat - _balBefore).toLocaleString('en-US') + ' sats'; note.style.cssText = 'font-size:13px;color:#1a7f37;font-weight:700'; }
      }, 8000);

      // Copy button
      document.getElementById('v3-qr-copy')?.addEventListener('click', () => {
        navigator.clipboard?.writeText?.(addr).catch(()=>{});
        const btn = document.getElementById('v3-qr-copy');
        if (btn) { const orig = btn.textContent; btn.textContent = '✓ Copied!'; setTimeout(() => btn.textContent = orig, 1800); }
      });
      document.getElementById('v3-qr-addr')?.addEventListener('click', () => navigator.clipboard?.writeText?.(addr).catch(()=>{}));

      // Generate QR using Canvas + a simple QR encoder
      // We load qrcodejs from CDN (lightweight, no server needed — CDN is fine for optional feature)
      const imgEl = document.getElementById('v3-qr-img');
      _renderQRCanvas(addr, imgEl);
    },
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
