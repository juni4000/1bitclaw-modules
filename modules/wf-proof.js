(function() {
  'use strict';
  // ── wf-proof.js — Фаза G4 (product-improvement-master-plan.md) ─────────────
  // Public, read-only "process proof" page: /e/<mm_wf_txid> → a shareable
  // timeline of a published headless workflow's run — breadcrumbs (per-step
  // status/txid/timestamp) + each step's on-chain ctxHash (the tamper-evident
  // digest a runner emits per Фаза 4.9's canonicalCtxJson/verifyCtxHash — see
  // mindmap.js). Deliberately NOT mindmap.js's 676KB board editor and NOT
  // wallet-gated — an external customer clicking this link from an invoice or
  // a status update has no wallet, no board access, and shouldn't need either:
  // everything here is a chain-scan (bc.v2data / bc.data), same read-only
  // primitives wf-invite.js already uses for its participant screens.
  //
  // Deliberately excluded (out of scope, no editor here): editing the board,
  // compiling new steps, pause/resume/kill (owner-only, WIF-signed — see
  // mindmap.js's WF_CTRL flow), and boosting/publishing. This page only reads.
  let _ctx = null, _root = null;
  window.BitClawV2Modules = window.BitClawV2Modules || {};

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function shortHex(h, n = 16) { return h ? String(h).slice(0, n) + '…' : ''; }

  // Same decode mindmap.js's chain-scan fallback and wf-invite.js's
  // decodeMmWfPayload both already use: MM_WF|1|wfId|boardId|<b64 JSON>
  // (base64 may itself contain '|' bytes, hence rejoin with '|' before
  // decode). 2026-08-02 audit follow-up: MM_WF may now be v2 (chunked —
  // mindmap.js's _publishHeadlessWorkflow has the full wire-format
  // rationale). _fetchDef below only ever passes ONE already-fetched tx's
  // record here (no history scan at that call site), so a v2 record can
  // only be resolved when its own total is 1; a genuinely multi-chunk
  // definition simply isn't decodable from this single-txid read — _loadProof
  // already falls back to bc.data.fetchWorkflowDetail (boardId/ownerAddr/
  // status) and synthesizes unlabeled step rows from observed WF_RUN/WF_STEP
  // indices when def.steps comes back empty, so the page still renders,
  // just without custom step labels for that rare case.
  function _decodeMmWfPayload(rec) {
    try {
      const f = String(rec || '').split('|');
      if (f[0] !== 'MM_WF') return null;
      if (f[1] === '1') return JSON.parse(decodeURIComponent(escape(atob(f.slice(4).join('|')))));
      if (f[1] === '2' && f[5] === '1') return JSON.parse(decodeURIComponent(escape(atob(f.slice(8).join('|')))));
      return null;
    } catch { return null; }
  }

  function _freshRun() { return { steps: {}, lastStatus: null, lastTs: 0 }; }

  function _decodeWfRunCommit(record, wfId, runIdFilter) {
    try {
      const f = String(record || '').split('|');
      if (f[0] !== 'WF_RUN_COMMIT' || f[1] !== '1' || f[2] !== wfId || (runIdFilter && f[3] !== runIdFilter)) return null;
      const raw = atob(f.slice(4).join('|'));
      const payload = JSON.parse(raw);
      if (payload?.v !== 1 || payload.wfId !== wfId || payload.runId !== f[3] || !payload.finalRunHash) return null;
      return payload;
    } catch { return null; }
  }

  // Mirrors mindmap.js's _ingestWfRun field layout exactly (WF_RUN|wfId|runId|
  // stepIdx|status|txid|ts|?|ctxHash) but simplified: no live ctx/UMS piece
  // (that's the owner-only WIF-authenticated fast path — a public page only
  // ever sees the on-chain ctxHash digest itself, field 8, never the ctx it
  // hashes — see this file's header note on scope).
  // H4.3 (round-2 plan): optional `runIdFilter` — when a deep link names a
  // specific runId (wf-proof/<wfId>/<runId>[/<stepIdx>]), records from any
  // OTHER run of the same wfId are ignored instead of being merged in by
  // "latest timestamp wins" (which used to blend concurrent runs together).
  // recTxid (2026-12-10, proof pack v2): the id of the transaction that
  // CARRIES this WF_RUN record — the pack ships its bytes so an offline
  // verifier can read the runner's own claim (status, ctxHash) off the chain.
  function _ingestWfRun(record, w, runIdFilter, recTxid) {
    if (typeof record !== 'string' || !record.startsWith('WF_RUN|')) return w;
    const f = record.split('|');
    if (runIdFilter && f[2] !== runIdFilter) return w;
    const stepIdx = parseInt(f[3], 10);
    const status = f[4] || '';
    const txid = f[5] || '';
    const ts = parseInt(f[6], 10) || 0;
    const ctxHash = f[8] || null;
    if (f[2] && !w.runId) w.runId = f[2];
    if (Number.isInteger(stepIdx)) {
      const prev = w.steps[stepIdx], carrier = /^[0-9a-f]{64}$/i.test(recTxid || '') ? String(recTxid).toLowerCase() : null;
      if (!prev || ts >= (prev.ts || 0)) {
        const s = w.steps[stepIdx] = { ...(prev || {}), status, txid: txid || prev?.txid || '', ts, ctxHash: ctxHash || prev?.ctxHash || null };
        _setCarrier(s, 'runTxid', carrier);   // the newest record's carrier is unknown — never pair it with an older one
        // A later record of the same step ("done", "paused") names no transaction: the step keeps the one an earlier
        // record named, and the pack must point at THAT record too (2026-12-23: /verify called an honest pack false).
        if (txid) _setCarrier(s, 'txRunTxid', carrier);
      } else if (txid && !prev.txid) { prev.txid = txid; _setCarrier(prev, 'txRunTxid', carrier); }   // records can arrive in any order
    }
    if (ts >= (w.lastTs || 0)) { w.lastStatus = status; w.lastTs = ts; _setCarrier(w, 'lastRunTxid', /^[0-9a-f]{64}$/i.test(recTxid || '') ? String(recTxid).toLowerCase() : null); }
    return w;
  }
  function _setCarrier(o, key, v) { if (v) o[key] = v; else delete o[key]; }

  function _ingestWfRunCommit(record, w, wfId, runIdFilter) {
    const commitment = _decodeWfRunCommit(record, wfId, runIdFilter);
    if (commitment) w.lifecycleCommitment = commitment;
    return w;
  }

  // Mirrors mindmap.js's _ingestWfStep (WF_STEP|1|wfId|runId|stepIdx|
  // actorAddr|event|payload_b64|ts) — per-actor progress on a group/quorum step.
  function _ingestWfStep(record, w, runIdFilter) {
    if (typeof record !== 'string' || !record.startsWith('WF_STEP|')) return w;
    const f = record.split('|');
    if (runIdFilter && f[3] !== runIdFilter) return w;
    const stepIdx = parseInt(f[4], 10);
    const actorAddr = f[5] || '';
    const event = f[6] || '';
    const ts = parseInt(f[8], 10) || 0;
    if (!Number.isInteger(stepIdx) || !actorAddr || !event) return w;
    const step = w.steps[stepIdx] || (w.steps[stepIdx] = {});
    const actors = step.actors || (step.actors = {});
    const prev = actors[actorAddr];
    if (!prev || ts >= (prev.ts || 0)) actors[actorAddr] = { event, ts };
    return w;
  }

  // Folds bc.data.fetchWorkflowDetail(wfId)'s worker-accelerated shape
  // ({workflow:{boardId,ownerAddr,stepsCount,requireConf,txid}, runs:{runId:
  // {steps:{idx:{status,txid,ts}},lastStatus,lastTs}}, actorSteps}) into the
  // same local `w` shape the chain-scan path below produces, so downstream
  // rendering never needs to know which source it came from.
  function _mergeWorkerDetail(w, det, def, runIdFilter) {
    if (det?.workflow) {
      def.boardId = def.boardId || det.workflow.boardId;
      def.ownerAddr = def.ownerAddr || det.workflow.ownerAddr;
      def.requireConf = det.workflow.requireConf;
      def.txid = def.txid || det.workflow.txid;
    }
    // H4.3: a deep link naming a specific runId only merges THAT run's steps
    // — otherwise (no filter, e.g. the plain MM_WF|wfId link) every run is
    // folded together as before (latest-ts-wins), unchanged behavior.
    const runIds = runIdFilter ? (det?.runs?.[runIdFilter] ? [runIdFilter] : []) : Object.keys(det?.runs || {});
    for (const runId of runIds) {
      const r = det.runs[runId] || {};
      if (!w.runId) w.runId = runId;
      // The records themselves, with the ids of the transactions that carry them: without these the pack depended on
      // this browser's own chain scan, which WhatsOnChain often answers with 429.
      for (const e of (Array.isArray(r.events) ? r.events : [])) {
        const rec = String(e?.record || '');
        if (rec.split('|')[1] === det.wfId) _ingestWfRun(rec, w, runId, e.txid);
      }
      for (const idx of Object.keys(r.steps || {})) {
        const s = r.steps[idx]; const i = parseInt(idx, 10);
        const prev = w.steps[i];
        if (prev && prev.status === s.status && (prev.ts || 0) === (s.ts || 0)) { if (!prev.txid && s.txid) prev.txid = s.txid; continue; }
        if (!prev || (s.ts || 0) >= (prev.ts || 0)) {
          w.steps[i] = { ...(prev || {}), status: s.status, txid: s.txid || '', ts: s.ts || 0, ctxHash: s.ctxHash || prev?.ctxHash || null };
          delete w.steps[i].runTxid; if (s.txid !== prev?.txid) delete w.steps[i].txRunTxid;
        }
      }
      if (r.lastStatus !== w.lastStatus && (r.lastTs || 0) >= (w.lastTs || 0)) { w.lastStatus = r.lastStatus; w.lastTs = r.lastTs; delete w.lastRunTxid; }
    }
    for (const idx of Object.keys(det?.actorSteps || {})) {
      const i = parseInt(idx, 10);
      const step = w.steps[i] || (w.steps[i] = {});
      const actors = step.actors || (step.actors = {});
      for (const [addr, ev] of Object.entries(det.actorSteps[idx] || {})) {
        const prev = actors[addr];
        if (!prev || (ev.ts || 0) >= (prev.ts || 0)) actors[addr] = { event: ev.event, ts: ev.ts || 0 };
      }
    }
    return w;
  }

  // The pure "what do I actually render" transform — one row per defined
  // step, run-state folded in (or "not started" if nothing has fired yet).
  // Deliberately DOM-free so local-test/wf-proof-test.mjs can assert on it
  // directly without a fake DOM.
  function _buildTimeline(def, w) {
    const steps = Array.isArray(def?.steps) ? def.steps : [];
    return steps.map(s => {
      const r = (w?.steps || {})[s.idx] || {};
      return {
        idx: s.idx,
        nodeId: s.nodeId || null,
        type: s.type || null,
        label: s.label || s.nodeId || ('Step ' + s.idx),
        ...(s.plain ? { plain: s.plain } : {}), ...(s.synthetic ? { synthetic: true } : {}),
        status: r.status || 'not started',
        txid: r.txid || null,
        ts: r.ts || null,
        ctxHash: r.ctxHash || null,
        ...(r.runTxid ? { runTxid: r.runTxid } : {}),
        ...(r.txid && r.txRunTxid && r.txRunTxid !== r.runTxid ? { txRunTxid: r.txRunTxid } : {}),
        actors: r.actors ? Object.entries(r.actors).map(([addr, ev]) => ({ addr, event: ev.event, ts: ev.ts })) : [],
      };
    });
  }

  // WhatsOnChain answers 429 to a good part of a burst of reads; the same read a moment later goes through.
  let _retryMs = 700;
  async function _retry(fn, ok = (v) => v != null, tries = 3) {
    let v = null, err = null;
    for (let i = 0; i < tries; i++) {
      if (i) await new Promise(r => setTimeout(r, _retryMs * i));
      try { v = await fn(); err = null; if (ok(v)) return v; } catch (e) { err = e; }
    }
    if (err) throw err;
    return v;
  }

  // What a step is, for somebody who never saw the editor. The compiler's own label stays in the tooltip and in the proof pack.
  function _plainLabel(s, all) {
    const who = a => shortHex(String(a || ''), 10), rec = String(s?.record || '').split('|');
    const asked = (r) => { try { return String(JSON.parse(decodeURIComponent(escape(atob(r[6])))).label || '').replace(/^\W*(Approval|Decision)\s*:?\s*/i, '').replace(/^\(\d+ opt\)$/, '').trim(); } catch { return ''; } };
    if (rec[0] === 'WF_ASSIGN') { const q = asked(rec); return `📨 Invitation sent to ${who(rec[5])}${q ? ': ' + q : ''}`; }
    const w = s?.waitCondition;
    if (w && (w.verify === 'actor_done' || w.verify === 'decision')) {
      const inv = (all || []).map(x => String(x?.record || '').split('|')).find(r => r[0] === 'WF_ASSIGN' && Number(r[4]) === Number(w.stepIdx));
      const opts = (w.options || []).map(o => `"${o.label || o.key}"`).join(' or '), q = inv ? asked(inv) : '';
      return `${w.verify === 'decision' ? '🗳' : '👤'} ${inv ? who(inv[5]) + ' answers' : 'Answer'}${opts ? ': ' + opts : q ? ': ' + q : ''}`;
    }
    const o = (s?.paymentOutputs || [])[0];
    if (o && s.paymentOutputs.length === 1 && Number(o.sats) > 0) return `💸 ${_satFmtP(o.sats)} to ${who(o.toAddr)}${/^(escrow|escrow2)$/.test(o.payRail || '') ? ' from the escrow' : o.payRail === 'vault' ? ' from the vault' : ''}`;
    if (s?.type === 'branch') return '🔀 The answer picks the route';
    if (s?.type === 'notify') return '📣 The people in the flow are told the result';
    return '';
  }

  async function _fetchDef(bc, txid) {
    if (!txid || !/^[0-9a-f]{64}$/i.test(txid)) return null;
    try {
      const rec = await _retry(async () => {
        const tx = await bc.v2data.fetchTx(txid).catch(() => undefined);
        if (tx === null) return '';   // 404: there is no such transaction — asking again changes nothing
        if (tx) return bc.v2data._decodeOpReturn ? bc.v2data._decodeOpReturn(tx) : '';
        const hex = await bc.v2data.fetchTxHex?.(txid);
        return hex && bc.v2data._opRetFromHex ? bc.v2data._opRetFromHex(hex) : null;
      }, undefined, 2);
      if (!rec) return null;
      const payload = _decodeMmWfPayload(rec);
      if (!payload) return null;
      const f = rec.split('|');
      return {
        wfId: f[2] || null, boardId: payload.boardId || null, ownerAddr: payload.ownerAddr || null,
        requireConf: payload.policy?.requireConf, txid,
        // 2026-12-24 — the name, the terms and the amounts used to be dropped right here, so the page of a deal that moves money said "payments none".
        title: payload.title ? String(payload.title) : null, terms: payload.terms ? String(payload.terms) : null,
        budgetSats: Number(payload.policy?.escrowV2?.budgetSats) || 0,
        steps: (payload.steps || []).map(s => ({ idx: s.idx, nodeId: s.nodeId, type: s.type, label: s.label, plain: _plainLabel(s, payload.steps),
          ...(s.synthetic ? { synthetic: true } : {}), ...(s.paymentOutputs ? { paymentOutputs: s.paymentOutputs } : {}), ...(s.escrowSpec ? { escrowSpec: s.escrowSpec } : {}) })),
      };
    } catch { return null; }
  }

  // Direct chain scan of #wf_<wfId12> — the same fallback anchor mindmap.js's
  // _loadWfRuns uses, so a run is discoverable even with no worker/indexer
  // running at all (fetchHistoryWithData is a plain read, no auth/wallet).
  async function _chainRows(bc, wfId) {
    try {
      const addr = bc.util?.addressFromHashtag?.('#wf_' + String(wfId).slice(0, 12));
      if (!addr || !bc.v2data?.fetchHistoryWithData) return [];
      return (await bc.v2data.fetchHistoryWithData(addr).catch(() => [])) || [];
    } catch { return []; }
  }
  function _ingestRows(rows, wfId, runIdFilter) {
    const w = _freshRun();
    try {
      for (const row of rows) {
        const rec = row.op_return || '';
        if (rec.startsWith('WF_RUN|') && rec.split('|')[1] === wfId) _ingestWfRun(rec, w, runIdFilter, row.tx_hash || row.txid);
        else if (rec.startsWith('WF_RUN_COMMIT|')) _ingestWfRunCommit(rec, w, wfId, runIdFilter);
        else if (rec.startsWith('WF_STEP|') && rec.split('|')[2] === wfId) _ingestWfStep(rec, w, runIdFilter);
      }
    } catch {}
    return w;
  }

  /* A page (and a pack) states ONE run. A link without a run id used to blend every run of the flow together, and a
   * pack made from that names records of different runs — which /verify rightly refuses. Take the newest: from the
   * indexer when it answers (it drops records of strangers), else from the chain rows. */
  function _latestRunId(det, rows, wfId) {
    let best = null, ts = -1;
    for (const [id, r] of Object.entries(det?.runs || {})) if ((r?.lastTs || 0) > ts) { best = id; ts = r?.lastTs || 0; }
    if (best) return best;
    for (const row of rows) {
      const f = String(row.op_return || '').split('|');
      if (f[0] === 'WF_RUN' && f[1] === wfId && f[2] && (parseInt(f[6], 10) || 0) > ts) { best = f[2]; ts = parseInt(f[6], 10) || 0; }
    }
    return best;
  }

  // H4.3 (round-2 plan G4-3): `runIdParam` narrows the whole page to one run
  // (from a wf-proof/<wfId>/<runId>[/<stepIdx>] link, or a WF_RUN/WF_STEP
  // entity link — see shell.js _handleEntityDeepLink). Falsy = the newest run.
  async function _loadProof(bc, txid, wfIdParam, runIdParam) {
    const def = await _fetchDef(bc, txid) || (wfIdParam ? { wfId: wfIdParam, boardId: null, ownerAddr: null, txid, steps: [] } : null);
    if (!def) return null;
    let w = _freshRun();
    let det = null;
    const [d, rows] = await Promise.all([Promise.resolve().then(() => bc.data?.fetchWorkflowDetail?.(def.wfId)).catch(() => null), _chainRows(bc, def.wfId)]);
    det = d || null;
    if (!runIdParam) runIdParam = _latestRunId(det, rows, def.wfId);
    if (runIdParam) w.runId = runIdParam; // pin even before any record confirms it
    _mergeWorkerDetail(w, det, def, runIdParam);
    // A link by flow id carries no definition txid; the indexer names it — read the real steps from there.
    if (!def.steps.length && def.txid && def.txid !== txid) {
      const full = await _fetchDef(bc, def.txid);
      if (full && full.wfId === def.wfId) { def.steps = full.steps; def.title = full.title; def.terms = full.terms; def.budgetSats = full.budgetSats; def.boardId = def.boardId || full.boardId; def.ownerAddr = def.ownerAddr || full.ownerAddr; if (def.requireConf == null) def.requireConf = full.requireConf; }
    }
    // Chain scan fills in anything the worker missed (no worker at all, or a
    // workflow too new to be in its snapshot yet) — cheap to run either way,
    // this is a one-shot page load, not a polling loop.
    const chainW = _ingestRows(rows, def.wfId, runIdParam);
    for (const idx of Object.keys(chainW.steps)) {
      const i = parseInt(idx, 10);
      const prev = w.steps[i];
      const c = chainW.steps[i];
      if (!prev || (c.ts || 0) >= (prev.ts || 0)) {
        const m = w.steps[i] = { ...(prev || {}), ...c, actors: { ...(prev?.actors || {}), ...(c.actors || {}) } };
        if (c.status) _setCarrier(m, 'runTxid', c.runTxid);
        // a partial scan (429) can see "done" and miss the record that named the transaction
        if (c.txid) _setCarrier(m, 'txRunTxid', c.txRunTxid);
        else if (prev?.txid) { m.txid = prev.txid; _setCarrier(m, 'txRunTxid', prev.txRunTxid); }
      }
      else if (c.actors) w.steps[i].actors = { ...(c.actors || {}), ...(prev.actors || {}) };
    }
    if (chainW.lastTs && chainW.lastTs >= (w.lastTs || 0)) { w.lastStatus = chainW.lastStatus; w.lastTs = chainW.lastTs; _setCarrier(w, 'lastRunTxid', chainW.lastRunTxid); }
    if (chainW.runId && !w.runId) w.runId = chainW.runId;
    // H4.1/H4.3: a WF_RUN|/WF_STEP|/WF_PAY| entity link (shell.js
    // _handleEntityDeepLink) only ever carries a wfId — never the original
    // MM_WF publish txid — so _fetchDef above can't have run and def.steps
    // is the empty-array placeholder. Without this, every such link would
    // render "No steps found" even when the run/step data itself loaded
    // fine. Synthesize a minimal step list from whatever indices were
    // actually observed (runtime records are the ground truth for "which
    // steps exist" even without labels/nodeIds) — buildTimeline already
    // falls back an unlabeled step to "Step <idx>".
    if (!def.steps.length && Object.keys(w.steps).length) {
      def.steps = Object.keys(w.steps).map(Number).sort((a, b) => a - b).map(idx => ({ idx, nodeId: null, type: null, label: null }));
    }
    return { def, run: w, timeline: _buildTimeline(def, w), lifecycleCommitment: w.lifecycleCommitment || null };
  }

  /* WF_RUN status table — copy of infra/lib/wf-run-status.mjs (plan 2026-09-17
   * Этап 2). The proof page used to carry its own icons, with no entry for
   * `done` at all. local-test/wf-run-status-parity-test.mjs keeps this equal to
   * the canon; the two page-only states (`not started`, `provisional`) are
   * presentation, not run statuses, and live below it. */
  const WF_RUN_STATUS = {
    started: { scope: "both", phase: "running", terminal: false, bucket: "running", lifecycle: "running", stall: true, waitingOn: null, icon: "▶", color: "#58a6ff", label: "started" },
    sent: { scope: "step", phase: "completed", terminal: false, bucket: "running", lifecycle: "running", stall: true, waitingOn: null, icon: "✅", color: "#7ee787", label: "sent" },
    waiting: { scope: "step", phase: "waiting", terminal: false, bucket: "attention", lifecycle: "waiting", stall: true, waitingOn: "someone", icon: "⏳", color: "#3b82f6", label: "waiting" },
    done: { scope: "run", phase: "completed", terminal: true, bucket: "completed", lifecycle: "completed", stall: false, waitingOn: null, icon: "✅", color: "#7ee787", label: "done" },
    failed: { scope: "both", phase: "failed", terminal: true, bucket: "failed", lifecycle: "attention", stall: false, waitingOn: "owner", icon: "❌", color: "#f87171", label: "failed" },
    killed: { scope: "run", phase: "stopped", terminal: true, bucket: "failed", lifecycle: "attention", stall: false, waitingOn: null, icon: "⛔", color: "#f43f5e", label: "stopped" },
    paused: { scope: "run", phase: "paused", terminal: false, bucket: "attention", lifecycle: "attention", stall: false, waitingOn: "owner", icon: "⏸", color: "#f59e0b", label: "paused" },
    resumed: { scope: "run", phase: "running", terminal: false, bucket: "running", lifecycle: "running", stall: true, waitingOn: null, icon: "▶", color: "#58a6ff", label: "resumed" },
    retrying: { scope: "step", phase: "running", terminal: false, bucket: "running", lifecycle: "running", stall: true, waitingOn: null, icon: "↻", color: "#f59e0b", label: "retrying" },
    migrated: { scope: "run", phase: "running", terminal: false, bucket: "running", lifecycle: "running", stall: true, waitingOn: null, icon: "🔀", color: "#58a6ff", label: "moved to another helper" },
    published: { scope: "run", phase: "queued", terminal: false, bucket: "attention", lifecycle: "waiting", stall: true, waitingOn: "runner", icon: "🛰", color: "#8b5cf6", label: "published, not started" },
    pending: { scope: "step", phase: "pending", terminal: false, bucket: null, lifecycle: null, stall: false, waitingOn: null, icon: "·", color: "var(--c-text3)", label: "not reached" },
  };
  const WF_RUN_STATUS_UNKNOWN = { scope: "both", phase: "unknown", terminal: false, bucket: "attention", lifecycle: "attention", stall: true, waitingOn: null, icon: "?", color: "#8b949e", label: "unknown status" };
  function _stClass(status) {
    const s = String(status == null ? '' : status);
    const row = Object.prototype.hasOwnProperty.call(WF_RUN_STATUS, s) ? WF_RUN_STATUS[s] : null;
    return { status: s, known: !!row, ...(row || WF_RUN_STATUS_UNKNOWN) };
  }
  const ST_ICON = { ...Object.fromEntries(Object.entries(WF_RUN_STATUS).map(([k, v]) => [k, v.icon])), 'not started': '·', provisional: '✓' };
  const ST_COLOR = { ...Object.fromEntries(Object.entries(WF_RUN_STATUS).map(([k, v]) => [k, v.color])), 'not started': '#8b949e', provisional: '#8b949e' };

  // ── H5.5 (round-2 plan) — 0-conf provisional badge + live update ──────────
  // wf-proof is deliberately no-wallet/read-only (see header), which collides
  // with a real limitation discovered building this: ums-server.mjs's SUB
  // handler rejects any subscription from a socket with no session ("not
  // authed") — sessions only exist after a real AUTH (wallet sig) or
  // SERVICE_AUTH. There is no anonymous-subscribe path today, and inventing
  // one (e.g. a throwaway ephemeral keypair purely to auth a read-only page)
  // is new relay-auth surface this pass deliberately does NOT take on. So the
  // TX_PUSH fast path below only activates when this tab already has a real
  // connected wallet (an owner/Pro user previewing their own share link, or
  // anyone with a wallet connected in the same tab/session) — same
  // "board:<boardId>" TX_PUSH bus mindmap.js's Run panel already consumes
  // (core.js's TX_PUSH dispatch comment literally names wf-proof as an
  // intended consumer). Every visitor — wallet or not — additionally gets a
  // background refetch loop (_POLL_MS), replacing today's true behavior
  // (load once, nothing updates until a manual page reload) with real
  // periodic updates for the anonymous majority case.
  const WFP_POLL_MS = 20000;
  const WFP_PROVISIONAL_TTL_MS = 10 * 60_000;
  let _provisional = {};       // stepIdx → receivedAtMs, scoped to the ONE wfId this page shows
  let _pollTimer = null;
  let _pushHandler = null;
  let _subscribedBoardId = null;

  function _canFastPath(bc) {
    return !!(bc?.ws?.available && bc?.wallet?.getWif?.());
  }

  // Folds _provisional into a timeline (from _buildTimeline) — pure, DOM-free,
  // so local-test/wf-proof-test.mjs can assert on it directly. A provisional
  // flag only ever appears for a step with no confirmed status yet ("not
  // started") and is dropped once real data supersedes it (the next
  // _loadProof naturally overwrites row.status) or it goes stale past the TTL.
  function _applyProvisional(timeline, provisional, nowMs = Date.now()) {
    if (!provisional) return timeline;
    return timeline.map(row => {
      if (row.status !== 'not started') return row; // real data always wins outright
      const provAt = provisional[row.idx];
      if (!provAt || (nowMs - provAt) >= WFP_PROVISIONAL_TTL_MS) return row;
      return { ...row, status: 'provisional' };
    });
  }

  // Verifies one TX_PUSH envelope against the single wfId this page is
  // showing — mirrors mindmap.js's _handleWfTxPush, minus the multi-wfId
  // tracking (a wf-proof page only ever has one). Returns true if it recorded
  // a new provisional flag (caller decides whether that's worth a re-render).
  async function _handleWfTxPush(bc, wfId, m) {
    try {
      const hint = m?.hint || {};
      if (hint.kind !== 'wf_step' && hint.kind !== 'wf_assign') return false;
      if (String(hint.wfId || '') !== wfId) return false;
      if (!bc?.txEnvelope?.parse || !bc?.txEnvelope?.verifyEnvelope) return false;
      const parsed = await bc.txEnvelope.parse({ rawtx: m.rawtx, beef: m.beef });
      if (!parsed?.ok) return false;
      const v = bc.txEnvelope.verifyEnvelope(parsed, hint);
      if (!v.ok) return false;
      const stepIdx = Number(hint.stepIdx);
      if (!Number.isInteger(stepIdx)) return false;
      _provisional[stepIdx] = Date.now();
      return true;
    } catch { return false; }
  }

  function _ensureCss() {
    if (document.getElementById('wfp-css')) return;
    const style = document.createElement('style');
    style.id = 'wfp-css';
    style.textContent = `
      .wfp-wrap{min-height:100%;background:var(--c-bg,#0d1117);color:var(--c-text,#e6edf3);font-family:'Inter',system-ui,sans-serif}
      .wfp-body{max-width:560px;margin:0 auto;padding:20px 14px 40px;box-sizing:border-box}
      .wfp-hd{font-weight:700;font-size:16px;color:#58a6ff;margin-bottom:4px}
      .wfp-meta{font-size:11px;color:var(--c-text3,#8b949e);margin-bottom:4px;word-break:break-word}
      .wfp-overall{font-size:12px;margin-bottom:16px}
      .wfp-row{display:flex;gap:10px;padding:10px 0;border-bottom:1px solid var(--c-border,#30363d)}
      .wfp-row:last-child{border-bottom:none}
      .wfp-icon{font-size:16px;line-height:1.4}
      .wfp-label{font-size:12.5px;font-weight:600;color:var(--c-text,#e6edf3)}
      .wfp-sub{font-size:10.5px;color:var(--c-text3,#8b949e);margin-top:2px}
      .wfp-sub a{color:var(--c-accent,#58a6ff);text-decoration:none}
      .wfp-ctxhash{font-size:9.5px;color:var(--c-text3,#8b949e);font-family:monospace;margin-top:3px}
      .wfp-actors{font-size:9.5px;color:var(--c-text3,#8b949e);margin-top:3px}
      .wfp-empty{text-align:center;color:var(--c-text3,#8b949e);font-size:13px;padding:40px 16px}
      .wfp-spin{width:26px;height:26px;border-radius:50%;border:3px solid var(--c-border2,#30363d);border-top-color:var(--c-accent,#f7931a);animation:wfp-spin .8s linear infinite;margin:60px auto}
      @keyframes wfp-spin{to{transform:rotate(360deg)}}
      .wfp-foot{margin-top:18px;font-size:9.5px;color:var(--c-text3,#8b949e);text-align:center}
      .wfp-foot a{color:var(--c-accent,#58a6ff);text-decoration:none}
      .wfp-row-focus{background:rgba(88,166,255,.08);border-radius:6px;margin:0 -8px;padding-left:8px;padding-right:8px}
      .wfp-copy{background:none;border:1px solid var(--c-border,#30363d);color:var(--c-text3,#8b949e);border-radius:5px;font-size:9.5px;padding:2px 7px;cursor:pointer;flex-shrink:0;align-self:flex-start;margin-top:1px}
      .wfp-copy:hover{color:var(--c-accent,#58a6ff);border-color:var(--c-accent,#58a6ff)}
    `;
    document.head.appendChild(style);
  }

  // H4.3: a direct, shareable link to one row of the timeline — resolves
  // through the same wf-proof/<wfId>/<runId>[/<stepIdx>] route mount() reads.
  function _buildStepLink(wfId, runId, stepIdx) {
    const origin = (typeof location !== 'undefined' && location.origin) || 'https://1bitclaw.com';
    const parts = ['wf-proof', wfId || ''];
    if (runId) { parts.push(runId); if (stepIdx != null) parts.push(String(stepIdx)); }
    return `${origin}/${parts.join('/')}`;
  }

  function _copyToClipboard(text) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) { navigator.clipboard.writeText(text); return; }
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {}
  }

  // D1 (workflow-layer-audit-bsv-innovation-plan.md) — assemble a single,
  // offline-verifiable "proof pack" JSON: the signed MM_WF definition txid, and
  // for the run, every step's WF_RUN txid + status + on-chain ctxHash, plus
  // (best-effort, when bc.spv is present) an INDEPENDENT merkle-proof result per
  // confirmed txid. A third-party auditor re-checks the pack against the chain
  // with zero trust in this page or any BitClaw server — the differentiator a
  // database-backed BPM (Camunda/Temporal/n8n) structurally can't offer.
  // v2 (2026-12-10, flows-growth-directions §4): the pack now carries the
  // EVIDENCE itself — for every transaction it names (definition, each step,
  // each runner progress record): the raw bytes, a TSC merkle proof and the
  // 80-byte header of its block. https://1bitclaw.com/verify (or a saved copy,
  // or scripts/wf-proof-verify.mjs) recomputes everything from those bytes
  // with no network at all. `spv` stays as before — what THIS browser found
  // when it made the pack — and the offline checker does not read it.
  async function _collectEvidence(bc, txid, blocks = new Map(), signed = false) {
    const ev = { rawTx: null, blockHash: null, height: null, header: null, proof: null };
    try { ev.rawTx = await _retry(() => bc.v2data.fetchTxHex(txid)); } catch {}
    // The transaction whose coin the first input spends: without it the signer is only claimed (see signerOf in deploy/verify/index.html).
    if (signed) {
      ev.funding = null;
      try { const from = bc.util.sdk.Transaction.fromHex(ev.rawTx).inputs[0].sourceTXID; ev.funding = await _retry(() => bc.v2data.fetchTxHex(from)); } catch {}
    }
    try {
      const p = bc.spv?.fetchMerkleProof ? await _retry(() => bc.spv.fetchMerkleProof(txid)) : null;
      if (p && Array.isArray(p.nodes) && p.index !== undefined && (p.targetType || 'hash') === 'hash') {
        ev.proof = { index: Number(p.index), nodes: p.nodes.map(String) };
        ev.blockHash = String(p.target || p.blockHash || p.blockhash || '').toLowerCase() || null;
      }
    } catch {}
    if (ev.blockHash) {
      const b = blocks.get(ev.blockHash) || {};   // several transactions often share a block: ask once
      blocks.set(ev.blockHash, b);
      if (!b.header) try { b.header = await _retry(() => bc.spv.fetchIndependentHeader(ev.blockHash)); } catch {}
      if (!b.height) try { const h = await bc.spv.fetchWocHeader?.(ev.blockHash); if (h?.height) b.height = h.height; } catch {}
      ev.header = b.header || null; ev.height = b.height || null;
    }
    return ev;
  }
  let _packBusy = false;   // the background refresh waits: it would redraw the button and compete for the same reads
  const _packGaps = (pack) => Object.values(pack.evidence || {}).filter(e => !e.rawTx || !e.proof || !e.header || e.funding === null).length;
  async function _buildProofPack(bc, proof) {
    const { def, run, timeline } = proof;
    // Фаза G4 — the pack states the cost the same way the page does: what the
    // definition agreed, and the transaction ids to settle it against. It does
    // not invent a settled total it cannot prove.
    const money = _proofMoney(def, timeline);
    const pack = {
      kind: 'bitclaw-wf-proof-pack', v: 2,
      generatedAt: new Date().toISOString(),
      wfId: def.wfId || null, title: def.title || null, boardId: def.boardId || null, ownerAddr: def.ownerAddr || null,
      defTxid: def.txid || null, runId: run.runId || null, overallStatus: run.lastStatus || null,
      steps: (timeline || []).map(r => ({
        idx: r.idx, label: r.label, type: r.type, status: r.status,
        txid: r.txid || null, ts: r.ts || null, ctxHash: r.ctxHash || null,
        ...(r.runTxid ? { runTxid: r.runTxid } : {}),
        ...(r.txRunTxid ? { txRunTxid: r.txRunTxid } : {}),
      })),
      ...(run.lastRunTxid ? { lastRunTxid: run.lastRunTxid } : {}),
      lifecycleCommitment: proof.lifecycleCommitment || run.lifecycleCommitment || null,
      money,
      spv: null,
      evidence: {},
      verifyAt: 'https://1bitclaw.com/verify',
      note: 'Check this file yourself: open https://1bitclaw.com/verify (save that page and it works offline) or run `node scripts/wf-proof-verify.mjs <file>` from the 1BitClaw repository. For every transaction it recomputes the id from the bytes, the merkle path to the block header and the header\'s proof-of-work, then reads the records: the definition (MM_WF) must be signed by ownerAddr; each runner record (WF_RUN, runTxid) must state this flow, run, step, status and ctxHash; txRunTxid is the earlier record that named the step\'s transaction, lastRunTxid the one that states the overall status. The one fact a file cannot prove — that the blocks are in the main chain — is left to you: compare the block ids with any explorer or node.',
    };
    const isTxid = (t) => /^[0-9a-f]{64}$/i.test(t || '');
    const txids = [...new Set([def.txid, ...pack.steps.flatMap(s => [s.txid, s.runTxid, s.txRunTxid]), pack.lastRunTxid].filter(isTxid).map(t => String(t).toLowerCase()))];
    if (bc?.v2data?.fetchTxHex) {
      const blocks = new Map();
      // Who signed matters for the definition and the progress records, not for a step's own transaction.
      const records = new Set([def.txid, ...pack.steps.flatMap(s => [s.runTxid, s.txRunTxid]), pack.lastRunTxid].filter(Boolean).map(t => String(t).toLowerCase()));
      for (const t of txids) pack.evidence[t] = await _collectEvidence(bc, t, blocks, records.has(t));
    }
    if (bc?.spv?.verifyTx) {
      pack.spv = {};
      for (const t of txids) {
        try { const r = await _retry(() => bc.spv.verifyTx(t), (x) => x === true || !!x?.ok, 2); pack.spv[t] = (r && typeof r === 'object') ? r : { ok: !!r }; }
        catch (e) { pack.spv[t] = { ok: false, error: String(e?.message || e) }; }
      }
    }
    return pack;
  }
  /* ── Certificate (2026-12-10, flows-growth-directions §4) ─────────────────
   * A one-page printable summary with a QR code to this proof page. It is a
   * pointer, not the proof: the sheet says so and tells the reader how to
   * check (scan → live page, or proof pack → /verify, also offline). */
  async function _qrDataUrl(text) {
    if (typeof window.__v3_renderQR !== 'function') return null;
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-9999px;top:0;width:220px';
    document.body.appendChild(host);
    try {
      window.__v3_renderQR(text, host);
      for (let i = 0; i < 40; i++) {
        const c = host.querySelector('canvas');
        if (c) return c.toDataURL('image/png');
        if (host.firstElementChild && host.firstElementChild.tagName === 'DIV') return null;   // text fallback: the QR library did not load
        await new Promise(r => setTimeout(r, 100));
      }
      return null;
    } catch { return null; } finally { host.remove(); }
  }
  function _certificateHtml(proof, { link, qr }) {
    const { def, run, timeline } = proof;
    const money = _proofMoney(def, timeline);
    const st = run.lastStatus ? (_stClass(run.lastStatus).known ? _stClass(run.lastStatus).label : run.lastStatus) : 'not started';
    const tss = (timeline || []).map(r => r.ts).filter(Boolean).sort((a, b) => a - b);
    const day = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const rows = (timeline || []).map(r => `<tr><td>${esc(r.idx)}</td><td>${esc(r.label)}</td><td>${esc(r.status)}</td><td class="m">${r.txid ? esc(r.txid) : '—'}</td></tr>`).join('');
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Certificate — ${esc(def.title || def.wfId || 'flow')}</title>
<style>
  body{font:13px/1.45 Georgia,'Times New Roman',serif;color:#111;margin:32px auto;max-width:760px;padding:0 20px}
  h1{font-size:24px;margin:0 0 2px;letter-spacing:.5px} .sub{color:#555;margin:0 0 18px}
  .top{display:flex;gap:22px;align-items:flex-start;justify-content:space-between}
  dl{display:grid;grid-template-columns:max-content 1fr;gap:3px 14px;margin:0} dt{color:#555} dd{margin:0;word-break:break-all}
  table{width:100%;border-collapse:collapse;margin:18px 0;font-size:12px} th,td{border-bottom:1px solid #ccc;padding:5px 6px;text-align:left;vertical-align:top}
  .m{font:10.5px ui-monospace,Menlo,monospace;word-break:break-all} .foot{color:#444;font-size:11.5px;border-top:1px solid #999;padding-top:10px}
  .qr{text-align:center;font-size:10px;color:#555;width:170px} .qr img{width:160px;height:160px;image-rendering:pixelated}
  .bar{margin:0 0 18px} @media print{.bar{display:none} body{margin:0 auto}}
</style></head><body>
<div class="bar"><button onclick="window.print()">🖨 Print / save as PDF</button></div>
<div class="top"><div>
  <h1>Certificate of execution</h1>
  <p class="sub">${esc(def.title || 'A process run on the BSV blockchain')}</p>
  <dl>
    <dt>Status</dt><dd><b>${esc(st)}</b></dd>
    <dt>Flow</dt><dd>${esc(def.wfId || '—')}</dd>
    ${run.runId ? `<dt>Run</dt><dd>${esc(run.runId)}</dd>` : ''}
    <dt>Owner</dt><dd>${esc(def.ownerAddr || 'unknown')}</dd>
    ${def.txid ? `<dt>Definition</dt><dd class="m">${esc(def.txid)}</dd>` : ''}
    ${tss.length ? `<dt>Recorded</dt><dd>${esc(day(tss[0]))}${tss.length > 1 ? ' — ' + esc(day(tss[tss.length - 1])) : ''}</dd>` : ''}
    ${money && money.moneySteps ? `<dt>Agreed payments</dt><dd>${esc(_satFmtP(money.declared))}</dd>` : ''}
  </dl>
</div>
<div class="qr">${qr ? `<img src="${qr}" alt="QR code of the proof page">` : ''}<div>${qr ? 'Scan to open the live proof page' : esc(link)}</div></div></div>
<table><tr><th>#</th><th>Step</th><th>Status</th><th>Transaction</th></tr>${rows || '<tr><td colspan="4">No steps recorded.</td></tr>'}</table>
<div class="foot">
  <p>This sheet summarizes public blockchain records. It is not itself the proof, and nobody — including 1BitClaw — has to be trusted to check it:</p>
  <p>1. Open the proof page: <span class="m">${esc(link)}</span><br>2. Download its proof pack and open <b>1bitclaw.com/verify</b> — every transaction, merkle path and block header is recomputed in your browser, also offline.<br>3. Compare the block ids it lists with any block explorer.</p>
  <p>Printed ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC.</p>
</div></body></html>`;
  }
  async function _openCertificate(proof) {
    const win = window.open('', '_blank');           // synchronously, inside the click — after an await it is a blocked pop-up
    if (!win) return false;
    win.document.write('<p style="font:14px system-ui;padding:20px">Preparing the certificate…</p>');
    const link = _buildStepLink(proof.def.wfId, proof.run.runId);
    const qr = await _qrDataUrl(link);
    win.document.open(); win.document.write(_certificateHtml(proof, { link, qr })); win.document.close();
    return true;
  }
  function _downloadJson(filename, obj) {
    try {
      const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; document.body.appendChild(a); a.click();
      setTimeout(() => { try { URL.revokeObjectURL(url); a.remove(); } catch {} }, 0);
    } catch {}
  }

  /* ── Фаза G4 / J3 (flows-product-repositioning-plan-2026-08-20) ────────────
   * What the run actually cost, on the page an outside observer reads.
   *
   * The honesty rule this follows: a proof page must not print a number it
   * cannot back. So the money block separates what the SIGNED DEFINITION
   * declared each completed step would pay (a fact about the agreement, and
   * the only figure a wallet-less reader can get without indexing every
   * transaction) from what settled on-chain — which is what the transaction
   * ids are for, and what "Verify independently" below actually checks.
   * Failed and retried steps are counted, not hidden: they cost miner fees
   * and they are part of what happened. */
  /* Plan 2026-09-17 5.1 — the one reading of a published definition, verbatim
   * from infra/lib/wf-flow-def.mjs (local-test/flows-flow-def-test.mjs). */
/* <wf-flow-def:begin> */
  function publishedDefToFlowDef(def) {
    const steps = Array.isArray(def && def.steps) ? def.steps : [];
    if (!steps.length) return null;
    return {
      policy: { ...((def && def.policy) || {}) },
      steps: steps.map((st, i) => {
        const s = st && typeof st === 'object' ? st : {};
        const outs = Array.isArray(s.paymentOutputs) ? s.paymentOutputs : [];
        const esc = s.escrowSpec && typeof s.escrowSpec === 'object' ? s.escrowSpec : null;
        const wc = s.waitCondition && typeof s.waitCondition === 'object' ? s.waitCondition : {};
        const cs = s.contractStep && typeof s.contractStep === 'object' ? s.contractStep : null;
        const a = s.actor;
        return {
          idx: s.idx != null ? s.idx : i,
          nodeId: s.nodeId || null,
          type: s.type || null,
          label: s.label || s.name || ('step ' + (i + 1)),
          name: s.label || s.name || ('step ' + (i + 1)),
          // What moves money, exactly as published. A {{ctx.*}} amount stays a
          // template: it is decided when the step runs.
          ...(outs.length ? { paymentOutputs: outs.map(o => ({ toAddr: (o && (o.toAddr || o.addr)) || '', sats: o && o.sats != null ? o.sats : 0, ...(o && o.payRail ? { payRail: o.payRail } : {}) })) } : {}),
          ...(esc ? { escrowSpec: { priceSats: esc.priceSats != null ? esc.priceSats : 0, beneficiary: esc.beneficiary || '', lockBlocks: esc.lockBlocks != null ? esc.lockBlocks : null } } : {}),
          // The comparable projection the semantic diff reads. Recipients read
          // both `toAddr` and `addr`: reading one is how a changed payee slips by.
          recipients: outs.map(o => String((o && (o.toAddr || o.addr)) || '')),
          amounts: outs.map(o => Number(o && o.sats) || 0),
          escrowSats: Number(s.escrowSats) || Number(esc && esc.priceSats) || 0,
          // On the wire a delegated step is an assign plus a wait naming the
          // actors, and a decision carries its actor as an object: one string.
          actor: (Array.isArray(wc.actors) && wc.actors.length ? wc.actors.join(',') : a && typeof a === 'object' ? a.kind : a) || 'me',
          quorum: s.quorum != null ? s.quorum : wc.minCount != null ? wc.minCount : wc.minSigs != null ? wc.minSigs : s.minSigs != null ? s.minSigs : null,
          contract: s.contract ? { name: s.contract.name || '', method: s.contract.method || '', deploy: !!s.contract.isDeploy }
            : cs ? { name: String(cs.contractName || ''), method: String(cs.methodName || cs.method || ''), deploy: String(cs.kind || '') === 'contract_deploy' } : null,
          ...(s.contractStep ? { contractStep: s.contractStep } : {}),
          requireConf: !!s.requireConf,
          minConf: s.minConf != null ? s.minConf : wc.minConf != null ? wc.minConf : null,
          subflow: s.type === 'sub_workflow' ? (s.wfId || s.subWfId || '') : null,
          subflowInputs: s.type === 'sub_workflow' && Array.isArray(s.inputs) ? s.inputs.slice() : [],
          subflowOutputs: s.type === 'sub_workflow' && Array.isArray(s.outputs) ? s.outputs.slice() : [],
          onError: s.onError != null ? s.onError : null,
          onTimeout: s.onTimeout != null ? s.onTimeout : null,
          ...(s.retry ? { retry: s.retry } : {}),
          // What the Run panel's Decide / Signal buttons need on a device that
          // did not publish the flow.
          ...(s.type === 'decision' ? { options: Array.isArray(s.options) ? s.options : [], allowComment: !!s.allowComment, encryptReason: s.encryptReason || false } : {}),
          ...(s.type === 'wait' && s.waitCondition && s.waitCondition.verify === 'signal' ? { signalKey: String(s.waitCondition.signalKey || '') } : {}),
        };
      }),
    };
  }
/* <wf-flow-def:end> */

  function _proofMoney(def, timeline) {
    const rows = Array.isArray(timeline) ? timeline : [];
    const steps = (publishedDefToFlowDef(def) || { steps: [] }).steps;
    const out = { declared: 0, paidDeclared: 0, txids: [], done: 0, failed: 0, pending: 0, moneySteps: 0 };
    // Plan 2026-09-17 1.1 — the published definition carries paymentOutputs and
    // escrowSpec; it never carried a flat `sats`, so this page declared 0 sat
    // for every flow. A templated amount is decided at run time and not summed.
    const moneyOf = (s) => {
      let n = 0;
      for (const o of (Array.isArray(s?.paymentOutputs) ? s.paymentOutputs : [])) {
        if (typeof o?.sats === 'string' && /\{\{/.test(o.sats)) continue;
        n += Number(o?.sats) || 0;
      }
      return n + (Number(s?.escrowSpec?.priceSats ?? s?.escrowSats) || 0);
    };
    for (const s of steps) {
      const sats = moneyOf(s);
      if (sats > 0) { out.declared += sats; out.moneySteps++; }
    }
    // "To the seller" and "back to the buyer" are two ends of one escrow: together they never pay more than it holds.
    if (def?.budgetSats > 0 && steps.every(s => !moneyOf(s) || (s.paymentOutputs || []).every(o => o?.payRail === 'escrow2'))) out.declared = Math.min(out.declared, def.budgetSats);
    for (const r of rows) {
      const st = String(r?.status || '');
      const ph = _stClass(st).phase;
      if (ph === 'failed' || ph === 'stopped') out.failed++;
      else if (ph === 'completed') out.done++;
      else out.pending++;
      if (r?.txid && !out.txids.includes(r.txid)) out.txids.push(r.txid);
      const def_ = steps[r?.idx];
      if (def_ && ph === 'completed') out.paidDeclared += moneyOf(def_);
    }
    return out;
  }

  function _satFmtP(n) {
    const v = Math.max(0, Math.round(Number(n) || 0));
    return v >= 1e8 ? (v / 1e8).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') + ' BSV'
      : v >= 1000 ? v.toLocaleString('en-US') + ' sat' : v + ' sat';
  }

  function _moneyHtml(money) {
    if (!money || (!money.declared && !money.txids.length)) return '';
    const cell = (label, value, tip) =>
      `<span title="${esc(tip)}" style="white-space:nowrap"><span style="opacity:.65">${esc(label)}</span> ${value}</span>`;
    return `
      <div class="wfp-money" style="margin:10px 0;padding:8px 10px;border:1px solid rgba(247,147,26,.3);border-radius:8px;font-size:11px;display:flex;gap:10px;flex-wrap:wrap;align-items:baseline">
        <b style="color:#f7931a">Money</b>
        ${money.moneySteps ? cell('agreed total', esc(_satFmtP(money.declared)), 'What the signed definition says this process pays in total, across all its money steps') : cell('payments', 'none', 'This process moves no funds')}
        ${money.paidDeclared ? cell('paid so far (agreed amount)', esc(_satFmtP(money.paidDeclared)), 'The amounts the definition declared for the steps that have completed. Follow the transaction ids to settle these on-chain — this figure states the agreement, not the settlement') : ''}
        ${cell('transactions', String(money.txids.length), 'Distinct transactions recorded by this run')}
        ${cell('steps', `${money.done} done${money.failed ? ` · ${money.failed} failed` : ''}${money.pending ? ` · ${money.pending} pending` : ''}`, 'Failed and retried steps are counted here — they happened, and they cost miner fees')}
      </div>`;
  }

  function _render(container, proof, opts = {}) {
    const { def, run } = proof;
    const timeline = _applyProvisional(proof.timeline, opts.provisional);
    const money = _proofMoney(def, timeline);
    const over = _stClass(run.lastStatus || '').terminal;
    // A step the compiler added for itself, which never ran, says nothing to a reader.
    const rows = timeline.filter(row => !(row.synthetic && row.status === 'not started')).map(row => `
      <div class="wfp-row${opts.focusStepIdx === row.idx ? ' wfp-row-focus' : ''}" data-step-idx="${esc(row.idx)}">
        <div class="wfp-icon" style="color:${esc(ST_COLOR[row.status] || '#8b949e')}">${esc(ST_ICON[row.status] || '·')}</div>
        <div style="flex:1;min-width:0">
          <div class="wfp-label" title="${esc(row.label)}">${esc(row.plain || row.label)}</div>
          <div class="wfp-sub" ${row.status === 'provisional' ? 'title="Seen live via TX_PUSH, envelope-verified — not yet chain-confirmed. Finalizes automatically once the real record lands."' : ''}>${esc(row.status === 'provisional' ? '0-conf · seen live, unconfirmed' : (WF_RUN_STATUS[row.status] ? _stClass(row.status).label : over && row.status === 'not started' ? 'not needed: the flow took another route' : row.status))}${row.txid ? ` · <a href="https://whatsonchain.com/tx/${esc(row.txid)}" target="_blank" rel="noopener">${esc(shortHex(row.txid))}</a>` : ''}${row.ts ? ' · ' + esc(new Date(row.ts * 1000).toLocaleString()) : ''}</div>
          ${row.ctxHash ? `<div class="wfp-ctxhash" title="Context digest published by the runner at this step — an independently-held copy of the execution context can be verified by re-hashing it and comparing.">🔒 ctxHash ${esc(shortHex(row.ctxHash, 24))}</div>` : ''}
          ${row.actors.length ? `<div class="wfp-actors">${row.actors.map(a => `${esc(shortHex(a.addr, 10))}: ${esc(a.event)}`).join(' · ')}</div>` : ''}
        </div>
        <button class="wfp-copy" data-step-idx="${esc(row.idx)}" title="Copy a direct link to this step">🔗 copy</button>
      </div>`).join('');
    container.innerHTML = `
      <div class="wfp-wrap"><div class="wfp-body">
        <div class="wfp-hd">🛰 ${esc(def.title || 'Process proof')}</div>
        ${def.title ? '<div class="wfp-meta">Proof of execution — every claim below is re-checkable against the blockchain by anyone, with no account here.</div>' : ''}
        <div class="wfp-meta">wfId ${esc(def.wfId || '?')}${def.boardId ? ' · flow ' + esc(def.boardId) : ''}${run.runId ? ' · run ' + esc(shortHex(run.runId, 12)) : ''}${run.runnerId ? ' · runner ' + esc(run.runnerId) : ''}</div>
        <div class="wfp-meta">Owner: ${esc(def.ownerAddr || 'unknown')}</div>
        ${def.terms ? `<div class="wfp-meta">What counts as delivery: ${esc(def.terms)}</div>` : ''}
        <div class="wfp-overall">Overall status: <b style="color:${esc(ST_COLOR[run.lastStatus] || '#8b949e')}" title="${esc(run.lastStatus || '')}">${esc(!run.lastStatus ? 'not started' : (_stClass(run.lastStatus).known ? _stClass(run.lastStatus).label : run.lastStatus))}</b></div>
        ${_moneyHtml(money)}
        <div class="wfp-verify" style="margin:0 0 10px;font-size:11px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button id="wfp-verify" class="wfp-copy" title="Fetch a merkle proof for every transaction in this run and check it against real block headers. Nothing here is taken on trust from this page or from any BitClaw server.">🔍 Verify independently</button>
          <span id="wfp-verify-out" style="color:var(--c-text3,#8b949e)"></span>
        </div>
        ${rows || '<div class="wfp-empty">No steps found for this flow yet.</div>'}
        <div class="wfp-foot">Read-only proof — every transaction above can be checked against the BSV chain by anyone, no wallet needed. Nothing here counts as verified until "Verify independently" says so.${def.txid ? ` <a href="https://whatsonchain.com/tx/${esc(def.txid)}" target="_blank" rel="noopener">source tx</a>` : ''} · <button class="wfp-copy" id="wfp-proofpack" title="Download a proof pack: the bytes of every transaction of this run, their merkle proofs and block headers. Check it at 1bitclaw.com/verify — in your browser, also offline.">⬇ Proof pack</button> <button class="wfp-copy" id="wfp-cert" title="A printable one-page summary with a QR code to this page — for a folder, an email or a wall.">🖨 Certificate</button> <a href="/verify" target="_blank" rel="noopener" style="font-size:10px">check a pack</a></div>
      </div></div>`;
    const certBtn = container.querySelector('#wfp-cert');
    if (certBtn) certBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await _openCertificate(proof).catch(() => false);
      if (!ok) { const orig = certBtn.textContent; certBtn.textContent = '⚠ allow pop-ups'; setTimeout(() => { certBtn.textContent = orig; }, 2000); }
    });
    const packBtn = container.querySelector('#wfp-proofpack');
    if (packBtn) packBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const orig = packBtn.textContent; packBtn.textContent = '… building'; packBtn.disabled = true;
      let wait = 1600; _packBusy = true;
      try {
        const pack = await _buildProofPack(opts.bc, proof);
        const gaps = _packGaps(pack);
        _downloadJson(`wf-proof-${(def.wfId || 'workflow')}${run.runId ? '-' + String(run.runId).slice(0, 12) : ''}.json`, pack);
        packBtn.textContent = gaps ? '⚠ incomplete — try again later' : '✓ downloaded';
        packBtn.title = gaps ? gaps + ' transaction(s) have no bytes or no block proof in this file: they are not in a block yet, or the chain data service did not answer. /verify will say "Partly proven".' : '';
        wait = gaps ? 6000 : 1600;
      } catch { packBtn.textContent = '⚠ failed'; }
      _packBusy = false;
      setTimeout(() => { packBtn.textContent = orig; packBtn.disabled = false; }, wait);
    });
    /* ── Фаза J4 — independent verification, on demand ────────────────────────
     * The proof pack has always carried SPV results for whoever downloads it.
     * A reader who never downloads anything got no verification at all — the
     * page simply asserted a status and they either believed it or did not.
     *
     * This runs the SAME bc.spv.verifyTx the pack uses, live, and paints the
     * outcome per row with the three states kept distinct on purpose:
     *   verified   — a merkle proof against a real header chain. Plan
     *                2026-09-17 §0.6: this is the "verified independently"
     *                badge; "confirmed" is reserved for the indexer's word.
     *   0-conf     — the transaction is known but not in a block yet
     *   unverified — this browser could not check it, which is NOT the same
     *                as "invalid" and must never be shown as a failure
     * An indexer saying "done" is not proof; a header chain is. */
    const vBtn = container.querySelector('#wfp-verify');
    const vOut = container.querySelector('#wfp-verify-out');
    if (vBtn) vBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const spv = opts.bc?.spv;
      if (!spv?.verifyTx) { if (vOut) vOut.textContent = 'SPV is unavailable in this session — download the proof pack and verify offline.'; return; }
      vBtn.disabled = true; const orig = vBtn.textContent; vBtn.textContent = '… verifying';
      const txids = [...new Set(timeline.map(r => r.txid).filter(t => /^[0-9a-f]{64}$/i.test(t || '')))];
      let verified = 0, zeroConf = 0, unverified = 0;
      for (const txid of txids) {
        let res = null;
        try { res = await spv.verifyTx(txid); } catch {}
        const ok = res === true || (res && typeof res === 'object' && res.ok);
        const conf = Number(res?.confirmations ?? res?.conf ?? 0) || 0;
        const state = ok && conf > 0 ? 'verified' : ok ? '0-conf' : 'unverified';
        if (state === 'verified') verified++; else if (state === '0-conf') zeroConf++; else unverified++;
        for (const row of container.querySelectorAll('.wfp-row')) {
          const sub = row.querySelector('.wfp-sub');
          if (!sub || !sub.textContent.includes(String(txid).slice(0, 10))) continue;
          const badge = document.createElement('div');
          badge.style.cssText = 'font-size:10px;margin-top:2px;color:'
            + (state === 'verified' ? '#3fb950' : state === '0-conf' ? '#f0883e' : '#8b949e');
          badge.title = state === 'verified'
            ? 'Merkle proof checked against a real block header — independent of this page and of any BitClaw server'
            : state === '0-conf'
              ? 'Broadcast and seen, but not yet in a block. Not final: a 0-conf transaction can still be replaced.'
              : 'This browser could not obtain a proof right now. That is not evidence of anything being wrong — retry, or verify the txid yourself.';
          badge.textContent = state === 'verified' ? `✔ verified independently${conf ? ` (${conf} conf, SPV)` : ' (SPV)'}`
            : state === '0-conf' ? '🟠 seen, 0-conf — not final'
            : '⚪ could not verify here';
          sub.parentNode.insertBefore(badge, sub.nextSibling);
        }
      }
      if (vOut) vOut.textContent = txids.length
        ? `${verified} verified independently · ${zeroConf} at 0-conf · ${unverified} could not be verified here, of ${txids.length} transaction(s).`
        : 'No transactions recorded for this run yet.';
      vBtn.textContent = orig; vBtn.disabled = false;
    });

    container.querySelectorAll('.wfp-copy').forEach(btn => {
      // Both of these carry .wfp-copy purely for the button chrome and own
      // their own handlers above — a copy-link handler on top of them would
      // hijack the click.
      if (btn.id === 'wfp-proofpack' || btn.id === 'wfp-verify') return;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.stepIdx, 10);
        _copyToClipboard(_buildStepLink(def.wfId, run.runId, Number.isInteger(idx) ? idx : null));
        const orig = btn.textContent;
        btn.textContent = '✓ copied';
        setTimeout(() => { btn.textContent = orig; }, 1200);
      });
    });
    if (opts.focusStepIdx != null) {
      const idxSel = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(opts.focusStepIdx)) : opts.focusStepIdx;
      const el = container.querySelector(`.wfp-row[data-step-idx="${idxSel}"]`);
      if (el) setTimeout(() => { try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch {} }, 60);
    }
  }

  function _stopLiveUpdates(bc) {
    if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
    if (_pushHandler) { try { bc?.ws?.offTxPush?.(_pushHandler); } catch {} _pushHandler = null; }
    if (_subscribedBoardId) { try { bc?.ws?.unsub?.(['board:' + _subscribedBoardId]); } catch {} _subscribedBoardId = null; }
    _provisional = {};
  }

  async function mount(container, ctx) {
    _root = container; _ctx = ctx;
    _ensureCss();
    const bc = ctx.bitclaw;
    // H4.3 (round-2 plan): wf-proof/<wfId>/<runId>[/<stepIdx>] — txid stays
    // first for the original /e/<mm_wf_txid> link shape (empty string when
    // arriving from a WF_RUN/WF_STEP/WF_PAY entity link that only carries a
    // wfId, not the original MM_WF publish txid — see shell.js).
    let [txid, wfIdParam, runIdParam, stepIdxParam] = ctx.params || [];
    // The page's own shareable link (_buildStepLink, the certificate QR) is
    // wf-proof/<wfId>/<runId>[/<stepIdx>], with no txid: a first segment that is
    // not a txid is the wfId (2026-12-11, the route was never registered before).
    if (txid && !/^[0-9a-f]{64}$/i.test(txid)) [txid, wfIdParam, runIdParam, stepIdxParam] = ['', txid, wfIdParam, runIdParam];
    container.innerHTML = '<div class="wfp-wrap"><div class="wfp-spin"></div></div>';
    if (!txid && !wfIdParam) {
      container.innerHTML = '<div class="wfp-wrap"><div class="wfp-empty">This link is missing a flow reference.</div></div>';
      return;
    }
    const focusStepIdx = stepIdxParam != null && stepIdxParam !== '' ? parseInt(stepIdxParam, 10) : null;
    const renderOpts = { focusStepIdx: Number.isInteger(focusStepIdx) ? focusStepIdx : null, bc }; // bc: D1 proof-pack export

    async function _reload() {
      const proof = await _loadProof(bc, txid, wfIdParam, runIdParam || null);
      if (_root !== container) return null; // unmounted while loading
      if (!proof) { container.innerHTML = '<div class="wfp-wrap"><div class="wfp-empty">Could not load this flow — not a published MM_WF record, or unreachable right now.</div></div>'; return null; }
      _render(container, proof, { ...renderOpts, provisional: _provisional });
      return proof;
    }

    try {
      const proof = await _reload();
      if (!proof) return;

      // H5.5 — live update (see the block above _canFastPath for the
      // relay-auth constraint this works around). Background refetch loop
      // runs for every visitor; the TX_PUSH fast path additionally activates
      // when this tab has a real connected wallet.
      _pollTimer = setInterval(() => {
        if (_root !== container) { _stopLiveUpdates(bc); return; }
        if (_packBusy || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
        _reload().catch(() => {});
      }, WFP_POLL_MS);

      if (_canFastPath(bc) && proof.def.boardId) {
        _subscribedBoardId = proof.def.boardId;
        try { bc.ws.sub(['board:' + _subscribedBoardId]); } catch {}
        _pushHandler = async (m) => {
          const changed = await _handleWfTxPush(bc, proof.def.wfId, m);
          if (changed && _root === container) _render(container, proof, { ...renderOpts, provisional: _provisional });
        };
        try { bc.ws.onTxPush(_pushHandler); } catch {}
      }
    } catch (e) {
      if (_root !== container) return;
      container.innerHTML = `<div class="wfp-wrap"><div class="wfp-empty">Error loading process proof: ${esc(e?.message || e)}</div></div>`;
    }
  }

  window.BitClawV2Modules['wf-proof'] = {
    meta: { title: 'Process Proof', icon: '🛰', description: 'Read-only proof-of-execution timeline for a published flow — no wallet required.' },
    mount,
    unmount() { _packBusy = false; _stopLiveUpdates(_ctx?.bitclaw); _root = null; _ctx = null; },
    __test: {
      certificateHtml: _certificateHtml,
      decodeMmWfPayload: _decodeMmWfPayload,
      ingestWfRun: _ingestWfRun,
      ingestWfStep: _ingestWfStep,
      mergeWorkerDetail: _mergeWorkerDetail,
      buildTimeline: _buildTimeline,
      // Фаза G4/J3 (flows-product-repositioning-plan-2026-08-20)
      proofMoney: _proofMoney,
      moneyHtml: _moneyHtml,
      freshRun: _freshRun,
      loadProof: _loadProof,
      buildStepLink: _buildStepLink,
      canFastPath: _canFastPath,
      applyProvisional: _applyProvisional,
      handleWfTxPush: _handleWfTxPush,
      getProvisional: () => _provisional,
      resetProvisional: () => { _provisional = {}; },
      // D1 (workflow-layer-audit-bsv-innovation-plan.md) — proof-pack seam
      // (local-test/wfproof-proofpack-test.mjs).
      buildProofPack: _buildProofPack,
      packGaps: _packGaps,
      setRetryMs: (ms) => { _retryMs = ms; },
      decodeWfRunCommit: _decodeWfRunCommit,
      ingestWfRunCommit: _ingestWfRunCommit,
    },
  };
})();
