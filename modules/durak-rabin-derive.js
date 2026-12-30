/*
 * durak-rabin-derive.js — deterministic derivation of a seat's Rabin key from
 * the WIF (Task "Rabin keys for checkpoints — client-side derivation", 2026-07-03).
 *
 * Problem: v11-rabin.js#rabinKeygen generates p,q via crypto.getRandomValues
 * — non-deterministically. The player would have to STORE the Rabin private
 * key (p,q) somewhere between sessions — a separate secret, a separate
 * surface for data loss. Instead — derive it from the WIF (method C,
 * CLAUDE.md: sha256(wif + ':suffix')), same as bc.v2keys.deriveChildKey: the
 * key can ALWAYS be recovered from the same WIF + tag (gameId+seat), nothing
 * extra needs to be stored.
 *
 * The keygen algorithm (searching for primes p≡3 mod4, q≡3 mod4, Miller-Rabin)
 * is the SAME logic as v11-rabin.js#rabinKeygen (compatibility: the result is
 * a plain {n,p,q}, later signed/verified by the UNMODIFIED
 * v11-rabin.js#rabinSign/rabinVerify — only the randomness source is
 * overridden here, so v11-rabin.js itself is left untouched).
 *
 * ⚠ Not a cryptographically ideal DRBG (HMAC-SHA256 counter-mode) — but the
 * same level of rigor as the other HD derivations in the project
 * (sha256(wif+':suffix')), and that's enough for off-chain Rabin signatures
 * of checkpoints (they don't hold money directly, only authorize a state
 * transition). Do NOT reuse this DRBG for elliptic-curve private keys.
 */
(function (global) {
  'use strict';

  const subtle = (global.crypto || require('crypto').webcrypto).subtle;
  const te = new TextEncoder();

  // ── HMAC-SHA256 counter-mode DRBG, seed = sha256(wif + ':durak_rabin:' + tag) ──
  async function _hmacSha256(keyBytes, msgBytes) {
    const key = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await subtle.sign('HMAC', key, msgBytes);
    return new Uint8Array(sig);
  }
  async function _sha256(bytes) { return new Uint8Array(await subtle.digest('SHA-256', bytes)); }

  function _mkDrbg(seedBytes) {
    let counter = 0;
    let buf = new Uint8Array(0);
    let pos = 0;
    return {
      async nextBytes(n) {
        const out = new Uint8Array(n);
        let filled = 0;
        while (filled < n) {
          if (pos >= buf.length) {
            const ctrBytes = new Uint8Array(4);
            new DataView(ctrBytes.buffer).setUint32(0, counter++, false);
            buf = await _hmacSha256(seedBytes, new Uint8Array([...ctrBytes]));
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

  // ── the same primitives as v11-rabin.js, but the RNG comes from the DRBG ──
  function _modpow(b, e, m) { let r = 1n; b %= m; for (; e > 0n; e >>= 1n) { if (e & 1n) r = r * b % m; b = b * b % m; } return r; }
  async function _randBig(drbg, bits) {
    const by = await drbg.nextBytes(bits / 8);
    let v = 0n;
    for (const x of by) v = (v << 8n) | BigInt(x);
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
    for (;;) {
      let p = await _randBig(drbg, bits);
      p |= 3n;
      if (p % 4n === 3n && await _isPrime(drbg, p)) return p;
    }
  }

  /**
   * deriveRabinKeypair(wif, tag, bits=512) → {n, p, q}
   * Deterministic: the same (wif, tag) → byte-for-byte the same key.
   * tag — usually `gameId + ':' + seat` (unique per game+seat, since
   * checkpoint signatures are bound to a specific game).
   */
  async function deriveRabinKeypair(wif, tag, bits) {
    bits = bits || 512;
    const seedSrc = te.encode(String(wif) + ':durak_rabin:' + String(tag));
    const seed = await _sha256(seedSrc);
    const drbg = _mkDrbg(seed);
    let p, q;
    do { p = await _prime3mod4(drbg, bits / 2); q = await _prime3mod4(drbg, bits / 2); } while (p === q);
    return { n: p * q, p, q };
  }

  global.BitClawDurakRabinDerive = { deriveRabinKeypair };
})(typeof window !== 'undefined' ? window : globalThis);
