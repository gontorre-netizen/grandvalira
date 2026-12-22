'use strict';
/* global L, SkiGraph, matchStatus, dist, norm, DIF_LABEL, DIF_ORDER */

const STATUS_URL = 'https://grandvalira-resortsws.grandvaliraresorts.com/api/v1/map/trails-lifts?station=grandvalira';
const PAS_DE_LA_CASA = [42.5418, 1.7330];
const COLORS = { novice: '#2e9e44', easy: '#1f6fd1', intermediate: '#d7263d', advanced: '#111111', expert: '#111111', freeride: '#ff8c00' };
const POI_ICON = { wc: '🚻', food: '🍴', aid: '✚', saved: '★' };
const POI_LABEL = { wc: 'WC', food: 'Restauración', aid: 'Asistencia médica', saved: 'Mi punto' };
const STATUS_LABEL = { opened: 'Abierto', closed: 'Cerrado', partially_opened: 'Parcial', opening_foreseen: 'Apertura prevista', unknown: 'Sin datos' };
const SHORT_CLOSED = 300; // m
const DRAG_TYPES =new Set(['drag_lift', 't-bar', 'j-bar', 'platter', 'rope_tow', 'magic_carpet']);

const store = {
  get(k, def) { try { const v = localStorage.getItem('gv.' + k); return v === null ? def : JSON.parse(v); } catch { return def; } },
  set(k, v) { try { localStorage.setItem('gv.' + k, JSON.stringify(v)); } catch { /* lleno */ } }
};

const S = {
  graph: null, map: null,
  profile: store.get('profile', 'grupo'),
  compare: store.get('compare', true),
  avoidTK: store.get('avoidTK', false),
  useLive: store.get('useLive', true),
  useHours: store.get('useHours', true),
  overrides: store.get('overrides', {}),      // elementId -> 'opened' | 'closed'
  saved: store.get('saved', []),              // [{n, lat, lon}]
  ratings: store.get('ratings', {}),          // clave de pista -> 1..5 estrellas
  labels: new Map(),                          // elementId -> etiqueta de pista en el mapa
  statusCache: store.get('status', null),     // {time, data}
  status: new Map(),
  gps: null, gpsAcc: null, follow: false,
  manualOrigin: null,                         // [lat, lon]
  dest: null,                                 // {label, kind, ...}
  layers: {}, elLayers: new Map(),
  svcType: 'wc',
};

// ---------------------------------------------------------------- arranque
(async function init() {
  const data = await (await fetch('data/grandvalira.json')).json();
  S.graph = new SkiGraph(data);
  S.pois = data.pois.map((p, i) => ({ ...p, id: 'poi' + i }));
  nameToilets();
  document.getElementById('attrib').textContent = data.attribution + '. Datos del ' + data.generated + '.';
  initMap(data);
  if (S.statusCache) applyStatus(S.statusCache.data, S.statusCache.time);
  refreshStatus(false);
  setInterval(() => { if (document.visibilityState === 'visible') refreshStatus(false); }, 10 * 60 * 1000);
  initUI();
  startGPS();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})().catch(err => { console.error(err); toast('Error cargando datos: ' + err.message); });

// Los WC de OSM no suelen tener nombre: se describen por lo que tienen al lado
function nameToilets() {
  const marks = [];
  for (const l of S.graph.elements) if (l.kind === 'lift' && !DRAG_TYPES.has(l.t)) {
    marks.push({ n: 'base de ' + l.name, c: l.c[0] }, { n: 'llegada de ' + l.name, c: l.c[l.c.length - 1] });
  }
  for (const p of S.pois) if (p.t === 'food') marks.push({ n: p.n, c: [p.lat, p.lon] });
  for (const p of S.pois) {
    if (p.t !== 'wc' || (p.n && p.n !== 'WC')) continue;
    let best = null, bd = Infinity;
    for (const m of marks) { const d = dist([p.lat, p.lon], m.c); if (d < bd) { bd = d; best = m; } }
    p.n = best && bd < 400 ? `WC · ${bd < 80 ? 'junto a' : 'cerca de'} ${best.n}` : 'WC';
  }
}

// ---------------------------------------------------------------- mapa
function initMap(data) {
  const map = S.map = L.map('map', { zoomControl: false, preferCanvas: true, attributionControl: true, tap: true, maxZoom: 18 })
    .setView(PAS_DE_LA_CASA, 14);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, maxNativeZoom: 17, opacity: 0.55,
    attribution: '© OpenStreetMap · Grandvalira'
  }).addTo(map);

  const renderer = L.canvas({ padding: 0.3, tolerance: L.Browser.touch ? 16 : 8 }); // margen generoso para tocar con el dedo
  S.layers.areas = L.layerGroup().addTo(map);
  for (const a of data.areas) L.polygon(a.c, { renderer, stroke: false, fillColor: COLORS[a.d] || '#888', fillOpacity: 0.12, interactive: false }).addTo(S.layers.areas);

  S.layers.pistes = L.layerGroup().addTo(map);
  S.layers.lifts = L.layerGroup().addTo(map);
  for (const el of S.graph.elements) {
    let line;
    if (el.kind === 'piste') {
      line = L.polyline(el.c, { renderer, weight: 4, color: COLORS[el.dif] || '#888' });
      line.addTo(S.layers.pistes);
      if (el.name && el.len > 250) {
        const mid = el.c[Math.floor(el.c.length / 2)];
        const tt = L.tooltip({ permanent: true, direction: 'center', className: 'piste-label', interactive: true })
          .setLatLng(mid).setContent(pisteLabel(el)).addTo(S.layers.pistes);
        tappable(tt, el);
        S.labels.set(el.id, tt);
      }
    } else {
      L.polyline(el.c, { renderer, weight: 6, color: '#fff', opacity: 0.9, interactive: false }).addTo(S.layers.lifts);
      line = L.polyline(el.c, { renderer, weight: 3, color: '#3b2a6e' }).addTo(S.layers.lifts);
      const top = el.c[el.c.length - 1];
      L.circleMarker(top, { renderer, radius: 4, color: '#3b2a6e', fillColor: '#fff', fillOpacity: 1, weight: 2, interactive: false }).addTo(S.layers.lifts);
      tappable(L.tooltip({ permanent: true, direction: 'center', className: 'lift-label', interactive: true })
        .setLatLng(el.c[Math.floor(el.c.length / 2)]).setContent(esc(shortLift(el.name))).addTo(S.layers.lifts), el);
    }
    line.on('click', ev => { L.DomEvent.stop(ev); elementPopup(el, ev.latlng); });
    S.elLayers.set(el.id, line);
  }

  S.layers.pois = L.layerGroup().addTo(map);
  for (const p of S.pois) poiMarker(p).addTo(S.layers.pois);
  S.layers.saved = L.layerGroup().addTo(map);
  renderSaved();
  S.layers.route = L.layerGroup().addTo(map);
  S.layers.me = L.layerGroup().addTo(map);

  const onZoom = () => {
    const z = map.getZoom(), c = map.getContainer().classList;
    c.toggle('hide-lift-labels', z < 15);
    c.toggle('hide-piste-labels', z < 16);
    c.toggle('hide-pois', z < 14);
  };
  map.on('zoomend', onZoom); onZoom();
  map.on('dragstart', () => setFollow(false));
  map.on('contextmenu', ev => pointPopup(ev.latlng));
}

