/**
 * rental-tx.js — builds, checks and signs every Rental transaction
 * (docs/plans/rental-item-coin-plan-2026-12-23.md, phase 1).
 *
 * Formats and rules live in rental-core.js; this file only turns them into
 * @bsv/sdk transactions. The sdk is an argument, so the same bytes run in the
 * page (window.bc_rental_tx_create(sdk, bc_rental, { escrowHex })) and in Node.
 * Nothing here reads the network or broadcasts.
 *
 * A booking needs two signatures. The renter goes first (buildRequest: every
 * input but the item coin is signed), the owner second (signBooking). Both sign
 * SIGHASH_ALL, so neither can change an output after the other. signBooking
 * trusts nothing it was sent: it replays the request through the same rules the
 * indexer uses (applyTx) and runs every script.
 *
 * coin/funding = { sourceTransaction, sourceOutputIndex, key? }.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  if (root) root.bc_rental_tx_create = factory;
})(typeof globalThis !== 'undefined' ? globalThis : this, function create(sdk, R, opts) {
  'use strict';
  const { escrowHex = R && R.escrowHex, satsPerKb = 100 } = opts || {};
  if (!sdk || !R || typeof escrowHex !== 'function') throw new Error('rental-tx needs @bsv/sdk, rental-core and escrowHex');
  const { Transaction, P2PKH, LockingScript, UnlockingScript, TransactionSignature, Signature, Spend, Utils, Hash, PublicKey, PrivateKey, ECIES } = sdk;
  const ALL = TransactionSignature.SIGHASH_ALL | TransactionSignature.SIGHASH_FORKID; // 0x41
  const MIN_FUNDING = 1000;                    // smaller coins may be somebody's 1-sat token
  const hex = (a) => Utils.toHex(a);
  const lock = (h) => LockingScript.fromHex(h);
  const p2 = (addr) => { const pkh = R.pkhOfAddr(addr); if (!pkh) throw new Error('bad address ' + addr); return R.p2pkhHex(pkh); };
  const srcOut = (i) => i.sourceTransaction.outputs[i.sourceOutputIndex];
  const pkhOfKey = (key) => hex(key.toPublicKey().toHash());
  const addrOfKey = (key) => key.toAddress().toString();
  const idOf = (i) => i.sourceTXID || i.sourceTransaction.id('hex');

  // ── size and fee (inputs that are not signed yet have no length of their own) ──
  const varLen = (n) => (n < 0xfd ? 1 : n <= 0xffff ? 3 : 5);
  const outLen = (o) => { const n = o.lockingScript.toHex().length / 2; return 8 + varLen(n) + n; };
  const P2PKH_IN = 32 + 4 + 1 + 108 + 4;
  function feeFor(tx, extraIn = 0) {
    const size = 10 + tx.inputs.length * P2PKH_IN + extraIn + tx.outputs.reduce((a, o) => a + outLen(o), 0) + 34;
    return Math.ceil(size * satsPerKb / 1000);
  }
  const totalIn = (tx) => tx.inputs.reduce((a, i) => a + srcOut(i).satoshis, 0);
  const totalOut = (tx) => tx.outputs.reduce((a, o) => a + (o.satoshis || 0), 0);
  function addFunding(tx, funding, key) {
    if (!funding || !funding.length) throw new Error('a funding coin is needed');
    for (const f of funding) {
      if (srcOut(f).satoshis < MIN_FUNDING) throw new Error('funding coins must hold at least ' + MIN_FUNDING + ' sat');
      tx.addInput({ sourceTransaction: f.sourceTransaction, sourceOutputIndex: f.sourceOutputIndex, unlockingScriptTemplate: new P2PKH().unlock(f.key || key), sequence: 0xffffffff });
    }
  }
  function addChange(tx, address) {
    const change = totalIn(tx) - totalOut(tx) - feeFor(tx);
    if (change < 1) throw Object.assign(new Error('not enough money: ' + (1 - change) + ' sat more is needed'), { code: 'LOW_FUNDS', missing: 1 - change });
    tx.addOutput({ satoshis: change, lockingScript: lock(p2(address)), change: true });
  }
  const addAnchors = (tx, addrs) => { for (const a of addrs || []) tx.addOutput({ satoshis: 1, lockingScript: lock(p2(a)) }); };
  const record = (type, v) => ({ satoshis: 0, lockingScript: lock(R.recordScriptHex(R.build(type, v))) });
  const coinOut = (stateKey) => ({ satoshis: 1, lockingScript: lock(R.p2pkhHex(pkhOfKey(stateKey))) });

  // ── reading ──────────────────────────────────────────────────────────────
  /** sdk Transaction (or raw hex) → the plain shape rental-core's rules read. */
  function view(t) {
    const tx = typeof t === 'string' ? Transaction.fromHex(t) : t;
    return {
      txid: tx.id('hex'),
      inputs: tx.inputs.map((i) => {
        let pkh = null;
        try { const c = i.unlockingScript.chunks; if (c.length === 2 && c[1].data && c[1].data.length === 33) pkh = hex(Hash.hash160(c[1].data)); } catch { /* not P2PKH */ }
        return { outpoint: idOf(i) + '_' + i.sourceOutputIndex, pkh };
      }),
      outputs: tx.outputs.map((o) => ({ sats: Number(o.satoshis), scriptHex: o.lockingScript.toHex() })),
    };
  }
  /** Run one input through the script interpreter → '' or what failed. */
  function inputError(tx, i) {
    const inp = tx.inputs[i], so = srcOut(inp);
    try {
      return new Spend({ sourceTXID: idOf(inp), sourceOutputIndex: inp.sourceOutputIndex, sourceSatoshis: so.satoshis, lockingScript: so.lockingScript, transactionVersion: tx.version,
        otherInputs: tx.inputs.filter((_, j) => j !== i), outputs: tx.outputs, inputIndex: i, unlockingScript: inp.unlockingScript, inputSequence: inp.sequence ?? 0xffffffff, lockTime: tx.lockTime }).validate() ? '' : 'script refused';
    } catch (e) { return String(e.message || e).split('\n')[0]; }
  }
  function verifyAll(tx) { tx.inputs.forEach((_, i) => { const e = inputError(tx, i); if (e) throw new Error('input ' + i + ' does not verify: ' + e); }); return tx; }
  async function signed(tx) { await tx.sign(); return verifyAll(tx); }

  // ── owner: listing and calendar ──────────────────────────────────────────
  /** First listing: out0 item coin · RN_ITEM · anchors · change. The owner's key signs the funding. */
  async function buildListing({ ownerKey, stateKey, item, funding, anchorAddrs, changeAddress }) {
    const tx = new Transaction();
    addFunding(tx, funding, ownerKey);
    tx.addOutput(coinOut(stateKey)); tx.addOutput(record('RN_ITEM', { ...item, seq: 0 }));
    addAnchors(tx, anchorAddrs); addChange(tx, changeAddress || addrOfKey(ownerKey));
    const v = R.openItem(view(await signed(tx))); if (!v.ok) throw new Error(v.reason);
    return tx;
  }
  const coinIn = (tx, coin, key) => tx.addInput({ sourceTransaction: coin.sourceTransaction, sourceOutputIndex: coin.sourceOutputIndex, unlockingScriptTemplate: new P2PKH().unlock(key), sequence: 0xffffffff });
  const checkCoin = (state, coin) => { const op = coin.sourceTransaction.id('hex') + '_' + coin.sourceOutputIndex; if (op !== state.coin) throw new Error('that is not the item coin'); };
  /** A calendar change (RN_SET from draftSet) or a new version of the listing (RN_ITEM fields). */
  async function buildOwnerStep({ ownerKey, stateKey, state, coin, set, item, funding, anchorAddrs, changeAddress }) {
    checkCoin(state, coin);
    const tx = new Transaction();
    coinIn(tx, coin, stateKey); addFunding(tx, funding, ownerKey);
    if (!(set && set.op === 'retire')) tx.addOutput(coinOut(stateKey));
    tx.addOutput(set ? record('RN_SET', set) : record('RN_ITEM', { ...state.item, ...item, seq: state.seq + 1, baseDay: state.baseDay, bitmap: state.bitmap }));
    addAnchors(tx, anchorAddrs); addChange(tx, changeAddress || addrOfKey(ownerKey));
    const next = R.applyTx(state, view(await signed(tx)), { escrowHex });
    if (next.status === 'broken') throw new Error(next.reason);
    return tx;
  }

  // ── booking ──────────────────────────────────────────────────────────────
  /** Renter's half: every input signed except the item coin (input 0). → { tx, rawHex, fee } */
  async function buildRequest({ renterKey, state, booking, coin, funding, anchorAddrs, changeAddress }) {
    checkCoin(state, coin);
    const why = R.bookingIssue(state, booking); if (why) throw new Error(why);
    if (R.pkhOfAddr(booking.renterAddr) !== pkhOfKey(renterKey)) throw new Error('the booking names another renter');
    const tx = new Transaction();
    tx.addInput({ sourceTransaction: coin.sourceTransaction, sourceOutputIndex: coin.sourceOutputIndex, unlockingScript: new UnlockingScript([]), sequence: 0xffffffff });
    addFunding(tx, funding, renterKey);
    for (const o of R.bookingOutputs(state, booking, escrowHex)) tx.addOutput({ satoshis: o.sats, lockingScript: lock(o.scriptHex) });
    addAnchors(tx, anchorAddrs); addChange(tx, changeAddress || booking.renterAddr);
    await tx.sign();
    return { tx, rawHex: tx.toHex(), fee: totalIn(tx) - totalOut(tx) };
  }
  // The owner rebuilds the 13 KB of escrow scripts, so only what the renter chose travels: the record, the signed inputs, the last outputs.
  function packRequest(state, rawHex) {
    const tx = Transaction.fromHex(rawHex), v = view(tx), rec = v.outputs.map((o) => R.recordOfScript(o.scriptHex)).find((r) => r && r.startsWith('RN_BOOK|')), at = v.outputs.findIndex((o) => R.recordOfScript(o.scriptHex) === rec);
    return { r: rec, i: tx.inputs.slice(1).map((i) => [idOf(i), i.sourceOutputIndex, i.unlockingScript.toHex()]), o: v.outputs.slice(at + 1).map((o) => [o.sats, o.scriptHex]), c: state.coin };
  }
  function unpackRequest(state, p) {
    const b = R.parse(p && p.r); if (!b || b.type !== 'RN_BOOK' || !Array.isArray(p.i) || !Array.isArray(p.o) || p.i.length > 59 || p.o.length > 20) throw new Error('the request is damaged');
    if (p.c !== state.coin) throw new Error('the calendar changed after this request was made — the renter has to send it again');
    const why = R.bookingIssue(state, b); if (why) throw new Error(why);
    const [ct, cv] = state.coin.split('_'), tx = new Transaction(), { type, ...book } = b;
    tx.addInput({ sourceTXID: ct, sourceOutputIndex: Number(cv), unlockingScript: new UnlockingScript([]), sequence: 0xffffffff });
    for (const [t, n, u] of p.i) { if (!/^[0-9a-f]{64}$/.test(t) || !Number.isSafeInteger(n) || n < 0) throw new Error('the request is damaged'); tx.addInput({ sourceTXID: t, sourceOutputIndex: n, unlockingScript: UnlockingScript.fromHex(u), sequence: 0xffffffff }); }
    for (const o of R.bookingOutputs(state, book, escrowHex)) tx.addOutput({ satoshis: o.sats, lockingScript: lock(o.scriptHex) });
    for (const [s, h] of p.o) { if (!Number.isSafeInteger(s) || s < 0) throw new Error('the request is damaged'); tx.addOutput({ satoshis: s, lockingScript: lock(h) }); }
    return { rawHex: tx.toHex(), booking: book, sourceIds: tx.inputs.map(idOf) };
  }
  /**
   * What the owner checks before signing. sources: { txid: rawHex } for every input.
   * → { ok, issue, tx, booking, fee }. The issue is one a person can read.
   */
  function checkRequest({ state, rawHex, sources }) {
    const no = (issue) => ({ ok: false, issue });
    let tx; try { tx = Transaction.fromHex(rawHex); } catch { return no('the request is not a transaction'); }
    if (!tx.inputs.length || tx.inputs.length > 60 || tx.outputs.length > 40) return no('the request has an unusual shape');
    const seen = new Set();
    for (const i of tx.inputs) {
      const raw = sources[idOf(i)]; if (!raw) return no('a coin of the request could not be read');
      let s; try { s = Transaction.fromHex(raw); } catch { return no('a source transaction is damaged'); }
      if (s.id('hex') !== idOf(i) || !s.outputs[i.sourceOutputIndex]) return no('a source transaction does not match its id');
      i.sourceTransaction = s;
      const op = idOf(i) + '_' + i.sourceOutputIndex; if (seen.has(op)) return no('the request spends one coin twice'); seen.add(op);
      if (i.sequence !== 0xffffffff) return no('the request could be held back by its sequence numbers');
    }
    if (tx.lockTime !== 0) return no('the request is locked until a later time');
    const v = view(tx);
    if (v.inputs[0].outpoint !== state.coin) return no('the calendar changed after this request was made — the renter has to send it again');
    let next; try { next = R.applyTx(state, v, { escrowHex }); } catch (e) { return no(e.message || String(e)); }
    if (next.status !== 'active') return no(next.reason);
    const rec = R.recordOf(v); if (!rec || rec.type !== 'RN_BOOK') return no('the request is not a booking');
    for (let i = 1; i < tx.inputs.length; i++) {
      if (tx.inputs[i].unlockingScript.chunks[0]?.data?.at(-1) !== ALL) return no('the renter’s signature does not cover the whole booking');
      const e = inputError(tx, i); if (e) return no('the renter’s signature does not verify');
    }
    const fee = totalIn(tx) - totalOut(tx);
    if (fee < feeFor(tx) * 0.9 - 4) return no('the network fee is too low');
    return { ok: true, issue: '', tx, booking: rec, next, fee };
  }
  /** The owner's half: check, sign the item coin, verify every script. → signed Transaction */
  async function signBooking({ state, rawHex, sources, stateKey }) {
    const c = checkRequest({ state, rawHex, sources }); if (!c.ok) throw new Error(c.issue);
    if (pkhOfKey(stateKey) !== state.statePkh) throw new Error('this is not the key of the item coin');
    c.tx.inputs[0].unlockingScriptTemplate = new P2PKH().unlock(stateKey);
    c.tx.inputs[0].unlockingScript = undefined;
    return signed(c.tx);
  }
  /** Take a request back: spend its first funding coin to yourself, and the signed half is void. */
  async function buildWithdraw({ renterKey, coin, changeAddress }) {
    const tx = new Transaction(); addFunding(tx, [coin], renterKey); addChange(tx, changeAddress || addrOfKey(renterKey));
    return signed(tx);
  }

  /** One coin into two: `sats` in out0, the rest in out1. A request must not share its coin with anything sent after it. */
  async function buildSplit({ key, funding, sats }) {
    const tx = new Transaction(); addFunding(tx, funding, key); tx.addOutput({ satoshis: sats, lockingScript: lock(p2(addrOfKey(key))) }); addChange(tx, addrOfKey(key));
    return signed(tx);
  }

  // ── escrow (arbiter_escrow: release 0 · refund 1 · reclaim 2) ─────────────
  const METHODS = { release: 0, refund: 1, reclaim: 2 };
  const scriptInt = (n) => { if (n === 0) return ''; const b = []; let v = n; while (v > 0) { b.push(v % 256); v = Math.floor(v / 256); } if (b[b.length - 1] & 0x80) b.push(0); return hex(b); };
  function escrowUnlock(method, key, script) {
    const sign = (tx, i) => {
      const inp = tx.inputs[i], ch = tx.outputs[tx.outputs.length - 1];
      const preimage = TransactionSignature.format({ sourceTXID: idOf(inp), sourceOutputIndex: inp.sourceOutputIndex, sourceSatoshis: srcOut(inp).satoshis, transactionVersion: tx.version,
        otherInputs: tx.inputs.filter((_, j) => j !== i), inputIndex: i, outputs: tx.outputs, inputSequence: inp.sequence, subscript: script, lockTime: tx.lockTime, scope: ALL });
      const u = new UnlockingScript();
      const pushNum = (n) => { if (n === 0) u.writeOpCode(0); else if (n <= 16) u.writeOpCode(0x50 + n); else u.writeBin(Utils.toArray(scriptInt(n), 'hex')); };
      u.writeBin(Utils.toArray(ch.lockingScript.toHex().slice(6, 46), 'hex'));
      pushNum(ch.satoshis);
      u.writeBin(tx.inputs.flatMap((x) => [...Utils.toArray(idOf(x), 'hex').reverse(), ...[0, 8, 16, 24].map((s) => (x.sourceOutputIndex >>> s) & 255)]));
      if (method !== 'reclaim') {
        const s = key.sign(Hash.sha256(preimage)); // the sdk hashes once more: double sha256, as OP_CHECKSIG does
        u.writeBin(new TransactionSignature(s.r, s.s, ALL).toChecksigFormat()); u.writeBin(key.toPublicKey().encode(true));
      }
      u.writeBin(preimage); pushNum(METHODS[method]);
      return u;
    };
    return { sign: async (tx, i) => sign(tx, i), estimateLength: async () => 0 };
  }
  /**
   * Close one escrow. who/what: release (renter or arbiter → owner), refund (owner or arbiter → renter),
   * reclaim (anyone, after `timeout`, → renter). The payer of the fee is `key`.
   */
  async function buildEscrowSpend({ method, key, escrow, params, funding, changeAddress }) {
    if (!(method in METHODS)) throw new Error('unknown escrow method ' + method);
    const so = srcOut(escrow), me = pkhOfKey(key), want = String(escrowHex(params)).toLowerCase();
    if (so.lockingScript.toHex() !== want) throw new Error('this output is not the escrow of this booking');
    const allowed = { release: [params.buyer, params.arbiter], refund: [params.seller, params.arbiter] }[method];
    if (allowed && !allowed.includes(me)) throw new Error(method === 'release' ? 'only the renter or the arbiter can pay this to the owner' : 'only the owner or the arbiter can return this to the renter');
    const tx = new Transaction();
    if (method === 'reclaim') tx.lockTime = params.timeout;
    tx.addInput({ sourceTransaction: escrow.sourceTransaction, sourceOutputIndex: escrow.sourceOutputIndex, unlockingScriptTemplate: escrowUnlock(method, key, so.lockingScript), sequence: method === 'reclaim' ? 0xfffffffe : 0xffffffff });
    addFunding(tx, funding, key);
    tx.addOutput({ satoshis: so.satoshis, lockingScript: lock(R.p2pkhHex(method === 'release' ? params.seller : params.buyer)) });
    // the unlock carries the whole script in its preimage
    const change = totalIn(tx) - totalOut(tx) - feeFor(tx, want.length / 2 + 400);
    if (change < 1) throw Object.assign(new Error('not enough money for the network fee'), { code: 'LOW_FUNDS', missing: 1 - change });
    tx.addOutput({ satoshis: change, lockingScript: lock(p2(changeAddress || addrOfKey(key))), change: true });
    return signed(tx);
  }
  /** Who the escrows of a booking belong to. kind: 'rent' | 'deposit' */
  const escrowParams = (state, b, kind) => ({ buyer: R.pkhOfAddr(b.renterAddr), seller: R.pkhOfAddr(state.item.ownerAddr), arbiter: R.pkhOfAddr(b.arbiterAddr), timeout: kind === 'rent' ? b.rentUntil : b.depositUntil });

  /** Any record that does not touch the coin (RN_TERMS, RN_ACT, RN_RATE, RN_MSG). */
  async function buildRecord({ key, type, value, funding, anchorAddrs, changeAddress }) {
    const tx = new Transaction(); addFunding(tx, funding, key); tx.addOutput(record(type, value)); addAnchors(tx, anchorAddrs); addChange(tx, changeAddress || addrOfKey(key));
    return signed(tx);
  }

  // ── photos ───────────────────────────────────────────────────────────────
  // One JPEG in one 0-sat output (the B:// layout, so other explorers can show it too). The listing names it as photosRef
  // "b://<txid>" and carries its sha256 in photosRoot: whoever serves the bytes cannot swap the picture.
  const B_HEAD = '006a' + '22' + hex(Utils.toArray('19HxigV4QyBv3tHpQVcUEQyq1pzZVdoAut', 'utf8')), MAX_PHOTO = 100000, PHOTO_REF = /^b:\/\/([0-9a-f]{64})$/;
  const isJpeg = (h) => h.startsWith('ffd8ff'), le = (n, c) => hex(Array.from({ length: c }, (_, i) => (n >>> (8 * i)) & 255));
  const push = (h) => { const n = h.length / 2; return (n < 0x4c ? le(n, 1) : n < 0x100 ? '4c' + le(n, 1) : n < 0x10000 ? '4d' + le(n, 2) : '4e' + le(n, 4)) + h; };
  const text = (s) => push(hex(Utils.toArray(s, 'utf8')));
  /** → { tx, sha256 }; `jpeg` = the file's bytes. */
  async function buildPhoto({ key, jpeg, funding }) {
    const h = hex(Array.from(jpeg)); if (!isJpeg(h)) throw new Error('the photo is not a JPEG'); if (h.length / 2 > MAX_PHOTO) throw new Error('the photo is too large');
    const tx = new Transaction(); addFunding(tx, funding, key);
    tx.addOutput({ satoshis: 0, lockingScript: lock(B_HEAD + push(h) + text('image/jpeg') + text('binary') + text('photo.jpg')) }); addChange(tx, addrOfKey(key));
    return { tx: await signed(tx), sha256: hex(Hash.sha256(h, 'hex')) };
  }
  /** The JPEG in a photo transaction (as view() reads it), or null when it is not the one the listing names. */
  function photoOf(v, sha256) {
    const s = String(v.outputs[0]?.scriptHex || '').toLowerCase(); if (!s.startsWith(B_HEAD)) return null;
    let i = B_HEAD.length; const rd = (c) => { let n = 0; for (let k = c - 1; k >= 0; k--) n = n * 256 + parseInt(s.substr(i + 2 * k, 2), 16); i += 2 * c; return n; };
    let n = rd(1); if (n === 0x4c) n = rd(1); else if (n === 0x4d) n = rd(2); else if (n === 0x4e) n = rd(4); else if (n > 0x4b) return null;
    const h = s.substr(i, 2 * n); if (!n || n > MAX_PHOTO || h.length !== 2 * n || !isJpeg(h) || hex(Hash.sha256(h, 'hex')) !== sha256) return null;
    return new Uint8Array(Utils.toArray(h, 'hex'));
  }

  // ── handover acts ────────────────────────────────────────────────────────
  const bytes = (s) => Utils.toArray(s, 'utf8');
  const signAct = (key, act) => ({ pub: key.toPublicKey().toString(), sig: hex(key.sign(bytes(R.actPayload(act))).toDER()) });
  function sigOk(act, pub, sig, addr) {
    try { const k = PublicKey.fromString(pub); return hex(k.toHash()) === R.pkhOfAddr(addr) && k.verify(bytes(R.actPayload(act)), Signature.fromDER(sig, 'hex')); } catch { return false; }
  }
  /** An RN_ACT counts only with both signatures of this booking's two people. */
  const actOk = (act, ownerAddr, renterAddr) => sigOk(act, act.ownerPub, act.ownerSig, ownerAddr) && sigOk(act, act.renterPub, act.renterSig, renterAddr);

  // ── sealed messages ──────────────────────────────────────────────────────
  // fromKey is a fresh or derived key; the reader learns who wrote it from what is inside (a request is signed by itself).
  const seal = (obj, toPub, fromKey) => hex(ECIES.electrumEncrypt(bytes(JSON.stringify(obj)), PublicKey.fromString(toPub), fromKey));
  function openSealed(sealedHex, key, fromPub) {
    try { return JSON.parse(Utils.toUTF8(ECIES.electrumDecrypt(Utils.toArray(sealedHex, 'hex'), key, fromPub ? PublicKey.fromString(fromPub) : undefined))); } catch { return null; }
  }

  return { MIN_FUNDING, view, verifyAll, buildListing, buildOwnerStep, buildRequest, packRequest, unpackRequest, checkRequest, signBooking, buildWithdraw, buildSplit, buildEscrowSpend, escrowParams, buildRecord, buildPhoto, photoOf, PHOTO_REF, signAct, sigOk, actOk, seal, openSealed, addrOfKey, pkhOfKey, PrivateKey };
});
