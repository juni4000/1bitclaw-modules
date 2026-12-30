/**
 * contract-workflow.js — sCrypt Contract Workflow Engine for MindMap
 *
 * ⚠ LOADING (documented 2026-07-05; corrected 2026-07-12): mindmap.js loads
 * this via `_ensureWorkflowEngine` — CDN-first (`<script src=
 * "/modules/contract-workflow.js">`) with an on-chain fallback
 * (`_loadWorkflowEngineFromChain`). It IS in the ML manifest now: key
 * `contract-workflow` (`.v3-modules-deploy.json`) + broadcast-patch-v3-shell.mjs
 * PATCH_MODULES, so `_loadWorkflowEngineFromChain` can reconstruct it from CD|
 * chunks when no CDN is reachable. Ship CDN changes with `wrangler pages deploy`;
 * rebroadcast (PATCH_ONLY=contract-workflow) only to keep the on-chain copy in
 * sync for the offline/`?load_all=1` path — otherwise a chain-only client would
 * load an OLDER engine (missing e.g. DOCSIG / newer condition kinds).
 *
 * Links MindMap workflow nodes to sCrypt contracts:
 *   - Conditions on transitions (state_check, computed, tx_status, chain_height)
 *   - Parameters flow between nodes (from previous state, wallet, user input)
 *   - Automatic execution when conditions are met
 *   - Visual indicators: ready / blocked / executed / error
 *
 * Usage in the actionSpec of a node of type 'workflow':
 * {
 *   "kind": "contract_call",
 *   "contractNodeId": "node_xxx",      // ID of the node holding the contract
 *   "contractName": "Auction",          // or the name directly
 *   "methodName": "bid",
 *   "conditions": [                     // all must be true
 *     { "type": "state_check", "field": "bidder", "op": "!==", "value": "myAddr" },
 *     { "type": "tx_status", "minConf": 1 }
 *   ],
 *   "paramMapping": {                   // where to pull parameters from
 *     "bidder": { "fromWallet": "pkh" },
 *     "bid":    { "fromNode": "node_yyy", "fromField": "state.contractPrice", "add": 100 }
 *   },
 *   "autoExecute": false               // automatically queue to Outbox when conditions are met
 * }
 */
