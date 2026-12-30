/**
 * bclic-tx.js — builds and signs every transaction of the rights layer
 * (license editions as 1Sat ordinals + OrdLock; doc «Слой прав 1BitClaw»).
 *
 * Formats and rules live in dm-core.js (bc_dm); this file only assembles
 * @bsv/sdk transactions from them. It takes the sdk as an argument, so the
 * same bytes run in the browser (bc.util.sdk, @bsv/sdk latest) and in Node
 * (@bsv/sdk 1.6.x): `require('./bclic-tx.js')(sdk, dmCore)` or, in a page,
 * `window.bc_bclic_tx_create(sdk, window.bc_dm)`.
 *
 * Every builder returns a SIGNED sdk Transaction and never broadcasts. Inputs
 * are `{ sourceTransaction, sourceOutputIndex, key? }` — the caller hydrates
 * source transactions (with merklePath when confirmed) so `tx.toBEEF()` works
 * for the overlay. Output layouts are fixed (doc «Форматы on-chain»):
 *
 *   edition  out0…N−1 licenses (1 sat) · outN DM_EDITION · anchors (1 sat each) · change
 *   list     in0 license → out0 OrdLock (1 sat) · change
 *   cancel   in0 OrdLock → out0 P2PKH owner (1 sat) · change
 *   buy      in0 OrdLock → out0 buyer (1 sat) · out1 payout · out2 author · out3 platform · change
 *   transfer in0 license → out0 recipient (1 sat) · [out1 author actFee] · change
 *   activate out0 DM_LIC_ACT · out1 author · [anchor #DM_EDITIONS] · change
 *   lease    out0 DM_LIC_LEASE · [anchor #DM_EDITIONS] · change
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  if (root) root.bc_bclic_tx_create = factory;
})(typeof globalThis !== 'undefined' ? globalThis : this, function create(sdk, D) {
  'use strict';
  if (!D && typeof require === 'function') { try { D = require('./dm-core.js'); } catch { /* browser */ } }
  if (!D && typeof globalThis !== 'undefined') D = globalThis.bc_dm;
  if (!sdk || !D) throw new Error('bclic-tx needs @bsv/sdk and dm-core');
  const { Transaction, P2PKH, LockingScript, UnlockingScript, TransactionSignature, SatoshisPerKilobyte, Utils, Hash, OP } = sdk;

  const DEFAULT_SATS_PER_KB = 100; // 0.1 sat/byte — the project-wide fallback (infra/lib/fees.mjs)
  const toHex = (a) => Utils.toHex(a);
  const pkhOf = (addr) => toHex(Utils.fromBase58Check(addr).data);
  const lock = (hex) => LockingScript.fromHex(hex);
  const sourceOut = (inp) => inp.sourceTransaction.outputs[inp.sourceOutputIndex];

  function addFunding(tx, funding, defaultKey) {
    for (const f of funding || []) {
      const k = f.key || defaultKey;
      if (!k) throw new Error('funding input needs a key');
      tx.addInput({ sourceTransaction: f.sourceTransaction, sourceOutputIndex: f.sourceOutputIndex, unlockingScriptTemplate: new P2PKH().unlock(k) });
    }
  }
  async function finish(tx, changeAddress, satsPerKb) {
    if (!changeAddress) throw new Error('changeAddress required');
    tx.addOutput({ lockingScript: new P2PKH().lock(changeAddress), change: true });
    await tx.fee(new SatoshisPerKilobyte(satsPerKb || DEFAULT_SATS_PER_KB));
    await tx.sign();
    return tx;
  }

  /** OrdLock cancel: P2PKH signature + pubkey + OP_1 (js-1sat-ord cancelListing). */
  function ordLockCancel(key) {
    const p = new P2PKH().unlock(key);
    return {
      sign: async (tx, i) => { const s = await p.sign(tx, i); s.writeOpCode(OP.OP_1); return s; },
      estimateLength: async () => 108,
    };
  }
  /** OrdLock purchase: <out0> <outputs[2..] | OP_0> <preimage ALL|ANYONECANPAY|FORKID> OP_0 (js-1sat-ord purchaseListing). */
  function ordLockPurchase() {
    const self = {
      sign: async (tx, i) => {
        if (tx.outputs.length < 2) throw new Error('purchase needs the buyer output and the payout');
        const outBin = (o) => Utils.toArray(D.outputHex(Number(o.satoshis || 0), o.lockingScript.toHex()), 'hex');
        const u = new UnlockingScript();
        u.writeBin(outBin(tx.outputs[0]));
        if (tx.outputs.length > 2) u.writeBin(tx.outputs.slice(2).flatMap(outBin));
        else u.writeOpCode(OP.OP_0);
        const inp = tx.inputs[i];
        const so = sourceOut(inp);
        const preimage = TransactionSignature.format({
          sourceTXID: inp.sourceTXID || inp.sourceTransaction.id('hex'), sourceOutputIndex: inp.sourceOutputIndex, sourceSatoshis: so.satoshis,
          transactionVersion: tx.version, otherInputs: [], inputIndex: i, outputs: tx.outputs, inputSequence: inp.sequence ?? 0xffffffff,
          subscript: so.lockingScript, lockTime: tx.lockTime,
          scope: TransactionSignature.SIGHASH_ALL | TransactionSignature.SIGHASH_ANYONECANPAY | TransactionSignature.SIGHASH_FORKID,
        });
        u.writeBin(preimage);
        u.writeOpCode(OP.OP_0);
        return u;
      },
      // out0 (~34) + trailing outputs (~3×34) + preimage (~900 with the OrdLock subscript) + pushes
      estimateLength: async (tx, i) => 1200 + (sourceOut(tx.inputs[i]).lockingScript.toHex().length / 2),
    };
    return self;
  }

  const editionPkhs = (ed) => ({
    authorPkh: pkhOf(ed.authorAddr || ed.sellerAddr), platformPkh: ed.platformAddr ? pkhOf(ed.platformAddr) : '',
    royaltyBps: Number(ed.royaltyBps) || 0, actFee: Number(ed.actFee) || 0, platformBps: Number(ed.platformBps) || 0,
  });

  /**
   * Issue an edition: N license ordinals held by holderAddr (default the seller) + DM_EDITION.
   * The seller's key must sign at least one funding input (the overlay checks it).
   */
  async function buildEdition({ key, funding, edition, title, holderAddr, anchorAddrs = [], changeAddress, satsPerKb }) {
    const record = D.buildEdition(edition);
    const n = Number(edition.supply);
    const holderPkh = pkhOf(holderAddr || edition.sellerAddr);
    const author = edition.authorAddr || edition.sellerAddr;
    const tx = new Transaction();
    addFunding(tx, funding, key);
    for (let i = 1; i <= n; i++) {
      const env = D.licenseEnvelope({ productId: edition.productId, n: i, of: n });
      const map = { app: '1bitclaw', type: 'ord', name: String(title || edition.productId).slice(0, 80) + ' · ' + i + '/' + n,
        royalties: JSON.stringify([{ type: 'address', destination: author, percentage: String((Number(edition.royaltyBps) || 0) / 10000) }]) };
      tx.addOutput({ satoshis: 1, lockingScript: lock(D.licenseLockHex({ pkh: holderPkh, contentType: env.contentType, dataHex: env.dataHex, map })) });
    }
    tx.addOutput({ satoshis: 0, lockingScript: lock(D.recordScriptHex(record)) });
    for (const a of anchorAddrs) tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(a) });
    return finish(tx, changeAddress || edition.sellerAddr, satsPerKb);
  }

  /** Put a license up for sale through the standard OrdLock (owner cancels, anyone buys). */
  async function buildListing({ key, license, priceSats, payAddr, funding, changeAddress, satsPerKb }) {
    const ownerPkh = toHex(key.toPublicKey().toHash());
    const tx = new Transaction();
    tx.addInput({ sourceTransaction: license.sourceTransaction, sourceOutputIndex: license.sourceOutputIndex, unlockingScriptTemplate: new P2PKH().unlock(key) });
    addFunding(tx, funding, key);
    tx.addOutput({ satoshis: 1, lockingScript: lock(D.ordLockHex({ ownerPkh, payPkh: payAddr ? pkhOf(payAddr) : ownerPkh, priceSats })) });
    return finish(tx, changeAddress, satsPerKb);
  }

  /** Take a listing down: the ordinal comes back to the owner's P2PKH. */
  async function buildCancel({ key, listing, funding, changeAddress, satsPerKb }) {
    const l = D.parseLock(sourceOut(listing).lockingScript.toHex());
    if (l.kind !== 'ordlock') throw new Error('not an OrdLock listing');
    const tx = new Transaction();
    tx.addInput({ sourceTransaction: listing.sourceTransaction, sourceOutputIndex: listing.sourceOutputIndex, unlockingScriptTemplate: ordLockCancel(key) });
    addFunding(tx, funding, key);
    tx.addOutput({ satoshis: 1, lockingScript: lock(D.p2pkhHex(l.ownerPkh)) });
    return finish(tx, changeAddress, satsPerKb);
  }

  /**
   * Buy a listed license and pay the author in the same transaction.
   * → { tx, due } where due = dm-core royaltyDue (author/platform sats actually added).
   */
  async function buildPurchase({ listing, buyerAddr, edition, funding, key, changeAddress, satsPerKb }) {
    const so = sourceOut(listing);
    const l = D.parseLock(so.lockingScript.toHex());
    if (l.kind !== 'ordlock') throw new Error('not an OrdLock listing');
    const ed = editionPkhs(edition);
    const buyerPkh = pkhOf(buyerAddr);
    const due = D.royaltyDue(ed, l, { kind: 'p2pkh', pkh: buyerPkh });
    const tx = new Transaction();
    tx.addInput({ sourceTransaction: listing.sourceTransaction, sourceOutputIndex: listing.sourceOutputIndex, unlockingScriptTemplate: ordLockPurchase() });
    addFunding(tx, funding, key);
    tx.addOutput({ satoshis: 1, lockingScript: lock(D.p2pkhHex(buyerPkh)) });
    tx.addOutput({ satoshis: l.priceSats, lockingScript: lock(l.payScriptHex) });
    if (due.author > 0) tx.addOutput({ satoshis: due.author, lockingScript: lock(D.p2pkhHex(ed.authorPkh)) });
    if (due.platform > 0 && ed.platformPkh) tx.addOutput({ satoshis: due.platform, lockingScript: lock(D.p2pkhHex(ed.platformPkh)) });
    await finish(tx, changeAddress || buyerAddr, satsPerKb);
    return { tx, due };
  }

  /** Send a license to another address; payAuthor=true adds actFee so it stays active. */
  async function buildTransfer({ key, license, toAddr, edition, payAuthor = false, funding, changeAddress, satsPerKb }) {
    const tx = new Transaction();
    tx.addInput({ sourceTransaction: license.sourceTransaction, sourceOutputIndex: license.sourceOutputIndex, unlockingScriptTemplate: new P2PKH().unlock(key) });
    addFunding(tx, funding, key);
    tx.addOutput({ satoshis: 1, lockingScript: lock(D.p2pkhHex(pkhOf(toAddr))) });
    let due = { author: 0 };
    if (payAuthor && edition) {
      const ed = editionPkhs(edition);
      due = D.royaltyDue(ed, D.parseLock(sourceOut(license).lockingScript.toHex()), { kind: 'p2pkh', pkh: pkhOf(toAddr) });
      if (due.author > 0) tx.addOutput({ satoshis: due.author, lockingScript: lock(D.p2pkhHex(ed.authorPkh)) });
    }
    await finish(tx, changeAddress, satsPerKb);
    return { tx, due };
  }

  /** Pay the author's debt on a license (anyone can): DM_LIC_ACT + output to the author. */
  async function buildActivation({ key, funding, editionTxid, serial, outpoint, authorAddr, amount, anchorAddrs = [], changeAddress, satsPerKb }) {
    if (!(Number(amount) >= 1)) throw new Error('activation amount must be ≥ 1 sat');
    const tx = new Transaction();
    addFunding(tx, funding, key);
    tx.addOutput({ satoshis: 0, lockingScript: lock(D.recordScriptHex(D.buildLicAct({ editionTxid, serial, outpoint }))) });
    tx.addOutput({ satoshis: Number(amount), lockingScript: new P2PKH().lock(authorAddr) });
    for (const a of anchorAddrs) tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(a) }); // #DM_EDITIONS: found again by a rebuild from chain
    return finish(tx, changeAddress, satsPerKb);
  }

  /** Free lease (delegation) of a license until a block height, signed by the owner's key. */
  async function buildLease({ key, outpoint, lesseePub, untilHeight, funding, anchorAddrs = [], changeAddress, satsPerKb }) {
    const ownerPub = key.toPublicKey().toString();
    const payload = D.leaseSigPayload({ outpoint, lesseePub, untilHeight, ownerPub });
    const sigHex = toHex(key.sign(Utils.toArray(payload, 'utf8')).toDER()); // sdk hashes once: ECDSA over sha256(payload)
    const tx = new Transaction();
    addFunding(tx, funding, key);
    tx.addOutput({ satoshis: 0, lockingScript: lock(D.recordScriptHex(D.buildLicLease({ outpoint, lesseePub, untilHeight, ownerPub, sigHex }))) });
    for (const a of anchorAddrs) tx.addOutput({ satoshis: 1, lockingScript: new P2PKH().lock(a) });
    return finish(tx, changeAddress, satsPerKb);
  }

  return { DEFAULT_SATS_PER_KB, pkhOf, buildEdition, buildListing, buildCancel, buildPurchase, buildTransfer, buildActivation, buildLease, ordLockPurchase, ordLockCancel };
});
