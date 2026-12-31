/**
 * BitClaw v3 — Knowledge Base Module  v1.1.0
 *
 * Decentralized encrypted knowledge base on BSV.
 *   • Period-keyed content: each quarter uses a separate AES key derived from owner WIF.
 *     Content never needs re-publishing when subscriptions expire — only new periods add new content.
 *   • Subscription gate: EK_GRANT delivers the current period key (NOT master key).
 *   • Subscribers retain access to all content they've already downloaded (old periods readable forever).
 *   • Community layer: KB_CMT comments + KB_REACT reactions (UMS real-time + chain permanent).
 *   • Per-message anchors via two-level sha256 XPUB derivation.
 *   • Admin panel: price management, period rotation, subscriber grant/revoke, content publishing.
 *
 * Deep link: /v3/kb/<kbId>/<ref>   (kbId defaults to DEFAULT_KB_ID)
 *
 * OP_RETURN records (pipe-separated):
 *   KB_META   |kbId|ownerAddr|priceSats|titleHex|descHex|eciesPub|currentPeriod|ts
 *   KB_CATALOG|kbId|lang|<b64_json>                   (public: titles+summaries+periodId)
 *   KB_ART    |kbId|slug|periodId|chunkIdx|total|<b64_aes_gcm>  (encrypted with periodKey)
 *   KB_MSG    |kbId|topicId|periodId|snap|<b64_aes_gcm>         (snapshot)
 *   KB_MSG    |kbId|topicId|periodId|delta|<b64_aes_gcm>        (delta)
 *   KB_SUB    |kbId|subscriberAddr|eciesPub|payTxid|ts
 *   KB_CMT    |commentId|kbId|ref|parentId|authorAddr|textHex|ts
 *   KB_REACT  |reactId|kbId|ref|authorAddr|emoji|ts
 *
 * Period key derivation (same formula in browser + Node.js deploy script):
 *   periodKey(p) = SHA-256(ownerWIF + ':kb_<kbId>:period:<p>')   [32 bytes → AES-256]
 *   period format: YYYY_Qn  (e.g. '2026_Q2', '2026_Q3')
 *
 * EK_GRANT scope for period-keyed access:
 *   scope = 'kb_<kbId>_<periodId>'   e.g. 'kb_shk_v1_2026_Q2'
 *
 * UMS channels:
 *   board:kb_<kbId>  →  KB_CMT_NEW, KB_REACT, KB_ART_UPDATE
 */
