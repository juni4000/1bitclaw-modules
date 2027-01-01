/**
 * BitClaw v3 — Book Store Module  v2.0.0
 *
 * Multi-seller decentralized bookstore on BSV.
 *   • Anyone can open "My Store" and publish encrypted books.
 *   • Books are link-distributed (anchored to #bk_<id>); optional public feed (listed=1).
 *   • Listing management (price / OOS / delist) via SPENDING a 1-sat state-coin.
 *   • Content (AES-GCM) published on-chain in chunks (BOOK_CONTENT) — buyer reconstructs.
 *   • Key delivery to buyer via ECIES (BOOK_GRANT). Seller grants manually OR delegates a worker.
 *
 * Tabs:  🛒 Discover · 🧺 Cart · 📖 Library · 🏪 My Store
 *
 * OP_RETURN records (v2, pipe-separated, text fields hex-encoded):
 *   BOOK_STORE  |2|storeId|sellerAddr|pfId|stateAddr|nameHex|descHex|dnsName|workerUrl|workerEciesPub|ts
 *   BOOK_LIST   |2|storeId|bookId|sellerAddr|stateAddr|priceSats|payAddr|subDays|inStock|listed|catHex|titleHex|coverRefHex|previewHex|contentTxid|prevTxid|ts
 *   BOOK_CONTENT|2|bookId|storeId|sellerAddr|total|index|sha256|encChunkHex|ts
 *   BOOK_BUY    |2|orderId|storeId|bookId|buyerAddr|buyerEciesPub|priceSats|payTxid|ts
 *   BOOK_GRANT  |2|orderId|storeId|bookId|buyerAddr|wrappedKeyHex|contentTxid|expiresAt|ts
 *   BOOK_DELIST |2|storeId|bookId|sellerAddr|reasonHex|prevTxid|ts
 *   BOOK_WORKER |2|storeId|sellerAddr|workerAddr|workerEciesPub|scope|stateAddr|expiresAt|ts
 *   BOOK_KEYWRAP|2|bookId|storeId|workerEciesPub|wrappedAesKeyHex|ts
 *   BOOK_COVER  |2|bookId|storeId|sellerAddr|mimeType|sha256|imageHex|ts                          (single-tx, ≤18KB)
 *   BOOK_COVER  |3|bookId|storeId|sellerAddr|mimeType|sha256|total|index|chunkHex|ts              (HQ, chunked, ≤100KB)
 *   BOOK_RATE   |1|bookId|raterAddr|stars(1-5)|commentHex|buyTxid|ts                              (verified-purchase-only, indexer re-checks buyTxid)
 *
 * State-coin (1-sat) management:
 *   stateAddr(book)   = deriveChildKey(wif, ':bookstore:'+storeId+':'+bookId).address
 *   stateAddr(worker) = deriveChildKey(wif, ':bookstore:'+storeId+':worker:'+workerAddr).address
 *   libraryAddr       = deriveChildKey(wif, ':bookstore:library').address
 *   Unspent coin = live listing. Spend it (update/delist) supersedes/removes.
 *
 * Executor (registered as window.__v3BookstoreExecuteDraft, dispatched by shell):
 *   plannedActionKind:'bookstore_buy'          → pay seller + OP_RETURN BOOK_BUY (atomic)
 *   plannedActionKind:'bookstore_state_action' → spend state-coin + OP_RETURN + (new coin)
 */
