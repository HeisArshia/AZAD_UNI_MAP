/* ============================================================
   map3d-style.js  -  stylized "toy city" 3D map
   Replaces init3DMap() from app.js. Load it AFTER app.js.

   - No satellite photo: flat colors drawn from university_buildings.geojson
   - Stepped (fake pitched) orange roofs
   - Trees scattered inside green areas (seeded, so always identical)
   - Fake drop shadows (ground polygons) + MapLibre sun lighting
   - Turf.js is OPTIONAL: with it roofs are accurate ridges,
     without it roofs fall back to a simple shrink-to-center shape.
   ============================================================ */
(() => {
  'use strict';

  /* ---------- settings: tweak freely ---------- */
  const CFG = {
    center: [57.077542, 30.242867],   // [lng, lat]
    sunBearing: 220,                  // direction the light comes FROM (220 = south-west)
    shadowRatio: 0.7,                 // shadow length = height * ratio
    shadowOpacity: 0.22,
    maxWallHeight: 18,                // several OSM heights are "30" placeholders, so cap them
    defaultWallHeight: 9,
    levelHeight: 3.5,
    treeSpacing: 9,                   // meters between trees (smaller = denser forest)
    maxTrees: 2500,
    roofSteps: 4,                     // more steps = smoother roof slope (slower to build)
    sky: ['#9fd0f0', '#eaf5fc'],
    pal: {
      desert: '#dccfae',
      campus: '#d3d6c9',
      grass: '#8fc45e',
      plaza: '#f0e8d2',
      parking: '#6f747b',
      water: '#7cc6e6',
      roadCasing: '#ece5d0',
      road: '#5b5f66',
      path: '#f6f1e1',
      walls: ['#f7f2e8', '#efe7d4', '#f3ece0'],
      roofs: ['#e07b39', '#d96a2b', '#e88c4c'],
      mosqueRoof: '#2fa39a',
      trunk: '#7b4f2e',
      leaves: ['#4aa83a', '#5bb544', '#3f9a37', '#6cbf4a']
    }
  };

  /* ---------- geometry helpers (meters <-> degrees) ---------- */
  const LAT0 = CFG.center[1], LNG0 = CFG.center[0];
  const KLAT = 111320;
  const KLNG = 111320 * Math.cos(LAT0 * Math.PI / 180);

  const polysOf = g => !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const isPoly = f => f.geometry && (f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon');
  const isLine = f => f.geometry && (f.geometry.type === 'LineString' || f.geometry.type === 'MultiLineString');

  function ringArea(r) {
    let a = 0;
    const [ox, oy] = r[0];
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const xi = (r[i][0] - ox) * KLNG, yi = (r[i][1] - oy) * KLAT;
      const xj = (r[j][0] - ox) * KLNG, yj = (r[j][1] - oy) * KLAT;
      a += xj * yi - xi * yj;
    }
    return Math.abs(a / 2);
  }
  function ringPerimeter(r) {
    let p = 0;
    for (let i = 1; i < r.length; i++) {
      p += Math.hypot((r[i][0] - r[i - 1][0]) * KLNG, (r[i][1] - r[i - 1][1]) * KLAT);
    }
    return p;
  }
  const ringBBox = r => {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    r.forEach(([x, y]) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; });
    return { x0, y0, x1, y1 };
  };
  const ringCenter = r => {
    let x = 0, y = 0;
    const n = r.length - 1 || 1;
    for (let i = 0; i < n; i++) { x += r[i][0]; y += r[i][1]; }
    return [x / n, y / n];
  };
  function inRing(x, y, r) {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  const inPoly = (x, y, poly) => inRing(x, y, poly[0]) && !poly.slice(1).some(h => inRing(x, y, h));

  function disc(lng, lat, r, n = 8) {
    const ring = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * Math.PI;
      ring.push([lng + Math.cos(a) * r / KLNG, lat + Math.sin(a) * r / KLAT]);
    }
    ring.push(ring[0]);
    return [ring];
  }

  function hull(pts) {
    pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [];
    for (const p of pts) {
      while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
      lo.push(p);
    }
    const up = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop();
      up.push(p);
    }
    up.pop(); lo.pop();
    const h = lo.concat(up);
    h.push(h[0]);
    return h;
  }

  // shadows fall AWAY from the sun
  const SB = ((CFG.sunBearing + 180) % 360) * Math.PI / 180;
  const SE = Math.sin(SB), SN = Math.cos(SB);
  function shadowOf(ring, h) {
    const len = h * CFG.shadowRatio;
    const dx = SE * len / KLNG, dy = SN * len / KLAT;
    const pts = [];
    ring.forEach(p => { pts.push(p, [p[0] + dx, p[1] + dy]); });
    return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [hull(pts)] } };
  }

  const mulberry32 = a => () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };

  // shrink a footprint inward by d meters (for stepped roofs)
  function insetPoly(outer, d, r) {
    if (window.turf && turf.buffer) {
      try {
        const b = turf.buffer(
          { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [outer] } },
          -d, { units: 'meters' }
        );
        if (b && b.geometry && b.geometry.coordinates && b.geometry.coordinates.length) return b.geometry;
        return null;
      } catch (e) { return null; }
    }
    const k = 1 - d / r;
    if (k <= 0.05) return null;
    const [cx, cy] = ringCenter(outer);
    return { type: 'Polygon', coordinates: [outer.map(p => [cx + (p[0] - cx) * k, cy + (p[1] - cy) * k])] };
  }

  /* ---------- road classes ---------- */
  const ROAD_W = { major: 9, minor: 6, aisle: 3.5, path: 2.2 };
  function roadClass(p) {
    const h = p.highway;
    if (['trunk', 'trunk_link', 'primary', 'secondary', 'tertiary', 'tertiary_link'].includes(h)) return 'major';
    if (h === 'service') return p.service === 'parking_aisle' ? 'aisle' : 'minor';
    if (['residential', 'unclassified', 'living_street'].includes(h)) return 'minor';
    if (['footway', 'pedestrian', 'steps', 'path', 'cycleway'].includes(h)) return 'path';
    return null; // construction, crossings, etc.
  }
  // line width in pixels that equals "m" real meters at every zoom (base-2 exponential)
  const lw = m => ['interpolate', ['exponential', 2], ['zoom'], 12, m * 0.0019, 21, m * 15.5];

  const fc = features => ({ type: 'FeatureCollection', features });

  /* ---------- build everything from the geojson ---------- */
  function buildScene(data) {
    const P = CFG.pal;
    const feats = Array.isArray(data.features) ? data.features : [];
    const pr = f => f.properties || {};

    const GREEN_LEISURE = ['park', 'garden', 'nature_reserve'];
    const GREEN_LANDUSE = ['grass', 'forest', 'meadow', 'recreation_ground'];
    const GREEN_NATURAL = ['wood', 'scrub', 'grassland'];
    const BLDG_AMENITY = ['college', 'library', 'place_of_worship', 'restaurant'];

    const ground = [], green = [], plaza = [], water = [], bldgs = [], roads = [];

    feats.forEach(f => {
      const p = pr(f);
      if (isPoly(f)) {
        if (p.amenity === 'university') { ground.push(f); return; }
        if (p.building || BLDG_AMENITY.includes(p.amenity)) { bldgs.push(f); return; }
        if (p.highway === 'pedestrian') { plaza.push(f); return; }
        if (p.natural === 'water' || p.landuse === 'basin' || p.water) { water.push(f); return; }
        if (GREEN_LEISURE.includes(p.leisure) || GREEN_LANDUSE.includes(p.landuse) || GREEN_NATURAL.includes(p.natural)) {
          green.push(f);
        }
      } else if (isLine(f) && p.highway) {
        const cls = roadClass(p);
        if (cls) roads.push({ type: 'Feature', properties: { cls }, geometry: f.geometry });
      }
    });

    // parking lots come from your own data.js (poly is [lat,lng])
    const parking = [];
    if (typeof DATA !== 'undefined' && Array.isArray(DATA)) {
      DATA.forEach(it => {
        if (it.cat === 'parking' && Array.isArray(it.poly) && it.poly.length > 2) {
          const ring = it.poly.map(([la, ln]) => [ln, la]);
          parking.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } });
        }
      });
    }

    /* ----- buildings: walls + stepped roofs + shadows ----- */
    const walls = [], roofs = [], shadows = [], blockers = [];
    let bi = 0;
    bldgs.forEach(f => {
      const p = pr(f);
      polysOf(f.geometry).forEach(poly => {
        const outer = poly[0];
        if (!outer || outer.length < 4) return;
        const A = ringArea(outer);
        if (A < 4) return;
        const Pm = ringPerimeter(outer) || 1;

        let h = parseFloat(p.height);
        if (!(h > 0)) {
          const lv = parseFloat(p['building:levels']);
          h = lv > 0 ? lv * CFG.levelHeight : CFG.defaultWallHeight;
        }
        h = Math.min(h, CFG.maxWallHeight);
        if (A < 120) h = Math.min(h, 5);

        const idx = bi++;
        const wallColor = P.walls[idx % P.walls.length];
        const isMosque = p.building === 'mosque';
        const roofColor = isMosque ? P.mosqueRoof : P.roofs[idx % P.roofs.length];

        walls.push({ type: 'Feature', properties: { base: 0, height: h, color: wallColor }, geometry: { type: 'Polygon', coordinates: poly } });

        // roof slab over the whole footprint
        const slab = 0.45;
        roofs.push({ type: 'Feature', properties: { base: h, height: h + slab, color: roofColor }, geometry: { type: 'Polygon', coordinates: [outer] } });

        // stepped tiers that shrink toward the ridge
        let rise = 0;
        if (p['roof:shape'] !== 'flat') {
          const r = Math.max(0.8, 1.2 * A / Pm);          // rough "half width" of the building
          const N = A < 60 ? 2 : CFG.roofSteps;
          const maxInset = r * 0.85;
          rise = Math.min(4.5, Math.max(0.9, r * 0.55));
          for (let i = 1; i <= N; i++) {
            const g = insetPoly(outer, maxInset * i / N, r);
            if (!g) { rise = rise * (i - 1) / N; break; }
            roofs.push({
              type: 'Feature',
              properties: { base: h + slab + rise * (i - 1) / N, height: h + slab + rise * i / N, color: roofColor },
              geometry: g
            });
          }
        }

        shadows.push(shadowOf(outer, h + slab + rise * 0.6));
        blockers.push({ ...ringBBox(outer), poly });
      });
    });

    /* ----- road segments in meters (so trees keep off the paths) ----- */
    const segs = [];
    roads.forEach(rf => {
      const c = ROAD_W[rf.properties.cls] / 2 + 1.2;
      const lines = rf.geometry.type === 'LineString' ? [rf.geometry.coordinates] : rf.geometry.coordinates;
      lines.forEach(ln => {
        for (let i = 1; i < ln.length; i++) {
          const x1 = (ln[i - 1][0] - LNG0) * KLNG, y1 = (ln[i - 1][1] - LAT0) * KLAT;
          const x2 = (ln[i][0] - LNG0) * KLNG, y2 = (ln[i][1] - LAT0) * KLAT;
          segs.push({ x1, y1, x2, y2, c, x0: Math.min(x1, x2) - c, x3: Math.max(x1, x2) + c, y0: Math.min(y1, y2) - c, y3: Math.max(y1, y2) + c });
        }
      });
    });
    const distSeg = (px, py, s) => {
      const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l2 = dx * dx + dy * dy;
      let t = l2 ? ((px - s.x1) * dx + (py - s.y1) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(px - (s.x1 + t * dx), py - (s.y1 + t * dy));
    };
    const blocked = (lng, lat) => {
      for (const b of blockers) {
        if (lng < b.x0 || lng > b.x1 || lat < b.y0 || lat > b.y1) continue;
        if (inPoly(lng, lat, b.poly)) return true;
      }
      const mx = (lng - LNG0) * KLNG, my = (lat - LAT0) * KLAT;
      for (const s of segs) {
        if (mx < s.x0 || mx > s.x3 || my < s.y0 || my > s.y3) continue;
        if (distSeg(mx, my, s) < s.c) return true;
      }
      return false;
    };

    /* ----- trees ----- */
    const rng = mulberry32(7);
    const treeParts = [];
    const taken = new Set();
    let treeCount = 0;
    const plant = (lng, lat) => {
      if (treeCount >= CFG.maxTrees) return;
      const key = Math.round(lng * KLNG / 3) + ':' + Math.round(lat * KLAT / 3);
      if (taken.has(key)) return;
      taken.add(key);
      treeCount++;

      const rr = 2 + rng() * 1.3;
      const th = 4 + rng() * 2.5;
      const leaf = P.leaves[(rng() * P.leaves.length) | 0];
      const trunkH = 1.7, lowTop = trunkH + th * 0.55;
      const add = (poly, base, height, color) =>
        treeParts.push({ type: 'Feature', properties: { base, height, color }, geometry: { type: 'Polygon', coordinates: poly } });

      add(disc(lng, lat, 0.3, 6), 0, trunkH, P.trunk);
      add(disc(lng, lat, rr, 9), trunkH - 0.1, lowTop, leaf);
      add(disc(lng, lat, rr * 0.62, 9), lowTop, trunkH + th, leaf);

      const dx = SE * th * CFG.shadowRatio / KLNG, dy = SN * th * CFG.shadowRatio / KLAT;
      const ring = disc(lng, lat, rr, 8)[0];
      const pts = [];
      ring.forEach(q => { pts.push(q, [q[0] + dx, q[1] + dy]); });
      shadows.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [hull(pts)] } });
    };

    green.forEach(f => polysOf(f.geometry).forEach(poly => {
      const outer = poly[0];
      const A = ringArea(outer);
      if (A < 25) return;
      if (A < 160) {                       // small flower bed: one tree in the middle
        const [cx, cy] = ringCenter(outer);
        if (inPoly(cx, cy, poly) && !blocked(cx, cy)) plant(cx, cy);
        return;
      }
      const bb = ringBBox(outer);
      const sx = CFG.treeSpacing / KLNG, sy = CFG.treeSpacing / KLAT;
      for (let y = bb.y0; y <= bb.y1; y += sy) {
        for (let x = bb.x0; x <= bb.x1; x += sx) {
          const px = x + (rng() - 0.5) * sx * 0.7, py = y + (rng() - 0.5) * sy * 0.7;
          if (inPoly(px, py, poly) && !blocked(px, py)) plant(px, py);
        }
      }
    }));

    /* ----- add sources ----- */
    const src = (id, features) => map3d.addSource(id, { type: 'geojson', data: fc(features) });
    src('s-ground', ground);
    src('s-green', green);
    src('s-water', water);
    src('s-plaza', plaza);
    src('s-parking', parking);
    src('s-roads', roads);
    src('s-shadows', shadows);
    src('s-walls', walls);
    src('s-roofs', roofs);
    src('s-trees', treeParts);

    /* ----- add layers (order = drawing order) ----- */
    const fill = (id, s, color) => map3d.addLayer({ id, type: 'fill', source: s, paint: { 'fill-color': color, 'fill-antialias': true } });
    const road = (id, cls, color, m) => map3d.addLayer({
      id, type: 'line', source: 's-roads', filter: ['==', ['get', 'cls'], cls],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': lw(m) }
    });
    const extr = (id, s) => map3d.addLayer({
      id, type: 'fill-extrusion', source: s,
      paint: {
        'fill-extrusion-color': ['get', 'color'],
        'fill-extrusion-base': ['get', 'base'],
        'fill-extrusion-height': ['get', 'height'],
        'fill-extrusion-opacity': 1,
        'fill-extrusion-vertical-gradient': true
      }
    });

    fill('l-ground', 's-ground', P.campus);
    fill('l-green', 's-green', P.grass);
    fill('l-water', 's-water', P.water);
    fill('l-plaza', 's-plaza', P.plaza);
    fill('l-parking', 's-parking', P.parking);

    // road casings first (light edge), then asphalt on top
    road('c-major', 'major', P.roadCasing, ROAD_W.major + 1.6);
    road('c-minor', 'minor', P.roadCasing, ROAD_W.minor + 1.4);
    road('r-major', 'major', P.road, ROAD_W.major);
    road('r-minor', 'minor', P.road, ROAD_W.minor);
    road('r-aisle', 'aisle', '#7a7f87', ROAD_W.aisle);
    road('r-path', 'path', P.path, ROAD_W.path);

    map3d.addLayer({
      id: 'l-shadows', type: 'fill', source: 's-shadows',
      paint: { 'fill-color': '#1a2330', 'fill-opacity': CFG.shadowOpacity, 'fill-antialias': true }
    });

    extr('x-trees', 's-trees');
    extr('x-walls', 's-walls');
    extr('x-roofs', 's-roofs');

    if (typeof sync3DPins === 'function') sync3DPins();
  }

  /* ---------- the replacement init3DMap ---------- */
  function init3DMap() {
    if (!window.maplibregl) {
      toast('کتابخانه‌ی MapLibre بارگذاری نشد.');
      return;
    }

    const box = document.getElementById('map3d');
    // the canvas is transparent above the horizon, so this gradient becomes the sky
    box.style.background = 'linear-gradient(180deg,' + CFG.sky[0] + ',' + CFG.sky[1] + ' 55%)';

    const opts = {
      container: 'map3d',
      style: {
        version: 8,
        light: { anchor: 'map', position: [1.5, CFG.sunBearing, 48], color: '#fff3dc', intensity: 0.42 },
        sources: {},
        layers: [{ id: 'bg', type: 'background', paint: { 'background-color': CFG.pal.desert } }]
      },
      center: CFG.center,
      zoom: 16.3,
      pitch: 58,
      bearing: -20,
      minZoom: 14,
      maxZoom: 20.5,
      maxPitch: 75,
      antialias: true
    };

    // keep the camera near the campus (uses BOUNDS from bounds.js if present)
    if (typeof BOUNDS !== 'undefined' && BOUNDS.length > 2) {
      const lats = BOUNDS.map(b => b[0]), lngs = BOUNDS.map(b => b[1]), pad = 0.006;
      opts.maxBounds = [[Math.min(...lngs) - pad, Math.min(...lats) - pad], [Math.max(...lngs) + pad, Math.max(...lats) + pad]];
    }

    map3d = new maplibregl.Map(opts);
    map3d.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    map3d.dragPan.enable();
    map3d.on('moveend', sync3DPins);
    map3d.on('zoomend', sync3DPins);

    map3d.on('load', async () => {
      sync3DPins();
      try {
        const res = await fetch('university_buildings.geojson');
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        buildScene(data);
      } catch (err) {
        console.error('Could not build 3D scene:', err);
        toast('داده‌ی ساختمان‌ها بارگذاری نشد.');
      }
    });
  }

  window.init3DMap = init3DMap;
})();
