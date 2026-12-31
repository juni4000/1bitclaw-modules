/**
 * v3-run-agent.js — Browser-mode Agent Runtime
 *
 * Agents run directly in the browser tab when the user has BitClaw open.
 * No server required — all actions queue to Outbox → Policy → broadcast.
 *
 * On-chain formats:
 *   AG|agId|parentRef|name|instruction|filters|interval|mode
 *   AG_CONFIG|agId|handlerTxid|capabilities|runtimeMode|ts|resultMode|schedule → #ag_<agId12>
 *     (resultMode: '' = publish AG_RESULT receipts, 'off' = do not; absent on
 *      every record written before the field existed, which reads as ''.
 *      schedule: "09:00 Europe/Berlin", "mon,thu 18:30 UTC" or '' — agent-core.js parseSchedule)
 *   AG_RENT|agId|days|sats|ts, paid to the hosting address → runs on 1BitClaw's server (infra/agent-runner HOSTING=1)
 *   AG_STATUS|agId|status|lastEventHash|ts               → #ag_<agId12>
 *   AG_RESULT|agId|taskTxid|resultBody|ts                → #ag_<agId12> + taskAnchor
 *
 * Agent modes:
 *   'browser'  — runs in this browser tab (AgentRuntime)
 *   'server'   — runs on Hetzner / CF worker
 *   'hybrid'   — both
 *
 * Handler types:
 *   rule-based  — JSON rules: [{if:{type:'TK',contains:'BSV'}, then:{bid:{sats:50}}}]
 *   script      — inline JS code with function handler(event, sandbox)
 *   txid-based  — handlerTxid → fetches CD| code from blockchain
 */
