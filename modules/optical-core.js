/**
 * BitClaw v3 — Optical Core v1.0.0
 *
 * Кодек оптического канала «экран → камера». БЕЗ UI — только байты.
 * Экспонирует window.BitClawOpticalCore (идемпотентно, как map-core.js).
 *
 * Слои снизу вверх:
 *   1. protocol  — 20-байтный самоописывающийся заголовок кадра (апстрим, не тронут)
 *   2. fountain  — LT-фонтанные коды, robust soliton (апстрим, портировано 1:1)
 *   3. envelope  — BCO1: наш слой (kind, gzip, шифрование, sha256, подпись, ts)
 *   4. transport — выбор STATIC (один QR) / STREAM (фонтанный поток)
 *
 * Спека и обоснования: docs/plans/facebox-optical-transfer-analysis.md
 *   §4.2 конверт · §4.3 транспорты · §9.2 измерения размеров · §13.3 схемы
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * Слои 1–2 портированы из decimen-optical-transfer (shared/protocol.ts,
 * shared/fountain.ts), Copyright (c) bashalarmistalt, лицензия MIT.
 * https://github.com/bashalarmistalt/decimen-optical-transfer
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 * ─────────────────────────────────────────────────────────────────────────────
 */
(function () {
  'use strict';

  if (window.BitClawOpticalCore) return; // идемпотентно

  /* ══════════════════════════════════════════════════════════════════════════
   * СЛОЙ 1 — PROTOCOL (апстрим shared/protocol.ts, без изменений семантики)
   * ══════════════════════════════════════════════════════════════════════════ */

  const HEADER_LEN = 20;
  const MAGIC0 = 0xd1;
  const MAGIC1 = 0x0c;

  function packFrame(h, block) {
    const out = new Uint8Array(HEADER_LEN + block.length);
    const dv = new DataView(out.buffer);
    dv.setUint8(0, MAGIC0);
    dv.setUint8(1, MAGIC1);
    dv.setUint16(2, h.sessionId, true);
    dv.setUint32(4, h.seq, true);
    dv.setUint16(8, h.k, true);
    dv.setUint16(10, h.blockLen, true);
    dv.setUint32(12, h.totalLen, true);
    dv.setUint32(16, h.payloadFnv, true);
    out.set(block, HEADER_LEN);
    return out;
  }

  function parseFrame(bytes) {
    if (bytes.length <= HEADER_LEN) return null;
    if (bytes[0] !== MAGIC0 || bytes[1] !== MAGIC1) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const header = {
      sessionId: dv.getUint16(2, true),
      seq: dv.getUint32(4, true),
      k: dv.getUint16(8, true),
      blockLen: dv.getUint16(10, true),
      totalLen: dv.getUint32(12, true),
      payloadFnv: dv.getUint32(16, true),
    };
    if (!header.k || !header.blockLen || !header.totalLen) return null;
    if (bytes.length !== HEADER_LEN + header.blockLen) return null;
    return { header, block: bytes.subarray(HEADER_LEN) };
  }

  function fnv1a(bytes) {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  /** splitmix32 — детерминирован между JS-движками (только целочисленные операции). */
  function splitmix32(seed) {
    let s = seed | 0;
    return function () {
      s = (s + 0x9e3779b9) | 0;
      let t = s ^ (s >>> 16);
      t = Math.imul(t, 0x21f0aaad);
      t ^= t >>> 15;
      t = Math.imul(t, 0x735a2d97);
      t ^= t >>> 15;
      return t >>> 0;
    };
  }

  /* ══════════════════════════════════════════════════════════════════════════
   * СЛОЙ 2 — FOUNTAIN (апстрим shared/fountain.ts)
   *
   * ⚠️ НЕ ЗАМЕНЯТЬ dlog() НА Math.log. Math.log специфицирован как
   * implementation-approximated: V8 (отправитель) и JavaScriptCore (iPhone-
   * приёмник) могут разойтись на 1 ulp → распределения степеней разъедутся →
   * потоки молча рассинхронизируются. Это тотальный отказ без единого
   * сообщения об ошибке. dlog использует только точно специфицированные
   * IEEE-754 операции. Тест: OpticalCore._selfTest.determinismHash().
   * ══════════════════════════════════════════════════════════════════════════ */

  const LN2 = 0.6931471805599453;
  const SOLITON_C = 0.1;
  const SOLITON_DELTA = 0.5;

  /**
   * ⚠️ Апстримовая константа OVERHEAD_EST = 1.18 ЗАНИЖЕНА на всём нашем диапазоне
   * k. Замерено 200 прогонов на каждое k (2026-08-03):
   *
   *    k:      1     2     5     8    12    20    32    50    80   130   213   600
   *    mean: 1.00  1.28  1.51  1.58  1.58  1.54  1.47  1.41  1.37  1.32  1.27  1.20
   *    p90:  1.00  2.00  2.20  2.25  2.17  2.00  1.75  1.64  1.55  1.48  1.38  1.26
   *
   * Overhead НЕ монотонен: пик около k≈8–12, дальше убывает к асимптотике LT.
   * С константой 1.18 прогресс-бар упирается в 99% и «висит» — ровно тот UX-баг,
   * от которого апстрим предостерегает (он верно считает прогресс по кадрам, но
   * делит на неверное число). Ниже — таблица p90 с интерполяцией: бар движется
   * чуть медленнее реальности и прыгает в 100%, а не застревает.
   */
  const OVERHEAD_EST = 1.18;   // сохранено для совместимости с апстримовым API
  const OVERHEAD_P90 = [
    [1, 1.00], [2, 2.00], [3, 2.00], [5, 2.20], [8, 2.25], [12, 2.17],
    [20, 2.00], [32, 1.75], [50, 1.64], [80, 1.55], [130, 1.48],
    [213, 1.38], [350, 1.30], [600, 1.26],
  ];

  /** Ожидаемое число кадров до сборки при данном k (p90, лог-линейная интерполяция). */
  function estimateFrames(k) {
    if (k <= 1) return 1;
    const T = OVERHEAD_P90;
    if (k >= T[T.length - 1][0]) return Math.ceil(k * T[T.length - 1][1]);
    for (let i = 0; i < T.length - 1; i++) {
      const a = T[i], b = T[i + 1];
      if (k >= a[0] && k <= b[0]) {
        const f = (Math.log(k) - Math.log(a[0])) / (Math.log(b[0]) - Math.log(a[0]));
        return Math.ceil(k * (a[1] + (b[1] - a[1]) * f));
      }
    }
    return Math.ceil(k * 1.6);
  }

  /** Детерминированный натуральный логарифм: редукция диапазона + ряд atanh. */
  function dlog(x) {
    let e = 0;
    let m = x;
    while (m >= 1.5) { m /= 2; e++; }
    while (m < 0.75) { m *= 2; e--; }
    const z = (m - 1) / (m + 1);
    const z2 = z * z;
    let term = z;
    let sum = 0;
    for (let n = 1; n <= 21; n += 2) {
      sum += term / n;
      term *= z2;
    }
    return e * LN2 + 2 * sum;
  }

  function solitonCdf(k) {
    const cdf = new Float64Array(k);
    if (k === 1) { cdf[0] = 1; return cdf; }
    const R = Math.max(1, SOLITON_C * dlog(k / SOLITON_DELTA) * Math.sqrt(k));
    const spike = Math.min(k, Math.ceil(k / R));
    let total = 0;
    for (let d = 1; d <= k; d++) {
      const rho = d === 1 ? 1 / k : 1 / (d * (d - 1));
      let tau = 0;
      if (d < spike) tau = R / (d * k);
      else if (d === spike) tau = (R * Math.max(0, dlog(R / SOLITON_DELTA))) / k;
      total += rho + tau;
      cdf[d - 1] = total;
    }
    for (let i = 0; i < k; i++) cdf[i] = cdf[i] / total;
    cdf[k - 1] = 1;
    return cdf;
  }

  function frameSeed(sessionId, seq) {
    let h = (Math.imul(sessionId + 1, 0x9e3779b1) ^ (seq + 0x85ebca6b)) | 0;
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return (h ^ (h >>> 16)) | 0;
  }

  /** Индексы блоков, заXORенных в кадр seq — одинаковы на обоих концах. */
  function frameIndices(k, cdf, sessionId, seq) {
    const rnd = splitmix32(frameSeed(sessionId, seq));
    const u = rnd() * Math.pow(2, -32);
    let lo = 0, hi = k - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] >= u) hi = mid; else lo = mid + 1;
    }
    const d = Math.min(k, lo + 1);
    if (d > k >> 3) {
      const scratch = new Uint32Array(k);
      for (let i = 0; i < k; i++) scratch[i] = i;
      const out = new Array(d);
      for (let i = 0; i < d; i++) {
        const j = i + (rnd() % (k - i));
        const t = scratch[i]; scratch[i] = scratch[j]; scratch[j] = t;
        out[i] = scratch[i];
      }
      return out;
    }
    const set = new Set();
    while (set.size < d) set.add(rnd() % k);
    return Array.from(set);
  }

  function xorInto(dst, src) {
    for (let i = 0; i < dst.length; i++) dst[i] = (dst[i] ^ src[i]) >>> 0;
  }

  function LTEncoder(payload, blockLen, sessionId) {
    this.blockLen = blockLen;
    this.sessionId = sessionId;
    this.k = Math.max(1, Math.ceil(payload.length / blockLen));
    this.words = Math.ceil(blockLen / 4);
    this.blocks = new Uint32Array(this.k * this.words);
    const bytes = new Uint8Array(this.blocks.buffer);
    for (let b = 0; b < this.k; b++) {
      const src = payload.subarray(b * blockLen, Math.min((b + 1) * blockLen, payload.length));
      bytes.set(src, b * this.words * 4);
    }
    this.cdf = solitonCdf(this.k);
  }
  LTEncoder.prototype.encode = function (seq) {
    const idx = frameIndices(this.k, this.cdf, this.sessionId, seq);
    const out = new Uint32Array(this.words);
    for (let i = 0; i < idx.length; i++) {
      const off = idx[i] * this.words;
      for (let w = 0; w < this.words; w++) out[w] = (out[w] ^ this.blocks[off + w]) >>> 0;
    }
    return new Uint8Array(out.buffer, 0, this.blockLen);
  };

  function LTDecoder(k, blockLen, sessionId, totalLen) {
    this.k = k; this.blockLen = blockLen; this.sessionId = sessionId; this.totalLen = totalLen;
    this.words = Math.ceil(blockLen / 4);
    this.cdf = solitonCdf(k);
    this.solved = new Array(k).fill(null);
    this.byBlock = new Map();
    this.seen = new Set();
    this.solvedCount = 0;
    this.framesNew = 0;
    this.framesDup = 0;
  }
  Object.defineProperty(LTDecoder.prototype, 'isComplete', {
    get: function () { return this.solvedCount >= this.k; },
  });
  LTDecoder.prototype.addFrame = function (seq, block) {
    if (this.seen.has(seq)) { this.framesDup++; return; }
    this.seen.add(seq);
    this.framesNew++;
    if (this.isComplete) return;

    const idx = new Set(frameIndices(this.k, this.cdf, this.sessionId, seq));
    const words = new Uint32Array(this.words);
    new Uint8Array(words.buffer).set(block.subarray(0, this.blockLen));
    const list = Array.from(idx);
    for (let i = 0; i < list.length; i++) {
      const s = this.solved[list[i]];
      if (s) { xorInto(words, s); idx.delete(list[i]); }
    }
    if (idx.size === 0) return;                       // полностью избыточен
    if (idx.size === 1) { this._resolve(idx.values().next().value, words); return; }
    const pf = { idx: idx, words: words };
    idx.forEach(function (b) {
      let set = this.byBlock.get(b);
      if (!set) { set = new Set(); this.byBlock.set(b, set); }
      set.add(pf);
    }, this);
  };
  /**
   * Peeling-каскад. ВНИМАНИЕ для UX: каскад back-loaded — блоки решаются
   * хоккейной клюшкой в конце, тогда как кадры ПРИХОДЯТ линейно. Показывать
   * прогресс по framesNew, а не по solvedCount, иначе бар «стоит» и потом
   * телепортируется в 100%.
   */
  LTDecoder.prototype._resolve = function (b0, w0) {
    const queue = [[b0, w0]];
    while (queue.length) {
      const pair = queue.pop();
      const b = pair[0], w = pair[1];
      if (this.solved[b]) continue;
      this.solved[b] = w;
      this.solvedCount++;
      const waiting = this.byBlock.get(b);
      if (!waiting) continue;
      this.byBlock.delete(b);
      const self = this;
      waiting.forEach(function (pf) {
        xorInto(pf.words, w);
        pf.idx.delete(b);
        if (pf.idx.size === 1) {
          const r = pf.idx.values().next().value;
          const s = self.byBlock.get(r);
          if (s) s.delete(pf);
          if (!self.solved[r]) queue.push([r, pf.words]);
        }
      });
    }
  };
  LTDecoder.prototype.assemble = function () {
    if (!this.isComplete) return null;
    const out = new Uint8Array(this.totalLen);
    for (let b = 0; b < this.k; b++) {
      const start = b * this.blockLen;
      const len = Math.min(this.blockLen, this.totalLen - start);
      if (len > 0) out.set(new Uint8Array(this.solved[b].buffer, 0, len), start);
    }
    return out;
  };

  /* ══════════════════════════════════════════════════════════════════════════
   * СЛОЙ 3 — ENVELOPE BCO1 (наш; §4.2)
   *
   * offset size  поле
   *   0    4B    magic 'BCO1'
   *   4    1B    version
   *   5    1B    kind
   *   6    1B    flags   bit0 gzip · bit1 encrypted · bit2 signed · bit3 part-of-set
   *   7    1B    reserved
   *   8    8B    ts (unix ms) — в подписываемой области, против replay
   *  16   32B    sha256(WIRE-body) — того, что реально лежит в кадрах
   *  48    4B    bodyLen
   *  52   var    body
   *  --- если flags.signed ---
   *       33B    compressed pubkey УСТРОЙСТВА (не кошелька — см. §12.3)
   *        1B    sigLen
   *       var    DER ECDSA over sha256(header[0..52] ‖ body)
   *
   * ⚠️ ИНВАРИАНТ DOMAIN SEPARATION (§4.2): подписываемое сообщение ВСЕГДА
   * начинается с 'BCO1' и длиннее 32 байт. Это структурно исключает совпадение
   * с preimage'ем sighash транзакции (для коллизии конверт целиком должен был бы
   * равняться 32-байтному промежуточному хешу двойного sha256 — невозможно по
   * длине). НЕ УКОРАЧИВАТЬ заголовок ниже 33 байт и не убирать magic.
   * ══════════════════════════════════════════════════════════════════════════ */

  const ENV_MAGIC = [0x42, 0x43, 0x4f, 0x31]; // 'BCO1'
  const ENV_HEADER_LEN = 52;
  const ENV_VERSION = 1;

  const FLAG_GZIP = 1, FLAG_ENCRYPTED = 2, FLAG_SIGNED = 4, FLAG_PART = 8;

  // Реестр kind. MVP — три (§4.4); остальные добавляются по мере потребителя.
  const KIND = {
    'draft.unsigned': 1,
    'tx.signed': 2,
    'json.generic': 3,
    'device.pair': 4,
    'gift.claim': 5,        // optical-gift-transfer-plan.md §3 — bearer-cheque QR
    // зарезервировано под Фазу 5
    'mindmap.board': 16, 'profile.card': 17, 'contacts.book': 18,
    'outbox.batch': 19, 'dns.record': 20, 'file.raw': 21,
  };
  const KIND_NAME = {};
  Object.keys(KIND).forEach(function (n) { KIND_NAME[KIND[n]] = n; });

  // Политика подписи per-kind (§2.1). true = неподписанный конверт ОТКЛОНЯЕТСЯ.
  const SIGNATURE_REQUIRED = {
    'draft.unsigned': true,
    'device.pair': true,       // самоподпись доказывает владение ключом
    'tx.signed': false,        // транзакция самоаутентифицируется (§12.5)
    'json.generic': false,     // warn на приёмнике
    'gift.claim': false,       // G4 — незнакомец, ещё не спаренный, обязан суметь принять
  };

  // Порог staleness по kind, мс. null = не проверяем.
  const STALE_MS = {
    'draft.unsigned': 60 * 60 * 1000,   // 1 час
    'device.pair': 5 * 60 * 1000,       // 5 минут — спаривание живое действие
    'tx.signed': null,
    'json.generic': null,
    'gift.claim': null,        // G5 — источник истины — монета, а не часы
  };

  async function sha256(bytes) {
    const d = await crypto.subtle.digest('SHA-256', bytes);
    return new Uint8Array(d);
  }

  async function gzip(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    const cs = new CompressionStream('gzip');
    const w = cs.writable.getWriter();
    w.write(bytes); w.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  }

  async function gunzip(bytes) {
    const ds = new DecompressionStream('gzip');
    const w = ds.writable.getWriter();
    w.write(bytes); w.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  }

  function eqBytes(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
  }

  /**
   * Собрать конверт.
   * @param {string} kind   ключ из KIND
   * @param {Uint8Array} body  сырые данные (plaintext)
   * @param {object} opts   { gzip?:bool, encrypt?:fn(bytes)->bytes,
   *                          signer?:{pubkeyHex, sign(bytes)->derHex}, ts?:number }
   */
  async function packEnvelope(kind, body, opts) {
    opts = opts || {};
    if (!(kind in KIND)) throw new Error('optical: unknown kind ' + kind);
    let wire = body, flags = 0;

    if (opts.gzip !== false) {
      const gz = await gzip(body);
      // Сжимаем только если реально помогло — иначе тратим байты на заголовок gzip.
      if (gz && gz.length < body.length) { wire = gz; flags |= FLAG_GZIP; }
    }
    if (opts.encrypt) { wire = await opts.encrypt(wire); flags |= FLAG_ENCRYPTED; }

    const digest = await sha256(wire);       // ⚠️ над WIRE, не над plaintext (§4.2)
    const ts = opts.ts != null ? opts.ts : Date.now();

    const head = new Uint8Array(ENV_HEADER_LEN);
    head.set(ENV_MAGIC, 0);
    head[4] = ENV_VERSION;
    head[5] = KIND[kind];
    head[7] = 0;
    const dv = new DataView(head.buffer);
    dv.setFloat64(8, ts, true);              // ms как f64 — точно до 2^53
    head.set(digest, 16);
    dv.setUint32(48, wire.length, true);

    let sigPart = new Uint8Array(0);
    if (opts.signer) {
      flags |= FLAG_SIGNED;
      head[6] = flags;                       // подписываем ИТОГОВЫЕ флаги
      const preimage = new Uint8Array(ENV_HEADER_LEN + wire.length);
      preimage.set(head, 0); preimage.set(wire, ENV_HEADER_LEN);
      const der = await opts.signer.sign(await sha256(preimage));
      const derBytes = hexToBytes(der);
      const pub = hexToBytes(opts.signer.pubkeyHex);
      if (pub.length !== 33) throw new Error('optical: pubkey must be 33B compressed');
      sigPart = new Uint8Array(33 + 1 + derBytes.length);
      sigPart.set(pub, 0);
      sigPart[33] = derBytes.length;
      sigPart.set(derBytes, 34);
    } else {
      head[6] = flags;
    }

    const out = new Uint8Array(ENV_HEADER_LEN + wire.length + sigPart.length);
    out.set(head, 0);
    out.set(wire, ENV_HEADER_LEN);
    if (sigPart.length) out.set(sigPart, ENV_HEADER_LEN + wire.length);
    return out;
  }

  /**
   * Разобрать конверт. НЕ расшифровывает и НЕ проверяет подпись сам —
   * возвращает всё нужное, решение принимает вызывающий (см. verifyPolicy).
   */
  async function unpackEnvelope(bytes, opts) {
    opts = opts || {};
    if (bytes.length < ENV_HEADER_LEN) return { ok: false, error: 'too short' };
    for (let i = 0; i < 4; i++) if (bytes[i] !== ENV_MAGIC[i]) return { ok: false, error: 'bad magic' };
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = bytes[4];
    if (version !== ENV_VERSION) return { ok: false, error: 'unsupported envelope version ' + version };
    const kindByte = bytes[5];
    const kind = KIND_NAME[kindByte];
    if (!kind) return { ok: false, error: 'unknown kind ' + kindByte };
    const flags = bytes[6];
    const ts = dv.getFloat64(8, true);
    const digest = bytes.subarray(16, 48);
    const bodyLen = dv.getUint32(48, true);
    if (ENV_HEADER_LEN + bodyLen > bytes.length) return { ok: false, error: 'truncated body' };
    const wire = bytes.subarray(ENV_HEADER_LEN, ENV_HEADER_LEN + bodyLen);

    // Целостность — ДО расшифровки. Один смысл у одного поля (§4.2).
    if (!eqBytes(await sha256(wire), digest)) return { ok: false, error: 'sha256 mismatch' };

    let senderPubkeyHex = null, sigHex = null;
    if (flags & FLAG_SIGNED) {
      const off = ENV_HEADER_LEN + bodyLen;
      if (off + 34 > bytes.length) return { ok: false, error: 'truncated signature' };
      senderPubkeyHex = bytesToHex(bytes.subarray(off, off + 33));
      const sigLen = bytes[off + 33];
      if (off + 34 + sigLen > bytes.length) return { ok: false, error: 'truncated signature' };
      sigHex = bytesToHex(bytes.subarray(off + 34, off + 34 + sigLen));
    }

    // Preimage подписи — заголовок + wire, ровно как при упаковке.
    const preimage = new Uint8Array(ENV_HEADER_LEN + bodyLen);
    preimage.set(bytes.subarray(0, ENV_HEADER_LEN), 0);
    preimage.set(wire, ENV_HEADER_LEN);

    let body = wire;
    if (flags & FLAG_ENCRYPTED) {
      if (!opts.decrypt) return { ok: false, error: 'encrypted, no decryptor provided', kind: kind };
      try { body = await opts.decrypt(body); }
      catch (e) { return { ok: false, error: 'decrypt failed: ' + e.message, kind: kind }; }
    }
    if (flags & FLAG_GZIP) {
      try { body = await gunzip(body); }
      catch (e) { return { ok: false, error: 'gunzip failed: ' + e.message, kind: kind }; }
    }

    const staleAfter = STALE_MS[kind];
    const stale = staleAfter != null && Math.abs(Date.now() - ts) > staleAfter;

    return {
      ok: true, kind: kind, version: version, flags: flags, ts: ts, stale: stale,
      body: body, wire: wire, signed: !!(flags & FLAG_SIGNED),
      encrypted: !!(flags & FLAG_ENCRYPTED),
      senderPubkeyHex: senderPubkeyHex, sigHex: sigHex,
      sigPreimageHash: await sha256(preimage),
      signatureRequired: !!SIGNATURE_REQUIRED[kind],
    };
  }

  /**
   * Политика приёма (§2.1, §13.4). Возвращает {accept, reason}.
   * verifySig(pubkeyHex, sigHex, hashBytes) -> Promise<bool> — даёт вызывающий
   * (в shell это bc.util.sdk ECDSA); trusted — Set/массив доверенных pubkey hex.
   */
  async function verifyPolicy(env, opts) {
    opts = opts || {};
    if (!env.ok) return { accept: false, reason: env.error };
    if (env.signatureRequired && !env.signed) {
      return { accept: false, reason: 'kind ' + env.kind + ' requires an envelope signature' };
    }
    if (env.signed) {
      if (!opts.verifySig) return { accept: false, reason: 'no signature verifier provided' };
      const ok = await opts.verifySig(env.senderPubkeyHex, env.sigHex, env.sigPreimageHash);
      if (!ok) return { accept: false, reason: 'signature does not verify' };
      // Неизвестный отправитель отклоняется, а не предлагается к добавлению (§13.4).
      if (opts.trusted) {
        const set = opts.trusted instanceof Set ? opts.trusted : new Set(opts.trusted);
        if (!set.has(env.senderPubkeyHex)) {
          return { accept: false, reason: 'device is not in the trusted list',
                   unknownDevice: env.senderPubkeyHex, fingerprint: null };
        }
      }
    }
    if (env.stale) {
      // ⚠️ Формулировка не косметика (§15 F14): проверка идёт по |now − ts|, а
      // холодное устройство неделями лежит в авиарежиме — уплывший RTC даёт
      // отказ на ВСЕХ черновиках, и без подсказки про часы это выглядит как
      // необъяснимая поломка канала. Отдаём и величину расхождения, и флаг,
      // чтобы UI мог предложить путь дальше, а не только показать отказ.
      const driftSec = Math.round((Date.now() - env.ts) / 1000);
      const human = Math.abs(driftSec) >= 3600
        ? (driftSec / 3600).toFixed(1) + ' h'
        : Math.round(driftSec / 60) + ' min';
      return {
        accept: false, stale: true, driftSec,
        reason: 'envelope is stale: it is timestamped ' + human + ' away from this device\'s clock' +
                ' — check the clock on both devices (a cold device sitting in airplane mode can drift)',
      };
    }
    return { accept: true, reason: null };
  }

  /** Отпечаток ключа устройства для показа человеку (§13.4). */
  async function fingerprint(pubkeyHex) {
    const h = await sha256(hexToBytes(pubkeyHex));
    return Array.from(h.subarray(0, 8))
      .map(function (b) { return b.toString(16).padStart(2, '0'); })
      .join('').toUpperCase().replace(/(.{4})/g, '$1 ').trim();
  }

  /* ══════════════════════════════════════════════════════════════════════════
   * СЛОЙ 4 — TRANSPORT (§4.3): два яруса, без промежуточного LOOP
   * ══════════════════════════════════════════════════════════════════════════ */

  // Практический порог сканируемости, НЕ теоретическая ёмкость V40 (§1.8).
  // Требует эмпирической калибровки на реальном экране+камере.
  const STATIC_MAX_BYTES = 1400;
  const DEFAULT_FRAME_BYTES = 1465;   // ≈ QR V27 при ECC-L
  const MAX_FRAME_BYTES = 2953;       // V40, потолок byte-режима

  function chooseTransport(envelopeLen) {
    return envelopeLen <= STATIC_MAX_BYTES ? 'static' : 'stream';
  }

  /** Поток фонтанных кадров. next() отдаёт готовые байты кадра бесконечно. */
  function createStream(envelope, opts) {
    opts = opts || {};
    const frameBytes = Math.min(MAX_FRAME_BYTES, opts.frameBytes || DEFAULT_FRAME_BYTES);
    const blockLen = frameBytes - HEADER_LEN;
    // sessionId: crypto-random, 1..65535. Апстрим использовал Math.random и мог
    // выдать 0 (см. анализ §1.7); здесь исключено явно.
    let sessionId = opts.sessionId;
    if (!sessionId) {
      const r = new Uint16Array(1);
      crypto.getRandomValues(r);
      sessionId = (r[0] % 65535) + 1;
    }
    const enc = new LTEncoder(envelope, blockLen, sessionId);
    const header = {
      sessionId: sessionId, seq: 0, k: enc.k, blockLen: blockLen,
      totalLen: envelope.length, payloadFnv: fnv1a(envelope),
    };
    let seq = 0;
    return {
      sessionId: sessionId,
      k: enc.k,
      blockLen: blockLen,
      expectedFrames: estimateFrames(enc.k),
      next: function () {
        header.seq = seq;
        const f = packFrame(header, enc.encode(seq));
        seq++;
        return f;
      },
    };
  }

  /** Приёмник потока. Автосброс при смене sessionId (апстримовое свойство). */
  function createReceiver() {
    let dec = null, sessionId = 0, done = false, result = null, fnvOk = null;
    // §16 F18: смена sessionId на незавершённом приёме — принятое поведение
    // (§15.2 F8, "auto-reset"), но раньше это было НЕВИДИМО для вызывающего:
    // push() возвращал тот же true, что и на обычном кадре. resetCount/
    // lastResetSessionId — аддитивные поля, ничего в существующем контракте
    // push()/progress/done не меняют, только дают вызывающему увидеть, что
    // именно произошло (см. optical.js _onFrame).
    let resetCount = 0, lastResetSessionId = null;
    return {
      get progress() {
        if (done) return 1;
        if (!dec) return 0;
        return Math.min(0.99, dec.framesNew / estimateFrames(dec.k));
      },
      get expectedFrames() { return dec ? estimateFrames(dec.k) : 0; },
      get stats() {
        return dec ? { k: dec.k, framesNew: dec.framesNew, framesDup: dec.framesDup,
                       solved: dec.solvedCount, totalLen: dec.totalLen } : null;
      },
      get done() { return done; },
      get result() { return result; },
      get fnvOk() { return fnvOk; },
      get resetCount() { return resetCount; },
      get lastResetSessionId() { return lastResetSessionId; },
      reset: function () { dec = null; sessionId = 0; done = false; result = null; fnvOk = null; resetCount = 0; lastResetSessionId = null; },
      /** @param {Uint8Array} frameBytes сырые байты одного декодированного QR */
      push: function (frameBytes) {
        if (done) return false;
        const parsed = parseFrame(frameBytes);
        if (!parsed) return false;
        const h = parsed.header;
        if (!dec || sessionId !== h.sessionId) {
          if (dec) { resetCount++; lastResetSessionId = h.sessionId; }
          dec = new LTDecoder(h.k, h.blockLen, h.sessionId, h.totalLen);
          sessionId = h.sessionId;
        }
        dec.addFrame(h.seq, parsed.block);
        if (dec.isComplete) {
          result = dec.assemble();
          fnvOk = fnv1a(result) === h.payloadFnv;
          done = true;
        }
        return true;
      },
    };
  }

  /* ══════════════════════════════════════════════════════════════════════════
   * Утилиты и самотест
   * ══════════════════════════════════════════════════════════════════════════ */

  function hexToBytes(hex) {
    const s = String(hex || '').replace(/^0x/, '');
    const out = new Uint8Array(s.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }
  function bytesToHex(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
    return s;
  }

  /**
   * Кросс-движковый детерминизм (§13.5). Хеш ДОЛЖЕН совпадать на V8 и на
   * JavaScriptCore (iOS Safari). Расхождение = молчаливый тотальный отказ.
   * Золотой вектор фиксируется тестом в run-workflow-tests.mjs.
   */
  async function determinismHash() {
    const k = 64;
    const cdf = solitonCdf(k);
    const parts = [];
    for (let seq = 0; seq < 1000; seq++) parts.push(frameIndices(k, cdf, 1, seq).join(','));
    // отдельно фиксируем сам dlog — источник расхождения между движками
    const logs = [];
    for (let i = 1; i <= 64; i++) logs.push(dlog(i / 0.5).toString(17));
    const blob = new TextEncoder().encode(parts.join('|') + '#' + logs.join('|'));
    return bytesToHex(await sha256(blob));
  }

  /* ══════════════════════════════════════════════════════════════════════════
   * Экспорт
   * ══════════════════════════════════════════════════════════════════════════ */

  window.BitClawOpticalCore = {
    VERSION: '1.0.0',

    // конверт
    KIND: KIND, SIGNATURE_REQUIRED: SIGNATURE_REQUIRED, STALE_MS: STALE_MS,
    ENV_HEADER_LEN: ENV_HEADER_LEN,
    packEnvelope: packEnvelope,
    unpackEnvelope: unpackEnvelope,
    verifyPolicy: verifyPolicy,
    fingerprint: fingerprint,

    // транспорт
    STATIC_MAX_BYTES: STATIC_MAX_BYTES,
    DEFAULT_FRAME_BYTES: DEFAULT_FRAME_BYTES,
    MAX_FRAME_BYTES: MAX_FRAME_BYTES,
    chooseTransport: chooseTransport,
    createStream: createStream,
    createReceiver: createReceiver,

    // низкий уровень (для тестов и продвинутых сценариев)
    _protocol: { HEADER_LEN: HEADER_LEN, packFrame: packFrame, parseFrame: parseFrame, fnv1a: fnv1a, splitmix32: splitmix32 },
    estimateFrames: estimateFrames,
    _fountain: { dlog: dlog, solitonCdf: solitonCdf, frameIndices: frameIndices, LTEncoder: LTEncoder, LTDecoder: LTDecoder, OVERHEAD_EST: OVERHEAD_EST, OVERHEAD_P90: OVERHEAD_P90 },
    _util: { hexToBytes: hexToBytes, bytesToHex: bytesToHex, sha256: sha256, gzip: gzip, gunzip: gunzip },
    _selfTest: { determinismHash: determinismHash },
  };

  // Регистрируем заглушку, чтобы shell._loadModule() кешировал загрузку
  // (map-core этого не делает и перезагружается при каждом обращении).
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  if (!window.BitClawV2Modules['optical-core']) {
    window.BitClawV2Modules['optical-core'] = {
      meta: {
        title: 'Optical Core', icon: '📡', version: '1.0.0', headless: true,
        description: 'Optical channel codec: fountain codes + BCO1 envelope. Headless.',
      },
      mount: function () {},
      unmount: function () {},
    };
  }
})();