// Los nombres del mapa también se pueden tocar
function tappable(tt, el) {
  const node = tt.getElement();
  if (node) L.DomEvent.on(node, 'click', ev => { L.DomEvent.stop(ev); elementPopup(el, tt.getLatLng()); });
}

// Todos los tramos que forman la misma pista/remonte (una pista suele estar partida en varios tramos)
function groupOf(el) {
  const s = S.status.get(el.id);
  if (s) return S.graph.elements.filter(e => e.kind === el.kind && S.status.get(e.id)?.title === s.title && S.status.get(e.id)?.sector === s.sector);
  if (el.name) return S.graph.elements.filter(e => e.kind === el.kind && e.name === el.name);
  return [el];
}
function setManual(el, value) {
  for (const e of groupOf(el)) { if (value) S.overrides[e.id] = value; else delete S.overrides[e.id]; }
  store.set('overrides', S.overrides);
  S.map.closePopup(); restyle(); recompute(); renderStatusList();
  toast(value ? `${el.name || 'Pista'}: marcado ${value === 'closed' ? 'CERRADO' : 'ABIERTO'} a mano` : `${el.name || 'Pista'}: vuelve al estado oficial`);
}

// ---------------------------------------------------------------- estrellas
// La nota es de la pista entera (por nombre), no del tramo. Las pistas sin nombre se puntúan por tramo.
function rateKey(el) { return el.name ? 'n:' + norm(el.name) : el.id; }
function ratingOf(el) { return el.kind === 'piste' ? (S.ratings[rateKey(el)] || 0) : 0; }
function starsHtml(n) { return n ? `<span class="stars" role="img" aria-label="${n} de 5 estrellas">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>` : ''; }
function pisteLabel(el) {
  const n = ratingOf(el);
  return `<span style="color:${COLORS[el.dif]}">${esc(el.name)}</span>${n ? `<span class="lab-stars">★${n}</span>` : ''}`;
}
function setRating(el, n) {
  const k = rateKey(el);
  if (n) S.ratings[k] = n; else delete S.ratings[k];
  store.set('ratings', S.ratings);
  for (const e of S.graph.elements) if (e.kind === 'piste' && rateKey(e) === k && S.labels.has(e.id)) S.labels.get(e.id).setContent(pisteLabel(e));
  if (S.dest) recompute(); else renderFavs();
  search(document.getElementById('search').value);
}
function rateButtons(el) {
  const n = ratingOf(el);
  return [1, 2, 3, 4, 5].map(i => `<button data-star="${i}" class="${i <= n ? 'on' : ''}" aria-label="${i} ${i > 1 ? 'estrellas' : 'estrella'}" aria-pressed="${i === n}">★</button>`).join('');
}
function bindStars(box, el) {
  box.innerHTML = rateButtons(el);
  box.querySelectorAll('button').forEach(b => b.addEventListener('click', ev => {
    ev.stopPropagation();
    const n = +b.dataset.star;
    setRating(el, n === ratingOf(el) ? 0 : n); // tocar la misma estrella quita la nota
    bindStars(box, el);
  }));
}
// Tramo por el que empieza una pista: el que no es continuación de otro (si hay varios, el más largo)
function headOf(els) {
  const heads = els.filter(e => !els.some(o => o !== e && o.nd[o.nd.length - 1] === e.nd[0]));
  return (heads.length ? heads : els).reduce((a, b) => (b.len > a.len ? b : a));
}
function renderFavs() {
  const box = document.getElementById('favBox');
  if (S.dest || document.getElementById('search').value.trim()) { box.innerHTML = ''; return; }
  const groups = new Map();
  for (const el of S.graph.elements) if (ratingOf(el)) { const k = rateKey(el); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(el); }
  box.innerHTML = '<h3>Pistas puntuadas</h3>' + (groups.size ? '' : '<p class="muted">Aún no hay ninguna. Toca una pista en el mapa y ponle de 1 a 5 estrellas.</p>');
  [...groups.values()].map(headOf)
    .sort((a, b) => ratingOf(b) - ratingOf(a) || (a.name || '').localeCompare(b.name || ''))
    .forEach(el => {
      const label = el.name || 'pista ' + DIF_LABEL[el.dif];
      box.appendChild(item(el.dif, '', el.name || 'Pista sin nombre', starsHtml(ratingOf(el)) + (el.sec ? ' · ' + esc(el.sec) : ''), statusBadge(el), () => goTo({ kind: 'piste', el, label })));
    });
}

