/**
 * v3-outbox.js — BitClaw v3 Outbox UI Module
 * Registers on window.BitClawV2Modules.outbox
 */

(function () {
  'use strict';

  let _ctx = null;
  let _container = null;
  let _activeFilter = 'all';
  let _expanded = {};

  // ── Helpers ────────────────────────────────────────────────────────────────

  function _ago(ms) {
    const diff = Date.now() - ms;
    const s = Math.floor(diff / 1000);
    if (s < 60) return s + 's ago';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }

  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return _esc(JSON.stringify(String(v ?? ''))); }
  function _esc(s) {
    if (s == null) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // v2 plan Фаза 5.4 — turn a waitCondition into a short plain-language string
  // ("waiting for actor 1Abc…" / "waiting for state total>=5000") instead of
  // the raw JSON shape. Mirrors the verify kinds shell.js's _evalWaitCondition
  // actually understands (docsig/state/actor_done/timer + the plain default) —
  // keep the two in sync if a new verify kind is added.
  function _gateDescription(wc) {
    if (!wc) return 'unknown condition';
    const short = a => (a ? String(a).slice(0, 10) + '…' : '?');
    switch (wc.verify) {
      case 'docsig':
        return `${Math.max(1, Number(wc.minSigs || 1))}+ valid signature(s) on doc ${short(wc.docHash)}`;
      case 'state':
        return `${wc.contractName || 'contract'}.${wc.field || '?'} ${wc.op || '>='} ${wc.value}`;
      case 'actor_done': {
        const n = Array.isArray(wc.actors) ? wc.actors.length : 0;
        const need = Math.max(1, Number(wc.minCount || 1));
        return n > 1 ? `${need}/${n} assignee(s) complete step ${wc.stepIdx}` : `assignee ${short(wc.actors?.[0])} completes step ${wc.stepIdx}`;
      }
      case 'timer': {
        const parts = [];
        if (wc.untilTs) parts.push(new Date(Number(wc.untilTs) * 1000).toISOString().slice(0, 16).replace('T', ' '));
        if (wc.untilHeight) parts.push('height ' + wc.untilHeight);
        return parts.length ? parts.join(' & ') : 'timer';
      }
      default:
        return `${wc.recordType || '?'} @ ${short(wc.address)}${wc.description ? ' — ' + wc.description : ''}`;
    }
  }

  function _statusColor(status) {
    switch (status) {
      case 'needs_approval': return 'var(--c-accent, #f97316)';
      case 'approved':       return '#3b82f6';
      case 'auto_eligible':  return '#a855f7';
      case 'broadcasting':   return '#eab308';
      case 'sent':           return 'var(--c-green, #22c55e)';
      case 'failed':         return 'var(--c-red, #ef4444)';
      case 'blocked':        return 'var(--c-red, #ef4444)';
      case 'rejected':       return '#f43f5e';
      case 'draft':          return 'var(--c-text3, #6b7280)';
      case 'info':           return '#60a5fa';
      default:               return 'var(--c-text2, #9ca3af)';
    }
  }

  function _statusLabel(status) {
    switch (status) {
      // 'needs_approval'/'approved' are legacy STORAGE values (persisted drafts,
      // shell API) — user-facing they all mean the same thing now: Ready.
      case 'needs_approval': return 'Ready';
      case 'approved':       return 'Ready';
      case 'auto_eligible':  return 'Auto';
      case 'broadcasting':   return 'Broadcasting';
      case 'sent':           return 'Sent';
      case 'failed':         return 'Failed';
      case 'blocked':        return 'Blocked';
      case 'rejected':       return 'Rejected';
      case 'draft':          return 'Draft';
      case 'info':           return 'Log';
      default:               return status || 'Unknown';
    }
  }

  // ── Record decoder ─────────────────────────────────────────────────────────

  const RECORD_SCHEMAS = {
    BT:  ['msgId','body','recipientAddr','senderAddr','timestamp'],
    PF:  ['id','type','name','skills','interests','geo6','reward','ttl','inbox','logo','desc','eciesPubB64'],
    GP:  ['id','pfRef','lat','lon','geo6','title','body','cat','sats','ttl','timestamp'],
    EK:  ['ownerId','nodeId','encoded'],
    CD:  ['moduleName','idx','tot','code'],
    ML:  ['bundleId','idx','tot','manifest'],
    AG:  ['agId','parentRef','name','instruction','filters','interval'],
    TK:  ['id','type','ref','label','value','ttl'],
    SIG: ['id','targetTxid','sigHex','pubKeyHex','signerAddr'],
    RT:  ['id','targetTxid','reaction','senderAddr'],
    AT:  ['id','targetTxid','content','senderAddr'],
    RX:  ['id','targetTxid','type','senderAddr'],
    BO:  ['id','targetTxid','senderAddr'],
    LM:  ['bundleId','idx','tot','data'],
    APP_PAY: ['ver','app','cents','records paid for'],
  };

  const RECORD_LONG_FIELDS = new Set(['encoded','code','manifest','instruction','eciesPubB64','body','data']);

  // SC| records carry a sub-type discriminator in parts[1] (D = deploy index, I = method
  // intent breadcrumb) so a single flat RECORD_SCHEMAS entry can't describe them — decode
  // them specially based on that discriminator (see CLAUDE.md SC| format table).
  const SC_SCHEMAS = {
    D: ['kind','ver','templateId','contractName','ownerPkh','stateHash','instanceId','ts','boardId','nodeId'],
    I: ['kind','ver','templateId','instanceId','contractName','method','actorPkh','instanceTxid','paramHash','ts','boardId','nodeId'],
  };
  const SC_LABELS = { D: 'deploy index', I: 'method intent' };

  function _decodeScRecord(parts) {
    const kind = parts[1];
    const schema = SC_SCHEMAS[kind];
    if (!schema) return { type: 'SC', raw: parts.join('|') };
    const fields = [];
    schema.forEach((key, i) => {
      const val = parts[i + 1];
      if (val === undefined) return;
      const isLong = RECORD_LONG_FIELDS.has(key) || val.length > 60;
      fields.push({ key, val: isLong ? val.slice(0, 48) + (val.length > 48 ? '…' : '') : val, long: isLong && val.length > 48 });
    });
    return { type: 'SC', subtype: kind, subtypeLabel: SC_LABELS[kind] || kind, fields, totalParts: parts.length - 1 };
  }

  // Games-section records (BUG #50) also carry a sub-type discriminator in parts[1]
  // (e.g. CR|SETTLE|..., DK|WIN|..., PK|V12TABLE|...), same shape class as SC| above —
  // but unlike SC|, the discriminator itself isn't repeated as a schema field, so real
  // data fields start at parts[2]. Field lists sourced from each module's own record
  // builders (clawroll.js/durak.js/monopoly.js/battleship.js/poker.js) and cross-checked
  // against docs/reference/opreturn-formats.md.
  const CR_SCHEMAS = {
    TABLE:  ['id','hostAddr','game','minBet','maxBet','maxMultX100','maxProfit','s0','chainLen','bondOutpoint','mode','ts'],
    SETTLE: ['tableId','sessionId','playerAddr','wagered','rollCount','finalBalance','sK','sessionSeed','recordHash','ts'],
    RATE:   ['tableId','hostAddr','raterAddr','score','comment','ts'],
  };
  const CR_LABELS = { TABLE: 'table announce', SETTLE: 'settle receipt', RATE: 'provider rating' };

  const DK_SCHEMAS = {
    CREATE: ['gameId','hostAddr','seats','stake','ts'],
    JOIN:   ['gameId','addr','seat','ts'],
    COMMIT: ['gameId','commitHex','ts'],
    REVEAL: ['gameId','deckHex','seed','ts'],
    WIN:    ['gameId','durakSeat','winnerSeats','ts'],
  };
  const DK_LABELS = { CREATE: 'table create', JOIN: 'join', COMMIT: 'deck commit', REVEAL: 'deck reveal', WIN: 'result' };

  const MN_SCHEMAS = {
    CREATE:       ['gameId','hostAddr','players','startCash','buyInSats','maxTurns','ts'],
    CHAIN_COMMIT: ['gameId','playerIdx','chainTip','maxTurns','ts'],
    CHECKPOINT:   ['gameId','turnNo','stateHash','ts'],
  };
  const MN_LABELS = { CREATE: 'game create', CHAIN_COMMIT: 'hash-chain commit', CHECKPOINT: 'turn checkpoint', SETTLE: 'payout settle' };

  const BB_SCHEMAS = {
    CREATE: ['id','hostAddr','maxSeats','stake','ts'],
    JOIN:   ['id','addr','joinFlag','ts'],
    COMMIT: ['id','seat','commitHash','ts'],
    REVEAL: ['id','seat','boardHex','seed','ts'],
    WIN:    ['id','winnerSeat','ts'],
  };
  const BB_LABELS = { CREATE: 'game create', JOIN: 'join', COMMIT: 'board commit', REVEAL: 'board reveal', WIN: 'result' };

  const PK_SCHEMAS = {
    V12TABLE:     ['tableId','hostAddr','sb','bb','n','ts','auditable','settleFeeRate'],
    V12PLAYER:    ['tableId','seat','deployOutpoint'],
    V12CLOSE:     ['tableId','hostAddr','reason','ts'],
    AUDIT_COMMIT: ['tableId','rosterLen','tips','ts'],
    AUDIT_REVEAL: ['tableId','seat','element','handCount','ts'],
  };
  const PK_LABELS = { V12TABLE: 'table announce', V12PLAYER: 'seat breadcrumb', V12CLOSE: 'table closed', AUDIT_COMMIT: 'audit commit', AUDIT_REVEAL: 'audit reveal' };

  // type -> {schemas, labels} for every Games-section subtype-discriminated record family.
  const GAME_RECORD_FAMILIES = {
    CR: { schemas: CR_SCHEMAS, labels: CR_LABELS },
    DK: { schemas: DK_SCHEMAS, labels: DK_LABELS },
    MN: { schemas: MN_SCHEMAS, labels: MN_LABELS },
    BB: { schemas: BB_SCHEMAS, labels: BB_LABELS },
    PK: { schemas: PK_SCHEMAS, labels: PK_LABELS },
  };

  function _decodeGameRecord(type, parts, family) {
    const kind = parts[1];
    const schema = family.schemas[kind];
    if (!schema) return { type, raw: parts.join('|') };
    const fields = [];
    schema.forEach((key, i) => {
      const val = parts[i + 2]; // parts[0]=type, parts[1]=subtype kind, real fields start at [2]
      if (val === undefined) return;
      const isLong = RECORD_LONG_FIELDS.has(key) || val.length > 60;
      fields.push({ key, val: isLong ? val.slice(0, 48) + (val.length > 48 ? '…' : '') : val, long: isLong && val.length > 48 });
    });
    return { type, subtype: kind, subtypeLabel: family.labels[kind] || kind, fields, totalParts: parts.length - 1 };
  }

  function _decodeRecord(raw) {
    if (!raw) return null;
    const str = String(raw);
    const parts = str.split('|');
    const type = parts[0];
    if (type === 'SC') return _decodeScRecord(parts);
    const gameFamily = GAME_RECORD_FAMILIES[type];
    if (gameFamily) return _decodeGameRecord(type, parts, gameFamily);
    const schema = RECORD_SCHEMAS[type];
    if (!schema) return { type, raw: str };
    const fields = [];
    schema.forEach((key, i) => {
      const val = parts[i + 1];
      if (val === undefined) return;
      const isLong = RECORD_LONG_FIELDS.has(key) || val.length > 60;
      fields.push({ key, val: isLong ? val.slice(0, 48) + (val.length > 48 ? '…' : '') : val, long: isLong && val.length > 48 });
    });
    return { type, fields, totalParts: parts.length - 1 };
  }

  function _renderDecoded(item) {
    const decoded = _decodeRecord(item.record);
    if (!decoded) return '';
    if (!decoded.fields) {
      return `<div class="v3ob-decoded">
        <div class="v3ob-decoded-type">${_esc(decoded.type)} <span style="color:#6b7280;font-weight:400">unknown format</span></div>
        <div class="v3ob-decoded-field"><span class="v3ob-decoded-val">${_esc(decoded.raw.slice(0, 120))}</span></div>
      </div>`;
    }
    const rows = decoded.fields.map(f => `
      <div class="v3ob-decoded-field">
        <span class="v3ob-decoded-key">${_esc(f.key)}</span>
        <span class="v3ob-decoded-val${f.long ? ' v3ob-decoded-val--long' : ''}">${_esc(f.val)}</span>
      </div>`).join('');
    const typeLabel = decoded.subtypeLabel
      ? `${_esc(decoded.type)} record — ${_esc(decoded.subtypeLabel)} <span style="color:#6b7280;font-size:9px">(${_esc(decoded.totalParts)} fields)</span>`
      : `${_esc(decoded.type)} record <span style="color:#6b7280;font-size:9px">(${_esc(decoded.totalParts)} fields)</span>`;
    return `<div class="v3ob-decoded">
      <div class="v3ob-decoded-type">${typeLabel}</div>
      ${rows}
    </div>`;
  }

  function _renderTxInfo(item) {
    const record = item.record ? String(item.record) : '';
    const recType = record.split('|')[0] || '?';
    const anchorsCount = (item.anchors || []).length;
    const sats = item.sats || 0;
    const fee = item.fee || '~1 sat';
    return `<div class="v3ob-tx-info">
      <div class="v3ob-tx-stat"><span class="v3ob-tx-stat-label">Record</span><span class="v3ob-tx-stat-val">${_esc(recType)}</span></div>
      <div class="v3ob-tx-stat"><span class="v3ob-tx-stat-label">Anchors</span><span class="v3ob-tx-stat-val">${anchorsCount}</span></div>
      <div class="v3ob-tx-stat"><span class="v3ob-tx-stat-label">Locking</span><span class="v3ob-tx-stat-val">${sats} sats</span></div>
      ${(() => { const sp = _spendSats(item); const u = _usd(item, sp); return u ? `<div class="v3ob-tx-stat"><span class="v3ob-tx-stat-label">Value</span><span class="v3ob-tx-stat-val">${_esc(u)}</span></div>` : ''; })()}
      <div class="v3ob-tx-stat"><span class="v3ob-tx-stat-label">Est. fee</span><span class="v3ob-tx-stat-val">${_esc(String(fee))}</span></div>
    </div>`;
  }

  // ── CSS injection ──────────────────────────────────────────────────────────

  function _injectStyles() {
    if (document.getElementById('v3ob-styles')) return;
    const style = document.createElement('style');
    style.id = 'v3ob-styles';
    style.textContent = `
      .v3ob-wrap {
        font-family: inherit;
        color: var(--c-text, #e5e7eb);
        padding: 12px;
        box-sizing: border-box;
        min-height: 100%;
      }
      .v3ob-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 12px;
        flex-wrap: wrap;
        gap: 8px;
      }
      .v3ob-title {
        font-size: 15px;
        font-weight: 600;
        color: var(--c-text, #e5e7eb);
        margin: 0;
      }
      .v3ob-clear-sent {
        background: transparent;
        border: 1px solid var(--c-border, #374151);
        color: var(--c-text2, #9ca3af);
        font-size: 11px;
        padding: 3px 8px;
        border-radius: 4px;
        cursor: pointer;
        transition: color 0.15s, border-color 0.15s;
      }
      .v3ob-clear-sent:hover {
        color: var(--c-text, #e5e7eb);
        border-color: var(--c-border2, #4b5563);
      }

      /* Pipeline bar */
      .v3ob-pipeline {
        display: flex;
        align-items: center;
        gap: 4px;
        margin-bottom: 12px;
        flex-wrap: wrap;
      }
      .v3ob-pill {
        font-size: 10px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 20px;
        background: var(--c-bg3, #1f2937);
        border: 1px solid var(--c-border, #374151);
        color: var(--c-text2, #9ca3af);
        white-space: nowrap;
      }
      .v3ob-pill.active { color: var(--c-text, #e5e7eb); }
      .v3ob-pill.red {
        background: rgba(239,68,68,0.12);
        border-color: rgba(239,68,68,0.35);
        color: var(--c-red, #ef4444);
      }
      .v3ob-arrow {
        font-size: 10px;
        color: var(--c-text3, #6b7280);
      }

      /* Filter tabs */
      .v3ob-tabs {
        display: flex;
        gap: 4px;
        margin-bottom: 12px;
        flex-wrap: wrap;
      }
      .v3ob-tab {
        background: var(--c-bg2, #111827);
        border: 1px solid var(--c-border, #374151);
        color: var(--c-text2, #9ca3af);
        font-size: 11px;
        padding: 4px 10px;
        border-radius: 4px;
        cursor: pointer;
        transition: all 0.15s;
      }
      .v3ob-tab:hover {
        color: var(--c-text, #e5e7eb);
        border-color: var(--c-border2, #4b5563);
      }
      .v3ob-tab.active {
        background: var(--c-accent, #f97316);
        border-color: var(--c-accent, #f97316);
        color: #fff;
        font-weight: 600;
      }

      /* Cards */
      .v3ob-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .v3ob-card {
        background: var(--c-bg2, #111827);
        border: 1px solid var(--c-border, #374151);
        border-radius: 6px;
        overflow: hidden;
        transition: border-color 0.15s;
      }
      .v3ob-card:hover {
        border-color: var(--c-border2, #4b5563);
      }
      .v3ob-card-header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        cursor: pointer;
        user-select: none;
        flex-wrap: wrap;
      }
      .v3ob-status-badge {
        font-size: 9px;
        font-weight: 700;
        padding: 2px 6px;
        border-radius: 10px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .v3ob-label {
        flex: 1;
        font-size: 12px;
        font-weight: 500;
        color: var(--c-text, #e5e7eb);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
      }
      .v3ob-type-badge {
        font-size: 9px;
        padding: 2px 5px;
        border-radius: 4px;
        background: var(--c-bg3, #1f2937);
        border: 1px solid var(--c-border, #374151);
        color: var(--c-text3, #6b7280);
        font-family: monospace;
        flex-shrink: 0;
      }
      .v3ob-ago {
        font-size: 10px;
        color: var(--c-text3, #6b7280);
        white-space: nowrap;
        flex-shrink: 0;
      }
      .v3ob-toggle {
        font-size: 10px;
        color: var(--c-text3, #6b7280);
        flex-shrink: 0;
      }

      /* Card body */
      .v3ob-card-body {
        padding: 0 10px 8px 10px;
        border-top: 1px solid var(--c-border, #374151);
      }
      .v3ob-fee-line {
        font-size: 10px;
        color: var(--c-text2, #9ca3af);
        padding: 6px 0 4px;
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .v3ob-sats-warn {
        font-size: 10px;
        color: var(--c-red, #ef4444);
        font-weight: 600;
      }
      .v3ob-record-preview {
        font-family: monospace;
        font-size: 10px;
        color: var(--c-text2, #9ca3af);
        background: var(--c-bg3, #1f2937);
        border: 1px solid var(--c-border, #374151);
        border-radius: 4px;
        padding: 4px 6px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        margin: 4px 0;
      }

      /* Expanded section */
      .v3ob-expanded {
        margin-top: 6px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .v3ob-section-label {
        font-size: 9px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--c-text3, #6b7280);
        margin-bottom: 2px;
      }
      .v3ob-record-full {
        font-family: monospace;
        font-size: 10px;
        color: var(--c-text2, #9ca3af);
        background: var(--c-bg3, #1f2937);
        border: 1px solid var(--c-border, #374151);
        border-radius: 4px;
        padding: 5px 7px;
        white-space: pre-wrap;
        word-break: break-all;
      }
      .v3ob-anchors {
        font-size: 10px;
        color: var(--c-text2, #9ca3af);
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .v3ob-anchor-tag {
        background: var(--c-bg3, #1f2937);
        border: 1px solid var(--c-border, #374151);
        border-radius: 3px;
        padding: 1px 5px;
        font-size: 10px;
        font-family: monospace;
      }
      .v3ob-meta-table {
        font-size: 10px;
        color: var(--c-text2, #9ca3af);
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .v3ob-meta-row {
        display: flex;
        gap: 6px;
      }
      .v3ob-meta-key {
        color: var(--c-text3, #6b7280);
        min-width: 80px;
        flex-shrink: 0;
      }
      .v3ob-meta-val {
        font-family: monospace;
        word-break: break-all;
      }
      .v3ob-history {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .v3ob-history-entry {
        font-size: 10px;
        color: var(--c-text2, #9ca3af);
        display: flex;
        gap: 6px;
      }
      .v3ob-history-at {
        color: var(--c-text3, #6b7280);
        flex-shrink: 0;
        font-family: monospace;
      }
      .v3ob-history-event {
        font-weight: 600;
        color: var(--c-text, #e5e7eb);
        flex-shrink: 0;
      }
      .v3ob-history-detail {
        word-break: break-all;
      }
      .v3ob-error-box {
        font-size: 11px;
        color: var(--c-red, #ef4444);
        background: rgba(239,68,68,0.08);
        border: 1px solid rgba(239,68,68,0.3);
        border-radius: 4px;
        padding: 5px 8px;
        word-break: break-all;
        font-family: monospace;
      }
      /* Always-visible inline error under a failed transaction card */
      .v3ob-error-inline {
        font-size: 11px;
        line-height: 1.4;
        color: var(--c-red, #ef4444);
        background: rgba(239,68,68,0.08);
        border-top: 1px solid rgba(239,68,68,0.25);
        padding: 5px 10px 7px;
        word-break: break-word;
      }
      .v3ob-card--failed { border-color: rgba(239,68,68,0.4); }

      /* Action buttons */
      .v3ob-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        margin-top: 6px;
      }
      .v3ob-btn {
        font-size: 11px;
        padding: 4px 10px;
        border-radius: 4px;
        cursor: pointer;
        border: 1px solid transparent;
        font-weight: 500;
        transition: opacity 0.15s;
      }
      .v3ob-btn:hover { opacity: 0.85; }
      .v3ob-btn:disabled { opacity: 0.4; cursor: not-allowed; }
      .v3ob-btn-broadcast {
        background: var(--c-accent, #f97316);
        color: #fff;
        border-color: var(--c-accent, #f97316);
      }
      .v3ob-btn-retry {
        background: #3b82f6;
        color: #fff;
        border-color: #3b82f6;
      }
      .v3ob-btn-remove {
        background: transparent;
        color: var(--c-text3, #6b7280);
        border-color: var(--c-border, #374151);
      }
      .v3ob-btn-remove:hover {
        color: var(--c-red, #ef4444);
        border-color: var(--c-red, #ef4444);
      }
      .v3ob-btn-reject {
        background: rgba(244,63,94,.1);
        color: #f43f5e;
        border-color: rgba(244,63,94,.35);
      }
      .v3ob-btn-reject:hover { background: rgba(244,63,94,.2); }
      .v3ob-btn-recover {
        background: rgba(59,130,246,.1);
        color: #60a5fa;
        border-color: rgba(59,130,246,.35);
      }
      .v3ob-btn-recover:hover { background: rgba(59,130,246,.2); }
      .v3ob-reject-inline {
        display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:4px;
        padding:5px 8px;background:rgba(244,63,94,.06);border:1px solid rgba(244,63,94,.2);
        border-radius:5px;
      }
      .v3ob-reject-inline-label {
        font-size:11px;color:#9ca3af;flex:1;
      }
      .v3ob-card--rejected {
        border-left: 3px solid #f43f5e;
        opacity: 0.85;
      }
      .v3ob-sent-info {
        font-size: 11px;
        color: var(--c-green, #22c55e);
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .v3ob-sent-link {
        font-size: 10px;
        font-family: monospace;
        color: var(--c-accent, #f97316);
        text-decoration: none;
        word-break: break-all;
      }
      .v3ob-sent-link:hover { text-decoration: underline; }
      .v3ob-status-msg {
        font-size: 10px;
        color: var(--c-text3, #6b7280);
        font-style: italic;
      }
      .v3ob-status-err {
        font-size: 10px;
        color: var(--c-red, #ef4444);
      }

      /* Source / step badge row */
      .v3ob-source-row {
        display: flex;
        align-items: center;
        gap: 5px;
        padding: 4px 0 0;
        flex-wrap: wrap;
      }
      .v3ob-source-badge {
        font-size: 9px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 3px;
        background: #1e3a5f;
        border: 1px solid #2d5a8e;
        color: #60a5fa;
        font-family: monospace;
        letter-spacing: .03em;
      }
      .v3ob-step-badge {
        font-size: 9px;
        padding: 2px 6px;
        border-radius: 3px;
        background: #1a2e1a;
        border: 1px solid #2d5a2d;
        color: #4ade80;
        font-family: monospace;
      }

      /* Info/log status card */
      .v3ob-card--info {
        border-left: 3px solid #3b82f6;
        opacity: 0.85;
      }
      .v3ob-card--info .v3ob-card-header { cursor: pointer; }
      .v3ob-detail-line {
        font-size: 11px;
        color: var(--c-text2, #9ca3af);
        padding: 3px 0;
        font-style: italic;
      }

      /* Record decoder */
      .v3ob-decoded {
        background: #0c1f0c;
        border: 1px solid #1a3a1a;
        border-radius: 4px;
        padding: 8px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .v3ob-decoded-type {
        font-size: 11px;
        font-weight: 700;
        color: #4ade80;
        font-family: monospace;
        margin-bottom: 2px;
      }
      .v3ob-decoded-field {
        display: flex;
        gap: 8px;
        font-size: 10px;
      }
      .v3ob-decoded-key {
        color: #8b949e;
        min-width: 90px;
        flex-shrink: 0;
      }
      .v3ob-decoded-val {
        color: #c9d1d9;
        font-family: monospace;
        word-break: break-all;
      }
      .v3ob-decoded-val--long {
        color: #6b7280;
        font-size: 9px;
      }

      /* TX info box */
      .v3ob-tx-info {
        display: flex;
        gap: 12px;
        flex-wrap: wrap;
        background: var(--c-bg3, #1f2937);
        border: 1px solid var(--c-border, #374151);
        border-radius: 4px;
        padding: 6px 10px;
      }
      .v3ob-tx-stat {
        display: flex;
        flex-direction: column;
        gap: 1px;
      }
      .v3ob-tx-stat-label { font-size: 9px; color: #6b7280; text-transform: uppercase; letter-spacing: .05em; }
      .v3ob-tx-stat-val { font-size: 12px; font-weight: 600; color: #e6edf3; font-family: monospace; }

      /* Bundle / Sequence group cards */
      .v3ob-group {
        border: 1px solid var(--c-border2, #374151);
        border-radius: 8px;
        overflow: hidden;
        margin-bottom: 8px;
      }
      .v3ob-group--bundle { border-left: 3px solid #a855f7; }
      .v3ob-group--seq    { border-left: 3px solid #3b82f6; }
      .v3ob-group-header {
        display: flex; align-items: center; gap: 8px;
        padding: 8px 10px; background: var(--c-bg3, #1f2937);
        cursor: pointer; font-size: 12px;
      }
      .v3ob-group-icon { font-size: 14px; flex-shrink: 0; }
      .v3ob-group-label { font-weight: 600; color: var(--c-text, #e5e7eb); flex: 1; }
      .v3ob-group-meta { font-size: 10px; color: var(--c-text3, #6b7280); }
      .v3ob-group-actions { display: flex; gap: 5px; }
      .v3ob-group-btn {
        font-size: 10px; padding: 2px 8px; border-radius: 4px;
        cursor: pointer; border: 1px solid transparent;
      }
      .v3ob-group-btn-approve { background: rgba(63,185,80,.14); border-color: rgba(63,185,80,.4); color: #7ee787; }
      .v3ob-group-btn-dismiss { background: transparent; border-color: var(--c-border, #374151); color: var(--c-text3, #6b7280); }
      .v3ob-seq-steps { padding: 6px 10px; display: flex; flex-direction: column; gap: 0; }
      .v3ob-seq-step {
        display: flex; align-items: center; gap: 8px;
        padding: 5px 6px; border-radius: 5px; font-size: 11px;
      }
      .v3ob-seq-step:hover { background: var(--c-bg3, #1f2937); }
      .v3ob-seq-num { font-size: 9px; color: var(--c-text3, #6b7280); font-weight: 700; min-width: 18px; }
      .v3ob-seq-icon { font-size: 13px; }
      .v3ob-seq-label { flex: 1; color: var(--c-text2, #9ca3af); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .v3ob-seq-status { font-size: 9px; padding: 1px 5px; border-radius: 3px; }
      .v3ob-seq-status--ready  { background: rgba(247,147,26,.15); color: var(--c-accent, #f97316); }
      .v3ob-seq-status--wait   { background: var(--c-bg3, #1f2937); color: var(--c-text3, #6b7280); }
      .v3ob-seq-status--sent   { background: rgba(63,185,80,.12); color: #7ee787; }
      .v3ob-seq-connector { width: 1px; height: 6px; background: var(--c-border2, #374151); margin-left: 17px; }
      .v3ob-bundle-items { padding: 4px 10px 8px; display: flex; flex-direction: column; gap: 4px; }
      .v3ob-bundle-row {
        display: flex; align-items: center; gap: 8px;
        padding: 5px 6px; border-radius: 5px; font-size: 11px;
        background: var(--c-bg3, #1f2937);
      }
      .v3ob-bundle-icon { font-size: 13px; }
      .v3ob-bundle-label { flex: 1; color: var(--c-text2, #9ca3af); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .v3ob-bundle-sats { font-size: 10px; color: var(--c-text3, #6b7280); flex-shrink: 0; }

      /* Empty state */
      .v3ob-empty {
        text-align: center;
        padding: 40px 20px;
        color: var(--c-text3, #6b7280);
      }
      .v3ob-empty-icon { font-size: 32px; margin-bottom: 10px; opacity: 0.5; }
      .v3ob-empty-title { font-size: 14px; font-weight: 600; color: var(--c-text2, #9ca3af); margin-bottom: 6px; }
      .v3ob-empty-sub { font-size: 12px; color: var(--c-text3, #6b7280); }

      /* ── Compact row layout ────────────────────────────────── */
      .v3ob-card { border-radius: 6px; border: 1px solid var(--c-border, #30363d); margin-bottom: 3px; overflow: hidden; }
      .v3ob-card--info { border-color: rgba(96,165,250,.2); }
      .v3ob-card--rejected { border-color: rgba(244,63,94,.2); opacity: .7; }
      .v3ob-row-hdr {
        display: flex; align-items: center; gap: 6px;
        padding: 6px 10px; cursor: pointer; user-select: none;
        transition: background .12s;
      }
      .v3ob-row-hdr:hover { background: rgba(255,255,255,.03); }
      .v3ob-sdot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
      .v3ob-rlabel { flex: 1; min-width: 0; font-size: 12px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .v3ob-tbadge { font-size: 9px; padding: 1px 5px; border-radius: 8px; background: rgba(139,92,246,.12); color: #a78bfa; border: 1px solid rgba(139,92,246,.25); white-space: nowrap; flex-shrink: 0; }
      .v3ob-sbadge { font-size: 9px; padding: 1px 5px; border-radius: 8px; background: rgba(59,130,246,.08); color: #60a5fa; border: 1px solid rgba(59,130,246,.18); white-space: nowrap; flex-shrink: 0; }
      .v3ob-srcbadge { font-size: 9px; padding: 1px 5px; border-radius: 8px; background: rgba(100,116,139,.1); color: #94a3b8; border: 1px solid rgba(100,116,139,.2); white-space: nowrap; flex-shrink: 0; }
      .v3ob-rtime { font-size: 10px; color: var(--c-text3, #6b7280); white-space: nowrap; flex-shrink: 0; }
      .v3ob-ract { display: flex; gap: 3px; align-items: center; flex-shrink: 0; }
      .v3ob-ab { border-radius: 4px; padding: 2px 8px; font-size: 11px; cursor: pointer; font-family: inherit; line-height: 1.5; }
      .v3ob-ab-bc { background: rgba(63,185,80,.14); color: #7ee787; border: 1px solid rgba(63,185,80,.3); }
      .v3ob-ab-bc:hover { background: rgba(63,185,80,.25); }
      .v3ob-ab-rm { background: transparent; color: var(--c-text3, #6b7280); border: 1px solid var(--c-border, #30363d); }
      .v3ob-ab-rm:hover { border-color: #f85149; color: #f85149; }
      .v3ob-ab-ok { background: rgba(59,130,246,.12); color: #60a5fa; border: 1px solid rgba(59,130,246,.25); }
      .v3ob-ab-link { font-size: 11px; color: #60a5fa; text-decoration: none; padding: 2px 8px; border: 1px solid rgba(59,130,246,.25); border-radius: 4px; }
      .v3ob-rico { font-size: 9px; color: var(--c-text3, #6b7280); flex-shrink: 0; }
      .v3ob-rdetail { border-top: 1px solid var(--c-border, #30363d); padding: 8px 10px; }
      .v3ob-subrow {
        display: flex; align-items: center; gap: 6px;
        padding: 4px 8px 4px 12px; font-size: 11px;
        border-top: 1px solid rgba(255,255,255,.04);
      }
      .v3ob-subrow-label { flex: 1; color: var(--c-text2, #9ca3af); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .v3ob-subrow-sat { font-size: 10px; color: var(--c-text3); white-space: nowrap; }
      .v3ob-subrow--clk { cursor: pointer; }
      .v3ob-subrow--clk:hover { background: var(--c-bg3, #1f2937); }
      .v3ob-subrow-wrap .v3ob-rdetail { margin-left: 16px; border-top: none; border-left: 2px solid var(--c-border2, #374151); padding: 4px 10px; }
      .v3ob-group-header .v3ob-rico { font-size: 11px; }
    `;
    document.head.appendChild(style);
  }

  // ── Data fetching ──────────────────────────────────────────────────────────

  async function _fetchItems() {
    const bc = _ctx && _ctx.bitclaw;
    if (!bc || !bc.outbox) return [];
    try {
      let items = [];
      if (typeof bc.outbox.list === 'function') {
        items = await bc.outbox.list() || [];
      } else if (typeof bc.outbox.listPending === 'function') {
        const pending = await bc.outbox.listPending() || [];
        let sent = [];
        try { sent = await bc.outbox.list({ status: 'sent' }) || []; } catch (_) {}
        let failed = [];
        try { failed = await bc.outbox.list({ status: 'failed' }) || []; } catch (_) {}
        items = [...pending, ...sent, ...failed];
      }
      return items;
    } catch (e) {
      console.warn('[v3-outbox] fetch error', e);
      return [];
    }
  }

  // ── Group / bundle / sequence helpers ─────────────────────────────────────

  // Shared expanded body for ONE draft inside a group — the same detail a solo
  // card shows (tx info, record, entered values, anchors, fee warning). Groups
  // are collapsed by default, each member row carries its own ▲/▼ toggle.
  function _itemBodyHtml(item) {
    const isInfo = item.type === 'system_log' || item.status === 'info';
    const errorHtml = (item.status === 'failed' && item.error)
      ? `<div class="v3ob-error-inline">⚠ ${_esc(item.error)}</div>` : '';
    const satsWarn = _isBroadcastable(item)
      ? `<div class="v3ob-fee-line"><span class="v3ob-sats-warn">⚠ ${_esc(_irrevText(item).label)}</span></div>` : '';
    const detailHtml = `<div class="v3ob-rdetail">
      ${isInfo && item.detail ? `<div class="v3ob-detail-line" style="margin-bottom:6px">${_esc(item.detail)}</div>` : ''}
      ${!isInfo ? _renderTxInfo(item) : ''}
      ${satsWarn}
      ${item.record && !isInfo ? _renderDecoded(item) : ''}
      ${_renderExpanded(item)}
    </div>`;
    return errorHtml + detailHtml;
  }

  // One member row inside a group: click the row (or its ▲/▼) to show/hide the
  // same details a solo card expands to. Broadcast/✕ actions stop propagation.
  function _groupMemberRow(item, innerHtml) {
    const eid = _esc(item.id);
    const open = !!_expanded[eid];
    return `<div class="v3ob-subrow-wrap">
      <div class="v3ob-subrow v3ob-subrow--clk" onclick="window.__v3ob_toggle(${jsq(item.id)})" title="Show / hide details">
        ${innerHtml}
        <span class="v3ob-rico">${open ? '▲' : '▼'}</span>
      </div>
      ${open ? _itemBodyHtml(item) : ''}
    </div>`;
  }

  function _groupItems(items) {
    const bundles = {}, seqs = {}, cds = {}, order = [];
    items.forEach(item => {
      if (item.seqId) {
        if (!seqs[item.seqId]) { seqs[item.seqId] = []; order.push({ kind:'seq', id: item.seqId }); }
        seqs[item.seqId].push(item);
      } else if (item.bundleId) {
        if (!bundles[item.bundleId]) { bundles[item.bundleId] = []; order.push({ kind:'bundle', id: item.bundleId }); }
        bundles[item.bundleId].push(item);
      } else if (item.meta?.moduleId && (item.meta?.chunkTotal || 0) > 1) {
        // Chunked CD| deploy from Build App (docs/plans/third-party-dev-experience-plan.md
        // § 4.4): the drafts carry neither bundleId nor seqId — only a shared
        // meta.moduleId — so before this they rendered as N unrelated solo
        // rows, each needing its own click. Grouped virtually here (display
        // only, storage untouched) so a 3-chunk app deploys with ONE
        // "Broadcast all" instead of 3 hunts through the list.
        const key = 'cd:' + item.meta.moduleId;
        if (!cds[key]) { cds[key] = []; order.push({ kind:'cd', id: key }); }
        cds[key].push(item);
      } else {
        order.push({ kind:'solo', item });
      }
    });
    return order.map(o => {
      if (o.kind === 'solo') return o;
      if (o.kind === 'bundle') return { kind:'bundle', bundleId: o.id, items: bundles[o.id] };
      if (o.kind === 'cd') return { kind:'cd', moduleId: cds[o.id][0].meta.moduleId,
        items: cds[o.id].slice().sort((a,b) => (a.meta?.chunkIndex||0)-(b.meta?.chunkIndex||0)) };
      return { kind:'seq', seqId: o.id, items: seqs[o.id].slice().sort((a,b) => (a.seqStep||0)-(b.seqStep||0)) };
    });
  }

  function _stepIcon(item) {
    if (item.source === 'v3-tamagotchi') {
      const s = item.step?.split(':')?.[1];
      return { mint:'✨', buy:'🥚', sell:'🏷', play:'🎮' }[s] || '🥚';
    }
    if (item.source === 'v3-pixel') return item.step?.includes('paint') ? '■' : '🔑';
    return '📤';
  }

  function _seqStepStatus(item) {
    if (item.status === 'sent') return '<span class="v3ob-seq-status v3ob-seq-status--sent">✓ sent</span>';
    if (['approved','auto_eligible','broadcasting'].includes(item.status)) return '<span class="v3ob-seq-status v3ob-seq-status--ready">ready</span>';
    if (item.status === 'needs_approval') return '<span class="v3ob-seq-status v3ob-seq-status--ready">ready</span>';
    return '<span class="v3ob-seq-status v3ob-seq-status--wait">⌛ waiting</span>';
  }

  function _renderGroupBundle(unit) {
    const { bundleId, items } = unit;
    const pending = items.filter(i => !['sent','failed','rejected'].includes(i.status)).length;
    const satsTotal = items.reduce((s,i) => s + (i.sats||0), 0);
    const source = (items[0]?.source || '').replace('v3-','');
    const open = !!_expanded['grp:bundle:' + bundleId];
    // BUG-03 (browser QA 2026-08-21) — a bundle whose members are a meaningful
    // named pair (flow definition + its actor policy) says so, instead of
    // rendering as an anonymous "mindmap · 2 tx". Opt-in per producer.
    const label = items.find(i => i.meta?.bundleLabel)?.meta?.bundleLabel
      || `${source ? source + ' · ' : ''}${items.length} tx`;
    const rows = open ? items.map(item => _groupMemberRow(item, `
      <span class="v3ob-sdot" style="background:${_statusColor(item.status)};width:6px;height:6px;border-radius:50%;flex-shrink:0"></span>
      <span class="v3ob-subrow-label" title="${_esc(item.label || item.step || '')}">${_esc(item.label || item.step || '—')}</span>
      ${(() => { const sp = _spendSats(item); if (!sp) return ''; const u = _usd(item, sp); return `<span class="v3ob-subrow-sat">${sp.toLocaleString('en-US')} sat${u ? ' · ' + _esc(u) : ''}</span>`; })()}
      <div class="v3ob-ract" onclick="event.stopPropagation()">${_compactActions(item)}</div>
    `)).join('') : '';
    return `<div class="v3ob-group v3ob-group--bundle" style="margin-bottom:3px;border:1px solid var(--c-border,#30363d);border-radius:6px;overflow:hidden">
      <div class="v3ob-group-header" style="padding:6px 10px" onclick="window.__v3ob_toggleGroup('bundle',${jsq(bundleId)})" title="Collapse / expand group">
        <span class="v3ob-group-icon">📦</span>
        <span class="v3ob-group-label">${_esc(label)}</span>
        <span class="v3ob-group-meta">${pending} pending${satsTotal ? ' · ' + satsTotal + ' sat' : ''}</span>
        <div class="v3ob-group-actions">
          <button class="v3ob-ab v3ob-ab-bc" onclick="event.stopPropagation();window.__v3ob_broadcastBundle(${jsq(bundleId)})">📤 All</button>
          <button class="v3ob-ab v3ob-ab-rm" onclick="event.stopPropagation();window.__v3ob_dismissBundle(${jsq(bundleId)})">✕</button>
        </div>
        <span class="v3ob-rico">${open ? '▲' : '▼'}</span>
      </div>
      ${rows}
    </div>`;
  }

  // Chunked CD| deploy group (§ 4.4) — one card per moduleId with a single
  // "Broadcast all N chunks" action. Chunks broadcast sequentially in index
  // order (each spends the previous change output once confirmed by the
  // wallet's UTXO tracker, so parallel would just race itself into
  // mempool conflicts).
  function _renderGroupCd(unit) {
    const { moduleId, items } = unit;
    const total = items[0]?.meta?.chunkTotal || items.length;
    const pending = items.filter(i => !['sent','failed','rejected','broadcasting'].includes(i.status));
    const sent = items.filter(i => i.status === 'sent').length;
    const open = !!_expanded['grp:cd:' + moduleId];
    const rows = open ? items.map(item => _groupMemberRow(item, `
      <span class="v3ob-sdot" style="background:${_statusColor(item.status)};width:6px;height:6px;border-radius:50%;flex-shrink:0"></span>
      <span class="v3ob-subrow-label" title="${_esc(item.label || '')}">${_esc(item.label || ('chunk ' + (item.meta?.chunkIndex || '?')))}</span>
      <div class="v3ob-ract" onclick="event.stopPropagation()">${_compactActions(item)}</div>
    `)).join('') : '';
    return `<div class="v3ob-group v3ob-group--bundle" style="margin-bottom:3px;border:1px solid var(--c-border,#30363d);border-radius:6px;overflow:hidden;border-left:3px solid #7c3aed">
      <div class="v3ob-group-header" style="padding:6px 10px" onclick="window.__v3ob_toggleGroup('cd',${jsq(moduleId)})" title="Collapse / expand group">
        <span class="v3ob-group-icon">🧩</span>
        <span class="v3ob-group-label">CD ${_esc(moduleId)} · ${items.length}/${total} chunks</span>
        <span class="v3ob-group-meta">${sent} sent · ${pending.length} pending</span>
        <div class="v3ob-group-actions">
          ${pending.length ? `<button class="v3ob-ab v3ob-ab-bc" onclick="event.stopPropagation();window.__v3ob_broadcastChunks(${jsq(moduleId)})">📤 Broadcast all ${pending.length}</button>` : ''}
          <button class="v3ob-ab v3ob-ab-rm" onclick="event.stopPropagation();window.__v3ob_dismissChunks(${jsq(moduleId)})">✕</button>
        </div>
        <span class="v3ob-rico">${open ? '▲' : '▼'}</span>
      </div>
      ${rows}
    </div>`;
  }

  function _renderGroupSeq(unit) {
    const { seqId, items } = unit;
    const total = items[0]?.seqTotal || items.length;
    const sentCount = items.filter(i => i.status === 'sent').length;
    const source = (items[0]?.source || '').replace('v3-','');
    const seqLabel = items[0]?.meta?.seqLabel || (source || 'Sequence');
    const nextItem = items.find(i => i.status === 'needs_approval');
    const open = !!_expanded['grp:seq:' + seqId];

    const stepRows = open ? items.map((item, idx) => {
      const isSent = item.status === 'sent';
      const isBlocked = item.status === 'blocked';
      const stepIco = isSent ? '✓' : isBlocked ? '⏸' : '→';
      const stepColor = isSent ? '#7ee787' : isBlocked ? 'var(--c-text3)' : 'var(--c-accent)';
      return _groupMemberRow(item, `
        <span style="font-size:9px;color:${stepColor};width:10px;flex-shrink:0;text-align:center">${stepIco}</span>
        <span class="v3ob-subrow-label" title="${_esc(item.label || item.step || '')}">${_esc(item.label || item.step || 'step '+(idx+1))}</span>
        ${!isBlocked && !isSent ? `<div class="v3ob-ract" onclick="event.stopPropagation()">${_compactActions(item)}</div>` : ''}
      `);
    }).join('') : '';

    return `<div class="v3ob-group v3ob-group--seq" style="margin-bottom:3px;border:1px solid var(--c-border,#30363d);border-radius:6px;overflow:hidden">
      <div class="v3ob-group-header" style="padding:6px 10px" onclick="window.__v3ob_toggleGroup('seq',${jsq(seqId)})" title="Collapse / expand group">
        <span class="v3ob-group-icon">⛓</span>
        <span class="v3ob-group-label">${_esc(seqLabel)}</span>
        <span class="v3ob-group-meta">${sentCount}/${total}</span>
        <div class="v3ob-group-actions">
          ${nextItem ? `<button class="v3ob-ab v3ob-ab-bc" onclick="event.stopPropagation();window.__v3ob_broadcast(${jsq(nextItem.id)})">▶</button>` : ''}
          <button class="v3ob-ab v3ob-ab-rm" onclick="event.stopPropagation();window.__v3ob_dismissSeq(${jsq(seqId)})">✕</button>
        </div>
        <span class="v3ob-rico">${open ? '▲' : '▼'}</span>
      </div>
      ${stepRows}
    </div>`;
  }

  // ── Filter logic ───────────────────────────────────────────────────────────

  const PENDING_STATUSES = ['needs_approval', 'approved', 'auto_eligible', 'broadcasting'];

  function _filterItems(items, filter) {
    switch (filter) {
      case 'pending': return items.filter(i => PENDING_STATUSES.includes(i.status));
      case 'sent': return items.filter(i => i.status === 'sent');
      case 'failed': return items.filter(i => ['failed','blocked','rejected'].includes(i.status));
      case 'log': return items.filter(i => i.type === 'system_log' || i.status === 'info');
      // 'all' excludes log entries but includes rejected
      default: return items.filter(i => i.type !== 'system_log' && i.status !== 'info');
    }
  }

  // ── Render pipeline bar ────────────────────────────────────────────────────

  function _renderPipeline(items) {
    const counts = {};
    items.forEach(i => { counts[i.status] = (counts[i.status] || 0) + 1; });

    // No manual approval step anymore: queued drafts are broadcast-ready.
    const steps = ['needs_approval', 'broadcasting', 'sent'];
    const parts = [];
    steps.forEach((s, idx) => {
      const n = counts[s] || 0;
      const active = n > 0 ? ' active' : '';
      parts.push(`<span class="v3ob-pill${active}" style="${n > 0 ? 'border-color:' + _statusColor(s) + ';color:' + _statusColor(s) : ''}">${_statusLabel(s)} ${n}</span>`);
      if (idx < steps.length - 1) parts.push(`<span class="v3ob-arrow">→</span>`);
    });

    const blocked  = (counts['blocked']  || 0);
    const failed   = (counts['failed']   || 0);
    const rejected = (counts['rejected'] || 0);
    if (blocked  > 0) parts.push(`<span class="v3ob-pill red">Blocked ${blocked}</span>`);
    if (failed   > 0) parts.push(`<span class="v3ob-pill red">Failed ${failed}</span>`);
    if (rejected > 0) parts.push(`<span class="v3ob-pill" style="background:rgba(244,63,94,.12);border-color:rgba(244,63,94,.35);color:#f43f5e">Rejected ${rejected}</span>`);

    return `<div class="v3ob-pipeline">${parts.join('')}</div>`;
  }

  // ── Render single card ─────────────────────────────────────────────────────

  // Compact action buttons (always visible in row header)
  function _compactActions(item) {
    const eid = _esc(item.id);
    if (item.type === 'system_log' || item.status === 'info')
      return `<button class="v3ob-ab v3ob-ab-rm" onclick="window.__v3ob_remove(${jsq(item.id)})">✕</button>`;
    if (item.status === 'sent')
      return item.txid ? `<a class="v3ob-ab-link" href="https://whatsonchain.com/tx/${_esc(item.txid)}" target="_blank" rel="noopener">↗</a>` : '';
    if (item.status === 'broadcasting') {
      // BUG #2/#4 (52-long-tour-bugs.md): a draft that gets stuck at
      // 'broadcasting' — the executor's promise never resolves/rejects (no
      // markSent, no markFailed) — used to render ONLY this "…" spinner
      // forever, with zero interactive controls: no retry, no delete, not
      // even in the Failed tab. Every real broadcast this session completed
      // within a few seconds, so a status that's still 'broadcasting' well
      // past that window is a strong signal of exactly that stuck state, not
      // a normal in-flight send. STUCK_MS is deliberately generous (60s) to
      // never interrupt a genuinely in-progress broadcast (multi-attempt SC
      // retries with backoff can legitimately take ~10s, see shell.js
      // _RETRY_BACKOFF_MS) — only offers the escape hatch once that's no
      // longer a plausible explanation.
      const since = Number(item.updatedAt || item.createdAt || 0);
      const STUCK_MS = 60000;
      if (since && (Date.now() - since) > STUCK_MS) {
        return `<button class="v3ob-ab v3ob-ab-bc" onclick="window.__v3ob_broadcast(${jsq(item.id)})" title="Stuck at 'broadcasting' — retry">↩</button>` +
               `<button class="v3ob-ab v3ob-ab-rm" onclick="window.__v3ob_remove(${jsq(item.id)})" aria-label="Discard this stuck draft. Nothing is sent; the draft is removed from the outbox." title="Discard stuck draft (nothing is broadcast)">✕</button>`;
      }
      return `<span style="font-size:10px;color:var(--c-text3)">…</span>`;
    }
    // Wait-node drafts (agent flows, MindMap CLTV): no TX to broadcast — they
    // wait for an on-chain condition. Merged in from the old shell `approvals`
    // view (which this module now fully replaces); handlers live on window.__v3.
    if (item.type === 'wait')
      return `<button class="v3ob-ab v3ob-ab-bc" title="Check chain" onclick="window.__v3&&window.__v3.checkWaitCondition(${jsq(item.id)})">🔍</button>` +
             `<button class="v3ob-ab v3ob-ab-ok" title="Mark done" onclick="window.__v3&&window.__v3.markWaitDone(${jsq(item.id)})">✅</button>` +
             `<button class="v3ob-ab v3ob-ab-rm" onclick="window.__v3ob_remove(${jsq(item.id)})">✕</button>`;
    if (item.status === 'rejected')
      return `<button class="v3ob-ab v3ob-ab-ok" onclick="window.__v3ob_recover(${jsq(item.id)})">↩</button>` +
             `<button class="v3ob-ab v3ob-ab-rm" onclick="window.__v3ob_remove(${jsq(item.id)})">✕</button>`;
    if (item.status === 'blocked')
      return `<span style="font-size:9px;color:var(--c-text3);padding:0 4px">⏸</span>` +
             `<button class="v3ob-ab v3ob-ab-rm" onclick="window.__v3ob_remove(${jsq(item.id)})">✕</button>`;
    if (item.status === 'failed')
      return `<button class="v3ob-ab v3ob-ab-bc" onclick="window.__v3ob_broadcast(${jsq(item.id)})" title="Retry">↩</button>` +
             `<button class="v3ob-ab v3ob-ab-rm" onclick="window.__v3ob_remove(${jsq(item.id)})">✕</button>`;
    // needs_approval / approved / auto_eligible → broadcast directly
    return `<button class="v3ob-ab v3ob-ab-bc" onclick="window.__v3ob_broadcast(${jsq(item.id)})" ${_bcastA11y(item)}>📤</button>` +
           `<button class="v3ob-ab v3ob-ab-rm" onclick="window.__v3ob_remove(${jsq(item.id)})" aria-label="Delete this draft from the outbox. Nothing is sent; the draft is discarded." title="Delete draft (nothing is broadcast)">✕</button>`;
  }

  // О16 + Фаза 6.8 (irreversibility-audit-2026-08-10.md) — closed together on
  // purpose, because they were one gap, not two: this is the single screen every
  // outgoing transaction of the platform crosses, and it had ZERO aria-* and ZERO
  // words about irreversibility. A sighted user saw a 📤 emoji; a screen-reader
  // user heard "button". Neither was told that pressing it spends real money that
  // cannot be recalled.
  //
  // Deliberately an ACCESSIBLE NAME + title, not a confirm() dialog: this runs on
  // the live broadcast path, whose own header comment documents a history of
  // regressions found only by browser testing, and a modal here would change
  // control flow for every existing caller (bundle/chunk loops call
  // __v3ob_broadcast N times — N modals). Naming the button honestly is the part
  // that is both correct and safe; a confirmation step, if wanted, belongs at the
  // policy layer where requireCosignAboveSats already lives.
  // C3 remainder (flows-contracts-aaa-development-plan-2026-08-15.md §3) — the
  // trust/irreversibility text existed ONLY as aria-label+title (О16/Фаза 6.8,
  // irreversibility-audit-2026-08-10.md): honest for a screen reader, invisible
  // to a sighted user unless they hover. Single source of truth here so the
  // VISIBLE line (detailHtml's warnLine, below) and the accessible name can
  // never diverge into two different claims about the same button.
  // What this draft really spends. `item.sats` is only the amount LOCKED into
  // an output the draft builds itself; a wallet payment carries its money in
  // paymentOutputs and leaves item.sats at 0 — so the irreversibility warning
  // used to read a bare "Broadcast this transaction" on the one kind of draft
  // that actually sends someone money. Found 2026-09-25 wiring USD into the
  // Outbox: the dollar figure was missing because the satoshi figure was too.
  function _spendSats(item) {
    const locked = Number(item && item.sats) || 0;
    const outs = Array.isArray(item && item.paymentOutputs) ? item.paymentOutputs : [];
    const payees = Array.isArray(item && item.meta && item.meta.payees) ? item.meta.payees : [];
    return [...outs, ...payees].reduce((sum, o) => sum + (Number(o && (o.sats ?? o.satoshis)) || 0), locked);
  }

  // '≈$12.34' beside an amount. A draft priced in dollars carries the rate it
  // was agreed at (meta.fx) and is restated from THAT — never re-priced at
  // today's number, which would quietly change what the person approved.
  // Falls back to the live cached rate for drafts that were never priced, and
  // to nothing at all when there is no rate: an empty string is honest, a
  // stale guess is not.
  function _usd(item, sats) {
    const fx = window.bitclaw && window.bitclaw.fx;
    if (!fx || !(sats > 0)) return '';
    const pinned = item && item.meta && item.meta.fx;
    if (pinned && Number(pinned.rate) > 0) return '≈' + fx.fmtUsdAmount(fx.satsToUsd(sats, Number(pinned.rate)));
    return fx.fmtSats(sats);
  }

  function _irrevText(item) {
    const sats = _spendSats(item);
    const usd = _usd(item, sats);
    const what = sats > 0
      ? `Broadcast this transaction and spend ${sats.toLocaleString('en-US')} satoshi${usd ? ' (' + usd.replace('≈', '') + ')' : ''}`
      : 'Broadcast this transaction';
    // Every branch says it, including the 0-sat one: an OP_RETURN record with no
    // payment is still a permanent, public, unrecallable chain write — which is
    // exactly the thing docs/reviews/phase2-2-privacy-observer-view says users
    // are not told about.
    const warn = sats > 0
      ? 'This cannot be undone or recalled once broadcast.'
      : 'This writes a permanent public record to the blockchain and cannot be undone.';
    return { sats, what, warn, label: `${what}. ${warn}` };
  }
  function _bcastA11y(item) {
    const label = _irrevText(item).label;
    return `aria-label="${_esc(label)}" title="${_esc(label)}"`;
  }
  // Mirrors _compactActions' fallthrough condition (the branch that renders
  // the 📤 broadcast button with _bcastA11y attached) — used to gate the
  // VISIBLE warning line below so it only appears where the button it
  // describes is actually on screen, not on sent/failed/rejected/blocked/
  // wait/info cards where broadcasting isn't the next action.
  function _isBroadcastable(item) {
    return item.type !== 'system_log' && item.type !== 'wait' &&
      !['info', 'sent', 'broadcasting', 'rejected', 'blocked', 'failed'].includes(item.status);
  }

  function _renderCard(item) {
    const id = item.id;
    const eid = _esc(id);
    const expanded = !!_expanded[id];
    const isInfo = item.type === 'system_log' || item.status === 'info';
    const ts = item.updatedAt || item.createdAt;
    const ago = ts ? _ago(ts) : '';
    const recType = (item.record && !isInfo) ? String(item.record).split('|')[0] : '';

    const typeBadge = recType ? `<span class="v3ob-tbadge">${_esc(recType)}</span>` : '';
    const seqBadge  = (item.seqTotal > 1) ? `<span class="v3ob-sbadge">${_esc(item.seqStep||'?')}/${_esc(item.seqTotal)}</span>` : '';
    const srcBadge  = item.source ? `<span class="v3ob-srcbadge">${_esc(item.source.replace('v3-',''))}</span>` : '';
    // Workflow gates (Этап 1): unresolved txid placeholder / conf-gate / wait timeout
    const hasPh     = item.record && String(item.record).includes('{{');
    const phBadge   = hasPh ? `<span class="v3ob-sbadge" title="References the txid of an earlier bundle step — wired automatically when that step broadcasts" style="color:#a78bfa;border-color:rgba(167,139,250,.4)">⧉ txid←step</span>` : '';
    const confBadge = (item.status === 'blocked' && item.meta?.awaitConfTxid)
      ? `<span class="v3ob-sbadge" title="Waiting for ${Math.max(1, Number(item.meta.requireConf||1))} confirmation(s) of ${_esc(String(item.meta.awaitConfTxid).slice(0,12))}…" style="color:#f59e0b;border-color:rgba(245,158,11,.4)">⛓ conf</span>` : '';
    // v2 plan Фаза 2.2/5.4: a contract_step placeholder that's been materialized
    // sits 'blocked' — not because something upstream failed, but because the
    // REAL scrypt draft it created is what actually needs approving/broadcasting
    // now. Point at it instead of leaving the user staring at a bare "Blocked".
    const materializedBadge = (item.status === 'blocked' && item.meta?.materializedDraftId)
      ? `<span class="v3ob-sbadge" title="Prepared as a real contract draft — approve & broadcast that one to complete this step" style="color:#58a6ff;border-color:rgba(88,166,255,.4)">⛓→ draft</span>` : '';
    const _wc = item.waitCondition || item.meta?.waitCondition;
    // v2 plan Фаза 5.4 — human-readable gate description for a blocked/pending
    // wait step, instead of leaving the user staring at a bare "Blocked" with no
    // idea WHAT it's blocked on. Covers every waitCondition.verify kind added
    // across Фаза 1-4 (docsig/state/actor_done/timer) + the plain default.
    const gateBadge = (item.type === 'wait' && _wc && !['sent', 'failed', 'rejected'].includes(item.status))
      ? `<span class="v3ob-sbadge" title="This step is waiting on a chain condition to auto-complete" style="color:#a78bfa;border-color:rgba(167,139,250,.4)">⏳ ${_esc(_gateDescription(_wc))}</span>` : '';
    const _wcToMs = _wc && Number(_wc.timeout) > 0 ? (Number(_wc.timeout) >= 1e8 ? Number(_wc.timeout) : Number(_wc.timeout) * 1000) : 0;
    const waitTimeoutBadge = (item.type === 'wait' && _wcToMs && item.createdAt && !['sent','failed','rejected'].includes(item.status))
      ? (() => {
          const left = item.createdAt + _wcToMs - Date.now();
          return left > 0
            ? `<span class="v3ob-sbadge" title="Auto-fails if the condition isn't met in time" style="color:#3b82f6;border-color:rgba(59,130,246,.4)">⏱ ${Math.ceil(left/60000)}m</span>`
            : `<span class="v3ob-sbadge" style="color:#f87171;border-color:rgba(248,113,113,.4)">⏱ expired</span>`;
        })() : '';

    // No status dot/badge — queued drafts are just "ready", and that's the implicit
    // default. Failure is surfaced by the inline error line below instead.
    const headerHtml = `
      <div class="v3ob-row-hdr" onclick="window.__v3ob_toggle(${jsq(id)})">
        <span class="v3ob-rlabel" title="${_esc(item.label || id)}">${_esc(item.label || id)}</span>
        ${typeBadge}${seqBadge}${phBadge}${confBadge}${materializedBadge}${gateBadge}${waitTimeoutBadge}${srcBadge}
        ${ago ? `<span class="v3ob-rtime">${_esc(ago)}</span>` : ''}
        <div class="v3ob-ract" onclick="event.stopPropagation()">${_compactActions(item)}</div>
        <span class="v3ob-rico">${expanded ? '▲' : '▼'}</span>
      </div>`;

    // Inline error — always visible (no need to expand) when a broadcast failed.
    const errorHtml = (item.status === 'failed' && item.error)
      ? `<div class="v3ob-error-inline">⚠ ${_esc(item.error)}</div>`
      : '';

    let detailHtml = '';
    if (expanded) {
      // C3 remainder (flows-contracts-aaa-development-plan-2026-08-15.md §3) —
      // this used to be sats-only ("⚠ Locking N sats", silent on the 0-sat
      // case) and was the only VISIBLE trace of the exact same warning that
      // _bcastA11y already speaks as aria-label+title on the button below —
      // a sighted user reviewing the expanded card before pressing 📤 saw
      // nothing about irreversibility unless they hovered. Same text
      // (_irrevText), both places, so the two can never diverge; gated on
      // _isBroadcastable so it doesn't appear on cards where 📤 isn't offered.
      const satsWarn = _isBroadcastable(item)
        ? `<div class="v3ob-fee-line"><span class="v3ob-sats-warn">⚠ ${_esc(_irrevText(item).label)}</span></div>` : '';
      detailHtml = `<div class="v3ob-rdetail">
        ${isInfo && item.detail ? `<div class="v3ob-detail-line" style="margin-bottom:6px">${_esc(item.detail)}</div>` : ''}
        ${!isInfo ? _renderTxInfo(item) : ''}
        ${satsWarn}
        ${item.record && !isInfo ? _renderDecoded(item) : ''}
        ${_renderExpanded(item)}
      </div>`;
    }

    const extraClass = isInfo ? ' v3ob-card--info' : item.status === 'rejected' ? ' v3ob-card--rejected' : item.status === 'failed' ? ' v3ob-card--failed' : '';
    return `<div class="v3ob-card${extraClass}" id="v3ob-card-${eid}">${headerHtml}${errorHtml}${detailHtml}</div>`;
  }

  /** The picture an NFT draft is about to publish: nobody should send one unseen. */
  function _pictureOf(item) {
    const m = item.plannedActionKind === 'ordinal_inscribe' && !['sent', 'rejected'].includes(item.status) ? item.meta || {} : {};
    if (!/^image\/(png|jpeg|gif|webp)$/.test(m.contentType || '') || !/^([0-9a-f]{2})+$/.test(m.contentHex || '')) return '';
    let bin = ''; for (let i = 0; i < m.contentHex.length; i += 2) bin += String.fromCharCode(parseInt(m.contentHex.substr(i, 2), 16));
    return `<img alt="The picture of this NFT" src="data:${_esc(m.contentType)};base64,${btoa(bin)}" style="display:block;width:min(100%,280px);border-radius:4px;margin:0 0 10px">`;
  }
  /** Who else is paid by an NFT draft, and how much: the author's fee of the app it was made in, the price of a seed. */
  function _payeeOf(item) {
    const list = Array.isArray(item.meta?.payees) ? item.meta.payees : [];
    if (list.length) return `<div><div class="v3ob-section-label">Payment, asked for by the app</div>${list.map(p => `<div style="font-size:13px;line-height:1.5;overflow-wrap:anywhere;margin-bottom:6px">${_esc(Number(p.cents) || 0)}¢ · ${_esc(Number(p.satoshis).toLocaleString('en-US'))} sat to ${_esc(p.address)}<br><span style="color:var(--c-text2)">for ${(Array.isArray(p.works) ? p.works : []).map(w => `<a style="color:var(--c-accent)" href="https://whatsonchain.com/tx/${_esc(w)}" target="_blank" rel="noopener">record ${_esc(String(w).slice(0, 8))}…</a>`).join(', ')}, which this address signed</span></div>`).join('')}</div>`;
    const p = item.plannedActionKind === 'ordinal_inscribe' ? item.meta?.payTo : null; if (!p?.address) return '';
    return `<div><div class="v3ob-section-label">Payment</div><div style="font-size:13px;line-height:1.5;overflow-wrap:anywhere">${_esc(Number(p.satoshis).toLocaleString('en-US'))} sat${item.meta.payFor ? ', ' + _esc(item.meta.payFor) : ''}<br><span style="color:var(--c-text2)">to ${_esc(p.address)}</span></div></div>`;
  }
  function _renderExpanded(item) {
    let html = '<div class="v3ob-expanded">' + _pictureOf(item) + _payeeOf(item);

    // Full raw record
    if (item.record) {
      html += `<div>
        <div class="v3ob-section-label">Raw Record</div>
        <div class="v3ob-record-full">${_esc(String(item.record))}</div>
      </div>`;
    }

    // Anchors
    if (item.anchors && item.anchors.length > 0) {
      html += `<div>
        <div class="v3ob-section-label">Anchors (${item.anchors.length})</div>
        <div class="v3ob-anchors">
          ${item.anchors.map(a => `<span class="v3ob-anchor-tag">${_esc(a)}</span>`).join('')}
        </div>
      </div>`;
    }

    // Actual entered values — the concrete data a signer needs to verify
    // before broadcasting (constructor/init state for scrypt_deploy, method
    // call params for scrypt_call, form fields / payment / escrow / grant
    // specs for other draft types). Added 2026-09-02: none of this was
    // rendered anywhere before signing — only `meta`/`scaffold` (template
    // bookkeeping, e.g. templateId/recipe field *names*) showed up below,
    // so a user reviewing e.g. a blindEscrow deploy card in Outbox had no
    // way to visually confirm "are these really the seller/buyer/arbiter
    // addresses I entered?" without trusting the form it came from.
    const valueSections = [
      ['Constructor / Init State', item.initState],
      ['Call Params', item.params],
      ['Form Fields', item.formFields],
      ['Payment Outputs', item.paymentOutputs],
      ['Escrow Spec', item.escrowSpec],
      ['Grant Spec', item.grantSpec],
    ];
    valueSections.forEach(([label, val]) => {
      if (val == null) return;
      const entries = Array.isArray(val)
        ? val.map((v, i) => [String(i), v])
        : (typeof val === 'object' ? Object.entries(val) : null);
      if (!entries || entries.length === 0) return;
      html += `<div>
        <div class="v3ob-section-label">${_esc(label)}</div>
        <div class="v3ob-meta-table">
          ${entries.map(([k, v]) => {
            const str = typeof v === 'object' ? JSON.stringify(v) : String(v);
            const short = str.length > 160 ? str.slice(0, 160) + '…' : str;
            return `<div class="v3ob-meta-row">
              <span class="v3ob-meta-key">${_esc(k)}</span>
              <span class="v3ob-meta-val">${_esc(short)}</span>
            </div>`;
          }).join('')}
        </div>
      </div>`;
    });

    // Context: source, step, app, agent, profile
    const ctx = [];
    if (item.source) ctx.push(['source', item.source]);
    if (item.step) ctx.push(['step', item.step]);
    if (item.appId) ctx.push(['appId', item.appId]);
    if (item.agentId) ctx.push(['agentId', item.agentId]);
    if (item.plannedActionKind) ctx.push(['actionKind', item.plannedActionKind]);
    if (item.profileId) ctx.push(['profileId', item.profileId]);
    if (ctx.length) {
      html += `<div>
        <div class="v3ob-section-label">Context</div>
        <div class="v3ob-meta-table">
          ${ctx.map(([k,v]) => `<div class="v3ob-meta-row">
            <span class="v3ob-meta-key">${_esc(k)}</span>
            <span class="v3ob-meta-val">${_esc(String(v))}</span>
          </div>`).join('')}
        </div>
      </div>`;
    }

    // Meta payload
    const meta = item.meta || {};
    const scaffold = item.scaffold || {};
    const metaEntries = [];
    Object.keys(meta).forEach(k => metaEntries.push([k, meta[k]]));
    Object.keys(scaffold).forEach(k => metaEntries.push(['scaffold.' + k, scaffold[k]]));

    if (metaEntries.length > 0) {
      html += `<div>
        <div class="v3ob-section-label">Payload</div>
        <div class="v3ob-meta-table">
          ${metaEntries.map(([k, v]) => {
            const str = typeof v === 'object' ? JSON.stringify(v) : String(v);
            const short = str.length > 80 ? str.slice(0, 80) + '…' : str;
            return `<div class="v3ob-meta-row">
              <span class="v3ob-meta-key">${_esc(k)}</span>
              <span class="v3ob-meta-val">${_esc(short)}</span>
            </div>`;
          }).join('')}
        </div>
      </div>`;
    }

    // History
    const history = item.history || [];
    if (history.length > 0) {
      html += `<div>
        <div class="v3ob-section-label">History</div>
        <div class="v3ob-history">
          ${history.map(h => {
            const at = h.at ? new Date(h.at).toLocaleTimeString() : '';
            return `<div class="v3ob-history-entry">
              <span class="v3ob-history-at">${_esc(at)}</span>
              <span class="v3ob-history-event">${_esc(h.event || '')}</span>
              <span class="v3ob-history-detail">${_esc(h.detail || '')}</span>
            </div>`;
          }).join('')}
        </div>
      </div>`;
    }

    // (error text is shown inline on the card via .v3ob-error-inline — no dup here)

    html += '</div>';
    return html;
  }

  // NOTE: per-row actions are rendered by _compactActions() (always-visible row
  // header). The old labeled-button _renderActions() was an unused leftover from an
  // earlier layout — removed. The single destructive action is the ✕ (remove); there
  // is no separate "Reject" anymore (it was the opposite of the removed Approve step).

  // ── Render list ────────────────────────────────────────────────────────────

  async function _renderList() {
    const listEl = document.getElementById('v3ob-list');
    if (!listEl || !_ctx) return;

    const items = await _fetchItems();
    const filtered = _filterItems(items, _activeFilter);

    if (filtered.length === 0) {
      const msgs = {
        pending: ['No pending items.', 'Actions ready to broadcast will appear here.'],
        sent: ['Nothing sent yet.', 'Successfully broadcast transactions appear here.'],
        failed: ['No failures.', 'Failed items will appear here.'],
        all: ['Your outbox is empty.', 'Actions queued for broadcast will appear here.'],
      };
      const [title, sub] = msgs[_activeFilter] || msgs.all;
      listEl.innerHTML = `<div class="v3ob-empty">
        <div class="v3ob-empty-icon">📭</div>
        <div class="v3ob-empty-title">${title}</div>
        <div class="v3ob-empty-sub">${sub}</div>
      </div>`;
      return;
    }

    listEl.innerHTML = filtered.map(_renderCard).join('');
  }

  // ── Main render ────────────────────────────────────────────────────────────

  function _render() {
    if (!_container) return;
    _injectStyles();

    const items_placeholder = `<div class="v3ob-list" id="v3ob-list"><div class="v3ob-empty"><div class="v3ob-empty-icon">📭</div><div class="v3ob-empty-title">Loading…</div></div></div>`;

    // No approval workflow anymore — 'approved'/'auto_eligible' legacy statuses
    // fold into Pending (see PENDING_STATUSES); no separate tab for them.
    const tabs = ['all', 'pending', 'sent', 'failed', 'log'];
    const tabLabels = { all: 'All', pending: 'Pending', sent: 'Sent', failed: 'Failed', log: '📋 Log' };
    const tabsHtml = tabs.map(t =>
      `<button class="v3ob-tab${_activeFilter === t ? ' active' : ''}" onclick="window.__v3ob_setFilter('${t}')">${tabLabels[t]}</button>`
    ).join('');

    const _returnPage = window.__v3?.outboxReturnPage;
    const _backBtn = _returnPage
      ? `<button onclick="window.__v3?.outboxReturn?.()" style="background:transparent;border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);border-radius:6px;padding:4px 12px;font-size:12px;cursor:pointer">← Back</button>`
      : '';
    _container.innerHTML = `
      <div class="v3ob-wrap">
        <div class="v3ob-header">
          <span class="v3ob-title">📤 Outbox</span>
          <div style="display:flex;gap:8px;align-items:center">
            ${_backBtn}
            <a href="/help#outbox" target="_blank" rel="noopener" title="Handbook — what a draft is, what approving costs, and how policies work"
               style="text-decoration:none;font-size:11px;font-weight:600;color:var(--c-text3,#8b949e);border:1px solid var(--c-border,#30363d);border-radius:5px;padding:3px 8px;white-space:nowrap">❓ Help</a>
            <button class="v3ob-clear-sent" id="v3ob-clear-btn" style="display:none" onclick="window.__v3ob_clearSent()">Clear Sent</button>
          </div>
        </div>
        <div class="v3ob-tabs">${tabsHtml}</div>
        <div id="v3ob-autobar"></div>
        ${items_placeholder}
      </div>
    `;

    _renderAutoBar();
    _renderListAndPipeline();
  }

  /* ── "Auto-broadcast is on" ───────────────────────────────────────────────
   * Analysis 2026-08-22 §5.5. Both critical bugs from the 2026-08-21 browser QA
   * were, underneath their different mechanisms, the same thing: a background
   * timer sending transactions the person did not know was switched on.
   * bc.autoprocess writes an audit-log entry per send and nothing else — a
   * record you go looking for after being surprised, which is the wrong order.
   *
   * Two facts, and they are separate on purpose. A policy with no timer sends
   * nothing; a timer with no policy sends nothing. Collapsing them into one
   * "auto: on/off" light would be wrong half the time, and this bar exists
   * precisely because a half-true status is what people act on.
   *
   * The third line is the other half of the shared queue (listForeign): drafts
   * parked here that belong to a different wallet. They are visible and they
   * are refused — so "why is nothing sending?" has an answer on screen rather
   * than only in the log. */
  async function _renderAutoBar() {
    const el = document.getElementById('v3ob-autobar');
    if (!el) return;
    const bc = _ctx && _ctx.bitclaw;
    if (!bc) return;

    let policies = [], armed = false, foreign = [];
    try { policies = (await bc.settings?.listAutoPolicies?.()) || []; } catch {}
    try { armed = !!bc.autoprocess?.isRunning?.(); } catch {}
    try { foreign = (await bc.outbox?.listForeign?.()) || []; } catch {}

    const rows = [];

    if (policies.length) {
      const MODE_LABEL = {
        auto_publish_no_spend: 'publishes zero-cost records',
        auto_message_only:     'sends messages',
        auto_under_limit:      'spends up to the cap',
        auto_my_assigned_steps:'runs steps assigned to me',
      };
      const named = policies.map(p =>
        `<b>${_esc(p.entityId === 'global' ? 'everything' : p.entityId)}</b> — ${_esc(MODE_LABEL[p.mode] || p.mode)}`
      ).join('; ');
      rows.push(`<div>⚡ <b>Auto-broadcast is on.</b> Matching drafts leave this device without a click: ${named}.
        ${armed ? '' : '<br><span style="opacity:.8">The timer is not running in this tab, so nothing is being sent from here right now.</span>'}</div>`);
    } else if (armed) {
      rows.push(`<div>🕒 The auto-broadcast timer is running, but no policy is set to auto — every draft still waits for you.</div>`);
    }

    if (foreign.length) {
      rows.push(`<div>🔒 ${foreign.length} draft${foreign.length === 1 ? '' : 's'} here ${foreign.length === 1 ? 'was' : 'were'} prepared by a different wallet.
        ${foreign.length === 1 ? 'It stays' : 'They stay'} visible and cannot be broadcast until that wallet is reconnected — broadcasting now would sign with the wrong key.</div>`);
    }

    if (!rows.length) { el.innerHTML = ''; return; }

    el.innerHTML = `<div style="border:1px solid var(--c-border,#30363d);background:var(--c-bg2,#161b22);border-radius:8px;
        padding:8px 10px;margin-bottom:12px;font-size:11.5px;line-height:1.55;color:var(--c-text2,#8b949e);display:grid;gap:6px">
      ${rows.join('')}
      <div><a href="#" onclick="window.__v3?.nav?.('policy');return false" style="color:var(--c-accent,#58a6ff);text-decoration:none">Review policies →</a></div>
    </div>`;
  }

  // Safely render a single list block — one broken draft must not bring
  // down the whole list (otherwise the "Loading…" placeholder hangs forever).
  function _safeRenderUnit(u) {
    try {
      if (u.kind === 'bundle') return _renderGroupBundle(u);
      if (u.kind === 'seq')    return _renderGroupSeq(u);
      if (u.kind === 'cd')     return _renderGroupCd(u);
      return _renderCard(u.item);
    } catch (e) {
      console.warn('[v3-outbox] render unit failed', e, u);
      const id = _esc(u.item?.id || u.bundleId || u.seqId || '?');
      return `<div class="v3ob-card" style="border-color:var(--c-red,#f85149)">
        <div class="v3ob-card-header"><span class="v3ob-status-badge" style="background:#f8514922;border:1px solid #f8514955;color:#f85149">render error</span>
        <span class="v3ob-label">Item ${id} could not be displayed</span></div>
      </div>`;
    }
  }

  async function _renderListAndPipeline() {
    let items = [];
    try {
      items = await _fetchItems();
    } catch (e) {
      console.warn('[v3-outbox] fetch failed', e);
      items = [];
    }

    // § deep link /v3/outbox/<id> (and setExpanded) — if the target draft is a
    // member of a group, open that group too, or its row stays hidden behind
    // the now-collapsed-by-default header.
    const openTarget = items.find(i => i && _expanded[i.id]
      && (i.bundleId || i.seqId || (i.meta?.chunkTotal || 0) > 1));
    if (openTarget) {
      if (openTarget.bundleId) _expanded['grp:bundle:' + openTarget.bundleId] = true;
      if (openTarget.seqId) _expanded['grp:seq:' + openTarget.seqId] = true;
      if ((openTarget.meta?.chunkTotal || 0) > 1) _expanded['grp:cd:' + openTarget.meta.moduleId] = true;
    }

    // Pipeline (must not bring down the list)
    const pipelineEl = document.getElementById('v3ob-pipeline');
    if (pipelineEl) { try { pipelineEl.innerHTML = _renderPipeline(items); } catch (e) { console.warn('[v3-outbox] pipeline render', e); } }

    // Clear sent button
    const clearBtn = document.getElementById('v3ob-clear-btn');
    if (clearBtn) clearBtn.style.display = items.some(i => i.status === 'sent') ? '' : 'none';

    // List — fallback to container query if getElementById fails (detached DOM edge case)
    let listEl = document.getElementById('v3ob-list');
    if (!listEl && _container) listEl = _container.querySelector('#v3ob-list');
    if (!listEl) {
      // DOM not ready yet — retry once after a tick
      await new Promise(r => setTimeout(r, 50));
      listEl = document.getElementById('v3ob-list') || (_container && _container.querySelector('#v3ob-list'));
    }
    if (!listEl) return;

    try {
      const filtered = _filterItems(items, _activeFilter);
      if (filtered.length === 0) {
        const msgs = {
          pending: ['No pending items.', 'Actions ready to broadcast will appear here.'],
          sent: ['Nothing sent yet.', 'Successfully broadcast transactions appear here.'],
          failed: ['No failures.', 'Failed broadcasts will appear here.'],
          all: ['Your outbox is empty.', 'Actions queued for broadcast will appear here.'],
        };
        const [title, sub] = msgs[_activeFilter] || msgs.all;
        listEl.innerHTML = `<div class="v3ob-empty">
          <div class="v3ob-empty-icon">📭</div>
          <div class="v3ob-empty-title">${title}</div>
          <div class="v3ob-empty-sub">${sub}</div>
        </div>`;
      } else {
        const groups = _groupItems(filtered);
        listEl.innerHTML = groups.map(_safeRenderUnit).join('');
      }
    } catch (e) {
      console.error('[v3-outbox] list render failed', e);
      listEl.innerHTML = `<div class="v3ob-empty">
        <div class="v3ob-empty-icon">⚠️</div>
        <div class="v3ob-empty-title">Couldn't render the outbox</div>
        <div class="v3ob-empty-sub">${_esc(String(e && e.message || e))}</div>
      </div>`;
    }
  }

  // ── Global action handlers ─────────────────────────────────────────────────

  window.__v3ob_refresh = async function () {
    if (!_container) return;
    // The bar reports live facts — which wallet is connected, whether the timer
    // is armed, how many foreign drafts are parked. Refreshing the list without
    // it would leave a stale answer next to a fresh one, which is worse than no
    // answer at all.
    _renderAutoBar();
    await _renderListAndPipeline();
  };

  window.__v3ob_setFilter = function (filter) {
    _activeFilter = filter;
    _render();
  };

  window.__v3ob_toggle = function (id) {
    _expanded[id] = !_expanded[id];
    _renderListAndPipeline();
  };

  window.__v3ob_toggleGroup = function (kind, id) {
    _expanded['grp:' + kind + ':' + id] = !_expanded['grp:' + kind + ':' + id];
    _renderListAndPipeline();
  };

  window.__v3ob_broadcast = async function (id) {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc) return;

    // Get item
    let item;
    try {
      item = await bc.outbox.get(id);
    } catch (e) {
      console.warn('[v3-outbox] get failed', e);
      return;
    }
    if (!item) return;

    // Check wallet
    const walletReady = bc.wallet?.isConnected?.() || (bc.wallet && typeof bc.wallet.getWif === 'function' && !!bc.wallet.getWif());
    if (!walletReady) {
      _showCardStatusMsg(id, 'Connect wallet first', true);
      try { window.__v3?.nav?.('wallet'); } catch {}
      return;
    }

    // Update status to broadcasting
    try {
      if (typeof bc.outbox.update === 'function') {
        await bc.outbox.update(id, { status: 'broadcasting' });
      }
    } catch (_) {}
    _showCardStatusMsg(id, 'Broadcasting…', false);

    // Attempt broadcast
    try {
      let broadcastFn = null;
      if (typeof bc.broadcastDraft === 'function') {
        broadcastFn = () => bc.broadcastDraft(id);
      } else if (_ctx.bitclaw && typeof _ctx.bitclaw.broadcastDraft === 'function') {
        broadcastFn = () => _ctx.bitclaw.broadcastDraft(id);
      } else if (window.__v3 && typeof window.__v3.broadcastDraft === 'function') {
        broadcastFn = () => window.__v3.broadcastDraft(id);
      }

      if (!broadcastFn) throw new Error('No broadcastDraft function available');

      await broadcastFn();
      // No follow-up status write here: bc.broadcastDraft() already called
      // bc.outbox.markSent(id, realTxid) internally for every branch — a
      // second, redundant bc.outbox.update(id, {status:'sent', txid:...})
      // used to run here, and its shallow merge ({...prev, ...patch})
      // clobbered the already-correct txid with `undefined` whenever
      // broadcastFn()'s return value didn't happen to carry a .txid
      // property (several broadcastDraft branches return differently-shaped
      // results, or nothing) — JSON.stringify then silently drops an
      // undefined-valued key, so the outbox permanently "forgot" the txid
      // of a transaction it had just correctly recorded and broadcast.
      await window.__v3ob_refresh();

    } catch (err) {
      console.warn('[v3-outbox] broadcast error', err);
      // Same reasoning as above: bc.broadcastDraft() already calls
      // bc.outbox.markFailed(id, err.message) internally on every branch's
      // own catch — no need to duplicate it here.
      await window.__v3ob_refresh();
    }
  };

  // Hard remove — permanently deletes from outbox
  window.__v3ob_remove = async function (id) {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc || !bc.outbox) return;
    try {
      if (typeof bc.outbox.remove === 'function') await bc.outbox.remove(id);
      else if (typeof bc.outbox.reject === 'function') await bc.outbox.reject(id);
    } catch (e) { console.warn('[v3-outbox] remove error', e); }
    await window.__v3ob_refresh();
  };

  // Soft reject — marks as 'rejected', stays in outbox, recoverable
  window.__v3ob_reject = async function (id) {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc?.outbox) return;
    try {
      if (typeof bc.outbox.reject === 'function') await bc.outbox.reject(id);
    } catch (e) { console.warn('[v3-outbox] reject error', e); }
    await window.__v3ob_refresh();
  };

  // Recover — resets rejected/failed item back to needs_approval
  window.__v3ob_recover = async function (id) {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc?.outbox) return;
    try {
      if (typeof bc.outbox.recover === 'function') await bc.outbox.recover(id);
      else await bc.outbox.update(id, { status: 'needs_approval', error: null });
    } catch (e) { console.warn('[v3-outbox] recover error', e); }
    await window.__v3ob_refresh();
  };

  window.__v3ob_clearSent = async function () {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc || !bc.outbox) return;
    try {
      if (typeof bc.outbox.clearSent === 'function') {
        await bc.outbox.clearSent();
      }
    } catch (e) {
      console.warn('[v3-outbox] clearSent error', e);
    }
    await window.__v3ob_refresh();
  };

  // Broadcast every pending draft in a bundle, in order. (Used to be
  // "__v3ob_approveBundle", a leftover of the removed approval step that only
  // flipped statuses to 'approved' and never actually sent anything.)
  window.__v3ob_broadcastBundle = async function (bundleId) {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc?.outbox) return;
    const items = await bc.outbox.list().catch(() => []);
    const bundleItems = items.filter(i => i.bundleId === bundleId && !['sent','failed','rejected','broadcasting'].includes(i.status));
    for (const item of bundleItems) {
      // BUG-03 (browser QA 2026-08-21) — re-read the status instead of trusting
      // the snapshot taken before the loop started. A dependent step ('blocked'
      // until its seqPrevId broadcasts) is normally unblocked by the previous
      // iteration's markSent, which is why the snapshot deliberately includes
      // blocked items — but when the predecessor FAILS, nothing unblocks it and
      // the old code went ahead and broadcast a step whose prerequisite never
      // landed. Stop the chain there instead.
      const cur = await bc.outbox.get(item.id).catch(() => null);
      if (!cur || ['sent','failed','rejected','broadcasting'].includes(cur.status)) continue;
      if (cur.status === 'blocked') break;
      try { await window.__v3ob_broadcast(item.id); } catch (e) { console.warn('[v3-outbox] bundle broadcast', item.id, e); }
    }
    await window.__v3ob_refresh();
  };

  // Broadcast every pending CD chunk for a moduleId, in chunk order (§ 4.4).
  // Sequential on purpose — see _renderGroupCd. __v3ob_broadcast already
  // handles per-item status transitions and failure marking; a failed chunk
  // stops nothing here (the rest still try — each chunk is an independent
  // TX; retry just the failed one afterwards).
  window.__v3ob_broadcastChunks = async function (moduleId) {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc?.outbox) return;
    const items = await bc.outbox.list().catch(() => []);
    const chunkItems = items
      .filter(i => i.meta?.moduleId === moduleId && (i.meta?.chunkTotal || 0) > 1
        && !['sent','failed','rejected','broadcasting'].includes(i.status))
      .sort((a, b) => (a.meta?.chunkIndex || 0) - (b.meta?.chunkIndex || 0));
    for (const item of chunkItems) {
      try { await window.__v3ob_broadcast(item.id); } catch (e) { console.warn('[v3-outbox] chunk broadcast', item.id, e); }
    }
    await window.__v3ob_refresh();
  };

  window.__v3ob_dismissChunks = async function (moduleId) {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc?.outbox) return;
    const items = await bc.outbox.list().catch(() => []);
    const chunkItems = items.filter(i => i.meta?.moduleId === moduleId && (i.meta?.chunkTotal || 0) > 1 && i.status !== 'sent');
    for (const item of chunkItems) {
      try {
        if (typeof bc.outbox.remove === 'function') await bc.outbox.remove(item.id);
        else if (typeof bc.outbox.reject === 'function') await bc.outbox.reject(item.id);
      } catch {}
    }
    await window.__v3ob_refresh();
  };

  window.__v3ob_dismissBundle = async function (bundleId) {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc?.outbox) return;
    const items = await bc.outbox.list().catch(() => []);
    const bundleItems = items.filter(i => i.bundleId === bundleId);
    for (const item of bundleItems) {
      try {
        if (typeof bc.outbox.remove === 'function') await bc.outbox.remove(item.id);
        else if (typeof bc.outbox.reject === 'function') await bc.outbox.reject(item.id);
      } catch {}
    }
    await window.__v3ob_refresh();
  };

  window.__v3ob_dismissSeq = async function (seqId) {
    if (!_ctx) return;
    const bc = _ctx.bitclaw;
    if (!bc?.outbox) return;
    const items = await bc.outbox.list().catch(() => []);
    const seqItems = items.filter(i => i.seqId === seqId && i.status !== 'sent');
    for (const item of seqItems) {
      try {
        if (typeof bc.outbox.remove === 'function') await bc.outbox.remove(item.id);
        else if (typeof bc.outbox.reject === 'function') await bc.outbox.reject(item.id);
      } catch {}
    }
    await window.__v3ob_refresh();
  };

  // ── Inline status message helper ───────────────────────────────────────────

  function _showCardStatusMsg(id, msg, isError) {
    // Purely cosmetic (inline status line on the card) — must never throw,
    // since callers on the real-broadcast path don't wrap this call in
    // try/catch and a thrown error here would abort the broadcast itself
    // before it starts.
    try {
      const card = document.getElementById('v3ob-card-' + id);
      if (!card) return;
      let msgEl = card.querySelector('.v3ob-inline-status');
      if (!msgEl) {
        msgEl = document.createElement('div');
        msgEl.className = 'v3ob-inline-status';
        // О16 — the ONLY channel that reports "Broadcasting…" / "sent" / the
        // failure reason was colour + text appearing silently in the DOM. A
        // screen-reader user got no notification at all that the money-moving
        // action they just triggered had succeeded or failed. aria-live="polite"
        // (not "assertive") because these messages follow a deliberate user
        // action — they should be announced at the next natural pause, not
        // interrupt mid-sentence. role="status" implies polite too; both are set
        // because older screen readers honour only one of them.
        msgEl.setAttribute('role', 'status');
        msgEl.setAttribute('aria-live', 'polite');
        msgEl.setAttribute('aria-atomic', 'true');
        const actions = card.querySelector('.v3ob-ract');
        if (actions) actions.parentNode.insertBefore(msgEl, actions.nextSibling);
        else card.appendChild(msgEl);
      }
      msgEl.className = 'v3ob-inline-status ' + (isError ? 'v3ob-status-err' : 'v3ob-status-msg');
      msgEl.textContent = msg;
    } catch (e) { console.warn('[v3-outbox] _showCardStatusMsg failed', e); }
  }

  // ── Module registration ────────────────────────────────────────────────────

  // MCP bridge (llm-agent-flows-contracts-mcp-plan §10.6): a local MCP server
  // assembles outbox-ready drafts (real compiler capture / WF_CTRL frames) and
  // places them in deploy/dev/_mcp-outbox.json next to the served app. This
  // hook imports unseen drafts into the REAL outbox via bc.outbox.addDraft so
  // the deep link /v3/outbox/<draftId> lands on a live card. Ids are minted
  // fresh per assemble, so the id ledger is a sufficient duplicate guard.
  // Signing + broadcast stay in the browser — the server never holds keys.
  const _MCP_IMPORT_LEDGER = 'bc_v3_mcp_imported';
  const _MCP_PUSH_BUFFER = 'bc_v3_mcp_push_buffer';
  async function _importMCPPending(dlDraft) {
    try {
      const bcRef = _ctx && _ctx.bitclaw;
      if (!bcRef || typeof bcRef.outbox?.addDraft !== 'function') return;
      // Local-first: drafts live in THIS browser only. The chat widget pushes
      // them live via SSE into the bc_v3_mcp_push_buffer, we drain it here —
      // nothing is fetched from the gateway or CDN, so the shared pending file
      // is never a public source of draft metadata.
      let drafts = [];
      try {
        const buffered = JSON.parse(localStorage.getItem(_MCP_PUSH_BUFFER) || '[]');
        if (Array.isArray(buffered) && buffered.length) drafts.push(...buffered);
        // NB: the buffer is NOT cleared here. It used to be emptied before the
        // addDraft loop below, which destroyed anything the chat widget wrote
        // into the same key while the loop ran (review 2026-09-02, P1-10).
        // The buffer is rewritten once at the end, re-read, keeping only ids
        // this pass did not handle.
      } catch {}
      if (!drafts.length) return;
      let ledger = [];
      try { ledger = JSON.parse(localStorage.getItem(_MCP_IMPORT_LEDGER) || '[]'); } catch {}
      const seen = new Set(ledger);
      const fresh = drafts.filter(d => d && d.id && !seen.has(d.id));
      if (!fresh.length) return;
      const failedBuffer = [];
      for (const d of fresh) {
        // marked so autoprocess never sends an assistant's draft on its own (core.js checkAndProcess)
        try { bcRef.outbox.addDraft({ ...d, meta: { ...(d.meta || {}), viaWebMcp: true } }); ledger.push(d.id); }
        catch (e) { console.warn('[v3-outbox] MCP import failed for', d.id, e); failedBuffer.push(d); }
      }
      try {
        const cur = JSON.parse(localStorage.getItem(_MCP_IMPORT_LEDGER) || '[]');
        const merged = [...new Set([...(Array.isArray(cur) ? cur : []), ...ledger])];
        localStorage.setItem(_MCP_IMPORT_LEDGER, JSON.stringify(merged.slice(-500)));
      } catch {}
      // rewrite the buffer from its CURRENT contents, dropping only what this
      // pass handled and re-adding the failures
      try {
        const handled = new Set(drafts.map(d => d && d.id).filter(Boolean));
        let now = [];
        try { now = JSON.parse(localStorage.getItem(_MCP_PUSH_BUFFER) || '[]'); } catch {}
        if (!Array.isArray(now)) now = [];
        const keep = new Map();
        for (const d of now) if (d && d.id && !handled.has(d.id)) keep.set(d.id, d);
        for (const d of failedBuffer) if (d && d.id) keep.set(d.id, d);
        localStorage.setItem(_MCP_PUSH_BUFFER, JSON.stringify([...keep.values()].slice(-200)));
      } catch {}
      window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
      // The deep-link scroll fires at mount+150ms before the fetch resolves;
      // retry once now that the imported card actually exists.
      if (dlDraft) setTimeout(() => { try {
        const _card = document.getElementById('v3ob-card-' + dlDraft);
        if (_card) { _card.scrollIntoView({ block: 'center', behavior: 'smooth' }); _card.style.outline = '2px solid #a78bfa'; }
      } catch {} }, 60);
    } catch {}
  }

  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules.outbox = {
    meta: { title:'Outbox', icon:'📤', soul: "# Outbox (v3-outbox.js)\n\n## Purpose\nUI module for the transaction queue. Registered in window.BitClawV2Modules.outbox.\n\n## Architecture\n- bc.outbox (shell service) — state machine: needs_approval(=Ready) → broadcasting → sent/failed\n- The approval step was REMOVED (2026-07): a queued draft is immediately \"Ready\", the only actions are 📤 Broadcast and ✕ Delete. The 'needs_approval'/'approved' statuses remain only as storage values (not renamed for compatibility with persisted drafts and the API); both display as Ready\n- bc.txHistory — a persistent log of all broadcasts (bc_v3_tx_history, max 200)\n- SINGLE surface (2026-07): the shell's `approvals` route loads THIS module (moduleNames.approvals='outbox'); the old inline _approvalsView was removed. The module renders both wait nodes (🔍 Check Chain / ✅ Mark Done → window.__v3) and payout_intent. shell._loadApprovalsInner now just sends 'bc:outbox:updated'.\n- Pipeline view: node statuses with color coding\n- Grouping: bundleId (atomic groups) + seqId (dependent steps) + solo\n\n## Draft states (storage values)\nneeds_approval|approved|auto_eligible (all = Ready) → broadcasting → sent/failed/blocked\n\n## localStorage\nbc_v3_outbox — the queue (array)\nbc_v3_tx_history — history (max 200)\n\n## Key methods\nbc.outbox.addDraft(d) — add a draft\nbc.outbox.markSent(id, txid) — mark as sent + unblock the next seq\nbc.outbox.markFailed(id, err)\nbc.outbox.clearSent() — clear sent items\nbc.outbox.list({status, profileId}) — filtered list\n(bc.outbox.approve(id) — legacy API, not called from the UI)\n\n## Render fix (2026-05-31)\n_safeRenderUnit() — each item wrapped in try/catch, a broken item doesn't bring down the whole list.\nThe stuck 'Loading...' was fixed: the placeholder is always replaced even if rendering fails." },
    mount(container, ctx) {
      _ctx = ctx;
      _container = container;
      _activeFilter = 'all';
      _expanded = {};
      // §9.13 (5) — /v3/outbox/<draftId>: land expanded on one specific draft
      // ("open the Outbox and sign THIS" as a link, not prose). Drafts are
      // device-local, so a foreign or stale id just renders the normal list.
      const _dlDraft = (Array.isArray(ctx?.params) ? ctx.params : [])[0] || null;
      if (_dlDraft) _expanded[_dlDraft] = true;
      _importMCPPending(_dlDraft);
      _render();
      if (_dlDraft) setTimeout(() => { try {
        const _card = document.getElementById('v3ob-card-' + _dlDraft);
        if (_card) {
          _card.scrollIntoView({ block: 'center', behavior: 'smooth' });
          _card.style.outline = '2px solid #a78bfa';
          setTimeout(() => { try { _card.style.outline = ''; } catch {} }, 2600);
        }
      } catch {} }, 150);
      window.addEventListener('bc:outbox:updated', window.__v3ob_refresh);
    },
    unmount() {
      window.removeEventListener('bc:outbox:updated', window.__v3ob_refresh);
      _ctx = null;
      _container = null;
    },

    // Node harness only (local-test/*) — pure string-formatting helpers, DOM-free.
    __test: {
      gateDescription(wc) { return _gateDescription(wc); },
      irrevText(item) { return _irrevText(item); },
      isBroadcastable(item) { return _isBroadcastable(item); },
      renderCard(item) { return _renderCard(item); },
      setExpanded(id, val) { _expanded[id] = !!val; },
    },
  };

})();
