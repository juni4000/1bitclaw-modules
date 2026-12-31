/**
 * BitClaw v3 — Optical Transfer Hub (UI) v1.0.0
 *
 * Вкладки: SEND · RECEIVE · SIGN · PAIR · LOG · FACE ID
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ПОЧЕМУ ЭТО ОТДЕЛЬНЫЙ МОДУЛЬ, А НЕ ПЕРЕПИСАННЫЙ facebox.js
 *
 * План (§4.5) требовал перенести старый FaceBox «байт-в-байт». Самый надёжный
 * способ выполнить это требование — НЕ ТРОГАТЬ facebox.js ВООБЩЕ. Вкладка
 * FACE ID лениво грузит его через _loadModule('facebox') и монтирует в свой
 * под-контейнер. Ноль правок в 2242 строках работающего кода, ноль риска
 * регрессии.
 *
 * Побочно этим же решается Фаза 3a: MediaPipe (3.6 MB) грузится только когда
 * пользователь реально открыл FACE ID, потому что до этого facebox.js даже не
 * скачан. Отдельный рефакторинг _loadDeps() не нужен.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * D6 — ВЛАДЕНИЕ КАМЕРОЙ (§13.2). Камерой владеет ровно один потребитель.
 * `_cam.generation` инкрементируется на каждый acquire/release; все rVFC/rAF
 * циклы сверяют своё поколение и молча умирают при расхождении. Без этого
 * каждое переключение вкладки оставляет зомби-цикл захвата (грабля апстрима,
 * §1.5), а у нас потребителей два — приём и MediaPipe.
 *
 * Дока: docs/plans/facebox-optical-transfer-analysis.md
 */