(function () {
  'use strict';

  /* ────────────── state ───────────────────────────────────────── */
  let _container  = null;
  let _ctx        = {};
  let _bcPersist  = null;          // survives unmount so the executor keeps working
  let _workerTimer = null;
  const bc  = () => (_ctx && _ctx.bitclaw) || _bcPersist;
  const nav = (p, params) => _ctx.navigate?.(p, params);

  const STORE_ID_DEFAULT = 'bc_store_v1';
  const CONTENT_CHUNK    = 20000;  // chars of encText per BOOK_CONTENT (→ ~40KB record, fits WOC 100K ASM limit)

  // Fixed category taxonomy (Phase 5). catHex in BOOK_LIST now holds this slug —
  // the worker fee % moved to BOOK_WORKER's scope field, see setupWorker().
  const BOOK_CATEGORIES = [
    { slug:'fiction',    label:'📖 Fiction' },
    { slug:'nonfiction', label:'📰 Non-fiction' },
    { slug:'tech',       label:'💻 Tech' },
    { slug:'edu',        label:'🎓 Education' },
    { slug:'docs',       label:'📄 Docs' },
    { slug:'art',        label:'🎨 Art' },
    { slug:'comics',     label:'💬 Comics' },
    { slug:'other',      label:'📦 Other' },
  ];
  function catLabel(slug){ return BOOK_CATEGORIES.find(c=>c.slug===slug)?.label || (slug?('📦 '+slug):''); }

  const S = {
    tab: 'discover',               // discover | cart | library | store
    storeTab: 'identity',          // identity | add | catalogue | orders | worker | log
    cart: {},                      // bookId → cartItem
    catalog: {},                   // my catalog as seller: bookId → BookEntry
    library: [],                   // [{bookId, orderId, wrappedKey, encContent, sellerAddr, storeId, ts, expiresAt}]
    discover: [],                  // [BookMeta] from chain (#BOOK_LIST) / open stores
    discoverFilter: { category:'', q:'', sort:'new' }, // client-side Discover filter/search/sort (Phase 5)
    myStore: null,                 // { storeId, storeName, sellerAddr, pfId, dnsName, payAddr, workerUrl, workerEciesPub } | null
    orders: [],                    // incoming BOOK_BUY for my store
    quote: null,                   // bc.pay quote (BSV/USD) used to show and charge cent prices — not persisted
    seenStores: [],                // storeIds opened by link
    detailBook: null,              // resolved book shown in detail overlay
    readerBook: null,              // { title, content } reader overlay
    scanStatus: '',
    orderStatus: '',
    discoverStatus: '',
    workerRunning: false,
    logLines: [],
    busy: '',                      // label of in-flight async op (disables buttons)
    // Integration caches
    sellerProfiles: {},            // addr → { name, pfId, avatar } — from bc.profiles
    storesMeta: {},                // storeId → { storeName, dnsName, sellerAddr, pfId }
    dnsStatus: null,               // { name, status:'AVAILABLE'|'OWNED'|'TAKEN', owner }
    // UMS / auto-grant state
    wsGrantPending: {},            // orderId → { bookId, resolve, reject, timer }
    autoGrantEnabled: false,       // in-browser auto-grant via UMS listener
    _umsListener: null,            // active bc.ws.onMsg handler
  };

  /* ────────────── sample books (standalone / empty-discover only) ── */
  const SAMPLE_BOOKS = [
    { id:'sample_keys', storeId:'sample', sellerAddr:'', title:'BSV Wallets & Keys',
      author:'BitClaw Lab', priceSats:50, subDays:0, inStock:true, listed:true,
      coverUrl:placeholderCoverDataUrl('sample_keys','BSV Wallets & Keys'), sample:true,
      preview:'WIF encoding, HD derivation, anchor addresses — the foundation of every BitClaw app.',
      fullContent:'# BSV Wallets & Keys\n\n(Sample book — connect a wallet and open a real store to publish your own.)' },
    { id:'sample_enc', storeId:'sample', sellerAddr:'', title:'Encrypted Content Delivery',
      author:'BitClaw Lab', priceSats:100, subDays:30, inStock:true, listed:true,
      coverUrl:placeholderCoverDataUrl('sample_enc','Encrypted Content Delivery'), sample:true,
      preview:'Sell gated content with AES-GCM + ECIES on BSV — zero server, key delivery proven on-chain.',
      fullContent:'# Encrypted Content Delivery\n\n(Sample book.)' },
  ];

  /* ────────────── helpers ─────────────────────────────────────── */
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  function uid(){ return Date.now().toString(36) + Math.random().toString(36).slice(2,8); }
  function textToHex(s){ return Array.from(new TextEncoder().encode(String(s==null?'':s))).map(b=>b.toString(16).padStart(2,'0')).join(''); }
  function hexToText(h){ try{ const c=String(h||'').replace(/[^0-9a-f]/gi,''); if(!c||c.length%2) return ''; return new TextDecoder().decode(new Uint8Array(c.match(/../g).map(x=>parseInt(x,16)))); }catch(_){ return ''; } }
  function trimAddr(a){ const s=String(a||''); return s.length>16?s.slice(0,8)+'…'+s.slice(-5):s; }
  function relTime(ts){ const d=Date.now()-Number(ts||0); if(!ts) return ''; if(d<60000)return'just now'; if(d<3600000)return Math.floor(d/60000)+'m ago'; if(d<86400000)return Math.floor(d/3600000)+'h ago'; return Math.floor(d/86400000)+'d ago'; }
  async function sha256hex(str){ const buf=await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str||''))); return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join(''); }
  // Native-popup sweep: native alert() blocks the whole tab and is invisible
  // to automation/headless testing, so every call site below was routed
  // through this toast() instead (was previously just an alias for log() —
  // silent unless the Log tab happened to be open and re-rendered right
  // after; upgraded to an actual non-blocking DOM toast, matching the
  // taskboard.js / book-store.js sweep). Still calls log() so the Log tab
  // keeps its history.
  function toast(msg, ms){
    log(msg);
    try{
      const root = document.getElementById('v3') || document.body;
      let box = document.getElementById('bs-toast-box');
      if(!box){
        box = document.createElement('div');
        box.id = 'bs-toast-box';
        box.style.cssText = 'position:fixed;bottom:70px;right:16px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        root.appendChild(box);
      }
      const el = document.createElement('div');
      el.style.cssText = 'background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:8px;padding:10px 14px;font-size:12px;max-width:320px;white-space:pre-wrap;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.4);pointer-events:auto;';
      el.textContent = String(msg==null?'':msg);
      box.appendChild(el);
      setTimeout(()=>{
        el.style.transition = 'opacity .3s';
        el.style.opacity = '0';
        setTimeout(()=>el.remove(), 300);
      }, ms || 4500);
    }catch(_){}
  }

  function log(msg){
    S.logLines.unshift(`[${new Date().toLocaleTimeString()}] ${msg}`);
    if (S.logLines.length > 40) S.logLines.pop();
  }

  // Native-popup sweep: non-blocking confirm() replacement, styled to this
  // module's own var(--c-*) theme (same vars as .bs-* CSS below), anchored
  // inside #v3 so those vars resolve (falls back to document.body if the
  // shell hasn't mounted #v3 yet).
  function _confirmAsync(msg){
    return new Promise(resolve=>{
      try{
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:20px;max-width:420px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:16px;line-height:1.5">${esc(msg)}</div>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="bs-confirm-cancel" style="background:var(--c-bg3,#21262d);border:1px solid var(--c-border,#30363d);color:var(--c-text2,#c9d1d9);border-radius:6px;padding:6px 14px;font-size:12px;cursor:pointer">Cancel</button>
              <button id="bs-confirm-ok" style="background:var(--c-accent,#f7931a);border:1px solid var(--c-accent,#f7931a);color:#000;border-radius:6px;padding:6px 14px;font-size:12px;font-weight:700;cursor:pointer">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const cleanup = (val)=>{ overlay.remove(); resolve(val); };
        overlay.querySelector('#bs-confirm-ok').onclick = ()=>cleanup(true);
        overlay.querySelector('#bs-confirm-cancel').onclick = ()=>cleanup(false);
        overlay.addEventListener('click', e=>{ if(e.target===overlay) cleanup(false); });
        const keyHandler = e=>{
          if(e.key==='Escape'){ document.removeEventListener('keydown', keyHandler); cleanup(false); }
          if(e.key==='Enter'){ document.removeEventListener('keydown', keyHandler); cleanup(true); }
        };
        document.addEventListener('keydown', keyHandler);
      }catch(_){ resolve(false); }
    });
  }

  // Native-popup sweep: non-blocking prompt() replacement — same anchoring
  // and palette as _confirmAsync above. Resolves the typed value, or null on
  // cancel — same contract as native prompt() so call sites needed no other
  // changes.
  function _promptAsync(msg, def){
    return new Promise(resolve=>{
      try{
        const root = document.getElementById('v3') || document.body;
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;';
        overlay.innerHTML = `
          <div style="background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:20px;max-width:420px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.5);">
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:12px;line-height:1.5">${esc(msg)}</div>
            <input id="bs-prompt-input" style="width:100%;box-sizing:border-box;margin-bottom:14px;background:var(--c-bg3,#21262d);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:8px 10px;font-size:12px;font-family:inherit"/>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="bs-prompt-cancel" style="background:var(--c-bg3,#21262d);border:1px solid var(--c-border,#30363d);color:var(--c-text2,#c9d1d9);border-radius:6px;padding:6px 14px;font-size:12px;cursor:pointer">Cancel</button>
              <button id="bs-prompt-ok" style="background:var(--c-accent,#f7931a);border:1px solid var(--c-accent,#f7931a);color:#000;border-radius:6px;padding:6px 14px;font-size:12px;font-weight:700;cursor:pointer">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const input = overlay.querySelector('#bs-prompt-input');
        input.value = def || '';
        input.focus(); input.select();
        const cleanup = (val)=>{ overlay.remove(); resolve(val); };
        overlay.querySelector('#bs-prompt-ok').onclick = ()=>cleanup(input.value);
        overlay.querySelector('#bs-prompt-cancel').onclick = ()=>cleanup(null);
        overlay.addEventListener('click', e=>{ if(e.target===overlay) cleanup(null); });
        input.addEventListener('keydown', e=>{
          if(e.key==='Enter') cleanup(input.value);
          if(e.key==='Escape') cleanup(null);
        });
      }catch(_){ resolve(null); }
    });
  }

  /* ── Image compression: on-chain WebP optimised for OP_RETURN ──── *
   * Target: single BOOK_COVER TX ≤ 20KB raw image bytes
   *   → imageHex = 40KB chars → record ~40KB → ASM ~80KB → fits WOC limit
   * Default: 160×213 WebP q=0.65 → ~4-8KB typical
   * Fallback chain: try progressively smaller until ≤ COVER_MAX_BYTES
   */
  const COVER_MAX_BYTES = 18000;   // hard limit: safe for single OP_RETURN
  const COVER_W = 160, COVER_H = 213;  // 3:4 portrait ratio
  function supportsWebP(){ try{ return document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp'); }catch(_){ return false; } }
  const CAN_WEBP = supportsWebP();

  // Returns { dataUrl, imageBytes (Uint8Array), mimeType, bytes, w, h }
  function compressCover(file, maxW, maxH, quality){
    return new Promise((resolve,reject)=>{
      if(!/^image\//i.test(file.type||'')){ reject(new Error('Not an image')); return; }
      const reader=new FileReader();
      reader.onerror=()=>reject(new Error('File read failed'));
      reader.onload=()=>{
        const img=new Image();
        img.onerror=()=>reject(new Error('Image decode failed'));
        img.onload=()=>{
          const ratio=Math.min(maxW/img.width, maxH/img.height, 1);
          const w=Math.max(1,Math.round(img.width*ratio)), h=Math.max(1,Math.round(img.height*ratio));
          const canvas=document.createElement('canvas'); canvas.width=w; canvas.height=h;
          const cx=canvas.getContext('2d'); if(!cx){ reject(new Error('Canvas unavailable')); return; }
          cx.drawImage(img,0,0,w,h);
          const fmt=CAN_WEBP?'image/webp':'image/jpeg';
          const dataUrl=canvas.toDataURL(fmt, quality||0.65);
          // Extract raw bytes from dataUrl for on-chain storage
          const b64=dataUrl.split(',')[1]||'';
          const imageBytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
          resolve({ dataUrl, imageBytes, mimeType:fmt, bytes:imageBytes.length, w, h });
        };
        img.src=String(reader.result||'');
      };
      reader.readAsDataURL(file);
    });
  }

  // Compress with automatic quality fallback until ≤ COVER_MAX_BYTES
  async function compressCoverOnChain(file){
    // Fallback ladder: 160×213 q=0.65 → q=0.5 → 120×160 q=0.6 → 100×133 q=0.55
    const attempts=[
      { w:COVER_W, h:COVER_H, q:0.65 },
      { w:COVER_W, h:COVER_H, q:0.50 },
      { w:120, h:160, q:0.60 },
      { w:100, h:133, q:0.55 },
    ];
    for(const a of attempts){
      const r=await compressCover(file, a.w, a.h, a.q);
      if(r.bytes<=COVER_MAX_BYTES) return r;
    }
    // Last resort: return smallest attempt anyway
    return compressCover(file, 100, 133, 0.45);
  }

  /* ── HQ cover (Phase 2): chunked BOOK_COVER|3, up to ~100KB ────────
   * A single OP_RETURN tops out around 20-22KB raw (hex doubles it, then the
   * tx-hex doubles again — WOC's 100K ASM limit bites well before "100KB").
   * A "100KB WebP cover" therefore has to be a chunked series, same pattern
   * as BOOK_CONTENT. Opt-in (checkbox) — the default single-record cover
   * stays the fast/cheap path and always publishes alongside it, so Discover
   * has something to show immediately while the HQ chunks trickle in.
   */
  const HQ_COVER_MAX_BYTES = 100000;
  async function compressCoverHQ(file){
    const attempts=[
      { w:480, h:640, q:0.80 },
      { w:400, h:533, q:0.70 },
      { w:320, h:427, q:0.65 },
    ];
    for(const a of attempts){
      const r=await compressCover(file, a.w, a.h, a.q);
      if(r.bytes<=HQ_COVER_MAX_BYTES) return r;
    }
    return compressCover(file, COVER_W, COVER_H, 0.6); // last resort: same size as the default cover
  }
  async function sha256hexBytes(bytes){
    const buf=await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('');
  }

  // Encode image bytes as hex for OP_RETURN storage
  function imageToHex(bytes){ return Array.from(bytes).map(b=>b.toString(16).padStart(2,'0')).join(''); }
  function imageFromHex(hex){
    const h=hex.replace(/[^0-9a-f]/gi,'');
    return new Uint8Array(h.match(/../g).map(x=>parseInt(x,16)));
  }
  function imageBytesToDataUrl(bytes, mimeType='image/webp'){
    const b64=btoa(String.fromCharCode(...bytes));
    return `data:${mimeType};base64,${b64}`;
  }

  // Deterministic local SVG placeholder cover — replaces the picsum.photos
  // random-photo fallback (S3: external centralized service, looked like fake
  // data even when a real on-chain cover just hadn't loaded yet).
  function placeholderCoverDataUrl(seed, title){
    const s=String(seed||'x');
    let h=0; for(let i=0;i<s.length;i++){ h=((h<<5)-h)+s.charCodeAt(i); h|=0; }
    const hue1=Math.abs(h)%360, hue2=(hue1+40)%360;
    const letter=esc(String(title||seed||'?').trim().slice(0,1).toUpperCase()||'?');
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="320"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue1},55%,32%)"/><stop offset="1" stop-color="hsl(${hue2},55%,18%)"/></linearGradient></defs><rect width="240" height="320" fill="url(#g)"/><text x="120" y="175" font-family="system-ui,sans-serif" font-size="96" font-weight="700" fill="rgba(255,255,255,.85)" text-anchor="middle" dominant-baseline="middle">${letter}</text></svg>`;
    return 'data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(svg)));
  }

  /* ── AES-GCM ──────────────────────────────────────────────────── */
  async function aesGenKey(){ const k=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']); const raw=await crypto.subtle.exportKey('raw',k); return btoa(String.fromCharCode(...new Uint8Array(raw))); }
  async function aesEncrypt(text,keyB64){ const raw=Uint8Array.from(atob(keyB64),c=>c.charCodeAt(0)); const key=await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['encrypt']); const iv=crypto.getRandomValues(new Uint8Array(12)); const ct=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(text)); return btoa(String.fromCharCode(...iv))+':'+btoa(String.fromCharCode(...new Uint8Array(ct))); }
  async function aesDecrypt(enc,keyB64){ const [ivB64,ctB64]=String(enc||'').split(':'); const raw=Uint8Array.from(atob(keyB64),c=>c.charCodeAt(0)); const key=await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['decrypt']); const iv=Uint8Array.from(atob(ivB64),c=>c.charCodeAt(0)); const ct=Uint8Array.from(atob(ctB64),c=>c.charCodeAt(0)); const pt=await crypto.subtle.decrypt({name:'AES-GCM',iv},key,ct); return new TextDecoder().decode(pt); }

  /* ── ECIES P-256 (keyed from WIF) ─────────────────────────────── */
  async function _sha256(str){ return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))); }
  function _pkcs8Wrap(b32){ const pre=new Uint8Array([0x30,0x41,0x02,0x01,0x00,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,0x3d,0x02,0x01,0x06,0x08,0x2a,0x86,0x48,0xce,0x3d,0x03,0x01,0x07,0x04,0x27,0x30,0x25,0x02,0x01,0x01,0x04,0x20]); const out=new Uint8Array(pre.length+32); out.set(pre); out.set(b32,pre.length); return out.buffer; }
  async function deriveEciesPub(wif){
    const seed=await _sha256(String(wif||'')+'bookstore_ecies');
    const priv=await crypto.subtle.importKey('pkcs8',_pkcs8Wrap(seed.slice(0,32)),{name:'ECDH',namedCurve:'P-256'},true,['deriveKey']);
    const jwk=await crypto.subtle.exportKey('jwk',priv);
    const pub=await crypto.subtle.importKey('jwk',{kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y,key_ops:[]},{name:'ECDH',namedCurve:'P-256'},true,[]);
    const raw=new Uint8Array(await crypto.subtle.exportKey('raw',pub));
    return btoa(String.fromCharCode(...raw));
  }
  async function eciesWrap(payloadB64, recipientPubB64){
    const rawPub=Uint8Array.from(atob(recipientPubB64),c=>c.charCodeAt(0));
    const recipPub=await crypto.subtle.importKey('raw',rawPub,{name:'ECDH',namedCurve:'P-256'},false,[]);
    const eph=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveKey']);
    const sk=await crypto.subtle.deriveKey({name:'ECDH',public:recipPub},eph.privateKey,{name:'AES-GCM',length:256},false,['encrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const ct=await crypto.subtle.encrypt({name:'AES-GCM',iv},sk,new TextEncoder().encode(payloadB64));
    const ephRaw=new Uint8Array(await crypto.subtle.exportKey('raw',eph.publicKey));
    return btoa(String.fromCharCode(...ephRaw))+'|'+btoa(String.fromCharCode(...iv))+'|'+btoa(String.fromCharCode(...new Uint8Array(ct)));
  }
  async function eciesUnwrap(wrapped, wif){
    const [ephB64,ivB64,ctB64]=String(wrapped||'').split('|');
    const seed=await _sha256(String(wif||'')+'bookstore_ecies');
    const priv=await crypto.subtle.importKey('pkcs8',_pkcs8Wrap(seed.slice(0,32)),{name:'ECDH',namedCurve:'P-256'},true,['deriveKey']);
    const ephPub=await crypto.subtle.importKey('raw',Uint8Array.from(atob(ephB64),c=>c.charCodeAt(0)),{name:'ECDH',namedCurve:'P-256'},false,[]);
    const sk=await crypto.subtle.deriveKey({name:'ECDH',public:ephPub},priv,{name:'AES-GCM',length:256},false,['decrypt']);
    const iv=Uint8Array.from(atob(ivB64),c=>c.charCodeAt(0));
    const ct=Uint8Array.from(atob(ctB64),c=>c.charCodeAt(0));
    return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv},sk,ct));
  }

  /* ── Book AES key storage — encrypted at rest (Phase 1.2) ──────────
   * Previously bc_v3_bs_key_{bookId} held the raw base64 AES key in plain
   * localStorage (XSS-readable, no backup format). Now wrapped with
   * bc.crypto.encrypt (AES keyed from the seller's WIF) under an 'ENC1:'
   * prefix. Legacy plaintext entries are migrated to the encrypted form
   * lazily on first read. */
  async function _setBookKey(bookId, aesKeyB64){
    const wif=myWif();
    if(wif && bc()?.crypto?.encrypt){
      try{ const enc=await bc().crypto.encrypt(aesKeyB64, wif, 'bookstore:key:'+bookId); bc().store.set(`bc_v3_bs_key_${bookId}`, 'ENC1:'+enc); return; }catch(_){}
    }
    bc().store.set(`bc_v3_bs_key_${bookId}`, aesKeyB64);
  }
  async function _getBookKey(bookId){
    const raw=bc()?.store?.get?.(`bc_v3_bs_key_${bookId}`);
    if(!raw) return null;
    if(raw.startsWith('ENC1:')){
      const wif=myWif(); if(!wif) return null;
      try{ const dec=await bc().crypto.decrypt(raw.slice(5), wif, 'bookstore:key:'+bookId); return typeof dec==='string'?dec:null; }catch(_){ return null; }
    }
    if(myWif()) _setBookKey(bookId, raw).catch(()=>{}); // lazy migrate legacy plaintext
    return raw;
  }

  /* ────────────── identity helpers ────────────────────────────── */
  function myAddr(){ return bc()?.wallet?.getAddress?.() || bc()?.identity?.getAddress?.() || ''; }
  function myWif(){ return bc()?.wallet?.getWif?.() || null; }
  function isWifMode(){ return !!myWif(); }
  function activePfId(){ try{ return bc()?.settings?.getActivePfId?.() || bc()?.store?.get?.('bc_v3_active_profile') || 'default'; }catch(_){ return 'default'; } }
  function storeId(){ return S.myStore?.storeId || STORE_ID_DEFAULT; }
  function anchorTag(tag){ try{ return bc()?.util?.addressFromHashtag?.(tag) || null; }catch(_){ return null; } }
  function bkAnchor(bookId){ return anchorTag('#bk_'+String(bookId).slice(0,12)); }
  function ordAnchor(orderId){ return anchorTag('#ord_'+String(orderId).slice(0,12)); }
  function storeAnchor(sid){ return anchorTag('#store_'+String(sid).slice(0,12)); }
  async function deriveAddr(scope){ const k=await bc()?.v2keys?.deriveChildKey?.(myWif(), scope); return k?.address || ''; }
  function bookStateScope(sid, bookId){ return ':bookstore:'+sid+':'+bookId; }
  function workerStateScope(sid, wAddr){ return ':bookstore:'+sid+':worker:'+wAddr; }

  /* ────────────── on-chain cover ─────────────────────────────── */
  // BOOK_COVER|2|bookId|storeId|sellerAddr|mimeType|sha256|imageHex|ts
  // imageHex = raw WebP/JPEG bytes as lowercase hex (2 chars per byte)
  // Anchors: #bk_<bookId12>, sellerAddr

  async function fetchOnChainCover(bookId, knownTxid){
    // Check cache first
    const cached=bc()?.store?.get?.(`bc_v3_bs_cover_${bookId}`);
    if(cached && cached.startsWith('data:')) return cached;
    let cov=null;
    // Fast path: snapshot already told us the exact BOOK_COVER txid — one fetchTx, no history scan
    if(knownTxid){
      const tx=await bc()?.v2data?.fetchTx?.(knownTxid).catch(()=>null);
      if(tx){ const rec=bc()?.v2data?._decodeOpReturn?.(tx)||''; if(rec.startsWith('BOOK_COVER')) cov={ parts: rec.split('|') }; }
    }
    // Fallback: scan chain by anchor — version-2 (single-record) covers only;
    // v3 chunked HQ covers are handled separately by fetchOnChainCoverHQ().
    if(!cov){
      const recs=await scanRecords(bkAnchor(bookId),'BOOK_COVER',10);
      cov=recs.find(r=>r.parts[1]==='2' && r.parts[2]===bookId);
    } else if(cov.parts[1]!=='2'){
      return null; // knownTxid pointed at something that isn't a v2 cover after all
    }
    if(!cov) return null;
    // BOOK_COVER|2|bookId|storeId|sellerAddr|mimeType|sha256|imageHex|ts
    const [,,, , ,mimeType,sha,imageHex]=cov.parts;
    if(!imageHex) return null;
    const bytes=imageFromHex(imageHex);
    // Soft integrity check: covers published before this sha-from-bytes fix
    // hashed the base64 string instead, so a mismatch alone isn't proof of
    // tampering — log only, don't hide an otherwise-valid legacy cover.
    if(sha){ const got=await sha256hexBytes(bytes).catch(()=>''); if(got && got!==sha) log(`Cover hash mismatch for ${bookId} (legacy record?) — showing anyway`); }
    const mime=mimeType||'image/webp';
    const dataUrl=imageBytesToDataUrl(bytes,mime);
    // Cache locally
    try{ bc().store.set(`bc_v3_bs_cover_${bookId}`,dataUrl); }catch(_){}
    return dataUrl;
  }

  // HQ cover (v3, chunked) — tries once per bookId per session; caches a
  // 'none' sentinel on failure so Discover doesn't re-scan history for every
  // rendered card, forever, for books that never published one.
  async function fetchOnChainCoverHQ(bookId){
    const cacheKey=`bc_v3_bs_cover_hq_${bookId}`;
    const cached=bc()?.store?.get?.(cacheKey);
    if(cached==='none') return null;
    if(cached && cached.startsWith('data:')) return cached;
    try{
      const recs=await scanRecords(bkAnchor(bookId),'BOOK_COVER',80);
      const hqRecs=recs.filter(r=>r.parts[1]==='3' && r.parts[2]===bookId);
      if(!hqRecs.length){ try{ bc().store.set(cacheKey,'none'); }catch(_){} return null; }
      // BOOK_COVER|3|bookId|storeId|sellerAddr|mimeType|sha256|total|index|chunkHex|ts
      const total=Number(hqRecs[0].parts[7]||0);
      if(!total){ try{ bc().store.set(cacheKey,'none'); }catch(_){} return null; }
      const parts=new Array(total).fill(null);
      let mime='image/webp', sha='';
      for(const r of hqRecs){
        const p=r.parts; const idx=Number(p[8]||-1);
        if(idx>=0 && idx<total) parts[idx]=p[9];
        mime=p[5]||mime; sha=p[6]||sha;
      }
      if(parts.some(p=>p==null)) return null; // incomplete — don't cache 'none', more chunks may still be confirming
      const bytes=imageFromHex(parts.join(''));
      if(sha){ const got=await sha256hexBytes(bytes).catch(()=>''); if(got && got!==sha){ log(`HQ cover hash mismatch for ${bookId} — ignoring`); try{ bc().store.set(cacheKey,'none'); }catch(_){} return null; } }
      const dataUrl=imageBytesToDataUrl(bytes,mime);
      try{ bc().store.set(cacheKey,dataUrl); }catch(_){}
      return dataUrl;
    }catch(_){ return null; }
  }

  /* ────────────── persistence ─────────────────────────────────── */
  function loadState(){
    const b=bc(); if(!b) return;
    S.myStore    = b.store.getJSON('bc_v3_bs_my_store', null);
    S.catalog    = b.store.getJSON('bc_v3_bs_catalog', {});
    S.library    = b.store.getJSON('bc_v3_bs_library', []);
    S.cart       = b.store.getJSON('bc_v3_bs_cart', {});
    S.seenStores = b.store.getJSON('bc_v3_bs_seen_stores', []);
    S.tab        = b.store.get('bc_v3_bs_tab') || 'discover';
  }
  function saveState(){
    const b=bc(); if(!b) return;
    b.store.setJSON('bc_v3_bs_my_store', S.myStore);
    b.store.setJSON('bc_v3_bs_catalog', S.catalog);
    b.store.setJSON('bc_v3_bs_library', S.library);
    b.store.setJSON('bc_v3_bs_cart', S.cart);
    b.store.setJSON('bc_v3_bs_seen_stores', S.seenStores);
    b.store.set('bc_v3_bs_tab', S.tab);
  }
  function coverFor(book){
    const id=book.id||book.bookId;
    if(!id) return book.coverUrl || placeholderCoverDataUrl(id, book.title);
    // Progressive: placeholder → default cover → HQ cover, each replacing the
    // last as it resolves (Phase 2). HQ lookup is cheap after the first miss
    // (negative-cached as 'none' inside fetchOnChainCoverHQ).
    const cachedHQ=bc()?.store?.get?.(`bc_v3_bs_cover_hq_${id}`);
    if(cachedHQ && cachedHQ!=='none' && cachedHQ.startsWith('data:')) return cachedHQ;
    if(cachedHQ!=='none') fetchOnChainCoverHQ(id).then(url=>{ if(url) render(); }).catch(()=>{});
    const cached=bc()?.store?.get?.(`bc_v3_bs_cover_${id}`);
    if(cached && cached.startsWith('data:')) return cached;
    // Trigger async on-chain fetch (renders when ready) — knownTxid (from the
    // indexer snapshot) skips the history scan entirely (S3 fix, phase 0).
    if(!cached && (book.hasOnChainCover || book.coverTxid)){
      fetchOnChainCover(id, book.coverTxid).then(url=>{ if(url) render(); }).catch(()=>{});
    }
    return book.coverUrl || placeholderCoverDataUrl(id, book.title);
  }

  /* ────────────── chain scanning / parsing ────────────────────── */
  // Returns [{ txid, record, parts, time }] — uses bulk fetch if fetchHistoryWithData available
  async function scanRecords(address, prefix, limit){
    if(!address) return [];
    const v2 = bc()?.v2data;
    if(!v2) return [];
    // ⚠ 2026-07-27 (docs/plans/anchor-scan-scaling-audit.md) — two bugs here:
    // fetchHistory* is ascending-by-height, so slice(0, limit) took the OLDEST
    // `limit` records (a book's CURRENT listing, its newest BOOK_LIST, fell out
    // of the window as soon as it had been re-priced enough times); and the
    // window was applied BEFORE the prefix filter, so a busy anchor could
    // return zero matches while plenty of matching records existed just
    // outside it. Now: filter first, then take the newest `limit`, newest
    // first. Every consumer either re-sorts by ts (resolveBook) or is
    // order-independent (chunk assembly by index, grant/order lookups).
    const _newest = (rows, n) => rows.slice(-(n || 50)).reverse();
    // Fast path: fetchHistoryWithData (1 history + 1 bulk POST)
    if(v2.fetchHistoryWithData){
      const hist = await v2.fetchHistoryWithData(address).catch(()=>[]);
      return _newest(hist.filter(row => !prefix || (row.op_return||'').startsWith(prefix)), limit)
        .map(row => ({ txid: row.tx_hash||row.txid, record: row.op_return||'', parts: (row.op_return||'').split('|'), time: row.time||0 }));
    }
    // Fallback: individual fetchTx — can't prefix-filter before fetching (the
    // record text IS what we're fetching), so the window has to come first;
    // still the newest end, and still bounded.
    const hist = await v2.fetchHistory?.(address).catch(()=>[]) || [];
    const out = [];
    for(const row of _newest(hist, limit)){
      const txid = row.tx_hash || row.txid; if(!txid) continue;
      const tx = await v2.fetchTx?.(txid).catch(()=>null); if(!tx) continue;
      const rec = v2._decodeOpReturn?.(tx) || '';
      if(prefix && !rec.startsWith(prefix)) continue;
      out.push({ txid, record:rec, parts:rec.split('|'), time:(row.time?row.time*1000:Date.now()) });
    }
    return out;
  }

  /* ── Prices (micropayments-1c-store-plan Ф1) ───────────────────── */
  // A book's price is { ccy, priceMinor, tolBps }: 'USD' cents (the default for
  // new listings) or 'SAT' (every v2 listing). pay-core.js holds the rules —
  // rounding, tolerance, the record formats; these helpers only adapt them to
  // BookMeta and to the quote cached in S.quote.
  const PC = () => (typeof window!=='undefined' && window.bc_pay) || null;
  function priceOfBook(b){
    const ccy = b?.ccy || 'SAT';
    const priceMinor = Number(b?.priceMinor ?? b?.priceSats ?? 0);
    return { ccy, priceMinor, tolBps: b?.tolBps ?? null };
  }
  // Sats `units` of a book cost at the cached quote; null for a cent price before a quote arrives.
  function satsNow(b, units){
    const { ccy, priceMinor } = priceOfBook(b);
    const n = priceMinor * (units||1);
    if(ccy==='SAT') return n;
    const P=PC(), q=S.quote;
    return (P && q) ? P.satsFor(n, ccy, q.satsPerUsd) : null;
  }
  function priceLabel(b){
    const { ccy, priceMinor } = priceOfBook(b);
    const P=PC();
    if(!P) return ccy==='SAT' ? priceMinor+' sats' : priceMinor+' '+ccy;
    if(ccy==='SAT') return P.formatPrice(priceMinor,'SAT');
    const sats=satsNow(b);
    return P.formatPrice(priceMinor, ccy) + (sats!=null ? ' ≈ '+P.formatPrice(sats,'SAT') : '');
  }
  async function refreshQuote(){
    try{
      const q = await bc()?.pay?.quote?.();
      if(!q) return;
      const changed = !S.quote || S.quote.satsPerUsd!==q.satsPerUsd;
      S.quote=q;
      if(changed && _container) render();
    }catch(_){ /* no rate: cent prices show without the sats hint, checkout says why */ }
  }

  // Parse a BOOK_LIST record (v2 sats, v3 currency) → BookMeta
  function parseList(parts, txid){
    const P=PC();
    const L = P ? P.parseBookList(parts.join('|')) : null;
    if(L){
      const coverUrl=hexToText(L.coverHex)||'';
      return {
        id:L.bookId, bookId:L.bookId, storeId:L.storeId, sellerAddr:L.sellerAddr, stateAddr:L.stateAddr,
        ccy:L.ccy, priceMinor:L.priceMinor, tolBps:L.tolBps, priceSats:L.ccy==='SAT'?L.priceMinor:null,
        payAddr:L.payAddr, subDays:L.subDays, inStock:L.inStock, listed:L.listed,
        category:hexToText(L.catHex)||'', title:hexToText(L.titleHex)||L.bookId, author:hexToText(L.authorHex)||'',
        coverUrl, preview:hexToText(L.previewHex), hasOnChainCover:!coverUrl,
        contentTxid:L.contentTxid, prevTxid:L.prevTxid, workerUrl:L.workerUrl, ts:L.ts, listTxid:txid,
      };
    }
    if(parts[1]!=='2') return { bookId:'' }; // a listing version this build does not understand — never misread it
    // BOOK_LIST|2|storeId|bookId|sellerAddr|stateAddr|price|payAddr|subDays|inStock|listed|catHex|titleHex|coverRefHex|previewHex|contentTxid|prevTxid|ts
    const [,,sid,bookId,sellerAddr,stateAddr,price,payAddr,subDays,inStock,listed,catHex,titleHex,coverHex,prevHex,contentTxid,prevTxid,ts]=parts;
    const cat=hexToText(catHex)||'';
    // coverHex empty means image is stored as BOOK_COVER on-chain
    const coverUrl=hexToText(coverHex)||'';
    const hasOnChainCover=!coverUrl; // no URL = look for BOOK_COVER record
    return {
      id:bookId, bookId, storeId:sid, sellerAddr, stateAddr,
      priceSats:Number(price||0), payAddr:payAddr||sellerAddr, subDays:Number(subDays||0),
      inStock:String(inStock)!=='0', listed:String(listed)==='1',
      category:cat, title:hexToText(titleHex)||bookId,
      coverUrl, preview:hexToText(prevHex), hasOnChainCover,
      contentTxid:contentTxid||'', prevTxid:prevTxid||'', ts:Number(ts||0), listTxid:txid,
    };
  }

  // Resolve the authoritative live state of a book via its state-coin (the v2 truth).
  // Returns { ...meta, status:'LIVE'|'OOS'|'DELISTED'|'UNKNOWN' } or null.
  async function resolveBook(bookId){
    const recs = await scanRecords(bkAnchor(bookId), 'BOOK_LIST', 40);
    const lists = recs.map(r=>parseList(r.parts, r.txid)).filter(b=>b.bookId===bookId);
    if(!lists.length) return null;
    const stateAddr = lists[0].stateAddr;
    // also gather DELIST candidates
    const delistRecs = await scanRecords(bkAnchor(bookId), 'BOOK_DELIST', 20);
    if(!stateAddr){ // legacy/no state-coin → latest record wins
      lists.sort((a,b)=>b.ts-a.ts);
      const latest=lists[0];
      const delisted = delistRecs.some(()=>true);
      return { ...latest, status: delisted?'DELISTED':(latest.inStock?'LIVE':'OOS') };
    }
    let unspent=[];
    try{ unspent = await bc()?.bsv?.fetchUtxos?.(stateAddr) || []; }catch(_){ unspent=[]; }
    if(!unspent.length){
      lists.sort((a,b)=>b.ts-a.ts);
      return { ...lists[0], status:'DELISTED' };
    }
    // The funding TX of the unspent state-coin = authoritative listing version.
    const liveTxid = unspent[0].txid;
    let live = lists.find(b=>b.listTxid===liveTxid);
    if(!live){
      const tx = await bc()?.v2data?.fetchTx?.(liveTxid).catch(()=>null);
      const rec = tx ? (bc()?.v2data?._decodeOpReturn?.(tx)||'') : '';
      if(rec.startsWith('BOOK_LIST')) live = parseList(rec.split('|'), liveTxid);
    }
    if(!live){ lists.sort((a,b)=>b.ts-a.ts); live=lists[0]; }
    return { ...live, status: live.inStock?'LIVE':'OOS' };
  }

  // ════════ Payment verification (S1 fix) ═══════════════════════
  // Before granting a decryption key, confirm a real BOOK_BUY transaction
  // exists on-chain with a P2PKH payment output ≥ live price → payAddr.
  // Price/payAddr are taken from resolveBook() (the state-coin's authoritative
  // live listing), NEVER from the buyer-supplied message — a malicious buyer
  // controls everything in the BS_BUY payload except the chain itself.
  // Returns { ok:true, buyTxid, priceSats } or { ok:false, reason }.
  async function verifyPaidOrder(bookId, buyerAddr, orderId, buyTxidHint){
    try{
      const book = await resolveBook(bookId);
      if(!book) return { ok:false, reason:'book not found on chain' };
      const payAddr = book.payAddr || book.sellerAddr;
      let buyTxid = buyTxidHint||'';
      if(!buyTxid){
        const recs = await scanRecords(ordAnchor(orderId), 'BOOK_BUY', 15);
        const rec = recs.find(r=>r.parts[2]===orderId);
        if(rec) buyTxid = rec.txid;
      }
      if(!buyTxid) return { ok:false, reason:'no BOOK_BUY tx found yet (unconfirmed?)' };
      const tx = await bc()?.v2data?.fetchTx?.(buyTxid).catch(()=>null);
      if(!tx) return { ok:false, reason:'BOOK_BUY tx not fetchable' };
      const rec = bc()?.v2data?._decodeOpReturn?.(tx) || '';
      if(!rec.startsWith('BOOK_BUY')) return { ok:false, reason:'tx is not a BOOK_BUY record' };
      // BOOK_BUY|2|orderId|storeId|bookId|buyerAddr|buyerEciesPub|priceSats|payTxid|ts
      const p = rec.split('|');
      const [,,recOrderId,,recBookId,recBuyerAddr] = p;
      if(recOrderId !== orderId) return { ok:false, reason:'orderId mismatch' };
      if(recBookId !== bookId) return { ok:false, reason:'bookId mismatch' };
      if(buyerAddr && recBuyerAddr !== buyerAddr) return { ok:false, reason:'buyerAddr mismatch' };
      // What the order must have paid. A sats listing: its price. A cent
      // listing: the price at the buyer's signed quote (carried in BOOK_BUY v3,
      // checked against the pinned oracle key, and only if it dates from when
      // the payment was made) or at the seller's current rate — whichever is
      // fewer sats — less the listing's tolerance (pay-core requiredSats).
      let price = Number(book.priceSats||0);
      if(priceOfBook(book).ccy!=='SAT'){
        const P=PC();
        if(!P) return { ok:false, reason:'pay-core.js not loaded — cannot price a cent listing' };
        const buy=P.parseBuyRecord(rec);
        let buyerRate=null;
        if(buy?.quote && await bc()?.pay?.verifyQuote?.(buy.quote)){
          const confirmedAt=Number(tx.blocktime||0);
          const seenAt=confirmedAt || Math.floor(Date.now()/1000);
          if(P.quoteUsableAt(buy.quote, seenAt, confirmedAt?7200:600)) buyerRate=buy.quote.satsPerUsd;
        }
        let sellerRate=null; try{ sellerRate=(await bc().pay.quote()).satsPerUsd; }catch(_){}
        price = P.requiredSats(priceOfBook(book), sellerRate, { buyerSatsPerUsd: buyerRate });
        if(price==null) return { ok:false, reason:'cannot price this order right now (no BSV/USD rate)' };
      }
      if(price > 0){
        const vouts = tx.vout || tx.outputs || [];
        const paid = vouts.some(o=>{
          const addrs = o.scriptPubKey?.addresses || (o.scriptPubKey?.address?[o.scriptPubKey.address]:[]);
          const sats = Math.round(Number(o.value||0)*1e8);
          return addrs.includes(payAddr) && sats>=price;
        });
        if(!paid) return { ok:false, reason:`no payment output ≥ ${price} sats → ${trimAddr(payAddr)}` };
      }
      return { ok:true, buyTxid, buyerAddr:recBuyerAddr, priceSats:price };
    }catch(e){ return { ok:false, reason:'verify error: '+(e?.message||e) }; }
  }

  // Anti-replay: an orderId is granted at most once (prevents a buyer replaying
  // the same paid BOOK_BUY tx to re-trigger UMS delivery / duplicate BOOK_GRANTs).
  function _grantedOrdersSet(){ try{ return new Set(bc()?.store?.getJSON?.('bc_v3_bs_granted_orders', [])||[]); }catch(_){ return new Set(); } }
  function _isOrderGranted(orderId){ return _grantedOrdersSet().has(orderId); }
  function _markOrderGranted(orderId){
    try{ const s=_grantedOrdersSet(); s.add(orderId); bc().store.setJSON('bc_v3_bs_granted_orders', [...s].slice(-500)); }catch(_){}
  }

  // ════════ Rating (Phase 4) — verified-purchase-only ═══════════
  // BOOK_RATE|1|bookId|raterAddr|stars(1-5)|commentHex|buyTxid|ts
  // Anchors: #bk_<id12>, raterAddr, sellerAddr, #BOOK_RATES (discovery)
  // One rating per address — the indexer keeps the latest and re-verifies
  // buyTxid itself before counting it, so a forged direct on-chain BOOK_RATE
  // (bypassing this client) can't inflate the aggregate.
  async function findOwnedOrder(bookId, raterAddr){
    try{
      const recs=await scanRecords(raterAddr,'BOOK_BUY',60);
      for(const r of recs){
        // BOOK_BUY|2|orderId|storeId|bookId|buyerAddr|buyerEciesPub|priceSats|payTxid|ts
        const p=r.parts;
        if(p[4]===bookId && p[5]===raterAddr){
          const v=await verifyPaidOrder(bookId, raterAddr, p[2], r.txid);
          if(v.ok) return { orderId:p[2], buyTxid:r.txid };
        }
      }
    }catch(_){}
    return null;
  }
  async function rateBook(bookId, stars){
    const me=myAddr(); if(!me){ toast('Connect wallet first.'); return; }
    if(!isWifMode()){ toast('Rating requires WIF mode (verified on-chain purchase).'); return; }
    stars=Math.max(1,Math.min(5,Math.round(Number(stars)||0)));
    S.busy='rate-'+bookId; render();
    try{
      const owned=await findOwnedOrder(bookId, me);
      if(!owned){ toast("You can only rate books you've actually purchased — no verified BOOK_BUY found for this address."); S.busy=''; render(); return; }
      const book=S.catalog[bookId]||S.discover.find(b=>b.bookId===bookId)||S.detailBook||{};
      const comment=((await _promptAsync('Optional short review (≤280 chars):',''))||'').slice(0,280);
      const rec=['BOOK_RATE','1',bookId,me,stars,textToHex(comment),owned.buyTxid,Date.now()].join('|');
      bc().outbox.addDraft({
        label:`Rate "${book.title||bookId}" — ${stars}★`, record:rec,
        anchors:[bkAnchor(bookId), me, book.sellerAddr, '#BOOK_RATES'].filter(Boolean),
        sats:0, type:'tx', source:'bookstore', step:'bookstore:rate',
        meta:{ kind:'rate', bookId, stars },
      });
      log(`Rating queued: ${stars}★ for "${book.title||bookId}"`);
    }catch(e){ log('Rate failed: '+(e?.message||e)); }
    S.busy=''; render();
  }

  // Reassemble + verify encrypted content from BOOK_CONTENT chunks on-chain.
  // knownTxids: optional array of contentTxids from the BOOK_GRANT/library — works before anchor confirms.
  async function fetchContent(bookId, knownTxids){
    let recs=[];
    // Primary: direct txid scan (works on unconfirmed / before bkAnchor propagates to WOC history)
    if(knownTxids?.length){
      for(const txid of knownTxids){
        const tx=await bc()?.v2data?.fetchTx?.(txid).catch(()=>null); if(!tx) continue;
        const rec=bc()?.v2data?._decodeOpReturn?.(tx)||'';
        if(!rec.startsWith('BOOK_CONTENT')) continue;
        recs.push({ txid, record:rec, parts:rec.split('|') });
      }
    }
    // Fallback: scan via bkAnchor (confirmed TXs only via WOC history)
    if(!recs.length){
      recs = await scanRecords(bkAnchor(bookId), 'BOOK_CONTENT', 60);
    }
    const chunks = recs.map(r=>{
      // BOOK_CONTENT|2|bookId|storeId|sellerAddr|total|index|sha256|encChunkHex|ts
      const p=r.parts; return { bookId:p[2], total:Number(p[5]||1), index:Number(p[6]||0), sha256:p[7], data:hexToText(p[8]) };
    }).filter(c=>c.bookId===bookId);
    if(!chunks.length) throw new Error('No on-chain content found for '+bookId+'. Chunks may still be unconfirmed — try again in a few minutes.');
    const total=chunks[0].total;
    const parts=new Array(total).fill(null);
    for(const c of chunks){ if(c.index>=0 && c.index<total) parts[c.index]=c.data; }
    if(parts.some(p=>p==null)) throw new Error('Missing content chunks ('+parts.filter(p=>p==null).length+'/'+total+')');
    const encText=parts.join('');
    const want=chunks.find(c=>c.sha256)?.sha256;
    if(want && await sha256hex(encText)!==want) throw new Error('Content hash mismatch (corrupt/tampered)');
    return encText;
  }

  /* ════════════════ EXECUTOR (custom TX builder) ═══════════════════
   * Registered globally so the shell's broadcastDraft can call it for
   * bookstore_buy / bookstore_state_action drafts even after unmount.
   * Builds: [state-coin inputs] + [funding input] → OP_RETURN + payment
   *         + 1-sat anchors + (new state-coin) + change.
   */
  window.__v3BookstoreExecuteDraft = async function(draft){
    const b = bc(); if(!b) throw new Error('Book Store context unavailable');
    const SDK = b.util && b.util.sdk;
    if(!SDK) throw new Error('BSV SDK unavailable (need liquid_fast context)');
    const { Transaction, P2PKH, Script, PrivateKey } = SDK;
    const wif = b.wallet?.getWif?.(); if(!wif) throw new Error('WIF required');
    const pk  = PrivateKey.fromWif(wif);
    const me  = pk.toAddress().toString();
    const m   = draft.meta || {};

    const tx = new Transaction();
    let totalIn = 0;
    // P2PKH().unlock(key) alone is only enough when tx.addInput() also carries a
    // full sourceTransaction (so tx.sign() can walk back to the real prevout) — no
    // sourceTransaction is fetched here, only sourceTXID/sourceOutputIndex, so the
    // template needs sourceSatoshis + lockingScript passed explicitly or tx.sign()
    // throws "sourceSatoshis or sourceTransaction is required" (real bug, found
    // 2026-07-21 live-testing B1: every bookstore_buy/state_action spend was broken
    // this way). Same fix shape as contracts.js's _executeContractsDraft rewrite —
    // see contracts-token-executor-fromwif-bug.md.
    const _addInput = (utxo, key) => {
      const lockScript = new P2PKH().lock(key.toAddress().toString());
      tx.addInput({ sourceTXID:utxo.txid, sourceOutputIndex:utxo.vout, sourceSatoshis:utxo.satoshis,
                    unlockingScriptTemplate:new P2PKH().unlock(key, 'all', false, utxo.satoshis, lockScript) });
      totalIn += Number(utxo.satoshis||0);
    };

    // (1) State-coin inputs (spend = authorize update/delist/revoke)
    for(const sc of (m.spendCoins||[])){
      const ck = await b.v2keys.deriveChildKey(wif, sc.scope);
      const cpk = PrivateKey.fromWif(ck.wif);
      let coins=[]; try{ coins = await b.bsv.fetchUtxos(sc.address); }catch(_){ coins=[]; }
      if(!coins.length) throw new Error('State-coin not found ('+trimAddr(sc.address)+') — already updated or unconfirmed');
      _addInput(coins[0], cpk);
    }
    // ── Outputs (change added last, after funding is sized) ──
    let totalOut = 0, nOut = 0;
    // OP_RETURN
    tx.addOutput({ satoshis:0, lockingScript:Script.fromASM('OP_FALSE OP_RETURN '+textToHex(draft.record)) }); nOut++;
    // Payment to seller (atomic buy)
    if(m.payAddr && Number(m.priceSats)>0){ tx.addOutput({ satoshis:Number(m.priceSats), lockingScript:new P2PKH().lock(m.payAddr) }); totalOut+=Number(m.priceSats); nOut++; }
    // 1-sat anchors
    for(const a of (draft.anchors||[])){
      let addr=null;
      if(typeof a==='string' && a.startsWith('#')) addr=b.util.addressFromHashtag(a);
      else if(typeof a==='string' && /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(a)) addr=a;
      if(addr){ tx.addOutput({ satoshis:1, lockingScript:new P2PKH().lock(addr) }); totalOut+=1; nOut++; }
    }
    // New state-coin (publish handled by normal path; update/markOOS recreate here)
    if(m.newStateAddr){ tx.addOutput({ satoshis:1, lockingScript:new P2PKH().lock(m.newStateAddr) }); totalOut+=1; nOut++; }

    // (2) Funding inputs from my main address — greedy multi-UTXO (S7 fix: was
    // funds[0]-only, so a wallet whose largest/first UTXO was small threw a
    // false "Low funds" even with plenty of sats spread across several coins).
    // fetchUtxos() already excludes anything bc_v3_spent_utxos still remembers
    // (30min TTL) — we extend that tracker below so a fast follow-up purchase
    // from this tab doesn't reuse the same coin before the indexer catches up.
    let funds=[]; try{ funds = (await b.bsv.fetchUtxos(me)).filter(u => Number(u.satoshis) > 1); /* 1-sat coins may be NFTs, never money */ }catch(e){ throw new Error('No funding UTXOs: '+e.message); }
    if(!funds.length) throw new Error('No funding UTXOs at '+trimAddr(me));
    const recHexLen = textToHex(draft.record).length;
    const spendCount = (m.spendCoins?.length || 0);
    const fundingUtxos = [];
    // Miner fee from the live ARC policy (bc.fees: 1h cache, 0.1 sat/B fallback).
    // Was `ceil(size*0.1) + 350` — the flat +350 was ~85% of what a purchase
    // cost (micropayments-1c-store-plan Ф0.1). The size counts the change
    // output too (+1), because without the old margin a 35-byte miss can put
    // the fee under the policy minimum.
    const { satPerByte } = await b.fees.getRate();
    let fee = 0, change = -1;
    for(const utxo of funds){
      _addInput(utxo, pk); fundingUtxos.push(utxo);
      const nIn = spendCount + fundingUtxos.length;
      const estSize = 10 + nIn*150 + (nOut+1)*35 + Math.ceil(recHexLen/2);
      fee = Math.ceil(estSize*satPerByte);
      change = totalIn - totalOut - fee;
      if(change >= 0) break;
    }
    if(change < 0) throw new Error(`Low funds: ${totalIn} in across ${fundingUtxos.length} UTXO(s), need ~${totalOut+fee}`);
    // BSV has no 546-sat dust floor (every anchor here is a 1-sat output), so
    // keep any change at all instead of burning up to 545 sats into the fee.
    if(change >= 1) tx.addOutput({ satoshis:change, lockingScript:new P2PKH().lock(me) });

    await tx.sign();
    const hex = tx.toHex();
    const txidRaw = await b.bsv.broadcast(hex);
    const txid = String(txidRaw).replace(/^"+|"+$/g,'');
    // Broadcast-verify: bc.bsv.broadcast() already only returns a regex-matched
    // 64-hex txid or throws, but guard here too in case that contract changes.
    if(!/^[a-f0-9]{64}$/i.test(txid)) throw new Error('Broadcast did not return a valid txid: '+String(txidRaw).slice(0,120));
    // Mark every funding UTXO we just consumed as spent immediately, so the
    // next bookstore action in this tab (e.g. buying a second book right
    // after) doesn't pick the same coin before WOC's own index catches up.
    for(const u of fundingUtxos){
      try{
        const KEY='bc_v3_spent_utxos';
        const list=JSON.parse(localStorage.getItem(KEY)||'[]').filter(x=>Date.now()-x.t<30*60*1000);
        list.push({ k:`${u.txid}:${u.vout}`, t:Date.now() });
        localStorage.setItem(KEY, JSON.stringify(list));
      }catch(_){}
    }
    return { txid };
  };

  /* ════════════════════ ACTIONS ════════════════════════════════ */

  /* ── Cart ─────────────────────────────────────────────────────── */
  function addToCart(book){
    S.cart[book.id||book.bookId] = {
      bookId:book.id||book.bookId, storeId:book.storeId, sellerAddr:book.sellerAddr,
      payAddr:book.payAddr||book.sellerAddr, title:book.title, workerUrl:book.workerUrl||'',
      ...priceOfBook(book), priceSats:priceOfBook(book).ccy==='SAT'?priceOfBook(book).priceMinor:null,
    };
    saveState(); render();
  }
  function removeFromCart(id){ delete S.cart[id]; saveState(); render(); }
  function clearCart(){ S.cart={}; saveState(); render(); }

  // A seller whose store points at an https paywall worker sells directly:
  // the tab signs the payment, the worker verifies it (full SPV), broadcasts
  // it and answers with the key — seconds, no Outbox, no indexer
  // (micropayments-1c-store-plan Ф2). A wss:// or empty URL means the old path.
  function workerUrlOf(item){
    const u = item.workerUrl || S.storesMeta[item.storeId]?.workerUrl || '';
    return /^https:\/\//.test(u) ? u.replace(/\/+$/,'') : '';
  }

  function _upsertLibrary(entry){
    const i=S.library.findIndex(l=>l.bookId===entry.bookId && (l.orderId===entry.orderId || !l.wrappedKey));
    if(i>=0) S.library[i]={ ...S.library[i], ...entry }; else S.library.push(entry);
  }

  // Poll a 202 (pending / waiting for a block) until the worker has the key.
  async function _pollOrder(workerUrl, orderId, bookId){
    for(let i=0;i<60;i++){
      await new Promise(r=>setTimeout(r, i<12?5000:30000));
      const r=await bc()?.pay?.orderStatus?.(workerUrl, orderId);
      if(r?.status===200 && r.body?.grant?.wrappedKey){
        _upsertLibrary({ bookId, orderId, wrappedKey:r.body.grant.wrappedKey, expiresAt:r.body.grant.expiresAt||0, receipt:r.body.receipt||null, receiptSig:r.body.receiptSig||'', workerPub:r.body.workerPub||'' });
        saveState(); log(`Key received for order ${orderId.slice(0,12)}…`); render(); return true;
      }
      if(r && r.status>=400 && r.status!==404) { log(`Order ${orderId.slice(0,12)}…: ${r.body?.reason||r.status}`); return false; }
    }
    return false;
  }

  // 'ok' | 'cancelled' | 'failed' (nothing spent) | 'fallback' (worker won't sell it: use the Outbox path)
  async function directCheckout(item, priced, workerUrl){
    const b=bc(), P=PC();
    const me=myAddr(), wif=myWif();
    const eciesPub = await deriveEciesPub(wif).catch(()=>'');
    if(!eciesPub){ toast('Could not derive your reading key.'); return 'failed'; }
    const orderId='ord_'+uid(), ts=Date.now(), sats=priced.sats;
    const cents = priced.quote ? P.minorFor(sats,'USDm',priced.quote.satsPerUsd)/1000 : null;
    // pocket first; the main wallet only with an explicit OK
    const bal = await b.pay.pocketBalance().catch(()=>({ sats:0 }));
    const from = bal.sats >= sats + 300 ? 'pocket' : 'main';
    const auto = from==='pocket' && cents!=null ? await b.pay.autoPayAllowed(cents) : { ok:false };
    if(!auto.ok){
      const src = from==='pocket' ? 'your micropayment pocket' : 'your main wallet';
      const ok = await _confirmAsync(`Buy "${item.title}" for ${priced.label}?\n\nPaid from ${src}. The seller's worker checks the payment and sends the key in seconds.`);
      if(!ok) return 'cancelled';
    }
    const record = P.buildBuyRecord('BOOK', { orderId, storeId:item.storeId||STORE_ID_DEFAULT, bookId:item.bookId, buyerAddr:me, buyerEciesPub:eciesPub,
      priceSats:sats, quote:priced.quote?.verified?priced.quote:null, ts });
    let built;
    try{ built = await b.pay.buildPayment({ outputs:[{ address:item.payAddr||item.sellerAddr, satoshis:sats }], record, from }); }
    catch(e){ toast(e?.code==='LOW_FUNDS' ? e.message+' — top up the pocket (Cart → Pocket) or the wallet.' : 'Could not build the payment: '+(e?.message||e)); return 'failed'; }
    S.busy='buy'; render();
    const r = await b.pay.submit(workerUrl, item.bookId, { orderId, beefHex:built.beefHex });
    S.busy='';
    if(r.status===200 || r.status===202 || r.status===0){
      // 200 delivered · 202 the worker has it and broadcast it · 0 unknown (network) — the coins may be spent either way
      b.pay.commitPayment(built);
      S.pocket=null; // re-read the balance on next render
      if(auto.ok && r.status!==0) b.pay.recordAutoSpend(cents);
      _upsertLibrary({ bookId:item.bookId, orderId, wrappedKey:r.body?.grant?.wrappedKey||'', encContent:'', sellerAddr:item.sellerAddr, storeId:item.storeId,
        ts, expiresAt:r.body?.grant?.expiresAt||0, workerUrl, txid:built.txid, receipt:r.body?.receipt||null, receiptSig:r.body?.receiptSig||'', workerPub:r.body?.workerPub||'' });
      delete S.cart[item.bookId]; saveState();
      if(r.status===200){ log(`Bought "${item.title}" — ${priced.label} · tx ${built.txid.slice(0,12)}…`); toast('Purchased — ready to read.'); }
      else { log(`Payment for "${item.title}" sent (${r.body?.status||'checking'}) — key arrives when confirmed.`); toast(r.body?.reason||'Payment sent — the key arrives shortly.'); _pollOrder(workerUrl, orderId, item.bookId); }
      return 'ok';
    }
    // refused at or before broadcast: nothing was spent
    log(`Direct purchase refused (${r.status}): ${r.body?.reason||''}`);
    if(r.status===404 || r.status===503) return 'fallback';
    toast('Purchase refused: '+(r.body?.reason||('HTTP '+r.status)));
    return 'failed';
  }

  async function checkoutItem(item){
    const me = myAddr();
    if(!me){ toast('Connect wallet first.'); return; }
    if(!isWifMode()){ toast('Buying requires WIF mode (atomic pay+record).'); return; }
    const wif = myWif();
    const workerUrl = workerUrlOf(item);
    if(workerUrl && bc()?.pay?.buildPayment && PC()){
      let pricedDirect;
      try{ pricedDirect = await bc().pay.priceOf(item); }catch(e){ toast('Cannot price this book right now: '+(e?.message||e)); return; }
      const res = await directCheckout(item, pricedDirect, workerUrl);
      if(res!=='fallback') return;
      log('Worker does not sell this book — falling back to an Outbox purchase.');
    }
    const eciesPub = await deriveEciesPub(wif).catch(()=>'');
    const orderId = 'ord_'+uid();
    const ts = Date.now();
    // The sats are fixed HERE, at the current quote; a cent price carries the
    // signed quote in the record so the seller can re-check it later.
    let priced;
    try{
      priced = bc()?.pay ? await bc().pay.priceOf(item) : { sats:Number(item.priceSats||0), quote:null, label:item.priceSats+' sats' };
    }catch(e){ toast('Cannot price this book right now: '+(e?.message||e)); return; }
    const sats = Number(priced.sats);
    if(!(sats>0)){ toast('This book has no valid price.'); return; }
    const P=PC();
    const record = P
      ? P.buildBuyRecord('BOOK', { orderId, storeId:item.storeId||STORE_ID_DEFAULT, bookId:item.bookId, buyerAddr:me, buyerEciesPub:eciesPub,
          priceSats:sats, quote:priced.quote?.verified?priced.quote:null, ts })
      : ['BOOK_BUY','2',orderId,item.storeId||STORE_ID_DEFAULT,item.bookId,me,eciesPub,sats,'self',ts].join('|');
    const draft = bc().outbox.addDraft({
      label:`Buy "${item.title}" — ${priced.label}`,
      record,
      anchors:[ordAnchor(orderId), item.sellerAddr, me].filter(Boolean),
      sats, type:'tx', source:'bookstore',
      step:'bookstore:buy', plannedActionKind:'bookstore_buy',
      meta:{ kind:'buy', bookId:item.bookId, orderId, storeId:item.storeId, payAddr:item.payAddr||item.sellerAddr, priceSats:sats, sellerAddr:item.sellerAddr },
    });
    // optimistic pending library entry
    if(!S.library.find(l=>l.bookId===item.bookId && !l.wrappedKey)){
      S.library.push({ bookId:item.bookId, orderId, wrappedKey:'', encContent:'', sellerAddr:item.sellerAddr, storeId:item.storeId, ts, expiresAt:0 });
    }
    log(`Queued purchase of "${item.title}" → broadcast from Outbox`);
    // UMS fast-path: only ask the seller for the key AFTER the payment TX has
    // actually broadcast (S1 — sending BS_BUY at draft-time let a buyer request
    // a free key before ever paying). Polls the draft's own status; safe no-op
    // if the draft is rejected/fails.
    if(item.sellerAddr && draft?.id) _waitForBroadcastThenRequestGrant(draft.id, item, orderId, eciesPub);
    delete S.cart[item.bookId];
    saveState();
  }
  async function _waitForBroadcastThenRequestGrant(draftId, item, orderId, eciesPub){
    for(let i=0;i<40;i++){
      await new Promise(r=>setTimeout(r,3000));
      const d = await bc()?.outbox?.get?.(draftId).catch(()=>null);
      if(!d) return;
      if(d.status==='sent'){
        const got = await umsRequestGrant(item, orderId, eciesPub, d.txid);
        if(got){ S.tab='library'; render(); }
        return;
      }
      if(d.status==='failed' || d.status==='rejected') return;
    }
  }
  async function checkout(){
    const items = Object.values(S.cart);
    if(!items.length) return;
    for(const it of items){ await checkoutItem(it); }
    S.tab='library'; saveState(); render();
    bc()?.outbox && window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
  }

  /* ── Buyer: scan grants + read ───────────────────────────────── */
  async function scanGrants(){
    const me=myAddr(); if(!me){ S.scanStatus='Connect wallet first.'; render(); return; }
    S.scanStatus='Scanning chain…'; S.busy='scan-grants'; render();
    try{
      const addrs=[me];
      const wif=myWif();
      if(wif){ const la=await deriveAddr(':bookstore:library'); if(la) addrs.push(la); }
      let found=0;
      for(const addr of addrs){
        const recs=await scanRecords(addr,'BOOK_GRANT',60);
        for(const r of recs){
          // BOOK_GRANT|2|orderId|storeId|bookId|buyerAddr|wrappedKeyHex|contentTxid|expiresAt|ts
          const p=r.parts; const [,,orderId,sid,bookId,buyerAddr,wrappedHex,,expiresAt,ts]=p;
          if(buyerAddr!==me) continue;
          // BOOK_GRANT|2|orderId|storeId|bookId|buyerAddr|wrappedKeyHex|contentTxid|expiresAt|ts
          const contentTxidField=p[7]||'';
          const wrapped=hexToText(wrappedHex||'');
          let e=S.library.find(l=>l.bookId===bookId && (l.orderId===orderId||!l.wrappedKey)) || S.library.find(l=>l.bookId===bookId);
          if(e){ e.wrappedKey=wrapped; e.orderId=orderId||e.orderId; e.expiresAt=Number(expiresAt||0); e.storeId=sid||e.storeId;
                 if(contentTxidField && !e.contentTxids) e.contentTxids=[contentTxidField]; }
          else { S.library.push({ bookId, orderId:orderId||'', wrappedKey:wrapped, encContent:'', sellerAddr:'', storeId:sid||'',
                                   ts:Number(ts||Date.now()), expiresAt:Number(expiresAt||0),
                                   contentTxids:contentTxidField?[contentTxidField]:[] }); }
          found++;
        }
      }
      // Direct purchases (micropayments-1c-store-plan Ф2) leave no BOOK_GRANT on
      // chain unless the seller's worker writes one. The payment's own BOOK_BUY
      // (in the main or the pocket address history — whichever paid) names the
      // order; its worker hands the key back again (wrapped to this wallet's own
      // reading key, so it is useless to anyone who asks for it).
      if(PC() && bc()?.pay?.orderStatus){
        const buyAddrs=[me];
        try{ const pk=await bc().pay.pocketKey(); if(pk?.address) buyAddrs.push(pk.address); }catch(_){}
        for(const addr of buyAddrs){
          const buys=await scanRecords(addr,'BOOK_BUY',60).catch(()=>[]);
          for(const r of buys){
            const b=PC().parseBuyRecord(r.parts.join('|'));
            if(!b || b.v<3 || b.buyerAddr!==me) continue;
            if(S.library.find(l=>l.orderId===b.orderId && l.wrappedKey)) continue;
            const book=await resolveBook(b.bookId).catch(()=>null);
            await loadStoresMeta([b.storeId]).catch(()=>{});
            const wurl=workerUrlOf({ workerUrl:book?.workerUrl, storeId:b.storeId });
            if(!wurl) continue;
            const res=await bc().pay.orderStatus(wurl, b.orderId);
            if(res.status===200 && res.body?.grant?.wrappedKey){
              _upsertLibrary({ bookId:b.bookId, orderId:b.orderId, wrappedKey:res.body.grant.wrappedKey, encContent:'', sellerAddr:book?.sellerAddr||'',
                storeId:b.storeId, ts:b.ts||Date.now(), expiresAt:res.body.grant.expiresAt||0, workerUrl:wurl, txid:r.txid });
              found++;
            }
          }
        }
      }
      S.scanStatus = found?`Found ${found} grant(s).`:'No grants found yet.';
      log(`Grant scan: ${found} found`);
      saveState();
    }catch(e){ S.scanStatus='Scan failed: '+(e?.message||e); }
    S.busy=''; render();
  }

  async function readBook(bookId){
    const entry=S.library.find(l=>l.bookId===bookId);
    const sample=SAMPLE_BOOKS.find(s=>s.id===bookId);
    if(sample && (!entry||!entry.wrappedKey)){ S.readerBook={ title:sample.title, content:sample.fullContent }; render(); return; }
    if(!entry){ toast('Not in your library.'); return; }
    if(entry.expiresAt && Date.now()>entry.expiresAt){ toast('Access expired — renew the subscription.'); return; }
    if(!entry.wrappedKey){ toast('No access key yet — waiting for the seller/worker grant. Try "Scan grants".'); return; }
    const wif=myWif(); if(!wif){ toast('WIF mode required to decrypt.'); return; }
    S.busy='read-'+bookId; render();
    try{
      const aesKey=await eciesUnwrap(entry.wrappedKey, wif);
      let encText=entry.encContent;
      if(!encText){ encText=await fetchContent(bookId, entry.contentTxids); entry.encContent=encText; saveState(); }
      const content=await aesDecrypt(encText, aesKey);
      const book=S.catalog[bookId]||S.discover.find(b=>b.bookId===bookId)||{title:bookId};
      S.readerBook={ title:book.title||bookId, content };
      log(`Decrypted "${book.title||bookId}"`);
    }catch(e){ toast('Decrypt failed: '+(e?.message||e)); log('Decrypt error: '+(e?.message||e)); }
    S.busy=''; render();
  }

  async function renewSub(bookId){
    const entry=S.library.find(l=>l.bookId===bookId); if(!entry) return;
    const book=await resolveBook(bookId);
    if(!book){ toast('Book not found on chain.'); return; }
    addToCart(book); S.tab='cart'; render();
  }

  /* ── Discover (multi-seller) ─────────────────────────────────── */
  // Bookstore snapshot cache
  let _bsSnap = null, _bsSnapTs = 0;
  async function _getBsSnap() {
    if(_bsSnap && (Date.now()-_bsSnapTs) < 5*60*1000) return _bsSnap;
    try { const r=await fetch(window.__v3?.bc?.net?.customSnapshotUrl?.('bookstore') || '/public-index/snapshot/bookstore'); if(r.ok){ _bsSnap=await r.json(); _bsSnapTs=Date.now(); } } catch {}
    return _bsSnap;
  }

  async function loadDiscover(force){
    S.discoverStatus='Loading marketplace…'; S.busy='discover'; render();
    try{
      // Try snapshot first (fast path)
      const snap = await _getBsSnap();
      if(snap?.books && Object.keys(snap.books).length) {
        // status comes from the indexer's own state-coin check (Phase 0) — hide DELISTED
        // from the fast-path grid the same way resolveBook() would on-demand.
        S.discover = Object.values(snap.books).filter(b=>b.listed && b.status!=='DELISTED').sort((a,b)=>b.ts-a.ts);
        // Merge store names + known on-chain cover txid from snapshot
        for(const b of S.discover) {
          if(snap.stores[b.storeId]) b.storeName = snap.stores[b.storeId].name;
          b.hasOnChainCover = !!b.coverTxid;
        }
        S.discoverStatus = S.discover.length ? '' : 'No public books yet.';
        S.busy=''; render();
        if(!force) return;
      }
      const out=[]; const seen=new Set();
      // (a) public feed
      const pub=await scanRecords(anchorTag('#BOOK_LIST'),'BOOK_LIST',60);
      for(const r of pub){ const b=parseList(r.parts,r.txid); if(b.listed && !seen.has(b.bookId)){ seen.add(b.bookId); out.push(b); } }
      // (b) stores opened by link
      for(const sid of S.seenStores){
        const recs=await scanRecords(storeAnchor(sid),'BOOK_LIST',40);
        for(const r of recs){ const b=parseList(r.parts,r.txid); if(!seen.has(b.bookId)){ seen.add(b.bookId); out.push(b); } }
      }
      // dedupe to latest ts per book
      const byId={}; for(const b of out){ if(!byId[b.bookId]||b.ts>byId[b.bookId].ts) byId[b.bookId]=b; }
      S.discover=Object.values(byId).sort((a,b)=>b.ts-a.ts);
      S.discoverStatus=S.discover.length?'':'No public books yet — open one by its link, or publish your own.';
      // Load store metadata (names, DNS) for discovered storeIds
      const storeIds=[...new Set(S.discover.map(b=>b.storeId).filter(Boolean))];
      await loadStoresMeta(storeIds).catch(()=>{});
      // Populate seller profile cache
      loadSellerProfiles();
    }catch(e){ S.discoverStatus='Load failed: '+(e?.message||e); }
    S.busy=''; render();
  }

  async function openBookDetail(bookId){
    S.busy='detail'; S.detailBook={ bookId, loading:true }; _ctx?.setParams?.([bookId]); render();
    try{
      let book=await resolveBook(bookId);
      if(!book) book=S.discover.find(b=>b.bookId===bookId)||SAMPLE_BOOKS.find(s=>s.id===bookId);
      if(book && book.storeId && book.storeId!=='sample' && !S.seenStores.includes(book.storeId)){ S.seenStores.push(book.storeId); saveState(); }
      // resolveBook() reads the state-coin's live BOOK_LIST only — rating/category
      // aggregates live in the snapshot, so carry them over from the Discover cache.
      if(book){ const disc=S.discover.find(b=>b.bookId===bookId); if(disc?.rating) book.rating=disc.rating; if(disc?.category && !book.category) book.category=disc.category; }
      S.detailBook=book?{...book,loading:false}:{bookId,notFound:true};
    }catch(e){ S.detailBook={ bookId, error:e?.message||String(e) }; }
    S.busy=''; render();
  }
  function closeDetail(){ S.detailBook=null; _ctx?.setParams?.([]); render(); }

  /* ── Seller: store identity ──────────────────────────────────── */
  async function saveStoreIdentity(){
    const me=myAddr(); if(!me){ toast('Connect wallet first.'); return; }
    const g=id=>(_container.querySelector('#'+id)?.value||'').trim();
    const ms = S.myStore || { storeId:'store_'+uid() };
    ms.storeName     = g('bs-store-name') || ms.storeName || 'My Book Store';
    ms.sellerAddr    = me;
    ms.pfId          = activePfId();
    ms.dnsName        = g('bs-store-dns');
    ms.payAddr        = g('bs-store-pay') || me;
    ms.workerUrl      = g('bs-store-worker');
    ms.workerEciesPub = g('bs-store-worker-pub');
    ms.workerFeePct   = Math.max(0, Math.min(50, parseFloat(g('bs-store-worker-fee')||'0')||0));
    ms.storeId       = ms.storeId || ('store_'+uid());
    S.myStore=ms; saveState();
    // Publish BOOK_STORE (normal OP_RETURN path)
    const ts=Date.now();
    const record=['BOOK_STORE','2',ms.storeId,me,ms.pfId,'', textToHex(ms.storeName), textToHex(''), ms.dnsName||'', ms.workerUrl||'', ms.workerEciesPub||'', ts].join('|');
    bc().outbox.addDraft({
      label:`Publish store "${ms.storeName}"`, record,
      anchors:['#BOOK_STORES', me, storeAnchor(ms.storeId)].filter(Boolean),
      sats:0, type:'tx', source:'bookstore', step:'bookstore:store',
      meta:{ kind:'store', storeId:ms.storeId },
    });
    log(`Store identity saved & queued: ${ms.storeName}`);
    render();
  }

  /* ── Seller: add (publish) book ──────────────────────────────── */
  async function addBook(){
    if(!S.myStore){ toast('Save your store identity first.'); return; }
    const me=myAddr(); const wif=myWif();
    if(!me){ toast('Connect wallet.'); return; }
    const g=id=>(_container.querySelector('#'+id)?.value||'').trim();
    const title=g('bs-a-title'), author=g('bs-a-author')||'Anonymous';
    // Price unit: '¢' (default), '$' or 'sat'. Cents are what a person means by
    // "one cent"; sats stay available for anyone who wants a fixed coin amount.
    const unit=g('bs-a-ccy')||'c';
    const rawPrice=g('bs-a-price');
    const ccy = unit==='sat' ? 'SAT' : 'USD';
    const price = unit==='usd' ? Math.round(parseFloat(rawPrice||'0')*100) : parseInt(rawPrice||'0',10);
    const subDays=parseInt(g('bs-a-subdays')||'0',10)||0;
    const preview=g('bs-a-preview'), content=g('bs-a-content'), coverUrl=g('bs-a-cover-url');
    const category=g('bs-a-category')||'';
    const listed=!!_container.querySelector('#bs-a-listed')?.checked;
    const wantHqCover=!!_container.querySelector('#bs-a-cover-hq')?.checked;
    const coverFile=_container.querySelector('#bs-a-cover-file')?.files?.[0]||null;
    if(!title||!Number.isSafeInteger(price)||price<=0){ toast('Title and positive price required.'); return; }
    if(!content){ toast('Full content required.'); return; }

    S.busy='add-book'; render();
    try{
      const sid=S.myStore.storeId;
      const bookId='bk_'+uid();
      const payAddr=S.myStore.payAddr||me;
      // encrypt
      const aesKey=await aesGenKey();
      const encText=await aesEncrypt(content, aesKey);
      await _setBookKey(bookId, aesKey);
      bc().store.set(`bc_v3_bs_enc_${bookId}`, encText);
      // cover — on-chain WebP in BOOK_COVER record
      const coverImg=_container.querySelector('#bs-a-cover-preview');
      const covData=(coverImg?.style.display!=='none' && coverImg?.src?.startsWith('data:'))?coverImg.src:'';
      let onChainCoverTxid='', hasOnChainCover=false;
      let finalCover = covData ? '' : coverUrl;
      // Store cover locally as cache
      if(covData) bc().store.set(`bc_v3_bs_cover_${bookId}`, covData);
      // Extract raw bytes for on-chain publication
      let imageBytes=null, mimeType='image/webp';
      if(covData && covData.startsWith('data:')){
        try{
          const b64=covData.split(',')[1]||'';
          imageBytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
          mimeType=covData.split(';')[0].split(':')[1]||'image/webp';
        }catch(_){}
      }
      // state-coin address
      const stateAddr = wif ? await deriveAddr(bookStateScope(sid, bookId)) : '';
      // content sha + chunks
      const sha=await sha256hex(encText);
      const chunks=[]; for(let i=0;i<encText.length;i+=CONTENT_CHUNK) chunks.push(encText.slice(i,i+CONTENT_CHUNK));
      const total=chunks.length;
      const hasCover=!!(imageBytes && imageBytes.length>0 && imageBytes.length<=COVER_MAX_BYTES);

      // HQ cover (Phase 2, opt-in): recompress the ORIGINAL file at a higher
      // resolution and chunk it, same pattern as BOOK_CONTENT. Published
      // alongside (not instead of) the default cover above — Discover shows
      // the cheap default immediately, then upgrades to HQ once it lands.
      let hqChunkHexes=null, hqMime='image/webp', hqSha='';
      if(wantHqCover && coverFile){
        try{
          const hq=await compressCoverHQ(coverFile);
          hqMime=hq.mimeType;
          hqSha=await sha256hexBytes(hq.imageBytes);
          const hqHex=imageToHex(hq.imageBytes);
          const chunkChars=COVER_MAX_BYTES*2; // hex chars per chunk — same raw-byte safety margin as the default cover
          hqChunkHexes=[]; for(let i=0;i<hqHex.length;i+=chunkChars) hqChunkHexes.push(hqHex.slice(i,i+chunkChars));
          log(`HQ cover: ${(hq.imageBytes.length/1024).toFixed(0)}KB → ${hqChunkHexes.length} chunk(s) queued`);
        }catch(e){ log('HQ cover compression failed, skipping: '+(e?.message||e)); hqChunkHexes=null; }
      }

      // Sequence: [BOOK_COVER?] + [BOOK_COVER HQ chunks?] + BOOK_CONTENT[0..N] + BOOK_LIST
      const coverCount = hasCover ? 1 : 0;
      const hqCount = hqChunkHexes ? hqChunkHexes.length : 0;
      const bundleId='bnd_'+uid(); let prevId=null; let step=0;
      const seqTotal = coverCount + hqCount + total + 1;

      // BOOK_COVER (first in sequence, optional)
      if(hasCover && imageBytes){
        const imgSha=await sha256hexBytes(imageBytes);
        const imgHex=imageToHex(imageBytes);
        const coverRec=['BOOK_COVER','2',bookId,sid,me,mimeType,imgSha,imgHex,Date.now()].join('|');
        const sizeKB=(imageBytes.length/1024).toFixed(1);
        const dc=bc().outbox.addDraft({
          label:`Cover "${title}" (${sizeKB}KB ${mimeType==='image/webp'?'WebP':'JPEG'} on-chain)`,
          record:coverRec,
          anchors:[bkAnchor(bookId), me].filter(Boolean),
          sats:0, type:'tx', source:'bookstore', step:'bookstore:cover',
          bundleId, seqId:bundleId, seqStep:++step, seqTotal, seqPrevId:prevId,
          status:'needs_approval',
          meta:{ kind:'cover', bookId },
        });
        prevId=dc?.id||prevId;
        hasOnChainCover=true;
        log(`Cover: ${sizeKB}KB ${mimeType==='image/webp'?'WebP':'JPEG'} → on-chain BOOK_COVER queued`);
      } else if(imageBytes && imageBytes.length>COVER_MAX_BYTES){
        log(`Cover too large (${(imageBytes.length/1024).toFixed(1)}KB > ${(COVER_MAX_BYTES/1024).toFixed(1)}KB) → stored locally only`);
      }

      if(hqChunkHexes){
        hqChunkHexes.forEach((chunkHex,idx)=>{
          const rec=['BOOK_COVER','3',bookId,sid,me,hqMime,hqSha,hqChunkHexes.length,idx,chunkHex,Date.now()].join('|');
          const d=bc().outbox.addDraft({
            label:`HQ cover "${title}" chunk ${idx+1}/${hqChunkHexes.length}`, record:rec,
            anchors:[bkAnchor(bookId), me].filter(Boolean),
            sats:0, type:'tx', source:'bookstore', step:'bookstore:cover_hq',
            bundleId, seqId:bundleId, seqStep:++step, seqTotal, seqPrevId:prevId,
            status: prevId?'blocked':'needs_approval',
            meta:{ kind:'cover_hq', bookId, index:idx, total:hqChunkHexes.length },
          });
          prevId=d?.id||prevId;
        });
      }

      chunks.forEach((chunk,idx)=>{
        const rec=['BOOK_CONTENT','2',bookId,sid,me,total,idx,sha,textToHex(chunk),Date.now()].join('|');
        const d=bc().outbox.addDraft({
          label:`Content "${title}" chunk ${idx+1}/${total}`, record:rec,
          anchors:[bkAnchor(bookId), me].filter(Boolean),
          sats:0, type:'tx', source:'bookstore', step:'bookstore:content',
          bundleId, seqId:bundleId, seqStep:++step, seqTotal, seqPrevId:prevId,
          status: step===1?'needs_approval':'blocked',
          meta:{ kind:'content', bookId, index:idx, total },
        });
        prevId=d?.id||prevId;
      });
      // BOOK_LIST (creates the live state-coin via stateAddr anchor)
      // catHex now holds the category slug (Phase 5) — the worker fee % moved
      // to BOOK_WORKER's scope field (see setupWorker()) since it's a
      // store-level delegation setting, not a property of the book.
      const listRec = PC()
        ? PC().buildBookList({ storeId:sid, bookId, sellerAddr:me, stateAddr, ccy, priceMinor:price, payAddr, subDays,
            inStock:true, listed, catHex:textToHex(category), titleHex:textToHex(title), authorHex:textToHex(author),
            coverHex:textToHex(finalCover), previewHex:textToHex(preview), workerUrl:S.myStore?.workerUrl||'' })
        : ['BOOK_LIST','2',sid,bookId,me,stateAddr,price,payAddr,subDays,'1',listed?'1':'0',
            textToHex(category), textToHex(title), textToHex(finalCover), textToHex(preview), '', '', Date.now()].join('|');
      const priceText = PC() ? PC().formatPrice(price, ccy) : price+(ccy==='SAT'?' sats':' '+ccy);
      const listAnchors=[bkAnchor(bookId), storeAnchor(sid), me, stateAddr].filter(Boolean);
      if(listed){
        listAnchors.unshift('#BOOK_LIST');
        listAnchors.push('#MARKET');
        if(category) listAnchors.push('#bcat_'+category);
      }
      bc().outbox.addDraft({
        label:`Publish "${title}" (${priceText}${listed?', public':', by link'})`, record:listRec,
        anchors:listAnchors, sats:0, type:'tx', source:'bookstore', step:'bookstore:publish',
        bundleId, seqId:bundleId, seqStep:++step, seqTotal, seqPrevId:prevId,
        status: total===0?'needs_approval':'blocked',
        meta:{ kind:'publish', bookId, stateAddr },
      });

      // local catalog
      S.catalog[bookId]={ id:bookId, bookId, storeId:sid, sellerAddr:me, stateAddr, title, author, category,
        ccy, priceMinor:price, tolBps:ccy==='SAT'?null:(PC()?.DEFAULT_TOL_BPS??300), priceSats:ccy==='SAT'?price:null,
        subDays, inStock:true, listed, coverUrl:finalCover||'', preview, payAddr, workerUrl:S.myStore?.workerUrl||'',
        hasOnChainCover, ts:Date.now() };
      log(`Encrypted "${title}" → ${total} content chunk(s) + listing queued. AES key stored locally.`);
      saveState();
      ['bs-a-title','bs-a-author','bs-a-price','bs-a-subdays','bs-a-category','bs-a-preview','bs-a-content','bs-a-cover-url'].forEach(s=>{ const el=_container.querySelector('#'+s); if(el) el.value=''; });
      if(coverImg){ coverImg.src=''; coverImg.style.display='none'; }
      S.storeTab='catalogue';
    }catch(e){ log('Add book failed: '+(e?.message||e)); toast('Add book failed: '+(e?.message||e)); }
    S.busy=''; render();
  }

  async function pickCover(file){
    if(!file) return;
    try{
      const res=await compressCoverOnChain(file);
      const {dataUrl,imageBytes,mimeType,bytes,w,h}=res;
      const prev=_container.querySelector('#bs-a-cover-preview'), meta=_container.querySelector('#bs-a-cover-meta');
      if(prev){ prev.src=dataUrl; prev.style.display='block'; }
      const fmtLabel=mimeType==='image/webp'?'WebP':'JPEG';
      const onChain=bytes<=COVER_MAX_BYTES;
      const hexLen=bytes*2;
      const recLen=hexLen+200; // ~metadata
      if(meta) meta.innerHTML=`${fmtLabel} · ${w}×${h} · <b>${(bytes/1024).toFixed(1)} KB</b> · hex ${(hexLen/1024).toFixed(0)}KB · record ~${(recLen/1000).toFixed(0)}K`
        + (onChain ? ` · <span style="color:#22c55e">✓ on-chain</span>` : ` · <span style="color:#f87171">✗ too large (>${(COVER_MAX_BYTES/1024).toFixed(0)}KB), stored locally</span>`);
      if(!onChain) log(`Cover ${(bytes/1024).toFixed(1)}KB exceeds ${(COVER_MAX_BYTES/1024).toFixed(0)}KB limit → stored locally only`);
    }catch(e){ log('Cover error: '+(e?.message||e)); }
  }

  /* ── Seller: state-coin management (price / OOS / delist) ─────── */
  function _listRecordFor(book, opts){
    const o=opts||{};
    const P=PC(), pr=priceOfBook(book);
    if(P){
      return P.buildBookList({ storeId:book.storeId, bookId:book.bookId, sellerAddr:book.sellerAddr, stateAddr:book.stateAddr,
        ccy:pr.ccy, priceMinor:o.price!=null?o.price:pr.priceMinor, tolBps:pr.tolBps, payAddr:book.payAddr||book.sellerAddr,
        subDays:book.subDays||0, inStock:o.inStock!=null?!!o.inStock:!!book.inStock, listed:!!book.listed,
        catHex:textToHex(book.category||''), titleHex:textToHex(book.title), authorHex:textToHex(book.author||''),
        coverHex:textToHex(book.coverUrl&&!String(book.coverUrl).startsWith('data:')?book.coverUrl:''), previewHex:textToHex(book.preview||''),
        contentTxid:book.contentTxid||'', prevTxid:book.listTxid||'', workerUrl:book.workerUrl||S.myStore?.workerUrl||'' });
    }
    const price=o.price!=null?o.price:book.priceSats;
    const inStock=o.inStock!=null?(o.inStock?'1':'0'):(book.inStock?'1':'0');
    return ['BOOK_LIST','2',book.storeId,book.bookId,book.sellerAddr,book.stateAddr,price,book.payAddr||book.sellerAddr,
      book.subDays||0,inStock,book.listed?'1':'0',textToHex(book.category||''),textToHex(book.title),
      textToHex(book.coverUrl&&!String(book.coverUrl).startsWith('data:')?book.coverUrl:''),textToHex(book.preview||''),
      book.contentTxid||'', book.listTxid||'', Date.now()].join('|');
  }
  function _stateDraft(book, label, record, recreateCoin){
    if(!isWifMode()){ toast('State changes require WIF mode (spend a state-coin).'); return; }
    const sid=book.storeId, bookId=book.bookId, stateAddr=book.stateAddr;
    if(!stateAddr){ toast('This listing has no state-coin (legacy). Re-publish to enable on-chain management.'); return; }
    const anchors=[bkAnchor(bookId), storeAnchor(sid), book.sellerAddr].filter(Boolean);
    bc().outbox.addDraft({
      label, record, anchors, sats:0, type:'tx', source:'bookstore', step:'bookstore:state',
      plannedActionKind:'bookstore_state_action',
      meta:{ kind:'state', bookId, storeId:sid,
             newStateAddr: recreateCoin? stateAddr : '',
             spendCoins:[{ address:stateAddr, scope:bookStateScope(sid,bookId) }] },
    });
  }
  async function setPrice(bookId){
    const book=S.catalog[bookId]; if(!book) return;
    const pr=priceOfBook(book);
    const unitName = pr.ccy==='SAT' ? 'sats' : 'cents';
    const raw=await _promptAsync(`New price for "${book.title}" (${unitName})`, String(pr.priceMinor));
    const p=parseInt(raw||'',10); if(!p||p<=0) return;
    book.priceMinor=p; book.ccy=pr.ccy; if(pr.ccy==='SAT') book.priceSats=p;
    saveState();
    const newLabel = PC() ? PC().formatPrice(p, pr.ccy) : p+' '+unitName;
    _stateDraft(book, `Set price "${book.title}" → ${newLabel}`, _listRecordFor(book,{price:p}), true);
    log(`Price change queued for "${book.title}" → spend state-coin`); render();
  }
  function toggleStock(bookId){
    const book=S.catalog[bookId]; if(!book) return;
    book.inStock=!book.inStock; saveState();
    _stateDraft(book, `${book.inStock?'In stock':'Out of stock'}: "${book.title}"`, _listRecordFor(book,{inStock:book.inStock}), true);
    log(`Stock change queued for "${book.title}" → ${book.inStock?'in stock':'OOS'}`); render();
  }
  async function delistBook(bookId){
    const book=S.catalog[bookId]; if(!book) return;
    if(!(await _confirmAsync(`Delist "${book.title}"? It disappears from listings (buyers who already own it keep access).`))) return;
    const rec=['BOOK_DELIST','2',book.storeId,book.bookId,book.sellerAddr,textToHex('removed by seller'),book.listTxid||'',Date.now()].join('|');
    _stateDraft(book, `Delist "${book.title}"`, rec, false);   // no new coin → not live
    book.delisted=true; saveState();
    log(`Delist queued for "${book.title}" → spend state-coin, no successor`); render();
  }

  /* ── Seller: orders + manual grant ───────────────────────────── */
  async function scanOrders(){
    if(!S.myStore){ toast('Set up your store first.'); return; }
    const me=myAddr(); S.orderStatus='Scanning orders…'; S.busy='scan-orders'; render();
    try{
      let found=0;
      // Direct purchases (Ф2) carry no anchor on the seller's address — the
      // paywall worker's journal is where they are. Signed by this wallet, so
      // the worker only shows a seller their own orders.
      const wurl=/^https:\/\//.test(S.myStore.workerUrl||'') ? S.myStore.workerUrl.replace(/\/+$/,'') : '';
      if(wurl && bc()?.pay?.signedFetch && isWifMode()){
        try{
          const r=await bc().pay.signedFetch(wurl+'/orders');
          const j=await r.json();
          for(const o of (j.list||[])){
            if(o.kind!=='book') continue;
            const prev=S.orders.find(x=>x.orderId===o.orderId);
            const granted=['granted','mined'].includes(o.status);
            const row={ orderId:o.orderId, storeId:S.myStore.storeId, bookId:o.productId, buyerAddr:o.buyerAddr, eciesPub:o.buyerEciesPub||'',
              priceSats:Number(o.paidSats||0), payTxid:o.txid, buyTxid:o.txid, ts:Number(o.createdAt||Date.now()), granted,
              via:'worker', status:o.status, protocol:o.protocol, cents:o.cents };
            if(prev) Object.assign(prev,row); else { S.orders.push(row); found++; }
          }
        }catch(e){ log('Worker orders unavailable: '+(e?.message||e)); }
      }
      const recs=await scanRecords(me,'BOOK_BUY',60);
      for(const r of recs){
        // BOOK_BUY v2 (…|priceSats|payTxid|ts) and v3 (…|priceSats|quote|ts) — the
        // payment is always in the BOOK_BUY tx itself, so its txid is the payTxid.
        const b=PC()?.parseBuyRecord(r.parts.join('|'));
        const p=r.parts; const [,,orderId,sid,bookId,buyerAddr,eciesPub,priceSats,,ts]=p;
        if(sid!==S.myStore.storeId) continue;
        if(!S.orders.find(o=>o.orderId===orderId)){
          S.orders.push({ orderId, storeId:sid, bookId, buyerAddr, eciesPub, priceSats:Number(b?.priceSats??priceSats??0), payTxid:r.txid, buyTxid:r.txid, ts:Number(ts||Date.now()), granted:false });
          found++;
        }
      }
      S.orderStatus=`${found} new order(s).`; log(`Order scan: ${found} new`);
    }catch(e){ S.orderStatus='Scan failed: '+(e?.message||e); }
    S.busy=''; render();
  }
  async function grantAccess(orderId, silent){
    const order=S.orders.find(o=>o.orderId===orderId); if(!order) return false;
    if(_isOrderGranted(orderId)){ if(!silent) log(`Order ${orderId.slice(0,10)}… already granted.`); return false; }
    const aesKey=await _getBookKey(order.bookId);
    if(!aesKey){ if(!silent) log(`No AES key for ${order.bookId} (publish from this device).`); return false; }
    if(!order.eciesPub){ if(!silent) log('No buyer ECIES pub in order.'); return false; }
    // S1 fix: never grant on an unverified BOOK_BUY — a forged/unpaid order record
    // anchored to our own address would otherwise be enough to get a free key.
    const verify=await verifyPaidOrder(order.bookId, order.buyerAddr, order.orderId, order.buyTxid||order.payTxid);
    order.paymentVerified=verify.ok; order.paymentReason=verify.ok?'':verify.reason;
    if(!verify.ok){ if(!silent) log(`Grant refused for order ${orderId.slice(0,10)}…: ${verify.reason}`); return false; }
    try{
      const wrapped=await eciesWrap(aesKey, order.eciesPub);
      const book=S.catalog[order.bookId]||{};
      const expiresAt=(book.subDays>0)?Date.now()+book.subDays*86400000:0;
      const rec=['BOOK_GRANT','2',order.orderId,order.storeId,order.bookId,order.buyerAddr,textToHex(wrapped),book.contentTxid||'',expiresAt,Date.now()].join('|');
      bc().outbox.addDraft({
        label:`Grant "${book.title||order.bookId}" → ${trimAddr(order.buyerAddr)}`, record:rec,
        anchors:[order.buyerAddr, ordAnchor(order.orderId), order.sellerAddr||myAddr()].filter(Boolean),
        sats:0, type:'tx', source:'bookstore', step:'bookstore:grant',
        meta:{ kind:'grant', bookId:order.bookId, orderId, buyerAddr:order.buyerAddr },
      });
      order.granted=true;
      _markOrderGranted(order.orderId);
      log(`BOOK_GRANT queued for order ${orderId.slice(0,12)}… (payment verified)`);
      return true;
    }catch(e){ if(!silent) log('Grant failed: '+(e?.message||e)); return false; }
  }

  /* ── Worker delegation + in-browser auto-grant ───────────────── */
  async function fetchWorkerIdentity(){
    const url=(_container.querySelector('#bs-w-url')?.value||'').trim().replace(/\/+$/,'');
    if(!/^https:\/\//.test(url)){ toast('Enter the worker\'s https URL first.'); return; }
    try{
      const r=await fetch(url+'/health',{ cache:'no-store' });
      const h=await r.json();
      if(!h?.workerAddr||!h?.workerEciesPub) throw new Error('no workerAddr / workerEciesPub in /health');
      const set=(id,v)=>{ const el=_container.querySelector('#'+id); if(el) el.value=v; };
      set('bs-w-addr', h.workerAddr); set('bs-w-pub', h.workerEciesPub);
      toast(`Worker ${String(h.runnerId||'')} — ${h.micropay?'direct payments on':'grants only'}`);
    }catch(e){ toast('Could not read the worker: '+(e?.message||e)); }
  }

  // Fund the micropayment pocket from the main wallet (an Outbox draft, split into coins).
  async function pocketTopUp(){
    const b=bc(), P=PC();
    if(!b?.pay?.topUpDraft||!P){ toast('Payments core not loaded.'); return; }
    const raw=await _promptAsync('Top up the micropayment pocket by how many dollars?', '1');
    const usd=parseFloat(raw||''); if(!(usd>0)) return;
    try{
      const q=await b.pay.quote();
      const sats=P.satsFor(Math.round(usd*100),'USD',q.satsPerUsd);
      await b.pay.topUpDraft(sats,{ coins:10 });
      toast(`Top-up of $${usd.toFixed(2)} (${P.formatPrice(sats,'SAT')}) queued in the Outbox.`);
      window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
    }catch(e){ toast('Top-up failed: '+(e?.message||e)); }
  }

  async function setupWorker(){
    if(!S.myStore){ toast('Set up your store first.'); return; }
    const me=myAddr();
    const wUrl=(_container.querySelector('#bs-w-url')?.value||'').trim();
    const wAddr=(_container.querySelector('#bs-w-addr')?.value||'').trim();
    const wPub=(_container.querySelector('#bs-w-pub')?.value||'').trim();
    if(!wAddr||!wPub){ toast('Worker address and ECIES pub required.'); return; }
    S.myStore.workerUrl=wUrl; S.myStore.workerEciesPub=wPub; S.myStore.workerAddr=wAddr; saveState();
    const sid=S.myStore.storeId;
    const wState=await deriveAddr(workerStateScope(sid,wAddr));
    const ts=Date.now();
    // BOOK_WORKER authorization (+ worker state-coin via anchor).
    // scope carries the delegation kind + optional fee cut (Phase 5 — this
    // used to be smuggled into each book's catHex, which conflicted with the
    // real category; it belongs here since it's a store→worker setting).
    const scope = S.myStore?.workerFeePct>0 ? `grant:fee=${S.myStore.workerFeePct}` : 'grant';
    const rec=['BOOK_WORKER','2',sid,me,wAddr,wPub,scope,wState,0,ts].join('|');
    bc().outbox.addDraft({
      label:`Authorize worker ${trimAddr(wAddr)}`, record:rec,
      anchors:['#BOOK_WORKERS', me, wAddr, wState].filter(Boolean),
      sats:0, type:'tx', source:'bookstore', step:'bookstore:worker',
      meta:{ kind:'worker', storeId:sid, workerAddr:wAddr },
    });
    // BOOK_KEYWRAP for each book with a local AES key (delegate decryption keys)
    let wrapped=0;
    for(const book of Object.values(S.catalog)){
      const aesKey=await _getBookKey(book.bookId); if(!aesKey) continue;
      const wk=await eciesWrap(aesKey, wPub);
      bc().outbox.addDraft({
        label:`Delegate key "${book.title}" → worker`, record:['BOOK_KEYWRAP','2',book.bookId,sid,wPub,textToHex(wk),Date.now()].join('|'),
        anchors:[wAddr, bkAnchor(book.bookId)].filter(Boolean),
        sats:0, type:'tx', source:'bookstore', step:'bookstore:keywrap',
        meta:{ kind:'keywrap', bookId:book.bookId },
      });
      wrapped++;
    }
    log(`Worker authorized + ${wrapped} key(s) delegated → broadcast from Outbox`);
    render();
  }
  async function revokeWorker(){
    if(!S.myStore?.workerAddr){ return; }
    const me=myAddr(), sid=S.myStore.storeId, wAddr=S.myStore.workerAddr;
    const wState=await deriveAddr(workerStateScope(sid,wAddr));
    const rec=['BOOK_WORKER','2',sid,me,wAddr,S.myStore.workerEciesPub||'','revoke',wState,Date.now(),Date.now()].join('|');
    if(!isWifMode()){ toast('Revoke requires WIF mode.'); return; }
    bc().outbox.addDraft({
      label:`Revoke worker ${trimAddr(wAddr)}`, record:rec,
      anchors:['#BOOK_WORKERS', me, wAddr].filter(Boolean),
      sats:0, type:'tx', source:'bookstore', step:'bookstore:worker_revoke',
      plannedActionKind:'bookstore_state_action',
      meta:{ kind:'revoke_worker', workerAddr:wAddr, newStateAddr:'', spendCoins:[{ address:wState, scope:workerStateScope(sid,wAddr) }] },
    });
    log(`Worker revoke queued → spend worker state-coin`); render();
  }
  function toggleWorkerRun(){
    S.workerRunning=!S.workerRunning;
    if(S.workerRunning){
      log('In-browser worker started — polling orders every 20s');
      _workerTick();
      _workerTimer=setInterval(_workerTick, 20000);
    } else {
      log('In-browser worker stopped');
      if(_workerTimer){ clearInterval(_workerTimer); _workerTimer=null; }
    }
    render();
  }
  async function _workerTick(){
    if(!S.myStore) return;
    await scanOrders();
    let granted=0;
    for(const o of S.orders.filter(o=>!o.granted)){ if(await grantAccess(o.orderId, true)) granted++; }
    if(granted){ log(`Worker auto-granted ${granted} order(s)`); render(); }
  }

  /* ── copy link ────────────────────────────────────────────────── */
  async function copyLink(path){
    const url=(location.origin||'https://1bitclaw.com')+path;
    try{ navigator.clipboard?.writeText(url); log('Copied: '+url); }catch(_){ await _promptAsync('Copy link:', url); }
  }

  /* ════════════ UMS FAST-PATH ══════════════════════════════════════
   * After BOOK_BUY is queued, buyer tries to get the grant key instantly via UMS:
   *   Buyer  → bc.ws.send(sellerAddr, { type:'BS_BUY', orderId, bookId, eciesPub, payTxid })
   *   Seller → auto-grant listener wraps key → bc.ws.send(buyerAddr, { type:'BS_GRANT', wrappedKey })
   *   Buyer  → receives key, populates library immediately (no chain scan needed)
   * Falls back to manual scan if UMS offline or seller not connected.
   ═══════════════════════════════════════════════════════════════════ */

  // Buyer side: open WS to seller and wait for key after checkout
  async function umsRequestGrant(item, orderId, eciesPub, buyTxid){
    const ws = bc()?.ws;
    if(!ws?.connected){ log('UMS not connected — grant will arrive via chain scan'); return false; }
    return new Promise(res=>{
      const timer=setTimeout(async()=>{
        cleanUp();
        // Unified fallback: scan our own inbox history for an EK_GRANT|book:<id> breadcrumb
        try{
          const grant=await bc()?.paidContent?.scanGrants?.({ anchor: myAddr(), scope:'book:'+item.bookId, granteeAddr: myAddr() });
          if(grant?.wrappedKey){
            const entry=S.library.find(l=>l.bookId===item.bookId&&l.orderId===orderId)||S.library.find(l=>l.bookId===item.bookId);
            if(entry){ entry.wrappedKey=grant.wrappedKey; entry.orderId=entry.orderId||orderId; saveState(); }
            log(`📡 Unified EK_GRANT found via chain scan for "${item.title||item.bookId}"`);
            S.scanStatus='Grant found via EK_GRANT scan'; render(); res(true); return;
          }
        }catch(_){}
        res(false);
      }, 15000);
      const cleanUp=()=>{ clearTimeout(timer); bc().ws?.offMsg?.(handler); delete S.wsGrantPending[orderId]; };
      const handler=(m)=>{
        if(m.payload?.type!=='BS_GRANT'||m.payload?.orderId!==orderId) return;
        cleanUp();
        const entry=S.library.find(l=>l.bookId===item.bookId&&l.orderId===orderId)||S.library.find(l=>l.bookId===item.bookId);
        if(entry){ entry.wrappedKey=m.payload.wrappedKey; entry.orderId=orderId; saveState(); }
        log(`⚡ UMS: key received instantly for "${item.title||item.bookId}"`);
        S.scanStatus='Grant received via UMS (instant delivery)!';
        render(); res(true);
      };
      S.wsGrantPending[orderId]={ timer, cleanUp };
      bc().ws.onMsg(handler);
      bc().ws.send(item.sellerAddr, { type:'BS_BUY', orderId, bookId:item.bookId, eciesPub, buyTxid }).catch(()=>{ cleanUp(); res(false); });
    });
  }

  // Seller side: listen for buyer UMS requests and auto-grant
  function grantorHostId(){ return 'bookstore:grantor:'+(S.myStore?.storeId||'default'); }

  function startUmsAutoGrant(){
    if(S.autoGrantEnabled) return;
    const ws=bc()?.ws; if(!ws) return;
    const handler=async(m)=>{
      if(m.payload?.type!=='BS_BUY'||!S.myStore) return;
      const { orderId, bookId, eciesPub, buyTxid } = m.payload||{};
      const buyerAddr=m.from||m.sender||'';
      if(!orderId||!bookId||!eciesPub) return;
      if(_isOrderGranted(orderId)) return; // anti-replay
      const aesKey=await _getBookKey(bookId);
      if(!aesKey){ log(`UMS auto-grant: no AES key for ${bookId}`); return; }
      // S1 fix: verify the BOOK_BUY actually paid before wrapping/sending the key.
      // A malicious buyer controls the whole BS_BUY payload except what's on-chain —
      // trust only resolveBook() (price/payAddr) + the buyTxid's own OP_RETURN+outputs.
      // Retry a few times: the buyer's own broadcast may still be propagating when
      // this message arrives (it's sent right after the outbox draft reports 'sent').
      let verify=null;
      for(let i=0;i<3;i++){
        verify=await verifyPaidOrder(bookId, buyerAddr, orderId, buyTxid);
        if(verify.ok) break;
        await new Promise(r=>setTimeout(r,5000));
      }
      if(!verify.ok){ log(`⛔ UMS auto-grant REFUSED for ${bookId} (order ${orderId.slice(0,10)}…): ${verify.reason}`); return; }
      try{
        const wrapped=await eciesWrap(aesKey, eciesPub);
        _markOrderGranted(orderId);
        // 1. Send key instantly via UMS
        await bc().ws.send(buyerAddr, { type:'BS_GRANT', orderId, wrappedKey:wrapped }).catch(()=>{});
        // 2. Publish on-chain proof (non-blocking)
        const book=S.catalog[bookId]||{}; const expiresAt=(book.subDays>0)?Date.now()+book.subDays*86400000:0;
        const rec=['BOOK_GRANT','2',orderId,S.myStore.storeId,bookId,buyerAddr,textToHex(wrapped),book.contentTxid||'',expiresAt,Date.now()].join('|');
        bc().outbox.addDraft({ label:`Auto-grant (UMS): "${book.title||bookId}" → ${trimAddr(buyerAddr)}`, record:rec,
          anchors:[buyerAddr, ordAnchor(orderId), myAddr()].filter(Boolean),
          sats:0, type:'tx', source:'bookstore', step:'bookstore:grant_ums',
          meta:{ kind:'grant', bookId, orderId, buyerAddr } });
        // 3. Unified EK_GRANT breadcrumb (overlay_roadmap.md #6) — same scope
        // format other paid-content modules can resolve via bc.paidContent.scanGrants()
        const ekId='pc_'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
        const ekRec=`EK_GRANT|${ekId}|book:${bookId}|${buyerAddr}|${expiresAt}|r|${textToHex(wrapped)}`;
        bc().outbox.addDraft({ label:`Unified grant: "${book.title||bookId}" → ${trimAddr(buyerAddr)}`, record:ekRec,
          anchors:[buyerAddr, bkAnchor(bookId)].filter(Boolean),
          sats:0, type:'tx', source:'bookstore', _silent:true, step:'bookstore:grant_unified',
          meta:{ kind:'ek_grant', scope:'book:'+bookId, bookId, buyerAddr } });
        // Track as order
        if(!S.orders.find(o=>o.orderId===orderId))
          S.orders.push({ orderId, storeId:S.myStore.storeId, bookId, buyerAddr, eciesPub, priceSats:0, payTxid:'', buyTxid:'', ts:Date.now(), granted:true });
        log(`⚡ UMS auto-granted "${book.title||bookId}" → ${trimAddr(buyerAddr)}`);
        bc()?.hosts?.touch?.(grantorHostId(), 'granted '+bookId);
        render();
      }catch(e){ log('UMS auto-grant error: '+(e?.message||e)); }
    };
    S._umsListener=handler;
    ws.onMsg(handler);
    // Subscribe to my seller inbox
    ws.sub(['addr:'+myAddr()]);
    S.autoGrantEnabled=true;
    log('UMS auto-grant listener started');
    // bc.hosts: the key-grantor role outlives unmount — the seller can go
    // to another module, buyers keep getting keys instantly.
    try{
      bc()?.hosts?.register?.({
        id: grantorHostId(), module:'bookstore', kind:'key-grantor',
        title: '📚 Auto-grant: '+(S.myStore?.storeName||S.myStore?.storeId||'my store'),
        status: () => ({ running: S.autoGrantEnabled, detail: 'UMS listener · orders: '+S.orders.length }),
        stop:   () => stopUmsAutoGrant(),
        persist:() => ({ storeId: S.myStore?.storeId||null }),
      });
    }catch(_){}
  }

  function stopUmsAutoGrant(){
    if(!S.autoGrantEnabled) return;
    if(S._umsListener) bc()?.ws?.offMsg?.(S._umsListener);
    S._umsListener=null; S.autoGrantEnabled=false;
    log('UMS auto-grant listener stopped');
    try{ bc()?.hosts?.unregister?.(grantorHostId(), {forget:true}); }catch(_){}
  }

  /* ════════════ INTEGRATION HOOKS ════════════════════════════════ */

  /* ── Profiles: populate seller cache from bc.profiles ──────────── */
  function loadSellerProfiles(){
    try{
      const list = bc()?.profiles?.list?.() || [];
      for(const p of list){
        const addr = p.address || p.addr;
        if(addr) S.sellerProfiles[addr] = { name:p.name||'', pfId:p.pfId||'', avatar:p.logo||p.avatar||'' };
      }
      // Also index my own store seller
      const me=myAddr();
      if(me && !S.sellerProfiles[me]){
        const active=bc()?.profiles?.getActive?.();
        if(active) S.sellerProfiles[me]={ name:active.name||'', pfId:active.pfId||'', avatar:active.logo||'' };
      }
    }catch(_){}
  }

  // Returns { name, pfId, avatar } for a seller address, or null.
  function sellerProfile(addr){
    if(!addr) return null;
    return S.sellerProfiles[addr] || null;
  }

  // HTML for a compact seller badge (used in cards + detail).
  function sellerBadgeHtml(addr, pfId, storeId){
    const pf=sellerProfile(addr);
    const meta=storeId?S.storesMeta[storeId]:null;
    const dnsName=meta?.dnsName||'';
    const name=pf?.name||meta?.storeName||trimAddr(addr);
    const avatar=pf?.avatar||'';
    const avatarHtml=avatar
      ? `<img src="${esc(avatar)}" class="bs-pf-avatar" style="border-radius:50%">`
      : `<div class="bs-pf-avatar">${esc(name.slice(0,1).toUpperCase()||'?')}</div>`;
    const navPfId=pfId||pf?.pfId||'';
    const dnsChip=dnsName?`<span class="bs-pf-dns">${esc(dnsName)}</span>`:'';
    return `<div class="bs-pf-badge" data-seller="${esc(addr)}" data-pfid="${esc(navPfId)}" data-storeid="${esc(storeId||'')}" title="${esc(addr)}">${avatarHtml}<span class="bs-pf-name">${esc(name)}</span>${dnsChip}</div>`;
  }

  /* ── Stores: load BOOK_STORE records for open stores ───────────── */
  async function loadStoresMeta(storeIds){
    const missing = storeIds.filter(sid=>sid&&!S.storesMeta[sid]);
    if(!missing.length) return;
    for(const sid of missing.slice(0,10)){
      const sa=storeAnchor(sid); if(!sa) continue;
      const recs=await scanRecords(sa,'BOOK_STORE',5);
      for(const r of recs){
        // BOOK_STORE|2|storeId|sellerAddr|pfId|stateAddr|nameHex|descHex|dnsName|workerUrl|workerEciesPub|ts
        const p=r.parts;
        S.storesMeta[p[2]]={ storeName:hexToText(p[6])||'', dnsName:p[8]||'', sellerAddr:p[3]||'', pfId:p[4]||'', workerUrl:p[9]||'' };
      }
    }
  }

  /* ── DNS: check availability of a store name ────────────────────── */
  async function checkDnsName(){
    const name=(_container.querySelector('#bs-store-dns')?.value||'').trim().toLowerCase().replace(/\.bit$/,'');
    if(!name){ S.dnsStatus={ name:'', status:'EMPTY' }; render(); return; }
    if(!bc()?.dns?.resolve){ S.dnsStatus={ name, status:'UNAVAIL', msg:'bc.dns not available' }; render(); return; }
    S.dnsStatus={ name, status:'CHECKING' }; render();
    try{
      const st=await bc().dns.resolve(name); if(!st||st.status==='UNKNOWN') throw new Error('it could not be checked, try again in a minute');
      const me=myAddr();
      S.dnsStatus={ name, status:st.status==='AVAILABLE'?'AVAILABLE': st.owner===me?'OWNED_BY_ME':'TAKEN', owner:st.owner||'' };
    }catch(e){ S.dnsStatus={ name, status:'ERROR', msg:e?.message||String(e) }; }
    render();
  }

  async function dnsRegister(){
    const ms=S.myStore; if(!ms?.dnsName){ toast('Set a DNS name first.'); return; }
    try{
      if(bc()?.dns?.register){ await bc().dns.register(ms.dnsName, 'bookstore', ms.storeId, 365); log(`DNS register queued: ${ms.dnsName} → store ${ms.storeId}`); }
      else log('bc.dns unavailable in this context.');
    }catch(e){ log('DNS register failed: '+(e?.message||e)); }
    render();
  }

  /* ── Backup: export all book AES keys to a local JSON file ────── */
  async function exportKeys(){
    const out={};
    for(const bookId of Object.keys(S.catalog)){
      const k=await _getBookKey(bookId);
      if(k) out[bookId]=k;
    }
    const n=Object.keys(out).length;
    if(!n){ toast('No local book keys to export.'); return; }
    const blob=new Blob([JSON.stringify({ exportedAt:Date.now(), storeId:S.myStore?.storeId||'', keys:out }, null, 2)], { type:'application/json' });
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a'); a.href=url; a.download=`bookstore-keys-${S.myStore?.storeId||'export'}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url), 4000);
    log(`Exported ${n} book key(s) to file. Keep it safe — anyone with this file can decrypt your books.`);
  }

  /* ── MindMap: open (or create) the book's dedicated board ──────── */
  function openInMindmap(bookId){
    const book=S.catalog[bookId]||S.discover.find(b=>b.bookId===bookId)||S.detailBook;
    if(!book){ nav('mindmap',[]); return; }
    // Idempotent: mindmap finds an existing board with bookRef===bookId,
    // otherwise creates an initial board seeded with the book title.
    nav('mindmap', ['new', `bookstore:${bookId}`, book.title||bookId]);
    log(`Opening MindMap for book: ${book.title||bookId}`);
  }

  /* ── #MARKET anchor helper: add to listed books for max discoverability ─ */
  function marketAnchors(listed, listAnchors){
    if(listed) listAnchors.push('#MARKET');   // GP-style discoverability
    return listAnchors;
  }

  /* ════════════════════ CSS ════════════════════════════════════ */
  const CSS = `
  .bs-wrap{display:flex;flex-direction:column;height:100%;background:var(--c-bg);color:var(--c-text);font-family:system-ui,sans-serif;overflow:hidden}
  .bs-tabs{display:flex;border-bottom:1px solid var(--c-border);flex-shrink:0;background:var(--c-bg2)}
  .bs-tab{flex:1;padding:9px 0;text-align:center;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--c-text3);cursor:pointer;border:none;background:none;border-bottom:2px solid transparent;font-family:inherit;position:relative}
  .bs-tab:hover{color:var(--c-text2)}
  .bs-tab.on{color:var(--c-accent);border-bottom-color:var(--c-accent)}
  .bs-pill{display:inline-block;min-width:15px;padding:0 4px;margin-left:4px;font-size:9px;background:var(--c-accent);color:#000;border-radius:8px;font-weight:800}
  .bs-body{flex:1;overflow-y:auto;padding:14px}
  .bs-h1{font-size:14px;font-weight:700;margin-bottom:4px}
  .bs-sub{font-size:11px;color:var(--c-text3);margin-bottom:12px}
  .bs-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px}
  .bs-card{background:var(--c-bg2);border:1px solid var(--c-border);border-radius:8px;overflow:hidden;display:flex;flex-direction:column;cursor:pointer;transition:border-color .15s}
  .bs-card:hover{border-color:var(--c-accent)}
  .bs-card-img{width:100%;height:150px;object-fit:cover;background:var(--c-bg3);display:block}
  .bs-card-body{padding:10px;flex:1;display:flex;flex-direction:column;gap:5px}
  .bs-card-title{font-size:12px;font-weight:700;line-height:1.3}
  .bs-card-author{font-size:10px;color:var(--c-text3)}
  .bs-card-preview{font-size:10px;color:var(--c-text2);line-height:1.5;flex:1;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
  .bs-card-row{display:flex;align-items:center;justify-content:space-between;gap:6px}
  .bs-card-price{font-size:12px;font-weight:800;color:var(--c-accent)}
  .bs-card-sub{font-size:9px;color:#a78bfa}
  .bs-badge{font-size:8px;font-weight:800;text-transform:uppercase;padding:1px 5px;border-radius:3px;letter-spacing:.03em}
  .bs-b-live{background:rgba(52,211,153,.16);color:#34d399}
  .bs-b-oos{background:rgba(248,113,113,.16);color:#f87171}
  .bs-b-del{background:rgba(148,163,184,.16);color:#94a3b8}
  .bs-b-link{background:rgba(167,139,250,.16);color:#a78bfa}
  .bs-b-pub{background:rgba(247,147,26,.16);color:var(--c-accent)}
  .bs-btn{border:none;border-radius:5px;padding:6px 12px;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit}
  .bs-btn:hover{opacity:.88}.bs-btn:disabled{opacity:.4;cursor:not-allowed}
  .bs-btn-primary{background:var(--c-accent);color:#000}
  .bs-btn-sec{background:var(--c-bg3);border:1px solid var(--c-border);color:var(--c-text2)}
  .bs-btn-danger{background:#7f1d1d;color:#fca5a5;border:1px solid #991b1b}
  .bs-btn-sm{padding:4px 8px;font-size:10px}
  .bs-cartbar{background:var(--c-bg2);border-top:1px solid var(--c-border);padding:10px 14px;display:flex;align-items:center;gap:10px;flex-shrink:0}
  .bs-row{display:flex;gap:8px;align-items:center}
  .bs-col{display:flex;flex-direction:column;gap:8px}
  .bs-listrow{background:var(--c-bg2);border:1px solid var(--c-border);border-radius:7px;padding:10px 12px;display:flex;align-items:center;gap:10px}
  .bs-listrow img{width:42px;height:56px;object-fit:cover;border-radius:4px;border:1px solid var(--c-border);background:var(--c-bg3);flex-shrink:0}
  .bs-listinfo{flex:1;display:grid;gap:2px;min-width:0}
  .bs-listtitle{font-size:12px;font-weight:700}
  .bs-listmeta{font-size:10px;color:var(--c-text3)}
  .bs-exp{font-size:9px;color:#f59e0b}
  .bs-field{margin-bottom:10px;display:grid;gap:4px}
  .bs-label{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--c-text3)}
  .bs-input,.bs-ta{width:100%;background:var(--c-bg3);border:1px solid var(--c-border);color:var(--c-text);border-radius:5px;padding:7px 9px;font-size:11px;font-family:inherit;outline:none;box-sizing:border-box}
  .bs-input:focus,.bs-ta:focus{border-color:var(--c-accent)}
  .bs-ta{resize:vertical;min-height:90px;font-family:'Courier New',monospace}
  .bs-card2{background:var(--c-bg2);border:1px solid var(--c-border);border-radius:7px;padding:12px;margin-bottom:12px}
  .bs-card2-t{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--c-text2);margin-bottom:10px;display:flex;align-items:center;gap:6px}
  .bs-hint{font-size:10px;color:var(--c-text3);line-height:1.5;padding:7px 9px;background:rgba(247,147,26,.06);border:1px solid rgba(247,147,26,.15);border-radius:4px;margin-bottom:10px}
  .bs-warn{font-size:10px;color:#f59e0b;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.2);border-radius:4px;padding:7px 9px;margin-bottom:10px}
  .bs-log{background:var(--c-bg3);border:1px solid var(--c-border);border-radius:5px;padding:8px;max-height:140px;overflow-y:auto;font-size:10px;font-family:monospace;color:var(--c-text3);margin-top:10px;line-height:1.5}
  .bs-stabs{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:12px}
  .bs-stab{padding:5px 10px;font-size:10px;font-weight:700;border:1px solid var(--c-border);background:var(--c-bg2);color:var(--c-text3);border-radius:5px;cursor:pointer}
  .bs-stab.on{background:var(--c-accent);color:#000;border-color:var(--c-accent)}
  .bs-overlay{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.82);display:flex;align-items:center;justify-content:center;padding:16px}
  .bs-box{background:var(--c-bg);border:1px solid var(--c-border);border-radius:10px;width:min(680px,96vw);max-height:90vh;display:flex;flex-direction:column;overflow:hidden}
  .bs-box-head{padding:12px 16px;border-bottom:1px solid var(--c-border);display:flex;align-items:center;gap:10px;flex-shrink:0}
  .bs-box-title{flex:1;font-size:14px;font-weight:700}
  .bs-box-body{flex:1;overflow-y:auto;padding:18px}
  .bs-reader{font-size:12px;line-height:1.7;white-space:pre-wrap;font-family:'Courier New',monospace}
  .bs-reader h1,.bs-reader h2,.bs-reader h3{color:var(--c-accent);font-family:system-ui,sans-serif;margin:1em 0 .4em;font-size:13px}
  .bs-detail-top{display:flex;gap:14px;margin-bottom:14px}
  .bs-detail-top img{width:120px;height:160px;object-fit:cover;border-radius:6px;border:1px solid var(--c-border);background:var(--c-bg3)}
  .bs-seller{display:inline-flex;align-items:center;gap:5px;font-size:10px;color:var(--c-text2);cursor:pointer;text-decoration:underline}
  .bs-empty{color:var(--c-text3);font-size:12px;padding:20px;text-align:center}
  /* ── Profile / seller badge ── */
  .bs-pf-badge{display:flex;align-items:center;gap:6px;margin-top:5px;cursor:pointer;padding:3px 0}
  .bs-pf-avatar{width:20px;height:20px;border-radius:50%;background:var(--c-bg3);border:1px solid var(--c-border);font-size:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0;overflow:hidden;image-rendering:pixelated}
  .bs-pf-name{font-size:10px;color:var(--c-accent);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .bs-pf-addr{font-size:9px;color:var(--c-text3)}
  .bs-pf-dns{font-size:9px;background:rgba(167,139,250,.15);color:#a78bfa;border-radius:3px;padding:0 4px;font-weight:700}
  /* ── Seller mini-card in detail ── */
  .bs-seller-card{display:flex;align-items:center;gap:10px;padding:10px;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:7px;margin-bottom:12px}
  .bs-seller-card .bs-pf-avatar{width:36px;height:36px;font-size:14px}
  .bs-seller-meta{flex:1;min-width:0}
  .bs-seller-meta-name{font-size:12px;font-weight:700}
  .bs-seller-meta-sub{font-size:10px;color:var(--c-text3);margin-top:1px}
  /* ── DNS status ── */
  .bs-dns-row{display:flex;align-items:center;gap:8px}
  .bs-dns-ok{color:#34d399;font-size:10px;font-weight:700}
  .bs-dns-warn{color:#f59e0b;font-size:10px;font-weight:700}
  .bs-dns-err{color:#f87171;font-size:10px;font-weight:700}
  /* ── Integration panel ── */
  .bs-integrations{display:flex;flex-wrap:wrap;gap:6px;padding:10px 0;border-top:1px solid var(--c-border);margin-top:12px}
  .bs-integrations .bs-btn{font-size:10px;padding:5px 9px}
  /* ── Entity link chip ── */
  .bs-entity-link{display:inline-flex;align-items:center;gap:4px;font-size:9px;color:var(--c-text3);background:var(--c-bg3);border:1px solid var(--c-border);border-radius:3px;padding:1px 6px;font-family:monospace}
  /* ── On-chain image badge ── */
  .bs-onchain-img{position:relative;display:inline-block}
  .bs-onchain-img::after{content:'⛓';position:absolute;bottom:2px;right:2px;font-size:9px;background:rgba(0,0,0,.65);border-radius:2px;padding:0 2px;line-height:14px}
  `;

  /* ════════════════════ RENDER ═════════════════════════════════ */
  function render(){
    if(!_container) return;
    if(!document.getElementById('bs-css')){ const st=document.createElement('style'); st.id='bs-css'; st.textContent=CSS; document.head.appendChild(st); }
    const cartCount=Object.keys(S.cart).length;
    const libCount=S.library.length;
    const overlay = S.readerBook ? renderReader(S.readerBook) : (S.detailBook ? renderDetail(S.detailBook) : '');
    _container.innerHTML = `
      ${overlay}
      <div class="bs-wrap">
        <div class="bs-tabs">
          <button class="bs-tab${S.tab==='discover'?' on':''}" data-tab="discover">🛒 Discover</button>
          <button class="bs-tab${S.tab==='cart'?' on':''}" data-tab="cart">🧺 Cart${cartCount?`<span class="bs-pill">${cartCount}</span>`:''}</button>
          <button class="bs-tab${S.tab==='library'?' on':''}" data-tab="library">📖 Library${libCount?`<span class="bs-pill">${libCount}</span>`:''}</button>
          <button class="bs-tab${S.tab==='store'?' on':''}" data-tab="store">🏪 My Store</button>
        </div>
        <div class="bs-body">
          ${S.tab==='discover'?renderDiscover():''}
          ${S.tab==='cart'?renderCart():''}
          ${S.tab==='library'?renderLibrary():''}
          ${S.tab==='store'?renderStore():''}
        </div>
        ${S.tab==='cart' && cartCount?renderCartBar():''}
      </div>`;
    attachEvents();
  }

  function bookCard(book, opts){
    const o=opts||{};
    const img=esc(coverFor(book));
    const statusBadge = book.status==='DELISTED'?'<span class="bs-badge bs-b-del">delisted</span>'
      : book.status==='OOS'||book.inStock===false?'<span class="bs-badge bs-b-oos">out of stock</span>'
      : '';
    return `
      <div class="bs-card" data-open="${esc(book.bookId||book.id)}">
        <div class="bs-onchain-img" style="position:relative">
          <img class="bs-card-img" src="${img}" alt="" onerror="this.onerror=null;this.src=${jsq(placeholderCoverDataUrl(book.bookId||book.id, book.title))}">
          ${book.hasOnChainCover&&img.startsWith('data:')?'<span title="Image stored on-chain (BSV)" style="position:absolute;bottom:4px;right:4px;font-size:10px;background:rgba(0,0,0,.7);border-radius:3px;padding:1px 4px;line-height:16px">⛓</span>':''}
        </div>
        <div class="bs-card-body">
          <div class="bs-card-title">${esc(book.title)}</div>
          <div class="bs-card-author">${esc(book.author||book.storeName||'')}${book.sample?' · sample':''}</div>
          <div class="bs-card-preview">${esc(book.preview||'')}</div>
          <div class="bs-card-row">
            <span class="bs-card-price">${esc(priceLabel(book))}</span>
            ${book.subDays>0?`<span class="bs-card-sub">⏱ ${esc(book.subDays)}d</span>`:''}
            ${book.rating?.count?`<span class="bs-card-sub" title="${book.rating.count} rating(s)">★${book.rating.avg.toFixed(1)}</span>`:''}
          </div>
          <div class="bs-card-row">
            ${book.listed?'<span class="bs-badge bs-b-pub">public</span>':'<span class="bs-badge bs-b-link">by link</span>'}
            ${statusBadge}
            ${book.category?`<span class="bs-badge bs-b-link">${esc(catLabel(book.category))}</span>`:''}
          </div>
          ${book.sellerAddr?sellerBadgeHtml(book.sellerAddr, book.pfId||'', book.storeId):''}
        </div>
      </div>`;
  }

  function _applyDiscoverFilter(list){
    const f=S.discoverFilter;
    let out=list;
    if(f.category) out=out.filter(b=>b.category===f.category);
    if(f.q){
      const q=f.q.toLowerCase();
      out=out.filter(b=>(b.title||'').toLowerCase().includes(q) || (b.author||'').toLowerCase().includes(q) || (b.preview||'').toLowerCase().includes(q));
    }
    out=out.slice();
    if(f.sort==='price_asc') out.sort((a,b)=>(satsNow(a)||0)-(satsNow(b)||0));
    else if(f.sort==='price_desc') out.sort((a,b)=>(satsNow(b)||0)-(satsNow(a)||0));
    else if(f.sort==='rating') out.sort((a,b)=>(b.rating?.avg||0)-(a.rating?.avg||0));
    else out.sort((a,b)=>(b.ts||0)-(a.ts||0)); // 'new' (default)
    return out;
  }

  function renderDiscover(){
    const me=myAddr();
    let books=S.discover.slice();
    if(!books.length) books=SAMPLE_BOOKS.slice();
    else books=_applyDiscoverFilter(books);
    const f=S.discoverFilter;
    const usedCats=new Set(S.discover.map(b=>b.category).filter(Boolean));
    const chips=BOOK_CATEGORIES.filter(c=>usedCats.has(c.slug));
    return `
      <div class="bs-h1">🛒 Marketplace</div>
      <div class="bs-sub">Public books + stores you opened by link. Books are unlocked after purchase.</div>
      <div class="bs-row" style="margin-bottom:12px;flex-wrap:wrap">
        <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="reload-discover" ${S.busy==='discover'?'disabled':''}>${S.busy==='discover'?'Loading…':'🔄 Refresh'}</button>
        <input class="bs-input" id="bs-open-link" placeholder="Open by bookId (bk_…) or storeId" style="flex:1;min-width:160px">
        <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="open-link">Open</button>
        ${!me?'<span class="bs-exp">Connect wallet to buy</span>':''}
      </div>
      ${S.discoverStatus?`<div class="bs-hint">${esc(S.discoverStatus)}</div>`:''}
      <div class="bs-row" style="margin-bottom:10px;flex-wrap:wrap;gap:8px">
        <input class="bs-input" id="bs-disc-search" placeholder="🔍 Search title / author / preview…" value="${esc(f.q)}" style="flex:1;min-width:160px">
        <select class="bs-input" id="bs-disc-sort" style="width:150px">
          <option value="new" ${f.sort==='new'?'selected':''}>Newest</option>
          <option value="price_asc" ${f.sort==='price_asc'?'selected':''}>Price ↑</option>
          <option value="price_desc" ${f.sort==='price_desc'?'selected':''}>Price ↓</option>
          <option value="rating" ${f.sort==='rating'?'selected':''}>Top rated</option>
        </select>
      </div>
      ${chips.length?`<div class="bs-stabs">
        <button class="bs-stab${!f.category?' on':''}" data-cat="">All</button>
        ${chips.map(c=>`<button class="bs-stab${f.category===c.slug?' on':''}" data-cat="${esc(c.slug)}">${esc(c.label)}</button>`).join('')}
      </div>`:''}
      <div class="bs-grid">${books.length?books.map(b=>bookCard(b)).join(''):'<div class="bs-empty">No books match your filter.</div>'}</div>`;
  }

  function renderPocket(){
    if(!bc()?.pay?.pocketBalance||!isWifMode()) return '';
    if(S.pocket==null){ S.pocket={ sats:null }; bc().pay.pocketBalance().then(p=>{ S.pocket=p; if(_container) render(); }).catch(()=>{ S.pocket={ sats:0, coins:0 }; }); }
    const P=PC();
    const sats=S.pocket?.sats;
    const usd = sats!=null && S.quote ? ' ≈ '+P.formatPrice(P.minorFor(sats,'USD',S.quote.satsPerUsd),'USD') : '';
    return `<div class="bs-card2" style="margin-bottom:10px"><div class="bs-card2-t">💳 Micropayment pocket</div>
      <div class="bs-row" style="justify-content:space-between;flex-wrap:wrap;gap:6px">
        <span class="bs-listmeta">${sats==null?'…':esc(P?P.formatPrice(sats,'SAT'):sats+' sat')}${esc(usd)} · pays cent purchases from stores with a paywall worker. One-tap limits: Policy → One-tap purchases.</span>
        <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="pocket-topup">Top up</button>
      </div></div>`;
  }

  function renderCart(){
    const items=Object.values(S.cart);
    if(!items.length) return `<div class="bs-h1">🧺 Cart</div>${renderPocket()}<div class="bs-empty">Cart is empty. Browse Discover and add books.</div>`;
    return `
      <div class="bs-h1">🧺 Cart</div>${renderPocket()}
      <div class="bs-sub">Each book is a separate on-chain purchase (payment + order record, atomic). Stores with a paywall worker deliver the key in seconds.</div>
      <div class="bs-col">
        ${items.map(it=>`
          <div class="bs-listrow">
            <div class="bs-listinfo">
              <div class="bs-listtitle">${esc(it.title)}</div>
              <div class="bs-listmeta">seller ${esc(trimAddr(it.sellerAddr))} · pays ${esc(trimAddr(it.payAddr))}</div>
            </div>
            <span class="bs-card-price">${esc(priceLabel(it))}</span>
            <button class="bs-btn bs-btn-sec bs-btn-sm" data-rm-cart="${esc(it.bookId)}">✕</button>
          </div>`).join('')}
      </div>`;
  }
  function renderCartBar(){
    const items=Object.values(S.cart);
    const each=items.map(i=>satsNow(i));
    const total=each.every(x=>x!=null) ? each.reduce((s,x)=>s+x,0) : null;
    const totalText = total==null ? 'priced at checkout' : (PC()?PC().formatPrice(total,'SAT'):total+' sats');
    return `<div class="bs-cartbar">
      <span style="flex:1;font-size:12px;color:var(--c-text2)">${items.length} item(s)</span>
      <span class="bs-card-price">${esc(totalText)}</span>
      <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="clear-cart">Clear</button>
      <button class="bs-btn bs-btn-primary" data-action="checkout" ${!isWifMode()?'disabled title="WIF mode required"':''}>Buy now</button>
    </div>`;
  }

  function renderLibrary(){
    const me=myAddr(); const wif=myWif();
    const rows=S.library.map(e=>{
      const book=S.catalog[e.bookId]||S.discover.find(b=>b.bookId===e.bookId)||SAMPLE_BOOKS.find(s=>s.id===e.bookId)||{title:e.bookId};
      const img=esc(coverFor({id:e.bookId, coverUrl:book.coverUrl, title:book.title, coverTxid:book.coverTxid, hasOnChainCover:book.hasOnChainCover}));
      const expired=e.expiresAt && Date.now()>e.expiresAt;
      const exp=e.expiresAt?(expired?'<span class="bs-exp">⚠ expired</span>':`<span class="bs-exp">⏱ until ${new Date(e.expiresAt).toLocaleDateString()}</span>`):'';
      let action;
      if(expired) action=`<button class="bs-btn bs-btn-sec bs-btn-sm" data-renew="${esc(e.bookId)}">Renew</button>`;
      else if(e.wrappedKey && wif) action=`<button class="bs-btn bs-btn-primary bs-btn-sm" data-read="${esc(e.bookId)}" ${S.busy==='read-'+e.bookId?'disabled':''}>${S.busy==='read-'+e.bookId?'…':'Read'}</button>`;
      else if(e.wrappedKey) action='<span class="bs-listmeta">WIF needed</span>';
      else {
        // BUG #22 (found live, continued bug-hunting round): live-purchased a
        // real book (BOOK_BUY confirmed sent, 50 sats) from a dormant test
        // store whose seller-side worker/tab wasn't listening. The buyer's
        // ONLY automated delivery attempt is _waitForBroadcastThenRequestGrant
        // above — a 40x3s (120s) UMS poll that, on failure, just `return`s
        // silently with no user-facing signal at all. This row kept rendering
        // a bare "pending grant" forever after that window closed — visually
        // identical to "still within the normal wait", so a buyer whose
        // seller never responds has no way to tell "still waiting" from
        // "this failed, go click Scan grants yourself" without reading the
        // source. Once purchase age exceeds that same ~120s window, surface
        // an explicit, actionable hint instead of the same static label.
        const stuck = e.ts && (Date.now() - e.ts > 130000);
        action = stuck
          ? '<span class="bs-listmeta" title="The seller\'s browser/worker may be offline right now. Your payment went through — click Scan grants above to check again once the seller is back online.">⏳ pending grant — try Scan grants</span>'
          : '<span class="bs-listmeta">pending grant</span>';
      }
      return `<div class="bs-listrow">
        <img src="${img}" onerror="this.onerror=null;this.src=${jsq(placeholderCoverDataUrl(e.bookId, book.title))}">
        <div class="bs-listinfo"><div class="bs-listtitle">${esc(book.title)}</div>
          <div class="bs-listmeta">${relTime(e.ts)}${e.sellerAddr?' · '+esc(trimAddr(e.sellerAddr)):''}</div>${exp}</div>
        ${action}</div>`;
    }).join('');
    return `
      <div class="bs-h1">📖 My Library</div>
      <div class="bs-sub">Purchases reconstruct from chain (grant + content) on any device with your WIF.</div>
      ${!me?'<div class="bs-warn">Connect wallet to view & decrypt purchases.</div>':''}
      <div class="bs-row" style="margin-bottom:12px">
        <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="scan-grants" ${S.busy==='scan-grants'?'disabled':''}>${S.busy==='scan-grants'?'Scanning…':'🔍 Scan grants'}</button>
        ${S.scanStatus?`<span class="bs-listmeta">${esc(S.scanStatus)}</span>`:''}
      </div>
      <div class="bs-col">${rows||'<div class="bs-empty">No purchases yet.</div>'}</div>`;
  }

  /* ── My Store (admin — available to anyone) ──────────────────── */
  function renderStore(){
    const me=myAddr();
    if(!me) return `<div class="bs-h1">🏪 My Store</div><div class="bs-warn">Connect a wallet (WIF mode) to open your store and publish books.</div>`;
    const tabs=[['identity','Identity'],['add','Add Book'],['catalogue','Catalogue'],['orders','Orders'],['worker','Worker'],['log','Log']];
    return `
      <div class="bs-h1">🏪 My Store ${S.myStore?`— ${esc(S.myStore.storeName||'')}`:''}</div>
      <div class="bs-sub">Anyone can be a seller. Books are unlisted by default — share their link to sell.</div>
      ${!isWifMode()?'<div class="bs-warn">⚠ Yours Wallet mode: you can publish, but price/OOS/delist (state-coin spend) and atomic buy need WIF mode.</div>':''}
      <div class="bs-stabs">${tabs.map(([k,l])=>`<button class="bs-stab${S.storeTab===k?' on':''}" data-stab="${k}">${l}</button>`).join('')}</div>
      ${S.storeTab==='identity'?renderStoreIdentity(me):''}
      ${S.storeTab==='add'?renderStoreAdd():''}
      ${S.storeTab==='catalogue'?renderStoreCatalogue():''}
      ${S.storeTab==='orders'?renderStoreOrders():''}
      ${S.storeTab==='worker'?renderStoreWorker():''}
      ${S.storeTab==='log'?`<div class="bs-card2"><div class="bs-card2-t">📊 Activity log</div>${S.logLines.length?`<div class="bs-log">${S.logLines.map(l=>`<div>${esc(l)}</div>`).join('')}</div>`:'<div class="bs-empty">No activity yet.</div>'}</div>`:''}`;
  }
  function renderStoreIdentity(me){
    const ms=S.myStore||{};
    return `<div class="bs-card2">
      <div class="bs-card2-t">🏪 Store Identity</div>
      <div class="bs-hint">Your connected address is the seller. Publishing a store record (BOOK_STORE) lets buyers see your name and link a DNS / worker.</div>
      <div class="bs-field"><label class="bs-label">Store name</label><input class="bs-input" id="bs-store-name" value="${esc(ms.storeName||'')}" placeholder="My Book Store"></div>
      <div class="bs-field"><label class="bs-label">Seller address</label><input class="bs-input" value="${esc(me)}" disabled></div>
      <div class="bs-field"><label class="bs-label">Profile</label><input class="bs-input" value="${esc(activePfId())}" disabled></div>
      <div class="bs-field"><label class="bs-label">Payout address (default: seller)</label><input class="bs-input" id="bs-store-pay" value="${esc(ms.payAddr||me)}"></div>
      <div class="bs-field"><label class="bs-label">DNS name (optional → /d/&lt;name&gt;)</label>
        <div class="bs-dns-row">
          <input class="bs-input" id="bs-store-dns" value="${esc(ms.dnsName||'')}" placeholder="mystore" style="flex:1">
          <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="check-dns">Check</button>
        </div>
        ${_renderDnsStatus()}
      </div>
      <details style="margin-bottom:10px"><summary style="font-size:10px;color:var(--c-text3);cursor:pointer">Worker endpoint (optional)</summary>
        <div class="bs-field" style="margin-top:8px"><label class="bs-label">Worker URL (https paywall — buyers pay it directly)</label><input class="bs-input" id="bs-store-worker" value="${esc(ms.workerUrl||'')}" placeholder="https://api.1bitclaw.com/paywall"></div>
        <div class="bs-field"><label class="bs-label">Worker ECIES pub</label><input class="bs-input" id="bs-store-worker-pub" value="${esc(ms.workerEciesPub||'')}"></div>
        <div class="bs-field"><label class="bs-label">Worker fee % of sale price (0–50, worker keeps this cut)</label><input class="bs-input" id="bs-store-worker-fee" type="number" min="0" max="50" step="0.1" value="${esc(String(ms.workerFeePct||0))}"></div>
      </details>
      <div class="bs-row">
        <button class="bs-btn bs-btn-primary" data-action="save-store">${S.myStore?'Update store':'Create store'}</button>
        ${ms.dnsName?`<button class="bs-btn bs-btn-sec bs-btn-sm" data-action="dns-register">Register ${esc(ms.dnsName)}.bit</button>`:''}
        ${ms.storeId?`<button class="bs-btn bs-btn-sec bs-btn-sm" data-copy="/bookstore/store/${esc(ms.storeId)}">🔗 Store link</button>`:''}
        <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="export-keys" title="Download all your book AES keys as a JSON backup">💾 Export keys</button>
      </div>
    </div>`;
  }
  function renderStoreAdd(){
    if(!S.myStore) return '<div class="bs-warn">Create your store identity first (Identity tab).</div>';
    return `<div class="bs-card2">
      <div class="bs-card2-t">➕ Add New Book</div>
      <div class="bs-row" style="align-items:flex-start">
        <div style="flex:1">
          <div class="bs-field"><label class="bs-label">Title</label><input class="bs-input" id="bs-a-title" placeholder="Book title"></div>
          <div class="bs-field"><label class="bs-label">Author</label><input class="bs-input" id="bs-a-author" placeholder="Author"></div>
          <div class="bs-row" style="gap:8px">
            <div class="bs-field" style="flex:1"><label class="bs-label">Price</label>
              <div class="bs-row" style="gap:4px">
                <input class="bs-input" id="bs-a-price" type="number" min="0" step="any" placeholder="1" style="flex:1">
                <select class="bs-input" id="bs-a-ccy" style="width:72px" title="¢ and $ are charged in sats at the moment of purchase">
                  <option value="c" selected>¢</option><option value="usd">$</option><option value="sat">sat</option>
                </select>
              </div>
            </div>
            <div class="bs-field" style="flex:1"><label class="bs-label">Sub days (0=one-time)</label><input class="bs-input" id="bs-a-subdays" type="number" min="0" placeholder="0"></div>
          </div>
          <div class="bs-field"><label class="bs-label">Category</label>
            <select class="bs-input" id="bs-a-category">
              <option value="">— none —</option>
              ${BOOK_CATEGORIES.map(c=>`<option value="${esc(c.slug)}">${esc(c.label)}</option>`).join('')}
            </select>
          </div>
          <div class="bs-field"><label class="bs-label">Preview (public)</label><input class="bs-input" id="bs-a-preview" placeholder="One-sentence teaser…"></div>
        </div>
        <div style="display:grid;gap:6px;align-content:start">
          <div class="bs-label">Cover</div>
          <img id="bs-a-cover-preview" src="" style="width:90px;height:120px;object-fit:cover;border-radius:5px;border:1px solid var(--c-border);background:var(--c-bg3);display:none">
          <input type="file" accept="image/*" id="bs-a-cover-file" style="font-size:9px;width:120px">
          <div id="bs-a-cover-meta" style="font-size:9px;color:var(--c-text3);line-height:1.5"></div>
          <div style="font-size:9px;color:var(--c-text3)">Auto-compressed to ${COVER_W}×${COVER_H} WebP</div>
          <input class="bs-input" id="bs-a-cover-url" placeholder="or external URL" style="width:120px;font-size:10px">
          <label style="display:flex;align-items:center;gap:5px;font-size:9px;color:var(--c-text2);cursor:pointer;width:120px">
            <input type="checkbox" id="bs-a-cover-hq"> HQ cover (multi-tx)</label>
          <div style="font-size:9px;color:var(--c-text3);width:120px">up to 480×640, ~5-6 extra tx (~15-25K sats fee)</div>
        </div>
      </div>
      <div class="bs-field"><label class="bs-label">Full content (AES-GCM encrypted, published on-chain in chunks)</label>
        <textarea class="bs-ta" id="bs-a-content" rows="8" placeholder="# Chapter 1&#10;The raw text is encrypted locally; only ciphertext goes on-chain."></textarea></div>
      <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--c-text2);margin-bottom:10px;cursor:pointer">
        <input type="checkbox" id="bs-a-listed"> List publicly in Discover (otherwise: by link only)</label>
      <button class="bs-btn bs-btn-primary" data-action="add-book" ${S.busy==='add-book'?'disabled':''}>${S.busy==='add-book'?'Encrypting…':'📚 Encrypt & Publish'}</button>
    </div>`;
  }
  function renderStoreCatalogue(){
    const books=Object.values(S.catalog);
    if(!books.length) return '<div class="bs-empty">No books yet. Add one in the Add Book tab.</div>';
    return `<div class="bs-card2"><div class="bs-card2-t">📋 My Catalogue</div>
      ${books.map(b=>{
        const st=b.delisted?'<span class="bs-badge bs-b-del">delisted</span>':(b.inStock?'<span class="bs-badge bs-b-live">live</span>':'<span class="bs-badge bs-b-oos">oos</span>');
        return `<div class="bs-listrow" style="flex-wrap:wrap">
          <img src="${esc(coverFor(b))}" onerror="this.onerror=null;this.src=${jsq(placeholderCoverDataUrl(b.bookId, b.title))}">
          <div class="bs-listinfo">
            <div class="bs-listtitle">${esc(b.title)} ${st} ${b.listed?'<span class="bs-badge bs-b-pub">public</span>':'<span class="bs-badge bs-b-link">link</span>'}</div>
            <div class="bs-listmeta">${esc(priceLabel(b))}${b.subDays>0?' · '+b.subDays+'d':''} · ${esc(b.bookId)}</div>
          </div>
          <div class="bs-row" style="flex-wrap:wrap;gap:4px">
            <button class="bs-btn bs-btn-sec bs-btn-sm" data-price="${esc(b.bookId)}">Price</button>
            <button class="bs-btn bs-btn-sec bs-btn-sm" data-stock="${esc(b.bookId)}">${b.inStock?'OOS':'Restock'}</button>
            <button class="bs-btn bs-btn-danger bs-btn-sm" data-delist="${esc(b.bookId)}">Delist</button>
            <button class="bs-btn bs-btn-sec bs-btn-sm" data-copy="/bookstore/${esc(b.bookId)}">🔗</button>
          </div>
        </div>`;
      }).join('')}
      <div class="bs-hint" style="margin-top:10px">Price / OOS / Delist each spend the book's 1-sat state-coin (WIF mode) — broadcast from Outbox.</div>
    </div>`;
  }
  async function _checkOrderPayment(order){
    if(order._verifying || order.paymentVerified!=null) return;
    order._verifying=true;
    const v=await verifyPaidOrder(order.bookId, order.buyerAddr, order.orderId, order.buyTxid||order.payTxid);
    order._verifying=false; order.paymentVerified=v.ok; order.paymentReason=v.ok?'':v.reason;
    render();
  }
  function renderStoreOrders(){
    const pending=S.orders.filter(o=>!o.granted);
    return `<div class="bs-card2"><div class="bs-card2-t">📦 Orders — Grant Access</div>
      <div class="bs-hint">Each BOOK_BUY carries the buyer's ECIES pub. Verify payment, then Grant to ECIES-wrap the AES key and publish BOOK_GRANT.</div>
      <div class="bs-row" style="margin-bottom:8px">
        <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="scan-orders" ${S.busy==='scan-orders'?'disabled':''}>${S.busy==='scan-orders'?'Scanning…':'🔍 Scan orders'}</button>
        ${S.orderStatus?`<span class="bs-listmeta">${esc(S.orderStatus)}</span>`:''}
      </div>
      ${pending.length?pending.map(o=>{
        const book=S.catalog[o.bookId]||{}; const hasKey=!!bc().store.get(`bc_v3_bs_key_${o.bookId}`);
        if(o.paymentVerified==null && !o._verifying) _checkOrderPayment(o);
        const payBadge = o.paymentVerified===true ? '<span class="bs-badge bs-b-live" title="On-chain payment output confirmed">✓ payment verified</span>'
          : o.paymentVerified===false ? `<span class="bs-badge bs-b-oos" title="${esc(o.paymentReason||'')}">✗ unverified: ${esc(o.paymentReason||'')}</span>`
          : '<span class="bs-badge bs-b-link">checking payment…</span>';
        return `<div class="bs-listrow" style="flex-wrap:wrap">
          <div class="bs-listinfo">
            <div class="bs-listtitle">${esc(book.title||o.bookId)}</div>
            <div class="bs-listmeta">buyer ${esc(trimAddr(o.buyerAddr))} · ${esc(o.priceSats)} sats${o.cents!=null&&Number.isFinite(o.cents)?' ('+o.cents+'¢)':''} · ${relTime(o.ts)}${o.via==='worker'?' · via worker: '+esc(o.status||''):''}</div>
            <div class="bs-listmeta">pay tx: <a href="https://whatsonchain.com/tx/${esc(o.payTxid)}" target="_blank" style="color:var(--c-accent)">${esc(String(o.payTxid).slice(0,14))}…</a></div>
            <div style="margin-top:3px">${payBadge}</div>
            ${!hasKey?'<div class="bs-exp">⚠ No local AES key (publish from this device to grant)</div>':''}
          </div>
          ${hasKey&&o.eciesPub?`<button class="bs-btn bs-btn-primary bs-btn-sm" data-grant="${esc(o.orderId)}">🔑 Grant</button>`:`<span class="bs-listmeta">${!o.eciesPub?'no ECIES pub':'no key'}</span>`}
        </div>`;
      }).join(''):'<div class="bs-empty">No pending orders.</div>'}
    </div>`;
  }
  function renderStoreWorker(){
    const ms=S.myStore||{};
    return `<div class="bs-card2"><div class="bs-card2-t">🤖 Worker Delegation</div>
      <div class="bs-hint">Delegate grants to a worker: it issues keys after payment. The worker gets per-book AES keys via BOOK_KEYWRAP. Revoke by spending the worker's state-coin.<br>With an <b>https</b> paywall worker (e.g. <code>https://api.1bitclaw.com/paywall</code>) buyers pay it directly and get the key in seconds — cent prices work without waiting for the chain. Save it in Identity too, so new listings carry it.</div>
      <div class="bs-field"><label class="bs-label">Worker URL</label>
        <div class="bs-row" style="gap:4px"><input class="bs-input" id="bs-w-url" value="${esc(ms.workerUrl||'')}" placeholder="https://api.1bitclaw.com/paywall" style="flex:1">
        <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="fetch-worker" title="Read address and ECIES key from the worker's /health">Fetch identity</button></div></div>
      <div class="bs-field"><label class="bs-label">Worker address</label><input class="bs-input" id="bs-w-addr" value="${esc(ms.workerAddr||'')}" placeholder="1Worker…"></div>
      <div class="bs-field"><label class="bs-label">Worker ECIES pub (P-256 b64)</label><input class="bs-input" id="bs-w-pub" value="${esc(ms.workerEciesPub||'')}"></div>
      <div class="bs-row" style="flex-wrap:wrap">
        <button class="bs-btn bs-btn-primary bs-btn-sm" data-action="setup-worker">Authorize + delegate keys</button>
        ${ms.workerAddr?`<button class="bs-btn bs-btn-danger bs-btn-sm" data-action="revoke-worker">Revoke worker</button>`:''}
      </div>
      <div class="bs-card2-t" style="margin-top:16px">⚡ UMS Instant Auto-Grant</div>
      <div class="bs-hint">When a buyer pays, this listener catches their UMS message and sends the decryption key <b>instantly (&lt;1s)</b> — no polling, no manual step. Requires WIF mode and an active wallet connection. Also queues an on-chain BOOK_GRANT as proof.</div>
      <div class="bs-row" style="margin-bottom:8px">
        <button class="bs-btn ${S.autoGrantEnabled?'bs-btn-danger':'bs-btn-primary'} bs-btn-sm" data-action="toggle-ums-grant">${S.autoGrantEnabled?'⏹ Stop UMS listener':'⚡ Start UMS auto-grant'}</button>
        ${S.autoGrantEnabled?'<span class="bs-listmeta" style="margin-left:8px;color:#22c55e">● listening on UMS</span>':''}
      </div>
      <div class="bs-card2-t" style="margin-top:16px">🔑 Policy: Auto-broadcast Grants via Outbox</div>
      <div class="bs-hint">Set policy mode to <b>auto_publish_no_spend</b> for source "bookstore" → shell auto-broadcasts BOOK_GRANT drafts without a manual Outbox step. Go to <b>Policy</b> module → set entity "bookstore" → mode "auto_publish_no_spend".</div>
      <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="set-grant-policy">⚙ Set auto-publish policy for bookstore</button>
      <div class="bs-card2-t" style="margin-top:16px">🖥 Polling Worker (fallback)</div>
      <div class="bs-hint">No server? This tab can poll orders every 20s and auto-grant using local AES keys (keep tab open, WIF mode).</div>
      <button class="bs-btn ${S.workerRunning?'bs-btn-danger':'bs-btn-sec'} bs-btn-sm" data-action="toggle-worker-run">${S.workerRunning?'⏹ Stop polling':'▶ Start polling (20s)'}</button>
      ${S.workerRunning?'<span class="bs-listmeta" style="margin-left:8px">● polling every 20s</span>':''}
      <div class="bs-card2-t" style="margin-top:16px">🛰 Hosted Grant Worker</div>
      <div class="bs-hint">A community-run server that grants keys 24/7 without keeping this tab open — same delegation flow as above (Authorize + delegate keys), just point the worker fields at its address instead of a browser tab. It verifies every payment itself before granting; it never sees your other books' keys unless you also delegate them.</div>
    </div>`;
  }

  function renderDetail(d){
    if(d.loading) return `<div class="bs-overlay" data-overlay><div class="bs-box"><div class="bs-box-body bs-empty">Resolving on-chain…</div></div></div>`;
    if(d.notFound) return `<div class="bs-overlay" data-overlay><div class="bs-box"><div class="bs-box-head"><span class="bs-box-title">Not found</span><button class="bs-btn bs-btn-sec bs-btn-sm" data-action="close-detail">✕</button></div><div class="bs-box-body bs-empty">No on-chain listing for ${esc(d.bookId)}.</div></div></div>`;
    const me=myAddr();
    const inCart=!!S.cart[d.bookId];
    const owned=S.library.find(l=>l.bookId===d.bookId && l.wrappedKey);
    const canBuy = me && d.status!=='DELISTED' && d.inStock!==false && !d.sample;
    const statusBadge=d.status==='DELISTED'?'<span class="bs-badge bs-b-del">delisted</span>':d.inStock===false?'<span class="bs-badge bs-b-oos">out of stock</span>':'<span class="bs-badge bs-b-live">available</span>';
    return `<div class="bs-overlay" data-overlay>
      <div class="bs-box">
        <div class="bs-box-head"><span class="bs-box-title">${esc(d.title)}</span>
          <button class="bs-btn bs-btn-sec bs-btn-sm" data-copy="/bookstore/${esc(d.bookId)}">🔗 Copy link</button>
          <button class="bs-btn bs-btn-sec bs-btn-sm" data-action="close-detail">✕</button></div>
        <div class="bs-box-body">
          <div class="bs-detail-top">
            <img src="${esc(coverFor(d))}" onerror="this.onerror=null;this.src=${jsq(placeholderCoverDataUrl(d.bookId, d.title))}">
            <div style="flex:1">
              <div style="font-size:13px;font-weight:700">${esc(d.title)}</div>
              <div class="bs-listmeta" style="margin:3px 0">${esc(d.author||d.storeName||'')}</div>
              <div style="margin:8px 0"><span class="bs-card-price" style="font-size:16px">${esc(priceLabel(d))}</span> ${d.subDays>0?`<span class="bs-card-sub">⏱ ${esc(d.subDays)}-day access</span>`:''}</div>
              <div class="bs-row" style="flex-wrap:wrap">${statusBadge} ${d.listed?'<span class="bs-badge bs-b-pub">public</span>':'<span class="bs-badge bs-b-link">by link</span>'} ${d.category?`<span class="bs-badge bs-b-link">${esc(catLabel(d.category))}</span>`:''} ${d.listed?'<span class="bs-badge bs-b-pub" title="Also anchored to the cross-app #MARKET feed">also on #MARKET</span>':''}</div>
              ${d.rating?.count?`<div class="bs-listmeta" style="margin-top:4px">${'★'.repeat(Math.round(d.rating.avg))}${'☆'.repeat(5-Math.round(d.rating.avg))} ${d.rating.avg.toFixed(1)} (${d.rating.count})</div>`:''}
            </div>
          </div>
          ${d.sellerAddr?_renderSellerCard(d):''}
          <div style="font-size:12px;line-height:1.6;color:var(--c-text2);margin-bottom:14px">${esc(d.preview||'')}</div>
          ${owned?`<div class="bs-row" style="margin-bottom:12px;align-items:center;gap:2px">
            <span class="bs-listmeta" style="margin-right:6px">Rate this book:</span>
            ${[1,2,3,4,5].map(n=>`<button data-rate-star="${n}" data-rate-book="${esc(d.bookId)}" ${S.busy==='rate-'+d.bookId?'disabled':''} style="background:none;border:none;font-size:18px;cursor:pointer;padding:0 1px;color:#f7931a" title="${n} star${n>1?'s':''}">★</button>`).join('')}
          </div>`:''}
          <div class="bs-row" style="flex-wrap:wrap;margin-bottom:4px">
            ${owned?`<button class="bs-btn bs-btn-primary" data-read="${esc(d.bookId)}">📖 Read (owned)</button>`:''}
            ${!owned && canBuy?`<button class="bs-btn bs-btn-primary" data-cart="${esc(d.bookId)}">${inCart?'✓ In cart':'🧺 Add to cart'}</button>`:''}
            ${!owned && canBuy?`<button class="bs-btn bs-btn-sec" data-buynow="${esc(d.bookId)}" ${!isWifMode()?'disabled title="WIF required"':''}>⚡ Buy now</button>`:''}
            ${!me?'<span class="bs-exp">Connect wallet to buy</span>':''}
            ${d.status==='DELISTED'?'<span class="bs-exp">This book is no longer for sale.</span>':''}
            ${d.sample?'<span class="bs-exp">Sample — not purchasable.</span>':''}
          </div>
          <div class="bs-integrations">
            ${d.listTxid?`<button class="bs-btn bs-btn-sec" data-copy-entity="${esc(d.listTxid)}" title="Universal /e/ link for this listing">🔗 Entity link</button>`:''}
            <button class="bs-btn bs-btn-sec" data-copy="/bookstore/${esc(d.bookId)}" title="Direct book link">📎 Book link</button>
            <button class="bs-btn bs-btn-sec" data-action="add-to-mindmap" data-book-id="${esc(d.bookId)}" title="Open in MindMap as a node">🗺 MindMap</button>
            ${d.storeId?`<button class="bs-btn bs-btn-sec" data-open-store="${esc(d.storeId)}" title="Browse this seller's store">🏪 Store</button>`:''}
            ${d.listTxid?`<div class="bs-entity-link">/e/${esc(d.listTxid.slice(0,12))}…</div>`:''}
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderReader(book){
    const html=esc(book.content).replace(/^# (.+)$/gm,'<h1>$1</h1>').replace(/^## (.+)$/gm,'<h2>$1</h2>').replace(/^### (.+)$/gm,'<h3>$1</h3>');
    return `<div class="bs-overlay" data-overlay>
      <div class="bs-box">
        <div class="bs-box-head"><span class="bs-box-title">📖 ${esc(book.title)}</span><button class="bs-btn bs-btn-sec bs-btn-sm" data-action="close-reader">✕ Close</button></div>
        <div class="bs-box-body"><div class="bs-reader">${html}</div></div>
      </div></div>`;
  }

  /* ── render helpers for integration components ──────────────── */
  function _renderSellerCard(book){
    const addr=book.sellerAddr||''; if(!addr) return '';
    const pf=sellerProfile(addr);
    const meta=book.storeId?S.storesMeta[book.storeId]:null;
    const name=pf?.name||meta?.storeName||trimAddr(addr);
    const dnsName=meta?.dnsName||'';
    const pfId=pf?.pfId||book.pfId||'';
    const avatar=pf?.avatar||'';
    const avatarHtml=avatar
      ? `<img src="${esc(avatar)}" class="bs-pf-avatar" style="width:36px;height:36px;border-radius:50%;image-rendering:pixelated">`
      : `<div class="bs-pf-avatar" style="width:36px;height:36px;font-size:14px">${esc(name.slice(0,1).toUpperCase()||'?')}</div>`;
    return `<div class="bs-seller-card">
      ${avatarHtml}
      <div class="bs-seller-meta">
        <div class="bs-seller-meta-name">${esc(name)}</div>
        <div class="bs-seller-meta-sub">${esc(trimAddr(addr))} ${dnsName?`· <span class="bs-pf-dns">${esc(dnsName)}</span>`:''}</div>
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">
        <button class="bs-btn bs-btn-sec bs-btn-sm" data-pfid="${esc(pfId)}" data-seller="${esc(addr)}">View profile</button>
        ${book.storeId&&book.storeId!=='sample'?`<button class="bs-btn bs-btn-sec bs-btn-sm" data-open-store="${esc(book.storeId)}">Browse store</button>`:''}
      </div>
    </div>`;
  }

  function _renderDnsStatus(){
    const ds=S.dnsStatus; if(!ds||ds.status==='EMPTY') return '';
    if(ds.status==='CHECKING') return `<div class="bs-dns-warn">Checking ${esc(ds.name)}…</div>`;
    if(ds.status==='AVAILABLE') return `<div class="bs-dns-ok">✓ ${esc(ds.name)} is available — click Register to claim it</div>`;
    if(ds.status==='OWNED_BY_ME') return `<div class="bs-dns-ok">✓ ${esc(ds.name)} is yours (registered). Click Register to update record.</div>`;
    if(ds.status==='TAKEN') return `<div class="bs-dns-err">✗ ${esc(ds.name)} is taken by ${esc(trimAddr(ds.owner))}</div>`;
    if(ds.status==='UNAVAIL'||ds.status==='ERROR') return `<div class="bs-dns-warn">${esc(ds.msg||'DNS check failed')}</div>`;
    return '';
  }

  /* ════════════════════ EVENTS ═════════════════════════════════ */
  function attachEvents(){
    if(!_container) return;
    const on=(sel,ev,fn)=>_container.querySelectorAll(sel).forEach(el=>el.addEventListener(ev,fn));

    on('[data-tab]','click',e=>{ S.tab=e.currentTarget.dataset.tab; saveState(); if(S.tab==='discover'&&!S.discover.length) loadDiscover(); else render(); });
    on('[data-stab]','click',e=>{ S.storeTab=e.currentTarget.dataset.stab; render(); });
    on('[data-open]','click',e=>openBookDetail(e.currentTarget.dataset.open));
    on('[data-cart]','click',e=>{ e.stopPropagation(); const id=e.currentTarget.dataset.cart; const b=S.detailBook||S.discover.find(x=>x.bookId===id); if(b) addToCart(b); });
    on('[data-buynow]','click',e=>{ const id=e.currentTarget.dataset.buynow; const b=S.detailBook||S.discover.find(x=>x.bookId===id); if(b){ addToCart(b); checkoutItem(S.cart[id]).then(()=>{ S.detailBook=null; S.tab='library'; saveState(); render(); }); } });
    on('[data-rm-cart]','click',e=>removeFromCart(e.currentTarget.dataset.rmCart));
    on('[data-read]','click',e=>{ e.stopPropagation(); readBook(e.currentTarget.dataset.read); });
    on('[data-renew]','click',e=>renewSub(e.currentTarget.dataset.renew));
    on('[data-price]','click',e=>setPrice(e.currentTarget.dataset.price));
    on('[data-stock]','click',e=>toggleStock(e.currentTarget.dataset.stock));
    on('[data-delist]','click',e=>delistBook(e.currentTarget.dataset.delist));
    on('[data-grant]','click',e=>grantAccess(e.currentTarget.dataset.grant).then(()=>render()));
    on('[data-copy]','click',e=>{ e.stopPropagation(); copyLink(e.currentTarget.dataset.copy); });
    on('[data-copy-entity]','click',e=>{ e.stopPropagation(); copyLink('/e/'+e.currentTarget.dataset.copyEntity); });
    on('[data-seller]','click',e=>{ const a=e.currentTarget.dataset.seller; nav('profile',[a]); });
    // Profile badge click: try to nav by pfId, fallback by addr
    on('[data-pfid]','click',e=>{ e.stopPropagation(); const pfid=e.currentTarget.dataset.pfid, addr=e.currentTarget.dataset.seller; if(pfid) nav('profile',[pfid]); else if(addr) nav('profile',[addr]); });
    on('[data-open-store]','click',e=>{ e.stopPropagation(); const sid=e.currentTarget.dataset.openStore; if(sid){ if(!S.seenStores.includes(sid)) S.seenStores.push(sid); saveState(); S.detailBook=null; S.tab='discover'; loadDiscover(true); } });
    on('[data-cat]','click',e=>{ S.discoverFilter.category=e.currentTarget.dataset.cat||''; render(); });
    on('[data-rate-star]','click',e=>{ e.stopPropagation(); rateBook(e.currentTarget.dataset.rateBook, Number(e.currentTarget.dataset.rateStar)); });
    { const s=_container.querySelector('#bs-disc-search'); if(s) s.addEventListener('input',()=>{
      S.discoverFilter.q=s.value;
      const pos=s.selectionStart;
      render();
      // render() replaces innerHTML wholesale — restore focus/cursor so typing doesn't stutter
      const ns=_container.querySelector('#bs-disc-search');
      if(ns){ ns.focus(); try{ ns.setSelectionRange(pos,pos); }catch(_){} }
    }); }
    { const s=_container.querySelector('#bs-disc-sort'); if(s) s.addEventListener('change',()=>{ S.discoverFilter.sort=s.value; render(); }); }
    on('[data-overlay]','click',e=>{ if(e.target===e.currentTarget){ S.readerBook=null; S.detailBook=null; render(); } });

    on('[data-action]','click',e=>{
      const a=e.currentTarget.dataset.action;
      if(a==='reload-discover') loadDiscover(true);
      else if(a==='open-link'){ const v=(_container.querySelector('#bs-open-link')?.value||'').trim(); if(v.startsWith('store_')){ if(!S.seenStores.includes(v)) S.seenStores.push(v); saveState(); loadDiscover(true);} else if(v) openBookDetail(v); }
      else if(a==='clear-cart') clearCart();
      else if(a==='checkout') checkout();
      else if(a==='scan-grants') scanGrants();
      else if(a==='close-reader'){ S.readerBook=null; render(); }
      else if(a==='close-detail') closeDetail();
      else if(a==='save-store') saveStoreIdentity();
      else if(a==='dns-register') dnsRegister();
      else if(a==='add-book') addBook();
      else if(a==='scan-orders') scanOrders();
      else if(a==='setup-worker') setupWorker();
      else if(a==='fetch-worker') fetchWorkerIdentity();
      else if(a==='pocket-topup') pocketTopUp();
      else if(a==='revoke-worker') revokeWorker();
      else if(a==='toggle-worker-run') toggleWorkerRun();
      else if(a==='toggle-ums-grant'){ S.autoGrantEnabled?stopUmsAutoGrant():startUmsAutoGrant(); render(); }
      else if(a==='set-grant-policy') setGrantPolicy();
      else if(a==='check-dns') checkDnsName();
      else if(a==='export-keys') exportKeys();
      else if(a==='add-to-mindmap'){ const bid=e.currentTarget.dataset.bookId||S.detailBook?.bookId; if(bid) openInMindmap(bid); }
    });

    const cf=_container.querySelector('#bs-a-cover-file');
    if(cf) cf.addEventListener('change',()=>pickCover(cf.files[0]));
  }

  /* ── Policy: auto-broadcast BOOK_GRANT drafts without manual approval ───── */
  async function setGrantPolicy(){
    try{
      await bc()?.settings?.setPolicy?.('bookstore', { mode:'auto_publish_no_spend', caps:{ cooldownSec:5, dailySpendCap:50000, allowedRecordTypes:'BOOK_GRANT' } });
      log('Policy set: bookstore → auto_publish_no_spend for BOOK_GRANT. Grant drafts now auto-broadcast.');
      toast('Policy set! BOOK_GRANT drafts from this store will auto-broadcast without a manual Outbox step.\n\nMode: auto_publish_no_spend (only 0-sat records auto-broadcast)\nScope: BOOK_GRANT only\n\nYou can adjust in Policy module.');
    }catch(e){ log('Policy set failed: '+(e?.message||e)); toast('Failed: '+(e?.message||e)); }
  }

  /* ════════════════════ MODULE REGISTRATION ════════════════════ */
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['bookstore'] = {
    meta: {
      title:'Book Store', icon:'📚',
      description:'Multi-seller encrypted books on BSV — on-chain content, 1-sat state-coin management, ECIES key delivery, worker delegation',
      version:'2.4.0', color:'#f7931a',
      deepLinks:{ base:'/v3/bookstore', params:['bookId|store','storeId?'], example:'/v3/bookstore/bk_abc123' , soul: "# BitClaw Book Store — Soul Document v2.1\n\n> Decentralized bookstore on BSV.\n> Every user is a seller. Books are distributed via link (unlisted by default).\n> Listing management — by spending a 1-sat **state-coin** (WIF owner only).\n> Content is encrypted with AES-GCM and published on-chain in chunks. The key is delivered via ECIES.\n> Integration: Profile, DNS, Discover/#MARKET, /e/ entity-links, MindMap, AG agents.\n\n---\n\n## 1. Roles and model\n\n| Role | Who | What they can do |\n|------|-----|-----------|\n| **Buyer** | anyone | open a book by link, buy, read |\n| **Seller** | anyone with a wallet | publish a store and books, manage price/stock/delisting |\n| **Worker** | Hetzner server or this tab | auto-grant on payment (<1s WS), authorized via BOOK_WORKER |\n\n**Unlisted by default** — a book is only anchored to `#bk_<id12>` + `storeAnchor` + `sellerAddr`.\nMaking it public — the `listed=1` flag: adds `#BOOK_LIST` + `#MARKET`.\n\n**isOwner removed** — there is no global \"owner\". Each user has their own `bc_v3_bs_my_store` record.\n\n---\n\n## 2. Full registry of OP_RETURN records\n\nAll text fields are hex (`textToHex`). Version `v=2` in all records.\n\n```\nBOOK_STORE  |2|storeId|sellerAddr|pfId|stateAddr|nameHex|descHex|dnsName|workerUrl|workerEciesPub|ts\nBOOK_LIST   |2|storeId|bookId|sellerAddr|stateAddr|priceSats|payAddr|subDays|inStock|listed|catHex|titleHex|coverRefHex|previewHex|contentTxid|prevTxid|ts\nBOOK_CONTENT|2|bookId|storeId|sellerAddr|total|index|sha256|encChunkHex|ts\nBOOK_BUY    |2|orderId|storeId|bookId|buyerAddr|buyerEciesPub|priceSats|payTxid|ts\nBOOK_GRANT  |2|orderId|storeId|bookId|buyerAddr|wrappedKeyHex|contentTxid|expiresAt|ts\nBOOK_DELIST |2|storeId|bookId|sellerAddr|reasonHex|prevTxid|ts\nBOOK_WORKER |2|storeId|sellerAddr|workerAddr|workerEciesPub|scope|stateAddr|expiresAt|ts\nBOOK_KEYWRAP|2|bookId|storeId|workerEciesPub|wrappedAesKeyHex|ts\nAG          |agId|pfId|name|instructionHex|filtersJson|intervalSecs   (standard AG)\n```\n\n**BOOK_LIST** — the authoritative listing record. Fields:\n- `stateAddr` — derived address of the state-coin; determines ownership and the listing's \"liveness\"\n- `payAddr` — where the buyer's payment goes (sellerAddr or workerAddr)\n- `subDays` — 0 = one-time purchase; >0 = subscription (expiresAt = `now + subDays*86400000`)\n- `inStock` — `1`/`0`\n- `listed` — `1` = public feed, `0` = link-only\n- `contentTxid` — txid of the first BOOK_CONTENT chunk (fast start for content assembly)\n- `prevTxid` — txid of the previous version of the record (history trace)\n\n---\n\n## 3. Anchors — full scheme\n\nTwo types:\n\n### (a) Fire-and-forget — 1-sat index outputs\n\n| Record | Anchors |\n|--------|-------|\n| BOOK_STORE | `#BOOK_STORES`, `sellerAddr`, `storeAnchor(storeId)` |\n| BOOK_LIST (unlisted) | `#bk_<bookId12>`, `storeAnchor(storeId)`, `sellerAddr`, `stateAddr` |\n| BOOK_LIST (listed=1) | everything above + `#BOOK_LIST` + `#MARKET` |\n| BOOK_CONTENT | `#bk_<bookId12>`, `sellerAddr` |\n| BOOK_BUY | `#ord_<orderId12>`, `sellerAddr` (payAddr), `buyerAddr` |\n| BOOK_GRANT | `buyerAddr`, `#ord_<orderId12>`, `sellerAddr` |\n| BOOK_DELIST | `#bk_<bookId12>`, `sellerAddr` |\n| BOOK_WORKER | `#BOOK_WORKERS`, `sellerAddr`, `workerAddr`, `stateAddr(worker)` |\n| BOOK_KEYWRAP | `workerAddr`, `#bk_<bookId12>` |\n| AG (agent decl) | `#AGENTS`, `sellerAddr` |\n\nAnchor addresses:\n```js\nbkAnchor(bookId)  = addressFromHashtag('#bk_'    + bookId.slice(0,12))\nordAnchor(ordId)  = addressFromHashtag('#ord_'   + orderId.slice(0,12))\nstoreAnchor(sid)  = addressFromHashtag('#store_' + storeId.slice(0,12))\n```\nAll IDs are cryptographically random → `addressFromHashtag` without collisions (not a geohash).\n\n### (b) State-coin — a \"live\" state marker\n\n1 sat to a derived address. **Unspent = active. Spent = updated/removed.**\n\n```js\n// Derivation (deterministic, only the WIF owner can spend it)\nstateAddr(book)   = deriveChildKey(wif, ':bookstore:' + storeId + ':' + bookId).address\nstateAddr(worker) = deriveChildKey(wif, ':bookstore:' + storeId + ':worker:' + workerAddr).address\nlibraryAddr       = deriveChildKey(wif, ':bookstore:library').address\n```\n\n---\n\n## 4. Listing lifecycle via state-coin\n\n```\nPUBLISH                    UPDATE PRICE               DELIST\nin: sellerUTXO              in: [stateAddr coin]        in: [stateAddr coin]\nout: OP_RETURN BOOK_LIST     out: OP_RETURN BOOK_LIST     out: OP_RETURN BOOK_DELIST\nout: 1sat → stateAddr ──►   out: 1sat → stateAddr ──►   (no new coin)\nout: anchors                out: anchors                out: anchors\n        ▲                           ▲                           ▼\n  LIVE: unspent coin=1        LIVE: unspent coin=1      DEAD: unspent coin=0\n  auth txid = funding TX      auth txid = funding TX\n```\n\n**\"Is the book for sale, and for how much?\"** = `fetchUtxos(stateAddr)`:\n- 1 coin → alive; `unspent[0].txid` = funding TX → current price/stock is read from there.\n- 0 coins → taken off sale (DELISTED).\n\nCannot be forged — an attacker cannot spend someone else's derived coin.\n\n### Lifecycle table\n\n| Action | Input | OP_RETURN | New state-coin |\n|---|---|---|---|\n| Publish | sellerUTXO | BOOK_LIST | → stateAddr ✅ |\n| Set price | stateAddr coin | BOOK_LIST (new price) | → stateAddr ✅ |\n| Mark OOS / Restock | stateAddr coin | BOOK_LIST (inStock 0/1) | → stateAddr ✅ |\n| Delist | stateAddr coin | BOOK_DELIST | — (none) ❌ |\n| Authorize worker | sellerUTXO | BOOK_WORKER | → stateAddr(worker) ✅ |\n| Revoke worker | stateAddr(worker) coin | BOOK_WORKER expiresAt=now | — (none) ❌ |\n\n---\n\n## 5. Executor (`window.__v3BookstoreExecuteDraft`)\n\nRegistered in `mount()`. Stays alive after `unmount()` (via `_bcPersist`).  \nThe shell dispatches two `plannedActionKind` types to it:\n\n### `bookstore_buy` — atomic purchase\n\nA single TX: input = buyer funding UTXO; outputs = payment to the seller + OP_RETURN BOOK_BUY + 1-sat anchors + change.\n\n```js\nmeta: { kind:'buy', bookId, orderId, storeId, payAddr, priceSats, sellerAddr }\n// Outputs:\n//   OP_RETURN BOOK_BUY\n//   priceSats → payAddr           ← the actual payment\n//   1sat × anchors                ← index\n//   change → buyerAddr\n```\n\n### `bookstore_state_action` — spend a state-coin\n\n```js\nmeta: {\n  kind: 'state' | 'revoke_worker',\n  bookId, storeId,\n  newStateAddr: '1Abc…' | '',     // '' = delist/revoke (does not revive the coin)\n  spendCoins: [{ address, scope }] // derived key for each coin\n}\n// Outputs:\n//   OP_RETURN (BOOK_LIST / BOOK_DELIST / BOOK_WORKER)\n//   1sat × anchors\n//   if newStateAddr: 1sat → newStateAddr   ← new state-coin\n//   change → sellerAddr\n```\n\n**Building the TX (executor):**\n1. For each `spendCoin` → `deriveChildKey(wif, scope)` → a separate P2PKH input.\n2. Funding input from `fetchUtxos(me)` (covers fee + change + outputs).\n3. Fee estimate: `size = 10 + nInputs×150 + nOutputs×35 + recHexLen/2`, fee = `size×0.1 + 350`.\n4. If change < 546 → the fee absorbs the remainder (dust).\n5. `tx.sign()` → `bc.bsv.broadcast()`.\n\n### Shell patch (v3-shell.js ~4220)\n\n```js\nif (draft.plannedActionKind === 'bookstore_state_action' ||\n    draft.plannedActionKind === 'bookstore_buy') {\n  if (!wif) { setBtnState('❌ WIF required', 'red'); return; }\n  if (typeof window.__v3BookstoreExecuteDraft !== 'function') {\n    setBtnState('❌ Open Book Store first', 'red'); return;\n  }\n  const result = await window.__v3BookstoreExecuteDraft(draft);\n  // markSent, txHistory.record, refreshBalance...\n}\n```\n\n---\n\n## 6. Encryption — full data flow\n\n```\nSELLER (publish)\n  aesKey   = AES-GCM 256 random                      ← crypto.subtle.generateKey\n  encText  = aesEncrypt(fullText, aesKey)             ← \"ivB64:ctB64\"\n  sha      = sha256hex(encText)                       ← for chunk verification\n  chunks   = split(encText, 36000 chars)              ← ~72KB hex per BOOK_CONTENT\n  store: bc_v3_bs_key_{bookId} = aesKey               ← for manual grants\n  store: bc_v3_bs_enc_{bookId} = encText              ← for republishing\n\nBUYER (ECIES keypair from WIF)\n  seed     = sha256(wif + 'bookstore_ecies')\n  privKey  = P-256 from PKCS8(seed[:32])\n  eciesPub = P-256 raw public key → base64            ← in BOOK_BUY\n\nGRANT (seller or worker)\n  wrapped  = eciesWrap(aesKey, buyerEciesPub)\n           = ECDH-ephemeral + AES-GCM: \"ephB64|ivB64|ctB64\"\n  → BOOK_GRANT | ... | textToHex(wrapped) | ...\n\nREAD (buyer)\n  aesKey   = eciesUnwrap(wrapped, wif)                ← recovers the aesKey string\n  encText  = reassemble(BOOK_CONTENT chunks, sha)     ← from the chain, sha256 verified\n  text     = aesDecrypt(encText, aesKey)              ← reading\n```\n\n**AES-GCM format:** `ivBase64 + ':' + ciphertextBase64`  \n**ECIES format:** `ephemeralPubBase64 + '|' + ivBase64 + '|' + ciphertextBase64`\n\n---\n\n## 7. On-chain content — BOOK_CONTENT\n\nFixes the v1 bug (content only in the seller's localStorage).\n\n```\nBOOK_CONTENT|2|bookId|storeId|sellerAddr|total|index|sha256|encChunkHex|ts\n```\n\n- `total` — number of chunks.\n- `index` — 0-based chunk order.\n- `sha256` — hash of the **entire** `encText` (the same on every row, for verifying the whole book).\n- `encChunkHex` — `textToHex(encText.slice(i, i+36000))`.\n- Each chunk is ~36000 chars of `encText` → ~72KB hex → fits within the 100KB OP_RETURN limit.\n\n**Assembly on the buyer's side:**\n```js\nconst recs = scanRecords(bkAnchor(bookId), 'BOOK_CONTENT', 60);\nconst parts = new Array(total).fill(null);\nfor (const r of recs) parts[r.index] = hexToText(r.encChunkHex);\nconst encText = parts.join('');\nif (await sha256hex(encText) !== recs[0].sha256) throw Error('hash mismatch');\n// → aesDecrypt(encText, aesKey)\n```\n\nCached in `S.library[i].encContent` after the first read.\n\n**Sequence publish** — chunks are published as a sequence (bundleId, seqStep 1..N), followed by BOOK_LIST (seqStep N+1). The shell automatically blocks BOOK_LIST until the last chunk has been sent.\n\n---\n\n## 8. Purchasing (Buyer) — two modes\n\n### Mode A — executor (recommended, WIF required)\nAtomic TX: payment + BOOK_BUY record in a single transaction.\n```js\norderId = 'ord_' + uid()\neciesPub = deriveEciesPub(wif)\noutbox.addDraft({\n  plannedActionKind: 'bookstore_buy',\n  meta: { payAddr, priceSats, bookId, orderId },\n  record: `BOOK_BUY|2|${orderId}|${storeId}|${bookId}|${me}|${eciesPub}|${price}|self|${ts}`,\n  anchors: [ordAnchor(orderId), sellerAddr, me],\n})\n```\n\n### Mode B — without an executor (no WIF, or standalone)\nThe UI warns; the \"Buy now\" button is disabled without WIF. For Yours Wallet — 2 steps:  \n`payout_intent` → then the OP_RETURN BOOK_BUY (can be added via sequence).\n\nAfter checkout:  \n- A pending entry is added to `S.library` with no key (`wrappedKey: ''`).  \n- Status is \"pending grant\" until a BOOK_GRANT is received.\n\n---\n\n## 9. Granting access (Grant)\n\n### Manually (My Store → Orders)\n```\nScan orders: scanRecords(sellerAddr, 'BOOK_BUY', 60)\nverifyPayment: link to payTxid via WhatsOnChain (the UI shows the link)\nGrant button:\n  aesKey    = bc.store.get('bc_v3_bs_key_' + bookId)\n  wrapped   = eciesWrap(aesKey, order.eciesPub)\n  expiresAt = subDays > 0 ? now + subDays*86400000 : 0\n  → BOOK_GRANT|2|orderId|storeId|bookId|buyerAddr|textToHex(wrapped)|contentTxid|expiresAt|ts\n    anchors: buyerAddr, #ord_<12>, sellerAddr\n```\n\n### Automatically (in-browser worker, polling every 20s)\n```js\n_workerTick() {\n  await scanOrders()\n  for (o of S.orders.filter(o=>!o.granted)) await grantAccess(o.orderId, silent=true)\n}\n```\nStarted via `toggleWorkerRun()`. The `_workerTimer` timer is cleared in `unmount()`.\n\n### Automatically (WS fast-path, server)\nSame pattern as `v3-tamagotchi.js` (`openMintWs`):\n```\nBuyer → BOOK_BUY → WS message {type:'NEW_ORDER', orderId, eciesPub, ...}\nWorker:\n  aesKey = eciesUnwrap(BOOK_KEYWRAP.wrappedAesKeyToWorker, workerWif)\n  wrapped = eciesWrap(aesKey, buyerEciesPub)\n  ws.send({type:'BOOK_KEY', orderId, wrappedKey})     ← <1s\n  autoBroadcast BOOK_GRANT (on-chain proof)\n```\n\n---\n\n## 10. Library recovery (cross-device)\n\n```\nAny device with the same WIF:\n1. myAddr = wif.toAddress()\n2. libraryAddr = deriveChildKey(wif, ':bookstore:library').address\n3. Scan both: scanRecords(myAddr|libraryAddr, 'BOOK_GRANT', 60)\n4. → S.library[]: { bookId, wrappedKey, sellerAddr, expiresAt }\n5. Pull the content: scanRecords(bkAnchor(bookId), 'BOOK_CONTENT', 60) → reassemble\n6. eciesUnwrap(wrappedKey, wif) → aesKey → aesDecrypt(encText, aesKey) → read\n```\n\n`S.library` in localStorage is a cache; the chain is the source of truth.\n\n---\n\n## 11. Worker delegation\n\n### Authorization\n```\nMy Store → Worker → [Setup]:\n  1. BOOK_WORKER|2|storeId|sellerAddr|workerAddr|workerEciesPub|grant|stateAddr(worker)|0|ts\n     anchors: #BOOK_WORKERS, sellerAddr, workerAddr, stateAddr(worker)\n  2. BOOK_KEYWRAP per book:\n     wrappedAesKeyToWorker = eciesWrap(aesKey_book, workerEciesPub)\n     BOOK_KEYWRAP|2|bookId|storeId|workerEciesPub|textToHex(wrapped)|ts\n     anchors: workerAddr, #bk_<bookId12>\n```\n\n### Revocation\n```\n[Revoke]:\n  plannedActionKind: 'bookstore_state_action'\n  meta.spendCoins: [{ address: stateAddr(worker), scope: ':bookstore:storeId:worker:workerAddr' }]\n  → BOOK_WORKER|2|...|revoke|stateAddr(worker)|now|ts\n  → no new state-coin → worker deauthorized\n```\n\n### Trust model\n- `payAddr = sellerAddr` (default) — the worker only observes; money goes to the seller directly.\n- `payAddr = workerAddr` — the worker accepts payment and forwards it to the seller.  \nCustodial-by-design with BOOK_KEYWRAP: the worker sees the `aesKey` (unwrapped from the keywrap record).  \nIf this trust is undesirable — don't do BOOK_KEYWRAP, grant manually instead.\n\n---\n\n## 12. AG — on-chain Agent Declaration\n\n```\nMy Store → Worker → «Declare as BSV Agent»:\n  agId = 'ag_' + uid()[:12]\n  instruction = { type:'bookstore_worker', storeId, workerUrl, sellerAddr }\n  AG|agId|pfId|Bookstore Auto-Grant|textToHex(JSON(instruction))|[\"BOOK_BUY\"]|12\n  anchors: #AGENTS, sellerAddr\n```\n\nThe 1bitclaw agent runtime picks up the record and automatically runs the auto-grant logic.\n`interval: 12` — polls every 12 seconds.\n\n---\n\n## 13. Integration with the 1bitclaw protocol\n\n### Profile\n```\nSource: bc.profiles.list() → { pfId, name, address, logo/avatar }\nCache:  S.sellerProfiles[addr] = { name, pfId, avatar }\nPopulate:  loadSellerProfiles() on mount() and after loadDiscover()\nUI:        seller badge on every card (avatar + name + DNS chip)\n           seller mini-card in book detail (36px avatar + View profile + Browse store)\nNavigate:  nav('profile', [pfId]) on clicking the badge/button\n```\n\nSeller badge HTML structure:\n```html\n<div class=\"bs-pf-badge\" data-pfid=\"{pfId}\" data-seller=\"{addr}\">\n  <img class=\"bs-pf-avatar\" src=\"{pixelArtLogo}\">  <!-- or a div with the initial -->\n  <span class=\"bs-pf-name\">Alice</span>\n  <span class=\"bs-pf-dns\">alice.bit</span>         <!-- if present -->\n</div>\n```\n\n### DNS\n```\nMy Store → Identity → DNS name field:\n  [Check] → bc.dns.resolve(name) → { status, owner }\n  Statuses:\n    AVAILABLE     → ✓ available   → Register button\n    OWNED_BY_ME   → ✓ yours       → Update button\n    TAKEN         → ✗ taken by 1Abc…\n  [Register] → bc.dns.register(name, 'bookstore', storeId, 365) → Outbox\n```\n\nDNS badge on cards: `S.storesMeta[storeId].dnsName` — loaded in `loadDiscover()` by scanning BOOK_STORE via `storeAnchor`.\n\n### Discover / #MARKET\n```\nBooks with listed=1:\n  anchors include #BOOK_LIST (bookstore Discover) AND #MARKET (GP-style marketplace)\n  bc.data.fetch('market') / the Hetzner indexer will see BOOK_LIST records in #MARKET\nDiscover tab:\n  Loading: scanRecords(addressFromHashtag('#BOOK_LIST'), 'BOOK_LIST', 60)\n           + scanRecords(storeAnchor(sid), 'BOOK_LIST', 40) for seenStores\n  Cache: S.storesMeta, S.sellerProfiles (not persisted to localStorage — RAM only)\n```\n\n### /e/<txid> Entity links\n```\nShell: _handleEntityDeepLink → parses the record type:\n  BOOK_LIST  → Router.navigate('bookstore', false, [parts[3]])  ← parts[3] = bookId\n  BOOK_STORE → Router.navigate('bookstore', false, ['store', parts[2]])\n\nModule: ctx.params[0]\n  bk_xxx          → openBookDetail(bookId)\n  'store', sid    → seenStores.push(sid); loadDiscover()\n\nBook detail integration panel:\n  [🔗 Entity link] → copyLink('/e/' + listTxid)    ← BOOK_LIST txid\n  [📎 Book link]   → copyLink('/v3/bookstore/' + bookId)\n  /e/abc123ef…     → entity-link chip (preview hint)\n```\n\n### MindMap\n```\nBook detail → [🗺 MindMap] → nav('mindmap', ['new', 'bookstore:' + bookId])\nThe MindMap module receives params ['new', 'bookstore:bk_xxx'] and can create a node:\n  type: 'bookstore', ref: bookId, label: book.title\n```\n\n---\n\n## 14. Module structure (UI/UX)\n\n### Top-level tabs\n```\n🛒 Discover  — public books + seenStores books. Seller badges. Refresh.\n               \"Open by bookId/storeId\" field — opens an unlisted book or store.\n🧺 Cart      — cart (multi-seller, persisted). A separate orderId per book.\n               Checkout disabled without WIF (atomic pay required).\n📖 Library   — purchased books. Scan grants. Read (decrypt). Renew sub.\n               Statuses: pending grant / WIF needed / expired / readable.\n🏪 My Store  — admin for any user (6 internal tabs).\n```\n\n### My Store — 6 internal tabs\n\n```\nIdentity    storeName, pfId, payAddr, DNS check/register, store link\nAdd Book    title/author/price/subDays/preview/cover(file or URL)/fullText/listed\n            [Encrypt & Publish] → BOOK_CONTENT chunks + BOOK_LIST sequence\nCatalogue   list of my books with buttons:\n              [Price]   → prompt() → state-coin spend BOOK_LIST(newPrice)\n              [OOS/Restock] → state-coin spend BOOK_LIST(inStock=0/1)\n              [Delist]  → confirm() → state-coin spend BOOK_DELIST (no new coin)\n              [🔗]      → copyLink('/v3/bookstore/' + bookId)\n            State-coin hint at the bottom.\nOrders      [Scan orders] → BOOK_BUY by sellerAddr\n            Each order: buyer, amount, link to payTxid (WhatsOnChain)\n              [🔑 Grant] → ECIES-wrap key → BOOK_GRANT → Outbox\nWorker      workerUrl/workerAddr/workerEciesPub\n              [Authorize + delegate keys] → BOOK_WORKER + BOOK_KEYWRAP per book\n              [Revoke worker] → state-coin spend\n            In-browser worker (polling every 20s):\n              [▶ Start auto-grant] / [⏹ Stop auto-grant]\n            On-chain Agent:\n              [📡 Declare as BSV Agent] → AG record → Outbox\nLog         chronological operation log (max 40 lines)\n```\n\n---\n\n## 15. localStorage schema\n\n| Key | Type | Content |\n|------|-----|-----------|\n| `bc_v3_bs_my_store` | JSON | `{ storeId, storeName, sellerAddr, pfId, dnsName, payAddr, workerUrl, workerEciesPub, workerAddr }` |\n| `bc_v3_bs_catalog` | JSON | `{ bookId: BookEntry }` — my catalog as a seller |\n| `bc_v3_bs_key_{bookId}` | string | base64 AES-256 raw key (seller only) |\n| `bc_v3_bs_enc_{bookId}` | string | `\"ivB64:ctB64\"` encrypted content (for republishing) |\n| `bc_v3_bs_cover_{bookId}` | string | data-URL WebP/JPEG (cover cache) |\n| `bc_v3_bs_library` | JSON | `[{ bookId, orderId, wrappedKey, encContent, sellerAddr, storeId, ts, expiresAt }]` |\n| `bc_v3_bs_cart` | JSON | `{ bookId: { bookId, storeId, sellerAddr, payAddr, priceSats, title } }` |\n| `bc_v3_bs_seen_stores` | JSON | `[storeId]` — stores opened via link |\n| `bc_v3_bs_tab` | string | `'discover'|'cart'|'library'|'store'` |\n\n**In-memory only (not persisted):**\n- `S.sellerProfiles` — `{ addr: { name, pfId, avatar } }`\n- `S.storesMeta` — `{ storeId: { storeName, dnsName, sellerAddr, pfId } }`\n- `S.dnsStatus` — `{ name, status, owner }`\n- `S.orders`, `S.discover`, `S.logLines`\n\n---\n\n## 16. Deep links\n\n| URL | Action |\n|-----|-----|\n| `/v3/bookstore` | Discover |\n| `/v3/bookstore/<bookId>` | openBookDetail(bookId) |\n| `/v3/bookstore/store/<storeId>` | seenStores.push(sid) → loadDiscover() |\n| `/e/<BOOK_LIST_txid>` | shell → bookstore + bookId |\n| `/e/<BOOK_STORE_txid>` | shell → bookstore + store view |\n| `/d/<dnsName>` | dns.resolve → targetRef=storeId → bookstore store view |\n\n```js\nmount(container, ctx) {\n  const [a, b] = ctx.params || [];\n  if (a === 'store' && b) { seenStores.push(b); loadDiscover(); }\n  else if (a)             openBookDetail(a);\n  else                    render(); if (tab==='discover') loadDiscover();\n}\n```\n\n---\n\n## 17. Scan & resolve logic\n\n### `resolveBook(bookId)` — authoritative status via the state-coin\n```\n1. scanRecords(bkAnchor(bookId), 'BOOK_LIST', 40) → all listings for bookId\n2. stateAddr = lists[0].stateAddr\n3. if (!stateAddr) → latest-record-wins fallback (legacy)\n4. fetchUtxos(stateAddr):\n   - 0 coins → DELISTED\n   - 1 coin  → liveTxid = unspent[0].txid → fetchTx(liveTxid) → parse live price/inStock\n5. return { ...liveRecord, status: 'LIVE'|'OOS'|'DELISTED' }\n```\n\n### `loadDiscover()` — multi-seller public feed\n```\n1. scanRecords(addressFromHashtag('#BOOK_LIST'), 'BOOK_LIST', 60) → listed books\n2. for each seenStores[sid]: scanRecords(storeAnchor(sid), 'BOOK_LIST', 40)\n3. dedup by bookId (latest ts), sort desc\n4. loadStoresMeta(storeIds) → scan BOOK_STORE → S.storesMeta\n5. loadSellerProfiles() → S.sellerProfiles\n```\n\n### `fetchContent(bookId)` — assembling encrypted content\n```\nscanRecords(bkAnchor(bookId), 'BOOK_CONTENT', 60)\n  → filter by bookId\n  → parts[total], parts[index], parts[sha256], hexToText(parts[encChunkHex])\n  → new Array(total), fill chunks by index\n  → join('') → sha256hex verify → return encText\n```\n\n---\n\n## 18. Security\n\n| Threat | Protection |\n|--------|-----------|\n| Forging price/delisting | state-coin: only the WIF owner can spend the derived address |\n| Reading without paying | Content is AES-encrypted; the key only exists in BOOK_GRANT (ECIES to the buyer) |\n| Replaying BOOK_BUY | orderId is random (uid()), grant is idempotent per orderId |\n| Worker steals money | payAddr=sellerAddr (default) — money never flows to the worker |\n| Worker reads the books | Custodial-by-design with BOOK_KEYWRAP; skip keywrap = manual grant instead |\n| Delisted book for buyers | BOOK_CONTENT + past BOOK_GRANT are immutable — access is preserved |\n| Tampering with BOOK_CONTENT | sha256 verification when assembling chunks |\n| Impersonating a fake store | stateAddr is derived from the seller's WIF — no one else can create a matching coin |\n\n---\n\n## 19. Files\n\n```\nbookstore_package/\n  index.html                     ← standalone harness (demo WIF, all bc.* mocked)\n  bookstore-soul.md              ← this document\n  modules/\n    v3-bookstore.js              ← module (1406 lines, v2.0.0)\n\ndeploy/\n  modules/\n    v3-bookstore.js              ← deploy copy (identical)\n    v3-shell.js                  ← contains the executor dispatch + entity routing\n```\n\n---\n\n## 20. Deployment\n\n### Add to v3-shell.js (4 places)\n```js\nconst ROUTES = [..., 'bookstore'];\nconst builtins = new Set([..., 'bookstore']);\nconst moduleNames = { ..., 'bookstore': 'bookstore' };\n// sidebar:\n<button class=\"v3-sb-item\" data-page=\"bookstore\" onclick=\"__v3.nav('bookstore')\">\n  <span class=\"ico\">📚</span>Book Store\n</button>\n```\n\n### Add to broadcast-patch-v3-shell.mjs\n```js\nconst PATCH_MODULES = [..., 'bookstore'];\n// entry:\n{ id: 'v3-bookstore', file: './deploy/modules/v3-bookstore.js', manifestKey: 'bookstore' }\n```\n\n### Full deploy cycle\n```bash\nnode broadcast-patch-v3-shell.mjs\nnpx wrangler pages deploy deploy/ --project-name bitclaw\n```\n\n### Standalone test (UI without the blockchain)\n```bash\ncd bookstore_package && npx serve . -p 3002\n# → http://localhost:3002/\n# demo-WIF connected, outbox logs drafts to the console\n# deep-links via #/<params>: http://localhost:3002/#/bk_xxx\n```\n\n### Test inside the shell (local-test)\n```bash\ncd deploy && npx serve . -p 3000 --cors\n# → http://localhost:3000/local-test/\n# → drop bookstore_package.zip → Boot Shell\n# Real bc.*, outbox, executor\n# For state-coin/payment: a WIF with a balance\n```\n\n### Optional — register the store's DNS\n```bash\n# After deployment, in the shell with a WIF:\nbc.dns.register('mystore', 'bookstore', storeId, 365)\n# → /d/mystore opens the Book Store filtered by storeId\n```\n\n---\n\n## 21. Common errors\n\n| Error | Cause | Fix |\n|--------|---------|---------|\n| \"State-coin not found\" | the coin isn't confirmed yet (0-conf) or has already been spent | Wait for confirmation; avoid double spends |\n| \"No funding UTXOs\" | empty wallet | Fund the WIF address |\n| \"Content hash mismatch\" | incomplete/broken chunk assembly | Retry fetchContent; check that all N chunks are on-chain |\n| Buttons disabled in Catalogue | not in WIF mode | Switch to the WIF wallet |\n| Book not showing in Discover | listed=0 or missing #BOOK_LIST anchor | Republish with listed=true |\n| Grant: \"No AES key\" | the book was published from a different device | Import bc_v3_bs_key_{bookId} or republish the content |\n| \"Open Book Store first\" in Outbox | the module isn't mounted | Open Book Store, then broadcast the draft |\n\n---\n\n*Last updated: 2026-05-30 · v2.1 · module v2.0.0 (1406 lines)*\n"},
    },
    mount(container, ctx){
      if(_container) return;
      _container=container; _ctx=ctx||{}; _bcPersist=_ctx.bitclaw||_bcPersist;
      try{
        loadState();
        loadSellerProfiles();
        refreshQuote();
        // Auto-start UMS listener if seller has a store and wallet is connected
        if(S.myStore && myAddr() && isWifMode()) setTimeout(()=>startUmsAutoGrant(), 2000);
        const [a,b]=(_ctx.params||[]);
        if(a==='store' && b){ if(!S.seenStores.includes(b)) S.seenStores.push(b); saveState(); S.tab='discover'; loadDiscover(true); }
        else if(a){ S.tab='discover'; render(); openBookDetail(a); }
        else { render(); if(S.tab==='discover') loadDiscover(); }
      }catch(e){
        container.innerHTML=`<div style="color:#f85149;padding:20px;font-family:monospace"><b>Book Store error:</b> ${esc(e.message)}<pre>${esc(e.stack||'')}</pre></div>`;
      }
    },
    unmount(){
      if(_workerTimer){ clearInterval(_workerTimer); _workerTimer=null; }
      S.workerRunning=false;
      // We do NOT stop the UMS auto-grant: the role is registered in bc.hosts
      // and outlives navigation (render() guards on _container, no DOM needed).
      // Stopping it is done via the module's button or Control Room (bc.hosts.stop).
      // Cancel any pending WS grant requests
      for(const p of Object.values(S.wsGrantPending||{})){ clearTimeout(p.timer); p.cleanUp?.(); }
      S.wsGrantPending={};
      _container=null; _ctx=null;   // keep _bcPersist + executor registered
    },

    // bc.hosts restore: bring up the auto-grant listener without a mount (after reload)
    restoreHost(saved){
      if(S.autoGrantEnabled) return;
      if(!_bcPersist) _bcPersist = window.__v3?.bc || window.bitclaw || null;
      loadState();
      if(S.myStore && myAddr() && isWifMode()) startUmsAutoGrant();
      else throw new Error('Bookstore auto-grant needs WIF wallet + store');
    },
  };
})();
