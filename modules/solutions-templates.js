/**
 * solutions-templates.js — flow templates and setup sheets for ready-made
 * solutions (docs/plans/solutions-first-ui-plan-2026-12-10.md §5 and §6).
 *
 * Why a separate file: mindmap.js sits a few hundred bytes under its hard byte
 * ceiling and mindmap-templates.js under its own cap (local-test/flows-
 * performance-test.mjs), so new solutions live here. mindmap.js only exposes a
 * small hook (window.__bcFlowsAddSheet) and calls a sheet's optional
 * mount(modal, brd, h). `h` gives a sheet: save, toast, confirm, lib (the
 * contract library), bc, me (the wallet address), apply(values) (write the
 * form), lock() (deploy this flow's Escrow V2 without the ⋯ dialog's
 * questions) and vault(answers) (the same for the PolicyVault).
 *
 * Load order: after mindmap-templates.js (this file pushes into
 * window.BitClawMindmapTemplates). mindmap.js's _ensureTemplates, the Solutions
 * page and the home page all load it that way. If mindmap.js is not evaluated
 * yet, the sheets wait in window.__bcFlowsSheetQ and mindmap.js drains it.
 *
 * ── Money in an F2 contract (inheritance, direct deal, split, schedule) ─────
 * The money sits in an F2 template contract the setup sheet deploys: the same
 * scrypt_deploy Outbox draft the Contracts tab and the copilot build, signed by
 * the owner's wallet like any other deploy. Every spend these four rely on is
 * proven on mainnet (deploy/modules/f2-proven.json) with a BLOCK HEIGHT as the
 * time, which is why the days a person picks become heights (144 a day).
 *
 * The flow's messages stay EMPTY (and its contract steps have no instance)
 * until the lock is sent and its id is known: an empty notify does not
 * compile, so the flow cannot be published pointing nowhere. They are written
 * when the sheet is opened after the send (or the id is pasted into it): that
 * is mindmap.js's own copy of the board, so the save cannot race the two-tab
 * merge in loadBoards/saveBoards.
 *
 * ── Money in Escrow V2 / PolicyVault (safe deal, commitment, treasury, ─────
 *    company decision)
 * Those templates live in mindmap-templates.js and their sheets in mindmap.js.
 * This file extends the sheets (the function form of __bcFlowsAddSheet) with a
 * button that writes the form and deploys the contract in one go, so a person
 * never meets the ⋯ menu's constructor questions.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.BitClawSolutionsTemplates) return;

  const SITE = 'https://1bitclaw.com';
  const BLOCKS_PER_DAY = 144;
  const RUNNER_MAX_SATS = 50000;  // the runner's own default, for one that does not publish its limit
  const MIN_SHARE = 100;          // a split share smaller than this is not worth collecting
  const MIN_SATS = 1000;          // a later spend costs a few hundred sat in fees
  const DEFAULT_DAYS = 365, DEFAULT_REMIND = 30;
  const MAX_PAYMENTS = 24;        // one wait + one claim per payment

  const _chain = (n) => Array.from({ length: n - 1 }, (_, i) => ({ fromRef: 'n' + (i + 2), toRef: 'n' + (i + 1), kind: 'depends_on' }));
  const _lockFirst = (what) => 'Lock the ' + what + ' from the setup sheet and approve it in your Outbox — the messages are written once it is sent';

  const TEMPLATES = [{
    id: 'tpl_inheritance', icon: '🗝', category: 'Personal', vertical: 'inheritance',
    title: 'Inheritance — your heir can claim after a date you set',
    desc: 'Your coins stay yours: you can spend them at any time. If you have not moved them by the date you set, your heir can claim them with their own wallet. The flow tells your heir, reminds you before the date, and tells your heir again when it comes. It moves no money itself.',
    manualFields: ['Lock the coins from the setup sheet (🗝 Lock the coins) and approve it in your Outbox — the messages to your heir are written once it is sent'],
    placeholders: [{ token: '<ADDR:heir>', label: 'Heir (their address)' }],
    nodes: [
      { ref: 'n1', type: 'contract', title: 'Inheritance wallet',
        note: 'Filled in when you lock the coins from the setup sheet. You can spend them at any time; after the date, your heir can too.' },
      { ref: 'n2', type: 'workflow', title: 'Tell your heir', parentRef: 'n1',
        note: 'Written for you once the lock is sent: how much, from when, and the link to claim.',
        actionSpec: { kind: 'notify', to: ['<ADDR:heir>'], body: '' } },
      { ref: 'n3', type: 'workflow', title: 'Wait until shortly before the date', parentRef: 'n2',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+' + (DEFAULT_DAYS - DEFAULT_REMIND) + 'd>' } },
      { ref: 'n4', type: 'workflow', title: 'Remind you', parentRef: 'n3',
        actionSpec: { kind: 'notify', to: ['<ADDR:me>'],
          body: 'Reminder: your inheritance opens to your heir soon. If that is still what you want, do nothing. To push the date back, take the coins back to your wallet and set up a new inheritance: ' + SITE + '/solutions/inheritance' } },
      { ref: 'n5', type: 'workflow', title: 'Wait until the date', parentRef: 'n4',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+' + DEFAULT_DAYS + 'd>' } },
      { ref: 'n6', type: 'workflow', title: 'Tell your heir they can claim', parentRef: 'n5',
        note: 'Written for you once the lock is sent.',
        actionSpec: { kind: 'notify', to: ['<ADDR:heir>'], body: '' } },
    ],
    links: _chain(6),
  }, {
    // §6.1 — the deal with no service in the middle: an F2 arbiter_escrow.
    id: 'tpl_direct_deal', icon: '🤝', category: 'Deals', vertical: 'directdeal',
    title: 'Direct deal — escrow with an arbiter, no service in the middle',
    desc: 'You lock the price in a contract with three keys. You release it to the seller when you have what you paid for; the seller can refund you; if you two disagree, the arbiter decides. After the date you set, anyone can return the money to you. No service can move it — the flow only sends the messages.',
    manualFields: [_lockFirst('price (🔒 Lock the price)')],
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'contract', title: 'Deal escrow',
        note: 'Filled in when you lock the price from the setup sheet. Only the buyer, the seller and the arbiter can move it; after the date, anyone can return it to the buyer.' },
      { ref: 'n2', type: 'workflow', title: 'Tell the seller and the arbiter', parentRef: 'n1',
        note: 'Written for you once the lock is sent: how much, the link, and what each of them can do there.',
        actionSpec: { kind: 'notify', to: [], body: '' } },
      { ref: 'n3', type: 'workflow', title: 'Keep the link for yourself', parentRef: 'n2',
        actionSpec: { kind: 'notify', to: ['<ADDR:me>'], body: '' } },
      { ref: 'n4', type: 'workflow', title: 'Wait until the deadline', parentRef: 'n3',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+30d>' } },
      { ref: 'n5', type: 'workflow', title: 'Tell both sides the deadline has passed', parentRef: 'n4',
        actionSpec: { kind: 'notify', to: ['<ADDR:me>'], body: '' } },
    ],
    links: _chain(5),
  }, {
    // §6.2 — several people paid at once, in fixed shares: an F2 payment_splitter.
    id: 'tpl_pay_split', icon: '🍰', category: 'Payments', vertical: 'paysplit',
    title: 'Split a payment — fixed shares, paid out by a date',
    desc: 'You lock an amount for 2 to 8 people with their shares. By the date, the flow pays everyone at once; the contract only ever pays exactly those shares — not you, not anyone else. The date is the flow’s, not the contract’s: anyone can trigger the payout earlier.',
    manualFields: [_lockFirst('money (🔒 Lock the money)')],
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'contract', title: 'Split wallet',
        note: 'Filled in when you lock the money from the setup sheet. It can only pay out the shares you set.' },
      { ref: 'n2', type: 'workflow', title: 'Tell everyone their share', parentRef: 'n1',
        note: 'Written for you once the lock is sent.',
        actionSpec: { kind: 'notify', to: [], body: '' } },
      { ref: 'n3', type: 'workflow', title: 'Wait until the payout date', parentRef: 'n2',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+7d>' } },
      { ref: 'n4', type: 'workflow', title: 'Pay out the shares', parentRef: 'n3',
        note: 'Run by the flow’s runner. The contract decides the amounts; the runner only pays the fee.',
        actionSpec: { kind: 'contract_call', contractName: '', methodName: 'distribute', instanceTxid: '', executeMode: 'auto', f2Template: { key: 'payment_splitter' } } },
      { ref: 'n5', type: 'workflow', title: 'Tell everyone it was paid', parentRef: 'n4',
        actionSpec: { kind: 'notify', to: ['<ADDR:me>'], body: 'The split was paid out: everyone got their share. TX: {{prev.txid}}' } },
    ],
    links: _chain(5),
  }, {
    // §6.3 — Payments on a schedule, moved onto the F2 linear_vesting the
    // runner claims by itself. The template has ONE wait + claim; locking
    // grows it to one pair per payment.
    id: 'tpl_schedule_vesting', icon: '⏳', category: 'Payments', vertical: 'schedvest',
    title: 'Payments on a schedule — locked up front, paid on each date',
    desc: 'The same amount to the same person on a schedule: salary, rent, a vesting grant. The whole amount is locked in a contract that can only pay that person; it unlocks one payment more by each date, and the flow pays out what has unlocked. The payee can also collect it themselves at any time. You cannot take it back.',
    manualFields: [_lockFirst('payments (🔒 Lock the payments)')],
    placeholders: [],
    nodes: [
      { ref: 'n1', type: 'contract', title: 'Payment schedule',
        note: 'Filled in when you lock the payments from the setup sheet. It can only pay the payee.' },
      { ref: 'n2', type: 'workflow', title: 'Tell the payee', parentRef: 'n1',
        note: 'Written for you once the lock is sent.',
        actionSpec: { kind: 'notify', to: [], body: '' } },
      { ref: 'n3', type: 'workflow', title: 'Wait for payment 1', parentRef: 'n2',
        actionSpec: { kind: 'wait', verify: 'timer', untilTs: '<TS:+30d>' } },
      { ref: 'n4', type: 'workflow', title: 'Payment 1', parentRef: 'n3',
        note: 'Run by the flow’s runner: it collects what has unlocked for the payee. One wait and one payment per date once the lock is sent.',
        actionSpec: { kind: 'contract_call', contractName: '', methodName: 'claim', instanceTxid: '', executeMode: 'auto', f2Template: { key: 'linear_vesting' } } },
      { ref: 'n5', type: 'workflow', title: 'Tell both of you it is complete', parentRef: 'n4',
        actionSpec: { kind: 'notify', to: ['<ADDR:me>'], body: 'The payment schedule is complete: every payment was made. Last TX: {{prev.txid}}' } },
    ],
    links: _chain(5),
  }];

  /* ── helpers (the same reading of a step mindmap.js's sheet code uses) ── */
  const spec = (n) => { try { return typeof n.actionSpec === 'string' ? JSON.parse(n.actionSpec || 'null') : (n.actionSpec || null); } catch (e) { return null; } };
  const put = (n, s) => { n.actionSpec = JSON.stringify(s); };
  const steps = (brd) => ((brd && brd.nodes) || []).filter(n => n.type === 'workflow' && spec(n));
  const ofKind = (brd, k) => steps(brd).filter(n => spec(n).kind === k);
  const notifies = (brd) => ofKind(brd, 'notify');
  const calls = (brd) => ofKind(brd, 'contract_call');
  const timers = (brd) => steps(brd).filter(n => { const s = spec(n); return s.kind === 'wait' && s.verify === 'timer'; });
  const isInh = (brd) => !!brd && brd.vertical === 'inheritance';
  const shape = (brd) => isInh(brd) && notifies(brd).length === 3 && timers(brd).length === 2 && !!wallet(brd);
  const wallet = (brd) => ((brd && brd.nodes) || []).find(n => n.type === 'contract') || null;
  const heirSteps = (brd) => { const l = notifies(brd); return [l[0], l[2]]; };
  const st = (brd) => (brd.inherit = brd.inherit || {});
  const locked = (brd) => !!(brd.inherit && brd.inherit.identity);
  const isAddr = (a) => /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(String(a || ''));
  const now = () => Math.floor(Date.now() / 1000);
  const days = (brd) => Number(brd.inherit && brd.inherit.days) || DEFAULT_DAYS;
  const remind = (brd) => Number(brd.inherit && brd.inherit.remind) || DEFAULT_REMIND;
  const dateIn = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  const txidOf = (brd) => { const w = wallet(brd), t = w && w.txRef && w.txRef.txid; return /^[0-9a-f]{64}$/i.test(t || '') ? String(t).toLowerCase() : ''; };
  const setTo = (n, to) => { const s = spec(n); s.to = to.slice(); put(n, s); };
  const body = (n, text) => { const s = spec(n); s.body = text; put(n, s); };
  const whole = (v) => Math.round(Number(v) || 0);
  const need = (v, min, msg) => { const x = whole(v); if (!(x >= min)) throw new Error(msg); return x; };
  const addrs = (v) => [...new Set(String(v || '').split(/[,\s]+/).map(x => x.trim()).filter(Boolean))];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = (t) => String(t).slice(0, 8) + '…' + String(t).slice(-6);
  const uid = (p) => p + '_' + Math.random().toString(36).slice(2, 10);

  /* Before the lock the two waits are dates; after it they are the contract's
     own block heights — the heir is told on the block the script opens at. */
  function retime(brd) {
    const [t0, t1] = timers(brd);
    const d = days(brd), r = Math.max(1, Math.min(remind(brd), d - 1));
    const s1 = spec(t1), s0 = spec(t0), H = Number(brd.inherit && brd.inherit.height) || 0;
    if (H) { s1.untilHeight = H; s0.untilHeight = H - r * BLOCKS_PER_DAY; s1.untilTs = 0; s0.untilTs = 0; }
    else { delete s1.untilHeight; delete s0.untilHeight; s1.untilTs = now() + d * 86400; s0.untilTs = Math.max(now() + 3600, s1.untilTs - r * 86400); }
    put(t1, s1); put(t0, s0);
  }

  function b64url(o) {
    const bytes = new TextEncoder().encode(JSON.stringify(o));
    let bin = ''; for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  /** The Contracts page of an F2 instance: it rebuilds the contract from the identity and offers its buttons. */
  const f2link = (identity, txid) => SITE + '/contracts/f2/' + b64url(identity) + (txid ? '/' + txid : '');
  const link = (inh, txid) => f2link(inh.identity, txid);

  /** The messages to the heir, once the lock is sent. Idempotent. */
  function finalize(brd) {
    const inh = brd.inherit, w = wallet(brd);
    const txid = w && w.txRef && w.txRef.txid;
    if (!inh || !inh.identity || !/^[0-9a-f]{64}$/i.test(txid || '') || !shape(brd)) return false;
    const url = link(inh, txid), at = 'block ' + inh.height + ' (around ' + inh.date + ')';
    const [a, b] = heirSteps(brd);
    const sa = spec(a), sb = spec(b), sr = spec(notifies(brd)[1]);
    sa.to = [inh.heir]; sb.to = [inh.heir];
    sa.body = inh.owner + ' has set up an inheritance for you: ' + inh.sats + ' sat you can claim from ' + at + ', if they have not moved the coins by then. Keep this message. To claim, open ' + url + ' with your own wallet (' + inh.heir + ') and press recover.';
    sb.body = 'The inheritance from ' + inh.owner + ' is open: open ' + url + ' with your wallet (' + inh.heir + ') and press recover — the coins go to your wallet. If it says it is too early, the chain has not reached block ' + inh.height + ' yet; try again later.';
    sr.body = 'Reminder: your inheritance for ' + inh.heir + ' opens at ' + at + '. If that is still what you want, do nothing. To push the date back, open ' + url + ', press spend to take the coins back, then set up a new inheritance: ' + SITE + '/solutions/inheritance';
    put(a, sa); put(b, sb); put(notifies(brd)[1], sr);
    w._contractName = w._contractName || inh.name;
    return true;
  }

  /* ── aspects: what each sheet field reads and writes ───────────────────── */
  const frozen = (brd) => locked(brd);   // the contract already holds these values
  const ASPECTS = {
    heir: {
      find: (brd) => (shape(brd) ? heirSteps(brd) : null),
      read: (brd, list) => { const a = (spec(list[0]).to || [])[0] || ''; return /^</.test(a) ? '' : a; },
      write: (brd, list, v) => {
        if (frozen(brd)) return;
        const a = String(v || '').trim();
        for (const n of list) { const s = spec(n); s.to = [a]; put(n, s); }
        st(brd).heir = a;
      },
      touches: (brd, list) => list,
    },
    inheritAmount: {
      find: (brd) => (shape(brd) ? wallet(brd) : null),
      read: (brd) => String((brd.inherit && brd.inherit.sats) || ''),
      write: (brd, n, v) => { if (!frozen(brd)) st(brd).sats = Math.max(0, Math.round(Number(v) || 0)); },
    },
    claimDays: {
      find: (brd) => (shape(brd) ? timers(brd) : null),
      read: (brd) => String(days(brd)),
      write: (brd, list, v) => { if (frozen(brd)) return; st(brd).days = Math.max(1, Math.round(Number(v) || DEFAULT_DAYS)); retime(brd); },
      touches: (brd, list) => list,
    },
    remindDays: {
      find: (brd) => (shape(brd) ? timers(brd) : null),
      read: (brd) => String(remind(brd)),
      write: (brd, list, v) => { if (frozen(brd)) return; st(brd).remind = Math.max(1, Math.round(Number(v) || DEFAULT_REMIND)); retime(brd); },
      touches: (brd, list) => [list[0]],
    },
    inheritTxid: {
      find: (brd) => (shape(brd) ? wallet(brd) : null),
      read: (brd, n) => String((n.txRef && n.txRef.txid) || ''),
      write: (brd, n, v) => {
        const txid = String(v || '').trim().toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(txid)) return;
        n.txRef = { txid: txid, vout: 0, status: 'unconfirmed' }; n.entityRef = n.entityRef || txid;
        finalize(brd);
      },
    },
  };

  /* ── an F2 deploy, in the owner's Outbox ───────────────────────────────── */
  async function sha256(bytes) { return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)); }
  /** base58check P2PKH address → 20-byte pkh hex, or '' (a typo must not lock coins to nobody). */
  async function pkhOf(addr) {
    const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let n = 0n;
    for (const c of String(addr || '')) { const i = A.indexOf(c); if (i < 0) return ''; n = n * 58n + BigInt(i); }
    let hex = n.toString(16); if (hex.length % 2) hex = '0' + hex;
    let lead = 0; for (const c of String(addr)) { if (c === '1') lead++; else break; }
    hex = '00'.repeat(lead) + hex;
    if (hex.length !== 50 || !hex.startsWith('00')) return '';
    const raw = new Uint8Array(hex.match(/../g).map(x => parseInt(x, 16)));
    const chk = (await sha256(await sha256(raw.slice(0, 21)))).slice(0, 4);
    for (let i = 0; i < 4; i++) if (chk[i] !== raw[21 + i]) return '';
    return hex.slice(2, 42);
  }
  async function tipOf(h) {
    let tip = 0;
    try { tip = ((await h.bc.v2data.wocGet('/chain/info')) || {}).blocks | 0; } catch (e) { tip = 0; }
    if (!(tip > 800000)) throw new Error('Could not read the current block height — check your connection and try again.');
    return tip;
  }

  /**
   * Build the deploy draft of an F2 template with these constructor values.
   * The bytes queued are checked against the template rebuilt from its
   * identity (and, when the library has it, against the template's own
   * invariants: a vesting pot that holds less than it owes is refused here,
   * not discovered at the last claim).
   * @param o {key, ctor, sats, label, solution, ownerPkh, initState?}
   * @returns {Promise<{draft, identity, name}>}
   */
  async function f2Draft(brd, h, o) {
    const lib = await h.lib();
    const A = lib && lib.scriptAsm;
    if (!A || !lib.ensureF2AdapterFromIdentity || !lib.buildDeployIndex) throw new Error('The contract library did not load — try again in a moment.');
    const inst = A.instantiateTemplate(o.key, o.ctor, { sha256Hex: A.sha256HexPure });
    if ((inst.warnings || []).length) throw new Error(inst.warnings.map(w => w.text).join(' '));
    const identity = A.f2TemplateIdentity(o.key, inst);
    const built = lib.f2BuildFromIdentity(identity);
    if (!built.ok) throw new Error('The contract could not be built: ' + built.error);
    const name = A.f2ContractName(o.key, built.hex);
    await lib.ensureF2AdapterFromIdentity(name, identity, { persist: true });
    const adapter = lib.getAdapter(name);
    const initState = o.initState || {};
    const lockingScriptHex = String((adapter && adapter.createLockingScript(initState)) || '').toLowerCase();
    // Stateless: exactly the template's bytes. Stateful: those bytes, then OP_RETURN and the deploy state.
    if (!(lockingScriptHex === built.hex || (o.initState && lockingScriptHex.indexOf(built.hex + '6a') === 0))) throw new Error('The contract bytes did not match the template — nothing was queued.');
    const check = lib.f2Core && lib.f2Core.f2CheckInstance;
    if (check) {
      const r = check(A, identity, { lockingHex: lockingScriptHex, value: o.sats, genesis: true }, { sha256Hex: A.sha256HexPure });
      if (!r.ok) throw new Error('The contract would not work as set up: ' + r.issues.join('; '));
    }
    const w = wallet(brd);
    const index = lib.buildDeployIndex({ adapter, contractName: name, ownerPkh: o.ownerPkh, initState, lockingScriptHex, boardId: brd.id, nodeId: w.id });
    const draft = {
      type: 'scrypt_deploy', label: o.label,
      record: index.record, anchors: index.anchors, contract: name, initState, lockingScriptHex,
      satoshis: o.sats, sats: o.sats, source: 'v3-solutions',
      meta: {
        nodeId: w.id, boardId: brd.id, bindNodeId: w.id, contractName: name,
        templateId: index.templateId, instanceId: index.instanceId, stateHash: index.stateHash,
        contractVout: 0, protocol: 'SC|D|1', f2Template: identity, solution: o.solution,
        txPolicy: { version: 1, planRequired: true, reserveInputs: true, verifyBeforeBroadcast: true, finality: 'confirmed' },
      },
    };
    return { draft, identity, name };
  }

  /**
   * Inheritance: the lock draft. Pure apart from the scrypt library and the
   * height: every refusal is a thrown Error whose message is shown as is.
   * @returns {{draft, inherit}}
   */
  async function buildLock(brd, v, h) {
    const owner = h.me || '';
    if (!owner) throw new Error('Connect your wallet first — the coins are locked from it.');
    const heir = String(v.heir || '').trim();
    if (!isAddr(heir)) throw new Error('Enter your heir’s address (it starts with 1).');
    if (heir === owner) throw new Error('Your heir must have a different address from yours.');
    const ownerPkh = await pkhOf(owner), heirPkh = await pkhOf(heir);
    if (!heirPkh) throw new Error('That heir address has a typo — its checksum does not match. Copy it again from your heir.');
    if (!ownerPkh) throw new Error('Your wallet address could not be read.');
    const sats = Math.round(Number(v.inheritAmount) || 0);
    if (!(sats >= MIN_SATS)) throw new Error('Lock at least ' + MIN_SATS + ' sat — claiming it later costs a few hundred sat in fees.');
    const d = Math.round(Number(v.claimDays) || 0);
    if (!(d >= 1)) throw new Error('Set how many days from now your heir can claim (at least 1).');
    const r = Math.round(Number(v.remindDays) || DEFAULT_REMIND);
    const height = (await tipOf(h)) + d * BLOCKS_PER_DAY;
    const made = await f2Draft(brd, h, {
      key: 'recovery_wallet', ctor: { owner: ownerPkh, backup: heirPkh, recoverAfter: String(height) }, sats, ownerPkh, solution: 'inheritance',
      label: 'Inheritance: lock ' + sats + ' sat (heir ' + heir.slice(0, 8) + '…, from block ' + height + ')',
    });
    return { draft: made.draft, inherit: { owner, heir, sats, days: d, remind: r, height, date: dateIn(d), identity: made.identity, name: made.name } };
  }

  /** Why a queued draft will never be sent: 'rejected' | 'gone' | '' (it still may be, or it was). */
  async function draftGone(o, id) {
    let items; try { items = await o.outbox.list(); } catch (e) { return ''; }
    if (!Array.isArray(items)) return '';
    const it = items.find(x => x && x.id === id);
    if (it) return it.status === 'rejected' && !it.txid ? 'rejected' : '';
    let sent = []; try { sent = (o.history && o.history.list()) || []; } catch (e) { return ''; }
    return sent.some(x => x && (x.id === id || x.draftId === id || x.outboxId === id)) ? '' : 'gone';
  }

  /* ── the lock box: one button under a sheet's fields ───────────────────── */
  /**
   * @param o {id, label, intro (html), state() → html once locked / null, freeze: aspects to disable once locked,
   *           run(values) → false when the person cancelled; throws to show a reason,
   *           redo() → {draftId, reset()} while a queued lock is not sent / null, outbox, history, confirm}
   */
  function lockBox(modal, o) {
    const anchor = modal.querySelector('#mm-sheet-impact');
    if (!anchor) return null;
    const box = document.createElement('div');
    box.id = o.id + '-lock';
    box.style.cssText = 'font-size:11px;line-height:1.5;padding:9px 10px;border:1px solid #f7931a;border-radius:6px;margin:0 0 10px';
    anchor.parentNode.insertBefore(box, anchor);
    const values = () => { const v = {}; modal.querySelectorAll('.mm-sheet-f').forEach(el => { v[el.dataset.aspect] = el.value; }); return v; };
    /* The lock was queued but its draft is rejected or gone from the Outbox:
       without this the sheet waits for ever. A draft that was sent (it is in
       the history, or marked sent) is never offered — that would lock twice. */
    const offerRedo = async () => {
      const r = o.redo && o.redo();
      if (!r || !r.draftId || !o.outbox || typeof o.outbox.list !== 'function') return;
      const why = await draftGone(o, r.draftId);
      if (!why || !(o.redo && o.redo())) return;
      const p = document.createElement('div');
      p.style.marginTop = '6px';
      p.innerHTML = (why === 'rejected' ? 'You rejected it in the Outbox.' : 'It is no longer in the Outbox.') + ' <button id="' + o.id + '-redo-btn" style="padding:4px 10px;font-size:11px;border-radius:6px;cursor:pointer">Change the terms and lock again</button>';
      box.appendChild(p);
      p.querySelector('button').onclick = async () => {
        if (!(await o.confirm(why === 'rejected' ? 'Start the lock again?\n\nThe rejected transaction is deleted from your Outbox for good, so the money cannot be locked twice.' : 'Start the lock again?\n\nDo this only if the first transaction was never sent. If it was, its id belongs in the field above — locking again would lock a second amount.'))) return;
        const now2 = await draftGone(o, r.draftId);
        if (!now2) { paint(); return; }
        if (now2 === 'rejected') await o.outbox.remove(r.draftId);
        r.reset();
        paint();
      };
    };
    const paint = () => {
      const done = o.state();
      if (done) {
        for (const a of o.freeze || []) { const f = modal.querySelector('.mm-sheet-f[data-aspect="' + a + '"]'); if (f) f.disabled = true; }
        box.innerHTML = done;
        offerRedo();
        return;
      }
      for (const a of o.freeze || []) { const f = modal.querySelector('.mm-sheet-f[data-aspect="' + a + '"]'); if (f) f.disabled = false; }
      box.innerHTML = '<div style="margin-bottom:6px">' + o.intro + '</div>'
        + '<button id="' + o.id + '-lock-btn" style="padding:6px 14px;font-size:12px;background:#f7931a;border:none;color:#111;border-radius:6px;cursor:pointer;font-weight:600">' + esc(o.label) + '</button>'
        + '<div id="' + o.id + '-lock-err" role="alert" style="color:#f85149;margin-top:6px"></div>';
      const btn = box.querySelector('button'), err = box.querySelector('[role="alert"]');
      btn.onclick = async () => {
        err.textContent = ''; btn.disabled = true; btn.textContent = '⟳ Preparing…';
        let ok = false;
        try { ok = (await o.run(values())) !== false; } catch (e) { err.textContent = (e && e.message) || String(e); }
        if (ok) paint(); else { btn.disabled = false; btn.textContent = o.label; }
      };
    };
    paint();
    return paint;
  }

  /* ── the inheritance sheet ─────────────────────────────────────────────── */
  const SHEET = {
    title: 'Inheritance',
    intro: 'Your coins go into a contract only you can spend — until the date you set. After it, your heir can claim them too. Renew before the date and nothing changes. Fill these in, then lock the coins.',
    fields: [
      { aspect: 'title',         label: 'What is this for?', hint: 'Your heir sees this. "For Anna, if something happens to me" beats "inheritance".', kind: 'text' },
      { aspect: 'heir',          label: 'Heir', hint: 'Their address. Only their wallet can claim, so make sure they keep it.', kind: 'address' },
      { aspect: 'inheritAmount', label: 'Amount to lock', hint: 'In satoshis. It stays yours: you can take it back at any time before your heir claims.', kind: 'sats' },
      { aspect: 'claimDays',     label: 'Days from now until your heir can claim', hint: 'Counted in blocks (144 a day), so the exact moment may move by a few hours.', kind: 'days' },
      { aspect: 'remindDays',    label: 'Remind me this many days before', hint: 'Time to renew if you are still around.', kind: 'days' },
      { aspect: 'inheritTxid',   label: 'Inheritance wallet (filled in for you)', hint: 'Leave this empty. Press Lock the coins below and approve it in your Outbox — its id appears here once it is sent.', kind: 'txid' },
    ],
    mount(modal, brd, h) {
      if (!shape(brd)) return;
      lockBox(modal, {
        id: 'sol-inh', label: '🗝 Lock the coins', freeze: ['heir', 'inheritAmount', 'claimDays', 'remindDays'],
        intro: 'The flow only sends messages. The coins are locked by one transaction from your wallet: you can spend them at any time; after the date, so can your heir.',
        state: () => {
          const inh = brd.inherit || {}, txid = txidOf(brd);
          if (txid && finalize(brd)) { try { h.save(); } catch (e) {} }
          if (!locked(brd)) return null;
          return txid
            ? '<b>✓ Locked.</b> ' + esc(inh.sats) + ' sat, your heir can claim from block ' + esc(inh.height) + ' (around ' + esc(inh.date) + '). <a href="' + esc(link(inh, txid)) + '" target="_blank" rel="noopener">Open the inheritance wallet</a>. The messages to your heir are written — publish the flow to send the first one.'
            : '<b>Waiting for the lock to be sent.</b> Approve it in your <a href="/outbox">Outbox</a>. The messages to your heir are written once it is sent — come back to this sheet then.';
        },
        redo: () => (!locked(brd) || txidOf(brd) ? null : { draftId: brd.inherit.draftId, reset() {
          const i = brd.inherit; brd.inherit = { heir: i.heir, sats: i.sats, days: i.days, remind: i.remind };
          retime(brd); brd.updatedAt = Date.now(); h.save();
        } }),
        outbox: h.bc && h.bc.outbox, history: h.bc && h.bc.txHistory, confirm: h.confirm,
        run: async (v) => {
          const { draft, inherit } = await buildLock(brd, v, h);
          const ok = await h.confirm('Lock ' + inherit.sats + ' sat in an inheritance wallet?\n\nYou can spend them at any time. From block ' + inherit.height + ' (around ' + inherit.date + ') ' + inherit.heir + ' can claim them too, if you have not moved them.\n\nThis puts one transaction in your Outbox for you to approve.');
          if (!ok) return false;
          const added = await h.bc.outbox.addDraft(draft);
          brd.inherit = Object.assign(inherit, { draftId: (added && added.id) || null, lockedAt: Date.now() });
          for (const n of heirSteps(brd)) { const s = spec(n); s.to = [inherit.heir]; put(n, s); }
          retime(brd);
          brd.updatedAt = Date.now();
          h.save();
          h.toast('The lock is in your Outbox — approve it there.', '🗝');
        },
      });
    },
  };

  /* ══ §6 — direct deal, split, schedule: one F2 contract each ═════════════
   * Each is described once (D below): the template it fits (shape), how the
   * sheet's answers become constructor values (plan), what changes in the
   * flow once the lock is queued (arm: who is told, the waits become the
   * contract's heights) and once it is sent (write: the messages, the
   * contract steps' instance). The answers live on brd.f2v until the lock,
   * the lock itself on brd.f2lock. */
  const f2Locked = (brd) => !!(brd && brd.f2lock && brd.f2lock.identity);
  const fv = (brd) => (brd.f2v = brd.f2v || {});
  const atHeight = (n, h) => { const s = spec(n); s.untilHeight = h; s.untilTs = 0; put(n, s); };
  const atDays = (n, d) => { if (!n) return; const s = spec(n); s.untilTs = now() + Math.max(0, d) * 86400; put(n, s); };
  const intoCalls = (brd, lk, txid) => { for (const n of calls(brd)) { const s = spec(n); s.instanceTxid = txid; s.f2Template = lk.identity; s.contractName = lk.name; put(n, s); } };
  const titleOf = (brd) => '"' + String(brd.title || 'this').replace(/^\W+\s*/, '').slice(0, 80) + '"';
  async function needPkh(addr, who) {
    const p = await pkhOf(String(addr || '').trim());
    if (!p) throw new Error('Enter ' + who + '’s address — that one does not look right (a typo?). It starts with 1.');
    return p;
  }

  /** "address share" per line (or "address:share") → [{addr, share}]. */
  function parseShares(text) {
    return String(text || '').split(/[\n;]+/).map(l => l.trim()).filter(Boolean).map(l => {
      const m = /^(\S+?)[\s:]+(\d+)\s*$/.exec(l) || [null, l, ''];
      return { addr: m[1], share: Number(m[2]) || 0 };
    });
  }

  /* One more wait + payment for each payment after the first, chained in
     order, with the closing message moved to the end. */
  function growPairs(brd, count) {
    const [t0] = timers(brd), [c0] = calls(brd), fin = notifies(brd)[1];
    if (!t0 || !c0 || !fin || timers(brd).length !== 1 || calls(brd).length !== 1) return;
    const clone = (n, parentId, title) => Object.assign(JSON.parse(JSON.stringify(n)), { id: uid('node'), parentId, title, x: null, y: null, txRef: null, createdAt: Date.now(), updatedAt: Date.now() });
    const link = (fromId, toId) => (brd.links = brd.links || []).push({ id: uid('lnk'), fromId, toId, kind: 'depends_on', createdAt: Date.now() });
    t0.title = 'Wait for payment 1'; c0.title = 'Payment 1 of ' + count;
    let prev = c0;
    for (let k = 2; k <= count; k++) {
      const t = clone(t0, prev.id, 'Wait for payment ' + k), c = clone(c0, t.id, 'Payment ' + k + ' of ' + count);
      brd.nodes.push(t, c); link(t.id, prev.id); link(c.id, t.id);
      prev = c;
    }
    brd.links = (brd.links || []).filter(l => !(l.fromId === fin.id && l.toId === c0.id));
    fin.parentId = prev.id; link(fin.id, prev.id);
  }

  /* growPairs undone, for a schedule whose lock was never sent. */
  function shrinkPairs(brd) {
    const ts = timers(brd), cs = calls(brd), fin = notifies(brd)[1];
    if (ts.length < 2 || !fin) return;
    const gone = new Set(ts.slice(1).concat(cs.slice(1)).map(n => n.id));
    brd.nodes = brd.nodes.filter(n => !gone.has(n.id));
    brd.links = (brd.links || []).filter(l => !gone.has(l.fromId) && !gone.has(l.toId));
    fin.parentId = cs[0].id;
    brd.links.push({ id: uid('lnk'), fromId: fin.id, toId: cs[0].id, kind: 'depends_on', createdAt: Date.now() });
  }

  const DEAL = {
    vertical: 'directdeal', key: 'arbiter_escrow', solution: 'direct-deal', label: '🔒 Lock the price',
    shape: (brd) => !!wallet(brd) && notifies(brd).length === 3 && timers(brd).length === 1,
    freeze: ['ddSeller', 'ddArbiter', 'ddAmount', 'ddDays'],
    intro: 'The flow only sends messages. The price is locked by one transaction from your wallet into a contract only the three of you can move — no service, 1BitClaw included.',
    retime: (brd) => atDays(timers(brd)[0], whole(fv(brd).ddDays || 30)),
    async plan(brd, v, c) {
      const seller = String(v.ddSeller || '').trim(), arbiter = String(v.ddArbiter || '').trim();
      const sPkh = await needPkh(seller, 'the seller'), aPkh = await needPkh(arbiter, 'the arbiter');
      if (new Set([c.me, seller, arbiter]).size < 3) throw new Error('You (the buyer), the seller and the arbiter must be three different addresses.');
      const sats = need(v.ddAmount, MIN_SATS, 'Lock at least ' + MIN_SATS + ' sat — moving it later costs a few hundred sat in fees.');
      const d = need(v.ddDays, 1, 'Set how many days the deal has (at least 1).');
      const height = (await c.tip()) + d * BLOCKS_PER_DAY, date = dateIn(d);
      return {
        ctor: { buyer: c.mePkh, seller: sPkh, arbiter: aPkh, timeout: String(height) }, sats,
        label: 'Direct deal: lock ' + sats + ' sat (seller ' + seller.slice(0, 8) + '…)',
        ask: 'Lock ' + sats + ' sat in a deal escrow?\n\nYou release it to ' + seller + ' when you have what you paid for. The seller can refund you; if you disagree, ' + arbiter + ' decides. From block ' + height + ' (around ' + date + ') anyone can return it to you.\n\nThis puts one transaction in your Outbox for you to approve.',
        lock: { seller, arbiter, height, date },
      };
    },
    arm(brd, lk) {
      const [a, b, c] = notifies(brd);
      setTo(a, [lk.seller, lk.arbiter]); setTo(b, [lk.me]); setTo(c, [lk.me, lk.seller]);
      atHeight(timers(brd)[0], lk.height);
    },
    write(brd, lk, url) {
      const [a, b, c] = notifies(brd), what = titleOf(brd), at = 'block ' + lk.height + ' (around ' + lk.date + ')';
      body(a, lk.me + ' has locked ' + lk.sats + ' sat for ' + what + ' in a deal escrow: ' + url + ' — Seller (' + lk.seller + '): once the buyer has what they paid for, they release it to you; if you cannot deliver, open the link with your wallet and press refund. Arbiter (' + lk.arbiter + '): if the two disagree, you decide there — release pays the seller, refund returns the money to the buyer. From ' + at + ' anyone can return it to the buyer.');
      body(b, 'Your deal escrow for ' + what + ' holds ' + lk.sats + ' sat: ' + url + ' — when you have what you paid for, open it with your wallet and press release: that pays the seller. If something goes wrong, the seller or the arbiter can refund you; from ' + at + ' you can take it back yourself with reclaim.');
      body(c, 'The deal ' + what + ' has reached its deadline (' + at + '). If the money is still in the escrow, anyone can now return it to the buyer: open ' + url + ' and press reclaim.');
    },
    done: (lk, url) => esc(lk.sats) + ' sat are in the deal escrow; from block ' + esc(lk.height) + ' (around ' + esc(lk.date) + ') anyone can return them to you. <a href="' + esc(url) + '" target="_blank" rel="noopener">Open the deal escrow</a>. The messages are written — publish the flow to send them.',
  };

  const SPLIT = {
    vertical: 'paysplit', key: 'payment_splitter', solution: 'split', label: '🔒 Lock the money',
    shape: (brd) => !!wallet(brd) && notifies(brd).length === 2 && timers(brd).length === 1 && calls(brd).length === 1,
    freeze: ['spTo', 'spAmount', 'spDays'],
    intro: 'The money is locked by one transaction from your wallet. From then on the contract can only pay it out in exactly these shares — not to you, not to anyone else.',
    retime: (brd) => atDays(timers(brd)[0], whole(fv(brd).spDays || 7)),
    async plan(brd, v, c) {
      const rows = parseShares(v.spTo);
      if (rows.length < 2 || rows.length > 8) throw new Error('Name 2 to 8 people, one per line: their address, a space, their share (for example 1Abc… 50).');
      for (const r of rows) {
        r.pkh = await needPkh(r.addr, r.addr.slice(0, 10) + '…');
        if (!(Number.isInteger(r.share) && r.share >= 1)) throw new Error('Each share must be a whole number, at least 1 — check the line for ' + r.addr + '.');
      }
      if (new Set(rows.map(r => r.addr)).size < rows.length) throw new Error('The same address is listed twice.');
      const sats = need(v.spAmount, MIN_SATS, 'Lock at least ' + MIN_SATS + ' sat.');
      const d = Math.max(0, whole(v.spDays));
      const height = (await c.tip()) + Math.max(1, d * BLOCKS_PER_DAY), date = dateIn(d);
      const total = rows.reduce((s, r) => s + r.share, 0);
      for (const r of rows) { const x = Math.floor(sats * r.share / total); if (x < MIN_SHARE) throw new Error(r.addr + ' would get ' + x + ' sat — too little to be worth spending. Lock more, or give them a bigger share (at least ' + MIN_SHARE + ' sat each).'); }
      return {
        ctor: { recipients: rows.map(r => r.pkh + ':' + r.share).join(', ') }, sats,
        label: 'Split: lock ' + sats + ' sat for ' + rows.length + ' people',
        ask: 'Lock ' + sats + ' sat to be split?\n\n' + rows.map(r => r.addr + ' — ' + r.share + '/' + total).join('\n') + '\n\nThe flow pays everyone at once at block ' + height + ' (around ' + date + ') at the latest. The contract has no date of its own: anyone can trigger the payout earlier, in these same shares. You cannot take it back: once locked, it only ever goes out in these shares.\n\nThis puts one transaction in your Outbox for you to approve.',
        lock: { rows: rows.map(r => ({ addr: r.addr, share: r.share })), total, height, date },
      };
    },
    arm(brd, lk) {
      const to = lk.rows.map(r => r.addr), [a, b] = notifies(brd);
      setTo(a, to); setTo(b, [...new Set([lk.me].concat(to))]);
      atHeight(timers(brd)[0], lk.height);
    },
    write(brd, lk, url, txid) {
      intoCalls(brd, lk, txid);
      const shares = lk.rows.map(r => r.addr + ' ' + Math.round(100 * r.share / lk.total) + '%').join(', ');
      body(notifies(brd)[0], lk.me + ' has locked ' + lk.sats + ' sat for ' + titleOf(brd) + ', to be split: ' + shares + '. It is paid to all of you at once around ' + lk.date + ' (block ' + lk.height + '), and nobody can change who gets what. Any of you can also pay it out yourself, at any time: open ' + url + ' and press distribute.');
    },
    done: (lk, url) => esc(lk.sats) + ' sat are locked for ' + lk.rows.length + ' people, paid out by block ' + esc(lk.height) + ' (around ' + esc(lk.date) + '). <a href="' + esc(url) + '" target="_blank" rel="noopener">Open the split wallet</a>. The messages are written — publish the flow (Publish &amp; Run unattended) so the runner pays it out.',
  };

  const VEST = {
    vertical: 'schedvest', key: 'linear_vesting', solution: 'schedule', label: '🔒 Lock the payments',
    shape: (brd) => !!wallet(brd) && notifies(brd).length === 2 && timers(brd).length >= 1 && timers(brd).length === calls(brd).length,
    freeze: ['svPayee', 'svAmount', 'svCount', 'svStartDays', 'svEveryDays'],
    intro: 'The whole amount is locked by one transaction from your wallet. It unlocks for the payee bit by bit — one payment more by each date — and the flow pays out what has unlocked on each date. <b>You cannot take it back.</b>',
    retime: (brd) => atDays(timers(brd)[0], whole(fv(brd).svStartDays || 30)),
    async plan(brd, v, c) {
      const payee = String(v.svPayee || '').trim();
      const pPkh = await needPkh(payee, 'the payee');
      if (payee === c.me) throw new Error('The payee must have a different address from yours.');
      const amount = need(v.svAmount, 500, 'Pay at least 500 sat each time.');
      const count = whole(v.svCount);
      if (!(count >= 1 && count <= MAX_PAYMENTS)) throw new Error('Set 1 to ' + MAX_PAYMENTS + ' payments. For more, start a second schedule later.');
      const start = Math.max(0, whole(v.svStartDays)), every = need(v.svEveryDays, 1, 'Set how many days apart the payments are (at least 1).');
      const P = every * BLOCKS_PER_DAY, H1 = (await c.tip()) + Math.max(1, start * BLOCKS_PER_DAY), total = count * amount;
      const date = dateIn(start), last = dateIn(start + (count - 1) * every);
      // vested(t) = (t − (H1 − P)) · total / (count · P): exactly k payments by the k-th date.
      return {
        ctor: { beneficiary: pPkh, start: String(H1 - P), duration: String(count * P), total: String(total) }, sats: total, initState: { claimed: 0 },
        label: 'Payments: lock ' + total + ' sat for ' + payee.slice(0, 8) + '… (' + count + ' × ' + amount + ')',
        ask: 'Lock ' + total + ' sat for ' + count + ' payment(s) of ' + amount + ' sat to ' + payee + '?\n\nThe first is due at block ' + H1 + ' (around ' + date + '), then one every ' + every + ' day(s), the last around ' + last + '. The money unlocks for the payee bit by bit, and they can collect what has unlocked at any time.\n\nYou cannot take it back: once locked, it can only ever go to the payee.\n\nThis puts one transaction in your Outbox for you to approve.',
        lock: { payee, amount, count, every, H1, P, date, last },
      };
    },
    arm(brd, lk) {
      growPairs(brd, lk.count);
      timers(brd).forEach((t, i) => atHeight(t, lk.H1 + i * lk.P));
      const [a, b] = notifies(brd);
      setTo(a, [lk.payee]); setTo(b, [lk.me, lk.payee]);
    },
    write(brd, lk, url, txid) {
      intoCalls(brd, lk, txid);
      body(notifies(brd)[0], lk.me + ' has set up ' + lk.count + ' payment(s) of ' + lk.amount + ' sat for you (' + titleOf(brd) + '). The money is locked in a contract that can only pay you: the first is due around ' + lk.date + ' (block ' + lk.H1 + '), then one every ' + lk.every + ' day(s), the last around ' + lk.last + '. They come to your wallet by themselves; you can also collect what has unlocked at any time: open ' + url + ' and press claim.');
    },
    done: (lk, url) => esc(lk.count) + ' × ' + esc(lk.amount) + ' sat are locked for the payee, from block ' + esc(lk.H1) + ' (around ' + esc(lk.date) + ') to around ' + esc(lk.last) + '. <a href="' + esc(url) + '" target="_blank" rel="noopener">Open the payment schedule</a>. The messages are written — publish the flow (Publish &amp; Run unattended) so the runner pays each date.',
  };

  /** Once the lock is sent: the messages and the contract steps. Idempotent. */
  function finalizeF2(brd, D) {
    const lk = brd.f2lock, txid = txidOf(brd);
    if (!f2Locked(brd) || lk.key !== D.key || !txid || !D.shape(brd)) return false;
    D.write(brd, lk, f2link(lk.identity, txid), txid);
    const w = wallet(brd); w._contractName = w._contractName || lk.name;
    return true;
  }

  /* The runner pays only from contracts up to its published limit (/health → f2Exec.maxContractSats). */
  async function runnerCap(h) {
    try {
      const net = h.bc.net, r = (net.listServices('workflow-runner') || [])[0];
      const x = r && await net.serviceHealthRaw(r);
      return Number(x && x.f2Exec && x.f2Exec.maxContractSats) || RUNNER_MAX_SATS;
    } catch (e) { return RUNNER_MAX_SATS; }
  }

  /** The sheet's answers → the queued deploy + what the board records. Throws with the reason. */
  async function lockF2(brd, v, h, D) {
    const me = h.me || '';
    if (!me) throw new Error('Connect your wallet first — the money is locked from it.');
    const mePkh = await pkhOf(me);
    if (!mePkh) throw new Error('Your wallet address could not be read.');
    const p = await D.plan(brd, v, { me, mePkh, tip: () => tipOf(h) });
    if (calls(brd).length) {   // the runner makes these payments
      const cap = await runnerCap(h);
      if (p.sats > cap) throw new Error('The service pays out only from a contract holding up to ' + cap + ' sat, and this one would hold ' + p.sats + '. Lower the amount, or make several smaller ones.');
    }
    const made = await f2Draft(brd, h, { key: D.key, ctor: p.ctor, sats: p.sats, initState: p.initState, ownerPkh: mePkh, solution: D.solution, label: p.label });
    return { draft: made.draft, ask: p.ask, lock: Object.assign(p.lock, { key: D.key, identity: made.identity, name: made.name, sats: p.sats, me }) };
  }

  const valAspect = (D, k, dflt) => ({
    find: (brd) => (brd && brd.vertical === D.vertical && D.shape(brd) ? brd : null),
    read: (brd) => { const x = (brd.f2v || {})[k]; return String(x != null && x !== '' ? x : dflt); },
    write: (brd, _, v) => { if (f2Locked(brd)) return; fv(brd)[k] = String(v == null ? '' : v).trim(); D.retime(brd); },
    touches: () => [],
  });
  const txidAspect = (D) => ({
    find: (brd) => (brd && brd.vertical === D.vertical && D.shape(brd) ? wallet(brd) : null),
    read: (brd, n) => String((n.txRef && n.txRef.txid) || ''),
    write: (brd, n, v) => {
      const txid = String(v || '').trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(txid)) return;
      n.txRef = { txid: txid, vout: 0, status: 'unconfirmed' }; n.entityRef = n.entityRef || txid;
      finalizeF2(brd, D);
    },
  });

  function f2Sheet(D, title, intro, fields) {
    return {
      title, intro, fields,
      mount(modal, brd, h) {
        if (!D.shape(brd)) return;
        lockBox(modal, {
          id: 'sol-f2', label: D.label, intro: D.intro, freeze: D.freeze,
          state: () => {
            const txid = txidOf(brd);
            if (txid && finalizeF2(brd, D)) { try { h.save(); } catch (e) {} }
            if (!f2Locked(brd)) return null;
            return txid ? '<b>✓ Locked.</b> ' + D.done(brd.f2lock, f2link(brd.f2lock.identity, txid))
              : '<b>Waiting for the lock to be sent.</b> Approve it in your <a href="/outbox">Outbox</a>. The messages are written once it is sent — come back to this sheet then.';
          },
          redo: () => (!f2Locked(brd) || txidOf(brd) ? null : { draftId: brd.f2lock.draftId, reset() {
            delete brd.f2lock; shrinkPairs(brd);
            for (const t of timers(brd)) { const s = spec(t); delete s.untilHeight; put(t, s); }
            D.retime(brd); brd.updatedAt = Date.now(); h.save();
          } }),
          outbox: h.bc && h.bc.outbox, history: h.bc && h.bc.txHistory, confirm: h.confirm,
          run: async (v) => {
            const r = await lockF2(brd, v, h, D);
            if (!(await h.confirm(r.ask))) return false;
            const added = await h.bc.outbox.addDraft(r.draft);
            const keep = {}; for (const k of D.freeze) if (k in v) keep[k] = String(v[k]).trim();
            brd.f2v = Object.assign(fv(brd), keep);
            brd.f2lock = Object.assign(r.lock, { draftId: (added && added.id) || null, lockedAt: Date.now() });
            D.arm(brd, brd.f2lock);
            brd.updatedAt = Date.now();
            h.save();
            h.toast('The lock is in your Outbox — approve it there.', '🔒');
          },
        });
      },
    };
  }
  const TXID_HINT = 'Leave this empty. Press the lock button below and approve it in your Outbox — its id appears here once it is sent.';

  const F2_SHEETS = [
    ['directdeal', f2Sheet(DEAL, 'Direct deal',
      'You are the buyer: you lock the price in a contract with three keys — yours, the seller’s and an arbiter’s. No service can move it. Fill these in, then lock the price.', [
        { aspect: 'title',     label: 'What is this deal for?', hint: 'The seller and the arbiter see this. "Logo design, final files" beats "deal".', kind: 'text' },
        { aspect: 'ddSeller',  label: 'Seller', hint: 'Paid when you (or the arbiter) release the money. They can also refund you.', kind: 'address' },
        { aspect: 'ddArbiter', label: 'Arbiter', hint: 'Someone you both trust. They can release to the seller or refund you — use them only if you disagree.', kind: 'address' },
        { aspect: 'ddAmount',  label: 'Price', hint: 'In satoshis, locked from your wallet.', kind: 'sats' },
        { aspect: 'ddDays',    label: 'Days until you can take it back', hint: 'If nobody has released or refunded it by then, anyone can return the money to you.', kind: 'days' },
        { aspect: 'ddTxid',    label: 'Deal escrow (filled in for you)', hint: TXID_HINT, kind: 'txid' },
      ]), {
      ddSeller: valAspect(DEAL, 'ddSeller', ''), ddArbiter: valAspect(DEAL, 'ddArbiter', ''),
      ddAmount: valAspect(DEAL, 'ddAmount', ''), ddDays: valAspect(DEAL, 'ddDays', '30'), ddTxid: txidAspect(DEAL),
    }],
    ['paysplit', f2Sheet(SPLIT, 'Split a payment',
      'You lock an amount for 2 to 8 people and their shares. By the date the flow pays everyone at once; the contract cannot pay anything else, but it has no date of its own — anyone can trigger the payout earlier. Fill these in, then lock the money.', [
        { aspect: 'title',    label: 'What is this money for?', hint: 'Everyone in the split sees this. "Gig fee, 14 March" beats "split".', kind: 'text' },
        { aspect: 'spTo',     label: 'Who gets what', hint: 'One person per line: their address, a space, their share. "1Abc… 50" and "1Def… 50" split it in half. The last one also gets the rounding.', kind: 'text' },
        { aspect: 'spAmount', label: 'Amount to split', hint: 'In satoshis, locked from your wallet.', kind: 'sats' },
        { aspect: 'spDays',   label: 'Days until it is paid out', hint: '0 pays out as soon as the lock is confirmed.', kind: 'days' },
        { aspect: 'spTxid',   label: 'Split wallet (filled in for you)', hint: TXID_HINT, kind: 'txid' },
      ]), {
      spTo: valAspect(SPLIT, 'spTo', ''), spAmount: valAspect(SPLIT, 'spAmount', ''), spDays: valAspect(SPLIT, 'spDays', '7'), spTxid: txidAspect(SPLIT),
    }],
    ['schedvest', f2Sheet(VEST, 'Payments on a schedule',
      'The whole amount is locked up front in a contract that can only pay the payee. It unlocks one payment more by each date, and the flow pays it out. Fill these in, then lock the payments.', [
        { aspect: 'title',       label: 'What is this schedule for?', hint: 'The payee sees this. "Design retainer, monthly" beats "vesting".', kind: 'text' },
        { aspect: 'svPayee',     label: 'Who gets paid', hint: 'Their address. Every payment goes there, and nowhere else.', kind: 'address' },
        { aspect: 'svAmount',    label: 'Amount each time', hint: 'In satoshis. The lock is this times the number of payments.', kind: 'sats' },
        { aspect: 'svCount',     label: 'Number of payments', hint: 'How many dates, 1 to ' + MAX_PAYMENTS + '. For more, start a second schedule later.', kind: 'count' },
        { aspect: 'svStartDays', label: 'First payment, in days from now', hint: 'Counted in blocks (144 a day), so a date may move by a few hours.', kind: 'days' },
        { aspect: 'svEveryDays', label: 'Days between payments', hint: '30 for monthly, 7 for weekly.', kind: 'days' },
        { aspect: 'svTxid',      label: 'Payment schedule (filled in for you)', hint: TXID_HINT, kind: 'txid' },
      ]), {
      svPayee: valAspect(VEST, 'svPayee', ''), svAmount: valAspect(VEST, 'svAmount', ''), svCount: valAspect(VEST, 'svCount', '12'),
      svStartDays: valAspect(VEST, 'svStartDays', '30'), svEveryDays: valAspect(VEST, 'svEveryDays', '30'), svTxid: txidAspect(VEST),
    }],
  ];

  /* ══ Escrow V2 / PolicyVault sheets: lock from the sheet ═════════════════
   * The deploy itself is mindmap.js's (h.lock / h.vault — the same code the ⋯
   * menu runs). What this adds: the checks a person can fix in the form, the
   * form written first, and the sheet knowing a deploy was queued. */
  const RAIL_FIELD = { escrow2: 'escrowInstanceTxid', vault: 'vaultInstanceTxid' };
  const railSteps = (brd, rail) => ofKind(brd, 'payment').filter(n => (spec(n).rail || spec(n).payRail) === rail);
  const railTxid = (brd, rail) => { for (const n of railSteps(brd, rail)) { const t = String(spec(n)[RAIL_FIELD[rail]] || ''); if (/^[0-9a-f]{64}$/i.test(t)) return t; } return ''; };
  const railQueued = (brd, rail) => !!(brd.solRail && brd.solRail[rail]);

  /* Run fn and report the rail deploy it queued, if any. mindmap.js's deploy
     reports a refusal in its own dialog and returns nothing either way. */
  async function queuedBy(h, fn) {
    const ob = h.bc && h.bc.outbox;
    if (!ob || typeof ob.addDraft !== 'function') { await fn(); return null; }
    const orig = ob.addDraft;
    let got = null;
    ob.addDraft = function (d) { const r = orig.apply(this, arguments); if (d && d.meta && d.meta.action === 'wf_rail_deploy') got = { d, r }; return r; };
    try { await fn(); } finally { ob.addDraft = orig; }
    if (!got) return null;
    let r = null; try { r = await got.r; } catch (e) { r = null; }
    return { id: (r && r.id) || got.d.id || '' };
  }

  /* The contract is built from the board, the checks read the form: before any
     money is locked the two must say the same people and the same amount. */
  function sameAsForm(v, h) {
    for (const f of ((h.read && h.read()) || { fields: [] }).fields) {
      if (!f.present || !(f.aspect in v) || (f.kind !== 'address' && f.kind !== 'sats')) continue;
      const a = String(v[f.aspect]).trim(), same = f.kind === 'sats' ? whole(a) === whole(f.value) : a === f.value;
      if (!same) throw new Error('“' + f.label + '” in the flow does not match this form, so nothing was locked. Reload the page and try again.');
    }
  }

  function railMount(cfg) {
    return function mount(modal, brd, h) {
      if (!railSteps(brd, cfg.rail).length) return;
      lockBox(modal, {
        id: 'sol-rail', label: cfg.label, intro: cfg.intro, freeze: cfg.freeze,
        state: () => {
          const txid = railTxid(brd, cfg.rail);
          if (txid) return '<b>✓ Done.</b> ' + cfg.done + ' <code>' + esc(short(txid)) + '</code>. Publish the flow (Review &amp; Prepare → Publish &amp; Run unattended) to start.';
          if (railQueued(brd, cfg.rail)) return '<b>Waiting for the deploy to be sent.</b> Approve it in your <a href="/outbox">Outbox</a>; its id is filled in here and in the flow once it is sent. ';
          return null;
        },
        redo: () => (railTxid(brd, cfg.rail) || !railQueued(brd, cfg.rail) ? null : {
          draftId: brd.solRail[cfg.rail].draftId, reset() { delete brd.solRail[cfg.rail]; brd.updatedAt = Date.now(); h.save(); },
        }),
        outbox: h.bc && h.bc.outbox, history: h.bc && h.bc.txHistory, confirm: h.confirm,
        run: async (v) => {
          if (!h.me) throw new Error('Connect your wallet first — the money is locked from it.');
          await cfg.check(v, h);
          const answers = cfg.answers ? await cfg.answers(v, h) : null;
          h.apply(v);
          sameAsForm(v, h);
          const q = await queuedBy(h, () => (cfg.rail === 'vault' ? h.vault(answers) : h.lock()));
          if (!q) throw new Error('Nothing was queued — the message shown says why.');
          (brd.solRail = brd.solRail || {})[cfg.rail] = { at: Date.now(), draftId: q.id };
          brd.updatedAt = Date.now();
          h.save();
        },
      });
    };
  }

  async function dealCheck(v, h) {
    const s = String(v.dealSeller || '').trim(), b = String(v.dealBuyer || '').trim(), a = String(v.dealArbiter || '').trim();
    await needPkh(s, 'the seller'); await needPkh(b, 'the buyer'); await needPkh(a, 'the arbiter');
    if (new Set([s, b, a]).size < 3) throw new Error('The seller, the buyer and the arbiter must be three different addresses.');
    if (b !== h.me) throw new Error('The price is locked from your wallet, so you are the buyer: set Buyer to your own address (' + h.me + '). If you are the seller, send the buyer ' + SITE + '/solutions/safe-deal instead.');
    need(v.escrowAmount, MIN_SATS, 'Lock at least ' + MIN_SATS + ' sat.');
  }
  async function stakeCheck(v, h) {
    const r = String(v.referee || '').trim(), c = String(v.charity || '').trim();
    await needPkh(r, 'the referee'); await needPkh(c, 'whoever gets the stake if you miss');
    if (r === h.me || c === h.me) throw new Error('The referee and whoever gets the stake must not be you.');
    if (r === c) throw new Error('The referee must not be the one who gets the stake if you miss — they would be paid for saying you missed.');
    need(v.escrowAmount, MIN_SATS, 'Lock at least ' + MIN_SATS + ' sat.');
  }

  // The treasury vault: who it may pay and its limits — kept on the board
  // until the vault is deployed, then fixed (the vault holds them).
  const VAULT_KEYS = ['vPayees', 'vMaxEach', 'vMonthCap', 'vBudget', 'vBackDays'];
  const VAULT_DEFAULT = { vPayees: '', vMaxEach: '10000', vMonthCap: '40000', vBudget: '40000', vBackDays: '365' };
  const vaultFixed = (brd) => !!(railTxid(brd, 'vault') || railQueued(brd, 'vault'));
  const VAULT_ASPECTS = {};
  for (const k of VAULT_KEYS) {
    VAULT_ASPECTS[k] = {
      find: (brd) => (railSteps(brd, 'vault').length ? brd : null),
      read: (brd) => { const x = (brd.vaultPlan || {})[k]; return String(x != null && x !== '' ? x : VAULT_DEFAULT[k]); },
      write: (brd, _, v) => { if (!vaultFixed(brd)) (brd.vaultPlan = brd.vaultPlan || {})[k] = k === 'vPayees' ? addrs(v).join(', ') : String(Math.max(0, whole(v))); },
      touches: () => [],
    };
  }
  const VAULT_FIELDS = [
    { aspect: 'vPayees',   label: 'Who the treasury may pay', hint: 'One address per payee, comma-separated. The vault refuses every other address, whatever the vote says.', kind: 'addresses' },
    { aspect: 'vMaxEach',  label: 'Most it pays at once', hint: 'In satoshis. No single payment can be larger.', kind: 'sats' },
    { aspect: 'vMonthCap', label: 'Most it pays in 30 days', hint: 'In satoshis, all payments together.', kind: 'sats' },
    { aspect: 'vBudget',   label: 'Amount to put in', hint: 'In satoshis, from your wallet, when you create the vault.', kind: 'sats' },
    { aspect: 'vBackDays', label: 'Days until you can take back what is left', hint: 'Until then nobody — you included — can take money out except an approved payment. If the service stops, this is when the money comes back to you.', kind: 'days' },
  ];
  /** The sheet's vault answers → mindmap.js's PolicyVault setup answers. */
  async function vaultAnswers(v, h) {
    const payees = addrs(v.vPayees);
    if (!payees.length) throw new Error('Name at least one address the treasury may pay.');
    for (const a of payees) await needPkh(a, a.slice(0, 10) + '…');
    const each = need(v.vMaxEach, 1, 'Set the most the treasury pays at once.');
    const month = need(v.vMonthCap, 1, 'Set the most the treasury pays in 30 days.');
    if (month < each) throw new Error('The 30-day limit must be at least the most it pays at once.');
    const budget = need(v.vBudget, MIN_SATS, 'Put at least ' + MIN_SATS + ' sat in.');
    const back = need(v.vBackDays, 1, 'Set the days until you can take back what is left (at least 1).');
    const tip = await tipOf(h);
    return { list: payees.map(a => a + ' ' + each).join('\n'), periodBlocks: 30 * BLOCKS_PER_DAY, periodCapSats: month, refundLocktime: tip + back * BLOCKS_PER_DAY, budgetSats: budget };
  }
  const VAULT_LOCK = {
    rail: 'vault', label: '🏦 Create the treasury vault', freeze: VAULT_KEYS, answers: vaultAnswers,
    intro: 'One transaction from your wallet puts the money in the vault. From then on only the flow’s runner can pay from it — only to the addresses above, never over the limits; after the date above you can take back what is left.',
    done: 'The vault holds the treasury:',
  };
  const vaultTxidField = (f) => Object.assign({}, f, { hint: 'Leave this empty. Press 🏦 Create the treasury vault below and approve it in your Outbox — its id appears here once it is sent.' });
  const escrowTxidHint = (what) => 'Leave this empty. Press 🔒 Lock the ' + what + ' below and approve it in your Outbox — its id appears here once it is sent.';
  const withHint = (fields, aspect, hint) => fields.map(f => (f.aspect === aspect ? Object.assign({}, f, { hint }) : f));

  // Company decision: the share ticker and the weight a decision needs.
  const tokSteps = (brd) => steps(brd).filter(n => { const a = spec(n).actor || {}; return !!((a.token && 'assetId' in a.token) || (a.quorum && a.quorum.weightBy)); });
  const CD_ASPECTS = {
    cdTicker: {
      find: (brd) => { const l = tokSteps(brd); return l.length ? l : null; },
      read: (brd, list) => {
        for (const n of list) { const a = spec(n).actor, t = (a.token && a.token.assetId) || (a.quorum && a.quorum.weightBy && a.quorum.weightBy.tick) || ''; if (t && !/^</.test(t)) return t; }
        return '';
      },
      write: (brd, list, v) => {
        const t = String(v || '').trim(); if (!t) return;
        for (const n of list) { const s = spec(n); if (s.actor.token) s.actor.token.assetId = t; if (s.actor.quorum && s.actor.quorum.weightBy) s.actor.quorum.weightBy.tick = t; put(n, s); }
      },
      touches: (brd, list) => list,
    },
    cdWeight: {
      find: (brd) => tokSteps(brd).find(n => { const q = spec(n).actor.quorum; return q && q.minWeight != null; }) || null,
      read: (brd, n) => String(spec(n).actor.quorum.minWeight),
      write: (brd, n, v) => { const s = spec(n); s.actor.quorum.minWeight = Math.max(1, whole(v)); put(n, s); },
    },
  };
  const CD_SHEET = {
    title: 'Company decision',
    intro: 'A shareholder proposes a payment, shareholders vote with the weight of their shares, and the treasury vault pays it — only to addresses on its list, never over its limits. Fill these in, then create the vault.',
    fields: [
      { aspect: 'title',    label: 'Whose treasury is this?', hint: 'Shareholders see this on every proposal.', kind: 'text' },
      { aspect: 'members',  label: 'Shareholders who vote', hint: 'One address per shareholder, comma-separated. Each proposal goes to them; a vote counts the shares in the voter’s wallet.', kind: 'addresses' },
      { aspect: 'cdTicker', label: 'Share ticker', hint: 'The BSV-20 ticker your shares are issued under. Anyone holding one can propose.', kind: 'text' },
      { aspect: 'cdWeight', label: 'Shares needed to approve', hint: 'The approving votes must hold at least this many shares together. With 10 000 shares issued, 5001 is a simple majority.', kind: 'count' },
    ].concat(VAULT_FIELDS, [{ aspect: 'vaultTxid', label: 'Treasury vault (filled in for you)', kind: 'txid', hint: '' }].map(vaultTxidField)),
    mount: railMount(Object.assign({}, VAULT_LOCK, {
      check: async (v) => {
        const t = String(v.cdTicker || '').trim();
        if (!t || /^</.test(t)) throw new Error('Enter the share ticker first — the vote is weighted by it.');
      },
    })),
  };

  // Bounty: how long entries are open is the entry window AND how long the
  // task stays listed — one number, so an entry cannot arrive after the task
  // vanished from the board.
  const BOUNTY_ASPECTS = {
    entryDays: {
      find: (brd) => (brd && brd.vertical === 'bounty' ? timers(brd)[0] || null : null),
      read: (brd, n) => { const ts = Number(spec(n).untilTs || 0); return ts ? String(Math.max(0, Math.round((ts - now()) / 86400))) : ''; },
      write: (brd, n, v) => {
        const d = Math.max(1, whole(v)), s = spec(n);
        s.untilTs = now() + d * 86400; put(n, s);
        for (const t of brd.nodes || []) { const ts = spec(t); if (ts && ts.kind === 'tk') { ts.ttl = d * 86400; put(t, ts); } }
      },
      touches: (brd, n) => [n].concat((brd.nodes || []).filter(t => (spec(t) || {}).kind === 'tk')),
    },
  };

  /* ── registration ──────────────────────────────────────────────────────── */
  const T = window.BitClawMindmapTemplates;
  if (Array.isArray(T)) for (const t of TEMPLATES) if (!T.some(x => x.id === t.id)) T.push(t);
  const SHEETS = [['inheritance', SHEET, ASPECTS]].concat(F2_SHEETS, [
    ['company_decision', CD_SHEET, Object.assign({}, VAULT_ASPECTS, CD_ASPECTS)],
    // Extensions of mindmap.js's own sheets (function form: base sheet → new sheet).
    ['safedeal', (b) => b && Object.assign({}, b, {
      intro: 'You are the buyer: you set this up and lock the price in an escrow. It can only ever go one of two ways — to the seller, or back to you — and who decides, and by when, is set here.',
      fields: withHint(b.fields, 'escrowTxid', escrowTxidHint('price')),
      mount: railMount({ rail: 'escrow2', label: '🔒 Lock the price', check: dealCheck,
        freeze: ['dealSeller', 'dealBuyer', 'dealArbiter', 'escrowAmount', 'deliverDays', 'confirmDays', 'ruleDays'],
        intro: 'One transaction from your wallet locks the price in the escrow. From then on only the flow’s runner can pay from it, and only to the seller or back to you; if the service ever stops, you can take it back after the refund date.',
        done: 'The escrow holds the price:' }),
    }), {}],
    ['commitment', (b) => b && Object.assign({}, b, {
      fields: withHint(b.fields, 'escrowTxid', escrowTxidHint('stake')),
      mount: railMount({ rail: 'escrow2', label: '🔒 Lock the stake', check: stakeCheck,
        freeze: ['referee', 'charity', 'escrowAmount', 'ruleDays'],
        intro: 'One transaction from your wallet locks the stake in the escrow. From then on only the flow’s runner can pay from it, and only back to you or to the cause you named; if the service ever stops, you can take it back after the refund date.',
        done: 'The escrow holds the stake:' }),
    }), {}],
    ['treasury', (b) => b && Object.assign({}, b, {
      fields: b.fields.filter(f => f.aspect !== 'vaultTxid').concat(VAULT_FIELDS, b.fields.filter(f => f.aspect === 'vaultTxid').map(vaultTxidField)),
      mount: railMount(Object.assign({}, VAULT_LOCK, { check: async () => {} })),
    }), VAULT_ASPECTS],
    ['bounty', (b) => b && Object.assign({}, b, {
      intro: 'You post the work and take entries until a date. Your judges name a winner, enough of them confirm it, and you pay the winner from your wallet — the flow only lets you pay an address that really entered.',
      fields: [
        { aspect: 'title',     label: 'What is the bounty for?', hint: 'This is the advert. Be specific about what "done" means.', kind: 'text' },
        { aspect: 'amount',    label: 'Prize', hint: 'In satoshis. Paid from your wallet to the winner once the judges confirm — fees are on top and tiny.', kind: 'sats' },
        { aspect: 'entryDays', label: 'Days entries stay open', hint: 'People enter by bidding on the published task. Judging starts when this runs out.', kind: 'days' },
        { aspect: 'members',   label: 'Judges', hint: 'One address per judge, comma-separated. Any of them names the winner; the others confirm.', kind: 'addresses' },
        { aspect: 'quorum',    label: 'How many judges must confirm', hint: 'The winner is paid only after this many judges agree.', kind: 'count' },
        { aspect: 'document',  label: 'How entries are judged', hint: 'Say it before people start work, not after.', kind: 'text' },
      ],
    }), BOUNTY_ASPECTS],
  ]);
  for (const s of SHEETS) {
    if (typeof window.__bcFlowsAddSheet === 'function') window.__bcFlowsAddSheet(s[0], s[1], s[2]);
    else (window.__bcFlowsSheetQ = window.__bcFlowsSheetQ || []).push(s);
  }
  window.BitClawSolutionsTemplates = {
    templates: TEMPLATES, sheets: SHEETS.map(s => s[0]),
    _test: { finalize, buildLock, pkhOf, retime, ASPECTS, SHEET, link, f2Draft, lockF2, finalizeF2, growPairs, parseShares, vaultAnswers, queuedBy, DEAL, SPLIT, VEST, CD_ASPECTS, VAULT_ASPECTS, BOUNTY_ASPECTS },
  };
})();