function poiMarker(p) {
  const m = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: `<div class="poi-icon ${p.t}">${POI_ICON[p.t]}</div>`, iconSize: [26, 26] }) });
  m.on('click', () => {
    const html = `<div class="popup-title">${POI_ICON[p.t]} ${esc(p.n)}</div><div class="muted">${POI_LABEL[p.t]}</div>
      <div class="popup-actions"><button data-a="go">Ir aquí</button>${p.t === 'saved' ? '<button class="light" data-a="del">Borrar</button>' : ''}</div>`;
    const pop = L.popup().setLatLng([p.lat, p.lon]).setContent(html).openOn(S.map);
    bindPopup(pop, {
      go: () => { S.map.closePopup(); goTo({ kind: 'poi', poi: p, label: p.n }); },
      del: () => { S.saved = S.saved.filter(s => !(s.lat === p.lat && s.lon === p.lon)); store.set('saved', S.saved); renderSaved(); S.map.closePopup(); }
    });
  });
  return m;
}

function renderSaved() {
  S.layers.saved.clearLayers();
  S.saved.forEach((s, i) => poiMarker({ t: 'saved', n: s.n, lat: s.lat, lon: s.lon, id: 'saved' + i }).addTo(S.layers.saved));
  const box = document.getElementById('savedList');
  box.innerHTML = S.saved.length ? '' : '<p class="muted">Aún no has guardado ningún punto.</p>';
  S.saved.forEach(s => box.appendChild(item('saved', '★', s.n, '', '', () => goTo({ kind: 'poi', poi: { t: 'saved', ...s }, label: s.n }))));
}

function elementPopup(el, latlng) {
  const st = effStatus(el);
  const sub = el.kind === 'lift'
    ? `${el.info.label}${el.h ? ` · ${el.h[0]}–${el.h[1]}` : ''}`
    : `Tramo de pista ${DIF_LABEL[el.dif] || ''}${el.len ? ' · ' + fmtLen(el.len) : ''}${el.difOfficial ? `<br>En el plano oficial la pista es ${DIF_LABEL[el.difOfficial]}` : ''}`;
  const html = `<div class="popup-title">${esc(el.name || 'Pista sin nombre')}</div><div class="muted">${sub}</div>
    <div style="margin-top:4px">${statusBadge(el)}</div>
    ${el.kind === 'piste' ? '<div class="rate" role="group" aria-label="Puntuar la pista"></div>' : ''}
    <div class="popup-actions">
      <button data-a="go">Ir aquí</button>
      <button class="light" data-a="from">Salir desde aquí</button>
      ${isClosed(el) ? '<button class="mark-open" data-a="toggle">Marcar ABIERTO</button>' : '<button class="mark-closed" data-a="toggle">Marcar CERRADO</button>'}
      ${S.overrides[el.id] ? '<button class="light" data-a="reset">Volver al estado oficial</button>' : ''}
    </div>`;
  const pop = L.popup().setLatLng(latlng).setContent(html).openOn(S.map);
  bindPopup(pop, {
    go: () => { S.map.closePopup(); goTo({ kind: el.kind, el, label: el.name || 'pista ' + DIF_LABEL[el.dif] }); },
    from: () => { S.map.closePopup(); setManualOrigin([latlng.lat, latlng.lng]); },
    toggle: () => setManual(el, isClosed(el) ? 'opened' : 'closed'),
    reset: () => setManual(el, null),
  });
  const rate = pop.getElement() && pop.getElement().querySelector('.rate');
  if (rate) bindStars(rate, el);
}

function pointPopup(latlng) {
  const html = `<div class="popup-title">Este punto</div>
    <div class="popup-actions"><button data-a="go">Ir aquí</button><button class="light" data-a="from">Salir desde aquí</button><button class="light" data-a="save">Guardar punto</button></div>`;
  const pop = L.popup().setLatLng(latlng).setContent(html).openOn(S.map);
  const pos = [latlng.lat, latlng.lng];
  bindPopup(pop, {
    go: () => { S.map.closePopup(); goTo({ kind: 'poi', poi: { t: 'saved', n: 'Punto del mapa', lat: pos[0], lon: pos[1] }, label: 'punto del mapa' }); },
    from: () => { S.map.closePopup(); setManualOrigin(pos); },
    save: () => {
      const n = prompt('Nombre del punto (p. ej. Coche, Hotel, Quedada):', 'Mi punto');
      if (!n) return;
      S.saved.push({ n, lat: +pos[0].toFixed(5), lon: +pos[1].toFixed(5) }); store.set('saved', S.saved); renderSaved(); S.map.closePopup();
    }
  });
}

function bindPopup(pop, actions) {
  const el = pop.getElement(); if (!el) return;
  el.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', ev => { ev.stopPropagation(); actions[b.dataset.a] && actions[b.dataset.a](); }));
}

