/**
 * BitClaw v3 — Core services (bc.* namespace)
 * Extracted from v3-shell.js (docs/optimization-plan.md § 2.2, 2026-07-04).
 * Responsibility: wallet, crypto, chain I/O, outbox/settings/profiles state
 * machines, everything under bc.* that ISN'T layout/routing/DOM. Loaded as a
 * CRITICAL module BEFORE v3-shell.js (shell reads bc.* at mount time).
 * NO DOM manipulation, NO reference to State/Bus/Router/MENU/CSS or any other
 * v3-shell.js-local symbol — this file must be loadable stand-alone.
 */
(function () {
  'use strict';

  const bc = window.bitclaw;
  if (!bc) { console.error('v3-core: window.bitclaw not found'); return; }

  // Load guard — mirrors v3-shell.js's own guard so re-navigation / eager-load
  // races can't double-run this and re-poly­fill already-native services.
  if (window.__v3_core_active) { console.warn('[v3-core] already active, skipping re-init'); return; }
  window.__v3_core_active = true;

  // Service capability matrix. Lives on the shared bc object (not a local
  // closure var) specifically so v3-shell.js's Protocol view (_protocolView,
  // _maybeShowFallbackBanner) can still read it after the split — those read
  // bc._svcCap, not a same-file local anymore.
  bc._svcCap = bc._svcCap || {};
  function _setSvc(name, level) { bc._svcCap[name] = level; }

  // ── Off-Cloudflare proxy origin ────────────────────────────────────────────
  // BitClaw's WOC/history/fetch proxy runs on Hetzner (api.1bitclaw.com, Caddy →
  // api-proxy.service) rather than the same-origin Cloudflare Pages Function, to
  // stay under CF's free-tier daily request limit (the /api/* Functions were
  // burning ~94k req/day). Empty string = same-origin (unchanged) for local dev,
  // *.pages.dev previews, and self-hosters; only the canonical prod host offloads
  // to Hetzner. The bc.net 'node' provider (on-chain NODE_REG / Network panel)
  // still overrides this builtin default.
  //
  // 2026-07-29 — api.1bitclaw.com (Hetzner Helsinki) went fully unreachable
  // from an entire ISP/region for hours (route dropped inside the ISP's own
  // backbone, well before reaching Hetzner — confirmed via check-host.net
  // global probes while every local/relay probe timed out). A same-origin
  // mirror was stood up on a second box (Oracle Cloud, Singapore-reachable)
  // at api-sg.1bitclaw.com — same Caddy site block, same cert, same routes,
  // reached over a TCP relay so it stays live even if Helsinki's own network
  // path from a given region is cut. _BC_API_ORIGIN is now `let`, not `const`:
  // a boot-time probe (below) and the reactive fallbacks in _wocFetchWithFallback
  // / broadcast() mutate it in place, and every call site that interpolates it
  // (all of them do `${_BC_API_ORIGIN}/...`) picks up the switch for free
  // without needing its own patch — they close over the variable, not a copy.
  let _BC_API_ORIGIN = (typeof location !== 'undefined' &&
    /(^|\.)1bitclaw\.com$/.test(location.hostname || '')) ? 'https://api.1bitclaw.com' : '';
  const _BC_API_ORIGIN_PRIMARY  = _BC_API_ORIGIN;
  const _BC_API_ORIGIN_FALLBACK = _BC_API_ORIGIN ? 'https://api-sg.1bitclaw.com' : '';
  const _API_ORIGIN_STICKY_KEY  = 'bc_v3_api_origin_fallback_until';

  if (_BC_API_ORIGIN_FALLBACK) {
    // Sticky switch: if we detected an outage recently (last 10 min), start
    // this page load on the mirror immediately instead of eating another
    // timeout on the dead primary. Expires on its own so a recovered primary
    // gets tried again without needing a manual reset.
    try {
      const until = Number(bc.store?.get?.(_API_ORIGIN_STICKY_KEY) || 0);
      if (until && Date.now() < until) _BC_API_ORIGIN = _BC_API_ORIGIN_FALLBACK;
    } catch {}

    const _switchToFallbackOrigin = () => {
      if (_BC_API_ORIGIN === _BC_API_ORIGIN_FALLBACK) return;
      _BC_API_ORIGIN = _BC_API_ORIGIN_FALLBACK;
      try { bc.store?.set?.(_API_ORIGIN_STICKY_KEY, String(Date.now() + 10 * 60_000)); } catch {}
      try { window.dispatchEvent(new CustomEvent('bc:api-origin:fallback', { detail: { origin: _BC_API_ORIGIN } })); } catch {}
      console.warn('[v3-core] ' + _BC_API_ORIGIN_PRIMARY + ' unreachable — switched to mirror ' + _BC_API_ORIGIN_FALLBACK);
    };
    bc._switchToFallbackApiOrigin = _switchToFallbackOrigin; // reactive fallbacks below call this

    // Boot-time probe (non-blocking — module load never waits on this). Only
    // needed when we didn't already start on the mirror via the sticky check.
    if (_BC_API_ORIGIN === _BC_API_ORIGIN_PRIMARY && typeof fetch === 'function') {
      (async () => {
        try {
          const sig = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(4000) : undefined;
          const r = await fetch(_BC_API_ORIGIN_PRIMARY + '/keeper/health', { signal: sig, cache: 'no-store' });
          if (!r.ok) _switchToFallbackOrigin();
        } catch { _switchToFallbackOrigin(); }
      })();
    }
  }

if (!bc.store) {
    bc.store = {
      get: k => localStorage.getItem(k),
      set: (k, v) => localStorage.setItem(k, v),
      remove: k => localStorage.removeItem(k),
      getJSON: (k, fb=null) => { try { return JSON.parse(localStorage.getItem(k)) ?? fb; } catch { return fb; } },
      setJSON: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
    };
    _setSvc('store', 'fallback_persistent');
  } else { _setSvc('store', 'native'); }

  // H3.1 (round-2 plan, G3-1) — bc.intent: a typed, one-shot cross-module
  // data handoff that doesn't inflate the URL (positional params only,
  // today's only mechanism — "create a task from this MindMap node",
  // "open contracts with a pre-filled deploy form" have no clean way to
  // travel there otherwise). post() stashes {action, payload, backRef} in a
  // SINGLE localStorage slot and asks shell to navigate — core.js can't
  // call Router directly (split-core.mjs moved it out of this file), so it
  // reuses the exact same bc:navigate-request event bc.wallet's
  // forgot-passphrase flow already dispatches for the same reason, rather
  // than inventing a second navigation-request channel. take() consumes the
  // slot EXACTLY once (typically called from a module's own mount()) — a
  // stale intent left over from a refresh/back-button remount is gone the
  // first time anything reads it, never silently re-applied twice. backRef
  // = {page, params} is what H3.4's shell-level back-chip renders "← back
  // to X" from (peek() lets shell read it without consuming it).
  if (!bc.intent) {
    bc.intent = {
      _KEY: 'bc_v3_intent',
      post(page, { action, payload, backRef } = {}) {
        try { bc.store.setJSON(this._KEY, { action: action || null, payload: payload ?? null, backRef: backRef || null, ts: Date.now() }); }
        catch {}
        try { window.dispatchEvent(new CustomEvent('bc:navigate-request', { detail: { page } })); } catch {}
      },
      take() {
        let v = null;
        try { v = bc.store.getJSON(this._KEY, null); } catch {}
        try { bc.store.remove(this._KEY); } catch {}
        return v;
      },
      peek() {
        try { return bc.store.getJSON(this._KEY, null); } catch { return null; }
      },
    };
    _setSvc('intent', 'native_v3');
  }

(function() {
    const _id = bc.identity || {};
    const _patched = {
      id: _id.id || null,
      address: _id.address || null,
      name: _id.name || null,
      isConnected: typeof _id.isConnected === 'function' ? _id.isConnected : () => !!_id.address,
      getAddress: typeof _id.getAddress === 'function' ? _id.getAddress : () => _id.address || null,
      getPublicKey: typeof _id.getPublicKey === 'function' ? _id.getPublicKey : () => null,
    };
    try { Object.defineProperty(bc, 'identity', { value: _patched, writable: true, configurable: true }); }
    catch(_) { bc.identity = _patched; }
  })();

{
    // Contract state decoded off-chain (adapter.decodeState()) commonly comes
    // back with `int` fields as native BigInt — sCrypt's int type isn't
    // JS-Number-safe at full precision. JSON.stringify has no BigInt support
    // and throws synchronously (uncaught, crashes the whole save) the moment
    // one reaches a draft's meta/state — found 2026-07-20 queuing an
    // incrementOnChain() spend on a plain int-state contract (Counter).
    // Stringify defensively wherever a draft (which can carry decoded state)
    // gets persisted, rather than chasing every call site that might produce
    // a BigInt.
    const _jsonStringifySafe = (v) => JSON.stringify(v, (_k, val) => typeof val === 'bigint' ? val.toString() : val);
    const _OKEY = 'bc_v3_outbox';
    // bc.outbox.beginAgentWindow (WebMCP): until this time, new drafts are stamped meta.viaWebMcp.
    let _oAgentWindowUntil = 0;
    const _oLoad = () => { try { return JSON.parse(localStorage.getItem(_OKEY) || '[]'); } catch { return []; } };
    // Keep only the newest `keep` terminal-status (sent/failed/rejected)
    // drafts — those are pure history, safe to drop; anything still
    // pending/needs_approval/approved/broadcasting is untouched regardless
    // of age.
    const _oPruneTerminal = (items, keep) => {
      const terminal = items.filter(x => ['sent', 'failed', 'rejected'].includes(x.status));
      if (terminal.length <= keep) return items;
      terminal.sort((a, b) => (a.updatedAt || a.createdAt || 0) - (b.updatedAt || b.createdAt || 0));
      const drop = new Set(terminal.slice(0, terminal.length - keep).map(x => x.id));
      return items.filter(x => !drop.has(x.id));
    };
    // BUG FIX #2 (found 2026-07-24, continuous-table Phase 1's very first
    // live test — same session as the fix above, count-based pruning alone
    // turned out insufficient): a FEW terminal drafts can individually be
    // huge (poker.js's rawTxHex embeds the ~350KB PokerV12 script — up to
    // ~700KB as a UTF-16 JS string) and blow the quota well before reaching
    // `keep`=20 items. Strip the heavy, no-longer-needed payload fields from
    // terminal-status drafts FIRST (byte-targeted — a draft that already
    // broadcast/failed/was rejected never needs its raw hex again, only the
    // txid/label/summary for history) before falling back to dropping whole
    // items by count.
    const _HEAVY_TOP_KEYS = ['lockingScriptHex', 'initState'];
    const _HEAVY_META_KEYS = ['rawTxHex'];
    const _oStripHeavy = (items) => items.map(x => {
      if (!['sent', 'failed', 'rejected'].includes(x.status)) return x;
      const hasHeavyTop = _HEAVY_TOP_KEYS.some(k => x[k]);
      const hasHeavyMeta = x.meta && _HEAVY_META_KEYS.some(k => x.meta[k]);
      if (!hasHeavyTop && !hasHeavyMeta) return x;
      const y = { ...x };
      for (const k of _HEAVY_TOP_KEYS) if (y[k]) y[k] = null;
      if (hasHeavyMeta) {
        y.meta = { ...y.meta };
        for (const k of _HEAVY_META_KEYS) if (y.meta[k]) y.meta[k] = null;
      }
      return y;
    });
    // BUG FIX (found 2026-07-24, poker.js commitHand retry loop on a real
    // 3-player mainnet session): bc_v3_outbox never pruned old sent/failed/
    // rejected drafts, so a busy real-money session with large contract
    // scripts eventually exceeds the localStorage quota — and every module's
    // EVERY subsequent addDraft() threw uncaught (no try/catch here),
    // silently bricking all further broadcasts for the rest of the session,
    // app-wide. On quota failure: strip heavy payloads from terminal drafts
    // first (usually enough on its own), then additionally drop the oldest
    // terminal-status drafts by count if that alone doesn't free enough.
    const _oSave = d => {
      try {
        localStorage.setItem(_OKEY, _jsonStringifySafe(d));
      } catch (e) {
        const stripped = _oStripHeavy(d);
        try { localStorage.setItem(_OKEY, _jsonStringifySafe(stripped)); return; } catch {}
        const pruned = _oPruneTerminal(stripped, 20);
        if (pruned.length < stripped.length) {
          try { localStorage.setItem(_OKEY, _jsonStringifySafe(pruned)); return; } catch {}
        }
        throw e;
      }
    };
    const _oEmit = () => {
      window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
      window.dispatchEvent(new CustomEvent('bc:approvals:updated'));
    };
    const _oActivePfId = () => localStorage.getItem('bc_v3_active_profile') || '';
    // BUG-01 (browser QA 2026-08-21) — the address of the wallet that is
    // connected RIGHT NOW, i.e. the key that would actually sign. Defensive
    // because bc.wallet is built later in this file than bc.outbox is.
    const _oAuthorAddr = () => {
      try { return bc.wallet?.getAddress?.() || bc.identity?.getAddress?.() || ''; } catch { return ''; }
    };
    const _oInWalletScope = (item, walletAddr = _oAuthorAddr()) => {
      if (!item?.authorAddr) return !walletAddr;
      return !!walletAddr && item.authorAddr === walletAddr;
    };

    // ── Run Context (v2 plan Фаза 1) ────────────────────────────────────────
    // runCtx = { <key>: <string> } — a flat dict living ONE per bundle (Run),
    // in localStorage bc_v3_wf_ctx_<bundleId>. It is a deterministic derivative
    // of the on-chain records the run has already produced (any participant/
    // runner can reconstruct it by re-parsing those records) — nothing here is
    // itself a source of truth. Mirror in infra/workflow-runner/server.mjs
    // (run.ctx in state.json) — keep the two resolvers' placeholder grammar in
    // lockstep, same discipline as the docsig shell/engine parity requirement.
    const _CTX_PREFIX = 'bc_v3_wf_ctx_';
    function _ctxKey(bundleId) { return _CTX_PREFIX + bundleId; }
    function _ctxLoad(bundleId) {
      if (!bundleId) return {};
      try { return JSON.parse(localStorage.getItem(_ctxKey(bundleId)) || '{}') || {}; } catch { return {}; }
    }
    function _ctxSave(bundleId, map) {
      if (!bundleId) return;
      try { localStorage.setItem(_ctxKey(bundleId), JSON.stringify(map || {})); } catch {}
    }

    // step.extract rules (set at compile time from the node's actionSpec, carried
    // on the draft as `.extract`) pull data OUT of a just-sent/just-matched record
    // into runCtx. `from: 'state'` (decodeState of a contract) needs an adapter +
    // fetchTx — that capability lives in the browser workflow engine / shell, not
    // here, so it's handled at the wait-poller / contract-step layer (Фаза 2.4),
    // not in this generic core resolver. The three sources below are enough for
    // any plain OP_RETURN tx/wait step and need zero extra deps:
    //   { key, from:'txid' }                       → the txid itself
    //   { key, from:'rec',     idx }                → record.split('|')[idx]
    //   { key, from:'recjson', field, path? }       → JSON.parse(tail from field on), optional dot-path
    //   { key, from:'recjson_b64', field, path? }   → same, but base64-decode the tail first
    //                                                 (WF_ASSIGN/WF_STEP payload_b64 — Фаза 4.2)
    function _extractOne(rule, src) {
      try {
        switch (rule.from) {
          case 'txid': return src.txid || '';
          case 'rec': {
            const parts = String(src.rec || '').split('|');
            const v = parts[Number(rule.idx)];
            return v == null ? '' : v;
          }
          case 'recjson': {
            // Same convention as every other JSON-tail record format in this codebase
            // (TC2|id|<json>, AA2|id|<json>, ...): the JSON payload is always the LAST
            // field, so REJOIN from `field` to the end before parsing — a naive
            // parts[field] truncates the JSON at its first unescaped '|' (very
            // plausible: JSON.stringify does not escape '|' in string values).
            const parts = String(src.rec || '').split('|');
            const raw = parts.length > Number(rule.field) ? parts.slice(Number(rule.field)).join('|') : null;
            if (raw == null) return '';
            const json = JSON.parse(raw);
            if (!rule.path) return typeof json === 'object' ? JSON.stringify(json) : String(json ?? '');
            const val = rule.path.split('.').reduce((v, k) => (v == null ? v : v[k]), json);
            return val == null ? '' : (typeof val === 'object' ? JSON.stringify(val) : String(val));
          }
          // v2 plan Фаза 4.2 — WF_ASSIGN/WF_STEP's payload field is base64(JSON),
          // NOT raw JSON (chosen specifically so a form_input's free-text values
          // can't corrupt the pipe-delimited record — see mindmap.js
          // _wrapStepForActor's payload comment). Base64's alphabet has NO '|'
          // character, so — UNLIKE 'recjson' above — a straight parts[field]
          // index is correct here; this field is also NOT necessarily the last
          // one (WF_STEP has `ts` after payload_b64), so the tail-rejoin trick
          // 'recjson' needs would be WRONG here — it would glue the following
          // field(s) onto the base64 string and break decoding.
          case 'recjson_b64': {
            const parts = String(src.rec || '').split('|');
            const rawB64 = parts[Number(rule.field)];
            if (rawB64 == null) return '';
            let json;
            try { json = JSON.parse(decodeURIComponent(escape(atob(rawB64)))); } catch { return ''; }
            if (!rule.path) return typeof json === 'object' ? JSON.stringify(json) : String(json ?? '');
            const val = rule.path.split('.').reduce((v, k) => (v == null ? v : v[k]), json);
            return val == null ? '' : (typeof val === 'object' ? JSON.stringify(val) : String(val));
          }
          // mindmap-workflow-productization-plan.md Фаза 4.3 — the satoshi total
          // _evalPaymentWaitCondition (shell.js) found paid to the wait address.
          case 'payment': return src.paidSats != null ? String(src.paidSats) : '';
          default: return '';
        }
      } catch { return ''; }
    }
    function _oApplyExtract(sent, src) {
      const rules = Array.isArray(sent?.extract) ? sent.extract : null;
      if (!rules || !rules.length || !sent.bundleId) return;
      const ctxMap = _ctxLoad(sent.bundleId);
      let changed = false;
      for (const rule of rules) {
        if (!rule?.key) continue;
        const val = String(_extractOne(rule, src) ?? '');
        if (ctxMap[rule.key] !== val) { ctxMap[rule.key] = val; changed = true; }
      }
      if (changed) _ctxSave(sent.bundleId, ctxMap);
    }

    // Placeholders a later bundle step may carry in record/anchors/waitCondition:
    //   {{prev.txid}}            txid of its direct seq predecessor
    //   {{step:<nodeId>.txid}}   txid of the bundle step compiled from that node
    //   …txid12 variants         first 12 chars (anchor tags like #tk_<txid12>)
    //   {{ctx.<key>}}            runCtx value extracted by ANY earlier step (Фаза 1.4) —
    //                            not gated by seqPrevId/nodeId: any step downstream of
    //                            the extractor may reference it.
    // Resolved here when the referenced step is marked sent. A record still
    // containing '{{' is refused by shell.broadcastDraft — so a manually
    // force-approved step can't broadcast a literal placeholder.
    function _oResolvePlaceholders(sentId, txid) {
      const items = _oLoad();
      const sent = items.find(x => x.id === sentId);
      if (!sent || !sent.bundleId) return;
      const nodeId = sent.meta?.nodeId || null;
      const ctxMap = _ctxLoad(sent.bundleId);
      const ctxPairs = Object.entries(ctxMap).map(([k, v]) => ['{{ctx.' + k + '}}', String(v ?? '')]);
      let changed = false;
      const failedIds = [];
      for (const it of items) {
        if (it.bundleId !== sent.bundleId || it.id === sentId) continue;
        if (['sent', 'failed', 'rejected'].includes(it.status)) continue;
        const pairs = [];
        if (it.seqPrevId === sentId) pairs.push(['{{prev.txid12}}', txid.slice(0, 12)], ['{{prev.txid}}', txid]);
        if (nodeId) pairs.push(['{{step:' + nodeId + '.txid12}}', txid.slice(0, 12)], ['{{step:' + nodeId + '.txid}}', txid]);
        pairs.push(...ctxPairs);
        if (!pairs.length) continue;

        // Sanitization guard (Фаза 1.4): a ctx value containing '|' would corrupt
        // the pipe-separated OP_RETURN format if substituted in — refuse the
        // substitution and fail the step instead of silently broadcasting garbage.
        const usesBadCtx = ctxPairs.some(([ph, val]) => val.includes('|') && (
          (it.record != null && String(it.record).includes(ph)) ||
          (Array.isArray(it.anchors) && it.anchors.some(a => String(a).includes(ph))) ||
          (it.waitCondition && (String(it.waitCondition.address || '').includes(ph) || String(it.waitCondition.recordType || '').includes(ph)))
        ));
        if (usesBadCtx) { failedIds.push(it.id); continue; }

        const apply = s => pairs.reduce((acc, p) => acc.split(p[0]).join(p[1]), String(s));
        const rec = it.record != null ? apply(it.record) : it.record;
        const anc = Array.isArray(it.anchors) ? it.anchors.map(a => apply(String(a))) : it.anchors;
        let wc = it.waitCondition;
        if (wc && (String(wc.address || '').includes('{{') || String(wc.recordType || '').includes('{{'))) {
          wc = { ...wc, address: apply(String(wc.address || '')), recordType: apply(String(wc.recordType || '')) };
        }
        // Дополнение 3 (2026-07-14) — a 'payment'/'payment_split' step's toAddr/
        // sats were the one draft shape _oResolvePlaceholders never touched (the
        // same "silently dropped/never substituted" trap this function already
        // fixed for record/anchors/waitCondition) — a template like task-bid-
        // payout's {{ctx.winnerAddr}}/{{ctx.bidSats}} never actually resolved.
        // toAddr substitutes the same way as anchors; sats stays a STRING here
        // (still may be `{{ctx.X}}` if that step hasn't sent yet) — shell.js's
        // mindmap_payment broadcastDraft branch is the one that Number()s it and
        // refuses to broadcast if a placeholder survived, mirroring the existing
        // record.includes('{{') guard used for plain tx steps.
        let po = it.paymentOutputs;
        if (Array.isArray(po) && po.some(o => /\{\{/.test(String(o?.toAddr ?? '')) || /\{\{/.test(String(o?.sats ?? '')))) {
          po = po.map(o => ({ ...o, toAddr: apply(String(o.toAddr ?? '')), sats: apply(String(o.sats ?? '')) }));
        }
        // H2.1 (round-2 plan, G2-1) — same trap, same fix, for an 'escrow'
        // step's beneficiary (e.g. a task's winner address extracted by an
        // earlier step): {{ctx.*}}/{{prev.*}} in escrowSpec.beneficiary was
        // otherwise never substituted, same class of bug paymentOutputs.toAddr
        // had above.
        let es = it.escrowSpec;
        if (es && /\{\{/.test(String(es.beneficiary ?? ''))) {
          es = { ...es, beneficiary: apply(String(es.beneficiary ?? '')) };
        }
        // H2.2 (round-2 plan, G2-2) — same trap, same fix, for a 'grant'
        // step's toAddr (e.g. a task winner's address extracted upstream).
        let gs = it.grantSpec;
        if (gs && /\{\{/.test(String(gs.toAddr ?? ''))) {
          gs = { ...gs, toAddr: apply(String(gs.toAddr ?? '')) };
        }
        // W6.5 (round-4 plan, H2.4) — same trap, same fix, for a
        // 'token_transfer' step's to/amount/outpoint (e.g. a task winner's
        // address, or an earlier mint step's outpoint, extracted upstream).
        let ts = it.tokenStep;
        if (ts && (/\{\{/.test(String(ts.to ?? '')) || /\{\{/.test(String(ts.amount ?? '')) || /\{\{/.test(String(ts.outpoint ?? '')))) {
          ts = { ...ts, to: apply(String(ts.to ?? '')), amount: apply(String(ts.amount ?? '')), outpoint: apply(String(ts.outpoint ?? '')) };
        }
        // A1 (flows-contract-chains-fix-plan) — last draft shape the substitution
        // never reached. A deploy step's instanceTxid is ALLOWED to be written as
        // {{step:<nodeId>.txid}} / {{prev.txid}} / {{ctx.key}} — the exact same
        // grammar that already works headless (server.mjs resolvePlaceholders) —
        // but in the browser bundle it silently never resolved and rode into
        // executeWorkflowStep as a literal.
        let cst = it.contractStep;
        if (cst && (/\{\{/.test(String(cst.instanceTxid ?? '')) || /\{\{/.test(String(cst.fundSats ?? '')))) {
          cst = { ...cst, instanceTxid: apply(String(cst.instanceTxid ?? '')), fundSats: apply(String(cst.fundSats ?? '')) };
        }
        if (rec !== it.record || JSON.stringify(anc) !== JSON.stringify(it.anchors) || wc !== it.waitCondition || po !== it.paymentOutputs || es !== it.escrowSpec || gs !== it.grantSpec || ts !== it.tokenStep || cst !== it.contractStep) {
          it.record = rec; it.anchors = anc; it.waitCondition = wc; it.paymentOutputs = po; it.escrowSpec = es; it.grantSpec = gs; it.tokenStep = ts; it.contractStep = cst;
          it.updatedAt = Date.now();
          (it.history = it.history || []).push({ at: Date.now(), event: 'placeholder', detail: 'txid/ctx of "' + (sent.label || sentId) + '" substituted' });
          changed = true;
        }
      }
      if (changed) { _oSave(items); _oEmit(); }
      for (const id of failedIds) { bc.outbox.markFailed(id, 'ctx value contains |').catch?.(() => {}); }
    }

    bc.outbox = {
      async list(opts = {}) {
        const items = _oLoad();
        const { status, profileId, includeForeign = true, walletAddr } = opts;
        const pfId = profileId || _oActivePfId();
        let filtered = pfId ? items.filter(x => !x.profileId || x.profileId === pfId) : items;
        if (!includeForeign) filtered = filtered.filter(x => _oInWalletScope(x, walletAddr ?? _oAuthorAddr()));
        if (status) filtered = filtered.filter(x => x.status === status);
        return filtered;
      },
      async listPending() {
        const pfId = _oActivePfId();
        const walletAddr = _oAuthorAddr();
        return _oLoad().filter(x =>
          !['sent','failed','rejected'].includes(x.status) &&
          (!pfId || !x.profileId || x.profileId === pfId) &&
          _oInWalletScope(x, walletAddr)
        );
      },
      /* ── Whose draft is this? ────────────────────────────────────────────
       * BUG-01 (browser QA 2026-08-21) added `authorAddr` and
       * signerBlockReason(), which make a cross-wallet broadcast REFUSE. What
       * it did not do — and the bug backlog says so in as many words — is make
       * the queue separate: the unattended timer still walked every draft on
       * the origin and decided, one draft at a time, not to touch most of them.
       *
       * Refusing something N times a minute is not the same as never being
       * offered it. Every refusal is a chance for a future condition to be
       * written slightly wrong, and the audit log fills with skips for work
       * that was never this session's to do. listPendingMine() is the
       * structural half: the timer is only ever handed drafts the connected
       * wallet actually authored.
       *
       * list() remains the human recovery view, while listPending() is the
       * execution view and is wallet-scoped. This keeps another wallet's
       * parked drafts visible without offering them to a timer. */
      async listPendingMine() {
        const me = _oAuthorAddr();
        const pending = await this.listPending();
        // No wallet connected: nothing can be signed, so nothing is "mine".
        // (autoprocess already returns early in that case; this keeps the
        // answer honest for any other caller.)
        if (!me) return [];
        // A draft queued before authorAddr existed carries null. Those stay
        // eligible — narrowing them out would silently strand work that used
        // to auto-send — and the record-level guard inside signerBlockReason()
        // still covers the case that actually mis-signed in production.
        return pending.filter(x => !x.authorAddr || x.authorAddr === me);
      },
      /** The complement, for the UI: drafts parked here that belong to another
       * wallet. The Outbox shows the count so "why is nothing sending?" has a
       * visible answer instead of a silent one. */
      async listForeign() {
        const me = _oAuthorAddr();
        if (!me) return [];
        return (await this.list({ includeForeign: true })).filter(x =>
          !['sent','failed','rejected'].includes(x.status) && x.authorAddr && x.authorAddr !== me
        );
      },
      async get(id) { return _oLoad().find(x => x.id === id) || null; },
      addDraft(d) {
        const items = _oLoad();
        const now = Date.now();
        const pfId = _oActivePfId();
        const item = {
          id: d.id || 'ob_' + now + '_' + Math.random().toString(36).slice(2, 8),
          label: d.label || 'Draft',
          status: d.status || 'needs_approval',
          type: d.type || 'tx',
          record: d.record || null,
          anchors: d.anchors || [],
          fee: d.fee || '',
          sats: Number(d.sats || 0),
          createdAt: now, updatedAt: now,
          profileId: d.profileId || pfId || null,
          appId: d.appId || null, agentId: d.agentId || null,
          source: d.source || null,
          step: d.step || null,
          bundleId: d.bundleId || null,
          seqId: d.seqId || null,
          seqStep: d.seqStep || null,
          seqTotal: d.seqTotal || null,
          seqPrevId: d.seqPrevId || null,
          // wait-type drafts carry their chain condition at the top level
          // (shell.js checkWaitCondition reads draft.waitCondition) — dropping
          // it here silently broke every wait step's "Check Chain".
          waitCondition: d.waitCondition || null,
          // v2 plan Фаза 1.3 — step.extract rules, same "must be explicitly
          // whitelisted or it's silently dropped" trap as waitCondition above.
          extract: Array.isArray(d.extract) ? d.extract : null,
          // v2 plan Фаза 2.2 — a `type:'contract_step'` draft's deferred spec
          // (contractName/methodName/contractNodeId/conditions/paramMapping/
          // executeMode). shell.js's _materializeContractStep reads this to build
          // the REAL scrypt draft once the step is unblocked + approved.
          contractStep: d.contractStep || null,
          // v2 plan Фаза 4.2 — same whitelisting trap: form_input's field schema
          // and payment/payment_split's recipient list would otherwise be
          // silently dropped, the way waitCondition/extract/contractStep were
          // before Фаза 1/2 fixed them.
          formFields: Array.isArray(d.formFields) ? d.formFields : null,
          paymentOutputs: Array.isArray(d.paymentOutputs) ? d.paymentOutputs : null,
          // H2.1 (round-2 plan, G2-1) — same whitelisting trap: an 'escrow'
          // step's {priceSats,lockBlocks,beneficiary} and its declared
          // onTimeout target node would otherwise be silently dropped here,
          // same as every field this comment block already warns about.
          escrowSpec: d.escrowSpec || null,
          onTimeoutTarget: d.onTimeoutTarget || null,
          // H2.2 (round-2 plan, G2-2) — same trap, same fix: a 'grant' step's
          // {scope,toAddr,expiryDays} would otherwise be silently dropped.
          grantSpec: d.grantSpec || null,
          // W6.5 (round-4 plan, H2.4) — same trap, same fix: a 'token_transfer'
          // step's {proto,tokenId,amount,outpoint,to} would otherwise be
          // silently dropped, same as every field this comment block warns
          // about.
          tokenStep: d.tokenStep || null,
          // scrypt_deploy's required fields — same whitelisting trap as every
          // field this comment block warns about above, just never caught
          // until it silently dropped the locking script itself: broadcastDraft's
          // `if (!draft.lockingScriptHex) return` then aborted with no
          // markFailed(), leaving the item stuck at 'broadcasting' forever
          // (found 2026-07-20 via CPU-profile + trace instrumentation while
          // debugging an intermittent, zero-network, zero-CPU "hang").
          contract: d.contract || null,
          initState: d.initState || null,
          lockingScriptHex: d.lockingScriptHex || null,
          satoshis: d.satoshis != null ? Number(d.satoshis) : null,
          // scrypt_spend's (createSpendDraft, scrypt-lib.js) own top-level
          // fields — same trap, found immediately after fixing the deploy
          // side above: `method` is read ~dozens of times across
          // scrypt-lib.js (cosign/multisig/juror flows, buildFollowUpIndexDraft's
          // label, etc.), and `params` alone is read 100+ times (guardianWifs,
          // coSigKey2, otherSigs, and every other method-specific argument) —
          // a Counter.incrementOnChain() call (no params) didn't expose it,
          // but any parameterized method spend would have silently lost its
          // arguments the instant its draft round-tripped through the
          // outbox, not just shown "undefined" in a label.
          method: d.method || null,
          instanceTxid: d.instanceTxid || null,
          contractUtxo: d.contractUtxo || null,
          params: d.params || null,
          // docs/plans/workflow-voting-1000-plan.md §1.5/§3.1 — same
          // whitelisting trap as every field this comment block warns about:
          // a `decision` step's actor:'me'/absent path (mindmap.js
          // _wrapStepForActor) spreads the draft straight into addDraft
          // WITHOUT going through the WF_ASSIGN-payload wrapping the
          // addr/group path uses — dropping `options` here meant shell.js's
          // 'mindmap_decision' broadcastDraft branch always found
          // `options.length === 0` and refused with "Decision step has no
          // options (compiled by an older engine?)", for EVERY immediate-actor
          // decision step ever compiled. Found live-testing W37
          // (workflow-voting-1000-plan.md's decision/switch step types) — the
          // record never actually reached the chain before this fix.
          options: Array.isArray(d.options) ? d.options : null,
          // 2026-07-30 — the W37 fix above closed only HALF of this bug, and
          // its own comment said why it thought the other half was fine: the
          // addr/group path "embeds decisionOptions inside the record's own
          // payload, immune to this trap". The payload IS immune — but the
          // draft built FROM it is not. shell.js's executeAssignment reads
          // payload.decisionOptions and writes it to the draft under the name
          // `decisionOptions` (not `options`), so it hit this very whitelist
          // and was dropped, and broadcastDraft's
          // `Array.isArray(draft.decisionOptions) ? … : (draft.options ?? [])`
          // fell through to an empty list and refused with the same "compiled
          // by an older engine?" message — meaning a GROUP/QUORUM decision
          // step could never be voted on from a browser at all. Found on the
          // first real mainnet run of tests/demo/35-mindmap-docsig-quorum-demo
          // .spec.js (docs/plans/mindmap-docsig-quorum-video-plan.md): the
          // WF_ASSIGN carried both options on-chain correctly, the assignee's
          // outbox card showed "🗳 Decision (2 opt)", and broadcasting it
          // still reported zero options.
          decisionOptions: Array.isArray(d.decisionOptions) ? d.decisionOptions : null,
          mode: d.mode || null,
          allowComment: d.allowComment ?? null,
          encryptReason: d.encryptReason || null,
          // Bug-hunt 2026-07-23 (Class B) — same whitelisting trap as every field
          // this comment block warns about: scrypt_batch_action's `spends` array
          // (shell.js reads draft.spends directly to size/execute the batch) and
          // scrypt_fulloutput_action's `spec` (shell.js reads draft.spec.contractName/
          // methodName for its status label + passes the whole draft to the
          // executor) were both silently dropped, so every batch/full-output spend
          // draft round-tripped through the outbox with an empty batch / undefined
          // spec. allowExperimental is NOT included here — it's already safely
          // duplicated inside `meta` by both draft builders, with a `draft.meta
          // ?.allowExperimental` fallback read on the consuming side.
          spends: Array.isArray(d.spends) ? d.spends : null,
          spec: d.spec || null,
          meta: d.meta || {},
          scaffold: d.scaffold || null,
          plannedActionKind: d.plannedActionKind || null,
          // BUG-01 (browser QA 2026-08-21) — the wallet this draft was AUTHORED
          // with. The queue itself lives in localStorage, which is shared by
          // every tab on this origin and survives a wallet swap, while
          // profileId (above) only scopes by PROFILE — so a draft prepared by
          // the Owner in one tab was, until now, indistinguishable from one
          // prepared by whatever wallet happens to be connected when something
          // finally broadcasts it. That is how a live WF_ASSIGN offer got
          // funded and signed by its own assignee (autoprocess running in the
          // assignee's tab picked the Owner's draft out of the shared queue).
          // signerBlockReason() below is the enforcement point; stamping is
          // additive, so drafts queued before this change simply carry null and
          // fall back to the record-level guards.
          authorAddr: d.authorAddr || _oAuthorAddr(),
          error: null,
          history: [{ at: now, event: 'created', detail: d.label || 'Draft created' }],
        };
        // Dedupe by id (two importers can race: the chat widget's SSE push and
        // the outbox module's buffer drain — review 2026-09-02 P1-10). Return
        // the EXISTING item in that case, so a caller cannot mistake a
        // duplicate call for a fresh queue entry.
        const dup = items.find(x => x.id === item.id);
        if (dup) return dup;
        // WebMCP (deploy/modules/webmcp.js): a draft queued while a browser AI agent's
        // action runs is stamped here, at creation, so no autoprocess tick can see it
        // unstamped. bc.autoprocess never sends such a draft on its own, whatever the
        // Policy says — the person presses Broadcast. A human draft created inside the
        // same short window is stamped too, which only costs it one click.
        if (_oAgentWindowUntil > now) {
          item.meta = { ...(item.meta || {}), viaWebMcp: true };
          if (!String(item.label).startsWith('🤖 ')) item.label = '🤖 ' + item.label;
          item.history[0].detail += ' — queued by an AI agent in this browser; needs your click to send';
        }
        items.push(item); _oSave(items); _oEmit();
        return item;
      },
      // Opened by webmcp.js right before it runs a module action or composer for an
      // agent; see the stamp in addDraft above. Capped at 60 s so a caller cannot hold
      // it open indefinitely.
      beginAgentWindow(ms) {
        const span = Math.max(0, Math.min(60000, Number(ms) || 0));
        _oAgentWindowUntil = Math.max(_oAgentWindowUntil, Date.now() + span);
        return _oAgentWindowUntil;
      },
      // BUG-01 (browser QA 2026-08-21) — returns a human-readable reason why the
      // CURRENTLY connected wallet must not broadcast `item`, or '' when it may.
      // Called from both broadcast paths: shell.js _broadcastDraftInner (the
      // manual 📤 button) and autoprocess.checkAndProcess (the unattended
      // timer). Both, because the queue is shared across tabs and the
      // unattended path was the one that actually mis-signed in production.
      signerBlockReason(item) {
        if (!item) return '';
        const me = _oAuthorAddr();
        if (!me) return '';
        if (item.authorAddr && item.authorAddr !== me) {
          return `This draft was prepared by ${item.authorAddr}, but the connected wallet is ${me}. `
            + `Reconnect the wallet that prepared it — broadcasting now would sign it with the wrong key.`;
        }
        // Record-level guard, independent of authorAddr so it also covers drafts
        // queued before this field existed: an assignment is the OWNER's offer
        // to an actor. Signed by the actor it names, it is a self-assignment and
        // proves nothing about who delegated the step.
        const rec = typeof item.record === 'string' ? item.record : '';
        if (rec.startsWith('WF_ASSIGN|')) {
          const actorAddr = rec.split('|')[5] || '';
          if (actorAddr && actorAddr !== '*' && actorAddr === me) {
            return `This assignment names ${actorAddr} as the actor and that is the connected wallet. `
              + `An assignment has to be signed by the owner offering the step, not by its assignee.`;
          }
        }
        return '';
      },
      async update(id, patch) {
        const items = _oLoad();
        const idx = items.findIndex(x => x.id === id);
        if (idx < 0) return null;
        const now = Date.now();
        const prev = items[idx];
        const next = typeof patch === 'function' ? patch({ ...prev }) : { ...prev, ...(patch || {}) };
        if (!next) return null;
        next.updatedAt = now;
        if (patch.status && patch.status !== prev.status) {
          next.history = [...(prev.history || []), { at: now, event: 'status', detail: patch.status }];
        }
        items[idx] = next;
        _oSave(items); _oEmit();
        return next;
      },
      async approve(id) { return bc.outbox.update(id, { status: 'approved' }); },
      // Soft reject — keeps the item in outbox as 'rejected', recoverable
      async reject(id) {
        const result = await bc.outbox.update(id, { status: 'rejected', rejectedAt: Date.now() });
        window.dispatchEvent(new CustomEvent('bc:outbox:rejected', { detail: { id, action: 'reject' } }));
        return result;
      },
      // Hard remove — permanently deletes from outbox
      async remove(id) {
        _oSave(_oLoad().filter(x => x.id !== id));
        _oEmit();
        window.dispatchEvent(new CustomEvent('bc:outbox:rejected', { detail: { id, action: 'remove' } }));
      },
      // Recover rejected/failed item back to needs_approval
      async recover(id) {
        return bc.outbox.update(id, { status: 'needs_approval', error: null, rejectedAt: null });
      },
      // opts.rec: raw record text to run step.extract against when it differs from
      // the draft's own `.record` — a wait-type step's `.record` is null; its
      // shell.js _autoCompleteWait caller passes the record that satisfied the
      // wait (matches[0].rec) here instead (v2 plan Фаза 1.3b).
      async markSent(id, txid, opts = {}) {
        const result = await bc.outbox.update(id, { status: 'sent', txid: txid || null, sentAt: Date.now() });
        // Bundle steps are compiled with their records frozen, so a later step
        // that needs the txid this step just created references it via a
        // placeholder — this is the single late-binding point that resolves them.
        const realTxid = /^[0-9a-f]{64}$/i.test(String(txid || '')) ? String(txid) : null;
        try {
          _oApplyExtract(result, { rec: opts.rec != null ? opts.rec : result?.record, txid: realTxid || String(txid || ''), paidSats: opts.paidSats });
        } catch {}
        if (realTxid) _oResolvePlaceholders(id, realTxid);
        // v2 plan Фаза 2.2 — lazy contract_step materialization: this draft may
        // itself be the REAL scrypt spend/intent that shell.js materialized on
        // behalf of a bundle's `type:'contract_step'` placeholder (linked via
        // meta.materializedFrom = <placeholder id>). The placeholder never gets
        // broadcast itself — its OWN markSent (keyed on ITS id, not this one) is
        // what runs the placeholder's extract rules + advances the bundle's
        // seqPrevId chain, so propagate here. Guarded against re-entry: the
        // placeholder itself carries no materializedFrom, so this recurses once.
        const stepId = result?.meta?.materializedFrom;
        if (stepId && stepId !== id) {
          try {
            const stepItem = (await bc.outbox.get(stepId));
            if (stepItem && !['sent', 'failed', 'rejected'].includes(stepItem.status)) {
              await bc.outbox.markSent(stepId, txid, { rec: result?.record || '' });
            }
          } catch {}
        }
        // v2 plan Фаза 3.3 — this draft may be the step an ACTOR executed after
        // accepting a WF_ASSIGN (window.__v3.executeAssignment tags it with
        // meta.wfAssignment = {wfId, runId, stepIdx}). Auto-QUEUE (never auto-
        // BROADCAST — still needs the actor's own approve/click, the same
        // human-in-the-loop default as everywhere else in this outbox) a
        // WF_STEP|done draft naming THEIR OWN address, so the run owner's
        // actor_done wait sees cryptographic proof of completion once THEY send it.
        const wfa = result?.meta?.wfAssignment;
        if (wfa?.wfId && realTxid) {
          try {
            const myAddr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.() || '';
            if (myAddr) {
              const ts = Math.floor(Date.now() / 1000);
              const payloadB64 = btoa(unescape(encodeURIComponent(JSON.stringify({ txid: realTxid }))));
              bc.outbox.addDraft({
                label: `📨 WF_STEP done — step ${wfa.stepIdx} of ${wfa.wfId}`,
                type: 'tx', source: 'v3-workflow-actor', step: 'workflow:wf_step_done',
                record: `WF_STEP|1|${wfa.wfId}|${wfa.runId || ''}|${wfa.stepIdx}|${myAddr}|done|${payloadB64}|${ts}`,
                anchors: ['#wf_' + String(wfa.wfId).slice(0, 12)],
                // boardId carried through from the originating draft (shell.js's
                // workflow_contract_step writes meta {nodeId, boardId,
                // wfAssignment}). Without it _oResolveTxPushTargets finds NO
                // target for this record and the TX_PUSH fast path never fires
                // at all — the runner then waits out a full POLL_MS cycle for a
                // step that had already completed. Audit 2026-07-25.
                meta: {
                  wfId: wfa.wfId, runId: wfa.runId || '', stepIdx: wfa.stepIdx,
                  boardId: result?.meta?.boardId || wfa.boardId || undefined,
                },
              });
            }
          } catch {}
        }
        // Unblock the next step in a sequence bundle
        const items = _oLoad();
        const next = items.find(x => x.seqPrevId === id && x.status === 'blocked');
        if (next) {
          if (Number(next.meta?.requireConf) > 0 && realTxid) {
            // Conf-gated step: stays blocked; the workflow-gates poller (shell)
            // flips it to needs_approval once awaitConfTxid has ≥requireConf confs.
            await bc.outbox.update(next.id, { meta: { ...(next.meta || {}), awaitConfTxid: realTxid } });
          } else {
            await bc.outbox.update(next.id, { status: 'needs_approval' });
          }
        }
        return result;
      },
      async markFailed(id, error) { return bc.outbox.update(id, { status: 'failed', error: String(error || 'Unknown error') }); },
      async clearSent() {
        const pfId = _oActivePfId();
        const walletAddr = _oAuthorAddr();
        if (!walletAddr) return;
        _oSave(_oLoad().filter(x => x.status !== 'sent' || !_oInWalletScope(x, walletAddr) || (pfId && x.profileId && x.profileId !== pfId)));
        _oEmit();
      },
      addAuditLog(opts) {
        const pfId = _oActivePfId();
        const now = Date.now();
        const entry = {
          id: opts.id || 'log_' + now + '_' + Math.random().toString(36).slice(2, 6),
          type: 'system_log',
          status: 'info',
          label: opts.label || 'System event',
          detail: opts.detail || '',
          source: opts.source || 'system',
          step: opts.step || null,
          profileId: pfId || null,
          createdAt: now, updatedAt: now,
          meta: opts.meta || {},
          history: [{ at: now, event: 'logged', detail: opts.label || '' }],
        };
        const items = _oLoad();
        // Prepend; cap system_log entries at 30 to avoid bloat
        items.unshift(entry);
        const logs = items.filter(x => x.type === 'system_log').slice(0, 30);
        const others = items.filter(x => x.type !== 'system_log');
        _oSave([...logs, ...others]);
        _oEmit();
      },
    };
    _setSvc('outbox', 'native_v3');

    // Shortcut so modules can call bc.broadcastDraft(id) directly
    // (resolved after __v3 is set up; uses late-binding via function)
    bc.broadcastDraft = function(id) {
      if (window.__v3 && typeof window.__v3.broadcastDraft === 'function') {
        return window.__v3.broadcastDraft(id);
      }
      return Promise.reject(new Error('broadcastDraft not ready'));
    };

    // H5.3 (product-gaps-round2-plan.md) — post-broadcast TX_PUSH: generalizes
    // mindmap.js's Фаза B2 hint-only push (BOARD_EDIT wf_step/wf_assign) to
    // push the REAL tx bytes over the SAME transport (H5.1's bc.ws.pushTx),
    // and extends audience coverage beyond workflow steps to payment/
    // payment_split and BT personal messages, per the round-2 plan's explicit
    // list. Deliberately NOT threaded through markSent() itself — mindmap.js's
    // B2 comment already flags that function as this file's riskiest spot to
    // touch (real prior regression), so this reuses the SAME external
    // 'bc:outbox:updated' poll-diff pattern B2 established instead of adding
    // another call site inside it. Runs alongside mindmap.js's existing
    // hint-push, not in place of it: receivers that understand TX_PUSH get
    // the real bytes immediately (decode via bc.txEnvelope); anything only
    // consuming the older hint-based BOARD_EDIT/WF_ASSIGN_LIVE path keeps
    // working exactly as before.
    const _txPushedForItem = new Set(); // txid → attempted (survives re-renders, not reloads — chain scan is still the source of truth)
    // Twin: infra/lib/tx-push-targets.mjs's resolveTxPushTargets (headless
    // side — workflow-runner, planned keeper). Independent implementation,
    // not shared code (this file is a browser bundle Node can't import from)
    // — keep the audience table in sync across both when either changes.
    function _oResolveTxPushTargets(it) {
      const rec = it.record || '';
      const targets = [];
      if (rec.startsWith('WF_STEP|') || rec.startsWith('WF_ASSIGN|')) {
        const isAssign = rec.startsWith('WF_ASSIGN|');
        // Audit 2026-07-25: wfId/stepIdx used to be read from `it.meta` ONLY.
        // That silently broke the fast path for whole producer families, because
        // meta shape is per-producer and nothing enforced it:
        //   • shell.js's 'approval' branch writes meta {nodeId, boardId} with NO
        //     wfId — so the frame WAS pushed but carried `wfId: undefined`, and
        //     the headless runner drops exactly that (`if (!wfId ||
        //     !workflows.has(wfId)) return`, workflow-runner/server.mjs:3519).
        //     A silently-discarded push looks identical to no push at all.
        //   • the sibling 'form_input' branch 20 lines below it DOES carry
        //     wfId/runId/stepIdx — i.e. this was an oversight, not a design.
        // Both record types put these fields at fixed positions
        // (WF_STEP|1|wfId|runId|stepIdx|actorAddr|…, WF_ASSIGN|1|wfId|runId|
        // stepTag|actorAddr|…), so parse the RECORD — the canonical, on-chain
        // thing every producer emits identically — and let meta only fill gaps.
        const f = rec.split('|');
        const wfId    = f[2] || it.meta?.wfId || undefined;
        const runId   = f[3] || it.meta?.runId || undefined;
        const stepIdx = f[4] !== undefined && f[4] !== '' ? f[4] : it.meta?.stepIdx;
        const hint = { kind: isAssign ? 'wf_assign' : 'wf_step', wfId, runId, stepIdx };
        if (it.meta?.boardId) targets.push({ to: 'board:' + it.meta.boardId, hint });
        // WF_ASSIGN names its actor in the record too (f[5]); meta.actorAddr
        // stays the primary so an explicit override still wins.
        const actorAddr = isAssign ? (it.meta?.actorAddr || f[5] || '') : '';
        if (actorAddr) targets.push({ to: 'addr:' + actorAddr, hint });
      } else if (Array.isArray(it.paymentOutputs) && it.paymentOutputs.length) {
        for (const o of it.paymentOutputs) {
          if (o?.toAddr) targets.push({ to: 'addr:' + o.toAddr, hint: { kind: 'payment', toAddr: o.toAddr, minSats: Number(o.sats) || 0 } });
        }
      } else if (rec.startsWith('BT|')) {
        // BT|msgId|<body>|recipientAddr|senderAddr|ts — body itself may
        // contain '|' (ENC3|senderPub|iv|enc encrypted bodies), so the
        // recipient/sender/ts fields are only reliably found counting from
        // the END, not by a fixed forward index.
        const f = rec.split('|');
        const recipientAddr = f.length >= 4 ? f[f.length - 3] : null;
        if (recipientAddr) targets.push({ to: 'addr:' + recipientAddr, hint: { kind: 'bt' } });
      } else if ((it.type === 'scrypt_deploy' || it.type === 'scrypt_spend') && it.meta?.boardId) {
        // Only when this contract call is linked to a MindMap board (a
        // contract node created via "🗺 Open in MindMap board" — see
        // contracts.js's #vc-lt-open-mindmap). There's no single natural
        // "addr:" recipient for a contract call the way a workflow step has
        // an assigned actor, but board: reuses the exact same generic
        // pub/sub delivery WF_STEP/WF_ASSIGN already ride — see
        // mindmap.js's _handleWfTxPush, which reacts to this same hint.kind.
        targets.push({
          to: 'board:' + it.meta.boardId,
          hint: { kind: it.type, nodeId: it.meta?.nodeId, instanceTxid: it.meta?.instanceTxid },
        });
      }
      return targets;
    }
    async function _oPushTxForSentItem(it) {
      const targets = _oResolveTxPushTargets(it);
      if (!targets.length) return;
      // The bytes we need are, in the overwhelmingly common case, the bytes THIS
      // TAB just broadcast — bc.bsv.broadcast() already stashes them in
      // _PENDING_PARENTS (30 min TTL) for packaged 0-conf submission. Ask that
      // cache first: zero network, zero latency, and it sidesteps the WOC
      // failure mode documented below entirely. Audit 2026-07-25.
      let rawtx = bc.bsv?.getCachedRawHex?.(it.txid) || null;
      //
      // WOC fallback — still needed for txs this tab didn't broadcast itself
      // (another tab via the bc_v3_broadcast BroadcastChannel, a reload between
      // broadcast and push, an oversized tx the cache deliberately skips).
      //
      // BUG FOUND 2026-07-21 (real-mainnet Playwright run): fetchBulkHex is a
      // single WOC call with no retry — this session's own overlapping
      // polling from two tabs repeatedly hit WOC 429s (visible in console
      // throughout every run). The caller used to mark txid as "pushed"
      // BEFORE this fetch even succeeded, so a single transient 429 here
      // permanently blacklisted that txid from ever being TX_PUSHed at all —
      // no error surfaced anywhere, the receiving tab just silently never
      // got its provisional badge. Retry a few times with backoff instead of
      // giving up on the first hiccup; dedup (in the caller) only applies
      // once this actually has bytes to send.
      if (!rawtx) {
        let hexMap = null;
        for (let attempt = 0; attempt < 3 && !hexMap?.[it.txid]; attempt++) {
          if (attempt) await new Promise(r => setTimeout(r, 1200 * attempt));
          try { hexMap = await bc.v2data.fetchBulkHex([it.txid]); } catch { hexMap = null; }
        }
        rawtx = hexMap?.[it.txid] || null;
      }
      if (!rawtx) return;
      _txPushedForItem.add(it.txid);
      for (const t of targets) {
        try { await bc.ws.pushTx({ to: t.to, rawtx, hint: t.hint, txid: it.txid }); } catch {}
      }
    }
    async function _oCheckPushableSent() {
      if (!bc.ws?.connected) return;
      let items = [];
      try { items = await bc.outbox.list(); } catch { return; }
      for (const it of items) {
        if (it.status !== 'sent' || !it.txid || _txPushedForItem.has(it.txid)) continue;
        _oPushTxForSentItem(it).catch(() => {});
      }
    }
    window.addEventListener('bc:outbox:updated', _oCheckPushableSent);
  }

{
    const _HKEY = 'bc_v3_tx_history';
    const _MAX  = 200;
    bc.txHistory = {
      list() {
        try { return JSON.parse(localStorage.getItem(_HKEY) || '[]'); } catch { return []; }
      },
      record(draft, txid, status = 'sent', error = null) {
        const items = this.list();
        // BUG FIX (2026-07-24): entry.meta used to copy draft.meta wholesale,
        // including rawTxHex (poker.js's ~350KB PokerV12 script, ~700KB as a
        // JS string) — but nothing ever reads meta.rawTxHex back OFF a
        // txHistory entry (grep-verified: only bc.outbox drafts read it, for
        // an in-flight/pending broadcast). Strip it at write time instead of
        // accumulating it and hoping the quota-failure fallback below catches
        // up — a sent/failed history row only ever needs the txid/label/
        // summary for display.
        const { rawTxHex: _drop, lockingScriptHex: _drop2, initState: _drop3, ...metaLight } = draft.meta || {};
        if (String(metaLight.contentHex || '').length > 20000) delete metaLight.contentHex; // a minted picture, up to 190 KB as text: it is on the chain
        const entry = {
          id: draft.id, txid: txid || null, status, error,
          label:   draft.label   || '—',
          record:  draft.record  || null,
          anchors: draft.anchors || [],
          sats:    draft.sats    || 0,
          fee:     draft.fee     || '',
          source:  draft.source  || null,
          step:    draft.step    || null,
          meta:    metaLight,
          broadcastedAt: Date.now(),
          // BUG #27 fix: bc.txHistory used to be a flat, wallet-unscoped log —
          // any "is this my TX?" check that fell back to scanning it for a
          // matching record (e.g. taskboard.js's _isMyTaskSync) would match
          // regardless of which wallet is currently connected, so switching
          // wallets in the same browser could show another wallet's posted
          // task as your own. Stamp the address that was active AT BROADCAST
          // TIME so callers can filter to only their current wallet's own
          // history entries.
          fromAddr: (bc.wallet?.getAddress?.() || null),
        };
        // Deduplicate by id (retry scenario)
        const idx = items.findIndex(x => x.id === entry.id);
        if (idx >= 0) items[idx] = entry; else items.unshift(entry);
        // BigInt-safe: entry.meta can carry decoded contract state (adapter.
        // decodeState() commonly returns `int` fields as native BigInt), which
        // plain JSON.stringify throws on synchronously — see the outbox save
        // above for the full story.
        const _stringify = arr => JSON.stringify(arr, (_k, v) => typeof v === 'bigint' ? v.toString() : v);
        try {
          localStorage.setItem(_HKEY, _stringify(items.slice(0, _MAX)));
        } catch (e) {
          // BUG FIX (2026-07-24, same root cause as bc.outbox's _oSave above):
          // entry.meta can carry a huge blob (poker.js's ~350KB rawTxHex per
          // contract respend) — even the _MAX=200 cap can exceed the
          // localStorage quota when many entries are this large. Retry with a
          // much smaller window rather than throwing uncaught (which, before
          // this fix, silently broke every future record() call for the rest
          // of the session — found live on a real mainnet poker.js session).
          try { localStorage.setItem(_HKEY, _stringify(items.slice(0, Math.floor(_MAX / 4)))); } catch {}
        }
        window.dispatchEvent(new CustomEvent('bc:txhistory:updated'));
      },
      clear() { localStorage.removeItem(_HKEY); window.dispatchEvent(new CustomEvent('bc:txhistory:updated')); },
    };
  }

{
    const _sKey = pfId => 'bc_v3_settings_' + pfId;
    const _sLoad = pfId => { try { return JSON.parse(localStorage.getItem(_sKey(pfId)) || 'null') || { _type:'v3_settings', version:1, installed_apps:[], module_settings:{ preload:[], startup_page:'', cache_enabled:true, load_all:false }, outbox_policy:{ global:{ mode:'manual', caps:{} }, per_entity:{} }, updated_at:0 }; } catch { return null; } };
    const _sSave = (pfId, d) => localStorage.setItem(_sKey(pfId), JSON.stringify({ ...d, updated_at: Date.now() }));

    // Canonical module identity for per-module outbox policy.
    // Draft `source` strings are inconsistent (`v3-mindmap`, `mindmap`, `paidcontent`…);
    // policy UI + autoprocess both key on the canonical id produced here so they match.
    const _MODULE_REGISTRY = [
      { id:'mindmap',    label:'Flows',       icon:'🗺' },  // id = wire/policy key (legacy), label = product name
      { id:'taskboard',  label:'Task Board',  icon:'📋' },
      { id:'social',     label:'Social',      icon:'💬' },
      { id:'dns',        label:'DNS',         icon:'🌐' },
      { id:'profile',    label:'Profile',     icon:'👤' },
      { id:'contacts',   label:'Contacts',    icon:'📇' },
      { id:'inbox',      label:'Inbox',       icon:'📨' },
      { id:'build-app',  label:'Build App',   icon:'🛠' },
      { id:'run-agent',  label:'Run Agent',   icon:'🤖' },
      { id:'discover',   label:'Discover',    icon:'🔍' },
      { id:'tamagotchi', label:'Tamagotchi',  icon:'🥚' },
      { id:'pixel',      label:'PixelPlot',   icon:'🎨' },
      { id:'bookstore',  label:'Bookstore',   icon:'📚' },
      { id:'poker',      label:'Poker',       icon:'🃏' },
      { id:'clawroll',   label:'ClawRoll',    icon:'🎲' },
      { id:'battleship', label:'Battleship',  icon:'🚢' },
      { id:'durak',      label:'Durak',       icon:'🂠' },
      { id:'facebox',    label:'FaceBox',     icon:'📦' },
      { id:'contracts',  label:'Contracts',   icon:'📜' },
    ];
    const _MODULE_ALIAS = { paidcontent:'mindmap', mm:'mindmap', 'post-need':'discover' };
    function _canonModuleId(src) {
      if (!src) return null;
      const s = String(src).toLowerCase().trim().replace(/^v3-/, '');
      return _MODULE_ALIAS[s] || s;
    }

    bc.settings = {
      getActivePfId() {
        return localStorage.getItem('bc_v3_active_profile') || bc.store.get('bc_v3_pfid') || 'default';
      },
      // Per-module policy support: canonical module list + source→id normalizer.
      moduleRegistry() { return _MODULE_REGISTRY.map(m => ({ ...m })); },
      canonModuleId(src) { return _canonModuleId(src); },
      async get(pfId) {
        const id = pfId || bc.settings.getActivePfId();
        return _sLoad(id);
      },
      async set(pfId, patch) {
        const id = pfId || bc.settings.getActivePfId();
        const current = _sLoad(id);
        const next = { ...current, ...patch };
        _sSave(id, next);
        window.dispatchEvent(new CustomEvent('bc:settings:updated', { detail: { pfId: id } }));
        return next;
      },
      // Installed apps
      async getInstalledApps(pfId) {
        const s = await bc.settings.get(pfId);
        return s?.installed_apps || [];
      },
      async installApp(app, pfId) {
        const id = pfId || bc.settings.getActivePfId();
        const s = await bc.settings.get(id);
        const apps = s.installed_apps || [];
        // Fix: check both id and appId fields (build-app historically used appId)
        const appKey = app.id || app.appId;
        if (!/^[\w.-]{1,80}$/.test(appKey || '')) throw new Error('this app has an id the site cannot use');   // it goes into the menu's markup
        const idx = apps.findIndex(a => (a.id || a.appId) === appKey);
        // sandboxMode is ALWAYS 'iframe' (docs/optimization-plan.md § 2.1).
        // The legacy direct-injection path was removed from v3-shell.js on
        // 2026-07-04; the field is forced (not defaulted) so a caller — or a
        // tampered localStorage record — can never downgrade an app to the
        // insecure path. The shell ignores this field anyway; forcing it here
        // keeps stored records honest.
        const entry = { ...app, sandboxMode: 'iframe', id: appKey }; // normalize: always set id
        if (idx < 0) apps.push({ ...entry, installedAt: Date.now() });
        else apps[idx] = { ...apps[idx], ...entry, updatedAt: Date.now() };
        return bc.settings.set(id, { installed_apps: apps });
      },
      async uninstallApp(appId, pfId) {
        const id = pfId || bc.settings.getActivePfId();
        const s = await bc.settings.get(id);
        // Fix: filter by both id and appId
        const updated = (s.installed_apps || []).filter(a => (a.id || a.appId) !== appId);
        // Also clear module cache for this app's module code
        try {
          const app = (s.installed_apps || []).find(a => a.id === appId);
          if (app?.txid) {
            // Don't clear TX cache (might be shared), just mark as uninstalled
          }
        } catch {}
        return bc.settings.set(id, { installed_apps: updated });
      },

      // ── Module load settings ─────────────────────────────────────────
      async getModuleSettings(pfId) {
        const s = await bc.settings.get(pfId);
        return s?.module_settings || { preload:[], startup_page:'', cache_enabled:true, load_all:false };
      },
      async setModuleSettings(moduleSettings, pfId) {
        const id = pfId || bc.settings.getActivePfId();
        return bc.settings.set(id, { module_settings: moduleSettings });
      },
      // Apply load settings to liquid_fast (write to localStorage so next load picks up)
      async applyLoadSettings(pfId) {
        const ms = await bc.settings.getModuleSettings(pfId);
        try {
          if (ms.load_all) localStorage.setItem('bc_v3_load_all', '1');
          else localStorage.removeItem('bc_v3_load_all');
          if (ms.startup_page) localStorage.setItem('bc_v3_startup_page', ms.startup_page);
          // Update manifest _preload via a patch (on next deploy cycle)
        } catch {}
        return ms;
      },

      // ── Module TX cache management ────────────────────────────────────
      getModuleCacheSize() {
        let total = 0;
        try {
          for (const k of Object.keys(localStorage)) {
            if (k.startsWith('bc_v3_code_')) total += (localStorage.getItem(k)||'').length;
          }
        } catch {}
        return Math.round(total / 1024); // KB
      },
      clearModuleCache() {
        try {
          const keys = Object.keys(localStorage).filter(k => k.startsWith('bc_v3_code_'));
          keys.forEach(k => localStorage.removeItem(k));
          return keys.length;
        } catch { return 0; }
      },
      // Outbox policy
      async getPolicy(entityId, pfId) {
        const s = await bc.settings.get(pfId);
        const pol = s?.outbox_policy || {};
        return entityId ? (pol.per_entity?.[entityId] || pol.global || {}) : (pol.global || {});
      },
      /* Every policy that can broadcast WITHOUT asking, as one list.
       *
       * Analysis 2026-08-22 §5.5: both of the critical bugs found by the
       * 2026-08-21 browser QA were, underneath the mechanism, a background
       * timer doing something the person did not know was switched on.
       * bc.autoprocess writes one audit-log entry per send and nothing else —
       * which is a record you consult AFTER being surprised, not a thing you
       * can see. This is the read side of that: the Outbox asks it on every
       * render and says so on screen.
       *
       * 'manual' is not returned. Anything else here means: drafts matching it
       * leave this device without a click. */
      async listAutoPolicies(pfId) {
        const AUTO = ['auto_publish_no_spend', 'auto_message_only', 'auto_under_limit', 'auto_my_assigned_steps'];
        let s;
        try { s = await bc.settings.get(pfId); } catch { return []; }
        const pol = s?.outbox_policy || {};
        const out = [];
        const g = pol.global || {};
        if (AUTO.includes(g.mode)) out.push({ entityId: 'global', mode: g.mode, caps: g.caps || {} });
        for (const [id, p] of Object.entries(pol.per_entity || {})) {
          if (AUTO.includes(p?.mode)) out.push({ entityId: id, mode: p.mode, caps: p.caps || {} });
        }
        return out;
      },
      // Current on-chain code version (CD txid) a module/app is loaded from. Used to
      // pin auto-execution trust to a specific CODE VERSION, not just the module name —
      // so a silent on-chain code swap under the same id can't inherit granted trust.
      // CDN-only modules (contracts/scrypt-lib — absent from the ML manifest) return '';
      // those have no on-chain version to pin (deployer-controlled via wrangler).
      moduleCodeVersion(entityId, settings) {
        try {
          if (!entityId || entityId === 'global') return '';
          const mf = window.__LQ__?.manifest || {};
          if (mf[entityId]) return String(mf[entityId]);
          const apps = settings?.installed_apps || [];
          const app = apps.find(a => (a.id || a.appId) === entityId);
          return app?.txid ? String(app.txid) : '';
        } catch { return ''; }
      },
      async setPolicy(entityId, policy, pfId) {
        const id = pfId || bc.settings.getActivePfId();
        const s = await bc.settings.get(id);
        const op = s.outbox_policy || { global: { mode: 'manual', caps: {} }, per_entity: {} };
        // Pin granted trust to the current code version when switching to a non-manual mode.
        const patch = { ...policy };
        const autoModes = ['auto_publish_no_spend', 'auto_message_only', 'auto_under_limit'];
        if (entityId && entityId !== 'global' && autoModes.includes(patch.mode)) {
          const ver = bc.settings.moduleCodeVersion(entityId, s);
          if (ver) patch.codeVersion = ver;
        }
        if (entityId === 'global' || !entityId) op.global = { ...op.global, ...patch };
        else { op.per_entity = op.per_entity || {}; op.per_entity[entityId] = { ...op.per_entity[entityId], ...patch }; }
        return bc.settings.set(id, { outbox_policy: op });
      },
      // Queue on-chain EK sync via outbox (user approves the broadcast)
      async syncToChain(pfId) {
        const id = pfId || bc.settings.getActivePfId();
        const wif = bc.wallet?.getWif();
        if (!wif || !bc.crypto) return null;
        const settings = await bc.settings.get(id);
        const nodeId = 'pf_' + id + ':v3_settings';
        const encoded = await bc.crypto.encrypt(settings, wif, nodeId);
        const record = 'EK|' + id + '|v3_settings|' + encoded;
        // Anchor to derived settings address so loadFromChain() can find it via history scan
        let settingsAddr = null;
        try {
          const key = await bc.v2keys?.deriveChildKey(wif, ':pf_' + id + ':v3_settings');
          if (key?.address) settingsAddr = key.address;
        } catch {}
        bc.outbox.addDraft({
          id: 'settings_sync_' + id + '_' + Date.now(),
          label: 'Sync settings to chain (profile ' + id + ')',
          type: 'settings_sync',
          record,
          anchors: settingsAddr ? [settingsAddr] : [],
          fee: '~1 sat',
          profileId: id,
          meta: { pfId: id, nodeId: 'v3_settings' },
        });
      },
      // Restore settings from on-chain EK node
      async loadFromChain(pfId, wif) {
        const id = pfId || bc.settings.getActivePfId();
        const key = await bc.v2keys?.deriveChildKey(wif, ':pf_' + id + ':v3_settings');
        if (!key) return null;
        try {
          const history = await bc.v2data?.fetchHistory(key.address).catch(() => null);
          if (!history?.length) return null;
          const txid = history[history.length - 1].tx_hash;
          const tx = await bc.v2data?.fetchTx(txid).catch(() => null);
          if (!tx) return null;
          // Parse EK record from tx outputs
          for (const out of (tx.vout || [])) {
            const asm = out.scriptPubKey?.asm || '';
            if (!asm.includes('OP_RETURN')) continue;
            const parts = asm.split(' ');
            const hexParts = parts.slice(parts.lastIndexOf('OP_RETURN') + 1).filter(p => /^[0-9a-f]+$/i.test(p) && p.length % 2 === 0);
            if (!hexParts.length) continue;
            const decoded = new TextDecoder().decode(new Uint8Array(hexParts.join('').match(/.{1,2}/g).map(b => parseInt(b, 16))));
            if (!decoded.startsWith('EK|')) continue;
            const [, , , encoded] = decoded.split('|');
            if (!encoded) continue;
            const nodeId = 'pf_' + id + ':v3_settings';
            const data = await bc.crypto.decrypt(encoded, wif, nodeId);
            if (data) { _sSave(id, data); return data; }
          }
        } catch {}
        return null;
      },
    };
    _setSvc('settings', 'native_v3');
  }

if (!bc.contacts) {
    const _CKEY = 'bc_v3_contacts'; // [{addr,name,pfId,notes,logo,addedAt,updatedAt}]
    const _GKEY = 'bc_v3_groups';   // [{id,name,desc,members:[addr],createdAt}]
    const _cLoad = () => { try { return JSON.parse(localStorage.getItem(_CKEY) || '[]'); } catch { return []; } };
    const _cSave = list => localStorage.setItem(_CKEY, JSON.stringify(list));
    const _gLoad = () => { try { return JSON.parse(localStorage.getItem(_GKEY) || '[]'); } catch { return []; } };
    const _gSave = list => localStorage.setItem(_GKEY, JSON.stringify(list));
    const _cEmit = () => window.dispatchEvent(new CustomEvent('bc:contacts:updated'));

    bc.contacts = {
      getContacts() { return _cLoad(); },
      getGroups() { return _gLoad(); },
      // Batch upsert by addr — fills in name/pfId/notes only where missing, never overwrites user edits
      addContacts(list) {
        if (!Array.isArray(list) || !list.length) return { added: 0, updated: 0 };
        const contacts = _cLoad();
        let added = 0, updated = 0;
        for (const p of list) {
          if (!p?.addr) continue;
          const idx = contacts.findIndex(c => c.addr === p.addr);
          if (idx < 0) {
            contacts.push({ addr: p.addr, name: p.name || '', pfId: p.pfId || '', notes: p.notes || '', logo: p.logo || '', addedAt: Date.now(), updatedAt: Date.now() });
            added++;
          } else {
            const cur = contacts[idx];
            contacts[idx] = { ...cur,
              name: cur.name || p.name || '',
              pfId: cur.pfId || p.pfId || '',
              notes: cur.notes || p.notes || '',
              updatedAt: Date.now(),
            };
            updated++;
          }
        }
        if (added || updated) { _cSave(contacts); _cEmit(); }
        return { added, updated };
      },
      // Create a new group from a list of addresses (deduped)
      createGroup(name, addrs) {
        const groups = _gLoad();
        const uniq = Array.from(new Set((addrs || []).filter(Boolean)));
        const group = { id: 'grp_' + Math.random().toString(36).slice(2, 9), name: name || 'New Group', desc: '', members: uniq, createdAt: Date.now() };
        groups.push(group);
        _gSave(groups);
        _cEmit();
        return group;
      },
      addToGroup(groupId, addrs) {
        const groups = _gLoad();
        const idx = groups.findIndex(g => g.id === groupId);
        if (idx < 0) return null;
        const members = new Set(groups[idx].members || []);
        (addrs || []).forEach(a => { if (a) members.add(a); });
        groups[idx] = { ...groups[idx], members: Array.from(members) };
        _gSave(groups);
        _cEmit();
        return groups[idx];
      },
    };
    _setSvc('contacts', 'native_v3');
  }

if (!bc.approvals) {
    bc.approvals = {
      async listPending() { return bc.outbox.listPending(); },
      async getDraft(id) { return bc.outbox.get(id); },
      async updateDraft(id, patch) { return bc.outbox.update(id, patch); },
      async approveDraft(id) { return bc.outbox.approve(id); },
      async rejectDraft(id) { return bc.outbox.reject(id); },
      addDraft(d) { bc.outbox.addDraft(d); },
      _isFallback: true,
    };
    _setSvc('approvals', 'outbox_shim');
  } else {
    // Native approvals present — bridge outbox events
    _setSvc('approvals', 'native');
  }

// N-12 (flows-combined-review-2026-08-29, P1#11) — the three fallback
// services below (bc.messages/bc.agents/bc.apps, installed only when native
// ones aren't present) called a bare `_fetchRecordsForAddress` that has
// NEVER existed in this file's scope — the same-named function lives inside
// shell.js's own IIFE. Every call threw a ReferenceError, and each fallback's
// generic `catch { return []; }` turned that into a silent, confident "no
// messages"/"no agents"/"no apps" — indistinguishable from a genuinely empty
// result. Reach the real implementation via bc._fetchRecordsForAddress
// (exposed there for exactly this), and log loudly — rather than silently —
// when it's unavailable or throws, so "couldn't fetch" stops looking
// identical to "fetched, found nothing".
async function _fetchRecordsForAddress(address, limit) {
  if (typeof bc._fetchRecordsForAddress !== 'function') {
    throw new Error('_fetchRecordsForAddress unavailable (shell.js not loaded yet)');
  }
  return bc._fetchRecordsForAddress(address, limit);
}

if (!bc.messages) {
    const _MSG_CACHE = 'bc_v3_msgs_cache';
    // Read state is owned by the Inbox module (`bc_v3_inbox_read`, a plain
    // array of msgIds). Joining here — rather than storing `unread` in the
    // cached payload — keeps the badge correct after the user reads something
    // without waiting for the 2-minute cache to expire.
    const _markUnread = (msgs) => {
      let read;
      try { read = new Set(JSON.parse(localStorage.getItem('bc_v3_inbox_read') || '[]')); }
      catch { read = new Set(); }
      const me = bc.identity?.getAddress?.() || '';
      return (msgs || []).map(m => ({
        ...m,
        // "Unread" means: addressed to me and not yet opened. An outgoing
        // message in the same scan (my own Sent copy) must never light up
        // the badge.
        unread: !read.has(m.id) && m.sender !== me,
      }));
    };
    bc.messages = {
      // BUG FIX (2026-09-11) — three separate reasons the sidebar's unread
      // badge could never be anything but 0, all in this one function:
      //   1. it returned message objects with NO `unread` field at all, while
      //      its only consumer counts `m.filter(x => x.unread).length`
      //      (shell.js:9257). Read state lives in `bc_v3_inbox_read`, which
      //      the Inbox module writes — join against it here.
      //   2. it scanned ONLY the derived `:v2_inbox` address. That address is
      //      never published anywhere, so no sender can target it; the fix in
      //      inbox.js (2026-07-22) made the plain wallet address the real
      //      delivery target. Scan both.
      //   3. it split the BT record by fixed FORWARD index, so every
      //      encrypted body (ENC3|pub|iv|enc — three extra pipes) came out
      //      with the pubkey in `recipient` and the IV in `sender`. Count
      //      from the END, exactly like core.js's own _oResolveTxPushTargets
      //      and inbox.js's _parseBTRecord.
      async getInbox() {
        const addr = bc.identity?.getAddress?.();
        if (!addr) return [];
        const hit = bc.store?.getJSON?.(_MSG_CACHE);
        if (hit && hit.a === addr && Date.now() - hit.t < 120000) return _markUnread(hit.v);
        // Derive a deterministic inbox address from WIF so senders can target it
        const addrs = [addr];
        const wif = bc.wallet?.getWif?.();
        if (wif && bc.v2keys) {
          try {
            const k = await bc.v2keys.deriveChildKey(wif, ':v2_inbox');
            if (k?.address && k.address !== addr) addrs.push(k.address);
          } catch {}
        }
        try {
          let whole = true;
          const per = await Promise.all(addrs.map(a => _fetchRecordsForAddress(a, 30).then(r => { if (r.incomplete) whole = false; return r; }, () => { whole = false; return []; })));
          const seen = new Set();
          const msgs = [];
          for (const r of per.flat()) {
            if (r.type !== 'BT') continue;            // BT_READ is its own type
            const p = r.parts;
            if (p.length < 5) continue;
            const body = p.length >= 6 ? p.slice(2, p.length - 3).join('|') : (p[2] || '');
            if (body === 'contact_anchor') continue;  // contacts.js ping, not a message
            const id = p[1] || String(r.txid).slice(0, 12);
            if (seen.has(id)) continue;
            seen.add(id);
            const tsRaw = p.length >= 6 ? parseInt(p[p.length - 1], 10) : NaN;
            // shell.js's composer writes milliseconds where everything else
            // writes seconds — accept both (see inbox.js _parseBTRecord).
            const ts = Number.isFinite(tsRaw) && tsRaw > 0 ? (tsRaw > 1e11 ? Math.floor(tsRaw / 1000) : tsRaw) : (r.time || 0);
            msgs.push({
              txid: r.txid, id, body,
              recipient: p.length >= 6 ? p[p.length - 3] : (p[3] || ''),
              sender:    p.length >= 6 ? p[p.length - 2] : (p[4] || ''),
              ts,
            });
          }
          msgs.sort((a, b) => b.ts - a.ts);
          if (whole) bc.store?.setJSON?.(_MSG_CACHE, { a: addr, t: Date.now(), v: msgs }); // half an answer is not kept: it is asked again next time
          return _markUnread(msgs);
        } catch (e) { console.error('[core] bc.messages.getInbox: fetch failed, NOT the same as an empty inbox —', e?.message || e); return []; }
      },
      async getThreads() { return {}; },
      _isFallback: true,
    };
    _setSvc('messages', 'fallback_persistent');
  } else { _setSvc('messages', 'native'); }

if (!bc.agents) {
    const _AG_CACHE = 'bc_v3_agents_cache';
    bc.agents = {
      async listMyAgents() {
        const addr = bc.identity?.getAddress?.();
        if (!addr) return [];
        const hit = bc.store?.getJSON?.(_AG_CACHE);
        if (hit && hit.a === addr && Date.now() - hit.t < 300000) return hit.v;
        try {
          const recs = await _fetchRecordsForAddress(addr, 50);
          // N-14 (flows-combined-review-2026-08-29): consumers key on `.agId`; `id` stays for older readers.
          const agents = [];
          let unread = recs.incomplete || 0;
          for (const r of recs.filter(x => x.type === 'AG2' || x.type === 'AG')) {
            try {
              // Anybody can send 1 sat with an AG record to my address and so appear in its history: an agent is mine only
              // when I signed the record. A record whose coin could not be read is left out now and asked again next time.
              // The bytes, not WhatsOnChain's JSON: they have more sources and are refused less often.
              const tx = await bc.v2data.fetchTxHex(r.txid).catch(() => null) || await bc.v2data.fetchTx(r.txid);
              if ((await bc.txEnvelope.provenSender(tx)) !== addr) continue;
              const id = r.parts[1];
              // AG|agId|parentRef|name|instruction|filters|interval|mode
              const data = r.type === 'AG2'
                ? JSON.parse(r.parts.slice(2).join('|'))
                : { name: r.parts[3] || id, instruction: r.parts[4] || '', filters: r.parts[5] || '', interval: parseInt(r.parts[6]) || 60, runtimeMode: r.parts[7] || 'browser' };
              agents.push({ ...data, id, agId: id, txid: r.txid });
            } catch { unread++; }
          }
          if (unread) return agents;                   // incomplete: do not cache it for five minutes
          bc.store?.setJSON?.(_AG_CACHE, { a: addr, t: Date.now(), v: agents });
          return agents;
        } catch (e) { console.error('[core] bc.agents.listMyAgents: fetch failed, NOT the same as having no agents —', e?.message || e); return []; }
      },
      async saveAgentDraft(c) { bc.approvals.addDraft({ id: 'ag_'+Date.now(), label: 'Start agent: '+c.name, fee: '0.001 BSV', type: 'agent' }); },
      _isFallback: true,
    };
    _setSvc('agents', 'fallback_persistent');
  } else { _setSvc('agents', 'native'); }

if (!bc.apps) {
    const _APPS_CACHE = 'bc_v3_apps_cache';
    bc.apps = {
      async listMyApps() {
        const addr = bc.identity?.getAddress?.();
        if (!addr) return [];
        const hit = bc.store?.getJSON?.(_APPS_CACHE);
        if (hit && hit.a === addr && Date.now() - hit.t < 300000) return hit.v;
        try {
          const recs = await _fetchRecordsForAddress(addr, 50);
          const apps = recs
            .filter(r => r.type === 'AP2' || r.type === 'APP_INIT')
            .map(r => {
              try {
                const id = r.parts[1];
                const data = r.type === 'AP2'
                  ? JSON.parse(r.parts.slice(2).join('|'))
                  : { type: r.parts[2], name: r.parts[3] || id, desc: r.parts[4] || '' };
                return { id, txid: r.txid, ...data };
              } catch { return null; }
            })
            .filter(Boolean);
          if (!recs.incomplete) bc.store?.setJSON?.(_APPS_CACHE, { a: addr, t: Date.now(), v: apps });
          return apps;
        } catch (e) { console.error('[core] bc.apps.listMyApps: fetch failed, NOT the same as having no apps —', e?.message || e); return []; }
      },
      async publishAppDraft(c) { bc.approvals.addDraft({ id: 'app_'+Date.now(), label: 'Create app: '+c.name, fee: '0.001 BSV', type: 'app' }); },
      _isFallback: true,
    };
    _setSvc('apps', 'fallback_persistent');
  } else { _setSvc('apps', 'native'); }

if (!bc.geo) {
    // No module currently reads device position automatically — the browser's
    // permission prompt must only fire in response to an explicit request()
    // call, never eagerly at boot (that used to ask for location before the
    // user had even opened a geo-aware module).
    let _geoPos = null;
    bc.geo = {
      async searchNearby() { return []; },
      async searchGlobal() { return []; },
      resolveGeohash() { return _geoPos ? { ..._geoPos } : { lat: 13.756, lon: 100.502 }; },
      getCurrentPosition() { return _geoPos ? { ..._geoPos } : null; },
      // Explicit, user-initiated fetch of the device's real position.
      request() {
        if (_geoPos) return Promise.resolve({ ..._geoPos });
        if (!navigator.geolocation) return Promise.resolve(null);
        return new Promise(resolve => {
          navigator.geolocation.getCurrentPosition(
            p => { _geoPos = { lat: p.coords.latitude, lon: p.coords.longitude }; resolve({ ..._geoPos }); },
            () => resolve(null),
            { timeout: 8000, maximumAge: 10 * 60 * 1000 }
          );
        });
      },
      async publishNeedDraftToGeo() { return null; },
      _isFallback: true,
    };
    _setSvc('geo', 'fallback_ephemeral');
  } else { _setSvc('geo', 'native'); }

if (!bc.profiles || bc.profiles._isFallback) {
    const _PFLIST_KEY = 'bc_v3_profiles';
    const _PFACTIVE_KEY = 'bc_v3_active_profile';
    const _pList = () => { try { return JSON.parse(localStorage.getItem(_PFLIST_KEY) || '[]'); } catch { return []; } };
    const _pSave = list => localStorage.setItem(_PFLIST_KEY, JSON.stringify(list));
    const _pEmit = () => window.dispatchEvent(new CustomEvent('bc:profiles:updated'));

    // ── Resolution layer (docs/profile-redesign.md §A2/§A4) ─────────────────
    // addr → {name, logo, eciesPub, skills, interests, verified, ts} | null.
    // Source: bc.data.fetch('profiles') (worker snapshot, chain-fallback baked
    // in already) → normalized → indexed by addr, "last PF wins". Resolved
    // results are cached (in-memory + localStorage, 1h TTL) so repeat lookups
    // across module remounts don't re-walk the snapshot.
    const _RESOLVE_CACHE_KEY = 'bc_v3_profiles_resolve_cache';
    const _RESOLVE_TTL       = 60 * 60 * 1000; // 1h
    const _INDEX_TTL         = 90 * 1000;      // rebuild addr-index at most every 90s
    let _resolveMem   = null;   // { [addr]: { ts, profile } }
    let _indexPromise = null;
    let _indexBuiltAt = 0;

    function _loadResolveCache() {
      if (_resolveMem) return _resolveMem;
      _resolveMem = bc.store?.getJSON?.(_RESOLVE_CACHE_KEY, {}) || {};
      return _resolveMem;
    }
    function _saveResolveCache() {
      try { bc.store?.setJSON?.(_RESOLVE_CACHE_KEY, _resolveMem || {}); } catch {}
    }

    function _parsePFRecord(raw, txid, time) {
      // PF|pfId|type|name|skills|interests|geo|reward|ttl|addr|logo|desc|eciesPub
      // Mirrors v3-profile.js's _parsePF — kept independent since v3-core.js
      // must stay loadable stand-alone (no cross-module symbol refs).
      const p = String(raw || '').split('|');
      if (p[0] !== 'PF') return null;
      return {
        pfId: p[1] || '', type: p[2] || 'person', name: p[3] || '',
        skills: p[4] || '', interests: p[5] || '', geo: p[6] || '',
        reward: Number(p[7]) || 0, ttl: Number(p[8]) || 720,
        addr: p[9] || '', logo: p[10] || '', desc: p[11] || '', eciesPub: p[12] || '',
        txid: txid || '', ts: time || 0, verified: false,
      };
    }

    function _normalizeProfileSnapshot(data) {
      if (!data) return [];
      // Worker format: { profiles: { pfId: {...} } }
      if (data.profiles && typeof data.profiles === 'object') {
        return Object.values(data.profiles).filter(p => p && (p.name || p.pfId));
      }
      // Chain-fallback format (bc.data._chainFetch): { spaces: [{raw,txid,time}] }
      if (Array.isArray(data.spaces)) {
        return data.spaces.map(s => _parsePFRecord(s.raw, s.txid, s.time)).filter(Boolean);
      }
      return [];
    }

    // Build (or reuse) an addr → profile index. "Last PF wins" per addr —
    // sort ascending by ts first so a later overwrite always beats iteration
    // order (Promise.all resolution order isn't chronological).
    let _lastProfilesSnapshot = null; // raw bc.data.fetch('profiles') result — carries .reputation (§B2, worker-only)
    async function _buildProfileIndex(force) {
      if (!force && _indexPromise && Date.now() - _indexBuiltAt < _INDEX_TTL) return _indexPromise;
      _indexBuiltAt = Date.now();
      _indexPromise = (async () => {
        const data = await bc.data?.fetch?.('profiles', { force: !!force }).catch(() => null);
        _lastProfilesSnapshot = data;
        const list = _normalizeProfileSnapshot(data).sort((a, b) => (a.ts || 0) - (b.ts || 0));
        const byAddr = {};
        for (const p of list) {
          const addr = p.addr || p.address;
          if (!addr) continue;
          byAddr[addr] = p;
        }
        return byAddr;
      })();
      return _indexPromise;
    }

    // ── §A3 anti-impersonation (client-side) ──────────────────────────────
    // Anyone can broadcast PF|...|addr|... claiming any address — nothing
    // stops the addr field from being someone else's. A PF is only trusted
    // as "verified" once we confirm its funding input (vin[0]) itself spent
    // FROM the claimed addr, i.e. that wallet paid for and signed the
    // broadcast. Deliberately lazy/per-addr (not run over the whole index)
    // so it stays bounded to profiles actually being resolved/displayed —
    // once profiles_indexer.mjs (§A5) is live it already ships a `verified`
    // flag server-side and this is skipped entirely.
    async function _verifyPfFunding(txid, claimedAddr) {
      if (!txid || !claimedAddr || !bc.v2data?.fetchTx) return false;
      try {
        const tx = await bc.v2data.fetchTx(txid, { fresh: false });
        const vin0 = tx?.vin?.[0];
        if (!vin0) return false;
        if (vin0.address) return vin0.address === claimedAddr;
        if (vin0.addr) return vin0.addr === claimedAddr;
        if (!vin0.txid) return false;
        const prevTx = await bc.v2data.fetchTx(vin0.txid, { fresh: false });
        const voutIdx = vin0.vout ?? vin0.n;
        const prevOut = prevTx?.vout?.[voutIdx];
        const addrs = prevOut?.scriptPubKey?.addresses
          || (prevOut?.scriptPubKey?.address ? [prevOut.scriptPubKey.address] : []);
        return addrs.includes(claimedAddr);
      } catch { return false; }
    }

    async function _deriveProfileFields(profile) {
      if (!profile?.pfId) return profile;
      const wif = bc.wallet?.getWif?.();
      if (!wif || !bc.v2keys) return profile;
      const next = { ...profile, gameAddrs: { ...(profile.gameAddrs || {}) } };
      try {
        if (!next.address) {
          const k = await bc.v2keys.deriveChildKey(wif, ':pf_' + profile.pfId);
          next.address = k.address;
        }
        if (!next.inboxAddr) {
          const ki = await bc.v2keys.deriveChildKey(wif, ':pf_' + profile.pfId + ':inbox');
          next.inboxAddr = ki.address;
        }
        if (!next.gameAddrs.tamagotchi) {
          const kg = await bc.v2keys.deriveChildKey(wif, ':pf_' + profile.pfId + ':game:tamagotchi');
          next.gameAddrs.tamagotchi = kg.address;
        }
        // BUG #47 (52-long-tour-bugs.md): "ensureKeys" never actually derived an
        // ECIES key — every published PF| record's eciesPub field was permanently
        // empty, so inbox.js's "Encrypt (ECIES)" composer option could never
        // succeed for anyone, for any recipient, on the whole platform. This is
        // NOT the same key as address/inboxAddr/gameAddrs above (those are child-
        // derived via bc.v2keys.deriveChildKey with a per-purpose path) — inbox.js's
        // _encrypt/_decrypt do plain secp256k1 ECDH against the wallet's own root
        // key (SDK.PrivateKey.fromWif(wif).deriveSharedSecret(...)), matching the
        // same "wallet's own root address, never a derived address" identity
        // convention profile.js already uses for the PF record's own `addr` field
        // (see profile.js's Save & Publish comment). A derived child key here
        // would produce a syntactically valid but cryptographically wrong eciesPub
        // — messages "encrypted" to it would derive a shared secret the wallet's
        // real private key can never reproduce, so they'd be undecryptable rather
        // than merely absent. Deliberately NOT bc.paidContent.deriveEciesPub — that
        // helper derives an unrelated, namespaced P-256 key for the bookstore
        // paid-content-grant system, a different curve/format inbox.js does not
        // expect.
        if (!next.eciesPub) {
          try {
            const SDK = bc.util && bc.util.sdk;
            if (SDK?.PrivateKey) {
              next.eciesPub = SDK.PrivateKey.fromWif(wif).toPublicKey().toString();
            }
          } catch {}
        }
      } catch {}
      return next;
    }

    bc.profiles = {
      list() { return _pList(); },
      getActive() {
        const id = localStorage.getItem(_PFACTIVE_KEY);
        const list = _pList();
        return (id && list.find(p => p.pfId === id)) || list[0] || null;
      },
      setActive(pfId) {
        localStorage.setItem(_PFACTIVE_KEY, pfId);
        _pEmit();
        window.dispatchEvent(new CustomEvent('bc:activeprofile:changed', { detail: { pfId } }));
      },
      async create(opts = {}) {
        const list = _pList();
        const pfId = opts.pfId || ('pf_' + Date.now().toString(36));
        let profile = {
          pfId,
          name: opts.name || 'Profile ' + (list.length + 1),
          address: opts.address || null,
          inboxAddr: opts.inboxAddr || null,
          isDefault: list.length === 0,
          createdAt: Date.now(),
          txid: null,  // set after PF record is published on-chain
          eciesPub: opts.eciesPub || null,
          gameAddrs: opts.gameAddrs || {},
        };
        profile = await _deriveProfileFields(profile);
        list.push(profile);
        _pSave(list);
        if (profile.isDefault || !localStorage.getItem(_PFACTIVE_KEY)) {
          localStorage.setItem(_PFACTIVE_KEY, pfId);
        }
        _pEmit();
        return profile;
      },
      async ensureKeys(pfId) {
        const list = _pList();
        const activeId = pfId || localStorage.getItem(_PFACTIVE_KEY) || list[0]?.pfId;
        const idx = list.findIndex(p => p.pfId === activeId);
        if (idx < 0) return null;
        const next = await _deriveProfileFields(list[idx]);
        list[idx] = next;
        _pSave(list);
        _pEmit();
        return next;
      },
      update(pfId, patch) {
        const list = _pList();
        const idx = list.findIndex(p => p.pfId === pfId);
        if (idx < 0) return null;
        list[idx] = { ...list[idx], ...patch, pfId };
        _pSave(list);
        _pEmit();
        return list[idx];
      },
      remove(pfId) {
        const list = _pList().filter(p => p.pfId !== pfId);
        _pSave(list);
        if (localStorage.getItem(_PFACTIVE_KEY) === pfId) {
          localStorage.setItem(_PFACTIVE_KEY, list[0]?.pfId || '');
        }
        _pEmit();
      },
      async getMyProfile() {
        const active = bc.profiles.getActive();
        if (!active) return bc.store.getJSON('bc_v3_profile');
        return bc.store.getJSON('bc_v3_profile_' + active.pfId) || bc.store.getJSON('bc_v3_profile');
      },
      async saveMyProfile(data) {
        const active = bc.profiles.getActive();
        if (active) bc.store.setJSON('bc_v3_profile_' + active.pfId, data);
        bc.store.setJSON('bc_v3_profile', data);
      },
      // ── addr → profile resolution (docs/profile-redesign.md §A2) ─────────
      async resolve(addr) {
        if (!addr) return null;
        const cache = _loadResolveCache();
        const hit = cache[addr];
        if (hit && Date.now() - hit.ts < _RESOLVE_TTL) return hit.profile;
        try {
          const idx = await _buildProfileIndex(false);
          let p = idx[addr] || null;
          if (!p) {
            // Cache miss on a possibly-stale index: force one refresh before
            // giving up, in case the profile was just published.
            const idx2 = await _buildProfileIndex(true);
            p = idx2[addr] || null;
          }
          // §A3 — only when the source hasn't already vouched for it (a
          // signed indexer snapshot sets verified:true/false itself).
          if (p && p.verified !== true) {
            p = { ...p, verified: await _verifyPfFunding(p.txid, p.addr || addr) };
          }
          cache[addr] = { ts: Date.now(), profile: p };
          _saveResolveCache();
          return p;
        } catch {
          return hit?.profile || null;
        }
      },
      // Batch resolve — one index build serves every addr in the list.
      async resolveMany(addrs) {
        const uniq = [...new Set((addrs || []).filter(Boolean))];
        const out = {};
        if (!uniq.length) return out;
        const idx = await _buildProfileIndex(false).catch(() => ({}));
        const cache = _loadResolveCache();
        for (const a of uniq) {
          const p = idx[a] || (Date.now() - (cache[a]?.ts || 0) < _RESOLVE_TTL ? cache[a].profile : null);
          out[a] = p || null;
          cache[a] = { ts: Date.now(), profile: out[a] };
        }
        _saveResolveCache();
        return out;
      },
      getProfileByAddress(addr) { return bc.profiles.resolve(addr); },
      async searchProfiles(q, opts = {}) {
        const idx = await _buildProfileIndex(!!opts.force).catch(() => ({}));
        const needle = String(q || '').trim().toLowerCase();
        const all = Object.values(idx);
        if (!needle) return all;
        return all.filter(p =>
          (p.name || '').toLowerCase().includes(needle) ||
          (p.skills || '').toLowerCase().includes(needle) ||
          (p.interests || '').toLowerCase().includes(needle));
      },
      // Invalidate the addr-index (e.g. right after publishing your own PF)
      // so the next resolve() picks it up instead of waiting out _INDEX_TTL.
      invalidateResolveIndex() { _indexPromise = null; _indexBuiltAt = 0; },
      // §B2 — reputation joined server-side by profiles_indexer.mjs (tasks
      // posted/bid/hired via #TASKBOARD, domains owned via #DNS, host roles
      // via #HOSTS, boost sats locked via #SOCIAL_BOOST). Worker-only: chain
      // fallback has no cheap way to compute this client-side, so this
      // returns null until the indexer snapshot is reachable.
      async getReputation(addr) {
        if (!addr) return null;
        await _buildProfileIndex(false).catch(() => {});
        return _lastProfilesSnapshot?.reputation?.[addr] || null;
      },
      // One-line UI helper for modules (docs/profile-redesign.md §A4): returns
      // a chip <span> synchronously (truncated addr), then fires a
      // 'bc:profiles:chip' window event once resolve() completes so the
      // calling module can patch its own DOM — v3-core.js never touches the
      // DOM itself. Usage in a module:
      //   container.innerHTML = bc.profiles.chipHtml(addr);
      //   window.addEventListener('bc:profiles:chip', e => {
      //     const {cid, profile} = e.detail;
      //     root.querySelector(`[data-bc-chip-id="${cid}"] .bc-pf-chip-name`)
      //       .textContent = profile.name;
      //   });
      chipHtml(addr, opts = {}) {
        const escChip = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
        // The address is whatever a record says: the chip stands under every post, comment and task, so markup in it would run on all those pages.
        addr = String(addr ?? '');
        const short = addr ? escChip(addr.length > 12 ? addr.slice(0, 6) + '…' + addr.slice(-4) : addr) : '?';
        // Resolve order (docs/profile-redesign.md §A7): contacts (personal
        // rename) → resolved profile (async, below) → truncated addr.
        const contact = addr ? (bc.contacts?.getContacts?.() || []).find(c => c.addr === addr) : null;
        const initial = contact?.name ? escChip(contact.name) : short;
        const cid = 'bcpc' + (++bc.profiles._chipSeq);
        const size = opts.size || 16;
        const html = `<span class="bc-pf-chip" data-bc-chip-id="${cid}" data-bc-addr="${escChip(addr)}" `
          + `style="display:inline-flex;align-items:center;gap:4px;max-width:100%">`
          + `<span class="bc-pf-chip-logo" style="width:${size}px;height:${size}px;flex:none"></span>`
          + `<span class="bc-pf-chip-name" style="font-family:monospace;font-size:11px;overflow:hidden;text-overflow:ellipsis">${initial}</span>`
          + `<span class="bc-pf-chip-verified" title="Funding input matches claimed address (docs/profile-redesign.md §A3)"></span>`
          + `</span>`;
        // A contact rename always wins — still resolve() so callers listening
        // for 'bc:profiles:chip' can pick up logo/verified even when the name
        // itself won't be overwritten (module wiring checks profile.name before
        // touching .bc-pf-chip-name, so a contact override is never clobbered).
        if (addr) {
          bc.profiles.resolve(addr).then(p => {
            if (p) {
              try { window.dispatchEvent(new CustomEvent('bc:profiles:chip', { detail: { cid, addr, profile: p, hasContactOverride: !!contact?.name } })); } catch {}
            }
          }).catch(() => {});
        }
        return html;
      },
      _chipSeq: 0,
      _isFallback: false,
    };
    _setSvc('profiles', 'native_v3_multi');

    // Bootstrap: if no profiles exist yet, create default from legacy pfid
    if (_pList().length === 0) {
      const legacyPfId = bc.store.get('bc_v3_pfid') || bc.store.get('bc_v2_pfid');
      bc.profiles.create({ pfId: legacyPfId || undefined, name: 'Default' }).catch(() => {});
    }
  }

if (!bc.crypto) {
    // btoa(String.fromCharCode(...bytes)) spreads the whole array as call
    // arguments — throws "RangeError: Maximum call stack size exceeded" past
    // roughly 65K-130K elements depending on the browser (measured directly:
    // V8 throws above 131072). bc.crypto.encrypt is used to encrypt whole
    // MindMap private board snapshots (mindmap.js _syncPrivate) — reachable
    // with ordinary user data, not just adversarial input. Found 2026-08-02
    // (mindmap audit, finding B1). Encode in fixed-size slices instead.
    const _bcCryptoBytesToB64 = bytes => {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const STEP = 8192;
      let bin = '';
      for (let i = 0; i < u8.length; i += STEP) bin += String.fromCharCode.apply(null, u8.subarray(i, i + STEP));
      return btoa(bin);
    };
    bc.crypto = {
      async deriveKey(wif, nodeId) {
        const enc = new TextEncoder().encode(wif + ':node:' + nodeId);
        const hash = await crypto.subtle.digest('SHA-256', enc);
        return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
      },

      // Sign-to-Derive: deterministic AES key from Yours Wallet signature (RFC 6979 ECDSA)
      // Popup appears once per session per nodeId; key cached in sessionStorage until tab close.
      async deriveKeyYours(nodeId) {
        const SK = 'bc_yk_' + nodeId;
        const cached = sessionStorage.getItem(SK);
        if (cached) {
          const b = Uint8Array.from(atob(cached), c => c.charCodeAt(0));
          return crypto.subtle.importKey('raw', b, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
        }
        const addr = bc.wallet?.getAddress?.();
        if (!addr) throw new Error('No wallet address for Sign-to-Derive');
        const bsvLib = window.bsv;
        const yours  = window.yours;
        if (!bsvLib || typeof yours?.getSignatures !== 'function') throw new Error('Yours Wallet not available');

        // Fixed dummy UTXO — txid derived from address so same wallet = same txid every time
        const seed = new TextEncoder().encode('bitclaw:s2d:' + addr);
        const sh   = await crypto.subtle.digest('SHA-256', seed);
        const dummyTxid = Array.from(new Uint8Array(sh)).map(b => b.toString(16).padStart(2,'0')).join('');
        const dummySats = 10000;

        // Minimal TX: dummy input + OP_RETURN(nodeId) + change — never broadcast
        const tx = new bsvLib.Transaction();
        tx.addInput(new bsvLib.Transaction.Input.PublicKeyHash({
          output: new bsvLib.Transaction.Output({ script: bsvLib.Script.buildPublicKeyHashOut(addr), satoshis: dummySats }),
          prevTxId: dummyTxid, outputIndex: 0, script: bsvLib.Script.empty(), sequenceNumber: 0xffffffff,
        }));
        const ctxHex = Array.from(new TextEncoder().encode('bitclaw:ek:' + nodeId)).map(b => b.toString(16).padStart(2,'0')).join('');
        tx.addOutput(new bsvLib.Transaction.Output({ script: bsvLib.Script.fromASM('OP_FALSE OP_RETURN ' + ctxHex), satoshis: 0 }));
        tx.addOutput(new bsvLib.Transaction.Output({ script: bsvLib.Script.buildPublicKeyHashOut(addr), satoshis: dummySats - 300 }));

        const rawtx = tx.serialize({ disableIsFullySigned: true });
        const sigs = await yours.getSignatures({ rawtx, sigRequests: [{
          prevTxid: dummyTxid, outputIndex: 0, inputIndex: 0,
          satoshis: dummySats,
          script: bsvLib.Script.buildPublicKeyHashOut(addr).toHex(),
          sigHashType: 0x41,
        }] });
        const sig = Array.isArray(sigs) ? sigs[0] : sigs;
        if (!sig?.sig) throw new Error('Sign-to-Derive: no signature from Yours');

        // Extract r-component from DER signature — deterministic (RFC 6979)
        const sigHex = typeof sig.sig === 'string' ? sig.sig : Array.from(sig.sig).map(b => b.toString(16).padStart(2,'0')).join('');
        const sb = sigHex.match(/.{2}/g).map(h => parseInt(h, 16));
        let off = 3; // 0x30, totalLen, 0x02
        const rLen = sb[off++];
        const rArr = sb.slice(off, off + rLen);
        const r = (rArr[0] === 0 ? rArr.slice(1) : rArr).map(b => b.toString(16).padStart(2,'0')).join('');

        // Key = SHA-256(r + context) — context prevents key reuse across purposes
        const ki = new TextEncoder().encode(r + ':bitclaw:' + nodeId);
        const kh = await crypto.subtle.digest('SHA-256', ki);
        sessionStorage.setItem(SK, btoa(String.fromCharCode(...new Uint8Array(kh))));
        return crypto.subtle.importKey('raw', kh, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
      },

      // Фаза E1 (product-improvement-master-plan.md, brc100-integration-plan.md
      // PR-3) — "Класс B" (encrypt/decrypt) support for brc100-identity users,
      // who today have NO privacy for mindmap boards/inbox/profile keys (only
      // wif/yours branches existed). Unlike deriveKey/deriveKeyYours, a BRC-100
      // wallet NEVER hands back a raw symmetric key — key material stays inside
      // the wallet by design (BRC-2 spec) — so this returns an {encrypt,decrypt}
      // PROXY over bc.wallet.signers.brc100's WalletClient instead of a
      // CryptoKey. protocolID follows the BRC-2 shape [securityLevel, name];
      // keyID scopes the derived key to this specific nodeId, same purpose
      // deriveKey's ':node:'+nodeId suffix and deriveKeyYours' context string serve.
      async deriveKeyBrc100(nodeId) {
        const brc100 = bc.wallet?.signers?.brc100;
        if (!brc100?._client) throw new Error('BRC-100 signer unavailable — is bc.wallet.mode "brc100"?');
        const client = brc100._client();
        if (typeof client.encrypt !== 'function' || typeof client.decrypt !== 'function') {
          throw new Error('BRC-100 WalletClient in this SDK build has no encrypt/decrypt (BRC-2) — cannot derive a key');
        }
        const protocolID = [0, '1bitclaw-content'];
        const keyID = String(nodeId || 'default');
        return {
          brc100: true,
          async encryptBytes(bytes) {
            const { ciphertext } = await client.encrypt({ plaintext: Array.from(bytes), protocolID, keyID });
            return new Uint8Array(ciphertext);
          },
          async decryptBytes(bytes) {
            const { plaintext } = await client.decrypt({ ciphertext: Array.from(bytes), protocolID, keyID });
            return new Uint8Array(plaintext);
          },
        };
      },

      // Auto-detect wallet mode: WIF → WIF key; brc100 connected → wallet-managed
      // BRC-2 proxy; Yours connected → Sign-to-Derive.
      async _resolveKey(wif, nodeId) {
        if (wif) return bc.crypto.deriveKey(wif, nodeId);
        if (bc.wallet?.mode === 'brc100' && bc.wallet?.isConnected?.()) return bc.crypto.deriveKeyBrc100(nodeId);
        if (bc.wallet?.isConnected?.()) return bc.crypto.deriveKeyYours(nodeId);
        throw new Error('No key: connect wallet (WIF, Yours, or BRC-100)');
      },

      async encrypt(plaintext, wif, nodeId) {
        const key = await bc.crypto._resolveKey(wif, nodeId);
        const plainBytes = new TextEncoder().encode(typeof plaintext === 'string' ? plaintext : JSON.stringify(plaintext));
        // Фаза E1 — brc100's key proxy encrypts directly (no local IV — the
        // wallet manages that internally); everything else keeps the existing
        // local-IV-prefixed AES-GCM wire format unchanged (byte-for-byte, so
        // decrypt() below can tell the two shapes apart on the way back in).
        if (key?.brc100) {
          const ct = await key.encryptBytes(plainBytes);
          const out = new Uint8Array(1 + ct.length);
          out[0] = 0xb1; // brc100 marker byte — never a valid IV-prefixed frame's first byte class we rely on for detection
          out.set(ct, 1);
          return _bcCryptoBytesToB64(out);
        }
        const iv  = crypto.getRandomValues(new Uint8Array(12));
        const ct  = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBytes);
        const out = new Uint8Array(12 + ct.byteLength);
        out.set(iv, 0); out.set(new Uint8Array(ct), 12);
        return _bcCryptoBytesToB64(out);
      },
      async decrypt(b64, wif, nodeId) {
        try {
          const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
          const key = await bc.crypto._resolveKey(wif, nodeId);
          let plain;
          if (key?.brc100) {
            if (bytes[0] !== 0xb1) throw new Error('not a brc100-encrypted frame');
            plain = await key.decryptBytes(bytes.slice(1));
          } else {
            const iv = bytes.slice(0, 12);
            const ct = bytes.slice(12);
            plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct));
          }
          const str = new TextDecoder().decode(plain);
          try { return JSON.parse(str); } catch { return str; }
        } catch { return null; }
      },
    };
  }

if (!bc.paidContent) {
    const _hex = s => Array.from(new TextEncoder().encode(String(s==null?'':s))).map(b=>b.toString(16).padStart(2,'0')).join('');
    const _unhex = h => { try { const c=String(h||'').replace(/[^0-9a-f]/gi,''); if(!c||c.length%2) return ''; return new TextDecoder().decode(new Uint8Array(c.match(/../g).map(x=>parseInt(x,16)))); } catch { return ''; } };
    const _pkcs8Wrap = b32 => {
      const pre = new Uint8Array([0x30,0x41,0x02,0x01,0x00,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,0x3d,0x02,0x01,0x06,0x08,0x2a,0x86,0x48,0xce,0x3d,0x03,0x01,0x07,0x04,0x27,0x30,0x25,0x02,0x01,0x01,0x04,0x20]);
      const out = new Uint8Array(pre.length + 32); out.set(pre); out.set(b32, pre.length); return out.buffer;
    };
    bc.paidContent = {
      async _sha256(str) { return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))); },

      // Wallet-derived ECIES P-256 keypair. `ns` namespaces the derivation so
      // existing module-specific keys (e.g. bookstore's 'bookstore_ecies') keep
      // decrypting old grants while new code can share one default namespace.
      async deriveEciesPub(wif, ns = 'paidcontent') {
        const seed = await bc.paidContent._sha256(String(wif||'') + ns);
        const priv = await crypto.subtle.importKey('pkcs8', _pkcs8Wrap(seed.slice(0,32)), {name:'ECDH', namedCurve:'P-256'}, true, ['deriveKey']);
        const jwk  = await crypto.subtle.exportKey('jwk', priv);
        const pub  = await crypto.subtle.importKey('jwk', {kty:jwk.kty, crv:jwk.crv, x:jwk.x, y:jwk.y, key_ops:[]}, {name:'ECDH', namedCurve:'P-256'}, true, []);
        const raw  = new Uint8Array(await crypto.subtle.exportKey('raw', pub));
        return btoa(String.fromCharCode(...raw));
      },

      async wrapKey(payloadB64, recipientPubB64) {
        const rawPub   = Uint8Array.from(atob(recipientPubB64), c => c.charCodeAt(0));
        const recipPub = await crypto.subtle.importKey('raw', rawPub, {name:'ECDH', namedCurve:'P-256'}, false, []);
        const eph      = await crypto.subtle.generateKey({name:'ECDH', namedCurve:'P-256'}, true, ['deriveKey']);
        const sk       = await crypto.subtle.deriveKey({name:'ECDH', public:recipPub}, eph.privateKey, {name:'AES-GCM', length:256}, false, ['encrypt']);
        const iv       = crypto.getRandomValues(new Uint8Array(12));
        const ct       = await crypto.subtle.encrypt({name:'AES-GCM', iv}, sk, new TextEncoder().encode(payloadB64));
        const ephRaw   = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
        return btoa(String.fromCharCode(...ephRaw)) + '|' + btoa(String.fromCharCode(...iv)) + '|' + btoa(String.fromCharCode(...new Uint8Array(ct)));
      },

      async unwrapKey(wrapped, wif, ns = 'paidcontent') {
        const [ephB64, ivB64, ctB64] = String(wrapped||'').split('|');
        const seed = await bc.paidContent._sha256(String(wif||'') + ns);
        const priv = await crypto.subtle.importKey('pkcs8', _pkcs8Wrap(seed.slice(0,32)), {name:'ECDH', namedCurve:'P-256'}, true, ['deriveKey']);
        const ephPub = await crypto.subtle.importKey('raw', Uint8Array.from(atob(ephB64), c=>c.charCodeAt(0)), {name:'ECDH', namedCurve:'P-256'}, false, []);
        const sk = await crypto.subtle.deriveKey({name:'ECDH', public:ephPub}, priv, {name:'AES-GCM', length:256}, false, ['decrypt']);
        const iv = Uint8Array.from(atob(ivB64), c=>c.charCodeAt(0));
        const ct = Uint8Array.from(atob(ctB64), c=>c.charCodeAt(0));
        return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM', iv}, sk, ct));
      },

      // Seller side: ECIES-wrap `keyB64` for `granteeEciesPub`, push fast-path
      // CONTENT_GRANT over UMS, and anchor an EK_GRANT|... breadcrumb on-chain.
      async grantAccess({scope, granteeAddr, granteeEciesPub, keyB64, expiresAt = 0, mode = 'r', anchors = []}) {
        if (!scope || !granteeAddr || !granteeEciesPub || !keyB64) throw new Error('paidContent.grantAccess: scope, granteeAddr, granteeEciesPub, keyB64 required');
        const wrapped = await bc.paidContent.wrapKey(keyB64, granteeEciesPub);
        const id = 'pc_' + Date.now().toString(36) + Math.random().toString(36).slice(2,6);
        const record = `EK_GRANT|${id}|${scope}|${granteeAddr}|${expiresAt}|${mode}|${_hex(wrapped)}`;
        let pushed = false;
        if (bc.ws?.connected) {
          try { await bc.ws.send(granteeAddr, {type:'CONTENT_GRANT', scope, wrappedKey:wrapped, expiresAt, mode}, {hint:'paidcontent', timeout:5000}); pushed = true; } catch {}
        }
        await bc.outbox?.addDraft?.({
          label: `Grant access: ${scope}`,
          type: 'op_return', record, source: 'paidcontent', _silent: true,
          anchors: [granteeAddr, ...(anchors||[])],
          meta: {scope, granteeAddr, mode, pushed},
        });
        return {id, record, wrapped, pushed};
      },

      // Buyer side: ask sellerAddr for `scope` access. Fast UMS round-trip first
      // (CONTENT_ACCESS_REQUEST → CONTENT_GRANT), falls back to scanning the
      // buyer's own address history for an already-broadcast EK_GRANT.
      async requestAccess({scope, sellerAddr, eciesPub, timeoutMs = 12000}) {
        const myAddr = bc.wallet?.getAddress?.() || bc.identity?.getAddress?.();
        if (bc.ws?.connected && sellerAddr) {
          try {
            return await new Promise((resolve, reject) => {
              const handler = (m) => {
                const inner = m?.payload || m;
                if (inner?.type !== 'CONTENT_GRANT' || inner.scope !== scope) return;
                bc.ws.offMsg(handler); clearTimeout(t);
                resolve({wrappedKey: inner.wrappedKey, expiresAt: inner.expiresAt, mode: inner.mode, source: 'ws'});
              };
              const t = setTimeout(() => { bc.ws.offMsg(handler); reject(new Error('ws:timeout')); }, timeoutMs);
              bc.ws.onMsg(handler);
              bc.ws.send(sellerAddr, {type:'CONTENT_ACCESS_REQUEST', scope, buyerAddr: myAddr, eciesPub}, {hint:'paidcontent'}).catch(() => {});
            });
          } catch {}
        }
        const grant = myAddr ? await bc.paidContent.scanGrants({anchor: myAddr, scope, granteeAddr: myAddr}) : null;
        return grant ? {...grant, source: 'chain'} : null;
      },

      // Scan `anchor`'s TX history for the newest EK_GRANT matching scope/granteeAddr.
      async scanGrants({anchor, scope, granteeAddr, limit = 60}) {
        if (!anchor) return null;
        const rows = await bc.v2data.fetchHistoryWithData(anchor).catch(() => []);
        let best = null;
        // "the NEWEST EK_GRANT matching scope/grantee" — so scan the newest
        // `limit` rows, not the oldest. fetchHistoryWithData inherits
        // fetchHistory's ascending-by-height order, so the previous
        // slice(0, limit) meant a grant issued on a busy address after its
        // 60th record simply never appeared (the newest-wins comparison below
        // only ever saw the oldest window).
        for (const row of rows.slice(-limit).reverse()) {
          const text = row.op_return || '';
          if (!text.startsWith('EK_GRANT|')) continue;
          const [, id, recScope, recGrantee, expiresAt, mode, wrappedHex] = text.split('|');
          if (scope && recScope !== scope) continue;
          if (granteeAddr && recGrantee !== granteeAddr) continue;
          if (!wrappedHex) continue;
          if (!best || +(row.time||0) >= +(best._time||0)) {
            best = {id, scope: recScope, granteeAddr: recGrantee, expiresAt: +expiresAt||0, mode, wrappedKey: _unhex(wrappedHex), txid: row.tx_hash, _time: row.time||0};
          }
        }
        return best;
      },
    };
  }

if (!bc.spv) {
    const _SPV_BITAILS = 'https://api.bitails.io';
    const _spvInBrowser = typeof window !== 'undefined' && window.location?.hostname;
    const _hexToBytes = hex => new Uint8Array(String(hex||'').match(/../g)?.map(b=>parseInt(b,16)) || []);
    const _bytesToHex = bytes => Array.from(bytes).map(b=>b.toString(16).padStart(2,'0')).join('');
    const _spvReverseHex = hex => _bytesToHex(_hexToBytes(hex).reverse());
    async function _sha256dHex(hex) {
      const h1 = await crypto.subtle.digest('SHA-256', _hexToBytes(hex));
      const h2 = await crypto.subtle.digest('SHA-256', new Uint8Array(h1));
      return _bytesToHex(new Uint8Array(h2));
    }
    function _bitsToTargetHex(bitsHex) {
      const bits = parseInt(bitsHex, 16);
      const exponent = bits >>> 24;
      const mantissa = bits & 0x7fffff; // top bit of mantissa is a sign flag in compact form
      const target = new Uint8Array(32);
      const pos = 32 - exponent; // big-endian position of the mantissa's most-significant byte
      if (pos >= 0 && pos + 3 <= 32) {
        target[pos]   = (mantissa >> 16) & 0xff;
        target[pos+1] = (mantissa >> 8) & 0xff;
        target[pos+2] = mantissa & 0xff;
      }
      return _bytesToHex(target);
    }
    // Recompute the merkle root from a tx hash + WOC legacy proof branches ({hash,pos}).
    // Hashes are display-BE; merkle math runs in internal-LE then flips back.
    async function _merkleRootFromLegacy(txidBE, branches) {
      let cur = _spvReverseHex(txidBE);
      for (const b of (branches || [])) {
        const sib = _spvReverseHex(b.hash);
        const left = String(b.pos || b.position || 'R').toUpperCase() === 'L';
        cur = await _sha256dHex(left ? (sib + cur) : (cur + sib));
      }
      return _spvReverseHex(cur);
    }
    // TSC proof format (the only one WOC still serves): sibling side comes from the
    // tx's index in the block (odd → sibling on the left), '*' = duplicate of current.
    async function _merkleRootFromTsc(txidBE, index, nodes) {
      let cur = _spvReverseHex(txidBE);
      let idx = Number(index) || 0;
      for (const n of (nodes || [])) {
        const sib = n === '*' ? cur : _spvReverseHex(n);
        cur = await _sha256dHex((idx & 1) ? (sib + cur) : (cur + sib));
        idx >>= 1;
      }
      return _spvReverseHex(cur);
    }
    // Фаза E3a — WOC's third proof shape: `/tx/<txid>/merkleproof` → {merkle:[...],
    // pos:<bitmask>, blockhash, merkleroot}. Same sibling-side convention as TSC
    // (bit i of `pos` = 1 → sibling on the left at level i) but siblings are given
    // as a flat array with an integer bitmask instead of index+'*'-duplicates. This
    // is the exact shape `scrypt-lib.js`'s normalizeWocMerkleProof/verifyMerkleProof
    // already treat as the "other" WOC-native proof format (see that module — it's
    // the plan's own named entry point for this, docs/plans/product-improvement-
    // master-plan.md Фаза E3a). Documented honestly: this is WOC's own JSON shape,
    // NOT a literal BRC-74 BUMP binary/JSON encoder — real BRC-74 wire compliance
    // would need the spec fetched to verify byte-for-byte, and this session's
    // sandbox has network access to spec/doc sites blocked (same allowlist
    // constraint hit in Фаза D/E2). core.js can't `require` scrypt-lib.js (separate
    // bundle, no shared module system between them), so the same merkle math is
    // re-derived here rather than imported — mirrors the "parity discipline"
    // pattern already used for wf-ctx-schema between infra/lib and mindmap.js.
    async function _merkleRootFromPosBitmask(txidBE, merkleHashesBE, posBitmask) {
      let cur = _spvReverseHex(txidBE);
      const bits = BigInt(posBitmask || 0);
      const list = merkleHashesBE || [];
      for (let i = 0; i < list.length; i++) {
        const sib = _spvReverseHex(list[i]);
        const left = ((bits >> BigInt(i)) & 1n) === 1n;
        cur = await _sha256dHex(left ? (sib + cur) : (cur + sib));
      }
      return _spvReverseHex(cur);
    }
    // Фаза E3a — REAL BRC-74 BUMP (BSV Unified Merkle Path) JSON conformance,
    // now that network access exists to fetch and verify against the actual
    // spec (github.com/bitcoin-sv/BRCs, transactions/0074.md — the prior
    // session's `_merkleRootFromPosBitmask` above was honestly labeled as
    // WOC's OWN JSON shape, not literal BRC-74). This is a direct, literal
    // port of the spec's OWN reference `calculateMerkleRootFromBUMP`/`hash`
    // helpers (not a reuse of this file's other _sha256dHex/_spvReverseHex
    // idiom, which reverses ONCE up front and stays in one byte order
    // between hash calls — the spec's `hash()` reverses INSIDE every call,
    // and those are not interchangeable for a multi-byte concatenation:
    // reversing a whole 64-byte buffer flips which 32-byte half comes first,
    // not just each half's internal order). Verified byte-for-byte against
    // the spec's own worked JSON example (blockHeight 813706, 3 leaf txids,
    // all reproduce the spec's documented root) before being wired in here —
    // see infra/lib/test-spv.mjs's fixture, mirrored from the same spec text.
    async function _bumpHash(hexStr) {
      const rev = _hexToBytes(hexStr).slice().reverse();
      const h1 = await crypto.subtle.digest('SHA-256', rev);
      const h2 = await crypto.subtle.digest('SHA-256', new Uint8Array(h1));
      return _bytesToHex(new Uint8Array(h2).slice().reverse());
    }
    async function _merkleRootFromBump(txidBE, bump) {
      const path = Array.isArray(bump?.path) ? bump.path : [];
      if (!path.length) throw new Error('BUMP: empty path');
      const level0 = path[0] || [];
      const leaf0 = level0.find(l => String(l.hash || '').toLowerCase() === String(txidBE).toLowerCase());
      if (!leaf0) throw new Error('BUMP: txid not found at path[0]');
      const index = leaf0.offset;
      let workingHash = txidBE;
      for (let height = 0; height < path.length; height++) {
        const leaves = path[height] || [];
        const offset = (index >> height) ^ 1;
        const leaf = leaves.find(l => l.offset === offset);
        if (!leaf) throw new Error(`BUMP: no leaf at height ${height} offset ${offset}`);
        if (leaf.duplicate) workingHash = await _bumpHash(workingHash + workingHash);
        else if (offset % 2) workingHash = await _bumpHash(leaf.hash + workingHash);
        else workingHash = await _bumpHash(workingHash + leaf.hash);
      }
      return workingHash;
    }
    // Work floor: a header's own `bits` field sets its target, so a forger can mint a
    // low-difficulty header that passes a naive PoW check. Require the block hash to
    // carry ≥60 leading zero bits (~2^60 hashes to forge). Real BSV mainnet blocks sit
    // at ~67+ zero bits, so this never rejects honest data yet makes casual forgery
    // computationally infeasible. One layer of several (see cross-check below).
    const _SPV_MIN_ZERO_BITS = 60;
    function _leadingZeroBits(hashBE) {
      let bits = 0;
      for (const ch of String(hashBE)) {
        const v = parseInt(ch, 16);
        if (v === 0) { bits += 4; continue; }
        bits += Math.clz32(v) - 28; // leading zeros within the nibble
        break;
      }
      return bits;
    }

    // ── Three services instead of one (2026-12-25) ──────────────────────────
    // The path of a transaction to its block used to come from WhatsOnChain
    // alone, the header of that block from Bitails alone, and the second opinion
    // on the header from WhatsOnChain again. WhatsOnChain answers 429 when a
    // page asks for much at once, Bitails keeps no old blocks, and a contract
    // that has to prove its last block (OGTOM, Starling) stops as soon as either
    // is silent: that is how the first Starling meeting stopped on mainnet.
    // Now any of three may answer each question: Bitails and JungleBus
    // (GorillaPool) straight from the browser, WhatsOnChain through the node
    // layer. Nobody is taken at his word: a header has to hash to the block it
    // was asked for, a path has to end in such a header, and verifyBlockHeader
    // still wants two different organisations to know the block.
    const _SPV_JUNGLEBUS = 'https://junglebus.gorillapool.io/v1/';
    const _SPV_NEXT_MS = 1200;   // how long the ones before may think until the next service is asked as well
    const _spvJson = async (who, url) => {
      const r = await fetch(url, { signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(8000) : undefined })
        .catch((e) => { throw new Error(who + ': ' + (e?.message || e)); });
      if (!r.ok) throw Object.assign(new Error(who + ' ' + r.status), { status: r.status });
      return r.json();
    };
    // Bitails serves CORS `*`, so the answer does not pass through our own proxy
    // (the party we are trying not to trust); that one only helps when the
    // direct way is closed, not when Bitails says that it has no such thing.
    const _spvBitails = (path) => _spvJson('bitails', _SPV_BITAILS + path).catch((e) => {
      if (!_spvInBrowser || e.status === 404) throw e;
      return _spvJson('bitails', '/api/fetch?url=' + encodeURIComponent(_SPV_BITAILS + path));
    });
    const _spvJungleBusHeader = (hashOrHeight) => _spvJson('junglebus', _SPV_JUNGLEBUS + 'block_header/get/' + hashOrHeight);

    // The first good answer. `now` are asked at once; each of `later` only when
    // everybody before it has failed or is slow, so WhatsOnChain, which counts
    // requests, stands last and is usually not asked at all.
    const _spvFirst = async (now, later = []) => {
      const running = now.map(ask => ask());
      later.forEach((ask, i) => {
        const before = running.slice();
        running.push(new Promise((resolve, reject) => {
          let started = false;
          const start = () => { clearTimeout(timer); if (!started) { started = true; ask().then(resolve, reject); } };
          const timer = setTimeout(start, _SPV_NEXT_MS * (i + 1));
          Promise.any(before).then(() => { started = true; clearTimeout(timer); }, start);
        }));
      });
      try { return await Promise.any(running); }
      catch (e) { throw new Error((e.errors || [e]).map(x => x.message).join('; ')); }
    };

    // The 80 bytes of a header out of the JSON WhatsOnChain and JungleBus give
    // (JungleBus leaves out the previous hash: it is the header one block lower).
    const _spvLe32 = n => _spvReverseHex((Number(n) >>> 0).toString(16).padStart(8, '0'));
    const _spvRawHeader = (j, prevHash) => _spvLe32(j.version) + _spvReverseHex(prevHash) + _spvReverseHex(j.merkleroot)
      + _spvLe32(j.time) + _spvReverseHex(j.bits) + _spvLe32(j.nonce);
    const _spvHeaderFrom = {
      async bitails(hash) { const j = await _spvBitails('/block/' + hash + '/header'); return { raw: j?.header || j?.result?.header }; },
      async junglebus(hash) { const j = await _spvJungleBusHeader(hash); return { raw: _spvRawHeader(j, (await _spvJungleBusHeader(j.height - 1)).hash), height: j.height }; },
      async woc(hash) {
        const j = await bc.v2data.wocGet('/block/' + hash + '/header');
        if (!j) throw new Error('woc does not know this block');
        return { raw: _spvRawHeader(j, j.previousblockhash), height: j.height };
      },
    };
    // A header is its own certificate: it is right exactly when it hashes to the
    // block it was asked for, no matter who sent it.
    async function _spvCertified(who, hash) {
      const h = await _spvHeaderFrom[who](hash), raw = String(h.raw || '').toLowerCase();
      if (!/^[0-9a-f]{160}$/.test(raw) || _spvReverseHex(await _sha256dHex(raw)) !== hash) throw new Error(who + ' gave another header');
      return { raw, from: who, height: Number(h.height) || 0 };
    }
    const _spvHeaders = new Map();   // block hash → promise of { raw, from, height }; a header never changes, so it is asked for once
    function _spvHeader(hash) {
      if (!/^[0-9a-f]{64}$/.test(hash)) return Promise.reject(new Error('not a block hash'));
      if (!_spvHeaders.has(hash)) {
        const p = _spvFirst([() => _spvCertified('bitails', hash)], [() => _spvCertified('junglebus', hash), () => _spvCertified('woc', hash)]);
        _spvHeaders.set(hash, p);
        p.catch(() => _spvHeaders.delete(hash));
        if (_spvHeaders.size > 500) _spvHeaders.delete(_spvHeaders.keys().next().value);
      }
      return _spvHeaders.get(hash);
    }
    // What an organisation says about a block whose header we already hold.
    const _spvViewFrom = {
      async bitails(hash) { const p = await bc.spv.verifyHeaderPow((await _spvCertified('bitails', hash)).raw); return { merkleRoot: p.merkleRoot, bits: p.bits, height: 0 }; },
      async junglebus(hash) { const j = await _spvJungleBusHeader(hash); return { merkleRoot: String(j.merkleroot || '').toLowerCase(), bits: String(j.bits || '').toLowerCase(), height: Number(j.height) || 0 }; },
      async woc(hash) { const v = await bc.spv.fetchWocHeader(hash); if (!v) throw new Error('woc header unavailable'); return v; },
    };

    // ── the path from a transaction to its block ──
    // JungleBus gives a BUMP; the callers want what WhatsOnChain and Bitails
    // give (TSC): our place in the block and one neighbour per level.
    async function _spvProofFromJungleBus(txid) {
      const b = await _spvJson('junglebus', _SPV_JUNGLEBUS + 'transaction/proof/' + txid), levels = Array.isArray(b?.path) ? b.path : [];
      const me = (levels[0] || []).find(l => String(l.hash || '').toLowerCase() === txid);
      if (!me) throw new Error('junglebus has no proof');
      const alone = levels.length === 1 && levels[0].length === 1;   // the only transaction of its block: nothing to climb
      const nodes = alone ? [] : levels.map((level, i) => {
        const at = Math.floor(me.offset / 2 ** i) ^ 1, l = level.find(x => x.offset === at);
        if (!l) throw new Error('junglebus left a gap in the path');
        return l.duplicate ? '*' : String(l.hash).toLowerCase();
      });
      const height = Number(b.blockHeight);
      return { index: me.offset, txOrId: txid, target: (await _spvJungleBusHeader(height)).hash, nodes, height };
    }
    async function _spvProofFromBitails(txid) {
      const p = await _spvJson('bitails', _SPV_BITAILS + '/tx/' + txid + '/proof/tsc'), t = Array.isArray(p) ? p[0] : p;
      if (!t || !Array.isArray(t.nodes)) throw new Error('bitails has no proof');
      return t;
    }
    // The node layer: TSC first (the primary supported format), then the legacy
    // /proof shape, then Фаза E3a's pos-bitmask shape (/tx/<txid>/merkleproof —
    // see _merkleRootFromPosBitmask above for why this counts as "the other WOC
    // format" per the plan), or a real BRC-74 BUMP JSON shape at the same URL
    // (some indexers serve BUMP there; verified live 2026-07-14 that
    // WhatsOnChain's OWN /merkleproof currently returns empty, so the last two
    // are readiness for a node provider that DOES serve them, not a claim that
    // WOC does today).
    async function _spvProofFromNode(txid) {
      let data = await bc.v2data.wocGet('/tx/' + txid + '/proof/tsc').catch(() => null);
      if (!data) data = await bc.v2data.wocGet('/tx/' + txid + '/proof').catch(() => null);
      if (!data) data = await bc.v2data.wocGet('/tx/' + txid + '/merkleproof').catch(() => null);
      const proof = Array.isArray(data) ? data[0] : data;
      if (!proof) throw new Error('the node layer has no proof');
      return proof;
    }
    const _spvIsBump = proof => !Array.isArray(proof.nodes) && !Array.isArray(proof.merkle) && Array.isArray(proof.path) && proof.blockHeight !== undefined;
    // The merkle root a proof leads to, whatever its shape.
    async function _spvRootOf(txid, proof) {
      const root = (Array.isArray(proof.nodes) && proof.index !== undefined) ? await _merkleRootFromTsc(txid, proof.index, proof.nodes)
        : (Array.isArray(proof.merkle) && proof.pos !== undefined) ? await _merkleRootFromPosBitmask(txid, proof.merkle, proof.pos)
        : _spvIsBump(proof) ? await _merkleRootFromBump(txid, proof)
        : await _merkleRootFromLegacy(txid, proof.branches || []);
      return root.toLowerCase();
    }
    // The block it names: a BUMP names a height, the others a hash.
    const _spvBlockOf = async (proof) => String(proof.target || proof.blockHash || proof.blockhash || '').toLowerCase()
      || (_spvIsBump(proof) ? bc.spv.fetchBlockHashAtHeight(proof.blockHeight) : '');

    bc.spv = {
      // The raw 80-byte header of the block `hash`: from Bitails, or from
      // JungleBus or WhatsOnChain when Bitails is silent or slow. It always
      // hashes to `hash`; the work behind it is the caller's to check.
      async fetchIndependentHeader(hash) {
        return (await _spvHeader(String(hash || '').toLowerCase())).raw;
      },

      // Фаза E3a — BUMP proofs are keyed by blockHeight, not blockHash (one of
      // the format's own named improvements — "lookup extremely fast"), but
      // verifyBlockHeader below needs a hash to fetch+verify an independent
      // header against. Resolves height→hash from the same three services as
      // the header itself (verified live: bitails.io/block/height/<N>,
      // JungleBus block_header/get/<N> and WOC /block/height/<N> all return
      // {hash,...}), so a BUMP proof's block identity is established from the
      // SAME trust sources as every other proof shape, not a new one. This also
      // closes the previously-documented "auto-walk from height" gap
      // headerStore's own comment flagged as blocked on verifying the exact
      // endpoint shape — that network access exists now.
      async fetchBlockHashAtHeight(height) {
        const n = Number(height), named = (who, j) => {
          const hash = String(j?.hash || '').toLowerCase();
          if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(who + ' names no block at height ' + n);
          return hash;
        };
        return _spvFirst([async () => named('bitails', await _spvBitails('/block/height/' + n))],
          [async () => named('junglebus', await _spvJungleBusHeader(n)), async () => named('woc', await bc.v2data.wocGet('/block/height/' + n))]);
      },
      // When the block at this height was made, in seconds. Asked where a rule depends on it (is a name's time over?), so nobody's guess will do.
      async blockTime(height) {
        const n = Number(height), good = (who, j) => { const t = Number(j?.time); if (!(t > 1.2e9) || Number(j.height) !== n) throw new Error(who + ' gives no time of block ' + n); return t; };
        return _spvFirst([async () => good('junglebus', await _spvJungleBusHeader(n))], [async () => good('woc', await bc.v2data.wocGet('/block/height/' + n))]);
      },
      // The block a transaction is in, 0 = in none yet. Throws when nobody could say.
      async txHeight(txid) {
        const id = String(txid || '').toLowerCase(), good = (who, j, h) => { if (String(j?.id || j?.txid || '').toLowerCase() !== id) throw new Error(who + ' does not know ' + id); return Number(h) > 0 ? Number(h) : 0; };
        return _spvFirst([async () => { const j = await _spvJson('junglebus', _SPV_JUNGLEBUS + 'transaction/get/' + id); return good('junglebus', j, j.block_height); }],
          [async () => { const j = await bc.v2data.wocGet('/tx/' + id, { fresh: true }); return good('woc', j, j.blockheight); }]);
      },
      // The other way round: BEEF names a block by its height. 0 = nobody told.
      async blockHeight(hash) {
        const id = String(hash || '').toLowerCase(), known = await _spvHeaders.get(id)?.catch(() => null);
        if (known?.height) return known.height;
        const from = who => async () => { const h = (await _spvViewFrom[who](id)).height; if (!(h > 0)) throw new Error(who + ' gives no height'); return h; };
        return _spvFirst([from('junglebus')], [from('woc')]).catch(() => 0);
      },

      // WhatsOnChain's view of a header, through the node layer: one of the voices in
      // verifyBlockHeader's second opinion.
      async fetchWocHeader(hash) {
        const j = await bc.v2data.wocGet('/block/' + hash + '/header').catch(() => null);
        if (!j || !j.hash) return null;
        return {
          hash: String(j.hash).toLowerCase(),
          merkleRoot: String(j.merkleroot || '').toLowerCase(),
          bits: String(j.bits || '').toLowerCase(),
          height: Number(j.height) || 0,
        };
      },

      // header: 80-byte raw hex (LE on-wire format)
      async verifyHeaderPow(rawHeaderHex) {
        const internalHash = await _sha256dHex(rawHeaderHex); // sha256d, internal LE byte order
        const blockHash = _spvReverseHex(internalHash);       // display BE (leading zeros)
        const bitsHex = _spvReverseHex(rawHeaderHex.slice(144, 152));
        const targetHex = _bitsToTargetHex(bitsHex);
        const powOk = BigInt('0x' + blockHash) <= BigInt('0x' + targetHex);
        const workBits = _leadingZeroBits(blockHash);
        const workFloorOk = workBits >= _SPV_MIN_ZERO_BITS;
        const merkleRoot = _spvReverseHex(rawHeaderHex.slice(72, 136)); // display BE
        // Фаза E3c: prevBlockHash (display BE) — additive field, needed by
        // headerStore's chain-continuity linking. Bytes 4..36 of the 80-byte
        // header (after the 4-byte version field).
        const prevBlockHash = _spvReverseHex(rawHeaderHex.slice(8, 72));
        return { blockHash, merkleRoot, bits: bitsHex, target: targetHex, powOk, workBits, workFloorOk, prevBlockHash };
      },

      // Trust-minimised header check for `hash`:
      //   1. raw header from one of the three services → local PoW recompute
      //   2. work floor (≥60 leading zero bits) — kills self-mined low-difficulty headers
      //   3. cross-check merkleRoot+bits against another of the three: forging takes two
      //      organisations, and one of them may be silent
      // `expectedMerkleRoot` (display BE hex) is the merkleRoot from the merkle proof.
      async verifyBlockHeader({ hash, expectedMerkleRoot } = {}) {
        const cleanHash = String(hash||'').toLowerCase().replace(/[^0-9a-f]/g,'');
        if (cleanHash.length !== 64) return { ok: false, error: 'invalid hash' };
        let rawHex;
        try { rawHex = await bc.spv.fetchIndependentHeader(cleanHash); }
        catch (e) { return { ok: false, error: 'block header: ' + e.message }; }
        const pow = await bc.spv.verifyHeaderPow(rawHex);
        const hashMatch = pow.blockHash === cleanHash;
        const merkleRootMatch = expectedMerkleRoot
          ? pow.merkleRoot.toLowerCase() === String(expectedMerkleRoot).toLowerCase()
          : true;
        const got = (await _spvHeaders.get(cleanHash)?.catch(() => null)) || { from: 'bitails', height: 0 };
        const agrees = who => async () => {
          const v = await _spvViewFrom[who](cleanHash);
          if (v.merkleRoot !== pow.merkleRoot.toLowerCase() || v.bits !== pow.bits.toLowerCase()) throw new Error(who + ' shows another header');
          return { who, height: v.height };
        };
        const [a, b] = ['junglebus', 'bitails', 'woc'].filter(who => who !== got.from);
        let second = null, crossError = null;
        try { second = await _spvFirst([agrees(a)], [agrees(b)]); } catch (e) { crossError = e.message; }
        const crossOk = !!second;
        return {
          ok: hashMatch && pow.powOk && pow.workFloorOk && merkleRootMatch && crossOk,
          source: got.from + (second ? '+' + second.who : ''), hashMatch, powOk: pow.powOk,
          workBits: pow.workBits, workFloorOk: pow.workFloorOk,
          merkleRootMatch, crossOk, crossError,
          blockHash: pow.blockHash, merkleRoot: pow.merkleRoot, height: second?.height || got.height || null,
          prevBlockHash: pow.prevBlockHash,
        };
      },

      // ── Фаза E3c: header-continuity store ────────────────────────────────
      // A single independently-verified header (verifyBlockHeader above) proves
      // ONE block's PoW/work-floor/cross-check passes, but not that blocks
      // CHAIN — two compromised services together could serve one consistent fake
      // header forever without ever being asked to link it to a neighbor.
      // headerStore lets a caller hand it a run of CONSECUTIVE block hashes
      // (oldest→newest, e.g. from a confirmed tx's block walking forward) and
      // verifies each one independently AND that each header's prevBlockHash
      // equals the previous hash in the list — forging block K now also
      // requires re-forging every block after it in the same run. Persisted
      // (capped at ~2016 headers, ≈2 weeks of mainnet blocks) so repeat callers
      // don't re-verify a run they've already anchored.
      //
      // Deliberately NOT implemented here: auto-walking the chain from a single
      // known tip by height (would need a reliable "block hash at height N" WOC/
      // bitails endpoint whose exact current shape this session can't verify —
      // network access to fetch API docs is blocked, same constraint as Фаза D/
      // E2/E3a). Callers that already have a hash sequence (e.g. from an
      // existing block-list fetch) can use this today; auto-walk is future work.
      headerStore: {
        _KEY: 'bc_v3_spv_header_store',
        _MAX: 2016,
        _load() {
          try { const v = JSON.parse(localStorage.getItem(bc.spv.headerStore._KEY) || '[]'); return Array.isArray(v) ? v : []; }
          catch { return []; }
        },
        _save(list) {
          try { localStorage.setItem(bc.spv.headerStore._KEY, JSON.stringify(list.slice(-bc.spv.headerStore._MAX))); } catch {}
        },
        list() { return bc.spv.headerStore._load(); },
        clear() { try { localStorage.removeItem(bc.spv.headerStore._KEY); } catch {} },
        // hashes: array of block hashes, OLDEST first. Verifies each header
        // independently, then checks hashes[i].prevBlockHash === hashes[i-1]
        // for every i>0. On full success, persists the run (merged with
        // whatever was already stored, deduped by hash, capped/trimmed to the
        // newest _MAX entries) and returns {ok:true, headers:[...]}. On the
        // first failure (bad header OR a broken link), stops immediately and
        // returns {ok:false, brokenAt:<index>, error}; nothing partial is
        // persisted, so a caller can't be left trusting a half-verified run.
        async verifyChain(hashes) {
          const list = Array.isArray(hashes) ? hashes.map(h => String(h || '').toLowerCase().replace(/[^0-9a-f]/g, '')) : [];
          if (list.length === 0) return { ok: false, error: 'empty hash list' };
          const verified = [];
          for (let i = 0; i < list.length; i++) {
            const res = await bc.spv.verifyBlockHeader({ hash: list[i] });
            if (!res.ok) return { ok: false, brokenAt: i, error: res.error || 'header verification failed at index ' + i };
            if (i > 0 && res.prevBlockHash !== list[i - 1]) {
              return { ok: false, brokenAt: i, error: 'chain broken: block ' + i + "'s prevBlockHash does not match block " + (i - 1) };
            }
            verified.push({ hash: res.blockHash, prevBlockHash: res.prevBlockHash, height: res.height || null, ts: Date.now() });
          }
          const existing = bc.spv.headerStore._load();
          const byHash = new Map(existing.map(h => [h.hash, h]));
          for (const h of verified) byHash.set(h.hash, h);
          const merged = Array.from(byHash.values()).sort((a, b) => (a.height || 0) - (b.height || 0));
          bc.spv.headerStore._save(merged);
          return { ok: true, headers: verified };
        },
      },

      // The merkle proof of a confirmed tx, or null: the first of three services
      // whose path really ends in the block it names (TSC shape: { index, nodes,
      // target }, from the node layer possibly one of its other shapes). When a
      // path is there but nobody gives the header to hold it against, it is
      // returned unchecked: the callers check it themselves, as they always did.
      async fetchMerkleProof(txid) {
        const id = String(txid || '').toLowerCase();
        let unchecked = null;
        const good = ask => async () => {
          const proof = await ask(id), root = await _spvRootOf(id, proof);
          let raw;
          try { raw = await bc.spv.fetchIndependentHeader(await _spvBlockOf(proof)); }
          catch (e) { unchecked = unchecked || proof; throw e; }
          if ((await bc.spv.verifyHeaderPow(raw)).merkleRoot !== root) throw new Error('the path does not end in its block');
          return proof;
        };
        return _spvFirst([good(_spvProofFromJungleBus), good(_spvProofFromBitails)], [good(_spvProofFromNode)]).catch(() => unchecked);
      },
      // Trust-minimised tx verification: merkle branch → root, root must equal the
      // merkleRoot of an INDEPENDENTLY verified header (PoW recompute + work floor +
      // two organisations that know the block). The proof source is therefore untrusted.
      async verifyTx(txid) {
        const clean = String(txid || '').toLowerCase().replace(/[^0-9a-f]/g, '');
        if (clean.length !== 64) return { ok: false, error: 'invalid txid' };
        let proof;
        try { proof = await bc.spv.fetchMerkleProof(clean); } catch (e) { return { ok: false, error: 'proof: ' + e.message }; }
        if (!proof) return { ok: false, error: 'no merkle proof (unconfirmed?)' };
        if (!_spvIsBump(proof) && (proof.targetType || 'hash') !== 'hash' && !proof.blockHash && !proof.blockhash) {
          return { ok: false, error: 'unsupported proof targetType: ' + proof.targetType };
        }
        let computed, blockHash;
        try { computed = await _spvRootOf(clean, proof); } catch (e) { return { ok: false, error: 'merkle: ' + e.message }; }
        try { blockHash = await _spvBlockOf(proof); } catch (e) { return { ok: false, error: 'BUMP height→hash: ' + e.message }; }
        if (!computed || !blockHash) return { ok: false, error: 'malformed proof' };
        // The computed root is only trusted if it matches a header that independently
        // passes PoW + floor + cross-check → merkleRootMatch below IS the branch check.
        const hdr = await bc.spv.verifyBlockHeader({ hash: blockHash, expectedMerkleRoot: computed });
        return {
          ok: hdr.ok, txid: clean, blockHash: hdr.blockHash || blockHash, merkleRoot: computed,
          branchOk: !!hdr.merkleRootMatch, headerOk: hdr.ok, powOk: hdr.powOk,
          workBits: hdr.workBits, crossOk: hdr.crossOk, height: hdr.height,
          error: hdr.ok ? null : (hdr.error || (!hdr.merkleRootMatch ? 'merkle root ≠ verified header' : 'header check failed' + (hdr.crossError ? ': ' + hdr.crossError : ''))),
        };
      },
      // Exposed for bc.txEnvelope's verifyAncestry (H5.2, product-gaps-round2-
      // plan.md) — same BUMP merkle-root math verifyTx already uses above,
      // just callable directly against a LOCALLY-supplied BUMP (a BEEF push's
      // embedded proof) instead of one freshly fetched from a merkle-proof
      // endpoint. `_merkleRootFromBump` is block-scoped to this IIFE, so this
      // is the one legitimate reuse path — not a second re-derivation
      // (unlike the deliberate cross-environment browser/Node copies
      // elsewhere, this is the SAME environment, so exposing beats
      // duplicating).
      merkleRootFromBump: _merkleRootFromBump,
    };
  }

// H5.2 (product-gaps-round2-plan.md) — receiving side of the 0-conf TX
// envelope (H5.1's bc.ws.pushTx/TX_PUSH). Browser counterpart of
// infra/lib/tx-envelope.mjs — independently re-derived against THIS
// environment's tx lib (@bsv/sdk via bc.util.sdk) rather than re-exported,
// same parity discipline as bc.spv/spv.mjs. Stronger than the Node side on
// one point, documented honestly: @bsv/sdk's Transaction.fromHexBEEF/.verify
// do FULL BRC-62 SPV closure (recursive ancestor walk + real script/fee
// verification via its Spend engine), not just header checks on the
// BUMP-carrying ancestors — legacy `bsv` 1.5.5 (Node) has no native BEEF
// support, which is why infra/lib/tx-envelope.mjs hand-rolls the narrower
// "at least one proven ancestor, no DAG-closure/script check" version.
if (!bc.txEnvelope) {
    const _TXENV_MAX_CHARS = 32 * 1024;   // mirrors the relay's TX_PUSH_MAX_CHARS

    // Byte-level, NOT toASM()-text-based (unlike bc.v2data._decodeOpReturn,
    // which can afford to scan for the literal 'OP_RETURN' token because it
    // reads WOC's own JSON asm field). @bsv/sdk's disassembler only renders
    // that token when a script was built via Script.fromASM(); a script
    // parsed from raw hex/BEEF (i.e. every real-world tx bc.txEnvelope
    // handles) folds everything after the opcode into that chunk's raw
    // `data` with no 'OP_RETURN' text anywhere in toASM()'s output — so this
    // walks the actual bytes instead of trusting the disassembly string.
    function _txEnvDecodeOpReturn(script) {
      try {
        const hex = script.toHex ? script.toHex() : '';
        const bytes = hex.match(/../g) || [];
        // G5 (2026-10-01 F2 review): only a DATA-CARRIER output (`6a…` / `006a…`) holds a record. The old "first 0x6a
        // byte anywhere" read a 0x6a inside a P2PKH hash (~7% of addresses) or an F2 contract's code‖6a‖state as a
        // phantom record — the run-workflow-tests flake of 2026-08-05.
        const b0 = (bytes[0] || '').toLowerCase(), b1 = (bytes[1] || '').toLowerCase();
        const opIdx = b0 === '6a' ? 0 : (b0 === '00' && b1 === '6a') ? 1 : -1;
        if (opIdx === -1) return null;
        let i = opIdx + 1;
        const dataBytes = [];
        while (i < bytes.length) {
          const op = parseInt(bytes[i], 16); i++;
          let len;
          if (op <= 0x4b) { len = op; }
          else if (op === 0x4c && i < bytes.length) { len = parseInt(bytes[i], 16); i += 1; }
          else if (op === 0x4d && i + 1 < bytes.length) { len = parseInt(bytes[i + 1] + bytes[i], 16); i += 2; }
          else if (op === 0x4e && i + 3 < bytes.length) { len = parseInt(bytes[i + 3] + bytes[i + 2] + bytes[i + 1] + bytes[i], 16); i += 4; }
          else break; // not a pushdata opcode — nothing more to extract
          for (let k = 0; k < len && i < bytes.length; k++, i++) dataBytes.push(bytes[i]);
        }
        if (!dataBytes.length) return null;
        const rawHex = dataBytes.join('');
        try { return decodeURIComponent(escape(rawHex.match(/.{1,2}/g).map(b => String.fromCharCode(parseInt(b, 16))).join(''))); }
        catch { return rawHex.match(/.{1,2}/g).map(b => String.fromCharCode(parseInt(b, 16))).join(''); }
      } catch { return null; }
    }
    function _txEnvAddressFromScript(SDK, script) {
      try {
        const parts = (script.toASM() || '').split(' ');
        if (parts[0] !== 'OP_DUP' || parts[1] !== 'OP_HASH160' || !/^[0-9a-f]{40}$/i.test(parts[2] || '')) return null;
        return SDK.Utils.toBase58Check(SDK.Utils.toArray(parts[2], 'hex'), [0]);
      } catch { return null; }
    }
    // Standard P2PKH unlockingScript is `<sig> <pubkey>` — the funding
    // address is derivable straight from the pushed pubkey, no extra
    // network round-trip to fetch the previous output.
    function _txEnvSenderAddr(SDK, input) {
      try {
        const parts = (input.unlockingScript?.toASM?.() || '').split(' ').filter(Boolean);
        const pubkeyHex = parts[parts.length - 1] || '';
        if (!/^(02|03)[0-9a-f]{64}$/i.test(pubkeyHex) && !/^04[0-9a-f]{128}$/i.test(pubkeyHex)) return null;
        return SDK.PublicKey.fromString(pubkeyHex).toAddress();
      } catch { return null; }
    }
    function _parseBarePushHex(hex) {
      if (!hex || hex.length % 2 !== 0) return null;
      const len = hex.length / 2;
      const byteAt = (pos) => parseInt(hex.substr(pos * 2, 2), 16);
      const out = [];
      let i = 0;
      while (i < len) {
        const op = byteAt(i);
        let dataLen, headerLen;
        if (op >= 1 && op <= 75) { dataLen = op; headerLen = 1; }
        else if (op === 76) { dataLen = byteAt(i + 1); headerLen = 2; }
        else if (op === 77) { dataLen = byteAt(i + 1) | (byteAt(i + 2) << 8); headerLen = 3; }
        else if (op === 78) { dataLen = byteAt(i + 1) | (byteAt(i + 2) << 8) | (byteAt(i + 3) << 16) | (byteAt(i + 4) << 24); headerLen = 5; }
        else return null;
        const start = i + headerLen, end = start + dataLen;
        if (end > len) return null;
        out.push(hex.slice(start * 2, end * 2));
        i = end;
      }
      return out;
    }

    const _spentScripts = new Map();   // outpoint → locking script; immutable
    bc.txEnvelope = {
      pushes: _parseBarePushHex,   // hex of a script that only pushes data → its pieces, or null
      senderAddr(tx) {
        try {
          const SDK = bc.util?.sdk || window.bsv;
          const input = tx?.inputs?.[0];
          if (input) return _txEnvSenderAddr(SDK, input)?.toString?.() || null;
          const pushes = _parseBarePushHex(tx?.vin?.[0]?.scriptSig?.hex || '');
          if (!pushes || pushes.length !== 2) return null;
          const sigHex = pushes[0], pubHex = pushes[1];
          if (!/^30[0-9a-fA-F]{2}[0-9a-fA-F]{60,300}$/.test(sigHex)) return null;
          if (!/^[0-9a-fA-F]{66}$/.test(pubHex) && !/^[0-9a-fA-F]{130}$/.test(pubHex)) return null;
          return SDK?.PublicKey?.fromString?.(pubHex)?.toAddress?.()?.toString?.() || null;
        } catch { return null; }
      },
      // Who signed this tx — proven (2026-12-23, mirror of infra/lib/tx-sender.mjs). senderAddr() only reads a public key off input 0, and an
      // input that spends an anyone-can-spend coin may carry anybody's key. It proves the person only when the spent coin was locked to that
      // key's own address: then the network has checked the signature. Accepts a WOC-JSON tx or raw hex. Throws when the coin cannot be read.
      async provenSender(txOrHex, parents) {
        const SDK = bc.util?.sdk;
        let tx = txOrHex, prevTxid, vout;
        if (typeof txOrHex === 'string') { tx = SDK.Transaction.fromHex(txOrHex); const i = tx.inputs?.[0]; prevTxid = i?.sourceTXID; vout = i?.sourceOutputIndex; }
        else { prevTxid = tx?.vin?.[0]?.txid; vout = tx?.vin?.[0]?.vout; }
        const addr = bc.txEnvelope.senderAddr(tx);
        if (!addr) return null;
        const key = `${prevTxid}:${vout}`;
        if (!_spentScripts.has(key)) {
          let hex = null;
          if (/^[0-9a-f]{64}$/i.test(String(prevTxid || ''))) {
            hex = parents?.[prevTxid] || await bc.v2data.fetchTxHex(prevTxid).catch(() => null) || (await bc.v2data.fetchBulkHex([prevTxid]).catch(() => null))?.[prevTxid];
          }
          if (!hex) throw new Error('the coin this record spends could not be read');
          const prev = SDK.Transaction.fromHex(hex);
          if (prev.id('hex') !== String(prevTxid).toLowerCase()) throw new Error('a provider returned other bytes for the coin this record spends');
          if (_spentScripts.size > 2000) _spentScripts.clear();
          _spentScripts.set(key, prev.outputs[vout]?.lockingScript?.toHex?.() || '');
        }
        return _spentScripts.get(key) === new SDK.P2PKH().lock(addr).toHex() ? addr : null;
      },
      // parse({rawtx?, beef?}) → {ok, txid, records[], outputs[], senderAddr,
      // provisional, _tx?}. `provisional` is false only when the BEEF's own
      // target tx already carries a merkle path (i.e. it's confirmed) — the
      // common 0-conf case is provisional:true even for a verified-ancestry
      // BEEF push, since the whole point is pushing before confirmation.
      async parse({ rawtx, beef } = {}) {
        const SDK = bc.util?.sdk;
        if (!SDK) return { ok: false, error: 'BSV SDK not available (need liquid_fast context)' };
        if (!rawtx && !beef) return { ok: false, error: 'no rawtx/beef' };
        const size = (rawtx ? rawtx.length : 0) + (beef ? beef.length : 0);
        if (size > _TXENV_MAX_CHARS) return { ok: false, error: 'payload exceeds TX_ENVELOPE_MAX_CHARS' };
        let tx, provisional = true;
        try {
          if (beef) {
            tx = SDK.Transaction.fromHexBEEF(beef);
            provisional = !(tx.merklePath && typeof tx.merklePath === 'object');
          } else {
            tx = SDK.Transaction.fromHex(rawtx);
          }
        } catch (e) { return { ok: false, error: (beef ? 'beef: ' : 'rawtx: ') + e.message }; }
        // @bsv/sdk's Transaction.fromHex/fromHexBEEF don't throw on garbage
        // input — they silently hand back an empty Transaction (0 inputs, 0
        // outputs). Every real broadcast tx has ≥1 input, so this is the
        // cheap sanity check that turns "garbage in" into an honest error
        // instead of a hollow ok:true.
        if (!tx.inputs.length) return { ok: false, error: (beef ? 'beef' : 'rawtx') + ': not a valid transaction (no inputs)' };
        const records = [];
        const outputs = [];
        tx.outputs.forEach((out, vout) => {
          const record = _txEnvDecodeOpReturn(out.lockingScript);
          if (record != null) records.push({ vout, record });
          outputs.push({ vout, satoshis: out.satoshis, address: _txEnvAddressFromScript(SDK, out.lockingScript) });
        });
        const firstInput = tx.inputs[0] || null;
        const senderAddr = firstInput ? bc.txEnvelope.senderAddr({ inputs: [firstInput] }) : null;
        return { ok: true, txid: tx.id('hex'), records, outputs, senderAddr, provisional, _tx: beef ? tx : null };
      },

      // Full BRC-62 SPV closure via @bsv/sdk's own Transaction.verify(): walks
      // every ancestor recursively, stopping at any tx with a merkle path
      // that verifies against a REAL independently-checked header (the
      // chainTracker below delegates to bc.spv.fetchBlockHashAtHeight +
      // bc.spv.verifyBlockHeader — same trust-min contract as bc.spv.verifyTx,
      // never a bare boolean from one REST call), plus real unlocking-script
      // + fee/amount-conservation verification on every hop.
      async verifyAncestry(parsed) {
        if (!parsed?._tx) return { ok: false, verifiedAncestry: false, reason: 'no BEEF bundle (rawtx-only push carries no ancestor proof)' };
        const chainTracker = {
          async isValidRootForHeight(root, height) {
            try {
              const hash = await bc.spv.fetchBlockHashAtHeight(height);
              const res = await bc.spv.verifyBlockHeader({ hash, expectedMerkleRoot: root });
              return !!res.ok;
            } catch { return false; }
          },
          // Required by @bsv/sdk's ChainTracker interface — MerklePath.verify()
          // calls this only for a txid sitting at position 0 in its block (i.e.
          // an actual coinbase spend), to enforce the 100-block maturity rule.
          async currentHeight() {
            try { const info = await bc.v2data.wocGet('/chain/info'); return Number(info?.blocks) || 0; }
            catch { return 0; }
          },
        };
        try {
          const ok = await parsed._tx.verify(chainTracker);
          return { ok, verifiedAncestry: ok, reason: ok ? null : 'verify() returned false (bad script/fee/amount, or an unproven ancestor)' };
        } catch (e) {
          return { ok: false, verifiedAncestry: false, reason: e.message };
        }
      },

      // verify-rules by hint.kind (G5-5's "parse tx → txSenderAddr → match
      // expected actor/payer for the step") — structural/semantic only, the
      // fast-path admission rule a UI applies before treating a provisional
      // push as worth reacting to, not a substitute for chain-confirmed truth.
      verifyEnvelope(parsed, hint = {}) {
        if (!parsed?.ok) return { ok: false, reason: parsed?.error || 'unparsed envelope' };
        const kind = hint.kind;
        if (kind === 'wf_step' || kind === 'wf_assign') {
          if (hint.expectedActorAddr && parsed.senderAddr !== hint.expectedActorAddr) {
            return { ok: false, reason: `sender mismatch: expected ${hint.expectedActorAddr}, got ${parsed.senderAddr || 'null'}` };
          }
          if (hint.wfId && !parsed.records.some(r => r.record.includes(hint.wfId))) {
            return { ok: false, reason: `no record references wfId ${hint.wfId}` };
          }
          return { ok: true };
        }
        if (kind === 'payment') {
          if (!hint.toAddr) return { ok: false, reason: 'hint.toAddr required for payment verification' };
          const paidSats = parsed.outputs.filter(o => o.address === hint.toAddr).reduce((sum, o) => sum + o.satoshis, 0);
          const minSats = Number(hint.minSats) || 0;
          if (paidSats < minSats) return { ok: false, reason: `underpaid: ${paidSats} < ${minSats}`, paidSats };
          return { ok: true, paidSats };
        }
        if (kind === 'scrypt_deploy' || kind === 'scrypt_spend') {
          // Weak but real: the pushed tx must carry an SC|D or SC|C index
          // record at all — same "structural, not authoritative" bar as the
          // wf_step/wf_assign check above (this only gates a display
          // refresh, never anything that spends/writes).
          if (!parsed.records.some(r => r.record.startsWith('SC|'))) {
            return { ok: false, reason: 'no SC| index record in pushed tx' };
          }
          return { ok: true };
        }
        return { ok: true, unchecked: true };
      },
    };
  }

if (!bc.v2keys) {
    bc.v2keys = {
      async deriveChildKey(wif, suffix) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('SDK not available');
        const PrivateKey = SDK.PrivateKey;
        if (!PrivateKey) throw new Error('PrivateKey not in SDK');
        const enc = new TextEncoder().encode(wif + suffix);
        const hashBuf = await crypto.subtle.digest('SHA-256', enc);
        const hex = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2,'0')).join('');
        const pk = PrivateKey.fromString(hex, 'hex');
        return { wif: pk.toWif(), address: pk.toAddress().toString(), privHex: hex };
      },
      async deriveAgentKeys(parentWif, agId) {
        const op  = await bc.v2keys.deriveChildKey(parentWif, 'ag_op_' + agId);
        const inbox = await bc.v2keys.deriveChildKey(parentWif, 'ag_inbox_' + agId);
        return { agent_addr: op.address, inbox_addr: inbox.address, agent_wif: op.wif };
      },

      // ── Capability-split derivation (see brc100-integration-plan.md §4) ──────
      // The legacy deriveChildKey is sha256(wif+suffix) — WIF-only by construction.
      // These two functions split derivation by what the caller actually does, so
      // modules stop forking on wallet.mode:
      //   deriveAnchor  → discovery address only (write a 1-sat marker + scan that
      //                   address's history; the sat is never spent). 37 call sites.
      //   deriveSigner  → spendable derived key (needs the child private key to sign
      //                   a spend). 5 call sites (sub-wallet, host liveness, agent,
      //                   build-app lock, bookstore content key).
      // PR-1 wires the WIF path; brc100/yours land in PR-4.
      // Фаза E2 (product-improvement-master-plan.md, brc100-integration-plan.md
      // PR-4) — brc100 branch of deriveAnchor. getPublicKey({protocolID,keyID})
      // derives a REAL BRC-42-linked public key from the wallet (key material
      // never leaves it — same call shape connectBrc100 already uses for the
      // identity key, just with derivation params instead of identityKey:true)
      // → converted to a P2PKH address. Discovery-only contract: write a 1-sat
      // marker there / scan its history, never spend — safe to enable without
      // touching any spend path.
      async deriveAnchor(suffix) {
        const mode = bc.wallet?.mode || 'wif';
        if (mode === 'wif') {
          const wif = bc.wallet?.getWif?.();
          if (!wif) throw new Error('deriveAnchor: WIF not available');
          const k = await bc.v2keys.deriveChildKey(wif, suffix);
          return { address: k.address, mode };
        }
        if (mode === 'brc100') {
          const brc100 = bc.wallet?.signers?.brc100;
          if (!brc100?._client) throw new Error('deriveAnchor: BRC-100 signer unavailable');
          const SDK = bc.util?.sdk;
          if (!SDK?.PublicKey) throw new Error('deriveAnchor: BSV SDK unavailable to derive an address');
          const client = brc100._client();
          const { publicKey } = await client.getPublicKey({ protocolID: [0, '1bitclaw-anchor'], keyID: String(suffix) });
          if (!publicKey) throw new Error('deriveAnchor: BRC-100 getPublicKey returned no key');
          const addr = SDK.PublicKey.fromString(publicKey).toAddress().toString();
          return { address: addr, mode };
        }
        // yours: sign-to-derive is a symmetric-key technique (see deriveKeyYours-
        // style helpers elsewhere) — it has no meaning for an ADDRESS (no derived-
        // address concept in the Yours Wallet API this codebase integrates with).
        // Honest refusal rather than a fabricated address.
        throw new Error('deriveAnchor: Yours Wallet has no derived-address concept — mode=' + mode);
      },
      // Фаза E2 (product-improvement-master-plan.md) — real BRC-100
      // wallet-managed spend. The wallet does ALL the EC math (BRC-42 key
      // linkage) internally — this repo's job is only to call the right
      // WalletClient methods with the SAME protocolID/keyID deriveAnchor
      // already used to derive this address's pubkey, and to build the
      // sighash preimage the wallet is asked to sign over. Verified against
      // the actual installed @bsv/sdk source (node_modules/@bsv/sdk/src/
      // script/templates/P2PKH.ts's own `unlock()`): its `sign` computes
      // `TransactionSignature.format({...})` → a raw preimage, then
      // `privateKey.sign(sha256(preimage))` — and PrivateKey.sign() itself
      // sha256's its input again before ECDSA (node_modules/@bsv/sdk/src/
      // primitives/PrivateKey.ts) — so the actual ECDSA digest is
      // sha256(sha256(preimage)), Bitcoin's standard double-SHA256 sighash.
      // BRC-100's `createSignature({hashToDirectlySign})` signs a pre-hashed
      // value with NO further hashing (spec: "Sign a pre-hashed value") —
      // so handing it that same double-sha256 digest reproduces exactly the
      // WIF path's signing semantics, just performed by the wallet instead
      // of locally (the private key never leaves it). The returned DER
      // signature + a scope byte IS `TransactionSignature.toChecksigFormat()`
      // byte-for-byte (also verified against source) — no need to
      // reconstruct a Signature{r,s} object from the DER bytes.
      //
      // Returns a NEW `sign` capability (not `wif`/`privHex` — those can
      // never exist for brc100 by design) — additive to the existing
      // {address,canSign,mode,reason} contract, so the wif/yours branches
      // above are byte-for-byte unchanged. Nothing in this codebase calls
      // deriveSigner in brc100 mode yet (migrating the 5 existing spend call
      // sites onto this — sub-wallet/host-liveness/agent/build-app-lock/
      // bookstore-content-key — is the plan's OWN documented, deliberately
      // separate follow-up, unrelated to whether this primitive itself
      // works) — this ships a real, tested primitive for a future caller to
      // use, honestly labeled as unused today.
      async deriveSigner(suffix) {
        const mode = bc.wallet?.mode || 'wif';
        if (mode === 'wif') {
          const wif = bc.wallet?.getWif?.();
          if (!wif) throw new Error('deriveSigner: WIF not available');
          const k = await bc.v2keys.deriveChildKey(wif, suffix);
          return { address: k.address, wif: k.wif, privHex: k.privHex, canSign: true, mode };
        }
        if (mode === 'brc100') {
          const brc100 = bc.wallet?.signers?.brc100;
          const SDK = bc.util?.sdk;
          if (!brc100?._client || !SDK?.PublicKey || !SDK?.Hash || !SDK?.TransactionSignature || !SDK?.UnlockingScript) {
            let address = null;
            try { address = (await bc.v2keys.deriveAnchor(suffix)).address; } catch {}
            return { address, wif: null, canSign: false, mode, reason: 'BRC-100 signer or BSV SDK unavailable.' };
          }
          const protocolID = [0, '1bitclaw-anchor'];
          const keyID = String(suffix);
          const client = brc100._client();
          let publicKey, address;
          try {
            ({ publicKey } = await client.getPublicKey({ protocolID, keyID }));
            address = SDK.PublicKey.fromString(publicKey).toAddress().toString();
          } catch (e) {
            return { address: null, wif: null, canSign: false, mode, reason: `BRC-100 getPublicKey failed: ${e.message}` };
          }
          const pubKeyBytes = SDK.PublicKey.fromString(publicKey).encode(true);
          return {
            address, wif: null, privHex: null, canSign: true, mode,
            // Same shape contract as @bsv/sdk's P2PKH.unlock() return value
            // ({sign, estimateLength}) — a caller can pass THIS directly as
            // Transaction.addInput's unlockingScriptTemplate, exactly like
            // the wif path already passes `new SDK.P2PKH().unlock(pk)`.
            unlockTemplate: {
              sign: async (tx, inputIndex) => {
                const input = tx.inputs[inputIndex];
                const otherInputs = tx.inputs.filter((_, i) => i !== inputIndex);
                const sourceTXID = input.sourceTXID ?? input.sourceTransaction?.id('hex');
                if (!sourceTXID) throw new Error('deriveSigner (brc100): input sourceTXID/sourceTransaction required for signing.');
                const sourceSatoshis = input.sourceSatoshis ?? input.sourceTransaction?.outputs[input.sourceOutputIndex]?.satoshis;
                const lockingScript = input.sourceTransaction?.outputs[input.sourceOutputIndex]?.lockingScript;
                if (sourceSatoshis == null || !lockingScript) throw new Error('deriveSigner (brc100): sourceSatoshis/lockingScript required for signing (need input.sourceTransaction).');
                const scope = SDK.TransactionSignature.SIGHASH_ALL | SDK.TransactionSignature.SIGHASH_FORKID;
                const preimage = SDK.TransactionSignature.format({
                  sourceTXID, sourceOutputIndex: input.sourceOutputIndex, sourceSatoshis,
                  transactionVersion: tx.version, otherInputs, inputIndex, outputs: tx.outputs,
                  inputSequence: input.sequence, subscript: lockingScript, lockTime: tx.lockTime, scope,
                });
                const digest = SDK.Hash.sha256(SDK.Hash.sha256(preimage));
                const { signature } = await client.createSignature({ hashToDirectlySign: digest, protocolID, keyID });
                const sigForScript = [...signature, scope];
                return new SDK.UnlockingScript([
                  { op: sigForScript.length, data: sigForScript },
                  { op: pubKeyBytes.length, data: pubKeyBytes },
                ]);
              },
              estimateLength: async () => 108, // same as @bsv/sdk's P2PKH.unlock() — sig(1+73) + pubkey(1+33)
            },
          };
        }
        return { address: null, wif: null, canSign: false, mode, reason: 'Yours Wallet has no derived-signer concept for this suffix.' };
      },
    };
  }

if (!bc.net) {
    const _KEY    = 'bc_v3_net_providers';
    const _LAYERS = ['node', 'index', 'relay'];
    const _BUILTIN = {
      node:  [{ id:'bitclaw-woc',   label:'BitClaw · WOC proxy',    url: (_BC_API_ORIGIN || location.origin) + '/api/woc', operatorAddr:null, builtin:true }],
      index: [{ id:'bitclaw-index', label:'BitClaw · public-index', url:'https://1bitclaw.com',        operatorAddr:null, builtin:true }],
      relay: [{ id:'bitclaw-ums',   label:'BitClaw · UMS',          url:'wss://ums.1bitclaw.com',      operatorAddr:null, builtin:true }],
    };
    const _DISCOVERY_ANCHOR = { node:'#NODES', index:'#INDEXERS', relay:'#WORKERS' };

    let _cfg = null;          // { node:{primary,custom:[]}, index:{…}, relay:{…} }
    let _discovered = {};     // layer → [provider]
    const _cbs = [];
    const _healthCache = {};  // provider url → { ts, data } (60s, plan B1 coverage card)
    let _presetsCache = null;  // { ts, kinds:[], presets } — live GET /presets catalogue (1h, plan F2)

    function _load() {
      if (_cfg) return _cfg;
      let raw = null; try { raw = JSON.parse(localStorage.getItem(_KEY) || 'null'); } catch {}
      _cfg = { node:{primary:null,custom:[]}, index:{primary:null,custom:[],perKind:{}}, relay:{primary:null,custom:[]} };
      if (raw && typeof raw === 'object') for (const L of _LAYERS) if (raw[L]) {
        _cfg[L].primary = raw[L].primary || null;
        _cfg[L].custom  = Array.isArray(raw[L].custom) ? raw[L].custom : [];
      }
      // Per-kind index override (plan B2): { contracts:'<providerId>', games:'…' }.
      // Lets a user pin a different indexer per snapshot kind; unset kinds use the
      // global index primary. Only the index layer carries it.
      if (raw?.index?.perKind && typeof raw.index.perKind === 'object') _cfg.index.perKind = { ...raw.index.perKind };
      if (raw && typeof raw === 'object' && raw.services && typeof raw.services === 'object') _cfg.services = raw.services;
      return _cfg;
    }
    function _save() { try { localStorage.setItem(_KEY, JSON.stringify(_load())); } catch {} }
    function _emit() {
      try { window.dispatchEvent(new CustomEvent('bc:net:updated')); } catch {}
      _cbs.forEach(fn => { try { fn(); } catch {} });
    }
    function _all(layer) {                       // builtin + discovered + custom, deduped by id
      const seen = new Map();
      for (const p of (_BUILTIN[layer] || []))        seen.set(p.id, { ...p });
      for (const p of (_discovered[layer] || []))     seen.set(p.id, { ...(seen.get(p.id)||{}), ...p });
      for (const p of (_load()[layer]?.custom || [])) seen.set(p.id, { ...(seen.get(p.id)||{}), ...p, custom:true });
      // Decorate with the persisted trust verdict + rank the list (plan Part B):
      // builtin stays [0] (the default via getProvider's list[0] fallback), then
      // verified > unknown > blacklisted, ties by probed latency, then recency.
      const trust = _trustLoad();
      return [...seen.values()]
        .map(p => ({ ...p, trust: trust[p.id] || null }))
        .sort((a, b) => _rank(a) - _rank(b) ||
                        _probedLatency(layer, a) - _probedLatency(layer, b) ||
                        (b.ts || 0) - (a.ts || 0));
    }
    function _maxTs(snap) {
      try {
        const arr = Array.isArray(snap) ? snap : (snap?.items || snap?.records || []);
        let mx = 0; for (const x of arr) { const t = x?.ts || x?.time || x?.timestamp || 0; if (t > mx) mx = t; }
        return mx > 1e12 ? Math.floor(mx/1000) : mx;        // normalize ms→s
      } catch { return 0; }
    }
    // NODE_REG|id|op|wocBaseUrl|net|…  INDEXER_REG|id|op|snapBaseUrl|kinds|…  WORKER_REG|id|op|wsUrl|anchors|…
    const _SVC_ID = /^[\w.:@-]{1,64}$/;   // the name goes into ids and buttons of the network panel: a name, never markup
    function _parseReg(layer, rec) {
      if (!rec || rec.indexOf('|') < 0) return null;
      const f = rec.split('|');
      const head = { node:'NODE_REG', index:'INDEXER_REG', relay:'WORKER_REG' }[layer];
      if (f[0] !== head || !f[3] || !_SVC_ID.test(f[1] || '')) return null;
      const p = { id:'reg-' + (f[1]||'').slice(0,12), svcId: f[1]||'', label: layer + ' · ' + (f[1]||'?'), url: f[3], operatorAddr: f[2]||null, discovered:true };
      // index/relay records carry an anchors csv (kinds, #geo_<prefix> shards, svc:*).
      if (layer !== 'node') p.anchors = (f[4] || '').split(',').filter(Boolean);
      if (layer !== 'node') {
        // H1.2 (round-2 plan): livenessAddr was parsed by _parseSvc (operator's
        // OWN dashboard) but never surfaced on the provider objects _all()
        // hands to a CONSUMER — pin-hygiene's liveness check needs it here too.
        // Same guard as _parseSvc's WORKER_REG branch: pre-fix records could
        // carry a duplicated URL in this slot instead of an address.
        const rawLiveness = f[5] || '';
        p.livenessAddr = /^1[a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(rawLiveness) ? rawLiveness : null;
        p.expiresAt = Number(f[6]) || 0; p.ts = Number(f[7]) || 0;
        // Optional 9th field (2026-07-09): operator-advertised priority price, sat/day.
        // Live source of truth is /health → sub.priceSatsDay; this is the discovery hint.
        const price = Number(f[8]); if (Number.isFinite(price) && price > 0) p.priceSatsDay = price;
      }
      return p;
    }
    // Full service object (operator dashboard) from a registration record.
    function _parseSvc(rec) {
      if (!rec || rec.indexOf('|') < 0) return null;
      const f = rec.split('|');
      if (f[0] === 'INDEXER_REG') { const idxPrice = Number(f[8]); return { role:'index', id:f[1], label:'index · '+f[1], operatorAddr:f[2], url:f[3], anchors:(f[4]||'').split(',').filter(Boolean), livenessAddr:f[5]||null, expiresAt:Number(f[6])||0, ts:Number(f[7])||0, ...(Number.isFinite(idxPrice) && idxPrice > 0 ? { priceSatsDay: idxPrice } : {}), record:rec }; }
      if (f[0] === 'NODE_REG')    return { role:'node',  id:f[1], label:'node · '+f[1],  operatorAddr:f[2], url:f[3], net:f[4]||'main', livenessAddr:f[5]||null, expiresAt:Number(f[6])||0, ts:Number(f[7])||0, record:rec };
      if (f[0] === 'WORKER_REG') {
        // Note: this feeds ONLY myServices() (Control Room → My Infrastructure,
        // an operator's own-service inventory) — NOT relay provider selection
        // (that's _parseReg()/_all('relay'), a separate path). So an http(s)
        // app-service (svc:oracle, svc:agent-runner, …) belongs here too; it
        // was wrongly dropped by a wss-only guard that only makes sense for
        // "pick a UMS relay to connect to", a decision this function doesn't make.
        // livenessAddr: guard against pre-fix records whose f[5] slot held a
        // duplicated PUBLIC_URL instead of an address (register.mjs's relay
        // template didn't carry a liveness field until 2026-07-08).
        const rawLiveness = f[5] || '';
        const livenessAddr = /^1[a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(rawLiveness) ? rawLiveness : null;
        const relayPrice = Number(f[8]);
        const relayPriceRun = Number(f[9]); // Фаза G2 — optional per-run tariff
        return { role:'relay', id:f[1], label:'relay · '+f[1], operatorAddr:f[2], url:f[3], anchors:(f[4]||'').split(',').filter(Boolean), livenessAddr, expiresAt:Number(f[6])||0, ts:Number(f[7])||0, ...(Number.isFinite(relayPrice) && relayPrice > 0 ? { priceSatsDay: relayPrice } : {}), ...(Number.isFinite(relayPriceRun) && relayPriceRun > 0 ? { priceSatsRun: relayPriceRun } : {}), record:rec };
      }
      return null;
    }
    const _idAnchor = id => '#idx_' + String(id).replace(/[^a-z0-9]/gi, '').slice(0, 12);

    /* ── Named app services (worker endpoints by kind) ────────────────────
     * Module-facing workers (mint quotes, paid-content keys, external token
     * index, …) resolved through the same provider model as the three infra
     * layers. Builtins == current prod endpoints (zero regression). Discovery:
     * WORKER_REG records whose anchors field carries `svc:<kind>` entries.
     * Distinct from myServices()/serviceStatus() — those are the operator
     * dashboard for services YOU run; this is which endpoint the app dials. */
    const _SVC_BUILTIN = {
      'mint':        [{ id:'bitclaw-tgws',     label:'BitClaw · tg-ws',     url:'wss://tg-ws.1bitclaw.com',        operatorAddr:null, builtin:true }],
      'content':     [{ id:'bitclaw-tgws',     label:'BitClaw · tg-ws',     url:'wss://tg-ws.1bitclaw.com',        operatorAddr:null, builtin:true }],
      'bsv20-index': [{ id:'gorillapool-1sat', label:'GorillaPool · 1Sat',  url:'https://ordinals.gorillapool.io', operatorAddr:null, builtin:true, external:true }],
      // pixel-ws realtime canvas worker (Cloudflare DO). Not a snapshot indexer —
      // a bespoke live worker — but exposed as svc:pixel so a self-hosted pixel
      // worker is selectable in the Network panel → 🧩 Services (plan F4). pixel.js
      // reads bc.net.getServiceUrl('pixel') and falls back to this builtin URL.
      'pixel':       [{ id:'bitclaw-pixelws',  label:'BitClaw · pixel-ws',  url:'https://1bitclaw.com/pixel-ws',   operatorAddr:null, builtin:true }],
    };
    let _svcDiscovered = {};                     // kind → [provider]
    // ⚠️ BUG FIXED 2026-07-27 (found live by tests/demo/34-workflow-masterclass):
    // this used to be a plain Set that getService() wrote to BEFORE the
    // fire-and-forget discover() had any result. One WOC 429 on that single
    // attempt therefore marked the kind "already tried" for the entire life of
    // the page and it was NEVER retried — mindmap's «📎 Add to runner» button
    // (svc:workflow-runner) simply never appeared until a full reload, with no
    // error anywhere. Retry state is now result-aware: only a discovery that
    // actually produced a provider for this kind is terminal; anything else
    // (429, empty history, relay down) backs off and tries again.
    const _svcDiscoverState = new Map();         // kind → { inFlight, tries, nextTry }
    const _SVC_DISCOVER_BACKOFF_MS = [5e3, 15e3, 45e3, 120e3, 300e3];
    function _kickSvcDiscovery(kind) {
      const st = _svcDiscoverState.get(kind) || { inFlight: false, tries: 0, nextTry: 0 };
      if (st.inFlight || Date.now() < st.nextTry) return;
      st.inFlight = true;
      _svcDiscoverState.set(kind, st);
      // IIFE, not Promise.resolve(...): a SYNCHRONOUS throw out of discover()
      // would otherwise escape before the promise exists and leave inFlight
      // stuck true forever — i.e. exactly the permanent-lockout bug this whole
      // helper replaces, just with a different trigger.
      (async () => bc.net.discover('relay'))().catch(() => {}).then(() => {
        st.inFlight = false;
        if ((_svcDiscovered[kind] || []).length) {
          st.tries = 0; st.nextTry = 0;
          // BUG-04 (browser QA 2026-08-21) — discovery finishing was silent.
          // Callers of the sync getService()/listServices() hot path are told
          // "nothing found" on the first call by design (see getService's own
          // comment) and were never told when that stopped being true, so a
          // view rendered at mount kept its "no runner discovered" text until
          // the user happened to hit Refresh — the Runs dashboard's reported
          // stale-on-first-load state. Everything else that mutates service
          // state already announces itself this way.
          _emit();
        } else {
          const i = Math.min(st.tries, _SVC_DISCOVER_BACKOFF_MS.length - 1);
          st.nextTry = Date.now() + _SVC_DISCOVER_BACKOFF_MS[i];
          st.tries++;
        }
        _svcDiscoverState.set(kind, st);
      });
    }
    function _svcCfg(kind) {
      const c = _load();
      c.services = c.services || {};
      c.services[kind] = c.services[kind] || { primary: null, custom: [] };
      return c.services[kind];
    }
    function _allSvc(kind) {                     // builtin + discovered + custom, deduped by id
      const seen = new Map();
      for (const p of (_SVC_BUILTIN[kind] || []))                seen.set(p.id, { ...p });
      for (const p of (_svcDiscovered[kind] || []))              seen.set(p.id, { ...(seen.get(p.id)||{}), ...p });
      for (const p of (_load().services?.[kind]?.custom || []))  seen.set(p.id, { ...(seen.get(p.id)||{}), ...p, custom:true });
      return [...seen.values()];
    }
    // WORKER_REG|id|op|url|<anchors>|… — anchors may declare app-service kinds
    // as `svc:<kind>` entries (e.g. "#WS_ANCHORS,svc:mint,svc:content").
    function _parseSvcKinds(rec) {
      if (!rec || !rec.startsWith('WORKER_REG|')) return [];
      const f = rec.split('|');
      if (!f[3] || !_SVC_ID.test(f[1] || '')) return [];
      // optional 9th field: advertised support/priority tariff, sat/day (same
      // convention as INDEXER_REG; live source = the worker's /health → sub block)
      const price = Number(f[8]);
      const priceSatsDay = Number.isFinite(price) && price > 0 ? price : undefined;
      // Фаза G2 — optional 10th field: per-run tariff (e.g. svc:workflow-runner
      // charging sats/run for a priced WF_CTRL add). Live source of truth is
      // the worker's /health → priceSatsRun; this is just the discovery hint.
      const priceRun = Number(f[9]);
      const priceSatsRun = Number.isFinite(priceRun) && priceRun > 0 ? priceRun : undefined;
      const out = [];
      for (const a of String(f[4] || '').split(',')) {
        const m = /^svc:([a-z0-9_-]{1,24})$/i.exec(a.trim());
        if (!m) continue;
        const kind = m[1].toLowerCase();
        out.push([kind, { id:'reg-' + (f[1]||'').slice(0,12), svcId: f[1]||'', label: kind + ' · ' + (f[1]||'?'), url: f[3], operatorAddr: f[2]||null, discovered:true, ...(priceSatsDay ? { priceSatsDay } : {}), ...(priceSatsRun ? { priceSatsRun } : {}) }]);
      }
      return out;
    }

    /* ── Coverage-card field normalizers (indexer-visibility plan F1) ─────────
     * The prod public-index fleet has NO single /health (it 302-redirects to the
     * SPA), and its per-kind /status shapes differ per indexer — market gives
     * taskCount + worker.lastProcessedBlock; contracts gives count + stateCount +
     * signed. These two PURE mappers fold both the /health-capabilities body and
     * the bespoke /status body into the ONE shape _netFillCoverage renders. Kept
     * as top-level `function`s (no free deps) so
     * unit-tests/bc-net-coverage.test.mjs can lift them with extractFunctionSource. */
    function _covFromHealth(h) {
      const cap = (h && h.capabilities && typeof h.capabilities === 'object') ? h.capabilities : {};
      return {
        kinds: cap.kinds || (h && h.kind ? [h.kind] : []) || [],
        anchors: cap.anchors || (h && h.anchors) || [],
        geoPrefixes: cap.geoPrefixes || (h && h.geo) || [],
        tags: cap.tags || (h && h.tags) || [],
        freeMaxItems: Number(cap.freeMaxItems || 0) || 0,
        premiumAnchors: Number(cap.premiumAnchors ?? h?.sub?.premiumAnchors ?? 0) || 0,
        priorityPerks: cap.priorityPerks || h?.sub?.perks || [],
        signed: !!cap.signed,
        heartbeat: !!cap.heartbeat,
        paidWatch: cap.paidWatch !== false,
        watchMinSats: Number(cap.watchMinSats ?? h?.sub?.watchMinSats ?? 0) || 0,
        priceSatsDay: Number(h?.sub?.priceSatsDay || 0) || 0,
        tip: h?.tip || null,
        count: Number(h?.count || 0) || 0,
        generatedAt: Number(h?.generatedAt || 0) || 0,
      };
    }
    // Fold ONE /public-index/status/<kind> body into the fields the card needs:
    //   generatedAt ← generatedAt || updatedAt || publishedAt
    //   count       ← count ?? taskCount ?? recordCount ?? stateCount ?? items.length
    //   tip         ← tip ?? worker.lastProcessedBlock ?? lastProcessedBlock
    function _covNormStatus(s) {
      if (!s || typeof s !== 'object') return { generatedAt: 0, count: 0, tip: null, signed: false };
      const generatedAt = Number(s.generatedAt ?? s.updatedAt ?? s.publishedAt ?? 0) || 0;
      const rawCount = s.count ?? s.taskCount ?? s.recordCount ?? s.stateCount ??
        (Array.isArray(s.items) ? s.items.length : (Array.isArray(s.spaces) ? s.spaces.length : 0));
      const count = Number(rawCount) || 0;
      const rawTip = s.tip ?? s.worker?.lastProcessedBlock ?? s.lastProcessedBlock ?? null;
      const tip = (rawTip == null || rawTip === '') ? null : (Number(rawTip) || null);
      return { generatedAt, count, tip, signed: !!s.signed };
    }

    /* ── Unified health probe (indexer-ping-trust-monetization-geo-plan Part A) ──
     * ONE implementation with explicit role branches, replacing the four divergent
     * checks that used to disagree (health / serviceHealth / serviceStatus /
     * infra/verify-registration.mjs):
     *   ws(s):// → real WebSocket handshake — fetch() can't speak wss, which is
     *              exactly why serviceStatus() showed a false «unreachable» for
     *              ums-1bitclaw regardless of the real process state.
     *   node     → WOC-proxy «?path=/chain/info»
     *   index    → GET /ping (cheap, new servers) → /health → snapshot probe
     *              (static snapshot hosts have neither) + freshness
     *   service  → GET /ping → /health (404-tolerant: host up, no route)
     * Results are cached (45s) so Control Room + Network panel don't hammer the
     * same URLs in parallel; {fresh:true} bypasses the cache. */
    const _PROBE_TTL = 45_000;
    const _probeCache = new Map();               // role|url → { ts, out }
    function _wsHandshake(url, timeoutMs = 4000) {
      return new Promise(res => {
        let s = null, done = false;
        const fin = v => { if (done) return; done = true; try { s?.close(); } catch {} res(v); };
        try { s = new WebSocket(url); } catch { return fin(false); }
        s.onopen = () => fin(true);
        s.onerror = () => fin(false);
        setTimeout(() => fin(false), timeoutMs);
      });
    }
    async function _fetchJson(url, ms = 5000) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(new Error('timeout')), ms) : null;
      try {
        const r = await fetch(url, { cache: 'no-store', signal: ctrl?.signal });
        let body = null; try { body = await r.json(); } catch {}
        return { status: r.status, ok: r.ok, body };
      } finally { if (timer) clearTimeout(timer); }
    }
    async function _probe(target, opts = {}) {
      const url = String(target?.url || '').trim();
      const role = target?.role || target?.layer || (/^wss?:/i.test(url) ? 'relay' : 'service');
      const out = { id: target?.id || null, role, alive: null, latencyMs: null, freshnessSec: null, via: null, checkedAt: Date.now() };
      if (!url) return out;
      const ck = role + '|' + url;
      const hit = _probeCache.get(ck);
      if (!opts.fresh && hit && Date.now() - hit.ts < _PROBE_TTL) return { ...hit.out, id: out.id, cached: true };
      const t0 = Date.now();
      try {
        if (/^wss?:/i.test(url)) {
          out.alive = await _wsHandshake(url); out.via = 'ws-handshake';
        } else if (role === 'node') {
          const u = new URL(url, location.origin); u.searchParams.set('path', '/chain/info');
          const r = await _fetchJson(u.toString());
          out.alive = r.ok; out.via = 'chain-info';
        } else {
          const base = url.replace(/\/+$/, '');
          // index role demands a JSON {ok:…} body from /ping//health — a 200 HTML
          // shell (SPA/static host) must not be mistaken for a live index server;
          // it falls through to the snapshot probe, which is the actual truth.
          const strict = role === 'index';
          const accept = rr => !!rr?.ok && (!strict || rr.body?.ok === 1 || rr.body?.ok === true);
          let body = null;
          let r = await _fetchJson(base + '/ping', 3500).catch(() => null);
          if (accept(r)) { out.alive = true; out.via = 'ping'; body = r.body; }
          else {
            r = await _fetchJson(base + '/health').catch(() => null);
            if (accept(r)) { out.alive = true; out.via = 'health'; body = r.body; }
            else if (role === 'index') {
              // Static snapshot hosts (CF worker) have no /ping or /health — the
              // snapshot itself is the truth of «serving or not» + freshness.
              const kind = target?.kind || 'apps';
              const rs = await _fetchJson(base + '/public-index/snapshot/' + kind + '?t=' + Date.now()).catch(() => null);
              out.alive = !!rs?.ok; out.via = 'snapshot';
              if (rs?.ok) { const ts = _maxTs(rs.body); if (ts) out.freshnessSec = Math.max(0, Math.floor(Date.now() / 1000) - ts); }
            } else if (r && r.status === 404) { out.alive = true; out.via = 'http-404'; }   // host up, no /health route
            else out.alive = false;
          }
          const gen = Number(body?.generatedAt) || 0;
          if (gen && out.freshnessSec == null) out.freshnessSec = Math.max(0, Math.floor(Date.now() / 1000) - (gen > 1e12 ? Math.floor(gen / 1000) : gen));
        }
        out.latencyMs = Date.now() - t0;
      } catch { out.alive = false; }
      _probeCache.set(ck, { ts: Date.now(), out: { ...out } });
      return out;
    }

    /* ── Trust cache + blacklist (plan Part B) ───────────────────────────────
     * Registration stays permissionless (that IS the model) — what changes is
     * that a discovered indexer gets a cheap background verify at discover()
     * time, the verdict is persisted, the list is ranked by it, and a provider
     * with cryptographic proof of misbehaviour needs an explicit confirm to be
     * picked again. Unreachable ≠ lying: network failures never blacklist. */
    const _TRUST_KEY = 'bc_v3_net_trust';
    const _TRUST_TTL = 24 * 3600 * 1000;         // background re-verify cadence
    let _trust = null;
    const _trustLoad = () => {
      if (_trust) return _trust;
      try { _trust = JSON.parse(localStorage.getItem(_TRUST_KEY) || '{}') || {}; } catch { _trust = {}; }
      return _trust;
    };
    const _trustSave = () => { try { localStorage.setItem(_TRUST_KEY, JSON.stringify(_trustLoad())); } catch {} };
    const _verifying = new Set();
    function _setTrust(id, patch) {
      const t = _trustLoad();
      t[id] = { ...(t[id] || {}), ...patch, ts: Date.now() };
      _trustSave();
      try { window.dispatchEvent(new CustomEvent('bc:net:trust', { detail: { id, trust: t[id] } })); } catch {}
      _emit();
    }
    function _applyVerdict(id, v) {
      // Blacklist ONLY on proof: bad BC_SNAP1 signature, failed SPV sample, or
      // censored (missing) records. 'fetch failed' / 'no verifiable items' are
      // neutral — they downrank (unverified) but don't brand the operator a liar.
      const proofOfLie = (v?.sig?.present && v.sig.ok === false) ||
                         (Number(v?.sampled) > 0 && Number(v?.passed) < Number(v?.sampled)) ||
                         ((v?.coverage?.missing?.length || 0) > 0);
      if (v?.ok) _setTrust(id, { verified: true, ok: true, blacklisted: false, error: null, lastOkTs: Date.now() });
      else if (proofOfLie) _setTrust(id, { verified: false, ok: false, blacklisted: true, error: v.error || v.sig?.error || 'verification failed' });
      else _setTrust(id, { verified: false, ok: false, error: v?.error || 'unreachable' });   // merge keeps a prior blacklisted flag
    }
    async function _autoVerify(prov, opts = {}) {
      if (!prov?.id || !/^https?:/i.test(prov.url || '')) return null;
      const cur = _trustLoad()[prov.id];
      if (!opts.force && cur && Date.now() - (cur.ts || 0) < _TRUST_TTL) return cur;
      if (_verifying.has(prov.id)) return cur || null;
      _verifying.add(prov.id);
      try {
        const v = await bc.net.verifyIndexer(prov, 1);   // 1 SPV sample — cheap background check
        _applyVerdict(prov.id, v);
      } catch (e) {
        _setTrust(prov.id, { verified: false, ok: false, error: e?.message || 'verify failed' });
      } finally {
        _verifying.delete(prov.id);
        // H1.2: a verify verdict landing on a currently-pinned provider may
        // have just blacklisted it — re-check pin health right away instead
        // of waiting for the next discovery scan.
        _evictDeadPins().catch(() => {});
      }
      return _trustLoad()[prov.id];
    }
    // builtin first (stays the default), then verified → unknown → blacklisted;
    // ties broken by last probed latency, then registration recency.
    function _rank(p) {
      if (p.builtin) return 0;
      if (p.trust?.blacklisted) return 3;
      return p.trust?.verified ? 1 : 2;
    }
    function _probedLatency(role, p) {
      const hit = _probeCache.get(role + '|' + String(p.url || '').trim());
      return hit?.out?.alive ? (hit.out.latencyMs ?? Infinity) : Infinity;
    }

    /* ── Circuit breaker (round-2 plan H1.1 / G1-1) ────────────────────────
     * Today a dead pin/primary pays its full fetch timeout on EVERY single
     * call and a second verified provider is never tried. Fix: track
     * consecutive failures per provider id; 3 in a row parks it for 5 min
     * (cooldown), so callers building a candidate ladder (indexCandidates
     * below) skip straight past it. In-memory only, per-tab — matches
     * _healthCache/_probeCache scope; a reload gives every provider a clean
     * slate. Any success clears the counter immediately. */
    const _CB_TRIP = 3;
    const _CB_COOLDOWN_MS = 5 * 60_000;
    const _cb = new Map();               // id → { fails, cooldownUntil }
    function _cbOpen(id) {
      const s = _cb.get(id);
      return !!(s && s.cooldownUntil && Date.now() < s.cooldownUntil);
    }
    function _cbReport(id, ok) {
      if (!id) return;
      if (ok) { if (_cb.has(id)) _cb.delete(id); return; }
      const s = _cb.get(id) || { fails: 0, cooldownUntil: 0 };
      s.fails += 1;
      if (s.fails >= _CB_TRIP && !_cbOpen(id)) {
        s.cooldownUntil = Date.now() + _CB_COOLDOWN_MS;
        try { window.dispatchEvent(new CustomEvent('bc:net:degraded', { detail: { id, cooldownUntil: s.cooldownUntil } })); } catch {}
      }
      _cb.set(id, s);
    }

    /* ── Pin hygiene (round-2 plan H1.2 / G1-2) ────────────────────────────
     * `primary`/`perKind` pins live in localStorage forever: neither a spent
     * liveness-coin, an expired INDEXER_REG, nor a fresh blacklist verdict
     * ever clears one — the user rides silent chain-fallback on a dead pin.
     * This walks every current pin and evicts any that fail a cheap check,
     * emitting bc:net:pin-evicted so the shell can toast «choose a new one»
     * (Network panel already lists candidates). Liveness = ONE /unspent call
     * per pinned provider (same pattern as bc.hosts checkLiveness) — network
     * failure is NOT treated as dead (mirrors _applyVerdict's non-punitive
     * rule: unreachable ≠ lying/dead). */
    async function _checkPinDead(p) {
      if (!p) return { dead: false };
      if (p.trust?.blacklisted) return { dead: true, reason: 'blacklisted' };
      if (p.expiresAt && p.expiresAt > 0 && p.expiresAt < Math.floor(Date.now() / 1000)) return { dead: true, reason: 'expired' };
      if (p.livenessAddr && bc.v2data?.wocGet) {
        try {
          const u = await bc.v2data.wocGet('/address/' + p.livenessAddr + '/unspent', { fresh: true });
          if (Array.isArray(u) && u.length === 0) return { dead: true, reason: 'liveness-coin spent' };
        } catch {}
      }
      return { dead: false };
    }
    function _evictPin(layer, kind, id, reason) {
      if (kind) { const c = _load().index; if (c.perKind?.[kind] === id) delete c.perKind[kind]; }
      else { const c = _load()[layer]; if (c && c.primary === id) c.primary = null; }
      _save(); _emit();
      try { window.dispatchEvent(new CustomEvent('bc:net:pin-evicted', { detail: { layer, kind, id, reason } })); } catch {}
    }
    let _evictingPins = false;
    async function _evictDeadPins() {
      if (_evictingPins) return;
      _evictingPins = true;
      try {
        for (const layer of _LAYERS) {
          const pid = _load()[layer]?.primary;
          if (!pid) continue;
          const p = _all(layer).find(x => x.id === pid);
          const v = await _checkPinDead(p);
          if (v.dead) _evictPin(layer, null, pid, v.reason);
        }
        const perKind = { ..._load().index?.perKind };
        for (const [kind, pid] of Object.entries(perKind)) {
          const p = _all('index').find(x => x.id === pid);
          const v = await _checkPinDead(p);
          if (v.dead) _evictPin(null, kind, pid, v.reason);
        }
      } finally { _evictingPins = false; }
    }

    bc.net = {
      LAYERS: _LAYERS.slice(),
      // Off-Cloudflare proxy origin (see _BC_API_ORIGIN above) — modules that hit
      // /api/woc|fetch|tx directly (not via bc.v2data/bc.bsv) prefix this so their
      // preflighted POSTs go straight to Hetzner instead of 307-bouncing off CF.
      apiOrigin: _BC_API_ORIGIN,
      /* synchronous hot-path getters — never throw, always usable */
      getProvider(layer) {
        const list = _all(layer);
        const pid  = _load()[layer]?.primary;
        return (pid && list.find(p => p.id === pid)) || list[0] || _BUILTIN[layer][0];
      },
      getProviderUrl(layer) { return bc.net.getProvider(layer).url; },
      list(layer) { return layer ? _all(layer) : Object.fromEntries(_LAYERS.map(L => [L, _all(L)])); },
      setPrimary(layer, id, opts = {}) {
        if (!_LAYERS.includes(layer)) return false;
        // A provider with cryptographic proof of misbehaviour needs an explicit
        // force (the UI shows the confirm dialog) — it must not be re-selectable
        // «как ни в чём не бывало» (plan Part B item 3).
        if (id && _trustLoad()[id]?.blacklisted && !opts.force) return false;
        _load()[layer].primary = id || null; _save(); _emit();
        if (layer === 'relay') { try { bc.ws?._reconnectNow?.(); } catch {} }   // re-dial new UMS
        return true;
      },
      addCustom({ layer, url, operatorAddr = null, label = '' }) {
        if (!_LAYERS.includes(layer) || !url) return null;
        const prov = { id:'custom-' + Math.random().toString(36).slice(2,9), label: label || url, url: String(url).trim(), operatorAddr, custom:true };
        _load()[layer].custom.push(prov); _save(); _emit();
        return prov;
      },
      remove(layer, id) {
        const c = _load()[layer]; if (!c) return false;
        c.custom = c.custom.filter(p => p.id !== id);
        if (c.primary === id) c.primary = null;
        // drop any per-kind pins pointing at the removed provider
        if (layer === 'index' && c.perKind) for (const k of Object.keys(c.perKind)) if (c.perKind[k] === id) delete c.perKind[k];
        _save(); _emit(); return true;
      },
      /* Per-kind index override (plan B2): pin `kind` to a specific index
       * provider, or pass id=null to clear it (kind reverts to the global
       * primary). Unset kinds are unaffected. */
      setKindPrimary(kind, id) {
        if (!kind) return false;
        const c = _load().index; c.perKind = c.perKind || {};
        if (id) { if (_trustLoad()[id]?.blacklisted) return false; c.perKind[kind] = id; }
        else delete c.perKind[kind];
        _save(); _emit(); return true;
      },
      getKindPrimary(kind) { return _load().index?.perKind?.[kind] || null; },
      kindPins() { return { ..._load().index?.perKind }; },
      /* Resolve the index provider a given kind should use: per-kind pin →
       * global primary. Returns a provider object (never null). */
      indexProviderForKind(kind) {
        const pin = _load().index?.perKind?.[kind];
        if (pin) { const p = _all('index').find(x => x.id === pin && !x.trust?.blacklisted); if (p) return p; }
        return bc.net.getProvider('index');
      },
      onChange(cb)  { if (typeof cb === 'function') _cbs.push(cb); },
      offChange(cb) { const i = _cbs.indexOf(cb); if (i >= 0) _cbs.splice(i, 1); },
      /* health: unified probe (role-branched) — liveness + latency + freshness.
       * relay now does a REAL WebSocket handshake for any provider (the old
       * version only reflected bc.ws.connected — useless for checking a
       * stranger's relay you're not connected to). */
      async health(layer, id, opts = {}) {
        const prov = _all(layer).find(p => p.id === id) || bc.net.getProvider(layer);
        const r = await _probe({ ...prov, role: layer }, { fresh: opts.fresh !== false });
        return { id: prov.id, alive: r.alive, latencyMs: r.latencyMs, freshnessSec: r.freshnessSec, via: r.via };
      },
      /* raw unified probe — for callers that have a bare {url, role} */
      probe(target, opts) { return _probe(target, opts); },
      /* discovery: scan #NODES / #INDEXERS / #WORKERS on-chain registries */
      async discover(layer) {
        for (const L of (layer ? [layer] : _LAYERS)) {
          try {
            const addr = bc.util?.addressFromHashtag?.(_DISCOVERY_ANCHOR[L]);
            if (!addr) continue;
            const rows = await bc.v2data.fetchHistoryWithData(addr, { fresh:true }).catch(() => []);
            const m = new Map();
            const sv = {};                                   // kind → Map(id → provider)
            for (const row of rows) {
              const p = _parseReg(L, row.op_return); if (p) m.set(p.id, p);
              if (L === 'relay') for (const [kind, prov] of _parseSvcKinds(row.op_return)) {
                (sv[kind] = sv[kind] || new Map()).set(prov.id, prov);
              }
            }
            _discovered[L] = [...m.values()];
            if (L === 'relay') _svcDiscovered = Object.fromEntries(Object.entries(sv).map(([k, mm]) => [k, [...mm.values()]]));
            // Part B item 1: background auto-verify every newly discovered index
            // provider (1 cheap SPV sample) so the badge exists BEFORE selection,
            // not after. Fire-and-forget; verdicts land via bc:net:trust events.
            if (L === 'index') for (const p of _discovered.index || []) _autoVerify(p).catch(() => {});
          } catch {}
        }
        _emit();
        // H1.2: a discovery scan is also the cheapest moment to notice a
        // pinned provider died (liveness-coin spent, expiresAt lapsed, or the
        // background verify above just blacklisted it) — evict, don't wait.
        _evictDeadPins().catch(() => {});
        return bc.net.list();
      },
      /* Manual re-check of every current pin's health (Network panel «refresh»
       * button, or after a user notices stale data) — same rule as the
       * automatic checks above. */
      checkPins() { return _evictDeadPins(); },
      /* ── Circuit breaker API (H1.1) — callers report fetch outcomes here so
       * the candidate ladder below can skip a provider that's currently down. */
      reportResult(id, ok) { _cbReport(id, ok); },
      isDegraded(id) { return _cbOpen(id); },
      /* Ordered candidate list (max `opts.limit`, default 3) of index providers
       * to try for `kind`: per-kind pin → global primary → next verified/
       * unknown from _all('index'). Blacklisted and circuit-broken (H1.1)
       * providers are skipped. The list can be empty (all down) — callers keep
       * their own chain-fallback beyond it, same guarantee as everywhere else
       * in bc.net/bc.data (regional/tag providers are accelerators, never the
       * only source). */
      indexCandidates(kind, opts = {}) {
        const n = Math.max(1, opts.limit || 3);
        const out = [];
        const push = p => { if (p && p.url && !p.trust?.blacklisted && !_cbOpen(p.id) && !out.find(x => x.id === p.id)) out.push(p); };
        if (kind) {
          const pin = _load().index?.perKind?.[kind];
          if (pin) push(_all('index').find(x => x.id === pin));
        }
        push(bc.net.getProvider('index'));
        for (const p of _all('index')) {
          if (out.length >= n) break;
          push(p);
        }
        return out.slice(0, n);
      },
      /* Routing helpers — return a URL ONLY when a non-builtin index provider is
       * active, else null so callers keep their own (same-origin) default → zero regression. */
      customIndexBase() {
        const p = bc.net.getProvider('index');
        return p.builtin ? null : p.url.replace(/\/+$/, '') + '/public-index';
      },
      customSnapshotUrl(kind) {
        const b = bc.net.customIndexBase();
        return b ? b + '/snapshot/' + (kind || '') : null;
      },
      /* ── Named app services (workers by kind) — sync hot path, never throw ──
       * getServiceUrl('mint') → active endpoint URL, or null for an unknown
       * kind with no config so callers keep their own hardcoded fallback. */
      SERVICE_KINDS: Object.keys(_SVC_BUILTIN),
      // Snapshot kinds the panel/deploy-wizard offer for per-kind pinning (plan
      // B2/A4). Mirrors the server PRESETS table (infra/indexer/server.mjs) —
      // any indexer also serves its live list at GET /presets.
      SNAPSHOT_KINDS: ['profiles','market','apps','agents','taskboard','mindmap','dns','social',
        'contracts','ordinals','bookstore','kb','tamagotchi','map','games','pixel'],
      // Live kind catalogue (plan F2). The active index provider serves its PRESETS
      // table at GET /presets (infra/indexer/server.mjs). presetKinds() is the SYNC
      // accessor the pickers use — the cached live list if warm, else the
      // SNAPSHOT_KINDS constant; it fire-and-forgets a background refresh so the
      // next open sees the live set. The builtin fleet doesn't serve /presets, so
      // it stays on the constant (no 404 hammering).
      presetKinds() {
        if (_presetsCache && Array.isArray(_presetsCache.kinds) && _presetsCache.kinds.length)
          return _presetsCache.kinds.slice();
        if (!_presetsCache || Date.now() - (_presetsCache.ts || 0) > 3600_000) bc.net.presets().catch(() => {});
        return bc.net.SNAPSHOT_KINDS.slice();
      },
      async presets(opts = {}) {
        if (_presetsCache && !opts.fresh && Date.now() - _presetsCache.ts < 3600_000) return _presetsCache;
        const p = bc.net.getProvider('index');
        if (!p || p.builtin || !/^https?:/i.test(p.url || '')) {
          _presetsCache = { ts: Date.now(), kinds: bc.net.SNAPSHOT_KINDS.slice(), presets: null, source: 'builtin' };
          return _presetsCache;
        }
        try {
          const r = await _fetchJson(p.url.replace(/\/+$/, '') + '/presets', 4000);
          const kinds = Array.isArray(r?.body?.kinds) ? r.body.kinds.filter(k => typeof k === 'string' && k) : null;
          if (kinds && kinds.length) {
            // Union with the constant so a client-known kind never disappears from
            // the picker just because this provider doesn't index it.
            const merged = [...new Set([...kinds, ...bc.net.SNAPSHOT_KINDS])];
            _presetsCache = { ts: Date.now(), kinds: merged, presets: r.body.presets || null, source: p.id };
            _emit();
            return _presetsCache;
          }
        } catch {}
        _presetsCache = { ts: Date.now(), kinds: bc.net.SNAPSHOT_KINDS.slice(), presets: null, source: 'fallback' };
        return _presetsCache;
      },
      getService(kind) {
        const list = _allSvc(kind);
        // Lazy, one-shot background discovery: a kind with no builtin and nothing
        // discovered yet has never been scanned for (bc.net.discover() otherwise
        // only runs from the sidebar Network panel's manual button — a fresh tab
        // has zero dynamically-registered svc:* services like oracle until someone
        // clicks that). Fire-and-forget so this stays the sync, never-throws hot
        // path its own doc comment above promises; the caller keeps using its
        // builtin/hardcoded fallback THIS call, a later call sees the result.
        // Retryable with backoff — see _kickSvcDiscovery: a transient 429 must
        // not permanently hide a service for the rest of the tab's life.
        if (!_SVC_BUILTIN[kind] && !list.length) _kickSvcDiscovery(kind);
        const pid  = _load().services?.[kind]?.primary;
        return (pid && list.find(p => p.id === pid)) || list[0] || null;
      },
      getServiceUrl(kind) { const p = bc.net.getService(kind); return p ? p.url : null; },
      listServices(kind) {
        if (kind) return _allSvc(kind);
        const kinds = new Set([...Object.keys(_SVC_BUILTIN), ...Object.keys(_svcDiscovered), ...Object.keys(_load().services || {})]);
        return Object.fromEntries([...kinds].map(k => [k, _allSvc(k)]));
      },
      setServicePrimary(kind, id) {
        if (!kind) return false;
        _svcCfg(kind).primary = id || null; _save(); _emit();
        return true;
      },
      addServiceCustom({ kind, url, operatorAddr = null, label = '' }) {
        if (!kind || !url) return null;
        const prov = { id:'custom-' + Math.random().toString(36).slice(2,9), label: label || url, url: String(url).trim(), operatorAddr, custom:true };
        _svcCfg(kind).custom.push(prov); _save(); _emit();
        return prov;
      },
      removeServiceCustom(kind, id) {
        const c = _svcCfg(kind);
        c.custom = c.custom.filter(p => p.id !== id);
        if (c.primary === id) c.primary = null;
        _save(); _emit(); return true;
      },
      async serviceHealth(kind, id, opts = {}) {
        const prov = _allSvc(kind).find(p => p.id === id) || bc.net.getService(kind);
        if (!prov?.url) return { id: prov?.id || null, alive: null, latencyMs: null };
        const r = await _probe({ ...prov, role: 'service' }, { fresh: opts.fresh !== false });
        return { id: prov.id, alive: r.alive, latencyMs: r.latencyMs, via: r.via };
      },
      /* EK cross-device sync (mirrors bc.settings): EK|<pfId>|v3_net|<enc> → derived anchor */
      async saveToChain(pfId) {
        const id = pfId || bc.settings?.getActivePfId?.() || '';
        const wif = bc.wallet?.getWif?.();
        if (!wif || !bc.crypto || !id) return null;
        const nodeId = 'pf_' + id + ':v3_net';
        const encoded = await bc.crypto.encrypt(_load(), wif, nodeId);
        let addr = null;
        try { const k = await bc.v2keys?.deriveChildKey(wif, ':pf_' + id + ':v3_net'); addr = k?.address || null; } catch {}
        bc.outbox.addDraft({
          id: 'net_sync_' + id + '_' + Date.now(),
          label: 'Sync network providers to chain (profile ' + id + ')',
          type: 'net_sync', record: 'EK|' + id + '|v3_net|' + encoded,
          anchors: addr ? [addr] : [], fee: '~1 sat', profileId: id,
          meta: { pfId: id, nodeId: 'v3_net' },
        });
        return true;
      },
      async loadFromChain(pfId, wif) {
        const id = pfId || bc.settings?.getActivePfId?.() || '';
        const key = (wif && bc.crypto && id) ? await bc.v2keys?.deriveChildKey(wif, ':pf_' + id + ':v3_net').catch(() => null) : null;
        if (!key) return null;
        try {
          const hist = await bc.v2data?.fetchHistory(key.address).catch(() => null);
          if (!hist?.length) return null;
          for (let i = hist.length - 1; i >= 0; i--) {                 // newest first
            const txid = hist[i].tx_hash || hist[i].txid; if (!txid) continue;
            const tx = await bc.v2data?.fetchTx(txid).catch(() => null); if (!tx) continue;
            for (const out of (tx.vout || [])) {
              const asm = out.scriptPubKey?.asm || ''; if (!asm.includes('OP_RETURN')) continue;
              const parts = asm.split(' ');
              const hexParts = parts.slice(parts.lastIndexOf('OP_RETURN') + 1).filter(p => /^[0-9a-f]+$/i.test(p) && p.length % 2 === 0);
              if (!hexParts.length) continue;
              const decoded = new TextDecoder().decode(new Uint8Array(hexParts.join('').match(/.{1,2}/g).map(b => parseInt(b, 16))));
              if (!decoded.startsWith('EK|') || decoded.indexOf('|v3_net|') < 0) continue;
              const enc = decoded.split('|')[3]; if (!enc) continue;
              const data = await bc.crypto.decrypt(enc, wif, 'pf_' + id + ':v3_net');
              if (data && typeof data === 'object') {
                const cur = _load();
                for (const L of _LAYERS) {
                  const inc = data[L]; if (!inc) continue;
                  if (inc.primary) cur[L].primary = inc.primary;
                  if (Array.isArray(inc.custom)) {
                    const have = new Set(cur[L].custom.map(p => p.id));
                    for (const p of inc.custom) if (p && p.id && !have.has(p.id)) cur[L].custom.push(p);
                  }
                }
                _save(); _emit(); return data;
              }
            }
          }
        } catch {}
        return null;
      },
      /* Provision a scoped key-set for a self-hosted worker (infra/ kit). Runs in the browser
       * where the master WIF lives; hand ONLY the returned workerWif + livenessAddr to the box. */
      async provisionWorker(id) {
        const wif = bc.wallet?.getWif?.();
        if (!wif) throw new Error('provisionWorker needs a WIF wallet');
        if (!id) throw new Error('provisionWorker needs an id');
        const worker = await bc.v2keys.deriveChildKey(wif, ':worker:' + id);
        const host   = await bc.v2keys.deriveChildKey(wif, ':host:' + id);
        return {
          id,
          operatorAddr: bc.wallet?.getAddress?.() || bc.identity?.getAddress?.() || null,
          workerWif: worker.wif, workerAddr: worker.address,
          livenessAddr: host.address,
        };
      },

      /* ── Operator dashboard (Phase 3): my on-chain services + control ── */
      async myServices(addr) {
        const me = addr || bc.wallet?.getAddress?.() || bc.identity?.getAddress?.();
        if (!me) return [];
        const aAddr = bc.util?.addressFromHashtag?.('#operator_' + String(me).slice(0, 12));
        if (!aAddr) return [];
        const rows = await bc.v2data.fetchHistoryWithData(aAddr, { fresh: true }).catch(() => []);
        const m = new Map();
        for (const row of rows) {
          const svc = _parseSvc(row.op_return);
          if (!svc || !/^[\w.:-]{1,64}$/.test(svc.id || '')) continue;
          // The anchor is open to everybody, so the record itself must prove its author: the operator key it names, or this
          // wallet. And only a web address may become a link in the dashboard.
          let signer = null;
          try { signer = await bc.txEnvelope.provenSender(await bc.v2data.fetchTx(row.tx_hash || row.txid)); } catch { continue; }
          if (!signer || (signer !== svc.operatorAddr && signer !== me)) continue;
          if (svc.url && !/^(https?|wss?):\/\//i.test(svc.url)) svc.url = '';
          m.set(svc.id, { ...svc, txid: row.tx_hash || row.txid || '', ts: row.time || svc.ts || 0 });
        }
        return [...m.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0));
      },
      async serviceStatus(svc) {
        const out = { id: svc.id, alive: null, liveness: null, health: null, stats: null, ping: null };
        if (svc.livenessAddr) {
          try { const u = await bc.v2data.wocGet('/address/' + svc.livenessAddr + '/unspent', { fresh: true }); out.liveness = Array.isArray(u) ? u.length > 0 : null; } catch {}
        }
        if (svc.url) {
          // Unified probe first: role-aware, does a real WS handshake for wss://
          // relays — the old bare fetch(base+'/health') was a guaranteed false
          // «unreachable» for any wss URL (plan Part A item 2).
          const p = await _probe(svc, { fresh: true }).catch(() => null);
          if (p) out.ping = { alive: p.alive, latencyMs: p.latencyMs, via: p.via, freshnessSec: p.freshnessSec };
          if (/^https?:/i.test(svc.url)) {
            const base = svc.url.replace(/\/+$/, '');
            try { const r = await fetch(base + '/health', { cache: 'no-store' }); if (r.ok) out.health = await r.json(); } catch {}
            try { const r = await fetch(base + '/stats',  { cache: 'no-store' }); if (r.ok) out.stats  = await r.json(); } catch {}
          }
        }
        // any positive signal → alive; else any negative signal → dead; else unknown
        out.alive = (out.health?.ok === true || out.ping?.alive === true || out.liveness === true) ? true
                  : (out.ping?.alive === false || out.liveness === false) ? false
                  : null;
        return out;
      },
      // Spend the liveness-coin (reuses bc.hosts host_stop executor via meta.hostId) → kills it <1s.
      async stopService(svc) {
        if (!svc?.id) throw new Error('stopService needs svc.id');
        const rec = ['HOST_STOP', svc.id, 'operator-stop', Date.now()].join('|');
        return bc.outbox.addDraft({
          label: 'Stop service: ' + (svc.label || svc.id), type: 'tx', record: rec,
          anchors: svc.livenessAddr ? [] : ['#HOSTS'],
          plannedActionKind: svc.livenessAddr ? 'host_stop' : null,
          sats: 0, source: 'net', step: 'svc:stop',
          meta: { hostId: svc.id, livenessAddr: svc.livenessAddr || null, reason: 'operator-stop' },
        });
      },
      async watchAnchorOnService(svc, anchor, tag = 'custom', paySats = 0) {
        if (!svc?.id || !anchor) throw new Error('watchAnchorOnService needs svc.id + anchor');
        const me = bc.wallet?.getAddress?.() || '';
        const ts = Math.floor(Date.now() / 1000);
        const rec = ['INDEXER_WATCH_ADD', svc.id, anchor, tag, me, paySats || 0, ts + 30 * 24 * 3600, ts].join('|');
        const draft = {
          label: 'Watch ' + anchor + ' @ ' + (svc.label || svc.id), type: 'tx', record: rec,
          anchors: ['#WS_ANCHORS', _idAnchor(svc.id)], sats: 0, source: 'net', step: 'svc:watch',
        };
        if (paySats > 0 && svc.operatorAddr) draft.meta = { escrowOutput: { address: svc.operatorAddr, satoshis: paySats } };
        return bc.outbox.addDraft(draft);
      },
      async unwatchAnchorOnService(svc, anchor) {
        if (!svc?.id || !anchor) throw new Error('unwatchAnchorOnService needs svc.id + anchor');
        const rec = ['WATCH_REMOVE', anchor, svc.id, Math.floor(Date.now() / 1000)].join('|');
        return bc.outbox.addDraft({
          label: 'Unwatch ' + anchor + ' @ ' + (svc.label || svc.id), type: 'tx', record: rec,
          anchors: ['#WS_ANCHORS', _idAnchor(svc.id)], sats: 0, source: 'net', step: 'svc:unwatch',
        });
      },

      /* ── Payment (Phase 5): subscribe / watch-fee / list subscribers ── */
      // One TX: SUB record + 1-sat discovery anchors + paySats payment to operator (escrowOutput).
      async subscribe(svc, opts = {}) {
        if (!svc?.id) throw new Error('subscribe needs svc.id');
        const me = bc.wallet?.getAddress?.(); if (!me) throw new Error('subscribe needs a wallet address');
        const tier = opts.tier || 'standard';
        const days = Number(opts.days || 30);
        const paySats = Math.max(0, Math.floor(opts.paySats || 0));
        const ts = Math.floor(Date.now() / 1000);
        const rec = ['SUB', svc.id, me, tier, ts + days * 24 * 3600, paySats, ts].join('|');
        const draft = {
          label: 'Subscribe ' + tier + ' @ ' + (svc.label || svc.id) + (paySats ? ' (' + paySats + ' sat)' : ''),
          type: 'tx', record: rec,
          anchors: [_idAnchor(svc.id), svc.operatorAddr].filter(Boolean),
          sats: 0, source: 'net', step: 'svc:subscribe',
        };
        if (paySats > 0 && svc.operatorAddr) draft.meta = { escrowOutput: { address: svc.operatorAddr, satoshis: paySats } };
        const d = bc.outbox.addDraft(draft);
        try { if (bc.ws?.connected && svc.operatorAddr) bc.ws.send(svc.operatorAddr, { type: 'SUB_REQ', indexerId: svc.id, subscriberAddr: me, tier, expiresAt: ts + days * 24 * 3600 }, { hint: 'sub' }); } catch {}
        return d;
      },
      async payWatchFee(svc, anchor, opts = {}) {
        return bc.net.watchAnchorOnService(svc, anchor, opts.tag || 'paid', Math.max(0, Math.floor(opts.paySats || 0)));
      },
      async listSubscribers(svc) {
        if (!svc?.id) return [];
        const aAddr = bc.util?.addressFromHashtag?.(_idAnchor(svc.id));
        if (!aAddr) return [];
        const rows = await bc.v2data.fetchHistoryWithData(aAddr, { fresh: true }).catch(() => []);
        const subs = [];
        for (const row of rows) {
          const r = row.op_return || '';
          if (!r.startsWith('SUB|')) continue;
          const f = r.split('|');
          if (f[1] !== svc.id) continue;
          subs.push({ subscriberAddr: f[2], tier: f[3], expiresAt: Number(f[4]) || 0, paySats: Number(f[5]) || 0, ts: Number(f[6]) || row.time || 0, txid: row.tx_hash || row.txid || '' });
        }
        const m = new Map();
        for (const s of subs.sort((a, b) => (a.ts || 0) - (b.ts || 0))) m.set(s.subscriberAddr, s);
        return [...m.values()];
      },

      /* ── L3/L4 verification: SPV-check a (possibly stranger's) indexer ── */
      async verifyTx(txid) {
        if (!bc.spv?.verifyTx) return { ok: false, error: 'spv unavailable' };
        return bc.spv.verifyTx(txid);
      },

      /* ── Snapshot commitment (BC_SNAP1) ──────────────────────────────────
       * Server signs payload = BC_SNAP1|kind|root|tip|count|generatedAt where
       * root = sha256(sorted unique txids joined '\n'). Verifying is local and
       * instant; a signature over a wrong root is cryptographic proof the
       * operator lied → auto-downrank material. */
      async _snapRoot(items) {
        const txids = [...new Set((items || []).map(i => String(i.txid || '').toLowerCase()).filter(t => /^[0-9a-f]{64}$/.test(t)))].sort();
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txids.join('\n')));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
      },
      // → { present, ok, addr, error } — present:false = unsigned snapshot (legacy indexers)
      async verifySnapshotSig(snap, expectedOperatorAddr) {
        const s = snap?.sig;
        if (!s || s.alg !== 'BC_SNAP1') return { present: false, ok: false, error: 'unsigned' };
        const SDK = bc.util?.sdk;
        if (!SDK?.ECDSA) return { present: true, ok: false, error: 'sdk unavailable' };
        try {
          const root = await bc.net._snapRoot(snap.items);
          if (root !== String(s.root || '').toLowerCase()) return { present: true, ok: false, error: 'root mismatch — items ≠ signed set' };
          const pubKey = SDK.PublicKey.fromString(s.pub);
          const addr = pubKey.toAddress().toString();
          if (addr !== s.addr) return { present: true, ok: false, error: 'pub↛addr' };
          if (expectedOperatorAddr && addr !== expectedOperatorAddr) return { present: true, ok: false, addr, error: 'signer ≠ registered operator' };
          const payload = `BC_SNAP1|${snap.kind}|${root}|${snap.tip ?? ''}|${(snap.items || []).length}|${snap.generatedAt}`;
          const msgHash = SDK.Hash.sha256(payload);
          const sigObj = SDK.Signature.fromDER(s.sig, 'hex');
          const ok = SDK.ECDSA.verify(new SDK.BigNumber(msgHash), sigObj, pubKey);
          return { present: true, ok: !!ok, addr, error: ok ? null : 'bad signature' };
        } catch (e) { return { present: true, ok: false, error: e?.message || 'verify failed' }; }
      },

      /* ── BC_SNAP2 / BC_DETAIL1 — подпись СОСТОЯНИЯ (аудит Flows 2026-09-19, F8; решение D5) ──────────────────────────────────────────────────────
       * BC_SNAP1 подписывает только набор txid: подмена статуса рана / владельца / назначений после подписи проходила как {ok:true}. sig2 подписывает ещё и
       * stateRoot = sha256(canonicalJson({workflows,runs,actorSteps,assignments})); detail-файл — sha256(canonicalJson(detail без sig)). Та же канонизация, что в
       * infra/lib/snapshot-sign.mjs (canonicalJson повторяет JSON.stringify: undefined пропускается, ключи по возрастанию). expectedOperatorAddr — из INDEXER_REG. */
      _canonicalJson(v) {
        if (v === null || typeof v !== 'object') return JSON.stringify(v);
        if (Array.isArray(v)) return '[' + v.map(x => (x === undefined || typeof x === 'function' ? 'null' : bc.net._canonicalJson(x))).join(',') + ']';
        return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined && typeof v[k] !== 'function').map(k => JSON.stringify(k) + ':' + bc.net._canonicalJson(v[k])).join(',') + '}';
      },
      async _sha256Hex(str) {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
      },
      async _verifyDigestSig(s, payload, expectedOperatorAddr) {
        const SDK = bc.util?.sdk;
        if (!SDK?.ECDSA) return { present: true, ok: false, error: 'sdk unavailable' };
        const pubKey = SDK.PublicKey.fromString(s.pub);
        const addr = pubKey.toAddress().toString();
        if (addr !== s.addr) return { present: true, ok: false, error: 'pub↛addr' };
        if (expectedOperatorAddr && addr !== expectedOperatorAddr) return { present: true, ok: false, addr, error: 'signer ≠ registered operator' };
        const ok = SDK.ECDSA.verify(new SDK.BigNumber(SDK.Hash.sha256(payload)), SDK.Signature.fromDER(s.sig, 'hex'), pubKey);
        return { present: true, ok: !!ok, addr, error: ok ? null : 'bad signature' };
      },
      async verifySnapshotSig2(snap, expectedOperatorAddr) {
        const s = snap?.sig2;
        if (!s || s.alg !== 'BC_SNAP2') return { present: false, ok: false, error: 'no state signature' };
        try {
          const root = await bc.net._snapRoot(snap.items);
          if (root !== String(s.root || '').toLowerCase()) return { present: true, ok: false, error: 'root mismatch — items ≠ signed set' };
          const state = {}; for (const k of ['workflows', 'runs', 'actorSteps', 'assignments']) state[k] = snap[k] ?? null;
          const stateRoot = await bc.net._sha256Hex(bc.net._canonicalJson(JSON.parse(JSON.stringify(state))));
          if (stateRoot !== String(s.stateRoot || '').toLowerCase()) return { present: true, ok: false, error: 'state mismatch — runs/assignments/definitions ≠ signed state' };
          return await bc.net._verifyDigestSig(s, `BC_SNAP2|${snap.kind}|${root}|${snap.tip ?? ''}|${(snap.items || []).length}|${snap.generatedAt}|${stateRoot}`, expectedOperatorAddr);
        } catch (e) { return { present: true, ok: false, error: e?.message || 'verify failed' }; }
      },
      async verifyDetailSig(detail, expectedOperatorAddr) {
        const s = detail?.sig;
        if (!s || s.alg !== 'BC_DETAIL1') return { present: false, ok: false, error: 'unsigned' };
        try {
          const { sig: _drop, ...body } = detail;
          const digest = await bc.net._sha256Hex(bc.net._canonicalJson(JSON.parse(JSON.stringify(body))));
          if (digest !== String(s.digest || '').toLowerCase()) return { present: true, ok: false, error: 'content mismatch — detail ≠ signed digest' };
          return await bc.net._verifyDigestSig(s, `BC_DETAIL1|${detail.wfId}|${digest}`, expectedOperatorAddr);
        } catch (e) { return { present: true, ok: false, error: e?.message || 'verify failed' }; }
      },

      /* ── Completeness spot-check (anti-censorship) ───────────────────────
       * Existence sampling can't catch OMITTED records. The anchor model makes
       * completeness checkable: the canonical record list for an anchor IS the
       * address history. Pull recent history for the snapshot's anchors and
       * require those txids to appear in the snapshot (records newer than the
       * snapshot's generatedAt are excused). Suspects are re-fetched to confirm
       * they actually carry a parseable record before being called censored. */
      async verifyCoverage(snap, opts = {}) {
        const anchors = (snap?.anchors || []).slice(0, opts.maxAnchors || 2);
        if (!anchors.length) return { ok: false, error: 'no anchors in snapshot' };
        const inSnap = new Set((snap.items || []).map(i => String(i.txid || '').toLowerCase()));
        const genAt = Number(snap.generatedAt) || 0;
        let checked = 0; const missing = [];
        for (const tag of anchors) {
          const addr = bc.util?.addressFromHashtag?.(tag);
          if (!addr) continue;
          const hist = await bc.v2data.fetchHistory(addr, { fresh: true }).catch(() => []);
          const recent = (Array.isArray(hist) ? hist : []).filter(h => (h.height || 0) > 0).slice(0, opts.perAnchor || 20);
          for (const row of recent) {
            const txid = String(row.tx_hash || row.txid || '').toLowerCase();
            if (!txid) continue;
            checked++;
            if (inSnap.has(txid)) continue;
            if (missing.length >= 3) continue;               // cap the expensive re-fetch path
            const tx = await bc.v2data.fetchTx(txid, { fresh: false }).catch(() => null);
            const hasRec = (tx?.vout || []).some(v => {
              const asm = v.scriptPubKey?.asm || '';
              if (!asm.includes('OP_RETURN')) return false;
              const dec = bc.v2data._decodeOpReturn?.(asm);
              return dec && dec.includes('|');
            });
            const txTime = Number(tx?.time) || 0;
            if (hasRec && (!genAt || !txTime || txTime < genAt - 300)) missing.push({ txid, anchor: tag });
          }
        }
        return { ok: !missing.length, checked, missing, coverage: checked ? (checked - missing.length) / checked : 0 };
      },

      /* ── Задача B follow-up (аудит Flows 2026-09-19, сценарий (d), решение
       * владельца 2026-09-22 «выполняй») ──────────────────────────────────
       * F8/sig2 доказывает только «подписано тем же ключом, что в собственной
       * регистрации провайдера» — НЕ «содержимое честное». Зарегистрированный,
       * но злонамеренный оператор может подписать сам себе ложное состояние
       * (например покрасить failed→done) — sig2 такое пропустит (см.
       * local-test/flows-rogue-indexer-test.mjs, сценарий d).
       *
       * Это НЕ криптографически строгое закрытие риска (подписант самих
       * WF_RUN-записей ЗДЕСЬ не проверяется — отдельная, более дорогая
       * работа), а поднятие цены лжи: провайдеру пришлось бы ТАКЖЕ подделать
       * правдоподобные WF_RUN-брэдкрабы НА ЦЕПИ (`#wf_<wfId12>`), согласованные
       * с тем, что он утверждает в снимке — не только подписать один JSON.
       * Выборочно (по умолчанию 2 рана из ВСЕХ терминальных — случайная
       * выборка, не всегда первые N, иначе имеет смысл соврать только про
       * «непроверяемые» позиции), только терминальные `done`/`failed`/`killed`
       * (WF_RUN_TERMINAL, infra/lib/wf-run-status.mjs) — дешевле всего
       * проверить: должны быть WF_RUN-крошки с тем же финальным статусом.
       * Сеть подвела на одном ране → не считается несовпадением (checked не
       * растёт для него), только реальное расхождение или полное отсутствие
       * записей при заявленном `done`/`failed` — расхождение. */
      async verifyRunsSample(snap, opts = {}) {
        const N = Math.max(0, opts.sampleN ?? 2);
        const entries = [];
        for (const wfId of Object.keys(snap?.runs || {})) {
          for (const runId of Object.keys(snap.runs[wfId] || {})) {
            const status = snap.runs[wfId][runId]?.lastStatus;
            if (status === 'done' || status === 'failed' || status === 'killed') entries.push({ wfId, runId, status });
          }
        }
        if (!N || !entries.length) return { ok: true, checked: 0, mismatches: [] };
        for (let i = entries.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1));[entries[i], entries[j]] = [entries[j], entries[i]]; }
        const picks = entries.slice(0, N);
        const mismatches = []; let checked = 0;
        for (const { wfId, runId, status } of picks) {
          try {
            const addr = bc.util?.addressFromHashtag?.('#wf_' + String(wfId).slice(0, 12));
            if (!addr) continue;
            const hist = await bc.v2data.fetchHistory(addr, { fresh: true }); // НЕ глотать здесь — сбой сети должен уйти во внешний catch, не притвориться «записей нет»
            let lastStepIdx = -1, chainStatus = null, sawAny = false;
            // The newest 150: the history goes from old to new, and until 2026-12-31 this took the first 60, so a run of a busy
            // flow was "not on the chain" and an honest snapshot was thrown away. What was not read is not a disagreement.
            const rows = (Array.isArray(hist) ? hist : []).slice(-150); let unread = rows.length < (hist || []).length;
            for (const row of rows) {
              const txid = String(row.tx_hash || row.txid || ''); if (!txid) continue;
              let rec = null;
              try {
                if (bc.txRecords) rec = (await bc.txRecords(txid)).records.find(r => r.startsWith('WF_RUN|')) || null;
                else {
                  const tx = await bc.v2data.fetchTx(txid, { fresh: false }); if (!tx) throw new Error('unread');
                  const asm = (tx.vout || []).find(v => (v.scriptPubKey?.asm || '').includes('OP_RETURN'))?.scriptPubKey?.asm;
                  rec = asm ? bc.v2data._decodeOpReturn?.(asm) : null;
                }
              } catch { unread = true; }
              if (!rec) continue;
              const p = rec.split('|');
              if (p[0] !== 'WF_RUN' || p[1] !== wfId || p[2] !== runId) continue;
              sawAny = true;
              const stepIdx = Number(p[3]) || 0;
              if (stepIdx >= lastStepIdx) { lastStepIdx = stepIdx; chainStatus = p[4] || null; }
            }
            if (unread && chainStatus !== status) continue;
            checked++;
            if (!sawAny) { mismatches.push({ wfId, runId, claimed: status, chain: null, reason: 'snapshot claims a terminal status but chain has no WF_RUN breadcrumb for this run at all' }); continue; }
            if (chainStatus !== status) mismatches.push({ wfId, runId, claimed: status, chain: chainStatus, reason: 'snapshot lastStatus disagrees with the last on-chain WF_RUN breadcrumb' });
          } catch { /* сеть подвела — не считаем несовпадением, просто не проверили */ }
        }
        return { ok: !mismatches.length, checked, mismatches };
      },

      // Sample N items → SPV (existence) + signature (commitment) + coverage (completeness).
      async verifyIndexer(svc, sampleN = 3) {
        const base = String(svc?.url || '').replace(/\/+$/, '');
        if (!base) return { ok: false, error: 'no url' };
        let kind = svc.kind;
        if (!kind) { try { const r = await fetch(base + '/health'); if (r.ok) kind = (await r.json()).kind; } catch {} }
        // Registrations carry a kinds/anchors csv — a multi-kind indexer (e.g. the
        // production public-index) has no single /health kind, but any declared
        // kind works as the snapshot to sample. Skip #geo_/svc: entries.
        if (!kind) kind = (svc?.anchors || [])
          .map(a => String(a).replace(/^#/, '').toLowerCase().trim())
          .find(a => /^[a-z0-9_-]{2,24}$/.test(a) && !a.startsWith('geo_') && !a.startsWith('svc:'));
        kind = kind || 'custom';
        let snap;
        try { const r = await fetch(base + '/public-index/snapshot/' + kind, { cache: 'no-store' }); snap = r.ok ? await r.json() : null; }
        catch (e) { return { ok: false, error: 'fetch: ' + e.message }; }
        const items = (snap?.items || []).filter(i => /^[0-9a-f]{64}$/i.test(i.txid || ''));
        if (!items.length) return { ok: false, error: 'no verifiable items' };
        const pool = items.slice(), picks = [];
        for (let i = 0; i < Math.min(sampleN, pool.length); i++) picks.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
        const results = [];
        for (const it of picks) { const v = await bc.net.verifyTx(it.txid); results.push({ txid: it.txid, ok: !!v.ok }); }
        const passed = results.filter(r => r.ok).length;
        const sig = await bc.net.verifySnapshotSig(snap, svc.operatorAddr).catch(e => ({ present: false, ok: false, error: e?.message }));
        const coverage = await bc.net.verifyCoverage(snap).catch(e => ({ ok: false, error: e?.message }));
        const spvOk = passed === results.length;
        return {
          ok: spvOk && (sig.present ? sig.ok : true) && (coverage.ok !== false || !coverage.checked),
          sampled: results.length, passed, score: results.length ? passed / results.length : 0, results,
          sig, coverage,
        };
      },

      /* ── Trust API (plan Part B) — persisted verify verdicts + blacklist ── */
      getTrust(id) { return _trustLoad()[id] || null; },
      listTrust() { return { ..._trustLoad() }; },
      // Manual override (UI «trust anyway» / «mark bad»); manual:true marks it as
      // an operator decision so a later background verify explains, not surprises.
      setBlacklisted(id, flag = true) { if (!id) return false; _setTrust(id, { blacklisted: !!flag, manual: true }); return true; },
      // Full verify (3 SPV samples) that PERSISTS the verdict through the same
      // proof-aware rules as the background auto-verify. UI buttons use this
      // instead of raw verifyIndexer so results stick across sessions.
      async verifyProvider(layer, id, opts = {}) {
        const p = _all(layer || 'index').find(x => x.id === id);
        if (!p) return { ok: false, error: 'unknown provider' };
        let v;
        try { v = await bc.net.verifyIndexer(p, opts.sampleN || 3); }
        catch (e) { v = { ok: false, error: e?.message || 'verify failed' }; }
        _applyVerdict(p.id, v);
        return v;
      },

      /* ── Operator-advertised pricing (plan Part C) ────────────────────────
       * Live source of truth: GET /health → { sub: { priceSatsDay, … } } — the
       * operator can re-price without re-registering. Fallback: the optional
       * price field of the INDEXER_REG record captured at discovery. Payment
       * stays a support/priority tier — free tier is never gated (the data is
       * on-chain; an indexer is an accelerator, not a paywall). */
      async servicePricing(svc) {
        let health = null;
        if (svc?.url && /^https?:/i.test(svc.url)) {
          try { const r = await _fetchJson(String(svc.url).replace(/\/+$/, '') + '/health', 4000); if (r.ok) health = r.body; } catch {}
        }
        const sub = (health && typeof health.sub === 'object' && health.sub) || {};
        const priceSatsDay = Math.max(0, Number(sub.priceSatsDay ?? svc?.priceSatsDay ?? 0) || 0);
        // Фаза G2 — per-run price (e.g. svc:workflow-runner's priced WF_CTRL
        // add), a distinct one-shot-action model from the day/subscription
        // tariff above. These runners don't use paid.mjs's nested sub:{} shape
        // — /health carries priceSatsRun/priceOperatorAddr at the top level.
        const priceSatsRun = Math.max(0, Number(health?.priceSatsRun ?? svc?.priceSatsRun ?? 0) || 0);
        return {
          priceSatsDay,
          priceSatsRun,
          watchMinSats: Math.max(0, Number(sub.watchMinSats || 0) || 0),
          tiers: sub.tiers || null,
          perks: sub.perks || null,
          operatorAddr: sub.operatorAddr || health?.priceOperatorAddr || svc?.operatorAddr || null,
          premiumAnchors: Number(sub.premiumAnchors || 0) || 0,
          source: health?.sub ? 'health' : (health && 'priceSatsRun' in health ? 'health' : ((svc?.priceSatsDay || svc?.priceSatsRun) ? 'record' : 'none')),
        };
      },

      /* Фаза 1.2 (2026-08-09, docs/plans/flows-executor-honesty-plan-2026-08-09.md)
       * — reads the SAME /health this file already fetches for servicePricing,
       * but the `capabilities` block (infra/workflow-runner/server.mjs,
       * Фаза 1.1) instead of the price fields. Runner picker + preflight both
       * need this to answer "what will this specific runner actually
       * execute", not just "what does it cost" — servicePricing alone lets a
       * free runner that pauses every money-adjacent step rank ABOVE one that
       * costs sats but actually finishes the board, which is backwards.
       * Cached in the SAME 60s _healthCache servicePricing/coverage already
       * use (own `::cap` key suffix so the three don't collide) — one more
       * ad-hoc cache object would be the third pattern this file already
       * has too many of.
       * Returns `null` for "couldn't reach this runner right now" — NEVER an
       * all-false object. Those are different claims: an offline runner
       * might support everything once it's back; a reachable one that
       * genuinely declares nothing (old /health, pre-Фаза-1.1) is a
       * different, rarer case a caller may want to treat differently too —
       * `cap === null` covers both without pretending to distinguish them
       * further than "no data available right now". */
      async serviceCapabilities(svc) {
        const url = typeof svc === 'string' ? svc : svc?.url;
        if (!url || !/^https?:/i.test(url)) return null;
        const key = url.replace(/\/+$/, '') + '::cap';
        const hit = _healthCache[key];
        if (hit && Date.now() - hit.ts < 60_000) return hit.data;
        let health = null;
        try {
          const r = await _fetchJson(url.replace(/\/+$/, '') + '/health', 4000);
          if (r.ok && r.body && typeof r.body === 'object') health = r.body;
        } catch {}
        if (!health) return null; // unreachable — not the same claim as "capable of nothing"
        const cap = (health.capabilities && typeof health.capabilities === 'object') ? { ...health.capabilities } : null;
        _healthCache[key] = { ts: Date.now(), data: cap };
        _healthCache[url.replace(/\/+$/, '') + '::raw'] = { ts: Date.now(), data: health };
        return cap;
      },

      /* Фаза F1 (docs/plans/flows-product-repositioning-plan-2026-08-20.md) —
       * the WHOLE /health body, not just its `capabilities` sub-object.
       *
       * serviceCapabilities() above returns `health.capabilities`, which was
       * enough while every capability was a boolean. It is not enough for a
       * preflight that has to answer "can this runner pay THIS step": the
       * per-transaction payout cap, the funding requirement, the contract
       * allowlists and the normalised `capabilitiesV2` block all live at the
       * TOP level of /health, outside `capabilities`. A caller that only sees
       * `capabilities` can read "payment: true" and still be wrong about
       * whether a 5000-sat payout will go through.
       *
       * Same contract as serviceCapabilities: `null` means "could not reach
       * it", never "it can do nothing". Shares the same 60s cache. */
      async serviceHealthRaw(svc) {
        const url = typeof svc === 'string' ? svc : svc?.url;
        if (!url || !/^https?:/i.test(url)) return null;
        const key = url.replace(/\/+$/, '') + '::raw';
        const hit = _healthCache[key];
        if (hit && Date.now() - hit.ts < 60_000) return hit.data;
        let health = null;
        try {
          const r = await _fetchJson(url.replace(/\/+$/, '') + '/health', 4000);
          if (r.ok && r.body && typeof r.body === 'object') health = r.body;
        } catch {}
        if (!health) return null;
        _healthCache[key] = { ts: Date.now(), data: health };
        if (health.capabilities && typeof health.capabilities === 'object') {
          _healthCache[url.replace(/\/+$/, '') + '::cap'] = { ts: Date.now(), data: { ...health.capabilities } };
        }
        return health;
      },

      /* Coverage/freshness card source (plan B1/B5): fetch + cache an INDEX
       * provider's /health (capabilities block). 60s cache; returns null when
       * unreachable so the panel falls back to the last snapshot's self-describe.
       * Distinct from serviceHealth(kind,id) above (that probes app-svc workers). */
      async coverage(svc, opts = {}) {
        const url = typeof svc === 'string' ? svc : svc?.url;
        if (!url || !/^https?:/i.test(url)) return null;
        // The builtin index provider IS the prod fleet at 1bitclaw.com — its /health
        // 302-redirects to the SPA (plan F1), so never probe /health for it; route
        // straight to the public-index API on _BC_API_ORIGIN.
        const builtin = (typeof svc === 'object' && !!svc.builtin) ||
                        /^https?:\/\/(?:www\.)?1bitclaw\.com\/?$/i.test(url);
        const kind = opts.kind || null;
        const key = url.replace(/\/+$/, '') + (kind ? '::' + kind : '');
        const hit = _healthCache[key];
        if (hit && !opts.fresh && Date.now() - hit.ts < 60_000) return hit.data;

        // Path 1 — real /health capabilities block (a self-hosted generic
        // infra/indexer/server.mjs). Skipped for the builtin fleet (no /health).
        if (!builtin) {
          try {
            const r = await _fetchJson(url.replace(/\/+$/, '') + '/health', 4000);
            if (r.ok && r.body && typeof r.body === 'object') {
              const data = _covFromHealth(r.body);
              _healthCache[key] = { ts: Date.now(), data };
              return data;
            }
          } catch {}
        }

        // Path 2 (plan F1) — public-index-api fallback. GET /public-index/health
        // lists the served kinds (its `routes`); GET /public-index/status/<kind>
        // gives the (bespoke) tip/count/freshness/signed, folded by _covNormStatus.
        // Used for the builtin fleet and any provider whose /health wasn't JSON.
        try {
          const base = (builtin ? (_BC_API_ORIGIN || '') : url.replace(/\/+$/, '')) + '/public-index';
          const data = _covFromHealth(null);   // zeroed template of the render shape
          if (!kind) {
            const h = await _fetchJson(base + '/health', 4000).catch(() => null);
            const routes = Array.isArray(h?.body?.routes) ? h.body.routes : [];
            const set = new Set();
            for (const rt of routes) { const m = /^\/(?:snapshot|status)\/(.+)$/.exec(String(rt || '')); if (m) set.add(m[1]); }
            data.kinds = [...set];
          }
          // One /status probe for tip+freshness: the requested kind, or a busy
          // representative (market) for the aggregate builtin row.
          const statusKind = kind || (data.kinds.includes('market') ? 'market' : data.kinds[0]) || 'market';
          const st = await _fetchJson(base + '/status/' + statusKind, 4000).catch(() => null);
          if (st && st.body && typeof st.body === 'object' && st.body.ok !== false) {
            const norm = _covNormStatus(st.body);
            data.generatedAt = norm.generatedAt;
            data.tip = norm.tip;
            if (kind) { data.count = norm.count; data.signed = norm.signed; data.kinds = [statusKind]; }
          }
          if (!data.kinds.length && !data.generatedAt && data.tip == null) return null;
          _healthCache[key] = { ts: Date.now(), data };
          return data;
        } catch { return null; }
      },

      /* ── Geo-sharded indexer routing (plan Part D) ────────────────────────
       * A regional operator registers INDEXER_REG with anchors like
       * `#geo_u33d` (geohash prefix; address = bc.util.geoAnchor(prefix),
       * method B). Given the caller's geohash, pick the discovered provider
       * with the LONGEST matching declared prefix — verified beats unknown,
       * blacklisted is excluded. Returns null when nothing fits → the caller
       * keeps the global provider: regional is an accelerator, never the only
       * source (fallback guaranteed, plan Part D item 4). */
      GEO_ANCHOR_RE: /^#geo_([0-9b-hjkmnp-z]{1,10})$/i,
      geoAnchorTag(prefix) {
        const p = String(prefix || '').toLowerCase().trim();
        return p ? '#geo_' + p : null;
      },
      getIndexProviderFor(kind, geoPrefix) {
        // Per-kind pin wins over geo routing (plan B2 — previously `kind` was
        // ignored here; now an explicit pin for this kind short-circuits).
        if (kind) {
          const pin = _load().index?.perKind?.[kind];
          if (pin) { const p = _all('index').find(x => x.id === pin && !x.trust?.blacklisted && x.url); if (p) return p; }
        }
        const gh = String(geoPrefix || '').toLowerCase().trim();
        if (!gh) return null;
        let best = null, bestScore = -1;
        for (const p of _all('index')) {
          if (p.trust?.blacklisted || !p.url || _cbOpen(p.id)) continue;
          for (const a of (p.anchors || [])) {
            const m = bc.net.GEO_ANCHOR_RE.exec(String(a).trim());
            if (!m) continue;
            const pre = m[1].toLowerCase();
            if (!gh.startsWith(pre)) continue;
            // longest prefix wins; verified breaks ties; then registration recency
            const score = pre.length * 100 + (p.trust?.verified ? 10 : 0) + Math.min(9, (p.ts || 0) / 1e9);
            if (score > bestScore) { bestScore = score; best = p; }
          }
        }
        return best;
      },

      /* ── Tag-specialized indexer routing (map-geo-tag plan § 1.7) ─────────
       * A tag operator registers INDEXER_REG with anchors like `#tag_gas-station`
       * (address = bc.util.tagAnchor(name), method B) or `#tag_<name>@<geoPfx>`
       * (tagGeoAnchor). Same trust ladder as geo providers: verified beats
       * unknown, blacklisted is excluded, and null means «use the global
       * worker → chain-scan ladder» — a tag provider is an accelerator, never
       * the only source. */
      TAG_ANCHOR_RE: /^#tag_([^@\s]+)(?:@([0-9a-z]+))?$/i,
      getTagProvider(tag) {
        const t = bc.util?.normalizeTag ? bc.util.normalizeTag(tag) : String(tag || '').toLowerCase().trim();
        if (!t) return null;
        let best = null, bestScore = -1;
        for (const p of _all('index')) {
          if (p.trust?.blacklisted || !p.url || _cbOpen(p.id)) continue;
          for (const a of (p.anchors || [])) {
            const m = bc.net.TAG_ANCHOR_RE.exec(String(a).trim());
            if (!m) continue;
            const name = bc.util?.normalizeTag ? bc.util.normalizeTag(m[1]) : m[1].toLowerCase();
            if (name !== t) continue;
            const score = (p.trust?.verified ? 10 : 0) + Math.min(9, (p.ts || 0) / 1e9);
            if (score > bestScore) { bestScore = score; best = p; }
          }
        }
        return best;
      },

      /* ── Signed request for premium snapshots (reuses UMS AUTH: ECDSA over sha256(addr:ts)) ── */
      _signRequest() {
        const wif = bc.wallet?.getWif?.(); const SDK = bc.util?.sdk;
        if (!wif || !SDK?.PrivateKey) return null;
        try {
          const privKey = SDK.PrivateKey.fromWif(wif);
          const addr = privKey.toAddress().toString();
          const ts = Math.floor(Date.now() / 1000);
          const msgHash = SDK.Hash.sha256(addr + ':' + ts);
          const sig = SDK.ECDSA.sign(new SDK.BigNumber(msgHash), privKey).toDER('hex');
          const pub = privKey.toPublicKey().toDER('hex');
          return { addr, ts, sig, pub };
        } catch { return null; }
      },
      async premiumSnapshot(svc, kind) {
        const base = String(svc?.url || '').replace(/\/+$/, ''); if (!base) throw new Error('no url');
        const k = kind || svc.kind || 'custom';
        const a = bc.net._signRequest();
        let url = base + '/public-index/snapshot/' + k;
        if (a) url += `?addr=${encodeURIComponent(a.addr)}&ts=${a.ts}&sig=${a.sig}&pub=${a.pub}`;
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      },
    };
  }

// ── Versioned sibling-module script URLs (2026-07-18) ──────────────────────
// /modules/*.js is served immutable (max-age=1y, deploy/_headers) and is only
// safe to fetch with the ?v=<hash10> cache-buster. liquid_fast covers its own
// module loads; this helper covers modules that lazy-load SIBLING scripts
// (scrypt-lib, contract-workflow, adapters…), which used to inject bare URLs
// and could pin a year-stale copy in the browser HTTP cache.
// Returns: '?v=<hash10>' when the file is in its manifest; '' when the
// manifest is unavailable or the file is a root module not listed (fail-open,
// bare URL); null when an adapter-dir manifest exists and definitively lacks
// the file (caller should SKIP — probing it 404s as text/html and sprays
// "Refused to execute" console errors).
if (typeof window !== 'undefined' && !window.__bcModVer) {
  // ⚠ 2026-08-10 — MEASURED, NOT ASSUMED: on the production zone this suffix is
  // NOT sufficient on its own. Browser-measured (docs/reviews/chrome-measurements-
  // 2026-08-10.md): immediately after a correct deploy, `/modules/shell.js?v=311695a26d`
  // returned a body whose real sha256 was `bbc201d2bf…` — the hash IN the URL and
  // the hash OF the response disagreed, because Cloudflare's edge cache key for
  // /modules/*.js on this zone ignores the query string while _headers sets
  // `max-age=31536000, immutable`. A fresh `?v=` value therefore HITs a stale
  // entry instead of missing it.
  //
  // What this suffix DOES still buy: it is a distinct URL to the BROWSER cache,
  // so a returning visitor is not pinned to a year-old copy — that half works.
  // What it does NOT buy: freshness at the edge. Until the zone's Cache Rules are
  // fixed (or module files move to hash-in-path names), every module deploy needs
  // an explicit Cloudflare purge, and check-deploy.mjs's edge-cache step is what
  // says whether you forgot. Do not treat a green `?v=` fetch as proof a deploy
  // is live — that exact false green is what hid this for months and is the most
  // likely explanation for the mindmap.js 2026-07-08 "deployed but never reached
  // real users" incident.
  window.__bcModVer = (function () {
    const man = {}; // manifest URL → Promise<files-map|null>
    const load = (url) => man[url] || (man[url] = fetch(url, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => (j && j.files ? j.files : null))
      .catch(() => null));
    return async function (src) {
      const m = String(src).match(/^\/modules\/(?:(scrypt-adapters2?)\/)?([^/?]+)$/);
      if (!m) return '';
      const [, dir, file] = m;
      const files = await load(dir ? `/modules/${dir}/_integrity.json` : '/_integrity.json');
      if (!files) return '';
      const hash = files[file];
      if (!hash) return dir ? null : '';
      return '?v=' + String(hash).slice(0, 10);
    };
  })();
}

// BUG #11 (52-long-tour-bugs.md): scrypt-lib.js is only ever fetched by
// contracts.js's own ensureScryptLib() — a module that is itself lazy-loaded
// and only mounts when the user opens the Smart Contracts tab. Two OTHER
// call sites gate on `typeof window.__v3ScryptExecuteDraft === 'function'`
// (the global scrypt-lib.js sets at its own bottom, line ~23160) with no
// load attempt of their own: this file's _broadcastItem autoprocess path
// below, and shell.js's scrypt_contract_action broadcast-button handler.
// Both used to just fail with "unavailable — open scrypt-lib first" the
// instant a user tried to auto-process or manually broadcast a sCrypt draft
// without ever having visited Smart Contracts in that page session — even
// though nothing else about the draft was actually broken. Single shared
// loader (core.js loads before shell.js/contracts.js, so `window` is the
// natural place for it) mirroring contracts.js's ensureScryptLib() /
// shell.js's _loadGuardModule() explicit-<script>-tag + ?v= cache-buster
// pattern, so there's exactly one fetch no matter which caller hits it first.
if (typeof window !== 'undefined' && !window.__bcEnsureScryptLib) {
  let _scryptLibLoadPromise = null;
  // BUG #38 (52-long-tour-bugs.md): fetching the <script> tag alone leaves
  // window.bc_scrypt_lib._bc === null — contracts.js's own mount() is the
  // ONLY place that ever calls lib.init(bc), which is what sets _bc.
  // gateSpendExecution()'s very first line (scrypt-lib.js, `service?._bc`,
  // ~3 call sites) throws "bc.scrypt not initialized" synchronously against
  // a null _bc, so every scrypt_contract_action broadcast attempted from
  // this loader (Outbox retry, autoprocess) still failed even after this
  // BUG #11 fix loaded the script — same class of bug, a gate one layer
  // deeper. init() just re-verifies/reloads the cached adapter registry
  // (loadRegistry/verifyOrPinAdapterHash/loadCustomAdaptersFromStorage) —
  // idempotent and safe to call again even if Smart Contracts already ran
  // it once in this tab.
  const _ensureInit = (lib, bc) => {
    if (!lib || !bc || lib._bc) return lib;
    return Promise.resolve(lib.init(bc)).then(() => lib).catch(() => lib);
  };
  // N-06 fix (flows-combined-review-2026-08-29) — this was the loader
  // family's last unverified member: a bare `s.src = '/modules/scrypt-lib.js'`
  // script tag, no verifyModuleIntegrity call at all — meaning the gate that
  // checks every OTHER adapter's integrity was itself loading ungated, on the
  // exact path (Outbox autoprocess / manual broadcast) that decides whether a
  // sCrypt draft's script gets executed. It also detected an in-flight load
  // by `script[src*="scrypt-lib.js"]`, while the three siblings fixed under
  // P1-13 (mindmap.js's _ensureScryptLib, contracts.js's ensureScryptLib,
  // wf-invite.js's _wfiEnsureScryptLib) mark theirs with `data-bc-loader`,
  // set only AFTER fetch — the two families couldn't see each other's loads,
  // so a caller landing here while one of them was mid-fetch could trigger a
  // second fetch+eval of the 1.5MB module, and the second eval re-creates
  // window.bc_scrypt_lib from scratch, losing any adapters already installed
  // on the first copy. Brought in line with the other three: fetch-as-text +
  // verifyModuleIntegrity + eval, same `data-bc-loader` marker, one promise.
  window.__bcEnsureScryptLib = function (bc) {
    if (window.bc_scrypt_lib) return Promise.resolve(_ensureInit(window.bc_scrypt_lib, bc));
    if (_scryptLibLoadPromise) return _scryptLibLoadPromise.then(lib => _ensureInit(lib, bc));
    const FILE = 'scrypt-lib.js';
    _scryptLibLoadPromise = (async () => {
      const existing = document.querySelector('script[data-bc-loader="scrypt-lib.js"]');
      if (existing) {
        return new Promise((resolve) => {
          const t0 = Date.now();
          const poll = () => {
            if (window.bc_scrypt_lib || Date.now() - t0 > 8000) { resolve(window.bc_scrypt_lib || null); return; }
            setTimeout(poll, 100);
          };
          poll();
        });
      }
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
        console.warn('[core] scrypt-lib.js failed to load:', e && e.message);
        return null;
      }
    })();
    return _scryptLibLoadPromise.then(lib => _ensureInit(lib, bc));
  };
}

// Sibling loader for window.__bc_loadScryptAdapter (contracts.js) — needed so
// buildScryptDeployTx/buildScryptDeployTxYours below can recompute a
// scrypt_deploy draft's locking script (contract+initState → adapter →
// createLockingScript) without requiring the user to have opened Smart
// Contracts first. Same lazy-load-contracts.js-purely-for-its-export pattern
// scrypt-lib.js's own ensureContractsAdapterLoader() already uses for
// gateSpendExecution's adapter auto-install — contracts.js's top-level code
// only defines functions/constants, safe to eval without mounting it.
if (typeof window !== 'undefined' && !window.__bcEnsureContractsAdapterLoader) {
  let _p = null;
  window.__bcEnsureContractsAdapterLoader = function () {
    if (typeof window.__bc_loadScryptAdapter === 'function') return Promise.resolve();
    if (_p) return _p;
    _p = new Promise((resolve) => {
      const existing = document.querySelector('script[src*="/modules/contracts.js"]');
      if (existing) {
        const t0 = Date.now();
        const poll = () => {
          if (typeof window.__bc_loadScryptAdapter === 'function' || Date.now() - t0 > 8000) { resolve(); return; }
          setTimeout(poll, 100);
        };
        poll();
        return;
      }
      Promise.resolve(window.__bcModVer?.('/modules/contracts.js') ?? '').then((ver) => {
        const s = document.createElement('script');
        s.src = '/modules/contracts.js' + (ver || '');
        s.onload = () => resolve();
        s.onerror = () => resolve();
        document.head.appendChild(s);
      });
    });
    return _p;
  };
}

// BUG #46 (52-long-tour-bugs.md): tamagotchi.js registers window.__v3TamagotchiExecuteDraft
// as a top-level side effect of the module script executing — the module's own comment
// claims this "survives unmount", but in practice the shell never re-executes that script
// once the user navigates away from /tamagotchi, so the global is gone by the time Outbox
// (the ONLY place with a Send button — the Tamagotchi module itself has no in-page approve
// UI) tries to call it. Unlike scrypt-lib.js's executor, tamagotchi.js's own bc() helper
// already falls back to window.__v3?.bc when no mount ctx is set (tamagotchi.js line ~282),
// so no separate init(bc) call is needed here — just get the script loaded and evaluated,
// mirroring window.__bcEnsureScryptLib's script-tag+cache-buster loader above.
// OGTOM: the same loader for ogtom.js, whose executor (window.__v3OgtomExecuteDraft) is registered when the file runs.
if (typeof window !== 'undefined' && !window.__bcEnsureOgtomLib) {
  let _ogtomLibP = null;
  window.__bcEnsureOgtomLib = function () {
    if (typeof window.__v3OgtomExecuteDraft === 'function') return Promise.resolve(window.__v3OgtomExecuteDraft);
    if (_ogtomLibP) return _ogtomLibP;
    _ogtomLibP = new Promise((resolve) => {
      const s = document.createElement('script');
      s.onload = () => resolve(window.__v3OgtomExecuteDraft || null);
      s.onerror = () => { _ogtomLibP = null; resolve(null); };
      Promise.resolve(window.__bcModVer?.('/modules/ogtom.js') ?? '').then((ver) => {
        s.src = '/modules/ogtom.js' + (ver || '');
        document.head.appendChild(s);
      });
    });
    return _ogtomLibP;
  };
}
// Starling: the same loader for starling.js (executor: window.__v3StarlingExecuteDraft).
if (typeof window !== 'undefined' && !window.__bcEnsureStarlingLib) {
  let _starlingLibP = null;
  window.__bcEnsureStarlingLib = function () {
    if (typeof window.__v3StarlingExecuteDraft === 'function') return Promise.resolve(window.__v3StarlingExecuteDraft);
    if (_starlingLibP) return _starlingLibP;
    _starlingLibP = new Promise((resolve) => {
      const s = document.createElement('script');
      s.onload = () => resolve(window.__v3StarlingExecuteDraft || null);
      s.onerror = () => { _starlingLibP = null; resolve(null); };
      Promise.resolve(window.__bcModVer?.('/modules/starling.js') ?? '').then((ver) => {
        s.src = '/modules/starling.js' + (ver || '');
        document.head.appendChild(s);
      });
    });
    return _starlingLibP;
  };
}
if (typeof window !== 'undefined' && !window.__bcEnsureTamagotchiLib) {
  let _tamagotchiLibLoadPromise = null;
  window.__bcEnsureTamagotchiLib = function () {
    if (typeof window.__v3TamagotchiExecuteDraft === 'function') return Promise.resolve(window.__v3TamagotchiExecuteDraft);
    if (_tamagotchiLibLoadPromise) return _tamagotchiLibLoadPromise;
    _tamagotchiLibLoadPromise = new Promise((resolve) => {
      const existing = document.querySelector('script[src*="tamagotchi.js"]');
      if (existing) {
        const t0 = Date.now();
        const poll = () => {
          if (typeof window.__v3TamagotchiExecuteDraft === 'function' || Date.now() - t0 > 8000) { resolve(window.__v3TamagotchiExecuteDraft || null); return; }
          setTimeout(poll, 100);
        };
        poll();
        return;
      }
      const s = document.createElement('script');
      s.onload = () => resolve(window.__v3TamagotchiExecuteDraft || null);
      s.onerror = () => resolve(null);
      Promise.resolve(window.__bcModVer?.('/modules/tamagotchi.js') ?? '').then((ver) => {
        s.src = '/modules/tamagotchi.js' + (ver || '');
        document.head.appendChild(s);
      });
    });
    return _tamagotchiLibLoadPromise;
  };
}

if (!bc.v2data) {
    bc.v2data = {
      _normalizeHistory(payload) {
        if (Array.isArray(payload)) return payload;
        if (payload && Array.isArray(payload.result)) return payload.result;
        if (payload && Array.isArray(payload.history)) return payload.history;
        return [];
      },
      // Routes through the node provider (bc.net) — default = Hetzner /api/woc proxy,
      // overridable via on-chain NODE_REG / Network panel (flexible indexers).
      // Provider URL must honour the "?path=" proxy contract (WOC-compatible).
      // Resilience: if the proxy/indexer is unreachable (host down, network error,
      // 5xx/429), fall back to WhatsOnChain DIRECT — WOC serves CORS on GET, so the
      // chain stays readable even when the whole proxy host is gone. This is the
      // "indexer down → direct woc" invariant the fetch ladder relies on.
      async wocGet(path, opts = {}) {
        const fresh = !!(opts && opts.fresh);
        // Both legs need an explicit timeout — a stalled proxy (connection
        // accepted, no response ever sent) leaves a plain fetch() Promise
        // pending forever: it neither resolves nor rejects, so the try/catch
        // below and every .catch(() => []) up the call chain (bc.data,
        // mindmap's _anchorSearch/_fetchChainTemplates, …) never fires and
        // the caller hangs indefinitely instead of falling back to WOC
        // direct. Verified live 2026-07-28: /api/woc stalled past 10s while
        // api.whatsonchain.com answered the same path in ~240ms.
        const _timeoutSignal = () => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout)
          ? AbortSignal.timeout(10000) : undefined;
        const _via = async (base) => {
          const url = new URL(base, location.origin);
          url.searchParams.set('path', path);
          if (fresh) url.searchParams.set('_', String(Date.now()));
          return fetch(url.toString(), { cache: fresh ? 'no-store' : 'default', signal: _timeoutSignal() });
        };
        const _direct = async () => {
          const u = 'https://api.whatsonchain.com/v1/bsv/main' + path +
            (fresh ? (path.includes('?') ? '&' : '?') + '_=' + Date.now() : '');
          return fetch(u, { cache: fresh ? 'no-store' : 'default', signal: _timeoutSignal() });
        };
        const base = (bc.net?.getProviderUrl?.('node')) || (location.origin + '/api/woc');
        let r;
        try {
          r = await _via(base);
          if (!r.ok && r.status !== 404 && typeof window !== 'undefined') {
            // proxy answered with an error (429/5xx) — try WOC direct before giving up.
            // Direct 404 is authoritative too: WOC 404s /history for never-used
            // addresses (the proxy normalizes that to []; here wocGet's own
            // 404→null path handles it) — better than surfacing the proxy error.
            const rd = await _direct().catch(() => null);
            if (rd && (rd.ok || rd.status === 404)) r = rd;
          }
        } catch (netErr) {
          // proxy host unreachable — WOC direct fallback (browser-only; WOC has CORS)
          if (typeof window === 'undefined') throw netErr;
          r = await _direct();
        }
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('woc ' + r.status + ' for ' + path);
        // opts.text: endpoints that answer plain text (e.g. /tx/<id>/hex) —
        // r.json() would throw on them.
        return (opts && opts.text) ? r.text() : r.json();
      },
      /** Raw tx hex (lower case) or null. The bytes are not checked against
       *  the txid here — callers that rely on them hash them themselves. */
      async fetchTxHex(txid, opts = {}) {
        const t = await bc.v2data.wocGet('/tx/' + txid + '/hex', { ...opts, text: true });
        const h = String(t || '').trim().replace(/^"|"$/g, '');
        return /^[0-9a-f]+$/i.test(h) && h.length > 20 ? h.toLowerCase() : null;
      },
      async fetchTx(txid, opts = {}) {
        // Opening a contract link asks WhatsOnChain many things at once; it answers 429 for a second, and so does our
        // proxy. The page then said "could not load this instance" to a recipient whose money was right there
        // (mainnet, 2026-12-24). Only a refusal is asked again; a stalled network is not, that would add minutes.
        for (let i = 0; ; i++) {
          try { return await bc.v2data.wocGet('/tx/' + txid, opts); }
          catch (e) {
            if (i >= 2 || !/^woc (429|5\d\d) /.test(String(e?.message || ''))) throw e;
            await new Promise(res => setTimeout(res, 1200 * (i + 1) + Math.random() * 500));
          }
        }
      },
      // "Who spent output <vout> of <txid>, if anyone?" — WOC's documented
      // /tx/<txid>/outspend/<vout> and /tx/<txid>/out/<vout>/spent routes
      // both flat-404 as of 2026-07-20 (verified directly against WOC AND
      // through /api/woc, including for outputs long confirmed-spent, not
      // just 0-conf ones) — every call site that used to lean on them
      // (contracts.js's instance "SPENT" health-check, its Timeline forward
      // walk, its OrdinalLock listing prune, scrypt-lib.js's
      // nextInstanceStep) was silently getting "not spent" back forever,
      // not just slow. Bitails' full-tx endpoint still carries a working
      // outputs[].spent/spentIn today — used as the real check now, with the
      // old WOC routes kept as a harmless last-ditch attempt in case either
      // comes back. Bitails has independently proven itself mempool-accurate
      // for address-level UTXOs elsewhere in this codebase, so this is
      // likely also 0-conf-aware, not merely a WOC replacement — but that
      // specific claim (spentIn appearing pre-confirmation) isn't
      // independently proven here, so don't advertise it as guaranteed.
      //
      // 2026-07-27 (contracts-module-audit follow-up): the return shape gained
      // `resolved`. Before, `{spent:false, spendTxid:null}` meant BOTH "bitails
      // looked and the output is genuinely unspent" AND "every provider failed,
      // we have no idea" — indistinguishable to callers, all of which read it
      // as the optimistic first meaning. That is the same conflation class that
      // twice made agent-runner spend-to-kill itself on a single empty provider
      // response (memory `runner-liveness-false-positive`, fixed there by
      // cross-checking two independent sources): a failed lookup silently
      // becomes a positive assertion about the chain. Here it makes a forward
      // walk stop early and report the wrong tip as the head, and it made
      // verifyInstance treat an outage as "chain ended". `resolved:false` now
      // says "unknown" out loud; `spent`/`spendTxid` keep their old meaning and
      // values, so existing callers are unaffected until they opt in.
      async checkOutputSpent(txid, vout) {
        let bitailsUnspent = false, script = '';
        const bitails = async (path) => {
          const r = await fetch('https://api.bitails.io' + path, { signal: AbortSignal.timeout(9000) });
          return r.ok ? r.json() : null;
        };
        try {
          // One output, not the whole transaction: since 2026-12 /tx/<txid> answers with an EMPTY outputs list, while
          // this route still knows, unconfirmed transactions included (checked 2026-12-24). It does not name the spender.
          const out = await bitails(`/tx/${txid}/output/${vout}`);
          if (out && Number(out.index) === Number(vout)) {
            if (/^[0-9a-f]{64}$/i.test(out.scriptHash || '')) script = out.scriptHash;
            if (out?.spent && out.spentIn?.txid) return { spent: true, spendTxid: out.spentIn.txid, resolved: true, via: 'bitails' };
            if (out?.spent === false) bitailsUnspent = true; // since 2026-12 it leaves `spent` as "" for mined transactions: that says nothing
          }
        } catch {}
        // WOC's working route is /tx/<txid>/<vout>/spent: 200 {txid, vin, status} when spent, 404 "Not Found" when
        // not (checked 2026-12-03). The old /tx/<txid>/out/<vout>/spent path 404s for everything, so it never helped.
        // Bitails is asked first but is not enough on its own: for big transactions (the 31 KB tamagotchi registry)
        // it serves an EMPTY outputs list, and it can miss a mined spend — the site then built a mint on the
        // already-spent registry genesis ("Missing inputs"). WOC confirms every "unspent" before it is believed.
        try {
          const d = await bc.v2data.wocGet(`/tx/${txid}/${vout}/spent`, { fresh: true });
          if (d && (d.txid || d.hash)) return { spent: true, spendTxid: d.txid || d.hash, resolved: true, via: 'woc' };
          if (d === null) return { spent: false, spendTxid: null, resolved: true, via: 'woc' };
        } catch {}
        if (bitailsUnspent) return { spent: false, spendTxid: null, resolved: true, via: 'bitails' };
        // WOC refused and Bitails did not commit itself (for mined transactions it never does): the output's own script.
        // Listed among the unspent = unspent. Otherwise only a transaction whose bytes spend this very output is believed.
        if (script) try {
          const live = (await bitails(`/scripthash/${script}/unspent`))?.unspent;
          if (Array.isArray(live) && live.some(u => u.txid === txid && Number(u.vout) === Number(vout))) return { spent: false, spendTxid: null, resolved: true, via: 'bitails' };
          const rows = (await bitails(`/scripthash/${script}/history?limit=20`))?.history || [];
          for (const t of [...new Set(rows.map(x => x.txid))].filter(t => t && t !== txid).slice(0, 8)) {
            const hex = await bc.v2data.fetchTxHex(t).catch(() => null);
            const tx = hex && bc.util.sdk?.Transaction?.fromHex?.(hex);
            if (tx && tx.id('hex') === t && tx.inputs.some(i => i.sourceTXID === txid && i.sourceOutputIndex === Number(vout))) {
              return { spent: true, spendTxid: t, resolved: true, via: 'bitails' };
            }
          }
        } catch {}
        // Nothing answered — "unknown"; callers that care about correctness (chain walks, spend executors) must
        // not read it as "unspent".
        return { spent: false, spendTxid: null, resolved: false, via: null };
      },
      // Bulk-fetch TX hexes: POST <node>?path=/txs/hex → {txid: hex}
      async fetchBulkHex(txids) {
        if (!txids?.length) return {};
        if (txids.length > 20) {   // WhatsOnChain refuses a longer list as a whole (400), and every record looked empty
          const out = {}, parts = []; for (let i = 0; i < txids.length; i += 20) parts.push(txids.slice(i, i + 20));
          await Promise.all([0, 1, 2, 3].map(async () => { while (parts.length) Object.assign(out, await bc.v2data.fetchBulkHex(parts.pop())); }));
          return out;
        }
        try {
          const base = (bc.net?.getProviderUrl?.('node')) || (location.origin + '/api/woc');
          const u = new URL(base, location.origin); u.searchParams.set('path', '/txs/hex');
          const post = (url) => fetch(url, {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({txids}),
            signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(20000) : undefined,
          });
          let resp = await post(u.toString()).catch(() => null);
          // The proxy shares one IP with every visitor and WOC throttles it hard on this endpoint (nginx 429 for
          // seconds at a time, found 2026-11-28 reading a 20-piece djNft tape). Same rule as wocGet: on a proxy
          // error ask WOC directly from the browser (CORS allows POST /txs/hex).
          if ((!resp || !resp.ok) && typeof window !== 'undefined') {
            const rd = await post('https://api.whatsonchain.com/v1/bsv/main/txs/hex').catch(() => null);
            if (rd && rd.ok) resp = rd;
          }
          if (!resp || !resp.ok) return {};
          const items = await resp.json();
          const map = {};
          for (const item of (items || [])) if (item.txid && item.hex) map[item.txid] = item.hex;
          return map;
        } catch { return {}; }
      },
      // Decode OP_RETURN string from raw TX hex (no full TX object needed)
      _opRetFromHex(hex) {
        if (!hex || hex.length < 20) return '';
        try {
          const bytes = new Uint8Array(hex.length / 2);
          for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i*2, i*2+2), 16);
          const text = new TextDecoder('utf-8', {fatal:false}).decode(bytes);
          const m = text.match(/[A-Z][A-Z0-9_]{1,19}\|.{3,}/);
          if (!m) return '';
          return m[0].split(/[\x00-\x08\x0b-\x1f]/)[0];
        } catch { return ''; }
      },
      // fetchHistory + bulk hex decode — returns [{tx_hash, op_return, time}]
      // Replaces the pattern: fetchHistory → loop fetchTx → _decodeOpReturn
      async fetchHistoryWithData(address, opts = {}) {
        const hist = await bc.v2data.fetchHistory(address, opts).catch(() => []);
        if (!hist.length) return [];
        const txids = hist.map(r => r.tx_hash || r.txid || r.hash).filter(Boolean);
        const hexMap = await bc.v2data.fetchBulkHex(txids);
        // The bulk endpoint shares WhatsOnChain's rate limit and answers 429 under load — then it used to return
        // nothing at all and every record looked empty (found live 2026-11-06: "Restore purchases" restored
        // nothing). Whatever the bulk call did not deliver is asked for one transaction at a time, newest first,
        // a few at once, at most 40: slower, but the records are there.
        const missing = txids.filter(id => !hexMap[id]).slice(-40).reverse();
        const recMap = {};
        if (missing.length) {
          let next = 0;
          await Promise.all(Array.from({ length: Math.min(4, missing.length) }, async () => {
            while (next < missing.length) {
              const id = missing[next++];
              try { const tx = await bc.v2data.wocGet('/tx/' + id, opts); const rec = tx && bc.v2data._decodeOpReturn(tx); if (rec) recMap[id] = rec; } catch {}
            }
          }));
        }
        return hist.map(row => {
          const txid = row.tx_hash || row.txid || row.hash || '';
          const hex = hexMap[txid] || '';
          return { ...row, op_return: hex ? bc.v2data._opRetFromHex(hex) : (recMap[txid] || ''), time: row.time || 0 };
        });
      },
      // Every record at an address with the address that provably signed it (null = nobody can be named) and the plain payments it makes.
      // known: txids the caller has already. left: how many could not be read just now, ask again. Throws when the history itself did not come:
      // "the chain did not answer" is not "there is nothing here".
      // What was read once stays in this browser (IndexedDB): a transaction never changes, and who signed it was proven against its own coin.
      // Only height and time come fresh with every list. No IndexedDB → everything is read from the network, as before.
      _records: {
        db: null, puts: 0, MAX: 80e6,
        open() { return this.db ||= new Promise((ok) => { try { const r = indexedDB.open('bc_v3_records', 1); r.onupgradeneeded = () => { r.result.createObjectStore('rows', { keyPath: 'txid' }).createIndex('used', 'used'); }; r.onsuccess = () => ok(r.result); r.onerror = r.onblocked = () => ok(null); } catch { ok(null); } }); },
        async get(ids) {
          const db = ids.length ? await this.open() : null, out = {}; if (!db) return out; const now = Date.now();
          return new Promise((ok) => { try { const tx = db.transaction('rows', 'readwrite'), st = tx.objectStore('rows'); for (const id of ids) st.get(id).onsuccess = (e) => { const x = e.target.result; if (!x) return; out[id] = x; if (now - x.used > 864e5) st.put({ ...x, used: now }); }; tx.oncomplete = tx.onerror = tx.onabort = () => ok(out); } catch { ok(out); } });
        },
        async put(rows) {
          const db = rows.length ? await this.open() : null; if (!db) return;
          try { const st = db.transaction('rows', 'readwrite').objectStore('rows'), used = Date.now(); for (const { txid, record, signer, pays } of rows) st.put({ txid, record, signer, pays, used, size: record.length + 300 }); } catch { return; }
          if (this.puts++ % 20) return; let sum = 0;   // the longest unused go first once it is over 80 MB
          try { db.transaction('rows', 'readwrite').objectStore('rows').index('used').openCursor(null, 'prev').onsuccess = (e) => { const c = e.target.result; if (!c) return; sum += c.value.size || 0; if (sum > this.MAX) c.delete(); c.continue(); }; } catch { /* next time */ }
        },
      },
      async fetchRecords(address, { known = [], limit = 400 } = {}) {
        const SDK = bc.util?.sdk; if (!SDK) throw new Error('BSV SDK not available');
        const addr = encodeURIComponent(address), opts = { fresh: true }, skip = new Set(Array.isArray(known) ? known.slice(0, 20000) : []), most = Math.max(1, Math.min(400, Math.trunc(Number(limit)) || 400));
        const [old, now] = await Promise.all([bc.v2data._fetchConfirmedHistoryPaginated(addr, opts).catch(() => null), bc.v2data.wocGet('/address/' + addr + '/unconfirmed/history', opts).catch(() => null)]);
        if (!old && !now) throw new Error('the chain could not be read just now, try again');
        const at = new Map(); for (const list of [old, now]) for (const r of bc.v2data._normalizeHistory(list)) { const id = r?.tx_hash || r?.txid || r?.hash; if (/^[0-9a-f]{64}$/.test(id || '') && !at.has(id)) at.set(id, { height: Math.max(0, Number(r.height) || 0), time: Number(r.time) || 0 }); }
        const want = [...at.keys()].filter(id => !skip.has(id)), kept = await bc.v2data._records.get(want), rows = want.filter(id => kept[id]).map(id => ({ txid: id, ...at.get(id), record: kept[id].record, signer: kept[id].signer, pays: kept[id].pays }));
        const ids = want.filter(id => !kept[id]).slice(-most), hex = await bc.v2data.fetchBulkHex(ids), rest = ids.filter(id => !hex[id]).slice(-40), read = [];
        const each = (list, f) => Promise.all(Array.from({ length: 4 }, async () => { while (list.length) await f(list.pop()); }));
        await each(rest, async id => { hex[id] = await bc.v2data.fetchTxHex(id).catch(() => null); });
        const txs = ids.flatMap(id => { try { const tx = SDK.Transaction.fromHex(hex[id]); return tx.id('hex') === id ? [{ id, tx }] : []; } catch { return []; } });
        const parents = await bc.v2data.fetchBulkHex([...new Set(txs.map(x => x.tx.inputs?.[0]?.sourceTXID).filter(Boolean))]);
        await each([...txs], async ({ id, tx }) => {
          let signer; try { signer = await bc.txEnvelope.provenSender(hex[id], parents); } catch { return; }   // its coin could not be read: not delivered, so it is asked for again
          let record = ''; const pays = [];
          for (const o of tx.outputs) {
            const s = o.lockingScript.toHex(), m = /^76a914([0-9a-f]{40})88ac$/.exec(s);
            if (m) { if (pays.length < 24) pays.push([SDK.Utils.toBase58Check(SDK.Utils.toArray(m[1], 'hex'), [0]), o.satoshis]); }
            else if (!record && /^(00)?6a/.test(s)) record = new TextDecoder().decode(new Uint8Array((bc.txEnvelope.pushes(s.replace(/^(00)?6a/, '')) || []).join('').match(/../g)?.map(b => parseInt(b, 16)) || []));
          }
          read.push({ txid: id, ...at.get(id), record, signer: signer || null, pays });
        });
        bc.v2data._records.put(read).catch(() => {}); rows.push(...read);
        return { rows, left: want.length - rows.length, total: at.size };
      },
      // Default: single /history call — WOC's plain history endpoint already
      // includes confirmed txs, and callers that don't need 0-conf visibility
      // (most read paths: mindmap, contacts, contracts, profile scans, …) don't
      // need the extra unconfirmed/history round-trip. Pass {zeroConf:true} for
      // call sites that genuinely need to see a not-yet-confirmed broadcast
      // immediately — live turn-based games waiting on an opponent's move,
      // outbox's own incoming-payment watch, liveness checks. This turns 3
      // parallel requests/anchor-scan into 1 (or 2 with zeroConf), per
      // docs/optimization-plan.md § 2.3.
      // anchor-history-pagination-plan.md §8: the legacy /address/<a>/history
      // endpoint this used to call silently caps at ~100 records with NO
      // truncation signal at all (live-verified 2026-07-25 against #WF: 183
      // real confirmed records, only the newest 100 came back — same anchor
      // shell.js's own _pollWorkflowGates timer polls every 35s). Walks
      // /confirmed/history's real height+nextPageToken pagination instead
      // (mirrors infra/lib/chain.mjs's fetchHistorySince — this is the
      // browser-side port of that exact algorithm, kept local since this file
      // can't import Node ESM). Falls back to the old legacy-endpoint path if
      // /confirmed/history itself errors, so a proxy that's behind on this
      // route degrades instead of breaking every caller of fetchHistory.
      // Signature/return shape is UNCHANGED (still a flat array of rows) —
      // every existing call site keeps working without modification.
      async _fetchConfirmedHistoryPaginated(addr, opts) {
        const rows = [];
        let token = null, pages = 0;
        const maxPages = 20;
        try {
          do {
            let path = '/address/' + addr + '/confirmed/history?height=0&limit=1000';
            if (token) path += '&token=' + encodeURIComponent(token);
            const payload = await bc.v2data.wocGet(path, opts);
            if (payload == null) throw new Error('confirmed/history: no response');
            const page = Array.isArray(payload) ? payload : (payload && payload.result) || [];
            rows.push(...page);
            token = (payload && payload.nextPageToken) || null;
            pages++;
          } while (token && pages < maxPages);
        } catch {
          return bc.v2data.wocGet('/address/' + addr + '/history', opts).catch(() => null);
        }
        return rows;
      },
      async fetchHistory(address, opts = {}) {
        const addr = encodeURIComponent(address);
        const calls = [bc.v2data._fetchConfirmedHistoryPaginated(addr, opts).catch(() => null)];
        if (opts && opts.zeroConf) {
          calls.push(bc.v2data.wocGet('/address/' + addr + '/unconfirmed/history', opts).catch(() => null));
        }
        const results = await Promise.all(calls);
        const merged = [];
        const seen = new Set();
        for (const payload of results) {
          for (const row of bc.v2data._normalizeHistory(payload)) {
            const txid = row && (row.tx_hash || row.txid || row.hash);
            if (!txid || seen.has(txid)) continue;
            seen.add(txid);
            merged.push(row);
          }
        }
        // Explicit ascending-by-height sort — WOC's own response order is not
        // reliable (plan §1: a live order=asc probe still came back
        // non-ascending). Several callers (kb-style "first/last wins" logic)
        // depend on this being true.
        merged.sort((a, b) => (a && a.height || 0) - (b && b.height || 0));
        return merged;
      },
      // Reads from public-index Cloudflare worker (served at /public-index/*)
      async fetchSnapshot(kind) {
        try {
          const r = await fetch(bc.net?.customSnapshotUrl?.(kind) || ('/public-index/snapshot/' + kind));
          if (!r.ok) return null;
          return r.json();
        } catch { return null; }
      },
      // Decode a single OP_RETURN asm string (e.g. "0 OP_RETURN 54527c...") to a UTF-8 string
      _decodeOpReturnAsm(asm) {
        try {
          if (!asm || !asm.includes('OP_RETURN')) return null;
          const parts = asm.split(' ');
          const idx = parts.lastIndexOf('OP_RETURN');
          const hex = parts.slice(idx + 1).filter(p => /^[0-9a-f]+$/i.test(p) && p.length % 2 === 0).join('');
          if (!hex) return null;
          try {
            return decodeURIComponent(escape(hex.match(/.{1,2}/g).map(b => String.fromCharCode(parseInt(b, 16))).join('')));
          } catch {
            return hex.match(/.{1,2}/g).map(b => String.fromCharCode(parseInt(b, 16))).join('');
          }
        } catch {}
        return null;
      },
      // Decode OP_RETURN payload. Canonical usage: pass a full WOC tx object
      // (reads txData.vout || txData.outputs, decodes the first OP_RETURN output found).
      // BUG #28 fix (2026-08): several call sites across taskboard.js/dns.js/profile.js/
      // social.js/vote-tools.js/core.js itself pass a single output's `asm` STRING instead
      // of the full tx object — that always silently returned null. Now both shapes work:
      // a string is treated directly as one output's asm; an object is scanned as before.
      _decodeOpReturn(txData) {
        try {
          if (typeof txData === 'string') {
            return this._decodeOpReturnAsm(txData);
          }
          const outputs = txData?.vout || txData?.outputs || [];
          for (const out of outputs) {
            const asm = out.scriptPubKey?.asm || out.script?.asm || out.locking_script || '';
            const decoded = this._decodeOpReturnAsm(asm);
            if (decoded !== null) return decoded;
          }
        } catch {}
        return null;
      },
    };
  }

// BSV-native transaction discipline, additive and backwards-compatible.
// Existing callers keep using bc.bsv.build*() → raw hex and bc.bsv.broadcast(hex).
// The new layer records a canonical plan for that hex and reserves every input
// outpoint before submission, so modules can migrate to explicit plans without
// forcing a flag-day API change.
if (!bc.utxo) {
    const _RES_KEY = 'bc_v3_utxo_reservations_v1';
    const _RES_TTL = 30 * 60 * 1000;
    const _resNow = () => Date.now();
    const _outpointKey = u => `${String(u?.txid || u?.sourceTXID || '').toLowerCase()}:${Number(u?.vout ?? u?.sourceOutputIndex ?? 0)}`;
    const _loadReservations = () => {
      try {
        const rows = JSON.parse(localStorage.getItem(_RES_KEY) || '[]');
        return Array.isArray(rows) ? rows : [];
      } catch { return []; }
    };
    const _saveReservations = rows => {
      try { localStorage.setItem(_RES_KEY, JSON.stringify(rows.slice(-500))); } catch {}
    };
    const _pruneReservations = rows => {
      const now = _resNow();
      return (rows || []).filter(r => r && Number(r.expiresAt || 0) > now);
    };
    bc.utxo = {
      reserve(outpoints, opts = {}) {
        const normalized = (outpoints || []).map(u => ({
          txid: String(u?.txid || u?.sourceTXID || '').toLowerCase(),
          vout: Number(u?.vout ?? u?.sourceOutputIndex ?? 0),
          satoshis: Number(u?.satoshis ?? u?.sourceSatoshis ?? 0),
        })).filter(u => /^[0-9a-f]{64}$/.test(u.txid) && Number.isInteger(u.vout) && u.vout >= 0);
        if (!normalized.length) return null;
        let rows = _pruneReservations(_loadReservations());
        const id = String(opts.id || `ur_${_resNow().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
        const mine = new Set(normalized.map(_outpointKey));
        const conflict = rows.find(r => r.id !== id && ['reserved','broadcasting','submitted'].includes(r.status) && (r.outpoints || []).some(u => mine.has(_outpointKey(u))));
        if (conflict && opts.allowExisting !== true) {
          const err = new Error(`UTXO already reserved by ${conflict.draftId || conflict.id}`);
          err.code = 'UTXO_RESERVED'; err.reservation = conflict;
          throw err;
        }
        rows = rows.filter(r => r.id !== id);
        const now = _resNow();
        const rec = {
          id, outpoints: normalized, status: opts.status || 'reserved',
          purpose: opts.purpose || 'transaction', draftId: opts.draftId || null,
          planHash: opts.planHash || null, txid: opts.txid || null,
          createdAt: opts.createdAt || now, updatedAt: now,
          expiresAt: now + Math.max(60_000, Number(opts.ttlMs || _RES_TTL)),
        };
        rows.push(rec); _saveReservations(rows);
        try { window.dispatchEvent(new CustomEvent('bc:utxo:reservation', { detail: rec })); } catch {}
        return rec;
      },
      transition(id, status, patch = {}) {
        if (!id) return null;
        let rows = _pruneReservations(_loadReservations());
        const idx = rows.findIndex(r => r.id === id);
        if (idx < 0) return null;
        rows[idx] = { ...rows[idx], ...patch, status, updatedAt: _resNow() };
        if (status === 'released') rows[idx].expiresAt = _resNow();
        _saveReservations(rows);
        try { window.dispatchEvent(new CustomEvent('bc:utxo:reservation', { detail: rows[idx] })); } catch {}
        return rows[idx];
      },
      release(id, reason = 'released') { return this.transition(id, 'released', { reason }); },
      get(id) { return _pruneReservations(_loadReservations()).find(r => r.id === id) || null; },
      list(opts = {}) {
        const rows = _pruneReservations(_loadReservations());
        return opts.active === false ? rows : rows.filter(r => ['reserved','broadcasting','submitted','conflicted'].includes(r.status));
      },
      activeOutpoints() {
        return new Set(this.list().flatMap(r => (r.outpoints || []).map(_outpointKey)));
      },
      reservationForOutpoint(txid, vout = 0) {
        const key = _outpointKey({ txid, vout });
        return this.list().find(r => (r.outpoints || []).some(u => _outpointKey(u) === key)) || null;
      },
      clearExpired() { const rows = _pruneReservations(_loadReservations()); _saveReservations(rows); return rows.length; },
    };
  }

if (!bc.txPlan) {
    const _plansByHex = new Map();
    let _planContext = null;
    const _stable = value => {
      if (Array.isArray(value)) return value.map(_stable);
      if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, _stable(value[k])]));
      return value;
    };
    const _hashPlan = async value => {
      const bytes = new TextEncoder().encode(JSON.stringify(_stable(value)));
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
    };
    bc.txPlan = {
      beginContext(ctx = {}) { _planContext = { ...ctx }; return _planContext; },
      endContext() { _planContext = null; },
      currentContext() { return _planContext ? { ..._planContext } : null; },
      getByRawHex(rawHex) { return _plansByHex.get(String(rawHex || '').toLowerCase()) || null; },
      async registerRaw(rawHex, meta = {}) {
        const clean = String(rawHex || '').toLowerCase();
        if (!clean || !/^[0-9a-f]+$/.test(clean) || clean.length % 2) return null;
        const existing = _plansByHex.get(clean);
        if (existing) return existing;
        const SDK = bc.util?.sdk;
        if (!SDK?.Transaction) return null;
        const tx = SDK.Transaction.fromHex(clean);
        if (!tx.inputs?.length) return null;
        const supplied = new Map((meta.inputs || []).map(u => [`${String(u.txid || u.sourceTXID || '').toLowerCase()}:${Number(u.vout ?? u.sourceOutputIndex ?? 0)}`, u]));
        const inputs = tx.inputs.map((input, index) => {
          const txid = String(input.sourceTXID || input.sourceTransaction?.id?.('hex') || '').toLowerCase();
          const vout = Number(input.sourceOutputIndex || 0);
          const known = supplied.get(`${txid}:${vout}`) || {};
          return { index, txid, vout, satoshis: Number(known.satoshis ?? known.sourceSatoshis ?? input.sourceSatoshis ?? 0), sequence: Number(input.sequence ?? 0xffffffff) };
        });
        const outputs = tx.outputs.map((output, index) => ({ index, satoshis: Number(output.satoshis || 0), lockingScriptHex: output.lockingScript?.toHex?.() || '' }));
        const body = {
          version: 1, kind: meta.kind || 'transaction', txVersion: Number(tx.version || 1), lockTime: Number(tx.lockTime || 0),
          inputs, outputs, policy: { fee: meta.feePolicy || 'builder', change: meta.changePolicy || 'builder', finality: meta.finality || 'provisional' },
          context: { ...(_planContext || {}), ...(meta.context || {}) },
        };
        const planHash = await _hashPlan(body);
        const reservation = meta.reserve === false ? null : bc.utxo?.reserve?.(inputs, {
          id: meta.reservationId || `urp_${planHash.slice(0, 20)}`, planHash,
          purpose: meta.kind || 'transaction', draftId: body.context.draftId || null,
          allowExisting: meta.allowExisting === true,
        });
        const plan = { ...body, planHash, reservationId: reservation?.id || null, rawHex: clean, verification: meta.verification || null };
        _plansByHex.set(clean, plan);
        return plan;
      },
      annotate(rawHex, patch = {}) {
        const clean = String(rawHex || '').toLowerCase();
        const plan = _plansByHex.get(clean);
        if (!plan) return null;
        Object.assign(plan, patch); return plan;
      },
    };
  }

if (!bc.bsv) {
    const _WOC = 'https://api.whatsonchain.com/v1/bsv/main';
    const _BITAILS = 'https://api.bitails.io';
    const _SPENT_KEY = 'bc_v3_spent_utxos';
    // All WOC requests go through the same-origin /api/woc proxy in the
    // browser to avoid CORS blocking and rate limiting (429)
    const _inBrowser = typeof window !== 'undefined' && window.location?.hostname;
    const _wocUrl = (path) => _inBrowser ? `${_BC_API_ORIGIN}/api/woc?path=${path}` : `${_WOC}${path}`;
    // A stalled /api/woc (host down/hanging, not just erroring) leaves a bare
    // fetch() Promise pending forever — no timeout means it never resolves
    // NOR rejects, so callers relying on try/catch (like _fetchSourceTx below)
    // hang indefinitely instead of failing over. Verified live 2026-07-28: the
    // whole Hetzner box (api.1bitclaw.com) became unreachable — SSH/443/8780
    // all timed out — while api.whatsonchain.com kept answering the same
    // paths directly in the low hundreds of ms. Mirrors the fix already
    // applied to bc.v2data.wocGet above.
    const _timeoutSig = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout)
      ? AbortSignal.timeout(ms || 10000) : undefined;
    const _wocFetch = (path, opts) => fetch(_wocUrl(path), { signal: _timeoutSig(), ...(opts || {}) });
    // Same proxy-then-direct fallback as bc.v2data.wocGet, but returning the
    // raw Response (not parsed JSON) — callers here need .text()/.json() on
    // their own terms (hex strings, etc).
    // BUG-09 (browser QA 2026-08-21) — 429s on chain-status polling, each
    // followed by a 404 from the public-WOC fallback for the same address.
    // The failover chain below was built for "the proxy is DOWN", and a 429
    // means the opposite: the proxy is up and asking us to slow down. Failing
    // straight over to the two more heavily rate-limited endpoints turned one
    // soft throttle into a hard miss. Back off briefly and re-ask the proxy
    // first; the shared window keeps a burst of parallel callers (the Runs
    // dashboard polls several runner addresses at once — which is what
    // produced the reported burst) from each spending their own retry.
    let _wocSlowUntil = 0;
    const _wocSleep = (ms) => new Promise(r => setTimeout(r, Math.max(0, ms)));
    async function _wocFetchWithFallback(path, opts) {
      if (_wocSlowUntil > Date.now()) await _wocSleep(Math.min(1500, _wocSlowUntil - Date.now()));
      let throttled = false;
      try {
        const r = await _wocFetch(path, opts);
        if (r.ok || r.status === 404) return r;
        if (r.status === 429 || r.status === 503) throttled = true;
      } catch {}
      if (throttled && _inBrowser) {
        _wocSlowUntil = Date.now() + 1500;
        await _wocSleep(500 + Math.floor(Math.random() * 700)); // jitter: callers arrive in bursts
        try {
          const r = await _wocFetch(path, opts);
          if (r.ok || r.status === 404) return r;
        } catch {}
      }
      if (!_inBrowser) throw new Error('woc unreachable: ' + path);
      // Primary proxy (api.1bitclaw.com) failed/timed out — try our own
      // api-sg mirror before giving up and going straight to public WOC
      // (keeps requests on our infra, avoiding WOC's rate limiting, and
      // switches the shared origin so every other call site benefits too).
      if (_BC_API_ORIGIN_FALLBACK && _BC_API_ORIGIN !== _BC_API_ORIGIN_FALLBACK) {
        try {
          const r2 = await fetch(`${_BC_API_ORIGIN_FALLBACK}/api/woc?path=${path}`, { signal: _timeoutSig(), ...(opts || {}) });
          if (r2.ok || r2.status === 404) { bc._switchToFallbackApiOrigin?.(); return r2; }
        } catch {}
      }
      return fetch(`${_WOC}${path}`, { signal: _timeoutSig(), ...(opts || {}) });
    }

    function _toHex(s) {
      return Array.from(new TextEncoder().encode(s)).map(b => b.toString(16).padStart(2,'0')).join('');
    }
    function _scriptFromHex(bsvLib, hex, label) {
      const clean = String(hex || '').trim().toLowerCase();
      if (!clean || clean.length % 2 || !/^[0-9a-f]+$/.test(clean)) {
        throw new Error((label || 'Script') + ' is not valid hex. Constructor placeholders may still need helper values.');
      }
      if (typeof bsvLib.Script.fromHex === 'function') return bsvLib.Script.fromHex(clean);
      if (typeof bsvLib.Script.fromBuffer === 'function' && typeof Buffer !== 'undefined') {
        return bsvLib.Script.fromBuffer(Buffer.from(clean, 'hex'));
      }
      throw new Error('Legacy bsv Script.fromHex unavailable');
    }
    // ── Anchor string → address, for every OP_RETURN builder below ───────────
    // '#geo_<hash>' and '#tag_<name>[@<geoPrefix>]' are NOT djb2 hashtags: they
    // are method-B namespaces (two-level sha256), and this file used to run
    // them through addressFromHashtag in all five of its builders. That is a
    // silent wrong answer, not an error — djb2('#geo_w5q6') is a perfectly
    // well-formed address that simply is not the cell, so the record landed in
    // a bucket no map, no indexer and no relay subscriber has ever scanned.
    //
    // The convention is project-wide and this file already honours it on the
    // READ side (bc.net's GEO_ANCHOR_RE/TAG_ANCHOR_RE provider routing, and
    // bc.data's tag fetch); ums-server.mjs resolveAnchorTag, the indexers'
    // deriveGeoAnchorAddress and infra/lib/runner-core.mjs all resolve it this
    // way too. The WRITE side was the half that disagreed.
    //
    // Deliberately NOT a fourth copy of the derivation: it calls the SAME
    // bc.util.geoAnchor / tagAnchor / tagGeoAnchor the rest of the app uses, so
    // there is nothing here that can drift from them. Async because those are
    // (SubtleCrypto) — which is why every builder below is async already.
    //
    // Unlike the relay's resolveAnchorTag, a raw address IS accepted here: the
    // on-chain path legitimately carries pre-resolved addresses (discover.js
    // resolves geo4/geo2 itself before addDraft). The relay refuses them
    // because a free post must be routable to an independently-derivable
    // channel; a transaction output has no such requirement.
    const _GEO_ANCHOR_RE = /^#geo_([0-9b-hjkmnp-z]{1,10})$/i;
    const _TAG_ANCHOR_RE = /^#tag_([^@\s]+)(?:@([0-9a-z]+))?$/i;
    async function _anchorToAddress(anchor) {
      if (typeof anchor !== 'string' || !anchor) return null;
      try {
        const mTag = _TAG_ANCHOR_RE.exec(anchor);
        if (mTag && bc.util?.tagAnchor) {
          return mTag[2]
            ? (bc.util.tagGeoAnchor ? await bc.util.tagGeoAnchor(mTag[1], mTag[2]) : null)
            : await bc.util.tagAnchor(mTag[1]);
        }
        const mGeo = _GEO_ANCHOR_RE.exec(anchor);
        if (mGeo && bc.util?.geoAnchor) return await bc.util.geoAnchor(mGeo[1]);
      } catch (e) {
        // A namespaced anchor we cannot derive must NOT fall through to djb2 —
        // that is exactly the silent-wrong-bucket bug. Drop it loudly instead:
        // a missing anchor is visible, a wrong one is not.
        console.warn('[anchors] could not derive namespaced anchor', anchor, e);
        return null;
      }
      if (anchor.startsWith('#') && bc.util?.addressFromHashtag) {
        try { return bc.util.addressFromHashtag(anchor); } catch { return null; }
      }
      if (/^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(anchor)) return anchor;
      return null;
    }

    async function _resolveAnchors(anchors) {
      const out = [];
      const seen = new Set();
      for (const anchor of (anchors || [])) {
        const addr = await _anchorToAddress(anchor);
        if (addr && !seen.has(addr)) { seen.add(addr); out.push(addr); }
      }
      return out;
    }
    function _markSpent(txid, vout) {
      const list = JSON.parse(localStorage.getItem(_SPENT_KEY) || '[]').filter(u => Date.now() - u.t < 30*60*1000);
      list.push({ k: `${txid}:${vout}`, t: Date.now() });
      localStorage.setItem(_SPENT_KEY, JSON.stringify(list));
      try { bc.utxo?.reserve?.([{ txid, vout }], { purpose: 'legacy-spent', allowExisting: true }); } catch {}
    }
    // Best-effort raw-tx input extractor — used only to locally blacklist a
    // UTXO the instant WOC reports it already in a mempool conflict (see
    // broadcast() below). Reads just enough of the legacy raw-tx wire format
    // (version, input count, then each input's prevTxId+prevIndex, skipping
    // over its scriptSig via length) to recover {txid, vout} pairs — never
    // touches outputs/witness data. Wrapped in try/catch by its only caller;
    // a parse failure just means nothing gets blacklisted (today's status
    // quo), not a new failure mode.
    function _parseRawTxInputs(hex) {
      const h = String(hex || '');
      let pos = 0;
      const readHex = (nBytes) => { const s = h.slice(pos, pos + nBytes * 2); pos += nBytes * 2; return s; };
      const leToNumber = (hexStr) => { const bytes = hexStr.match(/../g) || []; return parseInt(bytes.reverse().join('') || '0', 16); };
      const readVarInt = () => {
        const first = parseInt(readHex(1) || '0', 16);
        if (first < 0xfd) return first;
        if (first === 0xfd) return leToNumber(readHex(2));
        if (first === 0xfe) return leToNumber(readHex(4));
        return leToNumber(readHex(8).slice(0, 8)); // 0xff: 8-byte count, low 32 bits is plenty for a script length
      };
      readHex(4); // version
      const numInputs = readVarInt();
      const inputs = [];
      for (let i = 0; i < numInputs && pos < h.length; i++) {
        const prevTxIdLE = readHex(32);
        const txid = (prevTxIdLE.match(/../g) || []).reverse().join('');
        const vout = leToNumber(readHex(4));
        const scriptLen = readVarInt();
        readHex(scriptLen);
        readHex(4); // sequence
        if (txid.length === 64) inputs.push({ txid, vout });
      }
      return inputs;
    }
    function _spentSet() {
      return new Set(JSON.parse(localStorage.getItem(_SPENT_KEY) || '[]').filter(u => Date.now() - u.t < 30*60*1000).map(u => u.k));
    }

    // ── Packaged 0-conf broadcast support (2026-07-20) ─────────────────
    // Every tx WE broadcast is remembered (raw hex, in-memory, 30 min TTL).
    // When a later tx spends one of those outputs — an ensureFundingCoin
    // consolidation parent, or any other same-tab 0-conf chain — broadcast()
    // submits parent+child together in ONE ARC batch call (BEEF-style
    // package): the node validates them as a unit, so parent propagation lag
    // can never produce "Missing inputs" for the child. Best-effort only;
    // failures fall back to the normal per-tx broadcast chain.
    const _PENDING_PARENTS = new Map(); // txidLower → { hex, ts }
    function _registerParent(txid, hex) {
      try {
        if (!txid || !hex) return;
        if (hex.length > 64000) return; // skip huge module-deploy txs (memory)
        _PENDING_PARENTS.set(String(txid).toLowerCase(), { hex, ts: Date.now() });
        const cutoff = Date.now() - 30 * 60 * 1000;
        for (const [k, v] of _PENDING_PARENTS) { if (v.ts < cutoff) _PENDING_PARENTS.delete(k); }
        while (_PENDING_PARENTS.size > 50) _PENDING_PARENTS.delete(_PENDING_PARENTS.keys().next().value);
      } catch {}
    }
    function _pendingParentHexes(childHex) {
      try {
        const seen = new Set(); const out = [];
        for (const inp of _parseRawTxInputs(childHex)) {
          const k = String(inp.txid).toLowerCase();
          const p = _PENDING_PARENTS.get(k);
          if (p && !seen.has(k)) { seen.add(k); out.push(p.hex); }
        }
        return out;
      } catch { return []; }
    }

    // ── Multi-UTXO funding (2026-07-20) ────────────────────────────────
    // Greedy coin selection over the largest-first list fetchUtxos() returns:
    // keep accumulating coins until the running total covers
    // needFn(inputCount) — outputs + fee (which grows ~150 bytes/input) +
    // dust-safe change. Fixes the long-standing single-coin limitation where
    // "Low funds: 800 sats in, need ~913" was thrown even though the wallet's
    // other small UTXOs combined would easily have covered the target.
    // When a single (largest) coin suffices this degrades to the exact old
    // behavior: one input, same coin the old code would have picked.
    // A coin of one satoshi is never money: it can be an NFT, a token or the certificate of an app, and a payment would melt it
    // (unit-tests/one-satoshi-coins.test.mjs). At 0.1 sat/byte such a coin could not pay for its own input; a lower rate would change that.
    function _selectFundingUtxos(candidates, needFn) {
      const picked = []; let total = 0;
      for (const u of (candidates || [])) {
        if (!(Number(u.satoshis) > 1)) continue;
        picked.push(u); total += Number(u.satoshis || 0);
        const need = needFn(picked.length);
        if (total >= need) return { picked, total, need, short: false };
      }
      return { picked, total, need: needFn(Math.max(1, picked.length)), short: true };
    }

    // ── Change fan-out (2026-07-21) ────────────────────────────────────
    // The inverse of ensureFundingCoin's N→1 consolidation, done for free:
    // when the wallet is running low on spendable coins, any tx we're
    // already building emits its change as several equal outputs instead of
    // one. Zero extra transactions (~34 bytes per extra output), and each
    // resulting coin roots an INDEPENDENT 0-conf chain — the only real
    // mitigation for too-long-mempool-chain ancestor-depth limits, which
    // consolidation explicitly can't fix (see ensureFundingCoin's header).
    // No dedicated BRC exists for this; the policy mirrors PCW-1's
    // "fan-out when coins are too coarse" guidance.
    //   LOW_WATER  — fan out only while spendable (>1 sat) coin count after
    //                this tx would be below this; above it, do nothing
    //                (consolidation is the opposite pressure valve).
    //   MIN_COIN   — never mint a change coin smaller than this: it must
    //                cover a typical anchor-write spend (fee + anchors +
    //                dust-safe change), or it's dead weight.
    //   MAX_SPLITS — cap outputs per tx; the band re-fills over several
    //                txs instead of bloating one.
    // Ordinal/BSV-20 1-sat coins are excluded from the count by the same
    // `> 1 sat` rule the consolidator uses. Returns an array of amounts
    // summing to `change` minus the extra-output fee delta; degenerate
    // cases return [change] — callers loop unconditionally.
    const _FANOUT = { LOW_WATER: 8, MIN_COIN: 3000, MAX_SPLITS: 4 };
    function _splitChangeAmounts(change, spendableAfter) {
      const c = Math.floor(Number(change) || 0);
      try {
        const after = Math.max(0, Math.floor(Number(spendableAfter) || 0));
        if (after >= _FANOUT.LOW_WATER) return [c];
        const k = Math.min(
          _FANOUT.MAX_SPLITS,
          Math.floor(c / _FANOUT.MIN_COIN),
          _FANOUT.LOW_WATER - after, // +1 coin per split beyond the single change output
        );
        if (k < 2) return [c];
        // Extra outputs weren't in the builder's fee estimate: pay for them
        // out of the change itself (~34 bytes each at 0.1 sat/byte → 4 sats,
        // rounded up) so the tx's fee rate never drops below what was quoted.
        const usable = c - (k - 1) * 4;
        if (usable < k * _FANOUT.MIN_COIN) return [c];
        const base = Math.floor(usable / k);
        const amounts = new Array(k).fill(base);
        amounts[0] += usable - base * k; // remainder onto the first coin
        return amounts;
      } catch { return [c]; }
    }

    /* ── Формулы комиссии — ОДИН источник истины ──────────────────────────
     * Вынесены из тел билдеров (были инлайн-копиями `_fee`), чтобы холодная
     * подпись (compose*) считала ровно то же, что обычный путь. Значения не
     * изменены ни на сатоши — это буквальный перенос выражений.
     * D4 = 3 места: buildOpReturnTx / buildPaymentTx / buildMultiPaymentTx.
     * buildCustomOutputsTx и buildScryptDeployTx НЕ трогаем осознанно —
     * см. docs/plans/facebox-optical-transfer-analysis.md §3.2.
     */
    // The payments that travel with a record: one { address, satoshis } or a list of them.
    const _extraOutputs = (x) => (Array.isArray(x) ? x : x ? [x] : []).map(o => ({ address: o?.address, satoshis: Math.max(0, Math.floor(Number(o?.satoshis) || 0)) })).filter(o => o.address && o.satoshis > 0);
    const _FEE = {
      // hasExtra: a yes/no, or how many
      opReturn: (nIn, nAnchors, hasExtra, dataHexLen) =>
        Math.ceil((10 + 150 * nIn + (2 + nAnchors + (Number(hasExtra) || 0)) * 35 + Math.ceil(dataHexLen / 2)) * 0.1) + 300,
      payment: (nIn) =>
        Math.ceil((10 + 150 * nIn + (2 * 35)) * 0.1) + 250,
      multiPayment: (nIn, nOuts) =>
        Math.ceil((10 + 150 * nIn + ((nOuts + 1) * 35)) * 0.1) + 250,
      // optical-gift-transfer-plan.md §7 — 1-in(each)/1-out, no change output.
      // Billed separately from `payment` so a bearer-cheque sweep isn't priced
      // as if it had a change output it will never have.
      sweep: (nIn) => Math.ceil((10 + 150 * nIn + 1 * 35) * 0.1) + 250,
    };

    async function _fetchSourceTx(Transaction, txid) {
      // Full parent tx (not just the outpoint) → proper signing of 0-conf coins
      try {
        const r = await _wocFetchWithFallback(`/tx/${txid}/hex`);
        const hex = (await r.text()).trim().replace(/^"|"$/g, '');
        if (hex.length > 10) return Transaction.fromHex(hex);
      } catch {}
      return null;
    }
    async function _addFundingInputs(SDK, tx, pk, utxos) {
      const { Transaction, P2PKH } = SDK;
      for (const utxo of utxos) {
        const sourceTx = await _fetchSourceTx(Transaction, utxo.txid);
        if (sourceTx) {
          tx.addInput({ sourceTransaction: sourceTx, sourceOutputIndex: utxo.vout, unlockingScriptTemplate: new P2PKH().unlock(pk) });
        } else {
          // No parent tx available (proxy down / fresh 0-conf not yet served
          // by WOC): the P2PKH unlock template then REQUIRES explicit
          // sourceSatoshis + lockingScript args or tx.sign() throws — a
          // latent bug in the old per-builder copies of this fallback, which
          // passed sourceSatoshis on the input but never into unlock().
          // Funding coins are always P2PKH to our own address, so the
          // locking script is reconstructable locally.
          tx.addInput({
            sourceTXID: utxo.txid, sourceOutputIndex: utxo.vout, sourceSatoshis: utxo.satoshis,
            unlockingScriptTemplate: new P2PKH().unlock(pk, 'all', false, utxo.satoshis, new P2PKH().lock(pk.toAddress().toString())),
          });
        }
      }
    }
    // Selection + build + retry in one place. buildFn(pickedUtxos, totalIn)
    // must return the signed tx hex. On a build/sign failure the selection's
    // first (largest) coin is treated as the suspect, dropped from the pool,
    // and the remaining coins are re-selected — preserving the old
    // "try the next UTXO" retry semantics, generalized to coin sets.
    // A short pool throws a proper pre-flight error carrying the wallet's
    // real combined total, not just the largest coin.
    async function _buildWithFunding(utxos, needFn, buildFn) {
      let pool = [...(utxos || [])]; let lastErr;
      while (pool.length) {
        const sel = _selectFundingUtxos(pool, needFn);
        if (sel.short) {
          throw lastErr || new Error(`Low funds: ${sel.total} sats total across ${sel.picked.length} UTXO(s), need ~${sel.need}`);
        }
        try {
          const built = await buildFn(sel.picked, sel.total);
          const rawHex = typeof built === 'string' ? built : built?.txHex;
          const plan = rawHex ? await bc.txPlan?.registerRaw?.(rawHex, { inputs: sel.picked, kind: 'wallet-funded' }) : null;
          if (!plan) for (const u of sel.picked) _markSpent(u.txid, u.vout);
          if (built && typeof built === 'object' && plan) {
            built.planHash = plan.planHash;
            built.reservationId = plan.reservationId;
          }
          return built;
        } catch (e) { lastErr = e; pool = pool.filter(u => u !== sel.picked[0]); }
      }
      throw lastErr || new Error('All UTXOs failed to build');
    }

    /* ── 1Sat ordinal inscription (draft kind `ordinal_inscribe`) ─────────
     * One shared builder for any module that mints an ordinal (first user:
     * the djNft / P16 module, docs/reviews/p16-liquid-module-nft-2026-11-12.md
     * §6.3). The Contracts `token_send`/nft_mint executor builds the same
     * transaction, but it only exists while Contracts is mounted
     * (contracts.js registers it in mount()), so a draft from any other
     * module could not be sent without opening a 1.2 MB module first.
     * Output order is the one already proven on mainnet (0494dde6…5f36):
     *   [0] 1 sat  OP_FALSE OP_IF "ord" OP_1 <type> OP_0 <content> OP_ENDIF + P2PKH(owner)  → id <txid>_0
     *   [1] 0 sat  OP_FALSE OP_RETURN <record>      (ORD|MINT|<name>|<colId>)
     *   [2…] 1 sat anchors (#MINT, ordAnchor('col:<id>') …), then change
     * The fee is the Contracts executor's formula, which counts script bytes
     * (buildCustomOutputsTx's does not — it would underpay a large inscription).
     * Unit test: unit-tests/p16-ordinal-inscribe.test.mjs (reproduces 0494dde6
     * byte for byte, 459 sat). */
    function _inscPush(hex) {
      const len = hex.length / 2;
      if (len < 0x4c) return len.toString(16).padStart(2, '0') + hex;
      if (len <= 0xff) return '4c' + len.toString(16).padStart(2, '0') + hex;
      if (len <= 0xffff) return '4d' + (len & 0xff).toString(16).padStart(2, '0') + ((len >> 8) & 0xff).toString(16).padStart(2, '0') + hex;
      return '4e' + [len & 0xff, (len >> 8) & 0xff, (len >> 16) & 0xff, (len >>> 24) & 0xff].map(x => x.toString(16).padStart(2, '0')).join('') + hex;
    }
    function _inscUtf8Hex(s) {
      return Array.from(new TextEncoder().encode(String(s))).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    function _inscriptionOutputs(spec) {
      const ct = _inscUtf8Hex(spec.contentType || 'application/octet-stream');
      const env = '0063' + _inscPush('6f7264') + '51' + _inscPush(ct) + '00' + _inscPush(String(spec.contentHex).toLowerCase()) + '68';
      const outs = [{ scriptHex: env + spec.ownerLockHex, satoshis: 1 }];
      if (spec.record) outs.push({ scriptHex: '006a' + _inscPush(_inscUtf8Hex(spec.record)), satoshis: 0 });
      for (const h of (spec.anchorLockHexes || [])) outs.push({ scriptHex: h, satoshis: 1 });
      return outs;
    }
    function _inscriptionFee(nIn, outs) {
      const base = 10 + 150 * nIn + 40 * outs.length + outs.reduce((s, o) => s + o.scriptHex.length / 2, 0);
      return Math.ceil((base + 150) * 0.1) + 400;
    }
    const _INSCRIPTION_MAX_BYTES = 300 * 1024; // same as BC_NFT_MAX_BYTES in shell.js; the Contracts form keeps its own 95 KB
    async function _buildInscriptionTx(wif, spec) {
      spec = spec || {};
      const SDK = bc.util && bc.util.sdk;
      if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
      const { Transaction, P2PKH, Script, PrivateKey } = SDK;
      const pk = PrivateKey.fromWif(wif);
      const address = pk.toAddress().toString();
      const contentHex = String(spec.contentHex || '').toLowerCase();
      if (!contentHex || !/^([0-9a-f]{2})+$/.test(contentHex)) throw new Error('Inscription content must be non-empty hex');
      if (contentHex.length / 2 > _INSCRIPTION_MAX_BYTES) throw new Error(`Inscription is ${(contentHex.length / 2048).toFixed(1)} KB — the cap is ${_INSCRIPTION_MAX_BYTES / 1024} KB`);
      const isAddr = (a) => /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(a || '');
      const owner = spec.toAddress || address;
      if (!isAddr(owner)) throw new Error('Inscription owner address is invalid');
      const lockHex = (a) => new P2PKH().lock(a).toHex();
      const anchorAddrs = (spec.anchors || [])
        .map(a => (typeof a === 'string' && a.startsWith('#')) ? bc.util.addressFromHashtag(a) : a)
        .filter(isAddr);
      const outs = _inscriptionOutputs({ ownerLockHex: lockHex(owner), contentType: spec.contentType, contentHex, record: spec.record, anchorLockHexes: anchorAddrs.map(lockHex) });
      // Optional price of the mint (Bonsai seed, plan §10 Р-4): one plain P2PKH payment after the anchors, paid from the same funding coins.
      if (spec.payTo) {
        const sats = Math.round(Number(spec.payTo.satoshis));
        if (!isAddr(spec.payTo.address)) throw new Error('The payment address is invalid');
        if (!(sats >= 1000 && sats <= 5000000)) throw new Error('The payment must be between 1,000 and 5,000,000 sat');
        outs.push({ scriptHex: lockHex(spec.payTo.address), satoshis: sats });
      }
      const totalOut = outs.reduce((s, o) => s + o.satoshis, 0);
      // Never fund with 1-sat coins: on this wallet they are ordinals / BSV-20
      // tokens, and spending one as fee would burn it.
      const utxos = ((await bc.bsv.fetchUtxos(address)) || []).filter(u => Number(u.satoshis) > 1);
      const needFn = (nIn) => totalOut + _inscriptionFee(nIn, outs) + 546;
      return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
        const tx = new Transaction();
        await _addFundingInputs(SDK, tx, pk, picked);
        for (const o of outs) tx.addOutput({ satoshis: o.satoshis, lockingScript: Script.fromHex(o.scriptHex) });
        const fee = _inscriptionFee(picked.length, outs);
        const change = totalIn - totalOut - fee;
        if (change < 546) throw new Error(`Low funds: ${totalIn} sats in, need ~${totalOut + fee + 546}`);
        for (const sats of _splitChangeAmounts(change, utxos.length - picked.length)) tx.addOutput({ satoshis: sats, lockingScript: new P2PKH().lock(address) });
        await tx.sign();
        return tx.toHex();
      });
    }

    /* ── 1Sat ordinal transfer (draft kind `ordinal_transfer`) ─────────────
     * Gives an ordinal this wallet holds to another address (djNft "Gift").
     * Self-contained like the inscription builder: no module has to be mounted.
     *
     *   input 0   the ordinal's own 1-sat output, read from its FULL parent tx
     *   input 1+  funding coins (never 1-sat coins: they are ordinals / tokens)
     *   output 0  1 sat, P2PKH(recipient) — the ordinal's sat is the first sat
     *             in and the first sat out, so indexers keep it the same ordinal
     *   output 1+ change back to this wallet
     *
     * The parent tx is mandatory. The locking script of a minted ordinal is
     * `OP_FALSE OP_IF … OP_ENDIF <P2PKH>`; the signature commits to that whole
     * script, and block explorers' JSON drops the leading OP_FALSE — a script
     * rebuilt from such JSON signs a hash the node rejects (NULLFAIL). Only the
     * raw parent bytes are trusted, and their hash must equal the outpoint's txid.
     *
     * spec: { outpoint: '<txid>_<vout>', toAddress }
     * Unit test: unit-tests/p16-ordinal-transfer.test.mjs (signatures checked
     * with the SDK's script interpreter). */
    async function _buildOrdinalTransferTx(wif, spec) {
      spec = spec || {};
      const SDK = bc.util && bc.util.sdk;
      if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
      const { Transaction, P2PKH, PrivateKey } = SDK;
      const pk = PrivateKey.fromWif(wif);
      const address = pk.toAddress().toString();
      const op = /^([0-9a-f]{64})_(\d{1,6})$/.exec(String(spec.outpoint || '').toLowerCase());
      if (!op) throw new Error('The ordinal must be given as <txid>_<vout>');
      const txid = op[1], vout = Number(op[2]);
      const isAddr = (a) => /^1[a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(a || '');
      const to = String(spec.toAddress || '').trim();
      let toLock;
      try { if (!isAddr(to)) throw new Error('bad'); toLock = new P2PKH().lock(to); } catch { throw new Error('The recipient is not a valid BSV address (it must start with 1)'); }
      if (to === address) throw new Error('The recipient is this wallet: the ordinal is already here');
      const source = await _fetchSourceTx(Transaction, txid);
      if (!source) throw new Error('Could not read the ordinal\'s transaction from the network — try again in a moment');
      if (source.id('hex') !== txid) throw new Error('The network returned a different transaction than the ordinal\'s');
      const out = source.outputs[vout];
      if (!out) throw new Error('The ordinal\'s transaction has no output ' + vout);
      if (Number(out.satoshis) !== 1) throw new Error('That output is not a 1-sat ordinal');
      const lockHex = out.lockingScript.toHex(), ownLock = new P2PKH().lock(address).toHex();
      if (!lockHex.endsWith(ownLock) && !lockHex.startsWith(ownLock)) throw new Error('This wallet does not own that ordinal');
      // WOC/Bitails /unspent never list inscription-envelope outputs (mainnet, 2026-11-17: 0494dde6…_0), so
      // "is it still in this wallet" is asked of the spend index instead. An unresolved answer is let through:
      // the network refuses a double spend itself.
      const all = (await bc.bsv.fetchUtxos(address)) || [];
      const spentCheck = bc.v2data?.checkOutputSpent ? await bc.v2data.checkOutputSpent(txid, vout).catch(() => null) : null;
      if (spentCheck && spentCheck.spent) throw new Error('That ordinal has already been sent from this wallet');
      const outs = [{ scriptHex: toLock.toHex(), satoshis: 1 }];
      const utxos = all.filter(u => Number(u.satoshis) > 1);
      const feeFor = (nFunding) => _inscriptionFee(nFunding + 1, outs);
      // the ordinal's own sat pays for output 0, so the funding coins cover the fee and the change only
      const needFn = (nIn) => feeFor(nIn) + 546;
      return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
        const tx = new Transaction();
        tx.addInput({ sourceTransaction: source, sourceOutputIndex: vout, unlockingScriptTemplate: new P2PKH().unlock(pk) });
        await _addFundingInputs(SDK, tx, pk, picked);
        tx.addOutput({ satoshis: 1, lockingScript: toLock });
        const fee = feeFor(picked.length);
        const change = totalIn - fee;
        if (change < 546) throw new Error(`Low funds: ${totalIn} sats in, need ~${fee + 546}`);
        for (const sats of _splitChangeAmounts(change, utxos.length - picked.length)) tx.addOutput({ satoshis: sats, lockingScript: new P2PKH().lock(address) });
        await tx.sign();
        return tx.toHex();
      });
    }

    /* ── Bonsai act (draft kind `ordinal_act`) ────────────────────────────
     * A care action on a Bonsai tree (docs/plans/bonsai-plan-2026-11-20.md §2.3): the ordinal is sent to THIS
     * wallet's own address and the transaction carries the journal record.
     *
     *   input 0   the ordinal's own 1-sat output (full parent tx, same rules as _buildOrdinalTransferTx)
     *   input 1+  funding coins (never 1-sat coins)
     *   output 0  1 sat, P2PKH(this wallet) — the ordinal stays the same ordinal (first sat in, first sat out)
     *   output 1  0 sat, OP_FALSE OP_RETURN <record>   (BZ|1|ACT|…, ≤ 400 bytes)
     *   output 2+ change
     *
     * Whether the action is valid is NOT decided here: the network accepts any record, and the replay of the
     * rules (bonsai-core) ignores an impossible one — see §1 of the plan. Only owner/format checks are made.
     *   output 2  (cutting / stump seed only) 1 sat, a new inscription envelope + P2PKH(this wallet) → child origin <txid>_2
     * spec: { outpoint: '<txid>_<vout>', record: 'BZ|1|ACT|…', portrait?: { contentType, contentHex }, child?: { contentType, contentHex } }
     * Unit test: unit-tests/bonsai-ordinal-act.test.mjs. */
    async function _buildOrdinalActTx(wif, spec) {
      spec = spec || {};
      const SDK = bc.util && bc.util.sdk;
      if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
      const { Transaction, P2PKH, PrivateKey } = SDK;
      const pk = PrivateKey.fromWif(wif);
      const address = pk.toAddress().toString();
      const op = /^([0-9a-f]{64})_(\d{1,6})$/.exec(String(spec.outpoint || '').toLowerCase());
      if (!op) throw new Error('The ordinal must be given as <txid>_<vout>');
      const txid = op[1], vout = Number(op[2]);
      const record = String(spec.record || '');
      if (!/^BZ\|1\|(ACT|DELEG|VOTE)\|[\x21-\x7e]+$/.test(record) || record.length > 400) throw new Error('The Bonsai record must be BZ|1|ACT|…, BZ|1|DELEG|… or BZ|1|VOTE|… (printable ASCII, up to 400 characters)');
      // Optional inscriptions riding on the same transaction (stage G):
      //   spec.portrait — output 0 carries a new envelope (the same sat, re-inscribed with a 2D portrait);
      //   spec.child    — output 2 is a NEW 1-sat inscription owned by this wallet (a cutting, or a seed on a stump).
      const envOf = (x, what) => {
        const hex = String((x && x.contentHex) || '').toLowerCase();
        if (!/^([0-9a-f]{2})+$/.test(hex)) throw new Error('The ' + what + ' content must be non-empty hex');
        if (hex.length / 2 > 4096) throw new Error('The ' + what + ' is too large (4 KB at most)');
        return '0063' + _inscPush('6f7264') + '51' + _inscPush(_inscUtf8Hex(x.contentType || 'application/json')) + '00' + _inscPush(hex) + '68';
      };
      const portraitEnv = spec.portrait ? envOf(spec.portrait, 'portrait') : '';
      const childEnv = spec.child ? envOf(spec.child, 'child inscription') : '';
      const source = await _fetchSourceTx(Transaction, txid);
      if (!source) throw new Error('Could not read the ordinal\'s transaction from the network — try again in a moment');
      if (source.id('hex') !== txid) throw new Error('The network returned a different transaction than the ordinal\'s');
      const out = source.outputs[vout];
      if (!out) throw new Error('The ordinal\'s transaction has no output ' + vout);
      if (Number(out.satoshis) !== 1) throw new Error('That output is not a 1-sat ordinal');
      const ownLockObj = new P2PKH().lock(address), ownLock = ownLockObj.toHex();
      const lockHex = out.lockingScript.toHex();
      if (!lockHex.endsWith(ownLock) && !lockHex.startsWith(ownLock)) throw new Error('This wallet does not own that ordinal');
      const all = (await bc.bsv.fetchUtxos(address)) || [];
      const spentCheck = bc.v2data?.checkOutputSpent ? await bc.v2data.checkOutputSpent(txid, vout).catch(() => null) : null;
      if (spentCheck && spentCheck.spent) throw new Error('That tree has already moved on — reload it (its latest outpoint changed)');
      const recordScriptHex = '006a' + _inscPush(_inscUtf8Hex(record));
      const outs = [{ scriptHex: portraitEnv + ownLock, satoshis: 1 }, { scriptHex: recordScriptHex, satoshis: 0 }];
      if (childEnv) outs.push({ scriptHex: childEnv + ownLock, satoshis: 1 });
      const extraSats = childEnv ? 1 : 0; // the child's sat comes from the funding coins, never from the ordinal
      const utxos = all.filter(u => Number(u.satoshis) > 1);
      const feeFor = (nFunding) => _inscriptionFee(nFunding + 1, outs);
      const needFn = (nIn) => feeFor(nIn) + extraSats + 546;
      return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
        const tx = new Transaction();
        tx.addInput({ sourceTransaction: source, sourceOutputIndex: vout, unlockingScriptTemplate: new P2PKH().unlock(pk) });
        await _addFundingInputs(SDK, tx, pk, picked);
        for (const o of outs) tx.addOutput({ satoshis: o.satoshis, lockingScript: SDK.Script.fromHex(o.scriptHex) });
        const fee = feeFor(picked.length);
        const change = totalIn - fee - extraSats;
        if (change < 546) throw new Error(`Low funds: ${totalIn} sats in, need ~${fee + 546}`);
        for (const sats of _splitChangeAmounts(change, utxos.length - picked.length)) tx.addOutput({ satoshis: sats, lockingScript: new P2PKH().lock(address) });
        await tx.sign();
        return tx.toHex();
      });
    }

    /* ── bc.ordinals: where a 1Sat ordinal is now and who holds it ───────────
     * WOC and Bitails leave inscription-envelope outputs out of /unspent (mainnet 2026-11-17: 0494dde6…_0 had
     * been unspent for months and no /unspent endpoint listed it), so "which ordinals does this address hold"
     * cannot come from bc.bsv.fetchUtxos. Two sources instead:
     *   1. the GorillaPool ordinals indexer (the 'bsv20-index' service): origin → latest location + owner,
     *      address → 1-sat outputs with their origin. It also sees a received ordinal, whose coin no longer
     *      carries the envelope.
     *   2. a chain walk from the origin: the 1Sat rule (input 0 → output 0, both 1 sat) followed through the
     *      spend index. It ends, saying so, at the first step that is not provably the same sat.
     * An unanswered question is never read as "nobody has it": callers get null / unknown:true.
     *   latest(origin)   → { outpoint, owner, spent, via } | { outpoint:null, moved:true } | { unknown:true }
     *   owned(address)   → [{ outpoint, txid, vout, origin, insc, map }] | null (indexer unreachable)
     *   owner(origin)    → address | null */
    const _ordApi = () => String(bc.net?.getServiceUrl?.('bsv20-index') || 'https://ordinals.gorillapool.io').replace(/\/+$/, '') + '/api';
    async function _ordGet(path) {
      try {
        const r = await fetch(_ordApi() + path, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        return r.ok ? await r.json() : null;
      } catch { return null; }
    }
    function _ordAddrFromLock(lockHex) {
      const m = /76a914([0-9a-f]{40})88ac$/.exec(String(lockHex || '').toLowerCase());
      const U = bc.util?.sdk?.Utils;
      if (!m || !U?.toBase58Check || !U?.toArray) return null;
      try { return U.toBase58Check(U.toArray(m[1], 'hex'), [0]); } catch { return null; }
    }
    const _ordOutpointRe = /^([0-9a-f]{64})_(\d{1,6})$/;
    // One hop of the trail: is the output spent, by what, and who holds it. The index answers first (it knows the
    // mempool within seconds and gives the owner); the spend index of the explorers is the fallback.
    async function _ordHop(txid, vout) {
      const g = await _ordGet('/txos/' + txid + '_' + vout);
      if (g && g.outpoint) {
        if (g.spend) return { spent: true, spendTxid: String(g.spend).toLowerCase(), owner: g.owner || null, known: true };
        // the index can trail a transfer by a few seconds: let the explorers' spend index veto an "unspent"
        const sp = await bc.v2data.checkOutputSpent(txid, vout).catch(() => null);
        if (sp && sp.resolved !== false && sp.spent) return { spent: true, spendTxid: String(sp.spendTxid || '').toLowerCase(), owner: g.owner || null, known: false };
        return { spent: false, spendTxid: '', owner: g.owner || null, known: true };
      }
      const sp = await bc.v2data.checkOutputSpent(txid, vout);
      if (sp.resolved === false) return null;
      return { spent: !!sp.spent, spendTxid: String(sp.spendTxid || '').toLowerCase(), owner: null, known: false };
    }
    async function _ordWalk(origin) {
      const unknown = { outpoint: null, owner: null, spent: null, unknown: true, via: 'chain' };
      let [txid, vout] = [origin.slice(0, 64), Number(origin.slice(65))];
      for (let hop = 0; hop < 64; hop++) {
        const h = await _ordHop(txid, vout);
        if (!h) return unknown;
        if (!h.spent) {
          let owner = h.owner;
          if (!owner) {
            const tx = await bc.v2data.fetchTx(txid).catch(() => null);
            const out = tx?.vout?.[vout];
            if (!out) return unknown;
            owner = _ordAddrFromLock(out.scriptPubKey?.hex);
          }
          return { outpoint: txid + '_' + vout, owner, spent: false, via: h.known ? 'index' : 'chain' };
        }
        if (!/^[0-9a-f]{64}$/.test(h.spendTxid)) return unknown;
        const next = await bc.v2data.fetchTx(h.spendTxid).catch(() => null);
        if (!next) return unknown;
        const idx = (next.vin || []).findIndex(i => String(i.txid || '').toLowerCase() === txid && Number(i.vout) === vout);
        const out0 = next.vout?.[0];
        if (idx !== 0 || !out0 || Math.round(Number(out0.value) * 1e8) !== 1) return { outpoint: null, owner: null, spent: true, moved: true, via: 'chain' };
        txid = h.spendTxid; vout = 0;
      }
      return unknown;
    }
    async function _ordLatest(origin) {
      const o = String(origin || '').toLowerCase();
      if (!_ordOutpointRe.test(o)) throw new Error('The origin must be <txid>_<vout>');
      const g = await _ordGet('/txos/' + o);
      if (g && g.outpoint && g.spend) {
        // the index has followed the transfer: its "latest" is the answer once it is there (an unconfirmed gift may not be yet)
        const l = await _ordGet('/inscriptions/' + (g.origin?.outpoint || o) + '/latest');
        if (l && l.outpoint && !l.spend) return { outpoint: l.outpoint, owner: l.owner || null, spent: false, via: 'index' };
      }
      return _ordWalk(o);
    }
    async function _ordOwned(address) {
      const out = [];
      for (let off = 0; off < 1000; off += 100) {
        const page = await _ordGet('/txos/address/' + encodeURIComponent(address) + '/unspent?limit=100&offset=' + off);
        if (!Array.isArray(page)) { if (off === 0) return null; break; }
        for (const t of page) {
          if (Number(t.satoshis) !== 1 || !t.origin?.outpoint) continue;
          out.push({ outpoint: t.outpoint, txid: t.txid, vout: Number(t.vout), origin: t.origin.outpoint, insc: t.origin.data?.insc || null, map: t.origin.data?.map || null });
        }
        if (page.length < 100) break;
      }
      return out;
    }
    bc.ordinals = {
      latest: _ordLatest,
      owned: _ordOwned,
      async owner(origin) { const l = await _ordLatest(origin).catch(() => null); return l?.owner || null; },
    };

    /* ── bc.nft: the NFTs of 1BitClaw's own apps, one rule for all ─────────────
     * Identity = the origin outpoint (where the token was minted); owner = whoever can spend the current
     * output found from it. Anchors and records only help to find tokens, never decide who owns one.
     *   tamagotchi  a contract pet. Owner = playerPubKeyHash of its state, read from the public snapshot
     *               (the indexer follows the spend chain from the mint); link /tamagotchi/<genesis txid>
     *   p16         a djNft song, a 1Sat ordinal whose JSON inscription says "p":"p16" (bc.ordinals);
     *               link /djNft/<txid>_<vout>
     * listOwned(address) → [{ kind, app, title, origin, link, detail }]; a source that cannot be reached is
     * left out rather than guessed, and `listOwned.partial` names it. */
    const _NFT_KINDS = Object.freeze({
      tamagotchi: Object.freeze({ app: 'Tamagotchi', page: 'tamagotchi', link: (o) => '/tamagotchi/' + o }),
      p16: Object.freeze({ app: 'djNft', page: 'djNft', link: (o) => '/djNft/' + o }),
      // a Bonsai tree: a 1Sat ordinal whose JSON inscription says "p":"bonsai" (docs/plans/bonsai-plan-2026-11-20.md §2.6)
      bonsai: Object.freeze({ app: 'Bonsai', page: 'bonsaft', link: (o) => '/bonsaft/' + o }),
      // an OGTOM cat: a contract UTXO (1Sat inscription, but no owner the ordinal index can see). ogtom.js finds and
      // checks it: the owner anchor history, the mint must be the template's closed box, the owner is read from the tip
      ogtom: Object.freeze({ app: 'OGTOM', page: 'ogtom', link: (o) => '/ogtom/' + o }),
      // a Starling: a contract UTXO whose owner is in its state; origin = the output it was born in, txid_vout
      starling: Object.freeze({ app: 'Starling', page: 'starling', link: (o) => '/starling/' + o }),
    });
    // Starlings: the public list says whether this address has any (the owner is bytes 1..20 of a bird's state); starling.js,
    // which names them, is loaded only then, or when there is no list and it has to read the chain itself.
    async function _nftBirds(address) {
      const pkh = _nftPkhOf(address); if (!pkh) return null;
      const snap = await bc.v2data.fetchSnapshot('starling').catch(() => null);
      if (Array.isArray(snap?.items) && !snap.items.some((b) => String(b?.state || '').slice(2, 42) === pkh)) return [];
      await window.__bcEnsureStarlingLib?.();
      if (typeof window.__v3StarlingListOwned !== 'function') return null;
      return await window.__v3StarlingListOwned(address);
    }
    // OGTOM cats and zebras: ogtom.js is loaded only when an owner anchor, hash160(pkh || 'app:ogtom') or
    // hash160(pkh || 'app:zebra'), has any history. Both come back as kind 'ogtom' (the app that opens them).
    async function _nftCats(address) {
      const pkh = _nftPkhOf(address); if (!pkh) return null;
      const sdk = bc.util?.sdk;
      if (sdk?.Hash?.hash160 && sdk?.Utils?.toBase58Check) {
        const hists = await Promise.all(['6170703a6f67746f6d', '6170703a7a65627261'].map((suffix) => {
          const anchor = sdk.Utils.toBase58Check(sdk.Hash.hash160(sdk.Utils.toArray(pkh + suffix, 'hex')), [0]);
          return bc.v2data.fetchHistory(anchor, { zeroConf: true }).catch(() => null); // one bought a minute ago counts
        }));
        if (hists.includes(null)) return null; // an anchor that was not read is not "none": the list says it is partial
        if (!hists.some((h) => h.length)) return [];
      }
      await window.__bcEnsureOgtomLib?.();
      if (typeof window.__v3OgtomListOwned !== 'function') return null;
      return await window.__v3OgtomListOwned(address);
    }
    const _nftSongCache = new Map(); // origin → { name } | null (not a P16 song)
    function _nftPkhOf(address) {
      const U = bc.util?.sdk?.Utils;
      try { const r = U.fromBase58Check(address); return U.toHex(r.data).toLowerCase(); } catch { return ''; }
    }
    async function _nftPets(address) {
      const pkh = _nftPkhOf(address); if (!pkh) return null;
      let snap = null;
      try { const r = await fetch((bc.net?.customSnapshotUrl?.('tamagotchi') || '/public-index/snapshot/tamagotchi') + '?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) snap = await r.json(); } catch {}
      if (!snap || !Array.isArray(snap.instances)) return null;
      return snap.instances.filter(i => i && String(i.owner_pkh || '').toLowerCase() === pkh && i.root_txid).map(i => {
        const sm = i.summary || {};
        return { kind: 'tamagotchi', origin: i.root_txid, title: 'Pet' + (sm.dead ? ' †' : ''), detail: `generation ${sm.generation ?? 0} · day ${sm.age ?? 0}${i.price_sats >= 2 ? ' · for sale ' + i.price_sats + ' sats' : ''}` };
      });
    }
    async function _nftSongs(address) {
      const held = await _ordOwned(address); if (!held) return null;
      const out = [];
      for (const t of held.filter(x => /^application\/json/i.test(x.insc?.file?.type || '') && (x.insc?.file?.size || 0) <= 16384).slice(0, 60)) {
        if (!_nftSongCache.has(t.origin)) {
          let rec = null;
          try {
            const r = await fetch(_ordApi().replace(/\/api$/, '') + '/content/' + t.origin, { cache: 'force-cache', signal: AbortSignal.timeout(10000) });
            const j = r.ok ? await r.json() : null;
            if (j && j.p === 'p16') rec = { kind: 'p16', name: String(j.name || '').slice(0, 48) };
            else if (j && j.p === 'bonsai' && j.v === 1) rec = { kind: 'bonsai', name: String(j.name || '').slice(0, 48) };
          } catch { continue; } // unreachable now: ask again next time, do not cache a "no"
          _nftSongCache.set(t.origin, rec);
        }
        const rec = _nftSongCache.get(t.origin);
        if (rec) out.push({ kind: rec.kind, origin: t.origin, title: rec.name || (rec.kind === 'bonsai' ? 'Unnamed bonsai' : 'Untitled song'), detail: t.outpoint === t.origin ? 'minted here' : 'received' });
      }
      return out;
    }
    bc.nft = {
      kinds: _NFT_KINDS,
      link(kind, origin) { const k = _NFT_KINDS[kind]; return k ? k.link(origin) : null; },
      async listOwned(address) {
        const [pets, songs, cats, birds] = await Promise.all([_nftPets(address).catch(() => null), _nftSongs(address).catch(() => null), _nftCats(address).catch(() => null), _nftBirds(address).catch(() => null)]);
        const partial = []; if (pets === null) partial.push('tamagotchi'); if (songs === null) partial.push('p16'); if (cats === null) partial.push('ogtom'); if (birds === null) partial.push('starling');
        const items = [...(pets || []), ...(songs || []), ...(cats || []), ...(birds || [])].map(i => ({ ...i, app: _NFT_KINDS[i.kind].app, page: _NFT_KINDS[i.kind].page, link: _NFT_KINDS[i.kind].link(i.origin) }));
        items.partial = partial;
        return items;
      },
    };

    bc.bsv = {
      async fetchUtxos(address) {
        const spent = _spentSet();
        for (const key of (bc.utxo?.activeOutpoints?.() || [])) spent.add(key);
        // Primary: through the /api/woc proxy (same-origin, no CORS/rate limit)
        // Fallback: direct requests to WOC/Bitails (works in a Node.js context)
        const isInBrowser = typeof window !== 'undefined' && window.location;
        // BUG FIX (found 2026-07-24, live mainnet poker.js testing — real
        // money, hours chasing what looked like external relay instability):
        // the plain /unspent endpoint has NO mempool awareness at all — it
        // can list a coin as spendable even though it's already referenced
        // by an unconfirmed spend sitting in the real node mempool, and a
        // broadcast built against it genuinely fails with "258: txn-mempool-
        // conflict" (reproduced with a bare hand-built tx, zero app code
        // involved, using a coin /unspent listed as free). WOC's own richer
        // /unspent/all endpoint carries an `isSpentInMempoolTx` flag that
        // /unspent simply omits — switched to it and filter accordingly.
        // Response shape differs: {address,script,result:[...],error}, not a
        // bare array; unconfirmed entries additionally have no `height` key
        // at all (not even 0) — Number(undefined||0) below still handles it.
        // Both legs go through the same Hetzner /api/* proxy — if that host
        // is down/hanging (not just erroring), a plain fetch() never
        // resolves NOR rejects, so this is the single function every
        // on-chain action (send, broadcast, balance) depends on that would
        // otherwise hang forever with zero fallback. Timeout + direct-WOC/
        // Bitails fallback mirrors bc.v2data.wocGet's fix above (both WOC
        // and Bitails serve CORS on GET, confirmed live 2026-07-28).
        const _fetchJsonTimeoutFallback = async (proxyUrl, directUrl) => {
          try {
            const r = await fetch(proxyUrl, { signal: _timeoutSig() });
            if (r.ok) return await r.json();
          } catch {}
          if (!isInBrowser || !directUrl) return null;
          try {
            const r = await fetch(directUrl, { signal: _timeoutSig() });
            return r.ok ? await r.json() : null;
          } catch { return null; }
        };
        const wocUrl = isInBrowser
          ? `${_BC_API_ORIGIN}/api/woc?path=/address/${address}/unspent/all`
          : `${_WOC}/address/${address}/unspent/all`;
        const wocDirectUrl = `${_WOC}/address/${address}/unspent/all`;
        const bitailsUrl = isInBrowser
          ? `${_BC_API_ORIGIN}/api/fetch?url=${encodeURIComponent(_BITAILS + '/address/' + address + '/unspent')}`
          : `${_BITAILS}/address/${address}/unspent`;
        const bitailsDirectUrl = `${_BITAILS}/address/${address}/unspent`;

        const [wocResult, bitailsResult] = await Promise.allSettled([
          isInBrowser ? _fetchJsonTimeoutFallback(wocUrl, wocDirectUrl) : fetch(wocUrl, { signal: _timeoutSig() }).then(r => r.ok ? r.json() : null).catch(() => null),
          isInBrowser ? _fetchJsonTimeoutFallback(bitailsUrl, bitailsDirectUrl) : fetch(bitailsUrl, { signal: _timeoutSig() }).then(r => r.ok ? r.json() : null).catch(() => null),
        ]);
        const wocRaw = wocResult.value;
        const btRaw = bitailsResult.value;
        // Accept either the new {result:[...]} wrapper or (defensively) a
        // bare array, in case the proxy or WOC itself ever reverts shape.
        const wocResultArr = Array.isArray(wocRaw?.result) ? wocRaw.result : (Array.isArray(wocRaw) ? wocRaw : []);
        const wocSpentInMempool = new Set();
        const wocList = wocResultArr
          .filter(u => {
            if (u.isSpentInMempoolTx) { wocSpentInMempool.add(`${u.tx_hash}:${Number(u.tx_pos)}`); return false; }
            return true;
          })
          .map(u => ({ txid: u.tx_hash, vout: Number(u.tx_pos), satoshis: Number(u.value), height: Number(u.height || 0) }));
        const btList = (() => { if (!btRaw) return []; const l = btRaw.unspent || btRaw; return Array.isArray(l) ? l.map(u => ({ txid: u.tx_hash||u.txid, vout: u.tx_pos!==undefined?Number(u.tx_pos):Number(u.vout), satoshis: Number(u.value||u.satoshis), height: Number(u.blockheight||u.height||0) })) : []; })();
        // Merge: WoC first (has height + mempool-awareness); Bitails (no
        // equivalent flag) only adds a UTXO WoC didn't mention AND that WoC
        // didn't itself flag spent-in-mempool — trust WoC's verdict when it
        // has one, since that's the whole point of the fix above.
        const byKey = new Map();
        for (const u of wocList) byKey.set(`${u.txid}:${u.vout}`, u);
        for (const u of btList) { const k = `${u.txid}:${u.vout}`; if (!byKey.has(k) && !wocSpentInMempool.has(k)) byKey.set(k, u); }
        const utxos = [...byKey.values()];
        // `code` tells an address that holds nothing from one nobody could read: a balance may be called 0 only in the first case.
        const answered = Array.isArray(wocRaw?.result) || Array.isArray(wocRaw) || Array.isArray(btRaw?.unspent) || Array.isArray(btRaw);
        if (!utxos.length) throw Object.assign(new Error('No UTXOs — fund address: ' + address), { code: answered ? 'NO_COINS' : 'NOT_READ' });
        const available = utxos.filter(u => !spent.has(`${u.txid}:${u.vout}`));
        if (!available.length) throw Object.assign(new Error('All UTXOs pending. Wait 30 min or fund address: ' + address), { code: 'PENDING' });
        // Sort largest first; height is available for callers that need it
        return available.sort((a, b) => b.satoshis - a.satoshis);
      },

      async buildOpReturnTx(wif, opReturnData, anchors = [], extraOutput = null) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
        const { Transaction, P2PKH, Script, PrivateKey } = SDK;
        const pk = PrivateKey.fromWif(wif);
        const address = pk.toAddress().toString();
        const utxos = await this.fetchUtxos(address);

        // Resolve outputs up front — needed for the pre-flight fee math
        const dataHex = _toHex(opReturnData);
        const anchorAddrs = [];
        for (const anchor of (anchors || [])) {
          const addr = await _anchorToAddress(anchor);
          if (addr) anchorAddrs.push(addr);
        }
        const extras = _extraOutputs(extraOutput), extraSats = extras.reduce((a, o) => a + o.satoshis, 0);
        const outSats = anchorAddrs.length + extraSats;
        // Fee (0.1 sat/byte ≈ 100 sat/kb); ~150 bytes per extra input.
        // Формула живёт в _FEE.opReturn — её же использует composeOpReturnTx.
        const _fee = (nIn) => _FEE.opReturn(nIn, anchorAddrs.length, extras.length, dataHex.length);
        const needFn = (nIn) => outSats + _fee(nIn) + 546;

        return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
          const tx = new Transaction();
          await _addFundingInputs(SDK, tx, pk, picked);
          // OP_RETURN
          tx.addOutput({ satoshis: 0, lockingScript: Script.fromASM('OP_FALSE OP_RETURN ' + dataHex) });
          // Anchor outputs
          for (const addr of anchorAddrs) tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(addr) });
          // Extra payment output (e.g. ad escrow lock)
          for (const o of extras) tx.addOutput({ satoshis: o.satoshis, lockingScript: new P2PKH().lock(o.address) });
          const fee = _fee(picked.length);
          const change = totalIn - outSats - fee;
          if (change < 546) throw new Error(`Low funds: ${totalIn} sats in, need ~${outSats + fee + 546}`);
          const spendableAfter = utxos.filter(u => Number(u.satoshis) > 1).length - picked.length;
          for (const sats of _splitChangeAmounts(change, spendableAfter)) tx.addOutput({ satoshis: sats, lockingScript: new P2PKH().lock(address) });
          await tx.sign();
          return tx.toHex();
        });
      },

      /* ══════════════════════════════════════════════════════════════════════
       * COMPOSE — сборка НЕПОДПИСАННОЙ транзакции для холодной подписи
       *
       * Требует только АДРЕС, не ключ: работает в режиме watch. Результат
       * едет на холодное устройство оптическим каналом (kind='draft.unsigned',
       * §13.3), там подписывается signComposed() и возвращается как 'tx.signed'.
       *
       * Комиссию считают те же _FEE.*, что и обычные билдеры — расхождение
       * означало бы, что холодный путь платит не столько, сколько горячий.
       *
       * ⚠️ УТОЧНЕНИЕ ПРО РЕЗЕРВИРОВАНИЕ: выбранные UTXO помечаются как
       * потраченные (_markSpent) на ВРЕМЯ цикла подписи — иначе параллельный
       * бродкаст с этого же кошелька съест их, и подписанная транзакция
       * отлетит с txn-mempool-conflict. TTL трекера 30 минут, чего хватает на
       * ручной цикл. Локальный трекер НЕ защищает от других устройств того же
       * кошелька — см. §3.3, это ожидаемый исход, а не авария.
       * ════════════════════════════════════════════════════════════════════ */

      /** Общая часть: выбрать UTXO, собрать входы без unlockingScript. */
      async _composeCommon(address, utxos, needFn, buildOutputs, feeFn) {
        const SDK = bc.util && bc.util.sdk;
        const { Transaction, Script } = SDK;
        return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
          const tx = new Transaction();
          for (const u of picked) {
            // ⚠️ ПУСТОЙ unlockingScript обязателен. Без него @bsv/sdk бросает
            // 'unlockingScript is undefined' прямо в toHex() — то есть собрать
            // неподписанную транзакцию «просто не задав скрипт» нельзя.
            // Пустой scriptSig — стандартное представление неподписанного входа.
            tx.addInput({
              sourceTXID: u.txid, sourceOutputIndex: u.vout, sourceSatoshis: u.satoshis,
              unlockingScript: new Script(), sequence: 0xffffffff,
            });
          }
          const fee = feeFn(picked.length);
          const spendableAfter = utxos.filter(u => Number(u.satoshis) > 1).length - picked.length;
          const change = buildOutputs(tx, totalIn, fee, spendableAfter);
          if (change < 546) throw new Error(`Low funds: ${totalIn} sats in, need ~${totalIn - change + 546}`);
          return {
            v: 1,
            txHex: tx.toHex(),
            inputs: picked.map((u, i) => ({
              prevTxid: u.txid, outputIndex: u.vout, inputIndex: i,
              satoshis: u.satoshis,
              script: new SDK.P2PKH().lock(address).toHex(),
              sigHashType: 0x41,
            })),
            changeAddr: address,
            fee, totalIn, change,
          };
        });
      },

      async composeOpReturnTx(address, opReturnData, anchors = [], extraOutput = null) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
        const { Script, P2PKH } = SDK;
        if (!address) throw new Error('composeOpReturnTx: address required');
        const utxos = await this.fetchUtxos(address);
        const dataHex = _toHex(opReturnData);
        const anchorAddrs = [];
        for (const anchor of (anchors || [])) {
          const addr = await _anchorToAddress(anchor);
          if (addr) anchorAddrs.push(addr);
        }
        const extras = _extraOutputs(extraOutput), extraSats = extras.reduce((a, o) => a + o.satoshis, 0);
        const outSats = anchorAddrs.length + extraSats;
        const feeFn = (nIn) => _FEE.opReturn(nIn, anchorAddrs.length, extras.length, dataHex.length);
        const needFn = (nIn) => outSats + feeFn(nIn) + 546;
        return this._composeCommon(address, utxos, needFn, (tx, totalIn, fee, spendableAfter) => {
          tx.addOutput({ satoshis: 0, lockingScript: Script.fromASM('OP_FALSE OP_RETURN ' + dataHex) });
          for (const a of anchorAddrs) tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(a) });
          for (const o of extras) tx.addOutput({ satoshis: o.satoshis, lockingScript: new P2PKH().lock(o.address) });
          const change = totalIn - outSats - fee;
          if (change >= 546) for (const s of _splitChangeAmounts(change, spendableAfter)) tx.addOutput({ satoshis: s, lockingScript: new P2PKH().lock(address) });
          return change;
        }, feeFn);
      },

      async composePaymentTx(address, toAddr, amountSats) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
        const { P2PKH } = SDK;
        const payout = Math.max(1, Math.floor(Number(amountSats) || 0));
        if (!address || !toAddr || payout <= 0) throw new Error('composePaymentTx: address, toAddr and amount required');
        const utxos = await this.fetchUtxos(address);
        const feeFn = (nIn) => _FEE.payment(nIn);
        const needFn = (nIn) => payout + feeFn(nIn) + 546;
        return this._composeCommon(address, utxos, needFn, (tx, totalIn, fee, spendableAfter) => {
          tx.addOutput({ satoshis: payout, lockingScript: new P2PKH().lock(toAddr) });
          const change = totalIn - payout - fee;
          if (change >= 546) for (const s of _splitChangeAmounts(change, spendableAfter)) tx.addOutput({ satoshis: s, lockingScript: new P2PKH().lock(address) });
          return change;
        }, feeFn);
      },

      async composeMultiPaymentTx(address, outputs) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
        const { P2PKH } = SDK;
        const outs = (Array.isArray(outputs) ? outputs : [])
          .map(o => ({ toAddr: o.toAddr, satoshis: Math.max(1, Math.floor(Number(o.sats ?? o.satoshis) || 0)) }))
          .filter(o => o.toAddr && o.satoshis > 0);
        if (!outs.length) throw new Error('composeMultiPaymentTx: no valid outputs');
        const totalPayout = outs.reduce((s, o) => s + o.satoshis, 0);
        const utxos = await this.fetchUtxos(address);
        const feeFn = (nIn) => _FEE.multiPayment(nIn, outs.length);
        const needFn = (nIn) => totalPayout + feeFn(nIn) + 546;
        return this._composeCommon(address, utxos, needFn, (tx, totalIn, fee, spendableAfter) => {
          for (const o of outs) tx.addOutput({ satoshis: o.satoshis, lockingScript: new P2PKH().lock(o.toAddr) });
          const change = totalIn - totalPayout - fee;
          if (change >= 546) for (const s of _splitChangeAmounts(change, spendableAfter)) tx.addOutput({ satoshis: s, lockingScript: new P2PKH().lock(address) });
          return change;
        }, feeFn);
      },

      /**
       * Sweep the entire balance of a single external key to `toAddr`.
       * The key does NOT belong to this wallet — it arrives from a gift QR, or
       * is derived from our own WIF for a reclaim (optical-gift-transfer-plan.md
       * §7). Nothing here touches bc.wallet.signer(), which is why a watch-only
       * device can claim a gift.
       *
       * No funding input, no change output: everything minus fee goes to
       * `toAddr`, and the coin pays its own fee or the sweep refuses.
       *
       * @param {string} fromWif  key that owns the coin(s)
       * @param {string} toAddr   destination
       * @param {object} [known]  {txid, vout, satoshis} — skip fetchUtxos entirely
       *                          (0-conf path, §5.3: the gift QR already carries
       *                          the funding outpoint)
       * @returns {{txHex:string, fee:number, swept:number, outputSats:number}}
       */
      async sweepKeyTx(fromWif, toAddr, known, opts = {}) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
        const { Transaction, P2PKH, PrivateKey } = SDK;
        if (!fromWif || !toAddr) throw new Error('sweepKeyTx: fromWif and toAddr required');
        const key = PrivateKey.fromWif(fromWif);
        const fromAddr = key.toAddress().toString();
        const utxos = (known && known.txid)
          ? [{ txid: known.txid, vout: Number(known.vout || 0), satoshis: Number(known.satoshis || 0) }]
          : await this.fetchUtxos(fromAddr);
        if (!utxos.length) throw new Error('sweepKeyTx: no coin at ' + fromAddr);
        const totalIn = utxos.reduce((s, u) => s + Number(u.satoshis || 0), 0);
        // opts.opReturn (2026-12-10, bc.wfGuest): a record travelling in the
        // SAME transaction as the sweep — a guest's seat claim is proven by
        // the fact that only the invite key could spend the invite coin.
        const dataHex = opts && opts.opReturn ? _toHex(opts.opReturn) : '';
        const fee = _FEE.sweep(utxos.length) + (dataHex ? Math.ceil((dataHex.length / 2 + 12) * 0.1) + 1 : 0);
        const outputSats = totalIn - fee;
        if (outputSats < 1) throw new Error(`Coin too small to sweep: ${totalIn} sat, fee ~${fee} sat`);
        const tx = new Transaction();
        if (dataHex) tx.addOutput({ satoshis: 0, lockingScript: SDK.Script.fromASM('OP_FALSE OP_RETURN ' + dataHex) });
        // Gift coins are always plain P2PKH to their own derived address — the
        // locking script is reconstructable locally, same fallback shape
        // _addFundingInputs uses when no parent tx is available (§5.3), used
        // here unconditionally so a fresh 0-conf `known` coin needs no lookup.
        const lockScript = new P2PKH().lock(fromAddr);
        for (const u of utxos) {
          tx.addInput({
            sourceTXID: u.txid, sourceOutputIndex: u.vout, sourceSatoshis: u.satoshis,
            unlockingScriptTemplate: new P2PKH().unlock(key, 'all', false, u.satoshis, lockScript),
          });
        }
        tx.addOutput({ satoshis: outputSats, lockingScript: new P2PKH().lock(toAddr) });
        await tx.sign();
        // ⚠️ Do NOT _markSpent here — that tracker guards THIS WALLET's own
        // funding coins for 30 minutes; a swept gift coin belongs to a derived
        // key that isn't the wallet's spending address, and polluting the
        // tracker would be a silent, hard-to-find bug later (§7).
        return { txHex: tx.toHex(), fee, swept: totalIn, outputSats };
      },

      /**
       * ХОЛОДНАЯ СТОРОНА: подписать собранную транзакцию локальным WIF.
       * Работает БЕЗ СЕТИ — суммы входов и locking-скрипты приезжают в
       * `composed.inputs`, поэтому _fetchSourceTx не нужен.
       *
       * ⚠️ Подделать `satoshis` во входах бесполезно: sighash включает сумму,
       * неверное значение даёт невалидную подпись. Но ПОКАЗЫВАТЬ пользователю
       * их как истину нельзя — см. describeComposed() и §2.2.
       */
      async signComposed(composed, wif) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available');
        const { Transaction, P2PKH, PrivateKey, Script } = SDK;
        if (!composed || !composed.txHex || !Array.isArray(composed.inputs)) throw new Error('signComposed: {txHex, inputs[]} required');
        const pk = PrivateKey.fromWif(wif);
        const myAddr = pk.toAddress().toString();
        const parsed = Transaction.fromHex(composed.txHex);
        if (!parsed.inputs.length) throw new Error('signComposed: transaction has no inputs');
        if (parsed.inputs.length !== composed.inputs.length) throw new Error('signComposed: input count does not match inputs[]');

        const tx = new Transaction();
        for (let i = 0; i < parsed.inputs.length; i++) {
          const d = composed.inputs[i];
          const lock = d.script ? Script.fromHex(d.script) : new P2PKH().lock(myAddr);
          tx.addInput({
            sourceTXID: d.prevTxid, sourceOutputIndex: d.outputIndex, sourceSatoshis: d.satoshis,
            unlockingScriptTemplate: new P2PKH().unlock(pk, 'all', false, d.satoshis, lock),
          });
        }
        for (const o of parsed.outputs) tx.addOutput({ satoshis: o.satoshis, lockingScript: o.lockingScript });
        await tx.sign();
        return tx.toHex();
      },

      /**
       * ХОЛОДНАЯ СТОРОНА: что именно я подписываю (§2.2).
       * Разбирает raw tx САМОСТОЯТЕЛЬНО и отдаёт выходы из БАЙТОВ, а не из
       * присланной сводки. Никогда не доверять meta горячей стороны.
       */
      describeComposed(composed, myAddress) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available');
        const { Transaction } = SDK;
        const tx = Transaction.fromHex(composed.txHex);
        if (!tx.inputs.length) throw new Error('not a valid transaction (no inputs)');
        const outputs = tx.outputs.map((o, vout) => {
          const asm = (() => { try { return o.lockingScript.toASM(); } catch { return ''; } })();
          // ⚠️ OP_RETURN определяем ПО БАЙТАМ, а не по toASM(). После
          // round-trip через toHex()/fromHex() @bsv/sdk теряет токен
          // 'OP_RETURN' в toASM() — а холодная сторона получает транзакцию
          // именно как hex, то есть всегда после round-trip. Проверка по
          // тексту молча считала бы OP_RETURN обычным выходом. Тот же вывод
          // уже сделан в bc.txEnvelope (_txEnvDecodeOpReturn — byte-level).
          const scriptHex = (() => { try { return o.lockingScript.toHex().toLowerCase(); } catch { return ''; } })();
          const isOpReturn = scriptHex.startsWith('6a') || scriptHex.startsWith('006a');
          let address = null;
          try {
            const p = asm.split(' ');
            if (p[0] === 'OP_DUP' && p[1] === 'OP_HASH160' && /^[0-9a-f]{40}$/i.test(p[2] || '')) {
              address = SDK.Utils.toBase58Check(SDK.Utils.toArray(p[2], 'hex'), [0]);
            }
          } catch {}
          let record = null;
          if (isOpReturn) { try { record = _txEnvDecodeOpReturn(o.lockingScript); } catch {} }
          return {
            vout, satoshis: o.satoshis, address, isOpReturn, record,
            isMine: !!(address && myAddress && address === myAddress),
          };
        });
        const totalIn = (composed.inputs || []).reduce((s, i) => s + (Number(i.satoshis) || 0), 0);
        const totalOut = outputs.reduce((s, o) => s + (Number(o.satoshis) || 0), 0);
        const fee = totalIn - totalOut;
        /* ⚠️ Ставку надо делить на размер ПОДПИСАННОЙ транзакции. Холодная
         * сторона всегда получает НЕподписанную (в этом весь смысл), а у неё
         * unlockingScript пустой — она короче реальной примерно на 107 B на
         * каждый вход (P2PKH scriptSig: 1 + ~72 DER + 1 + 33 pubkey). Деление
         * на неё завышало показанную ставку в 1.3–2.5× — тем сильнее, чем
         * больше входов (замер: 1 вход 2.26 против реальных 1.30; 3 входа
         * 1.64 против 0.66) — и заставляло порог «аномально высокая комиссия»
         * срабатывать ложно. Экран, который существует ровно ради того, чтобы
         * показать пользователю правду о подписываемом (§2.2), показывал не
         * ту цифру. Уже подписанная tx сюда тоже приходит (сверка F3) — у неё
         * пустых входов нет, поправка = 0, поведение не меняется. */
        const P2PKH_SIG_BYTES = 107;
        const rawBytes = composed.txHex.length / 2;
        const unsignedInputs = tx.inputs.filter(i => {
          try { return !i.unlockingScript || i.unlockingScript.toHex().length === 0; } catch { return true; }
        }).length;
        const sizeBytes = rawBytes + unsignedInputs * P2PKH_SIG_BYTES;
        const feeRate = fee / Math.max(1, sizeBytes);
        const warnings = [];
        if (fee < 0) warnings.push('Negative fee — input amounts do not add up against outputs');
        if (feeRate > 5) warnings.push(`Fee is unusually high: ${fee} sat (${feeRate.toFixed(2)} sat/byte)`);
        const foreign = outputs.filter(o => !o.isOpReturn && !o.isMine && o.satoshis > 1);
        const change = outputs.filter(o => o.isMine);
        if (myAddress && !change.length) warnings.push('No output goes to your address — the change will not come back to you');
        return { txid: tx.id('hex'), inputs: composed.inputs || [], outputs, totalIn, totalOut, fee, feeRate,
                 rawBytes, sizeBytes, unsignedInputs, foreign, change, warnings };
      },

      async buildPaymentTx(wif, toAddr, amountSats) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
        const { Transaction, P2PKH, PrivateKey } = SDK;
        const pk = PrivateKey.fromWif(wif);
        const address = pk.toAddress().toString();
        const payout = Math.max(1, Math.floor(Number(amountSats) || 0));
        if (!toAddr || payout <= 0) throw new Error('Invalid payout draft');
        const utxos = await this.fetchUtxos(address);

        const _fee = (nIn) => _FEE.payment(nIn);
        const needFn = (nIn) => payout + _fee(nIn) + 546;

        return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
          const tx = new Transaction();
          await _addFundingInputs(SDK, tx, pk, picked);
          tx.addOutput({ satoshis: payout, lockingScript: new P2PKH().lock(toAddr) });
          const fee = _fee(picked.length);
          const change = totalIn - payout - fee;
          if (change < 546) throw new Error(`Low funds: ${totalIn} sats in, need ~${payout + fee + 546}`);
          const spendableAfter = utxos.filter(u => Number(u.satoshis) > 1).length - picked.length;
          for (const sats of _splitChangeAmounts(change, spendableAfter)) tx.addOutput({ satoshis: sats, lockingScript: new P2PKH().lock(address) });
          await tx.sign();
          return tx.toHex();
        });
      },

      // v2 plan Фаза 4.2 — multi-output P2PKH in ONE tx (mindmap "payment_split"
      // step kind). buildPaymentTx above is single-recipient only (noted as a gap
      // by mindmap.js's Фаза 3.4 Group-node refusal) — this is the real thing.
      async buildMultiPaymentTx(wif, outputs) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
        const { Transaction, P2PKH, PrivateKey } = SDK;
        const pk = PrivateKey.fromWif(wif);
        const address = pk.toAddress().toString();
        const outs = (Array.isArray(outputs) ? outputs : [])
          .map(o => ({ toAddr: o.toAddr, satoshis: Math.max(1, Math.floor(Number(o.sats ?? o.satoshis) || 0)) }))
          .filter(o => o.toAddr && o.satoshis > 0);
        if (!outs.length) throw new Error('buildMultiPaymentTx: no valid outputs');
        const totalPayout = outs.reduce((s, o) => s + o.satoshis, 0);
        const utxos = await this.fetchUtxos(address);

        const _fee = (nIn) => _FEE.multiPayment(nIn, outs.length);
        const needFn = (nIn) => totalPayout + _fee(nIn) + 546;

        return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
          const tx = new Transaction();
          await _addFundingInputs(SDK, tx, pk, picked);
          for (const o of outs) tx.addOutput({ satoshis: o.satoshis, lockingScript: new P2PKH().lock(o.toAddr) });
          const fee = _fee(picked.length);
          const change = totalIn - totalPayout - fee;
          if (change < 546) throw new Error(`Low funds: ${totalIn} sats in, need ~${totalPayout + fee + 546}`);
          const spendableAfter = utxos.filter(u => Number(u.satoshis) > 1).length - picked.length;
          for (const sats of _splitChangeAmounts(change, spendableAfter)) tx.addOutput({ satoshis: sats, lockingScript: new P2PKH().lock(address) });
          await tx.sign();
          return tx.toHex();
        });
      },

      // H2.1/W23 fix (round-5b, 2026-07-22) — generic raw-output tx builder for
      // shell.js's mindmap_cltv_*/mindmap_escrow_purchase executors. Those used
      // to hand-roll their OWN builder against the LEGACY bsv 1.5.x API
      // (Transaction.Input.PublicKeyHash, Script.buildPublicKeyHashOut,
      // crypto.Hash.sha256ripemd160, PrivateKey.fromWIF) — but `window.bsv` in
      // this production build is actually the MODERN @bsv/sdk (confirmed live:
      // no Transaction.Input.PublicKeyHash, no Script.buildPublicKeyHashOut, no
      // crypto.Hash, PrivateKey.fromWIF undefined — only lowercase fromWif; the
      // ONLY place a real legacy bsv lib gets loaded is poker.js/scrypt-lib.js/
      // voxel.js's temporary window.__bsvClassic swap-and-restore trick, which
      // shell.js's CLTV code never used). Every one of those 4 executors could
      // never have broadcast anything, ever — found live testing W23's escrow
      // step, the first time ANY of them was ever exercised. This reuses the
      // SAME modern-SDK funding helpers (_addFundingInputs/_buildWithFunding)
      // buildPaymentTx/buildMultiPaymentTx above already use successfully,
      // generalized to an arbitrary output list ({scriptHex,satoshis} or
      // {address,satoshis}) instead of a fixed P2PKH-only shape.
      async buildCustomOutputsTx(wif, outputs, locktime = 0) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
        const { Transaction, P2PKH, Script, PrivateKey } = SDK;
        const pk = PrivateKey.fromWif(wif);
        const address = pk.toAddress().toString();
        const outs = (Array.isArray(outputs) ? outputs : [])
          .map(o => ({ satoshis: Math.max(0, Math.floor(Number(o.satoshis) || 0)), scriptHex: o.scriptHex || null, address: o.address || null }))
          .filter(o => o.scriptHex || o.address);
        if (!outs.length) throw new Error('buildCustomOutputsTx: no valid outputs');
        const totalOut = outs.reduce((s, o) => s + o.satoshis, 0);
        const utxos = await this.fetchUtxos(address);

        const _fee = (nIn) => Math.ceil((10 + 150 * nIn + ((outs.length + 1) * 40)) * 0.1) + 300;
        const needFn = (nIn) => totalOut + _fee(nIn) + 546;

        return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
          const tx = new Transaction();
          await _addFundingInputs(SDK, tx, pk, picked);
          for (const o of outs) {
            const lockingScript = o.scriptHex ? Script.fromHex(o.scriptHex) : new P2PKH().lock(o.address);
            tx.addOutput({ satoshis: o.satoshis, lockingScript });
          }
          const fee = _fee(picked.length);
          const change = totalIn - totalOut - fee;
          if (change < 546) throw new Error(`Low funds: ${totalIn} sats in, need ~${totalOut + fee + 546}`);
          const spendableAfter = utxos.filter(u => Number(u.satoshis) > 1).length - picked.length;
          for (const sats of _splitChangeAmounts(change, spendableAfter)) tx.addOutput({ satoshis: sats, lockingScript: new P2PKH().lock(address) });
          if (locktime) tx.lockTime = locktime;
          await tx.sign();
          return tx.toHex();
        });
      },

      // 1Sat ordinal inscription — see _buildInscriptionTx above.
      // spec: { contentType, contentHex, record?, anchors?, toAddress? } → signed tx hex
      buildInscriptionTx(wif, spec) { return _buildInscriptionTx(wif, spec); },
      // 1Sat ordinal transfer (djNft gift) — see _buildOrdinalTransferTx above.
      buildOrdinalTransferTx(wif, spec) { return _buildOrdinalTransferTx(wif, spec); },
      // Bonsai care action: the ordinal goes to this wallet itself + a BZ| record — see _buildOrdinalActTx above.
      buildOrdinalActTx(wif, spec) { return _buildOrdinalActTx(wif, spec); },
      inscriptionFee(nIn, outs) { return _inscriptionFee(nIn, outs); },

      // ── 0-conf funding consolidation (2026-07-20) ──────────────────────
      // The "higher-level" fix for every single-funding-coin spend executor
      // (scrypt-lib.js): when no SINGLE coin covers `minimum` but several
      // combined would, merge them into ONE fresh self-owned coin and return
      // its descriptor for immediate 0-conf chaining. The contract spend then
      // still sees exactly one funding input at whatever index its covenant
      // asserts (prevouts slicing etc.) — nothing changes on-chain, which is
      // why this is safe for ALL executors, unlike multi-input funding.
      //
      // ASSET SAFETY (non-negotiable): ordinals / BSV-20 tokens live at the
      // wallet's own address as 1-sat coins — sweeping one into a plain
      // payment would DESTROY the asset. Consolidation never consumes coins
      // ≤ 1 sat, plus anything in the caller's `exclude` outpoint list
      // (contract instance / oracle / companion coins).
      //
      // The returned coin does NOT round-trip through the indexer: WOC's
      // post-broadcast lag would hide it. txid/vout/satoshis/rawHex are all
      // known locally, so the caller can chain against it instantly.
      // Raw hex of a tx THIS TAB broadcast in the last 30 min, straight from the
      // _PENDING_PARENTS cache _registerParent fills on every successful
      // broadcast. Added 2026-07-25 for the TX_PUSH fast path, which used to go
      // back to WOC for bytes it had just held in memory — see
      // _oPushTxForSentItem. Returns null when unknown (evicted, older than the
      // TTL, over the 64KB skip limit, or broadcast by a different tab).
      getCachedRawHex(txid) {
        try { return _PENDING_PARENTS.get(String(txid || '').toLowerCase())?.hex || null; }
        catch { return null; }
      },

      async ensureFundingCoin({ address, minimum, exclude = [] } = {}) {
        const min = Math.max(1, Math.floor(Number(minimum) || 0));
        const addr = address || bc.wallet?.getAddress?.();
        if (!addr) throw new Error('ensureFundingCoin: no wallet address');
        const excl = new Set((exclude || []).map(s => String(s).toLowerCase()));
        const all = await this.fetchUtxos(addr);
        const usable = all.filter(u => Number(u.satoshis) > 1 && !excl.has(`${String(u.txid).toLowerCase()}:${Number(u.vout)}`));
        // 1) A single coin already covers it — nothing to do (fetchUtxos
        //    sorts largest-first, so this picks the same coin the old
        //    single-coin selectors would have).
        const single = usable.find(u => Number(u.satoshis) >= min);
        if (single) return single;
        // 2) Greedy largest-first over asset-safe coins until the merged
        //    output (total − fee) covers the minimum.
        const safe = usable.filter(u => Number(u.satoshis) > 1);
        const _fee = (nIn) => Math.ceil((10 + 150 * nIn + 35) * 0.1) + 250;
        const picked = []; let total = 0;
        for (const u of safe) {
          picked.push(u); total += Number(u.satoshis);
          if (picked.length >= 2 && (total - _fee(picked.length)) >= min) break;
        }
        const fee = _fee(picked.length);
        const outSats = total - fee;
        if (picked.length < 2 || outSats < min) {
          throw new Error(`Low funds: no single coin ≥ ${min} sats, and consolidating ${picked.length} asset-safe coin(s) (${total} sats, ~${fee} fee) can't reach it`);
        }
        // 3) Build + sign the N→1 self-payment (WIF or Yours Wallet).
        const wif = bc.wallet?.getWif?.();
        let hex;
        if (wif) {
          const SDK = bc.util?.sdk;
          if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
          const { Transaction, P2PKH, PrivateKey } = SDK;
          const pk = PrivateKey.fromWif(wif);
          const tx = new Transaction();
          await _addFundingInputs(SDK, tx, pk, picked);
          tx.addOutput({ satoshis: outSats, lockingScript: new P2PKH().lock(addr) });
          await tx.sign();
          hex = tx.toHex();
        } else if (typeof window !== 'undefined' && window.yours?.getSignatures && window.bsv) {
          // Yours mode: note this means an extra signature popup before the
          // actual spend — labeled clearly so the user knows what it is.
          const bsvLib = window.bsv;
          const p2pkhScript = bsvLib.Script.buildPublicKeyHashOut(addr);
          const tx = new bsvLib.Transaction();
          for (const u of picked) {
            tx.addInput(new bsvLib.Transaction.Input.PublicKeyHash({
              output: new bsvLib.Transaction.Output({ script: p2pkhScript, satoshis: u.satoshis }),
              prevTxId: u.txid, outputIndex: u.vout, script: bsvLib.Script.empty(), sequenceNumber: 0xffffffff,
            }));
          }
          tx.addOutput(new bsvLib.Transaction.Output({ script: p2pkhScript, satoshis: outSats }));
          const rawtx = tx.serialize({ disableIsFullySigned: true });
          const sigs = await window.yours.getSignatures({ rawtx, sigRequests: picked.map((u, i) => ({
            prevTxid: u.txid, outputIndex: u.vout, inputIndex: i,
            satoshis: u.satoshis, script: p2pkhScript.toHex(), sigHashType: 0x41,
          })) });
          for (const sig of (Array.isArray(sigs) ? sigs : [sigs])) {
            const idx = Number(sig.inputIndex);
            if (!(idx >= 0 && idx < tx.inputs.length)) continue;
            tx.inputs[idx].setScript(bsvLib.Script.fromASM(`${sig.sig} ${sig.publicKey}`));
          }
          hex = tx.serialize();
        } else {
          throw new Error('ensureFundingCoin: no signer available (WIF or Yours Wallet required)');
        }
        const txid = await this.broadcast(hex);
        for (const u of picked) _markSpent(u.txid, u.vout);
        try { bc.txHistory?.add?.({ txid, kind: 'utxo_consolidation', label: `UTXO consolidation: ${picked.length} coins → ${outSats} sats` }); } catch {}
        try { window.dispatchEvent(new CustomEvent('bc:utxo:consolidated', { detail: { txid, satoshis: outSats, mergedInputs: picked.length } })); } catch {}
        return { txid, vout: 0, satoshis: outSats, height: 0, rawHex: hex, consolidated: true, mergedInputs: picked.length };
      },

      // Rewritten 2026-07-20 (found while root-causing the scrypt_deploy hang
      // above): this used to be written against the legacy bsv v1.5.x API
      // (window.bsv, bsvLib.PrivateKey.fromWIF, Transaction.Input.PublicKeyHash,
      // Script.buildPublicKeyHashOut, tx.serialize()) — but window.bsv only
      // ever resolves to the modern @bsv/sdk build (bsv.browser.min.js), which
      // has none of those; PrivateKey.fromWIF alone was "is not a function",
      // and fixing just that would have hit the next undefined call immediately
      // after. Nothing in the boot sequence ever loads a real legacy bsv
      // instance for this function (unlike poker.js's _ensureBsvLib(), which
      // does exactly that before its own signing calls) — so WIF-mode
      // scrypt_deploy broadcasts were never actually able to sign successfully
      // on this path. Rewritten against bc.util.sdk, mirroring the already-
      // working buildOpReturnTx/buildPaymentTx above (same file, same object).
      // Recomputes a scrypt_deploy draft's locking script from contract+
      // initState when the draft doesn't carry lockingScriptHex directly
      // (contracts.js's deploy handler stops storing it — see the comment
      // there — precisely so a multi-MB compiled script never has to sit in
      // bc_v3_outbox/localStorage while pending). Mirrors scrypt-lib.js's
      // gateSpendExecution adapter auto-install, but for deploy: the
      // contract doesn't exist on-chain yet, so there's nothing to fetch —
      // only createLockingScript(initState) can reproduce it, and it's pure/
      // deterministic so the result is byte-identical to what the deploy
      // form built.
      async _recomputeScryptLockingScript(draft) {
        const contractName = draft?.contract || draft?.meta?.contractName || '';
        if (!contractName) throw new Error('Missing contract name — cannot recompute locking script');
        const lib = await window.__bcEnsureScryptLib?.(bc);
        let adapter = lib?.getAdapter?.(contractName);
        if (!adapter) {
          await window.__bcEnsureContractsAdapterLoader?.();
          if (typeof window.__bc_loadScryptAdapter === 'function') await window.__bc_loadScryptAdapter(contractName);
          adapter = lib?.getAdapter?.(contractName);
        }
        // an F2 TEMPLATE contract has no CDN file — the draft carries its template identity, rebuild from it (G7/G8)
        if (!adapter && draft?.meta?.f2Template && lib?.ensureF2AdapterFromIdentity) {
          await lib.ensureF2AdapterFromIdentity(contractName, draft.meta.f2Template);
          adapter = lib.getAdapter?.(contractName);
        }
        if (!adapter) throw new Error(`Adapter not found: ${contractName} — cannot recompute locking script`);
        if (typeof adapter.createLockingScript !== 'function') throw new Error(`Adapter for ${contractName} has no createLockingScript`);
        const script = adapter.createLockingScript(draft.initState || {});
        if (!/^[0-9a-f]+$/i.test(script) || script.length % 2 !== 0) {
          throw new Error(`${contractName}: recomputed locking script is not valid hex (constructor placeholders?)`);
        }
        return script;
      },

      async buildScryptDeployTx(wif, draft) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('BSV SDK not available (need liquid_fast context)');
        const { Transaction, P2PKH, Script, PrivateKey } = SDK;
        const lockingScriptHex = draft?.lockingScriptHex || await this._recomputeScryptLockingScript(draft);
        const pk = PrivateKey.fromWif(wif);
        const address = pk.toAddress().toString();
        const utxos = await this.fetchUtxos(address);
        const anchorAddrs = await _resolveAnchors(draft.anchors || []);
        const contractSats = Math.max(1, Math.floor(Number(draft.satoshis || draft.sats || 1)));
        const contractScript = _scriptFromHex(SDK, lockingScriptHex, 'Contract locking script');
        const recordHex = draft.record ? _toHex(draft.record) : '';

        const scriptBytes = String(lockingScriptHex || '').length / 2;
        const opReturnBytes = recordHex ? Math.ceil(recordHex.length / 2) + 8 : 0;
        // outputs: contract + optional OP_RETURN + anchors + change
        const nOut = 1 + (recordHex ? 1 : 0) + anchorAddrs.length + 1;
        const _fee = (nIn) => Math.ceil((10 + 180 + 150 * (nIn - 1) + nOut * 35 + scriptBytes + opReturnBytes) * 0.1) + 500;
        const needFn = (nIn) => contractSats + anchorAddrs.length + _fee(nIn) + 546;

        return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
          const tx = new Transaction();
          await _addFundingInputs(SDK, tx, pk, picked);

          // vout 0 is the actual sCrypt contract UTXO.
          tx.addOutput({ satoshis: contractSats, lockingScript: contractScript });
          if (recordHex) {
            tx.addOutput({ satoshis: 0, lockingScript: Script.fromASM('OP_FALSE OP_RETURN ' + recordHex) });
          }
          for (const addr of anchorAddrs) {
            tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(addr) });
          }
          const fee = _fee(picked.length);
          const change = totalIn - contractSats - anchorAddrs.length - fee;
          if (change < 546) throw new Error(`Low funds: ${totalIn} sats in, need ~${contractSats + anchorAddrs.length + fee + 546}`);
          // NO change fan-out here (unlike buildOpReturnTx/buildPaymentTx):
          // contract tooling may assume a fixed output layout around the
          // instance UTXO — same reasoning that keeps funding single-input.
          tx.addOutput({ satoshis: change, lockingScript: new P2PKH().lock(address) });

          await tx.sign();
          return tx.toHex();
        });
      },

      // Build OP_RETURN TX signed via YoursWallet (uses legacy window.bsv for serialize hack)
      async buildOpReturnTxYours(address, opReturnData, anchors = [], extraOutput = null) {
        const bsvLib = window.bsv;
        if (!bsvLib) throw new Error('Legacy bsv library not available');
        const yours = window.yours;
        if (!yours || typeof yours.getSignatures !== 'function') throw new Error('Yours Wallet not connected');
        const utxos = await this.fetchUtxos(address);
        if (!utxos.length) throw new Error('No UTXOs available');

        // Build OP_FALSE OP_RETURN script using @bsv/sdk if available, else legacy
        let dataScriptHex;
        const SDK = bc.util?.sdk;
        if (SDK?.Script) {
          dataScriptHex = SDK.Script.fromASM('OP_FALSE OP_RETURN ' + _toHex(opReturnData)).toHex();
        } else {
          dataScriptHex = bsvLib.Script.fromASM('OP_FALSE OP_RETURN ' + _toHex(opReturnData)).toHex();
        }
        const dataScript = bsvLib.Script.fromHex(dataScriptHex);

        const anchorAddrs = [];
        for (const anchor of (anchors || [])) {
          const addr = await _anchorToAddress(anchor);
          if (addr) anchorAddrs.push(addr);
        }

        const extras = _extraOutputs(extraOutput), extraSats = extras.reduce((a, o) => a + o.satoshis, 0);
        const outSats = anchorAddrs.length + extraSats;
        const p2pkhScript = bsvLib.Script.buildPublicKeyHashOut(address);

        const _fee = (nIn) => Math.ceil((10 + 150 * nIn + (2 + anchorAddrs.length + extras.length) * 35 + Math.ceil(dataScriptHex.length / 2)) * 0.1) + 300;
        const sel = _selectFundingUtxos(utxos, (nIn) => outSats + _fee(nIn) + 546);
        if (sel.short) throw new Error(`Low funds: ${sel.total} sats total across ${sel.picked.length} UTXO(s), need ~${sel.need}`);

        const tx = new bsvLib.Transaction();
        for (const u of sel.picked) {
          tx.addInput(new bsvLib.Transaction.Input.PublicKeyHash({
            output: new bsvLib.Transaction.Output({ script: p2pkhScript, satoshis: u.satoshis }),
            prevTxId: u.txid, outputIndex: u.vout, script: bsvLib.Script.empty(), sequenceNumber: 0xffffffff,
          }));
        }
        tx.addOutput(new bsvLib.Transaction.Output({ script: dataScript, satoshis: 0 }));
        for (const addr of anchorAddrs) {
          tx.addOutput(new bsvLib.Transaction.Output({ script: bsvLib.Script.buildPublicKeyHashOut(addr), satoshis: 1 }));
        }
        for (const o of extras) tx.addOutput(new bsvLib.Transaction.Output({ script: bsvLib.Script.buildPublicKeyHashOut(o.address), satoshis: o.satoshis }));
        const change = sel.total - outSats - _fee(sel.picked.length);
        const spendableAfter = utxos.filter(u => Number(u.satoshis) > 1).length - sel.picked.length;
        for (const sats of _splitChangeAmounts(change, spendableAfter)) {
          tx.addOutput(new bsvLib.Transaction.Output({ script: p2pkhScript, satoshis: sats }));
        }

        // Request signatures from Yours Wallet — one sigRequest per funding input
        const rawtx = tx.serialize({ disableIsFullySigned: true });
        const sigs = await yours.getSignatures({ rawtx, sigRequests: sel.picked.map((u, i) => ({
          prevTxid: u.txid, outputIndex: u.vout, inputIndex: i,
          satoshis: u.satoshis,
          script: p2pkhScript.toHex(),
          sigHashType: 0x41,
        })) });
        for (const sig of (Array.isArray(sigs) ? sigs : [sigs])) {
          const idx = Number(sig.inputIndex);
          if (!(idx >= 0 && idx < tx.inputs.length)) continue;
          tx.inputs[idx].setScript(bsvLib.Script.fromASM(`${sig.sig} ${sig.publicKey}`));
        }
        for (const u of sel.picked) _markSpent(u.txid, u.vout);
        return tx.serialize();
      },

      async buildScryptDeployTxYours(address, draft) {
        const bsvLib = window.bsv;
        if (!bsvLib) throw new Error('Legacy bsv library not available');
        const yours = window.yours;
        if (!yours || typeof yours.getSignatures !== 'function') throw new Error('Yours Wallet not connected');
        if (!address) throw new Error('Yours Wallet address not available');
        const lockingScriptHex = draft?.lockingScriptHex || await this._recomputeScryptLockingScript(draft);
        const utxos = await this.fetchUtxos(address);
        const anchorAddrs = await _resolveAnchors(draft.anchors || []);
        const contractSats = Math.max(1, Math.floor(Number(draft.satoshis || draft.sats || 1)));
        const contractScript = _scriptFromHex(bsvLib, lockingScriptHex, 'Contract locking script');
        const recordHex = draft.record ? _toHex(draft.record) : '';
        const p2pkhScript = bsvLib.Script.buildPublicKeyHashOut(address);

        const scriptBytes = String(lockingScriptHex || '').length / 2;
        const opReturnBytes = recordHex ? Math.ceil(recordHex.length / 2) + 8 : 0;
        // outputs: contract + optional OP_RETURN + anchors + change
        const nOut = 1 + (recordHex ? 1 : 0) + anchorAddrs.length + 1;
        const _fee = (nIn) => Math.ceil((10 + 180 + 150 * (nIn - 1) + nOut * 35 + scriptBytes + opReturnBytes) * 0.1) + 500;
        const needFn = (nIn) => contractSats + anchorAddrs.length + _fee(nIn) + 546;

        return _buildWithFunding(utxos, needFn, async (picked, totalIn) => {
          const tx = new bsvLib.Transaction();
          for (const u of picked) {
            tx.addInput(new bsvLib.Transaction.Input.PublicKeyHash({
              output: new bsvLib.Transaction.Output({ script: p2pkhScript, satoshis: u.satoshis }),
              prevTxId: u.txid, outputIndex: u.vout, script: bsvLib.Script.empty(), sequenceNumber: 0xffffffff,
            }));
          }
          tx.addOutput(new bsvLib.Transaction.Output({ script: contractScript, satoshis: contractSats }));
          if (recordHex) {
            tx.addOutput(new bsvLib.Transaction.Output({
              script: bsvLib.Script.fromASM('OP_FALSE OP_RETURN ' + recordHex),
              satoshis: 0,
            }));
          }
          for (const addr of anchorAddrs) {
            tx.addOutput(new bsvLib.Transaction.Output({ script: bsvLib.Script.buildPublicKeyHashOut(addr), satoshis: 1 }));
          }
          const fee = _fee(picked.length);
          const change = totalIn - contractSats - anchorAddrs.length - fee;
          if (change < 546) throw new Error(`Low funds: ${totalIn} sats, need ~${contractSats + anchorAddrs.length + fee + 546}`);
          tx.addOutput(new bsvLib.Transaction.Output({ script: p2pkhScript, satoshis: change }));

          const rawtx = tx.serialize({ disableIsFullySigned: true });
          const sigs = await yours.getSignatures({ rawtx, sigRequests: picked.map((u, i) => ({
            prevTxid: u.txid, outputIndex: u.vout, inputIndex: i,
            satoshis: u.satoshis, script: p2pkhScript.toHex(), sigHashType: 0x41,
          })) });
          for (const sig of (Array.isArray(sigs) ? sigs : [sigs])) {
            const idx = Number(sig.inputIndex);
            if (!(idx >= 0 && idx < tx.inputs.length)) continue;
            tx.inputs[idx].setScript(bsvLib.Script.fromASM(`${sig.sig} ${sig.publicKey}`));
          }
          return tx.serialize();
        });
      },

      async broadcast(hex) {
        const plan = await bc.txPlan?.registerRaw?.(hex, { kind: 'broadcast' });
        if (plan?.reservationId) bc.utxo?.transition?.(plan.reservationId, 'broadcasting');
        const _doBroadcast = async () => {
          // ── Packaged submission (BEEF-style, 2026-07-20) ──
          // This tx spends output(s) of tx(s) we broadcast moments ago →
          // submit the whole 0-conf chain in ONE ARC batch call so the node
          // validates parent+child as a unit (no "Missing inputs" from
          // propagation lag). Any failure falls through to the normal
          // per-endpoint chain below — the parent was already broadcast on
          // its own, so nothing is lost.
          //
          // BUG #7 (52-long-tour-bugs.md) root cause, found this round: this
          // was the ONE fetch in this entire function with no `signal` —
          // every other broadcaster below (WOC via proxy, WOC fallback
          // origin, WOC direct) got `_timeoutSig(8000)` when that hang class
          // was fixed 2026-07-28 (see _wocFetchWithFallback's comment above),
          // but this earlier ARC call was missed. It only fires when
          // `_pendingParentHexes(hex)` is non-empty — i.e. THIS tx spends the
          // change output of a tx broadcast in the same tab within the last
          // 30 min, exactly what a busy back-to-back auto-broadcast session
          // (Deploy TodoList → Deploy numberGuess → Deploy Voting, or any
          // spend chained off a fresh change coin) produces routinely. A
          // hung arc.taal.com (3rd-party, not our own proxied/timeout-hardened
          // origin) left this `await fetch(...)` pending forever — never
          // resolving NOR rejecting — which explains every observed symptom:
          // no thrown error (so no Failed-tab entry, no audit log — the
          // try/catch below never even ran), and status stuck at
          // 'broadcasting' indefinitely on BOTH scrypt_deploy (core.js
          // _broadcastItem's own bc.bsv.broadcast() call) and
          // scrypt_contract_action (verifyAndBroadcast() → same broadcast()).
          const _parentHexes = _pendingParentHexes(hex);
          if (_parentHexes.length) {
            try {
              const r = await fetch('https://arc.gorillapool.io/v1/txs', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([..._parentHexes.map(h => ({ rawTx: h })), { rawTx: hex }]),
                signal: _timeoutSig(8000),
              });
              if (r.ok) {
                const arr = await r.json().catch(() => null);
                const last = Array.isArray(arr) ? arr[arr.length - 1] : null;
                const st = String(last?.txStatus || last?.status || '');
                if (last?.txid && /^[a-fA-F0-9]{64}$/.test(String(last.txid)) && !/rejected|error/i.test(st)) {
                  return String(last.txid).toLowerCase();
                }
              }
            } catch {}
          }
          // Try WOC via the proxy (browser) or directly (Node)
          //
          // Every endpoint's reason is KEPT, not overwritten. `lastErr` alone
          // meant the final broadcaster always won the message — and the final
          // broadcaster is ARC, which this deployment has no token for, so it
          // answers "Authentication error: no authorization token provided"
          // unconditionally. A real rejection from WOC (a script that does not
          // validate — precisely the thing you need to read when a contract
          // spend fails) was silently replaced by that noise. Measured
          // 2026-07-31 while live-testing SealedAuction.bid: the run reported
          // ARC 401 and the actual verdict on the spend was gone. Only
          // txn-mempool-conflict / missing inputs short-circuit early (they
          // fail identically everywhere, so there is nothing to learn by
          // continuing) — every other reason now reaches the caller.
          const attempts = [];
          const note = (who, msg) => {
            const m = String(msg || '').trim().slice(0, 300);
            if (m) attempts.push(`${who}: ${m}`);
          };
          let lastErr = 'All broadcast endpoints failed';
          try {
            // Broadcasting a signed tx is the one bare-fetch call in this file
            // with NO timeout at all — a dead _BC_API_ORIGIN would hang this
            // Promise forever (never resolves nor rejects) instead of falling
            // through to the next broadcaster below. Timeout + api-sg retry
            // before giving up, same pattern as _wocFetchWithFallback above.
            const r = _inBrowser
              ? await (async () => {
                  try {
                    const rr = await fetch(`${_BC_API_ORIGIN}/api/woc?path=/tx/raw`, {
                      method: 'POST', headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ txhex: hex }), signal: _timeoutSig(8000),
                    });
                    if (rr.ok) return rr;
                    throw new Error('HTTP ' + rr.status);
                  } catch (e) {
                    if (!_BC_API_ORIGIN_FALLBACK || _BC_API_ORIGIN === _BC_API_ORIGIN_FALLBACK) throw e;
                    const rr2 = await fetch(`${_BC_API_ORIGIN_FALLBACK}/api/woc?path=/tx/raw`, {
                      method: 'POST', headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ txhex: hex }), signal: _timeoutSig(8000),
                    });
                    bc._switchToFallbackApiOrigin?.();
                    return rr2;
                  }
                })()
              : await fetch(`${_WOC}/tx/raw`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ txhex:hex }) });
            const text = await r.text();
            let txid; try { const p = JSON.parse(text); txid = typeof p==='string'?p:p?.txid; } catch { txid = text.trim(); }
            txid = String(txid||'').trim().replace(/^"+|"+$/g,'');
            const m = txid.match(/[a-fA-F0-9]{64}/); if (m) return m[0].toLowerCase();
            // No txid in the response — this is WOC actually rejecting the tx
            // (not a network hiccup), and its message is usually the single
            // most useful diagnostic available (e.g. "txn-mempool-conflict",
            // "Missing inputs"). Capture it instead of silently falling
            // through to GorillaPool/ARC, whose generic fallback errors were
            // overwriting it — callers (shell.js's scrypt_deploy retry loop)
            // pattern-match on this exact text to decide whether to retry
            // with a different UTXO, and a UTXO conflict WOC just rejected
            // will fail identically at every other broadcaster too, so
            // there's nothing to gain from continuing down the fallback
            // chain in that specific case — fail fast with the real reason.
            const wocMsg = text.trim().slice(0, 300);
            if (/txn-mempool-conflict|missing inputs/i.test(wocMsg)) {
              // WOC just told us (at least) one of this tx's inputs is
              // already spent/pending elsewhere — locally blacklist ALL of
              // them so the very next UTXO fetch (this retry, or any other
              // draft) doesn't pick the same doomed coin again. Every spend
              // executor in scrypt-lib.js funnels its final broadcast through
              // here, so this is the one place that can catch this for all
              // of them without touching each one individually.
              for (const inp of _parseRawTxInputs(hex)) _markSpent(inp.txid, inp.vout);
              throw new Error('WOC: ' + wocMsg);
            }
            lastErr = 'WOC: ' + wocMsg;
            note('WOC proxy', wocMsg);
          } catch (e) {
            if (/txn-mempool-conflict|missing inputs/i.test(String(e.message))) throw e;
            note('WOC proxy', e.message);
          }
          // Try WhatsOnChain DIRECTLY (browser too).
          //
          // The GET side has had an "indexer down → direct WOC" fallback for a
          // while; the BROADCAST side never did, so a slow proxy took the whole
          // chain down with it. Measured 2026-07-31 while filming the money-flow
          // demo: api.1bitclaw.com answered /chain/info in 6.0s and api-sg in
          // 2.7s while WOC direct took 0.47s — and a 34KB HarbergerAsset.buyout
          // POST blew straight past the 8s budget on BOTH proxies, leaving only
          // GorillaPool and ARC, which answered "no authorization token". The
          // spend was perfectly valid; there was simply nowhere left to send it.
          // WOC serves CORS on this endpoint, so the browser can post to it.
          try {
            const r = await fetch('https://api.whatsonchain.com/v1/bsv/main/tx/raw', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ txhex: hex }), signal: _timeoutSig(20000),
            });
            const text = await r.text();
            let txid; try { const p = JSON.parse(text); txid = typeof p === 'string' ? p : p?.txid; } catch { txid = text.trim(); }
            txid = String(txid || '').trim().replace(/^"+|"+$/g, '');
            const m = txid.match(/[a-fA-F0-9]{64}/);
            if (m) return m[0].toLowerCase();
            const direct = text.trim().slice(0, 300);
            if (/txn-mempool-conflict|missing inputs/i.test(direct)) {
              for (const inp of _parseRawTxInputs(hex)) _markSpent(inp.txid, inp.vout);
              throw new Error('WOC: ' + direct);
            }
            if (direct) lastErr = 'WOC direct: ' + direct;
            note('WOC direct', direct);
          } catch (e) {
            if (/txn-mempool-conflict|missing inputs/i.test(String(e.message))) throw e;
            note('WOC direct', e.message);
          }
          // Try GorillaPool
          try {
            const r = await fetch('https://mapi.gorillapool.io/mapi/tx', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ rawtx:hex }) });
            if (r.ok) { const p = JSON.parse(JSON.parse(await r.text()).payload); if (p.returnResult==='success') return p.txid; lastErr = p.resultDescription; note('GorillaPool', p.resultDescription); }
            else note('GorillaPool', 'HTTP ' + r.status);
          } catch(e) { lastErr = e.message; note('GorillaPool', e.message); }
          // Try GorillaPool ARC — Genesis-aware, supports large TXes (>520B elements)
          // Direct call (CORS *, no proxy needed); no TAAL — micropayments-1c-store-plan D3
          try {
            const r = await fetch('https://arc.gorillapool.io/v1/tx', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ rawTx: hex }) });
            if (r.ok) { const p = await r.json(); if (p.txid) return p.txid; lastErr = p.detail || JSON.stringify(p); note('ARC', lastErr); }
            else { const t = await r.text(); lastErr = `ARC ${r.status}: ${t.slice(0,200)}`; note('ARC', `${r.status} ${t.slice(0,200)}`); }
          } catch(e) { lastErr = e.message; note('ARC', e.message); }
          throw new Error('Broadcast failed — ' + (attempts.length ? attempts.join(' | ') : lastErr));
        };

        // Serialize broadcasts across tabs of this browser (Web Locks API): only
        // one tab holds 'bc_broadcast' at a time, for the duration of the actual
        // network call. localStorage-based _markSpent already tracks spent UTXOs
        // cross-tab, but two tabs racing to read fetchUtxos() at the same instant
        // can still both pick the same coin — serializing broadcasts narrows that
        // window (does not eliminate it across separate browsers/devices, and does
        // not itself lock the earlier UTXO-selection step — see
        // docs/optimization-plan.md § 2.5). Falls back to running unlocked in
        // browsers/contexts without navigator.locks (older Safari, Node scripts).
        let txid;
        try {
          txid = (typeof navigator !== 'undefined' && navigator.locks?.request)
            ? await navigator.locks.request('bc_broadcast', _doBroadcast)
            : await _doBroadcast();
        } catch (e) {
          if (plan?.reservationId) {
            const conflict = /txn-mempool-conflict|missing inputs|already spent/i.test(String(e?.message || e));
            bc.utxo?.transition?.(plan.reservationId, conflict ? 'conflicted' : 'reserved', { error: String(e?.message || e) });
          }
          throw e;
        }
        if (plan?.reservationId) bc.utxo?.transition?.(plan.reservationId, 'submitted', { txid });
        if (plan) bc.txPlan?.annotate?.(hex, { txid, submittedAt: Date.now() });

        // Remember this tx (30 min) so a follow-up child spend of its outputs
        // gets submitted as a packaged parent+child ARC batch (see above).
        _registerParent(txid, hex);

        // Tell other same-origin tabs right away instead of making them wait for
        // their next poll cycle to notice this coin is now spent.
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            if (!bc.bsv._bcChannel) bc.bsv._bcChannel = new BroadcastChannel('bc_v3_broadcast');
            bc.bsv._bcChannel.postMessage({ type: 'broadcast', txid, ts: Date.now() });
          }
        } catch {}
        try { window.dispatchEvent(new CustomEvent('bc:utxo:invalidated', { detail: { txid } })); } catch {}

        return txid;
      },
    };

    // Other tabs: on hearing a sibling tab's broadcast, drop any cached UTXO/
    // outbox state so the next read re-fetches instead of serving a snapshot
    // that still shows the now-spent coin as available.
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const _bcListen = new BroadcastChannel('bc_v3_broadcast');
        _bcListen.onmessage = (ev) => {
          if (ev?.data?.type !== 'broadcast') return;
          try { bc.data?.invalidate?.(); } catch {}
          try { window.dispatchEvent(new CustomEvent('bc:utxo:invalidated', { detail: { txid: ev.data.txid, remote: true } })); } catch {}
        };
      }
    } catch {}
  }

// ── bc.fees — FEE.1 (docs/plans/product-round3-contracts-fees-docs-plan.md) ──
// Single fee-rate point of truth. Before this, `0.1 sat/byte` (+ flat
// constants like 300/500/600/700) was hardcoded independently across
// core.js's own tx builders above, scrypt-lib.js's executors,
// infra/lib/keeper.mjs, infra/lib/scrypt-exec.mjs, and the workflow-runner —
// a miner-policy change meant editing "dozens of places" (plan's own words).
// This does NOT retrofit every one of those builders in this pass (that's a
// mechanical, high-blast-radius change across real-money tx code this
// session has no way to test — bash unavailable throughout); it establishes
// the ONE place new code should call, and existing builders should migrate
// to over time. `grep -rn "\* 0\.1)" deploy/modules infra` finds the
// remaining hardcoded sites.
if (!bc.fees) {
  const _FEES_CACHE_KEY = 'bc_v3_fees_rate_cache';
  const _FEES_CACHE_MS = 60 * 60 * 1000; // 1h, per plan
  const _FALLBACK_SAT_PER_BYTE = 0.1;    // today's hardcoded rate everywhere else
  // ARC's standard policy endpoint (same host deploy/api/arc.js already
  // broadcasts to). A direct browser fetch here MAY hit CORS depending on
  // ARC's config; on ANY failure (CORS, network, non-200, unexpected shape)
  // this silently falls back to _FALLBACK_SAT_PER_BYTE — the plan explicitly
  // asks for "ARC policy quote (кэш 1ч, fallback 0.1 sat/byte)", not a hard
  // dependency on ARC being reachable from the browser.
  // GorillaPool ARC (CORS *; micropayments-1c-store-plan D3: no TAAL on the payment path).
  const _ARC_POLICY_URL = 'https://arc.gorillapool.io/v1/policy';

  function _readFeeCache() {
    try {
      const raw = (typeof localStorage !== 'undefined') ? localStorage.getItem(_FEES_CACHE_KEY) : null;
      if (!raw) return null;
      const c = JSON.parse(raw);
      if (!c || typeof c.satPerByte !== 'number' || !c.at) return null;
      if (Date.now() - c.at > _FEES_CACHE_MS) return null;
      return c;
    } catch { return null; }
  }
  function _writeFeeCache(satPerByte, source) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(_FEES_CACHE_KEY, JSON.stringify({ satPerByte, source, at: Date.now() }));
      }
    } catch {}
  }

  bc.fees = {
    // Returns { satPerByte, source: 'arc'|'fallback'|'cache', at }.
    // Cached for 1h (localStorage, survives reload) to avoid a quote round-
    // trip on every tx build.
    async getRate() {
      const cached = _readFeeCache();
      if (cached) return { satPerByte: cached.satPerByte, source: 'cache', at: cached.at };
      try {
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
        const r = await fetch(_ARC_POLICY_URL, { headers: { Accept: 'application/json' }, signal: ctrl?.signal });
        if (timer) clearTimeout(timer);
        if (!r.ok) throw new Error(`ARC policy HTTP ${r.status}`);
        const body = await r.json();
        // ARC /v1/policy shape: { policy: { miningFee: { satoshis, bytes } }, ... }
        const mf = body?.policy?.miningFee;
        const satPerByte = (mf && Number(mf.bytes) > 0) ? Number(mf.satoshis) / Number(mf.bytes) : null;
        if (!satPerByte || !Number.isFinite(satPerByte) || satPerByte <= 0) throw new Error('ARC policy response missing/invalid miningFee');
        _writeFeeCache(satPerByte, 'arc');
        return { satPerByte, source: 'arc', at: Date.now() };
      } catch (e) {
        // No cache write on fallback — keep retrying ARC on the next call
        // rather than pinning the fallback rate in the cache for an hour.
        return { satPerByte: _FALLBACK_SAT_PER_BYTE, source: 'fallback', at: Date.now(), fallbackReason: e?.message || String(e) };
      }
    },

    // Estimate the miner fee for a tx of `bytes` size (default rounds up,
    // same as the existing `Math.ceil(estSize * 0.1)` call sites) with `outs`
    // extra dust-safety margin unused today (kept for future per-output
    // sizing without changing the call signature). Returns integer sats.
    async estimateTx(bytes, outs = 0) {
      const { satPerByte } = await this.getRate();
      const size = Math.max(0, Math.floor(Number(bytes) || 0));
      return Math.ceil(size * satPerByte) + Math.max(0, Math.floor(Number(outs) || 0));
    },

    // Estimate the miner fee for an OP_RETURN `record` (utf8 string) +
    // `anchors` (array — 1 sat each, output ~34 bytes each), mirroring the
    // `estSize` formula core.js's own buildOpReturnTx already computes
    // inline (10 base + 150 P2PKH-input + (2+anchorCount)*35 outputs +
    // record byte length). Returns { estBytes, feeSats, anchorSats,
    // totalSats } so callers get the full "what will this cost" picture in
    // one call, not just the miner-fee component (feeds FEE.2's smета).
    async estimateRecord(record, anchors = []) {
      const recordBytes = (typeof TextEncoder !== 'undefined')
        ? new TextEncoder().encode(String(record || '')).length
        : String(record || '').length;
      const anchorCount = Array.isArray(anchors) ? anchors.length : 0;
      const estBytes = 10 + 150 + (2 + anchorCount) * 35 + recordBytes;
      const feeSats = await this.estimateTx(estBytes);
      const anchorSats = anchorCount; // 1 sat/anchor, matches every builder above
      return { estBytes, feeSats, anchorSats, totalSats: feeSats + anchorSats };
    },

    // Synchronous fallback-only helper for call sites that can't await
    // (kept intentionally trivial — prefer estimateTx/estimateRecord).
    fallbackSatPerByte() { return _FALLBACK_SAT_PER_BYTE; },
  };
}

// ── bc.fx — the dollar as the unit of the interface ─────────────────────────
// A business does not think in satoshis. Every amount a person types or reads
// should be able to be a dollar figure, while the money that actually moves
// stays BSV: the satoshi count is computed at signing time and the rate that
// produced it is pinned INTO the record, so a year later the books say what
// the amount was worth when it was agreed, not what it is worth today.
//
// Deliberately the same provider chain_query/fees-fx.mjs already use
// (WhatsOnChain /exchangerate, through bc.v2data.wocGet so the proxy and its
// direct-WOC fallback both apply) — a price is third-party data and adding a
// second source would only add a way for two screens to disagree.
//
// A rate is ALWAYS returned with its age and source, and never silently
// embedded in a figure: getRate() returns null when no price is available, and
// every formatter renders nothing rather than a made-up number. "≈" is not
// decoration — it is the statement that this is a conversion, not the amount.
if (!bc.fx) {
  const _FX_CACHE_KEY = 'bc_v3_fx_rate_cache';
  const _FX_CACHE_MS = 5 * 60 * 1000;   // a price that moves inside one screen is noise
  const _SATS_PER_BSV = 1e8;
  let _fxMem = null;   // survives a private-mode localStorage that throws

  function _readFxCache() {
    if (_fxMem && Date.now() - _fxMem.at < _FX_CACHE_MS) return _fxMem;
    try {
      const raw = (typeof localStorage !== 'undefined') ? localStorage.getItem(_FX_CACHE_KEY) : null;
      if (!raw) return null;
      const c = JSON.parse(raw);
      if (!c || typeof c.rate !== 'number' || !(c.rate > 0) || !c.at) return null;
      if (Date.now() - c.at > _FX_CACHE_MS) return null;
      return c;
    } catch { return null; }
  }
  function _writeFxCache(rate, currency) {
    const c = { rate, currency, at: Date.now() };
    _fxMem = c;
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(_FX_CACHE_KEY, JSON.stringify(c)); } catch {}
  }

  bc.fx = {
    /** { rate, currency, at, ageSec, source:'woc'|'cache' } — or null if no price. */
    async getRate() {
      const cached = _readFxCache();
      if (cached) return { rate: cached.rate, currency: cached.currency || 'USD', at: cached.at, ageSec: Math.round((Date.now() - cached.at) / 1000), source: 'cache' };
      try {
        const j = await bc.v2data.wocGet('/exchangerate');
        const rate = Number(j && j.rate);
        if (!Number.isFinite(rate) || rate <= 0) return null;
        const currency = String((j && j.currency) || 'USD');
        _writeFxCache(rate, currency);
        return { rate, currency, at: Date.now(), ageSec: 0, source: 'woc' };
      } catch { return null; }
    },

    /** The last rate already in hand, without a round trip. Null when cold. */
    cachedRate() {
      const c = _readFxCache();
      return c ? { rate: c.rate, currency: c.currency || 'USD', at: c.at, ageSec: Math.round((Date.now() - c.at) / 1000), source: 'cache' } : null;
    },

    // `Number(null)` and `Number('')` are both 0, so a missing amount would
    // otherwise render as a confident $0.00 — the one wrong answer that does
    // not look wrong. Absent input is absent, not zero.
    satsToUsd(sats, rate) {
      const r = Number(rate);
      if (sats == null || sats === '') return null;
      const n = Number(sats);
      if (!Number.isFinite(r) || r <= 0 || !Number.isFinite(n)) return null;
      return (n / _SATS_PER_BSV) * r;
    },

    // Rounds to the nearest satoshi. A business amount is the dollar figure;
    // the satoshi count is its representation at one moment, so rounding here
    // is expected and the pinned rate is what makes it auditable.
    usdToSats(usd, rate) {
      const r = Number(rate);
      if (usd == null || usd === '') return null;
      const n = Number(usd);
      if (!Number.isFinite(r) || r <= 0 || !Number.isFinite(n)) return null;
      return Math.round((n / r) * _SATS_PER_BSV);
    },

    /**
     * Money reads differently at different sizes: a payroll line wants cents,
     * a miner fee wants four decimals or it renders as a flat "$0.00" and
     * looks free. Sub-cent amounts therefore keep more places rather than
     * rounding away to nothing.
     */
    fmtUsdAmount(usd) {
      if (usd == null || !Number.isFinite(Number(usd))) return '';
      const n = Number(usd);
      const abs = Math.abs(n);
      const places = abs === 0 ? 2 : abs < 0.01 ? 6 : abs < 1 ? 4 : 2;
      return '$' + n.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places });
    },

    /** '≈$12.34' for a satoshi amount, or '' when no rate is available. */
    fmtSats(sats, rate) {
      const r = rate != null ? rate : (this.cachedRate() || {}).rate;
      const usd = this.satsToUsd(sats, r);
      return usd == null ? '' : '≈' + this.fmtUsdAmount(usd);
    },

    /** Same, fetching a rate if the cache is cold. */
    async fmtSatsAsync(sats) {
      const q = await this.getRate();
      return q ? this.fmtSats(sats, q.rate) : '';
    },

    /**
     * What gets written into the record next to the amount. Small on purpose:
     * the currency, the rate, when it was read and who said so. Everything a
     * ledger needs to state the figure in dollars later without asking a
     * price API what today's number is.
     */
    async quote() {
      const q = await this.getRate();
      if (!q) return null;
      return { ccy: q.currency || 'USD', rate: q.rate, at: new Date(q.at).toISOString(), src: 'whatsonchain /exchangerate' };
    },

    /** Restate a pinned quote — the figure AS AGREED, never re-priced. */
    fromQuote(sats, fx) {
      if (!fx || !(Number(fx.rate) > 0)) return '';
      const usd = this.satsToUsd(sats, Number(fx.rate));
      return usd == null ? '' : this.fmtUsdAmount(usd);
    },

    _resetForTests() { _fxMem = null; try { localStorage.removeItem(_FX_CACHE_KEY); } catch {} },
  };
}

// ── bc.pay — micropayments (micropayments-1c-store-plan-2026-11-06) ─────────
// The network half of pay-core.js: pay-core decides (prices, finality, who
// paid), bc.pay fetches what it decides on. pay-core.js and oracle-rabin.js
// are plain files the shell loads before the modules that need them
// (bookstore, datamarket); they are read from `window` at call time, so this
// block has no load-order dependency of its own.
if (!bc.pay) {
  const _QUOTE_TTL_MS = 60 * 1000;
  let _quote = null, _quoteAt = 0, _quoteInflight = null;
  const _core = () => (typeof window !== 'undefined' && window.bc_pay) || globalThis.bc_pay || null;
  const _rabin = () => (typeof window !== 'undefined' && window.BitClawOracleRabin) || globalThis.BitClawOracleRabin || null;
  const _apiOrigin = () => _BC_API_ORIGIN || 'https://api.1bitclaw.com';

  // A signed oracle quote counts only if it verifies against the PINNED key
  // (pay-core's ORACLE_PRICE_PUBN), never the key the response carries.
  async function _verifyQuote(q, P) {
    const R = _rabin();
    if (!R || !q || !q.sig) return false;
    try { return await R.rabinVerify(q.msgHex, q.sig, BigInt(P.ORACLE_PRICE_PUBN)); } catch { return false; }
  }

  // ── storage + ancestry for building BEEF in the tab ──
  const _SPENT_KEY = 'bc_v3_spent_utxos';        // shared tracker (same {k,t} rows as bc.bsv / bookstore)
  const _POCKET_UTXO_KEY = 'bc_v3_pocket_utxos'; // change our own payments created: [{txid,vout,satoshis,at}]
  const _POCKET_TX_KEY = 'bc_v3_pocket_txs';     // txid → raw hex of our own recent payments
  const _POCKET_TXAT_KEY = 'bc_v3_pocket_tx_at'; // txid → ms when we built it (a payment of ours from the last minutes is not mined yet)
  const _MP_SPENT_KEY = 'bc_v3_micropay_spent';  // { day, cents } one-tap spend today
  const _loadJSON = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch { return d; } };
  const _saveJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const _rawCache = new Map(), _pathCache = new Map(), _pathMiss = new Map();
  const _OWN_FRESH_MS = 8 * 60 * 1000, _MISS_TTL_MS = 90 * 1000;
  const _sig = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(ms) : undefined;

  async function _rawTx(txid) {
    if (_rawCache.has(txid)) return _rawCache.get(txid);
    const own = _loadJSON(_POCKET_TX_KEY, {})[txid];
    if (own) { _rawCache.set(txid, own); return own; }
    for (const u of [`${_apiOrigin()}/api/woc?path=/tx/${txid}/hex`, `https://api.whatsonchain.com/v1/bsv/main/tx/${txid}/hex`]) {
      try {
        const r = await fetch(u, { signal: _sig(8000) });
        if (!r.ok) continue;
        const h = (await r.text()).trim().replace(/^"|"$/g, '');
        if (/^[0-9a-f]+$/i.test(h) && h.length > 20) { _rawCache.set(txid, h); return h; }
      } catch {}
    }
    throw new Error('cannot fetch transaction ' + String(txid).slice(0, 12) + '…');
  }

  // Merkle path of a mined tx as an @bsv/sdk MerklePath, or null while unconfirmed.
  // Only hits are cached for good; a miss is remembered for 90 s, and a payment WE built in the last
  // few minutes is not asked about at all — each question was a round trip to an explorer, and a
  // chain of ten of our own payments made ten of them every time (measured live: 28–78 s to build).
  // Including an ancestor's own ancestry instead of its proof is always valid, only a little bigger.
  async function _merklePath(SDK, txid) {
    if (_pathCache.has(txid)) return _pathCache.get(txid);
    const builtAt = _loadJSON(_POCKET_TXAT_KEY, {})[txid];
    if (builtAt && Date.now() - builtAt < _OWN_FRESH_MS) return null;
    const missAt = _pathMiss.get(txid);
    if (missAt && Date.now() - missAt < _MISS_TTL_MS) return null;
    const P = _core();
    let mp = null;
    try {
      const pr = await bc.spv?.fetchMerkleProof?.(txid);
      if (pr && Array.isArray(pr.path) && pr.blockHeight != null) mp = new SDK.MerklePath(Number(pr.blockHeight), pr.path);
      else if (pr && Array.isArray(pr.nodes) && pr.index != null && pr.target) {
        const height = Number(pr.height) || await bc.spv.blockHeight(pr.target);
        const path = P.tscToBumpPath(txid, pr.index, pr.nodes);
        if (height && path) mp = new SDK.MerklePath(height, path);
      }
    } catch {}
    if (mp) _pathCache.set(txid, mp);
    else { _pathMiss.set(txid, Date.now()); if (_pathMiss.size > 500) _pathMiss.delete(_pathMiss.keys().next().value); }
    return mp;
  }

  // A source transaction with everything BEEF needs: its merkle path if mined,
  // otherwise its own inputs' sources, down to mined ones (≤ 10 hops — the
  // worker refuses deeper chains anyway). `memo` is shared by one build: a
  // parent used by several inputs is fetched once, and sibling inputs go in parallel.
  async function _sourceTx(SDK, txid, depth, memo = new Map()) {
    if (memo.has(txid)) return memo.get(txid);
    const p = (async () => {
      const tx = SDK.Transaction.fromHex(await _rawTx(txid));
      const mp = await _merklePath(SDK, txid);
      if (mp) { tx.merklePath = mp; return tx; }
      if (depth >= 10) throw new Error('too many unconfirmed payments in a row — wait for the next block');
      await Promise.all(tx.inputs.map(async (inp) => { inp.sourceTransaction = await _sourceTx(SDK, inp.sourceTXID, depth + 1, memo); }));
      return tx;
    })();
    memo.set(txid, p);
    return p;
  }

  async function _fetchQuote() {
    const P = _core();
    if (!P) throw new Error('pay-core.js is not loaded');
    const now = Math.floor(Date.now() / 1000);
    try {
      const sig = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(6000) : undefined;
      const r = await fetch(`${_apiOrigin()}/oracle/attest/price?time=${now}&strictTime=1`, { signal: sig, cache: 'no-store' });
      if (r.ok) {
        const q = P.quoteFromOracle(await r.json());
        if (q) {
          q.verified = await _verifyQuote(q, P);
          // A signature that is present but WRONG is not "unsigned" — it is a
          // reason to distrust this answer entirely and use the plain rate.
          if (q.verified || !_rabin()) return q;
        }
      }
    } catch {}
    const fx = await bc.fx?.getRate?.();
    const q = fx && fx.rate ? P.quoteFromUsd(fx.rate, 'woc', now) : null;
    if (!q) throw new Error('no BSV/USD rate available (oracle and WhatsOnChain both failed)');
    return q;
  }

  bc.pay = {
    /** pay-core (window.bc_pay) or null if the shell hasn't loaded it. */
    core: _core,

    /**
     * Current BSV/USD quote: { satsPerUsd, time, src, msgHex, sig, verified }.
     * Oracle first (Rabin-signed, verified against the pinned key), WOC via
     * bc.fx as the unsigned fallback. Cached 60 s; concurrent callers share
     * one request.
     */
    async quote({ force = false } = {}) {
      if (!force && _quote && Date.now() - _quoteAt < _QUOTE_TTL_MS) return _quote;
      if (_quoteInflight) return _quoteInflight;
      _quoteInflight = _fetchQuote()
        .then((q) => { _quote = q; _quoteAt = Date.now(); return q; })
        .finally(() => { _quoteInflight = null; });
      return _quoteInflight;
    },

    /**
     * What `units` of a listing cost right now: { sats, quote, label }. SAT
     * prices need no quote. `label` reads like "1¢ ≈ 58,945 sat".
     */
    async priceOf(listing, { units = 1 } = {}) {
      const P = _core();
      if (!P) throw new Error('pay-core.js is not loaded');
      const ccy = listing?.ccy || 'SAT';
      const minor = Number(listing?.priceMinor ?? listing?.priceSats ?? 0) * units;
      if (ccy === 'SAT') return { sats: minor, quote: null, label: P.formatPrice(minor, 'SAT') };
      const quote = await this.quote();
      const sats = P.satsFor(minor, ccy, quote.satsPerUsd);
      if (sats == null) throw new Error('cannot price ' + minor + ' ' + ccy);
      return { sats, quote, label: P.formatPrice(minor, ccy) + ' ≈ ' + P.formatPrice(sats, 'SAT') };
    },

    /* ── Micropayment pocket (Ф3) ────────────────────────────────────────
     * A wallet of its own — deriveChildKey(wif, ':micropay:pocket') — that
     * one-tap purchases are paid from, never the main wallet: its balance is
     * the most a stolen tab or a bug can spend without a confirmation.
     * Change from our own payments is remembered locally WITH its raw
     * transaction, so the next purchase can build its BEEF at once instead of
     * waiting for WhatsOnChain to index a coin it has not seen yet. */
    async pocketKey() {
      const wif = bc.wallet?.getWif?.();
      if (!wif) throw new Error('the micropayment pocket needs the WIF wallet');
      const k = await bc.v2keys.deriveChildKey(wif, ':micropay:pocket');
      return { wif: k.wif, address: k.address };
    },

    async pocketUtxos() {
      const { address } = await this.pocketKey();
      const spent = new Set(_loadJSON(_SPENT_KEY, []).filter(x => Date.now() - x.t < 30 * 60 * 1000).map(x => x.k));
      for (const k of (bc.utxo?.activeOutpoints?.() || [])) spent.add(k);
      const out = new Map();
      for (const u of _loadJSON(_POCKET_UTXO_KEY, [])) {
        const k = u.txid + ':' + u.vout;
        if (!spent.has(k)) out.set(k, { txid: u.txid, vout: u.vout, satoshis: u.satoshis, local: true });
      }
      try {
        for (const u of (await bc.bsv.fetchUtxos(address)) || []) {
          const k = u.txid + ':' + u.vout;
          if (!spent.has(k)) out.set(k, { txid: u.txid, vout: u.vout, satoshis: Number(u.satoshis) });
        }
      } catch {}
      return [...out.values()].sort((a, b) => b.satoshis - a.satoshis);
    },

    async pocketBalance() {
      const us = await this.pocketUtxos();
      return { sats: us.reduce((s, u) => s + u.satoshis, 0), coins: us.length };
    },

    /**
     * Outbox draft that funds the pocket from the main wallet, split into
     * `coins` outputs so several purchases in a row do not queue behind one
     * unconfirmed coin.
     */
    async topUpDraft(sats, { coins = 10 } = {}) {
      const total = Math.floor(Number(sats));
      const n = Math.max(1, Math.min(25, Math.floor(coins)));
      if (!(total >= n * 1000)) throw new Error('top-up too small to split into ' + n + ' coins');
      const { address } = await this.pocketKey();
      const each = Math.floor(total / n);
      const outs = Array.from({ length: n }, (_, i) => ({ toAddr: address, sats: i === n - 1 ? total - each * (n - 1) : each }));
      return bc.outbox.addDraft({
        label: `💳 Top up micropayment pocket · ${total.toLocaleString('en-US')} sat in ${n} coins`,
        type: 'payment', record: null, anchors: [], sats: total, source: 'v3-pay', step: 'pay:topup',
        plannedActionKind: 'wallet_payment', paymentOutputs: outs,
        meta: { toAddr: address, amountSats: total, category: 'Micropayment pocket' },
      });
    },

    /**
     * Build and SIGN a payment, without broadcasting it: the seller's worker
     * verifies the BEEF and broadcasts it itself. outputs: [{ address |
     * scriptHex, satoshis }]; record: optional OP_RETURN text. from:
     * 'pocket' (default) or 'main'. Returns { txid, rawHex, beefHex, spent,
     * change, fee } — hand it to commitPayment() once the worker took it.
     */
    async buildPayment({ outputs, record = '', from = 'pocket' } = {}) {
      const SDK = bc.util?.sdk;
      const P = _core();
      if (!SDK || !P) throw new Error('BSV SDK / pay-core not loaded');
      const { Transaction, P2PKH, Script, PrivateKey } = SDK;
      let keyWif, changeAddr, utxos;
      if (from === 'main') {
        keyWif = bc.wallet?.getWif?.();
        if (!keyWif) throw new Error('WIF wallet required');
        changeAddr = PrivateKey.fromWif(keyWif).toAddress().toString();
        utxos = ((await bc.bsv.fetchUtxos(changeAddr)) || []).map(u => ({ txid: u.txid, vout: u.vout, satoshis: Number(u.satoshis) })).sort((a, b) => b.satoshis - a.satoshis);
      } else if (String(from).startsWith('agent:')) {
        const ak = await this.agentKey(from.slice(6));
        keyWif = ak.wif; changeAddr = ak.address;
        const gone = new Set(_loadJSON(_SPENT_KEY, []).map(x => x.k));
        utxos = (await this._agentCoins(changeAddr)).map(u => ({ txid: u.txid, vout: u.vout, satoshis: Number(u.satoshis) })).filter(u => !gone.has(u.txid + ':' + u.vout)).sort((a, b) => b.satoshis - a.satoshis);
      } else {
        const pk = await this.pocketKey();
        keyWif = pk.wif; changeAddr = pk.address;
        utxos = await this.pocketUtxos();
      }
      const key = PrivateKey.fromWif(keyWif);
      const tx = new Transaction();
      let totalOut = 0;
      for (const o of outputs || []) {
        const sats = Math.floor(Number(o.satoshis));
        if (!(sats > 0)) throw new Error('payment output needs a positive amount');
        tx.addOutput({ satoshis: sats, lockingScript: o.scriptHex ? Script.fromHex(o.scriptHex) : new P2PKH().lock(o.address) });
        totalOut += sats;
      }
      const recBytes = record ? new TextEncoder().encode(record).length : 0;
      if (record) tx.addOutput({ satoshis: 0, lockingScript: Script.fromASM('OP_FALSE OP_RETURN ' + P.hexOf(record)) });
      const { satPerByte } = await bc.fees.getRate();
      // a missing rate would make every fee NaN, and NaN passes `totalIn >= total + fee` checks silently
      if (!(satPerByte > 0)) throw new Error('no fee rate available — try again in a moment');
      const nOut = tx.outputs.length + 1; // + change
      let totalIn = 0, fee = 0;
      const spent = [];
      const memo = new Map();
      for (const u of utxos) {
        if (!(u.satoshis > 1)) continue; // may be an NFT, never money
        const src = await _sourceTx(SDK, u.txid, 0, memo);
        tx.addInput({ sourceTransaction: src, sourceOutputIndex: u.vout, unlockingScriptTemplate: new P2PKH().unlock(key), sequence: 0xffffffff });
        totalIn += u.satoshis; spent.push({ txid: u.txid, vout: u.vout });
        fee = Math.ceil((10 + spent.length * 150 + nOut * 35 + recBytes + 10) * satPerByte);
        if (totalIn >= totalOut + fee) break;
      }
      if (totalIn < totalOut + fee) {
        const where = from === 'main' ? 'Wallet' : String(from).startsWith('agent:') ? 'This agent’s budget' : 'Micropayment pocket';
        throw Object.assign(new Error(`${where} has ${totalIn} sat, needs ~${totalOut + fee}`), { code: 'LOW_FUNDS', have: totalIn, need: totalOut + fee });
      }
      const changeSats = totalIn - totalOut - fee;
      let change = null;
      if (changeSats >= 1) {
        tx.addOutput({ satoshis: changeSats, lockingScript: new P2PKH().lock(changeAddr) });
        change = { vout: tx.outputs.length - 1, satoshis: changeSats };
      }
      await tx.sign();
      const txid = tx.id('hex');
      if (change) change.txid = txid;
      return { txid, rawHex: tx.toHex(), beefHex: tx.toHexBEEF(), spent, change, fee, from };
    },

    /* ── Agent budgets (B13): a key per agent, its balance its whole allowance ── */
    async agentKey(name) {
      const wif = bc.wallet?.getWif?.();
      if (!wif) throw new Error('agent budgets need the WIF wallet');
      const n = String(name || '').trim();
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(n)) throw new Error('agent name: letters, digits, - and _ (≤32)');
      const k = await bc.v2keys.deriveChildKey(wif, ':micropay:agent:' + n);
      return { name: n, wif: k.wif, address: k.address };
    },
    async agentBalance(name) {
      const { address } = await this.agentKey(name);
      let us = [], pending = false;
      try { us = await this._agentCoins(address); } catch (e) { if (e?.code !== 'PENDING') throw e; pending = true; }   // spent a moment ago, the change is not listed yet
      return { address, sats: us.reduce((s, u) => s + Number(u.satoshis || 0), 0), coins: us.length, pending };
    },
    // fetchUtxos() throws at an address that holds nothing, and a new budget is exactly that: until 2026-12-24 nobody could fill one from Run Agent.
    async _agentCoins(address) {
      try { return (await bc.bsv.fetchUtxos(address)) || []; }
      catch (e) {
        if (e?.code === 'NO_COINS') return [];
        if (e?.code === 'NOT_READ') throw Object.assign(new Error('the balance could not be read, try again in a minute'), { code: 'NOT_READ' });
        throw e;
      }
    },
    /**
     * fetch() that answers HTTP 402 (x402 v2, scheme "exact", bsv:mainnet) out of one agent's own budget key — the browser twin of
     * infra/sdk/paid-fetch.mjs. `allow(sats)` is asked before anything is signed: it refuses by throwing, or books the amount and returns
     * a function that takes the booking back. It is taken back only when the server clearly did not take the payment.
     */
    async agentFetch(name, url, { allow } = {}) {
      const P = _core(); if (!P) throw new Error('pay-core not loaded');
      if (!/^https:\/\//i.test(String(url))) throw new Error('a paid address must start with https://');
      const ask = (headers) => fetch(url, { headers, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: _sig(40000) });
      const first = await ask({});
      const read = async (r, paid) => ({ status: r.status, ok: r.ok, body: (await r.text().catch(() => '')).slice(0, 500000), paid });
      if (first.status !== 402) return read(first, 0);
      const h = first.headers.get('payment-required'), req = h ? P.b64decodeJSON(h) : null;
      const offer = req?.accepts?.find(a => a.scheme === P.X402.SCHEME && a.network === P.X402.NETWORK);
      if (!offer) throw new Error('this address asks for a payment in a way this wallet does not know (it needs x402 on bsv:mainnet)');
      const sats = Number(offer.amount);
      if (!Number.isSafeInteger(sats) || sats < 1) throw new Error('the price in the answer is not a number');
      if (typeof allow !== 'function') throw new Error('agentFetch needs allow(sats)');
      const undo = await allow(sats);
      let p; try { p = await this.buildPayment({ outputs: [{ scriptHex: offer.payTo, satoshis: sats }], from: 'agent:' + name }); } catch (e) { undo?.(); throw e; }
      const beef = btoa(p.beefHex.match(/../g).map(x => String.fromCharCode(parseInt(x, 16))).join(''));
      let second;
      try { second = await ask({ 'PAYMENT-SIGNATURE': P.b64encodeJSON({ x402Version: 2, resource: req.resource, accepted: offer, payload: { beef } }) }); }
      catch (e) { this.commitPayment(p); throw new Error(`no answer after the payment of ${sats} sat (${p.txid.slice(0, 12)}…): ${e?.message || e}`); }
      if (second.status === 200 || second.status === 202) { this.commitPayment(p); return read(second, sats); }
      undo?.();
      return read(second, 0);
    },
    /** Send everything an agent key holds back to the micropayment pocket (stopping that agent). */
    async agentSweep(name) {
      const SDK = bc.util?.sdk;
      const a = await this.agentKey(name);
      const pocket = (await this.pocketKey()).address;
      const us = await this._agentCoins(a.address);
      if (!us.length) throw new Error('this agent holds nothing');
      const key = SDK.PrivateKey.fromWif(a.wif);
      const tx = new SDK.Transaction();
      let total = 0;
      for (const u of us) { tx.addInput({ sourceTransaction: SDK.Transaction.fromHex(await _rawTx(u.txid)), sourceOutputIndex: u.vout, unlockingScriptTemplate: new SDK.P2PKH().unlock(key) }); total += Number(u.satoshis); }
      const { satPerByte } = await bc.fees.getRate();
      const fee = Math.ceil((10 + us.length * 150 + 35 + 10) * satPerByte);
      if (total - fee < 1) throw new Error('balance too small to cover the fee');
      tx.addOutput({ satoshis: total - fee, lockingScript: new SDK.P2PKH().lock(pocket) });
      await tx.sign();
      const txid = String(await bc.bsv.broadcast(tx.toHex())).replace(/^"+|"+$/g, '');
      this.commitPayment({ txid, rawHex: tx.toHex(), spent: us.map(u => ({ txid: u.txid, vout: u.vout })), change: { txid, vout: 0, satoshis: total - fee }, from: 'pocket' });
      return { txid, sats: total - fee };
    },

    /** The worker took the payment: its inputs are gone, its change is ours to spend next. */
    commitPayment(p) {
      if (!p?.txid) return;
      const spentList = _loadJSON(_SPENT_KEY, []).filter(x => Date.now() - x.t < 30 * 60 * 1000);
      for (const s of p.spent || []) spentList.push({ k: s.txid + ':' + s.vout, t: Date.now() });
      _saveJSON(_SPENT_KEY, spentList);
      const txs = _loadJSON(_POCKET_TX_KEY, {});
      txs[p.txid] = p.rawHex;
      const at = _loadJSON(_POCKET_TXAT_KEY, {}); at[p.txid] = Date.now();
      _saveJSON(_POCKET_TXAT_KEY, Object.fromEntries(Object.entries(at).slice(-200)));
      const keep = Object.keys(txs).slice(-200);
      _saveJSON(_POCKET_TX_KEY, Object.fromEntries(keep.map(k => [k, txs[k]])));
      if (p.from !== 'main' && !String(p.from || '').startsWith('agent:') && p.change) {
        const gone = new Set((p.spent || []).map(s => s.txid + ':' + s.vout));
        const list = _loadJSON(_POCKET_UTXO_KEY, []).filter(u => !gone.has(u.txid + ':' + u.vout));
        list.push({ txid: p.change.txid, vout: p.change.vout, satoshis: p.change.satoshis, at: Date.now() });
        _saveJSON(_POCKET_UTXO_KEY, list.slice(-100));
      }
    },

    /**
     * Send a built payment to a seller's paywall worker (native protocol).
     * Returns { status, body } exactly as the worker answered; network
     * failures come back as status 0 so the caller can poll orderStatus().
     */
    async submit(workerUrl, productId, { orderId, beefHex, rawHex, voucher, buyReveal } = {}) {
      const base = String(workerUrl || '').replace(/\/+$/, '');
      if (!/^https:\/\//.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(base)) throw new Error('worker URL must be https');
      try {
        const r = await fetch(`${base}/pay/${encodeURIComponent(productId)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          // buyReveal: the purchase record + salt behind a private DM_BUY v2 commitment (only the worker sees it)
          body: JSON.stringify({ v: 1, order: { orderId, ...(voucher ? { voucher } : {}) }, ...(beefHex ? { beef: beefHex } : { rawtx: rawHex }), ...(buyReveal ? { buy: buyReveal } : {}) }),
          signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(30000) : undefined,
        });
        let body = null; try { body = await r.json(); } catch {}
        return { status: r.status, body: body || {} };
      } catch (e) { return { status: 0, body: { ok: false, reason: 'network: ' + (e?.message || e) } }; }
    },

    async orderStatus(workerUrl, orderId) {
      const base = String(workerUrl || '').replace(/\/+$/, '');
      try {
        const r = await fetch(`${base}/order/${encodeURIComponent(orderId)}`, { cache: 'no-store' });
        let body = null; try { body = await r.json(); } catch {}
        return { status: r.status, body: body || {} };
      } catch (e) { return { status: 0, body: { ok: false, reason: 'network: ' + (e?.message || e) } }; }
    },

    /**
     * Executor for 'datamarket_state_action' Outbox drafts: spend a state-coin
     * (derived key, so only its owner can) together with a new OP_RETURN record
     * — a price change, pause or delisting is ONE transaction, with no moment
     * where the listing is nobody's. meta: { spendCoins:[{address, scope}],
     * newStateAddr? }. The main WIF wallet funds the fee. Unlike the Book
     * Store's executor this lives in the core, so it runs without the module
     * mounted (e.g. from the Outbox after a reload).
     */
    async executeStateDraft(draft) {
      const SDK = bc.util?.sdk;
      const P = _core();
      const wif = bc.wallet?.getWif?.();
      if (!SDK || !P) throw new Error('BSV SDK / pay-core not loaded');
      if (!wif) throw new Error('WIF required (a state-coin is spent with a derived key)');
      const { Transaction, P2PKH, Script, PrivateKey } = SDK;
      const m = draft.meta || {};
      const main = PrivateKey.fromWif(wif);
      const me = main.toAddress().toString();
      const tx = new Transaction();
      let totalIn = 0, nIn = 0;
      for (const sc of m.spendCoins || []) {
        const ck = await bc.v2keys.deriveChildKey(wif, sc.scope);
        if (ck.address !== sc.address) throw new Error('state-coin scope does not match its address — refusing');
        const coins = (await bc.bsv.fetchUtxos(sc.address)) || [];
        if (!coins.length) throw new Error('state-coin not found at ' + sc.address.slice(0, 10) + '… (already updated, or not confirmed yet)');
        const c = coins[0];
        tx.addInput({ sourceTransaction: await _sourceTx(SDK, c.txid, 0), sourceOutputIndex: c.vout, unlockingScriptTemplate: new P2PKH().unlock(PrivateKey.fromWif(ck.wif)) });
        totalIn += Number(c.satoshis); nIn++;
      }
      let totalOut = 0;
      tx.addOutput({ satoshis: 0, lockingScript: Script.fromASM('OP_FALSE OP_RETURN ' + P.hexOf(draft.record || '')) });
      for (const a of draft.anchors || []) {
        const addr = typeof a === 'string' && a.startsWith('#') ? bc.util.addressFromHashtag(a) : a;
        if (addr) { tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(addr) }); totalOut += 1; }
      }
      if (m.newStateAddr) { tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(m.newStateAddr) }); totalOut += 1; }
      const { satPerByte } = await bc.fees.getRate();
      const recBytes = new TextEncoder().encode(draft.record || '').length;
      const funds = ((await bc.bsv.fetchUtxos(me)) || []).filter(u => Number(u.satoshis) > 1).sort((a, b) => b.satoshis - a.satoshis); // 1-sat coins may be NFTs
      const used = [];
      let fee = 0;
      for (const u of funds) {
        tx.addInput({ sourceTransaction: await _sourceTx(SDK, u.txid, 0), sourceOutputIndex: u.vout, unlockingScriptTemplate: new P2PKH().unlock(main) });
        totalIn += Number(u.satoshis); nIn++; used.push(u);
        fee = Math.ceil((10 + nIn * 150 + (tx.outputs.length + 1) * 35 + recBytes + 10) * satPerByte);
        if (totalIn >= totalOut + fee) break;
      }
      if (totalIn < totalOut + fee) throw new Error(`Low funds: ${totalIn} sat in, need ~${totalOut + fee}`);
      const change = totalIn - totalOut - fee;
      if (change >= 1) tx.addOutput({ satoshis: change, lockingScript: new P2PKH().lock(me) });
      await tx.sign();
      const txid = String(await bc.bsv.broadcast(tx.toHex())).replace(/^"+|"+$/g, '');
      if (!/^[0-9a-f]{64}$/i.test(txid)) throw new Error('broadcast returned no txid');
      const spentList = _loadJSON(_SPENT_KEY, []).filter(x => Date.now() - x.t < 30 * 60 * 1000);
      for (const u of used) spentList.push({ k: u.txid + ':' + u.vout, t: Date.now() });
      _saveJSON(_SPENT_KEY, spentList);
      return { txid };
    },

    /**
     * fetch() signed by the WIF wallet's address, in the scheme a paywall
     * worker checks (infra/paywall-worker/sign.mjs verifySignedRequest):
     * ECDSA over sha256(`${addr}:${ts}:${nonce}:${sha256hex(body)}`), ts in
     * seconds, a fresh nonce per request — the UMS AUTH signature plus
     * replay protection and a binding to the request body.
     */
    /** ECDSA over sha256(message) with the wallet key — what the worker's verifySigned checks (promo codes). */
    signMessage(message) {
      const SDK = bc.util?.sdk;
      const wif = bc.wallet?.getWif?.();
      if (!SDK || !wif) throw new Error('signing needs the WIF wallet');
      const key = SDK.PrivateKey.fromWif(wif);
      return { sig: SDK.ECDSA.sign(new SDK.BigNumber(SDK.Hash.sha256(String(message), 'utf8')), key).toDER('hex'), pub: key.toPublicKey().toDER('hex') };
    },

    async signedFetch(url, { method = 'GET', body = '' } = {}) {
      const SDK = bc.util?.sdk;
      const wif = bc.wallet?.getWif?.();
      if (!SDK || !wif) throw new Error('signing needs the WIF wallet');
      const key = SDK.PrivateKey.fromWif(wif);
      const addr = key.toAddress().toString();
      const ts = Math.floor(Date.now() / 1000);
      const nb = new Uint8Array(12); globalThis.crypto.getRandomValues(nb);
      const nonce = Array.from(nb, b => b.toString(16).padStart(2, '0')).join('');
      const bodySha = SDK.Utils.toHex(SDK.Hash.sha256(String(body || ''), 'utf8'));
      // v2 (paywall audit F15): the signature names the method and the exact URL, so it cannot be replayed on another route
      const M = String(method || 'GET').toUpperCase();
      const fullUrl = new URL(url, globalThis.location?.href || undefined).href;
      const msg = `BC_REQ2|${M}|${fullUrl}|${addr}|${ts}|${nonce}|${bodySha}`;
      const sig = SDK.ECDSA.sign(new SDK.BigNumber(SDK.Hash.sha256(msg, 'utf8')), key).toDER('hex');
      const headers = { 'x-bc-addr': addr, 'x-bc-ts': String(ts), 'x-bc-nonce': nonce, 'x-bc-sig': sig, 'x-bc-pub': key.toPublicKey().toDER('hex'), 'x-bc-sigv': '2', 'x-bc-url': fullUrl };
      if (body) headers['Content-Type'] = 'application/json';
      return fetch(fullUrl, { method: M, headers, body: body || undefined, cache: 'no-store' });
    },

    /**
     * May a purchase of `cents` go out without a confirmation? Only if the
     * person switched one-tap purchases on (Policy → One-tap purchases), it
     * is within the per-item limit, and today's one-tap total stays within
     * the daily limit.
     */
    async autoPayAllowed(cents) {
      let caps = {};
      try {
        const pfId = bc.settings?.getActivePfId?.() || 'default';
        caps = (await bc.settings.getPolicy(null, pfId))?.caps || {};
      } catch {}
      if (!caps.microPayEnabled) return { ok: false, reason: 'one-tap purchases are off (Policy)' };
      const max = Number(caps.microPayMaxCents ?? 5), daily = Number(caps.microPayDailyCents ?? 100);
      if (!(cents <= max)) return { ok: false, reason: `above the one-tap limit of ${max}¢` };
      const today = new Date().toISOString().slice(0, 10);
      const rec = _loadJSON(_MP_SPENT_KEY, {});
      const spentToday = rec.day === today ? Number(rec.cents) || 0 : 0;
      if (spentToday + cents > daily) return { ok: false, reason: `today's one-tap limit of ${daily}¢ is used up` };
      return { ok: true };
    },

    recordAutoSpend(cents) {
      const today = new Date().toISOString().slice(0, 10);
      const rec = _loadJSON(_MP_SPENT_KEY, {});
      _saveJSON(_MP_SPENT_KEY, { day: today, cents: (rec.day === today ? Number(rec.cents) || 0 : 0) + Number(cents || 0) });
    },

    /**
     * Check a quote found elsewhere (e.g. decoded from a BOOK_BUY / DM_BUY
     * record) against the pinned oracle key. Sets and returns q.verified.
     */
    async verifyQuote(q) {
      const P = _core();
      if (!P || !q) return false;
      q.verified = await _verifyQuote(q, P);
      return q.verified;
    },

    _resetForTests() { _quote = null; _quoteAt = 0; _quoteInflight = null; },
  };
}

if (!bc.wallet) {
    const _WIF_KEY = 'bc_v3_wif';      // sessionStorage = ephemeral plaintext (session only)
    const _ENC_KEY = 'bc_v3_wif_enc';  // localStorage  = passphrase-encrypted blob (at rest)
    // In-memory plaintext for the active session — getWif() stays SYNCHRONOUS (82 call sites
    // unchanged). The persistent store (localStorage) NEVER holds the raw key again: at rest
    // it's either absent or AES-GCM ciphertext keyed by a PBKDF2-derived passphrase.
    let _wifMem = null;
    let _needsPassphraseNudge = false;
    // getAddress() memo, keyed on the WIF string itself — see getAddress below.
    let _addrCacheWif = null, _addrCacheAddr = null;

    // ── WIF encryption-at-rest (PBKDF2 → AES-GCM 256, WebCrypto) ──────────────
    async function _deriveAesKey(passphrase, saltBytes) {
      const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(passphrase)), 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: saltBytes, iterations: 240000, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    }
    const _b64 = u8 => btoa(String.fromCharCode(...new Uint8Array(u8)));
    const _u8 = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));
    async function _encWif(wif, passphrase) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const key = await _deriveAesKey(passphrase, salt);
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(wif));
      return 'ENCWIF1|' + _b64(salt) + '|' + _b64(iv) + '|' + _b64(ct);
    }
    async function _decWif(blob, passphrase) {
      const [tag, sB64, iB64, cB64] = String(blob || '').split('|');
      if (tag !== 'ENCWIF1' || !sB64 || !iB64 || !cB64) throw new Error('Not an encrypted WIF blob');
      const key = await _deriveAesKey(passphrase, _u8(sB64));
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: _u8(iB64) }, key, _u8(cB64));
      return new TextDecoder().decode(pt);
    }

    // One-time migration: any legacy PLAINTEXT bc_v3_wif in localStorage is moved into
    // session-only storage and erased from localStorage, so persistent plaintext is gone.
    try {
      const legacy = localStorage.getItem(_WIF_KEY);
      if (legacy) {
        if (!sessionStorage.getItem(_WIF_KEY)) sessionStorage.setItem(_WIF_KEY, legacy);
        _wifMem = legacy;
        localStorage.removeItem(_WIF_KEY);
        _needsPassphraseNudge = !localStorage.getItem(_ENC_KEY); // nudge to encrypt if not already
      }
    } catch {}

    bc.wallet = {
      connect(wif) {
        const SDK = bc.util && bc.util.sdk;
        if (!SDK) throw new Error('SDK not available');
        const pk = SDK.PrivateKey.fromWif(wif);
        const address = pk.toAddress().toString();
        sessionStorage.setItem(_WIF_KEY, wif); // session-only plaintext
        _wifMem = wif;
        localStorage.removeItem(_WIF_KEY);     // never persist plaintext
        bc.identity.address = address;
        window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { address } }));
        setTimeout(() => { bc.profiles?.ensureKeys?.().catch(() => {}); }, 0);
        return { address };
      },
      disconnect() {
        sessionStorage.removeItem(_WIF_KEY);
        localStorage.removeItem(_WIF_KEY);
        localStorage.removeItem(_ENC_KEY); // forget the encrypted key too
        _wifMem = null;
        bc.identity.address = null;
        window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { address: null } }));
      },
      getWif() { return _wifMem || sessionStorage.getItem(_WIF_KEY) || null; },
      isConnected() { return !!this.getAddress(); },
      // BUG-01 (browser QA 2026-08-21, docs/plans/bitclaw-flows-bug-backlog-2026-08-21.md)
      // — this used to return the CACHED bc.identity.address unconditionally,
      // before ever looking at the session key. In WIF mode that cache and the
      // key that actually signs come from two different stores (identity is
      // in-memory/seeded from localStorage per mode; the WIF lives in
      // sessionStorage + _wifMem), so any path that swapped the session key
      // without going through connect() left the whole UI displaying address A
      // while every broadcast was signed by key B — exactly the "header says
      // Owner, chain says assignee" divergence the QA session hit. In WIF mode
      // the key is now the single source of truth and the cache is repaired to
      // match it; memoised on the WIF string so the ~82 synchronous call sites
      // (render loops included) still cost one map lookup, not a base58+hash.
      getAddress() {
        const mode = this.mode || 'wif';
        if (mode === 'wif') {
          const wif = this.getWif();
          if (wif) {
            if (wif === _addrCacheWif && _addrCacheAddr) {
              if (bc.identity.address !== _addrCacheAddr) bc.identity.address = _addrCacheAddr;
              return _addrCacheAddr;
            }
            try {
              const SDK = bc.util && bc.util.sdk;
              const addr = SDK.PrivateKey.fromWif(wif).toAddress().toString();
              _addrCacheWif = wif; _addrCacheAddr = addr;
              bc.identity.address = addr;
              return addr;
            } catch { /* fall through to the cached value below */ }
          }
        }
        if (bc.identity.address) return bc.identity.address;
        const wif = this.getWif();
        if (!wif) return null;
        try { const SDK = bc.util && bc.util.sdk; const pk = SDK.PrivateKey.fromWif(wif); const addr = pk.toAddress().toString(); bc.identity.address = addr; return addr; } catch { return null; }
      },

      // ── Passphrase / lock API ───────────────────────────────────────────────
      hasEncrypted() { try { return !!localStorage.getItem(_ENC_KEY); } catch { return false; } },
      // Locked = we have an encrypted blob but no plaintext in this session yet.
      isLocked() { return this.hasEncrypted() && !_wifMem && !sessionStorage.getItem(_WIF_KEY); },
      needsPassphraseNudge() { return _needsPassphraseNudge && !this.hasEncrypted() && !!this.getWif(); },
      dismissNudge() { _needsPassphraseNudge = false; },
      // Encrypt the CURRENT session wif at rest under `passphrase`.
      async setPassphrase(passphrase) {
        if (!passphrase || String(passphrase).length < 6) throw new Error('Passphrase must be at least 6 characters');
        const wif = this.getWif();
        if (!wif) throw new Error('No wallet to encrypt — connect a WIF first');
        const blob = await _encWif(wif, passphrase);
        localStorage.setItem(_ENC_KEY, blob);
        localStorage.removeItem(_WIF_KEY); // ensure no plaintext lingers
        _needsPassphraseNudge = false;
        window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { encrypted: true } }));
        return true;
      },
      // Decrypt at boot / on demand → populate the session.
      async unlock(passphrase) {
        const blob = localStorage.getItem(_ENC_KEY);
        if (!blob) throw new Error('No encrypted wallet on this device');
        const wif = await _decWif(blob, passphrase); // throws on wrong passphrase (GCM auth fail)
        const SDK = bc.util && bc.util.sdk;
        const address = SDK.PrivateKey.fromWif(wif).toAddress().toString(); // validate
        sessionStorage.setItem(_WIF_KEY, wif);
        _wifMem = wif;
        bc.identity.address = address;
        window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { address, unlocked: true } }));
        setTimeout(() => { bc.profiles?.ensureKeys?.().catch(() => {}); }, 0);
        return { address };
      },
      // Remove at-rest encryption (verify passphrase first). Key stays session-only after.
      async removePassphrase(passphrase) {
        const blob = localStorage.getItem(_ENC_KEY);
        if (!blob) return true;
        await _decWif(blob, passphrase); // verify — throws if wrong
        localStorage.removeItem(_ENC_KEY);
        window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { encrypted: false } }));
        return true;
      },
      // Change passphrase = verify old, re-encrypt with new.
      async changePassphrase(oldPass, newPass) {
        const blob = localStorage.getItem(_ENC_KEY);
        if (!blob) throw new Error('No encrypted wallet to change');
        const wif = await _decWif(blob, oldPass);
        if (!_wifMem) _wifMem = wif;
        return this.setPassphrase(newPass);
      },

      // ── Per-profile sub-wallet (HD child of master at :pf_<id>:wallet) ────────
      // A spendable balance scoped to one profile. Funded from / withdrawn to the
      // master wallet. Modules (e.g. poker) can route stakes through it so a
      // profile's poker bankroll is isolated from the master UTXO pool. WIF-only.
      async profileWallet(pfId) {
        if (!pfId) throw new Error('profileWallet: pfId required');
        const wif = this.getWif();
        if (!wif) throw new Error('profileWallet: WIF wallet required');
        const k = await bc.v2keys.deriveChildKey(wif, ':pf_' + pfId + ':wallet');
        return { pfId, wif: k.wif, address: k.address };
      },
      async profileBalance(pfId) {
        const w = await this.profileWallet(pfId);
        try {
          const utxos = await bc.bsv.fetchUtxos(w.address);
          const sats = (utxos || []).reduce((s, u) => s + (u.satoshis || 0), 0);
          return { address: w.address, sats, utxos: (utxos || []).length };
        } catch { return { address: w.address, sats: 0, utxos: 0 }; }
      },
      // Master → profile sub-wallet. Returns broadcast txid.
      async fundProfile(pfId, sats) {
        const wif = this.getWif();
        if (!wif) throw new Error('fundProfile: WIF wallet required');
        const w = await this.profileWallet(pfId);
        const amt = Math.floor(Number(sats) || 0);
        if (amt < 546) throw new Error('fundProfile: amount below dust (546)');
        const hex = await bc.bsv.buildPaymentTx(wif, w.address, amt);
        const txid = await bc.bsv.broadcast(hex);
        return String(txid || '').replace(/^"+|"+$/g, '');
      },
      // Profile sub-wallet → master. amount=null → withdraw (balance − fee), leaving the
      // largest UTXO mostly emptied (buildPaymentTx uses one UTXO + change). Returns txid.
      async withdrawProfile(pfId, sats = null) {
        const w = await this.profileWallet(pfId);
        const masterAddr = this.getAddress();
        if (!masterAddr) throw new Error('withdrawProfile: no master address');
        let amt = sats == null ? null : Math.floor(Number(sats) || 0);
        if (amt == null) {
          // largest UTXO minus fee+dust-change headroom (buildPaymentTx keeps a change output)
          const utxos = await bc.bsv.fetchUtxos(w.address);
          const top = (utxos || []).sort((a, b) => b.satoshis - a.satoshis)[0];
          if (!top) throw new Error('withdrawProfile: no funds');
          amt = top.satoshis - 300 - 546; // fee + min change
        }
        if (amt < 546) throw new Error('withdrawProfile: nothing to withdraw');
        const hex = await bc.bsv.buildPaymentTx(w.wif, masterAddr, amt);
        const txid = await bc.bsv.broadcast(hex);
        return String(txid || '').replace(/^"+|"+$/g, '');
      },
    };
    // Secure WIF change — always requires user confirmation via shell modal
    bc.wallet.requestWifChange = function(wif, source, opts) {
      return new Promise((resolve) => {
        const existing = document.getElementById('v3-wif-confirm');
        if (existing) { existing.remove(); }
        const addr = opts?.address || (wif.slice(0,8) + '…');
        const desc = opts?.description || '';
        const overlay = document.createElement('div');
        overlay.id = 'v3-wif-confirm';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:11000;background:rgba(0,0,0,.88);display:flex;align-items:center;justify-content:center;padding:20px;font-family:inherit';
        overlay.innerHTML = `
          <div style="background:#0d1117;border:2px solid #f85149;border-radius:10px;padding:20px 18px;max-width:400px;width:100%">
            <div style="color:#f85149;font-weight:700;font-size:14px;margin-bottom:8px">⚠ WIF Import Request</div>
            <div style="font-size:11px;color:#8b949e;margin-bottom:4px">Requested by: <b style="color:#e6edf3">${source||'unknown'}</b>${desc?' · '+desc:''}</div>
            <div style="font-size:11px;color:#8b949e;margin-bottom:10px;line-height:1.5">This will <b style="color:#f85149">replace your current wallet</b> with a new private key. Your previous WIF will be overwritten.</div>
            <div style="font-size:10px;color:#8b949e;margin-bottom:3px">New address:</div>
            <div style="font-size:10px;font-family:monospace;color:#e6edf3;word-break:break-all;background:#161b22;padding:6px 8px;border-radius:4px;margin-bottom:14px">${addr}</div>
            <div style="display:flex;gap:8px">
              <button id="v3-wif-ok" style="flex:1;background:#b91c1c;border:1px solid #dc2626;color:#fff;font-weight:700;border-radius:6px;padding:10px;cursor:pointer;font-size:13px;font-family:inherit">⬆ Import WIF</button>
              <button id="v3-wif-no" style="flex:1;background:transparent;border:1px solid #30363d;color:#e6edf3;border-radius:6px;padding:10px;cursor:pointer;font-size:13px;font-family:inherit">✗ Cancel</button>
            </div>
          </div>`;
        const doImport = () => {
          overlay.remove();
          try {
            localStorage.setItem('bc_v3_wallet_mode', 'wif');
            bc.wallet.connect(wif); // session-only; persistence via passphrase (no plaintext in localStorage)
            window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { source } }));
          } catch(e) { console.warn('[shell] WIF import error:', e.message); }
          resolve(true);
        };
        const doCancel = () => { overlay.remove(); resolve(false); };
        overlay.querySelector('#v3-wif-ok').onclick = doImport;
        overlay.querySelector('#v3-wif-no').onclick = doCancel;
        overlay.onclick = e => { if(e.target===overlay) doCancel(); };
        document.body.appendChild(overlay);
      });
    };

    // Wire bc.identity methods to wallet
    bc.identity.connect = (wif) => bc.wallet.connect(wif);
    bc.identity.disconnect = () => bc.wallet.disconnect();
    bc.identity.getWif = () => bc.wallet.getWif();
    bc.identity.isConnected = () => bc.wallet.isConnected();
    bc.identity.getAddress = () => bc.wallet.getAddress();
    // Auto-connect from session WIF; if the key is encrypted-at-rest and this is a
    // fresh session (locked), prompt the user to unlock once.
    const _cachedWif = bc.wallet.getWif();
    const _bootIsWif = (localStorage.getItem('bc_v3_wallet_mode') || 'wif') !== 'yours';
    if (_cachedWif) { try { bc.wallet.connect(_cachedWif); } catch {} }
    else if (_bootIsWif && bc.wallet.isLocked()) { setTimeout(() => { try { bc.wallet._showUnlockModal(); } catch {} }, 300); }
    // Migrated a legacy plaintext key out of localStorage → it's now session-only and will
    // be lost on tab close. Nudge the user once to encrypt it so they don't lose the wallet.
    if (_bootIsWif && bc.wallet.needsPassphraseNudge?.()) {
      setTimeout(() => { try { if (bc.wallet.needsPassphraseNudge()) bc.wallet._showSetPassphraseModal(); } catch {} }, 800);
    }

    // ── Lock/unlock + passphrase modals (fixed overlays, work over any view) ───
    bc.wallet._secModal = function(opts) {
      const id = 'v3-wif-sec';
      document.getElementById(id)?.remove();
      const ov = document.createElement('div');
      ov.id = id;
      ov.style.cssText = 'position:fixed;inset:0;z-index:11050;background:rgba(0,0,0,.9);display:flex;align-items:center;justify-content:center;padding:20px;font-family:inherit';
      const needTwo = opts.fields === 2;
      ov.innerHTML = `
        <div style="background:#0d1117;border:1px solid #30363d;border-radius:12px;padding:22px 20px;max-width:380px;width:100%">
          <div style="font-weight:700;font-size:15px;color:#e6edf3;margin-bottom:6px">${opts.title}</div>
          <div style="font-size:11px;color:#8b949e;margin-bottom:14px;line-height:1.5">${opts.desc || ''}</div>
          <input id="v3-sec-p1" type="password" autocomplete="off" placeholder="${opts.ph1 || 'Passphrase'}" style="width:100%;box-sizing:border-box;background:#161b22;border:1px solid #30363d;color:#e6edf3;border-radius:6px;padding:9px 11px;font-size:13px;margin-bottom:8px">
          ${needTwo ? `<input id="v3-sec-p2" type="password" autocomplete="off" placeholder="${opts.ph2 || 'Confirm passphrase'}" style="width:100%;box-sizing:border-box;background:#161b22;border:1px solid #30363d;color:#e6edf3;border-radius:6px;padding:9px 11px;font-size:13px;margin-bottom:8px">` : ''}
          <div id="v3-sec-err" style="color:#f85149;font-size:11px;min-height:14px;margin-bottom:8px"></div>
          <div style="display:flex;gap:8px">
            <button id="v3-sec-ok" style="flex:1;background:#238636;border:1px solid #2ea043;color:#fff;font-weight:700;border-radius:6px;padding:10px;cursor:pointer;font-size:13px;font-family:inherit">${opts.ok || 'OK'}</button>
            ${opts.cancellable === false ? '' : `<button id="v3-sec-no" style="flex:1;background:transparent;border:1px solid #30363d;color:#e6edf3;border-radius:6px;padding:10px;cursor:pointer;font-size:13px;font-family:inherit">Cancel</button>`}
          </div>
          ${opts.secondary ? `<button id="v3-sec-2nd" style="width:100%;margin-top:8px;background:transparent;border:1px solid #30363d;color:#8b949e;border-radius:6px;padding:8px;cursor:pointer;font-size:11px;font-family:inherit">${opts.secondary.label}</button>` : ''}
          ${opts.footer || ''}
        </div>`;
      document.body.appendChild(ov);
      const p1 = ov.querySelector('#v3-sec-p1'); p1 && p1.focus();
      const errEl = ov.querySelector('#v3-sec-err');
      const close = () => ov.remove();
      const submit = async () => {
        const v1 = ov.querySelector('#v3-sec-p1')?.value || '';
        const v2 = needTwo ? (ov.querySelector('#v3-sec-p2')?.value || '') : null;
        if (needTwo && v1 !== v2) { errEl.textContent = 'Passphrases do not match'; return; }
        ov.querySelector('#v3-sec-ok').disabled = true; errEl.textContent = opts.busy || 'Working…';
        try { await opts.onSubmit(v1); close(); opts.onDone && opts.onDone(); }
        catch (e) { errEl.textContent = e.message || String(e); ov.querySelector('#v3-sec-ok').disabled = false; }
      };
      ov.querySelector('#v3-sec-ok').onclick = submit;
      p1 && (p1.onkeydown = e => { if (e.key === 'Enter' && !needTwo) submit(); });
      const no = ov.querySelector('#v3-sec-no'); if (no) no.onclick = close;
      const snd = ov.querySelector('#v3-sec-2nd'); if (snd && opts.secondary) snd.onclick = () => { close(); try { opts.secondary.onClick(); } catch {} };
      if (opts.cancellable !== false) ov.onclick = e => { if (e.target === ov) close(); };
    };
    bc.wallet._showUnlockModal = function() {
      bc.wallet._secModal({
        title: '🔒 Unlock wallet',
        desc: 'Your private key is encrypted on this device. Enter your passphrase to unlock it for this session.',
        ph1: 'Passphrase', ok: 'Unlock', cancellable: false, busy: 'Decrypting…',
        onSubmit: async (p) => { await bc.wallet.unlock(p); },
        secondary: { label: 'Forgot passphrase — forget key & re-import', onClick: () => { try { bc.wallet.disconnect(); } catch {} try { window.dispatchEvent(new CustomEvent('bc:navigate-request', { detail: { page: 'wallet' } })); } catch {} } },
        footer: '<div style="font-size:10px;color:#6e7681;margin-top:10px;line-height:1.5">The key can\'t be recovered from the device without the passphrase — forgetting it removes the encrypted copy so you can re-import your WIF.</div>',
      });
    };
    // `overrides` lets callers strengthen this for specific flows (e.g. right
    // after generating a brand-new wallet, docs/optimization-plan.md § 2.6)
    // without changing the default dismissible nudge shown at boot for
    // wallets that were connected some other way (import, Yours, BRC-100).
    bc.wallet._showSetPassphraseModal = function(onDone, overrides = {}) {
      bc.wallet._secModal({
        title: '🔐 Protect your key', fields: 2,
        desc: 'Encrypt your private key on this device with a passphrase. You\'ll enter it once per session. Without it, the key only lives until you close the tab.',
        ph1: 'New passphrase (min 6 chars)', ph2: 'Confirm passphrase', ok: 'Encrypt & save', busy: 'Encrypting…',
        onSubmit: async (p) => { await bc.wallet.setPassphrase(p); }, onDone,
        ...overrides,
      });
    };
  }

if (!window.__bcSignerDispatchInit) {
    window.__bcSignerDispatchInit = true;
    const _W = bc.wallet;
    const _MODE_KEY       = 'bc_v3_wallet_mode';
    const _YOURS_ADDR_KEY = 'bc_v3_yours_address';

    const _MODES = new Set(['wif', 'yours', 'brc100', 'watch']);
    const _BRC100_ADDR_KEY = 'bc_v3_brc100_address';
    const _WATCH_ADDR_KEY = 'bc_v3_watch_address';
    _W.mode = _MODES.has(localStorage.getItem(_MODE_KEY)) ? localStorage.getItem(_MODE_KEY) : 'wif';

    _W.setMode = function(m) {
      this.mode = _MODES.has(m) ? m : 'wif';
      localStorage.setItem(_MODE_KEY, this.mode);
      window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { mode: this.mode } }));
    };

    // Включить watch-only режим для адреса (горячее устройство в связке с
    // холодным). Ключа нет и не будет — подпись едет через оптический канал.
    _W.connectWatch = function(address) {
      const addr = String(address || '').trim();
      if (!/^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(addr)) throw new Error('Invalid BSV address');
      localStorage.setItem(_WATCH_ADDR_KEY, addr);
      bc.identity.address = addr;
      _W.setMode('watch');
      return addr;
    };

    _W.connectYours = async function() {
      const yours = window.yours;
      if (!yours) throw new Error('Yours Wallet extension not detected — install at yourswallet.io');
      if (typeof yours.connect === 'function') await yours.connect();
      let addr = '';
      if (typeof yours.getAddresses === 'function') {
        const addresses = await yours.getAddresses();
        const arr = Array.isArray(addresses) ? addresses : [addresses];
        const first = arr.find(a => a?.address || a?.bsvAddress) || {};
        addr = first.address || first.bsvAddress || (typeof first === 'string' ? first : '');
      }
      if (!addr) throw new Error('No BSV address returned from Yours Wallet');
      localStorage.setItem(_YOURS_ADDR_KEY, addr);
      bc.identity.address = addr;
      window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { address: addr, mode: 'yours' } }));
      setTimeout(() => { bc.profiles?.ensureKeys?.().catch(() => {}); }, 0);
      return { address: addr };
    };

    _W.disconnectYours = function() {
      localStorage.removeItem(_YOURS_ADDR_KEY);
      bc.identity.address = null;
      window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { address: null, mode: 'yours' } }));
    };

    // Base (WIF) getAddress, captured before we override with the signer dispatch.
    const _origGetAddress = _W.getAddress.bind(_W);

    // ── Signer strategy table ────────────────────────────────────────────────
    // One strategy per wallet mode behind a uniform contract. WIF/Yours delegate
    // to the existing bc.bsv builders 1:1 (behavior-preserving). brc100 is a stub
    // until the WalletClient/createAction path lands — see
    // docs/reference/brc100-integration-plan.md (PR-2). Dispatch via _W.signer().
    //   Contract: { canPayment, canContractSpend, exposesRawKey,
    //     getAddress(), getPubKeyHex()→Promise, buildOpReturn(record,anchors,extra)→hex,
    //     buildPayment(to,sats)→hex|null, signFundingInputs(tx,descs,lib)|null,
    //     signMessage(sha256Bytes)→derHex|null }
    _W.signers = {
      wif: {
        canPayment: true, canContractSpend: true, exposesRawKey: true, selfBroadcasts: false,
        getAddress() { return _origGetAddress(); },
        async getPubKeyHex() {
          const wif = _W.getWif(); if (!wif) return null;
          try { const pk = (bc.util?.sdk || {}).PrivateKey?.fromWif(wif); return pk?.toPublicKey?.()?.toString() || null; } catch { return null; }
        },
        async buildOpReturn(record, anchors, extra) {
          const wif = _W.getWif(); if (!wif) throw new Error('WIF not available');
          return bc.bsv.buildOpReturnTx(wif, record, anchors, extra);
        },
        async buildPayment(toAddr, sats) {
          const wif = _W.getWif(); if (!wif) throw new Error('WIF not available');
          return bc.bsv.buildPaymentTx(wif, toAddr, sats);
        },
        async signFundingInputs(tx, inputDescs, bsvLib) {
          const wif = _W.getWif(); if (!wif) throw new Error('WIF not available');
          tx.sign(bsvLib.PrivateKey.fromWIF(wif));
          return tx;
        },
        async signMessage(msgHashBytes) { // msgHashBytes = SDK.Hash.sha256(...) byte array
          const SDK = bc.util?.sdk; const wif = _W.getWif();
          if (!SDK || !wif) return null;
          const privKey = SDK.PrivateKey.fromWif(wif);
          return SDK.ECDSA.sign(new SDK.BigNumber(msgHashBytes), privKey).toDER('hex');
        },
      },
      yours: {
        canPayment: false, canContractSpend: false, exposesRawKey: false, selfBroadcasts: false,
        getAddress() { return bc.identity.address || localStorage.getItem(_YOURS_ADDR_KEY) || null; },
        async getPubKeyHex() {
          const yours = window.yours;
          if (!yours || typeof yours.getPubKeys !== 'function') return null;
          try {
            const keys = await yours.getPubKeys();
            const arr = Array.isArray(keys) ? keys : [keys];
            const first = arr.find(k => k?.bsvPubKey || k?.pubKey || typeof k === 'string') || {};
            return first.bsvPubKey || first.pubKey || (typeof first === 'string' ? first : null);
          } catch { return null; }
        },
        async buildOpReturn(record, anchors, extra) {
          return bc.bsv.buildOpReturnTxYours(_W.getAddress(), record, anchors, extra);
        },
        buildPayment: null, // gap #4 — Yours cannot sign a plain payment TX in this flow
        async signFundingInputs(tx, inputDescs, bsvLib) {
          const yours = window.yours;
          if (!yours || typeof yours.getSignatures !== 'function') throw new Error('Yours Wallet not connected');
          const rawtx = tx.serialize({ disableIsFullySigned: true });
          const sigRequests = inputDescs.map((d, idx) => ({
            prevTxid: d.txid, outputIndex: d.vout,
            inputIndex: d.inputIndex !== undefined ? d.inputIndex : idx,
            satoshis: d.satoshis, script: d.scriptHex, sigHashType: 0x41,
          }));
          const sigs = await yours.getSignatures({ rawtx, sigRequests });
          for (const sig of (Array.isArray(sigs) ? sigs : [sigs])) {
            const input = tx.inputs[sig.inputIndex];
            if (!input) continue;
            input.setScript(bsvLib.Script.fromASM(`${sig.sig} ${sig.publicKey}`));
          }
          return tx;
        },
        signMessage: null, // gap #8/#9 — no key material exposed
      },
      // BRC-100 (BSV SDK WalletClient). Fundamentally different broadcast model:
      // createAction lets the wallet fund + sign + broadcast itself, returning a txid
      // (+ BEEF), NOT a raw hex for bc.bsv.broadcast. So brc100 sets selfBroadcasts:true
      // and exposes submitOpReturn/submitPayment (return txid) instead of build*→hex.
      // The legacy build* throw to catch any caller that bypasses the dispatch.
      // See docs/reference/brc100-integration-plan.md §3 (PR-2).
      brc100: {
        canPayment: true, canContractSpend: false, exposesRawKey: false, selfBroadcasts: true,
        // Lazy WalletClient — created here or by connectBrc100, whichever runs first.
        _client() { return _W._brc100Client || (_W._brc100Client = new (bc.util.sdk.WalletClient)('auto')); },
        getAddress() { return bc.identity.address || localStorage.getItem(_BRC100_ADDR_KEY) || null; },
        async getPubKeyHex() {
          try { const { publicKey } = await this._client().getPublicKey({ identityKey: true }); return publicKey || null; }
          catch { return null; }
        },
        // Build {lockingScript hex, satoshis, outputDescription} outputs via legacy bsv
        // (always loaded), then hand to the wallet which funds/signs/broadcasts.
        async _buildOutputs(record, anchors, extra) {
          const bsvLib = window.bsv;
          if (!bsvLib) throw new Error('Legacy bsv library not available');
          const dataHex = bc.util?.sdk?.Script
            ? bc.util.sdk.Script.fromASM('OP_FALSE OP_RETURN ' + _brc100ToHex(record)).toHex()
            : bsvLib.Script.fromASM('OP_FALSE OP_RETURN ' + _brc100ToHex(record)).toHex();
          const outputs = [{ lockingScript: dataHex, satoshis: 0, outputDescription: '1BitClaw record' }];
          for (const anchor of (anchors || [])) {
            const addr = await _anchorToAddress(anchor);
            if (addr) outputs.push({ lockingScript: bsvLib.Script.buildPublicKeyHashOut(addr).toHex(), satoshis: 1, outputDescription: 'anchor' });
          }
          for (const o of [].concat(extra || [])) {
            const sats = Math.max(0, Math.floor(Number(o?.satoshis) || 0));
            if (o?.address && sats > 0) outputs.push({ lockingScript: bsvLib.Script.buildPublicKeyHashOut(o.address).toHex(), satoshis: sats, outputDescription: 'payment' });
          }
          return outputs;
        },
        async submitOpReturn(record, anchors, extra) {
          const res = await this._client().createAction({
            description: '1BitClaw record',
            outputs: await this._buildOutputs(record, anchors, extra),
            options: { acceptDelayedBroadcast: false },
          });
          const txid = res?.txid || res?.sendWithResults?.[0]?.txid;
          if (!txid) throw new Error('BRC-100 createAction returned no txid (signableTransaction path not supported here)');
          return String(txid);
        },
        async submitPayment(toAddr, sats) {
          const bsvLib = window.bsv;
          const res = await this._client().createAction({
            description: '1BitClaw payment',
            outputs: [{ lockingScript: bsvLib.Script.buildPublicKeyHashOut(toAddr).toHex(), satoshis: Math.floor(sats), outputDescription: 'payment' }],
            options: { acceptDelayedBroadcast: false },
          });
          const txid = res?.txid || res?.sendWithResults?.[0]?.txid;
          if (!txid) throw new Error('BRC-100 payment returned no txid');
          return String(txid);
        },
        // build*→hex are unsupported for brc100 (wallet self-broadcasts). Dispatch
        // must route via selfBroadcasts; these guard against accidental hex callers.
        async buildOpReturn() { throw new Error('BRC-100 uses submitOpReturn (self-broadcast), not buildOpReturn'); },
        async buildPayment()  { throw new Error('BRC-100 uses submitPayment (self-broadcast), not buildPayment'); },
        signFundingInputs: null, // arbitrary sCrypt spends stay WIF-only by design
        // ws-auth / signed-snapshot deferred: createSignature uses BRC-42 derived keys,
        // which the UMS server (ECDSA over sha256(addr:ts) vs P2PKH pubkey) can't verify
        // without a BRC-100 verifier. null → ws-auth skipped, blockchain fallback covers
        // it (same posture as Yours). See plan §1 gaps #8/#9.
        signMessage: null,
      },

      // ── watch — «горячее» устройство БЕЗ ключа кошелька ──────────────────
      // Решение D1(в) из docs/plans/facebox-optical-transfer-analysis.md §12.4.
      // Знает только адрес: этого достаточно, чтобы получить UTXO, собрать
      // НЕПОДПИСАННУЮ транзакцию и знать change-адрес. Подписывает потом
      // холодное устройство через оптический канал.
      //
      // Конверт оптического канала подписывается ключом УСТРОЙСТВА (bc.device),
      // а не кошелька — поэтому signMessage здесь null и это не мешает
      // оптической передаче (в отличие от yours/brc100, где это был gap #8/#9).
      //
      // Форма один-в-один как у yours/brc100: адрес в localStorage, все
      // операции с ключом → null/false.
      watch: {
        canPayment: false, canContractSpend: false, exposesRawKey: false, selfBroadcasts: false,
        getAddress() { return bc.identity.address || localStorage.getItem(_WATCH_ADDR_KEY) || null; },
        async getPubKeyHex() { return null; },   // адрес есть, публичный ключ — нет
        async buildOpReturn() { throw new Error('watch-only: no key. Compose a draft and sign it on the cold device (Optical → SIGN)'); },
        buildPayment: null,
        async signFundingInputs() { throw new Error('watch-only: no key to sign inputs'); },
        signMessage: null,
      },
    };
    _W.signer = function() { return _W.signers[_W.mode] || _W.signers.wif; };

    // Local hex encoder for brc100 OP_RETURN payloads (the bc.bsv _toHex is block-scoped).
    function _brc100ToHex(s) {
      if (s instanceof Uint8Array) return Array.from(s).map(b => b.toString(16).padStart(2, '0')).join('');
      const bytes = new TextEncoder().encode(String(s));
      return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    // Connect a BRC-100 wallet (Metanet Desktop / any WalletClient substrate).
    _W.connectBrc100 = async function() {
      const SDK = bc.util?.sdk;
      if (!SDK?.WalletClient) throw new Error('BSV SDK WalletClient unavailable in this build');
      const client = _W._brc100Client || (_W._brc100Client = new SDK.WalletClient('auto'));
      await client.connectToSubstrate?.();
      const auth = await client.waitForAuthentication?.();
      if (auth && auth.authenticated === false) throw new Error('BRC-100 wallet not authenticated');
      const { publicKey } = await client.getPublicKey({ identityKey: true });
      if (!publicKey) throw new Error('BRC-100 wallet returned no identity key');
      const addr = SDK.PublicKey.fromString(publicKey).toAddress();
      localStorage.setItem(_BRC100_ADDR_KEY, addr);
      bc.identity.address = addr;
      window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { address: addr, mode: 'brc100' } }));
      setTimeout(() => { bc.profiles?.ensureKeys?.().catch(() => {}); }, 0);
      return { address: addr };
    };
    _W.disconnectBrc100 = function() {
      localStorage.removeItem(_BRC100_ADDR_KEY);
      _W._brc100Client = null;
      bc.identity.address = null;
      window.dispatchEvent(new CustomEvent('bc:wallet:updated', { detail: { address: null, mode: 'brc100' } }));
    };

    // Public wallet methods delegate to the active signer strategy.
    _W.getPubKeyHex = function() { return _W.signer().getPubKeyHex(); };
    _W.getAddress   = function() { return _W.signer().getAddress(); };
    _W.isConnected  = function() { return !!this.getAddress(); };
    _W.signLegacyFundingInputs = function(tx, inputDescs, bsvLib) {
      const s = _W.signer();
      if (!s.signFundingInputs) throw new Error('This wallet mode cannot sign funding inputs (WIF required)');
      return s.signFundingInputs.call(s, tx, inputDescs, bsvLib);
    };

    // Auto-restore cached address for keyless modes (Yours / BRC-100)
    if (_W.mode === 'yours') {
      const storedYoursAddr = localStorage.getItem(_YOURS_ADDR_KEY);
      if (storedYoursAddr && !bc.identity.address) bc.identity.address = storedYoursAddr;
    } else if (_W.mode === 'brc100') {
      const storedBrc100Addr = localStorage.getItem(_BRC100_ADDR_KEY);
      if (storedBrc100Addr && !bc.identity.address) bc.identity.address = storedBrc100Addr;
    } else if (_W.mode === 'watch') {
      const storedWatchAddr = localStorage.getItem(_WATCH_ADDR_KEY);
      if (storedWatchAddr && !bc.identity.address) bc.identity.address = storedWatchAddr;
    }
  }

// Merge an incoming (chain) board into a possibly-richer local copy instead of
// replacing it wholesale. Found 2026-08-02 (mindmap audit, finding A3b): every
// "incoming.updatedAt is newer → boards[idx] = incoming" site below used to
// clobber the ENTIRE local board — including any node this tab created after
// the incoming snapshot's generation (e.g. added locally, not yet published;
// or an older/independent snapshot re-surfacing via a worker/anchor rescan
// picks a stale `updatedAt` that still beats a genuinely-newer local edit
// timestamped by a different clock). Board-level scalar fields (title, links,
// accessList, ownerAddr, ...) still take the incoming version wholesale —
// this only protects .nodes with a per-id union, incoming winning per node it
// DOES carry. It does not solve within-node field loss (a field that used to
// exist locally but the incoming node's OWN copy no longer has it, because
// e.g. it came from an older client) — that needs real CRDT-style per-field
// merge, out of scope here; this closes the more common "whole node vanishes"
// failure mode.
function _bcMindmapMergeBoard(local, incoming) {
  if (!local) return incoming;
  if (!incoming) return local;
  const byId = new Map((local.nodes || []).map(n => [n.id, n]));
  for (const n of (incoming.nodes || [])) byId.set(n.id, n);
  return { ...incoming, nodes: [...byId.values()] };
}

if (!bc.mindmap) {
    bc.mindmap = {
      _BOARDS_KEY: 'bc_v3_mindmap_boards_v1',
      _VIEWS_KEY:  'bc_v3_mindmap_views_v1',
      // H2.2 (round-2 plan, G2-2) — a granted (non-owner) actor's board
      // content key, delivered via a grant step's invite link (shell.js
      // mindmap_grant_invite executor wraps it, wf-invite.js's grant-invite
      // screen decrypts it with the URL-fragment key and lands it here).
      // Shared here (not private to mindmap.js) specifically so wf-invite.js
      // — a SEPARATE module closure — can write it without needing its own
      // duplicate of mindmap.js's storage format; mindmap.js's
      // _deriveBoardKey reads it back via this SAME service.
      _GRANTED_KEYS_KEY: 'bc_v3_granted_board_keys',
      // P1-11 (flows-combined-review-2026-08-28, seams §6.2) — `ownerAddr`
      // scopes the grant to the wallet it was saved for, the same way the
      // WIF-derived board key is scoped by construction (PBKDF2 over the WIF
      // itself). Without it a grant delivered to wallet A kept decrypting the
      // board after switching to wallet B in the SAME browser, because this
      // store carried no identity of its own — just a boardId → key map.
      saveGrantedBoardKey(boardId, keyHex, expiresAt, ownerAddr) {
        if (!boardId || !keyHex) return;
        try {
          const store = bc.store.getJSON(this._GRANTED_KEYS_KEY, {}) || {};
          store[boardId] = { keyHex, expiresAt: expiresAt || 0, grantedAt: Math.floor(Date.now() / 1000), ownerAddr: ownerAddr || null };
          bc.store.setJSON(this._GRANTED_KEYS_KEY, store);
        } catch {}
      },
      // P1#15 (flows-combined-review-2026-08-29, row 11) — the ownerAddr
      // check below used to amnesty TWO cases wide open: (1) `!entry.ownerAddr`
      // (any legacy OR unscoped-at-save-time entry) decrypted for ANY wallet,
      // forever; (2) `!myAddr` (no wallet currently connected) skipped the
      // check even when entry.ownerAddr WAS known — and the single most
      // common path (opening an invite link BEFORE connecting a wallet,
      // wf-invite.js's grant-invite screen) saves with ownerAddr:null every
      // time, so case (1) covered nearly every real grant. Refusing outright
      // whenever ownerAddr is unknown would break that same legitimate
      // walletless-view flow (the invite screen intentionally works with no
      // wallet connected), so instead: an unscoped entry stays readable
      // walletlessly (nothing better to check it against yet) but BINDS to
      // the first wallet that ever reads it with one connected — from then
      // on it is refused for every other wallet, AND for a walletless read
      // (myAddr null) too, closing case (2) for anything actually bound.
      grantedBoardKeyHex(boardId) {
        try {
          const store = bc.store.getJSON(this._GRANTED_KEYS_KEY, {}) || {};
          const entry = store[boardId];
          if (!entry?.keyHex) return null;
          if (entry.expiresAt && entry.expiresAt < Math.floor(Date.now() / 1000)) return null; // expired
          const myAddr = bc.wallet?.getAddress?.() || null;
          if (!entry.ownerAddr) {
            if (myAddr) { entry.ownerAddr = myAddr; store[boardId] = entry; try { bc.store.setJSON(this._GRANTED_KEYS_KEY, store); } catch {} }
            return entry.keyHex;
          }
          if (!myAddr || entry.ownerAddr !== myAddr) return null;
          return entry.keyHex;
        } catch { return null; }
      },

      listLocalBoards() {
        try { const v = localStorage.getItem(this._BOARDS_KEY); return v ? JSON.parse(v) : []; } catch { return []; }
      },

      // A2 (flows-contract-chains-fix-plan) — write the txid of a freshly
      // broadcast contract deploy back onto the board node it belongs to, so
      // the "contractNodeId → live txRef" path (contract-workflow.js:638)
      // resolves without a manual paste. Called by shell.js's scrypt_deploy
      // branch right after markSent, when draft.meta.boardId &&
      // draft.meta.bindNodeId are present.
      bindInstance({ boardId, nodeId, txid, contractName, instanceId } = {}) {
        if (!boardId || !nodeId || !txid) return false;
        try {
          const boards = this.listLocalBoards();
          const bIdx = boards.findIndex(b => b.id === boardId);
          if (bIdx < 0) return false;
          const board = boards[bIdx];
          const nIdx = (board.nodes || []).findIndex(n => n.id === nodeId);
          if (nIdx < 0) return false;
          const node = board.nodes[nIdx];
          const updatedNode = {
            ...node,
            txRef: { txid, vout: 0, status: 'unconfirmed' },
            entityRef: node.entityRef || txid,
            _contractName: node._contractName || contractName,
            _instanceId: node._instanceId || instanceId,
          };
          const nodes = board.nodes.slice();
          nodes[nIdx] = updatedNode;
          boards[bIdx] = { ...board, nodes, updatedAt: Date.now() };
          localStorage.setItem(this._BOARDS_KEY, JSON.stringify(boards));
          // document, not window — mindmap.js's _onChainUpdate listener is on
          // document (see Приложение footnote in the plan). Dispatching AFTER
          // the write lets a mounted mindmap re-read localStorage on the next
          // tick instead of its in-memory S.boards clobbering this write on
          // its own next saveBoards().
          document.dispatchEvent(new CustomEvent('bc:mindmap:updated', { detail: { source: 'deploy-bind', boardId, nodeId } }));
          return true;
        } catch { return false; }
      },

      // Import MM| public snapshot records into local cache
      // entries: [{ record: 'MM|<id>|1|<b64>', txid, ts }]
      importEntries(entries = []) {
        try {
          const boards = this.listLocalBoards();
          let changed = false;

          // 1) Group MM| chunks by boardId. Format:
          //    chunk 0:  MM|<id>|<count>|<b64>      (parts[2] = integer = total chunks)
          //    chunk i:  MM|<id>|<i>/<count>|<b64>  (parts[2] = "i/count")
          // Each chunk index keeps its own latest-ts row (was a PLAIN
          // OVERWRITE with no ts comparison at all — whichever entry came
          // last in iteration order won, regardless of which was actually
          // newer; found 2026-08-02 audit, finding D1, alongside the
          // generation-window check below).
          const groups = {}; // boardId → { chunks: {idx:{b64,ts}}, total, chunk0Ts, ts, txid }
          for (const e of entries) {
            if (!e.record?.startsWith('MM|')) continue;
            const parts = e.record.split('|');
            if (parts.length < 4) continue;
            const boardId = parts[1];
            const info = String(parts[2] || '1');
            const b64 = parts.slice(3).join('|');
            const ts = Number(e.ts) || 0;
            let idx, total;
            if (info.includes('/')) { const [i, t] = info.split('/'); idx = parseInt(i, 10); total = parseInt(t, 10); }
            else { idx = 0; total = parseInt(info, 10) || 1; }
            const g = groups[boardId] || (groups[boardId] = { chunks: {}, total, chunk0Ts: -1, ts: 0, txid: null });
            g.total = total;
            const prevRow = g.chunks[idx];
            if (!prevRow || ts >= prevRow.ts) g.chunks[idx] = { b64, ts };
            if (idx === 0 && ts >= g.chunk0Ts) { g.chunk0Ts = ts; g.ts = ts; g.txid = e.txid; } // txid of the lead (chunk 0) row
          }

          // 2) Reassemble every board that has all its chunks
          for (const boardId of Object.keys(groups)) {
            const g = groups[boardId];
            // Mitigation (2026-08-02 audit, finding D1): each index above
            // independently kept whichever ts was latest, so a chunk from an
            // OLDER republish generation could get spliced with chunk 0 of a
            // NEWER one if only some of the newer generation's chunks have
            // been re-scanned/confirmed so far. A real generation token
            // (like this session's EK| fix carries) would solve this
            // properly, but that means changing a wire format the live
            // Hetzner indexer parses — out of scope for a client-only
            // session (see the A4/D1 notes for why EK| could get the real
            // fix and MM| can't, yet). This is a heuristic, not a guarantee:
            // reject any non-zero chunk whose ts is implausibly far from
            // chunk 0's — chunks from ONE publish are broadcast together and
            // should confirm within the same rough window. It can only make
            // reassembly STRICTER than before (never accepts a combination
            // the old code wouldn't have), so the failure mode this
            // introduces is "incomplete, skipped" (already handled below),
            // never "wrong data used".
            const GEN_WINDOW_SEC = 3600;
            if (g.chunk0Ts >= 0) {
              for (let i = 1; i < g.total; i++) {
                const row = g.chunks[i];
                if (row && Math.abs(row.ts - g.chunk0Ts) > GEN_WINDOW_SEC) delete g.chunks[i];
              }
            }
            let full = '';
            let complete = true;
            for (let i = 0; i < g.total; i++) {
              if (g.chunks[i] == null) { complete = false; break; }
              full += g.chunks[i].b64;
            }
            if (!complete) continue; // not all chunks have arrived yet — skip (will fill in later)
            try {
              const payload = JSON.parse(decodeURIComponent(escape(atob(full))));
              // the snapshot may be {board:{...}} or flat {id,nodes,...}
              const bd = payload.board || payload;
              if (!bd?.nodes) continue;
              const board = { ...bd, _importedAt: g.ts || Date.now(), _txid: g.txid };
              const idx = boards.findIndex(b => b.id === boardId);
              if (idx < 0) { boards.push(board); changed = true; }
              else if ((bd.updatedAt || 0) > (boards[idx].updatedAt || 0)) { boards[idx] = _bcMindmapMergeBoard(boards[idx], board); changed = true; }
            } catch {}
          }

          if (changed) {
            localStorage.setItem(this._BOARDS_KEY, JSON.stringify(boards));
            document.dispatchEvent(new CustomEvent('bc:mindmap:updated', { detail: { source: 'import' } }));
          }
          return changed;
        } catch { return false; }
      },

      // Load private boards from chain (WIF mode only — wif=null → silent exit)
      async loadPrivateFromChain(pfId, wif) {
        if (!pfId || !wif || !bc.v2keys || !bc.crypto || !bc.v2data) return [];
        try {
          const idxKey = await bc.v2keys.deriveChildKey(wif, ':pf_' + pfId + ':mindmap_index');
          const rows   = await bc.v2data.fetchHistory(idxKey.address).catch(() => []);
          const results = [];
          for (const row of rows) {
            const txid = row.tx_hash || row.txid;
            if (!txid) continue;
            const tx = await bc.v2data.fetchTx(txid).catch(() => null);
            if (!tx) continue;
            const record = bc.v2data._decodeOpReturn(tx);
            if (!record?.startsWith('EK|')) continue;
            const p = record.split('|');
            if (p[2] !== 'mindmap_index') continue;
            const decrypted = await bc.crypto.decrypt(p[3], wif, 'mindmap_index').catch(() => null);
            if (!decrypted?.boardIds) continue;
            for (const bid of decrypted.boardIds) {
              const bKey  = await bc.v2keys.deriveChildKey(wif, ':pf_' + pfId + ':mindmap:' + bid);
              const bRows = await bc.v2data.fetchHistory(bKey.address).catch(() => []);
              // Group by generation (see mindmap.js _syncPrivate's `gen` marker)
              // so a reassembly never splices chunk 0 of one republish with
              // chunk 1 of an earlier one still sitting in this address's
              // history — same hazard as MM|'s public path, but fixable
              // properly here: nothing but this client ever parses these
              // records, so there is no separate indexer to keep in lockstep
              // (2026-08-02 audit, findings A4/D1).
              const gens = {}; // genKey -> { chunks:{idx:b64}, total, ts }
              for (const bRow of bRows) {
                const bTx = await bc.v2data.fetchTx(bRow.tx_hash || bRow.txid).catch(() => null);
                if (!bTx) continue;
                const bRecord = bc.v2data._decodeOpReturn(bTx);
                if (!bRecord?.startsWith('EK|')) continue;
                const bp = bRecord.split('|');
                const tag = bp[2] || '';
                if (!tag.startsWith('mindmap:' + bid)) continue;
                const encPiece = bp.slice(3).join('|');
                const ts = Number(bRow.time) || 0;
                const m = /^mindmap:.*:c(\d+)\/(\d+):(\d+)$/.exec(tag);
                if (m) {
                  const idx = Number(m[1]), total = Number(m[2]), genKey = m[3];
                  const g = gens[genKey] || (gens[genKey] = { chunks: {}, total, ts: 0 });
                  g.chunks[idx] = encPiece;
                  g.total = total;
                  g.ts = Math.max(g.ts, ts);
                } else if (tag === 'mindmap:' + bid) {
                  // Unchunked single-record format — its own trivial one-chunk
                  // generation, keyed by txid so multiple historical syncs
                  // don't collide with each other.
                  gens['single:' + (bRow.tx_hash || bRow.txid)] = { chunks: { 0: encPiece }, total: 1, ts };
                }
              }
              let newest = null;
              for (const g of Object.values(gens)) {
                let complete = true, joined = '';
                for (let i = 0; i < g.total; i++) {
                  if (g.chunks[i] == null) { complete = false; break; }
                  joined += g.chunks[i];
                }
                if (!complete) continue; // partial generation — never mixed into another one, just skipped
                if (!newest || g.ts > newest.ts) newest = { ts: g.ts, enc: joined };
              }
              if (newest) {
                // _syncPrivate encrypts a WRAPPER ({board, view, syncedAt}),
                // not the board object directly — decrypt() hands the wrapper
                // straight back. The unwrap was missing entirely (checked/used
                // `payload.nodes` instead of `payload.board.nodes`) — a
                // pre-existing bug, not introduced by this session's
                // chunking, meaning loadPrivateFromChain silently recovered
                // ZERO boards, of any size, ever, until caught by this fix's
                // own round-trip test (2026-08-02 audit, finding A4).
                const payload = await bc.crypto.decrypt(newest.enc, wif, 'mindmap:' + bid).catch(() => null);
                const board = payload?.board;
                if (board?.nodes) results.push({ record: null, _board: board, txid: null });
              }
            }
          }
          // Merge recovered boards into local cache
          if (results.length) {
            const existing = this.listLocalBoards();
            let changed = false;
            for (const r of results) {
              const b = r._board;
              const idx = existing.findIndex(x => x.id === b.id);
              if (idx < 0) { existing.push(b); changed = true; }
              else if ((b.updatedAt || 0) > (existing[idx].updatedAt || 0)) { existing[idx] = _bcMindmapMergeBoard(existing[idx], b); changed = true; }
            }
            if (changed) {
              localStorage.setItem(this._BOARDS_KEY, JSON.stringify(existing));
              document.dispatchEvent(new CustomEvent('bc:mindmap:updated', { detail: { source: 'private' } }));
            }
          }
          return results.map(r => r._board);
        } catch { return []; }
      },

      // Public (#MINDMAP) + private (WIF only) refresh — safe to call in both wallet modes.
      // boardId (optional): targeted load via #mm_<boardId12> instead of scanning
      // all of #MINDMAP (deep link — far fewer TX; see test-mindmap-load-bench.mjs ~−46%).
      async refreshFromChain(boardId) {
        const pfId = bc.profiles?.getActive?.()?.pfId;
        const wif  = bc.wallet?.getWif?.();
        const mode = bc.wallet?.mode || 'wif';

        // ⚡ Bulk fast path: worker snapshot (ALL public boards in a single request, ~0.17s).
        // Source of truth is the chain; the worker lags ≤60s. If the needed board is found, skip the slow anchor scan.
        try {
          const snap = await Promise.race([
            fetch(bc.net?.customSnapshotUrl?.('mindmap') || 'https://1bitclaw.com/public-index/snapshot/mindmap').then(r => r.ok ? r.json() : null),
            new Promise(res => setTimeout(() => res(null), 3000)),
          ]);
          if (snap?.boards) {
            const boards = this.listLocalBoards();
            let changed = false;
            for (const bd of Object.values(snap.boards)) {
              if (!bd?.nodes || (boardId && bd.id !== boardId)) continue;
              const idx = boards.findIndex(b => b.id === bd.id);
              if (idx < 0) { boards.push({ ...bd, _src: 'worker' }); changed = true; }
              else if ((bd.updatedAt || 0) > (boards[idx].updatedAt || 0)) { boards[idx] = _bcMindmapMergeBoard(boards[idx], { ...bd, _src: 'worker' }); changed = true; }
            }
            if (changed) {
              localStorage.setItem(this._BOARDS_KEY, JSON.stringify(boards));
              document.dispatchEvent(new CustomEvent('bc:mindmap:updated', { detail: { source: 'worker' } }));
            }
            // deep link: the needed board came from the bulk fetch → skip the slow anchor scan
            if (boardId && boards.find(b => b.id === boardId)) {
              if (pfId && mode === 'wif' && wif) await this.loadPrivateFromChain(pfId, wif).catch(() => {});
              return;
            }
            // bulk without a boardId: the worker already gave us all public boards → skip the anchor scan
            if (!boardId && Object.keys(snap.boards).length) {
              if (pfId && mode === 'wif' && wif) await this.loadPrivateFromChain(pfId, wif).catch(() => {});
              return;
            }
          }
        } catch {}

        // Fallback: scan the anchor for MM| snapshots directly (worker unavailable/empty)
        try {
          let addrsToScan;
          if (boardId) {
            // Targeted per-board anchor
            const a = bc.util?.addressFromHashtag?.('#mm_' + String(boardId).slice(0, 12));
            addrsToScan = [a].filter(Boolean);
          } else {
            const addr = bc.util?.addressFromHashtag?.('#MINDMAP');
            // Legacy address: seed=0, h=h*31+c — boards published before the algo fix
            const MINDMAP_LEGACY = '1KQ2KNRSJZjQPWicmoCkFGpfcuPVHCfvMq';
            addrsToScan = [addr, MINDMAP_LEGACY].filter(Boolean);
          }
          const seenTxids = new Set();
          const entries = [];
          for (const scanAddr of addrsToScan) {
            const rows = await bc.v2data.fetchHistory(scanAddr).catch(() => []);
            for (const row of rows) {
              const txid = row.tx_hash || row.txid;
              if (seenTxids.has(txid)) continue;
              seenTxids.add(txid);
              const tx = await bc.v2data.fetchTx(txid).catch(() => null);
              if (!tx) continue;
              const record = bc.v2data._decodeOpReturn(tx);
              if (record?.startsWith('MM|')) entries.push({ record, txid, ts: row.time });
            }
          }
          if (entries.length) this.importEntries(entries);
        } catch {}

        // Private: only WIF mode (Yours mode: wif=null → loadPrivateFromChain exits silently)
        if (pfId && mode === 'wif' && wif) {
          await this.loadPrivateFromChain(pfId, wif).catch(() => {});
        }
      },
    };

    // Bootstrap: trigger background refresh only when MindMap module is first opened,
    // not at every wallet connect (avoids unnecessary chain scans on boot).
    let _mindmapBootstrapped = false;
    const _mindmapBootstrap = () => {
      if (_mindmapBootstrapped || !bc.wallet?.isConnected?.()) return;
      _mindmapBootstrapped = true;
      bc.mindmap.refreshFromChain().catch(() => {});
    };
    // Still refresh on explicit mindmap navigation (handled via bc:mindmap:open event)
    // and once after wallet connect if user already has boards locally.
    window.addEventListener('bc:wallet:updated', () => {
      if (!bc.wallet?.isConnected?.()) return;
      const boards = bc.mindmap.listLocalBoards();
      if (boards.length > 0) {
        // Has local boards — refresh to pick up remote changes, but delay
        setTimeout(() => bc.mindmap.refreshFromChain().catch(() => {}), 5000);
      }
      // If no local boards, skip — they'll sync when user opens MindMap
    }, { once: false });
  }

if (!bc.data) {
    const _DEFAULT_ORIGIN = 'https://1bitclaw.com';
    // Resolved per-call from bc.net index provider (default = _DEFAULT_ORIGIN).
    // With a `type`, honor a per-kind pin (plan B2) so different kinds can route
    // to different indexers; without one, the global index primary.
    const _snapBase = (type) => {
      let o = _DEFAULT_ORIGIN;
      try {
        o = (type && bc.net?.indexProviderForKind ? bc.net.indexProviderForKind(type).url
              : bc.net?.getProviderUrl?.('index')) || _DEFAULT_ORIGIN;
      } catch {}
      return o.replace(/\/+$/, '') + '/public-index/snapshot/';
    };
    // 15s→3.5s: a user sitting on a white/loading screen because an indexer is
    // down shouldn't wait 15s to fall back to chain (docs/optimization-plan.md § 2.4).
    const _WORKER_TIMEOUT = 3_500;
    const _TTL            = 90_000; // 90s in-memory cache — data considered "fresh"
    const _cache          = {};     // { key: { ts, data } }
    const _refreshing     = {};     // { key: Promise } — in-flight background revalidation

    const _ANCHORS = {
      profiles:  '#PROFILES',
      market:    '#MARKET',
      apps:      '#APPS',
      agents:    '#AGENTS',
      taskboard: '#TASKBOARD',
      mindmap:   '#MINDMAP',
      dns:       '#APPS',  // DNS records broadcast to #APPS anchor in legacy system
      social:    '#MARKET',
      contracts: '#SCRYPT', // SC|D / SC|I / SC|COND global feed (contracts_indexer.mjs snapshot)
      ordinals:  '#MINT',   // token/NFT genesis feed (ordinals_indexer.mjs snapshot) — chain-fallback here
                             // only covers genesis mints, not #ORD_MARKET listings (worker-only for those)
      games:     '#POKER_V12', // unified lobby (games.mjs transform). Chain-fallback here only sees poker
                             // tables; the full cross-game lobby (#BATTLESHIP/#DURAK/#MONOPOLY) is worker-only.
      workflows: '#WF',      // headless MM_WF catalogue + WF_RUN breadcrumbs (workflows.mjs transform).
                             // Worker snapshot is structured {workflows,runs}; chain-fallback here returns
                             // raw #WF records — the mindmap Run panel then scans #wf_<id12> directly.
      votes:     '#VOTES',   // voting-1000 plan (docs/plans/workflow-voting-1000-plan.md §1.7/§3.3):
                             // VR|/VT| records, tallied by votes.mjs transform. Chain-fallback here
                             // returns raw records only — proof verification/tally math is worker-only
                             // (verifyProof needs the whole poll's committed root, not a single record).
    };

    async function _workerFetch(type, extra = '', baseOverride = null) {
      const url = (baseOverride || _snapBase(type)) + type + extra;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(new Error('timeout')), _WORKER_TIMEOUT) : null;
      try {
        const resp = await fetch(url, { cache: 'no-store', signal: ctrl?.signal });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const body = await resp.json();
        // Carry the response headers to _markWorker so the server's own
        // per-kind staleness verdict (x-bc-stale, 2026-08-01) can override this
        // file's flat 24h rule. Non-enumerable on purpose: snapshots get
        // spread ({...result}), cached, and JSON-serialized all over this
        // file, and a stray `_headers` key showing up in any of those would be
        // a new field nobody asked for.
        if (body && typeof body === 'object') {
          try { Object.defineProperty(body, '_resHeaders', { value: resp.headers, enumerable: false, configurable: true }); } catch {}
        }
        return body;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function _chainFetch(type, opts = {}) {
      const anchor = _ANCHORS[type];
      if (!anchor || !bc.v2data) return null;
      const addr = bc.util?.addressFromHashtag?.(anchor);
      if (!addr) return null;
      const limit = opts.limit || 30;
      const txs = await bc.v2data.fetchHistory(addr, { fresh: true }).catch(() => []);
      if (!Array.isArray(txs) || !txs.length) return null;
      const records = [];
      // ⚠ 2026-07-27 — this was `txs.slice(0, limit)`, i.e. the OLDEST 30
      // records, despite the variable being named `recent`. fetchHistory
      // sorts ASCENDING by height (explicit, see its own comment: several
      // callers depend on it), so on any anchor that has ever exceeded 30
      // records — #MARKET, #PROFILES, #TASKBOARD, #WF, all of them — the
      // chain fallback for EVERY kind was serving the first 30 records the
      // anchor ever saw and could never show anything published since.
      // Same shape as the "assignments grow forever" bug: a bound that looks
      // like a cost cap but is silently a correctness cap.
      const recent = txs.slice(-limit).reverse();
      await Promise.all(recent.map(async ({ tx_hash }) => {
        try {
          const tx = await bc.v2data.fetchTx(tx_hash, { fresh: false });
          if (!tx) return;
          for (const vout of tx.vout || []) {
            if ((vout.value ?? vout.satoshis ?? 1) !== 0) continue;
            const asm = vout.scriptPubKey?.asm || '';
            if (!asm.includes('OP_RETURN')) continue;
            const decoded = bc.v2data._decodeOpReturn?.(asm);
            if (decoded && decoded.includes('|')) {
              records.push({ raw: decoded, txid: tx_hash, time: tx.time || 0, _source: 'chain' });
            }
          }
        } catch {}
      }));
      return { spaces: records, _source: 'chain' };
    }

    // Snapshot age from its own timestamps (generatedAt/updatedAt/publishedAt —
    // seconds or millis, per-indexer historical variance). null = no timestamp.
    const _STALE_AGE_SEC = 24 * 3600;
    const _staleWarned = {};
    function _snapAgeSec(snap) {
      let ts = 0;
      for (const k of ['generatedAt', 'updatedAt', 'publishedAt', 'timestamp']) {
        const v = Number(snap?.[k]) || 0;
        if (v > ts) ts = v;
      }
      if (!ts) return null;
      if (ts > 1e12) ts = Math.floor(ts / 1000);   // millis → seconds
      return Math.max(0, Math.floor(Date.now() / 1000) - ts);
    }

    // Peer light indexers: other tabs that announced themselves at #HOSTS with
    // kind:'light-indexer' (bc.lightIndex.start({announce:true})). The HOST_REG id
    // carries the served snapshot kind: 'light-indexer:<kind>'.
    let _peerCache = { ts: 0, list: [] };
    async function _lightPeers(type) {
      if (Date.now() - _peerCache.ts > 300_000) {
        const found = new Map();
        try {
          const addr = bc.util?.addressFromHashtag?.('#HOSTS');
          if (addr && bc.v2data?.fetchHistoryWithData) {
            const rows = await bc.v2data.fetchHistoryWithData(addr, { fresh: true }).catch(() => []);
            for (const row of rows) {
              const rec = row.op_return || '';
              if (!rec.startsWith('HOST_REG|')) continue;
              // HOST_REG|id|module|kind|operatorAddr|livenessAddr|expiresAt|ts
              const f = rec.split('|');
              if (f[3] !== 'light-indexer' || !f[4]) continue;
              const kind = String(f[1] || '').split(':')[1] || '';
              found.set(f[1] + '@' + f[4], { kind, addr: f[4], ts: Number(f[7]) || row.time || 0 });
            }
          }
        } catch {}
        const me = bc.wallet?.getAddress?.();
        _peerCache = { ts: Date.now(), list: [...found.values()].filter(p => p.addr && p.addr !== me).sort((a, b) => b.ts - a.ts) };
      }
      return _peerCache.list.filter(p => p.kind === type).map(p => p.addr);
    }

    // Actual worker-then-chain fetch (no cache read) — used both for a cold
    // cache miss and for the background revalidation triggered by the SWR path
    // below. Always updates _cache on success so subsequent stale reads pick up
    // the fresh copy.
    // Shared post-processing for any worker-shaped snapshot (default or geo provider):
    // age honesty (_stale flag) + optimistic-render background BC_SNAP1 verify.
    function _markWorker(result, type, resHeaders) {
      // Age honesty: a worker 200 is not the same as fresh data. A snapshot
      // whose own timestamps are older than _STALE_AGE_SEC gets flagged
      // _stale — an abandoned indexer must not masquerade as live forever.
      const age = _snapAgeSec(result);

      // The server knows each kind's real cadence; this file only knows one
      // flat 24h number. When public-index-api ships its own verdict
      // (x-bc-stale, added 2026-08-01 after two indexers sat dead for 5 and 16
      // days without anyone noticing), prefer it — it flags a games lobby
      // frozen for 90 minutes, which 24h never would, and it does NOT flag a
      // DNS registry that is simply quiet.
      //
      // The 24h rule below stays as the floor: an older server, or a peer
      // light-indexer, sends no such header, and "no header" must not read as
      // "fresh".
      try {
        const hdr = resHeaders?.get?.('x-bc-stale');
        if (hdr === 'true') {
          const hAge = Number(resHeaders.get('x-bc-age-sec'));
          result._stale = true;
          result._staleAgeSec = Number.isFinite(hAge) ? hAge : (age ?? 0);
          result._staleSource = 'server';
          try { window.dispatchEvent(new CustomEvent('bc:data:stale', { detail: { type, ageSec: result._staleAgeSec, source: 'server' } })); } catch {}
          if (!_staleWarned[type]) {
            _staleWarned[type] = true;
            console.warn(`[bc.data] ${type}: indexer says its own data is ${Math.round(result._staleAgeSec / 3600)}h old and past this kind's threshold`);
          }
        }
      } catch {}

      if (age != null && age > _STALE_AGE_SEC) {
        result._stale = true;
        result._staleAgeSec = age;
        try { window.dispatchEvent(new CustomEvent('bc:data:stale', { detail: { type, ageSec: age } })); } catch {}
        if (!_staleWarned[type]) {
          _staleWarned[type] = true;
          console.warn(`[bc.data] worker snapshot ${type} is ${Math.round(age / 3600)}h old — marked _stale (indexer down?)`);
        }
      }
      // Optimistic render, verify async: signed snapshots (BC_SNAP1) are checked
      // in the background — a bad signature flags the provider without slowing
      // the hot path. Unsigned snapshots (legacy indexers) pass through as before.
      if (result.sig && bc.net?.verifySnapshotSig) {
        bc.net.verifySnapshotSig(result).then(v => {
          if (v.present && !v.ok) {
            console.warn(`[bc.data] snapshot ${type} SIGNATURE FAIL (${v.error}) — provider suspect`);
            try { window.dispatchEvent(new CustomEvent('bc:data:sig-fail', { detail: { type, error: v.error } })); } catch {}
          }
        }).catch(() => {});
      }
      return result;
    }

    async function _fetchFresh(type, opts, cacheKey) {
      let result = null;
      const extra = opts.geo2 ? `?geo2=${encodeURIComponent(opts.geo2)}` : '';

      // Step 0 (plan Part D): regional geo-sharded indexer. When the caller
      // supplied a geohash and a discovered provider declares a matching
      // #geo_<prefix> anchor, that provider is tried FIRST — it scans a small
      // regional shard, so it's fresher/cheaper for map views. Any failure
      // falls straight through to the default worker: regional is an
      // accelerator, never the only source.
      if (opts.geo && bc.net?.getIndexProviderFor) {
        let gp = null;
        try { gp = bc.net.getIndexProviderFor(type, opts.geo); } catch {}
        if (gp?.url && !gp.builtin) {
          try {
            result = await _workerFetch(type, extra, gp.url.replace(/\/+$/, '') + '/public-index/snapshot/');
            if (result) {
              result._source = 'geo-worker'; result._provider = gp.id; result._geoPrefix = opts.geo;
              _markWorker(result, type, result._resHeaders);
              bc.net?.reportResult?.(gp.id, true);
            }
          } catch (err) {
            bc.net?.reportResult?.(gp.id, false);
            console.warn(`[bc.data] geo provider ${gp.id} (${type}) ${err?.message || 'fail'} → default worker`);
            result = null;
          }
        }
      }

      // Step 1: failover ladder across up to 3 non-blacklisted, non-degraded
      // index providers (H1.1 — round-2 plan G1-1): per-kind pin → global
      // primary → next verified/unknown (bc.net.indexCandidates). A dead pin
      // used to pay the full 3.5s timeout on EVERY call and a second verified
      // provider was never tried; now it is, and a provider failing 3× in a
      // row is parked for 5 min (bc.net circuit breaker) so later calls skip
      // straight past it instead of re-paying its timeout.
      if (!result) {
        const candidates = bc.net?.indexCandidates
          ? bc.net.indexCandidates(type)
          : [bc.net?.getProvider?.('index')].filter(Boolean);
        for (const prov of candidates) {
          try {
            const base = String(prov.url || '').replace(/\/+$/, '') + '/public-index/snapshot/';
            const r = await _workerFetch(type, extra, base);
            if (r) {
              // F8 (аудит Flows 2026-09-19): состояние снимка workflows проверяется ДО того, как оно возвращено и закэшировано. Подпись состояния (sig2) не сошлась —
              // провайдер подозрителен, снимок отбрасывается, идём к следующему. Провайдер из реестра (не встроенный) без подписи состояния в цепочку не допускается.
              if (type === 'workflows') {
                const v2 = bc.net?.verifySnapshotSig2 ? await bc.net.verifySnapshotSig2(r, prov.operatorAddr).catch(() => ({ present: false })) : { present: false };
                if (v2.present && !v2.ok) {
                  console.warn(`[bc.data] workflows via ${prov.id}: STATE SIGNATURE FAIL (${v2.error}) — snapshot discarded`);
                  try { window.dispatchEvent(new CustomEvent('bc:data:sig-fail', { detail: { type, error: v2.error, provider: prov.id } })); } catch {}
                  bc.net?.reportResult?.(prov.id, false);
                  continue;
                }
                if (!v2.present && !prov.builtin) { bc.net?.reportResult?.(prov.id, false); console.warn(`[bc.data] workflows via ${prov.id}: no state signature from a non-builtin provider — skipped`); continue; }
                r._stateAttested = !!(v2.present && v2.ok); if (v2.ok) r._stateSigner = v2.addr;
                // Задача B follow-up (сценарий d, 2026-09-22) — sig2 доказывает только
                // «подписано тем же ключом, что в собственной регистрации провайдера»,
                // не честность содержимого. Фоновая (не блокирует эту отдачу) выборочная
                // сверка терминальных статусов с реальными WF_RUN-крошками на цепи —
                // только для НЕ-встроенных провайдеров (тот же порог, что и выше по sig2).
                if (!prov.builtin && bc.net?.verifyRunsSample) {
                  Promise.resolve(bc.net.verifyRunsSample(r, { sampleN: 2 })).then(v => {
                    if (v && !v.ok) {
                      console.warn(`[bc.data] workflows via ${prov.id}: RUNS SAMPLE MISMATCH — ${JSON.stringify(v.mismatches).slice(0, 300)}`);
                      try { window.dispatchEvent(new CustomEvent('bc:data:sig-fail', { detail: { type, error: 'runs sample mismatch', provider: prov.id } })); } catch {}
                      bc.net?.reportResult?.(prov.id, false);
                    }
                  }).catch(() => {});
                }
              }
              result = r;
              result._source = 'worker';
              result._provider = prov.id;
              _markWorker(result, type, result._resHeaders);
              bc.net?.reportResult?.(prov.id, true);
              break;
            }
          } catch (err) {
            bc.net?.reportResult?.(prov.id, false);
            const reason = err?.name === 'AbortError' ? `timeout(${_WORKER_TIMEOUT}ms)` : (err?.message || 'fail');
            console.warn(`[bc.data] worker ${type} via ${prov.id} ${reason} → next candidate`);
          }
        }
        if (!result) console.warn(`[bc.data] worker ${type}: all ${candidates.length} candidate(s) failed → peer/chain fallback`);
      }

      // Step 2: peer light indexers over UMS — faster than a cold chain scan,
      // still verifiable (every served item carries a txid). Normalized to the
      // chain-fallback shape ({spaces:[{raw,txid,time}]}) so consumers that
      // already branch on «not a worker snapshot» keep working unchanged.
      if (!result && bc.ws?.connected && bc.lightIndex?.fetchFromPeer) {
        try {
          const peers = await _lightPeers(type);
          for (const peer of peers.slice(0, 2)) {
            const snap = await bc.lightIndex.fetchFromPeer(peer, type, { timeout: 4000 }).catch(() => null);
            const items = Array.isArray(snap?.items) ? snap.items : [];
            if (items.length) {
              result = {
                spaces: items.map(i => ({ raw: i.record, txid: i.txid, time: i.ts || 0 })),
                _source: 'peer', _peer: peer, generatedAt: snap.generatedAt || 0,
              };
              console.log(`[bc.data] ${type} ← peer light-indexer ${String(peer).slice(0, 10)}… (${items.length} items)`);
              break;
            }
          }
        } catch {}
      }

      // Step 3: chain fallback
      if (!result) {
        result = await _chainFetch(type, opts).catch(() => null);
      }

      if (result) _cache[cacheKey] = { ts: Date.now(), data: result };
      return result;
    }

    bc.data = {
      // Fetch data: worker first (short timeout), then blockchain fallback.
      // type: 'profiles' | 'market' | 'apps' | 'agents' | 'taskboard' | 'mindmap'
      // opts: { force, limit, geo2, geo }
      //   geo: viewport geohash (any precision) — routes through a discovered
      //   regional #geo_<prefix> indexer when one covers it (plan Part D),
      //   with automatic fallback to the default provider chain.
      //
      // Stale-while-revalidate: once the 90s TTL lapses, callers no longer block
      // on a fresh worker+chain round-trip. Instead the last-known-good copy is
      // returned immediately (tagged _stale) and a background refresh updates
      // _cache for the next call. Pass {force:true} to opt out and wait for a
      // guaranteed-fresh read (docs/optimization-plan.md § 2.4).
      async fetch(type, opts = {}) {
        const cacheKey = type + (opts.geo2 || '') + (opts.geo ? '@' + opts.geo : '');
        const cached = _cache[cacheKey];
        const isFresh = !!cached && (Date.now() - cached.ts < _TTL);

        if (!opts.force && isFresh) {
          return { ...cached.data, _fromCache: true };
        }

        if (!opts.force && cached) {
          // Stale but present: serve it now, revalidate in the background
          // (de-duplicated per cacheKey so concurrent callers don't pile up
          // redundant worker/chain fetches).
          if (!_refreshing[cacheKey]) {
            _refreshing[cacheKey] = _fetchFresh(type, opts, cacheKey)
              .catch(() => {})
              .finally(() => { delete _refreshing[cacheKey]; });
          }
          return { ...cached.data, _fromCache: true, _stale: true };
        }

        // Cold cache (or force:true): no stale copy to serve — block on a real fetch.
        return _fetchFresh(type, opts, cacheKey);
      },

      // Fetch records for a CUSTOM anchor (developer-requested paid-watch, plan D2).
      // A dev publishes to e.g. #myapp and asks an indexer to watch it
      // (bc.net.watchAnchorOnService); those records land in that indexer's
      // snapshot items[]. This reads them back — indexer-accelerated when a
      // serving svc is known, always with a direct chain scan fallback (the
      // anchor is public; the indexer is only an accelerator, never the source).
      // opts: { svc: providerObj|url, kind, limit }
      // → { records: [{raw, txid, time, _source}], anchor, _source }
      async fetchCustom(anchor, opts = {}) {
        const tag = String(anchor || '').trim();
        if (!tag) return { records: [], anchor: '', _source: 'none' };
        const limit = opts.limit || 100;
        // Step 1: indexer acceleration — read the serving indexer's snapshot and
        // filter items[] by this anchor (the records it agreed to watch).
        const svcUrl = typeof opts.svc === 'string' ? opts.svc : (opts.svc?.url || null);
        if (svcUrl) {
          try {
            const base = svcUrl.replace(/\/+$/, '') + '/public-index/snapshot/';
            const kind = opts.kind || opts.svc?.svcId || 'custom';
            const r = await _workerFetch(kind, '', base);
            const items = Array.isArray(r?.items) ? r.items : [];
            const hit = items.filter(i => i.anchor === tag || (Array.isArray(i.anchors) && i.anchors.includes(tag)));
            if (hit.length) return {
              records: hit.slice(0, limit).map(i => ({ raw: i.record, txid: i.txid, time: i.ts || 0, _source: 'worker' })),
              anchor: tag, _source: 'worker',
            };
          } catch {}
        }
        // Step 2: direct chain scan — reliable, indexer-independent. Resolve the
        // anchor address the same way the server does (method B for #tag_/#geo_,
        // djb2 hashtag otherwise; raw address passes through).
        try {
          let addr = null;
          const mTag = /^#tag_([^@\s]+)(?:@([0-9a-z]+))?$/i.exec(tag);
          const mGeo = /^#geo_([0-9b-hjkmnp-z]{1,10})$/i.exec(tag);
          if (/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(tag)) addr = tag;
          else if (mTag) addr = mTag[2] ? bc.util?.tagGeoAnchor?.(mTag[1], mTag[2]) : bc.util?.tagAnchor?.(mTag[1]);
          else if (mGeo) addr = bc.util?.geoAnchor?.(mGeo[1].toLowerCase());
          else addr = bc.util?.addressFromHashtag?.(tag);
          if (!addr) return { records: [], anchor: tag, _source: 'none' };
          const rows = await bc.v2data.fetchHistoryWithData(addr, { fresh: !!opts.force, zeroConf: true }).catch(() => []);
          const records = [];
          for (const row of (rows || [])) {
            const raw = row.op_return || '';
            if (!raw || !raw.includes('|')) continue;
            records.push({ raw, txid: row.tx_hash || row.txid || '', time: row.time || 0, _source: 'chain' });
            if (records.length >= limit) break;
          }
          return { records, anchor: tag, _source: 'chain' };
        } catch { return { records: [], anchor: tag, _source: 'error' }; }
      },

      // Fetch records mentioning #<tag> (map-geo-tag plan § 1.1). Three-step
      // ladder, same shape as everything else in the system:
      //   0. discovered tag-specialized indexer (bc.net.getTagProvider — § 1.7)
      //   1. default worker: market snapshot filtered client-side by tag text
      //   2. chain scan of the DERIVED buckets — tagAnchor(tag) + (with opts.geo)
      //      tagGeoAnchor(tag, geo4) for up to 6 visible cells. Always merged in:
      //      derivation is local, so this works with every indexer offline
      //      («indexer молчит → быстрый скан derived-адресов»).
      // Honest limitation: records published before the tag primitive never paid
      // tag anchors — the chain scan can't see them, only the worker text-filter.
      // opts: { geo: geohash | geohash[], limit, force }
      // → { spaces: [{raw, txid, time, _source}], tag, _source }
      async fetchTag(tag, opts = {}) {
        const t = bc.util?.normalizeTag ? bc.util.normalizeTag(tag) : String(tag || '').toLowerCase().trim();
        if (!t) return { spaces: [], tag: '', _source: 'none' };
        const geos = [...new Set(
          (Array.isArray(opts.geo) ? opts.geo : (opts.geo ? [opts.geo] : []))
            .map(g => String(g || '').toLowerCase().trim().slice(0, 4)).filter(g => g.length >= 2)
        )].slice(0, 6);
        const cacheKey = 'tag:' + t + '@' + geos.join(',');
        const cached = _cache[cacheKey];
        if (!opts.force && cached && (Date.now() - cached.ts < _TTL)) {
          return { ...cached.data, _fromCache: true };
        }

        const limit = opts.limit || 60;
        const seenTx = new Map();  // txid → {raw, txid, time, _source}
        const add = (raw, txid, time, src) => {
          if (!raw || !txid || seenTx.has(txid)) return;
          seenTx.set(txid, { raw, txid, time: Number(time) || 0, _source: src });
        };
        const matches = raw => (bc.util?.extractTags?.(raw, 8) || []).includes(t);
        let source = 'chain';

        // Step 0: discovered tag provider (generic-indexer snapshot shape: items[])
        const _tp = bc.net?.getTagProvider?.(t);
        try {
          if (_tp?.url) {
            const url = _tp.url.replace(/\/+$/, '') + '/public-index/snapshot/' + (_tp.kind || 'custom');
            const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
            if (r.ok) {
              bc.net?.reportResult?.(_tp.id, true);
              const snap = await r.json();
              let hit = 0;
              for (const it of (snap?.items || [])) {
                if (it?.record && matches(it.record)) { add(it.record, it.txid, it.ts, 'tag-provider'); hit++; }
              }
              if (hit) source = 'tag-provider';
            } else bc.net?.reportResult?.(_tp.id, false);
          }
        } catch { bc.net?.reportResult?.(_tp?.id, false); }

        // Step 1: default worker — market snapshot, client-side text filter
        if (source === 'chain') {
          try {
            const d = await bc.data.fetch('market', { limit: 200 });
            const rows = [
              ...(Array.isArray(d?.tasks) ? d.tasks : []),
              ...(Array.isArray(d?.gp) ? d.gp : []),
              ...(Array.isArray(d?.spaces) ? d.spaces : []),
            ];
            let hit = 0;
            for (const r of rows) {
              const raw = r?.raw || r?.body || '';
              if (raw && matches(raw)) { add(raw, r.txid, r.ts || r.time, 'worker'); hit++; }
            }
            if (hit) source = d?._source || 'worker';
          } catch {}
        }

        // Step 2: chain scan of derived buckets — always merged in (authoritative)
        try {
          const addrs = [];
          const ga = await bc.util?.tagAnchor?.(t);
          if (ga) addrs.push(ga);
          for (const g of geos) {
            const a = await bc.util?.tagGeoAnchor?.(t, g);
            if (a && !addrs.includes(a)) addrs.push(a);
          }
          await Promise.all(addrs.map(async (addr) => {
            // zeroConf: a tag view is user-initiated and rare, and «я только что
            // запостил с #тегом — кликнул тег — вижу свой пост» needs mempool
            // visibility (verified on mainnet 2026-07-10: WOC /history excludes
            // 0-conf, /unconfirmed/history has it immediately).
            const rows = await bc.v2data.fetchHistoryWithData(addr, { zeroConf: true }).catch(() => []);
            for (const row of rows) {
              if (row?.op_return && row.op_return.includes('|')) add(row.op_return, row.tx_hash, row.time, 'chain');
            }
          }));
        } catch {}

        const spaces = [...seenTx.values()].sort((a, b) => (b.time || 0) - (a.time || 0)).slice(0, limit);
        const result = { spaces, tag: t, _source: source };
        _cache[cacheKey] = { ts: Date.now(), data: result };
        return result;
      },

      invalidate(type) {
        const key = type || '';
        Object.keys(_cache).forEach(k => { if (!key || k.startsWith(key)) delete _cache[k]; });
      },

      // Фаза A5 (product-improvement-master-plan.md): per-wfId detail —
      // worker-first for a SPECIFIC workflow's full run-history (steps[],
      // actorSteps, assignments), not just the retention-compacted catalogue
      // entry `fetch('workflows')` gives you. Backed by workflows-detail-
      // server.mjs's GET /public-index/workflow/<wfId>. Never throws (returns
      // null) — callers (mindmap.js Run panel) fall back to chain scan.
      // 30s cache: a Run panel polling one open workflow shouldn't re-hit the
      // worker every render, but should notice a fresh WF_RUN reasonably fast.
      async fetchWorkflowDetail(wfId, opts = {}) {
        if (!wfId) return null;
        const cacheKey = 'wfdetail:' + wfId;
        const cached = _cache[cacheKey];
        if (!opts.force && cached && (Date.now() - cached.ts < 30_000)) return { ...cached.data, _fromCache: true };
        // Same failover ladder as _fetchFresh (H1.1): try up to 3 candidate
        // index providers for 'workflows' before giving up to stale-cache/null.
        const candidates = bc.net?.indexCandidates
          ? bc.net.indexCandidates('workflows')
          : [bc.net?.getProvider?.('index')].filter(Boolean);
        for (const prov of candidates) {
          try {
            const base = String(prov.url || '').replace(/\/+$/, '') + '/public-index/workflow/';
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(new Error('timeout')), _WORKER_TIMEOUT) : null;
            try {
              const resp = await fetch(base + encodeURIComponent(wfId), { cache: 'no-store', signal: ctrl?.signal });
              if (!resp.ok) throw new Error('HTTP ' + resp.status);
              const data = await resp.json();
              // F8: detail подписан (BC_DETAIL1) — подмена содержимого ловится; неподписанный detail принимается только от встроенного провайдера (прежний сервер)
              const dv = bc.net?.verifyDetailSig ? await bc.net.verifyDetailSig(data, prov.operatorAddr).catch(() => ({ present: false })) : { present: false };
              if ((dv.present && !dv.ok) || (!dv.present && !prov.builtin)) throw new Error('detail signature: ' + (dv.error || 'missing'));
              if (!dv.present) data._unsigned = true;
              bc.net?.reportResult?.(prov.id, true);
              _cache[cacheKey] = { ts: Date.now(), data };
              return data;
            } finally { if (timer) clearTimeout(timer); }
          } catch {
            bc.net?.reportResult?.(prov.id, false);
          }
        }
        return cached ? { ...cached.data, _fromCache: true, _stale: true } : null;
      },
    };
  }

if (!bc.dns) {
    const _DNS_CACHE    = {};
    const _DNS_TTL      = 120_000;  // 2 min
    const _DNS_FEED_TAG = '#DNS';   // global discovery feed

    // names:begin — the rules of .bit names; gen-core-mirrors.mjs copies this block to infra/lib/dns-core.cjs, so the index decides the same way.
    function _normDns(name) {
      return String(name || '').toLowerCase().trim().replace(/\.bit$/, '');
    }

    // Parse a single DN| record string
    function _parseDN(raw, txid, blockHeight, status) {
      if (!raw?.startsWith('DN|')) return null;
      const p = raw.split('|');
      const sub = (p[1] || '').toUpperCase();
      const base = { subtype: sub, name: _normDns(p[2] || ''), txid: txid || '', blockHeight: Number(blockHeight || 0), status: status || 'confirmed' };
      if (!/^[\p{L}\p{N}._-]{1,64}$/u.test(base.name)) return null;   // what a /d/<name> address can be; anything else is not a name, and must not reach a page
      if (sub === 'REG')   return { ...base, ownerAddr: p[3]||'', targetType: p[4]||'', targetRef: p[5]||'', iconRef: p[6]||'', createdAt: Number(p[7]||0), expiresAt: Number(p[8]||0) };
      if (sub === 'UPD')   return { ...base, ownerAddr: p[3]||'', targetType: p[4]||'', targetRef: p[5]||'', iconRef: p[6]||'', timestamp: Number(p[7]||0) };
      if (sub === 'RENEW') return { ...base, ownerAddr: p[3]||'', newExpiresAt: Number(p[4]||0), timestamp: Number(p[5]||0) };
      if (sub === 'XFER')  return { ...base, fromAddr: p[3]||'', toAddr: p[4]||'', priceSats: Number(p[5]||0), timestamp: Number(p[6]||0) };
      if (sub === 'SELL')  return { ...base, ownerAddr: p[3]||'', priceSats: Number(p[4]||0), until: Number(p[5]||0), timestamp: Number(p[6]||0) };
      if (sub === 'BIND')  return { ...base, ownerAddr: p[3]||'', origin: p[4]||'', appId: p[5]||'', timestamp: Number(p[6]||0) };
      if (sub === 'BUY')   return { ...base, buyerAddr: p[3]||'', priceSats: Number(p[4]||0), timestamp: Number(p[5]||0) };
      if (sub === 'NOTICE') return { ...base, kind: p[3]||'', deadline: Number(p[4]||0), timestamp: Number(p[5]||0) };
      if (sub === 'IDX')   return { ...base, stateTxid: p[3]||'', ownerAddr: p[4]||'', expiresAt: Number(p[5]||0), targetType: p[6]||'', targetRef: p[7]||'', timestamp: Number(p[8]||0) };
      return null;
    }

    /**
     * Whose a name is. records: everything written at its address, as _parseDN gives it, each with `signer`: the address PROVEN to have signed the
     * transaction (bc.txEnvelope.provenSender, infra/lib/tx-sender.mjs), '' = nobody can be named. A record counts only if the address it speaks
     * for signed it and owned the name at that moment. Until 2026-12-31 the text alone was believed, and one record by anybody took any name.
     *
     * DN|BIND ties a name to the certificate of an app (nft-core.js), for good: from then on whoever holds that NFT owns the name, so one purchase
     * hands over both. A tied name cannot be transferred or sold by itself and its time cannot be shortened; it comes loose only by running out.
     *
     * Time is the time of the block, never the one written in the record. What the caller has to look up comes back in `need`; ask again with it:
     *   timeOf(height) → seconds     certOf(origin) → { appId, at(height) → holder when that block was over; at(0) → now } | null = no such certificate
     */
    function _foldDN(name, records, { now = Math.floor(Date.now() / 1000), timeOf = () => undefined, certOf = () => undefined } = {}) {
      const s = { name: _normDns(name), owner: '', bound: null, targetType: '', targetRef: '', iconRef: '', createdAt: 0, expiresAt: 0, txid: '', sale: null, notices: [], blockHeight: 0, confirmed: true };
      const heights = new Set(), certs = new Set(), at = r => (r.blockHeight > 0 ? r.blockHeight : Infinity), ts = r => r.createdAt || r.timestamp || 0;   // not in a block yet = after everything that is
      const cert = o => { const c = certOf(o); if (c === undefined) certs.add(o); return c || null; }, holder = h => (s.bound ? cert(s.bound.origin)?.at(h) || '' : s.owner);
      const over = r => { if (!(s.expiresAt > 0)) return false; if (!(r.blockHeight > 0)) return s.expiresAt < now; const t = timeOf(r.blockHeight); if (t === undefined) heights.add(r.blockHeight); return s.expiresAt < t; };
      const order = (records || []).filter(r => r?.name === s.name).sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)) || ts(a) - ts(b) || (a.txid < b.txid ? -1 : 1));
      for (const r of order) {
        if (r.subtype === 'NOTICE') { s.notices.push(r); continue; }
        if (r.signer === undefined) throw new Error('who signed ' + r.txid + ' is not known');
        const who = r.signer, h = Math.max(0, r.blockHeight); if (!who || who !== (r.fromAddr || r.ownerAddr)) continue;
        const mine = holder(h) === who;
        if (r.subtype === 'REG') {
          if (!(r.expiresAt > 0) || (s.owner && !mine && !over(r))) continue;                      // free, one's own, or its time is over
          if (!mine) { s.bound = null; s.sale = null; s.expiresAt = 0; }
          s.owner = who; s.targetType = r.targetType; s.targetRef = r.targetRef; s.iconRef = r.iconRef; s.createdAt = r.createdAt; s.expiresAt = Math.max(s.expiresAt, r.expiresAt);
        } else if (!mine) continue;
        else if (r.subtype === 'UPD') { s.targetType = r.targetType || s.targetType; s.targetRef = r.targetRef || s.targetRef; s.iconRef = r.iconRef || s.iconRef; }
        else if (r.subtype === 'RENEW') s.expiresAt = Math.max(s.expiresAt, r.newExpiresAt || 0);
        else if (s.bound) continue;
        else if (r.subtype === 'SELL') { s.sale = r; continue; }
        else if (r.subtype === 'XFER') { if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(r.toAddr)) continue; s.owner = r.toAddr; s.sale = null; }
        else if (r.subtype === 'BIND') {
          const c = cert(r.origin); if (!c || c.appId !== r.appId || c.at(h) !== who) continue;       // only to a certificate one holds
          s.bound = { origin: r.origin, appId: r.appId, txid: r.txid, confirmed: h > 0 }; s.targetType = 'app'; s.targetRef = r.appId; s.sale = null;
        } else continue;
        s.txid = r.txid; s.blockHeight = Math.max(s.blockHeight, h); s.confirmed = s.confirmed && h > 0;
      }
      if (s.bound) s.owner = holder(0) || s.owner;
      return { ...s, need: { heights: [...heights], certs: [...certs] } };
    }
    // names:end

    // One name as the chain has it → the state, or null when something could not be read: then nobody may say that the name is free or whose it is.
    const _dnsHex = async t => await bc.v2data.fetchTxHex(t).catch(() => null) || (await bc.v2data.fetchBulkHex?.([t]).catch(() => null))?.[t] || null;
    const _blockTimes = new Map();   // height → seconds; a block does not change
    async function _nameFromChain(name, addr) {
      const path = '/address/' + addr, records = [], certs = new Map();
      const rows = p => { const l = Array.isArray(p) ? p : p?.result; if (p !== null && !Array.isArray(l)) throw new Error('no list'); return l || []; };   // null = 404: nothing was ever written there
      const list = await bc.v2data.wocGet(path + '/confirmed/history?height=0&limit=1000', { fresh: true }).then(rows).catch(() => bc.v2data.wocGet(path + '/history', { fresh: true }).then(rows)).catch(() => null);
      if (!list) return null;
      const mined = [...new Map(list.filter(r => r.height > 0).map(r => [r.tx_hash || r.txid, r.height]))]; if (mined.length > 120) return null;   // somebody floods it: the index has read them all
      const all = await Promise.all(mined.map(async ([txid, height]) => {
        const hex = await _dnsHex(txid), tx = hex && await bc.txEnvelope.parse({ rawtx: hex }); if (!tx?.ok || tx.txid !== txid) return false;
        const rec = _parseDN(tx.records.map(x => String(x.record || '')).find(t => /^[A-Z_][A-Z0-9_]*\|/.test(t)), txid, height, 'confirmed'); if (!rec) return true;
        try { rec.signer = await bc.txEnvelope.provenSender(hex) || ''; } catch { return false; }
        records.push(rec); return true;
      }));
      if (all.includes(false)) return null;
      for (let i = 0; i < 12; i++) {
        const s = _foldDN(name, records, { timeOf: h => _blockTimes.get(h), certOf: o => certs.get(o) }); if (!s.need.heights.length && !s.need.certs.length) return s;
        try {
          await Promise.all([...s.need.heights.map(async h => _blockTimes.set(h, await bc.spv.blockTime(h))),
            ...s.need.certs.map(async o => certs.set(o, await bc.appStore.certificate(records.find(r => r.origin === o).appId, o)))]);
        } catch { return null; }
      }
      return null;
    }

    bc.dns = {
      normalize: _normDns,

      // Compute domain anchor address (two-level XPUB from sha256)
      async anchor(name) {
        const n = _normDns(name);
        if (!n) return null;
        return bc.util?.dnsAnchor?.(n) || null;
      },

      // Global DNS discovery feed anchor
      globalFeed() {
        return bc.util?.addressFromHashtag?.(_DNS_FEED_TAG) || null;
      },

      // Resolve a DNS name:
      //   1. Worker snapshot (bc.data, 15s timeout) — fast; chainOnly leaves it out
      //   2. Blockchain scan of domain anchor — authoritative, always runs
      //   Chain result wins if it knows an owner. When the chain could not be read and the index does not know the name either, the status is
      //   UNKNOWN: neither "free" nor "taken".
      async resolve(name, opts = {}) {
        const n = _normDns(name);
        if (!n) return null;
        const ck = 'dns:' + n;
        if (!opts.force && _DNS_CACHE[ck] && Date.now() - _DNS_CACHE[ck].ts < _DNS_TTL) {
          return _DNS_CACHE[ck].data;
        }

        // 1. Worker snapshot (fast path)
        let workerState = null;
        if (!opts.chainOnly) try {
          const snap = await bc.data?.fetch('dns', { force: !!opts.force });
          const d = snap?.domains && Object.hasOwn(snap.domains, n) ? snap.domains[n] : null;
          if (d) workerState = { ...d, _source: 'worker' };
        } catch {}

        // 2. Blockchain direct scan (authoritative)
        const addr = await this.anchor(n), chain = addr ? await _nameFromChain(n, addr) : null;

        let result;
        if (chain?.owner) {
          // Chain is source of truth
          result = { ...chain, status: chain.expiresAt < Date.now() / 1000 ? 'EXPIRED' : 'ACTIVE', _source: 'chain', _anchor: addr };
          if (result.sale && result.sale.until * 1000 <= Date.now()) result.sale = null;
        } else if (workerState) {
          // Worker fills the gap when chain scan finds nothing (a name registered minutes ago, or a provider that is down).
          // The index says OWNED where the chain path says ACTIVE or EXPIRED: one word for one thing, or callers miss their own name.
          result = workerState.status === 'OWNED' ? { ...workerState, status: workerState.expiresAt > 0 && workerState.expiresAt < Date.now() / 1000 ? 'EXPIRED' : 'ACTIVE' } : workerState;
        } else if (!chain) {
          return { status: 'UNKNOWN', name: n, targetType: '', targetRef: '', confirmed: false, _source: '', _anchor: addr };   // not kept: the next call asks again
        } else {
          result = { status: 'AVAILABLE', name: n, targetType: '', targetRef: '', confirmed: true, _source: 'chain', _anchor: addr };
        }

        _DNS_CACHE[ck] = { ts: Date.now(), data: result };
        return result;
      },

      invalidate(name) {
        if (name) delete _DNS_CACHE['dns:' + _normDns(name)];
        else Object.keys(_DNS_CACHE).forEach(k => delete _DNS_CACHE[k]);
      },

      // Geo anchor: two-level sha256 derivation to avoid djb2 collision (22% on 4-char geohash)
      // Use instead of addressFromHashtag('#geo_' + hash4)
      async geoAnchor(hash) {
        return bc.util?.geoAnchor?.(hash) || null;
      },

      // Get WIF-derived IDX address for fast "my names" lookup
      async _idxAddress() {
        const wif = bc.wallet?.getWif?.();
        if (!wif || !bc.v2keys) return null;
        try { const k = await bc.v2keys.deriveChildKey(wif, ':dns_index'); return k?.address || null; }
        catch { return null; }
      },

      // Build DN|IDX record for owner fast-lookup (mirrors current state to WIF-derived addr)
      _idxRecord(n, regTxidOrRef, ownerAddr, expiresAt, targetType, targetRef) {
        const ts = Math.floor(Date.now() / 1000);
        return `DN|IDX|${n}|${regTxidOrRef}|${ownerAddr}|${expiresAt}|${targetType}|${targetRef}|${ts}`;
      },

      // Queue DN|REG to outbox + DN|IDX to WIF index address
      async register(name, targetType, targetRef, expiryDays = 365, iconRef = '') {
        const n = _normDns(name);
        const ownerAddr = bc.wallet?.getAddress?.();
        if (!n || !ownerAddr) return null;
        const nowTs = Math.floor(Date.now() / 1000);
        const expires = nowTs + expiryDays * 86400;
        const draftId = 'dns_reg_' + Date.now().toString(36);
        const record = `DN|REG|${n}|${ownerAddr}|${targetType}|${targetRef}|${iconRef}|${nowTs}|${expires}`;
        const idxAddr = await this._idxAddress();
        // domain anchor + global feed + WIF index (if available)
        const anchors = [await this.anchor(n), this.globalFeed(), idxAddr].filter(Boolean);
        // IDX mirror record broadcasts to WIF index address only
        const idxRecord = idxAddr ? this._idxRecord(n, draftId, ownerAddr, expires, targetType, targetRef) : null;
        if (idxRecord && idxAddr) {
          // Queue IDX as separate draft chained after REG
          await bc.outbox?.addDraft?.({
            id: draftId + '_idx',
            label: `DNS IDX: ${n}.bit (owner index)`,
            record: idxRecord,
            anchors: [idxAddr],
            source: 'v3-dns',
            meta: { dnsName: n, action: 'idx' },
          });
        }
        return bc.outbox?.addDraft?.({
          id: draftId, label: `DNS Register: ${n}.bit → ${targetType}`,
          record, anchors, source: 'v3-dns',
          meta: { dnsName: n, action: 'register', targetType, targetRef },
        });
      },

      // Queue DN|UPD to outbox (change target, same owner) + IDX mirror
      async update(name, targetType, targetRef, iconRef = '') {
        const n = _normDns(name);
        const ownerAddr = bc.wallet?.getAddress?.();
        if (!n || !ownerAddr) return null;
        const ts = Math.floor(Date.now() / 1000);
        const record = `DN|UPD|${n}|${ownerAddr}|${targetType}|${targetRef}|${iconRef}|${ts}`;
        const idxAddr = await this._idxAddress();
        const anchors = [await this.anchor(n), this.globalFeed()].filter(Boolean);
        this.invalidate(n);
        // IDX mirror on update (no expiresAt change, use 0)
        if (idxAddr) {
          await bc.outbox?.addDraft?.({
            id: 'dns_upd_idx_' + Date.now().toString(36),
            label: `DNS IDX update: ${n}.bit`,
            record: this._idxRecord(n, '', ownerAddr, 0, targetType, targetRef),
            anchors: [idxAddr], source: 'v3-dns', meta: { dnsName: n, action: 'idx' },
          });
        }
        return bc.outbox?.addDraft?.({
          id: 'dns_upd_' + Date.now().toString(36),
          label: `DNS Update: ${n}.bit → ${targetType}`,
          record, anchors, source: 'v3-dns',
          meta: { dnsName: n, action: 'update', targetType, targetRef },
        });
      },

      // Queue DN|RENEW to outbox
      async renew(name, days = 365) {
        const n = _normDns(name);
        const ownerAddr = bc.wallet?.getAddress?.();
        if (!n || !ownerAddr) return null;
        const ts = Math.floor(Date.now() / 1000);
        const newExpires = ts + days * 86400;
        const record = `DN|RENEW|${n}|${ownerAddr}|${newExpires}|${ts}`;
        const anchors = [await this.anchor(n), this.globalFeed()].filter(Boolean);
        return bc.outbox?.addDraft?.({
          id: 'dns_renew_' + Date.now().toString(36),
          label: `DNS Renew: ${n}.bit (+${days}d)`,
          record, anchors, source: 'v3-dns',
          meta: { dnsName: n, action: 'renew' },
        });
      },

      async _notBound(n) {
        if ((await this.resolve(n))?.bound) throw new Error(`${n}.bit goes with the certificate of its app: sell or send the certificate, the name moves with it`);
      },

      // Queue DN|BIND — from then on the name belongs to whoever holds the certificate `origin` of the app (see _foldDN). It cannot be undone.
      async bind(name, origin, appId) {
        const n = _normDns(name), me = bc.wallet?.getAddress?.();
        if (!n || !me) throw new Error('Connect a wallet first');
        const s = await this.resolve(n, { force: true });
        if (s.status === 'UNKNOWN') throw new Error('It could not be checked whose name this is. Try again in a minute.');
        if (s.bound) throw new Error(`${n}.bit already goes with a certificate`);
        if (s.status !== 'ACTIVE' || s.owner !== me) throw new Error(`This wallet does not own ${n}.bit`);
        const c = await bc.appStore.certificate(appId, origin); if (!c || c.at(0) !== me) throw new Error('This wallet does not hold the certificate of the app');
        this.invalidate(n);
        return bc.outbox.addDraft({
          id: 'dns_bind_' + Date.now().toString(36), label: `${n}.bit goes with the app from now on: whoever holds its certificate owns the name`,
          record: `DN|BIND|${n}|${me}|${origin}|${appId}|${Math.floor(Date.now() / 1000)}`, anchors: [await this.anchor(n), this.globalFeed()].filter(Boolean),
          source: 'v3-dns', step: 'dns:bind', meta: { dnsName: n, action: 'bind', origin, appId, agentHold: true },
        });
      },

      // Queue DN|SELL — list name for sale
      async sell(name, priceSats, days = 30) {
        const n = _normDns(name);
        const ownerAddr = bc.wallet?.getAddress?.();
        if (!n || !ownerAddr || !priceSats) return null;
        const ts = Math.floor(Date.now() / 1000);
        const until = ts + days * 86400;
        await this._notBound(n);
        const record = `DN|SELL|${n}|${ownerAddr}|${priceSats}|${until}|${ts}`;
        const anchors = [await this.anchor(n), this.globalFeed()].filter(Boolean);
        return bc.outbox?.addDraft?.({
          id: 'dns_sell_' + Date.now().toString(36),
          label: `DNS Sell: ${n}.bit for ${priceSats} sats`,
          record, anchors, source: 'v3-dns',
          meta: { dnsName: n, action: 'sell', priceSats },
        });
      },

      // Queue DN|XFER — direct transfer to new owner (gift or after payment)
      async transfer(name, toAddr) {
        const n = _normDns(name);
        const ownerAddr = bc.wallet?.getAddress?.();
        if (!n || !ownerAddr || !toAddr) return null;
        const ts = Math.floor(Date.now() / 1000);
        await this._notBound(n);
        const record = `DN|XFER|${n}|${ownerAddr}|${toAddr}|0|${ts}`;
        const anchors = [await this.anchor(n), this.globalFeed()].filter(Boolean);
        this.invalidate(n);
        return bc.outbox?.addDraft?.({
          id: 'dns_xfer_' + Date.now().toString(36),
          label: `DNS Transfer: ${n}.bit → ${toAddr.slice(0,12)}…`,
          record, anchors, source: 'v3-dns',
          meta: { dnsName: n, action: 'transfer', toAddr },
        });
      },

      // Buy name during AUCTION period — new DN|REG + optional payout to old owner
      async buyAuction(name, targetType, targetRef, expiryDays = 365, oldOwnerAddr = '', priceSats = 0) {
        const n = _normDns(name);
        const buyerAddr = bc.wallet?.getAddress?.();
        if (!n || !buyerAddr) return null;
        const s = await this.resolve(n, { force: true });   // money goes out first: not for a name that was renewed or taken meanwhile
        if (s.status === 'UNKNOWN') throw new Error('It could not be checked whether the name is still free. Try again in a minute.');
        if (s.status === 'ACTIVE') throw new Error(`${n}.bit is taken: it was renewed or registered`);
        // Pay old owner (payout_intent)
        if (oldOwnerAddr && priceSats > 0) {
          await bc.outbox?.addDraft?.({
            id: 'dns_pay_' + Date.now().toString(36),
            label: `Auction payment: ${n}.bit (${priceSats} sats to prev owner)`,
            type: 'payout_intent',
            source: 'v3-dns',
            meta: { to_addr: oldOwnerAddr, amount_sats: priceSats, action: 'dns_auction_pay', dnsName: n },
          });
        }
        // New DN|REG (takes ownership since old one expired)
        return this.register(n, targetType, targetRef, expiryDays);
      },

      // Route to the correct module based on targetType
      navigate(state, ctx) {
        if (!state || !state.targetRef) return false;
        const nav = ctx?.navigate || window.__v3?.nav;
        const { targetType, targetRef } = state;
        if (targetType === 'manifest' && /^[0-9a-f]{64}$/i.test(targetRef)) {
          window.open('/liquid_fast?tx=' + encodeURIComponent(targetRef), '_blank', 'noopener');
        } else if (targetType === 'profile') {
          if (nav) nav('profile', [targetRef]); else window.__v3?.nav?.('profile');
        } else if (targetType === 'task') {
          if (nav) nav('taskboard', [targetRef]); else window.__v3?.nav?.('taskboard');
        } else if (targetType === 'board') {
          if (nav) nav('mindmap', [targetRef]); else window.__v3?.nav?.('mindmap');
        } else if (targetType === 'social') {
          if (nav) nav('social', [targetRef]); else window.__v3?.nav?.('social');
        } else if (targetType === 'agent') {
          if (nav) nav('run-agent', [targetRef]); else window.__v3?.nav?.('run-agent');
        } else if (targetType === 'contract') {
          // P2.7 (2026-08-05) — a readable name for a live contract instance.
          // targetRef takes either form, because both are things a user
          // plausibly has in hand:
          //   "SealedAuction/<txid>"  — the module's own deep-link shape, opens
          //                             straight into that contract's instance
          //   "<txid>"                — just the instance genesis, which is what
          //                             an explorer or a copied field gives you.
          // The bare-txid case is deliberately routed through /e/, NOT guessed
          // at here: resolving a txid to its contract name needs a chain read,
          // navigate() is synchronous, and inventing a name would open the
          // wrong contract's view. /e/ already does that lookup properly (it
          // learned SC| in the same change).
          const slash = targetRef.indexOf('/');
          if (slash > 0) {
            const name = targetRef.slice(0, slash);
            const inst = targetRef.slice(slash + 1);
            if (nav) nav('contracts', [name, inst]); else window.__v3?.nav?.('contracts');
          } else if (/^[0-9a-f]{64}$/i.test(targetRef)) {
            // shell exposes the /e/ resolver as __v3.openEntity (it reads the
            // record and routes by type). Fall back to a real /e/ navigation
            // only if the shell is older than this change.
            if (window.__v3?.openEntity) window.__v3.openEntity(targetRef);
            else window.location.href = '/e/' + targetRef;
          } else {
            if (nav) nav('contracts', [targetRef]); else window.__v3?.nav?.('contracts');
          }
        } else if (targetType === 'workflow') {
          // D1 (workflow-layer-audit plan) — a human-readable name for a
          // published headless workflow: targetRef is the MM_WF publish txid
          // (64 hex) → the read-only process-proof timeline (no wallet needed).
          if (nav) nav('wf-proof', [targetRef]); else window.__v3?.nav?.('wf-proof');
        } else if (targetType === 'tag') {
          // /d/gas-station → discover tag-view: the paid, root-pretty URL for a tag
          if (nav) nav('discover', ['tag', targetRef]); else window.__v3?.nav?.('discover');
        } else if (targetType === 'app') {
          if (nav) nav('app-' + targetRef, ctx?.params || []); else window.__v3?.nav?.('app-' + targetRef);
        } else if (targetType === 'url') {
          // External redirect — any URL
          const href = targetRef.startsWith('http') ? targetRef : 'https://' + targetRef;
          window.open(href, '_blank', 'noopener,noreferrer');
        } else if (targetType === 'content' || targetType === 'subscription') {
          // Encrypted content / subscription — open content viewer
          if (nav) nav('content', [targetRef, targetType]);
          else window.__v3?.nav?.('content');
        } else {
          return false;
        }
        return true;
      },
    };
  }

if (!bc.ws) {
    const _UMS_DEFAULT = 'wss://ums.1bitclaw.com';
    // Relay endpoint is resolved per-connect from bc.net (default = _UMS_DEFAULT).
    const _umsUrl = () => { try { return bc.net?.getProviderUrl?.('relay') || _UMS_DEFAULT; } catch { return _UMS_DEFAULT; } };
    const _RECONNECT = 4000;   // ms between reconnect attempts
    const _SEND_TTL  = 8000;   // ms before send times out
    const _MAX_RETRY = 5;      // max reconnect attempts before giving up

    let _sock        = null;
    let _authed      = false;
    let _subs        = new Set();     // subscribed channels
    let _msgCbs      = [];            // onMsg callbacks
    let _txCbs       = [];            // onTxNotify callbacks
    let _anchCbs     = {};            // anchor → [cb]
    let _presenceCbs = [];            // onPresence callbacks (Part D.3)
    let _txPushCbs   = [];            // onTxPush callbacks (H5.1/H5.2, product-gaps-round2-plan.md)
    let _acks        = {};            // msgId → {res,rej,timer}
    let _txPushAcks  = {};            // txid → {res,rej,timer} (TX_PUSH_ACK/_ERR use txid, not msgId)
    let _pendingReq  = {};            // requestType → {res,rej,timer} (generic request/response)
    let _retryCount  = 0;
    let _retryTimer  = null;
    let _dead        = false;         // give up after MAX_RETRY
    let _pendingCreds = null;         // {addr,wif} override (ephemeral/demo identity)

    const _uid = () => Math.random().toString(36).slice(2, 10);

    function _emit(obj) {
      if (_sock?.readyState === 1) { _sock.send(JSON.stringify(obj)); return true; }
      return false;
    }

    function _onMsg(raw) {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'AUTH_OK') {
        _authed = true; _retryCount = 0;
        if (_subs.size) _emit({ type:'SUB', channels:[..._subs] });
        // Consumers that need "authed now" (WF_CATCHUP request, etc.)
        try { window.dispatchEvent(new CustomEvent('bc:ws:authed', { detail: { addr: m.addr } })); } catch {}
      } else if (m.type === 'MSG') {
        _msgCbs.forEach(cb => { try { cb(m.payload !== undefined ? m : m); } catch {} });
        // Unwrap MSG.payload if it contains a typed event (bookstore grant, etc.)
        if (m.payload && typeof m.payload === 'object') {
          _msgCbs.forEach(cb => { try { cb(m.payload); } catch {} });
        }
      } else if (m.type === 'BOARD_EDIT' || m.type === 'BS_GRANT' || m.type === 'BS_BUY'
                 || m.type === 'SCCOND_EVENT' || m.type === 'INSTANCE_EVENT'
                 || m.type === 'DEMO_LOBBY_SNAPSHOT' || m.type === 'DEMO_TABLE_OPEN' || m.type === 'DEMO_TABLE_CLOSE'
                 || m.type === 'CHANNEL_PRESENCE' || m.type === 'CHANNEL_PRESENCE_JOIN' || m.type === 'CHANNEL_PRESENCE_LEAVE') {
        // Board/collaboration events, direct typed messages, Live Demo lobby
        // broadcasts (poker-demo-escrow-plan.md §1.6), and topic-gossip peer
        // discovery (free-posting-mesh-geoshard-plan.md Part B, bc.mesh
        // consumes CHANNEL_PRESENCE*): dispatch to onMsg listeners.
        _msgCbs.forEach(cb => { try { cb(m); } catch {} });
      } else if (m.type === 'ANCHOR_EVENT' || m.type === 'TX_0CONF' || m.type === 'FREE_POST') {
        // FREE_POST (free-posting-mesh-geoshard-plan.md Part A) rides the exact
        // same anchor: channel as ANCHOR_EVENT — a module already doing
        // watchAnchor(addr, cb) for its on-chain feed gets ephemeral envelopes
        // on the same callback for free, distinguished by m.type/m.env.
        _txCbs.forEach(cb => { try { cb(m); } catch {} });
        const cbs = _anchCbs[m.anchor] || [];
        cbs.forEach(cb => { try { cb(m); } catch {} });
      } else if (m.type === 'PRESENCE' || m.type === 'PRESENCE_MAP') {
        // Hierarchical presence (Part D.3): PRESENCE = self-ack/debounced push for
        // one cell ladder; PRESENCE_MAP = bulk per-cell counts for the discover
        // map layer (Phase B). Both land on onPresence consumers.
        _presenceCbs.forEach(cb => { try { cb(m); } catch {} });
      } else if (m.type === 'TX_PUSH') {
        // H5.1/H5.2 (product-gaps-round2-plan.md) — dedicated bus, not folded
        // into onMsg: the payload carries a full rawtx/BEEF, and consumers
        // (Run panel, inbox, wf-proof) decode it via bc.txEnvelope.parse(m)
        // themselves rather than every onMsg listener paying attention to it.
        _txPushCbs.forEach(cb => { try { cb(m); } catch {} });
      } else if (m.type === 'TX_PUSH_ACK') {
        const p = _txPushAcks[m.txid];
        if (p) { clearTimeout(p.t); delete _txPushAcks[m.txid]; p.res(m); }
      } else if (m.type === 'TX_PUSH_ERR') {
        const p = _txPushAcks[m.txid];
        if (p) { clearTimeout(p.t); delete _txPushAcks[m.txid]; p.rej(new Error(m.reason || 'ERR')); }
      } else if (m.type === 'MSG_ACK') {
        const p = _acks[m.msgId];
        if (p) { clearTimeout(p.t); delete _acks[m.msgId]; p.res(m); }
      } else if (m.type === 'MSG_ERR') {
        const p = _acks[m.msgId];
        if (p) { clearTimeout(p.t); delete _acks[m.msgId]; p.rej(new Error(m.reason||'ERR')); }
      } else if (/_(OK|ERR)$/.test(m.type)) {
        // Generic request/response (e.g. AGENT_KEEPER_ADDR → AGENT_KEEPER_ADDR_OK/_ERR)
        const baseType = m.type.replace(/_(OK|ERR)$/, '');
        const p = _pendingReq[baseType];
        if (p) {
          clearTimeout(p.t); delete _pendingReq[baseType];
          if (m.type.endsWith('_OK')) p.res(m); else p.rej(new Error(m.reason || 'ERR'));
        }
      }
    }

    function _scheduleReconnect() {
      if (_dead) return;
      clearTimeout(_retryTimer);
      _retryTimer = setTimeout(() => {
        if (!_dead) bc.ws._connect(_pendingCreds).catch(() => {});
      }, _RECONNECT * Math.min(_retryCount + 1, 4));
    }

    bc.ws = {
      get connected() { return _sock?.readyState === 1 && _authed; },
      get available() { return !_dead; },

      // ── Connect + authenticate ──────────────────────────────────────────
      // creds = {addr, wif} optional override (ephemeral/demo identity,
      // see ephemeralIdentity() in v3-poker.js). Falls back to the
      // connected wallet's identity when omitted.
      // Force-redial the relay (used when bc.net switches provider mid-session).
      _reconnectNow() {
        _dead = false; _retryCount = 0;
        try { if (_sock && (_sock.readyState === 0 || _sock.readyState === 1)) { _sock.onclose = null; _sock.close(); } } catch {}
        _sock = null; _authed = false;
        return bc.ws._connect(_pendingCreds).catch(() => {});
      },
      async _connect(creds) {
        if (creds?.addr && creds?.wif) _pendingCreds = creds;
        if (_sock?.readyState === 0 || _sock?.readyState === 1) {
          if (creds?.addr && creds?.wif) await this._auth(creds.addr, creds.wif);
          return;
        }
        _authed = false;
        try {
          _sock = new WebSocket(_umsUrl() + '/?role=client');
          _sock.onmessage = e => _onMsg(e.data);
          _sock.onerror   = () => {};
          _sock.onclose   = () => {
            _authed = false;
            _retryCount++;
            if (_retryCount >= _MAX_RETRY) {
              _dead = true;
              console.warn('[bc.ws] UMS unreachable after', _MAX_RETRY, 'attempts — using blockchain only');
            } else {
              _scheduleReconnect();
            }
          };
          _sock.onopen = () => {
            _retryCount = 0;
            const addr = _pendingCreds?.addr || bc.wallet?.getAddress?.();
            const wif  = _pendingCreds?.wif  || bc.wallet?.getWif?.();
            if (addr && wif) this._auth(addr, wif);
          };
        } catch (e) {
          _retryCount++;
          _scheduleReconnect();
        }
      },

      // Connect (or re-auth the existing socket) under a given identity —
      // used for ephemeral/demo identities that aren't the active wallet.
      // Note: a single WS connection is authed as one addr at a time;
      // calling this while a wallet session is also active re-auths the
      // shared socket to `addr` (last-auth-wins, documented limitation).
      async connectWith(addr, wif) {
        if (!addr || !wif) return;
        if (_sock?.readyState === 1) { await this._auth(addr, wif); return; }
        await this._connect({ addr, wif });
      },

      async _auth(addr, wif) {
        if (!addr || !wif) return;
        try {
          const ts      = Math.floor(Date.now() / 1000);
          const SDK     = bc.util?.sdk;
          const privKey = SDK?.PrivateKey?.fromWif?.(wif);
          if (!privKey) return;
          const msgHash = SDK.Hash.sha256(addr + ':' + ts);
          const sig     = SDK.ECDSA.sign(new SDK.BigNumber(msgHash), privKey).toDER('hex');
          const pubKey  = privKey.toPublicKey().toDER('hex');
          _emit({ type: 'AUTH', addr, ts, sig, pubKey });
        } catch {}
      },

      // ── Subscribe to channels ───────────────────────────────────────────
      // opts.presence (Part B, opt-in): reveals this session's AUTHed addr to
      // other presence-opted-in co-subscribers of the same anchor: channel —
      // see CHANNEL_PRESENCE/_JOIN/_LEAVE in bc.mesh.
      sub(channels, opts = {}) {
        const arr = Array.isArray(channels) ? channels : [channels];
        arr.forEach(c => _subs.add(c));
        if (this.connected) _emit({ type: 'SUB', channels: arr, ...(opts.presence ? { presence: true } : {}) });
      },

      unsub(channels) {
        const arr = Array.isArray(channels) ? channels : [channels];
        arr.forEach(c => _subs.delete(c));
        if (this.connected) _emit({ type: 'UNSUB', channels: arr });
      },

      // ── Send message to address ─────────────────────────────────────────
      // Always returns a promise. Rejects if WS unavailable (caller must use blockchain fallback)
      async send(toAddr, payload, opts = {}) {
        if (!this.connected) throw new Error('ws:offline');
        const msgId = _uid();
        return new Promise((res, rej) => {
          const t = setTimeout(() => {
            delete _acks[msgId];
            rej(new Error('ws:timeout'));
          }, opts.timeout || _SEND_TTL);
          _acks[msgId] = { res, rej, t };
          _emit({ type: 'MSG', to: toAddr, payload, hint: opts.hint || '', msgId });
        });
      },

      // H5.1/H5.2 (product-gaps-round2-plan.md) — 0-conf envelope: push the
      // rawtx/BEEF a caller just built+broadcast straight to its known
      // audience instead of a hint-only MSG the recipient must then fetch
      // from WOC. `to` is a full prefixed channel ('addr:<addr>' or
      // 'board:<id>'), unlike send()'s bare-address `to` — matches the
      // relay's TX_PUSH case (ums-server.mjs) exactly. Caller decides
      // rawtx vs beef (bc.txEnvelope/BEEF assembly is out of scope here —
      // this is transport only); recipients decode with
      // bc.txEnvelope.parse(msg) themselves.
      async pushTx({ to, rawtx, beef, hint, txid } = {}) {
        if (!this.connected) throw new Error('ws:offline');
        if (!to || !txid || (!rawtx && !beef)) throw new Error('pushTx: to/txid + rawtx|beef required');
        return new Promise((res, rej) => {
          const tmr = setTimeout(() => { delete _txPushAcks[txid]; rej(new Error('ws:timeout')); }, _SEND_TTL);
          _txPushAcks[txid] = { res, rej, t: tmr };
          _emit({ type: 'TX_PUSH', to, rawtx: rawtx || '', beef: beef || '', hint: hint || {}, txid });
        });
      },

      // ── Generic request/response (type → type+'_OK'/'_ERR') ─────────────
      async request(type, payload = {}, opts = {}) {
        if (!this.connected) throw new Error('ws:offline');
        return new Promise((res, rej) => {
          const t = setTimeout(() => {
            delete _pendingReq[type];
            rej(new Error('ws:timeout'));
          }, opts.timeout || _SEND_TTL);
          _pendingReq[type] = { res, rej, t };
          _emit({ type, ...payload });
        });
      },

      // ── Watch a specific on-chain anchor ───────────────────────────────
      watchAnchor(anchor, cb) {
        if (!_anchCbs[anchor]) _anchCbs[anchor] = [];
        _anchCbs[anchor].push(cb);
        _subs.add('anchor:' + anchor);
        if (this.connected) _emit({ type: 'SUB', channels: ['anchor:' + anchor] });
      },
      // Symmetric teardown for watchAnchor — removes just this cb; unsubs the
      // channel once no callback remains. Without `cb`, drops all callbacks
      // and unsubs unconditionally (module unmount's usual "clear everything").
      unwatchAnchor(anchor, cb) {
        if (_anchCbs[anchor]) {
          _anchCbs[anchor] = cb ? _anchCbs[anchor].filter(h => h !== cb) : [];
          if (!_anchCbs[anchor].length) delete _anchCbs[anchor];
        }
        if (!_anchCbs[anchor]) {
          _subs.delete('anchor:' + anchor);
          if (this.connected) _emit({ type: 'UNSUB', channels: ['anchor:' + anchor] });
        }
      },

      // ── Hierarchical presence (Part D.3) — no AUTH required ─────────────
      setPresence(gh, opts) { if (this.connected) _emit({ type: 'PRESENCE_SET', gh: gh || '', ...(opts && opts.ping ? { ping: true } : {}) }); },
      getPresence(gh) { if (this.connected) _emit({ type: 'PRESENCE_GET', gh: gh || '' }); },
      // Bulk presence map for the discover layer (Phase B): every cell's count at
      // one grid level (2|4|6), optional prefix filter on deep zoom. Reply arrives
      // as { type:'PRESENCE_MAP', level, cells:{gh:{n,ping?}}, total, _local } via onPresence.
      getPresenceMap(level, prefix) { if (this.connected) _emit({ type: 'PRESENCE_MAP', level: level || 4, ...(prefix ? { prefix } : {}) }); },

      // Feed a locally-sourced event (e.g. bc.rtc mesh gossip, Part B) through
      // the exact same dispatch path as a real relay ANCHOR_EVENT/FREE_POST —
      // existing watchAnchor(addr, cb) consumers need zero changes to also
      // react to peer-mesh traffic when the relay itself is unreachable.
      injectAnchorEvent(evt) {
        _txCbs.forEach(cb => { try { cb(evt); } catch {} });
        const cbs = _anchCbs[evt.anchor] || [];
        cbs.forEach(cb => { try { cb(evt); } catch {} });
      },

      // ── Event listeners ─────────────────────────────────────────────────
      onMsg(cb)       { _msgCbs.push(cb); },
      offMsg(cb)      { _msgCbs = _msgCbs.filter(h => h !== cb); },
      onTxNotify(cb)  { _txCbs.push(cb); },
      offTxNotify(cb) { _txCbs = _txCbs.filter(h => h !== cb); },
      onPresence(cb)  { _presenceCbs.push(cb); },
      offPresence(cb) { _presenceCbs = _presenceCbs.filter(h => h !== cb); },
      onTxPush(cb)    { _txPushCbs.push(cb); },
      offTxPush(cb)   { _txPushCbs = _txPushCbs.filter(h => h !== cb); },

      // ── Helpers ──────────────────────────────────────────────────────────
      // Subscribe to personal inbox (addr-derived)
      subInbox() {
        const addr = bc.wallet?.getAddress?.();
        if (addr) this.sub(['addr:' + addr]);
      },
    };

    // Auto-connect on wallet ready.
    //
    // BUG FOUND 2026-07-21 (real-mainnet Playwright run against production,
    // tests/demo/04-workflow-0conf.spec.js): this used to listen on
    // `document`, but every wallet-connect path in this file dispatches
    // 'bc:wallet:updated' on `window` (window.dispatchEvent(...) — 11 call
    // sites, zero on document) — window and document are different
    // EventTargets, so a listener on one never receives an event dispatched
    // on the other. 'bc:wallet:ready' is never dispatched ANYWHERE in this
    // codebase (dead event name). Net effect: bc.ws only ever connected for
    // a wallet that was ALREADY persisted+connected at page load (the
    // one-shot isConnected() check below, which still fires once at module
    // init) — connecting via the WIF form AFTER the page loaded (the normal
    // first-connect flow, and every demo/test flow) never opened a UMS
    // socket at all, silently disabling every UMS-dependent feature
    // (TX_PUSH fast paths incl. mindmap.js's provisional Run-panel badge,
    // "My Processes" early refetch, live board collab) for that whole
    // session. Verified live: 3 real-mainnet runs, wallet connected via the
    // WIF form each time, zero '[ums] AUTH <addr>' server log lines for
    // either test wallet across all 3.
    window.addEventListener('bc:wallet:updated', () => {
      const addr = bc.wallet?.getAddress?.();
      const wif  = bc.wallet?.getWif?.();
      if (!addr || !wif) return;
      if (bc.ws.connected) return;
      if (_sock?.readyState === 1) { bc.ws._auth(addr, wif); return; }
      _dead = false; _retryCount = 0;
      bc.ws._connect({ addr, wif }).catch(() => {});
    });
    if (bc.wallet?.isConnected?.()) setTimeout(() => bc.ws._connect().catch(() => {}), 800);
  }

// ── bc.rtc — WebRTC data-channel mesh (UMS-signaled, UMS-fallback) ────────────
// (webrtc-mesh-plan.md) A game-agnostic full-mesh transport: gameplay travels
// directly peer↔peer so the relay drops out of the hot path (it keeps signaling +
// fallback + lobby). Pure performance/decentralization/censorship win with ZERO
// security-model change — the relay was never a trust party (fairness = on-chain
// commits + Groth16 proofs + escrow; relay msgs are liveness/coordination only).
//
// Signaling is ordinary UMS MSG traffic (PEER_OFFER/PEER_ANSWER/PEER_ICE) — no
// relay-side changes. The one real security requirement: the relay could MITM the
// SDP exchange, so every OFFER/ANSWER carries an ECDSA signature (wallet key, same
// scheme as UMS AUTH — ⚠️ ts in SECONDS) binding the DTLS fingerprint to the
// sender's BSV identity. A relay that swaps the SDP can't forge the sig →
// connection refused. WIF mode signs locally; Yours mode can't sign arbitrary
// messages → those peers transparently stay on the ws path (honest limitation).
if (!bc.rtc) {
    const _RTC_ICE   = [{ urls: ['stun:stun.l.google.com:19302'] }, { urls: ['stun:stun1.l.google.com:19302'] }];
    const _MAX_PEERS = 12;          // poker max 9 → ≤36 pairs; refuse larger meshes
    const _CHUNK     = 15 * 1024;   // cross-browser-safe DataChannel message size
    const _HAS_RTC   = typeof RTCPeerConnection !== 'undefined';
    const _uid       = () => Math.random().toString(36).slice(2, 10);

    const _sessions  = new Map();   // sessionId → { peers: Map<addr,Peer>, roster: Set<addr>, ts }
    let   _msgCbs    = [];
    let   _wsHooked  = false;

    const _myAddr  = () => bc.wallet?.getAddress?.() || bc.identity?.getAddress?.() || '';
    const _enabled = () => { try { return localStorage.getItem('bc_v3_rtc') === '1'; } catch { return false; } };
    // Only WIF-mode wallets can sign the identity binding; Yours mode → stay on ws.
    const _canSign = () => (bc.wallet?.mode || 'wif') === 'wif' && !!bc.wallet?.getWif?.();

    // ── Identity binding (mirror bc.net.verifySnapshotSig / UMS AUTH) ──────────
    function _fingerprint(sdp) { const m = String(sdp || '').match(/a=fingerprint:\S+\s+([0-9A-Fa-f:]+)/); return m ? m[1].toUpperCase() : ''; }
    function _bindPayload(fp, ts, from, to) { return `BCRTC1|${fp}|${ts}|${from}|${to}`; }
    function _sign(fp, from, to) {
      try {
        const SDK = bc.util?.sdk; const wif = bc.wallet?.getWif?.();
        if (!SDK?.ECDSA || !wif || !fp) return null;
        const priv = SDK.PrivateKey.fromWif(wif);
        const ts = Math.floor(Date.now() / 1000);
        const msgHash = SDK.Hash.sha256(_bindPayload(fp, ts, from, to));
        const sig = SDK.ECDSA.sign(new SDK.BigNumber(msgHash), priv).toDER('hex');
        return { ts, sig, pub: priv.toPublicKey().toString() };
      } catch { return null; }
    }
    // Verify an incoming OFFER/ANSWER: the binding sig must cover THIS sdp's
    // fingerprint and resolve to the expected peer address. Unsigned = refused.
    function _verify(sdp, binding, expectedFrom, to) {
      try {
        if (!binding?.sig || !binding?.pub) return false;
        const SDK = bc.util?.sdk; if (!SDK?.ECDSA) return false;
        if (Math.abs(Math.floor(Date.now() / 1000) - Number(binding.ts)) > 300) return false;
        const pubKey = SDK.PublicKey.fromString(binding.pub);
        if (pubKey.toAddress().toString() !== expectedFrom) return false;
        const fp = _fingerprint(sdp?.sdp || sdp); if (!fp) return false;
        const msgHash = SDK.Hash.sha256(_bindPayload(fp, binding.ts, expectedFrom, to));
        return !!SDK.ECDSA.verify(new SDK.BigNumber(msgHash), SDK.Signature.fromDER(binding.sig, 'hex'), pubKey);
      } catch { return false; }
    }

    function _sig(addr, obj) { try { bc.ws?.send?.(addr, obj, { hint: 'rtc', timeout: 5000 })?.catch?.(() => {}); } catch {} }
    function _emitPeer(peer, state) { try { window.dispatchEvent(new CustomEvent('bc:rtc:peer', { detail: { addr: peer.addr, state, connected: peer.connected } })); } catch {} }
    function _dispatch(msg) { _msgCbs.forEach(cb => { try { cb(msg); } catch {} }); }

    function _wireDc(peer, dc) {
      peer.dc = dc;
      dc.onopen    = () => { peer.connected = true; _recordCandType(peer); _emitPeer(peer, 'open'); };
      dc.onclose   = () => { peer.connected = false; _emitPeer(peer, 'close'); };
      dc.onmessage = e => _onDcMessage(peer, e.data);
    }
    function _onDcMessage(peer, data) {
      const len = (data && data.length) || 0; peer.bytesRecv += len;
      let obj; try { obj = JSON.parse(data); } catch { return; }
      if (obj && obj.__c) {   // reassemble a chunked message
        const r = peer._reasm[obj.__c] || (peer._reasm[obj.__c] = { parts: [], n: obj.n });
        r.parts[obj.i] = obj.d;
        if (r.parts.filter(p => p !== undefined).length === r.n) {
          const full = r.parts.join(''); delete peer._reasm[obj.__c];
          let payload; try { payload = JSON.parse(full); } catch { payload = full; }
          _dispatch({ payload, from: peer.addr });
        }
        return;
      }
      _dispatch({ payload: obj, from: peer.addr });
    }
    function _rawSend(peer, str) {
      if (str.length <= _CHUNK) { peer.dc.send(str); peer.bytesSent += str.length; return; }
      const id = _uid(), n = Math.ceil(str.length / _CHUNK);
      for (let i = 0; i < n; i++) { const part = str.slice(i * _CHUNK, (i + 1) * _CHUNK); peer.dc.send(JSON.stringify({ __c: id, i, n, d: part })); peer.bytesSent += part.length; }
    }
    async function _recordCandType(peer) {
      try {
        const s = await peer.pc.getStats(); let localId = null;
        s.forEach(r => { if (r.type === 'candidate-pair' && (r.nominated || r.selected) && r.state === 'succeeded') localId = r.localCandidateId; });
        if (localId) s.forEach(r => { if (r.id === localId && r.candidateType) peer.candType = r.candidateType; });
      } catch {}
    }

    function _ensurePeer(session, sessionId, addr, initiator) {
      let peer = session.peers.get(addr);
      if (peer) return peer;
      const pc = new RTCPeerConnection({ iceServers: _RTC_ICE });
      peer = { addr, pc, dc: null, connected: false, remoteSet: false, iceQueue: [], bytesSent: 0, bytesRecv: 0, candType: '', _reasm: {} };
      session.peers.set(addr, peer);
      pc.onicecandidate = e => { if (e.candidate) _sig(addr, { type: 'PEER_ICE', sessionId, from: _myAddr(), candidate: e.candidate }); };
      pc.onconnectionstatechange = () => { if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) { peer.connected = false; _emitPeer(peer, pc.connectionState); } };
      if (initiator) _wireDc(peer, pc.createDataChannel('bc', { ordered: true }));
      else pc.ondatachannel = e => _wireDc(peer, e.channel);
      return peer;
    }
    function _drainIce(peer) { const q = peer.iceQueue; peer.iceQueue = []; q.forEach(c => peer.pc.addIceCandidate(c).catch(() => {})); }

    async function _initiate(session, sessionId, addr) {
      const peer = _ensurePeer(session, sessionId, addr, true);
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      const binding = _sign(_fingerprint(peer.pc.localDescription.sdp), _myAddr(), addr);
      _sig(addr, { type: 'PEER_OFFER', sessionId, from: _myAddr(), sdp: peer.pc.localDescription, binding });
    }
    async function _onOffer(m) {
      const session = _sessions.get(m.sessionId); if (!session || !session.roster.has(m.from)) return;
      if (!_verify(m.sdp, m.binding, m.from, _myAddr())) { console.warn('[bc.rtc] offer refused (bad identity binding) from', m.from); return; }
      const peer = _ensurePeer(session, m.sessionId, m.from, false);
      await peer.pc.setRemoteDescription(m.sdp); peer.remoteSet = true; _drainIce(peer);
      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      const binding = _sign(_fingerprint(peer.pc.localDescription.sdp), _myAddr(), m.from);
      _sig(m.from, { type: 'PEER_ANSWER', sessionId: m.sessionId, from: _myAddr(), sdp: peer.pc.localDescription, binding });
    }
    async function _onAnswer(m) {
      const session = _sessions.get(m.sessionId); if (!session) return;
      const peer = session.peers.get(m.from); if (!peer) return;
      if (!_verify(m.sdp, m.binding, m.from, _myAddr())) { console.warn('[bc.rtc] answer refused (bad identity binding) from', m.from); return; }
      await peer.pc.setRemoteDescription(m.sdp); peer.remoteSet = true; _drainIce(peer);
    }
    function _onIce(m) {
      const session = _sessions.get(m.sessionId); if (!session) return;
      const peer = session.peers.get(m.from); if (!peer || !m.candidate) return;
      if (!peer.remoteSet) { peer.iceQueue.push(m.candidate); return; }
      peer.pc.addIceCandidate(m.candidate).catch(() => {});
    }
    function _sigHandler(m) {
      // bc.ws dispatches MSG both as the wrapper and as the inner payload — act
      // only on the inner form (m.type is the record type), so we fire once.
      if (!m || typeof m.type !== 'string' || !m.type.startsWith('PEER_')) return;
      if (m.type === 'PEER_OFFER') _onOffer(m).catch(() => {});
      else if (m.type === 'PEER_ANSWER') _onAnswer(m).catch(() => {});
      else if (m.type === 'PEER_ICE') _onIce(m);
    }
    function _hookWs() { if (_wsHooked || !bc.ws?.onMsg) return; bc.ws.onMsg(_sigHandler); _wsHooked = true; }
    // Reachable = open data channel AND the peer connection isn't dead. Checking
    // connectionState too makes canReach flip to false the moment a peer drops
    // (dc.readyState lingers at 'open' through a 'disconnected'), so the caller's
    // transparent wrapper falls back to ws immediately.
    const _DEAD = ['failed', 'disconnected', 'closed'];
    function _findPeer(addr) { for (const s of _sessions.values()) { const p = s.peers.get(addr); if (p && p.dc?.readyState === 'open' && !_DEAD.includes(p.pc?.connectionState)) return p; } return null; }

    bc.rtc = {
      get available() { return _HAS_RTC; },
      get enabled()   { return _enabled(); },
      setEnabled(v)   { try { localStorage.setItem('bc_v3_rtc', v ? '1' : '0'); } catch {} },

      // Build/maintain a full mesh for a session. peers = [addr | {addr,...}].
      // Returns false (caller keeps using ws) when rtc is off, unavailable, the
      // wallet can't sign the identity binding (Yours mode), or the mesh is too big.
      join(sessionId, peers) {
        if (!_HAS_RTC || !_enabled() || !_canSign()) return false;
        _hookWs();
        const me = _myAddr();
        const list = (peers || []).map(p => (typeof p === 'string' ? p : p?.addr)).filter(a => a && a !== me);
        if (list.length > _MAX_PEERS) { console.warn('[bc.rtc] refusing mesh >', _MAX_PEERS, 'peers'); return false; }
        let session = _sessions.get(sessionId);
        if (!session) { session = { peers: new Map(), roster: new Set(), ts: Date.now() }; _sessions.set(sessionId, session); }
        list.forEach(a => session.roster.add(a));
        for (const addr of list) {
          if (session.peers.has(addr)) continue;
          if (me < addr) _initiate(session, sessionId, addr).catch(() => {});   // deterministic initiator (no glare)
          // else: wait for their PEER_OFFER (peer created lazily on receipt)
        }
        return true;
      },
      leave(sessionId) {
        const session = _sessions.get(sessionId); if (!session) return;
        for (const peer of session.peers.values()) { try { peer.dc?.close(); } catch {} try { peer.pc?.close(); } catch {} }
        _sessions.delete(sessionId);
      },
      canReach(addr) { return !!_findPeer(addr); },
      // Returns true if it went over a data channel; false = caller must fall back to ws.
      send(addr, payload) {
        const peer = _findPeer(addr); if (!peer) return false;
        try { _rawSend(peer, typeof payload === 'string' ? payload : JSON.stringify(payload)); return true; } catch { return false; }
      },
      broadcast(sessionId, payload) {
        const session = _sessions.get(sessionId); if (!session) return 0;
        const str = typeof payload === 'string' ? payload : JSON.stringify(payload);
        let n = 0;
        for (const peer of session.peers.values()) { if (peer.dc?.readyState === 'open') { try { _rawSend(peer, str); n++; } catch {} } }
        return n;
      },
      onMsg(cb)  { _msgCbs.push(cb); },
      offMsg(cb) { _msgCbs = _msgCbs.filter(h => h !== cb); },
      stats() {
        const out = [];
        for (const [sid, session] of _sessions) for (const peer of session.peers.values())
          out.push({ session: sid, addr: peer.addr, connected: peer.connected, dc: peer.dc?.readyState || 'none', ice: peer.pc?.iceConnectionState || '', candidate: peer.candType || '', bytesSent: peer.bytesSent, bytesRecv: peer.bytesRecv });
        return out;
      },
    };
  }

// ── bc.util.freepost — FREE_POST envelope build/verify (free-posting-mesh-
// geoshard-plan.md Part A). Byte-identical wire mirror of infra/lib/freepost.mjs
// (Node uses 'bsv', here we use bc.util.sdk — same divergence as bc.rtc's
// BCRTC1 binding above; both are standard secp256k1/SHA-256 so signatures and
// hashes made on either side verify on the other). No custody/relay trust here
// — this is pure crypto, the relay (A.2) and client publish flow (A.3) own state.
if (!bc.util.freepost) {
    const _FP_DOMAIN = 'BCFREE1';
    const _fpTe = new TextEncoder();

    function _fpSigningPayload(record, ts) { return _FP_DOMAIN + '|' + record + '|' + ts; }
    function _fpPowPayload(record, ts, nonce) { return record + '|' + ts + '|' + nonce; }

    async function _fpSha256Bytes(str) {
      return new Uint8Array(await crypto.subtle.digest('SHA-256', _fpTe.encode(str)));
    }
    function _fpToHex(bytes) { return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(''); }
    // Leading zero BITS of a hash buffer (hashcash convention — bits, not bytes).
    function _fpLeadingZeroBits(bytes) {
      let bits = 0;
      for (const byte of bytes) {
        if (byte === 0) { bits += 8; continue; }
        for (let i = 7; i >= 0; i--) { if ((byte >> i) & 1) return bits; bits++; }
        return bits;
      }
      return bits;
    }

    async function fpEnvelopeHash(record, ts, pubKey) {
      return _fpToHex(await _fpSha256Bytes(record + '|' + ts + '|' + pubKey));
    }
    async function fpCheckPow(record, ts, nonce, bits) {
      if (!Number.isFinite(Number(nonce)) || !Number.isFinite(Number(bits))) return false;
      return _fpLeadingZeroBits(await _fpSha256Bytes(_fpPowPayload(record, ts, nonce))) >= Number(bits);
    }

    // Mining runs in a Worker (Blob URL — no extra deploy artifact needed) so
    // publishing a free post never janks the UI thread (A.5). Falls back to an
    // in-thread loop with periodic yields if Workers aren't available.
    const _FP_WORKER_SRC = `
      self.onmessage = async (e) => {
        const { record, ts, bits } = e.data;
        const enc = new TextEncoder();
        function leadingZeroBits(bytes) {
          let bits = 0;
          for (const byte of bytes) {
            if (byte === 0) { bits += 8; continue; }
            for (let i = 7; i >= 0; i--) { if ((byte >> i) & 1) return bits; bits++; }
            return bits;
          }
          return bits;
        }
        let nonce = 0;
        for (;;) {
          const buf = await crypto.subtle.digest('SHA-256', enc.encode(record + '|' + ts + '|' + nonce));
          if (leadingZeroBits(new Uint8Array(buf)) >= bits) { self.postMessage({ nonce }); return; }
          nonce++;
          if (nonce % 20000 === 0) await new Promise(r => setTimeout(r, 0));
        }
      };
    `;
    let _fpWorkerUrl = null;
    function _fpGetWorkerUrl() {
      if (_fpWorkerUrl) return _fpWorkerUrl;
      try { _fpWorkerUrl = URL.createObjectURL(new Blob([_FP_WORKER_SRC], { type: 'application/javascript' })); }
      catch { _fpWorkerUrl = null; }
      return _fpWorkerUrl;
    }
    async function fpMinePow(record, ts, bits) {
      const url = (typeof Worker !== 'undefined') ? _fpGetWorkerUrl() : null;
      if (url) {
        return new Promise((resolve, reject) => {
          let w;
          try { w = new Worker(url); } catch (e) { reject(e); return; }
          w.onmessage = (e) => { w.terminate(); resolve(e.data.nonce); };
          w.onerror = (e) => { w.terminate(); reject(e); };
          w.postMessage({ record, ts, bits });
        });
      }
      let nonce = 0;
      for (;;) {
        if (await fpCheckPow(record, ts, nonce, bits)) return nonce;
        nonce++;
        if (nonce % 20000 === 0) await new Promise(r => setTimeout(r, 0));
      }
    }

    // Same idiom as bc.rtc's _sign/_verify above: SDK.Hash.sha256 + BigNumber-wrapped ECDSA.
    function _fpSign(record, ts) {
      const SDK = bc.util?.sdk; const wif = bc.wallet?.getWif?.();
      if (!SDK?.ECDSA || !wif) return null;
      const priv = SDK.PrivateKey.fromWif(wif);
      const msgHash = SDK.Hash.sha256(_fpSigningPayload(record, ts));
      const sig = SDK.ECDSA.sign(new SDK.BigNumber(msgHash), priv).toDER('hex');
      return { sig, pubKey: priv.toPublicKey().toString() };
    }
    function _fpVerifySig(record, ts, sigHex, pubKeyHex) {
      try {
        const SDK = bc.util?.sdk; if (!SDK?.ECDSA) return false;
        const pubKey = SDK.PublicKey.fromString(pubKeyHex);
        const msgHash = SDK.Hash.sha256(_fpSigningPayload(record, ts));
        return !!SDK.ECDSA.verify(new SDK.BigNumber(msgHash), SDK.Signature.fromDER(sigHex, 'hex'), pubKey);
      } catch { return false; }
    }

    bc.util.freepost = {
      DOMAIN: _FP_DOMAIN,
      envelopeHash: fpEnvelopeHash,
      checkPow: fpCheckPow,
      minePow: fpMinePow,

      // Signs + mines PoW. Requires a WIF-mode wallet (Yours can't sign
      // arbitrary messages — same honest limitation as bc.rtc identity binding).
      async buildEnvelope(record, anchors, opts = {}) {
        if ((bc.wallet?.mode || 'wif') !== 'wif' || !bc.wallet?.getWif?.()) {
          throw new Error('FREE_POST requires a WIF-mode wallet (Yours cannot sign arbitrary messages)');
        }
        if (!record) throw new Error('freepost.buildEnvelope: record is required');
        const bits = opts.bits ?? 20;
        const ts = opts.ts || Math.floor(Date.now() / 1000);
        const signed = _fpSign(record, ts);
        if (!signed) throw new Error('freepost: signing failed');
        const nonce = await fpMinePow(record, ts, bits);
        return {
          type: 'FREE_POST', v: 1,
          record, ts, pubKey: signed.pubKey, sig: signed.sig,
          pow: { nonce, bits },
          anchors: (anchors || []).slice(),
        };
      },

      // Stateless verification mirror of infra/lib/freepost.mjs verifyEnvelope
      // (sig + PoW + ts window only — rate-limit/dedupe is the caller's job,
      // see A.2 relay / B1 gossip forward).
      async verifyEnvelope(env, opts = {}) {
        const maxSkewSec = opts.maxSkewSec ?? 300;
        const minBits = opts.minBits ?? 0;
        try {
          if (!env || env.type !== 'FREE_POST' || typeof env.record !== 'string' || !env.record) return { ok: false, reason: 'bad_shape' };
          const ts = Number(env.ts);
          if (!Number.isFinite(ts)) return { ok: false, reason: 'bad_ts' };
          if (Math.abs(Math.floor(Date.now() / 1000) - ts) > maxSkewSec) return { ok: false, reason: 'stale_ts' };
          const bits = Number(env.pow?.bits || 0);
          if (bits < minBits) return { ok: false, reason: 'pow_too_low' };
          if (!(await fpCheckPow(env.record, ts, env.pow?.nonce, bits))) return { ok: false, reason: 'pow_invalid' };
          if (!env.pubKey || !env.sig) return { ok: false, reason: 'missing_sig' };
          if (!_fpVerifySig(env.record, ts, env.sig, env.pubKey)) return { ok: false, reason: 'bad_sig' };
          const SDK = bc.util?.sdk;
          const addr = SDK.PublicKey.fromString(env.pubKey).toAddress().toString();
          return { ok: true, addr, eh: await fpEnvelopeHash(env.record, ts, env.pubKey) };
        } catch (e) { return { ok: false, reason: 'exception:' + (e?.message || e) }; }
      },
    };
  }

// ── bc.freepost — publish/track/promote FREE_POST envelopes (Part A.5) ───────
// Sits above bc.util.freepost (pure crypto) + bc.ws (transport): the wallet/
// outbox/localStorage-aware half of the feature. `bc.ws.request('FREE_POST',
// {env})` already round-trips through the generic OK/ERR pending-request
// mechanism (FREE_POST_OK/FREE_POST_ERR match the type+'_OK'/'_ERR' pattern
// bc.ws._onMsg already handles) — no wire changes needed beyond the FREE_POST
// receive-dispatch added to bc.ws._onMsg above.
if (!bc.freepost) {
    const _FP_AUTHORED_KEY = 'bc_v3_freepost_authored';   // eh → {record, anchors, ts, txid, createdAt}
    const _FP_AUTHORED_CAP = 200;

    function _fpLoadAuthored() {
      try { return JSON.parse(localStorage.getItem(_FP_AUTHORED_KEY) || '{}'); } catch { return {}; }
    }
    function _fpSaveAuthored(map) {
      try {
        const trimmed = Object.entries(map)
          .sort((a, b) => (b[1]?.createdAt || 0) - (a[1]?.createdAt || 0))
          .slice(0, _FP_AUTHORED_CAP);
        localStorage.setItem(_FP_AUTHORED_KEY, JSON.stringify(Object.fromEntries(trimmed)));
      } catch {}
    }

    bc.freepost = {
      // Heuristic default for the post-form toggle: "пустой кошелёк" → free tier
      // by default (user can still flip the toggle either way, see A.5/A.6).
      async isWalletEmpty() {
        try {
          const addr = bc.wallet?.getAddress?.();
          if (!addr) return true;
          const utxos = await bc.bsv?.fetchUtxos?.(addr);
          const total = (utxos || []).reduce((sum, u) => sum + (u.satoshis ?? u.value ?? 0), 0);
          return total <= 0;
        } catch { return false; }
      },

      // Build + sign + PoW-mine + send over the relay. record/anchors are
      // IDENTICAL to what bc.outbox.addDraft would take for the on-chain
      // version — that symmetry is what makes "Promote to chain" a no-op copy.
      async publish(record, anchors = [], opts = {}) {
        if (!bc.ws?.connected) throw new Error('FREE_POST requires an active relay connection (bc.ws)');
        const env = await bc.util.freepost.buildEnvelope(record, anchors, opts);
        const ack = await bc.ws.request('FREE_POST', { env });   // FREE_POST_OK/_ERR — generic pending-request handler
        const eh = await bc.util.freepost.envelopeHash(env.record, env.ts, env.pubKey);
        const map = _fpLoadAuthored();
        map[eh] = { record: env.record, anchors: env.anchors, ts: env.ts, txid: null, createdAt: Date.now() };
        _fpSaveAuthored(map);
        return { env, eh, ack };
      },

      // Did *I* author this ephemeral item? Drives the Promote-to-chain button.
      mine(eh) { return !!_fpLoadAuthored()[eh]; },
      getAuthored(eh) { return _fpLoadAuthored()[eh] || null; },

      // Enumerate my own authored envelopes — drives "my free posts" lists in
      // modules without their own live-feed pipeline (e.g. taskboard's Mine tab).
      // pendingOnly (default true): only entries not yet confirmed on chain.
      listAuthored(opts = {}) {
        const { recordPrefix = '', pendingOnly = true } = opts;
        let arr = Object.entries(_fpLoadAuthored()).map(([eh, e]) => ({ eh, ...e }));
        if (pendingOnly) arr = arr.filter(e => !e.txid);
        if (recordPrefix) arr = arr.filter(e => e.record.startsWith(recordPrefix));
        return arr.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      },

      // Promote an ephemeral item I authored to a real on-chain draft — same
      // record/anchors, now a funded bc.outbox.addDraft (A.5 "Promote to chain").
      async promote(eh, opts = {}) {
        const entry = this.getAuthored(eh);
        if (!entry) throw new Error('bc.freepost.promote: not a locally-authored ephemeral item');
        const draft = await bc.outbox.addDraft({
          label: opts.label || ('Promote free post: ' + entry.record.slice(0, 40)),
          record: entry.record,
          anchors: entry.anchors,
          sats: opts.sats || 0,
          source: opts.source || 'freepost-promote',
          meta: { ...(opts.meta || {}), freepostEh: eh },
        });
        const map = _fpLoadAuthored();
        if (map[eh]) { map[eh].promotedDraftId = draft?.id || null; _fpSaveAuthored(map); }
        return draft;
      },

      // Once the promoted draft's txid is confirmed, mark this eh superseded so
      // the UI can drop the ephemeral copy in favor of the on-chain one.
      markSuperseded(eh, txid) {
        const map = _fpLoadAuthored();
        if (map[eh]) { map[eh].txid = txid; _fpSaveAuthored(map); }
      },

      // Normalize an incoming {type:'FREE_POST', anchor, env, ts, _catchup} wire
      // event into a flat, module-friendly item — re-verifies client-side (never
      // trust a relay/peer's say-so blindly, same discipline as bc.rtc bindings)
      // and recovers the author address from the envelope's own pubKey (stronger
      // attribution than an on-chain GP's inferred pfRef — see plan D.2).
      async normalize(msg) {
        const env = msg?.env;
        if (!env?.record) return null;
        const v = await bc.util.freepost.verifyEnvelope(env);
        if (!v.ok) { console.warn('[bc.freepost] dropped invalid envelope:', v.reason); return null; }
        return {
          ephemeral: true,
          record: env.record,
          anchors: env.anchors || [],
          ts: env.ts,
          eh: v.eh,
          addr: v.addr,
          anchor: msg.anchor,
          mine: this.mine(v.eh),
          _catchup: !!msg._catchup,
        };
      },
    };
  }

// ── bc.wfGuest — a Flows participant without a wallet ─────────────────────────
// docs/plans/flows-growth-directions-2026-12-10.md §2. The owner of a flow
// makes a one-time INVITE KEY, funds its address with a few thousand sat and
// shares a link that carries the key in the URL fragment (never sent to a
// server). The guest's browser makes its OWN key and spends the invite coin in
// one transaction: OP_RETURN `WF_JOIN|1|<joinId>|<guestAddr>|<ts>` plus
// everything minus the fee to the guest's address.
//
// What that buys, without touching the runner or the indexer:
//   • the guest's address reaches the owner through the chain (no messenger);
//   • only one claim can ever exist: the invite coin can be spent once;
//   • the guest has sat to pay for their answers (sponsored by the owner);
//   • the owner never learns the guest's key, so the owner cannot answer in
//     the guest's name. (The owner COULD claim the seat first with the invite
//     key — the guest then sees "already used by 1Abc…". An owner can already
//     name any address as a participant, so this is not a new power.)
// After the claim the guest is an ordinary `addr` participant.
if (!bc.wfGuest) {
    const _SEATS_KEY = 'bc_v3_wf_guest_seats';
    const _RECORD = 'WF_JOIN';
    const _DEFAULT_SPONSOR = 2000;       // ≈ the claim plus 3 answers at the outbox fee model
    const _isAddr = (a) => /^1[a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(String(a || ''));
    const _isJoinId = (j) => /^[0-9a-f]{12}$/.test(String(j || ''));
    const _load = () => { try { const v = JSON.parse(localStorage.getItem(_SEATS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
    const _save = (list) => { try { localStorage.setItem(_SEATS_KEY, JSON.stringify(list.slice(-200))); } catch {} };
    const _randHex = (n) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return Array.from(b, x => x.toString(16).padStart(2, '0')).join(''); };
    const _sdk = () => { const S = bc.util && bc.util.sdk; if (!S) throw new Error('BSV SDK not available'); return S; };

    /** Does any input of this raw tx unlock with a public key of `addr`? A
     *  P2PKH spend only validates when hash160(pubkey) is the coin's own pkh,
     *  so a network-accepted tx with such an input was signed by addr's key. */
    function _spendsFrom(hex, addr) {
      const SDK = _sdk();
      let tx; try { tx = SDK.Transaction.fromHex(hex); } catch { return false; }
      for (const inp of tx.inputs || []) {
        const chunks = inp.unlockingScript?.chunks || [];
        const last = chunks[chunks.length - 1];
        if (!last || !Array.isArray(last.data) || (last.data.length !== 33 && last.data.length !== 65)) continue;
        try {
          const pub = SDK.PublicKey.fromString(SDK.Utils.toHex(last.data));
          if (pub.toAddress().toString() === addr) return true;
        } catch {}
      }
      return false;
    }

    /** The first push after OP_RETURN in any output of a raw tx, as UTF-8.
     *  Parsed by hand: the SDK keeps everything after OP_RETURN as one chunk,
     *  push-length byte included. */
    function _recordFromHex(hex) {
      const SDK = _sdk();
      let tx; try { tx = SDK.Transaction.fromHex(hex); } catch { return ''; }
      for (const o of tx.outputs || []) {
        let b; try { b = SDK.Utils.toArray(o.lockingScript.toHex(), 'hex'); } catch { continue; }
        let i = (b[0] === 0x00 && b[1] === 0x6a) ? 2 : (b[0] === 0x6a ? 1 : -1);
        if (i < 0 || i >= b.length) continue;
        const op = b[i++]; let len;
        if (op >= 1 && op < 0x4c) len = op;
        else if (op === 0x4c) { len = b[i]; i += 1; }
        else if (op === 0x4d) { len = b[i] | (b[i + 1] << 8); i += 2; }
        else if (op === 0x4e) { len = (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0; i += 4; }
        else continue;
        if (!(len > 0) || i + len > b.length) continue;
        try { return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(b.slice(i, i + len))); } catch { return ''; }
      }
      return '';
    }

    bc.wfGuest = {
      RECORD: _RECORD,
      DEFAULT_SPONSOR_SATS: _DEFAULT_SPONSOR,

      buildRecord(joinId, guestAddr, ts) {
        if (!_isJoinId(joinId)) throw new Error('joinId must be 12 hex characters');
        if (!_isAddr(guestAddr)) throw new Error('guest address is not a valid BSV address');
        return `${_RECORD}|1|${joinId}|${guestAddr}|${Math.floor(Number(ts) || Date.now() / 1000)}`;
      },
      parseRecord(str) {
        const p = String(str || '').split('|');
        if (p[0] !== _RECORD || p[1] !== '1' || !_isJoinId(p[2]) || !_isAddr(p[3])) return null;
        return { joinId: p[2], guestAddr: p[3], ts: Number(p[4]) || 0 };
      },

      // ── owner side ──────────────────────────────────────────────────────
      /** Make a seat: a fresh invite key, kept only in this browser. */
      newSeat({ label = '', sponsorSats = _DEFAULT_SPONSOR, boardId = '' } = {}) {
        const SDK = _sdk();
        const pk = SDK.PrivateKey.fromRandom();
        const seat = {
          joinId: _randHex(6),
          joinAddr: pk.toAddress().toString(),
          wif: pk.toWif ? pk.toWif() : pk.toWIF(),
          label: String(label || '').slice(0, 60),
          sponsorSats: Math.max(1000, Math.floor(Number(sponsorSats) || _DEFAULT_SPONSOR)),
          boardId: String(boardId || ''),
          createdAt: Date.now(),
        };
        const list = _load(); list.push(seat); _save(list);
        return { ...seat };
      },
      listSeats(boardId) { return _load().filter(x => !boardId || x.boardId === boardId).map(x => ({ ...x })); },
      getSeat(joinId) { const x = _load().find(y => y.joinId === joinId); return x ? { ...x } : null; },
      updateSeat(joinId, patch) {
        const list = _load(); const i = list.findIndex(y => y.joinId === joinId);
        if (i < 0) return null;
        list[i] = { ...list[i], ...patch, joinId, wif: list[i].wif, joinAddr: list[i].joinAddr };
        _save(list); return { ...list[i] };
      },
      /** The link the guest opens. The key rides in the fragment. */
      linkFor(seat, origin) {
        const o = origin || (typeof location !== 'undefined' && location.origin) || 'https://1bitclaw.com';
        const lbl = seat.label ? '&n=' + encodeURIComponent(seat.label) : '';
        return `${o}/wf-invite/join/${seat.joinId}#w=${seat.wif}${lbl}`;
      },
      /** The owner funds the invite coin through the Outbox like any payment. */
      fundDraft(seat) {
        if (!seat || !_isAddr(seat.joinAddr)) throw new Error('fundDraft: unknown seat');
        const sats = Math.floor(Number(seat.sponsorSats) || _DEFAULT_SPONSOR);
        return bc.outbox.addDraft({
          label: `🎟 Guest invite${seat.label ? ' · ' + seat.label : ''} · ${sats.toLocaleString('en-US')} sat for their fees`,
          type: 'payment', record: null, anchors: [], sats, source: 'v3-mindmap', step: 'wf:guest_fund',
          plannedActionKind: 'wallet_payment', paymentOutputs: [{ toAddr: seat.joinAddr, sats }],
          meta: { toAddr: seat.joinAddr, amountSats: sats, category: 'Flow guest invite', joinId: seat.joinId },
        });
      },
      /** Take the coin back: a plain sweep (no WF_JOIN) — the seat can no
       *  longer be claimed, because the coin it would spend is gone. */
      async revoke(joinId, toAddr) {
        const seat = this.getSeat(joinId);
        if (!seat) throw new Error('This browser does not hold the invite key for that seat');
        const dest = toAddr || bc.wallet?.getAddress?.();
        if (!_isAddr(dest)) throw new Error('No address to return the coin to');
        const { txHex } = await bc.bsv.sweepKeyTx(seat.wif, dest);
        const txid = await bc.bsv.broadcast(txHex);
        this.updateSeat(joinId, { revoked: true, revokeTxid: typeof txid === 'string' ? txid : (txid?.txid || '') });
        return txid;
      },

      // ── guest side ──────────────────────────────────────────────────────
      /** '#w=<wif>&n=<label>' → { wif, joinAddr, label } or null. */
      parseLink(hash) {
        const h = String(hash || '').replace(/^#/, '');
        const q = new URLSearchParams(h);
        const wif = q.get('w') || '';
        if (!wif) return null;
        try {
          const pk = _sdk().PrivateKey.fromWif(wif);
          return { wif, joinAddr: pk.toAddress().toString(), label: String(q.get('n') || '').slice(0, 60) };
        } catch { return null; }
      },
      /** Spend the invite coin to `guestAddr` with the claim record. */
      async claim({ joinId, wif, guestAddr, ts } = {}) {
        if (!_isJoinId(joinId)) throw new Error('This invite link is damaged (bad id)');
        if (!_isAddr(guestAddr)) throw new Error('No address to claim the seat with');
        const record = this.buildRecord(joinId, guestAddr, ts);
        const { txHex, outputSats, fee } = await bc.bsv.sweepKeyTx(wif, guestAddr, null, { opReturn: record });
        const r = await bc.bsv.broadcast(txHex);
        const txid = typeof r === 'string' ? r : (r?.txid || '');
        return { txid, sponsoredSats: outputSats, fee, record };
      },

      // ── both sides ──────────────────────────────────────────────────────
      /** Read the chain: who claimed this seat? Only a WF_JOIN inside a
       *  transaction that SPENDS a coin of joinAddr counts — anyone can send
       *  a coin TO the invite address with a fake record. */
      async findClaim({ joinId, joinAddr } = {}) {
        if (!_isJoinId(joinId) || !_isAddr(joinAddr)) throw new Error('findClaim: joinId and joinAddr required');
        const hist = await bc.v2data.fetchHistory(joinAddr, { fresh: true });
        const rows = Array.isArray(hist) ? hist : [];
        if (!rows.length) return { claimed: false, funded: false };
        const txids = rows.map(r => r.tx_hash || r.txid).filter(Boolean);
        const hexMap = await bc.v2data.fetchBulkHex(txids).catch(() => ({}));
        for (const txid of txids) {
          let hex = hexMap[txid];
          if (!hex) { try { hex = await bc.v2data.fetchTxHex(txid); } catch {} }
          if (!hex) continue;
          const rec = this.parseRecord(_recordFromHex(hex));
          if (!rec || rec.joinId !== joinId) continue;
          if (!_spendsFrom(hex, joinAddr)) continue;
          return { claimed: true, guestAddr: rec.guestAddr, txid, ts: rec.ts };
        }
        // Spent without a claim record = revoked (or swept by whoever holds the key).
        let unspent = null;
        try { unspent = await bc.bsv.fetchUtxos(joinAddr); } catch { unspent = []; }
        return { claimed: false, funded: (unspent || []).length > 0, balance: (unspent || []).reduce((s, u) => s + Number(u.satoshis || 0), 0) };
      },
      _spendsFrom, _recordFromHex,
    };
}

// ── bc.chat — module chat + bug-report (module-chat-bugreport-plan.md Ф2) ─────
// A thin ROOM layer over bc.freepost (sign+PoW+publish), bc.ws (live anchor: feed
// + presence) and the chat-indexer HTTP (persistent history). Rooms are #tag_*
// custom tags (method B — collision-free, and the relay resolves the SAME address
// the browser does, so live delivery lands on the right channel). WIF-only, since
// bc.freepost.buildEnvelope needs to sign arbitrary bytes (Yours can't).
//   record wire:  CHAT|<roomTag>|<parentEh>|<text>   ·   BUG|<module>|<sev>|<title>\n<body>
if (!bc.chat) {
    const _CHAT_ORIGIN_KEY = 'bc_v3_chat_origin';
    const _DEFAULT_ORIGIN  = 'https://api.1bitclaw.com/chat-indexer';
    const _CHAT_BITS = 14;      // MUST match relay FREE_POST_CHAT_POW_BITS (Ф0)
    const _MAX_TEXT  = 2000;
    const _addrCache = new Map();   // roomTag → resolved anchor address (tagAnchor is async)

    const _sanModule = (m) => String(m || 'general').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 16) || 'general';
    function _origin() { try { return localStorage.getItem(_CHAT_ORIGIN_KEY) || _DEFAULT_ORIGIN; } catch { return _DEFAULT_ORIGIN; } }
    async function _roomAddr(roomTag) {
      if (_addrCache.has(roomTag)) return _addrCache.get(roomTag);
      const addr = (await bc.util?.tagAnchor?.(roomTag.replace(/^#tag_/, ''))) || null;
      if (addr) _addrCache.set(roomTag, addr);
      return addr;
    }

    bc.chat = {
      BITS: _CHAT_BITS,
      setOrigin(url) { try { localStorage.setItem(_CHAT_ORIGIN_KEY, url); } catch {} },
      getOrigin: _origin,

      // Room resolvers (async — tagAnchor derivation is async).
      async roomFor(moduleName) { const tag = '#tag_chat_' + _sanModule(moduleName); return { tag, addr: await _roomAddr(tag) }; },
      async bugRoom()           { const tag = '#tag_bugreport';                     return { tag, addr: await _roomAddr(tag) }; },
      async entityRoom(txid)    { const tag = '#tag_chat_e_' + String(txid || '').replace(/[^0-9a-f]/gi, '').slice(0, 12); return { tag, addr: await _roomAddr(tag) }; },

      // Structured view of a CHAT|/BUG| record (text kept last so embedded | and
      // \n survive the split — slice(3).join('|')).
      parse(record) {
        const f = String(record || '').split('|');
        if (f[0] === 'CHAT') return { kind: 'chat', room: f[1] || '', parentEh: f[2] || '', text: f.slice(3).join('|') };
        if (f[0] === 'BUG') {
          const rest = f.slice(3).join('|'); const nl = rest.indexOf('\n');
          return { kind: 'bug', module: f[1] || '', sev: f[2] || 'med', title: nl >= 0 ? rest.slice(0, nl) : rest, body: nl >= 0 ? rest.slice(nl + 1) : '' };
        }
        return { kind: 'unknown', text: record };
      },

      // Post a chat message to a room. Requires a WIF wallet + live relay.
      async send(roomTag, text, opts = {}) {
        if (!bc.ws?.connected) throw new Error('chat: relay offline');
        const clean = String(text ?? '').slice(0, _MAX_TEXT);
        if (!clean.trim()) throw new Error('chat: empty message');
        const parentEh = String(opts.parentEh || '').replace(/[^0-9a-f]/gi, '').slice(0, 64);
        return bc.freepost.publish(`CHAT|${roomTag}|${parentEh}|${clean}`, [roomTag], { bits: _CHAT_BITS });
      },

      // File a bug report → global #tag_bugreport + the source module's room.
      async report({ module, sev = 'med', title = '', body = '' } = {}) {
        if (!bc.ws?.connected) throw new Error('chat: relay offline');
        const mod = _sanModule(module);
        const s = ['low', 'med', 'high'].includes(sev) ? sev : 'med';
        const t = String(title || '').replace(/[\n|]/g, ' ').slice(0, 140);
        if (!t.trim()) throw new Error('bug: title required');
        const b = String(body || '').slice(0, _MAX_TEXT);
        return bc.freepost.publish(`BUG|${mod}|${s}|${t}\n${b}`, ['#tag_bugreport', '#tag_chat_' + mod], { bits: _CHAT_BITS });
      },

      // Persistent history from the chat-indexer. Degrades to [] if unreachable —
      // the relay ring-buffer catch-up still covers the recent window, so a room
      // is usable before/without the indexer (just no deep scrollback).
      async history(roomTag, { since = 0, before = 0, limit = 200 } = {}) {
        try {
          const anchor = await _roomAddr(roomTag);
          const qs = new URLSearchParams({ room: roomTag, limit: String(limit) });
          if (since)  qs.set('since', String(since));
          if (before) qs.set('before', String(before));
          const r = await fetch(`${_origin()}/chat?${qs.toString()}`, { cache: 'no-store' });
          if (!r.ok) return [];
          const j = await r.json();
          const out = [];
          for (const item of (j.msgs || [])) {
            const norm = await bc.freepost.normalize({ env: item.env, anchor, ts: item.ts });
            if (norm) { norm.parsed = bc.chat.parse(norm.record); out.push(norm); }
          }
          return out;
        } catch { return []; }
      },

      // Open a live room: history() backfill + live anchor: FREE_POST feed, both
      // re-verified via bc.freepost.normalize, de-duped by eh, delivered
      // oldest-first to onMsg({...norm, parsed}). Returns { close() }.
      async open(roomTag, onMsg, opts = {}) {
        const addr = await _roomAddr(roomTag);
        if (!addr) throw new Error('chat: bad room ' + roomTag);
        const seen = new Set();
        const deliver = (norm) => { if (!norm || seen.has(norm.eh)) return; seen.add(norm.eh); norm.parsed = norm.parsed || bc.chat.parse(norm.record); try { onMsg(norm); } catch {} };
        const liveCb = async (m) => {
          if (m?.type !== 'FREE_POST' || !m.env?.record) return;
          const k = bc.chat.parse(m.env.record).kind;
          if (k !== 'chat' && k !== 'bug') return;
          deliver(await bc.freepost.normalize(m));
        };
        if (bc.ws?.available) {
          bc.ws.watchAnchor(addr, liveCb);
          try { bc.ws.sub(['anchor:' + addr], { presence: true }); } catch {}   // presence opt-in → online count
        }
        const hist = await bc.chat.history(roomTag, { limit: opts.limit || 200 });
        hist.sort((a, b) => (a.ts || 0) - (b.ts || 0));
        hist.forEach(deliver);
        return {
          room: roomTag, addr,
          close() { if (bc.ws?.available) { bc.ws.unwatchAnchor(addr, liveCb); try { bc.ws.unsub(['anchor:' + addr]); } catch {} } },
        };
      },

      // Pin an ephemeral message I authored onto the chain (bug bounty / durability).
      pin(eh, opts = {}) { return bc.freepost.promote(eh, { source: 'chat-pin', ...opts }); },
      mine(eh) { return bc.freepost.mine(eh); },
    };
  }

// ── bc.presence — hierarchical "who's online where" (Part D.3) ───────────────
// Thin client over bc.ws.setPresence/getPresence/onPresence: owns the
// announce debounce (≥2s of quiet after viewport settle) and the privacy cap
// (off/geo2/geo4/geo6, default geo6 — "announcing geo6 tells the relay
// operator a ~600m cell of your *viewport*, not necessarily your location").
// Wire protocol is counts-only; no address ever leaves the browser this way.
if (!bc.presence) {
    const _PRES_CAP_KEY = 'bc_v3_presence_cap';
    const _PRES_DEBOUNCE_MS = 2000;
    const _CAP_LEN = { off: 0, geo2: 2, geo4: 4, geo6: 6 };
    let _debounceTimer = null;
    let _lastSent = null;   // last (capped) gh actually sent — dedupe no-op re-announces

    function _getCap() {
      try { const v = localStorage.getItem(_PRES_CAP_KEY); return (v && v in _CAP_LEN) ? v : 'geo6'; } catch { return 'geo6'; }
    }
    function _applyCap(gh) {
      const len = _CAP_LEN[_getCap()] ?? 6;
      if (len <= 0) return '';   // 'off' — never announce finer than nothing
      return String(gh || '').toLowerCase().slice(0, len);
    }

    bc.presence = {
      getUserCap() { return _getCap(); },
      setUserCap(v) {
        if (!(v in _CAP_LEN)) return;
        try { localStorage.setItem(_PRES_CAP_KEY, v); } catch {}
        if (v === 'off') this.leave();
      },

      // Debounced announce — call on every viewport settle; only actually
      // sends after _PRES_DEBOUNCE_MS of quiet, and only when the capped gh
      // changed since the last send (userCap=geo2 never announces finer,
      // however often this is called with a longer raw gh).
      announce(gh, opts) {
        const capped = _applyCap(gh);
        const ping = !!(opts && opts.ping);   // deliberate locate-me ping (§2 privacy rule)
        clearTimeout(_debounceTimer);
        _debounceTimer = setTimeout(() => {
          if (capped === _lastSent && !ping) return;   // a ping always re-sends to refresh its relay-side TTL
          _lastSent = capped;
          try { bc.ws?.setPresence?.(capped, ping ? { ping: true } : undefined); } catch {}
        }, _PRES_DEBOUNCE_MS);
      },

      // On-demand refresh (not debounced, not capped — querying a place isn't
      // announcing your own location). Omit gh to refresh your own reading.
      request(gh) { try { bc.ws?.getPresence?.(gh || ''); } catch {} },

      // Bulk map query for the discover presence layer (Phase B): per-cell counts
      // at one grid level (2|4|6), optional prefix on deep zoom. Not capped —
      // asking the world's cell counts isn't announcing your own location. The
      // reply lands on onUpdate consumers as { type:'PRESENCE_MAP', cells, ... }.
      requestMap(level, prefix) { try { bc.ws?.getPresenceMap?.(level, prefix); } catch {} },

      onUpdate(cb)  { bc.ws?.onPresence?.(cb); },
      offUpdate(cb) { bc.ws?.offPresence?.(cb); },

      leave() {
        clearTimeout(_debounceTimer);
        _lastSent = '';
        try { bc.ws?.setPresence?.(''); } catch {}
      },
    };
  }

// ── bc.mesh — topic gossip over bc.rtc + tab cache (Part B) ──────────────────
// Optional accelerator layered on top of Part A (envelopes) and D (viewport
// subs): the relay path always keeps working — mesh is peer-only, best-effort,
// entirely inert unless bc.rtc is enabled (WIF mode + user opt-in, same honest
// limitation as bc.rtc itself). Call joinTopic/leaveTopic ALONGSIDE (not
// instead of) bc.ws.watchAnchor/unwatchAnchor for the same address.
if (!bc.mesh) {
    const _MESH_CACHE_PREFIX = 'bc_v3_mesh_cache_';
    const _MESH_CACHE_CAP = 200;
    const _MESH_CACHE_TTL_MS = 24 * 3_600_000;
    const _MESH_MAX_HOP = 3;   // relay federation stays hop=1 independently (Part A.3)

    const _topics = new Map();   // addr → { tag }
    let _hooked = false;

    const _meshSeenEh = new Set(); const _meshSeenOrder = [];
    function _meshMarkSeen(eh) {
      if (_meshSeenEh.has(eh)) return false;
      _meshSeenEh.add(eh); _meshSeenOrder.push(eh);
      while (_meshSeenOrder.length > 2000) _meshSeenEh.delete(_meshSeenOrder.shift());
      return true;
    }

    function _meshCacheKey(tag) { return _MESH_CACHE_PREFIX + tag; }
    function _meshCacheLoad(tag) {
      try {
        const arr = JSON.parse(localStorage.getItem(_meshCacheKey(tag)) || '[]');
        const cutoff = Date.now() - _MESH_CACHE_TTL_MS;
        return arr.filter(e => e.ts >= cutoff);
      } catch { return []; }
    }
    function _meshCacheAdd(tag, env) {
      const arr = _meshCacheLoad(tag);
      arr.push({ env, ts: Date.now() });
      try { localStorage.setItem(_meshCacheKey(tag), JSON.stringify(arr.slice(-_MESH_CACHE_CAP))); } catch {}
    }

    // Peer discovery: relay tells us who else is on this anchor: channel
    // (opt-in, Part B) — feed those addrs straight into bc.rtc's mesh join.
    function _onPresenceMsg(m) {
      if (!m?.channel || !m.channel.startsWith('anchor:')) return;
      const addr = m.channel.slice(7);
      if (!_topics.has(addr)) return;
      if (m.type === 'CHANNEL_PRESENCE') bc.rtc.join(m.channel, m.addrs || []);
      else if (m.type === 'CHANNEL_PRESENCE_JOIN' && m.addr) bc.rtc.join(m.channel, [m.addr]);
      // LEAVE: bc.rtc has no per-peer eviction API — a departed peer's data
      // channel simply goes stale (canReach() already reflects that); no
      // action needed here, same honest limitation as the rest of bc.rtc.
    }

    // Gossip receipt from a mesh peer (not the relay) — verify, dedupe, cache,
    // dispatch to the SAME consumers as a relay FREE_POST (bc.ws.injectAnchorEvent
    // — existing watchAnchor(addr, cb) code needs zero changes), then forward.
    async function _onRtcMsg(m) {
      const payload = m?.payload;
      if (!payload || payload.type !== 'FREE_POST_GOSSIP' || !payload.env) return;
      const v = await bc.util.freepost.verifyEnvelope(payload.env);
      if (!v.ok) return;
      if (!_meshMarkSeen(v.eh)) return;

      for (const [addr, t] of _topics) {
        _meshCacheAdd(t.tag, payload.env);
        bc.ws?.injectAnchorEvent?.({ type: 'FREE_POST', anchor: addr, env: payload.env, ts: Date.now(), _mesh: true });
      }
      const hop = (payload.hop || 0) + 1;
      if (hop > _MESH_MAX_HOP) return;   // in-mesh hop cap (relay federation is hop=1, separately)
      for (const [addr] of _topics) bc.rtc.broadcast('anchor:' + addr, { type: 'FREE_POST_GOSSIP', env: payload.env, hop });
    }

    bc.mesh = {
      get active() { return _topics.size > 0; },

      // `tag` is the human anchor string (e.g. '#MARKET', '#geo_w4rq') — keys
      // the localStorage cache with the SAME convention the server-side
      // ephemeral buffer uses (A.4), so cachedEphemeralFor() can be merged
      // into a snapshot the identical way. No-op (returns false) unless
      // bc.rtc is enabled — callers keep using the relay path either way.
      joinTopic(addr, tag) {
        if (!addr || !bc.rtc?.enabled) return false;
        if (!_hooked) { bc.ws?.onMsg(_onPresenceMsg); bc.rtc.onMsg(_onRtcMsg); _hooked = true; }
        _topics.set(addr, { tag: tag || addr });
        bc.ws?.sub?.(['anchor:' + addr], { presence: true });
        return true;
      },
      leaveTopic(addr) {
        if (!_topics.has(addr)) return;
        _topics.delete(addr);
        try { bc.rtc?.leave?.('anchor:' + addr); } catch {}
      },

      // A.4-shaped { tag: [env,...] } — merged into bc.lightIndex's SNAP_RES
      // so peer tabs get mesh-only ephemeral coverage too (Part B).
      cachedEphemeralFor(tags) {
        const out = {};
        for (const tag of (tags || [])) {
          const arr = _meshCacheLoad(tag);
          if (arr.length) out[tag] = arr.map(e => e.env);
        }
        return out;
      },
    };
  }

bc.autoprocess = {
    _running: false,
    _lastBroadcast: 0,
    _timer: null,

    _dailyKey() { return 'bc_v3_daily_' + new Date().toDateString(); },
    _getDailySpend() { return parseInt(localStorage.getItem(this._dailyKey()) || '0'); },
    _addDailySpend(sats) {
      const k = this._dailyKey();
      localStorage.setItem(k, String(this._getDailySpend() + sats));
    },

    // Contract / spend-sensitive drafts that run through a dedicated executor.
    // These touch contract UTXOs / liveness-coins / CLTV outputs — not plain OP_RETURN —
    // so they stay manual unless a policy sets caps.allowExecutors.
    _EXECUTOR_KINDS: new Set([
      'scrypt_contract_action', 'scrypt_batch_action', 'scrypt_fulloutput_action',
      'tamagotchi_contract_action', 'tamagotchi_mint', 'pixel_contract_action',
      'ogtom_contract_action', // OGTOM cat spends and mints: a contract UTXO, never without a click
      'starling_contract_action', // Starling: every spend and mint of a bird, a contract UTXO, never without a click
      'host_stop', 'bookstore_buy', 'bookstore_state_action', 'datamarket_state_action', 'clawroll_channel',
      'mindmap_cltv_purchase', 'mindmap_cltv_claim', 'mindmap_cltv_reclaim',
      // token_send spends real token/ordinal UTXOs (and standard BSV-20 deploy+mint) —
      // must NOT be treated as a harmless zero-sat publish. Manual unless caps.allowExecutors.
      'token_send',
      // A new 1Sat ordinal (djNft / P16 mint): public and permanent, never without a click.
      'ordinal_inscribe',
      // Giving a 1Sat ordinal away (djNft gift): irreversible, never without a click.
      'ordinal_transfer',
      // Bonsai care action (ordinal to itself + BZ| record). Moves no money, but the module may let the owner opt in
      // to one-tap care (plan §10, Р-5: water / treat / shelter only) — pruning, wire, jin, repot stay a click.
      'ordinal_act',
      // PokerPotCore V4: claimPayout / resolve / openChallenge / challengeExpired / acceptProof
      'pokerPotCore_claimPayout', 'pokerPotCore_resolve', 'pokerPotCore_openChallenge', 'pokerPotCore_challengeExpired', 'pokerPotCore_acceptProof',
      // Poker V9 bisection covenant spends + escrow flow
      'pokerv9_deploy', 'pokerv9_bisect', 'pokerv9_resolve', 'pokerv9_settle_signed',
      'pokerv9_escrow_deploy', 'pokerv9_start_game',
    ]),
    // Everything this draft would pay to somebody, wherever the amount is written. meta.escrowOutput is a real output of the
    // broadcast below (_broadcastItem → buildOpReturn's third argument) while item.sats stays 0 — until 2026-12-24 the
    // "no spend" mode and the per-transaction and daily limits looked only at item.sats and never saw it.
    _paysOut(item) {
      const listed = (list) => Array.isArray(list) ? list.reduce((s, o) => s + (Number(o && (o.sats ?? o.satoshis)) || 0), 0) : 0;
      return Number(item?.sats || 0) + listed(item?.paymentOutputs) + listed(item?.meta?.payees) + Number(item?.meta?.escrowOutput?.satoshis || 0);
    },

    _isExecutorDraft(item) {
      if (item.type === 'scrypt_deploy') return true;
      return this._EXECUTOR_KINDS.has(item.plannedActionKind || '');
    },

    _isModeAuto(mode, item) {
      if (!mode || mode === 'disabled' || mode === 'manual' || mode === 'ask_every_time') return false;
      if (mode === 'auto_message_only') {
        const rt = item.record ? String(item.record).split('|')[0] : null;
        return rt === 'BT' && !this._isExecutorDraft(item) && !(this._paysOut(item) > 0);
      }
      // Publish-only: zero-sat plain OP_RETURN (settings sync, GP/PF/MM snapshots…), no executors.
      if (mode === 'auto_publish_no_spend') return !(this._paysOut(item) > 0) && !this._isExecutorDraft(item);
      // v2 plan Фаза 5.4 — "actor = me" auto-approve: a draft created by
      // executeAssignment() to fulfil a workflow step someone ELSE assigned to
      // me (meta.wfAssignment, set in shell.js executeAssignment/core.js's own
      // wfAssignment markSent hook) is narrower and more trustworthy than
      // blanket "auto_under_limit" — I already agreed to run this specific
      // workflow. Executor/cap gating below still applies unconditionally
      // (allowExecutors, maxSatsPerTx, dailyCap, cooldown, allowedRecordTypes).
      if (mode === 'auto_my_assigned_steps') return !!item.meta?.wfAssignment;
      if (mode === 'auto_under_limit') return true; // spend + executor gated in checkAndProcess
      return false;
    },

    async _broadcastItem(item, wif) {
      const old = bc.appStore?.stale?.(item); if (old) throw new Error(old);
      await bc.outbox.update(item.id, { status: 'broadcasting' });
      // 📡 Free Post (2026-09-05) — publishes over the relay, never as a
      // transaction. MUST be intercepted before the generic OP_RETURN tail
      // below, which would build and broadcast a real tx for it: the whole
      // point of the kind is that it costs nothing, and paying for it silently
      // would be the worst possible failure.
      //
      // It IS eligible for the unattended loop on purpose. `auto_publish_no_spend`
      // means "zero-sat plain publishes may go without a click", and a free
      // post is the strictest possible member of that set — it cannot spend at
      // all. A weather flow emitting a reading every 15 minutes is exactly the
      // case that mode exists for.
      if (item.type === 'freepost') {
        if (!item.record) throw new Error('free post has no record');
        if (!bc.ws?.connected) throw new Error('free posts go over the relay — no live connection');
        if (bc.wallet?.mode !== 'wif') throw new Error('free posts need a WIF-mode wallet (an external wallet cannot sign an arbitrary envelope)');
        const { eh } = await bc.freepost.publish(item.record, (item.anchors || []).map(String));
        const marker = 'fp_' + String(eh || '').slice(0, 24);   // never txid-shaped — there is no transaction
        await bc.outbox.markSent(item.id, marker, { rec: item.record });
        bc.txHistory?.record(item, marker, 'sent');
        return marker;
      }
      // Executor-dispatched actions (bookstore, tamagotchi, pixel, etc.) — delegate to executor
      const pk = item.plannedActionKind || '';
      if (pk === 'datamarket_state_action' && bc.pay?.executeStateDraft) {
        if (!wif) throw new Error('WIF required for Data Market state actions');
        const { txid } = await bc.pay.executeStateDraft(item);
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if ((pk === 'bookstore_buy' || pk === 'bookstore_state_action') &&
           typeof window.__v3BookstoreExecuteDraft === 'function') {
        if (!wif) throw new Error('WIF required for bookstore executor');
        const result = await window.__v3BookstoreExecuteDraft(item);
        const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Bookstore executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (pk === 'clawroll_channel' && typeof window.__crChannelExecuteDraft === 'function') {
        if (!wif) throw new Error('WIF required for ClawRoll channel executor');
        const result = await window.__crChannelExecuteDraft(item);
        const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('ClawRoll channel executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (pk === 'host_stop' && bc.hosts?._executeStopDraft) {
        if (!wif) throw new Error('WIF required to spend liveness-coin');
        const result = await bc.hosts._executeStopDraft(item);
        const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Host stop executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if ((pk === 'pokerPotCore_claimPayout' || pk === 'pokerPotCore_resolve' || pk === 'pokerPotCore_openChallenge' || pk === 'pokerPotCore_challengeExpired' || pk === 'pokerPotCore_acceptProof') &&
           typeof window.__v3PokerPotCoreExecuteDraft === 'function') {
        if (!wif) throw new Error('WIF required for PokerPotCore executor');
        const result = await window.__v3PokerPotCoreExecuteDraft(item);
        const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('PokerPotCore executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (pk.startsWith('pokergroth_') && typeof window.__pokerGrothExecuteDraft === 'function') {
        if (!wif) throw new Error('WIF required for poker executor');
        const result = await window.__pokerGrothExecuteDraft(item);
        const txid = String(result?.txid || result || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Poker executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (pk.startsWith('pokerv9_') && typeof window.__pokerV9ExecuteDraft === 'function') {
        if (!wif) throw new Error('WIF required for V9 bisection executor');
        const result = await window.__pokerV9ExecuteDraft(item);
        const txid = String(result || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('V9 executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (pk === 'scrypt_contract_action') {
        // BUG #11: lazy-load scrypt-lib.js here instead of just failing —
        // see window.__bcEnsureScryptLib's comment above for why this was
        // silently unreachable whenever autoprocess fired before the user
        // had ever opened Smart Contracts in this tab.
        // BUG #38: pass bc through so the loader can also call
        // bc_scrypt_lib.init(bc) if this tab never opened Smart Contracts —
        // without _bc set, gateSpendExecution() throws "bc.scrypt not
        // initialized" even though the executor function itself now exists.
        if (typeof window.__v3ScryptExecuteDraft !== 'function' || !window.bc_scrypt_lib?._bc) await window.__bcEnsureScryptLib?.(bc);
        if (typeof window.__v3ScryptExecuteDraft !== 'function') throw new Error('sCrypt beta executor unavailable — scrypt-lib.js failed to load');
        if (!wif) throw new Error('WIF required for sCrypt beta executor');
        const result = await window.__v3ScryptExecuteDraft(item);
        const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('sCrypt executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (pk === 'token_send' && typeof window.__v3ContractsExecuteDraft === 'function') {
        if (!wif) throw new Error('WIF required for token send/deploy executor');
        const result = await window.__v3ContractsExecuteDraft(item);
        const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Token executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (pk === 'tamagotchi_contract_action' || pk === 'tamagotchi_mint') {
        // BUG #46: lazy-load tamagotchi.js here instead of silently falling through
        // to the generic plain-OP_RETURN broadcast below — this branch used to only
        // fire when window.__v3TamagotchiExecuteDraft already happened to exist (i.e.
        // /tamagotchi was still the mounted page), and otherwise fell all the way
        // through to code that has no idea how to build a Tamagotchi contract spend.
        if (typeof window.__v3TamagotchiExecuteDraft !== 'function') await window.__bcEnsureTamagotchiLib?.();
        if (typeof window.__v3TamagotchiExecuteDraft !== 'function') throw new Error('Tamagotchi sandbox executor unavailable — tamagotchi.js failed to load');
        if (!wif) throw new Error('WIF required for Tamagotchi executor');
        const result = await window.__v3TamagotchiExecuteDraft(item);
        const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Tamagotchi executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (pk === 'ogtom_contract_action') {
        if (typeof window.__v3OgtomExecuteDraft !== 'function') await window.__bcEnsureOgtomLib?.();
        if (typeof window.__v3OgtomExecuteDraft !== 'function') throw new Error('OGTOM executor unavailable — ogtom.js failed to load');
        if (!wif) throw new Error('WIF required for the OGTOM executor');
        const result = await window.__v3OgtomExecuteDraft(item);
        const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('OGTOM executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (pk === 'starling_contract_action') {
        if (typeof window.__v3StarlingExecuteDraft !== 'function') await window.__bcEnsureStarlingLib?.();
        if (typeof window.__v3StarlingExecuteDraft !== 'function') throw new Error('Starling executor unavailable — starling.js failed to load');
        if (!wif) throw new Error('WIF required for the Starling executor');
        const result = await window.__v3StarlingExecuteDraft(item);
        const txid = String(result?.txid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Starling executor returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      // 1Sat ordinal inscription (djNft / P16 mint). The record rides in
      // meta.record, never in item.record, so a build without this branch can
      // only fail — it can never fall through to the plain OP_RETURN path below
      // and publish the breadcrumb without the inscription.
      if (pk === 'ordinal_inscribe') {
        if (!wif) throw new Error('WIF required to inscribe an ordinal');
        const m = item.meta || {};
        const hex = await bc.bsv.buildInscriptionTx(wif, { contentType: m.contentType, contentHex: m.contentHex, record: m.record, anchors: item.anchors || [], payTo: m.payTo });
        const rawTxid = await bc.bsv.broadcast(hex);
        const txid = String(rawTxid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Broadcast returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      // 1Sat ordinal transfer (djNft gift). No record at all: without this branch
      // the draft can only fail, never publish anything.
      if (pk === 'ordinal_transfer') {
        if (!wif) throw new Error('WIF required to send an ordinal');
        const m = item.meta || {};
        const hex = await bc.bsv.buildOrdinalTransferTx(wif, { outpoint: m.outpoint, toAddress: m.toAddress });
        const rawTxid = await bc.bsv.broadcast(hex);
        const txid = String(rawTxid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Broadcast returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      // Bonsai care action: the ordinal goes to the same wallet, the journal record rides along.
      if (pk === 'ordinal_act') {
        if (!wif) throw new Error('WIF required to care for a Bonsai');
        const m = item.meta || {};
        const hex = await bc.bsv.buildOrdinalActTx(wif, { outpoint: m.outpoint, record: m.record, portrait: m.portrait, child: m.child });
        const rawTxid = await bc.bsv.broadcast(hex);
        const txid = String(rawTxid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Broadcast returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      if (item.type === 'scrypt_deploy') {
        const hex = wif
          ? await bc.bsv.buildScryptDeployTx(wif, item)
          : await bc.bsv.buildScryptDeployTxYours(bc.wallet.getAddress(), item);
        const rawTxid = await bc.bsv.broadcast(hex);
        const txid = String(rawTxid || '').replace(/^"+|"+$/g, '');
        if (!txid) throw new Error('Broadcast returned no txid');
        await bc.outbox.markSent(item.id, txid);
        bc.txHistory?.record(item, txid, 'sent');
        return txid;
      }
      const extraOut = item.meta?.payees || item.meta?.escrowOutput || null;
      const _sgnr = bc.wallet.signer();
      let txid;
      if (_sgnr.selfBroadcasts) {
        txid = String(await _sgnr.submitOpReturn(item.record, item.anchors || [], extraOut)).replace(/^"+|"+$/g, '');
      } else {
        const hex = await _sgnr.buildOpReturn(item.record, item.anchors || [], extraOut);
        const rawTxid = await bc.bsv.broadcast(hex);
        txid = String(rawTxid || '').replace(/^"+|"+$/g, '');
      }
      if (!txid) throw new Error('Broadcast returned no txid');
      await bc.outbox.markSent(item.id, txid);
      return txid;
    },

    async checkAndProcess() {
      if (this._running) return;
      this._running = true;
      try {
        if (!bc.wallet?.isConnected?.()) return;
        const wif = bc.wallet.mode === 'wif' ? bc.wallet?.getWif?.() : null;

        // listPendingMine(), not listPending() — the analysis-2026-08-22 §5.5
        // structural half of BUG-01. Another wallet's drafts are not offered to
        // this timer at all, rather than offered and then refused once a minute.
        // The per-item signerBlockReason() check below stays: it is what covers
        // legacy drafts with no authorAddr, and a guard that only works because
        // an earlier filter happened to hold is not a guard.
        const pending = await bc.outbox.listPendingMine().catch(() => []);
        const eligible = pending.filter(i => i.status === 'needs_approval' && i.type !== 'system_log' && (i.record || (i.plannedActionKind || '').startsWith('pokergroth_') || (i.plannedActionKind || '').startsWith('pokerv9_')));

        for (const item of eligible) {
          // BUG-01 (browser QA 2026-08-21) — THE fix for the wrong-signer bug.
          // bc_v3_outbox is one localStorage queue shared by every tab on this
          // origin, and this loop happily broadcast anything in it with
          // whatever wallet its own tab has connected. With the Owner
          // preparing a WF_ASSIGN in one tab and the assignee's wallet
          // connected in another, the assignee's autoprocess timer picked up
          // the Owner's offer and signed it — verified on-chain (txids
          // 05f3aee0…f667 and 5201701b…a6b8, both funded and signed by the key
          // for 1BkxJaob…kAoL, the very address the record assigns). Refuse,
          // loudly in the audit log, and leave the draft for its author.
          const _signerBlock = bc.outbox.signerBlockReason?.(item) || '';
          if (_signerBlock) {
            if (!this._signerWarned) this._signerWarned = {};
            if (!this._signerWarned[item.id]) {
              this._signerWarned[item.id] = true;
              bc.outbox.addAuditLog({
                label: 'Auto-broadcast skipped — wrong wallet for this draft',
                detail: `${item.label || item.id} — ${_signerBlock}`,
                source: 'autoprocess', step: 'policy:signer_mismatch',
                meta: { itemId: item.id, authorAddr: item.authorAddr || null },
              });
            }
            continue;
          }
          // A draft a browser AI agent queued through WebMCP (bc.outbox.beginAgentWindow)
          // always waits for the person's click, whatever the Policy says: the agent may
          // have been steered by text it read on the page.
          if (item.meta?.viaWebMcp) continue;
          // Same rule for a draft an AG agent proposed outside its declared permissions, and for
          // every draft a headless runner parked in assisted mode ("assisted" means: a person decides).
          if (item.meta?.agentHold) continue;
          const entityId = item.agentId || item.appId || bc.settings.canonModuleId(item.source) || null;
          const policy = await bc.settings.getPolicy(entityId).catch(() => ({}));
          const mode = policy.mode || 'manual';
          if (!this._isModeAuto(mode, item)) continue;

          // Version-pinned trust: if auto-execution was granted for a specific code
          // version and the module/app code has since changed on-chain, do NOT inherit
          // the trust — fall back to manual and flag once, so the user re-consents.
          if (policy.codeVersion) {
            const settings = await bc.settings.get().catch(() => null);
            const curVer = bc.settings.moduleCodeVersion(entityId, settings);
            if (curVer && curVer !== policy.codeVersion) {
              if (!this._versionWarned) this._versionWarned = {};
              if (!this._versionWarned[entityId]) {
                this._versionWarned[entityId] = true;
                bc.outbox.addAuditLog({ label: `Auto-execution paused for "${entityId}" — code version changed`, detail: `granted for ${String(policy.codeVersion).slice(0,12)}…, now ${String(curVer).slice(0,12)}… — re-enable in Policy to re-consent`, source: 'autoprocess', step: 'policy:version_mismatch' });
              }
              continue;
            }
          }

          const caps = policy.caps || {};
          // Contract/spend executor drafts (sCrypt, CLTV, bookstore, host-stop…) never
          // auto-fire unless this policy explicitly opted in — even under auto modes.
          if (this._isExecutorDraft(item) && !caps.allowExecutors) continue;
          // Фаза 3.1 (aaa-platform-master-plan-2026-08-10) — a draft above
          // requireCosignAboveSats is explicitly NOT something the unattended
          // autoprocess loop should silently redirect into a new pending
          // cosign draft on its own; the whole point of the gate is a human
          // noticing a large payment, not a background timer routing around
          // them. Skip it here — same as the sats-cap skip a few lines down
          // — leaving it 'needs_approval' for a human to broadcast manually
          // (shell.js broadcastDraft is what actually performs the redirect).
          // NOT `window.BitClawCosignGate?.requiresCosign(...)`: outbox-cosign-gate.js
          // is loaded lazily by shell.js (_loadGuardModule), and core.js's
          // autoprocess timer can fire before that resolves — with `?.` an
          // unloaded module and "no threshold configured" are indistinguishable,
          // and the unattended loop would broadcast exactly the large payment the
          // threshold exists to hold back. requiresCosign is a pure predicate over
          // policy.caps, so the fallback below is its exact equivalent rather than
          // a weaker approximation; the module stays the single source of truth
          // whenever it IS loaded, so the two cannot drift into different answers
          // without this line failing its own test.
          //
          // 2026-08-11 (first live run): this fallback originally read ONLY
          // item.sats, same bug as outbox-cosign-gate.js's requiresCosign
          // before this date — every payment-shaped draft (wallet_payment,
          // mindmap_payment, payment_split) sets item.sats to a literal 0 and
          // carries the real amount in paymentOutputs[]. Mirrors the fix
          // there: sum item.sats + paymentOutputs[].sats.
          const _fallbackDraftSats = (it) => this._paysOut(it);
          // 2026-08-11 (same live run): a cosign draft's own output carries
          // the same sats as the payment it replaced, so without this check
          // the loop would perpetually skip broadcasting it too (not an
          // infinite redirect chain the way checkAndRedirect's version was —
          // autoprocess only ever skips, never redirects — but still wrong:
          // a cosign draft would never auto-broadcast even once the operator
          // wants it to). Mirrors requiresCosign()'s own guard.
          const _isCosignOutput = item?.meta?.cosignReason === 'outbox_policy.requireCosignAboveSats';
          const _needsCosign = _isCosignOutput ? false : (
            window.BitClawCosignGate
              ? window.BitClawCosignGate.requiresCosign(item, policy)
              : (Number(caps.requireCosignAboveSats || 0) > 0 && _fallbackDraftSats(item) > Number(caps.requireCosignAboveSats || 0))
          );
          if (_needsCosign) continue;
          // Hard ceiling regardless of what caps.* says: per-entity caps can come
          // from a third-party app's manifest (installApp() copies app.outboxCaps
          // in verbatim, see bc.settings.installApp caller) or a user-edited Policy
          // form. Neither of those should be able to push auto-broadcast past a
          // sane absolute limit — clamp instead of trusting the declared value
          // outright (docs/optimization-plan.md § 2.7). installApp() already
          // forces mode:'manual' so this only bites once a user has explicitly
          // flipped an entity to an auto mode.
          const _HARD_MAX_AUTO_SATS_PER_TX = 50_000;
          const _HARD_MAX_AUTO_DAILY_CAP   = 250_000;
          const maxSatsPerTx  = Math.min(caps.maxSatsPerTx  ?? 1000,  _HARD_MAX_AUTO_SATS_PER_TX);
          const dailyCap      = Math.min(caps.dailySpendCap ?? 10000, _HARD_MAX_AUTO_DAILY_CAP);
          const cooldownMs    = (caps.cooldownSec   ?? 30) * 1000;
          const allowedTypes  = caps.allowedRecordTypes
            ? caps.allowedRecordTypes.split(',').map(s => s.trim()).filter(Boolean)
            : [];

          if (Date.now() - this._lastBroadcast < cooldownMs) continue;

          const daily = this._getDailySpend();
          if (daily >= dailyCap) {
            bc.outbox.addAuditLog({ label: 'Daily cap reached — auto-processing paused', detail: `${daily}/${dailyCap} sats spent today`, source: 'autoprocess', step: 'cap:daily' });
            break;
          }

          // v2 plan Фаза 5.4 — "actor=me" mode still respects the per-TX sats cap
          // (same as auto_under_limit); an assignment's own paymentOutputs could
          // otherwise exceed it silently.
          // BUG #19 (found live, Act 15 continuation — different bug class,
          // autoprocess policy caps rather than display): this compared
          // `item.sats` directly, but the SAME function's own comment 10 lines
          // up (2026-08-11, the requiresCosign fallback fix) already
          // documents that every payment-shaped draft (wallet_payment,
          // mindmap_payment, payment_split) sets item.sats to a literal 0 and
          // carries the real spend in item.paymentOutputs[] instead —
          // _fallbackDraftSats() exists specifically to sum both. That helper
          // was wired into the cosign-gate check right below it, but this
          // maxSatsPerTx gate a few lines further down was never updated to
          // match — so a payment-shaped draft of ANY size sailed through
          // "auto_under_limit"'s whole per-tx cap unconditionally
          // (`0 > maxSatsPerTx` is always false), and the daily-spend
          // accounting below (`if (item.sats > 0) this._addDailySpend(...)`)
          // never counted it either, so the daily cap silently undercounted
          // real spend for the same category of draft. Both are the actual
          // enforcement mechanism "auto_under_limit"/"up to N sats" promises
          // the user — fixed to use the same _fallbackDraftSats(item) helper
          // already proven correct for the cosign gate, at both call sites.
          // scrypt_deploy/scrypt_call fee blindspot (found live-testing demo 53,
          // 2026-09-04): the real miner fee is ~0.1 sat/byte over the ENTIRE
          // locking script (buildScryptDeployTx's own _fee formula) — for a
          // contract with a large from-scratch EC-math script (blindEscrow's
          // ~2.9MB, SECP256K1.verifySig unrolled in Script) that's ~293,000
          // sats, dwarfing item.sats (the contract's face value, e.g. 5000).
          // _fallbackDraftSats only ever summed item.sats + paymentOutputs — a
          // policy promising "auto-broadcast up to 20,000 sats" could silently
          // commit ~15x that on a deploy this cap was never told about.
          // Estimate real script size from the draft's own lockingScriptHex
          // when the server included it (small contracts), else from the
          // installed adapter's TEMPLATE_HEX (oversized contracts deliberately
          // omit lockingScriptHex from the draft — see _scDraftReady's comment
          // in liquid_fast.html, 2026-09-04 fix). If neither is available,
          // fail safe: treat the cost as unknown and never auto-broadcast it.
          const _scryptFeeEstimate = (it) => {
            if (it.type !== 'scrypt_deploy' && it.type !== 'scrypt_call') return 0;
            let scriptBytes = null;
            if (it.lockingScriptHex) scriptBytes = it.lockingScriptHex.length / 2;
            else {
              try {
                const adapter = window.bc_scrypt_lib?.getAdapter?.(it.contract || it.meta?.contractName || '');
                if (adapter?.TEMPLATE_HEX) scriptBytes = adapter.TEMPLATE_HEX.length / 2;
              } catch {}
            }
            if (scriptBytes == null) return Infinity; // unknown cost — never auto-broadcast blind
            return Math.ceil(scriptBytes * 0.1) + 700; // mirrors buildScryptDeployTx's fee formula, generous margin
          };
          const _draftSats = _fallbackDraftSats(item) + _scryptFeeEstimate(item);
          if ((mode === 'auto_under_limit' || mode === 'auto_my_assigned_steps') && _draftSats > maxSatsPerTx) continue;

          const recType = item.record ? String(item.record).split('|')[0] : null;
          if (allowedTypes.length && recType && !allowedTypes.includes(recType)) continue;

          try {
            const txid = await this._broadcastItem(item, wif);
            this._lastBroadcast = Date.now();
            // BUG #19 continued: same _draftSats fix applied to daily-cap
            // accounting — was `if (item.sats > 0)`, silently skipping the
            // running total for every payment-shaped draft.
            if (_draftSats > 0) this._addDailySpend(_draftSats);
            bc.outbox.addAuditLog({
              label: `Auto-broadcast: ${item.label}`,
              detail: `txid: ${txid.slice(0, 16)}…  mode: ${mode}`,
              source: 'autoprocess', step: 'auto:sent',
              meta: { itemId: item.id, txid, mode },
            });
          } catch (e) {
            await bc.outbox.markFailed(item.id, e.message).catch(() => {});
            bc.outbox.addAuditLog({
              label: `Auto-broadcast failed: ${item.label}`,
              detail: e.message,
              source: 'autoprocess', step: 'auto:failed',
              meta: { itemId: item.id, error: e.message },
            });
          }
        }
      } finally {
        this._running = false;
      }
    },

    /** Is the unattended timer armed in THIS tab? The Outbox banner pairs this
     * with settings.listAutoPolicies(): a policy with no timer sends nothing,
     * and a timer with no policy sends nothing — the person needs to be told
     * which of the two they are looking at. */
    isRunning() { return !!this._timer; },

    start(intervalMs = 30000) {
      if (this._timer) return;
      setTimeout(() => this.checkAndProcess(), 6000);
      this._timer = setInterval(() => this.checkAndProcess(), intervalMs);
    },

    stop() {
      if (this._timer) { clearInterval(this._timer); this._timer = null; }
    },
  };

if (!bc.lightIndex) bc.lightIndex = (() => {
    const HOST_ID_PREFIX = 'light-indexer:';
    const MAX_ITEMS = 2000, SERVE_ITEMS = 300;
    let _cfg = null, _timer = null, _snap = null, _served = 0, _lastScanMs = 0, _wsHandler = null;

    async function _scan() {
      if (!_cfg) return;
      const t0 = Date.now();
      const items = (_snap?.items || []).slice();
      const have = new Set(items.map(i => i.txid));
      for (const tag of _cfg.anchors) {
        const addr = bc.util?.addressFromHashtag?.(tag);
        if (!addr) continue;
        const hist = await bc.v2data.fetchHistory(addr, { fresh: true }).catch(() => []);
        for (const row of (Array.isArray(hist) ? hist : []).slice(0, 60)) {
          const txid = row.tx_hash || row.txid;
          if (!txid || have.has(txid)) continue;
          const tx = await bc.v2data.fetchTx(txid, { fresh: false }).catch(() => null);
          if (!tx) continue;
          for (const vout of tx.vout || []) {
            const asm = vout.scriptPubKey?.asm || '';
            if (!asm.includes('OP_RETURN')) continue;
            const rec = bc.v2data._decodeOpReturn?.(asm);
            if (rec && rec.includes('|')) {
              have.add(txid);
              items.push({ txid, anchor: tag, record: rec.slice(0, 2000), type: rec.split('|')[0], ts: tx.time || 0 });
              break;
            }
          }
        }
      }
      items.sort((a, b) => (b.ts || 0) - (a.ts || 0));
      _snap = {
        kind: _cfg.kind, anchors: _cfg.anchors.slice(),
        generatedAt: Math.floor(Date.now() / 1000), tip: null,
        count: items.length, items: items.slice(0, MAX_ITEMS),
        _lightIndexer: bc.wallet?.getAddress?.() || true,
      };
      _lastScanMs = Date.now() - t0;
      bc.hosts?.touch?.(HOST_ID_PREFIX + _cfg.kind, `scan: ${items.length} records (${_lastScanMs}ms)`);
    }

    function _onWsMsg(msg) {
      const p = msg?.payload;
      if (!p || p.type !== 'SNAP_REQ' || !_cfg) return;
      if (p.kind && p.kind !== _cfg.kind) return;
      if (!msg.from || !bc.ws?.connected) return;
      _served++;
      const items = (_snap?.items || []).slice(0, Math.min(Number(p.limit) || SERVE_ITEMS, SERVE_ITEMS));
      // Part B: mesh-cached FREE_POSTs for this kind's own anchors — same
      // unsigned, clearly-marked `ephemeral` field the server-side indexer's
      // EPHEMERAL_BUFFER uses (A.4), so a peer light-indexer gains ephemeral
      // coverage for free without any consumer-side changes.
      const ephemeral = bc.mesh?.cachedEphemeralFor?.(_cfg.anchors) || {};
      bc.ws.send(msg.from, {
        type: 'SNAP_RES', kind: _cfg.kind,
        snapshot: {
          ..._snap, items, count: items.length, _truncated: (_snap?.items || []).length > items.length,
          ...(Object.keys(ephemeral).length ? { ephemeral } : {}),
        },
      }, { hint: 'snap', timeout: 5000 }).catch(() => {});
    }

    const api = {
      running: () => !!_cfg,
      status: () => _cfg ? { running: true, kind: _cfg.kind, anchors: _cfg.anchors, items: _snap?.items?.length || 0, lastScanMs: _lastScanMs, served: _served } : { running: false },
      snapshot: () => _snap,

      async start(opts = {}) {
        const anchors = (opts.anchors || []).map(s => String(s).trim()).filter(Boolean);
        if (!anchors.length) throw new Error('anchors required');
        if (_cfg) api.stop();
        _cfg = { kind: opts.kind || 'custom', anchors, pollMs: Math.max(Number(opts.pollMs) || 60_000, 20_000) };
        _snap = null; _served = 0;
        // serve peers over UMS
        if (bc.ws?.available) {
          _wsHandler = _onWsMsg;
          bc.ws.onMsg(_wsHandler);
          const addr = bc.wallet?.getAddress?.();
          if (addr) { try { bc.ws.sub(['addr:' + addr]); } catch {} }
        }
        bc.hosts?.register?.({
          id: HOST_ID_PREFIX + _cfg.kind, module: 'shell', kind: 'light-indexer',
          title: '🗂 Light indexer: ' + _cfg.kind + ' (' + anchors.join(',') + ')',
          status:  () => api.status(),
          stop:    () => api.stop(),
          persist: () => ({ kind: _cfg?.kind, anchors: _cfg?.anchors, pollMs: _cfg?.pollMs }),
        });
        // Optional on-chain announce (HOST_REG + liveness-coin → outbox draft):
        // makes this tab discoverable at #HOSTS as kind:'light-indexer', which is
        // what bc.data's peer step scans — without it only peers that already
        // know this wallet address can SNAP_REQ us.
        if (opts.announce && bc.hosts?.announce) {
          try { await bc.hosts.announce(HOST_ID_PREFIX + _cfg.kind); }
          catch (e) { console.warn('[lightIndex] announce failed:', e?.message || e); }
        }
        await _scan().catch(() => {});
        _timer = setInterval(() => _scan().catch(() => {}), _cfg.pollMs);
        try { window.dispatchEvent(new CustomEvent('bc:lightindex:updated')); } catch {}
        return api.status();
      },

      stop() {
        if (_timer) { clearInterval(_timer); _timer = null; }
        if (_wsHandler && bc.ws) { try { bc.ws.offMsg(_wsHandler); } catch {} _wsHandler = null; }
        const kind = _cfg?.kind;
        _cfg = null;
        if (kind) { try { bc.hosts?.unregister?.(HOST_ID_PREFIX + kind, { forget: true }); } catch {} }
        try { window.dispatchEvent(new CustomEvent('bc:lightindex:updated')); } catch {}
      },

      // Consumer side: ask a peer tab for its snapshot over UMS.
      fetchFromPeer(peerAddr, kind, opts = {}) {
        if (!bc.ws?.connected) return Promise.reject(new Error('UMS not connected'));
        return new Promise((resolve, reject) => {
          const timeout = opts.timeout || 8000;
          const timer = setTimeout(() => { try { bc.ws.offMsg(handler); } catch {} reject(new Error('peer snapshot timeout')); }, timeout);
          const handler = (msg) => {
            const p = msg?.payload;
            if (!p || p.type !== 'SNAP_RES' || (kind && p.kind !== kind)) return;
            clearTimeout(timer);
            try { bc.ws.offMsg(handler); } catch {}
            resolve(p.snapshot || null);
          };
          bc.ws.onMsg(handler);
          bc.ws.send(peerAddr, { type: 'SNAP_REQ', kind, limit: opts.limit }, { hint: 'snap', timeout }).catch(err => {
            clearTimeout(timer); try { bc.ws.offMsg(handler); } catch {} reject(err);
          });
        });
      },
    };
    return api;
  })();

// ── Agent-runner bridge: UMS pushes from headless runners → local UX ─────────
// AGENT_NOTIFY → the same 'bc:agent:notify' DOM event browser-mode agents use;
// AGENT_DRAFT (assisted mode) → straight into bc.outbox, so the approval UI is
// the existing Outbox flow. Deduped by runner draft id — the same seen-set the
// «Pull drafts» button in Control Room uses, so push and pull never double-queue.
(function () {
    if (!bc.ws?.onMsg) return;
    const KEY = 'bc_v3_runner_draft_seen';
    // A draft that came over the network → a draft for my Outbox. ANYBODY can send AGENT_DRAFT to my address over the relay, so
    // nothing but the words of the request is taken over: no status, no payment output, no agent id that could pick up an
    // auto-send policy. agentHold: it waits for a person's click whatever the Policy says. Also used by «Pull drafts».
    bc.runnerDraft = (d, from) => {
      if (!d || typeof d !== 'object') return null;
      const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
      const meta = { runnerDraftId: str(d.id, 64) || null, agentId: str(d.agId, 64) || null, runnerFrom: str(String(from || ''), 60) || null, agentHold: true };
      for (const k of ['taskTxid', 'toAddr', 'wfId']) if (typeof d.meta?.[k] === 'string') meta[k] = d.meta[k].slice(0, 80);
      const base = { label: '🤖 [runner] ' + (str(d.label, 140) || 'Agent action'), source: 'agent-runner' };
      if (d.plannedActionKind === 'scrypt_contract_action') {
        if (!/^\w{1,64}$/.test(d.contract || '') || !/^\w{1,64}$/.test(d.method || '') || !/^[0-9a-f]{64}$/i.test(d.instanceTxid || '')) return null;
        const vout = Number(d.contractUtxo?.vout);
        return { ...base, type: 'scrypt_call', plannedActionKind: 'scrypt_contract_action', contract: d.contract, method: d.method, instanceTxid: d.instanceTxid,
          ...(Number.isInteger(vout) && vout >= 0 ? { contractUtxo: { vout } } : {}), params: d.params && typeof d.params === 'object' ? d.params : {}, anchors: [], meta };
      }
      if (!/^[A-Z][A-Z0-9_]{0,23}\|/.test(d.record || '') || d.record.length > 60000) return null;
      return { ...base, type: 'op_return', record: d.record, anchors: (Array.isArray(d.anchors) ? d.anchors : []).filter(a => typeof a === 'string').slice(0, 12), meta };
    };
    // Paid apps (Build App). The price stands in the manifest (`price: { sats }`); a purchase is APP_BUY|1|<appId>|<ML txid>|<sats>|<ts>[|<rate>] signed
    // by the buyer, and the same transaction pays the author at least the price of the manifest it names. Bought once, all later versions are
    // included. This is a door, not a lock: the code of an app is public on the chain. The shell asks access() before it opens an app.
    const BUYS = 'bc_v3_app_buys', TRIAL_MS = 5 * 60000;
    // The least a purchase must have paid under a manifest: { sats, cents, trial } or plain sats. A price in cents is counted by the rate the
    // purchase names: the price oracle signed it, and it must be from the days of the payment (pay-core.js appBuyLeast). 0 = it proves nothing.
    const _payCore = async () => { if (!window.bc_pay) await bc.loadModule?.('pay-core'); if (!window.BitClawOracleRabin) await bc.loadModule?.('oracle-rabin'); if (!window.bc_pay) throw new Error('the page is still loading, try again in a second'); return window.bc_pay; };
    const _least = async (t, rate, height) => {
      if (!t?.cents) return typeof t === 'number' ? t : t?.sats || 0;
      const P = await _payCore(), q = P.decodeQuote(rate); if (q) await bc.pay.verifyQuote(q);
      return P.appBuyLeast(t.cents, q, height > 0 ? await bc.spv.blockTime(height) : Date.now() / 1000) || 0;
    };
    const _rateAge = record => { const at = Number(String(record || '').split('|')[6]?.split('.')[1]); return at > 0 ? Date.now() / 1000 - at : Infinity; };   // seconds
    // What it costs now → { sats, rate }; rate: the signed rate as a field of the record, '' when nobody signed it just now.
    const _price = async t => {
      if (!t?.cents) return { sats: typeof t === 'number' ? t : t?.sats || 0, rate: '' };
      const P = await _payCore(), { sats, quote } = await bc.pay.priceOf({ ccy: 'USD', priceMinor: t.cents }), per = sats / t.cents;
      if (!(per >= 100 && per <= 1e6)) throw new Error('the exchange rate looks wrong, try again later'); return { sats: Math.ceil(sats), rate: quote?.verified ? P.encodeQuote(quote) : '' };
    };
    const _buys = () => { try { return JSON.parse(localStorage.getItem(BUYS) || '{}') || {}; } catch { return {}; } };
    const _owners = new Map();
    // The certificate of an app (nft-core.js), followed through its own transactions. `hint`: the transactions somebody says moved it; one that
    // does not spend the coin is skipped, and after the last one the chain is asked who spent it. → { minter, holders, last } | null (not such a certificate)
    async function _deed(appId, origin, hint, read) {
      if (!/^[0-9a-f]{64}_\d{1,4}$/.test(origin || '')) return null;
      if (!window.bc_nft) { await bc.loadModule?.('dm-core'); await bc.loadModule?.('nft-core'); }
      const N = window.bc_nft; if (!N?.deedOf) throw new Error('the page is still loading, try again in a second');
      const [t, n] = origin.split('_'), known = new Map(), view = async id => { if (!known.has(id)) { const v = N.view(await read(id)); if (v.txid !== id) throw new Error('a record came back wrong, try again in a minute'); known.set(id, v); } return known.get(id); };
      const v0 = await view(t), d = N.deedOf(v0); if (!d || d.origin !== origin || d.appId !== appId) return null;
      const told = (await Promise.all([...new Set(hint || [])].filter(x => /^[0-9a-f]{64}$/.test(x) && x !== t).slice(0, 80).map(x => view(x).catch(() => null)))).filter(Boolean);
      let where = N.openNft(v0, Number(n)); const holders = [], moves = []; if (!where) return null; const held = id => { if (where.owner) holders.push(where.owner); moves.push({ txid: id, owner: where.owner || '' }); }; held(t);
      for (let k = 0; k < 200 && where.kind !== 'gone'; k++) {
        let v = told.find(x => x.inputs.some(i => i.outpoint === where.outpoint));
        if (!v) {
          const [a, b] = where.outpoint.split('_'), s = await Promise.race([bc.v2data.checkOutputSpent(a, Number(b)).catch(() => null), new Promise(r => setTimeout(r, 6000, null))]);
          if (!s?.spent || !/^[0-9a-f]{64}$/.test(s.spendTxid || '')) {                     // not spent, or nobody can say: the holder is who the bytes name
            if (!s?.resolved && told.length < new Set((hint || []).filter(x => x !== t)).size) throw new Error('the owner of this app could not be read, try again in a minute');   // a move is known and was not read: paying the one before it is worse than waiting
            break;
          }
          v = await view(s.spendTxid); if (!v.inputs.some(i => i.outpoint === where.outpoint)) break;
        }
        const at = v.inputs.findIndex(i => i.outpoint === where.outpoint); let before = 0;
        for (const i of v.inputs.slice(0, at)) { const [a, b] = i.outpoint.split('_'); before += (await view(a)).outputs[Number(b)].sats; }
        where = N.step(where, v, before).where; held(v.txid);
      }
      return { minter: d.minter, holders, last: holders[holders.length - 1] || d.minter, moves };
    }
    const _setBuy = (id, v) => { try { localStorage.setItem(BUYS, JSON.stringify({ ..._buys(), [id]: { ..._buys()[id], ...v } })); } catch {} };
    bc.appStore = {
      price: m => { const n = m?.price?.sats ?? m?.price; return Number.isSafeInteger(n) && n > 0 ? n : 0; },
      // The price as the manifest gives it, `price: { sats }` or `price: { cents, trial }`, or as the list of apps does (price, cents, trial) → { sats, cents, trial } | null = free.
      // cents: whole US cents, turned into sats at the rate of the moment. trial: seconds; the app opens at once and the price is asked when they are used up.
      terms(m) {
        const p = m?.price && typeof m.price === 'object' ? m.price : m || {}, whole = (n, a, b) => Number.isSafeInteger(n) && n >= a && n <= b ? n : 0;
        const cents = whole(p.cents, 1, 10000), sats = cents ? 0 : this.price(m); return cents || sats ? { sats, cents, trial: whole(p.trial, 30, 3600) } : null;
      },
      // What it costs now, in sats.
      async quote(t) { return (await _price(t)).sats; },
      // Why a purchase that waited in the Outbox must not be sent any more, '' = it may: one paid at a rate of other days would not count.
      stale: d => { const age = String(d?.record || '').startsWith('APP_BUY|') ? _rateAge(d.record) : Infinity; return age > 86400 && age < Infinity ? 'The price of this purchase was worked out more than a day ago. Nothing was paid. Open the app and press the button again.' : ''; },
      // The free seconds of an app that opens at once: how many are left, and some more used.
      left(appId, t) { return Math.max(0, (t?.trial || 0) - (Number(_buys()[appId]?.used) || 0)); },
      spend(appId, sec) { _setBuy(appId, { used: Math.round(((Number(_buys()[appId]?.used) || 0) + sec) * 10) / 10 }); },
      // What the author asks for every NFT made in the app: whole US cents, 1 to 50 (manifest `mintFee: { cents }`). Anything else is no fee.
      mintFee: m => { const n = m?.mintFee?.cents; return Number.isSafeInteger(n) && n > 0 && n <= 50 ? n : 0; },
      startTrial(appId) { _setBuy(appId, { trialAt: Date.now() }); },
      // The certificate `origin` of the app and who held it when → { appId, at(height): the holder when that block was over, at(0): now } | null = there is
      // no such certificate. For the names that go with it (_foldDN). Throws when it cannot be read.
      async certificate(appId, origin) {
        const read = async txid => { const hex = await bc.v2data.fetchTxHex(txid).catch(() => null); if (!hex) throw new Error('a record could not be read, try again in a minute'); return hex; };
        const rows = new Map(((await bc.v2data.fetchHistory(bc.util.addressFromHashtag('#appdeed_' + appId), { fresh: true, zeroConf: true })) || []).map(r => [r.tx_hash || r.txid, r.height > 0 ? r.height : 0]));
        const list = (await Promise.resolve(bc.data?.fetch?.('apps')).catch(() => null))?.apps, path = list && Object.hasOwn(list, appId) && list[appId].deed?.origin === origin ? list[appId].deed.path : [];
        const d = await _deed(appId, origin, [...rows.keys(), ...(path || [])], read); if (!d) return null;
        const moves = await Promise.all(d.moves.map(async m => ({ owner: m.owner, h: rows.get(m.txid) || await bc.spv.txHeight(m.txid) })));
        return { appId, at: h => window.bc_nft.ownerAt(d.minter, moves, h) };
      },
      // Who owns an app now, and so who is paid: whoever signed its manifest, or, once the app has a certificate (an NFT, Build App → My apps →
      // Sell), whoever holds that. The list of apps only says which NFT it is; who made it and who holds it are read from its transactions, and
      // it counts only if the signer of the manifest made it or held it. → { addr, owners: everybody who ever owned it, deed: origin | null }
      async owner({ appId, mlTxid }) {
        const key = appId + mlTxid, c = _owners.get(key); if (c && Date.now() - c.at < 60000) return c.v;
        const read = async txid => { const hex = await bc.v2data.fetchTxHex(txid); if (!hex) throw new Error('a record could not be read, try again in a minute'); return hex; };
        const author = await bc.txEnvelope.provenSender(await read(mlTxid)); if (!author) throw new Error('the author of this app could not be read, try again');
        const list = (await Promise.resolve(bc.data?.fetch?.('apps')).catch(() => null))?.apps, known = list && !Array.isArray(list) && Object.hasOwn(list, appId) ? list[appId] : null;
        let deeds = known?.deed ? [[known.deed.origin, known.deed.path]] : [];
        if (!list && bc.v2data?.fetchHistory) {                                          // no list just now: the app's own address on the chain
          const rows = ((await bc.v2data.fetchHistory(bc.util.addressFromHashtag('#appdeed_' + appId)).catch(() => null)) || []).map(r => r.tx_hash || r.txid);
          deeds = rows.slice(0, 5).map(t => [t + '_0', rows]);
        }
        let v = { addr: author, owners: [author], deed: null };
        for (const [origin, hint] of deeds) {
          const d = await _deed(appId, origin, hint, read);
          if (d && (d.minter === author || d.holders.includes(author))) { v = { addr: d.last, owners: [...new Set([author, d.minter, ...d.holders])], deed: origin }; break; }
        }
        _owners.set(key, { at: Date.now(), v }); return v;
      },
      async access({ appId, mlTxid, price }) {
        const me = bc.wallet?.getAddress?.() || '', mine = _buys()[appId] || {}, prefix = `APP_BUY|1|${appId}|`; let unsure = false;
        if (me && mine.buyer === me) return { ok: true };
        // From the bytes: the server always has those, while the JSON form of a transaction runs into the explorer's limit most of the time.
        // Throws only when something could not be read; bytes that are not such a record are simply not a purchase.
        const read = async (txid) => {
          const hex = await bc.v2data.fetchTxHex(txid); if (!hex) throw new Error('a record could not be read, try again in a minute');
          const p = await bc.txEnvelope.parse({ rawtx: hex }), ok = p.ok && p.txid === String(txid).toLowerCase();
          return { rec: ok ? String(p.records[0]?.record || '') : '', outs: ok ? p.outputs : [], signer: () => ok ? bc.txEnvelope.provenSender(hex) : null };
        };
        const { addr: author, owners } = await this.owner({ appId, mlTxid });               // `author` = who is paid now; what earlier owners were paid counts too
        if (me === author) return { ok: true, author };
        const yes = () => { _setBuy(appId, { buyer: me }); return { ok: true, author }; };
        if (me) {
          if (bc.txHistory.list().some(h => h.txid && h.status !== 'failed' && String(h.record || '').startsWith(prefix) && (!h.fromAddr || h.fromAddr === me))) return yes();
          let unread = 0;                                          // not read is not "not bought": the card would ask for the money a second time
          // Read here and not by fetchHistory(), which answers "nothing" when it could not read. Payments not in a block yet are asked for too;
          // when nobody tells about those, the card says so.
          const at = '/address/' + bc.util.addressFromHashtag(`#appbuy_${appId}_${me}`), rows = p => bc.v2data.wocGet(at + p, { fresh: true }).then(x => (Array.isArray(x) ? x : x?.result) || []);
          const [old, now] = await Promise.all([rows('/confirmed/history?height=0&limit=1000'), rows('/unconfirmed/history').catch(() => { unsure = true; return []; })]);
          for (const r of [...now, ...old]) {
            try {
              const b = await read(r.tx_hash || r.txid); if (!b.rec.startsWith(prefix) || await b.signer() !== me) continue;
              const ml = b.rec.split('|')[3], m = ml === mlTxid ? null : await read(ml), f = m?.rec.split('|');
              const due = t => _least(t, b.rec.split('|')[6], r.height); let asked; if (!m) asked = await due(price); else { try { asked = f[0] === 'ML' && f[1] === appId && owners.includes(await m.signer()) ? await due(this.terms(JSON.parse(f.slice(4).join('|')))) : 0; } catch (e) { if (!(e instanceof SyntaxError)) throw e; asked = 0; } }
              if (asked > 0 && owners.some(a => b.outs.reduce((n, o) => n + (o.address === a ? Number(o.satoshis) : 0), 0) >= asked)) return yes();
            } catch { unread++; }
          }
          if (unread) throw new Error('it could not be checked whether you have bought this app, try again in a minute');
        }
        return { ok: false, author, unsure, trialMs: price?.trial ? this.left(appId, price) * 1000 : mine.trialAt ? Math.max(0, mine.trialAt + TRIAL_MS - Date.now()) : TRIAL_MS };
      },
      async buy({ appId, mlTxid, price, author, name }) {
        const me = bc.wallet?.getAddress?.(); if (!me) throw new Error('Connect a wallet first.');
        const waiting = (await bc.outbox.list()).filter(d => !d.txid && d.status !== 'rejected' && String(d.record || '').startsWith(`APP_BUY|1|${appId}|`)); let { sats, rate } = await _price(price);
        // Without a signed rate the payment would not count as a purchase later, so nothing is paid.
        if (price?.cents && !rate) { await bc.pay.quote({ force: true }); ({ sats, rate } = await _price(price)); if (!rate) throw new Error('The exchange rate could not be confirmed just now. Nothing was paid, try again in a minute.'); }
        // One purchase waits at a time. One made for another price, another version or an earlier owner is replaced: the button that asked for it named today's.
        for (const d of waiting) { const to = d.meta?.escrowOutput || {}; if (d.status === 'broadcasting' || (to.address === author && String(d.record).split('|')[3] === mlTxid && Math.abs(to.satoshis - sats) <= sats / 10 && (!price?.cents || _rateAge(d.record) < 43200))) return d; await bc.outbox.remove(d.id); }
        const draft = await bc.outbox.addDraft({ label: `Buy the app “${String(name || appId).slice(0, 50)}”: ${sats} sats to its owner`, type: 'tx', record: `APP_BUY|1|${appId}|${mlTxid}|${sats}|${Math.floor(Date.now() / 1000)}${rate ? '|' + rate : ''}`,
          anchors: ['#appbuy_' + appId, `#appbuy_${appId}_${me}`], source: 'v3-build-app', step: 'app:buy', meta: { appId, agentHold: true, escrowOutput: { address: author, satoshis: sats } } });
        window.dispatchEvent(new CustomEvent('bc:outbox:updated')); return draft;
      },
    };
    // Agents of mine that live on 1BitClaw's server (paid, infra/agent-runner HOSTING=1): what they said and prepared is fetched here with
    // a request signed by my key, from any page of the site. Only for those who have such an agent (the flag is set by Run Agent).
    const HOST = 'https://api.1bitclaw.com/agent-hosting', HKEY = 'bc_v3_agent_hosted', NKEY = 'bc_v3_agent_notes';
    bc.agentHosting = {
      url: HOST, last: null,
      get on() { try { return !!localStorage.getItem(HKEY); } catch { return false; } },
      set on(v) { try { if (v) localStorage.setItem(HKEY, '1'); else localStorage.removeItem(HKEY); } catch {} },
      async call(path, body) {
        const r = await bc.pay.signedFetch(HOST + path, { method: 'POST', body: JSON.stringify(body || {}) }), j = await r.json().catch(() => null);
        if (!r.ok || !j) throw new Error(j?.error || 'the server answered HTTP ' + r.status);
        return j;
      },
      async pull() {
        const j = await this.call('/mine'); this.last = { ...j, at: Date.now() };
        const seen = new Set(bc.store?.getJSON?.(KEY, []) || []), got = { drafts: [], notes: [] };
        for (const d of j.drafts || []) {
          if (seen.has(d.id)) { got.drafts.push(d.id); continue; }
          const draft = bc.runnerDraft(d, 'hosting');
          if (draft) await bc.outbox.addDraft(draft);
          seen.add(d.id); got.drafts.push(d.id);
        }
        bc.store?.setJSON?.(KEY, [...seen].slice(-200));
        let list = []; try { list = JSON.parse(localStorage.getItem(NKEY) || '[]'); } catch {}
        const fresh = (j.notes || []).filter(n => !list.some(x => x.id === n.id));
        for (const n of fresh) list.unshift({ id: n.id, agId: String(n.agId), name: (j.agents || []).find(a => a.agId === n.agId)?.name || '', msg: String(n.msg).slice(0, 1500), ts: Number(n.ts) || Date.now() });
        localStorage.setItem(NKEY, JSON.stringify(list.sort((a, b) => b.ts - a.ts).slice(0, 50)));
        got.notes = (j.notes || []).map(n => n.id);
        if (got.drafts.length || got.notes.length) await this.call('/ack', got).catch(() => {});   // kept here first, only then dropped there
        for (const n of fresh.slice(-3)) window.dispatchEvent(new CustomEvent('bc:agent:notify', { detail: { agentId: n.agId, message: n.msg, stored: true } }));
        if (got.drafts.length) window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        return this.last;
      },
    };
    const hostPull = () => { if (bc.agentHosting.on && document.visibilityState !== 'hidden' && bc.wallet?.getWif?.()) bc.agentHosting.pull().catch(() => {}); };
    setTimeout(hostPull, 20000); setInterval(hostPull, 180000);
    bc.ws.onMsg((m) => {
      let p = m?.payload;
      if (typeof p === 'string') { try { p = JSON.parse(p); } catch { return; } }
      if (!p || typeof p !== 'object') return;
      if (p.type === 'AGENT_NOTIFY') {
        try { window.dispatchEvent(new CustomEvent('bc:agent:notify', { detail: { agentId: p.agentId, message: p.message, remote: !!m.from } })); } catch {}
      } else if (p.type === 'AGENT_DRAFT' && (p.draft?.record || p.draft?.plannedActionKind)) {
        const d = p.draft;
        const seen = new Set(bc.store?.getJSON?.(KEY, []) || []);
        if (d.id && seen.has(d.id)) return;
        if (d.id) { seen.add(d.id); bc.store?.setJSON?.(KEY, [...seen].slice(-200)); }
        try {
          const draft = bc.runnerDraft(d, m.from);
          if (!draft) return;
          bc.outbox?.addDraft?.(draft);
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        } catch {}
      } else if (p.type === 'SNAPSHOT_UPDATE' && p.kind) {
        // Paid-priority push from a subscribed indexer (plan Part C): the server
        // publishes a fresh snapshot → subscribers get a UMS ping instead of
        // waiting out the poll interval. Drop the local cache; the next
        // bc.data.fetch picks the new copy up. Purely an accelerator — an
        // unsubscribed client just keeps polling as before.
        try { bc.data?.invalidate?.(p.kind); } catch {}
        try { window.dispatchEvent(new CustomEvent('bc:data:pushed', { detail: { kind: p.kind, count: p.count ?? null, generatedAt: p.generatedAt ?? null, from: m.from || null } })); } catch {}
      }
    });
  })();
})();
