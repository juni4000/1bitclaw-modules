(function () {
  'use strict';
  // ── payroll.js — the ledger's other half: money going out on purpose ──────
  //
  // P1 item 6 of business-platform-gaps-2026-09-25. Two tabs, one module:
  //
  //   Payroll   a roster of people with amounts in DOLLARS, imported from a
  //             spreadsheet or typed, converted at one rate at the moment of
  //             the run, and queued as one batch of drafts.
  //   Bills     invoices other people sent US. Paste a pay link, see what it
  //             says, queue it. The same IV| record the customer screen reads —
  //             a supplier using this product is not a special case.
  //
  // What it does NOT do, stated plainly here and on the screen: it does not
  // run itself. `schedule` + `payment.vault` is headless in production and can
  // pay on a cadence without any key of the treasury's sitting in a runner —
  // but pointing this roster at it is an act of delegation, and the owner
  // makes that choice on a board, not by opening a screen.
  //
  // Every number comes from payroll-core.js so the planner a test proves and
  // the planner a person presses the button on are the same code.
  let _ctx = null, _root = null, _tab = 'payroll';

  let _balanceSats = null;
  const PC = () => (window.bc_payroll || null);
  const IC = () => (window.bc_invoice || null);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ROSTER_KEY = 'bc_v3_payroll_roster';
  const CAP_KEY = 'bc_v3_payroll_cap';

  // The roster is a list of people and what they are paid. It stays on this
  // device: publishing it would put every colleague's salary on a public chain
  // forever, which is not a trade-off to make on someone else's behalf.
  function _roster() { try { return JSON.parse(localStorage.getItem(ROSTER_KEY) || '[]'); } catch { return []; } }
  function _saveRoster(rows) { try { localStorage.setItem(ROSTER_KEY, JSON.stringify(rows)); } catch {} }
  function _cap() { const v = Number(localStorage.getItem(CAP_KEY)); return Number.isFinite(v) && v > 0 ? v : null; }

  function _css() {
    if (document.getElementById('v3-pay-css')) return;
    const st = document.createElement('style');
    st.id = 'v3-pay-css';
    st.textContent = `
      .pr-wrap{max-width:940px;margin:0 auto;padding:16px}
      .pr-h{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}
      .pr-title{font-size:18px;font-weight:800}
      .pr-tabs{display:flex;gap:2px}
      .pr-tab{background:var(--c-bg3,#161b22);border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);font-weight:600;font-size:12px;padding:5px 13px;cursor:pointer}
      .pr-tab:first-child{border-radius:6px 0 0 6px}.pr-tab:last-child{border-radius:0 6px 6px 0;border-left:none}
      .pr-tab.on{background:var(--c-accent,#f7931a);border-color:var(--c-accent,#f7931a);color:#000}
      .pr-btn{background:var(--c-bg3,#161b22);border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);font-weight:600;border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer}
      .pr-btn.pri{background:var(--c-accent,#f7931a);border:none;color:#000;font-weight:700}
      .pr-btn:disabled{opacity:.45;cursor:not-allowed}
      .pr-card{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:14px;margin-bottom:12px}
      .pr-tbl{width:100%;border-collapse:collapse;font-size:12px}
      .pr-tbl th{text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:var(--c-text2,#8b949e);padding:6px 8px;border-bottom:1px solid var(--c-border,#30363d)}
      .pr-tbl td{padding:5px 8px;border-bottom:1px solid var(--c-border,#30363d);vertical-align:middle}
      .pr-tbl td.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
      .pr-tbl input{box-sizing:border-box;width:100%;background:transparent;border:1px solid transparent;color:var(--c-text,#e6edf3);font-size:12px;padding:3px 5px;border-radius:4px}
      .pr-tbl input:focus{background:var(--c-bg,#0d1117);border-color:var(--c-border,#30363d);outline:none}
      .pr-blocked{color:var(--c-red,#f85149);font-size:11px}
      .pr-warn{background:rgba(247,147,26,.1);border:1px solid rgba(247,147,26,.4);color:var(--c-accent,#f7931a);border-radius:8px;padding:10px;font-size:12px;line-height:1.6;margin-bottom:12px}
      .pr-note{font-size:11px;color:var(--c-text3,#6b7280);line-height:1.7}
      .pr-empty{text-align:center;color:var(--c-text2,#8b949e);padding:36px 16px;font-size:13px;line-height:1.7}
      .pr-tot{display:flex;justify-content:space-between;align-items:baseline;border-top:1px solid var(--c-border,#30363d);margin-top:10px;padding-top:10px}
      .pr-tot .v{font-size:19px;font-weight:800;color:var(--c-accent,#f7931a)}
      @media(max-width:599px){ .pr-tbl th:nth-child(2),.pr-tbl td:nth-child(2){display:none} }
    `;
    document.head.appendChild(st);
  }

  function _shell(inner) {
    return `<div class="pr-wrap">
      <div class="pr-h">
        <div class="pr-title">💼 Pay out</div>
        <div class="pr-tabs">
          <button class="pr-tab ${_tab === 'payroll' ? 'on' : ''}" data-tab="payroll">Payroll</button>
          <button class="pr-tab ${_tab === 'bills' ? 'on' : ''}" data-tab="bills">Bills</button>
        </div>
      </div>
      ${inner}
    </div>`;
  }

  function _wireTabs() {
    _root.querySelectorAll('.pr-tab').forEach(b => {
      b.onclick = () => { _tab = b.getAttribute('data-tab'); _render(); };
    });
  }

  async function _render() {
    _tab === 'bills' ? _renderBills() : await _renderPayroll();
    _wireTabs();
  }

  // ── payroll ────────────────────────────────────────────────────────────────
  async function _renderPayroll() {
    const bc = _ctx.bitclaw;
    const roster = _roster();
    const rate = (bc.fx?.cachedRate?.() || null);
    const plan = PC().planRun(roster, {
      rate: rate ? rate.rate : null,
      capCents: _cap(),
      // `null` until the balance has actually been read: a run is only called
      // underfunded on a real reading, never on a failed one. The same reason
      // shell.js WARNS rather than blocks on a stale balance — an underfunded
      // transaction is rejected on broadcast at no cost, so refusing on a bad
      // reading is the more expensive mistake of the two.
      balanceSats: _balanceSats,
    });
    const money = PC().formatCents;
    _root.innerHTML = _shell(`
      ${plan.blockReason ? `<div class="pr-warn">${esc(plan.blockReason)}</div>` : ''}
      <div class="pr-card">
        ${roster.length ? `<table class="pr-tbl">
          <thead><tr><th>Name</th><th>Address</th><th class="num">USD</th><th class="num">Satoshi</th><th>Note</th><th></th></tr></thead>
          <tbody>${plan.lines.map((l, i) => `<tr>
            <td><input data-i="${i}" data-f="name" value="${esc(l.name)}"></td>
            <td style="font-family:'JetBrains Mono',monospace;font-size:10px"><input data-i="${i}" data-f="addr" value="${esc(l.addr)}"></td>
            <td class="num"><input data-i="${i}" data-f="amount" style="text-align:right" value="${l.cents == null ? '' : (l.cents / 100).toFixed(2)}"></td>
            <td class="num">${l.sats == null ? `<span class="pr-blocked" title="${esc(l.reason)}">blocked</span>` : l.sats.toLocaleString('en-US')}</td>
            <td><input data-i="${i}" data-f="note" value="${esc(l.note || '')}" placeholder="—"></td>
            <td><button class="pr-btn" data-del="${i}" title="Remove from the roster">✕</button></td>
          </tr>${l.payable ? '' : `<tr><td colspan="6" class="pr-blocked" style="padding-top:0">${esc(l.reason)}</td></tr>`}`).join('')}</tbody>
        </table>
        <div class="pr-tot">
          <div>
            <div style="font-weight:700">${plan.payableCount} to pay${plan.blockedCount ? ` · ${plan.blockedCount} blocked` : ''}</div>
            <div class="pr-note">${rate ? `converted at ${esc(money(Math.round(rate.rate * 100)))}/BSV` : 'no rate yet'}${plan.feeSats ? ` · ~${plan.feeSats.toLocaleString('en-US')} sat fees` : ''}</div>
          </div>
          <div style="text-align:right"><div class="v">${esc(money(plan.totalCents))}</div>
            <div class="pr-note">${plan.totalSats.toLocaleString('en-US')} sat</div></div>
        </div>` : `<div class="pr-empty">No one on the roster yet.<br>
          <span style="font-size:11px">Add a person, or import the spreadsheet you already keep — name, address and amount in dollars is enough.</span></div>`}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
          <button class="pr-btn" id="pr-add">+ Add person</button>
          <button class="pr-btn" id="pr-import">Import CSV</button>
          ${roster.length ? `<button class="pr-btn" id="pr-export">Export CSV</button>` : ''}
          <button class="pr-btn" id="pr-cap">${_cap() ? 'Cap: ' + esc(money(_cap())) : 'Set a cap'}</button>
          <span style="flex:1"></span>
          <button class="pr-btn pri" id="pr-run" ${PC().canRun(plan) ? '' : 'disabled'}>Queue ${plan.payableCount || ''} payment${plan.payableCount === 1 ? '' : 's'} →</button>
        </div>
        <div class="pr-note" style="margin-top:10px">
          Nothing is signed here. Each person becomes one draft in your Outbox, with the dollar amount and the rate it was converted at recorded on it —
          so the journal can say what the run cost in dollars long after the price has moved.
        </div>
      </div>
      <div class="pr-card">
        <div style="font-weight:700;font-size:13px;margin-bottom:5px">Paying on a schedule</div>
        <div class="pr-note">
          This screen does not run itself. The rail for that already exists and is live — a <strong>schedule</strong> step feeding
          <strong>payment.vault</strong> pays on a cadence without any key to the treasury sitting in a runner, because the vault's own rules
          bound what can leave. Pointing this roster at it is an act of delegation, so it is done deliberately on a board rather than by
          a toggle here.
        </div>
      </div>`);

    _root.querySelectorAll('.pr-tbl input').forEach(inp => {
      inp.onchange = () => {
        const rows = _roster();
        const i = Number(inp.getAttribute('data-i'));
        const f = inp.getAttribute('data-f');
        if (!rows[i]) return;
        if (f === 'amount') rows[i].amount = inp.value;
        else rows[i][f] = inp.value;
        // Store what was typed, not what was parsed: re-parsing on every render
        // means a half-typed address shows its own error instead of vanishing.
        _saveRoster(rows.map(r => ({ name: r.name, addr: r.addr, amount: r.amount != null ? r.amount : (r.cents / 100).toFixed(2), cadence: r.cadence, note: r.note, paused: r.paused })));
        _render();
      };
    });
    _root.querySelectorAll('[data-del]').forEach(b => {
      b.onclick = () => { const rows = _roster(); rows.splice(Number(b.getAttribute('data-del')), 1); _saveRoster(rows); _render(); };
    });
    document.getElementById('pr-add').onclick = () => { const rows = _roster(); rows.push({ name: '', addr: '', amount: '' }); _saveRoster(rows); _render(); };
    document.getElementById('pr-import').onclick = () => _importCsv();
    const exp = document.getElementById('pr-export');
    if (exp) exp.onclick = () => _exportCsv();
    document.getElementById('pr-cap').onclick = () => _setCap();
    document.getElementById('pr-run').onclick = () => _queueRun(plan);
    if (!rate) bc.fx?.getRate?.().then(q => { if (q) _render(); }).catch(() => {});
    if (_balanceSats == null) _readBalance().then(n => { if (n != null) { _balanceSats = n; _render(); } }).catch(() => {});
  }

  // The wallet's spendable total, from the same UTXO source the tx builder
  // uses — so "can this run be funded?" is answered by the coins that would
  // actually pay for it, not by a number cached on another screen.
  async function _readBalance() {
    const bc = _ctx && _ctx.bitclaw;
    const addr = bc?.wallet?.getAddress?.();
    if (!addr || !bc.bsv?.fetchUtxos) return null;
    try {
      const utxos = await bc.bsv.fetchUtxos(addr);
      if (!Array.isArray(utxos)) return null;
      return utxos.reduce((s, u) => s + (Number(u.satoshis ?? u.value) || 0), 0);
    } catch { return null; }
  }

  function _importCsv() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.csv,text/csv,text/plain';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const text = await f.text();
      const r = PC().parseCsv(text);
      if (!r.ok) { _ctx.bitclaw.ui?.toast?.(r.error); alert('Could not read that file: ' + r.error); return; }
      const rows = _roster().concat(r.rows.map(x => ({ name: x.name, addr: x.addr, amount: (x.cents / 100).toFixed(2), cadence: x.cadence, note: x.note })));
      _saveRoster(rows);
      // Rejected rows are shown, not swallowed — see payroll-core's own note.
      if (r.errors.length) {
        alert(`Imported ${r.rows.length}. ${r.errors.length} row(s) were NOT imported:\n\n`
          + r.errors.map(e => `line ${e.line} (${e.name}): ${e.error}`).join('\n'));
      }
      _render();
    };
    inp.click();
  }

  function _exportCsv() {
    const rows = _roster().map(r => PC().parseRow(r)).filter(p => p.ok).map(p => p.row);
    const blob = new Blob([PC().renderCsv(rows)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'payroll.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async function _setCap() {
    const cur = _cap();
    const v = prompt('Refuse any run above this many dollars (blank to remove the cap):', cur ? (cur / 100).toFixed(2) : '');
    if (v === null) return;
    if (!v.trim()) { try { localStorage.removeItem(CAP_KEY); } catch {} _render(); return; }
    const cents = PC()._amountToCents(v);
    if (cents == null || cents <= 0) { alert('That is not a dollar amount.'); return; }
    try { localStorage.setItem(CAP_KEY, String(cents)); } catch {}
    _render();
  }

  async function _queueRun(stalePlan) {
    const bc = _ctx.bitclaw;
    const fx = await bc.fx?.quote?.();
    if (!fx) { alert('No exchange rate is available right now, so dollar amounts cannot be converted.'); return; }
    // Re-plan at the rate we are actually going to record. The plan on screen
    // was drawn from the cached rate; signing against a number the person never
    // saw is the thing this whole screen exists to prevent, so if the two
    // disagree the run stops and re-renders rather than going ahead.
    const plan = PC().planRun(_roster(), { rate: fx.rate, capCents: _cap() });
    if (!PC().canRun(plan)) { _render(); alert(plan.blockReason || 'This run cannot be queued.'); return; }
    if (plan.totalCents !== stalePlan.totalCents || plan.payableCount !== stalePlan.payableCount) {
      _render();
      alert(`The rate moved while this was open. The run is now ${PC().formatCents(plan.totalCents)} for ${plan.payableCount} people — check it and press again.`);
      return;
    }
    const from = bc.wallet?.getAddress?.();
    let queued = 0;
    for (const l of plan.lines) {
      if (!l.payable) continue;
      try {
        await bc.outbox.addDraft({
          label: `💼 Payroll · ${l.name} · ${PC().formatCents(l.cents)}`,
          type: 'payment', record: null, anchors: [], sats: 0,
          source: 'v3-payroll', step: 'payroll:run',
          plannedActionKind: 'wallet_payment',
          paymentOutputs: [{ toAddr: l.addr, sats: l.sats }],
          meta: { toAddr: l.addr, amountSats: l.sats, from, fx, amountUsd: l.cents / 100, category: 'Payroll', payee: l.name },
        });
        queued++;
      } catch (e) { /* keep going: one failed draft must not strand the rest */ }
    }
    window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
    if (queued < plan.payableCount) alert(`Queued ${queued} of ${plan.payableCount}. Check the Outbox — the rest could not be queued.`);
    _ctx.navigate('outbox');
  }

  // ── bills ──────────────────────────────────────────────────────────────────
  function _renderBills() {
    _root.innerHTML = _shell(`
      <div class="pr-card">
        <div style="font-weight:700;font-size:13px;margin-bottom:6px">A bill someone sent you</div>
        <div class="pr-note" style="margin-bottom:10px">
          Paste the pay link (or just its transaction id). The bill is read straight off the chain — what you see here is what the issuer
          published, not what an email claimed.
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <input id="pr-bill-in" placeholder="https://1bitclaw.com/pay/… or a txid" style="flex:1;min-width:220px;box-sizing:border-box;padding:7px 9px;font-size:12px;background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px">
          <button class="pr-btn pri" id="pr-bill-go">Look it up</button>
        </div>
        <div id="pr-bill-out" style="margin-top:12px"></div>
      </div>`);
    document.getElementById('pr-bill-go').onclick = () => _lookupBill();
    document.getElementById('pr-bill-in').addEventListener('keydown', (e) => { if (e.key === 'Enter') _lookupBill(); });
  }

  async function _lookupBill() {
    const bc = _ctx.bitclaw;
    const out = document.getElementById('pr-bill-out');
    const raw = String(document.getElementById('pr-bill-in').value || '').trim();
    const m = raw.match(/([0-9a-f]{64})/i);
    if (!m) { out.innerHTML = `<div class="pr-blocked">That does not contain a transaction id. A pay link looks like /pay/&lt;64 hex characters&gt;.</div>`; return; }
    const txid = m[1].toLowerCase();
    out.innerHTML = `<div class="pr-note">Reading the chain…</div>`;
    const tx = await bc.v2data.fetchTx(txid).catch(() => null);
    let inv = null;
    // asm STRING, not the vout object — see invoice.js's _recordOf for what
    // passing the object silently does.
    for (const v of (tx?.vout || tx?.outputs || [])) {
      const asm = v?.scriptPubKey?.asm || v?.script?.asm || v?.locking_script || '';
      const dec = asm ? bc.v2data._decodeOpReturn(asm) : null;
      if (dec && String(dec).startsWith('IV|')) { inv = IC().parseInvoice(dec); break; }
    }
    if (!inv) { out.innerHTML = `<div class="pr-blocked">No invoice in that transaction. Either the link is wrong, or the bill has not been broadcast yet.</div>`; return; }
    out.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap">
        <div><div style="font-weight:700">${esc(inv.no)}${inv.issuerName ? ' · ' + esc(inv.issuerName) : ''}</div>
          <div class="pr-note">${inv.items.length} line${inv.items.length === 1 ? '' : 's'}${inv.due ? ' · due ' + esc(inv.due) : ''}</div></div>
        <div style="text-align:right"><div style="font-size:18px;font-weight:800;color:var(--c-accent,#f7931a)">${esc(IC().formatMoney(inv.amount, inv.ccy))}</div>
          <div class="pr-note">${inv.sats.toLocaleString('en-US')} sat</div></div>
      </div>
      <div class="pr-note" style="margin-top:8px">Pays ${esc(inv.payAddr)}</div>
      <div style="display:flex;gap:8px;margin-top:10px">
        <button class="pr-btn pri" id="pr-bill-pay">Queue this payment →</button>
      </div>
      <div class="pr-note" style="margin-top:8px">
        The satoshi figure is the issuer's, fixed when they wrote the bill. Paying it settles the invoice at their address —
        which is how they can tell it was you without asking.
      </div>`;
    document.getElementById('pr-bill-pay').onclick = async () => {
      try {
        await bc.outbox.addDraft({
          label: `🧾 Bill ${inv.no} · ${IC().formatMoney(inv.amount, inv.ccy)}`,
          type: 'payment', record: null, anchors: [], sats: 0,
          source: 'v3-payroll', step: 'bill:pay',
          plannedActionKind: 'wallet_payment',
          paymentOutputs: [{ toAddr: inv.payAddr, sats: inv.sats }],
          meta: { toAddr: inv.payAddr, amountSats: inv.sats, from: bc.wallet?.getAddress?.(),
                  fx: inv.fx, amountUsd: inv.amount / 100, category: 'Supplier', ref: inv.no, invoiceTxid: txid },
        });
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        _ctx.navigate('outbox');
      } catch (e) { out.innerHTML += `<div class="pr-blocked">Could not queue it: ${esc(e?.message || e)}</div>`; }
    };
  }

  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['payroll'] = {
    meta: { title: 'Pay out', icon: '💼', color: '#f7931a', version: '1.0.0' },
    mount(container, ctx) {
      _root = container; _ctx = ctx; _css();
      try {
        if (!PC() || !IC()) { container.innerHTML = `<div class="pr-empty">payroll-core.js / invoice-core.js are not loaded.</div>`; return; }
        const [p0] = ctx.params || [];
        _tab = p0 === 'bills' ? 'bills' : 'payroll';
        _render();
      } catch (e) {
        container.innerHTML = `<div class="pr-wrap"><div class="pr-empty">Pay out could not start: ${esc(e?.message || e)}</div></div>`;
      }
    },
    unmount() { _root = null; _ctx = null; },
  };
})();
