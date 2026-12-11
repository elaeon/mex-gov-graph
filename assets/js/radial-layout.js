/**
 * Layout radial por niveles (determinista, sin simulación).
 *
 * - El árbol jerárquico (poder → ramo → UR → …) se dibuja en anillos concéntricos:
 *   la distancia al centro es el nivel.
 * - Cada nodo recibe un sector angular proporcional al espacio que necesita su subárbol
 *   completo (aunque esté oculto), así que su posición nunca cambia al desplegar otros nodos.
 * - Los nodos fuera del árbol (estados, leyes) van en un anillo exterior, en el ángulo
 *   promedio de los nodos con los que se relacionan (baricentro), para reducir cruces.
 */

const TAU = Math.PI * 2;

/**
 * @param {object} opts
 * @param {string[]} opts.roots         Raíces en orden (los poderes).
 * @param {(id) => string[]} opts.childrenOf  Hijos jerárquicos ya ordenados.
 * @param {string[]} opts.satellites    Nodos fuera del árbol (anillo exterior).
 * @param {(id) => string[]} opts.neighborsOf  Vecinos (para el baricentro de los satélites).
 * @param {(id) => number} opts.sizeOf  Radio máximo del nodo (en unidades del grafo).
 */
export const DEFAULTS = {
  // Separaciones en unidades del grafo (≈ píxeles con zoom 1)
  spacing: 17, // distancia mínima entre centros vecinos de un mismo anillo
  gap: 5, // aire extra entre bordes de nodos
  groupPad: 10, // separación entre grupos de hermanos (medida en su propio anillo)
  rootPad: 70, // separación entre sectores de poderes (en el anillo exterior del árbol)
  seam: 160, // hueco arriba, para las etiquetas de los anillos
  ringStep: 0.8, // distancia entre anillos, relativa al radio del primero
};