(function () {
  'use strict';

  /* ─── Config ──────────────────────────────────────────────────────────── */
  const DEFAULT_KB_ID  = 'shk_v1';
  const CMT_MAX_LENGTH = 1000;
  const REACTIONS      = ['👍','🔥','💡','❤️','🙏','💯','🤔','✅'];
  const TYPE_ICON      = { information:'💡', testimonial:'⭐', opinion:'💬', question:'❓', spam:'🚫', unknown:'•' };
  const TIER_COLOR     = { high:'#f59e0b', medium:'#58a6ff', low:'#6b7280' };

  // Period = calendar quarter, e.g. '2026_Q2'
  function currentPeriod() {
    const d = new Date();
    return `${d.getFullYear()}_Q${Math.floor(d.getMonth() / 3) + 1}`;
  }
  function ekScope(kbId, period) { return `kb_${kbId}_${period}`; }
  function storedKeyK(kbId, period) { return `bc_kb_key_${kbId}_${period}`; }

  // Compact catalog: titles+summaries embedded for immediate render without chain fetch
  const BUILTIN_CATALOG = [
    { slug:'getting-started',          n:1,  title:'Entry into the Knowledge Base',            summary:'Navigation for new participants: how to read the base, search for answers, use tables, FAQ.' },
    { slug:'protocol-structure',       n:2,  title:'Framework of the Antiparasitic Protocol',  summary:'Stage logic of the antiparasitic protocol — phases, timing, and the rationale behind each step.' },
    { slug:'drugs-and-combinations',   n:3,  title:'Drugs and Combinations',                   summary:'Most-discussed compounds, combinations, dosages, and sources from community experience.' },
    { slug:'enzymes-and-biofilms',     n:4,  title:'Enzyme Therapy and Biofilm Work',          summary:'Enzyme protocols discussed in the channel: which enzymes, how they address biofilms.' },
    { slug:'detox-and-support',        n:5,  title:'Detox, Elimination, and Tolerance Support',summary:'Sorbents, liver support, electrolytes, and managing die-off during the protocol.' },
    { slug:'diagnostics-and-ultrasound',n:6, title:'Diagnostics, Ultrasound, and Monitoring', summary:'How the community interprets tests, ultrasound findings, and tracks progress.' },
    { slug:'reactions-and-side-effects',n:7, title:'Reactions, Side Effects, and Pacing',     summary:'Managing Herx reactions, unexpected side effects, and how to adjust the pace.' },
    { slug:'diet-and-microbiome',      n:8,  title:'Nutrition, Microbiome, and Fermentation',  summary:'Anti-inflammatory diet background, microbiome restoration, fermented foods discussed.' },
    { slug:'parasites-and-targets',    n:9,  title:'Frequently Discussed Parasites',           summary:'Main parasites targeted by the protocol and the reasoning behind treatment choices.' },
    { slug:'recovery-stories',         n:10, title:'Recovery Stories and Practical Lessons',   summary:'Personal accounts from channel members — what worked, what did not, key takeaways.' },
    { slug:'fatty-food-trigger',       n:11, title:'Fatty Food as a Trigger',                  summary:'Community findings linking fatty food intake to symptom flares and protocol responses.' },
    { slug:'fermentation-microbiome',  n:12, title:'Fermentation and Microbiome Nutrition',    summary:'How the channel connects fermented foods to microbiome recovery after the protocol.' },
    { slug:'antiinflammatory-protocols',n:13,title:'Anti-inflammatory Protocols',              summary:'Food triggers, supplement protocols, and anti-inflammatory strategies discussed in the KB.' },
  ];

  /* ─── State ───────────────────────────────────────────────────────────── */
  const S = {
    kbId:        DEFAULT_KB_ID,
    tab:         'articles',     // articles | search | discuss | admin
    meta:        null,           // { kbId, ownerAddr, priceSats, title, desc, eciesPub }
    catalog:     BUILTIN_CATALOG,// article summaries (public)
    articles:    {},             // slug → { title, summary, body } (decrypted)
    artLoading:  new Set(),
    activeSlug:  null,           // null = list view
    topicMsgs:   {},             // topicId → Message[]
    topicLoad:   new Set(),
    activeRef:   null,           // active comment thread ref
    comments:    {},             // ref → Comment[]
    reactions:   {},             // ref → { emoji → count }
    myReactions: {},             // ref → Set<emoji>
    cmtInput:    {},             // ref → draft text
    searchQ:     '',
    searchRes:   [],
    searchBusy:  false,
    subStatus:   'unknown',      // unknown|checking|subscribed|none
    subKey:      null,           // base64 AES key for currentPeriod (decrypted this session)
    periodKeys:  {},             // period → base64 AES key (cache of all unlocked periods)
    activePeriod: null,          // period owner is publishing in (from KB_META)
    subscribers: [],             // from EK_GRANT scan (admin only)
    subRequests: [],             // from KB_SUB scan (admin only)
    adminTab:    'overview',     // overview | subscribers | price | publish | rotate
    metaLoaded:  false,
    loading:     '',
    error:       '',
    wsReady:     false,
    _wsHandler:  null,
    _wsChan:     null,
    liveLog:     [],             // recent real-time events (debug)
    pubSlug:     '',             // admin: slug to publish
    pubBody:     '',             // admin: article body draft
    newPrice:    '',             // admin: new price input
    grantAddr:   '',             // admin: address to grant
    grantEcies:  '',             // admin: ecies pub for grant
    grantDays:   '365',          // admin: subscription days
  };

  /* ─── Module registration ─────────────────────────────────────────────── */
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['kb'] = {
    meta: { title: 'Knowledge Base', icon: '🧠', color: '#7c3aed', version: '1.3.1' , soul: "# Knowledge Base (KB) — Soul Document v1.1.0\n\n> Decentralized knowledge base on BSV with period-key rotation.\n> Content is encrypted per-section (by quarter) — never re-issued when a subscription changes.\n> Subscription-based access: EK_GRANT delivers the current period's key to the subscriber.\n> Expired subscribers keep access to already-downloaded content; new content is for active subscribers only.\n> Comments and reactions are public, via UMS real-time + KB_CMT/KB_REACT TXs on-chain.\n\n---\n\n## 1. Roles and model\n\n| Role | Who | What they can do |\n|------|-----|-----------|\n| **Owner** | the WIF holder who published KB_META | publishes content, rotates periods, grants/revokes access |\n| **Subscriber** | anyone with an EK_GRANT | reads articles and messages, searches, comments |\n| **Reader** | anyone without a subscription | sees the catalog (titles + summary), comments, reacts |\n\n---\n\n## 2. OP_RETURN records\n\n```\nKB_META   |kbId|ownerAddr|priceSats|titleHex|descHex|eciesPub|currentPeriod|ts\nKB_CATALOG|kbId|lang|<b64_json>                          (public catalog: slug/title/summary)\nKB_ART    |kbId|slug|periodId|chunkIdx|total|<b64_aes_gcm>   (encrypted with periodKey)\nKB_MSG    |kbId|topicId|periodId|snap|<b64_aes_gcm>          (message snapshot)\nKB_MSG    |kbId|topicId|periodId|delta|<b64_aes_gcm>         (delta of new messages)\nKB_SUB    |kbId|subscriberAddr|eciesPub|payTxid|ts\nKB_CMT    |commentId|kbId|ref|parentId|authorAddr|textHex|ts\nKB_REACT  |reactId|kbId|ref|authorAddr|emoji|ts\nEK_GRANT  |id|kb_<kbId>_<period>|subscriberAddr|expiry|read|wrappedPeriodKey\nEK_REVOKE |id|kb_<kbId>_<period>|subscriberAddr|ts\n```\n\n---\n\n## 3. Period Key system\n\n### Period key derivation\n\n```\nperiodKey(p) = SHA-256(ownerWIF + ':kb_<kbId>:period:<p>')   → 32 bytes → AES-256\nperiod format: YYYY_Qn  (2026_Q2, 2026_Q3, ...)\n\nIn the browser:\n  k = deriveChildKey(wif, ':kb_shk_v1:period:2026_Q2')\n  periodKey = base64(hexToBytes(k.privHex))   // 32 bytes\n\nIn Node.js (deploy):\n  periodKey = crypto.createHash('sha256').update(wif + ':kb_shk_v1:period:2026_Q2').digest()\n  → identical result ✓\n```\n\n### What happens during rotation\n\n```\nBefore rotation (2026_Q2):\n  KB_ART|shk_v1|slug|2026_Q2|0|1|<enc_Q2>    ← on-chain forever\n  EK_GRANT|...|kb_shk_v1_2026_Q2|alice|...    ← alice reads Q2 content\n\nAfter rotation (→ 2026_Q3):\n  KB_META|...|2026_Q3|ts                       ← announces the new active period\n  KB_ART|shk_v1|slug|2026_Q3|0|1|<enc_Q3>     ← new version, Q3 key\n  EK_GRANT|...|kb_shk_v1_2026_Q3|alice|...    ← alice gets Q3 upon renewal\n\nAlice without renewal:\n  ✓ Can still read Q2 articles (key stays in localStorage forever)\n  ✗ Cannot decrypt Q3 articles\n  → a \"Renew subscription\" CTA is shown\n```\n\n### EK_GRANT scope\n\n```\nscope = 'kb_<kbId>_<period>'   example: 'kb_shk_v1_2026_Q2'\n```\n\nThe subscriber accumulates keys in localStorage (one per period):\n```\nbc_kb_key_shk_v1_2026_Q2 = base64(periodKey_Q2)\nbc_kb_key_shk_v1_2026_Q3 = base64(periodKey_Q3)   ← added upon renewal\n```\n\n### ECIES wrap (secp256k1-compatible, simplified)\n\n```\nsubscriberEciesPrivHex = SHA-256(subscriberWIF + ':ecies_v1')\n  ← sent in KB_SUB, the owner uses it to wrap the key\n\nnonce       = random 16B\nsharedKey   = SHA-256(eciesPrivHex + ':kbgrant:' + nonce_hex)\nwrappedKey  = AES-GCM(periodKeyB64, sharedKey)\non-chain:   hex(nonce[16] + iv[12] + ct)\n\nSubscriber unwraps:\n  nonce      = wrappedKey[0:16]\n  sharedKey  = SHA-256(myEciesPrivHex + ':kbgrant:' + nonce_hex)\n  periodKeyB64 = AES-GCM-decrypt(wrappedKey[28:], sharedKey)\n```\n\n> **Phase 2**: full secp256k1 ECDH — the subscriber only shares their public key.\n\n---\n\n## 4. Anchors\n\n```js\nkbGlobalAnchor()         = addressFromHashtag('#KB')\nkbAnchor(kbId)           = addressFromHashtag('#kb_' + kbId.slice(0,8))\nkbTopicAnchor(topicId)   = addressFromHashtag('#kbt_' + String(topicId).slice(0,8))\nkbMsgAnchor(kbId, ref)   // two-level sha256 XPUB: sha256('KBM:'+kbId+':'+ref) → 2^62 space\n```\n\n---\n\n## 5. Data structures\n\n### KB_ART (encrypted with periodKey) → JSON\n\n```json\n{\n  \"slug\": \"getting-started\",\n  \"title\": \"1. Entry into the Knowledge Base\",\n  \"summary\": \"...\",\n  \"body\": \"## Section\\n\\n[Markdown]\\n\\n[MSG:70961]\",\n  \"period\": \"2026_Q2\",\n  \"v\": 1,\n  \"ts\": 1748000000000\n}\n```\n\n### KB_MSG (encrypted with periodKey) → JSON\n\n```json\n{\n  \"topicId\": 32272,\n  \"topicTitle\": \"Antiparasite 💬 Discussion\",\n  \"type\": \"snap\",\n  \"period\": \"2026_Q2\",\n  \"msgs\": [\n    { \"id\": 70961, \"ts\": \"2025-01-12\", \"name\": \"Cat\",\n      \"r\": 8, \"tier\": \"high\", \"ct\": \"information\",\n      \"tags\": [\"parasite protocol\", \"spreadsheet\"],\n      \"text\": \"For those who need to systematize...\",\n      \"link\": \"https://t.me/c/1834539782/32272/70961\" }\n  ]\n}\n```\n\n### snap + delta pattern\n\n```\nSnapshot: KB_MSG|...|2026_Q2|snap|<enc>    ← full topic slice\nDelta:    KB_MSG|...|2026_Q2|delta|<enc>   ← new messages\n\nModule: latest snap + all deltas after it → merge by id → dedupe\nWorks across all available periods simultaneously\nConsolidation at ≥20 deltas: Admin → new snap TX\n```\n\n---\n\n## 6. UMS Real-time\n\n**Channel:** `board:kb_<kbId>`\n\n| Event | Payload |\n|---------|---------|\n| `KB_CMT_NEW` | `{commentId, ref, text, authorAddr, parentId, ts}` |\n| `KB_REACT`   | `{reactId, ref, emoji, authorAddr, ts}` |\n| `KB_ART_UPDATE` | `{slug, period}` — invalidates the article cache |\n\nPattern: UMS fast path (< 1s) + outbox TX for permanent recording.\nReactions: UMS-only (ephemeral) + an optional KB_REACT TX.\n\n---\n\n## 7. Admin Panel\n\n| Tab | Actions |\n|---------|----------|\n| Overview | KB status, active period, list of unlocked periods |\n| Subscribers | EK_GRANT history by period, Revoke |\n| Requests | Incoming KB_SUB, Grant Access (period selection) |\n| Price | KB_META TX, manual Grant |\n| Publish | Markdown editor + article and period selection |\n| **Rotate** | Change period, Re-grant to all active subscribers |\n\n### Rotate flow (Admin → Rotate tab)\n\n```\n1. Enter the new period (e.g. '2026_Q3') → [Rotate → publish KB_META]\n2. A new KB_META is published with currentPeriod=2026_Q3\n3. New content (Publish tab) → select period 2026_Q3 → published with the Q3 key\n4. [Re-grant all N subscribers] → a new EK_GRANT with period Q3 for each\n5. Subscribers automatically get the Q3 key from EK_GRANT on their next load\n```\n\n---\n\n## 8. Deep links\n\n```\n/v3/kb                   → DEFAULT_KB_ID\n/v3/kb/<kbId>            → a specific KB (Articles tab)\n/v3/kb/<kbId>/<ref>      → Discuss → thread for ref\n/e/<txid>                → KB_CMT → discuss thread; KB_META → kb module\n```\n\n---\n\n## 9. localStorage\n\n| Key | Contents |\n|------|-----------|\n| `bc_kb_key_<kbId>_<period>` | AES period key (base64) — one per period |\n\n---\n\n## 10. Deployment\n\n```bash\n# Dry-run:\nnode broadcast-kb-deploy.mjs\n\n# Deploy the current quarter:\nBROADCAST=1 node broadcast-kb-deploy.mjs\n\n# Specific period (rotation):\nBROADCAST=1 PERIOD=2026_Q3 node broadcast-kb-deploy.mjs\n\n# Single article:\nBROADCAST=1 ARTICLE=getting-started node broadcast-kb-deploy.mjs\n```\n\nDeploys: KB_META + KB_CATALOG + 13 KB_ART (~15 TXs, ~1500 sat + fees).\n\nAdding to v3-shell: `broadcast-patch-v3-shell.mjs` already includes `v3-kb` in PATCH_MODULES.\n\n---\n\n## 11. Source data\n\n| File | Description |\n|------|-----------|\n| `antipar/exports/topic_translations.json` | 13 EN articles (162 KB, ready) |\n| `antipar/exports/vladimir_all_topics_sanitized.json` | 2,553 curated messages |\n| `antipar/exports/message_classifications.sqlite3` | ~2,553 classified + EN translation |\n| `antipar/classify_curated_remaining.py` | Standalone classifier (already run) |\n\n---\n\n*Last updated: 2026-05-31 — v1.1.0: period-key rotation added*\n"},
    mount, unmount,
  };

  let _root = null, _ctx = null;

  const bc       = () => _ctx?.bitclaw;
  const myAddr   = () => bc()?.identity?.getAddress?.() || bc()?.wallet?.getAddress?.() || '';
  const myWif    = () => bc()?.wallet?.getWif?.() || null;
  const isOwner  = () => !!(S.meta?.ownerAddr && myAddr() && myAddr() === S.meta.ownerAddr);
  // A kbId with no KB_META on chain yet has no owner — anyone with a wallet
  // connected can claim it via the Admin tab's "Initialize KB" button (first
  // publish wins). Without this, a brand-new kbId had NO path to ever reach
  // the Admin tab (isOwner() requires S.meta, but only Admin can publish it).
  const canAdmin = () => isOwner() || (S.metaLoaded && !S.meta && !!myAddr());
  const isSub    = () => S.subStatus === 'subscribed' || isOwner();
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  const esc      = s  => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const uid      = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const ago      = ms => { const s = Math.floor((Date.now() - ms) / 1000); if (s < 60) return s + 's'; if (s < 3600) return Math.floor(s / 60) + 'm'; if (s < 86400) return Math.floor(s / 3600) + 'h'; return Math.floor(s / 86400) + 'd'; };
  const trimAddr = a  => { const s = String(a || ''); return s.length > 16 ? s.slice(0, 8) + '…' + s.slice(-5) : s; };

  // Non-blocking replacement for native alert(): anchored inside #v3 so
  // var(--c-*) resolves, auto-dismisses like a toast. Same call-site
  // ergonomics as alert() (fire-and-forget, no return value used).
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('v3kb-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'v3kb-toast-box';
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

  // Non-blocking replacement for native confirm(): Promise-based modal
  // anchored inside #v3 so var(--c-*) resolves, styled to this module's own
  // dark palette. Resolves true/false, same contract as native confirm() so
  // call sites just need `await`.
  function _confirmAsync(msg) {
    return new Promise(resolve => {
      try {
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;';
        const card = document.createElement('div');
        card.style.cssText = 'max-width:440px;width:90%;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:16px;box-shadow:0 8px 32px rgba(0,0,0,.5);';
        const msgEl = document.createElement('div');
        msgEl.style.cssText = 'color:var(--c-text,#e6edf3);font-size:13px;white-space:pre-wrap;word-break:break-word;line-height:1.5;';
        msgEl.textContent = String(msg ?? '');
        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;gap:8px;margin-top:14px;justify-content:flex-end;';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.style.cssText = 'background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:6px 14px;font-size:12px;cursor:pointer;';
        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.textContent = 'OK';
        okBtn.style.cssText = 'background:var(--c-accent,#58a6ff);border:1px solid var(--c-accent,#58a6ff);color:#000;border-radius:6px;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer;';
        btnRow.appendChild(cancelBtn);
        btnRow.appendChild(okBtn);
        card.appendChild(msgEl);
        card.appendChild(btnRow);
        overlay.appendChild(card);
        root.appendChild(overlay);
        let settled = false;
        const done = (val) => {
          if (settled) return;
          settled = true;
          document.removeEventListener('keydown', keyHandler);
          overlay.remove();
          resolve(val);
        };
        const keyHandler = (e) => {
          if (e.key === 'Escape') done(false);
          else if (e.key === 'Enter') done(true);
        };
        okBtn.addEventListener('click', () => done(true));
        cancelBtn.addEventListener('click', () => done(false));
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(false); });
        document.addEventListener('keydown', keyHandler);
        setTimeout(() => okBtn.focus(), 0);
      } catch { resolve(false); }
    });
  }

  /* ─── Crypto helpers ──────────────────────────────────────────────────── */
  async function aesGenKey() {
    const k = await crypto.subtle.generateKey({ name:'AES-GCM', length:256 }, true, ['encrypt','decrypt']);
    const raw = await crypto.subtle.exportKey('raw', k);
    return btoa(String.fromCharCode(...new Uint8Array(raw)));
  }
  async function aesEncrypt(text, keyB64) {
    const raw = Uint8Array.from(atob(keyB64), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', raw, { name:'AES-GCM' }, false, ['encrypt']);
    const iv  = crypto.getRandomValues(new Uint8Array(12));
    const ct  = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, key, new TextEncoder().encode(text));
    return btoa(String.fromCharCode(...iv)) + ':' + btoa(String.fromCharCode(...new Uint8Array(ct)));
  }
  async function aesDecrypt(enc, keyB64) {
    const [ivB64, ctB64] = String(enc || '').split(':');
    if (!ivB64 || !ctB64) throw new Error('invalid enc');
    const raw = Uint8Array.from(atob(keyB64), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', raw, { name:'AES-GCM' }, false, ['decrypt']);
    const iv  = Uint8Array.from(atob(ivB64), c => c.charCodeAt(0));
    const ct  = Uint8Array.from(atob(ctB64), c => c.charCodeAt(0));
    const pt  = await crypto.subtle.decrypt({ name:'AES-GCM', iv }, key, ct);
    return new TextDecoder().decode(pt);
  }
  // ECIES-lite: AES-GCM key = SHA-256(recipientPrivHex + ':kbgrant:' + nonce)
  // recipientPrivHex = deriveChildKey(wif, ':ecies_v1').privHex (secp256k1-compatible)
  // wrappedHex on-chain = hex(nonce[16] + iv[12] + ct)
  async function eciesWrap(masterKeyB64, recipientPrivHex) {
    const nonce = crypto.getRandomValues(new Uint8Array(16));
    const sharedSeed = new TextEncoder().encode(recipientPrivHex + ':kbgrant:' + Array.from(nonce).map(b=>b.toString(16).padStart(2,'0')).join(''));
    const sharedHash = await crypto.subtle.digest('SHA-256', sharedSeed);
    const aesKey = await crypto.subtle.importKey('raw', sharedHash, { name:'AES-GCM' }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, aesKey, new TextEncoder().encode(masterKeyB64));
    const out = new Uint8Array(16 + 12 + ct.byteLength);
    out.set(nonce, 0); out.set(iv, 16); out.set(new Uint8Array(ct), 28);
    return Array.from(out).map(b=>b.toString(16).padStart(2,'0')).join('');
  }
  async function eciesUnwrap(wrappedHex, recipientPrivHex) {
    const bytes = hexToBytes(wrappedHex);
    const nonce = bytes.slice(0, 16);
    const iv    = bytes.slice(16, 28);
    const ct    = bytes.slice(28);
    const sharedSeed = new TextEncoder().encode(recipientPrivHex + ':kbgrant:' + Array.from(nonce).map(b=>b.toString(16).padStart(2,'0')).join(''));
    const sharedHash = await crypto.subtle.digest('SHA-256', sharedSeed);
    const aesKey = await crypto.subtle.importKey('raw', sharedHash, { name:'AES-GCM' }, false, ['decrypt']);
    const pt = await crypto.subtle.decrypt({ name:'AES-GCM', iv }, aesKey, ct);
    return new TextDecoder().decode(pt);
  }
  async function sha256hex(str) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str || '')));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  function textToHex(s) { return Array.from(new TextEncoder().encode(String(s ?? ''))).map(b => b.toString(16).padStart(2,'0')).join(''); }
  function hexToText(h) { try { const c = String(h||'').replace(/[^0-9a-f]/gi,''); if (!c||c.length%2) return ''; return new TextDecoder().decode(new Uint8Array(c.match(/../g).map(x=>parseInt(x,16)))); } catch { return ''; } }
  function hexToBytes(h) { const c = String(h||'').replace(/[^0-9a-f]/gi,''); const r = []; for (let i=0;i<c.length;i+=2) r.push(parseInt(c.slice(i,i+2),16)); return new Uint8Array(r); }

  /* ─── Anchors ──────────────────────────────────────────────────────────── */
  function kbAnchor(kbId) {
    return bc()?.util?.addressFromHashtag?.('#kb_' + String(kbId).slice(0, 8)) || '';
  }
  function kbGlobalAnchor() {
    return bc()?.util?.addressFromHashtag?.('#KB') || '';
  }
  async function kbMsgAnchor(ref) {
    // Two-level sha256 XPUB derivation (method B — no collisions)
    const h = await sha256hex('KBM:' + S.kbId + ':' + ref);
    const XPUB = 'xpub6Cw7jWk62shLevzzz8TeVjvBVpHAPVdBt3Zsgn7QFxo4KkMJCToN1U4b4ZbfLmYxuZsQXi6HwtniC9xBssopF8AWJu5g49fNhnu7GrPpLxj';
    try {
      const idx1 = (parseInt(h.slice(0, 8), 16) & 0x7fffffff) >>> 0;
      const idx2 = (parseInt(h.slice(8, 16), 16) & 0x7fffffff) >>> 0;
      const sdk  = bc()?.util?.sdk;
      if (!sdk) return bc()?.util?.addressFromHashtag?.('#kbm_' + h.slice(0, 12)) || '';
      const root = sdk.HDPublicKey.fromString(XPUB);
      return root.deriveChild(idx1).deriveChild(idx2).publicKey.toAddress().toString();
    } catch {
      // Fallback: hashtag anchor (acceptable for dev)
      return bc()?.util?.addressFromHashtag?.('#kbm_' + h.slice(0, 12)) || '';
    }
  }

  /* ─── Key management (period-keyed) ──────────────────────────────────── */
  function _getStoredKey(period)  { try { return localStorage.getItem(storedKeyK(S.kbId, period)) || null; } catch { return null; } }
  function _setStoredKey(period, k) { try { localStorage.setItem(storedKeyK(S.kbId, period), k); S.periodKeys[period] = k; } catch {} }
  function _clearStoredKey(period) { try { localStorage.removeItem(storedKeyK(S.kbId, period)); delete S.periodKeys[period]; } catch {} }

  // Load all stored period keys from localStorage into S.periodKeys
  function _loadAllStoredKeys() {
    try {
      const prefix = storedKeyK(S.kbId, '');
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith(prefix)) {
          const period = k.slice(prefix.length);
          S.periodKeys[period] = localStorage.getItem(k);
        }
      }
    } catch {}
  }

  // Derive period key from WIF — same formula as deploy script:
  // SHA-256(wif + ':kb_<kbId>:period:<period>') → 32 bytes → base64
  async function _derivePeriodKey(period) {
    const wif = myWif();
    if (!wif) return null;
    const k = await bc()?.v2keys?.deriveChildKey?.(wif, ':kb_' + S.kbId + ':period:' + period);
    if (!k?.privHex) return null;
    const raw = hexToBytes(k.privHex);
    return btoa(String.fromCharCode(...raw));
  }

  // Owner: ensure period key is derived and cached
  async function _ensurePeriodKey(period) {
    if (S.periodKeys[period]) return S.periodKeys[period];
    const stored = _getStoredKey(period);
    if (stored) { S.periodKeys[period] = stored; return stored; }
    if (!isOwner()) return null;
    const key = await _derivePeriodKey(period);
    if (key) _setStoredKey(period, key);
    return key;
  }

  // Pick the right key for decrypting a record with given periodId
  async function _keyForPeriod(period) {
    if (S.periodKeys[period]) return S.periodKeys[period];
    return _getStoredKey(period) || null;
  }

  async function _checkSubscription() {
    S.subStatus = 'checking'; _renderHeader();
    const addr = myAddr();
    if (!addr) { S.subStatus = 'none'; _renderHeader(); return; }

    // Load any period keys already in localStorage
    _loadAllStoredKeys();

    // Owner: derive current period key directly
    if (isOwner()) {
      const period = S.activePeriod || currentPeriod();
      const key = await _ensurePeriodKey(period);
      S.subKey = key;
      S.subStatus = key ? 'subscribed' : 'none';
      _renderHeader(); return;
    }

    // Subscriber: check localStorage cache for any period key
    if (Object.keys(S.periodKeys).length > 0) {
      // Use the key for the active period if available, else any key
      const period = S.activePeriod || currentPeriod();
      S.subKey = S.periodKeys[period] || Object.values(S.periodKeys)[0] || null;
      S.subStatus = S.subKey ? 'subscribed' : 'none';
      _renderHeader(); return;
    }

    // Scan chain for EK_GRANT addressed to our address
    // scope format: 'kb_<kbId>_<period>'  e.g. 'kb_shk_v1_2026_Q2'
    try {
      const hist = await bc()?.v2data?.fetchHistory?.(addr, { zeroConf: true });
      if (!hist) { S.subStatus = 'none'; _renderHeader(); return; }
      const now = Date.now();
      let found = false;
      for (const item of hist) {
        const raw = item.op_return || item.data || '';
        const p = String(raw).split('|');
        if (p[0] !== 'EK_GRANT') continue;
        const scope = p[2] || '';
        // Match 'kb_<kbId>_<period>' — period is last segment
        if (!scope.startsWith('kb_' + S.kbId + '_')) continue;
        const expiry = Number(p[4] || 0);
        if (expiry && expiry < now) continue;
        const wrappedHex = p[6] || '';
        if (!wrappedHex) continue;

        const wif = myWif();
        if (!wif) break;
        const eciesKey = await bc()?.v2keys?.deriveChildKey?.(wif, ':ecies_v1');
        if (!eciesKey?.privHex) break;
        const periodKey = await eciesUnwrap(wrappedHex, eciesKey.privHex).catch(() => null);
        if (!periodKey) continue;

        // Extract period from scope: 'kb_shk_v1_2026_Q2' → '2026_Q2'
        const period = scope.slice(('kb_' + S.kbId + '_').length);
        _setStoredKey(period, periodKey);
        found = true;
      }
      if (found) {
        const activePeriod = S.activePeriod || currentPeriod();
        S.subKey = S.periodKeys[activePeriod] || Object.values(S.periodKeys)[0] || null;
        S.subStatus = S.subKey ? 'subscribed' : 'none';
      } else {
        S.subStatus = 'none';
      }
    } catch {}
    _renderHeader();
  }

  /* ─── mount / unmount ─────────────────────────────────────────────────── */
  function mount(container, ctx) {
    _root = container; _ctx = ctx;
    const [kbId, ref] = ctx.params || [];
    if (kbId) S.kbId = kbId;
    if (ref)  { S.activeRef = ref; S.tab = 'discuss'; }

    _injectCSS();
    _render();
    _boot();
  }

  function unmount() {
    _teardownWs();
    window.removeEventListener('bc:wallet:updated', _onWalletUpdate);
    _root = null; _ctx = null;
  }

  function _onWalletUpdate() { _boot(); }

  async function _boot() {
    window.removeEventListener('bc:wallet:updated', _onWalletUpdate);
    window.addEventListener('bc:wallet:updated', _onWalletUpdate);
    await _loadMeta();
    await _checkSubscription();
    _setupWs();
    if (S.tab === 'articles' && S.activeSlug) _loadArticle(S.activeSlug);
    if (S.tab === 'discuss'  && S.activeRef)  _loadComments(S.activeRef);
  }

  /* ─── Data loading ────────────────────────────────────────────────────── */
  async function _loadMeta() {
    // Try Hetzner snapshot first (fast, no chain fetch needed)
    try {
      const snap = await bc()?.v2data?.fetchSnapshot?.('kb');
      if (snap?.kbs?.[S.kbId]) {
        const m = snap.kbs[S.kbId].meta;
        if (m?.ownerAddr) {
          S.meta = { kbId: S.kbId, ownerAddr: m.ownerAddr, priceSats: Number(m.priceSats || 0),
            title: m.title || 'Knowledge Base', desc: m.desc || '',
            eciesPub: m.eciesPub || '', currentPeriod: m.currentPeriod || currentPeriod() };
          S.activePeriod = S.meta.currentPeriod;
          if (snap.kbs[S.kbId].catalog?.length) S.catalog = snap.kbs[S.kbId].catalog;
          S.metaLoaded = true;
          _render();
          return;
        }
      }
    } catch {}
    // Fallback: scan #KB anchor, fetch each TX to read OP_RETURN
    const anchor = kbGlobalAnchor();
    if (!anchor) { S.metaLoaded = true; _render(); return; }
    try {
      const hist = await bc()?.v2data?.fetchHistory?.(anchor, { zeroConf: true });
      if (!hist?.length) { S.metaLoaded = true; _render(); return; }
      // Ownership is locked to whichever KB_META for this kbId is seen FIRST
      // in chain order (fetchHistory returns oldest-first; zeroConf-merged
      // mempool entries land at the tail — see core.js's fetchHistory) — NOT
      // by the record's own `ts` field. `ts` is fully attacker-controlled
      // (just Date.now() at broadcast time), so "highest ts wins" let anyone
      // take over an EXISTING KB's ownerAddr by broadcasting one KB_META
      // with a large fake timestamp. Mirrors the same fix in
      // indexers/kb/kb_indexer.mjs (the primary/fast read path via
      // fetchSnapshot above) — kept in sync so a squat attempt is rejected
      // regardless of which path a given reader takes.
      let ownerMeta = null, latestMeta = null, latestTs = 0;
      for (const item of hist) {
        // fetchHistory returns {tx_hash, height} — need full TX for OP_RETURN
        let raw = item.op_return || item.data || '';
        if (!raw) {
          const txid = item.tx_hash || item.txid;
          if (!txid) continue;
          const tx = await bc()?.v2data?.fetchTx?.(txid).catch(() => null);
          raw = bc()?.v2data?._decodeOpReturn?.(tx) || '';
        }
        const p = String(raw).split('|');
        if (p[0] === 'KB_META' && p[1] === S.kbId) {
          if (!ownerMeta) ownerMeta = p; // first one seen — the canonical owner, permanently
          if (p[2] === ownerMeta[2]) {
            const ts = Number(p[8] || item.time || 0);
            if (ts >= latestTs) { latestTs = ts; latestMeta = p; }
          } // else: KB_META from a different address for an already-owned kbId — ignored (anti-squat)
        }
        if (p[0] === 'KB_CATALOG' && p[1] === S.kbId && p[2] === 'en' && !S.catalog.length) {
          try { S.catalog = JSON.parse(atob(p[3])); } catch {}
        }
      }
      if (latestMeta) {
        const [,, ownerAddr, priceSats, titleHex, descHex, eciesPub, metaPeriod] = latestMeta;
        S.meta = { kbId: S.kbId, ownerAddr, priceSats: Number(priceSats || 0),
          title: hexToText(titleHex) || 'Knowledge Base', desc: hexToText(descHex) || '',
          eciesPub: eciesPub || '', currentPeriod: metaPeriod || currentPeriod() };
        S.activePeriod = S.meta.currentPeriod;
      }
    } catch (e) { S.error = 'Failed to load KB meta: ' + e.message; }
    S.metaLoaded = true;
    _render();
  }

  // Parse OP_RETURN string from raw TX hex (no SDK needed)
  function _opRetFromHex(hex) {
    if (!hex || hex.length < 20) return '';
    try {
      const bytes = new Uint8Array(hex.length / 2);
      for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i*2, i*2+2), 16);
      const text = new TextDecoder('utf-8', {fatal:false}).decode(bytes);
      const idx = text.search(/KB_[A-Z_]+\|/);
      if (idx < 0) return '';
      return text.slice(idx).split(/[\x00-\x1F]/)[0];
    } catch { return ''; }
  }

  // Bulk fetch TX hexes via CF proxy (POST /api/woc?path=/txs/hex)
  // Returns { txid → opReturnString }
  async function _bulkFetchOpRet(txids) {
    if (!txids?.length) return {};
    try {
      const resp = await fetch((bc()?.net?.apiOrigin || '') + '/api/woc?path=/txs/hex', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({txids}),
      });
      if (!resp.ok) return {};
      const items = await resp.json();
      const map = {};
      for (const item of (items || [])) {
        if (item.txid && item.hex) map[item.txid] = _opRetFromHex(item.hex);
      }
      return map;
    } catch { return {}; }
  }

  // fetchHistory returns {tx_hash, height} — no op_return. This resolves the
  // record text for each row.
  //
  // ⚠ 2026-07-27 (docs/plans/anchor-scan-scaling-audit.md) — this was
  // `Promise.all(hist.map(fetchTx))` over the ENTIRE anchor history: one real
  // WOC request per record ever written to the anchor, all fired at once,
  // from six different call sites (article chunks, topic messages, comments,
  // reactions). Same class of bug as wf-invite's "My Processes" 66-request
  // storm, but without even a slice to bound it — and it got quietly worse
  // when fetchHistory moved to real pagination (_fetchConfirmedHistoryPaginated,
  // up to 20×1000 rows, where the old legacy endpoint silently capped at ~100).
  // Now: newest-N window, then this module's OWN bulk endpoint (the same
  // _bulkFetchOpRet the snapshot fast-path above already uses — 1 POST per 100
  // txids instead of 1 GET per txid), with per-tx fetches surviving only as a
  // small bounded last resort for whatever the bulk call couldn't answer.
  const _HIST_TAIL_MAX  = 400; // newest records of an anchor to consider
  const _BULK_CHUNK     = 100; // txids per /txs/hex POST
  const _SINGLE_MAX     = 40;  // per-tx fallbacks allowed when bulk comes back empty
  const _SINGLE_PARALLEL = 4;
  async function _historyWithData(anchor, limit = _HIST_TAIL_MAX) {
    const hist = await bc()?.v2data?.fetchHistory?.(anchor, { zeroConf: true }).catch(() => []) || [];
    if (!hist.length) return [];
    // fetchHistory is ascending-by-height → the TAIL is the recent end.
    // Order within the window is left ascending: every consumer here either
    // re-sorts (topic messages, comments) or is order-independent (article
    // chunks keyed by index, reaction counts).
    const rows = hist.slice(-limit);
    const need = rows.filter(r => !(r.op_return || r.data))
      .map(r => r.tx_hash || r.txid).filter(Boolean);
    const map = {};
    for (let i = 0; i < need.length; i += _BULK_CHUNK) {
      Object.assign(map, await _bulkFetchOpRet(need.slice(i, i + _BULK_CHUNK)));
    }
    const out = rows.map(item => {
      const txid = item.tx_hash || item.txid || '';
      // `txid` was never set on these rows before (fetchHistory calls it
      // tx_hash), so _loadComments' `txid: item.txid` was always undefined.
      return { ...item, tx_hash: txid, txid, op_return: item.op_return || item.data || map[txid] || '', time: item.time || 0 };
    });
    // Bulk endpoint down/incomplete → resolve the newest few individually
    // rather than the whole window: degrade the view, never the tab.
    const missing = out.filter(r => !r.op_return && r.txid).slice(-_SINGLE_MAX);
    for (let i = 0; i < missing.length; i += _SINGLE_PARALLEL) {
      await Promise.all(missing.slice(i, i + _SINGLE_PARALLEL).map(async row => {
        const tx = await bc()?.v2data?.fetchTx?.(row.txid).catch(() => null);
        if (!tx) return;
        row.op_return = bc()?.v2data?._decodeOpReturn?.(tx) || '';
        row.time = row.time || tx.time || 0;
      }));
    }
    return out;
  }

  // Shared KB snapshot cache — invalidated by KB_ART_UPDATE / KB_TOPIC_UPDATE events
  let _kbSnapCache = null;
  let _kbSnapTs = 0;
  const KB_SNAP_TTL = 5 * 60 * 1000; // 5 min max age
  async function _getKbSnap() {
    if (_kbSnapCache && (Date.now() - _kbSnapTs) < KB_SNAP_TTL) return _kbSnapCache;
    _kbSnapCache = await bc()?.v2data?.fetchSnapshot?.('kb').catch(() => null);
    _kbSnapTs = Date.now();
    return _kbSnapCache;
  }
  function _invalidateKbSnap() { _kbSnapCache = null; }

  async function _loadArticle(slug) {
    if (S.artLoading.has(slug)) return;
    S.artLoading.add(slug);
    _renderBody();

    // No key needed upfront — article record carries its own periodId
    const anchor = kbAnchor(S.kbId);
    if (!anchor) { S.artLoading.delete(slug); return; }

    try {
      // Fast path: use snapshot txids + bulk fetch (1-2 requests instead of 50+)
      let hist;
      const snap = await _getKbSnap();
      const snapTxids = snap?.kbs?.[S.kbId]?.artTxids?.[slug];
      if (snapTxids?.length) {
        const opRetMap = await _bulkFetchOpRet(snapTxids.filter(Boolean));
        hist = snapTxids.map((txid, i) => ({ tx_hash: txid, op_return: opRetMap[txid] || '', time: 0 }))
          .filter(i => i.op_return);
        if (!hist.length) hist = await _historyWithData(anchor); // fallback if bulk missed
      } else {
        hist = await _historyWithData(anchor);
      }
      if (!hist?.length) throw new Error('empty history');

      // KB_ART|kbId|slug|periodId|chunkIdx|total|<enc>
      // Group by periodId; prefer activePeriod, fall back to any period we have a key for
      const byPeriod = {};
      for (const item of hist) {
        const raw = item.op_return || item.data || '';
        const p = String(raw).split('|');
        if (p[0] !== 'KB_ART' || p[1] !== S.kbId || p[2] !== slug) continue;
        const [,,,periodId, chunkIdx, total, enc] = p;
        if (!byPeriod[periodId]) byPeriod[periodId] = { total: Number(total), chunks: {} };
        byPeriod[periodId].chunks[Number(chunkIdx)] = enc || '';
        byPeriod[periodId].total = Number(total);
      }

      // Pick best period: activePeriod first, then any with a stored key
      const period = [S.activePeriod, ...Object.keys(S.periodKeys)]
        .find(pd => pd && byPeriod[pd] && S.periodKeys[pd]);

      if (!period) {
        // Owner can derive on-the-fly even without cached key
        const ownerKey = isOwner() ? await _ensurePeriodKey(S.activePeriod || currentPeriod()) : null;
        if (!ownerKey) throw new Error('no_key');
        // re-run with owner key now in S.periodKeys
      }

      const pData = byPeriod[period || Object.keys(byPeriod)[0]];
      const usedPeriod = period || Object.keys(byPeriod)[0];
      const key = S.periodKeys[usedPeriod] || await _ensurePeriodKey(usedPeriod);
      if (!key) throw new Error('no_key');

      if (!pData?.total || Object.keys(pData.chunks).length < pData.total) throw new Error('incomplete');
      const enc = Array.from({ length: pData.total }, (_, i) => pData.chunks[i] || '').join('');
      const plaintext = await aesDecrypt(enc, key);
      S.articles[slug] = JSON.parse(plaintext);
      _indexArticle(S.articles[slug]).catch(() => {}); // IDB index for search
    } catch (e) {
      // Fallback: no chain data yet — show placeholder
      const cat = S.catalog.find(c => c.slug === slug);
      if (cat) S.articles[slug] = { slug, title: cat.title, summary: cat.summary, body: '_not_yet_published_' };
    }
    S.artLoading.delete(slug);
    _renderBody();
  }

  async function _loadTopicMsgs(topicId) {
    if (S.topicLoad.has(topicId)) return;
    S.topicLoad.add(topicId);
    const key = S.subKey || (isOwner() ? await _ensureOwnerKey() : null);
    if (!key) { S.topicLoad.delete(topicId); return; }

    const anchor = bc()?.util?.addressFromHashtag?.('#kbt_' + String(topicId).slice(0, 8));
    if (!anchor) { S.topicLoad.delete(topicId); return; }

    try {
      // Fast path: snapshot txids → bulk fetch
      let hist;
      const snap = await _getKbSnap();
      const snapTxids = snap?.kbs?.[S.kbId]?.topicTxids?.[String(topicId)];
      if (snapTxids?.length) {
        const opRetMap = await _bulkFetchOpRet(snapTxids);
        hist = snapTxids.map(txid => ({ tx_hash: txid, op_return: opRetMap[txid] || '', time: 0 }))
          .filter(i => i.op_return);
        if (!hist.length) hist = await _historyWithData(anchor);
      } else {
        hist = await _historyWithData(anchor);
      }
      if (!hist?.length) throw new Error('empty');
      // Merge across all periods we have keys for
      const msgs = {};
      const sortedHist = [...hist].sort((a,b) => a.time - b.time);
      // Per-period: snap + deltas after snap
      const byPeriod = {};
      for (const item of sortedHist) {
        const rec = _parseKbMsg(item);
        if (!rec || rec.topicId !== String(topicId)) continue;
        const pid = rec.periodId;
        if (!byPeriod[pid]) byPeriod[pid] = [];
        byPeriod[pid].push({ ...rec, time: item.time });
      }
      for (const [pid, items] of Object.entries(byPeriod)) {
        const pKey = S.periodKeys[pid] || await _ensurePeriodKey(pid);
        if (!pKey) continue; // no key for this period → skip
        const snaps = items.filter(i => i.mode === 'snap').sort((a,b) => b.time - a.time);
        const baseTs = snaps[0]?.time || 0;
        const relevant = items.filter(i => i.mode === 'snap' ? i.time === baseTs : i.time > baseTs);
        for (const rec of relevant) {
          const plain = await aesDecrypt(rec.enc, pKey).catch(() => null);
          if (!plain) continue;
          const batch = JSON.parse(plain);
          const list  = Array.isArray(batch.msgs) ? batch.msgs : (Array.isArray(batch) ? batch : []);
          for (const m of list) if (m.id) msgs[m.id] = m;
        }
      }
      const sortedMsgs = Object.values(msgs).sort((a,b) => (b.r||0) - (a.r||0));
      S.topicMsgs[topicId] = sortedMsgs;
      // IDB index for search
      _indexMsgs(sortedMsgs, topicId, sortedMsgs[0]?.topicTitle).catch(() => {});
    } catch {}
    S.topicLoad.delete(topicId);
    _renderBody();
  }
  function _parseKbMsg(item) {
    // KB_MSG|kbId|topicId|periodId|mode|<enc>
    const p = String(item.op_return || item.data || '').split('|');
    if (p[0] !== 'KB_MSG' || p[1] !== S.kbId) return null;
    return { topicId: p[2], periodId: p[3], mode: p[4], enc: p[5] || '' };
  }

  async function _loadComments(ref) {
    const anchor = await kbMsgAnchor(ref);
    if (!anchor) return;
    try {
      const hist = await _historyWithData(anchor);
      if (!hist?.length) return;
      const cmts = [];
      for (const item of hist) {
        const raw = item.op_return || item.data || '';
        const p = String(raw).split('|');
        if (p[0] !== 'KB_CMT' || p[2] !== S.kbId) continue;
        cmts.push({
          id: p[1], ref: p[3], parentId: p[4],
          authorAddr: p[5], text: hexToText(p[6]),
          ts: Number(p[7] || item.time),
          txid: item.txid,
        });
      }
      cmts.sort((a,b) => a.ts - b.ts);
      const liveOnly = (S.comments[ref] || []).filter(c => c.live && !cmts.find(x => x.id === c.id));
      S.comments[ref] = [...cmts, ...liveOnly];
      _renderBody();
    } catch {}
  }

  async function _loadReactions(ref) {
    const anchor = await kbMsgAnchor(ref);
    if (!anchor) return;
    try {
      const hist = await _historyWithData(anchor);
      if (!hist?.length) return;
      const counts = {};
      const mine   = new Set();
      const addr   = myAddr();
      for (const item of hist) {
        const p = String(item.op_return || item.data || '').split('|');
        if (p[0] !== 'KB_REACT' || p[2] !== S.kbId) continue;
        const emoji = p[5];
        counts[emoji] = (counts[emoji] || 0) + 1;
        if (p[4] === addr) mine.add(emoji);
      }
      S.reactions[ref]   = counts;
      S.myReactions[ref] = mine;
      _renderBody();
    } catch {}
  }

  async function _loadSubscribers() {
    // Admin: find all EK_GRANT for kb_<kbId> from our address
    const addr = myAddr();
    if (!addr) return;
    try {
      const hist = await bc()?.v2data?.fetchHistory?.(addr, { zeroConf: true });
      if (!hist) return;
      const now = Date.now();
      const subs = [];
      const seen = new Set();
      for (const item of hist) {
        const p = String(item.op_return || item.data || '').split('|');
        if (p[0] !== 'EK_GRANT' || p[2] !== 'kb_' + S.kbId) continue;
        const subAddr = p[3];
        if (seen.has(subAddr)) continue;
        seen.add(subAddr);
        subs.push({ addr: subAddr, expiry: Number(p[4]||0), txid: item.txid, active: !p[4] || Number(p[4]) > now });
      }
      // Check EK_REVOKE
      for (const item of hist) {
        const p = String(item.op_return || item.data || '').split('|');
        if (p[0] !== 'EK_REVOKE' || p[2] !== 'kb_' + S.kbId) continue;
        const sub = subs.find(s => s.addr === p[3]);
        if (sub) sub.active = false;
      }
      S.subscribers = subs;
      _renderBody();
    } catch {}
  }

  async function _loadSubRequests() {
    const anchor = kbAnchor(S.kbId);
    if (!anchor) return;
    try {
      const hist = await bc()?.v2data?.fetchHistory?.(anchor, { zeroConf: true });
      if (!hist) return;
      const seen = new Set();
      const reqs = [];
      for (const item of (hist||[])) {
        // fetchHistory only returns {tx_hash, height} — no op_return/data
        // field — need the full TX to read the OP_RETURN (same pattern as
        // _loadMeta above; this fallback was previously missing here, so
        // KB_SUB requests never showed up via chain-history scan, only via
        // a live UMS delivery when both parties were online at once).
        let raw = item.op_return || item.data || '';
        if (!raw) {
          const txid = item.tx_hash || item.txid;
          if (!txid) continue;
          const tx = await bc()?.v2data?.fetchTx?.(txid).catch(() => null);
          raw = bc()?.v2data?._decodeOpReturn?.(tx) || '';
        }
        const p = String(raw).split('|');
        if (p[0] !== 'KB_SUB' || p[1] !== S.kbId) continue;
        if (seen.has(p[2])) continue;
        seen.add(p[2]);
        reqs.push({ addr: p[2], eciesPub: p[3], payTxid: p[4], ts: Number(p[5]||item.time) });
      }
      S.subRequests = reqs;
      _renderBody();
    } catch {}
  }

  /* ─── UMS WebSocket ────────────────────────────────────────────────────── */
  function _setupWs() {
    const ws = bc()?.ws;
    if (!ws) return;
    const chan = 'board:kb_' + S.kbId;
    S._wsChan   = chan;
    S.wsReady   = true;
    ws.sub([chan]);
    const handler = (msg) => {
      // UMS delivers messages wrapped in msg.payload (MSG type)
      // OR as direct typed messages from BC_EDIT dispatch
      const payload = msg?.payload || msg;
      if (!payload) return;
      const { type } = payload;
      if (type === 'KB_CMT_NEW')     _onWsCmt(payload);
      if (type === 'KB_REACT')       _onWsReact(payload);
      if (type === 'KB_ART_UPDATE')  _onWsArtUpdate(payload);   // new article TX mined
      if (type === 'KB_TOPIC_UPDATE') _onWsTopicUpdate(payload); // new topic TX mined
      if (type === 'KB_GRANT')       _checkIncomingGrant(payload);
      if (type === 'KB_SUB_REQ' && myAddr() === S.meta?.ownerAddr) _onSubRequest(payload);
    };
    ws.onMsg(handler);
    S._wsHandler = handler;
  }
  // Owner: received real-time subscription request via UMS — show notification
  function _onSubRequest(payload) {
    const { subscriberAddr, price, kbId, period } = payload;
    if (kbId !== S.kbId) return;
    S.subRequests = S.subRequests || [];
    const exists = S.subRequests.some(r => r.subscriberAddr === subscriberAddr);
    if (!exists) {
      S.subRequests.push({ ...payload, ts: Date.now(), live: true });
      _renderBody(); // refresh admin requests tab
    }
  }

  function _teardownWs() {
    const ws = bc()?.ws;
    if (!ws) return;
    if (S._wsHandler) { ws.offMsg(S._wsHandler); S._wsHandler = null; }
    if (S._wsChan)    { ws.unsub([S._wsChan]); S._wsChan = null; }
    S.wsReady = false;
  }
  function _onWsCmt(payload) {
    const { ref, commentId, text, authorAddr, ts } = payload;
    if (!ref) return;
    if (!S.comments[ref]) S.comments[ref] = [];
    const exists = S.comments[ref].some(c => c.id === commentId);
    if (!exists) {
      S.comments[ref].push({ id: commentId, ref, parentId: payload.parentId || '0',
        authorAddr, text, ts: ts || Date.now(), live: true });
      S.liveLog.unshift({ type:'cmt', ref, authorAddr, ts: Date.now() });
      _renderBody();
    }
  }
  function _onWsReact(payload) {
    const { ref, emoji, authorAddr } = payload;
    if (!ref || !emoji) return;
    if (!S.reactions[ref]) S.reactions[ref] = {};
    S.reactions[ref][emoji] = (S.reactions[ref][emoji] || 0) + 1;
    if (authorAddr === myAddr()) {
      if (!S.myReactions[ref]) S.myReactions[ref] = new Set();
      S.myReactions[ref].add(emoji);
    }
    S.liveLog.unshift({ type:'react', ref, emoji, ts: Date.now() });
    _renderBody();
  }
  function _onWsArtUpdate(payload) {
    const { slug } = payload;
    _invalidateKbSnap(); // new TX on chain → refetch snapshot txids
    if (slug && S.articles[slug]) delete S.articles[slug]; // invalidate article cache
    if (slug === S.activeSlug) _loadArticle(slug); // reload if currently open
  }

  function _onWsTopicUpdate(payload) {
    const { topicId } = payload;
    _invalidateKbSnap(); // new topic TX → snapshot txids changed
    if (topicId && S.topicMsgs[topicId]) {
      delete S.topicMsgs[topicId];
      S.topicLoad.delete(topicId);
    }
    // Reload if topic is currently open (tab = discuss, activeRef in that topic)
    _renderBody();
  }

  /* ─── Actions ─────────────────────────────────────────────────────────── */
  async function _doSubscribe() {
    const addr = myAddr();
    if (!addr) { _toast('Connect wallet to subscribe'); return; }
    const wif = myWif();
    if (!wif)  { _toast('WIF wallet required for subscription (used to decrypt content)'); return; }

    // eciesPub = subscriber's ECIES private key hex (shared with owner for key wrapping)
    // deriveChildKey(wif, ':ecies_v1') gives a deterministic secp256k1 keypair
    const eciesKey = await bc()?.v2keys?.deriveChildKey?.(wif, ':ecies_v1');
    if (!eciesKey?.privHex) { _toast('Could not derive ECIES key'); return; }
    const eciesPub = eciesKey.privHex;

    const price = S.meta?.priceSats || 0;
    const priceLbl = price > 0 ? ((price/1e8).toFixed(6) + ' BSV (' + price + ' sat)') : 'free';
    const ownerAddr = S.meta?.ownerAddr;
    const title = S.meta?.title || S.kbId;
    const period = S.meta?.currentPeriod || currentPeriod();

    if (price > 0 && !await _confirmAsync(`Subscribe to "${title}" for ${priceLbl}?\n\nThis will:\n1. Send a payment TX to the owner (${priceLbl})\n2. Broadcast KB_SUB with your ECIES pubkey\n3. Owner will grant EK_GRANT with encrypted period key\n\nYou keep access to already-downloaded content forever.`)) return;

    S.loading = 'Sending subscription request…';
    _render();

    try {
      const kbAnch = kbAnchor(S.kbId);
      const ts = Math.floor(Date.now() / 1000);

      if (price > 0 && ownerAddr) {
        // Step 1: Payment TX — prove willingness to pay
        // We send price sats to owner AND 1 sat to kbAnchor as proof-of-payment marker
        // The payTxid in KB_SUB will reference this TX so owner can verify on-chain
        const payDraftId = 'kb_pay_' + Date.now().toString(36);

        // Add payment draft (outbox will broadcast it)
        await bc()?.outbox?.addDraft?.({
          id: payDraftId,
          label: `KB Payment: ${price} sat → ${ownerAddr.slice(0,12)}…`,
          type: 'payout_intent',
          sats: price,
          meta: { to_addr: ownerAddr, amount_sats: price, purpose: 'kb_subscription', kb_id: S.kbId, period },
          // After payment broadcasts, KB_SUB will reference this draft
        });

        // Step 2: KB_SUB TX referencing the payment draft
        // Owner will verify the payment chain before issuing EK_GRANT
        await bc()?.outbox?.addDraft?.({
          record: `KB_SUB|${S.kbId}|${addr}|${eciesPub}|${payDraftId}|${ts}`,
          anchors: [kbAnch, ...(ownerAddr ? [ownerAddr] : [])],
          label: `Subscribe to KB: ${title}`,
          seqId: 'kb_sub_' + ts,
          seqStep: 2, seqTotal: 2,
          seqPrevId: payDraftId,
          meta: { kbId: S.kbId, period, subscriberAddr: addr, eciesPub: eciesPub.slice(0,16)+'…' },
        });

        S.loading = '';
        _toast([
          `Subscription requested for "${title}"`,
          `Period: ${period}`,
          `Payment: ${price} sat queued in Outbox`,
          '',
          'After broadcasting (Outbox → Send All):',
          '• Owner receives payment proof on-chain',
          '• Owner issues EK_GRANT with encrypted period key',
          '• Reload KB to check for granted access',
        ].join('\n'));
      } else {
        // Free KB: just send KB_SUB asking for access
        await bc()?.outbox?.addDraft?.({
          record: `KB_SUB|${S.kbId}|${addr}|${eciesPub}|0|${ts}`,
          anchors: [kbAnch, ...(ownerAddr ? [ownerAddr] : [])],
          label: `Subscribe to KB: ${title} (free)`,
        });
        S.loading = '';
        _toast('Subscription request queued. Broadcast it from Outbox.\nThe owner will grant access after seeing your request.');
      }

      // UMS fast path: notify owner immediately (< 1s delivery)
      const ws = bc()?.ws;
      if (ws?.connected && ownerAddr) {
        ws.send(ownerAddr, JSON.stringify({
          type: 'KB_SUB_REQ', kbId: S.kbId, period,
          subscriberAddr: addr, eciesPub, price, ts
        }), { hint: 'kb_sub', timeout: 5000 }).catch(() => {});
      }
    } catch (e) { S.loading = ''; _toast('Error: ' + e.message); }
    _render();
  }

  // Auto-detect incoming EK_GRANT via UMS (owner delivers key fast path)
  async function _checkIncomingGrant(msg) {
    if (msg?.type !== 'KB_GRANT') return;
    const { kbId, period: grantPeriod, wrappedKey } = msg.payload || msg;
    if (kbId !== S.kbId || !wrappedKey) return;
    const wif = myWif();
    if (!wif) return;
    try {
      const eciesKey = await bc()?.v2keys?.deriveChildKey?.(wif, ':ecies_v1');
      const periodKeyB64 = await eciesUnwrap(wrappedKey, eciesKey.privHex);
      _setStoredKey(grantPeriod, periodKeyB64);
      console.log('[kb] EK_GRANT received via UMS for period', grantPeriod);
      // Refresh UI — user now has access
      await _boot();
    } catch (e) { console.warn('[kb] EK_GRANT unwrap failed:', e.message); }
  }

  async function _addComment(ref, text) {
    const addr = myAddr();
    if (!addr) { _toast('Connect wallet to comment'); return; }
    if (!text?.trim()) return;

    const commentId = uid();
    const ts = Date.now();
    const anchor = await kbMsgAnchor(ref);
    const kbAnch = kbAnchor(S.kbId);

    // Optimistic UI
    if (!S.comments[ref]) S.comments[ref] = [];
    S.comments[ref].push({ id: commentId, ref, parentId: '0', authorAddr: addr, text: text.trim(), ts, live: true });
    S.cmtInput[ref] = '';
    _renderBody();

    // UMS fast path
    const ws = bc()?.ws;
    if (ws?.connected) {
      ws.send('board:kb_' + S.kbId, { type:'KB_CMT_NEW', commentId, ref, text: text.trim(), authorAddr: addr, parentId: '0', ts });
    }

    // On-chain proof
    const anchors = [kbAnch];
    if (anchor) anchors.push(anchor);
    await bc()?.outbox?.addDraft?.({
      record: `KB_CMT|${commentId}|${S.kbId}|${ref}|0|${addr}|${textToHex(text.trim())}|${ts}`,
      anchors,
      label: 'Comment on KB',
    });
  }

  async function _addReaction(ref, emoji) {
    const addr = myAddr();
    if (!addr) return;

    // Optimistic UI
    if (!S.reactions[ref])   S.reactions[ref]   = {};
    if (!S.myReactions[ref]) S.myReactions[ref]  = new Set();
    if (S.myReactions[ref].has(emoji)) return; // already reacted
    S.reactions[ref][emoji]  = (S.reactions[ref][emoji] || 0) + 1;
    S.myReactions[ref].add(emoji);
    _renderBody();

    // UMS only (reactions are ephemeral unless consolidated)
    const ws = bc()?.ws;
    const reactId = uid();
    if (ws?.connected) {
      ws.send('board:kb_' + S.kbId, { type:'KB_REACT', reactId, ref, emoji, authorAddr: addr, ts: Date.now() });
    }
    // Optional: commit to chain for permanent record
    const anchor = await kbMsgAnchor(ref);
    const kbAnch = kbAnchor(S.kbId);
    await bc()?.outbox?.addDraft?.({
      record: `KB_REACT|${reactId}|${S.kbId}|${ref}|${addr}|${emoji}|${Date.now()}`,
      anchors: [kbAnch, ...(anchor ? [anchor] : [])],
      label: 'React to KB content',
    });
  }

  /* ─── Admin actions ────────────────────────────────────────────────────── */
  async function _doUpdatePrice(sats) {
    if (!isOwner()) return;
    const addr = myAddr();
    const title = S.meta?.title || 'Knowledge Base';
    const desc  = S.meta?.desc  || '';
    const eciesPub = S.meta?.eciesPub || '';
    S.loading = 'Publishing price update…';
    _renderBody();
    await bc()?.outbox?.addDraft?.({
      record: `KB_META|${S.kbId}|${addr}|${sats}|${textToHex(title)}|${textToHex(desc)}|${eciesPub}|${Date.now()}`,
      anchors: [kbGlobalAnchor(), kbAnchor(S.kbId)],
      label: `KB price update → ${sats} sat`,
    });
    if (S.meta) S.meta.priceSats = Number(sats);
    S.loading = '';
    _renderBody();
  }

  async function _doGrantAccess(subAddr, eciesPub, days, period) {
    if (!isOwner()) return;
    const grantPeriod = period || S.activePeriod || currentPeriod();
    const periodKey = await _ensurePeriodKey(grantPeriod);
    if (!periodKey) { _toast('Could not derive period key for ' + grantPeriod); return; }

    const wrapped = await eciesWrap(periodKey, eciesPub).catch(() => null);
    if (!wrapped) { _toast('ECIES wrap failed — invalid eciesPub'); return; }

    const expiry = days > 0 ? Date.now() + days * 86400000 : 0;
    const scope  = ekScope(S.kbId, grantPeriod); // 'kb_shk_v1_2026_Q2'
    S.loading = `Publishing EK_GRANT (${grantPeriod})…`;
    _renderBody();
    await bc()?.outbox?.addDraft?.({
      record: `EK_GRANT|${uid()}|${scope}|${subAddr}|${expiry}|read|${wrapped}`,
      anchors: [subAddr, kbAnchor(S.kbId)],
      label:  `KB access grant [${grantPeriod}] → ${trimAddr(subAddr)}`,
    });
    S.loading = '';
    const sub = S.subscribers.find(s => s.addr === subAddr && s.period === grantPeriod);
    if (sub) { sub.active = true; sub.expiry = expiry; }
    else S.subscribers.push({ addr: subAddr, period: grantPeriod, expiry, active: true });
    _renderBody();
  }

  async function _doRevokeAccess(subAddr) {
    if (!isOwner()) return;
    if (!await _confirmAsync('Revoke access for ' + trimAddr(subAddr) + '?')) return;
    S.loading = 'Revoking…'; _renderBody();
    await bc()?.outbox?.addDraft?.({
      record: `EK_REVOKE|${uid()}|kb_${S.kbId}|${subAddr}|${Date.now()}`,
      anchors: [subAddr, kbAnchor(S.kbId)],
      label: `KB revoke → ${trimAddr(subAddr)}`,
    });
    const sub = S.subscribers.find(s => s.addr === subAddr);
    if (sub) sub.active = false;
    S.loading = ''; _renderBody();
  }

  async function _doPublishArticle(slug, body, period) {
    if (!isOwner() || !slug || !body) return;
    const pubPeriod = period || S.activePeriod || currentPeriod();
    const key = await _ensurePeriodKey(pubPeriod);
    if (!key) { _toast('Period key required for ' + pubPeriod); return; }
    const art = { slug, title: S.catalog.find(c=>c.slug===slug)?.title || slug, body, period: pubPeriod, v: 1, ts: Date.now() };
    const enc = await aesEncrypt(JSON.stringify(art), key);
    const CHUNK = 40000;
    const chunks = [];
    for (let i = 0; i < enc.length; i += CHUNK) chunks.push(enc.slice(i, i + CHUNK));
    const anchor = kbAnchor(S.kbId);
    S.loading = `Publishing [${pubPeriod}] ${chunks.length} chunk${chunks.length>1?'s':''})…`;
    _renderBody();
    for (let i = 0; i < chunks.length; i++) {
      // KB_ART|kbId|slug|periodId|chunkIdx|total|<enc>
      await bc()?.outbox?.addDraft?.({
        record: `KB_ART|${S.kbId}|${slug}|${pubPeriod}|${i}|${chunks.length}|${chunks[i]}`,
        anchors: i === 0 ? [anchor, kbGlobalAnchor()] : [anchor],
        label:  `KB article [${pubPeriod}]: ${slug} [${i+1}/${chunks.length}]`,
      });
    }
    S.articles[slug] = art;
    bc()?.ws?.connected && bc().ws.send('board:kb_' + S.kbId, { type:'KB_ART_UPDATE', slug, period: pubPeriod });
    S.loading = ''; _renderBody();
  }

  async function _doPublishMeta(rotatePeriod) {
    if (!isOwner()) return;
    const addr   = myAddr();
    const title  = S.meta?.title || 'Self-Healing Knowledge Base';
    const desc   = S.meta?.desc  || 'Antiparasitic protocols and self-healing practices from the Masterworkshop of Health community.';
    const wif    = myWif();
    const eciesKey = wif ? await bc()?.v2keys?.deriveChildKey?.(wif, ':ecies_v1') : null;
    const eciesPub = eciesKey?.privHex || '';
    const price  = Number(S.newPrice) || S.meta?.priceSats || 500;
    const period = rotatePeriod || S.activePeriod || currentPeriod();
    S.loading = `Publishing KB_META (period: ${period})…`; _renderBody();
    await bc()?.outbox?.addDraft?.({
      record: `KB_META|${S.kbId}|${addr}|${price}|${textToHex(title)}|${textToHex(desc)}|${eciesPub}|${period}|${Date.now()}`,
      anchors: [kbGlobalAnchor(), kbAnchor(S.kbId)],
      label:  `KB meta [${period}]: ${title}`,
    });
    if (!S.meta) S.meta = { kbId: S.kbId, ownerAddr: addr, priceSats: price, title, desc, eciesPub, currentPeriod: period };
    S.meta.currentPeriod = period;
    S.activePeriod = period;
    S.loading = ''; _renderBody();
  }

  // ── Period rotation: re-grant all active subscribers ─────────────────────
  async function _doRotatePeriod(newPeriod) {
    if (!isOwner() || !newPeriod) return;
    const wif = myWif();
    if (!wif) { _toast('WIF required for rotation'); return; }
    if (!await _confirmAsync(`Rotate to period "${newPeriod}"?\n\nThis will:\n1. Publish new KB_META with updated period\n2. Issue new EK_GRANT to ${S.subscribers.length} active subscribers\n\nAll articles published in the new period use the new period key.`)) return;

    // Step 1: publish new KB_META
    await _doPublishMeta(newPeriod);

    // Step 2: re-grant all active subscribers with new period key
    const anchor = kbAnchor(S.kbId);
    let granted = 0;
    for (const sub of S.subscribers) {
      if (!sub.subscriberAddr || !sub.eciesPub) continue;
      try {
        // Derive new period key for this period
        const masterKey = await _derivePeriodKey(newPeriod);
        if (!masterKey) continue;
        const wrappedKey = await eciesWrap(masterKey, sub.eciesPub);
        const grantId = uid();
        const expiry  = Math.floor(Date.now() / 1000) + 365 * 86400;
        await bc()?.outbox?.addDraft?.({
          record: `EK_GRANT|${grantId}|${ekScope(S.kbId, newPeriod)}|${sub.subscriberAddr}|${expiry}|read|${wrappedKey}`,
          anchors: [anchor],
          label: `KB re-grant [${newPeriod}] → ${sub.subscriberAddr.slice(0,12)}…`,
          bundleId: 'rotate_' + newPeriod,
        });
        // UMS fast delivery
        const ws = bc()?.ws;
        if (ws?.connected) {
          ws.send(sub.subscriberAddr, JSON.stringify({
            type: 'KB_GRANT', kbId: S.kbId, period: newPeriod, wrappedKey
          }), { hint:'kb_grant', timeout:5000 }).catch(()=>{});
        }
        granted++;
      } catch (e) { console.warn('[kb] re-grant failed for', sub.subscriberAddr, e.message); }
    }
    _toast(`Period rotated to "${newPeriod}".\nNew KB_META + ${granted} EK_GRANTs queued in Outbox.\nBroadcast all to complete rotation.`);
  }

  /* ─── CSS ─────────────────────────────────────────────────────────────── */
  function _injectCSS() {
    if (document.getElementById('v3kb-css')) return;
    const s = document.createElement('style');
    s.id = 'v3kb-css';
    s.textContent = `
#v3kb { display:flex; flex-direction:column; height:100%; font-family:inherit; }
.kb-header { display:flex; align-items:center; gap:12px; padding:12px 16px; border-bottom:1px solid var(--c-border,#30363d); flex-shrink:0; }
.kb-header-title { font-size:15px; font-weight:700; color:var(--c-text,#e6edf3); flex:1; }
.kb-header-sub { font-size:11px; padding:3px 10px; border-radius:99px; border:none; cursor:pointer; font-weight:600; }
.kb-header-sub.subscribed { background:rgba(34,197,94,.15); color:#22c55e; }
.kb-header-sub.none { background:var(--c-accent,#58a6ff); color:#000; }
.kb-header-sub.checking { background:rgba(255,255,255,.1); color:var(--c-text2,#8b949e); }
.kb-ws-dot { width:7px; height:7px; border-radius:50%; background:#6b7280; flex-shrink:0; }
.kb-ws-dot.on { background:#22c55e; }
.kb-tabs { display:flex; border-bottom:1px solid var(--c-border,#30363d); flex-shrink:0; }
.kb-tab { padding:9px 18px; font-size:12px; font-weight:600; cursor:pointer; border:none; background:transparent; color:var(--c-text2,#8b949e); border-bottom:2px solid transparent; transition:color .15s; }
.kb-tab:hover { color:var(--c-text,#e6edf3); }
.kb-tab.on { color:var(--c-accent,#58a6ff); border-bottom-color:var(--c-accent,#58a6ff); }
.kb-body { flex:1; overflow-y:auto; padding:16px; }
/* Article list */
.kb-art-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(260px,1fr)); gap:12px; }
.kb-art-card { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:10px; padding:14px 16px; cursor:pointer; transition:border-color .15s; }
.kb-art-card:hover { border-color:var(--c-accent,#58a6ff); }
.kb-art-num  { font-size:10px; font-weight:700; color:var(--c-accent,#58a6ff); margin-bottom:4px; }
.kb-art-title{ font-size:13px; font-weight:700; color:var(--c-text,#e6edf3); margin-bottom:6px; line-height:1.35; }
.kb-art-sum  { font-size:11px; color:var(--c-text2,#8b949e); line-height:1.5; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
.kb-art-foot { display:flex; gap:8px; align-items:center; margin-top:10px; }
.kb-art-lock { font-size:10px; color:var(--c-text3,#6b7280); }
/* Article detail */
.kb-detail { max-width:720px; }
.kb-detail-back { font-size:12px; color:var(--c-accent,#58a6ff); cursor:pointer; margin-bottom:14px; display:inline-block; }
.kb-detail-title{ font-size:20px; font-weight:800; color:var(--c-text,#e6edf3); margin-bottom:12px; line-height:1.3; }
.kb-detail-body { font-size:13px; color:var(--c-text2,#8b949e); line-height:1.75; }
.kb-detail-body h2 { color:var(--c-text,#e6edf3); font-size:15px; margin:20px 0 8px; }
.kb-detail-body h3 { color:var(--c-text,#e6edf3); font-size:13px; margin:14px 0 6px; }
.kb-detail-body p  { margin:0 0 10px; }
.kb-detail-body ul,.kb-detail-body ol { margin:0 0 10px; padding-left:20px; }
.kb-detail-body li { margin-bottom:4px; }
.kb-detail-body a  { color:var(--c-accent,#58a6ff); text-decoration:none; }
.kb-detail-body a:hover { text-decoration:underline; }
.kb-detail-body strong { color:var(--c-text,#e6edf3); }
.kb-locked-banner { background:rgba(124,58,237,.12); border:1px solid rgba(124,58,237,.35); border-radius:8px; padding:14px 16px; margin-bottom:16px; display:flex; align-items:center; gap:12px; }
.kb-locked-text { flex:1; font-size:12px; color:var(--c-text2,#8b949e); line-height:1.5; }
.kb-locked-btn { padding:7px 16px; border-radius:6px; background:var(--c-accent,#58a6ff); color:#000; font-size:12px; font-weight:700; border:none; cursor:pointer; flex-shrink:0; }
/* Inline message card */
.kb-msg-card { background:var(--c-bg3,#0d1117); border:1px solid var(--c-border,#30363d); border-radius:8px; padding:10px 13px; margin:8px 0; }
.kb-msg-ref { color:var(--c-text3,#6b7280); font-size:11px; font-style:italic; }
.kb-msg-meta { display:flex; align-items:center; gap:8px; margin-bottom:6px; font-size:10px; color:var(--c-text3,#6b7280); }
.kb-msg-type  { padding:1px 6px; border-radius:4px; font-weight:700; font-size:9px; }
.kb-msg-type.information { background:rgba(88,166,255,.15); color:#58a6ff; }
.kb-msg-type.testimonial { background:rgba(245,158,11,.15); color:#f59e0b; }
.kb-msg-type.opinion     { background:rgba(168,85,247,.15); color:#a855f7; }
.kb-msg-type.question    { background:rgba(34,197,94,.15); color:#22c55e; }
.kb-msg-text { font-size:12px; color:var(--c-text,#e6edf3); line-height:1.55; }
.kb-msg-foot { display:flex; align-items:center; gap:8px; margin-top:8px; flex-wrap:wrap; }
.kb-msg-tags { display:flex; gap:4px; flex-wrap:wrap; }
.kb-tag { padding:1px 6px; border-radius:4px; font-size:9px; background:rgba(255,255,255,.06); color:var(--c-text3,#6b7280); }
.kb-msg-reactions { display:flex; gap:4px; flex-wrap:wrap; }
.kb-react-pill { padding:2px 7px; border-radius:99px; font-size:11px; background:rgba(255,255,255,.05); cursor:pointer; border:1px solid transparent; user-select:none; transition:border-color .1s; }
.kb-react-pill:hover { border-color:var(--c-border,#30363d); }
.kb-react-pill.mine { background:rgba(88,166,255,.12); border-color:var(--c-accent,#58a6ff); }
.kb-react-add-btn { font-size:11px; padding:2px 7px; border-radius:99px; border:1px solid var(--c-border,#30363d); background:transparent; cursor:pointer; color:var(--c-text2,#8b949e); }
.kb-react-picker { display:flex; gap:4px; flex-wrap:wrap; margin-top:4px; }
.kb-react-pick-btn { width:28px; height:28px; border-radius:6px; border:1px solid var(--c-border,#30363d); background:var(--c-bg3,#0d1117); cursor:pointer; font-size:15px; display:flex; align-items:center; justify-content:center; }
.kb-react-pick-btn:hover { border-color:var(--c-accent,#58a6ff); }
/* Search */
.kb-search-box { display:flex; gap:8px; margin-bottom:16px; }
.kb-search-input { flex:1; padding:9px 12px; border-radius:8px; border:1px solid var(--c-border,#30363d); background:var(--c-bg2,#161b22); color:var(--c-text,#e6edf3); font-size:13px; outline:none; }
.kb-search-input:focus { border-color:var(--c-accent,#58a6ff); }
.kb-search-btn { padding:9px 16px; border-radius:8px; border:none; background:var(--c-accent,#58a6ff); color:#000; font-weight:700; font-size:12px; cursor:pointer; }
.kb-search-res { display:flex; flex-direction:column; gap:10px; }
.kb-res-card { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:8px; padding:12px 14px; cursor:pointer; }
.kb-res-card:hover { border-color:var(--c-accent,#58a6ff); }
.kb-res-topic { font-size:10px; color:var(--c-accent,#58a6ff); font-weight:700; margin-bottom:4px; }
.kb-res-text  { font-size:12px; color:var(--c-text,#e6edf3); line-height:1.5; }
.kb-res-text mark { background:rgba(88,166,255,.28); border-radius:2px; color:inherit; padding:0 1px; }
.kb-res-text strong { font-weight:700; }
.kb-res-text em { font-style:italic; }
.kb-res-text code { font-family:monospace; background:var(--c-bg3,#0d1117); border-radius:3px; padding:0 3px; font-size:11px; }
/* Discuss */
.kb-discuss-list { display:flex; flex-direction:column; gap:10px; margin-bottom:16px; }
.kb-discuss-card { background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); border-radius:8px; padding:12px 14px; cursor:pointer; }
.kb-discuss-card:hover { border-color:var(--c-accent,#58a6ff); }
.kb-cmt-thread { max-width:680px; }
.kb-cmt-back { font-size:12px; color:var(--c-accent,#58a6ff); cursor:pointer; margin-bottom:12px; display:inline-block; }
.kb-cmt-list { display:flex; flex-direction:column; gap:8px; margin-bottom:16px; }
.kb-cmt-item { background:var(--c-bg2,#161b22); border-radius:8px; padding:10px 13px; }
.kb-cmt-item.live { border-left:2px solid var(--c-accent,#58a6ff); }
.kb-cmt-author { font-size:10px; color:var(--c-accent,#58a6ff); font-weight:700; margin-bottom:4px; }
.kb-cmt-ts     { font-size:9px; color:var(--c-text3,#6b7280); margin-left:6px; }
.kb-cmt-text   { font-size:12px; color:var(--c-text,#e6edf3); line-height:1.5; white-space:pre-wrap; }
.kb-cmt-form   { background:var(--c-bg2,#161b22); border-radius:8px; padding:12px; }
.kb-cmt-ta     { width:100%; min-height:64px; background:var(--c-bg3,#0d1117); border:1px solid var(--c-border,#30363d); color:var(--c-text,#e6edf3); border-radius:6px; padding:8px; font-size:12px; font-family:inherit; resize:vertical; outline:none; box-sizing:border-box; }
.kb-cmt-ta:focus { border-color:var(--c-accent,#58a6ff); }
/* Admin */
.kb-admin-tabs { display:flex; gap:6px; margin-bottom:16px; flex-wrap:wrap; }
.kb-admin-tab  { padding:5px 12px; border-radius:6px; border:1px solid var(--c-border,#30363d); background:transparent; color:var(--c-text2,#8b949e); font-size:11px; cursor:pointer; }
.kb-admin-tab.on { background:var(--c-accent,#58a6ff); color:#000; border-color:var(--c-accent,#58a6ff); }
.kb-admin-row  { display:flex; gap:10px; align-items:center; margin-bottom:10px; flex-wrap:wrap; }
.kb-admin-inp  { padding:7px 11px; border-radius:6px; border:1px solid var(--c-border,#30363d); background:var(--c-bg2,#161b22); color:var(--c-text,#e6edf3); font-size:12px; outline:none; }
.kb-admin-inp:focus { border-color:var(--c-accent,#58a6ff); }
.kb-admin-ta   { width:100%; min-height:200px; background:var(--c-bg2,#161b22); border:1px solid var(--c-border,#30363d); color:var(--c-text,#e6edf3); border-radius:6px; padding:10px; font-size:12px; font-family:monospace; resize:vertical; outline:none; box-sizing:border-box; margin-bottom:10px; }
.kb-sub-row    { display:flex; align-items:center; gap:10px; padding:8px 12px; background:var(--c-bg2,#161b22); border-radius:7px; margin-bottom:6px; }
.kb-sub-addr   { font-size:11px; color:var(--c-text,#e6edf3); font-family:monospace; flex:1; }
.kb-sub-status { font-size:10px; padding:2px 7px; border-radius:4px; }
.kb-sub-status.active { background:rgba(34,197,94,.15); color:#22c55e; }
.kb-sub-status.revoked { background:rgba(239,68,68,.15); color:#ef4444; }
/* Shared */
.kb-btn  { padding:7px 16px; border-radius:6px; font-size:12px; font-weight:600; cursor:pointer; border:none; }
.kb-btn-primary { background:var(--c-accent,#58a6ff); color:#000; }
.kb-btn-danger  { background:rgba(239,68,68,.2); color:#ef4444; }
.kb-btn-ghost   { background:transparent; border:1px solid var(--c-border,#30363d); color:var(--c-text2,#8b949e); }
.kb-btn:disabled { opacity:.45; cursor:default; }
.kb-empty  { color:var(--c-text3,#6b7280); font-size:13px; padding:32px 0; text-align:center; }
.kb-loading{ color:var(--c-text3,#6b7280); font-size:12px; padding:16px 0; }
.kb-status { font-size:11px; color:var(--c-text3,#6b7280); margin-top:8px; }
.kb-section-hd { font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.06em; color:var(--c-text3,#6b7280); margin:20px 0 10px; }
`;
    document.head.appendChild(s);
  }

  /* ─── Render ──────────────────────────────────────────────────────────── */
  function _render() {
    if (!_root) return;
    _root.innerHTML = `
<div id="v3kb">
  ${_renderHeader()}
  ${_renderTabs()}
  <div class="kb-body" id="kb-body">${_renderBodyInner()}</div>
</div>`;
    _bindEvents();
  }
  function _renderHeader() {
    if (!_root) return '';
    const title   = S.meta?.title || 'Self-Healing Knowledge Base';
    const subBtn  = _subBtnHtml();
    const wsDot   = `<div class="kb-ws-dot${S.wsReady ? ' on' : ''}" title="${S.wsReady ? 'Live' : 'Offline'}"></div>`;
    const h = `<div class="kb-header">${wsDot}<div class="kb-header-title">🧠 ${esc(title)}</div>${subBtn}</div>`;
    const el = _root.querySelector('.kb-header');
    if (el) { el.outerHTML = h; _bindEvents(); }
    return h;
  }
  function _subBtnHtml() {
    if (isOwner())              return `<span class="kb-header-sub subscribed">👑 Owner</span>`;
    if (S.subStatus === 'subscribed') return `<span class="kb-header-sub subscribed">✓ Subscribed</span>`;
    if (S.subStatus === 'checking')   return `<span class="kb-header-sub checking">Checking…</span>`;
    const price = S.meta?.priceSats ? S.meta.priceSats + ' sat' : 'Free';
    return `<button class="kb-header-sub none" onclick="window.__v3kb.subscribe()">Subscribe · ${esc(price)}</button>`;
  }
  function _renderTabs() {
    const tabs = [
      { id:'articles', label:'📚 Articles' },
      { id:'search',   label:'🔍 Search'   },
      { id:'discuss',  label:'💬 Discuss'  },
      ...(canAdmin() ? [{ id:'admin', label:'⚙️ Admin' }] : []),
    ];
    return `<div class="kb-tabs">${tabs.map(t => `<button class="kb-tab${S.tab===t.id?' on':''}" onclick="window.__v3kb.setTab(${jsq(t.id)})">${t.label}</button>`).join('')}</div>`;
  }
  function _renderBody() {
    const el = _root?.querySelector('#kb-body');
    if (el) { el.innerHTML = _renderBodyInner(); _bindBodyEvents(); }
    const tabsEl = _root?.querySelector('.kb-tabs');
    if (tabsEl) tabsEl.outerHTML = _renderTabs();
    _renderHeader();
  }
  function _renderBodyInner() {
    if (S.loading) return `<div class="kb-loading">⏳ ${esc(S.loading)}</div>`;
    if (S.tab === 'articles') return _renderArticlesTab();
    if (S.tab === 'search')   return _renderSearchTab();
    if (S.tab === 'discuss')  return _renderDiscussTab();
    if (S.tab === 'admin')    return _renderAdminTab();
    return '';
  }

  /* ─── Articles tab ────────────────────────────────────────────────────── */
  function _renderArticlesTab() {
    if (S.activeSlug) return _renderArticleDetail(S.activeSlug);
    return `<div class="kb-art-grid">${S.catalog.map(c => _renderArtCard(c)).join('')}</div>`;
  }
  function _renderArtCard(cat) {
    const locked = !isSub() ? '🔒 Subscriber only' : '';
    return `
<div class="kb-art-card" onclick="window.__v3kb.openArticle(${jsq(cat.slug)})">
  <div class="kb-art-num">Chapter ${esc(cat.n)}</div>
  <div class="kb-art-title">${esc(cat.title)}</div>
  <div class="kb-art-sum">${esc(cat.summary)}</div>
  <div class="kb-art-foot">
    ${locked ? `<span class="kb-art-lock">${locked}</span>` : '<span class="kb-art-lock" style="color:#22c55e">✓ Unlocked</span>'}
  </div>
</div>`;
  }
  function _renderArticleDetail(slug) {
    const cat = S.catalog.find(c => c.slug === slug);
    const art = S.articles[slug];
    const cmts = S.comments[slug] || [];

    let content = '';
    if (!isSub()) {
      content = `
<div class="kb-locked-banner">
  <div class="kb-locked-text">
    <strong>Subscriber content</strong><br>
    ${esc(cat?.summary || 'Subscribe to read the full article.')}
    ${S.meta?.priceSats ? `<br><strong>${S.meta.priceSats} sat</strong> — one-time subscription, unlimited access.` : ''}
  </div>
  <button class="kb-locked-btn" onclick="window.__v3kb.subscribe()">Subscribe →</button>
</div>`;
    } else if (S.artLoading.has(slug)) {
      content = '<div class="kb-loading">⏳ Loading article…</div>';
    } else if (!art) {
      content = `<div class="kb-loading">⏳ Fetching from blockchain…</div>`;
      _loadArticle(slug);
    } else if (art.body === '_not_yet_published_') {
      content = `<div class="kb-empty">📭 Article not yet published to blockchain.<br><small>Owner: use Admin → Publish to deploy this article.</small></div>`;
    } else {
      content = `<div class="kb-detail-body">${_renderMarkdown(art.body)}</div>`;
    }

    const reactSection = _renderReactions(slug);
    const cmtSection   = _renderComments(slug);

    return `
<div class="kb-detail">
  <div class="kb-detail-back" onclick="window.__v3kb.closeArticle()">← Articles</div>
  <div class="kb-detail-title">${esc(cat?.title || slug)}</div>
  ${content}
  <div class="kb-section-hd">Reactions</div>
  ${reactSection}
  <div class="kb-section-hd">Discussion (${cmts.length})</div>
  ${cmtSection}
</div>`;
  }

  /* ─── Markdown renderer ──────────────────────────────────────────────── */
  function _renderMarkdown(md) {
    if (!md) return '';
    let html = esc(md)
      .replace(/^#### (.+)$/gm, '<h4>$1</h4>')
      .replace(/^### (.+)$/gm, '<h3>$1</h3>')
      .replace(/^## (.+)$/gm, '<h2>$1</h2>')
      .replace(/^# (.+)$/gm, '<h2>$1</h2>')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/`(.+?)`/g, '<code style="background:rgba(255,255,255,.08);padding:1px 4px;border-radius:3px">$1</code>')
      .replace(/\[([^\]]+)\]\((https?:\/\/t\.me\/[^\)]+)\)/g, (_, text, url) => {
        // Specific message link (channel/topic/msgId) → inline card
        const ref = _extractTgMsgId(url);
        if (ref) return _inlineMsgCard(ref.msgId, text);
        // Any other t.me link — show as plain label, no external link
        return `<span class="kb-msg-ref">${esc(text)}</span>`;
      })
      .replace(/\[([^\]]+)\]\(([^\)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\[MSG:(\d+)\]/g, (_, id) => _inlineMsgCard(id, ''))
      .replace(/^- (.+)$/gm, '<li>$1</li>')
      .replace(/(<li>.*<\/li>\n?)+/g, '<ul>$&</ul>')
      .replace(/^\d+\. (.+)$/gm, '<li>$1</li>')
      .replace(/\n\n/g, '</p><p>')
      .replace(/\n/g, '<br>');
    return '<p>' + html + '</p>';
  }
  function _extractTgMsgId(url) {
    // Only match 3-segment paths: t.me/c/channel/topicId/msgId
    const m = url.match(/t\.me\/c\/\d+\/(\d+)\/(\d+)/);
    return m ? { topicId: m[1], msgId: m[2] } : null;
  }
  function _inlineMsgCard(msgId, _label) {
    // 1. Check refs embedded in current article (packed at deploy time)
    const artRefs = S.articles[S.activeSlug]?.refs;
    if (artRefs?.[msgId]) return _msgCardHtml(artRefs[msgId]);
    // 2. Check loaded topic messages
    for (const msgs of Object.values(S.topicMsgs)) {
      const msg = msgs.find(m => String(m.id) === String(msgId));
      if (msg) return _msgCardHtml(msg);
    }
    // 3. Fallback — no broken hardcoded URL
    return `<span class="kb-msg-ref">📨 #${esc(msgId)}</span>`;
  }

  /* ─── Message card ────────────────────────────────────────────────────── */
  function _msgCardHtml(msg) {
    const ref      = 'msg_' + msg.id;
    const typeIcon = TYPE_ICON[msg.ct || msg.content_type] || '•';
    const tier     = msg.tier || 'low';
    const reacts   = S.reactions[ref] || {};
    const myR      = S.myReactions[ref] || new Set();
    const reactHtml = Object.entries(reacts)
      .filter(([,c]) => c > 0)
      .map(([e,c]) => `<span class="kb-react-pill${myR.has(e)?' mine':''}" onclick="window.__v3kb.react(${jsq(ref)},${jsq(e)})">${esc(e)} ${c}</span>`)
      .join('');
    return `
<div class="kb-msg-card">
  <div class="kb-msg-meta">
    <span class="kb-msg-type ${esc(msg.ct||'')}">${typeIcon} ${esc(msg.ct||'')}</span>
    <span style="color:${TIER_COLOR[tier]||'#6b7280'}">⭐ ${tier}</span>
    <span>${esc(msg.name||'')}</span>
    <span>${esc(msg.ts||'')}</span>
  </div>
  <div class="kb-msg-text">${esc(msg.text||'')}</div>
  <div class="kb-msg-foot">
    <div class="kb-msg-tags">${(msg.tags||[]).slice(0,3).map(t=>`<span class="kb-tag">${esc(t)}</span>`).join('')}</div>
    <div class="kb-msg-reactions">
      ${reactHtml}
      <button class="kb-react-add-btn" onclick="window.__v3kb.toggleReactPicker(${jsq(ref)})">+</button>
    </div>
  </div>
  <div id="kb-rpicker-${esc(ref)}" style="display:none" class="kb-react-picker">
    ${REACTIONS.map(e=>`<button class="kb-react-pick-btn" onclick="window.__v3kb.react(${jsq(ref)},${jsq(e)})">${e}</button>`).join('')}
  </div>
</div>`;
  }

  /* ─── Reactions ──────────────────────────────────────────────────────── */
  function _renderReactions(ref) {
    const reacts = S.reactions[ref] || {};
    const myR    = S.myReactions[ref] || new Set();
    const pills  = Object.entries(reacts).filter(([,c])=>c>0)
      .map(([e,c]) => `<span class="kb-react-pill${myR.has(e)?' mine':''}" onclick="window.__v3kb.react(${jsq(ref)},${jsq(e)})">${esc(e)} ${c}</span>`)
      .join('');
    return `
<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
  ${pills}
  <button class="kb-react-add-btn" onclick="window.__v3kb.toggleReactPicker(${jsq(ref)})">+ React</button>
</div>
<div id="kb-rpicker-${esc(ref)}" style="display:none" class="kb-react-picker">
  ${REACTIONS.map(e=>`<button class="kb-react-pick-btn" onclick="window.__v3kb.react(${jsq(ref)},${jsq(e)})">${e}</button>`).join('')}
</div>`;
  }

  /* ─── Comments ───────────────────────────────────────────────────────── */
  function _renderComments(ref) {
    if (!S.comments[ref]) { _loadComments(ref); _loadReactions(ref); }
    const cmts = S.comments[ref] || [];
    const addr = myAddr();
    const list = cmts.map(c => `
<div class="kb-cmt-item${c.live?' live':''}">
  <div class="kb-cmt-author">${esc(trimAddr(c.authorAddr))}${c.authorAddr===addr?'<span style="color:#f59e0b"> (you)</span>':''}<span class="kb-cmt-ts">${ago(c.ts)}</span>${c.live?'<span style="color:#58a6ff;font-size:9px;margin-left:6px">• live</span>':''}</div>
  <div class="kb-cmt-text">${esc(c.text)}</div>
</div>`).join('');

    const form = addr ? `
<div class="kb-cmt-form">
  <textarea class="kb-cmt-ta" id="kb-cmt-${esc(ref)}" placeholder="Add a comment (${CMT_MAX_LENGTH} chars max)…" maxlength="${CMT_MAX_LENGTH}">${esc(S.cmtInput[ref]||'')}</textarea>
  <div style="display:flex;justify-content:flex-end;margin-top:6px">
    <button class="kb-btn kb-btn-primary" onclick="window.__v3kb.submitComment(${jsq(ref)})">Post comment</button>
  </div>
</div>` : `<div class="kb-status">Connect wallet to comment.</div>`;

    return `<div class="kb-cmt-list">${list || '<div class="kb-empty">No comments yet. Be the first!</div>'}</div>${form}`;
  }

  /* ─── Search tab ─────────────────────────────────────────────────────── */
  function _renderSearchTab() {
    return `
<div>
  <div class="kb-search-box">
    <input class="kb-search-input" id="kb-sq" placeholder="Search articles and messages…" value="${esc(S.searchQ)}" onkeydown="if(event.key==='Enter') window.__v3kb.doSearch()">
    <button class="kb-search-btn" onclick="window.__v3kb.doSearch()">Search</button>
  </div>
  ${S.searchBusy ? '<div class="kb-loading">Searching…</div>' : _renderSearchResults()}
</div>`;
  }
  function _renderSearchResults() {
    if (!S.searchQ) return `<div class="kb-empty">Enter a keyword to search articles and messages.</div>`;
    if (!S.searchRes.length) return `<div class="kb-empty">No results for "${esc(S.searchQ)}".</div>`;
    return `<div class="kb-search-res">${S.searchRes.map(r => `
<div class="kb-res-card" onclick="window.__v3kb.openSearchResult(${jsq(r.slug||'')},${jsq(r.ref||'')})">
  <div class="kb-res-topic">${esc(r.topic)}</div>
  <div class="kb-res-text">${r.snippet}</div>
</div>`).join('')}</div>`;
  }

  // ── IndexedDB fulltext index ──────────────────────────────────────────────
  // After decrypting articles/messages, index their plaintext in IDB for fast search.
  // This enables offline-capable fulltext search without re-fetching chain data.
  const IDB_NAME    = 'kb_' + DEFAULT_KB_ID;
  const IDB_STORE_A = 'articles';   // slug → {title, summary, body, ts}
  const IDB_STORE_M = 'msgs';       // id → {topicId, topicTitle, text, tags, ts}
  let _idb = null;

  function _openIDB() {
    if (_idb) return Promise.resolve(_idb);
    return new Promise((res, rej) => {
      const req = indexedDB.open(IDB_NAME, 2);
      req.onupgradeneeded = e => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE_A)) db.createObjectStore(IDB_STORE_A, { keyPath:'slug' });
        if (!db.objectStoreNames.contains(IDB_STORE_M)) db.createObjectStore(IDB_STORE_M, { keyPath:'id' });
      };
      req.onsuccess = e => { _idb = e.target.result; res(_idb); };
      req.onerror   = e => rej(e.target.error);
    });
  }
  async function _idbPut(store, obj) {
    const db = await _openIDB().catch(() => null);
    if (!db) return;
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(obj);
  }
  async function _idbGetAll(store) {
    const db = await _openIDB().catch(() => null);
    if (!db) return [];
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAll();
      req.onsuccess = e => res(e.target.result);
      req.onerror   = e => rej(e.target.error);
    });
  }

  // Index a decrypted article into IDB
  async function _indexArticle(art) {
    await _idbPut(IDB_STORE_A, {
      slug: art.slug, title: art.title || '', summary: art.summary || '',
      body: art.body || '', ts: art.ts || Date.now(),
    });
  }
  // Index decrypted messages into IDB
  async function _indexMsgs(msgs, topicId, topicTitle) {
    for (const m of msgs) {
      await _idbPut(IDB_STORE_M, {
        id: m.id, topicId, topicTitle: topicTitle || 'Topic '+topicId,
        text: m.text || '', tags: (m.tags||[]).join(' '), ts: m.ts || '',
      });
    }
  }

  function _doSearch() {
    const q = document.getElementById('kb-sq')?.value?.trim() || '';
    if (!q || q.length < 2) return;
    S.searchQ = q; S.searchBusy = true; S.searchRes = [];
    _renderBody();
    _runSearch(q).then(results => {
      S.searchRes  = results.slice(0, 60);
      S.searchBusy = false;
      _renderBody();
    }).catch(() => { S.searchBusy = false; _renderBody(); });
  }

  async function _runSearch(q) {
    const results = [];
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'), 'gi');

    // 1) Search IDB fulltext index (decrypted content, fast offline)
    try {
      const arts = await _idbGetAll(IDB_STORE_A);
      for (const a of arts) {
        const fields = (a.title + ' ' + a.summary + ' ' + a.body).toLowerCase();
        if (fields.includes(q.toLowerCase())) {
          const body = a.body || a.summary;
          const idx  = body.toLowerCase().indexOf(q.toLowerCase());
          const snip = body.slice(Math.max(0, idx - 60), idx + 140);
          results.push({ slug: a.slug, topic: a.title, snippet: _highlight(snip, q), score: 10 });
        }
      }
      const msgs = await _idbGetAll(IDB_STORE_M);
      for (const m of msgs) {
        if ((m.text + ' ' + m.tags).toLowerCase().includes(q.toLowerCase())) {
          const mi = m.text.toLowerCase().indexOf(q.toLowerCase());
          const msnip = mi >= 0 ? m.text.slice(Math.max(0, mi - 50), mi + 160) : m.text.slice(0, 200);
          results.push({ ref: 'msg_' + m.id, topic: m.topicTitle, snippet: _highlight(msnip, q), score: 5 });
        }
      }
    } catch {}

    // 2) Catalog summaries (always available, public)
    const alreadySlugs = new Set(results.map(r => r.slug).filter(Boolean));
    for (const cat of (S.catalog || [])) {
      if (alreadySlugs.has(cat.slug)) continue;
      if ((cat.title + ' ' + cat.summary).toLowerCase().includes(q.toLowerCase())) {
        const ci = cat.summary.toLowerCase().indexOf(q.toLowerCase());
        const csnip = ci >= 0 ? cat.summary.slice(Math.max(0, ci - 40), ci + 160) : cat.summary.slice(0, 200);
        results.push({ slug: cat.slug, topic: cat.title, snippet: _highlight(csnip, q), score: 3 });
      }
    }

    // 3) In-memory loaded articles (already decrypted this session)
    for (const [slug, art] of Object.entries(S.articles)) {
      if (alreadySlugs.has(slug)) continue;
      if ((art.body || '').toLowerCase().includes(q.toLowerCase())) {
        const idx  = (art.body||'').toLowerCase().indexOf(q.toLowerCase());
        const snip = (art.body||'').slice(Math.max(0,idx-40), idx+160);
        results.push({ slug, topic: art.title, snippet: _highlight(snip, q), score: 8 });
        alreadySlugs.add(slug);
      }
    }

    // 4) In-memory loaded msgs
    for (const [topicId, msgs] of Object.entries(S.topicMsgs || {})) {
      for (const m of msgs) {
        if ((m.text + ' ' + (m.tags||[]).join(' ')).toLowerCase().includes(q.toLowerCase())) {
          const mi = (m.text||'').toLowerCase().indexOf(q.toLowerCase());
          const msnip = mi >= 0 ? (m.text||'').slice(Math.max(0,mi-50), mi+160) : (m.text||'').slice(0,200);
          results.push({ ref:'msg_'+m.id, topic: m.topicTitle||'Topic '+topicId, snippet: _highlight(msnip, q), score: 4 });
        }
      }
    }

    return results.sort((a,b) => b.score - a.score);
  }
  function _renderInlineMd(text) {
    let s = esc(text);
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*(.+?)\*/g, '<strong>$1</strong>');
    s = s.replace(/__(.+?)__/g, '<em>$1</em>');
    s = s.replace(/_([^_\s][^_]*)_/g, '<em>$1</em>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\n/g, ' ');
    return s;
  }
  function _highlight(text, q) {
    const rendered = _renderInlineMd(text);
    const re = new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&') + ')', 'gi');
    return rendered.replace(re, '<mark>$1</mark>');
  }

  /* ─── Discuss tab ────────────────────────────────────────────────────── */
  function _renderDiscussTab() {
    if (S.activeRef) return _renderThread(S.activeRef);

    // Show articles as discussion topics
    const items = S.catalog.map(c => {
      const cmts = S.comments[c.slug] || [];
      return `
<div class="kb-discuss-card" onclick="window.__v3kb.openThread(${jsq(c.slug)})">
  <div style="display:flex;justify-content:space-between;align-items:center">
    <div>
      <div style="font-size:11px;color:var(--c-accent,#58a6ff);font-weight:700;margin-bottom:3px">Chapter ${c.n}</div>
      <div style="font-size:13px;font-weight:700;color:var(--c-text,#e6edf3)">${esc(c.title)}</div>
    </div>
    <div style="font-size:11px;color:var(--c-text3,#6b7280)">${cmts.length ? cmts.length + ' 💬' : '💬 Discuss'}</div>
  </div>
</div>`;
    }).join('');

    return `
<div>
  <div class="kb-section-hd">Article Discussions</div>
  <div class="kb-discuss-list">${items}</div>
  <div class="kb-section-hd">Live activity</div>
  ${S.liveLog.length ? S.liveLog.slice(0,5).map(e=>`<div class="kb-status">• ${esc(e.type==='cmt'?'New comment on '+e.ref:'Reaction '+e.emoji+' on '+e.ref)} — ${ago(e.ts)}</div>`).join('') : '<div class="kb-status">No recent activity.</div>'}
</div>`;
  }
  function _renderThread(ref) {
    return `
<div class="kb-cmt-thread">
  <div class="kb-cmt-back" onclick="window.__v3kb.closeThread()">← Discussions</div>
  <div class="kb-section-hd">Thread: ${esc(ref)}</div>
  ${_renderReactions(ref)}
  ${_renderComments(ref)}
</div>`;
  }

  /* ─── Admin tab ──────────────────────────────────────────────────────── */
  function _renderAdminTab() {
    if (!canAdmin()) return `<div class="kb-empty">Admin access requires the owner wallet.</div>`;
    // Unclaimed kbId (no KB_META yet): only Overview makes sense — it's the
    // only sub-tab with the "Initialize KB" affordance; the rest assume
    // S.meta/subscribers/pricing already exist.
    const subBtns = isOwner() ? ['overview','subscribers','requests','price','publish','rotate'] : ['overview'];
    const tabs = subBtns.map(t => `<button class="kb-admin-tab${S.adminTab===t?' on':''}" onclick="window.__v3kb.setAdminTab('${t}')">${t}</button>`).join('');

    let body = '';
    if (S.adminTab === 'overview')    body = _renderAdminOverview();
    if (S.adminTab === 'subscribers') body = _renderAdminSubscribers();
    if (S.adminTab === 'requests')    body = _renderAdminRequests();
    if (S.adminTab === 'price')       body = _renderAdminPrice();
    if (S.adminTab === 'publish')     body = _renderAdminPublish();
    if (S.adminTab === 'rotate')      body = _renderAdminRotate();

    return `<div><div class="kb-admin-tabs">${tabs}</div>${body}</div>`;
  }
  function _renderAdminOverview() {
    const m = S.meta;
    const period = S.activePeriod || currentPeriod();
    const allPeriods = Object.keys(S.periodKeys);
    return `
<div>
  <div class="kb-section-hd">KB Status</div>
  <div class="kb-sub-row"><span class="kb-sub-addr">KB ID</span><span style="font-family:monospace;font-size:11px">${esc(S.kbId)}</span></div>
  <div class="kb-sub-row"><span class="kb-sub-addr">Active period</span><span style="color:var(--c-accent)">${esc(period)}</span></div>
  <div class="kb-sub-row"><span class="kb-sub-addr">Unlocked periods</span><span>${allPeriods.length ? esc(allPeriods.join(', ')) : '—'}</span></div>
  <div class="kb-sub-row"><span class="kb-sub-addr">Price</span><span>${esc(m?.priceSats||0)} sat</span></div>
  <div class="kb-sub-row"><span class="kb-sub-addr">Owner</span><span style="font-family:monospace;font-size:10px">${esc(m?.ownerAddr||'not published')}</span></div>
  <div class="kb-sub-row"><span class="kb-sub-addr">Articles in catalog</span><span>${S.catalog.length}</span></div>
  <div class="kb-sub-row"><span class="kb-sub-addr">Articles on-chain</span><span>${Object.keys(S.articles).length}</span></div>
  <div class="kb-sub-row"><span class="kb-sub-addr">Active subscribers</span><span>${S.subscribers.filter(s=>s.active).length}</span></div>
  <div class="kb-sub-row"><span class="kb-sub-addr">UMS</span><span class="kb-sub-status ${S.wsReady?'active':'revoked'}">${S.wsReady?'live':'offline'}</span></div>
  ${!m ? `<div style="margin-top:14px"><button class="kb-btn kb-btn-primary" onclick="window.__v3kb.publishMeta()">🚀 Initialize KB on blockchain</button></div>` : ''}
</div>`;
  }

  function _renderAdminRotate() {
    const cur   = S.activePeriod || currentPeriod();
    const now   = new Date();
    const nextQ = Math.floor(now.getMonth() / 3) + 2;
    const nextY = nextQ > 4 ? now.getFullYear() + 1 : now.getFullYear();
    const next  = `${nextY}_Q${nextQ > 4 ? 1 : nextQ}`;
    return `
<div>
  <div class="kb-section-hd">Period Key Rotation</div>
  <div class="kb-sub-row"><span class="kb-sub-addr">Current period</span><span style="color:var(--c-accent)">${esc(cur)}</span></div>
  <div class="kb-sub-row"><span class="kb-sub-addr">Next period</span><span>${esc(next)}</span></div>
  <div class="kb-status" style="margin-bottom:14px">
    Rotation generates a new period key from your WIF.<br>
    Old content stays encrypted with old keys — subscribers who paid in ${esc(cur)} keep full access.<br>
    New content published after rotation will use the new key — only subscribers with a new EK_GRANT can decrypt it.
  </div>

  <div class="kb-section-hd">Step 1 — Publish new KB_META with next period</div>
  <div class="kb-admin-row">
    <input class="kb-admin-inp" id="kb-rot-period" value="${esc(next)}" style="width:140px">
    <button class="kb-btn kb-btn-primary" onclick="window.__v3kb.rotatePeriod()">Rotate → publish KB_META</button>
  </div>

  <div class="kb-section-hd" style="margin-top:18px">Step 2 — Re-grant active subscribers</div>
  <div class="kb-status">
    After rotation, re-issue EK_GRANT for the new period to all active subscribers.<br>
    Old grants remain valid for old period content.
  </div>
  <button class="kb-btn kb-btn-primary" style="margin-top:8px" onclick="window.__v3kb.regrantAll()">
    Re-grant all ${S.subscribers.filter(s=>s.active).length} active subscribers
  </button>

  <div class="kb-section-hd" style="margin-top:18px">Unlocked period keys (cached)</div>
  ${Object.entries(S.periodKeys).map(([p]) => `
    <div class="kb-sub-row">
      <span class="kb-sub-addr">${esc(p)}</span>
      <span class="kb-sub-status ${p === cur ? 'active' : ''}">${p === cur ? 'active' : 'archive'}</span>
    </div>`).join('') || '<div class="kb-status">None cached yet.</div>'}
</div>`;
  }
  function _renderAdminSubscribers() {
    if (!S.subscribers.length && !S._subsLoaded) {
      _loadSubscribers().then(() => { S._subsLoaded = true; });
      return '<div class="kb-loading">Loading subscribers…</div>';
    }
    if (!S.subscribers.length) return '<div class="kb-empty">No subscribers yet.</div>';
    return S.subscribers.map(sub => `
<div class="kb-sub-row">
  <span class="kb-sub-addr">${esc(sub.addr)}</span>
  <span class="kb-sub-status ${sub.active?'active':'revoked'}">${sub.active?'active':'revoked'}</span>
  ${sub.expiry ? `<span style="font-size:10px;color:var(--c-text3)">${new Date(sub.expiry).toLocaleDateString()}</span>` : ''}
  ${sub.active ? `<button class="kb-btn kb-btn-danger" onclick="window.__v3kb.revokeAccess(${jsq(sub.addr)})">Revoke</button>` : ''}
</div>`).join('');
  }
  function _renderAdminRequests() {
    if (!S.subRequests.length && !S._reqsLoaded) {
      _loadSubRequests().then(() => { S._reqsLoaded = true; });
      return '<div class="kb-loading">Loading requests…</div>';
    }
    if (!S.subRequests.length) return '<div class="kb-empty">No pending subscription requests.</div>';
    return S.subRequests.map(req => {
      const alreadySub = S.subscribers.some(s => s.addr === req.addr && s.active);
      return `
<div class="kb-sub-row">
  <div style="flex:1">
    <div class="kb-sub-addr">${esc(req.addr)}</div>
    <div style="font-size:9px;color:var(--c-text3)">${ago(req.ts)} · payTxid: ${esc(req.payTxid?.slice(0,12)||'—')}</div>
  </div>
  ${alreadySub ? `<span class="kb-sub-status active">granted</span>` :
    `<button class="kb-btn kb-btn-primary" onclick="window.__v3kb.grantFromReq(${jsq(req.addr)},${jsq(req.eciesPub)})">Grant Access</button>`}
</div>`;
    }).join('');
  }
  function _renderAdminPrice() {
    return `
<div>
  <div class="kb-section-hd">Update Subscription Price</div>
  <div class="kb-admin-row">
    <input class="kb-admin-inp" id="kb-price" type="number" placeholder="sats" value="${S.meta?.priceSats||500}" style="width:120px">
    <span style="font-size:12px;color:var(--c-text2)">satoshi</span>
    <button class="kb-btn kb-btn-primary" onclick="window.__v3kb.updatePrice()">Update Price</button>
  </div>
  <div class="kb-status">Publishes a new KB_META TX. Takes effect after on-chain confirmation.</div>
  <div class="kb-section-hd" style="margin-top:24px">Manual Grant Access</div>
  <div class="kb-admin-row">
    <input class="kb-admin-inp" id="kb-grant-addr" placeholder="Subscriber BSV address" style="flex:1" value="${esc(S.grantAddr)}">
  </div>
  <div class="kb-admin-row">
    <input class="kb-admin-inp" id="kb-grant-ecies" placeholder="Subscriber ECIES pubkey (base64)" style="flex:1" value="${esc(S.grantEcies)}">
  </div>
  <div class="kb-admin-row">
    <input class="kb-admin-inp" id="kb-grant-days" type="number" placeholder="days (0=unlimited)" value="${S.grantDays}" style="width:100px">
    <span style="font-size:12px;color:var(--c-text2)">days (0 = unlimited)</span>
    <button class="kb-btn kb-btn-primary" onclick="window.__v3kb.grantManual()">Grant EK_GRANT</button>
  </div>
</div>`;
  }
  function _renderAdminPublish() {
    const slugSelect = S.catalog.map(c =>
      `<option value="${esc(c.slug)}" ${S.pubSlug===c.slug?'selected':''}>${esc(c.n)}. ${esc(String(c.title).slice(0,50))}</option>`
    ).join('');
    return `
<div>
  <div class="kb-section-hd">Publish Article</div>
  <div class="kb-admin-row">
    <select class="kb-admin-inp" id="kb-pub-slug" style="flex:1" onchange="window.__v3kb.setPubSlug(this.value)">
      <option value="">— Select article —</option>${slugSelect}
    </select>
  </div>
  <textarea class="kb-admin-ta" id="kb-pub-body" placeholder="Article body in Markdown…\nSupports ## headings, **bold**, [MSG:id] inline message cards">${esc(S.pubBody)}</textarea>
  <div style="display:flex;gap:10px">
    <button class="kb-btn kb-btn-primary" onclick="window.__v3kb.publishArticle()">🔐 Encrypt &amp; Publish</button>
    <button class="kb-btn kb-btn-ghost" onclick="window.__v3kb.loadArticleForEdit()">Load from chain</button>
  </div>
  <div class="kb-status">Article is AES-GCM encrypted before publishing. Only subscribers (with EK_GRANT) can decrypt.</div>
</div>`;
  }

  /* ─── Event binding ──────────────────────────────────────────────────── */
  function _bindEvents() {
    _bindBodyEvents();
  }
  function _bindBodyEvents() {
    // Textarea live-save for comment drafts
    _root?.querySelectorAll('[id^="kb-cmt-"]').forEach(el => {
      const ref = el.id.replace('kb-cmt-', '');
      el.addEventListener('input', () => { S.cmtInput[ref] = el.value; });
    });
  }

  /* ─── Global API (window.__v3kb) ─────────────────────────────────────── */
  window.__v3kb = {
    setTab(tab) {
      S.tab = tab;
      S.activeSlug = null;
      S.activeRef  = null;
      _render();
      if (tab === 'admin') { _loadSubscribers(); _loadSubRequests(); }
    },
    setAdminTab(t) { S.adminTab = t; _renderBody(); },
    openArticle(slug) {
      S.activeSlug = slug;
      _renderBody();
      if (isSub() && !S.articles[slug]) _loadArticle(slug);
    },
    closeArticle() { S.activeSlug = null; _renderBody(); },
    openThread(ref) { S.activeRef = ref; _renderBody(); _loadComments(ref); _loadReactions(ref); },
    closeThread()   { S.activeRef = null; _renderBody(); },
    openSearchResult(slug, ref) {
      if (slug) { S.tab = 'articles'; S.activeSlug = slug; _render(); }
      else if (ref) { S.tab = 'discuss'; S.activeRef = ref; _render(); }
    },
    subscribe()     { _doSubscribe(); },
    publishMeta()   { _doPublishMeta(); },
    doSearch()      { _doSearch(); },
    react(ref, emoji) {
      document.getElementById('kb-rpicker-' + ref)?.style && (document.getElementById('kb-rpicker-' + ref).style.display = 'none');
      _addReaction(ref, emoji);
    },
    toggleReactPicker(ref) {
      const el = document.getElementById('kb-rpicker-' + ref);
      if (el) el.style.display = el.style.display === 'none' ? 'flex' : 'none';
    },
    submitComment(ref) {
      const el = document.getElementById('kb-cmt-' + ref);
      if (el) _addComment(ref, el.value);
    },
    updatePrice() {
      const v = document.getElementById('kb-price')?.value;
      if (v) _doUpdatePrice(Number(v));
    },
    grantManual() {
      const addr  = document.getElementById('kb-grant-addr')?.value?.trim();
      const ecies = document.getElementById('kb-grant-ecies')?.value?.trim();
      const days  = Number(document.getElementById('kb-grant-days')?.value || 365);
      if (!addr || !ecies) { _toast('Address and ECIES pub required'); return; }
      _doGrantAccess(addr, ecies, days);
    },
    grantFromReq(addr, eciesPub) { _doGrantAccess(addr, eciesPub, 365); },
    revokeAccess(addr) { _doRevokeAccess(addr); },
    setPubSlug(slug) { S.pubSlug = slug; },
    publishArticle() {
      const slug = document.getElementById('kb-pub-slug')?.value;
      const body = document.getElementById('kb-pub-body')?.value;
      if (!slug || !body) { _toast('Select article and enter body'); return; }
      S.pubSlug = slug; S.pubBody = body;
      _doPublishArticle(slug, body);
    },
    rotatePeriod() {
      const newPeriod = document.getElementById('kb-rot-period')?.value?.trim();
      if (!newPeriod || !/^\d{4}_Q[1-4]$/.test(newPeriod)) {
        _toast('Period format must be YYYY_Q1..Q4, e.g. 2026_Q3'); return;
      }
      // Full rotation: new KB_META + re-grant all active subscribers
      _doRotatePeriod(newPeriod);
    },
    async regrantAll() {
      const active = S.subscribers.filter(s => s.active);
      if (!active.length) { _toast('No active subscribers'); return; }
      const period = S.activePeriod || currentPeriod();
      if (!await _confirmAsync(`Re-grant ${active.length} subscribers for period ${period}?\nEK_GRANTs will be delivered via UMS + on-chain.`)) return;
      for (const sub of active) {
        if (!sub.eciesPub) { console.warn('No eciesPub for', sub.addr); continue; }
        await _doGrantAccess(sub.addr, sub.eciesPub, 365, period);
        await new Promise(r => setTimeout(r, 200));
      }
      _toast(`Re-granted ${active.length} subscribers for ${period}`);
    },
    async loadArticleForEdit() {
      const slug = document.getElementById('kb-pub-slug')?.value;
      if (!slug) { _toast('Select an article first'); return; }
      await _loadArticle(slug);
      const art = S.articles[slug];
      if (art?.body && art.body !== '_not_yet_published_') {
        const ta = document.getElementById('kb-pub-body');
        if (ta) { ta.value = art.body; S.pubBody = art.body; }
      } else {
        _toast('Article not yet on-chain or no subscription key.');
      }
    },
  };


  // ── MCP opt-in (infra/mcp/ui-capabilities.mjs) ────────────────────────────
  // Two plain literals, read out of this file by a regex — no server change is
  // needed for the assistant to type into these fields and press these buttons.
  // mcpFields maps a semantic name to a CSS selector for a real input already
  // in this module's markup; mcpActions maps a semantic name to the SAME
  // function this module's own onclick calls, so the module's own code path
  // computes the record and queues the draft, exactly as it does for a person.
  // Nothing here broadcasts: every write below ends in bc.outbox.addDraft and
  // the user still signs from the Outbox.
  window.BitClawV2Modules['kb'].mcpFields = {
    searchQ: '#kb-sq', slug: '#kb-pub-slug', body: '#kb-pub-body',
    price: '#kb-price', grantAddr: '#kb-grant-addr',
    grantEcies: '#kb-grant-ecies', grantDays: '#kb-grant-days',
  };
  window.BitClawV2Modules['kb'].mcpActions = {
    doSearch: '__v3kb.doSearch', publishArticle: '__v3kb.publishArticle',
    grantManual: '__v3kb.grantManual',
  };
})();
