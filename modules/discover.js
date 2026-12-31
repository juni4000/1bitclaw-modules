/**
 * v3-discover.js — BitClaw v3 Discover Module v2.1
 * Map + list + post form for GP/AG/App records on BSV.
 * Depends on v3-map-core.js (BitClawMapCore) — uses createMapView (map-core v2).
 *
 * Data pipeline:
 *  1. Worker snapshot (parallel, fast)
 *  2. bc.data.fetch fallback
 *  3. Bulk WOC fetch for uncovered cells on map moveend (canonical geo4/geo2 buckets)
 *  4. UMS real-time ANCHOR_EVENT
 *  5. Tag view: bc.data.fetchTag (tag provider → worker filter → derived-bucket scan)
 *
 * Deep links (map-core parseMapParams grammar):
 *  /discover/geo/<hash>            pan to cell
 *  /discover/tag/<tag>             tag-filtered view (also /t/<tag>)
 *  /discover/item/<txid>           center + open one record
 *  /discover/@<gh8>,<zoom>         exact viewport (legacy @lat,lon,zoom still parses)
 *  /discover/<kind>[/<query>]      legacy filter
 *
 * Map modes (left switcher): ✋ browse (pan) · ➕ post (click = draft) ·
 * ⚓ cells (click any cell = derived anchor address + history; tech panel).
 */
