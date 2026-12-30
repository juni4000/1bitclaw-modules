/*
 * oracle-rabin.js — Rabin sign/verify + deterministic keygen for the BitClaw
 * price/attestation oracle (Phase 3 of the contracts-ordinals-expansion plan).
 *
 * ⚠ NOT the same scheme as v11-rabin.js/durak-rabin-derive.js (poker/durak's
 * own in-house Rabin, single sha256(msg+padding)) — this module matches
 * scrypt-ts-lib's RabinVerifier/WitnessOnChainVerifier EXACTLY: a multi-round
 * "expand hash" (SECURITY_LEVEL=6):
 *   expandHash(x)  = sha256(sha256(x)[0:16]) ‖ sha256(sha256(x)[16:32])   (64 bytes)
 *   hash(x)        = expandHash(x); repeat 5×: result ‖= expandHash(result)
 *   verify(msg,sig)= (sig.s * sig.s) % n == LE(hash(msg ‖ sig.padding)) % n
 * Verified 2026-07-04 against the REAL compiled OracleDemoBsv20.unlock()
 * (boilerplate/src/contracts/oracleDemoBsv20.ts) via @bsv/sdk Spend — see
 * scratch/verify_oracle_rabin.cjs. Any contract using scrypt-ts-lib's
 * WitnessOnChainVerifier/RabinVerifier (oracleDemoBsv20, bsv20BuyLimitOrder,
 * bsv20Loan, bsv20LendingPool, bsv20BuyOrder) needs THIS scheme, not the
 * poker one.
 *
 * Deterministic keygen mirrors durak-rabin-derive.js exactly (same DRBG +
 * p≡3mod4/q≡3mod4 search — keygen itself is scheme-agnostic, only sign/verify
 * differ), just a different seed tag so oracle keys and durak/poker table
 * keys never collide even if derived from the same WIF.
 */
