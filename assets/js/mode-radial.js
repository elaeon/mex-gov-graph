/**
 * Modo "Radial": anillos por nivel de la jerarquía y sectores por poder.
 * Los radios de los anillos son fijos; los ángulos se reparten según lo visible
 * (ver radial-layout.js): los nodos plegados quedan equidistantes y, al desplegar,
 * los vecinos se recorren con una transición para hacer lugar al abanico.
 */
import { createRadialLayout } from "./radial-layout.js";
import { PODER_COLORS, theme, mix } from "./colors.js";
import { FUNC_TYPES, isFunc } from "./format.js";

const RING_NAMES = ["Ramos", "Unidades · nivel 1", "Unidades · nivel 2", "Unidades · nivel 3", "Unidades · nivel 4"];
const TWEEN_MS = 480;
const READABLE_RATIO = 1.4; // más allá, los nodos de un mismo anillo quedan muy juntos

export function createRadialMode({ graph, view, raw, state, parentOf, layerOn, sizeFor, magnitude, metrics }) {
  let engine = null; // layout del árbol completo (radios, profundidades)
  let full = null; // arreglo con todo visible (respaldo para nodos ocultos)
  let current = null; // arreglo de lo visible
  const extraPos = new Map(); // nodos que no están en el árbol ni son satélites
  const moved = new Map(); // id -> {x, y} para nodos que el usuario arrastró
  const tweens = new Map(); // id -> {x0, y0, x1, y1}
  let tweenRaf = 0;
  const collator = new Intl.Collator("es", { sensitivity: "base", numeric: true });

  function childrenOf(id) {
    const out = [];
    graph.forEachOutEdge(id, (edge, attrs, s, t) => {
      if (attrs.jerarquico && parentOf(t) === id && !out.includes(t)) out.push(t);
    });
    // Ramos por clave; unidades por nombre (orden alfabético alrededor del anillo)
    return out.sort((a, b) => {
      const na = raw.get(a), nb = raw.get(b);
      if (na.tipo === "ramo" && nb.tipo === "ramo") return collator.compare(na.clave, nb.clave);
      return collator.compare(na.nombre, nb.nombre);
    });
  }

  function build() {
    const roots = ["legislativo", "judicial", "autonomo", "ejecutivo"].map((p) => `poder:${p}`).filter((id) => graph.hasNode(id));
    const satellites = graph.filterNodes((id) => {
      const t = raw.get(id).tipo;
      return t === "entidad_federativa" || t === "ley";
    });
    // Por tipo, para que estados y leyes no se intercalen cuando comparten ángulo
    satellites.sort((a, b) => collator.compare(raw.get(a).tipo, raw.get(b).tipo));
    const outer = graph
      .filterNodes((id) => isFunc(raw.get(id)))
      .sort((a, b) => {
        const na = raw.get(a), nb = raw.get(b);
        return FUNC_TYPES.indexOf(na.tipo) - FUNC_TYPES.indexOf(nb.tipo) || collator.compare(na.clave, nb.clave);
      });
    engine = createRadialLayout({
      roots,
      childrenOf,
      satellites,
      outer,
      outerParent: parentOf,
      // Solo las relaciones que se dibujan: las de una capa apagada no mueven a nadie
      neighborsOf: (id) => {
        const out = new Set();
        graph.forEachEdge(id, (edge, attrs, s, t) => {
          if (layerOn(attrs.tipo)) out.add(s === id ? t : s);
        });
        return out;
      },
      // Tamaño máximo entre métricas: el layout no cambia al cambiar la métrica
      sizeOf: (id) => Math.max(...metrics.map((m) => sizeFor(raw.get(id), m))),
    });
    full = engine.arrange(() => true);
    // Nodos que no quedaron en el árbol ni son satélites (no debería haber): al anillo exterior
    graph.forEachNode((id) => {
      if (!full.pos.has(id)) extraPos.set(id, { angle: Math.PI / 2, r: engine.satelliteRing, x: 0, y: engine.satelliteRing, depth: 99 });
    });
    current = full;
  }

  const isShown = (id) => view.hasNode(id) && state.allowed.has(id);

  // "Ordenar por tamaño": de menor a mayor en el sentido de las manecillas del reloj. Los ángulos
  // crecen al revés, así que el mayor va primero. Las leyes no tienen valor: quedan por nombre.
  const bySize = (a, b) => {
    const na = raw.get(a), nb = raw.get(b);
    return magnitude(nb, state.sizeBy) - magnitude(na, state.sizeBy) || collator.compare(nb.nombre, na.nombre);
  };

  /** Reparte los ángulos según lo visible. */
  function relayout() {
    if (!engine) build();
    // Con la capa "Dónde se gasta" los estados rodean el mapa, en vez de amontonarse junto a los
    // ramos que les transfieren
    const spread = (id) => state.layers.has("estado") && raw.get(id).tipo === "entidad_federativa";
    current = engine.arrange(isShown, state.sorted ? { compare: bySize, groupOf: (id) => raw.get(id).tipo, spread } : { spread });
  }

  function posOf(id) {
    return moved.get(id) || current.pos.get(id) || full.pos.get(id) || extraPos.get(id);
  }

  function moveAll() {
    view.forEachNode((id) => tweenTo(id));
    runTweens();
  }

  function tweenTo(id) {
    const to = posOf(id);
    const a = view.getNodeAttributes(id);
    if (Math.abs(a.x - to.x) < 0.5 && Math.abs(a.y - to.y) < 0.5) return;
    tweens.set(id, { x0: a.x, y0: a.y, x1: to.x, y1: to.y });
  }

  function runTweens() {
    cancelAnimationFrame(tweenRaf);
    if (!tweens.size) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    const step = (now) => {
      const t = reduce ? 1 : Math.min(1, (now - start) / TWEEN_MS);
      const e = 1 - Math.pow(1 - t, 3);
      for (const [id, tw] of tweens) {
        if (!view.hasNode(id)) {
          tweens.delete(id);
          continue;
        }
        view.mergeNodeAttributes(id, { x: tw.x0 + (tw.x1 - tw.x0) * e, y: tw.y0 + (tw.y1 - tw.y0) * e });
      }
      if (t < 1) tweenRaf = requestAnimationFrame(step);
      else tweens.clear();
    };
    tweenRaf = requestAnimationFrame(step);
  }

  return {
    name: "radial",
    radialLabels: true,
    minRatio: 0.85,
    get layout() {
      if (!engine) return null;
      return { depth: engine.depth, rings: engine.rings, satelliteRing: engine.satelliteRing, outerRing: engine.outerRing, seam: engine.seam, sectors: current.sectors };
    },

    /** Lleva los nodos visibles a su lugar en los anillos (con transición si vienen de otra vista). */
    activate() {
      moved.clear();
      relayout();
      view.forEachNode((id) => tweenTo(id));
    },

    deactivate() {
      cancelAnimationFrame(tweenRaf);
      tweens.clear();
    },

    /** Un nodo nuevo sale de quien lo despliega; su destino se calcula en update(). */
    place(id, near = null) {
      const to = posOf(id);
      if (near && view.hasNode(near)) {
        const from = view.getNodeAttributes(near);
        tweens.set(id, { x0: from.x, y0: from.y, x1: to.x, y1: to.y });
        return { x: from.x, y: from.y };
      }
      return { x: to.x, y: to.y };
    },

    remove(id) {
      tweens.delete(id);
    },

    /** "Vista inicial": los nodos arrastrados vuelven a su lugar. */
    reset() {
      moved.clear();
    },

    /** Tras agregar o quitar nodos: nuevo reparto y transición de todos a su lugar. */
    update() {
      relayout();
      moveAll();
    },

    /** Los filtros cambian lo visible: los sectores y anillos se reparten de nuevo. */
    onFilter() {
      relayout();
      moveAll();
    },

    posOf,

    whenSettled(fn) {
      requestAnimationFrame(fn);
    },

    /**
     * Qué encuadrar al enfocar un nodo: lo principal es el anillo más profundo que se desplegó
     * (p. ej. las unidades bajo la "Secretaría"); el propio nodo, su padre y los nodos lejanos
     * (leyes, estados) solo si caben sin alejar demasiado la cámara.
     */
    focusIds(node, added = []) {
      const shown = (id) => id && view.hasNode(id) && state.allowed.has(id);
      const tipo = raw.get(node).tipo;
      const neighbors = view.neighbors(node).filter(shown);
      if (tipo === "entidad_federativa" || tipo === "ley" || tipo === "poder" || isFunc(raw.get(node))) {
        return { must: [node, ...neighbors.filter((m) => tipo !== "poder" || raw.get(m).tipo === "ramo")], may: [] };
      }
      const kids = neighbors.filter((m) => parentOf(m) === node);
      // Con una capa encendida, lo que se busca es en qué o dónde gasta: eso se encuadra
      const spend = neighbors.filter((m) => isFunc(raw.get(m)) || (state.layers.has("estado") && raw.get(m).tipo === "entidad_federativa"));
      if (spend.length) return { must: [node, ...spend], may: kids };
      const deeper = [...added, ...state.extra].filter((m) => shown(m) && parentOf(m) && raw.get(m).tipo === "unidad_responsable");
      const tree = [...new Set([...kids, ...deeper])];
      const others = neighbors.filter((m) => !tree.includes(m));
      if (tree.length) {
        const depthOf = (m) => engine.depth.get(m) ?? 0;
        const deepest = Math.max(...tree.map(depthOf));
        const frontier = tree.filter((m) => depthOf(m) === deepest);
        const middle = tree.filter((m) => depthOf(m) !== deepest);
        return { must: frontier, may: [node, ...middle, ...others], readable: READABLE_RATIO };
      }
      return { must: [node], may: [parentOf(node), ...others].filter(shown), readable: READABLE_RATIO };
    },

    drag(id, x, y) {
      tweens.delete(id);
      moved.set(id, { x, y });
      view.mergeNodeAttributes(id, { x, y });
    },

    dragEnd() {},

    /** Con los nodos ordenados por tamaño, otra medida es otro orden. */
    onMetric() {
      if (state.sorted) this.onSort();
    },

    /** Cambió el orden: los nodos arrastrados también vuelven a su lugar. */
    onSort() {
      moved.clear();
      relayout();
      moveAll();
    },

    /** Fondo: sectores por poder y anillos punteados con su nombre en el hueco superior. */
    drawBackdrop(ctx, renderer, fontFamily) {
      const layout = this.layout;
      if (!layout) return;
      const c = renderer.graphToViewport({ x: 0, y: 0 });
      const e = renderer.graphToViewport({ x: 1000, y: 0 });
      const k = Math.hypot(e.x - c.x, e.y - c.y) / 1000; // px por unidad
      // Ángulo en pantalla de un ángulo del grafo (sigma invierte el eje y)
      const up = renderer.graphToViewport({ x: 0, y: 1000 });
      const yFlip = up.y < c.y;
      const sa = (a) => (yFlip ? -a : a);
      const last = layout.rings[layout.rings.length - 1];

      const rIn = layout.rings[0] * 0.62;
      const rOut = last + (layout.satelliteRing - last) * 0.5;
      for (const s of layout.sectors) {
        const poder = raw.get(s.id).poder;
        if (!state.filters.poder.has(poder)) continue;
        ctx.beginPath();
        ctx.arc(c.x, c.y, rOut * k, sa(s.a0), sa(s.a1), yFlip);
        ctx.arc(c.x, c.y, rIn * k, sa(s.a1), sa(s.a0), !yFlip);
        ctx.closePath();
        ctx.fillStyle = mix(PODER_COLORS[poder] || "#64748b", theme.halo, theme.dark ? 0.1 : 0.06);
        ctx.fill();
      }

      ctx.setLineDash([3, 5]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = theme.border;
      const rings = [...layout.rings, layout.satelliteRing];
      const names = [...RING_NAMES.slice(0, layout.rings.length), "Estados y leyes"];
      if (state.layers.has("funcion")) {
        rings.push(layout.outerRing);
        names.push("Funciones del gasto");
      }
      for (const r of rings) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, r * k, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (k * (rings[1] - rings[0]) > 18) {
        ctx.font = `600 11px ${fontFamily}`;
        ctx.textAlign = "center";
        ctx.lineJoin = "round";
        ctx.lineWidth = 4;
        const top = sa(layout.seam.angle);
        rings.forEach((r, i) => {
          const x = c.x + Math.cos(top) * r * k;
          const y = c.y + Math.sin(top) * r * k + 4;
          ctx.strokeStyle = theme.halo;
          ctx.strokeText(names[i].toUpperCase(), x, y);
          ctx.fillStyle = theme.muted;
          ctx.fillText(names[i].toUpperCase(), x, y);
        });
        ctx.textAlign = "left";
      }
    },
  };
}
