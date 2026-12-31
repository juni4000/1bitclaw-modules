// deploy/modules/vote-tools.js — voting up to ~1000 participants
// (docs/plans/workflow-voting-1000-plan.md Вариант A, §3.2/§3.3/§1.3.1).
// Standalone lazy module (new module checklist, CLAUDE.md § "Создание
// нового модуля") — reachable at /v3/vote-tools[/<voteId>]. Not wired into
// the sidebar/ML manifest yet (see docs/plans/vote-deploy-runbook.md) —
// register it the same way any third-party app registers (§ "App Discovery"
// in CLAUDE.md) or add it to shell.js's built-in list, either works.
//
// Two tabs:
//   🗳 Create Poll — commits a voter list (addresses for authMode:'sig', or
//     freshly generated secret tokens for authMode:'secret') as a Merkle
//     root, publishes VR|, and lists each voter's personal invite link
//     (this page's own URL + query params carrying their leaf value + proof).
//   ✅ Cast Vote — reads voteId/leaf/proof from the URL (or manual paste),
//     shows the poll's options (from a VR|'s sibling metadata, resolved via
//     bc.data.fetch('votes') worker-first / chain fallback), builds + signs
//     (authMode:'sig' only) a VT| record, and broadcasts it either via
//     bc.freepost.publish (no funded UTXO needed — §1.3.1's recommended
//     path, requires a WIF-mode wallet to sign but not to fund) or a normal
//     self-funded bc.outbox.addDraft.
//
// Anchor: fixed `#VOTES` (matches infra/indexer/transforms/votes.mjs — NOT
// a per-voteId tagAnchor, see that file's header for why).
//
// ⚠️ Honest MVP scope: fully anonymous "no wallet at all" voting is NOT
// implemented here — bc.freepost.publish itself requires a WIF-mode wallet
// to sign the envelope (it just doesn't need FUNDS), so a voter still needs
// to generate/import a throwaway WIF in this browser. That throwaway wallet
// is exactly what authMode:'secret' is for: its address never has to be the
// voter's real identity.
(function () {
  'use strict';
  let _ctx = null, _root = null;
  window.BitClawV2Modules = window.BitClawV2Modules || {};

  // ── inline Merkle port (browser twin of infra/lib/vote-merkle.mjs — same
  // "byte-for-byte parity, separately implemented" discipline as anchors.mjs/
  // freepost.mjs's Node/browser pairs; this file has no build step / ESM
  // import access to the Node lib) ──────────────────────────────────────────
  function _cleanHex(v) { return String(v || '').replace(/^0x/i, '').replace(/[^0-9a-f]/gi, '').toLowerCase(); }
  async function _sha256Hex(str) {
    const enc = new TextEncoder().encode(String(str));
    const d = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('');
  }
  async function _sha256HexPair(l, r) {
    const bytes = Uint8Array.from((_cleanHex(l) + _cleanHex(r)).match(/../g).map(h => parseInt(h, 16)));
    const d = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('');
  }
  async function _leafHash(value) { return _sha256Hex(String(value)); }
  async function _buildTree(leaves) {
    const levels = [leaves.map(_cleanHex)];
    let cur = levels[0];
    while (cur.length > 1) {
      const next = [];
      for (let i = 0; i < cur.length; i += 2) {
        const left = cur[i], right = i + 1 < cur.length ? cur[i + 1] : cur[i];
        next.push(await _sha256HexPair(left, right));
      }
      levels.push(next); cur = next;
    }
    return { root: cur[0], levels };
  }
  function _buildProof(levels, index) {
    let idx = index;
    const proof = [];
    for (let d = 0; d < levels.length - 1; d++) {
      const level = levels[d];
      const isRight = idx % 2 === 1;
      const sibIdx = isRight ? idx - 1 : idx + 1;
      const sibHash = sibIdx < level.length ? level[sibIdx] : level[idx];
      proof.push({ hash: sibHash, right: !isRight });
      idx = Math.floor(idx / 2);
    }
    return proof;
  }
  async function _rootFromProof(leafHex, proof) {
    let running = _cleanHex(leafHex);
    for (const step of (proof || [])) {
      running = step.right ? await _sha256HexPair(running, step.hash) : await _sha256HexPair(step.hash, running);
    }
    return running;
  }
  async function _verifyProof(value, proof, rootHex) {
    try { return (await _rootFromProof(await _leafHash(value), proof)) === _cleanHex(rootHex); }
    catch { return false; }
  }
  async function _commitList(values) {
    const leaves = [];
    for (const v of values) leaves.push(await _leafHash(v));
    const { root, levels } = await _buildTree(leaves);
    return { root, count: values.length, proofs: values.map((value, index) => ({ value, index, proof: _buildProof(levels, index) })) };
  }
  const _proofToB64 = (p) => btoa(unescape(encodeURIComponent(JSON.stringify(p || []))));
  const _proofFromB64 = (b64) => { try { return JSON.parse(decodeURIComponent(escape(atob(b64)))); } catch { return null; } };

  function _randToken(bytes = 16) {
    const arr = crypto.getRandomValues(new Uint8Array(bytes));
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  }
  function _uuidLike() { return _randToken(8); }

  function _esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  async function _sigMsg(voteId, choiceIdx, ts) { return `BCVOTE1|${voteId}|${choiceIdx}|${ts}`; }

  // Browser twin of infra/lib/share-snapshot.mjs parseSnapshotLeafValue —
  // same "byte-for-byte parity, separately implemented" pairing as the Merkle
  // port above. A weighted poll's leaf pre-image is `<address>:<weight>`, so
  // the weight is committed by the tree and there is no weight field on VT|
  // that could disagree with it. Splits at the LAST ':' and refuses anything
  // that is not a positive integer weight: a leaf that does not parse is
  // malformed, never "assume 1".
  function _parseWeightedLeaf(leafVal) {
    const str = String(leafVal || '');
    const i = str.lastIndexOf(':');
    if (i <= 0 || i === str.length - 1) return null;
    const addr = str.slice(0, i), w = str.slice(i + 1);
    if (!/^[1-9][0-9]{0,18}$/.test(w)) return null;
    if (!/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(addr)) return null;
    return { addr, weight: Number(w) };
  }

  function mount(container, ctx) {
    _root = container; _ctx = ctx;
    const bc = ctx.bitclaw;
    const [voteIdParam, leafParam] = ctx.params || [];
    const url = new URL(location.href);
    const qsVoteId = voteIdParam || url.searchParams.get('vote') || '';
    const qsLeaf = leafParam || url.searchParams.get('leaf') || '';
    const qsProofB64 = url.searchParams.get('proof') || '';

    container.innerHTML = `
      <div style="max-width:820px;margin:0 auto;padding:16px;font-family:inherit">
        <h2>🗳 Vote Tools</h2>
        <div style="display:flex;gap:8px;margin-bottom:16px">
          <button id="vt-tab-create" class="vt-tab">🗳 Create Poll</button>
          <button id="vt-tab-cast" class="vt-tab">✅ Cast Vote</button>
        </div>
        <div id="vt-body"></div>
      </div>
      <style>
        .vt-tab{padding:8px 14px;border-radius:6px;border:1px solid var(--c-border,#333);background:var(--c-bg2,#1a1a1a);cursor:pointer}
        .vt-tab.active{background:var(--c-accent,#3b82f6);color:#fff}
        .vt-field{margin:10px 0}
        .vt-field label{display:block;margin-bottom:4px;font-weight:600}
        .vt-field textarea,.vt-field input,.vt-field select{width:100%;padding:6px;border-radius:4px;border:1px solid var(--c-border,#333);background:var(--c-bg,#111);color:inherit;box-sizing:border-box}
        .vt-row{display:flex;gap:8px;align-items:center;padding:4px 0;border-bottom:1px solid var(--c-border,#222);font-size:12px}
        .vt-row code{word-break:break-all}
        .vt-btn{padding:8px 14px;border-radius:6px;border:none;background:var(--c-accent,#3b82f6);color:#fff;cursor:pointer}
      </style>`;

    const body = container.querySelector('#vt-body');
    const setActive = (tab) => {
      container.querySelectorAll('.vt-tab').forEach(b => b.classList.remove('active'));
      container.querySelector('#vt-tab-' + tab).classList.add('active');
    };
    container.querySelector('#vt-tab-create').onclick = () => { setActive('create'); renderCreate(body, bc); };
    container.querySelector('#vt-tab-cast').onclick = () => { setActive('cast'); renderCast(body, bc, qsVoteId, qsLeaf, qsProofB64); };

    if (qsVoteId) { setActive('cast'); renderCast(body, bc, qsVoteId, qsLeaf, qsProofB64); }
    else { setActive('create'); renderCreate(body, bc); }
  }

  function renderCreate(body, bc) {
    body.innerHTML = `
      <div class="vt-field">
        <label>Poll ID (short slug, no "|")</label>
        <input id="vt-c-id" value="poll-${_uuidLike()}">
      </div>
      <div class="vt-field">
        <label>Options (one "key:label" per line)</label>
        <textarea id="vt-c-opts" rows="3">approve:Approve\nreject:Reject</textarea>
      </div>
      <div class="vt-field">
        <label>Auth mode</label>
        <select id="vt-c-auth">
          <option value="secret">secret — anonymous token per voter (organizer knows tokens)</option>
          <option value="sig">sig — voter's own address, ECDSA-signed (not anonymous, unforgeable even by organizer)</option>
          <option value="weighted">weighted — one line per holder: "address units". Votes count by shareholding</option>
        </select>
      </div>
      <div class="vt-field" id="vt-c-list-wrap">
        <label id="vt-c-list-label">Voter count (secret tokens auto-generated)</label>
        <input id="vt-c-list" value="10">
      </div>
      <div class="vt-field">
        <label>Voting window</label>
        Start: <input id="vt-c-start" type="datetime-local"> &nbsp; End: <input id="vt-c-end" type="datetime-local">
      </div>
      <button class="vt-btn" id="vt-c-go">Commit list + publish VR|</button>
      <div id="vt-c-out" style="margin-top:16px"></div>`;

    const authSel = body.querySelector('#vt-c-auth');
    const listLabel = body.querySelector('#vt-c-list-label');
    // Every branch below re-queries #vt-c-list instead of holding a reference
    // to it. A captured one goes STALE the first time a branch replaces the
    // element via outerHTML, and setting outerHTML on the detached original
    // then does nothing — which is why switching sig → secret → sig used to
    // leave the wrong input in place (pre-existing, found while adding the
    // weighted mode).
    authSel.onchange = () => {
      if (authSel.value === 'sig') {
        listLabel.textContent = 'Voter addresses (one per line)';
        body.querySelector('#vt-c-list').outerHTML = `<textarea id="vt-c-list" rows="6" placeholder="1Address1...\n1Address2..."></textarea>`;
      } else if (authSel.value === 'weighted') {
        listLabel.textContent = 'Holders — one "address units" per line (same shape as the Policy Vault allowlist)';
        body.querySelector('#vt-c-list').outerHTML = `<textarea id="vt-c-list" rows="6" placeholder="1Address1 4000\n1Address2 4000\n1Address3 2000"></textarea>`;
      } else {
        listLabel.textContent = 'Voter count (secret tokens auto-generated)';
        body.querySelector('#vt-c-list').outerHTML = `<input id="vt-c-list" value="10">`;
      }
    };

    const now = new Date();
    const in7d = new Date(now.getTime() + 7 * 86400000);
    body.querySelector('#vt-c-start').value = now.toISOString().slice(0, 16);
    body.querySelector('#vt-c-end').value = in7d.toISOString().slice(0, 16);

    body.querySelector('#vt-c-go').onclick = async () => {
      const out = body.querySelector('#vt-c-out');
      try {
        const voteId = body.querySelector('#vt-c-id').value.trim().replace(/\|/g, '-');
        if (!voteId) throw new Error('Poll ID required');
        const options = body.querySelector('#vt-c-opts').value.split('\n').map(l => l.trim()).filter(Boolean)
          .map(l => { const [key, ...rest] = l.split(':'); return { key: key.trim(), label: rest.join(':').trim() || key.trim() }; });
        if (!options.length) throw new Error('At least one option required');
        const mode = authSel.value;
        // `weighted` is a UI mode, not a wire authMode: on chain it is
        // authMode:'sig' plus the two additive VR| fields. A weighted poll
        // under 'secret' would be decided by whoever overwrites a cast last
        // (see transforms/votes.mjs's griefing caveat), so the indexer refuses
        // that combination outright and this page never offers it.
        const authMode = mode === 'weighted' ? 'sig' : mode;
        let values, totalWeight = 0;
        if (mode === 'weighted') {
          const rows = body.querySelector('#vt-c-list').value.split('\n').map(l => l.trim()).filter(Boolean)
            .map((line, i) => {
              const parts = line.split(/[\s,:]+/).filter(Boolean);
              const addr = parts[0] || '', units = Math.floor(Number(parts[1]));
              if (!/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(addr)) throw new Error(`Line ${i + 1}: "${addr}" is not a valid BSV address`);
              if (!Number.isFinite(units) || units <= 0) throw new Error(`Line ${i + 1} (${addr.slice(0, 10)}…): units must be a positive whole number — a zero-weight holder cannot vote, so leave them out`);
              return { addr, units };
            });
          const dup = rows.map(r => r.addr).find((a, i, arr) => arr.indexOf(a) !== i);
          if (dup) throw new Error(`${dup} appears twice — a holder gets one line, or their weight is counted twice`);
          // Sorted by address so the root does not depend on typing order —
          // the same determinism rule infra/lib/share-snapshot.mjs holds.
          rows.sort((a, b) => (a.addr < b.addr ? -1 : a.addr > b.addr ? 1 : 0));
          totalWeight = rows.reduce((acc, r) => acc + r.units, 0);
          values = rows.map(r => `${r.addr}:${r.units}`);
        } else if (authMode === 'sig') {
          values = body.querySelector('#vt-c-list').value.split('\n').map(l => l.trim()).filter(Boolean);
          if (values.some(a => !/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a))) throw new Error('One or more entries is not a valid BSV address');
        } else {
          const n = Math.max(1, parseInt(body.querySelector('#vt-c-list').value, 10) || 0);
          values = Array.from({ length: n }, () => _randToken());
        }
        if (!values.length) throw new Error('Voter list is empty');
        out.innerHTML = 'Building Merkle tree…';
        const { root, count, proofs } = await _commitList(values);
        const startTs = Math.floor(new Date(body.querySelector('#vt-c-start').value).getTime() / 1000);
        const endTs = Math.floor(new Date(body.querySelector('#vt-c-end').value).getTime() / 1000);
        if (!(endTs > startTs)) throw new Error('End must be after start');
        // listEncRef left empty here — publishing the full plaintext list
        // on-chain would defeat the point (§1.3); an operator wanting a
        // recoverable off-chain copy should store proofs[] themselves
        // (this page never uploads them anywhere) and optionally publish an
        // bc.crypto-encrypted blob elsewhere, wiring its ref in manually.
        // Fields 9/10 are the weighted extension and are ADDITIVE: omitted,
        // this is byte-identical to every poll published before.
        const rec = mode === 'weighted'
          ? `VR|${voteId}|${root}|${count}||${startTs}|${endTs}|sig|1|${totalWeight}`
          : `VR|${voteId}|${root}|${count}||${startTs}|${endTs}|${authMode}`;
        const votesAddr = bc.util.addressFromHashtag('#VOTES');
        await bc.outbox.addDraft({ type: 'op_return', record: rec, anchors: [votesAddr], sats: 0, label: mode === 'weighted' ? `🗳 Publish weighted poll "${voteId}" (${count} holder(s), ${totalWeight} units)` : `🗳 Publish poll "${voteId}" (${count} voter(s), ${authMode})` });
        const optsQs = options.map(o => `${o.key}:${o.label}`).join('|');
        const links = proofs.map(p => {
          const link = `${location.origin}${location.pathname}?vote=${encodeURIComponent(voteId)}&leaf=${encodeURIComponent(p.value)}&proof=${encodeURIComponent(_proofToB64(p.proof))}`;
          const wl = mode === 'weighted' ? _parseWeightedLeaf(p.value) : null;
          const shown = wl ? `${_esc(wl.addr.slice(0, 10))}… <b>${_esc(wl.weight)}</b> units` : _esc(authMode === 'secret' ? p.value : p.value.slice(0, 10) + '…');
          return `<div class="vt-row"><span>#${p.index}</span> <code>${wl ? shown : shown}</code> <a href="${link}" target="_blank">open link</a> <button data-link="${_esc(link)}" class="vt-copy">copy</button></div>`;
        }).join('');
        out.innerHTML = `
          <p>✅ VR| record queued in Outbox — <b>root:</b> <code>${root}</code>${mode === 'weighted' ? ` · <b>total weight:</b> ${totalWeight} units across ${count} holder(s)` : ''}</p>
          ${mode === 'weighted' ? '<p style="font-size:12px;color:#888">A weighted poll is decided on summed shareholding, and the tally reports the head count too. The weight is inside each Merkle leaf, so a holder cannot cast with a weight this list did not commit. Note that the weights are whatever you typed above — publish a <code>CO|snap</code> share snapshot first if they are supposed to reflect a token balance.</p>' : ''}
          <p>Options: ${options.map(o => _esc(o.key + ':' + o.label)).join(', ')}</p>
          <p style="color:#f59e0b">⚠️ Save these links now — this page does not store them anywhere. Send each one privately (the whole point of the Merkle commit is that nobody but the recipient sees their own line).</p>
          ${links}`;
        out.querySelectorAll('.vt-copy').forEach(btn => btn.addEventListener('click', () => {
          navigator.clipboard?.writeText(btn.dataset.link);
          btn.textContent = 'copied!';
          setTimeout(() => { btn.textContent = 'copy'; }, 1200);
        }));
      } catch (e) {
        out.innerHTML = `<p style="color:#ef4444">❌ ${_esc(e.message)}</p>`;
      }
    };
  }

  async function _fetchPoll(bc, voteId) {
    // worker-first (bc.data.fetch('votes')) — chain fallback only sees raw
    // VR|/VT| records, not the tallied/verified view (see core.js's
    // _ANCHORS.votes comment) so this best-effort-scans #VOTES directly for
    // the specific VR| this voteId needs when the worker snapshot is stale
    // or the poll isn't in it yet.
    try {
      const snap = await bc.data.fetch('votes');
      if (snap?.polls?.[voteId]) return { ...snap.polls[voteId], tally: snap.tallies?.[voteId] || null };
    } catch {}
    try {
      const addr = bc.util.addressFromHashtag('#VOTES');
      const hist = await bc.v2data.fetchHistory(addr, { fresh: true });
      let best = null;
      for (const row of hist) {
        const tx = await bc.v2data.fetchTx(row.tx_hash, { fresh: false }).catch(() => null);
        if (!tx) continue;
        for (const vout of tx.vout || []) {
          const asm = vout.scriptPubKey?.asm || '';
          if (!asm.includes('OP_RETURN')) continue;
          const rec = bc.v2data._decodeOpReturn?.(asm);
          if (!rec || !rec.startsWith('VR|' + voteId + '|')) continue;
          const f = rec.split('|');
          const cand = { root: f[2], count: Number(f[3]) || 0, startTs: Number(f[5]) || 0, endTs: Number(f[6]) || 0, authMode: f[7],
            weighted: f[8] === '1', totalWeight: Number(f[9]) || 0 };
          if (!best || (row.time || 0) >= (best._ts || 0)) { best = { ...cand, _ts: row.time || 0 }; }
        }
      }
      return best;
    } catch { return null; }
  }

  function renderCast(body, bc, voteId, leaf, proofB64) {
    body.innerHTML = `
      <div class="vt-field"><label>Poll ID</label><input id="vt-v-id" value="${_esc(voteId)}"></div>
      <div class="vt-field"><label>Your leaf value (address, secret token, or "address:units" for a weighted poll — from your invite link)</label><input id="vt-v-leaf" value="${_esc(leaf)}"></div>
      <div class="vt-field"><label>Merkle proof (base64, from your invite link)</label><textarea id="vt-v-proof" rows="2">${_esc(proofB64)}</textarea></div>
      <button class="vt-btn" id="vt-v-load">Load poll</button>
      <div id="vt-v-out" style="margin-top:16px"></div>`;

    body.querySelector('#vt-v-load').onclick = async () => {
      const out = body.querySelector('#vt-v-out');
      const vId = body.querySelector('#vt-v-id').value.trim();
      const vLeaf = body.querySelector('#vt-v-leaf').value.trim();
      const proof = _proofFromB64(body.querySelector('#vt-v-proof').value.trim());
      if (!vId || !vLeaf || !proof) { out.innerHTML = '<p style="color:#ef4444">Fill in poll id, leaf value, and proof.</p>'; return; }
      out.innerHTML = 'Loading poll…';
      const poll = await _fetchPoll(bc, vId);
      if (!poll || !poll.root) { out.innerHTML = '<p style="color:#ef4444">Poll not found (not indexed yet, or wrong id).</p>'; return; }
      const ok = await _verifyProof(vLeaf, proof, poll.root);
      if (!ok) { out.innerHTML = '<p style="color:#ef4444">❌ Your leaf/proof does not match this poll\'s committed root — check your invite link.</p>'; return; }
      const nowSec = Math.floor(Date.now() / 1000);
      if (nowSec < poll.startTs || nowSec > poll.endTs) {
        out.innerHTML = `<p style="color:#ef4444">This poll's voting window is ${poll.startTs < nowSec ? 'closed' : 'not open yet'} (${new Date(poll.startTs * 1000).toLocaleString()} – ${new Date(poll.endTs * 1000).toLocaleString()}).</p>`;
        return;
      }
      // A weighted poll's leaf is `<address>:<weight>`, so the address the
      // signature must come from is the one INSIDE it, not the whole leaf.
      const wLeaf = poll.weighted ? _parseWeightedLeaf(vLeaf) : null;
      if (poll.weighted && !wLeaf) {
        out.innerHTML = '<p style="color:#ef4444">❌ This poll is weighted, but your leaf value is not in the "address:units" shape it commits — check your invite link.</p>';
        return;
      }
      out.innerHTML = `
        <p>✅ Verified — you're eligible to vote in "<b>${_esc(vId)}</b>" (auth: ${_esc(poll.authMode)}${poll.weighted ? `, weighted — your vote carries <b>${_esc(wLeaf.weight)}</b> of ${_esc(poll.totalWeight || '?')} units` : ''})</p>
        <div class="vt-field"><label>Your choice</label>
          <select id="vt-v-choice"><option value="0">choiceIdx 0</option><option value="1">choiceIdx 1</option><option value="2">choiceIdx 2</option></select>
          <div style="font-size:12px;color:#888">(this page doesn't decode the option labels from the compact VR| record — enter the choiceIdx your invite/organizer told you, or check the poll on the workflow's Run panel)</div>
        </div>
        <button class="vt-btn" id="vt-v-cast">Cast vote</button>
        <div id="vt-v-cast-out"></div>`;
      body.querySelector('#vt-v-cast').onclick = async () => {
        const castOut = body.querySelector('#vt-v-cast-out');
        try {
          const choiceIdx = Number(body.querySelector('#vt-v-choice').value);
          const ts = Math.floor(Date.now() / 1000);
          let sigHex = '', pubKeyHex = '';
          if (poll.authMode === 'sig') {
            if ((bc.wallet?.mode || 'wif') !== 'wif' || !bc.wallet?.getWif?.()) throw new Error('authMode "sig" requires a WIF-mode wallet whose address matches your leaf value.');
            const myAddr = bc.wallet.getAddress();
            const expectAddr = wLeaf ? wLeaf.addr : vLeaf;
            if (myAddr !== expectAddr) throw new Error(`Connected wallet address (${myAddr}) does not match ${wLeaf ? 'the holder address in your leaf' : 'your leaf value'} (${expectAddr}) — switch wallets.`);
            const msg = await _sigMsg(vId, choiceIdx, ts);
            const SDK = bc.util.sdk;
            const priv = SDK.PrivateKey.fromWif(bc.wallet.getWif());
            // bc.util.sdk (@bsv/sdk) — ECDSA sign over sha256(msg), DER hex.
            const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(msg));
            const hashHex = Array.from(new Uint8Array(hashBuf), b => b.toString(16).padStart(2, '0')).join('');
            const signature = priv.sign(hashHex, 'hex'); // @bsv/sdk PrivateKey#sign accepts a hex digest
            sigHex = signature.toDER('hex');
            pubKeyHex = priv.toPublicKey().toString();
          }
          const rec = `VT|${vId}|${choiceIdx}|${vLeaf}|${_proofToB64(proof)}|${sigHex}|${pubKeyHex}|${ts}`;
          const votesAddr = bc.util.addressFromHashtag('#VOTES');
          if (bc.ws?.connected && (bc.wallet?.mode || 'wif') === 'wif' && bc.wallet?.getWif?.()) {
            // §1.3.1 — FREE_POST bridge: no funded UTXO needed, still needs a
            // WIF-mode wallet to sign the envelope (bc.freepost.publish's own
            // requirement) — for authMode:'secret' this can be ANY throwaway
            // wallet (its address is irrelevant to the vote's validity).
            await bc.freepost.publish(rec, [votesAddr], { bits: 20 });
            castOut.innerHTML = `<p>✅ Sent via FREE_POST relay (gasless) — will confirm on-chain once picked up.${wLeaf ? ` Your ${wLeaf.weight} units were cast for choice ${choiceIdx}.` : ''}</p>`;
          } else {
            await bc.outbox.addDraft({ type: 'op_return', record: rec, anchors: [votesAddr], sats: 0, label: `✅ Vote in "${vId}" → choice ${choiceIdx}` });
            castOut.innerHTML = '<p>✅ Vote queued in Outbox — broadcast it from there (self-funded — no relay connection available).</p>';
          }
        } catch (e) {
          castOut.innerHTML = `<p style="color:#ef4444">❌ ${_esc(e.message)}</p>`;
        }
      };
    };
  }

  window.BitClawV2Modules['vote-tools'] = {
    meta: { title: 'Vote Tools', icon: '🗳', color: '#8b5cf6', version: '1.1.0' },
    mount,
    unmount() { _root = null; _ctx = null; },
  };
})();
