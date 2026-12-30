(function () {
  'use strict';
  // ── invoice.js — bills a business can send, and a customer can pay ─────────
  //
  // P0-3 of docs/plans/business-platform-gaps-2026-09-25.md. Two screens, one
  // small module, the wf-invite.js arrangement and for the same reason:
  //
  //   'invoice'  the issuer's side — the bills I have sent, what each is worth,
  //              which are paid, and the form that creates one.
  //   'pay'      /pay/<txid> — what the CUSTOMER opens. Someone who has never
  //              heard of this product, on a phone, from a link in an email.
  //              It must load fast, explain itself, and show a QR. It pulls in
  //              nothing else: no flows, no contracts, no wallet required.
  //
  // What the record means, how the money is computed and why each invoice gets
  // its own address all live in invoice-core.js — this file only draws it and
  // queues drafts. Nothing here signs or broadcasts: every write goes to the
  // Outbox, like every other write in this product.
  let _ctx = null, _root = null, _pollTimer = null;

  const IC = () => (window.bc_invoice || null);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Where this wallet's own invoices are indexed. Private by derivation: only
  // the holder of the WIF can compute this address, so only they can list what
  // they have billed. A customer never needs it — they arrive with a txid.
  async function _indexAddr(bc) {
    const wif = bc.wallet?.getWif?.();
    if (!wif) return null;
    try { return (await bc.v2keys.deriveChildKey(wif, ':invoices')).address; } catch { return null; }
  }

  // The invoice's own receiving address. Sequence numbers are dense from 0 so a
  // wallet restored elsewhere can rediscover its invoices by walking them — the
  // same gap-limit recovery the optical gifts use.
  async function _payKey(bc, seq) {
    const wif = bc.wallet?.getWif?.();
    const suffix = IC()?.payKeySuffix(seq);
    if (!wif || !suffix) return null;
    try { return await bc.v2keys.deriveChildKey(wif, suffix); } catch { return null; }
  }

  function _css() {
    if (document.getElementById('v3-inv-css')) return;
    const st = document.createElement('style');
    st.id = 'v3-inv-css';
    st.textContent = `
      .inv-wrap{max-width:860px;margin:0 auto;padding:16px}
      .inv-h{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap}
      .inv-title{font-size:18px;font-weight:800}
      .inv-btn{background:var(--c-accent,#f7931a);border:none;color:#000;font-weight:700;border-radius:6px;padding:7px 14px;font-size:13px;cursor:pointer}
      .inv-btn.ghost{background:var(--c-bg3,#161b22);border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);font-weight:600}
      .inv-card{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:14px;margin-bottom:10px}
      .inv-row{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
      .inv-no{font-weight:700;font-size:14px}
      .inv-amt{font-size:18px;font-weight:800;color:var(--c-accent,#f7931a);white-space:nowrap}
      .inv-sub{font-size:11px;color:var(--c-text2,#8b949e);margin-top:3px}
      .inv-pill{display:inline-block;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:700}
      .inv-pill.unpaid{background:rgba(139,148,158,.15);color:var(--c-text2,#8b949e)}
      .inv-pill.partial{background:rgba(247,147,26,.15);color:var(--c-accent,#f7931a)}
      .inv-pill.paid{background:rgba(35,134,54,.2);color:#3fb950}
      .inv-pill.overpaid{background:rgba(35,134,54,.2);color:#3fb950}
      .inv-empty{text-align:center;color:var(--c-text2,#8b949e);padding:40px 16px;font-size:13px;line-height:1.6}
      .inv-li{display:grid;grid-template-columns:1fr auto auto auto;gap:8px;align-items:center;margin-bottom:6px}
      .inv-li input{box-sizing:border-box;width:100%;padding:6px 8px;font-size:12px;background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:5px}
      .inv-li .lt{font-size:12px;font-weight:700;min-width:74px;text-align:right}
      .inv-x{background:none;border:none;color:var(--c-text3,#6b7280);cursor:pointer;font-size:14px;padding:0 4px}
      .inv-f{margin-bottom:10px}
      .inv-f label{display:block;font-size:11px;color:var(--c-text2,#8b949e);margin-bottom:3px}
      .inv-f input,.inv-f textarea{box-sizing:border-box;width:100%;padding:7px 9px;font-size:12px;background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px}
      .inv-tot{display:flex;justify-content:space-between;align-items:baseline;border-top:1px solid var(--c-border,#30363d);margin-top:10px;padding-top:10px}
      .inv-err{color:var(--c-red,#f85149);font-size:12px;margin:8px 0;display:none}
      /* The customer's screen. Deliberately plainer and bigger than the app. */
      .pay-wrap{max-width:460px;margin:0 auto;padding:20px 16px}
      .pay-card{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:14px;padding:20px;text-align:center}
      .pay-amt{font-size:32px;font-weight:800;margin:6px 0 2px}
      .pay-sats{font-size:13px;color:var(--c-text2,#8b949e)}
      .pay-qr{background:#fff;padding:12px;border-radius:10px;display:inline-block;margin:16px 0}
      .pay-qr img,.pay-qr canvas{display:block;width:200px;height:200px}
      .pay-addr{font-family:'JetBrains Mono',monospace;font-size:11px;word-break:break-all;background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);border-radius:8px;padding:10px;margin-top:6px}
      .pay-lines{text-align:left;margin:14px 0;font-size:12px}
      .pay-lines .l{display:flex;justify-content:space-between;gap:10px;padding:4px 0;border-bottom:1px solid var(--c-border,#30363d)}
      .pay-note{font-size:11px;color:var(--c-text3,#6b7280);line-height:1.6;margin-top:14px}
      @media(max-width:599px){ .inv-li{grid-template-columns:1fr;gap:4px} .pay-amt{font-size:28px} }
    `;
    document.head.appendChild(st);
  }

  // ── issuer: list ───────────────────────────────────────────────────────────
  async function _renderList() {
    const bc = _ctx.bitclaw;
    const addr = bc.wallet?.getAddress?.();
    if (!addr) {
      _root.innerHTML = `<div class="inv-wrap"><div class="inv-empty">Connect a wallet to send invoices.<br><span style="font-size:11px">An invoice needs a key: each one gets its own receiving address, derived from yours.</span></div></div>`;
      return;
    }
    _root.innerHTML = `<div class="inv-wrap">
      <div class="inv-h"><div class="inv-title">🧾 Invoices</div>
        <div><button class="inv-btn" id="inv-new">New invoice</button></div></div>
      <div id="inv-list"><div class="inv-empty">Loading…</div></div>
    </div>`;
    document.getElementById('inv-new').onclick = () => _renderCreate();
    const list = document.getElementById('inv-list');
    const invoices = await _loadMine().catch(() => []);
    if (!invoices.length) {
      list.innerHTML = `<div class="inv-empty">No invoices yet.<br>
        <span style="font-size:11px">A bill you send from here has a number, line items, a due date and an address of its own — and a link your customer can open without any of this software.</span></div>`;
      return;
    }
    list.innerHTML = invoices.map(r => {
      const inv = r.invoice;
      const st = r.status || { state: 'unpaid' };
      const pending = r.received && r.received.unconfirmed > 0;
      const paidStr = st.state === 'unpaid' ? 'Awaiting payment'
        : `${st.got.toLocaleString('en-US')} sat received${pending ? ' · not yet confirmed' : ''}`;
      return `<div class="inv-card">
        <div class="inv-row">
          <div>
            <div class="inv-no">${esc(inv.no)}${inv.toName ? ' · ' + esc(inv.toName) : ''}</div>
            <div class="inv-sub">${esc(paidStr)}${inv.due ? ' · due ' + esc(inv.due) : ''}</div>
          </div>
          <div style="text-align:right">
            <div class="inv-amt">${esc(IC().formatMoney(inv.amount, inv.ccy))}</div>
            <div class="inv-sub">${inv.sats.toLocaleString('en-US')} sat</div>
          </div>
        </div>
        <div style="margin-top:9px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="inv-pill ${esc(st.state)}">${esc(st.state)}</span>
          <button class="inv-btn ghost" data-open="${esc(r.txid)}">Open pay link</button>
          <button class="inv-btn ghost" data-copy="${esc(r.txid)}">Copy link</button>
        </div>
      </div>`;
    }).join('');
    list.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => _ctx.navigate('pay', [b.getAttribute('data-open')]); });
    list.querySelectorAll('[data-copy]').forEach(b => {
      b.onclick = async () => {
        const url = location.origin + '/pay/' + b.getAttribute('data-copy');
        try { await navigator.clipboard.writeText(url); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy link'; }, 1500); } catch {}
      };
    });
  }

  // Read this wallet's own invoice index off chain, then ask each invoice's own
  // address what arrived there. Two round trips per invoice is affordable
  // because the list is a person's own billing, not a feed.
  async function _loadMine() {
    const bc = _ctx.bitclaw;
    const idx = await _indexAddr(bc);
    if (!idx) return [];
    const hist = await bc.v2data.fetchHistory(idx).catch(() => []);
    const out = [];
    for (const h of (hist || []).slice(-100).reverse()) {
      const txid = h.tx_hash || h.txid;
      if (!txid) continue;
      const tx = await bc.v2data.fetchTx(txid).catch(() => null);
      if (!tx) continue;
      const rec = _recordOf(bc, tx);
      const inv = rec ? IC().parseInvoice(rec) : null;
      if (!inv) continue;
      const received = await _receivedAt(bc, inv.payAddr);
      out.push({ txid, invoice: inv, received, status: IC().paymentStatus(inv, received.total) });
    }
    return out;
  }

  // _decodeOpReturn takes a whole tx or ONE output's `asm` STRING — handing it
  // a vout OBJECT makes it look for `.vout`/`.outputs` inside that output, find
  // nothing, and return null every time. That is how a real, correctly
  // broadcast invoice read as "Invoice not found" on the live pay page
  // (2026-09-25). Scanning per-output rather than passing the tx is deliberate:
  // a transaction may carry more than one record, and this one wants the IV|.
  function _recordOf(bc, tx) {
    try {
      for (const v of (tx.vout || tx.outputs || [])) {
        const asm = v?.scriptPubKey?.asm || v?.script?.asm || v?.locking_script || '';
        const dec = asm ? bc.v2data._decodeOpReturn(asm) : null;
        if (dec && String(dec).startsWith('IV|')) return dec;
      }
    } catch {}
    return null;
  }

  // What has arrived at an invoice's own address, spent or not. `/unspent`
  // alone would report a bill as unpaid the moment its money was swept into the
  // treasury, which is exactly backwards.
  //
  // `zeroConf: true` is NOT optional here, and the reason is the first minute
  // of every invoice's life. WhatsOnChain's /address/<a>/history 404s outright
  // for an address with no CONFIRMED history — and a brand-new invoice address
  // has none by definition. So a bill that was just paid read as unpaid until
  // a block arrived, which is precisely the moment the customer is watching the
  // page and the issuer is wondering whether to chase them. Found 2026-09-25
  // by paying a real invoice and watching it say "unpaid" with the money
  // plainly sitting at the address.
  //
  // Returns { total, unconfirmed } rather than a number: money that has arrived
  // but not confirmed is genuinely a different thing from money that has
  // settled, and the screens say which.
  async function _receivedAt(bc, addr) {
    try {
      const [confirmed, all] = await Promise.all([
        bc.v2data.fetchHistory(addr).catch(() => []),
        bc.v2data.fetchHistory(addr, { zeroConf: true }).catch(() => []),
      ]);
      const settled = new Set((confirmed || []).map(h => h.tx_hash || h.txid));
      let total = 0, unconfirmed = 0;
      for (const h of (all || [])) {
        const txid = h.tx_hash || h.txid;
        const tx = txid ? await bc.v2data.fetchTx(txid).catch(() => null) : null;
        let got = 0;
        for (const v of (tx?.vout || [])) {
          const addrs = v?.scriptPubKey?.addresses || [];
          if (addrs.includes(addr)) got += Math.round(Number(v.value || 0) * 1e8);
        }
        total += got;
        if (!settled.has(txid)) unconfirmed += got;
      }
      return { total, unconfirmed };
    } catch { return { total: 0, unconfirmed: 0 }; }
  }

  // ── issuer: create ─────────────────────────────────────────────────────────
  function _renderCreate() {
    const bc = _ctx.bitclaw;
    _root.innerHTML = `<div class="inv-wrap">
      <div class="inv-h"><div class="inv-title">New invoice</div>
        <button class="inv-btn ghost" id="inv-back">← Invoices</button></div>
      <div class="inv-card">
        <div class="inv-f"><label>Invoice number</label><input id="inv-no" placeholder="2026-014"></div>
        <div class="inv-f"><label>Bill to (name)</label><input id="inv-toname" placeholder="Acme Ltd"></div>
        <div class="inv-f"><label>Bill to (email or address, optional)</label><input id="inv-to" placeholder="ap@acme.example"></div>
        <div class="inv-f"><label>Due date (optional)</label><input id="inv-due" type="date"></div>
        <div style="font-size:11px;color:var(--c-text2,#8b949e);margin:12px 0 6px">Line items — amounts in USD</div>
        <div id="inv-items"></div>
        <button class="inv-btn ghost" id="inv-add" style="margin-top:4px">+ Add line</button>
        <div class="inv-f" style="margin-top:12px"><label>Notes (optional)</label><textarea id="inv-memo" rows="2" placeholder="Payment terms, PO number…"></textarea></div>
        <label style="display:flex;gap:8px;align-items:flex-start;font-size:11px;color:var(--c-text2,#8b949e);margin-bottom:10px;cursor:pointer">
          <input type="checkbox" id="inv-mnee" style="margin-top:2px">
          <span>Also accept <strong>MNEE</strong> (USD stablecoin) at the same address — the customer then owes the exact dollar figure with no exchange-rate risk.
          We cannot see an MNEE payment arrive: you confirm it yourself, and the bill says so.</span>
        </label>
        <div class="inv-tot"><div style="font-weight:700">Total</div>
          <div style="text-align:right"><div class="inv-amt" id="inv-total">$0.00</div><div class="inv-sub" id="inv-total-sats"></div></div></div>
        <div class="inv-err" id="inv-err"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">
          <button class="inv-btn" id="inv-issue">Review in Outbox →</button>
        </div>
        <div style="font-size:10px;color:var(--c-text3,#6b7280);line-height:1.6;margin-top:10px">
          Nothing is signed or sent here. The invoice is queued in your Outbox; it becomes a public record — and its pay link starts working — only when you broadcast it there.
        </div>
      </div>
    </div>`;
    document.getElementById('inv-back').onclick = () => _renderList();
    const itemsEl = document.getElementById('inv-items');
    const addLine = (d = '', q = '1', u = '') => {
      const row = document.createElement('div');
      row.className = 'inv-li';
      row.innerHTML = `<input class="d" placeholder="Description" value="${esc(d)}">
        <input class="q" type="number" min="0" step="any" style="width:72px" value="${esc(q)}" title="Quantity">
        <input class="u" inputmode="decimal" placeholder="0.00" style="width:92px" value="${esc(u)}" title="Unit price, USD">
        <span class="lt">$0.00</span><button class="inv-x" title="Remove line">✕</button>`;
      row.querySelector('.inv-x').onclick = () => { row.remove(); _recalc(); };
      row.querySelectorAll('input').forEach(i => i.addEventListener('input', _recalc));
      itemsEl.appendChild(row);
      _recalc();
    };
    document.getElementById('inv-add').onclick = () => addLine();
    addLine();
    document.getElementById('inv-issue').onclick = () => _issue();
    // Warm the rate: the satoshi figure under the total is the whole point of
    // pricing in dollars, and it should be there before the button is pressed.
    bc.fx?.quote?.().then(() => _recalc()).catch(() => {});
  }

  function _readItems() {
    const out = [];
    for (const row of _root.querySelectorAll('.inv-li')) {
      const d = row.querySelector('.d').value.trim();
      const q = Number(row.querySelector('.q').value);
      const u = IC().parseAmountToMinor(row.querySelector('.u').value, 'USD');
      out.push({ d, q, u, _row: row });
    }
    return out;
  }

  function _recalc() {
    const IC_ = IC();
    let total = 0, ok = true;
    for (const it of _readItems()) {
      const t = (it.u == null || !Number.isFinite(it.q)) ? null : IC_.lineTotal(it);
      it._row.querySelector('.lt').textContent = t == null ? '—' : IC_.formatMoney(t, 'USD');
      if (t == null) ok = false; else total += t;
    }
    const totEl = document.getElementById('inv-total');
    const satEl = document.getElementById('inv-total-sats');
    if (totEl) totEl.textContent = ok ? IC_.formatMoney(total, 'USD') : '—';
    if (satEl) {
      const rate = _ctx.bitclaw.fx?.cachedRate?.();
      satEl.textContent = (ok && rate) ? `${IC_.satsFor(total, 'USD', rate.rate).toLocaleString('en-US')} sat at ${IC_.formatMoney(Math.round(rate.rate * 100), 'USD')}/BSV` : '';
    }
    return ok ? total : null;
  }

  async function _issue() {
    const bc = _ctx.bitclaw;
    const errEl = document.getElementById('inv-err');
    const fail = (m) => { errEl.textContent = m; errEl.style.display = 'block'; };
    errEl.style.display = 'none';
    const issuer = bc.wallet?.getAddress?.();
    if (!issuer) return fail('Connect a wallet first.');
    if (!bc.wallet?.getWif?.()) return fail('An invoice needs its own derived address, which this wallet mode cannot produce. Switch to a WIF wallet to issue invoices.');

    const fx = await bc.fx?.quote?.();
    if (!fx) return fail('No exchange rate is available right now, so a dollar amount cannot be fixed to a satoshi amount. Try again in a moment.');

    // A dense sequence so a restored wallet can rediscover these addresses.
    const existing = await _loadMine().catch(() => []);
    const key = await _payKey(bc, existing.length);
    if (!key) return fail('Could not derive this invoice\'s own address.');

    const built = IC().buildInvoice({
      no: document.getElementById('inv-no').value.trim(),
      issuer, payAddr: key.address, ccy: 'USD', fx,
      toName: document.getElementById('inv-toname').value.trim() || undefined,
      to: document.getElementById('inv-to').value.trim() || undefined,
      due: document.getElementById('inv-due').value || undefined,
      memo: document.getElementById('inv-memo').value.trim() || undefined,
      items: _readItems().map(i => ({ d: i.d, q: i.q, u: i.u })),
      accepts: document.getElementById('inv-mnee').checked ? ['MNEE'] : undefined,
    });
    if (!built.ok) return fail(built.error);

    const idx = await _indexAddr(bc);
    try {
      await bc.outbox.addDraft({
        label: `🧾 Invoice ${built.invoice.no} · ${IC().formatMoney(built.invoice.amount, 'USD')}`,
        type: 'op_return', record: built.record,
        anchors: idx ? [idx] : [],
        sats: 0, source: 'v3-invoice', step: 'invoice:issue',
        plannedActionKind: 'data_record',
        meta: { invoiceNo: built.invoice.no, payAddr: built.invoice.payAddr, amountSats: 0, fx, amountUsd: built.invoice.amount / 100 },
      });
      window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
      _ctx.navigate('outbox');
    } catch (e) { fail('Could not queue the invoice: ' + (e?.message || e)); }
  }

  // ── customer: /pay/<txid> ──────────────────────────────────────────────────
  async function _renderPay(txid) {
    const bc = _ctx.bitclaw;
    if (!/^[0-9a-f]{64}$/i.test(String(txid || ''))) {
      _root.innerHTML = `<div class="pay-wrap"><div class="pay-card"><div style="font-size:15px;font-weight:700">Nothing to pay here</div>
        <div class="pay-note">This link does not point at an invoice. Ask whoever sent it for the full address.</div></div></div>`;
      return;
    }
    _root.innerHTML = `<div class="pay-wrap"><div class="pay-card"><div style="color:var(--c-text2,#8b949e)">Loading the invoice…</div></div></div>`;
    const tx = await bc.v2data.fetchTx(txid).catch(() => null);
    const inv = tx ? IC().parseInvoice(_recordOf(bc, tx) || '') : null;
    if (!inv) {
      _root.innerHTML = `<div class="pay-wrap"><div class="pay-card"><div style="font-size:15px;font-weight:700">Invoice not found</div>
        <div class="pay-note">Either the link is wrong, or the invoice has not been broadcast yet. A bill only becomes payable once its record is on chain.</div></div></div>`;
      return;
    }
    const uri = IC().bip21(inv.payAddr, inv.sats, 'Invoice ' + inv.no);
    _root.innerHTML = `<div class="pay-wrap">
      <div class="pay-card">
        <div style="font-size:12px;color:var(--c-text2,#8b949e)">Invoice ${esc(inv.no)}${inv.issuerName ? ' from ' + esc(inv.issuerName) : ''}</div>
        <div class="pay-amt">${esc(IC().formatMoney(inv.amount, inv.ccy))}</div>
        <div class="pay-sats">${inv.sats.toLocaleString('en-US')} satoshi · fixed at ${esc(IC().formatMoney(Math.round(inv.fx.rate * 100), 'USD'))}/BSV when this invoice was issued</div>
        <div id="pay-state" style="margin-top:10px"></div>
        <div class="pay-qr" id="pay-qr"></div>
        <div style="font-size:11px;color:var(--c-text2,#8b949e)">Send exactly this amount to</div>
        <div class="pay-addr">${esc(inv.payAddr)}</div>
        <div style="display:flex;gap:8px;margin-top:10px;justify-content:center;flex-wrap:wrap">
          <button class="inv-btn" id="pay-copy">Copy address</button>
          ${uri ? `<a class="inv-btn ghost" style="text-decoration:none;display:inline-block" href="${esc(uri)}">Open in wallet</a>` : ''}
        </div>
        ${IC().acceptedRails(inv).includes('MNEE') ? `
        <div style="border:1px dashed var(--c-border,#30363d);border-radius:9px;padding:11px;margin-top:14px;text-align:left">
          <div style="font-size:12px;font-weight:700;margin-bottom:3px">Paying in MNEE?</div>
          <div style="font-size:11px;color:var(--c-text2,#8b949e);line-height:1.6">
            Send <strong>${esc(IC().formatMoney(inv.amount, inv.ccy))}</strong> of MNEE to the same address above — that is the exact figure, with no conversion.
            One difference worth knowing: MNEE balances are not visible to this page, so an MNEE payment will not flip the bill to paid on its own.
            ${esc(inv.issuerName || 'The issuer')} confirms it.
          </div>
        </div>` : ''}
        <div class="pay-lines">
          ${inv.items.map(it => `<div class="l"><span>${esc(it.d)}${it.q !== 1 ? ' × ' + esc(it.q) : ''}</span><span>${esc(IC().formatMoney(IC().lineTotal(it), inv.ccy))}</span></div>`).join('')}
        </div>
        ${inv.due ? `<div class="pay-note">Due ${esc(inv.due)}</div>` : ''}
        ${inv.memo ? `<div class="pay-note">${esc(inv.memo)}</div>` : ''}
        <div class="pay-note">
          This address belongs to this invoice alone, so paying it is what marks the bill settled — no account, no login, no wallet from us required.
          The dollar figure is what was agreed; the satoshi figure is what it was worth at the rate shown.
        </div>
      </div>
    </div>`;
    document.getElementById('pay-copy').onclick = async (e) => {
      try { await navigator.clipboard.writeText(inv.payAddr); e.target.textContent = 'Copied'; setTimeout(() => { e.target.textContent = 'Copy address'; }, 1500); } catch {}
    };
    _renderQr(uri);
    _pollPayment(inv);
  }

  // The shell already ships ONE QR implementation and exposes it for exactly
  // this — `window.__v3_renderQR(text, container)`, complete with its CDN load
  // and its text fallback. An earlier version of this function invented
  // `window.__v3.renderQr` and `window.QRCode`, neither of which exists, so the
  // block hid itself and the live pay page shipped with no QR at all. Found
  // 2026-09-25 by opening a real invoice in a browser.
  function _renderQr(uri) {
    const host = document.getElementById('pay-qr');
    if (!host || !uri) { if (host) host.style.display = 'none'; return; }
    if (typeof window.__v3_renderQR === 'function') {
      try { window.__v3_renderQR(uri, host); return; } catch {}
    }
    host.style.display = 'none';
  }

  // Watch this one address. The customer sees "received" without refreshing and
  // without us holding anything of theirs; the issuer's list learns the same
  // fact from the same place.
  function _pollPayment(inv) {
    const bc = _ctx.bitclaw;
    const el = () => document.getElementById('pay-state');
    const tick = async () => {
      const { total, unconfirmed } = await _receivedAt(bc, inv.payAddr);
      const st = IC().paymentStatus(inv, total);
      const e = el();
      if (!e) return;
      if (st.state === 'unpaid') { e.innerHTML = ''; return; }
      const label = st.state === 'partial'
        ? `Part paid — ${st.got.toLocaleString('en-US')} of ${st.asked.toLocaleString('en-US')} sat received`
        : `Paid — ${st.got.toLocaleString('en-US')} sat received`;
      // Seen and settled are different facts, and a payer deserves both: the
      // money is visibly theirs-no-longer straight away, and the bill is
      // finally closed a block later.
      const note = unconfirmed > 0
        ? `<div style="font-size:11px;color:var(--c-text2,#8b949e);margin-top:5px">Seen on the network, waiting for a block to confirm it.</div>` : '';
      e.innerHTML = `<span class="inv-pill ${esc(st.state)}">${esc(label)}</span>${note}`;
      // Keep watching while anything is unconfirmed or short — stopping at
      // "seen" would leave the page claiming less than it knows a minute later.
      if (st.state !== 'partial' && unconfirmed === 0 && _pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
    };
    tick();
    _pollTimer = setInterval(tick, 20000);
  }

  // ONE registered module for two pages. The shell resolves a page to a module
  // FILE (`moduleNames`) and then looks that file up in BitClawV2Modules — so
  // registering a second entry under the page id 'pay' would be dead code and
  // '/pay/<txid>' would quietly render the issuer's list instead of the
  // customer's screen. `ctx.page` exists for exactly this, and wf-invite.js
  // already uses it to tell its own two pages apart. Caught by driving
  // /pay in a real browser, where the invoice list came up instead.
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['invoice'] = {
    meta: { title: 'Invoices', icon: '🧾', color: '#3fb950', version: '1.0.0' },
    mount(container, ctx) {
      _root = container; _ctx = ctx;
      _css();
      try {
        if (!IC()) { container.innerHTML = `<div class="inv-empty">invoice-core.js is not loaded — the invoice record format is unavailable.</div>`; return; }
        const [p0] = ctx.params || [];
        const isPay = (ctx.page || 'invoice') === 'pay';
        // A txid on the issuer's own page opens that bill's customer view too,
        // so "show me what they see" costs nothing.
        if (isPay || (p0 && /^[0-9a-f]{64}$/i.test(p0))) _renderPay(p0);
        else _renderList();
      } catch (e) {
        container.innerHTML = `<div class="inv-wrap"><div class="inv-empty">Invoices could not start: ${esc(e?.message || e)}</div></div>`;
      }
    },
    unmount() {
      if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
      _root = null; _ctx = null;
    },
  };
})();
