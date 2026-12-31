/**
 * flows-panel.js — Flows: the settings of one step (the "Step" tab of the side panel).
 *
 * Moved out of mindmap.js on 2026-12-24, word for word: it was the largest function there. The only change is
 * that the module's live variables are read as M.<name> (see CONTRACT).
 *
 * CONTRACT
 * --------
 * window.BitClawFlowsPanel.create(M) -> { renderStepPanel }. M is built by _panel() in mindmap.js:
 *   · functions and constants of the module, taken apart by name below;
 *   · its live variables as getters (S, _wfCatalog, _mmCcOnlyHeadless, _mmContractCatalog, _mmContractCatalogP) — they are reassigned over there, so a copy
 *     taken here would go stale. Always read them as M.<name>.
 * Parity of the two lists: local-test/flows-steps-ctx-parity-test.mjs. Nothing here signs or sends.
 */
(function () {
  'use strict';

  function create(M) {
    const {
      _brokenSpecBannerHtml, _normSpec, _kindOf, persist, saveBoards, renderCenter, ACTORLESS_KINDS, _myAddr, FIELD_WIDGETS, esc, _ctxKeysBefore,
      getNode, _statePropNames, _modeAtLeast, _condType, getChildren, _ensureWfCatalog, renderRight, _subflowIo, RUN_BY, _runByOf, _mmEnsureAdapter,
      _mmAdapterPending, _ensureCoverageManifest, _getWalletContext, _ensureContractCatalog, _secHtml, _stepPreflightIssues, _fxNoteIssueLoop,
      _authorMode, _kindKey, KIND_REG, PRESETS, SIMPLE_ACTION_KINDS, DOMAIN_COLORS, _trustOf, TRUST_BADGES, PRESET_GROUPS, _modePrimarySurfaceHtml,
      _hiddenIssuesBannerHtml, _hiddenSettingsStripHtml, _conceptChipHtml, _guestSeatHtml, _actorShort, _wireSecs, _presetSpec, _sha256Hex,
      _fetchBlockHeight, _toast, _EXPR_HELP, promptAsync, board, _simEvalCondition, notify, _MM_CC_ONLY_HEADLESS_KEY, _applyRunBy,
      _showTemplateGallery, _secSet, _preserveUi, _canWrite, _previewCompile, _flowFacts, _stepExecutor, EXECUTOR_BADGE, STEP_CAPABILITY, _riskChips,
      _satFmt, _guestSeatStatus, _applyGuestClaim, confirmAsync, _guestStatusCache, _compileDmnTable, _runByWizardStep, _resolveNodeRef,
    } = M;

  // …and back: a datetime-local value → unix seconds (0 when empty/invalid).
  function _dtSec(v) {
    if (!v) return 0;
    const ms = new Date(v).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
  }

  const RUN_BY_HINT = {
    me_now:        'It appears in your Outbox and you sign it. Nobody else is involved.',
    me_step:       'It appears in your Outbox once the earlier steps are done.',
    runner:        'Works only for actions anyone may take, and only if the owner of the runner allowed this contract. To create a contract, the flow also needs a spending limit for that (policy.maxDeploySats). Otherwise the flow pauses and says what is missing.',
    participant:   'They see it in Flows → My Flows and sign with their own wallet. The flow waits for them.',
    contract_auto: 'The runner reads the contract, finds who is allowed to do this and asks them. If it finds nobody, or more than one, the flow pauses instead of guessing.',
    cosign:        'Each signer is asked separately and signs when they can; the runner puts the signatures together. Needs a runner and the id of a contract that already exists.',
  };

  function _runByWizard(onPick) {
    const answers = [];
    const modal = document.createElement('div');
    modal.id = 'mm-runby-wizard';
    modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;padding:16px';
    const close = () => modal.remove();
    const draw = () => {
      const step = _runByWizardStep(answers);
      if (step.value) {
        close();
        onPick(step.value);
        return;
      }
      const q = step.question;
      modal.innerHTML = `
        <div style="background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:16px;width:420px;max-width:95vw">
          <div style="font-weight:700;font-size:13px;color:var(--c-text,#e6edf3);margin-bottom:10px">${esc(q.q)}</div>
          ${q.a.map((opt, i) => `<button class="mm-ab" data-wq="${i}" style="width:100%;text-align:left;margin-bottom:6px;font-size:12px;padding:8px 10px">${esc(opt.l)}</button>`).join('')}
          <div style="display:flex;justify-content:space-between;gap:8px;margin-top:8px">
            ${answers.length ? '<button id="mm-wz-back" style="background:none;border:1px solid var(--c-border,#30363d);color:var(--c-text3,#8b949e);border-radius:6px;font-size:11px;padding:5px 12px;cursor:pointer">← Back</button>' : '<span></span>'}
            <button id="mm-wz-cancel" style="background:none;border:1px solid var(--c-border,#30363d);color:var(--c-text3,#8b949e);border-radius:6px;font-size:11px;padding:5px 12px;cursor:pointer">Cancel</button>
          </div>
        </div>`;
      modal.querySelectorAll('[data-wq]').forEach(btn => btn.addEventListener('click', () => {
        answers.push(q.a[Number(btn.dataset.wq)].v);
        draw();
      }));
      modal.querySelector('#mm-wz-back')?.addEventListener('click', () => { answers.pop(); draw(); });
      modal.querySelector('#mm-wz-cancel')?.addEventListener('click', close);
    };
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    document.body.appendChild(modal);
    draw();
  }

  // BUG-06 (browser QA 2026-08-21) — this used to return '' whenever no earlier step produced a ctx key, which is precisely the state an author needs help
  // in: the field says "1Abc… or {{ctx.name}}"… (archive §207)
  function _bindingPickerHtml(targetSel, keys) {
    const n = keys.length;
    return `<button class="mm-bindpick${n ? '' : ' mm-bindpick-empty'}" data-bind-target="${esc(targetSel)}"
      title="${n
        ? 'Insert a value an earlier step saved. You can also type {{ in the field.'
        : 'No earlier step saves a value yet. Open one, add it under “Values to save for later steps”, then choose it here.'}"
      >⧉ from a step${n ? ` (${n})` : ''}</button>`;
  }

  /* ── 2026-08-09 (flows-tabs-contract-actor-audit F4) — This used to be `recipe || builder || authClass === 'permissionless'`, which over-counted the manifest against its own definition: formula above … (archive §32) */
  function _isHeadlessExecutable(entry) {
    if (!entry) return false;
    if (!(entry.headlessRecipe || entry.headlessBuilder)) return false;
    return entry.authClass === 'permissionless';
  }

  // Browser-side executability is a DIFFERENT and much wider question — a
  // participant signs with their own wallet, so 'participant' class is fine
  // there. Kept separate so the two never get conflated again.
  function _isBrowserExecutable(entry) {
    return !!entry && (entry.browserSpend || entry.headlessRecipe || entry.headlessBuilder);
  }

  /* F6 — a methodName outlives the contract it belonged to unless something drops it. Only clears when we can PROVE the method is gone (adapter loaded and the method isn't in it): with no adapter yet we keep the value, since "I can't check" must not silently delete the author's input. (archive §309) */
  function _mmClearStaleMethod(spec) {
    if (!spec?.methodName) return;
    const adapter = window.bc_scrypt_lib?.getAdapter?.(spec.contractName || '');
    if (!adapter) return;
    const methods = Object.keys(adapter.METHODS || {});
    if (!methods.length || methods.includes(spec.methodName)) return;
    spec.methodName = '';
    if (spec.paramMapping && typeof spec.paramMapping === 'object') spec.paramMapping = {};
  }

  // F3 §2.2.3 — recipe-summary cache for the W2.8 contract-step panel. describeRecipe() (scrypt-lib.js) is async (fetches/caches _coverage.json itself)…
  // (archive §310)
  const _mmRecipeSummaryCache = new Map();

  const _mmRecipeSummaryPending = new Set();

  function _ensureRecipeSummary(execKey) {
    if (!execKey) return null;
    if (_mmRecipeSummaryCache.has(execKey)) return _mmRecipeSummaryCache.get(execKey);
    if (_mmRecipeSummaryPending.has(execKey)) return null;
    _mmRecipeSummaryPending.add(execKey);
    Promise.resolve(window.bc_scrypt_lib?.describeRecipe?.(execKey))
      .then(s => { _mmRecipeSummaryCache.set(execKey, s || 'recipe summary unavailable'); _mmRecipeSummaryPending.delete(execKey); renderRight(); })
      // Cache an honest fallback STRING (not null) and re-render — a null here
      // left the panel showing "Loading recipe summary…" forever (the render
      // falls back to the loading label on any falsy value, and the catch
      // branch never triggered a re-render at all).
      .catch(() => { _mmRecipeSummaryCache.set(execKey, 'recipe summary unavailable'); _mmRecipeSummaryPending.delete(execKey); renderRight(); });
    return null;
  }

  // Re-render ONLY the ▶ Step form. The canvas still updates when it must: persist() already compares the port signature and calls renderCenter() itself.
  // (archive §419)
  function _repaintStep() {
    const el = document.getElementById('mm-right');
    const panelEl = el?.querySelector('#mm-step-panel');
    const brd = board();
    const node = brd ? getNode(brd, M.S.selId) : null;
    // Any of these means the caller's assumption stopped holding (tab switched,
    // node deselected, run mode) — do the full render rather than nothing.
    if (!el || !panelEl || !node || M.S.boardMode === 'run') { renderRight(); return; }
    const restore = _preserveUi(el);
    try { _renderStepPanel(panelEl, node, brd, _canWrite(brd, node.id)); }
    catch (e) { try { console.warn('[mm] step repaint failed, full render:', e); } catch {} renderRight(); return; }
    restore();
  }

  /* ── W2 (round-4 plan) shared form helpers — node-picker + condition-type
   * field renderer, used by the branch case-builder below and reused by the
   * onTimeout pickers (wait/escrow/actor). Kept name-compatible with
   * _resolveNodeRef's "title or id, unresolved falls through unchanged"
   * contract — a <select> just makes the common case a picker instead of a
   * hand-typed string; the raw string escape hatch never disappears. */
  function _nodePickerHtml(selId, brd, currentVal, extraAttrs) {
    const resolved = currentVal ? _resolveNodeRef(brd, currentVal) : '';
    const nodes = (brd.nodes || []);
    const matched = !currentVal || nodes.some(n => n.id === resolved);
    // extraAttrs may carry its own class= — the parser silently drops a second
    // attribute of the same name, so hook classes (.mm-dmn-goto and friends) were
    // never applied and their handlers never fired. Merge the classes by hand.
    let attrs = extraAttrs || '', extraCls = '';
    attrs = attrs.replace(/\bclass\s*=\s*"([^"]*)"/i, (_, c) => { extraCls = ' ' + c.replace(/\bmm-inp\b/g, '').trim(); return ''; });
    return `<select class="mm-inp${extraCls}" id="${esc(selId)}" ${attrs}>
      <option value="">— choose a step —</option>
      ${nodes.map(n => `<option value="${esc(n.id)}"${resolved === n.id ? ' selected' : ''}>${esc(String(n.title || n.id).slice(0, 40))}</option>`).join('')}
      ${(currentVal && !matched) ? `<option value="${esc(String(currentVal))}" selected>⚠ no such step: ${esc(String(currentVal).slice(0, 30))}</option>` : ''}
    </select>`;
  }

  const COND_TYPES = [
    ['ctx_check', 'saved value', 'Compares a value an earlier step saved'],
    ['computed', 'formula', 'Works out a formula from saved values'],
    ['chain_height', 'block number', 'Compares the current block number'],
    ['node_status', 'another step', 'Whether another step has run'],
    ['state_check', 'contract data', 'Compares something a contract holds'],
    ['tx_status', 'confirmations', 'Whether a transaction has enough confirmations'],
    ['doc_sig', 'signatures', 'Whether enough people signed a document'],
    ['multi_contract', 'several contracts', 'Checks several contracts at once'],
    // W5.3 (round-4 plan) — reuse a named condition from the board's Rules library (payload.rules, edited in 🛰 Publish → 📚 Rules) instead of hand-building
    // the same condition in every case that needs it. (archive §521)
    ['rule', 'saved rule', 'Uses a rule you named in 🛰 Publish → 📚 Rules'],
  ];

  const COND_OPS = ['==', '!=', '>=', '<=', '>', '<'];

  // The stored value never changes; what is shown follows the detail level.
  const OP_WORDS = { '==': 'is', '!=': 'is not', '>=': 'is at least', '<=': 'is at most', '>': 'is more than', '<': 'is less than' };

  const _opOpts = cur => COND_OPS.map(o => `<option value="${o}"${cur === o ? ' selected' : ''}>${_modeAtLeast('expert') ? esc(o) : OP_WORDS[o]}</option>`).join('');

  const _wordOpts = (list, cur) => list.map(([v, l, t]) => `<option value="${v}"${cur === v ? ' selected' : ''}${t ? ` title="${esc(t)}"` : ''}>${l}${_modeAtLeast('expert') && l !== v ? ' · ' + v : ''}</option>`).join('');

  // Recomputes spec.cases/spec.else from spec.dmnTable and persists — the
  // single choke point every table-editor input handler below calls through.
  function _recompileDmn(spec, persist) {
    const { cases, else: elseGoto } = _compileDmnTable(spec.dmnTable);
    spec.cases = cases;
    spec.else = elseGoto;
    persist();
  }

  // Type-specific fields for one branch case's `when` — mirrors the exact
  // shapes evalHeadlessCondition (server.mjs) / evaluateCondition
  // (contract-workflow.js) read, field-for-field, so a form-built case
  // compiles into IDENTICAL JSON to what an author used to hand-type.
  function _condFieldsHtml(prefix, i, when, brd, contractNodes) {
    when = when || {};
    const type = _condType(when);
    const fld = (name) => `${prefix}-${name}-${i}`;
    const v = (x) => esc(String(x === undefined || x === null ? '' : x));
    const opSel = (cur) => `<select class="mm-inp mm-cf" data-field="op" data-i="${i}" id="${fld('op')}" style="width:92px;font-size:10px">${_opOpts(cur)}</select>`;
    switch (type) {
      case 'ctx_check': return `
        <input class="mm-inp mm-cf" data-field="field" data-i="${i}" id="${fld('field')}" style="width:96px;font-size:10px" placeholder="value name" value="${v(when.field)}">
        ${opSel(when.op)}
        <input class="mm-inp mm-cf" data-field="value" data-i="${i}" id="${fld('value')}" style="width:68px;font-size:10px" placeholder="value" value="${v(when.value)}">`;
      case 'computed': return `
        ${FIELD_WIDGETS.expr(fld('expr'), when.expr, { cls: 'mm-cf', attrs: `data-field="expr" data-i="${i}"` })}
        ${opSel(when.op)}
        <input class="mm-inp mm-cf" data-field="value" data-i="${i}" id="${fld('value')}" style="width:68px;font-size:10px" placeholder="value" value="${v(when.value)}">`;
      case 'chain_height': return `
        ${opSel(when.op || '>=')}
        <input class="mm-inp mm-cf" data-field="value" data-i="${i}" id="${fld('value')}" type="number" style="width:90px;font-size:10px" placeholder="block number" value="${v(when.value)}">`;
      case 'node_status': return `
        ${_nodePickerHtml(fld('nodeId'), brd, when.nodeId, `class="mm-inp mm-cf" data-field="nodeId" data-i="${i}" style="width:110px;font-size:10px"`)}
        <select class="mm-inp mm-cf" data-field="status" data-i="${i}" id="${fld('status')}" style="width:88px;font-size:10px">
          ${_wordOpts([['executed', 'has run'], ['confirmed', 'is confirmed'], ['not_executed', 'has not run']], when.status || 'executed')}
        </select>`;
      case 'state_check': return `
        <select class="mm-inp mm-cf" data-field="nodeId" data-i="${i}" id="${fld('nodeId')}" style="width:96px;font-size:10px">
          <option value="">contract…</option>
          ${contractNodes.map(c => `<option value="${esc(c.id)}"${when.nodeId === c.id ? ' selected' : ''}>${esc(c.title || c.id)}</option>`).join('')}
        </select>
        <input class="mm-inp mm-cf" list="${fld('fdl')}" data-field="field" data-i="${i}" id="${fld('field')}" style="width:76px;font-size:10px" placeholder="field in the contract" value="${v(when.field)}">
        <datalist id="${fld('fdl')}">${_statePropNames(contractNodes.find(c => c.id === when.nodeId)?._contractName || '').map(f => `<option value="${esc(f)}">`).join('')}</datalist>
        ${opSel(when.op)}
        <input class="mm-inp mm-cf" data-field="value" data-i="${i}" id="${fld('value')}" style="width:64px;font-size:10px" placeholder="value" value="${v(when.value)}">`;
      case 'tx_status': return `
        ${_nodePickerHtml(fld('nodeRef'), brd, when.nodeRef, `class="mm-inp mm-cf" data-field="nodeRef" data-i="${i}" style="width:110px;font-size:10px"`)}
        <input class="mm-inp mm-cf" data-field="minConf" data-i="${i}" id="${fld('minConf')}" type="number" min="1" style="width:58px;font-size:10px" placeholder="how many" title="Confirmations needed" value="${v(when.minConf || 1)}">`;
      case 'doc_sig': return `
        <input class="mm-inp mm-cf" data-field="docHash" data-i="${i}" id="${fld('docHash')}" style="width:120px;font-size:10px;font-family:monospace" placeholder="document hash" value="${v(when.docHash)}">
        <input class="mm-inp mm-cf" data-field="minSigs" data-i="${i}" id="${fld('minSigs')}" type="number" min="1" style="width:54px;font-size:10px" placeholder="how many" title="Signatures needed" value="${v(when.minSigs || 1)}">
        <input class="mm-inp mm-cf" data-field="signers" data-i="${i}" id="${fld('signers')}" style="width:86px;font-size:10px" placeholder="who counts (optional)" value="${v(when.signers)}">`;
      case 'multi_contract': return `
        <div style="width:100%">
          <div style="display:flex;gap:4px;align-items:center;margin-bottom:3px">
            <select class="mm-inp mm-cf" data-field="aggregation" data-i="${i}" style="width:96px;font-size:10px" title="How many of the checks have to hold">
              <option value="AND"${(when.aggregation || 'AND') !== 'OR' ? ' selected' : ''}>all of them</option>
              <option value="OR"${when.aggregation === 'OR' ? ' selected' : ''}>any of them</option>
            </select>
            <button class="mm-run-btn mm-mc-add" data-i="${i}" >+ Add a contract</button>
          </div>
          ${(when.contracts || []).map((sc, k) => `
          <div style="display:flex;gap:3px;margin-bottom:3px;align-items:center;width:100%">
            <select class="mm-inp mm-mc-f" data-i="${i}" data-k="${k}" data-f="nodeId" style="width:92px;font-size:10px">
              <option value="">contract…</option>
              ${contractNodes.map(c => `<option value="${esc(c.id)}"${sc.nodeId === c.id ? ' selected' : ''}>${esc(c.title || c.id)}</option>`).join('')}
            </select>
            <input class="mm-inp mm-mc-f" data-i="${i}" data-k="${k}" data-f="field" style="width:70px;font-size:10px" placeholder="field in the contract" value="${esc(sc.field || '')}">
            <select class="mm-inp mm-mc-f" data-i="${i}" data-k="${k}" data-f="op" style="width:92px;font-size:10px">${_opOpts(sc.op || '>=')}</select>
            <input class="mm-inp mm-mc-f" data-i="${i}" data-k="${k}" data-f="value" style="width:56px;font-size:10px" placeholder="value" value="${esc(String(sc.value ?? ''))}">
            <button class="mm-run-btn mm-mc-del" data-i="${i}" data-k="${k}" title="Remove">✕</button>
          </div>`).join('') || '<div style="font-size:9px;color:var(--c-text3);margin-bottom:2px">Nothing to check yet. Add a contract.</div>'}
        </div>`;
      // W5.3 (round-4 plan) — rule reference. No op/value/etc fields — the
      // referenced rule (an inline condition living in brd.wfRules → payload.
      // rules) carries its own.
      case 'rule': {
        const names = Object.keys(brd?.wfRules || {});
        return `
        <select class="mm-inp mm-cf" data-field="rule" data-i="${i}" id="${fld('rule')}" style="width:150px;font-size:10px">
          <option value="">— pick a rule —</option>
          ${names.map(n => `<option value="${esc(n)}"${when.rule === n ? ' selected' : ''}>${esc(n)}</option>`).join('')}
          ${(when.rule && !names.includes(when.rule)) ? `<option value="${esc(when.rule)}" selected>⚠ no such rule: ${esc(when.rule)}</option>` : ''}
        </select>
        ${!names.length ? '<span style="font-size:9px;color:var(--c-text3)">No saved rules yet. Add one in 🛰 Publish → 📚 Rules</span>' : ''}`;
      }
      default: return '';
    }
  }

  /* E2 — the section the inspector never had: what this ONE step costs, and what it needs permission to do. (archive §529) */
  function _stepCostSecHtml(node, brd, spec) {
    let risk = null, exec = null;
    try {
      const preview = _previewCompile(node, brd);
      const facts = _flowFacts(preview, brd, { unattended: (brd?._headlessWfs || []).length > 0 });
      // This step's own money: the compile walks everything below it as well.
      risk = (facts.risks || []).find(r => preview.rows[r.idx]?.node?.id === node.id) || null;
      exec = _stepExecutor(node, brd);
    } catch {}
    const badge = exec ? EXECUTOR_BADGE[exec] : null;
    const kind = spec?.kind || '';
    const cap = STEP_CAPABILITY[kind];
    const need = cap === '' ? 'a person: no runner can do it'
      : cap === 'payments' ? 'a runner that is allowed to pay'
      : cap === 'contractCalls' ? 'a runner that is allowed to use this contract'
      : cap === 'script' ? 'a runner that is allowed to run scripts'
      : 'nothing special: any runner can do it';
    const body = `
      <div style="font-size:10px;line-height:1.6;color:var(--c-text2,#c9d1d9)">
        ${badge ? `<div><b style="color:${badge.color}">${badge.ico} ${esc(badge.label)}</b> — ${esc(badge.tip)}</div>` : ''}
        ${['you-now', 'you-later', 'participant'].includes(exec) ? '' : `<div><span style="opacity:.7">Needs:</span> ${esc(need)}</div>`}
        ${risk ? `<div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap">${_riskChips(risk).join('')}</div>` : ''}
        ${risk ? `<div style="margin-top:3px"><span style="opacity:.7">Moves:</span> <b style="color:#f7931a">${esc(_satFmt(risk.sats))}</b></div>` : '<div style="opacity:.7">This step moves no funds.</div>'}
      </div>`;
    return _secHtml(`${node.id}:st:cost`, '💰 Cost and permissions', body, !!risk,
      { n: risk ? _satFmt(risk.sats) : '', nOn: !!risk, sub: risk ? '' : 'no funds' });
  }

  function _renderStepPanel(panelEl, node, brd, canEdit) {
    if (!panelEl) return;
    let spec = {}, authoringSpec = {};
    try { authoringSpec = JSON.parse(node.actionSpec || '{}'); } catch {
      panelEl.innerHTML = _brokenSpecBannerHtml('so this form cannot open');
      return;
    }
    // 2026-08-08 — the form sections below key off the INTERNAL kind (the one
    // _buildDraft compiles), so a Payment card with rail:'split' shows the
    // split fields without every one of those `spec.kind === …` tests having
    // to learn about rails. `authoringSpec` keeps the on-disk shape for the
    // places that write back — a form must not silently rewrite the spec into
    // its normalized form, or the card would change under the user.
    spec = _normSpec(authoringSpec);
    const actor = spec.actor || {};
    const kind = actor.kind || 'me';
    const extract = Array.isArray(spec.extract) ? spec.extract : [];
    const dis = canEdit ? '' : 'disabled';

    // Port signature BEFORE the edit: in the new model spec defines graph topology (Decision/Switch/Branch options = output ports), so changing the spec
    // must redraw the canvas… (archive §532)
    const _portSig = () => { try { return _kindOf(node, brd).ports.map(p => p.id + p.t).join('|'); } catch { return ''; } };
    // BUG #52 fix (52-long-tour-bugs.md, Act 49): the card's own on-canvas summary (KIND_REG.sum(), e.g. "field >= value" for wait.state) can change WITHOUT
    // the ports changing… (archive §533)
    const _sumSig = () => { try { return _kindOf(node, brd).sum; } catch { return ''; } };
    // BUG #54 follow-up (52-long-tour-bugs.md, Act 53) — persist() saved the spec and (since BUG #52) redrew the CANVAS card when it changed shape, but
    // never refreshed this PANEL's own display. Every derived-from-spec thing rendered above — _stepPreflightIssues()'s "⚠ Set Action Spec…" warnings chief
    // among them, but also the action-picker's summary strip and trust badge… (archive §534)
    const persist = () => {
      const beforePorts = _portSig();
      const beforeSum = _sumSig();
      node.actionSpec = JSON.stringify(spec);
      node.updatedAt = brd.updatedAt = Date.now();
      saveBoards(M.S.boards);
      if (_portSig() !== beforePorts || _sumSig() !== beforeSum) { try { renderCenter(); } catch {} }
      _repaintStep();
    };

    // Actor sources for the pickers
    const contacts = (() => { try { return M.S.bc.contacts?.getContacts?.() || []; } catch { return []; } })();
    const cGroups = (() => { try { return M.S.bc.contacts?.getGroups?.() || []; } catch { return []; } })();
    const nGroups = (brd.nodes || []).filter(n => n.type === 'group' && n.id !== node.id).map(n => {
      let members = [];
      try { members = JSON.parse(n.actionSpec || '{}').members || []; } catch {}
      return { id: n.id, name: n.title || n.id, members: members.filter(Boolean) };
    }).filter(g => g.members.length);
    const taskNodes = (brd.nodes || []).filter(n => n.type === 'task');
    const contractNodes = (brd.nodes || []).filter(n => n.type === 'contract');

    // Inputs overview: every {{…}} placeholder anywhere in this step's spec.
    const phs = [...new Set((JSON.stringify(spec).match(/\{\{[^}]+\}\}/g) || []))];

    // (_dtVal now lives at module scope alongside FIELD_WIDGETS — §3.)

    // Фаза 3.1/3.2/3.3 (mindmap-workflow-productization-plan.md) — one-click helpers for the 4 fields that used to be "read the alert, type JSON by hand":
    // doc-hash (wait/docsig), timer (wait/timer)… (archive §535)
    const isDocSigWait = spec.kind === 'wait' && spec.verify === 'docsig';
    const isTimerWait  = spec.kind === 'wait' && spec.verify === 'timer';
    const isStateWait   = spec.kind === 'wait' && spec.verify === 'state';
    const isPaymentWait = spec.kind === 'wait' && spec.verify === 'payment';
    const isSignalWait = spec.kind === 'wait' && spec.verify === 'signal';
    const isConfWait = spec.kind === 'wait' && spec.verify === 'conf';
    const isPayment      = spec.kind === 'payment';
    const isPaymentSplit = spec.kind === 'payment_split';
    // W2 (round-4 plan) — the remaining raw-JSON-only step kinds get a form
    // section each, same actionSpec/persist() discipline as everything above.
    const isBranch       = spec.kind === 'branch';
    // The routers that still had no form — and they are exactly the ones now
    // defining how many output ports appear on the canvas, so editing them as raw
    // JSON is especially awkward: you cannot see you are editing graph shape.
    const isDecision     = spec.kind === 'decision';
    const isSwitch       = spec.kind === 'switch';
    const isParallel      = spec.kind === 'parallel'; // W1.5 (round-4 plan)
    const isTransform     = spec.kind === 'transform';
    const isNotify        = spec.kind === 'notify';
    const isForeach       = spec.kind === 'foreach';
    const isSubWorkflow   = spec.kind === 'sub_workflow';
    const isEscrow        = spec.kind === 'escrow';
    const isTokenTransfer = spec.kind === 'token_transfer';
    const isFormInput     = spec.kind === 'form_input';
    const isContractCall  = ['contract_call', 'contract_deploy', 'sc_cond'].includes(spec.kind);
    // N-05 fix (2026-08-29) — 'grant' never reads retry/onError; excluded
    // like contract_call/deploy.
    const isGrant         = spec.kind === 'grant';
    // sc_cond shares isContractCall's contract/instance-picker fields but has its OWN separate "who evaluates this" field (spec.engine, set elsewhere) —
    // executeMode/RUN_BY/actor genuinely govern execution only for the other two. (archive §536)
    const isRunByGoverned = spec.kind === 'contract_call' || spec.kind === 'contract_deploy';
    const isActorless     = ACTORLESS_KINDS.includes(spec.kind);
    const fileHash = node.files?.find(f => f.hash)?.hash || '';
    const stepDocHash = String(spec.waitFor?.docHash || spec.docHash || '').toLowerCase();
    const myAddr = _myAddr();
    const stepConfigHtml = () => {
      if (isDocSigWait) return `
      <div class="mm-sh" style="margin-top:0">📄 Document hash to wait on</div>
      ${FIELD_WIDGETS.hex64('mm-step-dochash', stepDocHash, { placeholder: 'or connect this step to a document card', dis })}
      <div style="display:flex;gap:5px;margin-top:5px;flex-wrap:wrap">
        <button class="mm-ab" id="mm-step-hash-note" ${dis}>⌗ From note text</button>
        ${fileHash ? `<button class="mm-ab" id="mm-step-hash-file" ${dis}>📎 From file</button>` : ''}
      </div>
      <div class="mm-divider"></div>`;
      if (isTimerWait) {
        const untilTs = Number(spec.untilTs || 0);
        const untilHeight = Number(spec.untilHeight || 0);
        return `
      <div class="mm-sh" style="margin-top:0">⏱ Wait until</div>
      <div class="mm-fld">
        <label class="mm-lbl">Date and time</label>
        ${FIELD_WIDGETS.datetime('mm-step-untilts', untilTs, { presetHours: [24, 168, 720], clearId: 'mm-step-untilts-clear', dis })}
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">Or a block number</label>
        <div style="display:flex;gap:5px;align-items:center">
          <input class="mm-inp" id="mm-step-untilheight" type="number" min="0" style="width:110px" value="${untilHeight || ''}" placeholder="not set" ${dis}>
          <button class="mm-ab" data-preset-blocks="144" ${dis}>+1 day (144 blocks)</button>
        </div>
      </div>
      <div class="mm-divider"></div>`;
      }
      if (isPayment) return `
      <div class="mm-sh" style="margin-top:0">💸 Receiving address</div>
      <input class="mm-inp" id="mm-step-toaddr" list="mm-step-toaddr-dl" style="font-family:monospace;font-size:10px" placeholder="1Abc… or {{ctx.name}}"
             value="${esc(spec.toAddr || '')}" ${dis}>
      <datalist id="mm-step-toaddr-dl">${contacts.slice(0, 30).map(c => `<option value="${esc(c.addr || '')}">${esc(c.name || '')}</option>`).join('')}</datalist>
      <div style="display:flex;gap:5px;margin-top:5px;flex-wrap:wrap;align-items:center">
        ${myAddr ? `<button class="mm-ab" id="mm-step-toaddr-me" ${dis}>👤 My address</button>` : ''}
        ${/* E3 — pick a value an EARLIER step produces, instead of typing
              {{ctx.…}} from memory. Rendered only when something upstream
              actually produces one, so it never advertises an empty list. */
          _bindingPickerHtml('#mm-step-toaddr', _ctxKeysBefore(brd, node))}
      </div>
      <div class="mm-fld" style="margin-top:6px">
        <label class="mm-lbl">Amount (sats)</label>
        <div style="display:flex;align-items:center;gap:2px">
          <input class="mm-inp" id="mm-step-sats" style="width:120px" placeholder="e.g. 5000 or {{ctx.name}}" value="${esc(spec.sats ?? '')}" ${dis}>
          ${_bindingPickerHtml('#mm-step-sats', _ctxKeysBefore(brd, node))}
        </div>
      </div>
      <div class="mm-divider"></div>`;
      if (isPaymentSplit) return `
      <div class="mm-sh" style="margin-top:0">💸 Who gets how much</div>
      ${/* Задача 1.5 — this line used to read "use the Edit tab's JSON for {{ctx.*}} placeholders", which named an editor that only exists in Expert: a split payment was the one money step whose recipients a Simple author could not bind to… (archive §537) */''}
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:4px">One per line: the address, a comma, the amount in sats. Type <code>{{</code> to insert a value an earlier step saved.</div>
      <textarea class="mm-ta" id="mm-step-outputs" style="font-family:monospace;font-size:10px;min-height:56px" placeholder="1Abc…,50000&#10;{{ctx.winner}},{{ctx.prize}}" ${dis}>${esc((Array.isArray(spec.outputs) ? spec.outputs : []).map(o => `${o.toAddr || ''},${o.sats ?? ''}`).join('\n'))}</textarea>
      <div class="mm-divider"></div>`;
      // W2.2 (round-4 plan) — wait verify:'state'/'payment' forms (the wait
      // panel above only ever covered docsig/timer; state/payment were raw-
      // JSON-only per the round-4 audit table, items #7/#8).
      if (isStateWait) {
        const linkedContract = (brd.links || [])
          .filter(l => l.fromId === node.id && l.kind === 'depends_on')
          .map(l => getNode(brd, l.toId))
          .find(t => t && (t.type === 'contract' || t._contractName));
        return `
      <div class="mm-sh" style="margin-top:0">⏳ Wait until a contract says so</div>
      ${linkedContract ? `<div style="font-size:9px;color:var(--c-text3);margin-bottom:4px">Watching “${esc(linkedContract.title || linkedContract.id)}”, the contract this step is connected to.</div>` : `
      <div class="mm-fld">
        <label class="mm-lbl">Which contract</label>
        <select class="mm-inp" id="mm-wait-state-node" ${dis}>
          <option value="">— none —</option>
          ${contractNodes.map(c => `<option value="${esc(c.id)}"${spec.instanceRef === c.id ? ' selected' : ''}>${esc(c.title || c.id)}${c._contractName ? ' (' + esc(c._contractName) + ')' : ''}</option>`).join('')}
        </select>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">or a contract that is not on this flow</label>
        <input class="mm-inp" id="mm-wait-state-ref" style="font-family:monospace;font-size:10px" value="${esc(spec.instanceRef || '')}" placeholder="id of the transaction that created it" ${dis}>
        <input class="mm-inp" id="mm-wait-state-cname" style="margin-top:4px" value="${esc(spec.contractName || '')}" placeholder="contract name" ${dis}>
      </div>`}
      <div style="display:flex;gap:5px;align-items:center;margin-top:4px">
        <input class="mm-inp" id="mm-wait-state-field" list="mm-wait-state-fdl" style="flex:1" placeholder="field in the contract" value="${esc(spec.field || '')}" ${dis}>
        <datalist id="mm-wait-state-fdl">${_statePropNames(linkedContract?._contractName || contractNodes.find(c => c.id === spec.instanceRef)?._contractName || spec.contractName || '').map(f => `<option value="${esc(f)}">`).join('')}</datalist>
        <select class="mm-inp" id="mm-wait-state-op" style="width:110px">${_opOpts(spec.op || '>=')}</select>
        <input class="mm-inp" id="mm-wait-state-value" style="width:90px" placeholder="value" value="${esc(spec.value ?? '')}" ${dis}>
      </div>
      <div class="mm-divider"></div>`;
      }
      if (isPaymentWait) return `
      <div class="mm-sh" style="margin-top:0">💰 Wait for payment</div>
      <div class="mm-fld">
        <label class="mm-lbl">Address to watch</label>
        <input class="mm-inp" id="mm-wait-pay-addr" list="mm-step-toaddr-dl2" style="font-family:monospace;font-size:10px" value="${esc(spec.waitFor?.address || '')}" placeholder="1Abc… or {{ctx.name}}" ${dis}>
        <datalist id="mm-step-toaddr-dl2">${contacts.slice(0, 30).map(c => `<option value="${esc(c.addr || '')}">${esc(c.name || '')}</option>`).join('')}</datalist>
        ${myAddr ? `<button class="mm-ab" id="mm-wait-pay-addr-me" style="margin-top:4px" ${dis}>👤 My address</button>` : ''}
      </div>
      <div style="display:flex;gap:8px">
        <div class="mm-fld" style="width:120px">
          <label class="mm-lbl" title="All payments to this address after the step starts, added together.">At least, sats in total</label>
          <input class="mm-inp" id="mm-wait-pay-minsats" type="number" min="1" value="${Number(spec.minSats) || ''}" ${dis}>
        </div>
        <div class="mm-fld" style="width:110px">
          <label class="mm-lbl" title="0 counts a payment as soon as it is seen. A higher number waits for that many blocks.">Confirmations</label>
          <input class="mm-inp" id="mm-wait-pay-minconf" type="number" min="0" value="${Number(spec.minConf) || 0}" ${dis}>
        </div>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl" title="Checked against who really signed the payment. Leave empty to accept it from anyone.">Only count payments from (optional)</label>
        <input class="mm-inp" id="mm-wait-pay-from" style="font-family:monospace;font-size:10px" value="${esc(spec.fromAddr || '')}" placeholder="1Abc… — empty = anyone" ${dis}>
      </div>
      <div style="font-size:10px;color:var(--c-text3)">Only payments that arrive after this step starts are counted.</div>
      <div class="mm-divider"></div>`;
      if (isConfWait) return `
      <div class="mm-sh" style="margin-top:0">⛓ Wait for confirmations</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:4px">The flow waits until this many blocks confirm the transaction.</div>
      <div class="mm-fld">
        <label class="mm-lbl">The transaction of this step</label>
        <select class="mm-inp" id="mm-wait-conf-node" ${dis}>
          <option value="">— or type an id below —</option>
          ${(brd.nodes || []).filter(n => n.id !== node.id).map(n => `<option value="${esc(n.id)}"${spec.nodeRef === n.id ? ' selected' : ''}>${esc(String(n.title || n.id).slice(0, 32))}</option>`).join('')}
        </select>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">or a transaction id</label>
        <input class="mm-inp" id="mm-wait-conf-txid" style="font-family:monospace;font-size:10px" value="${esc(spec.txid || '')}" placeholder="transaction id, or {{ctx.name}}" ${dis}>
      </div>
      <div class="mm-fld" style="width:120px">
        <label class="mm-lbl">At least this many confirmations</label>
        <input class="mm-inp" id="mm-wait-conf-min" type="number" min="1" value="${Math.max(1, Number(spec.minConf) || 1)}" ${dis}>
      </div>
      <div class="mm-divider"></div>`;
      if (isSignalWait) return `
      <div class="mm-sh" style="margin-top:0">📨 Wait for a message from outside</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:4px">Somebody outside the flow sends it a value (a <code>WF_SIGNAL</code> record). Who sent it is checked by their signature.</div>
      <div class="mm-fld">
        <label class="mm-lbl">Name of the message</label>
        <input class="mm-inp" id="mm-wait-sig-key" value="${esc(spec.signalKey || '')}" placeholder="e.g. delivery_details" ${dis}>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl" title="Separate with commas. May be empty only if a token is required below; otherwise anyone could steer this flow.">Accept it only from these addresses</label>
        <input class="mm-inp" id="mm-wait-sig-from" style="font-family:monospace;font-size:10px" value="${esc(Array.isArray(spec.allowFrom) ? spec.allowFrom.join(', ') : (spec.allowFrom || ''))}" placeholder="1Abc…, 1Def…" ${dis}>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl" title="Anything else in the message is ignored. Without this list the sender could change the amount or the address of a later payment.">Values it may set</label>
        <input class="mm-inp" id="mm-wait-sig-accept" value="${esc(Array.isArray(spec.accept) ? spec.accept.join(', ') : (spec.accept || ''))}" placeholder="price, qty, address" ${dis}>
      </div>
      <div class="mm-divider"></div>`;
      // W2.1 — branch condition-builder (was: raw "cases" JSON only). (archive §538)
      if (isDecision) {
        const opts = Array.isArray(spec.options) ? spec.options : [];
        return `
      <div class="mm-sh" style="margin-top:0">🗳 Answers to choose from</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px">Each answer can lead to its own step.</div>
      <div id="mm-dec-opts">
        ${opts.map((o, i) => `
        <div class="mm-dec-opt" data-i="${i}" style="display:flex;gap:4px;align-items:center;margin-bottom:5px">
          <span style="font-size:9px;color:var(--c-text3);font-family:monospace;width:14px">${i + 1}</span>
          <input class="mm-inp mm-dec-key" data-i="${i}" style="width:88px;font-size:10px;font-family:monospace" placeholder="key" value="${esc(o?.key ?? '')}" ${dis}>
          <input class="mm-inp mm-dec-label" data-i="${i}" style="flex:1;font-size:10px" placeholder="Button label" value="${esc(o?.label ?? '')}" ${dis}>
          ${canEdit ? `<button class="mm-run-btn mm-dec-del" data-i="${i}" title="Remove option">✕</button>` : ''}
        </div>`).join('') || '<div style="font-size:10px;color:#d29922;margin-bottom:6px">⚠ No answers yet: there is nothing to choose from.</div>'}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-dec-add" style="width:100%;margin-bottom:8px">+ Add option</button>' : ''}
      <div class="mm-fld">
        <label class="mm-lbl">Decided when</label>
        <select class="mm-inp" id="mm-dec-mode" ${dis}>
          ${[['quorum-min', 'Enough people chose the same'], ['unanimous', 'Everybody chose the same'], ['first-wins', 'The first answer decides']].map(([m, l]) => `<option value="${m}"${(spec.mode || 'quorum-min') === m ? ' selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      <label class="mm-chk" style="display:flex;align-items:center;gap:6px;font-size:10px;margin-bottom:4px">
        <input type="checkbox" id="mm-dec-comment" ${spec.allowComment ? 'checked' : ''} ${dis}> Allow a comment with the choice
      </label>
      <label class="mm-chk" style="display:flex;align-items:center;gap:6px;font-size:10px;margin-bottom:8px">
        <input type="checkbox" id="mm-dec-encrypt" ${spec.encryptReason ? 'checked' : ''} ${dis}> Encrypt the comment with the flow key
      </label>
      <div class="mm-divider"></div>`;
      }
      if (isSwitch) {
        const cases = (spec.cases && typeof spec.cases === 'object' && !Array.isArray(spec.cases)) ? spec.cases : {};
        const entries = Object.entries(cases);
        return `
      <div class="mm-sh" style="margin-top:0">🧭 Go by a saved value</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px">Picks the next step by one saved value. <span style="font-family:monospace">lastDecisionOption</span> is the answer to the 🗳 Decision before it. 🛰 Needs a runner.</div>
      <div class="mm-fld">
        <label class="mm-lbl">Which saved value</label>
        <input class="mm-inp" id="mm-sw-on" style="font-family:monospace;font-size:10px" placeholder="lastDecisionOption" value="${esc(spec.on || '')}" ${dis}>
      </div>
      <div id="mm-sw-cases">
        ${entries.map(([k, v], i) => `
        <div class="mm-sw-case" data-i="${i}" style="display:flex;gap:4px;align-items:center;margin-bottom:5px">
          <input class="mm-inp mm-sw-key" data-k="${esc(k)}" style="width:88px;font-size:10px;font-family:monospace" placeholder="value" value="${esc(k)}" ${dis}>
          <span style="font-size:9px;color:var(--c-text3)">→</span>
          ${_nodePickerHtml(`mm-sw-goto-${i}`, brd, v, `class="mm-inp mm-sw-goto" data-k="${esc(k)}" style="flex:1;font-size:10px" ${dis}`)}
          ${canEdit ? `<button class="mm-run-btn mm-sw-del" data-k="${esc(k)}" title="Remove case">✕</button>` : ''}
        </div>`).join('') || '<div style="font-size:10px;color:#d29922;margin-bottom:6px">⚠ No answers yet: the flow always takes the “anything else” way.</div>'}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-sw-add" style="width:100%;margin-bottom:8px">+ Add another</button>' : ''}
      <div class="mm-fld">
        <label class="mm-lbl">Anything else → go to</label>
        ${_nodePickerHtml('mm-sw-default', brd, spec.default, `${dis}`)}
      </div>
      <div class="mm-divider"></div>`;
      }
      if (isBranch) {
        const dmnTable = (spec.dmnTable && typeof spec.dmnTable === 'object') ? spec.dmnTable : null;
        if (dmnTable) {
          const inputs = Array.isArray(dmnTable.inputs) ? dmnTable.inputs : [];
          const rows = Array.isArray(dmnTable.rows) ? dmnTable.rows : [];
          return `
      <div class="mm-sh" style="margin-top:0">▦ Decision table</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px">The first row that matches decides where the flow goes; an empty cell means "any". 🛰 Needs a runner.</div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px" id="mm-dmn-inputs">
        ${inputs.map((k, ci) => `
        <div style="display:flex;align-items:center;gap:2px">
          <input class="mm-inp mm-dmn-input-key" data-i="${ci}" style="width:80px;font-size:10px" placeholder="value name" value="${esc(k)}" ${dis}>
          ${canEdit ? `<button class="mm-run-btn mm-dmn-input-del" data-i="${ci}" title="Remove column">✕</button>` : ''}
        </div>`).join('')}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-dmn-input-add" style="margin-bottom:8px">+ Add a value to check</button>' : ''}
      <div id="mm-dmn-rows">
        ${rows.map((row, ri) => `
        <div class="mm-dmn-row" data-i="${ri}" style="background:var(--c-bg2);border:1px solid var(--c-border);border-radius:6px;padding:6px;margin-bottom:6px">
          <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap">
            ${inputs.map((k, ci) => {
              const cell = row.cells?.[ci];
              return `
            <div style="display:flex;align-items:center;gap:2px" title="${esc(k)}">
              <select class="mm-inp mm-dmn-cell-op" data-ri="${ri}" data-ci="${ci}" style="width:86px;font-size:10px" ${dis}>
                <option value="">any</option>
                ${_opOpts(cell?.op)}
              </select>
              <input class="mm-inp mm-dmn-cell-val" data-ri="${ri}" data-ci="${ci}" style="width:56px;font-size:10px" placeholder="value" value="${esc(cell?.value ?? '')}" ${dis}>
            </div>`;
            }).join('') || '<span style="font-size:9px;color:var(--c-text3)">Add a value to check first.</span>'}
          </div>
          <div style="display:flex;gap:4px;align-items:center;margin-top:4px">
            <span style="font-size:9px;color:var(--c-text3)">→ go to</span>
            ${_nodePickerHtml(`mm-dmn-goto-${ri}`, brd, row.goto, `class="mm-inp mm-dmn-goto" data-i="${ri}" style="flex:1;font-size:10px" ${dis}`)}
            ${canEdit ? `<button class="mm-run-btn mm-dmn-row-del" data-i="${ri}" title="Remove row">✕</button>` : ''}
          </div>
        </div>`).join('')}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-dmn-row-add" style="width:100%;margin-bottom:8px">+ Add row</button>' : ''}
      <div class="mm-fld">
        <label class="mm-lbl">No row matches → go to</label>
        ${_nodePickerHtml('mm-dmn-else', brd, dmnTable.elseGoto, `${dis}`)}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-dmn-revert" style="width:100%">↺ Back to separate rules</button>' : ''}
      <div class="mm-divider"></div>`;
        }
        const cases = Array.isArray(spec.cases) ? spec.cases : [];
        return `
      <div class="mm-sh" style="margin-top:0">🔀 Which way to go</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px">The first condition that holds decides where the flow goes. 🛰 Needs a runner.</div>
      <div id="mm-branch-cases">
        ${cases.map((c, i) => `
        <div class="mm-branch-row" data-i="${i}" style="background:var(--c-bg2);border:1px solid var(--c-border);border-radius:6px;padding:6px;margin-bottom:6px">
          <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap">
            <select class="mm-inp mm-branch-type" data-i="${i}" style="width:${_modeAtLeast('expert') ? 190 : 118}px;font-size:10px" ${dis}>
              ${_wordOpts(COND_TYPES, _condType(c.when))}
            </select>
            ${_condFieldsHtml('mm-branch-cond', i, c.when || {}, brd, contractNodes)}
          </div>
          <div style="display:flex;gap:4px;align-items:center;margin-top:4px">
            <span style="font-size:9px;color:var(--c-text3)">→ go to</span>
            ${_nodePickerHtml(`mm-branch-goto-${i}`, brd, c.goto, `class="mm-inp mm-branch-goto" data-i="${i}" style="flex:1;font-size:10px" ${dis}`)}
            ${canEdit ? `<button class="mm-run-btn mm-branch-del" data-i="${i}" title="Remove case">✕</button>` : ''}
          </div>
        </div>`).join('')}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-branch-add" style="width:100%;margin-bottom:8px">+ Add another</button>' : ''}
      <div class="mm-fld">
        <label class="mm-lbl">None of them holds → go to</label>
        ${_nodePickerHtml('mm-branch-else', brd, spec.else, `${dis}`)}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-branch-to-dmn" style="width:100%;margin-top:6px">▦ Show as a table</button>' : ''}
      <button class="mm-ab sec" id="mm-branch-test" style="width:100%;margin-top:6px" title="Type in some values and see which way the flow would go. Rules that need live data are marked as not checked.">🧪 Try it with sample values</button>
      <div class="mm-divider"></div>`;
      }
      // W1.5 (round-4 plan) — ⑂ Parallel form: join policy + a live read-only
      // summary of what each DIRECT child branch will contribute (the
      // branches themselves are authored as child nodes on the canvas, not
      // here — this panel only configures the join and explains the shape).
      if (isParallel) {
        const kids = getChildren(brd, node.id);
        const collectChain = (id) => [id, ...getChildren(brd, id).flatMap(k => collectChain(k.id))];
        return `
      <div class="mm-sh" style="margin-top:0">⑂ Several things at once</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px">Every step directly under this one starts its own branch, and the branches run side by side. 🛰 Needs a runner.</div>
      ${kids.length ? kids.map((k, i) => {
        const chainLen = collectChain(k.id).length;
        return `<div style="font-size:10px;color:var(--c-text2);margin-bottom:2px">├ branch ${i + 1}: ${esc(k.title || k.id)} (${chainLen} step${chainLen === 1 ? '' : 's'})</div>`;
      }).join('') : '<div style="font-size:10px;color:#f59e0b">No branches yet: add at least two steps under this one.</div>'}
      <div class="mm-fld" style="display:flex;gap:8px;align-items:center;margin-top:6px">
        <label class="mm-lbl" style="margin:0" title="“all” waits for every branch. A number goes on as soon as that many are finished.">Wait for</label>
        <input class="mm-inp" id="mm-parallel-join" style="width:70px;font-size:10px" value="${esc(String(spec.join ?? 'all'))}" placeholder="all or 2" ${dis}>
      </div>
      <div class="mm-divider"></div>`;
      }
      // W2.10 — transform form (was: raw "transforms" JSON only).
      if (isTransform) {
        const transforms = Array.isArray(spec.transforms) ? spec.transforms : [];
        return `
      <div class="mm-sh" style="margin-top:0">🧮 Values to work out</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px">Works out a value from earlier ones. Sends nothing. 🛰 Needs a runner.</div>
      <div id="mm-xform-rows">
        ${transforms.map((t, i) => `
        <div class="mm-xform-row" data-i="${i}" style="display:flex;gap:4px;margin-bottom:4px;align-items:center;flex-wrap:wrap">
          <input class="mm-inp mm-xf-key" data-i="${i}" style="width:74px;font-size:10px" placeholder="new name" value="${esc(t.key || '')}" ${dis}>
          <select class="mm-inp mm-xf-mode" data-i="${i}" style="width:66px;font-size:10px" ${dis}>
            <option value="expr"${!t.hash ? ' selected' : ''}>formula</option>
            <option value="hash"${t.hash ? ' selected' : ''}>fingerprint</option>
          </select>
          ${t.hash ? `
            <select class="mm-inp mm-xf-hash" data-i="${i}" style="width:74px;font-size:10px" ${dis}>
              <option value="sha256"${t.hash === 'sha256' ? ' selected' : ''}>sha256</option>
              <option value="sha256d"${t.hash === 'sha256d' ? ' selected' : ''}>sha256d</option>
            </select>
            <input class="mm-inp mm-xf-of" data-i="${i}" style="width:110px;font-size:10px" placeholder="text or {{ctx.name}}" value="${esc(t.of || '')}" ${dis}>
          ` : `
            <input class="mm-inp mm-xf-expr" data-i="${i}" style="width:150px;font-size:10px" placeholder="e.g. (amount*97)/100" value="${esc(t.expr || '')}" ${dis}>
          `}
          ${canEdit ? `<button class="mm-run-btn mm-xf-del" data-i="${i}" title="Remove">✕</button>` : ''}
        </div>`).join('')}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-xf-add" style="width:100%">+ Add a value</button>' : ''}
      <div class="mm-divider"></div>`;
      }
      // W2.3 — notify form (was: raw "to"/"body" JSON only).
      if (isNotify) return `
      <div class="mm-sh" style="margin-top:0">📣 Notify</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px">Tells everybody on the list. 🛰 Needs a runner.</div>
      <div class="mm-fld">
        <label class="mm-lbl">To: one address per line, or {{ctx.name}}</label>
        <textarea class="mm-ta" id="mm-notify-to" style="font-family:monospace;font-size:10px;min-height:44px" ${dis}>${esc((Array.isArray(spec.to) ? spec.to : (spec.to ? [spec.to] : [])).join('\n'))}</textarea>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">Message</label>
        <textarea class="mm-ta" id="mm-notify-body" style="font-size:11px;min-height:52px" ${dis}>${esc(spec.body || '')}</textarea>
      </div>
      <div class="mm-divider"></div>`;
      // W2.6 — foreach form (was: raw "listKey"/"template"/"cap" JSON only).
      if (isForeach) return `
      <div class="mm-sh" style="margin-top:0">🔁 For each item</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px">Repeats for every item of a list an earlier step made. 🛰 Needs a runner.</div>
      <div class="mm-fld">
        <label class="mm-lbl">Which saved list</label>
        <input class="mm-inp" id="mm-foreach-listkey" placeholder="e.g. bidders" value="${esc(spec.listKey || '')}" ${dis}>
      </div>
      <div class="mm-fld" style="width:100px">
        <label class="mm-lbl">What separates the items</label>
        <input class="mm-inp" id="mm-foreach-sep" placeholder="," value="${esc(spec.sep || '')}" ${dis}>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">Record to write. {{ctx.__foreachItem}} is the current item</label>
        <textarea class="mm-ta" id="mm-foreach-record" style="font-family:monospace;font-size:10px;min-height:44px" ${dis}>${esc(spec.template?.record || '')}</textarea>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">Where to publish it: one label or address per line</label>
        <textarea class="mm-ta" id="mm-foreach-anchors" style="font-family:monospace;font-size:10px;min-height:32px" ${dis}>${esc((spec.template?.anchors || []).join('\n'))}</textarea>
      </div>
      <div class="mm-fld" style="width:90px">
        <label class="mm-lbl">At most this many</label>
        <input class="mm-inp" id="mm-foreach-cap" type="number" min="1" value="${Number(spec.cap) || 100}" ${dis}>
      </div>
      <div class="mm-divider"></div>`;
      // W2.7 — sub_workflow picker (was: raw "wfId" string only).
      if (isSubWorkflow) {
        _ensureWfCatalog(() => renderRight());
        const ownIds = [...new Set([
          ...(brd._headlessWfs || []).map(w => w.wfId).filter(Boolean),
          ...(M.S.bc.txHistory?.list?.() || []).map(h => (h.record || '')).filter(r => r.startsWith('MM_WF|') && r.split('|')[3] === brd.id).map(r => r.split('|')[2]),
        ])];
        const otherIds = Object.keys(M._wfCatalog).filter(id => !ownIds.includes(id)).slice(0, 60);
        return `
      <div class="mm-sh" style="margin-top:0">🧩 Another flow inside this one</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px">Runs another published flow and waits until it finishes. 🛰 Needs a runner.</div>
      <div class="mm-fld">
        <label class="mm-lbl">Published flow</label>
        <select class="mm-inp" id="mm-subwf-pick" ${dis}>
          <option value="">— choose, or paste an id below —</option>
          ${ownIds.map(id => `<option value="${esc(id)}"${spec.wfId === id ? ' selected' : ''}>📋 this board: ${esc(id.slice(0, 20))}…</option>`).join('')}
          ${otherIds.map(id => `<option value="${esc(id)}"${spec.wfId === id ? ' selected' : ''}>🧩 ${esc(id.slice(0, 20))}…${M._wfCatalog[id]?.boardId ? ' (flow ' + esc(M._wfCatalog[id].boardId.slice(0, 8)) + '…)' : ''}</option>`).join('')}
        </select>
        <input class="mm-inp" id="mm-subwf-id" style="font-family:monospace;font-size:10px;margin-top:4px" placeholder="or paste the id of a flow" value="${esc(spec.wfId || '')}" ${dis}>
      </div>
      ${(() => {
        // P1-8 — values in and out. Either one turns this step into a CALL:
        // its own run of that flow each time, started with these values.
        const io = _subflowIo(spec);
        const lines = (list, sep) => list.map(x => { const i = x.indexOf('='); return x.slice(0, i) + ' ' + sep + ' ' + x.slice(i + 1); }).join('\n');
        return `
      <div class="mm-fld">
        <label class="mm-lbl">Pass in — one per line: <code>its name = value</code></label>
        <textarea class="mm-inp" id="mm-subwf-inputs" rows="3" style="font-family:monospace;font-size:10px;resize:vertical" placeholder="amount = {{ctx.price}}&#10;note = deposit" ${dis}>${esc(lines(io.inputs, '='))}</textarea>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">Get back — one per line: <code>my name = its name</code></label>
        <textarea class="mm-inp" id="mm-subwf-outputs" rows="2" style="font-family:monospace;font-size:10px;resize:vertical" placeholder="total = doubled" ${dis}>${esc(lines(io.outputs, '='))}</textarea>
      </div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:4px">Fill in either one and each pass starts its own run of that flow. Leave both empty and all passes share one run. If the flow is not yours, its owner has to allow your address (<code>policy.callers</code>).</div>`;
      })()}
      <div class="mm-divider"></div>`;
      }
      // W2.11 — escrow form (was: raw "priceSats"/"lockBlocks"/"beneficiary" JSON only).
      if (isEscrow) return `
      <div class="mm-sh" style="margin-top:0">🔒 Money held until a date</div>
      <div class="mm-fld" style="width:130px">
        <label class="mm-lbl">Price (sats)</label>
        <input class="mm-inp" id="mm-escrow-price" type="number" min="1" value="${Number(spec.priceSats) || ''}" ${dis}>
      </div>
      <div class="mm-fld" style="width:130px">
        <label class="mm-lbl">Held for, blocks (144 ≈ a day)</label>
        <input class="mm-inp" id="mm-escrow-lockblocks" type="number" min="1" value="${Number(spec.lockBlocks) || 144}" ${dis}>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">Who can take it</label>
        <input class="mm-inp" id="mm-escrow-beneficiary" list="mm-step-contacts-dl" style="font-family:monospace;font-size:10px" value="${esc(spec.beneficiary || '')}" placeholder="1Abc… or {{ctx.name}}" ${dis}>
      </div>
      <div style="font-size:9px;color:var(--c-text3);margin:4px 0">If nobody takes it in time, the one who paid can take it back. 🛰 A runner stops here and waits for a person.</div>
      <div class="mm-fld">
        <label class="mm-lbl">Nobody took it in time → go to</label>
        ${_nodePickerHtml('mm-escrow-ontimeout', brd, spec.onTimeout, `${dis}`)}
      </div>
      <div class="mm-divider"></div>`;
      // W6.5 (round-4 plan, H2.4) — token/NFT transfer form.
      if (isTokenTransfer) return `
      <div class="mm-sh" style="margin-top:0">🪙 Send a token</div>
      <div class="mm-fld" style="width:150px">
        <label class="mm-lbl">What kind</label>
        <select class="mm-inp" id="mm-tt-proto" ${dis}>
          <option value="bsv20"${(spec.proto || 'bsv20') === 'bsv20' ? ' selected' : ''}>Coins with a ticker (BSV-20)</option>
          <option value="ordinal"${spec.proto === 'ordinal' ? ' selected' : ''}>One unique item (1Sat ordinal)</option>
        </select>
      </div>
      ${(spec.proto || 'bsv20') === 'bsv20' ? `
      <div class="mm-fld" style="width:130px">
        <label class="mm-lbl">Ticker / id</label>
        <input class="mm-inp" id="mm-tt-tokenid" value="${esc(spec.tokenId || '')}" placeholder="e.g. CLAW" ${dis}>
      </div>
      <div class="mm-fld" style="width:110px">
        <label class="mm-lbl">Amount</label>
        <input class="mm-inp" id="mm-tt-amount" value="${esc(spec.amount ?? '')}" placeholder="123 or {{ctx.name}}" ${dis}>
      </div>` : `
      <div class="mm-fld">
        <label class="mm-lbl">Which item exactly</label>
        <input class="mm-inp" id="mm-tt-outpoint" style="font-family:monospace;font-size:10px" value="${esc(spec.outpoint || '')}" placeholder="transaction id:number, or {{ctx.name}}" ${dis}>
      </div>`}
      <div class="mm-fld">
        <label class="mm-lbl">To</label>
        <input class="mm-inp" id="mm-tt-to" list="mm-step-contacts-dl" style="font-family:monospace;font-size:10px" value="${esc(spec.to || '')}" placeholder="1Abc… or {{ctx.name}}" ${dis}>
      </div>
      <div style="font-size:9px;color:var(--c-text3);margin:4px 0">Opens Contracts → My Assets with everything filled in; the person checks it and confirms. 🛰 A runner cannot do this one: it stops here and waits for a person.</div>
      <div class="mm-divider"></div>`;
      // W2.4 — form_input fields builder (was: raw "fields" JSON array only).
      if (isFormInput) {
        const fields = Array.isArray(spec.fields) ? spec.fields : [];
        return `
      <div class="mm-sh" style="margin-top:0">📝 What to ask</div>
      <div id="mm-forminput-rows">
        ${fields.map((f, i) => `
        <div class="mm-fi-row" data-i="${i}" style="display:flex;gap:4px;margin-bottom:4px;align-items:center;flex-wrap:wrap">
          <input class="mm-inp mm-fi-key" data-i="${i}" style="width:80px;font-size:10px" placeholder="value name" value="${esc(f.key || '')}" ${dis}>
          <input class="mm-inp mm-fi-label" data-i="${i}" style="width:110px;font-size:10px" placeholder="question they see" value="${esc(f.label || '')}" ${dis}>
          <select class="mm-inp mm-fi-type" data-i="${i}" style="width:80px;font-size:10px" ${dis}>
            ${['text', 'number', 'address', 'textarea'].map(t => `<option value="${t}"${(f.type || 'text') === t ? ' selected' : ''}>${t}</option>`).join('')}
          </select>
          <input class="mm-inp mm-fi-default" data-i="${i}" style="width:90px;font-size:10px" placeholder="answer to start with" value="${esc(f.default ?? '')}" ${dis}>
          ${canEdit ? `<button class="mm-run-btn mm-fi-del" data-i="${i}" title="Remove">✕</button>` : ''}
        </div>`).join('')}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-fi-add" style="width:100%">+ Add field</button>' : ''}
      <div class="mm-divider"></div>`;
      }
      // W2.8 — contract_call paramMapping form (was: raw "paramMapping"/
      // "conditions"/"contractNodeId" JSON only). unlockRecipe/unlockBuilder
      // stay JSON-editable (advanced, GC-3 scope) — the Edit tab's "</>"
      // toggle already covers those on the same actionSpec.
      if (isContractCall) {
        const isDeploy = spec.kind === 'contract_deploy';
        /* Simple keeps a contract step in the same business vocabulary as a payment: which contract, which action, which instance, who runs it — plus the locked amount on a deploy… (archive §539) */
        if (!_modeAtLeast('advanced')) return `
      <div class="mm-sh" style="margin-top:0">⛓ ${isDeploy ? 'Contract deploy' : 'Contract action'}</div>
      <div style="font-size:9px;color:var(--c-text3);margin-bottom:6px;line-height:1.45">Simple asks only what the contract should do and who runs it. Parameter sources, the unlock recipe and conditions stay in Advanced.</div>
      <div class="mm-fld">
        <label class="mm-lbl">Contract</label>
        <input class="mm-inp" id="mm-cc-name" value="${esc(spec.contractName || '')}" placeholder="e.g. Escrow" ${dis}>
      </div>
      ${!isDeploy ? `<div class="mm-fld">
        <label class="mm-lbl">Action</label>
        <input class="mm-inp" id="mm-cc-method" value="${esc(spec.methodName || '')}" placeholder="e.g. release" ${dis}>
      </div>` : `<div class="mm-fld">
        <label class="mm-lbl">Amount locked (sats)</label>
        <input class="mm-inp" id="mm-cc-fundsats" type="number" min="0" value="${Number(spec.fundSats) || 0}" ${dis}>
      </div>`}
      ${!isDeploy ? `<div class="mm-fld">
        <label class="mm-lbl">Contract instance (optional for now)</label>
        <select class="mm-inp" id="mm-cc-node" ${dis}>
          <option value="">— choose an instance later —</option>
          ${contractNodes.map(c => `<option value="${esc(c.id)}"${spec.contractNodeId === c.id ? ' selected' : ''}>${esc(c.title || c.id)}${c._contractName ? ' (' + esc(c._contractName) + ')' : ''}</option>`).join('')}
        </select>
        <input class="mm-inp" id="mm-cc-instance" style="font-family:monospace;font-size:10px;margin-top:4px" value="${esc(spec.instanceTxid || '')}" placeholder="or paste instance txid" ${dis}>
      </div>` : ''}
      ${spec.kind === 'sc_cond' ? '' : `<div class="mm-fld">
        <label class="mm-lbl">Who runs this step?</label>
        <select class="mm-inp" id="mm-cc-runby" ${dis}>
          ${RUN_BY.filter(r => !isDeploy || r.deploy).map(r => `<option value="${esc(r.v)}"${_runByOf(spec) === r.v ? ' selected' : ''}>${esc(r.l)}</option>`).join('')}
        </select>
      </div>`}
      <div style="font-size:9px;color:var(--c-text3);margin-top:2px">Switch to Advanced to map parameters, add conditions or tune failure handling.</div>
      <div class="mm-divider"></div>`;
        // F5 — was a bare getAdapter(), which returns null for any adapter
        // whose <script> nobody happened to load; _mmEnsureAdapter kicks off
        // that load and re-renders, so Method/Parameters/the executor badge
        // stop being permanently empty for most of the catalog.
        const adapter = _mmEnsureAdapter(spec.contractName || '');
        const adapterPending = _mmAdapterPending(spec.contractName || '');
        const methodNames = adapter ? Object.keys(adapter.METHODS || {}) : [];
        // Contract-picker datalist (F3 §2.2.4): catalog of installed adapters,
        // optionally filtered to only those with at least one
        // headless-executable method (recipe/builder/permissionless in
        // _coverage.json — lazy-fetched, triggers a re-render on arrival).
        const ccCoverage = _ensureCoverageManifest();
        const ccAllAdapters = window.bc_scrypt_lib?.listAdapters?.() || [];
        const ccAdapterList = (M._mmCcOnlyHeadless && ccCoverage)
          ? ccAllAdapters.filter(a => (a.execKeys || []).some(k => _isHeadlessExecutable(ccCoverage[k])))
          : ccAllAdapters;
        const methodParams = (!isDeploy && adapter?.METHODS?.[spec.methodName]?.params) || [];
        const paramMapping = (spec.paramMapping && typeof spec.paramMapping === 'object') ? spec.paramMapping : {};
        // C3 (flows-contract-chains-fix-plan) — deploy steps get the same literal/wallet/node_state/node_output/expression mapping form call steps already have…
        // (archive §540)
        const paramRows = isDeploy
          ? [
              ...((adapter?.CONSTRUCTOR_PARAMS || []).map(p => ({ key: p.name, label: p.name, type: p.type }))),
              ...((adapter?.STATE_PROPS || []).map(p => ({ key: 'state.' + p.name, label: '@state ' + p.name, type: p.type }))),
            ]
          : methodParams.map(p => ({ key: p.name, label: p.name, type: p.type }));
        const conditions = Array.isArray(spec.conditions) ? spec.conditions : [];
        // Executability transparency (UX audit 2026-07-17): say UP FRONT whether this method can really spend (generic executor exists) or only leaves an SC|I
        // intent breadcrumb… (archive §541)
        const ccRecipe = (!isDeploy && adapter && window.bc_scrypt_lib?.getRecipe) ? (() => {
          try { return window.bc_scrypt_lib.getRecipe(adapter, spec.contractName || '', _getWalletContext()); } catch { return null; }
        })() : null;
        const ccProofReqs = (ccRecipe?.requiresProofs || []).filter(r => r.method === spec.methodName);
        const ccCanSpend = !!(adapter && spec.methodName && window.bc_scrypt_lib?.supportsSpendExecutor?.(adapter, spec.contractName || '', spec.methodName));
        // F3 §2.2.3 — read-only recipe summary (companionInput/payout/guard in
        // plain English) instead of raw unlockRecipe/unlockBuilder JSON.
        const ccExecKey = (!isDeploy && spec.contractName && spec.methodName)
          ? `${String(spec.contractName).replace(/[^a-z0-9]/gi, '').toLowerCase()}.${String(spec.methodName).replace(/[^a-z0-9]/gi, '').toLowerCase()}`
          : null;
        const ccRecipeSummary = ccExecKey ? _ensureRecipeSummary(ccExecKey) : null;
        const ccChecklist = (() => {
          const rows = [];
          const add = (ok, label, fix) => rows.push({ ok, label, fix });
          add(!!spec.contractName, 'Choose the contract', 'Take a ready-made action or type its name.');
          if (!isDeploy) add(!!(spec.contractNodeId || spec.instanceTxid), 'Choose which one exactly', 'One from this flow, or the id of the transaction that created it.');
          if (!isDeploy) add(!!spec.methodName, 'Choose what the contract should do', 'Choose an action.');
          add(spec.kind === 'sc_cond' || !!_runByOf(spec), 'Choose who signs or runs it', 'Use “Not sure?” to answer this in plain language.');
          if (paramRows.length) {
            const mapped = paramRows.filter(r => paramMapping[r.key] && Object.keys(paramMapping[r.key]).some(k => paramMapping[r.key][k] !== '' && paramMapping[r.key][k] != null)).length;
            add(mapped >= paramRows.length, `Provide the required data (${mapped}/${paramRows.length})`, 'Type it, use your wallet, or take it from an earlier step.');
          }
          const ready = rows.every(r => r.ok) && !adapterPending && (!!adapter || !spec.contractName);
          return { rows, ready };
        })();
        // Fix 2026-07-18 (F5): merge the static adapter catalog (_summary.json)
        // into the name datalist so it works BEFORE any adapter JS is loaded
        // (previously empty until the user visited the Contracts module).
        // Skipped under "only headless-executable" — catalog has no execKeys.
        if (!M._mmContractCatalog && !M._mmContractCatalogP) _ensureContractCatalog().then(() => renderRight());
        const ccLoadedNames = new Set(ccAdapterList.map(a => a.contract));
        const ccCatalogExtra = (!M._mmCcOnlyHeadless && M._mmContractCatalog)
          ? M._mmContractCatalog.filter(c => !ccLoadedNames.has(c.name)).map(c => c.name)
          : [];
        // 2026-08-08 (taxonomy audit §5.4) — the recipe picker. They were never separate actions — they were THIS action with the fields already typed in.
        // (archive §542)
        /* ── 2026-08-09 (flows audit F3) — GROUPED by contract — This was a flat <select> of 172 options sorted verified-first, which had two problems worth fixing together: 1. (archive §54) */
        const ccRecipeGroups = (!isDeploy && ccCoverage) ? (() => {
          const byContract = new Map();
          for (const [k, v] of Object.entries(ccCoverage)) {
            if (!_isBrowserExecutable(v)) continue;
            const [c, m] = k.split('.');
            if (!c || !m) continue;
            if (!byContract.has(c)) byContract.set(c, []);
            byContract.get(c).push({
              k, c, m,
              verified: !!v.verifiedTxid, auth: v.authClass || '',
              proof: !!v.proofGated, headless: _isHeadlessExecutable(v),
              // The opening claim of aaa-platform-master-plan-2026-08-10 is that this picker offers 245 methods while the production runner will execute 1. (archive
              // §543)
              untested: !v.verifiedTxid && !v.headlessRecipe && !v.headlessBuilder && !v.recipeShape,
            });
          }
          const groups = [...byContract.entries()].map(([c, items]) => {
            items.sort((a, b) => (b.verified - a.verified) || a.m.localeCompare(b.m));
            return { c, items, verified: items.some(i => i.verified) };
          });
          groups.sort((a, b) => (b.verified - a.verified) || a.c.localeCompare(b.c));
          return groups;
        })() : [];
        const ccRecipeCount = ccRecipeGroups.reduce((n, g) => n + g.items.length, 0);
        // Funnel width, shown to the person choosing rather than left in a
        // review document (check-adapter-catalog-coverage.mjs measures the same
        // two numbers as a gate; this is the same truth at the point of decision).
        const ccUntestedCount = ccRecipeGroups.reduce((n, g) => n + g.items.filter(i => i.untested).length, 0);
        const ccVerifiedCount = ccRecipeGroups.reduce((n, g) => n + g.items.filter(i => i.verified).length, 0);
        return `
      ${/* G7 — Contracts has a ❓ Help tab wired per view; Flows had two help
            links in the whole module (wf-compile, wf-run) and none to the
            contract chapters that explain what any of this is. */''}
      <div class="mm-sh" style="margin-top:0;display:flex;align-items:center;gap:6px">
        <span>⛓ ${isDeploy ? 'Contract deploy' : 'Contract step'}</span>
        <a href="/help#sc-what" target="_blank" rel="noopener" style="margin-left:auto;font-size:9px;font-weight:400;text-transform:none;letter-spacing:0;color:var(--c-text3);text-decoration:none"
           title="What these contracts are and how to use them in a flow">❓ Help</a>
      </div>
      <div id="mm-cc-checklist" style="margin:0 0 8px;padding:7px 8px;border:1px solid var(--c-border);border-radius:6px;background:var(--c-bg2);font-size:9px;line-height:1.5">
        <div style="font-size:10px;font-weight:700;color:${ccChecklist.ready ? '#3fb950' : 'var(--c-text2)'};margin-bottom:3px">${ccChecklist.ready ? '✅ Contract step ready to review' : 'Set up this contract step'}</div>
        ${ccChecklist.rows.map(r => `<div style="color:${r.ok ? 'var(--c-text3)' : '#f0883e'}">${r.ok ? '✓' : '○'} ${esc(r.label)}${r.ok ? '' : ` — ${esc(r.fix)}`}</div>`).join('')}
        ${!isDeploy && spec.methodName ? `<div style="margin-top:4px;color:${ccCanSpend ? '#3fb950' : '#f0883e'}">${ccCanSpend
          ? `Result: a compatible executor can build a real ${esc(spec.contractName || 'contract')}.${esc(spec.methodName)}() spend.`
          : `Result: this records a request for ${esc(spec.contractName || 'contract')}.${esc(spec.methodName)}(); a person must complete the actual contract spend.`}</div>` : ''}
      </div>
      ${/* G6 — one thing, six names on this screen: "contract node", "instance", "deployed instance", contractNodeId, instanceTxid, entityRef. (archive §544) */''}
      ${!isDeploy ? `<div style="font-size:9px;color:var(--c-text3);margin:-2px 0 6px;line-height:1.45">Choose which contract to use: one from this flow, or any other by the id of the transaction that created it.</div>` : ''}
      ${!isDeploy ? `
      <div class="mm-fld">
        <label class="mm-lbl">📋 Ready-made actions</label>
        <select class="mm-inp" id="mm-cc-recipe" ${dis}>
          <option value="">${ccCoverage ? `— ${ccRecipeCount} actions of ${ccRecipeGroups.length} contracts —` : 'loading…'}</option>
          ${ccRecipeGroups.map(g => `<optgroup label="${g.verified ? '⚡ ' : ''}${esc(g.c)} — ${g.items.length}">${
            g.items.map(r => `<option value="${esc(r.k)}"${r.k === ccExecKey ? ' selected' : ''}>${r.verified ? '⚡ ' : ''}${esc(r.m)}()${r.headless ? ' · 🤖 runner can do it' : ''}${r.proof ? ' · needs proof' : ''}${r.untested ? ' · ⚠ never tried' : ''}${r.auth ? ' · ' + esc(r.auth) : ''}</option>`).join('')
          }</optgroup>`).join('')}
        </select>
        <div style="font-size:9px;color:var(--c-text3);margin-top:3px">⚡ used with real money already · 🤖 a runner can do it on its own · <b>⚠ never tried</b> with real money: you would be the first, and a mistake in a contract cannot be undone. The rest need a signature from you or the person you name. Choosing one fills in the contract and the action; you add the values.</div>
        ${ccUntestedCount ? `<div style="font-size:9px;color:var(--c-text3);margin-top:3px">Of these ${ccRecipeCount} actions, <b>${ccVerifiedCount}</b> were used with real money and <b>${ccUntestedCount}</b> are marked ⚠.</div>` : ''}
        ${/* G1 — every contract entry point in the product asks "which contract?", which is the wrong first question for someone who knows what they want to HAPPEN (an escrow, an auction… (archive §545) */''}
        ${!spec.contractName ? `<div style="font-size:9px;color:var(--c-text3);margin-top:5px;padding:5px 7px;background:var(--c-bg2);border-radius:5px;line-height:1.5">
          Know what you want to happen, not which contract does it?
          <a href="#" id="mm-cc-tpl" style="color:var(--c-accent)">📋 Start from a ready-made process</a> such as held money, an auction or crowdfunding, with the contract, steps and people already set up.
        </div>` : ''}
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">Contract from this flow</label>
        <select class="mm-inp" id="mm-cc-node" ${dis}>
          <option value="">— not here: give its id below —</option>
          ${contractNodes.map(c => {
            // extra #2 — mark the nodes that ARE the contract this step calls. (archive §546)
            const match = spec.contractName && String(c._contractName || '').toLowerCase() === String(spec.contractName).toLowerCase();
            return `<option value="${esc(c.id)}"${spec.contractNodeId === c.id ? ' selected' : ''}>${match ? '⛓ ' : ''}${esc(c.title || c.id)}${c._contractName ? ' (' + esc(c._contractName) + ')' : ''}</option>`;
          }).join('')}
        </select>
        ${(() => {
          if (!spec.contractName || spec.contractNodeId || spec.instanceTxid) return '';
          const matches = contractNodes.filter(c => String(c._contractName || '').toLowerCase() === String(spec.contractName).toLowerCase());
          if (!matches.length) return `<div style="font-size:9px;color:#d29922;margin-top:3px">There is no ${esc(spec.contractName)} on this flow yet. Add one, or give its id below.</div>`;
          return `<div style="font-size:9px;color:var(--c-text3);margin-top:3px">⛓ ${matches.length} ${esc(spec.contractName)} on this board: choose above.</div>`;
        })()}
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">…or the id of the transaction that created it</label>
        <input class="mm-inp" id="mm-cc-instance" style="font-family:monospace;font-size:10px" value="${esc(spec.instanceTxid || '')}" placeholder="transaction id" ${dis}>
        <div style="font-size:9px;color:var(--c-text3);margin-top:3px">It can also come from this flow: <code>{{step:&lt;step&gt;.txid}}</code> is a contract created by an earlier step, <code>{{ctx.&lt;name&gt;}}</code> is a saved value.</div>
      </div>` : `
      <div class="mm-fld">
        <label class="mm-lbl">Remember the new contract in</label>
        <select class="mm-inp" id="mm-cc-bindnode" ${dis}>
          <option value="">— this step —</option>
          ${contractNodes.map(c => `<option value="${esc(c.id)}"${spec.contractNodeId === c.id ? ' selected' : ''}>${esc(c.title || c.id)}${c._contractName ? ' (' + esc(c._contractName) + ')' : ''}</option>`).join('')}
        </select>
        <div style="font-size:9px;color:var(--c-text3);margin-top:3px">When the contract is created, its id is saved there, so later steps can use it.</div>
      </div>`}
      <div class="mm-fld">
        <label class="mm-lbl">Contract name</label>
        <input class="mm-inp" id="mm-cc-name" list="mm-cc-name-dl" value="${esc(spec.contractName || '')}" placeholder="e.g. Escrow" ${dis}>
        <datalist id="mm-cc-name-dl">${ccAdapterList.map(a => `<option value="${esc(a.contract)}">`).join('')}${ccCatalogExtra.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
        <label style="display:flex;align-items:center;gap:4px;font-size:9px;color:var(--c-text3);margin-top:3px">
          <input type="checkbox" id="mm-cc-onlyheadless" ${M._mmCcOnlyHeadless ? 'checked' : ''} ${dis}>
          only those a runner can do on its own${!ccCoverage ? ' (loading…)' : ` (${ccAdapterList.length}/${ccAllAdapters.length})`}
        </label>
      </div>
      ${!isDeploy ? `
      <div class="mm-fld">
        <label class="mm-lbl">Action${methodNames.length ? ` <span style="opacity:.6;font-weight:400">(${methodNames.length} on ${esc(spec.contractName)})</span>` : ''}</label>
        <input class="mm-inp" id="mm-cc-method" list="mm-cc-method-dl" value="${esc(spec.methodName || '')}" placeholder="what to do with it" ${dis}>
        <datalist id="mm-cc-method-dl">${methodNames.map(m => `<option value="${esc(m)}">`).join('')}</datalist>
        ${/* F5 — say which of the three states we're in instead of showing an
              empty dropdown that looks like "this contract has no methods". */''}
        ${!spec.contractName ? `<div style="font-size:9px;color:var(--c-text3);margin-top:3px">Choose a contract and its actions appear here.</div>`
          : adapterPending ? `<div style="font-size:9px;color:var(--c-text3);margin-top:3px">Loading the actions of ${esc(spec.contractName)}…</div>`
          : !adapter ? `<div style="font-size:9px;color:#d29922;margin-top:3px">“${esc(spec.contractName)}” is not a contract we know, so its actions cannot be listed. Check the name, or add the contract in ⛓ Contracts first.</div>`
          : !methodNames.length ? `<div style="font-size:9px;color:#d29922;margin-top:3px">${esc(spec.contractName)} has no actions.</div>` : ''}
      </div>` : `
      <div class="mm-fld" style="width:140px">
        <label class="mm-lbl">Money to put in, sats</label>
        <input class="mm-inp" id="mm-cc-fundsats" type="number" min="0" value="${Number(spec.fundSats) || 0}" ${dis}>
      </div>`}
      ${/* G4 — one question where there used to be two contradicting fields (Execute mode + 👤 Actor). (archive §547) */''}
      ${spec.kind === 'sc_cond' ? '' : (() => {
        const cur = _runByOf(spec);
        const opts = RUN_BY.filter(r => !isDeploy || r.deploy);
        return `
      <div class="mm-fld">
        <label class="mm-lbl" style="display:flex;align-items:baseline;gap:8px">
          <span>👤 Who runs this step</span>
          ${dis ? '' : '<button id="mm-cc-runby-wiz" style="margin-left:auto;background:none;border:1px solid var(--c-border,#30363d);color:var(--c-accent,#58a6ff);border-radius:5px;font-size:9px;padding:2px 7px;cursor:pointer" title="Answer one or two plain questions and this is filled in for you">Not sure? &rarr;</button>'}
        </label>
        <select class="mm-inp" id="mm-cc-runby" ${dis}>
          ${opts.map(r => `<option value="${esc(r.v)}"${cur === r.v ? ' selected' : ''}>${esc(r.l)}</option>`).join('')}
        </select>
        <div style="font-size:9px;color:var(--c-text3);margin-top:3px;line-height:1.45">${esc(RUN_BY_HINT[cur] || '')}</div>
        ${cur === 'participant' ? `<div style="font-size:9px;color:var(--c-text3);margin-top:3px">Name them in <b>👤 Who performs it</b> below.</div>` : ''}
      </div>`;
      })()}
      ${/* G2 — the panel listed everything that could be WRONG (preflight) and nothing about what will actually happen if it is right. (archive §548) */''}
      ${spec.kind === 'sc_cond' ? '' : (() => {
        const cur = _runByOf(spec);
        const who = {
          me_now: 'you, from your Outbox', me_step: 'you, once earlier steps finish',
          runner: 'the runner, with its own key', participant: 'the person you name',
          contract_auto: 'whoever the contract names', cosign: 'enough of the signers the contract names',
        }[cur] || 'you';
        const what = isDeploy
          ? `create a new <b>${esc(spec.contractName || '(choose a contract)')}</b> contract`
          : `call <b>${esc(spec.contractName || '?')}.${esc(spec.methodName || '?')}()</b>`;
        const bindTitle = (() => {
          if (!isDeploy) return '';
          const n = spec.contractNodeId ? getNode(brd, spec.contractNodeId) : null;
          return n ? esc(n.title || n.id) : 'this step';
        })();
        const costs = [];
        if (isDeploy) costs.push(`${Math.max(1, Number(spec.fundSats) || 1)} sat goes into the contract`);
        else costs.push('1 sat for each label it is published under');
        costs.push('the network fee, paid by whoever signs');
        return `
      <div style="font-size:9px;color:var(--c-text2);margin:2px 0 8px;padding:6px 8px;background:var(--c-bg2);border-radius:5px;line-height:1.55;border-left:2px solid var(--c-accent)">
        <b>When this step runs:</b> ${what}, signed by ${esc(who)}.<br>
        ${isDeploy ? `The id of the new contract is saved in <b>${bindTitle}</b>, so later steps can use it.<br>` : ''}
        <b>Costs:</b> ${costs.join(' · ')}.
        ${cur === 'me_now' || cur === 'me_step' ? ' Nothing is sent until you approve it in the Outbox.' : ''}
      </div>`;
      })()}
      ${!isDeploy && spec.methodName && adapter ? `
      <div style="font-size:9px;margin:2px 0 4px;color:${ccCanSpend ? '#22c55e' : 'var(--c-text3)'}">${ccCanSpend ? '⚡ A runner can do this for real.' : '📌 This step only writes down the request. A person then does it in the contract.'}</div>
      ${ccProofReqs.length ? `<div style="font-size:9px;color:#f59e0b;margin:2px 0 6px">⚠ ${esc(spec.methodName)}() needs a proof from the blockchain${_modeAtLeast('expert') ? ` (${esc(ccProofReqs.map(r => `${r.name}:${r.kind}`).join(', '))})` : ''}, and most runners cannot supply it on their own.</div>` : ''}
      <div style="font-size:9px;color:var(--c-text3);margin:2px 0 6px;padding:4px 6px;background:var(--c-bg2);border-radius:4px;line-height:1.4">${esc(ccRecipeSummary || 'Loading…')}</div>` : ''}
      ${paramRows.length ? `
      <div class="mm-sh">Values for the contract</div>
      <div id="mm-cc-params">
        ${paramRows.map(row => {
          const pd = paramMapping[row.key] || {};
          const ptype = pd.type || 'literal';
          return `
        <div class="mm-cc-prow" data-p="${esc(row.key)}" style="display:flex;gap:4px;align-items:center;margin-bottom:4px;flex-wrap:wrap">
          <span style="font-size:10px;color:var(--c-text3);min-width:64px">${esc(row.label)}${row.type ? `<span style="opacity:.6;font-size:9px"> ${esc(row.type)}</span>` : ''}</span>
          ${/* Задача 3.2 (flows-beginner-clarity-plan-2026-08-23) — this select was ungated, so the single most technical control in the module — an expression editor over live contract state… Same rule as everywhere else here: hiding a control must never edit the flow. (archive §549) */''}
          ${(() => {
            const SIMPLE_PTYPES = ['literal', 'wallet'];
            const PTYPE_WORDS = { literal: 'a value', wallet: 'my wallet', node_state: 'contract data', node_output: 'another step', expression: 'a formula' };
            const types = _modeAtLeast('advanced')
              ? PARAM_MAPPING_TYPES
              : PARAM_MAPPING_TYPES.filter(t => SIMPLE_PTYPES.includes(t) || t === ptype);
            return `<select class="mm-inp mm-cc-ptype" data-p="${esc(row.key)}" style="width:112px;font-size:10px" ${dis}>
            ${_wordOpts(types.map(t => [t, PTYPE_WORDS[t] || t]), ptype)}
          </select>${(!_modeAtLeast('advanced') && !SIMPLE_PTYPES.includes(ptype))
              ? '<span style="font-size:9px;color:var(--c-text3)" title="Set in a higher detail level. It keeps working; switch to Advanced to change it.">· advanced</span>' : ''}`;
          })()}
          ${ptype === 'literal' ? `<input class="mm-inp mm-cc-pval" data-p="${esc(row.key)}" data-f="value" style="width:120px;font-size:10px" placeholder="value or {{ctx.name}}" value="${esc(pd.value ?? '')}" ${dis}>` : ''}
          ${ptype === 'wallet' ? `<select class="mm-inp mm-cc-pval" data-p="${esc(row.key)}" data-f="field" style="width:80px;font-size:10px" ${dis}>${_wordOpts([['pkh', 'key hash'], ['pubkey', 'public key'], ['addr', 'address']], pd.field)}</select>` : ''}
          ${ptype === 'node_state' || ptype === 'node_output' ? `
            <select class="mm-inp mm-cc-pnode" data-p="${esc(row.key)}" style="width:90px;font-size:10px" ${dis}>
              <option value="">step…</option>
              ${(brd.nodes || []).map(n => `<option value="${esc(n.id)}"${pd.fromNode === n.id ? ' selected' : ''}>${esc(String(n.title || n.id).slice(0, 20))}</option>`).join('')}
            </select>
            <input class="mm-inp mm-cc-pval" data-p="${esc(row.key)}" data-f="field" style="width:80px;font-size:10px" placeholder="${ptype === 'node_state' ? 'field in the contract' : 'which part'}" value="${esc(pd.field || '')}" ${dis}>` : ''}
          ${ptype === 'expression' ? FIELD_WIDGETS.expr('', pd.expr, { cls: 'mm-cc-pval', attrs: `data-p="${esc(row.key)}" data-f="expr"`, width: '140px', placeholder: 'e.g. price * 2', dis }) : ''}
        </div>`;
        }).join('')}
      </div>` : ''}
      ${(!isDeploy && _modeAtLeast('advanced')) ? _secHtml(`${node.id}:st:conds`,
        'Conditions — gate before this step runs',
        `<div id="mm-cc-conds">
        ${conditions.map((c, i) => `
        <div class="mm-cc-cond-row" data-i="${i}" style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;margin-bottom:4px">
          <select class="mm-inp mm-cc-cond-type" data-i="${i}" style="width:${_modeAtLeast('expert') ? 190 : 118}px;font-size:10px" ${dis}>
            ${_wordOpts(COND_TYPES, c.type || 'ctx_check')}
          </select>
          ${_condFieldsHtml('mm-cc-cond', i, c, brd, contractNodes)}
          ${canEdit ? `<button class="mm-run-btn mm-cc-cond-del" data-i="${i}" title="Remove">✕</button>` : ''}
        </div>`).join('')}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-cc-cond-add" style="width:100%">+ Add condition</button>' : ''}
      ${spec.kind === 'sc_cond' ? `
      <div class="mm-divider"></div>
      <div class="mm-fld">
        <label class="mm-lbl" >How many have to hold</label>
        <select class="mm-inp" id="mm-cc-agg" ${dis}>
          <option value="AND"${String(spec.aggregation || 'AND').toUpperCase() !== 'OR' ? ' selected' : ''}>All of them</option>
          <option value="OR"${String(spec.aggregation || '').toUpperCase() === 'OR' ? ' selected' : ''}>Any one of them</option>
        </select>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">✓ If so, go to (empty: the next step)</label>
        ${_nodePickerHtml('mm-cc-goto-met', brd, spec.gotoMet, `${dis}`)}
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">✗ If not, go to (empty: the next step)</label>
        ${_nodePickerHtml('mm-cc-goto-unmet', brd, spec.gotoUnmet, `${dis}`)}
      </div>
      <div style="font-size:10px;color:var(--c-text3)">If the runner cannot read the contract, the flow pauses. It does not treat that as “no”.</div>` : ''}`,
        // A gate that exists must be visible — an invisible precondition is
        // exactly the thing that makes a run look mysteriously stuck.
        conditions.length > 0,
        { n: conditions.length || '', nOn: true,
          sub: conditions.length ? (String(spec.aggregation || 'AND').toUpperCase() === 'OR' ? 'any of them' : 'all of them') : 'always runs' }) : ''}
      ${_modeAtLeast('expert') ? '<div style="font-size:9px;color:var(--c-text3);margin-top:4px">Recipe details are in the raw JSON.</div>' : ''}
      <div class="mm-divider"></div>`;
      }
      return '';
    };

    const KINDS = [
      ['me', '👤 Me'],
      ['addr', '📨 Another person'],
      ['group', '👥 A group: some of them have to agree'],
      ['task_winner', '🏆 Whoever won a task'],
      ['contract_role', '⛓ Somebody a contract names'],
      ['token_holder', '⛃ Anyone who holds a token'],       // W4.1 (round-4 plan)
      ['role', '🎭 A role in this flow'],                // W4.3 (round-4 plan)
      ['agent', '🤖 An agent'],               // C4 — engine support predates this UI entry (was raw-JSON-only)
    ];
    const EXTRACT_FROM = [
      ['rec', 'record field', 'One field of the record this step wrote, by its number'],
      ['recjson', 'field inside JSON', 'A value inside the JSON of the record'],
      ['state', 'contract data', 'Something a contract holds'],
      ['txid', 'transaction id', 'The id of this step’s transaction'],
      ['payment', 'amount paid', 'How much arrived, for a step that waits for a payment'],
      ['recAll', 'many records', 'Counts or adds up all matching records'],
    ];
    const RECALL_AGG = [['count', 'how many'], ['sum', 'total'], ['max', 'largest'], ['min', 'smallest'], ['list', 'all of them']];
    // Задача 3.2 — the full vocabulary; which of it Simple offers is decided at
    // the <select> below, not here, so the compiler's set stays one list.
    const PARAM_MAPPING_TYPES = ['literal', 'wallet', 'node_state', 'node_output', 'expression'];

    const preflightIssues = _stepPreflightIssues(node, spec, brd);
    /* E1 — Simple hides CONTROLS, never PROBLEMS. (archive §550) */
    const _taggedIssues = preflightIssues.map(i => (i && typeof i === 'object')
      ? i
      : { msg: i, mode: 'simple', field: 'other' });   // defensive: a plain string stays visible everywhere
    // C5 — a validation LOOP: the author edited this step and the same class of problem is still here. Recorded per node per field-class, never per
    // keystroke. (archive §551)
    try { _fxNoteIssueLoop(node, preflightIssues); } catch {}
    const _visibleIssues = _taggedIssues.filter(i => _modeAtLeast(i.mode));
    // Read by _actionPicker below. Declared here rather than beside the
    // innerHTML it feeds: the picker is a closure over it, and only the call
    // order kept that out of the temporal dead zone.
    const activeAuthorMode = _authorMode();
    // ── The action picker used to live in Edit next to the raw JSON, which made a
    // textarea the step's first screen. It now sits above the form, grouped by
    // domain (KIND_REG) with role/colour, so "what kind of step is this" reads
    // before any configuring.
    const _isFlow = !authoringSpec.kind && !node.parentId && getChildren(brd, node.id).length > 0;
    const _actionPicker = () => {
      if (node.type !== 'workflow') return '';
      // BUG #55 (52-long-tour-bugs.md, Act 53): this used to pass the NORMALIZED `spec` (post-_normSpec) into _kindKey, but every preset in `list` below
      // carries its raw… For any kind _normSpec renames outright — grant_invite → grant, payment{rail:split} → payment_split, payment{rail:cltv} → escrow,
      // branch{mode:value} → switch… (archive §552)
      const curKey = _kindKey(node, authoringSpec);
      const curDef = KIND_REG[curKey] || {};
      const list = PRESETS.workflow || [];
      const fullActionList = _modeAtLeast('advanced');
      // 2026-08-08: grouped by PRESET_GROUPS (the preset's own `g`) rather than by KIND_REG role. (archive §553)
      const groups = {};
      list.forEach((p, i) => {
        const key = _kindKey({ type: 'workflow' }, p.spec || {});
        // Simple is a deliberately small decision set. Keep the current
        // advanced action as a single preserved option so switching modes can
        // never rewrite a step, but do not make every advanced preset compete
        // with the business actions on the first screen.
        if (!fullActionList && !SIMPLE_ACTION_KINDS.has(key) && key !== curKey) return;
        const g = p.g || 'other';
        const label = (!fullActionList && key === curKey && !SIMPLE_ACTION_KINDS.has(key))
          ? `⚙ Current: ${p.label} (Advanced)` : p.label;
        (groups[g] ||= []).push({ i, label });
      });
      const curIdx = list.findIndex(p => _kindKey({ type: 'workflow' }, p.spec || {}) === curKey);
      const color = DOMAIN_COLORS[curDef.dom] || 'var(--c-text3)';
      const trust = _trustOf(curDef, spec, node);
      const badge = TRUST_BADGES[trust];
      const simpleCards = activeAuthorMode === 'simple'
        ? Object.values(groups).flat().map(o => {
            // D-09 fix — old line double-printed the icon (def.ico plus the
            // preset label's own emoji) and `p.label || o.label` always picked
            // p.label, so o.label's "⚙ Current (Advanced)" annotation never won.
            return `<button type="button" class="mm-simple-action-card${o.i === curIdx ? ' on' : ''}" data-action-index="${o.i}" aria-pressed="${o.i === curIdx ? 'true' : 'false'}" ${dis}>
              <b>${esc(o.label)}</b>
            </button>`;
          }).join('')
        : '';
      return `
      <div class="mm-sh mm-action-surface-title" style="margin-top:0">${_authorMode() === 'simple' ? '✓ What should happen?' : _authorMode() === 'advanced' ? '⚙ What should happen?' : '&lt;/&gt; What should happen?'}</div>
      ${simpleCards ? `${_isFlow ? '<div class="fs-s" style="margin-bottom:8px">This is the flow itself. Its steps are in the list.</div>' : ''}<details class="mm-simple-pick"${spec.kind || _isFlow ? '' : ' open'}><summary>${spec.kind ? esc((curDef.ico || '') + ' ' + (curDef.l || 'Action')) + ' <span>Change</span>' : 'Choose what this step does'}</summary><div class="mm-simple-action-grid" role="group" aria-label="Choose a business action">${simpleCards}</div></details>` : ''}
      <div class="mm-fld"${simpleCards ? ' hidden' : ''}>
        <select class="mm-inp" id="mm-step-action-kind" ${dis}>
          ${spec.kind ? '' : '<option value="" selected>— choose an action —</option>'}
          ${PRESET_GROUPS.filter(G => groups[G.g]).map(G => `<optgroup label="${esc(G.ico + ' ' + G.l)}">${
            groups[G.g].map(o => `<option value="${o.i}"${o.i === curIdx ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
          }</optgroup>`).join('')}
          ${groups.other ? `<optgroup label="Other">${groups.other.map(o => `<option value="${o.i}"${o.i === curIdx ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</optgroup>` : ''}
        </select>
      </div>
      ${spec.kind && simpleCards ? '' : spec.kind ? `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;margin:-2px 0 8px;font-size:10px;color:var(--c-text3)">
        <span style="font-size:12px">${curDef.ico || '⚙'}</span>
        <span style="color:${color};font-family:monospace;text-transform:uppercase;font-size:9px;letter-spacing:.05em">${esc(_modeAtLeast('expert') ? `${curDef.role || ''} · ${curDef.dom || ''}` : (PRESET_GROUPS.find(G => G.g === list[curIdx]?.g)?.l || ''))}</span>
        ${badge ? `<span class="mm-ntrust mm-trust-${esc(trust)}" title="${esc(badge.t)}">${badge.ico} ${esc(badge.l)}</span>` : ''}
        <span style="flex:1 0 100%;opacity:.8">${(() => { try { return _kindOf(node, brd).sum; } catch { return ''; } })()}</span>
      </div>` : _isFlow ? '' : canEdit
        ? `<div style="font-size:10px;color:#d29922;margin:-2px 0 8px">⚠ Choose what should happen: until then the step does nothing.</div>`
        /* Read-only: same fact, no call to action. Telling someone to fix a
           step whose every control is disabled is what made the picker read
           as broken rather than locked. */
        : `<div style="font-size:10px;color:var(--c-text3);margin:-2px 0 8px">The author has not chosen an action for this step yet.</div>`}
      ${!fullActionList && spec.kind && curKey && !SIMPLE_ACTION_KINDS.has(curKey)
        ? `<div style="font-size:9px;color:var(--c-text3);margin:-3px 0 8px">This step uses an Advanced action. It stays active here; switch to Advanced to choose another technical action.</div>` : ''}`;
    };

    // D-05/D-06 fix — single source of truth for "does Advanced actually
    // render a control for this field, or is it Expert-JSON-only". The two
    // banners used to point at Advanced for fields it doesn't cover.
    const _isWaitKindForRetry = isStateWait || isPaymentWait || isDocSigWait || isTimerWait;
    const _showsRetrySection = _isWaitKindForRetry || (!isActorless && !isEscrow && !isTokenTransfer && !isContractCall && !isFormInput && !isPayment && !isPaymentSplit && !isGrant);
    // P1#12 — actor.deadline/timeout/onTimeout: same gate the 👤 Actor
    // section itself renders under (G4's runBy carve-out). Was missing from
    // this table entirely.
    const _showsActorTimingFields = !isActorless && (!isRunByGoverned || _runByOf(spec) === 'participant');
    const _fieldEditorModes = {
      retry:      _showsRetrySection ? 'advanced' : 'expert',
      onError:    _showsRetrySection ? 'advanced' : 'expert',
      onTimeout:  _isWaitKindForRetry ? 'advanced' : 'expert', // spec.onTimeout (wait/escrow's own) — escrow never shows this section, so its onTimeout is Expert-only too
      timeout:    'expert',   // top-level spec.timeout has no structured editor anywhere — only actor.timeout does, a different field
      conditions: (isContractCall && spec.kind !== 'contract_deploy') ? 'advanced' : 'expert',
      paramMapping: isContractCall ? 'advanced' : 'expert',
      unlockRecipe: 'expert', // no structured editor exists for this field in any mode
      'actor.deadline':  _showsActorTimingFields ? 'advanced' : 'expert',
      'actor.timeout':   _showsActorTimingFields ? 'advanced' : 'expert',
      'actor.onTimeout': _showsActorTimingFields ? 'advanced' : 'expert',
    };
    panelEl.innerHTML = `
      <div class="mm-mode-layout" data-author-mode="${esc(activeAuthorMode)}">
      <div class="mm-step-region mm-step-region-outcomes">
      ${_modePrimarySurfaceHtml(node, brd, spec, extract)}
      </div>
      <div class="mm-step-region mm-step-region-business">
      ${_actionPicker()}
      ${_visibleIssues.length ? `
      <div style="background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.3);border-radius:6px;padding:6px 8px;margin-bottom:8px;font-size:10px;color:#f59e0b">
        ${canEdit ? '' : '<div style="opacity:.75;margin-bottom:3px">Still unfinished in the author\u2019s flow — not something you can fix here:</div>'}
        ${_visibleIssues.map(i => `<div>⚠ ${esc(i.msg)}</div>`).join('')}
      </div>` : ''}
      ${_hiddenIssuesBannerHtml(_taggedIssues, _fieldEditorModes)}
      ${_hiddenSettingsStripHtml(spec, extract, _fieldEditorModes)}
      ${stepConfigHtml()}
      </div>
      <div class="mm-step-region mm-step-region-responsibility">
      ${/* G4 — on a contract_call/contract_deploy step "who runs this" is now asked once, above, by the runBy control. (archive §554) */''}
      ${!isActorless && (!isRunByGoverned || _runByOf(spec) === 'participant') ? `
      ${/* ── 👤 Actor (2026-08-08) Collapsible, and closed at its default. Opens by itself the moment the actor is anything but 'me', or a deadline/timeout/escalation is set — the same rule the retry section below already uses, so a delegated step is never hidden. (archive §555) */''}
      ${_secHtml(`${node.id}:st:actor`, '👤 Who performs it', `
      ${/* Задача 4.3 (flows-beginner-clarity-plan-2026-08-23) — this line said "compiles into a WF_ASSIGN … + a wait for their signed WF_STEP|done" to EVERY author, in every mode. (archive §556) */''}
      <div style="font-size:10px;color:var(--c-text3);margin-bottom:6px">${_modeAtLeast('expert')
        ? 'They get a WF_ASSIGN record (a card in their Inbox) and the flow waits for their signed WF_STEP|done.'
        : `If it is not you, the step appears in the Inbox of that ${_conceptChipHtml('actor')}, and the flow waits for them.`}</div>
      <div class="mm-fld">
        <select class="mm-inp" id="mm-step-actor-kind" ${dis}>
          ${/* G4 — on a contract_call/contract_deploy step this section is only reachable via runBy 'participant', so "Me" here would mean "nobody is named", i.e. a different runBy value. (archive §557) */''}
          ${KINDS.filter(([v]) => !(isRunByGoverned && v === 'me')).map(([v, l]) => `<option value="${v}"${kind === v ? ' selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      ${kind === 'addr' ? `
      <div class="mm-fld">
        <label class="mm-lbl">Participant address</label>
        <input class="mm-inp" id="mm-step-actor-addr" list="mm-step-contacts-dl" value="${esc(/^<[A-Z]+:/.test(actor.addr || '') ? '' : actor.addr || '')}" placeholder="1Abc… or {{ctx.name}}" style="font-family:monospace;font-size:10px" ${dis}>
        <datalist id="mm-step-contacts-dl">${contacts.slice(0, 30).map(c => `<option value="${esc(c.addr || '')}">${esc(c.name || '')}</option>`).join('')}</datalist>
      </div>
      ${_guestSeatHtml(actor, canEdit)}` : ''}
      ${kind === 'group' ? `
      <div class="mm-fld">
        <label class="mm-lbl">Take members from</label>
        <select class="mm-inp" id="mm-step-group-src" ${dis}>
          <option value="">— choose a group (copies its addresses) —</option>
          ${cGroups.map(g => `<option value="c:${esc(g.id)}">📇 ${esc(g.name)} (${(g.members || []).length})</option>`).join('')}
          ${nGroups.map(g => `<option value="n:${esc(g.id)}">👥 ${esc(g.name)} (${g.members.length})</option>`).join('')}
        </select>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">Addresses (one per line)</label>
        <textarea class="mm-ta" id="mm-step-group-members" style="font-family:monospace;font-size:10px;min-height:56px" placeholder="1Alice…\n1Bob…" ${dis}>${esc((actor.group?.members || []).join('\n'))}</textarea>
      </div>
      <div class="mm-fld" style="display:flex;gap:8px;align-items:center">
        <label class="mm-lbl" style="margin:0">How many have to agree:</label>
        <input class="mm-inp" id="mm-step-quorum" type="number" min="1" style="width:64px" value="${Math.max(1, Number(actor.quorum?.min) || (actor.group?.members || []).length || 1)}" ${dis}>
        <span style="font-size:10px;color:var(--c-text3)">of ${(actor.group?.members || []).length || 'N'}</span>
      </div>
      <div class="mm-fld" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap" title="Optional. Each vote counts for as many tokens as the person holds at that moment. Leave empty to count people.">
        <label class="mm-lbl" style="margin:0">⚖ Or count their tokens</label>
        <input class="mm-inp" id="mm-step-quorum-tick" style="width:74px;font-size:10px" placeholder="CLAW" value="${esc(actor.quorum?.weightBy?.tick || '')}" ${dis}>
        <label class="mm-lbl" style="margin:0">at least</label>
        <input class="mm-inp" id="mm-step-quorum-minweight" type="number" min="0" style="width:80px" value="${Math.max(0, Number(actor.quorum?.minWeight) || 0)}" ${dis}>
      </div>` : ''}
      ${kind === 'task_winner' ? `
      <div class="mm-fld">
        <label class="mm-lbl">Id of the task</label>
        <input class="mm-inp" id="mm-step-task-txid" value="${esc(actor.taskTxid || '')}" placeholder="transaction id of a task with a chosen bid" style="font-family:monospace;font-size:10px" ${dis}>
        ${taskNodes.length ? `<div style="font-size:9px;color:var(--c-text3);margin-top:3px">Task nodes on this board: ${taskNodes.slice(0, 3).map(t => t.txRef?.txid ? `<a href="#" class="mm-step-task-pick" data-txid="${esc(t.txRef.txid)}" style="color:var(--c-accent)">${esc(t.title || t.id)}</a>` : esc(t.title || t.id)).join(' · ')}</div>` : ''}
        <div style="font-size:9px;color:var(--c-text3);margin-top:2px">The winner’s address is looked up when the flow is published.</div>
      </div>` : ''}
      ${kind === 'contract_role' ? (() => {
        const roleContractNode = contractNodes.find(c => c.id === actor.contractNodeId);
        const roleDeployed = !!(roleContractNode && (roleContractNode.txRef?.txid || (roleContractNode.entityRef?.length === 64 ? roleContractNode.entityRef : '')));
        return `
      <div class="mm-fld">
        <label class="mm-lbl">Contract card</label>
        <select class="mm-inp" id="mm-step-role-node" ${dis}>
          <option value="">— pick —</option>
          ${contractNodes.map(c => `<option value="${esc(c.id)}"${actor.contractNodeId === c.id ? ' selected' : ''}>⛓ ${esc(c.title || c.id)}${c._contractName ? ' (' + esc(c._contractName) + ')' : ''}${(c.txRef?.txid || (c.entityRef?.length === 64)) ? '' : ' — not deployed yet'}</option>`).join('')}
        </select>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">Role</label>
        <input class="mm-inp" id="mm-step-role" list="mm-step-roles-dl" value="${esc(actor.role || '')}" placeholder="signer / owner / bidder / voter…" ${dis}>
        <datalist id="mm-step-roles-dl"><option value="signer"><option value="owner"><option value="bidder"><option value="voter"><option value="donor"><option value="receiver"></datalist>
        <div style="font-size:9px;color:var(--c-text3);margin-top:2px">The address is read from the contract when the flow is published.</div>
      </div>
      ${roleContractNode && !roleDeployed ? `
      <div class="mm-fld">
        <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:${canEdit ? 'pointer' : 'default'}">
          <input type="checkbox" id="mm-step-role-defer" ${actor.deferRoleResolve ? 'checked' : ''} ${dis}>
          Look this up when I publish: “${esc(roleContractNode.title || roleContractNode.id)}” does not exist yet
        </label>
      </div>` : ''}`;
      })() : ''}
      ${kind === 'token_holder' ? `
      <div class="mm-fld">
        <label class="mm-lbl">What kind of token</label>
        <select class="mm-inp" id="mm-step-token-proto" ${dis}>
          <option value="bsv20"${(actor.token?.proto || 'bsv20') === 'bsv20' ? ' selected' : ''}>Coins with a ticker (BSV-20)</option>
          <option value="ordinal"${actor.token?.proto === 'ordinal' ? ' selected' : ''}>One unique item (1Sat ordinal)</option>
        </select>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl">${(actor.token?.proto || 'bsv20') === 'ordinal' ? 'Fingerprint of its content' : 'Ticker or token id'}</label>
        <input class="mm-inp" id="mm-step-token-asset" value="${esc(actor.token?.assetId || '')}" placeholder="${(actor.token?.proto || 'bsv20') === 'ordinal' ? 'sha256, or pick one from your wallet below' : 'CLAW, or the token id'}" style="font-family:monospace;font-size:10px" ${dis}>
        ${canEdit && myAddr ? `<button type="button" class="mm-ab sec" id="mm-step-token-pick" style="width:100%;margin-top:5px">⛃ Pick from my wallet…</button>
        <div id="mm-step-token-picklist"></div>` : ''}
      </div>
      ${(actor.token?.proto || 'bsv20') === 'bsv20' ? `
      <div class="mm-fld" style="width:120px">
        <label class="mm-lbl">Minimum balance</label>
        <input class="mm-inp" id="mm-step-token-min" type="number" min="1" value="${Math.max(1, Number(actor.token?.min) || 1)}" ${dis}>
      </div>` : ''}
      <div style="font-size:9px;color:var(--c-text3);margin-top:2px">Anyone who holds this token at that moment can take the step.<br>
      🔒 <b>Custom-controlled tokens:</b> for a BSV-20 v2 token minted by an sCrypt control contract (stake-to-mint bsv20LockToMint, time-locked bsv20MintTimeLock, …), use the token <b>id</b> — the ascii string <code>&lt;deployTxid&gt;_&lt;vout&gt;</code> — as the asset. A ticker matches ANY token that reuses the name; the id pins holdings to the ONE contract instance whose enforced mint rules you chose (the id is derived on-chain from the genesis outpoint by the contract itself). Holder scan matches inscription <code>id</code> first, then ticker.</div>
      ` : ''}
      ${kind === 'agent' ? (() => {
        // C4 UI gap-fix — actor:{kind:'agent', agentId} was engine-supported (_resolveAgentActors, Фаза C4) but only settable via raw JSON. (archive §558)
        let myAgents = [];
        try { myAgents = JSON.parse(localStorage.getItem('bc_v3_my_agents') || '[]'); } catch {}
        const boardAgents = (brd.nodes || []).filter(n => n.type === 'agent' && n.entityRef).map(n => ({ agId: n.entityRef, name: n.title || n.entityRef }));
        const seen = new Set();
        const agentOpts = [...myAgents.map(a => ({ agId: a.agId, name: a.name || a.agId })), ...boardAgents]
          .filter(a => a.agId && !seen.has(a.agId) && seen.add(a.agId));
        return `
      <div class="mm-fld">
        <label class="mm-lbl">Agent id</label>
        <input class="mm-inp" id="mm-step-agent-id" list="mm-step-agents-dl" value="${esc(actor.agentId || '')}" placeholder="ag_…" style="font-family:monospace;font-size:10px" ${dis}>
        <datalist id="mm-step-agents-dl">${agentOpts.slice(0, 30).map(a => `<option value="${esc(a.agId)}">${esc(a.name)}</option>`).join('')}</datalist>
        ${agentOpts.length ? `<div style="font-size:9px;color:var(--c-text3);margin-top:3px">${agentOpts.slice(0, 3).map(a => `<a href="#" class="mm-step-agent-pick" data-agid="${esc(a.agId)}" style="color:var(--c-accent)">${esc(a.name)}</a>`).join(' · ')}</div>` : ''}
        <div style="font-size:9px;color:var(--c-text3);margin-top:2px">🛰 Headless-publish only. Resolved at publish time via the agent's signer-verified AG_HOST record on #ag_${esc(String(actor.agentId || '<agId>').slice(0, 12))} — an agent-runner must currently be hosting this agent, or publish fails with a clear alert. Since 2026-09-05 a runner declares each agent's OWN address (deriveChildKey ':agent:&lt;agId&gt;'), so the step reaches THAT agent's handler and not just "whatever the runner decides"; agents pinned before that keep resolving to the shared worker address (first-seen-wins) and only work while the runner hosts one agent.</div>
      </div>`;
      })() : ''}
      ${kind === 'role' ? `
      <div class="mm-fld">
        <label class="mm-lbl">Role name</label>
        <input class="mm-inp" id="mm-step-role-name" list="mm-step-wfroles-dl" value="${esc(actor.role || '')}" placeholder="approver / auditor / …" ${dis}>
        <datalist id="mm-step-wfroles-dl">${Object.keys(brd.wfRoles || {}).map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      </div>
      ${canEdit ? `<button type="button" class="mm-ab sec" id="mm-step-manage-roles" style="width:100%;margin-bottom:6px">🎭 Manage roles…</button>` : ''}
      <div style="font-size:9px;color:var(--c-text3);margin-top:-2px">Say once who plays the role, and use the name in as many steps as you like.</div>
      ` : ''}
      ${kind !== 'me' ? `
      <div style="display:flex;flex-wrap:wrap;gap:0 8px">
        <div class="mm-fld" style="flex:1 1 160px">
          <label class="mm-lbl" title="After this date the request is shown to them as expired. The flow itself keeps waiting: that is what the time limit is for.">Ask until (optional)</label>
          ${FIELD_WIDGETS.datetime('mm-step-deadline', Number(actor.deadline) || 0, { dis })}
        </div>
        <div class="mm-fld" style="flex:1 1 130px">
          <label class="mm-lbl" title="How long the flow waits for them before it takes the way below. 0 waits forever.">Time limit</label>
          ${FIELD_WIDGETS.duration('mm-step-timeout', Number(actor.timeout) || 0, { dis })}
        </div>
      </div>
      ${Number(actor.deadline || 0) > 0 && !(Number(actor.timeout || 0) > 0) ? `
      <div style="font-size:10px;color:#f59e0b;margin:-2px 0 6px">⚠ After that date they no longer see the request, but the flow keeps waiting forever. Set a time limit, or clear the date.</div>
      ` : ''}
      <div class="mm-fld">
        <label class="mm-lbl">⏱ No answer in time → go to (optional)</label>
        ${_nodePickerHtml('mm-step-actor-ontimeout', brd, actor.onTimeout, `${dis}`)}
      </div>` : ''}
      `,
        // default-open only when it is NOT the default
        kind !== 'me' || !!(actor.deadline || actor.timeout || actor.onTimeout) || _modeAtLeast('advanced'),
        { n: kind === 'me' ? '' : _actorShort(actor), nOn: kind !== 'me',
          sub: kind === 'me' ? 'me' : '' })}
      ` : isActorless ? `
      <div style="font-size:10px;color:var(--c-text3);margin:4px 0 8px">🛰 Nobody has to do this step: it runs by itself.</div>
      ` : `
      ${/* D-10 — reached only when the step DOES have an actor, already
            named above by the runBy control; the old text claimed "no actor,
            runs automatically" unconditionally, contradicting that control. */''}
      <div style="font-size:10px;color:var(--c-text3);margin:4px 0 8px">👤 Who performs it is set above: ${esc((RUN_BY.find(r => r.v === _runByOf(spec)) || {}).l || '')}.</div>
      `}
      </div>
      <div class="mm-step-region mm-step-region-behavior">
      ${(() => {
        // ── ⏱ On timeout / failure Collapsed by default (UX audit 2026-08-04) — retry/escalation is an expert concern that used to sit at the same visual
        // weight as "what does this step do". Opens by itself once it holds a non-default value, so a configured escalation is never hidden from you. (archive
        // §559)
        const retryN = Number(spec.retry?.max) || 0;
        const retryDelay = Number(spec.retry?.delaySec) || 0;
        // Reuse the single source of truth computed above (_fieldEditorModes' inputs) instead of a second, independently-maintained copy of this formula…
        // (archive §560)
        const isWaitKind = _isWaitKindForRetry;
        const showsRetry = _showsRetrySection;
        if (!showsRetry) return '';
        const set = !!(retryN || retryDelay || (isWaitKind && spec.onTimeout));
        const body = `
      ${isWaitKind ? `<div class="mm-fld">
        <label class="mm-lbl">If the wait takes too long, go to (empty: the flow stops)</label>
        ${_nodePickerHtml('mm-step-wait-ontimeout', brd, spec.onTimeout, `${dis}`)}
      </div>` : ''}
      <div style="display:flex;gap:8px">
        <div class="mm-fld" style="width:80px">
          <label class="mm-lbl" title="If the step fails, try it again this many times">Try again</label>
          <input class="mm-inp" id="mm-step-retry-max" type="number" min="0" value="${retryN}" ${dis}>
        </div>
        <div class="mm-fld" style="width:100px">
          <label class="mm-lbl">Pause, sec</label>
          <input class="mm-inp" id="mm-step-retry-delay" type="number" min="0" value="${retryDelay}" ${dis}>
        </div>
      </div>
      <div class="mm-fld">
        <label class="mm-lbl" title="Where the flow goes if this step fails after its retries are used up. Without it the whole run stops here.">If it still fails, go to (empty: the flow stops)</label>
        ${_nodePickerHtml('mm-step-onerror', brd, spec.onError, `${dis}`)}
        <div style="font-size:10px;color:var(--c-text3);margin-top:3px">Steps already sent are not undone. That step can show what went wrong: <code>{{ctx.__errMsg}}</code> is the message, <code>{{ctx.__errStep}}</code> is the step.</div>
      </div>`;
        if (!_modeAtLeast('advanced')) return '';
        return _secHtml(`${node.id}:st:retry`,
          '⏱ If something goes wrong',
          body, set || !!spec.onError,
          { n: retryN ? `+${retryN} tries` : (spec.onError ? 'goes on' : ''), nOn: true,
            sub: (set || spec.onError) ? '' : 'the flow stops' });
      })()}

      ${_modeAtLeast('advanced') ? _secHtml(`${node.id}:st:out`,
        '📤 Values to save for later steps',
        `<div style="font-size:10px;color:var(--c-text3);margin-bottom:6px">Give a value a name, and later steps can use it as <code>{{ctx.name}}</code>.</div>
      <div id="mm-step-extract-rows">
        ${extract.map((ex, i) => `
        <div style="display:flex;gap:4px;margin-bottom:4px;align-items:center" data-exi="${i}">
          <input class="mm-inp mm-step-ex-key" data-i="${i}" style="width:76px;font-size:10px" placeholder="name" value="${esc(ex.key || '')}" ${dis}>
          <select class="mm-inp mm-step-ex-from" data-i="${i}" style="width:112px;font-size:10px" ${dis}>
            ${_wordOpts(EXTRACT_FROM, ex.from || 'rec')}
          </select>
          ${(ex.from || 'rec') === 'rec' ? `<input class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="idx" type="number" min="0" style="width:52px;font-size:10px" title="Which field of the record, counting from 0" placeholder="no." value="${ex.idx ?? ''}" ${dis}>` : ''}
          ${(ex.from || 'rec') === 'recjson' ? `
            <input class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="field" type="number" min="0" style="width:44px;font-size:10px" title="Which field of the record holds the JSON, counting from 0" placeholder="no." value="${esc(ex.field ?? '')}" ${dis}>
            <input class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="path" style="width:80px;font-size:10px" title="Where in the JSON, for example order.price" placeholder="where" value="${esc(ex.path || '')}" ${dis}>` : ''}
          ${(ex.from || 'rec') === 'state' ? `
            <select class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="nodeId" style="width:90px;font-size:10px" ${dis}>
              <option value="">contract…</option>
              ${contractNodes.map(c => `<option value="${esc(c.id)}"${ex.nodeId === c.id ? ' selected' : ''}>${esc(c.title || c.id)}</option>`).join('')}
            </select>
            <input class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="field" style="width:70px;font-size:10px" placeholder="field in the contract" value="${esc(ex.field || '')}" ${dis}>` : ''}
          ${canEdit ? `<button class="mm-run-btn mm-step-ex-del" data-i="${i}" title="Remove">✕</button>` : ''}
          ${(ex.from || 'rec') === 'recAll' ? `
          <div style="display:flex;gap:4px;flex-wrap:wrap;width:100%;margin-top:4px">
            <input class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="address" style="width:130px;font-size:10px;font-family:monospace" placeholder="#label or address" value="${esc(ex.address || '')}" ${dis}>
            <input class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="recordType" style="width:70px;font-size:10px" placeholder="type" title="Type of record to look for" value="${esc(ex.recordType || '')}" ${dis}>
            <select class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="agg" style="width:84px;font-size:10px" ${dis}>
              ${_wordOpts(RECALL_AGG, ex.agg || 'count')}
            </select>
            <input class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="scanLimit" type="number" min="1" style="width:70px;font-size:10px" placeholder="at most" title="How many records to look through" value="${esc(ex.scanLimit ?? '')}" ${dis}>
            ${(ex.agg || 'count') !== 'count' ? `
            <input class="mm-inp mm-step-ex-arg" data-i="${i}" data-arg="idx" type="number" min="0" style="width:50px;font-size:10px" title="Which field of the record, counting from 0" placeholder="no." value="${ex.idx ?? ''}" ${dis}>` : ''}
          </div>` : ''}
        </div>`).join('')}
      </div>
      ${canEdit ? '<button class="mm-ab sec" id="mm-step-ex-add" style="width:100%">+ Save a value</button>' : ''}`,
        // Opens by itself as soon as the step exports anything — a configured
        // extract is the thing later steps depend on, so it must not hide.
        extract.length > 0 || _modeAtLeast('advanced'),
        { n: extract.length || '', nOn: true,
          sub: extract.length ? extract.slice(0, 3).map(e => '{{ctx.' + esc(e.key || '?') + '}}').join(' ') : 'nothing saved' }) : ''}
      </div>
      <div class="mm-step-region mm-step-region-evidence">

      ${phs.length ? _secHtml(`${node.id}:st:in`,
        '📥 Values this step uses',
        `${phs.map(p => `<div style="font-size:10px;font-family:monospace;color:#a78bfa;padding:1px 0">⧉ ${esc(p)}</div>`).join('')}
      <div style="font-size:9px;color:var(--c-text3);margin-top:3px">Resolved at execution time (earlier steps’ txids / ctx / state).</div>`,
        false,
        { n: phs.length, nOn: true, sub: 'read-only' }) : ''}
      ${_stepCostSecHtml(node, brd, spec)}
      </div>
      </div>`;

    // Sections are rebuilt with the panel on every rerender() — rebind each time.
    _wireSecs(panelEl);

    if (!canEdit) return;

    // Update scope (UX audit 2026-08-04, part 2). Which of them may NOT is decided by measurement, not by classification: the only thing outside the panel
    // that step data feeds is the ▶ Step tab's own label (' ✓' once an action is chosen… (archive §561)
    const _tabSig = () => {
      try {
        const s = JSON.parse(node.actionSpec || '{}');
        return (s.kind ? '1' : '0') + (s.actor?.kind && s.actor.kind !== 'me' ? '1' : '0');
      } catch { return '?'; }
    };
    const rerender = () => {
      const before = _tabSig();
      persist();                                   // also redraws the canvas if ports moved, and now always repaints this panel (see persist() above)
      if (_tabSig() !== before) renderRight();      // tab label itself moved — that lives outside this panel, needs the full render
    };

    // ── 🗳 Decision: options = the node's output ports on the canvas ──
    if (isDecision) {
      const opts = () => (spec.options = Array.isArray(spec.options) ? spec.options : []);
      const reflow = () => { persist(); };  // persist() itself repaints now (see above)
      panelEl.querySelectorAll('.mm-dec-key').forEach(inp => inp.addEventListener('change', e => {
        const o = opts()[+e.target.dataset.i]; if (!o) return;
        o.key = String(e.target.value || '').trim().replace(/\s+/g, '_'); reflow();
      }));
      panelEl.querySelectorAll('.mm-dec-label').forEach(inp => inp.addEventListener('change', e => {
        const o = opts()[+e.target.dataset.i]; if (!o) return; o.label = e.target.value; reflow();
      }));
      panelEl.querySelectorAll('.mm-dec-del').forEach(b => b.addEventListener('click', () => {
        opts().splice(+b.dataset.i, 1); reflow();
      }));
      panelEl.querySelector('#mm-dec-add')?.addEventListener('click', () => {
        const n = opts().length + 1; opts().push({ key: 'option' + n, label: 'Option ' + n }); reflow();
      });
      panelEl.querySelector('#mm-dec-mode')?.addEventListener('change', e => { spec.mode = e.target.value; persist(); });
      panelEl.querySelector('#mm-dec-comment')?.addEventListener('change', e => { spec.allowComment = e.target.checked; persist(); });
      panelEl.querySelector('#mm-dec-encrypt')?.addEventListener('change', e => { spec.encryptReason = e.target.checked; persist(); });
    }
    // ── 🧭 Switch: a value → node map ──
    if (isSwitch) {
      const cases = () => (spec.cases = (spec.cases && typeof spec.cases === 'object' && !Array.isArray(spec.cases)) ? spec.cases : {});
      const reflow = () => { persist(); };  // persist() itself repaints now (see above)
      panelEl.querySelector('#mm-sw-on')?.addEventListener('change', e => { spec.on = e.target.value.trim(); persist(); });
      panelEl.querySelectorAll('.mm-sw-key').forEach(inp => inp.addEventListener('change', e => {
        const oldK = e.target.dataset.k, newK = String(e.target.value || '').trim();
        const c = cases(); if (!newK || newK === oldK) return;
        // Rebuild the object so key order (= port order) is preserved.
        const next = {}; Object.entries(c).forEach(([k, v]) => { next[k === oldK ? newK : k] = v; });
        spec.cases = next; reflow();
      }));
      panelEl.querySelectorAll('.mm-sw-goto').forEach(sel => sel.addEventListener('change', e => {
        cases()[e.target.dataset.k] = e.target.value; persist();
      }));
      panelEl.querySelectorAll('.mm-sw-del').forEach(b => b.addEventListener('click', () => {
        delete cases()[b.dataset.k]; reflow();
      }));
      panelEl.querySelector('#mm-sw-add')?.addEventListener('click', () => {
        const c = cases(); let i = Object.keys(c).length + 1;
        while (c['case' + i] !== undefined) i++;
        c['case' + i] = ''; reflow();
      });
      panelEl.querySelector('#mm-sw-default')?.addEventListener('change', e => { spec.default = e.target.value; persist(); });
    }

    // Changing the action: take the preset's defaults and carry over matching
    // values, so "payment → payment via escrow" does not wipe amount and address.
    const actionKindSelect = panelEl.querySelector('#mm-step-action-kind');
    panelEl.querySelectorAll('.mm-simple-action-card').forEach(card => card.addEventListener('click', () => {
      if (!actionKindSelect || actionKindSelect.disabled) return;
      actionKindSelect.value = card.dataset.actionIndex || '';
      actionKindSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }));
    actionKindSelect?.addEventListener('change', e => {
      const idx = Number(e.target.value);
      const preset = (PRESETS.workflow || [])[idx];
      if (!preset) return;
      const next = _presetSpec(preset);
      for (const k of Object.keys(spec)) {
        if (k === 'kind' || k === 'verify') continue;
        if (next[k] !== undefined && spec[k] !== undefined && spec[k] !== '' ) next[k] = spec[k];
        else if (['actor', 'note', 'extract', 'onTimeout', 'timeout'].includes(k) && spec[k] !== undefined) next[k] = spec[k];
      }
      spec = next;
      // Deliberately the full render, not rerender(): this is the one handler
      // that swaps the ENTIRE spec object, so the safest render is the widest
      // one — and the user just picked from a dropdown, so there is no caret or
      // scroll position worth protecting at this instant.
      persist();
      renderRight();
    });
    panelEl.querySelector('#mm-step-actor-kind')?.addEventListener('change', e => {
      const k = e.target.value;
      if (k === 'me') delete spec.actor;
      else {
        const prev = spec.actor || {};
        spec.actor = { kind: k };
        // carry over cross-kind fields that still make sense
        if (prev.deadline) spec.actor.deadline = prev.deadline;
        if (prev.timeout) spec.actor.timeout = prev.timeout;
        if (k === 'group') spec.actor.group = prev.group || { name: '', members: [] };
        if (k === 'group') spec.actor.quorum = prev.quorum || { min: 1 };
      }
      // rerender() escalates by itself: 'me' ⇄ anything else moves the 👤
      // marker (full render), while addr ⇄ group does not (panel repaint).
      rerender();
    });
    panelEl.querySelector('#mm-step-actor-addr')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'addr', addr: e.target.value.trim() };
      persist();
    });
    _wireGuestSeat(panelEl, node, brd, spec, persist);
    panelEl.querySelector('#mm-step-group-src')?.addEventListener('change', e => {
      const v = e.target.value;
      if (!v) return;
      const [src, id] = [v.slice(0, 1), v.slice(2)];
      const g = src === 'c' ? cGroups.find(x => x.id === id) : nGroups.find(x => x.id === id);
      if (!g) return;
      const members = (g.members || []).filter(Boolean);
      spec.actor = { ...(spec.actor || {}), kind: 'group', group: { name: g.name || '', members } };
      spec.actor.quorum = { min: Math.min(Math.max(1, Number(spec.actor.quorum?.min) || members.length), members.length) };
      rerender();
    });
    panelEl.querySelector('#mm-step-group-members')?.addEventListener('change', e => {
      const members = e.target.value.split('\n').map(s => s.trim()).filter(Boolean);
      spec.actor = { ...(spec.actor || {}), kind: 'group', group: { ...(spec.actor?.group || {}), members } };
      rerender();
    });
    panelEl.querySelector('#mm-step-quorum')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'group' };
      // W4.7 — preserve weightBy/minWeight (this handler used to REPLACE the
      // whole quorum object, which would silently wipe the weighted fields).
      spec.actor.quorum = { ...(spec.actor.quorum || {}), min: Math.max(1, parseInt(e.target.value, 10) || 1) };
      persist();
    });
    // W4.7 (round-4 plan) — token-weighted quorum authoring (group actor).
    panelEl.querySelector('#mm-step-quorum-tick')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'group' };
      const tick = e.target.value.trim();
      const q = { ...(spec.actor.quorum || { min: 1 }) };
      if (tick) q.weightBy = { proto: 'bsv20', tick }; else { delete q.weightBy; delete q.minWeight; }
      spec.actor.quorum = q;
      persist();
    });
    panelEl.querySelector('#mm-step-quorum-minweight')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'group' };
      const q = { ...(spec.actor.quorum || { min: 1 }) };
      const mw = Math.max(0, parseInt(e.target.value, 10) || 0);
      if (mw > 0) q.minWeight = mw; else delete q.minWeight;
      spec.actor.quorum = q;
      persist();
    });
    panelEl.querySelector('#mm-step-task-txid')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'task_winner', taskTxid: e.target.value.trim() };
      persist();
    });
    panelEl.querySelectorAll('.mm-step-task-pick').forEach(a => a.addEventListener('click', e => {
      e.preventDefault();
      spec.actor = { ...(spec.actor || {}), kind: 'task_winner', taskTxid: a.dataset.txid };
      rerender();
    }));
    panelEl.querySelector('#mm-step-role-node')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'contract_role', contractNodeId: e.target.value };
      rerender();
    });
    panelEl.querySelector('#mm-step-role')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'contract_role', role: e.target.value.trim() };
      persist();
    });
    panelEl.querySelector('#mm-step-role-defer')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'contract_role', deferRoleResolve: !!e.target.checked };
      persist();
    });
    // W4.1 (round-4 plan) — token_holder actor fields.
    panelEl.querySelector('#mm-step-token-proto')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'token_holder', token: { ...(spec.actor?.token || {}), proto: e.target.value } };
      rerender();
    });
    panelEl.querySelector('#mm-step-token-asset')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'token_holder', token: { ...(spec.actor?.token || {}), assetId: e.target.value.trim() } };
      persist();
    });
    panelEl.querySelector('#mm-step-token-min')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'token_holder', token: { ...(spec.actor?.token || {}), min: Math.max(1, parseInt(e.target.value, 10) || 1) } };
      persist();
    });
    // C4 UI gap-fix — "pick from my wallet" for the token gate: scans the connected wallet's 1Sat holdings with the SAME scanner + fingerprint the gate
    // check itself uses (shell.js _scanOrdinals1Sat/_sha256HexOfContentHex… (archive §562)
    panelEl.querySelector('#mm-step-token-pick')?.addEventListener('click', async () => {
      const listEl = panelEl.querySelector('#mm-step-token-picklist');
      const v3 = window.__v3;
      if (!listEl) return;
      if (!v3?.scanOrdinals1Sat) { listEl.innerHTML = '<div style="font-size:10px;color:#f87171;padding:4px 0">Shell too old — reload the page to get the wallet scanner.</div>'; return; }
      const addr = _myAddr();
      if (!addr) { listEl.innerHTML = '<div style="font-size:10px;color:#f87171;padding:4px 0">Connect a wallet first.</div>'; return; }
      listEl.innerHTML = '<div style="font-size:10px;color:var(--c-text3);padding:4px 0">Scanning wallet holdings…</div>';
      let held = [];
      try { held = await v3.scanOrdinals1Sat(addr); } catch { held = []; }
      const proto = spec.actor?.token?.proto === 'ordinal' ? 'ordinal' : 'bsv20';
      let rows = [];
      if (proto === 'bsv20') {
        // Prefer the token id (ascii "<deployTxid>_<vout>") over the ticker as the aggregation/pick key when the inscription carries one — the id pins the gate
        // to ONE contract instance (custom-controlled tokens: stake-to-mint / time-locked… (archive §563)
        const agg = new Map(); // id (preferred) or ticker → summed amt
        const symOf = new Map();
        for (const it of held) {
          if (it.kind !== 'ft') continue;
          const key = it.id || it.sym || '?';
          let amt = 0n; try { amt = BigInt(it.amt || '0'); } catch {}
          agg.set(key, (agg.get(key) || 0n) + amt);
          if (it.sym) symOf.set(key, it.sym);
        }
        rows = [...agg.entries()].map(([key, amt]) => {
          const pinned = /^[0-9a-f]{64}_[0-9]+$/i.test(key);
          const sym = symOf.get(key);
          return { assetId: key, label: `${pinned ? '🔒 ' : ''}${esc(pinned ? key.slice(0, 12) + '…' + key.slice(-4) : key)}${sym && pinned ? ' (' + esc(sym) + ')' : ''} — balance ${amt}${pinned ? ' · contract-pinned id' : ''}` };
        });
      } else {
        for (const it of held) {
          if (it.kind !== 'nft' || !it.contentHex) continue;
          let fp = ''; try { fp = await v3.ordinalContentFingerprint(it.contentHex); } catch {}
          if (!fp) continue;
          rows.push({ assetId: fp, label: `${esc(it.contentType || 'nft')} · ${esc(fp.slice(0, 12))}… ${it.outpoint ? '· ' + esc(String(it.outpoint).slice(0, 10)) + '…' : ''}` });
        }
      }
      if (!rows.length) { listEl.innerHTML = `<div style="font-size:10px;color:var(--c-text3);padding:4px 0">No ${proto === 'bsv20' ? 'BSV-20 tokens' : '1Sat ordinals'} found in ${esc(addr.slice(0, 10))}… (first 60 low-sat UTXOs scanned).</div>`; return; }
      listEl.innerHTML = rows.slice(0, 20).map(r => `
        <button type="button" class="mm-ab mm-step-token-pickitem" data-asset="${esc(r.assetId)}" style="display:block;width:100%;text-align:left;margin-top:4px;font-family:monospace;font-size:10px">${r.label}</button>`).join('');
      listEl.querySelectorAll('.mm-step-token-pickitem').forEach(b => b.addEventListener('click', () => {
        spec.actor = { ...(spec.actor || {}), kind: 'token_holder', token: { ...(spec.actor?.token || {}), assetId: b.dataset.asset } };
        rerender();
      }));
    });
    // C4 UI gap-fix — agent actor fields.
    panelEl.querySelector('#mm-step-agent-id')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'agent', agentId: e.target.value.trim() };
      persist();
    });
    panelEl.querySelectorAll('.mm-step-agent-pick').forEach(a => a.addEventListener('click', e => {
      e.preventDefault();
      spec.actor = { ...(spec.actor || {}), kind: 'agent', agentId: a.dataset.agid };
      rerender();
    }));
    // W4.3 (round-4 plan) — role actor fields + roles-registry manager.
    panelEl.querySelector('#mm-step-role-name')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), kind: 'role', role: e.target.value.trim() };
      persist();
    });
    panelEl.querySelector('#mm-step-manage-roles')?.addEventListener('click', () => {
      _openRolesManager(brd, () => persist());
    });

    // Фаза 3.1 — doc-hash one-click helpers (mirrors _renderDocSigPanel's
    // buttons, same _sha256Hex + node.files[].hash source, different spec key).
    panelEl.querySelector('#mm-step-dochash')?.addEventListener('change', e => {
      spec.docHash = e.target.value.trim().toLowerCase();
      persist();
    });
    panelEl.querySelector('#mm-step-hash-note')?.addEventListener('click', async () => {
      spec.docHash = await _sha256Hex(node.note || node.title || '');
      rerender();
    });
    panelEl.querySelector('#mm-step-hash-file')?.addEventListener('click', () => {
      spec.docHash = String(fileHash).toLowerCase();
      rerender();
    });

    // Фаза 3.2 — timer date/height picker + presets.
    panelEl.querySelector('#mm-step-untilts')?.addEventListener('change', e => {
      const v = e.target.value;
      spec.untilTs = _dtSec(v);
      persist();
    });
    panelEl.querySelectorAll('[data-preset-hrs]').forEach(btn => btn.addEventListener('click', () => {
      spec.untilTs = Math.floor(Date.now() / 1000) + Number(btn.dataset.presetHrs) * 3600;
      rerender();
    }));
    panelEl.querySelector('#mm-step-untilts-clear')?.addEventListener('click', () => {
      spec.untilTs = 0;
      rerender();
    });
    panelEl.querySelector('#mm-step-untilheight')?.addEventListener('change', e => {
      spec.untilHeight = Math.max(0, parseInt(e.target.value, 10) || 0);
      persist();
    });
    panelEl.querySelectorAll('[data-preset-blocks]').forEach(btn => btn.addEventListener('click', async () => {
      const tip = await _fetchBlockHeight();
      if (!tip) { _toast('Chain tip unavailable — enter the height manually.', '⚠️'); return; }
      spec.untilHeight = tip + Number(btn.dataset.presetBlocks);
      rerender();
    }));

    // Фаза 3.3 — receiving-address picker for payment steps (actor.addr's own
    // contacts datalist already exists above, at #mm-step-actor-addr).
    panelEl.querySelector('#mm-step-toaddr')?.addEventListener('change', e => {
      spec.toAddr = e.target.value.trim();
      persist();
    });
    panelEl.querySelector('#mm-step-toaddr-me')?.addEventListener('click', () => {
      spec.toAddr = myAddr;
      rerender();
    });
    panelEl.querySelector('#mm-step-sats')?.addEventListener('change', e => {
      const v = e.target.value.trim();
      spec.sats = /\{\{/.test(v) ? v : (Number(v) || 0);
      persist();
    });
    panelEl.querySelector('#mm-step-outputs')?.addEventListener('change', e => {
      spec.outputs = e.target.value.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
        const [toAddr, satsRaw] = l.split(',').map(s => (s || '').trim());
        const sats = /\{\{/.test(satsRaw || '') ? satsRaw : (Number(satsRaw) || 0);
        return { toAddr, sats };
      }).filter(o => o.toAddr);
      persist();
    });
    panelEl.querySelector('#mm-step-deadline')?.addEventListener('change', e => {
      const v = e.target.value;
      spec.actor = { ...(spec.actor || {}) };
      spec.actor.deadline = _dtSec(v);
      persist();
    });
    panelEl.querySelectorAll('#mm-step-timeout,#mm-step-timeout-u').forEach(x => x.addEventListener('change', () => {
      const n = Math.max(0, Number(panelEl.querySelector('#mm-step-timeout').value) || 0);
      spec.actor = { ...(spec.actor || {}) };
      spec.actor.timeout = Math.round(n * (Number(panelEl.querySelector('#mm-step-timeout-u').value) || 1));
      persist();
    }));
    panelEl.querySelector('#mm-step-actor-ontimeout')?.addEventListener('change', e => {
      spec.actor = { ...(spec.actor || {}), onTimeout: e.target.value };
      persist();
    });
    panelEl.querySelector('#mm-step-wait-ontimeout')?.addEventListener('change', e => { spec.onTimeout = e.target.value; persist(); });
    panelEl.querySelector('#mm-step-retry-max')?.addEventListener('change', e => {
      const max = Math.max(0, parseInt(e.target.value, 10) || 0);
      if (max > 0) spec.retry = { max, delaySec: Number(spec.retry?.delaySec) || 0 };
      else delete spec.retry;
      persist();
    });
    panelEl.querySelector('#mm-step-retry-delay')?.addEventListener('change', e => {
      spec.retry = { max: Number(spec.retry?.max) || 0, delaySec: Math.max(0, parseInt(e.target.value, 10) || 0) };
      persist();
    });
    // 2026-08-04 (gaps plan §4) — the failure edge. Empty means "the run ends
    // here", which is what every step did before this field existed.
    panelEl.querySelector('#mm-step-onerror')?.addEventListener('change', e => {
      const v = String(e.target.value || '').trim();
      if (v) spec.onError = v; else delete spec.onError;
      persist();
    });

    // W2.2 — wait verify:'state'/'payment' forms
    panelEl.querySelector('#mm-wait-state-node')?.addEventListener('change', e => { spec.instanceRef = e.target.value; rerender(); });
    panelEl.querySelector('#mm-wait-state-ref')?.addEventListener('change', e => { spec.instanceRef = e.target.value.trim(); persist(); });
    panelEl.querySelector('#mm-wait-state-cname')?.addEventListener('change', e => { spec.contractName = e.target.value.trim(); rerender(); });
    panelEl.querySelector('#mm-wait-state-field')?.addEventListener('change', e => { spec.field = e.target.value.trim(); persist(); });
    panelEl.querySelector('#mm-wait-state-op')?.addEventListener('change', e => { spec.op = e.target.value; persist(); });
    panelEl.querySelector('#mm-wait-state-value')?.addEventListener('change', e => {
      const raw = e.target.value; const num = Number(raw);
      spec.value = (raw.trim() !== '' && !isNaN(num)) ? num : raw;
      persist();
    });
    panelEl.querySelector('#mm-wait-pay-addr')?.addEventListener('change', e => {
      spec.waitFor = { ...(spec.waitFor || {}), address: e.target.value.trim() };
      persist();
    });
    panelEl.querySelector('#mm-wait-pay-addr-me')?.addEventListener('click', () => {
      spec.waitFor = { ...(spec.waitFor || {}), address: myAddr };
      rerender();
    });
    panelEl.querySelector('#mm-wait-pay-minsats')?.addEventListener('change', e => { spec.minSats = Math.max(0, parseInt(e.target.value, 10) || 0); persist(); });
    // 2026-08-04 (gaps plan §3/§6) — payment-gate hardening + the signal gate.
    panelEl.querySelector('#mm-wait-pay-minconf')?.addEventListener('change', e => {
      const v = Math.max(0, parseInt(e.target.value, 10) || 0);
      if (v > 0) spec.minConf = v; else delete spec.minConf;
      persist();
    });
    panelEl.querySelector('#mm-wait-pay-from')?.addEventListener('change', e => {
      const v = String(e.target.value || '').trim();
      if (v) spec.fromAddr = v; else delete spec.fromAddr;
      persist();
    });
    panelEl.querySelector('#mm-wait-conf-node')?.addEventListener('change', e => {
      const v = String(e.target.value || '').trim();
      if (v) spec.nodeRef = v; else delete spec.nodeRef;
      persist();
    });
    panelEl.querySelector('#mm-wait-conf-txid')?.addEventListener('change', e => {
      const v = String(e.target.value || '').trim();
      if (v) spec.txid = v; else delete spec.txid;
      persist();
    });
    panelEl.querySelector('#mm-wait-conf-min')?.addEventListener('change', e => { spec.minConf = Math.max(1, parseInt(e.target.value, 10) || 1); persist(); });
    panelEl.querySelector('#mm-wait-sig-key')?.addEventListener('change', e => { spec.signalKey = String(e.target.value || '').trim(); persist(); });
    const _csv = v => String(v || '').split(/[,\s]+/).map(x => x.trim()).filter(Boolean);
    panelEl.querySelector('#mm-wait-sig-from')?.addEventListener('change', e => { spec.allowFrom = _csv(e.target.value); persist(); });
    panelEl.querySelector('#mm-wait-sig-accept')?.addEventListener('change', e => { spec.accept = _csv(e.target.value); persist(); });

    // W2.1 — branch case builder
    panelEl.querySelector('#mm-branch-add')?.addEventListener('click', () => {
      spec.cases = [...(Array.isArray(spec.cases) ? spec.cases : []), { when: { type: 'ctx_check' }, goto: '' }];
      rerender();
    });
    panelEl.querySelectorAll('.mm-branch-del').forEach(btn => btn.addEventListener('click', () => {
      spec.cases.splice(parseInt(btn.dataset.i, 10), 1);
      rerender();
    }));
    panelEl.querySelectorAll('.mm-branch-type').forEach(sel => sel.addEventListener('change', () => {
      const i = parseInt(sel.dataset.i, 10);
      const c = spec.cases[i]; if (!c) return;
      // W5.3 — 'rule' is stored as {rule:''} (no type field at all), every
      // other type as {type:'...'} same as before.
      c.when = sel.value === 'rule' ? { rule: '' } : { type: sel.value };
      rerender();
    }));
    panelEl.querySelectorAll('.mm-branch-goto').forEach(sel => sel.addEventListener('change', () => {
      const i = parseInt(sel.dataset.i, 10);
      const c = spec.cases[i]; if (!c) return;
      c.goto = sel.value;
      persist();
    }));
    panelEl.querySelector('#mm-branch-else')?.addEventListener('change', e => {
      spec.else = e.target.value;
      persist();
    });
    panelEl.querySelectorAll('#mm-branch-cases .mm-cf').forEach(elm => elm.addEventListener('change', () => {
      const i = parseInt(elm.dataset.i, 10);
      const c = spec.cases[i]; if (!c || !c.when) return;
      const field = elm.dataset.field;
      if (field === '_multiJson') {
        try { const parsed = JSON.parse(elm.value); c.when.contracts = parsed.contracts || []; c.when.aggregation = parsed.aggregation || 'AND'; } catch { _toast('Invalid JSON', '⚠️'); return; }
      } else if (field === 'value') {
        const raw = elm.value; const num = Number(raw);
        c.when.value = (raw.trim() !== '' && !isNaN(num)) ? num : raw;
      } else if (field === 'minSigs' || field === 'minConf') {
        c.when[field] = Math.max(1, parseInt(elm.value, 10) || 1);
      } else {
        c.when[field] = elm.value;
      }
      persist();
    }));
    // Q4 (analysis 2026-07-18) — live-validate computed exprs as you type: evalSafeExpr(expr, {}) === null ⇔ not parseable by the runner's safe- expression
    // grammar (unknown identifiers alone are fine — they substitute to 0). (archive §564)
    panelEl.querySelectorAll('#mm-branch-cases .mm-cf[data-field="expr"]').forEach(elm => elm.addEventListener('input', () => {
      const eng = window.BitClawContractWorkflow;
      if (!eng?.evalSafeExpr) return;
      const val = elm.value.trim();
      const bad = !!val && eng.evalSafeExpr(val, {}) === null;
      elm.style.borderColor = bad ? '#f85149' : '';
      elm.title = bad ? '⚠ Not a valid safe expression. ' + _EXPR_HELP : _EXPR_HELP;
    }));
    // multi_contract structured editor (UX-analysis 2026-07-18 §6.8 — the
    // last raw-JSON-only condition surface). Writes the SAME when.contracts/
    // when.aggregation shape the engine's multi_contract evaluator reads.
    panelEl.querySelectorAll('.mm-mc-add').forEach(b => b.addEventListener('click', () => {
      const c = spec.cases[parseInt(b.dataset.i, 10)]; if (!c?.when) return;
      (c.when.contracts = c.when.contracts || []).push({ nodeId: '', contractName: '', field: '', op: '>=', value: '' });
      persist(); rerender();
    }));
    panelEl.querySelectorAll('.mm-mc-del').forEach(b => b.addEventListener('click', () => {
      const c = spec.cases[parseInt(b.dataset.i, 10)]; if (!c?.when?.contracts) return;
      c.when.contracts.splice(parseInt(b.dataset.k, 10), 1);
      persist(); rerender();
    }));
    panelEl.querySelectorAll('.mm-mc-f').forEach(elm => elm.addEventListener('change', () => {
      const c = spec.cases[parseInt(elm.dataset.i, 10)]; if (!c?.when) return;
      const sc = (c.when.contracts = c.when.contracts || [])[parseInt(elm.dataset.k, 10)]; if (!sc) return;
      const f = elm.dataset.f;
      if (f === 'value') { const raw = elm.value, num = Number(raw); sc.value = raw.trim() !== '' && !isNaN(num) ? num : raw; }
      else sc[f] = elm.value;
      if (f === 'nodeId') {
        const cn = contractNodes.find(c2 => c2.id === elm.value);
        sc.contractName = cn?._contractName || cn?.title || '';
      }
      persist();
    }));

    // W5.4 — DMN-lite decision table (alternate branch front-end). Every
    // handler below funnels through _recompileDmn, which keeps spec.cases/
    // spec.else (the ONLY fields the engine reads) in sync with spec.dmnTable.
    panelEl.querySelector('#mm-branch-to-dmn')?.addEventListener('click', () => {
      spec.dmnTable = { inputs: [], rows: [{ cells: [], goto: spec.cases?.[0]?.goto || '' }], elseGoto: spec.else || '' };
      _recompileDmn(spec, persist);
      rerender();
    });
    // W5.6 (round-4 plan) — rule-simulator: run every case of THIS branch
    // against a typed-in mock ctx. Works over spec.cases directly, so both
    // the case-by-case editor and a DMN table (which keeps cases in sync via
    // _recompileDmn) are covered by the same button.
    panelEl.querySelector('#mm-branch-test')?.addEventListener('click', async () => {
      const cases = Array.isArray(spec.cases) ? spec.cases : [];
      if (!cases.length && spec.else == null) { _toast('No cases to test yet.', '⚠️'); return; }
      const raw = await promptAsync('🧪 Mock ctx as JSON — every case evaluates against these values:', '{"amount": 100}');
      if (raw == null) return;
      let mockCtx; try { mockCtx = JSON.parse(raw || '{}'); } catch { _toast('Invalid JSON.', '⚠️'); return; }
      const brdNow = board();
      const lines = cases.map((c, ci) => {
        const res = _simEvalCondition(c?.when, mockCtx, brdNow);
        const verdict = res.pass === true ? '✅ MET' : res.pass === false ? '✗ not met' : '❓ not evaluable offline';
        return `case ${ci + 1} → goto "${c?.goto || '?'}"\n  ${res.why}\n  ${verdict}`;
      });
      const firstMet = cases.findIndex(c => _simEvalCondition(c?.when, mockCtx, brdNow).pass === true);
      lines.push(firstMet >= 0
        ? `\n▶ Run would jump to case ${firstMet + 1}'s goto ("${cases[firstMet]?.goto || '?'}") — first match wins.`
        : (spec.else != null && spec.else !== '' ? `\n▶ No case met → else ("${spec.else}").` : '\n▶ No case met, no else → fallthrough to the next step.'));
      notify('🧪 Branch test on ' + JSON.stringify(mockCtx) + '\n\n' + lines.join('\n'));
    });
    panelEl.querySelector('#mm-dmn-revert')?.addEventListener('click', () => {
      delete spec.dmnTable; // spec.cases/spec.else stay exactly as last compiled — now freeform-editable again
      persist();
      rerender();
    });
    panelEl.querySelector('#mm-dmn-input-add')?.addEventListener('click', () => {
      spec.dmnTable.inputs = [...(spec.dmnTable.inputs || []), ''];
      _recompileDmn(spec, persist);
      rerender();
    });
    panelEl.querySelectorAll('.mm-dmn-input-del').forEach(btn => btn.addEventListener('click', () => {
      const ci = parseInt(btn.dataset.i, 10);
      spec.dmnTable.inputs.splice(ci, 1);
      for (const row of (spec.dmnTable.rows || [])) { if (Array.isArray(row.cells)) row.cells.splice(ci, 1); }
      _recompileDmn(spec, persist);
      rerender();
    }));
    panelEl.querySelectorAll('.mm-dmn-input-key').forEach(inp => inp.addEventListener('change', () => {
      const ci = parseInt(inp.dataset.i, 10);
      spec.dmnTable.inputs[ci] = inp.value.trim();
      _recompileDmn(spec, persist);
    }));
    panelEl.querySelector('#mm-dmn-row-add')?.addEventListener('click', () => {
      spec.dmnTable.rows = [...(spec.dmnTable.rows || []), { cells: [], goto: '' }];
      _recompileDmn(spec, persist);
      rerender();
    });
    panelEl.querySelectorAll('.mm-dmn-row-del').forEach(btn => btn.addEventListener('click', () => {
      spec.dmnTable.rows.splice(parseInt(btn.dataset.i, 10), 1);
      _recompileDmn(spec, persist);
      rerender();
    }));
    panelEl.querySelectorAll('.mm-dmn-cell-op').forEach(sel => sel.addEventListener('change', () => {
      const ri = parseInt(sel.dataset.ri, 10), ci = parseInt(sel.dataset.ci, 10);
      const row = spec.dmnTable.rows[ri]; if (!row) return;
      row.cells = row.cells || [];
      if (!sel.value) { row.cells[ci] = null; } // "any" — wildcard column for this row
      else { row.cells[ci] = { ...(row.cells[ci] || {}), op: sel.value }; }
      _recompileDmn(spec, persist);
    }));
    panelEl.querySelectorAll('.mm-dmn-cell-val').forEach(inp => inp.addEventListener('change', () => {
      const ri = parseInt(inp.dataset.ri, 10), ci = parseInt(inp.dataset.ci, 10);
      const row = spec.dmnTable.rows[ri]; if (!row) return;
      row.cells = row.cells || [];
      row.cells[ci] = { ...(row.cells[ci] || { op: '==' }), value: inp.value };
      _recompileDmn(spec, persist);
    }));
    panelEl.querySelectorAll('.mm-dmn-goto').forEach(sel => sel.addEventListener('change', () => {
      const ri = parseInt(sel.dataset.i, 10);
      const row = spec.dmnTable.rows[ri]; if (!row) return;
      row.goto = sel.value;
      _recompileDmn(spec, persist);
    }));
    panelEl.querySelector('#mm-dmn-else')?.addEventListener('change', e => {
      spec.dmnTable.elseGoto = e.target.value;
      _recompileDmn(spec, persist);
    });

    // W2.10 — transform form
    // W1.5 (round-4 plan) — ⑂ Parallel join policy ('all' or a number K).
    panelEl.querySelector('#mm-parallel-join')?.addEventListener('change', e => {
      const v = e.target.value.trim().toLowerCase();
      spec.join = (v === '' || v === 'all') ? 'all' : Math.max(1, parseInt(v, 10) || 1);
      persist();
    });
    panelEl.querySelector('#mm-xf-add')?.addEventListener('click', () => {
      spec.transforms = [...(Array.isArray(spec.transforms) ? spec.transforms : []), { key: '', expr: '' }];
      rerender();
    });
    panelEl.querySelectorAll('.mm-xf-del').forEach(btn => btn.addEventListener('click', () => {
      spec.transforms.splice(parseInt(btn.dataset.i, 10), 1);
      rerender();
    }));
    panelEl.querySelectorAll('.mm-xf-key').forEach(inp => inp.addEventListener('change', () => {
      spec.transforms[parseInt(inp.dataset.i, 10)].key = inp.value.trim();
      persist();
    }));
    panelEl.querySelectorAll('.mm-xf-mode').forEach(sel => sel.addEventListener('change', () => {
      const i = parseInt(sel.dataset.i, 10);
      const t = spec.transforms[i]; if (!t) return;
      if (sel.value === 'hash') { delete t.expr; t.hash = 'sha256'; t.of = t.of || ''; }
      else { delete t.hash; delete t.of; t.expr = t.expr || ''; }
      rerender();
    }));
    panelEl.querySelectorAll('.mm-xf-hash').forEach(sel => sel.addEventListener('change', () => {
      spec.transforms[parseInt(sel.dataset.i, 10)].hash = sel.value;
      persist();
    }));
    panelEl.querySelectorAll('.mm-xf-of').forEach(inp => inp.addEventListener('change', () => {
      spec.transforms[parseInt(inp.dataset.i, 10)].of = inp.value.trim();
      persist();
    }));
    panelEl.querySelectorAll('.mm-xf-expr').forEach(inp => inp.addEventListener('change', () => {
      spec.transforms[parseInt(inp.dataset.i, 10)].expr = inp.value.trim();
      persist();
    }));

    // W2.3 — notify form
    panelEl.querySelector('#mm-notify-to')?.addEventListener('change', e => {
      spec.to = e.target.value.split('\n').map(s => s.trim()).filter(Boolean);
      persist();
    });
    panelEl.querySelector('#mm-notify-body')?.addEventListener('change', e => {
      spec.body = e.target.value;
      persist();
    });

    // W2.6 — foreach form
    panelEl.querySelector('#mm-foreach-listkey')?.addEventListener('change', e => { spec.listKey = e.target.value.trim(); persist(); });
    panelEl.querySelector('#mm-foreach-sep')?.addEventListener('change', e => { spec.sep = e.target.value; persist(); });
    panelEl.querySelector('#mm-foreach-record')?.addEventListener('change', e => {
      spec.template = { ...(spec.template || {}), record: e.target.value };
      persist();
    });
    panelEl.querySelector('#mm-foreach-anchors')?.addEventListener('change', e => {
      spec.template = { ...(spec.template || {}), anchors: e.target.value.split('\n').map(s => s.trim()).filter(Boolean) };
      persist();
    });
    panelEl.querySelector('#mm-foreach-cap')?.addEventListener('change', e => { spec.cap = Math.max(1, parseInt(e.target.value, 10) || 100); persist(); });

    // W2.7 — sub_workflow picker
    panelEl.querySelector('#mm-subwf-pick')?.addEventListener('change', e => {
      if (!e.target.value) return;
      spec.wfId = e.target.value;
      rerender();
    });
    panelEl.querySelector('#mm-subwf-id')?.addEventListener('change', e => { spec.wfId = e.target.value.trim(); persist(); });
    // P1-8 — "name = value" per line → the ["name=value"] wire form. Lines are
    // kept as written (a bad name is reported by the inspector, not dropped
    // silently here, so the author sees what to fix).
    const _subwfLines = (txt) => String(txt || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
      const i = l.indexOf('=');
      return i < 0 ? l : l.slice(0, i).trim() + '=' + l.slice(i + 1).trim();
    });
    panelEl.querySelector('#mm-subwf-inputs')?.addEventListener('change', e => {
      const v = _subwfLines(e.target.value);
      if (v.length) spec.inputs = v; else delete spec.inputs;
      persist();
    });
    panelEl.querySelector('#mm-subwf-outputs')?.addEventListener('change', e => {
      const v = _subwfLines(e.target.value);
      if (v.length) spec.outputs = v; else delete spec.outputs;
      persist();
    });

    // W2.11 — escrow form
    panelEl.querySelector('#mm-escrow-price')?.addEventListener('change', e => { spec.priceSats = Math.max(0, parseInt(e.target.value, 10) || 0); persist(); });
    panelEl.querySelector('#mm-escrow-lockblocks')?.addEventListener('change', e => { spec.lockBlocks = Math.max(1, parseInt(e.target.value, 10) || 144); persist(); });
    panelEl.querySelector('#mm-escrow-beneficiary')?.addEventListener('change', e => { spec.beneficiary = e.target.value.trim(); persist(); });
    panelEl.querySelector('#mm-escrow-ontimeout')?.addEventListener('change', e => { spec.onTimeout = e.target.value; persist(); });

    // W6.5 — token_transfer form
    panelEl.querySelector('#mm-tt-proto')?.addEventListener('change', e => { spec.proto = e.target.value === 'ordinal' ? 'ordinal' : 'bsv20'; rerender(); });
    panelEl.querySelector('#mm-tt-tokenid')?.addEventListener('change', e => { spec.tokenId = e.target.value.trim(); persist(); });
    panelEl.querySelector('#mm-tt-amount')?.addEventListener('change', e => { const v = e.target.value.trim(); spec.amount = /\{\{/.test(v) ? v : (Math.max(0, parseInt(v, 10) || 0)); persist(); });
    panelEl.querySelector('#mm-tt-outpoint')?.addEventListener('change', e => { spec.outpoint = e.target.value.trim(); persist(); });
    panelEl.querySelector('#mm-tt-to')?.addEventListener('change', e => { spec.to = e.target.value.trim(); persist(); });

    // W2.4 — form_input fields builder
    panelEl.querySelector('#mm-fi-add')?.addEventListener('click', () => {
      spec.fields = [...(Array.isArray(spec.fields) ? spec.fields : []), { key: '', label: '', type: 'text' }];
      rerender();
    });
    panelEl.querySelectorAll('.mm-fi-del').forEach(btn => btn.addEventListener('click', () => {
      spec.fields.splice(parseInt(btn.dataset.i, 10), 1);
      rerender();
    }));
    panelEl.querySelectorAll('.mm-fi-key').forEach(inp => inp.addEventListener('change', () => { spec.fields[parseInt(inp.dataset.i, 10)].key = inp.value.trim(); persist(); }));
    panelEl.querySelectorAll('.mm-fi-label').forEach(inp => inp.addEventListener('change', () => { spec.fields[parseInt(inp.dataset.i, 10)].label = inp.value; persist(); }));
    panelEl.querySelectorAll('.mm-fi-type').forEach(sel => sel.addEventListener('change', () => { spec.fields[parseInt(sel.dataset.i, 10)].type = sel.value; persist(); }));
    panelEl.querySelectorAll('.mm-fi-default').forEach(inp => inp.addEventListener('change', () => { spec.fields[parseInt(inp.dataset.i, 10)].default = inp.value; persist(); }));

    // W2.8 — contract_call paramMapping form
    panelEl.querySelector('#mm-cc-node')?.addEventListener('change', e => {
      spec.contractNodeId = e.target.value;
      const picked = contractNodes.find(c => c.id === e.target.value);
      const pickedName = String(picked?._contractName || '').trim();
      /* ── 2026-08-09 (flows audit F6) Was `if (picked && !spec.contractName)` — fill only when EMPTY. Preflight reports both cases too, for the paths that don't come through this handler. (archive §565) */
      if (picked && pickedName) {
        const changed = pickedName.toLowerCase() !== String(spec.contractName || '').toLowerCase();
        spec.contractName = pickedName;
        if (changed) _mmClearStaleMethod(spec);
      }
      rerender();
    });
    panelEl.querySelector('#mm-cc-instance')?.addEventListener('change', e => { spec.instanceTxid = e.target.value.trim(); persist(); });
    // A3 (flows-contract-chains-fix-plan) — deploy-step bind target. Reuses
    // contractNodeId (contract-workflow.js's deploy path already reads
    // `spec.contractNodeId || node.id` to decide meta.bindNodeId).
    panelEl.querySelector('#mm-cc-bindnode')?.addEventListener('change', e => { spec.contractNodeId = e.target.value; persist(); });
    // 2026-08-08 — recipe picker (replaces the five hardcoded palette presets). (archive §566)
    panelEl.querySelector('#mm-cc-recipe')?.addEventListener('change', e => {
      const key = e.target.value;
      if (!key) return;
      const [c, m] = key.split('.');
      const real = (window.bc_scrypt_lib?.listAdapters?.() || [])
        .find(a => String(a.contract || '').replace(/[^a-z0-9]/gi, '').toLowerCase() === c);
      spec.contractName = real?.contract || c;
      spec.methodName = m;
      // F5 — pull the adapter in NOW so the parameter form for the method we
      // just chose can actually render (it re-renders itself on arrival).
      _mmEnsureAdapter(spec.contractName);
      rerender();
    });
    panelEl.querySelector('#mm-cc-name')?.addEventListener('change', e => {
      const next = e.target.value.trim();
      // F6 — a method belongs to a contract. Changing the contract and keeping
      // `methodName` produced a step calling a method the new contract may not
      // have; the datalist below re-rendered, the stale VALUE did not.
      if (next.toLowerCase() !== String(spec.contractName || '').toLowerCase()) {
        spec.contractName = next;
        _mmClearStaleMethod(spec);
        _mmEnsureAdapter(next);
      }
      rerender();
    });
    panelEl.querySelector('#mm-cc-method')?.addEventListener('change', e => { spec.methodName = e.target.value.trim(); rerender(); });
    // UI-only filter toggle (F3 §2.2.4) — not persisted to actionSpec, so no
    // persist() here; and it only reorders this form's method list, so the
    // panel repaint is enough (was a full renderRight()).
    panelEl.querySelector('#mm-cc-onlyheadless')?.addEventListener('change', e => {
      M._mmCcOnlyHeadless = !!e.target.checked;
      try { localStorage.setItem(_MM_CC_ONLY_HEADLESS_KEY, M._mmCcOnlyHeadless ? '1' : '0'); } catch {}
      _repaintStep();
    });
    panelEl.querySelector('#mm-cc-fundsats')?.addEventListener('change', e => { spec.fundSats = Math.max(0, parseInt(e.target.value, 10) || 0); persist(); });
    // G4 — one control writes BOTH fields the compiler reads, so they can no
    // longer disagree. rerender() because the Actor section's visibility and
    // the "what will happen" preview both depend on the choice.
    panelEl.querySelector('#mm-cc-runby')?.addEventListener('change', e => { _applyRunBy(spec, e.target.value); persist(); rerender(); });
    // Фаза I3 — the wizard writes through the SAME _applyRunBy the picker
    // uses. It is a way of answering the question, not a second way of
    // writing the spec.
    panelEl.querySelector('#mm-cc-runby-wiz')?.addEventListener('click', (e) => {
      e.preventDefault();
      _runByWizard((v) => { _applyRunBy(spec, v); persist(); rerender(); });
    });
    // G1 — "I know what I want to happen, not which contract does it".
    panelEl.querySelector('#mm-cc-tpl')?.addEventListener('click', e => { e.preventDefault(); _showTemplateGallery(); });
    panelEl.querySelectorAll('.mm-cc-ptype').forEach(sel => sel.addEventListener('change', () => {
      const p = sel.dataset.p;
      spec.paramMapping = spec.paramMapping || {};
      spec.paramMapping[p] = { type: sel.value };
      rerender();
    }));
    panelEl.querySelectorAll('.mm-cc-pval').forEach(elm => elm.addEventListener('change', () => {
      const p = elm.dataset.p; const f = elm.dataset.f;
      spec.paramMapping = spec.paramMapping || {};
      spec.paramMapping[p] = { ...(spec.paramMapping[p] || {}), [f]: elm.value };
      persist();
    }));
    panelEl.querySelectorAll('.mm-cc-pnode').forEach(sel => sel.addEventListener('change', () => {
      const p = sel.dataset.p;
      spec.paramMapping = spec.paramMapping || {};
      spec.paramMapping[p] = { ...(spec.paramMapping[p] || {}), fromNode: sel.value };
      persist();
    }));
    panelEl.querySelector('#mm-cc-cond-add')?.addEventListener('click', () => {
      spec.conditions = [...(Array.isArray(spec.conditions) ? spec.conditions : []), { type: 'ctx_check' }];
      _secSet(`${node.id}:st:conds`, true); // same rule as extract above
      rerender();
    });
    panelEl.querySelectorAll('.mm-cc-cond-del').forEach(btn => btn.addEventListener('click', () => {
      spec.conditions.splice(parseInt(btn.dataset.i, 10), 1);
      rerender();
    }));
    // 2026-08-04 (gaps plan §7) — sc_cond's two edges + how its conditions combine.
    panelEl.querySelector('#mm-cc-agg')?.addEventListener('change', e => {
      spec.aggregation = e.target.value === 'OR' ? 'OR' : 'AND';
      persist(); rerender();
    });
    panelEl.querySelector('#mm-cc-goto-met')?.addEventListener('change', e => {
      const v = String(e.target.value || '').trim();
      if (v) spec.gotoMet = v; else delete spec.gotoMet;
      persist();
    });
    panelEl.querySelector('#mm-cc-goto-unmet')?.addEventListener('change', e => {
      const v = String(e.target.value || '').trim();
      if (v) spec.gotoUnmet = v; else delete spec.gotoUnmet;
      persist();
    });
    panelEl.querySelectorAll('.mm-cc-cond-type').forEach(sel => sel.addEventListener('change', () => {
      const i = parseInt(sel.dataset.i, 10);
      spec.conditions[i] = { type: sel.value };
      rerender();
    }));
    panelEl.querySelectorAll('#mm-cc-conds .mm-cf').forEach(elm => elm.addEventListener('change', () => {
      const i = parseInt(elm.dataset.i, 10);
      const c = spec.conditions[i]; if (!c) return;
      const field = elm.dataset.field;
      if (field === '_multiJson') {
        try { const parsed = JSON.parse(elm.value); c.contracts = parsed.contracts || []; c.aggregation = parsed.aggregation || 'AND'; } catch { _toast('Invalid JSON', '⚠️'); return; }
      } else if (field === 'value') {
        const raw = elm.value; const num = Number(raw);
        c.value = (raw.trim() !== '' && !isNaN(num)) ? num : raw;
      } else if (field === 'minSigs' || field === 'minConf') {
        c[field] = Math.max(1, parseInt(elm.value, 10) || 1);
      } else {
        c[field] = elm.value;
      }
      persist();
    }));

    // Extract rows
    panelEl.querySelector('#mm-step-ex-add')?.addEventListener('click', () => {
      spec.extract = [...(Array.isArray(spec.extract) ? spec.extract : []), { key: '', from: 'rec', idx: 0 }];
      // Adding a row inside a section the user had explicitly collapsed must
      // not append it out of sight — an explicit add re-opens the section.
      _secSet(`${node.id}:st:out`, true);
      rerender();
    });
    panelEl.querySelectorAll('.mm-step-ex-del').forEach(btn => btn.addEventListener('click', () => {
      spec.extract.splice(parseInt(btn.dataset.i, 10), 1);
      rerender();
    }));
    panelEl.querySelectorAll('.mm-step-ex-key').forEach(inp => inp.addEventListener('change', () => {
      spec.extract[parseInt(inp.dataset.i, 10)].key = inp.value.trim();
      persist();
    }));
    panelEl.querySelectorAll('.mm-step-ex-from').forEach(sel => sel.addEventListener('change', () => {
      const i = parseInt(sel.dataset.i, 10);
      const key = spec.extract[i]?.key || '';
      spec.extract[i] = { key, from: sel.value, ...(sel.value === 'rec' ? { idx: 0 } : {}), ...(sel.value === 'recAll' ? { agg: 'count' } : {}) };
      rerender();
    }));
    panelEl.querySelectorAll('.mm-step-ex-arg').forEach(inp => inp.addEventListener('change', () => {
      const i = parseInt(inp.dataset.i, 10);
      const arg = inp.dataset.arg;
      const ex = spec.extract[i]; if (!ex) return;
      if (arg === 'agg') { ex[arg] = inp.value; rerender(); return; }
      ex[arg] = (arg === 'idx' || arg === 'field' || arg === 'scanLimit') && inp.type === 'number' ? (parseInt(inp.value, 10) || 0) : inp.value.trim();
      persist();
    }));
  }

  function _wireGuestSeat(panelEl, node, brd, spec, persist) {
    const G = M.S?.bc?.wfGuest;
    if (!G) return;
    const actor = spec.actor || {};
    panelEl.querySelector('#mm-step-guest-new')?.addEventListener('click', async () => {
      const label = await promptAsync('Who is this? (shown to them on the invitation page, e.g. "Contractor")', '');
      if (label == null) return;
      let seat;
      try { seat = G.newSeat({ label: String(label).trim(), boardId: brd.id }); }
      catch (e) { notify('Could not make an invitation: ' + (e?.message || e)); return; }
      spec.actor = { ...(spec.actor || {}), kind: 'addr', addr: '', guestSeat: seat.joinId, guestJoinAddr: seat.joinAddr, ...(seat.label ? { guestLabel: seat.label } : {}) };
      persist();
      try { await G.fundDraft(seat); } catch (e) { notify('The invitation is made, but its payment could not be queued: ' + (e?.message || e) + ' — use “Fund again”.'); }
      try { await navigator.clipboard.writeText(G.linkFor(seat)); } catch {}
      _toast('Invitation link copied. Approve its payment in Outbox — the link works once that is sent.', '🎟');
    });
    if (!actor.guestSeat || actor.addr) return;
    const statusEl = panelEl.querySelector('#mm-step-guest-status');
    const show = (st) => {
      if (!statusEl) return;
      statusEl.textContent = st.claimed ? 'taken' : st.funded ? `link is live (${Number(st.balance || 0).toLocaleString('en-US')} sat waiting for them)` : 'not funded yet — approve its payment in Outbox';
    };
    const check = async (fresh) => {
      try {
        const st = await _guestSeatStatus(actor, { fresh });
        if (st.claimed) {
          if (_applyGuestClaim(node, brd, actor.guestSeat, st.guestAddr)) {
            _toast(`${actor.guestLabel || 'The guest'} took the invitation: ${st.guestAddr.slice(0, 10)}…`, '🎟');
            try { renderRight(); } catch {}
          }
          return;
        }
        show(st);
      } catch (e) { if (statusEl) statusEl.textContent = 'could not check (' + (e?.message || e) + ')'; }
    };
    check(false);
    panelEl.querySelector('#mm-step-guest-check')?.addEventListener('click', () => check(true));
    panelEl.querySelector('#mm-step-guest-copy')?.addEventListener('click', async () => {
      const seat = G.getSeat(actor.guestSeat);
      if (!seat) return;
      try { await navigator.clipboard.writeText(G.linkFor(seat)); _toast('Invitation link copied.', '📋'); }
      catch { await promptAsync('Copy this link:', G.linkFor(seat)); }
    });
    panelEl.querySelector('#mm-step-guest-fund')?.addEventListener('click', async () => {
      const seat = G.getSeat(actor.guestSeat);
      if (!seat) return;
      try { await G.fundDraft(seat); _toast('Payment for the invitation is in Outbox.', '💸'); }
      catch (e) { notify('Could not queue the payment: ' + (e?.message || e)); }
    });
    panelEl.querySelector('#mm-step-guest-cancel')?.addEventListener('click', async () => {
      const seat = G.getSeat(actor.guestSeat);
      let st = null; try { st = await _guestSeatStatus(actor, { fresh: true }); } catch {}
      if (st?.claimed) { check(true); return; }
      if (!(await confirmAsync(seat && st?.funded
        ? `Cancel the invitation? Its ${Number(st.balance || 0).toLocaleString('en-US')} sat come back to your wallet, and the link stops working.`
        : 'Cancel the invitation? The step goes back to an empty address.'))) return;
      if (seat && st?.funded) {
        try { await G.revoke(seat.joinId); }
        catch (e) { notify('Could not take the coin back: ' + (e?.message || e) + ' — the invitation stays.'); return; }
      }
      const a = { ...(spec.actor || {}) };
      delete a.guestSeat; delete a.guestJoinAddr; delete a.guestLabel;
      spec.actor = { ...a, kind: 'addr', addr: '' };
      _guestStatusCache.delete(actor.guestSeat);
      persist();
    });
  }

  // W4.3 — minimal roles-registry manager. A prompt-chained flow (name → kind → kind-specific fields), same lineage as the trigger wizard's own v1
  // (mindmap-workflow-productization-plan.md… (archive §585)
  function _openRolesManager(brd, onChange) {
    if (!brd.wfRoles) brd.wfRoles = {};
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:99999;display:flex;align-items:center;justify-content:center';
    const box = document.createElement('div');
    box.style.cssText = 'background:var(--c-bg2,#1a1a2e);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:16px;max-width:440px;width:92vw;max-height:80vh;overflow:auto;font-size:12px;color:var(--c-text,#eee)';
    overlay.appendChild(box);
    function describe(r) {
      if (r.kind === 'addr') return `address ${(r.addr || '?').slice(0, 10)}…`;
      if (r.kind === 'group') return `group (${(r.group?.members || []).length}, K=${r.quorum?.min || 1})`;
      if (r.kind === 'token_holder') return `${r.token?.proto || 'bsv20'} holder (${r.token?.assetId || '?'})`;
      return r.kind || '?';
    }
    function render() {
      const names = Object.keys(brd.wfRoles);
      box.innerHTML = `
        <div style="font-weight:600;margin-bottom:8px">🎭 Process roles</div>
        <div style="font-size:10px;color:var(--c-text3,#999);margin-bottom:10px">A role is a reusable actor — define it once, reference it from any step's actor kind "🎭 Process role" by name instead of repeating the same address/group/token-gate.</div>
        ${names.length ? names.map(n => `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(255,255,255,.08)">
          <span><strong>${esc(n)}</strong> — ${esc(describe(brd.wfRoles[n]))}</span>
          <span>
            <button type="button" class="mm-role-edit" data-name="${esc(n)}" title="Edit" style="margin-right:4px">✏️</button>
            <button type="button" class="mm-role-del" data-name="${esc(n)}" title="Delete">✕</button>
          </span>
        </div>`).join('') : '<div style="color:var(--c-text3,#999)">No roles yet.</div>'}
        <button type="button" id="mm-role-add" class="mm-ab sec" style="width:100%;margin-top:10px">+ Add role</button>
        <button type="button" id="mm-role-close" class="mm-ab sec" style="width:100%;margin-top:6px">Close</button>
      `;
      box.querySelectorAll('.mm-role-del').forEach(b => b.addEventListener('click', () => {
        delete brd.wfRoles[b.dataset.name]; onChange(); render();
      }));
      box.querySelectorAll('.mm-role-edit').forEach(b => b.addEventListener('click', () => editRole(b.dataset.name)));
      box.querySelector('#mm-role-add').addEventListener('click', () => editRole(null));
      box.querySelector('#mm-role-close').addEventListener('click', () => { try { document.body.removeChild(overlay); } catch {} });
    }
    async function editRole(existingName) {
      const name = (existingName || (await promptAsync('Role name (e.g. approver, auditor):', '')) || '').trim();
      if (!name) return;
      const existing = brd.wfRoles[name];
      const kind = ((await promptAsync('Kind — "addr", "group", or "token_holder":', existing?.kind || 'addr')) || '').trim();
      if (!['addr', 'group', 'token_holder'].includes(kind)) { notify('Unknown kind — must be addr, group, or token_holder.'); return; }
      if (kind === 'addr') {
        const addr = ((await promptAsync('Address:', existing?.addr || '')) || '').trim();
        if (!addr) return;
        brd.wfRoles[name] = { kind: 'addr', addr };
      } else if (kind === 'group') {
        const membersStr = (await promptAsync('Addresses, comma-separated:', (existing?.group?.members || []).join(','))) || '';
        const members = membersStr.split(',').map(s => s.trim()).filter(Boolean);
        if (!members.length) return;
        const quorumStr = await promptAsync('Quorum K (of ' + members.length + '):', String(existing?.quorum?.min || members.length));
        const min = Math.max(1, Math.min(members.length, parseInt(quorumStr || String(members.length), 10) || members.length));
        brd.wfRoles[name] = { kind: 'group', group: { members }, quorum: { min } };
      } else {
        const proto = ((await promptAsync('Proto — "bsv20" or "ordinal":', existing?.token?.proto || 'bsv20')) || 'bsv20').trim();
        const assetId = ((await promptAsync('Asset ID (ticker for bsv20, content-fingerprint for ordinal):', existing?.token?.assetId || '')) || '').trim();
        if (!assetId) return;
        const minStr = await promptAsync('Minimum balance (bsv20 only):', String(existing?.token?.min || 1));
        const min = Math.max(1, parseInt(minStr || '1', 10) || 1);
        brd.wfRoles[name] = { kind: 'token_holder', token: { proto: proto === 'ordinal' ? 'ordinal' : 'bsv20', assetId, min } };
      }
      onChange(); render();
    }
    render();
    document.body.appendChild(overlay);
  }

    return { renderStepPanel: _renderStepPanel };
  }

  window.BitClawFlowsPanel = { create };
})();
