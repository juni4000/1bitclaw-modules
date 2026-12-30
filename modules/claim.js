// claim.js — /claim/<txid>: the page behind the link of locked money (the Flows step "Money held until a date").
// One screen, one button. The lock is the F2 template recovery_wallet: `owner` may take the money any time, `backup` from a
// block height. It is recognised here by its bytes, so a phone does not download the 1.8 MB contract library, and the network
// fee comes out of the locked money, so the wallet that takes it may be empty.
// Rules and transactions: window.bc_claim (pure, tests run it in Node). Docs: souls/claim-soul.md
(function () {
  'use strict';

  /* ── the lock ── */
  // sha256 of the template bytes without the three fields; unit-tests/claim-lock.test.mjs rebuilds it from scrypt-lib.js
  const TEMPLATE = '375114109b73960c058e3d3d52eafc77f93e16140acf499fb90e35aa801a80c0';
  const SCOPE = 0x41, RATE = 0.12;                       // SIGHASH_ALL|FORKID · sat per byte, what the F2 builder pays
  const toHex = (sdk, b) => sdk.Utils.toHex(b), toBytes = (sdk, h) => sdk.Utils.toArray(h, 'hex');
  const addrOf = (sdk, pkh) => sdk.Utils.toBase58Check(toBytes(sdk, pkh));
  const pkhOf = (sdk, addr) => toHex(sdk, sdk.Utils.fromBase58Check(addr).data);

  /** locking script → { owner, backup, height } (two key hashes and a block height) | null when it is any other script */
  function parseLock(sdk, scriptHex) {
    const h = String(scriptHex || '').toLowerCase();
    if (h.length !== 1338 || /[^0-9a-f]/.test(h) || h.slice(1272, 1274) !== '03') return null; // a height is a 3-byte push
    const rest = h.slice(0, 16) + h.slice(56, 1272) + h.slice(1280, 1290) + h.slice(1330);
    if (toHex(sdk, sdk.Hash.sha256(toBytes(sdk, rest))) !== TEMPLATE) return null;
    const [a, b, c] = [1274, 1276, 1278].map(i => parseInt(h.slice(i, i + 2), 16));
    const height = a + b * 256 + c * 65536;
    return c < 128 && height > 0 ? { owner: h.slice(16, 56), backup: h.slice(1290, 1330), height } : null;
  }
  /** raw transaction → { txid, vout, sats, scriptHex, lock } | null when it holds no such lock */
  function findLock(sdk, txid, rawHex) {
    const tx = sdk.Transaction.fromHex(rawHex);
    if (tx.id('hex') !== txid) throw new Error('the bytes are not this transaction');
    for (let vout = 0; vout < tx.outputs.length; vout++) {
      const scriptHex = tx.outputs[vout].lockingScript.toHex(), lock = parseLock(sdk, scriptHex);
      if (lock) return { txid, vout, sats: Number(tx.outputs[vout].satoshis), scriptHex, lock };
    }
    return null;
  }
  /** who a spend of the lock was made by: 'owner' | 'backup' | null */
  function spentBy(sdk, found, spenderHex) {
    const tx = sdk.Transaction.fromHex(spenderHex), i = tx.inputs.find(x => x.sourceTXID === found.txid && x.sourceOutputIndex === found.vout);
    const last = i && i.unlockingScript.chunks.at(-1);
    return !last ? null : last.op === 0 ? 'owner' : last.op === 0x51 ? 'backup' : null;
  }
  /**
   * The transaction that takes the whole lock to one address: one input, one output, the fee out of the money itself.
   *   side 'owner' | 'backup' · pubHex  the taker's key · sign(digestInfo) → Promise<signature hex with the scope byte>
   * It is judged by the interpreter before it is returned: a wrong signature never reaches the network.
   */
  async function buildTake(sdk, found, { side, pubHex, sign }) {
    const { lock } = found, S = sdk, back = side === 'backup', pkh = toHex(S, S.Hash.hash160(toBytes(S, pubHex)));
    if (pkh !== lock[side]) throw new Error('this wallet is not the one the money is for');
    const lockingScript = S.LockingScript.fromHex(found.scriptHex), payTo = S.LockingScript.fromHex('76a914' + pkh + '88ac');
    const push = (b) => ({ op: b.length <= 75 ? b.length : b.length <= 255 ? 0x4c : 0x4d, data: b });
    const sequence = back ? 0xfffffffe : 0xffffffff, lockTime = back ? lock.height : 0;
    // Always a new object: newer SDKs keep the bytes of the first toHex(), so a transaction changed afterwards goes out as it was.
    const make = (sats, unlockingScript) => {
      const tx = new S.Transaction(1, [], [], lockTime);
      tx.addInput({ sourceTXID: found.txid, sourceOutputIndex: found.vout, sequence, unlockingScript: unlockingScript || new S.UnlockingScript([]) });
      tx.addOutput({ satoshis: sats, lockingScript: payTo });
      return tx;
    };
    const preimageOf = (sats) => S.TransactionSignature.format({ sourceTXID: found.txid, sourceOutputIndex: found.vout, sourceSatoshis: found.sats, transactionVersion: 1,
      otherInputs: [], outputs: make(sats).outputs, inputIndex: 0, subscript: lockingScript, inputSequence: sequence, lockTime, scope: SCOPE });
    // spend(): sig pub 0 · recover(): preimage sig pub 1
    const unlock = (preimage, sig) => new S.UnlockingScript([...(back ? [push(preimage)] : []), push(sig), push(toBytes(S, pubHex)), { op: back ? 0x51 : 0x00 }]);
    const size = make(found.sats, unlock(preimageOf(found.sats), new Array(73).fill(0))).toHex().length / 2;
    for (let extra = 0; extra < 6; extra++) {
      const fee = Math.ceil(size * RATE) + 2 + extra, left = found.sats - fee;
      if (left < 1) throw Object.assign(new Error('the amount is smaller than the network fee'), { code: 'TOO_SMALL' });
      const preimage = preimageOf(left), sigHex = await sign({ preimage, rawtx: make(left).toHex(), found, scope: SCOPE });
      const hex = make(left, unlock(preimage, toBytes(S, String(sigHex || '')))).toHex(), sent = S.Transaction.fromHex(hex); // judge the very bytes that go out
      if (valid(S, sent, found)) return { hex, txid: sent.id('hex'), sats: left, fee };
      if (!back) break; // only the height check depends on the preimage's hash; elsewhere one more satoshi changes nothing
    }
    throw new Error('the wallet’s signature did not open the lock, nothing was sent');
  }
  function valid(S, tx, found) {
    const i = tx.inputs[0];
    try {
      return new S.Spend({ sourceTXID: found.txid, sourceOutputIndex: found.vout, sourceSatoshis: found.sats, lockingScript: S.LockingScript.fromHex(found.scriptHex), transactionVersion: tx.version,
        otherInputs: [], outputs: tx.outputs, unlockingScript: i.unlockingScript, inputSequence: i.sequence, inputIndex: 0, lockTime: tx.lockTime }).validate() === true;
    } catch { return false; }
  }
  /** sign() for a key kept in this tab */
  const keySigner = (S, wif) => ({ preimage, scope }) => {
    const s = S.PrivateKey.fromWif(wif).sign(S.Hash.sha256(preimage));
    return toHex(S, new S.TransactionSignature(s.r, s.s, scope).toChecksigFormat());
  };
  /** sign() for Yours Wallet: the extension shows the request and returns one signature */
  const yoursSigner = (yours) => async ({ rawtx, found, scope }) => {
    const r = await yours.getSignatures({ rawtx, sigRequests: [{ prevTxid: found.txid, outputIndex: found.vout, inputIndex: 0, satoshis: found.sats, script: found.scriptHex, sigHashType: scope }] });
    return (Array.isArray(r) ? r : [r])[0]?.sig || '';
  };
  window.bc_claim = { TEMPLATE, parseLock, findLock, spentBy, buildTake, keySigner, yoursSigner, addrOf, pkhOf };

  /* ── the page ── */
  const SS = 'bc_v3_claim_back', LINK = (t) => 'https://1bitclaw.com/claim/' + t, TX = (t) => 'https://whatsonchain.com/tx/' + t;
  let _ctx = null, _root = null, _timer = 0, _seq = 0, S = {};
  const bc = () => _ctx?.bitclaw || window.bitclaw, sdk = () => bc().util.sdk;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = (a) => `<span class="cl-a" title="${esc(a)}">${esc(a.slice(0, 6) + '…' + a.slice(-4))}</span>`;
  const num = (n) => Number(n).toLocaleString('en-US') + ' sat';
  const usd = (n) => { const c = S.rate > 0 ? n / S.rate * 100 : 0; return c < 0.1 ? '' : 'about ' + (c < 99.5 ? +c.toFixed(c < 9.95 ? 1 : 0) + '¢' : '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })); };
  const me = () => (bc().wallet?.isLocked?.() ? '' : bc().wallet?.getAddress?.() || ''); // a locked wallet knows its address but cannot sign
  /** a block height as a date a person can plan by: blocks come every ten minutes on average */
  const when = (height) => {
    if (!S.tip) return 'block ' + num(height).replace(' sat', '');
    const d = new Date(Date.now() + (height - S.tip) * 600000), near = height - S.tip < 432;
    return 'about ' + d.toLocaleString('en-US', near ? { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } : { year: 'numeric', month: 'long', day: 'numeric' });
  };

  async function read(txid) {
    const seq = ++_seq, again = S.found?.txid === txid, api = bc().v2data, alive = () => seq === _seq && _root;
    if (!again) { S = { txid, rate: S.rate }; draw(); }
    try {
      if (!again) {
        let raw = null, err = null;
        for (let i = 0; i < 3 && !raw; i++) { if (i) await new Promise(r => setTimeout(r, 1200 * i)); if (!alive()) return; try { raw = await api.fetchTxHex(txid); err = null; if (!raw) break; } catch (e) { err = e; } }
        if (!alive()) return;
        if (err) { S.problem = 'unread'; return draw(); }
        const found = raw && findLock(sdk(), txid, raw);
        if (!found) { S.problem = raw ? 'other' : 'missing'; return draw(); }
        S.found = found; S.owner = addrOf(sdk(), found.lock.owner); S.backup = addrOf(sdk(), found.lock.backup);
      }
      const { found } = S;
      const [info, sp] = await Promise.all([api.wocGet('/chain/info', { fresh: true }).catch(() => null), S.done ? null : api.checkOutputSpent(txid, found.vout).catch(() => null)]);
      if (!alive()) return;
      if (info?.blocks > 0) S.tip = Number(info.blocks);
      if (sp) { S.known = !!sp.resolved; S.spent = sp.spent && sp.spendTxid ? sp.spendTxid : null; }
      if (S.spent && !S.by) { const h = await api.fetchTxHex(S.spent).catch(() => null); if (!alive()) return; try { S.by = h && spentBy(sdk(), found, h); } catch {} }
      S.ready = true;
    } catch (e) { console.warn('[claim]', e); if (alive() && !S.ready) S.problem = 'unread'; }
    draw();
  }

  const btn = (id, label, ghost) => `<button class="cl-btn${ghost ? ' ghost' : ''}" id="${id}"${S.busy ? ' disabled' : ''}>${label}</button>`;
  const details = () => `<a class="cl-more" href="${TX(S.txid)}" target="_blank" rel="noopener">See it on the blockchain</a>`;
  function screen() {
    if (S.problem === 'missing') return ['🔍', 'Nothing here', '<p>This link does not lead to a transaction. Ask the sender for the link again.</p>', ''];
    if (S.problem === 'other') return ['🔍', 'This is not held money', '<p>The transaction exists, but it does not hold money of this kind.</p>', details()];
    if (S.problem) return ['📡', 'Could not read the blockchain', '<p>The services this page reads from did not answer. The money is not affected.</p>', btn('cl-again', 'Try again')];
    if (!S.ready) return ['⏳', 'Looking for the money…', '', ''];
    const { found: { sats, lock } } = S, a = me(), role = a && a === S.owner ? 'owner' : a && a === S.backup ? 'backup' : '', open = S.tip >= lock.height, fiat = usd(sats);
    const amount = `<div class="cl-sum">${num(sats)}${fiat ? `<small>${fiat}</small>` : ''}</div>`;
    if (S.done) return ['✅', 'Done, the money is yours', `<div class="cl-sum">${num(S.done.sats)}</div><p>It is on the way to your wallet ${short(a || S[S.done.side])}. The network fee was ${num(S.done.fee)}.</p>`,
      btn('cl-wallet', 'Open my wallet') + `<a class="cl-more" href="${TX(S.done.txid)}" target="_blank" rel="noopener">See it on the blockchain</a>`];
    if (S.spent) {
      const who = S.by === 'owner' ? S.owner : S.by === 'backup' ? S.backup : '';
      return [who && who === a ? '✅' : '📭', who && who === a ? 'You have taken this money' : 'This money has been taken', amount + (who ? `<p>It went out with the key of ${short(who)}.</p>` : ''),
        `<a class="cl-more" href="${TX(S.spent)}" target="_blank" rel="noopener">See it on the blockchain</a>`];
    }
    const fee = `<p class="cl-dim">The network fee, about ${role === 'backup' ? 125 : 25} sat, comes out of this amount. Your wallet can be empty.</p>`;
    const unsure = S.known ? '' : '<p class="cl-dim">Could not check just now whether it has already been taken. Trying is safe: it can only be taken once.</p>';
    if (role === 'owner') return ['💰', 'This money is for you', `${amount}<p>${open ? `Take it now: ${short(S.backup)} can take it too, since ${when(lock.height)}.` : `Take it when you like. From ${when(lock.height)} ${short(S.backup)} can take it instead.`}</p>${fee}${unsure}`, btn('cl-take', S.busy || 'Take the money')];
    if (role === 'backup') return open
      ? ['🔓', 'You can take this money now', `${amount}<p>It was held for ${short(S.owner)}, who has not taken it.</p>${fee}${unsure}`, btn('cl-take', S.busy || 'Take the money')]
      : ['🔒', 'The money is held', `${amount}<p>${short(S.owner)} can take it at any time. If they do not, you can take it from <b>${when(lock.height)}</b>, on this page.</p>${S.tip ? `<p class="cl-dim">Opens at block ${lock.height.toLocaleString('en-US')}, the chain is at ${S.tip.toLocaleString('en-US')}.</p>` : ''}${unsure}`, btn('cl-copy', 'Copy the link for them')];
    const forWhom = `<p>It is for the owner of ${short(S.owner)}. From ${when(lock.height)} ${short(S.backup)} can take it instead.</p>`;
    if (a) return ['💰', 'Money is waiting here', `${amount}${forWhom}<p>You are using another wallet, ${short(a)}.</p>`, btn('cl-wallet', 'Use another wallet')];
    return ['💰', 'Money is waiting here', `${amount}${forWhom}<p>Is that your address? Connect its wallet to take the money.</p>`, btn('cl-wallet', bc().wallet?.isLocked?.() ? 'Unlock my wallet' : 'Connect my wallet')];
  }
  function draw() {
    if (!_root) return;
    const [icon, title, body, actions] = screen();
    _root.innerHTML = `<div class="cl-wrap"><div class="cl-card" role="status"><div class="cl-ic" aria-hidden="true">${icon}</div><h1>${title}</h1>${body}${S.error ? `<p class="cl-err" role="alert">${esc(S.error)}</p>` : ''}<div class="cl-act">${actions}</div></div></div>`;
    const on = (id, f) => _root.querySelector('#' + id)?.addEventListener('click', f);
    on('cl-take', take); on('cl-again', () => { S = { rate: S.rate }; read(_ctx.params[0]); });
    on('cl-copy', async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(LINK(S.txid)); b.textContent = 'Copied'; } catch { S.error = LINK(S.txid); draw(); } });
    on('cl-wallet', () => {
      if (bc().wallet?.isLocked?.() && bc().wallet._showUnlockModal) return bc().wallet._showUnlockModal();
      if (!S.done) try { sessionStorage.setItem(SS, JSON.stringify({ t: S.txid, at: Date.now() })); } catch {}
      _ctx.navigate ? _ctx.navigate('wallet') : window.__v3?.nav?.('wallet');
    });
  }

  async function take() {
    if (S.busy) return;
    const st = S, b = bc(), side = me() === st.owner ? 'owner' : 'backup', step = (t) => { st.busy = t; if (S === st) draw(); };
    st.error = ''; step('Taking it…');
    try {
      if (b.outbox?.beginAgentWindow && b.outbox.beginAgentWindow(0) > Date.now() + 50) throw new Error('An agent is acting in this tab. Press the button yourself.');
      let pubHex, sign; const mode = b.wallet.mode || 'wif', wif = mode === 'wif' ? b.wallet.getWif?.() : null;
      if (wif) { pubHex = sdk().PrivateKey.fromWif(wif).toPublicKey().toString(); sign = keySigner(sdk(), wif); }
      else if (mode === 'yours' && window.yours?.getSignatures) { step('Confirm in Yours Wallet…'); const k = await window.yours.getPubKeys(); pubHex = String(k?.bsvPubKey || '').toLowerCase(); sign = yoursSigner(window.yours); }
      else throw new Error('This kind of wallet cannot open the lock. Connect the same address with its key (WIF) or with Yours Wallet.');
      const t = await buildTake(sdk(), st.found, { side, pubHex, sign });
      const id = String(await b.bsv.broadcast(t.hex) || '').replace(/^"+|"+$/g, '');
      if (id !== t.txid) throw new Error('The network did not accept it. Try again in a minute.');
      b.txHistory?.record?.({ id: 'claim_' + t.txid.slice(0, 12), label: 'Took held money: ' + num(t.sats), source: 'v3-claim', sats: t.sats }, t.txid, 'sent');
      st.done = { ...t, side };
    } catch (e) {
      const m = String(e?.message || e);
      if (e?.code === 'TOO_SMALL') st.error = 'The amount is smaller than the network fee, so it cannot be taken from here.';
      else if (/missing.?inputs|conflict|double.?spend|already.?spent/i.test(m)) { st.error = 'It has just been taken by someone else.'; st.busy = ''; if (S === st) read(st.txid); return; }
      else st.error = /^[A-Z]/.test(m) ? m.slice(0, 200) : 'It did not work: ' + m.slice(0, 200);
    }
    st.busy = ''; if (S === st) draw();
  }

  const onWallet = () => { if (_root && !S.busy) draw(); };
  const CSS = `.cl-wrap{display:flex;justify-content:center;padding:clamp(20px,8vh,90px) 16px 40px}.cl-card{width:100%;max-width:440px;background:var(--c-bg2);border:1px solid var(--c-border2);border-radius:16px;padding:32px 24px;text-align:center;color:var(--c-text);box-sizing:border-box}
    .cl-ic{font-size:44px;line-height:1.1}.cl-card h1{font-size:22px;line-height:1.25;margin:12px 0 4px;font-weight:700}.cl-card p{font-size:15px;line-height:1.5;margin:14px 0 0;color:var(--c-text2)}.cl-card p b{color:var(--c-text)}.cl-card p.cl-dim{font-size:13px}.cl-card p.cl-err{color:var(--c-red,#f85149);overflow-wrap:anywhere}
    .cl-sum{font-size:32px;font-weight:700;margin-top:14px;color:var(--c-text);font-variant-numeric:tabular-nums}.cl-sum small{display:block;font-size:15px;font-weight:400;color:var(--c-text2);margin-top:2px}.cl-a{font-family:ui-monospace,Menlo,monospace;font-size:.92em;color:var(--c-text);white-space:nowrap}
    .cl-act{display:flex;flex-direction:column;gap:14px;margin-top:22px}.cl-btn{min-height:50px;border:0;border-radius:10px;background:var(--c-accent);color:#000;font-family:inherit;font-size:17px;font-weight:700;cursor:pointer;padding:10px 18px}.cl-btn:hover{background:var(--c-accent2)}.cl-btn:disabled{opacity:.65;cursor:default}.cl-btn:focus-visible,.cl-more:focus-visible{outline:3px solid var(--c-text);outline-offset:2px}.cl-more{font-size:14px;color:var(--c-text2);text-decoration:underline;padding:6px}`;

  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules.claim = {
    meta: { title: 'Take held money', icon: '💰', color: '#f7931a', version: '1.0.0' },
    mount(container, ctx) {
      _ctx = ctx; S = {};
      if (!document.getElementById('cl-css')) { const s = document.createElement('style'); s.id = 'cl-css'; s.textContent = CSS; document.head.appendChild(s); }
      _root = container;
      let t = String(ctx.params?.[0] || '').toLowerCase();
      // back from the wallet page: the shell remembers the page, not which money
      try { const back = JSON.parse(sessionStorage.getItem(SS)); sessionStorage.removeItem(SS); if (!t && back && Date.now() - back.at < 3600e3 && /^[0-9a-f]{64}$/.test(back.t)) { t = back.t; ctx.setParams?.([t]); } } catch {}
      _ctx.params = [t];
      window.addEventListener('bc:wallet:updated', onWallet);
      if (!/^[0-9a-f]{64}$/.test(t)) { S.problem = 'missing'; draw(); return; }
      read(t);
      Promise.resolve(bc().fx?.getRate?.()).then(q => { if (Number(q?.rate) > 0) { S.rate = 1e8 / Number(q.rate); if (!S.busy) draw(); } }).catch(() => {});
      _timer = setInterval(() => { if (!document.hidden && S.ready && !S.busy && !S.done && !S.spent) read(t); }, 60000);
    },
    unmount() { clearInterval(_timer); _seq++; window.removeEventListener('bc:wallet:updated', onWallet); _root = null; },
  };
})();