(function () {
  'use strict';

  /* ── Constants ─────────────────────────────────────────────────────────────── */
  const WOC = 'https://api.whatsonchain.com/v1/bsv/main';
  const CATS = ['','Services','Jobs','Goods','Transport','Digital','Food','Health','Other'];
  const KINDS = ['all','need','offer','agent','app'];
  const FILTER_KEY    = 'bc_v3_discover_filters';
  const VIEWPORT_KEY  = 'bc_v3_discover_viewport';
  const TAGCLOUD_KEY  = 'bc_v3_tagcloud_v1';
  const GP_SOUL = `# Discover Soul — v3-discover.js\n\n**Version:** 3.0.0\nFull-screen map; the list and the post form live in a bottom sheet (phone) or a side card (wide). List = records inside the visible map, nearest first, then farther ones. Offers = GP records with #offer in the text. Grid, cells and anchors show in Pro mode only.\nMap modes: browse (pan) · post (click = draggable draft + anchors preview) · cells (click any cell = inspector: derived anchor addr per bucket level + history via indexer or direct WOC; geohash labels on ALL cells; tech panel: cell/precision/scan-bucket/provider/snapshot-age).\nData: Worker snapshot (deduped across multi-precision cells) → bc.data fallback → bulk WOC fetch (canonical geo4/geo2 buckets) → UMS live.\nTag views: bc.data.fetchTag → tag provider / worker filter / derived tagAnchor scan; geo-chip (@geo4, tagGeoAnchor bucket) next to the tag chip.\nDeep links: /discover/geo/<hash> · /discover/tag/<t> · /discover/item/<txid> · /discover/@<gh8>,<zoom> (legacy @lat,lon,zoom parses forever) · legacy /discover/<kind>/<query>.\nGP post via bc.outbox.addDraft — #tags in title/body get 1-sat tagAnchor outputs (bc.util.tagAnchorOutputs); the form previews the exact anchor list.\nMap ctrls: grid toggle · 📍 menu (area/view link + presence privacy) · presence ladder · 🎯 locate-me (bc.geo.request, announces presence as an explicit ping) · reload.\nCompliant: ctx.params + ctx.setParams, try-catch mount, WS offMsg unmount, geoAnchor() not djb2.\n`;

  /* ── State ─────────────────────────────────────────────────────────────────── */
  let _ctx = null, _container = null;
  let _view = null;               // map-core createMapView instance
  let _draftLayer = null;
  let _cellHighlight = null;      // Cells mode: outline of the last-inspected cell (persists on map)
  let _selectedCell = null;       // Cells mode: geohash shown in the persistent under-map panel
  let _postLat = null, _postLon = null, _postKind = 'need';
  let _sheet = 'half', _sizeObs = null;   // phone: bottom sheet size; ResizeObserver keeps map + sheet in step
  let _wsHandler = null, _marketAddr = null;
  let _staleHandler = null;      // §5.4 bc:data:stale → yellow dot on ↺
  let _watchHandlers = [];       // §5.2 watched-area anchor subscriptions [{hash, addr, cb}]
  const WATCH_KEY = 'bc_v3_discover_watches';
  const WATCH_CAP = 12;
  let _presenceHandler = null;   // D.3 hierarchical presence
  let _presenceLayerGroup = null;   // Phase B: Leaflet layer of 👥 cell overlays
  let _presenceLayerTimer = null;   // debounce requestMap on viewport settle
  let _presenceReqLevel = 4;        // grid level of the last requestMap (render matches it)
  let _docClickHandler = null;   // closes the 📍 menu on outside click
  let _lastProvider = null;      // C.3 Pro badge — which indexer served the last snapshot
  let _explored = new Set();      // '<mode>:<prec>:<hash>' cells already bulk-fetched
  // Dataset generation: bumped when the data CONTEXT changes (mount/unmount/
  // reload/tag switch). Both _load and _prefetchVisibleCells capture it and
  // bail if it moved — but they never cancel EACH OTHER. (They used to share
  // one ++token counter: a viewport prefetch starting mid-_load marked the
  // load stale, which returned before loading=false → header stuck on
  // «Loading…» forever whenever fetchTag took longer than the first map
  // settle — deterministic on prod, invisible with instant local mocks.)
  let _gen = 0;
  let _tagCloud = [];
  let _autoFitDone = false;       // fit-to-items only once, and never over an explicit view
  let _hasExplicitView = false;   // @viewport / geo / item param supplied
  let _snapMeta = { at: 0, generatedAt: 0 };   // tech-panel data honesty (Cells mode)

  const _state = {
    q: '', kind: 'all', category: '', status: '',
    satsMin: '', satsMax: '',
    since: '', until: '',       // time-window tokens ('7d' rolling | 'YYYY-MM-DD')
    tag: '',                    // active tag filter (tag-view)
    gridPrecision: 4, showGrid: true, showLabels: true,
    presenceLayer: false,  // Phase B: bulk 👥 presence overlay on cells (toggle in the 👥 badge)
    tab: 'browse',  // 'browse' | 'post'
    mapMode: 'browse',  // 'browse' (pan) | 'post' (click = draft) | 'cells' (click = inspector)
    data: [], loading: false, loadError: null, liveCount: 0,
  };
  const TIME_PRESETS = ['24h', '7d', '30d'];

  const MC  = () => window.BitClawMapCore;
  const bc  = () => _ctx?.bitclaw;
  // Inside the code of an inline handler: onclick="f(${jsq(x)})", no quotes around it. esc() alone does not hold there: the browser turns &#39; back
  // into ' before it runs the code, so a quote in somebody's record ran as code in the page that holds the wallet key (until 2026-12-31).
  function jsq(v) { return esc(JSON.stringify(String(v ?? ''))); }
  const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const $   = id => _container?.querySelector('#'+id);
  const _map = () => _view?.map || null;
  const _isPro = () => !!_container?.closest?.('#v3')?.classList?.contains('pro');

  /* ── Icons, kinds, wording (2026-12 redesign) ──────────────────────────────── */
  const KIND_UI = {
    need:  { c: '#4c94ff', label: 'Need' },  offer: { c: '#2fbf71', label: 'Offer' },
    agent: { c: '#a371f7', label: 'Agent' }, app:   { c: '#f7931a', label: 'App' },
  };
  const _ICO = {
    services: '<path d="M14.700 6.300a4 4 0 0 0-5.400 5.100L3.500 17.200a2.100 2.100 0 0 0 3 3l5.900-5.800a4 4 0 0 0 5.100-5.400l-2.600 2.600-2.400-.6-.6-2.400z"/>',
    jobs: '<rect x="3" y="7.500" width="18" height="12" rx="2.500"/><path d="M9 7.500V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.500M3 13h18"/>',
    goods: '<path d="M12 3l8 4.300v9.400L12 21l-8-4.300V7.300zM4 7.300l8 4.400 8-4.400M12 11.700V21"/>',
    transport: '<path d="M4 16.500V12l2-5.500h12L20 12v4.500zM4 12h16"/><circle cx="7.500" cy="17" r="1.800"/><circle cx="16.500" cy="17" r="1.800"/>',
    digital: '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2.500 19.500h19"/>',
    food: '<path d="M7 3v7M4.500 3v4.500a2.500 2.500 0 0 0 5 0V3M7 10v11M17 3c-2.200 1.500-3 4-3 7h3zm0 0v18"/>',
    health: '<path d="M12 20S4 15 4 9.300A4.300 4.300 0 0 1 12 7a4.300 4.300 0 0 1 8 2.300C20 15 12 20 12 20z"/>',
    pin: '<path d="M12 21.500S5 15 5 9.800a7 7 0 0 1 14 0C19 15 12 21.500 12 21.500z"/><circle cx="12" cy="9.800" r="2.500"/>',
    agent: '<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 8V4.500M9.500 13v1M14.500 13v1"/>',
    app: '<rect x="4" y="4" width="6.500" height="6.500" rx="1.800"/><rect x="13.500" y="4" width="6.500" height="6.500" rx="1.800"/><rect x="4" y="13.500" width="6.500" height="6.500" rx="1.800"/><rect x="13.500" y="13.500" width="6.500" height="6.500" rx="1.800"/>',
    aim: '<circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    sliders: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.500"/><circle cx="8" cy="17" r="2.500"/>',
    share: '<circle cx="6" cy="12" r="2.500"/><circle cx="17.500" cy="5.500" r="2.500"/><circle cx="17.500" cy="18.500" r="2.500"/><path d="M8.200 10.800l7-4M8.200 13.200l7 4"/>',
    reload: '<path d="M20 12a8 8 0 1 1-2.400-5.700M20 3.500V8h-4.500"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>',
    anchor: '<circle cx="12" cy="5" r="2.200"/><path d="M12 7.200V21M5 13a7 7 0 0 0 14 0M8.500 11h7"/>', grid: '<path d="M4 4h16v16H4zM4 12h16M12 4v16"/>',
  };
  const _svg = (k, z = 22) => `<svg width="${z}" height="${z}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.900" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${_ICO[k] || _ICO.pin}</svg>`;
  const _iconKey = it => (it.kind === 'agent' || it.kind === 'app') ? it.kind : (_ICO[String(it.cat || '').toLowerCase()] ? String(it.cat).toLowerCase() : 'pin');
  const _kindUi = k => KIND_UI[k] || KIND_UI.need;

  // An offer is a GP record whose text carries #offer: the record format has no
  // kind field, and a tag is readable by every client (and by /t/offer) as is.
  const OFFER_RE = /(^|\s)#offer(?![\p{L}\p{N}_-])/iu;
  const _postKindOf = (title, body) => OFFER_RE.test((title || '') + ' ' + (body || '')) ? 'offer' : 'need';
  const _shownDesc = it => it.kind === 'offer' ? String(it.desc || '').replace(OFFER_RE, '$1').trim() : String(it.desc || '');
  // The map indexer lower-cases categories; the filter and the form use CATS.
  const _catName = c => CATS.find(x => x && x.toLowerCase() === String(c || '').toLowerCase()) || c || '';
  // Our own chain-scan probe of 2026-07: a test record, not something to show people.
  const TEST_TXIDS = new Set(['8647088bc0a1ddfa015f7584ab9a6ac1764b26e54b015086268dbe66853c5c27']);
  function _agoText(ts) {
    if (!ts) return '';
    const m = Math.max(0, (Date.now() - ts) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return Math.round(m) + ' min ago';
    if (m < 1440) return Math.round(m / 60) + ' h ago';
    if (m < 2880) return 'yesterday';
    if (m < 43200) return Math.round(m / 1440) + ' days ago';
    return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  /* ── List↔map distance (plan §5.3) ─────────────────────────────────────────── */
  let _locatePos = null;   // set by locateMe — preferred distance origin over viewport centre
  function _haversineKm(a, b) {
    const R = 6371, toR = x => x * Math.PI / 180;
    const dLat = toR(b.lat - a.lat), dLon = toR(b.lon - a.lon);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function _distOriginLatLon() {
    if (_locatePos) return _locatePos;
    const m = _map(); if (!m) return null;
    try { const c = m.getCenter(); return { lat: c.lat, lon: c.lng }; } catch { return null; }
  }
  function _distanceText(geo) {
    try {
      const o = _distOriginLatLon(); if (!o || !geo) return '';
      const d = MC().GeoUtil.decode(geo); if (!d || !Number.isFinite(d.lat)) return '';
      const km = _haversineKm(o, { lat: d.lat, lon: d.lon });
      if (km < 1) return Math.max(10, Math.round(km * 100) * 10) + ' m';
      if (km < 10) return km.toFixed(1) + ' km';
      return Math.round(km).toLocaleString('en-US') + ' km';
    } catch { return ''; }
  }
  function _updateDistances() {
    _container?.querySelectorAll('.v3d-dist[data-geo]')?.forEach(el => {
      el.textContent = _distanceText(el.getAttribute('data-geo'));
    });
  }

  /* ── Watched areas (§5.2), stale badge (§5.4), toast ───────────────────────── */
  function _toast(msg, onClick) {
    let t = $('v3d-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'v3d-toast'; t.className = 'v3d-toast';
      _container?.querySelector('.v3d-map-area')?.appendChild(t);
    }
    t.textContent = msg;
    t.style.display = 'block';
    t.onclick = () => { t.style.display = 'none'; if (onClick) onClick(); };
    clearTimeout(t._to); t._to = setTimeout(() => { if (t) t.style.display = 'none'; }, 6000);
  }
  function _loadWatches() { try { return JSON.parse(localStorage.getItem(WATCH_KEY) || '[]'); } catch { return []; } }
  function _saveWatches(list) { try { localStorage.setItem(WATCH_KEY, JSON.stringify(list.slice(0, WATCH_CAP))); } catch {} }
  function _isWatched(hash) { return _loadWatches().some(w => w.hash === String(hash || '').toLowerCase()); }
  async function _toggleWatch(hash) {
    hash = String(hash || '').toLowerCase();
    if (!hash) return false;
    const b = bc();
    const list = _loadWatches();
    const at = list.findIndex(w => w.hash === hash);
    if (at >= 0) {
      const [w] = list.splice(at, 1);
      _saveWatches(list);
      _teardownWatch(w);
      _updateWatchBadge();
      return false;
    }
    if (list.length >= WATCH_CAP) { _toast('Watch limit reached (' + WATCH_CAP + ') — remove one first'); return false; }
    let addr = '';
    try { addr = await b?.util?.geoAnchor?.(hash) || ''; } catch {}
    if (!addr) { _toast('Could not derive anchor for ' + hash); return false; }
    const w = { hash, addr, addedAt: Date.now() };
    list.push(w); _saveWatches(list);
    _armWatch(w);
    _updateWatchBadge();
    return true;
  }
  function _armWatch(w) {
    const b = bc();
    if (!b?.ws?.watchAnchor) return;
    const cb = (m) => _onWatchedEvent(w, m);
    try { b.ws.watchAnchor(w.addr, cb); _watchHandlers.push({ hash: w.hash, addr: w.addr, cb }); } catch {}
  }
  function _teardownWatch(w) {
    const b = bc();
    const h = _watchHandlers.find(x => x.hash === w.hash);
    if (h && b?.ws?.unwatchAnchor) { try { b.ws.unwatchAnchor(h.addr, h.cb); } catch {} }
    _watchHandlers = _watchHandlers.filter(x => x.hash !== w.hash);
  }
  function _resubWatches() {
    _teardownAllWatches();
    for (const w of _loadWatches()) _armWatch(w);
    _updateWatchBadge();
  }
  function _teardownAllWatches() {
    const b = bc();
    for (const h of _watchHandlers) { if (b?.ws?.unwatchAnchor) { try { b.ws.unwatchAnchor(h.addr, h.cb); } catch {} } }
    _watchHandlers = [];
  }
  function _onWatchedEvent(w) {
    // Only toast for a watched cell OUTSIDE the current viewport — in-view posts
    // already surface as pins/cards.
    try { if ((_view?.getViewGeo?.(w.hash.length) || '') === w.hash) return; } catch {}
    _toast('🔔 New activity in ' + w.hash + ' — tap to view', () => { try { _view?.setView(w.hash); } catch {} });
  }
  function _updateWatchBadge() {
    const badge = $('v3d-geo-badge');
    if (badge) badge.classList.toggle('has-watch', _loadWatches().length > 0);
  }
  function _markStale(on) {
    const el = $('v3d-reload-btn');
    if (el) el.classList.toggle('stale', !!on);
  }

  /* ── Persist filters ───────────────────────────────────────────────────────── */
  function _saveFilters() {
    try { localStorage.setItem(FILTER_KEY, JSON.stringify({
      kind: _state.kind, category: _state.category, q: _state.q,
      satsMin: _state.satsMin, showGrid: _state.showGrid, showLabels: _state.showLabels,
      mapMode: _state.mapMode, presenceLayer: _state.presenceLayer,
    })); } catch {}
  }
  function _loadFilters() {
    try {
      const s = JSON.parse(localStorage.getItem(FILTER_KEY) || '{}');
      if (s.kind)      _state.kind      = s.kind;
      if (s.category)  _state.category  = s.category;
      if (s.q)         _state.q         = s.q;
      if (s.satsMin)   _state.satsMin   = s.satsMin;
      if (s.showGrid   !== undefined) _state.showGrid   = !!s.showGrid;
      if (s.showLabels !== undefined) _state.showLabels = !!s.showLabels;
      // Post mode is an action, not a place to wake up in — restore cells only.
      if (s.mapMode === 'cells') _state.mapMode = 'cells';
      if (s.presenceLayer !== undefined) _state.presenceLayer = !!s.presenceLayer;
    } catch {}
  }

  /* ── URL sync (shareable address bar) ──────────────────────────────────────── */
  // Called on EVERY filter change (kind/search/tag/time) and on viewport settle —
  // the address bar always holds the exact current view. Grammar (§ 1.3):
  //   /discover[/<kind>[/<query>]][/tag/<t>][/since/<tok>][/until/<tok>][/@<gh8>,<zoom>]
  function _syncParams() {
    if (!_ctx?.setParams) return;
    const params = [];
    // Legacy-positional kind/query lead the path (parseMapParams .rest tokens).
    // q goes RAW — Router._path percent-encodes every segment itself.
    const q = String(_state.q || '').trim();
    if (q) params.push(_state.kind || 'all', q);
    else if (_state.kind && _state.kind !== 'all') params.push(_state.kind);
    if (_state.tag)   params.push('tag', _state.tag);
    if (_state.since) params.push('since', _state.since);
    if (_state.until) params.push('until', _state.until);
    const m = _map();
    if (m) {
      try {
        const c = m.getCenter();
        const tok = MC().viewportToken(c.lat, c.lng, m.getZoom());
        if (tok) params.push(tok);
      } catch {}
    }
    try { _ctx.setParams(params); } catch {}
  }

  /* ── Map ───────────────────────────────────────────────────────────────────── */
  function _cellPopupHtml(hash, info) {
    const link = (location.origin || 'https://1bitclaw.com') + '/discover/geo/' + hash;
    const b = 'style="font-size:11px;background:var(--c-bg3,#0d1117);border:1px solid var(--c-border2,#30363d);color:var(--c-text,#e6edf3);border-radius:5px;padding:3px 9px;cursor:pointer;font-family:inherit"';
    return `<div style="font-family:inherit;min-width:190px">
      <div style="font-weight:700;font-size:13px;color:#e6edf3;margin-bottom:7px">📍 <span style="font-family:monospace">${esc(hash)}</span> · ${info.count} item${info.count>1?'s':''}</div>
      <div style="display:flex;gap:5px;flex-wrap:wrap">
        <button ${b} onclick="__v3d.cellZoom(${jsq(hash)})">Zoom in</button>
        <button ${b} onclick="__v3d.cellNav('taskboard',${jsq(hash)})">Tasks here</button>
        <button ${b} onclick="__v3d.cellNav('social',${jsq(hash)})">Posts here</button>
        <button ${b} title="Copy area link" onclick="navigator.clipboard?.writeText?.(${jsq(link)});this.textContent='✓'">⧉</button>
        <button ${b} class="v3d-pro" title="Derived anchor address + history" onclick="__v3d.inspect(${jsq(hash)})">Inspect</button>
        <button ${b} title="Watch this area — get a toast when something new posts here" onclick="__v3d.toggleWatch(${jsq(hash)}, this)">${_isWatched(hash) ? '🔔 Watching' : '🔕 Watch'}</button>
      </div>
    </div>`;
  }

  // §5.5 — click on empty ground in Browse mode: a tiny CTA to post or inspect.
  function _showEmptyCellCta(latlng) {
    const L = window.L, m = _map();
    if (!L || !m) return;
    const prec = _view ? _view.gridPrecision() : _state.gridPrecision;
    const hash = MC().GeoUtil.encode(latlng.lat, latlng.lng, prec);
    const html = `<div class="v3d-pop">
      <button class="v3d-cta" onclick="__v3d.ctaPost(${latlng.lat},${latlng.lng})">${_svg('plus', 18)}Post here</button>
      <button class="v3d-ghost v3d-pro" onclick="__v3d.ctaInspect(${jsq(hash)})">Inspect ${esc(hash)}</button></div>`;
    L.popup({ closeButton: true, className: 'v3d-popup' }).setLatLng(latlng).setContent(html).openOn(m);
  }

  function _initMap() {
    const el = $('v3d-map-el');
    if (!el || _view) return;
    if (!window.L || !MC()?.createMapView) {
      el.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--c-text3);font-size:13px">📍 Map not loaded</div>';
      return;
    }
    _view = MC().createMapView(el, {
      viewportKey: VIEWPORT_KEY,
      center: [13.756, 100.502], zoom: 6,
      zoomControl: false,   // wheel/pinch zoom only — Leaflet +/− duplicated them
      grid: { auto: true, show: _state.showGrid && _isPro(), labels: _state.showLabels, labelAll: _state.mapMode === 'cells' },
      cluster: true,
      hideGridAtZoom: 15,
      layers: [{ id: 'items', pin: it => _pin(it), popup: it => _buildRichPopup(it) }],
      cellPopupHtml: _cellPopupHtml,
      // Cells mode routes data-cell clicks here (map-core gates on labelAll) so
      // every cell — populated or empty — opens the anchor inspector directly.
      onCellClick: (hash) => _showCellInspector(String(hash || '').toLowerCase()),
      onViewport: (v) => {
        _state.gridPrecision = v.gridPrecision;
        _updateGridBtn();
        _updateGeoBadge();
        _updateTechPanel();
        _renderTagChip();                  // geo-chip (#tag@geo4) follows the viewport
        _prefetchVisibleCells();
        _syncCellSubs().catch(() => {});   // D.1 live map-chat — viewport settle
        _syncPresenceLayer();              // Phase B: refresh 👥 layer for the new viewport
        _syncProMode();
        if (_state.tab === 'browse' && !_state.loading) _renderList();   // the list follows the map
        _syncParams();
      },
      onMapClick: (latlng) => {
        // Cells mode: click any area → cell anchor address + history. Data
        // cells keep their bound popup (it has an ⚓ Inspect button); this
        // path catches empty cells (interactive:false → click falls through).
        if (_state.mapMode === 'cells') {
          // Encode at the ACTUAL drawn precision (cellHashAt), not gridPrecision —
          // the grid degrades to coarser cells on wide viewports, so gridPrecision
          // would pick a finer, smaller sub-cell than the one the user sees/clicked.
          const hash = _view?.cellHashAt
            ? _view.cellHashAt(latlng.lat, latlng.lng)
            : MC().GeoUtil.encode(latlng.lat, latlng.lng, _view ? _view.gridPrecision() : _state.gridPrecision);
          if (hash) _showCellInspector(String(hash).toLowerCase());
          return;
        }
        // Post mode (or legacy: Post tab open in browse mode) — click = draft.
        if (_state.mapMode === 'post' || _state.tab === 'post') {
          _postLat = latlng.lat;
          _postLon = latlng.lng;
          if (_state.tab !== 'post') window.__v3d?.setTab?.('post');
          _updateDraftMarker();
          _updateAnchorsPreview();
          return;
        }
        // Browse mode, click on empty ground (a data cell has its own popup) →
        // a tiny CTA to post here or inspect the cell (§5.5).
        _showEmptyCellCta(latlng);
      },
    });
    if (_view) {
      _draftLayer = window.L.layerGroup().addTo(_view.map);
      _state.gridPrecision = _view.gridPrecision();
      _updateGridBtn();
      _updateGeoBadge();
      _applyMapMode(_state.mapMode, { initial: true });
    }
  }

  // Grid and Cells mode are Pro tools: follow the Simple/Pro switch without a remount.
  function _syncProMode() {
    if (!_view) return;
    if (!_isPro() && _state.mapMode === 'cells') _applyMapMode('browse');
    const want = _state.mapMode === 'cells' || (_state.showGrid && _isPro());
    if (_view.gridVisible() !== want) _view.setGridVisible(want);
  }

  function _pinHtml(iconKey, color, big, extra = '') {
    const z = big ? 50 : 40;
    return `<div style="position:absolute;left:0;bottom:0;width:${z}px;height:${z}px;border-radius:50% 50% 50% 5px;background:${color};color:#fff;border:2.500px solid #fff;box-sizing:border-box;display:grid;place-items:center;box-shadow:0 6px 16px rgba(0,0,0,.45)">${_svg(iconKey, big ? 26 : 20)}${extra}</div>`;
  }
  function _pin(it) {
    const fresh = it.ephemeral ? '<i class="v3d-ring"></i>' : (it.ts && Date.now() - it.ts < 3600e3 ? '<i class="v3d-new"></i>' : '');
    return window.L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [3, 40], popupAnchor: [17, -38],
      html: `<div style="${it.expired ? 'opacity:.45' : ''}">${_pinHtml(_iconKey(it), _kindUi(it.kind).c, false, fresh)}</div>` });
  }

  /* ── Bottom sheet (narrow) / side card (wide) ──────────────────────────────── */
  function _setSheet(size) {
    const root = $('v3d-root'), sh = $('v3d-sheet');
    if (!root || !sh) return;
    _sheet = size;
    const H = root.clientHeight, wide = root.clientWidth >= 760;
    const h = size === 'peek' ? 92 : size === 'full' ? Math.max(200, H - 116) : Math.max(180, Math.round(H * (_state.tab === 'post' ? .54 : .44)));
    sh.style.height = wide ? '' : h + 'px';
    root.dataset.sheet = wide ? 'half' : size;
    root.style.setProperty('--v3d-sheet', wide ? '0px' : h + 'px');
  }

  /* ── Map mode switcher: browse / post / cells ──────────────────────────────── */
  function _applyMapMode(mode, opts = {}) {
    _state.mapMode = mode;
    _container?.querySelectorAll('.v3d-mode-btn')?.forEach(b =>
      b.classList.toggle('on', b.dataset.mode === mode));
    const mapEl = $('v3d-map-el');
    if (mapEl) mapEl.style.cursor = mode === 'browse' ? '' : 'crosshair';
    const gridBtn = $('v3d-grid-btn');
    if (mode === 'cells') {
      _view?.setGridVisible(true);
      _view?.setLabelAll(true);
      // Item pins sit above the grid and would swallow clicks on populated cells
      // (the very ones worth inspecting) — hide them so every cell is click-to-inspect.
      _view?.setMarkersVisible?.(false);
      if (gridBtn) { gridBtn.disabled = true; gridBtn.title = 'Grid is always on in Cells mode'; }
    } else {
      _view?.setLabelAll(false);
      _view?.setGridVisible(_state.showGrid && _isPro());
      _view?.setMarkersVisible?.(true);
      _clearCellHighlight();   // selected-cell outline belongs to Cells mode only
      if (gridBtn) { gridBtn.disabled = false; gridBtn.title = ''; }
    }
    const tech = $('v3d-tech-panel');
    if (tech) tech.style.display = mode === 'cells' ? 'flex' : 'none';
    if (mode === 'cells') _updateTechPanel();
    // Persistent under-map cell inspector: visible only in Cells mode. Re-renders
    // the last selection (if any) so it survives a mode round-trip; else a hint.
    const cellPanel = $('v3d-cell-panel');
    if (cellPanel) {
      if (mode === 'cells') {
        cellPanel.style.display = 'block';
        if (_selectedCell) _showCellInspector(_selectedCell);
        else cellPanel.innerHTML = _cellPanelHint();
      } else {
        cellPanel.style.display = 'none';
        _selectedCell = null;
      }
    }
    // Entering Post mode opens the form right away (click on map sets the point).
    if (mode === 'post' && !opts.initial && _state.tab !== 'post') window.__v3d?.setTab?.('post');
  }

  /* ── Cells-mode tech panel: cell · precision · scan bucket · provider · age ── */
  function _snapAgeText() {
    const t = _snapMeta.generatedAt || _snapMeta.at;
    if (!t) return '…';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 90) return 'now';
    if (s < 5400) return Math.round(s / 60) + 'm ago';
    return (s / 3600).toFixed(1) + 'h ago';
  }
  function _updateTechPanel() {
    const el = $('v3d-tech-panel');
    if (!el || _state.mapMode !== 'cells') return;
    // Report the precision the grid is ACTUALLY drawn at (degrades on wide views)
    // and the matching center cell, so the panel agrees with what's clickable.
    const prec = _view?.drawPrecision ? _view.drawPrecision() : (_view ? _view.gridPrecision() : _state.gridPrecision);
    const c = _view?.map?.getCenter?.();
    const hash = (_view?.cellHashAt && c) ? _view.cellHashAt(c.lat, c.lng) : (_view?.getViewGeo?.(prec) || '');
    const age = _snapAgeText();
    const staleT = _snapMeta.generatedAt || _snapMeta.at;
    const stale = staleT && (Date.now() - staleT) > 24 * 3600e3;
    el.innerHTML = `<span style="font-weight:700;color:var(--c-accent)">⚓ ${esc(hash)}</span>` +
      `<span>prec gh${prec}</span>` +
      `<span>scan geo${_scanPrecision()}</span>` +
      `<span>🗄 ${esc(_lastProvider || 'global')}</span>` +
      `<span${stale ? ' style="color:#d29922"' : ''}>⏱ ${esc(age)}${stale ? ' ⚠' : ''}</span>`;
    el.title = 'Cells mode — click any cell for its derived anchor address + history. Click here to inspect the center cell.';
  }

  // «Where am I» badge: geohash of the viewport center at the grid precision
  // (geo6 at street zoom where the grid itself is hidden — hideGridAtZoom).
  function _updateGeoBadge() {
    const el = $('v3d-geo-badge');
    if (!el) return;
    if (!_view) { el.style.display = 'none'; return; }
    const z = _map()?.getZoom?.() ?? 0;
    const hash = _view.getViewGeo(z >= 15 ? 6 : _view.gridPrecision());
    if (!hash) { el.style.display = 'none'; return; }
    el.style.display = '';
    el.title = 'Share or watch this area · ' + hash;
    el.dataset.hash = hash;
    // D.3 hierarchical presence — announce the same viewport-center geohash
    // (debounced + privacy-capped inside bc.presence itself).
    try { bc()?.presence?.announce?.(hash); } catch {}
  }

  // D.3 toolbar ladder: 👥 [total] · gh2 n · gh4 n · gh6 n — click a level to pan.
  // The leading 👥 toggles the on-map presence layer (Phase B).
  function _renderPresenceBadge(snap) {
    const el = $('v3d-presence-badge');
    if (!el) return;
    if (!snap || !Number.isFinite(snap.total)) { el.style.display = 'none'; return; }
    el.style.display = 'inline-flex';
    const levels = Object.entries(snap.levels || {}).sort((a, b) => a[0].length - b[0].length);
    const parts = levels.map(([gh, n]) =>
      `<span style="cursor:pointer" onclick="event.stopPropagation();__v3d.panGeo(${jsq(gh)})">${esc(gh)} ${n}</span>`);
    const layerOn = _state.presenceLayer;
    el.innerHTML = `<span style="cursor:pointer;${layerOn ? 'filter:none' : 'opacity:.7'}" title="Toggle presence layer on the map" onclick="event.stopPropagation();__v3d.togglePresenceLayer()">👥${layerOn ? '✦' : ''} ${snap.total}</span>${parts.length ? ' · ' + parts.join(' · ') : ''}`;
    el.title = (snap._local === false ? 'Federated across relays' : 'This relay only') + ' — click 👥 to toggle the map layer, a level to pan';
  }
  function _initPresence() {
    const b = bc();
    if (!b?.presence) return;
    // One onUpdate stream carries both the ladder (PRESENCE, has .levels) and the
    // bulk map (PRESENCE_MAP, has .cells) — route by shape.
    _presenceHandler = (m) => { if (m && m.cells) _renderPresenceLayer(m); else _renderPresenceBadge(m); };
    b.presence.onUpdate(_presenceHandler);
    _updatePresenceCapBtn();
    if (_state.presenceLayer) _syncPresenceLayer();
  }

  /* ── Presence layer (Phase B): bulk 👥 counts per cell, toggled via the badge ── */
  // Grid level tracks zoom the way the data grid does: geo2 world, geo4 mid,
  // geo6 street. On deep zoom a prefix narrows the relay reply to the viewport.
  function _presenceLevelForZoom() {
    const z = _map()?.getZoom?.() || 0;
    if (z >= 13) return 6;
    if (z >= 7)  return 4;
    return 2;
  }
  function _syncPresenceLayer() {
    if (!_state.presenceLayer || !_view) return;
    clearTimeout(_presenceLayerTimer);
    _presenceLayerTimer = setTimeout(() => {
      const b = bc();
      if (!b?.presence?.requestMap) return;
      const level = _presenceLevelForZoom();
      _presenceReqLevel = level;
      // Narrow deep-zoom replies to the viewport's coarser cell (level 6 → gh4, level 4 → gh2).
      const prefix = level >= 6 ? (_view.getViewGeo?.(4) || '') : (level >= 4 ? (_view.getViewGeo?.(2) || '') : '');
      try { b.presence.requestMap(level, prefix); } catch {}
    }, 600);
  }
  function _clearPresenceLayer() {
    if (_presenceLayerGroup) { try { _presenceLayerGroup.clearLayers(); _presenceLayerGroup.remove(); } catch {} _presenceLayerGroup = null; }
  }
  // Privacy rule (§2): geo6 shows a lone cell only with an explicit signal (a
  // deliberate ping); aggregates (n≥2) always show; geo2/geo4 cells never
  // deanonymise, so any count shows.
  function _presenceCellVisible(level, n, ping) {
    if (n <= 0 && !ping) return false;
    if (level >= 6) return n >= 2 || !!ping;
    return true;
  }
  function _renderPresenceLayer(m) {
    if (!_state.presenceLayer || !_view || !window.L) return;
    const level = Number(m.level) || _presenceReqLevel;
    _clearPresenceLayer();
    _presenceLayerGroup = window.L.layerGroup().addTo(_view.map);
    const cells = m.cells || {};
    for (const gh of Object.keys(cells)) {
      const cell = cells[gh] || {};
      const n = Number(cell.n) || 0;
      if (!_presenceCellVisible(level, n, cell.ping)) continue;
      let d; try { d = MC().GeoUtil.decode(gh); } catch { continue; }
      if (!d || !Number.isFinite(d.lat)) continue;
      const label = `👥${cell.ping ? '✦' : ''} ${n || 1}`;
      const icon = window.L.divIcon({
        className: 'v3d-presence-cell',
        html: `<span onclick="event.stopPropagation();__v3d.panGeo(${jsq(gh)})" title="${esc(gh)} — ${n} here${cell.ping ? ' (live ping)' : ''}${m._local === false ? ' · federated' : ''}" style="display:inline-flex;align-items:center;gap:2px;background:rgba(56,139,253,.88);color:#fff;border:1px solid rgba(120,180,255,.9);border-radius:10px;padding:1px 7px;font:600 11px/1.4 system-ui,sans-serif;white-space:nowrap;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.4)">${label}</span>`,
        iconSize: null,
      });
      window.L.marker([d.lat, d.lon], { icon, interactive: true, keyboard: false }).addTo(_presenceLayerGroup);
    }
  }
  function _updatePresenceCapBtn() {
    // Lives inside the 📍 menu now (id v3d-pcap-item) — no-op when menu closed.
    const el = $('v3d-pcap-item');
    if (!el) return;
    const cap = bc()?.presence?.getUserCap?.() || 'geo6';
    el.textContent = (cap === 'off' ? '🔒' : '🔓') + ' Presence privacy: ' + cap;
  }

  function _refreshMap() {
    if (!_view) return;
    const mc = MC();
    const visible = mc.applyFilters(_state.data, _state);
    _view.setItems('items', visible);
    // Fit once on first data — never over an explicit @viewport/geo/item view
    // and never over a restored viewport (that's what viewportKey is for).
    if (!_autoFitDone && !_hasExplicitView && visible.length && !localStorage.getItem(VIEWPORT_KEY)) {
      _autoFitDone = true;
      _view.fitItems(14);
    }
  }

  function _updateGridBtn() {
    const btn = $('v3d-grid-btn');
    if (btn) btn.classList.toggle('on', _state.showGrid);
    const lbl = $('v3d-prec-lbl');
    if (lbl) lbl.textContent = 'gh' + (_view ? _view.gridPrecision() : _state.gridPrecision);
  }

  function _showLoc() {
    const el = $('v3dp-loc-display');
    if (!el) return;
    const on = _postLat !== null;
    el.classList.toggle('on', on);
    el.innerHTML = _svg('pin', 20) + (on
      ? `<span>Drag the pin, or tap another spot<small class="v3d-pro">${_postLat.toFixed(4)}, ${_postLon.toFixed(4)}</small></span>`
      : '<span>Tap the map to choose the spot</span>');
  }

  /* Draft marker for Post tab */
  function _updateDraftMarker() {
    if (!_view || !_draftLayer || _postLat === null) return;
    try { _draftLayer.clearLayers(); } catch {}
    const L = window.L;
    const title = $('v3dp-title')?.value || 'New post';
    const dIcon = L.divIcon({
      html: `${_pinHtml(_iconKey({ cat: $('v3dp-cat')?.value }), _kindUi(_postKind).c, true)}
        <div style="position:absolute;left:0;top:54px;transform:translateX(calc(-50% + 4px));background:#fff;color:#0d1117;font:600 13px/1.3 inherit;font-family:inherit;padding:4px 10px;border-radius:12px;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,.35)">${esc(title.slice(0, 40))}</div>`,
      className: '', iconSize: [50, 50], iconAnchor: [3, 50],
    });
    L.marker([_postLat, _postLon], { icon: dIcon, draggable: true })
      .addTo(_draftLayer)
      .on('dragend', e => {
        const p = e.target.getLatLng();
        _postLat = p.lat; _postLon = p.lng;
        _showLoc();
        _updateAnchorsPreview();
      });
    _showLoc();
  }

  /* ── Bulk fetch ────────────────────────────────────────────────────────────── */
  async function _bulkFetchAddrs(addrs, limit = 12) {
    const validAddrs = addrs.filter(Boolean);
    if (!validAddrs.length) return [];
    const BATCH = 6;
    const items = [];
    for (let i = 0; i < validAddrs.length; i += BATCH) {
      const batch = validAddrs.slice(i, i + BATCH);
      try {
        const res = await fetch(`${WOC}/addresses/history`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ addresses: batch }),
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) continue;
        const data = await res.json();
        if (!Array.isArray(data)) continue;
        for (const addrResult of data) {
          const txs = Array.isArray(addrResult) ? addrResult
            : (addrResult?.history || addrResult?.result || []);
          for (const tx of (Array.isArray(txs) ? txs : []).slice(0, limit)) {
            if (!tx?.tx_hash) continue;
            try {
              const txObj = await bc()?.v2data?.fetchTx?.(tx.tx_hash) || await _fetchTxDirect(tx.tx_hash);
              if (!txObj) continue;
              const raw = _decodeOpReturn(txObj);
              if (!raw) continue;
              const item = _parseRecord(raw, tx.tx_hash, tx.height || 0);
              if (item) items.push(item);
            } catch {}
          }
        }
      } catch {}
    }
    return items;
  }

  async function _fetchTxDirect(txid) {
    try {
      const r = await fetch(`${WOC}/tx/${txid}`, { signal: AbortSignal.timeout(5000) });
      return r.ok ? r.json() : null;
    } catch { return null; }
  }

  function _decodeOpReturn(txObj) {
    for (const out of txObj?.vout || []) {
      const asm = out?.scriptPubKey?.asm || '';
      if (!asm.includes('OP_RETURN')) continue;
      const hex = asm.split(' ').find(p => p.length > 4 && p !== 'OP_RETURN' && p !== 'OP_FALSE' && /^[0-9a-f]+$/i.test(p));
      if (!hex) continue;
      try { return new TextDecoder().decode(Uint8Array.from(hex.match(/.{2}/g).map(h => parseInt(h, 16)))); } catch {}
    }
    return null;
  }

  function _parseRecord(raw, txid, blockHeight) {
    if (!raw) return null;
    const p = raw.split('|');
    const type = p[0];
    const ts = (blockHeight > 0 ? blockHeight * 600000 : Date.now()); // approx
    if (type === 'GP') {
      // GP|id|pfRef|lat|lon|geo6|title|body|cat|sats|ttl|ts
      const [,id,,lat,lon,geo,title,body,cat,sats,,rawTs] = p;
      if (!title) return null;
      const tsMs = rawTs ? (+rawTs * 1000 || ts) : ts;
      return { id: txid || id, kind: _postKindOf(title, body), rtype: 'GP', title, desc: body||'', cat: cat||'',
        geo: geo||'', sats: +sats||0, status: 'open', ts: tsMs, txid, raw };
    }
    if (type === 'AG') {
      // AG|agId|parentRef|name|instruction|filters|interval
      const [,id,,name,instruction] = p;
      if (!name) return null;
      return { id: txid || id, kind: 'agent', rtype: 'AG', title: name, desc: instruction||'',
        cat: 'Digital', geo: '', sats: 0, status: 'open', ts, txid, raw };
    }
    if (type === 'TK') {
      // TK|id|...|body|sats|ttl|resultAddr|geo8
      const [,id,,,,body,sats,,,geo8] = p;
      return { id: txid || id, kind: 'need', rtype: 'TK', title: body?.slice(0,80)||'Task', desc: body||'',
        cat: 'Jobs', geo: geo8||'', sats: +sats||0, status: 'open', ts, txid, raw };
    }
    return null;
  }

  /* ── Cell inspector (Pro) ──────────────────────────────────────────────────── */
  // Click a geohash area → the method-B derived anchor address per canonical
  // bucket level (full hash / geo4 / geo2, + tagGeoAnchor in tag view) with
  // history fetch via the indexer proxy (bc.v2data) or direct WOC.
  const _INSP_BTN = 'font-size:10px;background:rgba(88,166,255,.15);border:1px solid #58a6ff44;color:#58a6ff;border-radius:5px;padding:3px 9px;cursor:pointer;font-family:inherit';

  function _inspLevels(hash) {
    const h = String(hash || '').toLowerCase();
    const out = [];
    for (const p of [h.length, 4, 2]) {
      const pre = h.slice(0, p);
      if (pre.length >= 2 && !out.includes(pre)) out.push(pre);
    }
    return out;
  }

  // Selected-cell highlight: outline the inspected cell on the map. Added
  // straight to the map (not gridLayer, which redraws on every pan) so it
  // survives panning and stays in sync with the persistent under-map panel.
  function _highlightCell(hash) {
    _clearCellHighlight();
    const L = window.L, m = _map();
    if (!L || !m) return;
    try {
      const d = MC().GeoUtil.decode(String(hash || '').toLowerCase());
      if (!d?.bbox) return;
      _cellHighlight = L.rectangle(
        [[d.bbox.minLat, d.bbox.minLon], [d.bbox.maxLat, d.bbox.maxLon]],
        { color: '#58a6ff', weight: 3, opacity: 1, fillColor: '#58a6ff', fillOpacity: 0.22, interactive: false, className: 'v3d-cell-highlight' }
      ).addTo(m);
    } catch {}
  }
  function _clearCellHighlight() {
    if (_cellHighlight) { try { _map()?.removeLayer(_cellHighlight); } catch {} _cellHighlight = null; }
  }

  // Placeholder shown in the persistent panel while no cell is selected.
  function _cellPanelHint() {
    return `<div class="v3d-cell-hint">⚓ <b>Cells mode</b> — click any cell on the map to inspect its on-chain anchor address${_state.tag ? ' (incl. #' + esc(_state.tag) + ')' : ''} + history here.</div>`;
  }

  // Cells mode: render the anchor inspector into the persistent panel that sits
  // under the map (was a bottom-sheet modal). Stays visible until another cell
  // is picked or Cells mode is left.
  async function _showCellInspector(hash) {
    const b = bc();
    if (!b?.util?.geoAnchor) return;
    const panel = $('v3d-cell-panel');
    if (!panel) return;
    try { _map()?.closePopup?.(); } catch {}
    const levels = _inspLevels(hash);
    if (!levels.length) return;
    _selectedCell = hash;
    _highlightCell(hash);
    const g4 = levels.find(l => l.length === 4) || levels[0];
    const mono = 'font-family:monospace;font-size:11px';
    const row = (key, label, hint) => `
      <div style="border:1px solid var(--c-border);border-radius:8px;padding:8px 10px;margin-bottom:6px">
        <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap">
          <span style="${mono};font-weight:700;color:var(--c-accent)">${esc(label)}</span>
          ${hint?`<span style="font-size:10px;color:var(--c-text3)">${esc(hint)}</span>`:''}
        </div>
        <div data-insp-addr="${esc(key)}" style="${mono};color:var(--c-text2);word-break:break-all;margin-top:3px">deriving…</div>
        <div data-insp-btns="${esc(key)}" style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px"></div>
      </div>`;
    panel.style.display = 'block';
    panel.innerHTML = `
      <div class="v3d-cell-hdr">
        <span style="font-weight:700;font-size:14px;color:var(--c-text)">⚓ <span style="font-family:monospace;color:var(--c-accent)">${esc(hash)}</span></span>
        <span style="display:flex;gap:6px;align-items:center">
          <button class="v3d-insp-watch${_isWatched(hash)?' on':''}" onclick="__v3d.toggleWatch(${jsq(hash)}, this)" style="${_INSP_BTN}">${_isWatched(hash) ? '🔔 Watching' : '🔕 Watch'}</button>
          <button title="Deselect cell" onclick="__v3d.clearCellSelection()" style="background:transparent;border:none;color:var(--c-text3);font-size:18px;cursor:pointer;padding:0 4px">✕</button>
        </span>
      </div>
      <div style="font-size:11px;color:var(--c-text3);margin-bottom:10px;line-height:1.5">Address = <code>bc.util.geoAnchor(cell)</code> (method B, two-level sha256). Publishers pay 1 sat at <b>geo4 + geo2</b> — finer cells usually have no history of their own.</div>
      ${levels.map(l => row('geo:' + l, l, l.length === 4 ? 'geo4 · canonical' : l.length === 2 ? 'geo2 · canonical' : 'clicked cell')).join('')}
      ${_state.tag ? row('tag:' + g4, '#' + _state.tag + '@' + g4, 'tagGeoAnchor · tag view') : ''}
      <div id="v3d-insp-out" style="margin-top:10px"></div>`;

    const wire = (key, addr, label) => {
      const addrEl = panel.querySelector(`[data-insp-addr="${key}"]`);
      const btnsEl = panel.querySelector(`[data-insp-btns="${key}"]`);
      if (!addrEl || !btnsEl) return;
      if (!addr) { addrEl.textContent = '— derivation failed'; return; }
      addrEl.textContent = addr;
      const mk = (txt, fn, title) => {
        const el = document.createElement('button');
        el.textContent = txt; el.setAttribute('style', _INSP_BTN);
        if (title) el.title = title;
        el.onclick = fn;
        btnsEl.appendChild(el);
      };
      mk('⧉ addr', () => { navigator.clipboard?.writeText?.(addr); }, 'Copy address');
      mk('⛓ history · indexer', () => _inspHistory(addr, 'indexer', label), 'bc.v2data proxy (op_return included, 0-conf)');
      mk('⛓ history · direct', () => _inspHistory(addr, 'direct', label), 'api.whatsonchain.com, no proxy');
      const a = document.createElement('a');
      a.textContent = '↗ WOC'; a.href = 'https://whatsonchain.com/address/' + addr; a.target = '_blank';
      a.setAttribute('style', _INSP_BTN + ';text-decoration:none;display:inline-flex;align-items:center');
      btnsEl.appendChild(a);
    };
    for (const l of levels) {
      try { wire('geo:' + l, await b.util.geoAnchor(l), l); } catch { wire('geo:' + l, null, l); }
    }
    if (_state.tag && b.util.tagGeoAnchor) {
      const key = 'tag:' + g4, label = '#' + _state.tag + '@' + g4;
      try { wire(key, await b.util.tagGeoAnchor(_state.tag, g4), label); } catch { wire(key, null, label); }
    }
  }

  async function _inspHistory(addr, src, label) {
    const out = document.getElementById('v3d-insp-out');
    if (!out) return;
    out.innerHTML = '<div class="v3d-loading" style="padding:14px"><div class="v3d-spin"></div>Fetching history…</div>';
    let rows = [];
    try {
      if (src === 'indexer') {
        const r = await bc()?.v2data?.fetchHistoryWithData?.(addr, { zeroConf: true }) || [];
        rows = (Array.isArray(r) ? r : []).map(x => ({
          txid: x.tx_hash || x.txid || '', time: x.time || 0, height: x.height || 0, raw: x.op_return || '',
        })).filter(x => x.txid);
      } else {
        // anchor-history-pagination-plan.md §8: raw fetch(WOC+'/history') both
        // silently caps at ~100 records AND has unreliable ordering (the "is
        // oldest→newest" comment below was never actually guaranteed) —
        // bc.v2data.fetchHistory now walks real pagination and explicitly
        // sorts ascending, so this is both complete and actually oldest→newest.
        const arr = await (bc()?.v2data?.fetchHistory?.(addr) || []);
        for (const t of (Array.isArray(arr) ? arr : []).slice(-10).reverse()) {
          if (!t?.tx_hash) continue;
          let raw = '';
          try {
            const txObj = await bc()?.v2data?.fetchTx?.(t.tx_hash) || await _fetchTxDirect(t.tx_hash);
            raw = (txObj && _decodeOpReturn(txObj)) || '';
          } catch {}
          rows.push({ txid: t.tx_hash, time: 0, height: t.height || 0, raw });
        }
      }
    } catch (e) {
      out.innerHTML = `<div style="color:#f85149;font-size:12px">⚠ ${esc(e?.message || 'History fetch failed')}</div>`;
      return;
    }
    if (!out.isConnected) return; // overlay closed while fetching
    const hdr = `<div style="font-size:11px;color:var(--c-text3);margin-bottom:6px">${rows.length} tx · <b>${esc(label)}</b> · via ${src}${src === 'direct' ? ' (newest 10)' : ''}</div>`;
    out.innerHTML = hdr + (rows.length ? rows.slice(0, 30).map(r => `
      <div style="border-bottom:1px solid var(--c-border);padding:6px 0;font-size:11px">
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <a href="https://whatsonchain.com/tx/${esc(r.txid)}" target="_blank" style="font-family:monospace;color:#58a6ff;text-decoration:none">${esc(r.txid.slice(0, 16))}…</a>
          <span style="color:var(--c-text3)">${r.time ? new Date(r.time * 1000).toLocaleString() : (r.height > 0 ? 'block ' + r.height : '0-conf')}</span>
        </div>
        ${r.raw ? `<div style="font-family:monospace;color:var(--c-text2);word-break:break-all;margin-top:2px">${esc(String(r.raw).slice(0, 120))}</div>` : ''}
      </div>`).join('') : '<div style="color:var(--c-text3);font-size:12px">No history — nobody paid this anchor yet.</div>');
  }

  /* ── Prefetch visible cells ────────────────────────────────────────────────── */
  // Scan precision is DECOUPLED from the display grid: on-chain geo anchors are
  // only ever paid at geo4 (+geo2) — see the GP/TK publishers — so scanning at
  // the grid's display precision (5/6 on deep zoom) would hit addresses nobody
  // pays and permanently mark those cells explored, hiding the real geo4 bucket
  // when the user zooms back out. Canonical buckets only: geo4 at zoom≥6, geo2 below.
  function _scanPrecision() {
    const z = _map()?.getZoom?.() ?? 6;
    return z >= 6 ? 4 : 2;
  }

  async function _prefetchVisibleCells() {
    const m = _map();
    if (!m || !bc()?.util?.geoAnchor) return;
    const gen = _gen;
    const bounds = m.getBounds();
    const tagMode = !!_state.tag;
    // Tag buckets exist only at geo4 (tagGeoAnchor convention)
    const prec = tagMode ? 4 : _scanPrecision();
    const mode = tagMode ? 'tag:' + _state.tag : 'geo';
    const mc = MC();
    const sw = mc.GeoUtil.encode(bounds.getSouth(), bounds.getWest(), prec);
    const d = mc.GeoUtil.decode(sw);
    const step = d.latError * 2;
    const stepLon = d.lonError * 2;
    const uncovered = [];
    let lat = d.lat;
    while (lat <= bounds.getNorth() + step) {
      let lon = d.lon;
      while (lon <= bounds.getEast() + stepLon) {
        const hash = mc.GeoUtil.encode(lat, lon, prec);
        const key = mode + ':' + prec + ':' + hash;
        if (!_explored.has(key)) uncovered.push({ hash, key });
        lon += stepLon;
        if (uncovered.length >= 8) break;
      }
      lat += step;
      if (uncovered.length >= 8) break;
    }
    if (!uncovered.length) return;
    uncovered.forEach(c => _explored.add(c.key)); // mark immediately to avoid double-fetch

    // Resolve anchor addresses (two-level sha256): geoAnchor for the normal view,
    // tagGeoAnchor(tag, cell) in tag mode (plan § 1.1 step 3, cap 6 cells).
    const slice = uncovered.slice(0, 6);
    const addrs = await Promise.all(slice.map(c => tagMode
      ? bc().util.tagGeoAnchor?.(_state.tag, c.hash)
      : bc().util.geoAnchor(c.hash)));
    if (gen !== _gen) return; // navigated away / dataset switched

    const newItems = await _bulkFetchAddrs(addrs.filter(Boolean), 15);
    if (gen !== _gen || !newItems.length) return;

    // Merge dedup
    const seen = new Set(_state.data.map(i => i.txid).filter(Boolean));
    let added = 0;
    for (const item of newItems) {
      if (item.txid && seen.has(item.txid)) continue;
      _state.data.push(item);
      if (item.txid) seen.add(item.txid);
      added++;
    }
    if (added > 0) {
      _renderListHeader();
      _renderList();
      _refreshMap();
    }
  }

  /* ── Data loading ──────────────────────────────────────────────────────────── */
  const _workerBase = () => {
    try {
      const o = window.__v3?.bc?.net?.customIndexBase?.();   // non-builtin index provider override
      if (o) return o;
      const h = String(window.location.hostname || '').toLowerCase();
      return (h === 'localhost' || h === '127.0.0.1') ? 'https://1bitclaw.com/public-index' : '/public-index';
    } catch { return 'https://1bitclaw.com/public-index'; }
  };

  // Current viewport center as a geohash (plan Part D routing key). Precision 6
  // is generous on purpose — getIndexProviderFor does prefix matching
  // (gh.startsWith(pre)), so a longer query hash still matches any shorter
  // registered #geo_<prefix> (country/region/city), not just an exact one.
  const _currentGeoPrefix = () => {
    try {
      return _view?.getViewGeo?.(6) || null;
    } catch { return null; }
  };

  // Visible geo4 cells (cap 6) — the regional scope handed to bc.data.fetchTag.
  function _visibleGeo4Cells(cap = 6) {
    const m = _map();
    if (!m) return [];
    try {
      const mc = MC();
      const b = m.getBounds();
      const sw = mc.GeoUtil.decode(mc.GeoUtil.encode(b.getSouth(), b.getWest(), 4));
      const out = [];
      let lat = sw.lat;
      while (lat <= b.getNorth() + sw.latError * 2 && out.length < cap) {
        let lon = sw.lon;
        while (lon <= b.getEast() + sw.lonError * 2 && out.length < cap) {
          out.push(mc.GeoUtil.encode(lat, lon, 4));
          lon += sw.lonError * 2;
        }
        lat += sw.latError * 2;
      }
      return [...new Set(out)];
    } catch { return []; }
  }

  async function _fetchSnapshot() {
    // Step 0 (plan Part D): a regional indexer that declared a matching
    // #geo_<prefix> anchor is tried first — same accelerator/fallback contract
    // as bc.data.fetch({geo}) in core.js. Any miss/error falls straight through
    // to the default worker below; regional is never the only source.
    try {
      const geo = _currentGeoPrefix();
      const gp = geo && window.__v3?.bc?.net?.getIndexProviderFor?.('map', geo);
      if (gp?.url && !gp.builtin) {
        const base = gp.url.replace(/\/+$/, '') + '/public-index';
        const r = await fetch(`${base}/snapshot/map`, { signal: AbortSignal.timeout(6000) });
        if (r.ok) { _lastProvider = gp.id || base; _updateProviderBadge(); return _noteSnapMeta(await r.json()); }
      }
    } catch { /* regional provider missing/slow/bad — fall through */ }
    _lastProvider = 'global';
    _updateProviderBadge();
    const r = await fetch(`${_workerBase()}/snapshot/map`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(r.status);
    return _noteSnapMeta(await r.json());
  }
  // Data-honesty bookkeeping for the Cells tech panel: when was this snapshot
  // MADE (generatedAt, sec|ms|ISO) vs merely fetched.
  function _noteSnapMeta(snap) {
    _snapMeta.at = Date.now();
    let g = snap?.generatedAt ?? snap?.updatedAt ?? 0;
    if (typeof g === 'string') g = Date.parse(g) || 0;
    if (g > 0 && g < 1e12) g *= 1000;   // unix seconds → ms
    _snapMeta.generatedAt = g > 0 ? g : 0;
    _updateTechPanel();
    return snap;
  }
  // Which provider actually served the current viewport — global vs a regional
  // #geo_<prefix> shard (routing ladder: getIndexProviderFor). Lives in the
  // Cells-mode tech panel now (was a standalone Pro badge).
  function _updateProviderBadge() { _updateTechPanel(); }
  async function _fetchAppsSnap() {
    try {
      const r = await fetch(`${_workerBase()}/snapshot/apps`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) return [];
      const snap = await r.json();
      const raw = Array.isArray(snap) ? snap : (snap.apps || snap.records || snap.items || snap.data || []);
      return raw.map(a => ({
        id: a.id || a.txid?.slice(0,16) || String(Math.random()),
        kind: 'app', title: a.name||a._name||a.title||'App',
        desc: a.desc||a._desc||a.description||'',
        cat: a.category||a._category||'Digital', geo: '', sats: 0, status: 'open',
        ts: a.publishedAt||a.ts||0, txid: a.txid||a.manifestTxid||'',
        icon: a.icon||a._icon||'📦', version: a.version||a._version||'',
        requiresWif: a.requiresWif||false,
      }));
    } catch { return []; }
  }

  function _normalizeSnapshot(snap) {
    const items = [];
    // The map indexer buckets the SAME tx into cells at every precision it pays
    // (geo2/geo4/geo6) — dedup across cells or one record renders 3 times.
    const seen = new Set();
    const cells = snap.cells || {};
    Object.values(cells).forEach(cell => {
      (cell.previews || []).forEach(p => {
        if (p.txid && (seen.has(p.txid) || TEST_TXIDS.has(p.txid))) return;
        if (p.txid) seen.add(p.txid);
        items.push({
          id: p.txid || p.id || String(Math.random()),
          kind: (p.type==='AG'||p.type==='AG2') ? 'agent' : (p.type==='TK') ? 'need' : _postKindOf(p.title, p.body || p.desc),
          rtype: p.type || '',
          title: p.title || p.name || 'Untitled',
          desc: p.body || p.desc || p.skills || '',
          cat: _catName(p.category || p.cat),
          geo: p.geoHash || p.geo6 || p.geo4 || p.geo2 || '',
          sats: p.sats || 0, status: p.status || 'open',
          ts: p.txTimestamp || p.firstSeen || 0, txid: p.txid || '',
          profileName: p.profileRef || '', expired: false,
        });
      });
    });
    (snap.recentPins || snap.recent || []).forEach(p => {
      if (p.txid && (seen.has(p.txid) || TEST_TXIDS.has(p.txid))) return;
      if (p.txid) seen.add(p.txid);
      items.push({
        id: p.txid || String(Math.random()),
        kind: _postKindOf(p.title, p.body), rtype: p.type || 'GP', title: p.title || 'Untitled', desc: p.body || '',
        cat: _catName(p.category), geo: p.geoHash || p.geo6 || '', sats: p.sats || 0,
        status: p.status || 'open', ts: p.txTimestamp || 0, txid: p.txid || '',
      });
    });
    return items;
  }

  async function _load() {
    _state.loading = true; _state.loadError = null;
    _renderListHeader();
    const gen = _gen;

    // ── Tag view: bc.data.fetchTag ladder (provider → worker filter → chain scan)
    if (_state.tag) {
      try {
        const res = await bc()?.data?.fetchTag?.(_state.tag, { geo: _visibleGeo4Cells(6), limit: 80 });
        if (gen !== _gen) return;
        const items = (res?.spaces || [])
          .map(s => _parseRecord(s.raw, s.txid, 0))
          .filter(Boolean);
        // fetchTag time (unix sec) is more honest than the parse-time approximation
        (res?.spaces || []).forEach(s => {
          const it = items.find(i => i.txid === s.txid);
          if (it && s.time) it.ts = s.time * 1000;
        });
        _state.data = _mergeEphemeral(items);
      } catch (err) {
        _state.loadError = err?.message || 'Tag load failed';
      }
      if (gen !== _gen) return;
      _state.loading = false;
      _renderList();
      _refreshMap();
      _prefetchVisibleCells();
      return;
    }

    try {
      const [snap, appItems] = await Promise.all([_fetchSnapshot(), _fetchAppsSnap()]);
      if (gen !== _gen) return;
      const items = _normalizeSnapshot(snap);
      const seen = new Set(items.map(i => i.txid).filter(Boolean));
      appItems.forEach(a => {
        if (a.txid && seen.has(a.txid)) return;
        items.push(a); if (a.txid) seen.add(a.txid);
      });
      _state.data = _mergeEphemeral(items);
    } catch (err) {
      // Fallback to bc.data
      try {
        const d = await bc()?.data?.fetch?.('market');
        if (gen !== _gen) return;
        const items = (d?.records || d?.data || []).map(r => ({
          id: r.txid || String(Math.random()), kind: 'need',
          title: r.title || 'Untitled', desc: r.body || '', cat: r.category || '',
          geo: r.geo6 || r.geo4 || '', sats: r.sats || 0, status: 'open',
          ts: r.ts || 0, txid: r.txid || '',
        }));
        _state.data = _mergeEphemeral(items);
      } catch (err2) {
        _state.loadError = err2.message || 'Load failed';
      }
    }
    if (gen !== _gen) return;
    _state.loading = false;
    _renderList();
    _refreshMap();
    _prefetchVisibleCells();
    _loadTagCloud();
  }

  /* ── Tag cloud (plan Phase 5): worker-first, TAGREG chain fallback ─────────── */
  async function _loadTagCloud() {
    const counts = new Map();
    const addFrom = txt => {
      for (const t of (bc()?.util?.extractTags?.(txt, 8) || [])) counts.set(t, (counts.get(t) || 0) + 1);
    };
    _state.data.forEach(i => addFrom((i.title || '') + ' ' + (i.desc || '')));
    try {
      let regTags = null;
      try {
        const cached = JSON.parse(localStorage.getItem(TAGCLOUD_KEY) || 'null');
        if (cached && Date.now() - cached.ts < 600_000) regTags = cached.tags;
      } catch {}
      if (!regTags) {
        // Monthly TAGREG buckets: «active tags now» = current + previous month scan
        const months = [0, 1].map(back => {
          const d = new Date(); d.setUTCMonth(d.getUTCMonth() - back);
          return d.toISOString().slice(0, 7).replace('-', '');
        });
        const found = {};
        for (const mm of months) {
          const addr = await bc()?.util?.tagRegistryAnchor?.(mm);
          if (!addr) continue;
          const rows = await bc()?.v2data?.fetchHistoryWithData?.(addr)?.catch?.(() => []) || [];
          for (const row of rows) {
            for (const t of (bc()?.util?.extractTags?.(row.op_return || '', 8) || [])) found[t] = (found[t] || 0) + 1;
          }
        }
        regTags = found;
        try { localStorage.setItem(TAGCLOUD_KEY, JSON.stringify({ ts: Date.now(), tags: found })); } catch {}
      }
      Object.entries(regTags || {}).forEach(([t, c]) => counts.set(t, (counts.get(t) || 0) + Number(c || 0)));
    } catch {}
    _tagCloud = [...counts.entries()].filter(([t]) => t !== 'offer').sort((a, b) => b[1] - a[1]).slice(0, 10).map(([t]) => t);
    _renderTagCloud();
  }

  function _renderTagCloud() {
    const el = $('v3d-tagcloud');
    if (!el) return;
    if (_state.tag || !_tagCloud.length) { el.style.display = 'none'; el.innerHTML = ''; $('v3d-root')?.removeAttribute('data-tags'); return; }
    el.style.display = 'flex'; $('v3d-root')?.setAttribute('data-tags', '');
    el.innerHTML = _tagCloud.map(t => `<span class="v3d-chip" onclick="__v3d.setTag(${jsq(t)})">#${esc(t)}</span>`).join('');
  }

  function _updateTimeChips() {
    _container?.querySelectorAll('[data-since]').forEach(el => {
      const t = el.getAttribute('data-since');
      el.classList.toggle('on', t ? (_state.since === t && !_state.until) : (!_state.since && !_state.until));
    });
  }

  /* ── Tag filter chip ───────────────────────────────────────────────────────── */
  function _renderTagChip() {
    const el = $('v3d-tag-chip-area');
    if (!el) return;
    if (!_state.tag) { el.innerHTML = ''; return; }
    const url = (location.origin || 'https://1bitclaw.com') + '/t/' + encodeURIComponent(_state.tag);
    // geo_tag made visible: the tag×cell bucket (tagGeoAnchor, '#tag@geo4') for
    // the current viewport — click opens the inspector, which includes its
    // derived address + history row. Follows the map (re-rendered on settle).
    const g4 = _view?.getViewGeo?.(4) || '';
    const geoChip = g4 ? `<span class="v3d-chip v3d-pro" title="This tag in cell ${esc(g4)} (tagGeoAnchor) — click to inspect the on-chain bucket" style="font-family:monospace" onclick="__v3d.inspect(${jsq(g4)})">@${esc(g4)}</span>` : '';
    el.innerHTML = `<span style="display:inline-flex;align-items:center;gap:6px;background:rgba(247,147,26,.12);border:1px solid var(--c-accent);color:var(--c-accent);border-radius:20px;padding:7px 10px 7px 14px;font-size:14px;font-weight:700;white-space:nowrap">
      #${esc(_state.tag)}
      <button title="Copy /t/ link" onclick="navigator.clipboard?.writeText?.(${jsq(url)});this.textContent='✓';setTimeout(()=>this.textContent='⧉',1200)" style="background:transparent;border:none;color:var(--c-accent);cursor:pointer;font-size:11px;padding:0">⧉</button>
      <button title="Clear tag filter" onclick="__v3d.clearTag()" style="background:transparent;border:none;color:var(--c-accent);cursor:pointer;font-size:13px;padding:0">✕</button>
    </span>${geoChip}`;
  }

  /* ── Item deep link (/discover/item/<txid>, /e/ fallback) ──────────────────── */
  async function _openItemDeepLink(txid) {
    let item = _state.data.find(i => i.txid === txid);
    if (!item) {
      try {
        const tx = await bc()?.v2data?.fetchTx?.(txid);
        const raw = tx && _decodeOpReturn(tx);
        if (raw) item = _parseRecord(raw, txid, tx.blockheight || tx.height || 0);
      } catch {}
      if (item) { _state.data.push(item); _refreshMap(); _renderList(); }
    }
    if (!item) { _state.q = txid.slice(0, 12); _renderList(); return; }
    if (item.geo && MC().GeoUtil.isValid(item.geo)) {
      const d = MC().GeoUtil.decode(item.geo);
      _view?.setView([d.lat, d.lon], Math.max(_map()?.getZoom?.() || 0, 13));
      setTimeout(() => _view?.highlight(item.txid || item.id), 400);
    }
    _showItemDetail(item);
  }

  /* ── UMS real-time ─────────────────────────────────────────────────────────── */
  // free-posting-mesh-geoshard-plan.md A.5: a FREE_POST broadcast rides the
  // EXACT same anchor: channel as ANCHOR_EVENT (bc.ws._onMsg dispatches both to
  // watchAnchor callbacks) — one subscription, one handler, distinguished by
  // m.type. NB: this switched from sub()+onMsg() to watchAnchor()/unwatchAnchor()
  // — onMsg never actually receives raw ANCHOR_EVENT/FREE_POST frames (those go
  // to the anchor-scoped callback list), so the old wiring here never fired.
  function _itemFromFreePost(norm) {
    const base = _parseRecord(norm.record, null, 0);
    if (!base) return null;
    return { ...base, id: norm.eh, ephemeral: true, eh: norm.eh, authorAddr: norm.addr, mine: norm.mine };
  }
  // A confirmed (on-chain) item supersedes any ephemeral entry with the exact
  // same raw record (A.5 "supersede the ephemeral copy") — Promote-to-chain
  // resends the identical record string, so string equality IS the match key;
  // the eh itself only ever lived in my own bc.freepost bookkeeping.
  function _supersedeEphemeral(confirmed) {
    if (!confirmed?.raw) return false;
    const idx = _state.data.findIndex(i => i.ephemeral && i.raw === confirmed.raw);
    if (idx === -1) return false;
    const eph = _state.data[idx];
    try { bc()?.freepost?.markSuperseded(eph.eh, confirmed.txid); } catch {}
    _state.data.splice(idx, 1, confirmed);   // replace in place — already inserted, don't also unshift
    return true;
  }
  // Reload/reconnect path: carry over ephemeral entries not yet confirmed,
  // drop the ones a fresh chain/worker fetch now confirms.
  function _mergeEphemeral(freshItems) {
    freshItems = freshItems.filter(i => !TEST_TXIDS.has(i.txid));
    const freshRaws = new Set(freshItems.map(i => i.raw));
    const survivors = (_state.data || []).filter(i => i.ephemeral && !freshRaws.has(i.raw));
    return [...survivors, ...freshItems];
  }
  // Shared handlers — reused by both the #MARKET watch (global) and the D.1
  // viewport geo4-cell watches (regional/local live map-chat) below. bc.ws
  // already scopes delivery per-address (watchAnchor's _anchCbs[addr]), so
  // neither handler needs to re-check which anchor it came from.
  async function _onFreePostEvent(m) {
    try {
      const b = bc();
      const norm = await b?.freepost?.normalize?.(m);
      if (!norm || _state.data.find(i => i.eh === norm.eh)) return;
      const item = _itemFromFreePost(norm);
      if (!item) return;
      _state.data.unshift(item);
      if (!m._catchup) { _state.liveCount++; _renderLiveBadge(); }
      _refreshMap(); _renderList();
    } catch {}
  }
  async function _onAnchorConfirmed(m) {
    try {
      const b = bc();
      const txObj = m.txid ? await b.v2data?.fetchTx?.(m.txid) : null;
      if (!txObj) return;
      const raw = _decodeOpReturn(txObj);
      if (!raw) return;
      const item = _parseRecord(raw, m.txid, 0);
      if (!item) return;
      if (_state.data.find(i => i.txid === item.txid)) return;
      if (!_supersedeEphemeral(item)) _state.data.unshift(item);
      _state.liveCount++;
      _renderLiveBadge();
      _refreshMap(); _renderList();
    } catch {}
  }
  function _initUMS() {
    const b = bc();
    if (!b?.ws?.available) return;
    _marketAddr = b.util?.addressFromHashtag?.('#MARKET');
    if (!_marketAddr) return;
    _wsHandler = (m) => {
      if (m.type === 'FREE_POST') { _onFreePostEvent(m); return; }
      if (m.type === 'ANCHOR_EVENT') _onAnchorConfirmed(m);
    };
    b.ws.watchAnchor(_marketAddr, _wsHandler);
  }

  /* ── D.1 live map-chat: viewport-scoped geo4 cell subs ─────────────────────── */
  // On top of the global #MARKET watch above: subscribe the visible geo4 cells
  // (cap 6, mirrors _visibleGeo4Cells) so FREE_POST chatter in view arrives
  // live without waiting for a #MARKET-wide broadcast — a cell IS the room.
  // Unsub cells that scrolled away; re-synced on every viewport settle.
  const _cellAddrByHash = new Map();   // geo4 hash → resolved address (for unwatch)
  function _cellWsHandler(m) {
    if (m.type === 'FREE_POST') { _onFreePostEvent(m); return; }
    if (m.type === 'ANCHOR_EVENT') _onAnchorConfirmed(m);
  }
  async function _syncCellSubs() {
    const b = bc();
    if (!b?.ws?.available || _state.tab !== 'browse' || _state.tag) return;   // tag view uses its own tagGeoAnchor scope
    const visible = new Set(_visibleGeo4Cells(6));
    for (const hash of [..._cellAddrByHash.keys()]) {
      if (visible.has(hash)) continue;
      const addr = _cellAddrByHash.get(hash);
      b.ws.unwatchAnchor(addr, _cellWsHandler);
      try { b.mesh?.leaveTopic?.(addr); } catch {}   // Part B — inert unless bc.rtc is enabled
      _cellAddrByHash.delete(hash);
    }
    for (const hash of visible) {
      if (_cellAddrByHash.has(hash)) continue;
      const addr = await b.util?.geoAnchor?.(hash);
      if (!addr || _cellAddrByHash.has(hash)) continue;   // re-check: async gap, viewport may have moved again
      _cellAddrByHash.set(hash, addr);
      b.ws.watchAnchor(addr, _cellWsHandler);
      try { b.mesh?.joinTopic?.(addr, '#geo_' + hash); } catch {}   // Part B — inert unless bc.rtc is enabled
    }
  }
  function _teardownCellSubs() {
    const b = bc();
    for (const [hash, addr] of _cellAddrByHash) {
      try { b?.ws?.unwatchAnchor(addr, _cellWsHandler); } catch {}
      try { b?.mesh?.leaveTopic?.(addr); } catch {}
    }
    _cellAddrByHash.clear();
  }

  function _renderLiveBadge() {
    const el = $('v3d-live-badge');
    if (!el) return;
    if (_state.liveCount > 0) {
      el.style.display = 'inline-flex';
      el.textContent = _state.liveCount + ' new';
    } else {
      el.style.display = 'none';
    }
  }

  /* ── Clickable #tags in free text (call on ALREADY-ESCAPED text) ───────────── */
  function _linkifyTags(escapedText) {
    return String(escapedText || '').replace(/#([\p{L}\p{N}][\p{L}\p{N}_-]{1,23})/gu, (m, t) =>
      `<a href="javascript:void 0" onclick="event.stopPropagation();__v3d.setTag(${jsq(t)})" style="color:var(--c-accent);text-decoration:none;font-weight:600">${m}</a>`);
  }

  /* ── Rich popup (enhanced vs map-core default) ─────────────────────────────── */
  function _buildRichPopup(item) {
    const ui = _kindUi(item.kind), desc = _shownDesc(item);
    return `<div class="v3d-pop">
      <div class="v3d-pop-k" style="color:${ui.c}">${ui.label}${item.sats > 0 ? ` · ${esc(Number(item.sats).toLocaleString('en-US'))} sat` : ''}</div>
      <div class="v3d-pop-t">${esc(item.title || 'Untitled')}</div>
      ${desc ? `<div class="v3d-pop-d">${_linkifyTags(esc(desc.slice(0, 140)))}</div>` : ''}
      <button class="v3d-cta" onclick="__v3d.openItem(${jsq(item.id)})">Open</button>
    </div>`;
  }

  /* ── Render ────────────────────────────────────────────────────────────────── */
  function _renderListHeader(near) {
    const el = $('v3d-list-hdr');
    if (!el) return;
    const n = near == null ? _splitByView().near.length : near;
    el.innerHTML = `<b>${_state.tag ? '#' + esc(_state.tag) : 'In this area'}</b>
      <button id="v3d-live-badge" class="v3d-live" style="display:none" onclick="__v3d.clearLive()"></button>
      <span>${_state.loading ? 'Loading…' : n + (n === 1 ? ' post' : ' posts')}</span>
      <button class="v3d-ib" id="v3d-reload-btn" onclick="__v3d.reload()" title="Refresh" aria-label="Refresh">${_svg('reload', 18)}</button>`;
    _renderLiveBadge();
  }

  // Filtered records split by the visible part of the map, nearest first.
  function _splitByView() {
    const mc = MC(), out = { near: [], far: [], off: [] };
    let bounds = null; try { bounds = _map()?.getBounds(); } catch {}
    const o = _distOriginLatLon();
    for (const it of mc.applyFilters(_state.data, _state)) {
      const ll = it.geo && mc.GeoUtil.isValid(it.geo) ? mc.GeoUtil.decode(it.geo) : null;
      if (!ll) { out.off.push(it); continue; }
      const km = o ? _haversineKm(o, ll) : 0;
      (!bounds || bounds.contains([ll.lat, ll.lon]) ? out.near : out.far).push({ it, km });
    }
    const by = a => a.sort((x, y) => x.km - y.km).map(x => x.it);
    return { near: by(out.near), far: by(out.far), off: out.off };
  }
  const _filtersOn = () => !!(_state.q || _state.kind !== 'all' || _state.category || _state.status || _state.satsMin || _state.since || _state.until);
  const _advOn = () => !!(_state.category || _state.status || _state.satsMin || _state.since || _state.until);

  function _cardHtml(d) {
    const ui = _kindUi(d.kind), desc = _shownDesc(d);
    return `<div class="v3d-card" role="button" tabindex="0" onclick="__v3d.openItem(${jsq(d.id)})" onkeydown="if(event.key==='Enter'&&event.target===this)this.click()" onmouseenter="__v3d.hoverItem(${jsq(d.txid || d.id)})" onmouseleave="__v3d.unhoverItem()">
      <div class="v3d-ico" style="background:${ui.c}26;color:${ui.c}">${_svg(_iconKey(d), 24)}</div>
      <div class="v3d-body">
        <div class="v3d-title">${esc(d.title)}</div>
        ${desc ? `<div class="v3d-desc">${_linkifyTags(esc(desc.slice(0, 120)))}</div>` : ''}
        <div class="v3d-meta"><b style="color:${ui.c}">${ui.label}</b>${d.geo ? `<span class="v3d-dist" data-geo="${esc(d.geo)}">${esc(_distanceText(d.geo))}</span>` : ''}${d.ts ? `<span>${esc(_agoText(d.ts))}</span>` : ''}${d.ephemeral ? '<span title="Shared live, not saved on the blockchain">live only</span>' : ''}${d.status && d.status !== 'open' ? `<span>${esc(d.status)}</span>` : ''}</div>
      </div>
      ${d.sats > 0 ? `<div class="v3d-sats">${esc(Number(d.sats).toLocaleString('en-US'))} sat</div>` : ''}
    </div>`;
  }

  function _renderList() {
    const el = $('v3d-list');
    if (!el) return;
    _renderTagChip();
    $('v3d-adv-btn')?.classList.toggle('on', _advOn());
    if (_state.loading) { _renderListHeader(0); el.innerHTML = '<div class="v3d-sk"></div><div class="v3d-sk"></div><div class="v3d-sk"></div>'; return; }
    if (_state.loadError) { _renderListHeader(0); el.innerHTML = `<div class="v3d-empty"><b>Could not load the posts</b>${esc(_state.loadError)}<button class="v3d-ghost" onclick="__v3d.reload()">Try again</button></div>`; return; }
    const { near, far, off } = _splitByView();
    _renderListHeader(near.length);
    let html = near.map(_cardHtml).join('');
    if (!near.length) {
      html = _filtersOn()
        ? '<div class="v3d-empty"><b>Nothing here matches</b>Try other words or move the map.<button class="v3d-ghost" onclick="__v3d.clearFilters()">Clear filters</button></div>'
        : `<div class="v3d-empty"><b>${_state.tag ? 'No posts with #' + esc(_state.tag) + ' here yet' : 'No posts here yet'}</b>Need a hand, or have something to offer? Be the first on this street.</div>`;
    }
    if (far.length) html += `<div class="v3d-sub">Farther away<button onclick="__v3d.recenter()">Show all on the map</button></div>` + far.slice(0, 40).map(_cardHtml).join('');
    if (off.length) html += '<div class="v3d-sub">Not tied to a place</div>' + off.slice(0, 40).map(_cardHtml).join('');
    el.innerHTML = html;
  }

  function _renderPostTab() {
    const el = $('v3d-post-area');
    if (!el) return;
    const head = `<div class="v3d-hdr"><b>New post</b><button class="v3d-ib" onclick="__v3d.closePost()" title="Close" aria-label="Close">${_svg('close', 20)}</button></div>`;
    if (!bc()?.wallet?.getAddress?.()) {
      el.innerHTML = head + '<div class="v3d-empty"><b>Connect a wallet to post</b>Your wallet signs the post, so everyone can see it is really yours. There is no account to create.</div>';
      return;
    }
    el.innerHTML = head + `
      <div class="v3dp-form">
        <div id="v3dp-loc-display" class="v3dp-loc"></div>
        <div class="v3dp-seg" id="v3dp-kind">
          <button data-k="need" onclick="__v3d.setPostKind('need')">I need</button>
          <button data-k="offer" onclick="__v3d.setPostKind('offer')">I offer</button>
        </div>
        <label class="v3dp-field"><span>Title</span>
          <input id="v3dp-title" class="v3dp-inp" maxlength="80" oninput="__v3d.updateDraft()"/></label>
        <label class="v3dp-field"><span>Details</span>
          <textarea id="v3dp-body" class="v3dp-inp v3dp-ta" placeholder="When, how, how to reach you. #tags make it easy to find" rows="3" oninput="__v3d.updateDraft()">${_state.tag ? '#' + esc(_state.tag) + ' ' : ''}</textarea></label>
        <label class="v3dp-field"><span>Category</span>
          <select id="v3dp-cat" class="v3dp-inp" onchange="__v3d.updateDraft()">
            ${CATS.filter(Boolean).map(c=>`<option>${c}</option>`).join('')}
          </select></label>
        <div class="v3dp-two">
          <label class="v3dp-field"><span>Reward, sat</span>
            <input id="v3dp-sats" class="v3dp-inp" type="number" inputmode="numeric" min="0" placeholder="0"/></label>
          <label class="v3dp-field"><span>Show for, days</span>
            <input id="v3dp-ttl" class="v3dp-inp" type="number" inputmode="numeric" min="1" max="365" value="30"/></label>
        </div>
        <label class="v3dp-free-row"><input type="checkbox" id="v3dp-free" onchange="__v3d.toggleFreePost()"/>
          <span>Free live post<small>Seen by people online now, not saved on the blockchain. You can save it later.</small></span></label>
        <div id="v3dp-anchors" class="v3dp-anchors"></div>
        <div class="v3dp-act">
          <div id="v3dp-status" class="v3dp-status" role="status"></div>
          <button class="v3d-cta" id="v3dp-submit-btn" onclick="__v3d.submitPost()">Add to Outbox</button>
          <button class="v3d-ghost" onclick="__v3d.clearPost()">Clear</button>
        </div>
      </div>`;
    window.__v3d?.setPostKind?.(_postKind);
    _showLoc();
    _updateAnchorsPreview();
    // Default the toggle on for a zero-balance wallet (A.5) — async, so it
    // lands a beat after the sync render above; user can still flip it either way.
    bc()?.freepost?.isWalletEmpty?.().then(empty => {
      const cb = $('v3dp-free');
      if (cb && empty && !cb.dataset.touched) { cb.checked = true; window.__v3d?.toggleFreePost?.(); }
    }).catch(() => {});
  }

  /* ── Anchors preview: what this post will actually pay, before it's queued ── */
  // Mirrors _submitPost's real output list (#MARKET · #GP · geo4 · geo2 ·
  // tagAnchor/tagGeoAnchor per #tag) so the 1-sat anchor mechanics stop being
  // invisible. Debounced — recomputed on typing, marker drag and map click.
  let _anchorsPrevTimer = null;
  function _updateAnchorsPreview() {
    clearTimeout(_anchorsPrevTimer);
    _anchorsPrevTimer = setTimeout(() => { _updateAnchorsPreviewNow().catch(() => {}); }, 250);
  }
  async function _updateAnchorsPreviewNow() {
    const el = $('v3dp-anchors');
    if (!el) return;
    if (_postLat === null) {
      el.innerHTML = '';
      return;
    }
    const geo = MC().GeoUtil.encode(_postLat, _postLon, 6);
    const g4 = geo.slice(0, 4), g2 = geo.slice(0, 2);
    const text = _draftText().join(' ');
    const tags = bc()?.util?.extractTags?.(text, 3) || [];
    let tagOuts = tags.length * 2;   // tagAnchor + tagGeoAnchor per tag (estimate)
    try {
      const outs = await bc()?.util?.tagAnchorOutputs?.(text, geo);
      if (Array.isArray(outs)) tagOuts = outs.length;
    } catch {}
    if (!el.isConnected) return;
    const chip = c => `<span class="v3dp-anchor-chip">${esc(c)}</span>`;
    const chips = ['#MARKET', '#GP', 'geo4 ' + g4, 'geo2 ' + g2, ...tags.map(t => '#' + t + '@' + g4)];
    const total = 4 + tagOuts;
    const isFree = !!$('v3dp-free')?.checked;
    el.innerHTML = (isFree ? '' : '<div>Posting costs less than 1¢. Nothing is sent until you approve it in the Outbox.</div>') +
      `<div class="v3d-pro">${chips.map(chip).join('')} ${isFree ? 'relayed on these anchors, nothing paid until promoted' : total + ' × 1 sat'}</div>`;
  }

  function _render() {
    if (!_container) return;
    _container.innerHTML = `
<style>
.v3d-wrap{position:relative;height:100%;min-height:420px;overflow:hidden;font-family:inherit;color:var(--c-text);background:var(--c-bg);container-type:inline-size;--v3d-sheet:0px;--gl:rgba(22,27,34,.9);--ln:rgba(255,255,255,.1)}
#v3:not(.pro) .v3d-pro{display:none!important}
.v3d-map-area,.v3d-map-el{position:absolute;inset:0}
.v3d-map-el{background:#14181f}
.v3d-map-el .leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) brightness(1.35) contrast(.82) saturate(.3)}
.v3d-map-el .leaflet-bottom{bottom:var(--v3d-sheet);transition:bottom .22s}
.v3d-map-el .leaflet-control-attribution{background:rgba(13,17,23,.72);color:#9aa4af;font-size:11px;padding:2px 8px;border-radius:8px 0 0 0}
.v3d-map-el .leaflet-control-attribution a{color:#c3cad2}
/* search + filters float over the map */
.v3d-toolbar{position:absolute;z-index:700;top:12px;left:12px;right:12px;pointer-events:none}
.v3d-toolbar>*{pointer-events:auto}
.v3d-row{display:flex;gap:8px;align-items:center}
.v3d-sbox{position:relative;flex:1;min-width:0}.v3d-sbox svg{position:absolute;left:16px;top:14px;z-index:1;color:#a5aeb8;pointer-events:none}
.v3d-search{width:100%;box-sizing:border-box;height:48px;border-radius:24px;padding:0 18px 0 46px;font:500 16px inherit;font-family:inherit;color:var(--c-text);background:var(--gl);border:1px solid var(--ln);outline:none;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);box-shadow:0 8px 24px rgba(0,0,0,.3)}
.v3d-search::placeholder{color:#a5aeb8}
.v3d-round{flex:none;width:48px;height:48px;border-radius:50%;display:grid;place-items:center;color:var(--c-text);background:var(--gl);border:1px solid var(--ln);cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.3);padding:0;position:relative}
.v3d-round:hover{background:var(--c-bg3)}.v3d-round.on{color:var(--c-accent);border-color:var(--c-accent)}.v3d-round.busy{animation:v3dPulse .8s ease infinite alternate}
.v3d-round.has-watch::after{content:'';position:absolute;top:2px;right:2px;width:10px;height:10px;border-radius:50%;background:var(--c-accent)}
@keyframes v3dPulse{to{opacity:.4}}
.v3d-chips{display:flex;gap:8px;margin-top:10px;overflow-x:auto;scrollbar-width:none;padding-bottom:4px}.v3d-chips::-webkit-scrollbar{display:none}
.v3d-chip{flex:none;height:36px;box-sizing:border-box;display:inline-flex;align-items:center;padding:0 15px;border-radius:18px;font:600 14px inherit;font-family:inherit;color:var(--c-text);background:var(--gl);border:1px solid var(--ln);cursor:pointer;white-space:nowrap}
.v3d-chip.on{background:#fff;color:#0d1117;border-color:#fff}
.v3d-adv{display:none;margin-top:8px;padding:16px;border-radius:20px;background:var(--c-bg2);border:1px solid var(--ln);box-shadow:0 14px 40px rgba(0,0,0,.5);max-height:60cqh;overflow-y:auto}
.v3d-adv.open{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.v3d-adv label,.v3dp-field{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:600;color:var(--c-text2);min-width:0}
.v3d-adv .w{grid-column:1/-1}.v3d-adv .v3d-chips{margin:0;flex-wrap:wrap}
.v3dp-inp{width:100%;box-sizing:border-box;min-height:46px;border-radius:13px;padding:11px 14px;font:500 16px inherit;font-family:inherit;color:var(--c-text);background:var(--c-bg);border:1px solid var(--c-border2);outline:none;color-scheme:dark}
.v3dp-inp:focus,.v3d-search:focus{border-color:var(--c-accent)}.v3dp-ta{resize:vertical;min-height:84px;line-height:1.4}
/* map buttons */
.v3d-map-ctrls{position:absolute;z-index:600;right:14px;bottom:calc(var(--v3d-sheet) + 34px);display:flex;flex-direction:column;gap:10px;align-items:flex-end;transition:bottom .22s}
.v3d-map-btn.txt{height:36px;border-radius:18px;padding:0 12px;font:600 12px monospace;color:var(--c-text);background:var(--gl);border:1px solid var(--ln);cursor:pointer;align-items:center;gap:6px}
.v3d-map-btn.txt.on{color:var(--c-accent);border-color:var(--c-accent)}
.v3d-wrap[data-sheet=full] .v3d-map-ctrls{display:none}
.v3d-tech-panel{position:absolute;left:12px;bottom:calc(var(--v3d-sheet) + 12px);z-index:600;display:flex;gap:10px;flex-wrap:wrap;background:var(--gl);border:1px solid var(--ln);border-radius:12px;padding:7px 12px;font:11px monospace;color:var(--c-text2);cursor:pointer;max-width:60%}
.v3d-geo-menu{position:absolute;right:72px;bottom:calc(var(--v3d-sheet) + 34px);z-index:760;flex-direction:column;background:var(--c-bg2);border:1px solid var(--ln);border-radius:16px;overflow:hidden;box-shadow:0 14px 40px rgba(0,0,0,.5);min-width:230px}
.v3d-geo-menu-item{background:transparent;border:none;color:var(--c-text);font:500 14px inherit;font-family:inherit;padding:13px 16px;cursor:pointer;text-align:left}
.v3d-geo-menu-item:hover{background:var(--c-bg3)}.v3d-geo-menu-item+.v3d-geo-menu-item{border-top:1px solid var(--c-border)}
.v3d-presence-cell{background:transparent!important;border:none!important}
.v3d-toast{position:absolute;left:50%;bottom:calc(var(--v3d-sheet) + 16px);transform:translateX(-50%);z-index:650;background:var(--c-bg2);border:1px solid var(--c-accent);border-radius:14px;padding:11px 16px;font-size:14px;font-weight:600;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.5)}
/* sheet: list and post form */
.v3d-sheet{position:absolute;z-index:710;left:0;right:0;bottom:0;height:44%;display:flex;flex-direction:column;background:var(--c-bg2);border:1px solid var(--ln);border-bottom:0;border-radius:24px 24px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.42);transition:height .22s cubic-bezier(.2,.8,.2,1);overflow:hidden}
.v3d-grab{flex:none;height:24px;border:0;background:none;cursor:grab;touch-action:none;padding:0;width:100%}.v3d-grab::before{content:'';display:block;width:40px;height:5px;border-radius:3px;background:#56606d;margin:0 auto}
.v3d-pane{flex:1;min-height:0;flex-direction:column}
.v3d-hdr{display:flex;align-items:center;gap:10px;padding:2px 10px 8px 18px;flex:none;font-size:14px;color:var(--c-text2);min-height:40px}.v3d-hdr b{font-size:19px;color:var(--c-text);margin-right:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.v3d-ib{width:40px;height:40px;border-radius:50%;border:0;background:none;color:var(--c-text2);display:grid;place-items:center;cursor:pointer;position:relative;padding:0}.v3d-ib:hover{background:var(--c-bg3);color:var(--c-text)}
.v3d-ib.stale::after{content:'';position:absolute;top:8px;right:8px;width:8px;height:8px;border-radius:50%;background:#d29922}
.v3d-live{border:0;border-radius:12px;padding:4px 11px;font:700 13px inherit;font-family:inherit;color:#0d1117;background:#2fbf71;cursor:pointer}
.v3d-list{flex:1;overflow-y:auto;padding-bottom:92px;overscroll-behavior:contain}
.v3d-card{display:flex;gap:13px;align-items:center;padding:13px 18px;border-top:1px solid var(--c-border);cursor:pointer}
.v3d-card:hover,.v3d-card:focus-visible{background:var(--c-bg3);outline:none}
.v3d-ico{width:46px;height:46px;border-radius:15px;display:grid;place-items:center;flex:none}
.v3d-body{min-width:0;flex:1}.v3d-title{font-weight:600;font-size:16px;line-height:1.3;overflow-wrap:anywhere}
.v3d-desc{font-size:14px;color:var(--c-text2);line-height:1.4;margin-top:2px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.v3d-meta{display:flex;flex-wrap:wrap;font-size:14px;color:#9aa4af;margin-top:3px}.v3d-meta>*+*:not(:empty)::before{content:'·';margin:0 6px;color:#66707b;font-weight:400}
.v3d-sats{font-weight:700;font-size:15px;white-space:nowrap}
.v3d-sub{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:18px 18px 8px;font-size:14px;font-weight:600;color:#9aa4af}.v3d-sub button{border:0;background:none;color:#58a6ff;font:600 14px inherit;font-family:inherit;cursor:pointer;padding:4px 0}
.v3d-empty{padding:18px 26px 26px;text-align:center;color:#9aa4af;font-size:15px;line-height:1.5}.v3d-empty b{display:block;color:var(--c-text);font-size:17px;margin-bottom:4px}.v3d-empty button{margin:14px auto 0}
.v3d-sk{height:46px;margin:14px 18px;border-radius:15px;background:linear-gradient(90deg,var(--c-bg3) 25%,#2b323b 50%,var(--c-bg3) 75%) 0/300% 100%;animation:v3dSk 1.3s linear infinite}@keyframes v3dSk{from{background-position:100% 0}to{background-position:-50% 0}}
.v3d-loading{display:flex;align-items:center;justify-content:center;gap:10px;padding:40px;font-size:13px;color:var(--c-text3)}
.v3d-spin{width:18px;height:18px;border:2px solid var(--c-border2);border-top-color:var(--c-accent);border-radius:50%;animation:v3dSpin .7s linear infinite}@keyframes v3dSpin{to{transform:rotate(360deg)}}
.v3d-cta,.v3d-ghost{display:flex;align-items:center;justify-content:center;gap:8px;min-height:46px;box-sizing:border-box;border-radius:23px;padding:0 20px;font:700 15px inherit;font-family:inherit;cursor:pointer}
.v3d-cta{background:var(--c-accent);color:#160b00;border:0}.v3d-ghost{background:transparent;color:var(--c-text);border:1px solid var(--c-border2)}.v3d-ghost:hover{background:var(--c-bg3)}
.v3d-fab{position:absolute;z-index:720;right:14px;bottom:18px;height:56px;border-radius:28px;font-size:16px;padding:0 22px 0 17px;box-shadow:0 10px 28px rgba(0,0,0,.45)}
.v3d-wrap[data-tab=post] .v3d-fab{display:none}
/* post form */
.v3d-post{overflow-y:auto;overscroll-behavior:contain}
.v3dp-form{padding:2px 18px 20px;display:flex;flex-direction:column;gap:14px}
.v3dp-loc{display:flex;gap:10px;align-items:center;font-size:15px;font-weight:600;color:var(--c-accent)}.v3dp-loc.on{color:var(--c-text)}.v3dp-loc small{display:block;font:12px monospace;color:var(--c-text2)}
.v3dp-seg{display:grid;grid-template-columns:1fr 1fr;background:var(--c-bg);border-radius:15px;padding:4px;border:1px solid var(--c-border2)}
.v3dp-seg button{height:40px;border:0;border-radius:11px;background:none;color:var(--c-text2);font:700 15px inherit;font-family:inherit;cursor:pointer}.v3dp-seg button.on{color:#fff;background:#2f6fd0}.v3dp-seg button.on[data-k=offer]{background:#1d8a50}
.v3dp-two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.v3dp-free-row{display:flex;gap:12px;align-items:flex-start;font-size:15px;font-weight:600;cursor:pointer}.v3dp-free-row input{width:20px;height:20px;margin:1px 0 0;accent-color:var(--c-accent);flex:none}.v3dp-free-row small{display:block;font-size:13px;font-weight:400;color:#9aa4af;line-height:1.4;margin-top:2px}
.v3dp-anchors{font-size:13px;color:#9aa4af;line-height:1.6}.v3dp-anchor-chip{font:11px monospace;background:var(--c-bg3);border-radius:6px;padding:2px 7px;margin-right:5px;white-space:nowrap}
.v3dp-status{flex:1 0 100%;font-size:15px;font-weight:600}.v3dp-status:empty,.v3dp-anchors:empty{display:none}
.v3dp-act{display:flex;flex-wrap:wrap;gap:10px;position:sticky;bottom:0;padding:10px 0;background:var(--c-bg2)}.v3dp-act .v3d-cta{flex:1}
/* Pro: cell inspector */
.v3d-cell-panel{flex-shrink:0;border-bottom:1px solid var(--c-border);padding:6px 16px 14px;max-height:70%;overflow-y:auto}
.v3d-cell-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}.v3d-cell-hint{font-size:13px;color:var(--c-text2);line-height:1.55}
.v3d-insp-watch.on{background:rgba(210,153,34,.16)!important;border-color:#d2992288!important;color:#d29922!important}
.v3d-eph-badge{font-size:13px;font-weight:700;background:rgba(247,147,26,.15);color:var(--c-accent);border-radius:8px;padding:3px 10px}
.v3d-cell-highlight{animation:v3dCellPulse 1.4s ease-in-out infinite}@keyframes v3dCellPulse{0%,100%{stroke-opacity:1;fill-opacity:.22}50%{stroke-opacity:.55;fill-opacity:.10}}
.v3d-ring{position:absolute;inset:-7px;border-radius:50%;border:2px dashed #fff;animation:v3dPulse 1s ease infinite alternate}.v3d-new{position:absolute;top:-4px;right:-4px;width:12px;height:12px;border-radius:50%;background:#2fbf71;border:2px solid #fff}
/* detail + popups */
.v3d-overlay{position:fixed;inset:0;z-index:900;background:rgba(0,0,0,.6);display:flex;align-items:flex-end;justify-content:center}
.v3d-panel{background:var(--c-bg2);border:1px solid var(--c-border2);border-radius:24px 24px 0 0;padding:22px 20px 28px;width:100%;max-width:560px;box-sizing:border-box;max-height:85vh;overflow-y:auto;animation:v3dUp .2s ease}
@keyframes v3dUp{from{transform:translateY(40px);opacity:0}to{transform:translateY(0);opacity:1}}
.v3d-wrap .leaflet-popup-content-wrapper{background:var(--c-bg2)!important;border:1px solid var(--c-border2)!important;border-radius:18px!important;box-shadow:0 10px 30px rgba(0,0,0,.5)!important}
.v3d-wrap .leaflet-popup-tip{background:var(--c-bg2)!important}.v3d-wrap .leaflet-popup-content{margin:14px 16px!important;font-family:inherit!important}
.v3d-pop{display:flex;flex-direction:column;gap:6px;min-width:170px}.v3d-pop-k{font-size:13px;font-weight:700}.v3d-pop-t{font-size:16px;font-weight:700;color:var(--c-text);line-height:1.3}.v3d-pop-d{font-size:14px;color:var(--c-text2);line-height:1.4}.v3d-pop .v3d-cta,.v3d-pop .v3d-ghost{min-height:40px;margin-top:4px}
@container (min-width:760px){
  .v3d-toolbar{width:400px;right:auto}
  .v3d-sheet{left:12px;right:auto;width:400px;top:118px;bottom:auto;height:auto;max-height:calc(100% - 134px);border-radius:22px;border-bottom:1px solid var(--ln)}
  .v3d-wrap[data-tags] .v3d-sheet{top:164px;max-height:calc(100% - 180px)}
  .v3d-grab{height:12px;pointer-events:none}.v3d-grab::before{display:none}
  .v3d-list{padding-bottom:8px}.v3d-fab{bottom:36px;right:20px}.v3d-map-ctrls{right:20px;bottom:108px}.v3d-geo-menu{right:80px;bottom:108px}
  .v3d-tech-panel{left:424px;bottom:12px;max-width:none}.v3d-adv{position:relative;z-index:5}
}
@media (prefers-reduced-motion:reduce){.v3d-wrap *{animation:none!important;transition:none!important}}
</style>
<div class="v3d-wrap" id="v3d-root" data-tab="${_state.tab}" data-sheet="half">
  <div class="v3d-map-area">
    <div class="v3d-map-el" id="v3d-map-el"></div>
    <div class="v3d-map-ctrls">
      <div class="v3d-map-btn txt v3d-pro" id="v3d-presence-badge" title="Who's online — click a level to pan there" style="display:none"></div>
      <button class="v3d-map-btn txt v3d-pro" id="v3d-grid-btn" title="Geohash grid" style="display:inline-flex" onclick="__v3d.toggleGrid()">grid <span id="v3d-prec-lbl">gh${_state.gridPrecision}</span></button>
      <button class="v3d-round v3d-mode-btn v3d-pro" data-mode="cells" title="Cells: click any cell for its on-chain address and history" aria-label="Cells" onclick="__v3d.toggleCells()">${_svg('anchor')}</button>
      <button class="v3d-round" id="v3d-geo-badge" title="Share or watch this area" aria-label="Share or watch this area" style="display:none" onclick="__v3d.geoMenu(this)">${_svg('share')}</button>
      <button class="v3d-round" id="v3d-locate-btn" title="Go to my location" aria-label="Go to my location" onclick="__v3d.locateMe()">${_svg('aim')}</button>
    </div>
    <div class="v3d-tech-panel" id="v3d-tech-panel" style="display:none" onclick="__v3d.inspectCenter()"></div>
    <div class="v3d-geo-menu" id="v3d-geo-menu" style="display:none"></div>
  </div>

  <div class="v3d-toolbar" id="v3d-toolbar-area">
    <div class="v3d-row">
      <div class="v3d-sbox"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.500-3.500"/></svg>
      <input class="v3d-search" id="v3d-q" aria-label="Search posts" placeholder="What are you looking for?" value="${esc(_state.q)}" oninput="__v3d.onFilter()"/></div>
      <button class="v3d-round" id="v3d-adv-btn" title="Filters" aria-label="Filters" onclick="__v3d.toggleAdv()">${_svg('sliders')}</button>
    </div>
    <div class="v3d-chips" id="v3d-kind-chips">
      <span id="v3d-tag-chip-area" style="display:contents"></span>
      ${KINDS.map(k=>`<button class="v3d-chip${_state.kind===k?' on':''}" data-kind="${k}" onclick="__v3d.setKind('${k}')">${k==='all'?'All':_kindUi(k).label+'s'}</button>`).join('')}
    </div>
    <div class="v3d-chips" id="v3d-tagcloud" style="display:none"></div>
    <div class="v3d-adv" id="v3d-adv">
      <div class="v3d-chips w">
        <button class="v3d-chip${!_state.since&&!_state.until?' on':''}" data-since="" onclick="__v3d.setTimePreset('')">Any time</button>
        ${TIME_PRESETS.map((t,i)=>`<button class="v3d-chip${_state.since===t&&!_state.until?' on':''}" data-since="${t}" onclick="__v3d.setTimePreset('${t}')">${['Today','Week','Month'][i]}</button>`).join('')}
      </div>
      <label>Category<select class="v3dp-inp" onchange="__v3d.setFilter('category',this.value)">
        ${CATS.map(c=>`<option value="${esc(c)}"${_state.category===c?' selected':''}>${c||'Any'}</option>`).join('')}
      </select></label>
      <label>Reward from, sat<input class="v3dp-inp" type="number" min="0" placeholder="0" value="${esc(_state.satsMin)}" oninput="__v3d.setFilter('satsMin',+this.value||0)"/></label>
      <label class="v3d-pro">Status<select class="v3dp-inp" onchange="__v3d.setFilter('status',this.value)">
        ${['','open','assigned','completed'].map(s=>`<option value="${s}"${_state.status===s?' selected':''}>${s||'Any'}</option>`).join('')}
      </select></label>
      <label class="v3d-pro">From<input class="v3dp-inp" type="date" value="${/^\d{4}-\d{2}-\d{2}$/.test(_state.since)?esc(_state.since):''}" onchange="__v3d.setTime('since',this.value)"/></label>
      <label class="v3d-pro">To<input class="v3dp-inp" type="date" value="${/^\d{4}-\d{2}-\d{2}$/.test(_state.until)?esc(_state.until):''}" onchange="__v3d.setTime('until',this.value)"/></label>
      <button class="v3d-ghost w" onclick="__v3d.clearFilters();__v3d.toggleAdv()">Clear filters</button>
    </div>
  </div>

  <div class="v3d-sheet" id="v3d-sheet">
    <button class="v3d-grab" aria-label="Resize the list" onpointerdown="__v3d.sheetDrag(event)"></button>
    <div class="v3d-cell-panel" id="v3d-cell-panel" style="display:none"></div>
    <div id="v3d-browse-area" class="v3d-pane" style="display:${_state.tab==='browse'?'flex':'none'}">
      <div class="v3d-hdr" id="v3d-list-hdr"><b>In this area</b><span>Loading…</span></div>
      <div class="v3d-list" id="v3d-list"></div>
    </div>
    <div id="v3d-post-area" class="v3d-pane v3d-post" style="display:${_state.tab==='post'?'flex':'none'}"></div>
  </div>
  <button class="v3d-cta v3d-fab" onclick="__v3d.postHere()">${_svg('plus')}Post here</button>
</div>
`;

    // Init map after DOM settles
    setTimeout(() => {
      _setSheet('half');
      _initMap();
      _renderTagChip();
      const root = $('v3d-root');
      if (root && window.ResizeObserver) { _sizeObs = new ResizeObserver(() => { _setSheet(_sheet); _view?.invalidateSize(); }); _sizeObs.observe(root); }
      if (_state.tab === 'browse') _load();
      else _renderPostTab();
    }, 30);
  }

  /* ── Item detail modal ─────────────────────────────────────────────────────── */
  function _showItemDetail(item) {
    document.getElementById('v3d-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'v3d-overlay'; overlay.className = 'v3d-overlay';
    overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
    try { _map()?.closePopup?.(); } catch {}
    const ui = _kindUi(item.kind);
    const isApp = item.kind === 'app';
    const installed = (window.__v3?.State?.get?.('installedApps') || []).some(a => (a.id||a.appId) === item.id);
    const link = item.txid ? `https://1bitclaw.com/e/${item.txid}` : '';
    const rtype = item.rtype || String(item.raw || '').split('|')[0];
    const modBtnStyle = 'style="background:rgba(88,166,255,.15);border:1px solid #58a6ff44;color:#58a6ff;border-radius:7px;padding:8px 16px;cursor:pointer;font-size:13px;font-family:inherit"';
    const openModuleBtn = item.txid && rtype === 'TK'
      ? `<button onclick="__v3d.goModule('taskboard',${jsq(item.txid)})" ${modBtnStyle}>Open the task</button>`
      : item.txid && rtype === 'GP'
      ? `<button onclick="__v3d.goModule('social',${jsq(item.txid)})" ${modBtnStyle}>Open the post</button>`
      : item.txid && (rtype === 'AG' || rtype === 'AG2')
      ? `<button onclick="__v3d.goModule('run-agent',${jsq(item.txid)})" ${modBtnStyle}>Open the agent</button>` : '';
    overlay.innerHTML = `<div class="v3d-panel">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:12px">
        <div>
          <span style="font-weight:700;font-size:20px;line-height:1.3;color:var(--c-text)">${esc(item.title)}</span>
          <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
            <span style="background:${ui.c}26;border-radius:8px;padding:3px 10px;font-size:13px;font-weight:700;color:${ui.c}">${ui.label}</span>
            ${item.ephemeral?`<span class="v3d-eph-badge" title="signed envelope, not on chain">live only</span>`:''}
            ${item.cat?`<span style="background:rgba(255,255,255,.07);border-radius:4px;padding:2px 8px;font-size:11px;color:var(--c-text2)">${esc(item.cat)}</span>`:''}
            ${item.sats>0?`<span style="background:rgba(63,185,80,.15);border-radius:4px;padding:2px 8px;font-size:11px;color:#3fb950;font-weight:700">${esc(String(item.sats))} sat</span>`:''}
          </div>
        </div>
        <button onclick="document.getElementById('v3d-overlay')?.remove()" style="background:transparent;border:none;color:var(--c-text3);font-size:20px;cursor:pointer;padding:0 4px;flex-shrink:0">✕</button>
      </div>
      ${item.desc?`<div style="font-size:15px;color:var(--c-text2);line-height:1.55;margin-bottom:14px">${_linkifyTags(esc(_shownDesc(item)))}</div>`:''}
      ${item.geo?`<div style="font-size:14px;color:var(--c-text3);margin-bottom:10px;cursor:pointer" onclick="document.getElementById('v3d-overlay')?.remove();__v3d.panGeo(${jsq(item.geo)})"><span style="color:#58a6ff">Show on the map</span> · ${esc(_distanceText(item.geo))} <span class="v3d-pro">· ${esc(item.geo)}</span></div>`:''}
      ${item.ephemeral?`<div style="font-size:12px;color:var(--c-text3);margin-bottom:10px">Signed by its author, but not saved on the blockchain: it can disappear.</div>`:''}
      ${item.ephemeral && item.authorAddr?`<div style="margin-bottom:10px" id="v3d-attr-${esc(item.id)}">${bc()?.profiles?.chipHtml?.(item.authorAddr, { size: 16 }) || ''}</div>`:''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
        ${isApp
          ? (installed
              ? `<button onclick="__v3d.uninstallApp(${jsq(item.id)});document.getElementById('v3d-overlay')?.remove()" style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text2);border-radius:7px;padding:8px 16px;cursor:pointer;font-size:13px;font-family:inherit">✕ Uninstall</button>
                 <button onclick="window.__v3?.nav?.(${jsq('app-' + item.id)});document.getElementById('v3d-overlay')?.remove()" style="background:var(--c-bg3);border:1px solid var(--c-border2);color:var(--c-text);font-weight:600;border-radius:7px;padding:8px 16px;cursor:pointer;font-size:13px;font-family:inherit">▶ Launch</button>`
              : `<button onclick="__v3d.installApp(${jsq(item.id)});document.getElementById('v3d-overlay')?.remove()" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:8px 18px;cursor:pointer;font-size:13px;font-family:inherit">+ Install</button>`)
          : `${openModuleBtn}${(item.txid || (item.ephemeral && item.authorAddr))?`<button onclick="__v3d.msgItem(${jsq(item.id)})" ${modBtnStyle}>Message</button>`:''}`
        }
        ${item.ephemeral && item.mine?`<button onclick="__v3d.promoteItem(${jsq(item.id)})" style="background:var(--c-accent);border:none;color:#000;font-weight:700;border-radius:7px;padding:8px 16px;cursor:pointer;font-size:13px;font-family:inherit">Save on the blockchain</button>`:''}
        ${link?`<button onclick="navigator.clipboard?.writeText?.(${jsq(link)});this.textContent='✓ Copied!';setTimeout(()=>this.textContent='Copy link',1600)" style="background:transparent;border:1px solid var(--c-border2);color:var(--c-text3);border-radius:7px;padding:8px 14px;cursor:pointer;font-size:13px;font-family:inherit">Copy link</button>`:''}
        ${item.txid?`<a href="https://whatsonchain.com/tx/${esc(item.txid)}" target="_blank" style="display:inline-flex;align-items:center;font-size:12px;color:#58a6ff;text-decoration:none;border:1px solid var(--c-border2);border-radius:7px;padding:7px 12px">Transaction</a>`:''}
      </div>
      ${item.ephemeral && item.mine?`<div id="v3d-promote-status" style="font-size:11px;color:var(--c-text3);margin-bottom:8px"></div>`:''}
      ${item.txid?`<div style="font-size:10px;color:var(--c-text3);font-family:monospace;word-break:break-all">TX: ${esc(item.txid)}</div>`:''}
    </div>`;
    // BUG #25 (found live, continued bug-hunting round): this modal's CSS
    // (.v3d-panel background + every var(--c-text*)/var(--c-border*)/
    // var(--c-accent)/var(--c-bg3) inline style above) reads theme custom
    // properties that are defined on #v3 (the shell app root), NOT on
    // html/body. document.body.appendChild(overlay) put the overlay as a
    // sibling of #v3 instead of a descendant, so every var(--c-*) here
    // resolved to nothing (initial value) — the panel background went
    // fully transparent and most of its text/buttons/borders lost their
    // color too, leaving only the near-black backdrop scrim visible.
    // Confirmed live: clicking any Discover result opened a genuinely
    // invisible modal (real DOM content, real accessible buttons — "Open
    // in Social"/"Message"/"Copy Link"/TX link all present and clickable
    // via a11y tree — but 0 visible pixels on screen, panelBg computed as
    // rgba(0,0,0,0) and --c-bg2 resolving to '' outside #v3, vs '#161b22'
    // inside it). Anchoring inside #v3 instead of body fixes the var()
    // resolution; falls back to body only if #v3 isn't in the DOM yet.
    (document.getElementById('v3') || document.body).appendChild(overlay);
  }

  /* ── Submit GP post ────────────────────────────────────────────────────────── */
  // [title, body] as they go into the record: an offer carries #offer in front.
  function _draftText() {
    const title = ($('v3dp-title')?.value || '').trim(), body = ($('v3dp-body')?.value || '').trim();
    return [title, _postKind === 'offer' && _postKindOf(title, body) !== 'offer' ? ('#offer ' + body).trim() : body];
  }

  async function _submitPost() {
    const st = s => { const el = $('v3dp-status'); if (el) el.textContent = s; };
    // '|' separates the fields of the record, so it cannot be part of the text
    const [title, body] = _draftText().map(t => t.replace(/\|/g, '/'));
    if (!title) { st('Write a title first'); $('v3dp-title')?.focus(); return; }
    if (_postLat === null) { st('Tap the map to choose the spot'); return; }
    const cat   = $('v3dp-cat')?.value || '';
    const sats  = parseInt($('v3dp-sats')?.value || '0', 10) || 0;
    const ttl   = parseInt($('v3dp-ttl')?.value || '30', 10) || 30;
    const b = bc();
    const ts    = Math.floor(Date.now()/1000);
    const id    = Date.now().toString(36);
    const pfId  = b?.profiles?.getActive?.()?.id || '';
    const geo   = MC().GeoUtil.encode(_postLat, _postLon, 6);
    const geo4  = geo.slice(0, 4);
    const geo2  = geo.slice(0, 2);
    const record = `GP|${id}|${pfId}|${_postLat.toFixed(6)}|${_postLon.toFixed(6)}|${geo}|${title}|${body}|${cat}|${sats}|${ttl}|${ts}`;

    const isFree = !!$('v3dp-free')?.checked;
    st('Preparing…');
    try {
      const [geoAddr4, geoAddr2, tagAddrs] = await Promise.all([
        b?.util?.geoAnchor?.(geo4),
        b?.util?.geoAnchor?.(geo2),
        // #tags in title/body → 1-sat tagAnchor + tagGeoAnchor outputs (+ TAGREG
        // month bucket on first use) — map-geo-tag plan § 1.1
        b?.util?.tagAnchorOutputs?.(title + ' ' + body, geo) || Promise.resolve([]),
      ]);
      const anchors = ['#MARKET', '#GP', geoAddr4, geoAddr2, ...(tagAddrs || [])].filter(Boolean);

      if (isFree) {
        // Free post (Part A): signed envelope over the relay, NOT a transaction —
        // record string is identical to the on-chain form (A.5).
        st('Signing…');
        const { item: ephItem } = await (async () => {
          const { env, eh } = await b.freepost.publish(record, anchors);
          const norm = await b.freepost.normalize({ type: 'FREE_POST', anchor: geoAddr4 || anchors[0], env });
          return { item: norm ? _itemFromFreePost(norm) : null };
        })();
        if (ephItem && !_state.data.find(i => i.eh === ephItem.eh)) { _state.data.unshift(ephItem); _refreshMap(); _renderList(); }
        try { b?.track?.action?.('discover', 'discover.free'); } catch {}
        st('✓ Shared live. Open the post to save it on the blockchain.');
      } else {
        await b?.outbox?.addDraft?.({
          label:   `Post: ${title.slice(0,40)}`,
          record,
          anchors,
          sats,
          source:  'discover',
          meta:    { geo, title, cat },
        });
        st('✓ Added to Outbox. Approve it there to publish.');
      }
      // Clear form
      if ($('v3dp-title')) $('v3dp-title').value = '';
      if ($('v3dp-body'))  $('v3dp-body').value  = '';
      if ($('v3dp-sats'))  $('v3dp-sats').value  = '0';
      _postLat = null; _postLon = null;
      try { _draftLayer?.clearLayers(); } catch {}
    } catch (e) {
      st('⚠ ' + (e.message || 'Failed'));
    }
  }

  /* ── Handlers ──────────────────────────────────────────────────────────────── */
  window.__v3d = {
    toggleFreePost() {
      const cb = $('v3dp-free'); if (!cb) return;
      cb.dataset.touched = '1';
      const btn = $('v3dp-submit-btn'); if (btn) btn.textContent = cb.checked ? 'Share live' : 'Add to Outbox';
      _updateAnchorsPreview();
    },
    async promoteItem(id) {
      const item = _state.data.find(i => i.id === id);
      if (!item?.ephemeral || !item.eh) return;
      const b = bc();
      const st = document.getElementById('v3d-promote-status');
      if (st) st.textContent = '⟳ Promoting…';
      try {
        await b?.freepost?.promote?.(item.eh, { sats: item.sats || 0, meta: { geo: item.geo, title: item.title, cat: item.cat } });
        if (st) st.textContent = '✓ Queued to Outbox — open Outbox to broadcast. It will supersede the free post once confirmed.';
      } catch (e) {
        if (st) st.textContent = '⚠ ' + (e.message || 'Promote failed');
      }
    },
    cyclePresenceCap() {
      const order = ['geo6', 'geo4', 'geo2', 'off'];
      const cur = bc()?.presence?.getUserCap?.() || 'geo6';
      const next = order[(order.indexOf(cur) + 1) % order.length];
      bc()?.presence?.setUserCap?.(next);
      _updatePresenceCapBtn();
      if (next !== 'off') { const hash = $('v3d-geo-badge')?.dataset?.hash; if (hash) bc()?.presence?.announce?.(hash); }
      else { $('v3d-presence-badge') && ($('v3d-presence-badge').style.display = 'none'); }
    },
    onFilter() { _state.q = $('v3d-q')?.value || ''; _saveFilters(); _renderList(); _refreshMap(); _syncParams(); },
    setKind(k) {
      _state.kind = k; _saveFilters(); _renderList(); _refreshMap(); _syncParams();
      $('v3d-kind-chips')?.querySelectorAll?.('[data-kind]')?.forEach?.(el =>
        el.classList.toggle('on', el.getAttribute('data-kind') === k));
    },
    setPostKind(k) {
      _postKind = k === 'offer' ? 'offer' : 'need';
      $('v3dp-kind')?.querySelectorAll('[data-k]').forEach(b => { b.classList.toggle('on', b.dataset.k === _postKind); b.setAttribute('aria-pressed', String(b.dataset.k === _postKind)); });
      const t = $('v3dp-title'); if (t) t.placeholder = _postKind === 'offer' ? 'What do you offer?' : 'What do you need?';
      this.updateDraft();
    },
    // The big button: the form opens with a pin already in the middle of the visible map.
    postHere() {
      const m = _map();
      this.setMapMode('post');
      if (!m || _postLat !== null || !bc()?.wallet?.getAddress?.()) return;
      const r = $('v3d-root'), below = parseInt(r?.style.getPropertyValue('--v3d-sheet') || '0', 10) || 0;
      const p = m.containerPointToLatLng([m.getSize().x / 2 + (below ? 0 : 200), (m.getSize().y - below + (below ? 90 : 0)) / 2]);
      _postLat = p.lat; _postLon = p.lng;
      _updateDraftMarker(); _updateAnchorsPreview();
    },
    closePost() { this.clearPost(); this.setMapMode('browse'); this.setTab('browse'); },
    clearFilters() {
      Object.assign(_state, { q: '', kind: 'all', category: '', status: '', satsMin: '', since: '', until: '' });
      _container?.querySelectorAll('#v3d-q,#v3d-adv input,#v3d-adv select').forEach(e => { e.value = ''; });
      this.setKind('all'); _updateTimeChips();
    },
    setFilter(key, val) { _state[key] = val; _saveFilters(); _renderList(); _refreshMap(); _syncParams(); },
    // since/until: token '24h'/'7d'/'30d' (rolling) or 'YYYY-MM-DD' (date inputs)
    setTime(key, tok) {
      _state[key] = String(tok || '').trim();
      _renderList(); _refreshMap(); _syncParams(); _updateTimeChips();
    },
    setTimePreset(tok) {
      _state.since = tok || '';
      _state.until = '';
      _renderList(); _refreshMap(); _syncParams(); _updateTimeChips();
    },
    setTag(t) {
      const norm = bc()?.util?.normalizeTag?.(t) || String(t || '').toLowerCase();
      if (!norm) return;
      document.getElementById('v3d-overlay')?.remove();
      try { _map()?.closePopup?.(); } catch {}
      _state.tag = norm;
      _state.tab = 'browse';
      ++_gen;
      _explored.clear();
      _syncParams();
      _renderTagChip();
      _load();
    },
    clearTag() {
      _state.tag = '';
      _state.data = [];
      ++_gen;
      _explored.clear();
      _syncParams();
      _renderTagChip();
      _load();
    },
    postWithTag() {   // kept for old callers; the form already starts with the tag
      // «➕ Post with #tag» — prefill the Post tab body (matrix 1.4)
      this.setTab('post');
      setTimeout(() => {
        const el = $('v3dp-body');
        if (el && _state.tag && !el.value.includes('#' + _state.tag)) el.value = ('#' + _state.tag + ' ' + el.value).trim();
      }, 60);
    },
    panGeo(hash) {
      if (!hash || !MC().GeoUtil.isValid(hash)) return;
      _view?.setView(String(hash).toLowerCase());
    },
    togglePresenceLayer() {
      _state.presenceLayer = !_state.presenceLayer;
      _saveFilters();
      if (_state.presenceLayer) { _syncPresenceLayer(); }
      else { _clearPresenceLayer(); }
      // Reflect the new on/off state in the badge immediately (request refreshes it).
      try { bc()?.presence?.request?.(); } catch {}
    },
    hoverItem(id) { try { if (window.matchMedia?.('(hover:hover)').matches) _view?.highlightOnly?.(id, { popup: false }); } catch {} },   // §5.3 list→map
    unhoverItem() { try { if (window.matchMedia?.('(hover:hover)').matches) _view?.unhighlight?.(); } catch {} },
    ctaPost(lat, lon) {   // §5.5 empty-cell CTA → post here
      try { _map()?.closePopup?.(); } catch {}
      _postLat = lat; _postLon = lon;
      this.setMapMode('post');
      _updateDraftMarker(); _updateAnchorsPreview();
    },
    ctaInspect(hash) {    // §5.5 empty-cell CTA → inspect cell
      try { _map()?.closePopup?.(); } catch {}
      this.setMapMode('cells');
      _showCellInspector(String(hash).toLowerCase());
    },
    cellZoom(hash) {
      try { _map()?.closePopup?.(); } catch {}
      const p = String(hash || '').length;
      _view?.setView(String(hash).toLowerCase(), MC().GeoUtil.drillZoom(p));
    },
    cellNav(page, hash) {
      _ctx?.navigate?.(page, ['geo', String(hash || '').toLowerCase()]);
    },
    inspect(hash) { _showCellInspector(String(hash || '').toLowerCase()); },
    inspectCenter() {
      // Match the visible center cell (drawn precision), not gridPrecision.
      const c = _view?.map?.getCenter?.();
      const hash = (_view?.cellHashAt && c)
        ? _view.cellHashAt(c.lat, c.lng)
        : _view?.getViewGeo?.(_view ? _view.gridPrecision() : _state.gridPrecision);
      if (hash) _showCellInspector(String(hash).toLowerCase());
    },
    setMapMode(m) {
      if (!['browse', 'post', 'cells'].includes(m)) return;
      _applyMapMode(m);
      _saveFilters();
    },
    toggleCells() { this.setMapMode(_state.mapMode === 'cells' ? 'browse' : 'cells'); },
    // share menu: share links + presence privacy in one place.
    geoMenu() {
      const menu = $('v3d-geo-menu');
      if (!menu) return;
      if (menu.style.display !== 'none') { menu.style.display = 'none'; return; }
      const hash = $('v3d-geo-badge')?.dataset?.hash || '';
      const cap = bc()?.presence?.getUserCap?.() || 'geo6';
      const item = 'class="v3d-geo-menu-item"';
      const watches = _loadWatches();
      const watchRows = watches.map(w =>
        `<button ${item} style="display:flex;justify-content:space-between;gap:8px" onclick="event.stopPropagation();__v3d.panGeo(${jsq(w.hash)})"><span style="font-family:monospace">🔔 ${esc(w.hash)}</span><span style="color:var(--c-text3);cursor:pointer" title="Stop watching" onclick="event.stopPropagation();__v3d.unwatch(${jsq(w.hash)})">✕</span></button>`).join('');
      menu.innerHTML = `
        <button ${item} onclick="__v3d.copyAreaLink(this)">⧉ Copy area link · <span style="font-family:monospace">${esc(hash)}</span></button>
        <button ${item} onclick="__v3d.copyViewLink(this)">⧉ Copy view link</button>
        ${hash ? `<button ${item} onclick="event.stopPropagation();__v3d.toggleWatch(${jsq(hash)}, null);__v3d.geoMenu()">${_isWatched(hash) ? '🔕 Unwatch this area' : '🔔 Watch this area'}</button>` : ''}
        <button ${item} id="v3d-pcap-item" onclick="event.stopPropagation();__v3d.cyclePresenceCap()">${cap === 'off' ? '🔒' : '🔓'} Presence privacy: ${esc(cap)}</button>
        ${watches.length ? `<div style="font-size:10px;color:var(--c-text3);padding:5px 12px 2px;border-top:1px solid var(--c-border)">Watched areas (${watches.length}/${WATCH_CAP})</div>${watchRows}` : ''}`;
      menu.style.display = 'flex';
    },
    unwatch(hash) {
      _toggleWatch(hash).then(() => {
        const menu = $('v3d-geo-menu');
        if (menu) menu.style.display = 'none';   // force geoMenu() to re-open with the fresh list
        this.geoMenu();
      });
    },
    copyAreaLink(btnEl) {
      const hash = $('v3d-geo-badge')?.dataset?.hash;
      if (!hash) return;
      navigator.clipboard?.writeText?.((location.origin || 'https://1bitclaw.com') + '/discover/geo/' + hash);
      if (btnEl) { const old = btnEl.textContent; btnEl.textContent = '✓ copied'; setTimeout(() => { btnEl.textContent = old; }, 1000); }
    },
    async locateMe() {
      const btn = $('v3d-locate-btn');
      btn?.classList.add('busy');
      const pos = await bc()?.geo?.request?.()?.catch?.(() => null) || null;
      btn?.classList.remove('busy');
      if (!pos || !Number.isFinite(pos.lat)) {
        if (btn) { btn.title = 'Location unavailable or denied'; btn.classList.remove('on'); }
        return;
      }
      _view?.setView([pos.lat, pos.lon], Math.max(_map()?.getZoom?.() || 0, 15));
      _locatePos = { lat: pos.lat, lon: pos.lon };   // §5.3: distances now measure from here
      _updateDistances();
      if (btn) btn.classList.add('on');
      // Explicit "I'm here" ping (no transaction, Phase B) — announce at geo6 with
      // ping:true so a lone presence surfaces in the map layer even at count 1; the
      // user's presence privacy cap still applies inside bc.presence.
      try { bc()?.presence?.announce?.(MC().GeoUtil.encode(pos.lat, pos.lon, 6), { ping: true }); } catch {}
      if (_state.mapMode === 'post' || _state.tab === 'post') {
        _postLat = pos.lat; _postLon = pos.lon;
        _updateDraftMarker();
        _updateAnchorsPreview();
      }
    },
    goModule(page, txid) {
      document.getElementById('v3d-overlay')?.remove();
      _ctx?.navigate?.(page, [txid]);
    },
    copyViewLink(btnEl) {
      const m = _map();
      if (!m) return;
      const c = m.getCenter();
      const tok = MC().viewportToken(c.lat, c.lng, m.getZoom());
      const path = _state.tag ? `/discover/tag/${encodeURIComponent(_state.tag)}/${tok}` : `/discover/${tok}`;
      navigator.clipboard?.writeText?.((location.origin || 'https://1bitclaw.com') + path);
      if (btnEl) { const old = btnEl.textContent; btnEl.textContent = '✓'; setTimeout(() => { btnEl.textContent = old; }, 1200); }
    },
    setTab(t) {
      _state.tab = t;
      const browse = $('v3d-browse-area'), post = $('v3d-post-area');
      if (browse) browse.style.display = t === 'browse' ? 'flex' : 'none';
      if (post)   post.style.display   = t === 'post'   ? 'flex' : 'none';
      const root = $('v3d-root');
      if (root) root.dataset.tab = t;
      $('v3d-adv')?.classList.remove('open');
      if (t === 'post') _renderPostTab();
      else if (_state.mapMode === 'post') _applyMapMode('browse');
      if (t === 'browse') { if (!_state.data.length && !_state.loading) _load(); else _renderList(); }
      _setSheet('half');
    },
    toggleAdv() {
      $('v3d-adv')?.classList.toggle('open');
    },
    toggleGrid() {
      if (_state.mapMode === 'cells' || !_isPro()) return;   // grid is always on in Cells mode
      _state.showGrid = !_state.showGrid;
      _view?.setGridVisible(_state.showGrid);
      _updateGridBtn(); _saveFilters();
    },
    recenter() {
      const m = _map();
      if (!m) return;
      const mc = MC();
      const v = mc.applyFilters(_state.data, _state).filter(i => mc.GeoUtil.isValid(i.geo));
      if (!v.length) { m.setView([13.756, 100.502], 6); return; }
      const bounds = v.map(i => mc.markerLatLon(i)).filter(Boolean);
      if (bounds.length === 1) m.setView(bounds[0], 12);
      else if (bounds.length > 1) try { m.fitBounds(bounds, { padding:[28,28], maxZoom:14 }); } catch {}
    },
    reload() { ++_gen; _explored.clear(); _state.data = []; _state.liveCount = 0; _markStale(false); _load(); },
    toggleWatch(hash, btnEl) {
      _toggleWatch(hash).then(now => {
        if (btnEl) { btnEl.textContent = now ? '🔔 Watching' : '🔕 Watch'; btnEl.classList.toggle('on', !!now); }
      });
    },
    clearCellSelection() {
      _selectedCell = null;
      _clearCellHighlight();
      const panel = $('v3d-cell-panel');
      if (panel && _state.mapMode === 'cells') panel.innerHTML = _cellPanelHint();
    },
    clearLive() { _state.liveCount = 0; _renderLiveBadge(); },
    openItem(id) {
      const item = _state.data.find(i => i.id === id);
      if (!item) return;
      _showItemDetail(item);
    },
    installApp(id) {
      const item = _state.data.find(i => i.id === id);
      if (!item) return;
      const app = { id: item.id, name: item.title, txid: item.txid, icon: item.icon||'📦' };
      if (window.__v3?.installApp) window.__v3.installApp(app).catch(()=>{});
      else bc()?.settings?.installApp?.(app)?.catch?.(()=>{});
    },
    uninstallApp(id) {
      if (window.__v3?.uninstallApp) window.__v3.uninstallApp(id);
    },
    msgItem(id) {
      const item = _state.data.find(i => i.id === id);
      if (!item) return;
      document.getElementById('v3d-overlay')?.remove();
      // Ephemeral items have no txid (D.2) — inbox threads are keyed by addr
      // anyway, so DM the cryptographically-recovered author address directly.
      if (item.ephemeral && item.authorAddr) { _ctx?.navigate?.('inbox', ['addr', item.authorAddr]); return; }
      if (item.txid) _ctx?.navigate?.('inbox', [item.txid]);
    },
    copyLink(id) {
      const item = _state.data.find(i => i.id === id);
      if (!item?.txid) return;
      navigator.clipboard?.writeText?.(`${location.origin}/e/${item.txid}`);
    },
    updateDraft() { _updateDraftMarker(); _updateAnchorsPreview(); },
    submitPost: _submitPost,
    clearPost() {
      _postLat = null; _postLon = null;
      _postKind = 'need';
      try { _draftLayer?.clearLayers(); } catch {}
      _renderPostTab();
    },
    // Drag the handle of the bottom sheet; a tap steps through its sizes.
    sheetDrag(e) {
      const sh = $('v3d-sheet'), root = $('v3d-root'), grab = e.currentTarget;
      if (!sh || !root || root.clientWidth >= 760) return;
      e.preventDefault();
      const y0 = e.clientY, h0 = sh.offsetHeight, H = root.clientHeight; let h = h0, moved = false;
      try { grab.setPointerCapture(e.pointerId); } catch {}
      sh.style.transition = 'none';
      const move = ev => { if (Math.abs(ev.clientY - y0) > 5) moved = true; h = Math.max(80, Math.min(H - 116, h0 + y0 - ev.clientY)); sh.style.height = h + 'px'; root.style.setProperty('--v3d-sheet', h + 'px'); };
      const up = () => {
        grab.removeEventListener('pointermove', move); grab.removeEventListener('pointerup', up); grab.removeEventListener('pointercancel', up);
        sh.style.transition = '';
        _setSheet(!moved ? (_sheet === 'half' ? 'full' : 'half') : h < H * .28 ? 'peek' : h > H * .66 ? 'full' : 'half');
      };
      grab.addEventListener('pointermove', move); grab.addEventListener('pointerup', up); grab.addEventListener('pointercancel', up);
    },
  };

  /* ── Module registration ───────────────────────────────────────────────────── */
  window.BitClawV2Modules = window.BitClawV2Modules || {};
  window.BitClawV2Modules['discover'] = {
    meta: {
      title:       'Discover',
      icon:        '🔍',
      version:     '3.0.0',
      description: 'Map + list + post form for GP/AG records on BSV',
      cdnUrl:      '/modules/discover.js',
      deepLinks: {
        base:    '/discover',
        params:  ['geo <hash> | tag <name> | item <txid> | since <7d|YYYY-MM-DD> | until <tok> | @<gh8>,<zoom> | <kind>/<query>'],
        example: '/discover/tag/gas-station/since/7d/@w4rqnnnn,13',
      },
      soul: GP_SOUL,
    },

    mount(container, ctx) {
      _ctx = ctx || {};
      _container = container;
      try {
        if (!window.BitClawMapCore) {
          container.innerHTML = '<div style="padding:20px;color:var(--c-text3)">⚠ map-core.js not loaded</div>';
          return;
        }
        _loadFilters();
        _view = null;
        ++_gen;
        _explored.clear();
        _state.data = []; _state.loading = false; _state.liveCount = 0;
        _state.tab = 'browse';
        _state.tag = '';
        _autoFitDone = false;
        _hasExplicitView = false;
        _locatePos = null;   // §5.3 distance origin — re-earned via locate-me each session
        _snapMeta = { at: 0, generatedAt: 0 };

        // Deep link params — unified grammar (map-core parseMapParams, plan § 1.3)
        const mp = MC().parseMapParams(ctx.params);
        if (mp.tag) _state.tag = bc()?.util?.normalizeTag?.(mp.tag) || String(mp.tag).toLowerCase();
        _state.since = (mp.since && MC().resolveTimeToken(mp.since, false) != null) ? mp.since : '';
        _state.until = (mp.until && MC().resolveTimeToken(mp.until, true) != null) ? mp.until : '';
        // Legacy tokens: /discover/<kind>[/<query>], /discover/app/<id>
        const [r0, r1] = mp.rest;
        if (r0 && KINDS.includes(r0)) {
          _state.kind = r0;
          // _segments() already URL-decoded once; this extra decode is legacy
          // compat for old double-encoded links — a literal '%' must not throw.
          if (r1) { try { _state.q = decodeURIComponent(r1); } catch { _state.q = r1; } }
        } else if (r0 === 'app' && r1) {
          _state.kind = 'app'; _state.q = r1;
        } else if (r0 && /^[0-9a-f]{64}$/i.test(r0) && !mp.item) {
          mp.item = r0; // tolerate bare txid (old /e/ fallback shape)
        }
        _hasExplicitView = !!(mp.viewport || mp.geo || mp.item);

        _postLat = null; _postLon = null; _postKind = 'need';
        container.style.height = '100%';   // the page fills the module area, the map is its background
        _render();
        if (_state.mapMode === 'cells' && !_isPro()) _state.mapMode = 'browse';
        _initUMS();
        _initPresence();
        _resubWatches();                                  // §5.2 re-arm watched-area subscriptions
        _staleHandler = () => _markStale(true);           // §5.4 snapshot went stale → dot on ↺
        window.addEventListener('bc:data:stale', _staleHandler);

        // 📍 menu closes on any click outside it (badge toggle stops early).
        _docClickHandler = (e) => {
          const menu = $('v3d-geo-menu');
          if (!menu || menu.style.display === 'none') return;
          if (menu.contains(e.target) || $('v3d-geo-badge')?.contains(e.target)) return;
          menu.style.display = 'none';
        };
        document.addEventListener('click', _docClickHandler, true);

        // Apply explicit view once the map exists (after _render's setTimeout)
        setTimeout(() => {
          if (mp.viewport)      _view?.setView([mp.viewport.lat, mp.viewport.lon], mp.viewport.zoom);
          else if (mp.geo)      _view?.setView(String(mp.geo).toLowerCase());
          if (mp.item)          _openItemDeepLink(String(mp.item).toLowerCase());
        }, 320);
      } catch (e) {
        container.innerHTML = `<div style="color:#f85149;padding:20px;font-family:monospace"><b>Discover:</b> ${esc(e.message)}</div>`;
      }
    },

    unmount() {
      // Cleanup WS
      const b = bc();
      if (_wsHandler && b?.ws) {
        if (_marketAddr) b.ws.unwatchAnchor(_marketAddr, _wsHandler);
        _wsHandler = null; _marketAddr = null;
      }
      _teardownCellSubs();   // D.1 viewport geo4-cell watches
      _teardownAllWatches(); // §5.2 watched-area subscriptions
      if (_staleHandler) { window.removeEventListener('bc:data:stale', _staleHandler); _staleHandler = null; }
      clearTimeout(_presenceLayerTimer); _clearPresenceLayer();   // Phase B layer
      if (_presenceHandler && b?.presence) { b.presence.offUpdate(_presenceHandler); b.presence.leave(); _presenceHandler = null; }
      if (_docClickHandler) { document.removeEventListener('click', _docClickHandler, true); _docClickHandler = null; }
      try { _sizeObs?.disconnect(); } catch {} _sizeObs = null;
      if (_container) _container.style.height = '';
      // Cleanup map
      _clearCellHighlight();
      if (_view) { try { _view.destroy(); } catch {} _view = null; }
      _draftLayer = null; _cellHighlight = null; _selectedCell = null;
      _container = null; _ctx = null;
      ++_gen; // cancel in-flight fetches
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
  window.BitClawV2Modules['discover'].mcpFields = {
    q: '#v3d-q', title: '#v3dp-title', body: '#v3dp-body',
    cat: '#v3dp-cat', sats: '#v3dp-sats', ttl: '#v3dp-ttl',
  };
  window.BitClawV2Modules['discover'].mcpActions = {
    submitPost: '__v3d.submitPost', clearPost: '__v3d.clearPost',
    clearTag: '__v3d.clearTag', setPostKind: '__v3d.setPostKind', setTab: '__v3d.setTab', reload: '__v3d.reload',
  };
})();
