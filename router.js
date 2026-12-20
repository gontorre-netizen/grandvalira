// Grafo de la estacion y calculo de rutas (sin dependencias).
// Pistas: aristas en el sentido del dibujo de OSM (cuesta abajo).
// Remontes: de la estacion inferior a la superior (las telecabinas tambien bajan).
'use strict';

const M_LAT = 111320, M_LON = 111320 * Math.cos(42.55 * Math.PI / 180);
function dist(a, b) { const dy = (a[0] - b[0]) * M_LAT, dx = (a[1] - b[1]) * M_LON; return Math.sqrt(dx * dx + dy * dy); }

function norm(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

const DIF_ORDER = { novice: 0, easy: 1, intermediate: 2, advanced: 3, expert: 4, freeride: 4 };
const DIF_LABEL = { novice: 'verde', easy: 'azul', intermediate: 'roja', advanced: 'negra', expert: 'negra', freeride: 'freeride' };
const PISTE_SPEED = { novice: 4, easy: 5, intermediate: 5.5, advanced: 4.5, expert: 4, freeride: 3.5 }; // m/s medios con paradas
const WALK_SPEED = 1.3;

function liftInfo(l) {
  const name = (l.on || l.n || '').toUpperCase();
  let speed = 3, wait = 120, label = 'Telesquí';
  switch (l.t) {
    case 'gondola': case 'cable_car': speed = 5.5; wait = 180; label = 'Telecabina'; break;
    case 'chair_lift': case 'mixed_lift':
      if (name.startsWith('TSF')) { speed = 2.2; label = 'Telesilla'; } else { speed = 5; label = 'Telesilla desembragable'; }
      wait = 180; break;
    case 'rope_tow': speed = 2.5; wait = 60; label = 'Cinta / remonte de cuerda'; break;
    case 'magic_carpet': speed = 0.7; wait = 60; label = 'Cinta transportadora'; break;
    default: speed = 3; wait = 120; label = 'Telesquí';
  }
  return { speed, wait, label };
}

class SkiGraph {
  constructor(data) {
    this.data = data;
    this.coord = new Map();      // nodeId -> [lat, lon]
    this.adj = new Map();        // nodeId -> [edges]
    this.elements = [];          // pistes y remontes con metadatos
    this.build();
  }

  addEdge(from, to, e) {
    if (from === to) return;
    if (!this.adj.has(from)) this.adj.set(from, []);
    e.from = from; e.to = to;
    this.adj.get(from).push(e);
  }

  build() {
    const d = this.data;
    for (const p of d.pistes) {
      p.kind = 'piste';
      p.id = 'p' + p.i;
      p.name = p.n || p.on || null;
      p.len = 0;
      p.nd.forEach((n, i) => { this.coord.set(n, p.c[i]); if (i) p.len += dist(p.c[i - 1], p.c[i]); });
      // Dificultad: la de OSM, que va por tramos (p. ej. el final de una negra puede ser azul).
      // El plano oficial da una sola dificultad por pista; se usa si OSM no tiene y se muestra si difiere.
      p.dif = p.d || p.od || 'easy';
      p.difOfficial = (p.od && p.on && norm(p.on) === norm(p.n) && p.od !== p.dif) ? p.od : null;
      this.elements.push(p);
    }
    for (const l of d.lifts) {
      l.kind = 'lift';
      l.id = 'l' + l.i;
      l.name = l.n || l.on || 'Remonte';
      l.info = liftInfo(l);
      l.len = 0;
      l.nd.forEach((n, i) => { this.coord.set(n, l.c[i]); if (i) l.len += dist(l.c[i - 1], l.c[i]); });
      l.bottom = l.nd[0]; l.top = l.nd[l.nd.length - 1];
      this.elements.push(l);
    }
    this.byId = new Map(this.elements.map(e => [e.id, e]));

    // Aristas de pistas
    for (const p of d.pistes) {
      const v = PISTE_SPEED[p.dif] || 5;
      for (let i = 1; i < p.nd.length; i++) {
        const len = dist(p.c[i - 1], p.c[i]);
        this.addEdge(p.nd[i - 1], p.nd[i], { kind: 'piste', el: p, len, t: len / v });
        if (p.bi || p.k === 'connection') this.addEdge(p.nd[i], p.nd[i - 1], { kind: 'piste', el: p, len, t: len / v });
      }
    }
    // Aristas de remontes
    for (const l of d.lifts) {
      const ride = l.dur ? parseFloat(l.dur) * 60 : l.len / l.info.speed;
      this.addEdge(l.bottom, l.top, { kind: 'lift', el: l, len: l.len, t: ride + l.info.wait, ride });
      if (l.t === 'gondola' || l.t === 'cable_car') {
        this.addEdge(l.top, l.bottom, { kind: 'lift', el: l, len: l.len, t: ride + 120, ride, down: true });
      }
    }

    // Indice espacial de nodos
    this.grid = new Map();
    const G = 50;
    this.cellOf = (c) => [Math.floor(c[0] * M_LAT / G), Math.floor(c[1] * M_LON / G)];
    const owner = new Map(); // nodeId -> Set(elementId)
    for (const el of this.elements) for (const n of el.nd) {
      if (!owner.has(n)) owner.set(n, new Set());
      owner.get(n).add(el.id);
    }
    this.owner = owner;
    for (const [n, c] of this.coord) {
      const [y, x] = this.cellOf(c); const k = y + '_' + x;
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(n);
    }

    // Conexiones entre elementos que no comparten nodo
    const walk = (a, b, el) => { const len = dist(this.coord.get(a), this.coord.get(b)); this.addEdge(a, b, { kind: 'walk', el, len, t: len / WALK_SPEED + 15 }); };
    const nearOther = (n, r, ownId, filter) => this.nodesNear(this.coord.get(n), r)
      .filter(m => m !== n && !owner.get(m).has(ownId) && (!filter || filter(m)));
    const isPisteNode = m => [...owner.get(m)].some(id => id[0] === 'p');
    const liftBottoms = new Set(d.lifts.map(l => l.bottom));
    const liftTops = new Set(d.lifts.map(l => l.top));

    for (const p of d.pistes) {
      const first = p.nd[0], last = p.nd[p.nd.length - 1];
      // final de pista -> otras pistas cercanas y bases de remonte
      for (const m of nearOther(last, 35, p.id, isPisteNode)) walk(last, m, null);
      for (const m of nearOther(last, 70, p.id, m => liftBottoms.has(m))) walk(last, m, null);
      // otras pistas -> inicio de pista
      for (const m of nearOther(first, 35, p.id, isPisteNode)) walk(m, first, null);
    }
    for (const l of d.lifts) {
      // llegada del remonte -> pistas y otros remontes cercanos
      for (const m of nearOther(l.top, 80, l.id, m => isPisteNode(m) || liftBottoms.has(m))) walk(l.top, m, null);
      // pistas que pasan junto a la base -> base del remonte
      for (const m of nearOther(l.bottom, 75, l.id, isPisteNode)) walk(m, l.bottom, null);
      // desde la base del remonte se puede salir esquiando por pistas que empiezan alli
      for (const m of nearOther(l.bottom, 40, l.id, isPisteNode)) walk(l.bottom, m, null);
      // bases de remontes contiguas (p. ej. en el pueblo)
      for (const m of nearOther(l.bottom, 60, l.id, m => liftBottoms.has(m))) walk(l.bottom, m, null);
      if (l.t === 'gondola' || l.t === 'cable_car') {
        // para bajar en telecabina: llegar a su estacion superior desde pistas o desde otro remonte
        for (const m of nearOther(l.top, 80, l.id, m => isPisteNode(m) || liftBottoms.has(m) || liftTops.has(m))) walk(m, l.top, null);
        // al bajar, enlazar con otras pistas/remontes junto a la estacion inferior
        for (const m of nearOther(l.bottom, 80, l.id, m => liftTops.has(m) || liftBottoms.has(m))) walk(l.bottom, m, null);
      }
    }
  }

  nodesNear(c, r) {
    const G = 50, [y, x] = this.cellOf(c), s = Math.ceil(r / G), out = [];
    for (let dy = -s; dy <= s; dy++) for (let dx = -s; dx <= s; dx++) {
      const a = this.grid.get((y + dy) + '_' + (x + dx));
      if (a) for (const n of a) if (dist(c, this.coord.get(n)) <= r) out.push(n);
    }
    return out;
  }

  // Situa una posicion GPS en el grafo.
  locate(pos) {
    let best = null;
    for (const el of this.elements) {
      for (let i = 1; i < el.c.length; i++) {
        const r = projectOnSegment(pos, el.c[i - 1], el.c[i]);
        if (!best || r.d < best.d) best = { el, i, d: r.d, t: r.t, point: r.p };
      }
    }
    if (!best) return null;
    const el = best.el;
    if (best.d > 150) {
      // Lejos de pistas y remontes: caminar al nodo mas cercano
      const near = this.nodesNear(pos, 600).sort((a, b) => dist(pos, this.coord.get(a)) - dist(pos, this.coord.get(b)));
      if (!near.length) return null;
      const d0 = dist(pos, this.coord.get(near[0]));
      // a pie hasta cualquier punto de pista o remonte cercano (hasta 250 m mas lejos que el mas proximo)
      const starts = near.filter(n => dist(pos, this.coord.get(n)) <= d0 + 250).map(n => ({ node: n, t: dist(pos, this.coord.get(n)) / WALK_SPEED * 1.5 }));
      return { el: null, d: d0, starts };
    }
    if (el.kind === 'lift') {
      const db = dist(pos, this.coord.get(el.bottom)), dt = dist(pos, this.coord.get(el.top));
      if (db < 45) return { el, d: best.d, atLiftBottom: true, starts: [{ node: el.bottom, t: 0 }] };
      if (dt < 45) return { el, d: best.d, atLiftTop: true, starts: [{ node: el.top, t: 0 }] };
      // Montado en el remonte: se sale por arriba (o por abajo si es telecabina bajando, no lo sabemos)
      const rem = el.len * (1 - (best.i - 1 + best.t) / (el.c.length - 1));
      return { el, d: best.d, onLift: true, starts: [{ node: el.top, t: rem / el.info.speed }] };
    }
    // En pista: seguimos cuesta abajo hasta el siguiente nodo; el nodo anterior tambien vale (por si estamos parados en un cruce)
    const next = el.nd[best.i], prev = el.nd[best.i - 1];
    const dn = dist(best.point, this.coord.get(next));
    const starts = [{ node: next, t: dn / (PISTE_SPEED[el.dif] || 5) }];
    if (dist(pos, this.coord.get(prev)) < 30) starts.push({ node: prev, t: 0 });
    return { el, d: best.d, starts };
  }

  // Dijkstra. opts: {allowed(edge), maxT, startTime (Date)}. targets: Map(node -> extra segundos) opcional
  run(starts, opts = {}, targets = null) {
    const distT = new Map(), prev = new Map(), heap = new MinHeap();
    for (const s of starts) { if (!distT.has(s.node) || s.t < distT.get(s.node)) { distT.set(s.node, s.t); heap.push(s.t, s.node); } }
    let bestTarget = null, bestTotal = Infinity;
    const allowed = opts.allowed || (() => true);
    const t0 = opts.startTime ? opts.startTime.getHours() * 3600 + opts.startTime.getMinutes() * 60 : null;
    while (heap.size) {
      const [t, n] = heap.pop();
      if (t > distT.get(n)) continue;
      if (t >= bestTotal) break;
      if (targets && targets.has(n)) {
        const tot = t + targets.get(n);
        if (tot < bestTotal) { bestTotal = tot; bestTarget = n; }
      }
      if (opts.maxT && t > opts.maxT) break;
      const es = this.adj.get(n); if (!es) continue;
      for (const e of es) {
        if (!allowed(e)) continue;
        if (e.kind === 'lift' && t0 !== null && e.el.h) {
          const close = hm(e.el.h[1]);
          if (close !== null && t0 + t > close) continue; // llegariamos con el remonte ya cerrado
        }
        const nt = t + e.t + (opts.extra ? opts.extra(e) : 0);
        if (!distT.has(e.to) || nt < distT.get(e.to)) { distT.set(e.to, nt); prev.set(e.to, e); heap.push(nt, e.to); }
      }
    }
    return { dist: distT, prev, target: bestTarget, total: bestTotal };
  }

  pathTo(res, node) {
    const edges = [];
    let n = node;
    while (res.prev.has(n)) { const e = res.prev.get(n); edges.push(e); n = e.from; }
    return edges.reverse();
  }

  // Agrupa aristas en pasos legibles
  steps(edges) {
    const out = [];
    for (const e of edges) {
      const last = out[out.length - 1];
      if (e.kind === 'walk') {
        if (last && last.kind === 'walk') { last.len += e.len; last.t += e.t; last.edges.push(e); }
        else out.push({ kind: 'walk', len: e.len, t: e.t, edges: [e] });
        continue;
      }
      if (last && last.el === e.el && last.kind === e.kind) { last.len += e.len; last.t += e.t; last.edges.push(e); continue; }
      // Tramos de pista sin nombre consecutivos se fusionan
      if (last && e.kind === 'piste' && last.kind === 'piste' && !e.el.name && !last.el.name && e.el.dif === last.el.dif) { last.len += e.len; last.t += e.t; last.edges.push(e); continue; }
      out.push({ kind: e.kind, el: e.el, len: e.len, t: e.t, down: e.down, edges: [e] });
    }
    // Los pasos a pie muy cortos se absorben
    const res = [];
    for (const s of out) {
      if (s.kind === 'walk' && s.len < 80) { const l = res[res.length - 1]; if (l) { l.t += s.t; l.edges.push(...s.edges); continue; } }
      const l = res[res.length - 1];
      if (l && l.kind === 'piste' && s.kind === 'piste' && l.el.name && l.el.name === s.el.name) { l.len += s.len; l.t += s.t; l.edges.push(...s.edges); continue; }
      res.push(s);
    }
    return res;
  }
}

function hm(s) { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? (+m[1]) * 3600 + (+m[2]) * 60 : null; }

function projectOnSegment(p, a, b) {
  const ax = a[1] * M_LON, ay = a[0] * M_LAT, bx = b[1] * M_LON, by = b[0] * M_LAT, px = p[1] * M_LON, py = p[0] * M_LAT;
  const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
  let t = l2 ? ((px - ax) * vx + (py - ay) * vy) / l2 : 0; t = Math.max(0, Math.min(1, t));
  const qx = ax + t * vx, qy = ay + t * vy;
  return { t, d: Math.hypot(px - qx, py - qy), p: [qy / M_LAT, qx / M_LON] };
}

class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(k, v) { const a = this.a; a.push([k, v]); let i = a.length - 1; while (i) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
    return top;
  }
}

