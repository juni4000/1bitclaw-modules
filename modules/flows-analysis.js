/**
 * flows-analysis.js — Flows: the analysis and safe-change surfaces.
 *
 * Tracks B4-B10 of docs/plans/flows-beginner-and-complex-ux-improvement-plan-
 * 2026-08-21.md: the data-lineage explorer, the table editor, the scenario
 * matrix, change impact, the causal run debugger and the exception lens.
 *
 * WHY THIS IS A SEPARATE FILE
 * ---------------------------
 * These are the surfaces an author opens AFTER the flow exists and BEFORE
 * they change it. Not one of them is on the path to a first flow, none is
 * touched by a participant answering an invite, and none is needed to render
 * the canvas — so none of them has any business being parsed by every visitor
 * of every board. mindmap.js was 1843 KB against a recorded 1900 KB ceiling
 * (local-test/flows-performance-test.mjs); this split is what stops the next
 * feature from being a negotiation with that number.
 *
 * The cut is NOT "everything under Этапы 5-6". Two things deliberately stayed
 * behind in mindmap.js, because they are read SYNCHRONOUSLY on paths that
 * cannot wait for a fetch:
 *
 *   • the B7 semantic diff (_flowDefinition / _semanticDiff / _diffHtml /
 *     _defFromPublished) — Review renders it inline while deciding whether
 *     Publish may be enabled;
 *   • _exceptionPaths / EXCEPTION_KINDS — _currentFocusSet() calls it on the
 *     canvas render path, which is the same 16 ms budget the filter
 *     optimisation was written for.
 *
 * Both are passed back IN through ctx, so the code here still calls them by
 * their original names.
 *
 * CONTRACT
 * --------
 * window.BitClawFlowsAnalysis.create(ctx) -> api
 *
 * ctx carries mindmap.js's own closure members. That list was derived by
 * free-identifier analysis of the moved code (parse, subtract every binding it
 * declares itself, subtract the standard globals — what remains is exactly what
 * it borrows), not assembled by hand: a name missed here is a ReferenceError at
 * the moment a surface opens, on a path no unit test walks. create() is
 * cheap and the code below holds NO module-level mutable state, so mindmap.js
 * builds a fresh instance per call rather than caching one: S is reassigned on
 * every mount, and a cached instance would quietly hold the previous board's.
 *
 * The moved code is byte-identical to what it was inside mindmap.js, including
 * its two-space indentation. It is NOT re-indented on purpose: several of these
 * functions build HTML with template literals, and adding leading whitespace
 * inside one changes the string it emits — a cosmetic edit that would silently
 * rewrite rendered markup.
 */

