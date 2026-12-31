/*
 * Data Market — data and digital goods for cents (micropayments-1c-store-plan-2026-11-06, Часть 4).
 *
 * Buyers browse the catalog (the datamarket indexer's signed snapshot, chain
 * fallback), pay a seller's paywall worker directly — the tab signs the payment,
 * the worker verifies it with full SPV, broadcasts it and answers with the key —
 * and read what they bought: files are checked against the sha256 the listing
 * committed to, datasets row by row against its Merkle root. Sellers open a
 * shop, delegate keys to a worker, publish files and datasets (encrypted, in
 * chain up to 5 MB or hosted elsewhere with the hash in chain), and manage
 * price, stock and versions through each listing's state-coin.
 *
 * Records: dm-core.js (DM_*), payments: pay-core.js (DM_BUY, prices, receipts),
 * network: bc.pay (quotes, pocket, BEEF building, worker calls, state-coin spends).
 *
 * Tabs: browse · library · pocket · shop (identity / worker / new / products / orders)
 * Licenses (1.1.0, doc «Слой прав 1BitClaw»): editions of 1Sat-ordinal licenses, OrdLock resale with royalty,
 *   activation, the latest version's key by license — overlay api.1bitclaw.com/bclic + bclic-tx.js.
 * Deep links: /datamarket · /datamarket/p/<productId> · /datamarket/s/<shopId> · /datamarket/licenses
 *             /datamarket/library · /datamarket/pocket · /datamarket/shop[/<sub>]
 */
