(function () {
  'use strict';
  // ── solutions.js — ready-made solutions first ─────────────────────────────
  //
  // docs/plans/solutions-first-ui-plan-2026-12-10.md §2. People come here with
  // an outcome in mind ("sell something safely", "run a shared fund"), not a
  // contract or a canvas. This page lists those outcomes, says up front who
  // holds the money and who decides, and hands off to Flows to set one up.
  //
  //   /solutions          — what is ready (every money step proven on mainnet)
  //   /solutions/early    — Lab → Early access: the rest, with what is missing
  //   /solutions/<id>     — one solution: steps, roles, trust, proof, Start
  //
  // Nothing here decides what is ready. solutions-catalog.js computes it from
  // the readiness ledger and f2-proven.json, and local-test/flows-solutions-
  // catalog-test.mjs pins the result — this file only draws it.
  let _ctx = null, _root = null, _env = null, _envLoad = null, _params = [];

  const SC = () => window.BitClawSolutions || null;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function _css() {
    if (document.getElementById('v3-sol-css')) return;
    const st = document.createElement('style');
    st.id = 'v3-sol-css';
    st.textContent = `
      .sol-wrap{max-width:1000px;margin:0 auto;padding:18px 16px 40px}
      .sol-h1{font-size:22px;font-weight:800;margin:0 0 4px}
      .sol-sub{font-size:13px;color:var(--c-text2,#8b949e);line-height:1.6;margin:0 0 16px;max-width:680px}
      .sol-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:12px}
      .sol-card{display:flex;flex-direction:column;gap:8px;text-align:left;background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);border-radius:10px;padding:14px;cursor:pointer;color:inherit;font:inherit}
      .sol-card:hover{border-color:var(--c-accent,#f7931a)}
      .sol-card .ic{font-size:24px;line-height:1}
      .sol-card .nm{font-size:15px;font-weight:700}
      .sol-card .ol{font-size:12px;color:var(--c-text2,#8b949e);line-height:1.55;flex:1}
      .sol-card .rl{font-size:11px;color:var(--c-text3,#7d8590)}
      .sol-chip{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;border-radius:999px;padding:2px 9px;border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);width:max-content}
      .sol-chip.contract{border-color:#3fb95066;color:#3fb950}
      .sol-chip.wallet{border-color:#58a6ff66;color:#58a6ff}
      .sol-chip.early{border-color:#d2992266;color:#d29922}
      .sol-more{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:14px;background:transparent;border:1px dashed var(--c-border2,#30363d);border-radius:10px;padding:12px 14px;color:var(--c-text2,#8b949e);font:inherit;font-size:13px;cursor:pointer;width:100%;text-align:left}
      .sol-more:hover{border-color:var(--c-accent,#f7931a);color:var(--c-text,#e6edf3)}
      .sol-back{background:none;border:none;color:var(--c-text2,#8b949e);font:inherit;font-size:12px;cursor:pointer;padding:0;margin-bottom:12px}
      .sol-back:hover{color:var(--c-text,#e6edf3)}
      .sol-hero{display:flex;gap:14px;align-items:flex-start;margin-bottom:16px}
      .sol-hero .ic{font-size:40px;line-height:1}
      .sol-sec{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:14px;margin-bottom:12px}
      .sol-sec h3{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--c-text2,#8b949e);margin:0 0 8px;font-weight:700}
      .sol-sec p{margin:0 0 6px;font-size:13px;line-height:1.6}
      .sol-steps{margin:0;padding:0;list-style:none;counter-reset:s}
      .sol-steps li{display:flex;gap:8px;font-size:13px;line-height:1.5;padding:4px 0}
      .sol-steps li .n{color:var(--c-text3,#7d8590);min-width:20px;font-variant-numeric:tabular-nums}
      .sol-roles{display:flex;flex-wrap:wrap;gap:6px}
      .sol-role{font-size:12px;background:var(--c-bg3,#21262d);border-radius:6px;padding:3px 9px}
      .sol-actions{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}
      .sol-btn{background:var(--c-bg3,#21262d);border:1px solid var(--c-border2,#30363d);color:var(--c-text,#e6edf3);font-weight:600;border-radius:8px;padding:9px 16px;font-size:13px;cursor:pointer;font-family:inherit}
      .sol-btn.pri{background:var(--c-accent,#f7931a);border:none;color:#000;font-weight:700}
      .sol-proof a{color:var(--c-blue,#58a6ff);text-decoration:none;font-family:'JetBrains Mono',monospace;font-size:11px}
      .sol-miss{margin:0;padding-left:18px;font-size:12px;line-height:1.7;color:var(--c-text2,#8b949e)}
      .sol-note{font-size:12px;color:var(--c-text2,#8b949e);line-height:1.6}
      .sol-empty{text-align:center;color:var(--c-text2,#8b949e);padding:48px 16px;font-size:13px;line-height:1.7}
      @media(max-width:599px){ .sol-hero .ic{font-size:32px} .sol-h1{font-size:19px} }
    `;
    document.head.appendChild(st);
  }

  // Same base the shell uses for its own lazy loads, so a preview deploy reads
  // its own ledger rather than production's.
  function _base() {
    try {
      const s = document.querySelectorAll('script[src*="/modules/shell"]');
      if (s.length) return s[s.length - 1].src.replace(/shell\.js.*$/, '');
    } catch {}
    return '/modules/';
  }

  async function _fetchJson(path) {
    const r = await fetch(_base() + path);
    if (!r.ok) throw new Error(path + ' — HTTP ' + r.status);
    return r.json();
  }

  // The templates come from mindmap-templates.js (the shell loads it before
  // this module) plus solutions-templates.js (wave 2, pushed into the same
  // list — loaded here, so every caller of this module gets them); the two
  // ledgers are plain JSON next to the modules.
  function _loadEnv() {
    if (_env) return Promise.resolve(_env);
    if (_envLoad) return _envLoad;
    _envLoad = (async () => {
      if (!SC()) throw new Error('solutions-catalog.js is not loaded');
      const templates = window.BitClawMindmapTemplates;
      if (!Array.isArray(templates)) throw new Error('the flow templates are not loaded');
      if (!window.BitClawSolutionsTemplates && window.__v3?.loadModule) await window.__v3.loadModule('solutions-templates').catch(() => {});
      const [readiness, f2proven] = await Promise.all([
        _fetchJson('scrypt-adapters2/_readiness.json'),
        _fetchJson('f2-proven.json'),
      ]);
      _env = { templates, readiness, f2proven };
      return _env;
    })().catch((e) => { _envLoad = null; throw e; });
    return _envLoad;
  }

  function _list() { return SC().list(_env); }
  function _find(id) { return _list().find(s => s.id === id) || null; }

  // One chip per card: what kind of trust this is, in a phrase.
  function _chip(sol) {
    if (sol.status !== 'ready') return '<span class="sol-chip early">Early access</span>';
    if (/^No money/i.test(sol.trust.money)) return '<span class="sol-chip">No money moves</span>';
    if ((sol.proofs || []).length) return '<span class="sol-chip contract">🔒 Money held by a contract</span>';
    return '<span class="sol-chip wallet">You approve each payment</span>';
  }

  function _card(sol) {
    return `<button class="sol-card" data-sol="${esc(sol.id)}">
      <span class="ic">${esc(sol.icon)}</span>
      <span class="nm">${esc(sol.title)}</span>
      <span class="ol">${esc(sol.oneLiner)}</span>
      <span class="rl">${esc(sol.roles.join(' · '))}</span>
      ${_chip(sol)}
    </button>`;
  }

  function _renderList(early) {
    const all = _list();
    const shown = all.filter(s => (s.status === 'ready') !== !!early);
    const other = all.length - shown.length;
    const head = early
      ? `<button class="sol-back" data-go="">← Solutions</button>
         <h1 class="sol-h1">🧪 Early access</h1>
         <p class="sol-sub">These work in part, or are being built. Each one says what is still missing — usually a step that has not yet been proven with real money on the blockchain. Try them with small amounts.</p>`
      : `<h1 class="sol-h1">Solutions</h1>
         <p class="sol-sub">Pick what you want to get done. Each one sets up a flow for you, and says up front who holds the money and who decides. Every payment step in these has already run with real money on the blockchain.</p>`;
    const more = early
      ? `<button class="sol-more" data-lab="contracts"><span>⛓ Looking for the building blocks? Every contract is in Lab → Smart Contracts.</span><span>→</span></button>`
      : (other ? `<button class="sol-more" data-go="early"><span>🧪 Early access — ${other} more, not yet proven with real money</span><span>→</span></button>` : '');
    return `<div class="sol-wrap">${head}
      ${shown.length ? `<div class="sol-grid">${shown.map(_card).join('')}</div>` : '<div class="sol-empty">Nothing here yet.</div>'}
      ${more}
      ${early ? '' : `<p class="sol-note" style="margin-top:14px">Already started one? It is in <a href="#" data-page="wf-mine" style="color:var(--c-blue,#58a6ff)">My Flows</a>.</p>`}
    </div>`;
  }

  const STEP_ICON = { wait: '⏳', payment: '💸', payment_split: '💸', approval: '✅', decision: '⚖️', notify: '🔔', form_input: '📝', branch: '🔀', tk: '📋', contract_call: '⛓', contract_deploy: '⛓', tx: '📄' };

  function _steps(tplId) {
    const tpl = (_env.templates || []).find(t => t.id === tplId);
    if (!tpl) return '';
    const items = (tpl.nodes || []).map((n, i) => {
      let s = n.actionSpec;
      if (typeof s === 'string') { try { s = JSON.parse(s); } catch { s = null; } }
      const ic = STEP_ICON[s && s.kind] || '•';
      return `<li><span class="n">${i + 1}.</span><span>${ic} ${esc(n.title || '')}</span></li>`;
    });
    return `<ol class="sol-steps">${items.join('')}</ol>`;
  }

  // The registry's reasons are written for the gate; a person reads these.
  // The exact reason stays in the tooltip for whoever needs it.
  // The sentences live in the registry (missingPlain), shared with the copilot.
  function _missing(sol) {
    return SC().missingPlain(sol).map(m => `<li title="${esc(m.details.join('\n'))}">${esc(m.text)}</li>`).join('');
  }

  // An execKey names a contract and a method; Lab opens a contract card by
  // name and an F2 template by its key.
  function _labTarget(key) {
    const k = String(key || '');
    if (k.indexOf('f2-') === 0) return ['contracts', ['templates', k.slice(3).split('.')[0]]];
    return ['contracts', [k.split('.')[0]]];
  }

  function _renderDetail(sol) {
    if (!sol) {
      return `<div class="sol-wrap"><button class="sol-back" data-go="">← Solutions</button>
        <div class="sol-empty">There is no solution at this address.</div></div>`;
    }
    const ready = sol.status === 'ready';
    const tpls = sol.templates.map(id => (_env.templates || []).find(t => t.id === id)).filter(Boolean);
    const startBtns = tpls.map((t, i) => `<button class="sol-btn${i === 0 && ready ? ' pri' : ''}" data-start="${esc(t.id)}">${
      ready ? (tpls.length > 1 ? 'Start — ' + esc(t.title) : 'Start') : 'Try it anyway' + (tpls.length > 1 ? ' — ' + esc(t.title) : '')}</button>`).join('');
    const labBtns = (sol.proofs || []).filter(p => !p.ok).map(p => {
      const [page, params] = _labTarget(p.key);
      return `<button class="sol-btn" data-lab="${esc(page)}" data-params="${esc(JSON.stringify(params))}" title="${esc(p.key)}">Open the contract in Lab</button>`;
    });
    const proven = (sol.proofs || []).filter(p => p.ok && p.txid);
    return `<div class="sol-wrap">
      <button class="sol-back" data-go="${ready ? '' : 'early'}">← ${ready ? 'Solutions' : 'Early access'}</button>
      <div class="sol-hero"><span class="ic">${esc(sol.icon)}</span><div>
        <h1 class="sol-h1">${esc(sol.title)}</h1>
        <p class="sol-sub" style="margin-bottom:8px">${esc(sol.oneLiner)}</p>
        ${_chip(sol)}
      </div></div>
      ${tpls.length ? `<div class="sol-sec"><h3>How it goes</h3>${_steps(tpls[0].id)}
        <p class="sol-note" style="margin-top:8px">You set the names, amounts and deadlines on one short form, and can rehearse the whole thing before any money moves.</p></div>` : ''}
      <div class="sol-sec"><h3>Who takes part</h3><div class="sol-roles">${sol.roles.map(r => `<span class="sol-role">${esc(r)}</span>`).join('')}</div>
        ${[sol.starts, sol.walletNote].filter(Boolean).map((x, i) => `<p class="sol-note" style="margin-top:${i ? 4 : 8}px">${esc(x)}</p>`).join('')}</div>
      <div class="sol-sec"><h3>Who holds the money</h3><p>${esc(sol.trust.money)}</p></div>
      <div class="sol-sec"><h3>Who decides</h3><p>${esc(sol.trust.decides)}</p></div>
      ${sol.trust.runner ? `<div class="sol-sec"><h3>What 1BitClaw’s service does</h3><p>${esc(sol.trust.runner)}</p></div>` : ''}
      ${sol.fallback ? `<div class="sol-sec sol-fallback"><h3>If the service stops</h3><p>${esc(sol.fallback.text)}</p>
        <p class="sol-note" style="margin-top:6px">${sol.fallback.ok && sol.fallback.txid
          ? `This way out has run with real money: <a href="https://whatsonchain.com/tx/${esc(sol.fallback.txid)}" target="_blank" rel="noopener" title="${esc(sol.fallback.spend)}">${esc(sol.fallback.txid.slice(0, 16))}…</a>`
          : 'This way out has not yet been tested with real money.'}</p></div>` : ''}
      ${proven.length ? `<div class="sol-sec sol-proof"><h3>Proven with real money</h3>
        <p class="sol-note">The contract steps this solution uses have already run on the blockchain:</p>
        ${proven.map(p => `<div><a href="https://whatsonchain.com/tx/${esc(p.txid)}" target="_blank" rel="noopener" title="${esc(p.key)}">${esc(p.txid.slice(0, 16))}…</a></div>`).join('')}</div>` : ''}
      ${ready ? '' : `<div class="sol-sec"><h3>Not ready yet</h3>
        <ul class="sol-miss">${_missing(sol)}</ul>
        ${sol.path ? `<p class="sol-note" style="margin-top:8px">Next: ${esc(sol.path)}</p>` : ''}</div>`}
      <div class="sol-actions">${startBtns}${labBtns.join('')}</div>
    </div>`;
  }

  /* Funnel (plan §6.3, owner decision Р6): counted in this browser only, never
     sent. Which page was seen and which solution was started — an id from the
     registry, nothing typed by the person. The rest of the funnel (form filled,
     rehearsal, first transaction) is in Flows' own local log, bc_v3_flows_funnel_v1. */
  const FX_KEY = 'bc_v3_solutions_funnel_v1', FX_MAX = 100;
  function _fx(e, id) {
    try {
      const rows = JSON.parse(localStorage.getItem(FX_KEY) || '[]');
      rows.push({ e, t: Date.now(), id: /^[a-z][a-z0-9-]{0,40}$/.test(String(id || '')) ? id : null });
      localStorage.setItem(FX_KEY, JSON.stringify(rows.slice(-FX_MAX)));
    } catch {}
  }

  function _render() {
    if (!_root) return;
    const [p0] = _params;
    let html;
    if (!p0) html = _renderList(false);
    else if (p0 === 'early') html = _renderList(true);
    else html = _renderDetail(_find(p0));
    _fx(!p0 ? 'list_opened' : p0 === 'early' ? 'early_opened' : 'solution_opened', p0 && p0 !== 'early' ? p0 : null);
    _root.innerHTML = html;
    _root.scrollTop = 0;
  }

  // A step inside Solutions is a page to the person, so Back must return to it:
  // ctx.navigate pushes a history entry and moves the sidebar highlight (Lab →
  // Early access); setParams only replaced the address, and Back left Solutions
  // altogether (live Playwright check, 2026-12-11). The module remounts, but
  // _env is cached, so it repaints at once.
  function _go(params) {
    const next = (params || []).filter(Boolean);
    if (_ctx?.navigate) { _ctx.navigate('solutions', next); return; }
    _params = next;
    try { _ctx?.setParams?.(_params); } catch {}
    _render();
  }

  function _start(tplId) {
    if (!tplId) return;
    const sol = _env && _list().find(s => s.templates.includes(tplId));
    _fx('solution_started', sol ? sol.id : null);
    _ctx?.navigate?.('flows', ['start', tplId]);
  }

  function _onClick(e) {
    const el = e.target.closest('[data-sol],[data-go],[data-start],[data-lab],[data-page]');
    if (!el || !_root || !_root.contains(el)) return;
    e.preventDefault();
    if (el.dataset.sol) return _go([el.dataset.sol]);
    if (el.dataset.start) return _start(el.dataset.start);
    if (el.dataset.lab) {
      let params = [];
      try { params = JSON.parse(el.dataset.params || '[]'); } catch {}
      return _ctx?.navigate?.(el.dataset.lab, params);
    }
    if (el.dataset.page) return _ctx?.navigate?.(el.dataset.page, []);
    if ('go' in el.dataset) return _go(el.dataset.go ? [el.dataset.go] : []);
  }

  function _paintLoading() {
    _root.innerHTML = `<div class="sol-wrap"><div class="sol-empty">Checking what has been proven on the blockchain…</div></div>`;
  }

  function _paintError(err) {
    _root.innerHTML = `<div class="sol-wrap"><div class="sol-empty">
      Could not load the solutions right now${err ? ' (' + esc(err.message || err) + ')' : ''}.<br><br>
      <button class="sol-btn pri" id="sol-retry">Try again</button>
      <button class="sol-btn" data-lab="flows" data-params="[]">Open Flows instead</button>
    </div></div>`;
    const b = document.getElementById('sol-retry');
    if (b) b.onclick = () => _boot();
  }

  async function _boot() {
    _paintLoading();
    try { await _loadEnv(); }
    catch (e) { if (_root) _paintError(e); return; }
    _render();
  }

  // For the chat copilot and WebMCP (infra/mcp/ui-capabilities.mjs): the same
  // functions a click runs. Starting only opens Flows with the template — it
  // queues nothing and sends nothing.
  window.__v3sol = {
    open(id) { _go(id ? [String(id)] : []); },
    list() { _go([]); },
    early() { _go(['early']); },
    // Ready solutions: for the templates window of Flows (mindmap.js) and the test of the home screen's cards.
    async ready() {
      await _loadEnv();
      return _list().filter(s => s.status === 'ready').map(s => ({ id: s.id, icon: s.icon, title: s.title, oneLiner: s.oneLiner, tpl: s.templates[0] }));
    },
    // "Used in" for a contract page (contracts.js, plan §4.3): the solutions
    // whose payment steps spend this contract — ready ones first.
    async usedIn(contract) {
      await _loadEnv();
      const k = String(contract || '').toLowerCase().replace(/[^a-z0-9]/g, '') + '.';
      return _list()
        .filter(s => (s.proofs || []).some(p => p.key.startsWith(k)) || (s.spends || []).some(x => x.startsWith(k)))
        .sort((a, b) => (a.status === 'ready' ? 0 : 1) - (b.status === 'ready' ? 0 : 1))
        .map(s => ({ id: s.id, icon: s.icon, title: s.title, status: s.status }));
    },
    start(id) {
      const sol = _find(String(id || ''));
      _start(sol ? sol.templates[0] : String(id || ''));
    },
  };

  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['solutions'] = {
    meta: { title: 'Solutions', icon: '✦', color: '#f7931a', version: '1.0.0' },
    mount(container, ctx) {
      _root = container; _ctx = ctx;
      _params = (Array.isArray(ctx?.params) ? ctx.params : []).filter(Boolean);
      _css();
      container.style.overflowY = 'auto';
      container.addEventListener('click', _onClick);
      _boot();
    },
    unmount() {
      if (_root) _root.removeEventListener('click', _onClick);
      _root = null; _ctx = null; _params = [];
    },
  };
  window.BitClawV2Modules['solutions'].mcpActions = {
    openSolution: '__v3sol.open',
    showSolutions: '__v3sol.list',
    showEarlyAccess: '__v3sol.early',
    startSolution: '__v3sol.start',
  };
})();
