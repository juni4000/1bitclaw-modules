/**
 * BitClaw v3 — Map Core v2
 * Shared geohash + Leaflet utilities used by v3-discover, v3-post-need and any
 * module that wants a map (taskboard/social detail mini-maps, future modules).
 * Exposes window.BitClawMapCore — safe to load multiple times (idempotent).
 *
 * v2 (docs/plans/map-geo-tag-deeplinks-plan.md):
 *  - smooth grid scale with odd precisions (2/3/4/5/6 — ×32 area step, not ×1024)
 *  - density fill instead of binary, count-only labels (geohash under .pro-only)
 *  - clickable cells (drill-down / popup), theme-aware colors
 *  - light pin clustering (no external plugins)
 *  - parseMapParams() — shared deep-link grammar for all map modules
 *  - createMapView() — full map lifecycle (browser + picker modes)
 *  - mountMiniMap() — one-marker static mini-map for detail views
 */
(function () {
  'use strict';

  if (window.BitClawMapCore) return; // already loaded

  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  /* ── Geohash utilities ────────────────────────────────────────────────────── */
  const CHARS = '0123456789bcdefghjkmnpqrstuvwxyz';
  const PRECISIONS = [8, 6, 4, 2];

  // Readable monospace stack for geohash cell labels. JetBrains Mono ships with
  // the shell; ui-monospace / SF Mono / Menlo are strong native fallbacks with
  // clearly distinct 0/O and 1/l glyphs — important for reading a raw geohash.
  const GH_LABEL_FONT = "'JetBrains Mono',ui-monospace,'SF Mono',Menlo,Consolas,monospace";

  function isValid(hash) {
    return /^[0-9bcdefghjkmnpqrstuvwxyz]+$/i.test(String(hash || '').trim());
  }

  function normalizePrecision(value) {
    const n = Number(value || 0);
    if (n >= 8) return 8;
    if (n >= 6) return 6;
    if (n >= 4) return 4;
    return 2;
  }

  function decode(hash) {
    const clean = String(hash || '').trim().toLowerCase();
    let even = true;
    const lat = [-90, 90];
    const lon = [-180, 180];
    for (const c of clean) {
      const d = CHARS.indexOf(c);
      if (d < 0) break;
      for (let mask = 16; mask; mask >>= 1) {
        if (even) {
          const mid = (lon[0] + lon[1]) / 2;
          if (d & mask) lon[0] = mid; else lon[1] = mid;
        } else {
          const mid = (lat[0] + lat[1]) / 2;
          if (d & mask) lat[0] = mid; else lat[1] = mid;
        }
        even = !even;
      }
    }
    return {
      lat: (lat[0] + lat[1]) / 2,
      lon: (lon[0] + lon[1]) / 2,
      latError: (lat[1] - lat[0]) / 2,
      lonError: (lon[1] - lon[0]) / 2,
      bbox: { minLat: lat[0], maxLat: lat[1], minLon: lon[0], maxLon: lon[1] },
    };
  }

  function encode(lat, lon, precision) {
    let even = true, hash = '', bit = 0, bitsTotal = 0;
    const latR = [-90, 90], lonR = [-180, 180];
    while (hash.length < precision) {
      if (even) {
        const mid = (lonR[0] + lonR[1]) / 2;
        if (lon >= mid) { bit = (bit << 1) | 1; lonR[0] = mid; }
        else { bit <<= 1; lonR[1] = mid; }
      } else {
        const mid = (latR[0] + latR[1]) / 2;
        if (lat >= mid) { bit = (bit << 1) | 1; latR[0] = mid; }
        else { bit <<= 1; latR[1] = mid; }
      }
      even = !even;
      if (++bitsTotal % 5 === 0) { hash += CHARS[bit]; bit = 0; }
    }
    return hash;
  }

  function neighbors(hash) {
    const d = decode(hash);
    const p = hash.length;
    const dLat = d.latError * 2;
    const dLon = d.lonError * 2;
    return {
      n:  encode(d.lat + dLat, d.lon, p),
      ne: encode(d.lat + dLat, d.lon + dLon, p),
      e:  encode(d.lat, d.lon + dLon, p),
      se: encode(d.lat - dLat, d.lon + dLon, p),
      s:  encode(d.lat - dLat, d.lon, p),
      sw: encode(d.lat - dLat, d.lon - dLon, p),
      w:  encode(d.lat, d.lon - dLon, p),
      nw: encode(d.lat + dLat, d.lon - dLon, p),
    };
  }

  // A zoom that sits inside the autoGridPrecision() band of the given precision
  // (so "pan to /discover/geo/<hash>" shows the grid at that hash's precision).
  function zoomForPrecision(p) {
    if (p >= 8) return 15;
    if (p >= 6) return 13;
    if (p >= 5) return 11;
    if (p >= 4) return 8;
    if (p >= 3) return 5;
    return 3;
  }

  // Smooth display scale: odd precisions included → each step is ×32 by area
  // instead of the old 2/4/6-only ×1024 explosion at the zoom 9→10 boundary.
  // DISPLAY precision only — on-chain scans always use the canonical paid
  // buckets (geo4, geo2); see discover's _scanPrecision().
  function autoGridPrecision(zoom) {
    if (zoom >= 13) return 6;
    if (zoom >= 10) return 5;
    if (zoom >= 7)  return 4;
    if (zoom >= 4)  return 3;
    return 2;
  }

  // First zoom level whose autoGridPrecision is FINER than p — the click-a-cell
  // drill-down target.
  function drillZoom(p) {
    if (p <= 2) return 4;
    if (p === 3) return 7;
    if (p === 4) return 10;
    if (p === 5) return 13;
    return 15;
  }

  const GeoUtil = { CHARS, PRECISIONS, isValid, normalizePrecision, decode, encode, neighbors, zoomForPrecision, autoGridPrecision, drillZoom };

  /* ── Deep-link grammar (plan § 1.3) ───────────────────────────────────────── */
  // Token parser shared by discover/taskboard/social/post-need:
  //   geo <hash> | tag <name> | item <txid> | since <tok> | until <tok>
  //   | @<geohash>[,<zoom>] (current) | @<lat>,<lon>,<zoom> (legacy, parse-only)
  // since/until tokens: relative '24h'/'7d'/'2w'/'1m' (rolling window at view
  // time) or absolute 'YYYY-MM-DD'. Order-independent; unrecognized tokens land
  // in .rest (legacy grammars like /discover/<kind>/<query> keep working — the
  // caller consumes .rest itself).
  function parseMapParams(params) {
    const out = { geo: null, tag: null, item: null, since: null, until: null, viewport: null, rest: [] };
    const arr = Array.isArray(params) ? params : [];
    for (let i = 0; i < arr.length; i++) {
      const p = String(arr[i] ?? '');
      if (!p) continue;
      if (p[0] === '@') {
        const m = p.slice(1).split(',');
        if (m.length <= 2 && m[0] && isValid(m[0])) {
          // '@<geohash>[,<zoom>]' — current shareable token (viewportToken).
          const d = decode(m[0]);
          const zoom = parseInt(m[1], 10);
          out.viewport = {
            lat: d.lat, lon: d.lon,
            zoom: Number.isFinite(zoom) ? Math.max(1, Math.min(19, zoom)) : zoomForPrecision(m[0].length),
          };
        } else {
          // Legacy '@<lat>,<lon>[,<zoom>]' — parsed forever, never generated anymore.
          const lat = parseFloat(m[0]), lon = parseFloat(m[1]), zoom = parseInt(m[2], 10);
          if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
            out.viewport = { lat, lon, zoom: Number.isFinite(zoom) ? Math.max(1, Math.min(19, zoom)) : 13 };
          }
        }
        continue;
      }
      const key = p.toLowerCase();
      if ((key === 'geo' || key === 'tag' || key === 'item' || key === 'since' || key === 'until')
          && i + 1 < arr.length && arr[i + 1]) {
        out[key] = String(arr[++i]);
        continue;
      }
      out.rest.push(p);
    }
    return out;
  }

  // Resolve a since/until token → ms timestamp (null = unparseable).
  //   '24h' / '7d' / '2w' / '1m' — rolling window back from now
  //   'YYYY-MM-DD'               — absolute (endOfDay → 23:59:59 for `until`)
  function resolveTimeToken(tok, endOfDay) {
    const s = String(tok || '').trim().toLowerCase();
    if (!s) return null;
    const rel = /^(\d{1,4})([hdwm])$/.exec(s);
    if (rel) {
      const n = parseInt(rel[1], 10);
      const unit = { h: 3600e3, d: 86400e3, w: 7 * 86400e3, m: 30 * 86400e3 }[rel[2]];
      return Date.now() - n * unit;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const t = Date.parse(s + (endOfDay ? 'T23:59:59' : 'T00:00:00'));
      return Number.isFinite(t) ? t : null;
    }
    return null;
  }

  // '@w4rqnnnn,13' — the shareable viewport token: geohash center + int zoom.
  // gh8 (~±19m) covers the center up to zoom 17; gh9 (~±2.4m) beyond. The old
  // '@<lat>,<lon>,<zoom>' form is still PARSED (parseMapParams) but never
  // generated — old links keep working forever.
  function viewportToken(lat, lon, zoom) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '';
    const z = Math.max(1, Math.min(19, Math.round(Number(zoom) || 13)));
    return '@' + encode(lat, lon, z >= 18 ? 9 : 8) + ',' + z;
  }

  /* ── Category constants ───────────────────────────────────────────────────── */
  const CATEGORY_ICONS = {
    Services: '🔧', Jobs: '💼', Goods: '📦', Transport: '🚗',
    Digital: '💻', Food: '🍔', Health: '🏥', Other: '📍',
    need: '📋', offer: '🤝', app: '📱', agent: '🤖',
  };

  const KIND_COLORS = {
    need:   { bg: 'rgba(88,166,255,.85)',  border: '#58a6ff' },
    offer:  { bg: 'rgba(63,185,80,.85)',   border: '#3fb950' },
    app:    { bg: 'rgba(247,147,26,.85)',  border: '#f7931a' },
    agent:  { bg: 'rgba(163,113,247,.85)', border: '#a371f7' },
    default:{ bg: 'rgba(120,120,140,.85)', border: '#888' },
  };

  // Theme-aware color: reads the shell's CSS variable, falls back to the
  // historical hardcoded palette. Leaflet paths take literal colors (SVG
  // attributes — var() doesn't resolve there), so resolve at draw time.
  function themeColor(varName, fallback) {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim()
        || getComputedStyle(document.body).getPropertyValue(varName).trim();
      return v || fallback;
    } catch { return fallback; }
  }

  /* ── Leaflet helpers ──────────────────────────────────────────────────────── */
  // CARTO Basemaps started requiring an API key on 2026-08-26 (public client
  // key). Per-install override: localStorage 'bc_carto_key'.
  function cartoKey() {
    try {
      return localStorage.getItem('bc_carto_key') || 'cb1_2xmc_1_a90633c993ebbcdf0e893176';
    } catch { return 'cb1_2xmc_1_a90633c993ebbcdf0e893176'; }
  }
  function cartoTileLayer() {
    return window.L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=' + encodeURIComponent(cartoKey()),
      { subdomains: 'abcd', maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> &copy; CARTO' }
    );
  }

  /**
   * Draw full-viewport geohash grid.
   * v2: density fill (quantile vs viewport max), count-only labels with the
   * geohash under .pro-only, near-invisible empty cells (no fill/label/dash),
   * clickable data cells (popup via opts.cellPopupHtml or drill-down), grid
   * hidden entirely at zoom ≥ opts.hideGridAtZoom (default 15).
   *
   * @param {L.Map} map
   * @param {L.LayerGroup} gridLayer - cleared + refilled
   * @param {number} precision - 2..8
   * @param {Map<string,number>} [cellCounts] - count per geohash (any precision — prefix-aggregated)
   * @param {boolean} [showLabels]
   * @param {object}  [opts] - { hideGridAtZoom, cellPopupHtml(hash,info), onCellClick(hash,info) }
   */
  function drawFullGrid(map, gridLayer, precision, cellCounts, showLabels, opts = {}) {
    if (!map || !gridLayer || !window.L) return;
    const L = window.L;
    try { gridLayer.clearLayers(); } catch {}

    const hideAt = opts.hideGridAtZoom ?? 15;
    if (map.getZoom() >= hideAt) return; // markers only at street zoom

    const bounds = map.getBounds();
    const minLat = bounds.getSouth(), maxLat = bounds.getNorth();
    const minLon = bounds.getWest(),  maxLon = bounds.getEast();

    // Start from SW corner and step across viewport. Leaflet can briefly report a
    // very large initial bounds box; degrade precision before drawing so the map
    // cannot lock the UI while it is settling.
    let drawPrecision = precision;
    let swDecoded = null;
    let stepLat = 0;
    let stepLon = 0;
    const MAX_GRID_CELLS = 1200;
    for (;;) {
      swDecoded = decode(encode(minLat, minLon, drawPrecision));
      stepLat = swDecoded.latError * 2;
      stepLon = swDecoded.lonError * 2;
      const rows = Math.ceil(Math.abs(maxLat - swDecoded.lat) / stepLat) + 2;
      const cols = Math.ceil(Math.abs(maxLon - swDecoded.lon) / stepLon) + 2;
      if ((rows * cols) <= MAX_GRID_CELLS || drawPrecision <= 2) break;
      drawPrecision -= 1;
    }

    // Pass 1 — collect visible cells + counts (prefix-aggregation covers both
    // finer-keyed counts and the degraded drawPrecision case).
    const cells = [];
    const seen = new Set();
    let maxCount = 0;
    let lat = swDecoded.lat;
    while (lat <= maxLat + stepLat) {
      let lon = swDecoded.lon;
      while (lon <= maxLon + stepLon) {
        const hash = encode(lat, lon, drawPrecision);
        if (!seen.has(hash)) {
          seen.add(hash);
          let count = cellCounts ? (cellCounts.get(hash) || 0) : 0;
          if (!count && cellCounts) {
            for (const [key, value] of cellCounts.entries()) {
              if (key.length > hash.length && String(key).startsWith(hash)) count += Number(value || 0);
            }
          }
          cells.push({ hash, count });
          if (count > maxCount) maxCount = count;
          if (cells.length >= MAX_GRID_CELLS) break;
        }
        lon += stepLon;
        if (lon > maxLon + stepLon * 2) break;
      }
      lat += stepLat;
      if (lat > maxLat + stepLat * 2 || cells.length >= MAX_GRID_CELLS) break;
    }

    const cAccent = themeColor('--c-accent', '#f7931a');
    const cBorder = themeColor('--c-border2', '#58a6ff');

    // Pass 2 — draw. Empty cells: hairline outline only (no fill, no dash, no
    // label, not interactive) — an empty region stops looking like blue noise.
    for (const cell of cells) {
      const d = decode(cell.hash);
      const cellBounds = [[d.bbox.minLat, d.bbox.minLon], [d.bbox.maxLat, d.bbox.maxLon]];
      const hasData = cell.count > 0;

      if (!hasData) {
        L.rectangle(cellBounds, {
          color: cBorder, fillOpacity: 0, weight: 0.4, opacity: 0.22, interactive: false,
        }).addTo(gridLayer);
        // labelAll (Cells mode): every cell shows its geohash — empty ones too,
        // faint — so the on-chain bucket grid is readable at a glance.
        if (opts.labelAll && showLabels !== false) {
          L.marker([d.lat, d.lon], {
            icon: L.divIcon({
              html: `<div style="font-size:11px;font-weight:400;font-family:${GH_LABEL_FONT};color:#98a1b0;opacity:.9;text-align:center;pointer-events:none;text-shadow:0 1px 2px rgba(0,0,0,.85)">${esc(cell.hash)}</div>`,
              className: '', iconSize: [110, 15], iconAnchor: [55, 7.5],
            }),
            interactive: false,
          }).addTo(gridLayer);
        }
        continue;
      }

      // Density: sqrt-quantile of viewport max — 1 item barely visible, the
      // hottest visible cell saturated.
      const rel = maxCount > 0 ? Math.sqrt(cell.count / maxCount) : 0;
      const rect = L.rectangle(cellBounds, {
        color: cAccent,
        fillColor: cAccent,
        fillOpacity: 0.06 + 0.30 * rel,
        weight: 1 + rel,
        opacity: 0.55 + 0.35 * rel,
      }).addTo(gridLayer);
      try { const el = rect.getElement?.(); if (el) el.style.cursor = 'pointer'; } catch {}

      const info = { count: cell.count, precision: drawPrecision, center: [d.lat, d.lon], bbox: d.bbox };
      if (opts.labelAll && opts.onCellClick) {
        // Cells mode (labelAll): a data cell clicks straight into the anchor
        // inspector, same as an empty cell — no browse popup, no 2-click detour.
        rect.on('click', () => opts.onCellClick(cell.hash, info));
      } else if (opts.cellPopupHtml) {
        rect.bindPopup(() => opts.cellPopupHtml(cell.hash, info), { maxWidth: 260, className: 'v3d-popup' });
      } else {
        rect.on('click', () => {
          if (opts.onCellClick) return opts.onCellClick(cell.hash, info);
          try { map.setView([d.lat, d.lon], Math.max(map.getZoom() + 1, drillZoom(drawPrecision))); } catch {}
        });
      }

      if (showLabels !== false) {
        // Count only; the raw geohash is a dev artifact → .pro-only (visible in
        // Pro mode via the shell's `#v3.pro .pro-only{display:flex}` rule) —
        // unless labelAll (Cells mode), where the code is the point.
        L.marker([d.lat, d.lon], {
          icon: L.divIcon({
            html: `<div style="display:flex;gap:5px;align-items:center;justify-content:center;pointer-events:none;white-space:nowrap">
              <span style="font-size:11px;font-weight:700;font-family:${GH_LABEL_FONT};color:${cAccent};text-shadow:0 1px 2px rgba(0,0,0,.9)">${cell.count}</span>
              <span ${opts.labelAll ? '' : 'class="pro-only"'} style="font-size:11px;font-weight:400;font-family:${GH_LABEL_FONT};color:#a6afbd;text-shadow:0 1px 2px rgba(0,0,0,.85)">${esc(cell.hash)}</span>
            </div>`,
            className: '',
            iconSize: [140, 16],
            iconAnchor: [70, 8],
          }),
          interactive: false,
        }).addTo(gridLayer);
      }
    }
    // Effective precision the grid was actually drawn at (may be coarser than the
    // requested `precision` after the MAX_GRID_CELLS degradation above). Callers
    // encode click coordinates at THIS precision so the picked cell matches the
    // visible grid instead of a finer, smaller sub-cell.
    return drawPrecision;
  }

  /**
   * Build a category divIcon pin for an item.
   * @param {object} item — { kind, cat, title, sats, expired }
   */
  function buildPin(item) {
    const L = window.L;
    const kind = (item.kind || 'default').toLowerCase();
    const icon = CATEGORY_ICONS[item.cat] || CATEGORY_ICONS[kind] || '📍';
    const col = KIND_COLORS[kind] || KIND_COLORS.default;
    const expired = item.expired ? 'opacity:.45;' : '';
    const satsLabel = item.sats > 0 ? `<div style="font-size:8px;background:rgba(0,0,0,.55);border-radius:3px;padding:0 3px;color:#fff;margin-top:1px">${item.sats}s</div>` : '';
    // Ephemeral (free-posting-mesh-geoshard-plan.md D.1) — a dashed pulsing
    // ring signals "not on chain yet" at a glance, distinct from a normal pin.
    // Additive/opt-in via item.ephemeral, so non-discover buildPin() callers
    // (bookstore/poker demo tables, etc.) are unaffected.
    const ephRing = item.ephemeral ? `<div style="position:absolute;inset:-4px;border-radius:50%;border:2px dashed ${col.border};animation:bcEphPulse 1.6s ease-in-out infinite"></div>` : '';
    // Freshness (plan §5.6): a recent post gets a signal distinct from expiry and
    // from the ephemeral ring — <1h a green "new" dot, <24h a soft pulse. Opt-in
    // via item.ts (unix s or ms); non-discover callers omit ts → no change.
    const _tsMs = item.ts ? (item.ts > 1e12 ? item.ts : item.ts * 1000) : 0;
    const _ageH = _tsMs ? (Date.now() - _tsMs) / 3600000 : Infinity;
    const _showFresh = !item.expired && !item.ephemeral;
    const freshDot = (_showFresh && _ageH < 1) ? `<div style="position:absolute;top:-3px;right:-3px;width:9px;height:9px;border-radius:50%;background:#3fb950;border:1.5px solid #fff;box-shadow:0 0 5px #3fb950"></div>` : '';
    const freshRing = (_showFresh && _ageH >= 1 && _ageH < 24) ? `<div style="position:absolute;inset:-3px;border-radius:50%;border:2px solid ${col.border};animation:bcFreshPulse 2.6s ease-in-out infinite"></div>` : '';
    return L.divIcon({
      html: `${item.ephemeral ? '<style>@keyframes bcEphPulse{0%,100%{opacity:.35;transform:scale(1)}50%{opacity:.9;transform:scale(1.12)}}</style>' : ''}${freshRing ? '<style>@keyframes bcFreshPulse{0%,100%{opacity:.2;transform:scale(1)}50%{opacity:.7;transform:scale(1.09)}}</style>' : ''}<div style="${expired}display:flex;flex-direction:column;align-items:center;cursor:pointer">
        <div style="position:relative;width:28px;height:28px;border-radius:50%;background:${col.bg};border:2px solid ${col.border};display:flex;align-items:center;justify-content:center;font-size:14px;box-shadow:0 2px 6px rgba(0,0,0,.5)">${ephRing}${freshRing}${freshDot}${icon}</div>
        ${satsLabel}
      </div>`,
      className: '',
      iconSize: [28, satsLabel ? 42 : 28],
      iconAnchor: [14, satsLabel ? 42 : 28],
      popupAnchor: [0, -30],
    });
  }

  // Cluster badge pin («×N»)
  function buildClusterPin(count) {
    const L = window.L;
    const size = count >= 100 ? 40 : count >= 10 ? 36 : 32;
    const cAccent = themeColor('--c-accent', '#f7931a');
    return L.divIcon({
      html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${cAccent};border:2px solid rgba(255,255,255,.85);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;color:#000;box-shadow:0 2px 8px rgba(0,0,0,.5);cursor:pointer">×${count}</div>`,
      className: '',
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    });
  }

  /**
   * Group items whose markers land within ~pixelDist px of each other at the
   * current zoom. Returns [{ pos:[lat,lon], items:[…] }] — 1-item clusters are
   * rendered as normal pins by the caller. No external plugins (plan § 1.5.6).
   */
  function clusterItems(map, items, latLonOf, pixelDist = 40) {
    const out = [];
    if (!map || !window.L) {
      return items.map(it => { const pos = latLonOf(it); return pos ? { pos, items: [it] } : null; }).filter(Boolean);
    }
    for (const item of items) {
      const pos = latLonOf(item);
      if (!pos) continue;
      let pt = null;
      try { pt = map.latLngToLayerPoint(pos); } catch { }
      let hit = null;
      if (pt) {
        for (const c of out) {
          if (c._pt && Math.abs(c._pt.x - pt.x) <= pixelDist && Math.abs(c._pt.y - pt.y) <= pixelDist) { hit = c; break; }
        }
      }
      if (hit) hit.items.push(item);
      else out.push({ _pt: pt, pos, items: [item] });
    }
    return out;
  }

  /**
   * Build rich popup HTML for an item.
   */
  function buildPopup(item) {
    const kind = item.kind || '';
    const col = KIND_COLORS[kind] || KIND_COLORS.default;
    const icon = CATEGORY_ICONS[item.cat] || CATEGORY_ICONS[kind] || '📍';
    const satsHtml = item.sats > 0 ? `<span style="color:#3fb950;font-weight:700">${esc(String(item.sats))} sat</span>` : '';
    const geoHtml = item.geo ? `<span style="font-family:monospace;font-size:10px;color:#8b949e">📍 ${esc(item.geo)}</span>` : '';
    const profileHtml = item.profileName ? `<span style="color:#8b949e">by ${esc(item.profileName)}</span>` : '';
    const txHtml = item.txid ? `<a href="https://whatsonchain.com/tx/${esc(item.txid)}" target="_blank" style="color:#58a6ff;font-size:10px;font-family:monospace">${esc(item.txid.slice(0,10))}…</a>` : '';
    const descHtml = item.desc ? `<div style="font-size:12px;color:#9ca3af;margin:4px 0;line-height:1.4;max-width:240px">${esc(item.desc.slice(0, 140))}</div>` : '';
    const expiredHtml = item.expired ? `<span style="color:#f85149;font-size:10px">expired</span>` : '';
    return `<div style="font-family:inherit;min-width:180px">
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px">
        <span style="font-size:18px">${icon}</span>
        <span style="font-weight:700;font-size:13px;color:#e6edf3;flex:1">${esc(item.title || 'Untitled')}</span>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:4px;font-size:11px">
        <span style="background:${col.bg};border-radius:3px;padding:2px 6px;font-weight:700;font-size:10px;color:#fff">${esc(kind)}</span>
        ${item.cat ? `<span style="background:rgba(255,255,255,.08);border-radius:3px;padding:2px 6px;font-size:10px;color:#9ca3af">${esc(item.cat)}</span>` : ''}
        ${satsHtml} ${expiredHtml}
      </div>
      ${descHtml}
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:11px">
        ${geoHtml} ${profileHtml} ${txHtml}
      </div>
    </div>`;
  }

  /* ── Worker-first data fetch ──────────────────────────────────────────────── */
  const PUBLIC_INDEX_CANONICAL = 'https://1bitclaw.com/public-index';
  function publicIndexBase() {
    try {
      const o = window.__v3?.bc?.net?.customIndexBase?.();   // non-builtin index provider override
      if (o) return o;
      const host = String(window.location.hostname || '').toLowerCase();
      if (host === '1bitclaw.com') return '/public-index';
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return PUBLIC_INDEX_CANONICAL;
      return '/public-index';
    } catch (_) {
      return PUBLIC_INDEX_CANONICAL;
    }
  }
  const WORKER_BASE = publicIndexBase();

  async function fetchMapSnapshot(geo2Param) {
    const geo2 = geo2Param || '';
    const url = `${WORKER_BASE}/snapshot/map${geo2 ? '?geo2=' + encodeURIComponent(geo2) : ''}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error('Worker returned ' + res.status);
    return res.json();
  }

  async function searchMap(params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const url = `${WORKER_BASE}/search/map?${qs}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error('Worker search returned ' + res.status);
    return res.json();
  }

  /**
   * Client-side filter over an array of items.
   * @param {Array} items
   * @param {{q, kind, category, status, satsMin, satsMax, dateFrom, dateTo, tag, since, until}} filters
   * since/until — grammar tokens ('7d' rolling or 'YYYY-MM-DD'), resolved at
   * call time so a shared /discover/since/7d link always means «last 7 days now».
   */
  function applyFilters(items, filters) {
    const f = filters || {};
    const q = (f.q || '').toLowerCase().trim();
    const kind = f.kind || 'all';
    const cat = f.category || '';
    const status = f.status || '';
    const satsMin = f.satsMin > 0 ? f.satsMin : null;
    const satsMax = f.satsMax > 0 ? f.satsMax : null;
    const dateFrom = f.dateFrom ? new Date(f.dateFrom).getTime() : null;
    const dateTo = f.dateTo ? new Date(f.dateTo + 'T23:59:59').getTime() : null;
    const since = f.since ? resolveTimeToken(f.since, false) : null;
    const until = f.until ? resolveTimeToken(f.until, true) : null;
    const tag = (f.tag || '').toLowerCase().trim();

    return items.filter(item => {
      if (kind !== 'all' && item.kind !== kind) return false;
      if (cat && item.cat !== cat) return false;
      if (status && item.status !== status) return false;
      if (q && !((item.title || '').toLowerCase().includes(q) || (item.desc || '').toLowerCase().includes(q))) return false;
      if (tag && !(((item.title || '') + ' ' + (item.desc || '')).toLowerCase().includes('#' + tag))) return false;
      if (satsMin !== null && (item.sats || 0) < satsMin) return false;
      if (satsMax !== null && (item.sats || 0) > satsMax) return false;
      if (dateFrom && item.ts && item.ts < dateFrom) return false;
      if (dateTo && item.ts && item.ts > dateTo) return false;
      if (since && item.ts && item.ts < since) return false;
      if (until && item.ts && item.ts > until) return false;
      return true;
    });
  }

  /* ── Stable jitter for marker placement ──────────────────────────────────── */
  function stableUnit(seed) {
    let h = 2166136261;
    const s = String(seed || '');
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 1000000) / 1000000;
  }

  function markerLatLon(item) {
    const hash = String(item.geo || '').trim().toLowerCase();
    if (!isValid(hash)) return null;
    const cell = decode(hash);
    const latSpan = Math.min(cell.latError * 0.9, 0.18);
    const lonSpan = Math.min(cell.lonError * 0.9, 0.18);
    return [
      cell.lat + (stableUnit(item.id + ':lat') - 0.5) * latSpan,
      cell.lon + (stableUnit(item.id + ':lon') - 0.5) * lonSpan,
    ];
  }

  /* ── createMapView — full map lifecycle (plan § 1.6) ─────────────────────── */
  /**
   * One call replaces the ~150 lines every module used to copy from discover:
   * init + tiles + viewport persist + auto grid (hysteresis) + markers with
   * clustering + picker mode.
   *
   * opts:
   *   center:[lat,lon], zoom            — initial view (viewportKey wins if saved)
   *   viewportKey: 'ls_key' | null      — persist center/zoom to localStorage
   *   grid: {auto:true, show:true, labels:true, labelAll:false} | false
   *   hideGridAtZoom: 15
   *   cluster: true                     — ×N badges for overlapping pins
   *   layers: [{ id, pin(item)?, popup(item)?, onClick(item)? }]
   *   cellPopupHtml(hash, info)         — data-cell click → popup (else drill-down)
   *   onCellClick(hash, info)
   *   onViewport({ zoom, center, bbox, gridPrecision, geo(prec) }) — debounced 250ms
   *   onMapClick(latlng)                — raw map click passthrough
   *   picker: { precision, value, onChange(hash) } — cell-picker mode (post-need)
   *
   * returns { map, setItems, redraw, redrawGrid, redrawMarkers, setGridVisible,
   *           gridVisible, gridPrecision, drawPrecision, cellHashAt, setLabels, setLabelAll,
   *           setView, fitItems, getViewGeo,
   *           highlight, pickedValue, setPickerPrecision, setPickerValue,
   *           invalidateSize, destroy }
   */
  function createMapView(el, opts = {}) {
    const L = window.L;
    const node = typeof el === 'string' ? document.getElementById(el) : el;
    if (!L || !node) return null;

    const gridOpts = opts.grid === false ? null : Object.assign({ auto: true, show: true, labels: true }, opts.grid || {});
    const layerDefs = new Map((opts.layers || [{ id: 'items' }]).map(l => [l.id, l]));
    const itemsByLayer = new Map();

    // viewport restore
    let saved = null;
    if (opts.viewportKey) {
      try { saved = JSON.parse(localStorage.getItem(opts.viewportKey) || 'null'); } catch {}
    }
    const center = saved ? [saved.lat, saved.lon] : (opts.center || [13.756, 100.502]);
    const zoom = saved?.zoom || opts.zoom || 6;

    const map = L.map(node, { zoomControl: false }).setView(center, zoom);
    cartoTileLayer().addTo(map);
    if (opts.zoomControl !== false) L.control.zoom({ position: 'topleft' }).addTo(map);
    const gridLayer   = L.layerGroup().addTo(map);
    const markerLayer = L.layerGroup().addTo(map);
    const pickerLayer = L.layerGroup().addTo(map);

    let gridVisible = gridOpts ? gridOpts.show !== false : false;
    let showLabels = gridOpts ? gridOpts.labels !== false : false;
    let labelAll = !!gridOpts?.labelAll;   // Cells mode: geohash on every cell, empty ones too
    let markersVisible = true;             // Cells mode hides item pins so cell clicks aren't stolen
    let gridPrecision = autoGridPrecision(map.getZoom());
    let lastDrawPrecision = gridPrecision;  // precision the grid was ACTUALLY drawn at (post-degradation)
    let destroyed = false;

    // ── grid precision hysteresis (plan § 1.5.2): change only when the target
    // precision repeats on a second settled viewport OR the zoom moved ≥1 past
    // the band boundary — kills the 4↔5 flicker when hovering around a threshold.
    let pendingPrec = null;
    function _settledPrecision() {
      const z = map.getZoom();
      const target = autoGridPrecision(z);
      if (target === gridPrecision) { pendingPrec = null; return gridPrecision; }
      const bandStart = { 2: -Infinity, 3: 4, 4: 7, 5: 10, 6: 13 };
      const deep = target > gridPrecision ? z - bandStart[target] : bandStart[gridPrecision] - z;
      if (deep >= 1 || pendingPrec === target) { pendingPrec = null; gridPrecision = target; }
      else pendingPrec = target;
      return gridPrecision;
    }

    function _saveViewport() {
      if (!opts.viewportKey) return;
      try {
        const c = map.getCenter();
        localStorage.setItem(opts.viewportKey, JSON.stringify({ lat: c.lat, lon: c.lng, zoom: map.getZoom() }));
      } catch {}
    }

    function _cellCounts() {
      const counts = new Map();
      for (const items of itemsByLayer.values()) {
        for (const item of items) {
          if (!isValid(item.geo)) continue;
          const h = String(item.geo).slice(0, gridPrecision).toLowerCase();
          counts.set(h, (counts.get(h) || 0) + 1);
        }
      }
      return counts;
    }

    function redrawGrid() {
      if (destroyed) return;
      if (!gridOpts || !gridVisible) { try { gridLayer.clearLayers(); } catch {} return; }
      const dp = drawFullGrid(map, gridLayer, gridPrecision, _cellCounts(), showLabels, {
        hideGridAtZoom: opts.hideGridAtZoom ?? 15,
        cellPopupHtml: opts.cellPopupHtml,
        onCellClick: opts.onCellClick,
        labelAll,
      });
      // drawFullGrid may degrade below gridPrecision to stay under MAX_GRID_CELLS;
      // track the real drawn precision so cellHashAt() matches the visible cells.
      lastDrawPrecision = (typeof dp === 'number') ? dp : gridPrecision;
    }

    function _latLonOf(item) { return markerLatLon(item); }

    function redrawMarkers() {
      if (destroyed) return;
      try { markerLayer.clearLayers(); } catch {}
      // Cells mode: pins live in the marker pane (z600) ABOVE the grid rects
      // (overlay pane, z400) and would steal clicks meant for the cell inspector
      // on exactly the populated cells — so suppress them entirely there.
      if (!markersVisible) return;
      for (const [layerId, items] of itemsByLayer.entries()) {
        const def = layerDefs.get(layerId) || {};
        const doCluster = opts.cluster !== false && !opts.picker;
        const groups = doCluster ? clusterItems(map, items, _latLonOf) : items.map(it => {
          const pos = _latLonOf(it); return pos ? { pos, items: [it] } : null;
        }).filter(Boolean);
        for (const g of groups) {
          if (g.items.length > 1) {
            L.marker(g.pos, { icon: buildClusterPin(g.items.length) }).addTo(markerLayer)
              .on('click', () => {
                try {
                  const b = g.items.map(_latLonOf).filter(Boolean);
                  if (b.length > 1) map.fitBounds(b, { padding: [30, 30], maxZoom: Math.min(map.getZoom() + 3, 17) });
                  else map.setView(g.pos, map.getZoom() + 2);
                } catch {}
              });
            continue;
          }
          const item = g.items[0];
          const icon = (def.pin || buildPin)(item);
          const marker = L.marker(g.pos, { icon }).addTo(markerLayer);
          marker._bcTxid = item.txid || item.id;
          const popupHtml = (def.popup || buildPopup)(item);
          if (popupHtml) marker.bindPopup(popupHtml, { maxWidth: 300, className: 'v3d-popup' });
          if (def.onClick) marker.on('click', () => def.onClick(item));
        }
      }
    }

    function redraw() { redrawGrid(); redrawMarkers(); }

    /* ── picker mode (post-need) — selected cell + 8 neighbors, click to move ── */
    const picker = opts.picker ? {
      precision: opts.picker.precision || 6,
      value: (opts.picker.value || '').toLowerCase(),
    } : null;

    function _drawPicker() {
      if (!picker || destroyed) return;
      try { pickerLayer.clearLayers(); } catch {}
      const c = map.getCenter();
      const centerHash = picker.value || encode(c.lat, c.lng, picker.precision);
      picker.value = centerHash;
      const cAccent = themeColor('--c-accent', '#f7931a');
      const cells = [centerHash, ...Object.values(neighbors(centerHash))];
      cells.forEach(hash => {
        const d = decode(hash);
        const isSelected = hash === picker.value;
        const rect = L.rectangle([[d.bbox.minLat, d.bbox.minLon], [d.bbox.maxLat, d.bbox.maxLon]], {
          color:       isSelected ? cAccent : '#58a6ff',
          fillColor:   isSelected ? cAccent : '#1e2d40',
          fillOpacity: isSelected ? 0.30 : 0.06,
          weight:      isSelected ? 2 : 0.8,
          dashArray:   isSelected ? '' : '4,4',
        }).addTo(pickerLayer);
        rect.on('click', () => {
          picker.value = hash;
          _drawPicker();
          opts.picker.onChange?.(hash);
        });
        L.marker([d.lat, d.lon], {
          icon: L.divIcon({
            html: `<div style="font-size:10px;font-family:'JetBrains Mono',monospace;color:${isSelected ? cAccent : '#5a6070'};text-align:center;pointer-events:none;text-shadow:0 1px 3px rgba(0,0,0,.9)">${hash}</div>`,
            className: '', iconSize: [96, 14], iconAnchor: [48, 7],
          }),
          interactive: false,
        }).addTo(pickerLayer);
      });
      const cd = decode(picker.value);
      L.circleMarker([cd.lat, cd.lon], {
        radius: 5, color: cAccent, fillColor: cAccent, fillOpacity: .9, weight: 2,
      }).addTo(pickerLayer);
    }

    // ── events ──
    let settleTimer = null;
    function _onMoveEnd() {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        if (destroyed) return;
        const before = gridPrecision;
        _settledPrecision();
        _saveViewport();
        if (gridOpts?.auto || before !== gridPrecision) redrawGrid();
        if (opts.cluster !== false && !picker) redrawMarkers(); // re-cluster for new zoom
        if (opts.onViewport) {
          const c = map.getCenter();
          opts.onViewport({
            zoom: map.getZoom(),
            center: { lat: c.lat, lon: c.lng },
            bbox: map.getBounds(),
            gridPrecision,
            geo: (prec) => encode(c.lat, c.lng, prec || 4),
          });
        }
      }, 250);
    }
    map.on('moveend zoomend', _onMoveEnd);
    // The constructor's own setView fires moveend BEFORE the handler above is
    // attached — fire one initial settle so consumers get their first
    // onViewport (URL sync, prefetch) without waiting for the user to pan.
    setTimeout(_onMoveEnd, 80);
    map.on('click', e => {
      if (picker) {
        picker.value = encode(e.latlng.lat, e.latlng.lng, picker.precision);
        _drawPicker();
        opts.picker.onChange?.(picker.value);
        return;
      }
      opts.onMapClick?.(e.latlng);
    });

    if (picker) setTimeout(() => { try { map.invalidateSize(); } catch {} _drawPicker(); }, 150);

    const view = {
      map,
      setItems(layerId, items) {
        itemsByLayer.set(layerId || 'items', Array.isArray(items) ? items : []);
        redraw();
      },
      redraw, redrawGrid, redrawMarkers,
      setGridVisible(on) { gridVisible = !!on; redrawGrid(); },
      gridVisible: () => gridVisible,
      gridPrecision: () => gridPrecision,
      // Precision the grid is actually rendered at right now (post-degradation).
      drawPrecision: () => lastDrawPrecision,
      // Geohash of a lat/lon at the CURRENTLY DRAWN precision — use this to pick
      // the cell under a click so it lines up with the visible grid, not a finer one.
      cellHashAt(lat, lon) { try { return encode(lat, lon, lastDrawPrecision); } catch { return ''; } },
      setLabels(on) { showLabels = !!on; redrawGrid(); },
      setLabelAll(on) { labelAll = !!on; redrawGrid(); },
      setMarkersVisible(on) { markersVisible = !!on; redrawMarkers(); },
      // setView('w3gv') | setView([lat,lon], z) | setView({lat,lon,zoom})
      setView(target, z) {
        try {
          if (typeof target === 'string' && isValid(target)) {
            const d = decode(target);
            map.setView([d.lat, d.lon], z || zoomForPrecision(target.length));
          } else if (Array.isArray(target)) {
            map.setView(target, z || map.getZoom());
          } else if (target && typeof target === 'object') {
            map.setView([target.lat, target.lon], target.zoom || z || map.getZoom());
          }
        } catch {}
      },
      fitItems(maxZoom = 14) {
        const all = [];
        for (const items of itemsByLayer.values()) for (const it of items) { const p = _latLonOf(it); if (p) all.push(p); }
        try {
          if (all.length === 1) map.setView(all[0], 12);
          else if (all.length > 1) map.fitBounds(all, { padding: [28, 28], maxZoom });
        } catch {}
      },
      getViewGeo(prec = 4) {
        try { const c = map.getCenter(); return encode(c.lat, c.lng, prec); } catch { return ''; }
      },
      highlight(txid) {
        try {
          markerLayer.eachLayer(m => {
            if (m._bcTxid === txid) { map.setView(m.getLatLng(), Math.max(map.getZoom(), 12)); m.openPopup(); }
          });
        } catch {}
      },
      // Like highlight but never moves the map — for list hover (plan §5.3): open
      // the marker's popup in place, or just pulse it if it's off-screen.
      // popup:false = pulse only: opening a popup can pan the map by itself.
      highlightOnly(id, { popup = true } = {}) {
        try {
          markerLayer.eachLayer(m => {
            if (m._bcTxid === id) {
              if (popup && map.getBounds().contains(m.getLatLng())) m.openPopup();
              const el = m.getElement && m.getElement();
              if (el && popup) { el.style.transition = 'transform .12s'; el.style.transform = 'scale(1.35)'; el.style.zIndex = 1000; }
              else if (el?.firstElementChild) { el.style.zIndex = 1000; el.firstElementChild.style.cssText += ';transition:transform .12s;transform-origin:0 40px;transform:scale(1.25)'; }
            }
          });
        } catch {}
      },
      unhighlight() {
        let pulsed = false;
        try {
          markerLayer.eachLayer(m => {
            const el = m.getElement && m.getElement();
            const inner = el?.firstElementChild;
            if (inner && inner.style.transform) { inner.style.transform = ''; el.style.zIndex = ''; pulsed = true; }
            else if (el && el.style.transform) { el.style.transform = ''; el.style.zIndex = ''; }
          });
          if (!pulsed) map.closePopup();
        } catch {}
      },
      pickedValue: () => picker ? picker.value : null,
      setPickerPrecision(p) {
        if (!picker) return;
        picker.precision = p;
        const c = picker.value ? decode(picker.value) : map.getCenter();
        picker.value = encode(c.lat, c.lon ?? c.lng, p);
        try { map.setView([c.lat, c.lon ?? c.lng], zoomForPrecision(p)); } catch {}
        _drawPicker();
        opts.picker.onChange?.(picker.value);
      },
      setPickerValue(hash) {
        if (!picker || !isValid(hash)) return;
        picker.value = String(hash).toLowerCase();
        picker.precision = picker.value.length;
        const d = decode(picker.value);
        try { map.setView([d.lat, d.lon], zoomForPrecision(picker.precision)); } catch {}
        _drawPicker();
      },
      invalidateSize() { try { map.invalidateSize(); } catch {} },
      destroy() {
        destroyed = true;
        clearTimeout(settleTimer);
        try { map.remove(); } catch {}
      },
    };
    return view;
  }

  /* ── mountMiniMap — one-marker static map for detail views ────────────────── */
  /**
   * Tiny embedded map for taskboard/social detail: one pin + an "open on the
   * big map" affordance. ~10 lines on the caller side (plan Phase 4).
   * @param {Element|string} el
   * @param {{geohash?, lat?, lon?, zoom?, item?, onOpen?()}} o
   */
  function mountMiniMap(el, o = {}) {
    const L = window.L;
    const node = typeof el === 'string' ? document.getElementById(el) : el;
    if (!L || !node) return null;
    let lat = o.lat, lon = o.lon, zoom = o.zoom;
    if ((!Number.isFinite(lat) || !Number.isFinite(lon)) && o.geohash && isValid(o.geohash)) {
      const d = decode(o.geohash);
      lat = d.lat; lon = d.lon;
      if (!zoom) zoom = Math.min(zoomForPrecision(String(o.geohash).length) + 1, 14);
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    node.style.position = node.style.position || 'relative';
    const map = L.map(node, {
      zoomControl: false, dragging: false, scrollWheelZoom: false,
      doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false,
      attributionControl: false,
    }).setView([lat, lon], zoom || 12);
    cartoTileLayer().addTo(map);
    const pin = o.item ? buildPin(o.item) : null;
    (pin ? L.marker([lat, lon], { icon: pin }) : L.marker([lat, lon])).addTo(map);
    if (o.onOpen) {
      const btn = document.createElement('button');
      btn.textContent = '🗺 Open map';
      btn.style.cssText = 'position:absolute;right:8px;bottom:8px;z-index:800;background:var(--c-bg2,#161b22);border:1px solid var(--c-border2,#30363d);color:var(--c-text,#e6edf3);border-radius:6px;padding:4px 10px;font-size:11px;font-weight:600;cursor:pointer;font-family:inherit;box-shadow:0 2px 6px rgba(0,0,0,.4)';
      btn.onclick = (e) => { e.stopPropagation(); o.onOpen(); };
      node.appendChild(btn);
      map.on('click', () => o.onOpen());
      node.style.cursor = 'pointer';
    }
    setTimeout(() => { try { map.invalidateSize(); } catch {} }, 120);
    return { map, destroy() { try { map.remove(); } catch {} } };
  }

  /* ── Public API ───────────────────────────────────────────────────────────── */
  window.BitClawMapCore = {
    GeoUtil,
    CATEGORY_ICONS,
    KIND_COLORS,
    WORKER_BASE,
    cartoTileLayer,
    drawFullGrid,
    buildPin,
    buildClusterPin,
    buildPopup,
    fetchMapSnapshot,
    searchMap,
    applyFilters,
    markerLatLon,
    stableUnit,
    themeColor,
    clusterItems,
    parseMapParams,
    resolveTimeToken,
    viewportToken,
    createMapView,
    mountMiniMap,
  };

  // Also keep the shared GeoUtil reference for legacy modules
  window.__BitClawGeoV2 = GeoUtil;
})();