export function radialLayout({ roots, childrenOf, satellites, neighborsOf, sizeOf, params = {} }) {
  const P = { ...DEFAULTS, ...params };
  const SPACING = P.spacing;
  const GAP = P.gap;
  const GROUP_PAD = P.groupPad;
  const ROOT_PAD = P.rootPad;
  const SEAM = P.seam;

  // ---- Profundidades ----
  const depth = new Map();
  const kids = new Map();
  let maxDepth = 1;
  const queue = roots.map((r) => (depth.set(r, 0), r));
  while (queue.length) {
    const id = queue.shift();
    const ch = childrenOf(id).filter((c) => !depth.has(c));
    kids.set(id, ch);
    for (const c of ch) {
      depth.set(c, depth.get(id) + 1);
      maxDepth = Math.max(maxDepth, depth.get(id) + 1);
      queue.push(c);
    }
  }

  // Radios base (se escalan al final). Los anillos se separan un poco menos hacia fuera.
  const base = [0];
  for (let d = 1; d <= maxDepth; d++) base[d] = 1 + (d - 1) * P.ringStep;
  const outer = base[maxDepth];

  // ---- Peso angular de cada subárbol (en "unidades base": ángulo × escala) ----
  const weight = new Map();
  const need = (id) => {
    const d = depth.get(id);
    if (d === 0) return (2 * sizeOf(id) + 60) / (base[1] * 0.4);
    return Math.max(SPACING, 2 * sizeOf(id) + GAP) / base[d];
  };
  const padFor = (childDepth) => GROUP_PAD / base[childDepth];
  const hasKids = (id) => (kids.get(id) || []).length > 0;
  const computeWeight = (id) => {
    const ch = kids.get(id) || [];
    let sum = 0;
    for (const c of ch) sum += computeWeight(c);
    // Hermanos con hijos propios se separan un poco para que se lean como grupos
    for (let i = 1; i < ch.length; i++) if (hasKids(ch[i]) || hasKids(ch[i - 1])) sum += padFor(depth.get(id) + 1);
    const w = Math.max(need(id), sum);
    weight.set(id, w);
    return w;
  };
  let total = SEAM / outer;
  for (const r of roots) total += computeWeight(r) + ROOT_PAD / outer;

  // Escala: el círculo completo debe alojar todos los pesos
  const scale = Math.max(total / TAU, 420);
  const radius = base.map((b) => b * scale);
  const toAngle = (w) => w / scale;

  // ---- Asignación de ángulos ----
  const pos = new Map();
  const span = new Map();
  const place = (id, a0, a1) => {
    const d = depth.get(id);
    const mid = (a0 + a1) / 2;
    span.set(id, [a0, a1]);
    pos.set(id, { angle: mid, r: radius[d], depth: d });
    const ch = kids.get(id) || [];
    if (!ch.length) return;
    const pad = toAngle(padFor(d + 1));
    const gapBefore = (i) => i > 0 && (hasKids(ch[i]) || hasKids(ch[i - 1]));
    let block = 0;
    ch.forEach((c, i) => {
      block += toAngle(weight.get(c));
      if (gapBefore(i)) block += pad;
    });
    // Si el padre tiene más espacio del necesario, el bloque de hijos queda centrado
    let a = mid - block / 2;
    ch.forEach((c, i) => {
      if (gapBefore(i)) a += pad;
      const w = toAngle(weight.get(c));
      place(c, a, a + w);
      a += w;
    });
  };

  // El hueco (SEAM) queda arriba (ángulo π/2 con el eje y hacia arriba)
  const sectors = [];
  let a = Math.PI / 2 + toAngle(SEAM / outer) / 2;
  for (const r of roots) {
    a += toAngle(ROOT_PAD / outer) / 2;
    const w = toAngle(weight.get(r));
    place(r, a, a + w);
    sectors.push({ id: r, a0: a, a1: a + w });
    a += w + toAngle(ROOT_PAD / outer) / 2;
  }

  // Raíces: cerca del centro; la que ocupa casi todo el círculo, más al centro aún
  for (const s of sectors) {
    const frac = (s.a1 - s.a0) / TAU;
    const p = pos.get(s.id);
    p.r = radius[1] * 0.42 * Math.min(1, Math.max(0.12, 2.2 * (1 - frac)));
  }

  // ---- Satélites: anillo exterior por baricentro ----
  const satR = radius[maxDepth] + (radius[maxDepth] - (radius[maxDepth - 1] || 0)) * 0.85;
  const sat = satellites.map((id) => {
    let sx = 0, sy = 0;
    for (const m of neighborsOf(id)) {
      const q = pos.get(m);
      if (!q) continue;
      sx += Math.cos(q.angle);
      sy += Math.sin(q.angle);
    }
    const want = sx || sy ? Math.atan2(sy, sx) : Math.PI / 2;
    return { id, want: (want + TAU) % TAU, gap: Math.max(SPACING + 4, 2 * sizeOf(id) + GAP) / satR };
  });
  sat.sort((p, q) => p.want - q.want);
  // Separar sin cambiar el orden y luego recentrar el bloque desplazado
  const at = sat.map((s) => s.want);
  for (let i = 1; i < sat.length; i++) at[i] = Math.max(at[i], at[i - 1] + (sat[i].gap + sat[i - 1].gap) / 2);
  const shift = sat.reduce((acc, s, i) => acc + (s.want - at[i]), 0) / Math.max(1, sat.length);
  sat.forEach((s, i) => pos.set(s.id, { angle: at[i] + shift, r: satR, depth: maxDepth + 1 }));

  // ---- Coordenadas cartesianas ----
  for (const p of pos.values()) {
    p.x = Math.cos(p.angle) * p.r;
    p.y = Math.sin(p.angle) * p.r;
  }

  return {
    pos,
    span,
    depth,
    kids,
    rings: radius.slice(1),
    satelliteRing: satR,
    sectors,
    seam: { angle: Math.PI / 2, width: toAngle(SEAM / outer) },
  };
}
