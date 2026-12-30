/**
 * BitClaw v2 — Agent Runtime
 * Provides window.AgentRuntime
 * AG2 schema · local state · polling · cursor · dedup · policy · logs · health
 * Sprint B+: action planner · TR2 · AA2 · TS2 · TC2 · AS2 · AP2 · lifecycle statuses
 */
(function () {
  'use strict';

  const WOC = 'https://api.whatsonchain.com/v1/bsv/main';
  const P   = 'bc_v2_agent_';
  const MAX_LOG = 150;
  const HISTORY_SCAN_LIMIT = 20;

  /* ── Storage ─────────────────────────────────────────────────────────── */
  const S = {
    get(id, key, def = null) {
      try { return JSON.parse(localStorage.getItem(P + key + '_' + id)) ?? def; } catch { return def; }
    },
    set(id, key, val) {
      try { localStorage.setItem(P + key + '_' + id, JSON.stringify(val)); } catch {}
    },
    del(id, key) {
      try { localStorage.removeItem(P + key + '_' + id); } catch {}
    },
  };

  /* ── Slug helper ─────────────────────────────────────────────────────── */
  function _slug(id, max = 20) {
    return (id || '').replace(/[^a-zA-Z0-9_]/g, '_').slice(0, max);
  }

  /* ── AG2 Schema Builder ──────────────────────────────────────────────── */
  function buildAG2(cfg) {
    const now = Date.now();
    const id  = cfg.id || ('ag2_' + now.toString(36));
    return {
      version:    2,
      agent_type: cfg.template   || 'watcher',
      role:       cfg.role       || 'assistant',
      name:       cfg.name       || 'Agent',
      visibility: cfg.visibility || 'public',
      identity: {
        owner_addr:        cfg.owner_addr        || '',
        agent_addr:        cfg.agent_addr        || cfg.owner_addr || '',
        inbox_addr:        cfg.inbox_addr        || cfg.owner_addr || '',
        parent_agent_id:   cfg.parent_agent_id   || null,
        child_key_ref:    'ag/' + id,
        linked_profile_id: cfg.linked_profile_id || null,
      },
      capability: {
        categories:             cfg.categories    || [],
        languages:              cfg.languages     || ['en'],
        // Include AA2 so assigned work can progress into TS2 submissions.
        supported_record_types: cfg.input_records || ['TK2', 'TK', 'TR2', 'AA2', 'TS2'],
        input_sources: {
          records:       cfg.input_records   || ['TK2', 'TK', 'TR2', 'AA2', 'TS2'],
          tags:          cfg.tags            || ['#TASKBOARD'],
          geohash_scope: cfg.geohash_scope   || [],
          inbox:         cfg.inbox_watch     || false,
          interval_sec:  cfg.interval_sec    || 60,
        },
        output_modes: {
          notify_only:     cfg.mode === 'manual',
          draft_only:      cfg.mode === 'manual' || cfg.mode === 'assisted',
          message_allowed: cfg.mode !== 'manual',
          publish_allowed: cfg.mode === 'auto',
        },
      },
      policy: {
        approval_mode: cfg.mode || 'assisted',
        allow_without_approval: ['read', 'filter', 'rank', 'cache'],
        approval_required: [
          'send_message', 'publish_record', 'assignment', 'proof',
          'sign_tx', 'spend_funds', 'release_secret',
        ],
        emit_as2: cfg.emit_as2 || false,
        emit_ap2: cfg.emit_ap2 || false,
        deny: {
          anchors: [], recipient_addrs: [],
          outside_geohash_scope: false,
          budget_sats_gt: cfg.budget_sats_gt || 100000,
        },
        limits: {
          max_fee_per_tx_sats:          cfg.max_fee            || 1500,
          max_daily_spend_sats:          0,
          max_pending_drafts:            cfg.max_pending_drafts || 20,
          max_auto_approved_amount_sats: 0,
        },
      },
      runtime: {
        mode:           cfg.mode || 'assisted',
        status:         'published',
        max_concurrency: 1,
        polling: {
          interval_sec:     cfg.interval_sec || 60,
          cursor_strategy:  'per_channel',
          dedup_window_sec:  86400,
        },
      },
      proof: {
        strategy: 'local_plus_selective_onchain',
        publish_public_proofs: false,
      },
      linked_app: {
        app_id:        cfg.linked_app_id || null,
        manifest_txid: cfg.manifest_txid || null,
        routes:        [],
        singleton:     false,
      },
      pricing:    { model: 'free', price_range_sats: null },
      created_at: now,
    };
  }

  /* ── Policy Engine ───────────────────────────────────────────────────── */
  // action.type: 'read' | 'send_message' | 'publish_record' | 'assignment' | 'proof'
  function evaluatePolicy(schema, action) {
    const pol  = schema.policy  || {};
    const mode = schema.runtime?.mode || 'assisted';
    if ((pol.allow_without_approval || []).includes(action.type)) return 'allow';
    if (pol.deny?.budget_sats_gt && (action.sats || 0) > pol.deny.budget_sats_gt) return 'deny';
    if ((pol.approval_required || []).includes(action.type)) {
      if (mode === 'auto') return 'allow';
      if (mode === 'semi_auto' && action.type === 'send_message') return 'allow';
      return 'draft';
    }
    return 'allow';
  }

  /* ── OP_RETURN Parser ────────────────────────────────────────────────── */
  const VALID_TYPES = [
    'TK2','TK','AG2','AG','PF',
    'TR2','TS2','TC2','AA2','AS2','AP2','AM2',
    'APP_INIT',
  ];

  function parseOpReturn(tx) {
    for (const vout of tx.vout || []) {
      if (vout.value !== 0) continue;
      const asm = vout.scriptPubKey?.asm || '';
      if (!asm.includes('OP_RETURN')) continue;
      const parts = asm.split(' ');
      const idx   = parts.lastIndexOf('OP_RETURN');
      const hexes = parts.slice(idx + 1).filter(p => /^[0-9a-fA-F]+$/.test(p) && p.length % 2 === 0);
      if (!hexes.length) continue;
      try {
        const bytes   = new Uint8Array(hexes.join('').match(/.{1,2}/g).map(b => parseInt(b, 16)));
        const decoded = new TextDecoder().decode(bytes);
        if (!decoded.includes('|')) continue;
        const p1   = decoded.indexOf('|');
        const type = decoded.slice(0, p1);
        if (!VALID_TYPES.includes(type)) continue;
        const rest = decoded.slice(p1 + 1);
        const p2   = rest.indexOf('|');
        const id   = p2 >= 0 ? rest.slice(0, p2) : rest;
        const raw  = p2 >= 0 ? rest.slice(p2 + 1) : '';
        let data   = null;
        try { data = JSON.parse(raw); } catch {}
        return { type, id, raw: decoded, data: data || { _raw: raw } };
      } catch {}
    }
    return null;
  }

  /* ── Runtime Class ───────────────────────────────────────────────────── */
  class Runtime {
    constructor(id, schema) {
      this.id       = id;
      this.schema   = schema;
      this._running = false;
      this._paused  = false;
      this._timer   = null;
      this._bc      = null;
    }

    /* Logs */
    log(level, msg, meta = null) {
      const entries = S.get(this.id, 'log', []);
      entries.unshift({ t: Date.now(), level, msg, meta });
      if (entries.length > MAX_LOG) entries.length = MAX_LOG;
      S.set(this.id, 'log', entries);
      window.dispatchEvent(new CustomEvent('bc:agent:log', { detail: { agentId: this.id } }));
    }
    getLogs()   { return S.get(this.id, 'log', []); }
    clearLogs() { S.set(this.id, 'log', []); }

    /* Health */
    getHealth() {
      return S.get(this.id, 'health', {
        status: 'idle', records_scanned: 0, actions_proposed: 0,
        approvals_pending: 0, errors: 0, last_check_at: null, last_error: null,
      });
    }
    _patchHealth(patch) {
      S.set(this.id, 'health', Object.assign(this.getHealth(), patch));
      window.dispatchEvent(new CustomEvent('bc:agent:health', { detail: { agentId: this.id } }));
    }

    /* Cursor / Dedup */
    getCursors()        { return S.get(this.id, 'cursor', {}); }
    _setCursor(ch, val) { const c = this.getCursors(); c[ch] = val; S.set(this.id, 'cursor', c); }

    _deduped(txid) {
      const d   = S.get(this.id, 'dedup', {});
      const win = (this.schema.runtime?.polling?.dedup_window_sec || 86400) * 1000;
      const now = Date.now();
      for (const k of Object.keys(d)) if (now - d[k] > win) delete d[k];
      if (d[txid]) { S.set(this.id, 'dedup', d); return true; }
      d[txid] = now; S.set(this.id, 'dedup', d); return false;
    }

    /* Control */
    start(bc) {
      if (this._running && !this._paused) return;
      this._bc = bc; this._running = true; this._paused = false;
      this._persist({ running: true, paused: false });
      this._patchHealth({ status: 'watching' });
      this.log('info', 'Agent started');
      this._scheduleNext(true);
    }
    pause() {
      this._paused = true; clearTimeout(this._timer);
      this._persist({ paused: true }); this._patchHealth({ status: 'paused' });
      this.log('info', 'Agent paused');
    }
    resume() {
      if (!this._running) return;
      this._paused = false; this._persist({ paused: false });
      this._patchHealth({ status: 'watching' });
      this.log('info', 'Agent resumed'); this._scheduleNext(false);
    }
    stop() {
      this._running = false; this._paused = false;
      clearTimeout(this._timer); this._persist({ running: false, paused: false });
      this._patchHealth({ status: 'idle' }); this.log('info', 'Agent stopped');
    }
    isRunning() { return this._running && !this._paused; }
    isPaused()  { return this._paused; }

    _persist(patch) {
      S.set(this.id, 'state', Object.assign(S.get(this.id, 'state', {}), patch));
    }

    _scheduleNext(immediate = false) {
      clearTimeout(this._timer);
      if (!this._running || this._paused) return;
      const ms = immediate ? 100 : (this.schema.runtime?.polling?.interval_sec || 60) * 1000;
      this._timer = setTimeout(() => this._cycle(false), ms);
    }

    async dryRun(bc) {
      this._bc = bc;
      this.log('info', '── DRY RUN ──');
      await this._cycle(true);
    }

    /* ── Action Builders ─────────────────────────────────────────────────
     * Each returns a typed action envelope for the planner/executor.
     * ------------------------------------------------------------------- */
    _buildTR2Action(rec, txid) {
      const id = 'tr2_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
      const payload = {
        version: 2, task_id: rec.id, task_type: rec.type,
        agent_id: this.id, agent_name: this.schema.name,
        status: 'proposed',
        summary: 'Agent matched this task by category and scope.',
        created_at: Date.now(),
      };
      return {
        kind: 'draft_tr2', action_type: 'publish_record',
        source: { txid, record_type: rec.type, record_id: rec.id },
        target: { task_id: rec.id, recipient_addr: rec.data?.reply_addr || null },
        record_type: 'TR2', record_id: id, record_payload: payload,
        record: `TR2|${id}|${JSON.stringify(payload)}`,
        anchors: ['#TASKBOARD', '#tk_' + _slug(rec.id)],
        sats: 1000,
        requires_approval: true, reason: 'matched category + tag',
      };
    }

    _buildAA2Action(rec, txid) {
      const id = 'aa2_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
      const payload = {
        version: 2, task_id: rec.id,
        from_agent: this.id, to_agent: null,
        owner_addr: this.schema.identity?.owner_addr || '',
        status: 'candidate',
        note: 'Agent proposes itself as a candidate handler.',
        created_at: Date.now(),
      };
      return {
        kind: 'create_aa2', action_type: 'assignment',
        source: { txid, record_type: rec.type, record_id: rec.id },
        target: { task_id: rec.id },
        record_type: 'AA2', record_id: id, record_payload: payload,
        record: `AA2|${id}|${JSON.stringify(payload)}`,
        anchors: ['#TASKBOARD', '#tk_' + _slug(rec.id)],
        sats: (rec.data?.sats || rec.data?.reward_sats || 0) + 1000,
        requires_approval: true, reason: 'candidate self-assignment',
      };
    }

    _buildTS2Action(rec, txid) {
      const id = 'ts2_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
      const taskId = rec.data?.task_id || rec.id;
      const responseId = rec.type === 'AA2' ? (rec.data?.proposal_ref || null) : rec.id;
      const assignmentId = rec.type === 'AA2' ? rec.id : (rec.data?.assignment_id || null);
      const payload = {
        version: 2, task_id: taskId,
        response_id: responseId,
        assignment_id: assignmentId,
        agent_id: this.id,
        status: 'submitted',
        summary: 'Agent submitting result for review.',
        proof_refs: [],
        linked_app: null,
        payout_mode: 'approval_required',
        payout_ref: null,
        created_at: Date.now(),
      };
      return {
        kind: 'submit_ts2', action_type: 'publish_record',
        source: { txid, record_type: rec.type, record_id: rec.id },
        target: { task_id: taskId },
        record_type: 'TS2', record_id: id, record_payload: payload,
        record: `TS2|${id}|${JSON.stringify(payload)}`,
        anchors: ['#TASKBOARD', '#tk_' + _slug(taskId)],
        sats: 1000,
        requires_approval: true, reason: 'work submission — approval required',
      };
    }

    _buildTC2Action(rec, txid) {
      // Source is TS2
      const id = 'tc2_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
      const taskId = rec.data?.task_id || rec.id;
      const payload = {
        version: 2, task_id: taskId,
        submission_id: rec.id,     // TS2 id
        status: 'completed',
        resolution: 'accepted',
        payout_mode: 'approval_required',
        payout_ref: null,
        requires_payment_approval: true,
        created_at: Date.now(),
      };
      return {
        kind: 'close_tc2', action_type: 'publish_record',
        source: { txid, record_type: rec.type, record_id: rec.id },
        target: { task_id: taskId },
        record_type: 'TC2', record_id: id, record_payload: payload,
        record: `TC2|${id}|${JSON.stringify(payload)}`,
        anchors: ['#TASKBOARD', '#tk_' + _slug(taskId)],
        sats: (rec.data?.sats || rec.data?.reward_sats || 0) + 1000,
        requires_approval: true, reason: 'task completion — approval required',
      };
    }

    _buildAS2Action(stats) {
      const id = 'as2_' + Date.now().toString(36);
      const payload = {
        version: 2, agent_id: this.id, status: 'watching',
        last_check_at: Date.now(),
        records_scanned: stats.scanned || 0,
        actions_proposed: stats.proposed || 0,
        errors: stats.errs || 0,
      };
      return {
        kind: 'emit_as2', action_type: 'proof',
        source: { txid: null, record_type: 'AS2', record_id: id },
        record_type: 'AS2', record_id: id, record_payload: payload,
        record: `AS2|${id}|${JSON.stringify(payload)}`,
        anchors: ['#AGENTS', '#ag_' + _slug(this.id)],
        requires_approval: false, reason: 'status snapshot',
      };
    }

    _buildAM2Action(msgType, opts = {}) {
      const id = 'am2_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
      const payload = {
        version: 2, id,
        message_type: msgType,
        from_agent: this.id,
        to_agent: opts.to_agent || null,
        task_id: opts.task_id || null,
        response_id: opts.response_id || null,
        assignment_id: opts.assignment_id || null,
        status: opts.status || 'open',
        summary: opts.summary || '',
        created_at: Date.now(),
      };
      const anchors = ['#AGENTS', '#ag_' + _slug(this.id)];
      if (opts.to_agent) anchors.push('#ag_' + _slug(opts.to_agent));
      if (opts.task_id) anchors.push('#tk_' + _slug(opts.task_id), '#TASKBOARD');
      return {
        kind: 'send_am2', action_type: 'coordination',
        source: opts.source || null,
        record_type: 'AM2', record_id: id, record_payload: payload,
        record: `AM2|${id}|${JSON.stringify(payload)}`,
        anchors,
        requires_approval: true, reason: 'agent coordination — approval required',
      };
    }

    _buildAP2Action(sourceAction) {
      const id = 'ap2_' + Date.now().toString(36);
      const payload = {
        version: 2, agent_id: this.id,
        event: 'draft_created',
        source_txid: sourceAction.source?.txid || null,
        record_type: sourceAction.record_type,
        record_id: sourceAction.record_id,
        created_at: Date.now(),
      };
      return {
        kind: 'emit_ap2', action_type: 'proof',
        source: sourceAction.source,
        record_type: 'AP2', record_id: id, record_payload: payload,
        record: `AP2|${id}|${JSON.stringify(payload)}`,
        anchors: ['#AGENTS', '#ag_' + _slug(this.id)],
        requires_approval: false, reason: 'proof of action taken',
      };
    }

    /* ── Action Planner ──────────────────────────────────────────────────
     * Returns ordered action envelopes for a matched record.
     * TK2/TK → TR2 + AA2
     * AA2 (assigned to self) → TS2 submission
     * TS2 (own) → TC2 completion
     * AS2/AP2 optional by policy
     * ------------------------------------------------------------------- */
    _planActions(rec, txid) {
      const cap = this.schema.capability?.output_modes || {};
      const pol = this.schema.policy || {};
      const actions = [];

      // Task posts → response + candidate assignment
      if (['TK2', 'TK'].includes(rec.type)) {
        actions.push(this._buildTR2Action(rec, txid));
        if (!cap.notify_only) actions.push(this._buildAA2Action(rec, txid));
      }

      // Owner assignment addressed to this agent → plan TS2 work submission.
      if (rec.type === 'AA2' && (rec.data?.from_agent === this.id || rec.data?.to_agent === this.id) && rec.data?.status === 'assigned') {
        actions.push(this._buildTS2Action(rec, txid));
      }

      // Agent's own TS2 → plan TC2 (completion, approval-gated)
      if (rec.type === 'TS2' && rec.data?.agent_id === this.id) {
        actions.push(this._buildTC2Action(rec, txid));
      }

      // AM2 — incoming coordination messages addressed to this agent
      if (rec.type === 'AM2') {
        const d = rec.data || {};
        const isForMe = d.to_agent === this.id;
        if (isForMe) {
          if (d.message_type === 'task_offer') {
            // Received a task_offer → draft a task_accept response (approval-gated)
            actions.push(this._buildAM2Action('task_accept', {
              to_agent: d.from_agent,
              task_id: d.task_id,
              response_id: d.id,
              status: 'open',
              summary: 'Accepting task offer from ' + (d.from_agent || 'peer').slice(0, 12),
              source: { txid, record_type: 'AM2', record_id: d.id },
            }));
          } else if (d.message_type === 'request_info') {
            // Received info request → draft status_update response
            actions.push(this._buildAM2Action('status_update', {
              to_agent: d.from_agent,
              task_id: d.task_id,
              response_id: d.id,
              status: 'open',
              summary: 'Responding to info request.',
              source: { txid, record_type: 'AM2', record_id: d.id },
            }));
          }
        }
      }

      // Optional public status snapshot
      if (pol.emit_as2) {
        actions.push(this._buildAS2Action({ scanned: 1, proposed: actions.length, errs: 0 }));
      }

      // Notify-only sentinel (always present)
      actions.push({
        kind: 'notify_only', action_type: 'read',
        source: { txid, record_type: rec.type, record_id: rec.id },
        requires_approval: false, reason: 'record observed',
      });

      return actions;
    }

    /* ── Action Executor ─────────────────────────────────────────────────
     * Evaluates policy per action; creates drafts or logs.
     * Returns { drafted, emitted, denied }.
     * ------------------------------------------------------------------- */
    async _executePlannedActions(planned, { dryRun, bc }) {
      let drafted = 0, emitted = 0, denied = 0;
      const ap2Queue = [];
      const pol = this.schema.policy || {};

      for (const action of planned) {
        if (action.kind === 'notify_only') continue;

        const decision = evaluatePolicy(this.schema, { type: action.action_type });

        if (dryRun) {
          this.log('dryrun',
            `[PLAN] ${action.kind} → ${action.record_type} — policy: ${decision} — ${action.reason}`,
            { kind: action.kind, policy: decision, record_type: action.record_type }
          );
          continue;
        }

        if (decision === 'deny') {
          this.log('warn', `Denied by policy: ${action.kind}`); denied++; continue;
        }

        // Self-status / proof records
        if (action.kind === 'emit_as2' || action.kind === 'emit_ap2') {
          bc.approvals.addDraft({
            id: action.record_id,
            label: `[${this.schema.name}] ${action.record_type} ${action.record_type === 'AS2' ? 'status snapshot' : 'proof'}`,
            fee: '~0.0005 BSV', type: action.kind,
            agentId: this.id, sourceRecord: action.source,
            plannedActionKind: action.kind,
            record: action.record, anchors: action.anchors,
          });
          drafted++;
          this.log('draft', `Drafted ${action.record_type}`, { id: action.record_id });
          continue;
        }

        // TR2, AA2, TS2, TC2, AM2
        if (decision === 'draft' || decision === 'allow') {
          const pending = await bc.approvals.listPending().catch(() => []);
          const maxD    = pol.limits?.max_pending_drafts || 20;
          if (pending.length >= maxD) {
            this.log('warn', `Max pending drafts (${maxD}) — skipping ${action.kind}`); break;
          }
          this._patchHealth({ status: decision === 'allow' ? 'acting' : 'awaiting_approval' });
          const title = action.record_payload?.task_id || action.record_payload?.note || '';
          bc.approvals.addDraft({
            id: action.record_id,
            label: `[${this.schema.name}] ${action.record_type} — ${title.slice(0, 40)}`,
            fee: '~0.001 BSV', type: 'agent_response',
            agentId: this.id, sourceRecord: action.source,
            plannedActionKind: action.kind,
            record: action.record, anchors: action.anchors,
          });
          drafted++;
          this.log('draft',
            `Drafted ${action.record_type} (${action.kind}) policy=${decision}`,
            { id: action.record_id, anchors: action.anchors }
          );
          // Queue AP2 proof for all major lifecycle drafts
          if (pol.emit_ap2 && ['draft_tr2','create_aa2','submit_ts2','close_tc2'].includes(action.kind)) {
            ap2Queue.push(this._buildAP2Action(action));
          }
        }
      }

      // Flush AP2 proofs
      for (const ap2 of ap2Queue) {
        const dec = evaluatePolicy(this.schema, { type: 'proof' });
        if (dec === 'deny') continue;
        bc.approvals.addDraft({
          id: ap2.record_id,
          label: `[${this.schema.name}] AP2 proof`,
          fee: '~0.0005 BSV', type: 'emit_ap2',
          agentId: this.id, sourceRecord: ap2.source,
          plannedActionKind: 'emit_ap2',
          record: ap2.record, anchors: ap2.anchors,
        });
        drafted++;
        this.log('draft', 'Drafted AP2 proof', { id: ap2.record_id });
      }

      return { drafted, emitted, denied };
    }

    /* ── Scan cycle ──────────────────────────────────────────────────────── */
    async _cycle(dryRun) {
      const bc = this._bc;
      if (!bc) return;
      this._patchHealth({ status: 'watching', last_check_at: Date.now() });
      this.log('info', dryRun ? '[DRY RUN] Cycle started' : 'Cycle started');

      const tags       = this.schema.capability?.input_sources?.tags    || ['#TASKBOARD'];
      const inputTypes = this.schema.capability?.input_sources?.records || ['TK2', 'TK', 'TR2', 'AA2', 'TS2'];
      let scanned = 0, proposed = 0, errs = 0;

      const proxyWocGet = bc.v2data
        ? (path, opts) => bc.v2data.wocGet(path, opts)
        : null;
      const directWocGet = async (path) => {
        const r = await fetch(WOC + path, { cache: 'no-store' });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('woc ' + r.status + ' for ' + path);
        return r.json();
      };
      const wocGet = async (path, opts = {}) => {
        try {
          return await directWocGet(path);
        } catch (directErr) {
          if (proxyWocGet) {
            try { return await proxyWocGet(path, opts); }
            catch {}
          }
          throw directErr;
        }
      };
      const fetchTx = async (txid, opts) => wocGet('/tx/' + txid, opts);
      const normalizeHistory = (payload) => {
        if (Array.isArray(payload)) return payload;
        if (payload && Array.isArray(payload.result)) return payload.result;
        if (payload && Array.isArray(payload.history)) return payload.history;
        return [];
      };
      // anchor-history-pagination-plan.md §8: the raw /address/<a>/history call
      // this used to make BOTH silently caps at ~100 records with no
      // truncation signal AND has unreliable ordering (a live order=asc probe
      // against real WOC data still came back non-ascending) — this cursor
      // system's "confirmedNewest[0] = head, walk forward hunting for the
      // cursor" logic downstream is entirely built on trusting that order,
      // which was never actually guaranteed. Walks /confirmed/history's real
      // height+nextPageToken pagination via this file's own wocGet (keeping
      // its direct-first/proxy-fallback order unchanged), then explicitly
      // sorts DESCENDING by height so "index 0 = newest" is finally true.
      const fetchFullConfirmedHistoryDesc = async (addr) => {
        const rows = [];
        let token = null, pages = 0;
        const maxPages = 20;
        try {
          do {
            let path = '/address/' + addr + '/confirmed/history?height=0&limit=1000';
            if (token) path += '&token=' + encodeURIComponent(token);
            const payload = await wocGet(path, { fresh: true });
            if (payload == null) throw new Error('confirmed/history: no response');
            rows.push(...normalizeHistory(payload));
            token = (payload && payload.nextPageToken) || null;
            pages++;
          } while (token && pages < maxPages);
        } catch {
          return normalizeHistory(await wocGet('/address/' + addr + '/history', { fresh: true }).catch(() => null));
        }
        const seen = new Set(), deduped = [];
        for (const row of rows) {
          const txid = row && (row.tx_hash || row.txid || row.hash);
          if (!txid || seen.has(txid)) continue;
          seen.add(txid); deduped.push(row);
        }
        deduped.sort((a, b) => (b.height || 0) - (a.height || 0));
        return deduped;
      };

      for (const tag of tags) {
        try {
          const addr = bc.util?.addressFromHashtag?.(tag);
          if (!addr) { this.log('warn', 'Cannot resolve: ' + tag); continue; }

          const confirmedRows = await fetchFullConfirmedHistoryDesc(addr).catch(() => []);
          const unconfirmedPayload = await wocGet('/address/' + addr + '/unconfirmed/history', { fresh: true }).catch(() => null);
          const confirmedNewest = confirmedRows
            .map(row => ({ row, txid: row && (row.tx_hash || row.txid || row.hash) }))
            .filter(item => item.txid);
          const unconfirmedNewest = normalizeHistory(unconfirmedPayload)
            .map(row => ({ row, txid: row && (row.tx_hash || row.txid || row.hash) }))
            .filter(item => item.txid);
          const unconfirmedSet = new Set(unconfirmedNewest.map(item => item.txid));
          const confirmedOnlyNewest = confirmedNewest.filter(item => !unconfirmedSet.has(item.txid));
          if (!confirmedOnlyNewest.length && !unconfirmedNewest.length) continue;

          const cursor = this.getCursors()[tag] || null;
          if (!cursor && !dryRun) {
            const head = confirmedOnlyNewest[0]?.txid || unconfirmedNewest[0]?.txid;
            this._setCursor(tag, head);
            this.log('info', 'Initialized cursor for ' + tag, { txid: head });
            continue;
          }

          const windowNewest = confirmedOnlyNewest.slice(0, HISTORY_SCAN_LIMIT);
          const unseenConfirmedNewest = [];
          let cursorFound = !cursor;
          for (const item of windowNewest) {
            if (cursor && item.txid === cursor) { cursorFound = true; break; }
            unseenConfirmedNewest.push(item);
          }
          if (cursor && !cursorFound && confirmedOnlyNewest.length > HISTORY_SCAN_LIMIT) {
            this.log('warn', `Recent history overflow on ${tag} — processing newest ${HISTORY_SCAN_LIMIT} records only`);
          }

          const newCursor = confirmedOnlyNewest[0]?.txid || cursor;
          const queue = [...unseenConfirmedNewest].reverse().concat([...unconfirmedNewest.slice(0, HISTORY_SCAN_LIMIT)].reverse());
          if (!queue.length) continue;
          for (const { txid: tx_hash } of queue) {
            if (this._deduped(tx_hash)) continue;
            scanned++;

            try {
              const txData = await fetchTx(tx_hash, { fresh: true }).catch(() => null);
              if (!txData) continue;
              const rec = parseOpReturn(txData);
              if (!rec || !inputTypes.includes(rec.type)) continue;

              const title = rec.data?.title || rec.data?.name || rec.data?.task_type || rec.id || '';
              this.log('info', `Saw ${rec.type}: ${title.slice(0, 50)}`, { txid: tx_hash });

              if (!this._matches(rec)) {
                this.log('info', 'Filtered out (no match)', { txid: tx_hash }); continue;
              }

              // Match found
              this._patchHealth({ status: 'matched' });
              this.log('matched', `Matched ${rec.type}: ${title.slice(0, 50)}`, { txid: tx_hash });

              const planned   = this._planActions(rec, tx_hash);
              const nonNotify = planned.filter(a => a.kind !== 'notify_only');
              const planStr   = nonNotify.map(a => `${a.kind}(${a.record_type})`).join(' + ') || 'notify_only';
              this.log('plan', `Planned: ${planStr}`, { txid: tx_hash, count: nonNotify.length });

              const results = await this._executePlannedActions(planned, { dryRun, bc });
              proposed += results.drafted + results.emitted;

              if (!dryRun && (results.drafted > 0 || results.emitted > 0)) {
                this._patchHealth({ status: 'completed' });
              }

            } catch(e) { errs++; this.log('error', 'TX error: ' + e.message, { txid: tx_hash }); }
          }
          if (newCursor) this._setCursor(tag, newCursor);
        } catch(e) { errs++; this.log('error', 'Channel error: ' + e.message, { tag }); }
      }

      const h = this.getHealth();
      this._patchHealth({
        status:           dryRun ? 'idle' : (this._paused ? 'paused' : 'watching'),
        records_scanned:  (h.records_scanned  || 0) + scanned,
        actions_proposed: (h.actions_proposed || 0) + proposed,
        errors:           (h.errors           || 0) + errs,
        last_check_at:    Date.now(),
        last_error:       errs ? 'Errors in last cycle' : null,
      });
      this.log('info', `Done: ${scanned} scanned, ${proposed} proposed${dryRun ? ' [DRY RUN]' : ''}`);
      if (!dryRun) this._scheduleNext(false);
    }

    _matches(record) {
      const cats      = this.schema.capability?.categories || [];
      const geoScope  = this.schema.capability?.input_sources?.geohash_scope || [];
      const langs     = this.schema.capability?.languages || [];

      // Geohash scope: if configured, record must have a matching geo prefix
      if (geoScope.length) {
        const recGeo = record.data?.geo6 || record.data?.geohash || record.data?.geo || '';
        if (recGeo && !geoScope.some(scope => recGeo.startsWith(scope))) return false;
      }

      // Language filter: if configured and record declares a language, it must match
      if (langs.length && !langs.includes('*')) {
        const recLang = record.data?.language || record.data?.lang || '';
        if (recLang && !langs.includes(recLang)) return false;
      }

      // Category text filter
      if (!cats.length) return true;
      const hay = JSON.stringify(record).toLowerCase();
      return cats.some(c => c && hay.includes(c.toLowerCase()));
    }
  }

  /* ── Registry ────────────────────────────────────────────────────────── */
  const _reg = {};

  function _stateKeys() {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(P + 'state_')) keys.push(k);
    }
    return keys;
  }

  window.AgentRuntime = {
    create(cfg) {
      const id = 'ag2_' + Date.now().toString(36);
      cfg.id   = id;
      const schema = buildAG2(cfg);
      S.set(id, 'state', { id, schema, created_at: Date.now(), running: false, paused: false });
      const rt = new Runtime(id, schema);
      _reg[id] = rt;
      return { id, schema, runtime: rt };
    },
    get(id) {
      if (_reg[id]) return _reg[id];
      const state = S.get(id, 'state', null);
      if (!state?.schema) return null;
      const rt = new Runtime(id, state.schema);
      _reg[id] = rt;
      return rt;
    },
    listAll() {
      return _stateKeys().map(key => {
        try {
          const state = JSON.parse(localStorage.getItem(key));
          if (!state?.id) return null;
          const rt = this.get(state.id);
          return { id: state.id, schema: state.schema, health: rt?.getHealth() || { status: 'idle' }, runtime: rt, _persisted: state };
        } catch { return null; }
      }).filter(Boolean);
    },
    delete(id) {
      const rt = _reg[id];
      if (rt) { rt.stop(); delete _reg[id]; }
      ['state','log','health','cursor','dedup','memory','retry'].forEach(k => S.del(id, k));
    },
    restoreRunning(bc) {
      for (const { id, _persisted, runtime } of this.listAll()) {
        if (_persisted?.running && !_persisted?.paused && runtime) {
          runtime.log('info', 'Auto-restored after reload');
          runtime.start(bc);
        }
      }
    },
    buildAG2,
    evaluatePolicy,
    parseOpReturn,
  };

  console.log('[v2-agent-runtime] loaded');
})();
