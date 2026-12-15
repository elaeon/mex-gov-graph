/**
 * Layout radial por niveles (determinista, sin simulación).
 *
 * - El árbol jerárquico (poder → ramo → UR → …) se dibuja en anillos concéntricos:
 *   la distancia al centro es el nivel. Los radios se calculan una vez con el árbol completo,
 *   así que los anillos no cambian de tamaño al desplegar nodos.
 * - Los ángulos se reparten según lo que está visible (`arrange`): los ramos plegados quedan
 *   equidistantes y los desplegados reciben justo el arco que necesita su abanico.
 * - Los nodos fuera del árbol (estados, leyes) van en un anillo exterior, en el ángulo
 *   promedio de sus vecinos visibles (baricentro), para reducir cruces.
 * - La clasificación del gasto (`outer`) va en otro anillo, más afuera, con la misma regla.
 */

const TAU = Math.PI * 2;

export const DEFAULTS = {
  // Separaciones en unidades del grafo (≈ píxeles con zoom 1)
  spacing: 17, // distancia mínima entre centros vecinos de un mismo anillo
  gap: 5, // aire extra entre bordes de nodos
  groupPad: 10, // separación entre grupos de hermanos (medida en su propio anillo)
  rootPad: 70, // separación entre sectores de poderes (en el anillo exterior del árbol)
  seam: 160, // hueco arriba, para las etiquetas de los anillos
  ringStep: 0.8, // distancia entre anillos, relativa al radio del primero
  // sigma achica los nodos con la raíz cuadrada del zoom, pero las distancias de forma lineal:
  // al alejar la cámara (zoom ≈ 18 en "Mostrar todo") los ramos se encimarían. En su anillo se
  // separan √18 ≈ 4.3 veces más para que sigan sin tocarse en la vista general.
  ramoZoom: 4.3,
};

/**
 * @param {object} opts
 * @param {string[]} opts.roots         Raíces en orden (los poderes).
 * @param {(id) => string[]} opts.childrenOf  Hijos jerárquicos ya ordenados.
 * @param {string[]} opts.satellites    Nodos fuera del árbol (anillo exterior).
 * @param {string[]} [opts.outer]        Nodos de un segundo anillo exterior, de lo general a lo particular.
 * @param {(id) => string|null} [opts.outerParent]  Nodo del que depende uno de ese anillo.
 * @param {(id) => string[]} opts.neighborsOf  Vecinos (para el baricentro de los satélites).
 * @param {(id) => number} opts.sizeOf  Radio máximo del nodo (en unidades del grafo).
 */
