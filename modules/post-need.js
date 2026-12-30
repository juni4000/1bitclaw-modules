/**
 * BitClaw v3 — Post Need Module
 * 3-step wizard: Basic → Rules → Confirm
 * Geo picker uses shared BitClawMapCore (CARTO Voyager, full grid, same pins).
 * Depends on v3-map-core.js.
 */
(function () {
  'use strict';

  const CSS = `
    .v3pn-wrap{padding:20px;max-width:560px}
    .v3pn-title{font-size:17px;font-weight:700;margin-bottom:16px}
    .v3pn-steps{display:flex;margin-bottom:20px}
    .v3pn-step{display:flex;align-items:center;gap:6px;flex:1;font-size:12px;color:var(--c-text3)}
    .v3pn-step.active{color:var(--c-text);font-weight:600}
    .v3pn-step.done{color:var(--c-green)}
    .v3pn-snum{width:22px;height:22px;border-radius:50%;border:2px solid var(--c-border2);display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0}
    .v3pn-step.active .v3pn-snum{border-color:var(--c-accent);color:var(--c-accent)}
    .v3pn-step.done .v3pn-snum{background:var(--c-green);border-color:var(--c-green);color:#000}
    .v3pn-sline{flex:1;height:1px;background:var(--c-border2);margin:0 4px}
    .v3pn-body{display:flex;flex-direction:column;gap:13px}
    .v3pn-field{display:flex;flex-direction:column;gap:5px}
    .v3pn-label{font-size:12px;font-weight:600;color:var(--c-text2)}
    .v3pn-hint{font-size:11px;color:var(--c-text3)}
    .v3pn-input,.v3pn-select,.v3pn-textarea{background:var(--c-bg2);border:1px solid var(--c-border);color:var(--c-text);border-radius:7px;padding:8px 12px;font-size:13px;outline:none;font-family:inherit}
    .v3pn-input:focus,.v3pn-select:focus,.v3pn-textarea:focus{border-color:var(--c-accent)}
    .v3pn-textarea{resize:vertical;min-height:80px}
    .v3pn-row{display:flex;gap:10px}
    .v3pn-row .v3pn-field{flex:1}
    .v3pn-georow{display:flex;gap:8px;align-items:stretch}
    .v3pn-georow .v3pn-input{flex:1}
    .v3pn-geo-btn{background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text);border-radius:7px;padding:0 12px;font-size:12px;cursor:pointer;font-weight:600;white-space:nowrap}
    .v3pn-geo-meta{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .v3pn-chip{font-size:10px;background:rgba(247,147,26,.1);color:var(--c-accent);border-radius:999px;padding:3px 8px}
    .v3pn-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;background:var(--c-bg2);border:1px solid var(--c-border);border-radius:7px}
    .v3pn-toggle-label{font-size:13px}
    .v3pn-toggle-sub{font-size:11px;color:var(--c-text2);margin-top:2px}
    .v3pn-tog{width:36px;height:20px;border-radius:10px;background:var(--c-bg3);border:1px solid var(--c-border2);cursor:pointer;position:relative;flex-shrink:0;transition:background .15s}
    .v3pn-tog.on{background:var(--c-accent);border-color:var(--c-accent)}
    .v3pn-tog::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:transform .15s}
    .v3pn-tog.on::after{transform:translateX(16px)}
    .v3pn-nav{display:flex;gap:10px;margin-top:6px}
    .v3pn-btn{background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text);border-radius:7px;padding:8px 18px;font-size:13px;cursor:pointer;font-weight:500;transition:all .12s}
    .v3pn-btn:hover{border-color:var(--c-text2)}
    .v3pn-btn.p{background:var(--c-accent);border-color:var(--c-accent);color:#000;font-weight:700}
    .v3pn-btn.g{background:transparent;border-color:transparent;color:var(--c-text2)}
    .v3pn-preview{background:var(--c-bg3);border:1px solid var(--c-border2);border-radius:8px;padding:14px}
    .v3pn-prow{display:flex;justify-content:space-between;font-size:12px;padding:3px 0;border-bottom:1px solid var(--c-border)}
    .v3pn-prow:last-child{border-bottom:none}
    .v3pn-pk{color:var(--c-text2)}
    .v3pn-pv{font-weight:500}
    .v3pn-pv.pub{color:var(--c-green)}
    .v3pn-pv.fee{color:var(--c-accent)}
    .v3pn-success{text-align:center;padding:40px 20px}
    .v3pn-success .ico{font-size:48px;margin-bottom:12px}
    /* ── Geo picker modal ── */
    .v3pn-geo-modal{position:fixed;inset:0;background:rgba(0,0,0,.58);display:flex;align-items:center;justify-content:center;z-index:2600;padding:16px}
    .v3pn-geo-panel{width:min(940px,96vw);max-height:min(92vh,880px);display:flex;flex-direction:column;background:var(--c-bg);border:1px solid var(--c-border2);border-radius:14px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.45)}
    .v3pn-geo-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:14px 18px;border-bottom:1px solid var(--c-border)}
    .v3pn-geo-title{font-size:15px;font-weight:700}
    .v3pn-geo-sub{font-size:12px;color:var(--c-text2);margin-top:4px}
    .v3pn-geo-close{background:transparent;border:none;color:var(--c-text2);font-size:20px;cursor:pointer;line-height:1}
    .v3pn-geo-tools{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 18px;border-bottom:1px solid var(--c-border);background:var(--c-bg2)}
    .v3pn-geo-pills{display:flex;gap:6px;flex-wrap:wrap}
    .v3pn-geo-pill{background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text2);border-radius:999px;padding:5px 11px;font-size:11px;font-weight:700;cursor:pointer}
    .v3pn-geo-pill.on{background:var(--c-accent);border-color:var(--c-accent);color:#000}
    .v3pn-geo-current{font-size:11px;color:var(--c-text2);display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .v3pn-geo-map{background:var(--c-bg2)}
    .v3pn-geo-map .leaflet-container{background:#1a2433;font-family:inherit}
    .v3pn-geo-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 18px;border-top:1px solid var(--c-border);background:var(--c-bg2)}
    @media(max-width:640px){
      .v3pn-row{flex-direction:column}
      .v3pn-georow{flex-direction:column}
      .v3pn-geo-panel{width:100%;max-height:100vh;border-radius:0}
      .v3pn-geo-modal{padding:0}
    }
  `;

  function _injectCSS() {
    if (document.getElementById('v3pn-css')) return;
    const s = document.createElement('style');
    s.id = 'v3pn-css';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* ── State ──────────────────────────────────────────────────────────────────── */
  let _ctx = null;
  let _container = null;
  let _step = 0;
  let _draft = {
    title: '', desc: '', cat: 'Services', budget: '', geo: '', deadline: '',
    isPublic: true, allowAgents: false, requireApproval: false, encryptedResponse: false, linkedTarget: '',
    freePost: false,   // ⚡ ephemeral (free-posting-mesh-geoshard-plan.md A.5)
  };
  let _geoPicker = {
    open: false, precision: 6, selectedHash: '',
    centerLat: 13.756, centerLon: 100.502,
    view: null,   // map-core createMapView instance (picker mode)
  };

  const MC = () => window.BitClawMapCore;
  const GeoUtil = () => window.BitClawMapCore?.GeoUtil || window.__BitClawGeoV2;

  function _esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Bug fix (2026-09-02 MCP-QA report): _v3pnPublish() used to hardcode the
  // GP record's ttl field to 3600 regardless of what the user typed into
  // "Deadline" — _draft.deadline was captured on every sync but never once
  // read when building the record. "Today"/"open"/blank keep the old 3600s
  // (1h) placeholder; anything Date.parse can read (incl. the "e.g. w3gv4m"-
  // style ISO dates the field accepts, "2026-12-31") becomes seconds-until-
  // that-date so it actually reaches the chain.
  function _deadlineToTtl(deadline, nowTs) {
    const raw = String(deadline || '').trim();
    if (!raw) return 3600;
    const t = Date.parse(raw);
    if (!Number.isNaN(t)) {
      const secs = Math.round((t - (nowTs || Date.now())) / 1000);
      if (secs > 0) return secs;
    }
    return 3600;
  }

  /* ── Rendering helpers ──────────────────────────────────────────────────────── */
  const STEPS = ['Basic Request', 'Rules', 'Confirm'];

  function _renderSteps() {
    return `<div class="v3pn-steps">${STEPS.map((s, i) => {
      const cls = i < _step ? 'done' : i === _step ? 'active' : '';
      const num = i < _step ? '✓' : i + 1;
      return `<div class="v3pn-step ${cls}"><div class="v3pn-snum">${num}</div><span>${s}</span>${i < STEPS.length - 1 ? '<div class="v3pn-sline"></div>' : ''}</div>`;
    }).join('')}</div>`;
  }

  function _geoMeta() {
    if (!_draft.geo) return '<div class="v3pn-hint">Pick an area on the map, or leave blank for a global post.</div>';
    return `<div class="v3pn-geo-meta">
      <span class="v3pn-chip">${_esc(_draft.geo)}</span>
      <span class="v3pn-hint">precision ${String(_draft.geo || '').length}</span>
    </div>`;
  }

  function _step0() {
    return `<div class="v3pn-body">
      <div class="v3pn-field"><label class="v3pn-label">What do you need? <sup>*</sup></label>
        <input class="v3pn-input" id="v3pn-title" value="${_esc(_draft.title)}" placeholder="e.g. Plumber, React dev, Taxi…"/>
      </div>
      <div class="v3pn-field"><label class="v3pn-label">Description</label>
        <textarea class="v3pn-textarea" id="v3pn-desc" placeholder="More details…">${_esc(_draft.desc)}</textarea>
      </div>
      <div class="v3pn-row">
        <div class="v3pn-field"><label class="v3pn-label">Category</label>
          <select class="v3pn-select" id="v3pn-cat">
            ${['Services','Jobs','Goods','Transport','Digital','Food','Health','Other'].map(c => `<option${c===_draft.cat?' selected':''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="v3pn-field"><label class="v3pn-label">Budget</label>
          <input class="v3pn-input" id="v3pn-budget" value="${_esc(_draft.budget)}" placeholder="100 sats, open…"/>
        </div>
      </div>
      <div class="v3pn-row">
        <div class="v3pn-field"><label class="v3pn-label">Where? <span class="v3pn-hint">(geohash optional)</span></label>
          <div class="v3pn-georow">
            <input class="v3pn-input" id="v3pn-geo" value="${_esc(_draft.geo)}" placeholder="e.g. w3gv4m"/>
            <button class="v3pn-geo-btn" type="button" onclick="_v3pnOpenGeoPicker()">🗺 Pick area</button>
          </div>
          ${_geoMeta()}
        </div>
        <div class="v3pn-field"><label class="v3pn-label">Deadline</label>
          <input class="v3pn-input" id="v3pn-deadline" value="${_esc(_draft.deadline)}" placeholder="Today, open…"/>
        </div>
      </div>
      <div class="v3pn-nav">
        <button class="v3pn-btn p" onclick="_v3pnNext()">Next →</button>
      </div>
    </div>`;
  }

  function _step1() {
    const tog = (id, label, sub, on) => `<div class="v3pn-toggle-row">
      <div><div class="v3pn-toggle-label">${label}</div><div class="v3pn-toggle-sub">${sub}</div></div>
      <div class="v3pn-tog${on?' on':''}" id="${id}" onclick="this.classList.toggle('on')"></div>
    </div>`;
    return `<div class="v3pn-body">
      ${tog('v3pn-t-public','Public listing','Visible to everyone on the blockchain',_draft.isPublic)}
      ${tog('v3pn-t-agents','Agents can respond','AI agents may auto-reply to your need',_draft.allowAgents)}
      ${tog('v3pn-t-appr','Require my approval','You review responses before connecting',_draft.requireApproval)}
      ${tog('v3pn-t-enc','Encrypted responses','Replies visible only to you',_draft.encryptedResponse)}
      <div class="v3pn-nav">
        <button class="v3pn-btn p" onclick="_v3pnNext()">Next →</button>
        <button class="v3pn-btn g" onclick="_v3pnBack()">← Back</button>
      </div>
    </div>`;
  }

  function _step2() {
    const tog = (id, label, sub, on) => `<div class="v3pn-toggle-row">
      <div><div class="v3pn-toggle-label">${label}</div><div class="v3pn-toggle-sub">${sub}</div></div>
      <div class="v3pn-tog${on?' on':''}" id="${id}" onclick="this.classList.toggle('on');_v3pnSyncFreeToggle()"></div>
    </div>`;
    return `<div class="v3pn-body">
      <div style="font-size:13px;color:var(--c-text2);margin-bottom:8px">Review before publishing:</div>
      <div class="v3pn-preview">
        ${[
          ['What', _draft.title || '—'],
          ['Category', _draft.cat],
          ['Budget', _draft.budget || '—'],
          ['Location', _draft.geo || 'Global'],
          ['Deadline', _draft.deadline || 'Open'],
          ['Visibility', 'Public'],
          ['Est. fee', _draft.freePost ? '⚡ free (ephemeral)' : '~1 sat'],
        ].map(([k,v]) => `<div class="v3pn-prow"><span class="v3pn-pk">${k}</span><span class="v3pn-pv${k==='Visibility'?' pub':k==='Est. fee'?' fee':''}">${_esc(v)}</span></div>`).join('')}
      </div>
      ${tog('v3pn-t-free', '⚡ Free post (ephemeral)', 'Signed + relayed live, not on chain until you promote it — no sats needed', _draft.freePost)}
      <div style="font-size:11px;color:var(--c-text3);margin-top:8px">${_draft.freePost ? 'Ephemeral — censorable, unverifiable retroactively. Promote to chain any time from Taskboard/Discover.' : 'Permanent transaction on the BSV blockchain.'}</div>
      <div class="v3pn-nav">
        <button class="v3pn-btn p" onclick="_v3pnPublish()">${_draft.freePost ? '⚡ Publish (free)' : '📋 Publish Need'}</button>
        <button class="v3pn-btn g" onclick="_v3pnBack()">← Back</button>
      </div>
    </div>`;
  }

  /* ── Geo picker ─────────────────────────────────────────────────────────────── */
  function _renderGeoModal() {
    if (!_geoPicker.open) return '';
    const G = GeoUtil();
    if (!G) return '';
    return `<div class="v3pn-geo-modal" id="v3pn-geo-modal">
      <div class="v3pn-geo-panel">
        <div class="v3pn-geo-head">
          <div>
            <div class="v3pn-geo-title">Select geo area</div>
            <div class="v3pn-geo-sub">Click map to recenter • click a cell to select it • use precision pills to zoom in/out</div>
          </div>
          <button class="v3pn-geo-close" type="button" onclick="_v3pnCloseGeoPicker()">✕</button>
        </div>
        <div class="v3pn-geo-tools">
          <div class="v3pn-geo-pills">
            ${G.PRECISIONS.map(p => `<button class="v3pn-geo-pill${_geoPicker.precision===p?' on':''}" type="button" onclick="_v3pnSetPrec(${p})">gh${p}</button>`).join('')}
          </div>
          <div class="v3pn-geo-current">
            <span>selected:</span>
            <span class="v3pn-chip" id="v3pn-geo-cur">${_esc(_geoPicker.selectedHash||'—')}</span>
            <span id="v3pn-geo-count" style="font-size:10px;color:var(--c-text3)"></span>
          </div>
        </div>
        <div class="v3pn-geo-map" id="v3pn-geo-map" style="height:min(52vh,440px)"></div>
        <div class="v3pn-geo-foot">
          <div class="v3pn-hint">gh6 = ~1km, gh4 = ~40km, gh2 = ~600km. Higher precision = smaller area.</div>
          <div class="v3pn-nav" style="margin-top:0">
            <button class="v3pn-btn" type="button" onclick="_v3pnClearGeo()">Clear</button>
            <button class="v3pn-btn g" type="button" onclick="_v3pnCloseGeoPicker()">Cancel</button>
            <button class="v3pn-btn p" type="button" onclick="_v3pnApplyGeo()">Use area</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function _destroyGeoMap() {
    if (_geoPicker.view) { try { _geoPicker.view.destroy(); } catch {} }
    _geoPicker.view = null;
  }

  function _seedGeoState() {
    const G = GeoUtil();
    const src = (document.getElementById('v3pn-geo')?.value || _draft.geo || '').trim().toLowerCase();
    if (G && G.isValid(src)) {
      const prec = G.normalizePrecision(src.length);
      const decoded = G.decode(src.slice(0, prec));
      _geoPicker.precision = prec;
      _geoPicker.selectedHash = src.slice(0, prec);
      _geoPicker.centerLat = decoded.lat;
      _geoPicker.centerLon = decoded.lon;
    } else if (G) {
      _geoPicker.selectedHash = G.encode(_geoPicker.centerLat, _geoPicker.centerLon, _geoPicker.precision);
    }
  }

  function _updateGeoLabel() {
    const el = document.getElementById('v3pn-geo-cur');
    if (el) el.textContent = _geoPicker.selectedHash || '—';
  }

  // Picker map = map-core createMapView in picker mode (plan Phase 4: post-need
  // was the duplicate-code consumer — init/tiles/grid/click all live in map-core now).
  function _initGeoPickerMap() {
    const el = document.getElementById('v3pn-geo-map');
    if (!el || !_geoPicker.open) return;
    if (!window.L || !MC()?.createMapView) {
      el.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--c-text3)">Map unavailable</div>';
      return;
    }
    _destroyGeoMap();
    const G = GeoUtil();
    if (!_geoPicker.selectedHash && G) {
      _geoPicker.selectedHash = G.encode(_geoPicker.centerLat, _geoPicker.centerLon, _geoPicker.precision);
    }
    _geoPicker.view = MC().createMapView(el, {
      center: [_geoPicker.centerLat, _geoPicker.centerLon],
      zoom: G ? G.zoomForPrecision(_geoPicker.precision) : 12,
      grid: false,
      cluster: false,
      picker: {
        precision: _geoPicker.precision,
        value: _geoPicker.selectedHash,
        onChange: (hash) => {
          _geoPicker.selectedHash = hash;
          const d = G?.decode(hash);
          if (d) { _geoPicker.centerLat = d.lat; _geoPicker.centerLon = d.lon; }
          _updateGeoLabel();
        },
      },
    });
    setTimeout(() => { _geoPicker.view?.invalidateSize(); _updateGeoLabel(); }, 200);
  }

  /* ── Nav ────────────────────────────────────────────────────────────────────── */
  function _syncStep0() {
    _draft.title    = document.getElementById('v3pn-title')?.value?.trim()   || _draft.title;
    _draft.desc     = document.getElementById('v3pn-desc')?.value?.trim()    || _draft.desc;
    _draft.cat      = document.getElementById('v3pn-cat')?.value             || _draft.cat;
    _draft.budget   = document.getElementById('v3pn-budget')?.value?.trim()  || _draft.budget;
    _draft.geo      = document.getElementById('v3pn-geo')?.value?.trim()     || _draft.geo;
    _draft.deadline = document.getElementById('v3pn-deadline')?.value?.trim()|| _draft.deadline;
  }

  function _syncStep1() {
    _draft.isPublic           = document.getElementById('v3pn-t-public')?.classList.contains('on') ?? true;
    _draft.allowAgents        = document.getElementById('v3pn-t-agents')?.classList.contains('on') ?? false;
    _draft.requireApproval    = document.getElementById('v3pn-t-appr')?.classList.contains('on')   ?? false;
    _draft.encryptedResponse  = document.getElementById('v3pn-t-enc')?.classList.contains('on')   ?? false;
  }

  function _showStatus(msg, level) {
    const color = { warn: 'var(--c-accent)', error: 'var(--c-red)' }[level] || 'var(--c-text2)';
    let el = document.getElementById('v3pn-status');
    if (!el) {
      el = document.createElement('div');
      el.id = 'v3pn-status';
      el.style.cssText = 'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);background:var(--c-bg2);border:1px solid var(--c-border2);border-radius:8px;padding:8px 18px;font-size:12px;z-index:9000;max-width:90vw;cursor:pointer';
      el.onclick = () => el.remove();
      document.body.appendChild(el);
    }
    el.style.color = color;
    el.textContent = msg;
    clearTimeout(el._t);
    el._t = setTimeout(() => el.remove(), 3000);
  }

  function _render() {
    if (!_container) return;
    _container.innerHTML = `<div class="v3pn-wrap">
      <div class="v3pn-title">Post a Need</div>
      ${_renderSteps()}
      <div id="v3pn-body-area">${[_step0, _step1, _step2][_step]?.() || ''}</div>
      ${_renderGeoModal()}
    </div>`;
    if (_geoPicker.open) setTimeout(_initGeoPickerMap, 50);
  }

  /* ── Global callbacks ───────────────────────────────────────────────────────── */
  window._v3pnSyncFreeToggle = function () {
    _draft.freePost = document.getElementById('v3pn-t-free')?.classList.contains('on') || false;
    _render();
  };

  window._v3pnNext = function () {
    if (_step === 0) {
      _syncStep0();
      if (!_draft.title) { _showStatus('Title is required.', 'warn'); return; }
    } else if (_step === 1) {
      _syncStep1();
    }
    if (_step < 2) { _step++; _render(); }
  };
  window._v3pnBack = function () {
    if (_step > 0) { _step--; _render(); }
  };

  /**
   * Compose the GP record + its anchors from a plain draft object.
   *
   * Extracted from _v3pnPublish (2026-09-12, MCP write-path): the assistant
   * can now compose a need through mcpBuildDraft below, and the two paths
   * MUST produce a byte-identical record and the identical anchor set — so
   * the computation lives here once rather than being mirrored. Anchor
   * derivation stays on bc.util.geoAnchor / bc.util.tagAnchorOutputs (the
   * browser's own algorithm): this codebase has already been bitten once by a
   * second implementation of addressFromHashtag drifting from the module's.
   *
   * Pure with respect to module state — it reads nothing from _draft or the
   * DOM, so a headless caller gets the same answer as a wizard click.
   */
  async function _v3pnCompose(_bc, d) {
    const geo = d.geo || '';
    const sats = parseInt(d.budget) || 0;
    // GP|id|pfRef|lat|lon|geo6|title|body|cat|sats|ttl|timestamp
    const ts = Date.now();
    const id = 'gp_' + ts.toString(36);
    let lat = 0, lon = 0;
    if (geo && GeoUtil()?.isValid(geo)) {
      const dec = GeoUtil().decode(geo);
      lat = +dec.lat.toFixed(6);
      lon = +dec.lon.toFixed(6);
    }
    // pfRef standardized as the author's wallet addr (not a derived profile id) —
    // social.js already treats pfRef as an address; see docs/profile-redesign.md §A6.
    const pfRef = _bc.identity?.getAddress?.() || _bc.wallet?.getAddress?.() || '';
    const ttl = _deadlineToTtl(d.deadline, ts);
    const record = `GP|${id}|${pfRef}|${lat}|${lon}|${geo}|${d.title}|${d.desc}|${d.cat}|${sats}|${ttl}|${ts}`;
    // Resolve geo anchor using two-level sha256 (fixes djb2 22% collision on geohash charset)
    const geoAddr4 = geo ? await (_bc.util?.geoAnchor?.(geo.slice(0,4)) || Promise.resolve(null)) : null;
    const geoAddr2 = geo ? await (_bc.util?.geoAnchor?.(geo.slice(0,2)) || Promise.resolve(null)) : null;
    // #tags in title/body → 1-sat tagAnchor/tagGeoAnchor outputs (+ monthly TAGREG
    // on first use) — map-geo-tag plan § 1.1; ≤3 tags, old parsers unaffected.
    const tagAddrs = await (_bc.util?.tagAnchorOutputs?.((d.title || '') + ' ' + (d.desc || ''), geo) || Promise.resolve([]));
    const anchors = ['#MARKET', '#GP', geoAddr4, geoAddr2, ...(tagAddrs || [])].filter(Boolean);
    return { id, ts, geo, sats, record, anchors };
  }

  // `window.__v3.bc` is the shell's services OBJECT (shell.js:5758 exports it
  // by shorthand), not a getter — every other module reads it as one
  // (`_bc || window.__v3?.bc`). This file alone called it: `window.__v3?.bc?.()`
  // threw "not a function" the moment it was reached, so the un-mounted
  // fallback never worked. It went unnoticed because every path that used it
  // only ran while the wizard was mounted, and then `_ctx.bitclaw` short-
  // circuited it. mcpBuildDraft (bottom of this file) composes WITHOUT the
  // module mounted, so the fallback is now load-bearing. Accepts either shape.
  function _v3bc() {
    const b = typeof window !== 'undefined' ? window.__v3?.bc : null;
    return typeof b === 'function' ? b() : b;
  }

  window._v3pnPublish = async function () {
    const _bc = _ctx?.bitclaw || _v3bc();
    if (!_bc?.outbox) { _showStatus('Connect wallet first.', 'warn'); return; }
    const { id, geo, record, anchors } = await _v3pnCompose(_bc, _draft);
    if (_draft.freePost) {
      // Free post (free-posting-mesh-geoshard-plan.md Part A): signed envelope
      // over the relay, NOT a transaction — record string identical either way.
      if (!_bc.freepost) { _showStatus('Free post requires the core module (bc.freepost) — try again after reload.', 'warn'); return; }
      try {
        await _bc.freepost.publish(record, anchors);
        try { _bc.track?.action?.('post-need', 'post-need.free'); } catch {}
        _step = 0;
        _draft = { title:'', desc:'', cat:'Services', budget:'', geo:'', deadline:'', isPublic:true, allowAgents:false, requireApproval:false, encryptedResponse:false, linkedTarget:'', freePost:false };
        if (_container) {
          _container.innerHTML = `<div class="v3pn-wrap"><div class="v3pn-success">
            <div class="ico">⚡</div>
            <h2>Published (free)!</h2>
            <p>Ephemeral — visible live while a relay/mesh peer is up. Promote it to chain any time from Taskboard/Discover.</p>
            <button class="v3pn-btn p" onclick="_v3pnNewPost()">Post Another</button>
          </div></div>`;
        }
      } catch (e) { _showStatus('⚠ ' + (e.message || 'Free post failed'), 'error'); }
      return;
    }
    _bc.outbox.addDraft({
      label: `Post need: ${_draft.title}`,
      type: 'tx', record,
      anchors,
      fee: '~1 sat',
      source: 'v3-post-need',
      step: 'post:gp',
      meta: { id, title: _draft.title, geo },
    });
    _step = 0;
    _draft = { title:'', desc:'', cat:'Services', budget:'', geo:'', deadline:'', isPublic:true, allowAgents:false, requireApproval:false, encryptedResponse:false, linkedTarget:'', freePost:false };
    if (_container) {
      _container.innerHTML = `<div class="v3pn-wrap"><div class="v3pn-success">
        <div class="ico">✅</div>
        <h2>Queued!</h2>
        <p>Approve in Outbox to broadcast to the blockchain.</p>
        <button class="v3pn-btn p" onclick="_v3pnNewPost()">Post Another</button>
      </div></div>`;
    }
  };

  window._v3pnNewPost = function () { _step = 0; _render(); };

  window._v3pnOpenGeoPicker = function () {
    _syncStep0();
    _seedGeoState();
    _geoPicker.open = true;
    _render();
  };
  window._v3pnCloseGeoPicker = function () {
    _destroyGeoMap();
    _geoPicker.open = false;
    _render();
  };
  window._v3pnSetPrec = function (p) {
    const G = GeoUtil();
    if (!G) return;
    _geoPicker.precision = p;
    _geoPicker.selectedHash = G.encode(_geoPicker.centerLat, _geoPicker.centerLon, p);
    if (_geoPicker.view) _geoPicker.view.setPickerPrecision(p);
    _updateGeoLabel();
    // Update pill active state
    document.querySelectorAll('.v3pn-geo-pill').forEach(el => {
      el.classList.toggle('on', parseInt(el.textContent.replace('gh','')) === p);
    });
  };
  window._v3pnClearGeo = function () {
    _geoPicker.selectedHash = '';
    _updateGeoLabel();
  };
  window._v3pnApplyGeo = function () {
    _draft.geo = _geoPicker.selectedHash || '';
    _v3pnCloseGeoPicker();
  };

  /* ── Module entry ───────────────────────────────────────────────────────────── */
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['post-need'] = {
    meta: {
      title: 'Post Need', icon: '📋', version: '1.1.0',
      deepLinks: {
        base: '/post-need',
        params: ['geo <hash> — pin+zoom prefill', 'tag <name> — #tag body prefill'],
        example: '/post-need/geo/w4rq/tag/gas-station',
      },
    },
    mount(container, ctx) {
      _ctx = ctx || {};
      _container = container;
      _injectCSS();
      _step = 0;
      // Deep-link prefill (plan § 1.3): /post-need/geo/<hash> pins the location,
      // /post-need/tag/<t> seeds «#t » into the description («запость здесь»).
      try {
        const mp = MC()?.parseMapParams?.(ctx?.params) || {};
        if (mp.geo && GeoUtil()?.isValid(mp.geo)) {
          _draft.geo = String(mp.geo).toLowerCase();
          const d = GeoUtil().decode(_draft.geo);
          _geoPicker.centerLat = d.lat;
          _geoPicker.centerLon = d.lon;
          _geoPicker.precision = GeoUtil().normalizePrecision(_draft.geo.length);
          _geoPicker.selectedHash = _draft.geo.slice(0, _geoPicker.precision);
        }
        if (mp.tag) {
          const t = (_ctx?.bitclaw?.util?.normalizeTag?.(mp.tag)) || String(mp.tag).toLowerCase();
          if (t && !_draft.desc.includes('#' + t)) _draft.desc = ('#' + t + ' ' + _draft.desc).trim();
        }
      } catch {}
      _render();
    },
    unmount() {
      _destroyGeoMap();
      _container = null;
    },
    // H3.2 (round-2 plan, dirty-state contract) — _draft gets reset to blank
    // right after a successful post (both the "post another" and success-
    // screen paths reset every field), so checking title/desc non-empty is
    // safe: true only while there's genuinely unsubmitted work in progress.
    beforeUnmount() {
      const dirty = !!((_draft.title || '').trim() || (_draft.desc || '').trim());
      if (dirty) return { block: true, reason: 'You have an unfinished post — leaving now will discard it. Leave anyway?' };
      return null;
    },
  };

  // MCP opt-in (infra/mcp/ui-capabilities.mjs, added 2026-09-02): a small,
  // additive registry over fields/buttons that already exist above — no new
  // code path, nothing here computes a record or an anchor. Only the
  // CURRENTLY RENDERED step's fields/buttons actually work, same as for a
  // person: step 0 has title/desc/cat/budget/geo/deadline + "next"; step 1
  // is toggle switches (not exposed — click semantics, not typed values, and
  // their defaults are already sane); step 2 has "publish"/"back". "geo"
  // accepts a plain geohash string directly (see the #v3pn-geo placeholder
  // "e.g. w3gv4m") — that's the same effect as picking a point on the map
  // without needing to drive the Leaflet widget's clicks/zoom/pan state.
  window.BitClawV2Modules['post-need'].mcpFields = {
    title: '#v3pn-title', desc: '#v3pn-desc', cat: '#v3pn-cat',
    budget: '#v3pn-budget', geo: '#v3pn-geo', deadline: '#v3pn-deadline',
  };
  window.BitClawV2Modules['post-need'].mcpActions = {
    next: '_v3pnNext', back: '_v3pnBack', publish: '_v3pnPublish',
  };

  // MCP write-path opt-in (2026-09-12). mcpFields/mcpActions above drive the
  // VISIBLE wizard — they need the module mounted and the right step
  // rendered. mcpDraft declares a shape the module can compose WITHOUT the
  // wizard: the assistant validates fields against this schema server-side,
  // the user approves, and mcpBuildDraft below builds the record with this
  // module's own composer. The browser still queues and the human still
  // signs — this removes the "must be on the right wizard step" requirement,
  // not the approval.
  window.BitClawV2Modules['post-need'].mcpDraft = {
    need: {
      label: 'Publish a geo-anchored need/offer (GP record)',
      recordType: 'GP',
      required: ['title', 'desc'],
      fields: {
        title: 'string — short headline',
        desc: 'string — the body of the post',
        cat: 'string — category (Services, Goods, Housing, Jobs, Other); default Services',
        budget: 'int — budget in satoshis, 0 for none',
        geo: 'geohash — where it applies (geocode_place/geohash_cells give you one); anchors at geo4+geo2',
        deadline: 'string — ISO date or empty for no deadline',
      },
    },
  };

  /**
   * mcpBuildDraft(kind, fields) → { record, anchors, sats, label, source, meta }
   *
   * The pure half of publishing: composes exactly what _v3pnPublish composes
   * (same _v3pnCompose call) and RETURNS it. It deliberately does NOT queue —
   * the widget passes the result to bc.outbox.addDraft so there stays exactly
   * one queueing path in the app, and nothing here can broadcast.
   */
  window.BitClawV2Modules['post-need'].mcpBuildDraft = async function (kind, fields) {
    if (kind !== 'need') throw new Error(`post-need has no draft kind '${kind}' — the only kind is 'need'`);
    const _bc = _ctx?.bitclaw || _v3bc();
    if (!_bc?.outbox) throw new Error('wallet/shell not ready — connect a wallet first');
    const f = fields || {};
    if (!String(f.title || '').trim()) throw new Error('title is required');
    if (!String(f.desc || '').trim()) throw new Error('desc is required');
    const d = {
      title: String(f.title).trim(), desc: String(f.desc).trim(),
      cat: String(f.cat || 'Services').trim(),
      budget: f.budget, geo: String(f.geo || '').trim().toLowerCase(), deadline: f.deadline || '',
    };
    const { id, record, anchors, sats, geo } = await _v3pnCompose(_bc, d);
    return {
      label: `Post need: ${d.title}`, type: 'tx', record, anchors, sats: 0,
      fee: '~1 sat', source: 'v3-post-need', step: 'post:gp',
      meta: { id, title: d.title, geo, viaMcp: true },
    };
  };
})();
