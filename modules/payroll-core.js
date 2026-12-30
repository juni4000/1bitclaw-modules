/**
 * payroll-core.js — a payroll run, computed before anything is signed.
 *
 * P1 item 6 of docs/plans/business-platform-gaps-2026-09-25.md. The rails this
 * sits on already exist and are already live: `schedule` + `payment.vault` has
 * been headless in production since 2026-08-24. What was missing was the thing
 * a person uses — a roster of people with amounts in dollars, and one screen
 * that turns it into payments.
 *
 * Dual runtime, ONE copy (browser evals, Node requires) — the invoice-core
 * arrangement, for the same reason: a second copy of payroll arithmetic that
 * nobody executes is worse than none.
 *
 * ── What this file will not do ──────────────────────────────────────────────
 * It does not sign, broadcast, or decide. It takes a roster and a rate and
 * returns exactly what would be paid, to whom, with every reason a line cannot
 * be paid attached to that line. A payroll screen's whole job is that nobody
 * is surprised at the moment of signing, and a function that silently dropped
 * an unpayable line would defeat it — so unpayable lines come back too, marked.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.bc_payroll = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SATS_PER_BSV = 1e8;
  const ADDR_RE = /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/;
  const CADENCES = ['monthly', 'fortnightly', 'weekly', 'once'];
  const MAX_ROWS = 500;

  function _amountToCents(input) {
    if (input == null || input === '') return null;
    let s = String(input).trim().replace(/[\s $]/g, '');
    if (!s) return null;
    if (/,\d{2}$/.test(s) && !/\./.test(s)) s = s.replace(/,(\d{2})$/, '.$1');
    s = s.replace(/,/g, '');
    if (!/^\d*(\.\d*)?$/.test(s) || s === '.') return null;
    const [whole, frac = ''] = s.split('.');
    if (frac.length > 2) return null;
    const n = Number((whole || '0') + (frac + '00').slice(0, 2));
    return Number.isSafeInteger(n) ? n : null;
  }

  function formatCents(cents) {
    const n = Math.trunc(Number(cents) || 0);
    const s = String(Math.abs(n)).padStart(3, '0');
    const whole = s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-$' : '$') + whole + '.' + s.slice(-2);
  }

  /**
   * One roster line. Returns { ok, row } or { ok:false, error } — the error is
   * the text a person reads next to the line, so it says what to do, not what
   * went wrong internally.
   */
  function parseRow(input) {
    const i = input || {};
    const name = String(i.name || '').trim().slice(0, 80);
    if (!name) return { ok: false, error: 'needs a name' };
    const addr = String(i.addr || '').trim();
    if (!ADDR_RE.test(addr)) return { ok: false, error: 'needs a mainnet BSV address (starts with 1)' };
    const cents = _amountToCents(i.amount);
    if (cents == null) return { ok: false, error: 'amount must be a dollar figure like 2500 or 2,500.00' };
    if (cents <= 0) return { ok: false, error: 'amount must be greater than zero' };
    const cadence = CADENCES.includes(String(i.cadence || '').toLowerCase()) ? String(i.cadence).toLowerCase() : 'monthly';
    return { ok: true, row: { name, addr, cents, cadence, note: String(i.note || '').trim().slice(0, 120), paused: !!i.paused } };
  }

  /**
   * roster + rate → exactly what a run would pay.
   *
   * `cap` (dollars, in cents) is the ceiling the person agreed to. A run over
   * it is NOT silently trimmed: trimming would pay some people and not others
   * with no one deciding which, so the whole run is marked and the caller must
   * raise the cap or cut the roster.
   */
  function planRun(roster, opts) {
    const o = opts || {};
    const rate = Number(o.rate);
    const rows = Array.isArray(roster) ? roster.slice(0, MAX_ROWS) : [];
    const lines = [];
    const seen = new Map();
    for (const raw of rows) {
      const p = parseRow(raw);
      if (!p.ok) { lines.push({ payable: false, reason: p.error, name: String((raw && raw.name) || '(unnamed)'), addr: String((raw && raw.addr) || ''), cents: null, sats: null }); continue; }
      const r = p.row;
      if (r.paused) { lines.push({ payable: false, reason: 'paused', ...r, sats: null }); continue; }
      if (!(rate > 0)) { lines.push({ payable: false, reason: 'no exchange rate, so a dollar amount cannot be converted', ...r, sats: null }); continue; }
      const sats = Math.round((r.cents / 100 / rate) * SATS_PER_BSV);
      if (!(sats > 0)) { lines.push({ payable: false, reason: 'converts to less than one satoshi', ...r, sats: null }); continue; }
      // Two lines paying the same address are almost always a duplicated row,
      // and paying twice is the expensive direction of that mistake. Flagged,
      // not merged: which one is right is not this function's call.
      const prev = seen.get(r.addr);
      if (prev != null) lines.push({ payable: false, reason: `same address as "${prev}" — remove one of the two lines`, ...r, sats: null });
      else { seen.set(r.addr, r.name); lines.push({ payable: true, reason: '', ...r, sats }); }
    }

    const payable = lines.filter(l => l.payable);
    const totalCents = payable.reduce((s, l) => s + l.cents, 0);
    const totalSats = payable.reduce((s, l) => s + l.sats, 0);
    const capCents = o.capCents == null ? null : Math.trunc(Number(o.capCents));
    const overCap = capCents != null && capCents >= 0 && totalCents > capCents;
    const balanceSats = o.balanceSats == null ? null : Math.trunc(Number(o.balanceSats));
    // Headroom for the miner fee of a batch: the per-output cost dominates.
    const feeSats = payable.length ? Math.ceil(payable.length * 35 * 0.1) + 200 : 0;
    const underfunded = balanceSats != null && totalSats + feeSats > balanceSats;

    return {
      v: 1,
      rate: rate > 0 ? rate : null,
      lines,
      payableCount: payable.length,
      blockedCount: lines.length - payable.length,
      totalCents, totalSats, feeSats,
      capCents: capCents == null ? null : capCents,
      overCap,
      underfunded,
      // One sentence a person can act on, or '' when the run is fine. The
      // screen shows this next to the button rather than letting someone press
      // it and meet the problem afterwards.
      blockReason: overCap
        ? `This run is ${formatCents(totalCents)}, over the ${formatCents(capCents)} cap you set. Raise the cap or take someone out — nothing is trimmed automatically, because that would pay some people and not others with nobody deciding which.`
        : underfunded
          ? `This run needs ${(totalSats + feeSats).toLocaleString('en-US')} sat including fees and the wallet holds ${balanceSats.toLocaleString('en-US')}.`
          : !payable.length
            ? 'Nothing on this roster can be paid right now.'
            : '',
    };
  }

  /** Can this plan be turned into drafts at all? */
  function canRun(plan) {
    return !!(plan && plan.payableCount > 0 && !plan.overCap && !plan.underfunded);
  }

  // ── CSV ────────────────────────────────────────────────────────────────────
  // Import is forgiving about column order and header spelling, because a
  // roster arrives from someone else's spreadsheet. It is NOT forgiving about
  // the address: a payroll that guesses at an address pays a stranger.
  const HEADER_ALIASES = {
    name: ['name', 'employee', 'person', 'payee', 'who'],
    addr: ['addr', 'address', 'bsv', 'bsv address', 'wallet'],
    amount: ['amount', 'usd', 'salary', 'pay', 'gross', 'amount usd'],
    cadence: ['cadence', 'frequency', 'period', 'schedule'],
    note: ['note', 'notes', 'memo', 'role', 'comment'],
  };

  function _splitCsvLine(line) {
    const out = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',' || c === ';' || c === '\t') { out.push(cur); cur = ''; }
      else cur += c;
    }
    out.push(cur);
    return out.map(s => s.trim());
  }

  function parseCsv(text) {
    const lines = String(text || '').split(/\r?\n/).filter(l => l.trim());
    if (!lines.length) return { ok: false, error: 'the file is empty' };
    const header = _splitCsvLine(lines[0]).map(h => h.toLowerCase().replace(/^['"]|['"]$/g, ''));
    const idx = {};
    for (const [field, names] of Object.entries(HEADER_ALIASES)) {
      idx[field] = header.findIndex(h => names.includes(h));
    }
    if (idx.name < 0 || idx.addr < 0 || idx.amount < 0) {
      return { ok: false, error: 'needs at least a name, an address and an amount column (any of: ' + HEADER_ALIASES.addr.join(', ') + ')' };
    }
    const rows = [], errors = [];
    for (let i = 1; i < lines.length && rows.length < MAX_ROWS; i++) {
      const c = _splitCsvLine(lines[i]);
      const candidate = {
        name: c[idx.name], addr: c[idx.addr], amount: c[idx.amount],
        cadence: idx.cadence >= 0 ? c[idx.cadence] : undefined,
        note: idx.note >= 0 ? c[idx.note] : undefined,
      };
      const p = parseRow(candidate);
      // A rejected row is REPORTED with its line number, never dropped in
      // silence: a payroll import that quietly loses three people is the worst
      // possible failure of this feature.
      if (p.ok) rows.push(p.row); else errors.push({ line: i + 1, name: candidate.name || '(unnamed)', error: p.error });
    }
    return { ok: true, rows, errors };
  }

  function renderCsv(roster) {
    const cell = (v) => {
      const s = v == null ? '' : String(v);
      const guarded = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
      return /[",\n\r]/.test(guarded) ? '"' + guarded.replace(/"/g, '""') + '"' : guarded;
    };
    const out = ['name,addr,amount,cadence,note'];
    for (const r of (roster || [])) {
      out.push([r.name, r.addr, (r.cents / 100).toFixed(2), r.cadence, r.note].map(cell).join(','));
    }
    return out.join('\n') + '\n';
  }

  return { CADENCES, MAX_ROWS, parseRow, planRun, canRun, parseCsv, renderCsv, formatCents, _amountToCents };
});