export function createRadialLayout({ roots, childrenOf, satellites, outer: outerIds = [], outerParent = () => null, neighborsOf, sizeOf, params = {} }) {
  const P = { ...DEFAULTS, ...params };

  // ---- Árbol completo: profundidades, hijos, padres y orden ----
  const depth = new Map();
  const kids = new Map();
  const parent = new Map();
  let maxDepth = 1;
  const queue = roots.map((r) => (depth.set(r, 0), r));
  while (queue.length) {
    const id = queue.shift();
    const ch = childrenOf(id).filter((c) => !depth.has(c));
    kids.set(id, ch);
    for (const c of ch) {
      depth.set(c, depth.get(id) + 1);
      parent.set(c, id);
      maxDepth = Math.max(maxDepth, depth.get(id) + 1);
      queue.push(c);
    }
  }
  const order = []; // recorrido en profundidad: el orden de los nodos alrededor del círculo
  const dfs = (id) => {
    order.push(id);
    for (const c of kids.get(id) || []) dfs(c);
  };
  roots.forEach(dfs);

  // Radios base (se escalan después). Los anillos se separan un poco menos hacia fuera.
  const base = [0];
  for (let d = 1; d <= maxDepth; d++) base[d] = 1 + (d - 1) * P.ringStep;
  const outer = base[maxDepth];

  // Ancho angular mínimo de un nodo (en "unidades base": ángulo × escala)
  const need = (id) => {
    const d = depth.get(id);
    if (d === 0) return (2 * sizeOf(id) + 60) / (base[1] * 0.4);
    const sep = Math.max(P.spacing, 2 * sizeOf(id) + P.gap);
    return (d === 1 ? sep * P.ramoZoom : sep) / base[d];
  };
  const padFor = (childDepth) => P.groupPad / base[childDepth];

  // ---- Escala: el círculo completo debe alojar el árbol entero ----
  const fullWeight = (id) => {
    const ch = kids.get(id) || [];
    let sum = 0;
    for (const c of ch) sum += fullWeight(c);
    for (let i = 1; i < ch.length; i++) if (kids.get(ch[i]).length || kids.get(ch[i - 1]).length) sum += padFor(depth.get(id) + 1);
    return Math.max(need(id), sum);
  };
  let total = P.seam / outer;
  for (const r of roots) total += fullWeight(r) + P.rootPad / outer;
  const scale = Math.max(total / TAU, 420);
  const radius = base.map((b) => b * scale);
  const toAngle = (w) => w / scale;
  const satR = radius[maxDepth] + (radius[maxDepth] - (radius[maxDepth - 1] || 0)) * 0.85;
  const outR = satR + (satR - radius[maxDepth]) * 0.75;
  const seamA = toAngle(P.seam / outer);
  const rootPadA = toAngle(P.rootPad / outer);

  /**
   * Posiciones para lo que está visible. `isShown(id)` dice si un nodo se dibuja.
   * `compare(a, b)` (opcional) ordena a los hermanos, a los poderes y a los satélites de un mismo
   * grupo (`groupOf`); los ángulos crecen en sentido contrario a las manecillas del reloj.
   * `spread(id)`: los satélites que no siguen a sus vecinos, sino que se reparten por todo el anillo.
   * Devuelve { pos: Map(id -> {angle, r, depth, x, y}), sectors: [{id, a0, a1}] }.
   */
  function arrange(isShown, { compare = null, groupOf = () => "", spread = () => false } = {}) {
    // Árbol visible: cada nodo cuelga de su ancestro visible más cercano (o de su raíz)
    const vkids = new Map();
    const rootOf = (id) => {
      let p = parent.get(id);
      while (p !== undefined && depth.get(p) > 0 && !isShown(p)) p = parent.get(p);
      return p;
    };
    for (const id of order) {
      if (depth.get(id) === 0 || !isShown(id)) continue;
      const p = rootOf(id);
      if (!vkids.has(p)) vkids.set(p, []);
      vkids.get(p).push(id);
    }
    if (compare) for (const ch of vkids.values()) ch.sort(compare);
    const vk = (id) => vkids.get(id) || [];
    const grouped = (a, b) => vk(a).length > 0 || vk(b).length > 0;

    // Ancho compacto (unidades base) de cada subárbol visible
    const width = new Map();
    const compact = (id) => {
      const ch = vk(id);
      let sum = 0;
      ch.forEach((c, i) => {
        sum += compact(c);
        if (i > 0 && grouped(c, ch[i - 1])) sum += padFor(depth.get(c));
      });
      const w = Math.max(depth.get(id) === 0 ? 0 : need(id), sum);
      width.set(id, w);
      return w;
    };

    // Primer nivel bajo las raíces (los ramos): reparto por "llenado de agua"
    const active = roots.filter((r) => vk(r).length || isShown(r));
    if (compare) active.sort(compare);
    const units = [];
    let fixed = seamA + active.length * rootPadA;
    for (const r of active) {
      const ch = vk(r);
      ch.forEach((c, i) => {
        units.push(toAngle(compact(c)));
        if (i > 0 && grouped(c, ch[i - 1])) fixed += toAngle(padFor(depth.get(c)));
      });
    }
    const avail = TAU - fixed;
    // x tal que Σ max(cᵢ, x) = avail (los ramos plegados quedan equidistantes)
    // Del más ancho al más angosto: los que no caben en la cuota común conservan su ancho
    // compacto y el resto del círculo se reparte en partes iguales entre los demás.
    let share = 0;
    const sorted = [...units].sort((a, b) => b - a);
    let rest = avail;
    for (let i = 0; i < sorted.length; i++) {
      const x = rest / (sorted.length - i);
      if (x >= sorted[i]) {
        share = x;
        break;
      }
      rest -= sorted[i];
    }

    const pos = new Map();
    const set = (id, angle) => pos.set(id, { angle, r: radius[depth.get(id)], depth: depth.get(id) });
    // Coloca un nodo en [a0, a1] y su bloque de hijos centrado
    const place = (id, a0, a1) => {
      const mid = (a0 + a1) / 2;
      set(id, mid);
      const ch = vk(id);
      if (!ch.length) return;
      let block = 0;
      ch.forEach((c, i) => {
        block += toAngle(width.get(c));
        if (i > 0 && grouped(c, ch[i - 1])) block += toAngle(padFor(depth.get(c)));
      });
      let a = mid - block / 2;
      ch.forEach((c, i) => {
        if (i > 0 && grouped(c, ch[i - 1])) a += toAngle(padFor(depth.get(c)));
        const w = toAngle(width.get(c));
        place(c, a, a + w);
        a += w;
      });
    };

    // El hueco queda arriba (ángulo π/2 con el eje y hacia arriba)
    const sectors = [];
    let a = Math.PI / 2 + seamA / 2;
    for (const r of active) {
      a += rootPadA / 2;
      const a0 = a;
      const ch = vk(r);
      ch.forEach((c, i) => {
        if (i > 0 && grouped(c, ch[i - 1])) a += toAngle(padFor(depth.get(c)));
        const w = Math.max(toAngle(width.get(c)), share);
        place(c, a, a + w);
        a += w;
      });
      if (a === a0) a += toAngle(need(r)); // raíz visible sin hijos visibles
      sectors.push({ id: r, a0, a1: a });
      // Raíz: cerca del centro; la que ocupa casi todo el círculo, más al centro aún
      const frac = (a - a0) / TAU;
      pos.set(r, {
        angle: (a0 + a) / 2,
        r: radius[1] * 0.42 * Math.min(1, Math.max(0.12, 2.2 * (1 - frac))),
        depth: 0,
      });
      a += rootPadA / 2;
    }

    // ---- Anillos exteriores, por baricentro ----
    /** Ángulo promedio de los vecinos visibles ya colocados, o null si no tiene. */
    const barycenter = (id) => {
      let sx = 0, sy = 0;
      for (const m of neighborsOf(id)) {
        const q = pos.get(m);
        if (!q || !isShown(m)) continue;
        sx += Math.cos(q.angle);
        sy += Math.sin(q.angle);
      }
      return sx || sy ? Math.atan2(sy, sx) : null;
    };
    /** i-ésimo de n lugares repartidos en todo el círculo, sin contar el hueco de arriba. */
    const evenly = (i, n) => Math.PI / 2 - seamA / 2 - ((i + 0.5) / n) * (TAU - seamA);

    /** Coloca `ids` en el anillo de radio `r`, cada uno lo más cerca posible de su ángulo. */
    const placeRing = (ids, r, depthValue, wantOf, { airy = false } = {}) => {
      const ring = ids.map((id) => {
        // Ordenados, el ángulo se cuenta desde arriba, donde empieza y termina el recorrido
        const from = compare ? Math.PI / 2 : 0;
        return { id, want: ((((wantOf(id) - from) % TAU) + TAU) % TAU) + from, gap: Math.max(P.spacing + 4, 2 * sizeOf(id) + P.gap) / r };
      });
      if (airy && ring.length) {
        // Se ven con la cámara muy lejos: más aire entre ellos mientras haya lugar
        const used = ring.reduce((acc, s) => acc + s.gap, 0);
        const k = Math.min(P.ramoZoom * 1.5, Math.max(1, (0.7 * TAU) / used));
        for (const s of ring) s.gap *= k;
      }
      ring.sort((p, q) => p.want - q.want);
      if (compare) {
        // Cada grupo (estados, leyes) conserva sus lugares y se reparte en ellos por orden
        const groups = new Map();
        ring.forEach((s, i) => {
          const g = groupOf(s.id);
          if (!groups.has(g)) groups.set(g, []);
          groups.get(g).push(i);
        });
        for (const slots of groups.values()) {
          const wants = slots.map((i) => ring[i].want);
          const members = slots.map((i) => ring[i]).sort((p, q) => compare(p.id, q.id));
          slots.forEach((i, k) => (ring[i] = { ...members[k], want: wants[k] }));
        }
      }
      // Separar sin cambiar el orden y luego recentrar el bloque desplazado
      const at = ring.map((s) => s.want);
      for (let i = 1; i < ring.length; i++) at[i] = Math.max(at[i], at[i - 1] + (ring[i].gap + ring[i - 1].gap) / 2);
      const shift = ring.reduce((acc, s, i) => acc + (s.want - at[i]), 0) / Math.max(1, ring.length);
      ring.forEach((s, i) => pos.set(s.id, { angle: at[i] + shift, r, depth: depthValue }));
    };

    const sats = satellites.filter((id) => isShown(id));
    const free = sats.filter(spread);
    const freeAt = new Map(free.map((id, i) => [id, evenly(i, free.length)]));
    placeRing(sats, satR, maxDepth + 1, (id) => freeAt.get(id) ?? barycenter(id) ?? Math.PI / 2);

    // Clasificación del gasto: junto a quien gasta en ella; si no se ve a nadie, junto a su grupo
    const outs = outerIds.filter((id) => isShown(id));
    const tops = outs.filter((id) => !outerParent(id));
    const want = new Map(tops.map((id, i) => [id, evenly(i, tops.length)]));
    for (const id of outs) if (!want.has(id)) want.set(id, barycenter(id) ?? want.get(outerParent(id)) ?? Math.PI / 2);
    placeRing(outs, outR, maxDepth + 2, (id) => want.get(id), { airy: true });

    for (const p of pos.values()) {
      p.x = Math.cos(p.angle) * p.r;
      p.y = Math.sin(p.angle) * p.r;
    }
    return { pos, sectors };
  }

  return {
    depth,
    rings: radius.slice(1),
    satelliteRing: satR,
    outerRing: outR,
    seam: { angle: Math.PI / 2, width: seamA },
    arrange,
  };
}
