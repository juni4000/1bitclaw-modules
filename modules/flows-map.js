/**
 * flows-map.js — Flows: the Flow Map, a read-only picture of the flow.
 *
 * Who does what, in which order, and where each answer leads: one column per
 * person, one card per step, numbered like the Steps view and in its words. The
 * author reviews the process here with the people who are in it.
 *
 * Until 2026-12-24 the map drew the COMPILED definition: nine steps became
 * fifteen boxes ("Assign step 0 → …", "(auto) skip past escalation"), one person
 * could own two columns, and routes were called "goto". That picture is exact and
 * still here: Expert → "As compiled" (renderCompiled).
 *
 * CONTRACT
 * --------
 * window.BitClawFlowsMap.create(ctx) -> { render }. ctx is mindmap.js's own
 * closure members (parity: local-test/flows-steps-ctx-parity-test.mjs) plus
 * steps(), the api of flows-steps.js: the model and every word come from there, so
 * the two views cannot tell different stories. Nothing here edits, signs or sends.
 *
 * LINES NEVER CROSS A CARD
 * ------------------------
 * Every card has a row of its own, so the space between two rows and the space
 * between two columns are both free. A line leaves the card at the words it
 * belongs to ("No answer in 7 days →"), runs down between the columns, and enters
 * its target from above. No floating labels: the words are in the card.
 */
