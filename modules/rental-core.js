/**
 * rental-core.js — Rental: record formats, the item calendar and the rules of
 * the item coin (docs/plans/rental-item-coin-plan-2026-12-23.md, phase 0).
 *
 * Pure: no network, no DOM, no keys. The browser loads it as window.bc_rental;
 * the box's indexer reads the same bytes from infra/lib/rental-core.cjs
 * (gen-core-mirrors.mjs). Never parse RN_* by hand anywhere else.
 *
 * THE ITEM COIN. A rented thing is one 1-sat coin on a key derived by its owner.
 * Every calendar change spends that coin and creates the next one in out0, so
 * two bookings built on the same coin cannot both be mined.
 *
 *   RN_ITEM  the listing. Without a previous coin it starts an item (the item's
 *            identity is THIS txid — an itemId can be copied by anyone); spending
 *            the coin it is a new version of the listing.
 *   RN_SET   block | unblock | cancel | roll | retire
 *   RN_BOOK  a booking: calendar, token, prepayment and both escrows in one tx
 *   RN_TERMS / RN_ACT / RN_RATE / RN_MSG  do not touch the coin
 *
 * applyTx() replays that chain. It answers only from the transactions, so the
 * same history always gives the same state; what depends on "now" (is an escrow
 * still open?) is in bookingProblems(), asked before anyone pays.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.bc_rental = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '1';
  const DAY_MS = 86400000;
  const CAL_DAYS = 368;                       // 46 bytes: a year ahead and a little more
  const CAL_HEX = CAL_DAYS / 4;
  const CCYS = Object.freeze(['USD', 'USDm', 'SAT']); // pay-core.js units: cents, milli-cents, sat
  const SET_OPS = Object.freeze(['block', 'unblock', 'cancel', 'roll', 'retire']);
  const CATEGORIES = Object.freeze(['tools', 'farm', 'construction', 'sport', 'transport', 'electronics', 'event', 'other']);
  const DEFAULTS = Object.freeze({ slotMin: 1440, depositParts: 4, upfrontBps: 2000, noShowHours: 24, disputeDays: 3, minSlots: 1, maxSlots: 30 });
  const LIMITS = Object.freeze({
    titleChars: 120, descChars: 600, termsChars: 8000, commentChars: 280, refChars: 400,
    depositParts: 4, upfrontBps: 5000, arbiters: 3,
    minEscrowSats: 1000,                      // closing an escrow costs ~300 sat
    untilToleranceSec: 3 * 3600,              // time-zone tables differ between machines; a deadline may differ by a DST step
  });

  // ── bytes ────────────────────────────────────────────────────────────────
  const toHex = (b) => { let h = ''; for (const x of b) h += x.toString(16).padStart(2, '0'); return h; };
  const fromHex = (h) => { const b = new Uint8Array(h.length / 2); for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16); return b; };
  const hexOf = (s) => toHex(new TextEncoder().encode(String(s == null ? '' : s)));
  const textOf = (h) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fromHex(h));
  function rnd(n) { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return toHex(b); }
  const newItemId = () => 'rn_' + rnd(8);
  const newBookingId = () => 'rb_' + rnd(8);

  const K = (() => { // SHA-256 round constants: fractional parts of cube roots of the first 64 primes
    const k = []; for (let n = 2; k.length < 64; n++) { let p = true; for (let d = 2; d * d <= n; d++) if (n % d === 0) { p = false; break; } if (p) k.push((Math.cbrt(n) % 1) * 4294967296 >>> 0); }
    return k;
  })();
  function sha256(bytes) {
    const l = bytes.length, m = new Uint8Array(((l + 72) >> 6) << 6);
    m.set(bytes); m[l] = 0x80;
    const dv = new DataView(m.buffer);
    dv.setUint32(m.length - 8, Math.floor(l / 536870912)); dv.setUint32(m.length - 4, (l << 3) >>> 0);
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Uint32Array(64);
    const r = (x, n) => (x >>> n) | (x << (32 - n));
    for (let o = 0; o < m.length; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
      for (let i = 16; i < 64; i++) { const a = w[i - 15], b = w[i - 2]; w[i] = (w[i - 16] + (r(a, 7) ^ r(a, 18) ^ (a >>> 3)) + w[i - 7] + (r(b, 17) ^ r(b, 19) ^ (b >>> 10))) | 0; }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      [a, b, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i] + v) >>> 0; });
    }
    const out = new Uint8Array(32), ov = new DataView(out.buffer); H.forEach((v, i) => ov.setUint32(i * 4, v)); return out;
  }
  const sha256Hex = (s) => toHex(sha256(typeof s === 'string' ? new TextEncoder().encode(s) : s));

  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  /** P2PKH address → 40-hex pkh, checksum verified; null when it is not one (a typo must never become a payee). */
  function pkhOfAddr(addr) {
    if (typeof addr !== 'string' || !/^1[1-9A-HJ-NP-Za-km-z]{25,33}$/.test(addr)) return null;
    let n = 0n; for (const c of addr) n = n * 58n + BigInt(B58.indexOf(c));
    const h = n.toString(16); if (h.length > 50) return null;
    const b = fromHex(h.padStart(50, '0'));
    if (b[0] !== 0 || toHex(sha256(sha256(b.slice(0, 21))).slice(0, 4)) !== toHex(b.slice(21))) return null;
    // the leading '1's must stand for exactly the leading zero bytes, or two strings name one address
    let ones = 0; while (addr[ones] === '1') ones++;
    let zeros = 0; while (zeros < 25 && b[zeros] === 0) zeros++;
    return ones === zeros ? toHex(b.slice(1, 21)) : null;
  }

  // ── scripts ──────────────────────────────────────────────────────────────
  const pushHex = (h) => { const n = h.length / 2; const le = (v, c) => toHex(Array.from({ length: c }, (_, i) => (v >>> (8 * i)) & 255));
    return (n < 76 ? le(n, 1) : n < 256 ? '4c' + le(n, 1) : n < 65536 ? '4d' + le(n, 2) : '4e' + le(n, 4)) + h; };
  const p2pkhHex = (pkh) => { if (!/^[0-9a-f]{40}$/.test(pkh || '')) throw new Error('pkh: 40 hex'); return '76a914' + pkh + '88ac'; };
  const recordScriptHex = (rec) => '006a' + pushHex(hexOf(rec));
  function recordOfScript(scriptHex) {
    const h = String(scriptHex || '').toLowerCase();
    let p = h.startsWith('006a') ? 4 : h.startsWith('6a') ? 2 : -1; if (p < 0) return null;
    const le = (at, c) => { let v = 0; for (let i = c - 1; i >= 0; i--) v = v * 256 + parseInt(h.substr(at + i * 2, 2), 16); return v; };
    const op = parseInt(h.substr(p, 2), 16); p += 2;
    let n; if (op > 0 && op < 76) n = op; else if (op === 76) { n = le(p, 1); p += 2; } else if (op === 77) { n = le(p, 2); p += 4; } else if (op === 78) { n = le(p, 4); p += 8; } else return null;
    if (h.length !== p + n * 2) return null;
    try { return textOf(h.substr(p, n * 2)); } catch { return null; }
  }
  /** The booking token: a plain 1Sat ordinal on the renter's address. */
  function tokenLockHex(itemTxid, b) {
    const json = JSON.stringify({ p: 'bcrent', v: 1, item: itemTxid, booking: b.bookingId, from: b.fromDay, days: b.days });
    return '0063' + pushHex(hexOf('ord')) + '51' + pushHex(hexOf('application/json')) + '00' + pushHex(hexOf(json)) + '68' + p2pkhHex(pkhOfAddr(b.renterAddr));
  }

  // ── calendar: bit i = day baseDay+i, 1 = taken ───────────────────────────
  // Byte i>>3, bit i&7 — i.e. the 46 bytes read as a little-endian number (what
  // a script does) have bit i at 2^i, so a covenant can take the same bytes.
  const EMPTY_CAL = '0'.repeat(CAL_HEX);
  const isCal = (h) => typeof h === 'string' && h.length === CAL_HEX && /^[0-9a-f]+$/.test(h);
  function inRange(baseDay, fromDay, days) {
    const a = fromDay - baseDay;
    return Number.isSafeInteger(a) && Number.isSafeInteger(days) && days >= 1 && a >= 0 && a + days <= CAL_DAYS;
  }
  function calGet(cal, baseDay, day) { const i = day - baseDay; if (!(i >= 0 && i < CAL_DAYS)) return null; return (parseInt(cal.substr((i >> 3) * 2, 2), 16) >> (i & 7)) & 1; }
  function calSet(cal, baseDay, fromDay, days, on) {
    if (!inRange(baseDay, fromDay, days)) throw new Error('days outside the calendar');
    const b = fromHex(cal);
    for (let i = fromDay - baseDay; i < fromDay - baseDay + days; i++) { if (on) b[i >> 3] |= 1 << (i & 7); else b[i >> 3] &= ~(1 << (i & 7)); }
    return toHex(b);
  }
  function calFree(cal, baseDay, fromDay, days) {
    if (!inRange(baseDay, fromDay, days)) return false;
    for (let d = fromDay; d < fromDay + days; d++) if (calGet(cal, baseDay, d)) return false;
    return true;
  }
  function calRoll(cal, baseDay, newBase) {
    let out = EMPTY_CAL;
    for (let d = newBase; d < baseDay + CAL_DAYS; d++) if (calGet(cal, baseDay, d)) out = calSet(out, newBase, d, 1, true);
    return out;
  }

  // ── days in the item's own time zone ─────────────────────────────────────
  const _fmt = new Map();
  function fmtOf(tz) {
    if (!_fmt.has(tz)) _fmt.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: 'numeric', day: 'numeric' }));
    return _fmt.get(tz);
  }
  const isTz = (tz) => { if (typeof tz !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-/]{1,40}$/.test(tz)) return false; try { fmtOf(tz); return true; } catch { return false; } };
  /** Day number (days since 1970-01-01 on the wall calendar of tz). */
  function dayOf(ms, tz) { const p = {}; for (const x of fmtOf(tz).formatToParts(new Date(ms))) p[x.type] = Number(x.value); return Date.UTC(p.year, p.month - 1, p.day) / DAY_MS; }
  /** The first instant of that day in tz. A day may last 23 or 25 hours, and midnight itself may not exist. */
  function dayStartMs(day, tz) {
    let lo = day * DAY_MS - 16 * 3600000, hi = day * DAY_MS + 16 * 3600000;
    while (hi - lo > 1000) { const mid = Math.floor((lo + hi) / 2000) * 1000; if (mid <= lo) break; if (dayOf(mid, tz) >= day) hi = mid; else lo = mid; }
    return hi;
  }
  const dateOfDay = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);
  const dayOfDate = (iso) => { const t = /^\d{4}-\d\d-\d\d$/.test(iso || '') ? Date.parse(iso + 'T00:00:00Z') : NaN; return Number.isNaN(t) || dateOfDay(t / DAY_MS) !== iso ? null : t / DAY_MS; };
  /** Unix seconds after which the renter can take the rent / the deposit back. */
  function deadlines(item, fromDay, days) {
    return { rentUntil: dayStartMs(fromDay, item.tz) / 1000 + item.noShowHours * 3600,
      depositUntil: dayStartMs(fromDay + days, item.tz) / 1000 + item.disputeDays * 86400 };
  }

  // ── records: one table drives both build and parse ───────────────────────
  // A codec is [check(value) → true/false, encode, decode]. parse() re-encodes
  // and compares, so one meaning has exactly one spelling.
  const int = (min, max) => [(v) => Number.isSafeInteger(v) && v >= min && v <= max, String, (s) => (/^(0|[1-9]\d{0,15})$/.test(s) ? Number(s) : NaN)];
  const match = (re) => [(v) => typeof v === 'string' && re.test(v), String, String];
  const text = (max, min = 0) => [(v) => typeof v === 'string' && v.length >= min && v.length <= max, hexOf, (s) => { if (!/^([0-9a-f]{2})*$/.test(s)) throw 0; return textOf(s); }];
  const oneOf = (list) => [(v) => list.includes(v), String, String];
  const addr = [(v) => !!pkhOfAddr(v), String, String];
  const addrs = (max) => [(v) => Array.isArray(v) && v.length >= 1 && v.length <= max && new Set(v).size === v.length && v.every(pkhOfAddr), (v) => v.join(','), (s) => s.split(',')];
  const h64 = match(/^[0-9a-f]{64}$/), h64opt = match(/^([0-9a-f]{64})?$/), pub = match(/^0[23][0-9a-f]{64}$/), sig = match(/^30[0-9a-f]{14,142}$/);
  const id = match(/^[A-Za-z0-9_-]{3,64}$/);
  const SATS = int(0, 21e14), DAY = int(0, 200000), TS = int(0, 9e15), SEQ = int(0, 1e9), UNTIL = int(500000000, 4294967294);
  const cal = [isCal, String, String];
  const tail = { seq: SEQ, baseDay: DAY, bitmap: cal };

  const SCHEMA = {
    RN_ITEM: { itemId: id, ownerAddr: addr, ownerEciesPub: pub, title: text(LIMITS.titleChars, 1), desc: text(LIMITS.descChars), category: oneOf(CATEGORIES),
      geo: match(/^[0-9b-hjkmnp-z]{4,5}$/), tz: [isTz, String, String], slotMin: int(1440, 1440), ccy: oneOf(CCYS), priceMinor: int(1, 1e12), depositMinor: int(0, 1e12),
      depositParts: int(1, LIMITS.depositParts), upfrontBps: int(0, LIMITS.upfrontBps), noShowHours: int(1, 168), disputeDays: int(1, 60), minSlots: int(1, CAL_DAYS), maxSlots: int(1, CAL_DAYS),
      arbiters: addrs(LIMITS.arbiters), photosRoot: h64opt, photosRef: text(LIMITS.refChars), termsSha256: h64, ...tail, ts: TS },
    RN_TERMS: { itemId: id, termsSha256: h64, terms: text(LIMITS.termsChars, 1), ts: TS },
    RN_SET: { itemId: id, op: oneOf(SET_OPS), bookingId: match(/^([A-Za-z0-9_-]{3,64})?$/), reason: text(LIMITS.commentChars), ...tail, ts: TS },
    RN_BOOK: { itemId: id, bookingId: id, renterAddr: addr, fromDay: DAY, days: int(1, CAL_DAYS), rentSats: SATS, upfrontSats: SATS, depositSats: SATS, depositParts: int(0, LIMITS.depositParts),
      arbiterAddr: addr, rentUntil: UNTIL, depositUntil: UNTIL, agreementSha256: h64, ...tail, ts: TS },
    RN_ACT: { bookingTxid: h64, phase: oneOf(['out', 'in']), photosRoot: h64opt, noteSha256: h64opt, signedAt: TS, ownerPub: pub, ownerSig: sig, renterPub: pub, renterSig: sig },
    // sealed to one public key: a booking request, the pickup address, a note (the on-chain path when the other side is offline)
    RN_MSG: { itemTxid: h64, toPub: pub, fromPub: pub, sealed: match(/^([0-9a-f]{2}){40,40000}$/), ts: TS },
    RN_RATE: { itemTxid: h64, bookingTxid: h64, raterAddr: addr, stars: int(1, 5), comment: text(LIMITS.commentChars), ts: TS },
  };
  // What one field cannot know about another.
  const CROSS = {
    RN_ITEM: (v) => [v.minSlots <= v.maxSlots || 'minSlots', !v.arbiters.includes(v.ownerAddr) || 'arbiters'],
    RN_TERMS: (v) => [sha256Hex(v.terms) === v.termsSha256 || 'termsSha256'],
    RN_SET: (v) => [(v.op === 'cancel') === !!v.bookingId || 'bookingId'],
    RN_BOOK: (v) => [inRange(v.baseDay, v.fromDay, v.days) || 'fromDay', v.upfrontSats <= v.rentSats || 'upfrontSats', (v.depositSats > 0) === (v.depositParts > 0) || 'depositParts',
      v.arbiterAddr !== v.renterAddr || 'arbiterAddr'],
  };
  /** Names of the fields that are wrong ([] = fine). */
  function validate(type, v) {
    const s = SCHEMA[type]; if (!s) return ['type'];
    const bad = Object.keys(s).filter((k) => { try { return !s[k][0](v[k]); } catch { return true; } });
    return bad.length || !CROSS[type] ? bad : CROSS[type](v).filter((x) => x !== true);
  }
  function build(type, v) {
    const val = { ts: Date.now(), ...v }, bad = validate(type, val);
    if (bad.length) throw new Error('invalid ' + type + ': ' + bad.join(', '));
    return [type, VERSION, ...Object.keys(SCHEMA[type]).map((k) => SCHEMA[type][k][1](val[k]))].join('|');
  }
  /** Record string → { type, …fields } or null. Strict: anything not spelled the way build() spells it is null. */
  function parse(rec) {
    const p = String(rec == null ? '' : rec).split('|'), s = Object.prototype.hasOwnProperty.call(SCHEMA, p[0]) ? SCHEMA[p[0]] : null;
    if (!s || p[1] !== VERSION) return null;
    const keys = Object.keys(s); if (p.length !== keys.length + 2) return null;
    const v = {};
    try { keys.forEach((k, i) => { v[k] = s[k][2](p[i + 2]); }); if (build(p[0], v) !== rec) return null; } catch { return null; }
    return { type: p[0], ...v };
  }
  /** What both sides sign for a handover or a return (ECDSA over sha256 of this string). */
  const actPayload = (a) => ['RN_ACT', VERSION, a.bookingTxid, a.phase, a.photosRoot || '', a.noteSha256 || '', a.signedAt].join('|');
  /** Hash of the private agreement. The salt keeps a name or a phone number from being guessed out of the hash. */
  function agreementHash(textBody, salt) {
    if (!/^[0-9a-f]{32,}$/.test(salt || '')) throw new Error('agreement salt: at least 16 random bytes, hex');
    return sha256Hex('RN_AGREEMENT|' + salt + '|' + textBody);
  }
  const newSalt = () => rnd(16);

  // ── anchors (hashtags; callers derive the addresses) ─────────────────────
  const anchors = { items: '#RENTAL', rates: '#RENTAL_RATES', inbox: (itemTxid) => '#rnin_' + String(itemTxid).slice(0, 16), item: (itemId) => '#rn_' + String(itemId).replace(/^rn_/, '').slice(0, 16) };
  const itemStateScope = (itemId) => ':rn:' + itemId;
  const SEAL_SCOPE = ':rn:seal';              // the key others seal messages to: never the wallet key itself
  const geoPrefixes = (geo) => [geo.slice(0, 4), geo.slice(0, 2)];

  // ── money ────────────────────────────────────────────────────────────────
  const upfrontOf = (rentSats, bps) => Math.floor(rentSats * bps / 10000);
  /** Equal parts, the remainder in the first one. */
  function splitDeposit(sats, parts) {
    if (!sats) return [];
    const each = Math.floor(sats / parts), out = Array(parts).fill(each); out[0] += sats - each * parts; return out;
  }
  /** Fill in a booking from the item and the agreed sats. Throws with a reason a person can read. */
  function draftBooking(state, { renterAddr, arbiterAddr, fromDay, days, rentSats, depositSats, agreementSha256, bookingId, ts }) {
    const it = state.item;
    if (state.status !== 'active') throw new Error('this item is not taking bookings (' + state.status + ')');
    if (days < it.minSlots || days > it.maxSlots) throw new Error('this item is rented for ' + it.minSlots + '–' + it.maxSlots + ' days');
    if (!calFree(state.bitmap, state.baseDay, fromDay, days)) throw new Error('some of these days are taken or too far ahead');
    const b = { itemId: it.itemId, bookingId: bookingId || newBookingId(), renterAddr, fromDay, days, rentSats, upfrontSats: upfrontOf(rentSats, it.upfrontBps), depositSats,
      depositParts: depositSats > 0 ? it.depositParts : 0, arbiterAddr, ...deadlines(it, fromDay, days), agreementSha256,
      seq: state.seq + 1, baseDay: state.baseDay, bitmap: calSet(state.bitmap, state.baseDay, fromDay, days, true), ts: ts || Date.now() };
    const why = bookingIssue(state, b); if (why) throw new Error(why);
    return b;
  }
  /** The outputs a booking must have, in order, before anchors and change. The builder and the checker both use this list. */
  // The compiled arbiter_escrow template (scrypt-lib.js F2) with its four slots left open. unit-tests/rental-core.test.mjs
  // compares it with what scrypt-lib builds, so a change of the template there cannot pass unnoticed.
  const ESCROW = '76009c63750079aa517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e01007e8121b80a8fe887dafb2fac831497e5d6e5ed92943477ba0d5b0450ad1f74bad0de800093210ac407f0e4bd44bfc207355a778b046225a7068fc59ee7eda43ad905aadbffc8009521414136d08c5ed2bf3ba048afe6dcaebafeffffffffffffffffffffffffffffff00977620a0201b68462fe9df1d50a457736e575dffffffffffffffffffffffffffffff7fa06321414136d08c5ed2bf3ba048afe6dcaebafeffffffffffffffffffffffffffffff007c9468825179012180517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e01215279947f77527a75517951807c7e527c7e2202201008ce7480da41702918d1ec8e6849ba32b4d65b1e40dc669c31a1e6306b266c7c7e517a01249351807c7e01307c7e01417e2102ba79df5f8ae7604a9830f03c7933028186aede0675a16f025dc4f8be8eec0382ad537a76aa5279547f7701207f758801247f75517901447f7701247f75885179a9007914<b>87517a14<a>879b69527a527aac690079820134947f77587f7501007e811976a914<s>88ac827602fd009f635280517f75675380527f7501fd7c7e687c7e517a58807c7e527900a063537a8201149d0376a9147c7e0288ac7e827602fd009f635280517f75675380527f7501fd7c7e687c7e537a58807c7e67527a75527a750068517a517a7eaa5179820134947f775c7f7701207f758875516776519c63750079aa517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e01007e8121b80a8fe887dafb2fac831497e5d6e5ed92943477ba0d5b0450ad1f74bad0de800093210ac407f0e4bd44bfc207355a778b046225a7068fc59ee7eda43ad905aadbffc8009521414136d08c5ed2bf3ba048afe6dcaebafeffffffffffffffffffffffffffffff00977620a0201b68462fe9df1d50a457736e575dffffffffffffffffffffffffffffff7fa06321414136d08c5ed2bf3ba048afe6dcaebafeffffffffffffffffffffffffffffff007c9468825179012180517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e01215279947f77527a75517951807c7e527c7e2202201008ce7480da41702918d1ec8e6849ba32b4d65b1e40dc669c31a1e6306b266c7c7e517a01249351807c7e01307c7e01417e2102ba79df5f8ae7604a9830f03c7933028186aede0675a16f025dc4f8be8eec0382ad537a76aa5279547f7701207f758801247f75517901447f7701247f75885179a9007914<s>87517a14<a>879b69527a527aac690079820134947f77587f7501007e811976a914<b>88ac827602fd009f635280517f75675380527f7501fd7c7e687c7e517a58807c7e527900a063537a8201149d0376a9147c7e0288ac7e827602fd009f635280517f75675380527f7501fd7c7e687c7e537a58807c7e67527a75527a750068517a517a7eaa5179820134947f775c7f7701207f7588755167529d0079aa517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e01007e8121b80a8fe887dafb2fac831497e5d6e5ed92943477ba0d5b0450ad1f74bad0de800093210ac407f0e4bd44bfc207355a778b046225a7068fc59ee7eda43ad905aadbffc8009521414136d08c5ed2bf3ba048afe6dcaebafeffffffffffffffffffffffffffffff00977620a0201b68462fe9df1d50a457736e575dffffffffffffffffffffffffffffff7fa06321414136d08c5ed2bf3ba048afe6dcaebafeffffffffffffffffffffffffffffff007c9468825179012180517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e01215279947f77527a75517951807c7e527c7e2202201008ce7480da41702918d1ec8e6849ba32b4d65b1e40dc669c31a1e6306b266c7c7e517a01249351807c7e01307c7e01417e2102ba79df5f8ae7604a9830f03c7933028186aede0675a16f025dc4f8be8eec0382ad0079820134947f77587f77547f7501007e8105ffffffff009e690079820134947f77012c7f77547f7501007e8104<t>a269517a76aa5279547f7701207f758801247f75517901447f7701247f75880079820134947f77587f7501007e811976a914<b>88ac827602fd009f635280517f75675380527f7501fd7c7e687c7e517a58807c7e527900a063537a8201149d0376a9147c7e0288ac7e827602fd009f635280517f75675380527f7501fd7c7e687c7e537a58807c7e67527a75527a750068517a517a7eaa5179820134947f775c7f7701207f758875516868';
  function escrowHex({ buyer, seller, arbiter, timeout }) {
    for (const x of [buyer, seller, arbiter]) if (!/^[0-9a-f]{40}$/.test(x)) throw new Error('an escrow party is not a key hash');
    if (!Number.isSafeInteger(timeout) || timeout < 0x10000000 || timeout > 0x7fffffff) throw new Error('escrow deadline out of range');
    const le = timeout.toString(16).padStart(8, '0').match(/../g).reverse().join('');
    return ESCROW.replace(/<b>/g, buyer).replace(/<s>/g, seller).replace(/<a>/g, arbiter).replace('<t>', le);
  }
  function bookingOutputs(state, b, escrowFn = escrowHex) {
    const it = state.item, renter = pkhOfAddr(b.renterAddr), owner = pkhOfAddr(it.ownerAddr), arbiter = pkhOfAddr(b.arbiterAddr);
    const lock = (until) => String(escrowFn({ buyer: renter, seller: owner, arbiter, timeout: until })).toLowerCase();
    const out = [{ role: 'coin', sats: 1, scriptHex: p2pkhHex(state.statePkh) }, { role: 'token', sats: 1, scriptHex: tokenLockHex(state.itemTxid, b) }];
    if (b.upfrontSats > 0) out.push({ role: 'upfront', sats: b.upfrontSats, scriptHex: p2pkhHex(owner) });
    out.push({ role: 'rent', sats: b.rentSats - b.upfrontSats, scriptHex: lock(b.rentUntil) });
    for (const sats of splitDeposit(b.depositSats, b.depositParts)) out.push({ role: 'deposit', sats, scriptHex: lock(b.depositUntil) });
    out.push({ role: 'record', sats: 0, scriptHex: recordScriptHex(build('RN_BOOK', b)) });
    return out;
  }

  // ── the rules of the coin ────────────────────────────────────────────────
  // tx = { txid, inputs:[{ outpoint:'<txid>_<vout>', pkh }], outputs:[{ sats, scriptHex }] };
  // inputs[].pkh = hash160 of the public key that signed a P2PKH input (null for anything else).
  const outpoint = (txid, vout) => txid + '_' + vout;
  function recordOf(tx) {
    const recs = tx.outputs.map((o) => recordOfScript(o.scriptHex)).filter((r) => r && r.startsWith('RN_'));
    return recs.length === 1 ? parse(recs[0]) : null;
  }
  const coinPkh = (o) => { const m = o && o.sats === 1 && /^76a914([0-9a-f]{40})88ac$/.exec(String(o.scriptHex).toLowerCase()); return m ? m[1] : null; };
  const near = (a, b) => Math.abs(a - b) <= LIMITS.untilToleranceSec;

  /** Why this RN_BOOK does not follow from the item's state ('' = it does). */
  function bookingIssue(state, b) {
    const it = state.item;
    if (b.itemId !== it.itemId) return 'the booking names another item';
    if (state.bookings.some((x) => x.bookingId === b.bookingId)) return 'this booking id is already used';
    if (b.baseDay !== state.baseDay) return 'the booking moves the calendar';
    if (b.days < it.minSlots || b.days > it.maxSlots) return 'the number of days is outside the listing';
    if (!calFree(state.bitmap, state.baseDay, b.fromDay, b.days)) return 'these days are already taken';
    if (b.bitmap !== calSet(state.bitmap, state.baseDay, b.fromDay, b.days, true)) return 'the calendar changes other days than the booked ones';
    if (b.renterAddr === it.ownerAddr) return 'the owner cannot rent their own item';
    if (!it.arbiters.includes(b.arbiterAddr)) return 'the arbiter is not one the listing names';
    if (b.upfrontSats !== upfrontOf(b.rentSats, it.upfrontBps)) return 'the prepayment differs from the listing';
    if (b.depositSats > 0 && b.depositParts !== it.depositParts) return 'the deposit is split differently from the listing';
    if ((b.depositSats > 0) !== (it.depositMinor > 0)) return it.depositMinor > 0 ? 'the listing asks for a deposit' : 'the listing asks for no deposit';
    if (b.rentSats - b.upfrontSats < LIMITS.minEscrowSats || splitDeposit(b.depositSats, b.depositParts).some((s) => s < LIMITS.minEscrowSats)) return 'an escrow is below ' + LIMITS.minEscrowSats + ' sat';
    const d = deadlines(it, b.fromDay, b.days);
    if (!near(d.rentUntil, b.rentUntil) || !near(d.depositUntil, b.depositUntil)) return 'the deadlines differ from the listing';
    return '';
  }

  /** Start an item from its first RN_ITEM transaction → { ok, state } | { ok:false, reason }. */
  function openItem(tx) {
    const no = (reason) => ({ ok: false, reason });
    const r = recordOf(tx); if (!r || r.type !== 'RN_ITEM') return no('not a listing');
    const statePkh = coinPkh(tx.outputs[0]); if (!statePkh) return no('out0 is not the item coin');
    if (r.seq !== 0) return no('a first listing has seq 0');
    if (statePkh === pkhOfAddr(r.ownerAddr)) return no('the item coin sits on the owner’s main address, where a wallet would spend it');
    if (!tx.inputs.some((i) => i.pkh === pkhOfAddr(r.ownerAddr))) return no('the listing is not signed by the owner it names');
    const { type, seq, baseDay, bitmap, ...item } = r;
    return { ok: true, state: { itemTxid: tx.txid, coin: outpoint(tx.txid, 0), statePkh, status: 'active', reason: '', item, listingTxid: tx.txid, seq, baseDay, bitmap, bookings: [], path: [tx.txid] } };
  }

  /**
   * The transaction that spends the item's coin → the next state. It never throws
   * and never ignores: a spend that breaks a rule makes the item `broken`, for good.
   * env.escrowHex may replace the built-in escrow script (tests).
   */
  function applyTx(state, tx, env) {
    if (state.status !== 'active') throw new Error('the item is ' + state.status + ': its coin has no next step');
    if (!tx.inputs.some((i) => i.outpoint === state.coin)) throw new Error('this transaction does not spend the item coin');
    const base = { ...state, path: [...state.path, tx.txid] };
    const broken = (reason) => ({ ...base, status: 'broken', reason, coin: null });
    const r = recordOf(tx);
    if (!r) return broken('the coin was spent without one valid RN_ record');
    if (!['RN_ITEM', 'RN_SET', 'RN_BOOK'].includes(r.type)) return broken(r.type + ' does not move the coin');
    if (tx.inputs[0].outpoint !== state.coin) return broken('the item coin is not the first input');
    if (r.itemId !== state.item.itemId) return broken('the record names another item');
    if (r.seq !== state.seq + 1) return broken('seq must be ' + (state.seq + 1));
    const next = { ...base, coin: outpoint(tx.txid, 0), seq: r.seq, baseDay: r.baseDay, bitmap: r.bitmap };
    const isRetire = r.type === 'RN_SET' && r.op === 'retire';
    if (!isRetire && coinPkh(tx.outputs[0]) !== state.statePkh) return broken('out0 is not the next item coin');
    const same = r.baseDay === state.baseDay;

    if (r.type === 'RN_ITEM') {
      if (r.ownerAddr !== state.item.ownerAddr) return broken('a new version cannot change the owner');
      if (r.tz !== state.item.tz || r.slotMin !== state.item.slotMin) return broken('a new version cannot change what a calendar day means');
      if (!same || r.bitmap !== state.bitmap) return broken('a new version cannot change the calendar');
      const { type, seq, baseDay, bitmap, ...item } = r;
      return { ...next, item, listingTxid: tx.txid };
    }
    if (r.type === 'RN_BOOK') {
      const why = bookingIssue(state, r); if (why) return broken(why);
      if (!tx.inputs.slice(1).some((i) => i.pkh === pkhOfAddr(r.renterAddr))) return broken('the booking is not signed by the renter it names');
      const { type, ...b } = r;
      let want; try { want = bookingOutputs(state, b, env?.escrowHex); } catch (e) { throw new Error('cannot rebuild the escrow: ' + (e.message || e)); }
      for (let i = 0; i < want.length; i++) {
        const o = tx.outputs[i];
        if (!o || o.sats !== want[i].sats || String(o.scriptHex).toLowerCase() !== want[i].scriptHex) return broken('output ' + i + ' (' + want[i].role + ') differs from the booking');
      }
      const at = (role) => want.flatMap((w, i) => (w.role === role ? [outpoint(tx.txid, i)] : []));
      return { ...next, bookings: [...state.bookings, { ...b, txid: tx.txid, listingTxid: state.listingTxid, token: at('token')[0], rentEscrow: at('rent')[0], depositEscrows: at('deposit'), cancelled: false }] };
    }
    // RN_SET
    const live = state.bookings.filter((x) => !x.cancelled);
    if (r.op === 'roll') {
      if (r.baseDay <= state.baseDay) return broken('the calendar only rolls forward');
      return r.bitmap === calRoll(state.bitmap, state.baseDay, r.baseDay) ? next : broken('rolling changed the taken days');
    }
    if (!same) return broken(r.op + ' moves the calendar');
    if (r.op === 'retire') return r.bitmap === state.bitmap ? { ...next, status: 'retired', reason: r.reason, coin: null } : broken('retiring changed the calendar');
    if (r.op === 'cancel') {
      const b = live.find((x) => x.bookingId === r.bookingId); if (!b) return broken('no live booking ' + r.bookingId);
      return r.bitmap === clearBooking(state, b) ? { ...next, bookings: state.bookings.map((x) => (x === b ? { ...x, cancelled: true, cancelTxid: tx.txid } : x)) } : broken('cancelling freed other days than the booking’s');
    }
    for (let d = state.baseDay; d < state.baseDay + CAL_DAYS; d++) {
      const was = calGet(state.bitmap, state.baseDay, d), now = calGet(r.bitmap, state.baseDay, d);
      if (was === now) continue;
      if (r.op === 'block' && !now) return broken('block freed a day');
      if (r.op === 'unblock' && now) return broken('unblock took a day');
      if (r.op === 'unblock' && live.some((x) => d >= x.fromDay && d < x.fromDay + x.days)) return broken('unblock freed a booked day');
    }
    return next;
  }
  /** Walk the coin through any pile of transactions (order and strangers do not matter) as far as it goes. */
  function follow(state, txs, env) {
    const spender = new Map(); for (const t of txs) for (const i of t.inputs) if (!spender.has(i.outpoint)) spender.set(i.outpoint, t);
    let s = state; while (s.status === 'active' && spender.has(s.coin)) s = applyTx(s, spender.get(s.coin), env);
    return s;
  }
  /** The item and booking ids inside a booking token (out1 of a booking), or null. */
  function readToken(scriptHex) {
    const h = String(scriptHex || '').toLowerCase(), head = '0063' + pushHex(hexOf('ord')) + '51' + pushHex(hexOf('application/json')) + '00';
    if (!h.startsWith(head)) return null;
    const m = /^(?:4c)?[0-9a-f]{2}(7b.*7d)6876a914[0-9a-f]{40}88ac$/.exec(h.slice(head.length)); if (!m) return null;
    try { const j = JSON.parse(textOf(m[1])); return j.p === 'bcrent' && /^[0-9a-f]{64}$/.test(j.item) ? { itemTxid: j.item, bookingId: String(j.booking) } : null; } catch { return null; }
  }

  /**
   * What each side should do now. open = { rent: bool|null, deposit: number of open parts|null }; null = unknown, and then nothing is said.
   * → [{ who:'owner'|'renter', kind, dueSec, urgent }]
   */
  function reminders(item, b, open, nowSec) {
    if (b.cancelled || open.rent == null || open.deposit == null) return [];
    const start = dayStartMs(b.fromDay, item.tz) / 1000, end = dayStartMs(b.fromDay + b.days, item.tz) / 1000, out = [], day = 86400;
    if (open.rent && nowSec < start && start - nowSec < day) out.push({ who: 'owner', kind: 'handover_soon', dueSec: start }, { who: 'renter', kind: 'handover_soon', dueSec: start });
    if (open.rent && nowSec >= start && nowSec < b.rentUntil) out.push({ who: 'renter', kind: 'confirm_handover', dueSec: b.rentUntil });
    if (open.rent && nowSec >= b.rentUntil) out.push({ who: 'renter', kind: 'rent_reclaimable', dueSec: b.rentUntil });
    if (!open.rent && open.deposit && nowSec < end && end - nowSec < day) out.push({ who: 'renter', kind: 'return_soon', dueSec: end });
    if (!open.rent && open.deposit && nowSec >= end && nowSec < b.depositUntil) out.push({ who: 'owner', kind: 'settle_deposit', dueSec: b.depositUntil, urgent: b.depositUntil - nowSec < day });
    if (open.deposit && nowSec >= b.depositUntil) out.push({ who: 'renter', kind: 'deposit_reclaimable', dueSec: b.depositUntil });
    return out;
  }

  /** The calendar without a booking's days (days that already rolled off stay gone). */
  function clearBooking(state, b) {
    const from = Math.max(b.fromDay, state.baseDay), days = b.fromDay + b.days - from;
    return days > 0 ? calSet(state.bitmap, state.baseDay, from, days, false) : state.bitmap;
  }
  /** The next RN_SET for this item: op 'block'|'unblock' take {fromDay, days}, 'cancel' {bookingId}, 'roll' {baseDay}. */
  function draftSet(state, op, a = {}) {
    let bitmap = state.bitmap, baseDay = state.baseDay;
    if (state.status !== 'active') throw new Error('this item is ' + state.status);
    if (op === 'block' || op === 'unblock') {
      if (op === 'unblock' && state.bookings.some((x) => !x.cancelled && a.fromDay < x.fromDay + x.days && x.fromDay < a.fromDay + a.days)) throw new Error('these days are booked: cancel the booking instead');
      bitmap = calSet(bitmap, baseDay, a.fromDay, a.days, op === 'block');
    } else if (op === 'cancel') {
      const b = state.bookings.find((x) => x.bookingId === a.bookingId && !x.cancelled); if (!b) throw new Error('no such live booking');
      bitmap = clearBooking(state, b);
    } else if (op === 'roll') { if (!(a.baseDay > baseDay)) throw new Error('the calendar only rolls forward'); bitmap = calRoll(bitmap, baseDay, a.baseDay); baseDay = a.baseDay; }
    return { itemId: state.item.itemId, op, bookingId: op === 'cancel' ? a.bookingId : '', reason: a.reason || '', seq: state.seq + 1, baseDay, bitmap, ts: a.ts || Date.now() };
  }

  /**
   * Asked right before a renter signs: what is wrong NOW. isOpen(outpoint) → true
   * (unspent) | false (closed) | null (could not be read — then nobody signs).
   */
  function bookingProblems(state, { fromDay, nowMs }, isOpen) {
    const out = [];
    if (state.status !== 'active') out.push('item ' + state.status + (state.reason ? ': ' + state.reason : ''));
    if (dayStartMs(fromDay + 1, state.item.tz) <= nowMs) out.push('these days are in the past');
    for (const b of state.bookings) {
      if (!b.cancelled) continue;
      for (const op of [b.rentEscrow, ...b.depositEscrows]) {
        const s = isOpen(op);
        if (s === true) { out.push('the owner cancelled booking ' + b.bookingId + ' and has not returned its money yet'); break; }
        if (s !== false) { out.push('could not check whether booking ' + b.bookingId + ' was settled'); break; }
      }
    }
    return out;
  }

  return {
    VERSION, CAL_DAYS, EMPTY_CAL, CCYS, SET_OPS, CATEGORIES, DEFAULTS, LIMITS, SCHEMA_FIELDS: Object.fromEntries(Object.entries(SCHEMA).map(([k, s]) => [k, Object.keys(s)])),
    sha256Hex, pkhOfAddr, pushHex, p2pkhHex, recordScriptHex, recordOfScript, tokenLockHex, newItemId, newBookingId, newSalt,
    calGet, calSet, calFree, calRoll, isTz, dayOf, dayStartMs, dateOfDay, dayOfDate, deadlines,
    validate, build, parse, actPayload, agreementHash, anchors, itemStateScope, SEAL_SCOPE, geoPrefixes,
    upfrontOf, splitDeposit, draftBooking, bookingOutputs, bookingIssue, draftSet, openItem, applyTx, follow, readToken, reminders, escrowHex, bookingProblems, recordOf,
  };
});
