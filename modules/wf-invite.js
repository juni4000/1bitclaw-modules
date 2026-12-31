(function() {
  'use strict';
  // ── wf-invite.js — Фаза B (product-improvement-master-plan.md) ─────────────
  // Two lightweight, participant-first screens sharing one small module:
  //
  //   'wf-invite'  /e/<wf_assign_txid> deep link (B1) — "you've been invited
  //                to a workflow step": who invited you, what to do, deadline,
  //                one action button. Deliberately does NOT pull in mindmap.js
  //                (676KB) just to show this — a participant clicking a link
  //                from a messenger gets a fast, mobile-first screen.
  //   'wf-mine'    "My Processes" (B4) — every workflow where the connected
  //                wallet is owner OR actor, with status + next expected
  //                action, one screen, worker-first data.
  //
  // Execution: approval/form_input finalize right here (H3.3, round-2 plan).
  // W6.2 (round-4 plan) adds contract_step to that set too — a small param
  // form built from scrypt-lib.js's OWN generic recipe/spend-draft machinery
  // (getRecipe/createSpendDraft/buildCallIndex, all public on
  // window.bc_scrypt_lib), NOT shell.js's executeAssignment→
  // _materializeContractStep path, which needs the full board JSON already
  // cached in this browser (bc_v3_mindmap_boards_v1) — exactly the "open
  // MindMap once first" dependency this screen exists to avoid. See the
  // _renderContractStepForm banner below for the deliberately bounded scope.
  // Everything else (payment/escrow/grant — real fund-custody complexity)
  // still stays routed to "Open in MindMap" on purpose — not a silent gap,
  // an explicit boundary (see _canExecuteHere below).
  let _ctx = null, _root = null, _pollTimer = null, _txPushHandler = null, _mineRefetch = null;
  window.BitClawV2Modules = window.BitClawV2Modules || {};

  // "My Processes" instant render (2026-07-21) — same technique the poker
  // tables already use (broadcast the actual event data over UMS, render
  // from it directly, chain/indexer only as the audit/fallback source of
  // truth) and the same one mindmap.js's Run panel provisional badge uses
  // for the OTHER half of this workflow. Until now, _handleMineTxPush only
  // used a verified wf_assign push as a HINT to re-fetch the worker
  // snapshot early (_mineRefetch) — still one full indexer round-trip away
  // from actually showing anything. This decodes the WF_ASSIGN record
  // straight out of the already-parsed/verified envelope and renders a
  // provisional card immediately; the real indexer entry (once it lands)
  // naturally supersedes it, same non-authoritative "display-only, never
  // written into the real cache" rule as mindmap.js's _wfProvisional.
  // Shape: txid → {wfId, runId, stepIdx, deadline, receivedAt}.
  let _provisionalMine = {};
  const _MINE_PROVISIONAL_TTL_MS = 10 * 60_000;
  // Bumped on every "My Processes" render — an async label pass started by an
  // earlier render (the page re-renders every 45s, and on every TX_PUSH) must
  // not write into DOM that has since been replaced.
  let _mineRenderGen = 0;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  // Native-popup sweep (same class as taskboard.js's BUG #33/#36 fixes) —
  // alert()/prompt() calls in this file were blocking native dialogs,
  // invisible to browser-automation tooling and freezing the whole tab
  // until dismissed. Non-blocking DOM equivalents, anchored inside #v3 so
  // var(--c-*) theme vars resolve (same fix as BUG #25) with a body
  // fallback if #v3 isn't mounted yet, styled to this module's own
  // palette (#0d1117/#161b22/#1c2333/#e6edf3/#f7931a — see .wfi-* rules
  // above).
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('wfi-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'wfi-toast-box';
        box.style.cssText = 'position:fixed;bottom:70px;right:16px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        (document.getElementById('v3') || document.body).appendChild(box);
      }
      const el = document.createElement('div');
      el.style.cssText = 'background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#1c2333);color:var(--c-text,#e6edf3);border-radius:8px;padding:10px 14px;font-size:12px;max-width:320px;white-space:pre-wrap;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.4);pointer-events:auto;';
      el.textContent = msg;
      box.appendChild(el);
      setTimeout(() => {
        el.style.transition = 'opacity .3s';
        el.style.opacity = '0';
        setTimeout(() => el.remove(), 300);
      }, ms || 4500);
    } catch {}
  }
  function _promptAsync(msg, def) {
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#1c2333);border-radius:10px;padding:20px;max-width:420px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:12px;line-height:1.5">${esc(msg)}</div>
            <input id="wfi-prompt-input" style="width:100%;box-sizing:border-box;padding:8px;border-radius:6px;border:1px solid var(--c-border2,#30363d);background:var(--c-bg3,#21262d);color:var(--c-text,#e6edf3);font-size:13px;margin-bottom:14px"/>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="wfi-prompt-cancel" class="wfi-btn secondary">Cancel</button>
              <button id="wfi-prompt-ok" class="wfi-btn primary">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const input = overlay.querySelector('#wfi-prompt-input');
        input.value = def || '';
        input.focus(); input.select();
        const cleanup = (val) => { overlay.remove(); resolve(val); };
        overlay.querySelector('#wfi-prompt-ok').onclick = () => cleanup(input.value);
        overlay.querySelector('#wfi-prompt-cancel').onclick = () => cleanup(null);
        overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(null); });
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') cleanup(input.value);
          if (e.key === 'Escape') cleanup(null);
        });
      } catch { resolve(null); }
    });
  }
  function shortAddr(a) { return a ? a.slice(0, 8) + '…' + a.slice(-4) : '(unknown)'; }
  // Readable "assigned 2m ago" / "updated 3h ago" — same rounding buckets as
  // fmtDeadline below, just for a PAST timestamp instead of a future one.
  function fmtRelTime(tsSec) {
    if (!tsSec) return '';
    const diffMin = Math.round((Date.now() - tsSec * 1000) / 60000);
    if (diffMin < 1) return 'just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    if (diffMin < 1440) return `${Math.round(diffMin / 60)}h ago`;
    return `${Math.round(diffMin / 1440)}d ago`;
  }

  // "My Processes" readable step labels (2026-07-21) — the workflows-indexer
  // snapshot deliberately never carries WF_ASSIGN's payload_b64 (see its own
  // comment: size/privacy), so the list used to show only the raw wfId and
  // "step N" — meaningless to anyone but the person who authored it. Fetch
  // + decode the WF_ASSIGN tx itself (same decodeWfAssignPayload every other
  // screen here already uses) to recover the actual step label the author
  // typed, and cache it by txid so repeat renders (the wf-mine page polls
  // every 45s) don't re-fetch something that can never change.
  //
  // ⚠ 2026-07-27 — this used to be the WHOLE story, and it scaled with an
  // address's LIFETIME assignment count, not its open one: _mountMine did
  // `await Promise.all(assignments.map(_resolveAssignLabel))` BEFORE painting,
  // so a wallet with 66 historical assignments fired 66 parallel WOC fetches
  // on the first render in any fresh browser context (cache was memory-only),
  // got rate-limited (429), and left the whole tab blank until they all
  // settled — while the 45s repoll cheerfully restarted the batch. Three
  // changes, in order of how much they matter:
  //   1. the indexer now carries the label itself (`a.label`, transforms/
  //      workflows.mjs opts.includeAssignLabels) → zero fetches in the normal
  //      case, no matter how long the history;
  //   2. the indexer also drops assignments the actor already completed → the
  //      list stops growing without bound in the first place;
  //   3. what's left here is a bounded, NON-BLOCKING fallback for whatever
  //      the snapshot can't label (0-conf provisional rows, an indexer running
  //      with INCLUDE_ASSIGN_LABELS=0): render first, resolve the newest few
  //      afterwards with a small concurrency cap, patch the DOM in place.
  // The cache is persisted now too — a label is derived from an immutable
  // confirmed tx, so re-fetching it after a page reload was pure waste.
  const _LABEL_CACHE_KEY = 'bc_v3_wf_assign_labels';
  const _LABEL_CACHE_MAX = 400;   // bounded: oldest-inserted entries evicted first
  const _LABEL_EAGER_MAX = 12;    // per render, newest-first — NOT the whole list
  const _LABEL_CONCURRENCY = 3;   // small enough to never look like an attack to WOC
  let _assignLabelCache = null;   // txid → label | '' (fetched, no usable label); undefined = not tried
  const _labelInflight = {};      // txid → Promise, so a repoll never double-fetches

  function _labelCache(bc) {
    if (_assignLabelCache) return _assignLabelCache;
    try { _assignLabelCache = bc?.store?.getJSON?.(_LABEL_CACHE_KEY, null) || {}; }
    catch { _assignLabelCache = {}; }
    return _assignLabelCache;
  }
  function _labelCacheSave(bc) {
    try {
      const c = _assignLabelCache || {};
      const keys = Object.keys(c);
      if (keys.length > _LABEL_CACHE_MAX) {
        // Object key order is insertion order for string keys — drop the oldest.
        for (const k of keys.slice(0, keys.length - _LABEL_CACHE_MAX)) delete c[k];
      }
      bc?.store?.setJSON?.(_LABEL_CACHE_KEY, c);
    } catch { /* quota/private-mode — memory cache still works */ }
  }

  /* ── stepIdx parsing (2026-08-09, flows audit F1) ────────────────────────
   * WF_ASSIGN's stepIdx field must be an INTEGER: the workflows indexer drops
   * any assignment where it isn't (`Number.isInteger` guard), and this module
   * bakes it straight into the WF_STEP|done completion record — so a bare
   * `parseInt` producing NaN doesn't degrade a label, it strands a run on a
   * step the participant already performed and paid a fee for. That is exactly
   * what the runner's old 'ct3_<n>' participant tag caused.
   *
   * Two helpers, deliberately different:
   *   _wfiParseStepIdx  → integer | null. NEVER NaN. Used for display and
   *                       lookups, where "unknown" is a fine answer.
   *   _wfiStepIdxOr     → prefers the WF_ASSIGN RECORD's own field (the
   *                       authoritative one — the URL is a copy that a share
   *                       or reload can mangle) and still returns null rather
   *                       than inventing an index. Callers that would WRITE a
   *                       record must refuse on null instead of writing junk. */
  function _wfiParseStepIdx(v) {
    if (Number.isInteger(v)) return v;
    const s = String(v ?? '').trim();
    if (!/^-?\d+$/.test(s)) return null;   // 'ct3_0', '', 'NaN', '3abc' → null
    const n = parseInt(s, 10);
    return Number.isInteger(n) ? n : null;
  }
  function _wfiStepIdxOr(recordTag, urlValue) {
    const fromRecord = _wfiParseStepIdx(recordTag);
    return fromRecord !== null ? fromRecord : _wfiParseStepIdx(urlValue);
  }

  // Best-known label WITHOUT any network: snapshot → cache → honest fallback.
  function _assignLabel(bc, a) {
    if (a?.label) return a.label;                    // indexer-provided (the normal path)
    const cached = _labelCache(bc)[a?.txid];
    if (cached) return cached;
    return Number.isInteger(a?.stepIdx) ? `Step ${a.stepIdx}` : 'Workflow step';
  }

  // Фаза 6 (2026-08-09, flows-executor-honesty-plan) — a real label is
  // always preferred (the author bothered to type one); when there isn't
  // one, build a STRUCTURED label from the fields the indexer now carries
  // (a.kind/assignKind/participantRole/execKey — see transforms/
  // workflows.mjs) instead of falling straight to "Step N". This is what
  // lets a work queue read as "📞 hodlocker.redeem (as owner)" rather than
  // "Step 3" for the SAME assignment.
  const _KIND_ICON = {
    payment: '💸 Payment', payment_split: '💸 Split payment', escrow: '🔒 Escrow',
    grant: '🔑 Flow access grant', token_transfer: '🪙 Token transfer',
    approval: '✅ Approval', form_input: '📝 Form', decision: '🗳 Decision',
    contract_step: '📞 Contract call', tx: '📜 Record',
  };
  function _structuredLabel(bc, a) {
    if (a?.label) return a.label;
    if (a?.assignKind === 'ct3_participant' && a.execKey) {
      return `📞 ${a.execKey}${a.participantRole ? ` (as ${a.participantRole})` : ''}`;
    }
    const kindLabel = a?.kind ? _KIND_ICON[a.kind] : null;
    if (kindLabel && a.execKey) return `${kindLabel}: ${a.execKey}`;
    if (kindLabel) return kindLabel;
    return _assignLabel(bc, a); // cache / "Step N" fallback chain, unchanged
  }

  // Фаза 6 — pure, so it's directly unit-testable without mounting DOM:
  // splits a flat assignment list into three work-queue groups. `runs` is
  // the snapshot's own `runs` map (wfId → runId → {stepIdx?, lastStatus,
  // lastTs, ...}) — `.stepIdx` is stamped unconditionally by the indexer
  // (transforms/workflows.mjs) as the run's current position.
  function _groupMineAssignments(assignments, runs) {
    const nowAssigns = [], queuedAssigns = [], expiredAssigns = [];
    for (const a of (assignments || [])) {
      const dl = fmtDeadline(a.deadline);
      if (dl && dl.expired) { expiredAssigns.push(a); continue; }
      const r = a.runId ? runs?.[a.wfId]?.[a.runId] : null;
      const curStep = r && Number.isInteger(r.stepIdx) ? r.stepIdx : null;
      // curStep === null (no run crumb seen yet — a brand-new run) reads as
      // "waiting now": nothing else is ahead of it either. Strictly
      // less-than is the ONLY case that means "not your turn yet".
      if (curStep !== null && curStep < a.stepIdx) queuedAssigns.push(a);
      else nowAssigns.push(a);
    }
    return { nowAssigns, queuedAssigns, expiredAssigns };
  }

  async function _resolveAssignLabel(bc, a) {
    const cache = _labelCache(bc);
    if (!a?.txid || cache[a.txid] !== undefined) return;
    if (_labelInflight[a.txid]) return _labelInflight[a.txid];
    _labelInflight[a.txid] = (async () => {
      try {
        const tx = await bc.v2data.fetchTx(a.txid);
        const rec = tx ? bc.v2data?._decodeOpReturn?.(tx) : null;
        const payload = rec ? decodeWfAssignPayload(rec) : null;
        cache[a.txid] = payload?.label || '';
        // Persist per resolve, not per batch: the pass can be abandoned
        // mid-flight (navigate away, repoll) and a label we already paid a
        // request for must not have to be paid for again after a reload.
        _labelCacheSave(bc);
      } catch { /* leave undefined — a transient 429 must not cache "no label" forever */ }
      finally { delete _labelInflight[a.txid]; }
    })();
    return _labelInflight[a.txid];
  }

  // Bounded worker pool — `tasks` are thunks, at most `limit` run at once.
  async function _pool(tasks, limit) {
    let i = 0;
    const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      while (i < tasks.length) { const t = tasks[i++]; try { await t(); } catch {} }
    });
    await Promise.all(workers);
  }

  function fmtDeadline(deadlineSec) {
    if (!deadlineSec) return null;
    const ms = deadlineSec * 1000;
    const diffMin = Math.round((ms - Date.now()) / 60000);
    const abs = new Date(ms).toLocaleString();
    if (diffMin < 0) return { text: `expired ${abs}`, expired: true, abs };
    if (diffMin < 60) return { text: `in ${diffMin}m (${abs})`, expired: false, abs };
    if (diffMin < 1440) return { text: `in ${Math.round(diffMin / 60)}h (${abs})`, expired: false, abs };
    return { text: `in ${Math.round(diffMin / 1440)}d (${abs})`, expired: false, abs };
  }

  // H3.3 (round-2 plan, G3-3) — decodes a WF_ASSIGN record's own payload_b64
  // field (index 6: WF_ASSIGN|1|wfId|runId|stepIdx|actorAddr|payload_b64|
  // deadline|ts) into the {kind, label, record/formFields/...} object
  // window.__v3.executeAssignment expects — the EXACT same decode shell.js's
  // own listMyAssignments() already does (mirrored here on purpose, not
  // imported: modules can't import from each other in this codebase, same
  // "no shared module" convention as _decodeOpReturn's other duplicates).
  function decodeWfAssignPayload(rec) {
    if (!rec || !rec.startsWith('WF_ASSIGN|')) return null;
    const f = rec.split('|');
    if (f[1] !== '1') return null;
    let payload = null;
    try { payload = JSON.parse(decodeURIComponent(escape(atob(f[6])))); } catch { return null; }
    return payload;
  }

  // 2026-12-24 — the definition as its owner published it, or null. Accepted only when the address that claims the flow also signed every transaction of it,
  // so the flow's name, its terms and "this invitation is the one the owner wrote" cannot come from somebody else's record.
  // Raw bytes of one transaction, from whichever source answers; a second try, because public servers refuse a request now and then.
  async function _txHex(bc, id) {
    const v = bc.v2data || {}, ok = h => typeof h === 'string' && !!h;
    if (!v.fetchBulkHex && !v.fetchTxHex) return null;
    for (let i = 0; i < 2; i++) {
      if (i) await new Promise(r => setTimeout(r, 700));
      const a = v.fetchBulkHex ? await v.fetchBulkHex([id]).then(m => m?.[id], () => null) : null;
      if (ok(a)) return a;
      const b = v.fetchTxHex ? await v.fetchTxHex(id).catch(() => null) : null;
      if (ok(b)) return b;
    }
    return null;
  }

  const _ownerDefs = new Map(); // wfId → {payload, ownerAddr}
  async function _ownerDefinition(bc, wfId, wf) {
    if (_ownerDefs.has(wfId)) return _ownerDefs.get(wfId);
    const txids = [...new Set([...(wf?.chunkTxids || []), wf?.txid].filter(t => /^[0-9a-f]{64}$/i.test(t || '')))].slice(0, 12);
    if (!txids.length || !bc.v2data?.fetchBulkHex || !bc.txEnvelope?.parse) return null;
    try {
      const hexes = Object.fromEntries(await Promise.all(txids.map(async id => [id, await _txHex(bc, id)])));
      let whole = null, total = 0; const parts = new Map(), signers = new Set();
      for (const id of txids) {
        const pr = hexes[id] ? await bc.txEnvelope.parse({ rawtx: hexes[id] }) : null;
        const rec = pr?.ok ? (pr.records.find(r => r.record.startsWith('MM_WF|'))?.record || '') : '';
        const f = rec.split('|');
        if (f[2] !== String(wfId)) continue;
        signers.add(await bc.txEnvelope.provenSender(hexes[id]));
        if (f[1] === '1') whole = f.slice(4).join('|');
        else if (f[1] === '2') { total = parseInt(f[5], 10); parts.set(parseInt(f[6], 10), f.slice(8).join('|')); }
      }
      if (!whole && total > 0 && parts.size === total) whole = Array.from({ length: total }, (_, i) => parts.get(i) || '').join('');
      if (!whole || signers.size !== 1) return null;
      const payload = JSON.parse(decodeURIComponent(escape(atob(whole))));
      if (!payload?.ownerAddr || !signers.has(payload.ownerAddr) || payload.wfId !== wfId) return null;
      const def = { payload, ownerAddr: payload.ownerAddr };
      _ownerDefs.set(wfId, def);
      return def;
    } catch { return null; }
  }

  // "wf_x7… · step 0" says nothing to the person asked to act; the owner gave the flow a name. Fills it in after the list is drawn, 12 flows at most.
  async function _nameFlows(bc, body, workflows) {
    const rows = [...(body.querySelectorAll?.('[data-wf-name]') || [])];
    const ids = [...new Set(rows.map(r => r.getAttribute('data-wf-name')))].slice(0, 12);
    await Promise.all(ids.map(async id => {
      let wf = workflows[id];
      if (!wf?.txid) { try { wf = (await bc.data?.fetchWorkflowDetail?.(id))?.workflow || wf; } catch {} }
      const title = String((await _ownerDefinition(bc, id, wf))?.payload?.title || '').trim();
      if (!title) return;
      for (const r of rows) if (r.getAttribute('data-wf-name') === id) { r.title = r.textContent; r.textContent = title; r.style.cssText = 'opacity:.85'; }
    }));
  }

  // The server sends an invitation for the owner. It is the owner's own text when the signed definition holds the same step, person and payload.
  function _invitationIsOwners(def, assignRec) {
    const key = (rec) => { const f = String(rec || '').split('|'); return f[0] === 'WF_ASSIGN' ? [f[2], f[4], f[5], f[6]].join('|') : ''; };
    const want = key(assignRec);
    return !!(want && def?.payload?.steps?.some(s => key(s?.record) === want));
  }

  function decodeMmWfPayload(rec) {
    // Same decode this codebase uses elsewhere (mindmap.js _loadWfRuns chain
    // fallback): MM_WF|1|wfId|boardId|<b64 JSON>, base64 may contain literal
    // '|' bytes hence rejoin with '|' before decoding. 2026-08-02 audit
    // follow-up: MM_WF may now be v2 (chunked — mindmap.js's
    // _publishHeadlessWorkflow has the full wire-format rationale). This
    // function only ever sees ONE already-fetched tx here (no history scan
    // available at this call site), so it can only resolve a v2 record whose
    // OWN total is 1; a genuinely multi-chunk (total>1) definition is simply
    // unavailable through this specific fallback layer — same class of
    // limitation the caller already accepts for a bundle-only compile (see
    // its own comment right below this call site) and falls back further for.
    try {
      const f = rec.split('|');
      if (f[0] !== 'MM_WF') return null;
      if (f[1] === '1') return JSON.parse(decodeURIComponent(escape(atob(f.slice(4).join('|')))));
      if (f[1] === '2' && f[5] === '1') return JSON.parse(decodeURIComponent(escape(atob(f.slice(8).join('|')))));
      return null;
    } catch { return null; }
  }

  // My Flows has no sidebar row of its own (it is opened from Flows), so it carries the way back.
  const _MINE_TOP = `<a class="wfi-mine-back" href="/flows" onclick="event.preventDefault();window.__v3?.nav?.('flows')" style="display:inline-block;margin-bottom:10px;font-size:12px;color:var(--c-blue,#58a6ff);text-decoration:none">← Flows</a>`;
  function _shell() {
    return `<div class="wfi-wrap"><div id="wfi-body" class="wfi-body"></div></div>`;
  }

  // "My Processes" live fast-path — sibling of mindmap.js's _handleWfTxPush
  // (same bc.ws.onTxPush bus, same non-authoritative "verified push → early
  // refetch" contract; bc.data's worker snapshot stays the actual source of
  // truth, this only decides WHEN to ask it again). Unlike mindmap's Run
  // panel — which only reacts for a wfId it already tracks (`wfId in
  // _wfRuns`) — this list's whole job is discovering a wfId this tab has
  // NEVER seen, so it can't gate on "already known"; instead it trusts that
  // the push landed on OUR OWN `addr:<myAddr>` channel (core.js only routes
  // a WF_ASSIGN push there for the actual assignee — see
  // _oResolveTxPushTargets) plus a real envelope parse/verify, then just
  // re-runs the normal worker-snapshot fetch a poll cycle early. A forged or
  // irrelevant push costs one wasted fetch, never a fake row on screen.
  function _handleMineTxPush(m) {
    try {
      const hint = m?.hint || {};
      if (hint.kind !== 'wf_assign') return; // only new assignments are worth an early refetch here
      const bc = _ctx?.bitclaw;
      if (!bc?.txEnvelope?.parse || !bc?.txEnvelope?.verifyEnvelope) return;
      bc.txEnvelope.parse({ rawtx: m.rawtx, beef: m.beef }).then(parsed => {
        if (!parsed?.ok) return;
        const v = bc.txEnvelope.verifyEnvelope(parsed, hint);
        if (!v.ok) return;
        // Decode the WF_ASSIGN record straight out of the verified envelope
        // (same bytes _mountInvite would eventually re-fetch on its own) so
        // the card can render THIS TICK, not after a worker round-trip.
        const rec = parsed.records?.find(r => typeof r.record === 'string' && r.record.startsWith('WF_ASSIGN|'));
        if (rec) {
          // WF_ASSIGN|1|wfId|runId|stepIdx|actorAddr|payload_b64|deadline|ts
          const f = rec.record.split('|');
          const wfId = f[2], runId = f[3] || '', stepIdx = _wfiParseStepIdx(f[4]), actorAddr = f[5] || '', deadline = parseInt(f[7], 10) || 0;
          const myAddr = bc.wallet?.getAddress?.();
          // stepIdx must survive as an INTEGER or the card is a dead end: the
          // indexer would drop the same record (so it never gets superseded by
          // real data and lingers the full TTL) and the row would render
          // "step NaN". Skipping is the honest outcome — the assignment is
          // malformed, and pretending otherwise costs the user a click into a
          // screen that cannot complete anything. (2026-08-09, flows audit F1.)
          if (wfId && myAddr && stepIdx !== null && (actorAddr === myAddr || actorAddr === '*')) {
            _provisionalMine[parsed.txid] = { wfId, runId, stepIdx, deadline, receivedAt: Date.now() };
          }
        }
        _mineRefetch?.();
      }).catch(() => {});
    } catch {}
  }

  function _ensureCss() {
    if (document.getElementById('wfi-css')) return;
    const style = document.createElement('style');
    style.id = 'wfi-css';
    // Фаза B3: mobile-first from the start — this module has no desktop
    // legacy to carry, so the base styles ARE the mobile styles; @media
    // just widens things on larger screens instead of the usual reverse.
    style.textContent = `
      .wfi-wrap{min-height:100%;display:flex;flex-direction:column;background:var(--c-bg,#0d1117);color:var(--c-text,#e6edf3);font-family:'Inter',system-ui,sans-serif}
      .wfi-body{flex:1;display:flex;flex-direction:column;align-items:center;padding:20px 14px 32px;max-width:520px;margin:0 auto;width:100%;box-sizing:border-box}
      .wfi-card{width:100%;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#1c2333);border-radius:14px;padding:20px 18px;margin-bottom:14px}
      .wfi-badge{display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--c-text3,#7d8590);background:var(--c-bg3,#21262d);border-radius:20px;padding:4px 10px;margin-bottom:10px}
      .wfi-h1{font-size:19px;font-weight:700;margin:0 0 6px;line-height:1.3}
      .wfi-sub{font-size:13px;color:var(--c-text2,#8b949e);margin-bottom:14px;line-height:1.5}
      .wfi-row{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid var(--c-border,#1c2333);font-size:12.5px}
      .wfi-row:first-child{border-top:none}
      .wfi-row .k{color:var(--c-text3,#7d8590)}
      .wfi-row .v{color:var(--c-text,#e6edf3);text-align:right;word-break:break-word}
      .wfi-deadline.expired{color:var(--c-red,#f85149);font-weight:600}
      .wfi-actions{display:flex;flex-direction:column;gap:10px;width:100%;margin-top:6px}
      .wfi-btn{width:100%;padding:14px 16px;border-radius:10px;border:none;font-weight:700;font-size:15px;cursor:pointer;text-align:center;box-sizing:border-box}
      .wfi-btn.primary{background:var(--c-accent,#f7931a);color:#000}
      .wfi-btn.secondary{background:var(--c-bg3,#21262d);color:var(--c-text,#e6edf3);border:1px solid var(--c-border2,#30363d)}
      .wfi-btn:active{opacity:.85}
      .wfi-note{font-size:11.5px;color:var(--c-text3,#7d8590);text-align:center;margin-top:10px;line-height:1.5}
      /* → the static /help handbook (deploy/help/index.html § Actors and invites) */
      .wfi-help{display:inline-block;color:var(--c-accent,#f7931a);text-decoration:none;white-space:nowrap}
      .wfi-help:hover{text-decoration:underline}
      .wfi-onboard input{width:100%;box-sizing:border-box;padding:12px;border-radius:8px;border:1px solid var(--c-border2,#30363d);background:var(--c-bg3,#21262d);color:var(--c-text,#e6edf3);font-size:14px;margin-bottom:10px}
      .wfi-spin{width:28px;height:28px;border-radius:50%;border:3px solid var(--c-border2,#30363d);border-top-color:var(--c-accent,#f7931a);animation:wfi-spin .8s linear infinite;margin:60px auto}
      @keyframes wfi-spin{to{transform:rotate(360deg)}}
      .wfi-empty{text-align:center;color:var(--c-text3,#7d8590);font-size:13px;padding:40px 16px}
      .wfi-mine-sec{width:100%;margin-bottom:18px}
      .wfi-mine-hdr{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--c-text3,#7d8590);margin:0 2px 8px}
      .wfi-mine-item{width:100%;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#1c2333);border-radius:10px;padding:12px 14px;margin-bottom:8px;cursor:pointer}
      .wfi-mine-item:active{opacity:.85}
      .wfi-mine-top{display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:13px;font-weight:600}
      .wfi-mine-status{font-size:11px;font-weight:700}
      .wfi-mine-sub{font-size:11px;color:var(--c-text3,#7d8590);margin-top:3px}
      .wfi-mine-funds{margin-top:6px}
      .wfi-funds-btn{background:var(--c-bg3,#21262d);border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#c9d1d9);border-radius:6px;padding:4px 10px;font-size:11px;cursor:pointer}
      .wfi-funds-btn:disabled{opacity:.6;cursor:default}
      #wfi-qr canvas{margin:0 auto}
      @media (min-width:640px){
        .wfi-actions{flex-direction:row}
        .wfi-btn{width:auto;flex:1}
      }
    `;
    document.head.appendChild(style);
  }

  const WF_STATUS_COLOR = {
    done: '#3fb950', failed: '#f85149', killed: '#f85149',
    sent: '#58a6ff', started: '#58a6ff', waiting: '#f7931a',
    paused: '#8b949e', resumed: '#58a6ff', retrying: '#f7931a',
    published: '#8b949e', unknown: '#8b949e',
    migrated: '#58a6ff', // H1.5 (round-2 plan) — run adopted by a different runner, ctxHash-verified
  };

  // C4 (docs/plans/flows-contracts-aaa-development-plan-2026-08-15.md §3) —
  // same terminal set + same default threshold as infra/tg-bridge/notify.mjs's
  // checkStuckRuns (server-side alert path) — this is the VISIBLE half of the
  // same concept, not a second, independently-tuned definition of "stuck".
  /* Terminal WF_RUN statuses — the `terminal` column of infra/lib/wf-run-status.mjs
   * (plan 2026-09-17 Этап 2). A list, not the whole table: this module only
   * ever asks "is the run over". Parity-tested with the canon. */
  const WF_RUN_TERMINAL = ['done', 'failed', 'killed'];
  const WF_TERMINAL_STATUSES = new Set(WF_RUN_TERMINAL);
  const _STUCK_DAYS = 3;
  function _isStuck(status, lastTs, nowMs = Date.now()) {
    if (!lastTs || WF_TERMINAL_STATUSES.has(status)) return false;
    return (nowMs - lastTs) >= _STUCK_DAYS * 86400000;
  }

  // ── W6.2 (round-4 plan) — one-click contract_step execution ─────────────
  // Reuses scrypt-lib.js's OWN generic, already-public recipe/spend-draft
  // helpers (getAdapter/getRecipe/preflightMethod/supportsSpendExecutor/
  // createSpendDraft/buildCallIndex/addrToPkh/coerceValue/getWalletContext —
  // window.bc_scrypt_lib, independent of contracts.js's much larger per-
  // contract UI) instead of shell.js's executeAssignment→
  // _materializeContractStep, which reads the board straight out of
  // localStorage (bc_v3_mindmap_boards_v1) and throws "open MindMap once for
  // this board, then retry" if it isn't cached — the opposite of a phone-only
  // deep link. window.__v3ScryptExecuteDraft (needed later when the queued
  // draft is actually broadcast from the Outbox) is a side effect of loading
  // scrypt-lib.js itself, so once this screen loads it once, broadcasting
  // works from the Outbox drawer without ever opening mindmap.js OR
  // contracts.js — the full round trip stays phone-only.
  //
  // Deliberately bounded, same "don't overreach" discipline as W6.1's
  // PARTICIPANT_KEYS:
  //  - only BUILT-IN adapters (scrypt-adapters2/scrypt-adapters CDN dirs, the
  //    same candidate-URL scheme contracts.js's loadAdapterFromCdn uses) —
  //    a custom/community on-chain-published adapter still says "Open in
  //    MindMap" instead of guessing a CDN path that doesn't exist for it.
  //  - no 1Sat-inscription-state stripping (FT-state contracts, contracts.js's
  //    _stripInscriptionHex) — decodeState on a raw un-stripped script simply
  //    won't parse for those; state stays null, preflight then blocks the
  //    spend and this flow honestly falls back to an intent-only record,
  //    never a silent wrong guess.
  //  - no merkle/block-header/rabin proof-context fetch — a method needing
  //    one always routes to intent-only (same honesty CT.5/PROOF_KEYS already
  //    established for the headless runner).
  //  - paramMapping values that come from the BOARD GRAPH (node_output/
  //    sends_on links) are not resolved here (that needs the board) — only a
  //    bare LITERAL already fixed in cs.paramMapping is pre-filled; every
  //    other param is simply asked of the participant directly, the safe
  //    default (worst case they retype a value the board could have
  //    supplied, never a wrong auto-fill).
  const CONTRACT_NAME_ALIASES_WFI = { perceptron2: 'perceptron', rockpaperscissors: 'RockPaperScissors2' };
  function _wfiCanonicalContractName(name) {
    const key = String(name || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    return CONTRACT_NAME_ALIASES_WFI[key] || String(name || '');
  }
  const ADAPTER_FILE_OVERRIDES_WFI = { BCAT20Ledger: 'bcat20', BCAT721Ledger: 'bcat721', RockPaperScissors2: 'rockPaperScissors', MultiSigEscrow: 'multisigEscrow' };
  function _wfiAdapterCandidates(contractName) {
    const canonical = _wfiCanonicalContractName(contractName);
    const stems = new Set();
    if (ADAPTER_FILE_OVERRIDES_WFI[canonical]) stems.add(ADAPTER_FILE_OVERRIDES_WFI[canonical]);
    if (canonical) stems.add(canonical[0].toLowerCase() + canonical.slice(1));
    stems.add(canonical.toLowerCase().replace(/[^a-z0-9]/g, '-'));
    stems.add(canonical);
    const urls = [];
    for (const dir of ['scrypt-adapters2', 'scrypt-adapters']) for (const stem of stems) urls.push(`/modules/${dir}/${stem}-adapter.js`);
    return urls;
  }
  // P1-13 (flows-combined-review-2026-08-28, seams §9.2) — used to be a bare
  // <script src="/modules/scrypt-lib.js"> tag (this one didn't even carry the
  // ?v= cache-buster its mindmap.js/contracts.js siblings had), the loader
  // family's one unverified member despite _integrity.json already carrying
  // its hash. Same fetch + verifyModuleIntegrity + eval mindmap.js's
  // _ensureAnalysis uses for flows-analysis.js; mindmap.js's own
  // _ensureScryptLib and contracts.js's ensureScryptLib carried the identical
  // gap and get the identical fix. `data-bc-loader` (not `src`, which a
  // textContent-script never has) is what lets one of those OTHER modules'
  // loader recognize a load already in flight here, and vice versa.
  let _wfiScryptLibPromise = null;
  function _wfiEnsureScryptLib() {
    if (window.bc_scrypt_lib) return Promise.resolve(window.bc_scrypt_lib);
    if (_wfiScryptLibPromise) return _wfiScryptLibPromise;
    const FILE = 'scrypt-lib.js';
    const existing = document.querySelector('script[data-bc-loader="scrypt-lib.js"]');
    if (existing) {
      _wfiScryptLibPromise = new Promise(resolve => {
        const t0 = Date.now();
        const poll = () => { if (window.bc_scrypt_lib || Date.now() - t0 > 8000) { resolve(window.bc_scrypt_lib || null); return; } setTimeout(poll, 100); };
        poll();
      });
      return _wfiScryptLibPromise;
    }
    _wfiScryptLibPromise = (async () => {
      try {
        const suffix = window.__LQ__?.getCacheBustSuffix
          ? await window.__LQ__.getCacheBustSuffix(FILE)
          : (await Promise.resolve(window.__bcModVer?.('/modules/' + FILE) ?? ''));
        const resp = await fetch('/modules/' + FILE + (suffix || ''));
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const code = await resp.text();
        // P1#13 — hard-refuse (not skip) when the checker itself is unavailable.
        if (typeof window.__LQ__?.verifyModuleIntegrity !== 'function') throw new Error('integrity checker unavailable — refusing to execute unverified code');
        const v = await window.__LQ__.verifyModuleIntegrity(FILE, code);
        if (!v.ok) throw new Error('failed CDN integrity check — refusing to execute');
        const el = document.createElement('script');
        el.setAttribute('data-bc-loader', FILE);
        el.textContent = code;
        document.head.appendChild(el);
        return window.bc_scrypt_lib || null;
      } catch (e) {
        console.warn('[wf-invite] scrypt-lib.js failed to load:', e && e.message);
        return null;
      }
    })();
    return _wfiScryptLibPromise;
  }
  async function _wfiEnsureAdapter(lib, contractName, f2Template) {
    // G8: an F2 template contract is rebuilt locally from the identity the step carries (bytes checked) — the one
    // custom-contract kind this screen CAN execute without a CDN file
    if (f2Template && lib.ensureF2AdapterFromIdentity) {
      try { await lib.ensureF2AdapterFromIdentity(contractName, f2Template); return lib.getAdapter?.(contractName) || null; }
      catch (e) { console.warn('[wf-invite] F2 rebuild failed:', e && e.message); return null; }
    }
    let adapter = lib.getAdapter?.(contractName);
    if (adapter) return adapter;
    for (const src of _wfiAdapterCandidates(contractName)) {
      const ok = await new Promise(resolve => {
        if (document.querySelector(`script[src="${src}"]`)) { resolve(true); return; }
        const s = document.createElement('script');
        s.src = src; s.onload = () => resolve(true); s.onerror = () => resolve(false);
        document.head.appendChild(s);
      });
      if (ok) { adapter = lib.getAdapter?.(contractName); if (adapter) return adapter; }
    }
    return null;
  }
  async function _wfiFetchContractState(bc, adapter, instanceTxid) {
    if (!/^[0-9a-f]{64}$/i.test(instanceTxid || '')) return null;
    try {
      const tx = await bc.v2data.fetchTx(instanceTxid);
      const hex = tx?.vout?.[0]?.scriptPubKey?.hex || '';
      if (!hex) return null;
      const satoshis = Math.round(Number(tx?.vout?.[0]?.value || 0) * 1e8) || 0;
      let state = null;
      try { state = adapter.decodeState(hex); } catch {}
      return { state, satoshis, scriptHex: hex };
    } catch { return null; }
  }
  // Same tiny grammar as scrypt-lib.js's own (internal, not publicly exposed)
  // parseStructuredInput — a self-contained copy, same "no cross-module
  // import" convention every other duplicate in this codebase already follows.
  function _wfiParseStructured(value) {
    if (typeof value !== 'string') return value;
    const text = value.trim();
    if (!text) return value;
    if ((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']'))) {
      try { return JSON.parse(text); } catch {}
    }
    return value;
  }

  // ── Трек В (docs/plans/wf-cosign-async-track-v-plan.md) — async co-sign ──
  // Pure (no DOM): the WF_STEP|done draft carrying this participant's
  // COSIGN_RES back to the workflow's anchor, where the headless runner's
  // tickCosignStep collects + cryptographically verifies it. stepTag/runId
  // come from the WF_ASSIGN record's OWN fields (f[4]/f[3]), never the URL —
  // the runner matches replies by wfId+stepTag.
  function _wfiBuildCosignStepDraft({ wfId, runId, stepTag, myAddr, cosignRes, label }) {
    const ts = Math.floor(Date.now() / 1000);
    const payloadB64 = btoa(unescape(encodeURIComponent(JSON.stringify({ cosign: cosignRes }))));
    return {
      type: 'op_return', source: 'v3-wf-invite',
      label: `🤝 Co-sign reply${label ? ': ' + label : ''} (step ${stepTag})`,
      record: `WF_STEP|1|${wfId}|${runId || ''}|${stepTag}|${myAddr}|done|${payloadB64}|${ts}`,
      anchors: ['#wf_' + String(wfId).slice(0, 12), '#WF'],
      meta: { wfId, runId: runId || '', stepIdx: stepTag, kind: 'cosign_reply' },
    };
  }

  // DOM half: review-what-you-sign panel + the actual signCosignRequest call
  // (scrypt-lib.js — the SAME signer the live Contracts co-sign flow uses;
  // the WIF never leaves this tab, only the signature is published).
  async function _renderCosignSignPanel(mountEl, { wfId, runId, stepTag, payload }, bc, onCancel) {
    const req = payload.cosignReq;
    if (!req || req.type !== 'COSIGN_REQ') { mountEl.innerHTML = `<div class="wfi-note">This co-sign assignment is malformed (no pinned request) — ask the flow owner to republish it.</div>`; return; }
    const outSummary = (req.outputs || []).map((o, i) => `<div class="wfi-row"><span class="k">output [${i}]</span><span class="v">${Number(o.satoshis)} sats</span></div>`).join('');
    mountEl.innerHTML = `
      <div class="wfi-card">
        <div class="wfi-sub" style="margin-bottom:10px">🤝 <strong>${esc(req.contractName || '')}.${esc(req.methodName || '')}()</strong> on instance <span style="font-family:monospace">${esc(String(req.instanceTxid || '').slice(0, 10))}…</span></div>
        <div class="wfi-sub" style="font-size:11.5px">Your role: <strong>${esc(payload.role || 'signer')}</strong>. This is a SIGHASH_ALL co-signature — it is valid ONLY for the exact transaction below; nothing about it can change without invalidating your signature.</div>
        ${outSummary}
      </div>
      <div id="wfi-cs2-status" class="wfi-note"></div>
      <div class="wfi-actions">
        <button class="wfi-btn primary" id="wfi-cs2-sign">✍️ Sign with my wallet</button>
        <button class="wfi-btn secondary" id="wfi-cs2-cancel">Cancel</button>
      </div>`;
    const statusEl = mountEl.querySelector('#wfi-cs2-status');
    mountEl.querySelector('#wfi-cs2-cancel').onclick = () => onCancel?.();
    mountEl.querySelector('#wfi-cs2-sign').onclick = async () => {
      const btn = mountEl.querySelector('#wfi-cs2-sign');
      btn.disabled = true; btn.textContent = '…';
      try {
        if (bc.wallet?.mode !== 'wif') throw new Error('co-signing requires WIF mode (the signature is made with your local key)');
        const wif = bc.wallet.getWif?.();
        if (!wif) throw new Error('wallet key unavailable');
        const lib = await _wfiEnsureScryptLib();
        if (!lib?.signCosignRequest) throw new Error('could not load the contract execution library');
        // signCosignRequest refuses if this wallet is not one of the request's
        // signer slots — a delegate/wrong wallet fails HERE with a clear
        // message rather than publishing a reply the runner would reject.
        const res = await lib.signCosignRequest(payload.cosignReq, wif);
        const myAddr = bc.wallet.getAddress?.() || '';
        await bc.outbox.addDraft(_wfiBuildCosignStepDraft({ wfId, runId, stepTag, myAddr, cosignRes: res, label: payload.label }));
        statusEl.textContent = '✅ Signed — the reply is queued in your Outbox. Broadcast it (bottom drawer) and you are done; the flow assembles the spend once every signer has answered.';
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
      } catch (e) {
        statusEl.textContent = '❌ Could not co-sign: ' + (e?.message || e);
        btn.disabled = false; btn.textContent = '✍️ Sign with my wallet';
      }
    };
  }

  // Pure (no DOM) — decides spend-vs-intent and builds the actual draft
  // object, given already-collected params. This is the safety-critical half
  // (never attempt a real spend the existing gates wouldn't already allow,
  // always tag meta.wfAssignment so core.js's markSent hook auto-queues the
  // WF_STEP|done follow-up once the participant broadcasts) — kept separate
  // from the DOM-heavy form rendering below so it gets full functional test
  // coverage the same way every other pure helper in this codebase does.
  function _wfiBuildContractCallDraft({ lib, adapter, cs, ctxState, params, wfId, runId, stepIdx, walletMode, walletAddr, label }) {
    const methodName = cs.methodName || '';
    const instanceTxid = /^[0-9a-f]{64}$/i.test(cs.instanceTxid || '') ? cs.instanceTxid : '';
    const walletCtx = lib.getWalletContext ? lib.getWalletContext() : {};
    // 2026-09-19 (аудит Flows, C17): проверка, которая не смогла отработать, НЕ считается пройденной. Раньше исключение внутри
    // preflightMethod (или его отсутствие в библиотеке — рассинхрон версий) давало preflight == null → «блокеров нет» → черновик
    // настоящей траты. Настоящая трата разрешена только при явном вердикте с пустым blockers.
    let preflight = null, preflightError = '';
    try {
      if (typeof lib.preflightMethod !== 'function') preflightError = 'this build of the contract library has no preflight check';
      else preflight = lib.preflightMethod({ adapter, contractName: cs.contractName, method: methodName, state: ctxState?.state || null, walletCtx });
    } catch (e) { preflightError = 'the preflight check itself failed (' + (e?.message || e) + ')'; }
    if (!preflightError && !Array.isArray(preflight?.blockers)) preflightError = 'the preflight check returned no verdict';
    const canSpend = !!(lib.supportsSpendExecutor?.(adapter, cs.contractName, methodName)
      && walletMode === 'wif' && !preflightError && !preflight.blockers.length);
    const actorPkh = walletCtx?.pkh || (walletAddr ? lib.addrToPkh(walletAddr) : '');
    if (canSpend) {
      const draft = lib.createSpendDraft({
        adapter, contractName: cs.contractName, method: methodName, params, instanceTxid,
        contractUtxo: { txid: instanceTxid, vout: 0, satoshis: ctxState?.satoshis || 1 },
        actorPkh, label: label || `${cs.contractName}.${methodName}() spend`,
        meta: { source: 'v3-wf-invite', wfAssignment: { wfId, runId, stepIdx } },
      });
      return { draft, canSpend: true, preflight };
    }
    const index = lib.buildCallIndex({ adapter, contractName: cs.contractName, method: methodName, actorPkh, instanceTxid, params, anchorFilter: new Set(['instance']) });
    // Фаза 5 (2026-08-09, flows-executor-honesty-plan) — distinguish "no
    // executor exists for this method" from "an executor exists, but you're
    // on Yours Wallet" (generic scrypt spends stay WIF-only — see
    // shell.js's wallet-settings note; this is that same boundary surfaced
    // where an assignee actually hits it, not just in account settings).
    // The old single message called BOTH cases "no built-in spend executor
    // for this method yet", which is simply false in the wallet-mode case.
    const hasExecutor = !!lib.supportsSpendExecutor?.(adapter, cs.contractName, methodName);
    const note = preflightError
      ? `Recorded as intent only — nothing was checked, so no real spend was prepared: ${preflightError}.`
      : preflight?.blockers?.length
      ? `Recorded as intent only — real spend blocked: ${preflight.blockers.join('; ')}`
      : (hasExecutor && walletMode !== 'wif')
        ? 'Recorded as intent only — this method CAN be spent directly, but generic contract spends still need WIF mode (Settings → Wallet). Switch to WIF, or complete this from Flows.'
        : 'Recorded as intent only — no built-in spend executor for this method yet.';
    const draft = {
      type: 'scrypt_call', label: label || `${cs.contractName}.${methodName}() intent`,
      record: index.record, anchors: index.anchors, plannedActionKind: 'scrypt_call_intent',
      contract: cs.contractName, method: methodName, instanceTxid, params, source: 'v3-wf-invite',
      meta: { contractName: cs.contractName, methodName, instanceTxid, wfAssignment: { wfId, runId, stepIdx }, note },
    };
    return { draft, canSpend: false, preflight };
  }

  // Renders the param form + "Queue this call" submit INTO mountEl, replacing
  // its contents. onCancel restores whatever was there before (the caller's
  // own _renderActions()).
  async function _renderContractStepForm(mountEl, { wfId, runId, stepIdx, payload }, bc, onCancel) {
    mountEl.innerHTML = `<div class="wfi-note">Loading contract call form…</div>`;
    const cs = payload.contractStep || {};
    // B3 (2026-08-09, flows-executor-honesty-plan) — this whole function was
    // written for exactly one contractStep shape (a METHOD CALL: methodName +
    // paramMapping, "queue this call" as its entire job) and never checked
    // cs.kind before assuming that shape. `sc_cond` and `contract_deploy`
    // compile to the SAME wire type ('contract_step', see mindmap.js's
    // _buildDraft comment on why) but need entirely different UIs — for
    // sc_cond there is nothing to sign at all (it's a router the RUNNER
    // evaluates against on-chain state; assigning an actor to it was always
    // meaningless, same class of mismatch B2 closed for 'wait'), and
    // contract_deploy needs a full constructor-args form this lightweight
    // screen was never built for (same "deliberately bounded scope" as the
    // custom-adapter case a few lines below). Both now say so plainly instead
    // of rendering an empty "methodName: ''" call form that would have queued
    // a draft with no method to actually invoke.
    if (cs.kind === 'sc_cond') {
      mountEl.innerHTML = `<div class="wfi-note">This step is a condition the flow evaluates automatically against on-chain state — there is nothing here for you to sign. If it looks stuck, check it in Flows; assigning an actor to a condition step doesn't do anything.</div>`;
      return;
    }
    if (cs.kind === 'contract_deploy') {
      mountEl.innerHTML = `<div class="wfi-note">This step deploys a new contract instance, which needs its full constructor form — open it in Flows to complete it there.</div>`;
      return;
    }
    const lib = await _wfiEnsureScryptLib();
    if (!lib) { mountEl.innerHTML = `<div class="wfi-note">Could not load the contract execution library — check your connection and try again, or use “Open in Flows” below.</div>`; return; }
    await lib.init(bc).catch(() => {});
    const adapter = await _wfiEnsureAdapter(lib, cs.contractName, cs.f2Template);
    if (!adapter) { mountEl.innerHTML = `<div class="wfi-note">${esc(cs.contractName || 'This contract')} is a custom/community contract not built into this app — use “Open in Flows” below to execute it there instead.</div>`; return; }
    const instanceTxid = /^[0-9a-f]{64}$/i.test(cs.instanceTxid || '') ? cs.instanceTxid : '';
    const ctxState = instanceTxid ? await _wfiFetchContractState(bc, adapter, instanceTxid) : null;
    let recipe = null;
    try { recipe = lib.getRecipe(adapter, cs.contractName); } catch {}
    const methodName = cs.methodName || '';
    const fields = (recipe?.methodFields?.[methodName] || []);
    const fixed = (cs.paramMapping && typeof cs.paramMapping === 'object') ? cs.paramMapping : {};
    // Only a BARE literal (plain string/number/bool — no {source:...} wrapper,
    // which is how contract-workflow.js's paramMapping marks a board-graph
    // reference) counts as pre-filled here.
    const preset = {};
    for (const [k, v] of Object.entries(fixed)) { if (v !== null && typeof v !== 'object') preset[k] = v; }
    const askFields = fields.filter(f => !(f.name in preset));

    mountEl.innerHTML = `
      <div class="wfi-card">
        <div class="wfi-sub" style="margin-bottom:10px">📞 <strong>${esc(cs.contractName || '')}.${esc(methodName)}()</strong>${instanceTxid ? ` on instance <span style="font-family:monospace">${esc(instanceTxid.slice(0, 10))}…</span>` : ''}</div>
        ${Object.keys(preset).length ? `<div class="wfi-sub" style="font-size:11.5px">Fixed by the workflow: ${Object.entries(preset).map(([k, v]) => `<strong>${esc(k)}</strong>=${esc(String(v))}`).join(', ')}</div>` : ''}
        ${askFields.length ? askFields.map(f => `
          <div style="margin:10px 0">
            <label style="display:block;font-size:11.5px;color:var(--c-text3,#7d8590);margin-bottom:4px">${esc(f.name)} <span style="opacity:.6">(${esc(f.type || '')})</span></label>
            ${f.inputKind === 'checkbox'
              ? `<input type="checkbox" data-wfi-field="${esc(f.name)}" ${f.defaultValue ? 'checked' : ''}/>`
              : `<input type="${f.inputKind === 'number' ? 'number' : 'text'}" id="wfi-cs-f-${esc(f.name)}" data-wfi-field="${esc(f.name)}" value="${esc(f.defaultValue == null ? '' : String(f.defaultValue))}" style="width:100%;box-sizing:border-box;padding:8px;border-radius:6px;border:1px solid var(--c-border2,#30363d);background:var(--c-bg3,#21262d);color:var(--c-text,#e6edf3);font-size:13px"/>`}
            ${f.inputKind !== 'checkbox' && window.__vcFieldHelperUI?.render
              ? window.__vcFieldHelperUI.render(f, `wfi-cs-f-${f.name}`, { context: 'call', contractName: cs.contractName, adapter, state: ctxState?.state || null, stateProps: adapter?.STATE_PROPS, includeIdentity: false })
              : ''}
          </div>`).join('') : '<div class="wfi-sub" style="font-size:11.5px">No additional parameters needed.</div>'}
      </div>
      <div id="wfi-cs-status" class="wfi-note"></div>
      <div class="wfi-actions">
        <button class="wfi-btn primary" id="wfi-cs-submit">✅ Queue this call</button>
        <button class="wfi-btn secondary" id="wfi-cs-cancel">Cancel</button>
      </div>
    `;
    const statusEl = mountEl.querySelector('#wfi-cs-status');
    // audit 2026-07-19: helper strips (sha256 gen, locktime buttons, ↺ scaffold…)
    // reuse contracts.js's shared Field-Helper UI when that module is loaded;
    // the delegated wiring is idempotent per container (__fhWired guard).
    window.__vcFieldHelperUI?.wire?.(mountEl);
    mountEl.querySelector('#wfi-cs-cancel').onclick = () => onCancel?.();
    mountEl.querySelector('#wfi-cs-submit').onclick = async () => {
      const btn = mountEl.querySelector('#wfi-cs-submit');
      btn.disabled = true; btn.textContent = '…';
      try {
        const walletCtx = lib.getWalletContext ? lib.getWalletContext() : {};
        const params = { ...preset };
        for (const f of askFields) {
          const el = mountEl.querySelector(`[data-wfi-field="${CSS.escape(f.name)}"]`);
          const raw = f.inputKind === 'checkbox' ? el.checked : _wfiParseStructured(el.value);
          params[f.name] = lib.coerceValue ? lib.coerceValue(raw, f.type, walletCtx) : raw;
        }
        const { draft, canSpend } = _wfiBuildContractCallDraft({
          lib, adapter, cs, ctxState, params, wfId, runId, stepIdx,
          walletMode: bc.wallet?.mode, walletAddr: bc.wallet?.getAddress?.() || '', label: payload.label,
        });
        await bc.outbox.addDraft(draft);
        // Фаза 5 — reuse draft.meta.note (built by _wfiBuildContractCallDraft,
        // which now distinguishes "no executor" from "wrong wallet mode")
        // instead of a second, generic hardcoded string that would drift
        // from it.
        statusEl.textContent = canSpend
          ? '✅ Queued as a real spend draft in your Outbox — open it (bottom drawer) to review and broadcast.'
          : `✅ Queued in your Outbox — your response is recorded. ${draft.meta?.note || 'The real spend still needs the desktop/FlowsdMap flow for this method.'}`;
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
      } catch (e) {
        statusEl.textContent = '❌ Could not prepare this call: ' + (e?.message || e);
        btn.disabled = false; btn.textContent = '✅ Queue this call';
      }
    };
  }

  // Pure — how an OPEN (not pre-named) gate describes who may act: "CLAW
  // holder (≥1)" / "holder of this ordinal". Factored out of _mountInvite's
  // own row (byte-identical output) so the signal screen below can describe a
  // token-gated signal with the SAME wording an open assignment already uses,
  // rather than inventing a second phrasing for the same rule.
  function _wfiTokenGateLabel(tg) {
    if (!tg) return '';
    if (tg.proto !== 'bsv20') return 'holder of this ordinal';
    const id = String(tg.assetId || '');
    // contract-pinned token id "<deployTxid>_<vout>" (custom-controlled
    // tokens) — short 🔒 form, not a 66-char uppercase blob
    const name = /^[0-9a-f]{64}_[0-9]+$/i.test(id)
      ? '🔒 ' + id.slice(0, 8) + '…_' + id.split('_')[1] + ' (contract-pinned token)'
      : id.toUpperCase();
    return name + ' holder (≥' + (tg.min || 1) + ')';
  }

  // ── B1: single-step invite screen ───────────────────────────────────────
  async function _mountInvite(container, ctx) {
    _ensureCss();
    const bc = ctx.bitclaw;
    const [assignTxid, wfId, runIdRaw, stepIdxRaw, actorAddrParam] = ctx.params || [];
    // '-' means "this assignment has no runId". Router._path (shell.js) filters
    // EMPTY segments out of the URL entirely, so a literal '' here would shift
    // stepIdx up into the runId slot the moment this link is reloaded or shared
    // — and a NaN stepIdx is not a cosmetic bug: executeAssignment bakes it
    // straight into the WF_STEP record. Callers that may have no runId send '-'.
    const runId = runIdRaw === '-' ? '' : (runIdRaw || '');
    // 2026-08-09 (flows audit F1) — the warning two lines up was RIGHT and got
    // violated by a different producer than the one it was written about: the
    // runner's CT.3 participant-assign used to ship a 'ct3_<n>' tag in this
    // field, so `parseInt` handed NaN to executeAssignment, which wrote
    // `WF_STEP|1|wf|run|NaN|…`, which the runner could never match. That
    // producer is fixed, but a link minted before the fix (or by any future
    // producer that gets this wrong) is still out there and still clickable.
    // Below, `stepIdx` is only ever used where an integer is meaningful; the
    // authoritative value for a completion record is _wfiStepIdxOr, which
    // prefers the RECORD's own field over the URL and refuses to invent one.
    const stepIdx = _wfiParseStepIdx(stepIdxRaw);
    container.innerHTML = _shell();
    const body = container.querySelector('#wfi-body');
    body.innerHTML = '<div class="wfi-spin"></div>';

    if (!assignTxid || !wfId) {
      body.innerHTML = `<div class="wfi-empty">This invite link is missing information — ask whoever sent it for a fresh one.</div>`;
      return;
    }

    let mmWfPayload = null, ownerAddr = '', boardId = '', deadline = 0, actorAddr = actorAddrParam || '', assignPayload = null;
    let assignRecRunId = '', assignRecStepTag = null; // Трек В — echoed back in the cosign WF_STEP (record fields, not URL)

    // Full detail (worker-first, Фаза A5) — gets us the catalogue entry
    // (ownerAddr/boardId/txid) without a chain scan.
    let detail = null;
    try { detail = await bc.data?.fetchWorkflowDetail?.(wfId); } catch {}
    if (detail?.workflow) { ownerAddr = detail.workflow.ownerAddr || ''; boardId = detail.workflow.boardId || ''; }
    // deadline: prefer the assignments[] entry with a matching txid/step.
    if (detail?.assignments) {
      const a = detail.assignments.find(x => x.txid === assignTxid) ||
                detail.assignments.find(x => x.stepIdx === stepIdx && (!runId || x.runId === runId));
      if (a) { deadline = a.deadline || 0; if (!actorAddr) actorAddr = a.actorAddr || ''; }
    }

    // Decode the WF_ASSIGN tx itself (authoritative — the invite link's OWN
    // txid) for deadline/actorAddr if the worker didn't have it yet, and to
    // sanity-check we're looking at the record the link actually points to.
    try {
      const tx = await bc.v2data.fetchTx(assignTxid).catch(() => null);
      // bc.v2data._decodeOpReturn(txData) reads txData.vout/txData.outputs
      // ITSELF (walks every output looking for the OP_RETURN one) — it wants
      // the whole tx, not a single vout's asm string. Passing a bare asm
      // string here always returned null (txData.vout on a string is
      // undefined), silently skipping deadline/actorAddr/assignPayload for
      // EVERY WF_ASSIGN — meaning #wfi-execute (which requires assignPayload)
      // could never appear at all until this fix.
      let decoded = tx ? bc.v2data?._decodeOpReturn?.(tx) : null;
      // 2026-12-24 — that server refuses a request now and then; the page then said "this wallet is not the address assigned" to the right person. The raw bytes come from other sources too.
      if (!decoded && bc.txEnvelope?.parse) {
        const hex = await _txHex(bc, assignTxid), pr = hex ? await bc.txEnvelope.parse({ rawtx: hex }) : null;
        decoded = (pr?.ok && pr.records.find(r => r.record.startsWith('WF_ASSIGN|'))?.record) || null;
      }
      if (decoded && decoded.startsWith('WF_ASSIGN|')) {
        const f = decoded.split('|');
        if (!deadline) deadline = parseInt(f[7], 10) || 0;
        if (!actorAddr) actorAddr = f[5] || '';
        assignRecRunId = f[3] || '';
        assignRecStepTag = f[4] != null && f[4] !== '' ? f[4] : null;
        assignPayload = decodeWfAssignPayload(decoded);
      }
    } catch {}

    // 2026-08-09 (flows audit F1) — the index anything WRITTEN must carry.
    // Prefers the WF_ASSIGN record's own field (just decoded above, and the
    // thing the runner/indexer actually keyed on) over the URL copy, which a
    // reshare or a reload can mangle. null means "no usable index" — the
    // execute button below refuses rather than letting core.js bake `NaN` into
    // a WF_STEP nobody can ever match.
    const execStepIdx = _wfiStepIdxOr(assignRecStepTag, stepIdxRaw);

    // MM_WF payload (for step label/type + boardId if the worker path missed
    // it) — best-effort chain fetch of the workflow's own definition tx.
    if (!boardId && detail?.workflow?.txid) {
      try {
        const tx = await bc.v2data.fetchTx(detail.workflow.txid);
        const decoded = tx ? bc.v2data?._decodeOpReturn?.(tx) : null; // see the fix note above the WF_ASSIGN decode
        if (decoded?.startsWith('MM_WF|')) { mmWfPayload = decodeMmWfPayload(decoded); if (mmWfPayload) boardId = mmWfPayload.boardId || boardId; }
      } catch {}
    }
    // A "My outbox (bundle)" compile (mindmap.js's default, non-headless
    // compile target) never publishes an MM_WF at all — the fallback above
    // can never find one for those, and detail.workflow stays null since the
    // indexer only learns of a wfId from an MM_WF/WF_RUN. The WF_ASSIGN's own
    // payload already carries boardId/nodeId (mindmap.js's _wrapStepForActor
    // embeds them into the step draft's meta), so use that as a last resort.
    if (!boardId && assignPayload?.boardId) boardId = assignPayload.boardId;

    const step = mmWfPayload?.steps?.find(s => s.idx === stepIdx) || mmWfPayload?.steps?.[stepIdx];
    const stepLabel = assignPayload?.label || step?.label || step?.nodeId || `Step ${Number.isInteger(stepIdx) ? stepIdx : ''}`;
    const stepType = step?.type || '';
    const dl = fmtDeadline(deadline);
    const myAddr = bc.wallet?.getAddress?.();
    const isMe = myAddr && actorAddr && myAddr === actorAddr;
    // W4.1 (round-4 plan) — an "open" assignment (actorAddr literal '*') has
    // no single named assignee: eligibility is "do you currently hold the
    // gated asset", checked live against the CONNECTED wallet's address via
    // the SAME chain-only check the wait condition itself will apply
    // (window.__v3.checkTokenHolding — shell.js's _checkTokenHolding, also
    // used by _evalActorDoneWaitCondition). null = not checked yet/no wallet.
    const isOpenTokenGate = actorAddr === '*' && !!assignPayload?.tokenGate;
    let tokenEligible = null;
    // W4.4 (round-4 plan) — the connected wallet may not BE actorAddr but
    // still be a currently-valid DELEGATE of it (WF_DELEG). Checked live
    // against the SAME resolver the wait condition itself calls
    // (window.__v3.isDelegateFor → shell.js's _resolveWfDelegations), same
    // "never disagree with what executing would actually accept" principle
    // as the token-gate check above. null = not checked yet/not applicable.
    const canDelegateCheck = !isMe && !isOpenTokenGate && actorAddr && actorAddr !== '*' && myAddr;
    let delegateEligible = null;

    // F9: who actually signed THIS invitation (raw hex → also at 0-conf). null = could not be read.
    let assignSigner = null, assignRec = '';
    const ownerDefP = _ownerDefinition(bc, wfId, detail?.workflow); // read next to the signature, so the page waits once
    let ownerDef = null;
    try {
      const hex = await _txHex(bc, assignTxid);
      const pr = hex ? await bc.txEnvelope?.parse?.({ rawtx: hex }) : null;
      assignRec = (pr && pr.ok && pr.records.find(r => r.record.startsWith('WF_ASSIGN|'))?.record) || '';
      if (assignRec) assignSigner = await bc.txEnvelope.provenSender(hex);
    } catch {}
    // The name and the terms are a help, not a condition: a slow server must not hold the invitation back.
    ownerDef = await Promise.race([ownerDefP, new Promise(r => setTimeout(() => r(null), 4000))]);
    const flowTitle = String(ownerDef?.payload?.title || '').trim(), flowTerms = String(ownerDef?.payload?.terms || '').trim();
    const signerCanCheck = !!(bc.v2data?.fetchBulkHex && bc.txEnvelope?.parse);
    const signerRow = !signerCanCheck ? '' : assignSigner
      ? `<div class="wfi-row"><span class="k">Signed by</span><span class="v" title="${esc(assignSigner)}" style="font-family:monospace">${esc(shortAddr(assignSigner))}</span></div>${assignSigner === ownerAddr ? '' : _invitationIsOwners(ownerDef, assignRec)
          ? `<div class="wfi-note">✓ Sent for the owner by the server that runs this flow. The step and your address are the ones the owner signed.</div>`
          : `<div class="wfi-note" style="color:#f87171">⚠ This invitation was not signed by the flow's owner. Anyone can publish an invitation naming you — continue only if you know and trust ${esc(shortAddr(assignSigner))}.</div>`}`
      : `<div class="wfi-row"><span class="k">Signed by</span><span class="v">could not be checked</span></div><div class="wfi-note" style="color:#f87171">⚠ Who signed this invitation could not be verified right now — treat it as untrusted.</div>`;

    body.innerHTML = `
      <div class="wfi-card">
        <div class="wfi-badge">${assignPayload?.kind === 'signal_request' ? '📨 Signal request' : '🎟️ Flow invite'}</div>
        <div class="wfi-h1">${esc(assignPayload?.kind === 'signal_request' ? (assignPayload.label || stepLabel) : stepLabel)}</div>
        <div class="wfi-sub">${assignPayload?.kind === 'signal_request'
          ? 'A running flow is waiting for a value from you. You are not completing a step — you are handing the run a value it asked for, signed by your own wallet.'
          : `${stepType ? `Step type: <strong>${esc(stepType)}</strong> · ` : ''}You've been asked to complete one step of a flow.`}
          <a class="wfi-help" href="/help#wf-actors" target="_blank" rel="noopener">New to this? Read what that means →</a></div>
        <div class="wfi-row"><span class="k">Flow owner</span><span class="v" title="${esc(ownerAddr)}">${esc(shortAddr(ownerAddr))}</span></div>
        ${signerRow}
        <div class="wfi-row"><span class="k">Flow</span><span class="v" title="${esc(wfId)}"${flowTitle ? '' : ' style="font-family:monospace"'}>${esc(flowTitle || wfId)}</span></div>
        ${flowTerms ? `<div class="wfi-row"><span class="k">What counts as delivery</span><span class="v">${esc(flowTerms)}</span></div>` : ''}
        ${assignPayload?.kind === 'signal_request' && assignPayload.signalKey
          ? `<div class="wfi-row"><span class="k">Signal</span><span class="v" style="font-family:monospace">${esc(assignPayload.signalKey)}</span></div>
             ${Array.isArray(assignPayload.accept) && assignPayload.accept.length ? `<div class="wfi-row"><span class="k">Values asked for</span><span class="v">${esc(assignPayload.accept.join(', '))}</span></div>` : ''}` : ''}
        ${dl ? `<div class="wfi-row"><span class="k">Deadline</span><span class="v wfi-deadline${dl.expired ? ' expired' : ''}">${esc(dl.text)}</span></div>` : ''}
        ${isOpenTokenGate
          ? `<div class="wfi-row"><span class="k">Assigned to</span><span class="v" title="${esc(assignPayload.tokenGate.assetId || '')}">any ${esc(_wfiTokenGateLabel(assignPayload.tokenGate))}</span></div>
             <div class="wfi-row" id="wfi-token-status"><span class="k">Your eligibility</span><span class="v">${myAddr ? 'checking…' : 'connect a wallet to check'}</span></div>`
          : (actorAddr ? `<div class="wfi-row"><span class="k">Assigned to</span><span class="v" title="${esc(actorAddr)}">${esc(shortAddr(actorAddr))}${isMe ? ' (you)' : ''}</span></div>` : '')}
        ${/* 2026-08-09 (flows audit) — CT.3: this assignment was not authored
              by a human on a board, it was DERIVED by the runner from the
              contract's own decoded state, because the script requires this
              specific role's signature. Saying so answers the first question a
              recipient has ("why me?") and is the only place in the product
              where the contract's authorization model is visible to the person
              it applies to. Additive fields — an older WF_ASSIGN just skips this. */''}
        ${assignPayload?.assignKind === 'ct3_participant' ? `
        <div class="wfi-row"><span class="k">Why you</span><span class="v">${assignPayload.participantRole
          ? `you are this contract's <strong>${esc(assignPayload.participantRole)}</strong>`
          : 'the contract names your address'}</span></div>
        ${assignPayload.execKey ? `<div class="wfi-row"><span class="k">Call</span><span class="v" style="font-family:monospace">${esc(assignPayload.execKey)}()</span></div>` : ''}
        <div class="wfi-note" style="margin-top:6px">The script itself requires your signature for this method — nobody, including the workflow's owner or the runner, can perform it for you.</div>` : ''}
        ${canDelegateCheck ? `<div class="wfi-row" id="wfi-deleg-status"><span class="k">Your eligibility</span><span class="v">checking…</span></div>` : ''}
      </div>
      <div id="wfi-onboard"></div>
      <div id="wfi-actions" class="wfi-actions"></div>
      <div class="wfi-note">This screen shows public on-chain data only. Completing the step happens in Flows, where you sign with your own wallet — no key ever leaves your device.</div>
    `;

    if (isOpenTokenGate && myAddr) {
      window.__v3.checkTokenHolding(myAddr, assignPayload.tokenGate).then(r => {
        tokenEligible = !!r?.met;
        const statusEl = body.querySelector('#wfi-token-status .v');
        if (statusEl) statusEl.textContent = tokenEligible ? `✅ eligible (holding ${r.amount})` : `❌ not eligible (holding ${r?.amount ?? 0})`;
        _renderActions();
      }).catch(() => {
        tokenEligible = false;
        const statusEl = body.querySelector('#wfi-token-status .v');
        if (statusEl) statusEl.textContent = '⚠️ could not check (network) — try Open in Flows';
      });
    }

    if (canDelegateCheck) {
      window.__v3.isDelegateFor({ wfId, actorAddr, myAddr }).then(r => {
        delegateEligible = !!r?.met;
        const statusEl = body.querySelector('#wfi-deleg-status .v');
        if (statusEl) statusEl.textContent = delegateEligible ? `✅ delegate of ${shortAddr(actorAddr)}` : '❌ not assigned to you';
        _renderActions();
      }).catch(() => {
        delegateEligible = false;
        const statusEl = body.querySelector('#wfi-deleg-status .v');
        if (statusEl) statusEl.textContent = '⚠️ could not check (network) — try Open in Flows';
      });
    }

    const onboard = body.querySelector('#wfi-onboard');
    const actions = body.querySelector('#wfi-actions');

    if (!myAddr) {
      onboard.innerHTML = `
        <div class="wfi-card wfi-onboard">
          <div class="wfi-sub" style="margin-bottom:12px">No wallet connected yet. Create one in about 30 seconds — it's just a key pair, free, and stays only on this device.</div>
          <button class="wfi-btn primary" id="wfi-create-wallet">🔑 Create a wallet</button>
        </div>`;
      onboard.querySelector('#wfi-create-wallet').onclick = () => {
        try {
          const SDK = bc.util?.sdk;
          const pk = SDK.PrivateKey.fromRandom();
          const wif = pk.toWif ? pk.toWif() : pk.toWIF();
          bc.wallet.connect(wif);
          onboard.innerHTML = `<div class="wfi-card"><div class="wfi-sub">✅ Wallet created: <strong>${esc(shortAddr(bc.wallet.getAddress()))}</strong>. It has zero balance — steps that need to pay will tell you what to fund.</div></div>`;
          _renderActions();
        } catch (e) { _toast('Could not create a wallet: ' + (e?.message || e)); }
      };
    }

    // H3.3 (round-2 plan, G3-3) — approval/form_input are two kinds this
    // screen can execute WITHOUT pulling in mindmap.js's 676KB: approval's
    // WF_STEP|done record is finalized right in window.__v3.executeAssignment
    // with zero extra input, and form_input's field-collection prompt already
    // lives in shell.js's broadcastDraft ('mindmap_form_input' branch) — the
    // SAME primitives inbox.js's "Workflow assignments" card already uses
    // (Фаза 5.4), just wired to a second, mobile-first entry point.
    //
    // W6.2 (round-4 plan) adds contract_step as a THIRD kind executable here —
    // see _renderContractStepForm above for the (deliberately bounded) how.
    // payment/escrow/grant (real fund-custody complexity) still stay routed
    // to "Open in MindMap" on purpose — not a silent gap, an explicit boundary.
    //
    // 'decision' added 2026-07-30 (docs/plans/mindmap-docsig-quorum-video-plan.md
    // §5.1 — found while making demo 35 runnable): it was missing, and unlike
    // payment/escrow/grant that omission was NOT a deliberate boundary. A
    // decision's entire on-chain footprint is one WF_STEP|2 OP_RETURN, exactly
    // like form_input's — window.__v3.executeAssignment already builds the
    // draft (shell.js's payload.kind==='decision' branch) and shell.js's
    // broadcastDraft 'mindmap_decision' branch already collects the optionKey
    // via _collectDecisionChoice. inbox.js's "Workflow assignments" card has
    // been reaching all of that since Фаза 5.4 with no kind filter at all, so
    // the ONLY thing this whitelist did was make voting unreachable from the
    // mobile-first screen that the WF_ASSIGN's own invite link opens.
    //
    // W4.1 — a FUNCTION, not a frozen const: an open token-gated assignment's
    // eligibility resolves asynchronously (tokenEligible starts null), and
    // _renderActions() is called again once it settles — re-evaluating this
    // each time is what makes the button appear/disappear on that second call.
    function _canExecuteHere() {
      // Трек В — cosign_sign: only the NAMED signer can act (the signature
      // must come from the slot's own key, so a delegate's or token-holder's
      // wallet could never produce a reply the runner would accept). It keys
      // its reply on the RECORD's stepTag, not an integer index, so it is
      // deliberately exempt from the execStepIdx gate below.
      if (assignPayload?.kind === 'cosign_sign') return isMe && !!assignPayload.cosignReq;
      // 2026-08-09 (flows audit F1) — every other kind here completes by
      // writing `WF_STEP|1|wf|run|<stepIdx>|…`. Without a usable integer index
      // that record is unmatchable: the participant pays a fee, the run never
      // advances, and nothing on either side says why. Refuse instead.
      if (execStepIdx === null) return false;
      const eligible = isMe || (isOpenTokenGate && tokenEligible === true) || delegateEligible === true;
      return eligible && assignPayload && ['approval', 'form_input', 'decision', 'contract_step'].includes(assignPayload.kind);
    }

    // Фаза 2 (wf-signal-answer-ui-plan-2026-08-05.md) — a signal invitation
    // broadcast by the runner when a run parks on a signal wait. It is NOT
    // completed by a WF_STEP (the answer is a WF_SIGNAL matched by signalKey),
    // so it gets its own button that hands over to the Фаза 1 answer screen
    // rather than anything that queues a step-completion draft.
    const signalReqKey = assignPayload?.kind === 'signal_request' ? String(assignPayload.signalKey || '') : '';

    // W4.4 — only the NAMED actor (isMe) may hand its own slot off; a
    // delegate can't sub-delegate further (server.mjs/shell.js only resolve
    // ONE hop from cond.actors, so a second-hop delegation would silently do
    // nothing — the button is deliberately not offered to avoid that dead end).
    // Never for a signal invitation: tickSignalWaitStep checks allowFrom[]
    // membership only and never resolves delegations, so handing a signal slot
    // off would be a dead path that costs a real fee to discover.
    const canDelegateHere = isMe && !isOpenTokenGate && actorAddr && actorAddr !== '*' && !signalReqKey;

    function _renderActions() {
      const canExecuteHere = _canExecuteHere();
      // 2026-08-09 (flows audit F1) — say WHY the button is missing when the
      // reason is a malformed index rather than eligibility. Silent absence
      // here reads as "you're not allowed", which would be a lie.
      const badIdx = execStepIdx === null && assignPayload && assignPayload.kind !== 'cosign_sign' && !signalReqKey;
      // Фаза 5 (2026-08-09, flows-executor-honesty-plan) — payment/escrow/
      // grant/token_transfer are a DELIBERATE boundary (real fund-custody
      // complexity this lightweight, no-mindmap.js screen was never meant to
      // take on — see this file's header comment), but until now the only
      // visible sign of that was a bare "Open in MindMap" button with no
      // explanation. Indistinguishable from a bug. Say why, the same way
      // badIdx above already does for its own case.
      const BOUNDARY_REASON = {
        payment: 'sends real funds — building and signing that safely needs the full wallet/UTXO flow Flows has and this screen deliberately doesn\'t.',
        payment_split: 'sends real funds to multiple recipients in one transaction — same reason as a single payment.',
        escrow: 'locks real funds into a CLTV contract — needs a live block height and your own UTXOs, the same custody-sensitive build the Runs panel in Flows does.',
        grant: 'derives and wraps your flow key with live crypto — that key material never touches this lightweight screen.',
        token_transfer: 'needs a fresh scan of your current BSV-20/ordinal holdings before it can build a safe transfer — Flows\'s Contracts tab already does that scan.',
      };
      const boundaryReason = !canExecuteHere && !signalReqKey && !badIdx ? BOUNDARY_REASON[assignPayload?.kind] : null;
      const outputSats = (assignPayload?.paymentOutputs || []).reduce((sum, o) => sum + (Number(o?.sats) || 0), 0)
        || Number(assignPayload?.escrowSpec?.priceSats || 0);
      const actionName = {
        approval: 'approve this step', form_input: 'provide the requested values', decision: 'choose an option',
        contract_step: 'sign the contract action', payment: 'send the payment', payment_split: 'send the payments',
        escrow: 'lock the escrow funds', grant: 'grant access', token_transfer: 'transfer the token',
      }[assignPayload?.kind] || 'complete this step';
      const after = signalReqKey ? 'The running process receives your answer.'
        : 'After you broadcast it from your Outbox, the process can continue to its next eligible step.';
      actions.innerHTML = `
        <div class="wfi-card" id="wfi-receipt" style="text-align:left;margin-bottom:10px">
          <div class="wfi-badge">Before you continue</div>
          <div class="wfi-row"><span class="k">You will</span><span class="v">${esc(actionName)}</span></div>
          <div class="wfi-row"><span class="k">You pay</span><span class="v">${outputSats ? esc(outputSats + ' sat plus the miner fee') : 'the small miner fee for your signed transaction'}</span></div>
          <div class="wfi-row"><span class="k">Then</span><span class="v">${esc(after)}</span></div>
        </div>
        ${signalReqKey ? `<button class="wfi-btn primary" id="wfi-signal">📨 Answer this signal</button>` : ''}
        ${canExecuteHere ? `<button class="wfi-btn primary" id="wfi-execute">▶ Complete this step</button>` : ''}
        ${badIdx ? `<div class="wfi-note">⚠ This invite cannot be matched to a current run step. Nothing you sign here would register. Ask the flow owner for a fresh invite.<details><summary>Technical detail</summary>Invalid step index: <code>${esc(String(assignRecStepTag ?? stepIdxRaw ?? ''))}</code>.</details></div>` : ''}
        ${!badIdx && !canExecuteHere && !boundaryReason && !signalReqKey && myAddr ? `<div class="wfi-note">${isMe && !assignPayload ? 'The invitation could not be read from the network right now. Reload this page in a minute. Nothing was signed or spent.' : 'This wallet is not the address currently assigned to the step, or the assignment has moved. Nothing was signed or spent.'}</div>` : ''}
        ${boundaryReason ? `<div class="wfi-note">This step ${esc(boundaryReason)} Tap “Open in Flows” below to complete it there.</div>` : ''}
        ${boardId ? `<button class="wfi-btn${canExecuteHere || signalReqKey ? ' secondary' : ' primary'}" id="wfi-open">🗺 Open in Flows →</button>` : ''}
        ${canDelegateHere ? `<button class="wfi-btn secondary" id="wfi-delegate">🔁 Delegate to another address</button>` : ''}
        <button class="wfi-btn secondary" id="wfi-copy">🔗 Copy invite link</button>
        ${!boardId ? `<div class="wfi-note">Couldn't resolve which flow this belongs to yet — try again shortly, the record may still be indexing.</div>` : ''}
      `;
      actions.querySelector('#wfi-copy').onclick = async () => {
        const url = location.origin + '/e/' + assignTxid;
        try {
          if (!navigator.clipboard?.writeText) throw new Error('no clipboard API');
          await navigator.clipboard.writeText(url);
          actions.querySelector('#wfi-copy').textContent = '✅ Copied';
        } catch {
          await _promptAsync('Copy this link:', url);
        }
      };
      const openBtn = actions.querySelector('#wfi-open');
      if (openBtn) openBtn.onclick = () => ctx.navigate('mindmap', [boardId, step?.nodeId].filter(Boolean));
      const sigBtn = actions.querySelector('#wfi-signal');
      // Straight to the Фаза 1 screen, which re-derives the step from the
      // workflow's own published definition and re-runs the eligibility + run
      // gate itself — this invitation is advisory and is never treated as
      // proof that answering will be accepted.
      if (sigBtn) sigBtn.onclick = () => ctx.navigate('wf-invite', ['signal', wfId, signalReqKey]);
      const delegBtn = actions.querySelector('#wfi-delegate');
      if (delegBtn) delegBtn.onclick = async () => {
        const toAddr = await _promptAsync('Hand this step off to which BSV address? They will complete it with their own wallet — you can revoke this at any time by delegating back to yourself.');
        if (!toAddr) return;
        const expiryStr = await _promptAsync('Optional: expire this delegation after how many hours? (leave blank for no expiry)', '');
        const expiryHours = parseFloat(expiryStr);
        const expiry = expiryStr && !Number.isNaN(expiryHours) && expiryHours > 0
          ? Math.floor(Date.now() / 1000) + Math.round(expiryHours * 3600) : 0;
        delegBtn.textContent = '…'; delegBtn.disabled = true;
        try {
          await window.__v3.delegateWfActor({ wfId, toAddr: toAddr.trim(), expiry });
          delegBtn.textContent = '✅ Queued in your Outbox';
          const note = document.createElement('div');
          note.className = 'wfi-note';
          note.textContent = 'Open the Outbox (bottom drawer) to review and broadcast the delegation — the recipient can then complete this step from their own wallet.';
          actions.appendChild(note);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        } catch (e) {
          delegBtn.textContent = '🔁 Delegate to another address';
          delegBtn.disabled = false;
          _toast('Could not queue the delegation: ' + (e?.message || e));
        }
      };
      const execBtn = actions.querySelector('#wfi-execute');
      if (execBtn) execBtn.onclick = async () => {
        // W6.2 — contract_step gets its own inline param form instead of the
        // one-shot executeAssignment call every other kind uses (it may need
        // the participant to fill in method params first) — render it in
        // place of the actions area; "Cancel" restores this same button row.
        if (assignPayload.kind === 'contract_step') {
          await _renderContractStepForm(actions, { wfId, runId, stepIdx: execStepIdx, payload: assignPayload }, bc, _renderActions);
          return;
        }
        // Трек В — async co-sign: review + sign the pinned request in place.
        if (assignPayload.kind === 'cosign_sign') {
          await _renderCosignSignPanel(actions, { wfId, runId: assignRecRunId || runId || '', stepTag: assignRecStepTag ?? stepIdx, payload: assignPayload }, bc, _renderActions);
          return;
        }
        execBtn.textContent = '…'; execBtn.disabled = true;
        try {
          // NOTE: executeAssignment signs the WF_STEP with whichever wallet is
          // actually connected (never a value threaded through actorAddr) —
          // a delegate executing here naturally publishes its OWN signed
          // WF_STEP, exactly the shape _evalActorDoneWaitCondition's
          // delegation check expects. Passing actorAddr along is just for
          // the contract_step/payment/escrow/grant branches' meta bookkeeping.
          await window.__v3.executeAssignment({ wfId, runId, stepIdx: execStepIdx, actorAddr, payload: assignPayload, deadline, assignTxid });
          execBtn.textContent = '✅ Queued in your Outbox';
          const note = document.createElement('div');
          note.className = 'wfi-note';
          note.textContent = assignPayload.kind === 'form_input'
            ? 'Open the Outbox (bottom drawer) to fill in the values and broadcast — you never left this screen.'
            : assignPayload.kind === 'decision'
            ? 'Open the Outbox (bottom drawer) to pick your option and broadcast your vote — you never left this screen.'
            : 'Open the Outbox (bottom drawer) to review and broadcast — you never left this screen.';
          actions.appendChild(note);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        } catch (e) {
          execBtn.textContent = '▶ Complete this step';
          execBtn.disabled = false;
          _toast('Could not queue this step: ' + (e?.message || e));
        }
      };
    }
    _renderActions();
  }

  // ── WF_SIGNAL answer screen (2026-08-05) ─────────────────────────────────
  // docs/plans/wf-signal-answer-ui-plan-2026-08-05.md
  //
  // `wait(verify:'signal')` was the one participant channel with no answer UI
  // AND no discovery: the step names allowFrom[]/tokenGate but publishes no
  // invitation, so the party allowed to signal had nothing to find and nowhere
  // to go. tests/demo/45 hid that by hand-building the OP_RETURN in
  // page.evaluate() — "what a missing UI looks like when the test doesn't need
  // one".
  //
  // Nothing about the protocol or the runner changes here. This screen is
  // reached by a link the owner copies out of MindMap's Run panel
  // (/wf-invite/signal/<wfId>/<signalKey>) and it queues the SAME
  // WF_SIGNAL|1|… record tickSignalWaitStep (server.mjs ~4397) already reads.
  // 'signal' as the first param is the page discriminator: an assignTxid is
  // always 64-hex, so it can never collide — which is why this needs no new
  // ROUTES entry and no _redirects change.
  //
  // Deliberately NOT offered here: 🔁 Delegate. The runner checks a signal's
  // claimed address against allowFrom[] only — it never consults
  // _resolveWfDelegations — so a delegate button would be a dead path that
  // costs a real fee to discover. Protocol first, UI second.

  // Pure: the step this link points at. Matched by signalKey, NEVER by index —
  // the link doesn't carry one on purpose, so it can't rot when the author
  // inserts a step above it.
  function _wfiFindSignalStep(steps, signalKey) {
    if (!Array.isArray(steps) || !signalKey) return null;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      const c = s && s.waitCondition;
      if (!c || c.verify !== 'signal') continue;
      if (String(c.signalKey || '').trim() !== String(signalKey)) continue;
      return { ...s, idx: Number.isInteger(s.idx) ? s.idx : i };
    }
    return null;
  }

  // Pure: where the run(s) of this workflow stand relative to the signal step.
  // `runs` is the {runId: {steps:{idx:{status,ts}}, lastStatus}} shape BOTH the
  // detail worker and the anchor scan below produce.
  //   waiting  — parked on the step right now (the runner has emitted 'waiting')
  //   at       — on the step, no 'waiting' breadcrumb seen yet
  //   early    — hasn't reached it (see the baseline caveat in the verdict)
  //   past     — moved beyond it: a signal now is read by nobody
  //   terminal — done/failed/killed
  //   none     — no run at all yet
  // Best (most answerable) run wins, so one dead run can't disable the button
  // for a live one.
  const _WFI_TERMINAL = WF_RUN_TERMINAL;
  const _WFI_GATE_RANK = { waiting: 0, at: 1, early: 2, past: 3, terminal: 4 };
  function _wfiSignalRunGate(runs, signalIdx) {
    const entries = Object.entries(runs || {});
    if (!entries.length) return { state: 'none', runId: '' };
    let best = null;
    for (const [runId, r] of entries) {
      const last = String(r && r.lastStatus || '');
      let state;
      if (_WFI_TERMINAL.includes(last)) state = 'terminal';
      else {
        const idxs = Object.keys((r && r.steps) || {}).map(Number).filter(n => Number.isInteger(n));
        const cur = idxs.length ? Math.max(...idxs) : -1;
        if (cur > signalIdx) state = 'past';
        else if (cur < signalIdx) state = 'early';
        else state = String(r.steps[cur] ? r.steps[cur].status : (r.steps[String(cur)] || {}).status || '') === 'waiting' ? 'waiting' : 'at';
      }
      if (!best || _WFI_GATE_RANK[state] < _WFI_GATE_RANK[best.state]) best = { state, runId, lastStatus: last };
    }
    return best;
  }

  // Pure: gate → what the participant is told, and whether the button is live.
  // Same rationale as 🗳 Decide's disabled state (mindmap.js ~8994): better a
  // disabled button with a reason than a real fee spent on a record nobody
  // reads. The 'early'/'none' warning is deliberately specific rather than
  // soft — waitBaselineHeight (server.mjs 4141) pins the baseline to the chain
  // TIP at the moment the run reaches the step, and rowAfterBaseline only
  // accepts height 0 (mempool) or strictly above it. So a signal sent early
  // counts only while it is still unconfirmed when the run arrives.
  function _wfiSignalGateVerdict(gate, signalKey) {
    const key = String(signalKey || '');
    switch (gate && gate.state) {
      case 'waiting': return { blocked: false, tone: 'ok', text: `This run is waiting for '${key}' right now.` };
      case 'at':      return { blocked: false, tone: 'ok', text: 'This run is on the signal step.' };
      case 'early':   return { blocked: false, tone: 'warn', text: 'This run has not reached the signal step yet. A signal sent now counts only if it is still unconfirmed when the run gets there — once it is in a block at or below the run\'s baseline the runner ignores it, and the fee is spent for nothing.' };
      case 'none':    return { blocked: false, tone: 'warn', text: 'No run of this flow has started yet. A signal sent now counts only if it is still unconfirmed once a run reaches the step — otherwise the runner ignores it as older than the run\'s baseline.' };
      case 'past':    return { blocked: true, tone: 'bad', text: 'This run is past its signal step — a signal now would be ignored.' };
      case 'terminal':return { blocked: true, tone: 'bad', text: `This run has finished (${gate.lastStatus || 'terminal'}) — a signal now would be ignored.` };
      default:        return { blocked: false, tone: 'warn', text: '' };
    }
  }

  // Pure: mirrors tickSignalWaitStep's own payload rules (server.mjs 4451-4457)
  // so this screen never queues a record the runner would silently strip:
  // keys outside accept[] are dropped, '__*' is refused outright, and a value
  // containing '|' is an error here rather than a key the runner discards.
  // An ALL-empty payload is refused too — the runner would accept the signal
  // and advance the run having set nothing, which is never what the sender
  // meant and costs them a fee to discover.
  function _wfiValidateSignalValues(accept, values) {
    const out = {}, errors = {};
    for (const rawKey of (Array.isArray(accept) ? accept : [])) {
      const key = String(rawKey || '');
      if (!key || key.startsWith('__')) continue;
      const v = values ? values[key] : undefined;
      if (v === undefined || v === null || String(v).trim() === '') continue;
      const sv = String(v);
      if (sv.includes('|')) { errors[key] = 'cannot contain "|" — the runner drops a value with a pipe in it'; continue; }
      out[key] = sv;
    }
    return { values: out, errors, empty: !Object.keys(out).length };
  }

  // Pure — the draft itself. A generic op_return through the Outbox, exactly
  // like the co-sign reply above: no new plannedActionKind, no second
  // record-building path. runId is left EMPTY on purpose: the runner treats an
  // empty runId as "any run of this wfId" (server.mjs 4427), and a link handed
  // to an outsider neither knows nor should pin the current run id.
  function _wfiBuildSignalDraft({ wfId, signalKey, myAddr, values, stepIdx }) {
    const ts = Math.floor(Date.now() / 1000);
    const payloadB64 = btoa(unescape(encodeURIComponent(JSON.stringify(values || {}))));
    return {
      type: 'op_return', source: 'v3-wf-invite', sats: 0,
      label: `📨 Signal '${signalKey}' → ${String(wfId).slice(0, 12)}…`,
      record: `WF_SIGNAL|1|${wfId}||${signalKey}|${myAddr}|${payloadB64}|${ts}`,
      anchors: ['#wf_' + String(wfId).slice(0, 12), '#WF'],
      meta: { wfId, signalKey, kind: 'wf_signal', ...(Number.isInteger(stepIdx) ? { stepIdx } : {}) },
    };
  }

  // The workflows snapshot deliberately never carries steps[] — only
  // stepsCount (infra/indexer/transforms/workflows.mjs) — so a signal step's
  // waitCondition ALWAYS comes off the chain. Cheapest path first: the single
  // MM_WF tx the catalogue entry points at.
  async function _wfiFetchMmWfSteps(bc, txid) {
    if (!/^[0-9a-f]{64}$/i.test(txid || '')) return null;
    try {
      const tx = await bc.v2data.fetchTx(txid);
      const rec = tx ? bc.v2data?._decodeOpReturn?.(tx) : null;
      const payload = rec && rec.startsWith('MM_WF|') ? decodeMmWfPayload(rec) : null;
      return Array.isArray(payload?.steps) && payload.steps.length ? payload.steps : null;
    } catch { return null; }
  }

  // Full anchor scan of #wf_<wfId12> — the ONLY path that resolves a CHUNKED
  // (MM_WF|2, multi-part) definition, and the only one at all for a wfId the
  // indexer has never seen. Also folds the WF_RUN breadcrumbs sitting on the
  // same anchor into the {runId: {steps, lastStatus}} shape the detail worker
  // returns, so the run gate works with no indexer at all. Same parse mindmap.js
  // (_ingestWfRun / applyWfDefPayload) does, mirrored rather than imported —
  // the usual "no cross-module import" convention in this codebase.
  async function _wfiScanWfAnchor(bc, wfId) {
    const out = { steps: null, runs: {} };
    let addr = '';
    try { addr = bc.util?.addressFromHashtag?.('#wf_' + String(wfId).slice(0, 12)) || ''; } catch {}
    if (!addr || !bc.v2data?.fetchHistoryWithData) return out;
    // zeroConf: this screen is opened once, by a human who wants to answer NOW —
    // a definition (or a WF_RUN breadcrumb) still in the mempool is exactly the
    // case where "come back in ten minutes" would be the wrong answer. One extra
    // request, paid on a page that makes at most a handful.
    const rows = await bc.v2data.fetchHistoryWithData(addr, { fresh: true, zeroConf: true }).catch(() => []);
    const groups = new Map(); // gen:ownerAddr → {total, chunks:Map<idx,b64>}
    for (const row of (rows || [])) {
      const rec = row.op_return || '';
      if (rec.startsWith('MM_WF|')) {
        const f = rec.split('|');
        if (f[2] !== String(wfId)) continue;
        try {
          if (f[1] === '1') {
            const payload = JSON.parse(decodeURIComponent(escape(atob(f.slice(4).join('|')))));
            if (Array.isArray(payload?.steps) && payload.steps.length) out.steps = payload.steps;
          } else if (f[1] === '2') {
            const ownerAddr = f[4];
            const total = parseInt(f[5], 10), idx = parseInt(f[6], 10), gen = f[7];
            if (!ownerAddr || !Number.isInteger(total) || total < 1 || !Number.isInteger(idx) || idx < 0 || idx >= total || !gen) continue;
            const key = gen + ':' + ownerAddr;
            const g = groups.get(key) || { total, chunks: new Map() };
            g.total = total; g.chunks.set(idx, f.slice(8).join('|'));
            groups.set(key, g);
            if (g.chunks.size !== g.total) continue;
            let full = '';
            for (let i = 0; i < g.total; i++) full += g.chunks.get(i) || '';
            const payload = JSON.parse(decodeURIComponent(escape(atob(full))));
            if (Array.isArray(payload?.steps) && payload.steps.length) out.steps = payload.steps;
          }
        } catch { /* malformed payload — keep scanning */ }
      } else if (rec.startsWith('WF_RUN|')) {
        // WF_RUN|wfId|runId|stepIdx|status|txid|ts|runnerId|ctxHash|triggerKey
        const f = rec.split('|');
        if (f[1] !== String(wfId)) continue;
        const runId = f[2] || '';
        // Strict (2026-08-09): parseInt('3abc') is 3, so a bare parse silently
        // REINTERPRETS a malformed field as a different step rather than
        // rejecting it. Same parser the WF_ASSIGN path uses, so both agree
        // about which records are well-formed.
        const stepIdx = _wfiParseStepIdx(f[3]);
        const status = f[4] || '';
        const ts = parseInt(f[6], 10) || 0;
        if (!runId || stepIdx === null) continue;
        const r = out.runs[runId] || (out.runs[runId] = { steps: {}, lastStatus: null, lastTs: 0 });
        const prev = r.steps[stepIdx];
        if (!prev || ts >= (prev.ts || 0)) r.steps[stepIdx] = { status, ts };
        if (ts >= (r.lastTs || 0)) { r.lastStatus = status; r.lastTs = ts; }
      }
    }
    return out;
  }

  // C4 remainder — "money in transit" (docs/plans/flows-contracts-aaa-
  // development-plan-2026-08-15.md §3): on-demand, NOT auto-fetched on page
  // load (an owner with N workflows would otherwise turn one page paint into
  // an N-anchor-scan fan-out — the exact thing runsSummary's own comment
  // above already warns against for a cheaper case). Reuses the SAME anchor
  // _wfiScanWfAnchor already reads (#wf_<wfId12>) and the SAME record shapes
  // infra/lib/payout-projection.mjs / scripts/payout-report.mjs already
  // define server-side — WF_FUND is the plan, WF_PAYOUT is the fact, both
  // live on one anchor so one scan answers both. Deliberately NOT importing
  // that infra/lib module (a deploy/modules/*.js IIFE can't import a Node
  // ESM file, and the usual "no cross-module import" convention in this
  // codebase applies here too) — the parsing logic is small and duplicated
  // verbatim rather than re-derived, same as _wfiScanWfAnchor's own WF_RUN
  // parse mirrors mindmap.js's.
  // 2026-09-19 (аудит Flows, T4): продюсер (infra/lib/wf-fund.mjs buildWfFundRecord, mindmap.js _buildWfFundRecord) пишет
  // WF_FUND|1|wfId|ts — БЕЗ суммы; сумма депозита — это выход самой транзакции на адрес оператора раннера. Прежний разбор ждал
  // WF_FUND|1|wfId|sats|ts (форма, которой прод не производит) — реальный депозит был невидим: «Funded 0 sat», «Paid more than funded».
  function _wfiParseWfFundRecord(record) {
    if (typeof record !== 'string' || !record.startsWith('WF_FUND|')) return null;
    const p = record.split('|'); // WF_FUND|1|wfId|ts
    if (p.length < 4 || p[1] !== '1' || !p[2]) return null;
    return { wfId: p[2], ts: Number(p[3]) || 0 };
  }
  function _wfiParseWfPayoutRecord(record) {
    if (typeof record !== 'string' || !record.startsWith('WF_PAYOUT|')) return null;
    const p = record.split('|'); // WF_PAYOUT|1|wfId|runId|stepIdx|toAddr|sats|ts
    if (p.length < 8 || p[1] !== '1') return null;
    return { wfId: p[2], runId: p[3], sats: Number(p[6]) || 0, ts: Number(p[7]) || 0 };
  }
  async function _wfiScanFunds(bc, wfId) {
    let addr = '';
    try { addr = bc.util?.addressFromHashtag?.('#wf_' + String(wfId).slice(0, 12)) || ''; } catch {}
    if (!addr || !bc.v2data?.fetchHistoryWithData) return null;
    const rows = await bc.v2data.fetchHistoryWithData(addr, { fresh: true, zeroConf: true }).catch(() => null);
    if (!rows) return null; // network/fetch failure — distinct from "scanned, found nothing"
    // Как infra/lib/wf-fund.mjs verifyWfFundTx: депозит = транзакция с WF_FUND этого wfId, платящая >0 sat на адрес оператора раннера.
    const operators = new Set((bc.net?.listServices?.('workflow-runner') || []).map(x => x && x.operatorAddr).filter(Boolean));
    const paidToOperators = (tx) => (tx.vout || []).reduce((sum, o) => {
      const a = o?.scriptPubKey?.addresses || (o?.scriptPubKey?.address ? [o.scriptPubKey.address] : []);
      return a.some(x => operators.has(x)) ? sum + Math.round(Number(o.value || 0) * 1e8) : sum;
    }, 0);
    let fundedSats = 0, fundCount = 0, paidSats = 0, paidCount = 0, fundUnreadable = 0, fundUnpriced = 0;
    for (const row of rows) {
      const rec = row.op_return || '';
      const f = _wfiParseWfFundRecord(rec);
      if (f && f.wfId === String(wfId)) {
        if (!operators.size) { fundUnpriced++; continue; } // адреса оператора не знаем — сумму честно назвать нельзя
        let tx = null; const txid = row.tx_hash || row.txid;
        try { tx = txid ? await bc.v2data.fetchTx?.(txid) : null; } catch {}
        if (!tx || !Array.isArray(tx.vout)) { fundUnreadable++; continue; }
        const sats = paidToOperators(tx);
        if (sats > 0) { fundedSats += sats; fundCount++; }
        continue;
      }
      const p = _wfiParseWfPayoutRecord(rec);
      if (p && p.wfId === String(wfId)) { paidSats += p.sats; paidCount++; }
    }
    const out = { fundedSats, fundCount, paidSats, paidCount, remainingSats: fundedSats - paidSats };
    if (fundUnreadable) out.fundUnreadable = fundUnreadable;
    if (fundUnpriced) out.fundUnpriced = fundUnpriced;
    return out;
  }

  async function _mountSignal(container, ctx) {
    _ensureCss();
    const bc = ctx.bitclaw;
    // ctx.params — Router._segments() already decodeURIComponent'd every one.
    const [, wfIdRaw, signalKeyRaw] = ctx.params || [];
    const wfId = String(wfIdRaw || '').trim();
    const signalKey = String(signalKeyRaw || '').trim();
    container.innerHTML = _shell();
    const body = container.querySelector('#wfi-body');
    body.innerHTML = '<div class="wfi-spin"></div>';

    if (!wfId || !signalKey) {
      body.innerHTML = `<div class="wfi-empty">This signal link is missing the flow id or the signal key — ask whoever sent it for a fresh one.</div>`;
      return;
    }
    if (signalKey.includes('|')) {
      body.innerHTML = `<div class="wfi-empty">This signal key contains a "|", which can never appear in a WF_SIGNAL record — the flow has to be republished with a different key.</div>`;
      return;
    }

    let detail = null;
    try { detail = await bc.data?.fetchWorkflowDetail?.(wfId); } catch {}
    const ownerAddr = detail?.workflow?.ownerAddr || '';
    const boardId = detail?.workflow?.boardId || '';
    let runs = detail?.runs && Object.keys(detail.runs).length ? detail.runs : null;

    let steps = await _wfiFetchMmWfSteps(bc, detail?.workflow?.txid);
    if (!steps || !runs) {
      const scan = await _wfiScanWfAnchor(bc, wfId);
      if (!steps) steps = scan.steps;
      if (!runs && Object.keys(scan.runs).length) runs = scan.runs;
    }

    // W10's lesson (mindmap.js ~3601): when the data isn't there, say so —
    // never render a form over a definition this screen could not verify.
    if (!steps) {
      body.innerHTML = `<div class="wfi-card">
        <div class="wfi-badge">📨 Signal request</div>
        <div class="wfi-h1">Couldn't load this flow</div>
        <div class="wfi-sub">Neither the index nor a direct chain scan of this flow's anchor returned its definition. It may still be confirming, or the link's flow id may be wrong. Nothing is shown rather than a form built on a guess — try again in a minute.</div>
        <div class="wfi-row"><span class="k">Flow</span><span class="v" style="font-family:monospace">${esc(wfId)}</span></div>
      </div>`;
      return;
    }
    const step = _wfiFindSignalStep(steps, signalKey);
    if (!step) {
      body.innerHTML = `<div class="wfi-card">
        <div class="wfi-badge">📨 Signal request</div>
        <div class="wfi-h1">No step listens for '${esc(signalKey)}'</div>
        <div class="wfi-sub">This flow's published definition has no signal step with that key — the link is probably stale, or the flow was republished with a different one. Ask the owner for a fresh link.</div>
        <div class="wfi-row"><span class="k">Flow</span><span class="v" style="font-family:monospace">${esc(wfId)}</span></div>
      </div>`;
      return;
    }

    const cond = step.waitCondition || {};
    const accept = (Array.isArray(cond.accept) ? cond.accept : []).map(String).filter(k => k && !k.startsWith('__'));
    const allowFrom = (Array.isArray(cond.allowFrom) ? cond.allowFrom : []).filter(Boolean);
    const tokenGate = cond.tokenGate || null;
    const myAddr = bc.wallet?.getAddress?.() || '';
    const gate = _wfiSignalRunGate(runs, step.idx);
    const verdict = _wfiSignalGateVerdict(gate, signalKey);

    // Eligibility, checked with exactly what the runner checks (and in the same
    // AND-order): allowFrom membership — when the list is non-empty — plus, if
    // the step declares one, a live token-holding check. `null` = still
    // resolving / no wallet to check with.
    const namedOk = allowFrom.length ? allowFrom.includes(myAddr) : true;
    let tokenOk = tokenGate ? null : true;

    const toneCol = { ok: '#3fb950', warn: '#f7931a', bad: '#f85149' };
    body.innerHTML = `
      <div class="wfi-card">
        <div class="wfi-badge">📨 Signal request</div>
        <div class="wfi-h1">${esc(step.label || step.nodeId || `Signal '${signalKey}'`)}</div>
        <div class="wfi-sub">A running flow is waiting for a value from outside it. What you send is published as your own signed transaction — the flow verifies it came from your key, not just that it names you.
          <a class="wfi-help" href="/help#wf-actors" target="_blank" rel="noopener">New to this? Read what that means →</a></div>
        ${ownerAddr ? `<div class="wfi-row"><span class="k">Asked by</span><span class="v" title="${esc(ownerAddr)}">${esc(shortAddr(ownerAddr))}</span></div>` : ''}
        <div class="wfi-row"><span class="k">Flow</span><span class="v" style="font-family:monospace">${esc(wfId)}</span></div>
        <div class="wfi-row"><span class="k">Signal</span><span class="v" style="font-family:monospace">${esc(signalKey)}</span></div>
        <div class="wfi-row"><span class="k">Who may answer</span><span class="v">${allowFrom.length
          ? esc(allowFrom.length === 1 ? shortAddr(allowFrom[0]) : `${allowFrom.length} named address(es)`)
          : (tokenGate ? 'any ' + esc(_wfiTokenGateLabel(tokenGate)) : 'anyone')}${allowFrom.length && tokenGate ? ' + ' + esc(_wfiTokenGateLabel(tokenGate)) : ''}</span></div>
        <div class="wfi-row" id="wfi-sig-elig"><span class="k">Your eligibility</span><span class="v">${myAddr
          ? (namedOk ? (tokenGate ? 'checking…' : '✅ eligible') : '❌ this wallet is not on the allow-list')
          : 'connect a wallet to check'}</span></div>
        ${verdict.text ? `<div class="wfi-row"><span class="k">Run status</span><span class="v" style="color:${toneCol[verdict.tone] || 'inherit'}">${esc(verdict.text)}</span></div>` : ''}
      </div>
      <div id="wfi-onboard"></div>
      <div class="wfi-card" id="wfi-sig-form">
        <div class="wfi-sub" style="margin-bottom:4px">${accept.length
          ? 'These are the only values this step accepts — anything else is ignored by the flow.'
          : 'This step declares no accepted values, which the runner refuses outright. Ask the owner to republish it.'}</div>
        ${accept.map(k => `
          <div style="margin:10px 0">
            <label style="display:block;font-size:11.5px;color:var(--c-text3,#7d8590);margin-bottom:4px">${esc(k)}</label>
            <input type="text" data-wfi-sig-field="${esc(k)}" style="width:100%;box-sizing:border-box;padding:8px;border-radius:6px;border:1px solid var(--c-border2,#30363d);background:var(--c-bg3,#21262d);color:var(--c-text,#e6edf3);font-size:13px"/>
            <div class="wfi-note" style="text-align:left;margin-top:3px;display:none" data-wfi-sig-err="${esc(k)}"></div>
          </div>`).join('')}
      </div>
      <div id="wfi-sig-status" class="wfi-note"></div>
      <div id="wfi-actions" class="wfi-actions"></div>
      <div class="wfi-note">Your answer is queued in your own Outbox — nothing is published until you broadcast it there, with your own key, from this device.</div>
    `;

    const onboard = body.querySelector('#wfi-onboard');
    const actions = body.querySelector('#wfi-actions');
    const statusEl = body.querySelector('#wfi-sig-status');

    if (!myAddr) {
      onboard.innerHTML = `
        <div class="wfi-card wfi-onboard">
          <div class="wfi-sub" style="margin-bottom:12px">No wallet connected yet. Create one in about 30 seconds — it's just a key pair, free, and stays only on this device. You'll need a few sats in it to broadcast your answer.</div>
          <button class="wfi-btn primary" id="wfi-create-wallet">🔑 Create a wallet</button>
        </div>`;
      onboard.querySelector('#wfi-create-wallet').onclick = () => {
        try {
          const SDK = bc.util?.sdk;
          const pk = SDK.PrivateKey.fromRandom();
          const wif = pk.toWif ? pk.toWif() : pk.toWIF();
          bc.wallet.connect(wif);
          onboard.innerHTML = `<div class="wfi-card"><div class="wfi-sub">✅ Wallet created: <strong>${esc(shortAddr(bc.wallet.getAddress()))}</strong>. Reload this link once it has a few sats — a signal is a real transaction.</div></div>`;
        } catch (e) { _toast('Could not create a wallet: ' + (e?.message || e)); }
      };
    }

    if (myAddr && tokenGate) {
      window.__v3?.checkTokenHolding?.(myAddr, tokenGate).then(r => {
        tokenOk = !!r?.met;
        const el = body.querySelector('#wfi-sig-elig .v');
        if (el) el.textContent = !namedOk ? '❌ this wallet is not on the allow-list'
          : tokenOk ? `✅ eligible (holding ${r.amount})` : `❌ not eligible (holding ${r?.amount ?? 0})`;
        _renderSignalActions();
      }).catch(() => {
        tokenOk = false;
        const el = body.querySelector('#wfi-sig-elig .v');
        if (el) el.textContent = '⚠️ could not check the token gate (network) — try again shortly';
        _renderSignalActions();
      });
    }

    function _blockedReason() {
      if (!accept.length) return 'This step accepts no values — the runner refuses it, so there is nothing to send.';
      if (!myAddr) return 'Connect or create a wallet first — a signal is a transaction you sign yourself.';
      if (!namedOk) return 'Only the addresses this step names may answer it. Signing from this wallet would spend a fee on a record the flow drops.';
      if (tokenGate && tokenOk === null) return 'Checking whether this wallet holds the gated asset…';
      if (tokenGate && tokenOk === false) return 'This step is token-gated and this wallet does not hold the asset — the flow would drop the signal.';
      if (verdict.blocked) return verdict.text;
      return '';
    }

    function _renderSignalActions() {
      const reason = _blockedReason();
      actions.innerHTML = `
        <button class="wfi-btn primary" id="wfi-sig-send"${reason ? ' disabled title="' + esc(reason) + '"' : ''}>📨 Queue my answer</button>
        ${boardId ? `<button class="wfi-btn secondary" id="wfi-sig-open">🗺 Open in Flows →</button>` : ''}
        <button class="wfi-btn secondary" id="wfi-sig-copy">🔗 Copy this link</button>
        ${reason ? `<div class="wfi-note">${esc(reason)}</div>` : ''}
      `;
      const openBtn = actions.querySelector('#wfi-sig-open');
      if (openBtn) openBtn.onclick = () => ctx.navigate('mindmap', [boardId, step.nodeId].filter(Boolean));
      actions.querySelector('#wfi-sig-copy').onclick = async () => {
        const url = location.origin + '/wf-invite/signal/' + encodeURIComponent(wfId) + '/' + encodeURIComponent(signalKey);
        try {
          if (!navigator.clipboard?.writeText) throw new Error('no clipboard API');
          await navigator.clipboard.writeText(url);
          actions.querySelector('#wfi-sig-copy').textContent = '✅ Copied';
        } catch {
          await _promptAsync('Copy this link:', url);
        }
      };
      const sendBtn = actions.querySelector('#wfi-sig-send');
      if (!sendBtn || sendBtn.disabled) return;
      sendBtn.onclick = async () => {
        const values = {};
        for (const k of accept) {
          const el = body.querySelector(`[data-wfi-sig-field="${CSS.escape(k)}"]`);
          if (el) values[k] = el.value;
        }
        const checked = _wfiValidateSignalValues(accept, values);
        for (const k of accept) {
          const errEl = body.querySelector(`[data-wfi-sig-err="${CSS.escape(k)}"]`);
          if (!errEl) continue;
          errEl.textContent = checked.errors[k] ? '⚠️ ' + checked.errors[k] : '';
          errEl.style.display = checked.errors[k] ? 'block' : 'none';
        }
        if (Object.keys(checked.errors).length) { statusEl.textContent = '❌ Fix the highlighted value(s) first.'; return; }
        if (checked.empty) {
          statusEl.textContent = '❌ Fill in at least one value — an empty signal would release the step while setting nothing, which is never what you meant.';
          return;
        }
        sendBtn.disabled = true; sendBtn.textContent = '…';
        try {
          await bc.outbox.addDraft(_wfiBuildSignalDraft({ wfId, signalKey, myAddr, values: checked.values, stepIdx: step.idx }));
          statusEl.textContent = '✅ Queued in your Outbox — review and broadcast it there (bottom drawer). Broadcast from the SAME wallet you queued it with: the flow verifies the transaction\'s funding signature against the address baked into the record, and drops it as forged if they differ.';
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        } catch (e) {
          statusEl.textContent = '❌ Could not queue the signal: ' + (e?.message || e);
          sendBtn.disabled = false; sendBtn.textContent = '📨 Queue my answer';
        }
      };
    }
    _renderSignalActions();
  }

  // ── B4: "My Processes" — everything I own or am assigned to ────────────
  async function _mountMine(container, ctx) {
    _ensureCss();
    const bc = ctx.bitclaw;
    container.innerHTML = _shell();
    const body = container.querySelector('#wfi-body');
    body.innerHTML = '<div class="wfi-spin"></div>';

    const myAddr = bc.wallet?.getAddress?.();
    if (!myAddr) {
      body.innerHTML = `${_MINE_TOP}<div class="wfi-empty">Connect a wallet to see the flows you own or take part in, and the steps waiting for you.</div>`;
      return;
    }

    let snap = null;
    try { snap = await bc.data?.fetch?.('workflows', { force: true }); } catch {}
    const workflows = snap?.workflows || {};
    const runs = snap?.runs || {};
    const workerAssignments = (snap?.assignments && snap.assignments[myAddr]) || [];

    // Merge in any still-fresh provisional entries (populated by
    // _handleMineTxPush straight from a verified TX_PUSH) the worker
    // snapshot hasn't caught up with yet. Same non-authoritative,
    // display-only rule as mindmap.js's _wfProvisional: the moment the real
    // entry shows up in workerAssignments, drop the provisional one — real
    // data always wins.
    const nowMs = Date.now();
    for (const [txid, p] of Object.entries(_provisionalMine)) {
      const stale = nowMs - p.receivedAt > _MINE_PROVISIONAL_TTL_MS;
      const superseded = workerAssignments.some(a => a.txid === txid || (a.wfId === p.wfId && a.stepIdx === p.stepIdx));
      if (stale || superseded) delete _provisionalMine[txid];
    }
    const provisionalExtras = Object.entries(_provisionalMine).map(([txid, p]) => ({
      wfId: p.wfId, runId: p.runId, stepIdx: p.stepIdx, deadline: p.deadline, txid, _provisional: true,
    }));
    const assignments = [...workerAssignments, ...provisionalExtras];

    const owned = Object.entries(workflows).filter(([, w]) => w.ownerAddr === myAddr);

    // Фаза 6 (2026-08-09, flows-executor-honesty-plan) — best-effort "who is
    // this run waiting on" for the owner's OWN progress line. Cheap: it only
    // ever reads snapshot data already fetched for this render (assignments
    // is `snap.assignments[myAddr]` alone, not every actor's — a full
    // "who's blocking every one of my workflows" answer needs the per-wfId
    // detail endpoint, same one _showWfInvitesModal already uses; deliberately
    // NOT fetched here for N owned workflows, to avoid turning one page paint
    // into an N-request fan-out). What IS free: if the run happens to be
    // waiting on YOU (the owner can also be an assignee on their own board),
    // this cross-references it from data already in hand.
    function runsSummary(wfId) {
      const byRun = runs[wfId] || {};
      const ids = Object.keys(byRun);
      if (!ids.length) return { status: 'published', text: 'no runs yet' };
      // Most recently updated run represents "current" for the summary row.
      let best = null, bestId = null;
      for (const id of ids) { const r = byRun[id]; if (!best || (r.lastTs || 0) >= (best.lastTs || 0)) { best = r; bestId = id; } }
      const stepsCount = Number(workflows[wfId]?.stepsCount) || 0;
      const curStep = Number.isInteger(best.stepIdx) ? best.stepIdx : null;
      // "step 3 of 7" — 1-based for a human reading it; curStep is the index
      // of the step the run is CURRENTLY on (0-based), so +1 reads as
      // "on its 4th step", matching how the compile-preview table already
      // numbers rows starting at 1.
      const progress = (curStep !== null && stepsCount > 0) ? `step ${curStep + 1} of ${stepsCount}` : null;
      const waitingOnMe = curStep !== null && assignments.some(a => a.wfId === wfId && a.runId === bestId && a.stepIdx === curStep);
      const status = best.lastStatus || best.archived && best.lastStatus || 'unknown';
      return {
        status,
        text: `${ids.length} run${ids.length > 1 ? 's' : ''}`,
        progress, waitingOnMe,
        stuck: _isStuck(status, best.lastTs),
      };
    }

    // C4 — stuck runs surface first: a dashboard whose whole point is
    // catching "this needs attention" should not bury it at scroll-position
    // N among healthy runs sorted by insertion order.
    const ownedSummaries = owned.map(([wfId, w]) => [wfId, w, runsSummary(wfId)]);
    ownedSummaries.sort((a, b) => (b[2].stuck ? 1 : 0) - (a[2].stuck ? 1 : 0));
    const ownedHtml = ownedSummaries.length ? ownedSummaries.map(([wfId, w, s]) => {
      const color = WF_STATUS_COLOR[s.status] || '#8b949e';
      const byRun = runs[wfId] || {};
      const lastTs = Math.max(0, ...Object.values(byRun).map(r => r.lastTs || 0));
      const whenStr = lastTs ? fmtRelTime(Math.floor(lastTs / 1000)) : '';
      const progressBit = s.progress ? ` · ${esc(s.progress)}${s.waitingOnMe ? ' (waiting on you)' : ''}` : '';
      const stuckDays = lastTs ? Math.floor((Date.now() - lastTs) / 86400000) : 0;
      const stuckBadge = s.stuck
        ? `<span class="wfi-mine-status" style="color:#f85149" title="No progress in ${stuckDays} day(s) — the same threshold infra/tg-bridge alerts on when Telegram notifications are enabled">⏳ stuck ${stuckDays}d</span>`
        : '';
      return `<div class="wfi-mine-item" data-nav-board="${esc(w.boardId)}" data-nav-wf="${esc(wfId)}">
        <div class="wfi-mine-top"><span>${esc(w.title || wfId)}</span>${stuckBadge}<span class="wfi-mine-status" style="color:${color}">${esc(s.status)}</span></div>
        <div class="wfi-mine-sub">Owner · ${esc(s.text)}${progressBit} · ${esc(w.stepsCount || '?')} step(s) total${whenStr ? ' · ' + esc(whenStr) : ''}</div>
        <div class="wfi-mine-sub" style="opacity:.6;font-family:monospace">${esc(wfId)}</div>
        <div class="wfi-mine-funds" data-funds-wf="${esc(wfId)}">
          <button type="button" class="wfi-funds-btn" data-check-funds="${esc(wfId)}" onclick="event.stopPropagation()">💰 Check funds</button>
        </div>
      </div>`;
    }).join('') : '';

    // Newest-first: an assignment list is a work queue, and the thing you were
    // just handed is the thing you care about. Also the order the bounded
    // label-resolution below spends its budget in.
    assignments.sort((x, y) => (y.ts || 0) - (x.ts || 0));

    // Фаза 6 — three groups instead of one flat list.
    const { nowAssigns, queuedAssigns, expiredAssigns } = _groupMineAssignments(assignments, runs);

    function renderAssignRow(a, { queued } = {}) {
      const w = workflows[a.wfId] || {};
      const dl = fmtDeadline(a.deadline);
      const statusChip = a._provisional
        ? `<span class="wfi-mine-status" style="color:#8b949e" title="Seen live via TX_PUSH, envelope-verified — not yet confirmed by the indexer. Finalizes once the real record lands.">⚪ 0-conf</span>`
        : (dl ? `<span class="wfi-mine-status" style="color:${dl.expired ? '#f85149' : '#f7931a'}">${dl.expired ? 'expired' : 'due ' + dl.text}</span>` : '');
      const stepLabel = _structuredLabel(bc, a);
      const whenStr = a.ts ? fmtRelTime(a.ts) : '';
      const queuedNote = queued ? ' · not your turn yet' : '';
      return `<div class="wfi-mine-item" data-nav-invite="${esc(a.txid || '')}" data-nav-board="${esc(w.boardId || '')}" data-fallback-wf="${esc(a.wfId)}" data-fallback-run="${esc(a.runId)}" data-fallback-step="${esc(a.stepIdx)}">
        <div class="wfi-mine-top"><span class="wfi-mine-label" data-label-txid="${esc(a.txid || '')}">${esc(stepLabel)}</span>${statusChip}</div>
        <div class="wfi-mine-sub">Assigned to you${whenStr ? ' · ' + esc(whenStr) : ''}${queuedNote}</div>
        <div class="wfi-mine-sub" style="opacity:.6;font-family:monospace" data-wf-name="${esc(a.wfId)}">${esc(a.wfId)} · step ${esc(a.stepIdx)}</div>
      </div>`;
    }

    const nowHtml = nowAssigns.map(a => renderAssignRow(a)).join('');
    const queuedHtml = queuedAssigns.map(a => renderAssignRow(a, { queued: true })).join('');
    const expiredHtml = expiredAssigns.map(a => renderAssignRow(a)).join('');

    body.innerHTML = `
      ${_MINE_TOP}
      ${owned.length ? `<div class="wfi-mine-sec"><div class="wfi-mine-hdr">As owner (${owned.length})</div>${ownedHtml}</div>` : ''}
      ${nowAssigns.length ? `<div class="wfi-mine-sec"><div class="wfi-mine-hdr">Waiting on you now (${nowAssigns.length})</div>${nowHtml}</div>` : ''}
      ${queuedAssigns.length ? `<div class="wfi-mine-sec"><div class="wfi-mine-hdr" title="Assigned to you, but the run hasn't reached this step yet">In queue (${queuedAssigns.length})</div>${queuedHtml}</div>` : ''}
      ${expiredAssigns.length ? `<div class="wfi-mine-sec"><div class="wfi-mine-hdr" title="Past deadline — hidden from the normal queue, but still completable if the run is still waiting">Expired (${expiredAssigns.length})</div>${expiredHtml}</div>` : ''}
      ${!owned.length && !assignments.length ? `<div class="wfi-empty">No flows yet. Start one in Flows, or wait for an invite link.</div>` : ''}
    `;

    _nameFlows(bc, body, workflows).catch(() => {});

    body.querySelectorAll('[data-nav-invite]').forEach(el => {
      el.onclick = () => {
        const invTxid = el.getAttribute('data-nav-invite');
        // '-' for a missing runId — see the note in _mountInvite's destructure.
        if (invTxid) { ctx.navigate('wf-invite', [invTxid, el.getAttribute('data-fallback-wf'), el.getAttribute('data-fallback-run') || '-', el.getAttribute('data-fallback-step')]); return; }
        const boardId = el.getAttribute('data-nav-board');
        if (boardId) ctx.navigate('mindmap', [boardId]);
      };
    });
    body.querySelectorAll('[data-nav-board]:not([data-nav-invite])').forEach(el => {
      el.onclick = () => { const b = el.getAttribute('data-nav-board'); if (b) ctx.navigate('mindmap', [b]); };
    });

    // C4 remainder — "money in transit", strictly on click (see _wfiScanFunds's
    // own comment for why this is never auto-fetched on page load).
    body.querySelectorAll('[data-check-funds]').forEach(btn => {
      btn.onclick = async (ev) => {
        ev.stopPropagation();
        const wfId = btn.getAttribute('data-check-funds');
        // CSS.escape is undefined in this repo's offline/fake-DOM test
        // harnesses — a bare call silently breaks event binding for the
        // WHOLE render (see contracts.js:3351's own note on this exact
        // failure mode); guard like contracts.js:12951 already does.
        const escSel = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(wfId) : wfId;
        const holder = body.querySelector(`.wfi-mine-funds[data-funds-wf="${escSel}"]`);
        if (!holder) return;
        btn.disabled = true;
        btn.textContent = '⏳ scanning…';
        const result = await _wfiScanFunds(bc, wfId).catch(() => null);
        if (result === null) {
          holder.innerHTML = `<span class="wfi-mine-sub" style="color:#f85149">Could not scan funds — try again.</span>`;
          return;
        }
        const sat = n => Number(n).toLocaleString('en-US') + ' sat';
        if (!result.fundCount && !result.paidCount && !result.fundUnreadable && !result.fundUnpriced) {
          holder.innerHTML = `<span class="wfi-mine-sub" style="opacity:.7">No WF_FUND/WF_PAYOUT records on this flow's anchor.</span>`;
          return;
        }
        const remainColor = result.remainingSats < 0 ? '#f85149' : (result.remainingSats > 0 ? '#f7931a' : '#3fb950');
        const overpaidNote = result.remainingSats < 0
          ? `<div class="wfi-mine-sub" style="color:#f85149">⚠ Paid more than funded — check WF_REQUIRE_FUNDING.</div>` : '';
        const noFundNote = (!result.fundCount && result.paidCount)
          ? `<div class="wfi-mine-sub" style="color:#f7931a">⚠ Paid with zero WF_FUND on record — this rail isn't paying from a deposited budget.</div>` : '';
        const unreadNote = (result.fundUnreadable || result.fundUnpriced)
          ? `<div class="wfi-mine-sub" style="color:#f7931a">⚠ ${result.fundUnreadable ? result.fundUnreadable + ' deposit transaction(s) could not be read' : ''}${result.fundUnreadable && result.fundUnpriced ? '; ' : ''}${result.fundUnpriced ? result.fundUnpriced + ' deposit(s) not priced — the runner address is unknown here' : ''} — the funded figure may be understated.</div>` : '';
        holder.innerHTML = `
          <div class="wfi-mine-sub">Funded ${sat(result.fundedSats)} (${esc(result.fundCount)}) · Paid ${sat(result.paidSats)} (${esc(result.paidCount)})
            · <b style="color:${remainColor}">In transit: ${sat(result.remainingSats)}</b></div>
          ${overpaidNote}${noFundNote}${unreadNote}`;
      };
    });

    // ── Fallback label pass — AFTER paint, bounded, fire-and-forget ─────────
    // Only for rows the snapshot couldn't label; newest _LABEL_EAGER_MAX only;
    // _LABEL_CONCURRENCY at a time. The list is already on screen and fully
    // clickable before any of this runs — a slow or rate-limited WOC now
    // degrades a label into "Step 3", it does not withhold the page.
    const needLabel = assignments
      .filter(a => a.txid && !a.label && _labelCache(bc)[a.txid] === undefined)
      .slice(0, _LABEL_EAGER_MAX);
    if (needLabel.length) {
      const gen = ++_mineRenderGen; // a newer mount/repoll invalidates this pass
      _pool(needLabel.map(a => async () => {
        await _resolveAssignLabel(bc, a);
        if (gen !== _mineRenderGen || !_root?.isConnected) return;
        const txt = _labelCache(bc)[a.txid];
        if (!txt) return;
        const el = body.querySelector(`.wfi-mine-label[data-label-txid="${a.txid}"]`);
        if (el) el.textContent = txt;
      }), _LABEL_CONCURRENCY);
    }
  }

  // ── H2.2 (round-2 plan, G2-2) — grant-invite screen ─────────────────────
  // /e/<EK_GRANT_INVITE txid>#k=<hex> — the receiving side of a MindMap
  // `grant` step (wrapKey:'aes-invite'). The record itself (public, on an
  // anchor) only carries a wrapped/encrypted board key; the ONE key that
  // actually unwraps it rides in the URL *fragment*, which browsers never
  // send to a server (same convention contracts.js's Co-Build session key
  // already established — see docs/new-module-guide.md § Fragment-safety).
  // This screen decrypts client-side and hands the recovered board key to
  // bc.mindmap.saveGrantedBoardKey (core.js — shared storage so mindmap.js's
  // own _deriveBoardKey, running in a LATER page load, can find it).

  // Pure — same regex convention as contracts.js's Co-Build key extraction
  // (_deepCobuildKey), 256-bit hex key.
  function _extractInviteKeyHex(hash) {
    const m = String(hash || '').match(/k=([0-9a-f]{64})/i);
    return m ? m[1].toLowerCase() : null;
  }
  function _giHexBytes(hex) {
    return new Uint8Array(hex.match(/.{2}/g).map(h => parseInt(h, 16)));
  }
  function _giB64Bytes(b64) {
    const s = atob(b64); const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  // Decrypts the wrapped board-key hex given the invite key + the record's
  // ivB64/encB64 fields. Throws on a wrong/tampered key (AES-GCM auth tag
  // mismatch) — caller shows a friendly error rather than silently dropping,
  // since (unlike a public gossip channel) this IS the one and only chance
  // this specific link gets to deliver its key.
  async function _decryptGrantInvite(inviteKeyHex, ivB64, encB64) {
    const key = await crypto.subtle.importKey('raw', _giHexBytes(inviteKeyHex), 'AES-GCM', false, ['decrypt']);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: _giB64Bytes(ivB64) }, key, _giB64Bytes(encB64));
    return new TextDecoder().decode(pt);
  }

  async function _mountGrantInvite(container, ctx) {
    _ensureCss();
    const bc = ctx.bitclaw;
    const [grantTxid, scope, boardId, toAddr, ivB64, encB64, expiresAtRaw] = ctx.params || [];
    container.innerHTML = _shell();
    const body = container.querySelector('#wfi-body');
    body.innerHTML = '<div class="wfi-spin"></div>';

    if (!grantTxid || !boardId || !ivB64 || !encB64) {
      body.innerHTML = `<div class="wfi-empty">This invite link is missing information — ask whoever sent it for a fresh one.</div>`;
      return;
    }
    const expiresAt = Number(expiresAtRaw) || 0;
    if (expiresAt && expiresAt < Math.floor(Date.now() / 1000)) {
      body.innerHTML = `<div class="wfi-card"><div class="wfi-badge">🔑 Flow access invite</div><div class="wfi-h1">This invite has expired</div><div class="wfi-sub">Ask the flow owner for a fresh invite link.</div></div>`;
      return;
    }
    const inviteKeyHex = _extractInviteKeyHex(location.hash);
    if (!inviteKeyHex) {
      body.innerHTML = `<div class="wfi-card"><div class="wfi-badge">🔑 Flow access invite</div><div class="wfi-h1">Missing access key</div><div class="wfi-sub">This link is incomplete — the access key normally rides after a "#" at the very end of the URL. Make sure you copied/opened the FULL link, not a shortened or truncated version.</div></div>`;
      return;
    }

    let boardKeyHex = null;
    try { boardKeyHex = await _decryptGrantInvite(inviteKeyHex, ivB64, encB64); }
    catch { /* wrong/tampered key — boardKeyHex stays null, handled below */ }
    if (!boardKeyHex) {
      body.innerHTML = `<div class="wfi-card"><div class="wfi-badge">🔑 Flow access invite</div><div class="wfi-h1">Could not unlock this invite</div><div class="wfi-sub">The access key in this link doesn't match the invite's on-chain record — it may have been corrupted when copied/shared. Ask for a fresh link.</div></div>`;
      return;
    }

    // P1-11 (flows-combined-review-2026-08-28, seams §6.2) — scope the saved
    // grant to whichever wallet is active in THIS browser right now, so a
    // later switch to a different wallet here can't keep using it (see the
    // ownerAddr check in core.js's grantedBoardKeyHex).
    const myAddr = bc.wallet?.getAddress?.() || null;
    bc.mindmap?.saveGrantedBoardKey?.(boardId, boardKeyHex, expiresAt, myAddr);

    body.innerHTML = `
      <div class="wfi-card">
        <div class="wfi-badge">🔑 Flow access invite</div>
        <div class="wfi-h1">✅ Access unlocked</div>
        <div class="wfi-sub">You now have the ${esc(scope || 'board')} content key for this flow on this device. Nothing was sent to any server — the key was decrypted entirely in your browser.</div>
        <div class="wfi-row"><span class="k">Flow</span><span class="v" style="font-family:monospace">${esc(boardId)}</span></div>
        ${toAddr ? `<div class="wfi-row"><span class="k">Granted to</span><span class="v" title="${esc(toAddr)}">${esc(shortAddr(toAddr))}${myAddr && myAddr === toAddr ? ' (you)' : ''}</span></div>` : ''}
      </div>
      <div id="wfi-actions" class="wfi-actions">
        <button class="wfi-btn primary" id="wfi-open-board">🗺 Open in Flows →</button>
      </div>
      <div class="wfi-note">This screen shows on-chain data plus a key that only YOUR browser ever saw. No key material was published — the record itself carries only a wrapped/encrypted blob.</div>
    `;
    body.querySelector('#wfi-open-board').onclick = () => ctx.navigate('mindmap', [boardId]);
  }

  // ── Guest seat (2026-12-10, flows-growth-directions §2) ──────────────────
  // /wf-invite/join/<joinId>#w=<invite key>&n=<label>
  // A person with no wallet takes a participant seat in someone's flow. Their
  // browser makes its own key (or uses the connected wallet) and spends the
  // owner's invite coin in one transaction that carries WF_JOIN — the claim
  // and the fee money arrive together. See bc.wfGuest in core.js.
  const _GUEST_LINK_KEY = 'bc_v3_wf_guest_link_';
  async function _mountJoin(container, ctx) {
    _ensureCss();
    const bc = ctx.bitclaw;
    const joinId = String((ctx.params || [])[1] || '').trim().toLowerCase();
    container.innerHTML = _shell();
    const body = container.querySelector('#wfi-body');
    const G = bc.wfGuest;
    if (!G) { body.innerHTML = '<div class="wfi-empty">This page needs a newer version of the site — reload it.</div>'; return; }
    // The invite key rides in the fragment. Read it once, keep it for this tab
    // only (a reload must still work) and take it out of the address bar, so
    // it is not left in a screenshot or a copied URL.
    let link = G.parseLink(typeof location !== 'undefined' ? location.hash : '');
    try {
      if (link) {
        sessionStorage.setItem(_GUEST_LINK_KEY + joinId, location.hash);
        history.replaceState(null, '', location.pathname + location.search);
      } else {
        link = G.parseLink(sessionStorage.getItem(_GUEST_LINK_KEY + joinId) || '');
      }
    } catch {}
    if (!/^[0-9a-f]{12}$/.test(joinId) || !link) {
      body.innerHTML = '<div class="wfi-card"><div class="wfi-badge">🎟 Invitation</div><div class="wfi-h1">This invitation link is incomplete</div><div class="wfi-sub">The part after "#" carries the invitation itself. Ask whoever sent it to copy the whole link again.</div></div>';
      return;
    }
    const title = link.label ? esc(link.label) : 'a participant';
    const head = `<div class="wfi-badge">🎟 Invitation</div><div class="wfi-h1">You're invited to a flow as ${title}</div>`;

    // bc.wallet keeps a plain key only for this tab; it survives a restart
    // only encrypted under a passphrase. A guest who closes the tab without
    // one loses the seat — so ask right after the claim, and keep asking here.
    const keyBackup = () => {
      if (!bc.wallet?.getWif?.()) return '';
      const saved = !!bc.wallet?.hasEncrypted?.();
      return `
      <div class="wfi-card">
        <div class="wfi-sub"><strong>Keep your key.</strong> Your seat belongs to a key that lives only in this browser. ${saved ? 'It is saved on this device under your passphrase; a copy somewhere private protects you if this device is lost.' : 'Right now it lives only until you close this tab — save it with a passphrase.'}</div>
        <div class="wfi-actions">
          ${saved ? '' : '<button class="wfi-btn primary" id="wfj-save-key">🔐 Save with a passphrase</button>'}
          <button class="wfi-btn" id="wfj-copy-key">📋 Copy my key</button>
        </div>
      </div>`;
    };
    const wireBackup = (redraw) => {
      body.querySelector('#wfj-save-key')?.addEventListener('click', () => {
        try { bc.wallet._showSetPassphraseModal(() => redraw && redraw()); }
        catch { _toast('Open Wallet in the menu to set a passphrase.'); }
      });
      body.querySelector('#wfj-copy-key')?.addEventListener('click', async () => {
        const w = bc.wallet?.getWif?.();
        if (!w) { _toast('This wallet keeps its key in an extension — back it up there.'); return; }
        try { await navigator.clipboard.writeText(w); _toast('Key copied. Store it somewhere private.'); }
        catch { _toast('Could not copy — open Wallet in the menu to back the key up.'); }
      });
    };

    const render = async () => {
      body.innerHTML = '<div class="wfi-spin"></div>';
      let st;
      try { st = await G.findClaim({ joinId, joinAddr: link.joinAddr }); }
      catch (e) {
        body.innerHTML = `<div class="wfi-card">${head}<div class="wfi-sub">Could not read the invitation from the network: ${esc(e?.message || e)}</div><button class="wfi-btn" id="wfj-retry">↻ Try again</button></div>`;
        body.querySelector('#wfj-retry').onclick = render;
        return;
      }
      const myAddr = bc.wallet?.getAddress?.() || '';
      if (st.claimed) {
        const mine = myAddr && st.guestAddr === myAddr;
        body.innerHTML = mine
          ? `<div class="wfi-card">${head}
               <div class="wfi-sub">✅ The seat is yours: <strong>${esc(shortAddr(st.guestAddr))}</strong>. When a step waits for you, it appears in Flows → My Flows (and in your Inbox).</div>
               <div class="wfi-actions"><button class="wfi-btn primary" id="wfj-mine">🧭 Open My Flows</button></div>
             </div>${keyBackup()}`
          : `<div class="wfi-card">${head}
               <div class="wfi-sub">This invitation has already been used by <strong>${esc(shortAddr(st.guestAddr))}</strong>${myAddr ? '' : ' (if that was you, connect the wallet you joined with)'}. An invitation works once — ask the sender for a new one.</div>
             </div>`;
        body.querySelector('#wfj-mine')?.addEventListener('click', () => ctx.navigate('wf-mine'));
        wireBackup(render);
        return;
      }
      if (!st.funded) {
        body.innerHTML = `<div class="wfi-card">${head}
          <div class="wfi-sub">The invitation is not active yet: the sender's payment for it has not reached the network, or it was withdrawn. If they just made it, wait a minute.</div>
          <button class="wfi-btn" id="wfj-retry">↻ Check again</button></div>`;
        body.querySelector('#wfj-retry').onclick = render;
        return;
      }
      body.innerHTML = `<div class="wfi-card">${head}
          <div class="wfi-sub">Taking the seat writes your address into the blockchain so the flow can ask you for your steps. The sender pays the fees: about ${Number(st.balance || 0).toLocaleString('en-US')} sat come to your address for your answers. You don't need to buy anything.</div>
          ${myAddr ? `<div class="wfi-sub">You will join as <strong>${esc(shortAddr(myAddr))}</strong> (the wallet connected now).</div>` : '<div class="wfi-sub">No wallet yet? The button below makes one in this browser — a key pair, nothing to install.</div>'}
          <div class="wfi-actions"><button class="wfi-btn primary" id="wfj-claim">${myAddr ? '🎟 Take the seat' : '🔑 Create a wallet and take the seat'}</button></div>
          <div class="wfi-note">The sender never learns your key, so nobody else can answer in your name.</div>
        </div>`;
      body.querySelector('#wfj-claim').onclick = async (ev) => {
        const btn = ev.currentTarget; btn.disabled = true; btn.textContent = '⏳ Taking the seat…';
        try {
          let addr = bc.wallet?.getAddress?.() || '';
          if (!addr) {
            const pk = bc.util.sdk.PrivateKey.fromRandom();
            await bc.wallet.connect(pk.toWif ? pk.toWif() : pk.toWIF());
            addr = bc.wallet.getAddress();
          }
          const r = await G.claim({ joinId, wif: link.wif, guestAddr: addr });
          try { sessionStorage.removeItem(_GUEST_LINK_KEY + joinId); } catch {}
          const done = () => {
            body.innerHTML = `<div class="wfi-card">${head}
                <div class="wfi-sub">✅ Done. The seat is yours: <strong>${esc(shortAddr(addr))}</strong>; ${Number(r.sponsoredSats || 0).toLocaleString('en-US')} sat arrived for your fees. The sender sees your seat once the transaction reaches the network (seconds).</div>
                <div class="wfi-actions"><button class="wfi-btn primary" id="wfj-mine">🧭 Open My Flows</button></div>
                <div class="wfi-note">Transaction ${esc(String(r.txid || '').slice(0, 16))}…</div>
              </div>${keyBackup()}`;
            body.querySelector('#wfj-mine').onclick = () => ctx.navigate('wf-mine');
            wireBackup(done);
          };
          done();
          if (bc.wallet?.getWif?.() && !bc.wallet?.hasEncrypted?.()) {
            try { bc.wallet._showSetPassphraseModal(done, { secondary: { label: 'Later (the key is lost when this tab closes)', onClick: done } }); } catch {}
          }
        } catch (e) {
          const msg = String(e?.message || e);
          // Someone got there first (the coin is gone) → re-read and say who.
          if (/No UTXOs|All UTXOs pending|mempool-conflict|missing inputs|already spent/i.test(msg)) { render(); return; }
          btn.disabled = false; btn.textContent = '🎟 Take the seat';
          _toast('Could not take the seat: ' + msg);
        }
      };
    };
    await render();
  }

  window.BitClawV2Modules['wf-invite'] = {
    meta: { title: 'Process', icon: '🧭', color: '#58a6ff', version: '1.1.0' },
    mount(container, ctx) {
      _root = container; _ctx = ctx;
      const page = ctx.page || 'wf-invite';
      const run = () => (
        page === 'wf-mine' ? _mountMine(container, ctx)
        : page === 'grant-invite' ? _mountGrantInvite(container, ctx)
        // /wf-invite/signal/<wfId>/<signalKey> (2026-08-05) — a THIRD screen on
        // the existing 'wf-invite' page rather than a fourth route: params[0]
        // is the discriminator, and an assignTxid (always 64-hex) can never be
        // the literal 'signal', so no ROUTES/_redirects change is needed.
        : (ctx.params?.[0] === 'signal') ? _mountSignal(container, ctx)
        // /wf-invite/join/<joinId>#w=… — a guest seat (flows-growth §2); same
        // discriminator trick as 'signal' above.
        : (ctx.params?.[0] === 'join') ? _mountJoin(container, ctx)
        : _mountInvite(container, ctx)
      ).catch(e => {
        container.innerHTML = `<div class="wfi-wrap"><div class="wfi-body"><div class="wfi-empty">Something went wrong loading this: ${esc(e?.message || e)}</div></div></div>`;
      });
      run();
      // Live-ish refresh for "My Processes" (worker snapshot updates ~every
      // tick) — cheap since bc.data.fetch has its own 90s cache/SWR layer.
      if (page === 'wf-mine') {
        _pollTimer = setInterval(run, 45000);
        // Fast path: a verified WF_ASSIGN TX_PUSH landing on our own addr:
        // channel triggers an immediate refetch instead of waiting out the
        // 45s poll (see _handleMineTxPush above).
        const bc = ctx.bitclaw;
        const myAddr = bc.wallet?.getAddress?.();
        if (bc.ws?.available && myAddr) {
          try {
            // No matching unsub in unmount() on purpose: bc.ws's channel set
            // is a flat, un-ref-counted Set shared by the whole session, and
            // shell.js already subs this same addr: channel for the whole
            // connected lifetime (core.js:7514) — unsubbing here would kill
            // it for every other module (inbox, etc), not just this one.
            bc.ws.sub(['addr:' + myAddr]);
            _mineRefetch = run;
            bc.ws.onTxPush?.(_handleMineTxPush);
            _txPushHandler = _handleMineTxPush;
          } catch {}
        }
      }
    },
    unmount() {
      if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
      if (_txPushHandler) {
        try { _ctx?.bitclaw?.ws?.offTxPush?.(_txPushHandler); } catch {}
        _txPushHandler = null;
      }
      _mineRefetch = null;
      _root = null; _ctx = null;
    },
    __test: {
      extractInviteKeyHex: _extractInviteKeyHex,
      decryptGrantInvite: _decryptGrantInvite,
      decodeWfAssignPayload,
      decodeMmWfPayload,
      // Фаза 6 (2026-08-09, flows-executor-honesty-plan) — My Flows work queue
      structuredLabel: _structuredLabel,
      groupMineAssignments: _groupMineAssignments,
      // W6.2 (round-4 plan) — one-click contract_step
      canonicalContractName: _wfiCanonicalContractName,
      adapterCandidates: _wfiAdapterCandidates,
      ensureScryptLib: _wfiEnsureScryptLib,
      ensureAdapter: _wfiEnsureAdapter,
      fetchContractState: _wfiFetchContractState,
      parseStructured: _wfiParseStructured,
      buildContractCallDraft: _wfiBuildContractCallDraft,
      renderContractStepForm: _renderContractStepForm,
      // Трек В — async co-sign
      buildCosignStepDraft: _wfiBuildCosignStepDraft,
      renderCosignSignPanel: _renderCosignSignPanel,
      // WF_SIGNAL answer screen (2026-08-05)
      tokenGateLabel: _wfiTokenGateLabel,
      findSignalStep: _wfiFindSignalStep,
      signalRunGate: _wfiSignalRunGate,
      signalGateVerdict: _wfiSignalGateVerdict,
      validateSignalValues: _wfiValidateSignalValues,
      buildSignalDraft: _wfiBuildSignalDraft,
      scanWfAnchor: _wfiScanWfAnchor,
      mountSignal: _mountSignal,
      // "My Processes" instant-render provisional badge (2026-07-21)
      handleMineTxPush: _handleMineTxPush,
      provisionalMine() { return _provisionalMine; },
      resetProvisionalMine() { _provisionalMine = {}; },
      // Bounded label resolution (2026-07-27 assignment-growth fix)
      assignLabel: _assignLabel,
      resolveAssignLabel: _resolveAssignLabel,
      pool: _pool,
      labelCache(bc) { return _labelCache(bc); },
      resetLabelCache() { _assignLabelCache = null; },
      // C4 (flows-contracts-aaa-development-plan-2026-08-15.md §3) — dashboard stuck-badge
      isStuck: _isStuck,
      // C4 remainder — "money in transit" on-demand check
      parseWfFundRecord: _wfiParseWfFundRecord,
      parseWfPayoutRecord: _wfiParseWfPayoutRecord,
      scanFunds: _wfiScanFunds,
    },
  };
})();
