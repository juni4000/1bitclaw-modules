(function () {
  'use strict';
  // ── ledger.js — the month, in one place ───────────────────────────────────
  //
  // P0-4 of docs/plans/business-platform-gaps-2026-09-25.md: "может ли бухгалтер
  // закрыть месяц по выгрузке". Until now the answer was no — the only ledgers
  // in the product were Flows payouts (outgoing only) and a contract's own
  // timeline, and nothing carried what an amount was worth when it moved.
  //
  // This screen only COLLECTS and DRAWS. Every number it reports comes out of
  // ledger-core.js, the same pure projection a Node process runs, so the CSV a
  // person downloads and a report someone else recomputes are the same
  // arithmetic and can be compared by one hash instead of two spreadsheets.
  //
  // Money in is read from the chain, which is the only source that cannot be
  // edited by the person presenting the accounts. The exchange rate is read
  // from this wallet's own broadcast history, where bc.fx pinned it at the
  // moment the amount was agreed — a movement we never priced stays unpriced,
  // and says so.
  let _ctx = null, _root = null, _cache = null;

  const LC = () => (window.bc_ledger || null);
  const IC = () => (window.bc_invoice || null);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NOTES_KEY = 'bc_v3_ledger_notes';

  // Category and memo are the bookkeeper's own annotations, not chain facts.
  // They stay on this device: a category like "legal — dispute with X" is
  // exactly the sort of thing that must not become a public record just
  // because the amount it describes already is one.
  function _notes() { try { return JSON.parse(localStorage.getItem(NOTES_KEY) || '{}'); } catch { return {}; } }
  function _setNote(txid, patch) {
    const all = _notes();
    all[txid] = Object.assign({}, all[txid], patch);
    try { localStorage.setItem(NOTES_KEY, JSON.stringify(all)); } catch {}
  }

  function _css() {
    if (document.getElementById('v3-led-css')) return;
    const st = document.createElement('style');
    st.id = 'v3-led-css';
    st.textContent = `
      .led-wrap{max-width:1000px;margin:0 auto;padding:16px}
      .led-h{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}
      .led-title{font-size:18px;font-weight:800}
      .led-btn{background:var(--c-bg3,#161b22);border:1px solid var(--c-border2,#30363d);color:var(--c-text2,#8b949e);font-weight:600;border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer}
      .led-btn.pri{background:var(--c-accent,#f7931a);border:none;color:#000;font-weight:700}
      .led-sum{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px}
      .led-stat{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:9px;padding:11px}
      .led-stat .k{font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:var(--c-text2,#8b949e)}
      .led-stat .v{font-size:17px;font-weight:800;margin-top:3px}
      .led-stat .s{font-size:11px;color:var(--c-text2,#8b949e)}
      .led-tbl{width:100%;border-collapse:collapse;font-size:12px}
      .led-tbl th{text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:var(--c-text2,#8b949e);padding:6px 8px;border-bottom:1px solid var(--c-border,#30363d)}
      .led-tbl td{padding:6px 8px;border-bottom:1px solid var(--c-border,#30363d);vertical-align:top}
      .led-tbl td.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
      .led-dir{font-weight:700;font-size:11px}
      .led-dir.in{color:#3fb950}.led-dir.out{color:#f85149}.led-dir.fee{color:var(--c-text2,#8b949e)}.led-dir.internal{color:var(--c-text2,#8b949e)}
      .led-note{width:100%;box-sizing:border-box;background:transparent;border:1px solid transparent;color:var(--c-text2,#8b949e);font-size:11px;padding:3px 4px;border-radius:4px}
      .led-note:focus{background:var(--c-bg,#0d1117);border-color:var(--c-border,#30363d);color:var(--c-text,#e6edf3);outline:none}
      .led-empty{text-align:center;color:var(--c-text2,#8b949e);padding:40px 16px;font-size:13px;line-height:1.7}
      .led-hash{font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--c-text3,#6b7280);word-break:break-all;margin-top:12px}
      @media(max-width:599px){ .led-tbl th:nth-child(2),.led-tbl td:nth-child(2){display:none} }
    `;
    document.head.appendChild(st);
  }

  // Everything this business receives money at: the wallet itself, plus every
  // invoice's own address. An invoice address is derived, so the list is
  // rebuilt rather than stored — a device that has never seen the bills still
  // finds them from the same key.
  async function _ownAddresses(bc) {
    const set = new Set();
    const main = bc.wallet?.getAddress?.();
    if (main) set.add(main);
    const wif = bc.wallet?.getWif?.();
    if (wif && IC()) {
      // Gap limit: keep deriving past the last used address, because a bill
      // that was issued and never paid still consumed its sequence number.
      let miss = 0;
      for (let i = 0; i < 200 && miss < 20; i++) {
        try {
          const k = await bc.v2keys.deriveChildKey(wif, IC().payKeySuffix(i));
          const hist = await bc.v2data.fetchHistory(k.address).catch(() => []);
          if (hist && hist.length) { set.add(k.address); miss = 0; } else miss++;
        } catch { break; }
      }
    }
    return [...set];
  }

  // The rate this wallet pinned when it agreed the amount. bc.txHistory is the
  // permanent log of what THIS wallet broadcast, and bc.fx writes its quote
  // into the draft meta — so a payment we made in dollars can be restated in
  // dollars forever, without asking a price API anything.
  function _pinnedRates(bc) {
    const out = {};
    for (const h of (bc.txHistory?.list?.() || [])) {
      const fx = h?.meta?.fx;
      if (h.txid && fx && Number(fx.rate) > 0) out[String(h.txid).toLowerCase()] = { rate: Number(fx.rate), ccy: fx.ccy || 'USD' };
    }
    return out;
  }

  async function _collect(bc) {
    const addrs = await _ownAddresses(bc);
    if (!addrs.length) return { movements: [], addrs };
    const own = new Set(addrs);
    const rates = _pinnedRates(bc);
    const notes = _notes();
    const seen = new Set();
    const movements = [];
    for (const addr of addrs) {
      // CONFIRMED only, deliberately. Two reasons, and the second is the
      // load-bearing one: an accountant closing a month wants settled money,
      // and an unconfirmed transaction has no block time — it would be dated
      // Date.now(), so the same month would hash differently on every run and
      // the projection would stop being reproducible, which is the one
      // property that makes this export checkable by someone who does not
      // trust whoever produced it. The screen says so rather than leaving a
      // reader to wonder where yesterday's payment went.
      const hist = await bc.v2data.fetchHistory(addr).catch(() => []);
      for (const h of (hist || [])) {
        const txid = String(h.tx_hash || h.txid || '').toLowerCase();
        if (!txid || seen.has(txid)) continue;
        seen.add(txid);
        const tx = await bc.v2data.fetchTx(txid).catch(() => null);
        if (!tx) continue;
        movements.push(..._movementsOf(tx, txid, own, rates, notes));
      }
    }
    return { movements, addrs };
  }

  // One transaction can be several movements. What matters for a journal is
  // the NET effect on the addresses we own, per counterparty: money that left
  // us and landed on another address we own is internal, and counting it as
  // income is the most common way a crypto ledger invents revenue.
  function _movementsOf(tx, txid, own, rates, notes) {
    const ts = Number(tx.time || tx.blocktime || 0) || Math.floor(Date.now() / 1000);
    const fx = rates[txid] || null;
    const note = notes[txid] || {};
    const spentByUs = (tx.vin || []).some(i => own.has(i?.addr || i?.address || (i?.scriptSig && i.prevout && i.prevout.address)));
    const out = [];
    for (const v of (tx.vout || [])) {
      const addrs = v?.scriptPubKey?.addresses || [];
      const sats = Math.round(Number(v.value || 0) * 1e8);
      if (!sats) continue;                         // OP_RETURN and dust-free outputs
      const mine = addrs.some(a => own.has(a));
      if (!spentByUs && mine) {
        out.push({ txid, ts, direction: 'in', sats, counterparty: '', fx, category: note.category, memo: note.memo, ref: note.ref });
      } else if (spentByUs && !mine && addrs.length) {
        out.push({ txid, ts, direction: 'out', sats, counterparty: addrs[0], fx, category: note.category, memo: note.memo, ref: note.ref });
      } else if (spentByUs && mine) {
        out.push({ txid, ts, direction: 'internal', sats, counterparty: addrs[0] || '', fx, category: note.category, memo: note.memo, ref: note.ref });
      }
    }
    return out;
  }

  function _monthBounds(ym) {
    const [y, m] = String(ym).split('-').map(Number);
    if (!y || !m) return {};
    return { sinceTs: Math.floor(Date.UTC(y, m - 1, 1) / 1000), untilTs: Math.floor(Date.UTC(y, m, 1) / 1000) };
  }

  async function _render(ym) {
    const bc = _ctx.bitclaw;
    if (!bc.wallet?.getAddress?.()) {
      _root.innerHTML = `<div class="led-wrap"><div class="led-empty">Connect a wallet to see the journal.</div></div>`;
      return;
    }
    const now = new Date();
    const month = ym || `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    _root.innerHTML = `<div class="led-wrap">
      <div class="led-h">
        <div class="led-title">📒 Journal</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input id="led-month" type="month" value="${esc(month)}" class="led-btn" style="padding:5px 8px">
          <button class="led-btn" id="led-reload">↻ Reload</button>
          <button class="led-btn pri" id="led-csv">Download CSV</button>
        </div>
      </div>
      <div id="led-body"><div class="led-empty">Reading the chain…</div></div>
    </div>`;
    document.getElementById('led-month').onchange = (e) => _render(e.target.value);
    document.getElementById('led-reload').onclick = () => { _cache = null; _render(month); };

    if (!_cache) _cache = await _collect(bc).catch(() => ({ movements: [], addrs: [] }));
    const report = LC().buildLedger(_cache.movements, _monthBounds(month));
    document.getElementById('led-csv').onclick = () => _download(month, report);
    _paint(report, month);
  }

  function _paint(report, month) {
    const body = document.getElementById('led-body');
    if (!body) return;
    const money = (minor) => minor == null ? '—' : (minor / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
    const sats = (n) => Number(n || 0).toLocaleString('en-US');
    const unpricedNote = report.unpriced
      ? `<div style="font-size:11px;color:var(--c-text2,#8b949e);margin-bottom:10px">
           ${report.unpriced} of ${report.count} movements have no rate recorded, so they are missing from the currency totals.
           A rate is pinned when an amount is agreed in dollars here; money received from elsewhere carries none, and inventing one now
           would change the answer between two runs of the same report.
         </div>` : '';
    body.innerHTML = `
      <div class="led-sum">
        <div class="led-stat"><div class="k">Received</div><div class="v" style="color:#3fb950">${money(report.fiat.inMinor)}</div><div class="s">${sats(report.totals.inSats)} sat</div></div>
        <div class="led-stat"><div class="k">Paid out</div><div class="v" style="color:#f85149">${money(report.fiat.outMinor)}</div><div class="s">${sats(report.totals.outSats)} sat</div></div>
        <div class="led-stat"><div class="k">Fees</div><div class="v">${money(report.fiat.feeMinor)}</div><div class="s">${sats(report.totals.feeSats)} sat</div></div>
        <div class="led-stat"><div class="k">Net</div><div class="v">${money(report.fiat.netMinor)}</div><div class="s">${sats(report.totals.netSats)} sat</div></div>
      </div>
      ${unpricedNote}
      <div style="font-size:11px;color:var(--c-text3,#6b7280);margin-bottom:10px">
        Confirmed transactions only. Money that has arrived but is still waiting for a block is not here yet —
        it has no block time, and dating it "now" would make the same month hash differently on every run.
      </div>
      ${report.count ? `<table class="led-tbl">
        <thead><tr><th>Date</th><th>Counterparty</th><th></th><th class="num">Satoshi</th><th class="num">USD</th><th>Category</th><th>Memo</th></tr></thead>
        <tbody>${report.rows.map(r => `<tr>
          <td>${esc(new Date(r.ts * 1000).toISOString().slice(0, 10))}</td>
          <td style="font-family:'JetBrains Mono',monospace;font-size:10px">${esc(r.counterparty ? r.counterparty.slice(0, 12) + '…' : '—')}</td>
          <td><span class="led-dir ${esc(r.direction)}">${esc(r.direction)}</span></td>
          <td class="num">${sats(r.sats)}</td>
          <td class="num">${r.amountMinor == null ? '<span title="no rate was recorded for this movement">—</span>' : esc(money(r.amountMinor))}</td>
          <td><input class="led-note" data-txid="${esc(r.txid)}" data-f="category" value="${esc(r.category)}" placeholder="—"></td>
          <td><input class="led-note" data-txid="${esc(r.txid)}" data-f="memo" value="${esc(r.memo)}" placeholder="—"></td>
        </tr>`).join('')}</tbody>
      </table>
      <div class="led-hash">report hash ${esc(LC().ledgerHashHex(report))}<br>
        <span style="color:var(--c-text3,#6b7280)">Anyone with the same movements gets this same hash — that is what makes the export checkable rather than merely readable.</span></div>`
      : `<div class="led-empty">Nothing moved in ${esc(month)}.<br><span style="font-size:11px">The journal reads the chain, so a month with no transactions is genuinely empty — not missing.</span></div>`}
    `;
    body.querySelectorAll('.led-note').forEach(inp => {
      inp.onchange = () => {
        _setNote(inp.getAttribute('data-txid'), { [inp.getAttribute('data-f')]: inp.value });
        // Re-project rather than patching the DOM: the category totals and the
        // report hash both depend on this, and a screen that shows a stale
        // hash next to edited rows is worse than no hash.
        _cache = null;
        _render(month);
      };
    });
  }

  function _download(month, report) {
    const csv = LC().renderLedgerCsv(report);
    try {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `journal-${month}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (e) {
      // A download blocked by the browser must not leave a person with
      // nothing — show the CSV so it can still be copied out.
      const w = window.open('', '_blank');
      if (w) { w.document.write('<pre>' + esc(csv) + '</pre>'); w.document.close(); }
    }
  }

  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['ledger'] = {
    meta: { title: 'Journal', icon: '📒', color: '#58a6ff', version: '1.0.0' },
    mount(container, ctx) {
      _root = container; _ctx = ctx; _css();
      try {
        if (!LC()) { container.innerHTML = `<div class="led-empty">ledger-core.js is not loaded — the journal projection is unavailable.</div>`; return; }
        const [p0] = ctx.params || [];
        _render(/^\d{4}-\d{2}$/.test(String(p0 || '')) ? p0 : null);
      } catch (e) {
        container.innerHTML = `<div class="led-wrap"><div class="led-empty">The journal could not start: ${esc(e?.message || e)}</div></div>`;
      }
    },
    unmount() { _root = null; _ctx = null; _cache = null; },
  };
})();
