/*
 * Rental — tools, farm machinery, sports gear and other things for rent
 * (docs/plans/rental-item-coin-plan-2026-12-23.md, souls/rental-soul.md).
 *
 * One thing = one 1-sat coin whose chain of spends IS its calendar. A booking is a
 * single transaction signed by both people: days, token, prepayment, and two escrows
 * (rent, deposit). Rules and the escrow script: rental-core.js. Transactions: rental-tx.js.
 *
 * The indexer is only for finding things. Before anyone signs, the item is read from the
 * chain (loadItem) and its coin is checked to be unspent; when the chain cannot be read,
 * nothing is signed. Every transaction here is sent from a click on a dialog that names
 * the money. WIF wallet only: the item coin and sealed messages use derived keys.
 *
 * Deep links: /rental · /rental/i/<itemTxid> · /rental/b/<bookingTxid> · /rental/bookings · /rental/items · /rental/new
 */
(function(){
  'use strict';
  let _box=null, _ctx=null, _bcKeep=null, _map=null, _pick=null, _dot=null;
  const bc=()=>_ctx?.bitclaw||_bcKeep||window.__v3?.bc||window.bitclaw||null;
  const R=()=>window.bc_rental, sdk=()=>bc()?.util?.sdk;
  const LS='bc_v3_rental', LS_TX='bc_v3_rental_txs', TXID=/^[0-9a-f]{64}$/;
  const CAT={ tools:'🔧 Tools', farm:'🚜 Farm machinery', construction:'🏗 Construction', sport:'🎿 Sport', transport:'🚲 Transport', electronics:'📷 Electronics', event:'🎪 Events', other:'📦 Other' };
  const S={ tab:'browse', items:{}, bookings:{}, live:{}, terms:{}, esc:{}, item:'', booking:'', pick:{ from:0, days:1 }, f:{ q:'', cat:'', from:'', days:1, max:'', dep:'', sort:'new' }, near:null, view:null, more:null, status:'', source:'', busy:'', mine:null, form:null, mapOn:false };
  const load=(k,d)=>{ try{ return JSON.parse(localStorage.getItem(k))??d; }catch(_){ return d; } };
  // items: my item txids · reqs: requests I sent · inbox: opened messages · agr: agreements (private text + salt) · pubs: whom to write to
  const L=()=>({ items:[], bookings:[], reqs:[], inbox:[], agr:{}, pubs:{}, ...load(LS,{}) });
  const keep=(f)=>{ const l=L(); f(l); l.inbox=l.inbox.slice(-200); l.reqs=l.reqs.slice(-50); try{ localStorage.setItem(LS, JSON.stringify(l)); }catch(_){} };

  /* ── helpers ── */
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  const esc=(s)=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const trim=(a)=>a?String(a).slice(0,6)+'…'+String(a).slice(-4):'';
  // today's dollars next to every amount worth a tenth of a cent or more; the money itself is fixed in BSV
  let _rate=0, _rateAt=0;
  const usd=(n)=>{ const c=_rate>0?Number(n||0)/_rate*100:0; return c<0.1?'':'≈ '+(c<9.95?+c.toFixed(1)+'¢':c<99.5?Math.round(c)+'¢':'$'+(c/100).toLocaleString('en-US',{ minimumFractionDigits:2, maximumFractionDigits:2 })); };
  const sats=(n)=>Number(n||0).toLocaleString('en-US')+' sat', sat=(n)=>[sats(n),usd(n)].filter(Boolean).join(' ');
  const money=(n)=>usd(n)?`<b>${usd(n)}</b> <small class="rn-dim">${sats(n)}</small>`:sats(n);
  async function loadRate(){ if(Date.now()-_rateAt<600000) return; _rateAt=Date.now(); const q=await Promise.resolve(bc()?.pay?.quote?.()).catch(()=>null), r=Number(q?.satsPerUsd); if(r>0){ _rate=r; if(S.tab==='browse') relist(true); else if(S.tab!=='new') render(); } else _rateAt=Date.now()-540000; }
  const me=()=>bc()?.wallet?.getAddress?.()||'';
  const wif=()=>{ const w=bc()?.wallet?.getWif?.(); if(!w) throw new Error('Rental needs the WIF wallet: it signs with keys derived from it. Connect one in Wallet.'); return w; };
  const key=()=>sdk().PrivateKey.fromWif(wif());
  const childKey=async(scope)=>sdk().PrivateKey.fromWif((await bc().v2keys.deriveChildKey(wif(),scope)).wif);
  const sealKey=()=>childKey(R().SEAL_SCOPE);
  const anchor=(tag)=>bc()?.util?.addressFromHashtag?.(tag);
  const addrOfPkh=(pkh)=>sdk().Utils.toBase58Check(sdk().Utils.toArray(pkh,'hex'),[0]);
  const when=(sec)=>new Date(sec*1000).toLocaleString([], { dateStyle:'medium', timeStyle:'short' });
  const range=(b)=>R().dateOfDay(b.fromDay)+' → '+R().dateOfDay(b.fromDay+b.days-1);
  const price=(minor,ccy)=>ccy==='SAT'?sat(minor):window.bc_pay?.formatPrice?.(minor,ccy)||minor+' '+ccy;
  const $=(id)=>document.getElementById(id);
  function toast(m){ const t=document.createElement('div'); t.className='rn-toast'; t.textContent=m; ($('v3')||document.body).appendChild(t); setTimeout(()=>t.remove(),5200); }
  function ask(title, body, { ok='Confirm', input=null, area=false }={}){
    return new Promise(done=>{
      const o=document.createElement('div'); o.className='rn-modal';
      o.innerHTML=`<div class="rn-dlg" role="dialog" aria-modal="true"><h3>${esc(title)}</h3><div class="rn-pre">${esc(body)}</div>${input==null?'':area?`<textarea class="rn-in" rows="4">${esc(input)}</textarea>`:`<input class="rn-in" value="${esc(input)}">`}<div class="rn-row rn-end"><button class="rn-b" data-no>Cancel</button><button class="rn-b rn-pri" data-ok>${esc(ok)}</button></div></div>`;
      const end=(v)=>{ o.remove(); done(v); }, f=o.querySelector('.rn-in');
      o.querySelector('[data-no]').onclick=()=>end(input==null?false:null); o.querySelector('[data-ok]').onclick=()=>end(input==null?true:f.value);
      ($('v3')||document.body).appendChild(o); (f||o.querySelector('[data-ok]')).focus();
    });
  }
  async function run(label, fn){
    if(S.busy) return toast('Still working: '+S.busy);
    S.busy=label; render();
    try{ await ready(); await fn(); }
    catch(e){ toast(e?.code==='LOW_FUNDS'?'Not enough money in the wallet: about '+sat(e.missing)+' more is needed.':label+': '+(e?.message||e)); console.warn('[rental]',label,e); }
    finally{ S.busy=''; render(); }
  }

  let _T=null;
  async function ready(){
    if(_T) return _T;
    if(!sdk()||!R()||!window.bc_rental_tx_create) throw new Error('the page is still loading — try again');
    _T=window.bc_rental_tx_create(sdk(), R()); return _T;
  }

  /* ── chain ── */
  const _raw=new Map();
  // WhatsOnChain answers 429 in bursts, so everything is also asked from JungleBus, which lists unconfirmed transactions too
  const jb=async(path)=>{ try{ const r=await fetch('https://junglebus.gorillapool.io/v1/'+path,{ signal:AbortSignal.timeout(8000) }); return r.ok?await r.json():null; }catch(_){ return null; } };
  /** Every transaction of an address, oldest first; null when nobody answered. .sure = a source that also sees unconfirmed ones answered. */
  async function txidsOf(addr){
    const [a,b]=await Promise.all([bc().v2data.fetchHistory(addr,{ zeroConf:true, fresh:true }).catch(()=>null), jb('address/get/'+addr)]);
    if(!Array.isArray(a)&&!Array.isArray(b)) return null;
    const ids=[...new Set([...(a||[]).map(h=>h.tx_hash||h.txid),...(Array.isArray(b)?b:[]).map(x=>x.transaction_id)])].filter(t=>TXID.test(t||'')); ids.sure=Array.isArray(b); return ids;
  }
  /** The newest RN_ records paid to an address: [{ txid, r }]; null when the address could not be read. */
  async function recordsOf(addr, limit=60){
    await ready(); const ids=await txidsOf(addr); if(!ids) return null; const q=ids.slice(-limit), out=[];
    await Promise.all([0,1,2,3,4,5].map(async()=>{ while(q.length){ const t=q.shift(); try{ const r=R().recordOf(viewOf({ txid:t, raw:await raw(t) })); if(r) out.push({ txid:t, r }); }catch(_){} } }));
    return out.sort((x,y)=>ids.indexOf(x.txid)-ids.indexOf(y.txid));
  }
  const pause=(ms)=>new Promise(r=>setTimeout(r,ms));
  /**
   * Is the output spent, and by what. WhatsOnChain knows; Bitails' "unspent" is not proof any more (2026-12). When neither helps, the
   * spender is looked for among JungleBus' transactions of `addrs` — the only addresses the output can be paid to.
   */
  const _rows=new Map(), rowsOf=(a)=>{ const c=_rows.get(a); if(c&&Date.now()-c.at<1000) return c.p; const p=jb('address/get/'+a); _rows.set(a,{ at:Date.now(), p }); return p; }; // five escrows ask about the same two addresses at once
  async function spentBy(t,v,tries=2,addrs=[]){
    for(let i=0;;i++){
      const sp=await bc().v2data.checkOutputSpent(t,Number(v)).catch(()=>null); if(sp?.resolved&&(sp.spent||sp.via!=='bitails')) return sp;
      let sure=addrs.length>0;
      for(const a of addrs){
        const rows=await rowsOf(a), own=Array.isArray(rows)&&rows.find(x=>x.transaction_id===t); if(!own){ sure=false; continue; }
        // a spender is never in an earlier block than what it spends; for an unconfirmed output that leaves the newest block and the mempool
        const from=own.block_height||rows.reduce((m,x)=>Math.max(m,x.block_height||0),0), later=rows.filter(x=>x.transaction_id!==t&&(!x.block_height||x.block_height>=from)); if(later.length>80) sure=false;
        for(const x of later.slice(-80)){ try{ if(viewOf({ txid:x.transaction_id, raw:await raw(x.transaction_id) }).inputs.some(k=>k.outpoint===t+'_'+v)) return { spent:true, spendTxid:x.transaction_id, resolved:true }; }catch(_){ sure=false; } }
      }
      if(sure||i>=tries) return { spent:false, spendTxid:null, resolved:sure }; await pause(700*(i+1));
    }
  }
  const recent=()=>load(LS_TX,[]).filter(x=>Date.now()-x.at<2*3600e3);
  async function raw(txid){
    if(_raw.has(txid)) return _raw.get(txid);
    let h=recent().find(x=>x.txid===txid)?.raw || await bc().v2data.fetchTxHex(txid).catch(()=>null);
    if(!h){ const j=await jb('transaction/get/'+txid); if(j?.transaction) h=sdk().Utils.toHex(sdk().Utils.toArray(j.transaction,'base64')); }
    if(!h) throw new Error('transaction '+trim(txid)+' could not be read — try again in a moment');
    if(_T.view(h).txid!==txid) throw new Error('an explorer returned the wrong transaction');
    _raw.set(txid,h); return h;
  }
  const _views=new Map(), viewOf=(x)=>{ let v=_views.get(x.txid); if(!v) _views.set(x.txid,v=x.lite||_T.view(x.raw)); return v; };
  // big outputs (a photo) are left out of what this browser keeps about its own transactions: localStorage is small
  const lite=(v)=>({ txid:v.txid, inputs:v.inputs, outputs:v.outputs.map(o=>o.scriptHex.length>4000?{ ...o, scriptHex:'' }:o) });
  const srcTx=async(op)=>{ const [t,v]=op.split('_'); return { sourceTransaction:sdk().Transaction.fromHex(await raw(t)), sourceOutputIndex:Number(v), op }; };
  /** An item as the chain has it now. state.checked = its coin was seen unspent; without that nobody signs. */
  async function loadItem(txid, force){
    if(!TXID.test(txid)) throw new Error('that is not an item link');
    if(!force && S.live[txid] && Date.now()-S.live[txid].at<20000) return S.live[txid];
    await ready();
    const o=R().openItem(_T.view(await raw(txid))); if(!o.ok) throw new Error('this is not a rental item: '+o.reason);
    const hist=await txidsOf(addrOfPkh(o.state.statePkh)), ids=new Set((hist||[]).filter(t=>t!==txid));
    const views=(await Promise.all([...ids].map(t=>raw(t).then(h=>viewOf({ txid:t, raw:h })).catch(()=>null)))).filter(Boolean);
    let s=R().follow(o.state, views), checked=false;
    for(let i=0;i<40 && s.status==='active';i++){
      const [t,v]=s.coin.split('_'), sp=await spentBy(t,v);
      if(!sp?.resolved){ checked=!!hist?.sure&&ids.size===views.length; break; } // no spender among everything JungleBus knows about this address
      const id=sp.spent?sp.spendTxid:recent().find(x=>viewOf(x).inputs[0]?.outpoint===s.coin)?.txid;
      if(!id){ checked=!sp.spent; break; } // spent, but nobody says by what: not sure enough to sign
      s=R().follow(s,[_T.view(await raw(id))],_T.env);
    }
    if(s.status!=='active') checked=true;
    s={ ...s, checked, at:Date.now() }; S.live[txid]=s; return s;
  }
  const mustBeSure=(s)=>{ if(!s.checked) throw new Error('the chain could not be read just now, so nothing was signed — try again in a minute'); return s; };
  /** Where each escrow of a booking stands: { open:true|false|null, to:'owner'|'renter' } */
  async function escrows(st,b,force){
    const one=async(op)=>{
      const old=S.esc[op]; if(old&&(old.open===false||(!force&&Date.now()-old.at<20000))) return old;
      const [t,v]=op.split('_'), sp=await spentBy(t,v,1,[st.item.ownerAddr,b.renterAddr]);
      const mine=recent().find(x=>viewOf(x).inputs[0]?.outpoint===op); let r={ open:sp?.resolved?!sp.spent:null, at:Date.now() };
      const id=sp?.spent?sp.spendTxid:mine?.txid;
      if(id){ r.open=false; r.txid=id; try{ r.to=_T.view(await raw(id)).outputs[0].scriptHex===R().p2pkhHex(R().pkhOfAddr(st.item.ownerAddr))?'owner':'renter'; }catch(_){} }
      return S.esc[op]=r;
    };
    const [rent,...deposit]=await Promise.all([b.rentEscrow,...b.depositEscrows].map(one)); return { rent, deposit };
  }
  const openOf=(e)=>e?{ rent:e.rent.open, deposit:e.deposit.some(x=>x.open==null)?null:e.deposit.filter(x=>x.open).length }:{ rent:null, deposit:null };

  /* ── sending ── */
  // coins under a request that is still waiting: spending one withdraws the request
  const REQ_MS=24*3600e3, reserved=()=>L().reqs.filter(r=>Date.now()-r.at<REQ_MS).flatMap(r=>r.coins||[]);
  async function funding(need, skip=[]){
    const spent=new Set([...reserved(),...skip,...recent().flatMap(x=>viewOf(x).inputs.map(i=>i.outpoint))]), have=new Map(), mine=R().p2pkhHex(R().pkhOfAddr(me()));
    for(const u of (await bc().bsv.fetchUtxos(me()))||[]){ const op=(u.txid||u.tx_hash)+'_'+(u.vout??u.tx_pos); have.set(op,Number(u.satoshis??u.value)); }
    for(const x of recent()) viewOf(x).outputs.forEach((o,i)=>{ if(o.scriptHex===mine) have.set(x.txid+'_'+i,o.sats); });
    const list=[...have].filter(([op,s])=>s>=_T.MIN_FUNDING&&!spent.has(op)).sort((a,b)=>b[1]-a[1]), out=[]; let sum=0;
    for(const [op,s] of list){ out.push(await srcTx(op)); sum+=s; if(sum>=need) return out; }
    throw Object.assign(new Error('low funds'),{ code:'LOW_FUNDS', missing:need-sum });
  }
  async function send(label, tx){
    // an AI agent acting in this tab may open and fill things, never move money (docs: beginAgentWindow)
    if(bc().outbox?.beginAgentWindow && bc().outbox.beginAgentWindow(0)>Date.now()+50) throw new Error('an agent is acting in this tab — press the button yourself');
    const hex=tx.toHex(), txid=tx.id('hex');
    const id=String(await bc().bsv.broadcast(hex)).replace(/"/g,''); if(id!==txid) throw new Error('the network did not accept it: '+id.slice(0,120));
    _raw.set(txid,hex); try{ localStorage.setItem(LS_TX, JSON.stringify([...recent(),{ txid, ...(hex.length>40000?{ lite:lite(_T.view(hex)) }:{ raw:hex }), at:Date.now() }].slice(-60))); }catch(_){}
    bc().txHistory?.record?.({ id:'rn_'+txid.slice(0,12), label:'Rental: '+label, source:'v3-rental' }, txid, 'sent'); return txid;
  }
  const changeCoin=(tx)=>({ sourceTransaction:tx, sourceOutputIndex:tx.outputs.length-1 });

  /* ── sealed messages: relay first, chain when the other side is away ── */
  const msgId=(sealed)=>R().sha256Hex(sealed).slice(0,16), _acks=new Map();
  async function message(itemTxid, toAddr, toPub, obj){
    const k=await sealKey(), sealed=_T.seal(obj,toPub,k), fromPub=k.toPublicKey().toString(), id=msgId(sealed);
    if(bc().ws?.connected){
      const got=new Promise(r=>{ _acks.set(id,r); setTimeout(()=>r(false),6000); });
      bc().ws.send(toAddr,{ t:'RN_MSG', item:itemTxid, fromPub, sealed },{ hint:'rental' }).catch(()=>{});
      if(await got) return 'delivered';
    }
    const tx=await _T.buildRecord({ key:key(), type:'RN_MSG', value:{ itemTxid, toPub, fromPub, sealed }, funding:await funding(3000), anchorAddrs:[anchor(R().anchors.inbox(itemTxid))] });
    await send('sealed message',tx); return 'on chain';
  }
  async function take(m){ // { item, fromPub, sealed } → stored once
    const id=msgId(m.sealed); if(L().inbox.some(x=>x.id===id)) return true;
    const o=_T.openSealed(m.sealed, await sealKey(), m.fromPub); if(!o||typeof o!=='object') return false;
    const owner=S.live[m.item]?.item.ownerEciesPub||S.items[m.item]?.ownerEciesPub;
    if(o.k!=='req' && owner!==m.fromPub) return false;           // only the owner writes back
    keep(l=>{ l.inbox.push({ id, item:m.item, from:m.fromPub, at:Date.now(), ...o }); if(o.k==='req'&&o.p?.r){ const b=R().parse(o.p.r); if(b){ l.pubs[b.bookingId]=m.fromPub; if(o.a) l.agr[b.bookingId]=o.a; } } if(o.k==='booked'&&TXID.test(o.txid)&&!l.bookings.includes(o.txid)) l.bookings.push(o.txid); });
    return true;
  }
  let _ticks=[];
  function poke(t){
    const x=S.one?.b.txid===t?S.one:S.mine?.list.find(y=>y.b.txid===t); if(!x||!bc().ws?.connected) return;
    for(const a of new Set([x.b.renterAddr,x.st.item.ownerAddr])) if(a!==me()) bc().ws.send(a,{ t:'RN_TICK', b:t },{ hint:'rental' }).catch(()=>{});
  }
  async function onWs(msg){
    const p=msg?.payload; if(!p) return;
    if(p.t==='RN_GOT'){ _acks.get(p.id)?.(true); return; }
    // "something moved in this booking": only a reason to read the chain again, nothing in it is believed
    if(p.t==='RN_TICK'){ if(TXID.test(p.b||'')){ _ticks.forEach(clearTimeout); _ticks=[1200,6000,15000].map(ms=>setTimeout(()=>{ if(_box&&S.tab==='b'&&S.booking===p.b&&!S.busy) go('b',p.b,true); },ms)); } return; } // explorers list a new transaction some seconds late
    if(p.t!=='RN_MSG'||!TXID.test(p.item||'')||typeof p.sealed!=='string'||p.sealed.length>80000) return;
    try{ await ready(); if(!S.live[p.item]) await loadItem(p.item); if(await take(p)){ if(msg.from) bc().ws.send(msg.from,{ t:'RN_GOT', id:msgId(p.sealed) }).catch(()=>{}); toast('New rental message.'); render(); if(S.tab==='bookings') loadMine().catch(()=>{}); } }catch(_){}
  }
  async function readInbox(itemTxid){
    const pub=(await sealKey()).toPublicKey().toString();
    for(const { r:m } of await recordsOf(anchor(R().anchors.inbox(itemTxid)))||[]){
      if(m.type==='RN_MSG'&&m.itemTxid===itemTxid&&m.toPub===pub) await take({ item:itemTxid, fromPub:m.fromPub, sealed:m.sealed });
    }
  }

  /* ── catalogue ── */
  async function loadCatalog(){
    S.status='Loading…'; render();
    const snap=await bc()?.v2data?.fetchSnapshot?.('rental').catch(()=>null);
    if(snap?.rentals){
      const v=await bc().net?.verifySnapshotSig?.(snap).catch(()=>null);
      if(v&&v.ok===false){ S.status='The catalogue’s signature does not match — reading the chain instead.'; }
      else { S.items=snap.rentals; S.bookings=snap.bookings||{}; S.source='indexer'; S.status=''; render(); return; }
    }
    try{
      await ready(); const rows=await recordsOf(anchor(R().anchors.items),120); if(!rows) throw new Error('no explorer answered');
      await Promise.all(rows.filter(x=>x.r.type==='RN_ITEM'&&x.r.seq===0).slice(-30).map(async x=>{ try{ S.items[x.txid]=brief(await loadItem(x.txid)); }catch(_){} }));
      S.source='chain'; S.status='Read from the chain (the catalogue service is unavailable): the newest items only.';
    }catch(e){ S.status='The catalogue could not be read: '+(e?.message||e); }
    render();
  }
  const brief=(s)=>({ ...s.item, itemTxid:s.itemTxid, status:s.status, reason:s.reason, baseDay:s.baseDay, bitmap:s.bitmap, bookingCount:s.bookings.length });
  // where things are: an item names a cell of about 5 km, never an address, so distances are estimates too
  const cell=(g)=>{ try{ return /^[0-9b-hjkmnp-z]{1,8}$/.test(g||'')?window.__BitClawGeoV2?.decode(g)||null:null; }catch(_){ return null; } };
  const RAD=Math.PI/180, km=(a,o)=>{ const s=(x)=>Math.sin(x*RAD/2)**2; return 12742*Math.asin(Math.min(1,Math.sqrt(s(o.lat-a.lat)+Math.cos(a.lat*RAD)*Math.cos(o.lat*RAD)*s(o.lon-a.lon)))); };
  const dist=(i)=>{ const c=S.near&&cell(i.geo); return c?km(S.near,c):null; };
  const far=(i)=>{ const d=dist(i); if(d==null) return ''; const u=String(i.geo).length>4?5:30; return d<u?`within ${u} km`:`≈ ${(u>5?Math.round(d/10)*10:d<20?Math.round(d):Math.round(d/5)*5).toLocaleString('en-US')} km`; };
  /** Is any part of the item's cell on the screen? The map may have been turned around the world. */
  const inView=(i,v)=>{ const c=cell(i.geo)?.bbox; return !!c&&c.maxLat>=v.s&&c.minLat<=v.n&&[-720,-360,0,360,720].some(x=>c.maxLon+x>=v.w&&c.minLon+x<=v.e); };
  const cents=(m,ccy)=>ccy==='USD'?m:ccy==='USDm'?m/1000:_rate>0?m/_rate*100:null;
  const limit=(v)=>{ const n=Number(String(v).trim().replace(',','.')); return String(v).trim()&&n>=0?n*100:null; };
  function shown(){
    const max=limit(S.f.max), dep=limit(S.f.dep), under=(m,ccy,top)=>{ const c=top==null?null:cents(m,ccy); return c==null||c<=top+1e-6; }, last=(x)=>x??Infinity, by=(f)=>(a,b)=>{ const x=last(f(a)), y=last(f(b)); return x===y?b.ts-a.ts:x<y?-1:1; };
    const q=S.f.q.trim().toLowerCase(), from=R().dayOfDate(S.f.from), days=Math.max(1,Number(S.f.days)||1);
    return Object.values(S.items).filter(i=>i.status==='active'&&(!S.f.cat||i.category===S.f.cat)&&(!q||(i.title+' '+i.desc+' '+i.geo).toLowerCase().includes(q))
      &&(from==null||(days>=i.minSlots&&days<=i.maxSlots&&R().calFree(i.bitmap,i.baseDay,from,days)))
      &&under(i.priceMinor,i.ccy,max)&&under(i.depositMinor,i.ccy,dep)).sort(S.f.sort==='near'&&S.near?by(dist):S.f.sort==='cheap'?by(i=>cents(i.priceMinor,i.ccy)):(a,b)=>b.ts-a.ts);
  }

  /* ── photos: shrunk here, written into the chain, checked against the listing's hash when shown ── */
  const PHOTO_SIDE=900, PHOTO_BYTES=60000, _photos=new Map(); let _seen=null;
  const photoFee=(p)=>p&&!p.txid?Math.ceil(p.bytes.length/10)+40:0;
  /** Any picture the browser can open → a small JPEG. Redrawing drops the file's metadata, the place it was taken included. */
  async function shrink(file){
    const url=URL.createObjectURL(file), img=new Image();
    try{
      await new Promise((ok,no)=>{ img.onload=ok; img.onerror=()=>no(new Error('this file could not be opened as a picture')); img.src=url; });
      for(let side=PHOTO_SIDE;side>=300;side=Math.round(side*.8)){
        const k=Math.min(1,side/Math.max(img.naturalWidth,img.naturalHeight)), c=document.createElement('canvas'); c.width=Math.max(1,Math.round(img.naturalWidth*k)); c.height=Math.max(1,Math.round(img.naturalHeight*k));
        const g=c.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,c.width,c.height); g.drawImage(img,0,0,c.width,c.height);
        for(const q of [.82,.7,.58]){ const b=await new Promise(r=>c.toBlob(r,'image/jpeg',q)); if(b&&b.size<=PHOTO_BYTES) return { bytes:new Uint8Array(await b.arrayBuffer()), url:URL.createObjectURL(b) }; }
      }
      throw new Error('this picture could not be made small enough');
    } finally { URL.revokeObjectURL(url); }
  }
  /** Put the photo on the chain once; a second try after a failure reuses it. → the fields of the listing */
  async function putPhoto(p){
    if(!p.txid){ const b=await _T.buildPhoto({ key:key(), jpeg:p.bytes, funding:await funding(photoFee(p)+3000) }); p.txid=await send('photo',b.tx); p.sha256=b.sha256; _photos.set(p.txid+p.sha256,p.url); }
    return { photosRef:'b://'+p.txid, photosRoot:p.sha256 };
  }
  const takePhoto=(files)=>run('Photo',async()=>{ const f=files?.[0]; if(!f) return; const p=await shrink(f); if(S.photo?.url&&!S.photo.txid) URL.revokeObjectURL(S.photo.url); S.photo=p; });
  const rephoto=(t,files)=>run('Photo',async()=>{
    const f=files?.[0]; if(!f) return; const p=await shrink(f), st=mustBeSure(await loadItem(t,true)); if(st.item.ownerAddr!==me()) throw new Error('this item is not yours');
    if(!await ask('Replace the photo?',`${st.item.title}\n\nTwo transactions, ${sat(photoFee(p)+100)} in fees. The photo is public and permanent: the old one stays on the chain too. Requests that are still waiting will have to be sent again.`,{ ok:'Publish photo' })) return;
    const ref=await putPhoto(p); await ownerStep(t,'Change the photo',null,()=>({ item:{ ...ref, ts:Date.now() } }));
  });
  /** Fill the pictures that are on the screen. */
  function showPhotos(){
    _seen?.disconnect(); _seen=null; const els=[..._box.querySelectorAll('[data-photo]')]; if(!els.length) return;
    const load=async(el)=>{ const [t,h]=el.dataset.photo.split(' '); if(!_photos.has(t+h)) _photos.set(t+h,(async()=>{ try{ await ready(); const b=_T.photoOf(viewOf({ txid:t, raw:await raw(t) }),h); return b?URL.createObjectURL(new Blob([b],{ type:'image/jpeg' })):''; }catch(_){ return null; } })().then(u=>{ if(u===null) _photos.delete(t+h); else _photos.set(t+h,u); return u; }));
      const u=await _photos.get(t+h); if(u) for(const x of _box?.querySelectorAll(`[data-photo="${t} ${h}"]`)||[]) x.outerHTML=photoImg(u); };
    if(!window.IntersectionObserver) return void els.forEach(load);
    _seen=new IntersectionObserver(l=>l.forEach(x=>{ if(x.isIntersecting){ _seen?.unobserve(x.target); load(x.target); } }),{ rootMargin:'300px' }); els.forEach(e=>_seen.observe(e));
  }

  /* ── owner: publish and manage ── */
  async function publish(){
    const v=(id)=>String($('rn-n-'+id)?.value||'').trim(), n=(id)=>Number(v(id));
    S.form=Object.fromEntries([...document.querySelectorAll('[id^="rn-n-"]')].map(e=>[e.id.slice(5),e.value]));
    const ccy=v('ccy')||'USD', minor=(x)=>ccy==='USD'?Math.round(x*100):Math.round(x), itemId=R().newItemId(), terms=v('terms'), tz=v('tz');
    const it={ itemId, ownerAddr:me(), ownerEciesPub:(await sealKey()).toPublicKey().toString(), title:v('title'), desc:v('desc'), category:v('cat'), geo:v('geo').toLowerCase(), tz, slotMin:1440, ccy, priceMinor:minor(n('price')), depositMinor:minor(n('deposit')),
      depositParts:n('parts')||1, upfrontBps:Math.round(n('upfront')*100), noShowHours:n('noshow'), disputeDays:n('dispute'), minSlots:n('min')||1, maxSlots:n('max')||30, arbiters:v('arb').split(/[\s,]+/).filter(Boolean), photosRoot:'', photosRef:S.photo?'':v('photo'), termsSha256:R().sha256Hex(terms),
      baseDay:R().isTz(tz)?R().dayOf(Date.now(),tz):0, bitmap:R().EMPTY_CAL, seq:0, ts:Date.now() };
    const NAME={ title:'name', geo:'area (pick it on the map)', arbiters:'arbiter (1–3 addresses, not your own)', priceMinor:'price', depositMinor:'deposit', upfrontBps:'prepayment (0–50 %)', tz:'time zone', noShowHours:'no-show hours (1–168)', disputeDays:'days for a dispute (1–60)', minSlots:'shortest and longest rental', photosRef:'photo link', termsSha256:'terms' };
    const bad=R().validate('RN_ITEM',it); if(!terms||terms.length>R().LIMITS.termsChars) bad.push('termsSha256'); if(it.photosRef&&!/^https:\/\//.test(it.photosRef)) bad.push('photosRef');
    if(bad.length) throw new Error('please check: '+[...new Set(bad)].map(x=>NAME[x]||x).join(', '));
    if(!await ask('Publish this item?',`${it.title}\n${price(it.priceMinor,ccy)} a day · deposit ${it.depositMinor?price(it.depositMinor,ccy):'none'}\nArea: ${it.geo} (about 5 km; the exact address is never published)\n\n${S.photo?'Three':'Two'} small transactions, about ${sat(300+photoFee(S.photo))} in fees. The listing${S.photo?' and its photo are':' is'} public and permanent; you can change the price or take it down later.`,{ ok:'Publish' })) return;
    const tag=anchor(R().anchors.item(itemId)), g=R().geoPrefixes(it.geo); if(S.photo) Object.assign(it,await putPhoto(S.photo)); const f=await funding(3000);
    const t1=await _T.buildRecord({ key:key(), type:'RN_TERMS', value:{ itemId, termsSha256:it.termsSha256, terms }, funding:f, anchorAddrs:[tag] });
    const anchorAddrs=[...new Set([anchor(R().anchors.items), tag, await bc().util.geoAnchor(g[0]), await bc().util.geoAnchor(g[1]), ...(await bc().util.tagAnchorOutputs?.(it.title+' '+it.desc,it.geo)||[])].filter(Boolean))];
    const t2=await _T.buildListing({ ownerKey:key(), stateKey:await childKey(R().itemStateScope(itemId)), item:it, funding:[changeCoin(t1)], anchorAddrs });
    await send('terms',t1); const txid=await send('listing',t2);
    keep(l=>l.items.push(txid)); S.form=S.photo=null; S.items[txid]=brief(await loadItem(txid,true)); toast('Published.'); go('i',txid);
  }
  async function ownerStep(txid, label, question, make){
    const st=mustBeSure(await loadItem(txid,true)), a=make(st); if(!a||question&&!await ask(label,question(st,a),{ ok:label })) return;
    const tx=await _T.buildOwnerStep({ ownerKey:key(), stateKey:await childKey(R().itemStateScope(st.item.itemId)), state:st, coin:await srcTx(st.coin), ...a, funding:await funding(1500), anchorAddrs:[anchor(R().anchors.items),anchor(R().anchors.item(st.item.itemId))] });
    await send(label,tx); S.items[txid]=brief(await loadItem(txid,true)); toast('Done: '+label+'.');
  }
  const daysArg=()=>({ fromDay:S.pick.from, days:S.pick.days });
  const block=(t,op)=>run('Calendar',()=>ownerStep(t,op==='block'?'Close these days':'Open these days',()=>`${range({ fromDay:S.pick.from, days:S.pick.days })}\n\nOne transaction, about 60 sat.`,s=>({ set:R().draftSet(s,op,daysArg()) })));
  const retire=(t)=>run('Take down',()=>ownerStep(t,'Take the item down',()=>'It disappears from the catalogue for good. Bookings already made stay valid: their escrows do not depend on the listing.',s=>({ set:R().draftSet(s,'retire') })));
  const reprice=(t)=>run('Price',async()=>{
    const s=await loadItem(t), usd=s.item.ccy==='USD', x=await ask('New price per day',`In ${usd?'dollars':s.item.ccy==='USDm'?'milli-cents':'sat'}. Bookings already made keep their price.`,{ input:usd?(s.item.priceMinor/100).toFixed(2):String(s.item.priceMinor), ok:'Next' });
    const m=Math.round(Number(x)*(usd?100:1)); if(x==null) return; if(!(m>=1)) throw new Error('that is not a price');
    await ownerStep(t,'Change the price',(_,a)=>price(a.item.priceMinor,s.item.ccy)+' a day. One transaction, about 100 sat.',()=>({ item:{ priceMinor:m, ts:Date.now() } }));
  });
  // a full year ahead must stay bookable: move the calendar's first day when it falls behind
  const roll=(t)=>run('Calendar',()=>ownerStep(t,'Extend the calendar',()=>'Drops past days so that people can book about a year ahead again. About 60 sat.',s=>{ const d=R().dayOf(Date.now(),s.item.tz); if(d<=s.baseDay) throw new Error('the calendar already starts today'); return { set:R().draftSet(s,'roll',{ baseDay:d }) }; }));

  /* ── renter: terms, request ── */
  async function terms(st){
    const h=st.item.termsSha256; if(S.terms[h]) return S.terms[h];
    for(let i=0;i<3;i++){ if(i) await pause(1500*i); for(const { r } of await recordsOf(anchor(R().anchors.item(st.item.itemId)),200)||[]) if(r.type==='RN_TERMS'&&r.termsSha256===h) return S.terms[h]=r.terms; }
    return null;
  }
  async function satsFor(it,days){
    const q=async(m,units)=>m?(await bc().pay.priceOf({ ccy:it.ccy, priceMinor:m },{ units })).sats:0;
    return { rent:await q(it.priceMinor,days), deposit:await q(it.depositMinor,1) };
  }
  const agreementText=(st,b,t,details)=>['RENTAL AGREEMENT','','Item: '+st.item.title+' ('+st.itemTxid+')','Owner: '+st.item.ownerAddr,'Renter: '+b.renterAddr,'Arbiter: '+b.arbiterAddr,'Days: '+range(b)+' ('+b.days+'), time zone '+st.item.tz,
    'Rent: '+b.rentSats+' sat, of which '+b.upfrontSats+' sat is a non-refundable prepayment','Deposit: '+b.depositSats+' sat in '+b.depositParts+' part(s)','','Renter’s details: '+(details||'—'),'','TERMS',t].join('\n');
  const book=(txid)=>run('Booking',async()=>{
    const st=mustBeSure(await loadItem(txid,true)), it=st.item; if(it.ownerAddr===me()) throw new Error('this is your own item');
    const arb=$('rn-arb')?.value||it.arbiters[0], details=$('rn-details')?.value||'', days=S.pick.days;
    const open=new Map(); for(const b of st.bookings) if(b.cancelled){ const e=await escrows(st,b,true); [b.rentEscrow,...b.depositEscrows].forEach((op,i)=>open.set(op,[e.rent,...e.deposit][i].open)); }
    const bad=R().bookingProblems(st,{ fromDay:S.pick.from, nowMs:Date.now() },op=>open.get(op)??null); if(bad.length) throw new Error(bad.join('; '));
    const t=await terms(st); if(!t) throw new Error('the owner’s terms could not be read, so there is nothing to agree to yet');
    const s=await satsFor(it,days), args={ renterAddr:me(), arbiterAddr:arb, fromDay:S.pick.from, days, rentSats:s.rent, depositSats:s.deposit };
    const draft=R().draftBooking(st,{ ...args, agreementSha256:'0'.repeat(64) }), text=agreementText(st,draft,t,details), salt=R().newSalt();
    const b={ ...draft, agreementSha256:R().agreementHash(text,salt) };
    if(!await ask('Send this booking request?',`${it.title}\n${range(b)} · ${days} day(s)\n\nRent            ${sat(b.rentSats)}\n  to the owner at once, not returned: ${sat(b.upfrontSats)}\n  in escrow until you get the item: ${sat(b.rentSats-b.upfrontSats)}\nDeposit in escrow ${sat(b.depositSats)}\nTotal           ${sat(b.rentSats+b.depositSats)} + about 1,500 sat in fees\n\nArbiter in a dispute: ${arb}\n\nYou sign first. No money moves until the owner accepts. Agreement:\n\n${text}`,{ ok:'Sign and send' })) return;
    const need=b.rentSats+b.depositSats+2500; let f=await funding(need);
    // the message, if it has to go on chain, needs money of its own — paid from the request's coin it would withdraw the request
    if(!await funding(3000,f.map(x=>x.op)).catch(()=>null)){ const t=await _T.buildSplit({ key:key(), funding:await funding(need+3500), sats:need }); await send('prepare coins',t); f=[{ sourceTransaction:t, sourceOutputIndex:0, op:t.id('hex')+'_0' }]; }
    const item=anchor(R().anchors.item(it.itemId));
    const q=await _T.buildRequest({ renterKey:key(), state:st, booking:b, coin:await srcTx(st.coin), funding:f, anchorAddrs:[anchor(R().anchors.items),item,it.ownerAddr,arb] });
    keep(l=>{ l.reqs.push({ id:b.bookingId, item:txid, title:it.title, fromDay:b.fromDay, days, total:b.rentSats+b.depositSats, coins:f.map(x=>x.op), at:Date.now() }); l.agr[b.bookingId]={ text, salt }; });
    const how=await message(txid,it.ownerAddr,it.ownerEciesPub,{ k:'req', p:_T.packRequest(st,q.rawHex), a:{ text, salt } });
    toast('Request sent ('+how+'). The owner accepts or declines it.'); go('bookings');
  });
  const withdraw=(id)=>run('Withdraw',async()=>{
    const r=L().reqs.find(x=>x.id===id); if(!r) return;
    const [t,v]=r.coins[0].split('_'), sp=await spentBy(t,v); if(sp?.resolved&&sp.spent){ keep(l=>{ l.reqs=l.reqs.filter(x=>x.id!==id); }); await loadMine(); toast('Already settled: the owner accepted it, or the coin was spent.'); return; }
    if(!await ask('Withdraw the request?','Your signed request stays valid until its coin moves, so this sends that coin back to yourself. About 20 sat.',{ ok:'Withdraw' })) return;
    await send('withdraw request',await _T.buildWithdraw({ renterKey:key(), coin:await srcTx(r.coins[0]) })); keep(l=>{ l.reqs=l.reqs.filter(x=>x.id!==id); });
  });

  /* ── owner: answer a request ── */
  const accept=(id)=>run('Accept',async()=>{
    const m=L().inbox.find(x=>x.id===id); if(!m) return; const st=mustBeSure(await loadItem(m.item,true)); if(st.item.ownerAddr!==me()) throw new Error('this item is not yours');
    const u=_T.unpackRequest(st,m.p), sources=Object.fromEntries(await Promise.all([...new Set(u.sourceIds)].map(async t=>[t,await raw(t)])));
    const c=_T.checkRequest({ state:st, rawHex:u.rawHex, sources }); if(!c.ok) throw new Error(c.issue);
    for(const [t,v] of m.p.i){ const sp=await spentBy(t,v); if(sp?.resolved&&sp.spent) throw new Error('the renter withdrew this request'); }
    const b=u.booking; if(Date.now()-b.ts>REQ_MS) throw new Error('this request is older than a day — its price is out of date; ask the renter for a new one'); if(!m.a||R().agreementHash(String(m.a.text),String(m.a.salt))!==b.agreementSha256) throw new Error('the agreement attached does not match the one that was signed');
    // the text is the renter's to write: compare it with the one this item and this booking make
    const own=await terms(st), det=String(m.a.text).split('\nRenter’s details: ')[1]?.split('\n\nTERMS\n')[0]; if(!own||agreementText(st,b,own,det)!==m.a.text) throw new Error('the agreement was changed by the renter — ask for a new request');
    const s=await satsFor(st.item,b.days), low=b.rentSats<s.rent*0.95||b.depositSats<s.deposit*0.95;
    if(!await ask('Accept this booking?',`${low?'⚠ The amounts are BELOW your price today: rent '+sat(s.rent)+', deposit '+sat(s.deposit)+'\n\n':''}${st.item.title}\n${range(b)} · ${b.days} day(s)\nRenter: ${b.renterAddr}\n\nYou get now: ${sat(b.upfrontSats)}\nIn escrow, yours at handover: ${sat(b.rentSats-b.upfrontSats)}\nDeposit in escrow: ${sat(b.depositSats)} in ${b.depositParts} part(s)\nArbiter: ${b.arbiterAddr}\n\n${m.a.text}`,{ ok:'Accept and sign' })) return;
    const tx=await _T.signBooking({ state:st, rawHex:u.rawHex, sources, stateKey:await childKey(R().itemStateScope(st.item.itemId)) }), txid=await send('booking',tx);
    keep(l=>{ l.inbox.find(x=>x.id===id).done='accepted'; l.bookings.push(txid); }); await loadItem(m.item,true);
    message(m.item,b.renterAddr,m.from,{ k:'booked', b:b.bookingId, txid }).catch(()=>{}); toast('Booked. Send the pickup address from the booking page.'); go('b',txid);
  });
  const decline=(id)=>run('Decline',async()=>{ const m=L().inbox.find(x=>x.id===id), b=m&&R().parse(m.p?.r); if(!b) return; keep(l=>{ l.inbox.find(x=>x.id===id).done='declined'; }); await message(m.item,b.renterAddr,m.from,{ k:'declined', b:b.bookingId }); toast('Declined.'); });

  /* ── a booking ── */
  async function findBooking(txid){
    await ready(); const v=_T.view(await raw(txid)), k=R().readToken(v.outputs[1]?.scriptHex); if(!k) throw new Error('that is not a rental booking');
    let st=await loadItem(k.itemTxid), b=st.bookings.find(x=>x.txid===txid); if(!b){ st=await loadItem(k.itemTxid,true); b=st.bookings.find(x=>x.txid===txid); } if(!b) throw new Error('the item’s history does not contain this booking'); return { st, b };
  }
  // the listing the booking was made under decides amounts and dates; both are in the booking itself
  async function closeEscrow(txid, ops, method, label, warn){
    const { st,b }=await findBooking(txid), e=await escrows(st,b,true), all=[[b.rentEscrow,'rent',e.rent],...b.depositEscrows.map((op,i)=>[op,'deposit',e.deposit[i]])];
    const todo=all.filter(([op,,x])=>ops.includes(op)&&x.open!==false); if(!todo.length) throw new Error('already settled'); if(todo.some(x=>x[2].open==null)) throw new Error('the chain could not be read just now — try again in a minute');
    const src=new Map(); let sum=0; for(const [op] of todo){ const c=await srcTx(op); src.set(op,c); sum+=c.sourceTransaction.outputs[c.sourceOutputIndex].satoshis; }
    if(!await ask(label,`${sat(sum)} to the ${method==='release'?'owner':'renter'} (${method==='release'?st.item.ownerAddr:b.renterAddr}).\n${warn?'\n'+warn+'\n':''}\nThis cannot be undone. Fees: about ${sat(320*todo.length)}, from your wallet.`,{ ok:label })) return false;
    let f=await funding(500*todo.length+500);
    for(const [op,kind] of todo){ const tx=await _T.buildEscrowSpend({ method, key:key(), escrow:src.get(op), params:_T.escrowParams(st,b,kind), funding:f }); await send(label,tx); f=[changeCoin(tx)]; delete S.esc[op]; }
    await escrows(st,b,true); return true;
  }
  const settle=(txid,op,method)=>run('Escrow',()=>closeEscrow(txid,[op],method,method==='release'?'Pay the owner':method==='refund'?'Return to the renter':'Take back',''));
  const received=(txid)=>run('Handover',async()=>{
    const { b }=await findBooking(txid), a=[...L().inbox].reverse().find(m=>m.k==='act'&&m.act?.bookingTxid===txid);
    if(!await closeEscrow(txid,[b.rentEscrow],'release','I have the item — pay the rent','Press this only when the item is in your hands.')) return;
    if(a) await countersign(a);
  });
  async function countersign(m){
    const { st,b }=await findBooking(m.act.bookingTxid), mine=_T.signAct(key(),m.act), full={ ...m.act, ownerPub:m.pub, ownerSig:m.sig, renterPub:mine.pub, renterSig:mine.sig };
    if(!_T.actOk(full,st.item.ownerAddr,b.renterAddr)) return toast('The owner’s handover note is not signed correctly; it was not published.');
    await send('handover act',await _T.buildRecord({ key:key(), type:'RN_ACT', value:full, funding:await funding(1500), anchorAddrs:[anchor(R().anchors.item(st.item.itemId))] }));
  }
  const writeAct=(txid,phase)=>run('Handover note',async()=>{
    const { st,b }=await findBooking(txid), pub=L().pubs[b.bookingId]; if(!pub) throw new Error('this device does not have the renter’s message key');
    const note=await ask(phase==='out'?'Condition at handover':'Condition at return','Describe the item: scratches, engine hours, what is included. Only its hash is published; the text goes to the renter sealed.',{ input:'', area:true, ok:'Sign and send' }); if(note==null) return;
    const act={ bookingTxid:txid, phase, photosRoot:'', noteSha256:R().sha256Hex(R().newSalt()+note), signedAt:Date.now() }, s=_T.signAct(key(),act);
    toast('Sent ('+await message(st.itemTxid,b.renterAddr,pub,{ k:'act', b:b.bookingId, act, note, ...s })+').');
  });
  const place=(txid)=>run('Pickup address',async()=>{
    const { st,b }=await findBooking(txid), pub=L().pubs[b.bookingId]; if(!pub) throw new Error('this device does not have the renter’s message key');
    const text=await ask('Pickup address and time','Sealed: only this renter can read it.',{ input:'', area:true, ok:'Send' }); if(!text) return;
    toast('Sent ('+await message(st.itemTxid,b.renterAddr,pub,{ k:'place', b:b.bookingId, text })+').');
  });
  const rate=(txid,stars)=>run('Review',async()=>{
    const { st,b }=await findBooking(txid); if(b.renterAddr!==me()) throw new Error('only the renter reviews'); const comment=await ask(`${stars} of 5 — say why`,'Public and permanent. One review per booking counts.',{ input:'', area:true, ok:'Publish review' }); if(comment==null) return;
    await send('review',await _T.buildRecord({ key:key(), type:'RN_RATE', value:{ itemTxid:st.itemTxid, bookingTxid:txid, raterAddr:me(), stars, comment:comment.slice(0,R().LIMITS.commentChars) }, funding:await funding(1500), anchorAddrs:[anchor(R().anchors.rates)] }));
    keep(l=>{ (l.rated=l.rated||[]).push(txid); }); toast('Review published.');
  });
  const cancel=(txid)=>run('Cancel',async()=>{
    const { st,b }=await findBooking(txid), e=await escrows(st,b,true), open=[b.rentEscrow,...b.depositEscrows].filter((_,i)=>[e.rent,...e.deposit][i].open!==false);
    if(open.length&&!await closeEscrow(txid,open,'refund','Return the money','The booking is cancelled after this. The prepayment stays with you unless you send it back yourself.')) return;
    await ownerStep(st.itemTxid,'Free the days',()=>range(b)+' become bookable again. About 60 sat.',s=>({ set:R().draftSet(s,'cancel',{ bookingId:b.bookingId }) }));
  });

  /** What this device and the index already know is shown first; the wallet's whole history (10+ s for a busy wallet) is read behind it. */
  async function loadMine(){
    if(!me()) return; const who=me(), show=()=>{ if(S.tab!=='new'&&S.tab!=='i') render(); }; S.scan=(S.scan||0)+1;
    try{
      await ready(); const l=L(), hist=bc().v2data.fetchHistoryWithData(who,{ zeroConf:true }).catch(()=>[]);
      const ids=new Set([...l.bookings,...Object.entries(S.bookings).filter(([,b])=>[b.renterAddr,b.ownerAddr,b.arbiterAddr].includes(who)).map(([t])=>t)]), items=new Set([...l.items,...Object.values(S.items).filter(i=>i.ownerAddr===who).map(i=>i.itemTxid)]);
      const pass=async()=>{
        if(bc().wallet?.getWif?.()) await Promise.all([...new Set([...items,...L().reqs.map(r=>r.item)])].map(t=>loadItem(t).then(()=>readInbox(t)).catch(()=>{})));
        else await Promise.all([...items].map(t=>loadItem(t).catch(()=>{})));
        const list=(await Promise.all([...ids].map(async t=>{ try{ const x=await findBooking(t); return { ...x, e:await escrows(x.st,x.b) }; }catch(_){ return null; } }))).filter(Boolean).sort((a,b)=>b.b.fromDay-a.b.fromDay);
        if(me()!==who) return; // the wallet was switched while reading
        S.mine={ list, items:[...items].map(t=>S.live[t]).filter(s=>s&&s.item.ownerAddr===who) }; keep(x=>{ const done=new Set(list.map(y=>y.b.bookingId)); x.reqs=x.reqs.filter(r=>!done.has(r.id)); }); show();
      };
      await pass(); const known=ids.size+items.size;
      for(const h of await hist){ const r=h.op_return||'', t=h.tx_hash||h.txid; if(r.startsWith('RN_BOOK|')) ids.add(t); else if(r.startsWith('RN_ITEM|')&&R().parse(r)?.seq===0) items.add(t); }
      if(me()===who&&ids.size+items.size>known) await pass();
    } finally { S.scan--; if(!S.scan) show(); }
  }

  /* ── views ── */
  const DUE={ handover_soon:'Handover is within a day', confirm_handover:'Got the item? Confirm it, and the owner is paid', rent_reclaimable:'The item was not handed over: you can take the rent back', return_soon:'The item is due back within a day', settle_deposit:'Return the deposit, or ask the arbiter, before this date', deposit_reclaimable:'You can take the deposit back now' };
  const role=(st,b)=>[b.renterAddr===me()&&'renter',st.item.ownerAddr===me()&&'owner',b.arbiterAddr===me()&&'arbiter'].filter(Boolean);
  const due=(st,b,e)=>R().reminders(st.item,b,openOf(e),Math.floor(Date.now()/1000)).filter(x=>role(st,b).includes(x.who)).map(x=>`<div class="rn-due${x.urgent?' rn-urg':''}">⏰ ${DUE[x.kind]} <span>${when(x.dueSec)}</span></div>`).join('');
  const photoImg=(u)=>`<img class="rn-ph" loading="lazy" referrerpolicy="no-referrer" alt="" src="${esc(u)}">`;
  const pickBtn=(label,call)=>`<label class="rn-b rn-file">${label}<input type="file" accept="image/*" onchange="${call}"></label>`;
  const photo=(i)=>{ const t=/^b:\/\/([0-9a-f]{64})$/.exec(i.photosRef||'')?.[1], u=t&&_photos.get(t+i.photosRoot); return u&&typeof u==='string'?photoImg(u):photoBox(i,t); };
  const photoBox=(i,t)=>/^https:\/\//.test(i.photosRef||'')?`<img class="rn-ph" loading="lazy" referrerpolicy="no-referrer" alt="" src="${esc(i.photosRef)}">`:`<div class="rn-ph rn-noph"${t&&/^[0-9a-f]{64}$/.test(i.photosRoot||'')?` data-photo="${t} ${esc(i.photosRoot)}"`:''}>${(CAT[i.category]||'📦').split(' ')[0]}</div>`;
  const card=(i)=>`<button class="rn-card" onclick="__v3rent.go('i',${jsq(i.itemTxid)})">${photo(i)}<b>${esc(i.title)}</b><span>${price(i.priceMinor,i.ccy)} / day</span><small>📍 ${far(i)||esc(i.geo)} · deposit ${i.depositMinor?price(i.depositMinor,i.ccy):'none'}${i.rating?` · ★ ${esc(i.rating.avg)} (${esc(i.rating.count)})`:''}</small></button>`;
  const dated=()=>[S.f.from,S.f.max,S.f.dep].filter(Boolean).length;
  const moreText=()=>'Dates, price, deposit'+(dated()?` (${dated()} set)`:'');
  function browse(){
    const opt=(v,t)=>`<option value="${v}"${S.f.sort===v?' selected':''}>${t}</option>`, num=(id,k,t)=>`<label>${t}<input class="rn-in" id="${id}" type="text" inputmode="decimal" placeholder="any" value="${esc(S.f[k])}" onchange="__v3rent.filter('${k}',this.value)"></label>`;
    return `<div class="rn-filters"><input class="rn-in" id="rn-f-q" type="search" enterkeyhint="search" placeholder="Tractor, drill, skis…" value="${esc(S.f.q)}" onchange="__v3rent.filter('q',this.value)">
      <select class="rn-in" id="rn-f-cat" aria-label="Category" onchange="__v3rent.filter('cat',this.value)"><option value="">All categories</option>${Object.entries(CAT).map(([k,t])=>`<option value="${k}"${S.f.cat===k?' selected':''}>${t}</option>`).join('')}</select>
      <select class="rn-in" id="rn-f-sort" aria-label="Order" onchange="__v3rent.filter('sort',this.value)">${opt('new','Newest first')}${opt('near','Nearest first')}${opt('cheap','Cheapest first')}</select>
      <button class="rn-b${S.near?' rn-on':''}" id="rn-near" aria-pressed="${!!S.near}" onclick="__v3rent.near()">📍 Near me</button>
      <button class="rn-b${S.mapOn?' rn-on':''}" onclick="__v3rent.map()">${S.mapOn?'Hide map':'🗺 Map'}</button></div>
      <details class="rn-more" ${(S.more??window.innerWidth>640)?'open':''} ontoggle="if(window.__v3rent)__v3rent._state.more=this.open"><summary id="rn-more">${moreText()}</summary><div class="rn-filters rn-f4"><label>Free from<input class="rn-in" type="date" id="rn-f-from" value="${esc(S.f.from)}" onchange="__v3rent.filter('from',this.value)"></label><label>Days<input class="rn-in" type="number" min="1" max="368" id="rn-f-days" value="${esc(S.f.days)}" onchange="__v3rent.filter('days',this.value)"></label>${num('rn-f-max','max','Up to $ a day')}${num('rn-f-dep','dep','Deposit up to $')}</div></details>
      ${S.mapOn?'<div id="rn-map" class="rn-map"></div>':''}<div id="rn-list">${listHtml()}</div>`;
  }
  function listHtml(){
    const all=shown(), v=S.mapOn&&S.view, list=v?all.filter(i=>inView(i,v)):all, some=Object.values(S.items).some(i=>i.status==='active');
    const note=v&&list.length<all.length?`<p class="rn-dim">${list.length} of ${all.length} in this part of the map <button class="rn-link rn-all" onclick="__v3rent.everywhere()">Show all ${all.length}</button></p>`:'';
    return `${S.status?`<p class="rn-dim">${esc(S.status)}</p>`:''}${note}<div class="rn-grid">${list.map(card).join('')}</div>${!all.length&&(some||!S.status)?`<div class="rn-empty"><p>${some?'Nothing matches these filters.':'Nothing is listed yet. Have a tool or a machine that stands idle?'}</p>${some?'<button class="rn-b" onclick="__v3rent.clear()">Clear filters</button> ':''}<button class="rn-b rn-pri" onclick="__v3rent.go('new')">List an item</button></div>`:''}`;
  }
  /** New filters or a moved map change the list and the pins; the map itself and the field being typed in stay as they are. */
  let _listed='';
  function relist(pins){
    const el=$('rn-list'); if(S.tab!=='browse'||!el) return;
    const h=listHtml(); if(h!==_listed){ el.innerHTML=_listed=h; showPhotos(); }
    if($('rn-more')) $('rn-more').textContent=moreText(); if(pins) setPins();
  }
  function setPins(){
    if(!_map) return; _map.setItems?.('items',shown().map(i=>({ id:i.itemTxid, txid:i.itemTxid, kind:'offer', cat:i.category, title:i.title, geo:i.geo, price:price(i.priceMinor,i.ccy), far:far(i) })));
    try{ _dot?.remove(); }catch(_){} _dot=null; if(S.near&&_map.map&&window.L?.circleMarker) _dot=window.L.circleMarker([S.near.lat,S.near.lon],{ radius:8, color:'#fff', weight:3, fillColor:'#2f81f7', fillOpacity:1 }).addTo(_map.map).bindTooltip('You, about');
  }
  /** The place is asked for only on a tap, rounded to about 1 km, kept in this tab's memory and written nowhere.
   *  Only an open map gives the area away: it remembers its last view on this device and loads that area's tiles. */
  let _asking=false;
  async function near(){
    if(S.near){ S.near=null; if(S.f.sort==='near') S.f.sort='new'; return render(); }
    if(_asking) return; _asking=true; if($('rn-near')) $('rn-near').textContent='📍 Looking…';
    try{
      const p=await new Promise((ok,no)=>navigator.geolocation?navigator.geolocation.getCurrentPosition(ok,no,{ enableHighAccuracy:false, timeout:15000, maximumAge:600000 }):no(new Error()));
      const r=(x)=>Math.round(x*100)/100; S.near={ lat:r(p.coords.latitude), lon:r(p.coords.longitude) }; S.f.sort='near';
      if(S.tab==='browse') render(); if(S.mapOn) _map?.setView?.([S.near.lat,S.near.lon],10);
    }catch(e){
      if(S.f.sort==='near') S.f.sort='new'; if(!S.mapOn){ S.mapOn=true; S.view=null; } if(S.tab==='browse') render();
      toast((e?.code===1?'The browser did not share your place.':'Your place could not be found.')+' Move the map to it instead: the list follows the map.');
    } finally { _asking=false; if($('rn-near')) $('rn-near').textContent='📍 Near me'; }
  }
  function calendar(st){
    const today=R().dayOf(Date.now(),st.item.tz), first=today-((today+3)%7), out=[]; // Monday first: day 0 was a Thursday
    for(let d=first;d<first+63;d++){ const past=d<today, taken=R().calGet(st.bitmap,st.baseDay,d)!==0, sel=d>=S.pick.from&&d<S.pick.from+S.pick.days, iso=R().dateOfDay(d);
      out.push(`<button class="rn-d${past?' past':taken?' taken':''}${sel?' sel':''}" ${past?'disabled':''} aria-label="${iso}${taken?', taken':', free'}" onclick="__v3rent.day(${d})">${iso.endsWith('-01')?`<i>${iso.slice(5,7)}</i>`:''}${Number(iso.slice(8))}</button>`); }
    return `<div class="rn-cal">${['Mo','Tu','We','Th','Fr','Sa','Su'].map(x=>`<em>${x}</em>`).join('')}${out.join('')}</div><div class="rn-row"><label>From <input class="rn-in" type="date" id="rn-from" value="${S.pick.from?R().dateOfDay(S.pick.from):''}" onchange="__v3rent.from(this.value)"></label><label>Days <input class="rn-in rn-num" id="rn-days" type="number" min="1" max="368" value="${S.pick.days}" onchange="__v3rent.days(this.value)"></label></div>`;
  }
  function itemView(){
    const known=S.items[S.item], st=S.live[S.item]||(known&&{ item:known, bitmap:known.bitmap, baseDay:known.baseDay, status:known.status, reason:known.reason, checked:true, preview:true }); if(!st) return `<p class="rn-dim">${esc(S.err||'Reading the item from the chain…')}</p>`;
    const i=st.item, own=i.ownerAddr===me(), ok=!st.preview&&S.pick.from&&R().calFree(st.bitmap,st.baseDay,S.pick.from,S.pick.days), t=S.terms[i.termsSha256];
    return `<button class="rn-link" onclick="__v3rent.go('browse')">← All items</button><div class="rn-two"><section>${photo(i)}<h2>${esc(i.title)}</h2><p>${esc(i.desc)}</p>
      <dl><dt>Price</dt><dd>${price(i.priceMinor,i.ccy)} a day, ${esc(i.minSlots)}–${esc(i.maxSlots)} days</dd><dt>Deposit</dt><dd>${i.depositMinor?price(i.depositMinor,i.ccy)+` in ${i.depositParts} part(s)`:'none'}</dd><dt>Prepayment</dt><dd>${i.upfrontBps/100}% of the rent, not returned</dd><dt>Area</dt><dd>${esc(i.geo)} (the address comes after booking)</dd><dt>Owner</dt><dd class="rn-mono">${esc(i.ownerAddr)}</dd></dl>
      <details><summary>How the money is protected</summary><p>The rent waits in an escrow until you confirm you have the item; if there is no handover you can take it back ${esc(i.noShowHours)} h after the first day starts. The deposit waits in its own escrow: the owner returns it, and if they stay silent you can take it back ${esc(i.disputeDays)} day(s) after the rental ends. In a dispute the arbiter you chose decides, part by part. Amounts are fixed in BSV when you book, so their dollar value moves with the rate.</p></details>
      <details${t?'':' open'}><summary>Owner’s terms</summary><div class="rn-pre">${t?esc(t):t===null?'The terms could not be read. Booking is not possible without them.':'Loading…'}</div></details></section>
      <section>${st.preview&&S.err?`<div class="rn-warn">${esc(S.err)}</div>`:''}${st.status!=='active'?`<div class="rn-warn">This item is ${st.status==='retired'?'taken down':'closed: its record chain is broken ('+esc(st.reason)+')'}.</div>`:`${st.checked?'':'<div class="rn-warn">The chain could not be fully read; the calendar may be behind.</div>'}${calendar(st)}
      ${st.preview?'<p class="rn-dim">Checking the calendar on the chain…</p>':own?`<h3>Your item</h3><div class="rn-row"><button class="rn-b" onclick="__v3rent.block(${jsq(S.item)},'block')">Close days</button><button class="rn-b" onclick="__v3rent.block(${jsq(S.item)},'unblock')">Open days</button><button class="rn-b" onclick="__v3rent.reprice(${jsq(S.item)})">Change price</button>${pickBtn('Change photo',`__v3rent.rephoto('${S.item}',this.files)`)}${R().dayOf(Date.now(),i.tz)-st.baseDay>30?`<button class="rn-b" onclick="__v3rent.roll(${jsq(S.item)})">Extend calendar</button>`:''}<button class="rn-b rn-red" onclick="__v3rent.retire(${jsq(S.item)})">Take down</button></div>`
      :`<label class="rn-f">Arbiter if you disagree<select class="rn-in" id="rn-arb">${i.arbiters.map(a=>`<option>${esc(a)}</option>`).join('')}</select></label><label class="rn-f">Your name and contact for the agreement (sealed to the owner)<textarea class="rn-in" id="rn-details" rows="2"></textarea></label><button class="rn-b rn-pri rn-wide" ${ok&&!S.busy?'':'disabled'} onclick="__v3rent.book(${jsq(S.item)})">${!S.pick.from?'Pick your days':ok?`Request ${S.pick.days} day(s) · ${price(i.priceMinor*S.pick.days,i.ccy)}`:'These days are taken'}</button>`}`}</section></div>`;
  }
  function bookingView(){
    const x=S.mine?.list.find(y=>y.b.txid===S.booking)||S.one; if(!x||x.b.txid!==S.booking) return `<p class="rn-dim">${esc(S.err||'Reading the booking from the chain…')}</p>`;
    const { st,b,e }=x, r=role(st,b), now=Date.now()/1000, own=r.includes('owner'), ren=r.includes('renter'), arb=r.includes('arbiter'), a=L().agr[b.bookingId], msgs=L().inbox.filter(m=>m.b===b.bookingId&&(m.k==='place'||m.k==='act'));
    const row=(name,op,s,sats,until)=>`<tr><td>${name}</td><td>${money(sats)}</td><td>${s.open===false?`→ ${esc(s.to||'settled')}`:s.open?`in escrow; renter can take it back from ${when(until)}`:s.open===null?'could not be read':'checking…'}</td><td>${s.open?[(ren||arb)&&`<button class="rn-b" onclick="__v3rent.settle(${jsq(b.txid)},${jsq(op)},'release')">Pay the owner</button>`,(own||arb)&&`<button class="rn-b" onclick="__v3rent.settle(${jsq(b.txid)},${jsq(op)},'refund')">Return to renter</button>`,now>=until+7200&&`<button class="rn-b" onclick="__v3rent.settle(${jsq(b.txid)},${jsq(op)},'reclaim')">${ren?'Take back':'Send back to renter'}</button>`].filter(Boolean).join(' '):''}</td></tr>`;
    const parts=R().splitDeposit(b.depositSats,b.depositParts), openDep=b.depositEscrows.filter((_,i)=>e.deposit[i].open);
    return `<button class="rn-link" onclick="__v3rent.go('bookings')">← My bookings</button><h2>${esc(st.item.title)}</h2><p>${range(b)} · you are the ${r.join(' and ')||'visitor'}${b.cancelled?' · <b>cancelled</b>':''}</p>${due(st,b,e)}
      ${msgs.map(m=>`<div class="rn-note"><b>${m.k==='place'?'Pickup':m.act?.phase==='in'?'Condition at return':'Condition at handover'}</b><div class="rn-pre">${esc(m.k==='place'?m.text:m.note)}</div></div>`).join('')}
      <div class="rn-row">${ren&&e.rent.open?`<button class="rn-b rn-pri" onclick="__v3rent.received(${jsq(b.txid)})">I have the item — pay the rent</button>`:''}${own?`<button class="rn-b" onclick="__v3rent.place(${jsq(b.txid)})">Send pickup address</button><button class="rn-b" onclick="__v3rent.act(${jsq(b.txid)},${jsq(e.rent.open===false?'in':'out')})">Write condition note</button>`:''}${own&&e.rent.open===false&&openDep.length?`<button class="rn-b rn-pri" onclick="__v3rent.returnAll(${jsq(b.txid)})">Returned in order — give back the deposit</button>`:''}${own&&!b.cancelled&&e.rent.open?`<button class="rn-b rn-red" onclick="__v3rent.cancel(${jsq(b.txid)})">Cancel and refund</button>`:''}</div>
      ${ren&&e.rent.to==='owner'&&!(L().rated||[]).includes(b.txid)?`<div>How was the item?</div><div class="rn-row rn-stars">${[1,2,3,4,5].map(n=>`<button class="rn-b" aria-label="${n} of 5" onclick="__v3rent.rate(${jsq(b.txid)},${n})">${n}★</button>`).join('')}</div>`:''}
      ${own&&e.rent.open?'<div class="rn-warn">Do not hand the item over until the rent below shows “→ owner”.</div>':''}
      <div class="rn-scroll"><table><tr><td>Prepayment</td><td>${money(b.upfrontSats)}</td><td>→ owner</td><td></td></tr>${row('Rent',b.rentEscrow,e.rent,b.rentSats-b.upfrontSats,b.rentUntil)}${b.depositEscrows.map((op,i)=>row('Deposit '+(i+1)+'/'+parts.length,op,e.deposit[i],parts[i],b.depositUntil)).join('')}</table></div>
      ${_rate?'<p class="rn-dim">Dollars are at today’s rate. The amounts are fixed in BSV.</p>':''}<p class="rn-dim">Damage? Agree how many deposit parts the owner keeps: the renter pays those to the owner, the owner returns the rest. If you cannot agree, send this page’s link to the arbiter <span class="rn-mono">${esc(b.arbiterAddr)}</span> before ${when(b.depositUntil)}.</p>${a?`<details><summary>Agreement (kept on this device)</summary><div class="rn-pre">${esc(a.text)}</div><p class="rn-dim">Hash ${esc(b.agreementSha256)}, salt ${esc(a.salt)}</p></details>`:''}<p class="rn-dim rn-mono">Booking ${esc(b.txid)}</p>`;
  }
  const line=({ st,b,e })=>`<button class="rn-line" onclick="__v3rent.go('b',${jsq(b.txid)})"><b>${esc(st.item.title)}</b><span>${range(b)} · ${role(st,b).join(', ')}${b.cancelled?' · cancelled':''}</span>${due(st,b,e)}</button>`;
  const SCAN='<p class="rn-dim">Checking the rest of your wallet’s history…</p>';
  function bookingsView(){
    if(!me()) return '<div class="rn-empty"><p>Connect a wallet to see your bookings.</p></div>'; if(!S.mine) return `<p class="rn-dim">${esc(S.err||'Reading your bookings from the chain…')}</p>`;
    const more=S.scan?SCAN:'', reqs=L().reqs, no=L().inbox.filter(m=>m.k==='declined').map(m=>m.b);
    return `${reqs.map(r=>`<div class="rn-line"><b>${esc(r.title)}</b><span>${range(r)} · ${sat(r.total)} · ${no.includes(r.id)?'declined by the owner':Date.now()-r.at>REQ_MS?'expired — withdraw it to be sure it can no longer be signed':'waiting for the owner'}</span><button class="rn-b" onclick="__v3rent.withdraw(${jsq(r.id)})">Withdraw</button></div>`).join('')}${S.mine.list.map(line).join('')}${more}${!more&&!reqs.length&&!S.mine.list.length?'<div class="rn-empty"><p>No bookings yet.</p><button class="rn-b rn-pri" onclick="__v3rent.go(\'browse\')">Find something to rent</button></div>':''}`;
  }
  function itemsView(){
    if(!me()) return '<div class="rn-empty"><p>Connect a wallet to list your items.</p></div>'; if(!S.mine) return `<p class="rn-dim">${esc(S.err||'Reading your items from the chain…')}</p>`;
    const ids=S.mine.items.map(s=>s.itemTxid), q=L().inbox.filter(m=>m.k==='req'&&!m.done&&ids.includes(m.item)).map(m=>({ m, b:R().parse(m.p?.r) })).filter(x=>x.b);
    return `<div class="rn-row rn-end"><button class="rn-b rn-pri" onclick="__v3rent.go('new')">List an item</button></div>${q.length?`<h3>Requests</h3>${q.map(({ m,b })=>`<div class="rn-line"><b>${esc(S.live[m.item].item.title)}</b><span>${range(b)} · rent ${sat(b.rentSats)} · deposit ${sat(b.depositSats)} · from ${trim(b.renterAddr)}${m.p.c!==S.live[m.item].coin?' · out of date, the calendar changed':''}</span><span class="rn-row"><button class="rn-b rn-pri" onclick="__v3rent.accept(${jsq(m.id)})">Review and accept</button><button class="rn-b" onclick="__v3rent.decline(${jsq(m.id)})">Decline</button></span></div>`).join('')}`:''}
      <h3>Items</h3>${S.mine.items.map(s=>`<button class="rn-line" onclick="__v3rent.go('i',${jsq(s.itemTxid)})"><b>${esc(s.item.title)}</b><span>${esc(s.status)} · ${price(s.item.priceMinor,s.item.ccy)} / day · ${s.bookings.filter(b=>!b.cancelled).length} booking(s)</span></button>`).join('')||(S.scan?'':'<p class="rn-dim">You have not listed anything.</p>')}${S.scan?SCAN:''}`;
  }
  function newView(){
    const D=R().DEFAULTS, v={ title:'', desc:'', cat:'tools', geo:'', tz:Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC', ccy:'USD', price:'', deposit:'', parts:D.depositParts, upfront:D.upfrontBps/100, noshow:D.noShowHours, dispute:D.disputeDays, min:1, max:30, arb:'', photo:'', terms:'Return the item clean and in the same condition. The renter pays for damage beyond normal wear.', ...S.form };
    const f=(id,label,attr='')=>`<label class="rn-f">${label}<input class="rn-in" id="rn-n-${id}" value="${esc(v[id])}" ${attr}></label>`, num='type="number" min="0"';
    return `<h2>List an item</h2><div class="rn-two"><section>${f('title','Name','maxlength="120"')}<label class="rn-f">Description<textarea class="rn-in" id="rn-n-desc" rows="3" maxlength="600">${esc(v.desc)}</textarea></label><label class="rn-f">Category<select class="rn-in" id="rn-n-cat">${Object.entries(CAT).map(([k,t])=>`<option value="${k}"${v.cat===k?' selected':''}>${t}</option>`).join('')}</select></label>
      <div class="rn-row"><label class="rn-f">Currency<select class="rn-in" id="rn-n-ccy"><option value="USD"${v.ccy==='USD'?' selected':''}>US dollars</option><option value="SAT"${v.ccy==='SAT'?' selected':''}>sat</option></select></label>${f('price','Price per day',num+' step="any"')}${f('deposit','Deposit (0 = none)',num+' step="any"')}</div>
      <label class="rn-f">Terms (public)<textarea class="rn-in" id="rn-n-terms" rows="5" maxlength="8000">${esc(v.terms)}</textarea></label><div class="rn-f">Photo (optional)${S.photo?photoImg(S.photo.url):''}<div class="rn-row">${pickBtn(S.photo?'Another photo':'📷 Add a photo','__v3rent.takePhoto(this.files)')}${S.photo?'<button class="rn-b" onclick="__v3rent.dropPhoto()">Remove</button>':''}</div><small>${S.photo?Math.ceil(S.photo.bytes.length/1024)+' KB, '+sat(photoFee(S.photo))+' in fees. ':''}It is made smaller, its location data is removed, and it is kept on the chain: public and permanent.</small></div></section>
      <section>${f('geo','Area — click the map. About 5 km is published, never the address','maxlength="5"')}<div id="rn-pick" class="rn-map"></div>${f('arb','Arbiter addresses, 1–3 — people both sides can trust with a dispute')}
      <details><summary>More settings</summary>${f('photo','Photo link instead of a photo (https)')}<div class="rn-row">${f('min','Shortest, days',num)}${f('max','Longest, days',num)}${f('parts','Deposit parts (1–4)',num+' max="4"')}${f('upfront','Prepayment, %',num+' max="50"')}${f('noshow','Rent can be taken back after, hours',num)}${f('dispute','Days to raise a dispute',num)}${f('tz','Time zone')}</div></details><button class="rn-b rn-pri rn-wide" onclick="__v3rent.publish()" ${S.busy?'disabled':''}>Review and publish</button></section></div>`;
  }
  const CSS=`.rn{max-width:1060px;margin:0 auto;padding:14px 16px 48px;font-size:14px;line-height:1.5}.rn h2{font-size:21px;margin:12px 0 6px}.rn h3{font-size:15px;margin:20px 0 8px}.rn-top{display:flex;gap:4px;flex-wrap:wrap;align-items:center;border-bottom:1px solid var(--c-border,#30363d);margin-bottom:14px}.rn-top button{background:none;border:0;border-bottom:2px solid transparent;color:var(--c-text2,#8b949e);padding:10px 12px;cursor:pointer;font:inherit}.rn-top button.on{color:var(--c-text,#e6edf3);border-color:var(--c-accent,#f7931a)}
    .rn-early{margin-left:auto;font-size:12px;color:#d29922}.rn-row{display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin:8px 0}.rn-end{justify-content:flex-end}.rn-in{background:var(--c-bg,#0d1117);color:var(--c-text,#e6edf3);border:1px solid var(--c-border2,#30363d);border-radius:7px;padding:8px 10px;font:inherit;max-width:100%;box-sizing:border-box}.rn-num{width:76px}.rn-filters>input{flex:1 1 180px}.rn-f{display:flex;flex-direction:column;gap:4px;margin:9px 0;color:var(--c-text2,#8b949e);font-size:13px;flex:1 1 130px}.rn-f .rn-in{width:100%}
    .rn-b{background:var(--c-bg2,#161b22);color:var(--c-text,#e6edf3);border:1px solid var(--c-border2,#30363d);border-radius:7px;padding:8px 13px;font:inherit;cursor:pointer}@media(hover:hover){.rn-b:hover{border-color:var(--c-accent,#f7931a)}}.rn-link.rn-all{color:var(--c-accent,#f7931a);text-decoration:underline;margin-left:6px}.rn-b:disabled{opacity:.5;cursor:default}.rn-pri{background:var(--c-accent,#f7931a);border-color:transparent;color:#111;font-weight:600}.rn-red{color:#f85149}.rn-wide{width:100%;margin-top:8px}.rn-link{background:none;border:0;color:var(--c-text2,#8b949e);cursor:pointer;padding:4px 0;font:inherit}
    .rn-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px}.rn-card,.rn-line{display:flex;flex-direction:column;gap:4px;text-align:left;background:var(--c-bg2,#161b22);color:inherit;border:1px solid var(--c-border,#30363d);border-radius:10px;padding:12px;font:inherit;cursor:pointer;min-width:0;overflow-wrap:anywhere}.rn-line{width:100%;margin:8px 0;box-sizing:border-box}div.rn-line{cursor:default;align-items:flex-start}.rn-line span,.rn-card small,.rn-dim{color:var(--c-text2,#8b949e)}.rn-ph{width:100%;height:150px;object-fit:cover;border-radius:8px;background:var(--c-bg,#0d1117)}.rn-file{display:inline-flex;align-items:center;position:relative;overflow:hidden;box-sizing:border-box}.rn-file input{position:absolute;inset:0;opacity:0;cursor:pointer;font-size:0}.rn-file:focus-within{outline:2px solid var(--c-accent,#f7931a)}.rn-filters{display:grid;grid-template-columns:2fr 1fr 1fr auto auto;gap:8px;align-items:end;margin:8px 0}.rn-f4{grid-template-columns:repeat(4,1fr)}.rn-filters label{display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--c-text2,#8b949e);min-width:0}.rn-filters .rn-in{width:100%;min-width:0;box-sizing:border-box;margin:0}.rn-on{border-color:var(--c-accent,#f7931a);color:var(--c-accent,#f7931a)}.rn-more>summary{cursor:pointer;color:var(--c-text2,#8b949e);font-size:13px}.rn-noph{display:grid;place-items:center;font-size:44px}
    .rn-two{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:26px}.rn-two>section{min-width:0}.rn dl{display:grid;grid-template-columns:auto 1fr;gap:4px 14px}.rn dt{color:var(--c-text2,#8b949e)}.rn dd{margin:0;overflow-wrap:anywhere}.rn details{margin:10px 0}.rn summary{cursor:pointer}.rn-pre{white-space:pre-wrap;overflow-wrap:anywhere}.rn-mono{font-family:ui-monospace,monospace;font-size:12px;overflow-wrap:anywhere}
    .rn-cal{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center}.rn-cal em{font-style:normal;font-size:11px;color:var(--c-text2,#8b949e)}.rn-d{position:relative;aspect-ratio:1.3;border:1px solid var(--c-border,#30363d);border-radius:6px;background:var(--c-bg2,#161b22);color:inherit;cursor:pointer;font:inherit}.rn-d i{position:absolute;top:0;left:4px;font-size:9px;color:var(--c-accent,#f7931a)}.rn-d.past{opacity:.3}.rn-d.taken{background:repeating-linear-gradient(45deg,transparent 0 5px,#f8514940 5px 9px);color:var(--c-text2,#8b949e)}.rn-d.sel{outline:2px solid var(--c-accent,#f7931a)}
    .rn-map{height:280px;border-radius:10px;overflow:hidden;margin:8px 0;isolation:isolate}.rn-warn,.rn-note,.rn-due{border:1px solid #d2992266;border-radius:8px;padding:9px 12px;margin:9px 0}.rn-note{border-color:var(--c-border2,#30363d)}.rn-urg{border-color:#f85149}.rn-scroll{overflow-x:auto}.rn table{border-collapse:collapse;width:100%}.rn td{border-top:1px solid var(--c-border,#30363d);padding:8px 10px 8px 0;vertical-align:middle}.rn-empty{text-align:center;padding:44px 10px;color:var(--c-text2,#8b949e)}
    .rn-modal{position:fixed;inset:0;background:#000a;display:grid;place-items:center;z-index:9999;padding:14px}.rn-dlg{background:var(--c-bg2,#161b22);color:var(--c-text,#e6edf3);border:1px solid var(--c-border2,#30363d);border-radius:12px;padding:18px;width:min(560px,100%);max-height:86vh;overflow:auto;box-sizing:border-box;font-size:14px;line-height:1.5}.rn-dlg h3{margin:0 0 10px}.rn-dlg .rn-in{width:100%;margin-top:10px}.rn-toast{position:fixed;bottom:22px;left:50%;transform:translateX(-50%);background:#1f2937;color:#fff;padding:10px 16px;border-radius:9px;z-index:10000;max-width:88vw}
    @media(max-width:640px){.rn{padding:4px 14px 96px;font-size:15px}.rn-top button{padding:12px 10px;min-height:44px}.rn-in{font-size:16px;min-height:44px}.rn-b,.rn-link{min-height:44px}.rn-filters{grid-template-columns:1fr 1fr}.rn-filters>input{grid-column:1/-1}
      .rn summary{padding:11px 0}.rn-more>summary{padding:14px 0;font-size:14px}.rn details{margin:0}.rn-noph{height:96px}.rn-two{gap:10px}.rn-d{aspect-ratio:1.08}.rn-stars{display:grid;grid-template-columns:repeat(5,1fr)}.rn-stars .rn-b{padding:8px 0}.rn-scroll tr{display:grid;grid-template-columns:1fr auto;padding:9px 0;border-top:1px solid var(--c-border,#30363d)}.rn-scroll td{border:0;padding:2px 0}.rn-scroll td:nth-child(n+3){grid-column:1/-1}.rn-scroll td:empty{display:none}.rn-toast{bottom:72px;width:max-content}}`;
  function render(){
    if(!_box) return; const T=S.tab, tab=(id,t,on)=>`<button class="${on?'on':''}" onclick="__v3rent.go('${id}')">${t}</button>`, n=L().inbox.filter(m=>m.k==='req'&&!m.done).length;
    if(T==='new'&&_box.querySelector('#rn-n-title')&&!S.form) S.form={}; if(T==='new') document.querySelectorAll('[id^="rn-n-"]').forEach(e=>{ S.form[e.id.slice(5)]=e.value; });
    const det=$('rn-details')?.value, arb=$('rn-arb')?.value; _map?.destroy?.(); _pick?.destroy?.(); _map=_pick=_dot=null; _listed='';
    _box.innerHTML=`<style>${CSS}</style><div class="rn"><nav class="rn-top">${tab('browse','Rent',T==='browse'||T==='i')}${tab('bookings','My bookings',T==='bookings'||T==='b')}${tab('items','My items'+(n?` (${n})`:''),T==='items'||T==='new')}<span class="rn-early">${S.busy?esc(S.busy)+'…':'Early access'}</span></nav>${({ browse, i:itemView, b:bookingView, bookings:bookingsView, items:itemsView, new:newView }[T]||browse)()}</div>`;
    if(det&&$('rn-details')) $('rn-details').value=det; if(arb&&$('rn-arb')) $('rn-arb').value=arb;
    showPhotos();
    const seen=localStorage.getItem('bc_v3_rental_map'), start={ viewportKey:'bc_v3_rental_map', center:[30,10], zoom:2 };
    const M=window.BitClawMapCore; if(!M?.createMapView||!window.L) return;
    if(T==='browse'&&S.mapOn&&$('rn-map')){ _map=M.createMapView($('rn-map'),{ ...start, grid:false, cluster:true, onViewport:({ bbox:b })=>{ S.view={ s:b.getSouth(), n:b.getNorth(), w:b.getWest(), e:b.getEast() }; relist(); }, layers:[{ id:'items', popup:i=>`<b>${esc(i.title)}</b><br>${esc(i.price)} / day${i.far?' · '+esc(i.far):''}<br><button onclick="__v3rent.go('i',${jsq(i.txid)})">Open</button>` }] }); setPins(); if(!seen) _map?.fitItems?.(); }
    if(T==='new'&&$('rn-pick')) _pick=M.createMapView($('rn-pick'),{ ...start, picker:{ precision:5, value:$('rn-n-geo').value, onChange:h=>{ $('rn-n-geo').value=h; } } });
  }
  async function go(tab,id,quiet){
    if(tab==='new'&&!S.form) S.form=null; S.tab=tab; S.err=''; if(tab==='i') S.item=id; if(tab==='b') S.booking=id;
    if(!quiet) _ctx?.setParams?.(tab==='browse'?[]:id?[tab,id]:[tab]); render();
    try{
      if(tab==='i'){ const st=await loadItem(id), today=R().dayOf(Date.now(),st.item.tz); if(S.pick.from<today) S.pick={ from:0, days:st.item.minSlots }; render(); if(!S.terms[st.item.termsSha256]){ S.terms[st.item.termsSha256]=await terms(st); render(); } }
      else if(tab==='b'){ await ready(); const x=await findBooking(id), seen=(op)=>S.esc[op]||{}; if(S.one?.b.txid!==id&&S.tab==='b'&&S.booking===id){ S.one={ ...x, e:{ rent:seen(x.b.rentEscrow), deposit:x.b.depositEscrows.map(seen) } }; render(); }
        if(bc().wallet?.getWif?.()) await readInbox(x.st.itemTxid); S.one={ ...x, e:await escrows(x.st,x.b,true) }; if(S.mine) S.mine.list=S.mine.list.map(y=>y.b.txid===id?S.one:y); render(); }
      else if(tab==='bookings'||tab==='items') await loadMine();
    }catch(e){ S.err=e?.message||String(e); console.warn('[rental]',e); render(); }
  }
  const after=(p,t)=>Promise.resolve(p).then(()=>{ poke(t||S.booking); if(S.tab==='b') go('b',t||S.booking,true); });
  const api={ go, book, withdraw, accept, decline, reprice, rephoto, takePhoto, dropPhoto(){ S.photo=null; render(); }, retire, roll, block, publish:()=>run('Publish',publish),
    settle:(t,op,m)=>after(settle(t,op,m),t), received:(t)=>after(received(t),t), cancel:(t)=>after(cancel(t),t), place, act:writeAct, rate,
    returnAll:(t)=>after(run('Deposit',async()=>{ const { st,b }=await findBooking(t); await escrows(st,b,true); await closeEscrow(t,b.depositEscrows,'refund','Return the deposit','To keep a part for damage, return the other parts one by one in the table instead.'); }),t),
    filter(k,v){ S.f[k]=v; if(k==='sort'&&v==='near'&&!S.near) return near(); relist(true); }, map(){ S.mapOn=!S.mapOn; S.view=null; render(); }, near,
    everywhere(){ _map?.fitItems?.(); }, clear(){ S.f={ q:'', cat:'', from:'', days:1, max:'', dep:'', sort:S.near?'near':'new' }; render(); },
    day(d){ const p=S.pick; if(p.from&&d>p.from&&p.days===1) p.days=d-p.from+1; else S.pick={ from:d, days:1 }; render(); }, from(v){ const d=R().dayOfDate(v); if(d!=null){ S.pick.from=d; render(); } }, days(v){ S.pick.days=Math.max(1,Math.min(368,Math.floor(Number(v))||1)); render(); },
    reload:()=>{ S.live={}; S.esc={}; loadCatalog(); }, _state:S };

  window.BitClawV2Modules=window.BitClawV2Modules||{};
  window.BitClawV2Modules['rental']={
    meta:{ title:'Rental', icon:'🚜', color:'#f59e0b', version:'0.11.0', deepLinks:{ base:'/rental', params:['i|b|bookings|items|new','txid?'], example:'/rental/bookings' } },
    mount(container,ctx){
      _box=container; _ctx=ctx||{}; _bcKeep=_ctx.bitclaw||_bcKeep; window.__v3rent=api;
      try{
        if(!R()||!window.bc_rental_tx_create){ container.innerHTML='<div style="padding:20px">Rental needs rental-core.js and rental-tx.js — reload the page.</div>'; return; }
        const ws=bc()?.ws; if(ws&&me()){ ws.sub(['addr:'+me()]); ws.onMsg(onWs); }
        const [a,b]=_ctx.params||[]; S.mine=null; loadRate();
        loadCatalog().then(()=>{ if(S.tab==='bookings'||S.tab==='items') loadMine().catch(()=>{}); });
        go((a==='i'||a==='b')&&TXID.test(b||'')?a:['bookings','items','new'].includes(a)?a:'browse',b,true);
      }catch(e){ container.innerHTML='<div style="padding:20px;color:#f85149">Rental error: '+esc(e.message)+'</div>'; }
    },
    unmount(){ _ticks.forEach(clearTimeout); _seen?.disconnect(); _seen=null; const ws=bc()?.ws; if(ws){ ws.offMsg(onWs); } _map?.destroy?.(); _pick?.destroy?.(); _map=_pick=_box=_ctx=null; if(window.__v3rent===api) delete window.__v3rent; },
  };
  // An agent may look, filter and fill the form; publishing, booking and every money button stay a person's click (send() refuses in an agent window too).
  window.BitClawV2Modules['rental'].mcpFields = {
    search: '#rn-f-q',
    filterCategory: '#rn-f-cat',
    freeFrom: '#rn-f-from',
    freeDays: '#rn-f-days',
    maxPricePerDay: '#rn-f-max',
    maxDeposit: '#rn-f-dep',
    sortBy: '#rn-f-sort',
    itemTitle: '#rn-n-title',
    itemDesc: '#rn-n-desc',
    itemCategory: '#rn-n-cat',
    itemCurrency: '#rn-n-ccy',
    itemPrice: '#rn-n-price',
    itemDeposit: '#rn-n-deposit',
    itemTerms: '#rn-n-terms',
    itemArea: '#rn-n-geo',
    itemArbiters: '#rn-n-arb',
  };
  window.BitClawV2Modules['rental'].mcpActions = {
    openBrowse: ['__v3rent.go', 'browse'],
    openBookings: ['__v3rent.go', 'bookings'],
    openItems: ['__v3rent.go', 'items'],
    openNewItem: ['__v3rent.go', 'new'],
    openItem: ['__v3rent.go', 'i'],
    openBooking: ['__v3rent.go', 'b'],
    reload: '__v3rent.reload',
  };
})();