// ---------------------------------------------------------------- estado
async function refreshStatus(manual) {
  if (!navigator.onLine) { if (manual) toast('Sin conexión: se usa el último estado guardado'); return; }
  if (!manual && S.statusCache && Date.now() - S.statusCache.time < 5 * 60 * 1000) return;
  setStatusChip('Actualizando…');
  try {
    const r = await fetch(STATUS_URL, { headers: { 'Accept-Language': 'es' }, cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    if (!data.lifts || !data.slopes) throw new Error('formato inesperado');
    S.statusCache = { time: Date.now(), data };
    store.set('status', S.statusCache);
    applyStatus(data, S.statusCache.time);
    if (manual) toast('Estado actualizado');
  } catch (e) {
    console.warn(e);
    if (manual) toast('No se pudo actualizar el estado (' + e.message + ')');
    updateStatusChip();
  }
}

function applyStatus(data, time) {
  S.status = matchStatus(S.graph.elements, data);
  S.statusApi = data; S.statusTime = time;
  restyle(); updateStatusChip(); renderStatusList(); recompute();
}

function effStatus(el) {
  if (S.overrides[el.id]) return S.overrides[el.id];
  if (!S.useLive) return 'unknown';
  const s = S.status.get(el.id);
  return s ? s.status : 'unknown';
}
function statusBadge(el) {
  const st = effStatus(el), man = S.overrides[el.id] ? ' manual' : '';
  if (!S.useLive && !man) return '';
  return `<span class="badge ${st}${man}">${STATUS_LABEL[st] || st}${man ? ' (a mano)' : ''}</span>`;
}

function updateStatusChip() {
  const dot = document.getElementById('statusDot');
  if (!S.statusTime) { dot.className = 'dot unknown'; setStatusChip('Estado: sin datos · tocar para actualizar'); return; }
  const lifts = S.statusApi.lifts, open = lifts.filter(l => l.current_status === 'opened').length;
  const age = (Date.now() - S.statusTime) / 60000;
  dot.className = 'dot ' + (age < 30 ? 'ok' : 'old');
  setStatusChip(`${open}/${lifts.length} remontes abiertos · ${fmtClock(S.statusTime)}`);
  document.getElementById('statusAge').textContent = 'Datos de ' + fmtAge(S.statusTime);
}
function setStatusChip(t) { document.getElementById('statusText').textContent = t; }

function restyle() {
  for (const el of S.graph.elements) {
    const line = S.elLayers.get(el.id); if (!line) continue;
    const st = effStatus(el), closed = st === 'closed' || st === 'opening_foreseen';
    if (el.kind === 'piste') line.setStyle({ opacity: closed ? 0.25 : 0.95, dashArray: closed ? '4 6' : null });
    else line.setStyle({ color: closed ? '#9a9a9a' : '#3b2a6e', dashArray: closed ? '6 6' : null, opacity: 1 });
  }
}

function renderStatusList() {
  const box = document.getElementById('statusList'), q = norm(document.getElementById('statusSearch').value);
  if (!S.statusApi) { box.innerHTML = '<p class="muted">Sin datos de estado todavía. Conéctate y pulsa «Actualizar ahora».</p>'; return; }
  const rows = [];
  const add = (it, kind) => {
    if (q && !norm(it.title + ' ' + it.sector).includes(q)) return;
    rows.push({ it, kind });
  };
  S.statusApi.lifts.forEach(it => add(it, 'lift')); S.statusApi.slopes.forEach(it => add(it, 'piste'));
  const order = { 'El Pas de la Casa': 0, 'Grau Roig': 1, 'Soldeu': 2, 'El Tarter': 3, 'Canillo': 4, 'Encamp': 5, 'Peretol': 6 };
  rows.sort((a, b) => (order[a.it.sector] ?? 9) - (order[b.it.sector] ?? 9) || (a.kind === 'lift' ? 0 : 1) - (b.kind === 'lift' ? 0 : 1) || a.it.title.localeCompare(b.it.title));
  box.innerHTML = '';
  let sec = null;
  for (const { it, kind } of rows) {
    if (it.sector !== sec) { sec = it.sector; const h = document.createElement('h3'); h.textContent = sec || 'Otros'; box.appendChild(h); }
    const els = S.graph.elements.filter(e => S.status.get(e.id)?.title === it.title && S.status.get(e.id)?.sector === it.sector);
    const ic = kind === 'lift' ? 'lift' : (els[0]?.dif || 'walk');
    const man = els.length ? S.overrides[els[0].id] : null;
    const st = man || it.current_status;
    const badge = `<span class="badge ${st}${man ? ' manual' : ''}">${STATUS_LABEL[st] || st}${man ? ' (a mano)' : ''}</span>`;
    let actions = '';
    if (els.length) {
      const closedNow = st === 'closed' || st === 'opening_foreseen';
      actions = closedNow ? '<button class="act mark-open" data-a="open">Abrir</button>' : '<button class="act mark-closed" data-a="close">Cerrar</button>';
      if (man) actions += '<button class="act reset" data-a="reset">Oficial</button>';
    }
    const r = item(ic, kind === 'lift' ? '⇧' : '', it.title, (kind === 'lift' ? 'Remonte' : 'Pista') + (els.length ? (ratingOf(els[0]) ? ' ' + starsHtml(ratingOf(els[0])) : ' · tocar para verlo en el mapa') : ''), badge + actions,
      els.length ? () => {
        collapseSheet();
        S.map.fitBounds(L.latLngBounds(els.flatMap(e => e.c)), { padding: [40, 40], maxZoom: 16, animate: false });
        const main = els.reduce((a, b) => (b.len > a.len ? b : a));
        elementPopup(main, L.latLng(main.c[Math.floor(main.c.length / 2)]));
      } : null);
    if (!els.length) r.querySelector('.t2').textContent += ' · no localizada en el mapa';
    r.querySelectorAll('button.act').forEach(b => b.addEventListener('click', ev => {
      ev.stopPropagation();
      setManual(els[0], b.dataset.a === 'open' ? 'opened' : b.dataset.a === 'close' ? 'closed' : null);
    }));
    box.appendChild(r);
  }
}

// ---------------------------------------------------------------- GPS y origen
function startGPS() {
  if (!navigator.geolocation) { setWhere('Este navegador no da la posición GPS. Mantén pulsado el mapa para elegir punto de salida.'); return; }
  navigator.geolocation.watchPosition(p => {
    S.gps = [p.coords.latitude, p.coords.longitude]; S.gpsAcc = p.coords.accuracy;
    drawMe();
    if (S.follow) S.map.setView(S.gps, Math.max(S.map.getZoom(), 15));
    if (!S.manualOrigin) { updateWhere(); throttledRecompute(); }
  }, err => {
    setWhere(err.code === 1 ? 'Permiso de ubicación denegado. Actívalo o mantén pulsado el mapa para elegir punto de salida.' : 'Sin señal GPS todavía…');
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
}

let lastRecompute = 0, lastRecomputePos = null;
function throttledRecompute() {
  const now = Date.now();
  if (now - lastRecompute < 15000 && lastRecomputePos && dist(lastRecomputePos, S.gps) < 40) return;
  lastRecompute = now; lastRecomputePos = S.gps; recompute();
}

function drawMe() {
  S.layers.me.clearLayers();
  if (S.gps) {
    if (S.gpsAcc && S.gpsAcc > 15) L.circle(S.gps, { radius: S.gpsAcc, color: '#1673c9', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(S.layers.me);
    L.marker(S.gps, { icon: L.divIcon({ className: '', html: '<div class="me-icon"></div>', iconSize: [20, 20] }), interactive: false, zIndexOffset: 1000 }).addTo(S.layers.me);
  }
  if (S.manualOrigin) L.marker(S.manualOrigin, { icon: L.divIcon({ className: '', html: '<div class="origin-icon"></div>', iconSize: [18, 18] }), interactive: false, zIndexOffset: 900 }).addTo(S.layers.me);
}

function originPos() { return S.manualOrigin || S.gps; }

function setManualOrigin(pos) {
  S.manualOrigin = pos; drawMe(); updateWhere(); recompute(); renderFromLine();
  toast('Punto de salida fijado. Pulsa «Usar GPS» para volver a tu posición.');
}

function updateWhere() {
  const pos = originPos();
  renderFromLine();
  if (!pos) return;
  const loc = S.graph.locate(pos);
  if (!loc) { setWhere('Fuera del dominio esquiable'); return; }
  const who = S.manualOrigin ? 'Salida' : 'Estás';
  let txt;
  if (!loc.el || loc.d > 150) txt = `${who} fuera de pistas (a ${fmtLen(loc.d)} de la más cercana)`;
  else if (loc.el.kind === 'lift') txt = loc.atLiftBottom ? `${who} en la base de <b>${esc(loc.el.name)}</b>` : loc.atLiftTop ? `${who} en la llegada de <b>${esc(loc.el.name)}</b>` : `${who} en el remonte <b>${esc(loc.el.name)}</b>`;
  else txt = `${who} en ${loc.el.name ? 'la pista <b>' + esc(loc.el.name) + '</b>' : 'una pista'} (${DIF_LABEL[loc.el.dif]})`;
  if (!S.manualOrigin && S.gpsAcc > 60) txt += ` · GPS ±${Math.round(S.gpsAcc)} m`;
  setWhere(txt);
}
function setWhere(html) { document.getElementById('whereami').innerHTML = html; }

function renderFromLine() {
  const el = document.getElementById('fromLine');
  el.innerHTML = S.manualOrigin
    ? 'Desde: punto elegido en el mapa <button id="useGps">Usar GPS</button>'
    : (S.gps ? 'Desde: tu posición GPS' : 'Desde: (esperando GPS… o mantén pulsado el mapa)');
  const b = document.getElementById('useGps');
  if (b) b.onclick = () => { S.manualOrigin = null; drawMe(); updateWhere(); recompute(); };
}

function setFollow(on) {
  S.follow = on;
  document.getElementById('btnLocate').classList.toggle('following', on);
}

// ---------------------------------------------------------------- rutas
function allowedFn(profile, ignoreStatus, here) {
  const maxDif = profile === 'expertos' ? 4 : 2;
  return e => {
    if (!e.el) return true;
    // la pista o remonte donde ya estás siempre se puede terminar
    const isHere = here && (e.el === here || (here.kind === 'piste' && here.name && e.el.kind === 'piste' && e.el.name === here.name));
    if (isHere) return true;
    if (!ignoreStatus) {
      const st = effStatus(e.el);
      // Los tramos de pista cerrados muy cortos (llegadas a la base, zonas de debutantes) se permiten con penalización y aviso
      if ((st === 'closed' || st === 'opening_foreseen') && !(e.kind === 'piste' && e.el.len < SHORT_CLOSED && !S.overrides[e.el.id])) return false;
    }
    if (e.kind === 'lift') return !(S.avoidTK && DRAG_TYPES.has(e.el.t));
    return (DIF_ORDER[e.el.dif] ?? 1) <= maxDif;
  };
}

function isClosed(el) { const st = effStatus(el); return st === 'closed' || st === 'opening_foreseen'; }
function extraCost(e) { return e.el && e.kind === 'piste' && isClosed(e.el) ? e.t * 4 + 20 : 0; }

function targetsFor(dest) {
  const g = S.graph, t = new Map();
  if (dest.kind === 'lift') t.set(dest.el.bottom, 0);
  else if (dest.kind === 'piste') { t.set(dest.el.nd[0], 0); }
  else {
    const p = [dest.poi.lat, dest.poi.lon];
    for (const n of g.nodesNear(p, 250)) t.set(n, dist(p, g.coord.get(n)) / 1.1 + 20);
    if (!t.size) for (const n of g.nodesNear(p, 800)) t.set(n, dist(p, g.coord.get(n)) / 1.1 + 20);
  }
  return t;
}

function computeRoute(dest, profile, ignoreStatus = false) {
  const pos = originPos(); if (!pos) return null;
  const loc = S.graph.locate(pos); if (!loc) return null;
  const res = S.graph.run(loc.starts, { allowed: allowedFn(profile, ignoreStatus, loc.el),startTime: S.useHours ? new Date() : null, extra: extraCost }, targetsFor(dest));
  if (res.target === null) return { none: true, loc };
  const edges = S.graph.pathTo(res, res.target);
  const steps = S.graph.steps(edges);
  const startT = loc.starts.find(s => s.node === (edges[0]?.from ?? res.target))?.t || 0;
  return { loc, edges, steps, total: res.total, startT, endNode: res.target };
}

function goTo(dest) {
  S.dest = dest;
  showTab('go'); expandSheet();
  document.getElementById('search').value = '';
  document.getElementById('searchResults').innerHTML = '';
  recompute(true);
}

function recompute(fit) {
  S.layers.route && S.layers.route.clearLayers();
  const box = document.getElementById('routeBox');
  renderFavs();
  if (!S.dest) { box.innerHTML = ''; return; }
  const dest = S.dest;
  if (!originPos()) { box.innerHTML = '<div class="warnbox">Esperando tu posición GPS. También puedes mantener pulsado el mapa y elegir «Salir desde aquí».</div>'; return; }
  const r = computeRoute(dest, S.profile);
  let html = '';
  if (!r || r.none) {
    const alt = computeRoute(dest, S.profile, true);
    html = `<div class="route-head"><span class="dest">→ ${esc(dest.label)}</span></div><div class="warnbox">No hay ruta posible con ${S.profile === 'grupo' ? 'pistas hasta rojas' : 'tu nivel'} y los remontes abiertos ahora mismo.`;
    if (alt && !alt.none) {
      const blk = [...new Set(alt.steps.filter(s => s.el && ['closed', 'opening_foreseen'].includes(effStatus(s.el))).map(s => s.el.name || 'pista ' + DIF_LABEL[s.el.dif]))];
      html += ` Si todo estuviera abierto se tardaría unos ${fmtMin(alt.total)}${blk.length ? ', pero está cerrado: <b>' + blk.map(esc).join(', ') + '</b>' : ''}.`;
    }
    if (S.profile === 'grupo') { const ex = computeRoute(dest, 'expertos'); if (ex && !ex.none) html += ` Por negras sí hay ruta (${fmtMin(ex.total)}).`; }
    html += '</div><div class="row" style="margin-top:8px"><button class="btn light" id="clearRoute">Quitar destino</button></div>';
    box.innerHTML = html; bindClear(); drawDest(dest); return;
  }
  drawRoute(r, '#0b3d6b', false);
  drawDest(dest);
  html += `<div class="route-head"><span class="dest">→ ${esc(dest.label)}</span><span class="total">${fmtMin(r.total)}</span></div>`;
  html += '<ul class="steps">' + stepsHtml(r, dest) + '</ul>';

  if (S.profile === 'grupo' && S.compare) {
    const ex = computeRoute(dest, 'expertos');
    if (ex && !ex.none && ex.total < r.total - 90 && ex.steps.some(s => s.kind === 'piste' && DIF_ORDER[s.el.dif] >= 3)) {
      drawRoute(ex, '#5a3e9b', true);
      html += `<div class="alt"><b>Los que bajan negras</b> pueden ir por otro camino: <b>${fmtMin(ex.total)}</b> (${fmtMin(r.total - ex.total)} menos). Os reunís en <b>${esc(dest.label)}</b>.
        <ul class="steps">${stepsHtml(ex, dest)}</ul></div>`;
    }
  }
  const warn = r.steps.filter(s => s.el && effStatus(s.el) === 'partially_opened');
  const unknown = r.steps.filter(s => s.el && s.el.kind === 'lift' && effStatus(s.el) === 'unknown');
  const shortClosed = [...new Set(r.steps.filter(s => s.kind === 'piste' && isClosed(s.el) && s.el !== r.loc.el).map(s => s.el.name || 'tramo ' + DIF_LABEL[s.el.dif]))];
  if (shortClosed.length) html += `<div class="warnbox">La ruta pasa por un tramo corto que figura cerrado: <b>${shortClosed.map(esc).join(', ')}</b> (suele ser una zona de debutantes o la llegada a la base). Comprueba sobre el terreno que se puede pasar.</div>`;
  if (warn.length) html += `<div class="warnbox">Ojo: ${warn.map(s => esc(s.el.name)).join(', ')} ${warn.length > 1 ? 'están' : 'está'} parcialmente abierta${warn.length > 1 ? 's' : ''}.</div>`;
  if (S.useLive && unknown.length) html += `<div class="warnbox">Sin estado oficial para: ${unknown.map(s => esc(s.el.name)).join(', ')}.</div>`;
  if (!S.statusTime && S.useLive) html += '<div class="warnbox">Aún no hay estado de pistas: la ruta supone que todo está abierto.</div>';
  html += '<div class="row" style="margin-top:10px"><button class="btn light" id="clearRoute">Quitar destino</button></div>';
  box.innerHTML = html; bindClear();
  if (fit) {
    const pts = [originPos(), ...r.edges.map(e => S.graph.coord.get(e.to))];
    S.map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [30, 70], paddingBottomRight: [30, window.innerHeight * 0.6] , maxZoom: 16 });
  }
}

function bindClear() {
  const b = document.getElementById('clearRoute');
  if (b) b.onclick = () => { S.dest = null; recompute(); };
}

function stepsHtml(r, dest) {
  const out = [];
  if (r.loc && !r.loc.el) {
    const first = r.edges.length ? r.edges[0].from : r.endNode;
    out.push(`<li><span class="ic walk">⋯</span><span class="txt">A pie hasta la pista<small>${fmtLen(dist(originPos(), S.graph.coord.get(first)))}</small></span></li>`);
  }
  for (const s of r.steps) {
    if (s.kind === 'lift') {
      const el = s.el;
      const ride = Math.round((s.edges[0].ride || 0) / 60);
      out.push(`<li><span class="ic lift">${s.down ? '⇩' : '⇧'}</span><span class="txt">${s.down ? 'Baja' : 'Sube'} en <b>${esc(el.name)}</b> ${statusBadge(el)}<small>${el.info.label} · ~${Math.max(1, ride)} min de trayecto${el.h ? ' · cierra ' + el.h[1] : ''}</small></span></li>`);
    } else if (s.kind === 'piste') {
      const el = s.el;
      out.push(`<li><span class="ic ${el.dif}"></span><span class="txt">Baja por <b>${el.name ? esc(el.name) : 'pista ' + DIF_LABEL[el.dif]}</b>${el.name ? ' (' + DIF_LABEL[el.dif] + ')' : ''} ${starsHtml(ratingOf(el))}<small>${fmtLen(s.len)} · ~${fmtMin(s.t)}</small></span></li>`);
    } else {
      out.push(`<li><span class="ic walk">⋯</span><span class="txt">Enlace / a pie<small>${fmtLen(s.len)}</small></span></li>`);
    }
  }
  if (dest.kind === 'poi') {
    const d = dist(S.graph.coord.get(r.endNode), [dest.poi.lat, dest.poi.lon]);
    out.push(`<li><span class="ic ${dest.poi.t}">${POI_ICON[dest.poi.t]}</span><span class="txt">Llegas a <b>${esc(dest.poi.n)}</b><small>${d > 30 ? 'a ' + fmtLen(d) + ' de la pista' : 'junto a la pista'}</small></span></li>`);
  } else if (dest.kind === 'lift') {
    out.push(`<li><span class="ic lift">●</span><span class="txt">Llegas a la base de <b>${esc(dest.el.name)}</b></span></li>`);
  }
  if (!out.length) out.push('<li><span class="txt">Ya estás aquí.</span></li>');
  return out.join('');
}

function drawRoute(r, color, dashed) {
  const g = S.graph, pts = [];
  const o = originPos(); if (o) pts.push(o);
  for (const e of r.edges) {
    if (e.kind === 'lift') { const c = e.down ? [...e.el.c].reverse() : e.el.c; pts.push(...c); }
    else { if (!pts.length) pts.push(g.coord.get(e.from)); pts.push(g.coord.get(e.to)); }
  }
  if (!r.edges.length) pts.push(g.coord.get(r.endNode));
  L.polyline(pts, { color: '#fff', weight: dashed ? 8 : 11, opacity: 0.9, interactive: false }).addTo(S.layers.route);
  L.polyline(pts, { color, weight: dashed ? 5 : 7, opacity: 0.95, dashArray: dashed ? '10 8' : null, interactive: false }).addTo(S.layers.route);
}

function drawDest(dest) {
  let p;
  if (dest.kind === 'lift') p = S.graph.coord.get(dest.el.bottom);
  else if (dest.kind === 'piste') p = dest.el.c[0];
  else p = [dest.poi.lat, dest.poi.lon];
  L.marker(p, { icon: L.divIcon({ className: '', html: '<div class="dest-icon">🏁</div>', iconSize: [28, 28], iconAnchor: [6, 26] }), interactive: false }).addTo(S.layers.route);
}

// ---------------------------------------------------------------- servicios cercanos
function renderServices() {
  const box = document.getElementById('svcList');
  const pos = originPos();
  const list = S.pois.filter(p => p.t === S.svcType);
  let rows;
  if (pos) {
    const loc = S.graph.locate(pos);
    const res = loc ? S.graph.run(loc.starts, { allowed: allowedFn(S.profile, false, loc.el), startTime: S.useHours ? new Date() : null, extra: extraCost, maxT: 4 * 3600 }) : null;
    rows = list.map(p => {
      let best = Infinity;
      if (res) for (const n of S.graph.nodesNear([p.lat, p.lon], 250)) {
        const t = res.dist.get(n); if (t === undefined) continue;
        best = Math.min(best, t + dist([p.lat, p.lon], S.graph.coord.get(n)) / 1.1 + 20);
      }
      return { p, t: best, d: dist(pos, [p.lat, p.lon]) };
    }).sort((a, b) => a.t - b.t || a.d - b.d);
  } else rows = list.map(p => ({ p, t: Infinity, d: 0 }));
  box.innerHTML = pos ? '' : '<p class="muted">Sin posición: se listan sin ordenar.</p>';
  for (const { p, t, d } of rows) {
    box.appendChild(item(p.t, POI_ICON[p.t], p.n, pos ? `a ${fmtLen(d)} en línea recta` : '', isFinite(t) ? fmtMin(t) : (pos ? 'sin ruta' : ''),
      () => goTo({ kind: 'poi', poi: p, label: p.n })));
  }
}

// ---------------------------------------------------------------- búsqueda
function search(q) {
  const box = document.getElementById('searchResults');
  renderFavs();
  q = norm(q);
  if (!q) { box.innerHTML = ''; return; }
  const res = [];
  const seenLift = new Set(), seenPiste = new Set();
  for (const el of S.graph.elements) {
    const name = el.name; if (!name) continue;
    if (!norm(name + ' ' + (el.on || '') + ' ' + (el.sec || '')).includes(q)) continue;
    if (el.kind === 'lift') { if (seenLift.has(name)) continue; seenLift.add(name); res.push({ score: norm(name).startsWith(q) ? 0 : 1, kind: 'lift', el }); }
    else {
      // de los tramos con el mismo nombre nos quedamos con el que empieza más arriba
      const key = norm(name) + '|' + el.dif; if (seenPiste.has(key)) continue; seenPiste.add(key);
      const head = S.graph.elements.filter(e => e.kind === 'piste' && e.name === name && e.dif === el.dif)
        .find(e => !S.graph.elements.some(o => o !== e && o.kind === 'piste' && o.name === name && o.nd[o.nd.length - 1] === e.nd[0])) || el;
      res.push({ score: (norm(name).startsWith(q) ? 0 : 1) + 0.5, kind: 'piste', el: head });
    }
  }
  for (const p of [...S.pois, ...S.saved.map(s => ({ t: 'saved', ...s }))]) if (norm(p.n).includes(q)) res.push({ score: norm(p.n).startsWith(q) ? 0.2 : 1.2, kind: 'poi', p });
  res.sort((a, b) => a.score - b.score);
  box.innerHTML = '';
  for (const r of res.slice(0, 30)) {
    if (r.kind === 'lift') box.appendChild(item('lift', '⇧', r.el.name, r.el.info.label, `<span class="badge ${effStatus(r.el)}">${STATUS_LABEL[effStatus(r.el)]}</span>`, () => goTo({ kind: 'lift', el: r.el, label: r.el.name })));
    else if (r.kind === 'piste') box.appendChild(item(r.el.dif, '', r.el.name, 'Pista ' + DIF_LABEL[r.el.dif] + (r.el.sec ? ' · ' + r.el.sec : '') + ' ' + starsHtml(ratingOf(r.el)), `<span class="badge ${effStatus(r.el)}">${STATUS_LABEL[effStatus(r.el)]}</span>`, () => goTo({ kind: 'piste', el: r.el, label: r.el.name })));
    else box.appendChild(item(r.p.t, POI_ICON[r.p.t], r.p.n, POI_LABEL[r.p.t], '', () => goTo({ kind: 'poi', poi: r.p, label: r.p.n })));
  }
  if (!res.length) box.innerHTML = '<p class="muted">Nada encontrado.</p>';
}

// ---------------------------------------------------------------- UI
function initUI() {
  document.getElementById('handle').onclick = () => document.getElementById('sheet').classList.contains('collapsed') ? expandSheet() : collapseSheet();
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => { showTab(b.dataset.tab); expandSheet(); });
  document.getElementById('statusChip').onclick = () => refreshStatus(true);
  document.getElementById('btnRefresh').onclick = () => refreshStatus(true);
  document.getElementById('profileChip').onclick = () => { setProfile(S.profile === 'grupo' ? 'expertos' : 'grupo'); toast(S.profile === 'grupo' ? 'Rutas por verdes, azules y rojas' : 'Rutas incluyendo negras'); };
  document.getElementById('btnLocate').onclick = () => {
    if (!S.gps) { toast('Todavía no hay posición GPS'); return; }
    setFollow(!S.follow); if (S.follow) S.map.setView(S.gps, Math.max(S.map.getZoom(), 15));
  };
  const s = document.getElementById('search');
  s.addEventListener('input', () => search(s.value));
  s.addEventListener('focus', expandSheet);
  document.getElementById('statusSearch').addEventListener('input', renderStatusList);
  document.querySelectorAll('#svcFilter button').forEach(b => b.onclick = () => {
    document.querySelectorAll('#svcFilter button').forEach(x => x.classList.toggle('active', x === b));
    S.svcType = b.dataset.t; renderServices();
  });
  document.querySelectorAll('input[name=profile]').forEach(r => { r.checked = r.value === S.profile; r.onchange = () => setProfile(r.value); });
  const bindOpt = (id, key) => { const c = document.getElementById(id); c.checked = S[key]; c.onchange = () => { S[key] = c.checked; store.set(key, c.checked); restyle(); recompute(); }; };
  bindOpt('optCompare', 'compare'); bindOpt('optAvoidTK', 'avoidTK'); bindOpt('optLive', 'useLive'); bindOpt('optHours', 'useHours');
  setProfile(S.profile);
  renderFromLine(); renderStatusList(); updateStatusChip();
  window.addEventListener('online', () => refreshStatus(false));
  setInterval(updateStatusChip, 60000);
}

function setProfile(p) {
  S.profile = p; store.set('profile', p);
  document.getElementById('profileChip').textContent = p === 'grupo' ? 'Grupo · hasta rojas' : 'Expertos · con negras';
  document.querySelectorAll('input[name=profile]').forEach(r => r.checked = r.value === p);
  recompute();
  if (currentTab() === 'services') renderServices();
}

function currentTab() { return document.querySelector('#tabs button.active').dataset.tab; }
function showTab(t) {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  document.querySelectorAll('.tab').forEach(d => d.classList.toggle('hidden', d.id !== 'tab-' + t));
  if (t === 'services') renderServices();
  if (t === 'status') renderStatusList();
  if (t === 'go') renderFavs();
}
function expandSheet() { document.getElementById('sheet').classList.remove('collapsed'); document.body.classList.add('sheet-open'); }
function collapseSheet() { document.getElementById('sheet').classList.add('collapsed'); document.body.classList.remove('sheet-open'); }

function item(ic, icText, t1, t2, right, onclick) {
  const d = document.createElement('div');
  d.className = 'item';
  d.innerHTML = `<span class="ic ${ic}">${icText}</span><div class="main"><div class="t1">${esc(t1)}</div><div class="t2">${t2 || ''}</div></div><div class="right">${right || ''}</div>`;
  if (onclick) d.onclick = onclick; else d.style.cursor = 'default';
  return d;
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
}

// ---------------------------------------------------------------- formatos
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtMin(sec) { const m = Math.max(1, Math.round(sec / 60)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' min'; }
function fmtLen(m) { return m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(1).replace('.', ',') + ' km'; }
function fmtClock(t) { return new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }); }
function fmtAge(t) {
  const m = Math.round((Date.now() - t) / 60000);
  const d = new Date(t), today = new Date().toDateString() === d.toDateString();
  return (today ? 'hoy ' : d.toLocaleDateString('es-ES') + ' ') + fmtClock(t) + (m < 120 ? ` (hace ${m} min)` : '');
}
function shortLift(n) { return n.replace(/^(TSD\d?|TSF\d?|TC\d*|TK\d?|TLC|Tap[ií]s)\s+/i, (m) => m.trim() + ' '); }