(function () {
  'use strict';

  /* ── Run event log + reducer — VERBATIM copy of infra/lib/wf-run-log.mjs ─────
   * Plan 2026-09-17 Этап 4. Pure (the status table and the money rule are
   * passed in), so it lives outside create(). local-test/flows-run-log-test.mjs
   * compares this text with the canon and runs both on the same logs. */
/* <wf-run-log:begin> */
  const RUN_LOG_MAX = 500;

  const RUN_EVENT_ORDER = { assign: 0, paused: 1, resumed: 2, migrated: 2, started: 3, retrying: 4, waiting: 5, actor: 6, sent: 7, failed: 8, done: 9, killed: 9, commit: 10, ctrl: 0 };
  function _runEventRank(e) {
    const k = e.kind === 'run' ? e.status : e.kind;
    const r = RUN_EVENT_ORDER[k];
    return (Number.isInteger(e.stepIdx) ? e.stepIdx : 0) * 16 + (r == null ? 11 : r);
  }

  /** One on-chain (or UMS-delivered) record → one event, or null. */
  function parseRunRecord(record, meta) {
    const m = meta || {};
    if (typeof record !== 'string') return null;
    const f = record.split('|');
    const int = (v) => { const n = parseInt(v, 10); return Number.isInteger(n) ? n : null; };
    const base = { record, recTxid: m.recTxid || '', height: Number(m.height) > 0 ? Number(m.height) : null, seq: Number(m.seq) || 0 };
    if (f[0] === 'WF_RUN' && f[1]) {
      return { ...base, kind: 'run', wfId: f[1], runId: f[2] || '', stepIdx: int(f[3]), status: f[4] || '', txid: f[5] || '',
        ts: int(f[6]) || Number(m.ts) || 0, runnerId: f[7] || '', ctxHash: f[8] || '', triggerKey: f[9] || '', jump: f[10] === '1' };
    }
    if (f[0] === 'WF_STEP' && f[1] === '1' && f[2]) {
      return { ...base, kind: 'actor', wfId: f[2], runId: f[3] || '', stepIdx: int(f[4]), actorAddr: f[5] || '', event: f[6] || '', ts: int(f[8]) || Number(m.ts) || 0 };
    }
    if (f[0] === 'WF_ASSIGN' && f[1] === '1' && f[2]) {
      return { ...base, kind: 'assign', wfId: f[2], runId: f[3] || '', stepIdx: int(f[4]), actorAddr: f[5] || '', deadline: int(f[7]) || 0, ts: int(f[8]) || Number(m.ts) || 0 };
    }
    if (f[0] === 'WF_CTRL' && f[1] && f[2]) {
      const runScoped = f.length >= 5;
      return { ...base, kind: 'ctrl', op: f[1], wfId: f[2], runId: runScoped ? (f[3] || '') : '', ts: int(runScoped ? f[4] : f[3]) || Number(m.ts) || 0 };
    }
    if (f[0] === 'WF_RUN_COMMIT' && f[1] === '1' && f[2]) {
      return { ...base, kind: 'commit', wfId: f[2], runId: f[3] || '', ts: Number(m.ts) || 0, commitTxid: m.recTxid || '' };
    }
    return null;
  }

  /** Append without duplicates and keep the log in a deterministic order.
   *  A record carried by a transaction is identified by that txid: a loop pass
   *  in the same second can repeat a breadcrumb's text exactly, and each pass
   *  is still its own transaction. A record without one (a live push that has
   *  not been matched to the chain yet) is identified by its text, and the
   *  first same-text entry still missing a txid adopts the txid when the chain
   *  copy arrives. Until then, identical same-second repeats read as one. */
  function appendRunEvents(log, events) {
    const out = Array.isArray(log) ? log.slice() : [];
    let seq = out.reduce((n, e) => Math.max(n, e.seq || 0), 0);
    for (const e of (events || [])) {
      if (!e) continue;
      if (e.recTxid) {
        if (out.some(x => x.recTxid === e.recTxid)) continue;
        const bare = out.find(x => !x.recTxid && x.record === e.record);
        if (bare) { bare.recTxid = e.recTxid; if (bare.height == null && e.height != null) bare.height = e.height; continue; }
      } else if (out.some(x => x.record === e.record)) continue;
      out.push({ ...e, seq: e.seq || ++seq });
    }
    // Same-second records are common (the runner writes `started` and `sent`
    // for one step inside a second), so the tie-break is the order a runner
    // CAN write them in — never the order they happened to arrive in, which
    // would make the projection depend on who delivered what first.
    out.sort((a, b) => (a.ts || 0) - (b.ts || 0)
      || (a.height == null ? Infinity : a.height) - (b.height == null ? Infinity : b.height)
      || _runEventRank(a) - _runEventRank(b)
      || (a.record < b.record ? -1 : a.record > b.record ? 1 : 0));
    return out.length > RUN_LOG_MAX ? out.slice(out.length - RUN_LOG_MAX) : out;
  }

  /**
   * The one projection of a run.
   * @param {Array} events   parsed events of ONE run (any order; appendRunEvents order is used)
   * @param {{steps?:Array}} flowDef  the published definition (seed shape is enough)
   * @param {{classifyStatus:Function, stepMoney:Function, evidence?:Function}} deps
   */
  function reduceRun(events, flowDef, deps) {
    const classify = deps.classifyStatus;
    const defSteps = Array.isArray(flowDef && flowDef.steps) ? flowDef.steps : [];
    const stepCount = defSteps.length;
    const ordered = appendRunEvents([], events);
    const steps = {};
    const runEvents = [];
    let lastStatus = null, lastTs = 0, terminal = false, terminalAt = null, commitTxid = null, ignoredAfterTerminal = 0;
    const stepOf = (idx) => steps[idx] || (steps[idx] = { idx, status: null, txid: '', ts: 0, history: [], attempts: 0, actors: {}, assigned: [] });
    for (const e of ordered) {
      if (e.kind === 'commit') { commitTxid = e.commitTxid || commitTxid; continue; }
      if (e.kind === 'actor') {
        if (!Number.isInteger(e.stepIdx)) continue;
        const s = stepOf(e.stepIdx);
        const prev = s.actors[e.actorAddr];
        if (!prev || (e.ts || 0) >= (prev.ts || 0)) s.actors[e.actorAddr] = { event: e.event, ts: e.ts };
        continue;
      }
      if (e.kind === 'assign') {
        if (Number.isInteger(e.stepIdx) && !stepOf(e.stepIdx).assigned.includes(e.actorAddr)) stepOf(e.stepIdx).assigned.push(e.actorAddr);
        continue;
      }
      if (e.kind === 'ctrl') { runEvents.push({ kind: 'ctrl', op: e.op, ts: e.ts }); continue; }
      if (e.kind !== 'run') continue;
      const c = classify(e.status);
      // Terminal is absorbing: a breadcrumb that arrives after a run ended (a
      // stale runner, a replayed push) is kept in the log but moves nothing.
      if (terminal) { ignoredAfterTerminal++; continue; }
      const runScope = c.scope === 'run' || (stepCount > 0 && Number.isInteger(e.stepIdx) && e.stepIdx >= stepCount);
      if (runScope) {
        runEvents.push({ kind: 'status', status: e.status, phase: c.phase, ts: e.ts, atStep: Number.isInteger(e.stepIdx) && e.stepIdx < stepCount ? e.stepIdx : null });
      } else if (Number.isInteger(e.stepIdx)) {
        const s = stepOf(e.stepIdx);
        s.history.push({ status: e.status, phase: c.phase, txid: e.txid || '', ts: e.ts, jump: !!e.jump });
        if (e.status === 'started') s.attempts++;
        if ((e.ts || 0) >= (s.ts || 0)) { s.status = e.status; s.ts = e.ts; if (e.txid) s.txid = e.txid; }
      }
      if ((e.ts || 0) >= lastTs) { lastStatus = e.status; lastTs = e.ts || 0; }
      if (c.terminal) { terminal = true; terminalAt = e.ts || 0; lastStatus = e.status; }
    }
    const lc = classify(lastStatus || 'published');
    let current = null;
    if (!terminal) {
      const open = Object.values(steps).filter(s => s.status && classify(s.status).phase !== 'completed');
      const byTs = open.sort((a, b) => (b.ts || 0) - (a.ts || 0))[0] || null;
      current = byTs ? byTs.idx : null;
    }
    const stepStatuses = Object.values(steps).map(s => s.status);
    let bucket = lc.bucket || 'attention';
    let lifecycle = lc.lifecycle;
    if (bucket === 'running' && stepStatuses.some(st => { const p = classify(st).phase; return p === 'waiting' || p === 'paused'; })) { bucket = 'attention'; lifecycle = 'waiting'; }
    const money = { planned: 0, sent: 0, confirmed: 0, atRunTime: [] };
    defSteps.forEach((d, i) => {
      const idx = d && d.idx != null ? Number(d.idx) : i;
      const mv = deps.stepMoney(d);
      if (mv.atRunTime) money.atRunTime.push(idx);
      money.planned += mv.sats;
      const s = steps[idx];
      const done = s && s.history.find(h => h.phase === 'completed');
      if (!done || !mv.sats) return;
      money.sent += mv.sats;
      if (deps.evidence && done.txid) {
        const ev = deps.evidence(done.txid, d);
        if (ev && ev.class === 'chain') money.confirmed += mv.sats;
      }
    });
    const last = current != null ? steps[current] : null;
    return {
      steps, runEvents, lastStatus: lastStatus || null, lastTs, terminal, terminalAt, current,
      phase: lc.phase, lifecycle, bucket, commitTxid, ignoredAfterTerminal, money,
      diagnosisInputs: last ? { stepIdx: last.idx, status: last.status, txid: last.txid || '', attempts: last.attempts, waitingOn: classify(last.status).waitingOn, since: last.ts } : null,
    };
  }
/* <wf-run-log:end> */

  function create(ctx) {
    const {
      esc, S, getNode, _mmPanel, _satFmt, _mmModal,
      _fx, _shortAddr, renderAll, _previewCompile, _stepName, STEP_CAPABILITY,
      _flowResolveTarget, _focusNode, _sheetSpec, MONEY_STEPS, _setFocus, _toast,
      _normSpec, _runByOf, _applyRunBy, _sheetWriteSpec, saveBoards, _flowDefinition, _showCompileDialog,
      _semanticDiff, HUMAN_WAIT_KINDS, _wfRuns, _exceptionPaths, EXCEPTION_KINDS, _saveView,
      renderCenter, _defFromPublished, _diffHtml, _whoCanResolveStep,
      _classifyStatus, _effectiveStepTimeout,
      _myAddr, _hasWif, loadBoards, confirmAsync, notify, _grantAnchor,
      _evidenceOf, _minConfFor, _txVerified, _refreshEvidence,
      _markProofOpened, _ensureWfCatalog, _getWfCatalog, board, _statePropNames, _TRIG_OPS, _trigMatchesWhere, _publishTrigger,
    } = ctx;

  /* ── B4: data lineage ──────────────────────────────────────────────────────
   * The binding picker answers "what can I put here". It cannot answer "who
   * created this, who else reads it, and what breaks if its shape changes" —
   * and in a flow of any size those are the questions that decide whether an
   * edit is safe.
   *
   * Privacy is not an afterthought here. A run value can be encrypted to the
   * flow key (ctxPrivate); showing its runtime content to whoever has the
   * board open would defeat that, so `value` is only ever populated when the
   * caller passes an explicit authorization and the key is not private. */
  function _lineageModel(brd, opts = {}) {
    let preview = opts.preview;
    if (!preview && brd) { try { const r = getNode(brd, brd.rootId); preview = r ? _previewCompile(r, brd) : null; } catch { preview = null; } }
    const rows = (preview?.rows || []);
    const schema = brd?.ctxSchema || {};
    const privateCtx = !!(brd?.wfPolicy?.ctxPrivate || opts.ctxPrivate);
    const authorized = opts.authorized === true;
    const runtime = opts.runtimeValues || null;

    const keys = new Map();   // key → record
    const rec = (k) => {
      if (!keys.has(k)) keys.set(k, {
        key: k, producers: [], consumers: [], transforms: [],
        type: schema[k]?.type || null,
        required: !!schema[k]?.required,
        private: privateCtx,
        value: undefined, valueWithheld: false,
        problem: null,
      });
      return keys.get(k);
    };
    const idOf = (r, i) => r.flow?.nodeId || r.node?.id || ('row' + i);
    const nameOf = (r, i) => _stepName(r, i);

    rows.forEach((r, i) => {
      const f = r.flow || {};
      for (const e of (f.extract || [])) {
        if (!e?.key) continue;
        rec(e.key).producers.push({ nodeId: idOf(r, i), step: nameOf(r, i), idx: i, how: e.from || 'record' });
      }
      for (const k of (f.scriptOutputs || [])) if (k) rec(k).producers.push({ nodeId: idOf(r, i), step: nameOf(r, i), idx: i, how: 'script' });
      for (const tr of (f.transforms || [])) {
        if (!tr?.key) continue;
        const e = rec(tr.key);
        e.producers.push({ nodeId: idOf(r, i), step: nameOf(r, i), idx: i, how: tr.hash ? 'hash' : 'calculation' });
        e.transforms.push({ nodeId: idOf(r, i), step: nameOf(r, i), idx: i, expr: tr.expr || (tr.hash ? `hash(${tr.of || ''})` : '') });
      }
    });
    rows.forEach((r, i) => {
      const f = r.flow || {};
      /* The compiled projection is not enough on its own. Several step kinds
       * (notify is the obvious one) defer their record to execution time, so
       * `flow.record` is null at authoring time and a `{{ctx.x}}` sitting in
       * the body would be invisible here — which is exactly the case that
       * sent the first version of this looking for consumers it never found.
       * Lineage is a question about the flow as AUTHORED, so the node's own
       * spec is read alongside the compiled shape. */
      let rawSpec = '';
      try {
        const node = (f.nodeId || r.node?.id) ? getNode(brd, f.nodeId || r.node.id) : null;
        rawSpec = node ? String(node.actionSpec || '') : '';
      } catch {}
      // Plan 2026-09-17 1.3 (F9) — a structural walk, not JSON.stringify plus a
      // substring search. The old test looked for the KEY NAME "paymentOutputs"
      // inside the stringified VALUE of paymentOutputs, which never contains
      // it, so no binding was ever classified as money. The path a reference
      // sits at is what says how it is used.
      let specObj = rawSpec;
      try { specObj = rawSpec ? JSON.parse(rawSpec) : null; } catch { specObj = rawSpec; }
      const refs = _collectCtxRefs({
        record: f.record, cases: f.cases, transforms: f.transforms,
        paymentOutputs: f.paymentOutputs, switchOn: f.switchOn, contract: f.contract,
        escrowSpec: f.escrowSpec, spec: specObj,
      });
      const RANK = { record: 0, decision: 1, money: 2 };
      const byKey = new Map();
      for (const ref of refs) {
        const use = _ctxRefUse(ref.path, specObj);
        const prev = byKey.get(ref.key);
        if (!prev || RANK[use] > RANK[prev]) byKey.set(ref.key, use);
      }
      for (const [k, usedFor] of byKey) {
        const e = rec(k);
        // A step that produces this key is not also a consumer of it — that
        // would make every transform look like it reads its own output.
        if (e.producers.some(pp => pp.idx === i)) continue;
        e.consumers.push({ nodeId: idOf(r, i), step: nameOf(r, i), idx: i, usedFor });
      }
    });

    for (const e of keys.values()) {
      // Order matters for "who created this": the FIRST producer is the answer.
      e.producers.sort((a, b) => a.idx - b.idx);
      e.consumers.sort((a, b) => a.idx - b.idx);
      if (!e.producers.length) {
        e.problem = schema[e.key]
          ? 'Supplied before the run starts — nothing in the flow produces it.'
          : 'Nothing in this flow produces this value. Every step that uses it will read an empty string.';
      } else if (e.producers.length > 1) {
        e.problem = `${e.producers.length} steps write this value; the last one before a reader wins. That is easy to get wrong when the order changes.`;
      } else if (e.consumers.some(c => c.idx < e.producers[0].idx)) {
        e.problem = 'A step uses this value BEFORE the step that produces it. It will be empty there.';
      }
      // §11.3 — a private run value's content is never exposed to the board
      // view. The lineage (who makes it, who reads it) is not secret; the
      // VALUE is.
      if (runtime && Object.prototype.hasOwnProperty.call(runtime, e.key)) {
        if (e.private && !authorized) { e.valueWithheld = true; }
        else e.value = runtime[e.key];
      }
    }
    const list = [...keys.values()].sort((a, b) => a.key.localeCompare(b.key));
    return {
      keys: list,
      problems: list.filter(k => k.problem),
      byKey: Object.fromEntries(list.map(k => [k.key, k])),
    };
  }

  /** Every {{ctx.key}} inside a value, with the path it sits at
   *  (e.g. `paymentOutputs[0].sats`, `spec.cases[1].when`). */
  function _collectCtxRefs(obj, path = '', out = []) {
    if (obj == null) return out;
    if (typeof obj === 'string') {
      const re = /\{\{ctx\.([A-Za-z0-9_]+)\}\}/g;
      let m;
      while ((m = re.exec(obj))) out.push({ key: m[1], path });
      return out;
    }
    if (Array.isArray(obj)) { obj.forEach((v, i) => _collectCtxRefs(v, `${path}[${i}]`, out)); return out; }
    if (typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) _collectCtxRefs(v, path ? `${path}.${k}` : k, out);
    }
    return out;
  }

  /** How a reference at `path` is used: an amount or a recipient is money, a
   *  routing input is a decision, anything else is written into a record. */
  function _ctxRefUse(path, spec) {
    const p = String(path || '');
    if (/^paymentOutputs\[\d+\]\.(sats|toAddr|addr)\b/.test(p)) return 'money';
    if (/^escrowSpec\.(priceSats|beneficiary)\b/.test(p)) return 'money';
    if (/^(cases|switchOn)\b/.test(p)) return 'decision';
    if (/^spec\./.test(p)) {
      const kind = spec && typeof spec === 'object' ? String(spec.kind || '') : '';
      const leaf = p.replace(/^spec\./, '');
      if (/^(payment|payment_split|escrow|token_transfer)$/.test(kind)
        && /^(sats|toAddr|addr|priceSats|beneficiary|amount|outputs\[\d+\]\.(sats|toAddr|addr)|members\[\d+\])\b/.test(leaf)) return 'money';
      if (/^(cases|switchOn|when|condition|rules)\b/.test(leaf)) return 'decision';
    }
    return 'record';
  }

  /** B4 — the full upstream/downstream path for one value, as node ids, so a
   *  click on a binding can light up everything it touches. */
  function _lineagePath(model, key) {
    const e = model?.byKey?.[key];
    if (!e) return { key, upstream: [], downstream: [], all: [] };
    const upstream = e.producers.map(p => p.nodeId);
    const downstream = e.consumers.map(c => c.nodeId);
    return { key, upstream, downstream, all: [...new Set([...upstream, ...downstream])] };
  }

  /* ── B6: the table editor ──────────────────────────────────────────────────
   * Forty steps, one policy change. The canvas is the wrong tool for that and
   * always was.
   *
   * The rule that makes this safe: nothing is written until the caller has
   * been handed a preview of the consequences. _bulkPreview computes what
   * WOULD change and what that means; _bulkApply refuses to run without a
   * preview token derived from it (§11.3). */
  const BULK_FIELDS = [
    { id: 'actor',     label: 'Who does it',        semantic: true,
      why: 'Changes who is allowed to complete the step — and, for a paying step, whose money moves.' },
    // N-03 fix (2026-08-29) — was keyed 'timeoutSec', writing a field the
    // compiler never reads (it reads spec.timeout); dashboard showed the new
    // deadline, published flow waited forever. Now keyed/written 'timeout'.
    { id: 'timeout',    label: 'Deadline',          semantic: true,
      why: 'Changes when the flow gives up waiting and takes its escape route.' },
    { id: 'retry',     label: 'Retry policy',       semantic: false,
      why: 'How many times a failed step is attempted again before the flow treats it as failed.' },
    { id: 'runBy',     label: 'Run by',             semantic: true,
      why: 'Whether this step waits for a person or is left to a helper.' },
    { id: 'requireConf', label: 'Wait for confirmation', semantic: true,
      why: 'Whether the next step may start before this one is confirmed on-chain.' },
    { id: 'phaseId',   label: 'Phase',              semantic: false,
      why: 'Grouping only. Changes nothing about how the flow runs.' },
    { id: 'tags',      label: 'Tags',               semantic: false,
      why: 'Labels for your own navigation.' },
  ];

  /* The preview token.
   *
   * Deliberately NOT the SDK's sha256: _flowCanonHashSync returns '' when the
   * BSV SDK has not loaded, which would make every token equal to every other
   * token and silently disable the guard exactly when a page is in a degraded
   * state. This is a UI consistency check, not a security primitive — nobody
   * is attacking it, it exists so a preview and an apply cannot drift — so a
   * dependency-free digest is both sufficient and more honest. */
  function _bulkToken(ids, patch) {
    const src = 'BULK/1\n' + JSON.stringify([[...(ids || [])].slice().sort(), patch || {}]);
    let h = 0x811c9dc5;
    for (let i = 0; i < src.length; i++) {
      h ^= src.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return 'bulk_' + h.toString(16).padStart(8, '0') + '_' + src.length;
  }

  /** B6 — the table itself: one row per step, with the fields above. */
  function _bulkModel(brd, opts = {}) {
    let preview = opts.preview;
    if (!preview && brd) { try { const r = getNode(brd, brd.rootId); preview = r ? _previewCompile(r, brd) : null; } catch { preview = null; } }
    const byNode = new Map();
    for (const r of (preview?.rows || [])) {
      const nid = r.flow?.nodeId || r.node?.id;
      if (nid && !byNode.has(nid)) byNode.set(nid, r);
    }
    const rows = [];
    for (const n of (brd?.nodes || [])) {
      if (n.id === brd.rootId) continue;
      const spec = _sheetSpec(n);
      if (!spec) continue;
      const r = byNode.get(n.id) || null;
      rows.push({
        nodeId: n.id,
        title: n.title || n.id,
        kind: _normSpec(spec).kind || '',
        phaseId: n.phaseId || null,
        actor: spec.actor?.addr || (spec.actor?.kind === 'me' ? 'me' : ''),
        timeout: _effectiveStepTimeout(spec),
        retry: spec.retry ?? null,
        runBy: _runByOf(spec),
        requireConf: !!spec.requireConf,
        wireType: r?.type || null,
        tags: Array.isArray(n.tags) ? n.tags.slice() : [],
        moneySats: r ? (Array.isArray(r.flow?.paymentOutputs)
          ? r.flow.paymentOutputs.reduce((s, o) => s + (Number(o.sats) || 0), 0)
          : Number(r.flow?.escrowSats) || 0) : 0,
        error: !!r?.error,
      });
    }
    return { rows, fields: BULK_FIELDS.map(f => ({ ...f })) };
  }

  /**
   * B6 — what this change WOULD do. Returns the affected rows, the semantic
   * consequences in plain words, and a token _bulkApply demands back.
   */
  function _bulkPreview(brd, nodeIds, patch) {
    const ids = [...new Set(nodeIds || [])];
    const model = _bulkModel(brd);
    const affected = model.rows.filter(r => ids.includes(r.nodeId));
    const changes = [];
    const consequences = [];
    for (const key of Object.keys(patch || {})) {
      const def = BULK_FIELDS.find(f => f.id === key);
      if (!def) continue;
      const changed = affected.filter(r => String(r[key] ?? '') !== String(patch[key] ?? ''));
      if (!changed.length) continue;
      changes.push({ field: key, label: def.label, semantic: def.semantic, count: changed.length, steps: changed.map(c => c.title) });
      if (def.semantic) consequences.push({ field: key, text: def.why, count: changed.length });
      if (key === 'actor') {
        const money = changed.filter(c => c.moneySats > 0);
        if (money.length) {
          consequences.push({
            field: 'actor',
            text: `${money.length} of these move money (${_satFmt(money.reduce((s, c) => s + c.moneySats, 0))} in total). Changing who does them changes whose wallet it comes out of.`,
            count: money.length, severe: true,
          });
        }
      }
      // Plan 2026-09-17 5.3 (infra/lib/wf-step-fields.mjs) — the runner waits
      // for a confirmation only after a record (tx) step. Saying "wait for
      // confirmation" on a payment or an approval would be a setting that
      // does nothing; the preview says so instead of letting it look applied.
      if (key === 'requireConf' && patch[key] === true) {
        const inert = changed.filter(c => c.wireType && c.wireType !== 'tx');
        if (inert.length) consequences.push({ field: 'requireConf', count: inert.length, severe: false,
          text: `${inert.length} of these ${inert.length === 1 ? 'is not a record step' : 'are not record steps'} (${[...new Set(inert.map(c => c.wireType))].join(', ')}). Only a record step makes the next one wait for its confirmation — for these the setting is saved and has no effect.` });
      }
      if (key === 'requireConf' && patch[key] === false) {
        consequences.push({
          field: 'requireConf',
          text: 'Later steps will be allowed to start before these are confirmed. If one of them is rejected by the network, the steps after it will already have run.',
          count: changed.length, severe: true,
        });
      }
      if (key === 'timeout' && Number(patch[key]) === 0) {
        consequences.push({ field: 'timeout', text: 'These steps will wait forever. Nothing will move them on but a person.', count: changed.length, severe: true });
      }
    }
    const semantic = changes.some(c => c.semantic);
    return {
      ids, affected: affected.length, changes, consequences, semantic,
      // The patch travels WITH its preview. Apply reads it from here rather
      // than rebuilding it from the form, so what was shown and what is
      // written cannot drift apart between the two clicks.
      patch: { ...(patch || {}) },
      // The token is derived from exactly what was previewed, so a caller
      // cannot preview one change and apply a different one.
      token: _bulkToken(ids, patch),
    };
  }

  /**
   * B6 — apply. Refuses without the token from the matching preview, which is
   * what makes "no semantic change without a preview" structural rather than a
   * convention the next call site may forget.
   */
  function _bulkApply(brd, nodeIds, patch, token) {
    const pv = _bulkPreview(brd, nodeIds, patch);
    // Two separate refusals, and both matter. A semantic change with no token
    // was never previewed. A token that does not match was minted for a
    // DIFFERENT change — someone previewed one thing and is applying another,
    // which is the more dangerous of the two and must not be waved through
    // just because this particular patch happens to look harmless.
    if (token !== undefined && token !== null && token !== pv.token) {
      return { ok: false, reason: 'This is not the change that was previewed. Preview it again before applying it.', preview: pv };
    }
    if (pv.semantic && token !== pv.token) {
      return { ok: false, reason: 'This change touches how the flow behaves. It has to be previewed and confirmed first.', preview: pv };
    }
    // Plan 2026-09-17 1.6 (F11) — all or nothing. The editor used to report
    // ok:true after `try { saveBoards } catch {}` whatever happened: a failed
    // write left half the steps changed in memory and none on disk, and the
    // table said it had worked. Snapshot first; any throw in the loop or a
    // write that did not land restores every touched node and says so.
    const snapshot = [];
    for (const nodeId of pv.ids) {
      const node = getNode(brd, nodeId);
      if (node) snapshot.push({ node, actionSpec: node.actionSpec, phaseId: node.phaseId, tags: Array.isArray(node.tags) ? node.tags.slice() : node.tags });
    }
    const prevUpdatedAt = brd.updatedAt;
    const rollback = () => {
      for (const s of snapshot) {
        s.node.actionSpec = s.actionSpec;
        if (s.phaseId === undefined) delete s.node.phaseId; else s.node.phaseId = s.phaseId;
        if (s.tags === undefined) delete s.node.tags; else s.node.tags = s.tags;
      }
      brd.updatedAt = prevUpdatedAt;
    };
    let n = 0;
    try {
    for (const nodeId of pv.ids) {
      const node = getNode(brd, nodeId);
      if (!node) continue;
      const spec = _sheetSpec(node);
      if (!spec) continue;
      let touched = false;
      for (const [key, value] of Object.entries(patch || {})) {
        switch (key) {
          case 'actor':
            spec.actor = value === 'me' ? { kind: 'me' } : { kind: 'addr', addr: String(value || '') };
            touched = true; break;
          case 'timeout':
            // N-03 fix — write what the compiler reads. Plan 2026-09-17 5.2:
            // the legacy names are migrated away at load, and a delegated step
            // keeps its limit on the actor, exactly as _effectiveStepTimeout reads it.
            if (spec.actor?.kind && spec.actor.kind !== 'me') spec.actor.timeout = Math.max(0, Number(value) || 0);
            else spec.timeout = Math.max(0, Number(value) || 0);
            touched = true; break;
          case 'retry':      spec.retry = value; touched = true; break;
          case 'requireConf': spec.requireConf = !!value; touched = true; break;
          case 'runBy':      _applyRunBy(spec, value); touched = true; break;
          case 'phaseId':    node.phaseId = value || null; touched = true; break;
          case 'tags':       node.tags = Array.isArray(value) ? value.slice() : []; touched = true; break;
          default: break;
        }
      }
      if (touched) { _sheetWriteSpec(node, spec); n++; }
    }
    if (n) {
      brd.updatedAt = Date.now();
      if (saveBoards(S.boards) === false) throw new Error('the flow could not be saved on this device');
    }
    } catch (e) {
      rollback();
      try { saveBoards(S.boards); } catch {}
      return { ok: false, changed: 0, rolledBack: true, reason: `Nothing was changed: ${String(e?.message || e)}.`, preview: pv };
    }
    if (n) _fx('bulk_edit_applied', { count: n, field: pv.changes[0]?.field || 'mixed' });
    return { ok: true, changed: n, preview: pv };
  }


  /* ── B8: change impact ─────────────────────────────────────────────────────
   * The diff answers "what is different". This answers "what does that break",
   * which is a different question and the one an author actually has.
   */
  function _changeImpact(brd, opts = {}) {
    const before = opts.before || null;
    const after = opts.after || _flowDefinition(brd);
    const lineage = _lineageModel(brd, { preview: opts.preview });
    const out = {
      brokenBindings: [], typeMismatches: [], newPaymentPaths: [],
      capabilityGaps: [], scenariosToRerun: [], pinned: [],
      // Plan 2026-09-17 1.7 (F10) — the semantic diff already SAW a payment
      // growing 1000×, a new payee or a new authority; it showed up in the
      // Diff tab while this report said "safe". Those changes are now part of
      // the impact, and any one of them makes the change not safe.
      moneyChanges: [],
    };

    // A binding that reads a value nothing produces is broken. This is the
    // single most common consequence of deleting or reordering a step.
    for (const k of lineage.keys) {
      if (!k.consumers.length) continue;
      if (!k.producers.length) {
        out.brokenBindings.push({ key: k.key, consumers: k.consumers.map(c => c.step), why: k.problem });
      } else if (k.consumers.some(c => c.idx < k.producers[0].idx)) {
        out.brokenBindings.push({ key: k.key, consumers: k.consumers.filter(c => c.idx < k.producers[0].idx).map(c => c.step),
          why: 'used before the step that creates it' });
      }
      const declared = brd?.ctxSchema?.[k.key]?.type;
      if (declared && k.type && declared !== k.type) {
        out.typeMismatches.push({ key: k.key, declared, actual: k.type });
      }
    }

    // A payment path that did not exist before is the change class that turns
    // an edit into a loss.
    if (before) {
      const wasPaying = new Set(before.steps.filter(s => s.recipients.length || s.escrowSats).map(s => s.nodeId || s.name));
      for (const s of after.steps) {
        const key = s.nodeId || s.name;
        if ((s.recipients.length || s.escrowSats) && !wasPaying.has(key)) {
          out.newPaymentPaths.push({ step: s.name, sats: s.amounts.reduce((x, y) => x + y, 0) + s.escrowSats,
            to: s.recipients.map(x => _shortAddr(x)).join(', ') });
        }
      }
    }

    // Capability: what the flow now needs versus what the chosen helper has.
    const cap = opts.cap || null;
    if (cap) {
      for (const s of after.steps) {
        const need = STEP_CAPABILITY[s.type];
        if (need === 'payments' && !cap.payments?.enabled) out.capabilityGaps.push({ step: s.name, need: 'paying' });
        if (need === 'script' && !cap.script) out.capabilityGaps.push({ step: s.name, need: 'running scripts' });
        if (need === 'contractCalls' && s.contract && !(cap.contractCalls?.enabled)) out.capabilityGaps.push({ step: s.name, need: 'calling contracts' });
      }
    }

    // Which rehearsals this invalidates.
    const diff = before ? _semanticDiff(before, after) : null;
    if (diff) {
      for (const c of diff.changes) {
        if (c.category === 'money' || c.category === 'actors' || c.category === 'authority') {
          out.moneyChanges.push({ category: c.category, text: c.text, severity: c.severity || null, step: c.step || null });
        }
      }
      const cats = new Set(diff.changes.map(c => c.category));
      if (cats.has('money') || cats.has('actors')) out.scenariosToRerun.push('happy path');
      if (cats.has('finality') || cats.has('steps')) out.scenariosToRerun.push('timeout');
      if (cats.has('contracts') || cats.has('authority')) out.scenariosToRerun.push('failure');
    }

    // What is NOT affected, which is the reassuring half and just as important:
    // a published run executes the definition it was published with.
    for (const w of (brd?._headlessWfs || [])) {
      if (!w?.wfId) continue;
      out.pinned.push({ wfId: w.wfId, why: 'This run keeps executing the definition it was published with. Editing here does not change it.' });
    }
    out.safe = !out.brokenBindings.length && !out.typeMismatches.length && !out.newPaymentPaths.length
      && !out.capabilityGaps.length && !out.moneyChanges.length;
    return out;
  }

  // One change-management entry point for a published flow. The existing
  // impact/diff/scenario surfaces remain available independently, but this
  // coordinator makes the safe order discoverable and keeps publish as the
  // final explicit step.
  async function _showChangeManager(brd) {
    if (!brd) return;
    const rootNode = getNode(brd, brd.rootId);
    const previous = (brd._headlessWfs || []).filter(w => w?.rootNodeId === rootNode?.id).slice(-1)[0];
    if (!rootNode || !previous?.wfId) { _toast('Publish this flow once before preparing a change.', 'ℹ️'); return; }
    const before = previous.definition || (_wfRuns[previous.wfId]?.def ? _defFromPublished(_wfRuns[previous.wfId].def) : null);
    if (!before) { _toast('The previous definition is not available yet — refresh the flow and try again.', '⚠️'); return; }
    const preview = _previewCompile(rootNode, brd);
    const after = _flowDefinition(brd, { preview });
    const diff = _semanticDiff(before, after, { activeRuns: (brd._headlessWfs || []).map(w => w.wfId).filter(Boolean) });
    const impact = _changeImpact(brd, { before, after, preview });
    const modal = _mmModal('mm-change-modal', 760);
    const list = (xs, empty) => xs?.length
      ? `<ul style="margin:4px 0 0 18px;padding:0">${xs.map(x => `<li>${esc(x.text || x.why || x.key || x.step || x.wfId || '')}</li>`).join('')}</ul>`
      : `<div style="font-size:10px;color:#3fb950">${esc(empty)}</div>`;
    modal.innerHTML = _mmPanel(`
      <button id="mm-change-close" aria-label="Close" style="position:absolute;top:12px;right:14px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
      <div style="font-size:15px;font-weight:700;color:#58a6ff;margin-bottom:3px">Prepare a change</div>
      <div style="font-size:11px;color:var(--c-text3,#8b949e);line-height:1.5;margin-bottom:12px">This flow was published as <code>${esc(previous.wfId)}</code>. Check what a new version would affect before publishing it. Runs already started keep their old definition.</div>
      <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px;margin-bottom:12px">
        ${[['impact','1 Impact'],['diff','2 Diff'],['scenarios','3 Scenarios'],['publish','4 Publish']].map(([id,l],i) => `<button class="mm-change-stage" data-stage="${id}" style="padding:6px 4px;border:1px solid ${i === 0 ? 'var(--c-accent,#58a6ff)' : 'var(--c-border,#30363d)'};border-radius:6px;background:${i === 0 ? 'rgba(88,166,255,.08)' : 'transparent'};color:var(--c-text2,#c9d1d9);font-size:10px;cursor:pointer">${l}</button>`).join('')}
      </div>
      <div class="mm-change-pane" data-pane="impact">
        <div style="font-size:12px;font-weight:700;color:var(--c-text);margin-bottom:5px">What this edit can affect</div>
        <div style="font-size:10px;color:var(--c-text3);line-height:1.5">${impact.safe ? 'No broken bindings, money or authority changes, new payment paths or capability gaps were found.' : 'Resolve these findings before you publish the next version.'}</div>
        ${list(impact.moneyChanges, 'No changes to money, participants or authority.')}${list(impact.brokenBindings, 'No broken value bindings.')}${list(impact.typeMismatches, 'No value type mismatches.')}${list(impact.newPaymentPaths, 'No new payment paths.')}${list(impact.capabilityGaps, 'No known runner capability gaps.')}
        <div style="margin-top:9px;font-size:10px;color:var(--c-text3)">Unaffected: ${impact.pinned?.length || 0} published definition(s); already-running runs stay pinned to their original version.</div>
      </div>
      <div class="mm-change-pane" data-pane="diff" hidden><div style="font-size:12px;font-weight:700;color:var(--c-text);margin-bottom:5px">What changed</div>${_diffHtml(diff) || '<div style="font-size:10px;color:#3fb950">No semantic changes found yet. Geometry-only edits do not create a new risk.</div>'}</div>
      <div class="mm-change-pane" data-pane="scenarios" hidden><div style="font-size:12px;font-weight:700;color:var(--c-text);margin-bottom:5px">Check the paths that can lose money</div><div style="font-size:10px;color:var(--c-text3);line-height:1.5">Run the eight no-broadcast scenarios before you publish. This catches timeout, rejection, missing runner and malformed-input paths.</div><button id="mm-change-open-scenarios" style="margin-top:9px;padding:6px 12px;background:none;border:1px solid var(--c-accent);color:var(--c-accent);border-radius:6px;cursor:pointer;font-size:11px">Open scenario checks</button></div>
      <div class="mm-change-pane" data-pane="publish" hidden><div style="font-size:12px;font-weight:700;color:var(--c-text);margin-bottom:5px">Publish the new version</div><div style="font-size:10px;color:var(--c-text3);line-height:1.5">Review &amp; Prepare will show the final safety checks, money, actors and the version link before anything is queued.</div><button id="mm-change-open-publish" style="margin-top:9px;padding:6px 12px;background:#238636;border:none;color:#fff;border-radius:6px;cursor:pointer;font-size:11px">Open Review &amp; Prepare</button></div>`, 760);
    const show = stage => {
      modal.querySelectorAll('.mm-change-stage').forEach(b => { const on = b.dataset.stage === stage; b.style.borderColor = on ? 'var(--c-accent,#58a6ff)' : 'var(--c-border,#30363d)'; b.style.background = on ? 'rgba(88,166,255,.08)' : 'transparent'; });
      modal.querySelectorAll('.mm-change-pane').forEach(p => { p.hidden = p.dataset.pane !== stage; });
    };
    modal.querySelector('#mm-change-close').onclick = () => modal.remove();
    // P2-19 (flows-combined-review-2026-08-28) — diff_reviewed was declared
    // in mindmap.js's FX_EVENTS registry but had no call site anywhere: the
    // diff pane's HTML is built eagerly above (part of the same modal.innerHTML
    // as every other stage), so the moment a person actually LOOKS at it is
    // when they switch to the "2 Diff" stage button, not when the modal opens
    // on "1 Impact" by default. Same "fire every time the surface is shown"
    // convention scenario_matrix_run/lineage_opened/debugger_opened already
    // use just below/above — no dedupe, one _fx call per open of this pane.
    modal.querySelectorAll('.mm-change-stage').forEach(b => b.onclick = () => {
      show(b.dataset.stage);
      if (b.dataset.stage === 'diff') _fx('diff_reviewed', { count: diff.changes.length, warnings: diff.counts.critical + diff.counts.warn });
    });
    modal.querySelector('#mm-change-open-scenarios').onclick = () => { modal.remove(); _showScenarioMatrix(rootNode, brd); };
    modal.querySelector('#mm-change-open-publish').onclick = () => { modal.remove(); _showCompileDialog(rootNode, brd, { defaultTarget: 'headless' }); };
    modal.onclick = e => { if (e.target === modal) modal.remove(); };
  }

  /* ── B5: the scenario matrix ───────────────────────────────────────────────
   * One rehearsal proves one path. The paths that lose money are the other
   * ones — the timeout nobody tried, the rejection nobody tried, the helper
   * that was not there.
   *
   * This walks the compiled steps once per scenario with a deterministic
   * oracle instead of a person, so the whole matrix runs without a single
   * question and without a single broadcast. Same purity rule as the sandbox:
   * it produces a REPORT, never a draft.
   */
  const SCENARIOS = [
    { id: 'happy',     label: 'Everything goes right',        answers: { gate: true,  decision: 'first', fail: false } },
    { id: 'rejection', label: 'Someone says no',              answers: { gate: false, decision: 'last',  fail: false } },
    { id: 'timeout',   label: 'Someone never answers',        answers: { gate: false, decision: 'first', fail: false, timeout: true } },
    { id: 'quorum',    label: 'Only some of the group sign',  answers: { gate: false, decision: 'first', fail: false, partial: true } },
    { id: 'payfail',   label: 'A payment or contract fails',  answers: { gate: true,  decision: 'first', fail: 'money' } },
    { id: 'dispute',   label: 'It goes to dispute or refund', answers: { gate: false, decision: 'last',  fail: false, dispute: true } },
    { id: 'norunner',  label: 'No helper is available',       answers: { gate: true,  decision: 'first', fail: 'runner' } },
    { id: 'badinput',  label: 'A value arrives missing or malformed', answers: { gate: true, decision: 'first', fail: false, badInput: true } },
  ];

  /** One deterministic walk. Pure; returns where it ended and what it touched. */
  function _runScenario(rows, brd, scenario) {
    const a = scenario.answers;
    const visited = new Set();
    const log = [];
    let i = 0, hops = 0, spent = 0, terminal = 'completed', stoppedAt = null;
    while (i < rows.length) {
      if (++hops > 400) { terminal = 'loop'; break; }
      visited.add(i);
      const r = rows[i];
      const f = r.flow || {};
      const name = _stepName(r, i);
      if (r.error) { terminal = 'blocked'; stoppedAt = name; log.push(`${name}: does not compile`); break; }
      const outs = Array.isArray(f.paymentOutputs) ? f.paymentOutputs : [];
      const sats = outs.reduce((s, o) => s + (Number(o.sats) || 0), 0) || Number(f.escrowSats) || 0;
      const isMoney = MONEY_STEPS.has(r.type) || sats > 0;
      const isHuman = STEP_CAPABILITY[r.type] === '' || !!f.humanGate
        || (r.type === 'wait' && HUMAN_WAIT_KINDS.has(String(f.waitKind || '')));

      if (a.fail === 'money' && isMoney) {
        terminal = 'failed'; stoppedAt = name; log.push(`${name}: the payment failed`);
        if (f.onError != null && f.onError !== '') {
          const t = _flowResolveTarget(rows, f.onError);
          if (t != null) { log.push(`${name}: → the failure route`); terminal = 'handled-failure'; i = t; continue; }
        }
        break;
      }
      if (a.fail === 'runner' && !isHuman && STEP_CAPABILITY[r.type]) {
        terminal = 'stalled'; stoppedAt = name; log.push(`${name}: nothing available to run it — the flow waits`);
        break;
      }
      if (a.badInput && (f.extract || []).length === 0 && /\{\{ctx\./.test(JSON.stringify([f.record, f.paymentOutputs]) || '')) {
        terminal = 'bad-input'; stoppedAt = name; log.push(`${name}: needs a value nothing supplied`);
        break;
      }
      if (isHuman || r.type === 'wait') {
        if (a.gate) { log.push(`${name}: answered`); i++; continue; }
        if (f.onTimeout != null && f.onTimeout !== '') {
          const t = _flowResolveTarget(rows, f.onTimeout);
          if (t != null) { log.push(`${name}: nobody answered → the deadline route`); terminal = 'timed-out-handled'; i = t; continue; }
        }
        terminal = a.timeout ? 'timed-out' : 'waiting';
        stoppedAt = name;
        log.push(`${name}: nobody answered, and there is no deadline route — the flow stops here`);
        break;
      }
      if (r.type === 'decision' || r.type === 'branch' || r.type === 'switch') {
        const targets = [
          ...(f.cases || []).map(c => c.goto),
          ...(f.switchCases ? Object.values(f.switchCases).map(c => c?.goto) : []),
          f.elseGoto, f.switchDefault?.goto,
        ].filter(x => x != null && x !== '');
        const pick = a.decision === 'last' ? targets[targets.length - 1] : targets[0];
        const t = pick != null ? _flowResolveTarget(rows, pick) : null;
        if (t == null) { log.push(`${name}: falls through`); i++; continue; }
        log.push(`${name}: takes the ${a.decision === 'last' ? 'other' : 'first'} route`);
        i = t; continue;
      }
      if (isMoney) spent += sats;
      i++;
    }
    if (i >= rows.length && terminal === 'completed') log.push('reached the end');
    return { visited: [...visited], log, terminal, stoppedAt, spent };
  }

  /**
   * B5 — the matrix. Which paths are covered, where each one ends, what it
   * costs, and — the number that matters — which branches nothing reached.
   */
  function _scenarioMatrix(rootNode, brd, opts = {}) {
    let preview = opts.preview;
    if (!preview) { try { preview = _previewCompile(rootNode, brd); } catch { preview = null; } }
    const rows = (preview?.rows || []);
    if (!rows.length) return { ok: false, reason: 'There are no finished steps to test yet.', results: [], coverage: null };
    const results = SCENARIOS.map(sc => ({ id: sc.id, label: sc.label, ..._runScenario(rows, brd, sc) }));
    const covered = new Set();
    for (const r of results) for (const i of r.visited) covered.add(i);
    const uncovered = [];
    for (let i = 0; i < rows.length; i++) {
      if (covered.has(i) || rows[i].synthetic) continue;
      uncovered.push({ idx: i, step: _stepName(rows[i], i), type: rows[i].type });
    }
    // The publish warning §B5's acceptance asks for: an irreversible step that
    // no scenario ever reached is a step nobody has thought about.
    const untestedIrreversible = uncovered.filter(u => MONEY_STEPS.has(u.type));
    const spends = results.map(r => r.spent);
    _fx('scenario_matrix_run', { count: results.length, steps: rows.length });
    return {
      ok: true,
      results,
      coverage: {
        steps: rows.length,
        covered: covered.size,
        percent: Math.round((covered.size / rows.length) * 100),
        uncovered,
        untestedIrreversible,
      },
      cost: { min: Math.min(...spends), max: Math.max(...spends) },
      terminals: [...new Set(results.map(r => r.terminal))],
    };
  }


  /* ── The Этап 5 surfaces ───────────────────────────────────────────────────
   * Four modals, one entry point each in the tools menu, plus the diff, which
   * is not a modal you go looking for: it appears in Review & Prepare when a
   * flow that has already been published is about to be published again.
   * That is the moment the diff exists for. */

  /** B4 — the lineage explorer. */
  function _showLineage(brd, focusKey) {
    const model = _lineageModel(brd, { authorized: false });
    _fx('lineage_opened', { count: model.keys.length });
    const modal = _mmModal('mm-lineage-modal', 720);
    const paint = (sel) => {
      const cur = model.byKey[sel] || model.keys[0] || null;
      modal.innerHTML = _mmPanel(`
        <button id="mm-lin-close" aria-label="Close" style="position:absolute;top:12px;right:14px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
        <div style="font-size:15px;font-weight:700;color:#58a6ff;margin-bottom:3px">Where values come from</div>
        <div style="font-size:11px;color:var(--c-text3,#8b949e);margin-bottom:12px;line-height:1.5">
          Every value this flow works out as it runs: which step creates it, what it is used for, and what would break if it changed.
          ${model.problems.length ? `<b style="color:#f0883e">${model.problems.length} need attention.</b>` : ''}
        </div>
        ${!model.keys.length ? '<div style="font-size:11px;color:var(--c-text3,#8b949e)">This flow does not pass any values between its steps yet.</div>' : `
        <div style="display:grid;grid-template-columns:190px 1fr;gap:12px">
          <div style="border-right:1px solid var(--c-border,#30363d);padding-right:10px;max-height:56vh;overflow-y:auto" role="listbox" aria-label="Values">
            ${model.keys.map(k => `
              <button class="mm-lin-key" data-key="${esc(k.key)}" role="option" aria-selected="${cur && cur.key === k.key}"
                style="display:block;width:100%;text-align:left;font-size:11px;padding:5px 7px;margin-bottom:3px;border-radius:6px;cursor:pointer;
                  background:${cur && cur.key === k.key ? 'var(--c-bg2,#161b22)' : 'transparent'};
                  border:1px solid ${cur && cur.key === k.key ? 'var(--c-accent,#58a6ff)' : 'transparent'};color:var(--c-text,#e6edf3)">
                ${k.problem ? '<span aria-hidden="true">⚠️</span> ' : ''}${esc(k.key)}
                <span style="display:block;font-size:9px;color:var(--c-text3,#8b949e)">${k.producers.length} source(s) · ${k.consumers.length} use(s)</span>
              </button>`).join('')}
          </div>
          <div style="max-height:56vh;overflow-y:auto">
            ${cur ? `
              <div style="font-size:13px;font-weight:700;color:var(--c-text,#e6edf3)">${esc(cur.key)}</div>
              ${cur.type ? `<div style="font-size:10px;color:var(--c-text3,#8b949e)">expected to be: ${esc(cur.type)}</div>` : ''}
              ${cur.problem ? `<div style="font-size:11px;color:#f0883e;margin-top:6px;line-height:1.5">⚠️ ${esc(cur.problem)}</div>` : ''}
              <div style="font-size:10px;font-weight:700;color:var(--c-text3,#8b949e);margin:10px 0 3px;text-transform:uppercase;letter-spacing:.04em">Created by</div>
              ${cur.producers.length ? cur.producers.map(p => `
                <button class="mm-lin-go" data-node="${esc(p.nodeId)}" style="display:block;width:100%;text-align:left;font-size:11px;padding:4px 7px;margin-bottom:2px;border-radius:6px;cursor:pointer;background:none;border:1px solid var(--c-border,#30363d);color:var(--c-text2,#c9d1d9)">
                  #${p.idx + 1} ${esc(p.step)} <span style="color:var(--c-text3,#8b949e)">— ${esc(p.how)}</span></button>`).join('')
                : '<div style="font-size:11px;color:#f0883e">Nothing in this flow creates it.</div>'}
              ${cur.transforms.length ? `
                <div style="font-size:10px;font-weight:700;color:var(--c-text3,#8b949e);margin:10px 0 3px;text-transform:uppercase;letter-spacing:.04em">Worked out as</div>
                ${cur.transforms.map(x => `<div style="font-size:10px;color:var(--c-text2,#c9d1d9);font-family:monospace;padding:2px 0">${esc(x.expr)}</div>`).join('')}` : ''}
              <div style="font-size:10px;font-weight:700;color:var(--c-text3,#8b949e);margin:10px 0 3px;text-transform:uppercase;letter-spacing:.04em">Used by</div>
              ${cur.consumers.length ? cur.consumers.map(c => `
                <button class="mm-lin-go" data-node="${esc(c.nodeId)}" style="display:block;width:100%;text-align:left;font-size:11px;padding:4px 7px;margin-bottom:2px;border-radius:6px;cursor:pointer;background:none;border:1px solid var(--c-border,#30363d);color:var(--c-text2,#c9d1d9)">
                  #${c.idx + 1} ${esc(c.step)} <span style="color:${c.usedFor === 'money' ? '#f7931a' : 'var(--c-text3,#8b949e)'}">— ${c.usedFor === 'money' ? 'decides a payment' : c.usedFor === 'decision' ? 'decides a route' : 'goes into a record'}</span></button>`).join('')
                : '<div style="font-size:11px;color:var(--c-text3,#8b949e)">Nothing reads it yet.</div>'}
              <div style="font-size:10px;color:var(--c-text3,#8b949e);margin-top:12px;line-height:1.5">
                ${cur.private
                  ? '🔒 This flow encrypts its run values, so the actual content is not shown here — only who creates and reads it.'
                  : 'The content of this value becomes public when the steps that use it are recorded.'}
              </div>
              <button class="mm-lin-focus" data-key="${esc(cur.key)}" style="margin-top:10px;padding:5px 12px;font-size:11px;background:none;border:1px solid var(--c-accent,#58a6ff);color:var(--c-accent,#58a6ff);border-radius:6px;cursor:pointer">Show this value's path on the canvas</button>
            ` : ''}
          </div>
        </div>`}`, 720);
      modal.querySelector('#mm-lin-close').onclick = () => modal.remove();
      modal.querySelectorAll('.mm-lin-key').forEach(b => b.addEventListener('click', () => paint(b.dataset.key)));
      modal.querySelectorAll('.mm-lin-go').forEach(b => b.addEventListener('click', () => {
        const nid = b.dataset.node;
        if (!nid || !getNode(brd, nid)) return;
        modal.remove();
        S.selId = nid; S._rightCollapsed = false; renderAll(); _focusNode(nid);
      }));
      modal.querySelector('.mm-lin-focus')?.addEventListener('click', (ev) => {
        const key = ev.target.dataset.key;
        modal.remove();
        _setFocus(() => { S._focusFilter = { id: 'datakey', value: key }; });
      });
    };
    paint(focusKey);
    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
  }

  /** B6 — the table editor. */
  function _showBulkEditor(brd) {
    const model = _bulkModel(brd);
    const selected = new Set();
    const modal = _mmModal('mm-bulk-modal', 860);
    const paint = (previewResult) => {
      modal.innerHTML = _mmPanel(`
        <button id="mm-blk-close" aria-label="Close" style="position:absolute;top:12px;right:14px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
        <div style="font-size:15px;font-weight:700;color:#58a6ff;margin-bottom:3px">Edit many steps at once</div>
        <div style="font-size:11px;color:var(--c-text3,#8b949e);margin-bottom:11px">Tick the steps, choose what to change, and you get a summary of what it does before anything is written.</div>
        <div style="max-height:38vh;overflow-y:auto;border:1px solid var(--c-border,#30363d);border-radius:8px;margin-bottom:10px">
          <table style="width:100%;border-collapse:collapse;font-size:11px">
            <thead><tr style="background:rgba(255,255,255,.04);color:var(--c-text3,#8b949e);position:sticky;top:0">
              <th style="padding:5px 8px;text-align:left"><input type="checkbox" id="mm-blk-all" aria-label="Select every step"></th>
              <th style="padding:5px 8px;text-align:left">Step</th>
              <th style="padding:5px 8px;text-align:left">Kind</th>
              <th style="padding:5px 8px;text-align:left">Who</th>
              <th style="padding:5px 8px;text-align:right">Deadline</th>
              <th style="padding:5px 8px;text-align:right">Moves</th>
            </tr></thead>
            <tbody>
              ${model.rows.map(r => `
                <tr style="border-top:1px solid var(--c-border,#21262d)">
                  <td style="padding:4px 8px"><input type="checkbox" class="mm-blk-row" data-node="${esc(r.nodeId)}" ${selected.has(r.nodeId) ? 'checked' : ''} aria-label="Select ${esc(r.title)}"></td>
                  <td style="padding:4px 8px;color:var(--c-text,#e6edf3)">${r.error ? '<span title="does not compile" aria-label="unfinished">⚠️</span> ' : ''}${esc(r.title)}</td>
                  <td style="padding:4px 8px;color:var(--c-text3,#8b949e)">${esc(r.kind)}</td>
                  <td style="padding:4px 8px;color:var(--c-text3,#8b949e)">${esc(r.actor === 'me' ? 'you' : (_shortAddr(r.actor) || '—'))}</td>
                  <td style="padding:4px 8px;text-align:right;color:var(--c-text3,#8b949e)">${r.timeout ? Math.round(r.timeout / 86400) + 'd' : '—'}</td>
                  <td style="padding:4px 8px;text-align:right;color:${r.moneySats ? '#f7931a' : 'var(--c-text3,#8b949e)'}">${r.moneySats ? esc(_satFmt(r.moneySats)) : '—'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-bottom:10px">
          <label style="font-size:10px;color:var(--c-text3,#8b949e)">Change<br>
            <select id="mm-blk-field" style="margin-top:2px;font-size:11px;padding:4px 7px;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px">
              ${model.fields.map(f => `<option value="${esc(f.id)}" title="${esc(f.why)}">${esc(f.label)}</option>`).join('')}
            </select></label>
          <label style="font-size:10px;color:var(--c-text3,#8b949e)">to<br>
            <input id="mm-blk-value" style="margin-top:2px;font-size:11px;padding:4px 7px;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px" aria-label="New value"></label>
          <button id="mm-blk-preview" style="padding:6px 14px;font-size:12px;background:none;border:1px solid var(--c-accent,#58a6ff);color:var(--c-accent,#58a6ff);border-radius:6px;cursor:pointer">See what this does</button>
        </div>
        ${previewResult ? `
          <div id="mm-blk-consequences" style="border:1px solid ${previewResult.semantic ? '#f0883e' : 'var(--c-border,#30363d)'};border-radius:8px;padding:10px;background:var(--c-bg2,#161b22);margin-bottom:10px">
            <div style="font-size:11px;font-weight:700;color:var(--c-text,#e6edf3);margin-bottom:5px">${previewResult.changes.reduce((n, c) => n + c.count, 0)} step(s) would change</div>
            ${previewResult.changes.map(c => `<div style="font-size:10px;color:var(--c-text2,#c9d1d9)">${esc(c.label)} on ${c.count} step(s)</div>`).join('')}
            ${previewResult.consequences.map(c => `<div style="font-size:10px;color:${c.severe ? '#f85149' : '#f0883e'};margin-top:5px;line-height:1.5">${c.severe ? '⛔' : '⚠️'} ${esc(c.text)}</div>`).join('')}
            ${previewResult.changes.length ? `<button id="mm-blk-apply" style="margin-top:9px;padding:6px 16px;font-size:12px;background:#238636;border:none;color:#fff;border-radius:6px;cursor:pointer">Yes, change ${previewResult.changes.reduce((n, c) => n + c.count, 0)} step(s)</button>` : ''}
          </div>` : ''}`, 860);
      modal.querySelector('#mm-blk-close').onclick = () => modal.remove();
      modal.querySelector('#mm-blk-all').addEventListener('change', (ev) => {
        selected.clear();
        if (ev.target.checked) for (const r of model.rows) selected.add(r.nodeId);
        paint(null);
      });
      modal.querySelectorAll('.mm-blk-row').forEach(cb => cb.addEventListener('change', () => {
        if (cb.checked) selected.add(cb.dataset.node); else selected.delete(cb.dataset.node);
      }));
      modal.querySelector('#mm-blk-preview').onclick = () => {
        const field = modal.querySelector('#mm-blk-field').value;
        const raw = modal.querySelector('#mm-blk-value').value;
        const value = field === 'timeout' ? Math.round(Number(raw) * 86400)
          : field === 'requireConf' ? /^(1|true|yes|on)$/i.test(raw.trim())
          : field === 'tags' ? raw.split(/[,\s]+/).filter(Boolean)
          : raw;
        if (!selected.size) { _toast('Tick the steps you want to change first.', 'ℹ️'); return; }
        paint(_bulkPreview(brd, [...selected], { [field]: value }));
      };
      modal.querySelector('#mm-blk-apply')?.addEventListener('click', () => {
        const res = _bulkApply(brd, previewResult.ids, previewResult.patch, previewResult.token);
        modal.remove();
        renderAll();
        _toast(res.ok ? `Changed ${res.changed} step(s).` : res.reason, res.ok ? '✅' : '⚠️');
      });
    };
    paint(null);
    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
  }

  /** B5 — the scenario matrix, as a report. */
  function _showScenarioMatrix(rootNode, brd) {
    const m = _scenarioMatrix(rootNode, brd);
    const modal = _mmModal('mm-matrix-modal', 760);
    if (!m.ok) {
      modal.innerHTML = _mmPanel(`<button id="mm-mx-close" aria-label="Close" style="position:absolute;top:12px;right:14px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
        <div style="font-size:14px;font-weight:700;color:#f0883e;margin-bottom:6px">Nothing to test yet</div>
        <div style="font-size:11px;color:var(--c-text2,#c9d1d9)">${esc(m.reason)}</div>`, 760);
      modal.querySelector('#mm-mx-close').onclick = () => modal.remove();
      return;
    }
    const TERM = {
      completed: ['✅', 'reaches the end'], blocked: ['⛔', 'stops — a step is unfinished'],
      failed: ['❌', 'stops on a failure'], 'handled-failure': ['↩️', 'takes the failure route'],
      stalled: ['⏸', 'waits — nothing can run it'], waiting: ['⏳', 'waits for a person'],
      'timed-out': ['⏱', 'runs out of time with nowhere to go'], 'timed-out-handled': ['⏱→', 'takes the deadline route'],
      'bad-input': ['🚫', 'needs a value nobody supplied'], loop: ['🔁', 'loops forever'],
    };
    modal.innerHTML = _mmPanel(`
      <button id="mm-mx-close" aria-label="Close" style="position:absolute;top:12px;right:14px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
      <div style="font-size:15px;font-weight:700;color:#58a6ff;margin-bottom:3px">What happens when things go wrong</div>
      <div style="font-size:11px;color:var(--c-text3,#8b949e);margin-bottom:11px;line-height:1.5">Eight ways a real run can go, each walked to the end. Nothing is sent — this is arithmetic over the steps you drew.</div>
      <table style="width:100%;border-collapse:collapse;font-size:11px;margin-bottom:11px">
        <thead><tr style="background:rgba(255,255,255,.04);color:var(--c-text3,#8b949e)">
          <th style="padding:5px 8px;text-align:left">If…</th><th style="padding:5px 8px;text-align:left">then the flow…</th>
          <th style="padding:5px 8px;text-align:left">stops at</th><th style="padding:5px 8px;text-align:right">money moved</th>
        </tr></thead>
        <tbody>${m.results.map(r => {
          const [ico, word] = TERM[r.terminal] || ['•', r.terminal];
          return `<tr style="border-top:1px solid var(--c-border,#21262d)">
            <td style="padding:4px 8px;color:var(--c-text,#e6edf3)">${esc(r.label)}</td>
            <td style="padding:4px 8px;color:var(--c-text2,#c9d1d9)"><span aria-hidden="true">${ico}</span> ${esc(word)}</td>
            <td style="padding:4px 8px;color:var(--c-text3,#8b949e)">${esc(r.stoppedAt || '—')}</td>
            <td style="padding:4px 8px;text-align:right;color:${r.spent ? '#f7931a' : 'var(--c-text3,#8b949e)'}">${r.spent ? esc(_satFmt(r.spent)) : '—'}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
      <div style="border:1px solid ${m.coverage.untestedIrreversible.length ? '#f85149' : 'var(--c-border,#30363d)'};border-radius:8px;padding:10px;background:var(--c-bg2,#161b22)">
        <div style="font-size:11px;font-weight:700;color:var(--c-text,#e6edf3)">${esc(m.coverage.covered)} of ${esc(m.coverage.steps)} steps were reached (${esc(m.coverage.percent)}%)</div>
        ${m.coverage.uncovered.length ? `<div style="font-size:10px;color:var(--c-text3,#8b949e);margin-top:4px;line-height:1.5">Never reached: ${esc(m.coverage.uncovered.map(u => u.step).join(', '))}</div>` : ''}
        ${m.coverage.untestedIrreversible.length ? `
          <div style="font-size:11px;color:#f85149;margin-top:7px;line-height:1.5">
            ⛔ ${m.coverage.untestedIrreversible.length} step(s) that move money were never reached by any of these:
            <b>${esc(m.coverage.untestedIrreversible.map(u => u.step).join(', '))}</b>.
            A payment nothing has tested is a payment nobody has thought about.
          </div>` : '<div style="font-size:10px;color:#3fb950;margin-top:6px">Every step that moves money was reached by at least one of these.</div>'}
      </div>`, 760);
    modal.querySelector('#mm-mx-close').onclick = () => modal.remove();
    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
  }

  /* ══════════════════════════════════════════════════════════════════════════
     OPERATIONAL MASTERY
     Этап 6 of docs/plans/flows-beginner-and-complex-ux-improvement-plan-
     2026-08-21.md — tracks B9, B10, and the cross-surface evidence trail.

     Debugging a run in this product used to mean four surfaces: the canvas
     overlay for where it is, Runs for what happened, the ledger for what it
     cost, and Proof for whether any of it is true. Each is correct; none of
     them answers "why is it sitting there".

     The §11.3 blocker this block must not violate: the debugger may never
     present an unverified runner claim as proof. A runner saying "I paid" and
     a confirmed transaction on the chain are different kinds of thing, and the
     timeline labels them as such, every time, including when the runner is
     almost certainly telling the truth.
     ══════════════════════════════════════════════════════════════════════════ */

  /* B9 — the causal chain, as the plan writes it:
   *   event → verdict → state transition → ctx delta → chosen edge
   *   → payment/contract intent → broadcast → confirmations → finality
   *
   * `evidence` is the field that keeps the promise above:
   *   'chain'   a transaction that exists and is confirmed
   *   'pending' a transaction that exists and is not yet confirmed
   *   'claim'   the runner said so, and nothing independent corroborates it
   *   'local'   this browser's own record of what it did
   *   'none'    inference from the definition, not an observation
   */
  const EVIDENCE = {
    // Plan 2026-09-17 Этап 3 — "confirmed" is the indexer's word (or WOC's,
    // for a txid the indexer has not seen) and the row always names which;
    // "verified independently" is a separate badge that only an SPV check sets.
    chain:   { ico: '⛓', label: 'confirmed',           trust: 'In a block, deep enough for this step — checkable by anyone, without trusting us or the helper. "Verify independently" checks it from this browser.' },
    pending: { ico: '⏳', label: 'sent, not yet confirmed', trust: 'It has been broadcast. Until it confirms it can still be dropped.' },
    claim:   { ico: '💬', label: 'the helper says so',    trust: 'Nothing independent confirms this yet. It is a claim, not evidence.' },
    local:   { ico: '📄', label: 'recorded by this device', trust: 'Your own browser wrote this down. It is not evidence to anyone else.' },
    none:    { ico: '·',  label: 'read from the flow',    trust: 'Worked out from the steps you drew, not observed.' },
  };


  /** Evidence as the debugger rows carry it: class, confirmations, the source
   *  that says so, and the separate SPV verdict. */
  const SOURCE_NAME = { indexer: 'the indexer', woc: 'WhatsOnChain' };
  function _evidenceFields(evd) {
    return {
      evidence: evd.class,
      confirmations: evd.conf,
      minConf: evd.minConf,
      evidenceSource: evd.source,
      verified: evd.verified,
      evidenceLabel: evd.class === 'chain'
        ? `confirmed by ${SOURCE_NAME[evd.source] || evd.source} (${evd.conf} of ${evd.minConf} conf)`
        : evd.class === 'pending' && evd.source
          ? `sent, not confirmed yet (${SOURCE_NAME[evd.source] || evd.source}: ${evd.conf} of ${evd.minConf} conf)`
          : EVIDENCE[evd.class].label,
      evidenceMeans: EVIDENCE[evd.class].trust,
    };
  }

  /** Money a published step moves: its payment outputs plus any escrow. A sats
   *  value that is still a {{ctx.*}} template counts as decided-at-run-time,
   *  never as 0 and never as a number someone parsed out of a template. */
  function _stepMoney(st) {
    if (!st) return { sats: 0, atRunTime: false };
    let sats = 0, atRunTime = false;
    for (const o of (Array.isArray(st.paymentOutputs) ? st.paymentOutputs : [])) {
      const v = o?.sats;
      if (typeof v === 'string' && /\{\{/.test(v)) { atRunTime = true; continue; }
      sats += Number(v) || 0;
    }
    const esc = st.escrowSpec?.priceSats ?? st.escrowSats;
    if (typeof esc === 'string' && /\{\{/.test(esc)) atRunTime = true;
    else sats += Number(esc) || 0;
    return { sats, atRunTime };
  }

  /**
   * B9 — the timeline for one run.
   *
   * @returns { ok, wfId, runId, events[], current, diagnosis, money }
   */
  function _runDebugModel(wfId, brd, opts = {}) {
    const w = (opts.runs || _wfRuns)[wfId];
    if (!w) return { ok: false, reason: 'Nothing is known about this run yet.', events: [], current: null, diagnosis: null };
    const defSteps = w.def?.steps || [];
    const stepMap = opts.runId && w.runsById?.[opts.runId] ? w.runsById[opts.runId].steps : (w.steps || {});
    const nameOf = (idx) => defSteps.find(s => Number(s.idx) === Number(idx))?.label
      || defSteps[idx]?.label || ('step ' + (Number(idx) + 1));
    const nodeOf = (idx) => defSteps.find(s => Number(s.idx) === Number(idx))?.nodeId || defSteps[idx]?.nodeId || null;

    const events = [];
    const stepCount = defSteps.length || Number(w.stepsCount) || 0;
    // Plan 2026-09-17 Этап 4 (F8) — when this browser holds the run's records
    // (live pushes, the chain scan, the indexer's detail events), the timeline
    // is the reduced LOG: every attempt of a retried step, every pass of a
    // loop, every foreach iteration — not the last status per stepIdx.
    const wantRun = opts.runId || w.runId || '';
    const logSrc = (opts.runId && w.runsById?.[opts.runId]?.log) || w.log || null;
    let reduction = null;
    let entries;
    if (Array.isArray(logSrc) && logSrc.length) {
      const parsed = logSrc.map((l, i) => parseRunRecord(l.record, { recTxid: l.recTxid, ts: l.at, seq: i + 1 }))
        .filter(e => e && (!wantRun || !e.runId || e.runId === wantRun));
      reduction = reduceRun(parsed, { steps: defSteps }, { classifyStatus: _classifyStatus, stepMoney: _stepMoney, evidence: (txid, d) => _evidenceOf(txid, _minConfFor(d)) });
      entries = [];
      for (const st of Object.values(reduction.steps)) {
        let attempt = 0;
        for (const h of st.history) {
          if (h.status === 'started') attempt++;
          entries.push({ idx: st.idx, status: h.status, txid: h.txid, ts: h.ts, attempt: Math.max(1, attempt), attempts: st.attempts });
        }
      }
      for (const r of reduction.runEvents) if (r.kind === 'status') entries.push({ idx: Math.max(stepCount, 0), status: r.status, txid: '', ts: r.ts, atStep: r.atStep });
      entries.sort((a, b) => (a.ts || 0) - (b.ts || 0) || a.idx - b.idx);
    } else {
      entries = Object.entries(stepMap)
        .map(([k, v]) => ({ idx: Number(k), ...v }))
        .sort((a, b) => (a.ts || 0) - (b.ts || 0) || a.idx - b.idx);
    }

    // Plan 2026-09-17 1.4 (F6) — the runner reports run-level transitions
    // (done after the last step, a kill, a pause) on the SAME stepIdx field,
    // with stepIdx = steps.length for the terminal done. Rendered as a step,
    // that was a phantom "step N+1: done" row. They are events of the run.
    const RUN_LABEL = { done: 'The run finished', killed: 'The run was stopped', failed: 'The run failed', paused: 'The run was paused' };
    for (const e of entries) {
      const st = String(e.status || '');
      // Plan 2026-09-17 2.4 — every status goes through the one table.
      const cls = _classifyStatus(st);
      const runScope = stepCount > 0 && e.idx >= stepCount;
      if (runScope) {
        events.push({
          idx: e.idx, scope: 'run', step: RUN_LABEL[st] || ('The run: ' + (st || 'unknown')), nodeId: null,
          at: e.ts || 0, status: st, known: cls.known, atStep: e.atStep ?? null,
          phase: cls.phase,
          ..._evidenceFields(_evidenceOf(e.txid, 1, { reported: true })),
          verdict: RUN_LABEL[st] ? RUN_LABEL[st].toLowerCase() : 'the run reported ' + st,
          transition: `run → ${st || 'unknown'}`, txid: e.txid || null,
        });
        continue;
      }
      const done = cls.phase === 'completed';
      const failed = cls.phase === 'failed' || cls.phase === 'stopped';
      const waiting = cls.phase === 'waiting' || cls.phase === 'paused' || cls.phase === 'pending' || cls.phase === 'queued';
      // Evidence class. A txid we have seen confirmed is chain; a txid with no
      // confirmation is pending; a "done" with NO txid at all is a claim, and
      // saying otherwise is the thing §11.3 forbids.
      const defStep = defSteps.find(x => Number(x.idx) === Number(e.idx)) || defSteps[e.idx] || null;
      const evd = _evidenceOf(e.txid, _minConfFor(defStep), { reported: done || failed, local: !!e.local });
      // Plan 2026-09-17 1.5 (F7) — `local` is a property of the EVENT (this
      // browser wrote it down), not of the flow. `w.local` only says this
      // browser published the definition; every step after that is reported
      // by a runner, and on the author's own device it is still a claim.
      // Plan 2026-09-17 1.5 / Этап 3 — `local` is a property of the EVENT, and
      // a marker (`script_…`) is not a transaction: evidenceFor decides both.
      events.push({
        idx: e.idx,
        scope: 'step',
        ...(e.attempts > 1 ? { attempt: e.attempt, attempts: e.attempts } : {}),
        step: nameOf(e.idx),
        nodeId: nodeOf(e.idx),
        at: e.ts || 0,
        status: st,
        phase: cls.phase,
        known: cls.known,
        // The causal chain, in the plan's own order.
        verdict: failed ? (cls.phase === 'stopped' ? 'the run was stopped here' : 'the step reported a failure')
          : done ? 'the step reported success'
          : cls.phase === 'paused' ? 'the run is paused here, waiting on its owner'
          : waiting ? 'the step is waiting on somebody'
          : !cls.known ? `the helper reported "${st}", which this app does not recognise`
          : 'the step is in progress',
        transition: `${nameOf(e.idx)}${e.attempts > 1 ? ` (attempt ${e.attempt} of ${e.attempts})` : ''} → ${st || 'unknown'}`,
        txid: e.txid || null,
        ..._evidenceFields(evd),
      });
    }

    // Where it is now, and why. A run-level event decides terminality, but the
    // "current" row a person acts on is always a step.
    const last = events[events.length - 1] || null;
    const terminal = reduction ? reduction.terminal : (!!last && _classifyStatus(last.status).terminal);
    const lastStep = [...events].reverse().find(x => x.scope !== 'run') || null;
    const current = last && !terminal ? (last.scope === 'run' ? lastStep : last) : null;

    // The six questions B9 says a stuck run must answer.
    let diagnosis = null;
    if (last && (last.phase === 'failed' || last.phase === 'stopped' || last.phase === 'waiting' || last.phase === 'paused' || (!terminal && last.phase !== 'completed'))) {
      const isFail = last.phase === 'failed' || last.phase === 'stopped';
      // P1-8 (flows-combined-review-2026-08-28) — the assignee lookup that used
      // to live here moved to _whoCanResolveStep (ctx), shared with the run
      // card and kill-confirm in mindmap.js so all three name the same person.
      diagnosis = {
        whatHappened: last.phase === 'stopped'
          ? `The run was stopped at "${last.step}". Nothing after it will run.`
          : isFail
          ? `"${last.step}" reported a failure and the run stopped there.`
          : last.phase === 'paused'
          ? `The run is paused at "${last.step}". It waits for its owner to resume it.`
          : `"${last.step}" is waiting. Nothing after it can start until it finishes.`,
        whyCurrent: `Every step before it finished; this is the first one that has not.`,
        missingEvidence: isFail
          ? 'A successful result for this step. Whatever it tried did not work.'
          : (last.evidence === 'none' || last.evidence === 'claim'
              ? 'The thing this step is waiting for has not been recorded anywhere yet.'
              : 'Confirmation that what was sent actually landed.'),
        whoCanResolve: _whoCanResolveStep(w, last.idx),
        // Retry safety is the question people get wrong under pressure. A step
        // that already broadcast something is NOT safe to retry blindly.
        retrySafe: !last.txid,
        retryWhy: last.txid
          ? 'This step already sent a transaction. Running it again could send a second one — check what landed before retrying.'
          : 'Nothing was sent by this step, so running it again cannot duplicate a payment.',
      };
    }

    // What money is committed, and on what evidence. The amounts come from the
    // PUBLISHED definition (paymentOutputs / escrow) — the seed carries them
    // since plan 2026-09-17 1.1. A templated amount ({{ctx.x}}) is not a zero:
    // it is decided when the step runs, and says so.
    let reserved = 0, moved = 0, unconfirmed = 0;
    const atRunTime = [];
    for (const ev of (reduction ? [] : events)) {
      if (ev.scope === 'run') continue;
      const st = defSteps.find(s => Number(s.idx) === ev.idx);
      const money = _stepMoney(st);
      if (money.atRunTime) atRunTime.push({ idx: ev.idx, step: ev.step, note: 'decided when the step runs' });
      const sats = money.sats;
      if (!sats) continue;
      if (ev.phase === 'completed') { moved += sats; if (ev.evidence !== 'chain') unconfirmed += sats; }
      else reserved += sats;
    }

    return {
      ok: true,
      wfId,
      runId: opts.runId || w.runId || null,
      events,
      current,
      terminal: !!terminal,
      diagnosis,
      // With the log, money is the reducer's: each step counted once however
      // many attempts it took, confirmed by the same evidence as the rows.
      money: reduction
        ? { reserved: Math.max(0, reduction.money.planned - reduction.money.sent), moved: reduction.money.sent,
            unconfirmed: Math.max(0, reduction.money.sent - reduction.money.confirmed),
            atRunTime: reduction.money.atRunTime.map(idx => ({ idx, step: nameOf(idx), note: 'decided when the step runs' })) }
        : { reserved, moved, unconfirmed, atRunTime },
      // The honest headline: how much of this timeline is actually evidence.
      evidenceSummary: {
        chain: events.filter(e => e.evidence === 'chain').length,
        pending: events.filter(e => e.evidence === 'pending').length,
        claim: events.filter(e => e.evidence === 'claim').length,
        local: events.filter(e => e.evidence === 'local').length,
      },
    };
  }

  /* Cross-surface evidence navigation — one place that turns "this event" into
   * "where can I see this for myself". Returns null when there is nothing to
   * point at, rather than a link that goes nowhere. */
  function _evidenceLink(ev) {
    if (!ev) return null;
    if (ev.txid && /^[0-9a-f]{64}$/i.test(ev.txid)) return { kind: 'tx', txid: ev.txid, href: '/e/' + ev.txid,
      label: ev.evidence === 'chain' ? 'See the confirmed transaction' : 'See the transaction (not yet confirmed)' };
    if (ev.nodeId) return { kind: 'step', nodeId: ev.nodeId, href: null, label: 'Open the step this is about' };
    return null;
  }


  /** B9 — the debugger, on screen. One timeline, one diagnosis, one honest
   *  label per row about what kind of thing each line actually is. */
  function _showRunDebugger(wfId, brd, runId) {
    const m = _runDebugModel(wfId, brd, { runId });
    // Plan 2026-09-17 1.2 (F4) — the debugger on a FINISHED run is the
    // evidence timeline, i.e. a proof surface; on a run still going it is a
    // status view and is not counted as opening a proof.
    try { if (brd && m.ok && m.terminal && _classifyStatus(_wfRuns[wfId]?.lastStatus).phase === 'completed') _markProofOpened(brd); } catch {}
    _fx('debugger_opened', { steps: m.events?.length || 0 });
    const modal = _mmModal('mm-debug-modal', 780);
    if (!m.ok) {
      modal.innerHTML = _mmPanel(`<button id="mm-dbg-close" aria-label="Close" style="position:absolute;top:12px;right:14px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
        <div style="font-size:14px;font-weight:700;color:#f0883e;margin-bottom:6px">Nothing to show yet</div>
        <div style="font-size:11px;color:var(--c-text2,#c9d1d9)">${esc(m.reason)}</div>`, 780);
      modal.querySelector('#mm-dbg-close').onclick = () => modal.remove();
      return;
    }
    const d = m.diagnosis;
    modal.innerHTML = _mmPanel(`
      <button id="mm-dbg-close" aria-label="Close" style="position:absolute;top:12px;right:14px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
      <div style="font-size:15px;font-weight:700;color:#58a6ff;margin-bottom:2px">What happened, in order</div>
      <div style="font-size:11px;color:var(--c-text3,#8b949e);margin-bottom:11px">
        ${esc(m.evidenceSummary.chain)} confirmed ·
        ${esc(m.evidenceSummary.pending)} sent but unconfirmed ·
        <span style="${m.evidenceSummary.claim ? 'color:#f0883e;font-weight:600' : ''}">${esc(m.evidenceSummary.claim)} the helper only claims</span>
      </div>
      ${d ? `
        <div id="mm-dbg-diagnosis" style="border:1px solid #f0883e;border-radius:9px;padding:11px;background:rgba(240,136,62,.06);margin-bottom:12px">
          <div style="font-size:12px;font-weight:700;color:var(--c-text,#e6edf3);margin-bottom:6px">Why it is sitting there</div>
          ${[['What happened', d.whatHappened], ['Why this step', d.whyCurrent],
             ['What is missing', d.missingEvidence], ['Who can move it', d.whoCanResolve]].map(([k, v]) => `
            <div style="font-size:11px;color:var(--c-text2,#c9d1d9);line-height:1.5;margin-bottom:3px"><b style="color:var(--c-text3,#8b949e)">${k}:</b> ${esc(v)}</div>`).join('')}
          <div id="mm-dbg-retry" style="font-size:11px;color:${d.retrySafe ? '#3fb950' : '#f85149'};line-height:1.5;margin-top:6px">
            <b>${d.retrySafe ? '✅ Safe to try again' : '⛔ Not safe to blindly retry'}:</b> ${esc(d.retryWhy)}
          </div>
          <div style="font-size:11px;color:var(--c-text2,#c9d1d9);margin-top:6px">
            <b style="color:var(--c-text3,#8b949e)">Money:</b>
            ${m.money.moved ? _satFmt(m.money.moved) + ' already moved' : 'nothing moved yet'}${m.money.unconfirmed ? ` (${_satFmt(m.money.unconfirmed)} of it not confirmed)` : ''}${m.money.reserved ? ` · ${_satFmt(m.money.reserved)} still committed further down` : ''}.
          </div>
        </div>` : `<div style="font-size:11px;color:#3fb950;margin-bottom:11px">This run is finished — nothing is waiting.</div>`}
      ${m.events.some(e => /^[0-9a-f]{64}$/i.test(String(e.txid || ''))) ? `<div style="margin-bottom:8px"><button id="mm-dbg-verify" class="mm-tb" title="Check the transactions with SPV (merkle proof + block headers) from this browser. Confirmation by the indexer does not need this; this is the independent check.">🔎 Verify independently</button> <span id="mm-dbg-verify-out" style="font-size:10px;color:var(--c-text3,#8b949e)"></span></div>` : ''}
      <ol class="mm-dbg-timeline" style="list-style:none;margin:0;padding:0">
        ${m.events.map(e => {
          const ev = EVIDENCE[e.evidence];
          return `<li class="mm-dbg-ev" data-node="${esc(e.nodeId || '')}"${e.txid ? ` data-txid="${esc(e.txid)}"` : ''}
            style="display:flex;gap:9px;padding:7px 0;border-top:1px solid var(--c-border,#21262d)">
            <span aria-hidden="true" style="flex:none;width:16px;text-align:center">${ev.ico}</span>
            <span style="flex:1;min-width:0">
              <span style="display:block;font-size:11px;font-weight:600;color:var(--c-text,#e6edf3)">${esc(e.step)}</span>
              <span style="display:block;font-size:10px;color:var(--c-text2,#c9d1d9);line-height:1.45">${esc(e.verdict)} — ${esc(e.transition)}</span>
              <span style="display:block;font-size:9px;color:${e.evidence === 'claim' ? '#f0883e' : 'var(--c-text3,#8b949e)'};line-height:1.45">
                ${esc(e.evidenceLabel || ev.label)} — ${esc(ev.trust)}${e.verified === 'ok' ? ' <b style="color:#3fb950">· ✔ verified independently (SPV)</b>' : e.verified === 'fail' ? ' <b style="color:#8b949e">· could not verify here</b>' : ''}</span>
            </span>
            ${e.txid ? `<a class="mm-dbg-tx" href="/e/${esc(e.txid)}" target="_blank" rel="noopener"
                style="flex:none;font-size:10px;color:var(--c-accent,#58a6ff);text-decoration:none;align-self:center">see it →</a>` : ''}
          </li>`;
        }).join('')}
      </ol>`, 780);
    modal.querySelector('#mm-dbg-close').onclick = () => modal.remove();
    // Plan 2026-09-17 3.2 — SPV only on an explicit click; the result is cached
    // per txid as `verified` and never changes the confirmation class.
    modal.querySelector('#mm-dbg-verify')?.addEventListener('click', async (clk) => {
      clk.stopPropagation();
      const out = modal.querySelector('#mm-dbg-verify-out');
      const spv = S.bc?.spv;
      if (!spv?.verifyTx) { if (out) out.textContent = 'SPV is not available in this session.'; return; }
      const txids = [...new Set(m.events.map(e => String(e.txid || '')).filter(t => /^[0-9a-f]{64}$/i.test(t)))].slice(0, 10);
      if (out) out.textContent = `checking ${txids.length}…`;
      for (const t of txids) {
        let r = null; try { r = await spv.verifyTx(t); } catch {}
        _txVerified[t] = (r === true || r?.ok) ? 'ok' : 'fail';
      }
      _showRunDebugger(wfId, brd, runId);
    });
    if (!m.terminal || m.evidenceSummary.pending) _refreshEvidence(wfId).then(ch => { if (ch && document.getElementById('mm-debug-modal')) _showRunDebugger(wfId, brd, runId); }).catch(() => {});
    modal.querySelectorAll('.mm-dbg-ev').forEach(li => li.addEventListener('click', (ev) => {
      if (ev.target.closest('.mm-dbg-tx')) return;      // the link is its own action
      const nid = li.dataset.node;
      if (!nid || !brd || !getNode(brd, nid)) return;
      modal.remove();
      S.selId = nid; S._rightCollapsed = false; S.boardMode = 'run';
      renderAll(); _focusNode(nid);
    }));
    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
  }

  /** B10 — the exception lens, on screen. */
  function _showExceptionLens(brd) {
    const m = _exceptionPaths(brd);
    const modal = _mmModal('mm-exc-modal', 720);
    modal.innerHTML = _mmPanel(`
      <button id="mm-exc-close" aria-label="Close" style="position:absolute;top:12px;right:14px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
      <div style="font-size:15px;font-weight:700;color:#58a6ff;margin-bottom:2px">Every route that is not the good one</div>
      <div style="font-size:11px;color:var(--c-text3,#8b949e);margin-bottom:12px;line-height:1.5">What this flow does when somebody does not answer, something fails, or a person has to step in — without opening every card.</div>
      ${EXCEPTION_KINDS.map(k => {
        const list = m.byKind[k.id] || [];
        if (!list.length) return '';
        return `<div style="margin-bottom:9px">
          <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:${k.color}">${k.ico} ${esc(k.label)} <span style="opacity:.7">(${list.length})</span></div>
          ${list.map(p => `<button class="mm-exc-go" data-node="${esc(p.nodeId || '')}"
            style="display:block;width:100%;text-align:left;font-size:11px;padding:4px 7px;margin-top:3px;border-radius:6px;cursor:pointer;
              background:none;border:1px solid ${p.broken ? '#f85149' : 'var(--c-border,#30363d)'};color:var(--c-text2,#c9d1d9)">
            ${p.broken ? '<span aria-hidden="true">⛔</span> ' : ''}${esc(p.text)}</button>`).join('')}
        </div>`;
      }).join('')}
      ${m.unhandled.length ? `
        <div style="border:1px solid #f85149;border-radius:9px;padding:10px;background:rgba(248,81,73,.06);margin-top:10px">
          <div style="font-size:11px;font-weight:700;color:#f85149;margin-bottom:5px">${m.unhandled.length} route${m.unhandled.length === 1 ? '' : 's'} nothing handles</div>
          ${m.unhandled.map(u => `<button class="mm-exc-go" data-node="${esc(u.nodeId || '')}"
            style="display:block;width:100%;text-align:left;font-size:10px;line-height:1.5;padding:3px 6px;margin-top:2px;border-radius:6px;cursor:pointer;background:none;border:none;color:var(--c-text2,#c9d1d9)">
            ${esc(u.text)}</button>`).join('')}
        </div>`
        : '<div style="font-size:11px;color:#3fb950;margin-top:10px">Every step that can fail or run out of time has somewhere to go.</div>'}
      <div style="margin-top:12px;text-align:right">
        <button id="mm-exc-highlight" style="padding:6px 14px;font-size:11px;background:none;border:1px solid var(--c-accent,#58a6ff);color:var(--c-accent,#58a6ff);border-radius:6px;cursor:pointer">Show these on the canvas</button>
      </div>`, 720);
    modal.querySelector('#mm-exc-close').onclick = () => modal.remove();
    modal.querySelector('#mm-exc-highlight').onclick = () => {
      modal.remove();
      // The button says "on the canvas", so it has to put you there. Turning
      // the lens on while the tree or the Flow Map is showing left it silently
      // doing nothing visible — a control that lies about where it acts.
      if (S.viewMode !== 'canvas') { S.viewMode = 'canvas'; _saveView(); renderCenter(); }
      _setFocus(() => { S._exceptionLens = true; });
    };
    modal.querySelectorAll('.mm-exc-go').forEach(b => b.addEventListener('click', () => {
      const nid = b.dataset.node;
      if (!nid || !getNode(brd, nid)) return;
      modal.remove();
      S.selId = nid; S._rightCollapsed = false; renderAll(); _focusNode(nid);
    }));
    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
  }

  /* ── Pro-mode admin panel (moved from mindmap.js, plan 2026-09-17 7.1) ──────
   * Byte-identical; everything it borrows arrives through ctx. */
  function _showAdminPanel() {
    const addr = _myAddr();
    const myBoards = S.boards.filter(b => !b.ownerAddr || b.ownerAddr === addr);
    const allBoards = S.boards;
    const hasWif = _hasWif();
    const s = `font-size:11px;color:var(--c-text3);margin-top:3px`;

    let modal = document.getElementById('mm-admin-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'mm-admin-modal';
      modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center';
      document.body.appendChild(modal);
    }

    modal.innerHTML = `
      <div style="background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:16px;width:540px;max-width:95vw;max-height:85vh;overflow-y:auto;position:relative">
        <button id="mm-adm-close" style="position:absolute;top:10px;right:12px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
        <div style="font-weight:700;font-size:14px;margin-bottom:14px;color:#a78bfa">⚙ Flows Admin</div>

        <div style="font-weight:600;font-size:12px;color:var(--c-accent,#58a6ff);margin-bottom:8px">📋 My Boards (${allBoards.length})</div>
        ${allBoards.map(brd => {
          const isMine = !brd.ownerAddr || brd.ownerAddr === addr;
          const ac = brd.accessList || [];
          return `<div style="background:rgba(255,255,255,.04);border:1px solid var(--c-border,#30363d);border-radius:7px;padding:10px;margin-bottom:8px">
            <div style="font-weight:600;font-size:12px;color:var(--c-text,#e6edf3)">${esc(brd.title)} <span style="font-size:10px;color:var(--c-text3,#8b949e)">${isMine?'(mine)':'(shared)'}</span></div>
            <div style="${s}">ID: <code style="color:#60a5fa">${esc(brd.id)}</code> · Nodes: ${brd.nodes.length} · Links: ${(brd.links||[]).length}</div>
            ${brd.ownerAddr?`<div style="${s}">Owner: <code style="color:#60a5fa">${esc(brd.ownerAddr.slice(0,20))}…</code></div>`:''}
            ${ac.length ? `<div style="${s};margin-top:6px;font-weight:600;color:var(--c-text2,#c9d1d9)">Access List (${ac.length}):</div>
              ${ac.map(g=>`<div style="${s};display:flex;gap:6px;align-items:center">
                <code style="color:#60a5fa">${esc((g.addr||'').slice(0,16))}…</code>
                <span style="background:rgba(88,166,255,.1);color:#58a6ff;padding:1px 6px;border-radius:4px;font-size:10px">${esc(g.mode||'READ')}</span>
                ${g.expiresAt?`<span>exp ${new Date(g.expiresAt*1000).toLocaleDateString()}</span>`:''}
                ${isMine&&hasWif?`<button data-revoke="${esc(brd.id)}|${esc(g.addr)}" style="font-size:10px;padding:1px 6px;background:rgba(248,81,73,.1);border:1px solid rgba(248,81,73,.3);color:#f85149;border-radius:4px;cursor:pointer">Revoke</button>`:''}
              </div>`).join('')}` : ''}
            ${isMine&&hasWif?`<div style="display:flex;gap:6px;margin-top:8px;align-items:center">
              <input data-grant-addr="${esc(brd.id)}" placeholder="BSV address…" style="flex:1;padding:4px 8px;font-size:11px;background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:5px">
              <select data-grant-mode="${esc(brd.id)}" style="padding:4px;font-size:11px;background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:5px">
                <option value="read">READ</option><option value="write">WRITE</option>
              </select>
              <input data-grant-days="${esc(brd.id)}" type="number" min="1" max="365" value="30" style="width:52px;padding:4px;font-size:11px;background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:5px">
              <span style="font-size:10px;color:var(--c-text3,#8b949e)">days</span>
              <button data-grant-submit="${esc(brd.id)}" style="padding:4px 8px;font-size:11px;background:rgba(88,166,255,.1);border:1px solid rgba(88,166,255,.3);color:#58a6ff;border-radius:5px;cursor:pointer">Grant</button>
            </div>`:''}
          </div>`;
        }).join('')}

        <div style="font-weight:600;font-size:12px;color:var(--c-accent,#58a6ff);margin:12px 0 8px">⛓ Chain Sync</div>
        <div style="background:rgba(255,255,255,.04);border:1px solid var(--c-border,#30363d);border-radius:7px;padding:10px">
          <div style="${s}">Public: <code style="color:#60a5fa">#MINDMAP anchor</code> (XPUB two-level sha256)</div>
          <div style="${s}">Private: WIF-derived per board · <code style="color:#60a5fa">:pf_&lt;pfId&gt;:mindmap:&lt;boardId&gt;</code></div>
          <div style="${s}">Sync: ${hasWif?'✅ WIF connected':'⚠️ WIF not connected (private sync unavailable)'}</div>
          <div style="${s};margin-top:6px;color:#f59e0b">ℹ Live collaboration trust model: incoming BOARD_EDITs are sender-authenticated (signed WS auth + txid), but the relay does NOT verify EK_GRANT write access — a peer editing your PUBLIC board is applied on trust. Private (encrypted) boards are unaffected. On-chain MM_EDIT history is the audit trail.</div>
          <div style="display:flex;gap:8px;margin-top:8px">
            <button id="mm-adm-sync" style="padding:4px 10px;font-size:11px;background:rgba(88,166,255,.1);border:1px solid rgba(88,166,255,.3);color:#58a6ff;border-radius:5px;cursor:pointer">⟳ Refresh from Chain</button>
            <button id="mm-adm-clear-cache" style="padding:4px 10px;font-size:11px;background:rgba(248,81,73,.07);border:1px solid rgba(248,81,73,.2);color:#f85149;border-radius:5px;cursor:pointer">⚠ Clear Local Cache</button>
          </div>
        </div>
      </div>`;

    modal.querySelector('#mm-adm-close').onclick = () => modal.remove();

    modal.querySelector('#mm-adm-sync')?.addEventListener('click', async (e) => {
      e.target.textContent = '⟳ Syncing…'; e.target.disabled = true;
      try {
        if (S.bc?.mindmap?.refreshFromChain) await S.bc.mindmap.refreshFromChain();
        S.boards = loadBoards();
        saveBoards(S.boards); renderAll();
        e.target.textContent = '✅ Done';
      } catch(err) { e.target.textContent = '⟳ Refresh from Chain'; }
      setTimeout(() => { if(e.target) { e.target.textContent='⟳ Refresh from Chain'; e.target.disabled=false; }}, 2000);
    });

    modal.querySelector('#mm-adm-clear-cache')?.addEventListener('click', async () => {
      if (!(await confirmAsync('Delete all local boards from localStorage? This cannot be undone.'))) return;
      localStorage.removeItem('bc_v3_mindmap_boards_v1');
      localStorage.removeItem('bc_v3_mindmap_active_board_v1');
      modal.remove(); location.reload();
    });

    // Grant submit
    modal.querySelectorAll('[data-grant-submit]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const brdId = btn.dataset.grantSubmit;
        const granteeAddr = modal.querySelector(`[data-grant-addr="${brdId}"]`)?.value?.trim();
        const mode = modal.querySelector(`[data-grant-mode="${brdId}"]`)?.value || 'read';
        const days = parseInt(modal.querySelector(`[data-grant-days="${brdId}"]`)?.value || '30');
        if (!granteeAddr) { notify('Enter BSV address'); return; }
        const expiresAt = Math.floor(Date.now()/1000) + days*86400;
        const scope = `mindmap:${brdId}`;
        const id = `mm_grant_${Date.now()}`;
        await S.bc.outbox.addDraft({
          label: `Grant ${mode.toUpperCase()} to ${granteeAddr.slice(0,16)}… (${scope})`,
          type: 'op_return',
          source: 'mindmap:admin',
          record: `EK_GRANT|${id}|${scope}|${granteeAddr}|${expiresAt}|${mode}`,
          anchors: [_grantAnchor(brdId)].filter(Boolean),
        });
        // Update local access list
        const brd = S.boards.find(b => b.id === brdId);
        if (brd) {
          brd.accessList = brd.accessList || [];
          brd.accessList.push({ addr: granteeAddr, mode, expiresAt, grantTxid: null });
          saveBoards(S.boards);
        }
        modal.remove(); _showAdminPanel();
      });
    });

    // Revoke
    modal.querySelectorAll('[data-revoke]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const [brdId, granteeAddr] = btn.dataset.revoke.split('|');
        const scope = `mindmap:${brdId}`;
        const id = `mm_revoke_${Date.now()}`;
        await S.bc.outbox.addDraft({
          label: `Revoke access: ${granteeAddr.slice(0,16)}… (${scope})`,
          type: 'op_return',
          source: 'mindmap:admin',
          record: `EK_REVOKE|${id}|${scope}|${granteeAddr}|${Math.floor(Date.now()/1000)}`,
        });
        const brd = S.boards.find(b => b.id === brdId);
        if (brd) {
          brd.accessList = (brd.accessList||[]).filter(g => g.addr !== granteeAddr);
          saveBoards(S.boards);
        }
        modal.remove(); _showAdminPanel();
      });
    });

    modal.onclick = e => { if (e.target === modal) modal.remove(); };
  }

  /* ── Trigger wizard (moved from mindmap.js, plan 2026-09-17 7.1) ─────────────
   * Byte-identical except that the workflow catalogue is read through
   * _getWfCatalog(): mindmap.js reassigns `_wfCatalog` when the snapshot loads,
   * and a value captured into ctx at open time would be the empty one. */
  const _TRIG_KINDS = [
    ['record', '📄 New record — a fresh OP_RETURN of a given type at an anchor'],
    ['payment', '💰 Payment — a plain payment ≥ N sats to an address'],
    ['schedule', '⏱ Schedule — every N seconds (no cron grammar yet)'],
    ['wf_done', '🔗 Cascade — another workflow reaching done/failed'],
    ['state', '⛓ Contract state — a state field crossing a threshold (edge-triggered)'],
  ];

  async function _showTriggerWizard(brd, wfId) {
    if (!wfId) return;
    let modal = document.getElementById('mm-trig-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'mm-trig-modal';
      modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center';
      document.body.appendChild(modal);
    }
    // local row/field state for this open — S_.kind picks which fields below apply
    const S_ = { kind: 'record', where: [], extract: [], record: { rt: '', anchor: '' }, payment: { addr: '', minSats: 1000 }, schedule: { everySec: 3600 }, wfDone: { wfId: '', status: 'done' }, state: { instanceTxid: '', contractName: '', field: '', op: '>=', value: '' } };
    _ensureWfCatalog(() => {});
    const contractNodes = (brd.nodes || []).filter(n => n.type === 'contract');

    const kindFieldsHtml = () => {
      if (S_.kind === 'payment') return `
        <div style="display:flex;gap:8px">
          <div class="mm-fld" style="flex:2"><label class="mm-lbl">Address to watch</label>
            <input class="mm-inp" id="mm-trig-pay-addr" list="mm-step-contacts-dl" style="font-size:11px;font-family:monospace" value="${esc(S_.payment.addr)}" placeholder="1Abc…"></div>
          <div class="mm-fld" style="flex:1"><label class="mm-lbl">Min sats</label>
            <input class="mm-inp" id="mm-trig-pay-minsats" type="number" min="1" style="font-size:11px" value="${S_.payment.minSats}"></div>
        </div>`;
      if (S_.kind === 'schedule') return `
        <div class="mm-fld"><label class="mm-lbl">Every</label>
          <div style="display:flex;gap:5px;align-items:center">
            <input class="mm-inp" id="mm-trig-sched-sec" type="number" min="60" style="width:100px;font-size:11px" value="${S_.schedule.everySec}">
            <span style="font-size:10px;color:var(--c-text3)">seconds</span>
            <button class="mm-ab" data-sched-preset="3600" style="width:auto;font-size:10px">hourly</button>
            <button class="mm-ab" data-sched-preset="86400" style="width:auto;font-size:10px">daily</button>
            <button class="mm-ab" data-sched-preset="604800" style="width:auto;font-size:10px">weekly</button>
          </div>
        </div>`;
      if (S_.kind === 'wf_done') return `
        <div class="mm-fld"><label class="mm-lbl">After which flow</label>
          <select class="mm-inp" id="mm-trig-wfdone-pick" style="font-size:11px">
            <option value="">— choose, or paste an id below —</option>
            ${Object.keys(_getWfCatalog()).filter(id => id !== wfId).slice(0, 60).map(id => `<option value="${esc(id)}"${S_.wfDone.wfId === id ? ' selected' : ''}>${esc(id.slice(0, 24))}…</option>`).join('')}
          </select>
          <input class="mm-inp" id="mm-trig-wfdone-id" style="font-family:monospace;font-size:10px;margin-top:4px" placeholder="or paste the id of a flow" value="${esc(S_.wfDone.wfId)}">
        </div>
        <div class="mm-fld" style="width:140px"><label class="mm-lbl">When it reaches</label>
          <select class="mm-inp" id="mm-trig-wfdone-status" style="font-size:11px">
            ${['done', 'failed', 'any'].map(s => `<option value="${s}"${S_.wfDone.status === s ? ' selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>`;
      if (S_.kind === 'state') return `
        <div class="mm-fld"><label class="mm-lbl">Contract node (on this board)</label>
          <select class="mm-inp" id="mm-trig-state-node" style="font-size:11px">
            <option value="">— none / paste instance txid below —</option>
            ${contractNodes.map(c => `<option value="${esc(c.id)}"${S_.state._nodeId === c.id ? ' selected' : ''}>${esc(c.title || c.id)}${c._contractName ? ' (' + esc(c._contractName) + ')' : ''}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;gap:8px">
          <div class="mm-fld" style="flex:2"><label class="mm-lbl">Instance txid (64 hex)</label>
            <input class="mm-inp" id="mm-trig-state-txid" style="font-family:monospace;font-size:10px" value="${esc(S_.state.instanceTxid)}"></div>
          <div class="mm-fld" style="flex:1"><label class="mm-lbl">Contract name</label>
            <input class="mm-inp" id="mm-trig-state-cname" style="font-size:11px" value="${esc(S_.state.contractName)}"></div>
        </div>
        <div style="display:flex;gap:5px;align-items:center">
          <input class="mm-inp" id="mm-trig-state-field" list="mm-trig-state-fdl" style="flex:1;font-size:11px" placeholder="state field" value="${esc(S_.state.field)}">
          <datalist id="mm-trig-state-fdl">${_statePropNames(S_.state.contractName || '').map(f => `<option value="${esc(f)}">`).join('')}</datalist>
          <select class="mm-inp" id="mm-trig-state-op" style="width:60px;font-size:11px">${_TRIG_OPS.map(o => `<option${S_.state.op === o ? ' selected' : ''}>${o}</option>`).join('')}</select>
          <input class="mm-inp" id="mm-trig-state-value" style="width:90px;font-size:11px" placeholder="value" value="${esc(S_.state.value)}">
        </div>
        <div style="font-size:9px;color:var(--c-text3);margin-top:2px">Fires once when this crosses from false to true (edge-triggered) — re-arms automatically once it goes back to false.</div>`;
      // default: record
      return `
        <div style="display:flex;gap:8px">
          <div class="mm-fld" style="flex:1"><label class="mm-lbl">Record type (OP_RETURN prefix)</label>
            <input class="mm-inp" id="mm-trig-rt" placeholder="e.g. GP or TK" style="font-size:11px;text-transform:uppercase" value="${esc(S_.record.rt)}"></div>
          <div class="mm-fld" style="flex:2"><label class="mm-lbl">Anchor</label>
            <input class="mm-inp" id="mm-trig-anchor" placeholder="#MARKET or a BSV address" style="font-size:11px;font-family:monospace" value="${esc(S_.record.anchor)}"></div>
        </div>
        <div class="mm-sh">Where — only fire if (optional, AND of all rows)</div>
        <div id="mm-trig-where-rows">
          ${S_.where.map((w, i) => `
          <div style="display:flex;gap:4px;margin-bottom:4px;align-items:center" data-i="${i}">
            <input class="mm-inp mm-tw-idx" data-i="${i}" type="number" min="0" style="width:50px;font-size:10px" placeholder="idx" value="${w.idx ?? ''}">
            <select class="mm-inp mm-tw-op" data-i="${i}" style="width:56px;font-size:10px">${_TRIG_OPS.map(o => `<option${w.op === o ? ' selected' : ''}>${o}</option>`).join('')}</select>
            <input class="mm-inp mm-tw-val" data-i="${i}" style="flex:1;font-size:10px" placeholder="value" value="${esc(w.value ?? '')}">
            <button class="mm-run-btn mm-tw-del" data-i="${i}" title="Remove">✕</button>
          </div>`).join('') || '<div style="font-size:9px;color:var(--c-text3)">No filter — every new record of this type fires.</div>'}
        </div>
        <button class="mm-ab sec" id="mm-trig-where-add" style="width:100%;margin-bottom:6px">+ Add where (field idx by |)</button>
        <button class="mm-ab" id="mm-trig-preview" style="width:100%;margin-bottom:6px">▶ Preview: last 5 records at this anchor</button>
        <div id="mm-trig-preview-out" style="font-size:10px;color:var(--c-text3);margin-bottom:8px;max-height:120px;overflow-y:auto"></div>`;
    };

    const render = () => {
      const showExtract = S_.kind === 'record' || S_.kind === 'payment';
      modal.innerHTML = `
      <div style="background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:16px;width:600px;max-width:95vw;max-height:85vh;overflow-y:auto;position:relative">
        <button id="mm-trig-close" style="position:absolute;top:10px;right:12px;background:none;border:none;color:var(--c-text3,#8b949e);font-size:16px;cursor:pointer">✕</button>
        <div style="font-weight:700;font-size:14px;margin-bottom:8px;color:#a78bfa">🔁 New trigger for ${esc(wfId.slice(0, 16))}…</div>
        <div style="font-size:10px;color:var(--c-text3);margin-bottom:10px">Spawns a fresh run of this workflow every time this event happens — a webhook subscription, not a replay of history (pre-existing state is baselined, never fired).</div>

        <div class="mm-fld"><label class="mm-lbl">Trigger ID</label>
          <input class="mm-inp" id="mm-trig-id" placeholder="e.g. shop_orders" style="font-size:11px"></div>
        <div class="mm-fld"><label class="mm-lbl">Event kind</label>
          <select class="mm-inp" id="mm-trig-kind" style="font-size:11px">
            ${_TRIG_KINDS.map(([v, l]) => `<option value="${v}"${S_.kind === v ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>

        ${kindFieldsHtml()}

        ${showExtract ? `
        <div class="mm-sh">Extract into run.ctx (optional)</div>
        <div id="mm-trig-extract-rows">
          ${S_.extract.map((ex, i) => `
          <div style="display:flex;gap:4px;margin-bottom:4px;align-items:center" data-i="${i}">
            <input class="mm-inp mm-te-key" data-i="${i}" style="width:80px;font-size:10px" placeholder="ctx key" value="${esc(ex.key || '')}">
            <select class="mm-inp mm-te-from" data-i="${i}" style="width:70px;font-size:10px">
              ${(S_.kind === 'payment' ? ['payment', 'txid'] : ['rec', 'recjson', 'txid']).map(v => `<option value="${v}"${(ex.from || (S_.kind === 'payment' ? 'payment' : 'rec')) === v ? ' selected' : ''}>${v}</option>`).join('')}
            </select>
            ${(ex.from || 'rec') === 'rec' ? `<input class="mm-inp mm-te-idx" data-i="${i}" type="number" min="0" style="width:50px;font-size:10px" placeholder="idx" value="${ex.idx ?? ''}">` : ''}
            ${ex.from === 'recjson' ? `<input class="mm-inp mm-te-field" data-i="${i}" type="number" min="0" style="width:44px;font-size:10px" placeholder="fld" value="${esc(ex.field ?? '')}"><input class="mm-inp mm-te-path" data-i="${i}" style="width:70px;font-size:10px" placeholder="path" value="${esc(ex.path || '')}">` : ''}
            <button class="mm-run-btn mm-te-del" data-i="${i}" title="Remove">✕</button>
          </div>`).join('')}
        </div>
        <button class="mm-ab sec" id="mm-trig-extract-add" style="width:100%;margin-bottom:6px">+ Save a value</button>` : ''}

        <div style="display:flex;gap:8px;align-items:center;margin:8px 0">
          <label class="mm-lbl" style="margin:0" title="A spam record on a public anchor otherwise eats your whole operator tx budget across every process you run.">Max runs/hour</label>
          <input class="mm-inp" id="mm-trig-maxrun" type="number" min="1" value="10" style="width:70px">
        </div>

        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button id="mm-trig-cancel" style="padding:6px 14px;font-size:12px;background:none;border:1px solid var(--c-border,#30363d);color:var(--c-text2,#8b949e);border-radius:6px;cursor:pointer">Cancel</button>
          <button id="mm-trig-go" style="padding:6px 16px;font-size:12px;background:#238636;border:none;color:#fff;border-radius:6px;cursor:pointer">🔁 Publish trigger</button>
        </div>
      </div>`;

      const close = () => modal.remove();
      modal.querySelector('#mm-trig-close').onclick = close;
      modal.querySelector('#mm-trig-cancel').onclick = close;
      modal.onclick = (e) => { if (e.target === modal) close(); };

      modal.querySelector('#mm-trig-kind').onchange = (e) => { S_.kind = e.target.value; render(); };

      // record-kind fields
      modal.querySelector('#mm-trig-rt')?.addEventListener('change', e => { S_.record.rt = e.target.value; });
      modal.querySelector('#mm-trig-anchor')?.addEventListener('change', e => { S_.record.anchor = e.target.value; });
      modal.querySelector('#mm-trig-where-add')?.addEventListener('click', () => { S_.where.push({ idx: 0, op: '>=', value: '' }); render(); });
      modal.querySelectorAll('.mm-tw-del').forEach(b => b.onclick = () => { S_.where.splice(parseInt(b.dataset.i, 10), 1); render(); });
      modal.querySelectorAll('.mm-tw-idx').forEach(i => i.onchange = () => { S_.where[parseInt(i.dataset.i, 10)].idx = parseInt(i.value, 10) || 0; });
      modal.querySelectorAll('.mm-tw-op').forEach(s => s.onchange = () => { S_.where[parseInt(s.dataset.i, 10)].op = s.value; });
      modal.querySelectorAll('.mm-tw-val').forEach(i => i.onchange = () => { S_.where[parseInt(i.dataset.i, 10)].value = i.value; });
      modal.querySelector('#mm-trig-preview')?.addEventListener('click', async () => {
        const out = modal.querySelector('#mm-trig-preview-out');
        const recordType = modal.querySelector('#mm-trig-rt').value.trim().toUpperCase();
        const anchor = modal.querySelector('#mm-trig-anchor').value.trim();
        if (!anchor) { out.textContent = '⚠ set an anchor first'; return; }
        out.textContent = 'Scanning…';
        try {
          const addr = anchor.startsWith('#') ? S.bc.util.addressFromHashtag(anchor) : anchor;
          const hist = (await S.bc.v2data.fetchHistory(addr).catch(() => [])).slice(-5).reverse();
          if (!hist.length) { out.textContent = 'No records found at this anchor yet.'; return; }
          const lines = [];
          for (const row of hist) {
            const txid = row.tx_hash || row.txid; if (!txid) continue;
            const tx = await S.bc.v2data.fetchTx(txid).catch(() => null);
            const rec = tx ? S.bc.v2data._decodeOpReturn?.(tx) : null;
            if (!rec) { lines.push(`⚠ ${txid.slice(0, 10)}… — could not decode`); continue; }
            const typeOk = !recordType || rec.split('|')[0] === recordType;
            const whereCheck = typeOk ? _trigMatchesWhere(rec, S_.where) : { pass: false };
            const wouldFire = typeOk && whereCheck.pass;
            lines.push(`${wouldFire ? '✅ would fire' : '⏭ skip'} — ${txid.slice(0, 10)}… "${esc(rec.slice(0, 50))}"${!typeOk ? ' (wrong type)' : (!whereCheck.pass ? ' (where mismatch)' : '')}`);
          }
          out.innerHTML = lines.map(l => `<div>${l}</div>`).join('');
        } catch (e) { out.textContent = '⚠ ' + (e?.message || String(e)); }
      });

      // payment-kind fields
      modal.querySelector('#mm-trig-pay-addr')?.addEventListener('change', e => { S_.payment.addr = e.target.value.trim(); });
      modal.querySelector('#mm-trig-pay-minsats')?.addEventListener('change', e => { S_.payment.minSats = Math.max(1, parseInt(e.target.value, 10) || 1000); });

      // schedule-kind fields
      modal.querySelector('#mm-trig-sched-sec')?.addEventListener('change', e => { S_.schedule.everySec = Math.max(60, parseInt(e.target.value, 10) || 3600); });
      modal.querySelectorAll('[data-sched-preset]').forEach(b => b.onclick = () => { S_.schedule.everySec = Number(b.dataset.schedPreset); render(); });

      // wf_done-kind fields
      modal.querySelector('#mm-trig-wfdone-pick')?.addEventListener('change', e => { if (e.target.value) { S_.wfDone.wfId = e.target.value; render(); } });
      modal.querySelector('#mm-trig-wfdone-id')?.addEventListener('change', e => { S_.wfDone.wfId = e.target.value.trim(); });
      modal.querySelector('#mm-trig-wfdone-status')?.addEventListener('change', e => { S_.wfDone.status = e.target.value; });

      // state-kind fields
      modal.querySelector('#mm-trig-state-node')?.addEventListener('change', e => {
        S_.state._nodeId = e.target.value;
        const n = contractNodes.find(c => c.id === e.target.value);
        if (n) {
          S_.state.instanceTxid = n.txRef?.txid || (n.entityRef?.length === 64 ? n.entityRef : S_.state.instanceTxid);
          S_.state.contractName = n._contractName || S_.state.contractName;
        }
        render();
      });
      modal.querySelector('#mm-trig-state-txid')?.addEventListener('change', e => { S_.state.instanceTxid = e.target.value.trim(); });
      modal.querySelector('#mm-trig-state-cname')?.addEventListener('change', e => { S_.state.contractName = e.target.value.trim(); render(); });
      modal.querySelector('#mm-trig-state-field')?.addEventListener('change', e => { S_.state.field = e.target.value.trim(); });
      modal.querySelector('#mm-trig-state-op')?.addEventListener('change', e => { S_.state.op = e.target.value; });
      modal.querySelector('#mm-trig-state-value')?.addEventListener('change', e => { S_.state.value = e.target.value; });

      // shared: extract rows
      modal.querySelector('#mm-trig-extract-add')?.addEventListener('click', () => { S_.extract.push({ key: '', from: S_.kind === 'payment' ? 'payment' : 'rec', idx: 0 }); render(); });
      modal.querySelectorAll('.mm-te-del').forEach(b => b.onclick = () => { S_.extract.splice(parseInt(b.dataset.i, 10), 1); render(); });
      modal.querySelectorAll('.mm-te-key').forEach(i => i.onchange = () => { S_.extract[parseInt(i.dataset.i, 10)].key = i.value.trim(); });
      modal.querySelectorAll('.mm-te-from').forEach(s => s.onchange = () => { const i = parseInt(s.dataset.i, 10); S_.extract[i] = { key: S_.extract[i].key, from: s.value, ...(s.value === 'rec' ? { idx: 0 } : {}) }; render(); });
      modal.querySelectorAll('.mm-te-idx').forEach(i => i.onchange = () => { S_.extract[parseInt(i.dataset.i, 10)].idx = parseInt(i.value, 10) || 0; });
      modal.querySelectorAll('.mm-te-field').forEach(i => i.onchange = () => { S_.extract[parseInt(i.dataset.i, 10)].field = parseInt(i.value, 10) || 0; });
      modal.querySelectorAll('.mm-te-path').forEach(i => i.onchange = () => { S_.extract[parseInt(i.dataset.i, 10)].path = i.value.trim(); });

      modal.querySelector('#mm-trig-go').onclick = async () => {
        const triggerId = modal.querySelector('#mm-trig-id').value.trim();
        const maxRunsPerHour = parseInt(modal.querySelector('#mm-trig-maxrun').value, 10) || 10;
        const extract = S_.extract.filter(e => e && e.key);
        let opts;
        if (S_.kind === 'payment') {
          opts = { triggerId, on: { kind: 'payment', address: S_.payment.addr, minSats: S_.payment.minSats }, extract, maxRunsPerHour };
        } else if (S_.kind === 'schedule') {
          opts = { triggerId, on: { kind: 'schedule', everySec: S_.schedule.everySec }, maxRunsPerHour };
        } else if (S_.kind === 'wf_done') {
          opts = { triggerId, on: { kind: 'wf_done', wfId: S_.wfDone.wfId, status: S_.wfDone.status }, maxRunsPerHour };
        } else if (S_.kind === 'state') {
          const raw = S_.state.value; const num = Number(raw);
          const value = (raw.trim() !== '' && !isNaN(num)) ? num : raw;
          opts = { triggerId, on: { kind: 'state', instanceTxid: S_.state.instanceTxid, contractName: S_.state.contractName, field: S_.state.field, op: S_.state.op, value }, maxRunsPerHour };
        } else {
          const where = S_.where.filter(w => w && w.op).map(w => ({ idx: Number(w.idx) || 0, op: w.op, value: w.value }));
          opts = { triggerId, recordType: S_.record.rt, anchor: S_.record.anchor, where, extract, maxRunsPerHour };
        }
        close();
        await _publishTrigger(brd, wfId, opts);
      };
    };
    render();
  }

    return {
      _lineageModel, _lineagePath, BULK_FIELDS, _bulkModel, _bulkPreview, _bulkApply,
      _changeImpact, _showChangeManager, SCENARIOS, _scenarioMatrix, _showLineage, _showBulkEditor, _showScenarioMatrix,
      EVIDENCE, _runDebugModel, _evidenceLink, _showRunDebugger, _showExceptionLens,
      _showTriggerWizard, _showAdminPanel,
    };
  }

  window.BitClawFlowsAnalysis = { create, version: 1, runLog: { parseRunRecord, appendRunEvents, reduceRun } };
})();