(function(){
  'use strict';
  let _container=null, _ctx=null, _bcPersist=null;
  const bc = () => _ctx?.bitclaw || _bcPersist || window.__v3?.bc || window.bitclaw || null;
  const D = () => window.bc_dm || null;
  const PC = () => window.bc_pay || null;

  const LS = { agents:'bc_v3_dm_agents', shop:'bc_v3_dm_my_shop', catalog:'bc_v3_dm_catalog', library:'bc_v3_dm_library', tab:'bc_v3_dm_tab', seen:'bc_v3_dm_seen_shops', creditWorkers:'bc_v3_dm_credit_workers', licSpent:'bc_v3_dm_lic_spent' };
  const S = {
    tab:'browse', shopTab:'products',
    products:{}, shops:{}, ratings:{}, source:'', loading:false, status:'', sigOk:null,
    filter:{ q:'', kind:'', cat:'', maxCents:'', sort:'new', shop:'' },
    detail:null, viewer:null, busy:'', quote:null, pocket:null,
    myShop:null, catalog:{}, library:[], orders:[], ordersStatus:'',
    worker:null, // fetched /health of my shop's worker
    operator:null, // { url } when this wallet operates a paywall worker (its /health names us)
    opData:null, opStatus:'',
    credits:{},     // workerUrl → { balance, available, creditsAddr, minTopupSats }
    tryCall:null,   // { status, body, charged, receiptOk } of the last API call from the detail view
    log:[],
  };

  /* ── small helpers ─────────────────────────────────────────────── */
  const esc = (s) => String(s==null?'':s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const trim = (a) => a ? String(a).slice(0,6)+'…'+String(a).slice(-4) : '';
  const uid = () => { const b=new Uint8Array(8); crypto.getRandomValues(b); return Array.from(b,x=>x.toString(16).padStart(2,'0')).join(''); };
  const BUY_SEAL_NS = 'dm_buy_seal'; // bc.crypto key namespace of the buyer's sealed copy of a private purchase (DM_BUY v2)
  const myAddr = () => bc()?.wallet?.getAddress?.() || bc()?.identity?.getAddress?.() || '';
  const myWif = () => bc()?.wallet?.getWif?.() || null;
  const anchor = (tag) => { try{ return bc()?.util?.addressFromHashtag?.(tag) || null; }catch(_){ return null; } };
  const load = (k, d) => { try{ const v=JSON.parse(localStorage.getItem(k)||'null'); return v==null?d:v; }catch(_){ return d; } };
  const save = (k, v) => { try{ localStorage.setItem(k, JSON.stringify(v)); }catch(_){} };
  function log(m){ S.log.unshift(new Date().toLocaleTimeString()+'  '+m); S.log=S.log.slice(0,60); }
  function toast(msg){
    try{
      const t=document.createElement('div');
      t.textContent=msg; t.className='dm-toast';
      (document.getElementById('v3')||document.body).appendChild(t);
      setTimeout(()=>t.remove(), 4200);
    }catch(_){}
  }
  function _dialog(msg, withInput, def){
    return new Promise(resolve=>{
      const ov=document.createElement('div'); ov.className='dm-modal';
      ov.innerHTML=`<div class="dm-modal-box"><div class="dm-modal-msg">${esc(msg)}</div>
        ${withInput?`<input class="dm-input" id="dm-dlg-in" value="${esc(def||'')}">`:''}
        <div class="dm-row" style="justify-content:flex-end;margin-top:12px">
          <button class="dm-btn dm-btn-sec" id="dm-dlg-no">Cancel</button><button class="dm-btn dm-btn-pri" id="dm-dlg-ok">OK</button></div></div>`;
      (document.getElementById('v3')||document.body).appendChild(ov);
      const done=(v)=>{ ov.remove(); resolve(v); };
      ov.querySelector('#dm-dlg-no').onclick=()=>done(withInput?null:false);
      ov.querySelector('#dm-dlg-ok').onclick=()=>done(withInput?ov.querySelector('#dm-dlg-in').value:true);
      ov.querySelector('#dm-dlg-in')?.focus();
    });
  }
  const confirmAsk = (m) => _dialog(m,false);
  const promptAsk = (m,d) => _dialog(m,true,d);

  /* ── crypto: content (AES-GCM) and the reading key (ECIES P-256) ── */
  const b64 = (u8) => { let s=''; const a=new Uint8Array(u8); for(let i=0;i<a.length;i+=0x8000) s+=String.fromCharCode.apply(null,a.subarray(i,i+0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), c=>c.charCodeAt(0));
  async function sha256Hex(data){ const bytes=typeof data==='string'?new TextEncoder().encode(data):data; return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join(''); }
  async function aesEncrypt(plainBytes){
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const ct=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,plainBytes);
    return { keyB64:b64(await crypto.subtle.exportKey('raw',key)), enc:b64(iv)+':'+b64(ct) };
  }
  async function aesDecrypt(enc, keyB64){
    const [ivB64,ctB64]=String(enc).split(':');
    const key=await crypto.subtle.importKey('raw',unb64(keyB64),{name:'AES-GCM'},false,['decrypt']);
    return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(ivB64)},key,unb64(ctB64)));
  }
  // Same P-256 ECIES as the Book Store / paywall worker; the reading key has its own tag here.
  const ECIES_TAG='datamarket_ecies';
  function _pkcs8(b32){ const pre=new Uint8Array([0x30,0x41,0x02,0x01,0x00,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,0x3d,0x02,0x01,0x06,0x08,0x2a,0x86,0x48,0xce,0x3d,0x03,0x01,0x07,0x04,0x27,0x30,0x25,0x02,0x01,0x01,0x04,0x20]); const o=new Uint8Array(pre.length+32); o.set(pre); o.set(b32,pre.length); return o.buffer; }
  async function _eciesPriv(wif){ const seed=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(wif)+ECIES_TAG))); return crypto.subtle.importKey('pkcs8',_pkcs8(seed.slice(0,32)),{name:'ECDH',namedCurve:'P-256'},true,['deriveKey']); }
  async function eciesPub(wif){ const p=await _eciesPriv(wif); const j=await crypto.subtle.exportKey('jwk',p); const pub=await crypto.subtle.importKey('jwk',{kty:j.kty,crv:j.crv,x:j.x,y:j.y,key_ops:[]},{name:'ECDH',namedCurve:'P-256'},true,[]); return b64(await crypto.subtle.exportKey('raw',pub)); }
  async function eciesUnwrap(wrapped, wif){
    const [e,iv,ct]=String(wrapped).split('|');
    const priv=await _eciesPriv(wif);
    const eph=await crypto.subtle.importKey('raw',unb64(e),{name:'ECDH',namedCurve:'P-256'},false,[]);
    const sk=await crypto.subtle.deriveKey({name:'ECDH',public:eph},priv,{name:'AES-GCM',length:256},false,['decrypt']);
    return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv)},sk,unb64(ct)));
  }
  async function eciesWrap(payload, pubB64){
    const pub=await crypto.subtle.importKey('raw',unb64(pubB64),{name:'ECDH',namedCurve:'P-256'},false,[]);
    const eph=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveKey']);
    const sk=await crypto.subtle.deriveKey({name:'ECDH',public:pub},eph.privateKey,{name:'AES-GCM',length:256},false,['encrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const ct=await crypto.subtle.encrypt({name:'AES-GCM',iv},sk,new TextEncoder().encode(payload));
    return b64(await crypto.subtle.exportKey('raw',eph.publicKey))+'|'+b64(iv)+'|'+b64(ct);
  }
  // Product keys at rest: encrypted with the seller's WIF (bc.crypto), like the Book Store's.
  async function setProductKey(productId, version, keyB64){
    const k=`bc_v3_dm_key_${productId}_${version}`, wif=myWif();
    if(wif && bc()?.crypto?.encrypt){ try{ bc().store.set(k,'ENC1:'+await bc().crypto.encrypt(keyB64,wif,'datamarket:key:'+productId+':'+version)); return; }catch(_){} }
    bc()?.store?.set?.(k,keyB64);
  }
  async function getProductKey(productId, version){
    const raw=bc()?.store?.get?.(`bc_v3_dm_key_${productId}_${version}`);
    if(!raw) return null;
    if(!raw.startsWith('ENC1:')) return raw;
    try{ return await bc().crypto.decrypt(raw.slice(5),myWif(),'datamarket:key:'+productId+':'+version); }catch(_){ return null; }
  }

  /* ── prices ────────────────────────────────────────────────────── */
  function priceLabel(p){
    const P=PC(); if(!P) return String(p?.priceMinor||'');
    const unit = p.unit==='call' ? ' / call' : p.unit==='day' ? ' / day' : '';
    const main = P.formatPrice(p.priceMinor, p.ccy);
    if(p.ccy==='SAT' || !S.quote) return main+unit;
    const sats=P.satsFor(p.priceMinor, p.ccy, S.quote.satsPerUsd);
    return `${main}${unit} ≈ ${P.formatPrice(sats,'SAT')}`;
  }
  function centsOf(p){
    const P=PC(); if(!P) return null;
    if(p.ccy==='USD') return p.priceMinor;
    if(p.ccy==='USDm') return p.priceMinor/1000;
    return S.quote ? P.minorFor(p.priceMinor,'USDm',S.quote.satsPerUsd)/1000 : null;
  }
  async function refreshQuote(){
    try{ const q=await bc()?.pay?.quote?.(); if(q && (!S.quote || S.quote.satsPerUsd!==q.satsPerUsd)){ S.quote=q; render(); } }catch(_){}
  }

  /* ── chain reads ───────────────────────────────────────────────── */
  async function scanRecords(address, prefix, limit, opts){
    const v2=bc()?.v2data; if(!v2||!address) return [];
    if(v2.fetchHistoryWithData){
      const hist=await v2.fetchHistoryWithData(address, opts).catch(()=>[]);
      return hist.filter(r=>(r.op_return||'').startsWith(prefix)).slice(-(limit||60)).reverse()
        .map(r=>({ txid:r.tx_hash||r.txid, record:r.op_return||'' }));
    }
    const hist=(await v2.fetchHistory(address, opts).catch(()=>[])).slice(-(limit||60)).reverse();
    const out=[];
    for(const h of hist){
      const txid=h.tx_hash||h.txid;
      const tx=await v2.fetchTx(txid).catch(()=>null);
      const rec=tx?(v2._decodeOpReturn(tx)||''):'';
      if(rec.startsWith(prefix)) out.push({ txid, record:rec });
    }
    return out;
  }

  async function loadCatalog(){
    S.loading=true; S.status='Loading catalog…'; render();
    let snap=null;
    try{ snap=await bc()?.v2data?.fetchSnapshot?.('datamarket'); }catch(_){}
    if(snap?.products){
      S.products=snap.products; S.shops=snap.shops||{}; S.ratings=snap.ratings||{}; S.source='indexer';
      S.status=`${Object.keys(S.products).length} products · signed catalog`;
      try{ const v=await bc()?.net?.verifySnapshotSig?.(snap); S.sigOk = v ? !!v.ok : null; }catch(_){ S.sigOk=null; }
    } else {
      // chain fallback: newest DM_LIST per product from #DM_LIST, shops from #DM_SHOPS
      const dm=D(); const products={}, shops={};
      for(const r of await scanRecords(anchor(dm.anchors.listed),'DM_LIST',120)){
        const l=dm.parseListing(r.record); if(!l) continue;
        if(!products[l.productId] || l.ts>products[l.productId].ts) products[l.productId]={ ...l, txid:r.txid, status:l.inStock?'LIVE':'OOS' };
      }
      for(const r of await scanRecords(anchor(dm.anchors.shops),'DM_SHOP',120)){
        const s=dm.parseShop(r.record); if(s && (!shops[s.shopId] || s.ts>shops[s.shopId].ts)) shops[s.shopId]={ ...s, txid:r.txid };
      }
      for(const p of Object.values(products)){ p.workerUrl=shops[p.shopId]?.workerUrl||''; p.shopName=shops[p.shopId]?.name||''; }
      S.products=products; S.shops=shops; S.source='chain';
      S.status=`${Object.keys(products).length} products · read from chain (indexer unavailable)`;
    }
    S.loading=false; render();
  }

  // The listing as it stands now: the version its state-coin points at (null = not for sale).
  // `shopId` (when the caller knows it) points the scan at the SHOP's anchor, which carries listings only;
  // the product's own anchor also holds every DM_CHUNK of its content, and reading those just to find the
  // listing made a 5 MB file's purchase wait for ~60 transactions.
  // zeroConf: the default history read is confirmed-only, so a product published minutes ago (its listing and its
  // state-coin still in the mempool) could not be opened by link or bought until a block arrived — while the worker
  // was already selling it (found live 2026-11-09). The listing is still the one the state-coin points at; fetchUtxos
  // already includes unconfirmed coins.
  const ZERO_CONF={ zeroConf:true };
  async function resolveLive(productId, shopId){
    const dm=D();
    let recs=[];
    if(shopId) recs=await scanRecords(anchor(dm.anchors.shop(shopId)),'DM_LIST',200,ZERO_CONF);
    let lists=recs.map(r=>({ ...dm.parseListing(r.record), txid:r.txid })).filter(l=>l.productId===productId);
    if(!lists.length){
      recs=await scanRecords(anchor(dm.anchors.product(productId)),'DM_LIST',40,ZERO_CONF);
      lists=recs.map(r=>({ ...dm.parseListing(r.record), txid:r.txid })).filter(l=>l.productId===productId);
    }
    if(!lists.length) return null;
    lists.sort((a,b)=>b.ts-a.ts);
    const coins=await bc()?.bsv?.fetchUtxos?.(lists[0].stateAddr).catch(()=>[])||[];
    if(!coins.length) return null;
    const live=lists.find(l=>l.txid===coins[0].txid) || lists[0];
    // a shop the signed catalog does not list yet (just opened) has no worker URL to buy from
    if(!workerOf(live)){ const w=await workerFromCatalog(live.productId); if(w) live.workerUrl=w; }
    return live;
  }
  function workerOf(p){
    const u=p.workerUrl || S.shops[p.shopId]?.workerUrl || '';
    return /^https:\/\//.test(u) ? u.replace(/\/+$/,'') : '';
  }
  // The only worker URL taken without the indexer, and a FIXED one — never read from chain data, where anyone can
  // post a record to a shop's anchor: the platform worker's own catalog says whether it sells this product (it only
  // lists what it has verified: the listing, the shop's delegation and the key).
  async function workerFromCatalog(productId){
    try{
      const r=await fetch(DEFAULT_WORKER+'/catalog.json',{ cache:'no-store', signal:(typeof AbortSignal!=='undefined'&&AbortSignal.timeout)?AbortSignal.timeout(8000):undefined });
      if(!r.ok) return '';
      const c=await r.json();
      return (c.items||[]).some(x=>x.productId===productId) ? DEFAULT_WORKER : '';
    }catch(_){ return ''; }
  }

  /* ── buying ────────────────────────────────────────────────────── */
  // opts.gift: pay for someone else (their address; the key is wrapped to THEIR ECIES key and reaches them over UMS / Restore)
  // opts.promo: a seller's 'dmv1.' code
  async function buy(p, opts={}){
    const b=bc(), P=PC(), dm=D();
    if(!myWif()){ toast('Buying needs the WIF wallet (the tab signs the payment).'); return; }
    const workerUrl=workerOf(p);
    if(!workerUrl){ toast('This shop has no paywall worker — it cannot sell yet.'); return; }
    if(p.kind!=='file' && p.kind!=='dataset' && p.kind!=='feed'){ toast('APIs are paid per call with credits — see the API box.'); return; }
    S.busy='buy:'+p.productId; render();
    try{
      const live=await resolveLive(p.productId, p.shopId);
      if(!live){ toast('This product is no longer for sale.'); return; }
      let priced=await b.pay.priceOf(dm.priceTerms(live));
      let days=1;
      if(live.kind==='feed'){
        days=parseInt(await promptAsk(`Subscribe to "${live.title}" — how many days? (${priced.label} per day)`,'30')||'',10);
        if(!(days>=1 && days<=366)){ return; }
        priced={ ...priced, sats:priced.sats*days, label:`${days} day(s) · `+priced.label+'/day' };
      }
      let voucher=null;
      if(opts.promo){
        try{ voucher=JSON.parse(atob(String(opts.promo).trim().replace(/^dmv1\./,''))); }catch(_){ toast('That promo code is not valid.'); return; }
        if(voucher.productId!==live.productId){ toast('That code is for another product.'); return; }
        const bps=Number(voucher.discountBps)||0;
        priced={ ...priced, sats:Math.max(1,Math.floor(priced.sats*(10000-bps)/10000)), label:priced.label+` − ${bps/100}% promo` };
      }
      let giftTo='', giftPub='';
      if(opts.gift){
        giftTo=String(opts.gift).trim();
        giftPub=await recipientEciesPub(giftTo);
        if(!giftPub){ toast('That address has not published an encryption key (profile), so a gift cannot be sealed for it.'); return; }
      }
      const cents = priced.quote ? P.minorFor(priced.sats,'USDm',priced.quote.satsPerUsd)/1000 : null;
      const bal=await b.pay.pocketBalance().catch(()=>({ sats:0 }));
      const from = bal.sats >= priced.sats+300 ? 'pocket' : 'main';
      const auto = from==='pocket' && cents!=null ? await b.pay.autoPayAllowed(cents) : { ok:false };
      if(!auto.ok){
        const src = from==='pocket' ? 'your micropayment pocket' : 'your main wallet';
        if(!await confirmAsk(`Buy "${live.title}" for ${priced.label}?\n\nPaid from ${src}. The seller's worker checks the payment and sends the key in seconds.${giftTo?`\n\nGift for ${giftTo}.`:''}`)) return;
      }
      const me=myAddr(), wif=myWif();
      const orderId='ord_'+uid(), ts=Date.now();
      const buyRecord=P.buildBuyRecord('DM',{ orderId, productId:live.productId, buyerAddr:me, beneficiaryAddr:giftTo||'', buyerEciesPub:giftTo?giftPub:await eciesPub(wif), units:days,
        priceSats:priced.sats, quote:priced.quote?.verified?priced.quote:null, ts,
        // the version the buyer saw: the worker refuses the payment if the seller published another one meanwhile (audit F13)
        ...(live.version!=null&&(live.kind==='file'||live.kind==='dataset')?{ version:live.version, contentSha256:live.contentSha256||'' }:{}) });
      // private purchase (audit F14): the chain gets a commitment + a copy only this wallet can open; the record goes to the worker
      const buySalt=uid()+uid();
      let sealed=''; try{ sealed=await b.crypto.encrypt(JSON.stringify({ o:orderId, p:live.productId, w:workerUrl, r:buyRecord, s:buySalt }), wif, BUY_SEAL_NS); }catch(_){}
      const record=P.buildBuyCommitment(await P.commitBuyRecord(buyRecord, buySalt), sealed);
      const built=await b.pay.buildPayment({ outputs:[{ address:live.payAddr, satoshis:priced.sats }], record, from });
      const r=await b.pay.submit(workerUrl, live.productId, { orderId, beefHex:built.beefHex, buyReveal:{ record:buyRecord, salt:buySalt }, ...(voucher?{ voucher }:{}) });
      if(r.status===200 || r.status===202 || r.status===0){
        b.pay.commitPayment(built); S.pocket=null;
        if(auto.ok && r.status!==0) b.pay.recordAutoSpend(cents);
        if(giftTo){
          const code='dmgift.'+btoa(JSON.stringify({ orderId, productId:live.productId, workerUrl }));
          try{ await navigator.clipboard.writeText(code); }catch(_){}
          log(`Gift ${live.title} → ${giftTo}`);
          S.busy=''; render();
          await promptAsk(`Gift paid${r.status===200?'':' (the key follows once the payment is accepted)'}. Send this code to the recipient — they paste it in Library → Redeem gift:`, code);
          S.tab='browse'; S.detail=null; return;
        }
        if(live.kind==='feed'){
          log(`Subscribed ${live.title} · ${priced.label}`);
          toast(r.status===200?'Subscribed — open "Read feed" on the product.':(r.body?.reason||'Payment sent — the subscription starts when the network accepts it.'));
          S.busy=''; render(); return;
        }
        upsertLibrary({ orderId, productId:live.productId, title:live.title, kind:live.kind, version:live.version, contentSha256:live.contentSha256,
          merkleRoot:live.merkleRoot, contentRef:live.contentRef, shopId:live.shopId, sellerAddr:live.sellerAddr, workerUrl, txid:built.txid, ts,
          paid:priced.label, buyReveal:{ record:buyRecord, salt:buySalt }, ...grantFields(r.body) });
        if(r.status===200){ toast('Bought — open it in Library.'); log(`Bought ${live.title} · ${priced.label}`); }
        else { toast(r.body?.reason||'Payment sent — the key arrives shortly.'); pollOrder(workerUrl, orderId); }
        S.tab='library'; S.detail=null;
      } else {
        toast('Purchase refused: '+(r.body?.reason||('HTTP '+r.status)));
        log(`Refused (${r.status}): ${r.body?.reason||''}`);
      }
    }catch(e){ toast(e?.code==='LOW_FUNDS' ? e.message+' — top up in Pocket.' : 'Purchase failed: '+(e?.message||e)); }
    finally{ S.busy=''; render(); }
  }
  // A contact's encryption key: a profile this browser already knows (as inbox.js does first), else none.
  async function recipientEciesPub(addr){
    try{ const hit=(bc()?.profiles?.list?.()||[]).find(x=>(x.address===addr||x.addr===addr||x.inboxAddr===addr) && x.eciesPub); if(hit) return hit.eciesPub; }catch(_){}
    try{ const c=JSON.parse(localStorage.getItem('bc_v3_ecies_'+addr)||'null'); if(c?.pub) return c.pub; }catch(_){}
    return '';
  }
  const grantFields = (body) => body?.grant ? { wrappedKey:body.grant.wrappedKey, receipt:body.receipt||null, receiptSig:body.receiptSig||'', workerPub:body.workerPub||'' } : {};
  function upsertLibrary(e){
    const i=S.library.findIndex(x=>x.orderId===e.orderId);
    if(i>=0) S.library[i]={ ...S.library[i], ...e }; else S.library.unshift(e);
    save(LS.library, S.library);
  }
  async function pollOrder(workerUrl, orderId){
    for(let i=0;i<60;i++){
      await new Promise(r=>setTimeout(r, i<12?5000:30000));
      const r=await bc()?.pay?.orderStatus?.(workerUrl, orderId);
      if(r?.status===200 && r.body?.grant){ upsertLibrary({ orderId, ...grantFields(r.body) }); log('Key arrived for '+orderId.slice(0,12)+'…'); render(); return; }
      if(r && r.status>=400 && r.status!==404){ log(`Order ${orderId.slice(0,12)}…: ${r.body?.reason||r.status}`); return; }
    }
  }

  // Purchases made on another device: DM_BUY records in my main and pocket history → ask each worker again.
  // The recipient of a gift pastes the sender's 'dmgift.' code: the worker answers with the key wrapped to THEIR key.
  async function redeemGift(code){
    let g; try{ g=JSON.parse(atob(String(code||'').trim().replace(/^dmgift\./,''))); }catch(_){ toast('That gift code is not valid.'); return; }
    if(!g?.orderId || !g?.productId || !/^https:\/\//.test(g.workerUrl||'')){ toast('That gift code is not valid.'); return; }
    S.busy='restore'; render();
    try{
      const p=S.products[g.productId] || await resolveLive(g.productId) || {};
      const res=await bc().pay.orderStatus(g.workerUrl, g.orderId);
      if(res.status===200 && res.body?.grant){
        upsertLibrary({ orderId:g.orderId, productId:g.productId, title:p.title||g.productId, kind:p.kind, version:res.body.grant.version||p.version,
          contentSha256:res.body.grant.contentSha256||p.contentSha256, merkleRoot:res.body.grant.merkleRoot||p.merkleRoot, contentRef:res.body.grant.contentRef||p.contentRef,
          shopId:p.shopId, sellerAddr:p.sellerAddr, workerUrl:g.workerUrl, ts:Date.now(), gift:true, ...grantFields(res.body) });
        toast('Gift added to your Library.'); S.tab='library';
      } else toast(res.body?.reason || 'The gift is not ready yet — try again in a minute.');
    }catch(e){ toast('Could not redeem: '+(e?.message||e)); }
    S.busy=''; render();
  }
  async function restorePurchases(){
    const me=myAddr(); if(!me||!myWif()){ toast('Connect the WIF wallet first.'); return; }
    S.busy='restore'; render();
    let found=0;
    try{
      const addrs=[me]; try{ const pk=await bc().pay.pocketKey(); addrs.push(pk.address); }catch(_){}
      for(const a of addrs){
        for(const r of await scanRecords(a,'DM_BUY',80)){
          let b=PC().parseBuyRecord(r.record), reveal=null, sealedWorker='';
          if(b && b.v===2){ // private purchase: open this wallet's own sealed copy
            try{ const d=await bc().crypto.decrypt(b.sealed, myWif(), BUY_SEAL_NS); const o=typeof d==='string'?JSON.parse(d):d; reveal={ record:o.r, salt:o.s }; sealedWorker=o.w||''; b=PC().parseBuyRecord(o.r); }catch(_){ b=null; }
          }
          if(!b || (b.buyerAddr!==me && b.beneficiaryAddr!==me) || S.library.find(x=>x.orderId===b.orderId && x.wrappedKey)) continue;
          const p=S.products[b.productId] || await resolveLive(b.productId);
          const wurl=(p?workerOf(p):'')||sealedWorker;
          if(!wurl) continue;
          const res=await bc().pay.orderStatus(wurl, b.orderId);
          if(res.status===200 && res.body?.grant){
            upsertLibrary({ orderId:b.orderId, productId:b.productId, title:p.title, kind:p.kind, version:res.body.grant.version||p.version,
              contentSha256:res.body.grant.contentSha256||p.contentSha256, merkleRoot:res.body.grant.merkleRoot||p.merkleRoot, contentRef:res.body.grant.contentRef||p.contentRef,
              shopId:p.shopId, sellerAddr:p.sellerAddr, workerUrl:wurl, txid:r.txid, ts:b.ts, ...(reveal?{ buyReveal:reveal }:{}), ...grantFields(res.body) });
            found++;
          }
        }
      }
      toast(found?`Restored ${found} purchase(s).`:'Nothing new to restore.');
    }catch(e){ toast('Restore failed: '+(e?.message||e)); }
    S.busy=''; render();
  }

  /* ── licenses: editions as 1Sat ordinals (doc «Слой прав 1BitClaw») ────
   * A license is a plain 1Sat ordinal (Yours and 1Sat markets see it), sold through the standard OrdLock.
   * The overlay (api.1bitclaw.com/bclic) knows holders, listings and what the author is owed; the paywall
   * worker hands the latest version's key to the holder. Built and signed here (bclic-tx.js), sent as BEEF to
   * the overlay, which checks SPV and broadcasts. WIF wallet only: Yours cannot sign the OrdLock purchase. */
  const OVERLAY='https://api.1bitclaw.com/bclic';
  const BT=()=>{ const f=window.bc_bclic_tx_create, sdk=bc()?.util?.sdk; if(!f||!sdk||!D()) return null; try{ return (BT._c ||= f(sdk, D())); }catch(_){ return null; } };
  // bclic-tx.js comes from this deploy, sha256-checked against _integrity.json the way the shell loads modules
  let _btLoad=null;
  function ensureBT(){
    if(window.bc_bclic_tx_create) return Promise.resolve();
    return _btLoad ||= (async()=>{
      const sfx=window.__LQ__?.getCacheBustSuffix ? await window.__LQ__.getCacheBustSuffix('bclic-tx.js') : '';
      const r=await fetch('/modules/bclic-tx.js'+sfx); if(!r.ok) throw new Error('bclic-tx.js HTTP '+r.status);
      const code=await r.text();
      if(typeof window.__LQ__?.verifyModuleIntegrity!=='function') throw new Error('integrity checker unavailable — refusing to run bclic-tx.js');
      if(!(await window.__LQ__.verifyModuleIntegrity('bclic-tx.js', code)).ok) throw new Error('bclic-tx.js failed the integrity check');
      const el=document.createElement('script'); el.textContent=code; document.body.appendChild(el);
    })().catch(e=>{ _btLoad=null; throw e; });
  }
  async function ovl(path, body){
    const r=await fetch(OVERLAY+path, body?{ method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(body), cache:'no-store' }:{ cache:'no-store' });
    const j=await r.json().catch(()=>({}));
    if(!r.ok && !j.status) throw new Error(j.error||('overlay HTTP '+r.status));
    return j;
  }
  const licQ=(query)=>ovl('/lookup',{ service:'ls_bclic', query }).then(j=>j.result||{});
  const fromBeef=(hex)=>bc().util.sdk.Transaction.fromBEEF(bc().util.sdk.Utils.toArray(hex,'hex'));
  const _srcMemo=new Map();
  async function srcTx(txid){ if(!_srcMemo.has(txid)) _srcMemo.set(txid, ovl('/ancestry/'+txid).then(j=>{ if(!j.beef) throw new Error(j.error||'no ancestry'); return fromBeef(j.beef); }).catch(e=>{ _srcMemo.delete(txid); throw e; })); return _srcMemo.get(txid); }
  const licKey=()=>{ const w=myWif(); if(!w) throw new Error('Licenses need the WIF wallet (Yours cannot sign an OrdLock purchase yet).'); return bc().util.sdk.PrivateKey.fromWif(w); };
  // coins of at least 1000 sat only: a 1-sat output may be an ordinal (a license!) and must never pay a fee
  async function fundingInputs(need){
    const spent=new Set(S.licSpent||[]);
    const utxos=((await bc().bsv.fetchUtxos(myAddr()))||[]).map(u=>({ txid:u.txid||u.tx_hash, vout:u.vout??u.tx_pos, satoshis:Number(u.satoshis??u.value) }))
      .filter(u=>u.satoshis>=1000 && !spent.has(u.txid+'_'+u.vout)).sort((a,b)=>b.satoshis-a.satoshis);
    const out=[]; let sum=0;
    for(const u of utxos){ out.push({ sourceTransaction:await srcTx(u.txid), sourceOutputIndex:u.vout, op:u.txid+'_'+u.vout }); sum+=u.satoshis; if(sum>=need) break; }
    if(sum<need) throw Object.assign(new Error(`The wallet has ${sum} sat in coins of ≥ 1000 sat; this needs about ${need}`),{ code:'LOW_FUNDS' });
    return out;
  }
  async function licSubmit(label, tx, funding){
    const sdk=bc().util.sdk;
    const r=await ovl('/submit',{ beef:sdk.Utils.toHex(tx.toBEEF()) });
    if(r.status!=='admitted' && r.status!=='duplicate') throw new Error(r.reason||r.status||'the overlay refused it');
    const txid=tx.id('hex');
    _srcMemo.set(txid, Promise.resolve(tx));
    S.licSpent=[...(S.licSpent||[]), ...(funding||[]).map(f=>f.op)].slice(-300); save(LS.licSpent,S.licSpent);
    log(`${label}: ${txid.slice(0,16)}… ${(r.effects||[]).map(e=>e.type+(e.kind?':'+e.kind:'')).join(', ')}`);
    return { txid, r };
  }
  const edOf=(l)=>({ authorAddr:l.author?.addr, royaltyBps:l.author?.royaltyBps||0, actFee:l.author?.actFee||0, platformAddr:l.author?.platformAddr||'', platformBps:l.author?.platformBps||0 });
  async function licInput(l){ const { txid, vout }=D().splitOutpoint(l.current); return { sourceTransaction:await srcTx(txid), sourceOutputIndex:vout }; }
  const licTitle=(l)=>`${S.products[l.productId]?.title||l.productId} · ${l.serial}/${l.of}`;
  async function licRun(label, fn){
    if(S.busy) return;
    S.busy='lic'; render();
    try{ await ensureBT(); await fn(); await loadLicenses(true); }
    catch(e){ toast((e?.code==='LOW_FUNDS'?'':label+' failed: ')+(e?.message||e)); log(label+' failed: '+(e?.message||e)); }
    finally{ S.busy=''; render(); }
  }

  async function loadLicenses(quiet){
    try{
      const me=myAddr();
      const [mine, market]=await Promise.all([ me?licQ({ kind:'byOwner', address:me }):{ licenses:[] }, licQ({ kind:'listed' }) ]);
      S.lic={ mine:mine.licenses||[], market:market.listings||[], at:Date.now(), err:'' };
    }catch(e){ S.lic={ ...(S.lic||{ mine:[], market:[] }), err:'Overlay unavailable: '+(e?.message||e) }; }
    if(!quiet) render();
  }
  async function loadWork(productId){
    try{ const [w, m]=await Promise.all([licQ({ kind:'byWork', productId }), licQ({ kind:'listed', productId })]); (S.licWork||(S.licWork={}))[productId]={ editions:w.editions||[], market:m.listings||[] }; }
    catch(_){ (S.licWork||(S.licWork={}))[productId]={ editions:[], market:[], err:true }; }
    render();
  }

  // Seller: N licenses in one transaction (+ DM_EDITION), then optionally put them all up for sale.
  function issueEdition(p){
    return licRun('Edition', async()=>{
      const T=BT(); if(!T) throw new Error('bclic-tx.js is not loaded — reload the page');
      const key=licKey(), me=myAddr();
      if(p.sellerAddr!==me) throw new Error('only the seller of this product can issue its licenses');
      const supply=Number(await promptAsk('How many licenses in this edition? (1–1000; each one is a 1Sat ordinal that can be resold)','10'));
      if(!(supply>=1 && supply<=1000)) return;
      const price=Number(await promptAsk('Price of one license, in sat (≥ 1000)','1000'));
      if(!(price>=1000)) return toast('A license costs at least 1000 sat.');
      const pct=Number(await promptAsk('Your royalty on every resale, % (0–30)','10'));
      if(!(pct>=0 && pct<=30)) return;
      const actFee=D().defaultActFee(price);
      if(!await confirmAsk(`Issue ${supply} licenses of "${p.title}" at ${price} sat?\n\nOn resale you get max(${pct}% of the price, ${actFee} sat) in the same transaction on this market. A license sold elsewhere without paying you stays inactive (no new versions) until someone pays ${actFee} sat or your share.\n\nBy issuing you agree that holders may resell their licenses.`)) return;
      const edition={ productId:p.productId, sellerAddr:me, supply, royaltyBps:Math.round(pct*100), actFee, termsSha256:p.termsSha256||'' };
      const funding=await fundingInputs(2000+supply*300); // the edition + one listing per license, chained through change
      const etx=await T.buildEdition({ key, funding, edition, title:p.title, anchorAddrs:[anchor('#DM_EDITIONS'), anchor(D().anchors.product(p.productId))].filter(Boolean) });
      const { txid }=await licSubmit('Edition', etx, funding);
      toast(`Edition of ${supply} issued.`);
      if(!await confirmAsk(`Put all ${supply} licenses up for sale at ${price} sat now? (${supply} small transactions through OrdLock — the standard 1Sat listing)`)) return;
      // chain the listings through each one's change: no waiting for blocks
      let prev=etx, changeIdx=etx.outputs.findIndex(o=>o.change);
      for(let i=0;i<supply;i++){
        const ltx=await T.buildListing({ key, license:{ sourceTransaction:etx, sourceOutputIndex:i }, priceSats:price,
          funding:[{ sourceTransaction:prev, sourceOutputIndex:changeIdx }], changeAddress:me });
        await licSubmit(`List ${i+1}/${supply}`, ltx, i===0?[{ op:txid+'_'+changeIdx }]:[]);
        prev=ltx; changeIdx=ltx.outputs.findIndex(o=>o.change);
      }
      toast(`${supply} licenses listed at ${price} sat.`);
    });
  }
  const licBuy=(l)=>licRun('Purchase', async()=>{
    const T=BT(), key=licKey();
    const due=l.royaltySats||0;
    if(!await confirmAsk(`Buy license ${licTitle(l)} for ${l.priceSats} sat${due?` + ${due} sat royalty to the author`:''}?\n\nIt arrives as a 1Sat ordinal at your address; your wallet and 1Sat markets show it too.`)) return;
    const funding=await fundingInputs(l.priceSats+due+(l.platformSats||0)+2000);
    const { tx }=await T.buildPurchase({ listing:await licInput(l), buyerAddr:myAddr(), edition:edOf(l), funding, key });
    await licSubmit('Purchase', tx, funding);
    toast('License bought — Open gets you the latest version.');
  });
  const licList=(l)=>licRun('Listing', async()=>{
    const price=Number(await promptAsk(`Sell ${licTitle(l)} for how many sat? The author gets max(${(l.author.royaltyBps/100)}%, ${l.author.actFee} sat) from the buyer on top.`,'2000'));
    if(!(price>=1)) return;
    const funding=await fundingInputs(1200);
    const tx=await BT().buildListing({ key:licKey(), license:await licInput(l), priceSats:price, funding, changeAddress:myAddr() });
    await licSubmit('Listing', tx, funding);
    toast('Listed — visible here and on 1Sat markets.');
  });
  const licCancel=(l)=>licRun('Cancel', async()=>{
    const funding=await fundingInputs(1200);
    const tx=await BT().buildCancel({ key:licKey(), listing:await licInput(l), funding, changeAddress:myAddr() });
    await licSubmit('Cancel', tx, funding);
  });
  const licSend=(l)=>licRun('Transfer', async()=>{
    const to=String(await promptAsk(`Send ${licTitle(l)} to which address?`,'')||'').trim();
    if(!D().isAddr(to)) return;
    const pay=await confirmAsk(`Pay the author's ${l.author.actFee} sat now so the license stays active for the recipient?\n\nOK — pay now. Cancel — send without paying (the recipient will have to activate it before getting new versions).`);
    const funding=await fundingInputs(1200+(pay?l.author.actFee:0));
    const { tx }=await BT().buildTransfer({ key:licKey(), license:await licInput(l), toAddr:to, edition:edOf(l), payAuthor:pay, funding, changeAddress:myAddr() });
    await licSubmit('Transfer', tx, funding);
  });
  const licActivate=(l)=>licRun('Activation', async()=>{
    if(!(l.debt>0)) return;
    if(!await confirmAsk(`Pay the author ${l.debt} sat to activate ${licTitle(l)}?`)) return;
    const funding=await fundingInputs(l.debt+1200);
    const tx=await BT().buildActivation({ key:licKey(), funding, editionTxid:l.editionTxid, serial:l.serial, outpoint:l.current, authorAddr:l.author.addr, amount:l.debt, anchorAddrs:[anchor('#DM_EDITIONS')].filter(Boolean), changeAddress:myAddr() });
    await licSubmit('Activation', tx, funding);
    toast('Activated.');
  });
  // the latest version's key from the shop's worker, as a Library item (opened by the same viewer as a purchase)
  const licOpen=(l)=>licRun('Open', async()=>{
    const p=S.products[l.productId] || await resolveLive(l.productId).catch(()=>null) || {};
    const wurl=workerOf(p) || DEFAULT_WORKER;
    const body=JSON.stringify({ productId:l.productId, origin:l.origin, eciesPub:await eciesPub(myWif()) });
    const res=await bc().pay.signedFetch(wurl+'/dm/license-grant',{ method:'POST', body });
    const j=await res.json().catch(()=>({}));
    if(res.status===402){ toast(`Inactive: the author is owed ${j.debt} sat — use Activate.`); return; }
    if(!res.ok || !j.wrappedKey) throw new Error(j.reason||('worker HTTP '+res.status));
    const item={ orderId:'lic_'+l.origin, productId:l.productId, title:(p.title||l.productId)+` (license ${l.serial}/${l.of})`, kind:p.kind||'file', version:j.version,
      contentSha256:j.contentSha256, merkleRoot:j.merkleRoot, contentRef:j.contentRef, shopId:p.shopId, sellerAddr:p.sellerAddr, workerUrl:wurl,
      wrappedKey:j.wrappedKey, license:l.origin, ts:Date.now(), paid:'license' };
    upsertLibrary(item);
    S.busy=''; await openItem(item);
  });

  function viewLicenses(){
    const L=S.lic; const me=myAddr();
    if(!L){ loadLicenses(); return '<div class="dm-meta">Loading licenses…</div>'; }
    const st=(l)=>l.status==='active'?'<span class="dm-badge dm-b-ok">active</span>':`<span class="dm-badge dm-b-warn">inactive · author owed ${esc(l.debt)} sat</span>`;
    const dis=S.busy||!myWif()?'disabled':'';
    const mine=(L.mine||[]).map(l=>`<div class="dm-listrow"><div style="flex:1"><div>🎫 ${esc(licTitle(l))}</div>
        <div class="dm-meta">${st(l)} ${l.lock.kind==='ordlock'?`· listed at ${esc(l.lock.priceSats)} sat`:''}${l.lease?` · leased until block ${esc(l.lease.untilHeight)}`:''} · <span class="dm-mono">${esc(l.origin.slice(0,10))}…</span></div></div>
        <div class="dm-row">${l.status==='active'?`<button class="dm-btn dm-btn-pri dm-btn-sm" data-lic="open|${esc(l.origin)}" ${dis}>Open</button>`:`<button class="dm-btn dm-btn-pri dm-btn-sm" data-lic="activate|${esc(l.origin)}" ${dis}>Activate · ${esc(l.debt)} sat</button>`}
        ${l.lock.kind==='ordlock'?`<button class="dm-btn dm-btn-sec dm-btn-sm" data-lic="cancel|${esc(l.origin)}" ${dis}>Unlist</button>`:`<button class="dm-btn dm-btn-sec dm-btn-sm" data-lic="list|${esc(l.origin)}" ${dis}>Sell</button><button class="dm-btn dm-btn-sec dm-btn-sm" data-lic="send|${esc(l.origin)}" ${dis}>Send</button>`}</div></div>`).join('');
    const market=(L.market||[]).filter(l=>!S.licFilter||l.productId===S.licFilter).map(l=>`<div class="dm-listrow"><div style="flex:1"><div>${esc(licTitle(l))}</div>
        <div class="dm-meta">${esc(l.priceSats)} sat${l.royaltySats?` + ${esc(l.royaltySats)} sat to the author`:' · from the author'}${l.status!=='active'?' · ⚠ inactive (the buyer inherits nothing owed: a sale here pays the author)':''}</div></div>
        <button class="dm-btn dm-btn-pri dm-btn-sm" data-lic="buy|${esc(l.origin)}" ${dis}>${S.busy==='lic'?'…':'Buy'}</button></div>`).join('');
    return `<div class="dm-row" style="justify-content:space-between"><div class="dm-h1">🎫 Licenses</div><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="lic-reload">↻</button></div>
      <div class="dm-meta">A license is a numbered copy from the author's edition: whoever holds it gets every new version. It is a 1Sat ordinal — Yours and 1Sat markets show it; resales here pay the author in the same transaction.${myWif()?'':' <b>Connect the WIF wallet to buy or sell.</b>'}</div>
      ${L.err?`<div class="dm-meta" style="color:#f85149">${esc(L.err)}</div>`:''}
      <div class="dm-h1" style="margin-top:12px">Mine</div>${mine||'<div class="dm-meta">No licenses at this address.</div>'}
      <div class="dm-row" style="justify-content:space-between;margin-top:14px"><div class="dm-h1">For sale</div>${S.licFilter?`<button class="dm-btn dm-btn-sec dm-btn-sm" data-act="lic-all">✕ ${esc(S.products[S.licFilter]?.title||S.licFilter)}</button>`:''}</div>${market||'<div class="dm-meta">Nothing listed right now.</div>'}`;
  }
  function licDetailBox(p){
    const w=S.licWork?.[p.productId];
    if(!w){ if(!S._licAsked?.[p.productId]){ (S._licAsked=S._licAsked||{})[p.productId]=1; loadWork(p.productId); } return ''; }
    const mineToIssue=p.sellerAddr===myAddr() && myWif();
    if(!w.editions.length && !mineToIssue) return '';
    const withAuthor=w.editions.reduce((s,e)=>s+(e.withAuthor||0),0), total=w.editions.reduce((s,e)=>s+e.supply,0);
    const authorAsk=w.market.filter(l=>l.primary), resale=w.market.filter(l=>!l.primary);
    return `<div class="dm-card2"><b>🎫 Licenses</b>
      <div class="dm-meta">${w.editions.length?`${total} issued · from the author ${authorAsk.length?`${esc(authorAsk[0].priceSats)} sat (${authorAsk.length} left)`:'— sold out'} · resale ${resale.length?`from ${esc(resale[0].priceSats)} sat`:'— none listed'}`:'No edition yet.'} A license brings every future version; it can be resold.</div>
      <div class="dm-row" style="margin-top:6px">${w.market.length?`<button class="dm-btn dm-btn-pri dm-btn-sm" data-act="lic-of">See licenses</button>`:''}${mineToIssue?`<button class="dm-btn dm-btn-sec dm-btn-sm" data-act="lic-issue" ${S.busy?'disabled':''}>Issue licenses</button>`:''}</div></div>`;
  }

  /* ── reading what was bought ───────────────────────────────────── */
  async function fetchCiphertext(item){
    const dm=D();
    if(String(item.contentRef||'').startsWith('url:')){
      const r=await fetch(item.contentRef.slice(4),{ cache:'no-store' });
      if(!r.ok) throw new Error('content host answered '+r.status);
      return (await r.text()).trim();
    }
    // zero-conf for the same reason as resolveLive: a product bought minutes after it was published has its content chunks in the mempool
    const recs=await scanRecords(anchor(dm.anchors.product(item.productId)),'DM_CHUNK',400,ZERO_CONF);
    const a=dm.assembleChunks(recs.map(r=>dm.parseChunk(r.record)).filter(Boolean),{ productId:item.productId, version:item.version });
    if(!a.ok) throw new Error(`content incomplete — missing chunk(s) ${a.missing.slice(0,5).join(', ')}`);
    return a.encB64;
  }
  async function openItem(item){
    if(!item.wrappedKey){ toast('No key yet — the payment is still being confirmed.'); return; }
    S.busy='open:'+item.orderId; render();
    try{
      const enc=await fetchCiphertext(item);
      const sha=await sha256Hex(enc);
      if(item.contentSha256 && sha!==item.contentSha256) throw new Error('content does not match the hash the seller committed to — refusing to open');
      const key=await eciesUnwrap(item.wrappedKey, myWif());
      const plain=await aesDecrypt(enc, key);
      const env=JSON.parse(new TextDecoder().decode(plain));
      if(item.kind==='dataset'){
        const rows=env.rows||[];
        const leaves=await Promise.all(rows.map(r=>sha256Hex(D().canonicalJSON(r))));
        const root=leaves.length?await PC().merkleRoot(leaves):'';
        S.viewer={ item, kind:'dataset', columns:env.columns||[], rows, verified: !!item.merkleRoot && root===item.merkleRoot, contentOk:true };
      } else {
        S.viewer={ item, kind:'file', name:env.name||item.title, mime:env.mime||'application/octet-stream', data:env.data||'', contentOk:true };
      }
    }catch(e){ toast('Could not open: '+(e?.message||e)); }
    S.busy=''; render();
  }
  function downloadBlob(name, mime, bytes){
    const url=URL.createObjectURL(new Blob([bytes],{ type:mime }));
    const a=document.createElement('a'); a.href=url; a.download=name; a.click();
    setTimeout(()=>URL.revokeObjectURL(url), 2000);
  }
  function exportDataset(fmt){
    const v=S.viewer; if(!v) return;
    if(fmt==='json') return downloadBlob((v.item.title||'dataset')+'.json','application/json',new TextEncoder().encode(JSON.stringify(v.rows,null,2)));
    const q=(x)=>{ const s=String(x??''); return /[",\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s; };
    const csv=[v.columns.map(q).join(','), ...v.rows.map(r=>v.columns.map(c=>q(r[c])).join(','))].join('\n');
    downloadBlob((v.item.title||'dataset')+'.csv','text/csv',new TextEncoder().encode(csv));
  }
  async function verifyReceipt(item){
    const SDK=bc()?.util?.sdk, P=PC();
    if(!item.receipt||!item.receiptSig||!SDK) return null;
    try{
      const { message }=P.buildReceipt(item.receipt);
      return SDK.ECDSA.verify(new SDK.BigNumber(SDK.Hash.sha256(message,'utf8')), SDK.Signature.fromDER(item.receiptSig,'hex'), SDK.PublicKey.fromString(item.workerPub));
    }catch(_){ return false; }
  }

  /* ── seller: shop, worker, products ────────────────────────────── */
  async function deriveAddr(scope){ const k=await bc()?.v2keys?.deriveChildKey?.(myWif(), scope); return k?.address||''; }
  function draft(d){ return bc().outbox.addDraft({ sats:0, type:'tx', source:'datamarket', ...d }); }

  // The assistant's write path (mcpBuildDraft, bottom of the file) runs the SAME functions a click runs: it hands
  // the values in as `inp` instead of the form, and a refusal throws instead of toasting. Nothing else differs —
  // the records, anchors and state-coins are built here either way, never re-composed for the assistant.
  const hydrate=()=>{ if(!S.myShop) S.myShop=load(LS.shop,null); if(!Object.keys(S.catalog).length) S.catalog=load(LS.catalog,{}); };
  const failer=(inp)=>(m)=>{ if(inp) throw new Error(m); toast(m); };
  // price as typed (a number and a unit: ¢ / m¢ / $ / sat) → what the listing stores
  function parsePrice(raw, unit){
    const u=unit||'c';
    return { ccy: u==='sat'?'SAT':u==='mc'?'USDm':'USD', priceMinor: u==='usd'?Math.round(parseFloat(raw||'0')*100):parseInt(raw||'0',10) };
  }

  async function saveShop(inp){
    const bail=failer(inp);
    const me=myAddr(); if(!me||!myWif()) return bail('Opening a shop needs the WIF wallet.');
    const from=inp?{ 'dm-sh-name':inp.name, 'dm-sh-desc':inp.desc, 'dm-sh-dns':inp.dnsName, 'dm-sh-pay':inp.payAddr, 'dm-sh-worker':inp.workerUrl}:null;
    const g=from?(id)=>String(from[id]==null?'':from[id]).trim():(id)=>(_container.querySelector('#'+id)?.value||'').trim();
    // a copy: a refused form must not leave half its values in the shop kept in memory
    const ms={ ...(S.myShop || { shopId:D().newShopId() }), name:g('dm-sh-name'), desc:g('dm-sh-desc'), dnsName:g('dm-sh-dns').toLowerCase().replace(/\.bit$/,''), payAddr:g('dm-sh-pay')||me, workerUrl:g('dm-sh-worker').replace(/\/+$/,''), sellerAddr:me };
    if(!ms.name) return bail('Give the shop a name.');
    if(ms.workerUrl && !/^https:\/\//.test(ms.workerUrl)) return bail('The worker URL must be https.');
    if(!D().isAddr(ms.payAddr)) return bail('Payout address is not a valid address.');
    const dm=D();
    const record=dm.buildShop({ shopId:ms.shopId, sellerAddr:me, pfId:bc()?.settings?.getActivePfId?.()||'', name:ms.name, desc:ms.desc, dnsName:ms.dnsName, workerId:S.worker?.runnerId||'', workerUrl:ms.workerUrl });
    const label=`Data Market shop "${ms.name}"`;
    draft({ label, record, anchors:[dm.anchors.shops, dm.anchors.shop(ms.shopId), me], step:'datamarket:shop' });
    S.myShop=ms; save(LS.shop, ms);
    toast('Shop record queued in the Outbox.'); log('Shop saved: '+ms.name);
    render();
    return { shopId:ms.shopId, name:ms.name, label, payAddr:ms.payAddr, workerUrl:ms.workerUrl||null };
  }

  async function fetchWorker(){
    const url=(_container.querySelector('#dm-sh-worker')?.value||S.myShop?.workerUrl||'').trim().replace(/\/+$/,'');
    if(!/^https:\/\//.test(url)){ toast('Enter the worker\'s https URL.'); return; }
    try{
      const h=await (await fetch(url+'/health',{ cache:'no-store' })).json();
      if(!h.workerAddr||!h.workerEciesPub) throw new Error('no worker identity in /health');
      S.worker={ ...h, url }; render();
      toast(`Worker ${h.runnerId||''}: ${h.micropay?'direct payments on':'payments off'}`);
    }catch(e){ toast('Could not read the worker: '+(e?.message||e)); }
  }

  // DM_WORKER (+ its state-coin) and a DM_KEYWRAP for every product version whose key this device holds.
  async function delegateToWorker(){
    const ms=S.myShop, w=S.worker, me=myAddr(), dm=D();
    if(!ms||!w){ toast('Save the shop and fetch the worker first.'); return; }
    const stateAddr=await deriveAddr(dm.workerStateScope(ms.shopId, w.workerAddr));
    draft({ label:`Authorize worker ${w.runnerId||trim(w.workerAddr)} for "${ms.name}"`,
      record:dm.buildWorker({ shopId:ms.shopId, sellerAddr:me, workerId:w.runnerId||'', workerAddr:w.workerAddr, workerEciesPub:w.workerEciesPub, scope:'grant', feeBps:0, stateAddr }),
      anchors:[dm.anchors.workers, me, w.workerAddr, stateAddr], step:'datamarket:worker' });
    let n=0;
    for(const p of Object.values(S.catalog)){
      const key=await getProductKey(p.productId, p.version); if(!key) continue;
      draft({ label:`Key for "${p.title}" v${p.version} → worker`, record:dm.buildKeywrap({ productId:p.productId, version:p.version, workerEciesPub:w.workerEciesPub, wrappedKey:await eciesWrap(key, w.workerEciesPub) }),
        anchors:[w.workerAddr, dm.anchors.product(p.productId)], step:'datamarket:keywrap' });
      n++;
    }
    ms.workerAddr=w.workerAddr; ms.workerEciesPub=w.workerEciesPub; ms.workerUrl=ms.workerUrl||w.url; save(LS.shop, ms);
    toast(`Worker authorization + ${n} key(s) queued in the Outbox.`); render();
  }
  async function revokeWorker(){
    const ms=S.myShop, dm=D(), me=myAddr();
    if(!ms?.workerAddr) return;
    if(!await confirmAsk('Revoke the worker? It stops selling for this shop once the transaction confirms.')) return;
    const scope=dm.workerStateScope(ms.shopId, ms.workerAddr);
    const stateAddr=await deriveAddr(scope);
    draft({ label:`Revoke worker ${trim(ms.workerAddr)}`, plannedActionKind:'datamarket_state_action',
      record:dm.buildWorker({ shopId:ms.shopId, sellerAddr:me, workerAddr:ms.workerAddr, workerEciesPub:ms.workerEciesPub||'', scope:'revoke', stateAddr, expiresAt:Date.now() }),
      anchors:[dm.anchors.workers, me], meta:{ kind:'revoke_worker', spendCoins:[{ address:stateAddr, scope }] }, step:'datamarket:worker_revoke' });
    delete ms.workerAddr; save(LS.shop, ms); toast('Revocation queued in the Outbox.'); render();
  }

  // New product: read → envelope → encrypt → commit (sha256 / Merkle root) → chunks (or external) → terms → listing → key to worker.
  // `inp` (assistant path only): { kind, unit, price, title, desc, category, schema, terms, listed, protocols[], rows,
  // content, fileName, upstream, method } — read instead of the form. The form's file picker, the API auth header and the
  // host-it-yourself prompt have no assistant equivalent on purpose: a secret or a binary never goes through the chat.
  async function publishProduct(inp){
    const ms=S.myShop, me=myAddr(), dm=D(), P=PC();
    const bail=failer(inp);
    if(!ms) return bail('Open your shop first (Shop → Identity).');
    const q=(id)=>_container?.querySelector('#'+id);
    const from=inp?{ 'dm-np-kind':inp.kind, 'dm-np-ccy':inp.unit, 'dm-np-price':inp.price, 'dm-np-text':inp.rows, 'dm-np-terms':inp.terms, 'dm-np-title':inp.title, 'dm-np-desc':inp.desc,
      'dm-np-cat':inp.category, 'dm-np-schema':inp.schema, 'dm-np-upstream':inp.upstream, 'dm-np-method':inp.method }:null;
    const g=from?(id)=>String(from[id]==null?'':from[id]).trim():(id)=>(q(id)?.value||'').trim();
    const protos=inp?(inp.protocols||['x402']):null;
    const checked=inp?(id)=>id==='dm-np-listed'?inp.listed!==false:id.startsWith('dm-np-proto-')?protos.includes(id.slice('dm-np-proto-'.length)):false:(id)=>!!q(id)?.checked;
    const kind=g('dm-np-kind')||'file';
    const rawPrice=g('dm-np-price');
    const { ccy, priceMinor }=parsePrice(rawPrice, g('dm-np-ccy'));
    // a File-shaped value is all the file branch reads (name, type, arrayBuffer); the text an assistant hands over stands in for one
    const file=inp ? (inp.content!=null?{ name:String(inp.fileName||'note.txt'), type:'text/plain', text:async()=>String(inp.content), arrayBuffer:async()=>new TextEncoder().encode(String(inp.content)).buffer }:null) : (q('dm-np-file')?.files?.[0]||null);
    const text=g('dm-np-text');
    const external=checked('dm-np-external');
    const termsText=g('dm-np-terms'); // read every field before render() rebuilds the form
    const protocols=['native',...['x402','brc121','brc105'].filter(x=>checked('dm-np-proto-'+x))].join(',');
    const listing={ productId:dm.newProductId(), shopId:ms.shopId, sellerAddr:me, kind, ccy, priceMinor, title:g('dm-np-title'), desc:g('dm-np-desc'),
      category:g('dm-np-cat'), listed:checked('dm-np-listed'), payAddr:ms.payAddr||me, protocols, upgradePolicy:'free', version:1 };
    // the busy state belongs to the form; an assistant draft still re-renders a mounted module so the new product shows up
    const busy=(on)=>{ if(!inp) S.busy=on?'publish':''; render(); };
    if(kind==='feed'){ // nothing to encrypt or upload: the worker keeps the posts, subscribers pay per day
      listing.schema=g('dm-np-schema')||'Posts from the seller, sold per day';
      busy(true);
      try{ return await publishApi(listing, null, g, inp); }catch(e){ if(inp) throw e; toast('Publishing failed: '+(e?.message||e)); }
      finally{ busy(false); }
      return;
    }
    // envelope
    let env, schema='';
    const apiCfg = kind==='api' ? { upstream:g('dm-np-upstream'), methods:[g('dm-np-method')||'GET'], headers: g('dm-np-hname') ? { [g('dm-np-hname')]: g('dm-np-hvalue') } : {}, chargeOn:'success' } : null;
    if(kind==='api'){
      if(!/^https:\/\//.test(apiCfg.upstream)) return bail('The API base URL must be https.');
      listing.schema=g('dm-np-schema')||`${apiCfg.methods[0]} ${new URL(apiCfg.upstream).host}/…`;
    } else if(kind==='dataset'){
      let parsed;
      const src = file ? await file.text() : text;
      if(!src) return bail('Choose a CSV / JSON file or paste rows.');
      if(/^\s*[\[{]/.test(src)){ const j=JSON.parse(src); const rows=Array.isArray(j)?j:(j.rows||[]); parsed={ columns:[...new Set(rows.flatMap(r=>Object.keys(r)))], rows }; }
      else parsed=dm.parseCsv(src);
      if(!parsed.rows.length) return bail('No rows found.');
      env={ columns:parsed.columns, rows:parsed.rows };
      schema=dm.schemaOf(parsed.columns)+` · ${parsed.rows.length} rows`;
      const leaves=await Promise.all(parsed.rows.map(r=>sha256Hex(dm.canonicalJSON(r))));
      listing.merkleRoot=await P.merkleRoot(leaves);
    } else {
      if(!file) return bail(inp?'A file product needs `content` (the text to sell). A binary file has to be picked in the module itself (Shop → New product).':'Choose a file.');
      env={ name:file.name, mime:file.type||'application/octet-stream', data:b64(new Uint8Array(await file.arrayBuffer())) };
    }
    if(kind!=='api') listing.schema=g('dm-np-schema')||schema;
    busy(true);
    if(kind==='api'){
      try{ return await publishApi(listing, apiCfg, g, inp); }catch(e){ if(inp) throw e; toast('Publishing failed: '+(e?.message||e)); }
      finally{ busy(false); }
      return;
    }
    try{
      const { keyB64, enc }=await aesEncrypt(new TextEncoder().encode(JSON.stringify(env)));
      listing.contentSha256=await sha256Hex(enc);
      const big = enc.length > dm.LIMITS.onChainBytes;
      if(big || external){
        if(inp) return bail('This content is over '+(dm.LIMITS.onChainBytes/1048576)+' MB and has to be hosted by the seller — publish it from the module (Shop → New product).');
        const url=await promptAsk(`The encrypted file (${(enc.length/1048576).toFixed(1)} MB) will download now. Host it anywhere (https) and paste its URL — the chain keeps only its sha256.`, 'https://');
        downloadBlob(listing.productId+'.enc','text/plain',new TextEncoder().encode(enc));
        if(!url || !/^https:\/\//.test(url)){ toast('Publishing cancelled: an https URL is needed for external content.'); return; }
        listing.contentRef='url:'+url.trim();
      }
      if(termsText) listing.termsSha256=await sha256Hex(termsText);
      const errs=dm.validateListing(listing);
      if(errs.length) return bail('Fix: '+errs.join('; '));
      const scope=dm.productStateScope(ms.shopId, listing.productId);
      listing.stateAddr=await deriveAddr(scope);
      const chunks = listing.contentRef ? [] : dm.buildChunks({ productId:listing.productId, version:1, encB64:enc, sha256:listing.contentSha256 });
      const bundleId='bnd_'+uid(); let prevId=null, step=0;
      const seqTotal=chunks.length + (termsText?1:0) + 1;
      const seq=(d)=>{ const r=draft({ ...d, bundleId, seqId:bundleId, seqStep:++step, seqTotal, seqPrevId:prevId, status:prevId?'blocked':'needs_approval' }); prevId=r?.id||prevId; };
      chunks.forEach((rec,i)=>seq({ label:`"${listing.title}" content ${i+1}/${chunks.length}`, record:rec, anchors:[dm.anchors.product(listing.productId)], step:'datamarket:chunk' }));
      if(termsText) seq({ label:`"${listing.title}" terms`, record:dm.buildTerms(listing.productId, termsText).record(listing.termsSha256), anchors:[dm.anchors.product(listing.productId)], step:'datamarket:terms' });
      const anchors=[dm.anchors.product(listing.productId), dm.anchors.shop(ms.shopId), me, listing.stateAddr];
      if(listing.listed){ anchors.unshift(dm.anchors.listed); anchors.push(dm.anchors.market); if(listing.category) anchors.push(dm.anchors.category(listing.category)); }
      seq({ label:`Publish "${listing.title}" (${P.formatPrice(priceMinor, ccy)})`, record:dm.buildListing(listing), anchors, step:'datamarket:list', meta:{ kind:'publish', productId:listing.productId, stateAddr:listing.stateAddr } });
      if(ms.workerAddr && ms.workerEciesPub){
        draft({ label:`Key for "${listing.title}" → worker`, record:dm.buildKeywrap({ productId:listing.productId, version:1, workerEciesPub:ms.workerEciesPub, wrappedKey:await eciesWrap(keyB64, ms.workerEciesPub) }),
          anchors:[ms.workerAddr, dm.anchors.product(listing.productId)], step:'datamarket:keywrap' });
      }
      await setProductKey(listing.productId, 1, keyB64);
      S.catalog[listing.productId]={ ...listing, scope, inStock:true, listTxid:'' };
      save(LS.catalog, S.catalog);
      toast(`"${listing.title}": ${seqTotal} transaction(s) queued in the Outbox.`);
      log(`Published ${listing.title} (${chunks.length} chunk(s))`);
      S.shopTab='products';
      return { productId:listing.productId, kind, title:listing.title, price:P.formatPrice(priceMinor, ccy), transactions:seqTotal, chunks:chunks.length,
        listed:listing.listed, protocols:listing.protocols, keyForWorker:!!(ms.workerAddr && ms.workerEciesPub),
        label:`Publish "${listing.title}" (${P.formatPrice(priceMinor, ccy)})` };
    }catch(e){ if(inp) throw e; toast('Publishing failed: '+(e?.message||e)); }
    finally{ busy(false); }
  }

  // An API product: a listing (no content to commit to) + its upstream settings,
  // kept on this device encrypted with the WIF and handed to the worker by a
  // signed request once the listing is on chain (Products → Configure).
  async function publishApi(listing, cfg, g, inp){
    const ms=S.myShop, me=myAddr(), dm=D(), P=PC();
    const termsText=g('dm-np-terms');
    if(termsText) listing.termsSha256=await sha256Hex(termsText);
    const errs=dm.validateListing(listing);
    if(errs.length) return failer(inp)('Fix: '+errs.join('; '));
    const scope=dm.productStateScope(ms.shopId, listing.productId);
    listing.stateAddr=await deriveAddr(scope);
    const bundleId='bnd_'+uid(); let prevId=null, step=0;
    const seqTotal=(termsText?1:0)+1;
    const seq=(d)=>{ const r=draft({ ...d, bundleId, seqId:bundleId, seqStep:++step, seqTotal, seqPrevId:prevId, status:prevId?'blocked':'needs_approval' }); prevId=r?.id||prevId; };
    if(termsText) seq({ label:`"${listing.title}" terms`, record:dm.buildTerms(listing.productId, termsText).record(listing.termsSha256), anchors:[dm.anchors.product(listing.productId)], step:'datamarket:terms' });
    const anchors=[dm.anchors.product(listing.productId), dm.anchors.shop(ms.shopId), me, listing.stateAddr];
    if(listing.listed){ anchors.unshift(dm.anchors.listed); anchors.push(dm.anchors.market); if(listing.category) anchors.push(dm.anchors.category(listing.category)); }
    seq({ label:`Publish ${listing.kind==='feed'?'feed':'API'} "${listing.title}" (${P.formatPrice(listing.priceMinor, listing.ccy)} / ${listing.kind==='feed'?'day':'call'})`, record:dm.buildListing(listing), anchors, step:'datamarket:list', meta:{ kind:'publish', productId:listing.productId, stateAddr:listing.stateAddr } });
    if(cfg){
      const raw=JSON.stringify(cfg);
      let stored=raw;
      if(bc()?.crypto?.encrypt){ try{ stored='ENC1:'+await bc().crypto.encrypt(raw, myWif(), 'datamarket:apicfg:'+listing.productId); }catch(_){} }
      bc()?.store?.set?.('bc_v3_dm_apicfg_'+listing.productId, stored);
    }
    S.catalog[listing.productId]={ ...listing, scope, inStock:true, listTxid:'' };
    save(LS.catalog, S.catalog);
    const next=listing.kind==='feed'?'After it is broadcast, hand the worker the shop (Shop → Worker) and use Post on the product.':'After it is broadcast: Products → Configure on worker'+(cfg&&!Object.keys(cfg.headers||{}).length?' (and add the API\'s auth header there if it needs one).':'.');
    toast(`${listing.kind==='feed'?'Feed':'API'} "${listing.title}" queued. ${next}`);
    S.shopTab='products';
    return { productId:listing.productId, kind:listing.kind, title:listing.title, price:P.formatPrice(listing.priceMinor, listing.ccy), transactions:seqTotal, chunks:0,
      listed:listing.listed, protocols:listing.protocols, next,
      label:`Publish ${listing.kind==='feed'?'feed':'API'} "${listing.title}" (${P.formatPrice(listing.priceMinor, listing.ccy)} / ${listing.kind==='feed'?'day':'call'})` };
  }

  // Price / stock changes spend the listing's state-coin together with the new record.
  // The seller's own products are the ones in THIS device's catalog (the state-coin scope lives there), so every
  // state change below needs the product to be listed from here — said plainly when it is not.
  function mine(productId, bail){
    const p=S.catalog[productId];
    if(!p) bail(`No product ${productId} in this device's seller catalog — a listing is managed from the browser it was published in.`);
    return p;
  }
  async function changeListing(productId, change, inp){
    const bail=failer(inp);
    const p=mine(productId, inp?bail:()=>{}), dm=D(); if(!p) return;
    const live=await resolveLive(productId, S.catalog[productId]?.shopId).catch(()=>null);
    const next={ ...p, ...change, prevTxid:live?.txid||p.listTxid||'', ts:Date.now() };
    const errs=dm.validateListing(next); if(errs.length) return bail('Fix: '+errs.join('; '));
    const anchors=[dm.anchors.product(productId), dm.anchors.shop(p.shopId), myAddr()];
    if(next.listed){ anchors.unshift(dm.anchors.listed); anchors.push(dm.anchors.market); }
    const label=`"${p.title}": ${change.priceMinor!=null?'price → '+PC().formatPrice(next.priceMinor,next.ccy):next.inStock?'resume sales':'pause sales'}`;
    draft({ label,
      plannedActionKind:'datamarket_state_action', record:dm.buildListing(next), anchors,
      meta:{ kind:'state', productId, spendCoins:[{ address:p.stateAddr, scope:p.scope }], newStateAddr:p.stateAddr }, step:'datamarket:state' });
    S.catalog[productId]=next; save(LS.catalog, S.catalog); toast('Change queued in the Outbox.'); render();
    return { productId, label, price:PC().formatPrice(next.priceMinor,next.ccy), inStock:next.inStock!==false };
  }
  async function setPrice(productId){
    const p=S.catalog[productId]; if(!p) return;
    const unitName = p.ccy==='SAT'?'sats':p.ccy==='USDm'?'milli-cents (1¢ = 1000)':'cents';
    const v=parseInt(await promptAsk(`New price for "${p.title}" in ${unitName}`, String(p.priceMinor))||'',10);
    if(v>0) changeListing(productId,{ priceMinor:v });
  }
  // S12: a promo code is signed off chain by the seller and honoured by the worker (DMV1|productId|bps|maxUses|expiresAt|nonce)
  async function makePromo(productId){
    const p=S.catalog[productId]; if(!p) return;
    const pct=parseInt(await promptAsk(`Discount for "${p.title}" in percent (1–99)`,'20')||'',10);
    if(!(pct>=1 && pct<=99)) return;
    const uses=parseInt(await promptAsk('How many times can the code be used?','10')||'',10);
    if(!(uses>=1)) return;
    const days=parseInt(await promptAsk('Valid for how many days? (0 = no expiry)','30')||'',10);
    if(!(days>=0)) return;
    const nb=new Uint8Array(6); crypto.getRandomValues(nb);
    const v={ productId, discountBps:pct*100, maxUses:uses, expiresAt:days?Date.now()+days*86400000:0, nonce:'p'+Array.from(nb,x=>x.toString(16).padStart(2,'0')).join('') };
    try{
      const sg=bc().pay.signMessage(['DMV1',v.productId,v.discountBps,v.maxUses,v.expiresAt,v.nonce].join('|'));
      const code='dmv1.'+btoa(JSON.stringify({ ...v, ...sg }));
      try{ await navigator.clipboard.writeText(code); }catch(_){}
      await promptAsk(`Promo code (${pct}% off, ${uses} use(s)) — copied. Give it to your buyers:`, code);
    }catch(e){ toast('Could not sign the code: '+(e?.message||e)); }
  }
  // Feeds: the subscriber reads with a signed request; the worker signs each message.
  async function readFeed(p){
    const url=workerOf(p); if(!url) return;
    S.busy='feed'; render();
    try{
      const r=await bc().pay.signedFetch(`${url}/feed/${p.productId}`);
      const j=await r.json().catch(()=>({}));
      if(r.status===402){ toast('No active subscription — buy days first.'); return; }
      if(!r.ok){ toast('Feed: '+(j.reason||r.status)); return; }
      const lines=(j.messages||[]).slice(-30).map(m=>`${new Date(m.ts).toLocaleString()}  ${m.text}`);
      await confirmAsk(`${p.title}\n${j.subscribed?'Subscribed until '+new Date(j.activeUntil).toLocaleDateString():'Subscription ended — what you paid for is below'}\n\n${lines.join('\n\n')||'No messages yet.'}`);
    }catch(e){ toast('Feed failed: '+(e?.message||e)); }
    finally{ S.busy=''; render(); }
  }
  async function postFeed(productId){
    const p=S.catalog[productId]||S.products[productId]; if(!p) return;
    const url=workerOf(p); if(!url){ toast('This shop has no paywall worker.'); return; }
    const text=await promptAsk(`Post to "${p.title}" (subscribers only, up to 4 KB)`,'');
    if(!text || !text.trim()) return;
    try{
      const r=await bc().pay.signedFetch(`${url}/feed/${productId}`,{ method:'POST', body:JSON.stringify({ text }) });
      const j=await r.json().catch(()=>({}));
      toast(r.ok?`Posted #${j.message?.seq}`:'Not posted: '+(j.reason||r.status));
    }catch(e){ toast('Post failed: '+(e?.message||e)); }
  }
  async function delist(productId, inp){
    const p=mine(productId, inp?failer(inp):()=>{}), dm=D(); if(!p) return;
    // the dialog is the person's confirmation on a click; for the assistant it is the gateway's two-step handshake plus the Outbox card
    if(!inp && !await confirmAsk(`Take "${p.title}" off sale for good? Buyers keep what they bought.`)) return;
    const label=`Delist "${p.title}"`;
    draft({ label, plannedActionKind:'datamarket_state_action',
      record:dm.buildDelist({ productId, sellerAddr:myAddr(), reason:(inp&&inp.reason)||'delisted by seller', prevTxid:p.listTxid||'' }),
      anchors:[dm.anchors.product(productId), myAddr()], meta:{ kind:'delist', productId, spendCoins:[{ address:p.stateAddr, scope:p.scope }] }, step:'datamarket:delist' });
    S.catalog[productId]={ ...p, delisted:true }; save(LS.catalog, S.catalog); toast('Delisting queued in the Outbox.'); render();
    return { productId, label };
  }
  async function loadOrders(){
    const url=S.myShop?.workerUrl;
    if(!/^https:\/\//.test(url||'')){ S.ordersStatus='Set your worker URL in Identity.'; render(); return; }
    S.ordersStatus='Loading…'; render();
    try{
      const j=await (await bc().pay.signedFetch(url.replace(/\/+$/,'')+'/orders')).json();
      if(!j.ok) throw new Error(j.reason||'worker refused');
      S.orders=(j.list||[]).filter(o=>o.kind==='dm');
      S.ordersStatus=`${S.orders.length} order(s) · signed by worker ${trim(j.workerPub||'')}`;
    }catch(e){ S.ordersStatus='Could not load orders: '+(e?.message||e); }
    render();
  }
  async function report(p, inp){
    const dm=D();
    const code=inp?inp.reason:await promptAsk(`Report "${p.title}". Reason: ${dm.REPORT_REASONS.join(' / ')}`,'rights');
    if(!code) return;
    if(!dm.REPORT_REASONS.includes(code)) return failer(inp)('Use one of: '+dm.REPORT_REASONS.join(', '));
    const text=inp?String(inp.text||''):(await promptAsk('Details (optional, public):','')||'');
    const label=`Report "${p.title}" (${code})`;
    draft({ label, record:dm.buildReport({ productId:p.productId, reporterAddr:myAddr(), reasonCode:code, text }),
      anchors:[dm.anchors.reports, dm.anchors.product(p.productId)], step:'datamarket:report' });
    toast('Report queued in the Outbox.');
    return { productId:p.productId, label };
  }
  async function rate(item){
    const dm=D();
    const stars=parseInt(await promptAsk(`Rate "${item.title}" (1–5 stars)`,'5')||'',10);
    if(!(stars>=1&&stars<=5)) return;
    const comment=await promptAsk('A short review (optional, public, ≤280 chars):','')||'';
    if(!item.txid){ toast('This purchase has no payment txid on record.'); return; }
    // a private purchase is opened for this review only (the indexer counts reviews of real purchases)
    draft({ label:`Review "${item.title}" ${'★'.repeat(stars)}`, record:dm.buildRate({ productId:item.productId, raterAddr:myAddr(), stars, comment, buyTxid:item.txid, ...(item.buyReveal?{ buyReveal:item.buyReveal }:{}) }),
      anchors:[dm.anchors.rates, dm.anchors.product(item.productId)], step:'datamarket:rate' });
    toast('Review queued in the Outbox.');
  }
  async function replyToReview(productId, rateTxid){
    const dm=D();
    if(!S.catalog[productId] || !myWif()){ toast('Only the seller of a product can reply to its reviews.'); return; }
    const text=(await promptAsk('Your reply (public, ≤280 chars):',''))||'';
    if(!text.trim()) return;
    draft({ label:`Reply to a review of "${S.catalog[productId].title}"`, record:dm.buildRateReply({ productId, sellerAddr:myAddr(), rateTxid, text:text.trim() }),
      anchors:[dm.anchors.rates, dm.anchors.product(productId)], step:'datamarket:rate-reply' });
    toast('Reply queued in the Outbox.');
  }
  async function topUp(){
    const P=PC(), b=bc();
    const usd=parseFloat(await promptAsk('Top up the micropayment pocket by how many dollars?','1')||'');
    if(!(usd>0)) return;
    try{
      const q=await b.pay.quote();
      const sats=P.satsFor(Math.round(usd*100),'USD',q.satsPerUsd);
      await b.pay.topUpDraft(sats,{ coins:10 });
      toast(`Top-up of $${usd.toFixed(2)} queued in the Outbox.`);
      window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
    }catch(e){ toast('Top-up failed: '+(e?.message||e)); }
  }

  /* ── agent budgets (B13) ────────────────────────────────────────── */
  async function agentCreate(){
    const name=(await promptAsk('Name this agent budget (letters, digits, - _):','my-agent')||'').trim();
    if(!name) return;
    try{ await bc().pay.agentKey(name); const l=load(LS.agents,[]); if(!l.includes(name)){ l.push(name); save(LS.agents,l); } S.agentBal=null; render(); }
    catch(e){ toast(e.message); }
  }
  async function agentFund(name){
    const P=PC(), b=bc();
    const usd=parseFloat(await promptAsk(`Give agent "${name}" how many dollars?`,'1')||''); if(!(usd>0)) return;
    try{
      const a=await b.pay.agentKey(name), q=await b.pay.quote();
      const sats=P.satsFor(Math.round(usd*100),'USD',q.satsPerUsd);
      b.outbox.addDraft({ label:`🤖 Fund agent "${name}" · $${usd.toFixed(2)}`, type:'payment', record:null, anchors:[], sats, source:'datamarket', step:'datamarket:agent_fund',
        plannedActionKind:'wallet_payment', paymentOutputs:[{ toAddr:a.address, sats }], meta:{ toAddr:a.address, amountSats:sats, category:'Agent budget' } });
      toast('Funding queued in the Outbox.'); window.dispatchEvent(new CustomEvent('bc:outbox:updated'));
    }catch(e){ toast(e.message); }
  }
  async function agentExport(name){
    const a=await bc().pay.agentKey(name);
    if(!await confirmAsk(`Show the private key of agent "${name}"?\n\nWhoever has it can spend this agent's balance (and only that). Give it to your own agent process, never to a website.`)) return;
    await confirmAsk(`# agent "${name}" — paste into the agent's environment\nBC_AGENT_WIF=${a.wif}\nBC_AGENT_ADDR=${a.address}\nBITCLAW_MCP_AGENT_WIF=${a.wif}\nBITCLAW_MCP_AGENT_MAX_SATS=100000\n\nNode: import { createPaidFetch } from 'infra/sdk/paid-fetch.mjs'`);
  }
  async function agentStop(name){
    if(!await confirmAsk(`Stop agent "${name}": sweep its whole balance back to your micropayment pocket?`)) return;
    try{ const r=await bc().pay.agentSweep(name); toast(`Swept ${r.sats} sat back (tx ${r.txid.slice(0,10)}…)`); S.agentBal=null; S.pocket=null; render(); }
    catch(e){ toast(e.message); }
  }
  function viewAgents(){
    const names=load(LS.agents,[]);
    if(S.agentBal==null && names.length && myWif()){ S.agentBal={}; Promise.all(names.map(n=>bc().pay.agentBalance(n).then(b=>{ S.agentBal[n]=b; }).catch(()=>{}))).then(()=>render()); }
    const P=PC();
    return `<div class="dm-row" style="justify-content:space-between;margin-top:14px"><div class="dm-h1">🤖 Agent budgets</div><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="agent-new" ${myWif()?'':'disabled'}>New agent</button></div>
      <div class="dm-meta" style="margin-bottom:6px">Each agent gets its own key; what you fund it with is all it can ever spend. Hand the key to your agent (paid-fetch or the MCP server) — stop it any time by sweeping its balance back.</div>
      ${names.map(n=>{ const b=S.agentBal?.[n]; return `<div class="dm-listrow"><div style="flex:1;min-width:0"><div>${esc(n)}</div><div class="dm-meta">${b?esc(P.formatPrice(b.sats,'SAT'))+' · '+esc(trim(b.address)):'…'}</div></div>
        <button class="dm-btn dm-btn-sec dm-btn-sm" data-agent-fund="${esc(n)}">Fund</button><button class="dm-btn dm-btn-sec dm-btn-sm" data-agent-export="${esc(n)}">Export key</button><button class="dm-btn dm-btn-danger dm-btn-sm" data-agent-stop="${esc(n)}">Stop</button></div>`; }).join('')||'<div class="dm-meta">none</div>'}`;
  }

  /* ── prepaid credit and paid API calls (§4.6) ─────────────────────── */
  function rememberWorker(url){ const l=load(LS.creditWorkers,[]); if(!l.includes(url)){ l.push(url); save(LS.creditWorkers,l.slice(-20)); } }
  async function loadCredits(url){
    try{
      const j=await (await bc().pay.signedFetch(url+'/credits/balance')).json();
      if(j.ok){ S.credits[url]=j; rememberWorker(url); render(); }
    }catch(_){}
  }
  async function topUpCredits(url){
    const P=PC(), b=bc();
    if(!S.credits[url]) await loadCredits(url);
    const c=S.credits[url]; if(!c){ toast('Could not reach the worker.'); return; }
    const usd=parseFloat(await promptAsk(`Prepay how many dollars of calls at this worker? (minimum ${P.formatPrice(c.minTopupSats,'SAT')})`,'0.25')||'');
    if(!(usd>0)) return;
    S.busy='topup'; render();
    try{
      const q=await b.pay.quote();
      const sats=Math.max(c.minTopupSats, P.satsFor(Math.round(usd*100),'USD',q.satsPerUsd));
      const bal=await b.pay.pocketBalance().catch(()=>({ sats:0 }));
      const from = bal.sats>=sats+300 ? 'pocket' : 'main';
      if(!await confirmAsk(`Prepay ${P.formatPrice(sats,'SAT')} (~$${usd.toFixed(2)}) at ${new URL(url).host}?\nPaid from your ${from==='pocket'?'micropayment pocket':'main wallet'}. Unused credit can be withdrawn.`)) return;
      // the transaction names the account it credits: nobody relaying it can credit someone else (treasury rule)
      const built=await b.pay.buildPayment({ outputs:[{ address:c.creditsAddr, satoshis:sats }], record:P.buildTopupRecord(myAddr()), from });
      const r=await b.pay.signedFetch(url+'/credits/topup',{ method:'POST', body:JSON.stringify({ beef:built.beefHex }) });
      const j=await r.json().catch(()=>({}));
      if(r.status===200||r.status===202){ b.pay.commitPayment(built); S.pocket=null; toast(r.status===200?'Credit added.':'Paid — the credit is added when the payment confirms.'); }
      else toast('Top-up refused: '+(j.reason||r.status));
      await loadCredits(url);
    }catch(e){ toast('Top-up failed: '+(e?.message||e)); }
    finally{ S.busy=''; render(); }
  }
  async function withdrawCredits(url){
    if(!await confirmAsk('Withdraw your unused credit at '+new URL(url).host+' back to your wallet?')) return;
    try{
      const j=await (await bc().pay.signedFetch(url+'/credits/withdraw',{ method:'POST', body:'{}' })).json();
      toast(j.ok?`Withdrawn ${j.received} sat (tx ${String(j.txid).slice(0,10)}…)`:'Withdrawal refused: '+j.reason);
      await loadCredits(url);
    }catch(e){ toast('Withdrawal failed: '+(e?.message||e)); }
  }
  async function tryApiCall(p){
    const url=workerOf(p); if(!url) return;
    const path=(_container.querySelector('#dm-try-path')?.value||'').trim();
    S.busy='call'; render();
    try{
      const r=await bc().pay.signedFetch(`${url}/api/${p.productId}${path&&!path.startsWith('/')&&!path.startsWith('?')?'/':''}${path}`);
      const text=await r.text();
      let receiptOk=null, receipt=null;
      const rh=r.headers.get('x-bc-receipt');
      if(rh){ try{ const rc=JSON.parse(atob(rh)); receipt=rc.receipt; receiptOk=await verifyReceipt({ receipt:rc.receipt, receiptSig:rc.receiptSig, workerPub:rc.workerPub }); }catch(_){ receiptOk=false; } }
      S.tryCall={ status:r.status, body:text.slice(0,4000), charged:r.headers.get('x-bc-charged'), receipt, receiptOk };
      await loadCredits(url);
    }catch(e){ S.tryCall={ status:0, body:String(e?.message||e) }; }
    S.busy=''; render();
  }
  async function configureApi(productId){
    const p=S.catalog[productId], ms=S.myShop;
    if(!p||!ms?.workerUrl){ toast('Set your worker URL first (Shop → Identity).'); return; }
    const raw=await bc()?.store?.get?.('bc_v3_dm_apicfg_'+productId);
    let cfg=null;
    if(raw){ try{ cfg=JSON.parse(raw.startsWith('ENC1:')?await bc().crypto.decrypt(raw.slice(5),myWif(),'datamarket:apicfg:'+productId):raw); }catch(_){} }
    if(!cfg){ toast('No API settings saved on this device for that product.'); return; }
    try{
      const r=await bc().pay.signedFetch(ms.workerUrl.replace(/\/+$/,'')+'/seller/api-config',{ method:'POST', body:JSON.stringify({ productId, ...cfg }) });
      const j=await r.json();
      toast(j.ok?`Worker set: ${j.config.upstreamHost} (${j.config.methods.join('/')})`:'Worker refused: '+j.reason+(r.status===404?' — wait until the listing is broadcast':''));
    }catch(e){ toast('Could not reach the worker: '+(e?.message||e)); }
  }

  /* ── operator console (O1–O10) ─────────────────────────────────────
   * Shown only when this wallet is the operator a worker's /health names;
   * the worker itself refuses /admin/* requests not signed by that address. */
  const DEFAULT_WORKER='https://api.1bitclaw.com/paywall';
  async function detectOperator(){
    const me=myAddr(); if(!me||!myWif()) return;
    for(const url of [...new Set([S.myShop?.workerUrl, DEFAULT_WORKER].filter(u=>/^https:\/\//.test(u||'')))]){
      try{
        const h=await (await fetch(url.replace(/\/+$/,'')+'/health',{ cache:'no-store' })).json();
        if(h.operatorAddr && h.operatorAddr===me){ S.operator={ url:url.replace(/\/+$/,''), runnerId:h.runnerId }; render(); return; }
      }catch(_){}
    }
  }
  async function opCall(path, body){
    const url=S.operator.url+path;
    const r = body ? await bc().pay.signedFetch(url,{ method:'POST', body:JSON.stringify(body) }) : await bc().pay.signedFetch(url);
    const j=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(j.reason||('HTTP '+r.status));
    return j;
  }
  async function loadOperator(){
    S.opStatus='Loading…'; render();
    try{ S.opData=await opCall('/admin/overview'); S.opMod=await opCall('/admin/moderation').catch(()=>null); S.opStatus='Signed request accepted · '+new Date(S.opData.at).toLocaleTimeString(); }
    catch(e){ S.opStatus='Refused: '+e.message; }
    render();
  }
  async function opAction(kind, arg){
    try{
      if(kind==='unblock'){ if(!await confirmAsk('Unblock '+arg+'?')) return; await opCall('/admin/unblock',{ key:arg }); }
      if(kind==='poll') await opCall('/admin/poll',{});
      if(kind==='mod-hide'){
        const m=(S.opMod?.queue||[]).find(x=>x.productId===arg);
        const code=(await promptAsk(`Hide ${arg} from this catalog. Only after you have read the report(s). Reason (${(S.opMod?.reasons||[]).join(' / ')})`,(m?.byReason?.rights?'rights':'illegal'))||'').trim();
        if(!code) return;
        const note=await promptAsk('Note for the record (optional)','')||'';
        await opCall('/admin/moderation/hide',{ productId:arg, reasonCode:code, note });
        toast('Hidden — it leaves the catalog at the indexer\'s next round, with the reason published.');
      }
      if(kind==='mod-unhide'){ if(!await confirmAsk('Bring '+arg+' back into the catalog?')) return; await opCall('/admin/moderation/unhide',{ productId:arg }); }
      if(kind==='payout'){
        const pv=S.opData?.payouts;
        if(!pv||pv.nothing){ toast('Nothing due.'); return; }
        if(!await confirmAsk(`Pay out ${pv.count} custodial sale(s), ${pv.totalSats} sat, to ${pv.sellers?.length||0} seller(s)? Network fee ~${pv.fee} sat.`)) return;
        const r=await opCall('/admin/payouts',{ dryRun:false });
        toast('Payout broadcast: '+String(r.txid||'').slice(0,16)+'…');
      }
      await loadOperator();
    }catch(e){ toast('Failed: '+e.message); }
  }
  function viewOperator(){
    const d=S.opData, P=PC();
    const row=(o)=>`<div class="dm-listrow"><div style="flex:1;min-width:0"><div class="dm-mono">${esc(o.orderId)}</div>
      <div class="dm-meta">${esc(o.productId)} · ${esc(o.protocol)} · ${esc(o.status)}${o.reason?' — '+esc(o.reason):''} · ${P?esc(P.formatPrice(o.paidSats||0,'SAT')):''}</div></div>
      ${o.txid?`<a class="dm-meta" target="_blank" rel="noopener" href="https://whatsonchain.com/tx/${esc(o.txid)}">tx ↗</a>`:''}</div>`;
    return `<div class="dm-row" style="justify-content:space-between"><div class="dm-h1">🛰 Operator · ${esc(S.operator?.runnerId||'')}</div>
        <div class="dm-row"><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="op-load">Refresh</button><button class="dm-btn dm-btn-sec dm-btn-sm" data-op="poll">Poll chain now</button></div></div>
      <div class="dm-meta" style="margin-bottom:8px">${esc(S.opStatus)}</div>
      ${d?`<div class="dm-card2"><b>Health</b><div class="dm-meta">ARC ${esc(d.arc.state)} (${esc(d.arc.url)}) · UMS ${d.umsConnected?'connected':'down'} · limits ${esc(d.limits.unconfirmedCents)}¢ / ${esc(d.limits.degradedCents)}¢ degraded · orders ${esc(JSON.stringify(d.journal.byStatus))} · blocked ${esc(d.journal.blocked)}</div></div>
      <div class="dm-card2"><b>Payouts (custodial BRC-121 sales)</b>
        <div class="dm-meta">${d.payouts?.nothing?'Nothing due.':d.payouts?.error?esc(d.payouts.error):`${d.payouts.count} sale(s) · ${d.payouts.totalSats} sat · fee ~${d.payouts.fee} sat → ${(d.payouts.sellers||[]).map(s=>esc(trim(s.payAddr))+' '+s.net+' sat').join(', ')}`}</div>
        ${d.payouts&&!d.payouts.nothing&&!d.payouts.error?'<button class="dm-btn dm-btn-pri dm-btn-sm" data-op="payout" style="margin-top:6px">Pay out now</button>':''}</div>
      <div class="dm-card2"><b>Moderation — reports (${(S.opMod?.queue||[]).length})</b>
        <div class="dm-meta">Hide only after reading a report about rights or illegal content; the number of reports never hides anything. The chain is untouched and the reason is published.</div>
        ${(S.opMod?.queue||[]).map(m=>`<div class="dm-listrow"><div style="flex:1;min-width:0"><div class="dm-mono">${esc(m.productId)} ${esc(m.title)}</div>
          <div class="dm-meta">${m.count} report(s): ${esc(Object.entries(m.byReason).map(([k,v])=>k+' ×'+v).join(', '))}${m.hidden?' · HIDDEN':''}</div></div>
          ${m.hidden?`<button class="dm-btn dm-btn-sec dm-btn-sm" data-op="mod-unhide" data-arg="${esc(m.productId)}">Unhide</button>`:m.actionable?`<button class="dm-btn dm-btn-pri dm-btn-sm" data-op="mod-hide" data-arg="${esc(m.productId)}">Hide…</button>`:''}</div>`).join('')||'<div class="dm-meta">no reports</div>'}</div>
      <div class="dm-card2"><b>Waiting on the chain (${d.pending.length})</b>${d.pending.map(row).join('')||'<div class="dm-meta">none</div>'}</div>
      <div class="dm-card2"><b>Incidents — refused or revoked (${d.incidents.length})</b>${d.incidents.map(row).join('')||'<div class="dm-meta">none</div>'}</div>
      <div class="dm-card2"><b>Blocklist</b>${Object.entries(d.blocklist).map(([k,v])=>`<div class="dm-listrow"><div style="flex:1;min-width:0"><div class="dm-mono">${esc(k)}</div><div class="dm-meta">${esc(v.reason)}</div></div><button class="dm-btn dm-btn-sec dm-btn-sm" data-unblock="${esc(k)}">Unblock</button></div>`).join('')||'<div class="dm-meta">empty</div>'}</div>
      <div class="dm-card2"><b>Sellers</b><div class="dm-meta">Book stores: ${d.sellers.books.filter(x=>x.active).length} · Data Market shops: ${d.sellers.dataMarket.filter(x=>x.active).length}</div></div>
      <div class="dm-card2"><b>Daily roots on chain</b>${Object.entries(d.roots).sort().reverse().slice(0,7).map(([day,r])=>`<div class="dm-meta">${esc(day)} · ${esc(r.grantCount||0)} deliveries · ${r.txid&&r.txid!=='none'?`<a target="_blank" rel="noopener" href="https://whatsonchain.com/tx/${esc(r.txid)}">tx ↗</a>`:'—'}</div>`).join('')||'<div class="dm-meta">none yet</div>'}</div>`:''}`;
  }

  /* ── views ─────────────────────────────────────────────────────── */
  function filtered(){
    const f=S.filter, q=f.q.toLowerCase();
    let out=Object.values(S.products).filter(p=>p.status!=='DELISTED');
    if(q) out=out.filter(p=>(p.title+' '+p.desc+' '+p.schema+' '+(p.shopName||'')).toLowerCase().includes(q));
    if(f.shop) out=out.filter(p=>p.shopId===f.shop);
    if(f.kind) out=out.filter(p=>p.kind===f.kind);
    if(f.cat) out=out.filter(p=>p.category===f.cat);
    if(f.maxCents!==''){ const m=Number(f.maxCents); out=out.filter(p=>{ const c=centsOf(p); return c!=null && c<=m; }); }
    const cents=(p)=>centsOf(p)??Infinity;
    if(f.sort==='price') out.sort((a,b)=>cents(a)-cents(b));
    else if(f.sort==='rating') out.sort((a,b)=>(b.rating?.avg||0)-(a.rating?.avg||0));
    else out.sort((a,b)=>(b.ts||0)-(a.ts||0));
    return out;
  }
  const kindIcon = (k) => ({ file:'📄', dataset:'🧮', feed:'📡', api:'🔌' }[k]||'📦');
  function card(p){
    const verifiable=p.kind==='dataset'?!!p.merkleRoot:!!p.contentSha256;
    return `<div class="dm-card" data-open="${esc(p.productId)}">
      <div class="dm-card-top"><span class="dm-kind">${kindIcon(p.kind)} ${esc(p.kind)}</span>${p.status==='OOS'?'<span class="dm-badge dm-b-warn">paused</span>':''}</div>
      <div class="dm-card-title">${esc(p.title)}</div>
      <div class="dm-card-desc">${esc(p.desc||p.schema||'')}</div>
      <div class="dm-card-row"><span class="dm-price">${esc(priceLabel(p))}</span>${p.rating?`<span class="dm-meta">★ ${esc(p.rating.avg)} (${p.rating.count})</span>`:''}</div>
      <div class="dm-card-row dm-meta">${esc(p.shopName||trim(p.sellerAddr))}${verifiable?' · <span title="Content is committed by hash'+(p.kind==='dataset'?' and Merkle root':'')+'">✓ verifiable</span>':''}${workerOf(p)?' · ⚡ instant':''}</div>
    </div>`;
  }
  function viewBrowse(){
    const f=S.filter, dm=D();
    const list=filtered();
    return `<div class="dm-toolbar">
        <input class="dm-input" id="dm-f-q" placeholder="Search titles, columns, shops…" value="${esc(f.q)}" style="flex:2">
        <select class="dm-input" id="dm-f-kind"><option value="">All kinds</option>${dm.KINDS.map(k=>`<option value="${k}" ${f.kind===k?'selected':''}>${kindIcon(k)} ${k}</option>`).join('')}</select>
        <select class="dm-input" id="dm-f-cat"><option value="">All categories</option>${dm.CATEGORIES.map(c=>`<option value="${esc(c.slug)}" ${f.cat===c.slug?'selected':''}>${esc(c.label)}</option>`).join('')}</select>
        <input class="dm-input" id="dm-f-max" type="number" min="0" step="any" placeholder="max ¢" value="${esc(f.maxCents)}" style="width:80px">
        <select class="dm-input" id="dm-f-sort"><option value="new" ${f.sort==='new'?'selected':''}>Newest</option><option value="price" ${f.sort==='price'?'selected':''}>Cheapest</option><option value="rating" ${f.sort==='rating'?'selected':''}>Best rated</option></select>
        <button class="dm-btn dm-btn-sec" data-act="reload">↻</button>
      </div>
      ${f.shop?`<div class="dm-row" style="margin-top:6px"><span class="dm-badge dm-b-ok">shop: ${esc(S.shops[f.shop]?.name||f.shop)}</span><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="all-shops">✕ all shops</button></div>`:''}
      <div class="dm-meta" style="margin:4px 0 10px">${esc(S.status)}${S.source==='indexer'&&S.sigOk!=null?(S.sigOk?' · ✓ signature checked':' · ⚠ signature did not verify'):''}</div>
      ${S.loading?'<div class="dm-empty">Loading…</div>':list.length?`<div class="dm-grid">${list.map(card).join('')}</div>`:'<div class="dm-empty">Nothing here yet — or nothing matches the filters.</div>'}`;
  }
  function viewDetail(){
    const p=S.detail; if(!p) return '';
    const shop=S.shops[p.shopId]||{};
    const reviews=Object.values(S.ratings[p.productId]||{}).sort((a,b)=>b.ts-a.ts).slice(0,10);
    const owned=S.library.find(x=>x.productId===p.productId && x.wrappedKey);
    const canBuy=!!workerOf(p) && (p.kind==='file'||p.kind==='dataset'||p.kind==='feed') && p.status!=='OOS';
    const wurl=workerOf(p), cr=wurl?S.credits[wurl]:null;
    if(p.kind==='api' && wurl && !cr && myWif() && !S._crAsked?.[wurl]){ (S._crAsked=S._crAsked||{})[wurl]=1; loadCredits(wurl); }
    const apiBox = p.kind==='api' && wurl ? `<div class="dm-card2"><b>Use this API</b>
        <div class="dm-meta">Your credit at ${esc(new URL(wurl).host)}: ${cr?esc(PC().formatPrice(cr.available,'SAT')):'…'} · each successful call costs ${esc(priceLabel(p))}</div>
        <div class="dm-row" style="margin:6px 0"><button class="dm-btn dm-btn-sec dm-btn-sm" data-topup="${esc(wurl)}" ${S.busy?'disabled':''}>Prepay credit</button></div>
        <div class="dm-row"><input class="dm-input" id="dm-try-path" placeholder="/path?query" style="flex:1"><button class="dm-btn dm-btn-pri dm-btn-sm" data-trycall="1" ${S.busy?'disabled':''}>${S.busy==='call'?'Calling…':'Call'}</button></div>
        ${S.tryCall?`<div class="dm-meta" style="margin-top:6px">HTTP ${S.tryCall.status} · charged ${esc(S.tryCall.charged??'0')} sat${S.tryCall.receipt?` · receipt ${S.tryCall.receiptOk?'✓ signed by the worker':'✗ signature invalid'}`:''}</div><pre class="dm-pre">${esc(S.tryCall.body)}</pre>`:''}
        <div class="dm-meta">Agents: <span class="dm-mono">${esc(wurl)}/api/${esc(p.productId)}/…</span> answers 402 (x402 / BRC-121) per call, or signed calls draw on prepaid credit.</div></div>` : '';
    return `<div class="dm-modal"><div class="dm-modal-box dm-detail">
      <div class="dm-row" style="justify-content:space-between"><span class="dm-kind">${kindIcon(p.kind)} ${esc(p.kind)} · v${esc(p.version)}</span><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="close">✕</button></div>
      <h2 class="dm-h2">${esc(p.title)}</h2>
      <div class="dm-meta">by ${esc(shop.name||p.shopName||trim(p.sellerAddr))}${shop.dnsName?` · ${esc(shop.dnsName)}.bit`:''}</div>
      <p class="dm-desc">${esc(p.desc||'')}</p>
      ${p.schema?`<div class="dm-field"><b>Contents</b><div class="dm-mono">${esc(p.schema)}</div></div>`:''}
      <div class="dm-field"><b>Commitments</b><div class="dm-mono">${p.contentSha256?'sha256 '+esc(p.contentSha256):''}${p.merkleRoot?'<br>rows Merkle root '+esc(p.merkleRoot):''}${p.termsSha256?'<br>terms sha256 '+esc(p.termsSha256):''}</div>
        <div class="dm-meta">After buying, what you receive is checked against these before it opens.</div></div>
      <div class="dm-row" style="margin:12px 0;gap:10px;flex-wrap:wrap">
        <span class="dm-price dm-price-lg">${esc(priceLabel(p))}</span>
        ${owned?'<span class="dm-badge dm-b-ok">owned</span>':''}
        ${canBuy?`<button class="dm-btn dm-btn-pri" data-buy="${esc(p.productId)}" ${S.busy?'disabled':''}>${S.busy==='buy:'+p.productId?'Paying…':'Buy'}</button>`:`<span class="dm-meta">${!workerOf(p)?'Not purchasable — the shop has no paywall worker':'Paid per call — see below'}</span>`}
        ${canBuy?`<button class="dm-btn dm-btn-sec dm-btn-sm" data-act="promo-buy" ${S.busy?'disabled':''}>🏷 Promo code</button><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="gift" ${S.busy?'disabled':''}>🎁 Gift</button>`:''}
        ${p.kind==='feed'&&workerOf(p)?`<button class="dm-btn dm-btn-sec dm-btn-sm" data-act="read-feed" ${S.busy?'disabled':''}>📡 Read feed</button>`:''}
        <button class="dm-btn dm-btn-sec dm-btn-sm" data-act="copy-link">🔗 Link</button>
        <button class="dm-btn dm-btn-sec dm-btn-sm" data-report="${esc(p.productId)}">⚑ Report</button>
      </div>
      ${apiBox}
      ${licDetailBox(p)}
      ${workerOf(p)&&p.kind!=='api'?`<details class="dm-field"><summary><b>For agents</b></summary><div class="dm-meta">Native purchase: <span class="dm-mono">POST ${esc(workerOf(p))}/pay/${esc(p.productId)}</span> with <span class="dm-mono">{ order:{orderId}, beef }</span> — the BEEF must carry a <span class="dm-mono">DM_BUY</span> record. Accepted protocols: ${esc((p.protocols||['native']).join(', '))}.</div></details>`:''}
      <div class="dm-field"><b>Reviews</b>${reviews.length?reviews.map(r=>`<div class="dm-review">${'★'.repeat(r.stars)}${'☆'.repeat(5-r.stars)} <span class="dm-meta">${new Date(r.ts).toLocaleDateString()}</span><div>${esc(r.comment||'')}</div>${r.reply?`<div class="dm-reply"><span class="dm-meta">Seller replied · ${new Date(r.reply.ts).toLocaleDateString()}</span><div>${esc(r.reply.text||'')}</div></div>`:''}</div>`).join(''):'<div class="dm-meta">No verified reviews yet. Only buyers can review — each review names its payment.</div>'}</div>
    </div></div>`;
  }
  function viewLibrary(){
    return `<div class="dm-row" style="justify-content:space-between;margin-bottom:10px"><div class="dm-h1">📦 Library</div>
        <button class="dm-btn dm-btn-sec dm-btn-sm" data-act="restore" ${S.busy?'disabled':''}>${S.busy==='restore'?'Restoring…':'Restore purchases'}</button> <button class="dm-btn dm-btn-sec dm-btn-sm" data-act="redeem" ${S.busy?'disabled':''}>🎁 Redeem gift</button></div>
      ${S.library.length?S.library.map(it=>`<div class="dm-listrow">
        <div style="flex:1;min-width:0"><div class="dm-card-title">${kindIcon(it.kind)} ${esc(it.title||it.productId)}</div>
          <div class="dm-meta">${esc(it.paid||'')} · ${new Date(it.ts||0).toLocaleDateString()} · ${it.wrappedKey?'ready':'waiting for the key…'}${it.txid?` · tx ${esc(it.txid.slice(0,10))}…`:''}</div></div>
        <button class="dm-btn dm-btn-pri dm-btn-sm" data-openitem="${esc(it.orderId)}" ${!it.wrappedKey||S.busy?'disabled':''}>${S.busy==='open:'+it.orderId?'Opening…':'Open'}</button>
        <button class="dm-btn dm-btn-sec dm-btn-sm" data-receipt="${esc(it.orderId)}" ${it.receipt?'':'disabled'}>Receipt</button>
        <button class="dm-btn dm-btn-sec dm-btn-sm" data-rate="${esc(it.orderId)}" ${it.txid?'':'disabled'}>★</button>
      </div>`).join(''):'<div class="dm-empty">Nothing bought yet.</div>'}`;
  }
  function viewViewer(){
    const v=S.viewer; if(!v) return '';
    const body = v.kind==='dataset'
      ? `<div class="dm-meta" style="margin-bottom:6px">${v.rows.length} rows · ${v.verified?'✓ every row matches the Merkle root the seller committed to':'⚠ rows do NOT match the committed Merkle root'} · content sha256 ✓</div>
         <div class="dm-tablewrap"><table class="dm-table"><thead><tr>${v.columns.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead>
         <tbody>${v.rows.slice(0,200).map(r=>`<tr>${v.columns.map(c=>`<td>${esc(r[c])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
         ${v.rows.length>200?`<div class="dm-meta">showing 200 of ${v.rows.length} — export for all</div>`:''}
         <div class="dm-row" style="margin-top:8px"><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="export-csv">Export CSV</button><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="export-json">Export JSON</button></div>`
      : `<div class="dm-meta">${esc(v.name)} · ${esc(v.mime)} · ${Math.round(v.data.length*0.75/1024)} KB · content sha256 ✓</div>
         ${/^image\//.test(v.mime)?`<img src="data:${esc(v.mime)};base64,${v.data}" style="max-width:100%;margin-top:8px;border-radius:6px">`:''}
         ${/^text\/|json/.test(v.mime)?`<pre class="dm-pre">${esc(new TextDecoder().decode(unb64(v.data)).slice(0,20000))}</pre>`:''}
         <div class="dm-row" style="margin-top:8px"><button class="dm-btn dm-btn-pri dm-btn-sm" data-act="download">Download</button></div>`;
    return `<div class="dm-modal"><div class="dm-modal-box dm-detail"><div class="dm-row" style="justify-content:space-between"><b>${esc(v.item.title||'')}</b><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="close-viewer">✕</button></div>${body}</div></div>`;
  }
  function viewPocket(){
    if(!bc()?.pay?.pocketBalance) return '<div class="dm-empty">Payments core not loaded.</div>';
    if(S.pocket==null && myWif()){ S.pocket={ sats:null }; bc().pay.pocketBalance().then(p=>{ S.pocket=p; render(); }).catch(()=>{ S.pocket={ sats:0, coins:0 }; render(); }); }
    const P=PC(), sats=S.pocket?.sats;
    return `<div class="dm-h1">💳 Micropayment pocket</div>
      <div class="dm-card2"><div class="dm-price dm-price-lg">${sats==null?'…':esc(P.formatPrice(sats,'SAT'))}${sats!=null&&S.quote?' ≈ '+esc(P.formatPrice(P.minorFor(sats,'USD',S.quote.satsPerUsd),'USD')):''}</div>
        <div class="dm-meta">${S.pocket?.coins??0} coin(s). Cent purchases are paid from here, never from the main wallet — its balance is the most a one-tap purchase can spend.</div>
        <div class="dm-row" style="margin-top:10px"><button class="dm-btn dm-btn-pri dm-btn-sm" data-act="topup" ${myWif()?'':'disabled'}>Top up</button>
        <button class="dm-btn dm-btn-sec dm-btn-sm" data-act="policy">One-tap limits (Policy)</button></div></div>
      ${viewAgents()}
      ${load(LS.creditWorkers,[]).length?`<div class="dm-h1" style="margin-top:14px">Prepaid credit</div>${load(LS.creditWorkers,[]).map(u=>{ const c=S.credits[u]; if(!c && myWif() && !S._crAsked?.[u]){ (S._crAsked=S._crAsked||{})[u]=1; loadCredits(u); }
        return `<div class="dm-listrow"><div style="flex:1"><div>${esc(new URL(u).host)}</div><div class="dm-meta">${c?esc(P.formatPrice(c.available,'SAT')):'…'} available</div></div>
          <button class="dm-btn dm-btn-sec dm-btn-sm" data-topup="${esc(u)}">Prepay</button><button class="dm-btn dm-btn-sec dm-btn-sm" data-withdraw="${esc(u)}" ${c&&c.available>0?'':'disabled'}>Withdraw</button></div>`; }).join('')}`:''}`;
  }
  function viewShop(){
    const ms=S.myShop||{}, tabs=[['identity','Identity'],['worker','Worker'],['new','New product'],['products','Products'],['reviews','Reviews'],['orders','Orders']];
    return `<div class="dm-subtabs">${tabs.map(([k,l])=>`<button class="dm-subtab ${S.shopTab===k?'on':''}" data-shoptab="${k}">${l}</button>`).join('')}</div>
      ${!myWif()?'<div class="dm-warn">Selling needs the WIF wallet (listings are managed by spending their state-coins).</div>':''}
      ${S.shopTab==='identity'?viewShopIdentity(ms):S.shopTab==='worker'?viewShopWorker(ms):S.shopTab==='new'?viewShopNew():S.shopTab==='orders'?viewShopOrders():S.shopTab==='reviews'?viewShopReviews():viewShopProducts()}`;
  }
  function viewShopIdentity(ms){
    return `<div class="dm-card2">
      <div class="dm-field"><label>Shop name</label><input class="dm-input" id="dm-sh-name" value="${esc(ms.name||'')}"></div>
      <div class="dm-field"><label>Description</label><input class="dm-input" id="dm-sh-desc" value="${esc(ms.desc||'')}"></div>
      <div class="dm-field"><label>DNS name (optional)</label><input class="dm-input" id="dm-sh-dns" value="${esc(ms.dnsName||'')}" placeholder="mydata"></div>
      <div class="dm-field"><label>Payout address</label><input class="dm-input" id="dm-sh-pay" value="${esc(ms.payAddr||myAddr())}"></div>
      <div class="dm-field"><label>Paywall worker URL (https)</label><input class="dm-input" id="dm-sh-worker" value="${esc(ms.workerUrl||'https://api.1bitclaw.com/paywall')}"></div>
      <button class="dm-btn dm-btn-pri" data-act="save-shop">${ms.shopId?'Update shop':'Open shop'}</button>
      ${ms.shopId?`<div class="dm-meta" style="margin-top:8px">Shop id <span class="dm-mono">${esc(ms.shopId)}</span> · link /datamarket/s/${esc(ms.shopId)}</div>`:''}</div>`;
  }
  function viewShopWorker(ms){
    const w=S.worker;
    return `<div class="dm-card2"><div class="dm-meta">A paywall worker sells for you while your tab is closed: buyers pay it, it checks the payment (full SPV), broadcasts it and hands out the key. Payments go to your payout address — the worker never holds the money for native and x402 purchases.</div>
      <div class="dm-row" style="margin:10px 0"><span class="dm-mono" style="flex:1">${esc(ms.workerUrl||'— set the URL in Identity —')}</span><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="fetch-worker">Check worker</button></div>
      ${w?`<div class="dm-meta">${esc(w.runnerId||'')} · ${esc(trim(w.workerAddr))} · ARC ${esc(w.arc?.state||'?')} · unconfirmed limit ${esc(w.limits?.unconfirmedCents)}¢ · ${w.micropay?'direct payments on':'payments off'}</div>`:''}
      <div class="dm-row" style="margin-top:10px">
        <button class="dm-btn dm-btn-pri dm-btn-sm" data-act="delegate" ${w&&ms.shopId?'':'disabled'}>Authorize + hand over product keys</button>
        ${ms.workerAddr?`<button class="dm-btn dm-btn-danger dm-btn-sm" data-act="revoke">Revoke</button>`:''}</div>
      ${ms.workerAddr?`<div class="dm-meta" style="margin-top:6px">Authorized: ${esc(trim(ms.workerAddr))}</div>`:''}</div>`;
  }
  function viewShopNew(){
    const dm=D();
    return `<div class="dm-card2">
      <div class="dm-row"><div class="dm-field" style="flex:1"><label>Kind</label><select class="dm-input" id="dm-np-kind"><option value="file">📄 File</option><option value="dataset">🧮 Dataset (CSV / JSON rows)</option><option value="api">🔌 API (paid per call)</option><option value="feed">📡 Feed (subscription, price per day)</option></select></div>
        <div class="dm-field" style="flex:1"><label>Category</label><select class="dm-input" id="dm-np-cat">${dm.CATEGORIES.map(c=>`<option value="${esc(c.slug)}">${esc(c.label)}</option>`).join('')}</select></div></div>
      <div class="dm-field"><label>Title</label><input class="dm-input" id="dm-np-title" maxlength="${esc(dm.LIMITS.titleChars)}"></div>
      <div class="dm-field"><label>Description</label><textarea class="dm-input" id="dm-np-desc" maxlength="${esc(dm.LIMITS.descChars)}" rows="3"></textarea></div>
      <div class="dm-row"><div class="dm-field" style="flex:1"><label>Price</label><input class="dm-input" id="dm-np-price" type="number" min="0" step="any" placeholder="1"></div>
        <div class="dm-field"><label>Unit</label><select class="dm-input" id="dm-np-ccy"><option value="c">¢</option><option value="mc">m¢ (1/1000 ¢)</option><option value="usd">$</option><option value="sat">sat</option></select></div></div>
      <div class="dm-field"><label>File, or a CSV / JSON for a dataset</label><input type="file" id="dm-np-file"></div>
      <div class="dm-field"><label>…or paste dataset rows (CSV with a header line, or JSON)</label><textarea class="dm-input dm-mono" id="dm-np-text" rows="4"></textarea></div>
      <details class="dm-field"><summary><b>API products only</b> — the worker calls your API for each paid request</summary>
        <div class="dm-field"><label>API base URL (https; the buyer's path and query are appended)</label><input class="dm-input" id="dm-np-upstream" placeholder="https://api.example.com/v1"></div>
        <div class="dm-row"><div class="dm-field"><label>Method</label><select class="dm-input" id="dm-np-method"><option>GET</option><option>POST</option></select></div>
          <div class="dm-field" style="flex:1"><label>Auth header name</label><input class="dm-input" id="dm-np-hname" placeholder="Authorization"></div>
          <div class="dm-field" style="flex:2"><label>Auth header value (kept on the worker only, never on chain)</label><input class="dm-input" id="dm-np-hvalue" type="password"></div></div>
        <div class="dm-meta">Buyers prepay credit at the worker and are charged per successful call (a failed call costs nothing); agents may also pay each call over x402. Price below a cent: use m¢.</div>
      </details>
      <div class="dm-field"><label>Contents line (shown before purchase; filled from the dataset header if empty)</label><input class="dm-input" id="dm-np-schema"></div>
      <div class="dm-field"><label>Terms of use (optional; stored on chain with its hash)</label><textarea class="dm-input" id="dm-np-terms" rows="2"></textarea></div>
      <label class="dm-check"><input type="checkbox" id="dm-np-listed" checked> Public in the catalog</label>
      <label class="dm-check"><input type="checkbox" id="dm-np-external"> Host the encrypted content myself (the chain keeps its hash) — automatic above 5 MB</label>
      <label class="dm-check"><input type="checkbox" id="dm-np-proto-x402" checked> Sell to AI agents over x402</label>
      <label class="dm-check"><input type="checkbox" id="dm-np-proto-brc121"> …and BRC-121 (paid to the worker, settled to you daily)</label>
      <label class="dm-check"><input type="checkbox" id="dm-np-proto-brc105"> …and BRC-105 (agents with a BRC-100 wallet; paid to the worker, settled to you daily)</label>
      <button class="dm-btn dm-btn-pri" data-act="publish" ${S.busy?'disabled':''}>${S.busy==='publish'?'Encrypting…':'Encrypt & publish'}</button>
      <div class="dm-meta" style="margin-top:8px">Content is encrypted in this tab; only the ciphertext goes on chain — about 140,000 sat${S.quote?' ('+esc(PC().formatPrice(PC().minorFor(140000,'USDm',S.quote.satsPerUsd)/1000,'USD'))+')':''} of fees per MB at 0.1 sat/B. Buyers check what they get against the sha256 / Merkle root in your listing.</div></div>`;
  }
  function viewShopProducts(){
    const list=Object.values(S.catalog).sort((a,b)=>(b.ts||0)-(a.ts||0));
    return list.length?list.map(p=>`<div class="dm-listrow">
      <div style="flex:1;min-width:0"><div class="dm-card-title">${kindIcon(p.kind)} ${esc(p.title)} ${p.delisted?'<span class="dm-badge dm-b-warn">delisted</span>':p.inStock===false?'<span class="dm-badge dm-b-warn">paused</span>':''}</div>
        <div class="dm-meta">${esc(priceLabel(p))} · v${esc(p.version)} · ${esc(p.productId)}</div></div>
      ${p.delisted?'':`${p.kind==='api'?`<button class="dm-btn dm-btn-sec dm-btn-sm" data-apicfg="${esc(p.productId)}">Configure on worker</button>`:''}<button class="dm-btn dm-btn-sec dm-btn-sm" data-price="${esc(p.productId)}">Price</button><button class="dm-btn dm-btn-sec dm-btn-sm" data-promo="${esc(p.productId)}">Promo</button>${p.kind==='feed'?`<button class="dm-btn dm-btn-sec dm-btn-sm" data-post="${esc(p.productId)}">Post</button>`:''}
      <button class="dm-btn dm-btn-sec dm-btn-sm" data-stock="${esc(p.productId)}">${p.inStock===false?'Resume':'Pause'}</button>
      <button class="dm-btn dm-btn-danger dm-btn-sm" data-delist="${esc(p.productId)}">Delist</button>`}
    </div>`).join(''):'<div class="dm-empty">No products yet — Shop → New product.</div>';
  }
  // Reviews of my products (S13). They come from the indexer's signed catalog; the reply is a DM_RATE_REPLY the indexer
  // accepts only when the transaction itself was signed by the product's seller.
  function viewShopReviews(){
    const mine=[];
    for(const [pid,byRater] of Object.entries(S.ratings||{})){
      if(!S.catalog[pid]) continue;
      for(const [rater,r] of Object.entries(byRater)) mine.push({ pid, rater, ...r });
    }
    mine.sort((a,b)=>(b.ts||0)-(a.ts||0));
    if(!mine.length) return `<div class="dm-empty">${S.source==='indexer'?'No verified reviews of your products yet.':'Reviews come from the indexer\'s signed catalog — it is not loaded (Browse → reload).'}</div>`;
    return mine.map(r=>`<div class="dm-review"><div class="dm-meta">${esc(S.catalog[r.pid]?.title||r.pid)} · ${esc(trim(r.rater))} · ${new Date(r.ts).toLocaleDateString()}</div>
      <div>${'★'.repeat(r.stars)}${'☆'.repeat(5-r.stars)} ${esc(r.comment||'')}</div>
      ${r.reply?`<div class="dm-reply"><span class="dm-meta">Your reply · ${new Date(r.reply.ts).toLocaleDateString()}</span><div>${esc(r.reply.text||'')}</div></div>`:''}
      <button class="dm-btn dm-btn-sec dm-btn-sm" data-reply="${esc(r.pid)}|${esc(r.txid)}">${r.reply?'Edit reply':'Reply'}</button></div>`).join('');
  }
  function viewShopOrders(){
    const P=PC();
    const byDay={};
    for(const o of S.orders){ const d=new Date(o.createdAt||0).toISOString().slice(0,10); byDay[d]=(byDay[d]||0)+(Number(o.cents)||0); }
    return `<div class="dm-row" style="justify-content:space-between;margin-bottom:8px"><span class="dm-meta">${esc(S.ordersStatus)}</span><button class="dm-btn dm-btn-sec dm-btn-sm" data-act="orders">Load from worker</button></div>
      ${Object.keys(byDay).length?`<div class="dm-card2 dm-meta">Revenue by day: ${Object.entries(byDay).sort().reverse().slice(0,7).map(([d,c])=>`${d} ${c.toFixed(2)}¢`).join(' · ')}</div>`:''}
      ${S.orders.map(o=>`<div class="dm-listrow"><div style="flex:1"><div>${esc(S.catalog[o.productId]?.title||o.productId)}</div>
        <div class="dm-meta">${esc(trim(o.buyerAddr))} · ${P?esc(P.formatPrice(o.paidSats||0,'SAT')):''}${Number.isFinite(o.cents)?' ('+o.cents+'¢)':''} · ${esc(o.protocol)} · ${esc(o.status)} · ${new Date(o.createdAt||0).toLocaleString()}</div></div>
        ${o.txid?`<a class="dm-meta" target="_blank" rel="noopener" href="https://whatsonchain.com/tx/${esc(o.txid)}">tx ↗</a>`:''}</div>`).join('')}`;
  }

  function render(){
    if(!_container) return;
    const tabs=[['browse','🛍 Browse'],['library','📦 Library'],['licenses','🎫 Licenses'],['pocket','💳 Pocket'],['shop','🏪 My Shop'],...(S.operator?[['operator','🛰 Operator']]:[])];
    _container.innerHTML=`<style>${CSS}</style><div class="dm-root">
      <div class="dm-tabs">${tabs.map(([k,l])=>`<button class="dm-tab ${S.tab===k?'on':''}" data-tab="${k}">${l}</button>`).join('')}</div>
      <div class="dm-body">${S.tab==='library'?viewLibrary():S.tab==='licenses'?viewLicenses():S.tab==='pocket'?viewPocket():S.tab==='shop'?viewShop():S.tab==='operator'&&S.operator?viewOperator():viewBrowse()}</div>
      ${S.detail?viewDetail():''}${S.viewer?viewViewer():''}
      ${S.log.length?`<details class="dm-log"><summary>Log</summary><pre>${esc(S.log.join('\n'))}</pre></details>`:''}
    </div>`;
    bind();
  }
  function setParams(){ try{
    const p = S.detail ? ['p', S.detail.productId] : S.tab==='browse' ? [] : S.tab==='shop' ? ['shop', S.shopTab] : [S.tab];
    _ctx?.setParams?.(p);
  }catch(_){} }

  function bind(){
    const $=(sel)=>_container.querySelectorAll(sel);
    const on=(sel,ev,fn)=>$(sel).forEach(el=>el.addEventListener(ev,fn));
    on('[data-tab]','click',e=>{ S.tab=e.currentTarget.dataset.tab; save(LS.tab,S.tab); S.detail=null; setParams(); render(); if(S.tab==='operator' && !S.opData) loadOperator(); });
    on('[data-shoptab]','click',e=>{ S.shopTab=e.currentTarget.dataset.shoptab; setParams(); render(); });
    on('[data-open]','click',e=>{ S.detail=S.products[e.currentTarget.dataset.open]; setParams(); render(); });
    on('[data-buy]','click',e=>buy(S.products[e.currentTarget.dataset.buy]||S.detail));
    on('[data-act="promo-buy"]','click',async()=>{ const c=await promptAsk('Paste the promo code','dmv1.'); if(c && c.length>8) buy(S.detail,{ promo:c }); });
    on('[data-act="gift"]','click',async()=>{ const a=await promptAsk('Recipient address (a contact who has a profile)',''); if(a && a.trim().length>20) buy(S.detail,{ gift:a }); });
    on('[data-report]','click',e=>report(S.products[e.currentTarget.dataset.report]||S.detail));
    on('[data-openitem]','click',e=>openItem(S.library.find(x=>x.orderId===e.currentTarget.dataset.openitem)));
    on('[data-rate]','click',e=>rate(S.library.find(x=>x.orderId===e.currentTarget.dataset.rate)));
    on('[data-receipt]','click',async e=>{
      const it=S.library.find(x=>x.orderId===e.currentTarget.dataset.receipt); if(!it) return;
      const ok=await verifyReceipt(it);
      await confirmAsk(`Receipt from worker ${trim(it.workerPub)} — signature ${ok?'✓ valid':'✗ INVALID'}\n\n${JSON.stringify(it.receipt,null,2)}`);
    });
    on('[data-price]','click',e=>setPrice(e.currentTarget.dataset.price));
    on('[data-promo]','click',e=>makePromo(e.currentTarget.dataset.promo));
    on('[data-post]','click',e=>postFeed(e.currentTarget.dataset.post));
    on('[data-act="read-feed"]','click',()=>readFeed(S.detail));
    on('[data-apicfg]','click',e=>configureApi(e.currentTarget.dataset.apicfg));
    on('[data-agent-fund]','click',e=>agentFund(e.currentTarget.dataset.agentFund));
    on('[data-agent-export]','click',e=>agentExport(e.currentTarget.dataset.agentExport));
    on('[data-agent-stop]','click',e=>agentStop(e.currentTarget.dataset.agentStop));
    on('[data-topup]','click',e=>topUpCredits(e.currentTarget.dataset.topup));
    on('[data-withdraw]','click',e=>withdrawCredits(e.currentTarget.dataset.withdraw));
    on('[data-trycall]','click',()=>tryApiCall(S.detail));
    on('[data-op]','click',e=>opAction(e.currentTarget.dataset.op, e.currentTarget.dataset.arg));
    on('[data-unblock]','click',e=>opAction('unblock', e.currentTarget.dataset.unblock));
    on('[data-stock]','click',e=>{ const p=S.catalog[e.currentTarget.dataset.stock]; if(p) changeListing(p.productId,{ inStock:p.inStock===false }); });
    on('[data-delist]','click',e=>delist(e.currentTarget.dataset.delist));
    on('[data-reply]','click',e=>{ const [pid,tx]=e.currentTarget.dataset.reply.split('|'); replyToReview(pid,tx); });
    on('[data-lic]','click',e=>{
      const [a,o]=e.currentTarget.dataset.lic.split('|'); const L=S.lic||{};
      const l=(a==='buy'?(L.market||[]):(L.mine||[])).find(x=>x.origin===o); if(!l) return;
      ({ open:licOpen, activate:licActivate, list:licList, cancel:licCancel, send:licSend, buy:licBuy })[a]?.(l);
    });
    const f=S.filter;
    const fb=(id,key)=>{ const el=_container.querySelector('#'+id); if(el) el.addEventListener(el.tagName==='INPUT'?'input':'change',()=>{ f[key]=el.value; clearTimeout(bind._t); bind._t=setTimeout(render, el.tagName==='INPUT'?250:0); }); };
    fb('dm-f-q','q'); fb('dm-f-kind','kind'); fb('dm-f-cat','cat'); fb('dm-f-max','maxCents'); fb('dm-f-sort','sort');
    on('[data-act]','click',e=>{
      const a=e.currentTarget.dataset.act;
      if(a==='reload') loadCatalog();
      else if(a==='all-shops'){ S.filter.shop=''; _ctx?.setParams?.([]); render(); }
      else if(a==='close'){ S.detail=null; setParams(); render(); }
      else if(a==='close-viewer'){ S.viewer=null; render(); }
      else if(a==='copy-link'){ try{ navigator.clipboard.writeText(location.origin+'/datamarket/p/'+S.detail.productId); toast('Link copied.'); }catch(_){} }
      else if(a==='restore') restorePurchases();
      else if(a==='redeem') promptAsk('Paste the gift code','dmgift.').then(c=>{ if(c&&c.length>10) redeemGift(c); });
      else if(a==='export-csv') exportDataset('csv');
      else if(a==='export-json') exportDataset('json');
      else if(a==='download'){ const v=S.viewer; downloadBlob(v.name, v.mime, unb64(v.data)); }
      else if(a==='topup') topUp();
      else if(a==='policy') _ctx?.navigate?.('policy');
      else if(a==='save-shop') saveShop();
      else if(a==='fetch-worker') fetchWorker();
      else if(a==='delegate') delegateToWorker();
      else if(a==='revoke') revokeWorker();
      else if(a==='publish') publishProduct();
      else if(a==='orders') loadOrders();
      else if(a==='op-load') loadOperator();
      else if(a==='agent-new') agentCreate();
      else if(a==='lic-reload') loadLicenses();
      else if(a==='lic-all'){ S.licFilter=''; render(); }
      else if(a==='lic-of'){ S.licFilter=S.detail?.productId||''; S.tab='licenses'; S.detail=null; setParams(); loadLicenses(); }
      else if(a==='lic-issue' && S.detail) issueEdition(S.detail);
    });
  }

  /* ── driven from outside (the chat assistant: mcpActions below calls these through window.__v3dm) ───────────
   * The same moves a click makes — a tab, a product, a shop — and the two seller forms. Only while mounted:
   * an unmounted module has no form to read, which is what module_draft (mcpBuildDraft) is for. */
  const TABS=['browse','library','licenses','pocket','shop'], SHOP_TABS=['identity','worker','new','products','reviews','orders'];
  const api={
    tab(t){ if(!TABS.includes(t)) return; S.tab=t; save(LS.tab,S.tab); S.detail=null; setParams(); render(); },
    shopTab(t){ if(!SHOP_TABS.includes(t)) return; S.tab='shop'; S.shopTab=t; save(LS.tab,S.tab); S.detail=null; setParams(); render(); },
    async openProduct(id){
      if(!/^dm_[A-Za-z0-9_-]{3,60}$/.test(String(id||''))) return;
      S.tab='browse'; S.detail=S.products[id] || await resolveLive(id).catch(()=>null); setParams(); render();
    },
    openShop(id){
      if(!/^dms_[A-Za-z0-9_-]{3,60}$/.test(String(id||''))) return;
      S.tab='browse'; S.detail=null; S.filter.shop=id; S.status=`Shop: ${S.shops[id]?.name||id}`; setParams(); render();
    },
    reload(){ return loadCatalog(); },
    saveShop(){ return saveShop(); },
    publish(){ return publishProduct(); },
  };

  const CSS=`
  .dm-root{padding:12px;color:var(--c-text,#e6edf3);font-size:13px;max-width:1100px;margin:0 auto}
  .dm-tabs,.dm-subtabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
  .dm-tab,.dm-subtab{background:var(--c-bg3,#21262d);border:1px solid var(--c-border,#30363d);color:var(--c-text2,#c9d1d9);border-radius:8px;padding:6px 12px;cursor:pointer;font-size:12px}
  .dm-tab.on,.dm-subtab.on{background:var(--c-accent,#0ea5e9);border-color:var(--c-accent,#0ea5e9);color:#001018;font-weight:700}
  .dm-toolbar{display:flex;gap:6px;flex-wrap:wrap}
  .dm-input{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:6px 8px;font-size:12px;box-sizing:border-box;width:100%}
  .dm-toolbar .dm-input{width:auto;min-width:0}
  .dm-btn{border-radius:6px;padding:6px 12px;font-size:12px;cursor:pointer;border:1px solid var(--c-border,#30363d)}
  .dm-btn:disabled{opacity:.5;cursor:default}
  .dm-btn-pri{background:var(--c-accent,#0ea5e9);border-color:var(--c-accent,#0ea5e9);color:#001018;font-weight:700}
  .dm-btn-sec{background:var(--c-bg3,#21262d);color:var(--c-text2,#c9d1d9)}
  .dm-btn-danger{background:transparent;color:var(--c-red,#f85149);border-color:var(--c-red,#f85149)}
  .dm-btn-sm{padding:4px 9px;font-size:11px}
  .dm-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px}
  .dm-card,.dm-card2{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:12px}
  .dm-card{cursor:pointer;display:flex;flex-direction:column;gap:6px}
  .dm-card:hover{border-color:var(--c-accent,#0ea5e9)}
  .dm-card2{margin-bottom:10px}
  .dm-card-top,.dm-card-row,.dm-row{display:flex;align-items:center;gap:6px}
  .dm-card-row{justify-content:space-between}
  .dm-card-title{font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis}
  .dm-card-desc{color:var(--c-text2,#c9d1d9);font-size:12px;max-height:3.6em;overflow:hidden}
  .dm-kind{font-size:11px;color:var(--c-text3,#8b949e);text-transform:uppercase;letter-spacing:.04em}
  .dm-price{color:var(--c-accent,#0ea5e9);font-weight:800}
  .dm-price-lg{font-size:18px}
  .dm-meta{color:var(--c-text3,#8b949e);font-size:11px}
  .dm-mono{font-family:ui-monospace,monospace;font-size:11px;word-break:break-all}
  .dm-badge{font-size:10px;padding:1px 6px;border-radius:10px;border:1px solid}
  .dm-b-ok{color:var(--c-green,#3fb950);border-color:var(--c-green,#3fb950)}
  .dm-b-warn{color:#d29922;border-color:#d29922}
  .dm-empty{color:var(--c-text3,#8b949e);padding:24px;text-align:center}
  .dm-warn{background:rgba(210,153,34,.12);border:1px solid #d29922;border-radius:8px;padding:8px;margin-bottom:10px;font-size:12px}
  .dm-h1{font-size:15px;font-weight:800;margin-bottom:8px}
  .dm-h2{font-size:17px;margin:6px 0}
  .dm-desc{color:var(--c-text2,#c9d1d9)}
  .dm-field{margin:8px 0;display:flex;flex-direction:column;gap:3px}
  .dm-field label{font-size:11px;color:var(--c-text3,#8b949e)}
  .dm-check{display:flex;gap:6px;align-items:center;font-size:12px;margin:6px 0}
  .dm-listrow{display:flex;align-items:center;gap:8px;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:8px;padding:8px 10px;margin-bottom:6px}
  .dm-modal{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9000;display:flex;align-items:center;justify-content:center;padding:16px}
  .dm-modal-box{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:12px;padding:16px;max-width:460px;width:100%;max-height:90vh;overflow:auto}
  .dm-modal-msg{white-space:pre-wrap;line-height:1.5}
  .dm-detail{max-width:720px}
  .dm-review{border-top:1px solid var(--c-border,#30363d);padding:6px 0}
  .dm-reply{margin:4px 0 2px 14px;padding-left:8px;border-left:2px solid var(--c-accent,#0ea5e9)}
  .dm-tablewrap{overflow:auto;max-height:55vh;border:1px solid var(--c-border,#30363d);border-radius:6px}
  .dm-table{border-collapse:collapse;font-size:11px;width:100%}
  .dm-table th,.dm-table td{border-bottom:1px solid var(--c-border,#30363d);padding:4px 6px;text-align:left;white-space:nowrap}
  .dm-pre{white-space:pre-wrap;background:var(--c-bg3,#21262d);padding:8px;border-radius:6px;max-height:50vh;overflow:auto;font-size:11px}
  .dm-log{margin-top:14px;font-size:11px;color:var(--c-text3,#8b949e)}
  .dm-toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:var(--c-bg3,#21262d);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);padding:8px 14px;border-radius:8px;z-index:100001;font-size:12px;max-width:90vw}
  @media (max-width:600px){ .dm-grid{grid-template-columns:1fr} .dm-listrow{flex-wrap:wrap} }`;

  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['datamarket'] = {
    meta:{ title:'Data Market', icon:'🛍', color:'#0ea5e9', version:'1.2.0',
      deepLinks:{ base:'/datamarket', params:['p|s|library|licenses|pocket|shop','id?'], example:'/datamarket/p/dm_0123456789abcdef' } },
    mount(container, ctx){
      _container=container; _ctx=ctx||{}; _bcPersist=_ctx.bitclaw||_bcPersist;
      window.__v3dm=api;
      try{
        if(!D()||!PC()){ container.innerHTML='<div style="padding:20px">Data Market needs pay-core.js and dm-core.js — reload the page.</div>'; return; }
        S.myShop=load(LS.shop,null); S.catalog=load(LS.catalog,{}); S.library=load(LS.library,[]); S.tab=load(LS.tab,'browse'); S.licSpent=load(LS.licSpent,[]);
        const [a,b]=_ctx.params||[];
        if(a==='library'||a==='pocket'||a==='licenses') S.tab=a;
        else if(a==='shop'){ S.tab='shop'; if(b) S.shopTab=b; }
        else if(a==='p'||a==='s') S.tab='browse';
        render();
        refreshQuote();
        detectOperator();
        loadCatalog().then(async()=>{
          if(a==='p' && b){ S.detail=S.products[b] || await resolveLive(b).catch(()=>null); render(); }
          if(a==='s' && b){ S.filter.shop=b; S.status=`Shop: ${S.shops[b]?.name||b}`; render(); }
        });
      }catch(e){ container.innerHTML=`<div style="color:#f85149;padding:20px;font-family:monospace"><b>Data Market error:</b> ${esc(e.message)}</div>`; }
    },
    unmount(){ _container=null; _ctx=null; if(window.__v3dm===api) delete window.__v3dm; },
  };

  // MCP UI-driving opt-in (infra/mcp/ui-capabilities.mjs): fields are real inputs of this module's own forms, actions
  // are the functions a click runs. Browse filters and the two seller forms only. DELIBERATELY EXCLUDED — each spends
  // money, hands over a key or takes a secret, so a person stays on the real button (the line dns.js draws too): buying,
  // gifts, promo codes, top-ups and withdrawals, the worker hand-over and revoke, the API auth header, the file picker and
  // the host-it-yourself box. Drafting a listing or a price change is NOT excluded: module_draft (below) queues it in the
  // Outbox, where the person signs and presses Broadcast.
  // Form quirk: render() rebuilds the whole tab whenever the catalog or the BSV rate finishes loading (and on every
  // filter change), which throws away whatever was typed into the seller forms. Typing field by field is therefore
  // only reliable once the tab has settled; to publish or change something, module_draft below does not depend on it.
  window.BitClawV2Modules['datamarket'].mcpFields = {
    search: '#dm-f-q',
    filterKind: '#dm-f-kind',
    filterCategory: '#dm-f-cat',
    maxCents: '#dm-f-max',
    sort: '#dm-f-sort',
    shopName: '#dm-sh-name',
    shopDesc: '#dm-sh-desc',
    shopDns: '#dm-sh-dns',
    shopPayout: '#dm-sh-pay',
    shopWorkerUrl: '#dm-sh-worker',
    productKind: '#dm-np-kind',
    productCategory: '#dm-np-cat',
    productTitle: '#dm-np-title',
    productDesc: '#dm-np-desc',
    productPrice: '#dm-np-price',
    productUnit: '#dm-np-ccy',
    productRows: '#dm-np-text',
    productApiUrl: '#dm-np-upstream',
    productApiMethod: '#dm-np-method',
    productSchema: '#dm-np-schema',
    productTerms: '#dm-np-terms',
  };
  window.BitClawV2Modules['datamarket'].mcpActions = {
    openBrowse: ['__v3dm.tab', 'browse'],
    openLibrary: ['__v3dm.tab', 'library'],
    openPocket: ['__v3dm.tab', 'pocket'],
    openShop: ['__v3dm.shopTab', 'identity'],
    openShopWorker: ['__v3dm.shopTab', 'worker'],
    openNewProduct: ['__v3dm.shopTab', 'new'],
    openMyProducts: ['__v3dm.shopTab', 'products'],
    openReviews: ['__v3dm.shopTab', 'reviews'],
    openOrders: ['__v3dm.shopTab', 'orders'],
    openProduct: '__v3dm.openProduct',
    openShopPage: '__v3dm.openShop',
    reload: '__v3dm.reload',
    saveShop: '__v3dm.saveShop',
    publishProduct: '__v3dm.publish',
  };

  // MCP write path: the records are built by THIS file's own functions (saveShop, publishProduct, changeListing, delist,
  // report) with the values handed in instead of the form — never re-composed for the assistant — and queued in the
  // Outbox by the same draft(). Like dns, every kind therefore answers { queued:true }: the widget must not queue it again.
  // Content stays small and public here: a file product is text, a dataset is rows pasted as CSV/JSON; a binary, an API
  // auth header and anything over 5 MB are picked in the module itself. `unit` is required on purpose — "5" with no unit
  // is a 100× mistake waiting to happen when a price below a cent is one milli-cent.
  window.BitClawV2Modules['datamarket'].mcpDraft = {
    shop: {
      label: 'Open or update the seller shop — queues DM_SHOP',
      recordType: 'DM_SHOP',
      required: ['name'],
      queues: true,
      fields: {
        name: 'string — shop name, up to 120 characters',
        desc: 'string — what the shop sells, up to 600 characters; default: the current one',
        dnsName: 'string — optional .bit name of the shop, without ".bit"',
        payAddr: 'address — where sales are paid; default: the current one, else the connected wallet',
        workerUrl: 'string — https URL of the paywall worker that sells while the tab is closed; default: the current one, else the site worker',
      },
    },
    listing: {
      label: 'Publish a product — queues its content (DM_CHUNK), terms (DM_TERMS) and DM_LIST as one sequence; needs an open shop',
      recordType: 'DM_LIST',
      required: ['title', 'price', 'unit'],
      queues: true,
      fields: {
        kind: 'string — file (text you supply) | dataset (rows you supply) | api (paid per call) | feed (subscription, per day); default file',
        title: 'string — up to 120 characters',
        desc: 'string — up to 600 characters',
        price: 'number — in the given unit; a whole number except for usd',
        unit: 'string — c (cents) | mc (milli-cents, 1 cent = 1000) | usd (dollars) | sat. Required: say what the user said',
        category: 'string — finance | geo | ai | research | web | media | docs | other; default other',
        content: 'string — file products only: the text to sell (kept encrypted until bought)',
        fileName: 'string — file products only: the name buyers see; default note.txt',
        rows: 'string — dataset products only: rows as CSV with a header line, or as a JSON array of objects',
        upstream: 'string — api products only: the https base URL the worker calls for each paid request',
        method: 'string — api products only: GET | POST; default GET',
        schema: 'string — the contents line shown before purchase; filled from the data when omitted',
        terms: 'string — optional terms of use, stored on chain with their hash',
        listed: 'boolean — show in the public catalog; default true',
        protocols: 'string — extra ways to pay besides native, comma separated: x402, brc121, brc105; default x402',
      },
    },
    price: {
      label: 'Change a product\'s price — queues a new DM_LIST that spends the product\'s state-coin',
      recordType: 'DM_LIST',
      required: ['productId', 'price', 'unit'],
      queues: true,
      fields: {
        productId: 'string — dm_… id of a product listed from this browser',
        price: 'number — in the given unit',
        unit: 'string — c (cents) | mc (milli-cents) | usd (dollars) | sat',
      },
    },
    stock: {
      label: 'Pause or resume sales of a product — queues a new DM_LIST that spends the product\'s state-coin',
      recordType: 'DM_LIST',
      required: ['productId', 'inStock'],
      queues: true,
      fields: {
        productId: 'string — dm_… id of a product listed from this browser',
        inStock: 'boolean — true resumes sales, false pauses them',
      },
    },
    delist: {
      label: 'Take a product off sale for good — queues DM_DELIST, which spends the product\'s state-coin (buyers keep what they bought)',
      recordType: 'DM_DELIST',
      required: ['productId'],
      queues: true,
      fields: {
        productId: 'string — dm_… id of a product listed from this browser',
        reason: 'string — public reason, up to 200 characters; default "delisted by seller"',
      },
    },
    report: {
      label: 'Report a product to the indexer operator — queues DM_REPORT (public)',
      recordType: 'DM_REPORT',
      required: ['productId', 'reason'],
      queues: true,
      fields: {
        productId: 'string — dm_… id',
        reason: 'string — rights | illegal | malware | misleading | spam | other',
        text: 'string — public details, up to 280 characters',
      },
    },
  };

  window.BitClawV2Modules['datamarket'].mcpBuildDraft = async function(kind, f){
    f=f||{};
    const dm=D();
    if(!dm||!PC()) throw new Error('Data Market is not loaded in this tab yet — open it once, then try again.');
    if(!['shop','listing','price','stock','delist','report'].includes(kind)) throw new Error(`datamarket has no draft kind '${kind}' — kinds: shop, listing, price, stock, delist, report`);
    hydrate();
    const need=(k)=>{ if(f[k]==null || String(f[k]).trim()==='') throw new Error(`${k} is required`); };
    const pid=()=>{ need('productId'); if(!/^dm_[A-Za-z0-9_-]{3,60}$/.test(String(f.productId))) throw new Error('productId must be a dm_… id'); return String(f.productId); };
    const unit=()=>{ need('unit'); if(!['c','mc','usd','sat'].includes(f.unit)) throw new Error('unit must be c (cents), mc (milli-cents, 1 cent = 1000), usd (dollars) or sat'); return f.unit; };
    const bool=(v,d)=>v==null?d:(v===true||v==='true'||v===1||v==='1'?true:v===false||v==='false'||v===0||v==='0'?false:d);
    if(kind!=='report' && !myWif()) throw new Error('Selling needs the WIF wallet in this browser — a listing is managed by spending its state-coin.');

    if(kind==='shop'){
      need('name');
      const ms=S.myShop||{};
      const r=await saveShop({ name:f.name, desc:f.desc??ms.desc, dnsName:f.dnsName??ms.dnsName, payAddr:f.payAddr??ms.payAddr, workerUrl:f.workerUrl??ms.workerUrl??DEFAULT_WORKER });
      return { queued:true, action:ms.shopId?'update_shop':'open_shop', label:r.label,
        note:`shop ${r.shopId} · /datamarket/s/${r.shopId} · queued in the Outbox — sign and Broadcast there.` };
    }
    if(kind==='listing'){
      need('title'); need('price'); unit();
      const k=f.kind||'file';
      if(!dm.KINDS.includes(k)) throw new Error('kind must be one of '+dm.KINDS.join(', '));
      const category=f.category||'other';
      if(!dm.CATEGORIES.some(c=>c.slug===category)) throw new Error('category must be one of '+dm.CATEGORIES.map(c=>c.slug).join(', '));
      const protocols=f.protocols==null?['x402']:String(f.protocols).split(',').map(s=>s.trim()).filter(x=>x && x!=='native');
      const badProto=protocols.filter(x=>!dm.PROTOCOLS.includes(x));
      if(badProto.length) throw new Error('unknown protocol '+badProto.join(', ')+' — use x402, brc121, brc105');
      if(f.content!=null && String(f.content).length>1000000) throw new Error('content over 1 MB is too much for the chat — publish it from the module (Shop → New product)');
      const r=await publishProduct({ kind:k, unit:f.unit, price:f.price, title:f.title, desc:f.desc, category, schema:f.schema, terms:f.terms,
        listed:bool(f.listed,true), protocols, rows:f.rows, content:f.content, fileName:f.fileName, upstream:f.upstream, method:f.method });
      if(!r) throw new Error('nothing was queued');
      return { queued:true, action:'list', label:r.label,
        note:`productId ${r.productId} · ${r.transactions} transaction(s) queued as one sequence in the Outbox (each waits for the one before) · /datamarket/p/${r.productId}${r.next?' · '+r.next:''}${r.keyForWorker?' · the key for the worker is queued too':''}` };
    }
    if(kind==='price'){
      const id=pid(); need('price');
      const pr=parsePrice(f.price, unit());
      const r=await changeListing(id, { ccy:pr.ccy, priceMinor:pr.priceMinor }, f);
      return { queued:true, action:'price', label:r.label, note:`${id} now ${r.price} — queued in the Outbox; the change spends the product's state-coin when you Broadcast.` };
    }
    if(kind==='stock'){
      const id=pid(); const on=bool(f.inStock, null);
      if(on==null) throw new Error('inStock must be true (resume) or false (pause)');
      const r=await changeListing(id, { inStock:on }, f);
      return { queued:true, action:on?'resume':'pause', label:r.label, note:`${id} — queued in the Outbox.` };
    }
    if(kind==='delist'){
      const r=await delist(pid(), { reason:f.reason?String(f.reason).slice(0,200):'' });
      return { queued:true, action:'delist', label:r.label, note:`${r.productId} — queued in the Outbox; irreversible once broadcast, buyers keep what they bought.` };
    }
    // report
    const id=pid(); need('reason');
    const r=await report(S.products[id]||S.catalog[id]||{ productId:id, title:id }, { reason:String(f.reason), text:f.text });
    return { queued:true, action:'report', label:r.label, note:`${id} — a public report, queued in the Outbox; the indexer operator reviews it by hand.` };
  };
})();
