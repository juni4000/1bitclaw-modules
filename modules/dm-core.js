/**
 * dm-core.js — what the Data Market's records ARE (micropayments-1c-store-plan
 * -2026-11-06, Часть 4). The browser module, the paywall worker and the
 * datamarket indexer all build and read DM_* records through this one file:
 * the browser evals it (window.bc_dm), Node require()s the byte-identical
 * mirror infra/lib/dm-core.cjs (gen-core-mirrors.mjs). Edit here, then run
 * `node gen-core-mirrors.mjs`.
 *
 * Pure: no network, no storage. Text fields travel as hex (like every Book
 * Store record) except chunk bodies, which are base64 — a ciphertext already
 * is base64, and hex-encoding it again (BOOK_CONTENT's way) doubles what a
 * seller pays to store it (§4.4, Q16).
 *
 * Records (version 1):
 *   DM_SHOP      |1|shopId|sellerAddr|pfId|stateAddr|nameHex|descHex|dnsName|workerId|workerUrlHex|ts
 *   DM_LIST      |1|productId|shopId|sellerAddr|stateAddr|kind|ccy|priceMinor|unit|tolBps|payAddr|listed|inStock|cat|titleHex|descHex|schemaHex|sampleRefHex|contentRefHex|contentSha256|merkleRoot|termsSha256|protocols|upgradePolicy|version|prevTxid|ts
 *   DM_CHUNK     |1|productId|version|total|index|sha256|encChunkB64|ts
 *   DM_TERMS     |1|productId|termsSha256|termsHex|ts
 *   DM_DELIST    |1|productId|sellerAddr|reasonHex|prevTxid|ts
 *   DM_WORKER    |1|shopId|sellerAddr|workerId|workerAddr|workerEciesPub|scope|feeBps|stateAddr|expiresAt|ts
 *   DM_KEYWRAP   |1|productId|version|workerEciesPub|wrappedKeyHex|ts
 *   DM_RATE      |1|productId|raterAddr|stars|commentHex|buyTxid|ts
 *   DM_RATE_REPLY|1|productId|sellerAddr|rateTxid|textHex|ts
 *   DM_REPORT    |1|productId|reporterAddr|reasonCode|textHex|ts
 *   DM_PAYOUT    |1|workerId|fromTs|toTs|linesMerkleRoot|count|totalSats|ts
 *   DM_EDITION   |1|productId|sellerAddr|supply|authorAddr|royaltyBps|actFee|platformAddr|platformBps|termsSha256|ts
 *   DM_LIC_ACT   |1|editionTxid|serial|licenseOutpoint|ts
 *   DM_LIC_LEASE |1|licenseOutpoint|lesseePub|untilHeight|ownerPub|sigHex|ts
 * (rights layer: licenses are 1Sat ordinals + OrdLock — see the «rights layer» section below)
 * (DM_BUY lives in pay-core.js with BOOK_BUY: it is a payment record.)
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.bc_dm = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '1';
  const KINDS = Object.freeze(['file', 'dataset', 'feed', 'api']);
  const UNITS = Object.freeze(['item', 'call', 'day']);
  // A kind sells in one natural unit; the listing may not pick another.
  const UNIT_OF_KIND = Object.freeze({ file: 'item', dataset: 'item', feed: 'day', api: 'call' });
  const CCYS = Object.freeze(['USD', 'USDm', 'SAT']);
  const PROTOCOLS = Object.freeze(['native', 'x402', 'brc121', 'brc105']);
  const REPORT_REASONS = Object.freeze(['rights', 'illegal', 'malware', 'misleading', 'spam', 'other']);
  const CATEGORIES = Object.freeze([
    { slug: 'finance', label: '💹 Finance & prices' }, { slug: 'geo', label: '🗺 Maps & places' },
    { slug: 'ai', label: '🤖 AI & ML data' }, { slug: 'research', label: '🔬 Research' },
    { slug: 'web', label: '🕸 Web & APIs' }, { slug: 'media', label: '🎞 Media' },
    { slug: 'docs', label: '📄 Documents' }, { slug: 'other', label: '📦 Other' },
  ]);
  const LIMITS = Object.freeze({
    titleChars: 120, descChars: 600, schemaChars: 1500, termsChars: 4000, commentChars: 280,
    chunkChars: 90000,                 // base64 chars per DM_CHUNK (≈ 90 KB record)
    onChainBytes: 5 * 1024 * 1024,     // Q16: up to 5 MB in chain, more → external with sha256
  });

  // ── helpers ──────────────────────────────────────────────────────────────
  const hexOf = (s) => { const b = new TextEncoder().encode(String(s == null ? '' : s)); let h = ''; for (const x of b) h += x.toString(16).padStart(2, '0'); return h; };
  const textOf = (h) => {
    if (!h || !/^[0-9a-f]*$/i.test(h) || h.length % 2) return '';
    const b = new Uint8Array(h.length / 2);
    for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16);
    try { return new TextDecoder().decode(b); } catch { return ''; }
  };
  const clean = (v) => String(v == null ? '' : v).replace(/\|/g, '');
  const isId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{3,64}$/.test(s);
  const isHex64 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s);
  const isAddr = (s) => typeof s === 'string' && /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(s);
  const int = (v, d = 0) => { const n = Number(v); return Number.isSafeInteger(n) ? n : d; };
  const trunc = (s, n) => String(s == null ? '' : s).slice(0, n);
  function rnd(n) { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); let h = ''; for (const x of b) h += x.toString(16).padStart(2, '0'); return h; }
  const newProductId = () => 'dm_' + rnd(8);
  const newShopId = () => 'dms_' + rnd(6);

  // ── anchors (hashtags; callers turn them into addresses) ──────────────────
  const anchors = {
    shops: '#DM_SHOPS', listed: '#DM_LIST', market: '#MARKET', workers: '#DM_WORKERS', rates: '#DM_RATES', reports: '#DM_REPORTS',
    product: (id) => '#dm_' + String(id).replace(/^dm_/, '').slice(0, 12),
    shop: (id) => '#dmshop_' + String(id).replace(/^dms_/, '').slice(0, 12),
    category: (slug) => '#dmcat_' + String(slug).slice(0, 20),
  };
  /** State-coin key suffix for a product (deriveChildKey(wif, suffix)). */
  const productStateScope = (shopId, productId) => ':dm:' + shopId + ':' + productId;
  const shopStateScope = (shopId) => ':dm:' + shopId + ':shop';
  const workerStateScope = (shopId, workerAddr) => ':dm:' + shopId + ':worker:' + workerAddr;

  // ── DM_SHOP ──────────────────────────────────────────────────────────────
  function buildShop(s) {
    if (!isId(s.shopId) || !isAddr(s.sellerAddr)) throw new Error('shop needs shopId and sellerAddr');
    return ['DM_SHOP', VERSION, s.shopId, s.sellerAddr, s.pfId || '', s.stateAddr || '', hexOf(trunc(s.name, LIMITS.titleChars)),
      hexOf(trunc(s.desc, LIMITS.descChars)), s.dnsName || '', s.workerId || '', hexOf(s.workerUrl || ''), s.ts || Date.now()].map(clean).join('|');
  }
  function parseShop(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_SHOP' || p[1] !== VERSION || p.length < 12 || !isId(p[2])) return null;
    return { shopId: p[2], sellerAddr: p[3], pfId: p[4], stateAddr: p[5], name: textOf(p[6]), desc: textOf(p[7]), dnsName: p[8],
      workerId: p[9], workerUrl: textOf(p[10]), ts: int(p[11]) };
  }

  // ── DM_LIST ──────────────────────────────────────────────────────────────
  /** Problems with a listing a seller is about to publish ([] = fine). */
  function validateListing(l) {
    const e = [];
    if (!isId(l.productId)) e.push('productId');
    if (!isId(l.shopId)) e.push('shopId');
    if (!isAddr(l.sellerAddr)) e.push('sellerAddr');
    if (!KINDS.includes(l.kind)) e.push('kind must be one of ' + KINDS.join('/'));
    if (!CCYS.includes(l.ccy)) e.push('currency must be one of ' + CCYS.join('/'));
    if (!Number.isSafeInteger(Number(l.priceMinor)) || Number(l.priceMinor) <= 0) e.push('price must be a positive whole number of ' + (l.ccy === 'USDm' ? 'milli-cents' : l.ccy === 'USD' ? 'cents' : 'sats'));
    if (l.unit && l.unit !== UNIT_OF_KIND[l.kind]) e.push(`a ${l.kind} is sold per ${UNIT_OF_KIND[l.kind]}`);
    if (!String(l.title || '').trim()) e.push('title');
    if (String(l.title || '').length > LIMITS.titleChars) e.push(`title over ${LIMITS.titleChars} characters`);
    if (String(l.desc || '').length > LIMITS.descChars) e.push(`description over ${LIMITS.descChars} characters`);
    if (String(l.schema || '').length > LIMITS.schemaChars) e.push(`schema over ${LIMITS.schemaChars} characters`);
    if ((l.kind === 'file' || l.kind === 'dataset') && !isHex64(l.contentSha256 || '')) e.push('contentSha256 (files and datasets must commit to their content)');
    if (l.kind === 'dataset' && !isHex64(l.merkleRoot || '')) e.push('merkleRoot (datasets must commit to their rows)');
    if (l.payAddr && !isAddr(l.payAddr)) e.push('payAddr');
    for (const pr of String(l.protocols || 'native').split(',')) if (!PROTOCOLS.includes(pr)) e.push('unknown protocol ' + pr);
    if (l.upgradePolicy && !['free', 'paid'].includes(l.upgradePolicy)) e.push('upgradePolicy free|paid');
    return e;
  }

  function buildListing(l) {
    const errs = validateListing(l);
    if (errs.length) throw new Error('invalid listing: ' + errs.join(', '));
    const tol = l.ccy === 'SAT' ? 0 : (l.tolBps == null ? 300 : int(l.tolBps, 300));
    return ['DM_LIST', VERSION, l.productId, l.shopId, l.sellerAddr, l.stateAddr || '', l.kind, l.ccy, int(l.priceMinor), UNIT_OF_KIND[l.kind], tol,
      l.payAddr || l.sellerAddr, l.listed ? '1' : '0', l.inStock === false ? '0' : '1', l.category || '',
      hexOf(trunc(l.title, LIMITS.titleChars)), hexOf(trunc(l.desc, LIMITS.descChars)), hexOf(trunc(l.schema, LIMITS.schemaChars)),
      hexOf(l.sampleRef || ''), hexOf(l.contentRef || ''), (l.contentSha256 || '').toLowerCase(), (l.merkleRoot || '').toLowerCase(),
      (l.termsSha256 || '').toLowerCase(), l.protocols || 'native', l.upgradePolicy || 'free', int(l.version, 1), l.prevTxid || '', l.ts || Date.now(),
    ].map(clean).join('|');
  }

  function parseListing(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_LIST' || p[1] !== VERSION || p.length < 28) return null;
    const kind = p[6], ccy = p[7];
    if (!KINDS.includes(kind) || !CCYS.includes(ccy) || !isId(p[2])) return null;
    return {
      productId: p[2], shopId: p[3], sellerAddr: p[4], stateAddr: p[5], kind, ccy, priceMinor: int(p[8]), unit: p[9] || UNIT_OF_KIND[kind],
      tolBps: ccy === 'SAT' ? null : int(p[10], 300), payAddr: p[11] || p[4], listed: p[12] === '1', inStock: p[13] !== '0', category: p[14],
      title: textOf(p[15]), desc: textOf(p[16]), schema: textOf(p[17]), sampleRef: textOf(p[18]), contentRef: textOf(p[19]),
      contentSha256: p[20], merkleRoot: p[21], termsSha256: p[22], protocols: (p[23] || 'native').split(',').filter(Boolean),
      upgradePolicy: p[24] || 'free', version: int(p[25], 1), prevTxid: p[26], ts: int(p[27]),
    };
  }

  /** A listing's price terms in pay-core's shape. */
  const priceTerms = (l) => ({ ccy: l.ccy, priceMinor: l.priceMinor, tolBps: l.tolBps, priceSats: l.ccy === 'SAT' ? l.priceMinor : null });

  // ── content: DM_CHUNK ─────────────────────────────────────────────────────
  /** Split an encrypted payload (base64 string) into DM_CHUNK records. */
  function buildChunks({ productId, version = 1, encB64, sha256 }) {
    const s = String(encB64 || '');
    if (!s || !/^[A-Za-z0-9+/=:]+$/.test(s)) throw new Error('chunks carry base64 ciphertext');
    if (!isHex64(sha256 || '')) throw new Error('chunks need the sha256 of the whole ciphertext');
    const total = Math.ceil(s.length / LIMITS.chunkChars);
    const ts = Date.now();
    return Array.from({ length: total }, (_, i) =>
      ['DM_CHUNK', VERSION, productId, version, total, i, sha256.toLowerCase(), s.slice(i * LIMITS.chunkChars, (i + 1) * LIMITS.chunkChars), ts].join('|'));
  }
  function parseChunk(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_CHUNK' || p[1] !== VERSION || p.length < 9) return null;
    return { productId: p[2], version: int(p[3], 1), total: int(p[4]), index: int(p[5], -1), sha256: p[6], data: p[7], ts: int(p[8]) };
  }
  /**
   * Put chunks back together. Returns { ok, encB64, sha256, missing[] } — the
   * caller must still check sha256(encB64) === sha256 before trusting it.
   */
  function assembleChunks(chunks, { productId, version } = {}) {
    const mine = (chunks || []).filter(c => c && (!productId || c.productId === productId) && (!version || c.version === version));
    if (!mine.length) return { ok: false, missing: ['all'] };
    // the most common (sha256,total) wins — a stray chunk of another upload must not mix in
    const key = (c) => c.sha256 + ':' + c.total;
    const counts = {};
    for (const c of mine) counts[key(c)] = (counts[key(c)] || 0) + 1;
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    const [sha256, totalS] = best.split(':');
    const total = Number(totalS);
    const parts = new Array(total).fill(null);
    for (const c of mine) if (key(c) === best && c.index >= 0 && c.index < total) parts[c.index] = c.data;
    const missing = parts.map((x, i) => (x == null ? i : -1)).filter(i => i >= 0);
    return missing.length ? { ok: false, missing, sha256 } : { ok: true, encB64: parts.join(''), sha256 };
  }

  // ── datasets ──────────────────────────────────────────────────────────────
  /** Canonical JSON (sorted keys) — the bytes a row's leaf hashes. Same rule as pay-core.canonicalJSON. */
  function canonicalJSON(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
    return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonicalJSON(v[k])).join(',') + '}';
  }
  /** Rows from CSV text (first line = header). Quotes and embedded commas handled; values stay strings. */
  function parseCsv(text) {
    const rows = []; let row = [], cur = '', q = false;
    const s = String(text || '').replace(/\r\n?/g, '\n');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; continue; }
      if (ch === '"') q = true;
      else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    const [head, ...body] = rows.filter(r => r.length && !(r.length === 1 && r[0] === ''));
    if (!head) return { columns: [], rows: [] };
    return { columns: head, rows: body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))) };
  }
  /** A schema line for the listing: 'col1, col2, …' with up to the schema limit. */
  const schemaOf = (columns) => trunc((columns || []).join(', '), LIMITS.schemaChars);

  // ── shops' workers, keys, reviews, reports, payouts ───────────────────────
  function buildWorker(w) {
    return ['DM_WORKER', VERSION, w.shopId, w.sellerAddr, w.workerId || '', w.workerAddr, w.workerEciesPub, w.scope || 'grant', int(w.feeBps, 0), w.stateAddr || '', int(w.expiresAt, 0), w.ts || Date.now()].map(clean).join('|');
  }
  function parseWorker(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_WORKER' || p[1] !== VERSION || p.length < 12) return null;
    return { shopId: p[2], sellerAddr: p[3], workerId: p[4], workerAddr: p[5], workerEciesPub: p[6], scope: p[7], active: String(p[7]).startsWith('grant'), feeBps: int(p[8]), stateAddr: p[9], expiresAt: int(p[10]), ts: int(p[11]) };
  }
  function buildKeywrap(k) { return ['DM_KEYWRAP', VERSION, k.productId, int(k.version, 1), k.workerEciesPub, hexOf(k.wrappedKey), k.ts || Date.now()].map(clean).join('|'); }
  function parseKeywrap(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_KEYWRAP' || p[1] !== VERSION || p.length < 7) return null;
    return { productId: p[2], version: int(p[3], 1), workerEciesPub: p[4], wrappedKey: textOf(p[5]), ts: int(p[6]) };
  }
  function buildTerms(productId, text) {
    const t = trunc(text, LIMITS.termsChars);
    return { text: t, record: (sha) => ['DM_TERMS', VERSION, productId, sha, hexOf(t), Date.now()].join('|') };
  }
  function parseTerms(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_TERMS' || p[1] !== VERSION || p.length < 6) return null;
    return { productId: p[2], termsSha256: p[3], text: textOf(p[4]), ts: int(p[5]) };
  }
  function buildDelist(d) { return ['DM_DELIST', VERSION, d.productId, d.sellerAddr, hexOf(trunc(d.reason, 200)), d.prevTxid || '', d.ts || Date.now()].map(clean).join('|'); }
  function parseDelist(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_DELIST' || p[1] !== VERSION || p.length < 7) return null;
    return { productId: p[2], sellerAddr: p[3], reason: textOf(p[4]), prevTxid: p[5], ts: int(p[6]) };
  }
  function buildRate(r) {
    const stars = int(r.stars);
    if (stars < 1 || stars > 5) throw new Error('stars 1..5');
    const f = ['DM_RATE', VERSION, r.productId, r.raterAddr, stars, hexOf(trunc(r.comment, LIMITS.commentChars)), r.buyTxid || '', r.ts || Date.now()];
    // a private purchase (DM_BUY v2) is opened by the reviewer for this review: its v1 record (hex) and salt
    if (r.buyReveal && r.buyReveal.record && r.buyReveal.salt) f.push(hexOf(r.buyReveal.record), r.buyReveal.salt);
    return f.map(clean).join('|');
  }
  function parseRate(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_RATE' || p[1] !== VERSION || p.length < 8) return null;
    const stars = int(p[4]);
    if (stars < 1 || stars > 5 || !isHex64(p[6])) return null;
    const out = { productId: p[2], raterAddr: p[3], stars, comment: textOf(p[5]), buyTxid: p[6].toLowerCase(), ts: int(p[7]) };
    if (p[8] && p[9]) out.buyReveal = { record: textOf(p[8]), salt: p[9] };
    return out;
  }
  function buildRateReply(r) { return ['DM_RATE_REPLY', VERSION, r.productId, r.sellerAddr, r.rateTxid, hexOf(trunc(r.text, LIMITS.commentChars)), r.ts || Date.now()].map(clean).join('|'); }
  function parseRateReply(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_RATE_REPLY' || p[1] !== VERSION || p.length < 7) return null;
    return { productId: p[2], sellerAddr: p[3], rateTxid: p[4], text: textOf(p[5]), ts: int(p[6]) };
  }
  function buildReport(r) {
    if (!REPORT_REASONS.includes(r.reasonCode)) throw new Error('reason one of ' + REPORT_REASONS.join('/'));
    return ['DM_REPORT', VERSION, r.productId, r.reporterAddr, r.reasonCode, hexOf(trunc(r.text, LIMITS.commentChars)), r.ts || Date.now()].map(clean).join('|');
  }
  function parseReport(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_REPORT' || p[1] !== VERSION || p.length < 7 || !REPORT_REASONS.includes(p[4])) return null;
    return { productId: p[2], reporterAddr: p[3], reasonCode: p[4], text: textOf(p[5]), ts: int(p[6]) };
  }
  function buildPayout(o) { return ['DM_PAYOUT', VERSION, o.workerId, int(o.fromTs), int(o.toTs), o.linesMerkleRoot || '', int(o.count), int(o.totalSats), o.ts || Date.now()].map(clean).join('|'); }
  function parsePayout(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_PAYOUT' || p[1] !== VERSION || p.length < 9) return null;
    return { workerId: p[2], fromTs: int(p[3]), toTs: int(p[4]), linesMerkleRoot: p[5], count: int(p[6]), totalSats: int(p[7]), ts: int(p[8]) };
  }

  // ── rights layer: license editions as 1Sat ordinals (Слой прав 1BitClaw, R5) ─
  // A license is a plain 1Sat ordinal (envelope + P2PKH), listed through the
  // standard OrdLock, so 1Sat wallets and markets see it. Royalty is enforced by
  // access, not by script: a license that changed hands without paying the
  // author is "inactive" until someone pays (DM_LIC_ACT). These helpers are
  // the ONE definition of the formats and rules — the overlay (tm_bclic), the
  // gateway and the browser all call them.
  const RIGHTS = Object.freeze({
    maxSupply: 1000, maxRoyaltyBps: 3000, maxPlatformBps: 500, defaultRoyaltyBps: 1000, minPriceSats: 1000,
    contentType: 'application/json', mapPrefix: '1PuQa7K62MiKCtssSLKy1kh56WWU7MtUR5',
  });
  // OrdLock (js-1sat-ord 0.1.81 templates/ordLock): prefix + push(ownerPkh) + push(payout output) + suffix.
  const ORDLOCK_PREFIX = '2097dfd76851bf465e8f715593b217714858bbe9570ff3bd5e33840a34e20ff0262102ba79df5f8ae7604a9830f03c7933028186aede0675a16f025dc4f8be8eec0382201008ce7480da41702918d1ec8e6849ba32b4d65b1e40dc669c31a1e6306b266c0000';
  const ORDLOCK_SUFFIX = '615179547a75537a537a537a0079537a75527a527a7575615579008763567901c161517957795779210ac407f0e4bd44bfc207355a778b046225a7068fc59ee7eda43ad905aadbffc800206c266b30e6a1319c66dc401e5bd6b432ba49688eecd118297041da8074ce081059795679615679aa0079610079517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e01007e81517a75615779567956795679567961537956795479577995939521414136d08c5ed2bf3ba048afe6dcaebafeffffffffffffffffffffffffffffff00517951796151795179970079009f63007952799367007968517a75517a75517a7561527a75517a517951795296a0630079527994527a75517a6853798277527982775379012080517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f517f7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e7c7e01205279947f7754537993527993013051797e527e54797e58797e527e53797e52797e57797e0079517a75517a75517a75517a75517a75517a75517a75517a75517a75517a75517a75517a75517a756100795779ac517a75517a75517a75517a75517a75517a75517a75517a75517a7561517a75517a756169587951797e58797eaa577961007982775179517958947f7551790128947f77517a75517a75618777777777777777777767557951876351795779a9876957795779ac777777777777777767006868';

  const isPkh = (s) => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
  const isOutpoint = (s) => typeof s === 'string' && /^[0-9a-f]{64}_\d{1,6}$/.test(s);
  const outpoint = (txid, vout) => String(txid).toLowerCase() + '_' + Number(vout);
  const splitOutpoint = (op) => { const [txid, v] = String(op).split('_'); return { txid, vout: Number(v) }; };
  const leHex = (n, bytes) => { let h = ''; let v = BigInt(n); for (let i = 0; i < bytes; i++) { h += Number(v & 0xffn).toString(16).padStart(2, '0'); v >>= 8n; } return h; };
  const readLE = (hex) => { let v = 0n; for (let i = hex.length - 2; i >= 0; i -= 2) v = (v << 8n) | BigInt(parseInt(hex.substr(i, 2), 16)); return v; };
  const varIntHex = (n) => n < 0xfd ? leHex(n, 1) : n <= 0xffff ? 'fd' + leHex(n, 2) : n <= 0xffffffff ? 'fe' + leHex(n, 4) : 'ff' + leHex(n, 8);
  /** Minimal data push (what @bsv/sdk Script.fromASM / writeBin emit). */
  function pushHex(dataHex) {
    const h = String(dataHex || '').toLowerCase();
    const n = h.length / 2;
    if (n === 0) return '00';
    if (n < 0x4c) return leHex(n, 1) + h;
    if (n <= 0xff) return '4c' + leHex(n, 1) + h;
    if (n <= 0xffff) return '4d' + leHex(n, 2) + h;
    return '4e' + leHex(n, 4) + h;
  }
  /** One chunk at hex offset pos → { op, dataHex|null, next } (null past the end / malformed). */
  function readChunk(hex, pos) {
    if (pos + 2 > hex.length) return null;
    const op = parseInt(hex.substr(pos, 2), 16);
    let len = -1, at = pos + 2;
    if (op > 0 && op < 0x4c) len = op;
    else if (op === 0x4c) { len = parseInt(hex.substr(at, 2), 16); at += 2; }
    else if (op === 0x4d) { len = Number(readLE(hex.substr(at, 4))); at += 4; }
    else if (op === 0x4e) { len = Number(readLE(hex.substr(at, 8))); at += 8; }
    if (len < 0) return { op, dataHex: op === 0 ? '' : null, next: pos + 2 };
    if (at + len * 2 > hex.length) return null;
    return { op, dataHex: hex.substr(at, len * 2), next: at + len * 2 };
  }
  const p2pkhHex = (pkh) => { if (!isPkh(pkh)) throw new Error('pkh: 40 hex'); return '76a914' + pkh + '88ac'; };
  /** Serialized output (sats LE64 + varint len + script) — OrdLock's payout and purchase pushes. */
  const outputHex = (sats, scriptHex) => leHex(sats, 8) + varIntHex(scriptHex.length / 2) + scriptHex;
  function inscriptionHex(contentType, dataHex) {
    if (!dataHex) throw new Error('inscription needs content');
    return '0063' + pushHex(hexOf('ord')) + '51' + pushHex(hexOf(contentType)) + '00' + pushHex(dataHex) + '68';
  }
  /** OP_RETURN MAP SET k v … appended after the lock (js-1sat-ord's metadata). */
  function mapHex(map) {
    if (!map || !map.app || !map.type) return '';
    let h = '6a' + pushHex(hexOf(RIGHTS.mapPrefix)) + pushHex(hexOf('SET'));
    for (const [k, v] of Object.entries(map)) if (k !== 'cmd' && v != null) h += pushHex(hexOf(k)) + pushHex(hexOf(typeof v === 'string' ? v : JSON.stringify(v)));
    return h;
  }
  /** A license output's locking script: envelope + P2PKH(owner) [+ MAP]. */
  const licenseLockHex = ({ pkh, contentType, dataHex, map }) => inscriptionHex(contentType, dataHex) + p2pkhHex(pkh) + mapHex(map);
  /** OrdLock listing: whoever holds ownerPkh's key cancels; anyone buys by paying payout exactly. */
  function ordLockHex({ ownerPkh, payPkh, priceSats }) {
    if (!isPkh(ownerPkh) || !isPkh(payPkh)) throw new Error('ordLock needs ownerPkh and payPkh');
    const price = int(priceSats);
    if (price < 1) throw new Error('listing price must be ≥ 1 sat');
    return ORDLOCK_PREFIX + pushHex(ownerPkh) + pushHex(outputHex(price, p2pkhHex(payPkh))) + ORDLOCK_SUFFIX;
  }

  /**
   * What a locking script is, for the rights layer:
   * { kind: 'p2pkh'|'ordlock'|'other', pkh?, ownerPkh?, priceSats?, payScriptHex?, payPkh?, inscription?: {contentType, dataHex}, map? }
   */
  function parseLock(scriptHex) {
    const hex = String(scriptHex || '').toLowerCase();
    const out = { kind: 'other' };
    let pos = 0;
    if (hex.startsWith('0063')) {               // ord envelope
      let c = readChunk(hex, 4);
      if (c && c.dataHex === hexOf('ord')) {
        let p = c.next, contentType = '', dataHex = null;
        while (p < hex.length) {
          const t = readChunk(hex, p);
          if (!t) break;
          if (t.op === 0x68) { p = t.next; break; }
          if (t.op === 0x00) { const d = readChunk(hex, t.next); if (!d) break; dataHex = d.dataHex || ''; p = d.next; continue; }
          const v = readChunk(hex, t.next);
          if (!v) break;
          if (t.op === 0x51 || t.dataHex === '01') contentType = textOf(v.dataHex || '');
          p = v.next;
        }
        if (dataHex != null) { out.inscription = { contentType, dataHex }; pos = p; }
      }
    }
    const rest = hex.slice(pos);
    if (/^76a914[0-9a-f]{40}88ac/.test(rest)) {
      out.kind = 'p2pkh'; out.pkh = rest.substr(6, 40);
      const tail = rest.slice(50);
      if (tail.startsWith('6a')) out.map = parseMap(tail);
      else if (tail) out.kind = 'other';
      return out;
    }
    if (rest.startsWith(ORDLOCK_PREFIX)) {
      const a = readChunk(rest, ORDLOCK_PREFIX.length);
      const b = a && readChunk(rest, a.next);
      if (a && b && isPkh(a.dataHex) && rest.slice(b.next) === ORDLOCK_SUFFIX && b.dataHex.length >= 18) {
        const sats = Number(readLE(b.dataHex.substr(0, 16)));
        const lenByte = parseInt(b.dataHex.substr(16, 2), 16);
        const script = b.dataHex.substr(18, lenByte * 2);
        out.kind = 'ordlock'; out.ownerPkh = a.dataHex; out.priceSats = sats; out.payScriptHex = script;
        if (/^76a914[0-9a-f]{40}88ac$/.test(script)) out.payPkh = script.substr(6, 40);
      }
    }
    return out;
  }
  function parseMap(hex) {
    let c = readChunk(hex, 2); if (!c || textOf(c.dataHex || '') !== RIGHTS.mapPrefix) return null;
    c = readChunk(hex, c.next); if (!c || textOf(c.dataHex || '') !== 'SET') return null;
    const m = {}; let p = c.next;
    while (p < hex.length) { const k = readChunk(hex, p); const v = k && readChunk(hex, k.next); if (!v) break; m[textOf(k.dataHex || '')] = textOf(v.dataHex || ''); p = v.next; }
    return m;
  }

  /** The license envelope (same JSON for every copy but the number). */
  function licenseEnvelope({ productId, n, of }) {
    if (!isId(productId) || !(int(n) >= 1) || int(n) > int(of)) throw new Error('license envelope: productId, 1 ≤ n ≤ of');
    const json = JSON.stringify({ p: 'bclic', v: 1, work: productId, n: int(n), of: int(of) });
    return { contentType: RIGHTS.contentType, dataHex: hexOf(json), json };
  }
  function parseLicenseEnvelope(insc) {
    if (!insc || insc.contentType !== RIGHTS.contentType) return null;
    try {
      const j = JSON.parse(textOf(insc.dataHex));
      if (j && j.p === 'bclic' && j.v === 1 && isId(j.work) && Number.isSafeInteger(j.n) && Number.isSafeInteger(j.of) && j.n >= 1 && j.n <= j.of) return { work: j.work, n: j.n, of: j.of };
    } catch { /* not ours */ }
    return null;
  }

  /** actFee default (R2): 10% of the price, at least 100 sat. */
  const defaultActFee = (priceSats) => Math.max(100, Math.floor(int(priceSats) / 10));

  // DM_EDITION|1|productId|sellerAddr|supply|authorAddr|royaltyBps|actFee|platformAddr|platformBps|termsSha256|ts
  function validateEdition(e) {
    const x = [];
    if (!isId(e.productId)) x.push('productId');
    if (!isAddr(e.sellerAddr)) x.push('sellerAddr');
    if (!isAddr(e.authorAddr || e.sellerAddr)) x.push('authorAddr');
    const s = int(e.supply, -1);
    if (s < 1 || s > RIGHTS.maxSupply) x.push('supply 1..' + RIGHTS.maxSupply);
    const r = int(e.royaltyBps, -1);
    if (r < 0 || r > RIGHTS.maxRoyaltyBps) x.push('royaltyBps 0..' + RIGHTS.maxRoyaltyBps);
    if (int(e.actFee, -1) < 0) x.push('actFee ≥ 0');
    const pb = int(e.platformBps || 0, -1);
    if (pb < 0 || pb > RIGHTS.maxPlatformBps) x.push('platformBps 0..' + RIGHTS.maxPlatformBps);
    if (pb > 0 && !isAddr(e.platformAddr || '')) x.push('platformAddr');
    if (e.termsSha256 && !isHex64(e.termsSha256)) x.push('termsSha256');
    return x;
  }
  function buildEdition(e) {
    const errs = validateEdition(e);
    if (errs.length) throw new Error('invalid edition: ' + errs.join(', '));
    return ['DM_EDITION', VERSION, e.productId, e.sellerAddr, int(e.supply), e.authorAddr || e.sellerAddr, int(e.royaltyBps), int(e.actFee),
      e.platformAddr || '', int(e.platformBps || 0), (e.termsSha256 || '').toLowerCase(), e.ts || Date.now()].map(clean).join('|');
  }
  function parseEdition(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_EDITION' || p[1] !== VERSION || p.length < 12) return null;
    const e = { productId: p[2], sellerAddr: p[3], supply: int(p[4]), authorAddr: p[5], royaltyBps: int(p[6]), actFee: int(p[7]),
      platformAddr: p[8], platformBps: int(p[9]), termsSha256: p[10], ts: int(p[11]) };
    return validateEdition(e).length ? null : e;
  }
  // DM_LIC_ACT|1|editionTxid|serial|licenseOutpoint|ts — anyone pays the author for the license at that outpoint
  function buildLicAct(a) {
    if (!isHex64(a.editionTxid) || !(int(a.serial) >= 1) || !isOutpoint(a.outpoint)) throw new Error('DM_LIC_ACT needs editionTxid, serial, outpoint');
    return ['DM_LIC_ACT', VERSION, a.editionTxid.toLowerCase(), int(a.serial), a.outpoint, a.ts || Date.now()].join('|');
  }
  function parseLicAct(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_LIC_ACT' || p[1] !== VERSION || p.length < 6 || !isHex64(p[2]) || !isOutpoint(p[4])) return null;
    return { editionTxid: p[2], serial: int(p[3]), outpoint: p[4], ts: int(p[5]) };
  }
  // DM_LIC_LEASE|1|licenseOutpoint|lesseePub|untilHeight|ownerPub|sigHex|ts — sig = owner's ECDSA over sha256(leaseSigPayload)
  const leaseSigPayload = (l) => ['DM_LIC_LEASE', VERSION, l.outpoint, String(l.lesseePub).toLowerCase(), int(l.untilHeight), String(l.ownerPub).toLowerCase()].join('|');
  function buildLicLease(l) {
    if (!isOutpoint(l.outpoint) || !/^0[23][0-9a-f]{64}$/i.test(l.lesseePub || '') || !/^0[23][0-9a-f]{64}$/i.test(l.ownerPub || '')) throw new Error('DM_LIC_LEASE needs outpoint, lesseePub, ownerPub (compressed)');
    const h = int(l.untilHeight);
    if (h < 1 || h >= 500000000) throw new Error('untilHeight is a block height < 500000000');
    if (!/^[0-9a-f]{16,200}$/i.test(l.sigHex || '')) throw new Error('DM_LIC_LEASE needs the owner signature');
    return [leaseSigPayload(l), l.sigHex.toLowerCase(), l.ts || Date.now()].join('|');
  }
  function parseLicLease(rec) {
    const p = String(rec || '').split('|');
    if (p[0] !== 'DM_LIC_LEASE' || p[1] !== VERSION || p.length < 8 || !isOutpoint(p[2])) return null;
    return { outpoint: p[2], lesseePub: p[3], untilHeight: int(p[4]), ownerPub: p[5], sigHex: p[6], ts: int(p[7]) };
  }

  /**
   * 1Sat FIFO: where does the sat of 1-sat input `inputIndex` land?
   * → output index (an exactly-1-sat output starting at the same offset), or -1 = burned.
   */
  function satFlow(inputSats, outputSats, inputIndex) {
    if (int(inputSats[inputIndex]) !== 1) return -1;
    let off = 0;
    for (let i = 0; i < inputIndex; i++) off += int(inputSats[i]);
    let acc = 0;
    for (let j = 0; j < outputSats.length; j++) {
      const s = int(outputSats[j]);
      if (off < acc + s) return acc === off && s === 1 ? j : -1;
      acc += s;
    }
    return -1;
  }

  /**
   * What the author is owed when a license moves (the table in «Роялти без ковенанта»).
   * from = parseLock() of the spent output, to = parseLock() of where it landed (null = burned).
   * edition carries authorPkh / platformPkh (callers convert addresses), royaltyBps, actFee, platformBps.
   * → { author, platform, sale: priceSats|0, kind: 'primary'|'sale'|'transfer'|'list'|'cancel'|'self'|'burn' }
   */
  function royaltyDue(edition, from, to) {
    const r = { author: 0, platform: 0, sale: 0 };
    if (!to || (to.kind !== 'p2pkh' && to.kind !== 'ordlock')) return { ...r, kind: 'burn' };
    const toHolder = to.kind === 'p2pkh' ? to.pkh : to.ownerPkh;
    if (from.kind === 'ordlock') {
      if (toHolder === from.ownerPkh) return { ...r, kind: 'cancel' };
      const price = int(from.priceSats);
      const sellerIsAuthor = from.ownerPkh === edition.authorPkh || from.payPkh === edition.authorPkh;
      const platform = Math.floor(price * int(edition.platformBps || 0) / 10000);
      if (sellerIsAuthor) return { author: 0, platform, sale: price, kind: 'primary' };
      return { author: Math.max(int(edition.actFee), Math.floor(price * int(edition.royaltyBps) / 10000)), platform, sale: price, kind: 'sale' };
    }
    const fromHolder = from.pkh;
    if (toHolder === fromHolder) return { ...r, kind: to.kind === 'ordlock' ? 'list' : 'self' };
    if (fromHolder === edition.authorPkh) return { ...r, kind: 'primary' };
    return { ...r, author: int(edition.actFee), kind: 'transfer' };
  }
  /** OP_FALSE OP_RETURN <record> — how every DM_* record sits in a transaction. */
  const recordScriptHex = (rec) => '006a' + pushHex(hexOf(rec));
  /** The record string in an OP_RETURN output script (null if it isn't one). */
  function recordOfScript(scriptHex) {
    const h = String(scriptHex || '').toLowerCase();
    const at = h.startsWith('006a') ? 4 : h.startsWith('6a') ? 2 : -1;
    if (at < 0) return null;
    const c = readChunk(h, at);
    return c && c.dataHex ? textOf(c.dataHex) : null;
  }
  /** Sats paid to a plain P2PKH(pkh) among outputs [{satoshis, scriptHex}] (envelopes don't count). */
  const paidTo = (outputs, pkh) => (outputs || []).reduce((s, o) => s + (String(o.scriptHex || '').toLowerCase() === '76a914' + pkh + '88ac' ? int(o.satoshis) : 0), 0);

  /** Any DM_* record → { type, value } (null for anything else). */
  function parseAny(rec) {
    const t = String(rec || '').split('|', 1)[0];
    const f = { DM_SHOP: parseShop, DM_LIST: parseListing, DM_CHUNK: parseChunk, DM_TERMS: parseTerms, DM_DELIST: parseDelist, DM_WORKER: parseWorker,
      DM_KEYWRAP: parseKeywrap, DM_RATE: parseRate, DM_RATE_REPLY: parseRateReply, DM_REPORT: parseReport, DM_PAYOUT: parsePayout,
      DM_EDITION: parseEdition, DM_LIC_ACT: parseLicAct, DM_LIC_LEASE: parseLicLease }[t];
    const value = f ? f(rec) : null;
    return value ? { type: t, value } : null;
  }

  return {
    VERSION, KINDS, UNITS, UNIT_OF_KIND, CCYS, PROTOCOLS, REPORT_REASONS, CATEGORIES, LIMITS,
    hexOf, textOf, isAddr, isHex64, newProductId, newShopId, anchors, productStateScope, shopStateScope, workerStateScope,
    buildShop, parseShop, validateListing, buildListing, parseListing, priceTerms,
    buildChunks, parseChunk, assembleChunks, canonicalJSON, parseCsv, schemaOf,
    buildWorker, parseWorker, buildKeywrap, parseKeywrap, buildTerms, parseTerms, buildDelist, parseDelist,
    buildRate, parseRate, buildRateReply, parseRateReply, buildReport, parseReport, buildPayout, parsePayout, parseAny,
    // rights layer
    RIGHTS, ORDLOCK_PREFIX, ORDLOCK_SUFFIX, isPkh, isOutpoint, outpoint, splitOutpoint, pushHex, readChunk, varIntHex, leHex,
    p2pkhHex, outputHex, inscriptionHex, mapHex, licenseLockHex, ordLockHex, parseLock, licenseEnvelope, parseLicenseEnvelope,
    defaultActFee, validateEdition, buildEdition, parseEdition, buildLicAct, parseLicAct, leaseSigPayload, buildLicLease, parseLicLease,
    satFlow, royaltyDue, paidTo, recordScriptHex, recordOfScript,
  };
});