(function () {
  'use strict';

  /* ── CSS ──────────────────────────────────────────────────────────────────── */
  const CSS = `
    /* Workflow step status badges */
    .mm-wf-badge{position:absolute;top:-8px;left:50%;transform:translateX(-50%);font-size:9px;font-weight:700;border-radius:99px;padding:1px 7px;white-space:nowrap;pointer-events:none;z-index:9}
    .mm-wf-ready{background:rgba(34,197,94,.85);color:#fff}
    .mm-wf-blocked{background:rgba(245,158,11,.85);color:#fff}
    .mm-wf-executed{background:rgba(88,166,255,.85);color:#fff}
    .mm-wf-error{background:rgba(248,81,73,.85);color:#fff}
    /* Condition badges on links */
    .mm-wf-link-cond{position:absolute;font-size:9px;background:rgba(13,17,23,.9);border:1px solid var(--c-border);border-radius:4px;padding:1px 5px;color:var(--c-text3);pointer-events:none;z-index:10;white-space:nowrap}
    .mm-wf-link-cond.pass{border-color:rgba(34,197,94,.5);color:#22c55e}
    .mm-wf-link-cond.fail{border-color:rgba(245,158,11,.5);color:#f59e0b}
    /* Workflow inspector panel */
    .mm-cwf-wrap{font-size:11px}
    .mm-cwf-section{margin-bottom:12px}
    .mm-cwf-title{font-size:10px;font-weight:700;text-transform:uppercase;color:var(--c-text3);letter-spacing:.04em;margin-bottom:5px;display:flex;align-items:center;gap:5px}
    .mm-cwf-status{display:flex;align-items:center;gap:7px;padding:7px 10px;border-radius:6px;margin-bottom:8px}
    .mm-cwf-status.ready{background:rgba(34,197,94,.08);border:1px solid rgba(34,197,94,.2)}
    .mm-cwf-status.blocked{background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.2)}
    .mm-cwf-status.executed{background:rgba(88,166,255,.08);border:1px solid rgba(88,166,255,.2)}
    .mm-cwf-status.unknown{background:var(--c-bg2);border:1px solid var(--c-border)}
    .mm-cwf-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}
    .mm-cwf-dot.ready{background:#22c55e;box-shadow:0 0 0 3px rgba(34,197,94,.2)}
    .mm-cwf-dot.blocked{background:#f59e0b}
    .mm-cwf-dot.executed{background:#58a6ff}
    .mm-cwf-dot.unknown{background:var(--c-border2)}
    .mm-cwf-cond-list{border:1px solid var(--c-border);border-radius:5px;overflow:hidden;margin-bottom:6px}
    .mm-cwf-cond-row{display:flex;align-items:center;gap:7px;padding:5px 9px;border-bottom:1px solid var(--c-border);font-size:10px}
    .mm-cwf-cond-row:last-child{border-bottom:none}
    .mm-cwf-cond-icon{flex-shrink:0;font-size:11px}
    .mm-cwf-cond-text{flex:1;color:var(--c-text2)}
    .mm-cwf-cond-result{flex-shrink:0;font-size:9px;font-weight:700}
    .mm-cwf-cond-result.pass{color:#22c55e}
    .mm-cwf-cond-result.fail{color:#f59e0b}
    .mm-cwf-cond-result.unknown{color:var(--c-text3)}
    .mm-cwf-param-list{font-size:10px}
    .mm-cwf-param-row{display:flex;align-items:center;gap:6px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,.04)}
    .mm-cwf-param-name{min-width:80px;flex-shrink:0;color:var(--c-text3)}
    .mm-cwf-param-source{color:#a78bfa;flex-shrink:0;font-size:9px}
    .mm-cwf-param-val{color:var(--c-text2);font-family:'JetBrains Mono',monospace;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  `;

  /* ── Link Kind → Condition mapping (from workflow design) ───────────────── */
  // MindMap links automatically add conditions:
  //   sends_on   → previous step confirmed, its txid → our contractUtxo
  //   depends_on → previous step confirmed (tx_status check)
  //   grants     → previous step issued EK_GRANT / a permission
  //   blocks     → previous step NOT executed (inverted condition)
  //   publishes  → PURELY SEMANTIC data-flow annotation ("this node's output feeds
  //                the target's parameters") — NOT a gate. Decided in v2 plan Фаза
  //                0.1 (docs/mindmap-workflow-v2-plan.md): `publishes` used to emit
  //                an auto-condition of type 'node_output', but evaluateCondition()
  //                below has no 'node_output' case, so it always evaluated to
  //                `pass: null` — i.e. it silently never gated anything. Rather than
  //                inventing a gating meaning for it (aliasing to node_status:executed
  //                would duplicate `grants`), we removed it from LINK_KIND_CONDITIONS:
  //                a `publishes` link no longer produces a phantom auto-condition.
  //                Real data flow between nodes is Фаза 1's job (step.extract +
  //                {{ctx.*}}/{{state:*}} placeholders) — see new-module-guide.md.

  const LINK_KIND_CONDITIONS = {
    sends_on:   (fromNode) => ({ type: 'tx_status', nodeRef: fromNode?.id, minConf: 1, _auto: true }),
    depends_on:  (fromNode) => ({ type: 'tx_status', nodeRef: fromNode?.id, minConf: 1, _auto: true }),
    grants:     (fromNode) => ({ type: 'node_status', nodeId: fromNode?.id, status: 'executed', _auto: true }),
    blocks:     (fromNode) => ({ type: 'node_status', nodeId: fromNode?.id, status: 'not_executed', invert: true, _auto: true }),
    // publishes: intentionally absent — see comment above.
  };

  // Extract auto-conditions from the node's incoming links
  function getAutoConditionsFromLinks(node, brd) {
    const incomingLinks = (brd.links||[]).filter(l => l.toId === node.id);
    return incomingLinks.map(link => {
      const fromNode = brd.nodes.find(n => n.id === link.fromId);
      const condFn = LINK_KIND_CONDITIONS[link.kind];
      return condFn ? condFn(fromNode) : null;
    }).filter(Boolean);
  }

  /* ── Chain height cache ──────────────────────────────────────────────────── */
  // Badges on the canvas render synchronously — they need the last known height.
  // fetchChainHeight() (TTL 3 min) is called from executeWorkflowStep and pollers.
  const _heightCache = { v: null, ts: 0 };
  async function fetchChainHeight() {
    if (_heightCache.v && Date.now() - _heightCache.ts < 180000) return _heightCache.v;
    try {
      // ⚠ path must be RELATIVE to the proxy's WOC_BASE (…/v1/bsv/main) —
      // 'path=v1/bsv/main/…' double-prefixed the URL and 404'd (fixed 2026-07-18).
      const r = await fetch('/api/woc?path=/chain/info').catch(() => null);
      if (r?.ok) {
        const d = await r.json();
        if (d?.headers) { _heightCache.v = d.headers; _heightCache.ts = Date.now(); }
      }
    } catch {}
    return _heightCache.v;
  }
  function lastChainHeight() { return _heightCache.v; }

  /* ── DOCSIG: document signatures / attestations ─────────────────────────────
   * Record (a mindmap document-node with actionSpec kind 'sign' compiles it):
   *   DOCSIG|1|<docHashHex>|<signerAddr>|<pubKeyDERhex>|<sigDERhex>|<label>|<ts>
   * anchored to #DOCSIG (global) + #doc_<docHash12> (per document).
   * The signed message is domain-separated and reconstructable from the record
   * alone: sha256('BITCLAW_DOCSIG|v1|<docHash>|<signerAddr>|<ts>').
   * Verification = pubKey→address must equal the claimed signerAddr + ECDSA
   * over that hash. shell.js _evalWaitCondition carries a self-contained copy
   * of this check (waitCondition.verify === 'docsig') — keep the two in sync.
   */
  const DOCSIG_ANCHOR = '#DOCSIG';
  function docSigAnchorTag(docHash) { return '#doc_' + String(docHash || '').toLowerCase().slice(0, 12); }
  function buildDocSigMessage(docHash, signerAddr, ts) {
    return 'BITCLAW_DOCSIG|v1|' + docHash + '|' + signerAddr + '|' + ts;
  }

  function signDocHash({ docHash, wif, sdk, label }) {
    const SDK = sdk || window.bitclaw?.util?.sdk;
    if (!SDK?.ECDSA) throw new Error('BSV SDK unavailable');
    if (!/^[0-9a-f]{64}$/i.test(String(docHash || ''))) throw new Error('docHash must be sha256 hex (64 chars)');
    if (!wif) throw new Error('Signing needs a WIF key — Yours mode cannot sign arbitrary messages');
    const hash = String(docHash).toLowerCase();
    const privKey = SDK.PrivateKey.fromWif(wif);
    const signerAddr = privKey.toAddress().toString();
    const ts = Date.now();
    const msgHash = SDK.Hash.sha256(buildDocSigMessage(hash, signerAddr, ts));
    const sig = SDK.ECDSA.sign(new SDK.BigNumber(msgHash), privKey).toDER('hex');
    const pubKey = privKey.toPublicKey().toDER('hex');
    const safeLabel = String(label || '').replace(/\|/g, '/').slice(0, 60);
    return {
      record: `DOCSIG|1|${hash}|${signerAddr}|${pubKey}|${sig}|${safeLabel}|${ts}`,
      signerAddr, ts,
      anchors: [DOCSIG_ANCHOR, docSigAnchorTag(hash)],
    };
  }

  // → { ok, docHash, signerAddr, label, ts, error }
  function verifyDocSigRecord(record, sdk) {
    const SDK = sdk || window.bitclaw?.util?.sdk;
    const p = String(record || '').split('|');
    if (p[0] !== 'DOCSIG' || p[1] !== '1' || p.length < 8) return { ok: false, error: 'not a DOCSIG|1 record' };
    const docHash = p[2], signerAddr = p[3], pubKeyHex = p[4], sigHex = p[5], label = p[6], ts = p[7];
    const base = { ok: false, docHash, signerAddr, label, ts: Number(ts) };
    if (!SDK?.ECDSA) return { ...base, error: 'sdk unavailable' };
    try {
      const pubKey = SDK.PublicKey.fromString(pubKeyHex);
      if (pubKey.toAddress().toString() !== signerAddr) return { ...base, error: 'pubkey ↛ signer address' };
      const msgHash = SDK.Hash.sha256(buildDocSigMessage(docHash, signerAddr, ts));
      const ok = SDK.ECDSA.verify(new SDK.BigNumber(msgHash), SDK.Signature.fromDER(sigHex, 'hex'), pubKey);
      return { ...base, ok: !!ok, error: ok ? null : 'bad signature' };
    } catch (e) {
      return { ...base, error: e?.message || 'verify failed' };
    }
  }

  // Scan the per-doc anchor and verify every DOCSIG found (3 min cache, like
  // the chain height — canvas badges read the cache synchronously).
  const _docSigCache = {}; // docHash → { ts, list }
  async function fetchDocSigs(docHash, bc, opts) {
    const key = String(docHash || '').toLowerCase();
    const hit = _docSigCache[key];
    if (hit && !opts?.fresh && Date.now() - hit.ts < 180000) return hit.list;
    const out = [];
    try {
      const addr = bc?.util?.addressFromHashtag?.(docSigAnchorTag(key));
      if (!addr) return out; // util unavailable — deliberately NOT cached
      const hist = await bc.v2data.fetchHistory(addr, { fresh: !!opts?.fresh, zeroConf: true }).catch(() => []);
      // slice(-40).reverse(): fetchHistory is ascending-by-height, so the old
      // slice(0, 40) counted the OLDEST 40 records of the doc anchor — on a
      // document that accumulated more than that, a freshly added signature
      // could never satisfy a minSigs gate (docs/plans/anchor-scan-scaling-
      // audit.md, class F3).
      for (const row of (hist || []).slice(-40).reverse()) {
        const txid = row.tx_hash || row.txid;
        if (!txid) continue;
        const tx = await bc.v2data.fetchTx(txid).catch(() => null);
        if (!tx) continue;
        const rec = bc.v2data._decodeOpReturn(tx);
        if (!rec || !rec.startsWith('DOCSIG|')) continue;
        const v = verifyDocSigRecord(rec, bc?.util?.sdk);
        if (String(v.docHash || '').toLowerCase() !== key) continue;
        out.push({ txid, ...v });
      }
      _docSigCache[key] = { ts: Date.now(), list: out };
    } catch {}
    return out;
  }
  function lastDocSigs(docHash) { return _docSigCache[String(docHash || '').toLowerCase()]?.list || null; }

  // Distinct valid signer count, optionally restricted to a csv allowlist
  function countValidDocSigners(list, signersCsv) {
    const allow = String(signersCsv || '').split(',').map(s => s.trim()).filter(Boolean);
    const set = new Set();
    for (const s of (list || [])) {
      if (!s.ok) continue;
      if (allow.length && !allow.includes(s.signerAddr)) continue;
      set.add(s.signerAddr);
    }
    return set.size;
  }

  /* ── Condition evaluator ─────────────────────────────────────────────────── */

  /**
   * Evaluate a single condition.
   * condition = { type, field?, op?, value?, minConf?, blockHeight?, nodeRef? }
   */
  function evaluateCondition(cond, contractState, txStatus, chainCtx) {
    try {
      switch (cond.type) {

        case 'state_check': {
          // Check a field of the contract's state
          if (!contractState) return { pass: null, reason: 'state not loaded' };
          const val = contractState[cond.field];
          if (val === undefined) return { pass: null, reason: `field '${cond.field}' not in state` };
          const result = compareValues(val, cond.op, cond.value);
          return {
            pass: result,
            reason: `${cond.field} (${JSON.stringify(val)}) ${cond.op} ${JSON.stringify(cond.value)}`,
            value: val,
          };
        }

        case 'computed': {
          // A computed condition (e.g. count/total*100 >= threshold)
          if (!contractState) return { pass: null, reason: 'state not loaded' };
          const expr = cond.expr || '';
          // Safe evaluation: only state fields + basic arithmetic
          const safeVal = evalSafeExpr(expr, contractState);
          if (safeVal === null) return { pass: null, reason: 'expr eval failed: ' + expr };
          const result = compareValues(safeVal, cond.op, cond.value);
          return {
            pass: result,
            reason: `computed(${expr}) = ${safeVal} ${cond.op} ${cond.value}`,
            value: safeVal,
          };
        }

        case 'tx_status': {
          // Check the TX status (confirmations, blockHeight).
          // cond.nodeRef → check the txRef of ANOTHER board node (auto-conditions sends_on/depends_on),
          // otherwise — the txStatus of the current contract.
          if (cond.nodeRef) {
            const brd = chainCtx?._board;
            if (!brd) return { pass: null, reason: 'tx_status(nodeRef): board not in context' };
            const ref = (brd.nodes || []).find(n => n.id === cond.nodeRef);
            if (!ref) return { pass: null, reason: `tx_status: node ${String(cond.nodeRef).slice(0,8)} not found` };
            if (!ref.txRef?.txid) return { pass: false, reason: `${ref.title || ref.id}: no TX yet` };
            const minConf = cond.minConf || 1;
            // txRef.status is maintained by _refreshTxRefs (unconfirmed|confirmed|spent)
            const confirmed = ref.txRef.status === 'confirmed' || ref.txRef.status === 'spent';
            const pass = minConf <= 0 ? true : confirmed;
            return { pass, reason: `${ref.title || ref.id}: tx ${ref.txRef.status || 'unconfirmed'}`, value: ref.txRef.status };
          }
          if (!txStatus) return { pass: null, reason: 'tx not fetched' };
          const conf = txStatus.confirmations || 0;
          const minConf = cond.minConf || 1;
          const pass = conf >= minConf;
          return {
            pass,
            reason: `conf ${conf} >= ${minConf}`,
            value: conf,
          };
        }

        case 'chain_height': {
          // Check block height (for a deadline)
          const current = chainCtx?.blockHeight;
          if (!current) return { pass: null, reason: 'block height unknown' };
          const result = compareValues(current, cond.op || '>=', cond.value);
          return {
            pass: result,
            reason: `blockHeight ${current} ${cond.op||'>='} ${cond.value}`,
            value: current,
          };
        }

        case 'node_status': {
          // Sequencing: the status of another board node (the previous step).
          // cond.nodeId, cond.status: 'executed' | 'confirmed' | 'not_executed'
          const brd = chainCtx?._board;
          if (!brd) return { pass: null, reason: 'node_status: board not in context' };
          const target = (brd.nodes || []).find(n => n.id === cond.nodeId);
          if (!target) return { pass: null, reason: `node_status: node ${String(cond.nodeId).slice(0,8)} not found` };
          const executed  = target._wfStatus === 'executed' || target._txStatus === 'sent' || !!target.txRef?.txid;
          const confirmed = target.txRef?.status === 'confirmed' || target.txRef?.status === 'spent';
          const want = cond.status || 'executed';
          const pass = want === 'confirmed' ? confirmed
                     : want === 'not_executed' ? !executed
                     : executed;
          const label = target.title || target.id;
          return { pass, reason: `${label}: ${executed ? (confirmed ? 'confirmed' : 'executed') : 'not executed'} (want ${want})`, value: target._wfStatus || target.txRef?.status || 'none' };
        }

        case 'doc_sig': {
          // M-of-N document signatures: { type:'doc_sig', docHash, minSigs?, signers? }
          // chainCtx.docSigs[docHash] is prefetched via fetchDocSigs by the caller
          // (executeWorkflowStep / mindmap poller) — this evaluator stays sync.
          const key = String(cond.docHash || '').toLowerCase();
          if (!key) return { pass: null, reason: 'doc_sig: no docHash configured' };
          const list = chainCtx?.docSigs?.[key] ?? lastDocSigs(key);
          if (!list) return { pass: null, reason: 'doc_sig: signatures not fetched yet' };
          const have = countValidDocSigners(list, cond.signers);
          const need = Math.max(1, Number(cond.minSigs || 1));
          return { pass: have >= need, reason: `doc_sig: ${have}/${need} valid signature(s) on ${key.slice(0, 12)}…`, value: have };
        }

        case 'multi_contract': {
          // Overlay condition: several contracts must satisfy conditions simultaneously.
          // cond.contracts: [{nodeId, contractName, field, op, value, _state?}]
          // cond.aggregation: 'AND' (default) | 'OR'
          const subConds = cond.contracts || [];
          if (!subConds.length) return { pass: null, reason: 'multi_contract: no sub-conditions' };
          const results = subConds.map((sc) => {
            const subState = sc._state || chainCtx?._nodeStates?.[sc.nodeId] || null;
            if (!subState) return { pass: null, reason: `multi_contract: state for ${sc.nodeId || sc.contractName} not loaded` };
            const val = subState[sc.field];
            if (val === undefined) return { pass: null, reason: `${sc.contractName || sc.nodeId}.${sc.field} not in state` };
            const pass = compareValues(val, sc.op, sc.value);
            return { pass, reason: `${sc.contractName||sc.nodeId}.${sc.field}(${JSON.stringify(val)}) ${sc.op} ${JSON.stringify(sc.value)}` };
          });
          const agg = (cond.aggregation || 'AND').toUpperCase();
          const pass = agg === 'OR'
            ? results.some(r => r.pass === true)
            : results.every(r => r.pass === true);
          const anyNull = results.some(r => r.pass === null);
          return {
            pass: anyNull && !pass ? null : pass,
            reason: `multi_contract(${agg}): ${results.map(r=>r.reason).join(' ; ')}`,
            subResults: results,
          };
        }

        default:
          return { pass: null, reason: `unknown condition type: ${cond.type}` };
      }
    } catch (e) {
      return { pass: null, reason: 'error: ' + e.message };
    }
  }

  function compareValues(a, op, b) {
    const na = Number(a), nb = Number(b);
    const sa = String(a), sb = String(b);
    switch (op) {
      case '>=':      return isNaN(na)||isNaN(nb) ? sa >= sb : na >= nb;
      case '<=':      return isNaN(na)||isNaN(nb) ? sa <= sb : na <= nb;
      case '>':       return isNaN(na)||isNaN(nb) ? sa > sb  : na > nb;
      case '<':       return isNaN(na)||isNaN(nb) ? sa < sb  : na < nb;
      case '===':     return sa === sb;
      case '!==':     return sa !== sb;
      // "is" / "is not", the operators the Flows forms and the ready-made flows write. Unknown here until 2026-12-25: every
      // such condition was false and the run took `else`, whatever the person had answered. Same rule as the rehearsal
      // (mindmap.js _simCompare): two numbers compare as numbers, anything else as text.
      case '==': case '!=': {
        const num = a !== '' && b !== '' && a != null && b != null && !isNaN(na) && !isNaN(nb);
        return (num ? na === nb : sa === sb) === (op === '==');
      }
      case 'includes': return sa.includes(sb);
      default:        return false;
    }
  }

  // W5.2 (round-4 plan) — v2 adds a small allowlisted STRING/TIME function set
  // on top of v1's pure-arithmetic grammar. MUST stay in lockstep with
  // infra/workflow-runner/server.mjs's own evalSafeExpr copy (mirrored, not
  // imported — same "no shared module" convention as evaluateCondition
  // itself) and mindmap.js's authoring-time validation copy. See server.mjs's
  // header comment on this function for the full design rationale (why a
  // hand-rolled string-aware scanner replaced the single v1 regex, why only
  // double-quoted strings are supported).
  const EVALSAFE_ALLOWLIST_WORDS = new Set([
    'Math', 'Number', 'parseInt', 'parseFloat', 'true', 'false', 'null',
    'len', 'eq', 'includes', 'lower', 'slice', 'now', 'days', 'hours',
  ]);
  // evalSafeExprSubstitute — single-pass tokenizer doing substitution AND
  // gating together (replaces the earlier two-pass regex-replace-then-scan
  // design). Fixes a real W5.2 bug found by the parity test
  // (local-test/mindmap-evalsafeexpr-test.mjs): the old regex replace ran
  // over the ENTIRE raw expr text with no knowledge of quotes, so an
  // author-typed string literal like the "done" in eq(status,"done") was
  // ALSO matched as a bare identifier and — since state.done is (almost
  // always) undefined — silently zeroed out, corrupting the literal into
  // eq("done","0"). Fix: walk the expr once; a `"..."` literal is copied
  // through verbatim (escape-aware) and never scanned for identifiers
  // inside it; only identifiers OUTSIDE a string are substituted.
  function evalSafeExprSubstitute(expr, state) {
    const s = String(expr);
    let out = '', i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '"') {
        let j = i + 1, closed = false;
        while (j < s.length) {
          if (s[j] === '\\') { j += 2; continue; }
          if (s[j] === '"') { j++; closed = true; break; }
          j++;
        }
        if (!closed) return null; // unterminated string — reject, don't silently close
        out += s.slice(i, j);
        i = j;
        continue;
      }
      if (/[a-zA-Z_]/.test(c)) {
        let j = i; while (j < s.length && /[a-zA-Z0-9_]/.test(s[j])) j++;
        const word = s.slice(i, j);
        if (EVALSAFE_ALLOWLIST_WORDS.has(word)) { out += word; }
      // 2026-08-21 (Этап 2, 10-of-10 addendum) — own-property lookup only.
      // `scope[word] === undefined` also finds Object.prototype members, so an
      // author writing `constructor`, `toString` or `hasOwnProperty` reached a
      // FUNCTION here and had String(Number(fn)) === 'NaN' substituted in,
      // silently poisoning the arithmetic instead of being neutralised to 0
      // like every other unknown identifier. Own-property only closes it.
        else if (!Object.prototype.hasOwnProperty.call(state, word)) { out += '0'; }
        else {
          const v = state[word];
          out += typeof v === 'string' ? JSON.stringify(v) : String(Number(v));
        }
        i = j;
        continue;
      }
      if (/[\d\s+\-*/()%.,!=<>&|]/.test(c)) { out += c; i++; continue; }
      return null; // disallowed character outside a string
    }
    // 2026-08-21 (Этап 2, 10-of-10 addendum) — `=>` is refused. The character
    // gate legitimately allows both '=' and '>' (for '>=', '<=', '==', '!='),
    // which meant an arrow function slipped through as a pair of legal
    // characters and `(() => 1)()` evaluated. Nothing an author can express with
    // an arrow is expressible only with one, and a callable body inside an
    // expression grammar is precisely the surface this gate exists to remove.
    if (out.includes('=>')) return null;
    return out;
  }
  function _esLen(x) { return x == null ? 0 : (Array.isArray(x) || typeof x === 'string' ? x.length : String(x).length); }
  function _esEq(a, b) { return a === b; }
  function _esIncludes(a, b) { if (a == null) return false; return Array.isArray(a) ? a.includes(b) : String(a).includes(String(b)); }
  function _esLower(x) { return String(x == null ? '' : x).toLowerCase(); }
  function _esSlice(x, a, b) { return String(x == null ? '' : x).slice(a, b); }
  function _esNow() { return Math.floor(Date.now() / 1000); }
  function _esDays(n) { return Number(n) * 86400; }
  function _esHours(n) { return Number(n) * 3600; }
  function evalSafeExpr(expr, state) {
    // Safe evaluation: replace state field names with their values
    try {
      const safe = evalSafeExprSubstitute(expr, state);
      if (safe == null) return null;
      return Function('len', 'eq', 'includes', 'lower', 'slice', 'now', 'days', 'hours',
        '"use strict"; return (' + safe + ')'
      )(_esLen, _esEq, _esIncludes, _esLower, _esSlice, _esNow, _esDays, _esHours);
    } catch { return null; }
  }

  /* ── Parameter resolver ──────────────────────────────────────────────────── */

  /**
   * Resolve a parameter value from various sources.
   * paramDef = {
   *   fromWallet: 'pkh'|'pubkey'|'addr'  — from the wallet
   *   fromNode: nodeId, fromField: 'state.X'|'txRef.txid'|'entityRef'
   *   fromState: 'X'                      — from the current contract's state
   *   constant: value                     — a constant
   *   add: N                              — add to the number
   *   multiply: N                         — multiply
   * }
   */
  function resolveParam(paramDef, walletCtx, sourceNodeState, sourceNode, bc, brd) {
    if (!paramDef) return '';

    // v2 plan Фаза 0.3 fix: paramDef.fromNode names an ARBITRARY board node (cross-
    // contract data), not necessarily the contractNode passed in as `sourceNode`.
    // Resolve it here so both the new-format `node_output`/`node_state` types AND the
    // legacy fromNode/fromField branch below read from the node the author picked,
    // not silently from the current contract node. Falls back to `sourceNode` when
    // `brd` isn't available (older callers) to avoid a hard regression.
    if (paramDef.fromNode && brd?.nodes) {
      const picked = brd.nodes.find(n => n.id === paramDef.fromNode);
      if (picked) sourceNode = picked;
    }

    // By type (the new format from workflow design)
    switch (paramDef.type || paramDef._type) {
      case 'literal':    return String(paramDef.value ?? '');
      case 'wallet':     return walletCtx?.[paramDef.field] || '';
      case 'user_input': return paramDef._value || ''; // filled in by the UI
      case 'node_state': {
        const val = sourceNodeState?.[paramDef.field];
        if (val === undefined) return '';
        let n = Number(val);
        if (paramDef.add) n += paramDef.add;
        return String(isNaN(n) ? val : n);
      }
      case 'node_output': {
        const fieldPath = (paramDef.field||'txRef.txid').split('.');
        let val = sourceNode;
        for (const f of fieldPath) { val = val?.[f]; if (!val) break; }
        return String(val||'');
      }
      case 'expression': {
        try {
          const result = evalSafeExpr(paramDef.expr, { ...sourceNodeState, ...walletCtx });
          return String(result ?? '');
        } catch { return ''; }
      }
    }

    // Backwards compatibility with the old format
    if (paramDef.constant !== undefined) return String(paramDef.constant);
    if (paramDef.fromWallet) {
      switch (paramDef.fromWallet) {
        case 'pkh': return walletCtx?.pkh || '';
        case 'pubkey': return walletCtx?.pubkey || '';
        case 'addr': return walletCtx?.addr || '';
        default: return walletCtx?.[paramDef.fromWallet] || '';
      }
    }
    if (paramDef.fromState) {
      const val = sourceNodeState?.[paramDef.fromState];
      if (val === undefined) return '';
      let n = Number(val);
      if (paramDef.add) n += paramDef.add;
      return String(isNaN(n) ? val : n);
    }
    if (paramDef.fromNode && paramDef.fromField) {
      const fieldPath = paramDef.fromField.split('.');
      let val = sourceNode;
      for (const f of fieldPath) { val = val?.[f]; if (!val) break; }
      if (!val) return '';
      let n = Number(val);
      if (paramDef.add) n += paramDef.add;
      return String(isNaN(n) ? val : n);
    }
    return '';
  }

  /* ── Workflow step executor ──────────────────────────────────────────────── */

  /**
   * Main function: execute a workflow step.
   * Checks conditions → resolves parameters → adds to the Outbox.
   */
  async function executeWorkflowStep(node, brd, bc) {
    let spec;
    try { spec = JSON.parse(node.actionSpec || '{}'); } catch { return { executed: false, reason: 'invalid actionSpec JSON' }; }
    const validKinds = ['contract_call', 'contract_deploy', 'sc_cond'];
    if (!validKinds.includes(spec.kind)) return { executed: false, reason: 'not a contract workflow node' };

    // Find the contract node and its state
    const contractNode = spec.contractNodeId ? brd.nodes.find(n => n.id === spec.contractNodeId) : null;
    const contractName = spec.contractName || contractNode?._contractName || '';

    // W30/W33 batch (workflow-money-access-batch-2026-07-22.md) — real bug found:
    // this function's validKinds has ALWAYS included 'contract_deploy' (mindmap.js's
    // compile-time isDeploy special-case explicitly documents that a deploy step
    // "has no EXISTING instance to reference (that's the whole point: it CREATES
    // one)"), but nothing below this point ever special-cased spec.kind ===
    // 'contract_deploy' — every deploy step fell straight through the
    // contract_call/sc_cond intent-building logic further down, which requires an
    // instanceTxid (deploy has none) and a methodName (deploy has none), producing
    // a nonsensical 'scrypt_call_intent' SC|I breadcrumb referencing a
    // never-existing instance/method instead of ever actually deploying anything.
    // A workflow-authored contract_deploy step could therefore NEVER have
    // broadcast a real contract deploy, ever, since the kind was introduced.
    // Fixed by mirroring contracts.js's own deployContract() pure-function path
    // (getRecipe/buildInitialState/buildDeployIndex all already live on the
    // shared window.bc_scrypt_lib — no DOM/form dependency) — recipe defaults
    // (wallet-aware) fill any constructor/state field not explicitly given via
    // an (optional, currently JSON-only — no dedicated authoring UI yet)
    // spec.constructorParams.
    if (spec.kind === 'contract_deploy') {
      if (!contractName) return { executed: false, reason: 'contract_deploy: set "contractName" in Action Spec' };
      await ensureAdapter(contractName, spec.f2Template);
      const adapter = getAdapter(contractName);
      if (!adapter) return { executed: false, reason: `contract_deploy: adapter "${contractName}" not installed/found` };
      if (!bc?.outbox) return { executed: false, reason: 'bc.outbox not available' };
      const lib = window.bc_scrypt_lib;
      const walletCtx = getWalletCtx(bc);
      // C2 (flows-contract-chains-fix-plan) — canon is spec.paramMapping, the
      // same {type:'literal'|'wallet'|'node_state'|'node_output'|'expression'}
      // shape contract_call already uses (resolved the same way, via
      // resolveParam). A key prefixed "state." mirrors server.mjs's own split
      // (paramMapping 'state.X' → initialState, everything else → ctorArgs,
      // server.mjs:2186-2189) — buildInitialState here takes ONE flat values
      // object (recipe.deployFields already tags each named field as ctor- or
      // state-sourced), so the prefix only matters as a wire convention shared
      // with the headless engine; it's stripped before the flat lookup.
      // spec.constructorParams (a plain {field:value} object, no paramMapping
      // indirection) remains a read-only legacy synonym for boards authored
      // before this session.
      let deployValues = spec.constructorParams || {};
      const deployParamMapping = (spec.paramMapping && typeof spec.paramMapping === 'object') ? spec.paramMapping : null;
      if (deployParamMapping && Object.keys(deployParamMapping).length) {
        deployValues = {};
        for (const [rawKey, paramDef] of Object.entries(deployParamMapping)) {
          const key = rawKey.startsWith('state.') ? rawKey.slice(6) : rawKey;
          deployValues[key] = resolveParam(paramDef, walletCtx, null, null, bc, brd);
        }
      }
      let initState, lockingScript;
      try {
        initState = lib?.buildInitialState
          ? lib.buildInitialState(adapter, contractName, deployValues, walletCtx)
          : null;
        if (!initState) return { executed: false, reason: 'contract_deploy: bc_scrypt_lib.buildInitialState unavailable' };
        lockingScript = adapter.createLockingScript(initState);
      } catch (e) {
        return { executed: false, reason: 'contract_deploy: failed to build locking script: ' + (e?.message || e) };
      }
      if (!/^[0-9a-f]+$/i.test(lockingScript) || lockingScript.length % 2 !== 0) {
        return { executed: false, reason: 'contract_deploy: locking script still has unresolved constructor placeholders — set spec.paramMapping (or the legacy spec.constructorParams) for this adapter' };
      }
      const index = lib?.buildDeployIndex
        ? lib.buildDeployIndex({ adapter, contractName, ownerPkh: walletCtx.pkh, initState, lockingScriptHex: lockingScript, boardId: brd.id, nodeId: node.id })
        : null;
      if (!index) return { executed: false, reason: 'contract_deploy: bc_scrypt_lib.buildDeployIndex unavailable' };
      const instanceSats = Math.max(1, Math.round(Number(spec.fundSats) || 1));
      const deployDraft = {
        type: 'scrypt_deploy',
        label: `Deploy ${contractName} (workflow)`,
        record: index.record,
        anchors: index.anchors,
        contract: contractName,
        initState,
        lockingScriptHex: lockingScript,
        satoshis: instanceSats,
        sats: instanceSats,
        source: 'v3-contract-workflow',
        meta: {
          nodeId: node.id, boardId: brd.id, contractName,
          templateId: index.templateId, instanceId: index.instanceId, stateHash: index.stateHash,
          contractVout: 0, protocol: 'SC|D|1',
          // A2 (flows-contract-chains-fix-plan) — "where does the created
          // instance get bound to". Empty spec.contractNodeId means bind to
          // this workflow node itself (it's a node too; executeWorkflowStep
          // reads contractNode?.txRef?.txid off any node). shell.js's
          // scrypt_deploy branch calls bc.mindmap.bindInstance with this once
          // the deploy is actually sent.
          bindNodeId: spec.contractNodeId || node.id,
        },
      };
      const addedDeploy = bc.outbox.addDraft(deployDraft);
      node._wfStatus = 'executed';
      node._wfExecutedAt = Date.now();
      node._wfDraftKind = 'deploy';
      node.updatedAt = brd.updatedAt = Date.now();
      return { executed: true, status: 'executed', draftKind: 'deploy', draftId: addedDeploy?.id || null };
    }

    let instanceTxid = spec.instanceTxid || contractNode?.txRef?.txid || contractNode?.entityRef || '';

    // Get the contract's current state
    let contractState = null, contractTemplateBindings = {}, txStatus = null;
    if (instanceTxid && bc?.v2data) {
      try {
        const tx = await bc.v2data.fetchTx(instanceTxid);
        if (tx) {
          txStatus = {
            confirmations: tx.confirmations || 0,
            blockHeight: tx.blockheight,
            satoshis: Math.round(Number(tx?.vout?.[0]?.value || 0) * 1e8) || Number(tx?.outputs?.[0]?.satoshis || 0) || 0,
          };
          const locking = tx.vout?.[0]?.scriptPubKey?.hex || '';
          const adapter = getAdapter(contractName);
          if (adapter && locking) {
            contractState = adapter.decodeState(locking);
            contractTemplateBindings = window.bc_scrypt_lib?.extractTemplateBindings?.(adapter, locking) || {};
          }
        }
      } catch {}
    }

    // Block height (3 min cache) + board for node_status / tx_status(nodeRef) conditions
    const chainCtx = { blockHeight: await fetchChainHeight(), _board: brd };

    // Prefetch verified signature sets for doc_sig conditions (evaluator is sync)
    const docSigConds = (spec.conditions || []).filter(c => c?.type === 'doc_sig' && c.docHash);
    if (docSigConds.length && bc?.v2data) {
      chainCtx.docSigs = {};
      for (const c of docSigConds) {
        const key = String(c.docHash).toLowerCase();
        if (!(key in chainCtx.docSigs)) chainCtx.docSigs[key] = await fetchDocSigs(key, bc);
      }
    }

    // Evaluate all conditions
    const conditions = spec.conditions || [];
    const condResults = conditions.map(cond => ({
      cond,
      result: evaluateCondition(cond, contractState, txStatus, chainCtx),
    }));

    const allPass = condResults.every(c => c.result.pass === true);
    const anyFail = condResults.some(c => c.result.pass === false);
    const anyUnknown = condResults.some(c => c.result.pass === null);

    if (!allPass) {
      const failReasons = condResults.filter(c => c.result.pass !== true).map(c => c.result.reason);
      return {
        executed: false,
        status: anyFail ? 'blocked' : 'unknown',
        reason: failReasons.join('; '),
        condResults,
      };
    }

    // Collect auto-conditions from the incoming link kinds
    const autoConditions = getAutoConditionsFromLinks(node, brd);
    const allConditions = [...autoConditions, ...conditions];
    const allCondResults = allConditions.map(cond => ({
      cond,
      result: evaluateCondition(cond, contractState, txStatus, chainCtx),
    }));

    if (!allCondResults.every(c => c.result.pass !== false)) {
      const failReasons = allCondResults.filter(c => c.result.pass === false).map(c => c.result.reason);
      return { executed: false, status: 'blocked', reason: failReasons.join('; '), condResults: allCondResults };
    }

    // Resolve parameters (including node_output from sends_on links)
    const walletCtx = getWalletCtx(bc);
    const paramMapping = spec.paramMapping || {};
    const resolvedParams = {};

    // Auto-parameters from sends_on links: previous step's txid → contractUtxo
    const sendsOnLinks = (brd.links||[]).filter(l => l.toId === node.id && l.kind === 'sends_on');
    if (sendsOnLinks.length && !spec.contractNodeId) {
      const fromNode = brd.nodes.find(n => n.id === sendsOnLinks[0]?.fromId);
      if (fromNode?.txRef?.txid && !spec.instanceTxid) {
        instanceTxid = fromNode.txRef.txid;
      }
    }

    for (const [paramName, paramDef] of Object.entries(paramMapping)) {
      resolvedParams[paramName] = resolveParam(paramDef, walletCtx, contractState, contractNode, bc, brd);
    }

    // Add to the Outbox
    if (!bc?.outbox) return { executed: false, reason: 'bc.outbox not available' };

    const adapter = getAdapter(contractName);
    const actionKind = adapter?.ACTIONS?.[spec.methodName?.toUpperCase()] ?? spec.actionKind ?? 0;
    const preflight = window.bc_scrypt_lib?.preflightMethod?.({
      adapter,
      contractName,
      method: spec.methodName,
      state: contractState,
      templateBindings: contractTemplateBindings,
      walletCtx,
    }) || null;

    // ── Choosing the execution mode: real spend (beta executor) or SC|I intent ──
    // B1 (flows-contract-chains-fix-plan) — canon dictionary is intent|auto|
    // cosign (what the Flows panel writes, mindmap.js's mm-cc-execmode select).
    // 'spend' was this file's OWN legacy toggle value (the CWF-panel's
    // Intent/Real-spend buttons below, :1070/:1299/:1303) — kept as a synonym
    // on READ so old boards/that toggle keep working, but 'auto' (what the
    // Flows panel actually writes) used to collapse to intent here since
    // nothing checked for it.
    // spec.executeMode === 'auto'/'spend' → try to create a spend-draft, which
    // the shell/autoprocess delegate to bc_scrypt_lib.executeDraft
    // (plannedActionKind 'scrypt_contract_action' — the same path as the
    // Spend Beta button in the inspector).
    const lib = window.bc_scrypt_lib;
    const wantSpend = spec.executeMode === 'auto' || spec.executeMode === 'spend';
    let spendFallback = '';
    let canSpend = false;
    if (wantSpend) {
      const supports = !!lib?.supportsSpendExecutor?.(adapter, contractName, spec.methodName);
      const wifOk    = !!walletCtx?.wif;
      const yoursOk  = bc?.wallet?.mode === 'yours' && !!lib?.supportsYoursSpendExecutor?.(adapter, contractName, spec.methodName);
      const blockers = preflight?.blockers || [];
      if (!supports)                    spendFallback = `no beta executor for ${contractName}.${spec.methodName}()`;
      else if (!wifOk && !yoursOk)      spendFallback = 'wallet cannot sign this spend route';
      else if (blockers.length)         spendFallback = 'preflight blockers: ' + blockers.join('; ');
      else if (!instanceTxid)           spendFallback = 'no contract instance UTXO (instanceTxid)';
      else canSpend = true;
    }

    let draft = null;
    if (canSpend) {
      try {
        draft = lib.createSpendDraft({
          adapter,
          contractName,
          method: spec.methodName,
          params: resolvedParams,
          instanceTxid,
          contractUtxo: { txid: instanceTxid, vout: 0, satoshis: txStatus?.satoshis || 1 },
          actorPkh: walletCtx?.pkh || '',
          boardId: brd.id,
          nodeId: node.id,
          meta: {
            nodeId: node.id, boardId: brd.id,
            source: 'v3-contract-workflow',
            templateBindings: contractTemplateBindings,
            preflight,
            participation: preflight?.participation || null,
            requiresProofs: preflight?.requiresProofs || [],
            spendBlockers: preflight?.blockers || [],
          },
          label: `${contractName}.${spec.methodName}() spend (workflow)`,
        });
      } catch (e) {
        spendFallback = 'createSpendDraft failed: ' + (e?.message || e);
        canSpend = false;
      }
    }
    if (!draft) {
      draft = {
        type: 'scrypt_call',
        label: `${contractName}.${spec.methodName}() intent`,
        contract: contractName,
        method: spec.methodName,
        actionKind,
        contractUtxo: instanceTxid ? { txid: instanceTxid, vout: 0, satoshis: txStatus?.satoshis || 1 } : null,
        params: resolvedParams,
        source: 'v3-contract-workflow',
        plannedActionKind: 'scrypt_call_intent',
        meta: {
          nodeId: node.id, boardId: brd.id, contractName, methodName: spec.methodName,
          indexOnly: true,
          templateBindings: contractTemplateBindings,
          preflight,
          participation: preflight?.participation || null,
          requiresProofs: preflight?.requiresProofs || [],
          spendBlockers: preflight?.blockers || [],
          ...(spendFallback ? { spendFallback } : {}),
        },
      };
      const idx = lib?.buildCallIndex?.({
        adapter,
        contractName,
        method: spec.methodName,
        actorPkh: walletCtx?.pkh || '',
        instanceTxid: instanceTxid || '',
        params: resolvedParams,
        boardId: brd.id,
        nodeId: node.id,
      });
      if (idx) {
        draft.record = idx.record;
        draft.anchors = idx.anchors;
        draft.meta = { ...draft.meta, templateId: idx.templateId, instanceId: idx.instanceId, paramHash: idx.paramHash };
      }
    }

    const added = bc.outbox.addDraft(draft);

    // Update the node status
    node._wfStatus = 'executed';
    node._wfExecutedAt = Date.now();
    node._wfDraftKind = canSpend ? 'spend' : 'intent';
    node.updatedAt = brd.updatedAt = Date.now();

    return {
      executed: true, status: 'executed', condResults, resolvedParams,
      draftKind: canSpend ? 'spend' : 'intent',
      // v2 plan Фаза 2.2: the caller (shell.js _materializeContractStep) needs
      // this to link a bundle's deferred contract_step placeholder to the real
      // draft this call just queued (meta.materializedFrom).
      draftId: added?.id || null,
      ...(spendFallback ? { spendFallback } : {}),
    };
  }

  /* ── Helpers ─────────────────────────────────────────────────────────────── */

  function getAdapter(contractName) {
    const adapters = window.BitClawScryptAdapters || {};
    return adapters[contractName] ||
      Object.values(adapters).find(a =>
        a.CONTRACT?.toLowerCase().replace(/[^a-z]/g,'') === (contractName||'').toLowerCase().replace(/[^a-z]/g,'')
      );
  }

  // v2 plan Фаза 6 ("ensureAdapter(contractName) — нужен shell'у (2.2), Step-
  // вкладке, compile-диалогу"): a Promise-based sibling of mindmap.js's inline
  // adapter <script> loader (mindmap.js ~7698, "Auto-load the adapter if not
  // loaded") — same candidate-URL list, but awaitable, so callers with no DOM
  // dependency of their own (shell.js's state-wait evaluator, Фаза 2.4;
  // _materializeContractStep, Фаза 2.2) can `await` an adapter instead of
  // polling for a renderRight() callback. mindmap.js's own copy is NOT
  // migrated to call this yet — deliberately left alone (it works, and this
  // pass's job is to unblock 2.2/2.4, not risk regressing the Contract State
  // Explorer tab) — consolidating both onto this one helper is Phase 6 UI work.
  const _adapterLoadPromises = {};
  async function ensureAdapter(contractName, f2Template) {
    // G8 (2026-10-01 review): an F2 TEMPLATE contract is rebuilt from the identity the step carries — there is no CDN
    // file for it, and the rebuild proves the bytes (a loaded adapter with different bytes is refused).
    if (contractName && f2Template && window.bc_scrypt_lib?.ensureF2AdapterFromIdentity) {
      try { await window.bc_scrypt_lib.ensureF2AdapterFromIdentity(contractName, f2Template); return getAdapter(contractName); }
      catch (e) { console.warn('[contract-workflow] F2 rebuild of ' + contractName + ' failed: ' + (e?.message || e)); return null; }
    }
    const existing = getAdapter(contractName);
    if (existing) return existing;
    if (!contractName) return null;
    if (_adapterLoadPromises[contractName]) return _adapterLoadPromises[contractName];
    const canonicalContractName = String(contractName).replace(/[^a-z0-9]/gi, '').toLowerCase() === 'perceptron2' ? 'perceptron' : contractName;
    const slug = canonicalContractName.toLowerCase().replace(/[^a-z0-9]/g, '-');
    const candidates = [
      `/modules/scrypt-adapters2/${slug}-adapter.js`,
      `/modules/scrypt-adapters2/${canonicalContractName}-adapter.js`,
      `/modules/scrypt-adapters/${slug}-adapter.js`,
      `/modules/scrypt-adapters/${canonicalContractName}-adapter.js`,
    ];
    const tryLoad = (src, ver) => new Promise((res) => {
      if (typeof document === 'undefined') { res(false); return; }
      if (document.querySelector(`script[src^="${src}"]`)) { res(getAdapter(contractName) ? true : false); return; }
      const s = document.createElement('script');
      s.src = src + (ver || ''); s.onload = () => res(true); s.onerror = () => res(false);
      document.head.appendChild(s);
    });
    // __bcModVer (core.js): skip candidates the dir manifest doesn't list
    // (probing a missing adapter 404s as text/html and sprays "Refused to
    // execute" console errors), and ?v=-cache-bust the ones it does list —
    // /modules/*.js is immutable-cached, a bare URL pins a year-stale copy.
    // Helper/manifest unavailable → probe bare, old behavior.
    const ver = (src) => (typeof window !== 'undefined' && window.__bcModVer
      ? Promise.resolve(window.__bcModVer(src)).catch(() => '') : Promise.resolve(''));
    _adapterLoadPromises[contractName] = candidates
      .reduce((p, src) => p.then(ok => ok ? true : ver(src).then(v => (v === null ? false : tryLoad(src, v)))), Promise.resolve(false))
      .then(() => getAdapter(contractName))
      .catch(() => null);
    return _adapterLoadPromises[contractName];
  }

  function getWalletCtx(bc) {
    const addr = bc?.wallet?.getAddress?.() || '';
    const wif  = bc?.wallet?.getWif?.() || '';
    let pkh = '';
    let pubkey = bc?.wallet?.getPubKey?.() || bc?.wallet?.getPublicKey?.() || '';
    if (addr) {
      try {
        const b58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
        let n = 0n;
        for (const c of addr) n = n * 58n + BigInt(b58.indexOf(c));
        pkh = n.toString(16).padStart(50,'0').slice(2,42);
      } catch {}
    }
    if (!pubkey && wif && window.bsv?.PrivateKey) {
      // Same bug class as contracts-token-executor-fromwif-bug.md's C9 /
      // contracts.js's walletContext() fix (2026-07-21): window.bsv always
      // resolves to the modern @bsv/sdk build here, not classic-lib bsv 1.5.x —
      // it has no .fromWIF (only lowercase .fromWif) and PrivateKey has no
      // .publicKey property (only .toPublicKey()). The classic-shape call below
      // always threw into this catch, silently leaving pubkey empty for every
      // WIF-mode user of this function — found live-testing W33 (contract_deploy
      // workflow step), same latent bug, never ported to this copy.
      try { pubkey = window.bsv.PrivateKey.fromWif(wif).toPublicKey().toString(); } catch {}
    }
    pubkey = String(pubkey || '').replace(/^0x/i, '').toLowerCase();
    return { addr, pkh, pubkey, wif };
  }

  /* ── Presets for common contract workflow patterns ────────────────────────── */

  const CONTRACT_WORKFLOW_PRESETS = {
    // DeFi
    crowdfund_donate: {
      label: '💰 Donate to Campaign',
      contractName: 'CrowdfundReplay',
      methodName: 'donate',
      conditions: [
        { type: 'state_check', field: 'deadline', op: '>', value: '${now}' },
      ],
      paramMapping: {
        donator: { fromWallet: 'pubkey' },
        amount:  { constant: 1000 },
      },
    },
    crowdfund_collect: {
      label: '✅ Collect Crowdfund',
      contractName: 'CrowdfundReplay',
      methodName: 'collect',
      conditions: [
        { type: 'chain_height', op: '>', value: '${deadline}' },
        { type: 'state_check', field: 'total', op: '>=', value: '${target}' },
      ],
      paramMapping: { sig: { fromWallet: 'sig' } },
    },
    auction_bid: {
      label: '🔨 Place Bid',
      contractName: 'Auction',
      methodName: 'bid',
      conditions: [
        { type: 'chain_height', op: '<', value: '${auctionDeadline}' },
      ],
      paramMapping: {
        bidder: { fromWallet: 'pkh' },
        bid:    { fromState: 'contractPrice', add: 100 },
      },
    },
    auction_close: {
      label: '🔒 Close Auction',
      contractName: 'Auction',
      methodName: 'close',
      conditions: [
        { type: 'chain_height', op: '>=', value: '${auctionDeadline}' },
      ],
      paramMapping: { sig: { fromWallet: 'sig' } },
    },
    multisig_sign: {
      label: '✍️ Sign MultiSig',
      contractName: 'StatefulMultiSig',
      methodName: 'sign',
      conditions: [
        { type: 'state_check', field: 'signed', op: 'includes', value: 'false' },
      ],
      paramMapping: {
        sig:    { fromWallet: 'sig' },
        pubKey: { fromWallet: 'pubkey' },
      },
    },
    counter_increment: {
      label: '🔢 Increment Counter',
      contractName: 'Counter',
      methodName: 'incrementOnChain',
      conditions: [
        { type: 'tx_status', minConf: 1 },
      ],
      paramMapping: {},
    },
    ordinal_bid: {
      label: '🖼 Bid on Ordinal',
      contractName: 'OrdinalLock',
      methodName: 'purchase',
      conditions: [
        { type: 'tx_status', minConf: 0 },
      ],
      paramMapping: {
        sig:    { fromWallet: 'sig' },
        pubKey: { fromWallet: 'pubkey' },
      },
    },
  };

  /* ── Inspector panel for contract_call workflow nodes ───────────────────── */

  function renderContractWorkflowPanel(el, node, brd, bc) {
    let spec;
    try { spec = JSON.parse(node.actionSpec || '{}'); } catch { spec = {}; }

    const contractName = spec.contractName || node._contractName || '?';
    const methodName   = spec.methodName || '?';
    const conditions   = spec.conditions || [];
    const paramMapping = spec.paramMapping || {};
    const status       = node._wfStatus || 'unknown';
    const adapter      = getAdapter(contractName);
    const methods      = adapter?.METHODS || {};
    const methodDef    = methods[methodName] || null;
    const actions      = adapter?.ACTIONS || {};

    const statusLabels = {
      ready:    { icon: '●', text: 'Ready to execute',    cls: 'ready'    },
      blocked:  { icon: '●', text: 'Conditions not met',  cls: 'blocked'  },
      executed: { icon: '●', text: 'Step executed',       cls: 'executed' },
      unknown:  { icon: '○', text: 'Status unknown',      cls: 'unknown'  },
    };
    const sl = statusLabels[status] || statusLabels.unknown;

    // Availability of the real-spend route for the current method/wallet
    const lib = window.bc_scrypt_lib;
    const wCtx = getWalletCtx(bc);
    const spendSupported = !!lib?.supportsSpendExecutor?.(adapter, contractName, methodName);
    const spendSignable  = !!wCtx.wif || (bc?.wallet?.mode === 'yours' && !!lib?.supportsYoursSpendExecutor?.(adapter, contractName, methodName));
    const spendAvailable = spendSupported && spendSignable;
    // B1 (flows-contract-chains-fix-plan) — canon dictionary is intent|auto|
    // cosign; 'spend' read as a synonym so boards/state this panel already
    // wrote before this session keep displaying correctly.
    const executeMode = (spec.executeMode === 'auto' || spec.executeMode === 'spend') && spendAvailable ? 'auto' : 'intent';
    const spendHint = !spendSupported
      ? `No beta executor for ${contractName}.${methodName}() — intent only`
      : !spendSignable
        ? 'Current wallet cannot sign this route (WIF or supported Yours route required)'
        : 'Real on-chain method call via beta executor';

    const presetOptions = Object.entries(CONTRACT_WORKFLOW_PRESETS)
      .filter(([,p]) => !contractName || p.contractName === contractName)
      .map(([key,p]) => `<option value="${key}">${p.label}</option>`)
      .join('');

    // Board-local pickers: the board's contract nodes + methods/fields from the adapter (no network)
    const contractNodes  = (brd?.nodes || []).filter(n => n.id !== node.id && (n.type === 'contract' || n._contractName));
    const methodNames    = Object.keys(methods || {});
    const statePropNames = (adapter?.STATE_PROPS || []).map(p => p.name);

    el.innerHTML = `
      <div class="mm-cwf-wrap">

        <!-- Status -->
        <div class="mm-cwf-status ${sl.cls}">
          <div class="mm-cwf-dot ${sl.cls}"></div>
          <div>
            <div style="font-size:11px;font-weight:700;color:var(--c-text)">${sl.text}</div>
            <div style="font-size:10px;color:var(--c-text3)">${contractName}.${methodName}()
              ${actions[methodName?.toUpperCase()]!==undefined ? ' · action '+actions[methodName.toUpperCase()] : ''}
            </div>
          </div>
        </div>

        <!-- Contract binding: board-local picker instead of manual JSON -->
        <div class="mm-cwf-section">
          <div class="mm-cwf-title">⛓ Binding</div>
          <select class="mm-inp" id="cwf-bind-node" style="width:100%;font-size:10px;padding:4px 6px">
            <option value="">— contract node on this board —</option>
            ${contractNodes.map(n => `<option value="${esc(n.id)}" ${spec.contractNodeId === n.id ? 'selected' : ''}>${esc(n.title)} (${esc(n._contractName || '?')})</option>`).join('')}
          </select>
          <div style="display:flex;gap:4px;margin-top:4px">
            ${methodNames.length ? `
            <select class="mm-inp" id="cwf-bind-method" style="flex:1;font-size:10px;padding:4px 6px">
              <option value="">— method —</option>
              ${methodNames.map(m => `<option value="${esc(m)}" ${m === methodName ? 'selected' : ''}>${esc(m)}()</option>`).join('')}
            </select>` : `
            <input class="mm-inp" id="cwf-bind-method-inp" placeholder="method name" value="${esc(spec.methodName || '')}" style="flex:1;font-size:10px;padding:4px 6px">`}
          </div>
          ${!contractNodes.length ? '<div style="font-size:9px;color:var(--c-text3);margin-top:3px">No contract nodes on board yet — add one via ⛓ Contracts → MindMap or Discover → ⛓ sCrypt.</div>' : ''}
        </div>

        <!-- Quick presets -->
        ${presetOptions ? `
        <div class="mm-cwf-section">
          <div class="mm-cwf-title">⚡ Presets</div>
          <div style="display:flex;gap:5px">
            <select class="mm-inp" id="cwf-preset-sel" style="flex:1;font-size:10px;padding:4px 6px">
              <option value="">— Apply preset —</option>
              ${presetOptions}
            </select>
            <button class="mm-ab sec" id="cwf-apply-preset" style="font-size:10px">Apply</button>
          </div>
        </div>` : ''}

        <!-- Conditions -->
        <div class="mm-cwf-section">
          <div class="mm-cwf-title">🔒 Conditions (${conditions.length})
            <button class="mm-ab sec" id="cwf-add-cond" style="font-size:9px;padding:1px 6px;margin-left:auto">+ Add</button>
          </div>
          ${conditions.length ? `
          <div class="mm-cwf-cond-list">
            ${conditions.map((c,i) => {
              const icons = { state_check:'📊', computed:'🧮', tx_status:'⛓', chain_height:'📦', node_status:'🔗', doc_sig:'✍️' };
              const icon = icons[c.type] || '?';
              const desc = formatCondition(c);
              return `<div class="mm-cwf-cond-row">
                <span class="mm-cwf-cond-icon">${icon}</span>
                <span class="mm-cwf-cond-text">${esc(desc)}</span>
                <span class="mm-cwf-cond-result unknown">?</span>
                <span style="cursor:pointer;color:var(--c-text3);padding:0 4px" data-rm-cond="${i}">✕</span>
              </div>`;
            }).join('')}
          </div>` : '<div style="font-size:10px;color:var(--c-text3)">No conditions — always executes</div>'}
          <!-- Add condition form -->
          <div id="cwf-cond-form" style="display:none;margin-top:6px;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:5px;padding:8px">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:5px">
              <select class="mm-inp" id="cwf-cond-type" style="font-size:10px;padding:3px 5px">
                <option value="state_check">📊 state_check</option>
                <option value="computed">🧮 computed</option>
                <option value="tx_status">⛓ tx_status</option>
                <option value="chain_height">📦 chain_height</option>
              </select>
              <select class="mm-inp" id="cwf-cond-op" style="font-size:10px;padding:3px 5px">
                <option>>= (gte)</option><option><= (lte)</option>
                <option>> (gt)</option><option>< (lt)</option>
                <option>=== (eq)</option><option>!== (neq)</option>
              </select>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px">
              <input class="mm-inp" id="cwf-cond-field" list="cwf-cond-fdl" placeholder="field / expr" style="font-size:10px;padding:3px 5px">
              ${statePropNames.length ? `<datalist id="cwf-cond-fdl">${statePropNames.map(f => `<option value="${esc(f)}">`).join('')}</datalist>` : ''}
              <input class="mm-inp" id="cwf-cond-value" placeholder="value" style="font-size:10px;padding:3px 5px">
            </div>
            <button class="mm-ab sec" id="cwf-save-cond" style="font-size:10px;margin-top:5px;width:100%">Save Condition</button>
          </div>
        </div>

        <!-- Parameter mapping -->
        <div class="mm-cwf-section">
          <div class="mm-cwf-title">📤 Parameters</div>
          ${methodDef?.params?.filter(p=>!p.name.startsWith('__')).map(p => {
            const mapping = paramMapping[p.name];
            const source  = mapping ? formatParamSource(mapping) : 'manual';
            return `<div class="mm-cwf-param-row">
              <span class="mm-cwf-param-name">${esc(p.name)}</span>
              <span class="mm-cwf-param-source">${esc(source)}</span>
              <span class="mm-cwf-param-val">${esc(resolveParamPreview(mapping))}</span>
              <button class="mm-ab sm" data-edit-param="${esc(p.name)}" style="font-size:9px;padding:1px 5px;flex-shrink:0">Edit</button>
            </div>`;
          }).join('') || '<div style="font-size:10px;color:var(--c-text3)">No params ('+methodName+'() takes none)</div>'}
        </div>

        <!-- Execution mode -->
        <div class="mm-cwf-section">
          <div class="mm-cwf-title">🚀 Execution mode</div>
          <div style="display:flex;gap:4px">
            <button class="mm-ab ${executeMode==='intent'?'pri':'sec'}" id="cwf-mode-intent" style="flex:1;font-size:10px" title="SC|I breadcrumb — plan/intent, the contract is not spent">📋 Intent</button>
            <button class="mm-ab ${executeMode==='auto'?'pri':'sec'}" id="cwf-mode-spend" style="flex:1;font-size:10px;${spendAvailable?'':'opacity:.55;cursor:not-allowed'}" ${spendAvailable?'':'disabled'} title="${esc(spendHint)}">⚡ Real spend</button>
          </div>
          <div style="font-size:9px;color:${spendAvailable?'var(--c-text3)':'#f59e0b'};margin-top:3px;line-height:1.4">${esc(executeMode==='auto' ? 'Real spend: the contract will be spent on-chain via the beta executor.' : spendHint)}</div>
        </div>

        <!-- Execute -->
        <div style="display:flex;gap:5px;margin-top:8px">
          <button class="mm-ab pri" id="cwf-check-cond" style="flex:1;font-size:10px">🔍 Check Conditions</button>
          <button class="mm-ab pri" id="cwf-execute" style="flex:1;font-size:10px;background:rgba(167,139,250,.8)">▶ Execute → Outbox</button>
        </div>
        <!-- Co-build bridge (S4, contracts_cobuild_plan.md): hand off to a live
             Contracts co-build session pre-filled with this node's literal param
             mappings, instead of editing paramMapping solo. -->
        ${contractName && contractName !== '?' && methodName && methodName !== '?' ? `
        <button class="mm-ab sec" id="cwf-cobuild" style="width:100%;margin-top:5px;font-size:10px" title="Fill this method's params together with another wallet, live, in Contracts">🤝 Co-build this call</button>` : ''}
        <div style="margin-top:5px">
          <label style="display:flex;align-items:center;gap:5px;font-size:10px;color:var(--c-text2);cursor:pointer">
            <input type="checkbox" id="cwf-auto-exec" ${spec.autoExecute?'checked':''}> Auto-execute when conditions pass
          </label>
        </div>

        <div id="cwf-result" style="margin-top:6px;font-size:10px;display:none"></div>
      </div>`;

    bindPanelEvents(el, node, brd, bc, spec, conditions, paramMapping);
  }

  function bindPanelEvents(el, node, brd, bc, spec, conditions, paramMapping) {
    const updateSpec = (updates) => {
      Object.assign(spec, updates);
      node.actionSpec = JSON.stringify(spec, null, 2);
      node.updatedAt = brd.updatedAt = Date.now();
      // Persisted via the mindmap module's hook (see window.__mmSaveBoards in v3-mindmap.js)
      if (typeof window.__mmSaveBoards === 'function') window.__mmSaveBoards();
    };

    // Contract binding: selecting a board contract node → contractNodeId + contractName
    el.querySelector('#cwf-bind-node')?.addEventListener('change', e => {
      const target = (brd?.nodes || []).find(x => x.id === e.target.value);
      updateSpec({
        contractNodeId: e.target.value || undefined,
        contractName: target?._contractName || spec.contractName || '',
      });
      if (typeof renderRight === 'function') renderRight();
    });
    el.querySelector('#cwf-bind-method')?.addEventListener('change', e => {
      updateSpec({ methodName: e.target.value });
      if (typeof renderRight === 'function') renderRight();
    });
    el.querySelector('#cwf-bind-method-inp')?.addEventListener('change', e => {
      updateSpec({ methodName: e.target.value.trim() });
    });

    // Apply preset
    el.querySelector('#cwf-apply-preset')?.addEventListener('click', () => {
      const key = el.querySelector('#cwf-preset-sel')?.value;
      if (!key) return;
      const preset = CONTRACT_WORKFLOW_PRESETS[key];
      if (!preset) return;
      updateSpec({
        contractName: preset.contractName,
        methodName: preset.methodName,
        conditions: preset.conditions,
        paramMapping: preset.paramMapping,
      });
      node.title = preset.label;
      if (typeof renderRight === 'function') renderRight();
    });

    // Toggle add condition form
    el.querySelector('#cwf-add-cond')?.addEventListener('click', () => {
      const form = el.querySelector('#cwf-cond-form');
      form.style.display = form.style.display === 'none' ? 'block' : 'none';
    });

    // Save condition
    el.querySelector('#cwf-save-cond')?.addEventListener('click', () => {
      const type  = el.querySelector('#cwf-cond-type')?.value || 'state_check';
      const op    = el.querySelector('#cwf-cond-op')?.value?.split(' ')[0] || '>=';
      const field = el.querySelector('#cwf-cond-field')?.value.trim() || '';
      const value = el.querySelector('#cwf-cond-value')?.value.trim() || '';
      if (!field) return;
      conditions.push({ type, field, op, value: isNaN(Number(value)) ? value : Number(value) });
      updateSpec({ conditions });
      if (typeof renderRight === 'function') renderRight();
    });

    // Remove condition
    el.querySelectorAll('[data-rm-cond]').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = parseInt(btn.dataset.rmCond);
        conditions.splice(i, 1);
        updateSpec({ conditions });
        if (typeof renderRight === 'function') renderRight();
      });
    });

    // Auto-execute toggle
    el.querySelector('#cwf-auto-exec')?.addEventListener('change', e => {
      updateSpec({ autoExecute: e.target.checked });
    });

    // Execution mode: intent (SC|I breadcrumb) vs real spend (beta executor)
    el.querySelector('#cwf-mode-intent')?.addEventListener('click', () => {
      updateSpec({ executeMode: 'intent' });
      if (typeof renderRight === 'function') renderRight();
    });
    el.querySelector('#cwf-mode-spend')?.addEventListener('click', () => {
      // B1 (flows-contract-chains-fix-plan) — write the canon 'auto' value
      // (what the Flows panel's mm-cc-execmode select also writes), not the
      // legacy 'spend' synonym.
      updateSpec({ executeMode: 'auto' });
      if (typeof renderRight === 'function') renderRight();
    });

    // Check conditions
    el.querySelector('#cwf-check-cond')?.addEventListener('click', async () => {
      const result = el.querySelector('#cwf-result');
      result.style.display = 'block';
      result.innerHTML = '⟳ Checking…';
      const res = await executeWorkflowStep(node, brd, bc);
      if (res.executed) {
        result.innerHTML = '<span style="color:#22c55e">✅ All conditions met — draft added to Outbox</span>';
      } else {
        const condHtml = (res.condResults||[]).map(c =>
          `<div style="color:${c.result.pass===true?'#22c55e':c.result.pass===false?'#f59e0b':'#64748b'}">
            ${c.result.pass===true?'✅':c.result.pass===false?'⚠️':'?'} ${esc(c.result.reason)}
          </div>`
        ).join('');
        result.innerHTML = `<div style="color:#f59e0b">⚠️ ${esc(res.reason||'Blocked')}</div>${condHtml}`;
      }
    });

    // Execute
    el.querySelector('#cwf-execute')?.addEventListener('click', async () => {
      const btn = el.querySelector('#cwf-execute');
      btn.disabled = true; btn.textContent = '⟳ Executing…';
      const res = await executeWorkflowStep(node, brd, bc);
      btn.disabled = false; btn.textContent = '▶ Execute → Outbox';
      const result = el.querySelector('#cwf-result');
      result.style.display = 'block';
      if (res.executed) {
        const kindLabel = res.draftKind === 'spend' ? '⚡ real spend draft' : '📋 SC|I intent';
        const fb = res.spendFallback ? `<div style="color:#f59e0b;margin-top:2px">↩ Fallback to intent: ${esc(res.spendFallback)}</div>` : '';
        result.innerHTML = `<span style="color:#22c55e">✅ ${esc(spec.contractName)}.${esc(spec.methodName)}() → Outbox (${kindLabel})</span>${fb}`;
      } else {
        result.innerHTML = `<span style="color:#f59e0b">⚠️ ${esc(res.reason)}</span>`;
      }
    });

    // Co-build bridge (S4): hand off contractName/methodName/instanceTxid + any
    // literal (constant) paramMapping values to a fresh live session in Contracts.
    // Uses a short-lived localStorage handoff (same pattern as MM_ACTIVE_KEY for
    // "which board is active") since the two modules don't share module-local
    // state — v3-contracts.js reads and clears this key once, on its next mount.
    el.querySelector('#cwf-cobuild')?.addEventListener('click', () => {
      const contractNode = spec.contractNodeId ? (brd?.nodes || []).find(n => n.id === spec.contractNodeId) : null;
      const instanceTxid = spec.instanceTxid || contractNode?.txRef?.txid || contractNode?.entityRef || '';
      const contractName = spec.contractName || contractNode?._contractName || '';
      const methodName   = spec.methodName || '';
      if (!contractName || !methodName) { _toast('Bind a contract node and method first.'); return; }
      const adapter = getAdapter(contractName);
      const methodDef = adapter?.METHODS?.[methodName];
      const prefill = {};
      (methodDef?.params || []).forEach(p => {
        const preview = resolveParamPreview(paramMapping[p.name]); // only literal/constant mappings resolve here
        if (preview) prefill[p.name] = preview;
      });
      try {
        localStorage.setItem('bc_v3_cobuild_handoff', JSON.stringify({
          contractName, mode: 'call', method: methodName, instanceTxid, prefill, ts: Date.now(),
        }));
      } catch {}
      if (window.__v3?.nav) window.__v3.nav('contracts', [contractName]);
      else _toast('Open Contracts and start a Co-build session — could not navigate automatically.');
    });
  }

  /* ── Formatting helpers ──────────────────────────────────────────────────── */
  function formatCondition(c) {
    switch (c.type) {
      case 'state_check':  return `state.${c.field} ${c.op} ${c.value}`;
      case 'computed':     return `(${c.expr}) ${c.op} ${c.value}`;
      case 'tx_status':    return `confirmations >= ${c.minConf||1}`;
      case 'chain_height': return `blockHeight ${c.op||'>='} ${c.value}`;
      case 'node_status':  return `node[${c.nodeId?.slice(0,8)}] === ${c.status}`;
      case 'doc_sig':      return `doc ${String(c.docHash||'').slice(0,12)}… signed by ${c.minSigs||1}+${c.signers ? ' of allowlist' : ''}`;
      default:             return JSON.stringify(c).slice(0,40);
    }
  }

  function formatParamSource(mapping) {
    if (!mapping) return 'manual';
    if (mapping.fromWallet) return '👤 wallet.' + mapping.fromWallet;
    if (mapping.fromState)  return '📊 state.' + mapping.fromState + (mapping.add?'+'+mapping.add:'');
    if (mapping.fromNode)   return '🔗 node.' + mapping.fromField;
    if (mapping.constant !== undefined) return '📌 const';
    return 'manual';
  }

  function resolveParamPreview(mapping) {
    if (!mapping) return '';
    if (mapping.constant !== undefined) return String(mapping.constant);
    return '';
  }

  function esc(s) {
    return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // Non-blocking alert() replacement — native alert() freezes the tab and is
  // invisible to headless/automation testing. Anchored inside #v3 so
  // var(--c-*) theme vars resolve, with a body fallback if #v3 isn't mounted
  // yet (same pattern used by taskboard.js's _toast).
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('v3cwf-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'v3cwf-toast-box';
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

  /* ── Registration ────────────────────────────────────────────────────────── */

  // Inject CSS
  if (typeof document !== 'undefined') {
    if (!document.getElementById('v3-cwf-css')) {
      const st = document.createElement('style');
      st.id = 'v3-cwf-css';
      st.textContent = CSS;
      (document.head || document.body).appendChild(st);
    }
  }

  // Export for use in v3-mindmap.js
  window.BitClawContractWorkflow = {
    evaluateCondition,
    resolveParam,
    executeWorkflowStep,
    renderContractWorkflowPanel,
    fetchChainHeight,
    lastChainHeight,
    // v2 plan Фаза 2.4/6 — state-gated waits (shell.js) and any future Step-tab
    // UI need adapter access + the same value-comparator the condition
    // evaluator uses, without duplicating either.
    getAdapter,
    ensureAdapter,
    compareValues,
    evalSafeExpr, // W5.2 (round-4 plan) — exposed for parity tests against server.mjs/mindmap.js's own copies
    // DOCSIG document-signature layer
    signDocHash,
    verifyDocSigRecord,
    fetchDocSigs,
    lastDocSigs,
    countValidDocSigners,
    docSigAnchorTag,
    buildDocSigMessage,
    CONTRACT_WORKFLOW_PRESETS,
    CONDITION_TYPES: ['state_check','computed','tx_status','chain_height','node_status','multi_contract','doc_sig'],
  };

  // Soul / documentation (available in Pro mode → 📖)
  window.BitClawContractWorkflow._soul = `# Contract Workflow Engine — contract-workflow.js

**File:** deploy/modules/contract-workflow.js (byte-identical compat copy:
deploy/modules/v3-contract-workflow.js — kept in sync by a diff===0 parity
test, local-test/mindmap-evalsafeexpr-test.mjs) | **Updated:** 2026-07-20
**On-chain:** fdf2d3b0336e43a7… (BSV mainnet, block 951967) — this on-chain
txid predates the 2026-07-20 sync fix; a fresh broadcast is pending
(marketing/plan-workflow.md W0.4).

---

## Concept

Library (not a module) that connects MindMap workflow nodes to sCrypt contracts.
Loaded automatically when mindmap.js is active (module renamed from
v3-mindmap.js, version prefixes dropped repo-wide 2026-07-06 — see
CLAUDE.md). No separate navigation needed.

Since this soul was last written (2026-06-04) the engine grew branch/
transform/foreach steps, payment/payment_split steps (incl. the escrow2
rail), sc_cond, and the evalSafeExpr v2 string/time function set
(len/eq/includes/lower/slice/now/days/hours) — see infra/workflow-runner/
server.mjs's own header comment and mind_map/DEEPLINKS.md for the full
current picture; this doc below still only covers the original contract_call
surface and hasn't been fully rewritten to match.

---

## How to use (in MindMap)

In any workflow node, set actionSpec.kind = "contract_call":
  {
    "kind": "contract_call",
    "contractName": "Auction",
    "contractNodeId": "node_xxx",   // ID of contract node in same board
    "methodName": "bid",
    "conditions": [                 // ALL must pass
      { "type": "state_check", "field": "bidder", "op": "!==", "value": "" },
      { "type": "chain_height", "op": "<", "value": 960000 }
    ],
    "paramMapping": {
      "bidder": { "fromWallet": "pkh" },
      "bid":    { "fromState": "contractPrice", "add": 100 }
    },
    "autoExecute": false
  }

---

## Condition Types

  state_check:  contractState.field op value  (e.g. count >= 3)
  computed:     JS expr over state            (e.g. yes/total*100 >= 67)
  tx_status:    TX confirmations >= minConf; with nodeRef → checks that node's txRef
  chain_height: blockHeight op value (cached 3 min via fetchChainHeight())
  node_status:  other node's status: executed | confirmed | not_executed (needs chainCtx._board)
  multi_contract: overlay condition over several contract nodes (AND/OR)

## Execution Modes (spec.executeMode)

  Canon dictionary (B1, flows-contract-chains-fix-plan) is intent|auto|cosign —
  what the Flows panel's mm-cc-execmode select writes. 'spend' is a legacy
  synonym for 'auto', still WRITTEN by this file's own Execute-Methods panel
  toggle (cwf-mode-intent/cwf-mode-spend, above) and read here as equivalent.
  workflow-runner (server.mjs) reads this SAME field (B2) — 'intent' pauses
  for manual signing there regardless of its own operator gates; 'auto' only
  proceeds if those gates also allow it.

  'intent' (default): SC|I breadcrumb draft (plannedActionKind scrypt_call_intent)
  'auto' ('spend'):   real beta-executor draft via bc_scrypt_lib.createSpendDraft
                      (plannedActionKind scrypt_contract_action → shell/autoprocess
                      delegate to __v3ScryptExecuteDraft → executeDraft).
                      Falls back to intent with result.spendFallback reason when:
                      no executor route / wallet can't sign / preflight blockers /
                      no instanceTxid.

---

## Parameter Sources (paramMapping values)

  { fromWallet: "pkh"|"pubkey"|"addr" }  — current wallet
  { fromState: "fieldName", add: N }     — contract state field + arithmetic
  { type: "node_output", field: "txRef.txid" } — output of previous node
  { type: "user_input", label: "..." }   — prompts user
  { type: "literal", value: N }          — constant
  { type: "expression", expr: "..." }    — safe JS expression

---

## Link Kind → Auto Conditions

  sends_on   → previous step confirmed (tx_status) + txid → contractUtxo
  depends_on → previous step confirmed (tx_status)
  grants     → previous step executed
  blocks     → previous step NOT executed (inverted)

---

## Presets (CONTRACT_WORKFLOW_PRESETS)

  crowdfund_donate, crowdfund_collect, auction_bid, auction_close,
  multisig_sign, counter_increment, ordinal_bid

---

## Fee Estimation

  _estimateContractCallFee(params, hasContractInput) → { bytes, sats, display }
  Base: 226 bytes + 500 unlock + 100 OP_RETURN + 2400 contract output
  Shown under every Execute button: "Est. fee: ~1400 sat"

---

## Sequencing (Gap C implementation)

  When Execute clicked for same contractUtxo.txid already in outbox:
  → new draft gets seqPrevId = existing.id, status = 'blocked'
  → shell unblocks it after seqPrevId is marked 'sent'

*Updated: 2026-07-20 (Appendix B.5, marketing/plan-workflow.md — filename/date refresh only; full rewrite to cover branch/transform/payment/escrow2/evalSafeExpr v2 still pending)*`;

  // Add presets to MindMap's standard workflow presets
  if (window.BitClawV2Modules?.mindmap) {
    // Hook: when opening a workflow node with kind=contract_call → show the cwf panel
  }

})();
