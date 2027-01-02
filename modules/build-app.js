/* v3-build-app.js — App Builder: browse, install & publish BSV blockchain apps */
(function () {
  'use strict';

  let _ctx  = null;
  let _tab  = 'browse';
  let _apps = [];          // fetched from snapshot + chain
  let _myApps = [];        // apps published by me
  let _loading = false;
  let _loadError = null;   // BUG #6 fix: set on loadApps() timeout/failure so Browse can show retry UI instead of spinning forever
  let _myLoading = false;
  let _atpTipCache = 0;    // chain tip captured during My Apps scan (for AtpLock maturity)

  const CATEGORIES = ['tools','finance','social','games','education','market','productivity','developer','other'];

  // Sandbox API v1 permissions (docs/plans/third-party-dev-experience-plan.md
  // § 1.7) — the only values the ML manifest's optional `permissions` array
  // may contain. Keep this list, shell.js's BC_KNOWN_PERMISSIONS, and
  // MODULE_SPEC's permissions section all in sync.
  const EVERY_APP = 'Every app can read the public chain, see your public address, put drafts into your Outbox (nothing is sent without you) and use the internet. It never sees your wallet key. Do not type keys or passwords into it.';
  const PERMISSION_DEFS = [
    { id: 'store',    label: 'Keep data between visits', desc: 'Up to 128 KB in this browser, seen by this app only (bc.store).' },
    { id: 'ws',       label: 'Live updates', desc: 'Hears at once about new records at the addresses it names (bc.ws.watchAnchor). Your messages stay out of reach.' },
    { id: 'navigate', label: 'Open other pages', desc: 'May take you to another page of this site (ctx.navigate).' },
    { id: 'nft',      label: 'Offer pictures as NFTs', desc: 'Puts a picture in your Outbox; it becomes your NFT when you send it (bc.nft.mint). The app cannot change the owner. If its author asks a fee per NFT, you see it before you send.' },
    { id: 'pay',      label: 'Ask you to pay people', desc: 'Proposes a payment to the authors of work in this app, up to $10 at once (bc.pay.request). The site shows you whom and how much; nothing is paid until you press Send in the Outbox.' },
    { id: 'save',     label: 'Save files', desc: 'May offer you a file to download, such as a picture or a recording, right after a tap; and the app itself, to keep and use without the internet (bc.saveFile).' },
  ];

  // Technical requirements spec — embedded in module, accessible via meta.spec
  // Describes what a well-formed BitClaw V3 app looks like.
  //
  // ⚠️ This spec documents the SANDBOX API v1 contract — what an app
  // published through THIS tool (Create → other users'
  // Browse → Install) actually gets at runtime: a locked-down
  // sandbox="allow-scripts" iframe with a small postMessage bridge, not the
  // full bc.* surface. That fuller bc.* API is real, but only for first-party
  // modules built into the core repo (shell.js, discover.js, etc.) — code you
  // can't produce from Build App. Keep this file and shell.js's
  // BC_READ_ALLOWLIST (shell.js, "BC_READ_REQUEST allowlist") in sync —
  // that allowlist is the actual security boundary; this text must never
  // promise more than it enforces. Canonical source + FAQ: 1bitclaw.com/dev
  const MODULE_SPEC = `# BitClaw V3: Third-Party App Spec (Sandbox API v1)

Your app is one JavaScript file. It runs in a closed frame (an iframe with sandbox="allow-scripts") on its own origin, both when somebody installs it and when they open its link. The wallet key, the cookies and the storage of this site stay out of its reach, whatever the code does. It talks to the site only through ctx.bitclaw, and this page lists all of it.

The site's own modules have more: bc.dns, bc.crypto, bc.mindmap and so on. If a guide shows those, it is not about apps.

Prices, funding, the starter, types and examples: 1bitclaw.com/dev

## What an app can and cannot do

Always, without asking:

- Draw anything: HTML, CSS, canvas, WebGL, WebAssembly, Web Workers, sound after a tap.
- Read the chain: the records at an address, any transaction, ready lists of the site (section 2).
- Know the public address of the connected wallet.
- Put a record into the person's Outbox. It is sent only when they press the button there.
- Use the internet: fetch, WebSocket, scripts from a CDN. The frame has no origin, so the other server must answer with Access-Control-Allow-Origin: *. People are told about this when they install; say in your description what you send and where.

With a permission, which people see before they install (section 2):

- store: remember up to 128 KB between visits.
- ws: hear about new records at once.
- navigate: open another page of this site.
- nft: offer a picture as an NFT, with your fee if you set one.
- save: give the person a file, or the app itself to keep.

Never:

- See a private key, sign, or send a transaction.
- Ask for a payment to an address of its choice. A record carries 1 satoshi to each of its anchors and the network fee, nothing else. What people can pay for: the app and every NFT made in it (section 3), and the work of other people that they signed themselves (pay, below).
- Deploy or call a contract, move a token or an NFT, buy in the Data Market. An app may read them (data.fetch, fetchTx) and, with navigate, open the page where the person does it: ctx.navigate('contracts'), ctx.navigate('datamarket').
- Use localStorage, sessionStorage, IndexedDB or cookies: they throw SecurityError. Keep state in variables and save it with store.
- Use alert, confirm, prompt, window.open, links to a new tab (use openLink), your own downloads (use saveFile), requestFullscreen (use screen.full), the microphone (use mic.record), the camera or geolocation: the browser blocks them in this frame. Draw your own dialogs; document.execCommand('copy') works after a tap, navigator.clipboard does not.
- Submit a form: the submit event never fires. Use a button with onclick.
- Work while it is closed. For work in the background make an agent on the Run Agent page; its script reacts to records on the chain.
- Be operated by the site's AI assistant: it does not see the fields and buttons inside the frame.

## 1. One file, one module

Register ONE module. The name is free: 'main' is the usual choice, because your appId is only made when you publish.

    (function() {
      'use strict';

      window.BitClawV2Modules = window.BitClawV2Modules || {};
      window.BitClawV2Modules['main'] = {
        meta: {
          title: 'My App',
          icon: '🚀',
          color: '#7c3aed',       // accent color
          version: '1.0.0',
          description: 'Short description (max 200 chars)',
          permissions: ['store'], // ticks the boxes on the Create page for you
        },
        mount(root, ctx) {
          let n = 0;
          root.innerHTML = '<button id="b">0</button>';
          const b = root.querySelector('#b'), show = () => { b.textContent = n; };
          const { store } = ctx.bitclaw;
          b.onclick = () => { n++; show(); store.setJSON('n', n).catch(() => {}); };
          store.getJSON('n', 0).then(v => { n = v || 0; show(); }).catch(() => {});
          // ctx.params: what follows your app's address, /a/<appId>/x/y → ['x', 'y']
        },
        unmount() {
          // stop timers, sound and listeners
        },
      };
    })();

## 2. ctx.bitclaw, everything there is

Always on. Reads go through the page and return promises:

    v2data.fetchHistory(address)
    v2data.fetchHistoryWithData(address)  // history + the text of the records, in one call
    v2data.fetchRecords(address, { known, limit })   // → { rows: [{ txid, height, time, record, signer, pays }], left, total }
      // signer: the address that provably signed the record, or null. Trust this, never a name
      // or an address written in the text. height 0: not in a block yet. pays: [[address, sats], …].
      // known: txids you have already. limit: how many of the newest to read now, 400 if not said.
      // left: how many are not here yet: ask again with the known ones. total: all of them.
      // What was read once is kept in the browser and comes at once.
      // An error means the chain did not answer, not that there is nothing.
    v2data.fetchTx(txid)
    v2data.fetchTxHex(txid)               // as hex, or null: how to read an NFT's file back
      // Big pictures and sound can live in transactions of their own, up to 400 KB each: read them with
      // this, a few at a time. "Keep it" puts the big ones your app has read into the saved copy.
    data.fetch(kind)                      // a ready list of the site, or null
      // kinds: 'apps', 'profiles', 'market', 'taskboard', 'social', 'agents', 'dns', 'ordinals',
      // 'nft', 'datamarket', 'contracts', 'workflows', 'games'. The shape differs by kind.
    identity.getAddress()
    wallet.getAddress()                   // these two answer at once, not with a promise
    wallet.isConnected()

Anchors, the addresses where records are found (section 5):

    util.addressFromHashtag(tag)   // fixed public tags ONLY
    util.appAnchor(tag)            // belongs to YOUR app; other apps cannot collide with it
    util.tagAnchor(tag)            // one for everybody who writes about #tag
    util.tagGeoAnchor(tag, geo4)   // the same, for one district (first 4 characters of a geohash)
    util.geoAnchor(geo4)
    util.dnsAnchor(name)

Writing. Nothing is sent until the person approves it in the Outbox, and your code does not hear about it: look for the record on the chain.

    outbox.addDraft({ label, record, anchors })
    // label:   what the person reads on the card
    // record:  your text, for example 'MYAPP|score|100'
    // anchors: ['#TAG'] or addresses from util.*Anchor, 1 satoshi each

A secret in a link. 1bitclaw.com/d/<name>/42#<key> gives ctx.params = ['42'] and ctx.hash = '<key>' (letters, digits, . _ ~ -, up to 300). Browsers do not send what follows # to a server, so a key for encrypted records can travel in it. crypto.subtle works in the frame.

Limit on reads: 30 at once, then about 4 a second; fetchTxHex has its own count, 100 at once. Over it you get an error "Rate limit exceeded": wait and try again.

Permissions. Without the permission in the manifest, store, nft, pay and saveFile answer with an error; ws and navigate do nothing.

    "permissions": ["store"]                 // all return promises
      store.get(key)                         // string or null
      store.set(key, value)
      store.getJSON(key, fallback)
      store.setJSON(key, value)
      store.remove(key)
      // 128 KB for the whole app, in this browser only, erased on uninstall.

    "permissions": ["ws"]
      ws.watchAnchor(address, cb)            // cb(event) for a new record, before and after its block
      ws.unwatchAnchor(address)
      // 5 anchors at most. No messages between people: only records on the chain.

    "permissions": ["navigate"]
      ctx.navigate(page, params)             // another page of this site; your app is closed
      ctx.setParams(params)                  // change the address of your own app

    "permissions": ["nft"]
      nft.mint({ name, contentType, dataB64 })   // → { id }
      // One picture, one 1Sat NFT: image/png, jpeg, gif or webp, up to 300 KB, 5 waiting at most.
      // The person sees the picture in the Outbox. It always comes to their own wallet: there is
      // no field for an owner or a payment. The site adds your fee (mintFee, section 3).
      nft.status(id)                             // → { status, txid, link } or null if removed
      // txid appears once it is sent, the NFT is <txid>_0. link opens your app with it:
      // 1bitclaw.com/d/<your name>/<txid>, or /a/<appId>/<txid>; that is ctx.params[0].
      nft.fee()                                  // → { cents, sats }, your fee at today's rate
      // Zeros mean no fee, or that the person is you.

    "permissions": ["pay"]
      pay.request({ for: [{ txid, cents }], tag })   // → { id, sats, payees } or null if refused
      // Pays the authors of records. You name records, not addresses: the site finds out who signed
      // each one. The record must sit at appAnchor(tag) of your app. 1 to 500 whole cents for a record,
      // 24 records and $10 at once, everything in one transaction. The site shows the person the sums and asks.
      // The transaction carries APP_PAY|1|<appId>|<cents>|<txid>:<cents>,… and is found at the same anchor.
      pay.status(id)                                 // → { status, txid } or null if removed

    "permissions": ["save"]
      saveFile({ name, type, dataB64 })          // the browser downloads it, up to 40 MB
      saveFile({ name, type, blob })             // the same for a Blob, up to 1 GB: a long video
      // Only right after a tap or a key. Types: image/png, jpeg, webp, gif; audio/wav, mpeg, ogg,
      // midi; video/webm, mp4; text/plain, text/csv, application/json, application/x-subrip, text/x-edl. The ending follows
      // the type. saveTypes is the list of them.
      saveFile({ self: true })                   // your whole app as one file for the person
      // On a computer it opens with a double click, without this site and the internet. On a phone
      // the person is shown how to put the app on the home screen. The same as the button Keep it
      // above the app. A paid app is given only to those who bought it. In the saved copy
      // ctx.bitclaw._offline is true: store, saveFile and openLink work, the rest answers with an error.

The whole screen. No permission is needed; the line with your name stays above the app:

    screen.full(true)                            // → true. Only right after a tap or a key
    screen.full(false)                           // → false, any time
    screen.onChange(cb)                          // cb(on), also when the person leaves it with Esc
    // The same as the button ⛶ above the app. On an iPhone the app takes the whole window.

A page outside this site. No permission is needed, the person is asked every time:

    openLink('https://example.com/page')         // → true, or false if the person said no
    // Only right after a tap or a key. The site shows the whole address, then opens it in a new tab.

A voice. No permission is needed: the site records it in its own window, and your app gets only the result.

    mic.record({ title: 'Say your line', most: 30 })   // → { type, bytes, seconds }, or null if the person said no
    // Only right after a tap or a key. most: seconds, up to 120. bytes: a Uint8Array with about 64 kbit/s;
    // type: audio/mp4, or audio/webm where the browser makes no mp4. AudioContext.decodeAudioData reads both.

Free time. When your price has a trial (section 3), the app may save and end gently:

    trial.onEnding(cb)                           // cb(secondsLeft), once, about ten seconds before

Sound: a link opens your app without a tap, and browsers start sound only after one. Try AudioContext.resume(); if state is not 'running', ask for a tap.

Errors: an uncaught error is shown to the person above your app instead of an empty frame, and on the Create page after Run.

Ask only for the permissions you use. ctx.eventBus is there but does nothing.

## 3. The manifest, and how you earn

The Create page writes this record for you:

    ML|<appId>|1|1|<JSON>

Required:

    name         3 to 50 characters
    icon         one emoji
    main         txid of the code (mainChunks: [txid, …] when it is over 90 KB)

Optional:

    description  up to 200 characters
    version      "1.2.0"
    color        "#7c3aed"
    category     tools, finance, social, games, education, market, productivity, developer, other
    dnsName      a name you registered: 1bitclaw.com/d/<name> opens the app
    authorPfId   your profile, pf_…
    permissions  a part of ["store", "ws", "navigate", "nft", "pay", "save"]
    price        { "cents": 1 }: whole US cents, 1 to 10000, turned into sats at the rate of
                 the moment; or { "sats": 100 }. Paid once, straight to the owner of the app,
                 from the card itself, without leaving the page. Later versions are included.
                 First comes the card with the price, with a free look of 5 minutes. Or add
                 "trial": 180, seconds, 30 to 3600: then the app opens at once, a line above it
                 counts, and the price is asked when that time is used up. The time adds up over
                 visits in one browser. A door, not a lock: the code of every app is public.
    mintFee      { "cents": 1 }: your fee for every NFT made in the app, whole US cents,
                 1 to 50. Needs the permission nft. The same transaction pays it straight to
                 the owner of the app. The person sees it in the Outbox.
                 You pay nothing in your own app.

The site takes nothing from either.

Who owns an app: the address that signed the first record of its appId. Records for the same appId signed by anybody else are dropped. Keep the key of that wallet: without it there are no updates.

You can sell the whole app. My apps, Sell the app: the app gets a certificate, an ordinary 1Sat NFT with your logo on it, made once. From then on whoever holds that NFT owns the app: only they can publish new versions at the same link, and price and mintFee are paid to them. You set a price for the NFT, send it to an address or keep it. The buyer pays and gets the app in one transaction, the whole price is yours, the site takes nothing. Not part of the sale: your source files, your other apps. The .bit name of the app can go with it: when the certificate is in a block, press Attach the name in My apps. From then on the name belongs to whoever holds the certificate, for as long as it is paid; this cannot be undone. People who already have the app keep it, and see that its owner changed before they update. An app that waits for an update from its new owner keeps working.

To ship an update, publish again from the same wallet (My apps, Update). People get "Update available" and decide themselves; the last 10 versions can be installed from the app's page.

## 4. Where people find it

- The list: 1bitclaw.com/build-app shows an app after its first block, usually in about 10 minutes. A person can report an app, and a person of ours may take it off the list. Nobody approves it beforehand.
- The link: 1bitclaw.com/a/<appId>, or 1bitclaw.com/d/<name>. It works for people without a wallet and without installing, with an Install button above.
- Deep links: /a/<appId>/item/42 gives ctx.params = ['item', '42'].
- The sidebar: an installed app gets its own line there, with its icon and the first 14 characters of its name.

## 5. Anchors

A record is found by the address it pays 1 satoshi to. That address is made from a word.

util.addressFromHashtag(tag) is ONLY for the fixed public tags (#APPS, #MARKET, #cat_tools…). It is a short hash: for words you make up, about 22% of short ones collide with somebody else's.

For everything of your own use the others. They need no permission:

    const { util, outbox, v2data } = ctx.bitclaw;
    const room = await util.appAnchor('room_' + id);
    outbox.addDraft({ label: 'Say hello', record: 'MYAPP|hi|' + text, anchors: [room] });
    const rows = await v2data.fetchHistoryWithData(room);   // rows[i].op_return

Everybody can write to any anchor. Check what you read, and never put it into innerHTML as it is.

## 6. Records on the chain

Written for you by the Create page:

    CD|<id>|1|1|<code>             the code; packed and cut into pieces of 90 KB when it is larger
    ML|<appId>|1|1|<JSON>          the manifest

Written by other people about your app, at #app_<first 12 characters of your manifest's txid>:

    ATTEST|<appTxid>|<up/down>|<comment>|<ts>|<address>    a public opinion
    APP_INSTALL|<appId>|<ts>                               an install, if the person chose to send it
    ATP2|…                                                 a boost: a higher place in the list

Your own app may write any text. Start it with a word of your own.

## 7. Before you publish

- Press Run on the Create page: it is the same closed frame people get. What the app would put into the Outbox is shown under it, not sent.
- Try it on a phone: the frame is as narrow as the screen.
- One file: put pictures, fonts and libraries inside it. A CDN may be blocked or gone; the chain is not.
- The code is public and stays forever. Never put a key or a password into it.
- If this page and the site disagree, the site is right (BC_READ_ALLOWLIST in shell.js). Please tell us.
`;

  const bc = () => _ctx?.bitclaw || window.__v3?.bc;
  const $  = id => document.getElementById(id);

  function _esc(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }
  // A value inside an inline handler: onclick="f(${jsq(x)})". App names and ids are written by strangers, and the browser decodes
  // &#39; back into a quote BEFORE running the attribute, so escaping alone does not hold there: it goes in as a JSON string.
  const jsq = v => _esc(JSON.stringify(String(v ?? '')));

  // Native-popup sweep (same class of fix as taskboard.js/book-store.js):
  // alert()/confirm()/prompt() are blocking native dialogs — they freeze the
  // whole tab (not just this module) until dismissed, and are invisible to
  // headless/automation tooling. Replaced with non-blocking DOM equivalents,
  // anchored inside #v3 so var(--c-*) theme vars resolve (falls back to
  // document.body if #v3 isn't mounted yet), matching this module's own
  // var(--c-bg2)/var(--c-border) palette already used throughout its markup.
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('v3ab-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'v3ab-toast-box';
        box.style.cssText = 'position:fixed;bottom:70px;right:16px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        (document.getElementById('v3') || document.body).appendChild(box);
      }
      const el = document.createElement('div');
      el.style.cssText = 'background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:8px;padding:10px 14px;font-size:12px;max-width:320px;white-space:pre-wrap;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.4);pointer-events:auto;';
      el.textContent = msg;
      box.appendChild(el);
      setTimeout(() => {
        el.style.transition = 'opacity .3s';
        el.style.opacity = '0';
        setTimeout(() => el.remove(), 300);
      }, ms || 4500);
    } catch {}
  }
  function _confirmAsync(msg) {
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:20px;max-width:420px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:16px;line-height:1.5">${_esc(msg)}</div>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="v3ab-confirm-cancel" class="v3ab-btn v3ab-btn--ghost">Cancel</button>
              <button id="v3ab-confirm-ok" class="v3ab-btn v3ab-btn--install">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const cleanup = (val) => { overlay.remove(); resolve(val); };
        overlay.querySelector('#v3ab-confirm-ok').onclick = () => cleanup(true);
        overlay.querySelector('#v3ab-confirm-cancel').onclick = () => cleanup(false);
        overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(false); });
        document.addEventListener('keydown', function keyHandler(e) {
          if (!overlay.isConnected) { document.removeEventListener('keydown', keyHandler); return; }
          if (e.key === 'Escape') { document.removeEventListener('keydown', keyHandler); cleanup(false); }
          if (e.key === 'Enter') { document.removeEventListener('keydown', keyHandler); cleanup(true); }
        });
        setTimeout(() => overlay.querySelector('#v3ab-confirm-ok')?.focus(), 0);
      } catch { resolve(false); }
    });
  }
  function _promptAsync(msg, def) {
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:20px;max-width:420px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:12px;line-height:1.5">${_esc(msg)}</div>
            <input id="v3ab-prompt-input" style="width:100%;box-sizing:border-box;margin-bottom:14px;background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:8px 10px;font-size:13px;"/>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="v3ab-prompt-cancel" class="v3ab-btn v3ab-btn--ghost">Cancel</button>
              <button id="v3ab-prompt-ok" class="v3ab-btn v3ab-btn--install">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const input = overlay.querySelector('#v3ab-prompt-input');
        input.value = def || '';
        input.focus(); input.select();
        const cleanup = (val) => { overlay.remove(); resolve(val); };
        overlay.querySelector('#v3ab-prompt-ok').onclick = () => cleanup(input.value);
        overlay.querySelector('#v3ab-prompt-cancel').onclick = () => cleanup(null);
        overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(null); });
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') cleanup(input.value);
          if (e.key === 'Escape') cleanup(null);
        });
      } catch { resolve(null); }
    });
  }

  // ── CSS ───────────────────────────────────────────────────────────────────
  function _css() {
    if ($('v3ab-css')) return;
    const s = document.createElement('style');
    s.id = 'v3ab-css';
    s.textContent = `
#v3ab-wrap { padding:16px; max-width:760px; margin:0 auto; }
.v3ab-tabs { display:flex; gap:0; border-bottom:1px solid var(--c-border,#21262d); margin-bottom:20px; }
.v3ab-tab {
  padding:8px 18px; font-size:13px; cursor:pointer; border:none;
  background:transparent; color:var(--c-text2,#8b949e); border-bottom:2px solid transparent;
}
.v3ab-tab:hover { color:var(--c-text,#e6edf3); }
.v3ab-tab--active { color:var(--c-accent,#58a6ff); border-bottom-color:var(--c-accent,#58a6ff); }

/* ── App grid ── */
.v3ab-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(210px,1fr)); gap:14px; }
.v3ab-card {
  background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d);
  border-radius:10px; padding:14px; display:flex; flex-direction:column; gap:8px;
  transition:border-color .15s;
}
.v3ab-card:hover { border-color:var(--c-accent,#58a6ff); }
.v3ab-card-head { display:flex; align-items:center; gap:10px; }
.v3ab-icon { font-size:26px; width:40px; height:40px; display:flex; align-items:center; justify-content:center;
  background:var(--c-bg3,#0d1117); border-radius:8px; flex-shrink:0; }
.v3ab-card-name { font-size:14px; font-weight:700; color:var(--c-text,#e6edf3); }
.v3ab-card-ver  { font-size:10px; color:var(--c-text3,#6b7280); }
.v3ab-card-desc { font-size:12px; color:var(--c-text2,#8b949e); line-height:1.45; min-height:32px; }
.v3ab-card-footer { display:flex; gap:6px; margin-top:auto; }
.v3ab-btn {
  padding:5px 12px; border-radius:6px; font-size:12px; font-weight:600;
  cursor:pointer; border:1px solid transparent; transition:opacity .15s;
}
.v3ab-btn:hover { opacity:.8; }
.v3ab-btn--primary { background:var(--c-accent,#58a6ff); color:#000; }
.v3ab-btn--danger  { background:transparent; color:#ef4444; border-color:#ef4444; }
.v3ab-btn--ghost   { background:transparent; color:var(--c-text2,#8b949e); border-color:var(--c-border,#30363d); }
.v3ab-btn--install { background:#238636; color:#fff; border-color:#2ea043; }

/* ── Publish form ── */
.v3ab-form { display:flex; flex-direction:column; gap:14px; max-width:560px; }
.v3ab-field { display:flex; flex-direction:column; gap:5px; }
.v3ab-label { font-size:12px; color:var(--c-text2,#8b949e); font-weight:500; }
.v3ab-label sup { color:#ef4444; font-size:10px; }
.v3ab-input, .v3ab-textarea {
  background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:6px;
  color:var(--c-text,#e6edf3); padding:8px 12px; font-size:13px; outline:none;
  font-family:inherit; transition:border-color .15s; box-sizing:border-box; width:100%;
}
.v3ab-input:focus, .v3ab-textarea:focus { border-color:var(--c-accent,#58a6ff); }
.v3ab-textarea { resize:vertical; min-height:70px; }
.v3ab-row { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
.v3ab-hint { font-size:12px; line-height:1.45; color:var(--c-text3,#6b7280); }
.v3ab-section-title { font-size:11px; color:var(--c-text3,#6b7280); text-transform:uppercase;
  letter-spacing:.06em; margin-top:6px; }
.v3ab-preview {
  background:var(--c-bg3,#0d1117); border:1px solid var(--c-border,#21262d); border-radius:6px;
  padding:8px 12px; font-size:11px; font-family:monospace; color:var(--c-text2,#8b949e);
  white-space:pre-wrap; word-break:break-all;
}
.v3ab-extra-row { display:flex; gap:6px; align-items:center; }
.v3ab-extra-row .v3ab-input { flex:1; }
.v3ab-queued { background:#0c1f0c; border:1px solid #1a3a1a; border-radius:6px;
  padding:10px 14px; font-size:12px; color:#4ade80; }
.v3ab-empty { color:var(--c-text3,#6b7280); font-size:13px; padding:24px 0; text-align:center; }
.v3ab-spinner { display:inline-block; width:14px; height:14px; border:2px solid var(--c-border,#30363d);
  border-top-color:var(--c-accent,#58a6ff); border-radius:50%; animation:v3ab-spin .7s linear infinite; }
@keyframes v3ab-spin { to { transform:rotate(360deg); } }
.v3ab-installed-item {
  display:flex; align-items:center; gap:12px; padding:10px 12px;
  background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d);
  border-radius:8px; margin-bottom:8px;
}
.v3ab-installed-info { flex:1; }
.v3ab-installed-name { font-size:13px; font-weight:600; }
.v3ab-installed-sub  { font-size:11px; color:var(--c-text3,#6b7280); }
.v3ab-search { margin-bottom:14px; }

#v3ab-wrap .v3ab-hint, #v3ab-wrap .v3ab-installed-sub { font-size:12px; line-height:1.45; color:var(--c-text2,#8b949e); }
.v3ab-tab { white-space:nowrap; }
.v3ab-step { border:1px solid var(--c-border,#30363d); border-radius:10px; padding:14px; display:flex; flex-direction:column; gap:12px; margin-bottom:14px; }
.v3ab-step h3 { margin:0; font-size:14px; font-weight:700; color:var(--c-text,#e6edf3); }
.v3ab-step summary { cursor:pointer; font-size:13px; color:var(--c-text2,#8b949e); }
.v3ab-bar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
.v3ab-frame { height:380px; border:1px solid var(--c-border,#30363d); border-radius:8px; overflow:hidden; }
.v3ab-log { font:12px/1.5 monospace; color:var(--c-text2,#8b949e); max-height:120px; overflow:auto; overflow-wrap:anywhere; }
.v3ab-btn:focus-visible, .v3ab-tab:focus-visible { outline:2px solid var(--c-accent,#58a6ff); outline-offset:2px; }
@media (max-width:580px) { .v3ab-row { grid-template-columns:1fr; } .v3ab-tab { padding:9px 10px; } .v3ab-tabs { overflow-x:auto; scrollbar-width:none; } }
    `;
    document.head.appendChild(s);
  }

  // Parse raw OP_RETURN strings scanned off #APPS into manifest objects,
  // keeping only the LATEST ML| per appId (by ts) instead of "whichever one
  // the scan happened to see first" — that used to depend on WOC/indexer
  // ordering, not on the author or the version (docs/plans/third-party-dev-experience-plan.md § 2.4).
  // Who owns an appId is decided by WHO SIGNED the record, proven by the coin it spends — not by the authorAddr written inside it: until
  // 2026-12-24 a stranger could copy the author's address into their own manifest and replace the listed app with their code.
  // The first signer of an appId owns it; a later record signed by somebody else is dropped and counted. Same rule in
  // indexers/apps/apps_indexer.mjs. A record whose signer cannot be read is left out rather than trusted.
  // The platform's own ML|v3 manifests carry no name and are not apps.
  async function _parseAppRecords(rows) {
    const sortKey = r => (r.height > 0 ? r.height : 9e9);
    const sorted = [...rows].sort((a, b) => sortKey(a) - sortKey(b) || (a.ts || 0) - (b.ts || 0));
    const byId = new Map(), rejected = {}, versions = {};
    for (const { text, txid, ts } of sorted) {
      if (!text?.startsWith('ML|')) continue;
      try {
        const parts = text.split('|');
        const appId = parts[1], manifest = JSON.parse(parts.slice(4).join('|'));
        if (!/^[\w.-]{1,80}$/.test(appId || '') || !manifest.name) continue;   // the id goes into addresses and markup
        const _bc = bc(), signer = await _bc.txEnvelope.provenSender(await _bc.v2data.fetchTx(txid));
        if (!signer) continue;
        const owner = byId.get(appId)?.authorAddr;
        if (owner && owner !== signer) { rejected[appId] = (rejected[appId] || 0) + 1; continue; }
        versions[appId] = [{ txid, version: String(manifest.version || ''), ts: ts || 0 }, ...(versions[appId] || [])].slice(0, 10);
        byId.set(appId, { ...manifest, appId, txid, _ts: ts || 0, authorAddr: signer, versions: versions[appId] });
      } catch {}
    }
    return [...byId.values()].map(a => rejected[a.appId] ? { ...a, hijackAttempts: rejected[a.appId] } : a);
  }
  // The list read from the chain, without the index, does not know which apps were sold. For each app that has something at the address of its
  // certificate the owner is read from the certificate itself; versions of the new owner come back with the index.
  async function _withOwners(apps) {
    const _bc = bc(); if (!_bc?.appStore?.owner) return apps;
    return Promise.all(apps.map(async (a, n) => {
      if (n >= 60) return a;
      try { const o = await _bc.appStore.owner({ appId: a.appId, mlTxid: a.txid }); return o.deed ? { ...a, authorAddr: o.addr, founderAddr: a.authorAddr } : a; } catch { return a; }
    }));
  }

  // ── 0-conf fast path: watch #APPS over UMS so a just-published app shows up
  // in Browse in under a second instead of waiting ~10min for WOC confirmation
  // (docs/plans/third-party-dev-experience-plan.md § 2.5). bc.ws.watchAnchor
  // has no matching "unwatch" — the callback below guards on the module's own
  // root element still being in the DOM instead, same convention other
  // modules use for this API.
  let _appsWatchStarted = false;
  function _startAppsWatch() {
    if (_appsWatchStarted) return;
    const _bc = bc();
    if (!_bc?.ws?.available) return;
    const addr = _bc.util?.addressFromHashtag?.('#APPS');
    if (!addr) return;
    _appsWatchStarted = true;
    _bc.ws.watchAnchor(addr, async (event) => {
      if (!$('v3ab-wrap')) return; // Build App not currently mounted — drop
      const text = event?.opReturn || '';
      if (!text.startsWith('ML|')) return;
      const parsed = await _parseAppRecords([{ text, txid: event.txid, ts: Math.floor(Date.now() / 1000) }]);
      if (!parsed.length) return;
      const known = _findApp(parsed[0].appId);
      const fresh = { ...parsed[0], _justPublished: true, versions: [...parsed[0].versions, ...(known?.versions || []).filter(v => v.txid !== parsed[0].txid)].slice(0, 10) };
      if (known?.authorAddr && known.authorAddr !== fresh.authorAddr) return;   // somebody else's record for this app
      const idx = _apps.findIndex(a => (a.appId || a.id) === fresh.appId);
      if (idx >= 0) _apps[idx] = fresh; else _apps = [fresh, ..._apps];
      window.__v3ab_apps = _apps;
      if (_tab === 'browse') _renderBrowse();
    });
  }

  // ── Load apps from snapshot + chain ───────────────────────────────────────
  async function loadApps() {
    if (_loading) return;
    _loading = true;
    _loadError = null;
    _render();

    // BUG #6 fix (2026-08-30): both network calls below (_bc.data.fetch and
    // the v2data history fetch) previously had only a .catch(() => null),
    // which does nothing if the underlying promise never settles at all
    // (an unenforced timeout somewhere in the peer-fetch chain) -- loadApps()
    // then hung forever with _loading stuck true and no way for the user to
    // know or retry. Mirrors inbox.js's fetchTxSafe pattern: attach .catch
    // immediately (so a very late rejection doesn't surface as unhandled),
    // then race against a client-side timeout that resolves to a sentinel.
    const LOAD_TIMEOUT_MS = 15000;
    const _TIMED_OUT = Symbol('build-app:loadApps:timeout');
    const withTimeout = (p) => Promise.race([
      p,
      new Promise(resolve => setTimeout(() => resolve(_TIMED_OUT), LOAD_TIMEOUT_MS)),
    ]);

    try {
      const _bc = bc();
      // 1. Worker-first (#APPS) + chain-fallback via the shared bc.data layer —
      // same path every other kind (profiles/market/agents/...) goes through,
      // instead of a private fetch(SNAPSHOT_URL) that 404s forever once a
      // snapshot kind is retired and silently drops straight to a 100-row
      // chain scan on every single Browse open.
      // No {limit} override: verified live that WhatsOnChain's own
      // /address/.../history caps out around 100 rows for a busy anchor like
      // #APPS regardless of what we ask for, so raising this past the shared
      // default (30) buys nothing and only adds N concurrent /api/woc tx-hex
      // fetches (each with its own retry chain) — 300 measurably risked
      // multi-second hangs in testing. The real fix for "more than the last
      // ~100 events" is a persistent indexer (Phase 2.1, not done yet), not a
      // bigger client-side scan window.
      const result0 = _bc?.data?.fetch
        ? await withTimeout(_bc.data.fetch('apps').catch(() => null))
        : null;
      // A timeout here isn't fatal on its own -- fall through to the
      // rawRecords/direct-scan paths below exactly as a null result already
      // does, rather than treating "slow" the same as "hard error."
      const result = result0 === _TIMED_OUT ? null : result0;

      // Worker snapshot shape (indexers/apps/apps_indexer.mjs, Phase 2.1): the
      // indexer already decoded + deduped (latest-per-appId, anti-hijack-lite)
      // server-side, so `apps` is a ready-to-render object keyed by appId —
      // no client-side JSON.parse needed. This is the SAME field-name shape
      // _appCard/_renderDetail already read (appId/name/icon/txid/lockSats/
      // expiresAt/...), by construction, not by coincidence: this indexer
      // was written to match what this file already expected to render.
      // (`items[].record` was an earlier, never-verified assumption modeled
      // on the self-host infra/indexer/server.mjs kit — the real per-kind
      // indexers running on Hetzner, e.g. contracts/profiles, keep `items`
      // as a bare {txid,anchor} list for the BC_SNAP1 signature and put
      // decoded content in their own kind-specific top-level key instead.)
      // Presence of a well-formed `apps` object is authoritative on its own —
      // an empty {} from a live indexer means "genuinely zero apps right
      // now" (the real current state), not "try harder." Checking .length
      // instead here would silently degrade every empty-but-correct response
      // into the 10+ second chain-scan fallback below, forever, defeating
      // the point of standing up the indexer at all.
      _hidden = result?.hidden || {};
      if (result?.apps && typeof result.apps === 'object' && !Array.isArray(result.apps)) {
        // An empty list next to hundreds of `items` is normal: items are ALL records of #APPS, and nearly all of them are the platform's
        // own nameless manifests. Treating that as a broken index sent every visitor into a scan that never finished.
        _apps = Object.values(result.apps).filter(a => a?.name);
        window.__v3ab_apps = _apps;
        _loading = false; _render(); return;
      }

      const rawRecords = [];
      if (Array.isArray(result?.items)) {
        // Opportunistic: honor a full decoded record if some snapshot ever
        // does embed it in items (e.g. a self-hosted infra/indexer/server.mjs).
        for (const it of result.items) if (it?.record) rawRecords.push({ text: it.record, txid: it.txid, ts: it.ts || 0, height: it.height || 0 });
      } else if (Array.isArray(result?.spaces)) {
        // bc.data chain-fallback shape
        for (const it of result.spaces) if (it?.raw) rawRecords.push({ text: it.raw, txid: it.txid, ts: it.time || 0, height: it.height || 0 });
      }

      if (rawRecords.length) {
        _apps = await _withOwners(await _parseAppRecords(rawRecords));
        window.__v3ab_apps = _apps;
        _loading = false; _render(); return;
      }

      // 2. Last resort: direct scan (bc.data unavailable, or both worker and
      // chain-fallback came back empty/erroring above). Same 100-row cap as
      // before this fix — only reached when the shared path in step 1 has
      // nothing at all to offer.
      if (!_bc?.v2data) { _loading = false; _render(); return; }
      const anchorAddr = _bc.util?.addressFromHashtag?.('#APPS');
      if (!anchorAddr) { _loading = false; _render(); return; }
      const history0 = await withTimeout((_bc.v2data.fetchHistoryWithData
        ? _bc.v2data.fetchHistoryWithData(anchorAddr)
        : _bc.v2data.fetchHistory(anchorAddr)).catch(() => []));
      // This is the last-resort path (step 2) -- if it also times out, there
      // is nothing further to fall back to, so surface a real error/retry
      // state instead of leaving _apps stale and _loading spinning forever.
      if (history0 === _TIMED_OUT) { _loadError = 'Timed out loading apps. Check your connection and retry.'; _loading = false; _render(); return; }
      const history = history0;
      const rows = [];
      // slice(-100): fetchHistory is ascending-by-height, so the previous
      // slice(0, 100) read the OLDEST 100 records of #APPS — i.e. this
      // last-resort path could never show an app published after the anchor's
      // 100th record (docs/plans/anchor-scan-scaling-audit.md, class F3).
      // Tradeoff worth stating: _parseAppRecords' anti-hijack rule wants the
      // EARLIEST record of an appId to fix its author claim, and a newest-N
      // window may not contain it for a very old app. That determination is
      // authoritative in the apps indexer (full history, signed snapshot,
      // tried first at loadApps() above) — this path only runs when both the
      // worker AND bc.data's fallback are unavailable, and a browse list that
      // structurally cannot show new apps is not a useful degraded mode.
      for (const row of (history || []).slice(-100)) {
        try {
          const text = row.op_return || _extractOpReturn(await _bc.v2data.fetchTx(row.tx_hash||row.txid).catch(()=>null));
          if (!text) continue;
          rows.push({ text, txid: row.txid || row.tx_hash, ts: row.time || 0, height: row.height || 0 });
        } catch {}
      }
      _apps = await _withOwners(await _parseAppRecords(rows));
      window.__v3ab_apps = _apps; // expose for install handler
    } catch (e) {
      // BUG #6 fix: a genuine thrown error (not just a timeout, handled
      // above) used to be swallowed here with no visible feedback either --
      // same "stuck loading forever" symptom from the user's side. Only
      // surface it if step 1 didn't already leave something to show.
      if (!_apps.length) _loadError = 'Failed to load apps' + (e?.message ? ': ' + e.message : '.') + ' Retry?';
    }
    _loading = false;
    _render();
  }

  // The shell's decoder: it reads the push length. The one that lived here used Buffer, which no browser has, and a wrong offset — so it
  // always answered null, and boosts, attestations and My Apps stayed empty for everybody.
  const _extractOpReturn = tx => { try { return bc()?.v2data?._decodeOpReturn?.(tx) || null; } catch { return null; } };

  // ── Installed apps helpers ─────────────────────────────────────────────────
  // Sync read — bc.settings.getInstalledApps is async, read localStorage directly
  function getInstalled() {
    try {
      const pfId = bc()?.profiles?.getActive?.()?.pfId;
      if (pfId) {
        const s = JSON.parse(localStorage.getItem('bc_v3_settings_' + pfId) || 'null');
        if (Array.isArray(s?.installed_apps)) return s.installed_apps;
      }
      return JSON.parse(localStorage.getItem('bc_v3_installed_apps') || '[]');
    } catch { return []; }
  }

  function isInstalled(appId) {
    return getInstalled().some(a => (a.appId || a.id) === appId);
  }

  // ── Tab: Browse ────────────────────────────────────────────────────────────
  let _hidden = {};       // appId → reason: taken off the list by a person after a complaint (infra/lib/apps-moderate.mjs)
  const HIDDEN_WHY = { rights: 'a complaint about somebody else’s rights', illegal: 'illegal content', fraud: 'deceiving people' };
  const _terms = app => bc()?.appStore?.terms?.(app) || null, _priceWords = t => !t.cents ? t.sats + ' sats' : t.cents < 100 ? t.cents + '¢' : '$' + (t.cents / 100).toFixed(2);
  const _fee = app => bc()?.appStore?.mintFee?.(app) || 0;
  const _priceTag = app => _terms(app) ? `<span title="Paid once, straight to the owner" style="background:rgba(88,166,255,.15);color:var(--c-blue,#58a6ff);border-radius:99px;padding:1px 8px;font-size:11px;font-weight:700">${_priceWords(_terms(app))}</span>` : '';
  // The whole app is for sale: its certificate is an NFT with a price (indexers/apps/apps_indexer.mjs `deed`). The page of that NFT sells it.
  const _onSale = app => app?.deed?.status === 'listed' && app.deed.price > 0 && /^[0-9a-f]{64}_\d{1,4}$/.test(app.deed.origin) ? app.deed.price : 0;
  let _satsPerUsd = 0, _rateP = null;
  function _loadRate(tries = 5) {
    if (_satsPerUsd || _rateP) return;
    _rateP = Promise.resolve(bc()?.loadModule?.('pay-core')).then(() => bc()?.pay?.quote?.()).catch(() => null).then(q => {
      _rateP = null; if (+q?.satsPerUsd > 0) { _satsPerUsd = +q.satsPerUsd; if (['detail', 'mine'].includes(_tab) || (_tab === 'browse' && document.activeElement?.id !== 'v3ab-search')) _render(); }   // not under somebody who is typing
      else if (tries > 1 && $('v3ab-content')) setTimeout(() => _loadRate(tries - 1), 4000);
    });
  }
  const _money = sats => { const c = _satsPerUsd ? sats / _satsPerUsd * 100 : 0; return !c ? `${Number(sats).toLocaleString('en-US')} sats` : c < 99.5 ? (c < 9.95 ? +c.toFixed(1) : Math.round(c)) + '¢' : '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  const _nftHref = origin => '/nft/i/' + encodeURIComponent(origin);
  window.__v3ab_nft = function(origin, ev) { if (ev && (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button)) return true; ev?.preventDefault?.(); ev?.stopPropagation?.(); _ctx?.navigate?.('nft', ['i', origin]); return false; };
  const _saleTag = app => _onSale(app) ? `<a href="${_nftHref(app.deed.origin)}" onclick="return __v3ab_nft(${jsq(app.deed.origin)},event)" title="The app itself is for sale: whoever buys it publishes its next versions and gets its income" style="background:rgba(63,185,80,.15);color:var(--c-green,#3fb950);border-radius:99px;padding:1px 8px;font-size:11px;font-weight:700;text-decoration:none">For sale: ${_money(_onSale(app))}</a>` : '';
  let _search = '';
  let _category = '';     // '' = all
  let _sortMode = 'boosted'; // 'boosted' | 'new' | 'name'
  let _detailAppId = null;

  function _findApp(appId) {
    return (window.__v3ab_apps || _apps || []).find(a => (a.appId || a.id) === appId) || null;
  }

  function _renderBrowse() {
    const c = $('v3ab-content');
    if (!c) return;

    if (_loading) {
      c.innerHTML = `<div style="padding:30px;text-align:center"><span class="v3ab-spinner"></span><br><br><span style="color:var(--c-text3,#6b7280);font-size:13px">Loading apps…</span></div>`;
      return;
    }

    // BUG #6 fix: loadApps() can now fail/time out visibly instead of
    // hanging forever with the spinner above stuck on-screen -- give the
    // user an explicit error and a way to try again.
    if (_loadError && !(Array.isArray(_apps) && _apps.length)) {
      c.innerHTML = `<div style="padding:30px;text-align:center">
        <div style="color:var(--c-text3,#6b7280);font-size:13px;margin-bottom:12px">⚠ ${_esc(_loadError)}</div>
        <button class="v3ab-btn" id="v3ab-browse-retry">↻ Retry</button>
      </div>`;
      c.querySelector('#v3ab-browse-retry')?.addEventListener('click', () => loadApps());
      return;
    }

    const q = _search.toLowerCase();
    const safeApps = Array.isArray(_apps) ? _apps : [];
    const nowSec = Math.floor(Date.now()/1000);
    const isBoosted = a => (a.lockSats || 0) > 0 && (a.expiresAt || 0) > nowSec;

    const byCategory = _category
      ? safeApps.filter(a => (a.category || 'other') === _category)
      : safeApps;
    const filtered = q
      ? byCategory.filter(a => (a.name||'').toLowerCase().includes(q) || (a.description||'').toLowerCase().includes(q))
      : byCategory;

    const sorters = {
      // Default: boosted (unexpired lockSats) first, then newest
      boosted: (a, b) => (isBoosted(b) ? b.lockSats||0 : 0) - (isBoosted(a) ? a.lockSats||0 : 0) || (b._ts||0) - (a._ts||0),
      new:     (a, b) => (b._ts||0) - (a._ts||0),
      name:    (a, b) => (a.name||'').localeCompare(b.name||''),
      sale:    (a, b) => !!_onSale(b) - !!_onSale(a) || _onSale(a) - _onSale(b),
    };
    if (safeApps.some(_onSale)) _loadRate();
    const list = [...filtered].sort(sorters[_sortMode] || sorters.boosted);

    const catCounts = {};
    for (const a of safeApps) catCounts[a.category || 'other'] = (catCounts[a.category || 'other'] || 0) + 1;

    const bar = safeApps.length ? '' : ' hidden';   // no search box over an empty shelf
    c.innerHTML = `
      <div class="v3ab-search"${bar}>
        <input class="v3ab-input" id="v3ab-search" placeholder="🔍 Search apps…" value="${_esc(_search)}" oninput="__v3ab_search(this.value)">
      </div>
      <div style="${bar ? 'display:none' : 'display:flex'};gap:8px;margin-bottom:14px;flex-wrap:wrap">
        <select class="v3ab-input" style="width:auto;flex:0" onchange="__v3ab_setCategory(this.value)">
          <option value="">All categories (${safeApps.length})</option>
          ${CATEGORIES.map(cat => `<option value="${cat}" ${_category===cat?'selected':''}>${cat} (${catCounts[cat]||0})</option>`).join('')}
        </select>
        <select class="v3ab-input" style="width:auto;flex:0" onchange="__v3ab_setSort(this.value)">
          <option value="boosted" ${_sortMode==='boosted'?'selected':''}>Sort: Boosted first</option>
          <option value="new" ${_sortMode==='new'?'selected':''}>Sort: Newest</option>
          <option value="name" ${_sortMode==='name'?'selected':''}>Sort: Name</option>
          <option value="sale" ${_sortMode==='sale'?'selected':''}>Sort: For sale first</option>
        </select>
      </div>
      ${list.length === 0 ? `<div class="v3ab-empty">${safeApps.length === 0 ? 'Nobody has published an app yet.<br>Yours can be the first: write it, or have the Copilot write it, try it here, publish it.<br><br><button class="v3ab-btn v3ab-btn--primary" onclick="__v3ab_setTab(\'create\')">Create an app</button> <a class="v3ab-btn v3ab-btn--ghost" style="text-decoration:none" href="/dev" target="_blank" rel="noopener">How it works</a>' : 'No matches.'}</div>` : ''}
      <div class="v3ab-grid">
        ${list.map(_appCard).join('')}
      </div>
      <div style="margin-top:16px;text-align:right">
        <button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_reload()" style="font-size:11px">↺ Refresh</button>
      </div>
    `;
    _verifyDnsBadges();
  }

  // ── DNS trust badge (Phase 3.3) ─────────────────────────────────────────
  // Does the manifest's self-declared dnsName actually resolve (via the real
  // chain of DN| records) to THIS app's ML txid — or is it just a string
  // anyone could have typed into their JSON? Shared by Browse cards and the
  // detail view. Results cached per name for the module's lifetime: Browse
  // re-renders on every search keystroke, and re-resolving every name against
  // the chain each time would hammer the proxy for no new information.
  // Read-only and non-blocking — informs, never gates Install.
  const _dnsVerifyCache = {}; // name → Promise<state|null>
  function _dnsResolveCached(name) {
    if (!_dnsVerifyCache[name]) {
      _dnsVerifyCache[name] = Promise.resolve()
        .then(() => bc()?.dns?.resolve?.(name))
        .catch(() => null);
    }
    return _dnsVerifyCache[name];
  }
  function _dnsBadgeHtml(name, verified) {
    return `🌐 ${_esc(name)}.bit ${verified
      ? '<span style="color:var(--c-green,#3fb950)" title="This name resolves on-chain to this exact app manifest">✓</span>'
      : '<span style="color:var(--c-text3,#6b7280)" title="Declared in the manifest but does not currently resolve to this app — could be stale or spoofed">⚠ unverified</span>'}`;
  }
  function _verifyDnsBadges() {
    document.querySelectorAll('#v3ab-content .v3ab-dns-chip').forEach(chip => {
      const name = chip.dataset.dns, txid = chip.dataset.txid;
      if (!name) return;
      _dnsResolveCached(name).then(state => {
        if (!chip.isConnected) return;
        const verified = state?.status === 'ACTIVE' && (state.targetType === 'app' ? state.targetRef === chip.dataset.app : state.targetRef === txid);
        chip.innerHTML = _dnsBadgeHtml(name, verified);
      });
    });
  }

  function _appCard(app) {
    const inst = isInstalled(app.appId || app.id || app.name);
    const icon = _esc(app.icon || '📦');
    const name = _esc(app.name || 'Unnamed App');
    const ver  = _esc(app.version || '');
    const desc = _esc((app.description || '').slice(0, 90));
    const id   = _esc(app.appId || app.id || '');
    const txid = _esc(app.txid || '');
    const jId = jsq(app.appId || app.id), jTx = jsq(app.txid), jName = jsq(app.name);
    const nowSec = Math.floor(Date.now()/1000);
    const isBoosted = (app.lockSats || 0) > 0 && (app.expiresAt || 0) > nowSec;
    const boostBadge = isBoosted
      ? `<span style="background:rgba(245,158,11,.15);color:var(--c-orange,#f59e0b);border-radius:99px;padding:1px 7px;font-size:9px;font-weight:700">⚡ ${Math.round((app.lockSats||0)/1000)}K sats</span>`
      : '';
    const justPublishedBadge = app._justPublished
      ? `<span title="Seen live over UMS — not yet confirmed on chain" style="background:rgba(88,166,255,.15);color:var(--c-blue,#58a6ff);border-radius:99px;padding:1px 7px;font-size:9px;font-weight:700">🆕 just published</span>`
      : '';
    // Phase 3.1 — anti-hijack rejections are surfaced, not swallowed: either
    // counted by the indexer (app.hijackAttempts in the snapshot) or by the
    // client-side chain-fallback parse (_parseAppRecords above).
    const hijackBadge = (app.hijackAttempts || 0) > 0
      ? `<span title="${_esc(app.hijackAttempts)} republish attempt(s) from a different address were rejected (anti-hijack). The listed version is by the owner of the app." style="background:rgba(248,81,73,.15);color:var(--c-red,#f85149);border-radius:99px;padding:1px 7px;font-size:9px;font-weight:700">⚠ contested</span>`
      : '';
    // Phase 5.2 — anonymous APP_INSTALL| pings counted by the indexer on #app_<txid12>
    const installsBadge = (app.installs || 0) > 0
      ? `<span title="Anonymous install pings seen on this app's anchor" style="background:rgba(63,185,80,.12);color:var(--c-green,#3fb950);border-radius:99px;padding:1px 7px;font-size:9px;font-weight:700">⬇ ${_esc(app.installs)}</span>`
      : '';
    // Phase 3.3 — DNS trust badge in Browse cards too (was detail-only):
    // rendered as a neutral chip first, then upgraded async by
    // _verifyDnsBadges() once bc.dns.resolve confirms/denies the claim.
    const dnsChip = app.dnsName
      ? `<span class="v3ab-dns-chip" data-dns="${_esc(app.dnsName)}" data-app="${id}" data-txid="${txid}" style="font-size:10px;color:var(--c-text3,#6b7280)">🌐 ${_esc(app.dnsName)}.bit <span style="opacity:.6">…</span></span>`
      : '';

    // overlay_roadmap.md #3 — ML manifest.contracts[] declares sCrypt deps
    const contracts = Array.isArray(app.contracts) ? app.contracts.filter(c => c?.name) : [];
    const contractsBadge = contracts.length
      ? `<span title="${_esc(contracts.map(c=>c.name).join(', '))}" style="background:rgba(124,58,237,.15);color:var(--c-purple,#a78bfa);border-radius:99px;padding:1px 7px;font-size:9px;font-weight:700">⛓ uses ${contracts.length} contract${contracts.length>1?'s':''}</span>`
      : '';
    const missingAdapters = contracts.filter(c => !window.BitClawScryptAdapters?.[c.name]);

    return `<div class="v3ab-card" style="${isBoosted?'border-color:rgba(245,158,11,.4)':''}">
      <div class="v3ab-card-head" style="cursor:pointer" onclick="__v3ab_openDetail(${jId})" title="View details">
        <div class="v3ab-icon">${icon}</div>
        <div>
          <div class="v3ab-card-name">${name} ${_priceTag(app)} ${_saleTag(app)} ${boostBadge} ${justPublishedBadge} ${hijackBadge} ${installsBadge}</div>
          ${ver || dnsChip ? `<div class="v3ab-card-ver">${ver ? 'v' + ver : ''} ${dnsChip}</div>` : ''}
        </div>
      </div>
      <div class="v3ab-card-desc">${desc || '<span style="opacity:.5">No description</span>'}</div>
      ${contractsBadge ? `<div style="margin:4px 0">${contractsBadge}</div>` : ''}
      <div class="v3ab-card-footer">
        ${txid ? `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_openApp(${jTx},${jId})" title="Open app">▶ Open</button>` : ''}
        ${inst
          ? `<button class="v3ab-btn v3ab-btn--danger" onclick="__v3ab_uninstall(${jId})">✕ Remove</button>`
          : `<button class="v3ab-btn v3ab-btn--install" onclick="__v3ab_install(${jId},${jTx})">+ Install</button>`
        }
        ${txid ? `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_boostApp(${jTx},${jName})" title="Boost this app" style="font-size:11px">⚡</button>` : ''}
        ${missingAdapters.length
          ? `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_installAdapters(${jId})" title="${_esc(missingAdapters.map(c=>c.name).join(', '))}">⛓ Install adapters</button>`
          : ''
        }
      </div>
    </div>`;
  }

  // ── App detail view ─────────────────────────────────────────────────────
  window.__v3ab_openDetail = function(appId) {
    _detailAppId = appId;
    _tab = 'detail';
    _ctx?.setParams?.(['detail', appId]);
    _render();
  };
  window.__v3ab_closeDetail = function() {
    _tab = 'browse';
    _ctx?.setParams?.([]);
    _render();
  };
  window.__v3ab_goProfile = function(pfId) { _ctx?.navigate?.('profile', [pfId]); };

  async function _renderDetail() {
    const c = $('v3ab-content');
    if (!c) return;
    const app = _findApp(_detailAppId);
    if (!app) {
      c.innerHTML = `<div style="padding:30px;text-align:center">
        <div style="color:var(--c-text2,#8b949e)">${Object.hasOwn(_hidden, _detailAppId || '') ? `This app was taken off the list for ${HIDDEN_WHY[_hidden[_detailAppId]] || 'a complaint'}.` : `App not found${_loading ? ', still loading…' : '.'}`}</div>
        <button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_closeDetail()" style="margin-top:12px">← Back to Browse</button>
      </div>`;
      return;
    }
    const id       = _esc(app.appId || app.id || '');
    const name     = _esc(app.name || 'Unnamed App');
    const icon     = _esc(app.icon || '📦');
    const ver      = _esc(app.version || '');
    const desc     = _esc(app.description || '');
    const category = _esc(app.category || '');
    const txid     = _esc(app.txid || '');
    const jId = jsq(app.appId || app.id), jTx = jsq(app.txid), jName = jsq(app.name);
    const mainRef  = Array.isArray(app.mainChunks) ? `${app.mainChunks.length} chunk(s)` : (app.main ? _esc(String(app.main).slice(0, 16)) + '…' : '—');
    const authorPfId = _esc(app.authorPfId || '');
    const nowSec = Math.floor(Date.now() / 1000);
    const isBoosted = (app.lockSats || 0) > 0 && (app.expiresAt || 0) > nowSec;
    const inst = isInstalled(app.appId || app.id);
    const perms = PERMISSION_DEFS.filter(p => Array.isArray(app.permissions) && app.permissions.includes(p.id));

    c.innerHTML = `
      <button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_closeDetail()" style="margin-bottom:14px;font-size:12px">← Back to Browse</button>
      <div class="v3ab-card" style="max-width:520px">
        <div class="v3ab-card-head">
          <div class="v3ab-icon" style="font-size:32px">${icon}</div>
          <div>
            <div class="v3ab-card-name" style="font-size:16px">${name}${isBoosted ? ' ⚡' : ''} ${_priceTag(app)}</div>
            ${ver ? `<div class="v3ab-card-ver">v${ver}${category ? ' · ' + category : ''}</div>` : ''}
          </div>
        </div>
        <div style="margin:12px 0;font-size:13px;color:var(--c-text2,#8b949e);white-space:pre-wrap">${desc || '<span style="opacity:.5">No description</span>'}</div>
        ${authorPfId ? `<div style="font-size:12px;margin-bottom:6px"><a href="#" onclick="__v3ab_goProfile(${jsq(app.authorPfId)});return false" style="color:var(--c-accent)">👤 by ${authorPfId}</a></div>` : ''}
        ${app.authorAddr ? `<div class="v3ab-hint" style="margin-bottom:6px;overflow-wrap:anywhere">Owner: ${_esc(app.authorAddr)}${app.founderAddr && app.founderAddr !== app.authorAddr ? `. First published by ${_esc(app.founderAddr)}${app.deed?.since ? ', changed hands on ' + new Date(app.deed.since).toLocaleDateString() : ''}` : ''}</div>` : ''}
        ${_onSale(app) ? `<div style="background:rgba(63,185,80,.08);border:1px solid rgba(63,185,80,.35);border-radius:8px;padding:10px 12px;margin:8px 0;font-size:13px"><b>This app is for sale: ${_money(_onSale(app))}</b><div class="v3ab-hint" style="margin:4px 0 8px">Whoever buys it publishes its next versions and gets its income.${app.deed.names?.length ? ` The name ${app.deed.names.slice(0, 3).map(n => _esc(n.name) + '.bit').join(', ')} goes with it.` : ''}</div><a class="v3ab-btn v3ab-btn--primary" style="text-decoration:none;display:inline-block" href="${_nftHref(app.deed.origin)}" onclick="return __v3ab_nft(${jsq(app.deed.origin)},event)">See the offer</a></div>`
          : app.deed?.origin ? `<div class="v3ab-hint" style="margin-bottom:6px">The app is an NFT: <a href="${_nftHref(app.deed.origin)}" onclick="return __v3ab_nft(${jsq(app.deed.origin)},event)" style="color:var(--c-accent)">its certificate</a></div>` : ''}
        <div class="v3ab-hint" style="margin-bottom:6px">Runs in a closed frame: it cannot see your key or this site’s data. Anything it wants to publish waits for you in the Outbox.</div>
        ${(app.hijackAttempts || 0) > 0 ? `<div style="font-size:11px;margin-bottom:6px;background:rgba(248,81,73,.08);border:1px solid rgba(248,81,73,.3);border-radius:6px;padding:6px 10px;color:var(--c-red,#f85149)">⚠ ${_esc(app.hijackAttempts)} republish attempt(s) for this appId from a different address were rejected (anti-hijack). You are seeing the original author's version.</div>` : ''}
        ${(app.installs || 0) > 0 ? `<div style="font-size:12px;margin-bottom:6px;color:var(--c-text2,#8b949e)">⬇ ${_esc(app.installs)} anonymous install ping${app.installs > 1 ? 's' : ''}</div>` : ''}
        <div id="v3ab-dns-badge-${id}" class="v3ab-dns-chip" data-dns="${_esc(app.dnsName || '')}" data-app="${id}" data-txid="${txid}" style="font-size:12px;margin-bottom:6px">${app.dnsName ? `🌐 ${_esc(app.dnsName)}.bit <span style="color:var(--c-text3,#6b7280)">(checking…)</span>` : ''}</div>
        <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:8px;padding:10px 12px;font-size:11px;font-family:monospace;color:var(--c-text3,#6b7280);margin:10px 0">
          <div>ML manifest: ${txid ? `<a href="https://whatsonchain.com/tx/${txid}" target="_blank" rel="noopener" style="color:var(--c-blue,#58a6ff)">${txid.slice(0,16)}…</a>` : '—'}</div>
          <div>Main module: ${mainRef}</div>
          ${(() => {
            // § 5.3 — Pro mode: last uncaught error this session (from shell's
            // BC_APP_ERROR registry), for debugging "it just shows a banner"
            const le = _ctx?.mode === 'pro' ? window.__v3_appLastError?.(app.appId || app.id) : null;
            return le ? `<div style="color:var(--c-red,#f85149)">last crash: ${_esc(le.message.slice(0, 140))}${le.source ? ' @ ' + _esc(le.source) + ':' + le.line : ''} · ${new Date(le.ts).toLocaleTimeString()}</div>` : '';
          })()}
        </div>
        ${perms.length ? `<div style="font-size:11px;color:var(--c-text3,#6b7280);margin-bottom:4px">Requests: ${perms.map(p => _esc(p.label)).join(', ')}</div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
          ${txid ? `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_openApp(${jTx},${jId})">▶ Preview</button>` : ''}
          ${inst
            ? `<button class="v3ab-btn v3ab-btn--danger" onclick="__v3ab_uninstall(${jId})">✕ Remove</button>`
            : `<button class="v3ab-btn v3ab-btn--install" onclick="__v3ab_install(${jId},${jTx})">+ Install</button>`
          }
          ${txid ? `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_boostApp(${jTx},${jName})">⚡ Boost</button>` : ''}
        </div>
        ${_terms(app) ? `<div class="v3ab-hint" style="margin-top:10px">Paid once, straight to the owner of the app, later versions included. The first ${_terms(app).trial ? +(_terms(app).trial / 60).toFixed(1) : 5} minutes are free.${app.sales ? ` Bought from ${_esc(app.sales)} address${app.sales > 1 ? 'es' : ''}.` : ''}</div>` : ''}
        ${_fee(app) ? `<div class="v3ab-hint" style="margin-top:10px">For every NFT made in it the author gets ${_fee(app)}¢. You see the payment before you send.</div>` : ''}
        ${_versionsHtml(app)}
        <div class="v3ab-bar" style="margin-top:12px"><button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_report(${jId})">Report this app</button></div>
        ${txid ? `
        <!-- Phase 3.4 — community attestations: ATTEST| records on this app's
             own #app_<txid12> anchor, shown as a social signal (never a gate) -->
        <div style="margin-top:16px;border-top:1px solid var(--c-border,#30363d);padding-top:12px">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
            <span style="font-size:12px;font-weight:600;color:var(--c-text2,#8b949e)">Community attestations</span>
            <span style="flex:1"></span>
            <button class="v3ab-btn v3ab-btn--ghost" style="font-size:11px" onclick="__v3ab_attest(${jTx},'up',${jName})">👍 Vouch</button>
            <button class="v3ab-btn v3ab-btn--ghost" style="font-size:11px" onclick="__v3ab_attest(${jTx},'down',${jName})">⚠ Flag</button>
          </div>
          <div id="v3ab-attest-${id}" style="font-size:11px;color:var(--c-text3,#6b7280)">Loading attestations…</div>
        </div>` : ''}
      </div>`;

    // Async DNS badge (Phase 3.3) — shared cached resolver, same one Browse
    // cards use. Read-only, non-blocking — never gates Install, only informs.
    _verifyDnsBadges();
    if (txid) _loadAttestations(app.appId || app.id, app.txid);
  }

  // ── Community attestations (Phase 3.4, optional social signal) ──────────
  // Record: ATTEST|<appTxid>|<verdict>|<comment>|<ts>|<attesterAddr>
  //   verdict ∈ up|down · comment: free text ≤120 chars, pipes stripped
  //   (the plan's "commentRef" slot — inline text is more useful than a txid
  //   pointer for v1 and stays format-compatible) · attesterAddr: trailing,
  //   optional — self-declared, so it's a dedup key, NOT proof of identity.
  // Anchored to the app's own #app_<txid12> anchor (same one ATP boosts and
  // APP_INSTALL pings use), so one history fetch serves the whole detail view.
  // Purely a social signal: displayed, never enforced.
  // ── Older versions: every version stays on the chain, and the browser remembers which one it runs ───────────────
  function _versionsHtml(app) {
    const id = app.appId || app.id, list = (app.versions || []).filter(v => /^[0-9a-f]{64}$/i.test(v?.txid)), mine = getInstalled().find(a => (a.appId || a.id) === id)?.txid;
    if (list.length < 2) return '';
    return `<details style="margin-top:12px;font-size:13px"><summary style="cursor:pointer">Versions (${list.length})</summary>${list.map((v, i) => `<div class="v3ab-bar" style="padding:6px 0;border-top:1px solid var(--c-border,#30363d)">
      <span style="flex:1;min-width:140px">${v.version ? 'v' + _esc(v.version) : _esc(v.txid.slice(0, 10)) + '…'}${i ? '' : ', the newest'} <span class="v3ab-hint">${v.ts ? new Date(v.ts * 1000).toLocaleDateString() : ''}</span></span>
      ${v.txid === mine ? '<span class="v3ab-hint">installed</span>' : `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_installVersion(${jsq(id)},${jsq(v.txid)})">Install this one</button>`}</div>`).join('')}</details>`;
  }
  window.__v3ab_installVersion = async function(appId, txid) {
    const app = _findApp(appId), v = app?.versions?.find(x => x.txid === txid); if (!v) return;
    let perms = null; try { perms = JSON.parse(_extractOpReturn(await bc().v2data.fetchTx(txid)).split('|').slice(4).join('|')).permissions || []; } catch {}
    const asks = !perms ? 'What it may do could not be read right now; you will see it above the app.' : perms.length ? 'It may: ' + PERMISSION_DEFS.filter(p => perms.includes(p.id)).map(p => p.label.toLowerCase()).join(', ') + '.' : 'It asks for no extra permissions.';
    if (!(await _confirmAsync(`Install “${app.name || appId}”${v.version ? ' v' + v.version : ''}?\n\n${asks} What the app has kept in this browser stays.${v.txid === app.txid ? '' : ' It will not change by itself; the newest version is offered in Installed.'}`))) return;
    _doInstall(appId, txid, { ...app, version: v.version }, { isUpdate: isInstalled(appId) });
  };

  // ── Complaints: a person reads them. Nothing is hidden by itself ───────────────────────────────────────────────
  window.__v3ab_report = function(appId) {
    const app = _findApp(appId), wrap = document.createElement('div'); if (!app) return;
    wrap.style.cssText = 'position:fixed;inset:0;z-index:9500;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px';
    wrap.innerHTML = `<form role="dialog" aria-label="Report this app" style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:12px;padding:20px;max-width:420px;width:100%;max-height:90vh;overflow:auto;display:flex;flex-direction:column;gap:12px;font-size:14px">
      <b style="font-size:15px">Report “${_esc(app.name || appId)}”</b>
      ${[['fraud', 'It deceives people: asks for keys, pretends to be somebody else'], ['rights', 'It uses my work or my name'], ['illegal', 'It is illegal'], ['other', 'Something else']].map(([k, t], i) => `<label style="display:flex;gap:8px;cursor:pointer"><input type="radio" name="reason" value="${k}"${i ? '' : ' checked'}><span>${t}</span></label>`).join('')}
      <textarea class="v3ab-textarea" name="note" maxlength="1000" aria-label="What is wrong" placeholder="What is wrong, and where to see it"></textarea>
      <input class="v3ab-input" name="contact" maxlength="200" aria-label="How to reach you" placeholder="How to reach you (optional)">
      <div class="v3ab-hint">A person reads every report. An app can be taken off this list; nobody can remove it from the blockchain.</div>
      <div class="v3ab-hint" data-m role="status"></div>
      <div class="v3ab-bar" style="justify-content:flex-end"><button type="button" class="v3ab-btn v3ab-btn--ghost" data-x>Cancel</button><button class="v3ab-btn v3ab-btn--primary">Send report</button></div></form>`;
    (document.getElementById('v3') || document.body).appendChild(wrap);
    const f = wrap.firstChild, close = () => wrap.remove(); f.querySelector('[data-x]').onclick = close; wrap.addEventListener('keydown', e => { if (e.key === 'Escape') close(); }); f.querySelector('input').focus();
    f.onsubmit = async e => {
      e.preventDefault(); const d = new FormData(f), b = f.querySelector('.v3ab-btn--primary'); b.disabled = true;
      try {
        const r = await fetch('https://api.1bitclaw.com/apps/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: appId, reason: d.get('reason'), note: d.get('note'), contact: d.get('contact') }), signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
        close(); _toast('Thank you. A person will look at it.');
      } catch (x) { b.disabled = false; f.querySelector('[data-m]').textContent = 'Not sent: ' + (x?.message || x); }
    };
  };

  async function _loadAttestations(id, appTxid) {
    const el = $('v3ab-attest-' + id);
    if (!el) return;
    try {
      const _bc = bc();
      const anchorAddr = _bc?.util?.addressFromHashtag?.('#app_' + appTxid.slice(0, 12));
      if (!anchorAddr || !_bc?.v2data) { el.textContent = 'Attestations unavailable (no chain access).'; return; }
      const history = await (_bc.v2data.fetchHistoryWithData
        ? _bc.v2data.fetchHistoryWithData(anchorAddr)
        : _bc.v2data.fetchHistory(anchorAddr)).catch(() => []);
      const byAttester = new Map(); // dedup: one live verdict per attester (last wins); no-addr records keyed by txid
      // slice(-100) — newest window. The last-wins-by-ts dedup below only ever
      // saw the OLDEST 100 attestations before, so on a popular app a fresh
      // verdict (including a ⚠ flag) simply never appeared.
      for (const row of (history || []).slice(-100)) {
        let text = row.op_return;
        if (!text) { try { text = _extractOpReturn(await _bc.v2data.fetchTx(row.tx_hash || row.txid)); } catch {} }
        if (!text?.startsWith('ATTEST|')) continue;
        const p = text.split('|');
        if (p[1] !== appTxid || !['up', 'down'].includes(p[2])) continue;
        let addr = ''; try { addr = await _bc.txEnvelope.provenSender(await _bc.v2data.fetchTx(row.tx_hash || row.txid)); } catch {}
        if (!addr) continue;                            // one vote per address that really signed, not per address written in the text
        const entry = { verdict: p[2], comment: (p[3] || '').slice(0, 120), ts: Number(p[4]) || 0, addr };
        const key = entry.addr || ('tx:' + (row.tx_hash || row.txid));
        const prev = byAttester.get(key);
        if (!prev || entry.ts >= prev.ts) byAttester.set(key, entry);
      }
      if (!el.isConnected) return;
      const all = [...byAttester.values()].sort((a, b) => b.ts - a.ts);
      if (!all.length) { el.textContent = 'No attestations yet — be the first to vouch for (or flag) this app.'; return; }
      const up = all.filter(a => a.verdict === 'up').length;
      const down = all.length - up;
      el.innerHTML = `
        <div style="margin-bottom:6px">
          <span style="color:var(--c-green,#3fb950)">👍 ${up}</span> ·
          <span style="color:${down ? 'var(--c-red,#f85149)' : 'var(--c-text3,#6b7280)'}">⚠ ${down}</span>
          <span style="color:var(--c-text3,#6b7280)"> · one per wallet; a wallet is not a person</span>
        </div>
        ${all.slice(0, 5).map(a => `<div style="padding:3px 0;border-top:1px solid var(--c-border,#30363d)">
          ${a.verdict === 'up' ? '👍' : '⚠'} ${a.comment ? _esc(a.comment) : '<span style="opacity:.5">(no comment)</span>'}
          <span style="color:var(--c-text3,#6b7280)">${a.addr ? ' — ' + _esc(a.addr.slice(0, 8)) + '…' : ''}${a.ts ? ' · ' + new Date(a.ts * 1000).toLocaleDateString() : ''}</span>
        </div>`).join('')}`;
    } catch (e) {
      if (el.isConnected) el.textContent = 'Could not load attestations: ' + (e?.message || e);
    }
  }

  window.__v3ab_attest = async function(appTxid, verdict, appName) {
    const _bc = bc();
    const addr = _bc?.wallet?.getAddress?.();
    if (!addr) { _toast('Connect wallet first'); return; }
    const raw = await _promptAsync(`${verdict === 'up' ? 'Vouch for' : 'Flag'} "${appName}" — optional short comment:`, '');
    if (raw === null) return; // user cancelled
    const comment = raw.replace(/\|/g, ' ').slice(0, 120);
    const ts = Math.floor(Date.now() / 1000);
    const record = `ATTEST|${appTxid}|${verdict}|${comment}|${ts}|${addr}`;
    _bc?.outbox?.addDraft?.({
      id: 'attest_' + appTxid.slice(0, 8) + '_' + Date.now().toString(36),
      label: `${verdict === 'up' ? '👍 Vouch' : '⚠ Flag'}: ${appName}`,
      record,
      anchors: ['#app_' + appTxid.slice(0, 12)],
      source: 'v3-build-app',
      meta: { action: 'attest', appTxid, verdict },
    });
    _toast('Attestation queued → Outbox. It appears here after broadcast + confirmation.');
  };

  // overlay_roadmap.md #3 — fetch /modules/scrypt-adapters/<slug>-adapter.js
  // for each manifest.contracts[].name not already registered in
  // window.BitClawScryptAdapters. Same CDN-script pattern as
  // v3-contracts.js loadAdapterFromCdn().
  window.__v3ab_installAdapters = async function(appId) {
    const app = (window.__v3ab_apps || _apps || []).find(a => (a.appId || a.id) === appId);
    const contracts = Array.isArray(app?.contracts) ? app.contracts.filter(c => c?.name) : [];
    if (!contracts.length) return;
    const results = [];
    for (const c of contracts) {
      if (window.BitClawScryptAdapters?.[c.name]) { results.push(`${c.name}: already installed`); continue; }
      const slug = c.name.toLowerCase().replace(/[^a-z0-9]/g, '-');
      const sources = [`/modules/scrypt-adapters/${slug}-adapter.js`, `/modules/scrypt-adapters/${c.name}-adapter.js`];
      let ok = false;
      for (const src of sources) {
        ok = await new Promise(resolve => {
          if (document.querySelector(`script[src="${src}"]`) && window.BitClawScryptAdapters?.[c.name]) { resolve(true); return; }
          const s = document.createElement('script');
          s.src = src;
          s.onload = () => resolve(!!window.BitClawScryptAdapters?.[c.name]);
          s.onerror = () => resolve(false);
          document.head.appendChild(s);
        });
        if (ok) break;
      }
      results.push(`${c.name}: ${ok ? 'installed ✓' : 'not found ✗'}`);
    }
    _toast('Adapter install:\n' + results.join('\n'));
    _renderBrowse();
  };

  window.__v3ab_search = function(v) { _search = v; _renderBrowse(); };
  window.__v3ab_setCategory = function(v) { _category = v || ''; _renderBrowse(); };
  window.__v3ab_setSort = function(v) { _sortMode = v || 'boosted'; _renderBrowse(); };
  window.__v3ab_reload = function() { _apps = []; _search = ''; loadApps(); };

  // Preview an app by its ML manifest txid, before install. NOT
  // window.open('/liquid_fast?tx=...') — that used to run the app's code
  // unsandboxed in a new same-origin tab (full access to bc_v3_wif in
  // localStorage, shared across tabs of the same origin). Goes through
  // shell's sandboxed iframe path instead — see window.__v3.previewApp
  // (docs/plans/third-party-dev-experience-plan.md § 2.2).
  window.__v3ab_openApp = function(txid, appId) {
    if (!txid) return;
    if (!window.__v3?.previewApp) { _toast('Preview unavailable — host runtime is out of date, try reloading.'); return; }
    const app = appId ? (window.__v3ab_apps || _apps || []).find(a => (a.appId || a.id) === appId) : null;
    window.__v3.previewApp(txid, appId || null, { name: app?.name, icon: app?.icon });
  };

  // Already-installed apps go through the real app-<id> route (same sandboxed
  // path, but backed by State.installedApps + proper URL/sidebar-active state)
  // rather than a one-off preview by raw txid.
  window.__v3ab_openInstalled = function(appId) {
    if (!appId) return;
    if (_ctx?.navigate) _ctx.navigate('app-' + appId);
    else window.__v3?.nav?.('app-' + appId);
  };

  function _doInstall(appId, txid, appMeta, opts = {}) {
    const installData = {
      id: appId,          // canonical field for shell
      appId,              // backward compat
      txid,
      name: appMeta.name || appId,
      icon: appMeta.icon || '📦',
      version: appMeta.version || '', // for the Installed tab's update check (§ 3.2)
      // docs/optimization-plan.md § 2.1 — ALL third-party apps mount through
      // the sandboxed iframe path (v3-shell.js _mountSandboxedApp); the legacy
      // direct-injection path was removed 2026-07-04. The field is kept for
      // record honesty only — the shell no longer branches on it, and
      // bc.settings.installApp() force-overwrites it to 'iframe' regardless.
      sandboxMode: 'iframe',
    };
    // Use shell's full install flow → sidebar refresh + chain sync
    if (window.__v3?.installApp) {
      window.__v3.installApp(installData);
    } else {
      const _bc = bc();
      try {
        if (_bc?.settings?.installApp) _bc.settings.installApp(installData);
        else {
          const apps = JSON.parse(localStorage.getItem('bc_v3_installed_apps') || '[]');
          apps.push({ ...installData, installedAt: Date.now() });
          localStorage.setItem('bc_v3_installed_apps', JSON.stringify(apps));
        }
      } catch {}
    }
    // § 5.2 — optional anonymous install signal: APP_INSTALL|<appId>|<ts> on
    // the app's own #app_<txid12> anchor. "Anonymous" = no address/identity
    // in the record itself (the funding input is still yours, as with any
    // tx). It's a DRAFT: nothing broadcasts unless you approve it in the
    // Outbox, and deleting it there opts out entirely. The apps indexer
    // counts these into the `installs` figure shown in Browse/detail.
    // Skipped on updates (§ 3.2) so one user never counts twice.
    if (txid && !opts.isUpdate) {
      try {
        bc()?.outbox?.addDraft?.({
          id: 'app_install_' + appId.replace(/[^\w-]/g, '_').slice(0, 24) + '_' + Date.now().toString(36),
          label: `Install signal: ${appMeta.name || appId} (anonymous, optional — delete to opt out)`,
          record: `APP_INSTALL|${appId}|${Math.floor(Date.now() / 1000)}`,
          anchors: ['#app_' + String(txid).slice(0, 12)],
          source: 'v3-build-app',
          meta: { action: 'app_install_ping', appId },
        });
      } catch {}
    }
    _render();
  }

  // ── Update channel (Phase 3.2) — never auto-updates ─────────────────────
  // "Update available" = the latest valid ML for this appId (worker snapshot
  // or anti-hijack-filtered chain scan — both already enforce same-author,
  // so a hijacker's manifest can never masquerade as an update) points at a
  // DIFFERENT txid than the one pinned at install time. One click re-pins.
  function _updateAvailable(installedApp) {
    const id = installedApp.appId || installedApp.id;
    const latest = _findApp(id);
    return (latest?.txid && installedApp.txid && latest.txid !== installedApp.txid) ? latest : null;
  }

  window.__v3ab_updateApp = async function(appId) {
    const installed = getInstalled().find(a => (a.appId || a.id) === appId);
    const latest = installed && _updateAvailable(installed);
    if (!latest) { _toast('No update found — the list may still be loading.'); return; }
    const permNote = Array.isArray(latest.permissions) && latest.permissions.length
      ? `\nPermissions in the new manifest: ${latest.permissions.join(', ')} (enforced from the new manifest at every mount)`
      : '';
    const by = t => (latest.versions || []).find(v => v.txid === t)?.by, was = by(installed.txid), now = by(latest.txid);
    const msg = `Update "${latest.name || appId}"?\n\n` +
      (now && was && now !== was ? `This app has a new owner. The version you have is by ${was}, the new one is by ${now}. Your data of this app stays, and the new owner's code will be able to read it.\n\n` : '') +
      `Installed: ${String(installed.txid).slice(0, 16)}…${installed.version ? ' (v' + installed.version + ')' : ''}\n` +
      `Latest:    ${latest.txid.slice(0, 16)}…${latest.version ? ' (v' + latest.version + ')' : ''}${permNote}\n\n` +
      `Your app data (bc.store) is kept — only the pinned code/manifest changes.`;
    if (!(await _confirmAsync(msg))) return;
    _doInstall(appId, latest.txid, latest, { isUpdate: true });
    _renderInstalled();
  };

  // Permissions actually enforced at runtime always come from the pinned ML
  // manifest txid at mount time (shell.js _fetchAppCode), never from this
  // cached Browse-list copy — this dialog is purely informational, shown
  // before the user commits, using whatever the app declared when it was
  // last scanned. If it lied and the on-chain manifest declares MORE than
  // shown here, the enforcement point (shell.js's BC_* message handler) still
  // only grants what THAT fetch returns — this dialog can undersell but can
  // never oversell what the sandbox will actually allow.
  window.__v3ab_install = function(appId, txid) {
    if (!appId || !txid) return;
    const appMeta = (window.__v3ab_apps || []).find(a => (a.appId || a.id) === appId) || {};
    const perms = PERMISSION_DEFS.filter(p => Array.isArray(appMeta.permissions) && appMeta.permissions.includes(p.id));

    document.getElementById('v3ab-install-modal')?.remove();
    const wrap = document.createElement('div');
    wrap.id = 'v3ab-install-modal';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:9500;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px';
    wrap.innerHTML = `
      <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:12px;padding:22px;max-width:380px;width:100%">
        <div style="font-weight:700;font-size:15px;margin-bottom:4px">${_esc(appMeta.icon || '📦')} Install "${_esc(appMeta.name || appId)}"?</div>
        <div style="font-size:12px;color:var(--c-text2,#8b949e);margin-bottom:14px;line-height:1.5">${_esc(EVERY_APP)}</div>
        ${perms.length ? '<div style="font-size:12px;color:var(--c-text2,#8b949e);margin-bottom:10px">This one also asks to:</div>' : ''}
        <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:18px">
          ${perms.map(p => `<div style="font-size:12px"><b>${_esc(p.label)}</b><br><span style="color:var(--c-text3,#6b7280);font-size:11px">${_esc(p.desc)}</span></div>`).join('')}
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button class="v3ab-btn v3ab-btn--ghost" onclick="document.getElementById('v3ab-install-modal').remove()">Cancel</button>
          <button class="v3ab-btn v3ab-btn--install" onclick="document.getElementById('v3ab-install-modal').remove();window.__v3ab_confirmInstall(${jsq(appId)},${jsq(txid)})">Install</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
  };
  window.__v3ab_confirmInstall = function(appId, txid) {
    const appMeta = (window.__v3ab_apps || []).find(a => (a.appId || a.id) === appId) || {};
    _doInstall(appId, txid, appMeta);
  };

  window.__v3ab_uninstall = function(appId) {
    // Use shell's full uninstall flow → sidebar + chain sync
    if (window.__v3?.uninstallApp) {
      window.__v3.uninstallApp(appId);
    } else {
      const _bc = bc();
      try {
        if (_bc?.settings?.uninstallApp) _bc.settings.uninstallApp(appId);
        else {
          const apps = JSON.parse(localStorage.getItem('bc_v3_installed_apps') || '[]');
          localStorage.setItem('bc_v3_installed_apps', JSON.stringify(
            apps.filter(a => (a.appId || a.id) !== appId)
          ));
        }
      } catch {}
    }
    _render();
  };

  // ── Load settings helpers ─────────────────────────────────────────────────
  window.__v3ab_clearCache = function() {
    const n = bc()?.settings?.clearModuleCache?.() || 0;
    _toast(`Cleared ${n} cached modules. Reload the page to re-fetch from blockchain.`);
    _renderInstalled();
  };

  window.__v3ab_setLoadAll = async function(val) {
    const _bc = bc();
    const ms = await _bc?.settings?.getModuleSettings?.().catch(() => ({})) || {};
    ms.load_all = val;
    await _bc?.settings?.setModuleSettings?.(ms);
    await _bc?.settings?.applyLoadSettings?.();
  };

  window.__v3ab_setStartup = async function(page) {
    const _bc = bc();
    const ms = await _bc?.settings?.getModuleSettings?.().catch(() => ({})) || {};
    ms.startup_page = page;
    await _bc?.settings?.setModuleSettings?.(ms);
    await _bc?.settings?.applyLoadSettings?.();
  };

  window.__v3ab_togglePreload = async function(modName, enabled) {
    const _bc = bc();
    const ms = await _bc?.settings?.getModuleSettings?.().catch(() => ({})) || {};
    ms.preload = ms.preload || [];
    if (enabled && !ms.preload.includes(modName)) ms.preload.push(modName);
    if (!enabled) ms.preload = ms.preload.filter(m => m !== modName);
    await _bc?.settings?.setModuleSettings?.(ms);
  };

  // ── Tab: My Apps ──────────────────────────────────────────────────────────
  // Active boosts: { postId → { postId, appTxid, lockAddr, lockSats, expiresAt, posterAddr, appName } }
  let _myBoosts = {};

  async function _loadMyApps() {
    const _bc = bc();
    const addr = _bc?.wallet?.getAddress?.();
    if (!addr) { _myApps = []; _myBoosts = {}; return; }
    _myLoading = true;
    try {
      // The shop's own list has every app with its proven author. What was sent from this browser and is not in the list yet comes from
      // the sent history. (There used to be a scan of the newest 60 records of #APPS here: all of them are the platform's.)
      const mine = new Map(_apps.filter(a => a.authorAddr === addr).map(a => [a.appId, a]));
      for (const h of [...(_bc.txHistory?.list?.() || [])].reverse()) {
        if (h.step !== 'publish:app' || !h.txid || (h.fromAddr && h.fromAddr !== addr) || !h.record?.startsWith('ML|')) continue;
        const f = h.record.split('|'), ts = Math.floor((h.broadcastedAt || 0) / 1000), known = _apps.find(a => a.appId === f[1]);
        if (known?.authorAddr && known.authorAddr !== addr) continue;                      // it was mine and I sold it
        if ((mine.get(f[1])?._ts || mine.get(f[1])?.ts || 0) >= ts) continue;
        try { mine.set(f[1], { ...JSON.parse(f.slice(4).join('|')), appId: f[1], txid: h.txid, authorAddr: addr, _ts: ts }); } catch {}
      }
      _myApps = [...mine.values()];
      await _readDeedDrafts(); _loadRate();
      _render();

      // Load ATP boost records from #APP_TOP_20
      _myBoosts = {};
      try { _atpTipCache = (await _bc.v2data?.wocGet?.('/chain/info'))?.blocks | 0; } catch {}
      const atpAnchor = _bc.util?.addressFromHashtag?.('#APP_TOP_20');
      if (atpAnchor) {
        const atpHistory = await _bc.v2data?.fetchHistory?.(atpAnchor).catch(() => []);
        // slice(-80) — my ACTIVE boosts are recent by definition; the oldest 80
        // records of a global anchor are the least likely to be mine and the
        // most likely to be already matured/withdrawn.
        for (const row of (atpHistory || []).slice(-80)) {
          const txid = row.tx_hash || row.txid;
          if (!txid) continue;
          try {
            const tx = await _bc.v2data?.fetchTx?.(txid);
            const text = _extractOpReturn(tx);
            if (text?.startsWith('ATP2|')) {
              // ATP2|appTxid|appId|title|ownerAddr|lockSats|matureHeight|lockVout|ts|iconRef
              // The AtpLock contract UTXO is vout `lockVout` of THIS tx — so
              // `txid` here IS the contract location for withdraw/reclaim.
              const p = text.split('|');
              const ownerAddr = p[4];
              const lockSats = parseInt(p[5]) || 0;
              const matureHeight = parseInt(p[6]) || 0;
              // Withdrawn already? Only a "yes, spent by …" is an answer; silence proves nothing and the boost stays listed.
              const spent = ownerAddr === addr && await _bc.v2data?.wocGet?.(`/tx/${txid}/0/spent`).catch(() => null);
              if (ownerAddr === addr && lockSats > 0 && !spent?.txid) {
                let ownerPkh = ''; try { ownerPkh = _atpOwnerPkh(ownerAddr); } catch {}
                _myBoosts['atp2_' + txid] = { v: 2, appTxid: p[1], appName: p[3], posterAddr: ownerAddr, ownerPkh, lockSats, matureHeight, lockMode: 'atplock', txid };
              }
              continue;
            }
            // Legacy honor-system ATP| records (read-only, grandfathered):
            // ATP|postId|appTxid|title|url|posterAddr|lockAddr|lockSats|expiresAt|ts|lockMode|lockVout|iconRef
            if (!text?.startsWith('ATP|')) continue;
            const p = text.split('|');
            const postId = p[1], posterAddr = p[5], lockAddr = p[6];
            const lockSats = parseInt(p[7]) || 0;
            const expiresAt = parseInt(p[8]) || 0;
            const lockMode = p[10] || 'honor';
            if (posterAddr === addr && postId && lockSats > 0) {
              _myBoosts[postId] = { v: 1, postId, appTxid: p[2], appName: p[3], posterAddr, lockAddr, lockSats, expiresAt, lockMode, txid };
            }
          } catch {}
        }
      }
    } catch {}
    _myLoading = false;
  }

  // Format expiry date nicely
  function _fmtExpiry(expiresAt) {
    if (!expiresAt) return '';
    const d = new Date(expiresAt * 1000);
    const now = Date.now();
    const diff = expiresAt * 1000 - now;
    if (diff < 0) return `⏰ Expired ${d.toLocaleDateString()}`;
    const days = Math.floor(diff / 86400000);
    if (days === 0) return `⚠️ Expires today`;
    if (days <= 3) return `⚠️ ${days}d left (${d.toLocaleDateString()})`;
    return `until ${d.toLocaleDateString()} (${days}d)`;
  }

  function _renderMyApps() {
    const c = $('v3ab-content');
    if (!c) return;
    const addr = bc()?.wallet?.getAddress?.();
    if (!addr) {
      c.innerHTML = `<div class="v3ab-empty">Connect wallet to see your published apps.</div>`;
      return;
    }
    if (_myLoading) {
      c.innerHTML = `<div class="v3ab-empty">Scanning blockchain for your apps…</div>`;
      return;
    }
    const refreshBtn = `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_reloadMine()" style="font-size:12px;margin-bottom:14px">↻ Refresh</button>`;
    if (_myApps.length === 0) {
      c.innerHTML = refreshBtn + `<div class="v3ab-empty">Nothing published from this wallet yet.<br><br><button class="v3ab-btn v3ab-btn--primary" onclick="__v3ab_setTab('create')">Create an app</button></div>`;
      return;
    }
    const nowSec = Math.floor(Date.now()/1000);

    // Build boost summary per app (may have multiple boosts)
    const boostByApp = {};
    Object.values(_myBoosts).forEach(b => {
      if (!boostByApp[b.appTxid]) boostByApp[b.appTxid] = [];
      boostByApp[b.appTxid].push(b);
    });

    c.innerHTML = refreshBtn + `<div class="v3ab-grid">${_myApps.map(app => {
      const id   = _esc(app.appId || '');
      const name = _esc(app.name || app.appId || 'App');
      const icon = _esc(app.icon || '📦');
      const txid = _esc(app.txid || '');
      const jId = jsq(app.appId), jTx = jsq(app.txid), jName = jsq(app.name), jDns = jsq(app.dnsName || String(app.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
      const ver  = _esc(app.version || '');
      const dns  = _esc(app.dnsName || '');
      const appBoosts = boostByApp[app.txid] || [];
      const tip = _atpTipCache || 0;
      // v2 (AtpLock): maturity by block height. v1 (legacy honor): by expiresAt.
      const isMature = b => b.v === 2 ? (tip && b.matureHeight ? tip >= b.matureHeight : false)
                                      : (b.expiresAt || 0) <= nowSec;
      const activeBoost = appBoosts.find(b => !isMature(b));
      const matureBoosts = appBoosts.filter(isMature);

      const boostInfo = activeBoost
        ? `<div style="background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.3);border-radius:6px;padding:6px 10px;margin-top:6px;font-size:11px">
             ⚡ Boosted: <b>${(activeBoost.lockSats||0).toLocaleString()} sats</b>
             <span style="color:var(--c-text3)"> ${activeBoost.v === 2 && tip && activeBoost.matureHeight ? 'matures in ~' + Math.max(0, Math.ceil((activeBoost.matureHeight - tip) / 144)) + 'd (block ' + activeBoost.matureHeight + ')' : _fmtExpiry(activeBoost.expiresAt)}</span>
             ${activeBoost.v === 2 ? `<button class="v3ab-btn v3ab-btn--ghost" style="font-size:9px;margin-left:6px;padding:2px 7px" onclick="__v3ab_withdrawBoostV2(${jsq(JSON.stringify(activeBoost))})" title="Exit now — returns sats but drops the ranking">↩ Withdraw early</button>` : ''}
           </div>`
        : '';

      const reclaimButtons = matureBoosts.map(b =>
        `<button class="v3ab-btn v3ab-btn--ghost" style="font-size:10px;border-color:var(--c-orange);color:var(--c-orange)"
          onclick="${b.v === 2 ? '__v3ab_reclaimBoostV2' : '__v3ab_reclaimBoostFull'}(${jsq(JSON.stringify(b))})"
          title="Reclaim ${(_esc(b.lockSats||0))} sats from expired boost">
          💰 Reclaim ${Math.round((b.lockSats||0)/1000)}K sats
         </button>`
      ).join('');

      return `<div class="v3ab-card">
        <div class="v3ab-card-head">
          <div class="v3ab-icon">${icon}</div>
          <div>
            <div class="v3ab-card-name">${name}</div>
            <div class="v3ab-card-ver">${ver}${dns ? ' · ' + dns + '.bit' : ''}</div>
          </div>
        </div>
        ${boostInfo}
        ${reclaimButtons ? `<div style="margin-top:6px">${reclaimButtons}</div>` : ''}
        <div class="v3ab-card-footer" style="margin-top:8px;flex-wrap:wrap">
          ${txid ? `<button class="v3ab-btn v3ab-btn--primary" onclick="__v3ab_openApp(${jTx},${jId})">▶ Open</button>` : ''}
          <button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_editApp(${jId})">✏ Update</button>
          ${!dns ? `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_registerDns(${jTx},${jDns})">🌐 DNS</button>` : `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_copyLink(${jDns},${jTx})">🔗 Link</button>`}
          <button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_boostApp(${jTx},${jName})" title="Lock sats to boost in Browse" style="font-size:11px">⚡ Boost</button>
          ${_deedOf(app).st === 'none' ? `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_sellApp(${jId})">🏷 Sell the app</button>` : ''}
        </div>
        ${_deedLine(app)}
      </div>`;
    }).join('')}</div>`;
    _fillNames();
  }

  window.__v3ab_reloadMine = async function() { await _loadMyApps(); _renderMyApps(); };

  // ── Selling the app itself ────────────────────────────────────────────────
  // The app gets a certificate: an ordinary 1Sat NFT whose record names the app (nft-core.js § the certificate of an app). Whoever holds it owns
  // the app. It is made once, by the publisher; the price, the sale, a gift and taking it off sale are the page of that NFT (/nft/i/<origin>).
  /** → { st: 'none' | 'waiting' (in the Outbox) | 'sent' (the index does not have it yet) | 'made', origin? } */
  function _deedOf(app) {
    if (app.deed?.origin) return { st: 'made', origin: app.deed.origin };
    const h = (bc()?.txHistory?.list?.() || []).find(x => x.step === 'app:deed' && x.txid && x.status !== 'failed' && x.meta?.appId === app.appId);
    if (h) return { st: 'sent', origin: h.txid + '_0' };
    return { st: _deedDrafts.has(app.appId) ? 'waiting' : 'none' };
  }
  let _deedDrafts = new Set();   // apps whose certificate waits in the Outbox
  async function _readDeedDrafts() {
    const l = await Promise.resolve(bc()?.outbox?.list?.()).catch(() => []);
    _deedDrafts = new Set((l || []).filter(d => d.step === 'app:deed' && !d.txid && !['sent', 'rejected', 'failed'].includes(d.status)).map(d => d.meta?.appId));
  }
  function _deedLine(app) {
    const d = _deedOf(app), box = (t, b = '') => `<div class="v3ab-hint" style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span>${t}</span>${b}</div>`;
    const link = t => `<a class="v3ab-btn v3ab-btn--ghost" style="text-decoration:none" href="${_nftHref(d.origin)}" onclick="return __v3ab_nft(${jsq(d.origin)},event)">${t}</a>`;
    if (d.st === 'waiting') return box('The certificate of this app waits in the Outbox.', '<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_goOutbox()">Open the Outbox</button>');
    if (d.st === 'sent') return box('The certificate is made. You can set a price now; people can buy when it is in a block, usually in about 10 minutes.', link('Set a price'));
    if (d.st === 'made') return (_onSale(app) ? box(`On sale for <b>${_money(_onSale(app))}</b>.`, link('See the offer')) : box('This app has a certificate. Whoever holds it owns the app.', link('Sell or give away'))) + (app.dnsName ? `<div class="v3ab-hint v3ab-name" data-app="${_esc(app.appId)}" style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"></div>` : '');
    return '';
  }
  // Does the .bit name go with the app? Said under every app that has a certificate and a name; the name is asked about on the chain (core.js bc.dns).
  const _day = sec => new Date(sec * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  async function _fillNames() {
    for (const el of document.querySelectorAll('#v3ab-content .v3ab-name')) {
      const app = _myApps.find(a => a.appId === el.dataset.app), name = app?.dnsName, _bc = bc(); if (!name || !app.deed) continue;
      const s = await _bc.dns.resolve(name).catch(() => null), step = x => x.step === 'dns:bind' && x.meta?.dnsName === name; if (!el.isConnected) continue;
      const waits = (await Promise.resolve(_bc.outbox?.list?.()).catch(() => []) || []).some(d => step(d) && !d.txid && !['sent', 'rejected', 'failed'].includes(d.status)), sent = (_bc.txHistory?.list?.() || []).some(h => step(h) && h.txid && h.status !== 'failed');
      const n = `<b>${_esc(name)}.bit</b>`, btn = (t, f) => `<button class="v3ab-btn v3ab-btn--ghost" onclick="${f}">${t}</button>`;
      el.innerHTML = !s || s.status === 'UNKNOWN' ? `<span>It could not be checked whose name ${n} is.</span>`
        : s.bound?.origin === app.deed.origin ? `<span>The name ${n} goes with the app. It is paid until ${_day(s.expiresAt)}.</span>`
        : s.status !== 'ACTIVE' ? `<span>The name ${n} is not registered, so it is not part of the app.</span>`
        : s.owner !== _bc.wallet?.getAddress?.() ? `<span>The name ${n} is not yours, so it is not part of the app.</span>`
        : waits ? `<span>Attaching the name ${n} waits in the Outbox.</span>${btn('Open the Outbox', '__v3ab_goOutbox()')}`
        : sent ? `<span>The name ${n} is being attached. It counts when it is in a block, usually in about 10 minutes.</span>`
        : !app.deed.confirmed ? `<span>When the certificate is in a block, you can attach the name ${n} to it.</span>`
        : `<span>The name ${n} is not part of the app yet.</span>${btn('Attach the name', `__v3ab_bindName(${jsq(app.appId)})`)}`;
    }
  }
  window.__v3ab_bindName = async function(appId) {
    const app = _myApps.find(a => a.appId === appId), _bc = bc(); if (!app?.deed || !app.dnsName) return;
    if (!(await _confirmAsync(`Attach ${app.dnsName}.bit to “${app.name}”?\n\nFrom then on the name belongs to whoever holds the certificate of the app. If you sell or give away the app, the name goes with it.\n\nThis cannot be undone: you will not be able to sell or transfer the name by itself.`))) return;
    try { await _bc.dns.bind(app.dnsName, app.deed.origin, appId); window.dispatchEvent(new CustomEvent('bc:outbox:updated')); _toast('It is in the Outbox. Send it to attach the name.', 7000); _fillNames(); }
    catch (e) { _toast(e?.message || String(e), 7000); }
  };
  window.__v3ab_goOutbox = () => _ctx?.navigate?.('outbox');

  // The picture of the certificate: the logo (a picture of the author's, or else the emoji) and the name of the app, drawn here. JPEG, about 30 KB.
  // A logo is drawn anew, so nothing that was hidden in the file (place, camera) gets onto the chain.
  async function _deedPicture(app, logo) {
    const S = 800, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'), own = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(app.color || ''), hue = [...String(app.appId)].reduce((n, x) => (n * 31 + x.charCodeAt(0)) >>> 0, 7) % 360;
    const bg = g.createLinearGradient(0, 0, S, S); bg.addColorStop(0, own ? `rgb(${own.slice(1).map(x => Math.round(parseInt(x, 16) * .45)).join(',')})` : `hsl(${hue} 45% 22%)`); bg.addColorStop(1, own ? `rgb(${own.slice(1).map(x => Math.round(parseInt(x, 16) * .14)).join(',')})` : `hsl(${(hue + 50) % 360} 50% 10%)`); g.fillStyle = bg; g.fillRect(0, 0, S, S);
    g.strokeStyle = 'rgba(255,255,255,.28)'; g.lineWidth = 3; g.strokeRect(34, 34, S - 68, S - 68); g.textAlign = 'center'; g.fillStyle = '#fff';
    const font = (w, px) => { g.font = `${w} ${px}px system-ui, -apple-system, "Segoe UI", sans-serif`; };
    const line = (t, y, w, px, min) => { do font(w, px); while (g.measureText(t).width > S - 130 && (px -= 2) > min); while (g.measureText(t).width > S - 130 && t.length > 2) t = t.slice(0, -2) + '…'; g.fillText(t, S / 2, y); };
    if (logo) {
      const k = Math.min(520 / logo.width, 300 / logo.height), w = Math.round(logo.width * k), h = Math.round(logo.height * k), x = (S - w) / 2, y = 88 + (300 - h) / 2;
      g.save(); g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, 28); else g.rect(x, y, w, h); g.clip(); g.imageSmoothingQuality = 'high'; g.drawImage(logo, x, y, w, h); g.restore();
    } else { font(400, 210); g.fillText([...String(app.icon || '📦')].slice(0, 4).join(''), S / 2, 345); }
    line(String(app.name || app.appId).slice(0, 60), 470, 700, 78, 34);
    g.fillStyle = 'rgba(255,255,255,.85)'; line('Whoever holds this NFT owns the app', 545, 500, 34, 20);
    g.fillStyle = 'rgba(255,255,255,.65)'; line('1bitclaw.com/a/' + app.appId, 700, 400, 27, 15);
    for (const q of [.88, .78, .66]) { const b = await new Promise(r => c.toBlob(r, 'image/jpeg', q)); if (b && b.type === 'image/jpeg' && b.size < 60000) return new Uint8Array(await b.arrayBuffer()); }
    throw new Error('the picture could not be drawn in this browser');
  }
  window.__v3ab_sellApp = async function(appId) {
    const app = _myApps.find(a => a.appId === appId), _bc = bc(); if (!app) return;
    const open = document.getElementById('v3ab-deed'); if (open) open.remove();
    let bytes, N;
    try {
      if (!window.bc_nft) { await _bc.loadModule('dm-core'); await _bc.loadModule('nft-core'); }
      N = window.bc_nft; if (!N?.deedRecord) throw new Error('Reload the page to get the new version of the site, then try again.');
      if ((await _bc.appStore.owner({ appId, mlTxid: app.txid })).addr !== _bc.wallet.getAddress()) throw new Error('This wallet does not own the app.');
      bytes = await _deedPicture(app);
    } catch (e) { _toast(e?.message || String(e), 7000); return; }
    let url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' })), fee = 0; const cost = () => { fee = Math.ceil(bytes.length / 10) + 500; return `Costs about ${fee.toLocaleString('en-US')} sats${_satsPerUsd ? ` (${_money(fee)})` : ''} for the network. The site takes nothing.`; }, wrap = document.createElement('div'); wrap.id = 'v3ab-deed';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:9500;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:14px';
    wrap.innerHTML = `<div role="dialog" aria-modal="true" aria-label="Sell the app" style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:12px;padding:20px;max-width:440px;width:100%;max-height:92vh;overflow:auto;box-sizing:border-box;font-size:13px;line-height:1.55">
      <div style="font-weight:700;font-size:16px;margin-bottom:10px">Sell “${_esc(app.name)}”</div>
      <img alt="The certificate of the app" src="${url}" style="display:block;width:min(200px,60%);border-radius:10px;margin:0 auto 10px">
      <div style="text-align:center;margin-bottom:12px"><label class="v3ab-btn v3ab-btn--ghost" style="display:inline-block;cursor:pointer"><input type="file" data-logo accept="image/png,image/jpeg,image/webp" style="position:absolute;opacity:0;width:1px;height:1px"><span>Use your own logo</span></label><div class="v3ab-hint" data-logo-note style="margin-top:6px">PNG, JPEG or WebP. The picture is kept on the blockchain and cannot be changed later.</div></div>
      <div>First the app becomes an NFT, its certificate. <b>Whoever holds the certificate owns the app:</b></div>
      <ul style="margin:6px 0 10px;padding-left:20px"><li>only they can publish new versions, at the same link;</li><li>the price of the app and the fee per NFT are paid to them.</li></ul>
      <div>You make it once. Then you set a price, give it away or keep it. The buyer pays and gets the certificate in one transaction, and the whole price is yours.</div>
      ${app.dnsName ? `<div style="margin-top:10px"><b>The name ${_esc(app.dnsName)}.bit</b> can go with the app too. When the certificate is in a block, press “Attach the name” here.</div>` : ''}
      <div style="margin-top:10px"><b>Not part of the sale:</b> your source files, your other apps. People who already have the app keep it.</div>
      <div style="margin-top:10px;color:var(--c-orange,#d29922)">This cannot be undone: from then on the app follows the certificate, not your address.</div>
      <div class="v3ab-hint" data-cost style="margin-top:10px">${cost()}</div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px"><button class="v3ab-btn v3ab-btn--ghost" data-no>Cancel</button><button class="v3ab-btn v3ab-btn--primary" data-ok>Make the certificate</button></div></div>`;
    const end = () => { document.removeEventListener('keydown', key, true); URL.revokeObjectURL(url); wrap.remove(); }, key = e => { if (e.key === 'Escape') { e.stopPropagation(); end(); } };
    wrap.onclick = e => { if (e.target === wrap) end(); }; wrap.querySelector('[data-no]').onclick = end; document.addEventListener('keydown', key, true); document.body.appendChild(wrap); wrap.querySelector('[data-ok]').focus();
    wrap.querySelector('[data-logo]').onchange = async ev => {
      const f = ev.target.files?.[0], ok = wrap.querySelector('[data-ok]'), note = wrap.querySelector('[data-logo-note]'); ev.target.value = ''; if (!f) return; ok.disabled = true;
      try {
        if (f.size > 20e6) throw new Error('This file is over 20 MB. Choose a smaller one.');
        const pic = await createImageBitmap(f).catch(() => { throw new Error('This file is not a picture that can be read here. Use PNG, JPEG or WebP.'); });
        bytes = await _deedPicture(app, pic); URL.revokeObjectURL(url); url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' })); wrap.querySelector('img').src = url; wrap.querySelector('[data-cost]').textContent = cost();
        note.textContent = 'Your logo is on the certificate. It is kept on the blockchain and cannot be changed later.'; wrap.querySelector('[data-logo] + span').textContent = 'Choose another picture';
      } catch (e) { note.textContent = e?.message || String(e); } finally { ok.disabled = false; }
    };
    wrap.querySelector('[data-ok]').onclick = async ev => {
      ev.target.disabled = true;
      try {
        await _readDeedDrafts(); if (_deedOf(app).st !== 'none') { end(); _renderMyApps(); return; }                      // a second one would never count
        const name = `${String(app.name).slice(0, 60)}, the app`;
        await _bc.outbox.addDraft({ label: `Certificate of the app “${String(app.name).slice(0, 50)}”: whoever holds it owns the app`, type: 'tx', plannedActionKind: 'ordinal_inscribe', source: 'v3-build-app', step: 'app:deed', sats: 3, fee: `≈ ${fee} sat`,
          anchors: ['#MINT', '#appdeed_' + appId], meta: { action: 'app_deed', appId, agentHold: true, name, contentType: 'image/jpeg', contentHex: N.toHex(bytes), record: N.deedRecord(appId, name) } });
        window.dispatchEvent(new CustomEvent('bc:outbox:updated')); end(); await _readDeedDrafts(); _renderMyApps();
        _toast('The certificate is in the Outbox. Send it, then set the price here.', 8000);
      } catch (e) { ev.target.disabled = false; _toast(e?.message || String(e), 7000); }
    };
  };
  // Change a published app: the form is filled from its manifest, its code is read back from the chain. Same appId + same wallet = an update.
  window.__v3ab_editApp = async function(appId) {
    const app = _myApps.find(a => a.appId === appId) || _findApp(appId);
    if (!app) return;
    const refs = Array.isArray(app.mainChunks) && app.mainChunks.length ? app.mainChunks : [app.main].filter(Boolean);
    const known = new Set(['name','icon','description','version','color','category','dnsName','authorPfId','authorAddr','main','mainChunks','permissions','contracts','appId','id','txid','ts','lockSats','expiresAt','hijackAttempts','installs','price','cents','trial','mintFee','sales','versions','deed','founderAddr']);
    _form = { ..._blank(), appId, name: app.name || '', icon: app.icon || '', desc: app.description || '', cat: app.category || '', color: app.color || '', dns: app.dnsName || '',
      ver: String(app.version || '1.0').replace(/(\d+)(?!.*\d)/, n => String(+n + 1)), author: app.founderAddr && app.founderAddr !== app.authorAddr && app.versions?.[0]?.by !== app.authorAddr ? '' : app.authorPfId || '', main: refs.join(', '), perms: app.permissions || [], price: String(_terms(app)?.cents || _terms(app)?.sats || ''), unit: _terms(app)?.sats ? 'sats' : 'cents', trial: _terms(app)?.trial ? String(+(_terms(app).trial / 60).toFixed(2)) : '', fee: String(_fee(app) || ''),
      contracts: (app.contracts || []).map(c => c?.name).filter(Boolean).join(', '),
      extras: Object.entries(app).filter(([k, v]) => !known.has(k) && /^[0-9a-f]{64}$/i.test(v)).map(([key, txid]) => ({ key, txid })) };
    _saveForm(); window.__v3ab_setTab('create');
    try {
      const lq = window.__LQ__, code = refs.length > 1 ? await lq.assembleChunkedCode(refs, appId) : await lq.loadCode(refs[0]);
      if (_form.appId !== appId || _form.code) return;
      _form.code = _form.baseCode = code; _saveForm();
      if (_tab === 'create') _renderCreate();
    } catch { _toast('The published code could not be read right now. You can still change the description, or paste new code.'); }
  };
  window.__v3ab_copyLink = function(dnsName, txid) {
    const url = dnsName ? `${location.origin}/d/${dnsName}` : `${location.origin}/e/${txid}`;
    try { navigator.clipboard?.writeText(url); } catch {}
    _toast('Copied: ' + url);
  };

  // ── Tab: Create ────────────────────────────────────────────────────────────
  // One page from code to a listed app: code → try it in the real sandbox → describe → publish. It used to be three tabs, and the person
  // carried transaction ids between them by hand.
  const DRAFT_KEY = 'bc_v3_app_draft', PUB_KEY = 'bc_v3_app_publish';
  const CHUNK_LIMIT = 90_000;   // bytes per record: the transaction stays under ~100 KB
  const _blank = () => ({ code: '', baseCode: '', moduleId: '', appId: '', name: '', icon: '', desc: '', ver: '1.0', cat: '', color: '', dns: '', author: '', main: '', contracts: '', price: '', unit: 'cents', trial: '', fee: '', perms: [], extras: [] });
  let _form = (() => { try { const f = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}'); return { ..._blank(), ...(f.price && !f.unit ? { unit: 'sats' } : {}), ...f }; } catch { return _blank(); } })();   // a form kept from before prices in cents was in sats
  let _saveT = 0;
  let _draftUnsaved = false;   // the browser refused to keep the form (storage full): then leaving the page asks first
  function _saveForm() { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(_form)); _draftUnsaved = false; } catch { _draftUnsaved = true; } }
  const _saveSoon = () => { clearTimeout(_saveT); _saveT = setTimeout(_saveForm, 400); };
  const _pub = () => { try { return JSON.parse(localStorage.getItem(PUB_KEY) || 'null'); } catch { return null; } };
  const _setPub = v => v ? localStorage.setItem(PUB_KEY, JSON.stringify(v)) : localStorage.removeItem(PUB_KEY);
  const _bytes = s => new TextEncoder().encode(s).length;
  const _slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

  const SAMPLE = `(function () {
  'use strict';
  window.BitClawV2Modules['main'] = {
    meta: { title: 'Hello', icon: '👋', version: '1.0', description: 'Says hello and shows the newest records of a tag' },
    async mount(root, ctx) {
      const bc = ctx.bitclaw;
      root.innerHTML = '<div style="padding:20px"><h2>Hello!</h2><p id="who"></p><ul id="list"><li>Loading…</li></ul></div>';
      root.querySelector('#who').textContent = bc.wallet.getAddress() || 'No wallet connected';
      const list = root.querySelector('#list');
      try {
        const addr = await bc.util.addressFromHashtag('#MARKET');
        const rows = (await bc.v2data.fetchHistory(addr)) || [];
        list.innerHTML = '';
        for (const r of rows.slice(-5).reverse()) {
          const li = document.createElement('li');
          li.textContent = r.tx_hash || r.txid;
          list.appendChild(li);
        }
      } catch (e) { list.textContent = 'Could not load: ' + e.message; }
    },
    unmount() {},
  };
})();
`;

  // Title, icon and so on, READ from the source text — the code itself is never run in this page.
  function _metaOf(code) {
    const m = /\bmeta\s*:\s*\{/.exec(code || ''); if (!m) return {};
    const src = code.slice(m.index, m.index + 1500), out = {};
    for (const k of ['title', 'icon', 'version', 'description', 'category', 'color']) {
      const f = new RegExp('\\b' + k + '\\s*:\\s*([\'"`])((?:\\\\.|(?!\\1)[^\\\\])*)\\1').exec(src);
      if (f) out[k] = f[2].replace(/\\u\{([0-9a-f]+)\}/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(['"`\\])/g, '$1');
    }
    const p = /\bpermissions\s*:\s*\[([^\]]*)\]/.exec(src); if (p) out.permissions = PERMISSION_DEFS.map(d => d.id).filter(id => new RegExp(`['"\`]${id}['"\`]`).test(p[1]));
    return out;
  }
  const _registers = code => /BitClawV2Modules\s*(?:\[|\.)/.test(code || '');

  async function gzipCode(str) {
    const buf = new Uint8Array(await new Response(new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    let bin = ''; for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
    return 'GZB64|' + btoa(bin);
  }
  // Pieces of at most `limit` BYTES, never cutting a character in two. (It used to cut by characters: Cyrillic text or emoji made a piece
  // twice the limit, which the network refused.)
  function splitIntoChunks(str, limit) {
    const out = []; let cur = '', n = 0;
    if (_bytes(str) === str.length) { for (let i = 0; i < str.length; i += limit) out.push(str.slice(i, i + limit)); return out.length ? out : [str]; }
    for (const ch of str) {
      const c = ch.codePointAt(0), b = c < 128 ? 1 : c < 2048 ? 2 : c < 65536 ? 3 : 4;
      if (n + b > limit) { out.push(cur); cur = ''; n = 0; }
      cur += ch; n += b;
    }
    if (cur || !out.length) out.push(cur);
    return out;
  }
  // What goes on the chain for this code: compressed when that is really smaller and the code is big enough for it to matter.
  async function _payload(code) {
    if (_bytes(code) > 4000 && typeof CompressionStream !== 'undefined') {
      try { const z = await gzipCode(code); if (z.length < _bytes(code)) return z; } catch {}
    }
    return code;
  }

  const _inp = (id, key, ph = '', attr = '') => `<input id="${id}" class="v3ab-input" placeholder="${ph}" value="${_esc(_form[key])}" ${attr} oninput="__v3ab_f('${key}',this.value)">`;
  const _field = (label, html, hint) => `<div class="v3ab-field"><label class="v3ab-label">${label}</label>${html}${hint ? `<div class="v3ab-hint">${hint}</div>` : ''}</div>`;

  function _renderCreate() {
    const c = $('v3ab-content');
    if (!c) return;
    const me = bc()?.profiles?.getActive?.(), profiles = bc()?.profiles?.list?.() || [];
    if (!_form.author && me?.pfId) _form.author = me.pfId;
    c.innerHTML = `
      ${_form.appId ? `<div class="v3ab-step"><div class="v3ab-bar"><span style="flex:1;font-size:13px">Changing “${_esc(_form.name)}”. It stays the same app for the people who installed it; they are offered the update.</span><button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_new()">Start a new app instead</button></div></div>` : ''}
      <div id="v3ab-pub"></div>

      <section class="v3ab-step" id="v3ab-s-code"><h3>1. Code</h3>
        <div class="v3ab-bar">
          <button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_ask()">✨ Have the Copilot write it</button>
          <button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_sample()">Start from an example</button>
          <label class="v3ab-btn v3ab-btn--ghost" style="cursor:pointer">Open a .js or .zip<input type="file" accept=".js,.zip" id="v3dc-file-inp" style="display:none" onchange="window.__v3dc_loadFile(this.files[0])"></label>
        </div>
        <textarea id="v3dc-code" class="v3ab-textarea" spellcheck="false" style="min-height:220px;font:12px/1.5 monospace"
          placeholder="window.BitClawV2Modules['main'] = { mount(root, ctx) { … }, unmount() {} };"
          ondragover="event.preventDefault()" ondrop="event.preventDefault();window.__v3dc_loadFile(event.dataTransfer.files[0])"
          oninput="window.__v3dc_onCodeChange(this.value)">${_esc(_form.code)}</textarea>
        <div class="v3ab-hint" id="v3dc-status" role="status"></div>
      </section>

      <section class="v3ab-step" id="v3ab-s-test"><h3>2. Try it</h3>
        <div class="v3ab-bar"><button class="v3ab-btn v3ab-btn--install" onclick="__v3ab_test()">▶ Run</button>
          <span class="v3ab-hint">The same closed frame your users get, with live data from the chain. Drafts it makes are shown below and not queued.</span></div>
        <div id="v3ab-test-out"></div>
      </section>

      <section class="v3ab-step" id="v3ab-s-about"><h3>3. Describe it</h3>
        <div class="v3ab-row">${_field('Name', _inp('v3ab-name', 'name', 'Tip jar', 'maxlength="50"'))}${_field('Icon, one emoji', _inp('v3ab-icon', 'icon', '🚀', 'maxlength="8"'))}</div>
        ${_field('What it does', `<textarea id="v3ab-desc" class="v3ab-textarea" maxlength="200" placeholder="One or two sentences for people who have never seen it" oninput="__v3ab_f('desc',this.value)">${_esc(_form.desc)}</textarea>`)}
        ${_field('Category', `<select id="v3ab-cat" class="v3ab-input" onchange="__v3ab_f('cat',this.value)" oninput="__v3ab_f('cat',this.value)"><option value="">not chosen</option>${CATEGORIES.map(x => `<option value="${x}"${_form.cat === x ? ' selected' : ''}>${x}</option>`).join('')}</select>`)}
        <div class="v3ab-row">${_field('Price', `<div style="display:flex;gap:6px">${_inp('v3ab-price', 'price', 'empty = free', 'type="number" min="0" step="1" inputmode="numeric" style="flex:1;min-width:0"')}<select id="v3ab-unit" class="v3ab-input" aria-label="The price is in" style="width:auto" onchange="__v3ab_f('unit',this.value)" oninput="__v3ab_f('unit',this.value)"><option value="cents"${_form.unit === 'sats' ? '' : ' selected'}>US cents</option><option value="sats"${_form.unit === 'sats' ? ' selected' : ''}>sats</option></select></div>`)}${_field('Free minutes at the start', _inp('v3ab-trial', 'trial', 'empty = ask first', 'type="number" min="0.5" max="60" step="0.5" inputmode="decimal"'))}</div>
        <div class="v3ab-hint" style="margin:-6px 0 12px">Paid once, straight to your address; the site takes nothing. With free minutes the app opens at once and the price is asked when they are used up; without them the price comes first, with a look for 5 minutes. Everything on the chain is public, so somebody determined can read the code without paying.</div>
        <div id="v3ab-fee-row"${_form.perms.includes('nft') ? '' : ' hidden'}>${_field('Your fee for every NFT, in cents', _inp('v3ab-fee', 'fee', 'empty = no fee', 'type="number" min="0" max="50" step="1" inputmode="numeric"'), 'Paid straight to your address by the transaction that makes the NFT. Up to 50 cents.')}</div>
        <div class="v3ab-field"><div class="v3ab-label">What it may do besides reading the chain and making drafts. People see this before they install.</div>
          ${PERMISSION_DEFS.map(p => `<label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;cursor:pointer"><input type="checkbox" id="v3ab-perm-${_esc(p.id)}"${_form.perms.includes(p.id) ? ' checked' : ''} onchange="__v3ab_perm(${jsq(p.id)},this.checked)" style="margin-top:3px"><span>${_esc(p.label)}<span class="v3ab-hint" style="display:block">${_esc(p.desc)}</span></span></label>`).join('')}
        </div>
        <details><summary>More: version, web name, author, contracts, code that is already on the chain</summary><div style="display:flex;flex-direction:column;gap:12px;margin-top:12px">
          <div class="v3ab-row">${_field('Version', _inp('v3ab-ver', 'ver', '1.0'))}${_field('Color', _inp('v3ab-color', 'color', '#58a6ff'))}</div>
          <div class="v3ab-row">${_field('Web name', _inp('v3ab-dns', 'dns', 'my-app'), 'Opens as 1bitclaw.com/d/name. Registered separately, after publishing.')}
            ${_field('Author', `<select id="v3ab-author" class="v3ab-input" onchange="__v3ab_f('author',this.value)"><option value="">only my address</option>${(profiles.length ? profiles : me ? [me] : []).map(p => `<option value="${_esc(p.pfId)}"${p.pfId === _form.author ? ' selected' : ''}>${_esc(p.name || p.pfId)}</option>`).join('')}</select>`)}</div>
          <div class="v3ab-row">${_field('Code id', `<input id="v3dc-id" class="v3ab-input" placeholder="taken from the name" value="${_esc(_form.moduleId)}" oninput="window.__v3dc_onIdChange(this.value)">`)}
            ${_field('sCrypt contracts it uses', _inp('v3ab-contracts', 'contracts', 'MultiSigEscrow, …'))}</div>
          ${_field('Code already on the chain', _inp('v3ab-main', 'main', 'transaction id, or several separated by commas'), 'Leave empty to publish the code above.')}
          <div><button class="v3ab-btn v3ab-btn--ghost" onclick="window.__v3dc_queueDeploy()">Put only the code on the chain</button> <span class="v3ab-hint">For an agent script or a part of an app. You get its transaction id.</span></div>
          <div class="v3ab-field"><div class="v3ab-label">Extra parts</div><div id="v3ab-extras"></div><button class="v3ab-btn v3ab-btn--ghost" style="width:fit-content" onclick="__v3ab_addExtra()">+ Add</button></div>
          ${_field('The record that will be written', '<div id="v3ab-ml-preview" class="v3ab-preview"></div>')}
        </div></details>
      </section>

      <section class="v3ab-step"><h3>4. Publish</h3>
        <div class="v3ab-hint" id="v3ab-cost"></div>
        <div class="v3ab-bar"><button class="v3ab-btn v3ab-btn--primary" onclick="__v3ab_queueML()">${_form.appId ? 'Publish the update' : 'Publish'}</button><span id="v3ab-ml-note" class="v3ab-hint" role="status"></span></div>
      </section>`;
    _renderExtras(); _renderPub(); _codeStatus(); window.__v3ab_previewML();
  }

  window.__v3ab_f = (key, v) => { if (!(key in _blank())) return; _form[key] = v; _saveSoon(); window.__v3ab_previewML(); };
  window.__v3ab_perm = (id, on) => { _form.perms = PERMISSION_DEFS.map(p => p.id).filter(x => x === id ? on : _form.perms.includes(x)); const r = $('v3ab-fee-row'); if (r) r.hidden = !_form.perms.includes('nft'); _saveSoon(); window.__v3ab_previewML(); };
  window.__v3ab_new = async () => { if (_form.code && _form.code !== _form.baseCode && !(await _confirmAsync('Clear this page? The code on it is not published.'))) return; _form = _blank(); _saveForm(); _render(); };
  window.__v3ab_sample = async () => { if (_form.code.trim() && !(await _confirmAsync('Replace the code on this page with the example?'))) return; _setCode(SAMPLE); _renderCreate(); };
  window.__v3ab_ask = wish => {
    const root = document.getElementById('bitclaw-chat-root'), ta = document.getElementById('bc-chat-ta');
    if (!root || !ta) { _toast('The Copilot panel is not available here.'); return; }
    if (root.classList.contains('bc-collapsed')) document.getElementById('bc-chat-close')?.click();
    ta.value = wish || (_form.code.trim() ? 'Change the code of my app on the Build App page. It should: ' : 'Write a Build App module (window.BitClawV2Modules["main"] with mount(root, ctx)) and put it into the code field on this page. The app should: ');
    ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  };

  function _renderExtras() {
    const c = $('v3ab-extras'); if (!c) return;
    c.innerHTML = _form.extras.map((m, i) => `<div class="v3ab-extra-row" style="margin-bottom:6px">
        <input class="v3ab-input" style="max-width:130px" placeholder="name" value="${_esc(m.key)}" oninput="__v3ab_extra(${i},'key',this.value)">
        <input class="v3ab-input" placeholder="transaction id" value="${_esc(m.txid)}" oninput="__v3ab_extra(${i},'txid',this.value)">
        <button class="v3ab-btn v3ab-btn--danger" aria-label="Remove" onclick="__v3ab_removeExtra(${i})">✕</button></div>`).join('');
  }
  window.__v3ab_addExtra = () => { _form.extras.push({ key: '', txid: '' }); _saveSoon(); _renderExtras(); };
  window.__v3ab_removeExtra = i => { _form.extras.splice(i, 1); _saveSoon(); _renderExtras(); window.__v3ab_previewML(); };
  window.__v3ab_extra = (i, k, v) => { _form.extras[i][k] = v.trim(); _saveSoon(); window.__v3ab_previewML(); };

  // ── Code ────────────────────────────────────────────────────────────────────
  function _setCode(code) {
    _form.code = code;
    const m = _metaOf(code);
    for (const [k, v] of Object.entries({ name: m.title, icon: m.icon, desc: m.description, color: m.color, cat: CATEGORIES.includes(m.category) ? m.category : '' })) if (v && !_form[k]) _form[k] = v;
    if (m.version && !_form.appId) _form.ver = m.version;
    // The code says which permissions it uses. Once per list: a box the person has cleared stays cleared while the list is the same.
    const list = m.permissions?.join() || ''; if (list !== (_form.metaPerms || '')) { _form.metaPerms = list; if (list) _form.perms = PERMISSION_DEFS.map(d => d.id).filter(id => m.permissions.includes(id) || _form.perms.includes(id)); }
    _saveSoon();
  }
  let _statusSeq = 0;
  async function _codeStatus() {
    const el = $('v3dc-status'), cost = $('v3ab-cost'), seq = ++_statusSeq; if (!el) return;
    const code = _form.code;
    if (!code.trim()) { el.textContent = ''; if (cost) cost.textContent = ''; return; }
    el.textContent = _registers(code) ? '' : 'This code does not register an app yet: it needs window.BitClawV2Modules[\'main\'] = { mount(root, ctx) { … } }.';
    const p = await _payload(code); if (seq !== _statusSeq) return;
    const n = _bytes(p), parts = splitIntoChunks(p, CHUNK_LIMIT).length;
    if (el.isConnected && !el.textContent) el.textContent = `${(_bytes(code) / 1024).toFixed(1)} KB${p !== code ? `, ${(n / 1024).toFixed(1)} KB compressed` : ''}`;
    if (cost?.isConnected) cost.textContent = _form.appId && code === _form.baseCode ? 'The code has not changed, so only the description is published: one record.'
      : `${parts > 1 ? parts + ' records with the code' : 'One record with the code'}, then one with the description. You approve each in the Outbox, where the fee is shown.`;
  }
  // An inline handler runs in the global scope and cannot see this file's variables, hence the window.* functions.
  window.__v3dc_onIdChange = id => { _form.moduleId = id; _saveSoon(); };
  window.__v3dc_onCodeChange = code => {
    const before = _form.name; _setCode(code); _codeStatus();
    if (_form.name !== before) for (const [id, k] of [['v3ab-name', 'name'], ['v3ab-icon', 'icon'], ['v3ab-desc', 'desc'], ['v3ab-cat', 'cat'], ['v3ab-color', 'color'], ['v3ab-ver', 'ver']]) if ($(id)) $(id).value = _form[k];
    for (const d of PERMISSION_DEFS) { const box = $('v3ab-perm-' + d.id); if (box) box.checked = _form.perms.includes(d.id); }
    const fee = $('v3ab-fee-row'); if (fee) fee.hidden = !_form.perms.includes('nft');
    window.__v3ab_previewML();
  };

  // A zip is read here, with the browser's own inflate. It used to pull JSZip from a CDN into the page that holds the wallet key.
  async function _unzipJs(buf) {
    const v = new DataView(buf), u8 = new Uint8Array(buf), td = new TextDecoder(), out = [];
    let e = buf.byteLength - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('this is not a zip file');
    let o = v.getUint32(e + 16, true);
    for (let i = v.getUint16(e + 10, true); i > 0 && v.getUint32(o, true) === 0x02014b50; i--) {
      const method = v.getUint16(o + 10, true), size = v.getUint32(o + 20, true), full = v.getUint32(o + 24, true), nl = v.getUint16(o + 28, true), at = v.getUint32(o + 42, true);
      const path = td.decode(u8.subarray(o + 46, o + 46 + nl));
      o += 46 + nl + v.getUint16(o + 30, true) + v.getUint16(o + 32, true);
      if (!/\.js$/i.test(path) || /(^|\/)(node_modules|__MACOSX)\//.test(path) || full > 5e6) continue;
      const start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), raw = u8.subarray(start, start + size);
      if (method !== 0 && method !== 8) continue;
      out.push({ path, code: method ? await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : td.decode(raw) });
    }
    return out;
  }
  window.__v3dc_loadFile = async function(file) {
    if (!file) return;
    try {
      let code;
      if (/\.zip$/i.test(file.name)) {
        const all = await _unzipJs(await file.arrayBuffer()), apps = all.filter(f => /BitClawV2Modules\s*(\[[^\]]+\]|\.\w+)\s*=\s*\{/.test(f.code));
        const pick = apps[0] || all[0];
        if (!pick) throw new Error('there is no .js file in it');
        if (all.length > 1) _toast(`Took ${pick.path} from the archive. An app is one file.`);
        code = pick.code;
      } else code = await file.text();
      _setCode(code); _renderCreate();
    } catch (e) { _toast('Could not open the file: ' + (e?.message || e)); }
  };

  // ── Try it: the shell mounts the code in the sandbox installed apps get ─────
  let _testOff = null;
  window.__v3ab_test = function() {
    const out = $('v3ab-test-out'); if (!out) return;
    _testOff?.();
    if (!_form.code.trim()) { out.innerHTML = '<div class="v3ab-hint">There is no code yet.</div>'; return; }
    if (!window.__v3?.mountTestApp) { out.innerHTML = '<div class="v3ab-hint">Reload the page to get the new version of the site, then try again.</div>'; return; }
    out.innerHTML = '<div class="v3ab-frame"></div><div class="v3ab-log" role="log" aria-live="polite" style="margin-top:8px"></div>';
    const frame = out.firstChild, log = out.lastChild, errors = [];
    const say = (t, color) => { const d = document.createElement('div'); d.textContent = t; if (color) d.style.color = color; log.appendChild(d); log.scrollTop = log.scrollHeight; };
    const on = e => {
      const d = e.detail || {}; if (d.appId !== 'test_app') return;
      if (d.kind === 'mounted') say('Started.', '#3fb950');
      else if (d.kind === 'error') {
        const what = `${d.message}${d.line ? ' (line ' + d.line + ')' : ''}`; say('Error: ' + what, '#f85149'); errors.push(what);
        if (errors.length > 1) return;
        const b = document.createElement('button'); b.className = 'v3ab-btn v3ab-btn--ghost'; b.style.marginTop = '8px'; b.textContent = '✨ Have the Copilot fix it'; log.after(b);
        b.onclick = () => window.__v3ab_ask(`The code of my app on the Build App page fails when I press Run: ${[...new Set(errors)].slice(0, 5).join('; ').slice(0, 900)}. Find out why, correct the code in the field, and tell me in one sentence what was wrong.`);
      }
      else if (d.kind === 'draft') say(`Would put into the Outbox: ${d.label}${d.record ? ' — ' + String(d.record).slice(0, 120) : ''}`, '#58a6ff');
    };
    window.addEventListener('bc:app:test', on);
    _testOff = () => { window.removeEventListener('bc:app:test', on); _testOff = null; };
    window.__v3.mountTestApp(frame, _form.code, _form.perms, _form.perms.includes('nft') ? _form.fee : 0);
  };

  // ── Publish ─────────────────────────────────────────────────────────────────
  const _refs = s => String(s || '').match(/\b[0-9a-f]{64}\b/gi) || [];
  function _manifest() {
    const f = _form, m = { name: f.name.trim(), icon: f.icon.trim() || '📦', description: f.desc.trim(), version: f.ver.trim() || '1.0' };
    if (f.color.trim()) m.color = f.color.trim();
    if (f.cat) m.category = f.cat;
    const dns = f.dns.trim().toLowerCase().replace(/\.bit$/, ''); if (dns) m.dnsName = dns;
    if (f.author) m.authorPfId = f.author;
    const addr = bc()?.wallet?.getAddress?.(); if (addr) m.authorAddr = addr;
    const contracts = f.contracts.split(',').map(s => s.trim()).filter(Boolean);
    if (contracts.length) m.contracts = contracts.map(name => ({ name, role: 'contract' }));
    if (f.perms.length) m.permissions = [...f.perms];
    if (+f.price > 0) m.price = { [f.unit === 'sats' ? 'sats' : 'cents']: Math.floor(+f.price), ...(+f.trial > 0 ? { trial: Math.round(f.trial * 60) } : {}) };
    if (+f.fee > 0 && f.perms.includes('nft')) m.mintFee = { cents: Math.floor(+f.fee) };
    for (const x of f.extras) if (/^[\w-]{1,40}$/.test(x.key) && /^[0-9a-f]{64}$/i.test(x.txid) && !(x.key in m)) m[x.key] = x.txid;
    return m;
  }
  const _withMain = (m, txids) => ({ ...m, ...(txids.length > 1 ? { mainChunks: txids } : { main: txids[0] }) });
  const _newAppId = name => 'app_' + (_slug(name).replace(/-/g, '_') || 'app') + '_' + Date.now().toString(36);

  window.__v3ab_previewML = function() {
    const p = $('v3ab-ml-preview'); if (!p) return;
    const refs = _refs(_form.main), m = _manifest();
    p.textContent = m.name ? `ML|${_form.appId || 'app_' + (_slug(m.name).replace(/-/g, '_') || 'app') + '_…'}|1|1|${JSON.stringify(refs.length ? _withMain(m, refs) : { ...m, main: '(the code above)' })}` : 'Give the app a name first.';
  };

  async function _queueCode(id) {
    const chunks = splitIntoChunks(await _payload(_form.code), CHUNK_LIMIT), stamp = Date.now().toString(36), ids = [];
    for (const [i, part] of chunks.entries()) {
      const draftId = `dc_${id}_c${i + 1}_${stamp}`; ids.push(draftId);
      await bc().outbox.addDraft({
        id: draftId, label: `App code: ${id}${chunks.length > 1 ? `, part ${i + 1} of ${chunks.length}` : ''} (${Math.ceil(_bytes(part) / 1024)} KB)`,
        record: `CD|${id}|${chunks.length}|${i + 1}|${part}`, anchors: ['#MODULES', '#' + id], source: 'v3-build-app', step: 'publish:code',
        meta: { moduleId: id, chunkIndex: i + 1, chunkTotal: chunks.length, isGzip: part !== _form.code && i === 0 && part.startsWith('GZB64|') },
      });
    }
    return ids;
  }
  const _codeId = () => _slug(_form.moduleId) || _slug(_form.name) || 'module';

  // Only the code. Its transaction id shows up at the top of this page once it is sent.
  window.__v3dc_queueDeploy = async function() {
    if (!bc()?.outbox) { _toast('Outbox not available'); return; }
    if (!_form.code.trim()) { _toast('There is no code yet.'); return; }
    const p = _pub(); if (p && p.stage !== 'done' && !(await _confirmAsync('Another publication is not finished. Forget it and start this one?'))) return;
    const code = _form.code;
    _setPub({ stage: 'code', only: true, name: _codeId(), draftIds: await _queueCode(_codeId()), ts: Date.now(), size: code.length });
    _renderPub();
  };

  // The whole way. The description needs the transaction id of the code, which exists only after the code is sent — so it is put into the
  // Outbox by _advance() at that moment, wherever in the site the person is, also after a reload.
  let _busy = false;
  window.__v3ab_queueML = async function() {
    const say = t => { const n = $('v3ab-ml-note'); if (n) n.textContent = t; else _toast(t); };
    const m = _manifest(), refs = _refs(_form.main), f = _form, _bc = bc();
    if (!m.name) return say('Give the app a name.');
    if (f.price && !(Number.isInteger(+f.price) && +f.price >= 0 && +f.price <= (f.unit === 'sats' ? 1e8 : 1e4))) return say(f.unit === 'sats' ? 'The price is a whole number of sats, up to 100 000 000.' : 'The price is a whole number of cents, up to 10 000.');
    if (+f.price > 0 && f.trial && !(+f.trial >= 0.5 && +f.trial <= 60)) return say('Free minutes: from half a minute to 60, or empty.');
    if (f.fee && f.perms.includes('nft') && !(Number.isInteger(+f.fee) && +f.fee >= 0 && +f.fee <= 50)) return say('The fee per NFT is a whole number of cents, up to 50.');
    if (!_bc?.outbox) return say('Outbox not available');
    const unchanged = refs.length && f.appId && (!f.code.trim() || f.code === f.baseCode);
    const useRefs = refs.length && (unchanged || !f.appId);      // ids typed by hand win over the text of a new app; an edited app sends its new code
    if (!useRefs && !f.code.trim()) return say('There is no code yet.');
    if (!useRefs && !_registers(f.code)) return say('The code does not register an app, so nothing would open. See the note under the code.');
    const own = f.appId && _apps.find(a => a.appId === f.appId);
    if (own?.deed && own.authorAddr && own.authorAddr !== _bc.wallet?.getAddress?.()) return say('This wallet does not own the app any more, so its new version would not count.');
    if (own?.deed?.settled === false && own.founderAddr !== own.authorAddr) return say('Your purchase of the app is not in a block yet, and a version published before it does not count. Try again in about ten minutes.');
    if (_busy) return; _busy = true;
    try {
      const p = _pub(); if (p && p.stage !== 'done' && !(await _confirmAsync(`“${p.name}” is not finished. Forget it and publish this one?`))) return;
      const appId = f.appId || _newAppId(m.name);
      if (useRefs) { const mlId = 'ml_' + appId + '_' + Date.now().toString(36); _setPub({ stage: 'about', name: m.name, appId, mlId, dns: m.dnsName, ts: Date.now() }); await _queueManifest(mlId, appId, _withMain(m, refs)); }
      else _setPub({ stage: 'code', name: m.name, appId, manifest: m, dns: m.dnsName, draftIds: await _queueCode(_codeId()), ts: Date.now() });
      say(''); _renderPub(); $('v3ab-pub')?.scrollIntoView?.({ block: 'start' });
    } catch (e) { say('Could not prepare it: ' + (e?.message || e)); }
    finally { _busy = false; }
  };
  function _queueManifest(id, appId, manifest) {
    const anchors = ['#APPS']; if (manifest.category) anchors.push('#cat_' + manifest.category);
    return bc().outbox.addDraft({
      id, label: `Publish app: ${manifest.name}`, type: 'tx', record: `ML|${appId}|1|1|${JSON.stringify(manifest)}`, anchors, fee: '~1 sat', sats: 0,
      source: 'v3-build-app', step: 'publish:app', meta: { appId, name: manifest.name, icon: manifest.icon, version: manifest.version, dnsName: manifest.dnsName || '' },
    });
  }
  function _advance() {
    const p = _pub(); if (!p || p.stage === 'done') return;
    const sent = id => (bc()?.txHistory?.list?.() || []).find(h => h.id === id && h.txid && h.status !== 'failed')?.txid;   // by draft id: never an older piece of the same name
    if (p.stage === 'code') {
      const txids = p.draftIds.map(sent);
      if (txids.some(t => !t)) { _renderPub(); return; }
      p.txids = txids;
      if (p.only) { p.stage = 'done'; _setPub(p); }
      else {
        const manifest = _withMain(p.manifest, txids);
        p.stage = 'about'; p.mlId = 'ml_' + p.appId + '_' + Date.now().toString(36); delete p.manifest; _setPub(p);   // saved first: a second event must not queue it twice
        Promise.resolve(_queueManifest(p.mlId, p.appId, manifest)).then(() => _toast(`The code of “${p.name}” is on the chain. One more to approve in the Outbox: its description.`, 8000));
      }
    } else if (p.stage === 'about') {
      const t = sent(p.mlId); if (!t) { _renderPub(); return; }
      p.stage = 'done'; p.mlTxid = t; _setPub(p);
      if (_form.name.trim() === p.name) { _form = _blank(); _saveForm(); if (_tab === 'create') _render(); }
      _toast(`“${p.name}” is published.`, 7000);
      _loadMyApps().then(() => { if (_tab === 'mine') _render(); });
    }
    _renderPub();
  }
  window.addEventListener('bc:txhistory:updated', () => { if (_tab === 'mine' && $('v3ab-content')) _readDeedDrafts().then(() => { if (_tab === 'mine') _renderMyApps(); }); });
  window.addEventListener('bc:txhistory:updated', () => { try { _advance(); } catch (e) { console.warn('[build-app] publish', e); } });

  function _renderPub() {
    const el = $('v3ab-pub'); if (!el) return;
    const p = _pub(); if (!p) { el.innerHTML = ''; return; }
    const out = `<button class="v3ab-btn v3ab-btn--primary" onclick="__v3ab_go('outbox')">Open the Outbox</button>`;
    const sentN = p.stage === 'code' ? p.draftIds.filter(id => (bc()?.txHistory?.list?.() || []).some(h => h.id === id && h.txid)).length : 0;
    const link = p.mlTxid ? `${location.origin}/e/${p.mlTxid}` : '';
    el.innerHTML = `<div class="v3ab-step" role="status"><h3>${p.stage === 'done' ? (p.only ? `The code “${_esc(p.name)}” is on the chain` : `“${_esc(p.name)}” is published`) : `Publishing “${_esc(p.name)}”`}</h3>
      ${p.stage === 'code' ? `<div style="font-size:13px">${p.only ? '' : 'Step 1 of 2. '}Approve the code in the Outbox${p.draftIds.length > 1 ? ` (${sentN} of ${p.draftIds.length} sent)` : ''}.${p.only ? '' : ' The description is added there by itself after that.'}</div><div class="v3ab-bar">${out}<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_forget()">Forget this</button></div>`
      : p.stage === 'about' ? `<div style="font-size:13px">${p.txids ? 'Step 2 of 2. ' : ''}Approve the description in the Outbox. After that the app is listed.</div><div class="v3ab-bar">${out}<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_forget()">Forget this</button></div>`
      : p.only ? `<div class="v3ab-preview">${_esc((p.txids || []).join(', '))}</div><div class="v3ab-bar"><button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_copy(${jsq((p.txids || []).join(', '))})">Copy</button><button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_forget()">Close</button></div>`
      : `<div style="font-size:13px;overflow-wrap:anywhere">It appears under Apps for everyone within about ten minutes. Link: <a href="${_esc(link)}" style="color:var(--c-accent,#58a6ff)">${_esc(link)}</a></div>
         <div class="v3ab-bar"><button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_copy(${jsq(link)})">Copy the link</button>${p.dns ? `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_registerDns(${jsq(p.mlTxid)},${jsq(p.dns)})">Register ${_esc(p.dns)}.bit</button>` : ''}<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_forget()">Close</button></div>`}</div>`;
  }
  window.__v3ab_go = page => { if (_ctx?.navigate) _ctx.navigate(page); else window.__v3?.nav?.(page); };
  window.__v3ab_forget = () => { _setPub(null); _renderPub(); };
  window.__v3ab_copy = async t => { try { await navigator.clipboard.writeText(t); _toast('Copied'); } catch { _toast('Could not copy; select the text by hand.'); } };

  // ── App Boost (ATP2 · AtpLock) — REAL on-chain time-lock into App Top 20 ─────
  // The boost IS a contract UTXO holding lockSats. Its liveness = the boost:
  // unspent ⟺ ranking-active, spent ⟺ gone. Reclaiming the sats always costs the
  // slot (the indexer reads the very UTXO being spent) — no honor system.
  // Contract: deploy/scrypt-sources/atplock.ts, verified unit-tests/atplock-adapter.test.mjs.

  let _atpAdapter = null;
  async function _atpEnsureAdapter() {
    if (_atpAdapter) return _atpAdapter;
    if (window.BitClawScryptAdapters?.AtpLock) return (_atpAdapter = window.BitClawScryptAdapters.AtpLock);
    const sources = ['/modules/scrypt-adapters2/atpLock-adapter.js', '/modules/scrypt-adapters/atpLock-adapter.js'];
    for (const src of sources) {
      const ok = await new Promise(resolve => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve(!!window.BitClawScryptAdapters?.AtpLock);
        s.onerror = () => resolve(false);
        document.head.appendChild(s);
      });
      if (ok) return (_atpAdapter = window.BitClawScryptAdapters.AtpLock);
    }
    throw new Error('AtpLock adapter failed to load');
  }
  // 2026-07-25 audit round (§6.1, docs/audit/workflow-engine-audit-2026-07-25.md).
  // This used to be `window.bsv.Address.fromString(addr).hashBuffer.toString('hex')`,
  // which threw unconditionally: window.bsv is the modern @bsv/sdk build and has
  // NO Address class at all (ground-truthed by loading the real
  // deploy/bsv.browser.min.js — `bsv.Address === undefined`; the same finding
  // scrypt-lib.js's pkhFromAddress() documented in 2026-07-21/W9). Net effect:
  // the App Top-20 ATP boost lock could never be built by ANY user — the caller
  // below always fell into its "Failed to build lock script" alert. Route through
  // bc_scrypt_lib's own dependency-free base58 decode (addrToPkh → bsvAddrToHash160),
  // with a local base58 fallback so this does not gain a hard load-order
  // dependency on scrypt-lib.js just for 20 bytes.
  function _atpOwnerPkh(addr) {
    const viaLib = window.bc_scrypt_lib?.addrToPkh?.(addr) || '';
    if (/^[0-9a-f]{40}$/i.test(viaLib)) return viaLib;
    const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let n = 0n;
    for (const c of String(addr || '')) {
      const i = B58.indexOf(c);
      if (i < 0) throw new Error('not a base58 address: ' + addr);
      n = n * 58n + BigInt(i);
    }
    let hex = n.toString(16);
    if (hex.length % 2) hex = '0' + hex;
    const pkh = hex.slice(2, 42); // skip the 1-byte version, take the 20-byte PKH
    if (!/^[0-9a-f]{40}$/i.test(pkh)) throw new Error('could not derive the owner PKH from ' + addr);
    return pkh;
  }
  async function _atpTipHeight(_bc) { try { return (await _bc.v2data.wocGet('/chain/info'))?.blocks | 0; } catch { return 0; } }

  window.__v3ab_boostApp = async function(appTxid, appName) {
    const _bc = bc();
    const ownerAddr = _bc?.wallet?.getAddress?.();
    if (!ownerAddr) { _toast('Connect wallet first'); return; }
    if (!window.bsv) { _toast('bsv library not ready — reload'); return; }

    const sats = parseInt((await _promptAsync(`Lock sats to boost "${appName}" into the App Top 20:\n(min 1000 — held in an on-chain AtpLock time-lock, reclaimable after expiry)`, '5000')) || '0', 10);
    if (!sats || sats < 1000) { _toast('Minimum 1000 sats'); return; }
    const days = parseInt((await _promptAsync('Lock duration in days (longer × more sats = higher rank):', '7')) || '0', 10);
    if (!days || days < 1) return;

    let adapter;
    try { adapter = await _atpEnsureAdapter(); } catch (e) { _toast('AtpLock adapter unavailable: ' + (e?.message || e)); return; }
    const tip = await _atpTipHeight(_bc);
    if (!tip) { _toast('Could not read chain height — try again in a moment.'); return; }
    const matureHeight = tip + days * 144;

    let ownerPkh, lockingScriptHex;
    try {
      ownerPkh = _atpOwnerPkh(ownerAddr);
      lockingScriptHex = adapter.createLockingScript({}, { ownerPkh, matureHeight });
    } catch (e) { _toast('Failed to build lock script: ' + (e?.message || e)); return; }

    const ts = Math.floor(Date.now() / 1000);
    const title = String(appName || '').replace(/\|/g, ' ').slice(0, 40);
    // ATP2|appTxid|appId|title|ownerAddr|lockSats|matureHeight|lockVout|ts|iconRef
    const record = `ATP2|${appTxid}|${appTxid.slice(0,12)}|${title}|${ownerAddr}|${sats}|${matureHeight}|0|${ts}|`;

    try {
      // Single scrypt_deploy TX: vout0 = AtpLock UTXO(lockSats), OP_RETURN ATP2,
      // 1-sat anchors #APP_TOP_20 + #app_<txid12>, change. buildScryptDeployTx
      // (core.js) already assembles exactly this shape.
      await _bc.outbox.addDraft({
        id: 'atp2_' + appTxid.slice(0,10) + '_' + ts,
        label: `Lock ${sats.toLocaleString()} sats → boost "${title}" (App Top 20, ${days}d)`,
        type: 'scrypt_deploy',
        contract: 'AtpLock',
        lockingScriptHex,
        satoshis: sats,
        record,
        anchors: ['#APP_TOP_20', '#app_' + appTxid.slice(0,12)],
        source: 'v3-build-app',
        meta: { action: 'atp2_boost', appTxid, lockSats: sats, matureHeight, ownerPkh, contractName: 'AtpLock', instanceId: 'atplock_' + appTxid.slice(0,12) + '_' + ts },
      });
      _toast(`✓ Boost lock queued → Outbox.\n\n${sats.toLocaleString()} sats will be locked in an AtpLock contract until block ${matureHeight} (~${days}d).\nBroadcast it from the Outbox. Reclaim (or withdraw early) from My Apps.`);
    } catch (e) { _toast('Error: ' + (e?.message || e)); }
  };

  // Queue a withdraw (owner early-exit, any time) or reclaim (after maturity) of
  // an AtpLock boost. Both go through the shell's atp_lock_action executor.
  window.__v3ab_atpSpend = async function(jsonStr, method) {
    let b; try { b = JSON.parse(jsonStr); } catch { return; }
    const _bc = bc();
    if (!_bc?.wallet?.getWif?.()) { _toast('WIF wallet required to spend an AtpLock boost.'); return; }
    if (!b?.txid) { _toast('No contract txid on this boost record.'); return; }

    if (method === 'reclaim') {
      const tip = await _atpTipHeight(_bc);
      if (tip && b.matureHeight && tip < b.matureHeight) {
        _toast(`Not matured yet — reclaim opens at block ${b.matureHeight}, chain is at ${tip} (~${Math.ceil((b.matureHeight - tip) / 144)}d left).\n\nUse "Withdraw early" to exit now (you'll drop out of the ranking).`);
        return;
      }
    } else if (!(await _confirmAsync(`Withdraw ${Number(b.lockSats || 0).toLocaleString()} sats now?\n\nEarly withdraw returns your sats immediately but removes the boost from the App Top 20 ranking.`))) {
      return;
    }

    try {
      await _bc.outbox.addDraft({
        id: `atp_${method}_${b.txid.slice(0,10)}`,
        label: `${method === 'reclaim' ? 'Reclaim' : 'Withdraw'} boost: ${b.appName || b.appTxid?.slice(0,10) || b.txid.slice(0,10)} (${Number(b.lockSats || 0).toLocaleString()} sats)`,
        type: 'tx',
        plannedActionKind: 'atp_lock_action',
        source: 'v3-build-app',
        meta: { method, contractTxid: b.txid, lockSats: b.lockSats, matureHeight: b.matureHeight, ownerPkh: b.ownerPkh, contractName: 'AtpLock' },
      });
      _toast(`${method === 'reclaim' ? 'Reclaim' : 'Early withdraw'} queued → Outbox.\nBroadcast it to return ${Number(b.lockSats || 0).toLocaleString()} sats.`);
    } catch (e) { _toast('Error: ' + (e?.message || e)); }
  };
  window.__v3ab_reclaimBoostV2 = j => window.__v3ab_atpSpend(j, 'reclaim');
  window.__v3ab_withdrawBoostV2 = j => window.__v3ab_atpSpend(j, 'withdraw');

  // Executor for the shell's `atp_lock_action` dispatch. Persists on window (top-
  // level), so it survives module unmount like the other __v3ab_* handlers.
  // Builds the AtpLock spend with the legacy bsv lib (same primitives as
  // core.js buildScryptDeployTx and the keeper's tableescrow refund executor).
  function _atpSpendHex(S, { method, wif, txid, script, sats, matureHeight, ownerPkh, fee = 300 }) {
    if (method !== 'withdraw' && method !== 'reclaim') throw new Error('Unknown AtpLock method: ' + method);
    if (!(sats > fee)) throw new Error('The locked amount is smaller than the fee');
    if (method === 'reclaim' && !(matureHeight > 0)) throw new Error('Missing matureHeight for reclaim');
    const key = S.PrivateKey.fromWif(wif), mine = key.toPublicKey().toHash('hex'), reclaim = method === 'reclaim';
    const lock = S.LockingScript.fromHex(script), sequence = reclaim ? 0xfffffffe : 0xffffffff;
    const tx = new S.Transaction(1, [], [], reclaim ? matureHeight : 0);
    tx.addInput({ sourceTXID: txid, sourceOutputIndex: 0, sequence, unlockingScript: new S.UnlockingScript([]) });
    // reclaim: the contract itself forces the money to the owner it was made for
    tx.addOutput({ satoshis: sats - fee, lockingScript: S.LockingScript.fromHex('76a914' + (reclaim ? (ownerPkh || mine) : mine) + '88ac') });
    const scope = 0x41;   // ALL | FORKID
    const preimage = S.TransactionSignature.format({ sourceTXID: txid, sourceOutputIndex: 0, sourceSatoshis: sats, transactionVersion: 1, otherInputs: [], inputIndex: 0,
      outputs: tx.outputs, inputSequence: sequence, subscript: lock, lockTime: tx.lockTime, scope });
    const u = new S.UnlockingScript([]);
    if (reclaim) { u.writeNumber(fee); u.writeBin(preimage); u.writeOpCode(S.OP.OP_1); }                       // selector: reclaim = method 1
    else {
      const sig = key.sign(S.Hash.sha256(preimage));                                                         // sign() hashes once more
      u.writeBin(new S.TransactionSignature(sig.r, sig.s, scope).toChecksigFormat()); u.writeBin(key.toPublicKey().encode(true)); u.writeOpCode(S.OP.OP_0);
    }
    tx.inputs[0].unlockingScript = u;
    return tx.toHex();
  }

  window.__v3AtpExecuteDraft = async function(draft) {
    const _bc = bc();
    // window.bsv is @bsv/sdk. This was written for the old bsv 1.5 (bsv.Address, bsv.crypto, Transaction.Sighash) and threw on its first
    // line, so nobody could take a boost back from this page (fixed 2026-12-24; unit-tests/build-app-boost-spend.test.mjs).
    const wif = _bc?.wallet?.getWif?.();
    if (!wif) throw new Error('WIF required for AtpLock spends');
    const meta = draft.meta || {};
    if (!meta.contractTxid) throw new Error('Missing contract txid');
    const tx = await _bc.v2data.fetchTx(meta.contractTxid, { fresh: true });
    const vout0 = tx?.vout?.[0] || tx?.outputs?.[0];
    const lockingScriptHex = vout0?.scriptPubKey?.hex || vout0?.script;
    const contractSats = Math.round((vout0?.value ?? 0) * 1e8) || Number(meta.lockSats || 0);
    if (!lockingScriptHex) throw new Error('Could not read contract locking script (vout 0)');
    const matureHeight = Number(meta.matureHeight || 0);
    if (meta.method === 'reclaim') {
      const tip = await _atpTipHeight(_bc);
      if (tip && tip < matureHeight) throw new Error(`Not matured (block ${matureHeight}, chain at ${tip})`);
    }
    const hex = _atpSpendHex(window.bsv, { method: meta.method, wif, txid: meta.contractTxid, script: lockingScriptHex, sats: contractSats, matureHeight, ownerPkh: meta.ownerPkh });
    const txid = await _bc.bsv.broadcast(hex);
    return { txid: String(txid || '').replace(/^"+|"+$/g, '') };
  };

  // Legacy honor-boost reclaim (ATP| v1 records only). New boosts are AtpLock
  // contracts; this stays so anyone with sats parked at an old derived lock
  // address can still sweep them back. No new honor locks are ever created.
  window.__v3ab_reclaimBoostFull = async function(jsonStr) {
    let boost; try { boost = JSON.parse(jsonStr); } catch { return; }
    const _bc = bc();
    const wif = _bc?.wallet?.getWif?.();
    const ownerAddr = _bc?.wallet?.getAddress?.();
    if (!wif || !ownerAddr) { _toast('WIF wallet required to reclaim boost sats'); return; }
    if ((boost.expiresAt || 0) > Math.floor(Date.now() / 1000)) { _toast('Boost not yet expired.'); return; }
    if (!boost.lockAddr || !boost.postId) { _toast('Legacy boost missing lock address / postId.'); return; }
    let utxos = [];
    try {
      const r = await _bc.v2data?.wocGet?.(`/address/${boost.lockAddr}/unspent`);
      utxos = Array.isArray(r) ? r : (r?.unspent || []);
    } catch (e) { _toast('Failed to fetch UTXOs: ' + e.message); return; }
    if (!utxos.length) { _toast('No spendable UTXO at the lock address (already reclaimed?).'); return; }
    const totalSats = utxos.reduce((s, u) => s + (u.value || u.satoshis || 0), 0);
    if (!(await _confirmAsync(`Reclaim ${totalSats.toLocaleString()} sats from expired legacy boost?`))) return;
    let lockWif = '';
    try { lockWif = (await _bc.v2keys.deriveChildKey(wif, ':app_boost:' + boost.postId)).wif; }
    catch (e) { _toast('Failed to derive lock key: ' + e.message); return; }
    try {
      const hex = await _bc.bsv.buildPaymentTx(lockWif, ownerAddr, Math.max(totalSats - 300, 1));
      const txid = await _bc.bsv.broadcast(hex);
      _toast(`✅ Reclaimed ${Math.max(totalSats - 300, 1).toLocaleString()} sats!\nTXID: ${txid}`);
    } catch (e) { _toast('Reclaim failed: ' + e.message); }
  };

  window.__v3ab_registerDns = async function(txid, dnsName) {
    const _bc = bc();
    if (!_bc?.dns?.register) { _toast('bc.dns not available'); return; }
    const name = (dnsName || '').trim().toLowerCase();
    if (!name) { _toast('Enter a DNS name first'); return; }
    // Use last known txid or let user provide it
    const mlTxid = txid || (await _promptAsync('Enter your ML manifest txid (from Outbox history):'));
    if (!mlTxid || !/^[0-9a-f]{64}$/i.test(mlTxid)) { _toast('Valid txid required'); return; }
    try {
      // The name points at the app, not at one version of it: an update needs no new record.
      const p = _pub(), app = [..._myApps, ..._apps].find(a => a.txid === mlTxid || a.versions?.some(v => v.txid === mlTxid)), appId = app?.appId || (p?.mlTxid === mlTxid ? p.appId : '');
      if (!appId) { _toast('This app is not in the list yet. Try again in a few minutes.'); return; }
      const taken = await _bc.dns.resolve(name).catch(() => null), me = _bc.wallet?.getAddress?.();
      if (!taken || taken.status === 'UNKNOWN') { _toast('It could not be checked whether the name is free. Try again in a minute.'); return; }
      if (taken.status !== 'AVAILABLE' && taken.status !== 'EXPIRED' && (taken.owner || taken.ownerAddr) !== me) { _toast(`${name} belongs to somebody else. Choose another name in the description of the app.`); return; }
      await _bc.dns[taken.status === 'ACTIVE' ? 'update' : 'register'](name, 'app', appId);
      _toast(`✓ ${name}.bit is in the Outbox. After you send it, 1bitclaw.com/d/${name} opens your app.`);
    } catch(e) { _toast('Error: ' + (e?.message || e)); }
  };

  // ── Tab: Installed ─────────────────────────────────────────────────────────
  async function _renderInstalled() {
    const c = $('v3ab-content');
    if (!c) return;
    const installed = getInstalled();
    const bc2 = bc();

    // Cache stats
    const cacheKb  = bc2?.settings?.getModuleCacheSize?.() || 0;
    const ms       = await bc2?.settings?.getModuleSettings?.().catch(() => null) || {};
    const preloadSet = new Set(ms.preload || []);

    // Module list from manifest (for "available to preload" list)
    const manifest = window.__LQ__?.manifest || {};
    const builtinMods = ['outbox','inbox','policy','discover','post-need','run-agent','build-app',
                         'taskboard','dns','social','contacts','profile','mindmap','tamagotchi','pixel'];

    const preloadCandidates = builtinMods.filter(m => !['outbox','policy','inbox'].includes(m));

    c.innerHTML = `
      <div style="max-width:600px">
        <!-- Installed apps list -->
        <div style="font-size:12px;font-weight:600;color:var(--c-text2,#8b949e);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Installed Apps (${installed.length})</div>
        ${installed.length === 0
          ? `<div class="v3ab-empty">No third-party apps installed. Browse and hit Install.</div>`
          : installed.map(app => {
              const id   = _esc(app.appId || app.id || '');
              const name = _esc(app.name || app.appId || 'App');
              const icon = _esc(app.icon || '📦');
              const txid = _esc(app.txid || ''), jId = jsq(app.appId || app.id);
              const ts   = app.installedAt ? new Date(app.installedAt).toLocaleDateString() : '';
              const isCached = txid ? !!localStorage.getItem('bc_v3_code_' + txid) : false;
              // Store usage (§ 1.2) — shell.js exposes this as a plain same-origin
              // helper (not part of the postMessage bridge, nothing to proxy here).
              const usageBytes = window.__v3_appStoreUsage?.(app.appId || app.id) || 0;
              const usageKB = usageBytes ? (usageBytes / 1024).toFixed(usageBytes < 10240 ? 1 : 0) : null;
              // § 3.2 — update check against the loaded Browse list (same-author
              // enforced upstream). _apps may still be loading on first paint;
              // mount() re-renders this tab once loadApps() settles.
              const latest = _updateAvailable(app);
              const updateBadge = latest
                ? `<span title="A newer manifest from the same author is on-chain" style="background:rgba(245,158,11,.15);color:var(--c-orange,#f59e0b);border-radius:99px;padding:1px 7px;font-size:9px;font-weight:700">⬆ update${latest.version ? ' v' + _esc(latest.version) : ''}</span>`
                : '';
              return `<div class="v3ab-installed-item">
                <div class="v3ab-icon" style="font-size:20px">${icon}</div>
                <div class="v3ab-installed-info">
                  <div class="v3ab-installed-name">${name} ${updateBadge}</div>
                  ${Object.hasOwn(_hidden, app.appId || app.id) ? `<div style="font-size:12px;color:var(--c-red,#f85149)">Taken off the list for ${HIDDEN_WHY[_hidden[app.appId || app.id]] || 'a complaint'}.</div>` : ''}
                  <div class="v3ab-installed-sub">${id}${ts ? ' · '+ts : ''} ${isCached ? '· <span style="color:#4ade80">cached</span>' : ''}${usageKB ? ` · 💾 ${usageKB}/128 KB` : ''}</div>
                </div>
                <div style="display:flex;gap:6px;align-items:center">
                  ${latest ? `<button class="v3ab-btn v3ab-btn--install" onclick="__v3ab_updateApp(${jId})" title="Update to the latest manifest" style="font-size:11px">⬆ Update</button>` : ''}
                  ${txid ? `<button class="v3ab-btn v3ab-btn--ghost" onclick="__v3ab_openInstalled(${jId})" title="Open">▶</button>` : ''}
                  <button class="v3ab-btn v3ab-btn--danger" onclick="__v3ab_uninstall(${jId})" title="Uninstall">✕</button>
                </div>
              </div>`;
            }).join('')}
        <details class="v3ab-step" style="margin-top:20px"><summary>How this site loads: cache, preload, start page</summary><div>
        <!-- Cache status bar -->
        <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:8px;padding:12px 14px;margin-bottom:16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
          <div style="flex:1">
            <span style="font-size:12px;font-weight:600;color:var(--c-text,#e6edf3)">📦 Module Cache</span>
            <span style="font-size:11px;color:var(--c-text3,#6b7280);margin-left:8px">${cacheKb} KB cached</span>
          </div>
          <button class="v3ab-btn v3ab-btn--ghost" style="font-size:11px" onclick="__v3ab_clearCache()">🗑 Clear Cache</button>
          <label style="font-size:11px;color:var(--c-text2);display:flex;align-items:center;gap:5px;cursor:pointer">
            <input type="checkbox" id="v3ab-load-all" ${ms.load_all?'checked':''} onchange="__v3ab_setLoadAll(this.checked)">
            Load all modules (offline)
          </label>
        </div>

        <!-- Preload settings -->
        <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:8px;padding:12px 14px;margin-bottom:16px">
          <div style="font-size:12px;font-weight:600;color:var(--c-text,#e6edf3);margin-bottom:8px">⚡ Background Preload</div>
          <div style="font-size:11px;color:var(--c-text3,#6b7280);margin-bottom:8px">Selected modules load in background after shell — faster navigation</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px">
            ${preloadCandidates.map(m => `
              <label style="font-size:11px;display:flex;align-items:center;gap:4px;cursor:pointer;background:var(--c-bg3,#0d1117);padding:3px 8px;border-radius:5px;border:1px solid ${preloadSet.has(m)?'var(--c-accent,#58a6ff)':'var(--c-border,#30363d)'}">
                <input type="checkbox" data-preload="${m}" ${preloadSet.has(m)?'checked':''} onchange="__v3ab_togglePreload(${jsq(m)},this.checked)" style="accent-color:var(--c-accent,#58a6ff)">
                ${m}
              </label>`).join('')}
          </div>
        </div>

        <!-- Startup page -->
        <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:8px;padding:12px 14px;margin-bottom:16px;display:flex;align-items:center;gap:10px">
          <div style="font-size:12px;font-weight:600;color:var(--c-text,#e6edf3);flex:1">🏠 Startup Page</div>
          <select id="v3ab-startup" style="background:var(--c-bg3,#0d1117);border:1px solid var(--c-border);color:var(--c-text);border-radius:5px;padding:4px 8px;font-size:11px" onchange="__v3ab_setStartup(this.value)">
            <option value="">Default (home)</option>
            ${['taskboard','social','mindmap','tamagotchi','pixel','dns','build-app'].map(p=>
              `<option value="${p}" ${ms.startup_page===p?'selected':''}>${p}</option>`
            ).join('')}
          </select>
        </div>

        </div></details>
      </div>`;
  }

  // ── Spec tab ──────────────────────────────────────────────────────────────
  // The markup of MODULE_SPEC: "# ", "## ", "- ", and code = lines indented by four spaces. gen-dev-portal.mjs runs this very function
  // for 1bitclaw.com/dev, so it must not use anything outside itself.
  function _specHtml(text) {
    const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const words = t => esc(t).replace(/(^|[\s(])((?:ctx|util|data|store|nft|ws|window|document|navigator)\.[A-Za-z_*.]+(?:\([^()]*\))?|1bitclaw\.com\/[a-z-]+)/g, (_, a, w) => a + (/^1bitclaw/.test(w) ? `<a href="https://${w}" target="_blank" rel="noopener">${w}</a>` : `<code>${w}</code>`));
    const out = [], lines = text.trim().split('\n'); let list = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]; if (!l.trim()) continue;
      const item = l.startsWith('- '); if (!item && list) { out.push('</ul>'); list = 0; }
      if (l.startsWith('    ')) {
        const code = []; while (i < lines.length && (lines[i].startsWith('    ') || (!lines[i].trim() && (lines[i + 1] || '').startsWith('    ')))) code.push(lines[i++].slice(4)); i--;
        out.push(`<pre>${esc(code.join('\n'))}</pre>`);
      } else if (l.startsWith('## ')) out.push(`<h3>${esc(l.slice(3))}</h3>`);
      else if (l.startsWith('# ')) out.push(`<h2>${esc(l.slice(2))}</h2>`);
      else if (item) { if (!list) out.push('<ul>'); list = 1; out.push(`<li>${words(l.slice(2))}</li>`); }
      else out.push(`<p>${words(l)}</p>`);
    }
    return out.join('') + (list ? '</ul>' : '');
  }
  function _renderSpec() {
    const c = $('v3ab-content');
    if (!c) return;
    const html = _specHtml(MODULE_SPEC);

    c.innerHTML = `
      <style>
        .v3ab-spec { background:var(--c-bg2); border:1px solid var(--c-border); border-radius:10px; padding:4px 20px 18px; font-size:14px; line-height:1.6; color:var(--c-text2); overflow-wrap:anywhere }
        .v3ab-spec h2 { font-size:18px; color:var(--c-text); margin:16px 0 10px } .v3ab-spec h3 { font-size:15px; color:var(--c-accent); margin:26px 0 8px } .v3ab-spec p { margin:8px 0 } .v3ab-spec ul { margin:8px 0; padding-left:20px } .v3ab-spec li { margin:5px 0 } .v3ab-spec a { color:var(--c-accent) }
        .v3ab-spec pre { background:var(--c-bg3); border-radius:8px; padding:12px 14px; margin:10px 0; font:12px/1.55 ui-monospace,Menlo,monospace; color:var(--c-text); overflow-x:auto; white-space:pre } .v3ab-spec code { background:var(--c-bg3); border-radius:4px; padding:1px 5px; font:12px ui-monospace,Menlo,monospace; color:var(--c-text) }
      </style>
      <div style="max-width:760px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
          <span style="font-size:12px;color:var(--c-text3)">Everything an app gets from this site</span>
          <button class="v3ab-btn v3ab-btn--ghost" onclick="navigator.clipboard?.writeText?.(window.BitClawV2Modules?.['build-app']?.meta?.spec||'');this.textContent='✓ Copied';setTimeout(()=>this.textContent='📋 Copy Spec',1500)" style="font-size:11px">
            📋 Copy Spec
          </button>
        </div>
        <div style="margin-bottom:14px;display:flex;gap:14px;flex-wrap:wrap">
          <a href="/dev" target="_blank" rel="noopener" style="font-size:11px;color:var(--c-accent);text-decoration:none">🌐 Developer portal: this page, prices and funding ↗</a>
          <a href="/dev/template.zip" download style="font-size:11px;color:var(--c-accent);text-decoration:none">📦 Starter to work on your computer ↓</a>
          <a href="/dev/bitclaw.d.ts" download style="font-size:11px;color:var(--c-accent);text-decoration:none">🧩 Types for your editor ↓</a>
        </div>
        <div class="v3ab-spec">${html}</div>
      </div>`;
  }

  // ── Tabs + render ──────────────────────────────────────────────────────────
  window.__v3ab_setTab = function(tab) {
    // The old addresses /build-app/deploy, /publish and /test are parts of one page now.
    const part = { deploy: 'v3ab-s-code', test: 'v3ab-s-test', publish: 'v3ab-s-about' }[tab];
    _tab = part ? 'create' : tab;
    _ctx?.setParams?.(_tab === 'browse' ? [] : [_tab]);
    if (part) setTimeout(() => $(part)?.scrollIntoView?.({ block: 'start' }), 60);
    _render();
  };

  function _render() {
    const wrap = $('v3ab-wrap');
    if (!wrap) return;

    const installed = getInstalled();
    const tabs = [
      { id: 'browse',    label: 'Apps' },
      { id: 'create',    label: _form.appId ? 'Edit app' : 'Create' },
      { id: 'mine',      label: `My apps${_myApps.length ? ' ('+_myApps.length+')' : ''}` },
      { id: 'installed', label: `Installed${installed.length ? ' ('+installed.length+')' : ''}` },
      { id: 'spec',      label: 'Docs' },
    ];

    wrap.innerHTML = `
      <div class="v3ab-tabs">
        ${tabs.map(t => `<button class="v3ab-tab${_tab===t.id?' v3ab-tab--active':''}" onclick="__v3ab_setTab(${jsq(t.id)})">${t.label}</button>`).join('')}
      </div>
      <div id="v3ab-content"></div>
    `;

    if (_tab === 'browse')         _renderBrowse();
    else if (_tab === 'create')    _renderCreate();
    else if (_tab === 'mine')      _renderMyApps();
    else if (_tab === 'installed') _renderInstalled();
    else if (_tab === 'spec')      _renderSpec();
    else if (_tab === 'detail')    _renderDetail();
  }

  // ── Module entry ───────────────────────────────────────────────────────────
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['build-app'] = {
    meta: {
      title:       'App Builder',
      icon:        '🏗',
      color:       '#7c3aed',
      version:     '3.2.0',
      description: 'Browse, install & publish BSV blockchain apps via ML manifests',
      spec:        MODULE_SPEC,   // full technical requirements — access via meta.spec
      deepLinks: {
        base:    '/build-app',
        params:  ['browse|create|mine|installed|spec|detail', 'appId?'],
        example: '/build-app/detail/some-app-id',},
    },
    mount(container, ctx) {
      _ctx = ctx || { bitclaw: window.__v3?.bc };
      _css();
      container.innerHTML = '<div id="v3ab-wrap"></div>';
      // Deep link: ctx.params[0] = tab name, or ['detail', appId] for a
      // shareable link straight to one app's detail view.
      if (ctx?.params?.[0] === 'detail' && ctx.params[1]) {
        _tab = 'detail'; _detailAppId = ctx.params[1];
      } else {
        const t = ctx?.params?.[0];
        _tab = ['deploy', 'publish', 'test'].includes(t) ? 'create' : ['browse', 'create', 'mine', 'installed', 'spec'].includes(t) ? t : _pub() ? 'create' : 'browse';   // a publication under way (or its name to register) is on Create
      }
      _apps = []; _myApps = [];
      _advance();
      _render();
      loadApps().then(async () => { if (_tab === 'detail' || _tab === 'installed') _render(); await _loadMyApps(); if (_tab === 'mine') _render(); });
      _startAppsWatch();
    },
    unmount() { _apps = []; _myApps = []; _loading = false; _loadError = null; _myLoading = false; _detailAppId = null; },
    // Everything typed on the Create page is kept in this browser (bc_v3_app_draft), so there is nothing to ask — unless saving failed.
    beforeUnmount() { return _draftUnsaved && _form.code ? { block: true, reason: 'Your browser has no room to keep this code. Leave the page anyway?' } : null; },
  };

  // MCP opt-in (infra/mcp/ui-capabilities.mjs, round-6). This block used to sit
  // INSIDE the MODULE_SPEC template string a few hundred lines up — so the server-side extractor (a regex over the file)
  // found it and advertised build-app in list_ui_capabilities, while the
  // browser never assigned it and applyModuleField answered every set_field
  // with "unknown field". The one module the catalog claimed you could drive
  // was the one you could not. Real code now, next to the registration it
  // belongs to. The spec does not mention it: an app in the frame is out of the assistant's reach.
  //
  // Everything stops at Outbox drafts. The Create page holds all fields; openPublishForm and openDeployTab both open it. queuePublish with
  // `code` filled and `mainModule` empty publishes the whole app: code first, its description by itself once the code is sent.
  //
  // DELIBERATELY EXCLUDED: install / confirmInstall / uninstall (run or remove
  // code in the browser sandbox), boostApp / atpSpend / reclaimBoostFull (ATP
  // lock contract = sats), attest / installAdapters / registerDns (build-app's
  // registerDns is a dns-module concern; dns.js owns its opt-in) —
  // needs-explicit-confirm territory (plan §10.8).
  window.BitClawV2Modules['build-app'].mcpFields = {
    name: '#v3ab-name',
    icon: '#v3ab-icon',
    description: '#v3ab-desc',
    version: '#v3ab-ver',
    category: '#v3ab-cat',
    color: '#v3ab-color',
    dnsName: '#v3ab-dns',
    author: '#v3ab-author',
    price: '#v3ab-price',
    priceUnit: '#v3ab-unit',
    freeMinutes: '#v3ab-trial',
    nftFeeCents: '#v3ab-fee',
    mainModule: '#v3ab-main',
    contracts: '#v3ab-contracts',
    // `code` is the module source, `moduleId` its CD| id —
    // the two inputs queueDeploy refuses to run without. Both are set_field
    // safe: applyModuleField writes through the native value setter and
    // dispatches 'input', so the textarea's own
    // oninput="window.__v3dc_onCodeChange(this.value)" (and the id field's
    // __v3dc_onIdChange) sees the change exactly as if it were typed.
    moduleId: '#v3dc-id',
    code: '#v3dc-code',
  };
  window.BitClawV2Modules['build-app'].mcpActions = {
    openPublishForm: ['__v3ab_setTab', 'publish'],
    queuePublish: '__v3ab_queueML',
    // Both actions open the one Create page; its fields exist only while it is open.
    openDeployTab: ['__v3ab_setTab', 'deploy'],
    // queueDeploy was on the excluded list until now, on the grounds that it
    // deploys code. What it actually does is split the source into ≤90KB
    // chunks and call bc().outbox.addDraft once per chunk (CD|id|total|index|
    // payload on #MODULES + #<id>) — Outbox drafts, same as queuePublish, and
    // the user still reads and signs every one. It is included because the
    // alternative was worse: a part of an app has no other way onto the
    // chain (agent scripts publish themselves in Run Agent). The code is
    // arbitrary JS: say what is being queued before queueing it.
    queueDeploy: '__v3dc_queueDeploy',
  };
})();