(function () {
  'use strict';

  const MOD = 'optical';
  let _root = null, _ctx = null, _bc = null;
  let _tab = 'send';
  let _unsubs = [];
  let _log = [];
  /* Заявка на спаривание, принятая, но ЕЩЁ НЕ подтверждённая. Живёт только в
   * памяти вкладки: доверие переживать перезагрузку не должно, пока его не
   * подтвердили руками на PAIR (§13.4, §15 F10). */
  let _pending = null;
  /* §16 F19: сколько неудачных приёмов случилось, пока вкладка LOG не была
   * открыта. Многие не знают, что отклонённая передача вообще попадает в
   * лог — счётчик на кнопке вкладки делает его заметным без необходимости
   * знать, куда смотреть. */
  let _unseenLog = 0;
  const LOG_KEY = 'bc_v3_optical_log';
  const LOG_MAX = 50;

  /* ── GIFT — optical-gift-transfer-plan.md ────────────────────────────────
   * Bearer cheque: a coin at a derived `:gift:<index>` address, tracked by
   * the state-coin pattern (G3, unspent ⟺ unclaimed — same as bc.hosts
   * liveness-coins/bookstore state-coins). `_gifts` is a CACHE, not the
   * source of truth — the chain is (§8), recoverable by gap-limit scan. */
  const GIFTS_KEY = 'bc_v3_optical_gifts';
  const GIFT_GAP_LIMIT = 20;
  let _gifts = [];
  /* Claim payload received via RECEIVE, awaiting verify+claim on the GIFT
   * tab — same "pending, not yet acted on" shape as _pending above, just for
   * a different kind. */
  let _claim = null; // { payload, verified: null|{state,...}, checking }
  const _giftWatchArmed = new Set(); // bc.ws.watchAnchor has no unwatch (§4.4)
  const STICKY_MS = 2500; // §16 F18: сколько держать предупреждение о сбросе сессии, не давая кадрам с камеры его затереть

  /* §16: скорость/плотность потока — раньше жёстко зашита (FPS=12,
   * frameBytes=DEFAULT_FRAME_BYTES=1465), обе уже принимались ядром
   * (createStream(env, opts).frameBytes; bc.optical.send() прозрачно
   * прокидывает opts дальше), просто не были выведены в UI. На плохой камере
   * плотный QR на 12 FPS даёт систематический ❌ frame checksum mismatch —
   * decoder «собирает» полную, но побитую передачу. Три пресета сразу крутят
   * оба рычага, а не отдельно. */
  const SPEED_KEY = 'bc_v3_optical_speed';
  const SPEED_PRESETS = {
    reliable: { label: '🐢 Reliable', frameBytes: 700, fps: 6 },
    normal:   { label: '🚶 Normal',   frameBytes: 1465, fps: 12 },
    fast:     { label: '🐇 Fast',     frameBytes: 2953, fps: 18 },
  };
  function _speedId() {
    const v = _bc.store.get(SPEED_KEY);
    return SPEED_PRESETS[v] ? v : 'normal';
  }
  function _speed() { return SPEED_PRESETS[_speedId()]; }

  /* Экранирование ЛЮБОЙ внешней строки перед innerHTML (§15 F2 ревью).
   * Внешние здесь: record из принятого черновика, имя устройства из pair-QR,
   * kind/reason в логе, label черновика, сообщения ошибок. Экран холодной
   * подписи обязан показывать правду — инъекция разметки в него равна подмене
   * того, что пользователь подписывает (§2.2), а в eval-архитектуре ведёт и к
   * краже WIF. Поэтому экранируем не выборочно, а всё нелокальное. */
  const _esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ── Native-popup sweep — alert()/confirm()/prompt() are blocking native
   * dialogs: they freeze the whole tab (including any camera capture/rVFC
   * loop this module owns, D6) until dismissed, and are invisible to
   * browser-automation tooling. Non-blocking DOM equivalents below, anchored
   * inside #v3 so this module's own hex palette (#0d1117/#161b22 bg,
   * #30363d border, #e6edf3 text, #58a6ff accent, #f85149 danger) applies,
   * with a body fallback if #v3 isn't mounted yet — same pattern as the
   * taskboard.js/book-store.js sweeps. */
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('opt-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'opt-toast-box';
        box.style.cssText = 'position:fixed;bottom:70px;right:16px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        (document.getElementById('v3') || document.body).appendChild(box);
      }
      const el = document.createElement('div');
      el.style.cssText = 'background:#161b22;border:1px solid #30363d;color:#e6edf3;border-radius:8px;padding:10px 14px;font-size:12px;max-width:320px;white-space:pre-wrap;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.4);pointer-events:auto;';
      el.textContent = msg;
      box.appendChild(el);
      setTimeout(() => {
        el.style.transition = 'opacity .3s';
        el.style.opacity = '0';
        setTimeout(() => el.remove(), 300);
      }, ms || 4500);
    } catch {}
  }
  // BUG #16 fix: both _confirmAsync and _promptAsync build+append a brand new
  // full-screen overlay on every call with no check for one already open —
  // a quick double-click (or two different buttons that both trigger a
  // prompt) stacks multiple overlapping dialogs. Found live 2026-08-30:
  // clicking "Text / JSON" twice in a row left 2 stacked "Text or JSON to
  // send:" dialogs in the DOM simultaneously. _dialogOpen is a simple
  // re-entrancy guard shared by both helpers below.
  let _dialogOpen = false;
  function _confirmAsync(msg) {
    if (_dialogOpen) return Promise.resolve(false);
    _dialogOpen = true;
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:#161b22;border:1px solid #30363d;border-radius:10px;padding:20px;max-width:440px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:#e6edf3;white-space:pre-wrap;margin-bottom:14px;line-height:1.5">${_esc(msg)}</div>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="opt-confirm-cancel" style="background:transparent;border:1px solid #30363d;color:#8b949e;font:inherit;font-size:12px;padding:6px 14px;cursor:pointer;border-radius:4px">Cancel</button>
              <button id="opt-confirm-ok" style="background:rgba(88,166,255,.14);border:1px solid rgba(88,166,255,.4);color:#58a6ff;font:inherit;font-size:12px;padding:6px 14px;cursor:pointer;border-radius:4px;font-weight:600">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        let settled = false;
        const done = (val) => {
          if (settled) return;
          settled = true;
          document.removeEventListener('keydown', keyHandler);
          overlay.remove();
          _dialogOpen = false;
          resolve(val);
        };
        const keyHandler = (e) => {
          if (e.key === 'Escape') done(false);
          else if (e.key === 'Enter') done(true);
        };
        overlay.querySelector('#opt-confirm-ok').onclick = () => done(true);
        overlay.querySelector('#opt-confirm-cancel').onclick = () => done(false);
        overlay.addEventListener('mousedown', e => { if (e.target === overlay) done(false); });
        document.addEventListener('keydown', keyHandler);
        setTimeout(() => overlay.querySelector('#opt-confirm-ok').focus(), 0);
      } catch { _dialogOpen = false; resolve(false); }
    });
  }
  function _promptAsync(msg, def) {
    if (_dialogOpen) return Promise.resolve(null);
    _dialogOpen = true;
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:#161b22;border:1px solid #30363d;border-radius:10px;padding:20px;max-width:440px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:#e6edf3;white-space:pre-wrap;margin-bottom:12px;line-height:1.5">${_esc(msg)}</div>
            <input id="opt-prompt-input" style="width:100%;box-sizing:border-box;margin-bottom:14px;background:#0d1117;border:1px solid #30363d;color:#e6edf3;font:inherit;font-size:12px;padding:6px 10px;border-radius:4px"/>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="opt-prompt-cancel" style="background:transparent;border:1px solid #30363d;color:#8b949e;font:inherit;font-size:12px;padding:6px 14px;cursor:pointer;border-radius:4px">Cancel</button>
              <button id="opt-prompt-ok" style="background:rgba(88,166,255,.14);border:1px solid rgba(88,166,255,.4);color:#58a6ff;font:inherit;font-size:12px;padding:6px 14px;cursor:pointer;border-radius:4px;font-weight:600">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const input = overlay.querySelector('#opt-prompt-input');
        input.value = def || '';
        input.focus(); input.select();
        const cleanup = (val) => { overlay.remove(); _dialogOpen = false; resolve(val); };
        overlay.querySelector('#opt-prompt-ok').onclick = () => cleanup(input.value);
        overlay.querySelector('#opt-prompt-cancel').onclick = () => cleanup(null);
        overlay.addEventListener('mousedown', e => { if (e.target === overlay) cleanup(null); });
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') cleanup(input.value);
          if (e.key === 'Escape') cleanup(null);
        });
      } catch { _dialogOpen = false; resolve(null); }
    });
  }

  /* ── Владение камерой (D6) ──────────────────────────────────────────────── */
  const _cam = {
    stream: null, owner: null, generation: 0,
    async acquire(who, constraints) {
      if (_cam.owner === who && _cam.stream) return _cam.stream;
      _cam.release(_cam.owner);
      _cam.generation++;
      const gen = _cam.generation;
      const s = await navigator.mediaDevices.getUserMedia(constraints);
      if (gen !== _cam.generation) { s.getTracks().forEach(t => t.stop()); throw new Error('camera taken over'); }
      _cam.stream = s; _cam.owner = who;
      return s;
    },
    release(who) {
      if (who && _cam.owner !== who) return;      // владелец уже сменился — no-op
      if (_cam.stream) { try { _cam.stream.getTracks().forEach(t => t.stop()); } catch {} }
      _cam.stream = null; _cam.owner = null; _cam.generation++;
    },
    get gen() { return _cam.generation; },
  };

  /* ── Вендорные зависимости — ТОЛЬКО same-origin (§3.6.1) ─────────────────
   * @cold-path-start
   * Ничего отсюда не должно уезжать на CDN: холодное устройство работает в
   * режиме полёта, а sw.js кэширует только same-origin. Гейт
   * check-optical-offline.mjs следит за этим автоматически.
   */
  const VENDOR = {
    qrcode: '/vendor/optical/qrcode.iife.js',
    zxing: '/vendor/optical/zxing-reader.iife.js',
    wasm: '/vendor/optical/zxing_reader.wasm',
  };

  function _loadScript(src) {
    return new Promise((res, rej) => {
      if (document.querySelector('script[data-opt="' + src + '"]')) return res();
      const s = document.createElement('script');
      s.src = src; s.dataset.opt = src;
      s.onload = () => res(); s.onerror = () => rej(new Error('failed to load ' + src));
      document.head.appendChild(s);
    });
  }

  async function _qrlib() {
    if (!window.QRCodeLib) await _loadScript(VENDOR.qrcode);
    if (!window.QRCodeLib) throw new Error('QRCodeLib unavailable');
    return window.QRCodeLib;
  }

  /** zxing грузится ЛЕНИВО — только для приёма потока. Статический QR без него. */
  async function _zxing() {
    if (!window.ZXingWASM) await _loadScript(VENDOR.zxing);
    if (!window.ZXingWASM) throw new Error('ZXingWASM unavailable');
    if (!_zxing._ready) {
      window.ZXingWASM.prepareZXingModule({
        overrides: { locateFile: (p) => (p.endsWith('.wasm') ? VENDOR.wasm : p) },
      });
      _zxing._ready = true;
    }
    return window.ZXingWASM;
  }
  /* @cold-path-end */

  /* ── Рендер QR на canvas ────────────────────────────────────────────────── */
  async function _drawQR(canvas, bytes, opts) {
    const Q = await _qrlib();
    opts = opts || {};
    const qr = Q.create([{ data: bytes, mode: 'byte' }], {
      errorCorrectionLevel: opts.ecc || 'L',
      version: opts.version,
      maskPattern: 4,          // фиксируем: пропускает 8-вариантную оценку масок, ~4× быстрее
    });
    const MARGIN = 4;
    const size = qr.modules.size, total = size + 2 * MARGIN;
    const dpr = window.devicePixelRatio || 1;
    const budget = Math.min(opts.px || 420, 0.92 * Math.min(window.innerWidth, window.innerHeight));
    const scale = Math.max(1, Math.floor((budget * dpr) / total));
    canvas.width = total * scale; canvas.height = total * scale;
    canvas.style.width = ((total * scale) / dpr) + 'px';
    canvas.style.height = ((total * scale) / dpr) + 'px';
    const img = new ImageData(total, total);
    const px = new Uint32Array(img.data.buffer);
    px.fill(0xffffffff);
    const data = qr.modules.data;
    for (let y = 0; y < size; y++) {
      const row = (y + MARGIN) * total + MARGIN, src = y * size;
      for (let x = 0; x < size; x++) if (data[src + x]) px[row + x] = 0xff000000;
    }
    const stage = document.createElement('canvas');
    stage.width = total; stage.height = total;
    stage.getContext('2d').putImageData(img, 0, 0);
    const c = canvas.getContext('2d');
    c.imageSmoothingEnabled = false;
    c.drawImage(stage, 0, 0, canvas.width, canvas.height);
    return { version: qr.version, modules: size };
  }

  /* ── Журнал передач ─────────────────────────────────────────────────────── */
  function _logAdd(entry) {
    _log.unshift(Object.assign({ ts: Date.now() }, entry));
    if (_log.length > LOG_MAX) _log.length = LOG_MAX;
    try { _bc.store.setJSON(LOG_KEY, _log); } catch {}
    if (entry.dir === 'in' && !entry.ok && _tab !== 'log') _unseenLog++;
    if (_tab === 'log') _render();
  }

  /* ── Приём: камера → zxing → конверт ────────────────────────────────────── */
  const _rx = { active: false, receiver: null, workers: 0, frames: 0, lastErr: null, stickyUntil: 0 };

  async function _startReceive(videoEl, statusFn) {
    const OC = await _bc.optical.preload().then(() => window.BitClawOpticalCore);
    const Z = await _zxing();
    const stream = await _cam.acquire('receive', {
      audio: false,
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } },
    });
    const gen = _cam.gen;
    videoEl.srcObject = stream;
    await videoEl.play().catch(() => {});
    _rx.active = true; _rx.frames = 0; _rx.stickyUntil = 0;
    _rx.receiver = await _bc.optical.receiver();

    const grab = document.createElement('canvas');
    let busy = false;

    const tick = async () => {
      // счётчик поколений: цикл умирает, если камеру забрали (D6)
      if (!_rx.active || gen !== _cam.gen) return;
      const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
      if (vw && vh && !busy) {
        busy = true;
        try {
          if (grab.width !== vw) { grab.width = vw; grab.height = vh; }
          const g = grab.getContext('2d', { willReadFrequently: true });
          g.drawImage(videoEl, 0, 0);
          const img = g.getImageData(0, 0, vw, vh);
          const res = await Z.readBarcodes(img, { formats: ['QRCode'], maxNumberOfSymbols: 1 });
          const hit = res.find(r => r.isValid && r.bytes && r.bytes.length);
          if (hit && gen === _cam.gen) await _onFrame(new Uint8Array(hit.bytes), statusFn, OC);
        } catch (e) { _rx.lastErr = e.message; }
        busy = false;
      }
      if (videoEl.requestVideoFrameCallback) videoEl.requestVideoFrameCallback(tick);
      else requestAnimationFrame(tick);
    };
    tick();
    try { await navigator.wakeLock?.request('screen'); } catch {}
  }

  async function _onFrame(bytes, statusFn, OC) {
    _rx.frames++;
    // Статический конверт приходит целиком одним кодом — узнаём по magic 'BCO1'.
    if (bytes.length > 4 && bytes[0] === 0x42 && bytes[1] === 0x43 && bytes[2] === 0x4f && bytes[3] === 0x31) {
      await _deliver(bytes, statusFn);
      return;
    }
    // Иначе — кадр фонтанного потока.
    const r = _rx.receiver;
    if (!r) return;
    // §16 F18: смена sessionId посреди приёма молча сбрасывает прогресс к
    // нулю (§15.2 F8 — принятое поведение), но раньше это было НИЧЕМ не
    // видно: push() возвращает true что на обычном кадре, что на сбросе, а
    // следующий же кадр с камеры (десятки в секунду) тут же затирал бы любое
    // предупреждение. Ловим сброс явно и держим сообщение STICKY_MS —
    // достаточно, чтобы прочитать, не мешая продолжению приёма.
    const resetsBefore = r.resetCount, progressBefore = r.progress;
    if (!r.push(bytes)) return;
    if (r.resetCount > resetsBefore) {
      statusFn(`⚠ new sender/session detected mid-scan (was ${Math.round(progressBefore * 100)}%) — restarting`);
      _rx.stickyUntil = Date.now() + STICKY_MS;
      return;
    }
    if (Date.now() < _rx.stickyUntil) return; // не затирать предупреждение раньше срока
    statusFn(`stream: ${r.stats?.framesNew || 0}/${r.expectedFrames || '?'} frames (${Math.round(r.progress * 100)}%)`);
    if (r.done) {
      if (!r.fnvOk) { statusFn('❌ frame checksum mismatch'); _stopReceive(); return; }
      await _deliver(r.result, statusFn);
      // §16 F19: раньше здесь БЕЗУСЛОВНО заводился новый receiver, даже когда
      // _deliver() ниже отклонил конверт (например «device is not in the
      // trusted list»). Камера при этом не останавливалась — тот же
      // анимированный поток от отправителя (он крутит его дальше) тут же
      // собирался заново, снова отклонялся, снова заводился новый receiver —
      // молчаливый бесконечный цикл «дошло до 100% → отклонено → сначала»,
      // в котором сообщение об отказе никто не успевал прочитать. Теперь
      // _deliver() сама останавливает приём на ЛЮБОМ исходе (успех или отказ,
      // см. ниже) — новый receiver заводить незачем.
    }
  }

  async function _deliver(envelopeBytes, statusFn) {
    const res = await _bc.optical.ingest(envelopeBytes);
    if (!res.accepted) {
      statusFn('❌ ' + res.reason);
      _logAdd({ dir: 'in', ok: false, reason: res.reason, kind: res.env?.kind || '?', size: envelopeBytes.length });
      // Неизвестное устройство — подсказываем маршрут, но НЕ добавляем само (§13.4).
      // ⚠️ Проверяем СТРУКТУРНЫЙ флаг, а не текст: reason локализуется, и
      // прежняя проверка по русской подстроке перестала срабатывать сразу
      // после перевода UI на английский (§15 F5).
      if (res.policy?.unknownDevice) statusFn('❌ ' + res.reason + ' → add it on the PAIR tab');
      // §16 F19: раньше приём молча продолжался (см. комментарий в _onFrame) —
      // отказ теперь останавливает камеру, как и успех, чтобы сообщение
      // осталось на экране, а не потерялось в бесконечном повторе.
      _stopReceive();
      _render();
      return;
    }
    statusFn(`✅ received: ${res.env.kind}, ${res.env.body.length} B${res.delivered ? '' : ' (no handler)'}`);
    _logAdd({ dir: 'in', ok: true, kind: res.env.kind, size: res.env.body.length, from: res.env.senderPubkeyHex });
    _stopReceive();
    _render();
  }

  function _stopReceive() {
    _rx.active = false;
    _cam.release('receive');
  }

  /* ── Вкладка SIGN — холодная подпись ────────────────────────────────────── */
  const _sign = { composed: null, described: null, signedHex: null };

  /* Что горячая сторона ОТПРАВЛЯЛА на подпись (§15 F3 ревью).
   * §12.5 снял обязательную подпись конверта с `tx.signed` с обоснованием
   * «HOT проверяет транзакцию по существу — совпадает ли с тем, что он
   * отправлял». Без этой сверки открытая вкладка RECEIVE — публичный
   * broadcast-relay: любой экран в поле зрения камеры заставляет устройство
   * бродкастнуть произвольную валидную транзакцию. Компенсирующий контроль
   * должен существовать в коде, а не только в обосновании. */
  const SENT_KEY = 'bc_v3_optical_awaiting_sig';
  const SENT_TTL = 30 * 60 * 1000;   // тот же горизонт, что у резерва UTXO (§3.3)
  const SENT_MAX = 8;

  /* §17 A5: раньше здесь лежал ОДИН слот. Отправка второго черновика на
   * подпись затирала первый — и когда первый возвращался подписанным,
   * пользователь получал «⚠ does NOT match the draft this device sent out»
   * на СВОЮ ЖЕ транзакцию. Теперь список: несколько черновиков могут ждать
   * подписи одновременно, каждый со своим draftId. */
  function _sentList() {
    let raw = null;
    try { raw = _bc.store.getJSON(SENT_KEY, null); } catch {}
    // Миграция со старого одиночного формата {ts,label,outs} — без потери.
    const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.outs) ? [raw] : []);
    const now = Date.now();
    return arr.filter(r => r && Array.isArray(r.outs) && now - (r.ts || 0) <= SENT_TTL);
  }
  function _sentSave(list) {
    try { _bc.store.setJSON(SENT_KEY, list.slice(0, SENT_MAX)); } catch {}
  }

  function _rememberSent(composed, d) {
    try {
      const outs = (_bc.bsv.describeComposed(composed, _bc.wallet?.getAddress?.() || null).outputs || [])
        .map(o => ({
          vout: o.vout, satoshis: o.satoshis, address: o.address, isOpReturn: o.isOpReturn,
          // §17 A9: содержимое OP_RETURN тоже запоминаем — без него
          // компенсирующий контроль §12.5 сверял всё, КРОМЕ того, что
          // реально пишется в цепь.
          record: o.isOpReturn ? String(o.record == null ? '' : o.record) : null,
        }));
      // draftId (§17 A3) — чтобы после бродкаста закрыть черновик в Outbox.
      const list = _sentList().filter(r => !d.id || r.draftId !== d.id);
      list.unshift({ ts: Date.now(), draftId: d.id || null, label: d.label || d.id || '', outs });
      _sentSave(list);
    } catch (e) { console.warn('[optical] remember sent', e); }
  }

  const _short = s => { const t = String(s == null ? '' : s); return t.length > 40 ? t.slice(0, 40) + '…' : t; };

  /** Расхождение между отправленным и полученным набором выходов, или null. */
  function _diffOutputs(a, b) {
    if (a.length !== b.length) return `output count differs: sent ${a.length}, received ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      if (a[i].satoshis !== b[i].satoshis || a[i].isOpReturn !== b[i].isOpReturn ||
          (a[i].address || null) !== (b[i].address || null)) {
        return `output #${i} differs — sent ${a[i].address || 'OP_RETURN'} / ${a[i].satoshis} sat, ` +
               `received ${b[i].address || 'OP_RETURN'} / ${b[i].satoshis} sat`;
      }
      if (a[i].isOpReturn && a[i].record != null) {
        const got = b[i].record == null ? '' : String(b[i].record);
        if (String(a[i].record) !== got) {
          return `output #${i}: the OP_RETURN payload was changed — sent «${_short(a[i].record)}», received «${_short(got)}»`;
        }
      }
    }
    return null;
  }

  /** Сверка входящей подписанной tx с тем, что мы отправляли. */
  function _matchSent(signedHex) {
    const list = _sentList();
    if (!list.length) {
      return { known: false, match: false,
               reason: 'this device has no draft awaiting signature (none was sent, or the 30-minute window expired)' };
    }
    let got;
    try { got = _bc.bsv.describeComposed({ txHex: signedHex, inputs: [] }, _bc.wallet?.getAddress?.() || null); }
    catch (e) { return { known: true, match: false, reason: 'could not parse the transaction: ' + e.message }; }
    const b = got.outputs || [];
    const misses = [];
    for (const rec of list) {
      const why = _diffOutputs(rec.outs, b);
      if (!why) return { known: true, match: true, got, label: rec.label, draftId: rec.draftId };
      misses.push({ label: rec.label, why });
    }
    return {
      known: true, match: false, got,
      reason: misses.length === 1
        ? misses[0].why
        : `none of the ${misses.length} drafts awaiting signature match — ` +
          misses.map(m => `«${m.label}»: ${m.why}`).join(' · '),
    };
  }

  function _clearSent(draftId) {
    if (!draftId) { try { _bc.store.setJSON(SENT_KEY, []); } catch {} return; }
    _sentSave(_sentList().filter(r => r.draftId !== draftId));
  }

  async function _describeIncomingDraft(bodyBytes) {
    const composed = JSON.parse(new TextDecoder().decode(bodyBytes));
    const myAddr = _bc.wallet?.getAddress?.() || null;
    _sign.composed = composed;
    _sign.described = _bc.bsv.describeComposed(composed, myAddr);
    _sign.signedHex = null;
    _tab = 'sign';
    _render();
  }

  async function _doSign() {
    const wif = _bc.wallet?.getWif?.();
    if (!wif) { _toast('WIF mode required: signing uses the local key'); return; }
    try {
      _sign.signedHex = await _bc.bsv.signComposed(_sign.composed, wif);
      _logAdd({ dir: 'sign', ok: true, kind: 'tx.signed', size: _sign.signedHex.length / 2 });
      _render();
    } catch (e) { _toast('Signing failed: ' + e.message); }
  }

  /* ── UI ─────────────────────────────────────────────────────────────────── */
  const TABS = [
    ['send', '📤 SEND'], ['receive', '📥 RECEIVE'], ['sign', '✍️ SIGN'],
    ['pair', '🔗 PAIR'], ['gift', '🎁 GIFT'], ['log', '📜 LOG'], ['faceid', '👁 FACE ID'],
  ];

  const CSS = `
#opt{font-family:'JetBrains Mono',ui-monospace,Menlo,monospace;color:#e6edf3;padding:12px;max-width:900px;margin:0 auto}
#opt-tabs{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:14px}
.opt-tab{background:transparent;border:1px solid #30363d;color:#8b949e;font:inherit;font-size:11px;padding:6px 12px;cursor:pointer;border-radius:4px}
.opt-tab.on{border-color:#58a6ff;color:#58a6ff;background:rgba(88,166,255,.1)}
.opt-speed{background:transparent;border:1px solid #30363d;color:#8b949e;font:inherit;font-size:11px;padding:5px 10px;cursor:pointer;border-radius:4px;margin:2px}
.opt-speed.on{border-color:#58a6ff;color:#58a6ff;background:rgba(88,166,255,.1)}
.opt-badge{display:inline-block;margin-left:5px;background:#f85149;color:#fff;font-size:9px;font-weight:700;line-height:1;padding:2px 5px;border-radius:8px}
#opt-body{min-height:340px}
.opt-card{border:1px solid #30363d;border-radius:6px;padding:14px;margin-bottom:12px;background:rgba(255,255,255,.02)}
.opt-btn{background:rgba(88,166,255,.14);border:1px solid rgba(88,166,255,.4);color:#58a6ff;font:inherit;font-size:12px;padding:8px 16px;cursor:pointer;border-radius:4px;margin:4px 4px 4px 0}
.opt-btn:hover{background:rgba(88,166,255,.24)}
.opt-btn.danger{background:rgba(248,81,73,.14);border-color:rgba(248,81,73,.4);color:#f85149}
.opt-btn.go{background:rgba(63,185,80,.16);border-color:rgba(63,185,80,.45);color:#7ee787}
.opt-muted{color:#8b949e;font-size:11px;line-height:1.6}
.opt-warn{color:#f0a500;font-size:11px;border-left:2px solid #f0a500;padding-left:8px;margin:6px 0}
.opt-bad{color:#f85149}
.opt-good{color:#7ee787}
#opt-qr{display:block;margin:10px auto;image-rendering:pixelated;background:#fff;border-radius:4px}
#opt-video{width:100%;max-width:420px;border-radius:6px;background:#000;display:block;margin:8px auto}
.opt-row{display:flex;justify-content:space-between;gap:10px;padding:5px 0;border-bottom:1px solid #21262d;font-size:11px}
.opt-mono{font-size:10px;color:#8b949e;word-break:break-all}
.opt-fp{letter-spacing:1px;color:#58a6ff;font-size:13px}
#opt-faceid-host{min-height:300px}
`;

  function _render() {
    if (!_root) return;
    const dev = _bc.device;
    _root.innerHTML = `<style>${CSS}</style><div id="opt">
      ${_roleBanner()}
      <div id="opt-tabs">${TABS.map(([k, l]) =>
        `<button class="opt-tab${_tab === k ? ' on' : ''}" data-tab="${k}">${l}${k === 'log' && _unseenLog
          ? `<span class="opt-badge">${_unseenLog > 9 ? '9+' : _unseenLog}</span>` : ''}</button>`).join('')}</div>
      <div id="opt-body">${_view()}</div>
    </div>`;
    _root.querySelectorAll('.opt-tab').forEach(b =>
      b.onclick = () => _switchTab(b.dataset.tab));
    _bind();
  }

  /**
   * Роль устройства в связке. Пользователь работает на ДВУХ устройствах —
   * перепутать их легко и дорого, поэтому роль показывается всегда.
   *
   * ⚠️ Это индикатор, а не граница безопасности (§2.4): режим WIF + авиарежим
   * не мешают никакому модулю позвать fetch() напрямую. Гарантию даёт только
   * физическое отсутствие сети. Поэтому здесь же — честное предупреждение,
   * если устройство считает себя холодным, но сеть у него есть.
   */
  function _roleBanner() {
    const mode = _bc.wallet?.mode || 'wif';
    const hasKey = mode === 'wif' && !!_bc.wallet?.getWif?.();
    const online = navigator.onLine !== false;
    let role, color, text;
    if (mode === 'watch') {
      role = '🔥 HOT'; color = '#f0a500';
      text = 'no key · composes drafts · sends them out to be signed';
    } else if (hasKey) {
      role = '🧊 COLD'; color = '#58a6ff';
      text = 'key lives here · signs · should be in airplane mode';
    } else {
      role = '◌ NO ROLE SET'; color = '#8b949e';
      text = 'pick a wallet mode: Watch-only (hot) or WIF (cold)';
    }
    const warn = (hasKey && online)
      ? `<div class="opt-warn" style="margin:6px 0 0">⚠ The key-holding device is currently <b>online</b>. For real isolation switch to
         airplane mode — otherwise this is just second-device signing.</div>` : '';
    return `<div class="opt-card" style="padding:9px 12px;margin-bottom:10px;border-color:${color}55">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <span style="color:${color};font-size:12px;font-weight:700">${role}</span>
        <span class="opt-muted">${text}</span>
      </div>${warn}</div>`;
  }

  function _view() {
    switch (_tab) {
      case 'send': return _viewSend();
      case 'receive': return _viewReceive();
      case 'sign': return _viewSign();
      case 'pair': return _viewPair();
      case 'gift': return _viewGift();
      case 'log': return _viewLog();
      case 'faceid': return `<div id="opt-faceid-host"><div class="opt-muted">Loading FaceBox…</div></div>`;
      default: return '';
    }
  }

  /* §17 A10: обещание приватности (#opt-privacy-note) заполняется в _bind()
   * ПОСЛЕ проверки bc.optical.canEncrypt(), а не пишется в разметку заранее.
   * Прежний текст безусловно обещал «readable only by a device holding the
   * same key» — а на watch-only половине связки WIF'а нет, _encKey()
   * возвращает null, шифрование молча отключается, и контакты с досками
   * уходят открытым светом ровно там, где текст обещал обратное. */
  function _viewSend() {
    const cur = _speedId();
    return `<div class="opt-card">
      <div style="font-size:13px;margin-bottom:8px">Send data over light</div>
      <div class="opt-muted">Pick what to send. Up to ~1.4 KB travels as a single static QR — instant, no video.
      Anything larger streams as fountain-coded animated frames: the receiver may drop
      frames and can lock on mid-stream.</div>
      <div class="opt-muted" style="margin-top:8px">Camera struggling (checksum errors, never finishes)?
      Lower the speed — smaller, slower-changing codes are easier to scan:</div>
      <div style="margin-top:4px">${Object.entries(SPEED_PRESETS).map(([id, p]) =>
        `<button class="opt-speed${id === cur ? ' on' : ''}" data-speed="${id}">${p.label}</button>`).join('')}</div>
      <div style="margin-top:10px">
        <button class="opt-btn" id="opt-send-outbox">📋 Outbox draft</button>
        <button class="opt-btn" id="opt-send-batch">📦 Outbox batch</button>
        <button class="opt-btn" id="opt-send-dns">🌐 DNS record</button>
        <button class="opt-btn" id="opt-send-board">🧠 Flow</button>
        <button class="opt-btn" id="opt-send-contacts">👥 Contacts</button>
        <button class="opt-btn" id="opt-send-profile">🪪 My card</button>
        <button class="opt-btn" id="opt-send-file">📎 File</button>
        <button class="opt-btn" id="opt-send-text">📝 Text / JSON</button>
      </div>
      <div class="opt-muted" style="margin-top:6px" id="opt-privacy-note">…</div>
      <input type="file" id="opt-file-input" style="display:none">
      <canvas id="opt-qr"></canvas>
      <div id="opt-send-status" class="opt-muted"></div>
    </div>`;
  }

  function _viewReceive() {
    return `<div class="opt-card">
      <div style="font-size:13px;margin-bottom:8px">Receive data</div>
      <div class="opt-muted">Point the camera at the code. Hold steady — autofocus hunting from hand tremor
      is the single biggest throughput killer.</div>
      <button class="opt-btn go" id="opt-rx-start">▶ Start camera</button>
      <button class="opt-btn danger" id="opt-rx-stop">■ Stop</button>
      <video id="opt-video" autoplay muted playsinline></video>
      <div id="opt-rx-status" class="opt-muted">not started</div>
    </div>`;
  }

  function _viewSign() {
    if (!_sign.described) {
      return `<div class="opt-card">
        <div style="font-size:13px;margin-bottom:8px">Cold signing</div>
        <div class="opt-muted">A transaction received from another device will appear here.
        Open RECEIVE and scan the draft.<br><br>
        This device parses the transaction <b>itself, from raw bytes</b>, and shows the real
        outputs — not what the sending side claims about them.</div>
      </div>`;
    }
    const d = _sign.described;
    const rows = d.outputs.map(o => `<div class="opt-row">
      <span>${o.isOpReturn ? '📄 OP_RETURN' : (o.isMine ? '↩ my change' : '➡ recipient')}</span>
      <span class="opt-mono">${o.isOpReturn ? (o.record ? _esc(String(o.record).slice(0, 60)) : '(data)') : _esc(o.address || '?')}</span>
      <span class="${o.isMine ? 'opt-good' : ''}">${o.satoshis} sat</span></div>`).join('');
    const warns = d.warnings.map(w => `<div class="opt-warn">⚠ ${_esc(w)}</div>`).join('');
    if (_sign.signedHex) {
      return `<div class="opt-card">
        <div class="opt-good" style="font-size:13px;margin-bottom:8px">✅ Signed</div>
        <div class="opt-muted">Show this code to the online device — it will broadcast the transaction.</div>
        <canvas id="opt-qr"></canvas>
        <div class="opt-mono">txid ${_esc(d.txid)}</div>
        <button class="opt-btn" id="opt-sign-reset">Done</button>
      </div>`;
    }
    return `<div class="opt-card">
      <div style="font-size:13px;margin-bottom:8px">Check what you are signing</div>
      ${rows}
      <div class="opt-row"><span>Fee</span>
        <span class="opt-mono">${d.unsignedInputs ? `~${d.sizeBytes} B once signed` : `${d.sizeBytes} B`}</span>
        <span>${_esc(d.fee)} sat (${d.feeRate.toFixed(2)} sat/byte)</span></div>
      ${warns}
      <div class="opt-muted" style="margin-top:8px">Input amounts come from the sending side. Faking them is pointless — the signature
      would not verify — but they must not be treated as truth either.</div>
      <button class="opt-btn go" id="opt-sign-go">✍️ Sign</button>
      <button class="opt-btn danger" id="opt-sign-cancel">Cancel</button>
    </div>`;
  }

  /* §17 A6: спаривание НЕСИММЕТРИЧНО — один скан добавляет доверие ровно в
   * одну сторону, а холодный цикл использует обе: черновик едет туда
   * (`draft.unsigned`, подпись конверта обязательна), подписанная транзакция
   * возвращается обратно (`tx.signed`). Конверт `tx.signed` тоже подписывается
   * по умолчанию, а verifyPolicy отклоняет ЛЮБОЙ подписанный конверт от ключа
   * не из списка — то есть без обратного спаривания подписанная транзакция
   * доедет и будет молча отвергнута на последнем шаге. В UI об этом не было
   * ни слова: текст описывал ровно один проход. */
  function _pairDirectionCard(list) {
    const hasKey = _bc.wallet?.mode !== 'watch' && !!_bc.wallet?.getWif?.();
    const trustCount = (list || []).length;
    const counterpart = (list || []).some(d => (d.role === 'cold') !== hasKey);
    const ok = trustCount > 0 && counterpart;
    const missing = hasKey
      ? 'the online device that will send you drafts and broadcast what you sign'
      : 'the key-holding device whose signed transactions you will broadcast';
    return `<div class="opt-card" style="border-color:${ok ? '#3fb95055' : '#f0a50088'}">
      <div style="font-size:13px;margin-bottom:8px">${ok ? '✅' : '⚠'} Pairing goes <u>both ways</u></div>
      <div class="opt-muted">One scan grants trust in <b>one direction only</b>. A full cold-signing round trip
      uses both: the draft travels out, the signed transaction comes back — and each leg is checked against the
      receiving device's own trusted list. Pair once in each direction, or the signed transaction will be
      rejected on arrival with «device is not in the trusted list».</div>
      <div class="opt-muted" style="margin-top:6px">
        1. Show the code here → scan it on the other device → confirm it <b>there</b>.<br>
        2. Then do the reverse: show the code <b>there</b> → scan it here → confirm it here.
      </div>
      ${ok ? '' : `<div class="opt-warn" style="margin-top:6px">This device trusts ${trustCount} device(s),
        but none of them looks like ${missing}. Until that side is added here, envelopes it sends you are refused.</div>`}
    </div>`;
  }

  function _viewPair() {
    const dev = _bc.device;
    const list = dev ? dev.listTrusted() : [];
    const rows = list.length ? list.map(d => `<div class="opt-row">
      <span>${d.role === 'cold' ? '🧊' : '🔥'} ${_esc(d.name)}</span>
      <span class="opt-fp">${_esc(d.fingerprint || '')}</span>
      <button class="opt-btn danger" data-untrust="${_esc(d.pubkey)}" style="padding:2px 8px;font-size:10px">✕</button>
      </div>`).join('') : '<div class="opt-muted">No trusted devices yet.</div>';
    // Заявка ждёт подтверждения — показываем её ПЕРВЫМ блоком, с отпечатком.
    const pendingCard = _pending ? `<div class="opt-card" style="border-color:#f0a50088">
      <div style="font-size:13px;margin-bottom:8px">⏳ Pairing request received</div>
      <div class="opt-row"><span>${_pending.role === 'cold' ? '🧊' : '🔥'} ${_esc(_pending.name)}</span>
        <span class="opt-fp">${_esc(_pending.fingerprint)}</span><span></span></div>
      <div class="opt-warn">⚠ Compare this fingerprint with the one shown on the other device's screen.
        If they differ, something else is showing you a code — reject it.</div>
      <button class="opt-btn go" id="opt-pair-accept">✓ Trust this device</button>
      <button class="opt-btn danger" id="opt-pair-reject">✕ Reject</button>
    </div>` : '';
    return `${pendingCard}<div class="opt-card">
      <div style="font-size:13px;margin-bottom:8px">This device</div>
      <div class="opt-muted">Name: <input id="opt-devname" value="${_esc(dev?.getName() || '')}"
        placeholder="e.g. Cold phone" style="background:#0d1117;border:1px solid #30363d;color:#e6edf3;font:inherit;font-size:11px;padding:4px 8px;border-radius:3px"></div>
      <div class="opt-muted" style="margin-top:6px">Fingerprint: <span class="opt-fp" id="opt-myfp">…</span></div>
      <button class="opt-btn" id="opt-pair-show">📲 Show pairing code</button>
      <canvas id="opt-qr"></canvas>
      <div class="opt-muted">The other device scans this code on its RECEIVE tab, then confirms the addition
      <b>there</b>. The fingerprints on both screens must match.</div>
    </div>
    ${_pairDirectionCard(list)}
    <div class="opt-card">
      <div style="font-size:13px;margin-bottom:8px">Trusted devices</div>
      ${rows}
      <div class="opt-muted" style="margin-top:8px">An envelope from a device outside this list is rejected. Adding one happens here
      only, and only by hand.</div>
    </div>
    <div class="opt-card">
      <div style="font-size:13px;margin-bottom:8px">📴 Offline readiness</div>
      <div class="opt-muted">The app does not save itself to the device. The loader starts by fetching the
      manifest over the network, and all on-chain data depends on it too. Press the
      button while you still have network — it caches the core, the vendored libraries
      and every module, and stores the manifest locally (hash-verified). After that you
      can switch to airplane mode.</div>
      <button class="opt-btn go" id="opt-offline-prep">⬇ Prepare for offline</button>
      <button class="opt-btn" id="opt-offline-check">Check</button>
      <div id="opt-offline-status" class="opt-muted" style="margin-top:8px">—</div>
      <div class="opt-muted" style="margin-top:8px;border-top:1px solid #21262d;padding-top:8px">
        ⚠ Offline covers <b>the interface and local data</b>. Balances, UTXOs and on-chain
        records are unavailable without network — a deliberate sw.js decision: serving a
        stale balance is worse than serving none.
      </div>
    </div>`;
  }

  function _viewLog() {
    if (!_log.length) return '<div class="opt-card"><div class="opt-muted">Log is empty.</div></div>';
    return '<div class="opt-card">' + _log.map(e => `<div class="opt-row">
      <span>${e.dir === 'in' ? '📥' : e.dir === 'out' ? '📤' : '✍️'} ${_esc(e.kind || '?')}</span>
      <span class="opt-mono">${new Date(e.ts).toLocaleString()}</span>
      <span class="${e.ok ? 'opt-good' : 'opt-bad'}">${e.ok ? (e.size + ' B') : _esc(e.reason || 'error')}</span>
      </div>`).join('') + '</div>';
  }

  /* ── GIFT — hand money to someone by showing a QR ─────────────────────────
   * A bearer cheque, not an escrow: the sender moves a chosen amount to a
   * throwaway address derived from their own key, then shows the QR
   * containing that key. Whoever scans it can sweep the coin. See
   * docs/plans/optical-gift-transfer-plan.md for the full design.
   */
  const _shortAddr = a => { const s = String(a || ''); return s.length > 14 ? s.slice(0, 8) + '…' + s.slice(-5) : s; };

  function _giftsSave() { try { _bc.store.setJSON(GIFTS_KEY, _gifts); } catch {} }
  function _giftByIndex(index) { return _gifts.find(g => g.index === index) || null; }
  function _nextGiftIndex() { return _gifts.reduce((max, g) => Math.max(max, g.index + 1), 0); }

  const GIFT_STATUS_LABEL = {
    funding: ['⏳ funding…', '#8b949e'],
    funding_failed: ['❌ funding failed', '#f85149'],
    unclaimed: ['🎁 unclaimed', '#f0a500'],
    claimed: ['✅ claimed by recipient', '#7ee787'],
    reclaimed: ['↩ reclaimed', '#58a6ff'],
    gone: ['❔ gone (claimed or reclaimed)', '#8b949e'],
  };
  const GIFT_STATUS_HINT = {
    funding: 'Waiting for the funding transaction — approve/broadcast the draft in Outbox, then reopen this tab.',
    funding_failed: 'The funding draft was rejected or failed in Outbox — this gift never got money behind it.',
  };

  function _giftCard(g) {
    const [label, color] = GIFT_STATUS_LABEL[g.status] || [g.status, '#8b949e'];
    const actions = g.status === 'unclaimed' ? `<div style="margin-top:4px">
        <button class="opt-btn" data-gift-show="${g.index}">📲 Show QR</button>
        <button class="opt-btn" data-gift-refresh="${g.index}">↻ Check</button>
        <button class="opt-btn danger" data-gift-reclaim="${g.index}">↩ Reclaim</button>
      </div>` : '';
    const hint = GIFT_STATUS_HINT[g.status] ? `<div class="opt-muted">${GIFT_STATUS_HINT[g.status]}</div>` : '';
    return `<div class="opt-row" style="flex-direction:column;align-items:stretch;gap:3px">
      <div style="display:flex;justify-content:space-between;gap:8px">
        <span>#${g.index}${g.memo ? ' — ' + _esc(g.memo) : ''}</span>
        <span style="color:${color}">${label}</span>
      </div>
      <div class="opt-mono">${g.sats} sat · ${_esc(_shortAddr(g.address))}</div>
      ${hint}${actions}
    </div>`;
  }

  /** Incoming gift, received on RECEIVE, awaiting a verify+claim decision (§5.2). */
  function _viewGiftClaim() {
    if (!_claim) return '';
    const p = _claim.payload, v = _claim.verified;
    let body;
    if (_claim.checking) {
      body = '<div class="opt-muted">Checking the chain…</div>';
    } else if (!v) {
      body = '<div class="opt-bad">❌ could not verify</div>';
    } else if (v.state === 'match') {
      body = `<div class="opt-good">🎁 ${v.sats} sat ready to claim</div>`;
    } else if (v.state === 'differs') {
      body = `<div class="opt-warn">⚠ QR says ${p.sats} sat, the chain shows ${v.sats} sat — claiming the real value.</div>`;
    } else if (v.state === 'unconfirmed') {
      body = `<div class="opt-warn">⏳ Funding transaction not confirmed yet — retry in a minute, or claim without waiting below.</div>`;
    } else if (v.state === 'spent') {
      body = `<div class="opt-bad">❌ Already claimed or reclaimed by the sender.</div>`;
    } else if (v.state === 'never-funded') {
      body = `<div class="opt-bad">❌ This code was never funded — ask the sender.</div>`;
    } else {
      body = `<div class="opt-bad">❌ ${_esc(v.error || 'could not check the chain')}</div>`;
    }
    const canClaim = v && ['match', 'differs', 'unconfirmed'].includes(v.state);
    const myAddr = _bc.wallet?.getAddress?.();
    const dest = !canClaim ? '' : !myAddr
      ? `<div class="opt-warn" style="margin-top:6px">No wallet on this device yet.</div>
         <button class="opt-btn go" id="opt-claim-setup-wallet">Set up a wallet</button>`
      : `<div class="opt-muted" style="margin-top:8px">Destination:</div>
         <div style="font-size:11px">
           <label><input type="radio" name="opt-claim-dest" value="mine" checked> my wallet (${_esc(_shortAddr(myAddr))})</label><br>
           <label><input type="radio" name="opt-claim-dest" value="other"> another address</label>
           <input id="opt-claim-addr" placeholder="1…" style="display:none;margin-left:6px;background:#0d1117;border:1px solid #30363d;color:#e6edf3;font:inherit;font-size:11px;padding:3px 6px;border-radius:3px">
         </div>
         ${v.state === 'unconfirmed' ? `<label style="font-size:11px"><input type="checkbox" id="opt-claim-0conf"> claim without waiting for confirmation</label><br>` : ''}
         <button class="opt-btn go" id="opt-claim-go">✓ Claim</button>`;
    return `<div class="opt-card" style="border-color:#f0a50088">
      <div style="font-size:13px;margin-bottom:8px">🎁 Gift received</div>
      ${p.memo ? `<div class="opt-muted">"${_esc(p.memo)}"</div>` : ''}
      ${p.from ? `<div class="opt-mono">from ${_esc(_shortAddr(p.from))}</div>` : ''}
      ${body}
      ${dest}
      <button class="opt-btn danger" id="opt-claim-dismiss" style="margin-top:6px">Dismiss</button>
    </div>`;
  }

  function _viewGift() {
    const wif = _bc.wallet?.getWif?.();
    const claimCard = _viewGiftClaim();
    const createCard = wif ? `<div class="opt-card">
        <div style="font-size:13px;margin-bottom:8px">＋ New gift</div>
        <div class="opt-muted">A bearer cheque, not an escrow: whoever scans the QR can take the money.
        Nothing is final until they sweep it — you can reclaim it until then.</div>
        <div style="margin-top:8px">
          <input id="opt-gift-amount" type="number" min="1" placeholder="amount, sat"
            style="background:#0d1117;border:1px solid #30363d;color:#e6edf3;font:inherit;font-size:11px;padding:4px 8px;border-radius:3px;width:140px">
          <input id="opt-gift-memo" maxlength="64" placeholder="memo (optional)"
            style="background:#0d1117;border:1px solid #30363d;color:#e6edf3;font:inherit;font-size:11px;padding:4px 8px;border-radius:3px">
        </div>
        <button class="opt-btn go" id="opt-gift-create" style="margin-top:8px">🎁 Create</button>
        <div id="opt-gift-create-status" class="opt-muted"></div>
      </div>` : `<div class="opt-card"><div class="opt-muted">Creating and reclaiming a gift needs a WIF wallet on this
        device (G7) — this device is watch-only or has no wallet.</div></div>`;
    const list = _gifts.length
      ? '<div class="opt-card"><div style="font-size:13px;margin-bottom:8px">Your gifts</div>' + _gifts.map(_giftCard).join('') + '</div>'
      : '<div class="opt-card"><div class="opt-muted">No gifts yet.</div></div>';
    const showQr = _gifts.some(g => g.status === 'unclaimed') ? `<div class="opt-card">
        <div class="opt-warn">⚠ Anyone who photographs this code can take the money. Show it to one person, in person.</div>
        <canvas id="opt-gift-qr"></canvas>
        <div id="opt-gift-qr-status" class="opt-muted"></div>
      </div>` : '';
    return `${claimCard}${createCard}${list}${showQr}
      <div class="opt-card"><button class="opt-btn" id="opt-gift-recover">♻ Recover gifts</button>
      <div class="opt-muted" style="margin-top:4px">WIF alone is enough to find outstanding gifts after wiping this
      device's storage — scans <code>:gift:0</code>, <code>:gift:1</code>, … until ${GIFT_GAP_LIMIT} in a row show
      no activity.</div>
      <div id="opt-gift-recover-status" class="opt-muted" style="margin-top:4px"></div></div>`;
  }

  /** Which output of `txid` pays `address` — resolved by re-parsing the sent
   * transaction, not by re-deriving trust from it (§4.2: txid/vout/sats in the
   * QR are a convenience, not a trust anchor). Returns null if not found yet
   * (WOC hasn't indexed the broadcast) — caller retries later, never blocks. */
  async function _resolveFundingVout(txid, address) {
    const tx = await _bc.v2data.fetchTx(txid).catch(() => null);
    if (!tx || !Array.isArray(tx.vout)) return null;
    for (let i = 0; i < tx.vout.length; i++) {
      const o = tx.vout[i];
      const addrs = o.scriptPubKey?.addresses || (o.scriptPubKey?.address ? [o.scriptPubKey.address] : []);
      if (addrs.includes(address)) return { vout: i, sats: Math.round(Number(o.value || 0) * 1e8) };
    }
    return null;
  }

  /** A gift stays `funding` until its Outbox draft is marked sent AND the
   * paying vout is found — never show a QR for a coin that might not exist
   * yet (§4.2 warning). Called on mount and on every bc:outbox:updated. */
  async function _pollFundingGifts() {
    let changed = false;
    for (const g of _gifts) {
      if (g.status !== 'funding' || !g.draftId) continue;
      const d = await _bc.outbox.get(g.draftId).catch(() => null);
      if (d && d.status === 'sent' && d.txid) {
        g.txid = d.txid;
        const found = await _resolveFundingVout(d.txid, g.address);
        if (found) { g.vout = found.vout; if (found.sats) g.sats = found.sats; g.status = 'unclaimed'; changed = true; }
      } else if (d && (d.status === 'rejected' || d.status === 'failed')) {
        changed = changed || g.status !== 'funding_failed';
        g.status = 'funding_failed';
      } else if (!d || d.status === 'approved') {
        // The shell's payout_intent path broadcasts and then only APPROVES the
        // draft (no markSent, no txid), so a sent gift used to stay `funding`
        // forever. Look at the gift address itself: a coin there is the gift.
        let coins = [];
        try { coins = await _bc.bsv.fetchUtxos(g.address); } catch { coins = []; }
        const c = (coins || []).find(u => u && u.txid && Number(u.satoshis) > 0);
        if (c) { g.txid = c.txid; g.vout = Number(c.vout); g.sats = Number(c.satoshis); g.status = 'unclaimed'; changed = true; _armGiftWatch(g); }
      }
    }
    if (changed) { _giftsSave(); if (_tab === 'gift') _render(); }
  }

  /** Live update the moment a gift coin moves, from any device (§4.4). */
  function _armGiftWatch(g) {
    if (!g || g.status !== 'unclaimed' || _giftWatchArmed.has(g.address) || !_bc.ws?.watchAnchor) return;
    _giftWatchArmed.add(g.address);
    _bc.ws.watchAnchor(g.address, () => { _refreshGiftStatus(g).then(changed => { if (changed && _tab === 'gift') _render(); }); });
  }

  /** unspent ⟺ unclaimed (G3) — one /unspent call, no history scan. Claimed
   * vs reclaimed is told apart purely by whether WE set reclaimedTxid (§6). */
  async function _refreshGiftStatus(g) {
    if (!g || g.status !== 'unclaimed') return false;
    let coins = [];
    try { coins = await _bc.bsv.fetchUtxos(g.address); } catch { coins = []; }
    if (coins.length) return false; // still there
    g.status = g.reclaimedTxid ? 'reclaimed' : 'claimed';
    _giftsSave();
    return true;
  }

  async function _createGift(st) {
    const wif = _bc.wallet?.getWif?.();
    if (!wif) { st('<span class="opt-bad">❌ WIF wallet required (G7).</span>'); return; }
    const amtEl = _root.querySelector('#opt-gift-amount');
    const memoEl = _root.querySelector('#opt-gift-memo');
    const amount = Math.floor(Number(amtEl?.value || 0));
    const memo = String(memoEl?.value || '').trim().slice(0, 64);
    if (!(amount > 0)) { st('<span class="opt-bad">❌ Enter an amount in sats.</span>'); return; }
    // §9 economics: fund (273) + claim (~258) ≈ 546 sat burned on a round trip.
    if (amount < 600) { st('<span class="opt-bad">❌ Below ~600 sat the fees eat the whole gift — refusing.</span>'); return; }
    if (amount < 2000 && !(await _confirmAsync(`${amount} sat is small — funding + claiming together cost roughly 500+ sat in fees. Create anyway?`))) return;
    try {
      const index = _nextGiftIndex();
      const child = await _bc.v2keys.deriveChildKey(wif, ':gift:' + index);
      const draftId = 'ob_gift_' + index + '_' + Date.now();
      await _bc.outbox.addDraft({
        id: draftId,
        label: `🎁 Gift ${amount} sat` + (memo ? ` — ${memo}` : ''),
        type: 'payout_intent',
        meta: { to_addr: child.address, amount_sats: amount, giftIndex: index, giftMemo: memo, purpose: 'optical_gift' },
        source: 'optical',
      });
      _gifts.push({
        index, address: child.address, sats: amount, memo, txid: null, vout: null, draftId,
        createdAt: Date.now(), status: 'funding', claimedTxid: null, reclaimedTxid: null,
      });
      _giftsSave();
      if (amtEl) amtEl.value = '';
      if (memoEl) memoEl.value = '';
      st(`Draft queued — approve/broadcast «${_esc(memo || (amount + ' sat'))}» in Outbox to fund gift #${index}.`);
      _render();
    } catch (e) { st('<span class="opt-bad">❌ ' + _esc(e.message) + '</span>'); }
  }

  async function _showGift(index) {
    const g = _giftByIndex(index);
    const wif = _bc.wallet?.getWif?.();
    const canvas = _root.querySelector('#opt-gift-qr');
    const st = m => { const el = _root.querySelector('#opt-gift-qr-status'); if (el) el.innerHTML = m; };
    if (!g || g.status !== 'unclaimed') return;
    if (!wif) { st('<span class="opt-bad">❌ WIF wallet required to show a gift QR.</span>'); return; }
    if (!canvas) return;
    try {
      const child = await _bc.v2keys.deriveChildKey(wif, ':gift:' + g.index);
      const body = new TextEncoder().encode(JSON.stringify({
        v: 1, wif: child.wif, txid: g.txid, vout: g.vout, sats: g.sats,
        from: _bc.wallet?.getAddress?.() || null, memo: g.memo || null, ts: Date.now(),
      }));
      const r = await _bc.optical.send({ kind: 'gift.claim', body, sign: false, encrypt: false, gzip: false });
      await _drawQR(canvas, r.envelope); // always static — §3, ~200 B payload
      st(`🎁 Gift #${g.index} · ${g.sats} sat — show to ONE person, in person.`);
      _logAdd({ dir: 'out', ok: true, kind: 'gift.claim', size: body.length });
    } catch (e) { st('<span class="opt-bad">❌ ' + _esc(e.message) + '</span>'); }
  }

  async function _reclaimGift(g) {
    if (!g) return;
    const wif = _bc.wallet?.getWif?.();
    if (!wif) { _toast('WIF wallet required to reclaim (G7).'); return; }
    if (!(await _confirmAsync('Reclaim, if they have not taken it yet.\n\nThey hold the same key. If they are claiming right now, ' +
                 'whichever transaction reaches a node first wins — BSV has no RBF, so there is no fee-bumping war.'))) return;
    try {
      const child = await _bc.v2keys.deriveChildKey(wif, ':gift:' + g.index);
      const myAddr = _bc.wallet.getAddress();
      const r = await _bc.bsv.sweepKeyTx(child.wif, myAddr);
      const txid = await _bc.bsv.broadcast(r.txHex);
      g.reclaimedTxid = txid; g.status = 'reclaimed';
      _giftsSave();
      _logAdd({ dir: 'out', ok: true, kind: 'gift.reclaim', size: r.outputSats });
      _toast(`Reclaimed ${r.outputSats} sat — txid ${String(txid).slice(0, 24)}…`);
      _render();
    } catch (e) {
      if (/No UTXOs/.test(e.message)) {
        g.status = 'claimed'; _giftsSave(); _render();
        _toast('Too late — already claimed by the recipient.');
      } else _toast('Reclaim failed: ' + e.message);
    }
  }

  /** Never show "you received N sat" straight from the payload — always
   * derive the address and ask the chain (§5.2). */
  async function _verifyGiftClaim(p) {
    const SDK = _bc.util && _bc.util.sdk;
    if (!SDK) return { state: 'error', error: 'BSV SDK not available' };
    let addr;
    try { addr = SDK.PrivateKey.fromWif(p.wif).toAddress().toString(); }
    catch (e) { return { state: 'error', error: 'bad key in payload: ' + e.message }; }
    let coins = [];
    try { coins = await _bc.bsv.fetchUtxos(addr); } catch { coins = []; }
    if (coins.length) {
      const sats = coins.reduce((s, c) => s + Number(c.satoshis || 0), 0);
      return { addr, sats, state: sats === Number(p.sats || 0) ? 'match' : 'differs' };
    }
    if (p.txid) {
      const tx = await _bc.v2data.fetchTx(p.txid).catch(() => null);
      if (tx) return { addr, sats: 0, state: (tx.confirmations > 0) ? 'spent' : 'unconfirmed' };
    }
    return { addr, sats: 0, state: 'never-funded' };
  }

  async function _doClaimGift() {
    if (!_claim || !_claim.verified) return;
    const p = _claim.payload, v = _claim.verified;
    const otherRadio = _root.querySelector('input[name="opt-claim-dest"][value="other"]');
    let toAddr = _bc.wallet?.getAddress?.() || null;
    if (otherRadio?.checked) toAddr = String(_root.querySelector('#opt-claim-addr')?.value || '').trim();
    if (!toAddr) { window.__v3?.nav?.('wallet'); return; }
    const use0conf = !!_root.querySelector('#opt-claim-0conf')?.checked;
    try {
      // §5.3: with the embedded outpoint, claiming needs zero network lookups
      // beyond the broadcast itself — works while WOC is still catching up.
      const known = (use0conf && p.txid && p.vout != null && p.sats)
        ? { txid: p.txid, vout: p.vout, satoshis: p.sats } : null;
      const r = await _bc.bsv.sweepKeyTx(p.wif, toAddr, known);
      const txid = await _bc.bsv.broadcast(r.txHex);
      _logAdd({ dir: 'in', ok: true, kind: 'gift.claim', size: r.outputSats, from: p.from || null });
      if (p.from) {
        const KEY = 'bc_v3_contacts';
        const cs = _bc.store.getJSON(KEY, []) || [];
        if (!cs.some(c => (c.addr || c.address) === p.from) && await _confirmAsync('Add the sender to your contacts?')) {
          cs.push({ addr: p.from, address: p.from, name: 'Gift sender', viaOptical: true, addedAt: Date.now(), ts: Date.now() });
          _bc.store.setJSON(KEY, cs);
        }
      }
      _toast(`Claimed ${r.outputSats} sat — txid ${String(txid).slice(0, 24)}…`);
      _claim = null;
      _render();
    } catch (e) { _toast('Claim failed: ' + e.message); }
  }

  /** WIF alone must be enough to find outstanding gifts (§8). Standard
   * gap-limit scan: keep going while a run of GIFT_GAP_LIMIT consecutive
   * indices shows no activity at all. `_gifts` is a cache, the chain is truth. */
  async function _recoverGifts() {
    const wif = _bc.wallet?.getWif?.();
    const st = m => { const el = _root.querySelector('#opt-gift-recover-status'); if (el) el.textContent = m; };
    if (!wif) { st('❌ WIF wallet required.'); return; }
    st('Scanning…');
    const known = new Set(_gifts.map(g => g.index));
    let index = 0, misses = 0, found = 0;
    while (misses < GIFT_GAP_LIMIT) {
      if (known.has(index)) { misses = 0; index++; continue; }
      let child;
      try { child = await _bc.v2keys.deriveChildKey(wif, ':gift:' + index); }
      catch (e) { st('❌ ' + e.message); return; }
      let coins = [];
      try { coins = await _bc.bsv.fetchUtxos(child.address); } catch { coins = []; }
      let hasHistory = coins.length > 0;
      if (!hasHistory) {
        const hist = await _bc.v2data.fetchHistory(child.address, { fresh: true }).catch(() => []);
        hasHistory = Array.isArray(hist) && hist.length > 0;
      }
      if (hasHistory) {
        misses = 0; found++;
        _gifts.push({
          index, address: child.address, sats: coins[0]?.satoshis || 0, memo: '', txid: null, vout: null,
          draftId: null, createdAt: Date.now(), status: coins.length ? 'unclaimed' : 'gone',
          claimedTxid: null, reclaimedTxid: null, recovered: true,
        });
        known.add(index);
      } else misses++;
      index++;
      st(`Scanning… index ${index}, ${found} found`);
    }
    _giftsSave();
    st(`Done — ${found} gift${found === 1 ? '' : 's'} recovered.`);
    _render();
  }

  /* ── Обработчики ────────────────────────────────────────────────────────── */
  function _bind() {
    const q = id => _root.querySelector('#' + id);

    if (_tab === 'send') {
      _root.querySelectorAll('.opt-speed').forEach(b => b.onclick = () => {
        _bc.store.set(SPEED_KEY, b.dataset.speed);
        _render();
        // §16 F21: если что-то уже отправлялось — пересчитать и переотправить
        // ТЕМ ЖЕ содержимым с новым frameBytes/fps, не заставляя выбирать
        // файл/текст заново. _render() выше уже перерисовал canvas/status,
        // _lastSend() найдёт их через querySelector, как обычно.
        if (_lastSend) _lastSend();
      });
      q('opt-send-text').onclick = async () => {
        const txt = await _promptAsync('Text or JSON to send:');
        if (txt) await _sendPayload('json.generic', new TextEncoder().encode(txt));
      };
      q('opt-send-file').onclick = () => q('opt-file-input').click();
      q('opt-file-input').onchange = async (e) => {
        const f = e.target.files[0];
        if (f) await _sendPayload('file.raw', _packFile(new Uint8Array(await f.arrayBuffer()), f.name, f.type));
      };
      q('opt-send-outbox').onclick = _sendOutboxDraft;
      q('opt-send-batch').onclick = _sendOutboxBatch;
      q('opt-send-dns').onclick = _sendDnsRecord;

      // §17 A10 — обещание приватности пишем только после проверки факта.
      (async () => {
        const el = q('opt-privacy-note');
        if (!el) return;
        const open = '📎 File and 📝 Text/JSON go out <b>unsigned and unencrypted</b> — anyone\'s camera can ' +
                     'receive them, no PAIR-tab handshake needed.';
        let can = false;
        try { can = await _bc.optical.canEncrypt(); } catch {}
        if (_tab !== 'send' || !_root.contains(el)) return;
        el.innerHTML = open + ' ' + (can
          ? 'Everything else here (Outbox draft/batch, DNS record, Flow, Contacts, My card) stays ' +
            'self-only: signed, and encrypted with this device\'s key — only a device holding the same key can read it.'
          : '<span class="opt-bad">This device has no WIF, so the rest goes out <b>signed but NOT encrypted</b></span> — ' +
            'a paired device is still required to accept it, but anything that can read the screen can read the ' +
            'contents. Switch to a WIF wallet if you are sending private boards or contacts.');
      })();

      // Источники читаются ПРЯМО из хранилищ модулей — сами модули не правятся,
      // ровно так же, как приёмные обработчики только кладут данные обратно.
      q('opt-send-board').onclick = async () => {
        const boards = _bc.store.getJSON('bc_v3_mindmap_boards_v1', []) || [];
        if (!boards.length) return _toast('No local flows.');
        const names = boards.map((b, i) => `${i + 1}. ${b.name || b.id}`).join('\n');
        const n = parseInt(await _promptAsync('Which board to send?\n\n' + names, '1'), 10);
        const b = boards[n - 1];
        if (b) await _sendPayload('mindmap.board', new TextEncoder().encode(JSON.stringify(b)));
      };
      q('opt-send-contacts').onclick = async () => {
        const cs = _bc.store.getJSON('bc_v3_contacts', []) || [];
        if (!cs.length) return _toast('Contact list is empty.');
        if (!(await _confirmAsync(`Send ${cs.length} contact(s)?`))) return;
        await _sendPayload('contacts.book', new TextEncoder().encode(JSON.stringify(cs)));
      };
      q('opt-send-profile').onclick = async () => {
        const addr = _bc.wallet?.getAddress?.();
        if (!addr) return _toast('Wallet not connected.');
        const pf = _bc.profiles?.getActive?.() || {};
        const card = { address: addr, name: pf.name || pf.handle || '', pfId: pf.pfId || null, ts: Date.now() };
        await _sendPayload('profile.card', new TextEncoder().encode(JSON.stringify(card)));
      };
    }

    if (_tab === 'receive') {
      const st = m => { const el = q('opt-rx-status'); if (el) el.textContent = m; };
      q('opt-rx-start').onclick = () => _startReceive(q('opt-video'), st).catch(e => st('❌ ' + e.message));
      q('opt-rx-stop').onclick = () => { _stopReceive(); st('stopped'); };
    }

    if (_tab === 'sign') {
      if (_sign.signedHex) {
        _showSignedQR();
        q('opt-sign-reset').onclick = () => { _sign.composed = _sign.described = _sign.signedHex = null; _render(); };
      } else if (_sign.described) {
        q('opt-sign-go').onclick = _doSign;
        q('opt-sign-cancel').onclick = () => { _sign.composed = _sign.described = null; _render(); };
      }
    }

    if (_tab === 'pair') {
      const dev = _bc.device;
      if (dev) {
        dev.myFingerprint().then(fp => { const el = q('opt-myfp'); if (el) el.textContent = fp || '—'; });
        q('opt-devname').onchange = (e) => dev.setName(e.target.value);
        q('opt-pair-show').onclick = async () => {
          const body = new TextEncoder().encode(JSON.stringify(dev.pairPayload(_bc.wallet?.getWif?.() ? 'cold' : 'hot')));
          const r = await _bc.optical.send({ kind: 'device.pair', body, gzip: false });
          await _drawQR(q('opt-qr'), r.envelope);
        };
        _root.querySelectorAll('[data-untrust]').forEach(b =>
          b.onclick = () => { dev.removeTrusted(b.dataset.untrust); _render(); });
        // Подтверждение заявки — ЕДИНСТВЕННОЕ место, где устройство попадает
        // в доверенные (§13.4). Никаких всплывающих confirm вне этой вкладки.
        if (q('opt-pair-accept')) q('opt-pair-accept').onclick = async () => {
          try {
            await dev.addTrusted(_pending.pubkey, _pending.name, _pending.role);
            _pending = null; _render();
          } catch (e) { _toast('Could not add device: ' + e.message); }
        };
        if (q('opt-pair-reject')) q('opt-pair-reject').onclick = () => { _pending = null; _render(); };
      }
      const orep = m => { const el = q('opt-offline-status'); if (el) el.innerHTML = m; };
      const showStatus = (st) => {
        const mods = window.__BC_CDN_HOTFIX__ || [];
        orep(`${st.ready ? '<span class="opt-good">✅ core ready</span>' : '<span class="opt-bad">❌ core not ready</span>'}
          · manifest ${st.manifest ? '✓' : '✗'}
          · modules cached ${st.modules.have.length}/${mods.length}
          ${st.missing.length ? '<br><span class="opt-bad">missing: ' + st.missing.join(', ') + '</span>' : ''}
          ${st.modules.miss.length ? '<br><span class="opt-muted">not warmed: ' + st.modules.miss.join(', ') + '</span>' : ''}`);
      };
      if (q('opt-offline-check')) q('opt-offline-check').onclick = async () => { orep('Checking…'); showStatus(await _offlineStatus()); };
      if (q('opt-offline-prep')) q('opt-offline-prep').onclick = async () => {
        try { await _prepareOffline(orep); } catch (e) { orep('<span class="opt-bad">❌ ' + _esc(e.message) + '</span>'); }
      };
      _offlineStatus().then(showStatus).catch(() => {});
    }

    if (_tab === 'gift') {
      const st = m => { const el = q('opt-gift-create-status'); if (el) el.innerHTML = m; };
      if (q('opt-gift-create')) q('opt-gift-create').onclick = () => _createGift(st);
      if (q('opt-gift-recover')) q('opt-gift-recover').onclick = _recoverGifts;
      _root.querySelectorAll('[data-gift-show]').forEach(b => b.onclick = () => _showGift(Number(b.dataset.giftShow)));
      _root.querySelectorAll('[data-gift-refresh]').forEach(b => b.onclick = async () => {
        const g = _giftByIndex(Number(b.dataset.giftRefresh));
        const changed = await _refreshGiftStatus(g);
        if (changed) _render();
      });
      _root.querySelectorAll('[data-gift-reclaim]').forEach(b => b.onclick = () => _reclaimGift(_giftByIndex(Number(b.dataset.giftReclaim))));
      _gifts.filter(g => g.status === 'unclaimed').forEach(_armGiftWatch);

      if (_claim) {
        const addrInput = q('opt-claim-addr');
        _root.querySelectorAll('input[name="opt-claim-dest"]').forEach(r => r.onchange = () => {
          if (addrInput) addrInput.style.display = (r.value === 'other' && r.checked) ? 'inline-block' : 'none';
        });
        if (q('opt-claim-go')) q('opt-claim-go').onclick = _doClaimGift;
        if (q('opt-claim-setup-wallet')) q('opt-claim-setup-wallet').onclick = () => window.__v3?.nav?.('wallet');
        if (q('opt-claim-dismiss')) q('opt-claim-dismiss').onclick = () => { _claim = null; _render(); };
      }
    }
  }

  /* §16: text/file — единственные kind'ы, задуманные для обмена с
   * НЕспаренным устройством («передать другу файл»), не только с самим собой.
   * bc.optical.send() по умолчанию подписывает ВСЁ (opts.sign должен быть
   * явно false), а verifyPolicy() отклоняет любой ПОДПИСАННЫЙ конверт от
   * ключа не из списка доверенных (§13.4) — то есть kind, для которого
   * SIGNATURE_REQUIRED и не требовал подписи, всё равно упирался в тот же
   * трастовый список просто потому, что подписывался неявно. json.generic и
   * file.raw также в PRIVATE_KINDS (§15 F9) — self→self AES-GCM по WIF ЭТОГО
   * устройства, так что принимающая сторона с ДРУГИМ WIF (не self, а другой
   * человек) не смогла бы расшифровать, даже пройдя трастовую проверку. Сама
   * F9-находка уже называла путь «encrypt:false — для передачи другому
   * человеку», но нигде в UI он не был подключён. Отправка на неспаренное
   * устройство — сейчас единственный сценарий, ради которого открыты TEXT/
   * FILE кнопки на SEND, так что это дефолт, а не переключатель. */
  const OPEN_KINDS = new Set(['json.generic', 'file.raw', 'gift.claim']);

  /* §16 F21 (по запросу владельца): переключение Speed-пресета раньше просто
   * перерисовывало вкладку — уже идущая анимация продолжала жить со СТАРЫМ
   * frameBytes/fps (они фиксируются в момент создания stream, _animate их
   * не перечитывает), а чтобы применить новую скорость, приходилось заново
   * выбирать файл/текст с нуля. _lastSend запоминает, ЧТО отправлялось
   * последним (замыкание без параметров — просто «повтори то же самое»), и
   * клик по пресету скорости сразу пересчитывает и переотправляет его же —
   * без повторного выбора файла и, для черновиков, БЕЗ повторного
   * составления транзакции (переиспользуются уже посчитанные байты — заново
   * дёргать _composeForDraft на каждый клик пресета means повторная
   * UTXO-резервация, этого делать не стоит). */
  let _lastSend = null;

  async function _sendPayload(kind, bytes) {
    _lastSend = () => _sendPayload(kind, bytes);
    _stopAnimation();   // §16 F23 — убить анимацию ЛЮБОЙ прежней отправки, даже если эта окажется static
    const q = id => _root.querySelector('#' + id);
    const st = m => { const el = q('opt-send-status'); if (el) el.innerHTML = m; };
    try {
      const open = OPEN_KINDS.has(kind);
      const r = await _bc.optical.send({
        kind, body: bytes, frameBytes: _speed().frameBytes,
        sign: open ? false : undefined, encrypt: open ? false : undefined,
      });
      _logAdd({ dir: 'out', ok: true, kind, size: bytes.length });
      if (r.transport === 'static') {
        const info = await _drawQR(q('opt-qr'), r.envelope);
        st(`static QR · V${info.version} · ${r.envelope.length} B — the code is still, take your time`);
      } else {
        st(`stream: ${r.stream.k} blocks, ~${r.stream.expectedFrames} frames · ${r.envelope.length} B`);
        _animate(q('opt-qr'), r.stream, st);
      }
    } catch (e) { st('<span class="opt-bad">❌ ' + _esc(e.message) + '</span>'); }
  }

  /** Анимация фонтанного потока. Кадр должен занимать ≥2 цикла обновления экрана.
   * FPS берётся из текущего пресета скорости (§16) в момент старта — сменить
   * пресет посреди уже идущей отправки можно, но подействует со следующей. */
  function _animate(canvas, stream, st) {
    const FPS = _speed().fps;
    const gen = ++_animate._gen;
    let next = performance.now();
    const step = async (now) => {
      if (gen !== _animate._gen || !_root || _tab !== 'send') return;
      requestAnimationFrame(step);
      if (now < next) return;
      next = now + 1000 / FPS;
      try { await _drawQR(canvas, stream.next()); } catch (e) { st('❌ ' + _esc(e.message)); }
    };
    requestAnimationFrame(step);
  }
  _animate._gen = 0;

  /* §16 F23: поколение анимации раньше инвалидировалось ТОЛЬКО при старте
   * новой анимации или уходе со вкладки (_switchTab). Если после файла
   * (stream-транспорт, анимация идёт) отправить короткий текст (static
   * QR — _animate вовсе не вызывается), старый цикл никто не убивал: он
   * продолжал жить с прежним поколением и рисовал СЛЕДУЮЩИЙ кадр файла
   * поверх только что нарисованного статического QR текста, по несколько
   * раз в секунду. Любая новая отправка ОБЯЗАНА сначала убить предыдущую
   * анимацию — независимо от того, какой транспорт выберет она сама. */
  function _stopAnimation() { _animate._gen++; }

  /* ── Что вообще можно подписать холодно (§15 F11 · §17 A1/A2/A4/A7) ──────
   *
   * ⚠️ ЧИТАТЬ НАДО РОВНО ТЕ ПОЛЯ, КОТОРЫЕ ПЕРЕЖИВАЮТ bc.outbox.addDraft.
   * У addDraft жёсткий вайтлист (core.js, длинный комментарий «same
   * whitelisting trap»): всё, чего в нём нет, молча исчезает при постановке
   * в очередь. Прежняя версия читала `d.outputs` / `d.toAddr` / `d.to` —
   * НИ ОДНОГО из них в вайтлисте нет, то есть ветка payment существовала,
   * но не могла сработать ни разу, и composePaymentTx/composeMultiPaymentTx
   * оставались недостижимы из UI. Это ровно та болезнь, ради лечения
   * которой писался F11, просто на уровень глубже.
   *
   * Реальные места, где лежат получатель и сумма:
   *   d.paymentOutputs[]           — mindmap payment / payment_split
   *   d.meta.to_addr / amount_sats — payout_intent (shell, kb, social boost)
   *   d.meta.escrowOutput          — доп. выход, который обычный путь
   *                                  передаёт 4-м аргументом buildOpReturnTx
   */

  /** Executor'ы строят СВОЮ транзакцию: лишние входы, derived-ключи,
   * contract-spend'ы. Компоновать их как обычный OP_RETURN нельзя.
   *
   * ⚠️ Это не перестраховка: у `bookstore_buy` поле `record` заполнено
   * (BOOK_BUY|…), а платёж продавцу живёт в `meta` и добавляется executor'ом.
   * Пропусти мы такой черновик в composeOpReturnTx — пользователь подписал бы
   * и отправил «покупку», которая никому не платит. Единственное исключение —
   * `mindmap_payment`: shell.js строит его через buildPaymentTx/
   * buildMultiPaymentTx, то есть один-в-один composePaymentTx/
   * composeMultiPaymentTx, и холодная подпись для него корректна.
   *
   * `wallet_payment` (2026-08-05) — то же самое, но авторства человека:
   * черновик кнопки 💸 Send на странице Wallet. Ровно та же форма
   * (type:'payment' + paymentOutputs), и именно ради неё watch-only режим
   * вообще существует: «этот девайс собирает НЕподписанные транзакции» до
   * сегодня было обещанием без единого UI, который бы их собирал. */
  const COLD_SIGNABLE_ACTION_KINDS = new Set(['mindmap_payment', 'wallet_payment']);

  /** Типы, которые вообще не являются транзакцией. */
  const NON_TX_TYPES = new Set(['wait', 'system_log', 'contract_step']);

  function _escrowOutput(d) {
    if (Array.isArray(d?.meta?.payees) && d.meta.payees.length) return d.meta.payees;   // several people paid by one record (an app's payment)
    const e = d && d.meta && d.meta.escrowOutput;
    const sats = Math.floor(Number(e && e.satoshis) || 0);
    if (!e || !e.address || sats <= 0) return null;
    return { address: e.address, satoshis: sats };
  }

  /** Нормализованный список выходов платежа из всех мест, где он может лежать. */
  function _paymentOutputs(d) {
    const one = (o) => {
      if (!o) return null;
      const toAddr = o.toAddr || o.to || o.address || o.addr || null;
      const sats = Math.floor(Number(o.sats != null ? o.sats
        : o.satoshis != null ? o.satoshis
        : o.amount_sats) || 0);
      return toAddr && sats > 0 ? { toAddr: String(toAddr), sats } : null;
    };
    const out = [];
    if (Array.isArray(d.paymentOutputs)) for (const o of d.paymentOutputs) { const n = one(o); if (n) out.push(n); }
    if (!out.length && Array.isArray(d.outputs)) for (const o of d.outputs) { const n = one(o); if (n) out.push(n); }
    if (!out.length && d.meta) {
      const n = one({ toAddr: d.meta.to_addr || d.meta.toAddr || d.meta.payAddr,
                      sats: d.meta.amount_sats != null ? d.meta.amount_sats : (d.meta.priceSats != null ? d.meta.priceSats : d.sats) });
      if (n) out.push(n);
    }
    if (!out.length) { const n = one(d); if (n) out.push(n); }
    return out;
  }

  /** Почему этот черновик нельзя подписать холодно — по существу, а не «тип X». */
  function _refuseReason(d) {
    const type = String(d.type || '').toLowerCase();
    const pk = d.plannedActionKind || '';
    if (pk && !COLD_SIGNABLE_ACTION_KINDS.has(pk)) {
      return `this draft runs through the "${pk}" executor, which builds its own transaction ` +
             `(extra inputs, derived keys, contract spends) — the optical channel can only carry a plain ` +
             `transaction. Broadcast it from the device that holds the key.`;
    }
    if (type === 'scrypt_deploy' || type === 'scrypt_spend' || type === 'scrypt_call') {
      return 'sCrypt contract drafts use a different funding-input scheme and are deliberately outside cold ' +
             'signing (decision D4) — broadcast this one from the key-holding device.';
    }
    if (NON_TX_TYPES.has(type)) {
      return type === 'contract_step'
        ? 'this step has not been materialised into a real transaction yet — open it in Outbox first.'
        : `a "${type}" item is not a transaction — there is nothing to sign.`;
    }
    if (pk) return `complete the "${pk}" step in Outbox first — its record is not final yet.`;
    if ((!type || type === 'tx' || type === 'op_return') && !d.record) {
      return 'this draft carries neither an OP_RETURN record nor payment outputs — there is nothing to put in ' +
             'a transaction. It was probably queued by a module that fills the record in later.';
    }
    return `draft type "${d.type || '?'}" cannot be cold-signed (plain OP_RETURN and payment drafts only).`;
  }

  /** Можно ли этот черновик отправить на холодную подпись (без сборки). */
  function _canColdSign(d) {
    const type = String(d.type || '').toLowerCase();
    const pk = d.plannedActionKind || '';
    if (pk && !COLD_SIGNABLE_ACTION_KINDS.has(pk)) return false;
    if (NON_TX_TYPES.has(type) || type.startsWith('scrypt')) return false;
    if (type === 'payment' || type === 'payout_intent') return _paymentOutputs(d).length > 0;
    return !!d.record;
  }

  /** Собрать неподписанную транзакцию по ТИПУ черновика. */
  async function _composeForDraft(d, addr) {
    const type = String(d.type || '').toLowerCase();
    const pk = d.plannedActionKind || '';
    // Executor-проверка ИДЁТ ПЕРВОЙ — до разбора типа. См. комментарий к
    // COLD_SIGNABLE_ACTION_KINDS: у executor-черновика тоже бывает `record`.
    if (pk && !COLD_SIGNABLE_ACTION_KINDS.has(pk)) throw new Error(_refuseReason(d));
    if (NON_TX_TYPES.has(type) || type.startsWith('scrypt')) throw new Error(_refuseReason(d));

    if (type === 'payment' || type === 'payout_intent') {
      const outs = _paymentOutputs(d);
      if (!outs.length) {
        throw new Error('payment draft has no recipient/amount this module can read ' +
                        '(looked in paymentOutputs, meta.to_addr/amount_sats and the draft itself)');
      }
      if (outs.length > 1) return _bc.bsv.composeMultiPaymentTx(addr, outs);
      return _bc.bsv.composePaymentTx(addr, outs[0].toAddr, outs[0].sats);
    }

    // 'tx' — это ДЕФОЛТ addDraft (`type: d.type || 'tx'`), а не «неизвестный
    // тип»: любой модуль, не указавший тип явно (contacts, social, dns и
    // остальные), получает именно его. Прежнее условие `!type && d.record`
    // после нормализации не срабатывало НИКОГДА, поэтому самая массовая
    // форма черновика в проекте холодной подписи не поддавалась.
    if (type === 'op_return' || type === 'tx' || !type) {
      if (!d.record) throw new Error(_refuseReason(d));
      // ⚠️ 4-й аргумент: обычный путь (core.js _broadcastItem) передаёт
      // meta.escrowOutput как extraOut. Без него холодно подписанная
      // транзакция недосчиталась бы выхода — escrow остался бы неоплаченным.
      return _bc.bsv.composeOpReturnTx(addr, d.record, d.anchors || [], _escrowOutput(d));
    }
    throw new Error(_refuseReason(d));
  }

  async function _sendOutboxDraft() {
    const st = m => { const el = _root.querySelector('#opt-send-status'); if (el) el.innerHTML = m; };
    try {
      const pending = await _bc.outbox.listPending();
      if (!pending || !pending.length) { st('No drafts in Outbox'); return; }
      const addr = _bc.wallet?.getAddress?.();
      if (!addr) { st('No wallet address'); return; }
      // §17 A7: показываем ТОЛЬКО подписываемое холодно, а про остальное
      // говорим отдельной строкой. Раньше в меню попадали и executor-
      // черновики, и wait-ноды — выбрать их было можно, а результатом была
      // ошибка уже после выбора.
      const signable = pending.filter(_canColdSign);
      const skipped = pending.length - signable.length;
      const note = skipped ? ` (${skipped} other draft${skipped > 1 ? 's' : ''} in Outbox need${skipped > 1 ? '' : 's'} the key-holding device)` : '';
      if (!signable.length) {
        st('<span class="opt-bad">❌ None of the ' + pending.length + ' pending draft(s) can be cold-signed.</span>' +
           '<br>' + _esc(_refuseReason(pending[0])));
        return;
      }
      // Выбор черновика, а не молчаливый signable[0]: пользователь должен
      // отправить на подпись ИМЕННО то, что собирался.
      let d = signable[0];
      if (signable.length > 1) {
        const menu = signable.map((p, i) => `${i + 1}. [${p.type || '?'}] ${p.label || p.id}`).join('\n');
        const n = parseInt(await _promptAsync(`Which draft to send for signing?${note}\n\n${menu}`, '1'), 10);
        if (!n || !signable[n - 1]) return;
        d = signable[n - 1];
      }
      st('Composing unsigned transaction…');
      const composed = await _composeForDraft(d, addr);
      _rememberSent(composed, d);   // §15 F3 — для сверки обратного плеча (+ draftId, §17 A3)
      const body = new TextEncoder().encode(JSON.stringify(Object.assign(composed, {
        meta: { label: d.label, draftId: d.id, kind: d.type },
      })));
      await _emitOutboxDraft(body, d);
    } catch (e) { st('<span class="opt-bad">❌ ' + _esc(e.message) + '</span>'); }
  }

  /* §17 A11: у `outbox.batch` и `dns.record` были обработчики ПРИЁМА, но ни
   * одной кнопки отправки — принять их было можно, а отправить нечем. Оба
   * отправителя ниже читают штатные хранилища напрямую, как и остальные
   * источники на SEND, чужие модули не трогая. */

  /** Вся очередь Outbox целиком — на второе устройство (не на подпись, а
   * «перенести задачи»). Приёмник кладёт их в свой Outbox через addDraft. */
  async function _sendOutboxBatch() {
    const st = m => { const el = _root.querySelector('#opt-send-status'); if (el) el.innerHTML = m; };
    try {
      const pending = (await _bc.outbox.listPending() || []).filter(p => p.type !== 'system_log');
      if (!pending.length) { st('No drafts in Outbox'); return; }
      if (!(await _confirmAsync(`Send all ${pending.length} pending draft(s) to the other device?\n\n` +
                   `This copies the drafts themselves, not signed transactions — the receiving device ` +
                   `queues them in its own Outbox.`))) return;
      await _sendPayload('outbox.batch', new TextEncoder().encode(JSON.stringify(pending)));
    } catch (e) { st('<span class="opt-bad">❌ ' + _esc(e.message) + '</span>'); }
  }

  /** DN|-запись. Берём из очереди Outbox, если она там есть, иначе даём ввести. */
  async function _sendDnsRecord() {
    const st = m => { const el = _root.querySelector('#opt-send-status'); if (el) el.innerHTML = m; };
    try {
      const pending = (await _bc.outbox.listPending() || [])
        .filter(p => typeof p.record === 'string' && /^DN\|/.test(p.record));
      let rec = null;
      if (pending.length === 1) {
        rec = (await _confirmAsync(`Send this DNS record?\n\n${pending[0].record.slice(0, 200)}`)) ? pending[0].record : null;
      } else if (pending.length > 1) {
        const menu = pending.map((p, i) => `${i + 1}. ${p.label || p.record.slice(0, 60)}`).join('\n');
        const n = parseInt(await _promptAsync(`Which DNS record to send?\n\n${menu}`, '1'), 10);
        rec = (n && pending[n - 1]) ? pending[n - 1].record : null;
      } else {
        rec = await _promptAsync('No DN| draft in Outbox. Paste a DNS record to send:\n\nDN|REG|name|ownerAddr|targetType|targetRef|iconRef|createdAt|expiresAt');
      }
      if (!rec || !rec.trim()) return;
      await _sendPayload('dns.record', new TextEncoder().encode(rec.trim()));
    } catch (e) { st('<span class="opt-bad">❌ ' + _esc(e.message) + '</span>'); }
  }

  /** Собранный неподписанный черновик уже готов (байты фиксированы) — эта
   * часть только отправляет и переигрывается при смене Speed-пресета,
   * НЕ пересобирая транзакцию заново (§16 F21). */
  async function _emitOutboxDraft(body, d) {
    const st = m => { const el = _root.querySelector('#opt-send-status'); if (el) el.innerHTML = m; };
    _lastSend = () => _emitOutboxDraft(body, d);
    _stopAnimation();   // §16 F23
    try {
      const r = await _bc.optical.send({ kind: 'draft.unsigned', body, frameBytes: _speed().frameBytes });
      _logAdd({ dir: 'out', ok: true, kind: 'draft.unsigned', size: body.length });
      if (r.transport === 'static') {
        const info = await _drawQR(_root.querySelector('#opt-qr'), r.envelope);
        st(`«${_esc(d.label || d.id)}» · static QR V${info.version} · ${r.envelope.length} B`);
      } else {
        st(`«${_esc(d.label || d.id)}» · stream, ${r.stream.k} blocks`);
        _animate(_root.querySelector('#opt-qr'), r.stream, st);
      }
    } catch (e) { st('<span class="opt-bad">❌ ' + _esc(e.message) + '</span>'); }
  }

  async function _showSignedQR() {
    // НЕ трогает _lastSend: вызывается автоматически при каждом рендере
    // вкладки SIGN (см. _bind()), а не явным кликом — если бы он попадал в
    // «переиграть при смене скорости», клик по пресету на SEND мог бы
    // неожиданно перерисовать QR ПОДПИСАННОЙ транзакции поверх того, что
    // пользователь реально отправлял (§16 F21).
    const hex = _sign.signedHex;
    // Байты, а не hex-строка: hex удваивает объём, и при 2+ входах подписанная
    // транзакция перестаёт помещаться в статический код (§9.2).
    const bytes = new Uint8Array((hex.match(/../g) || []).map(h => parseInt(h, 16)));
    const r = await _bc.optical.send({ kind: 'tx.signed', body: bytes, gzip: false, frameBytes: _speed().frameBytes });
    const c = _root.querySelector('#opt-qr');
    if (!c) return;
    if (r.transport === 'static') await _drawQR(c, r.envelope);
    else _animate(c, r.stream, () => {});
  }

  /* ── Готовность к офлайну (§3.6.1 п.3) ──────────────────────────────────
   * Приложение НЕ становится офлайновым само по себе. Загрузчик стартует с
   * запроса ML-транзакции манифеста, а sw.js принципиально не кэширует /api/*.
   * Спасает только localStorage-кэш tx (`bc_v3_code_<txid>`, проверяется
   * sha256d ДО сети) — но он наполняется лишь после успешной онлайн-загрузки.
   * Модули из /modules/*.js кэшируются service worker'ом по факту посещения.
   *
   * Значит «подготовить холодное устройство» — это РЕАЛЬНОЕ ДЕЙСТВИЕ, а не
   * пожелание в документации. Кнопка ниже прогревает всё разом и показывает,
   * чего не хватает.
   */
  const OFFLINE_CRITICAL = [
    '/', '/liquid_fast.html', '/modules/shell.js', '/modules/core.js',
    '/modules/optical.js', '/modules/optical-core.js',
    '/vendor/optical/qrcode.iife.js',
    '/vendor/optical/zxing-reader.iife.js',
    '/vendor/optical/zxing_reader.wasm',
  ];

  /* §16 F16: на корневых маршрутах (/optical и т.п.) location.search никогда
   * не содержит ?tx= — liquid_fast.html подставляет ML txid во внутренний
   * URL_PARAMS, но ни разу не пишет его в адресную строку (history.replaceState
   * там не зовётся). Раньше эта функция читала только location.search и потому
   * ВСЕГДА возвращала null на этих маршрутах — _offlineStatus() из-за этого
   * навсегда показывал "manifest missing", даже когда манифест был реально
   * закэширован. window.__LQ__.mlTxid — то же самое место, которое реально
   * заполняется загрузчиком (liquid_fast.html), проверено на любом маршруте. */
  function _mlTxid() {
    try {
      const lq = window.__LQ__?.mlTxid;
      if (lq && /^[0-9a-f]{64}$/i.test(lq)) return lq;
    } catch {}
    try {
      const u = new URLSearchParams(location.search).get('tx');
      if (u && /^[0-9a-f]{64}$/i.test(u)) return u;
    } catch {}
    return null;
  }

  async function _offlineStatus() {
    const out = { cached: [], missing: [], manifest: false, modules: { have: [], miss: [] } };
    let cache = null;
    try {
      const keys = await caches.keys();
      const mine = keys.filter(k => k.startsWith('bitclaw-shell-'));
      cache = mine.length ? await caches.open(mine[mine.length - 1]) : null;
    } catch {}
    for (const u of OFFLINE_CRITICAL) {
      const hit = cache ? await cache.match(u) : null;
      (hit ? out.cached : out.missing).push(u);
    }
    const tx = _mlTxid();
    out.manifest = !!(tx && localStorage.getItem('bc_v3_code_' + tx));
    const mods = window.__BC_CDN_HOTFIX__ || [];
    for (const m of mods) {
      const hit = cache ? await cache.match('/modules/' + m + '.js') : null;
      (hit ? out.modules.have : out.modules.miss).push(m);
    }
    out.ready = out.missing.length === 0 && out.manifest;
    return out;
  }

  /* §16 F15: sw.js кэширует навигацию только через СВОЙ fetch-обработчик
   * (request.mode==='navigate'), а тот не может перехватить самую первую
   * загрузку страницы — SW ещё не зарегистрирован, пока браузер её грузит.
   * Ни одна внутриприложочная навигация (history.pushState в shell.js) этого
   * не чинит — адресная строка меняется без единого HTTP-запроса. Значит
   * текущий URL (например, /optical) без явного шага никогда не попадает в
   * CacheStorage — офлайн-перезагрузка именно этой страницы падает
   * net::ERR_FAILED, даже когда все остальные шаги ниже прошли. Кладём его в
   * тот же bucket, что и SW, напрямую через Cache API из контекста страницы —
   * тем же способом, каким _offlineStatus() уже находит текущий bucket. */
  async function _warmCurrentDocument() {
    try {
      const keys = await caches.keys();
      const mine = keys.filter(k => k.startsWith('bitclaw-shell-'));
      if (!mine.length) return false;
      const cache = await caches.open(mine[mine.length - 1]);
      const url = location.pathname + location.search;
      const resp = await fetch(url, { cache: 'reload' });
      if (resp && resp.ok) { await cache.put(url, resp.clone()); return true; }
    } catch {}
    return false;
  }

  async function _prepareOffline(report) {
    report('Warming the manifest…');
    const tx = _mlTxid();
    if (!window.__BC_MODULES_FROM_CDN__ && tx && window.__LQ__?.loadCode) {
      // тянет tx с цепи и кладёт в localStorage-кэш (с проверкой sha256d)
      try { await window.__LQ__.loadCode(tx); } catch {}
    }
    report('Warming this page (so reloading it works offline)…');
    await _warmCurrentDocument();
    report('Warming core and vendored libraries…');
    for (const u of OFFLINE_CRITICAL) { try { await fetch(u, { cache: 'reload' }); } catch {} }
    const mods = window.__BC_CDN_HOTFIX__ || [];
    for (let i = 0; i < mods.length; i++) {
      report(`Warming modules… ${i + 1}/${mods.length} (${mods[i]})`);
      try { await fetch('/modules/' + mods[i] + '.js', { cache: 'reload' }); } catch {}
    }
    const st = await _offlineStatus();
    report(st.ready
      ? `✅ Ready. Core and vendor cached, manifest stored, modules ${st.modules.have.length}/${mods.length}.
         You can switch to airplane mode now.`
      : `⚠ Not everything warmed up. Missing: ${st.missing.join(', ') || '—'}${st.manifest ? '' : ', manifest'}`);
    return st;
  }

  function _saveBlob(bytes, name, type) {
    try {
      const url = URL.createObjectURL(new Blob([bytes], type ? { type } : undefined));
      const a = document.createElement('a');
      a.href = url; a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { _toast('Could not save: ' + e.message); }
  }

  /* §16 F22: file.raw раньше нёс ТОЛЬКО сырые байты — имя и MIME файла
   * (`f.name`/`f.type`) на отправке нигде не передавались, а на приёме
   * _saveBlob всегда писал жёстко зашитое `optical-<ts>.bin` без типа у
   * Blob. Картинка приходила как безымянный .bin — ОС/фотогалерея не могли
   * понять, что это вообще такое, хотя сами байты были целы. Маленький
   * заголовок перед данными (длина JSON-меты + сама мета) решает это, не
   * трогая сам конверт/фонтанный слой. */
  function _packFile(bytes, name, type) {
    const meta = JSON.stringify({ name: name || 'file', type: type || '' });
    const metaBytes = new TextEncoder().encode(meta);
    const out = new Uint8Array(4 + metaBytes.length + bytes.length);
    new DataView(out.buffer).setUint32(0, metaBytes.length, true);
    out.set(metaBytes, 4);
    out.set(bytes, 4 + metaBytes.length);
    return out;
  }
  function _unpackFile(packed) {
    try {
      if (packed.length < 4) throw 0;
      const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
      const metaLen = dv.getUint32(0, true);
      if (metaLen <= 0 || metaLen > 4096 || 4 + metaLen > packed.length) throw 0;
      const meta = JSON.parse(new TextDecoder().decode(packed.subarray(4, 4 + metaLen)));
      return { name: meta.name || 'file', type: meta.type || '', bytes: packed.subarray(4 + metaLen) };
    } catch {
      // Старый формат (до этой правки, отправитель ещё не обновился) —
      // не роняем приём, просто теряем имя/тип, как раньше.
      return { name: 'optical-' + Date.now() + '.bin', type: '', bytes: packed };
    }
  }

  /* ── Переключение вкладок ───────────────────────────────────────────────── */
  async function _switchTab(next) {
    if (next === _tab) return;
    // Освобождаем камеру ВСЕГДА при уходе со вкладки (D6)
    if (_tab === 'receive') _stopReceive();
    if (_tab === 'faceid') _unmountFaceId();
    _animate._gen++;                     // убиваем анимацию потока
    _tab = next;
    if (next === 'log') _unseenLog = 0;
    _render();
    if (next === 'faceid') await _mountFaceId();
  }

  /* ── FACE ID — старый facebox БЕЗ ЕДИНОЙ ПРАВКИ ─────────────────────────
   * Модуль грузится лениво: до первого открытия этой вкладки facebox.js даже
   * не скачан, а значит MediaPipe (3.6 MB) не тянется. Фаза 3a получается
   * бесплатно, без рефакторинга _loadDeps().
   */
  async function _mountFaceId() {
    const host = _root.querySelector('#opt-faceid-host');
    if (!host) return;
    _cam.release(null);                  // камера отдаётся MediaPipe целиком
    try {
      if (!window.BitClawV2Modules?.facebox) {
        // Через shell'овский загрузчик: он умеет тянуть модуль С ЦЕПИ по txid
        // из ML-манифеста и только потом падать на CDN. Прямой <script src>
        // — запасной путь, если shell по какой-то причине его не отдал.
        if (typeof window.__v3?.loadModule === 'function') await window.__v3.loadModule('facebox');
        else await _loadScript('/modules/facebox.js');
      }
      const mod = window.BitClawV2Modules?.facebox;
      if (!mod) throw new Error('facebox failed to load');
      await mod.mount(host, _ctx);
      _mountFaceId._mounted = mod;
    } catch (e) {
      host.innerHTML = `<div class="opt-bad">FaceBox: ${_esc(e.message)}</div>`;
    }
  }

  function _unmountFaceId() {
    const mod = _mountFaceId._mounted;
    if (mod && typeof mod.unmount === 'function') { try { mod.unmount(); } catch {} }
    _mountFaceId._mounted = null;
    _cam.release(null);
  }

  /* ── Регистрация модуля ─────────────────────────────────────────────────── */
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules[MOD] = {
    meta: {
      title: 'Optical Transfer', icon: '📡', color: '#58a6ff', version: '1.0.1',
      description: 'Send data over light: screen to camera. Cold signing, device-to-device transfer.',
      deepLinks: { base: '/optical', params: [], example: '/optical' },
      cdnUrl: '/modules/optical.js',
      soul: 'Optical channel. Tabs SEND/RECEIVE/SIGN/PAIR/LOG/FACE ID. ' +
            'Core is optical-core.js (fountain codes + BCO1 envelope). ' +
            'FACE ID mounts the legacy facebox module unmodified. ' +
            'Docs: docs/plans/facebox-optical-transfer-analysis.md',
    },

    async mount(container, ctx) {
      _root = container; _ctx = ctx || {}; _bc = _ctx.bitclaw || window.bc;
      if (!_bc) { container.innerHTML = '<div style="padding:20px;color:#f85149">bc unavailable</div>'; return; }
      try { _log = _bc.store.getJSON(LOG_KEY, []) || []; } catch { _log = []; }
      try { _gifts = _bc.store.getJSON(GIFTS_KEY, []) || []; } catch { _gifts = []; }

      const [deep] = _ctx.params || [];
      if (deep && TABS.some(t => t[0] === deep)) _tab = deep;

      _render();
      _bc.optical?.preload?.();

      // Входящий черновик → сразу на вкладку SIGN
      _unsubs.push(_bc.optical.onReceive('draft.unsigned', async (body) => {
        await _describeIncomingDraft(body);
      }));
      // Спаривание: принятая заявка кладётся в PENDING и НЕ добавляется здесь.
      // §13.4 буквально: «Неизвестный отправитель → конверт отклоняется. Не
      // „добавить?“, а отказ. Добавление — только явным действием на вкладке
      // PAIR». Всплывающий confirm где угодно — это ровно тот диалог, где жмут
      // «да» не глядя, ради исключения которого правило и писалось (§15 F10).
      _unsubs.push(_bc.optical.onReceive('device.pair', async (body, meta) => {
        const p = JSON.parse(new TextDecoder().decode(body));
        if (!p || !p.pubkey) throw new Error('pairing payload has no pubkey');
        _pending = {
          pubkey: p.pubkey, name: p.name || 'Device', role: p.role || 'hot',
          fingerprint: await _bc.device.fingerprint(p.pubkey), at: Date.now(),
        };
        _logAdd({ dir: 'in', ok: true, kind: 'device.pair', size: body.length });
        _tab = 'pair'; _render();
      }));
      // ── Фаза 5: приём данных остальных модулей ──────────────────────────
      // Все обработчики только КЛАДУТ данные в локальное хранилище нужного
      // модуля и шлют его событие обновления — никаких прямых правок чужих
      // модулей. Модуль подхватит данные штатным путём при следующем mount.
      _unsubs.push(_bc.optical.onReceive('mindmap.board', async (body, meta) => {
        const board = JSON.parse(new TextDecoder().decode(body));
        if (!board || !board.id) throw new Error('does not look like a flow');
        const KEY = 'bc_v3_mindmap_boards_v1';
        const boards = _bc.store.getJSON(KEY, []) || [];
        const i = boards.findIndex(b => b.id === board.id);
        const exists = i >= 0;
        if (exists && !(await _confirmAsync(`Board "${board.name || board.id}" already exists. Replace?`))) return;
        if (exists) boards[i] = board; else boards.push(board);
        _bc.store.setJSON(KEY, boards);
        // P1-12 (flows-combined-review-2026-08-28, seams §7.1) — every other
        // bc:mindmap:updated dispatch (core.js ×4, mindmap.js's own snapshot
        // publish) fires on `document`; mindmap.js's ONLY listener
        // (_onChainUpdate) is also on `document`. This one fired on `window`
        // instead, so an optical/QR-received board never reached the
        // listener — the dispatch above never did anything and Flows only
        // ever picked the board up on its next unrelated re-render.
        document.dispatchEvent(new CustomEvent('bc:mindmap:updated'));
        _logAdd({ dir: 'in', ok: true, kind: 'mindmap.board', size: body.length });
        _toast(`Board "${board.name || board.id}" ${exists ? 'updated' : 'added'} — open Flows.`);
      }));

      // ⚠️ Поле контакта — `addr`, НЕ `address` (§15 F6): contacts.js хранит и
      // читает именно `addr` (CONTACTS_KEY, [{addr,name,…}]). Запись в
      // `address` проходила без ошибки, alert рапортовал успех, а в модуле
      // Contacts записи не появлялось. `address` дублируем для совместимости
      // с тем, что уже могло быть записано неверной версией.
      _unsubs.push(_bc.optical.onReceive('contacts.book', async (body) => {
        const incoming = JSON.parse(new TextDecoder().decode(body));
        if (!Array.isArray(incoming)) throw new Error('expected an array of contacts');
        // Приём БЕЗ подтверждения = любой экран в поле зрения камеры пишет в
        // адресную книгу (§15 F4). Kind'ы Фазы 5 не входят в
        // SIGNATURE_REQUIRED, поэтому спрашиваем здесь.
        if (!(await _confirmAsync(`Merge ${incoming.length} contact(s) into your address book?`))) return;
        const KEY = 'bc_v3_contacts';
        const cur = _bc.store.getJSON(KEY, []) || [];
        const byAddr = new Map(cur.map(c => [c.addr || c.address, c]));
        let added = 0;
        for (const c of incoming) {
          const a = c.addr || c.address;
          if (a && !byAddr.has(a)) { byAddr.set(a, Object.assign({}, c, { addr: a })); added++; }
        }
        _bc.store.setJSON(KEY, Array.from(byAddr.values()));
        _logAdd({ dir: 'in', ok: true, kind: 'contacts.book', size: body.length });
        _toast(`Contacts: ${added} added, ${incoming.length - added} already present.`);
      }));

      _unsubs.push(_bc.optical.onReceive('profile.card', async (body, meta) => {
        const p = JSON.parse(new TextDecoder().decode(body));
        const KEY = 'bc_v3_contacts';
        const cur = _bc.store.getJSON(KEY, []) || [];
        const addr = p.addr || p.address;
        if (!addr) throw new Error('card has no address');
        if (cur.some(c => (c.addr || c.address) === addr)) { _toast('This contact is already in your address book.'); return; }
        if (!(await _confirmAsync(`Add "${p.name || p.handle || addr.slice(0, 12)}"\n${addr}\n\nto your contacts?`))) return;
        cur.push({ addr, address: addr, name: p.name || p.handle || addr.slice(0, 10),
                   pfId: p.pfId, viaOptical: true, addedAt: Date.now(), ts: Date.now() });
        _bc.store.setJSON(KEY, cur);
        _logAdd({ dir: 'in', ok: true, kind: 'profile.card', size: body.length });
        _toast(`Profile "${p.name || addr.slice(0, 12)}" added to contacts.`);
      }));

      _unsubs.push(_bc.optical.onReceive('outbox.batch', async (body) => {
        const drafts = JSON.parse(new TextDecoder().decode(body));
        if (!Array.isArray(drafts)) throw new Error('expected an array of drafts');
        if (!(await _confirmAsync(`Add ${drafts.length} draft(s) to Outbox?`))) return;
        for (const d of drafts) { try { await _bc.outbox.addDraft(d); } catch (e) { console.warn('[optical] draft', e); } }
        window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        _logAdd({ dir: 'in', ok: true, kind: 'outbox.batch', size: body.length });
        _toast(`Added ${drafts.length} draft(s) to Outbox.`);
      }));

      _unsubs.push(_bc.optical.onReceive('dns.record', async (body) => {
        const rec = new TextDecoder().decode(body);
        _logAdd({ dir: 'in', ok: true, kind: 'dns.record', size: body.length });
        if (await _confirmAsync('DNS record received:\n\n' + rec.slice(0, 200) + '\n\nQueue a draft in Outbox?')) {
          await _bc.outbox.addDraft({ label: 'DNS (optical)', type: 'op_return', record: rec, anchors: ['#DNS'] });
          window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
        }
      }));

      // Файл и произвольный JSON — просто отдаём пользователю, без интеграции.
      // Авто-download по факту попадания чужого экрана в кадр — не то поведение,
      // которое хочется иметь по умолчанию (§15 F4), поэтому спрашиваем.
      _unsubs.push(_bc.optical.onReceive('file.raw', async (body, meta) => {
        // §16 F22: тело несёт заголовок _packFile (4-байтная длина + JSON
        // {name,type} + сами байты) — раньше здесь этот заголовок ни разу не
        // разбирался, весь пакет (включая метаданные) писался как есть под
        // жёстко зашитым .bin. Разбор нужен ЗДЕСЬ, а не только на отправке.
        const f = _unpackFile(body);
        _logAdd({ dir: 'in', ok: true, kind: 'file.raw', size: f.bytes.length });
        if (await _confirmAsync(`Received "${f.name}" (${f.bytes.length} B). Save it?`)) _saveBlob(f.bytes, f.name, f.type);
      }));
      _unsubs.push(_bc.optical.onReceive('json.generic', async (body, meta) => {
        const txt = new TextDecoder().decode(body);
        _logAdd({ dir: 'in', ok: true, kind: 'json.generic', size: body.length });
        if (txt.length < 2000) _toast('Received:\n\n' + txt);
        else _saveBlob(body, 'optical-' + Date.now() + '.json');
      }));

      // Подписанная транзакция вернулась → бродкаст, но СНАЧАЛА сверка с тем,
      // что это устройство само отправляло на подпись (§15 F3). Это и есть
      // компенсирующий контроль, которым §12.5 оправдал необязательность
      // подписи конверта на обратном плече.
      _unsubs.push(_bc.optical.onReceive('tx.signed', async (body) => {
        const hex = Array.from(body).map(b => b.toString(16).padStart(2, '0')).join('');
        const m = _matchSent(hex);
        if (!m.match) {
          const detail = m.reason || 'does not match the draft that was sent';
          _logAdd({ dir: 'in', ok: false, kind: 'tx.signed', size: body.length, reason: detail });
          if (!(await _confirmAsync(`⚠ This transaction does NOT match the draft this device sent out.\n\n${detail}\n\n` +
                       `Broadcasting it anyway means broadcasting a transaction composed somewhere else.\nBroadcast?`))) return;
        }
        try {
          const txid = await _bc.bsv.broadcast(hex);
          _clearSent(m.draftId);
          // §17 A3: раньше цикл здесь обрывался — транзакция уходила в цепь,
          // а черновик навсегда оставался pending в Outbox. Его было видно в
          // списке «на подпись» и можно было отправить второй раз, то есть
          // заплатить дважды за уже сделанное. draftId теперь переживает
          // круг в _sentList(), так что петлю есть чем закрыть.
          let extra = '';
          if (m.draftId) {
            try {
              await _bc.outbox.markSent(m.draftId, txid);
              window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
              extra = '\n\nThe draft is now marked sent in Outbox.';
            } catch (e) {
              console.warn('[optical] markSent', e);
              extra = '\n\n⚠ Broadcast succeeded, but the Outbox draft could not be marked sent (' +
                      e.message + ') — close it by hand so it is not sent twice.';
            }
          }
          _logAdd({ dir: 'in', ok: true, kind: 'tx.signed', size: body.length, txid });
          _toast('Transaction broadcast: ' + String(txid).slice(0, 24) + '…' + extra);
        } catch (e) { _toast('Broadcast failed: ' + e.message); }
      }));

      // GIFT (§5.1): the QR is an open envelope (G4) — a stranger who has
      // never paired can still hand us money. Verify-then-claim happens on
      // the GIFT tab, not here; this handler only routes the payload there.
      _unsubs.push(_bc.optical.onReceive('gift.claim', async (body) => {
        const p = JSON.parse(new TextDecoder().decode(body));
        if (!p || !p.wif) throw new Error('gift payload has no key');
        _claim = { payload: p, verified: null, checking: true };
        _logAdd({ dir: 'in', ok: true, kind: 'gift.claim', size: body.length, from: p.from || null });
        _tab = 'gift'; _render();
        try { _claim.verified = await _verifyGiftClaim(p); }
        catch (e) { _claim.verified = { state: 'error', error: e.message }; }
        _claim.checking = false;
        if (_tab === 'gift') _render();
      }));

      // §4.2: a gift is not showable until its funding txid (and vout) is
      // known — pick up markSent the moment the Outbox draft broadcasts.
      const _onOutboxUpdated = () => _pollFundingGifts();
      window.addEventListener('bc:outbox:updated', _onOutboxUpdated);
      _unsubs.push(() => window.removeEventListener('bc:outbox:updated', _onOutboxUpdated));
      _pollFundingGifts();
      // The payout lands on chain a few seconds after the Outbox click, often
      // with no further outbox event — keep looking while a gift is funding.
      const _fundingTimer = setInterval(() => { if (_gifts.some(g => g.status === 'funding')) _pollFundingGifts(); }, 15000);
      _unsubs.push(() => clearInterval(_fundingTimer));
      _gifts.filter(g => g.status === 'unclaimed').forEach(_armGiftWatch);

      if (_tab === 'faceid') await _mountFaceId();
    },

    unmount() {
      _stopReceive();
      _unmountFaceId();
      _animate._gen++;
      _cam.release(null);
      _unsubs.forEach(f => { try { f(); } catch {} });
      _unsubs = [];
      _root = null; _ctx = null;
    },
  };
})();
