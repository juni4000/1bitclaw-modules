/**
 * ledger-core.js — one journal over everything the money did.
 *
 * P0-4 of docs/plans/business-platform-gaps-2026-09-25.md. What existed before
 * was payout-projection.mjs (WF_PAYOUT only, outgoing only) and wf-ledger.mjs
 * (one workflow's payments). Neither could answer the question an accountant
 * actually asks — "show me the month" — because neither could see money coming
 * IN, and nothing anywhere carried what an amount was worth in currency at the
 * time it moved.
 *
 * Dual runtime, ONE copy, the invoice-core.js arrangement: the browser evals
 * this file (it assigns window.bc_ledger) and Node require()s it, so the
 * export button and any Node-side report are provably the same arithmetic.
 * It lives here rather than in infra/lib because infra/ ships as the self-host
 * kit, which has no business ledger in it.
 *
 * Same discipline as payout-projection.mjs, and for the same reason: PURE. It
 * takes movements the caller already fetched and returns a plain object, so two
 * people running it over the same movements get byte-identical JSON. It says
 * nothing about where the movements came from — a chain scan, an indexer
 * snapshot and a WOC history are all the caller's problem. That is what makes
 * the result checkable by someone who does not trust whoever produced it, which
 * a CSV out of an app is not.
 *
 * ── On the fiat column ──────────────────────────────────────────────────────
 * A movement's `fx` is the rate PINNED when it was agreed (bc.fx.quote(),
 * carried in the draft meta and in an IV| invoice record). The report restates
 * the figure from that and never from a current price. A movement with no
 * pinned rate gets an EMPTY cell an accountant can chase — not a number
 * invented at report time, which would silently change between two runs and
 * destroy the determinism this file exists for.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.bc_ledger = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // sha256 without a Node import, so the same file runs in a browser. Small,
  // self-contained, and only ever asked to hash a JSON string.
  function _sha256Hex(str) {
    const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.codePointAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else { bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); i++; }
    }
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push(Math.floor(bitLen / Math.pow(2, i * 8)) & 0xff);
    const w = new Int32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < bytes.length; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = (bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const mj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + mj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return H.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
  }

  const SATS_PER_BSV = 1e8;

  /** The export's column order. Fixed, because a CSV whose columns move is a CSV
   *  no spreadsheet template can consume twice. */
  const LEDGER_COLUMNS = Object.freeze([
    'date', 'txid', 'direction', 'counterparty', 'sats', 'currency', 'amount', 'rate', 'category', 'memo', 'ref',
  ]);

  const DIRECTIONS = Object.freeze(['in', 'out', 'fee', 'internal']);

  function isTxid(s) { return typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s); }
  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

  /**
   * Normalize one movement. Returns null for anything unusable rather than
   * throwing: a journal built over a real chain meets malformed rows, and one
   * bad row must not take the month with it.
   *
   * Input shape (all optional except txid/sats/direction/ts):
   *   { txid, ts (unix seconds), direction, sats, counterparty, category, memo,
   *     ref, fx: { rate, ccy }, own: bool }
   */
  function normalizeMovement(m) {
    if (!m || typeof m !== 'object') return null;
    if (!isTxid(m.txid)) return null;
    const ts = num(m.ts);
    if (ts == null || ts <= 0) return null;
    const direction = DIRECTIONS.includes(m.direction) ? m.direction : null;
    if (!direction) return null;
    const sats = num(m.sats);
    if (sats == null || sats < 0 || !Number.isSafeInteger(sats)) return null;

    const rate = m.fx && num(m.fx.rate) > 0 ? num(m.fx.rate) : null;
    const ccy = rate ? String((m.fx && m.fx.ccy) || 'USD').toUpperCase() : null;
    // Rounded to the minor unit, as an integer, for the same reason invoice-core
    // keeps cents: a column of floats does not add up to what the rows show.
    const amountMinor = rate != null ? Math.round((sats / SATS_PER_BSV) * rate * 100) : null;

    return {
      txid: String(m.txid).toLowerCase(),
      ts,
      direction,
      sats,
      counterparty: m.counterparty ? String(m.counterparty).slice(0, 64) : '',
      category: m.category ? String(m.category).slice(0, 40) : '',
      memo: m.memo ? String(m.memo).slice(0, 200) : '',
      ref: m.ref ? String(m.ref).slice(0, 80) : '',
      currency: ccy,
      amountMinor,
      rate,
    };
  }

  /**
   * (movements, period) → report.
   *
   * `period` is { sinceTs, untilTs }, inclusive of sinceTs and exclusive of
   * untilTs — the same convention buildPayoutReport uses, so the two can be
   * quoted for the same month without a reader having to ask which end is open.
   *
   * Ordering is explicit (ts, then txid, then direction) so two runs over the
   * same set in different input order produce the same bytes. Sorting by
   * timestamp alone would not: two movements in one transaction share a ts.
   */
  function buildLedger(movements, period = {}) {
    const sinceTs = num(period.sinceTs);
    const untilTs = num(period.untilTs);
    const rows = [];
    let skipped = 0;
    for (const raw of Array.isArray(movements) ? movements : []) {
      const m = normalizeMovement(raw);
      if (!m) { skipped++; continue; }
      if (sinceTs != null && m.ts < sinceTs) continue;
      if (untilTs != null && m.ts >= untilTs) continue;
      rows.push(m);
    }
    rows.sort((a, b) => (a.ts - b.ts) || (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : 0)
      || (a.direction < b.direction ? -1 : a.direction > b.direction ? 1 : 0)
      || (a.sats - b.sats));

    const totals = { in: 0, out: 0, fee: 0, internal: 0 };
    const fiat = { in: 0, out: 0, fee: 0, internal: 0 };
    // An amount without a pinned rate cannot be added to a currency total. It is
    // counted separately and reported, rather than being treated as zero — a
    // silent zero is how a fiat total quietly understates a month.
    let unpriced = 0;
    const byCategory = new Map();
    for (const r of rows) {
      totals[r.direction] += r.sats;
      if (r.amountMinor == null) unpriced++;
      else fiat[r.direction] += r.amountMinor;
      const key = r.category || '(uncategorised)';
      const c = byCategory.get(key) || { category: key, sats: 0, amountMinor: 0, count: 0, unpriced: 0 };
      c.sats += r.direction === 'in' ? r.sats : -r.sats;
      if (r.amountMinor == null) c.unpriced++;
      else c.amountMinor += r.direction === 'in' ? r.amountMinor : -r.amountMinor;
      c.count++;
      byCategory.set(key, c);
    }

    return {
      v: 1,
      period: { sinceTs: sinceTs ?? null, untilTs: untilTs ?? null },
      count: rows.length,
      skipped,
      unpriced,
      // 'internal' is excluded from net on purpose: money moved between your own
      // addresses is not income and not an expense, and counting it as either is
      // the most common way a crypto ledger invents revenue that never existed.
      totals: {
        inSats: totals.in, outSats: totals.out, feeSats: totals.fee, internalSats: totals.internal,
        netSats: totals.in - totals.out - totals.fee,
      },
      fiat: {
        currency: rows.find(r => r.currency)?.currency || null,
        inMinor: fiat.in, outMinor: fiat.out, feeMinor: fiat.fee,
        netMinor: fiat.in - fiat.out - fiat.fee,
        // Stated so a reader knows how much of the month the fiat column covers.
        pricedRows: rows.length - unpriced,
      },
      byCategory: [...byCategory.values()].sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : 0)),
      rows,
    };
  }

  /** sha256 over the canonical JSON — two operators quoting the same month can
   *  compare one hex string instead of two spreadsheets. */
  function ledgerHashHex(report) {
    return _sha256Hex(JSON.stringify(report));
  }

  function csvCell(v) {
    const s = v == null ? '' : String(v);
    // A leading =, +, - or @ makes a spreadsheet treat the cell as a formula.
    // Counterparty names and memos come from other people, so this is an
    // injection surface, not a formatting nicety.
    const guarded = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
    return /[",\n\r]/.test(guarded) ? '"' + guarded.replace(/"/g, '""') + '"' : guarded;
  }

  /**
   * The export an accountant opens. Deliberately derived from the SAME report
   * object the hash is taken over, so "the CSV" and "the verifiable projection"
   * cannot drift into two different sets of numbers.
   */
  function renderLedgerCsv(report) {
    const lines = [LEDGER_COLUMNS.join(',')];
    for (const r of report.rows || []) {
      lines.push([
        new Date(r.ts * 1000).toISOString().slice(0, 10),
        r.txid,
        r.direction,
        r.counterparty,
        r.sats,
        r.currency || '',
        r.amountMinor == null ? '' : (r.amountMinor / 100).toFixed(2),
        r.rate == null ? '' : String(r.rate),
        r.category,
        r.memo,
        r.ref,
      ].map(csvCell).join(','));
    }
    return lines.join('\n') + '\n';
  }

  return {
    LEDGER_COLUMNS, DIRECTIONS,
    normalizeMovement, buildLedger, ledgerHashHex, renderLedgerCsv,
  };
});
