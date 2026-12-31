/* v3-contacts.js — Contacts & Groups management
 *
 * Local-first: stored in localStorage bc_v3_contacts / bc_v3_groups
 * On-chain sync: EK|pfId|v3_contacts|<encrypted> via bc.outbox (WIF mode)
 * Groups: named sets of addresses for bulk BT messages / EK_GRANT
 *
 * Tabs: Contacts | Groups | Import
 * Deep link: /v3/contacts/<BSVaddress> → view/add contact
 */
(function () {
  'use strict';

  const CONTACTS_KEY = 'bc_v3_contacts'; // [{addr,name,pfId,notes,logo,addedAt,updatedAt}]
  const GROUPS_KEY   = 'bc_v3_groups';   // [{id,name,desc,members:[addr],createdAt}]

  let _root=null, _bc=null, _ctx=null;
  let _tab    = 'contacts';
  let _detail = null;
  let _mode   = 'list'; // 'list'|'edit'|'new-group'|'view-group'
  let _dirtyChain = false;
  let _chainStatus = ''; // ''|'syncing'|'saved'|'error'

  const bc     = () => _bc || window.__v3?.bc;
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  const esc    = s => String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const myAddr = () => bc()?.identity?.getAddress?.() || bc()?.wallet?.getAddress?.() || '';
  // Scoped querySelector — never touches document directly
  const $      = id => _root?.querySelector('#'+id);

  // Native-popup sweep (same class of fix as BUG #33/#36 in taskboard.js):
  // alert()/confirm()/prompt() are blocking native dialogs, invisible to
  // browser-automation tooling and freezing the whole tab until dismissed.
  // Non-blocking DOM equivalents below, anchored inside #v3 so var(--c-*)
  // theme vars resolve (same fix as BUG #25) with a body fallback if #v3
  // isn't mounted yet. Styled to this module's own dark palette (see the
  // .v3ct-* CSS above: --c-bg2 #161b22 / --c-border #30363d / --c-text
  // #e6edf3 / --c-accent #58a6ff).
  function _toast(msg, ms) {
    try {
      let box = document.getElementById('v3ct-toast-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'v3ct-toast-box';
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
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:16px;line-height:1.5">${esc(msg)}</div>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="v3ct-confirm-cancel" class="v3ct-btn ghost">Cancel</button>
              <button id="v3ct-confirm-ok" class="v3ct-btn pri">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const cleanup = (val) => { overlay.remove(); resolve(val); };
        overlay.querySelector('#v3ct-confirm-ok').onclick = () => cleanup(true);
        overlay.querySelector('#v3ct-confirm-cancel').onclick = () => cleanup(false);
        overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(false); });
        const keyHandler = e => {
          if (e.key === 'Enter') { document.removeEventListener('keydown', keyHandler); cleanup(true); }
          if (e.key === 'Escape') { document.removeEventListener('keydown', keyHandler); cleanup(false); }
        };
        document.addEventListener('keydown', keyHandler);
        setTimeout(() => overlay.querySelector('#v3ct-confirm-ok')?.focus(), 0);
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
            <div style="font-size:13px;color:var(--c-text,#e6edf3);white-space:pre-wrap;margin-bottom:12px;line-height:1.5">${esc(msg)}</div>
            <input id="v3ct-prompt-input" class="v3ct-inp" style="width:100%;box-sizing:border-box;margin-bottom:14px"/>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button id="v3ct-prompt-cancel" class="v3ct-btn ghost">Cancel</button>
              <button id="v3ct-prompt-ok" class="v3ct-btn pri">OK</button>
            </div>
          </div>`;
        root.appendChild(overlay);
        const input = overlay.querySelector('#v3ct-prompt-input');
        input.value = def || '';
        input.focus(); input.select();
        const cleanup = (val) => { overlay.remove(); resolve(val); };
        overlay.querySelector('#v3ct-prompt-ok').onclick = () => cleanup(input.value);
        overlay.querySelector('#v3ct-prompt-cancel').onclick = () => cleanup(null);
        overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(null); });
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') cleanup(input.value);
          if (e.key === 'Escape') cleanup(null);
        });
      } catch { resolve(null); }
    });
  }

  /* ── Storage ─────────────────────────────────────────────────────────────── */
  function _loadContacts(){ try{return JSON.parse(localStorage.getItem(CONTACTS_KEY)||'[]');}catch{return[];} }
  function _saveContacts(l){ localStorage.setItem(CONTACTS_KEY,JSON.stringify(l)); }
  function _loadGroups()  { try{return JSON.parse(localStorage.getItem(GROUPS_KEY)||'[]');}catch{return[];} }
  function _saveGroups(l) { localStorage.setItem(GROUPS_KEY,JSON.stringify(l)); }

  function _upsertContact(patch){
    const list=_loadContacts();
    const idx=list.findIndex(c=>c.addr===patch.addr);
    if(idx>=0) list[idx]={...list[idx],...patch,updatedAt:Date.now()};
    else        list.push({addedAt:Date.now(),...patch});
    _saveContacts(list);
    _markDirty();
  }

  function _deleteContact(addr){
    _saveContacts(_loadContacts().filter(c=>c.addr!==addr));
    _markDirty();
  }

  function _markDirty(){ _dirtyChain=true; _renderChainBadge(); }

  /* ── Chain sync ─────────────────────────────────────────────────────────── */
  function _getPfId(){ return bc()?.profiles?.getActive?.()?.id || 'default'; }

  async function _publishToChain(){
    const b=bc();
    const wif=b?.wallet?.getWif?.() || null; // null if Yours Wallet → Sign-to-Derive
    const canCrypto = wif || b?.wallet?.isConnected?.();
    if(!canCrypto){ _toast('Connect wallet to sync contacts on-chain'); return; }

    _chainStatus='syncing'; _renderChainBadge();
    try{
      const pfId    =_getPfId();
      const contacts=_loadContacts();
      const groups  =_loadGroups();
      const payload =JSON.stringify({v:1,contacts,groups,ts:Date.now()});
      // encrypt() auto-detects: WIF key or Sign-to-Derive (Yours Wallet popup once/session)
      const encrypted=await b.crypto.encrypt(payload,wif,'v3_contacts');
      const record  =`EK|${pfId}|v3_contacts|${encrypted}`;
      const anchorKey=await b.v2keys.deriveChildKey(wif,`:pf_${pfId}:contacts`);

      await b.outbox.addDraft({
        label:  `Sync ${contacts.length} contact${contacts.length!==1?'s':''} to chain`,
        record,
        anchors:[anchorKey.address],
        source: 'contacts',
        meta:   {pfId, count:contacts.length},
      });

      _dirtyChain=false;
      _chainStatus='saved';
    }catch(e){
      console.warn('[contacts] publish failed:',e.message);
      _chainStatus='error';
    }
    _renderChainBadge();
    setTimeout(()=>{ if(_chainStatus!=='syncing'){_chainStatus='';_renderChainBadge();} },4000);
  }

  async function _loadFromChain(){
    const b=bc();
    const wif=b?.wallet?.getWif?.() || null;
    if(!wif && !b?.wallet?.isConnected?.()) return;
    _chainStatus='syncing'; _renderChainBadge();
    try{
      const pfId    =_getPfId();
      const anchorKey=await b.v2keys.deriveChildKey(wif,`:pf_${pfId}:contacts`);
      const history =await b.v2data.fetchHistory(anchorKey.address);
      if(!history?.length){_chainStatus='';_renderChainBadge();return;}

      // slice(-20).reverse() — NEWEST first. This loop `return`s on the first
      // record it can decrypt, and fetchHistory is ascending-by-height, so the
      // old slice(0,20) meant "restore the OLDEST contacts backup ever written
      // to this anchor and stop" — every later sync from another device was
      // ignored (docs/plans/anchor-scan-scaling-audit.md, class F3).
      for(const{tx_hash} of history.slice(-20).reverse()){
        try{
          const txObj=await b.v2data.fetchTx(tx_hash);
          const raw=b.v2data._decodeOpReturn(txObj);
          if(!raw)continue;
          // Split only first 3 pipes — payload may contain anything
          const i1=raw.indexOf('|'),i2=raw.indexOf('|',i1+1),i3=raw.indexOf('|',i2+1);
          if(raw.slice(0,i1)!=='EK')continue;
          if(raw.slice(i1+1,i2)!==pfId)continue;
          if(raw.slice(i2+1,i3)!=='v3_contacts')continue;
          const encPayload=raw.slice(i3+1);

          const decrypted=await b.crypto.decrypt(encPayload,wif,'v3_contacts');
          const data=JSON.parse(decrypted);
          if(data.v===1&&Array.isArray(data.contacts)){
            _saveContacts(_mergeContacts(_loadContacts(),data.contacts));
            if(Array.isArray(data.groups))
              _saveGroups(_mergeGroups(_loadGroups(),data.groups));
            _dirtyChain=false;
            _chainStatus='saved';
            _renderChainBadge();
            _renderBody();
            return;
          }
        }catch{continue;}
      }
      _chainStatus='';
    }catch(e){
      console.warn('[contacts] load from chain:',e.message);
      _chainStatus='';
    }
    _renderChainBadge();
  }

  function _mergeContacts(local,remote){
    const map=new Map();
    remote.forEach(c=>map.set(c.addr,c));
    local.forEach(c=>{
      const ex=map.get(c.addr);
      if(!ex||(c.updatedAt||c.addedAt||0)>=(ex.updatedAt||ex.addedAt||0)) map.set(c.addr,c);
    });
    return [...map.values()];
  }
  function _mergeGroups(local,remote){
    const map=new Map();
    remote.forEach(g=>map.set(g.id,g));
    local.forEach(g=>map.set(g.id,g));
    return [...map.values()];
  }

  function _renderChainBadge(){
    const el=$('v3ct-chain-badge');
    if(!el)return;
    const wif=bc()?.wallet?.getWif?.();
    const yoursConnected=!wif && bc()?.wallet?.isConnected?.();
    if(!wif && !yoursConnected){ el.style.display='none'; return; }
    el.style.display='flex';
    if(_chainStatus==='syncing'){
      el.innerHTML='<span style="color:#ffaa00;font-size:11px">⟳ syncing…</span>';
    }else if(_chainStatus==='saved'){
      el.innerHTML='<span style="color:#22c55e;font-size:11px">✓ saved on-chain</span>';
    }else if(_chainStatus==='error'){
      el.innerHTML='<span style="color:#ef4444;font-size:11px">⚠ sync failed — <button onclick="window.__v3ct?.publishToChain()" style="background:none;border:none;color:#ef4444;cursor:pointer;font-size:11px;text-decoration:underline">retry</button></span>';
    }else if(_dirtyChain){
      el.innerHTML='<button onclick="window.__v3ct?.publishToChain()" style="background:#0d2a0d;border:1px solid #22c55e66;color:#22c55e;padding:3px 10px;cursor:pointer;font-size:11px;border-radius:4px">🔗 Save to Chain</button>';
    }else{
      el.innerHTML='<span style="color:#444;font-size:11px">🔗 synced</span>';
    }
  }

  /* ── CSS ────────────────────────────────────────────────────────────────── */
  function _injectCSS(){
    if(document.getElementById('v3ct-css'))return;
    const s=document.createElement('style');s.id='v3ct-css';
    s.textContent=`
#v3ct{padding:16px;max-width:720px;margin:0 auto}
.v3ct-tabs{display:flex;border-bottom:1px solid var(--c-border,#21262d);margin-bottom:16px}
.v3ct-tab{padding:8px 18px;font-size:13px;cursor:pointer;border:none;background:transparent;color:var(--c-text2,#8b949e);border-bottom:2px solid transparent}
.v3ct-tab:hover{color:var(--c-text,#e6edf3)}
.v3ct-tab.on{color:var(--c-accent,#58a6ff);border-bottom-color:var(--c-accent,#58a6ff)}
.v3ct-list{display:flex;flex-direction:column;gap:8px}
.v3ct-card{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:9px;padding:12px 14px;display:flex;align-items:center;gap:10px;cursor:pointer;transition:border-color .15s}
.v3ct-card:hover{border-color:var(--c-accent,#58a6ff)}
.v3ct-avatar{width:40px;height:40px;border-radius:50%;background:var(--c-bg3,#0d1117);display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0;overflow:hidden}
.v3ct-avatar img{width:100%;height:100%;object-fit:cover;border-radius:50%}
.v3ct-info{flex:1;min-width:0}
.v3ct-name{font-size:13px;font-weight:700;color:var(--c-text,#e6edf3);margin-bottom:2px}
.v3ct-addr{font-size:10px;color:var(--c-text3,#6b7280);font-family:monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v3ct-notes{font-size:11px;color:var(--c-text2,#8b949e);margin-top:2px}
.v3ct-actions{display:flex;gap:5px;flex-shrink:0}
.v3ct-btn{padding:5px 11px;border-radius:6px;font-size:11px;font-weight:600;cursor:pointer;border:none}
.v3ct-btn.pri{background:var(--c-accent,#58a6ff);color:#000}
.v3ct-btn.sec{background:var(--c-bg3,#0d1117);color:var(--c-text,#e6edf3);border:1px solid var(--c-border,#30363d)}
.v3ct-btn.ghost{background:transparent;color:var(--c-text2,#8b949e);border:1px solid var(--c-border2,#21262d)}
.v3ct-btn.danger{background:var(--c-red,#ef4444);color:#fff}
.v3ct-empty{color:var(--c-text3,#6b7280);font-size:13px;padding:24px 0;text-align:center}
.v3ct-form{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:10px;padding:16px;max-width:480px}
.v3ct-field{display:flex;flex-direction:column;gap:4px;margin-bottom:12px}
.v3ct-label{font-size:12px;font-weight:600;color:var(--c-text2,#8b949e)}
.v3ct-inp{background:var(--c-bg3,#0d1117);border:1px solid var(--c-border,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:8px 11px;font-size:13px;outline:none;font-family:inherit}
.v3ct-inp:focus{border-color:var(--c-accent,#58a6ff)}
.v3ct-ta{resize:vertical;min-height:54px}
.v3ct-group-card{background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:9px;padding:14px 16px;cursor:pointer;transition:border-color .15s;margin-bottom:8px}
.v3ct-group-card:hover{border-color:var(--c-accent,#58a6ff)}
.v3ct-group-name{font-size:14px;font-weight:700;color:var(--c-text,#e6edf3);margin-bottom:4px}
.v3ct-group-meta{font-size:11px;color:var(--c-text3,#6b7280)}
.v3ct-badge{background:rgba(88,166,255,.12);color:var(--c-accent,#58a6ff);border-radius:99px;padding:2px 8px;font-size:10px;font-weight:700}
.v3ct-status{font-size:11px;margin-top:6px}
.v3ct-status.ok{color:var(--c-green,#22c55e)}
.v3ct-status.err{color:var(--c-red,#ef4444)}
.v3ct-member-chip{display:inline-flex;align-items:center;gap:4px;background:var(--c-bg3,#0d1117);border:1px solid var(--c-border,#30363d);border-radius:99px;padding:3px 10px;font-size:11px;color:var(--c-text2,#8b949e);margin:3px}
.v3ct-member-rm{cursor:pointer;color:var(--c-text3,#6b7280);font-size:12px;margin-left:2px}
.v3ct-member-rm:hover{color:var(--c-red,#ef4444)}
.v3ct-anchor-row{margin-bottom:12px;padding:8px 10px;background:var(--c-bg3,#0d1117);border:1px solid var(--c-border,#30363d);border-radius:6px;display:flex;flex-direction:column;gap:3px}
.v3ct-anchor-label{display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;color:var(--c-text,#e6edf3)}
.v3ct-anchor-label input[type=checkbox]{accent-color:var(--c-accent,#58a6ff);width:15px;height:15px;cursor:pointer}
.v3ct-anchor-hint{font-size:11px;color:var(--c-text3,#6b7280);padding-left:23px}
.v3ct-avatar-preview{display:flex;align-items:center;gap:10px;padding:8px;background:var(--c-bg3,#0d1117);border:1px solid var(--c-border,#30363d);border-radius:8px}
.v3ct-avatar-preview-img{width:48px;height:48px;border-radius:6px;border:1px solid var(--c-border,#30363d);object-fit:cover;image-rendering:pixelated}
.v3ct-avatar-preview-info{display:flex;flex-direction:column;gap:6px}
.v3ct-form-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:4px}
.v3ct-btn-publish{background:#22c55e;color:#000;border:none;padding:5px 11px;border-radius:6px;font-size:11px;font-weight:600;cursor:pointer}
.v3ct-btn-publish:hover{background:#16a34a}
@media(max-width:480px){
  .v3ct-form-actions{flex-direction:column;align-items:stretch}
  .v3ct-form-actions button,.v3ct-form-actions .v3ct-btn{width:100%;text-align:center;padding:9px 11px;font-size:13px}
}
`;
    document.head.appendChild(s);
  }

  /* ── Render ──────────────────────────────────────────────────────────────── */
  function _render(){
    if(!_root)return;
    _root.innerHTML=`<div id="v3ct">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
        <div class="v3ct-tabs" style="margin-bottom:0;border:none">
          <button class="v3ct-tab ${_tab==='contacts'?'on':''}" onclick="window.__v3ct?.tab('contacts')">👥 Contacts</button>
          <button class="v3ct-tab ${_tab==='groups'?'on':''}"   onclick="window.__v3ct?.tab('groups')">🗂 Groups</button>
          <button class="v3ct-tab ${_tab==='import'?'on':''}"   onclick="window.__v3ct?.tab('import')">🌐 Import</button>
        </div>
        <div id="v3ct-chain-badge" style="display:none;align-items:center;gap:6px;font-size:11px;padding-right:4px"></div>
      </div>
      <div style="border-bottom:1px solid var(--c-border,#21262d);margin-bottom:16px"></div>
      <div id="v3ct-body">${_renderTab()}</div>
    </div>`;
    _renderChainBadge();
  }

  function _renderTab(){
    if(_tab==='contacts') return _renderContacts();
    if(_tab==='groups')   return _renderGroups();
    if(_tab==='import')   return _renderImport();
    return '';
  }

  function _renderBody(){
    const body=$('v3ct-body');
    if(!body){_render();return;}
    body.innerHTML=_renderTab();
    _renderChainBadge(); // refresh badge after any re-render
  }

  /* ── Contacts tab ────────────────────────────────────────────────────────── */
  function _renderContacts(){
    if(_mode==='edit') return _renderEditContact(_detail);
    const contacts=_loadContacts();
    const cards=contacts.map(c=>{
      const avatar=c.logo?`<img src="${esc(c.logo)}" onerror="this.style.display='none'" alt=""/>` :'👤';
      return `<div class="v3ct-card" onclick="window.__v3ct?.viewContact(${jsq(c.addr)})">
        <div class="v3ct-avatar">${avatar}</div>
        <div class="v3ct-info">
          <div class="v3ct-name">${esc(c.name||'(unnamed)')}</div>
          <div class="v3ct-addr">${esc(c.addr)}</div>
          ${c.notes?`<div class="v3ct-notes">${esc(c.notes)}</div>`:''}
        </div>
        <div class="v3ct-actions" onclick="event.stopPropagation()">
          <button class="v3ct-btn pri"   onclick="window.__v3ct?.sendMsg(${jsq(c.addr)})">✉</button>
          <button class="v3ct-btn ghost" onclick="window.__v3ct?.editContact(${jsq(c.addr)})">✎</button>
          <button class="v3ct-btn danger" onclick="window.__v3ct?.removeContact(${jsq(c.addr)})">✕</button>
        </div>
      </div>`;
    }).join('');
    const hasWif = !!bc()?.wallet?.getWif?.();
    const dirty  = _dirtyChain;
    return `
      <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;align-items:center">
        <button class="v3ct-btn pri" onclick="window.__v3ct?.addContactPrompt()">+ Add Contact</button>
        ${contacts.length && hasWif ? `<button class="v3ct-btn sec" onclick="window.__v3ct?.publishToChain()" title="Publish all ${contacts.length} contacts to blockchain in one TX"
          style="${dirty?'border-color:#22c55e;color:#22c55e':''}">
          🔗 Publish all (${contacts.length})${dirty?' ●':''}
        </button>` : ''}
      </div>
      <div class="v3ct-list">${cards||'<div class="v3ct-empty">No contacts yet. Add manually or Import from public profiles.</div>'}</div>`;
  }

  function _renderEditContact(c){
    const isNew=!c?.addr;
    return `<div class="v3ct-form">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
        <button class="v3ct-btn ghost" onclick="window.__v3ct?.cancelEdit()">← Back</button>
        <span style="font-size:14px;font-weight:700;color:var(--c-text)">${isNew?'Add Contact':'Edit Contact'}</span>
      </div>
      <div class="v3ct-field">
        <label class="v3ct-label">BSV Address *</label>
        <input id="v3ct-edit-addr" class="v3ct-inp" value="${esc(c?.addr||'')}" placeholder="1..." ${!isNew?'readonly':''}/>
      </div>
      <div class="v3ct-field">
        <label class="v3ct-label">Name</label>
        <input id="v3ct-edit-name" class="v3ct-inp" value="${esc(c?.name||'')}" placeholder="Display name"/>
      </div>
      <div class="v3ct-field">
        <label class="v3ct-label">Profile ID (optional)</label>
        <input id="v3ct-edit-pfid" class="v3ct-inp" value="${esc(c?.pfId||'')}" placeholder="pf_abc123"/>
      </div>
      <div class="v3ct-field">
        <label class="v3ct-label">Notes</label>
        <textarea id="v3ct-edit-notes" class="v3ct-inp v3ct-ta" placeholder="How you know this person…">${esc(c?.notes||'')}</textarea>
      </div>
      <div class="v3ct-field">
        <label class="v3ct-label">Avatar / Logo</label>
        ${c?._avatarPreview||c?.logo?.startsWith?.('data:')
          ? `<div class="v3ct-avatar-preview">
               <img src="${esc(c._avatarPreview||c.logo)}" class="v3ct-avatar-preview-img" alt="avatar"/>
               <div class="v3ct-avatar-preview-info">
                 <span style="font-size:11px;color:var(--c-text2)">👁 From FaceBox</span>
                 <button class="v3ct-btn ghost" style="font-size:10px;padding:2px 8px" onclick="window.__v3ct?.clearAvatar()">× Remove</button>
               </div>
             </div>`
          : `<input id="v3ct-edit-logo" class="v3ct-inp" value="${esc(c?.logo||'')}" placeholder="https://… or leave empty"/>`
        }
      </div>
      ${(bc()?.wallet?.getWif?.() || bc()?.wallet?.isConnected?.()) ? `
      <div class="v3ct-anchor-row">
        <label class="v3ct-anchor-label">
          <input type="checkbox" id="v3ct-edit-anchor"/>
          <span>📍 Send 1 sat anchor to their address</span>
        </label>
        <span class="v3ct-anchor-hint">Marks this address on-chain — visible in their wallet history</span>
      </div>` : ''}
      <div class="v3ct-form-actions">
        <button class="v3ct-btn pri" onclick="window.__v3ct?.saveContact(false)">💾 Save</button>
        ${(bc()?.wallet?.getWif?.() || bc()?.wallet?.isConnected?.())
          ? `<button class="v3ct-btn-publish" onclick="window.__v3ct?.saveContact(true)"
               title="${bc()?.wallet?.getWif?.() ? 'Publish encrypted contact list to blockchain' : 'Sign-to-Derive: Yours Wallet will ask to sign once per session'}">
               🔗 Save + Broadcast${bc()?.wallet?.isConnected?.() && !bc()?.wallet?.getWif?.() ? ' 🔐' : ''}
             </button>`
          : ''
        }
        <button class="v3ct-btn ghost" onclick="window.__v3ct?.cancelEdit()">Cancel</button>
        <div id="v3ct-edit-status" class="v3ct-status"></div>
      </div>
    </div>`;
  }

  /* ── Groups tab ──────────────────────────────────────────────────────────── */
  function _renderGroups(){
    if(_mode==='new-group')  return _renderNewGroup();
    if(_mode==='view-group') return _renderGroupDetail(_detail);
    const groups=_loadGroups();
    const cards=groups.map(g=>`<div class="v3ct-group-card" onclick="window.__v3ct?.viewGroup(${jsq(g.id)})">
      <div class="v3ct-group-name">🗂 ${esc(g.name)}</div>
      <div class="v3ct-group-meta">
        <span class="v3ct-badge">${g.members?.length||0} members</span>
        ${g.desc?` · ${esc(g.desc)}`:''}
      </div>
    </div>`).join('');
    return `
      <div style="margin-bottom:14px">
        <button class="v3ct-btn pri" onclick="window.__v3ct?.newGroup()">+ Create Group</button>
      </div>
      ${cards||'<div class="v3ct-empty">No groups yet.</div>'}`;
  }

  function _renderNewGroup(){
    const contacts=_loadContacts();
    const checkboxes=contacts.map(c=>
      `<label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:4px 0">
        <input type="checkbox" class="v3ct-grp-member" value="${esc(c.addr)}" style="accent-color:var(--c-accent)"/>
        <span style="font-size:12px;color:var(--c-text)">${esc(c.name||c.addr.slice(0,16)+'…')}</span>
      </label>`).join('');
    return `<div class="v3ct-form">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
        <button class="v3ct-btn ghost" onclick="window.__v3ct?.cancelEdit()">← Back</button>
        <span style="font-size:14px;font-weight:700;color:var(--c-text)">New Group</span>
      </div>
      <div class="v3ct-field">
        <label class="v3ct-label">Group Name *</label>
        <input id="v3ct-grp-name" class="v3ct-inp" placeholder="Team Alpha, Clients…"/>
      </div>
      <div class="v3ct-field">
        <label class="v3ct-label">Description</label>
        <input id="v3ct-grp-desc" class="v3ct-inp" placeholder="Optional description"/>
      </div>
      ${contacts.length?`<div class="v3ct-field">
        <label class="v3ct-label">Members from Contacts</label>
        <div style="max-height:160px;overflow-y:auto;background:var(--c-bg3,#0d1117);border:1px solid var(--c-border);border-radius:6px;padding:8px">${checkboxes}</div>
      </div>`:'<div style="font-size:11px;color:var(--c-text3);margin-bottom:12px">Add contacts first to include them in a group.</div>'}
      <div style="display:flex;gap:8px;align-items:center">
        <button class="v3ct-btn pri" onclick="window.__v3ct?.saveGroup()">Create Group</button>
        <button class="v3ct-btn ghost" onclick="window.__v3ct?.cancelEdit()">Cancel</button>
        <div id="v3ct-grp-status" class="v3ct-status"></div>
      </div>
    </div>`;
  }

  function _renderGroupDetail(g){
    if(!g)return'';
    const contacts=_loadContacts();
    const chips=(g.members||[]).map(addr=>{
      const c=contacts.find(x=>x.addr===addr);
      return `<span class="v3ct-member-chip">${esc(c?.name||addr.slice(0,14)+'…')}<span class="v3ct-member-rm" onclick="window.__v3ct?.removeMember(${jsq(g.id)},${jsq(addr)})">✕</span></span>`;
    }).join('');
    const addOpts=contacts.filter(c=>!g.members?.includes(c.addr))
      .map(c=>`<option value="${esc(c.addr)}">${esc(c.name||c.addr.slice(0,18)+'…')}</option>`).join('');
    return `<div style="max-width:520px">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
        <button class="v3ct-btn ghost" onclick="window.__v3ct?.cancelEdit()">← Back</button>
        <span style="font-size:15px;font-weight:700;color:var(--c-text)">🗂 ${esc(g.name)}</span>
      </div>
      ${g.desc?`<div style="font-size:13px;color:var(--c-text2);margin-bottom:12px">${esc(g.desc)}</div>`:''}
      <div style="margin-bottom:12px">${chips||'<span style="font-size:12px;color:var(--c-text3)">No members yet</span>'}</div>
      ${addOpts?`<div style="display:flex;gap:6px;margin-bottom:12px">
        <select id="v3ct-grp-add-sel" class="v3ct-inp" style="flex:1">${addOpts}</select>
        <button class="v3ct-btn sec" onclick="window.__v3ct?.addMember(${jsq(g.id)})">Add</button>
      </div>`:''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        <button class="v3ct-btn pri"    onclick="window.__v3ct?.bulkMsg(${jsq(g.id)})">✉ Message All</button>
        <button class="v3ct-btn sec"    onclick="window.__v3ct?.bulkGrant(${jsq(g.id)})">🔓 EK Grant All</button>
        <button class="v3ct-btn danger" onclick="window.__v3ct?.deleteGroup(${jsq(g.id)})">Delete Group</button>
      </div>
    </div>`;
  }

  /* ── Import tab ──────────────────────────────────────────────────────────── */
  let _importProfiles=[], _importLoading=false;

  function _renderImport(){
    if(_importLoading)return`<div class="v3ct-empty">Loading public profiles… (up to 15s)</div>`;
    const cards=_importProfiles.map(p=>{
      const already=_loadContacts().find(c=>c.addr===p.addr);
      return `<div class="v3ct-card">
        <div class="v3ct-avatar">👤</div>
        <div class="v3ct-info">
          <div class="v3ct-name">${esc(p.name||'(unnamed)')}</div>
          <div class="v3ct-addr">${esc(p.addr||p.pfId||'')}</div>
          ${p.skills?`<div class="v3ct-notes">${esc(p.skills)}</div>`:''}
        </div>
        <div class="v3ct-actions">
          ${already
            ?`<span style="font-size:10px;color:var(--c-green,#22c55e)">✓ Saved</span>`
            :`<button class="v3ct-btn pri" onclick="window.__v3ct?.importContact(${jsq(JSON.stringify({addr:p.addr||p.pfId,name:p.name,logo:p.logo||'',pfId:p.pfId||'',notes:p.skills||''}))})" style="font-size:11px">+ Add</button>`}
        </div>
      </div>`;
    }).join('');
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <span style="font-size:12px;color:var(--c-text3)">Import from public profiles on chain</span>
        <button class="v3ct-btn ghost" style="font-size:11px;padding:4px 10px" onclick="window.__v3ct?.loadImport(true)">↻ Refresh</button>
      </div>
      <div class="v3ct-list">${cards||'<div class="v3ct-empty">Click Refresh to load public profiles.</div>'}</div>`;
  }

  /* ── API factory — recreated each mount() so re-entry always works ───────── */
  function _buildApi(){
    return {
      tab(t){ _tab=t;_mode='list';_detail=null;if(t==='import'&&!_importProfiles.length&&!_importLoading)this.loadImport(false);_renderBody(); },
      cancelEdit(){ _mode='list';_detail=null;_renderBody(); },

      addContactPrompt(){ _mode='edit';_detail={};_renderBody(); },
      editContact(addr){ const c=_loadContacts().find(x=>x.addr===addr);_mode='edit';_detail=c||{addr};_renderBody(); },
      viewContact(addr){ const c=_loadContacts().find(x=>x.addr===addr);_mode='edit';_detail=c||{addr};_renderBody(); },

      saveContact(publish=false){
        const st=s=>{const el=$('v3ct-edit-status');if(el){el.textContent=s;el.className='v3ct-status '+(s.startsWith('✓')?'ok':'err');}};
        const addr=($('v3ct-edit-addr')?.value||'').trim(); if(!addr){st('Address required');return;}
        const name =($('v3ct-edit-name')?.value||'').trim();
        const pfId =($('v3ct-edit-pfid')?.value||'').trim();
        const notes=($('v3ct-edit-notes')?.value||'').trim();
        // Logo: prefer FaceBox avatar (data URL), else manual URL input, else existing logo
        const logo = _detail?._avatarPreview
          || ($('v3ct-edit-logo')?.value||'').trim()
          || _detail?.logo || '';
        const sendAnchor = !!$('v3ct-edit-anchor')?.checked;
        _upsertContact({addr,name,pfId,notes,logo});

        // 1-sat anchor: works with WIF OR Yours Wallet
        if(sendAnchor){
          const b=bc();
          const myA=myAddr();
          const ts=Math.floor(Date.now()/1000);
          const msgId=Date.now().toString(36).toUpperCase();
          // Minimal BT record — 1 sat to their address, visible in their on-chain history
          const record=`BT|${msgId}|contact_anchor|${addr}|${myA||''}|${ts}`;
          b?.outbox?.addDraft({
            label: `📍 1 sat anchor → ${addr.slice(0,14)}…`,
            record,
            anchors:[addr],
            sats:0,
            source:'contacts',
            meta:{contactAddr:addr,action:'anchor'},
          });
        }

        if(publish && bc()?.wallet?.getWif?.()) {
          st('⟳ Publishing…');
          _publishToChain().then(()=>{ st('✓ Saved & published'); setTimeout(()=>{_mode='list';_detail=null;_renderBody();},900); }).catch(()=>{ st('✓ Saved (publish failed)'); setTimeout(()=>{_mode='list';_detail=null;_renderBody();},900); });
        } else {
          const msg = sendAnchor ? '✓ Saved · anchor queued' : '✓ Saved locally';
          st(msg); setTimeout(()=>{_mode='list';_detail=null;_renderBody();},700);
        }
      },

      clearAvatar(){
        if(_detail){ _detail._avatarPreview=null; _detail.logo=''; _renderBody(); }
      },

      async removeContact(addr){
        if(!(await _confirmAsync('Remove this contact?')))return;
        _deleteContact(addr); _renderBody();
      },

      importContact(jsonStr){
        try{const c=JSON.parse(jsonStr);_upsertContact(c);_renderBody();}catch{}
      },

      // Navigate to inbox with recipient pre-filled
      sendMsg(addr){
        if(_ctx?.navigate) _ctx.navigate('inbox',[addr]);
        else if(bc()?.ws?.send) bc().ws.send(addr,{type:'OPEN_COMPOSE'}).catch(()=>{});
      },

      newGroup(){ _mode='new-group';_detail=null;_renderBody(); },
      viewGroup(id){ const g=_loadGroups().find(x=>x.id===id);_mode='view-group';_detail=g;_renderBody(); },

      saveGroup(){
        const st=s=>{const el=$('v3ct-grp-status');if(el){el.textContent=s;el.className='v3ct-status '+(s.startsWith('✓')?'ok':'err');}};
        const name=($('v3ct-grp-name')?.value||'').trim(); if(!name){st('Name required');return;}
        const desc=($('v3ct-grp-desc')?.value||'').trim();
        const members=[...((_root?.querySelectorAll('.v3ct-grp-member:checked'))||[])].map(cb=>cb.value);
        const groups=_loadGroups();
        const id='grp_'+Date.now().toString(36);
        groups.push({id,name,desc,members,createdAt:Date.now()});
        _saveGroups(groups);
        _markDirty(); // FIX: mark dirty so groups sync to chain
        st('✓ Created');
        setTimeout(()=>{_mode='list';_detail=null;_renderBody();},700);
      },

      async deleteGroup(id){
        if(!(await _confirmAsync('Delete this group?')))return;
        _saveGroups(_loadGroups().filter(g=>g.id!==id));
        _markDirty(); // FIX
        _mode='list';_detail=null;_renderBody();
      },

      addMember(groupId){
        const addr=$('v3ct-grp-add-sel')?.value; if(!addr)return;
        const groups=_loadGroups();
        const g=groups.find(x=>x.id===groupId); if(!g)return;
        if(!g.members)g.members=[];
        if(!g.members.includes(addr))g.members.push(addr);
        _saveGroups(groups);
        _markDirty(); // FIX
        _detail=g;_renderBody();
      },

      removeMember(groupId,addr){
        const groups=_loadGroups();
        const g=groups.find(x=>x.id===groupId); if(!g)return;
        g.members=(g.members||[]).filter(a=>a!==addr);
        _saveGroups(groups);
        _markDirty(); // FIX
        _detail=g;_renderBody();
      },

      // FIX: actually queue BT drafts for each group member
      async bulkMsg(groupId){
        const g=_loadGroups().find(x=>x.id===groupId);
        if(!g||!g.members?.length){_toast('No members in this group');return;}
        // HONESTY FIX (2026-09-11): group sends have never had the Inbox's 🔒
        // option — every one of these goes on chain as PLAIN TEXT, and the
        // prompt used not to say so. Per-recipient ECIES would need one
        // eciesPub lookup per member (see inbox.js _getRecipientEciesPub);
        // until that exists, the person deserves to know before typing.
        const body=await _promptAsync(`Message to all ${g.members.length} members of "${g.name}".\n\n⚠️ Group messages are NOT encrypted — each one is written to the public blockchain as plain text. For a private message use Inbox → ✏️ (🔒 Encrypt).\n`,'');
        if(!body?.trim())return;
        const b=bc();
        const senderAddr=myAddr();
        const ts=Math.floor(Date.now()/1000);
        let queued=0;
        g.members.forEach(addr=>{
          const msgId=Date.now().toString(36).toUpperCase()+Math.random().toString(36).slice(2,5).toUpperCase();
          b?.outbox?.addDraft({
            label:`BT → ${addr.slice(0,12)}… (group: ${g.name})`,
            record:`BT|${msgId}|${body.trim()}|${addr}|${senderAddr}|${ts}`,
            anchors:[addr],
            source:'contacts',
            meta:{groupId,recipientAddr:addr},
          });
          queued++;
        });
        _toast(`✓ Queued ${queued} message${queued!==1?'s':''} in Outbox`);
      },

      // FIX: queue EK_GRANT records for each group member
      async bulkGrant(groupId){
        const g=_loadGroups().find(x=>x.id===groupId);
        if(!g||!g.members?.length){_toast('No members in this group');return;}
        const resourceId=await _promptAsync('Resource ID to grant access to\n(board ID, content ID, etc.):');
        if(!resourceId?.trim())return;
        const scope=await _promptAsync('Scope (e.g. "read", "write", "mm_board"):','read');
        if(!scope?.trim())return;
        const b=bc();
        const ownerAddr=myAddr();
        const expiry=Math.floor(Date.now()/1000)+365*24*3600; // 1 year
        let queued=0;
        g.members.forEach(addr=>{
          b?.outbox?.addDraft({
            label:`EK_GRANT → ${addr.slice(0,12)}… [${scope}]`,
            record:`EK_GRANT|${resourceId.trim()}|${scope.trim()}|${addr}|${expiry}|${scope.trim()}`,
            anchors:[addr,ownerAddr].filter(Boolean),
            source:'contacts',
            meta:{groupId,granteeAddr:addr,resourceId,scope},
          });
          queued++;
        });
        _toast(`✓ Queued ${queued} EK_GRANT record${queued!==1?'s':''} in Outbox`);
      },

      async loadImport(force){
        _importLoading=true;_renderBody();
        try{
          // Routed through bc.profiles' shared addr-index (docs/profile-redesign.md
          // §A2/§A7) instead of re-parsing PF| snapshots locally — one indexer
          // scan now serves Browse (profile module), Import (here) and every
          // chipHtml() lookup.
          const list = await bc()?.profiles?.searchProfiles?.('', { force: !!force }) || [];
          _importProfiles = list.map(p=>({addr:p.addr||p.address||'',name:p.name||'',skills:p.skills||'',logo:p.logo||'',pfId:p.pfId||''})).filter(p=>p.addr||p.pfId);
        }catch{_importProfiles=[];}
        _importLoading=false;_renderBody();
      },

      publishToChain(){ _publishToChain(); },
      loadFromChain() { _loadFromChain(); },
    };
  }

  /* ── Module entry ────────────────────────────────────────────────────────── */
  window.BitClawV2Modules=window.BitClawV2Modules||{};
  window.BitClawV2Modules['contacts']={
    meta:{
      title:'Contacts', icon:'👥', version:'1.1.0',
      deepLinks:{base:'/contacts',params:['BSVaddress'],example:'/contacts/1abc...'},
      soul:"# Contacts Soul — v3-contacts.js\n\n**Module:** `deploy/modules/v3-contacts.js`\n**ML manifest key:** `contacts`\n\n## Concept\n\nLocal-first contacts + on-chain EK-sync (AES-GCM). Supports WIF and Yours Wallet (Sign-to-Derive).\nGroups for batch BT broadcasts. Avatar from FaceBox (data URL).\n\n## localStorage\n\n| Key | Contents |\n|------|----------|\n| `bc_v3_contacts` | `[{addr,name,pfId,notes,logo,addedAt}]` |\n| `bc_v3_groups` | `[{id,name,members[],createdAt}]` |\n\n## On-chain sync\n\n```\nEK|pfId|v3_contacts|<aes_gcm_b64>\n→ anchor: deriveChildKey(wif, ':pf_<pfId>:contacts').address\n```\n\n## 1-sat anchor\n\nWhen creating a contact, there's an option to send 1 sat to their address — visible in their on-chain history.\n\n```\nBT|id|contact_anchor|contactAddr|myAddr|ts → anchors:[contactAddr]\n```\n\n## FaceBox → Contacts\n\n`ctx.navigate('contacts', [addr, avatarDataUrl])` — passes the address + a 48×48 PNG from the d3c canvas.\nStored in the `logo` field as `data:image/png;base64,...`.\n\n## Yours Wallet\n\nEK encryption via Sign-to-Derive: sign a dummy TX → r-component → AES key.\nSave + Broadcast works without a WIF.\n"
    },
    mount(container,ctx){
      _injectCSS();
      _root=container;_bc=ctx?.bitclaw;_ctx=ctx;
      _tab='contacts';_mode='list';_detail=null;
      _dirtyChain=false;_chainStatus='';

      // FIX: recreate __v3ct on every mount so re-entry always works
      window.__v3ct=_buildApi();

      const deepAddr   = Array.isArray(ctx?.params)?ctx.params[0]:null;
      const deepAvatar = Array.isArray(ctx?.params)?ctx.params[1]:null;
      if(deepAddr){_mode='edit';_detail={addr:deepAddr,_avatarPreview:deepAvatar||null};}
      _render();
      // Load from chain in background (WIF mode only, 1.5s delay)
      setTimeout(()=>{if(_root)_loadFromChain();},1500);
    },

    unmount(){
      _root=null;_bc=null;_ctx=null;
      // FIX: null the API methods but keep __v3ct object to avoid stale-click errors
      window.__v3ct=null;
    },

    meta:{
      title:'Contacts',icon:'👥',
      deepLinks:{base:'/contacts',params:['BSVaddress'],example:'/contacts/1abc...'},
    },
  };

  // round-7 MCP opt-in: drive the REAL Contacts module form/buttons (same
  // pattern as post-need/dns/social/taskboard — infra/mcp/ui-capabilities.mjs).
  // saveContact is pinned to publish=false: local save in this browser only.
  // Excluded on purpose: publishToChain / saveContact(true) (wallet-gated EK
  // sync) and the 1-sat anchor checkbox (sends money) — browser + user.
  window.BitClawV2Modules['contacts'].mcpFields = {
    addr: '#v3ct-edit-addr', name: '#v3ct-edit-name', pfId: '#v3ct-edit-pfid',
    notes: '#v3ct-edit-notes', logo: '#v3ct-edit-logo',
  };
  window.BitClawV2Modules['contacts'].mcpActions = {
    addContactPrompt: '__v3ct.addContactPrompt',
    saveContact: ['__v3ct.saveContact', false],
    cancelEdit: '__v3ct.cancelEdit',
  };
})();