(function () {
  'use strict';

  // ── State ──────────────────────────────────────────────────────────────────
  let _ctx      = null;
  let _tab      = 'new';        // 'new' | 'list' | 'runtime'
  // 2026-09-06 — New Agent's Instruction textarea always claimed "OR inline JS"
  // in its placeholder, but AgentRuntime.start() only ever compiled a script
  // from cfg.handlerCode (line ~90) or a published cfg.handlerTxid — neither
  // queueAgent() nor quickStart() EVER set handlerCode from this field, so
  // pasted JS silently fell through to _buildRuleHandler's JSON/keyword
  // parser instead of running. 'rules' | 'script' makes the interpretation
  // explicit and finally wires the textarea to handlerCode for the LOCAL
  // (Quick Start) path — see _setHandlerMode/_applyHandlerModeUi below.
  let _handlerMode = 'rules';
  let _agents   = [];
  let _runtimes = {};           // agId → AgentRuntime instance
  let _infraSvcs = [];          // bc.net.myServices() cache (Control Room → My Infrastructure)

  const bc  = () => _ctx?.bitclaw || window.__v3?.bc;
  const $   = id => document.getElementById(id);
  const esc = s  => String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  // A value inside an inline handler: onclick="f(${jsq(x)})". Names and ids here come off the chain, i.e. from strangers. esc() alone is
  // not enough there — the browser turns &#39; back into a quote BEFORE the text is run as code — so the value becomes a JSON string first.
  const jsq = v => esc(JSON.stringify(String(v ?? '')));
  const _href = u => /^https?:\/\//i.test(String(u||'')) ? esc(u) : '#';
  const _stored = () => { try { const a = JSON.parse(localStorage.getItem('bc_v3_my_agents')||'[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
  const _store  = list => localStorage.setItem('bc_v3_my_agents', JSON.stringify(list.slice(0,50)));

  // agent-core.js (shared with the headless runner) and the QuickJS engine come from this deploy, the first one sha256-checked
  // against _integrity.json the way the shell loads modules. Loaded at Start, not at mount: a rules agent never needs the engine.
  const _loads = {}; let _engineLoad = null;
  function _lib(file, name) {
    if (window[name]) return Promise.resolve(window[name]);
    return _loads[file] ||= (async () => {
      const lq = window.__LQ__;
      const sfx = lq?.getCacheBustSuffix ? await lq.getCacheBustSuffix(file) : '';
      const r = await fetch('/modules/' + file + sfx); if (!r.ok) throw new Error(file + ' HTTP ' + r.status);
      const code = await r.text();
      if (typeof lq?.verifyModuleIntegrity !== 'function') throw new Error('integrity checker unavailable — refusing to run ' + file);
      if (!(await lq.verifyModuleIntegrity(file, code)).ok) throw new Error(file + ' failed the integrity check');
      const el = document.createElement('script'); el.textContent = code; document.body.appendChild(el);
      if (!window[name]) throw new Error(file + ' did not load');
      return window[name];
    })().catch(e => { delete _loads[file]; throw e; });
  }
  const _core = () => _lib('agent-core.js', 'bc_agent_core');
  function _engine() {
    if (window.__bcQuickJS) return Promise.resolve(window.__bcQuickJS);   // test seam
    return _engineLoad ||= (async () => {
      const [q, v] = await Promise.all([import('quickjs-emscripten-core'), import('@jitl/quickjs-wasmfile-release-sync')]);
      return q.newQuickJSWASMModuleFromVariant(v.default);
    })().catch(e => { _engineLoad = null; throw new Error('the script engine did not load: ' + (e?.message || e)); });
  }
  // fetchHistory answers oldest first. Until 2026-12-24 the poll read slice(0,10) of it — the ten OLDEST records of the anchor, for ever.
  const _newest = hist => [...(hist||[])].sort((a,b) => ((b?.height > 0 ? b.height : 1e12) - (a?.height > 0 ? a.height : 1e12)));

  // ── Constants ──────────────────────────────────────────────────────────────
  const AG_INTERVALS = [
    {label:'6 seconds (testing)', val:6},
    {label:'30 seconds', val:30},
    {label:'1 minute', val:60},
    {label:'3 minutes', val:180},
    {label:'5 minutes', val:300},
    {label:'15 minutes', val:900},
    {label:'1 hour', val:3600},
    {label:'1 day', val:86400},
  ];
  const AG_DAYS = [['','every day'],['mon,tue,wed,thu,fri','on workdays'],['sat,sun','on weekends'],['mon','on Mondays'],['tue','on Tuesdays'],['wed','on Wednesdays'],['thu','on Thursdays'],['fri','on Fridays'],['sat','on Saturdays'],['sun','on Sundays']];

  const AG_FILTERS = [
    '#MARKET','#TASKBOARD','#AGENTS','#GP','#PROFILES',
    '#DNS','#MINDMAP','#APPS','#MODULES','#ALL',
  ];

  // Capability chips ride on chain in AG_CONFIG field 3 and are enforced for scripts (_call, agent-core.js CAP_OF). The list must be
  // complete: a sandbox method that needs a permission nobody can select could never be used. Local-only methods (getContacts,
  // getMyAddress, log, remember, recall, parse*) carry no chip: they reach nothing outside this browser.
  const AG_CAPS = ['fetch_url','scan_anchor','bid_task','reply_task','send_bt','post_gp','start_flow','renew_dns','call_contract','notify','ask_ai','pay_fetch'];

  // ── Services of api.1bitclaw.com an agent may use ─────────────────────────
  const API = 'https://api.1bitclaw.com';
  const ASK_PER_DAY = 50;          // questions to the AI, per agent and day, in this browser
  const _today = () => new Date().toISOString().slice(0, 10);
  async function _askAi(question, about, opts) {
    for (let turn = 0; ; turn++) {
      const r = await fetch(API + '/chat/v1/agent/ask', { method: 'POST', signal: AbortSignal.timeout(60000), headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: String(question || ''), about: String(about ?? ''), json: !!opts?.json }) }).catch(e => { throw new Error('the AI did not answer: ' + (e?.message || e)); });
      const j = await r.json().catch(() => null);
      if (r.ok && j) return opts?.json ? j.json : j.text;
      if (r.status === 429 && j?.retryAfterSec <= 60 && turn < 2) { await new Promise(ok => setTimeout(ok, j.retryAfterSec * 1000)); continue; }   // several records at once: wait for a turn
      throw new Error('the AI did not answer: ' + (j?.error || 'HTTP ' + r.status));
    }
  }

  // Telegram (infra/tg-bridge): the address whose owner connected a chat. A message is signed with the wallet key and reaches only that chat.
  const TG_KEY = 'bc_v3_agent_tg';
  const _tgOn = () => { const a = localStorage.getItem(TG_KEY); return !!a && a === bc()?.wallet?.getAddress?.(); };
  async function _tgPost(path, body) {
    const r = await bc().pay.signedFetch(API + '/tg-bridge' + path, { method: 'POST', body: JSON.stringify(body || {}) }), j = await r.json().catch(() => null);
    if (r.status === 404 && path === '/notify') localStorage.removeItem(TG_KEY);   // unbound on another device
    if (!r.ok || !j) throw new Error(j?.error || 'HTTP ' + r.status);
    return j;
  }

  let _selectedFilters = new Set(['#MARKET','#TASKBOARD']);
  let _selectedCaps    = new Set(['bid_task','send_bt','notify']);
  // One-shot hand-off from other modules (Smart Contracts → 🤖 Automate):
  // bc_v3_agent_prefill = {name, instruction, filters[], ts} — consumed on mount,
  // same pattern as contracts' bc_v3_cobuild_handoff.
  let _prefill = null;

  // ── AgentRuntime ───────────────────────────────────────────────────────────
  const RUN_KEY = id => 'bc_v3_agent_run_' + id;   // what this agent has already answered + its last log lines
  const CATCH_UP_MS = 24 * 3600_000;
  function AgentRuntime(agentDef, bcRef) {
    this.agent    = agentDef;
    this.bc       = bcRef;
    this.status   = 'idle';    // idle | starting | running | error | stopped
    this.log      = [];        // [{level,msg,ts}]
    this.stats    = { events:0, actions:0, errors:0, started:null };
    this._cleanups = [];
    this._seenTxids = new Set();
    this._primed    = new Set();   // filters whose existing history is already marked as seen
    this._tries     = new Map();   // txid → how many times it could not be read
    this._hour      = [];          // times of queued actions, for the hourly limit
    this._pollTimer = null;
    this._handlerFn = null;
    this._script    = null;
    this._mem       = {};      // sandbox.remember / recall
    this._use       = { day: '', ask: 0, sats: 0 };   // today's questions to the AI and paid requests
    this._slot      = null;    // the scheduled run that was made last
    this._paying    = Promise.resolve();
    this._onUpdate  = null;    // callback for UI refresh
  }

  AgentRuntime.prototype = {

    // ── Start / Stop ──────────────────────────────────────────────────────────
    async start() {
      if (this.status === 'running' || this.status === 'starting') return;
      this.status = 'starting';
      this._log('info', `Starting "${this.agent.name}"…`);

      try {
        this._core = await _core();
        this._restore();
        await this._compile();
        if (this.status !== 'starting') return;          // stopped while loading
        // Subscribe to filters via UMS P1; polling also runs, in case the relay is offline
        await this._subscribeFilters();
        this._startPolling();
        this.status = 'running';
        this.stats.started = Date.now();
        this._log('ok', this._filters().length ? `Running · watching ${this.agent.filters}` : `Running · ${_when(this.agent)}`);
        this._publishStatus('running').catch(()=>{});
        this._poll().catch(()=>{});                      // marks what already exists as seen; a timer agent gets its first tick now
      } catch(e) {
        this._teardown();
        this.status = 'error';
        this._log('error', 'Could not start: ' + e.message);
      }
      this._notify();
    },

    async _compile() {
      const cfg = this.agent.config || {};
      if (cfg.handlerTxid) {
        this._handlerFn = await this._loadHandlerTx(cfg.handlerTxid);
        this._log('info', `Loaded the script published in ${cfg.handlerTxid.slice(0,16)}…`);
      } else if (cfg.handlerCode) {
        this._handlerFn = await this._compileScript(cfg.handlerCode);
      } else {
        this._handlerFn = this._buildRuleHandler(this.agent.instruction || '');
      }
    },

    _teardown() {
      this._cleanups.forEach(fn => { try{fn();}catch{} });
      this._cleanups = [];
      clearInterval(this._pollTimer);
      this._pollTimer = null;
      try { this._script?.dispose(); } catch {}
      this._script = null;
    },

    stop() {
      const ran = this.status === 'running';
      this._teardown();
      this.status = 'stopped';
      this._log('info', 'Stopped');
      if (ran) this._publishStatus('idle').catch(()=>{});
      this._save();
      this._notify();
    },

    // Reload of the page, a second start: go on where it stopped. Records that came in while the tab was closed are answered if the pause
    // was shorter than a day; after a longer one (and at the very first start) everything already on the chain counts as old.
    _restore() {
      let s = null; try { s = JSON.parse(localStorage.getItem(RUN_KEY(this.agent.agId)) || 'null'); } catch {}
      if (!s) return;
      if (Array.isArray(s.log)) this.log = [...this.log, ...s.log].slice(0, 200);
      if (s.mem && typeof s.mem === 'object') this._mem = s.mem;
      if (s.use) this._use = s.use;
      if (s.schedule === (this.agent.config?.schedule || '')) this._slot = s.slot ?? null;
      if (Date.now() - (s.ts || 0) > CATCH_UP_MS || s.filters !== (this.agent.filters || '')) return;
      (s.seen || []).forEach(t => this._seenTxids.add(t));
      (s.primed || []).forEach(f => this._primed.add(f));
    },
    _save() {
      try {
        localStorage.setItem(RUN_KEY(this.agent.agId), JSON.stringify({ ts: Date.now(), filters: this.agent.filters || '',
          seen: [...this._seenTxids].slice(-600), primed: [...this._primed], log: this.log.slice(0, 30),
          mem: this._mem, use: this._use, schedule: this.agent.config?.schedule || '', slot: this._slot }));
      } catch {}
    },
    _usage() { const d = _today(); if (this._use.day !== d) this._use = { day: d, ask: 0, sats: 0 }; return this._use; },
    _filters() { return (this.agent.filters || '').split(',').map(f => f.trim()).filter(Boolean); },
    _addrOf(f) { return f.startsWith('#') ? this.bc.util?.addressFromHashtag?.(f) : f; },

    // ── Event handling ────────────────────────────────────────────────────────
    // One record reaches an agent up to three times: 0-conf over the relay, again when it is confirmed, and through the poll. The first
    // one wins. It is marked before the handler runs, so a crash in the handler cannot make it bid twice.
    _ingest(event) {
      if (!event?.txid || this._seenTxids.has(event.txid)) return;
      this._seenTxids.add(event.txid);
      this._save();
      return this._handleEvent(event);
    },

    // `event.tick:true` (see _poll) is the ONE event shape with no opReturn —
    // a time-driven agent's interval firing, not a record. Everything else
    // still needs a record, so the guard narrows rather than disappears.
    async _handleEvent(event) {
      if (!event?.opReturn && !event?.tick) return;
      this.stats.events++;
      this._log('event', event.tick ? 'Timer' : `[${event.source||'?'}] ${event.opReturn.slice(0,80)}`);
      try {
        const action = await this._decide(event);
        if (action) {
          const max = this.agent.config?.maxPerHour || 20;
          this._hour = this._hour.filter(t => t > Date.now() - 3600_000);
          if (this._hour.length >= max) throw new Error(`the limit of ${max} actions an hour is reached — "${action.draft.label}" was not queued`);
          this._hour.push(Date.now());
          // `agentId`, NOT `_agentId`: bc.outbox.addDraft reads `d.agentId` (core.js) and autoprocess resolves the per-entity
          // policy from `item.agentId`.
          await this.bc?.outbox?.addDraft?.({ ...action.draft, source: 'v3-run-agent', agentId: this.agent.agId });
          this.stats.actions++;
          this._log('action', `In the Outbox: ${action.draft.label}${action.hold ? ' (waits for your click)' : ''}`);
          try { window.dispatchEvent(new CustomEvent('bc:outbox:updated')); } catch {}
          this._publishResult(event.txid, action.draft.label).catch(()=>{});
        }
      } catch(e) {
        this.stats.errors++;
        this._log('error', e.message);
      }
      this._notify();
    },

    // The handler's answer, checked and stripped to the fields an agent may set (agent-core.js cleanAction).
    async _decide(event) {
      const raw = await this._handlerFn(event, this._createSandbox());
      const allowedCaps = this._script ? this.agent.config?.capabilities : null;   // rules can only do what you wrote in them
      return this._core.cleanAction(raw, { agId: this.agent.agId, caps: allowedCaps });
    },

    // ── UMS subscription ──────────────────────────────────────────────────────
    async _subscribeFilters() {
      const ws = this.bc?.ws;
      if (!ws?.available) {
        this._log('warn', 'No live connection — checking on the interval only');
        return;
      }
      for (const f of this._filters()) {
        const addr = this._addrOf(f);
        if (!addr) continue;
        const chanKey = 'anchor:' + addr;
        ws.sub([chanKey]);
        const handler = (msg) => {
          if ((msg.type === 'ANCHOR_EVENT' || msg.type === 'TX_0CONF') && msg.anchor === addr && msg.opReturn) {
            this._ingest({ source: f, anchor: addr, txid: msg.txid, opReturn: msg.opReturn, height: msg.height||0, ts: Date.now() });
          }
        };
        ws.onTxNotify(handler);
        this._cleanups.push(() => {
          ws.offTxNotify?.(handler);
          ws.unsub?.([chanKey]);
        });
      }
    },

    // ── Polling ───────────────────────────────────────────────────────────────
    _startPolling() {
      const sched = this.agent.config?.schedule;
      if (sched && !this._core.parseSchedule(sched)) throw new Error(`the time “${sched}” is not understood`);
      if (sched && this._slot === null) { this._slot = this._core.slotOf(sched); this._save(); }   // today's time has passed: the first run is the next one
      const sec = sched ? 30 : Math.max(6, Number(this.agent.interval) || 60);
      this._pollTimer = setInterval(() => this._poll().catch(()=>{}), sec * 1000);
    },

    async _poll() {
      if (this._polling) return;                       // a slow read must not let two polls run over each other
      this._polling = true;
      try {
        const filters = (this.agent.filters || '').split(',').filter(Boolean);
        // NO filters = a TIME-driven agent: there is no anchor to watch, so the interval itself is the event. Deliberately NOT fired when
        // filters DO exist: an event-driven handler is written against real records, an empty one on every tick would break it.
        if (!filters.length) {
          const sched = this.agent.config?.schedule;
          if (sched) {
            const slot = this._core.slotOf(sched);
            if (!slot || slot === this._slot) return;
            this._slot = slot; this._save();
          }
          await this._handleEvent({ source: 'timer', anchor: null, txid: '',
                                    opReturn: '', height: 0, ts: Date.now(), tick: true });
          return;
        }
        for (const f of filters) {
          try {
            const addr = f.startsWith('#') ? this.bc.util?.addressFromHashtag?.(f) : f;
            if (!addr) continue;
            const rows = _newest(await this.bc.v2data.fetchHistory(addr));
            if (!this._primed.has(f)) {
              // First look: what is there already is history, not news. An empty answer may also be a failed read, so it is believed
              // only the second time — otherwise the next good read would answer the whole history at once.
              if (!rows.length && !this._emptyOnce?.has(f)) { (this._emptyOnce ||= new Set()).add(f); continue; }
              rows.forEach(r => this._seenTxids.add(r.tx_hash || r.txid));
              this._primed.add(f); this._save();
              continue;
            }
            for (const row of rows.slice(0, 25).reverse()) {   // oldest of the new ones first
              const txid = row.tx_hash || row.txid;
              if (!txid || this._seenTxids.has(txid)) continue;
              const tx = await this.bc.v2data.fetchTx(txid).catch(()=>null);
              if (!tx) {                                       // not read ≠ empty: asked again, five times at most
                const n = (this._tries.get(txid) || 0) + 1; this._tries.set(txid, n);
                if (n >= 5) { this._seenTxids.add(txid); this._log('warn', `Record ${txid.slice(0,12)}… could not be read, skipped`); }
                continue;
              }
              const opReturn = this.bc.v2data._decodeOpReturn?.(tx);
              if (opReturn) await this._ingest({ source: f, anchor: addr, txid, opReturn, height: row.height||0, ts: Date.now() });
              else this._seenTxids.add(txid);
            }
          } catch(e) {
            this._log('warn', `Could not check ${f}: ${e.message}`);
          }
        }
      } finally { this._polling = false; }
    },

    // ── Sandbox API ───────────────────────────────────────────────────────────
    _createSandbox() {
      const bc2   = this.bc;
      const agent = this.agent;
      const rt    = this;

      return {
        // Fetch any URL via /api/fetch CORS proxy
        async fetch(url) {
          const resp = await fetch(`/api/fetch?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(20000) }).catch(e=>({ok:false,status:0,text:async()=>e.message}));
          return { status: resp.status, ok: resp.ok, body: (await resp.text().catch(()=>'')).slice(0, 500000) };
        },

        // Scan a blockchain anchor (returns raw opReturn strings)
        async scanAnchor(hashtag, limit=20) {
          const addr = bc2.util?.addressFromHashtag?.(hashtag);
          if (!addr) return [];
          const history = await bc2.v2data.fetchHistory(addr).catch(()=>[]);
          const results = [];
          for (const row of _newest(history).slice(0, Math.min(50, Math.max(1, Number(limit)||20)))) {
            const tx = await bc2.v2data.fetchTx(row.tx_hash||row.txid).catch(()=>null);
            if (tx) {
              const opr = bc2.v2data._decodeOpReturn?.(tx);
              if (opr) results.push({ txid: row.tx_hash||row.txid, opReturn: opr, height: row.height||0 });
            }
          }
          return results;
        },

        // Call a method on a deployed sCrypt contract instance — same draft shape
        // gateSpendExecution() in scrypt-lib.js reads (contract/method/instanceTxid/
        // params), plannedActionKind:'scrypt_contract_action' is already in bc.autoprocess's
        // _EXECUTOR_KINDS (v3-shell.js) → policy-gated like every other real spend
        // (needs_approval unless outbox_policy.caps.allowExecutors). Dispatch on broadcast
        // is the existing window.__v3ScryptExecuteDraft → bc_scrypt_lib.executeDraft path —
        // no new wiring needed, this just builds the draft the agent queues via addDraft.
        callContract({ contractName, instanceTxid, instanceVout, method, params }) {
          if (!contractName || !instanceTxid || !method) throw new Error('callContract needs contractName, instanceTxid, method');
          return {
            label: `Agent: ${contractName}.${method}()`,
            type: 'scrypt_call',
            plannedActionKind: 'scrypt_contract_action',
            contract: contractName,
            method,
            instanceTxid,
            contractUtxo: instanceVout != null ? { vout: instanceVout } : undefined,
            params: params || {},
            anchors: [],
            meta: { agentId: agent.agId },
          };
        },

        // Build a bid draft (TR record)
        bid(taskTxid, sats) {
          const addr = bc2.wallet?.getAddress?.() || '';
          const id = 'ag_' + Date.now().toString(36);
          return { label:`Agent bid on task (${sats} sats)`, type:'op_return',
            record:`TR|${id}|${taskTxid}|${addr}|${sats}`, anchors:['#TASKBOARD', '#tk_' + String(taskTxid).slice(0,12)],
            meta:{taskTxid, sats, agentId:agent.agId} };
        },

        // Reply to a task with result
        reply(taskTxid, resultBody) {
          const addr = bc2.wallet?.getAddress?.() || '';
          const id = 'ag_reply_' + Date.now().toString(36);
          const body = typeof resultBody === 'string' ? resultBody : JSON.stringify(resultBody);
          return { label:`Agent reply to task`, type:'op_return',
            record:`TR|${id}|${taskTxid}|${addr}|0|${rt._core.field(body).slice(0,200)}`,
            anchors:['#TASKBOARD', '#tk_' + String(taskTxid).slice(0,12)], meta:{taskTxid, agentId:agent.agId} };
        },

        // Send a BT message
        sendMessage(toAddr, body) {
          if (!/^1[a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(String(toAddr || ''))) throw new Error('sendMessage needs the address of the person');
          const fromAddr = bc2.wallet?.getAddress?.() || '';
          const msgId = 'ag_' + Date.now().toString(36);
          const ts = Math.floor(Date.now()/1000);
          return { label:`Agent message to ${toAddr.slice(0,10)}…`, type:'op_return',
            record:`BT|${msgId}|${rt._core.field(body)}|${toAddr}|${fromAddr}|${ts}`,
            anchors:[toAddr], meta:{toAddr, agentId:agent.agId} };
        },

        // Post a GP (geo post)
        //
        // Anchors mirror discover.js's own post path ("⟳ Resolving anchors…")
        // rather than a shorter hand-rolled list. '#MARKET' + '#GP' alone put
        // the record in the two GLOBAL feeds and in no geo bucket at all — but
        // every geo reader (the map's cell subscriptions, /discover/geo/<hash>,
        // the light indexers) scans bc.util.geoAnchor(cell). So an agent
        // posting into a cell was on chain and invisible on the map: the right
        // record in a bucket nobody looks at.
        //
        // ⚠️ NEVER '#geo_' + cell as an anchor string: core.js buildOpReturnTx
        // resolves a '#'-prefixed anchor with addressFromHashtag (djb2), which
        // derives a DIFFERENT address than geoAnchor's two-level sha256 — the
        // exact mismatch mindmap.js's `case 'geo'` still ships. Resolve the
        // address HERE and pass it as an address.
        //
        // geoAnchor/tagAnchorOutputs are async (SubtleCrypto), so this method is
        // async too. A handler that does `return sandbox.postGP(...)` without
        // awaiting keeps working — _handleEvent's own `await` unwraps it.
        async postGP(data) {
          const pfId = bc2.profiles?.getActive?.()?.pfId || '';
          const id = 'gp_' + Date.now().toString(36);
          const ts = Math.floor(Date.now()/1000);
          const lat = data.lat||'0', lon = data.lon||'0', geo6 = data.geo||'000000';
          const title = rt._core.field(data.title), body = rt._core.field(data.body);
          // Derived from data.geo, NOT from the '000000' record fallback: an
          // agent that passes no geo must anchor into no cell, not into cell
          // '0000'. The record keeps its old shape either way.
          const cell = String(data.geo||'').toLowerCase().trim();
          const geoAddrs = [];
          if (cell.length >= 2 && bc2.util?.geoAnchor) {
            // geo4 + geo2, the two canonical publish buckets (discover.js:
            // "Publishers pay 1 sat at geo4 + geo2 — finer cells usually have
            // no history of their own").
            for (const c of [cell.slice(0,4), cell.slice(0,2)]) {
              try { const a = await bc2.util.geoAnchor(c); if (a) geoAddrs.push(a); } catch {}
            }
          }
          // #tags in title/body → tagAnchor + tagGeoAnchor outputs, so an
          // agent's "#weather" is findable in the tag view like a human's.
          let tagAddrs = [];
          try { tagAddrs = await bc2.util?.tagAnchorOutputs?.(title + ' ' + body, cell) || []; } catch {}
          return { label:`Agent GP: ${title.slice(0,30)}`, type:'op_return',
            record:`GP|${id}|${pfId}|${lat}|${lon}|${geo6}|${title}|${body}|${data.cat||'agent'}|${data.sats||0}|${data.ttl||86400}|${ts}`,
            anchors:['#MARKET','#GP', ...geoAddrs, ...tagAddrs].filter(Boolean),
            meta:{agentId:agent.agId} };
        },

        // Ask a published headless flow to start a run.
        //
        // There is no WF_CTRL 'start' op — the runner's ops are pause|resume|
        // kill|add|export|add_trigger|remove_trigger, and a run is born either
        // from `add` or from a TRIGGER firing. So the honest way for an agent
        // to start a flow is to write the record that flow's own trigger
        // watches for. This makes that an intention instead of a coincidence:
        // before it, an agent could only start a flow by "happening" to write
        // something onto an anchor a trigger was pointed at.
        //
        // Convention (attach ONE record-trigger to the flow to receive these):
        //   recordType 'WF_KICK', anchor '#wfkick_<wfId12>'
        //   WF_KICK|1|wfId|agId|payload_b64|ts
        //
        // Zero new runner code: runRecordTrigger already matches on
        // rec.split('|')[0] === on.recordType at on.anchor, and a trigger's own
        // extract rules read the payload with from:'recjson_b64', field:4 —
        // the same base64-JSON discipline WF_ASSIGN/WF_STEP payloads use, and
        // for the same reason (base64's alphabet has no '|', so arbitrary ctx
        // values can never corrupt the pipe-delimited record).
        startFlow(wfId, ctx) {
          const id = String(wfId || '').trim();
          if (!id) throw new Error('startFlow needs a wfId (MindMap → 🛰 Publish & Run unattended)');
          let payload = '';
          if (ctx != null) {
            // UTF-8-safe base64, the exact inverse of core.js's
            // decodeURIComponent(escape(atob(...))) reader.
            try { payload = btoa(unescape(encodeURIComponent(JSON.stringify(ctx)))); }
            catch (e) { throw new Error('startFlow ctx is not JSON-serializable: ' + e.message); }
          }
          return { label:`Agent → start flow ${id.slice(0,12)}…`, type:'op_return',
            record:`WF_KICK|1|${id}|${agent.agId}|${payload}|${Math.floor(Date.now()/1000)}`,
            anchors:['#wfkick_' + id.slice(0,12)],
            meta:{ wfId:id, agentId:agent.agId } };
        },

        // Renew a DNS name
        async renewDomain(name, days) {
          // dns.renew puts its own (paid) draft into the Outbox; the agent window marks it, so no Policy sends it without a click
          bc2.outbox?.beginAgentWindow?.(10000);
          if (bc2.dns?.renew) await bc2.dns.renew(name, days);
          return null;
        },

        // Ask the site's AI. `about` is the text the question is about; it is passed as data written by strangers, not as instructions.
        // opts {json:true} → the answer as an object, otherwise as text. The model sees nothing else: no page, no wallet, no tools.
        async ask(question, about, opts) {
          const use = rt._usage();
          if (use.ask >= ASK_PER_DAY) throw new Error(`the limit of ${ASK_PER_DAY} questions to the AI a day is reached`);
          use.ask++; rt._save();
          return _askAi(question, about, opts);
        },

        // fetch() for an address that asks for money (HTTP 402, x402 on bsv:mainnet). Paid from this agent's own budget, up to the limits
        // you gave it: per request and per day. Only in the browser tab. Answers { status, ok, body, paid }.
        paidFetch(url) {
          const run = rt._paying.then(() => rt._paidFetch(url));
          rt._paying = run.catch(() => {});
          return run;
        },

        // A small memory that survives a restart: up to 20 keys, 4000 characters each.
        remember(key, value) { return rt._core.memory(rt._mem, () => { if (!rt.dry) rt._save(); }).remember(key, value); },
        recall(key) { return rt._core.memory(rt._mem, () => {}).recall(key); },

        // Notify user (UMS self-message + toast in UI, and Telegram if you connected it)
        notify(message) {
          message = String(message).slice(0, 1500);
          rt._log('notify', message);
          if (rt.dry) return;
          const myAddr = bc2.wallet?.getAddress?.();
          if (myAddr && bc2.ws?.connected) {
            bc2.ws.send(myAddr, JSON.stringify({type:'AGENT_NOTIFY', agentId:agent.agId, message}), {hint:'agent_notify'}).catch(()=>{});
          }
          if (_tgOn()) _tgPost('/notify', { text: `🤖 ${agent.name || 'Agent'}\n${message}` }).catch(e => rt._log('warn', 'Telegram: ' + e.message));
          // Dispatch DOM event for any listener
          window.dispatchEvent(new CustomEvent('bc:agent:notify', {detail:{agentId:agent.agId, message}}));
        },

        // Helpers
        getContacts() { try{return JSON.parse(localStorage.getItem('bc_v3_contacts')||'[]');}catch{return[];} },
        getMyAddress() { return bc2.wallet?.getAddress?.() || ''; },
        // Kept so an old script does not crash; no handler has ever a reason to hold the key of a wallet.
        getWif()       { rt._log('warn', 'getWif() always returns nothing — a script never sees a key'); return ''; },
        log(level, msg) { rt._log(level, msg); },

        // Parsers
        parseGP(opr) {
          if (!opr?.startsWith('GP|')) return null;
          const f=opr.split('|'), n=f.length;   // read from the end: an old post may carry "|" in its text
          return {txid:f[1],pfRef:f[2],lat:f[3],lon:f[4],geo:f[5],title:f[6],body:f.slice(7,n-4).join('|'),cat:f[n-4],sats:+f[n-3]||0};
        },
        parseTask(opr) {
          if (!opr?.startsWith('TK|')) return null;
          const f=opr.split('|'); return {txid:f[1],cat:f[2],body:f[3],sats:+f[4]||0,addr:f[6]};
        },
        parseBT(opr) {
          if (!opr?.startsWith('BT|')) return null;
          const f=opr.split('|'), n=f.length; return {msgId:f[1],body:f.slice(2,n-3).join('|'),to:f[n-3],from:f[n-2],ts:+f[n-1]||0};
        },
        parseDN(opr) {
          if (!opr?.startsWith('DN|')) return null;
          const f=opr.split('|'); return {op:f[1],name:f[2],owner:f[3],targetType:f[4],targetRef:f[5]};
        },
      };
    },

    async _paidFetch(url) {
      const cfg = this.agent.config || {}, max = Number(cfg.payMax) || 0, daily = Number(cfg.payDaily) || 0;
      if (!(max > 0 && daily > 0)) throw new Error('this agent has no budget: set “most per request” and “most per day” in its settings');
      if (this.dry) throw new Error('a paid request is not made while trying');
      await _lib('pay-core.js', 'bc_pay');
      const r = await this.bc.pay.agentFetch(_purseName(this.agent), url, { allow: (sats) => {
        const use = this._usage();
        if (sats > max) throw new Error(`the price is ${sats} sats, this agent may pay ${max} at most`);
        if (use.sats + sats > daily) throw new Error(`the price is ${sats} sats, and ${Math.max(0, daily - use.sats)} of the ${daily} a day are left`);
        use.sats += sats; this._save();
        return () => { use.sats -= sats; this._save(); };
      } }).catch(e => {
        if (e?.code === 'LOW_FUNDS') throw new Error(`its purse has ${e.have} sats, ${e.need} are needed with the network fee. Fill it: My agents → More → Purse`);
        throw e;
      });
      if (r.paid) this._log('action', `Paid ${r.paid} sats to ${new URL(url).host}`);
      return r;
    },

    // ── Handler compilation ───────────────────────────────────────────────────
    _buildRuleHandler(instruction) { return this._core.createRuleHandler(instruction, { addressOf: a => this.bc.util?.addressFromHashtag?.(a) }); },

    // A script — yours or one loaded from the chain — runs in its own QuickJS machine (agent-core.js). Until 2026-12-24 it was
    // `new Function` in this page, where localStorage holds the wallet key. It reaches this page only through _call.
    async _compileScript(code) {
      const QuickJS = await _engine();
      try { this._script?.dispose(); } catch {}
      this._script = this._core.createScriptHandler(QuickJS, code, { agent: this.agent, call: (name, args) => this._call(name, args),
        totalMs: /ask_ai|pay_fetch/.test(this.agent.config?.capabilities || '') ? 150000 : 30000 });
      return (event) => this._script.run(event);
    },
    _call(name, args) {
      this._core.requireCap(this.agent.config?.capabilities, name);
      // Your address book goes to a script you typed here yourself, never to one that came from the chain.
      if (name === 'getContacts' && this.agent.config?.handlerTxid) return [];
      return this._createSandbox()[name](...args);
    },

    async _loadHandlerTx(txid) {
      const lq = window.__LQ__;
      if (!/^[0-9a-f]{64}$/i.test(txid)) throw new Error('the script address must be a 64-character transaction id');
      if (!lq?.loadCode) throw new Error('__LQ__.loadCode not available');
      return this._compileScript(await lq.loadCode(txid));
    },

    // ── On-chain status publishing ─────────────────────────────────────────────
    // Only for an agent that is on the chain and may send by itself: under "ask me" every Start and Stop would leave one more
    // draft waiting for a click, and an agent nobody published has no reader for its status.
    async _publishStatus(status) {
      const bc2 = this.bc;
      if (!bc2?.outbox || this.agent.agId.startsWith('ag_tmp_') || this.agent.approval !== 'auto') return;
      const ts = Math.floor(Date.now()/1000);
      const agId = this.agent.agId;
      const record = `AG_STATUS|${agId}|${status}||${ts}`;
      const anchor = bc2.util?.addressFromHashtag?.('#ag_'+agId.slice(0,12));
      await bc2.outbox.addDraft?.({
        label:`Agent ${agId.slice(0,10)}: ${status}`,
        type:'op_return', record, source:'v3-run-agent', _silent:true,
        ...(anchor ? {anchors:[anchor]} : {}),
      }).catch(()=>{});
    },

    async _publishResult(taskTxid, resultSummary) {
      const bc2 = this.bc;
      if (!bc2?.outbox) return;
      // Opt-out (New Agent → Action receipts). Guarded HERE rather than at the
      // call site so every entry point honours it — _handleEvent, a restored
      // host (restoreHost), and anything added later. Absent/empty means ON:
      // that is what every agent queued before this field existed carries, and
      // AG_CONFIG's 6th field is simply missing on those records.
      if (this.agent?.config?.resultMode === 'off') return;
      // «Ask me»: the action itself still waits for a click and may be deleted; a receipt for it would say something that did not happen.
      if (this.agent.approval === 'ask' || this.agent.agId.startsWith('ag_tmp_')) return;
      const ts = Math.floor(Date.now()/1000);
      const agId = this.agent.agId;
      const record = `AG_RESULT|${agId}|${taskTxid||''}|${resultSummary.slice(0,100)}|${ts}`;
      const anchor = bc2.util?.addressFromHashtag?.('#ag_'+agId.slice(0,12));
      await bc2.outbox.addDraft?.({
        label:`Agent result: ${resultSummary.slice(0,30)}`,
        // agentId, same as the action draft this reports on: autoprocess
        // resolves the per-entity policy from `item.agentId`. Without it the
        // ACTION broadcast under the agent's own policy while its AG_RESULT
        // receipt fell back to the whole-module policy — so the visible outcome
        // of switching an agent to auto was "the action went out, the record
        // saying what it did is stuck in the Outbox needing a click".
        agentId: agId,
        type:'op_return', record, source:'v3-run-agent', _silent:true,
        ...(anchor ? {anchors:[anchor]} : {}),
      }).catch(()=>{});
    },

    // ── Logging / UI callbacks ─────────────────────────────────────────────────
    _log(level, msg) {
      const entry = {level, msg, ts:Date.now()};
      this.log.unshift(entry);
      if (this.log.length > 200) this.log.pop();
      // Kept over a reload: the last line is often the one that says why it failed. Not after a stop, or a deleted agent would leave this behind.
      if (!this.dry && !this._saveT) this._saveT = setTimeout(() => { this._saveT = 0; if (this.status !== 'stopped') this._save(); }, 1000);
      this._notify();
    },

    _notify() {
      if (typeof this._onUpdate === 'function') {
        try { this._onUpdate(this); } catch {}
      }
    },
  };

  const _every = sec => { sec = Number(sec)||60; return sec % 86400 === 0 ? (sec/86400===1?'day':sec/86400+' days') : sec % 3600 === 0 ? (sec/3600===1?'hour':sec/3600+' hours') : sec % 60 === 0 ? (sec/60===1?'minute':sec/60+' minutes') : sec+' seconds'; };
  const DAY_WORD = { mon:'Monday', tue:'Tuesday', wed:'Wednesday', thu:'Thursday', fri:'Friday', sat:'Saturday', sun:'Sunday' };
  function _when(a) {
    const s = a.config?.schedule || a.schedule; if (!s) return 'every ' + _every(a.interval);
    const m = /^(?:(\S+) )?(\d\d:\d\d) (\S+)$/.exec(s); if (!m) return s;
    const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return `${!m[1] ? 'every day' : m[1] === 'mon,tue,wed,thu,fri' ? 'on workdays' : m[1] === 'sat,sun' ? 'on weekends' : 'every ' + m[1].split(',').map(d => DAY_WORD[d] || d).join(', ')} at ${m[2]}${m[3] === mine ? '' : ' (' + m[3] + ')'}`;
  }
  // Names of budget keys are at most 32 characters (bc.pay.agentKey).
  const _budgetName = agId => String(agId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32);
  const _purseName = a => a.config?.purse || _budgetName(a.agId);      // kept when a temporary id becomes a published one: the money is there

  // ── AG_CONFIG on-chain publishing ──────────────────────────────────────────
  async function _publishAgConfig(agId, opts) {
    const _bc = bc();
    if (!_bc?.outbox) return;
    const ts = Math.floor(Date.now()/1000);
    const handlerTxid = opts.handlerTxid || '';
    const caps = opts.capabilities || [..._selectedCaps].join(',');
    const mode = opts.runtimeMode || 'browser';
    // Field 6 is APPEND-ONLY on purpose: every reader (this file, the headless
    // runner's bootstrapAgent, the indexers) picks AG_CONFIG apart by index
    // f[1]..f[5], so an extra trailing field is invisible to all of them and a
    // 5-field record written before today still parses exactly as it did.
    // '' (or a missing field) means receipts ON — the behaviour every existing
    // agent already has. It has to travel on chain rather than sit in
    // localStorage: the runner is chain-first (AGENT_CTRL 'add' carries only an
    // agId), so a local-only flag would be honoured in the tab and ignored by
    // the 24/7 runner running the very same agent.
    const resultMode = opts.resultMode === 'off' ? 'off' : '';
    const record = `AG_CONFIG|${agId}|${handlerTxid}|${caps}|${mode}|${ts}|${resultMode}|${opts.schedule || ''}`;
    const anchor = _bc.util?.addressFromHashtag?.('#ag_'+agId.slice(0,12));
    await _bc.outbox.addDraft?.({
      label:`Agent config: ${agId.slice(0,12)}`,
      type:'op_return', record, source:'v3-run-agent',
      ...(anchor ? {anchors:[anchor]} : {}),
      meta:{agId, mode, caps},
    });
  }

  // ── Policy auto-rule for agent ─────────────────────────────────────────────
  async function _createAgentPolicy(agId, remove) {
    const _bc = bc();
    if (!_bc?.settings) return;
    const pfId = _bc.profiles?.getActive?.()?.pfId || 'default';
    const s = await _bc.settings.get(pfId);
    const op = s?.outbox_policy || {global:{mode:'manual',caps:{}},per_entity:{}};
    op.per_entity = op.per_entity || {};
    if (remove) { if (!op.per_entity[agId]) return; delete op.per_entity[agId]; await _bc.settings.set(pfId, {outbox_policy:op}); return; }
    // Auto-approve the agent's zero-sat publishes.
    //
    // This rule used to be unreachable in THREE independent ways, so "Policy
    // auto-rule created" in the UI was never true:
    //   · key 'v3-run-agent:<agId>' — autoprocess looks the policy up by
    //     `item.agentId || item.appId || canonModuleId(item.source)`, so the
    //     key it can actually select is the bare agId (core.js checkAndProcess);
    //   · mode 'auto' is not in _isModeAuto's vocabulary (disabled/manual/
    //     ask_every_time/auto_message_only/auto_publish_no_spend/
    //     auto_my_assigned_steps/auto_under_limit) → it fell through to false;
    //   · caps max_sats/max_per_hour are snake_case; the caps autoprocess reads
    //     are maxSatsPerTx / dailySpendCap / cooldownSec.
    //
    // 'auto_publish_no_spend' — NOT 'auto_under_limit' — is the honest mode
    // for an agent that writes records: it passes zero-sat plain OP_RETURN
    // only and refuses every executor draft (contract calls, token sends,
    // payments), so the worst case is a record the user did not want, never a
    // spend they did not want. The caps still bound it on top of that.
    op.per_entity[agId] = {
      mode: 'auto_publish_no_spend',
      caps: { maxSatsPerTx: 500, dailySpendCap: 2000, cooldownSec: 30, allowedRecordTypes: 'TR,BT,GP,WF_KICK,AG_RESULT,AG_STATUS' },
    };
    await _bc.settings.set(pfId, {outbox_policy:op});
  }

  // ── CSS ────────────────────────────────────────────────────────────────────
  function _css() {
    if ($('v3ra-css')) return;
    const s=document.createElement('style'); s.id='v3ra-css';
    s.textContent=`
#v3ra-wrap{padding:14px;max-width:740px;margin:0 auto}
.v3ra-tabs{display:flex;gap:0;border-bottom:1px solid var(--c-border,#21262d);margin-bottom:18px}
.v3ra-tab{padding:7px 15px;font-size:13px;cursor:pointer;border:none;background:transparent;color:var(--c-text3,#8b949e);border-bottom:2px solid transparent;transition:color .12s}
.v3ra-tab:hover{color:var(--c-text,#e6edf3)}
.v3ra-tab--active{color:var(--c-accent,#58a6ff);border-bottom-color:var(--c-accent,#58a6ff)}
.v3ra-form{display:flex;flex-direction:column;gap:14px}
.v3ra-field{display:flex;flex-direction:column;gap:5px}
.v3ra-label{font-size:12px;color:var(--c-text2,#8b949e);font-weight:600}
.v3ra-label span{color:var(--c-text3,#6b7280);font-weight:400;margin-left:4px}
.v3ra-input,.v3ra-textarea,.v3ra-select{background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);border-radius:6px;color:var(--c-text,#e6edf3);padding:7px 11px;font-size:12px;outline:none;font-family:inherit;box-sizing:border-box;width:100%}
.v3ra-input:focus,.v3ra-textarea:focus,.v3ra-select:focus{border-color:var(--c-accent,#58a6ff)}
.v3ra-textarea{resize:vertical;min-height:70px}
.v3ra-hint{font-size:12px;line-height:1.45;color:var(--c-text2,#8b949e);margin-top:2px}
.v3ra-filter-wrap{display:flex;flex-wrap:wrap;gap:5px}
.v3ra-chip{padding:3px 10px;border-radius:20px;border:1px solid var(--c-border2,#30363d);background:transparent;color:var(--c-text3,#8b949e);font-size:11px;cursor:pointer;transition:all .12s}
.v3ra-chip:hover{border-color:var(--c-accent,#58a6ff);color:var(--c-accent,#58a6ff)}
.v3ra-chip--on{background:rgba(88,166,255,.1);border-color:var(--c-accent,#58a6ff);color:var(--c-accent,#58a6ff)}
.v3ra-actions{display:flex;gap:8px;margin-top:4px;flex-wrap:wrap}
.v3ra-btn{padding:7px 16px;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid transparent;transition:opacity .12s;white-space:nowrap}
.v3ra-btn:hover{opacity:.85}
.v3ra-btn:disabled{opacity:.4;cursor:not-allowed}
.v3ra-btn--primary{background:#238636;color:#fff;border-color:#2ea043}
.v3ra-btn--danger{background:transparent;color:#ef4444;border-color:#ef4444}
.v3ra-btn--ghost{background:transparent;color:var(--c-text2,#8b949e);border-color:var(--c-border2,#30363d)}
.v3ra-btn--run{background:rgba(88,166,255,.15);color:var(--c-accent,#58a6ff);border-color:var(--c-accent,#58a6ff)}
.v3ra-agent-card{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#21262d);border-radius:8px;padding:12px;margin-bottom:8px}
.v3ra-agent-name{font-size:13px;font-weight:600;color:var(--c-text,#e6edf3);margin-bottom:4px}
.v3ra-agent-instr{font-size:11px;color:var(--c-text3,#8b949e);margin-bottom:6px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.v3ra-agent-meta{display:flex;gap:8px;flex-wrap:wrap;font-size:10px;color:var(--c-text3,#6b7280);margin-bottom:6px}
.v3ra-pill{padding:2px 7px;border-radius:3px;font-size:10px;background:var(--c-bg3,#1f2937);border:1px solid var(--c-border2,#30363d);color:var(--c-text3,#8b949e)}
.v3ra-pill.running{background:rgba(74,222,128,.1);border-color:rgba(74,222,128,.4);color:#4ade80}
.v3ra-pill.error{background:rgba(248,81,73,.1);border-color:rgba(248,81,73,.3);color:#f85149}
.v3ra-empty{color:var(--c-text3,#8b949e);font-size:12px;text-align:center;padding:36px}
.v3ra-queued{background:#0c1f0c;border:1px solid #1a3a1a;border-radius:6px;padding:8px 12px;font-size:12px;color:#4ade80;margin-top:8px}
/* Runtime */
.v3ra-rt-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px}
.v3ra-rt-card{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#21262d);border-radius:8px;padding:12px}
.v3ra-rt-card-head{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.v3ra-rt-name{font-size:12px;font-weight:600;color:var(--c-text,#e6edf3);flex:1}
.v3ra-rt-stat-row{display:flex;gap:12px;font-size:10px;color:var(--c-text3,#6b7280);margin-bottom:8px;flex-wrap:wrap}
.v3ra-rt-log{background:var(--c-bg3,#0d1117);border:1px solid var(--c-border,#21262d);border-radius:5px;padding:7px;max-height:120px;overflow-y:auto;font-size:10px;font-family:monospace}
.v3ra-rt-log-entry{padding:1px 0;border-bottom:1px solid rgba(255,255,255,.04)}
.v3ra-rt-log-entry.error{color:#f85149}
.v3ra-rt-log-entry.action{color:#4ade80}
.v3ra-rt-log-entry.event{color:#60a5fa}
.v3ra-rt-log-entry.notify{color:#fbbf24}
.v3ra-rt-log-entry.ok{color:#4ade80}
.v3ra-rt-log-entry.warn{color:#fbbf24}
.v3ra-rt-log-entry.info{color:var(--c-text3,#6b7280)}
.v3ra-section-title{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--c-text3,#6b7280);margin:16px 0 8px}
.v3ra-lead{font-size:13px;color:var(--c-text2,#8b949e);line-height:1.5;margin:0 0 14px}
.v3ra-h{font-size:14px;font-weight:700;color:var(--c-text,#e6edf3);margin:0 0 8px}
.v3ra-tpls{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:18px}
.v3ra-tpl{text-align:left;background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);border-radius:10px;padding:11px 12px;cursor:pointer;color:var(--c-text,#e6edf3);font:inherit;min-height:74px}
.v3ra-tpl:hover{border-color:var(--c-accent,#f7931a)}
.v3ra-tpl[aria-pressed=true]{border-color:var(--c-accent,#f7931a);background:rgba(247,147,26,.08)}
.v3ra-tpl b{display:block;font-size:13px;margin-bottom:3px}
.v3ra-tpl span{font-size:12px;color:var(--c-text2,#8b949e);line-height:1.4}
.v3ra-box{border:1px solid var(--c-border2,#30363d);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:12px}
.v3ra-row[hidden]{display:none!important}
      .v3ra-row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.v3ra-says{font-size:13px;line-height:1.5;padding:10px 12px;border-radius:8px;background:rgba(88,166,255,.08);color:var(--c-text,#e6edf3)}
.v3ra-radio{display:flex;gap:9px;align-items:flex-start;font-size:13px;line-height:1.45;cursor:pointer;color:var(--c-text,#e6edf3)}
.v3ra-radio input{margin:3px 0 0;flex:none}
.v3ra-radio small{display:block;font-size:12px;color:var(--c-text2,#8b949e)}
.v3ra-adv>summary{cursor:pointer;font-size:13px;color:var(--c-text2,#8b949e);padding:6px 0}
.v3ra-adv[open]>.v3ra-form{margin-top:8px}
.v3ra-err{font-size:13px;color:#f85149;line-height:1.45}
.v3ra-more>summary{list-style:none;cursor:pointer;display:inline-block}
.v3ra-more>summary::-webkit-details-marker{display:none}
.v3ra-more .v3ra-actions{margin-top:8px}
#v3ra-wrap .v3ra-hint{font-size:12px;line-height:1.45;color:var(--c-text2,#8b949e)}
#v3ra-wrap .v3ra-input,#v3ra-wrap .v3ra-textarea,#v3ra-wrap .v3ra-select{font-size:13px}
#v3ra-wrap .v3ra-agent-name{font-size:14px} #v3ra-wrap .v3ra-agent-instr,#v3ra-wrap .v3ra-agent-meta{font-size:12px}
.v3ra-btn:focus-visible,.v3ra-tpl:focus-visible,.v3ra-tab:focus-visible,.v3ra-chip:focus-visible{outline:2px solid var(--c-blue,#58a6ff);outline-offset:2px}
.v3ra-pre{background:var(--c-bg3,#0d1117);border:1px solid var(--c-border2,#30363d);border-radius:6px;padding:10px;font:12px/1.5 monospace;white-space:pre-wrap;word-break:break-all;user-select:all;margin:0}
@media(max-width:580px){.v3ra-rt-grid,.v3ra-row{grid-template-columns:1fr}.v3ra-tpls{grid-template-columns:1fr 1fr}.v3ra-tab{padding:9px 10px;white-space:nowrap}.v3ra-tpl{padding:10px}}`;
    document.head.appendChild(s);
  }

  // Non-blocking replacements for the native alert()/confirm()/prompt() dialogs
  // below — those freeze the whole tab until dismissed and are invisible to
  // headless/automation tooling. Same DOM-modal approach as taskboard.js
  // (_toast/_promptAsync) and book-store.js (_confirmAsync), styled to this
  // module's own v3ra-* palette (see _css() above), anchored inside #v3 so
  // var(--c-*) theme vars resolve, with a document.body fallback if #v3 isn't
  // mounted yet.
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('v3ra-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'v3ra-toast-box';
        box.style.cssText = 'position:fixed;bottom:70px;right:16px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        (document.getElementById('v3') || document.body).appendChild(box);
      }
      const el = document.createElement('div');
      el.style.cssText = 'background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);color:var(--c-text,#e6edf3);border-radius:8px;padding:10px 14px;font-size:12px;max-width:min(360px,calc(100vw - 32px));white-space:pre-wrap;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.4);pointer-events:auto;';
      el.textContent = msg;
      box.appendChild(el);
      setTimeout(() => {
        el.style.transition = 'opacity .3s';
        el.style.opacity = '0';
        setTimeout(() => el.remove(), 300);
      }, ms || 4500);
    } catch {}
  }
  // A window that stays until it is closed — for a log, or a block of settings nobody can copy out of a 4-second toast.
  function _dialog(title, html) {
    const o = document.createElement('div');
    o.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;padding:12px';
    o.innerHTML = `<div role="dialog" aria-modal="true" aria-label="${esc(title)}" style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);border-radius:10px;padding:18px;max-width:640px;width:100%;max-height:88vh;overflow:auto">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;margin-bottom:12px"><div class="v3ra-h" style="margin:0">${esc(title)}</div><button class="v3ra-btn v3ra-btn--ghost" data-x>Close</button></div>${html}</div>`;
    const off = () => { document.removeEventListener('keydown', key); o.remove(); }, key = e => { if (e.key === 'Escape') off(); };
    o.addEventListener('mousedown', e => { if (e.target === o) off(); });
    o.querySelector('[data-x]').onclick = off;
    document.addEventListener('keydown', key);
    (document.getElementById('v3') || document.body).appendChild(o);
    o.querySelector('[data-x]').focus();
    return o;
  }
  function _confirmAsync(msg) {
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);border-radius:10px;padding:20px;max-width:440px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:14px;line-height:1.5">${esc(msg)}</div>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="v3ra-confirm-cancel" class="v3ra-btn v3ra-btn--ghost">Cancel</button>
              <button id="v3ra-confirm-ok" class="v3ra-btn v3ra-btn--primary">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        let settled = false;
        const done = (val) => { if (settled) return; settled = true; document.removeEventListener('keydown', keyHandler); overlay.remove(); resolve(val); };
        const keyHandler = (e) => { if (e.key === 'Escape') done(false); else if (e.key === 'Enter') done(true); };
        overlay.querySelector('#v3ra-confirm-ok').onclick = () => done(true);
        overlay.querySelector('#v3ra-confirm-cancel').onclick = () => done(false);
        overlay.addEventListener('mousedown', e => { if (e.target === overlay) done(false); });
        document.addEventListener('keydown', keyHandler);
        setTimeout(() => overlay.querySelector('#v3ra-confirm-ok')?.focus(), 0);
      } catch { resolve(false); }
    });
  }
  function _promptAsync(msg, def) {
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);border-radius:10px;padding:20px;max-width:440px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:12px;line-height:1.5">${esc(msg)}</div>
            <input id="v3ra-prompt-input" class="v3ra-input" style="margin-bottom:14px"/>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="v3ra-prompt-cancel" class="v3ra-btn v3ra-btn--ghost">Cancel</button>
              <button id="v3ra-prompt-ok" class="v3ra-btn v3ra-btn--primary">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const input = overlay.querySelector('#v3ra-prompt-input');
        input.value = def || '';
        input.focus(); input.select();
        const cleanup = (val) => { overlay.remove(); resolve(val); };
        overlay.querySelector('#v3ra-prompt-ok').onclick = () => cleanup(input.value);
        overlay.querySelector('#v3ra-prompt-cancel').onclick = () => cleanup(null);
        overlay.addEventListener('mousedown', e => { if (e.target === overlay) cleanup(null); });
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') cleanup(input.value);
          if (e.key === 'Escape') cleanup(null);
        });
      } catch { resolve(null); }
    });
  }

  // ── Render tabs ────────────────────────────────────────────────────────────

  // Direct DOM patch, same reason toggleFilter/toggleCap don't call _render():
  // a full re-render would wipe whatever the user already typed into the
  // Instruction/Rules textarea mid-edit.
  function _setHandlerMode(mode) {
    if (mode !== 'rules' && mode !== 'script') return;
    _handlerMode = mode;
    if (mode === 'script') { const d = $('v3ra-adv'); if (d) d.open = true; }
    _applyHandlerModeUi();
  }
  function _applyHandlerModeUi() {
    document.querySelectorAll('.v3ra-handler-mode-chip').forEach(b => {
      b.classList.toggle('v3ra-chip--on', b.dataset.m === _handlerMode);
    });
    const label = $('v3ra-instr-label');
    const ta    = $('v3ra-instr');
    const hint  = $('v3ra-instr-hint');
    if (!label || !ta || !hint) return;
    if (_handlerMode === 'script') {
      label.textContent = 'Handler Script';
      ta.placeholder = SCRIPT_SAMPLE;
      hint.textContent = 'The script runs in its own closed machine: it cannot see this page or your wallet, only what sandbox.* gives it. Variables outside handler() are its memory while it runs; sandbox.remember(key, value) and sandbox.recall(key) survive a restart.';
    } else {
      label.textContent = 'Instruction / Rules';
      ta.placeholder = '[{"if":{"type":"TK","contains":"design","minSats":500},"then":{"notify":{"msg":"New task: {text}"}}}]';
      hint.textContent = 'A list of rules, the first one that fits wins. If: type, contains, minSats, anchor. Then: notify, bid, message, fetch, callContract. Plain words instead of rules only tell you about every record.';
    }
  }

  function _toggleFilter(tag) {
    if (_selectedFilters.has(tag)) _selectedFilters.delete(tag);
    else _selectedFilters.add(tag);
    document.querySelectorAll('.v3ra-filter-chip').forEach(b=>{
      b.classList.toggle('v3ra-chip--on', _selectedFilters.has(b.dataset.f));
    });
    _syncWhen();
  }
  // "At a set time" is for an agent that watches nothing; the time and the budget fields show only when they mean something.
  function _syncWhen() {
    const iv = $('v3ra-interval'); if (!iv) return;
    const at = [...iv.options].find(o => o.value === 'at'); at.disabled = _selectedFilters.size > 0;
    if (at.disabled && iv.value === 'at') iv.value = '60';
    $('v3ra-at').hidden = iv.value !== 'at';
    $('v3ra-pay').hidden = !_selectedCaps.has('pay_fetch');
  }
  function _readWhen() {
    const v = $('v3ra-interval')?.value; if (v !== 'at') return { interval: parseInt(v || '60') || 60, schedule: '' };
    const t = $('v3ra-time').value; if (!/^\d\d:\d\d$/.test(t)) throw new Error('Set the time.');
    const d = $('v3ra-days').value; return { interval: 86400, schedule: `${d ? d + ' ' : ''}${t} ${Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'}` };
  }
  window.__v3ra_when = () => { _syncWhen(); window.__v3ra_b(); };
  function _toggleCap(cap) {
    if (_selectedCaps.has(cap)) _selectedCaps.delete(cap);
    else _selectedCaps.add(cap);
    document.querySelectorAll('.v3ra-cap-chip').forEach(b=>{
      b.classList.toggle('v3ra-chip--on', _selectedCaps.has(b.dataset.c));
    });
    _syncWhen();
  }

  function _renderFilterRow(id, items, selected, toggleFn, chipClass) {
    return `<div class="v3ra-filter-wrap">${items.map(f=>`
      <button class="v3ra-chip ${chipClass} ${selected.has(f)?'v3ra-chip--on':''}" data-f="${esc(f)}" data-c="${esc(f)}"
        onclick="${toggleFn}(${jsq(f)})">${esc(f)}</button>`).join('')}</div>`;
  }

  // ── New Agent tab ──────────────────────────────────────────────────────────
  // A person picks what they want; the fields below write the rules (or the script) into the same #v3ra-instr the runtime reads,
  // so there is one source of truth and the text can always be seen and edited under «Details».
  const SCRIPT_SAMPLE = `async function handler(event, sandbox) {
  // event.tick is true on the timer; otherwise event.opReturn is the new record
  const page = await sandbox.fetch("https://api.example.com/price");
  if (!page.ok) return null;
  sandbox.notify("Price: " + page.body.slice(0, 80));
  return null;            // or: return sandbox.sendMessage(address, text)
}`;
  const TPLS = [
    { id:'tasks',   ico:'🔔', title:'Tell me about new tasks',  text:'By topic and by price',            type:'TK', act:'notify', filters:['#TASKBOARD'], name:'Task watcher', msg:'New task: {text} ({sats} sats)' },
    { id:'bid',     ico:'🙋', title:'Bid on tasks for me',      text:'Offers your price on tasks that fit', type:'TK', act:'bid', filters:['#TASKBOARD'], name:'Task bidder' },
    { id:'inbox',   ico:'💬', title:'Tell me about messages',   text:'When someone writes to you',       type:'BT', act:'notify', filters:['@me'],      name:'Message alert', msg:'Message: {text}' },
    { id:'posts',   ico:'📍', title:'Follow a topic',           text:'New public posts with your words', type:'GP', act:'notify', filters:['#GP'],      name:'Topic watcher', msg:'New post: {text}' },
    { id:'digest',  ico:'☀️', title:'A daily digest',           text:'AI tells you in a few lines what is new', digest:true, filters:[], name:'Daily digest', at:'09:00' },
    { id:'web',     ico:'🌐', title:'Watch a web page',         text:'Tells you when a page or an API answer changes', script:true, filters:[], name:'Page watcher', interval:900 },
    { id:'script',  ico:'🧬', title:'Your own script',          text:'JavaScript, for everything else',  script:true, custom:true, filters:[], name:'My script', interval:900 },
  ];
  let _tpl = null;          // chosen template id
  let _editing = null;      // the agent being edited, or null
  const DIGEST_OF = { '#TASKBOARD': ['tasks', 'TK'], '#GP': ['public posts', 'GP'], '#APPS': ['published apps', 'ML'] };
  const TYPE_NAME = { TK:'a new task', BT:'a new message', GP:'a new public post', DN:'a domain change', TR:'a new bid', PF:'a profile change' };

  function _parseRules(text) { try { const r = JSON.parse(text); return Array.isArray(r) ? r : null; } catch { return null; } }
  function _sayRule(r) {
    const c = r?.if || {}, t = r?.then || {};
    if (t.digest) return `A short digest of what is new in ${DIGEST_OF[t.digest.of]?.[0] || t.digest.of}${t.digest.about ? ` about “${t.digest.about}”` : ''}, written by AI.`;
    let w = c.tick ? 'When the time comes' : 'When ' + (TYPE_NAME[c.type] || (c.type ? `a ${c.type} record` : 'anything')) + ' appears';
    if (c.contains) w += ` with “${c.contains}”`;
    if (c.minSats) w += ` for ${c.minSats} sats or more`;
    if (c.ai) w += ` and AI finds that it fits “${c.ai}”`;
    const d = t.bid || t._auto === 'bid' ? `bid ${t.bid?.sats || t.sats || 10} sats` : t.notify || t._auto === 'notify' ? 'tell me'
      : t.message ? `write to ${String(t.message.to||'').slice(0,10)}…` : t.fetch ? 'open a web address' : t.callContract ? `call ${t.callContract.contractName||'a contract'}.${t.callContract.method||''}` : 'do nothing';
    return `${w}, ${d}.`;
  }
  // What the agent does, in one or two sentences — the list, the confirmation and the preview all use this.
  function _sayAgent(a) {
    if (a.config?.handlerTxid) return `Runs a script published in ${a.config.handlerTxid.slice(0,12)}…`;
    if (a.config?.handlerCode) return a.about || `Runs your script ${a.filters ? 'on new records in ' + a.filters : _when(a)}.`;
    const rules = _parseRules(a.instruction || '');
    if (rules && !rules.length) return 'No rules yet: it only counts new records.';
    if (rules) return rules.map(_sayRule).join(' ') + (a.filters ? '' : ` It works ${_when(a)}.`);
    return a.instruction ? `Tells you about every new record in ${a.filters || 'nothing'}. Note: ${a.instruction}` : '—';
  }
  function _capsOfRules(rules) {
    const m = { bid:'bid_task', notify:'notify', message:'send_bt', fetch:'fetch_url', callContract:'call_contract', digest:'ask_ai' };
    const out = new Set();
    for (const r of rules) if (r?.if?.ai) out.add('ask_ai');
    for (const r of rules) for (const k of Object.keys(r?.then || {})) { if (m[k]) out.add(m[k]); if (k === '_auto') out.add(m[r.then._auto] || 'notify'); if (k === 'fetch' || k === 'digest') out.add('notify'); if (k === 'digest') out.add('scan_anchor'); }
    return out;
  }

  const _fld = (label, html, hint) => `<div class="v3ra-field"><label class="v3ra-label">${label}</label>${html}${hint?`<div class="v3ra-hint">${hint}</div>`:''}</div>`;
  function _tplFields(t) {
    if (!t) return '';
    if (t.id === 'script') return `<div class="v3ra-hint">Write the script under «Details» below, or <button type="button" class="v3ra-btn v3ra-btn--ghost" style="padding:3px 10px" onclick="__v3ra_askCopilot()">✨ ask the Copilot to write it</button></div>`;
    if (t.id === 'web') return `<div class="v3ra-row">
        ${_fld('Address of the page or API', `<input id="v3ra-b-url" class="v3ra-input" type="url" inputmode="url" placeholder="https://…" oninput="__v3ra_b()">`)}
        ${_fld('Only the part after this text', `<input id="v3ra-b-after" class="v3ra-input" placeholder="optional, e.g. &quot;price&quot;:" oninput="__v3ra_b()">`, 'Pages change all the time; point at the number you care about.')}
      </div>`;
    if (t.digest) return `<div class="v3ra-row">
        ${_fld('What is new in', `<select id="v3ra-b-of" class="v3ra-select" onchange="__v3ra_b()">${Object.entries(DIGEST_OF).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>`)}
        ${_fld('Only about', `<input id="v3ra-b-ai" class="v3ra-input" maxlength="300" placeholder="everything, or e.g. design and websites" oninput="__v3ra_b()">`)}
      </div>`;
    return `<div class="v3ra-row">
        ${_fld('Only with these words', `<input id="v3ra-b-has" class="v3ra-input" placeholder="any" oninput="__v3ra_b()">`)}
        ${t.type === 'TK' || t.type === 'GP' ? _fld('Only from this price, sats', `<input id="v3ra-b-min" class="v3ra-input" type="number" min="0" inputmode="numeric" placeholder="any" oninput="__v3ra_b()">`) : ''}
        ${t.act === 'bid' ? _fld('Your bid, sats', `<input id="v3ra-b-sats" class="v3ra-input" type="number" min="1" inputmode="numeric" value="1000" oninput="__v3ra_b()">`, 'A bid is an offer. Nothing is paid until the author hires you.') : ''}
      </div>
      ${_fld('Only what fits this description', `<input id="v3ra-b-ai" class="v3ra-input" maxlength="300" placeholder="optional, e.g. a logo or a banner for a small business" oninput="__v3ra_b()">`, 'AI reads each new record and answers yes or no. What to do and for how much is set by you, not by AI.')}`;
  }
  function _renderNew() {
    const c=$('v3ra-content'); if(!c) return;
    const t = TPLS.find(x => x.id === _tpl) || null, e = _editing;
    c.innerHTML=`
    <p class="v3ra-lead">An agent watches the chain or the web for you and acts by itself. ${e ? '' : 'What should it do?'}</p>
    ${e ? `<div class="v3ra-says" style="margin-bottom:14px">Editing “${esc(e.name)}”. <button class="v3ra-btn v3ra-btn--ghost" style="padding:3px 10px" onclick="__v3ra_pick('')">Cancel</button></div>`
        : `<div class="v3ra-tpls" role="group" aria-label="What the agent does">${TPLS.map(x=>`<button type="button" class="v3ra-tpl" aria-pressed="${x.id===_tpl}" onclick="__v3ra_pick(${jsq(x.id)})"><b>${x.ico} ${x.title}</b><span>${x.text}</span></button>`).join('')}</div>`}
    <div class="v3ra-form">
      ${t && !e ? `<div class="v3ra-box">${_tplFields(t)}<div class="v3ra-says" id="v3ra-says"></div></div>` : ''}
      <div class="v3ra-row">
        ${_fld('Name', `<input id="v3ra-name" class="v3ra-input" placeholder="Task watcher" maxlength="60">`)}
        ${_fld('How often to check', `<select id="v3ra-interval" class="v3ra-select" onchange="__v3ra_when()">
          ${AG_INTERVALS.map(i=>`<option value="${esc(i.val)}"${i.val===60?' selected':''}>${esc(i.label)}</option>`).join('')}<option value="at">at a set time</option></select>`)}
      </div>
      <div class="v3ra-row" id="v3ra-at" hidden>
        ${_fld('Time', `<input id="v3ra-time" class="v3ra-input" type="time" value="09:00" onchange="__v3ra_b()">`, 'By the clock of this device. If the tab is closed at that time, it runs when you open it.')}
        ${_fld('Days', `<select id="v3ra-days" class="v3ra-select" onchange="__v3ra_b()">${AG_DAYS.map(d => `<option value="${d[0]}">${d[1]}</option>`).join('')}</select>`)}
      </div>
      <fieldset style="border:0;padding:0;margin:0;display:flex;flex-direction:column;gap:8px">
        <legend class="v3ra-label" style="margin-bottom:6px">When it wants to publish something</legend>
        <label class="v3ra-radio"><input type="radio" name="v3ra-approval" value="ask" checked><span>Ask me every time<small>It prepares a draft in the Outbox, you press Broadcast.</small></span></label>
        <label class="v3ra-radio"><input type="radio" name="v3ra-approval" value="auto"><span>Publish by itself<small>Only bids, messages and posts; each costs a network fee of about 1–20 sats. Payments and contract calls always wait for you.</small></span></label>
      </fieldset>
      <div class="v3ra-actions">
        <button class="v3ra-btn v3ra-btn--primary" onclick="__v3ra_quickStart()">${e ? 'Save and start' : '▶ Start'}</button>
        <button class="v3ra-btn v3ra-btn--ghost" onclick="__v3ra_dryRun()">Try on past records</button>
        <button class="v3ra-btn v3ra-btn--ghost" onclick="__v3ra_queueAgent()" title="Puts the agent into the Outbox as a record on the chain">${e && e.txid ? 'Publish the change' : 'Publish on the chain'}</button>
      </div>
      <div class="v3ra-hint">Start runs it in this tab, for as long as the tab is open. Publish it to open it on another device or to run it 24/7 on a server. What you publish can be read by anybody.</div>
      <div id="v3ra-note-area" role="status" aria-live="polite"></div>
      <div id="v3ra-dry"></div>
      <details class="v3ra-adv" id="v3ra-adv"${t?.custom || (e && !_parseRules(e.instruction||'')) ? ' open' : ''}><summary>Details: rules, script, what it watches, where it runs</summary>
      <div class="v3ra-form">
      <div class="v3ra-field">
        <label class="v3ra-label" id="v3ra-instr-label" for="v3ra-instr">Rules</label>
        <div class="v3ra-filter-wrap" style="margin-bottom:6px">
          <button type="button" class="v3ra-chip v3ra-handler-mode-chip" data-m="rules" onclick="__v3ra_setHandlerMode('rules')">Rules</button>
          <button type="button" class="v3ra-chip v3ra-handler-mode-chip" data-m="script" onclick="__v3ra_setHandlerMode('script')">Script</button>
        </div>
        <textarea id="v3ra-instr" class="v3ra-textarea" rows="7" spellcheck="false" style="font-family:monospace"></textarea>
        <div class="v3ra-hint" id="v3ra-instr-hint"></div>
      </div>
      <div class="v3ra-field">
        <label class="v3ra-label">Watches <span>nothing selected = it works by the clock</span></label>
        ${_renderFilterRow('filters', [...new Set([...AG_FILTERS, ..._selectedFilters])], _selectedFilters, '__v3ra_toggleFilter', 'v3ra-filter-chip')}
      </div>
      <div class="v3ra-field">
        <label class="v3ra-label">A script may</label>
        ${_renderFilterRow('caps', AG_CAPS, _selectedCaps, '__v3ra_toggleCap', 'v3ra-cap-chip')}
        <div class="v3ra-hint">A call to anything not selected here is refused.</div>
      </div>
      <div class="v3ra-row" id="v3ra-pay" hidden>
        ${_fld('May pay for one request, sats', `<input id="v3ra-pay-max" class="v3ra-input" type="number" min="0" inputmode="numeric" placeholder="0 = nothing">`)}
        ${_fld('May pay in a day, sats', `<input id="v3ra-pay-day" class="v3ra-input" type="number" min="0" inputmode="numeric" placeholder="0 = nothing">`, 'It pays from its own small purse, not from your wallet: My agents → More → Purse.')}
      </div>
      <div class="v3ra-row">
        ${_fld('At most this many actions an hour', `<input id="v3ra-max-hour" class="v3ra-input" type="number" min="1" max="200" value="20">`)}
        ${_fld('Script from the chain', `<input id="v3ra-handler-txid" class="v3ra-input" placeholder="transaction id, optional">`)}
      </div>
      <div class="v3ra-row">
      <div class="v3ra-field">
        <label class="v3ra-label">Where it runs</label>
        <select id="v3ra-runtime-mode" class="v3ra-select">
          <option value="browser" selected>in this browser tab</option>
          <option value="server">on a server, 24/7</option>
          <option value="hybrid">both</option>
        </select>
        <div class="v3ra-hint">For a server: publish the agent, then My agents → Run 24/7.</div>
      </div>
      <div class="v3ra-field">
        <label class="v3ra-label">Receipts</label>
        <select id="v3ra-ag-result" class="v3ra-select">
          <option value="on" selected>on — a record on the chain after every action</option>
          <option value="off">off — only the action itself</option>
        </select>
        <div class="v3ra-hint">One more fee per action. Written only by an agent that is on the chain and publishes by itself.</div>
      </div>
      </div>
      </div></details>
    </div>`;
    document.querySelectorAll('.v3ra-filter-chip').forEach(b=>b.classList.toggle('v3ra-chip--on', _selectedFilters.has(b.dataset.f)));
    document.querySelectorAll('.v3ra-cap-chip').forEach(b=>b.classList.toggle('v3ra-chip--on', _selectedCaps.has(b.dataset.c)));
    if (e) {
      $('v3ra-name').value = e.name || '';
      $('v3ra-instr').value = e.config?.handlerCode || e.instruction || '';
      const iv = $('v3ra-interval'); if (![...iv.options].some(o => +o.value === +e.interval)) iv.add(new Option('every ' + _every(e.interval), e.interval)); iv.value = String(e.interval || 60);
      const sch = /^(?:(\S+) )?(\d\d:\d\d) /.exec(e.config?.schedule || '');
      if (sch) { iv.value = 'at'; $('v3ra-time').value = sch[2]; const d = $('v3ra-days'); if (sch[1] && !AG_DAYS.some(x => x[0] === sch[1])) d.add(new Option(sch[1], sch[1])); d.value = sch[1] || ''; }
      $('v3ra-pay-max').value = e.config?.payMax || ''; $('v3ra-pay-day').value = e.config?.payDaily || '';
      $('v3ra-handler-txid').value = e.config?.handlerTxid || '';
      $('v3ra-runtime-mode').value = e.config?.runtimeMode || e.runtimeMode || 'browser';
      $('v3ra-ag-result').value = e.config?.resultMode === 'off' ? 'off' : 'on';
      $('v3ra-max-hour').value = e.config?.maxPerHour || 20;
      const r = document.querySelector(`input[name="v3ra-approval"][value="${e.approval === 'auto' ? 'auto' : 'ask'}"]`); if (r) r.checked = true;
    } else if (t) {
      if (t.interval) $('v3ra-interval').value = String(t.interval);
      if (t.at) { $('v3ra-interval').value = 'at'; $('v3ra-time').value = t.at; }
      $('v3ra-name').value = t.name;
      window.__v3ra_b();
    }
    _applyHandlerModeUi(); // sync chip+label+placeholder to _handlerMode surviving a tab switch
    _syncWhen();
    // Apply the Smart Contracts → 🤖 Automate hand-off (filters already merged in mount)
    if (_prefill && !e && !t) {
      $('v3ra-name').value = _prefill.name || '';
      $('v3ra-instr').value = _prefill.instruction || '';
      $('v3ra-adv').open = true;
      _note('Filled in from Smart Contracts. Check the method and its parameters in the rule below, then press Start.');
    }
  }
  function _note(msg, bad) { const n = $('v3ra-note-area'); if (n) n.innerHTML = msg ? `<div class="${bad ? 'v3ra-err' : 'v3ra-queued'}">${esc(msg)}</div>` : ''; }

  window.__v3ra_pick = function(id) {
    const t = TPLS.find(x => x.id === id);
    _editing = null; _prefill = null; _tpl = t ? id : null;
    if (t) {
      const me = bc()?.wallet?.getAddress?.();
      _selectedFilters = new Set(t.filters.map(f => f === '@me' ? me : f).filter(Boolean));
      _handlerMode = t.script ? 'script' : 'rules';
      _selectedCaps = new Set(t.script ? ['fetch_url','notify'] : t.act === 'bid' ? ['bid_task'] : ['notify']);
    } else { _handlerMode = 'rules'; _selectedFilters = new Set(['#MARKET','#TASKBOARD']); _selectedCaps = new Set(['bid_task','send_bt','notify']); }
    _renderNew();
    if (t?.id === 'inbox' && !_selectedFilters.size) _note('Connect a wallet first: the agent has to know your address.', true);
  };
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const _formWhen = () => { try { const w = _readWhen(); return _when({ interval: w.interval, schedule: w.schedule }); } catch { return 'at a set time'; } };
  // The builder's fields → rules or script text.
  window.__v3ra_b = function() {
    const t = TPLS.find(x => x.id === _tpl), says = $('v3ra-says'), ta = $('v3ra-instr'); if (!t || !ta) return;
    const v = id => ($(id)?.value || '').trim();
    let text = '';
    if (t.id === 'web') {
      const url = v('v3ra-b-url'), after = v('v3ra-b-after');
      ta.value = `const URL_TO_WATCH = ${JSON.stringify(url)}, AFTER = ${JSON.stringify(after)};
async function handler(event, sandbox) {
  const last = sandbox.recall('last');              // survives a restart
  const page = await sandbox.fetch(URL_TO_WATCH);
  if (!page.ok) { sandbox.log('warn', 'the page answered ' + page.status); return null; }
  const at = AFTER ? page.body.indexOf(AFTER) : 0;
  if (at < 0) { sandbox.log('warn', 'the text to look for is not on the page'); return null; }
  let now = page.body.slice(at + AFTER.length, at + AFTER.length + (AFTER ? 40 : 200000)).trim();
  if (!AFTER) {                                     // the whole page: only its text counts, and only a checksum of it is kept
    const text = now.replace(/<script[^]*?<\\/script>|<style[^]*?<\\/style>|<[^>]*>/gi, ' ').replace(/\\s+/g, ' ');
    let sum = 0; for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) | 0;
    now = text.length + ':' + sum;
  }
  if (last !== null && now !== last) sandbox.notify(AFTER ? 'Changed: ' + last + ' → ' + now : 'The page changed: ' + URL_TO_WATCH);
  if (now !== last) sandbox.remember('last', now);
  return null;
}`;
      text = url ? `${cap(_formWhen())} I open ${url} and tell you when ${after ? `what follows “${after}”` : 'it'} changes.` : 'Give the address of a page.';
    } else if (t.custom) { text = 'Your script decides.'; }
    else if (t.digest) {
      const of = v('v3ra-b-of') || '#TASKBOARD', about = v('v3ra-b-ai');
      const rule = { if: { tick: true }, then: { digest: { of, type: DIGEST_OF[of]?.[1], ...(about ? { about } : {}), max: 30 } } };
      ta.value = JSON.stringify([rule], null, 1);
      text = `${cap(_formWhen())}: ${_sayRule(rule).replace(/^A /, 'a ')} Nothing new, no message.`;
    }
    else {
      const rule = { if: { type: t.type }, then: t.act === 'bid' ? { bid: { sats: Math.max(1, parseInt(v('v3ra-b-sats')) || 1000) } } : { notify: { msg: t.msg } } };
      if (v('v3ra-b-has')) rule.if.contains = v('v3ra-b-has');
      if (v('v3ra-b-ai')) { rule.if.ai = v('v3ra-b-ai'); if (rule.then.notify) rule.then.notify.msg += '\nWhy: {why}'; }
      const min = parseInt(v('v3ra-b-min')); if (min > 0) rule.if.minSats = min;
      ta.value = JSON.stringify([rule], null, 1);
      text = _sayRule(rule);
    }
    if (says) says.textContent = text;
  };
  window.__v3ra_askCopilot = function() {
    const root = document.getElementById('bitclaw-chat-root'), ta = document.getElementById('bc-chat-ta');
    if (!root || !ta) { _note('The Copilot panel is not available here.', true); return; }
    if (root.classList.contains('bc-collapsed')) document.getElementById('bc-chat-close')?.click();
    ta.value = 'Write a script for a Run Agent agent (function handler(event, sandbox)). It should: '; ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  };

  // The form → an agent definition. Throws with a sentence for the person.
  function _readForm(needName) {
    const code = ($('v3ra-instr')?.value||'').trim(), handlerTxid = ($('v3ra-handler-txid')?.value||'').trim();
    const name = ($('v3ra-name')?.value||'').trim();
    if (needName && !name) throw new Error('Give the agent a name.');
    if (handlerTxid && !/^[0-9a-f]{64}$/i.test(handlerTxid)) throw new Error('«Script from the chain» must be a transaction id of 64 characters.');
    const script = _handlerMode === 'script';
    const url = _tpl === 'web' && !_editing ? ($('v3ra-b-url')?.value||'').trim() : null;
    if (url !== null && !/^https?:\/\/[^\s/]+\.[^\s]+/i.test(url)) throw new Error('Give the address of the page, starting with https://');
    if (_tpl === 'inbox' && !_editing && !_selectedFilters.size) throw new Error('Connect a wallet first: the agent has to know your address.');
    const rules = script ? null : _parseRules(code);
    if (!needName && !code && !handlerTxid) throw new Error('Pick what the agent should do: one of the cards above, or rules or a script under «Details».');
    if (!script && !rules && /^[[{]/.test(code)) throw new Error('The rules are not valid JSON. Pick one of the cards above and they are written for you.');
    // Rules can only do what they say, so what they need is read off them; the chips are for scripts.
    const caps = new Set([..._selectedCaps, ...(rules ? _capsOfRules(rules) : [])]);
    const { interval, schedule } = _readWhen();
    const payMax = Math.max(0, parseInt($('v3ra-pay-max')?.value) || 0), payDaily = Math.max(0, parseInt($('v3ra-pay-day')?.value) || 0);
    if (script && caps.has('pay_fetch') && !(payMax && payDaily >= payMax)) throw new Error('Set how many sats the agent may pay for one request and in a day (Details). The day must cover at least one request.');
    const runtimeMode = $('v3ra-runtime-mode')?.value || 'browser';
    return {
      name: name || 'Agent', instruction: script ? '' : code, interval, filters: [..._selectedFilters].join(','), runtimeMode,
      approval: document.querySelector('input[name="v3ra-approval"]:checked')?.value === 'auto' ? 'auto' : 'ask',
      ...(script && url ? { about: `${cap(_when({ interval, schedule }))} it opens ${url} and tells you when it changes.` } : {}),
      config: { handlerTxid, handlerCode: script && !handlerTxid ? code : '', capabilities: [...caps].join(','), runtimeMode,
                resultMode: $('v3ra-ag-result')?.value === 'off' ? 'off' : '', maxPerHour: Math.min(200, Math.max(1, parseInt($('v3ra-max-hour')?.value) || 20)),
                schedule, ...(caps.has('pay_fetch') ? { payMax, payDaily } : {}), ...(_editing?.config?.purse ? { purse: _editing.config.purse } : {}) },
    };
  }

  // The same handler over records that are already there: what WOULD it have done. Nothing is queued, sent or told.
  window.__v3ra_dryRun = async function() {
    const box = $('v3ra-dry'); if (!box) return;
    let def; try { def = { agId: 'ag_try', ..._readForm(false) }; } catch (e) { _note(e.message, true); return; }
    _note('');
    box.innerHTML = '<div class="v3ra-hint">Reading the last records…</div>';
    const rt = new AgentRuntime(def, bc()); rt.dry = true;
    const rows = [];
    const show = (done) => { box.innerHTML = `<div class="v3ra-box"><div class="v3ra-h">${done ? 'What it would have done' : 'Trying…'}</div>
      ${rows.map(r=>`<div style="font-size:13px;line-height:1.45"><span style="color:${r.bad?'#f85149':r.did?'#3fb950':'var(--c-text2,#8b949e)'}">${esc(r.did||'nothing')}</span><div class="v3ra-hint">${esc(r.on)}</div></div>`).join('') || '<div class="v3ra-hint">No records to try it on.</div>'}
      ${done ? '<div class="v3ra-hint">Nothing was sent.</div>' : ''}</div>`; };
    const one = async (ev, on) => {
      const n = rt.log.length;
      try { const a = await rt._decide(ev); const told = rt.log.slice(0, rt.log.length - n).filter(l => l.level === 'notify').map(l => 'Tell me: ' + l.msg);
        const warn = rt.log.slice(0, rt.log.length - n).filter(l => l.level === 'warn' || l.level === 'error' || /^AI:/.test(l.msg)).map(l => l.msg);
        rows.push({ on, did: [...told, ...(a ? ['Outbox: ' + a.draft.label] : []), ...warn].join(' · ') }); }
      catch (e) { rows.push({ on, did: 'Error: ' + e.message, bad: true }); }
      if ($('v3ra-dry') === box) show(false);
    };
    try {
      rt._core = await _core(); await rt._compile();
      if (!rt._filters().length) await one({ source:'timer', anchor:null, txid:'', opReturn:'', height:0, ts:Date.now(), tick:true }, 'Timer');
      for (const f of rt._filters()) {
        const addr = rt._addrOf(f); if (!addr) continue;
        for (const row of _newest(await bc().v2data.fetchHistory(addr)).slice(0, 8)) {
          const tx = await bc().v2data.fetchTx(row.tx_hash || row.txid).catch(()=>null), rec = tx && bc().v2data._decodeOpReturn(tx);
          if (rec) await one({ source:f, anchor:addr, txid: row.tx_hash || row.txid, opReturn: rec, height: row.height||0, ts: Date.now() }, rec.slice(0, 110));
          if (rows.length >= 12) break;
        }
      }
      show(true);
    } catch (e) { box.innerHTML = `<div class="v3ra-err">${esc(e.message)}</div>`; }
    finally { rt._teardown(); }
  };

  // ── My Agents tab ──────────────────────────────────────────────────────────
  // This browser knows more about an agent than its AG| record says (the script text, the permissions, the approval mode), the chain
  // knows that it exists. So a published agent is the local entry plus its txid; one made on another device comes from the chain alone.
  async function _loadAgents() {
    const stored = _stored();
    _agents = stored;
    try {
      const live = await bc()?.agents?.listMyAgents?.();
      if (Array.isArray(live) && live.length) {
        const byId = new Map(live.map(a => [a.agId||a.id, a]));   // the newest AG| of an id is the last one
        _agents = [...stored.map(a => byId.has(a.agId) ? { ...byId.get(a.agId), ...a, txid: byId.get(a.agId).txid, status: 'on chain' } : a),
                   ...[...byId.values()].filter(a => !stored.some(x => x.agId === (a.agId||a.id))).map(a => ({ ...a, status: 'on chain', fromChain: true }))];
      }
    } catch {}
    return _agents;
  }
  // An agent known only from the chain needs its AG_CONFIG| — signed by this wallet, like the agent itself.
  async function _chainConfig(agId) {
    const B = bc(), me = B.wallet?.getAddress?.(), addr = B.util.addressFromHashtag('#ag_' + agId.slice(0,12));
    let cfg = null;
    for (const row of _newest(await B.v2data.fetchHistory(addr))) {
      const tx = await B.v2data.fetchTx(row.tx_hash || row.txid), f = String(B.v2data._decodeOpReturn(tx) || '').split('|');
      if (f[0] !== 'AG_CONFIG' || f[1] !== agId || (await B.txEnvelope.provenSender(tx)) !== me) continue;
      if (!cfg || +f[5] > cfg.ts) cfg = { handlerTxid: f[2]||'', capabilities: f[3]||'', runtimeMode: f[4]||'browser', ts: +f[5]||0, resultMode: f[6]==='off'?'off':'', schedule: f[7]||'' };
    }
    return cfg || {};
  }

  function _renderList() {
    const c=$('v3ra-content'); if(!c) return;
    _agents = _stored();
    _doRenderList(c);
    _loadAgents().then(()=>{ if (_tab === 'list') _doRenderList($('v3ra-content')); }).catch(()=>{});
    if (_host()?.on && bc()?.wallet?.getWif?.()) _host().pull().then(()=>{ if (_tab === 'list') _doRenderList($('v3ra-content')); }).catch(()=>{});
  }

  const NOTES_KEY = 'bc_v3_agent_notes';
  const _notes = () => { try { return JSON.parse(localStorage.getItem(NOTES_KEY)||'[]'); } catch { return []; } };
  function _notesHtml() {
    const n = _notes(); if (!n.length) return '';
    return `<div class="v3ra-box" style="margin-bottom:14px;gap:6px"><div style="display:flex;justify-content:space-between;align-items:center"><div class="v3ra-h" style="margin:0">What agents told you</div><button class="v3ra-btn v3ra-btn--ghost" style="padding:3px 10px" onclick="__v3ra_clearNotes()">Clear</button></div>
      ${n.slice(0,8).map(x=>`<div style="font-size:13px;line-height:1.45;overflow-wrap:anywhere;white-space:pre-line">${esc(x.msg)}<span class="v3ra-hint"> · ${esc(x.name||'agent')}, ${new Date(x.ts).toLocaleString()}</span></div>`).join('')}</div>`;
  }
  window.__v3ra_clearNotes = () => { localStorage.removeItem(NOTES_KEY); _render(); };

  function _doRenderList(c) {
    if(!c) return;
    // A re-render on every event must not close what the person has open or wipe a form they are typing in.
    if (c.querySelector('.v3ra-more[open], .v3ra-keeper') && c.contains(document.activeElement) && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
    const open = new Set([...c.querySelectorAll('.v3ra-more[open]')].map(d => d.dataset.id));
    if(!_agents.length){c.innerHTML=_notesHtml()+'<div class="v3ra-empty">No agents yet.<br><br><button class="v3ra-btn v3ra-btn--primary" onclick="__v3ra_setTab(\'new\')">Create the first one</button></div>';return;}
    c.innerHTML=_tgHtml()+_notesHtml()+_agents.map(a=>{
      const rt=_runtimes[a.agId], st=rt?.status, on=st==='running'||st==='starting';
      const mode=a.config?.runtimeMode||a.runtimeMode||'browser', id=jsq(a.agId), h=_hostOf(a.agId), live=h&&h.status!=='over';
      const lines=(rt?.log||[]).slice(0,6), fail=st==='error'?rt.log.find(l=>l.level==='error')?.msg:'';
      return `<div class="v3ra-agent-card" id="v3ra-card-${esc(a.agId)}">
        <div style="display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap">
          <div style="flex:1;min-width:180px">
            <div class="v3ra-agent-name">${esc(a.name||a.agId)}</div>
            <div class="v3ra-agent-instr" style="-webkit-line-clamp:3">${esc(_sayAgent(a))}</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="v3ra-btn v3ra-btn--ghost" title="Without this tab: on our server or on yours" onclick="__v3ra_247(${id})">${live?'On our server':'Run 24/7'}</button>
          <button class="v3ra-btn ${on?'v3ra-btn--danger':'v3ra-btn--run'}" onclick="__v3ra_toggleRuntime(${id})">${on?'Stop':'▶ Start'}</button></div>
        </div>
        <div class="v3ra-agent-meta">
          <span class="v3ra-pill ${on?'running':st==='error'?'error':''}">${on?'running':st==='error'?'failed':live?'not in this tab':'stopped'}</span>
          ${live?`<span class="v3ra-pill ${h.status==='running'?'running':h.status==='paused'?'error':''}">server: ${esc(h.status)}, paid until ${new Date(h.paidUntil).toLocaleDateString()}</span>`:''}
          <span>${a.filters?'watches '+esc(a.filters):esc(_when(a))}</span>
          <span>${a.approval==='auto'?'publishes by itself':'asks you first'}</span>
          <span>${a.txid?'on the chain':a.status==='queued'?'in the Outbox':'only in this browser'}</span>
          ${mode!=='browser'?`<span class="v3ra-pill">${mode==='server'?'server':'tab + server'}</span>`:''}
          ${rt&&rt.stats.events?`<span>${esc(rt.stats.events)} seen · ${esc(rt.stats.actions)} done${rt.stats.errors?` · <span style="color:#f85149">${esc(rt.stats.errors)} failed</span>`:''}</span>`:''}
        </div>
        ${fail?`<div class="v3ra-err">${esc(fail)}</div>`:''}
        ${on&&lines.length?`<div class="v3ra-rt-log" style="font-size:12px">${lines.map(l=>`<div class="v3ra-rt-log-entry ${esc(l.level)}">${new Date(l.ts).toLocaleTimeString()} ${esc(l.msg)}</div>`).join('')}</div>`:''}
        <details class="v3ra-more" data-id="${esc(a.agId)}"${open.has(a.agId)||_keeperOpen.has(a.agId)?' open':''} style="margin-top:8px"><summary class="v3ra-btn v3ra-btn--ghost">More</summary>
        <div class="v3ra-actions">
          <button class="v3ra-btn v3ra-btn--ghost" onclick="__v3ra_edit(${id})">Edit</button>
          <button class="v3ra-btn v3ra-btn--ghost" onclick="__v3ra_viewRuntime(${id})">Full log</button>
          ${/pay_fetch/.test(a.config?.capabilities||'')?`<button class="v3ra-btn v3ra-btn--ghost" title="The sats this agent may spend" onclick="__v3ra_purse(${id})">Purse</button>`:''}
          <button class="v3ra-btn v3ra-btn--ghost" title="React to a contract condition" onclick="__v3ra_toggleKeeper(${id})">Contract keeper</button>
          <button class="v3ra-btn v3ra-btn--danger" onclick="__v3ra_deleteAgent(${id})">Delete</button>
        </div>
        ${_keeperOpen.has(a.agId)?`<div class="v3ra-keeper">${_renderKeeperForm(a.agId)}</div>`:''}</details>
      </div>`;
    }).join('');
  }
  // ── 24/7: on our server for a payment, or on the person's own ─────────────
  const _host = () => bc()?.agentHosting || null;
  const _hostOf = agId => _host()?.last?.agents?.find(x => x.agId === agId) || null;
  window.__v3ra_247 = async function(agId) {
    const a = _agents.find(x => x.agId === agId); if (!a) return;
    const h = _host(), dlg = _dialog(`Run 24/7: ${a.name || agId}`, `<div class="v3ra-box" data-h></div>
      <div class="v3ra-box" style="margin-top:12px"><div class="v3ra-h">On your own server</div><div class="v3ra-hint">Free, for those who have one: a kit with settings filled in. There it may also publish by itself.</div>
      <button class="v3ra-btn v3ra-btn--ghost" style="width:fit-content" data-own>Show the steps</button></div>`), box = dlg.querySelector('[data-h]');
    dlg.querySelector('[data-own]').onclick = () => { dlg.querySelector('[data-x]').click(); window.__v3ra_serverRun(agId); };
    const show = (html, acts = {}) => { box.innerHTML = '<div class="v3ra-h">On our server</div>' + html; for (const [k, f] of Object.entries(acts)) { const b = box.querySelector(`[data-a="${k}"]`); if (b) b.onclick = () => { b.disabled = true; Promise.resolve(f()).catch(e => { b.disabled = false; _toast(e?.message || String(e)); }); }; } };
    const btn = (k, text, kind = 'ghost') => `<button class="v3ra-btn v3ra-btn--${kind}" data-a="${k}">${text}</button>`, hint = t => `<div class="v3ra-hint">${t}</div>`;
    if (!h) return show(hint('Reload the page to get the new version of the site.'));
    if (!bc()?.wallet?.getWif?.()) return show(hint('This needs a wallet whose key is kept in this browser: with it you sign for what the agent has prepared for you.'));
    if (agId.startsWith('ag_tmp_')) return show(hint('The server takes the agent from the chain, so publish it first: Edit → Publish on the chain, then send the records in the Outbox.') + `<div class="v3ra-actions">${btn('edit', 'Edit and publish', 'primary')}</div>`, { edit: () => { dlg.querySelector('[data-x]').click(); window.__v3ra_edit(agId); } });
    const draw = async () => {
      show(hint('Asking the server…'));
      let c; try { const x = await fetch(`${h.url}/check?agId=${encodeURIComponent(agId)}`, { cache: 'no-store', signal: AbortSignal.timeout(45000) }); c = await x.json(); if (!c.price) throw new Error(c.reason || 'HTTP ' + x.status); }
      catch (e) { if (dlg.isConnected) show(hint('The server did not answer: ' + esc(e.message)) + `<div class="v3ra-actions">${btn('again', 'Try again')}</div>`, { again: draw }); return; }
      if (c.paidUntil > Date.now()) { h.on = true; await h.pull().catch(() => {}); }
      const m = _hostOf(agId), live = c.paidUntil > Date.now(), p = c.price;
      const pay = async () => {
        await bc().outbox.addDraft({ label: `Run “${a.name || agId}” on 1BitClaw's server for ${p.days} days: ${p.sats} sats`, type: 'tx', record: `AG_RENT|${agId}|${p.days}|${p.sats}|${Math.floor(Date.now() / 1000)}`, anchors: [],
          source: 'v3-run-agent', step: 'agent:rent', meta: { agId, agentHold: true, escrowOutput: { address: p.payTo, satoshis: p.sats } } });
        h.on = true; window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        show(`<div class="v3ra-queued">The payment of ${p.sats} sats is in the Outbox. Send it, and the agent starts within a few minutes.</div>${_runtimes[agId] ? hint('Stop the copy in this tab then, or it will do everything twice.') : ''}<div class="v3ra-actions">${btn('out', 'Open the Outbox', 'primary')}</div>`, { out: () => { dlg.querySelector('[data-x]').click(); window.__v3?.nav?.('outbox'); } });
      };
      const ctl = op => async () => { h.last = { ...await h.call('/ctl', { agId, op }), at: Date.now() }; _doRenderList($('v3ra-content')); await draw(); };
      if (!dlg.isConnected) return;
      if (live) return show(`<div style="font-size:14px">${esc(m?.status === 'paused' ? 'Paused' : m?.status === 'running' ? 'Running' : 'Starting')}, paid until ${new Date(c.paidUntil).toLocaleString()}.${m?.reason ? ' ' + esc(cap(m.reason)) + '.' : ''}</div>
        ${m?.log?.length ? `<div class="v3ra-rt-log" style="max-height:32vh;font-size:12px">${m.log.map(l => `<div class="v3ra-rt-log-entry ${esc(l.level)}" style="overflow-wrap:anywhere">${new Date(l.ts).toLocaleString()} ${esc(l.msg)}</div>`).join('')}</div>` : ''}
        <div class="v3ra-actions">${m?.status === 'paused' ? btn('resume', 'Resume', 'primary') : btn('pause', 'Pause')}${btn('more', `Add ${p.days} days for ${p.sats} sats`)}</div>`, { resume: ctl('resume'), pause: ctl('pause'), more: pay });
      if (!c.ok) return show(hint(esc(cap(c.reason || 'The server cannot take this agent')) + '.') + `<div class="v3ra-actions">${btn('again', 'Ask again')}</div>`, { again: draw });
      show(`<div style="font-size:14px;line-height:1.5"><b>${p.sats} sats for ${esc(p.days)} days.</b> It looks every 5 minutes and works with your browser closed. What it finds waits for you here and goes to your Telegram if you connect it.</div>
        ${hint('It never publishes or pays by itself there: bids and messages come to your Outbox for your click. Your keys stay with you. The money is not returned if you stop it earlier. This is a new service on one server, so pauses are possible.')}
        <div class="v3ra-actions">${btn('pay', `Pay ${p.sats} sats`, 'primary')}</div>`, { pay });
    };
    await draw();
  };

  // ── The purse of an agent that pays for requests (x402): its own key, its balance is all it can lose ──
  window.__v3ra_purse = async function(agId) {
    const a = _agents.find(x => x.agId === agId); if (!a) return;
    const dlg = _dialog(`Purse: ${a.name || agId}`, '<div data-p class="v3ra-form"></div>'), box = dlg.querySelector('[data-p]'), c = a.config || {};
    const draw = async () => {
      box.innerHTML = '<div class="v3ra-hint">Reading the balance…</div>';
      let b; try { b = await bc().pay.agentBalance(_purseName(a)); } catch (e) { box.innerHTML = `<div class="v3ra-err">${esc(e.message)}</div>`; return; }
      box.innerHTML = `<div style="font-size:14px"><b>${b.sats} sats</b> in it.${b.pending ? ' Its last payment is still on the way, look again in a minute.' : ''} The agent may pay up to ${+c.payMax || 0} for one request and ${+c.payDaily || 0} a day, and never more than is here.</div>
        <div class="v3ra-row"><input class="v3ra-input" type="number" min="100" value="2000" inputmode="numeric" aria-label="Sats to put in" data-n><button class="v3ra-btn v3ra-btn--primary" data-in>Put in</button><button class="v3ra-btn v3ra-btn--ghost" data-back ${b.sats ? '' : 'disabled'}>Take everything back</button></div>
        <div class="v3ra-hint">Taken back, the sats go to your pocket for small payments, the one Data Market pays from.</div>`;
      box.querySelector('[data-in]').onclick = async () => {
        const n = Math.floor(+box.querySelector('[data-n]').value); if (!(n >= 100)) { _toast('At least 100 sats.'); return; }
        await bc().outbox.addDraft({ label: `Purse of “${a.name || agId}”: ${n} sats`, type: 'tx', record: `AG_FUND|${agId}|${b.address}|${n}|${Math.floor(Date.now() / 1000)}`, anchors: [], source: 'v3-run-agent', step: 'agent:fund',
          meta: { agId, agentHold: true, escrowOutput: { address: b.address, satoshis: n } } });
        window.dispatchEvent(new CustomEvent('bc:outbox:updated')); dlg.querySelector('[data-x]').click(); _toast('It is in the Outbox. Send it to fill the purse.');
      };
      box.querySelector('[data-back]').onclick = async (ev) => { ev.target.disabled = true; try { const x = await bc().pay.agentSweep(_purseName(a)); _toast(`${x.sats} sats are back in your pocket.`); } catch (e) { _toast(e.message); } draw(); };
    };
    await draw();
  };

  // ── Telegram ───────────────────────────────────────────────────────────────
  const _tgHtml = () => `<div class="v3ra-box" style="margin-bottom:14px;flex-direction:row;align-items:center;flex-wrap:wrap;gap:8px"><div style="flex:1;min-width:180px;font-size:13px">${_tgOn() ? 'What agents tell you also goes to your Telegram.' : 'Get what agents tell you on your phone.'}</div>
    ${_tgOn() ? `<button class="v3ra-btn v3ra-btn--ghost" onclick="__v3ra_tg('test')">Send a test</button><button class="v3ra-btn v3ra-btn--ghost" onclick="__v3ra_tg('off')">Disconnect</button>` : `<button class="v3ra-btn v3ra-btn--ghost" onclick="__v3ra_tg('on')">Connect Telegram</button>`}</div>`;
  window.__v3ra_tg = async function(op) {
    const B = bc(), me = B?.wallet?.getAddress?.(), T = API + '/tg-bridge', done = () => { if (_tab === 'list') _doRenderList($('v3ra-content')); };
    if (!B?.wallet?.getWif?.() || !B.pay?.signMessage) { _toast('This needs a wallet whose key is kept in this browser: it signs that the chat is yours.'); return; }
    const signed = () => { const ts = Math.floor(Date.now() / 1000), { sig, pub } = B.pay.signMessage(me + ':' + ts); return new URLSearchParams({ addr: me, ts, sig, pub }); };
    const get = async (path) => { const r = await fetch(T + path, { cache: 'no-store', signal: AbortSignal.timeout(15000) }), j = await r.json(); if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; };
    try {
      if (op === 'test') { await _tgPost('/notify', { text: '🤖 A test from 1BitClaw. Your agents will write here.' }); _toast('Sent. Look into Telegram.'); return done(); }
      if (op === 'off') { await get('/unbind?' + signed()); localStorage.removeItem(TG_KEY); return done(); }
      if ((await _tgPost('/me')).connected) { localStorage.setItem(TG_KEY, me); _toast('Telegram is connected.'); return done(); }   // connected on another device
      const { code, botUsername: bot } = await get('/bind/start');
      if (!/^\w{5,40}$/.test(bot) || !/^\w{6}$/.test(code)) throw new Error('Telegram is not set up on the server.');
      const dlg = _dialog('Connect Telegram', `<div class="v3ra-form"><div style="font-size:14px;line-height:1.5">Open the bot and press <b>Start</b> there. This window closes by itself.</div>
        <a class="v3ra-btn v3ra-btn--primary" style="width:fit-content;text-decoration:none" target="_blank" rel="noopener" href="https://t.me/${bot}?start=${code}">Open @${bot}</a>
        <div class="v3ra-hint">Telegram is on another device? Write <b>/link ${code}</b> to @${bot} there. The code is good for 10 minutes.</div></div>`);
      for (const end = Date.now() + 600000; dlg.isConnected && Date.now() < end;) {
        await new Promise(ok => setTimeout(ok, 2500));
        const st = await get('/bind/status?code=' + code).catch(() => null);
        if (st?.expired) break;
        if (!st?.linked) continue;
        const q = signed(); q.set('code', code); await get('/bind/confirm?' + q);
        localStorage.setItem(TG_KEY, me); dlg.querySelector('[data-x]').click(); _toast('Telegram is connected.'); return done();
      }
      if (dlg.isConnected) { dlg.querySelector('[data-x]').click(); _toast('The code has expired. Press Connect Telegram again.'); }
    } catch (e) { _toast('Telegram: ' + (e?.message || e)); }
  };

  window.__v3ra_edit = function(agId) {
    const a = _agents.find(x => x.agId === agId); if (!a) return;
    _editing = a; _tpl = null; _prefill = null;
    _handlerMode = a.config?.handlerCode ? 'script' : 'rules';
    _selectedFilters = new Set((a.filters||'').split(',').filter(Boolean));
    _selectedCaps = new Set(String(a.config?.capabilities||'').split(',').filter(Boolean));
    _tab = 'new'; _render();
  };

  // ── Contract Keeper (overlay_roadmap.md #4) ─────────────────────────────────
  // AG_KEEPER|agId|condId|contractName|instanceTxid|method|mode|ts → #AGENTS, #sccond
  // mode 'auto' is auto-executed server-side by keeper.service (NOT ums-server —
  // custody was extracted out of the relay 2026-07-12) and only for the executors
  // it actually registers: infra/lib/keeper.mjs's KEEPER_EXECUTORS map, currently
  // countercompetition.claim + tableescrow.refunddeadline (see KEEPER_AUTO_EXEC
  // below). Every other contractName.method is a 'notify'-only breadcrumb — the
  // agent must act on the SCCOND_EVENT itself. Be explicit about this in the UI.
  //
  // ⚠️ Keep KEEPER_AUTO_EXEC in sync with infra/lib/keeper.mjs's KEEPER_EXECUTORS keys.
  // It is operator-facing copy only (never an admission check — the server decides),
  // so a stale list here misleads rather than breaks, which is exactly how it drifted
  // last time (audit 2026-07-25 §5.1: text still said "claim only" long after
  // tableescrow.refunddeadline shipped).
  const KEEPER_AUTO_EXEC = ['CounterCompetition.claim', 'TableEscrow.refundDeadline'];
  const _keeperOpen = new Set();

  // Feature-detect: "Get custody address" only makes sense when the relay answers
  // AGENT_KEEPER_ADDR (env AGENT_CUSTODY_WIF on ums-server). null=unknown,
  // false=relay replied "not configured", true=custody available.
  let _keeperCap = null;
  async function _probeKeeperCap() {
    const _bc = bc();
    if (!_bc?.ws?.connected || _keeperCap !== null) return;
    try { await _bc.ws.request('AGENT_KEEPER_ADDR', {agId:'__cap_probe'}); _keeperCap = true; }
    catch(e) { if (/not configured/i.test(e?.message||'')) _keeperCap = false; }
    if (_tab==='list') _doRenderList($('v3ra-content'));
  }

  function _renderKeeperForm(agId) {
    return `<div class="v3ra-form" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border,#2a2f3a)">
      <div class="v3ra-hint" style="margin-bottom:8px">
        🔒 Contract Keeper — declare an <code>AG_KEEPER</code> breadcrumb so this agent reacts to a
        <code>SC|COND</code> condition. <strong>mode=auto</strong> is only auto-executed server-side for
        ${KEEPER_AUTO_EXEC.map(m=>`<code>${esc(m)}</code>`).join(' and ')} — everything else is notify-only
        (agent acts on SCCOND_EVENT itself).
      </div>
      <div class="v3ra-field">
        <label class="v3ra-label">Condition ID <span>condId from the flow’s SC|COND record</span></label>
        <input id="v3ra-kp-cond-${esc(agId)}" class="v3ra-input" placeholder="cond_...">
      </div>
      <div class="v3ra-field">
        <label class="v3ra-label">Contract Name</label>
        <input id="v3ra-kp-contract-${esc(agId)}" class="v3ra-input" placeholder="CounterCompetition" value="CounterCompetition">
      </div>
      <div class="v3ra-field">
        <label class="v3ra-label">Instance TXID <span>contract deploy/current UTXO origin</span></label>
        <input id="v3ra-kp-instance-${esc(agId)}" class="v3ra-input" placeholder="64-char txid">
      </div>
      <div class="v3ra-field">
        <label class="v3ra-label">Method</label>
        <input id="v3ra-kp-method-${esc(agId)}" class="v3ra-input" placeholder="claim" value="claim">
      </div>
      <div class="v3ra-field">
        <label class="v3ra-label">Mode</label>
        <select id="v3ra-kp-mode-${esc(agId)}" class="v3ra-select">
          <option value="notify">notify (breadcrumb only)</option>
          <option value="auto">auto (server attempts spend — ${esc(KEEPER_AUTO_EXEC.join(' / '))} only)</option>
        </select>
      </div>
      <div class="v3ra-actions">
        <button class="v3ra-btn v3ra-btn--primary" onclick="__v3ra_queueKeeper(${jsq(agId)})">📤 Queue AG_KEEPER</button>
        <button class="v3ra-btn v3ra-btn--ghost" ${_keeperCap===false?'disabled title="relay: AGENT_CUSTODY_WIF not configured — mode=auto unavailable on this relay"':''} onclick="__v3ra_loadKeeperAddr(${jsq(agId)})">💰 Get custody address${_keeperCap===false?' (n/a)':''}</button>
      </div>
      <div id="v3ra-kp-note-${esc(agId)}"></div>
    </div>`;
  }

  window.__v3ra_toggleKeeper = function(agId) {
    if(_keeperOpen.has(agId)) _keeperOpen.delete(agId); else _keeperOpen.add(agId);
    if(_keeperOpen.has(agId)) _probeKeeperCap();
    _doRenderList($('v3ra-content'));
  };

  window.__v3ra_loadKeeperAddr = async function(agId) {
    const note = $('v3ra-kp-note-'+agId);
    const _bc = bc();
    if(!_bc?.ws?.connected){ if(note) note.innerHTML='<div style="color:#f85149">UMS offline — cannot fetch custody address</div>'; return; }
    if(note) note.innerHTML='<div style="color:#9ca3af">Asking UMS server…</div>';
    try {
      const res = await _bc.ws.request('AGENT_KEEPER_ADDR', {agId});
      if(note) note.innerHTML=`<div class="v3ra-queued">💰 Custody address: <code>${esc(res.address)}</code><br>Fund with ~1500+ sats to enable mode=auto for this agent.</div>`;
    } catch(e) {
      if(note) note.innerHTML=`<div style="color:#f85149">${esc(e.message||'AGENT_CUSTODY_WIF not configured on UMS server')}</div>`;
    }
  };

  window.__v3ra_queueKeeper = async function(agId) {
    const note = $('v3ra-kp-note-'+agId);
    const condId       = ($('v3ra-kp-cond-'+agId)?.value||'').trim();
    const contractName = ($('v3ra-kp-contract-'+agId)?.value||'').trim();
    const instanceTxid = ($('v3ra-kp-instance-'+agId)?.value||'').trim();
    const method       = ($('v3ra-kp-method-'+agId)?.value||'').trim();
    const mode         = $('v3ra-kp-mode-'+agId)?.value||'notify';
    if(!condId||!contractName||!instanceTxid||!method){
      if(note) note.innerHTML='<div style="color:#f85149">condId, contractName, instanceTxid and method are required</div>';
      return;
    }
    const _bc = bc();
    if(!_bc?.outbox){ if(note) note.innerHTML='<div style="color:#f85149">Outbox not available</div>'; return; }
    const ts = Math.floor(Date.now()/1000);
    const record = `AG_KEEPER|${agId}|${condId}|${contractName}|${instanceTxid}|${method}|${mode}|${ts}`;
    const anchors = ['#AGENTS','#sccond'];
    const agAnchor = _bc.util?.addressFromHashtag?.('#ag_'+agId.slice(0,12));
    if(agAnchor) anchors.push(agAnchor);
    await _bc.outbox.addDraft?.({
      label:`Keeper: ${agId.slice(0,10)} → ${contractName}.${method}`,
      type:'tx', record, anchors, fee:'~2 sat', source:'v3-run-agent',
      step:'agent:keeper', meta:{agId, condId, contractName, instanceTxid, method, mode},
    });
    if(note) note.innerHTML=`<div class="v3ra-queued">✅ AG_KEEPER queued in Outbox (mode=${esc(mode)}).</div>`;
    window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
  };

  // ── Runtime tab (Control Room) ─────────────────────────────────────────────
  // A single window over all "server roles" of this tab: AG agents (kind:agent)
  // + bc.hosts roles of other modules (poker table-host, bookstore key-grantor,
  // mindmap anchor-watcher). Stop/Restore/Announce/Stop-on-chain — all from here.
  const KIND_ICO = { 'table-host':'🃏','table-client':'🪑','key-grantor':'🔑','anchor-watcher':'📡',agent:'🤖',service:'🛰' };

  function _hostRoles() {
    try { return (bc()?.hosts?.list?.()||[]).filter(h=>!String(h.id).startsWith('agent:')); }
    catch(_) { return []; }
  }

  function _renderHostRoles() {
    const hosts=_hostRoles();
    if(!hosts.length) return '';
    const isWif=!!bc()?.wallet?.getWif?.();
    const fmtSince=ts=>ts?new Date(ts).toLocaleTimeString():'—';
    return `<div class="v3ra-section-title" style="margin-top:18px">🛰 Host Roles (${hosts.length})</div>
    <div class="v3ra-rt-grid">
    ${hosts.map(h=>{
      const ico=KIND_ICO[h.kind]||'🛰';
      const chain=h.announced==='live'?'<span style="color:#3fb950">⛓ on-chain</span>':(h.announced?'<span style="color:#f7931a">⛓ pending</span>':'<span style="color:#6b7280">local</span>');
      const btns=[
        h.running
          ? `<button class="v3ra-btn v3ra-btn--danger" style="font-size:10px;padding:2px 8px" onclick="__v3ra_hostStop(${jsq(h.id)})">Stop</button>`
          : `<button class="v3ra-btn" style="font-size:10px;padding:2px 8px" onclick="__v3ra_hostRestore(${jsq(h.id)})">♻ Restore</button>`,
        (!h.announced&&isWif)
          ? `<button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" title="HOST_REG + 1-sat liveness-coin → #HOSTS" onclick="__v3ra_hostAnnounce(${jsq(h.id)})">⛓ Announce</button>`:'',
        (h.announced&&isWif)
          ? `<button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" title="HOST_STOP: spends the liveness-coin (atomic tombstone)" onclick="__v3ra_hostQueueStop(${jsq(h.id)})">🛑 Stop on-chain</button>`:'',
        `<button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" onclick="__v3ra_hostForget(${jsq(h.id)})">✕ Forget</button>`,
      ].filter(Boolean).join('');
      return `<div class="v3ra-rt-card">
        <div class="v3ra-rt-card-head">
          <span style="font-size:14px">${h.running?'🟢':'⚪'} ${ico}</span>
          <span class="v3ra-rt-name">${esc(h.title||h.id)}</span>
          ${btns}
        </div>
        <div class="v3ra-rt-stat-row">
          <span>${esc(h.kind)}</span><span>module: ${esc(h.module)}</span>
          <span>⚡ ${esc(h.events)} events</span><span>since ${fmtSince(h.since)}</span><span>${chain}</span>
        </div>
        ${h.detail?`<div style="font-size:11px;color:#8b949e;margin-top:4px">${esc(h.detail)}</div>`:''}
        ${h.livenessAddr?`<div style="font-size:10px;font-family:monospace;color:#6b7280;margin-top:2px" title="liveness-coin address">⛓ ${esc(h.livenessAddr)}</div>`:''}
      </div>`;
    }).join('')}
    </div>
    <div style="font-size:10px;color:#6b7280;margin-top:6px">The role lives as long as this tab is open. Need it 24/7? → create the agent with runtime=server, then «🖥 Run on my server» in My Agents (infra/agent-runner).</div>`;
  }

  function _renderRuntime() {
    const c=$('v3ra-content'); if(!c) return;
    const running=Object.values(_runtimes).filter(r=>r.status==='running');
    const hostsHtml=_renderHostRoles();
    if(!running.length){
      c.innerHTML=`<p class="v3ra-lead">What this tab does for others (a poker table, a book shop) and the servers registered to your wallet. Your agents are under <button class="v3ra-btn v3ra-btn--ghost" style="padding:3px 10px" onclick="__v3ra_setTab('list')">My agents</button></p>`+hostsHtml+_infraSection();
      _loadMyInfra();
      return;
    }
    c.innerHTML=`<div class="v3ra-section-title">🟢 Running Agents (${running.length})</div>
    <div class="v3ra-rt-grid">
    ${running.map(rt=>`
      <div class="v3ra-rt-card" id="v3ra-rt-${esc(rt.agent.agId)}">
        <div class="v3ra-rt-card-head">
          <span style="font-size:14px">${rt.status==='running'?'🟢':'🔴'}</span>
          <span class="v3ra-rt-name">${esc(rt.agent.name||rt.agent.agId)}</span>
          <button class="v3ra-btn v3ra-btn--danger" style="font-size:10px;padding:2px 8px" onclick="__v3ra_toggleRuntime(${jsq(rt.agent.agId)})">Stop</button>
        </div>
        <div class="v3ra-rt-stat-row">
          <span>⚡ ${esc(rt.stats.events)} events</span>
          <span>✅ ${esc(rt.stats.actions)} actions</span>
          ${rt.stats.errors?`<span style="color:#f85149">❌ ${esc(rt.stats.errors)} errors</span>`:''}
          <span>⏱ ${esc(rt.agent.interval)}s poll</span>
        </div>
        <div class="v3ra-rt-log" id="v3ra-rtlog-${esc(rt.agent.agId)}">
          ${rt.log.slice(0,12).map(e=>`<div class="v3ra-rt-log-entry ${esc(e.level)}">${new Date(e.ts).toLocaleTimeString()} ${esc(e.msg)}</div>`).join('')||'<div style="color:#6b7280">No events yet…</div>'}
        </div>
        <div style="margin-top:8px;display:flex;gap:6px">
          <input id="v3ra-test-url-${esc(rt.agent.agId)}" class="v3ra-input" style="font-size:11px" placeholder="Test URL or opReturn…">
          <button class="v3ra-btn v3ra-btn--ghost" style="font-size:11px;padding:4px 10px" onclick="__v3ra_testEvent(${jsq(rt.agent.agId)})">▶ Test</button>
        </div>
      </div>`).join('')}
    </div>`+hostsHtml+_infraSection();
    _loadMyInfra();
  }

  // ── My Infrastructure (Control Room → bc.net on-chain services) ─────────────
  function _infraSection() {
    const isWif=!!bc()?.wallet?.getWif?.();
    return `<div class="v3ra-section-title" style="margin-top:18px;display:flex;align-items:center;gap:8px">
        🛰 My Infrastructure
        <button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" onclick="__v3ra_infraReload()">↻</button>
        ${isWif?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" title="Generate scoped :worker: key-set for a new self-hosted service (infra/ kit)" onclick="__v3ra_infraProvision()">+ Provision</button>`:''}
      </div>
      <div id="v3ra-infra"><div style="color:#6b7280;font-size:12px">Scanning #operator anchor…</div></div>`;
  }

  async function _loadMyInfra() {
    const el=$('v3ra-infra'); if(!el) return;
    const net=bc()?.net; const me=bc()?.wallet?.getAddress?.();
    if(!net||!me){ el.innerHTML='<div style="color:#6b7280;font-size:12px">Connect a wallet to see your registered services.</div>'; return; }
    let svcs=[]; try{ svcs=await net.myServices(me); }catch(e){ el.innerHTML='<div style="color:#f85149;font-size:12px">scan failed: '+esc(e.message)+'</div>'; return; }
    _infraSvcs=svcs;
    if(!svcs.length){ el.innerHTML=`<div style="color:#6b7280;font-size:12px">No on-chain services for <span style="font-family:monospace">${esc(me.slice(0,10))}…</span>. Deploy one via <span style="font-family:monospace">infra/</span> + register.mjs, then ↻.</div>`; return; }
    const ICO={index:'🗂',node:'🔗',relay:'📡'};
    el.innerHTML=`<div class="v3ra-rt-grid">${svcs.map(s=>`
      <div class="v3ra-rt-card" id="v3ra-svc-${esc(s.id)}">
        <div class="v3ra-rt-card-head">
          <span style="font-size:14px" id="v3ra-svc-dot-${esc(s.id)}">⚪ ${ICO[s.role]||'🛰'}</span>
          <span class="v3ra-rt-name">${esc(s.label||s.id)}</span>
          <button class="v3ra-btn v3ra-btn--danger" style="font-size:10px;padding:2px 8px" title="Spend liveness-coin (kill <1s)" onclick="__v3ra_infraStop(${jsq(s.id)})">🛑 Stop</button>
        </div>
        <div class="v3ra-rt-stat-row">
          <span>${esc(s.role)}</span>
          ${s.url?`<a href="${_href(s.url)}" target="_blank" rel="noopener" style="color:#58a6ff">${esc(String(s.url).replace(/^https?:\/\//,''))} ↗</a>`:''}
          ${s.anchors?.length?`<span>${s.anchors.length} anchors</span>`:''}
          ${s.expiresAt?`<span>exp ${new Date(s.expiresAt*1000).toLocaleDateString()}</span>`:''}
          <span id="v3ra-svc-stat-${esc(s.id)}" style="color:#6b7280">checking…</span>
        </div>
        ${s.role==='index'?`<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">
          <button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" onclick="__v3ra_infraWatch(${jsq(s.id)})">➕ Watch anchor</button>
          <button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" onclick="__v3ra_infraSubs(${jsq(s.id)})">👥 Subscribers</button>
          ${s.url?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" title="SPV-verify sample txids this indexer serves" onclick="__v3ra_infraVerify(${jsq(s.id)})">✓ Verify</button>`:''}
          ${s.url?`<a class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px;text-decoration:none" href="${_href(String(s.url).replace(/\/+$/,'')+'/logs')}" target="_blank">📜 Logs</a>`:''}
        </div><div id="v3ra-svc-subs-${esc(s.id)}"></div>`:''}
        <div id="v3ra-svc-agents-${esc(s.id)}"></div>
      </div>`).join('')}</div>`;
    for(const s of svcs){
      net.serviceStatus(s).then(st=>{
        const dot=$('v3ra-svc-dot-'+s.id), stat=$('v3ra-svc-stat-'+s.id);
        if(dot) dot.textContent=(st.alive?'🟢':(st.alive===false?'🔴':'⚪'))+' '+(ICO[s.role]||'🛰');
        if(stat){
          const bits=[];
          if(st.liveness!=null) bits.push('liveness '+(st.liveness?'✓':'✗'));
          if(st.ping?.alive!=null) bits.push('ping '+(st.ping.alive?('✓ '+(st.ping.latencyMs!=null?st.ping.latencyMs+'ms':'')).trim():'✗')+(st.ping.via?(' ('+st.ping.via+')'):''));
          if(st.stats?.recordCount!=null) bits.push(st.stats.recordCount+' rec');
          if(st.health?.tip) bits.push('tip '+st.health.tip);
          if(st.health?.sub?.priceSatsDay) bits.push('💰 '+st.health.sub.priceSatsDay+' sat/d');
          if(st.health?.sub?.subscribers) bits.push('👥 '+st.health.sub.subscribers+' active');
          if(st.health?.geo?.length) bits.push('📍 '+st.health.geo.join(','));
          stat.textContent=bits.join(' · ')||(st.alive===false?'unreachable':'—');
          stat.style.color=st.alive?'#3fb950':(st.alive===false?'#f85149':'#6b7280');
        }
        // Server-agent card: agent-runner /health carries per-agent runtime state
        // (AG_STATUS mirror lives on each agent's #ag_ anchor — «⛓» links there).
        const agBox=$('v3ra-svc-agents-'+s.id);
        if(agBox && st.health?.service==='agent-runner' && Array.isArray(st.health.agents)){
          const A=st.health.agents;
          const isWif=!!bc()?.wallet?.getWif?.();
          const ctl=`<div style="margin-top:5px;display:flex;gap:6px;flex-wrap:wrap">
              ${isWif?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" title="AGENT_CTRL add — signed with your wallet key, runner accepts only its OWNER_ADDR" onclick="__v3ra_runnerAssign(${jsq(s.id)})">➕ Assign agent</button>`:''}
              <button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" title="Fetch parked assisted-mode drafts into Outbox" onclick="__v3ra_runnerPull(${jsq(s.id)})">📥 Pull drafts</button>
            </div>`;
          agBox.innerHTML = A.length ? `<div style="margin-top:6px;font-size:11px;border-top:1px solid #21262d;padding-top:6px">
            <div style="color:#8b949e;margin-bottom:3px">🤖 headless agents (${A.length}) · mode=${esc(st.health.mode||'?')}</div>
            ${A.map(a=>`<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <span class="v3ra-pill ${a.status==='running'?'running':(a.status==='error'?'error':'')}">${esc(a.status)}</span>
              <span style="font-family:monospace">${esc(a.agId)}</span>
              <span style="color:#6b7280">⚡${esc(a.events)} ✅${esc(a.actions)}${a.errors?' ❌'+esc(a.errors):''}</span>
              <a href="/e/${esc(a.agId)}" onclick="event.preventDefault();try{window.__v3?.bc?.util&&window.open('https://whatsonchain.com/address/'+window.__v3.bc.util.addressFromHashtag('#ag_'+${jsq(a.agId)}.slice(0,12)),'_blank')}catch(_){}" style="color:#58a6ff" title="AG_STATUS/AG_RESULT on-chain (#ag_ anchor)">⛓</a>
              ${isWif?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:9px;padding:1px 6px" title="AGENT_CTRL remove" onclick="__v3ra_runnerRemove(${jsq(s.id)},${jsq(a.agId)})">✕</button>`:''}
            </div>`).join('')}${ctl}</div>`
          : `<div style="margin-top:6px;font-size:11px;color:#6b7280">🤖 agent-runner idle — no agents assigned${ctl}</div>`;
        }
        // Workflow-runner card: /health lists finite MM_WF runs; owner controls
        // them over UMS (WF_CTRL — same ECDSA scheme as AGENT_CTRL, ts in SECONDS).
        // Publish MM_WF from MindMap → ▶ Run → «🛰 Publish for headless run».
        if(agBox && st.health?.service==='workflow-runner' && Array.isArray(st.health.workflows)){
          const W=st.health.workflows;
          const isWif=!!bc()?.wallet?.getWif?.();
          const dry=st.health.dryRun?` <span class="v3ra-pill" title="WF_DRY_RUN=1 — enforces every budget rail but broadcasts nothing; flip in the runner's env after the first verified run">DRY_RUN</span>`:'';
          // Фаза 6.2 (mindmap-workflow-productization-plan.md) — /stats counters
          // (already fetched generically by net.serviceStatus into st.stats for
          // ANY service exposing /stats, same field core.js:2294 populates for
          // indexer recordCount — just not rendered here yet).
          const wstats=st.stats;
          const wstatLine=wstats?` <span style="color:#6b7280;font-size:10px" title="broadcasts/errors this process lifetime · shared hourly broadcast budget left (anchors+notify+WF_RUN breadcrumbs all draw from it)">📡${esc(wstats.broadcasts??0)}${wstats.errors?' ❌'+esc(wstats.errors):''} · ⏳${esc(wstats.hourBudgetLeft??'?')}/h</span>`:'';
          // FEE.3 (product-round3-contracts-fees-docs-plan.md) — WF_PAY revenue,
          // same field name (revenueSats) an indexer's own /stats already uses
          // for its SUB-based revenue, so this card doesn't need its own
          // special case beyond "is this a priced runner". Only shown once a
          // payment has actually landed (revenueSats>0) — a free runner's card
          // stays exactly as it looked before this pass.
          const wrevLine=wstats?.revenueSats?` <span style="color:#3fb950;font-size:10px" title="${esc(wstats.wfPayCount||0)} WF_PAY payment(s) verified against the chain — see recentWfPay in /stats for the raw log">💰${esc(wstats.revenueSats)} sat</span>`:'';
          const wctl=`<div style="margin-top:5px;display:flex;gap:6px;flex-wrap:wrap">
              ${isWif?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:10px;padding:2px 8px" title="WF_CTRL add — assign a published MM_WF workflow (wfId from MindMap's 🛰 publish)" onclick="__v3ra_wfAssign(${jsq(s.id)})">➕ Assign workflow</button>`:''}
            </div>`;
          const WFST={running:'running',paused:'',done:'running',failed:'error',killed:'error'};
          // P2-18 (flows-combined-review-2026-08-28, seams §8.2а) — the primary
          // row's Pause/Resume/Kill still target the primary run (legacy wire
          // form, unchanged — /health's wfView() does not expose the primary
          // run's own runId to key it on). A trigger-spawned run (Фаза 4.10,
          // w.triggeredRuns) now gets its OWN row with its OWN runId passed
          // to __v3ra_wfCtrl, instead of not appearing at all — an operator
          // looking at a workflow with several live runs previously had
          // exactly one set of controls, unavoidably ambiguous the moment
          // there was more than one run to choose between.
          const triggeredRunRow=(w,tr)=>`<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-left:14px">
              <span class="v3ra-pill ${WFST[tr.status]||''}">${esc(tr.status)}</span>
              <span style="font-family:monospace;font-size:10px" title="run ${esc(tr.runId)}${tr.triggerKey?' · trigger '+esc(tr.triggerKey):''}">🔁 ${esc(String(tr.runId).slice(0,16))}…</span>
              <span style="color:#6b7280">step ${esc(tr.stepIdx)}</span>
              ${tr.lastError?`<span style="color:#f85149" title="${esc(tr.lastError)}">⚠</span>`:''}
              ${isWif&&tr.status==='running'?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:9px;padding:1px 6px" onclick="__v3ra_wfCtrl(${jsq(s.id)},'pause',${jsq(w.wfId)},${jsq(tr.runId)})">⏸</button>`:''}
              ${isWif&&tr.status==='paused'?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:9px;padding:1px 6px" onclick="__v3ra_wfCtrl(${jsq(s.id)},'resume',${jsq(w.wfId)},${jsq(tr.runId)})">▶</button>`:''}
              ${isWif&&['running','paused'].includes(tr.status)?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:9px;padding:1px 6px" title="WF_CTRL kill (this run only)" onclick="__v3ra_wfCtrl(${jsq(s.id)},'kill',${jsq(w.wfId)},${jsq(tr.runId)})">✕</button>`:''}
            </div>`;
          agBox.innerHTML = W.length ? `<div style="margin-top:6px;font-size:11px;border-top:1px solid #21262d;padding-top:6px">
            <div style="color:#8b949e;margin-bottom:3px">🛰 workflows (${W.length})${dry}${wstatLine}</div>
            ${W.map(w=>`<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <span class="v3ra-pill ${WFST[w.status]||''}">${esc(w.status)}</span>
              <span style="font-family:monospace" title="board ${esc(w.boardId||'')}">${esc(w.wfId)}</span>
              <span style="color:#6b7280">step ${esc(w.stepIdx)}/${esc(w.steps)}</span>
              ${w.lastError?`<span style="color:#f85149" title="${esc(w.lastError)}">⚠</span>`:''}
              ${w.boardId?`<a href="/mindmap/${esc(w.boardId)}" onclick="event.preventDefault();window.__v3?.nav?.('mindmap',[${jsq(w.boardId)}])" style="color:#58a6ff" title="Open the board's Run panel">🗺</a>`:''}
              ${isWif&&w.status==='running'?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:9px;padding:1px 6px" onclick="__v3ra_wfCtrl(${jsq(s.id)},'pause',${jsq(w.wfId)})">⏸</button>`:''}
              ${isWif&&w.status==='paused'?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:9px;padding:1px 6px" onclick="__v3ra_wfCtrl(${jsq(s.id)},'resume',${jsq(w.wfId)})">▶</button>`:''}
              ${isWif&&['running','paused'].includes(w.status)?`<button class="v3ra-btn v3ra-btn--ghost" style="font-size:9px;padding:1px 6px" title="WF_CTRL kill (primary run)" onclick="__v3ra_wfCtrl(${jsq(s.id)},'kill',${jsq(w.wfId)})">✕</button>`:''}
            </div>${(w.triggeredRuns||[]).map(tr=>triggeredRunRow(w,tr)).join('')}`).join('')}${wctl}</div>`
          : `<div style="margin-top:6px;font-size:11px;color:#6b7280">🛰 workflow-runner idle — no workflows assigned${dry}${wstatLine}${wctl}</div>`;
        }
      }).catch(()=>{});
    }
  }

  window.__v3ra_infraReload = function(){ _loadMyInfra(); };
  window.__v3ra_infraStop = async function(id){
    const s=_infraSvcs.find(x=>x.id===id); if(!s) return;
    if(!(await _confirmAsync('Stop "'+(s.label||id)+'"? Spends its liveness-coin and queues a HOST_STOP draft (kills the service <1s once broadcast).'))) return;
    try{ await bc()?.net?.stopService(s); window.dispatchEvent(new CustomEvent('bc:outbox:updated')); _toast('Queued to Outbox — approve to spend the liveness-coin.'); }
    catch(e){ _toast('Stop failed: '+(e?.message||e)); }
  };
  window.__v3ra_infraWatch = async function(id){
    const s=_infraSvcs.find(x=>x.id===id); if(!s) return;
    const anchor=await _promptAsync('Anchor to watch on "'+(s.label||id)+'" (e.g. #DNS or a custom #tag):'); if(!anchor) return;
    const pay=Number((await _promptAsync('Pay the operator how many sats for this watch? (0 = free request)','0'))||0);
    try{ await bc()?.net?.watchAnchorOnService(s, anchor.trim(), 'custom', pay); window.dispatchEvent(new CustomEvent('bc:outbox:updated')); _toast('INDEXER_WATCH_ADD queued to Outbox.'); }
    catch(e){ _toast('Watch failed: '+(e?.message||e)); }
  };
  window.__v3ra_infraSubs = async function(id){
    const s=_infraSvcs.find(x=>x.id===id); if(!s) return;
    const box=$('v3ra-svc-subs-'+id); if(box) box.innerHTML='<div style="color:#6b7280;font-size:11px;margin-top:4px">loading subscribers…</div>';
    let subs=[]; try{ subs=await bc()?.net?.listSubscribers(s); }catch{}
    if(!box) return;
    const now=Math.floor(Date.now()/1000), rev=subs.reduce((a,x)=>a+(x.paySats||0),0);
    box.innerHTML=subs.length?`<div style="margin-top:6px;font-size:11px;border-top:1px solid #21262d;padding-top:6px">
      <div style="color:#8b949e;margin-bottom:3px">${subs.length} subscriber(s) · ${rev} sat revenue</div>
      ${subs.map(x=>`<div style="font-family:monospace;color:${x.expiresAt>now?'#3fb950':'#6b7280'}">${esc(String(x.subscriberAddr).slice(0,12))}… ${esc(x.tier)} ${x.expiresAt>now?'active':'expired'}${x.paySats?(' · '+esc(x.paySats)+'sat'):''}</div>`).join('')}</div>`
      :'<div style="color:#6b7280;font-size:11px;margin-top:4px">No subscribers yet.</div>';
  };
  window.__v3ra_infraVerify = async function(id){
    const s=_infraSvcs.find(x=>x.id===id); if(!s) return;
    const stat=$('v3ra-svc-stat-'+id); if(stat){ stat.textContent='SPV verifying…'; stat.style.color='#6b7280'; }
    let v; try{ v=await bc()?.net?.verifyIndexer(s); }catch(e){ v={ok:false,error:e?.message}; }
    if(stat){
      stat.textContent = v.ok ? ('✓ SPV '+v.passed+'/'+v.sampled+' verified') : (v.error ? ('⚠ '+v.error) : ('✗ SPV '+(v.passed||0)+'/'+(v.sampled||0)));
      stat.style.color = v.ok ? '#3fb950' : '#f7931a';
    }
  };
  // "Run on my server" — same provision flow as __v3ra_infraProvision, but with a
  // ready AGENT_IDS/.env block for infra/agent-runner (docs: infra/.env.example §agent-runner).
  window.__v3ra_serverRun = async function(agId){
    const _bc = bc();
    if(!_bc?.net?.provisionWorker){ _toast('bc.net not available'); return; }
    const runnerId = ((await _promptAsync('Runner id (one runner can execute several agents; keys derive as :worker:<id>):','agent-runner-1'))||'').trim();
    if(!runnerId) return;
    let p; try{ p = await _bc.net.provisionWorker(runnerId); }catch(e){ _toast('Provision failed: '+(e?.message||e)); return; }
    const env = [
      'AGENT_IDS='+agId,
      'OWNER_ADDR='+(p.operatorAddr||''),
      'AGENT_MODE=assisted',
      'MAX_SATS_PER_TX=500',
      'MAX_PER_HOUR=20',
      'RUNNER_ID='+p.id,
      'WORKER_WIF='+p.workerWif,
      'LIVENESS_ADDR='+p.livenessAddr,
    ].join('\n');
    const step = (n, t, pre) => `<div style="margin-bottom:12px"><div style="font-size:13px;margin-bottom:5px">${n}. ${t}</div>${pre ? `<pre class="v3ra-pre">${esc(pre)}</pre>` : ''}</div>`;
    const dlg = _dialog('Run on my server', step(1, 'Download the kit and unpack it: <a href="/dev/infra-kit.zip" style="color:#58a6ff">infra-kit.zip</a> · <a href="/dev#selfhost" target="_blank" style="color:#58a6ff">guide</a>')
      + step(2, 'Send a little money for fees to the runner’s own address', p.workerAddr)
      + step(3, 'Put this into <code>infra/.env</code>. The key in it belongs to the runner only, not to your wallet; keep it private. <button class="v3ra-btn v3ra-btn--ghost" style="padding:3px 10px" data-copy>Copy</button>', env)
      + step(4, 'Start it', 'docker compose --profile agent-runner up -d agent-runner')
      + step(5, 'To see it under Servers, register it', `ROLE=relay SERVICE_ID=${esc(p.id)} ANCHORS=svc:agent-runner PUBLIC_URL=https://<host> docker compose run --rm register`)
      + '<div class="v3ra-hint">AGENT_MODE=assisted: the server prepares drafts and you press Broadcast. The agent must be published on the chain first.</div>');
    dlg.querySelector('[data-copy]').onclick = async (ev) => { try { await navigator.clipboard.writeText(env); ev.target.textContent = 'Copied'; } catch { ev.target.textContent = 'Select and copy by hand'; } };
    await new Promise(r => { const t = setInterval(() => { if (!dlg.isConnected) { clearInterval(t); r(); } }, 200); });
    // Keep the on-chain self-description honest: agents created before this flow
    // carry runtimeMode=browser in AG_CONFIG — offer a config update.
    const stored = _stored();
    const ag = stored.find(a=>a.agId===agId);
    const curMode = ag?.runtimeMode || ag?.config?.runtimeMode || 'browser';
    if (curMode === 'browser' && (await _confirmAsync('Queue AG_CONFIG update (runtimeMode=server) so the on-chain config matches the new runtime?'))) {
      // resultMode carried over from the stored agent: this republishes the
      // WHOLE AG_CONFIG record, and the runner takes the newest ts as the
      // truth — dropping the field here would silently switch receipts back on
      // for an agent that had them off, at the exact moment it moves to the
      // 24/7 runner (i.e. where the extra drafts cost the most).
      await _publishAgConfig(agId, { handlerTxid: ag?.config?.handlerTxid || ag?.codeTxid || '', capabilities: ag?.config?.capabilities || [..._selectedCaps].join(','), runtimeMode: 'server', resultMode: ag?.config?.resultMode || '', schedule: ag?.config?.schedule || '' });
      if (ag) {
        ag.runtimeMode = 'server'; ag.config = { ...(ag.config||{}), runtimeMode: 'server' };
        _store(stored);
      }
      window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
    }
    // Funding as an Outbox draft (same meta.escrowOutput pattern as bc.net.subscribe)
    const fund = Number((await _promptAsync('Queue a funding payment to the runner worker address? (sats, 0 = skip)','15000'))||0);
    if (fund > 0 && _bc.outbox?.addDraft) {
      await _bc.outbox.addDraft({
        label: `Fund agent-runner worker (${fund} sats)`, type: 'tx',
        record: `WORKER_FUND|${p.id}|${agId}|${Math.floor(Date.now()/1000)}`, anchors: [],
        source: 'v3-run-agent', step: 'agent:fund',
        meta: { escrowOutput: { address: p.workerAddr, satoshis: fund } },
      });
      window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
    }
  };

  // ── Runner control over UMS (AGENT_CTRL) — signed with the owner wallet key ─
  // Same ECDSA scheme as UMS AUTH; the runner verifies signer == its OWNER_ADDR.
  async function _runnerCtrl(svc, op, agId) {
    const _bc = bc();
    if (!_bc?.ws?.connected) throw new Error('UMS offline');
    const wif = _bc.wallet?.getWif?.(); if (!wif) throw new Error('WIF wallet required');
    const SDK = _bc.util?.sdk; if (!SDK) throw new Error('BSV SDK unavailable');
    const to = svc.operatorAddr;
    if (!to) throw new Error('runner worker address unknown (WORKER_REG operator field)');
    const priv = SDK.PrivateKey.fromWif(wif);
    const ts = Math.floor(Date.now()/1000);
    const msgHash = SDK.Hash.sha256(`AGENT_CTRL|${op}|${agId||''}|${ts}`);
    const sig = SDK.ECDSA.sign(new SDK.BigNumber(msgHash), priv).toDER('hex');
    const pubKey = priv.toPublicKey().toDER('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { try{_bc.ws.offMsg(h);}catch{} reject(new Error('runner reply timeout')); }, 10000);
      const h = (m) => {
        const p = m?.payload;
        if (!p || typeof p !== 'object' || (p.type !== 'AGENT_CTRL_OK' && p.type !== 'AGENT_CTRL_ERR')) return;
        clearTimeout(timer); try{_bc.ws.offMsg(h);}catch{}
        if (p.type === 'AGENT_CTRL_OK') resolve(p); else reject(new Error(p.reason || 'ctrl error'));
      };
      _bc.ws.onMsg(h);
      _bc.ws.send(to, { type:'AGENT_CTRL', op, agId: agId||'', ts, sig, pubKey }, { hint:'agent_ctrl', timeout: 8000 })
        .catch(err => { clearTimeout(timer); try{_bc.ws.offMsg(h);}catch{} reject(err); });
    });
  }

  // Runner assisted-mode drafts → Outbox (dedup shared with the core.js UMS bridge)
  function _importRunnerDrafts(drafts) {
    const _bc = bc(); if (!_bc?.outbox?.addDraft) return 0;
    const KEY = 'bc_v3_runner_draft_seen';
    const seen = new Set(_bc.store?.getJSON?.(KEY, []) || []);
    let n = 0;
    for (const d of (drafts||[])) {
      if (d?.id && seen.has(d.id)) continue;
      const draft = _bc.runnerDraft?.(d, 'pull');          // core.js: only the words of the request, never its money fields
      if (!draft) continue;
      if (d.id) seen.add(d.id);
      _bc.outbox.addDraft(draft);
      n++;
    }
    _bc.store?.setJSON?.(KEY, [...seen].slice(-200));
    if (n) window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
    return n;
  }

  // ── Workflow-runner control over UMS (WF_CTRL) — same signing scheme ───────
  // P2-18 (flows-combined-review-2026-08-28, seams §8.2а) — this used to sign
  // and send only the legacy form (no runId), which the server addresses to
  // the PRIMARY run regardless of which one the operator meant. A workflow
  // with several live trigger-spawned runs (Фаза 4.10) gave the "Kill
  // workflow …? The run stops permanently" confirm no way to say which run —
  // mindmap.js's own run cards fixed this for its own WF_CTRL sender
  // (_sendWfCtrl) back in a42a4d4; this was the one other WF_CTRL sender in
  // the codebase still speaking only the old wire shape. Server.mjs already
  // picks the signing form by whether `p.runId` is PRESENT, not by client
  // version, so passing a runId here needs no server change.
  // P1#17 (flows-combined-review-2026-08-29, item 17/N-02) -- mindmap.js's
  // own WF_CTRL toasts already name the flow and the step (P2-26 fix,
  // 2026-08-28's review); this Infra-panel sender was the other WF_CTRL
  // caller still showing the raw wfId hash and a bare numeric stepIdx.
  // mindmap.js is not loaded in every context this panel renders in, so
  // rather than depending on its in-memory board list, this reads the SAME
  // localStorage bc.mindmap.listLocalBoards() (core.js) already exposes --
  // boards carry _headlessWfs, and each entry's `definition.steps` is the
  // compiled step list (_flowDefinition) captured at publish time.
  function _wfFlowName(wfId) {
    try {
      const boards = bc()?.mindmap?.listLocalBoards?.() || [];
      for (const b of boards) {
        const hw = (b._headlessWfs || []).find(w => w && w.wfId === wfId);
        if (hw) return (b.nodes || []).find(n => n && n.id === hw.rootNodeId)?.title || null;
      }
    } catch {}
    return null;
  }
  function _wfStepLabel(wfId, idx) {
    if (idx == null) return '';
    try {
      const boards = bc()?.mindmap?.listLocalBoards?.() || [];
      for (const b of boards) {
        const hw = (b._headlessWfs || []).find(w => w && w.wfId === wfId);
        const step = hw?.definition?.steps?.[idx];
        if (step) return step.name || step.nodeId || ('step ' + idx);
      }
    } catch {}
    return 'step ' + idx;
  }

  async function _wfRunnerCtrl(svc, op, wfId, runId) {
    const _bc = bc();
    if (!_bc?.ws?.connected) throw new Error('UMS offline');
    const wif = _bc.wallet?.getWif?.(); if (!wif) throw new Error('WIF wallet required');
    const SDK = _bc.util?.sdk; if (!SDK) throw new Error('BSV SDK unavailable');
    const to = svc.operatorAddr;
    if (!to) throw new Error('runner worker address unknown (WORKER_REG operator field)');
    const priv = SDK.PrivateKey.fromWif(wif);
    const ts = Math.floor(Date.now()/1000);
    const runScopedOp = ['pause', 'resume', 'kill', 'export'].includes(op);
    const rid = runScopedOp ? String(runId || '').trim() : '';
    const msgHash = SDK.Hash.sha256(rid
      ? `WF_CTRL|${op}|${wfId||''}|${rid}|${ts}`
      : `WF_CTRL|${op}|${wfId||''}|${ts}`);
    const sig = SDK.ECDSA.sign(new SDK.BigNumber(msgHash), priv).toDER('hex');
    const pubKey = priv.toPublicKey().toDER('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { try{_bc.ws.offMsg(h);}catch{} reject(new Error('runner reply timeout')); }, 10000);
      const h = (m) => {
        const p = m?.payload;
        if (!p || typeof p !== 'object' || (p.type !== 'WF_CTRL_OK' && p.type !== 'WF_CTRL_ERR')) return;
        clearTimeout(timer); try{_bc.ws.offMsg(h);}catch{}
        if (p.type === 'WF_CTRL_OK') resolve(p); else reject(new Error(p.reason || 'ctrl error'));
      };
      _bc.ws.onMsg(h);
      _bc.ws.send(to, { type:'WF_CTRL', op, wfId: wfId||'', ts, sig, pubKey, ...(rid ? { runId: rid } : {}) }, { hint:'wf_ctrl', timeout: 8000 })
        .catch(err => { clearTimeout(timer); try{_bc.ws.offMsg(h);}catch{} reject(err); });
    });
  }
  window.__v3ra_wfCtrl = async function(svcId, op, wfId, runId){
    const s=_infraSvcs.find(x=>x.id===svcId); if(!s) return;
    const runNote = runId ? (' — run '+String(runId).slice(0,16)+'…') : '';
    if(op==='kill' && !(await _confirmAsync('Kill workflow '+wfId+runNote+'? The run stops permanently (terminal state).'))) return;
    try {
      const r = await _wfRunnerCtrl(s, op, wfId, runId);
      const flowName = esc(_wfFlowName(wfId) || (String(wfId||'').slice(0, 16) + '…'));
      const stepPart = r.stepIdx != null ? ' · ' + esc(_wfStepLabel(wfId, r.stepIdx)) : '';
      _toast('Runner: ' + op + ' OK — ' + flowName + ' — status ' + (r.status||'?') + stepPart);
      _loadMyInfra();
    }
    catch(e){ _toast(op+' failed: '+(e?.message||e)); }
  };
  window.__v3ra_wfAssign = async function(svcId){
    const s=_infraSvcs.find(x=>x.id===svcId); if(!s) return;
    // Приложение Б.1 (marketing/plan-workflow.md) — one modal field instead
    // of a bare prompt(), via the same bc.ui.collectFormValues shell.js
    // exposes to mindmap.js's "💰 Fund budget" flow. Falls back to prompt()
    // on an older shell build without bc.ui (graceful degrade, not a hard dep).
    const label = 'Workflow id to run on "'+(s.label||svcId)+'" (from Flows ▶ Runs → 🛰 Publish & Run unattended; must be broadcast as MM_WF first)';
    const collect = bc()?.ui?.collectFormValues;
    let wfId;
    if (collect) {
      const values = await collect([{ key: 'wfId', label, type: 'text', default: 'wf_' }], '📎 Add to runner');
      if (!values) return;
      wfId = String(values.wfId || '').trim();
    } else {
      wfId = ((await _promptAsync(label+':','wf_'))||'').trim();
    }
    if(!wfId) return;
    try { await _wfRunnerCtrl(s,'add',wfId); _toast('Runner accepted '+wfId+'.'); _loadMyInfra(); }
    catch(e){ _toast('Assign failed: '+(e?.message||e)); }
  };

  window.__v3ra_runnerAssign = async function(svcId){
    const s=_infraSvcs.find(x=>x.id===svcId); if(!s) return;
    const local = _stored();
    const agId = ((await _promptAsync('Agent id to run on "'+(s.label||svcId)+'" (must exist on-chain as AG|):', local[0]?.agId||'ag_'))||'').trim();
    if(!agId) return;
    try {
      const r = await _runnerCtrl(s,'add',agId);
      _toast('Runner accepted '+agId+'.\nAgents now: '+((r.agents||[]).map(a=>a.agId+':'+a.status).join(', ')||'—'));
      _loadMyInfra();
    } catch(e){ _toast('Assign failed: '+(e?.message||e)); }
  };
  window.__v3ra_runnerRemove = async function(svcId, agId){
    const s=_infraSvcs.find(x=>x.id===svcId); if(!s) return;
    if(!(await _confirmAsync('Remove agent '+agId+' from runner "'+(s.label||svcId)+'"?'))) return;
    try { await _runnerCtrl(s,'remove',agId); _loadMyInfra(); }
    catch(e){ _toast('Remove failed: '+(e?.message||e)); }
  };
  window.__v3ra_runnerPull = async function(svcId){
    const s=_infraSvcs.find(x=>x.id===svcId); if(!s?.url) return;
    const base = String(s.url).replace(/\/+$/,'');
    const tokKey = 'bc_v3_runner_token_' + svcId;
    let token = bc()?.store?.get?.(tokKey) || '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await fetch(base + '/drafts' + (token?('?token='+encodeURIComponent(token)):''), {cache:'no-store'}).catch(()=>null);
      if (r && r.status === 401) {
        token = (await _promptAsync('Runner /drafts is token-gated (LOGS_TOKEN). Enter token:'))||'';
        if(!token) return;
        bc()?.store?.set?.(tokKey, token);
        continue;
      }
      if (!r?.ok) { _toast('Pull failed: HTTP '+(r?.status||'network')); return; }
      const data = await r.json().catch(()=>null);
      const n = _importRunnerDrafts(data?.drafts);
      _toast('Pulled '+(data?.count||0)+' draft(s) — '+n+' new queued to Outbox.');
      return;
    }
  };

  // Setup kit (indexer-ping-trust-monetization-geo-plan): one wizard that takes a
  // third party from zero → running, discoverable, EARNING indexer. Provisions
  // scoped keys in the browser (master WIF never leaves), asks the few business
  // choices (kind / anchors / geo shard / price), and emits a complete infra/.env
  // + command list. Every value can be changed later in .env — the tariff is
  // served live from /health, so repricing never needs a re-registration.
  //
  // THE wizard lives in shell.js (`__v3.netProvision`, shell.js:5466+ — form,
  // live preset dropdown, .env in a <pre> with Copy, numbered checklist, kit
  // download). This is deliberately a thin forwarder, not a second copy: the
  // other entry point is shell.js's own Network panel («⚒ Run your own — earn
  // sats», :4941).
  //
  // Audit 2026-07-25 §3.5 / open-question 6: a verbatim prompt()/alert() copy of
  // the same .env text + steps used to live here as a "standalone load" fallback.
  // run-agent.js is only ever loaded as a shell module (ML manifest → shell mounts
  // it), so that path never executed — it was dead code holding a second, silently
  // drifting copy of the .env format. Removed; if the shell really is absent, say
  // so plainly instead of emitting a possibly-stale key-set.
  window.__v3ra_infraProvision = async function(){
    if (typeof window.__v3?.netProvision === 'function') { window.__v3.netProvision('indexer'); return; }
    _toast('Provisioning wizard unavailable — run-agent is running without the BitClaw shell.\n\nOpen Control Room from the normal app (1bitclaw.com → 🛰 Control Room) and press "+ Provision" there.');
  };

  // ── Control Room host-role handlers ────────────────────────────────────────
  window.__v3ra_hostStop = async function(id){ try{ await bc()?.hosts?.stop?.(id,{}); }catch(_){} _render(); };
  window.__v3ra_hostForget = async function(id){ try{ await bc()?.hosts?.stop?.(id,{forget:true}); }catch(_){} _render(); };
  window.__v3ra_hostRestore = async function(id){
    try{ await bc()?.hosts?.restore?.(id); }
    catch(e){ console.warn('[control-room] restore failed', id, e); }
    _render();
  };
  window.__v3ra_hostAnnounce = async function(id){
    try{ await bc()?.hosts?.announce?.(id); window.dispatchEvent(new CustomEvent('bc:outbox:updated')); }
    catch(e){ console.warn('[control-room] announce failed', id, e); }
    _render();
  };
  window.__v3ra_hostQueueStop = async function(id){
    try{ await bc()?.hosts?.queueStop?.(id,'control-room'); window.dispatchEvent(new CustomEvent('bc:outbox:updated')); }
    catch(e){ console.warn('[control-room] queueStop failed', id, e); }
    _render();
  };

  // ── Global handlers ────────────────────────────────────────────────────────
  window.__v3ra_toggleFilter = _toggleFilter;
  window.__v3ra_toggleCap    = _toggleCap;
  window.__v3ra_setHandlerMode = _setHandlerMode;
  window.__v3ra_setTab       = function(tab) { if (tab !== 'new') _editing = null; _tab=tab; _render(); };

  // Into the local list: a new entry on top, an edited one in place.
  function _keep(def) {
    const list = _stored(), i = list.findIndex(a => a.agId === def.agId);
    if (i >= 0) list[i] = { ...list[i], ...def }; else list.unshift({ ...def, createdAt: Date.now() });
    _store(list);
    _agents = list;
  }

  // Publishing: AG| (what it is) and AG_CONFIG| (settings). A script goes first, as a record of its own (CD|), because the settings name it by
  // its transaction id, and that exists only after it is sent: the other two are put into the Outbox by _publishRest() at that moment,
  // wherever in the site the person is, also after a reload.
  const PUB_KEY = 'bc_v3_agent_publish';
  const _pubs = () => { try { return JSON.parse(localStorage.getItem(PUB_KEY) || '[]'); } catch { return []; } };
  const _setPubs = l => l.length ? localStorage.setItem(PUB_KEY, JSON.stringify(l.slice(0, 10))) : localStorage.removeItem(PUB_KEY);
  const _sum = t => { let n = 0; for (let i = 0; i < t.length; i++) n = (n * 31 + t.charCodeAt(i)) | 0; return t.length + ':' + n; };
  async function _queueRecords(agId, def, handlerTxid, isUpdate) {
    let core; try { core = await _core(); } catch { core = null; }
    const field = core?.field || (s => String(s ?? '').replace(/[\r\n]+/g,' ').replace(/\|/g,'¦'));
    const { name, interval, filters, runtimeMode, config } = def;
    const record = `AG|${agId}||${field(name)}|${field(def.instruction)}|${field(filters)}|${interval}|${runtimeMode}`;
    await bc().outbox.addDraft?.({
      label:`${isUpdate ? 'Update' : 'Create'} agent: ${name}`, type:'tx', record,
      anchors:['#AGENTS','#'+agId], fee:'~2 sat', source:'v3-run-agent',
      step:'agent:create', meta:{agId, name, interval, filters, runtimeMode},
    });
    await _publishAgConfig(agId, { ...config, handlerTxid });
  }
  async function _publishRest() {
    const all = _pubs(); if (!all.length) return;
    const sent = id => (bc()?.txHistory?.list?.() || []).find(h => h.id === id && h.txid && h.status !== 'failed')?.txid;
    for (const p of all) {
      const txid = sent(p.draftId); if (!txid) continue;
      _setPubs(_pubs().filter(x => x.draftId !== p.draftId));          // first: a second event must not queue it twice
      const list = _stored(), a = list.find(x => x.agId === p.agId); if (!a) continue;
      a.codeTxid = txid; a.codeSum = p.sum; _store(list); _agents = list;
      await _queueRecords(p.agId, a, txid, p.isUpdate);
      _toast(`The script of “${a.name}” is on the chain. Two more records are in the Outbox: the agent itself and its settings.`, 8000);
      window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
    }
  }
  window.addEventListener('bc:txhistory:updated', () => { _publishRest().catch(e => console.warn('[run-agent] publish', e)); });

  window.__v3ra_queueAgent = async function() {
    const _bc = bc();
    let def; try {
      def = _readForm(true);
      if (new TextEncoder().encode(def.config.handlerCode).length > 90000) throw new Error('The script is too long for one record (90 KB).');
      if (!_bc?.outbox) throw new Error('Outbox not available');
    } catch (e) { _note(e.message, true); return; }
    // A temporary id never goes on the chain; an agent that has a real one keeps it, so publishing again edits it.
    const old = _editing, code = def.config.handlerCode;
    const agId = old && !old.agId.startsWith('ag_tmp_') ? old.agId : 'ag_' + Date.now().toString(36);
    if (old && old.agId !== agId && def.config.payMax) def.config.purse = _purseName(old);
    await _createAgentPolicy(agId, def.approval !== 'auto');
    if (old && old.agId !== agId) { _stopRuntime(old.agId); _forget(old.agId); }
    _keep({ agId, ...(old && old.agId !== agId ? { codeTxid: old.codeTxid, codeSum: old.codeSum } : {}), ...def, status:'queued' });
    const same = code && old?.codeTxid && old.codeSum === _sum(code) ? old.codeTxid : '';
    if (code && !same) {
      const draftId = `agc_${agId}_${Date.now().toString(36)}`;
      _setPubs([{ agId, draftId, sum: _sum(code), isUpdate: !!old?.txid }, ..._pubs().filter(p => p.agId !== agId)]);
      await _bc.outbox.addDraft({ id: draftId, label: `Script of the agent: ${def.name}`, type: 'tx', record: `CD|${agId}|1|1|${code}`, anchors: ['#MODULES', '#' + agId], source: 'v3-run-agent', step: 'agent:script', meta: { agId, moduleId: agId } });
      _note(`Step 1 of 2: the script of “${def.name}” is in the Outbox. Press Broadcast there; after that the agent itself appears there too.`);
    } else {
      await _queueRecords(agId, def, def.config.handlerTxid || same, !!old?.txid);
      _note(`“${def.name}” is in the Outbox as two records. Press Broadcast there, then start it in My agents.`);
    }
    _editing = null; _prefill = null;
    if($('v3ra-name')) $('v3ra-name').value='';
    if($('v3ra-instr')) $('v3ra-instr').value='';
    window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
  };

  window.__v3ra_quickStart = async function() {
    let def; try { def = _readForm(false); } catch (e) { _note(e.message, true); return; }
    const agId = _editing?.agId || 'ag_tmp_' + Date.now().toString(36);
    if (/notify/.test(def.config.capabilities) && window.Notification?.permission === 'default') { try { Notification.requestPermission().catch(()=>{}); } catch {} }
    if (_runtimes[agId]) _stopRuntime(agId);
    const agent = { ...(_editing || {}), agId, ...def };
    _keep(agent);
    await _createAgentPolicy(agId, def.approval !== 'auto').catch(()=>{});
    _editing = null; _prefill = null; _tpl = null;
    _tab='list'; _render();
    await __v3ra_startRuntime(agent);
    _render();
  };

  let _paint = 0;
  async function __v3ra_startRuntime(agentDef) {
    if(['running','starting'].includes(_runtimes[agentDef.agId]?.status)) return;
    const rt = new AgentRuntime(agentDef, bc());
    rt._onUpdate = () => {
      // Update the card in My Agents
      if(_tab==='list' && $('v3ra-card-'+agentDef.agId)) { clearTimeout(_paint); _paint = setTimeout(() => { if (_tab==='list') _doRenderList($('v3ra-content')); }, 150); }
      // Update runtime tab log
      const logEl = $('v3ra-rtlog-'+agentDef.agId);
      if(logEl && _tab==='runtime') {
        logEl.innerHTML = rt.log.slice(0,12).map(e=>`<div class="v3ra-rt-log-entry ${esc(e.level)}">${new Date(e.ts).toLocaleTimeString()} ${esc(e.msg)}</div>`).join('') || '<div style="color:#6b7280">No events yet…</div>';
      }
    };
    _runtimes[agentDef.agId] = rt;
    await rt.start();
    if (rt.status !== 'running') return;          // the reason is on the card; a dead agent is not a host role
    // bc.hosts: an agent is just another host-role kind — visible in Control
    // Room, survives unmount, restored via the shell's restore banner
    try{
      bc()?.hosts?.register?.({
        id:'agent:'+agentDef.agId, module:'run-agent', kind:'agent', agId:agentDef.agId,
        title:'🤖 '+(agentDef.name||agentDef.agId),
        status: () => ({ running: rt.status==='running',
          detail:`${rt.stats.events} events · ${rt.stats.actions} actions${rt.stats.errors?' · '+rt.stats.errors+' err':''}` }),
        stop:    () => { try{rt.stop();}catch{} delete _runtimes[agentDef.agId]; },
        persist: () => agentDef,
      });
    }catch(_){}
  }

  function _stopRuntime(agId) {
    const rt = _runtimes[agId];
    if(rt) { try{rt.stop();}catch{} delete _runtimes[agId]; }
    try{ bc()?.hosts?.unregister?.('agent:'+agId, {forget:true}); }catch(_){}
  }
  function _forget(agId) {
    _store(_stored().filter(a=>a.agId!==agId));
    _agents = _agents.filter(a=>a.agId!==agId);
    localStorage.removeItem(RUN_KEY(agId));
    _createAgentPolicy(agId, true).catch(()=>{});      // its permission to publish by itself goes with it
  }

  // BUG #13 fix: there was previously no way to remove an agent from "My
  // Agents" at all — entries in bc_v3_my_agents were only ever appended
  // (capped to the 50 most recent), never deleted by user action, so every
  // agent ever created (including throwaway test ones) piled up forever.
  // This stops any live runtime first (same teardown _stopRuntime already
  // does for the Stop button), then removes the localStorage record and
  // re-renders. Does not touch the on-chain AG/AG_CONFIG records themselves
  // (those are immutable once broadcast) — this only forgets the local
  // "My Agents" bookkeeping entry, same scope as e.g. removing a bookmark.
  window.__v3ra_deleteAgent = async function(agId) {
    const agent = _agents.find(a=>a.agId===agId) || _stored().find(a=>a.agId===agId);
    const label = agent?.name || agId;
    if (/pay_fetch/.test(agent?.config?.capabilities || '')) {
      const b = await bc()?.pay?.agentBalance?.(_purseName(agent)).catch(() => null);
      if (b?.pending) { _toast('Its last payment is still on the way. Try again in a minute, so that no change is left in its purse.'); return; }
      if (!b && !(await _confirmAsync(`The purse of "${label}" could not be read. If there is money in it, it stays there and is hard to find after this. Delete anyway?`))) return;
      if (b?.sats > 0) { _toast(`Its purse still holds ${b.sats} sats. Take them back first: More → Purse.`); return; }
    }
    if (!(await _confirmAsync(agent?.txid ? `Delete "${label}"?\n\nIt stops in this browser and loses its permission to publish by itself. Its record on the chain stays, so it will still be listed here as published. A copy on your server has to be removed there.` : `Delete "${label}"? It stops, and its permission to publish by itself goes with it.`))) return;
    _stopRuntime(agId);
    _forget(agId);
    if (_tab==='list') _doRenderList($('v3ra-content'));
    else _render();
    _toast(`"${label}" removed from My Agents.`);
  };

  window.__v3ra_toggleRuntime = async function(agId) {
    const rt = _runtimes[agId];
    if(rt?.status==='running'||rt?.status==='starting') { _stopRuntime(agId); _render(); return; }
    let agent = _agents.find(a=>a.agId===agId) || _stored().find(a=>a.agId===agId);
    if(!agent) return;
    if (agent.fromChain && !agent.config) {
      try { agent = { ...agent, approval: 'ask', config: await _chainConfig(agId) }; delete agent.fromChain; _keep(agent); }
      catch (e) { _toast('Could not read the settings of this agent from the chain: ' + (e?.message||e) + '\nTry again in a minute.', 8000); return; }
    }
    // server-mode agents run on the headless runner — a second browser copy in
    // auto mode would double-fire actions (double bids etc.). Ask explicitly.
    if (_hostOf(agId)?.status === 'running' && !(await _confirmAsync('This agent is already running on our server. A second copy in this tab would do everything twice. Start it anyway?'))) return;
    const rtMode = agent.runtimeMode || agent.config?.runtimeMode || '';
    if (rtMode === 'server' && !(await _confirmAsync('This agent is server-mode (runs 24/7 on your headless runner).\nAlso start a browser copy in this tab? In auto mode this can double-fire actions.'))) return;
    await __v3ra_startRuntime(agent);
    _render();
  };

  window.__v3ra_viewRuntime = function(agId) {
    const rt = _runtimes[agId], a = _agents.find(x=>x.agId===agId);
    let log = rt?.log; if (!log?.length) { try { log = JSON.parse(localStorage.getItem(RUN_KEY(agId))||'{}').log; } catch {} }
    const mode = a?.config?.runtimeMode || a?.runtimeMode || '';
    _dialog(`Log: ${a?.name || agId}`, `${log?.length ? `<div class="v3ra-rt-log" style="max-height:55vh;font-size:12px">${log.map(l=>`<div class="v3ra-rt-log-entry ${esc(l.level)}" style="overflow-wrap:anywhere">${new Date(l.ts).toLocaleString()} ${esc(l.msg)}</div>`).join('')}</div>` : '<div class="v3ra-hint">It has not run in this browser yet.</div>'}
      ${mode==='server'||mode==='hybrid' ? '<div class="v3ra-hint" style="margin-top:8px">The copy on your server keeps its own log: Servers → Logs.</div>' : ''}`);
  };

  window.__v3ra_testEvent = async function(agId) {
    const rt = _runtimes[agId];
    if(!rt||rt.status!=='running') return;
    const inputEl = $('v3ra-test-url-'+agId);
    const val = (inputEl?.value||'').trim();
    if(!val) return;
    // If it looks like a URL, fetch it; otherwise treat as opReturn
    if(val.startsWith('http')) {
      const sandbox = rt._createSandbox();
      const result = await sandbox.fetch(val).catch(e=>({status:0,body:e.message}));
      rt._log('info', `Fetch ${val}: ${result.status} (${result.body.slice(0,50)})`);
    } else {
      // Treat as opReturn test event
      await rt._handleEvent({source:'manual_test', txid:'test_'+Date.now().toString(36), opReturn:val, anchor:'', height:0, ts:Date.now()});
    }
    if(inputEl) inputEl.value='';
  };

  // ── Main render ────────────────────────────────────────────────────────────
  function _render() {
    const wrap=$('v3ra-wrap'); if(!wrap) return;
    const runCount=Object.values(_runtimes).filter(r=>r.status==='running').length;
    const hostCount=_hostRoles().filter(h=>h.running).length;
    wrap.innerHTML=`
      <div class="v3ra-tabs">
        <button class="v3ra-tab${_tab==='new'?' v3ra-tab--active':''}" onclick="__v3ra_setTab('new')">${_editing?'Edit agent':'New agent'}</button>
        <button class="v3ra-tab${_tab==='list'?' v3ra-tab--active':''}" onclick="__v3ra_setTab('list')">My agents${runCount?` (${runCount} running)`:''}</button>
        <button class="v3ra-tab${_tab==='runtime'?' v3ra-tab--active':''}" onclick="__v3ra_setTab('runtime')">Servers${hostCount?` (${hostCount})`:''}</button>
      </div>
      <div id="v3ra-content"></div>`;
    if(_tab==='new')         _renderNew();
    else if(_tab==='list')   _renderList();
    else if(_tab==='runtime') _renderRuntime();
  }

  // ── Module registration ────────────────────────────────────────────────────
  window.BitClawV2Modules=window.BitClawV2Modules||{};
  window.BitClawV2Modules['run-agent'] = {
    meta: { title:'Run Agent', icon:'🤖', color:'#10b981', version:'3.1.1',
      description:'Agents: rule-based, scripted, UMS-driven — browser tab or 24/7 headless runner' , soul: "# Run Agent Soul — run-agent.js\n\n**Module:** `deploy/modules/run-agent.js`  \n**ML manifest key:** `run-agent`  \n**Headless pair:** `infra/agent-runner/server.mjs`\n\n## Concept\n\nCreating and managing AG agents. An agent is an on-chain declaration executed\nin this tab (AgentRuntime), 24/7 on a headless runner (infra/agent-runner), or both.\n\n## Records\n\n```\nAG|agId|parentRef|name|instruction|filters|interval|mode   → #AGENTS, #<agId>\nAG_CONFIG|agId|handlerTxid|capabilities|runtimeMode|ts     → #ag_<agId12>\nAG_STATUS / AG_RESULT / AG_KEEPER                          → #ag_<agId12>\n```\nmode/runtimeMode: browser | server | hybrid (Runtime selector in New Agent).\n\n## Headless runner links\n\n- «Run on my server» (My Agents) — provision scoped keys + .env block + optional\n  AG_CONFIG update + funding draft.\n- Control Room → My Infrastructure: per-agent status from runner /health,\n  Assign/Remove via signed AGENT_CTRL over UMS (ts in SECONDS), Pull drafts →\n  assisted-mode drafts land in Outbox (dedup bc_v3_runner_draft_seen).\n- AGENT_NOTIFY/AGENT_DRAFT pushes are handled by the core.js UMS bridge.\n\n## localStorage\n\n```\nbc_v3_my_agents — created agents (+runtimeMode)\nbc_v3_runner_draft_seen / bc_v3_runner_token_<svcId>\n```\n*Last updated: 2026-07-06*\n"},

    mount(container, ctx) {
      _ctx = ctx || {bitclaw:window.__v3?.bc};
      _css();
      container.innerHTML = '<div id="v3ra-wrap"></div>';
      // Deep-link: /run-agent/hosts (or runtime/control-room) opens the Control
      // Room tab directly — that's where host roles (bc.hosts) are listed.
      var _p0 = (ctx && ctx.params && ctx.params[0]) || '';
      _tab = (_p0 === 'hosts' || _p0 === 'runtime' || _p0 === 'control-room') ? 'runtime'
           : (_p0 === 'list' || _p0 === 'my-agents') ? 'list' : 'new';
      // Prefill hand-off (Smart Contracts → 🤖 Automate) — one-shot, 15 min TTL
      try {
        const rawPre = localStorage.getItem('bc_v3_agent_prefill');
        if (rawPre) {
          localStorage.removeItem('bc_v3_agent_prefill');
          const p = JSON.parse(rawPre);
          if (p && Date.now() - (p.ts || 0) < 15 * 60 * 1000) {
            _prefill = p; _editing = null; _tpl = null; _handlerMode = 'rules';
            _tab = 'new';
            (Array.isArray(p.filters) ? p.filters : []).forEach(f => _selectedFilters.add(f));
          }
        }
      } catch {}
      _agents = _stored();
      _render();
      window.addEventListener('bc:hosts:updated', _onHostsUpdated);
    },

    unmount() {
      // With bc.hosts, agents survive unmount (visible/managed from Control
      // Room and the sidebar indicator). Without bc.hosts — old behavior:
      // stop everything, otherwise the runtime would be lost with no UI control.
      if (!bc()?.hosts) {
        Object.values(_runtimes).forEach(rt => { try{rt.stop();}catch{} });
        _runtimes = {};
      }
      window.removeEventListener('bc:hosts:updated', _onHostsUpdated);
      _prefill = null; _editing = null; _tpl = null;
      _ctx = null;
    },

    // bc.hosts restore: start the agent without a mount (saved = agentDef)
    async restoreHost(saved) {
      if (!saved?.agId) throw new Error('No saved agent definition');
      await __v3ra_startRuntime(saved);
    },
  };

  function _onHostsUpdated() {
    if(_tab==='runtime') _render();
  }

  // An agent works while you are on another page, so its message is caught here once for the whole tab (the module stays loaded), kept
  // for the My agents page, and shown as a system notification when allowed. The same message also comes back over the relay — for
  // your other devices — and is dropped here as a repeat.
  function _onAgentNotify(e) {
    const {agentId, message, stored} = e.detail || {};
    if (!message) return;
    const list = _notes(), msg = String(message).slice(0, 1500), name = _stored().find(a => a.agId === agentId)?.name || '';
    if (!stored) {                    // what came from our server is already in the list (core.js bc.agentHosting)
      if (list.some(n => n.agId === agentId && n.msg === msg && Date.now() - n.ts < 15000)) return;
      list.unshift({ agId: agentId, name, msg, ts: Date.now() });
      try { localStorage.setItem(NOTES_KEY, JSON.stringify(list.slice(0, 50))); } catch {}
    }
    try { if (document.hidden && window.Notification?.permission === 'granted') new Notification(name || '1BitClaw agent', { body: msg, tag: agentId }); } catch {}
    if (!(_root() && _tab === 'list')) _toast(`🤖 ${name ? name + ': ' : ''}${msg.length > 220 ? msg.slice(0, 220) + '…' : msg}`, 7000);
    else _doRenderList($('v3ra-content'));
  }
  const _root = () => $('v3ra-wrap');
  window.addEventListener('bc:agent:notify', _onAgentNotify);

  // Expose AgentRuntime for tests
  window._AgentRuntime = AgentRuntime;

  // MCP opt-in (infra/mcp/ui-capabilities.mjs, round-6): the "New Agent" queue
  // form is this module's DEFAULT tab — queueAgent() reads the fields below
  // and stops at Outbox drafts (AG| + AG_CONFIG| + the policy auto-rule, all
  // via bc().outbox.addDraft — verified by body; nothing broadcasts).
  // DELIBERATELY EXCLUDED: quickStart / toggleRuntime / viewRuntime (start
  // live in-browser agent runtimes), deleteAgent, hostStop / hostForget /
  // infraStop / infraProvision / infraReload / runnerRemove / runnerAssign /
  // wfCtrl / queueKeeper / serverRun / hostAnnounce / hostRestore —
  // infrastructure, run-control or destructive, needs-explicit-confirm only
  // (plan §10.8).
  window.BitClawV2Modules['run-agent'].mcpFields = {
    name: '#v3ra-name',
    // Meaning depends on setHandlerMode (default 'rules'): JSON-rule array /
    // keyword text in 'rules' mode, raw `function handler(event, sandbox){…}`
    // source in 'script' mode — see mcpActions.queueAgent below.
    instruction: '#v3ra-instr',
    interval: '#v3ra-interval',
    handlerTxid: '#v3ra-handler-txid',
    runtimeMode: '#v3ra-runtime-mode',
    // 'on' (default) | 'off' — whether each queued action also gets an
    // AG_RESULT| receipt draft. A <select>, so set_field drives it the same
    // way it drives interval/runtimeMode.
    agResult: '#v3ra-ag-result',
    // A clock agent (no filters) at a set time: interval 'at' + HH:MM + days ('' | 'mon,tue,wed,thu,fri' | 'mon' …).
    scheduleTime: '#v3ra-time', scheduleDays: '#v3ra-days',
  };
  window.BitClawV2Modules['run-agent'].mcpActions = {
    // Publishes AG| + AG_CONFIG| Outbox drafts (nothing broadcasts). In
    // 'script' mode the first draft is the script itself (CD|): AG_CONFIG
    // names it by transaction id, so the other two drafts appear by
    // themselves once the person has sent it. quickStart is not in this
    // registry: it starts a live runtime instead of stopping at a draft.
    queueAgent: '__v3ra_queueAgent',
    // toggleFilter is the ONE control a TIME-driven agent needs and could not
    // reach. Filters are chips, not an input, so mcpFields cannot express them
    // — and the New Agent form starts with #MARKET and #TASKBOARD selected. An
    // agent that should run on its INTERVAL rather than on chain traffic must
    // have NO filters at all (AgentRuntime._poll: no filters = the interval
    // itself is the event), which meant "deselect the two default chips" —
    // impossible through set_field, so the whole class of "every N minutes,
    // fetch something and publish it" agents was unauthorable over MCP.
    //
    // Plain-string form (not [path, ...defaults]): the tag is a RUNTIME
    // argument the model supplies via click_action's `args`, e.g.
    //   {module:'run-agent', action:'toggleFilter', args:['#MARKET']}
    // It toggles, so calling it twice for the same tag puts the chip back —
    // read the chips first (open_context / the rendered view) rather than
    // firing it blind.
    toggleFilter: '__v3ra_toggleFilter',
    // Capability chips, same shape and same reason: 'fetch_url' is what an
    // internet-reading agent declares in its AG_CONFIG, and it is NOT one of
    // the three defaults (bid_task/send_bt/notify).
    toggleCap: '__v3ra_toggleCap',
    // 2026-09-06 — Instruction's placeholder always advertised "OR inline JS"
    // but nothing ever wired a pasted script to handlerCode (see the file
    // header note by _handlerMode); the textarea silently fell through to
    // the JSON/keyword rule parser instead. Unlike toggleFilter/toggleCap
    // this is NOT a flip-toggle — args:['script'] is idempotent, calling it
    // twice stays in script mode — so it's safe to fire without reading
    // state first. args:['rules'|'script'], default 'rules'.
    setHandlerMode: '__v3ra_setHandlerMode',
  };
})();
