/**
 * invoice-core.js — what a bill IS, separate from any screen that draws one.
 *
 * P0-3 of docs/plans/business-platform-gaps-2026-09-25.md. Before this the
 * product could only express an invoice as a workflow template with the amount
 * typed into two places in satoshis (`tpl_invoice`): there was no invoice
 * OBJECT — no number, no line items, no due date, no address of its own, and
 * nothing a customer without a wallet could open.
 *
 * ── Dual runtime, ONE copy ──────────────────────────────────────────────────
 * The browser module draws invoices, the ledger projection reads them and the
 * tests check them. All three get this exact file: the browser evals it (it
 * assigns window.bc_invoice) and Node require()s it, the same way Node already
 * require()s the shipped scrypt adapters. A second "Node copy" of this
 * arithmetic is the trap paymentsplitter.fixture.mjs sat in for two months —
 * green tests over a copy nobody executes.
 *
 * ── Money is integer cents ──────────────────────────────────────────────────
 * Every amount here is an integer count of the currency's minor unit. 0.1+0.2
 * is not 0.3 in binary floating point, and an invoice is the last place to
 * discover that: three lines of $19.99 must be exactly $59.97, forever, on
 * every device that re-renders the record.
 *
 * ── The satoshi figure is a snapshot, the dollar figure is the agreement ────
 * `sats` is computed once, when the invoice is issued, from the rate in `fx`.
 * Both are written into the record. A reader restates the bill from
 * amountCents (what was agreed) and can always check what it was worth then
 * from fx.rate — never by asking a price API what today's number is.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.bc_invoice = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PREFIX = 'IV';
  const RECEIPT_PREFIX = 'IR';
  const VERSION = 1;
  const SATS_PER_BSV = 1e8;
  // A record has to fit an OP_RETURN comfortably alongside its anchors. This is
  // not the chain's limit, it is the point past which an invoice stops being a
  // bill and starts being a document that belongs somewhere else.
  const MAX_RECORD_BYTES = 8000;
  const MAX_ITEMS = 40;

  // What an invoice can be settled in. BSV is always accepted — it is the
  // chain this runs on. MNEE is the USD stablecoin on 1Sat Ordinals, and it is
  // offered for one specific reason: a customer paying in it owes the exact
  // dollar figure with no exchange-rate risk on either side.
  //
  // Two limits are deliberate and must not be papered over:
  //   · MNEE transfers require the issuer's own cosigner (docs.mnee.io
  //     /mnee-sdk/transfer), so MNEE can never sit inside a covenant here —
  //     no PolicyVault, no splitter, no escrow. Accepting it is a receiving
  //     decision, not a treasury one.
  //   · This codebase cannot SEE an MNEE payment. Balances live behind MNEE's
  //     own SDK, not in the UTXO set our indexers read, so paymentStatus()
  //     below is about BSV and only BSV. An MNEE invoice is settled when the
  //     issuer says so with an IR| receipt. That is stated on the pay screen
  //     rather than hidden, because a bill that silently never flips to paid
  //     is worse than one that asks a human.
  const RAILS = ['BSV', 'MNEE'];

  const CURRENCIES = {
    USD: { minor: 2, symbol: '$' },
    EUR: { minor: 2, symbol: '€' },
    GBP: { minor: 2, symbol: '£' },
  };

  function minorUnits(ccy) {
    const c = CURRENCIES[String(ccy || '').toUpperCase()];
    return c ? c.minor : 2;
  }

  /** '19.99' / 19.99 / '1 234,50' → 1999 minor units. Null when unreadable. */
  function parseAmountToMinor(input, ccy) {
    if (input == null || input === '') return null;
    let s = String(input).trim().replace(/[\s ]/g, '');
    if (!s) return null;
    // A comma is a decimal separator in most of the world and a thousands
    // separator in some of it. Decide by position rather than by locale, which
    // we do not know: "1,50" is one and a half, "1,500" is fifteen hundred only
    // if there is no other separator — so treat a comma followed by exactly two
    // digits at the END as decimal, and strip it as a group separator otherwise.
    if (/,\d{2}$/.test(s) && !/\./.test(s)) s = s.replace(/,(\d{2})$/, '.$1');
    s = s.replace(/,/g, '');
    if (!/^-?\d*(\.\d*)?$/.test(s) || s === '.' || s === '-') return null;
    const neg = s.startsWith('-');
    if (neg) return null;                    // an invoice line is never negative
    const places = minorUnits(ccy);
    const [whole, frac = ''] = s.split('.');
    if (frac.length > places) return null;    // more precision than the currency has
    const padded = (frac + '0'.repeat(places)).slice(0, places);
    const n = Number((whole || '0') + padded);
    return Number.isSafeInteger(n) ? n : null;
  }

  /** 1999 → '19.99'. Pure formatting of an exact integer, never rounding. */
  function formatMinor(minor, ccy) {
    const places = minorUnits(ccy);
    const n = Math.trunc(Number(minor) || 0);
    const s = String(Math.abs(n)).padStart(places + 1, '0');
    const whole = s.slice(0, s.length - places);
    const frac = places ? '.' + s.slice(s.length - places) : '';
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-' : '') + grouped + frac;
  }

  function formatMoney(minor, ccy) {
    const c = CURRENCIES[String(ccy || '').toUpperCase()];
    return (c ? c.symbol : '') + formatMinor(minor, ccy) + (c ? '' : ' ' + String(ccy || ''));
  }

  /**
   * Line items in, exact total out. `q` is a quantity (may be fractional, e.g.
   * 7.5 hours), `u` is the unit price in minor units. The product is rounded to
   * the minor unit PER LINE, because that is what the line says it costs — and
   * a total that does not equal the sum of its visible lines is the kind of
   * discrepancy an accountant will not forgive.
   */
  function lineTotal(item) {
    const q = Number(item && item.q);
    const u = Math.trunc(Number(item && item.u));
    if (!Number.isFinite(q) || q < 0 || !Number.isFinite(u) || u < 0) return null;
    return Math.round(q * u);
  }

  function totalMinor(items) {
    if (!Array.isArray(items) || !items.length) return null;
    let sum = 0;
    for (const it of items) {
      const t = lineTotal(it);
      if (t == null) return null;
      sum += t;
    }
    return Number.isSafeInteger(sum) ? sum : null;
  }

  function satsFor(amountMinor, ccy, rate) {
    const r = Number(rate);
    if (!(r > 0) || !Number.isFinite(amountMinor)) return null;
    const major = amountMinor / Math.pow(10, minorUnits(ccy));
    return Math.round((major / r) * SATS_PER_BSV);
  }

  const _b64encode = (s) => (typeof Buffer !== 'undefined'
    ? Buffer.from(s, 'utf8').toString('base64')
    : btoa(String.fromCharCode(...new TextEncoder().encode(s))));
  const _b64decode = (s) => (typeof Buffer !== 'undefined'
    ? Buffer.from(s, 'base64').toString('utf8')
    : new TextDecoder().decode(Uint8Array.from(atob(s), c => c.charCodeAt(0))));

  const ADDR_RE = /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/;
  const NO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$/;

  /**
   * Build the record. Everything it needs is given to it — this function does
   * no I/O and derives no keys, so it is the same function in a browser, in a
   * test and in an indexer.
   *
   * `payAddr` MUST be an address of this invoice's own (derived per invoice,
   * method C in the anchors reference). Reusing one receiving address across
   * invoices means anyone holding two of your bills can read your whole
   * revenue, and it makes "was THIS invoice paid?" unanswerable without asking
   * the customer.
   */
  function buildInvoice(input) {
    const err = (m) => ({ ok: false, error: m });
    const i = input || {};
    const ccy = String(i.ccy || 'USD').toUpperCase();
    if (!CURRENCIES[ccy]) return err(`unsupported currency ${ccy}`);
    const no = String(i.no || '').trim();
    if (!NO_RE.test(no)) return err('invoice number must be 1-32 chars of letters, digits, . _ - or /');
    if (!ADDR_RE.test(String(i.issuer || ''))) return err('issuer must be a mainnet BSV address');
    if (!ADDR_RE.test(String(i.payAddr || ''))) return err('payAddr must be a mainnet BSV address');
    if (i.payAddr === i.issuer) return err('payAddr must be this invoice\'s own address, not the issuer\'s main one — see the banner');
    const items = Array.isArray(i.items) ? i.items : [];
    if (!items.length) return err('an invoice needs at least one line item');
    if (items.length > MAX_ITEMS) return err(`at most ${MAX_ITEMS} line items`);
    const cleanItems = [];
    for (const it of items) {
      const d = String((it && it.d) || '').trim();
      if (!d) return err('every line item needs a description');
      const t = lineTotal(it);
      if (t == null) return err(`line "${d}": quantity and unit price must both be non-negative numbers`);
      cleanItems.push({ d, q: Number(it.q), u: Math.trunc(Number(it.u)) });
    }
    const amount = totalMinor(cleanItems);
    if (amount == null || amount <= 0) return err('invoice total must be greater than zero');
    const fx = i.fx && Number(i.fx.rate) > 0
      ? { rate: Number(i.fx.rate), at: String(i.fx.at || ''), src: String(i.fx.src || '') }
      : null;
    if (!fx) return err('an invoice priced in currency needs the exchange rate it was priced at');
    const sats = satsFor(amount, ccy, fx.rate);
    if (!(sats > 0)) return err('the converted satoshi amount is not positive');

    const body = {
      v: VERSION,
      no,
      issuer: String(i.issuer),
      payAddr: String(i.payAddr),
      ccy,
      amount,                       // integer minor units — the agreement
      sats,                         // its value at fx.rate, the moment it was issued
      fx,
      items: cleanItems,
      ts: Number(i.ts) || Math.floor(Date.now() / 1000),
    };
    if (i.issuerName) body.issuerName = String(i.issuerName).slice(0, 80);
    if (i.toName) body.toName = String(i.toName).slice(0, 80);
    if (i.to) body.to = String(i.to).slice(0, 120);
    if (i.due) body.due = String(i.due).slice(0, 10);   // YYYY-MM-DD
    if (i.memo) body.memo = String(i.memo).slice(0, 500);
    // Normalised, de-duplicated, BSV always first — a reader must not have to
    // guess whether ['MNEE'] also means BSV. It does: BSV is the chain.
    const accepts = ['BSV'];
    for (const r of (Array.isArray(i.accepts) ? i.accepts : [])) {
      const R = String(r || '').toUpperCase();
      if (!RAILS.includes(R)) return err(`unsupported payment rail ${R}`);
      if (!accepts.includes(R)) accepts.push(R);
    }
    if (accepts.length > 1) body.accepts = accepts;

    const record = `${PREFIX}|${VERSION}|${no}|${_b64encode(JSON.stringify(body))}`;
    const bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(record).length : record.length;
    if (bytes > MAX_RECORD_BYTES) return err(`record is ${bytes} bytes, over the ${MAX_RECORD_BYTES} limit — shorten the descriptions or the memo`);
    return { ok: true, record, invoice: body, bytes };
  }

  /** Parse an IV| record. Returns null for anything that is not one — a reader
   *  of a chain full of other people's records must never throw. */
  function parseInvoice(record) {
    try {
      const s = String(record || '');
      if (!s.startsWith(PREFIX + '|')) return null;
      const parts = s.split('|');
      if (parts.length < 4) return null;
      if (Number(parts[1]) !== VERSION) return null;
      // The base64 is the LAST field, so a description containing '|' cannot
      // shift it — it is inside the encoded JSON, not the record's framing.
      const body = JSON.parse(_b64decode(parts.slice(3).join('|')));
      if (!body || body.v !== VERSION) return null;
      if (!ADDR_RE.test(String(body.payAddr || ''))) return null;
      if (!ADDR_RE.test(String(body.issuer || ''))) return null;
      if (!Number.isSafeInteger(body.amount) || body.amount <= 0) return null;
      if (!Number.isSafeInteger(body.sats) || body.sats <= 0) return null;
      if (!Array.isArray(body.items) || !body.items.length) return null;
      // The total is recomputed, never trusted: a record whose stated amount
      // does not equal its own lines is a bill nobody can honour.
      if (totalMinor(body.items) !== body.amount) return null;
      if (String(body.no || '') !== String(parts[2] || '')) return null;
      if (body.accepts !== undefined) {
        if (!Array.isArray(body.accepts) || !body.accepts.length) return null;
        if (body.accepts.some(r => !RAILS.includes(String(r)))) return null;
        if (body.accepts[0] !== 'BSV') return null;
      }
      return body;
    } catch { return null; }
  }

  /**
   * BIP-21 URI, which is what a QR code holds. `amount` is in BSV because that
   * is what the scheme specifies — wallets do not know about our dollars.
   * Trailing zeros are trimmed so the string a wallet parses is the shortest
   * exact representation, not 0.00012300.
   */
  function bip21(payAddr, sats, label) {
    if (!ADDR_RE.test(String(payAddr || '')) || !(sats > 0)) return null;
    const bsv = (Number(sats) / SATS_PER_BSV).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
    let uri = `bitcoin:${payAddr}?amount=${bsv}`;
    if (label) uri += `&label=${encodeURIComponent(String(label).slice(0, 80))}`;
    return uri;
  }

  /**
   * Is it paid? Decided ONLY from what arrived at this invoice's own address,
   * which is why each invoice gets one. `received` is the total satoshis seen
   * there.
   *
   * `short` exists because a payer converting dollars at their own rate, a
   * moment later, will not land on our exact satoshi figure. A bill is settled
   * when what arrived is within tolerance of what was asked — default 1%, and
   * never more than the amount itself.
   */
  /** The rails this invoice states it accepts. Always includes BSV. */
  function acceptedRails(invoice) {
    const a = invoice && Array.isArray(invoice.accepts) ? invoice.accepts : null;
    return a && a[0] === 'BSV' ? a.slice() : ['BSV'];
  }

  /**
   * NOTE: BSV only, by construction — see the RAILS banner. An MNEE payment is
   * invisible to every indexer this codebase talks to, so a status computed
   * here would report a paid MNEE invoice as unpaid forever. Callers showing an
   * MNEE-accepting invoice must say that settlement is confirmed by the issuer.
   */
  function paymentStatus(invoice, received, opts) {
    const asked = Number(invoice && invoice.sats) || 0;
    const got = Math.max(0, Number(received) || 0);
    const tolBps = Number((opts && opts.toleranceBps) != null ? opts.toleranceBps : 100);
    const floor = Math.max(0, asked - Math.floor((asked * tolBps) / 10000));
    if (!asked) return { state: 'invalid', got, asked, short: 0 };
    if (got === 0) return { state: 'unpaid', got, asked, short: asked };
    if (got >= floor) return { state: got > asked ? 'overpaid' : 'paid', got, asked, short: 0 };
    return { state: 'partial', got, asked, short: asked - got };
  }

  /** The issuer's acknowledgement, so "paid" is on the record and not just in
   *  one party's screen. Deliberately tiny: it points at the bill and at the
   *  transaction that settled it. */
  function buildReceipt(input) {
    const i = input || {};
    const invoiceTxid = String(i.invoiceTxid || '');
    if (!/^[0-9a-f]{64}$/i.test(invoiceTxid)) return { ok: false, error: 'invoiceTxid must be a 64-hex txid' };
    const paidSats = Math.trunc(Number(i.paidSats));
    if (!(paidSats > 0)) return { ok: false, error: 'paidSats must be positive' };
    const body = { v: VERSION, inv: invoiceTxid, sats: paidSats, ts: Number(i.ts) || Math.floor(Date.now() / 1000) };
    if (i.paidTxid && /^[0-9a-f]{64}$/i.test(String(i.paidTxid))) body.tx = String(i.paidTxid);
    if (i.note) body.note = String(i.note).slice(0, 200);
    return { ok: true, record: `${RECEIPT_PREFIX}|${VERSION}|${invoiceTxid}|${_b64encode(JSON.stringify(body))}`, receipt: body };
  }

  function parseReceipt(record) {
    try {
      const s = String(record || '');
      if (!s.startsWith(RECEIPT_PREFIX + '|')) return null;
      const parts = s.split('|');
      if (parts.length < 4 || Number(parts[1]) !== VERSION) return null;
      const body = JSON.parse(_b64decode(parts.slice(3).join('|')));
      if (!body || body.v !== VERSION || !/^[0-9a-f]{64}$/i.test(String(body.inv || ''))) return null;
      if (!Number.isSafeInteger(body.sats) || body.sats <= 0) return null;
      if (String(body.inv) !== String(parts[2])) return null;
      return body;
    } catch { return null; }
  }

  /** The suffix this invoice's own key is derived from (method C). Kept here so
   *  the UI, the recovery scan and any future indexer agree on it by
   *  construction rather than by convention. */
  function payKeySuffix(seq) {
    const n = Math.trunc(Number(seq));
    if (!Number.isSafeInteger(n) || n < 0) return null;
    return ':invoice:' + n;
  }

  return {
    PREFIX, RECEIPT_PREFIX, VERSION, MAX_ITEMS, MAX_RECORD_BYTES, CURRENCIES, RAILS,
    minorUnits, parseAmountToMinor, formatMinor, formatMoney,
    lineTotal, totalMinor, satsFor,
    buildInvoice, parseInvoice, bip21, paymentStatus, acceptedRails,
    buildReceipt, parseReceipt, payKeySuffix,
  };
});