(function () {
  'use strict';

  const TRACK = 8;      // px between two lines that run side by side
  const AUTO = '⚙ Runs by itself';

  const CSS = `
  .mm-flow-scroll{position:absolute;inset:0;top:44px;overflow:auto;padding:12px}
  .mm-flow-grid{position:relative;display:grid;gap:26px 18px;align-items:start;min-width:min-content;padding-bottom:40px}
  .mm-flow-svg{position:absolute;top:0;left:0;pointer-events:none;overflow:visible;z-index:0}
  .mm-flow-lane-h{position:sticky;top:0;z-index:2;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:7px;padding:5px 9px;font-size:11px;font-weight:700;color:var(--c-text2,#c9d1d9);text-align:center;font-family:monospace}
  .mm-flow-box{position:relative;z-index:1;background:var(--c-bg2,#161b22);border:1px solid var(--c-border,#30363d);border-radius:7px;padding:6px 9px;font-size:11px;color:var(--c-text,#e6edf3);cursor:pointer;max-width:280px;justify-self:center;line-height:1.35}
  .mm-flow-box:hover{border-color:var(--c-accent,#7c3aed)}
  .mm-flow-gw{border-color:#a78bfa;border-style:solid;background:rgba(167,139,250,.07)}
  .mm-flow-syn{opacity:.62;border-style:dotted}
  .mm-flow-end{background:none;border:2px solid var(--c-text3,#8b949e);border-radius:999px;justify-self:center;cursor:default;font-weight:700;color:var(--c-text3)}
  .mm-flow-sel{box-shadow:0 0 0 2px var(--c-accent,#7c3aed)}
  .mm-flow-sim{box-shadow:0 0 0 2px #2ea04366;background:rgba(46,160,67,.12)}
  .mm-flow-idx{display:inline-block;min-width:16px;font-size:9px;color:var(--c-text3);font-family:monospace}
  .mm-flow-badges{display:block;margin-top:2px;font-size:9px;color:var(--c-text3)}
  .mm-flow-e-next{fill:none;stroke:var(--c-text3,#8b949e);stroke-width:1.4;color:var(--c-text3,#8b949e)}
  .mm-flow-e-goto{fill:none;stroke:#a78bfa;stroke-width:1.4;stroke-dasharray:5 3;color:#a78bfa}
  .mm-flow-e-else{fill:none;stroke:#8b949e;stroke-width:1.2;stroke-dasharray:2 3;color:#8b949e}
  .mm-flow-e-tout{fill:none;stroke:#f59e0b;stroke-width:1.4;stroke-dasharray:6 3;color:#f59e0b}
  .mm-flow-e-err{fill:none;stroke:#f85149;stroke-width:1.4;stroke-dasharray:2 3;color:#f85149}
  .mm-flow-e-data{fill:none;stroke:#14b8a6;stroke-width:1.1;stroke-dasharray:2 4;opacity:.65;color:#14b8a6}
  .mm-flow-st-done{border-color:#22c55e}
  .mm-flow-st-fail{border-color:#f85149;box-shadow:0 0 0 1px rgba(248,81,73,.4)}
  .mm-flow-st-cur{border-color:#f59e0b;box-shadow:0 0 0 1px rgba(245,158,11,.45)}
  .mm-flow-elbl{font-size:8px;fill:var(--c-text3,#8b949e);text-anchor:middle;font-family:monospace}
  .fm-head{max-width:760px;margin:0 0 14px;position:sticky;left:0}
  .fm-head h2{margin:0;font-size:16px;font-weight:750;color:var(--c-text,#e6edf3)}
  .fm-head p{margin:3px 0 0;font-size:12px;line-height:1.45;color:var(--c-text3,#8b949e)}
  .fm-key{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:7px;font-size:11.5px;color:var(--c-text2,#adbac7)}
  .fm-key span::before{content:'';display:inline-block;width:20px;margin-right:6px;vertical-align:middle;border-top:2px solid var(--k)}
  .fm-key .late::before,.fm-key .fail::before{border-top-style:dashed}
  .fm-tog{display:inline-flex;margin-top:9px;border:1px solid var(--c-border,#30363d);border-radius:7px;overflow:hidden}
  .fm-tog button{border:none;background:none;color:var(--c-text2,#adbac7);font:inherit;font-size:12px;padding:6px 11px;cursor:pointer}
  .fm-tog button[aria-pressed=true]{background:var(--c-bg3,#21262d);color:var(--c-text,#e6edf3);font-weight:650}
  .fm-grid{position:relative;display:grid;row-gap:32px;align-items:start;width:max-content;padding:0 4px 90px}
  .mm-flow-lane-h.fm-lane{position:sticky;top:-12px;z-index:3;font-family:inherit;padding:7px 10px;border-radius:8px;background:var(--c-bg3,#21262d);border:1px solid var(--c-border,#30363d);font-size:12.5px;font-weight:650;color:var(--c-text,#e6edf3);text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;align-self:stretch;display:flex;align-items:center;justify-content:center;gap:4px}
  .fm-strip{align-self:stretch;margin-top:-26px;border-radius:10px;background:var(--c-bg2,#161b22);opacity:.45}
  .fm-svg{position:absolute;top:0;left:0;pointer-events:none;overflow:visible;z-index:1}
  .fm-svg path{fill:none;stroke-width:1.7;stroke:var(--c-text3,#8b949e);color:var(--c-text3,#8b949e)}
  .fm-svg .fm-e-route{stroke:#7aa7f0;color:#7aa7f0}
  .fm-svg .fm-e-late{stroke:#e0a030;color:#e0a030;stroke-dasharray:6 4}
  .fm-svg .fm-e-fail{stroke:#f0655c;color:#f0655c;stroke-dasharray:3 4}
  .fm-svg defs path{fill:currentColor;stroke:none}
  .fm-grid.focus .fm-svg path{opacity:.2}
  .fm-grid.focus .fm-svg path.on{opacity:1;stroke-width:2.4}
  .fm-card{position:relative;z-index:2;padding:9px 11px;border-radius:10px;border:1px solid var(--c-border2,#484f58);background:var(--c-bg,#0d1117);cursor:pointer;text-align:left}
  .fm-card:hover{border-color:var(--c-accent,#58a6ff)}
  .fm-card:focus-visible{outline:2px solid var(--c-accent,#58a6ff);outline-offset:2px}
  .fm-card.router{border-style:dashed}
  .fm-card.mm-flow-sim{background:#12261a}
  .fm-t{display:flex;gap:7px;font-size:13px;font-weight:650;line-height:1.3;color:var(--c-text,#e6edf3);overflow-wrap:anywhere}
  .fm-t b{flex:none;min-width:19px;height:19px;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:10.5px;background:var(--c-bg3,#21262d);color:var(--c-text2,#adbac7)}
  .fm-s{margin-top:4px;font-size:12px;line-height:1.4;color:var(--c-text2,#adbac7);overflow-wrap:anywhere}
  .fm-c{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
  .fm-c span{font-size:11px;padding:1px 7px;border-radius:20px;border:1px solid var(--c-border,#30363d);color:var(--c-text2,#adbac7)}
  .fm-c .money{color:#f0b72f;border-color:rgba(240,183,47,.35)}
  .fm-c .warn{color:#f0883e;border-color:rgba(240,136,62,.45)}
  .fm-c .st-done{color:#3fb950;border-color:currentColor}.fm-c .st-cur{color:#e0a030;border-color:currentColor}.fm-c .st-fail{color:#f0655c;border-color:currentColor}
  .fm-r{display:flex;justify-content:space-between;gap:8px;margin:6px -11px 0;padding:4px 11px 0;border-top:1px solid var(--c-border,#30363d);font-size:11.5px;line-height:1.35;color:var(--c-text,#e6edf3)}
  .fm-r button{flex:none;max-width:52%;border:none;background:none;padding:0;font:inherit;color:var(--c-accent,#58a6ff);cursor:pointer;text-align:right}
  .fm-r button:hover{text-decoration:underline}
  .fm-r em{font-style:normal;color:var(--c-text3,#8b949e)}.fm-r em.bad{color:#f0883e}
  .fm-end{margin-top:6px;font-size:11.5px;color:var(--c-text3,#8b949e)}
  .fm-br{margin:6px 0 0;padding:0 0 0 17px;font-size:11.5px;line-height:1.45;color:var(--c-text2,#adbac7)}
  .fm-none{padding:50px 20px;text-align:center;font-size:13px;color:var(--c-text2,#adbac7)}
  @media (max-width:760px){.fm-head p.long{display:none}.mm-flow-scroll{padding-bottom:120px}}
  `;

  function create(ctx) {
    const {
      getS, esc, getNode, _topBarHtml, _toolsForMode, _bindModeBar, _scopeRoot, _previewCompile,
      _flowResolveTarget, _rowProduces, _classifyStatus, getRuns, renderCenter, renderRight, _toast, _satFmt,
      _effectiveStepTimeout, _modeAtLeast, _isPhone, steps,
    } = ctx;

    if (!document.getElementById('fm-css')) {
      const st = document.createElement('style'); st.id = 'fm-css'; st.textContent = CSS; document.head.appendChild(st);
    }

    /** nodeId → 'done' | 'failed' | 'current', from the newest published run. By node
     *  id through the published definition, never by row number: a flow edited after
     *  publishing must not colour the wrong step. */
    function runOf(brd) {
      const out = {};
      try {
        const runs = getRuns();
        let best = null;
        for (const x of brd._headlessWfs || []) {
          const w = x?.wfId && runs[x.wfId];
          if (w?.def?.steps && (!best || (w.lastTs || 0) > (best.lastTs || 0))) best = w;
        }
        for (const [i, st] of Object.entries(best?.steps || {})) {
          const def = best.def.steps[Number(i)];
          if (!def?.nodeId) continue;
          const ph = _classifyStatus(st?.status || '').phase, now = ph === 'failed' || ph === 'stopped' ? 'failed' : ph === 'completed' ? 'done' : 'current';
          // One step can compile to several rows (ask + wait): it is done when all of them are.
          const was = out[def.nodeId];
          out[def.nodeId] = !was || was === now ? now : was === 'failed' || now === 'failed' ? 'failed' : 'current';
        }
      } catch {}
      return out;
    }

    // ── Steps | As compiled (Expert only) ────────────────────────────────────
    const canRaw = () => _modeAtLeast('expert');
    function toggleHtml(raw, note) {
      if (!canRaw()) return '';
      return `<div class="fm-head"><div class="fm-tog" role="group" aria-label="What the map shows">
        <button type="button" data-raw="0" aria-pressed="${!raw}">Steps</button><button type="button" data-raw="1" aria-pressed="${!!raw}">As compiled</button></div>${note ? `<p>${esc(note)}</p>` : ''}</div>`;
    }
    const bindToggle = (el) => el.querySelectorAll('[data-raw]').forEach(b => b.addEventListener('click', () => { getS()._mapRaw = b.dataset.raw === '1'; renderCenter(); }));

    // ── What to draw ─────────────────────────────────────────────────────────
    /** The steps with a column each, and the lines between them. No DOM. */
    function picture(brd, root) {
      const api = steps(), say = api.say, m = api.model(brd, root.id), name = say.namer(brd);
      const lanes = [], at = new Map(), cards = [];
      let prev = null;
      m.steps.forEach((st, i) => {
        const key = st.K.key, rows = m.pv.rows.slice(st.first, st.last + 1);
        const kind = st.spec.actor?.kind, asks = ['approval', 'form_input', 'decision'].includes(key) || (kind && kind !== 'me');
        const one = key === 'wait.signal' && [].concat(st.spec.allowFrom || []).filter(Boolean);
        const quiet = say.isRouter(key) || ['join', 'catch', 'cancel'].includes(key);
        // A router asks nobody: it stands under the step whose answer it reads.
        const lane = quiet && prev ? prev : one?.length === 1 ? say.cap(name(one[0])) : asks ? say.cap(say.whoOf(st.spec, name))
          : quiet || key.startsWith('wait') || rows.every(r => r.headlessOnly) ? AUTO : 'You';
        if (!lanes.includes(lane)) lanes.push(lane);
        prev = lane;
        at.set(st.node.id, i);
        cards.push({ st, lane, rows, quiet });
      });
      lanes.sort((a, b) => (a === AUTO) - (b === AUTO));
      cards.forEach(c => { c.lane = lanes.indexOf(c.lane); });
      const lines = [];
      cards.forEach((c, i) => {
        const st = c.st, next = st.next && st.next !== 'END' ? at.get(st.next) : null;
        if (next === i + 1 && !st.jump) lines.push({ from: i, to: next, cls: 'next' });
        c.routes = st.routes.map(r => ({ ...r, cls: r.path.includes('onTimeout') ? 'late' : r.path[0] === 'onError' ? 'fail' : 'route' }));
        if (next != null && st.jump) c.routes.push({ label: 'Then', at: st.next, cls: 'route' });
        c.routes.forEach((r, k) => { if (at.has(r.at)) lines.push({ from: i, to: at.get(r.at), port: k, cls: r.cls }); });
      });
      // Which gap between the columns each line runs in, and where in that gap.
      // Lines of one kind to one step share a track: they arrive as one.
      const gaps = Array.from({ length: lanes.length + 1 }, () => []);
      for (const l of lines) {
        if (l.port == null) continue;
        const a = cards[l.from].lane, b = cards[l.to].lane;
        l.gap = b < a ? a : a + 1; l.side = b < a ? 'l' : 'r';
        const lo = Math.min(l.from, l.to), hi = Math.max(l.from, l.to), key = l.to + l.cls, g = gaps[l.gap];
        let t = g.findIndex(tr => tr.every(s => s.key === key || s.hi < lo || s.lo > hi));
        if (t < 0) { t = g.length; g.push([]); }
        g[t].push({ key, lo, hi }); l.track = t;
      }
      return { m, say, name, lanes, cards, lines, gaps, at };
    }

    /** "Uses “price” from step 3" — which earlier step a value comes from. */
    function usesOf(p) {
      const by = {}, out = new Map();
      p.cards.forEach((c, i) => c.rows.forEach(r => {
        for (const k of [...(r.flow?.extract || []).map(e => e?.key), ..._rowProduces(r.flow || {})]) if (k && !(k in by)) by[k] = i;
      }));
      p.cards.forEach((c, i) => {
        const text = JSON.stringify(c.rows.map(r => [r.flow?.record, r.flow?.cases, r.flow?.transforms])) || '';
        const l = [...new Set([...text.matchAll(/\{\{ctx\.([A-Za-z0-9_]+)\}\}/g)].map(x => x[1]))].filter(k => by[k] != null && by[k] !== i);
        if (l.length) out.set(i, l.map(k => `“${k}” from step ${by[k] + 1}`).join(', '));
      });
      return out;
    }

    const ST = { done: ['✓ Done', 'done'], failed: ['✕ Failed', 'fail'], current: ['● Now', 'cur'] };
    function cardHtml(brd, p, i, o) {
      const { st, routes, quiet, lane } = p.cards[i], { say, m } = p, n = st.node, S = getS();
      const run = o.run[n.id] || (n._txStatus === 'sent' ? 'done' : n._txStatus === 'failed' ? 'failed' : null);
      const sum = p.cards[i].rows.reduce((s, x) => s + (x.flow?.paymentOutputs || []).reduce((a, x2) => a + (Number(x2.sats) || 0), 0), 0);
      const limit = _effectiveStepTimeout(st.spec), gap = o.edit ? say.gapsOf(brd, m, st) : [];
      const chips = [
        run && `<span class="st-${ST[run][1]}">${ST[run][0]}</span>`,
        limit && !quiet && `<span title="Time limit">⏱ ${esc(say.dur(limit))}</span>`,
        sum && `<span class="money">💸 ${_satFmt(sum)}</span>`,
        gap.length && `<span class="warn" title="${esc(gap.join('\n'))}">⚠ ${esc(say.cut(gap[0], 60))}${gap.length > 1 ? ` +${gap.length - 1}` : ''}</span>`,
      ].filter(Boolean).join('');
      const go = (r) => r.at === 'END' ? '<em>the flow ends</em>' : p.at.has(r.at)
        ? `<button type="button" data-goto="${esc(r.at)}">${p.at.get(r.at) + 1}. ${esc(say.cut(m.byId.get(r.at).node.title || 'Untitled', 34))}</button>` : `<em class="bad">⚠ no step “${esc(say.cut(String(r.to), 26))}”</em>`;
      const kids = st.K.key === 'parallel' ? say.branchesOf(brd, n).map(l => `<li>${l.map(x => esc(x.title || 'Untitled')).join(' → ')}</li>`).join('') : '';
      const text = say.sentence(n, st.K.key, st.spec, p.name) || st.K.label || '', title = n.title || 'Untitled step';
      return `<div class="fm-card${quiet ? ' router' : ''}${run ? ' mm-flow-st-' + ST[run][1] : ''}${o.sim?.has(n.id) ? ' mm-flow-sim' : ''}${n.id === S.selId ? ' mm-flow-sel' : ''}" role="button" tabindex="0" data-i="${i}" data-nid="${esc(n.id)}"
        style="grid-row:${i + 2};grid-column:${lane * 2 + 2}" aria-label="Step ${i + 1}, ${esc(p.lanes[lane].replace(/^⚙ /, ''))}: ${esc(title)}. ${esc(text)}">
        <div class="fm-t"><b>${i + 1}</b><span>${esc(st.K.ico || '')} ${esc(title)}</span></div>
        ${text ? `<div class="fm-s">${esc(say.cut(text, 130))}</div>` : ''}${kids ? `<ol class="fm-br" title="These run at the same time">${kids}</ol>` : ''}
        ${o.uses.has(i) ? `<div class="fm-s">↳ Uses ${esc(o.uses.get(i))}</div>` : ''}${chips ? `<div class="fm-c">${chips}</div>` : ''}
        ${routes.map((r, k) => `<div class="fm-r" data-p="${k}"><span>${esc(r.label)}</span>${go(r)}</div>`).join('')}
        ${st.next === 'END' && !st.closed ? `<div class="fm-end">■ The flow ends here${i < p.cards.length - 1 ? ' on this route' : ''}</div>` : ''}
      </div>`;
    }

    function render(el, brd) {
      const S = getS();
      if (S._mapRaw && canRaw()) return renderCompiled(el, brd);
      const root = _scopeRoot(brd);
      const p = root ? picture(brd, root) : null, n = p?.cards.length || 0, say = p?.say;
      const bar = _topBarHtml(brd, _toolsForMode(brd), '');
      if (!n) {
        el.innerHTML = `${bar}<div class="mm-flow-scroll"><div class="fm-none">Nothing to draw yet: this flow has no steps.<br><br><button type="button" class="mm-btn" data-list>Add steps in the list</button></div></div>`;
        _bindModeBar(el);
        el.querySelector('[data-list]').addEventListener('click', () => { S.viewMode = 'tree'; renderCenter(); });
        return;
      }
      // The rehearsal keeps the rows it walked; a step is on the path when any of its rows is.
      const sim = S._simPath instanceof Set && S._simPath.size ? new Set([...S._simPath].map(i => p.m.pv.rows[i]).filter(r => r && !r.synthetic).map(r => r.node?.id)) : null;
      const o = { run: runOf(brd), sim, edit: say.canEdit(brd), uses: _modeAtLeast('advanced') ? usesOf(p) : new Map() };
      const people = p.lanes.filter(l => l !== AUTO).length, has = (c) => p.lines.some(l => l.cls === c), phone = _isPhone();
      const cols = p.gaps.map((g, i) => `${Math.max(i === 0 || i === p.lanes.length ? 6 : 20, g.length * TRACK + 14)}px`);
      // As wide as fits, so that everybody is on the screen; past that it scrolls.
      const room = (el.clientWidth || 1000) - 34 - cols.reduce((a, c) => a + parseInt(c, 10), 0);
      const w = phone ? 172 : Math.max(196, Math.min(290, Math.floor(room / p.lanes.length)));
      el.innerHTML = `${bar}
      <div class="mm-flow-scroll" id="mm-flow-scroll">
        <div class="fm-head"><h2>${esc(brd.title || root.title || 'Flow')}</h2>
          <p>${say.plural(n, 'step')} · ${people ? say.plural(people, 'person', 'people') : 'nobody has to act'}<span class="long"> · Read it from top to bottom. Each column is one person. Click a step to see its settings.</span></p>
          <div class="fm-key">${has('route') ? '<span style="--k:#7aa7f0">depends on the answer</span>' : ''}${has('late') ? '<span class="late" style="--k:#e0a030">nobody answered in time</span>' : ''}${has('fail') ? '<span class="fail" style="--k:#f0655c">the step failed</span>' : ''}${sim ? '<span style="--k:#3fb950">green cards: the route of your last rehearsal</span>' : ''}</div></div>
        ${toggleHtml(false)}
        <div class="fm-grid" id="fm-grid" style="grid-template-columns:${p.lanes.map((_, i) => `${cols[i]} ${w}px`).join(' ')} ${cols[p.lanes.length]}">
          ${p.lanes.map((_, i) => `<div class="fm-strip" style="grid-row:2/${n + 2};grid-column:${i * 2 + 2}"></div>`).join('')}
          <svg class="fm-svg" aria-hidden="true"></svg>
          ${p.lanes.map((l, i) => `<div class="mm-flow-lane-h fm-lane" style="grid-row:1;grid-column:${i * 2 + 2}" title="${esc(l)}">${l === AUTO ? '' : '👤 '}${esc(l)}</div>`).join('')}
          ${p.cards.map((_, i) => cardHtml(brd, p, i, o)).join('')}
        </div>
      </div>${phone ? `<div class="fs-pill">${say.phoneTools()}</div>` : ''}`;
      _bindModeBar(el); bindToggle(el); say.bindPhone(el);
      const grid = el.querySelector('#fm-grid'), cards = [...grid.querySelectorAll('.fm-card')];
      const focus = (i) => {
        grid.classList.toggle('focus', i != null);
        grid.querySelectorAll('.fm-svg path[data-a]').forEach(x => x.classList.toggle('on', i != null && (x.dataset.a === String(i) || x.dataset.b === String(i))));
      };
      const pick = (c, scroll) => {
        S.selId = c.dataset.nid; S._rightCollapsed = false;
        cards.forEach(x => x.classList.toggle('mm-flow-sel', x === c));
        if (scroll) { try { c.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }); } catch {} c.focus({ preventScroll: true }); }
        focus(Number(c.dataset.i)); renderRight();
      };
      cards.forEach(c => {
        c.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); pick(g ? cards.find(x => x.dataset.nid === g.dataset.goto) : c, !!g); });
        c.addEventListener('keydown', (e) => { if (e.target === c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pick(c); } });
        c.addEventListener('mouseenter', () => focus(Number(c.dataset.i)));
        c.addEventListener('mouseleave', () => { const s = cards.findIndex(x => x.classList.contains('mm-flow-sel')); focus(s < 0 ? null : s); });
      });
      draw(grid, cards, p);
      const sel = cards.findIndex(x => x.classList.contains('mm-flow-sel'));
      if (sel >= 0) focus(sel);
    }

    /** Right angles with round corners. pts: [[x, y], …], each step along one axis. */
    function path(pts) {
      const q = pts.filter((a, i) => !i || a[0] !== pts[i - 1][0] || a[1] !== pts[i - 1][1]);
      let d = `M${q[0]}`;
      for (let i = 1; i < q.length - 1; i++) {
        const [a, b, c] = [q[i - 1], q[i], q[i + 1]], len = (u, v) => Math.abs(u[0] - v[0]) + Math.abs(u[1] - v[1]);
        const r = Math.min(7, len(a, b) / 2, len(b, c) / 2), to = (u) => [b[0] + Math.sign(u[0] - b[0]) * r, b[1] + Math.sign(u[1] - b[1]) * r];
        d += `L${to(a)}Q${b} ${to(c)}`;
      }
      return d + `L${q[q.length - 1]}`;
    }
    function draw(grid, cards, p) {
      const svg = grid.querySelector('.fm-svg'), g = grid.getBoundingClientRect();
      const box = (x) => { const r = x.getBoundingClientRect(); return { l: r.left - g.left, r: r.right - g.left, t: r.top - g.top, b: r.bottom - g.top, x: (r.left + r.right) / 2 - g.left, y: (r.top + r.bottom) / 2 - g.top }; };
      const lanes = [...grid.querySelectorAll('.fm-lane')].map(box);
      const out = p.lines.map(l => {
        const a = box(cards[l.from]), b = box(cards[l.to]), y = b.t - 15;
        let pts;
        if (l.port == null) pts = [[a.x, a.b], [a.x, y], [b.x, y], [b.x, b.t - 1]];
        else {
          const row = box(cards[l.from].querySelector(`[data-p="${l.port}"]`)), left = l.gap === 0 ? 0 : lanes[l.gap - 1].r;
          const x = left + 8 + l.track * TRACK;
          pts = [[l.side === 'l' ? a.l : a.r, row.y], [x, row.y], [x, y], [b.x, y], [b.x, b.t - 1]];
        }
        return `<path class="fm-e-${l.cls}" data-a="${esc(l.from)}" data-b="${esc(l.to)}" d="${path(pts)}" marker-end="url(#fm-arr-${l.cls})"></path>`;
      });
      svg.setAttribute('width', grid.scrollWidth); svg.setAttribute('height', grid.scrollHeight);
      svg.innerHTML = `<defs>${['next', 'route', 'late', 'fail'].map(c => `<marker id="fm-arr-${c}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path class="fm-e-${c}" d="M0,0 L8,4 L0,8 z"></path></marker>`).join('')}</defs>${out.join('')}`;
    }

    // ── As compiled: exactly what the published definition holds ──────────────
    function renderCompiled(el, brd) {
      const S = getS();
      const rootNode = _scopeRoot(brd);
      if (!rootNode) { el.innerHTML = '<div style="padding:24px;color:var(--c-text3)">No flow is open.</div>'; return; }
      let preview = null;
      try { preview = _previewCompile(rootNode, brd); } catch (e) { console.warn('[mindmap] flow preview failed', e); }
      const rows = preview?.rows || [];
      const WAIT_ICON = { record: '📡', docsig: '✍️', state: '⏳', timer: '⏱', oracle: '🔮', actor_done: '👤', payment: '💰' };
      const TYPE_ICON = { branch: '🔀', transform: '🧮', parallel: '⑂', script: '⚗', notify: '📣', foreach: '🔁', sub_workflow: '🧩', payment: '💸', payment_split: '💸', escrow: '🔒', grant: '🎫', token_transfer: '⛃', form_input: '📝', contract_step: '⛓', contract_call: '⛓', wait: '⏳', approval: '✅', decision: '🗳', switch: '🧭' };
      // Lanes: distinct actor labels in first-appearance order ("me" first when present).
      const lanes = [];
      for (const r of rows) { const a = r.actor || 'me'; if (!lanes.includes(a)) lanes.push(a); }
      if (!lanes.length) lanes.push('me');
      const laneOf = (r) => lanes.indexOf(r.actor || 'me');
      const simPath = S._simPath instanceof Set ? S._simPath : null;
      const nodeRun = runOf(brd);
      const rowStatus = (r) => {
        const nid = r.flow?.nodeId || r.node?.id;
        return (nid && nodeRun[nid])
          || (r.node?._txStatus === 'sent' ? 'done' : r.node?._txStatus === 'failed' ? 'failed' : null);
      };
      const boxes = rows.map((r, i) => {
        const f = r.flow || {};
        const st = rowStatus(r);
        const stCls = st ? ` mm-flow-st-${st === 'current' ? 'cur' : st === 'failed' ? 'fail' : 'done'}` : '';
        const stIcon = st === 'done' ? ' ✅' : st === 'failed' ? ' ❌' : st === 'current' ? ' ▶' : '';
        const icon = r.type === 'wait' ? (WAIT_ICON[f.waitKind] || '⏳') : (TYPE_ICON[r.type] || '▫');
        const badges = [
          r.headlessOnly ? '<span title="headless-only">🛰</span>' : '',
          f.humanGate ? '<span title="human confirmation gate">🤝</span>' : '',
          f.retry ? '<span title="retry configured">↻</span>' : '',
          f.onTimeout != null && f.onTimeout !== '' ? '<span title="onTimeout escalation — where the flow goes when this step runs out of time">⏱→</span>' : '',
          f.onError != null && f.onError !== '' ? '<span style="color:#f85149" title="onError branch — where the flow goes when this step fails">✗→</span>' : '',
          f.join ? `<span title="parallel join">join=${esc(String(f.join))}</span>` : '',
          r.error ? '<span style="color:#f85149" title="does not compile">⚠</span>' : '',
        ].filter(Boolean).join(' ');
        const isGateway = r.type === 'branch' || r.type === 'parallel' || r.type === 'switch';
        const sim = simPath && simPath.has(i) ? ' mm-flow-sim' : '';
        return `<div class="mm-flow-box${isGateway ? ' mm-flow-gw' : ''}${r.synthetic ? ' mm-flow-syn' : ''}${sim}${stCls}" id="mm-flow-b${i}" data-flow-node="${esc(f.nodeId || (!r.synthetic && r.node?.id) || '')}"
          style="grid-row:${i + 2};grid-column:${laneOf(r) + 1}" title="${esc((r.node?.title || '') + (f.waitKind ? ' · gate: ' + f.waitKind : '') + (st ? ' · run: ' + st : ''))}">
          <span class="mm-flow-idx">${i + 1}</span> ${/^\p{Extended_Pictographic}/u.test(r.label || '') && !r.error ? '' : icon + ' '}${esc(String(r.error ? (r.node.title || r.node.id) : r.label).slice(0, 46))}${stIcon}
          ${badges ? `<span class="mm-flow-badges">${badges}</span>` : ''}
        </div>`;
      }).join('');
      el.innerHTML = `
        ${_topBarHtml(brd, _toolsForMode(brd), '')}
        <div class="mm-flow-scroll" id="mm-flow-scroll">
          ${toggleHtml(true, `${rows.length} compiled steps in ${lanes.length} lanes: exactly what is written into the published definition. Click one to inspect it.`)}
          <div class="mm-flow-grid" id="mm-flow-grid" style="grid-template-columns:repeat(${lanes.length}, minmax(220px, 1fr))">
            <svg class="mm-flow-svg" id="mm-flow-svg"></svg>
            ${lanes.map((l, li) => `<div class="mm-flow-lane-h" style="grid-row:1;grid-column:${li + 1}">👤 ${esc(l)}</div>`).join('')}
            ${boxes}
            <div class="mm-flow-box mm-flow-end" id="mm-flow-b${rows.length}" style="grid-row:${rows.length + 2};grid-column:1 / -1">◉ END</div>
          </div>
        </div>`;
      _bindModeBar(el); bindToggle(el);
      el.querySelectorAll('.mm-flow-box[data-flow-node]').forEach(b => b.addEventListener('click', () => {
        const nid = b.dataset.flowNode;
        // Fix 2026-07-18: error-rows ("⚠ does not compile") used to carry no
        // flow.nodeId at all → empty data-flow-node → the click died silently
        // (user report: "clicking a step shows nothing"). Now every real-node row
        // is clickable; synthetic plumbing steps honestly say so instead of
        // ignoring the click.
        if (!nid || !getNode(brd, nid)) { _toast('Added automatically — there is no card behind this step.', 'ℹ️'); return; }
        S.selId = nid; renderRight();
        el.querySelectorAll('.mm-flow-box').forEach(x => x.classList.remove('mm-flow-sel'));
        b.classList.add('mm-flow-sel');
      }));
      // Edges — drawn AFTER layout so real box geometry is available. All
      // coordinates are relative to the grid (its own offsetParent via
      // position:relative), so scrolling never desyncs the overlay.
      const grid = el.querySelector('#mm-flow-grid');
      const svg = el.querySelector('#mm-flow-svg');
      if (!grid || !svg) return;
      const center = (i) => {
        const b = el.querySelector('#mm-flow-b' + i);
        if (!b) return null;
        return { x: b.offsetLeft + b.offsetWidth / 2, y: b.offsetTop, h: b.offsetHeight, w: b.offsetWidth, l: b.offsetLeft };
      };
      const paths = [];
      const edge = (from, to, cls, label) => {
        const a = center(from), b = center(to);
        if (!a || !b) return;
        const x1 = a.x, y1 = a.y + a.h, x2 = b.x, y2 = b.y;
        const my = y1 + Math.max(12, (y2 - y1) / 2);
        paths.push(`<path class="${cls}" d="M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}" marker-end="url(#mm-flow-arr)"></path>` +
          (label ? `<text class="mm-flow-elbl" x="${(x1 + x2) / 2}" y="${my - 3}">${esc(label)}</text>` : ''));
      };
      // Data-flow edges (UX-analysis 2026-07-18 §6.4): which step PRODUCES each
      // ctx key (extract / script outputs) → which steps CONSUME it ({{ctx.*}}
      // in their record / branch cases / transforms). Dashed teal, so the money/
      // data path is visible without opening every Step tab.
      const producedBy = {};
      rows.forEach((r, i) => {
        const f = r.flow || {};
        (f.extract || []).forEach(e => { if (e?.key && !(e.key in producedBy)) producedBy[e.key] = i; });
        _rowProduces(f).forEach(k => { if (k && !(k in producedBy)) producedBy[k] = i; });
      });
      for (let i = 0; i < rows.length; i++) {
        const f = rows[i].flow || {};
        const isUncondJump = rows[i].synthetic; // synthesized skip never falls through
        if (!isUncondJump) edge(i, i + 1, 'mm-flow-e-next', '');
        for (const g of (f.gotos || [])) {
          const t = _flowResolveTarget(rows, g);
          if (t != null) edge(i, t, 'mm-flow-e-goto', 'goto');
        }
        if (f.elseGoto != null) {
          const t = _flowResolveTarget(rows, f.elseGoto);
          if (t != null) edge(i, t, 'mm-flow-e-else', 'else');
        }
        if (f.onTimeout != null && f.onTimeout !== '') {
          const t = _flowResolveTarget(rows, f.onTimeout);
          if (t != null) edge(i, t, 'mm-flow-e-tout', '⏱ timeout');
        }
        // 2026-08-04 (gaps plan §4) — the failure edge, drawn distinctly from the
        // timeout one: "it broke" and "it never happened" lead to different
        // handling and should not look alike on the canvas.
        if (f.onError != null && f.onError !== '') {
          const t = _flowResolveTarget(rows, f.onError);
          if (t != null) edge(i, t, 'mm-flow-e-err', '✗ error');
        }
        try {
          const blob = JSON.stringify([f.record, f.cases, f.transforms]) || '';
          const ctxRe = /\{\{ctx\.([A-Za-z0-9_]+)\}\}/g;
          const seenKeys = new Set();
          let m;
          while ((m = ctxRe.exec(blob))) {
            const key = m[1];
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            const p = producedBy[key];
            if (p != null && p !== i) edge(p, i, 'mm-flow-e-data', 'ctx.' + key);
          }
        } catch {}
      }
      svg.setAttribute('width', grid.scrollWidth);
      svg.setAttribute('height', grid.scrollHeight);
      svg.innerHTML = `<defs><marker id="mm-flow-arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="currentColor"></path></marker></defs>` + paths.join('');
    }

    return { render, picture };
  }

  window.BitClawFlowsMap = { create, version: 1 };
})();
