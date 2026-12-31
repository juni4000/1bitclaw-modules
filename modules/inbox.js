/**
 * v3-inbox.js — BT messaging: real-time UMS push, ECIES encryption,
 * sent/read receipts, cross-device sync, contacts picker.
 *
 * BT formats:
 *   BT|msgId|<body>|recipientAddr|senderAddr|ts
 *   body = plain text  OR
 *   body = ENC3|senderPub33hex|ivB64|encB64   (ECIES-DH AES-GCM)
 *
 * On-chain anchors:
 *   recipientAddr = deriveChildKey(wif, ':v2_inbox').address  ← incoming
 *   senderOutbox  = deriveChildKey(wif, ':v2_outbox').address ← sent (1 sat output)
 *   BT_READ|msgId|readerAddr|ts → senderAnchor (read receipt)
 *   EK|pfId|inbox_read|<enc_msgIds> → deriveChildKey(':pf_<pfId>:inbox').addr (cross-device)
 */
(function () {
  'use strict';

  let _ctx         = null;
  let _activeThread = null;
  let _messages    = [];
  let _loading     = false;
  // BUG FIX #42 (2026-08-14, found live — see 52-long-tour-bugs.md Act 37):
  // _loadMessages() used to fetch every candidate txid one at a time with a
  // plain serial for-loop — up to 50 txids × up to 4 addresses, ~200
  // sequential round-trips for a wallet with real history, taking 90s-2min+
  // with the sidebar showing a bare "Loading…" the whole time (indistinguishable
  // from a hang). _loadProgress now drives a live counter in the loading state.
  let _loadProgress = { done: 0, total: 0 };
  let _unread = 0, _noHistory = false;   // what the last load could not read: said on the page, and the badge is left alone
  let _sending     = false;
  let _showSent    = false;    // toggle Inbox / Sent
  let _showWorkflow = false;   // v2 plan Фаза 5.4 — toggle Inbox / Workflow assignments
  let _assignments = [];       // cache of window.__v3.listMyAssignments() results
  let _loadingAssignments = false;
  let _deepAssignTxid = null;   // §9.13 (6) — /v3/inbox/<wfAssignTxid> focus target
  // H5.5 (docs/plans/product-gaps-round2-plan.md) — 0-conf provisional
  // invitations. WF_ASSIGN's TX_PUSH target list (core.js's
  // _oResolveTxPushTargets) includes 'addr:'+actorAddr directly — this inbox
  // is already subscribed to its own addr: channel and already authed (a
  // real wallet is required to run inbox at all), so unlike wf-proof.js's
  // public/no-wallet page, no relay-auth workaround is needed here. Keyed by
  // "wfId|stepIdx" (not the assignment's own key, which needs assignTxid —
  // exactly the thing not known yet at push-time), TTL-fresh entries only.
  let _provisionalAssignments = {};
  const WF_ASSIGN_PROVISIONAL_TTL_MS = 10 * 60_000;
  let _composeNew  = false;    // toggle compose panel
  let _toastTimer  = null;
  let _wsHandler   = null;     // UMS msg handler
  let _txPushHandler = null;   // H5.5 — TX_PUSH bus handler (0-conf wf_assign)
  let _myAddresses = new Set();
  let _inboxAddr   = null;
  let _outboxAddr  = null;
  // msgId → true (already fetched from chain or received via WS)
  const _seenTxids = new Set();

  const bc  = () => _ctx?.bitclaw || window.__v3?.bc;
  const $   = id  => document.getElementById(id);
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  const esc = s   => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  function ago(ms) {
    const s=Math.floor((Date.now()-ms)/1000);
    if(s<60) return s+'s ago'; const m=Math.floor(s/60); if(m<60) return m+'m ago';
    const h=Math.floor(m/60); if(h<24) return h+'h ago';
    return new Date(ms).toLocaleDateString();
  }

  // Patches thread-sender chips once bc.profiles.resolve() completes for
  // their addr (docs/profile-redesign.md §A4).
  function _onProfileChip(e){
    const {cid,profile,hasContactOverride}=e?.detail||{};
    if(!cid||!profile)return;
    if(profile.name&&!hasContactOverride){
      const el=document.querySelector(`[data-bc-chip-id="${cid}"] .bc-pf-chip-name`);
      if(el) el.textContent=profile.name;
    }
    if(profile.verified){
      const v=document.querySelector(`[data-bc-chip-id="${cid}"] .bc-pf-chip-verified`);
      if(v) v.textContent=' ✓';
    }
  }

  // ── TX Cache ────────────────────────────────────────────────────────────────
  // Immutable content (a mined OP_RETURN never changes), so no TTL — but it IS
  // versioned now: entries written before 2026-09-11 came out of the broken
  // forward-index parser (see _parseBTRecord), so an encrypted message cached
  // then holds body='ENC3' and a pubkey in the recipient field. Those are
  // dropped on read instead of resurrecting the bug from localStorage.
  const _TX_CACHE_V = 2;
  function _txCacheGet(txid) {
    try {
      const raw = localStorage.getItem('bc_v3_msg_'+txid);
      if(!raw) return null;
      const e = JSON.parse(raw);
      if(!e || e.v !== _TX_CACHE_V || !Array.isArray(e.m)) {   // legacy (bare array) or newer
        try { localStorage.removeItem('bc_v3_msg_'+txid); } catch {}
        return null;
      }
      // isIncoming depends on MY address set, which can grow (a new profile,
      // a reconnected wallet) — recompute it rather than trusting the value
      // frozen into the cache at write time.
      return e.m.map(m => ({ ...m, isIncoming: _myAddresses.has(m.recipientAddr) }));
    } catch { return null; }
  }
  function _txCacheSet(txid, msgs) {
    try{ localStorage.setItem('bc_v3_msg_'+txid, JSON.stringify({v:_TX_CACHE_V, m:msgs})); }catch{}
  }

  // ── Read state (localStorage + on-chain sync) ────────────────────────────
  function _readSet() {
    try{return new Set(JSON.parse(localStorage.getItem('bc_v3_inbox_read')||'[]'));}catch{return new Set();}
  }
  function _markRead(msgIds) {
    const s=_readSet();
    msgIds.forEach(id=>s.add(id));
    try{localStorage.setItem('bc_v3_inbox_read',JSON.stringify([...s]));}catch{}
    // Broadcast cross-device sync (EK) — fire and forget
    _syncReadToChain([...s]).catch(()=>{});
  }
  // BUG FIX (2026-09-11, outbox-flood): _markRead fires on EVERY thread open
  // that has unread messages, and each call used to queue a FRESH EK
  // read-sync draft carrying the whole (up to 200-id) read set. Opening five
  // threads in a row meant five near-identical silent drafts the user then
  // had to approve or delete one by one — on top of the up-to-5 BT_READ
  // receipt drafts each open already queues. Throttle by content AND time:
  // skip when the read set is unchanged since the last sync, and never queue
  // more than one sync per _EK_SYNC_MIN_MS (a pending draft is a draft the
  // user hasn't signed yet — re-queueing the same state adds nothing).
  const _EK_SYNC_MIN_MS = 10 * 60_000;
  let _lastEkSyncAt = 0, _lastEkSyncKey = '';
  async function _syncReadToChain(readIds, {force=false}={}) {
    const _bc=bc(); const wif=_bc?.wallet?.getWif?.();
    if(!wif||!_bc?.crypto||readIds.length===0) return;
    const ids = readIds.slice(-200);
    const key = String(ids.length) + ':' + ids[ids.length-1];
    if(!force) {
      if(key === _lastEkSyncKey) return;                       // nothing new to say
      if(Date.now() - _lastEkSyncAt < _EK_SYNC_MIN_MS) return;  // said it recently
    }
    const pfId = _bc.profiles?.getActive?.()?.pfId || 'default';
    const enc = await _bc.crypto.encrypt({read:ids}, wif, 'inbox_read').catch(()=>null);
    if(!enc) return;
    // Anchor: deriveChildKey(wif, ':pf_<pfId>:inbox')
    let inboxSyncAddr = null;
    try { inboxSyncAddr = (await _bc.v2keys.deriveChildKey(wif, ':pf_'+pfId+':inbox'))?.address; } catch {}
    await _bc.outbox?.addDraft?.({
      label: 'Inbox read-sync', type:'op_return', source:'v3-inbox',
      record: `EK|${pfId}|inbox_read|${enc}`,
      _silent: true,
      ...(inboxSyncAddr ? {anchors:[inboxSyncAddr]} : {}),
    }); // addDraft answers at once, it is not a promise: a .catch here threw, and the lines below never ran
    _lastEkSyncAt = Date.now(); _lastEkSyncKey = key;
  }

  // Receipts already queued/sent, persisted across sessions. The old "cap at
  // 5 per session" cap meant re-opening the same thread in a new tab queued
  // the SAME BT_READ records again — each one a real 1-sat transaction.
  function _receiptSet() {
    try{return new Set(JSON.parse(localStorage.getItem('bc_v3_inbox_receipts')||'[]'));}catch{return new Set();}
  }
  function _receiptMark(msgIds) {
    const s=_receiptSet();
    msgIds.forEach(id=>s.add(id));
    // keep the tail — this is a dedup ledger, not an archive
    try{localStorage.setItem('bc_v3_inbox_receipts',JSON.stringify([...s].slice(-500)));}catch{}
  }

  // ── ECIES-DH Encryption ──────────────────────────────────────────────────
  // ENC3|senderPub33hex|ivB64|encB64
  // Key = sha256(ECDH(senderPriv, recipPub)) via bsv.PrivateKey.deriveSharedSecret()
  //
  // ⚠ SECURITY FIX (2026-08-15, B2 finding — flows-contracts-aaa-development-
  // plan-2026-08-15.md §3): deriveSharedSecret() returns a Point object on
  // the SDK build this codebase actually ships (deploy/bsv.browser.min.js —
  // confirmed against the literal served file, not just node_modules), NOT a
  // Buffer/Uint8Array as the comment above always claimed. The old code's
  // `shared instanceof Uint8Array ? shared : new Uint8Array(shared)` on a
  // Point produces a ZERO-LENGTH array unconditionally — `new Uint8Array()`
  // called on a non-array-like object with no numeric length reads nothing.
  // sha256(empty) is the well-known constant e3b0c442…5852b855: EVERY sender/
  // recipient pair derived the exact SAME AES-GCM key, publicly computable
  // with no private key at all. Verified live against the exact bundle this
  // repo serves: 3 independent random keypairs all produced that identical
  // digest. Every "ENC3|" message ever sent through this path was
  // effectively unencrypted — readable by anyone who knew this fact, not
  // just its two participants. Already-broadcast messages cannot be
  // retracted; this only protects messages sent AFTER both sender and
  // reader are running the fixed code (a decrypt against the OLD key will
  // just fail closed — the `catch { return null; }` in _decrypt already
  // handles that as a normal "cannot decrypt" outcome, not a crash).
  // Fix: `.encode(true)` — the Point's real 33-byte compressed serialization
  // — is the SAME pattern deploy/modules/contracts.js's `_cbEcdhAesKey`
  // already uses correctly (Co-Build channel key wrap) for the identical
  // deriveSharedSecret() call against the identical SDK; this was the one
  // call site in the whole codebase that didn't follow it. Verified: real,
  // non-empty, symmetric across both derivation directions, and genuinely
  // key-pair-specific (a third, unrelated keypair derives a DIFFERENT key).
  async function _encrypt(text, recipientEciesPub, senderWif) {
    const SDK = bc()?.util?.sdk;
    if(!SDK?.PrivateKey || !SDK?.PublicKey) throw new Error('SDK not loaded');
    const priv    = SDK.PrivateKey.fromWif(senderWif);
    const recipPub= SDK.PublicKey.fromString(recipientEciesPub);
    const shared  = priv.deriveSharedSecret(recipPub); // Point — see security-fix note above
    const keyBuf  = await crypto.subtle.digest('SHA-256', new Uint8Array(shared.encode(true)));
    const key     = await crypto.subtle.importKey('raw', keyBuf, 'AES-GCM', false, ['encrypt']);
    const iv      = crypto.getRandomValues(new Uint8Array(12));
    const enc     = await crypto.subtle.encrypt({name:'AES-GCM',iv}, key, new TextEncoder().encode(text));
    const senderPub = priv.toPublicKey().toString();
    const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
    return `ENC3|${senderPub}|${b64(iv)}|${b64(enc)}`;
  }

  async function _decrypt(encBody, readerWif) {
    // encBody = "ENC3|senderPub33|ivB64|encB64"
    if(!encBody?.startsWith('ENC3|')) return null;
    const [,senderPubHex,ivB64,encB64] = encBody.split('|');
    if(!senderPubHex||!ivB64||!encB64) return null;
    const SDK = bc()?.util?.sdk;
    if(!SDK?.PrivateKey||!SDK?.PublicKey) return null;
    try {
      const priv    = SDK.PrivateKey.fromWif(readerWif);
      const sendPub = SDK.PublicKey.fromString(senderPubHex);
      const shared  = priv.deriveSharedSecret(sendPub); // Point — see _encrypt's security-fix note above
      const keyBuf  = await crypto.subtle.digest('SHA-256', new Uint8Array(shared.encode(true)));
      const key     = await crypto.subtle.importKey('raw', keyBuf, 'AES-GCM', false, ['decrypt']);
      const iv  = Uint8Array.from(atob(ivB64), c=>c.charCodeAt(0));
      const enc2= Uint8Array.from(atob(encB64), c=>c.charCodeAt(0));
      const dec = await crypto.subtle.decrypt({name:'AES-GCM',iv}, key, enc2);
      return new TextDecoder().decode(dec);
    } catch { return null; }
  }

  // ── Recipient ECIES pubkey (from their PF profile) ───────────────────────
  // PERF FIX (2026-09-11): this is a full #PROFILES scan — fetchHistory plus
  // up to 60 SEQUENTIAL fetchTx — and it was called straight out of the To
  // field's `oninput`, i.e. once per KEYSTROKE once the address got past 20
  // chars, with no cache and no debounce. Typing an address by hand fired a
  // dozen full scans back to back and the "⟳ Checking eciesPub…" indicator
  // flickered for as long as the last one took. Three changes, no format
  // change: (1) a localStorage cache keyed by address — a positive answer is
  // a public key that does not change (24h TTL), a negative answer is cached
  // briefly so "they haven't published one yet" doesn't re-scan on every
  // keystroke either; (2) one in-flight promise per address, so overlapping
  // callers share a single scan; (3) profile rows come from bc.profiles
  // (already-loaded local/indexed profiles) before the chain scan is even
  // attempted. Callers are debounced separately (see __v3ib_onToInput).
  const _ECIES_TTL_OK_MS  = 24 * 3600_000;
  const _ECIES_TTL_MISS_MS = 5 * 60_000;
  const _eciesInflight = new Map();
  function _eciesCacheGet(addr) {
    try {
      const raw = localStorage.getItem('bc_v3_ecies_'+addr);
      if(!raw) return undefined;
      const e = JSON.parse(raw);
      const ttl = e.pub ? _ECIES_TTL_OK_MS : _ECIES_TTL_MISS_MS;
      if(Date.now() - (e.t||0) > ttl) return undefined;
      return e.pub || null;
    } catch { return undefined; }
  }
  function _eciesCacheSet(addr, pub) {
    try { localStorage.setItem('bc_v3_ecies_'+addr, JSON.stringify({pub:pub||'', t:Date.now()})); } catch {}
  }
  async function _getRecipientEciesPub(addr, {fresh=false}={}) {
    if(!addr) return null;
    if(!fresh) {
      const hit = _eciesCacheGet(addr);
      if(hit !== undefined) return hit;
      const inflight = _eciesInflight.get(addr);
      if(inflight) return inflight;
    }
    const p = _scanRecipientEciesPub(addr).then(pub => { _eciesCacheSet(addr, pub); return pub; })
      .finally(() => { _eciesInflight.delete(addr); });
    _eciesInflight.set(addr, p);
    return p;
  }
  async function _scanRecipientEciesPub(addr) {
    const _bc=bc();
    // Cheapest source first: a profile this browser already knows about
    // (own profiles, contacts' profiles pulled by bc.profiles) carries
    // eciesPub as a plain field — no network at all.
    try {
      const local = (_bc?.profiles?.list?.()||[]).find(p => (p.address===addr || p.addr===addr || p.inboxAddr===addr) && p.eciesPub);
      if(local?.eciesPub) return local.eciesPub;
    } catch {}
    try {
      const anchor = _bc.util?.addressFromHashtag?.('#PROFILES');
      if(!anchor) return null;
      const history = await _bc.v2data.fetchHistory(anchor).catch(()=>[]);
      const rows=(history||[]).slice(0,60).map(r=>r.tx_hash||r.txid).filter(Boolean);
      // Bounded concurrency instead of a 60-deep serial chain (same shape as
      // _loadMessages' batched fetch, BUG FIX #42).
      const CONC=8;
      for(let i=0;i<rows.length;i+=CONC) {
        const txs = await Promise.all(rows.slice(i,i+CONC).map(t=>_bc.v2data.fetchTx(t).catch(()=>null)));
        for(const tx of txs) {
          if(!tx) continue;
          const rec = _bc.v2data._decodeOpReturn?.(tx);
          if(!rec?.startsWith('PF|')) continue;
          const f=rec.split('|');
          // PF|pfId|type|name|skills|interests|geo|reward|ttl|addr|logo|desc|eciesPub
          const pfAddr=f[9]||'', eciesPub=f[12]||'';
          if(pfAddr===addr && eciesPub) return eciesPub;
        }
      }
    } catch {}
    return null;
  }

  // Can this wallet encrypt at all? ENC3 needs the raw private key for the
  // ECDH — Yours/BRC-100 never hand one out. Without this check the 🔒
  // checkbox stayed clickable for those wallets and `if(shouldEncrypt&&wif)`
  // in __v3ib_send silently fell through to PLAINTEXT with the box ticked
  // (2026-09-10 review, docs/prompt-mcp-inbox-encrypted-short-2026-09-10.md
  // §3 flagged this exact path as "не сглаживать").
  function _canEncrypt() { return !!bc()?.wallet?.getWif?.(); }

  // Is the claimed sender of an ENC3 message the one who actually encrypted
  // it? The AES key binds to the sender's KEY PAIR, but `senderAddr` is a
  // free-text field of the record — anyone can write someone else's address
  // there. The sender's own pubkey rides inside the body, so this is a local,
  // offline check: hash it and compare. Plaintext BT carries no signature at
  // all, so it simply has nothing to verify (reported as null, not false).
  function _verifySenderPub(senderPubHex, senderAddr) {
    const SDK = bc()?.util?.sdk;
    if(!SDK?.PublicKey || !senderPubHex || !senderAddr) return null;
    try { return SDK.PublicKey.fromString(senderPubHex).toAddress() === senderAddr; }
    catch { return null; }
  }

  // ── Parse BT record from TX ──────────────────────────────────────────────
  // ⚠ BUG FIX (2026-09-11) — THE bug that made encrypted messages unreadable.
  // This used to take the BT fields by FIXED FORWARD INDEX:
  //     const [,msgId,body,recipientAddr,senderAddr,tsStr] = decoded.split('|')
  // but a BT body legitimately contains '|'. EVERY ENC3 body does
  // (ENC3|senderPub33hex|ivB64|encB64), and so does any plaintext someone
  // typed a pipe into. For a real encrypted record the fields came out as
  // body='ENC3', recipientAddr=<senderPub33hex>, senderAddr=<ivB64>,
  // tsStr=<encB64>, which meant, all at once:
  //   • `body.startsWith('ENC3|')` was false → _decrypt was NEVER called and
  //     the bubble printed the literal text "ENC3";
  //   • isIncoming was always false (a pubkey is not one of my addresses) →
  //     an incoming message rendered as an outgoing one and never counted as
  //     unread;
  //   • _threads() keys on senderAddr → every encrypted message became its
  //     own "thread" named after that message's random IV.
  // core.js's _oResolveTxPushTargets (core.js:879) has always counted these
  // fields from the END for exactly this reason and says so in its comment;
  // this reader was the one place that didn't. Counting from the end is fully
  // backward-compatible: every record ever written has recipient/sender/ts as
  // its last three fields, whatever the body did in between.
  function _parseBTRecord(decoded, txMeta) {
    if(!decoded?.startsWith('BT|')) return null;      // BT_READ|… is a different record
    const f=decoded.split('|');
    if(f.length<5) return null;
    let msgId, body, recipientAddr, senderAddr, tsStr;
    if(f.length>=6) {
      msgId        = f[1];
      body         = f.slice(2, f.length-3).join('|'); // ← the whole body, pipes included
      recipientAddr= f[f.length-3];
      senderAddr   = f[f.length-2];
      tsStr        = f[f.length-1];
    } else {
      // Defensive: a 5-field record has no timestamp at all. The old code
      // accepted this shape (`if(f.length<5) continue`), so keep reading it
      // rather than silently dropping anything already on chain.
      [,msgId,body,recipientAddr,senderAddr]=f; tsStr='';
    }
    // BUG FIX (2026-09-11): shell.js's own composer (shell.js:8298) writes
    // Date.now() — MILLISECONDS — where inbox/contacts/social all write unix
    // SECONDS. `parseInt(ts)*1000` on a millisecond value dates the message
    // to ~year 57000 and pins it to the top of every list forever. Accept
    // both: nothing sane is 1e11 SECONDS (year 5138), so a value that large
    // is already milliseconds.
    // messenger.js used to write an ISO-8601 string here (fixed 2026-09-11,
    // but such records are on chain forever): parseInt('2026-09-11T…') is
    // 2026 — "2026 seconds", i.e. January 1970 — so those messages sank to
    // the bottom of every list. Detect and read them properly.
    let ts;
    if(/^\d{4}-\d{2}-\d{2}T/.test(tsStr||'')) {
      const iso=Date.parse(tsStr.length<=19 ? tsStr+'Z' : tsStr);
      ts = Number.isFinite(iso) ? iso : ((txMeta?.time ? txMeta.time*1000 : 0) || Date.now());
    } else {
      const tsNum=parseInt(tsStr||'0',10);
      ts = Number.isFinite(tsNum)&&tsNum>0
        ? (tsNum>1e11 ? tsNum : tsNum*1000)
        : ((txMeta?.time ? txMeta.time*1000 : 0) || Date.now());
    }
    const isEnc3 = body?.startsWith('ENC3|');
    // contacts.js writes `BT|<id>|contact_anchor|<addr>|<mine>|<ts>` when you
    // add someone (contacts.js:585) — a 1-sat "I have you in my contacts"
    // ping, not a message. It used to show up in the recipient's thread list
    // as a message whose text was the literal word "contact_anchor".
    const system = body==='contact_anchor';
    return {
      txid:txMeta?.txid||null, msgId, body, recipientAddr, senderAddr, ts,
      isIncoming: !!txMeta?.myAddrs?.has?.(recipientAddr),
      encrypted: isEnc3||body?.startsWith('ENC:'),
      system,
      // null = nothing to check (plaintext), true/false = checked
      senderVerified: isEnc3 ? _verifySenderPub(body.split('|')[1], senderAddr) : null,
    };
  }

  function _parseBTFromTx(tx, myAddrs) {
    const msgs=[];
    for(const out of (tx.vout||[])) {
      const asm=out.scriptPubKey?.asm||out.script?.asm||'';
      if(!asm.includes('OP_RETURN')) continue;
      const parts=asm.split(' ');
      const idx=parts.lastIndexOf('OP_RETURN');
      const hexParts=parts.slice(idx+1).filter(p=>/^[0-9a-f]+$/i.test(p)&&p.length%2===0);
      if(!hexParts.length) continue;
      try {
        const bytes=hexParts.join('').match(/.{1,2}/g).map(b=>parseInt(b,16));
        const decoded=new TextDecoder().decode(new Uint8Array(bytes));
        const m=_parseBTRecord(decoded, {txid:tx.txid||tx.hash, time:tx.time, myAddrs});
        if(m) msgs.push(m);
      } catch {}
    }
    return msgs;
  }

  // Messages of one transaction, or null when it could not be read just now. bc.txRecords (shell.js, 2026-12-31) reads the
  // bytes from services that do not refuse and remembers them; WhatsOnChain's JSON is the way for an older shell.
  async function _messagesOfTx(txid) {
    const _bc=bc();
    if(_bc.txRecords) {
      try {
        const r=await _bc.txRecords(txid);
        return r.records.map(raw=>_parseBTRecord(raw,{txid,time:r.time,myAddrs:_myAddresses})).filter(Boolean);
      } catch { return null; }
    }
    const tx=await _bc.v2data.fetchTx(txid).catch(()=>null);
    return tx ? _parseBTFromTx(tx,_myAddresses) : null;
  }

  // ── Load messages from chain ─────────────────────────────────────────────
  async function _loadMessages() {
    _loading=true; _renderSidebar();
    const _bc=bc();
    if(!_bc?.v2data||!_bc?.wallet){_loading=false;_renderSidebar();return;}
    const wif=_bc.wallet.getWif?.();
    if(!wif){_loading=false;_renderSidebar();return;}

    // Collect all inbox addresses
    _myAddresses=new Set();
    _inboxAddr=null; _outboxAddr=null;
    try {
      if(_bc.v2keys) {
        const ki=await _bc.v2keys.deriveChildKey(wif,':v2_inbox').catch(()=>null);
        if(ki?.address){_inboxAddr=ki.address;_myAddresses.add(ki.address);}
        const ko=await _bc.v2keys.deriveChildKey(wif,':v2_outbox').catch(()=>null);
        if(ko?.address) _outboxAddr=ko.address;
      }
      for(const pf of (_bc.profiles?.list?.()||[])) {
        if(pf.inboxAddr) _myAddresses.add(pf.inboxAddr);
      }
      // BUG FIX (2026-07-22, live-tested — see memory inbox-recipient-address-mismatch-bug.md):
      // the private `:v2_inbox` derived address is NEVER published anywhere
      // on-chain (profile.js deliberately keeps it private-anchor-only) and
      // senders have no way to compute it without the recipient's WIF, so a
      // sender's only realistic "To" target is the recipient's PLAIN wallet
      // address (from a PF record or contacts). Without adding it here, a
      // real message naming this wallet as recipientAddr was structurally
      // undiscoverable — confirmed live: BT| broadcast to a real address,
      // 0 outputs ever touched anything the recipient's own scan covered.
      const rawAddr = _bc.wallet?.getAddress?.() || _bc.identity?.getAddress?.();
      if(rawAddr) _myAddresses.add(rawAddr);
    } catch {}
    if(!_myAddresses.size){_loading=false;_renderSidebar();return;}

    // Subscribe to UMS for instant delivery
    _subscribeUMS();

    const readSet=_readSet();
    const allMsgs=[];
    // Scan incoming (my inbox addresses)
    const addrsToScan=_showSent && _outboxAddr ? [_outboxAddr] : [..._myAddresses];

    // BUG FIX #42 (2026-08-14, found live — see 52-long-tour-bugs.md Act 37):
    // this used to fetch every candidate txid one at a time in a plain serial
    // loop — up to 50 txids × up to 4 addresses, ~200 sequential round-trips
    // for a wallet with real history, observed taking 90s-2min+ with the
    // sidebar showing a bare, indefinite "Loading…" the whole time
    // (indistinguishable from a hang; confirmed via network tracing it WAS
    // making real progress, just serially and with zero UI feedback). Collect
    // every txid that actually needs a network fetch across ALL addresses
    // first (cached txids are resolved inline, no network needed), then fetch
    // them in bounded-concurrency batches with a per-request timeout so one
    // slow/stuck upstream request can no longer block the whole load.
    const toFetch = [];
    const toFetchSeen = new Set();
    let noHistory = false;
    for(const addr of addrsToScan) {
      try {
        // BUG FIX (2026-07-22, same class as the KB module's M5 fix —
        // memory kb-module-init-and-ownership-bugs.md): without
        // {zeroConf:true}, a just-broadcast 0-conf BT| message is invisible
        // to the recipient until it gets mined (~10min), which combined with
        // the recipient-address bug above made a fresh message look
        // completely undiscoverable in a live end-to-end test.
        const history=await _bc.v2data.fetchHistory(addr,{zeroConf:true}).catch(()=>{noHistory=true;return [];});
        // The history goes from old to new, unconfirmed (height 0) first: take the newest 50. Until 2026-12-31 this took
        // the OLDEST 50, so an address with a longer history never got a new message.
        const age=h=>(h.height>0?h.height:Infinity);
        const rows=[...(history||[])].sort((a,b)=>(age(a)===age(b)?0:age(b)-age(a)));
        const txids=[...new Set(rows.map(h=>h.tx_hash||h.txid).filter(Boolean))];
        for(const txid of txids.slice(0,50)) {
          // PERF FIX (2026-09-11): the localStorage TX cache was DEAD. It was
          // only consulted when `_seenTxids.has(txid)` — but mount() (and the
          // ↻ button) call `_seenTxids.clear()`, so on a fresh open the set is
          // always empty and every single txid went back over the network,
          // even though its immutable contents were sitting in localStorage
          // from the previous visit. That is the whole "Loading… (n/m
          // transactions)" wait, every time you open the Inbox. Ask the cache
          // FIRST; _seenTxids stays as the in-session dedup it always was.
          const cached=_txCacheGet(txid);
          if(cached) { allMsgs.push(...cached); _seenTxids.add(txid); continue; }
          if(_seenTxids.has(txid)) continue;   // seen this session, held no BT
          if(!toFetchSeen.has(txid)) { toFetchSeen.add(txid); toFetch.push(txid); }
        }
      } catch {}
    }

    _loadProgress = { done: 0, total: toFetch.length };
    if (toFetch.length) _renderSidebar();

    const FETCH_TIMEOUT_MS = 12000, CONCURRENCY = 8;
    const fetchTxSafe = (txid) => {
      // .catch attached immediately so a late rejection after we've already
      // moved past the timeout never surfaces as an unhandled rejection.
      const p = _messagesOfTx(txid).catch(() => null);
      return Promise.race([p, new Promise(resolve => setTimeout(() => resolve(null), FETCH_TIMEOUT_MS))]);
    };
    _unread = 0; _noHistory = noHistory;
    for (let i = 0; i < toFetch.length; i += CONCURRENCY) {
      const batch = toFetch.slice(i, i + CONCURRENCY);
      const results = await Promise.all(batch.map(fetchTxSafe));
      batch.forEach((txid, idx) => {
        _loadProgress.done++;
        const parsed = results[idx];
        if(!parsed) { _unread++; return; }
        if(parsed.length) {
          _txCacheSet(txid, parsed);
          allMsgs.push(...parsed);
        }
        _seenTxids.add(txid);   // also remember the misses, so ↻ within a session doesn't refetch them
      });
      _renderSidebar(); // live progress after each batch, instead of one static "Loading…"
    }

    // Decrypt
    for(const msg of allMsgs) {
      if(msg.body?.startsWith('ENC3|')) {
        const dec=await _decrypt(msg.body,wif).catch(()=>null);
        if(dec) {msg.bodyDecrypted=dec; msg.encrypted=false;}
      } else if(msg.body?.startsWith('ENC:') && _bc.crypto) {
        // Legacy decrypt
        try {
          const dec=await _bc.crypto.decrypt(msg.body.slice(4),wif,'bt:'+msg.msgId);
          if(dec) msg.bodyDecrypted=typeof dec==='string'?dec:JSON.stringify(dec);
        } catch {}
      }
    }

    // Dedup + sort
    const seen=new Set();
    _messages=allMsgs.filter(m=>{if(seen.has(m.msgId))return false;seen.add(m.msgId);return true;});
    _messages.sort((a,b)=>b.ts-a.ts);
    _messages.forEach(m=>{m.read=readSet.has(m.msgId);});
    _loading=false;
    _renderSidebar();
    if(_activeThread) _renderThread(_activeThread);
    _announceUnread();
  }

  // Tell the shell how many unread messages there are. shell.js seeds its
  // sidebar badge ONCE at boot from bc.messages.getInbox() and had no way to
  // hear about anything that arrived afterwards (2026-09-11 review) — this is
  // that missing signal, emitted on every load and on every live UMS arrival.
  function _announceUnread() {
    // On the Sent tab `_messages` holds only outgoing mail, so its "unread"
    // count is legitimately 0 — publishing that would wrongly clear a badge
    // that is about the INBOX. Say nothing instead of saying something false.
    if(_showSent || _unread || _noHistory) return; // half an answer is not a count either
    try {
      const unread=_messages.filter(m=>m.isIncoming&&!m.read&&!m.system).length;
      window.dispatchEvent(new CustomEvent('bc:inbox:updated',{detail:{unread}}));
    } catch {}
  }

  // ── UMS Real-time subscription ───────────────────────────────────────────
  function _subscribeUMS() {
    const _bc=bc();
    if(!_bc?.ws?.available||!_inboxAddr) return;
    // Unsubscribe previous
    if(_wsHandler) { _bc.ws.offMsg?.(_wsHandler); _wsHandler=null; }
    const rawAddr=_bc.wallet?.getAddress?.()||_bc.identity?.getAddress?.();
    // BUG FIX (2026-07-22): also watch the plain wallet address — that's the
    // only address a sender can realistically target (see the matching fix
    // in _loadMessages/__v3ib_send above), so real-time ANCHOR_EVENT push
    // for it must be subscribed too, not just the private :v2_inbox anchor.
    const chans=['addr:'+_inboxAddr, 'anchor:'+_inboxAddr];
    if(rawAddr){chans.push('addr:'+rawAddr,'anchor:'+rawAddr);}
    _bc.ws.sub(chans);
    _wsHandler = async (msg) => {
      // Фаза B2 (product-improvement-master-plan.md) — live WF_ASSIGN push:
      // mindmap.js sends this directly to `addr:<actorAddr>` the moment an
      // owner's WF_ASSIGN broadcast confirms (see mindmap.js
      // _onOutboxUpdateWfLivePush), so "Assigned to me" updates in a couple
      // seconds instead of waiting for the next chain/worker-snapshot scan.
      // Already subscribed to `addr:${_inboxAddr}` above — no new sub needed.
      if(msg.type==='WF_ASSIGN_LIVE') {
        _loadAssignments().catch(()=>{});
        _toast('📨 New workflow step assigned to you');
        return;
      }
      if(msg.type==='ANCHOR_EVENT' && (msg.anchor===_inboxAddr || (msg.anchor && msg.anchor===(bc()?.wallet?.getAddress?.())))) {
        // New TX on our inbox address — fetch and parse
        const _bc2=bc(); const wif=_bc2?.wallet?.getWif?.();
        if(!wif||!msg.txid) return;
        const parsed=await _messagesOfTx(msg.txid);
        if(!parsed?.length) return;
        for(const m of parsed) {
          if(_messages.find(e=>e.msgId===m.msgId)) continue;
          if(m.body?.startsWith('ENC3|')) {
            const dec=await _decrypt(m.body,wif).catch(()=>null);
            if(dec){m.bodyDecrypted=dec;m.encrypted=false;}
          }
          m.read=false;
          _messages.unshift(m);
        }
        _txCacheSet(msg.txid, parsed);
        _seenTxids.add(msg.txid);
        _renderSidebar();
        if(_activeThread && parsed.some(m=>m.senderAddr===_activeThread||m.recipientAddr===_activeThread)) {
          _renderThread(_activeThread);
        }
        _announceUnread();
        if(parsed.some(m=>!m.system)) _toast('📨 New message received');
      }
    };
    _bc.ws.onMsg(_wsHandler);
    _bc.ws.onTxNotify(_wsHandler); // also listen to 0-conf events

    // H5.5 (round-2 plan) — dedicated TX_PUSH bus (H5.1/H5.2), separate from
    // the WF_ASSIGN_LIVE hint-only push above: this one carries the real tx
    // bytes + an envelope that can be independently verified (bc.txEnvelope),
    // letting a placeholder "0-conf" card show immediately instead of only
    // triggering a refetch and hoping the chain/worker scan already caught up.
    if (_txPushHandler) { _bc.ws.offTxPush?.(_txPushHandler); _txPushHandler = null; }
    _txPushHandler = async (m) => {
      const changed = await _handleWfAssignTxPush(_bc, m);
      if (changed) {
        if (_showWorkflow) _renderSidebar();
        _loadAssignments().catch(() => {});
        _toast('📨 New workflow step assigned to you (0-conf)');
      }
    };
    _bc.ws.onTxPush?.(_txPushHandler);
  }

  // ── Toast notification ───────────────────────────────────────────────────
  function _toast(msg, type='info') {
    clearTimeout(_toastTimer);
    let el=$('v3ib-toast');
    if(!el){el=document.createElement('div');el.id='v3ib-toast';
      el.style.cssText='position:fixed;bottom:72px;left:50%;transform:translateX(-50%);z-index:9999;padding:8px 18px;border-radius:20px;font-size:12px;font-weight:600;pointer-events:none;transition:opacity .3s';
      document.body.appendChild(el);}
    el.textContent=msg;
    el.style.background=type==='err'?'#7f1d1d':type==='ok'?'#14532d':'#1e3a5f';
    el.style.color=type==='err'?'#fca5a5':type==='ok'?'#86efac':'#93c5fd';
    el.style.opacity='1';
    _toastTimer=setTimeout(()=>{if(el)el.style.opacity='0';},3000);
  }

  // ── Thread list ──────────────────────────────────────────────────────────
  function _threads() {
    const byAddr={};
    for(const m of _messages) {
      if(m.system) continue;      // contacts.js's contact_anchor ping — not a message
      const key=m.isIncoming?m.senderAddr:m.recipientAddr;
      if(!key) continue;
      if(!byAddr[key])byAddr[key]=[];
      byAddr[key].push(m);
    }
    return Object.entries(byAddr).map(([addr,msgs])=>({
      addr, latest:msgs[0], unread:msgs.some(m=>m.isIncoming&&!m.read), count:msgs.length,
    })).sort((a,b)=>b.latest.ts-a.latest.ts);
  }

  // ── Workflow assignments (v2 plan Фаза 5.4) ──────────────────────────────
  // "Assigned to me" WF_ASSIGN records (mindmap.js _wrapStepForActor, Фаза 3.3)
  // surface here the SAME way BT messages do — you find things addressed to
  // you by scanning your own address, not by subscribing to someone else's
  // outbox. window.__v3.listMyAssignments/executeAssignment are the primitives
  // shell.js built for exactly this — this card is just the first UI wired to
  // them (Фаза 3.3's own comment flagged "no dedicated Inbox card yet").
  // `deep` (2026-08-05, headless-actions-ui-gap-plan): the ↻ button also falls
  // back to a direct chain scan when the snapshot answers "nothing assigned to
  // you". listMyAssignments' worker-first path is authoritative-ish but LAGGY —
  // a WF_ASSIGN broadcast seconds ago (very much including one a headless
  // workflow-runner just published for a step assigned to me) is genuinely on
  // chain while the workflows indexer hasn't picked it up yet, and the snapshot
  // returning an empty-but-present `assignments` index is treated as a real
  // answer, so the automatic path never scans. That left the assignee staring
  // at "No workflow steps assigned to you" with no way to force the issue.
  // Deliberately NOT the default: the chain path costs fetchHistory + up to 60
  // fetchTx of my own address (see listMyAssignments' own warning), which is
  // exactly why the snapshot exists — it belongs behind an explicit refresh.
  async function _loadAssignments({ deep = false } = {}) {
    _loadingAssignments = true; _renderSidebar();
    try { _assignments = await (window.__v3?.listMyAssignments?.() || []); }
    catch { _assignments = []; }
    if (deep && !_assignments.length) {
      try {
        const fromChain = await (window.__v3?.listMyAssignments?.({ chainOnly: true }) || []);
        if (fromChain.length) _assignments = fromChain;
      } catch { /* keep the (empty) snapshot answer */ }
    }
    _loadingAssignments = false;
    _renderSidebar();
  }

  function _assignmentKey(a) { return `${a.wfId}|${a.runId}|${a.stepIdx}|${a.assignTxid}`; }

  // H5.5 — pure helpers (no DOM), so a headless test can exercise them
  // without standing up the full inbox harness.
  function _provKey(wfId, stepIdx) { return `${wfId}|${stepIdx}`; }

  // The unmatched, still-fresh provisional entries — i.e. ones _loadAssignments'
  // chain/worker scan hasn't turned into a real card yet. Once a real
  // assignment with the same wfId+stepIdx shows up in `assignments`, its
  // entry is excluded here (real data always wins outright, same rule
  // mindmap.js's Run panel and wf-proof.js follow).
  function _pendingProvisionalAssignments(provisional, assignments, nowMs = Date.now()) {
    const known = new Set((assignments || []).map(a => _provKey(a.wfId, a.stepIdx)));
    const out = [];
    for (const key of Object.keys(provisional || {})) {
      if (known.has(key)) continue;
      const at = provisional[key];
      if (!at || (nowMs - at) >= WF_ASSIGN_PROVISIONAL_TTL_MS) continue;
      const [wfId, stepIdxStr] = key.split('|');
      out.push({ wfId, stepIdx: Number(stepIdxStr), receivedAt: at });
    }
    return out;
  }

  // Verifies one TX_PUSH envelope for a wf_assign hint — mirrors mindmap.js's
  // _handleWfTxPush/wf-proof.js's _handleWfTxPush. Returns true if it
  // recorded a new provisional entry.
  async function _handleWfAssignTxPush(bcInst, m) {
    try {
      const hint = m?.hint || {};
      if (hint.kind !== 'wf_assign') return false; // this card only tracks invitations, not step-progress pushes
      if (!bcInst?.txEnvelope?.parse || !bcInst?.txEnvelope?.verifyEnvelope) return false;
      const parsed = await bcInst.txEnvelope.parse({ rawtx: m.rawtx, beef: m.beef });
      if (!parsed?.ok) return false;
      const v = bcInst.txEnvelope.verifyEnvelope(parsed, hint);
      if (!v.ok) return false;
      const wfId = String(hint.wfId || '');
      const stepIdx = Number(hint.stepIdx);
      if (!wfId || !Number.isInteger(stepIdx)) return false;
      _provisionalAssignments[_provKey(wfId, stepIdx)] = Date.now();
      return true;
    } catch { return false; }
  }

  function _renderWorkflowSidebar() {
    const el=$('v3ib-threads'); if(!el) return;
    if(_loadingAssignments){el.innerHTML='<div class="v3ib-loading">Loading…</div>';return;}
    const pending = _pendingProvisionalAssignments(_provisionalAssignments, _assignments);
    if(!_assignments.length && !pending.length){el.innerHTML='<div class="v3ib-no-threads">No workflow steps assigned to you.<div style="margin-top:6px;font-size:10px;color:var(--c-text3,#8b949e)">Just been assigned one? The index can lag a minute behind the chain — hit ↻ to scan your address directly.</div></div>';return;}
    const pendingHtml = pending.map(p => `<div class="v3ib-thread" style="cursor:default;opacity:.75">
        <div style="display:flex;align-items:center;gap:4px">
          <span class="v3ib-thread-sender">New step assigned</span>
          <span class="v3ib-thread-badge" style="color:#8b949e;font-size:10px" title="Seen live via TX_PUSH, envelope-verified — not yet chain-confirmed. Finalizes automatically once the real record lands.">⚪ 0-conf</span>
        </div>
        <div class="v3ib-thread-preview">wf ${esc(String(p.wfId).slice(0,14))}… · step ${esc(p.stepIdx)}</div>
      </div>`).join('');
    const assignedHtml = _assignments.map(a=>{
      // a.label — 2026-07-27: comes straight from the workflows snapshot now,
      // so this card no longer needs a per-assignment tx fetch to know what
      // the step IS (payload is hydrated lazily, only on ▶ Execute).
      const label=esc(a.payload?.label||a.label||'Assigned step');
      const deadline=a.deadline?`⏰ ${new Date(a.deadline*1000).toLocaleString()}`:'';
      // 2026-08-05 (wf-signal-answer-ui-plan §1.7) — the card is a link now.
      // It was `cursor:default` with no onclick, so the only thing an assignee
      // could do from here was ▶ Execute: no way to SEE what the step is, who
      // asked, or when it's due before committing to it — even though the
      // detail screen (/e/<assignTxid> → wf-invite) has existed all along and
      // assignTxid is right here in _assignmentKey.
      const _dlHit = _deepAssignTxid && String(a.assignTxid || '').toLowerCase() === _deepAssignTxid;
      return `<div class="v3ib-thread${_dlHit ? ' v3ib-thread-focused' : ''}" data-assign="${esc(a.assignTxid || '')}" style="cursor:pointer" title="Open this step's details" onclick="__v3ib_openAssignment(${jsq(_assignmentKey(a))})">
        <div style="display:flex;align-items:center;gap:4px">
          <span class="v3ib-thread-sender">${label}</span>
        </div>
        <div class="v3ib-thread-preview">wf ${esc(String(a.wfId).slice(0,14))}… · step ${esc(a.stepIdx)}</div>
        <div class="v3ib-thread-meta"><span>${esc(deadline)}</span><span>${ago(a.ts*1000)}</span></div>
        <div style="margin-top:6px">
          <button class="v3ib-send-btn" style="padding:4px 10px;font-size:11px" onclick="event.stopPropagation();__v3ib_executeAssignment(${jsq(_assignmentKey(a))})">▶ Execute</button>
        </div>
      </div>`;
    }).join('');
    el.innerHTML = pendingHtml + assignedHtml;
    // §9.13 (6) — one-shot focus of the deep-linked assignment card.
    if (_deepAssignTxid) {
      const _hit = _assignments.find(a => String(a.assignTxid || '').toLowerCase() === _deepAssignTxid);
      if (_hit) {
        _deepAssignTxid = null;
        setTimeout(() => { try {
          const _c = el.querySelector('.v3ib-thread-focused');
          if (_c) {
            _c.scrollIntoView({ block: 'center', behavior: 'smooth' });
            _c.style.outline = '2px solid #a78bfa';
            setTimeout(() => { try { _c.style.outline = ''; } catch {} }, 2600);
          }
        } catch {} }, 120);
      }
    }
  }

  window.__v3ib_toggleWorkflow = function() {
    _showWorkflow=!_showWorkflow; _showSent=false; _activeThread=null;
    _renderSidebar();
    if(_showWorkflow) _loadAssignments();
  };

  // Same target the /e/<wf_assign_txid> deep link routes to (shell.js
  // _handleEntityDeepLink): [assignTxid, wfId, runId, stepIdx, actorAddr].
  // Without an assignTxid there is no detail record to open — fall back to the
  // step's own workflow view rather than navigating to a screen that would
  // just say "this invite link is missing information".
  window.__v3ib_openAssignment = function(key) {
    const a=_assignments.find(x=>_assignmentKey(x)===key);
    if(!a) return;
    if(!a.assignTxid) { _ctx?.navigate?.('wf-mine', []); return; }
    // '-' for a missing runId: shell.js's Router._path drops empty segments, so
    // '' would shift stepIdx into the runId slot when this URL is reloaded.
    _ctx?.navigate?.('wf-invite', [a.assignTxid, a.wfId, a.runId||'-', String(a.stepIdx), a.actorAddr||'']);
  };

  window.__v3ib_executeAssignment = async function(key) {
    const a=_assignments.find(x=>_assignmentKey(x)===key);
    if(!a) return;
    try {
      const r = await window.__v3.executeAssignment(a);
      // A signal invitation (Фаза 2) has no draft to queue — executeAssignment
      // navigated to the screen that collects the answer instead, so the
      // "queued in your Outbox" toast would be false.
      if (r?.navigated) return;
      _toast('Step queued in your Outbox — approve & broadcast it there','ok');
      window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
    } catch(e) { _toast('Failed: '+e.message,'err'); }
  };

  // ── Render sidebar ───────────────────────────────────────────────────────
  function _renderSidebar() {
    const el=$('v3ib-threads'); if(!el) return;
    if(_showWorkflow) { _renderWorkflowSidebar(); return; }
    if(_loading){
      // BUG FIX #42: show real progress instead of a bare, indefinite spinner
      // that's indistinguishable from a hang on a wallet with a lot of history.
      const p = _loadProgress;
      el.innerHTML = `<div class="v3ib-loading">Loading…${p.total ? ` (${p.done}/${p.total} transactions)` : ''}</div>`;
      return;
    }
    const threads=_threads();
    const missed=_unread||_noHistory?`<div class="v3ib-no-threads" data-role="unread-tx">${_noHistory?'The list of transactions':_unread+' transaction'+(_unread!==1?'s':'')} could not be read just now, so a message may be missing. <button class="v3ib-icon-btn" onclick="__v3ib_refresh()">↻ Try again</button></div>`:'';
    if(!threads.length){el.innerHTML=missed||`<div class="v3ib-no-threads">${_showSent?'No sent messages.':'No messages yet.'}</div>`;return;}
    el.innerHTML=missed+threads.map(t=>{
      const body=t.latest.bodyDecrypted||t.latest.body||'';
      const preview=body.startsWith('ENC3|')||body.startsWith('ENC:')?'🔒 Encrypted':body.slice(0,50);
      const chip=bc()?.profiles?.chipHtml?.(t.addr,{size:14});
      const active=t.addr===_activeThread?' v3ib-thread--active':'';
      const unread=t.unread?' v3ib-thread--unread':'';
      return `<div class="v3ib-thread${active}${unread}" onclick="__v3ib_openThread(${jsq(t.addr)})">
        <div style="display:flex;align-items:center;gap:4px">
          <span class="v3ib-thread-sender">${chip||esc(t.addr.slice(0,8)+'…'+t.addr.slice(-6))}</span>
          ${t.unread?'<span class="v3ib-unread-dot"></span>':''}
        </div>
        <div class="v3ib-thread-preview">${esc(preview)}</div>
        <div class="v3ib-thread-meta"><span>${t.count} msg${t.count!==1?'s':''}</span><span>${ago(t.latest.ts)}</span></div>
      </div>`;
    }).join('');
  }

  // ── Render thread ────────────────────────────────────────────────────────
  function _renderThread(addr) {
    const main=$('v3ib-main-content'); if(!main) return;
    // `system` = contacts.js's contact_anchor ping, never part of the conversation
    const msgs=_messages.filter(m=>!m.system&&(m.senderAddr===addr||m.recipientAddr===addr));
    msgs.sort((a,b)=>a.ts-b.ts);
    // Mark incoming as read
    const incoming=msgs.filter(m=>m.isIncoming&&!m.read).map(m=>m.msgId);
    if(incoming.length){
      incoming.forEach(id=>{const m=_messages.find(m=>m.msgId===id);if(m)m.read=true;});
      _markRead(incoming);
      _renderSidebar();
      _announceUnread();   // reading a thread must also CLEAR the shell badge
      // Send read receipt on-chain (fire-and-forget)
      _sendReadReceipts(msgs.filter(m=>m.isIncoming&&incoming.includes(m.msgId))).catch(()=>{});
    }
    main.innerHTML=`
      <div class="v3ib-main-head">
        <button onclick="document.getElementById('v3ib-main-content').innerHTML='<div class=v3ib-empty><div class=v3ib-empty-icon>📭</div><div class=v3ib-empty-title>Select a conversation</div></div>'" style="background:none;border:none;color:#8b949e;cursor:pointer;font-size:16px;padding:0 8px 0 0">‹</button>
        <div style="flex:1;min-width:0">
          <div style="font-size:12px;font-weight:600;color:#e6edf3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(addr)}">${bc()?.profiles?.chipHtml?.(addr,{size:16})||esc(addr)}</div>
        </div>
        <button onclick="__v3ib_sendReadReceipt(${jsq(addr)})" title="Send read receipt" style="background:none;border:1px solid #30363d;color:#8b949e;border-radius:5px;padding:3px 8px;font-size:11px;cursor:pointer">✓ Read</button>
      </div>
      <div class="v3ib-messages" id="v3ib-msg-list">
        ${msgs.map(m=>{
          const body=m.bodyDecrypted||m.body||'';
          const isEnc=!m.bodyDecrypted&&(body.startsWith('ENC3|')||body.startsWith('ENC:'));
          const text=isEnc?'🔒 [Encrypted — cannot decrypt]':body;
          const dir=m.isIncoming?'in':'out';
          // senderVerified===false means the pubkey that actually encrypted
          // this message does NOT hash to the address the record claims as
          // its sender — i.e. somebody put another person's address in a
          // free-text field. Say so instead of rendering it as them.
          const spoof=m.isIncoming&&m.senderVerified===false;
          return `<div>
            <div class="v3ib-bubble v3ib-bubble--${dir}${isEnc?' v3ib-bubble--enc':''}">
              ${esc(text)}
              ${m.encrypted?'':m.body?.startsWith('ENC3|')?'<span style="font-size:9px;opacity:.5;margin-left:4px">🔒</span>':''}
            </div>
            <div class="v3ib-bubble-meta" style="text-align:${m.isIncoming?'left':'right'}">
              ${spoof?'<span title="The key that encrypted this message does not belong to the address in the sender field" style="color:#fbbf24">⚠ unverified sender</span> · ':''}${ago(m.ts)} · <a href="https://whatsonchain.com/tx/${esc(m.txid)}" target="_blank" rel="noopener" style="color:#58a6ff;font-size:9px;font-family:monospace">${esc(String(m.txid||'').slice(0,10))}…</a>
            </div>
          </div>`;
        }).join('')}
      </div>
      <div class="v3ib-compose">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
          <label style="font-size:11px;color:#8b949e;display:flex;align-items:center;gap:5px;cursor:${_canEncrypt()?'pointer':'not-allowed'}">
            <input type="checkbox" id="v3ib-encrypt-toggle" onchange="__v3ib_onEncryptToggle(this.checked)"
              ${_canEncrypt()?'':'disabled'} ${_canEncrypt()&&_eciesCacheGet(addr)?'checked':''}>
            🔒 Encrypt reply (ECIES)
          </label>
          <span id="v3ib-enc-status" style="font-size:10px;color:#6b7280"></span>
        </div>
        <textarea id="v3ib-reply-text" class="v3ib-compose-input" rows="3" placeholder="Type a reply…"></textarea>
        <div class="v3ib-compose-row">
          <button class="v3ib-send-btn" id="v3ib-send-btn" onclick="__v3ib_send(${jsq(addr)})">📤 Queue Reply</button>
        </div>
      </div>`;
    // Scroll to bottom
    const ml=$('v3ib-msg-list'); if(ml) ml.scrollTop=ml.scrollHeight;
    _encryptTouched=false;
    _refreshEncryptState(addr);
  }

  // ── Encrypt-by-default ───────────────────────────────────────────────────
  // UX FIX (2026-09-11): the 🔒 box started UNCHECKED every time, so the
  // default outcome of typing a message to someone whose key IS published was
  // to publish the text in the clear, forever, on a public ledger. Privacy
  // shouldn't be the branch you have to remember. Now: if the recipient has a
  // key, the box comes up checked; if they don't (or this wallet cannot
  // encrypt at all), it is off and SAYS WHY. `_encryptTouched` makes this a
  // default, not a lock: once the person clicks the box themselves, nothing
  // overrides their choice.
  let _encryptTouched=false;
  async function _refreshEncryptState(addr) {
    const box=$('v3ib-new-encrypt')||$('v3ib-encrypt-toggle');
    const el=$('v3ib-enc-status');
    if(!box||!el) return;
    if(!_canEncrypt()) {
      box.checked=false; box.disabled=true;
      el.textContent='🔑 Encryption needs a WIF-mode wallet — Yours/BRC-100 never expose the private key ECDH requires';
      el.style.color='#fbbf24';
      return;
    }
    box.disabled=false;
    if(!addr||addr.length<25) { el.textContent=''; return; }
    const cached=_eciesCacheGet(addr);
    if(cached===undefined) { el.textContent='⟳ Checking eciesPub…'; el.style.color='#6b7280'; }
    const pub=await _getRecipientEciesPub(addr).catch(()=>null);
    // The panel may have been re-rendered (or the address retyped) while the
    // lookup was in flight — re-resolve the elements and bail if it moved on.
    const box2=$('v3ib-new-encrypt')||$('v3ib-encrypt-toggle');
    const el2=$('v3ib-enc-status');
    if(!box2||!el2) return;
    const current=($('v3ib-to-addr')?.value||_activeThread||'').trim();
    if(current && current!==addr) return;
    if(!_encryptTouched) box2.checked=!!pub;
    el2.textContent = pub ? '✅ eciesPub found — this message will be encrypted'
                          : '⚠️ No eciesPub published by this address — it can only go as plain text';
    el2.style.color = pub ? '#4ade80' : '#fbbf24';
  }

  // Small self-contained confirm (this module has no alert()s by design — see
  // the "Toast notifications" row in its soul — but "your text is about to go
  // on a public ledger in the clear" is exactly the one decision that must not
  // be a toast the user can miss).
  function _confirmAsync(msg) {
    return new Promise(resolve => {
      try {
        const root=document.getElementById('v3')||document.body;
        const ov=document.createElement('div');
        ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center';
        ov.innerHTML=`<div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:20px;max-width:420px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5)">
          <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:16px;line-height:1.5">${esc(msg)}</div>
          <div style="display:flex;gap:8px;justify-content:flex-end">
            <button id="v3ib-cf-no" style="background:transparent;border:1px solid #30363d;color:#8b949e;border-radius:6px;padding:6px 14px;font-size:12px;cursor:pointer">Cancel</button>
            <button id="v3ib-cf-yes" style="background:#f59e0b;border:none;color:#111;font-weight:700;border-radius:6px;padding:6px 14px;font-size:12px;cursor:pointer">Send as plain text</button>
          </div></div>`;
        root.appendChild(ov);
        const done=v=>{ov.remove();document.removeEventListener('keydown',key);resolve(v);};
        const key=e=>{ if(e.key==='Escape') done(false); };
        ov.querySelector('#v3ib-cf-yes').onclick=()=>done(true);
        ov.querySelector('#v3ib-cf-no').onclick=()=>done(false);
        ov.addEventListener('click',e=>{if(e.target===ov)done(false);});
        document.addEventListener('keydown',key);
      } catch { resolve(false); }
    });
  }

  // ── Compose new message panel ────────────────────────────────────────────
  function _renderCompose(prefillAddr) {
    const main=$('v3ib-main-content'); if(!main) return;
    const _bc=bc();
    const contacts=(()=>{try{return JSON.parse(localStorage.getItem('bc_v3_contacts')||'[]');}catch{return [];}})();
    main.innerHTML=`
      <div class="v3ib-main-head">
        <button onclick="__v3ib_cancelCompose()" style="background:none;border:none;color:#8b949e;cursor:pointer;font-size:16px;padding:0 8px 0 0">✕</button>
        <span style="font-size:13px;font-weight:600;color:#e6edf3;">New Message</span>
      </div>
      <div style="padding:16px;flex:1;overflow-y:auto">
        <div style="margin-bottom:12px">
          <label style="font-size:11px;color:#8b949e;display:block;margin-bottom:4px">To (BSV address or contact)</label>
          <input id="v3ib-to-addr" class="v3ib-compose-input" style="resize:none" placeholder="1AbcD… or pick from contacts"
            value="${esc(prefillAddr || '')}" oninput="__v3ib_onToInput(this.value)">
          ${contacts.length?`<div id="v3ib-contact-picks" style="margin-top:6px;display:flex;flex-wrap:wrap;gap:5px">
            ${contacts.slice(0,12).map(c=>`<button onclick="document.getElementById('v3ib-to-addr').value=${jsq(c.addr||c)};__v3ib_onToInput(${jsq(c.addr||c)})"
              style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text2,#8b949e);border-radius:4px;padding:2px 8px;font-size:10px;cursor:pointer">
              ${esc((c.name||c.addr||c).slice(0,16))}
            </button>`).join('')}
          </div>`:''}
        </div>
        <div style="margin-bottom:12px">
          <label style="font-size:11px;color:#8b949e;display:flex;align-items:center;gap:6px;cursor:${_canEncrypt()?'pointer':'not-allowed'}">
            <input type="checkbox" id="v3ib-new-encrypt" onchange="__v3ib_onEncryptToggle(this.checked)"
              ${_canEncrypt()?'':'disabled'} ${_canEncrypt()&&prefillAddr&&_eciesCacheGet(prefillAddr)?'checked':''}>
            🔒 Encrypt (ECIES) — requires recipient's PF eciesPub
          </label>
          <div id="v3ib-enc-status" style="font-size:10px;color:#6b7280;margin-top:3px"></div>
        </div>
        <label style="font-size:11px;color:#8b949e;display:block;margin-bottom:4px">Message</label>
        <textarea id="v3ib-reply-text" class="v3ib-compose-input" rows="5" placeholder="Type your message…"></textarea>
      </div>
      <div class="v3ib-compose" style="border-top:1px solid #21262d">
        <div class="v3ib-compose-row">
          <button class="v3ib-send-btn" id="v3ib-send-btn" onclick="__v3ib_sendNew()">📤 Queue Message</button>
        </div>
      </div>`;
    _encryptTouched=false;
    if(prefillAddr) _refreshEncryptState(String(prefillAddr).trim());
    else _refreshEncryptState(null);
  }

  // ── Send read receipt on-chain ───────────────────────────────────────────
  // Every receipt is a REAL transaction the user pays for and has to approve.
  // The old "cap at 5" was per SESSION only, so re-opening the same thread in
  // a new tab (or after a reload) queued the very same BT_READ records again
  // (2026-09-11). Dedup is now persistent: a msgId that already has a receipt
  // never gets another one.
  async function _sendReadReceipts(msgs, {manual=false}={}) {
    const _bc=bc(); if(!_bc?.outbox) return 0;
    const myAddr=_bc.wallet?.getAddress?.();
    if(!myAddr) return 0;
    const already=_receiptSet();
    const fresh=msgs.filter(m=>m.msgId&&m.senderAddr&&!already.has(m.msgId)).slice(0,manual?20:5);
    if(!fresh.length) return 0;
    for(const m of fresh) {
      const record=`BT_READ|${m.msgId}|${myAddr}|${Math.floor(Date.now()/1000)}`;
      // Anchor to sender's address so they can find it
      await _bc.outbox.addDraft?.({
        label:`Read receipt → ${m.senderAddr.slice(0,10)}`,
        type:'op_return', source:'v3-inbox', _silent:true,
        record, anchors:[m.senderAddr],
      }); // no .catch: it threw (not a promise) after the first one, so the rest were never written and the same first one was queued again next time
    }
    _receiptMark(fresh.map(m=>m.msgId));
    return fresh.length;
  }

  // ── Global handlers ──────────────────────────────────────────────────────
  window.__v3ib_openThread = function(addr) {
    _activeThread=addr; _composeNew=false;
    _renderSidebar(); _renderThread(addr);
  };

  window.__v3ib_cancelCompose = function() {
    _composeNew=false; _activeThread=null;
    const m=$('v3ib-main-content');
    if(m) m.innerHTML='<div class="v3ib-empty"><div class="v3ib-empty-icon">📭</div><div class="v3ib-empty-title">Select a conversation</div></div>';
  };

  // PERF FIX (2026-09-11): `oninput` fires once per KEYSTROKE, and this used
  // to kick off a full #PROFILES scan each time. Debounced, and the lookup
  // itself is cached/deduped (see _getRecipientEciesPub). It also no longer
  // bails when the box happens to be unchecked: knowing whether the recipient
  // CAN be written to privately is what decides the default.
  let _toInputT=null;
  window.__v3ib_onToInput = function(val) {
    clearTimeout(_toInputT);
    const el=$('v3ib-enc-status');
    const v=String(val||'').trim();
    if(!v || v.length < 20) { if(el) el.textContent=''; return; }
    if(el && _eciesCacheGet(v)===undefined) { el.textContent='⟳ Checking eciesPub…'; el.style.color='#6b7280'; }
    _toInputT=setTimeout(()=>{ _refreshEncryptState(v); }, 350);
  };

  window.__v3ib_onEncryptToggle = async function(checked) {
    _encryptTouched = true;      // an explicit choice outranks the default
    const box=$('v3ib-new-encrypt')||$('v3ib-encrypt-toggle');
    const el=$('v3ib-enc-status');
    if(checked && !_canEncrypt()) {
      if(box) box.checked=false;
      if(el){ el.textContent='🔑 Encryption needs a WIF-mode wallet — Yours/BRC-100 never expose the private key ECDH requires'; el.style.color='#fbbf24'; }
      _toast('Encryption unavailable in this wallet mode','err');
      return;
    }
    const to = ($('v3ib-to-addr')?.value || _activeThread || '').trim();
    if(!el) return;
    if(!checked) { el.textContent=''; return; }
    if(!to) { el.textContent=''; return; }
    // _encryptTouched is set, so this only refreshes the status line
    await _refreshEncryptState(to);
  };

  // ── One-click "send without a second trip to the Outbox" ─────────────────
  // The mechanism already existed — outbox_policy mode `auto_message_only`
  // (core.js _isModeAuto: BT records only, never an executor draft) — but it
  // lived in the Policy screen, so in practice every single message was a
  // two-step "queue here, go approve there" flow. This is the same setting,
  // where the messages are. It is per-module (entityId 'inbox'), it is pinned
  // to this module's on-chain code version by setPolicy, and it never widens
  // to anything but BT.
  async function _autoSendOn() {
    try { return (await bc()?.settings?.getPolicy?.('inbox'))?.mode === 'auto_message_only'; }
    catch { return false; }
  }
  window.__v3ib_toggleAutoSend = async function() {
    const _bc=bc(); if(!_bc?.settings?.setPolicy) { _toast('Settings service unavailable','err'); return; }
    const on = await _autoSendOn();
    if(!on) {
      const ok = await _confirmAsync('Send messages without approving each one?\n\nQueued BT messages from this module will be broadcast automatically by the outbox policy (mode: auto_message_only). Only messages — never payments or contract calls. You can turn it off here or in Policy at any time.');
      if(!ok) return;
    }
    await _bc.settings.setPolicy('inbox', on ? {mode:'manual'} : {mode:'auto_message_only'}).catch(()=>{});
    _toast(on ? 'Auto-send off — messages wait in Outbox' : 'Auto-send on — messages broadcast automatically', 'ok');
    _refreshAutoSendBtn();
  };
  async function _refreshAutoSendBtn() {
    const b=$('v3ib-autosend-btn'); if(!b) return;
    const on=await _autoSendOn();
    b.classList.toggle('on', on);
    b.title = on ? 'Auto-send is ON — queued messages broadcast without approval (click to turn off)'
                 : 'Auto-send is OFF — each message waits for approval in the Outbox (click to turn on)';
    b.textContent = on ? '⚡' : '🐢';
  }

  window.__v3ib_send = async function(toAddr) {
    const el=$('v3ib-reply-text'); const body=(el?.value||'').trim();
    if(!body||_sending) return;
    const _bc=bc(); if(!_bc?.outbox) return;
    const wif=_bc.wallet?.getWif?.();
    const fromAddr=_bc.wallet?.getAddress?.()||'';
    // BUG FIX (2026-09-11): this only ever looked at '#v3ib-encrypt-toggle',
    // the REPLY box. The New Message panel's own checkbox is
    // '#v3ib-new-encrypt' (_renderCompose), and __v3ib_sendNew delegates
    // straight here — so ticking 🔒 on a brand-new message did NOTHING and the
    // text went out in the clear with the box visibly checked. That is also
    // exactly the path an MCP agent drives (composeNew → setEncrypt → sendNew).
    const encBox=$('v3ib-new-encrypt')||$('v3ib-encrypt-toggle');
    let shouldEncrypt=!!encBox?.checked;

    // A ticked box on a wallet that cannot do ECDH used to fall silently
    // through `if(shouldEncrypt&&wif)` into a plaintext send. Refuse loudly
    // instead: the user asked for privacy and must not be told "sent" while
    // the opposite happened.
    if(shouldEncrypt && !wif) {
      _toast('🔑 This wallet mode cannot encrypt (WIF required) — nothing was queued','err');
      return;
    }

    _sending=true; const btn=$('v3ib-send-btn'); if(btn) {btn.disabled=true;btn.textContent='⟳ Queuing…';}
    const unlock=(label)=>{ _sending=false; if(btn){btn.disabled=false;btn.textContent=label;} };

    let finalBody=body;
    if(shouldEncrypt&&wif) {
      const pub=await _getRecipientEciesPub(toAddr).catch(()=>null);
      if(pub) {
        try { finalBody=await _encrypt(body, pub, wif); }
        catch(e) { _toast('Encryption failed: '+e.message,'err'); unlock('📤 Queue Reply'); return; }
      } else {
        // UX FIX (2026-09-11): this used to be a 3-second toast on the way
        // OUT — the message was already queued in the clear by the time the
        // user could read it. An OP_RETURN is public and permanent; ask first.
        const ok = await _confirmAsync(`${toAddr.slice(0,12)}… has not published an encryption key (eciesPub) in their profile.\n\nThis message can only be written to the blockchain as PLAIN TEXT — public and permanent. Send it anyway?`);
        if(!ok) { _toast('Not sent — nothing was queued','info'); unlock('📤 Queue Reply'); return; }
        shouldEncrypt=false;
      }
    }

    const msgId='msg_'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
    const ts=Math.floor(Date.now()/1000);
    const record=`BT|${msgId}|${finalBody}|${toAddr}|${fromAddr}|${ts}`;

    const outputs=[]; // extra anchors
    if(_outboxAddr) outputs.push(_outboxAddr); // sent folder anchor
    // BUG FIX (2026-07-22, live-tested): recipientAddr was previously ONLY
    // written into the OP_RETURN text — no real tx output ever touched an
    // address the recipient's own scan covers, so the message was silently
    // undiscoverable by them (both chain-scan and anchor-based UMS push
    // depend on a real output/anchor existing). toAddr is the recipient's
    // plain wallet address (the only thing a sender can realistically know
    // — see _loadMessages()'s matching fix), so add it as a real 1-sat
    // anchor here too.
    if(toAddr) outputs.push(toAddr);

    await _bc.outbox.addDraft?.({
      label:`Message to ${toAddr.slice(0,10)}…`,
      type:'tx', record, source:'v3-inbox',
      anchors: outputs,
      fee:'~2 sat', step:'send:bt',
      meta:{to:toAddr, msgId, encrypted:shouldEncrypt},
    });

    // Optimistic update
    _messages.unshift({txid:'pending_'+msgId, msgId, body:shouldEncrypt?finalBody:body,
      bodyDecrypted:body, recipientAddr:toAddr, senderAddr:fromAddr,
      ts:Date.now(), isIncoming:false, read:true, encrypted:shouldEncrypt&&finalBody!==body,
      system:false, senderVerified:null});
    _seenTxids.add('pending_'+msgId);
    _renderSidebar(); _renderThread(toAddr);

    if(el) el.value='';
    unlock('📤 Queue Reply');
    _toast(await _autoSendOn() ? (shouldEncrypt?'🔒 Encrypted message queued — auto-send will broadcast it':'Message queued — auto-send will broadcast it')
                               : (shouldEncrypt?'🔒 Encrypted message queued in Outbox':'Message queued in Outbox'),'ok');
    window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
  };

  window.__v3ib_sendNew = async function() {
    const toAddr=($('v3ib-to-addr')?.value||'').trim();
    if(!toAddr||toAddr.length<25){_toast('Invalid address','err');return;}
    // Read the compose fields BEFORE anything re-renders the panel out from
    // under us: __v3ib_send looks them up by id, and _renderThread (below)
    // replaces the compose markup entirely.
    _activeThread=toAddr; _composeNew=false;
    _renderSidebar();
    // Reuse send with current compose fields
    await window.__v3ib_send(toAddr);
    _renderThread(toAddr);
  };

  window.__v3ib_sendReadReceipt = function(addr) {
    const msgs=_messages.filter(m=>m.senderAddr===addr&&m.isIncoming&&!m.system);
    _sendReadReceipts(msgs,{manual:true})
      .then(n=>_toast(n?`${n} read receipt${n>1?'s':''} queued`:'All receipts for this thread were already queued','ok'))
      .catch(()=>{});
  };

  window.__v3ib_refresh = function() { _seenTxids.clear(); if(_showWorkflow){_loadAssignments({deep:true});}else{_loadMessages();} };
  window.__v3ib_toggleSent = function() { _showSent=!_showSent; _showWorkflow=false; _activeThread=null; _loadMessages(); };

  // ── CSS ──────────────────────────────────────────────────────────────────
  function _injectCSS() {
    if($('v3ib-css')) return;
    const s=document.createElement('style'); s.id='v3ib-css';
    s.textContent=`
#v3ib-wrap{display:flex;height:100%;min-height:0;font-size:13px}
.v3ib-sidebar{width:220px;min-width:160px;flex-shrink:0;background:var(--c-bg2,#161b22);border-right:1px solid var(--c-border,#21262d);display:flex;flex-direction:column;overflow:hidden}
.v3ib-sb-head{padding:10px 12px 8px;border-bottom:1px solid var(--c-border,#21262d);display:flex;align-items:center;gap:5px}
.v3ib-sb-title{font-size:13px;font-weight:600;color:var(--c-text,#e6edf3);flex:1}
.v3ib-icon-btn{background:transparent;border:1px solid var(--c-border2,#30363d);color:var(--c-text3,#8b949e);border-radius:5px;padding:3px 7px;font-size:11px;cursor:pointer}
.v3ib-icon-btn:hover{color:var(--c-text,#e6edf3);border-color:var(--c-accent,#58a6ff)}
.v3ib-icon-btn.on{background:rgba(88,166,255,.1);color:var(--c-accent,#58a6ff);border-color:var(--c-accent)}
.v3ib-threads{flex:1;overflow-y:auto}
.v3ib-thread{padding:9px 12px;cursor:pointer;border-left:3px solid transparent;border-bottom:1px solid var(--c-bg3,#0d1117);transition:background .12s}
.v3ib-thread:hover{background:var(--c-bg3,#1f2937)}
.v3ib-thread--active{background:rgba(88,166,255,.07);border-left-color:var(--c-accent,#58a6ff)}
.v3ib-thread--unread .v3ib-thread-sender{color:var(--c-text,#e6edf3);font-weight:600}
.v3ib-thread-sender{font-size:12px;color:var(--c-text2,#c9d1d9);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.v3ib-thread-preview{font-size:10px;color:var(--c-text3,#8b949e);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px}
.v3ib-thread-meta{font-size:9px;color:var(--c-text3,#6b7280);margin-top:2px;display:flex;justify-content:space-between}
.v3ib-unread-dot{width:6px;height:6px;border-radius:50%;background:var(--c-accent,#58a6ff);flex-shrink:0;margin-left:5px}
.v3ib-main{flex:1;display:flex;flex-direction:column;min-width:0;background:var(--c-bg3,#0d1117)}
.v3ib-main-head{padding:9px 14px;border-bottom:1px solid var(--c-border,#21262d);display:flex;align-items:center;gap:8px;background:var(--c-bg2,#161b22);flex-shrink:0}
.v3ib-messages{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.v3ib-bubble{max-width:78%;padding:8px 11px;border-radius:12px;font-size:12px;line-height:1.5;word-break:break-word}
.v3ib-bubble--in{background:#1e3a5f;color:#c9d1d9;align-self:flex-start;border-bottom-left-radius:3px}
.v3ib-bubble--out{background:#1a2e1a;color:#c9d1d9;align-self:flex-end;border-bottom-right-radius:3px}
.v3ib-bubble--enc{font-style:italic;color:var(--c-text3,#6b7280)}
.v3ib-bubble-meta{font-size:9px;color:var(--c-text3,#6b7280);margin-top:2px}
.v3ib-compose{padding:10px 14px;border-top:1px solid var(--c-border,#21262d);background:var(--c-bg2,#161b22);flex-shrink:0}
.v3ib-compose-row{display:flex;gap:8px;margin-top:6px}
.v3ib-compose-input{width:100%;background:var(--c-bg3,#0d1117);border:1px solid var(--c-border2,#30363d);border-radius:6px;color:var(--c-text,#e6edf3);padding:7px 11px;font-size:12px;resize:vertical;outline:none;font-family:inherit;box-sizing:border-box}
.v3ib-compose-input:focus{border-color:var(--c-accent,#58a6ff)}
.v3ib-send-btn{background:#238636;color:#fff;border:none;border-radius:6px;padding:7px 16px;font-size:12px;cursor:pointer;white-space:nowrap;align-self:flex-end}
.v3ib-send-btn:hover{opacity:.85}
.v3ib-send-btn:disabled{opacity:.4;cursor:not-allowed}
.v3ib-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;color:var(--c-text3,#8b949e);gap:8px}
.v3ib-empty-icon{font-size:32px;opacity:.4}
.v3ib-empty-title{font-size:14px;font-weight:600;color:var(--c-text2,#c9d1d9)}
.v3ib-loading{color:var(--c-text3,#8b949e);font-size:12px;padding:18px;text-align:center}
.v3ib-no-threads{color:var(--c-text3,#8b949e);font-size:11px;padding:18px 12px;text-align:center}
@media(max-width:600px){.v3ib-sidebar{width:100%;max-height:150px;border-right:none;border-bottom:1px solid var(--c-border,#21262d)}#v3ib-wrap{flex-direction:column}}`;
    document.head.appendChild(s);
  }

  // ── Module entry ─────────────────────────────────────────────────────────
  window.BitClawV2Modules=window.BitClawV2Modules||{};
  window.BitClawV2Modules.inbox={
    meta:{title:'Inbox',icon:'📥',color:'#3b82f6',version:'2.0.1',
      description:'BT messaging: ECIES encryption, UMS real-time, read receipts', soul: "# Inbox Soul — v3-inbox.js\n\n**Module:** `deploy/modules/v3-inbox.js`  \n**ML manifest key:** `inbox`  \n**On-chain TXID:** `874d29820902cf213c9f…` (2026-05-30)  \n**Version:** 2.0.0 (33KB)  \n**Last updated:** 2026-05-30\n\n---\n\n## Concept\n\nBT messenger on BSV. Every message is an on-chain TX with an OP_RETURN `BT|` record.  \nUMS (bc.ws) provides real-time push — messages arrive instantly at 0-conf.  \nECIES encryption via `@bsv/sdk` DH shared secret.\n\n---\n\n## BT Record Formats\n\n```\nBT|msgId|<body>|recipientAddr|senderAddr|timestamp_unix\n\nbody = plaintext\nbody = ENC3|senderPub33hex|ivBase64|encBase64   ← ECIES-DH AES-GCM\nbody = ENC:|legacy_aes   ← backward compat (read only, deprecated)\n\nRead receipt:\nBT_READ|msgId|readerAddr|ts → senderAddr (1 sat)\n\nCross-device read sync:\nEK|pfId|inbox_read|<encrypted_msgIds> → deriveChildKey(':pf_<pfId>:inbox').address\n```\n\n---\n\n## Anchors\n\n| Anchor | Method | Purpose |\n|-------|-------|-----------|\n| `deriveChildKey(wif, ':v2_inbox').address` | Type C (WIF→sha256) | Incoming BT |\n| `deriveChildKey(wif, ':v2_outbox').address` | Type C | Outgoing (Sent tab) |\n| `deriveChildKey(wif, ':pf_<pfId>:inbox').address` | Type C | Cross-device read sync (EK) |\n| `senderAddr` (BSV P2PKH) | — | Read receipts → to sender |\n\n---\n\n## ECIES-DH Encryption\n\n```\nEncrypt (sender):\n  priv = SDK.PrivateKey.fromWif(senderWif)\n  recipPub = SDK.PublicKey.fromString(recipientEciesPub)  // from PF record\n  sharedSecret = priv.deriveSharedSecret(recipPub)        // secp256k1 ECDH\n  key = sha256(sharedSecret)                               // AES-256-GCM key\n  body = \"ENC3|\" + senderPub33hex + \"|\" + ivB64 + \"|\" + encB64\n\nDecrypt (recipient):\n  priv = SDK.PrivateKey.fromWif(recipientWif)\n  senderPub = SDK.PublicKey.fromString(senderPub33hex)    // from ENC3| body\n  sharedSecret = priv.deriveSharedSecret(senderPub)        // same secret!\n  key = sha256(sharedSecret)\n  plaintext = AES-GCM-decrypt(encB64, key, ivB64)\n```\n\n**Requirements:** the recipient must publish `eciesPub` in their PF profile.  \n**Fallback:** if eciesPub is not found → the message is sent as plaintext with a warning.  \n**WIF only:** encryption only works in WIF mode (Yours Wallet has no access to the private key).\n\n---\n\n## UMS Integration\n\n```js\n// mount():\nbc.ws.sub(['addr:' + inboxAddr, 'anchor:' + inboxAddr])\nbc.ws.onMsg(handler)    // ANCHOR_EVENT → fetch TX → parse → render\nbc.ws.onTxNotify(handler) // 0-conf push\n\n// handler:\nif(msg.type==='ANCHOR_EVENT' && msg.anchor===inboxAddr) {\n  const tx = await bc.v2data.fetchTx(msg.txid)\n  const parsed = parseBTFromTx(tx, myAddresses)\n  _messages.unshift(...parsed)\n  renderSidebar()\n  toast('📨 New message received')\n}\n\n// unmount():\nbc.ws.offMsg(handler)\nbc.ws.offTxNotify(handler)\nbc.ws.unsub(['addr:'+inboxAddr, 'anchor:'+inboxAddr])\n```\n\n**Fallback:** if bc.ws is offline → manual Refresh (↻) via WOC polling only.\n\n---\n\n## TX Cache\n\nMessages are cached in localStorage under the key `bc_v3_msg_<txid>`.  \nImmutable content — infinite TTL.  \nOn reopening the Inbox → already-loaded TXs are read from cache, not from WOC.\n\n---\n\n## Features (v2.0.0)\n\n| Feature | Status | Description |\n|------|--------|---------|\n| ECIES encryption | ✅ | DH via @bsv/sdk, key from PF eciesPub |\n| UMS real-time push | ✅ | ANCHOR_EVENT on the inbox address |\n| TX cache | ✅ | `bc_v3_msg_<txid>` localStorage |\n| New message compose | ✅ | \"✏️\" button, address field, contacts picker |\n| Encrypt toggle | ✅ | checkbox with eciesPub check |\n| Sent tab | ✅ | Scans the `:v2_outbox` anchor |\n| Read receipts | ✅ | `BT_READ|msgId|readerAddr|ts` → senderAddr |\n| Cross-device read sync | ✅ | EK|pfId|inbox_read|<enc> |\n| Contacts picker | ✅ | From `bc_v3_contacts` localStorage |\n| Toast notifications | ✅ | No alert(), only a bottom toast |\n| Optimistic send | ✅ | Message is shown before the TX confirms |\n\n---\n\n## localStorage\n\n| Key | Content |\n|------|-----------|\n| `bc_v3_inbox_read` | Set<msgId> of read messages |\n| `bc_v3_msg_<txid>` | JSON array of BT messages from the TX (cache) |\n\n---\n\n## Read Receipts\n\nWhen a thread is opened → BT_READ records are added to the Outbox (silent, max 5 per session).\n\n```\nBT_READ|msgId|readerAddr|ts\n→ output: 1 sat to senderAddr\n```\n\nThe sender can scan their own address and see who read the message and when.\n\n---\n\n## Cross-device Read State\n\nOn every `_markRead()` → an EK draft is created in the Outbox (silent):\n\n```\nEK|pfId|inbox_read|<encrypted_json>\nencrypted = bc.crypto.encrypt({read: msgIds[]}, wif, 'inbox_read')\n→ anchor: deriveChildKey(wif, ':pf_<pfId>:inbox').address\n```\n\nOn another device: `bc.mindmap.refreshFromChain()` similarly scans → loads EK → decrypts → merges the read state.  \n*(Full implementation of loading the EK inbox_read on another device — TODO in bc.settings.loadFromChain)*\n\n---\n\n## Roadmap (TODO)\n\n| Feature | Priority |\n|------|----------|\n| Load cross-device read state on mount | Medium |\n| Group messages (one BT → multiple recv) | Low |\n| File attachments (encrypted chain chunks) | Low |\n| Message search | Low |\n| Profile name → next to the address in threads | Medium |\n\n---\n\n## Deploy\n\n```bash\n# Included in broadcast-patch-v3-shell.mjs (need to add inbox to PATCH_MODULES)\n# Or separately:\n# node deploy-single-module.mjs v3-inbox\n```\n\n---\n\n## 2026-09-11 — messaging fixes\n\n| Was | Now |\n|-----|-----|\n| BT fields read by fixed FORWARD index — every ENC3 body (`ENC3\\|pub\\|iv\\|enc`) parsed as body='ENC3', recipient=<pubkey>, sender=<IV>: never decrypted, always rendered as outgoing, one ghost thread per message | fields counted from the END, body = everything in between — the same rule `core.js:879` always used |\n| localStorage TX cache never read (gated on `_seenTxids`, which `mount()` clears) | cache asked FIRST — the Inbox opens from disk |\n| eciesPub lookup = a full #PROFILES scan per KEYSTROKE | cached (`bc_v3_ecies_<addr>`), deduped, debounced 350ms, batched 8-wide |\n| 🔒 off by default; missing key → toast AFTER queueing; no WIF → silently sent plaintext with the box ticked | 🔒 on by default when the recipient published a key; missing key → confirm BEFORE queueing; no WIF → box disabled and the send refused |\n| '#v3ib-encrypt-toggle' only — the New Message panel's own box was ignored, so `sendNew` never encrypted | either box is read (this is the path MCP drives: composeNew → setEncrypt → sendNew) |\n| read receipts capped per SESSION; EK read-sync queued on every thread open | receipts deduped in `bc_v3_inbox_receipts` forever; EK sync throttled to 10 min / real changes |\n| shell badge always 0 (`getInbox()` returned no `unread`, scanned only the unpublished `:v2_inbox`, counted once at boot) | `unread` joined from `bc_v3_inbox_read`, both addresses scanned, live via `bc:inbox:updated` |\n| every message needed a second trip to the Outbox | 🐢/⚡ button toggles `auto_message_only` for this module |\n| ENC3 sender taken at face value | sender pubkey hashed and compared to the claimed address → '⚠ unverified sender' |\n\nRegression tests: `local-test/inbox-bt-parse-test.mjs`, `local-test/inbox-compose-dom-test.mjs`.\n\n*Last updated: 2026-09-11*\n"},

    mount(container,ctx){
      _ctx=ctx||{bitclaw:window.__v3?.bc};
      _injectCSS();
      container.innerHTML=`
        <div id="v3ib-wrap">
          <div class="v3ib-sidebar">
            <div class="v3ib-sb-head">
              <span class="v3ib-sb-title">📥 Messages</span>
              <button class="v3ib-icon-btn" onclick="__v3ib_composeNew()" title="New message">✏️</button>
              <button id="v3ib-sent-btn" class="v3ib-icon-btn${_showSent?' on':''}" onclick="__v3ib_toggleSent()" title="Toggle Sent/Inbox">📤</button>
              <button id="v3ib-wf-btn" class="v3ib-icon-btn${_showWorkflow?' on':''}" onclick="__v3ib_toggleWorkflow()" title="Workflow steps assigned to you">🛰</button>
              <button id="v3ib-autosend-btn" class="v3ib-icon-btn" onclick="__v3ib_toggleAutoSend()" title="Auto-send (outbox policy: messages only)">🐢</button>
              <button class="v3ib-icon-btn" onclick="__v3ib_refresh()" title="Refresh (on the 🛰 tab: also re-scans the chain directly when the index shows nothing)">↻</button>
            </div>
            <div class="v3ib-threads" id="v3ib-threads">
              <div class="v3ib-loading">Loading…</div>
            </div>
          </div>
          <div class="v3ib-main" id="v3ib-main-content">
            <div class="v3ib-empty">
              <div class="v3ib-empty-icon">📭</div>
              <div class="v3ib-empty-title">No conversation selected</div>
              <div class="v3ib-empty-sub" style="font-size:12px;color:#8b949e">Select a thread or compose a new message</div>
            </div>
          </div>
        </div>`;
      _messages=[];_activeThread=null;_seenTxids.clear();_showSent=false;_showWorkflow=false;_assignments=[];
      window.addEventListener('bc:profiles:chip',_onProfileChip);
      _refreshAutoSendBtn();
      _loadMessages();
      // Deep link ['addr', <address>] → open compose prefilled with that
      // recipient. Ephemeral authors (free-posting-mesh-geoshard-plan.md D.2)
      // have no txid to key a thread off the old way — addr is all there is,
      // which is fine: inbox threads are keyed by addr anyway.
      const dlp = ctx?.params || [];
      if (dlp[0] === 'addr' && dlp[1]) {
        _composeNew = true; _activeThread = null;
        _renderCompose(String(dlp[1]));
        try { window.__v3ib_onToInput?.(String(dlp[1])); } catch {}
      } else if (/^[0-9a-f]{64}$/i.test(dlp[0] || '')) {
        // §9.13 (6) — /v3/inbox/<wfAssignTxid>: open the Workflow tab focused
        // on that assignment card. The full detail screen stays /e/<assignTxid>
        // (wf-invite); this link is the "a step waits in your inbox" form.
        _showWorkflow = true; _deepAssignTxid = String(dlp[0]).toLowerCase();
        _renderSidebar();
        _loadAssignments();
      }
    },

    unmount(){
      const _bc=bc();
      if(_wsHandler&&_bc?.ws){_bc.ws.offMsg(_wsHandler);_bc.ws.offTxNotify?.(_wsHandler);}
      if(_txPushHandler&&_bc?.ws){_bc.ws.offTxPush?.(_txPushHandler);}
      if(_inboxAddr&&_bc?.ws) {
        const rawAddr=_bc.wallet?.getAddress?.()||_bc.identity?.getAddress?.();
        const chans=['addr:'+_inboxAddr,'anchor:'+_inboxAddr];
        if(rawAddr){chans.push('addr:'+rawAddr,'anchor:'+rawAddr);}
        _bc.ws.unsub?.(chans);
      }
      window.removeEventListener('bc:profiles:chip',_onProfileChip);
      _wsHandler=null;_txPushHandler=null;_provisionalAssignments={};_activeThread=null;_ctx=null;
    },

    // H5.5 (round-2 plan, local-test/inbox-wfprovisional-test.mjs) — pure
    // functions only, no DOM harness exists for this module yet.
    // Open-context bridge (review 2026-09-02, P1-7): a compact, read-only
    // snapshot of the workflow assignments this browser has already loaded, so
    // the chat widget can put "what is in my inbox" into the MCP open-context.
    // Cache only — never a fetch, never message bodies (private BT/EK payloads
    // stay out of the assistant's reach by construction).
    getOpenAssignments(limit) {
      const n = Math.max(1, Math.min(Number(limit) || 15, 50));
      try {
        return (_assignments || []).slice(0, n).map(a => ({
          txid: a.txid || a.assignTxid || null,
          wfId: a.wfId || null,
          runId: a.runId || null,
          stepIdx: a.stepIdx != null ? a.stepIdx : null,
          kind: a.kind || a.stepKind || null,
          title: a.title || a.label || null,
          status: a.status || null,
          from: a.from || a.fromAddr || null,
        })).filter(a => a.txid || a.wfId);
      } catch { return []; }
    },
    __test: {
      provKey: _provKey,
      pendingProvisionalAssignments: _pendingProvisionalAssignments,
      handleWfAssignTxPush: _handleWfAssignTxPush,
      getProvisionalAssignments: () => _provisionalAssignments,
      resetProvisionalAssignments: () => { _provisionalAssignments = {}; },
      // 2026-08-15 ECIES-DH key-derivation security fix (B2 finding) — real
      // encrypt/decrypt round trip, no DOM needed, so a live regression test
      // can prove per-pair key uniqueness against the actual bundled SDK.
      encrypt: _encrypt,
      decrypt: _decrypt,
      // 2026-09-11 record-parsing fix — pure, DOM-free, so
      // local-test/inbox-bt-parse-test.mjs can prove an ENC3 body (which
      // contains '|' three times) survives a real send→parse round trip.
      parseBTRecord: _parseBTRecord,
      parseBTFromTx: _parseBTFromTx,
      verifySenderPub: _verifySenderPub,
    },
  };

  window.__v3ib_composeNew=function(){_composeNew=true;_activeThread=null;_renderSidebar();_renderCompose();};

  // ── MCP opt-in (infra/mcp/ui-capabilities.mjs) ────────────────────────────
  // Two plain literals, read out of this file by a regex — no server change is
  // needed for the assistant to type into these fields and press these buttons.
  // mcpFields maps a semantic name to a CSS selector for a real input already
  // in this module's markup; mcpActions maps a semantic name to the SAME
  // function this module's own onclick calls, so the module's own code path
  // computes the record and queues the draft, exactly as it does for a person.
  // Nothing here broadcasts: every write below ends in bc.outbox.addDraft and
  // the user still signs from the Outbox.
  //
  // The two encrypt CHECKBOXES are deliberately absent from mcpFields:
  // applyModuleField writes el.value, which does nothing to a checkbox — it
  // would report ok:true and silently no-op. They are reachable as the
  // setEncrypt action instead, which is the handler their own onchange calls.
  window.BitClawV2Modules['inbox'].mcpFields = {
    toAddr: '#v3ib-to-addr', replyText: '#v3ib-reply-text',
  };
  window.BitClawV2Modules['inbox'].mcpActions = {
    composeNew: '__v3ib_composeNew', cancelCompose: '__v3ib_cancelCompose',
    send: '__v3ib_send', sendNew: '__v3ib_sendNew',
    setEncrypt: '__v3ib_onEncryptToggle', refresh: '__v3ib_refresh',
  };
})();
