/**
 * pay-core.js — what a micropayment IS, separate from any screen or server.
 *
 * micropayments-1c-store-plan-2026-11-06.md, Ф1–Ф2. One copy of the rules a
 * purchase is judged by: the price in cents and the sats it means, whether a
 * payment transaction is final and actually pays, the buy record it carries,
 * the receipt a worker signs, and the wire formats external agents speak
 * (x402 v2, BRC-29 key ids for BRC-121/105).
 *
 * ── Dual runtime, ONE copy ──────────────────────────────────────────────────
 * The browser evals this file (it assigns window.bc_pay) and Node require()s
 * it — the invoice-core.js arrangement. infra/ ships as a self-contained kit,
 * so the paywall worker reads infra/lib/pay-core.cjs, a byte-for-byte copy
 * made by gen-core-mirrors.mjs (`--check` fails the test gate on drift). Edit
 * THIS file, then run `node gen-core-mirrors.mjs`.
 *
 * ── Pure ────────────────────────────────────────────────────────────────────
 * No fetch, no storage, no wallet. Callers pass in what they read (a parsed
 * transaction, a quote, the chain tip) and get back a plain verdict, so the
 * buyer's tab, the seller's tab and the worker reach the same answer from the
 * same inputs. The only platform API used is crypto.subtle (sha256, for the
 * Merkle helpers) and crypto.getRandomValues (order ids) — both global in
 * browsers and in Node ≥ 19.
 *
 * ── Money ───────────────────────────────────────────────────────────────────
 * Prices are integer minor units of their currency: `SAT` (satoshis), `USD`
 * (cents) or `USDm` (milli-cents, 1¢ = 1000 — for prices below a cent).
 * Exchange rates are integer satoshis per dollar, the unit the price oracle
 * signs (indexers/oracle/oracle_worker.mjs /attest/price). Every sats figure
 * is rounded UP for what a buyer must pay, so rounding never short-changes a
 * seller.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.bc_pay = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = 1;

  // Minor units per dollar. SAT has none: its price already is the sats.
  const CCY = Object.freeze({ SAT: 0, USD: 100, USDm: 100000 });
  const DEFAULT_TOL_BPS = 300;           // 3% exchange-rate tolerance (seller side)
  const QUOTE_MAX_AGE_SEC = 600;         // a quote older than 10 min is not used
  const SEQ_FINAL = 0xffffffff;
  const LOCKTIME_THRESHOLD = 500000000;  // below: block height, at/above: unix time
  const MTP_LAG_SEC = 3600;              // MTP trails wall-clock by ~1h (no relative timelocks on BSV)

  // The price oracle's Rabin public key (oracleId 'main', epoch 1). A quote is
  // only "signed" if it verifies against a key the caller pins — never against
  // the pubKeyN the oracle's own response carries.
  const ORACLE_PRICE_PUBN = '10006763404228263260379101797550410848260687670067994383670048511016691149566315527546767578675550746969327582739068881746612061597999086162236931145837561';

  const isInt = (n) => Number.isSafeInteger(n);
  const isHex = (s, len) => typeof s === 'string' && /^[0-9a-f]*$/i.test(s) && s.length % 2 === 0 && (len == null || s.length === len);
  const isTxid = (s) => isHex(s, 64);

  // ── Prices ────────────────────────────────────────────────────────────────

  /** Sats a price means at `satsPerUsd`, rounded up. null when it can't be priced. */
  function satsFor(priceMinor, ccy, satsPerUsd) {
    const p = Number(priceMinor);
    if (!isInt(p) || p < 0 || !(ccy in CCY)) return null;
    if (ccy === 'SAT') return p;
    const r = Number(satsPerUsd);
    if (!isInt(r) || r <= 0) return null;
    const per = CCY[ccy];
    // p * r stays well inside 2^53 for any realistic price (1e9 minor × 1e8 rate = 1e17 would not;
    // BigInt keeps it exact regardless).
    const n = BigInt(p) * BigInt(r);
    const q = n / BigInt(per), rem = n % BigInt(per);
    return Number(rem === 0n ? q : q + 1n);
  }

  /** Inverse, for display: how many minor units of `ccy` `sats` is worth (rounded down). */
  function minorFor(sats, ccy, satsPerUsd) {
    const s = Number(sats), r = Number(satsPerUsd);
    if (!isInt(s) || s < 0 || !(ccy in CCY)) return null;
    if (ccy === 'SAT') return s;
    if (!isInt(r) || r <= 0) return null;
    return Number((BigInt(s) * BigInt(CCY[ccy])) / BigInt(r));
  }

  /**
   * The least a seller accepts for `units` of a listing. The seller's own rate
   * sets the price; a buyer's quote — only if the caller already verified its
   * signature and age — may lower it (the buyer paid what their quote said a
   * moment ago). Both are then discounted by the listing's tolerance.
   */
  function requiredSats(listing, sellerSatsPerUsd, opts = {}) {
    const units = opts.units == null ? 1 : Number(opts.units);
    if (!isInt(units) || units <= 0) return null;
    const ccy = listing && listing.ccy;
    const price = Number(listing && listing.priceMinor);
    if (!isInt(price)) return null;
    const tol = isInt(Number(listing.tolBps)) ? Math.min(Math.max(Number(listing.tolBps), 0), 5000) : DEFAULT_TOL_BPS;
    const total = price * units;
    if (ccy === 'SAT') return satsFor(total, 'SAT'); // no rate involved, no tolerance
    // Either rate alone is enough (the seller's oracle call can fail; a
    // verified buyer quote is the price the buyer was shown a moment ago).
    const cands = [satsFor(total, ccy, sellerSatsPerUsd), opts.buyerSatsPerUsd != null ? satsFor(total, ccy, opts.buyerSatsPerUsd) : null]
      .filter((x) => x != null);
    if (!cands.length) return null;
    return Math.ceil(Math.min(...cands) * (10000 - tol) / 10000);
  }

  /** Format minor units for people: 1 → "1¢", 250 → "$2.50", 10 USDm → "0.01¢", sats → "571 sat". */
  function formatPrice(priceMinor, ccy) {
    const p = Number(priceMinor);
    if (!isInt(p)) return '';
    if (ccy === 'SAT') return p.toLocaleString('en-US') + ' sat';
    if (ccy === 'USDm') {
      const cents = p / 1000;
      return (cents >= 100 ? '$' + (cents / 100).toFixed(2) : +cents.toFixed(3) + '¢');
    }
    if (ccy === 'USD') return p >= 100 ? '$' + (p / 100).toFixed(2) : p + '¢';
    return String(p);
  }

  // ── Quotes ────────────────────────────────────────────────────────────────

  /**
   * Normalize a price-oracle /attest/price response into a quote. Checks that
   * the signed message really encodes the price and time it claims (price LE4
   * ‖ time LE4); the Rabin signature itself is checked by the caller with
   * oracle-rabin.js against ORACLE_PRICE_PUBN, which sets `verified`.
   */
  function quoteFromOracle(j) {
    if (!j || j.ok === false) return null;
    const price = Number(j.price), time = Number(j.time);
    if (!isInt(price) || price <= 0 || price > 0xffffffff || !isInt(time) || time <= 0 || time > 0xffffffff) return null;
    const le4 = (n) => { let h = ''; for (let i = 0; i < 4; i++) h += ((n >>> (8 * i)) & 0xff).toString(16).padStart(2, '0'); return h; };
    const msgHex = le4(price) + le4(time);
    if (j.msgHex && String(j.msgHex).toLowerCase() !== msgHex) return null;
    const sig = j.sig && j.sig.s != null ? { s: String(j.sig.s), paddingHex: String(j.sig.paddingHex || '') } : null;
    return { satsPerUsd: price, time, src: 'oracle:' + (j.oracleId || 'main'), msgHex, sig, verified: false };
  }

  /** A quote from a plain USD-per-BSV figure (e.g. WOC /exchangerate) — never signed. */
  function quoteFromUsd(usdPerBsv, src, nowSec) {
    const u = Number(usdPerBsv);
    if (!(u > 0) || !Number.isFinite(u)) return null;
    const r = Math.round(1e8 / u);
    if (!isInt(r) || r <= 0) return null;
    return { satsPerUsd: r, time: Math.floor(Number(nowSec) || Date.now() / 1000), src: String(src || 'usd'), msgHex: '', sig: null, verified: false };
  }

  function quoteFresh(q, nowSec, maxAgeSec = QUOTE_MAX_AGE_SEC) {
    if (!q || !isInt(Number(q.time))) return false;
    const age = Number(nowSec) - Number(q.time);
    return age >= -60 && age <= maxAgeSec; // allow a minute of clock skew
  }

  /**
   * A signed quote as one record field: 'price.time.s.paddingHex' (≈170 chars,
   * ≈17 sats in an OP_RETURN). Carrying it in the buy record lets anyone
   * re-check, long after the fact and from the chain alone, which rate the
   * buyer paid at — the seller's current rate is the wrong yardstick for an
   * order verified hours later.
   */
  function encodeQuote(q) {
    if (!q || !q.sig || !isInt(Number(q.satsPerUsd)) || !isInt(Number(q.time))) return '';
    return [q.satsPerUsd, q.time, String(q.sig.s), String(q.sig.paddingHex || '')].join('.');
  }
  function decodeQuote(field) {
    const p = String(field || '').split('.');
    if (p.length !== 4 || !/^\d+$/.test(p[0]) || !/^\d+$/.test(p[1]) || !/^\d+$/.test(p[2]) || !isHex(p[3])) return null;
    return quoteFromOracle({ ok: true, price: Number(p[0]), time: Number(p[1]), sig: { s: p[2], paddingHex: p[3] } });
  }

  /**
   * May a (signature-verified) quote set the price of a payment first seen at
   * `seenAtSec`? Live checks pass the current time and the 10-minute window;
   * a check made later passes the block time and a wider window (a payment
   * can wait for its block), never a quote from after the payment.
   */
  function quoteUsableAt(q, seenAtSec, maxAgeSec = QUOTE_MAX_AGE_SEC) {
    if (!q || !q.verified) return false;
    const age = Number(seenAtSec) - Number(q.time);
    return Number.isFinite(age) && age >= -60 && age <= maxAgeSec;
  }

  /**
   * The least an outside app priced at `cents` had to be paid, by the rate its
   * purchase names (APP_BUY field 6, encodeQuote). `quote`: decodeQuote() of
   * it, `verified` set by the caller; `seenAtSec`: the time of the block the
   * payment is in, or now while it is in none. null = it proves no purchase.
   * The rate must be signed and from the two days before the payment: the draft
   * waits in the Outbox (at most a day, core.js bc.appStore.stale) and then for
   * its block, whose clock may be a little slow. Purchases without a rate were
   * made until 2027-01-08, when a cent was about 72,000 sats.
   */
  const APP_RATE_AGE_SEC = 2 * 86400, APP_CLOCK_SEC = 2 * 3600, APP_NO_RATE_UNTIL = 1799366400, APP_NO_RATE_SATS = 50000;
  function appBuyLeast(cents, quote, seenAtSec) {
    const c = Number(cents), at = Number(seenAtSec);
    if (!isInt(c) || c <= 0 || !(at > 0)) return null;
    if (!quote) return at <= APP_NO_RATE_UNTIL ? c * APP_NO_RATE_SATS : null;
    if (!quoteUsableAt(quote, at + APP_CLOCK_SEC, APP_RATE_AGE_SEC + APP_CLOCK_SEC)) return null;
    return requiredSats({ ccy: 'USD', priceMinor: c }, quote.satsPerUsd);
  }

  // ── Records ───────────────────────────────────────────────────────────────

  const hexOf = (s) => {
    const b = new TextEncoder().encode(String(s == null ? '' : s));
    let h = ''; for (const x of b) h += x.toString(16).padStart(2, '0'); return h;
  };
  const textOf = (h) => {
    if (!h || !isHex(h)) return '';
    const b = new Uint8Array(h.length / 2);
    for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16);
    try { return new TextDecoder().decode(b); } catch { return ''; }
  };
  const clean = (v) => String(v == null ? '' : v).replace(/\|/g, '');

  /**
   * BOOK_LIST, both versions, into one shape. v2 (sats only):
   *   BOOK_LIST|2|storeId|bookId|sellerAddr|stateAddr|priceSats|payAddr|subDays|inStock|listed|catHex|titleHex|coverRefHex|previewHex|contentTxid|prevTxid|ts
   * v3 (price in a currency):
   *   BOOK_LIST|3|storeId|bookId|sellerAddr|stateAddr|ccy|priceMinor|tolBps|payAddr|subDays|inStock|listed|catHex|titleHex|authorHex|coverRefHex|previewHex|contentTxid|prevTxid|workerUrl|ts
   * Returns null for anything else — a v4 record is "not understood", never misread.
   */
  function parseBookList(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'BOOK_LIST') return null;
    if (p[1] === '2' && p.length >= 18) {
      const [, , storeId, bookId, sellerAddr, stateAddr, price, payAddr, subDays, inStock, listed, catHex, titleHex, coverHex, prevHex, contentTxid, prevTxid, ts] = p;
      return {
        v: 2, storeId, bookId, sellerAddr, stateAddr: stateAddr || '',
        ccy: 'SAT', priceMinor: Number(price || 0), tolBps: null, priceSats: Number(price || 0),
        payAddr: payAddr || sellerAddr, subDays: Number(subDays || 0),
        inStock: String(inStock) !== '0', listed: String(listed) === '1',
        catHex, titleHex, authorHex: '', coverHex, previewHex: prevHex,
        contentTxid: contentTxid || '', prevTxid: prevTxid || '', workerUrl: '', ts: Number(ts || 0),
      };
    }
    if (p[1] === '3' && p.length >= 22) {
      const [, , storeId, bookId, sellerAddr, stateAddr, ccy, priceMinor, tolBps, payAddr, subDays, inStock, listed, catHex, titleHex, authorHex, coverHex, prevHex, contentTxid, prevTxid, workerUrlHex, ts] = p;
      if (!(ccy in CCY)) return null;
      const pm = Number(priceMinor || 0);
      return {
        v: 3, storeId, bookId, sellerAddr, stateAddr: stateAddr || '',
        ccy, priceMinor: pm, tolBps: Number(tolBps || 0), priceSats: ccy === 'SAT' ? pm : null,
        payAddr: payAddr || sellerAddr, subDays: Number(subDays || 0),
        inStock: String(inStock) !== '0', listed: String(listed) === '1',
        catHex, titleHex, authorHex, coverHex, previewHex: prevHex,
        contentTxid: contentTxid || '', prevTxid: prevTxid || '', workerUrl: textOf(workerUrlHex), ts: Number(ts || 0),
      };
    }
    return null;
  }

  /** Build a BOOK_LIST record. Writes v2 for a plain sats price (old readers keep working), v3 otherwise. */
  function buildBookList(b) {
    const ccy = b.ccy || 'SAT';
    if (!(ccy in CCY)) throw new Error('unknown currency ' + ccy);
    const pm = Number(b.priceMinor != null ? b.priceMinor : b.priceSats);
    if (!isInt(pm) || pm < 0) throw new Error('price must be a non-negative integer of minor units');
    const common = [b.subDays || 0, b.inStock === false ? '0' : '1', b.listed ? '1' : '0', b.catHex || '', b.titleHex || ''];
    const v2able = ccy === 'SAT' && !b.authorHex && !b.workerUrl;
    if (v2able) {
      return ['BOOK_LIST', '2', b.storeId, b.bookId, b.sellerAddr, b.stateAddr || '', pm, b.payAddr || b.sellerAddr,
        ...common, b.coverHex || '', b.previewHex || '', b.contentTxid || '', b.prevTxid || '', b.ts || Date.now()].map(clean).join('|');
    }
    const tol = b.tolBps == null ? (ccy === 'SAT' ? 0 : DEFAULT_TOL_BPS) : Number(b.tolBps);
    return ['BOOK_LIST', '3', b.storeId, b.bookId, b.sellerAddr, b.stateAddr || '', ccy, pm, tol, b.payAddr || b.sellerAddr,
      ...common, b.authorHex || '', b.coverHex || '', b.previewHex || '', b.contentTxid || '', b.prevTxid || '',
      b.workerUrl ? hexOf(b.workerUrl) : '', b.ts || Date.now()].map(clean).join('|');
  }

  /** Fresh order id: 'ord_' + 16 hex chars from the platform CSPRNG. */
  function newOrderId() {
    const b = new Uint8Array(8);
    globalThis.crypto.getRandomValues(b);
    let h = ''; for (const x of b) h += x.toString(16).padStart(2, '0');
    return 'ord_' + h;
  }

  /**
   * Buy records carried in the payment transaction's OP_RETURN.
   *   BOOK_BUY|3|orderId|storeId|bookId|buyerAddr|buyerEciesPub|priceSats|quote|ts
   *   DM_BUY|1|orderId|productId|buyerAddr|beneficiaryAddr|buyerEciesPub|units|priceSats|quote|ts[|version|contentSha256]
   *   (the last two, 2026-12-03, paywall audit F13: the version the buyer SAW; the worker refuses the payment
   *   if the live listing is another version. Optional and trailing — older parsers read the first 11 fields.)
   * `quote` is encodeQuote() of the signed rate the buyer priced at ('' for SAT prices).
   * (BOOK_BUY v2 — `…|priceSats|payTxid|ts` — is still parsed for old orders.)
   */
  function buildBuyRecord(kind, o) {
    if (kind === 'BOOK') {
      return ['BOOK_BUY', '3', o.orderId, o.storeId, o.bookId, o.buyerAddr, o.buyerEciesPub || '', o.priceSats, encodeQuote(o.quote), o.ts || Date.now()].map(clean).join('|');
    }
    if (kind === 'DM') {
      const f = ['DM_BUY', '1', o.orderId, o.productId, o.buyerAddr, o.beneficiaryAddr || '', o.buyerEciesPub || '', o.units || 1, o.priceSats, encodeQuote(o.quote), o.ts || Date.now()];
      if (o.version != null && o.version !== '') f.push(o.version, o.contentSha256 || '');
      return f.map(clean).join('|');
    }
    throw new Error('unknown buy record kind ' + kind);
  }

  function parseBuyRecord(rec) {
    const p = String(rec || '').split('|');
    if (p[0] === 'BOOK_BUY' && p[1] === '2' && p.length >= 10) {
      return { kind: 'BOOK', v: 2, orderId: p[2], storeId: p[3], bookId: p[4], buyerAddr: p[5], buyerEciesPub: p[6], priceSats: Number(p[7] || 0), quote: null, ts: Number(p[9] || 0) };
    }
    if (p[0] === 'BOOK_BUY' && p[1] === '3' && p.length >= 10) {
      return { kind: 'BOOK', v: 3, orderId: p[2], storeId: p[3], bookId: p[4], buyerAddr: p[5], buyerEciesPub: p[6], priceSats: Number(p[7] || 0), quote: decodeQuote(p[8]), ts: Number(p[9] || 0) };
    }
    if (p[0] === 'DM_BUY' && p[1] === '2' && /^[0-9a-f]{64}$/.test(p[2] || '')) {
      return { kind: 'DM', v: 2, commit: p[2], sealed: p[3] || '' };
    }
    if (p[0] === 'DM_BUY' && p[1] === '1' && p.length >= 11) {
      return { kind: 'DM', v: 1, orderId: p[2], productId: p[3], buyerAddr: p[4], beneficiaryAddr: p[5] || p[4], buyerEciesPub: p[6], units: Number(p[7] || 1), priceSats: Number(p[8] || 0), quote: decodeQuote(p[9]), ts: Number(p[10] || 0),
        version: p[11] !== undefined && p[11] !== '' && Number.isFinite(Number(p[11])) ? Number(p[11]) : null, contentSha256: p[12] || '' };
    }
    return null;
  }

  /**
   * Private purchases (2026-12-03, paywall audit F14). A v1 DM_BUY told everyone who bought what, for whom and
   * with which reading key. v2 puts on chain only
   *   DM_BUY|2|commit|sealed
   * commit = sha256(v1Record + '|' + salt) — binds the payment to exactly one purchase record;
   * sealed = the buyer's own encrypted copy (AES-GCM, key from their wallet), so they can restore the purchase
   *          on another device; nobody else can read it.
   * The v1 record and the salt go to the worker in the purchase request (and, if the buyer writes a review, into
   * the DM_RATE — revealing that one purchase is the reviewer's choice).
   */
  async function commitBuyRecord(v1Record, salt) { return sha256Hex(String(v1Record) + '|' + String(salt)); }
  function buildBuyCommitment(commit, sealed = '') {
    if (!/^[0-9a-f]{64}$/.test(String(commit))) throw new Error('commit must be sha256 hex');
    return 'DM_BUY|2|' + commit + (sealed ? '|' + clean(sealed) : '');
  }
  /** The v1 record a v2 commitment stands for, if `reveal` = { record, salt } matches it; else null. */
  async function openBuyCommitment(onChainRecord, reveal) {
    const c = parseBuyRecord(onChainRecord);
    if (!c || c.v !== 2 || !reveal || !reveal.record || !reveal.salt) return null;
    if (await commitBuyRecord(reveal.record, reveal.salt) !== c.commit) return null;
    const b = parseBuyRecord(reveal.record);
    return b && b.kind === 'DM' && b.v === 1 ? b : null;
  }

  /**
   * A prepaid-credit top-up names the account it credits (2026-12-03, treasury split): BC_TOPUP|1|addr.
   * The treasury credits a payment only to the address named IN the transaction, and only when that same
   * address signed the request — whoever relays the payment cannot re-label it.
   */
  function buildTopupRecord(addr) { return ['BC_TOPUP', '1', addr].map(clean).join('|'); }
  function parseTopupRecord(rec) {
    const p = String(rec || '').split('|');
    return p[0] === 'BC_TOPUP' && p[1] === '1' && p[2] ? { addr: p[2] } : null;
  }

  // ── Transactions ──────────────────────────────────────────────────────────
  // A "tx" here is a plain description any library can produce:
  //   { lockTime, inputs:[{ sequence }], outputs:[{ satoshis, scriptHex }] }
  // (@bsv/sdk: tx.lockTime, input.sequence, output.lockingScript.toHex();
  //  bsv 1.5.5: tx.nLockTime, input.sequenceNumber, output.script.toHex()).

  /**
   * Consensus finality. A non-final transaction can be replaced before it is
   * mined, so nothing is handed out against one. Time locks are judged
   * against wall-clock minus the ~1h MTP lag — stricter than the chain, never
   * looser.
   */
  function isFinal(tx, ctx = {}) {
    const lt = Number(tx && tx.lockTime) || 0;
    const ins = (tx && tx.inputs) || [];
    if (ins.every((i) => Number(i.sequence) === SEQ_FINAL)) return { ok: true };
    if (lt === 0) return { ok: true };
    if (lt < LOCKTIME_THRESHOLD) {
      const tip = Number(ctx.tipHeight);
      if (!isInt(tip)) return { ok: false, reason: 'non-final: height lock with unknown tip' };
      return lt <= tip ? { ok: true } : { ok: false, reason: `non-final: locked to height ${lt}` };
    }
    const now = Number(ctx.nowSec) || Math.floor(Date.now() / 1000);
    return lt < now - MTP_LAG_SEC ? { ok: true } : { ok: false, reason: `non-final: locked to time ${lt}` };
  }

  /**
   * Does `tx` pay at least `minSats` to `scriptHex`? Outputs to the same
   * script are summed (a wallet may split a payment). Returns the first
   * matching vout for receipts.
   */
  function checkPayment(tx, expect) {
    const want = String(expect && expect.scriptHex || '').toLowerCase();
    const min = Number(expect && expect.minSats);
    if (!want || !isInt(min) || min < 0) return { ok: false, reason: 'bad expectation' };
    let paid = 0, vout = -1;
    ((tx && tx.outputs) || []).forEach((o, i) => {
      if (String(o.scriptHex || '').toLowerCase() === want) { paid += Number(o.satoshis) || 0; if (vout < 0) vout = i; }
    });
    if (vout < 0) return { ok: false, reason: 'no output to the payee', paidSats: 0 };
    if (paid < min) return { ok: false, reason: `underpaid: ${paid} < ${min} sat`, paidSats: paid, vout };
    return { ok: true, paidSats: paid, vout };
  }

  /** The OP_RETURN text of a tx description (first `OP_FALSE OP_RETURN <push>` output), or ''. */
  function opReturnText(tx) {
    for (const o of (tx && tx.outputs) || []) {
      const h = String(o.scriptHex || '').toLowerCase();
      if (!h.startsWith('006a') && !h.startsWith('6a')) continue;
      let i = h.startsWith('006a') ? 4 : 2;
      let out = '';
      while (i < h.length) {
        const op = parseInt(h.substr(i, 2), 16); i += 2;
        let len;
        if (op >= 1 && op <= 75) len = op;
        else if (op === 0x4c) { len = parseInt(h.substr(i, 2), 16); i += 2; }
        else if (op === 0x4d) { len = parseInt(h.substr(i + 2, 2) + h.substr(i, 2), 16); i += 4; }
        else if (op === 0x4e) { len = parseInt(h.substr(i + 6, 2) + h.substr(i + 4, 2) + h.substr(i + 2, 2) + h.substr(i, 2), 16); i += 8; }
        else break;
        out += textOf(h.substr(i, len * 2)); i += len * 2;
        break; // records are one push
      }
      if (out) return out;
    }
    return '';
  }

  // ── Risk ──────────────────────────────────────────────────────────────────

  /**
   * Unconfirmed exposure per payer. `open` is a list of { cents } for this
   * payer's not-yet-mined payments; a new one of `addCents` is allowed while
   * the total stays within `limitCents` (D4: 25¢; 5¢ while ARC is degraded).
   */
  function exposureAllows(open, addCents, limitCents) {
    const sum = (open || []).reduce((s, x) => s + (Number(x.cents) || 0), 0);
    return sum + Number(addCents || 0) <= Number(limitCents);
  }

  // ── Receipts ──────────────────────────────────────────────────────────────

  /** Canonical JSON: sorted keys, no whitespace — the bytes a worker signs and a buyer re-derives. */
  function canonicalJSON(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
    return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonicalJSON(v[k])).join(',') + '}';
  }

  // version / contentSha256 (2026-12-03, paywall audit F13): which content the receipt is for
  const RECEIPT_FIELDS = ['v', 'kind', 'orderId', 'productId', 'payer', 'beneficiary', 'txid', 'vout', 'sats', 'cents', 'units', 'protocol', 'worker', 'grantedAt', 'expiresAt', 'nonce', 'costSats', 'balanceAfter', 'requestSha', 'responseSha', 'version', 'contentSha256'];

  /** A receipt body restricted to known fields, plus the exact string to sign. */
  function buildReceipt(fields) {
    const r = { v: VERSION };
    for (const k of RECEIPT_FIELDS) if (k !== 'v' && fields[k] !== undefined && fields[k] !== null && fields[k] !== '') r[k] = fields[k];
    if (!r.kind) throw new Error('receipt needs a kind');
    return { receipt: r, message: 'BC_RCPT1|' + canonicalJSON(r) };
  }

  // ── Merkle (GRANT_BATCH, RCPT_ROOT, BC_SNAP3, dataset rows) ───────────────
  // Leaves and nodes are 32-byte hex. parent = sha256(left ‖ right); an odd
  // last node is paired with itself (the Bitcoin rule). Single sha256 — these
  // trees are ours, not block trees.

  function _bytes(hex) { const b = new Uint8Array(hex.length / 2); for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16); return b; }
  function _hex(buf) { let h = ''; for (const x of new Uint8Array(buf)) h += x.toString(16).padStart(2, '0'); return h; }
  async function sha256Hex(data) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    return _hex(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  }
  async function _pair(a, b) { const buf = new Uint8Array(64); buf.set(_bytes(a), 0); buf.set(_bytes(b), 32); return sha256Hex(buf); }

  async function merkleRoot(leaves) {
    if (!leaves || !leaves.length) return null;
    let level = leaves.map((x) => String(x).toLowerCase());
    if (!level.every((x) => isHex(x, 64))) throw new Error('merkle leaves must be 32-byte hex');
    while (level.length > 1) {
      const next = [];
      for (let i = 0; i < level.length; i += 2) next.push(await _pair(level[i], level[i + 1] || level[i]));
      level = next;
    }
    return level[0];
  }

  /** Path for leaf `index`: [{ hash, right }] — `right` = the sibling sits on the right. */
  async function merkleProof(leaves, index) {
    if (!leaves || index < 0 || index >= leaves.length) return null;
    let level = leaves.map((x) => String(x).toLowerCase()), i = index;
    const path = [];
    while (level.length > 1) {
      const sib = i % 2 === 0 ? (level[i + 1] || level[i]) : level[i - 1];
      path.push({ hash: sib, right: i % 2 === 0 });
      const next = [];
      for (let k = 0; k < level.length; k += 2) next.push(await _pair(level[k], level[k + 1] || level[k]));
      level = next; i = Math.floor(i / 2);
    }
    return path;
  }

  async function verifyMerkleProof(leaf, path, root) {
    let h = String(leaf).toLowerCase();
    for (const step of path || []) h = step.right ? await _pair(h, step.hash) : await _pair(step.hash, h);
    return h === String(root).toLowerCase();
  }

  // ── Merkle proofs: WOC's TSC shape → BRC-74 BUMP path ───────────────────
  /**
   * WhatsOnChain answers /tx/<id>/proof/tsc with { index, nodes[] } (a '*'
   * node = duplicate of the working hash); BEEF wants a BRC-74 BUMP path —
   * per level, the sibling's offset and hash. Both runtimes build BEEF from
   * WOC proofs, so the conversion lives here once (infra/lib/beef.mjs has the
   * same rule for the chain.mjs broadcast path).
   */
  function tscToBumpPath(txid, index, nodes) {
    const i = Number(index);
    if (!isTxid(txid) || !isInt(i) || i < 0 || !Array.isArray(nodes)) return null;
    const path = [];
    const sib = (h) => (i >> h) ^ 1;
    const leaf = (h) => (nodes[h] === '*' ? { offset: sib(h), duplicate: true } : { offset: sib(h), hash: String(nodes[h]).toLowerCase() });
    if (!nodes.length) return [[{ offset: i, hash: txid.toLowerCase(), txid: true }]];
    path.push([{ offset: i, hash: txid.toLowerCase(), txid: true }, leaf(0)]);
    for (let h = 1; h < nodes.length; h++) path.push([leaf(h)]);
    return path;
  }

  // ── BRC-29 (payment key ids used by BRC-121 and BRC-105) ──────────────────

  const BRC29_PROTOCOL = Object.freeze([2, '3241645161d8']);
  /** keyID for a BRC-29 payment: '<derivationPrefix> <derivationSuffix>'. */
  function brc29KeyId(prefix, suffix) { return String(prefix) + ' ' + String(suffix); }
  /** BRC-43 invoice number the BRC-42 derivation hashes: '2-3241645161d8-<keyID>'. */
  function brc29Invoice(prefix, suffix) { return BRC29_PROTOCOL[0] + '-' + BRC29_PROTOCOL[1] + '-' + brc29KeyId(prefix, suffix); }

  // ── x402 v2 (scheme "exact", network "bsv:mainnet") ───────────────────────
  // Headers carry base64 JSON: PAYMENT-REQUIRED (server → client, with 402),
  // PAYMENT-SIGNATURE (client → server), PAYMENT-RESPONSE (server → client).
  // BSV conventions follow x402-rack's bsv-pay: amount in sats as a string,
  // asset "BSV", payTo = the payee's locking script hex.

  const X402 = Object.freeze({ VERSION: 2, SCHEME: 'exact', NETWORK: 'bsv:mainnet', ASSET: 'BSV' });

  function b64encodeJSON(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = ''; for (const x of bytes) bin += String.fromCharCode(x);
    return btoa(bin);
  }
  function b64decodeJSON(s) {
    try {
      const bin = atob(String(s || '').trim());
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch { return null; }
  }

  function x402Required({ url, description, mimeType, sats, payToScriptHex, maxTimeoutSeconds = 60, extra = {} }) {
    return {
      x402Version: X402.VERSION,
      resource: { url, description: description || '', mimeType: mimeType || 'application/json' },
      accepts: [{
        scheme: X402.SCHEME, network: X402.NETWORK, amount: String(sats), asset: X402.ASSET,
        payTo: String(payToScriptHex).toLowerCase(), maxTimeoutSeconds, extra,
      }],
    };
  }

  /**
   * Read a PAYMENT-SIGNATURE (v2) / X-PAYMENT (v1) header. Returns
   * { accepted, beef?, rawtx? } or null. Only the BSV "exact" scheme is
   * understood; anything else is "not for us", never guessed at.
   */
  function x402ParsePayment(header) {
    const p = b64decodeJSON(header);
    if (!p || typeof p !== 'object') return null;
    const accepted = p.accepted || p.paymentRequirements || { scheme: p.scheme, network: p.network };
    if (!accepted || accepted.scheme !== X402.SCHEME || accepted.network !== X402.NETWORK) return null;
    const body = p.payload || {};
    const beef = typeof body.beef === 'string' ? body.beef : null;
    const rawtx = typeof body.rawtx === 'string' ? body.rawtx : (typeof body.transaction === 'string' ? body.transaction : null);
    if (!beef && !rawtx) return null;
    return { version: Number(p.x402Version) || 1, accepted, beef, rawtx, resource: p.resource || null };
  }

  function x402Response({ success, txid, payer, errorReason, amount }) {
    const r = { success: !!success, transaction: txid || '', network: X402.NETWORK };
    if (payer) r.payer = payer;
    if (amount != null) r.amount = String(amount);
    if (errorReason) r.errorReason = errorReason;
    return r;
  }

  return {
    VERSION, CCY, DEFAULT_TOL_BPS, QUOTE_MAX_AGE_SEC, SEQ_FINAL, ORACLE_PRICE_PUBN, BRC29_PROTOCOL, X402,
    isTxid, hexOf, textOf,
    satsFor, minorFor, requiredSats, formatPrice,
    quoteFromOracle, quoteFromUsd, quoteFresh, encodeQuote, decodeQuote, quoteUsableAt, appBuyLeast,
    parseBookList, buildBookList, newOrderId, buildBuyRecord, parseBuyRecord,
    commitBuyRecord, buildBuyCommitment, openBuyCommitment, buildTopupRecord, parseTopupRecord,
    isFinal, checkPayment, opReturnText, exposureAllows,
    canonicalJSON, buildReceipt,
    sha256Hex, merkleRoot, merkleProof, verifyMerkleProof, tscToBumpPath,
    brc29KeyId, brc29Invoice,
    b64encodeJSON, b64decodeJSON, x402Required, x402ParsePayment, x402Response,
  };
});
