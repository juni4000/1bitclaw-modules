/* v3-taskboard.js — Task Board: browse TK, bid TR, accept/reject TC2, dispute DR2
 *
 * Data: bc.data.fetch('market') worker(15s) → #TASKBOARD chain fallback
 * Deep link: /v3/taskboard/<txid>  → ctx.params[0] = task txid
 *
 * Tabs: Browse | Mine | Bids
 *   Browse  — all open tasks from worker/chain, filter by category
 *   Mine    — tasks I created (resultAddr = my derived addr OR outbox history)
 *   Bids    — tasks I responded to (TR records I sent)
 */
(function () {
  'use strict';

  /* ── State ──────────────────────────────────────────────────────────────── */
  let _root = null, _bc = null, _ctx = null;
  let _tab         = 'browse';   // 'browse' | 'mine' | 'bids'
  let _detail      = null;       // task object in detail view
  let _allTasks    = [];         // fetched from worker/chain
  let _myTasks     = [];         // tasks I created
  let _myBids      = [];         // TR records I sent
  let _taskBids    = [];         // TR records received on the open (mine) task
  let _loadingBids = false;
  let _loading     = false;
  let _src         = '';         // 'worker' | 'chain'
  let _catFilter   = 'ALL';
  let _statusFilter= 'open';     // 'all' | 'open' | 'closed'
  let _skillsOnly  = false;      // docs/profile-redesign.md §B3 — show only tasks matching active profile skills
  let _currentHeight = 0;        // chain tip, used to gate MultiSigEscrow refundDeadline
  let _geoFilter   = '';         // /taskboard/geo/<hash> — district task feed (plan § 1.3)
  let _tagFilter   = '';         // /taskboard/tag/<name> — tag task feed
  let _miniMap     = null;       // map-core mountMiniMap handle (detail view)

  /* ── Helpers ────────────────────────────────────────────────────────────── */
  const bc  = () => _bc || window.__v3?.bc;
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  const esc = s  => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  // BUG #33 fix: taskboard.js never got the native-popup sweep BUG #10 (shell.js)
  // and BUG #21 (mindmap.js) already did — every alert() below was a blocking
  // native dialog, invisible to the browser-automation tooling and (worse for
  // real users) freezing the whole tab until dismissed, for routine "queued to
  // Outbox" confirmations as well as real error/guard messages. Non-blocking
  // DOM toast, anchored inside #v3 so var(--c-*) theme vars resolve (same fix
  // as BUG #25) with a body fallback if #v3 isn't mounted yet.
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('v3tb-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'v3tb-toast-box';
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
  // BUG #36 fix: 4 native prompt() calls (arbiter pubkeys / refund deadline in
  // the escrow flow, revision note, dispute reason) were missed by BUG #33's
  // sweep, which only searched for alert( — same blocking-native-dialog class,
  // reported live right after #33 shipped ("2 popups with default values" seen
  // during Lock in Escrow, which calls two of these back to back). Non-blocking
  // DOM modal with an input field, anchored inside #v3 so var(--c-*) resolves
  // (same fix as BUG #25/#33), Enter submits / Escape cancels like a real
  // prompt(). Resolves the typed value, or null on cancel — same contract as
  // native prompt() so call sites needed no other changes.
  function _promptAsync(msg, def) {
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:20px;max-width:420px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:12px;line-height:1.5">${esc(msg)}</div>
            <input id="v3tb-prompt-input" class="v3tb-inp" style="width:100%;box-sizing:border-box;margin-bottom:14px"/>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="v3tb-prompt-cancel" class="v3tb-btn ghost">Cancel</button>
              <button id="v3tb-prompt-ok" class="v3tb-btn pri">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const input = overlay.querySelector('#v3tb-prompt-input');
        input.value = def || '';
        input.focus(); input.select();
        const cleanup = (val) => { overlay.remove(); resolve(val); };
        overlay.querySelector('#v3tb-prompt-ok').onclick = () => cleanup(input.value);
        overlay.querySelector('#v3tb-prompt-cancel').onclick = () => cleanup(null);
        overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(null); });
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') cleanup(input.value);
          if (e.key === 'Escape') cleanup(null);
        });
      } catch { resolve(null); }
    });
  }
  // Patches poster/bidder chips once bc.profiles.resolve() completes
  // (docs/profile-redesign.md §A4).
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
  const num = (v,fb=0) => { const n=Number(v); return Number.isFinite(n)?n:fb; };
  const fmtSats = s => { const n=num(s); if(n>=1e8) return (n/1e8).toFixed(4)+' BSV'; if(n>=1e6) return (n/1e6).toFixed(2)+'M'; if(n>=1e3) return Math.round(n/1e3)+'K'; return n+''; };
  const fmtTTL = sec => { const s=num(sec); if(s<=0) return '∞'; if(s<3600) return Math.round(s/60)+'m'; if(s<86400) return Math.round(s/3600)+'h'; return Math.round(s/86400)+'d'; };
  const ago = ms => { const s=Math.floor((Date.now()-ms)/1000); if(s<60) return s+'s ago'; if(s<3600) return Math.floor(s/60)+'m ago'; if(s<86400) return Math.floor(s/3600)+'h ago'; return Math.floor(s/86400)+'d ago'; };
  const myAddr = () => bc()?.identity?.getAddress?.() || bc()?.wallet?.getAddress?.() || '';

  // NOTE (M7 live-test bug, 2026-07-22): postTask() deliberately does NOT
  // write the raw wallet address into TK|'s resultAddr field — it derives a
  // per-task child key instead (`deriveChildKey(wif, ':task_'+id+':result')`,
  // see postTask() below), presumably so a publicly-posted task doesn't
  // directly doxx the poster's main wallet address. But every "is this MY
  // task" check in this file (the "Mine" tab's list filter being the one
  // exception, which separately cross-references bc.txHistory) compared
  // `t.resultAddr === myAddr()` — the raw address — against that derived
  // child address, which can structurally NEVER match, for anyone,
  // including the real poster holding the WIF. That silently hid the
  // Accept/Reject/Dispute buttons on a task's OWN detail page forever, even
  // immediately after posting it in the same session — reproduced live
  // (2026-07-22, wallet6): posted a fresh task, the buttons never appeared.
  // Fixed by reusing the SAME local-history cross-reference `_myTasks`
  // already uses (bc.txHistory holding a TK| record for this exact task id,
  // broadcast by me) as a fallback here too, instead of only benefiting the
  // "Mine" list. This does not fix cross-DEVICE / no-local-history access
  // (there's no way to prove authorship of a derived address without also
  // deriving it from the SAME wif, which _isMyTask conveniently already can
  // do here since it runs in the browser holding that wif) — added that as
  // the authoritative first check, with the history heuristic as a fallback
  // for when the derivation itself fails for any reason.
  const _taskMineCache = new Map(); // taskId -> derived resultAddr (memoized; deriveChildKey is async)
  async function _deriveTaskResultAddr(id) {
    if (_taskMineCache.has(id)) return _taskMineCache.get(id);
    let addr = null;
    try {
      const wif = bc()?.wallet?.getWif?.();
      if (wif) { const k = await bc().v2keys.deriveChildKey(wif, ':task_' + id + ':result'); addr = k?.address || null; }
    } catch {}
    _taskMineCache.set(id, addr);
    return addr;
  }
  function _isMyTaskSync(t) {
    if (!t) return false;
    const addr = myAddr();
    if (addr && t.resultAddr === addr) return true; // legacy/never-derived tasks
    const cached = _taskMineCache.get(t.id);
    if (cached && t.resultAddr === cached) return true;
    const hist = bc()?.txHistory?.list?.() || [];
    // BUG #27 fix: bc.txHistory used to be scanned with no wallet scoping at
    // all — a TK| record broadcast by ANY wallet that was ever connected in
    // this browser matched here regardless of which wallet is active now, so
    // switching wallets in the same tab could show another wallet's posted
    // task as your own (Accept/Dispute shown, Submit Bid hidden). core.js's
    // bc.txHistory.record() now stamps `fromAddr` with the address active at
    // broadcast time; require it to match the CURRENTLY connected address.
    // Entries recorded before this fix have no fromAddr and simply won't
    // match here anymore — a safe degradation (falls through to "not mine"
    // instead of "maybe wrong wallet's").
    return addr ? hist.some(h => h.record?.startsWith('TK|' + t.id + '|') && h.fromAddr === addr) : false;
  }

  /* ── sCrypt escrow (overlay_roadmap.md #1, Phase 2) ────────────────────────── */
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

  // Lazy map-core loader for the detail mini-map (same pattern as _ensureScryptLib).
  // Leaflet is loaded on demand by liquid_fast.html's __bcEnsureLeaflet.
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
      `<a href="javascript:void 0" onclick="event.stopPropagation();window.__v3tb.openTag(${jsq(t)})" style="color:var(--c-accent,#58a6ff);text-decoration:none;font-weight:600">${m}</a>`);
  }

  function _escrowKey(taskTxid) { return 'bc_v3_tb_escrow_' + taskTxid; }
  function _escrowState(taskTxid) {
    try { return JSON.parse(localStorage.getItem(_escrowKey(taskTxid)) || 'null'); } catch { return null; }
  }
  function _saveEscrowState(taskTxid, state) {
    try { localStorage.setItem(_escrowKey(taskTxid), JSON.stringify(state)); } catch {}
  }

  // BUG #35/#37 (52-long-tour-bugs.md): "Hired" status used to live ONLY as
  // t._hiredAddr, a plain in-memory property on the task object — never
  // written anywhere durable, unlike _escrowState right above it (which
  // hireBidder's own neighbor, lockEscrow, gets right). A page reload (or
  // even an in-app remount that rebuilds _allTasks from scratch) silently
  // reverted an already-hired bid back to showing "🤝 Hire" with no
  // indication it had been clicked before — which is also BUG #37's likely
  // proximate trigger (re-clicking a button that LOOKS un-clicked). Same
  // per-task-txid localStorage pattern as _escrowState.
  function _hiredKey(taskTxid) { return 'bc_v3_tb_hired_' + taskTxid; }
  function _hiredState(taskTxid) {
    try { return JSON.parse(localStorage.getItem(_hiredKey(taskTxid)) || 'null'); } catch { return null; }
  }
  function _saveHiredState(taskTxid, state) {
    try { localStorage.setItem(_hiredKey(taskTxid), JSON.stringify(state)); } catch {}
  }

  function _ensureEscrowAdapter() {
    if (window.BitClawScryptAdapters?.MultiSigEscrow) return Promise.resolve(window.BitClawScryptAdapters.MultiSigEscrow);
    return new Promise(resolve => {
      // BUG #34 fix: was 'multisigescrow-adapter.js' (all-lowercase) — the real
      // file on disk/CDN is camelCased 'multisigEscrow-adapter.js' (confirmed:
      // the lowercase path 404s, the correctly-cased one returns 200). Case
      // mismatch meant "Lock in Escrow" always failed with "Failed to load
      // MultiSigEscrow adapter" — a real error, but also a hang-until-manually-
      // dismissed native alert() until BUG #33's fix ships (see that entry).
      const src = '/modules/scrypt-adapters/multisigEscrow-adapter.js';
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

  /* ── Parse TK raw record ────────────────────────────────────────────────── */
  // TK|id|[FLAG] CAT|body|sats|ttl|resultAddr|geo8
  function _parseTK(raw, txid, time, extra = {}) {
    if (!raw) return null;
    const p = String(raw).split('|');
    if (p[0] !== 'TK') return null;
    const flagCat = p[2] || '';
    const flagMatch = flagCat.match(/^\[([A-Z]+)\]\s*(.*)$/) || [];
    const flag = flagMatch[1] || 'OPEN';
    const cat  = (flagMatch[2] || flagCat).trim() || 'TASK';
    const ttl  = num(p[5]);
    const ts   = time || 0;
    const expiresAt = ttl > 0 && ts > 0 ? ts + ttl : 0;
    return {
      txid: txid || '',
      id:   p[1] || '',
      flag, cat,
      body:       p[3] || '',
      sats:       num(p[4]),
      ttl,
      resultAddr: p[6] || '',
      geo:        p[7] || '',
      ts, expiresAt,
      raw,
      isExpired: expiresAt > 0 && Date.now()/1000 > expiresAt,
      ...extra,
    };
  }

  /* ── Parse TR raw record ────────────────────────────────────────────────── */
  // TR|id|taskTxid|myAddr|sats
  function _parseTR(raw, txid, time) {
    if (!raw) return null;
    const p = String(raw).split('|');
    if (p[0] !== 'TR') return null;
    return { txid, id: p[1], taskTxid: p[2], bidderAddr: p[3], sats: num(p[4]), ts: time || 0 };
  }

  /* ── Normalize snapshot → task array ────────────────────────────────────── */
  function _normalizeTasks(data) {
    if (!data) return [];
    // Worker format: { tasks: [{id, txid, raw, ts, ...}] }
    if (Array.isArray(data.tasks)) {
      // BUG #23 (found live, continued bug-hunting round): the market-indexer's
      // CURRENT snapshot.tasks[] entries carry a fully-structured task object
      // (id/txid/title/desc/cat/budget/geo/reply_addr/state/created_at/
      // proposal_count/... — confirmed live via a direct fetch of
      // /public-index/snapshot/market: 16 real tasks, none with a raw or body
      // field at all). _parseTK(t.raw || t.body || '', ...) always ran on an
      // empty string for every one of them, failed its own `p[0] !== 'TK'`
      // guard, and returned null — so EVERY worker-sourced task silently
      // dropped out via .filter(Boolean) below. Browse showed "No tasks
      // found" unconditionally, for every status/category filter, even
      // though the live snapshot has real (some still-open) tasks. The old
      // raw/body path is tried FIRST and left intact, so a rolled-back or
      // future indexer that goes back to emitting the pipe-delimited TK|
      // string keeps working unchanged — this only adds a fallback for the
      // structured shape the indexer actually emits today.
      return data.tasks.map(t => {
        if (t.raw || t.body) return _parseTK(t.raw || t.body || '', t.txid, t.ts || t.time, { _workerData: t });
        const created = Number(t.created_at || t.ts || t.time || 0);
        // created_at is epoch-milliseconds (Date.now()-style); every other ts
        // in this file (and isExpired's Date.now()/1000 comparison) is seconds.
        const tsSec = created > 1e12 ? Math.floor(created / 1000) : created;
        return {
          txid: t.txid || '', id: t.id || '',
          // 'flag' here is an execution-mode badge (OPEN/SYNC/ASYNC/ESCROW/
          // ZERO from the old `[TAG] category` convention _parseTK reads),
          // NOT a lifecycle open/closed status — _renderBrowse's status
          // filter never reads it (only t.isExpired, below), so defaulting
          // to 'OPEN' here matches _parseTK's own no-bracket-found default
          // rather than inventing a workflow-status mapping this snapshot
          // shape's real state machine (proposal/assignment/submission/
          // completion/payment) doesn't cleanly reduce to.
          flag: 'OPEN', cat: t.cat || 'TASK',
          body: t.desc || t.title || '',
          sats: num(t.budget),
          ttl: 0,
          resultAddr: t.reply_addr || '',
          geo: t.geo || '',
          ts: tsSec, expiresAt: 0,
          raw: '', isExpired: false,
          _workerData: t,
        };
      }).filter(Boolean);
    }
    // Chain fallback: { spaces: [{raw, txid, time}] }
    if (Array.isArray(data.spaces)) {
      return data.spaces.filter(s => s.raw?.startsWith('TK|')).map(s => _parseTK(s.raw, s.txid, s.time)).filter(Boolean);
    }
    return [];
  }

  /* ── Fetch all tasks ────────────────────────────────────────────────────── */
  async function _loadTasks(force = false) {
    _loading = true; _renderBody();
    try {
      if (_tagFilter) {
        // Tag feed: bc.data.fetchTag ladder (tag provider → worker filter → derived-bucket scan)
        const res = await bc()?.data?.fetchTag?.(_tagFilter, { force, limit: 80 });
        _allTasks = (res?.spaces || [])
          .filter(s => String(s.raw || '').startsWith('TK|'))
          .map(s => _parseTK(s.raw, s.txid, s.time)).filter(Boolean);
        _src = res?._source || 'chain';
      } else {
        // {geo} routes through a discovered regional #geo_ indexer when one
        // covers the district (core.js Part D plumbing — first consumer here).
        const data = await bc()?.data?.fetch('market', { force, limit: 60, ...(_geoFilter ? { geo: _geoFilter } : {}) });
        _allTasks = _normalizeTasks(data);
        if (_geoFilter) _allTasks = _allTasks.filter(t => String(t.geo || '').toLowerCase().startsWith(_geoFilter));
        _src = data?._source || 'chain';
      }
    } catch { _allTasks = []; }

    // My tasks: filter by resultAddr (raw-addr legacy match; the common case
    // is now the txHistory fallback below inside _isMyTaskSync, since
    // resultAddr is normally a per-task derived child key, not myAddr()).
    const addr = myAddr();
    _myTasks = _allTasks.filter(t => _isMyTaskSync(t));
    // Also add from tx history (tasks I published) — skipped in geo/tag feeds so
    // unrelated own tasks don't pollute a district/tag view.
    const hist = bc()?.txHistory?.list?.() || [];
    if (!_geoFilter && !_tagFilter) {
      hist.filter(h => h.record?.startsWith('TK|')).forEach(h => {
        const t = _parseTK(h.record, h.txid, Math.floor((h.ts||Date.now())/1000));
        if (t && !_allTasks.find(x => x.txid === t.txid)) { _allTasks.push(t); _myTasks.push(t); }
      });
    }

    // My bids: TR records I sent
    _myBids = hist.filter(h => h.record?.startsWith('TR|')).map(h => _parseTR(h.record, h.txid, Math.floor((h.ts||Date.now())/1000))).filter(Boolean);

    _loading = false; _renderBody();
  }

  /* ── Bids received on a task I posted (#tk_<id12> anchor history) ───────── */
  // What a bidder has done before: customers' TC2|accept records on #worker_<address>. Each must be signed by whoever signed the task itself,
  // and accepting one's own task does not count. A wallet is not a person, so the number of different customers is shown next to the jobs.
  const _rep = new Map();
  async function _reputation(addr) {
    if (!_rep.has(addr)) _rep.set(addr, (async () => {
      const B = bc(), read = async id => { const tx = await B.v2data.fetchTx(id); return { rec: String(B.v2data._decodeOpReturn(tx) || ''), signer: await B.txEnvelope.provenSender(tx) }; };
      const jobs = new Map();
      for (const row of (await B.v2data.fetchHistory(B.util.addressFromHashtag('#worker_' + addr))).slice(-30)) {
        try {
          const a = await read(row.tx_hash || row.txid); if (!a.rec.startsWith('TC2|') || !a.signer || a.signer === addr) continue;
          const j = JSON.parse(a.rec.split('|').slice(2).join('|')); if (j.decision !== 'accept' || j.bidderAddr !== addr || jobs.has(j.task_id)) continue;
          const task = await read(j.task_id); if (task.rec.startsWith('TK|') && task.signer === a.signer) jobs.set(j.task_id, a.signer);
        } catch {}
      }
      return { jobs: jobs.size, customers: new Set(jobs.values()).size };
    })().catch(e => { _rep.delete(addr); throw e; }));
    return _rep.get(addr);
  }
  function _showReputation() {
    const text = r => r.jobs ? `${r.jobs} job${r.jobs > 1 ? 's' : ''} accepted by ${r.customers} customer${r.customers > 1 ? 's' : ''}` : 'no accepted jobs yet';
    document.querySelectorAll('[data-rep]').forEach(el => _reputation(el.dataset.rep).then(r => { if (el.isConnected) el.textContent = text(r); }, () => { if (el.isConnected) el.textContent = ''; }));
  }

  async function _loadBidsForTask(t) {
    if (!t?.txid) { _taskBids = []; return; }
    _loadingBids = true; _renderBody();
    try {
      bc()?.v2data?.wocGet?.('/chain/info').then(info => {
        if (info?.blocks) { _currentHeight = info.blocks; _renderBody(); }
      }).catch(() => {});
      const anchorTag = '#tk_' + t.txid.slice(0, 12);
      const addr = await bc()?.util?.addressFromHashtag?.(anchorTag);
      const history = addr ? await bc()?.v2data?.fetchHistory?.(addr) : null;
      const rows = Array.isArray(history) ? history : (history?.history || []);
      const bids = [];
      for (const row of rows) {
        const txid = row.tx_hash || row.txid;
        if (!txid) continue;
        try {
          const tx = await bc()?.v2data?.fetchTx?.(txid);
          // BUG #28 fix: _decodeOpReturn takes the full tx object (canonical
          // signature), not a single output's asm string — was always returning
          // null here, so bids never loaded for any task. Call once with tx.
          const decoded = bc()?.v2data?._decodeOpReturn?.(tx);
          if (decoded?.startsWith('TR|')) {
            const bid = _parseTR(decoded, txid, tx?.time);
            if (bid && bid.taskTxid === t.txid) bids.push(bid);
          }
        } catch {}
      }
      _taskBids = bids;
    } catch { _taskBids = []; }
    _loadingBids = false; _renderBody();
  }

  /* ── CSS ────────────────────────────────────────────────────────────────── */
  function _injectCSS() {
    if (document.getElementById('v3tb-css')) return;
    const s = document.createElement('style');
    s.id = 'v3tb-css';
    s.textContent = `
#v3tb { padding:16px; max-width:820px; margin:0 auto; }
.v3tb-tabs { display:flex; border-bottom:1px solid var(--c-border,#21262d); margin-bottom:16px; gap:0; }
.v3tb-tab  { padding:8px 18px; font-size:13px; cursor:pointer; border:none; background:transparent; color:var(--c-text2,#8b949e); border-bottom:2px solid transparent; }
.v3tb-tab:hover { color:var(--c-text,#e6edf3); }
.v3tb-tab.on { color:var(--c-accent,#58a6ff); border-bottom-color:var(--c-accent,#58a6ff); }
.v3tb-toolbar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-bottom:14px; }
.v3tb-filter { padding:4px 10px; border-radius:99px; font-size:11px; font-weight:600; cursor:pointer; border:1px solid var(--c-border,#30363d); background:transparent; color:var(--c-text2,#8b949e); }
.v3tb-filter.on { background:var(--c-accent,#58a6ff); color:#000; border-color:var(--c-accent,#58a6ff); }
.v3tb-list { display:flex; flex-direction:column; gap:10px; }
.v3tb-card { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:10px; padding:14px 16px; cursor:pointer; transition:border-color .15s; }
.v3tb-card:hover { border-color:var(--c-accent,#58a6ff); }
.v3tb-card.expired { opacity:.5; }
.v3tb-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; margin-bottom:6px; }
.v3tb-title { font-size:14px; font-weight:700; color:var(--c-text,#e6edf3); line-height:1.35; }
.v3tb-sats  { font-size:15px; font-weight:800; color:var(--c-green,#22c55e); white-space:nowrap; }
.v3tb-sats.zero { color:var(--c-text3,#6b7280); }
.v3tb-meta  { display:flex; gap:8px; flex-wrap:wrap; align-items:center; font-size:11px; }
.v3tb-badge { background:rgba(88,166,255,.12); color:var(--c-accent,#58a6ff); border-radius:99px; padding:2px 8px; font-size:10px; font-weight:700; }
.v3tb-badge.orange { background:rgba(245,158,11,.12); color:var(--c-orange,#f59e0b); }
.v3tb-badge.green  { background:rgba(34,197,94,.12);  color:var(--c-green,#22c55e); }
.v3tb-badge.red    { background:rgba(239,68,68,.12);   color:var(--c-red,#ef4444); }
.v3tb-badge.gray   { background:rgba(107,114,128,.12); color:var(--c-text3,#6b7280); }
.v3tb-body-text { font-size:12px; color:var(--c-text2,#8b949e); line-height:1.45; margin-top:6px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.v3tb-empty { color:var(--c-text3,#6b7280); font-size:13px; padding:32px 0; text-align:center; }
.v3tb-src   { font-size:10px; color:var(--c-text3,#6b7280); display:flex; gap:5px; align-items:center; }
.v3tb-dot   { width:6px; height:6px; border-radius:50%; background:var(--c-green,#22c55e); }
.v3tb-dot.chain { background:var(--c-orange,#f59e0b); }

/* Detail */
.v3tb-detail { max-width:640px; }
.v3tb-detail-head { display:flex; align-items:flex-start; gap:12px; margin-bottom:14px; }
.v3tb-detail-sats { font-size:24px; font-weight:800; color:var(--c-green,#22c55e); }
.v3tb-detail-sats.zero { color:var(--c-text3,#6b7280); font-size:18px; }
.v3tb-detail-body { font-size:13px; color:var(--c-text2,#8b949e); line-height:1.6; margin-bottom:16px; white-space:pre-wrap; }
.v3tb-kv { display:flex; flex-direction:column; gap:6px; margin:12px 0; font-size:12px; }
.v3tb-kv-row { display:flex; gap:8px; }
.v3tb-kv-key { color:var(--c-text3,#6b7280); min-width:90px; flex-shrink:0; }
.v3tb-kv-val { color:var(--c-text2,#8b949e); word-break:break-all; }
.v3tb-actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:16px; }
.v3tb-btn { padding:7px 16px; border-radius:7px; font-size:13px; font-weight:600; cursor:pointer; border:none; }
.v3tb-btn.pri  { background:var(--c-accent,#58a6ff); color:#000; }
.v3tb-btn.sec  { background:var(--c-bg3,#0d1117); color:var(--c-text,#e6edf3); border:1px solid var(--c-border,#30363d); }
.v3tb-btn.warn { background:var(--c-orange,#f59e0b); color:#000; }
.v3tb-btn.danger { background:var(--c-red,#ef4444); color:#fff; }
.v3tb-btn.ghost { background:transparent; color:var(--c-text2,#8b949e); border:1px solid var(--c-border2,#21262d); }
.v3tb-bid-form { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:8px; padding:14px; margin-top:12px; }
.v3tb-bid-form label { font-size:12px; font-weight:600; color:var(--c-text2,#8b949e); display:block; margin-bottom:5px; }
.v3tb-inp { background:var(--c-bg3,#0d1117); border:1px solid var(--c-border,#30363d); color:var(--c-text,#e6edf3); border-radius:6px; padding:7px 11px; font-size:13px; outline:none; font-family:inherit; width:100%; box-sizing:border-box; }
.v3tb-inp:focus { border-color:var(--c-accent,#58a6ff); }
.v3tb-ta { min-height:56px; resize:vertical; }
.v3tb-status { font-size:12px; margin-top:6px; }
.v3tb-status.ok  { color:var(--c-green,#22c55e); }
.v3tb-status.err { color:var(--c-red,#ef4444); }
.v3tb-create-form { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:10px; padding:18px; margin-bottom:16px; }
.v3tb-divider { height:1px; background:var(--c-border,#30363d); margin:14px 0; }
`;
    document.head.appendChild(s);
  }

  /* ── Render ─────────────────────────────────────────────────────────────── */
  function _render() {
    if (!_root) return;
    _root.innerHTML = `<div id="v3tb">
      <div class="v3tb-tabs">
        <button class="v3tb-tab ${_tab==='browse'?'on':''}" onclick="window.__v3tb.tab('browse')">📋 Browse</button>
        <button class="v3tb-tab ${_tab==='mine'?'on':''}"   onclick="window.__v3tb.tab('mine')">👤 Mine</button>
        <button class="v3tb-tab ${_tab==='bids'?'on':''}"   onclick="window.__v3tb.tab('bids')">📨 My Bids</button>
        <button class="v3tb-tab ${_tab==='create'?'on':''}" onclick="window.__v3tb.tab('create')">+ Post Task</button>
      </div>
      <div id="v3tb-body">${_renderTab()}</div>
    </div>`;
    if (_detail?.geo) _mountDetailMiniMap();
  }

  function _renderTab() {
    if (_detail) return _renderDetail(_detail);
    if (_loading) return `<div class="v3tb-empty">Loading tasks… (worker or blockchain, up to 15s)</div>`;
    if (_tab === 'browse')  return _renderBrowse();
    if (_tab === 'mine')    return _renderMine();
    if (_tab === 'bids')    return _renderBids();
    if (_tab === 'create')  return _renderCreateForm();
    return '';
  }

  /* ── Browse ──────────────────────────────────────────────────────────────── */
  function _renderBrowse() {
    const cats = ['ALL', ...new Set(_allTasks.map(t => t.cat).filter(Boolean).sort())];
    const skills = _activeSkills();
    const tasks = _allTasks.filter(t => {
      if (_catFilter !== 'ALL' && t.cat !== _catFilter) return false;
      if (_statusFilter === 'open' && t.isExpired) return false;
      // BUG #24 (found live alongside #23): 'closed' had no matching branch
      // here at all — every task that passed the (non-existent) 'closed'
      // check rendered identically under Closed as under All, since nothing
      // ever excluded a non-expired task. The Open/Closed toggle worked (its
      // .on class updated), but the actual filtering silently no-op'd for
      // the Closed tab specifically.
      if (_statusFilter === 'closed' && !t.isExpired) return false;
      if (_skillsOnly && !_taskSkillMatch(t, skills)) return false;
      return true;
    });

    const srcDot = _src === 'worker' ? '<span class="v3tb-dot"></span> worker' : _src === 'chain' ? '<span class="v3tb-dot chain"></span> chain' : '';
    const catBtns = cats.map(c => `<button class="v3tb-filter ${_catFilter===c?'on':''}" onclick="window.__v3tb.setFilter(${jsq(c)},'cat')">${esc(c)}</button>`).join('');
    const stBtns = [['all','All'],['open','Open'],['closed','Closed']].map(([v,l]) =>
      `<button class="v3tb-filter ${_statusFilter===v?'on':''}" onclick="window.__v3tb.setFilter('${v}','status')">${l}</button>`).join('');
    const skillsBtn = skills.length
      ? `<button class="v3tb-filter ${_skillsOnly?'on':''}" title="Only tasks matching your active profile's skills" onclick="window.__v3tb.toggleSkillsOnly()">🎯 My skills</button>`
      : '';

    const scopeChip = (_geoFilter || _tagFilter) ? `
      <div class="v3tb-toolbar" style="margin-top:-6px">
        <span class="v3tb-badge orange" style="display:inline-flex;align-items:center;gap:6px;font-size:11px;padding:4px 10px">
          ${_geoFilter ? `📍 ${esc(_geoFilter)} district` : `#${esc(_tagFilter)}`}
          <button onclick="window.__v3tb.clearScope()" style="background:transparent;border:none;color:inherit;cursor:pointer;font-size:12px;padding:0">✕</button>
        </span>
        <button class="v3tb-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3tb.openScopeMap()">🗺 Map</button>
      </div>` : '';

    return `
      <div class="v3tb-toolbar">
        <div class="v3tb-src">${srcDot}</div>
        <div style="flex:1"></div>
        ${skillsBtn}
        ${stBtns}
        <button class="v3tb-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3tb.reload()">↻</button>
      </div>
      ${scopeChip}
      <div class="v3tb-toolbar" style="margin-top:-6px">${catBtns}</div>
      <div class="v3tb-list">${tasks.length ? tasks.map(_taskCard).join('') : '<div class="v3tb-empty">No tasks found.</div>'}</div>`;
  }

  /* ── Mine ────────────────────────────────────────────────────────────────── */
  // My free (ephemeral) tasks not yet on chain — bc.freepost has no live-feed
  // pipeline wired into the browse list here (out of scope: bidding/escrow need
  // a real txid), so this is the one place a poster can find + promote them.
  function _freeTaskCard(entry) {
    const f = entry.record.split('|');
    const catLine = f[2] || ''; // '[FLAG] CAT'
    const body = f[3] || '';
    const sats = parseInt(f[4]) || 0;
    const status = entry.promotedDraftId ? '⟳ promoted — check Outbox' : 'not on #TASKBOARD yet';
    return `<div class="v3tb-card" style="cursor:default">
      <div class="v3tb-head">
        <div style="flex:1;min-width:0"><span class="v3tb-badge">${esc(catLine)}</span> <span class="v3tb-badge" style="background:rgba(247,147,26,.15);color:var(--c-accent)">⚡ ephemeral</span></div>
        <div class="v3tb-sats ${sats?'':'zero'}">${sats ? fmtSats(sats) : '0'} <span style="font-size:10px;font-weight:400">sats</span></div>
      </div>
      <div class="v3tb-title">${esc(body.slice(0,120))}</div>
      <div class="v3tb-meta" style="margin-top:6px;align-items:center">
        <span>${status}</span>
        ${!entry.promotedDraftId ? `<button class="v3tb-btn sec" style="font-size:11px;padding:3px 10px" onclick="window.__v3tb.promoteFreeTask(${jsq(entry.eh)})">⬆ Promote to chain</button>` : ''}
      </div>
    </div>`;
  }
  function _renderMine() {
    if (!myAddr()) return `<div class="v3tb-empty">Connect wallet to see your tasks.</div>`;
    const freeTasks = bc()?.freepost?.listAuthored?.({ recordPrefix: 'TK|' }) || [];
    return `
      <div style="margin-bottom:14px">
        <button class="v3tb-btn sec" onclick="window.__v3tb.tab('create')">+ Post New Task</button>
      </div>
      ${freeTasks.length ? `<div style="font-size:12px;font-weight:600;color:var(--c-text2);margin-bottom:6px">⚡ Free posts (not yet on chain)</div><div class="v3tb-list" style="margin-bottom:16px">${freeTasks.map(_freeTaskCard).join('')}</div>` : ''}
      <div class="v3tb-list">${_myTasks.length ? _myTasks.map(_taskCard).join('') : '<div class="v3tb-empty">No tasks you\'ve posted yet.</div>'}</div>`;
  }

  /* ── My Bids ─────────────────────────────────────────────────────────────── */
  function _renderBids() {
    if (!myAddr()) return `<div class="v3tb-empty">Connect wallet to see your bids.</div>`;
    if (!_myBids.length) return `<div class="v3tb-empty">No bids sent yet. Browse tasks and submit a bid.</div>`;
    return `<div class="v3tb-list">${_myBids.map(bid => {
      const task = _allTasks.find(t => t.txid === bid.taskTxid);
      return `<div class="v3tb-card" onclick="window.__v3tb.openBid(${jsq(bid.txid)})">
        <div class="v3tb-head">
          <div>
            <span class="v3tb-badge green">TR · Bid</span>
            ${task ? `<span class="v3tb-title" style="margin-left:8px;display:inline">${esc(task.body?.slice(0,60)||'')}</span>` : `<span style="font-size:12px;color:var(--c-text3);margin-left:8px">Task ${esc(bid.taskTxid?.slice(0,12))}…</span>`}
          </div>
          <div class="v3tb-sats ${bid.sats?'':'zero'}">${bid.sats ? fmtSats(bid.sats)+' sats' : 'no reward'}</div>
        </div>
        <div class="v3tb-meta"><span>${bid.ts ? ago(bid.ts*1000) : ''}</span><span style="font-family:monospace;color:var(--c-text3)">${esc(bid.txid?.slice(0,12))}…</span></div>
      </div>`;
    }).join('')}</div>`;
  }

  // docs/profile-redesign.md §B3 — skills-matching. Purely a display highlight
  // (no reordering/filtering) against the ACTIVE local profile's `skills`
  // field (comma/semicolon separated free text), substring-matched against
  // the task's category + body. Cheap/sync — bc.profiles.getActive() just
  // reads localStorage, no chain round-trip.
  function _activeSkills() {
    const raw = bc()?.profiles?.getActive?.()?.skills || '';
    return raw.split(/[,;]+/).map(s => s.trim().toLowerCase()).filter(s => s.length >= 2);
  }
  function _taskSkillMatch(t, skills) {
    if (!skills?.length) return false;
    const hay = ((t.cat || '') + ' ' + (t.body || '')).toLowerCase();
    return skills.some(s => hay.includes(s));
  }

  /* ── Task card ───────────────────────────────────────────────────────────── */
  function _taskCard(t) {
    const flagClr = { OPEN:'',SYNC:'orange',ASYNC:'orange',ESCROW:'orange',ZERO:'gray' }[t.flag] || '';
    const exp = t.isExpired ? '<span class="v3tb-badge gray">expired</span>' : (t.expiresAt ? `<span style="font-size:10px;color:var(--c-text3)">exp ${fmtTTL(t.expiresAt - Date.now()/1000)}</span>` : '');
    const skillMatch = _taskSkillMatch(t, _activeSkills());
    return `<div class="v3tb-card ${t.isExpired?'expired':''}" ${skillMatch ? 'style="border-color:var(--c-green)"' : ''} onclick="window.__v3tb.open(${jsq(t.txid)})">
      <div class="v3tb-head">
        <div style="flex:1;min-width:0">
          <span class="v3tb-badge ${flagClr}">[${esc(t.flag)}] ${esc(t.cat)}</span>
          ${skillMatch ? `<span class="v3tb-badge green" title="Matches a skill in your active profile" style="margin-left:6px">🎯 skill match</span>` : ''}
          ${t.geo ? `<span style="font-size:10px;color:var(--c-text3);margin-left:6px">📍${esc(t.geo)}</span>` : ''}
        </div>
        <div class="v3tb-sats ${t.sats?'':'zero'}">${t.sats ? fmtSats(t.sats) : '0'} <span style="font-size:10px;font-weight:400">sats</span></div>
      </div>
      <div class="v3tb-title">${esc(t.body?.slice(0,120) || '(no description)')}</div>
      <div class="v3tb-meta" style="margin-top:6px">
        ${t.ttl ? `<span>TTL ${fmtTTL(t.ttl)}</span>` : ''}
        ${exp}
        ${t.ts ? `<span>${ago(t.ts*1000)}</span>` : ''}
        <span style="font-family:monospace;font-size:9px;color:var(--c-text3)">${esc(t.txid?.slice(0,10))}…</span>
      </div>
    </div>`;
  }

  /* ── Task detail ─────────────────────────────────────────────────────────── */
  function _renderDetail(t) {
    const addr = myAddr();
    const flagClr = { SYNC:'orange',ASYNC:'orange',ESCROW:'orange',ZERO:'gray' }[t.flag] || '';
    const isMine = !!addr && _isMyTaskSync(t);
    const myBid = _myBids.find(b => b.taskTxid === t.txid);

    return `<div class="v3tb-detail">
      <button class="v3tb-btn ghost" onclick="window.__v3tb.closeDetail()" style="margin-bottom:14px">← Back</button>
      <div class="v3tb-detail-head">
        <div>
          <span class="v3tb-badge ${flagClr}">[${esc(t.flag)}] ${esc(t.cat)}</span>
          ${t.geo ? `<span style="font-size:11px;color:var(--c-text3);margin-left:6px;cursor:pointer" onclick="window.__v3tb.showOnMap(${jsq(t.txid)})">📍${esc(t.geo)}</span>` : ''}
        </div>
        <div class="v3tb-detail-sats ${t.sats?'':'zero'}">${t.sats ? fmtSats(t.sats)+' sats' : 'No reward'}</div>
      </div>
      <div class="v3tb-detail-body">${_linkifyTags(esc(t.body || '(no description)'))}</div>
      ${t.geo ? `<div id="v3tb-minimap" style="height:150px;border:1px solid var(--c-border,#30363d);border-radius:8px;overflow:hidden;margin-bottom:12px"></div>` : ''}
      <div class="v3tb-kv">
        ${t.ttl ? `<div class="v3tb-kv-row"><span class="v3tb-kv-key">TTL</span><span class="v3tb-kv-val">${fmtTTL(t.ttl)} ${t.isExpired?'(expired)':''}</span></div>` : ''}
        ${t.resultAddr ? `<div class="v3tb-kv-row"><span class="v3tb-kv-key">Poster</span><span class="v3tb-kv-val">${bc()?.profiles?.chipHtml?.(t.resultAddr,{size:14})||esc(t.resultAddr)}</span></div>` : ''}
        ${t.txid ? `<div class="v3tb-kv-row"><span class="v3tb-kv-key">TX</span><span class="v3tb-kv-val"><a href="https://whatsonchain.com/tx/${esc(t.txid)}" target="_blank" rel="noopener" style="color:var(--c-accent)">${esc(t.txid)}</a></span></div>` : ''}
      </div>

      ${myBid ? `<div style="background:rgba(34,197,94,.08);border:1px solid rgba(34,197,94,.2);border-radius:8px;padding:10px 14px;font-size:12px;color:var(--c-green);margin-bottom:12px">
        ✓ You bid ${fmtSats(myBid.sats)} sats on this task
      </div>` : ''}

      ${!addr ? `<div style="color:var(--c-text3);font-size:13px">Connect wallet to take actions.</div>` : ''}

      ${addr && !isMine && !t.isExpired ? `
        <div id="v3tb-bid-wrap">
          <div class="v3tb-actions">
            <button class="v3tb-btn pri" onclick="window.__v3tb.showBidForm()">📨 Submit Bid</button>
            ${t.geo ? `<button class="v3tb-btn ghost" onclick="window.__v3tb.showOnMap(${jsq(t.txid)})">🗺 Map</button>` : ''}
            <button class="v3tb-btn ghost" onclick="window.__v3tb.copyLink(${jsq(t.txid)})">🔗 Copy Link</button>
          </div>
          <div id="v3tb-bid-form-area"></div>
        </div>` : ''}

      ${addr && isMine ? _renderBidsSection(t) : ''}

      ${addr && isMine ? `
        <div class="v3tb-actions">
          <button class="v3tb-btn sec" onclick="window.__v3tb.acceptTask(${jsq(t.txid)})">✅ Accept Result</button>
          <button class="v3tb-btn warn" onclick="window.__v3tb.rejectTask(${jsq(t.txid)})">🔄 Request Revision</button>
          <button class="v3tb-btn danger" onclick="window.__v3tb.disputeTask(${jsq(t.txid)})">⚠️ Open Dispute</button>
          ${t.geo ? `<button class="v3tb-btn ghost" onclick="window.__v3tb.showOnMap(${jsq(t.txid)})">🗺 Map</button>` : ''}
          <button class="v3tb-btn ghost" onclick="window.__v3tb.copyLink(${jsq(t.txid)})">🔗 Copy Link</button>
        </div>` : ''}
    </div>`;
  }

  // Detail mini-map (map-core mountMiniMap — plan Phase 4): one pin + open-on-big-map.
  async function _mountDetailMiniMap() {
    const t = _detail;
    const el = document.getElementById('v3tb-minimap');
    if (!t?.geo || !el) return;
    const mc = await _ensureMapCore();
    if (!mc?.mountMiniMap || !document.getElementById('v3tb-minimap')) return;
    if (_miniMap) { try { _miniMap.destroy(); } catch {} _miniMap = null; }
    _miniMap = mc.mountMiniMap(el, {
      geohash: String(t.geo).toLowerCase(),
      item: { kind: 'need', cat: 'Jobs', sats: t.sats },
      onOpen: () => window.__v3tb.showOnMap(t.txid),
    });
  }

  // overlay_roadmap.md #8 — buyer-only reclaim once the MultiSigEscrow
  // refundDeadline block height has passed. Real-spend executor lives in
  // scrypt-lib.js (multisigescrow.refunddeadline), verified on mainnet 2026-06-11.
  function _renderRefundButton(t) {
    const esc_ = _escrowState(t.txid);
    if (!esc_ || esc_.buyerAddr !== myAddr()) return '';
    if (!_currentHeight || !esc_.deadline || _currentHeight < esc_.deadline) return '';
    return ` <button class="v3tb-btn warn" style="font-size:11px;padding:3px 10px" onclick="window.__v3tb.refundEscrow(${jsq(t.txid)})">⏰ Refund (deadline passed)</button>`;
  }

  /* ── Bids received (poster view) ────────────────────────────────────────── */
  function _renderBidsSection(t) {
    if (_loadingBids) return `<div class="v3tb-divider"></div><div class="v3tb-empty">Loading bids…</div>`;
    if (!_taskBids.length) return `<div class="v3tb-divider"></div><div class="v3tb-empty">No bids yet.</div>`;
    // BUG #35: fall back to the persisted record whenever the in-memory
    // t._hiredAddr is empty (fresh page load / remounted task object) —
    // see _hiredState above.
    const hired = t._hiredAddr || _hiredState(t.txid)?.bidderAddr || '';
    return `<div class="v3tb-divider"></div>
      <div style="font-size:13px;font-weight:700;margin-bottom:10px;color:var(--c-text)">📨 Bids received (${_taskBids.length})</div>
      <div class="v3tb-list">${_taskBids.map(b => `
        <div class="v3tb-card" style="cursor:default">
          <div class="v3tb-head">
            <div style="font-size:11px;color:var(--c-text2)">${bc()?.profiles?.chipHtml?.(b.bidderAddr,{size:14})||esc(b.bidderAddr)}</div>
            <div class="v3tb-sats ${b.sats?'':'zero'}">${b.sats ? fmtSats(b.sats)+' sats' : 'no reward'}</div>
          </div>
          <div class="v3tb-meta" style="margin-top:6px">
            <span>${b.ts ? ago(b.ts*1000) : ''}</span>
            <span class="v3tb-badge" title="Counted from the records of customers who accepted the work" data-rep="${esc(b.bidderAddr)}">…</span>
            <span style="font-family:monospace;color:var(--c-text3)">${esc(b.txid?.slice(0,12))}…</span>
            ${hired === b.bidderAddr
              ? `<span class="v3tb-badge green">✓ Hired</span>
                 ${_escrowState(t.txid) ? `<span class="v3tb-badge" style="font-family:monospace">🔒 ${esc(_escrowState(t.txid).instanceId.slice(0,10))}…</span>${_renderRefundButton(t)}` : `<button class="v3tb-btn sec" style="font-size:11px;padding:3px 10px" onclick="window.__v3tb.lockEscrow(${jsq(b.bidderAddr)})">🔒 Lock in Escrow</button>`}`
              : `<button class="v3tb-btn sec" style="font-size:11px;padding:3px 10px" onclick="window.__v3tb.hireBidder(${jsq(b.bidderAddr)},${jsq(b.txid)})">🤝 Hire</button>`}
          </div>
        </div>`).join('')}</div>`;
  }

  /* ── Create task form ────────────────────────────────────────────────────── */
  function _renderCreateForm() {
    const cats = ['TASK','JOB','QUERY','SERVICE','DESIGN','DEV','WRITING','RESEARCH','OTHER'];
    const flags = ['OPEN','SYNC','ASYNC','ESCROW','ZERO'];
    return `<div class="v3tb-create-form">
      <div style="font-size:15px;font-weight:700;margin-bottom:14px;color:var(--c-text)">Post a Task</div>
      <div style="display:flex;flex-direction:column;gap:12px">
        <div>
          <label style="font-size:12px;font-weight:600;color:var(--c-text2);display:block;margin-bottom:5px">Description *</label>
          <textarea id="v3tb-new-body" class="v3tb-inp v3tb-ta" placeholder="What do you need done? Be specific."></textarea>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <div style="flex:1;min-width:120px">
            <label style="font-size:12px;font-weight:600;color:var(--c-text2);display:block;margin-bottom:5px">Category</label>
            <select id="v3tb-new-cat" class="v3tb-inp" style="width:100%">
              ${cats.map(c=>`<option>${c}</option>`).join('')}
            </select>
          </div>
          <div style="flex:1;min-width:120px">
            <label style="font-size:12px;font-weight:600;color:var(--c-text2);display:block;margin-bottom:5px">Type</label>
            <select id="v3tb-new-flag" class="v3tb-inp" style="width:100%">
              ${flags.map(f=>`<option>${f}</option>`).join('')}
            </select>
          </div>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <div style="flex:1;min-width:120px">
            <label style="font-size:12px;font-weight:600;color:var(--c-text2);display:block;margin-bottom:5px">Reward (sats)</label>
            <input id="v3tb-new-sats" type="number" class="v3tb-inp" value="0" placeholder="0"/>
          </div>
          <div style="flex:1;min-width:120px">
            <label style="font-size:12px;font-weight:600;color:var(--c-text2);display:block;margin-bottom:5px">TTL (seconds)</label>
            <input id="v3tb-new-ttl" type="number" class="v3tb-inp" value="86400" placeholder="86400"/>
          </div>
        </div>
        <div>
          <label style="font-size:12px;font-weight:600;color:var(--c-text2);display:block;margin-bottom:5px">Geo (optional)</label>
          <input id="v3tb-new-geo" class="v3tb-inp" placeholder="6-8 char geohash" style="max-width:160px"/>
        </div>
        <div style="display:flex;align-items:center;gap:7px">
          <input type="checkbox" id="v3tb-new-free"/>
          <label for="v3tb-new-free" style="font-size:12px;color:var(--c-text2);cursor:pointer">⚡ Free post (signed + broadcast immediately — not on #TASKBOARD until promoted)</label>
        </div>
        <!-- BUG #14 fix (2026-08-30): the old copy ("ephemeral", "draft/announce
             cheaply first") read like a cheap, reversible, local-only scratchpad
             you could discard before committing. bc.freepost.publish() actually
             signs, PoW-mines and sends this over the relay to other peers the
             moment you click Post — a real broadcast, not a draft — and neither
             this client nor infra/lib/freepost.mjs offers any way to retract or
             delete it afterward. Corrected the wording to say that plainly;
             adding real retract capability is out of scope for this fix. -->
        <div style="font-size:11px;color:var(--c-text3)">No sats needed, but this is signed and sent to the relay network the instant you post — it cannot be edited or un-sent afterward. It just won't show up on #TASKBOARD, or be visible to bidders, until you promote it to chain.</div>
      </div>
      <div style="display:flex;gap:10px;align-items:center;margin-top:14px;flex-wrap:wrap">
        <button class="v3tb-btn pri" onclick="window.__v3tb.postTask()">📤 Post to #TASKBOARD</button>
        <button class="v3tb-btn ghost" onclick="window.__v3tb.tab('browse')">Cancel</button>
        <div id="v3tb-post-status" class="v3tb-status"></div>
      </div>
    </div>`;
  }

  /* ── API ────────────────────────────────────────────────────────────────── */
  // BUG #26 (found live, deploy-verification round): this used to be
  // `window.__v3tb = {...}` directly — a top-level statement that only runs
  // ONCE, the first time this script is ever loaded/executed. shell.js's
  // module loader caches already-loaded module scripts and does not
  // re-inject/re-run them on a second mount() (correct, standard behavior —
  // every sibling module with a similar window.__v3xx API namespace, e.g.
  // dns.js's __v3dns, profile.js's __v3pf, social.js's __v3so, reassigns its
  // namespace INSIDE mount() for exactly this reason; taskboard.js was the
  // only one that didn't). unmount() below does `delete window.__v3tb` on
  // every navigation away — so after the very first time a user leaves Task
  // Board and comes back (any sidebar click, opening Outbox, anything),
  // window.__v3tb stayed permanently undefined for the rest of the tab's
  // life. The module still rendered real, correct-looking data (mount()
  // itself works fine), but every single onclick handler in the whole
  // module — Browse/Mine/My Bids/Post Task tabs, status/category filters,
  // opening a task, Submit Bid, Accept/Reject/Dispute, Copy Link, all of
  // it — silently threw "Cannot read properties of undefined (reading
  // '...')" and did nothing, with zero visible error to the user. Live-
  // reproduced deterministically via window.__v3.nav('outbox') then
  // window.__v3.nav('taskboard') — confirmed severe: the entire module goes
  // dead on any revisit, not just one feature. Fixed the same way the
  // sibling modules already do it: this object is now a plain const, and
  // mount() (below) does `window.__v3tb = _v3tbApi;` as its first line, so
  // the namespace is live again on every single mount, not just the first.
  /**
   * Compose the TK record + its anchors from a plain field object.
   *
   * Extracted from postTask() (2026-09-12, MCP write-path): postTask reads
   * the Post-Task form, mcpBuildDraft (bottom of this file) receives fields
   * from the assistant, and both MUST produce the identical record and
   * anchor set — so the computation lives here once. Anchor derivation stays
   * on bc.util.geoAnchor / bc.util.tagAnchorOutputs, never a reimplementation.
   *
   * Reads no DOM and no module state, so a headless caller and a form click
   * produce the same draft. Returns { error } instead of throwing so both
   * callers can surface it their own way.
   */
  async function _tbComposeTask({ body, cat = 'TASK', flag = 'OPEN', sats = 0, ttl = 86400, geo = '' } = {}) {
    const text = String(body || '').trim();
    if (!text) return { error: 'Description required' };
    const addr = myAddr();
    if (!addr) return { error: 'Connect wallet' };
    const satsN = parseInt(sats) || 0;
    const ttlN = parseInt(ttl) || 86400;
    const geoS = String(geo || '').trim();
    const catS = String(cat || 'TASK');
    const id = 'tk_' + Date.now().toString(36);
    // Derive resultAddr (where TR/TS responses come)
    let resultAddr = addr;
    const wif = bc()?.wallet?.getWif?.();
    if (wif && bc()?.v2keys) {
      try { const k = await bc().v2keys.deriveChildKey(wif, ':task_' + id + ':result'); resultAddr = k.address || addr; } catch {}
    }
    const record = `TK|${id}|[${flag}] ${catS}|${text}|${satsN}|${ttlN}|${resultAddr}|${geoS}`;
    const anchors = ['#TASKBOARD', '#MARKET'];
    if (geoS) {
      // geo4 + geo2 (symmetry with GP posts — without geo2 the map's coarse
      // zoom-out scan can't see tasks at all; plan Phase 0.3)
      const [ga4, ga2] = await Promise.all([
        bc()?.util?.geoAnchor?.(geoS.slice(0, 4)),
        bc()?.util?.geoAnchor?.(geoS.slice(0, 2)),
      ]);
      if (ga4) anchors.push(ga4);
      if (ga2 && ga2 !== ga4) anchors.push(ga2);
    }
    // #tags in the body → 1-sat tagAnchor/tagGeoAnchor outputs (+ monthly TAGREG)
    try {
      const tagAddrs = await bc()?.util?.tagAnchorOutputs?.(text, geoS);
      (tagAddrs || []).forEach(a => { if (a && !anchors.includes(a)) anchors.push(a); });
    } catch {}
    anchors.push('#' + catS.toUpperCase());
    return { id, record, anchors, sats: satsN, body: text };
  }

  const _v3tbApi = {
    // BUG #29 fix (cosmetic half): was _renderBody(), which only repaints
    // #v3tb-body — the tab strip itself (with the .on active-pill class) is
    // only produced by _render(), so switching tabs never moved the visible
    // highlight even though the content underneath was correctly switching.
    // BUG #30 fix: persist the chosen tab (bc.store) so it survives
    // navigating away and back — see the matching comment in mount().
    tab(t) { _tab = t; _detail = null; try { bc()?.store?.set?.('bc_v3_tb_tab', t); } catch {} if (t==='browse'&&!_allTasks.length&&!_loading) { _loadTasks(); return; } _render(); },
    async promoteFreeTask(eh) {
      try { await bc()?.freepost?.promote?.(eh); } catch {}
      _renderBody();
    },
    reload()   { _loadTasks(true); },
    setFilter(v, type) { if(type==='cat') _catFilter=v; else _statusFilter=v; _renderBody(); },
    toggleSkillsOnly() { _skillsOnly = !_skillsOnly; _renderBody(); },
    openTag(t) {
      // #tag chip anywhere → the canonical tag-view lives in discover (matrix 1.4)
      _ctx?.navigate?.('discover', ['tag', String(t || '').toLowerCase()]);
    },
    clearScope() {
      _geoFilter = ''; _tagFilter = '';
      _ctx?.setParams?.([]);
      _allTasks = [];
      _loadTasks();
    },
    openScopeMap() {
      if (_geoFilter) _ctx?.navigate?.('discover', ['geo', _geoFilter]);
      else if (_tagFilter) _ctx?.navigate?.('discover', ['tag', _tagFilter]);
      else _ctx?.navigate?.('discover');
    },
    showOnMap(txid) {
      const t = _allTasks.find(x => x.txid === txid) || _detail;
      if (t?.txid) _ctx?.navigate?.('discover', ['item', t.txid]);
      else if (t?.geo) _ctx?.navigate?.('discover', ['geo', String(t.geo).slice(0, 4)]);
    },

    open(txid) {
      const t = _allTasks.find(x=>x.txid===txid);
      if (!t) return;
      _detail = t;
      _taskBids = [];
      _ctx?.setParams?.([t.txid]);
      _renderBody();
      // Kick off the derived-address check (async — deriveChildKey isn't
      // instant) so _isMyTaskSync's cache is warm for the NEXT render; the
      // synchronous txHistory fallback already covers the common "I posted
      // this in my own browser" case immediately, this just widens coverage
      // to derivation-confirmed matches (e.g. after a page reload, once
      // txHistory itself is gone but the wif can still re-derive the same
      // per-task address).
      if (t.id && !_taskMineCache.has(t.id)) {
        _deriveTaskResultAddr(t.id).then((addr) => {
          if (addr && t.resultAddr === addr && _detail === t) {
            _renderBody();
            // BUG #32 fix: ownership confirmed only via this async derivation
            // (e.g. a fresh tab / deep link where in-memory txHistory hasn't
            // been rebuilt yet, so the synchronous _isMyTaskSync check below
            // missed it) used to just re-render the owner-only action buttons
            // and stop there — _loadBidsForTask was never called a second
            // time, so real bids already on-chain for this task silently
            // never appeared ("No bids yet" forever, even though the poster
            // action buttons correctly showed up once derivation landed).
            if (!_taskBids.length && !_loadingBids) _loadBidsForTask(t);
          }
        }).catch(() => {});
      }
      if (_isMyTaskSync(t)) _loadBidsForTask(t);
    },
    async openBid(txid) {
      const bid = _myBids.find(b=>b.txid===txid);
      if (!bid) return;
      const task = _allTasks.find(t=>t.txid===bid.taskTxid);
      if (task) { _detail = task; _ctx?.setParams?.([task.txid]); _renderBody(); return; }
      // BUG #29 fix: a My Bids card only ever looked the task up in the
      // already-fetched _allTasks list — if that task wasn't in it (worker
      // snapshot hadn't picked it up yet, a different wallet's Browse fetch
      // simply hadn't included it, etc.) the click silently did nothing, no
      // error, no feedback. Reuse the same fetch-by-txid path /taskboard/<txid>
      // deep links already use instead of giving up.
      const area = document.getElementById('v3tb-body');
      if (area) area.insertAdjacentHTML('afterbegin', `<div id="v3tb-openbid-status" class="v3tb-status">Loading task…</div>`);
      await _handleDeepLink(bid.taskTxid);
      if (_detail) { _ctx?.setParams?.([_detail.txid]); }
      _renderBody();
    },
    closeDetail() { _detail = null; _ctx?.setParams?.([]); _renderBody(); },

    showBidForm() {
      const area = document.getElementById('v3tb-bid-form-area');
      if (!area) return;
      area.innerHTML = `<div class="v3tb-bid-form">
        <label>Your bid (sats)</label>
        <input id="v3tb-bid-sats" type="number" class="v3tb-inp" value="0" style="width:140px;margin-bottom:8px"/>
        <label style="margin-top:8px">Message (optional)</label>
        <textarea id="v3tb-bid-msg" class="v3tb-inp v3tb-ta" placeholder="Briefly describe your approach…"></textarea>
        <div style="display:flex;gap:8px;margin-top:10px;align-items:center">
          <button class="v3tb-btn pri" onclick="window.__v3tb.submitBid()">Submit Bid →</button>
          <div id="v3tb-bid-status" class="v3tb-status"></div>
        </div>
      </div>`;
    },

    async submitBid() {
      const st = s => { const el=document.getElementById('v3tb-bid-status'); if(el){el.textContent=s;el.className='v3tb-status '+(s.startsWith('✓')?'ok':'err');} };
      const sats = parseInt(document.getElementById('v3tb-bid-sats')?.value) || 0;
      const msg  = document.getElementById('v3tb-bid-msg')?.value?.trim() || '';
      const t = _detail; if (!t) return;
      const addr = myAddr(); if (!addr) { st('Connect wallet'); return; }
      const bidId = 'tr_' + Date.now().toString(36);
      // TR|id|taskTxid|myAddr|sats  (optionally |msg if protocol supports)
      const record = `TR|${bidId}|${t.txid}|${addr}|${sats}`;
      try {
        await bc()?.outbox?.addDraft?.({
          id: bidId, label: `Bid on task: ${t.body?.slice(0,40)}`,
          record, anchors: ['#TASKBOARD', `#tk_${t.txid.slice(0,12)}`],
          source: 'v3-taskboard', meta: { taskTxid: t.txid },
        });
        st('✓ Bid queued → Outbox');
        _myBids.push({ txid: null, id: bidId, taskTxid: t.txid, bidderAddr: addr, sats, ts: Math.floor(Date.now()/1000) });
        setTimeout(() => { document.getElementById('v3tb-bid-form-area').innerHTML=''; _renderBody(); }, 1200);
      } catch(e) { st('Error: '+(e?.message||e)); }
    },

    async hireBidder(bidderAddr, bidTxid) {
      const t = _detail; if (!t) return;
      // BUG #37 (52-long-tour-bugs.md): this used to create a brand-new TC2
      // draft on every single call, with no check for an existing hire
      // already targeting this bidder — found live as 3 separate real,
      // independently-broadcast "Hire bidder" drafts for the exact same
      // bidTxid, 15-30min apart (the button kept looking un-clicked because
      // of BUG #35, just above). Short-circuit if this exact bidder is
      // already hired for this task, checking both the in-memory flag and
      // the now-persisted record (_hiredState) so it still catches a hire
      // that happened in an earlier tab session. Hiring a DIFFERENT bidder
      // on the same task is a real, intentional re-decision and still goes
      // through — this only blocks the accidental-duplicate-click case.
      const already = t._hiredAddr || _hiredState(t.txid)?.bidderAddr || '';
      if (already && already === bidderAddr) {
        t._hiredAddr = bidderAddr;
        _toast('Already hired — no duplicate draft queued');
        _renderBody();
        return;
      }
      const id = 'tc2_' + Date.now().toString(36);
      // TC2|hire — assigns the task to a bidder. Lightweight on-chain breadcrumb;
      // the actual reward TX/escrow (see overlay_roadmap.md #1) is a separate step.
      const record = `TC2|${id}|${JSON.stringify({ decision:'hire', task_id:t.txid, bidTxid, bidderAddr, ts:Math.floor(Date.now()/1000) })}`;
      await bc()?.outbox?.addDraft?.({ id, label:`Hire bidder for: ${t.body?.slice(0,30)}`, record, anchors:['#TASKBOARD',`#tk_${t.txid.slice(0,12)}`], source:'v3-taskboard', meta:{ taskTxid:t.txid, bidderAddr } });
      t._hiredAddr = bidderAddr;
      _saveHiredState(t.txid, { bidderAddr, bidTxid, draftId: id, hiredAt: Date.now() });
      _renderBody();
      _toast('TC2 Hire queued → Outbox');
    },

    // overlay_roadmap.md #1 Phase 2 — deploy a MultiSigEscrow instance for the
    // hired bidder. Funds flow: confirmPayment (buyer+arbiters, no executor yet
    // → SC|I intent only) or refundDeadline (buyer-only sig, real spend possible).
    async lockEscrow(sellerAddr) {
      const t = _detail; if (!t) return;
      if (_escrowState(t.txid)) { _toast('Escrow already locked for this task.'); return; }
      const buyerAddr = myAddr(); if (!buyerAddr) { _toast('Connect wallet'); return; }

      const lib = await _ensureScryptLib();
      if (!lib) { _toast('Failed to load scrypt-lib'); return; }
      if (lib.init) lib.init(bc());
      const adapter = await _ensureEscrowAdapter();
      if (!adapter) { _toast('Failed to load MultiSigEscrow adapter'); return; }

      const buyerPkh  = lib.addrToPkh ? lib.addrToPkh(buyerAddr) : lib.getWalletContext().pkh;
      const sellerPkh = lib.addrToPkh ? lib.addrToPkh(sellerAddr) : null;
      if (!sellerPkh) { _toast('Could not derive seller pkh (addrToPkh missing)'); return; }

      const arbInput = await _promptAsync(
        'Arbiter pubkeys (3, comma-separated, hex compressed 33-byte each).\n' +
        'Leave blank to use the buyer (you) as all 3 arbiters (no-keeper fallback — only refundDeadline/buyer sig is needed for the happy path).'
      );
      let arbiters;
      if (arbInput && arbInput.trim()) {
        arbiters = arbInput.split(',').map(s => s.trim()).filter(Boolean);
        if (arbiters.length !== 3) { _toast('Need exactly 3 arbiter pubkeys'); return; }
      } else {
        const myPub = lib.getWalletContext().pubkey;
        if (!myPub) { _toast('No pubkey available for default arbiters'); return; }
        arbiters = [myPub, myPub, myPub];
      }

      const deadlineInput = await _promptAsync('Refund deadline — block height after which buyer can refundDeadline (default: current+1000):', '');
      let deadline = parseInt(deadlineInput) || 0;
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
      } catch (e) { _toast('Failed to build locking script: ' + (e?.message||e)); return; }

      let fundingTxid = '', fundingVout = 0;
      try {
        const utxos = await bc()?.bsv?.fetchUtxos?.(buyerAddr);
        const funding = (utxos||[]).sort((a,b)=>Number(b.satoshis||0)-Number(a.satoshis||0))[0];
        if (funding) { fundingTxid = funding.txid||''; fundingVout = funding.vout||0; }
      } catch {}

      const index = lib.buildDeployIndex({
        adapter, contractName: 'MultiSigEscrow', ownerPkh: buyerPkh,
        initState: ctorArgs, lockingScriptHex: lockingScript,
        boardId: '', nodeId: '', fundingTxid, fundingVout,
      });

      const sats = num(t.sats) || 1;
      const id = 'scd_' + Date.now().toString(36);
      const draft = {
        id, type: 'scrypt_deploy',
        label: `Lock escrow for: ${t.body?.slice(0,30)}`,
        record: index.record,
        anchors: Array.from(new Set([...index.anchors, `#tk_${t.txid.slice(0,12)}`])),
        contract: 'MultiSigEscrow',
        initState: ctorArgs,
        lockingScriptHex: lockingScript,
        satoshis: sats, sats,
        source: 'v3-taskboard',
        meta: { contractName:'MultiSigEscrow', templateId: index.templateId, instanceId: index.instanceId,
                stateHash: index.stateHash, contractVout: 0, protocol: 'SC|D|1', taskTxid: t.txid, sellerAddr, buyerAddr },
      };
      await bc()?.outbox?.addDraft?.(draft);
      _saveEscrowState(t.txid, { instanceId: index.instanceId, draftId: id, sellerAddr, buyerAddr, deadline, sats, ts: Math.floor(Date.now()/1000) });
      _renderBody();
      _toast(`MultiSigEscrow deploy queued → Outbox (${sats} sats).\nApprove to broadcast.\n\nAnchors: ${draft.anchors.join(', ')}`);
    },

    // overlay_roadmap.md #8 — buyer reclaims the locked escrow once the
    // refundDeadline block height has passed. Real-spend executor verified
    // on mainnet 2026-06-11 (deploy ce035e9e…, refund a6fbfba9e7c2…).
    async refundEscrow(taskTxid) {
      const t = _allTasks.find(x=>x.txid===taskTxid) || _detail; if (!t) return;
      const esc_ = _escrowState(t.txid); if (!esc_) { _toast('No escrow found for this task.'); return; }
      const buyerAddr = myAddr(); if (!buyerAddr || buyerAddr !== esc_.buyerAddr) { _toast('Connect the buyer wallet to refund this escrow.'); return; }

      let instanceTxid = '';
      try { instanceTxid = bc()?.txHistory?.list?.()?.find?.(x => x.id === esc_.draftId)?.txid || ''; } catch {}
      if (!instanceTxid) { _toast('Escrow deploy TX not found in history yet — wait for it to confirm.'); return; }

      const lib = await _ensureScryptLib();
      if (!lib) { _toast('Failed to load scrypt-lib'); return; }
      if (lib.init) lib.init(bc());
      const adapter = await _ensureEscrowAdapter();
      if (!adapter) { _toast('Failed to load MultiSigEscrow adapter'); return; }

      const buyerPkh = lib.addrToPkh ? lib.addrToPkh(buyerAddr) : lib.getWalletContext().pkh;
      const draft = lib.createSpendDraft({
        adapter, contractName: 'MultiSigEscrow', method: 'refundDeadline',
        params: {}, instanceTxid,
        contractUtxo: { txid: instanceTxid, vout: 0, satoshis: esc_.sats || 1500 },
        actorPkh: buyerPkh,
        meta: { source: 'v3-taskboard', taskTxid: t.txid, locktime: esc_.deadline },
        label: `Refund escrow for: ${t.body?.slice(0,30)}`,
      });
      draft.anchors = Array.from(new Set([...(draft.anchors||[]), `#tk_${t.txid.slice(0,12)}`]));
      await bc()?.outbox?.addDraft?.(draft);
      _toast('MultiSigEscrow refundDeadline queued → Outbox.\nApprove to broadcast (real on-chain spend).');
    },

    async acceptTask(txid) {
      const t=_detail||_allTasks.find(x=>x.txid===txid); if(!t) return;
      const id='tc2_'+Date.now().toString(36);
      const bidderAddr = t._hiredAddr || _hiredState(t.txid)?.bidderAddr || '';      // who did it: this is what their next customers will see
      const record=`TC2|${id}|${JSON.stringify({decision:'accept',task_id:t.txid,...(bidderAddr?{bidderAddr}:{}),ts:Math.floor(Date.now()/1000)})}`;
      await bc()?.outbox?.addDraft?.({ id, label:'Accept task result: '+t.body?.slice(0,30), record, anchors:['#TASKBOARD',`#tk_${t.txid.slice(0,12)}`,...(bidderAddr?['#worker_'+bidderAddr]:[])], source:'v3-taskboard', meta:{taskTxid:t.txid} });

      // overlay_roadmap.md #1 — if an escrow instance is linked to this task,
      // queue an SC|I intent breadcrumb for confirmPayment (no real-spend
      // executor exists for MultiSigEscrow.confirmPayment yet — honesty
      // boundary: breadcrumb only, mirrors v3-contracts.js callContractMethod).
      const esc_ = _escrowState(t.txid);
      if (esc_) {
        try {
          const lib = await _ensureScryptLib();
          if (lib?.init) lib.init(bc());
          const adapter = await _ensureEscrowAdapter();
          if (lib && adapter) {
            let instanceTxid = '';
            try { instanceTxid = bc()?.txHistory?.list?.()?.find?.(x => x.id === esc_.draftId)?.txid || ''; } catch {}
            const callIndex = lib.buildCallIndex({
              adapter, contractName: 'MultiSigEscrow', method: 'confirmPayment',
              actorPkh: lib.addrToPkh ? lib.addrToPkh(myAddr()) : '',
              instanceTxid, params: {}, recordKind: 'I',
            });
            const cid = 'sci_' + Date.now().toString(36);
            await bc()?.outbox?.addDraft?.({
              id: cid, label: `Escrow confirmPayment intent: ${t.body?.slice(0,24)}`,
              record: callIndex.record,
              anchors: Array.from(new Set([...callIndex.anchors, `#tk_${t.txid.slice(0,12)}`])),
              source: 'v3-taskboard', meta: { taskTxid: t.txid, instanceTxid, ...esc_ },
            });
          }
        } catch {}
      }

      _toast('TC2 Accept queued → Outbox');
    },

    async rejectTask(txid) {
      const t=_detail||_allTasks.find(x=>x.txid===txid); if(!t) return;
      const reason=(await _promptAsync('Revision note (optional):')) || '';
      const id='tc2_'+Date.now().toString(36);
      const record=`TC2|${id}|${JSON.stringify({decision:'revision_requested',task_id:t.txid,note:reason,ts:Math.floor(Date.now()/1000)})}`;
      await bc()?.outbox?.addDraft?.({ id, label:'Request revision: '+t.body?.slice(0,30), record, anchors:['#TASKBOARD',`#tk_${t.txid.slice(0,12)}`], source:'v3-taskboard', meta:{taskTxid:t.txid} });
      _toast('TC2 Revision queued → Outbox');
    },

    async disputeTask(txid) {
      const t=_detail||_allTasks.find(x=>x.txid===txid); if(!t) return;
      const reason=(await _promptAsync('Dispute reason:')) || 'quality';
      const id='dr2_'+Date.now().toString(36);
      const record=`DR2|${id}|${JSON.stringify({task_id:t.txid,reason,requestedAction:'revision',ts:Math.floor(Date.now()/1000)})}`;
      await bc()?.outbox?.addDraft?.({ id, label:'Dispute task: '+t.body?.slice(0,30), record, anchors:['#TASKBOARD',`#tk_${t.txid.slice(0,12)}`], source:'v3-taskboard', meta:{taskTxid:t.txid} });
      _toast('DR2 Dispute queued → Outbox');
    },

    async postTask() {
      const st = s => { const el=document.getElementById('v3tb-post-status'); if(el){el.textContent=s;el.className='v3tb-status '+(s.startsWith('✓')?'ok':'err');} };
      const body=document.getElementById('v3tb-new-body')?.value?.trim(); if(!body){st('Description required');return;}
      const cat =document.getElementById('v3tb-new-cat')?.value||'TASK';
      const flag=document.getElementById('v3tb-new-flag')?.value||'OPEN';
      const sats=parseInt(document.getElementById('v3tb-new-sats')?.value)||0;
      const ttl =parseInt(document.getElementById('v3tb-new-ttl')?.value)||86400;
      const geo =document.getElementById('v3tb-new-geo')?.value?.trim()||'';
      if(!myAddr()){st('Connect wallet');return;}
      const composed = await _tbComposeTask({ body, cat, flag, sats, ttl, geo });
      if (composed.error) { st(composed.error); return; }
      const { id, record, anchors } = composed;
      const isFree = !!document.getElementById('v3tb-new-free')?.checked;
      try {
        if (isFree) {
          // Free post (free-posting-mesh-geoshard-plan.md Part A): signed envelope
          // over the relay, not a transaction — no bidding until promoted (bidders
          // resolve/escrow off a real txid, which an ephemeral task doesn't have yet).
          if (!bc()?.freepost) throw new Error('bc.freepost not available — reload and try again');
          await bc().freepost.publish(record, anchors);
          try { bc()?.track?.action?.('taskboard', 'taskboard.free'); } catch {}
          st('⚡ Published (free) — find it under Mine → ⚡ Free posts, promote it to chain when ready for bids.');
        } else {
          await bc()?.outbox?.addDraft?.({ id, label:'Post task: '+body.slice(0,40), record, anchors, sats, source:'v3-taskboard', meta:{taskId:id} });
          st('✓ Task queued → Outbox');
        }
        setTimeout(()=>{ _tab='mine'; _detail=null; _renderBody(); },1500);
      } catch(e){st('Error: '+(e?.message||e));}
    },

    copyLink(txid) {
      const url=`${location.origin||'https://1bitclaw.com'}/e/${txid}`;
      try{navigator.clipboard?.writeText?navigator.clipboard.writeText(url):document.execCommand('copy',false,url);}catch{}
    },
  };

  function _renderBody() {
    const body=document.getElementById('v3tb-body');
    if(!body){_render();return;}
    body.innerHTML=_renderTab(); _showReputation();
    if (_detail?.geo) _mountDetailMiniMap();
  }

  /* ── Deep link: open task by txid ────────────────────────────────────────── */
  async function _handleDeepLink(txid) {
    let t = _allTasks.find(x => x.txid === txid);
    if (!t) {
      try {
        const tx = await bc()?.v2data?.fetchTx?.(txid);
        // _decodeOpReturn expects the FULL tx object (it walks tx.vout itself to
        // find the OP_RETURN output) — this used to pass a bare ASM string per
        // vout, which _decodeOpReturn can't read at all (txData.vout/.outputs on
        // a string is always undefined → always returns null), so /taskboard/<txid>
        // deep links never resolved a single task, ever (real bug, found
        // 2026-07-21 live-testing M7's post→bid flow).
        for (const vout of tx?.vout || []) {
          if ((vout.value??vout.satoshis??1)!==0) continue;
          const asm = vout.scriptPubKey?.asm||'';
          if (!asm.includes('OP_RETURN')) continue;
          const decoded = bc()?.v2data?._decodeOpReturn?.(tx);
          if (!decoded?.startsWith('TK|')) continue;
          t = _parseTK(decoded, txid, tx?.time); break;
        }
      } catch{}
    }
    if (t) {
      _detail = t; _taskBids = []; _allTasks.push(t);
      // Same isMine-derivation warmup as open() — a direct /taskboard/<txid>
      // deep link bypasses open() entirely, so without this the accept/
      // reject/dispute buttons would stay hidden even for the real poster
      // landing straight on their own task's URL.
      if (t.id && !_taskMineCache.has(t.id)) {
        _deriveTaskResultAddr(t.id).then((addr) => {
          if (addr && t.resultAddr === addr && _detail === t) {
            _renderBody();
            // BUG #32 fix: _handleDeepLink (the path a direct /taskboard/<txid>
            // URL always takes) never called _loadBidsForTask at all, under any
            // condition — unlike open(), it had no synchronous _isMyTaskSync
            // check either. Landing straight on your own task's URL (the exact
            // path a shared/bookmarked task link, or a browser refresh on the
            // detail view, takes) meant bids never loaded, period, regardless
            // of how ownership was ultimately confirmed. Load them now that
            // async derivation confirms this is the connected wallet's task.
            if (!_taskBids.length && !_loadingBids) _loadBidsForTask(t);
          }
        }).catch(() => {});
      }
      // Also cover the case where ownership is already sync-confirmable right
      // away (cache warm from a prior open() this session, or the wallet-
      // scoped txHistory fallback already matches) — mirrors open()'s own
      // synchronous call so a deep link doesn't wait on the async path
      // unnecessarily when it doesn't have to.
      if (_isMyTaskSync(t)) _loadBidsForTask(t);
    }
  }

  /* ── Module entry ────────────────────────────────────────────────────────── */
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['taskboard'] = {
    async mount(container, ctx) {
      window.__v3tb = _v3tbApi; // BUG #26 fix — see the comment above _v3tbApi's definition
      _injectCSS();
      _root=container; _bc=ctx?.bitclaw; _ctx=ctx;
      // BUG #30 fix: _tab used to be unconditionally reset to 'browse' on
      // every mount, so navigating away (e.g. to Outbox to confirm a send)
      // and back always silently lost whichever tab — Mine / My Bids / Post
      // Task — the user had open. Persist + restore it the same way
      // bookstore.js already does for its own tab (bc.store, survives both
      // remounts and full page reloads), falling back to 'browse' when
      // there's no saved value yet.
      _tab = bc()?.store?.get?.('bc_v3_tb_tab') || 'browse';
      _detail=null; _allTasks=[]; _myTasks=[]; _myBids=[]; _loading=false;
      _geoFilter=''; _tagFilter='';

      // Deep links: /taskboard/<txid> (detail) · /taskboard/geo/<hash> (district
      // feed) · /taskboard/tag/<name> (tag feed) — plan § 1.3
      const p = Array.isArray(ctx?.params) ? ctx.params : [];
      const deepRef = p[0] || null;
      if (deepRef && /^[0-9a-f]{64}$/i.test(deepRef)) {
        await _handleDeepLink(deepRef);
      } else if (deepRef === 'geo' && p[1]) {
        _geoFilter = String(p[1]).toLowerCase();
      } else if (deepRef === 'tag' && p[1]) {
        _tagFilter = (_bc?.util?.normalizeTag?.(p[1])) || String(p[1]).toLowerCase();
      }

      window.addEventListener('bc:profiles:chip', _onProfileChip);
      _render();
      if (!deepRef || _geoFilter || _tagFilter) _loadTasks();
    },
    unmount() {
      window.removeEventListener('bc:profiles:chip', _onProfileChip);
      if (_miniMap) { try { _miniMap.destroy(); } catch {} _miniMap = null; }
      _root=null; _bc=null; _ctx=null;
      delete window.__v3tb;
    },
    meta: {
      title:'Task Board', icon:'📋',
      deepLinks: { base:'/taskboard', params:['txid | geo <hash> | tag <name>'], example:'/taskboard/geo/w4rq' , soul: "# Taskboard Soul — v3-taskboard.js\n\n**Module:** `deploy/modules/v3-taskboard.js`  \n**ML manifest key:** `taskboard`\n\n## Concept\n\nTask marketplace: publish TK tasks and receive TR bids.\nBSV-native: every action is an on-chain TX with a minimal sats reward.\n\n## On-Chain Records\n\n```\nTK|id|[FLAG] CAT|body|sats|ttl|resultAddr|geo8  → #TASKBOARD + #tk_<id12> + geoAnchor(geo4/geo2) + tagAnchor(#tags)\nTR|id|bid|myAddr|sats                             → taskAnchor\n```\n\n## Task Lifecycle\n\n```\nOPEN → (bid/respond) → ASSIGNED → COMPLETED/DISPUTED\n         TR record           TC2|accept    DR2|dispute\n```\n\n## Deep Links\n\n```\n/taskboard/<txid>        → open a specific task\n/taskboard/geo/<hash>    → district task feed (bc.data.fetch market {geo})\n/taskboard/tag/<name>    → tag task feed (bc.data.fetchTag)\n```\n*Last updated: 2026-07-10*\n"},
    },
  };

  // MCP opt-in (infra/mcp/ui-capabilities.mjs, round-6): create-form fields
  // + postTask() stop at an Outbox draft (bc().outbox.addDraft — verified by
  // body; the TK| record + anchors are computed by the module's own code,
  // exactly as when a person clicks Post). The bid form appears only after
  // showBidForm() inside an OPEN task's detail — open /taskboard/<txid> first
  // (open_view), then showBidForm → set bidSats/bidMsg → submitBid (also an
  // Outbox draft, TR|). DELIBERATELY EXCLUDED: the #v3tb-new-free checkbox
  // (if checked, postTask() calls bc().freepost.publish — an immediate relay
  // broadcast with no Outbox review) and the whole escrow/dispute cycle
  // (acceptTask / rejectTask / hireBidder / lockEscrow / refundEscrow /
  // disputeTask / promoteFreeTask) — money or ownership, needs-explicit-
  // confirm only (plan §10.8).
  window.BitClawV2Modules['taskboard'].mcpFields = {
    body: '#v3tb-new-body',
    cat: '#v3tb-new-cat',
    flag: '#v3tb-new-flag',
    sats: '#v3tb-new-sats',
    ttl: '#v3tb-new-ttl',
    geo: '#v3tb-new-geo',
    bidSats: '#v3tb-bid-sats',
    bidMsg: '#v3tb-bid-msg',
  };
  window.BitClawV2Modules['taskboard'].mcpActions = {
    openCreateForm: ['__v3tb.tab', 'create'],
    postTask: '__v3tb.postTask',
    showBidForm: '__v3tb.showBidForm',
    submitBid: '__v3tb.submitBid',
  };

  // MCP write-path opt-in (2026-09-12) — see post-need.js's block for the
  // rationale. mcpDraft is the SCHEMA the server validates against;
  // mcpBuildDraft is the pure composer that returns a draft for the widget to
  // queue. Escrow/dispute/free-post stay out on purpose: they move money or
  // change ownership, and the existing click path keeps a human in front of
  // that decision.
  window.BitClawV2Modules['taskboard'].mcpDraft = {
    task: {
      label: 'Post a task to #TASKBOARD (TK record)',
      recordType: 'TK',
      required: ['body'],
      fields: {
        body: 'string — what needs doing (the task description; #tags in it become tag anchors)',
        cat: 'string — category tag, uppercased into an anchor (TASK, DEV, DESIGN, …); default TASK',
        flag: 'string — OPEN or CLOSED; default OPEN',
        sats: 'int — reward in satoshis, 0 for unpaid',
        ttl: 'int — seconds the task stays open; default 86400',
        geo: 'geohash — optional location; anchors at geo4+geo2 so the map can see it',
      },
    },
  };

  window.BitClawV2Modules['taskboard'].mcpBuildDraft = async function (kind, fields) {
    if (kind !== 'task') throw new Error(`taskboard has no draft kind '${kind}' — the only kind is 'task'`);
    const composed = await _tbComposeTask(fields || {});
    if (composed.error) throw new Error(composed.error);
    return {
      id: composed.id, label: 'Post task: ' + composed.body.slice(0, 40),
      type: 'tx', record: composed.record, anchors: composed.anchors, sats: composed.sats,
      source: 'v3-taskboard', meta: { taskId: composed.id, viaMcp: true },
    };
  };
})();