(function (global) {
  'use strict';

  const subtle = (global.crypto || require('crypto').webcrypto).subtle;
  const te = new TextEncoder();
  const SECURITY_LEVEL = 6;

  // ── HMAC-SHA256 counter-mode DRBG (identical to durak-rabin-derive.js) ────
  async function _hmacSha256(keyBytes, msgBytes) {
    const key = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await subtle.sign('HMAC', key, msgBytes));
  }
  async function _sha256(bytes) { return new Uint8Array(await subtle.digest('SHA-256', bytes)); }
  function _mkDrbg(seedBytes) {
    let counter = 0, buf = new Uint8Array(0), pos = 0;
    return {
      async nextBytes(n) {
        const out = new Uint8Array(n);
        let filled = 0;
        while (filled < n) {
          if (pos >= buf.length) {
            const ctrBytes = new Uint8Array(4);
            new DataView(ctrBytes.buffer).setUint32(0, counter++, false);
            buf = await _hmacSha256(seedBytes, ctrBytes);
            pos = 0;
          }
          const take = Math.min(n - filled, buf.length - pos);
          out.set(buf.subarray(pos, pos + take), filled);
          pos += take; filled += take;
        }
        return out;
      },
    };
  }
  function _modpow(b, e, m) { let r = 1n; b %= m; if (b < 0n) b += m; for (; e > 0n; e >>= 1n) { if (e & 1n) r = r * b % m; b = b * b % m; } return r; }
  async function _randBig(drbg, bits) {
    const by = await drbg.nextBytes(bits / 8);
    let v = 0n; for (const x of by) v = (v << 8n) | BigInt(x);
    return v | (1n << BigInt(bits - 1)) | 1n;
  }
  async function _isPrime(drbg, n, k = 20) {
    if (n < 2n) return false;
    for (const p of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) { if (n % p === 0n) return n === p; }
    let d = n - 1n, r = 0n; while (d % 2n === 0n) { d /= 2n; r++; }
    for (let i = 0; i < k; i++) {
      const a = 2n + (await _randBig(drbg, 128)) % (n - 4n);
      let x = _modpow(a, d, n);
      if (x === 1n || x === n - 1n) continue;
      let ok = false;
      for (let j = 0n; j < r - 1n; j++) { x = x * x % n; if (x === n - 1n) { ok = true; break; } }
      if (!ok) return false;
    }
    return true;
  }
  async function _prime3mod4(drbg, bits) {
    for (;;) { let p = await _randBig(drbg, bits); p |= 3n; if (p % 4n === 3n && await _isPrime(drbg, p)) return p; }
  }

  // deriveOracleRabinKeypair(wif, oracleId, bits=512) → {n, p, q}
  // Deterministic: same (wif, oracleId) → byte-identical key every time — no
  // separate Rabin secret to store/lose, matches project's HD-derivation
  // convention (method C: sha256(wif+':suffix')).
  async function deriveOracleRabinKeypair(wif, oracleId, bits) {
    bits = bits || 512;
    const seed = await _sha256(te.encode(String(wif) + ':oracle_rabin:' + String(oracleId)));
    const drbg = _mkDrbg(seed);
    let p, q;
    do { p = await _prime3mod4(drbg, bits / 2); q = await _prime3mod4(drbg, bits / 2); } while (p === q);
    return { n: p * q, p, q };
  }

  // ── scrypt-ts-lib WitnessOnChainVerifier hash scheme ──────────────────────
  function _u8ToHex(u8) { return Array.from(u8).map(b => b.toString(16).padStart(2, '0')).join(''); }
  function _hexToU8(hex) { const h = String(hex || '').replace(/^0x/i, ''); const out = new Uint8Array(h.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16); return out; }
  function _concat(...arrs) { const len = arrs.reduce((s, a) => s + a.length, 0); const out = new Uint8Array(len); let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; } return out; }
  async function _expandHash(x) {
    const hx = await _sha256(x); // 32 bytes
    return _concat(await _sha256(hx.subarray(0, 16)), await _sha256(hx.subarray(16, 32))); // 64 bytes
  }
  async function rabinHash(x) {
    let result = await _expandHash(x);
    for (let i = 0; i < SECURITY_LEVEL - 1; i++) result = _concat(result, await _expandHash(result));
    return result; // 384 bytes
  }
  function _leToBigInt(u8) { let v = 0n; for (let i = u8.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(u8[i]); return v; }

  // rabinSign(msgHex, privKey) → { s: bigint, paddingHex: string }
  async function rabinSign(msgHex, priv) {
    const { p, q, n } = priv;
    const msgBytes = _hexToU8(msgHex);
    for (let attempt = 0; attempt < 256; attempt++) {
      const padding = new Uint8Array(attempt); // zeros, growing length
      const h = _leToBigInt(await rabinHash(_concat(msgBytes, padding)));
      const hp = h % p, hq = h % q;
      if (_modpow(hp, (p - 1n) / 2n, p) === 1n && _modpow(hq, (q - 1n) / 2n, q) === 1n) {
        const sp = _modpow(hp, (p + 1n) / 4n, p);
        const sq = _modpow(hq, (q + 1n) / 4n, q);
        const pinv = _modpow(p, q - 2n, q);
        let s = (sp + p * (((sq - sp) * pinv) % q + q)) % n;
        if (s < 0n) s += n;
        return { s, paddingHex: _u8ToHex(padding) };
      }
    }
    throw new Error('rabinSign: no QR padding found (should not happen in practice)');
  }

  // rabinVerify(msgHex, {s, paddingHex}, nHexOrBigint) → bool. Client-side sanity
  // check before building a spend — the contract does its OWN check on-chain;
  // this just lets the UI/executor fail fast with a clear error instead of
  // wasting a broadcast on a bad signature.
  async function rabinVerify(msgHex, sig, pubN) {
    const n = typeof pubN === 'bigint' ? pubN : BigInt(pubN);
    const paddingBytes = _hexToU8(sig.paddingHex);
    const h = _leToBigInt(await rabinHash(_concat(_hexToU8(msgHex), paddingBytes)));
    const s = typeof sig.s === 'bigint' ? sig.s : BigInt(sig.s);
    return (s * s) % n === h % n;
  }

  // ── WitnessOnChain-style Msg (marker|timestamp|network|outpoint|fungible|amt|id) ──
  // Matches oracleDemoBsv20.ts's Msg layout exactly (parseMsg): 1+4+1+36+1+8+N bytes.
  function _leHex(numBig, bytes) {
    let v = typeof numBig === 'bigint' ? numBig : BigInt(numBig);
    const out = [];
    for (let i = 0; i < bytes; i++) { out.push(Number(v & 0xffn).toString(16).padStart(2, '0')); v >>= 8n; }
    return out.join('');
  }
  function _reverseHex(hex) { return String(hex).match(/../g).reverse().join(''); }
  // buildAttestMsg({ marker, ts, network, outpointTxid, outpointVout, fungible, amt, idHex }) → hex
  function buildAttestMsg({ marker, ts, network, outpointTxid, outpointVout, fungible, amt, idHex }) {
    const outpointHex = _reverseHex(outpointTxid) + _reverseHex(_leHex(BigInt(outpointVout), 4));
    return _leHex(BigInt(marker), 1)
      + _leHex(BigInt(ts), 4)
      + _leHex(BigInt(network), 1)
      + outpointHex
      + _leHex(BigInt(fungible), 1)
      + _leHex(BigInt(amt), 8)
      + String(idHex || '');
  }

  global.BitClawOracleRabin = {
    deriveOracleRabinKeypair, rabinSign, rabinVerify, rabinHash, buildAttestMsg,
    SECURITY_LEVEL,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.BitClawOracleRabin;
})(typeof window !== 'undefined' ? window : globalThis);