// Emparejado del estado oficial (API) con pistas/remontes de OSM
function tokens(s) { return norm(s).split(' ').filter(t => t && t !== 'pista' && t !== 'de' && t !== 'la' && t !== 'les' && t !== 'el' && t !== 'els' && t !== 'del' && t !== 'dels'); }
function matchStatus(elements, api) {
  const result = new Map(); // elementId -> {status, title}
  const sectorTok = s => tokens(s).join(' ');
  for (const [kind, list] of [['lift', api.lifts || []], ['piste', api.slopes || []]]) {
    const exact = new Map();
    for (const it of list) { const k = norm(it.title); if (!exact.has(k)) exact.set(k, []); exact.get(k).push(it); }
    // Si OSM tiene nombre propio distinto del oficial emparejado por geometria, el emparejado es dudoso: solo nombre OSM
    const namesOf = el => (el.n && el.on && norm(el.n) !== norm(el.on) && kind === 'piste') ? [el.n] : [el.on, el.n].filter(Boolean);
    // 1ª pasada: coincidencia exacta de nombre
    const usedExact = new Set(), pending = [];
    for (const el of elements) {
      if (el.kind !== kind) continue;
      let hit = null;
      for (const nm of namesOf(el)) {
        const c = exact.get(norm(nm));
        if (c) { hit = c.length === 1 ? c[0] : (c.find(x => el.sec && x.sector === el.sec) || c[0]); break; }
      }
      if (hit) { usedExact.add(hit); result.set(el.id, { status: hit.current_status, title: hit.title, sector: hit.sector }); }
      else pending.push(el);
    }
    // 2ª pasada: coincidencia parcial, solo con entradas oficiales que no tengan ya su pareja exacta
    for (const el of pending) {
      const names = namesOf(el);
      let hit = null;
      {
        let best = null, bestScore = 0;
        for (const it of list) {
          if (usedExact.has(it)) continue;
          const at = tokens(it.title); if (!at.length) continue;
          for (const nm of names) {
            const et = tokens(nm); if (!et.length) continue;
            const aInE = at.every(t => et.includes(t)), eInA = et.every(t => at.includes(t));
            if (!aInE && !eInA) continue;
            const common = at.filter(t => et.includes(t)).length;
            if (common < 1 || (common === 1 && at.length === 1 && at[0].length < 4)) continue;
            let score = common * 10 - Math.abs(at.length - et.length);
            if (el.sec && it.sector === el.sec) score += 15;
            if (el.sec && it.sector && it.sector !== el.sec) score -= 30;
            const st = sectorTok(it.sector || '');
            if (st && norm(nm).includes(st)) score += 8;
            if (score > bestScore) { bestScore = score; best = it; }
          }
        }
        if (best && bestScore > 0) hit = best;
      }
      if (hit) result.set(el.id, { status: hit.current_status, title: hit.title, sector: hit.sector });
    }
  }
  return result;
}

if (typeof module !== 'undefined') module.exports = { SkiGraph, matchStatus, dist, norm, DIF_LABEL, DIF_ORDER };
