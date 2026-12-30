/**
 * flows-steps.js — Flows: the Steps view and the editing gestures.
 *
 * The flow as a numbered list, in the order it will run: what happens, who acts,
 * how much money moves, where each answer leads. Plus what every editor is
 * expected to have and Flows did not: undo/redo, shortcuts, one step menu
 * (right click, long press, ⋯), "+" between two steps, delete ONE step.
 *
 * It replaced the old tree list (2026-12-24), which drew a ten-step flow ten
 * indents deep and named links "depends_on".
 *
 * CONTRACT
 * --------
 * window.BitClawFlowsSteps.create(ctx) -> api. ctx is mindmap.js's own closure
 * members (parity: local-test/flows-steps-ctx-parity-test.mjs). Unlike
 * flows-analysis.js this api is cached, so it never keeps S or a board: it asks
 * getS()/board() each time.
 *
 * THE RULE FOR EVERY EDIT HERE
 * ----------------------------
 * The order of a flow is decided by the compiler from links, not by this list.
 * So an edit is made, the flow is compiled again, and "what comes after what" is
 * compared with what the edit promised. If anything else moved, the edit is
 * taken back (insert, move) or put to the author first (delete). Nothing here
 * publishes, signs or sends.
 */
(function () {
  'use strict';

  const GESTURE_MS = 1500;   // a save this soon after a click or a key is the user's own
  const MERGE_MS = 700;      // typing is one undo, not one per letter
  const UNDO_MAX = 80;
  const ROUTE_KEYS = ['goto', 'else', 'default', 'onTimeout', 'onError', 'gotoMet', 'gotoUnmet', 'gotoBody', 'loopBackFrom'];
  const ORDER_KINDS = ['depends_on', 'sends_on'];

  const ABOUT = {
    'wait.signal': 'Waits until somebody you name answers', 'wait.timer': 'Waits until a date or a block',
    'wait.docsig': 'Waits until a document is signed', 'wait.state': 'Waits until a contract reaches a value',
    'wait.payment': 'Waits until money arrives', 'wait.conf': 'Waits until an earlier transaction is in a block',
    'wait': 'Waits until something is recorded',
    'approval': 'Asks a person to confirm', 'form_input': 'Asks a person to fill in a form',
    'decision': 'Asks a person or a group to pick an answer',
    'payment': 'Sends money to one address', 'payment.split': 'Sends money to several people at once',
    'payment.escrow': 'Pays out of an escrow contract', 'payment.escrow2': 'Pays out of an escrow contract',
    'payment.vault': 'Pays from a treasury that only allows listed people',
    'payment.cltv': 'Locks money, with a refund after a deadline',
    'payment.vesting': 'Releases money that unlocks over time', 'payment.streaming': 'Takes out what has been earned so far',
    'token_transfer': 'Sends tokens', 'payout_intent': 'Records that a payment is due',
    'contract_call': 'Runs one method of a contract', 'contract_deploy': 'Creates a contract and puts money in it',
    'condition': 'Picks a route by what a contract holds', 'condition.keeper': 'Watches a contract around the clock',
    'tx': 'Writes a record to the blockchain', 'freepost': 'Posts a message for free, off the blockchain',
    'transform': 'Calculates a value from earlier answers', 'script': 'Runs a small script in a closed box',
    'grant': 'Gives somebody access to a board', 'grant_invite': 'Gives access with a one-time invitation', 'revoke': 'Takes access away',
    'notify': 'Tells people that something happened', 'bt': 'Sends a private message',
    'branch': 'Picks a route by a value', 'branch.value': 'Picks a route by the answer',
    'parallel': 'Runs several branches at the same time', 'foreach': 'Repeats for every item in a list',
    'join': 'Brings branches back together', 'catch': 'Where the flow goes when a step fails',
    'while': 'Repeats steps while something is true', 'cancel': 'Stops the flow',
    'webhook': 'Calls another website or service', 'sub_workflow': 'Runs another flow and waits for it',
  };

  const CSS = `
  .fs-wrap{position:absolute;inset:0;top:44px;overflow-y:auto;overflow-x:hidden;padding:14px 16px 120px;outline:none}
  .fs-in{max-width:760px;margin:0 auto}
  .fs-in .mm-guide{position:static;margin:0 0 12px;border-radius:10px}
  .fs-head{display:flex;align-items:center;gap:10px;margin:2px 0 14px}
  .fs-head h2{margin:0;font-size:16px;font-weight:750;color:var(--c-text,#e6edf3);cursor:pointer;overflow:hidden;text-overflow:ellipsis}
  .fs-head p{margin:2px 0 0;font-size:12px;color:var(--c-text3,#8b949e)}
  .fs-head .fs-sp{flex:1}
  .fs-b{min-width:32px;height:32px;padding:0 9px;border-radius:7px;border:1px solid var(--c-border,#30363d);background:var(--c-bg2,#161b22);color:var(--c-text2,#c9d1d9);font:inherit;font-size:13px;cursor:pointer}
  .fs-b:hover:not(:disabled){border-color:var(--c-accent,#58a6ff);color:var(--c-text,#e6edf3)}
  .fs-b:disabled{opacity:.35;cursor:default}
  .fs-card{position:relative;display:flex;gap:11px;padding:11px 12px;border-radius:10px;border:1px solid var(--c-border,#30363d);background:var(--c-bg2,#161b22);cursor:pointer;text-align:left}
  .fs-card:hover{border-color:var(--c-border2,#484f58)}
  .fs-card:focus-visible{outline:2px solid var(--c-accent,#58a6ff);outline-offset:2px}
  .fs-card.sel{border-color:var(--c-accent,#58a6ff);box-shadow:0 0 0 1px var(--c-accent,#58a6ff)}
  .fs-card.bad{border-left:3px solid #f0883e}
  .fs-card.router{padding-top:8px;padding-bottom:8px;background:transparent;border:1px dashed var(--c-text3,#8b949e)}
  .mm-simple-pick{margin:0 0 9px}
  .mm-simple-pick summary{cursor:pointer;font-size:12px;color:var(--c-text2,#c9d1d9);padding:8px 10px;border:1px solid var(--c-border2,#30363d);border-radius:7px;list-style:none;display:flex;justify-content:space-between}
  .mm-simple-pick summary::-webkit-details-marker{display:none}
  .mm-simple-pick summary span{color:var(--c-accent,#58a6ff)}
  .mm-simple-pick[open] summary{margin-bottom:7px}
  .fs-n{flex:none;width:24px;height:24px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:750;background:var(--c-bg3,#21262d);color:var(--c-text2,#c9d1d9)}
  .fs-body{flex:1;min-width:0}
  .fs-t{font-size:14px;font-weight:650;color:var(--c-text,#e6edf3);line-height:1.3;overflow-wrap:anywhere}
  .fs-s{font-size:12.5px;line-height:1.45;color:var(--c-text2,#adbac7);margin-top:2px;overflow-wrap:anywhere}
  .fs-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}
  .fs-chip{display:inline-flex;align-items:center;gap:4px;font-size:11px;padding:2px 8px;border-radius:20px;border:1px solid var(--c-border,#30363d);color:var(--c-text2,#adbac7);max-width:100%}
  .fs-chip.money{color:#f0b72f;border-color:rgba(240,183,47,.35)}
  .fs-chip.warn{color:#f0883e;border-color:rgba(240,136,62,.45);background:rgba(240,136,62,.08)}
  .fs-routes{margin:8px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:3px}
  .fs-routes li{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--c-text2,#adbac7)}
  .fs-routes li b{font-weight:600;color:var(--c-text,#e6edf3)}
  .fs-go{border:none;background:none;color:var(--c-accent,#58a6ff);font:inherit;font-size:12px;cursor:pointer;padding:4px 0;text-align:left;overflow-wrap:anywhere}
  .fs-go:hover{text-decoration:underline}
  .fs-go.bad{color:#f0883e}
  .fs-ins{border:none;background:none;color:var(--c-text3,#8b949e);cursor:pointer;font:inherit;font-size:14px;line-height:1;padding:5px 8px;border-radius:5px}
  .fs-ins:hover{color:var(--c-accent,#58a6ff);background:var(--c-bg3,#21262d)}
  .fs-more{flex:none;align-self:flex-start;border:none;background:none;color:var(--c-text3,#8b949e);cursor:pointer;font-size:17px;line-height:1;padding:5px 8px;border-radius:6px}
  .fs-more:hover{background:var(--c-bg3,#21262d);color:var(--c-text,#e6edf3)}
  .fs-gap{position:relative;height:30px;display:flex;align-items:center;justify-content:center}
  .fs-gap::before{content:'';position:absolute;top:0;bottom:0;left:23px;width:2px;background:var(--c-text3,#8b949e);opacity:.35}
  .fs-gap.stop::before{display:none}
  .fs-gap.stop{height:auto;min-height:18px;padding:5px 0}
  .fs-plus{position:absolute;left:12px;width:24px;height:24px;border-radius:50%;border:1px solid var(--c-border,#30363d);background:var(--c-bg,#0d1117);color:var(--c-text3,#8b949e);font-size:15px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
  .fs-plus:hover,.fs-plus:focus-visible{border-color:var(--c-accent,#58a6ff);color:var(--c-accent,#58a6ff);background:var(--c-bg2,#161b22)}
  .fs-end{font-size:11px;color:var(--c-text3,#8b949e);padding-left:44px;flex:1}
  .fs-in-from{font-size:11px;color:var(--c-text3,#8b949e);margin:0 0 5px 44px}
  .fs-in-from b{color:var(--c-text2,#adbac7);font-weight:600}
  .fs-br{margin:9px 0 0;display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:9px}
  .fs-br>div{border:1px dashed var(--c-border,#30363d);border-radius:8px;padding:7px}
  .fs-br h4{margin:0 0 5px;font-size:11px;font-weight:650;color:var(--c-text3,#8b949e)}
  .fs-mini{display:flex;align-items:center;gap:6px;width:100%;padding:6px 7px;border-radius:6px;border:1px solid transparent;background:var(--c-bg,#0d1117);color:var(--c-text,#e6edf3);font:inherit;font-size:12px;text-align:left;cursor:pointer;margin-bottom:4px}
  .fs-mini:hover,.fs-mini.sel{border-color:var(--c-accent,#58a6ff)}
  .fs-sec{margin:26px 0 9px;font-size:12px;font-weight:650;color:var(--c-text2,#adbac7)}
  .fs-sec small{display:block;font-weight:400;color:var(--c-text3,#8b949e);margin-top:2px}
  .fs-others{display:flex;flex-wrap:wrap;gap:6px}
  .fs-others .fs-mini{width:auto;max-width:100%;margin:0;background:var(--c-bg2,#161b22)}
  .fs-empty{border:1px dashed var(--c-border,#30363d);border-radius:12px;padding:20px;text-align:center;color:var(--c-text2,#adbac7);font-size:13px}
  .fs-quick{display:flex;flex-wrap:wrap;gap:7px;justify-content:center;margin-top:13px}
  .fs-add{display:block;width:100%;margin-top:4px;padding:11px;border-radius:10px;border:1px dashed var(--c-border2,#484f58);background:none;color:var(--c-text2,#adbac7);font:inherit;font-size:13px;cursor:pointer}
  .fs-add:hover{border-color:var(--c-accent,#58a6ff);color:var(--c-accent,#58a6ff)}
  .fs-st{font-size:11px;font-weight:650;padding:2px 8px;border-radius:20px;border:1px solid}
  .fs-pop{position:fixed;z-index:100000;background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.55);display:flex;flex-direction:column;color:var(--c-text,#e6edf3)}
  .fs-pick{width:360px;max-width:calc(100vw - 16px);max-height:min(560px,calc(100vh - 24px))}
  .fs-pick-h{flex:none;padding:11px 12px 8px;border-bottom:1px solid var(--c-border,#30363d);font-size:12px;color:var(--c-text2,#adbac7)}
  .fs-pick input{width:100%;box-sizing:border-box;margin-top:8px;padding:9px 10px;border-radius:7px;border:1px solid var(--c-border,#30363d);background:var(--c-bg,#0d1117);color:var(--c-text,#e6edf3);font:inherit;font-size:13px}
  .fs-pick-l{overflow-y:auto;padding:4px 6px 8px}
  .fs-pick-g{font-size:11px;font-weight:650;color:var(--c-text3,#8b949e);padding:10px 8px 4px}
  .fs-pick-i{display:block;width:100%;text-align:left;border:none;background:none;color:inherit;font:inherit;padding:8px;border-radius:7px;cursor:pointer;min-height:40px}
  .fs-pick-i:hover,.fs-pick-i:focus-visible{background:var(--c-bg3,#21262d);outline:none}
  .fs-pick-i b{display:block;font-size:13px;font-weight:600}
  .fs-pick-i small{display:block;font-size:11.5px;color:var(--c-text3,#8b949e);margin-top:1px}
  .fs-menu .mm-ctx-btn:disabled{opacity:.4;cursor:default}
  .fs-menu .mm-ctx-btn kbd{float:right;margin-left:18px;font:inherit;font-size:11px;color:var(--c-text3,#8b949e)}
  .fs-menu hr{border:none;border-top:1px solid var(--c-border,#30363d);margin:3px 4px}
  .fs-dlg{position:fixed;inset:0;z-index:100001;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px}
  .fs-dlg>div{width:430px;max-width:100%;background:var(--c-bg,#0d1117);border:1px solid var(--c-border,#30363d);border-radius:12px;padding:18px;color:var(--c-text,#e6edf3);font-size:13px;line-height:1.5}
  .fs-dlg h3{margin:0 0 8px;font-size:15px}
  .fs-dlg button{display:block;width:100%;margin-top:8px;padding:10px 12px;border-radius:8px;border:1px solid var(--c-border2,#30363d);background:var(--c-bg2,#161b22);color:inherit;font:inherit;text-align:left;cursor:pointer}
  .fs-dlg button:hover{border-color:var(--c-accent,#58a6ff)}
  .fs-dlg button small{display:block;color:var(--c-text3,#8b949e)}
  .fs-dlg button.del{border-color:rgba(248,113,113,.5)}
  .fs-dlg td{padding:4px 14px 4px 0;vertical-align:top}
  .fs-dlg kbd{font:inherit;padding:1px 6px;border:1px solid var(--c-border2,#30363d);border-radius:5px;background:var(--c-bg2,#161b22)}
  .fs-pill{position:absolute;bottom:10px;left:50%;transform:translateX(-50%);display:none;gap:4px;z-index:200}
  @media(max-width:599px){
    .fs-wrap{padding:10px 10px 130px}
    .fs-more{padding:9px 12px;font-size:20px}
    .fs-plus{width:32px;height:32px;left:8px;font-size:18px}
    .fs-gap{height:38px}
    .fs-go{padding:8px 0}
    .fs-ins{padding:8px 12px}
    .fs-head .fs-b{display:none}
    .fs-pill{display:flex;left:8px;transform:none;padding:4px 6px;background:rgba(13,17,23,.94);border:1px solid var(--c-border,#30363d);border-radius:100px}
    .fs-pill .fs-b{height:40px;min-width:44px;border-radius:100px;border-color:transparent;background:none}
    .fs-pill .fs-b:disabled,.mm-btoolbar .mm-tb:disabled,#mm-viewbar{display:none}
    .fs-pill .pri,.mm-btoolbar .mm-tb.pri{background:var(--c-accent,#58a6ff);border-color:var(--c-accent,#58a6ff);color:#08111c;font-weight:700}
    .mm-btoolbar{max-width:calc(100vw - 84px);left:8px;transform:none;overflow-x:auto}
    .fs-routes li{flex-wrap:wrap;gap:0 7px}
    .fs-routes li b{flex:1 0 100%}
    .fs-pick{left:0!important;right:0;top:auto!important;bottom:0;width:auto;max-width:none;max-height:78vh;border-radius:16px 16px 0 0}
    .fs-pick input{font-size:16px}
    .mm-wrap:has(.mm-right.mm-open) .fs-pill{display:none}
  }`;

  function create(ctx) {
    const {
      getS, esc, board, getNode, getChildren, mkNode, uid, saveBoards, renderAll, renderRight,
      _topBarHtml, _toolsForMode, _queueBtnLabel, _queueBtnLabelMobile, _renderQueuePanel, _bindModeBar, _bindQueue,
      _guideStripHtml, _bindGuideStrip, _previewCompile, _parallelConsumedIds, _kindOf, _kindKey, _nodeIcon,
      _normSpec, _sheetSpec, _effectiveStepTimeout, _satFmt, _shortAddr, _canWrite, _saveView, _toast,
      _showLinkHint, _stepPreflightIssues, _broadcastEdit, _deleteNodeCascade, _showCompileDialog, _myAddr,
      _rolesOf, _blankTokens, _flowFacts, PRESETS, PRESET_GROUPS, SIMPLE_ACTION_KINDS, _modeAtLeast, _isPhone, _focusNode,
    } = ctx;

    if (!document.getElementById('fs-css')) {
      const st = document.createElement('style');
      st.id = 'fs-css'; st.textContent = CSS;
      document.head.appendChild(st);
    }

    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
    const about = (key) => ABOUT[key] || '';
    const specOf = (n) => _normSpec(_sheetSpec(n) || {}) || {};
    const canEdit = (brd) => getS().boardMode !== 'view' && getS().boardMode !== 'run' && _canWrite(brd, brd.rootId);

    function dur(sec) {
      const d = sec / 86400, h = sec / 3600;
      return d >= 1 ? plural(Math.round(d * 10) / 10, 'day') : h >= 1 ? plural(Math.round(h * 10) / 10, 'hour') : plural(Math.max(1, Math.round(sec / 60)), 'minute');
    }

    // ── Who ─────────────────────────────────────────────────────────────────
    function namer(brd) {
      const roles = _rolesOf(brd), me = _myAddr();
      let contacts = [];
      try { contacts = getS().bc?.contacts?.getContacts?.() || []; } catch {}
      return (addr) => {
        const a = String(addr || '');
        if (!a || a === '<ADDR:me>' || (me && a === me)) return 'you';
        if (roles[a]) return 'the ' + roles[a];
        const blank = /^<ADDR:([^>]+)>$/.exec(a);
        if (blank) return 'the ' + blank[1].replace(/[_-]+/g, ' ');
        const c = contacts.find(x => x.addr === a);
        return c?.name || (/\{\{/.test(a) ? 'whoever an earlier step named' : _shortAddr(a));
      };
    }
    function whoOf(spec, name) {
      const a = spec.actor || {};
      if (a.kind === 'group') {
        const all = (a.group?.members || []).length, min = Number(a.quorum?.min) || all;
        return min < all ? `${min} of ${all} people` : plural(all, 'person', 'people');
      }
      if (a.kind === 'addr') return name(a.addr);
      return a.kind && a.kind !== 'me' ? 'token holders' : 'you';
    }

    // ── What happens, in one sentence. Plain text; the caller escapes it. ─────
    // A message with {{prev.txid}} in it is read by the author, not by the machine.
    const fill = (s) => String(s).replace(/\{\{\s*prev\.txid\s*\}\}/g, '[transaction]').replace(/\{\{\s*(?:ctx\.)?([\w.]+)\s*\}\}/g, (_, k) => `[${k.replace(/[_.]+/g, ' ')}]`);
    function sentence(node, key, spec, name) {
      const who = whoOf(spec, name), you = who === 'you', Who = cap(who);
      const many = /people|holders/.test(who), v = (you_, they) => (you || many ? you_ : they);
      const sats = (x) => (/\{\{/.test(String(x ?? '')) ? 'an amount from an earlier step' : Number(x) > 0 ? _satFmt(Number(x)).replace(/<[^>]*>/g, '') : 'an amount not set yet');
      switch (key) {
        case 'approval': return `${Who} ${v('confirm', 'confirms')}`;
        case 'form_input': return `${Who} ${v('fill', 'fills')} in: ${(spec.fields || []).map(f => f.label || f.key).join(', ') || 'a form'}`;
        case 'decision': return `${Who} ${v('choose', 'chooses')}: ${(spec.options || []).map(o => `"${o.label || o.key}"`).join(' or ') || 'no answers listed yet'}`;
        case 'payment': return `${cap(sats(spec.sats))} ${spec.toAddr ? 'goes to ' + name(spec.toAddr) : '— nobody chosen to receive it'}`;
        case 'payment.escrow': case 'payment.escrow2':
          return `${cap(sats(spec.sats))} ${spec.toAddr ? 'goes to ' + name(spec.toAddr) : '— nobody chosen to receive it'}, out of the escrow`;
        case 'payment.vault': return `${cap(sats(spec.sats))} ${spec.toAddr ? 'goes to ' + name(spec.toAddr) : '— nobody chosen to receive it'}, from the treasury vault`;
        case 'payment.split': {
          const o = spec.outputs || [], t = o.reduce((s, x) => s + (Number(x.sats) || 0), 0);
          return o.length ? `${sats(t)} is split between ${plural(o.length, 'person', 'people')}` : 'Splits money — nobody listed yet';
        }
        case 'payment.cltv': return `${cap(sats(spec.priceSats))} is locked for ${spec.beneficiary ? name(spec.beneficiary) : 'somebody not chosen yet'}; back to you after about ${dur((Number(spec.lockBlocks) || 144) * 600)}`;
        case 'wait.payment': return `Waits until ${sats(spec.minSats)} arrives${spec.waitFor?.address ? ' at ' + name(spec.waitFor.address) : ''}`;
        case 'wait.timer': {
          const ts = Number(spec.untilTs) || 0;
          if (ts) return 'Waits until ' + new Date(ts > 1e12 ? ts : ts * 1000).toLocaleString();
          return Number(spec.untilHeight) ? `Waits until block ${Number(spec.untilHeight).toLocaleString('en-US')}` : 'Waits — no date set yet';
        }
        case 'wait.signal': {
          const l = (spec.allowFrom || []).filter(Boolean);
          return `Waits until ${l.length === 1 ? name(l[0]) : l.length ? 'one of ' + l.length + ' people' : 'somebody'} answers`;
        }
        case 'notify': { const l = [].concat(spec.to || []).filter(Boolean); return `Tells ${!l.length ? 'nobody yet: choose who' : l.length === 1 ? name(l[0]) : plural(l.length, 'person', 'people')}${spec.body ? `: "${cut(fill(spec.body), 90)}"` : ''}`; }
        case 'bt': return `Private message to ${spec.toAddr ? name(spec.toAddr) : 'somebody not chosen yet'}${spec.body ? `: "${cut(fill(spec.body), 90)}"` : ''}`;
        case 'contract_deploy': return `Creates ${spec.contractName || 'a contract'}${Number(spec.fundSats) > 1 ? ' and locks ' + sats(spec.fundSats) + ' in it' : ''}`;
        case 'contract_call': case 'payment.vesting': case 'payment.streaming':
          return spec.contractName ? `Runs ${spec.contractName}${spec.methodName ? '.' + spec.methodName : ''}` : about(key);
        case 'branch': case 'branch.value':
          if (isGo(spec)) return 'Sends the flow on to another step';
          return (key === 'branch' ? (spec.cases || []).every?.(c => c?.when?.field === 'lastDecisionOption') : (spec.on || 'lastDecisionOption') === 'lastDecisionOption') ? 'Picks the route by the answer above' : about(key);
        default: return about(key);
      }
    }

    const plain = (node, brd) => { try { const K = _kindOf(node, brd); return K.spec?.kind ? sentence(node, K.key, specOf(node), namer(brd)) : ''; } catch { return ''; } };

    // ── Routes: where a step can send the flow, read off the author's own spec ─
    const isRouter = (key) => ['branch', 'branch.value', 'condition', 'condition.keeper', 'while'].includes(key);
    function condText(w, labels) {
      if (!w || typeof w !== 'object') return 'a condition';
      if (w.rule) return `rule "${w.rule}"`;
      const op = ({ '===': 'is', '==': 'is', '!=': 'is not', '!==': 'is not', '>=': 'is at least', '<=': 'is at most', '>': 'is more than', '<': 'is less than' })[w.op] || w.op || 'is';
      if ((w.type || 'ctx_check') === 'ctx_check') {
        if (w.field === 'lastDecisionOption') return `the answer ${op} "${w.value === '__timeout__' ? 'nobody answered' : labels[w.value] || w.value}"`;
        return `${w.field || 'a value'} ${op} ${w.value}`;
      }
      if (w.type === 'computed') return `${w.expr} ${op} ${w.value}`;
      return String(w.type).replace(/_/g, ' ') + (w.value != null ? ` ${op} ${w.value}` : '');
    }
    const ALWAYS = { type: 'computed', expr: '1', op: '==', value: 1 };
    const isGo = (raw) => raw?.kind === 'branch' && raw.cases?.length === 1 && raw.cases[0]?.when?.expr === '1' && raw.cases[0].goto === raw.else;
    /** [{ path, to, label }] in the order they are tried. */
    function routesOf(raw, key, labels) {
      if (isGo(raw)) return [{ path: ['else'], to: String(raw.else), label: 'Then' }];
      const out = [], add = (path, to, label) => { if (to != null && String(to).trim() !== '') out.push({ path, to: String(to), label }); };
      if (key === 'branch') {
        (raw.cases || []).forEach((c, i) => add(['cases', i, 'goto'], c?.goto, 'If ' + condText(c?.when, labels)));
        add(['else'], raw.else, 'Otherwise');
      } else if (key === 'branch.value') {
        for (const [k, c] of Object.entries(raw.cases || {})) {
          const deep = c && typeof c === 'object';
          add(deep ? ['cases', k, 'goto'] : ['cases', k], deep ? c.goto : c, k === '__timeout__' ? 'Nobody answered' : `"${labels[k] || k}"`);
        }
        const at = raw.default != null && raw.default !== '' ? 'default' : 'else', d = raw[at];
        add(d && typeof d === 'object' ? [at, 'goto'] : [at], d && typeof d === 'object' ? d.goto : d, 'Anything else');
      } else if (key.startsWith('condition')) {
        add(['gotoMet'], raw.gotoMet, 'If it holds'); add(['gotoUnmet'], raw.gotoUnmet, 'If not');
      } else if (key === 'while') add(['gotoBody'], raw.gotoBody, 'While ' + condText(raw.when, labels));
      const limit = _effectiveStepTimeout(raw), late = limit ? `No answer in ${dur(limit)}` : 'Too late';
      if (raw.actor?.onTimeout) add(['actor', 'onTimeout'], raw.actor.onTimeout, late);
      add(['onTimeout'], raw.onTimeout, key === 'payment.cltv' ? 'Not claimed in time' : late);
      add(['onError'], raw.onError, 'If it fails');
      return out;
    }

    // ── The model: one flow, in the order the compiler will run it ────────────
    const _cache = { key: '', m: null };
    function model(brd, rootId) {
      const root = getNode(brd, rootId || brd.rootId);
      const key = [brd.id, root?.id, brd.updatedAt, brd.nodes.length, (brd.links || []).length].join('|');
      if (_cache.key === key) return _cache.m;
      const m = compile(brd, root);
      _cache.key = key; _cache.m = m;
      return m;
    }
    function compile(brd, root) {
      const m = { root, steps: [], byId: new Map(), pv: null, succ: new Map(), consumed: new Set() };
      if (!root) return m;
      try { m.pv = _previewCompile(root, brd); } catch { return m; }
      m.consumed = _parallelConsumedIds(brd.nodes, brd);
      const rows = m.pv.rows, labels = {};
      rows.forEach((r, i) => {
        if (r.synthetic) return;
        let st = m.byId.get(r.node.id);
        if (!st) {
          const raw = _sheetSpec(r.node) || {}, K = _kindOf(r.node, brd);
          if (K.key === 'decision') for (const o of (raw.options || [])) labels[o.key] = o.label || o.key;
          st = { node: r.node, n: m.steps.length + 1, raw, spec: _normSpec(raw) || {}, K, error: false, first: i, last: i, into: [], routes: routesOf(raw, K.key, labels) };
          m.steps.push(st); m.byId.set(r.node.id, st);
        }
        st.last = i;
        if (r.error) st.error = true;
      });
      const find = (to) => {
        if (to === '__END__') return 'END';
        const s = String(to).trim();
        if (m.byId.has(s)) return s;
        const t = m.steps.find(x => (x.node.title || '').trim().toLowerCase() === s.toLowerCase());
        if (t) return t.node.id;
        if (/^\d+$/.test(s)) { const r = rows[Number(s)]; return !r ? 'END' : r.synthetic ? null : r.node.id; }
        return null;
      };
      for (const st of m.steps) {
        const nx = rows[st.last + 1];
        const g = nx?.synthetic ? nx.flow?.gotos?.[0] : null;
        const next = !nx ? 'END' : nx.synthetic ? (g === '__END__' || g == null ? 'END' : find(g) || 'END') : nx.node.id;
        // A router with an "otherwise" never falls through; cancel never continues.
        st.closed = st.K.key === 'cancel' || (isRouter(st.K.key) && st.routes.some(r => ['else', 'default', 'gotoUnmet'].includes(r.path[0])));
        st.next = st.closed ? null : next;
        st.jump = !st.closed && !!nx?.synthetic && next !== 'END';
        m.succ.set(st.node.id, st.next);
        for (const r of st.routes) { r.at = find(r.to); }
      }
      for (const st of m.steps) {
        for (const r of st.routes) m.byId.get(r.at)?.into.push({ from: st, label: r.label });
        if (st.jump) m.byId.get(st.next)?.into.push({ from: st, label: '' });
      }
      return m;
    }
    const isAuto = (st) => !['human', 'sign'].includes(st.K.dom) || st.K.role === 'gate';

    /** What is missing on a step, shortest useful words first. */
    function gapsOf(brd, m, st) {
      const out = [], blank = _blankTokens(st.node);
      if (blank.length) out.push('No address yet: ' + [...new Set(blank.map(t => t.replace(/^<[A-Z]+:|>$/g, '').replace(/[_-]+/g, ' ').replace(/^me$/, 'you')))].join(', '));
      let iss = [];
      try { iss = _stepPreflightIssues(st.node, st.raw, brd) || []; } catch {}
      for (const i of iss) { const msg = i?.msg || i; if (typeof msg === 'string') out.push(msg); }
      if (!st.raw.kind && st.node.type === 'workflow') return ['Choose what this step does'];
      if (st.error && !out.length) out.push(String(m.pv.errorReasons?.find(e => e.node.id === st.node.id)?.reasons?.[0] || 'This step is not finished'));
      return out;
    }

    // ── Drawing ──────────────────────────────────────────────────────────────
    function cardHtml(brd, m, st, o) {
      const S = getS(), { node, K, spec } = st, r = isRouter(K.key) || ['join', 'catch'].includes(K.key);
      const gaps = o.edit ? gapsOf(brd, m, st) : [];
      const run = S.boardMode === 'run' ? S._runNodeStatus?.get?.(node.id) : null;
      const chips = [];
      if (run) chips.push(`<span class="fs-st" style="color:${esc(run.color || '#8b949e')}">${esc(run.label || String(run.status || '').replace(/_/g, ' '))}</span>`);
      const human = ['approval', 'form_input', 'decision'].includes(K.key), who = whoOf(spec, o.name);
      if (human) chips.push(`<span class="fs-chip" title="Who has to act">👤 ${esc(cap(who))}</span>`);
      else if (!r && spec.actor?.kind && spec.actor.kind !== 'me') chips.push(`<span class="fs-chip" title="Who does this step">👤 ${esc(cap(who))}</span>`);
      const limit = _effectiveStepTimeout(spec);
      if (limit && !r) chips.push(`<span class="fs-chip" title="Time limit">⏱ ${esc(dur(limit))}</span>`);
      const pay = m.pv.rows.slice(st.first, st.last + 1).reduce((s, x) => s + (x.flow?.paymentOutputs || []).reduce((a, p) => a + (Number(p.sats) || 0), 0), 0);
      if (pay) chips.push(`<span class="fs-chip money">💸 ${_satFmt(pay)}</span>`);
      for (const g of gaps.slice(0, 2)) chips.push(`<span class="fs-chip warn">⚠ ${esc(cut(g, 110))}</span>`);
      if (gaps.length > 2) chips.push(`<span class="fs-chip warn">+${gaps.length - 2} more</span>`);
      const go = (x) => x.at === 'END' ? '<span>the flow ends</span>'
        : x.at ? `<button type="button" class="fs-go" data-goto="${esc(x.at)}">${m.byId.get(x.at).n}. ${esc(cut(m.byId.get(x.at).node.title || 'Untitled', 60))}</button>`
        : `<span class="fs-go bad">⚠ "${esc(cut(x.to, 40))}" — no such step</span>`;
      const routes = st.routes.map((x, i) => `<li><b>${esc(x.label)}</b><span aria-hidden="true">→</span>${go(x)}${o.edit && x.path[0] !== 'gotoBody' ? `<button type="button" class="fs-ins" data-route="${esc(node.id)}:${i}" title="Add a step on this route" aria-label="Add a step when: ${esc(x.label)}">＋</button>` : ''}</li>`).join('');
      const branches = K.key === 'parallel' ? `<div class="fs-br">${getChildren(brd, node.id).map((c, i) => `<div><h4>Branch ${i + 1}</h4>${chain(brd, c).map(x => miniHtml(brd, x)).join('')}${o.edit ? `<button type="button" class="fs-ins" data-sub="${esc(chain(brd, c).pop().id)}">＋ step</button>` : ''}</div>`).join('')}${o.edit ? `<div><h4>&nbsp;</h4><button type="button" class="fs-ins" data-sub="${esc(node.id)}">＋ New branch</button></div>` : ''}</div>` : '';
      const name = node.title || 'Untitled step';
      return `<div class="fs-card${node.id === S.selId ? ' sel' : ''}${gaps.length ? ' bad' : ''}${r ? ' router' : ''}" role="listitem" tabindex="0" data-nid="${esc(node.id)}" aria-label="Step ${st.n}: ${esc(name)}">
        <span class="fs-n" aria-hidden="true">${st.n}</span>
        <div class="fs-body"><div class="fs-t">${esc(K.ico || '')} ${esc(name)}</div>
          <div class="fs-s">${esc(sentence(node, K.key, spec, o.name)) || esc(K.label)}</div>
          ${chips.length ? `<div class="fs-chips">${chips.join('')}</div>` : ''}${routes ? `<ul class="fs-routes">${routes}</ul>` : ''}${branches}
        </div>
        <button type="button" class="fs-more" data-more="${esc(node.id)}" aria-label="Actions for step ${st.n}" aria-haspopup="menu">⋯</button>
      </div>`;
    }
    const chain = (brd, n) => [n, ...getChildren(brd, n.id).flatMap(c => chain(brd, c))];
    const miniHtml = (brd, n) => `<button type="button" class="fs-mini${n.id === getS().selId ? ' sel' : ''}" data-nid="${esc(n.id)}"><span aria-hidden="true">${_nodeIcon(n, brd)}</span><span>${esc(cut(n.title || 'Untitled', 60))}</span></button>`;

    function flowHtml(brd, m, o) {
      const plus = (id, label) => (o.edit ? `<button type="button" class="fs-plus" data-after="${esc(id)}" title="${esc(label)}" aria-label="${esc(label)}">+</button>` : '');
      let h = m.steps.length ? `<div class="fs-gap" style="height:26px">${plus(m.root.id, 'Add a step at the start')}</div>` : '';
      m.steps.forEach((st, i) => {
        if (st.into.length) {
          h += `<div class="fs-in-from">↳ comes here from ${st.into.slice(0, 4).map(x => `step <b>${x.from.n}</b>${x.label ? ` (${esc(cut(x.label, 50))})` : ''}`).join(', ')}${st.into.length > 4 ? '…' : ''}</div>`;
        }
        h += cardHtml(brd, m, st, o);
        const last = i === m.steps.length - 1, id = st.node.id;
        if (st.closed) h += '<div class="fs-gap stop"></div>';
        else if (st.next === 'END') h += `<div class="fs-gap${o.edit ? '' : ' stop'}" style="height:34px">${plus(id, 'Add a step here')}<span class="fs-end">■ The flow ends here${last ? '' : ' on this route'}</span></div>`;
        else if (st.jump) h += `<div class="fs-gap" style="height:34px">${plus(id, 'Add a step here')}<span class="fs-end">↷ then goes to step ${m.byId.get(st.next)?.n}</span></div>`;
        else h += `<div class="fs-gap">${plus(id, 'Add a step here')}</div>`;
      });
      return h;
    }

    const isRootNode = (brd, n) => !n.parentId || !getNode(brd, n.parentId);
    function render(el, brd) {
      track(brd);
      const S = getS(), edit = canEdit(brd), name = namer(brd), o = { edit, name };
      const keep = el.querySelector('#mm-tree-wrap')?.dataset.board === brd.id ? el.querySelector('#mm-tree-wrap').scrollTop : 0;
      const main = model(brd), inMain = new Set([...main.steps.map(s => s.node.id), ...main.consumed, brd.rootId]);
      const extra = brd.nodes.filter(n => n.id !== brd.rootId && isRootNode(brd, n)).map(n => compile(brd, n)).filter(x => x.steps.length);
      extra.forEach(x => x.steps.forEach(s => inMain.add(s.node.id)));
      const rest = brd.nodes.filter(n => !inMain.has(n.id));
      const people = new Set(main.steps.filter(s => ['approval', 'form_input', 'decision'].includes(s.K.key)).map(s => whoOf(s.spec, name)));
      let money = 0;
      try { money = _flowFacts(main.pv, brd).money.transfers; } catch {}
      const title = brd.title || getNode(brd, brd.rootId)?.title || 'Flow';
      const guide = S.boardMode === 'build' ? _guideStripHtml(brd) : '';
      const quick = ['approval', 'decision', 'payment', 'notify'].map(k => (PRESETS.workflow || []).findIndex(p => _kindKey({ type: 'workflow' }, p.spec || {}) === k)).filter(i => i >= 0);
      el.innerHTML = `
      ${_topBarHtml(brd, _toolsForMode(brd, { addId: 'mm-tree-add-node' }), `<button class="mm-sync-chip" id="mm-queue-btn" title="Pending changes / publish">${_queueBtnLabel(brd)}</button>`)}
      <div class="fs-wrap mm-tree-wrap" id="mm-tree-wrap" data-board="${esc(brd.id)}"><div class="fs-in">
        ${guide}
        <div class="fs-head"><div style="min-width:0"><h2 data-nid="${esc(brd.rootId || '')}">${esc(title)}</h2>
          <p>${main.steps.length ? plural(main.steps.length, 'step') + (people.size ? ' · asks ' + plural(people.size, 'person', 'people') : '') + (money ? ' · moves ' + _satFmt(money) : '') : 'No steps yet'}</p></div>
          <span class="fs-sp"></span>${edit ? undoHtml() + '<button type="button" class="fs-b" data-keys title="Keyboard shortcuts" aria-label="Keyboard shortcuts">?</button>' : ''}</div>
        <div role="list" aria-label="Steps of this flow, in order">${flowHtml(brd, main, o)}</div>
        ${main.steps.length ? (edit ? '<button type="button" class="fs-add" data-end>＋ Add a step</button>' : '')
          : `<div class="fs-empty">A flow is a list of steps: who does what, in which order, and what happens to the money.${edit ? `<div class="fs-quick">${quick.map(i => `<button type="button" class="fs-b" data-quick="${i}">${esc(PRESETS.workflow[i].label)}</button>`).join('')}<button type="button" class="fs-b" data-end>More…</button></div>` : ''}</div>`}
        ${extra.map(x => `<div class="fs-sec">✦ ${esc(x.root.title || 'Another flow')}<small>A separate process inside this flow. It is reviewed and published on its own.</small></div><div role="list">${flowHtml(brd, x, o)}</div>`).join('')}
        ${rest.length ? `<div class="fs-sec">Also in this flow<small>Notes, contracts and other cards the steps can use. They do not run by themselves.</small></div><div class="fs-others">${rest.map(n => miniHtml(brd, n)).join('')}</div>` : ''}
      </div></div>
      <div class="fs-pill">${edit ? undoHtml() : ''}<button class="fs-b" id="mm-m-queue" title="Pending changes" aria-label="Pending changes">${_queueBtnLabelMobile(brd)}</button>${phoneTools()}</div>
      ${edit ? '<button class="mm-fab" id="mm-tree-fab" title="Add a step" aria-label="Add a step">＋</button>' : ''}
      ${S.queueOpen ? _renderQueuePanel(brd) : ''}`;
      const wrap = el.querySelector('#mm-tree-wrap');
      wrap.scrollTop = keep;
      _bindModeBar(el); _bindQueue(el, brd); _bindGuideStrip(el, brd); bindUndo(el);
      bind(el, brd, main, extra);
    }

    function select(id, scroll) {
      const S = getS(), el = document.getElementById('mm-tree-wrap');
      S.selId = id; S._rightCollapsed = false;
      el?.querySelectorAll('[data-nid]').forEach(x => x.classList.toggle('sel', x.dataset.nid === id));
      const card = [...(el?.querySelectorAll('.fs-card') || [])].find(x => x.dataset.nid === id);
      if (scroll) { try { card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch {} card?.focus({ preventScroll: true }); }
      renderRight();
    }

    function bind(el, brd, main, extra) {
      const on = (sel, fn) => el.querySelectorAll(sel).forEach(x => x.addEventListener('click', (e) => { e.stopPropagation(); fn(x, e); }));
      const pick = (anchor, title, fn) => showPicker(anchor, title, fn);
      const all = [main, ...extra], owner = (id) => all.find(m => m.byId.has(id) || m.root.id === id) || main;
      on('.fs-card', (x, e) => { if (!e.target.closest('button')) select(x.dataset.nid); });
      on('.fs-mini,.fs-head h2', (x) => select(x.dataset.nid));
      on('[data-goto]', (x) => select(x.dataset.goto, true));
      on('[data-more]', (x) => { const r = x.getBoundingClientRect(); menu(brd, getNode(brd, x.dataset.more), r.right - 8, r.bottom + 4); });
      on('[data-after]', (x) => pick(x, 'Add a step here', (p) => insertAfter(brd, x.dataset.after, p, owner(x.dataset.after))));
      on('[data-route]', (x) => {
        const [id, i] = [x.dataset.route.slice(0, x.dataset.route.lastIndexOf(':')), Number(x.dataset.route.split(':').pop())];
        const m = owner(id), st = m.byId.get(id);
        pick(x, `Add a step when: ${st.routes[i].label}`, (p) => insertOnRoute(brd, st, i, p, m));
      });
      on('[data-sub]', (x) => pick(x, 'Add a step to this branch', (p) => insertInBranch(brd, x.dataset.sub, p)));
      on('[data-quick]', (x) => addAtEnd(brd, Number(x.dataset.quick)));
      on('[data-end],#mm-tree-fab', (x) => pick(x, 'Add a step at the end', (p) => addAtEnd(brd, p)));
      on('#mm-tree-add-node', (x) => {
        // After the selected step when one is selected, otherwise at the end.
        const S = getS(), m = owner(S.selId), st = m.byId.get(S.selId);
        if (st && !st.closed) pick(x, `Add a step after ${st.n}. ${cut(st.node.title || 'Untitled', 40)}`, (p) => insertAfter(brd, st.node.id, p, m));
        else pick(x, 'Add a step at the end', (p) => addAtEnd(brd, p));
      });
      bindPhone(el);
      on('[data-keys]', () => showKeys());
      el.querySelectorAll('.fs-card').forEach(x => {
        x.addEventListener('keydown', (e) => { if (e.target === x && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(x.dataset.nid); } });
        longPress(x, (px, py) => menu(brd, getNode(brd, x.dataset.nid), px, py, true));
      });
    }
    function longPress(x, fn) {
      let t = null, sx = 0, sy = 0;
      x.addEventListener('touchstart', (e) => { const p = e.touches[0]; sx = p.clientX; sy = p.clientY; t = setTimeout(() => { t = null; fn(sx, sy); }, 520); }, { passive: true });
      const off = (e) => { const p = e.touches?.[0]; if (t && (!p || e.type !== 'touchmove' || Math.hypot(p.clientX - sx, p.clientY - sy) > 9)) { clearTimeout(t); t = null; } };
      ['touchmove', 'touchend', 'touchcancel'].forEach(k => x.addEventListener(k, off, { passive: true }));
    }

    // ── Popovers ─────────────────────────────────────────────────────────────
    let _pop = null;
    function closePop() { if (_pop) { document.removeEventListener('click', _pop.out, true); _pop.el.remove(); _pop.back?.focus?.({ preventScroll: true }); _pop = null; return true; } return false; }
    function openPop(html, cls, x, y, swallow) {
      closePop();
      const el = document.createElement('div'), back = document.activeElement;
      el.className = 'fs-pop ' + cls; el.innerHTML = html;
      document.body.appendChild(el);
      const place = () => {
        const r = el.getBoundingClientRect();
        el.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
        el.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
      };
      place(); el._place = place;
      const out = (ev) => { if (!el.contains(ev.target)) { ev.preventDefault(); ev.stopPropagation(); closePop(); } };
      _pop = { el, out, back };
      // A long press ends in a synthetic click that would land on the menu.
      if (swallow) document.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true });
      setTimeout(() => { if (_pop?.el === el) document.addEventListener('click', out, true); }, swallow ? 80 : 0);
      return el;
    }

    let _showAll = false;
    function showPicker(anchor, title, done) {
      const r = anchor.getBoundingClientRect();
      const el = openPop(`<div class="fs-pick-h">${esc(title)}<input type="search" placeholder="Search: pay, wait, approve…" aria-label="Search steps"></div><div class="fs-pick-l"></div>`, 'fs-pick', r.left, r.bottom + 6);
      const inp = el.querySelector('input'), list = el.querySelector('.fs-pick-l');
      const draw = () => {
        const q = inp.value.trim().toLowerCase(), all = _showAll || !!q || _modeAtLeast('advanced');
        const items = (PRESETS.workflow || []).map((p, i) => { const key = _kindKey({ type: 'workflow' }, p.spec || {}); return { i, g: p.g, label: p.label, key, d: /Refund/.test(p.label) ? 'Gives the escrow money back instead of paying it out' : about(key) }; })
          .filter(x => (all || SIMPLE_ACTION_KINDS.has(x.key)) && (!q || (x.label + ' ' + x.d + ' ' + x.key).toLowerCase().includes(q)));
        list.innerHTML = PRESET_GROUPS.map(G => {
          const own = items.filter(x => x.g === G.g);
          return own.length ? `<div class="fs-pick-g">${esc(G.l)}</div>` + own.map(x => `<button type="button" class="fs-pick-i" data-i="${x.i}"><b>${esc(x.label)}</b><small>${esc(x.d)}</small></button>`).join('') : '';
        }).join('') + (items.length ? '' : '<div class="fs-pick-g">Nothing like that. Try "wait", "pay" or "ask".</div>')
          + (all ? '' : '<button type="button" class="fs-pick-i" data-all><b>Show every kind of step</b><small>Branches, contracts, loops and data</small></button>');
        list.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { closePop(); done(Number(b.dataset.i)); });
        const more = list.querySelector('[data-all]');
        if (more) more.onclick = () => { _showAll = true; draw(); };
      };
      inp.oninput = draw;
      inp.onkeydown = (e) => { if (e.key === 'Enter') list.querySelector('[data-i]')?.click(); else if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('button')?.focus(); } };
      list.onkeydown = (e) => {
        const b = [...list.querySelectorAll('button')], at = b.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); b[Math.min(at + 1, b.length - 1)]?.focus(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); (at <= 0 ? inp : b[at - 1]).focus(); }
      };
      draw(); el._place();   // its height is known only now
      if (!_isPhone()) inp.focus();
    }

    function menu(brd, node, x, y, touch) {
      if (!node) return;
      const S = getS(), root = node.id === brd.rootId, edit = canEdit(brd) && _canWrite(brd, node.id);
      if (touch) { try { navigator.vibrate?.(12); } catch {} }
      const m = flowOf(brd, node), st = m.byId.get(node.id), i = st ? m.steps.indexOf(st) : -1;
      const up = st && canSwap(m, i - 1), down = st && canSwap(m, i), steps = S.viewMode === 'tree';
      const it = (act, label, on = true, key = '', why = '') => `<button type="button" role="menuitem" class="mm-ctx-btn${/^del/.test(act) ? ' del' : ''}" data-ctx="${act}"${on === true ? '' : ' disabled'}${why ? ` title="${esc(why)}"` : ''}>${label}${key ? `<kbd>${key}</kbd>` : ''}</button>`;
      const after = getChildren(brd, node.id).length;
      const el = openPop(`<div class="mm-ctx-title">${_nodeIcon(node, brd)} ${esc(cut(node.title || 'Untitled', 34))}</div>
        ${it('edit', edit ? '✏️ Edit' : '👁 Open')}
        ${edit && (st ? !st.closed : true) ? it('add', '＋ Add a step after') : ''}
        ${edit && st && !isRouter(st.K.key) && st.K.key !== 'parallel' ? it('dup', '⧉ Duplicate', true, KEY + 'D') : ''}
        ${edit && st && m.steps.length > 1 ? it('up', '↑ Move up', up, 'Alt ↑', up === true ? '' : up || 'This is the first step') + it('down', '↓ Move down', down, 'Alt ↓', down === true ? '' : down || 'This is the last step') : ''}
        ${edit && !steps ? it('link', '→ Connect to…') : ''}<hr>
        ${it('view', steps ? '🗺 Show on the canvas' : '☰ Show in Steps')}
        ${edit && st && i > 0 ? it('part', '✂️ Review only from here on') : ''}
        ${edit && !root ? '<hr>' + it('del', '🗑 Delete' + (after ? '…' : ''), true, 'Del') : ''}`, 'fs-menu mm-ctxmenu', x, y, touch);
      el.setAttribute('role', 'menu');
      el.querySelectorAll('[data-ctx]').forEach(b => b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const act = b.dataset.ctx;
        closePop();
        if (act === 'add') showPicker({ getBoundingClientRect: () => ({ left: x, bottom: y }) }, `Add a step after "${cut(node.title || 'Untitled', 30)}"`, (p) => (m.consumed.has(node.id) ? insertInBranch(brd, node.id, p) : insertAfter(brd, node.id, p, m)));
        else if (act === 'link') { S.selId = node.id; S._linkFrom = node.id; const c = document.getElementById('mm-center'); if (c) _showLinkHint(c); renderRight(); }
        else if (act === 'edit') {
          S.selId = node.id; S._rightCollapsed = false;
          if (steps) select(node.id); else renderAll();
          const right = document.getElementById('mm-right');
          if (right && _isPhone()) right.classList.add('mm-open', 'mm-fullscreen');
        }
        else if (act === 'dup') duplicate(brd, node);
        else if (act === 'up') move(brd, node, -1);
        else if (act === 'down') move(brd, node, 1);
        else if (act === 'view') { S.viewMode = steps ? 'canvas' : 'tree'; S.selId = node.id; _saveView(); renderAll(); steps ? _focusNode(node.id) : select(node.id, true); }
        else if (act === 'part') _showCompileDialog(node, brd);
        else if (act === 'del') remove(brd, node);
      }));
      if (!touch) el.querySelector('[data-ctx]')?.focus();
    }
    const KEY = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '') ? '⌘' : 'Ctrl ';

    function dialog(html) {
      return new Promise((resolve) => {
        const back = document.createElement('div');
        back.className = 'fs-dlg'; back.id = 'fs-dialog';
        back.innerHTML = `<div role="dialog" aria-modal="true">${html}</div>`;
        const end = (v) => { back.remove(); resolve(v); };
        back.addEventListener('click', (e) => { if (e.target === back) end(null); else { const b = e.target.closest('[data-a]'); if (b) end(b.dataset.a); } });
        back._cancel = () => end(null);
        document.body.appendChild(back);
        back.querySelector('[data-a]')?.focus();
      });
    }
    const showKeys = () => dialog(`<h3>Keyboard shortcuts</h3><table>${[
      [KEY + 'Z', 'Undo'], [KEY + (KEY === '⌘' ? '⇧Z' : 'Y'), 'Redo'], [KEY + 'D', 'Duplicate the selected step'], ['Delete', 'Delete the selected step'],
      ['↑ ↓', 'Go to the step above or below'], ['Alt ↑ ↓', 'Move the selected step'], ['Enter', 'Open the step'], ['Esc', 'Close a window or a menu'],
    ].map(([k, t]) => `<tr><td><kbd>${k}</kbd></td><td>${t}</td></tr>`).join('')}</table><p>Right click (or a long press) on a step opens its menu.</p><button data-a="ok">Close</button>`);

    // ── Editing ──────────────────────────────────────────────────────────────
    const flowOf = (brd, node) => { let n = node; for (let i = 0; n.parentId && i < 999; i++) { const p = getNode(brd, n.parentId); if (!p) break; n = p; } return compile(brd, n); };
    const isOrder = (l, a, b) => (l.kind === 'depends_on' && l.fromId === b && l.toId === a) || (l.kind === 'sends_on' && l.fromId === a && l.toId === b);   // a runs before b
    const hold = (brd) => ({ nodes: brd.nodes.slice(), f: brd.nodes.map(n => [n, n.parentId, n.actionSpec]), links: (brd.links || []).map(l => ({ ...l })) });
    const giveBack = (brd, h) => { brd.nodes = h.nodes; brd.links = h.links; h.f.forEach(([n, p, s]) => { n.parentId = p; n.actionSpec = s; }); };

    function link(brd, a, b) {
      brd.links = brd.links || [];
      if (!brd.links.some(l => isOrder(l, a, b))) brd.links.push({ id: uid('lnk'), fromId: b, toId: a, kind: 'depends_on', createdAt: Date.now() });
    }
    function unlink(brd, a, b) {
      const had = (brd.links || []).some(l => isOrder(l, a, b));
      brd.links = (brd.links || []).filter(l => !isOrder(l, a, b));
      return had;
    }
    /** Make the compiler run the steps in this order. Links first next to the
     *  change; a flow built by hand without links needs the whole chain. */
    function settle(brd, rootId, order, near) {
      const at = new Map(order.map((id, i) => [id, i])), slots = [], own = [];
      brd.nodes.forEach((n, i) => { if (at.has(n.id)) { slots.push(i); own.push(n); } });
      own.sort((a, b) => at.get(a.id) - at.get(b.id));
      slots.forEach((s, i) => { brd.nodes[s] = own[i]; });
      const same = () => { const m = compile(brd, getNode(brd, rootId)); return m.steps.length === order.length && m.steps.every((s, i) => s.node.id === order[i]) ? m : null; };
      near.forEach(([a, b]) => link(brd, a, b));
      let m = same();
      if (!m) { for (let i = 1; i < order.length; i++) link(brd, order[i - 1], order[i]); m = same(); }
      return m;
    }
    /** Every step not named in `except` must still be followed by the same one. */
    const kept = (before, after, except) => [...before.succ].every(([id, nx]) => except.has(id) || !after.succ.has(id) || after.succ.get(id) === nx);

    function commit(brd, touched, sel, label) {
      const t = Date.now();
      touched.forEach(n => { n.updatedAt = t; if (!n._changeKind) n._changeKind = 'updated'; });
      brd.updatedAt = Math.max(t, (brd.updatedAt || 0) + 1);
      _nextLabel = label; _gesture = t;
      if (sel !== undefined) getS().selId = sel;
      saveBoards(getS().boards);
      renderAll();
      if (sel) getS().viewMode === 'tree' ? select(sel, true) : _focusNode(sel);
    }
    function fresh(presetIdx) {
      const p = (PRESETS.workflow || [])[presetIdx], n = mkNode(null, 'workflow');
      if (p) {
        const spec = JSON.parse(JSON.stringify(p.spec || {}));
        if (p.fillMyAddr && !spec.toAddr) spec.toAddr = _myAddr() || '';
        // A new router's example targets are words, not steps: leave them empty.
        if (spec.kind === 'branch') { if (Array.isArray(spec.cases)) spec.cases.forEach(c => { c.goto = ''; }); else for (const k of Object.keys(spec.cases || {})) spec.cases[k] = ''; spec.else = ''; }
        n.actionSpec = JSON.stringify(spec);
        n.title = String(p.label).replace(/^[^\p{L}\p{N}]+/u, '').trim() || n.title;
      }
      n._changeKind = 'created';
      return n;
    }
    const told = (brd, n, kind) => { try { _broadcastEdit(brd, n.id, kind)?.catch?.(() => {}); } catch {} };
    const cannot = () => { _toast('That would change the order of other steps, so nothing was changed. Try it on the canvas.', '↩️'); return null; };

    function insertAfter(brd, prevId, preset, m0) {
      const P = getNode(brd, prevId), m = m0 || flowOf(brd, P), h = hold(brd);
      const N = typeof preset === 'object' ? preset : fresh(preset);
      const ids = m.steps.map(s => s.node.id), at = ids.indexOf(prevId), C = ids[at + 1] ? getNode(brd, ids[at + 1]) : null;
      const box = m.byId.get(prevId)?.K.key === 'parallel';
      N.parentId = box ? P.parentId : P.id;
      if (C && C.parentId === P.id && !box) C.parentId = N.id;
      brd.nodes.splice(brd.nodes.indexOf(P) + 1, 0, N);
      if (C) unlink(brd, P.id, C.id);
      const order = [...ids.slice(0, at + 1), N.id, ...ids.slice(at + 1)];
      const near = [...(at >= 0 || (brd.links || []).length ? [[P.id, N.id]] : []), ...(C ? [[N.id, C.id]] : [])];
      const after = settle(brd, m.root.id, order, near);
      const st = m.byId.get(prevId);
      if (!after || !kept(m, after, new Set([prevId])) || (st && !st.closed && after.succ.get(N.id) !== st.next && !after.byId.get(N.id).closed)) { giveBack(brd, h); return cannot(); }
      commit(brd, C ? [N, C] : [N], N.id, `add "${N.title}"`);
      told(brd, N, 'created');
      return N;
    }
    function addAtEnd(brd, preset) {
      const m = model(brd), last = m.steps[m.steps.length - 1];
      if (last && !last.closed) return insertAfter(brd, last.node.id, preset, m);
      if (!last) return insertAfter(brd, brd.rootId, preset, m);
      // The last step only sends the flow elsewhere: a step after it is reached by picking it there.
      const h = hold(brd), N = fresh(preset);
      N.parentId = last.node.id; brd.nodes.push(N);
      const after = settle(brd, m.root.id, [...m.steps.map(s => s.node.id), N.id], [[last.node.id, N.id]]);
      if (!after || !kept(m, after, new Set())) { giveBack(brd, h); return cannot(); }
      commit(brd, [N], N.id, `add "${N.title}"`);
      _toast(`Nothing leads to this step yet. Pick it as a route in step ${last.n}.`, 'ℹ️');
      told(brd, N, 'created');
      return N;
    }
    function setAt(spec, path, v) { let o = spec; for (const k of path.slice(0, -1)) o = o[k]; o[path[path.length - 1]] = v; }

    const prevOf = (m, st) => m.steps[m.steps.indexOf(st) - 1]?.node.id || m.root.id;
    /** A step that runs only on this answer, then goes on to where the answer led. */
    function insertOnRoute(brd, st, i, preset, m) {
      const h = hold(brd), rt = st.routes[i], N = typeof preset === 'object' ? preset : fresh(preset);
      const ids = m.steps.map(s => s.node.id), T = rt.at && rt.at !== 'END' ? rt.at : null;
      const spec = _sheetSpec(st.node);
      if (isGo(spec)) return insertAfter(brd, prevOf(m, st), N, m);
      setAt(spec, rt.path, N.id);
      st.node.actionSpec = JSON.stringify(spec);
      const at = T ? ids.indexOf(T) : ids.length, prev = ids[at - 1] || m.root.id, tn = T && getNode(brd, T);
      N.parentId = tn ? tn.parentId : prev;
      if (tn && tn.parentId !== st.node.id && at > ids.indexOf(st.node.id)) tn.parentId = N.id;
      brd.nodes.push(N);
      if (T) unlink(brd, prev, T);
      const order = (x) => [...ids.slice(0, at), ...x, ...ids.slice(at)], kids = brd.links;
      const good = (a) => a && kept(m, a, new Set()) && (a.byId.get(N.id)?.closed || a.succ.get(N.id) === (T || 'END'));
      let after = settle(brd, m.root.id, order([N.id]), [[prev, N.id], ...(T ? [[N.id, T]] : [])]);
      if (!good(after) && T) {
        // Other routes lead to that step too, so the compiler will not let the flow
        // simply run into it: say it with a step of its own, "go on to".
        const G = mkNode(N.id, 'workflow');
        G.title = 'Go on'; G._changeKind = 'created';
        G.actionSpec = JSON.stringify({ kind: 'branch', mode: 'conditions', cases: [{ when: ALWAYS, goto: T }], else: T });
        if (tn.parentId === N.id) tn.parentId = G.id;
        brd.links = kids.filter(l => !isOrder(l, N.id, T));
        brd.nodes.push(G);
        after = settle(brd, m.root.id, order([N.id, G.id]), [[prev, N.id], [N.id, G.id], [G.id, T]]);
        if (after && after.succ.get(N.id) === G.id && kept(m, after, new Set())) told(brd, G, 'created'); else after = null;
      } else if (!good(after)) after = null;
      if (!after) { giveBack(brd, h); return cannot(); }
      commit(brd, [N, st.node], N.id, `add "${N.title}"`);
      told(brd, N, 'created'); told(brd, st.node, 'updated');
      return N;
    }
    function insertInBranch(brd, prevId, preset) {
      const P = getNode(brd, prevId), N = fresh(preset), top = _sheetSpec(P)?.kind === 'parallel';
      if (!top) getChildren(brd, P.id).forEach(k => { k.parentId = N.id; });
      N.parentId = P.id;
      brd.nodes.splice(brd.nodes.indexOf(P) + 1, 0, N);
      commit(brd, [N], N.id, `add "${N.title}"`);
      told(brd, N, 'created');
      return N;
    }
    function duplicate(brd, node) {
      const m = flowOf(brd, node), st = m.byId.get(node.id);
      if (!st || isRouter(st.K.key) || st.K.key === 'parallel') { _toast('A step that only splits the flow cannot be duplicated.', 'ℹ️'); return null; }
      const N = mkNode(null, node.type);
      for (const k of ['note', 'tone', 'size', 'actionSpec', 'entityRef', 'targetAddr', 'geo', 'img']) if (node[k] != null) N[k] = node[k];
      N.title = (node.title || 'Untitled') + ' (copy)'; N._changeKind = 'created';
      return insertAfter(brd, node.id, N, m);
    }

    /** true, or the reason why steps i and i+1 cannot change places. */
    function canSwap(m, i) {
      const a = m.steps[i], b = m.steps[i + 1];
      if (!a || !b) return '';
      if (isRouter(a.K.key) || isRouter(b.K.key) || a.closed) return 'A step that picks the route stays where it is';
      if (a.next !== b.node.id || a.jump || b.into.length || a.into.length) return 'Another route leads here, so the order is fixed';
      const outs = [...(a.raw.extract || []).map(e => e?.key), ...(a.raw.fields || []).map(f => f?.key), ...(a.K.key === 'transform' ? (a.raw.transforms || []).map(t => t?.key || t?.set) : [])].filter(Boolean);
      const used = String(b.node.actionSpec || '');
      if (outs.some(k => used.includes(`{{${k}`) || used.includes(`"${k}"`))) return `Step ${b.n} uses what step ${a.n} finds out`;
      return true;
    }
    function move(brd, node, dir) {
      const m = flowOf(brd, node), x = m.steps.findIndex(s => s.node.id === node.id), i = dir < 0 ? x - 1 : x;
      if (x < 0) return false;
      const ok = canSwap(m, i);
      if (ok !== true) { if (ok) _toast(ok + '.', 'ℹ️'); return false; }
      const h = hold(brd), ids = m.steps.map(s => s.node.id), A = getNode(brd, ids[i]), B = getNode(brd, ids[i + 1]);
      const p = ids[i - 1], c = ids[i + 2], C = c && getNode(brd, c);
      if (B.parentId === A.id) { B.parentId = A.parentId; A.parentId = B.id; if (C && C.parentId === B.id) C.parentId = A.id; }
      unlink(brd, A.id, B.id);
      const near = [[B.id, A.id]];
      if (p && unlink(brd, p, A.id)) near.unshift([p, B.id]);
      if (c && unlink(brd, B.id, c)) near.push([A.id, c]);
      if (!p && unlink(brd, m.root.id, A.id)) near.unshift([m.root.id, B.id]);
      const order = ids.slice(); order[i] = B.id; order[i + 1] = A.id;
      const after = settle(brd, m.root.id, order, near);
      const b0 = m.steps[i + 1];
      if (!after || !kept(m, after, new Set([p, A.id, B.id])) || after.succ.get(B.id) !== A.id || after.succ.get(A.id) !== b0.next) { giveBack(brd, h); cannot(); return false; }
      commit(brd, [A, B], node.id, `move "${node.title}"`);
      told(brd, node, 'updated');
      return true;
    }

    /** Replace every route that names this step; returns the steps changed. */
    function retarget(brd, node, toId) {
      const hit = new Set(), t = (node.title || '').trim().toLowerCase();
      const is = (v) => typeof v === 'string' && (v === node.id || (t && v.trim().toLowerCase() === t));
      const walk = (o, inCases) => {
        let n = 0;
        for (const k of Object.keys(o || {})) {
          if (is(o[k]) && (ROUTE_KEYS.includes(k) || inCases)) { if (toId) o[k] = toId; n++; }
          else if (o[k] && typeof o[k] === 'object') n += walk(o[k], k === 'cases');
        }
        return n;
      };
      for (const n of brd.nodes) {
        if (n.id === node.id || !n.actionSpec) continue;
        const s = _sheetSpec(n);
        if (s && walk(s, false)) { hit.add(n); if (toId) n.actionSpec = JSON.stringify(s); }
      }
      return hit;
    }
    function removeOne(brd, node, m) {
      const st = m.byId.get(node.id), h = hold(brd), ids = m.steps.map(s => s.node.id), at = ids.indexOf(node.id);
      const p = at > 0 ? ids[at - 1] : null, c = at >= 0 ? ids[at + 1] : null;
      const next = st?.next && st.next !== 'END' ? st.next : null;
      const routed = retarget(brd, node, next);
      getChildren(brd, node.id).forEach(k => { k.parentId = node.parentId; });
      const wasLinked = (brd.links || []).some(l => ORDER_KINDS.includes(l.kind) && (l.fromId === node.id || l.toId === node.id));
      brd.nodes = brd.nodes.filter(n => n.id !== node.id);
      brd.links = (brd.links || []).filter(l => l.fromId !== node.id && l.toId !== node.id);
      if (!st) return { h, ok: true, routed };
      const after = settle(brd, m.root.id, ids.filter(id => id !== node.id), wasLinked && c ? [[p || m.root.id, c]] : []);
      // Whatever led to the deleted step now leads to the one after it; the rest must not move.
      const ok = !!after && [...m.succ].every(([id, nx]) => id === node.id || !after.succ.has(id) || after.succ.get(id) === (nx === node.id ? st.next : nx));
      return { h, ok, routed, next, lost: !next && routed.size };
    }
    async function remove(brd, node) {
      if (!node || node.id === brd.rootId || !canEdit(brd) || !_canWrite(brd, node.id)) return;
      const count = (id) => getChildren(brd, id).reduce((s, k) => s + 1 + count(k.id), 0);
      const below = count(node.id), m = flowOf(brd, node), st = m.byId.get(node.id), box = st?.K.key === 'parallel';
      if (box) {
        if (below && await dialog(`<h3>Delete "${esc(cut(node.title || 'Untitled', 50))}"?</h3><p>Its branches go with it: ${plural(below, 'step')}. You can undo this.</p><button data-a="y" class="del">Delete it with its branches</button><button data-a="">Keep it</button>`) !== 'y') return;
        _nextLabel = `delete "${node.title}"`; _gesture = Date.now();
        _deleteNodeCascade(brd, node);
        return;
      }
      if (below) {
        const a = await dialog(`<h3>Delete "${esc(cut(node.title || 'Untitled', 50))}"?</h3>
          <button data-a="one">Only this step<small>The steps before and after it are joined up.</small></button>
          <button data-a="all" class="del">This step and everything after it<small>${plural(below + 1, 'card')} in total.</small></button>
          <button data-a="">Cancel</button><p style="margin:10px 0 0;color:var(--c-text3,#8b949e)">Either way you can undo it.</p>`);
        if (!a) return;
        if (a === 'all') {
          _nextLabel = `delete ${plural(below + 1, 'card')}`; _gesture = Date.now();
          _deleteNodeCascade(brd, node);
          _toast(`${plural(below + 1, 'card')} deleted. ${KEY}Z brings them back.`, '🗑');
          return;
        }
      }
      const r = removeOne(brd, node, m);
      if (!r.ok) {
        const a = await dialog(`<h3>This step holds the routes together</h3><p>Without "${esc(cut(node.title || 'Untitled', 50))}" other steps will run in a different order: steps that were alternatives may run one after another. Check the list after deleting.</p><button data-a="y" class="del">Delete it anyway</button><button data-a="">Keep it</button>`);
        if (a !== 'y') { giveBack(brd, r.h); renderAll(); return; }
      }
      commit(brd, [...r.routed], null, `delete "${node.title}"`);
      r.routed.forEach(n => { if (r.next) told(brd, n, 'updated'); });
      _toast(r.lost ? `Deleted. ${plural(r.routed.size, 'step')} still point${r.routed.size === 1 ? 's' : ''} at it: choose where ${r.routed.size === 1 ? 'it goes' : 'they go'} now.` : `Deleted. ${KEY}Z brings it back.`, '🗑');
    }

    // ── Undo ─────────────────────────────────────────────────────────────────
    // A step back is a set of per-field differences, not a copy of the board: a
    // field somebody else (or a finished transaction) has changed since is left
    // alone. What was sent to the chain cannot be undone and is never touched.
    let base = null, muted = false, _gesture = 0, _nextLabel = '';
    const past = new Map(), future = new Map();
    const skip = (k) => k.charCodeAt(0) === 95 || k === 'updatedAt' || k === 'createdAt' || k === 'txRef';
    const strip = (n) => { const o = {}; for (const k of Object.keys(n)) if (!skip(k)) o[k] = n[k]; return JSON.stringify(o); };
    const snap = (b) => ({ id: b.id, nodes: new Map(b.nodes.map(n => [n.id, strip(n)])), links: new Map((b.links || []).map(l => [l.id || [l.fromId, l.toId, l.kind].join('>'), JSON.stringify(l)])), order: b.nodes.map(n => n.id).join() });
    let baseRef = null;
    const rebase = () => { baseRef = getS() && board(); base = baseRef ? snap(baseRef) : null; };
    const track = (b) => { if (b && b !== baseRef) rebase(); };
    const delta = (a, b) => { const d = {}; for (const [k, v] of a) if (b.get(k) !== v) d[k] = [v, b.get(k) ?? null]; for (const [k, v] of b) if (!a.has(k)) d[k] = [null, v]; return d; };

    /** Called by saveBoards before every write. */
    function hist() {
      const b = getS() && board();
      if (!b) return;
      if (b !== baseRef) { rebase(); return; }
      const now = snap(b), p = { nodes: delta(base.nodes, now.nodes), links: delta(base.links, now.links), order: base.order !== now.order ? [base.order, now.order] : null, ts: Date.now(), label: _nextLabel };
      base = now; _nextLabel = '';
      const ids = Object.keys(p.nodes);
      if ((!ids.length && !Object.keys(p.links).length && !p.order) || muted || p.ts - _gesture > GESTURE_MS) return;
      if (!p.label) p.label = ids.length === 1 ? (([a, z]) => (a ? z ? 'edit' : 'delete' : 'add') + ` "${JSON.parse(z || a).title || 'Untitled'}"`)(p.nodes[ids[0]]) : ids.length ? `change ${ids.length} steps` : 'change a connection';
      const st = past.get(b.id) || past.set(b.id, []).get(b.id), last = st[st.length - 1];
      future.delete(b.id);
      const plain = (q) => !q.order && !Object.keys(q.links).length && Object.values(q.nodes).every(([a, z]) => a && z);
      if (last && p.ts - last.ts < MERGE_MS && plain(last) && plain(p) && Object.keys(last.nodes).join() === ids.join()) {
        for (const id of ids) last.nodes[id][1] = p.nodes[id][1];
        last.ts = p.ts;
      } else { st.push(p); if (st.length > UNDO_MAX) st.shift(); }
      syncUndo();
    }
    function foreign(fn) { const was = muted; muted = true; try { return fn(); } finally { muted = was; } }

    function step(from, to, dir) {
      const S = getS(), b = S && board();
      if (!b || !canEdit(b)) return false;
      const st = from.get(b.id) || [], p = st.pop();
      if (!p) return false;
      const A = dir < 0 ? 1 : 0, Z = dir < 0 ? 0 : 1, t = Date.now();
      let left = 0;
      for (const [id, d] of Object.entries(p.nodes)) {
        const was = d[A], will = d[Z], n = getNode(b, id);
        if (will == null) {
          if (n && strip(n) !== was) { left++; continue; }   // it has been changed since: keep it
          b.nodes = b.nodes.filter(x => x.id !== id);
          if (n) told(b, n, 'deleted');
        } else if (was == null) {
          if (!n) b.nodes.push({ createdAt: t, txRef: null, ...JSON.parse(will), updatedAt: t, _changeKind: 'created' });
        } else if (n) {
          const o = JSON.parse(was), w = JSON.parse(will);
          for (const k of new Set([...Object.keys(o), ...Object.keys(w)])) {
            const a = JSON.stringify(o[k]), z = JSON.stringify(w[k]);
            if (a === z) continue;
            if (JSON.stringify(n[k]) !== a) { left++; continue; }
            if (z === undefined) delete n[k]; else n[k] = w[k];
          }
          n.updatedAt = t; n._changeKind = n._changeKind || 'updated';
          told(b, n, 'updated');
        }
      }
      const idOf = (l) => l.id || [l.fromId, l.toId, l.kind].join('>');
      b.links = b.links || [];
      for (const [id, d] of Object.entries(p.links)) {
        b.links = b.links.filter(l => idOf(l) !== id);
        if (d[Z] != null) b.links.push(JSON.parse(d[Z]));
      }
      if (p.order) {
        const at = new Map(p.order[Z].split(',').map((id, i) => [id, i]));
        const pos = new Map(b.nodes.map((n, i) => [n.id, at.has(n.id) ? at.get(n.id) : 1e6 + i]));
        b.nodes.sort((x, y) => pos.get(x.id) - pos.get(y.id));
      }
      const live = new Set(b.nodes.map(n => n.id));
      b.links = b.links.filter(l => live.has(l.fromId) && live.has(l.toId));
      b.nodes.forEach(n => { if (n.parentId && !live.has(n.parentId)) n.parentId = b.rootId; });
      if (S.selId && !live.has(S.selId)) S.selId = null;
      b.updatedAt = Math.max(t, (b.updatedAt || 0) + 1);
      (to.get(b.id) || to.set(b.id, []).get(b.id)).push({ ...p, ts: 0 });
      foreign(() => saveBoards(S.boards));
      renderAll();
      _toast((dir < 0 ? 'Undone: ' : 'Redone: ') + p.label + (left ? '. Some of it has changed since and was left as it is.' : ''), dir < 0 ? '↶' : '↷');
      return true;
    }
    const undo = () => step(past, future, -1), redo = () => step(future, past, 1);
    const top = (s) => { const b = getS() && board(), l = b && s.get(b.id); return l?.length ? l[l.length - 1].label : ''; };
    const undoHtml = () => `<button type="button" class="fs-b" data-undo aria-label="Undo">↶</button><button type="button" class="fs-b" data-redo aria-label="Redo">↷</button>`;
    function syncUndo(el = document) {
      const u = top(past), r = top(future);
      el.querySelectorAll?.('[data-undo]').forEach(b => { b.disabled = !u; b.title = u ? `Undo: ${u} (${KEY}Z)` : 'Nothing to undo'; });
      el.querySelectorAll?.('[data-redo]').forEach(b => { b.disabled = !r; b.title = r ? `Redo: ${r}` : 'Nothing to redo'; });
    }
    function bindUndo(el) {
      el.querySelectorAll('[data-undo]').forEach(b => { b.onclick = (e) => { e.stopPropagation(); undo(); }; });
      el.querySelectorAll('[data-redo]').forEach(b => { b.onclick = (e) => { e.stopPropagation(); redo(); }; });
      syncUndo(el);
    }
    /** The canvas gets the same two buttons, in its zoom bar. */
    // The top bar has no room for its buttons on a phone, so Review and the ⋯ menu were
    // not reachable there at all. These press the hidden originals.
    const phoneTools = () => '<button type="button" class="fs-b" data-press="mm-tools-more" title="More actions" aria-label="More actions">⋯</button><button type="button" class="fs-b pri" data-press="mm-compile-branch">Review</button>';
    const bindPhone = (el) => el.querySelectorAll('[data-press]').forEach(x => {
      const real = el.querySelector('#' + x.dataset.press);
      if (!real) x.remove(); else x.addEventListener('click', (e) => { e.stopPropagation(); real.click(); });
    });

    function canvas(el, brd) {
      track(brd);
      const tb = el.querySelector('.mm-btoolbar');
      if (tb) { tb.insertAdjacentHTML('beforeend', phoneTools().replace(/fs-b/g, 'mm-tb')); bindPhone(el); }
      const bar = el.querySelector('#mm-viewbar');
      if (!bar || !canEdit(brd)) return;
      tb?.insertAdjacentHTML('afterbegin', undoHtml().replace(/fs-b/g, 'mm-tb'));
      if (tb) bindUndo(tb);
      bar.insertAdjacentHTML('afterbegin', undoHtml().replace(/fs-b/g, 'mm-vb'));
      bindUndo(bar);
    }

    // ── Route edges on the canvas ─────────────────────────────────────────────
    // Answers and timeouts used to exist only inside the step's form: the picture
    // showed a straight line through steps that are alternatives.
    function routeEdges(brd, pos, dims, fold) {
      const m = model(brd), out = [], seen = new Set();
      for (const st of m.steps) for (const r of st.routes) {
        const a = fold(st.node.id), z = r.at && r.at !== 'END' && fold(r.at);
        if (!z || a === z || !pos[a] || !pos[z] || seen.has(a + z + r.label)) continue;
        seen.add(a + z + r.label);
        const A = pos[a], Z = pos[z], da = dims(a), dz = dims(z);
        if (![A.x, A.y, Z.x, Z.y].every(isFinite)) continue;
        const x1 = A.x + da.w * 0.6, y1 = A.y + da.h, x2 = Z.x + dz.w * 0.4, y2 = Z.y + dz.h, dip = 34 + Math.min(150, Math.abs(x2 - x1) * 0.13);
        const c = /answer in|late|time|Nobody/.test(r.label) ? '#d29922' : /fails/.test(r.label) ? '#f85149' : '#a371f7', low = Math.max(y1, y2) + dip;
        out.push(`<path class="mm-e fs-e" d="M${x1},${y1} C${x1},${low} ${x2},${low} ${x2},${y2 + 5}" stroke="${c}" stroke-width="1.5" stroke-dasharray="5 4" opacity=".85" fill="none" marker-end="url(#fs-arr)" style="color:${c}"/><text class="mm-e-lbl" x="${(x1 + x2) / 2}" y="${(y1 + y2) / 8 + low * 0.75 - 4}" fill="${c}">${esc(cut(r.label, 34))}</text>`);
      }
      return out.length ? '<defs><marker id="fs-arr" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0.6 L7.4,4 L0,7.4 Z" fill="#a371f7"/></marker></defs>' + out.join('') : '';
    }

    // ── Keys and right click ──────────────────────────────────────────────────
    const inFlows = () => getS() && document.getElementById('mm-center');
    // The window on top: ours, or one of the module's (they are all fixed, on <body>, with an id).
    function topModal() {
      const own = document.getElementById('fs-dialog');
      if (own) return own;
      return [...document.body.children].filter(e => /^mm-.*modal$|^mm-compile/.test(e.id || '') && e.style.display !== 'none').pop() || null;
    }
    function onKey(e) {
      if (!inFlows()) return;
      const S = getS(), brd = board(), modal = topModal(), t = e.target;
      const typing = t?.closest?.('input,textarea,select,[contenteditable="true"]');
      if (e.key === 'Escape') {
        if (closePop()) { e.preventDefault(); e.stopPropagation(); return; }
        if (!modal) return;
        // A window with typed text closes only by its own buttons.
        if (typing && t.value && modal.contains(t)) { t.blur(); return; }
        e.preventDefault(); e.stopPropagation();
        if (modal._cancel) modal._cancel();
        else (modal.querySelector('[aria-label="Close"],[id$="-close"],[id$="-cancel"],[id$="-skip"]') || { click: () => modal.remove() }).click();
        return;
      }
      if (modal || _pop || typing || !brd) return;
      const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase(), sel = S.selId && getNode(brd, S.selId);
      const did = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };
      if (mod && k === 'z') return did(e.shiftKey ? redo : undo);
      if (mod && k === 'y') return did(redo);
      if (!canEdit(brd) && !/^Arrow/.test(e.key) && e.key !== '?') return;
      if (mod && k === 'd' && sel) return did(() => duplicate(brd, sel));
      if (mod) return;
      const free = t === document.body || t?.closest?.('#mm-center');
      if (!free) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) return did(() => remove(brd, sel));
      if (e.key === '?') return did(showKeys);
      if (S.viewMode !== 'tree' || !/^Arrow(Up|Down)$/.test(e.key)) return;
      const dir = e.key === 'ArrowUp' ? -1 : 1;
      if (e.altKey) { if (sel) did(() => move(brd, sel, dir)); return; }
      const cards = [...document.querySelectorAll('#mm-tree-wrap .fs-card')], at = cards.findIndex(c => c.dataset.nid === S.selId);
      const nx = cards[at < 0 ? 0 : at + dir];
      if (nx) did(() => select(nx.dataset.nid, true));
    }
    function onMenu(e) {
      const c = inFlows() && e.target?.closest?.('.mm-node[data-nid],.fs-card[data-nid],.fs-mini[data-nid]');
      const n = c && board() && getNode(board(), c.dataset.nid);
      if (!n || e.target.closest('input,textarea')) return;
      e.preventDefault();
      if (!_pop) menu(board(), n, e.clientX, e.clientY);
    }
    const onGesture = () => { _gesture = Date.now(); };
    // A field still holding a template's "<ADDR:seller>": one click selects it, so a paste replaces it.
    const onFocus = (e) => { if (inFlows() && /^<[A-Z]+:[^>]+>$/.test(e.target?.value || '')) setTimeout(() => { try { e.target.select(); } catch {} }, 0); };
    // mindmap.js can be evaluated twice in one page; the older listeners must go.
    window.__bcFlowsStepsOff?.();
    const L = [['focusin', onFocus], ['keydown', onGesture], ['keydown', onKey], ['contextmenu', onMenu], ['pointerdown', onGesture], ['click', onGesture], ['input', onGesture], ['change', onGesture]];
    // Capture: an older page-wide handler used to take ⌘Z first.
    const early = (f) => f === onGesture || f === onKey;
    L.forEach(([k, f]) => document.addEventListener(k, f, early(f)));
    window.__bcFlowsStepsOff = () => L.forEach(([k, f]) => document.removeEventListener(k, f, early(f)));

    return { render, canvas, routeEdges, about, menu, remove, duplicate, move, insertAfter, insertOnRoute, addAtEnd, undo, redo, hist, foreign, rebase, model, plain,
      // For flows-map.js: the same words, so the two views never disagree.
      say: { namer, whoOf, sentence, gapsOf, isRouter, canEdit, dur, cut, cap, plural, phoneTools, bindPhone, branchesOf: (brd, n) => getChildren(brd, n.id).map(c => chain(brd, c)) } };
  }

  window.BitClawFlowsSteps = { create, version: 1 };
})();
