/* v3-policy.js — Outbox Policy + Installed Apps Manager */
(function () {
  'use strict';

  const MODES = [
    { id: 'disabled',              label: '🚫 Disabled',               desc: 'No auto-processing. Manual only.' },
    { id: 'manual',                label: '✋ Manual',                  desc: 'Queue drafts; user approves each one.' },
    { id: 'ask_every_time',        label: '❓ Ask Every Time',          desc: 'Prompt before every broadcast.' },
    { id: 'auto_message_only',     label: '💬 Auto — Messages Only',    desc: 'Auto-broadcast BT messages; queue everything else.' },
    { id: 'auto_publish_no_spend', label: '📢 Auto — Publish, No Spend', desc: 'Auto-broadcast zero-sat OP_RETURN (excludes contract/spend actions).' },
    { id: 'auto_under_limit',      label: '⚡ Auto — Under Spend Limit', desc: 'Auto-broadcast if tx cost ≤ maxSatsPerTx cap.' },
    // v2 plan Фаза 5.4 — narrower than auto_under_limit: only drafts created by
    // executeAssignment() to fulfil a workflow step someone else assigned to
    // ME (meta.wfAssignment) — I already agreed to run that specific workflow,
    // so this is more trustworthy than a blanket spend-limit auto mode. Still
    // gated by maxSatsPerTx/dailyCap/cooldown/allowExecutors like every other
    // auto mode (bc.autoprocess.checkAndProcess).
    { id: 'auto_my_assigned_steps', label: '🛰 Auto — My Assigned Workflow Steps', desc: 'Auto-broadcast steps assigned to me by a workflow I\'m participating in (still respects the caps below).' },
  ];

  const DEFAULT_CAPS = {
    maxSatsPerTx:       1000,
    dailySpendCap:      10000,
    maxFeeSats:         500,
    allowedRecordTypes: '',          // blank = all types allowed (old 'BT,PF,GP,EK' silently blocked v3 types: TK,TR,MM,SC,DN,ATP,HOST_*,REACT…)
    cooldownSec:        30,
    maxQueuedDrafts:    50,
    allowExecutors:     false,       // opt-in for contract/spend executor drafts under auto modes
    // One-tap purchases (micropayments-1c-store-plan Ф3.3). Separate from every
    // mode above: these never go through the Outbox, they are paid from the
    // micropayment pocket (its own key, its own balance) straight to a seller's
    // worker. Off until the person turns it on; amounts in US cents.
    microPayEnabled:    false,
    microPayMaxCents:   5,           // per purchase — above this, confirm as usual
    microPayDailyCents: 100,         // per UTC day across all purchases
    // Фаза 3.1 (aaa-platform-master-plan-2026-08-10.md) — 0/unset (default)
    // means this feature is off and every existing wallet keeps today's
    // single-key broadcast behavior byte-for-byte. > 0 means a draft whose
    // sats exceed this threshold should be redirected to a multisigpayment
    // cosign draft (outbox-cosign-gate.js's checkAndRedirect) instead of
    // broadcasting with a single key — closes the gap where the engine
    // supports M-of-N for OTHER people's processes (multisig/multisigpayment,
    // the only two execKeys in the whole catalog proven by a real mainnet
    // spend) but the owner's own Outbox is approved by one click of one
    // person. NOT YET READ by core.js/shell.js — see the spec doc for why
    // the two integration call sites are deferred to a session with live-test
    // access. Present in DEFAULT_CAPS now so the UI field and the policy
    // storage shape exist ahead of that wiring, and so a user who sets it
    // today has it persisted (harmlessly inert) rather than needing to reset
    // it once the gate goes live.
    requireCosignAboveSats: 0,
    // Companion setting: exactly 3 addresses (owner + cosigners) — required
    // once requireCosignAboveSats > 0. multisigpayment.unlock is a FIXED
    // 3-of-3 ABI shape (Sig[3]/PubKey[3] baked at deploy time), not a
    // configurable M-of-N — see docs/plans/outbox-multisig-gate-spec-
    // 2026-08-10.md for why that contract specifically, not a new one.
    cosignAddresses: null,
  };

  // Module ids that ship with the shell (not user-removable in the Apps tab).
  const BUILTINS = new Set([
    'tamagotchi','pixel','mindmap','bookstore','facebox','kb',
    'poker','clawroll','contracts','dns','taskboard','social',
    'run-agent','build-app','profile','contacts','inbox','discover',
  ]);

  // ── State ─────────────────────────────────────────────────────────────────
  let _pfId        = null;
  let _policy      = null;          // { global:{mode,caps}, per_entity:{} }
  let _activeTab   = 'global';      // entity id for policy detail
  let _entities    = [];            // [{id,label}] per-entity overrides
  let _mainTab     = 'policy';      // 'policy' | 'apps'
  let _installedApps = [];          // from bc.settings.getInstalledApps()
  let _appsLoading = false;
  let _settingsUpdatedHandler = null;
  let _modules     = [];            // canonical module registry from shell (per-module policy)

  // ── Helpers ───────────────────────────────────────────────────────────────
  const bc  = () => window.__v3?.bc;
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const $   = id => document.getElementById(id);

  async function _loadPolicy() {
    const settings = await bc()?.settings?.get(_pfId);
    _policy   = settings?.outbox_policy || { global: { mode: 'manual', caps: {} }, per_entity: {} };
    _entities = Object.keys(_policy.per_entity || {}).map(id => ({ id, label: id }));
  }

  async function _loadApps() {
    _appsLoading = true;
    _renderAppsContent();
    try {
      _installedApps = await bc()?.settings?.getInstalledApps(_pfId) || [];
    } catch { _installedApps = []; }
    _appsLoading = false;
    _renderAppsContent();
  }

  function _policyFor(entityId) {
    if (entityId === 'global') return _policy?.global || { mode: 'manual', caps: {} };
    return _policy?.per_entity?.[entityId] || { mode: null, caps: {} };
  }

  async function _savePolicy(entityId, patch) {
    if (!bc()?.settings) { _toast('bc.settings not available'); return; }
    const prev = _policyFor(entityId);
    await bc().settings.setPolicy(entityId === 'global' ? null : entityId, patch, _pfId);
    await _loadPolicy();
    _renderDetail(_activeTab);
    _renderEntityList();
    _toast('Policy saved');

    const changes = [];
    if (patch.mode !== undefined && patch.mode !== prev.mode)
      changes.push(`mode: ${prev.mode||'inherit'} → ${patch.mode||'inherit'}`);
    if (patch.caps) Object.entries(patch.caps).forEach(([k,v]) => {
      const old = prev.caps?.[k];
      if (old !== v) changes.push(`${k}: ${old??'—'} → ${v}`);
    });
    if (changes.length) {
      bc()?.outbox?.addAuditLog({
        label:  `Policy updated (${entityId === 'global' ? 'global' : 'entity:'+entityId})`,
        detail: changes.join(', '),
        source: 'v3-policy', step: 'settings:policy',
        meta:   { entityId, changes },
      });
    }
  }

  function _toast(msg, ok = true) {
    const el = $('v3pol-toast');
    if (!el) return;
    el.textContent = msg;
    el.style.background = ok ? '#238636' : '#b91c1c';
    el.style.opacity = '1';
    setTimeout(() => { el.style.opacity = '0'; }, 2500);
  }

  // Non-blocking replacement for window.confirm() — same OK/Cancel shape,
  // resolves true on OK, false on Cancel/click-outside/Escape. Anchored under
  // #v3 (falls back to body) so it renders above the app shell regardless of
  // which panel is mounted; styled with this module's own v3pol-modal/
  // v3pol-btn classes (already injected by _injectCSS) so it matches the
  // "Add Entity Override" modal exactly.
  function _confirmAsync(msg) {
    return new Promise(resolve => {
      const root = document.getElementById('v3') || document.body;
      const overlay = document.createElement('div');
      overlay.className = 'v3pol-modal';
      overlay.innerHTML = `
        <div class="v3pol-modal-box">
          <div class="v3pol-modal-title">Confirm</div>
          <div class="v3pol-modal-label" style="font-size:13px;color:#c9d1d9">${esc(msg)}</div>
          <div class="v3pol-modal-actions">
            <button class="v3pol-btn v3pol-btn--danger" data-act="ok">OK</button>
            <button class="v3pol-btn v3pol-btn--ghost" data-act="cancel">Cancel</button>
          </div>
        </div>`;
      const cleanup = val => {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
        resolve(val);
      };
      const onKey = e => { if (e.key === 'Escape') cleanup(false); };
      overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(false); });
      overlay.querySelector('[data-act="ok"]').addEventListener('click', () => cleanup(true));
      overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => cleanup(false));
      document.addEventListener('keydown', onKey);
      root.appendChild(overlay);
    });
  }

  // ── Policy Tab Renders ────────────────────────────────────────────────────
  function _renderEntityList() {
    const list = $('v3pol-entity-list');
    if (!list) return;

    const moduleIds = new Set(_modules.map(m => m.id));
    // Custom overrides = per-entity keys that aren't known modules (agents, profiles, apps).
    const custom = _entities.filter(e => !moduleIds.has(e.id));
    const globalMode = (_policyFor('global').mode) || 'manual';
    const globalLabel = MODES.find(m => m.id === globalMode)?.label || globalMode;

    const plainRow = (e, icon) => {
      const pol = _policyFor(e.id);
      const modeLabel = MODES.find(m => m.id === (pol.mode||'manual'))?.label || pol.mode || '—';
      const active = e.id === _activeTab ? 'v3pol-entity--active' : '';
      return `<div class="v3pol-entity ${active}" onclick="__v3polTab(${jsq(e.id)})">
        <span class="v3pol-entity-name">${icon ? esc(icon)+' ' : ''}${esc(e.label)}</span>
        <span class="v3pol-entity-mode">${esc(modeLabel)}</span>
      </div>`;
    };

    // Per-module rows: icon + name (click → detail) + inline mode <select> for quick config.
    const moduleRows = _modules.map(m => {
      const ovr  = _policy?.per_entity?.[m.id];
      const mode = ovr?.mode || '__inherit__';
      const active = m.id === _activeTab ? ' v3pol-entity--active' : '';
      const opts = [`<option value="__inherit__"${mode==='__inherit__'?' selected':''}>↩ Inherit</option>`]
        .concat(MODES.map(o => `<option value="${o.id}"${mode===o.id?' selected':''}>${esc(o.label)}</option>`))
        .join('');
      return `<div class="v3pol-mod-row${active}">
        <span class="v3pol-mod-click" onclick="__v3polTab(${jsq(m.id)})" title="Open detail config">
          <span class="v3pol-mod-icon">${esc(m.icon||'•')}</span>
          <span class="v3pol-mod-name">${esc(m.label)}</span>
        </span>
        <select class="v3pol-mod-select" onclick="event.stopPropagation()" onchange="__v3polQuickMode(${jsq(m.id)},this.value)">${opts}</select>
      </div>`;
    }).join('');

    list.innerHTML =
      `<div class="v3pol-group-title">Default</div>` +
      plainRow({ id: 'global', label: 'Global default' }, '🌐') +
      `<div class="v3pol-group-title">Modules — auto-execution <span class="v3pol-group-hint">(inherit = ${esc(globalLabel)})</span></div>` +
      moduleRows +
      (custom.length
        ? `<div class="v3pol-group-title">Custom overrides</div>` + custom.map(e => plainRow(e)).join('')
        : '');
  }

  function _renderDetail(entityId) {
    const panel = $('v3pol-detail');
    if (!panel) return;
    const pol     = _policyFor(entityId);
    const caps    = { ...DEFAULT_CAPS, ...(pol.caps || {}) };
    const isGlobal = entityId === 'global';
    const heading  = isGlobal ? '🌐 Global Default Policy' : `⚙️ Override: <code>${esc(entityId)}</code>`;

    const modeRadios = MODES.map(m => {
      const checked = (pol.mode || 'manual') === m.id ? 'checked' : '';
      return `<label class="v3pol-radio${checked?' v3pol-radio--active':''}">
        <input type="radio" name="v3pol_mode" value="${esc(m.id)}" ${checked} onchange="__v3polModeChange(${jsq(entityId)},this.value)">
        <span class="v3pol-radio-label">${m.label}</span>
        <span class="v3pol-radio-desc">${m.desc}</span>
      </label>`;
    }).join('');

    const inheritRow = isGlobal ? '' : `
      <label class="v3pol-radio${!pol.mode?' v3pol-radio--active':''}">
        <input type="radio" name="v3pol_mode" value="__inherit__" ${!pol.mode?'checked':''} onchange="__v3polModeChange(${jsq(entityId)},'__inherit__')">
        <span class="v3pol-radio-label">↩ Inherit Global</span>
        <span class="v3pol-radio-desc">Use global policy for this entity.</span>
      </label>`;

    panel.innerHTML = `
      <h3 class="v3pol-detail-heading">${heading}</h3>
      <section class="v3pol-section">
        <div class="v3pol-section-title">Processing Mode</div>
        <div class="v3pol-modes">${inheritRow}${modeRadios}</div>
      </section>
      <section class="v3pol-section">
        <div class="v3pol-section-title">Spend Caps</div>
        <div class="v3pol-caps-grid">
          ${_capRow('Max sats per TX',     'maxSatsPerTx',    caps.maxSatsPerTx,    'sats')}
          ${_capRow('Daily spend cap',     'dailySpendCap',   caps.dailySpendCap,   'sats')}
          ${_capRow('Max fee sats',        'maxFeeSats',      caps.maxFeeSats,      'sats')}
          ${_capRow('Cooldown between TXs','cooldownSec',     caps.cooldownSec,     'sec')}
          ${_capRow('Max queued drafts',   'maxQueuedDrafts', caps.maxQueuedDrafts, '')}
        </div>
      </section>
      <section class="v3pol-section">
        <div class="v3pol-section-title">Allowed Record Types</div>
        <div class="v3pol-rt-row">
          <input id="v3pol_rt" class="v3pol-input" type="text" value="${esc(caps.allowedRecordTypes)}"
            placeholder="TK,TR,MM,GP,PF,BT,DN,SC…" style="width:100%;box-sizing:border-box">
          <div class="v3pol-input-hint">Comma-separated. Leave blank = all types allowed.</div>
        </div>
      </section>
      ${isGlobal ? `<section class="v3pol-section">
        <div class="v3pol-section-title">One-tap purchases</div>
        <label class="v3pol-check">
          <input type="checkbox" id="v3pol_micropay" ${caps.microPayEnabled ? 'checked' : ''}>
          <span>Buy cheap items without a confirmation
            <span class="v3pol-input-hint" style="display:block">Paid from your micropayment pocket only (Book Store → Pocket), never from the main wallet. Anything above the per-item limit, or past the daily limit, asks as usual.</span>
          </span>
        </label>
        <div class="v3pol-caps-grid">
          ${_capRow('Per item up to', 'microPayMaxCents', caps.microPayMaxCents, '¢')}
          ${_capRow('Per day up to', 'microPayDailyCents', caps.microPayDailyCents, '¢')}
        </div>
      </section>` : ''}
      <section class="v3pol-section">
        <div class="v3pol-section-title">Contract / Spend Executors</div>
        <label class="v3pol-check">
          <input type="checkbox" id="v3pol_allow_exec" ${caps.allowExecutors ? 'checked' : ''}>
          <span>Allow auto-execution of contract &amp; spend actions
            <span class="v3pol-input-hint" style="display:block">sCrypt deploy/call, MindMap CLTV, bookstore buy/grant, host-stop. Off = always wait for manual approval, even under auto modes.</span>
          </span>
        </label>
      </section>
      <section class="v3pol-section">
        <div class="v3pol-section-title">Cosign Gate (Multisig)</div>
        <div class="v3pol-caps-grid">
          ${_capRow('Require cosign above', 'requireCosignAboveSats', caps.requireCosignAboveSats || 0, 'sats')}
        </div>
        <div class="v3pol-input-hint" style="margin:4px 0 8px">0 = off, single-key broadcast unchanged. Above 0, a draft exceeding this amount is redirected to a multisigpayment (3-of-3) cosign draft instead of broadcasting directly. Fixed 3-of-3 ABI — exactly 3 addresses below, owner + 2 cosigners (two may be derived from the same wallet).</div>
        ${[0,1,2].map(i => `<input id="v3pol_cosign_addr_${i}" class="v3pol-input" type="text"
            value="${esc((caps.cosignAddresses && caps.cosignAddresses[i]) || '')}"
            placeholder="${i===0?'Owner address':'Cosigner '+(i+1)+' address'}"
            style="width:100%;box-sizing:border-box;margin-bottom:4px">`).join('')}
      </section>
      <div class="v3pol-actions">
        <button class="v3pol-btn v3pol-btn--primary" onclick="__v3polSaveCaps(${jsq(entityId)})">💾 Save Caps</button>
        ${isGlobal ? '' : `<button class="v3pol-btn v3pol-btn--danger" onclick="__v3polRemoveOverride(${jsq(entityId)})">🗑 Remove Override</button>`}
        <button class="v3pol-btn v3pol-btn--ghost" onclick="__v3polSyncChain()">⛓ Sync to Chain</button>
      </div>
      <div class="v3pol-preview">
        <div class="v3pol-preview-title">Effective policy JSON</div>
        <pre>${esc(JSON.stringify(_policyFor(entityId), null, 2))}</pre>
      </div>`;
  }

  function _capRow(label, key, value, unit) {
    return `<div class="v3pol-cap-row">
      <label class="v3pol-cap-label">${label}</label>
      <div class="v3pol-cap-input-wrap">
        <input id="v3pol_cap_${key}" class="v3pol-input v3pol-cap-input" type="number" min="0" value="${value}">
        ${unit ? `<span class="v3pol-cap-unit">${unit}</span>` : ''}
      </div>
    </div>`;
  }

  // ── Apps Tab Renders ──────────────────────────────────────────────────────
  function _renderAppsContent() {
    const panel = $('v3pol-apps-panel');
    if (!panel) return;

    if (_appsLoading) {
      panel.innerHTML = `
        <div class="v3pol-loader-wrap">
          <div class="v3pol-spinner"></div>
          <div class="v3pol-loader-text">Loading installed apps…</div>
        </div>`;
      return;
    }

    if (!_installedApps.length) {
      panel.innerHTML = `
        <div class="v3pol-apps-empty">
          <div style="font-size:32px;margin-bottom:8px">📦</div>
          <div>No installed apps.</div>
          <div style="font-size:12px;color:#8b949e;margin-top:4px">Install apps from <strong>Build App → Browse</strong>.</div>
        </div>
        <div class="v3pol-actions" style="margin-top:16px">
          <button class="v3pol-btn v3pol-btn--ghost" onclick="__v3polSyncChain()">⛓ Sync Settings to Chain</button>
          <button class="v3pol-btn v3pol-btn--ghost" onclick="__v3polRefreshApps()">↺ Refresh</button>
        </div>`;
      return;
    }

    const rows = _installedApps.map(app => {
      const id      = esc(app.id || app.appId || '');
      const name    = esc(app.name || app.id || app.appId || '(unknown)');
      const icon    = esc(app.icon || '📦');
      const txid    = esc(app.txid || '');
      const txShort = app.txid ? app.txid.slice(0,16)+'…' : '(none)';
      const isBuiltin = BUILTINS.has(app.id || app.appId || '');
      const date    = app.installedAt ? new Date(app.installedAt).toLocaleDateString() : '—';
      return `
        <div class="v3pol-app-card" id="v3pol-app-${id}">
          <div class="v3pol-app-header">
            <span class="v3pol-app-icon">${icon}</span>
            <div class="v3pol-app-info">
              <div class="v3pol-app-name">${name}${isBuiltin ? ' <span class="v3pol-builtin-badge">builtin</span>' : ''}</div>
              <div class="v3pol-app-meta">Installed ${date}</div>
            </div>
            ${isBuiltin ? '' : `<button class="v3pol-btn v3pol-btn--danger v3pol-btn--sm" onclick="__v3polUninstallApp(${jsq(app.id || app.appId || '')})">🗑 Remove</button>`}
          </div>
          <div class="v3pol-app-txid-row">
            <span class="v3pol-txid-label">TX:</span>
            <code class="v3pol-txid-val" title="${txid}">${txShort}</code>
            ${txid ? `<a href="https://whatsonchain.com/tx/${txid}" target="_blank" rel="noopener" class="v3pol-woc-link">↗</a>` : ''}
          </div>
          ${isBuiltin ? '' : `
          <div class="v3pol-app-override" id="v3pol-ovr-${id}">
            <input class="v3pol-input v3pol-txid-input" id="v3pol-txin-${id}"
              placeholder="Paste new TXID to load different version…" value="">
            <div class="v3pol-app-override-actions">
              <button class="v3pol-btn v3pol-btn--primary v3pol-btn--sm" onclick="__v3polApplyTxid(${jsq(app.id || app.appId || '')})">💾 Apply</button>
              <button class="v3pol-btn v3pol-btn--ghost v3pol-btn--sm" onclick="__v3polClearCache(${jsq(app.id || app.appId || '')},${jsq(app.txid || '')})">🗑 Clear cache</button>
            </div>
          </div>`}
        </div>`;
    }).join('');

    panel.innerHTML = `
      <div class="v3pol-apps-list">${rows}</div>
      <div class="v3pol-actions" style="margin-top:16px;border-top:1px solid #21262d;padding-top:14px">
        <button class="v3pol-btn v3pol-btn--ghost" onclick="__v3polSyncChain()">⛓ Sync Settings to Chain</button>
        <button class="v3pol-btn v3pol-btn--ghost" onclick="__v3polRefreshApps()">↺ Refresh</button>
      </div>`;
  }

  // ── Main render ───────────────────────────────────────────────────────────
  function _render() {
    const wrap = $('v3pol-wrap');
    if (!wrap) return;
    wrap.innerHTML = `
      <div class="v3pol-tabs">
        <button class="v3pol-tab${_mainTab==='policy'?' v3pol-tab--active':''}" onclick="__v3polMainTab('policy')">🛡 Policy</button>
        <button class="v3pol-tab${_mainTab==='apps'?' v3pol-tab--active':''}" onclick="__v3polMainTab('apps')">📦 Apps</button>
      </div>

      <div id="v3pol-policy-panel" class="v3pol-panel${_mainTab==='policy'?'':' v3pol-panel--hidden'}">
        <div class="v3pol-layout">
          <aside class="v3pol-sidebar">
            <div class="v3pol-sidebar-title">Entities</div>
            <div id="v3pol-entity-list"></div>
            <button class="v3pol-btn v3pol-btn--ghost v3pol-add-btn" onclick="__v3polAddOverride()">+ Add Override</button>
          </aside>
          <main class="v3pol-main" id="v3pol-detail">
            <div class="v3pol-placeholder">Select an entity to configure</div>
          </main>
        </div>
      </div>

      <div id="v3pol-apps-panel" class="v3pol-panel${_mainTab==='apps'?'':' v3pol-panel--hidden'}">
      </div>

      <div id="v3pol-toast" class="v3pol-toast"></div>

      <div id="v3pol-add-modal" class="v3pol-modal" style="display:none">
        <div class="v3pol-modal-box">
          <div class="v3pol-modal-title">Add Entity Override</div>
          <label class="v3pol-modal-label">Entity ID (e.g. agent123 or profile456)</label>
          <input id="v3pol-new-entity-id" class="v3pol-input" type="text" placeholder="entity_id">
          <div class="v3pol-modal-actions">
            <button class="v3pol-btn v3pol-btn--primary" onclick="__v3polConfirmAdd()">Add</button>
            <button class="v3pol-btn v3pol-btn--ghost" onclick="__v3polCancelAdd()">Cancel</button>
          </div>
        </div>
      </div>`;

    if (_mainTab === 'policy') {
      _renderEntityList();
      _renderDetail(_activeTab);
    } else {
      _renderAppsContent();
    }
  }

  // ── CSS ───────────────────────────────────────────────────────────────────
  function _injectCSS() {
    if (document.getElementById('v3pol-css')) return;
    const s = document.createElement('style');
    s.id = 'v3pol-css';
    s.textContent = `
#v3pol-wrap { padding: 0; height: 100%; display: flex; flex-direction: column; font-family: inherit; }

/* Main tabs */
.v3pol-tabs { display: flex; border-bottom: 1px solid #30363d; flex-shrink: 0; }
.v3pol-tab {
  padding: 10px 20px; font-size: 13px; cursor: pointer;
  border: none; background: transparent; color: #8b949e;
  border-bottom: 2px solid transparent; transition: all .15s;
}
.v3pol-tab:hover { color: #e6edf3; }
.v3pol-tab--active { color: #58a6ff; border-bottom-color: #58a6ff; }

/* Panel visibility */
.v3pol-panel { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.v3pol-panel--hidden { display: none; }

/* Policy tab layout */
.v3pol-layout { display: flex; flex: 1; min-height: 0; }
.v3pol-sidebar {
  width: 220px; min-width: 160px; flex-shrink: 0;
  background: #161b22; border-right: 1px solid #30363d;
  display: flex; flex-direction: column; overflow-y: auto; padding: 12px 0;
}
.v3pol-sidebar-title { font-size: 11px; color: #8b949e; text-transform: uppercase; letter-spacing: .06em; padding: 0 14px 8px; }
.v3pol-entity { padding: 9px 14px; cursor: pointer; border-left: 3px solid transparent; transition: background .15s; display: flex; flex-direction: column; gap: 2px; }
.v3pol-entity:hover { background: #1f2937; }
.v3pol-entity--active { background: #1f2937; border-left-color: #58a6ff; }
.v3pol-entity-name { font-size: 13px; color: #e6edf3; }
.v3pol-entity-mode { font-size: 11px; color: #8b949e; }
.v3pol-add-btn { margin: 10px; }

/* Per-module policy rows */
.v3pol-group-title { font-size: 10px; color: #6e7681; text-transform: uppercase; letter-spacing: .06em; padding: 12px 14px 4px; }
.v3pol-group-hint { text-transform: none; letter-spacing: 0; color: #58a6ff; }
.v3pol-mod-row { display: flex; align-items: center; gap: 6px; padding: 4px 8px 4px 14px; border-left: 3px solid transparent; transition: background .15s; }
.v3pol-mod-row:hover { background: #1a2230; }
.v3pol-mod-row.v3pol-entity--active { background: #1f2937; border-left-color: #58a6ff; }
.v3pol-mod-click { display: flex; align-items: center; gap: 7px; flex: 1; min-width: 0; cursor: pointer; }
.v3pol-mod-icon { font-size: 14px; flex-shrink: 0; }
.v3pol-mod-name { font-size: 13px; color: #e6edf3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.v3pol-mod-select { background: #0d1117; border: 1px solid #30363d; border-radius: 4px; color: #8b949e; font-size: 10px; padding: 2px 3px; max-width: 110px; cursor: pointer; flex-shrink: 0; }
.v3pol-mod-select:hover { border-color: #58a6ff; color: #e6edf3; }

/* Executor opt-in checkbox */
.v3pol-check { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; color: #c9d1d9; cursor: pointer; }
.v3pol-check input { margin-top: 3px; flex-shrink: 0; }
.v3pol-main { flex: 1; overflow-y: auto; padding: 20px 24px; background: #0d1117; }
.v3pol-placeholder { color: #8b949e; margin-top: 40px; text-align: center; }
.v3pol-detail-heading { font-size: 16px; color: #e6edf3; margin: 0 0 20px; border-bottom: 1px solid #21262d; padding-bottom: 12px; }
.v3pol-detail-heading code { background: #21262d; padding: 2px 6px; border-radius: 4px; }
.v3pol-section { margin-bottom: 24px; }
.v3pol-section-title { font-size: 12px; color: #8b949e; text-transform: uppercase; letter-spacing: .05em; margin-bottom: 10px; }
.v3pol-modes { display: flex; flex-direction: column; gap: 6px; }
.v3pol-radio { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border-radius: 6px; border: 1px solid #21262d; cursor: pointer; transition: border-color .15s, background .15s; }
.v3pol-radio:hover { border-color: #30363d; background: #161b22; }
.v3pol-radio--active { border-color: #58a6ff; background: #0c1f3a; }
.v3pol-radio input[type=radio] { display: none; }
.v3pol-radio-label { font-size: 13px; color: #e6edf3; font-weight: 500; }
.v3pol-radio-desc { font-size: 11px; color: #8b949e; }
.v3pol-caps-grid { display: grid; gap: 10px; }
.v3pol-cap-row { display: grid; grid-template-columns: 1fr 160px; gap: 12px; align-items: center; }
.v3pol-cap-label { font-size: 13px; color: #c9d1d9; }
.v3pol-cap-input-wrap { display: flex; align-items: center; gap: 6px; }
.v3pol-cap-input { width: 90px; }
.v3pol-cap-unit { font-size: 11px; color: #8b949e; }
.v3pol-rt-row { display: flex; flex-direction: column; gap: 6px; }
.v3pol-input-hint { font-size: 11px; color: #8b949e; }
.v3pol-preview { background: #161b22; border: 1px solid #21262d; border-radius: 6px; padding: 12px; margin-top: 4px; }
.v3pol-preview-title { font-size: 11px; color: #8b949e; margin-bottom: 6px; text-transform: uppercase; }
.v3pol-preview pre { margin: 0; font-size: 11px; color: #7ee787; white-space: pre-wrap; }

/* Common inputs & buttons */
.v3pol-input { background: #161b22; border: 1px solid #30363d; border-radius: 5px; color: #e6edf3; padding: 6px 10px; font-size: 13px; outline: none; transition: border-color .15s; }
.v3pol-input:focus { border-color: #58a6ff; }
.v3pol-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 20px; }
.v3pol-btn { padding: 7px 16px; border-radius: 5px; font-size: 13px; cursor: pointer; border: 1px solid transparent; transition: opacity .15s; font-family: inherit; }
.v3pol-btn:hover { opacity: .85; }
.v3pol-btn--primary { background: #238636; color: #fff; border-color: #2ea043; }
.v3pol-btn--danger  { background: #b91c1c; color: #fff; border-color: #dc2626; }
.v3pol-btn--ghost   { background: transparent; color: #8b949e; border-color: #30363d; }
.v3pol-btn--sm      { padding: 4px 10px; font-size: 11px; }

/* Apps tab */
#v3pol-apps-panel { padding: 16px 20px; overflow-y: auto; background: #0d1117; }
.v3pol-apps-empty { text-align: center; padding: 40px 20px; color: #8b949e; font-size: 14px; }
.v3pol-apps-list { display: flex; flex-direction: column; gap: 10px; }
.v3pol-app-card { background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.v3pol-app-header { display: flex; align-items: center; gap: 10px; }
.v3pol-app-icon { font-size: 22px; flex-shrink: 0; }
.v3pol-app-info { flex: 1; min-width: 0; }
.v3pol-app-name { font-size: 14px; color: #e6edf3; font-weight: 600; }
.v3pol-app-meta { font-size: 11px; color: #8b949e; margin-top: 2px; }
.v3pol-builtin-badge { background: #21262d; color: #8b949e; font-size: 10px; border-radius: 4px; padding: 1px 5px; font-weight: 400; vertical-align: middle; }
.v3pol-app-txid-row { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.v3pol-txid-label { color: #8b949e; flex-shrink: 0; }
.v3pol-txid-val { color: #7ee787; background: #0c1f0c; padding: 1px 6px; border-radius: 3px; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 240px; }
.v3pol-woc-link { color: #58a6ff; font-size: 11px; text-decoration: none; flex-shrink: 0; }
.v3pol-woc-link:hover { text-decoration: underline; }
.v3pol-app-override { display: flex; flex-direction: column; gap: 5px; border-top: 1px solid #21262d; padding-top: 8px; }
.v3pol-txid-input { width: 100%; box-sizing: border-box; font-family: monospace; font-size: 12px; }
.v3pol-app-override-actions { display: flex; gap: 6px; }

/* Loader */
.v3pol-loader-wrap { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 60px 20px; gap: 12px; color: #8b949e; }
.v3pol-spinner { width: 28px; height: 28px; border: 3px solid #30363d; border-top-color: #58a6ff; border-radius: 50%; animation: v3polSpin .7s linear infinite; }
.v3pol-loader-text { font-size: 13px; }
@keyframes v3polSpin { to { transform: rotate(360deg); } }

/* Toast */
.v3pol-toast { position: fixed; bottom: 24px; right: 24px; padding: 8px 16px; background: #238636; color: #fff; border-radius: 5px; font-size: 13px; opacity: 0; transition: opacity .3s; pointer-events: none; z-index: 9999; }

/* Modal */
.v3pol-modal { position: fixed; inset: 0; background: rgba(0,0,0,.6); display: flex; align-items: center; justify-content: center; z-index: 1000; }
.v3pol-modal-box { background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 24px; min-width: 320px; display: flex; flex-direction: column; gap: 12px; }
.v3pol-modal-title { font-size: 15px; color: #e6edf3; font-weight: 600; }
.v3pol-modal-label { font-size: 12px; color: #8b949e; }
.v3pol-modal-actions { display: flex; gap: 8px; margin-top: 4px; }

@media (max-width: 600px) {
  .v3pol-layout { flex-direction: column; }
  .v3pol-sidebar { width: 100%; max-height: 180px; border-right: none; border-bottom: 1px solid #30363d; }
  .v3pol-cap-row { grid-template-columns: 1fr 130px; }
  .v3pol-app-card { padding: 10px 12px; }
}`;
    document.head.appendChild(s);
  }

  // ── Global action handlers ────────────────────────────────────────────────

  // Main tab switch
  window.__v3polMainTab = async function(tab) {
    _mainTab = tab;
    _render();
    if (tab === 'apps') _loadApps();
  };

  // Policy tab
  window.__v3polTab = function(entityId) {
    _activeTab = entityId;
    _renderEntityList();
    _renderDetail(entityId);
  };

  window.__v3polModeChange = async function(entityId, mode) {
    const inh = mode === '__inherit__';
    await _savePolicy(entityId, inh ? { mode: null } : { mode });
  };

  window.__v3polSaveCaps = async function(entityId) {
    const caps = {};
    ['maxSatsPerTx','dailySpendCap','maxFeeSats','cooldownSec','maxQueuedDrafts','requireCosignAboveSats','microPayMaxCents','microPayDailyCents'].forEach(k => {
      const el = $('v3pol_cap_' + k);
      if (el) caps[k] = parseInt(el.value, 10) || 0;
    });
    const rtEl = $('v3pol_rt');
    if (rtEl) caps.allowedRecordTypes = rtEl.value.trim();
    const execEl = $('v3pol_allow_exec');
    if (execEl) caps.allowExecutors = execEl.checked;
    const mpEl = $('v3pol_micropay');
    if (mpEl) caps.microPayEnabled = mpEl.checked;
    // Fixed 3-of-3 ABI (outbox-cosign-gate.js) — only accept a complete set of
    // 3 non-empty addresses; anything else means the gate stays unconfigured
    // (checkAndRedirect's own error is clearer than saving a partial array).
    const cosignAddrs = [0,1,2].map(i => ($('v3pol_cosign_addr_' + i)?.value || '').trim()).filter(Boolean);
    caps.cosignAddresses = cosignAddrs.length === 3 ? cosignAddrs : null;
    const current = _policyFor(entityId);
    await _savePolicy(entityId, { mode: current.mode, caps: { ...(current.caps||{}), ...caps } });
  };

  // Quick per-module mode change from the sidebar dropdown.
  window.__v3polQuickMode = async function(moduleId, value) {
    if (value === '__inherit__') {
      // Drop the override entirely → module follows global default.
      if (_policy?.per_entity?.[moduleId]) {
        delete _policy.per_entity[moduleId];
        const settings = await bc()?.settings?.get(_pfId);
        const op = settings?.outbox_policy || {};
        op.per_entity = _policy.per_entity;
        await bc()?.settings?.set(_pfId, { outbox_policy: op });
        await _loadPolicy();
      }
      _renderEntityList();
      if (_activeTab === moduleId) _renderDetail(moduleId);
      _toast(`${moduleId}: inherit global`);
      return;
    }
    await _savePolicy(moduleId, { mode: value });
  };

  window.__v3polRemoveOverride = async function(entityId) {
    if (!_policy?.per_entity) return;
    delete _policy.per_entity[entityId];
    const settings = await bc()?.settings?.get(_pfId);
    const op = settings?.outbox_policy || {};
    op.per_entity = _policy.per_entity;
    await bc()?.settings?.set(_pfId, { outbox_policy: op });
    await _loadPolicy();
    _entities = _entities.filter(e => e.id !== entityId);
    _activeTab = 'global';
    _renderEntityList();
    _renderDetail('global');
    _toast('Override removed');
  };

  window.__v3polSyncChain = async function() {
    if (!bc()?.settings) { _toast('Not available', false); return; }
    await bc().settings.syncToChain(_pfId);
    _toast('Queued in Outbox — approve to broadcast');
  };

  window.__v3polAddOverride = function() {
    const modal = $('v3pol-add-modal');
    if (modal) modal.style.display = 'flex';
  };
  window.__v3polCancelAdd = function() {
    const modal = $('v3pol-add-modal');
    if (modal) modal.style.display = 'none';
  };
  window.__v3polConfirmAdd = function() {
    const input = $('v3pol-new-entity-id');
    const id = (input?.value || '').trim();
    if (!id) return;
    if (!_entities.find(e => e.id === id)) _entities.push({ id, label: id });
    if (!_policy.per_entity) _policy.per_entity = {};
    if (!_policy.per_entity[id]) _policy.per_entity[id] = {};
    const modal = $('v3pol-add-modal');
    if (modal) modal.style.display = 'none';
    if (input) input.value = '';
    _activeTab = id;
    _renderEntityList();
    _renderDetail(id);
  };

  // Apps tab
  window.__v3polRefreshApps = function() { _loadApps(); };

  window.__v3polUninstallApp = async function(appId) {
    if (!(await _confirmAsync(`Remove app "${appId}" from installed list?`))) return;
    if (window.__v3?.uninstallApp) {
      window.__v3.uninstallApp(appId);
    } else {
      await bc()?.settings?.uninstallApp(appId, _pfId);
    }
    await _loadApps();
    _toast(`Removed ${appId}`);
  };

  window.__v3polApplyTxid = async function(appId) {
    const input = $('v3pol-txin-' + appId);
    const newTxid = (input?.value || '').trim();
    if (!newTxid || newTxid.length < 60) { _toast('Invalid TXID', false); return; }

    // Clear old cache
    const app = _installedApps.find(a => (a.id || a.appId) === appId);
    if (app?.txid) localStorage.removeItem('bc_v3_code_' + app.txid);

    // Update setting
    const settings = await bc()?.settings?.get(_pfId);
    const apps = settings?.installed_apps || [];
    const idx = apps.findIndex(a => (a.id || a.appId) === appId);
    if (idx >= 0) apps[idx] = { ...apps[idx], txid: newTxid, updatedAt: Date.now() };
    await bc()?.settings?.set(_pfId, { installed_apps: apps });
    if (input) input.value = '';
    await _loadApps();
    _toast(`Updated ${appId} → ${newTxid.slice(0,12)}…`);
  };

  window.__v3polClearCache = function(appId, txid) {
    if (txid) { localStorage.removeItem('bc_v3_code_' + txid); }
    _toast(`Cache cleared for ${appId} — will re-fetch on next open`);
  };

  // ── Module entry ──────────────────────────────────────────────────────────
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules.policy = {
    meta: {
      title: 'Policy', icon: '🛡', version: '1.2.0',
      soul: "# Policy Soul — v3-policy.js\n\n**Module:** `deploy/modules/v3-policy.js`\n**Version:** 1.2.0\n\n## Concept\n\nTwo modes: **Policy** (outbox auto-processing) and **Apps** (managing installed apps).\n\n## Outbox Policy modes\n\n| mode | Behavior |\n|------|----------|\n| `disabled` | auto-processing off |\n| `manual` | the user approves manually (default) |\n| `ask_every_time` | a dialog before every broadcast |\n| `auto_message_only` | auto only for BT messages (not executors) |\n| `auto_publish_no_spend` | auto for zero-sat OP_RETURN, excluding contract/spend executors |\n| `auto_under_limit` | auto if sats ≤ maxSatsPerTx (executors only if allowExecutors) |\n\n## Per-module auto-execution (v1.2.0)\n\nThe sidebar's **Modules** section lists the canonical modules from `bc.settings.moduleRegistry()`.\nAn inline dropdown sets the mode per module; clicking a row opens a detail panel (caps).\nEach module → `outbox_policy.per_entity[<moduleId>]`. autoprocess resolves the entityId via\n`bc.settings.canonModuleId(item.source)` (normalizes `v3-mindmap`/`mindmap`/`paidcontent` → `mindmap`).\nResolution: `agentId || appId || canonModuleId(source)`.\n\n## Spend Caps\n\n- maxSatsPerTx, dailySpendCap, maxFeeSats\n- allowedRecordTypes (CSV; blank = all types)\n- cooldownSec, maxQueuedDrafts\n- **allowExecutors** (bool) — opt-in for contract/spend executor drafts (sCrypt, CLTV, bookstore, host-stop). Off by default: such drafts always wait for manual approval.\n\n## Per-entity overrides\n\nEvery agent/profile/app/module can have its own policy.\n`bc.settings.setPolicy(entityId, patch)` → `outbox_policy.per_entity[entityId]`.\n\n## Apps tab\n\nShows `bc.settings.getInstalledApps()` with the ability to:\n- View the TXID on WoC\n- Replace the TXID → load a different version (clears bc_v3_code_<txid>)\n- Remove the app (calls `__v3.uninstallApp()` → sidebar + chain sync)\n\n## localStorage\n\n`bc_v3_settings_<pfId>.outbox_policy` → `{global:{mode,caps}, per_entity:{}}`\n`bc_v3_settings_<pfId>.installed_apps` → `[{id,txid,name,icon,installedAt}]`\n\n## Chain sync\n\n`bc.settings.syncToChain()` → EK|pfId|v3_settings|<AES-GCM> → Outbox\n"
    },
    async mount(container) {
      container.id = 'v3pol-wrap';
      _injectCSS();
      _pfId    = bc()?.settings?.getActivePfId?.() || 'default';
      _mainTab = 'policy';
      try { _modules = bc()?.settings?.moduleRegistry?.() || []; } catch { _modules = []; }
      await _loadPolicy();
      _render();

      // Listen for external settings changes (clean up on unmount)
      _settingsUpdatedHandler = async () => {
        await _loadPolicy();
        if (_mainTab === 'policy') { _renderEntityList(); _renderDetail(_activeTab); }
        else { await _loadApps(); }
      };
      window.addEventListener('bc:settings:updated', _settingsUpdatedHandler);
    },
    unmount() {
      if (_settingsUpdatedHandler) {
        window.removeEventListener('bc:settings:updated', _settingsUpdatedHandler);
        _settingsUpdatedHandler = null;
      }
    },
  };

  // MCP opt-in (infra/mcp/ui-capabilities.mjs, round-6): this module
  // configures wallet spend / auto-execution policy (per-module modes, caps,
  // cosigners) — the OPPOSITE end of the trust boundary every other opt-in
  // protects, so it deliberately exposes NOTHING that changes or saves policy
  // (no fields; no quickMode / modeChange / saveCaps: auto_* modes make the
  // outbox broadcast without per-draft human approval). The single safe
  // action is syncToChain(): it only queues whatever the HUMAN already
  // configured to an Outbox draft for review (bc.settings.syncToChain —
  // verified by body). DELIBERATELY EXCLUDED: quickMode / modeChange /
  // saveCaps / removeOverride / confirmAdd / uninstallApp / applyTxid /
  // clearCache — local settings mutation or app removal (plan §10.8).
  window.BitClawV2Modules['policy'].mcpActions = {
    syncToChain: '__v3polSyncChain',
  };
})();
