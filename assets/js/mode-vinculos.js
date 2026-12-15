/**
 * Modo "Vínculos": acomodo por fuerzas (d3-force), incremental.
 * Los nodos relacionados quedan cerca; al desplegar uno, los vecinos se recorren para hacer lugar.
 */
import { forceSimulation, forceLink, forceManyBody, forceCollide, forceX, forceY } from "d3-force";

const ANCHORS = { ejecutivo: [0, 0], legislativo: [-520, -420], judicial: [520, -420], autonomo: [0, 520] };
const LAYER_RADIUS = 700;

export function createVinculosMode({ graph, view, raw, state }) {
  const simNodes = new Map(); // id -> nodo de la simulación
  let simulation = null;
  let frameTimer = null;

  function linkDistance(l) {
    const s = l.source, t = l.target;
    let d;
    if (s.tipo === "poder") d = 60 + Math.sqrt(s.deg) * 26;
    else if (l.tipo === "contiene" || l.tipo === "adscribe" || l.tipo === "coordina") d = 30 + Math.sqrt(s.deg) * 14;
    else if (l.tipo === "transfiere_a") d = 110;
    else if (l.tipo === "fundamento") d = 80;
    else if (l.tipo === "agrupa") d = 40 + Math.sqrt(s.deg) * 14;
    else if (l.tipo === "destina_a" || l.tipo === "gasta_en") d = 150;
    else d = 140;
    return d + s.r + t.r;
  }

  function collideRadius(d) {
    return d.r + (d.tipo === "poder" || d.tipo === "ramo" ? 12 : 6);
  }

  function ensureSimulation() {
    if (simulation) return;
    simulation = forceSimulation([])
      .velocityDecay(0.42)
      .alphaDecay(0.035)
      .force(
        "link",
        forceLink([])
          .id((d) => d.id)
          .distance(linkDistance)
          .strength((l) => (l.jerarquico ? 0.9 : 0.12) / Math.min(l.source.deg, l.target.deg)),
      )
      .force("charge", forceManyBody().strength((d) => -60 - d.r * 8).distanceMax(450).theta(0.9))
      .force("collide", forceCollide(collideRadius).iterations(2))
      // Los poderes tienden a su ancla; el resto, levemente al centro
      .force("x", forceX((d) => d.ax ?? 0).strength((d) => (d.ax !== undefined ? 0.15 : 0.02)))
      .force("y", forceY((d) => d.ay ?? 0).strength((d) => (d.ay !== undefined ? 0.15 : 0.02)))
      .on("tick", syncPositions)
      .stop();
  }

  function syncPositions() {
    view.updateEachNodeAttributes(
      (id, a) => {
        const s = simNodes.get(id);
        if (s) {
          a.x = s.x;
          a.y = s.y;
        }
        return a;
      },
      { attributes: ["x", "y"] },
    );
  }

  function makeSimNode(id, x, y) {
    const n = raw.get(id);
    const s = { id, x, y, r: graph.getNodeAttribute(id, "size"), tipo: n.tipo };
    if (n.tipo === "poder" && ANCHORS[n.poder]) [s.ax, s.ay] = ANCHORS[n.poder];
    simNodes.set(id, s);
    return s;
  }

  function rebuild() {
    const nodes = [...simNodes.values()];
    for (const n of nodes) n.deg = 0;
    const links = [];
    view.forEachEdge((edge, attrs, s, t) => {
      const a = simNodes.get(s), b = simNodes.get(t);
      if (!a || !b) return;
      a.deg++;
      b.deg++;
      links.push({ source: s, target: t, tipo: attrs.tipo, jerarquico: !!attrs.jerarquico });
    });
    for (const n of nodes) n.deg = Math.max(1, n.deg);
    simulation.nodes(nodes);
    simulation.force("link").links(links);
  }

  return {
    name: "vinculos",
    radialLabels: false,
    minRatio: 0.35,

    /** Toma los nodos visibles. Si vienen de otra vista, se comprimen a la escala de esta. */
    activate({ from } = {}) {
      ensureSimulation();
      simNodes.clear();
      const k = from ? 0.3 : 1;
      view.forEachNode((id, a) => {
        const s = makeSimNode(id, a.x * k, a.y * k);
        if (from && s.ax !== undefined) [s.x, s.y] = [s.ax, s.ay];
      });
      if (from) syncPositions();
    },

    deactivate() {
      clearTimeout(frameTimer);
      if (!simulation) return;
      simulation.on("tick.frame", null);
      simulation.stop();
    },

    /** Posición inicial de un nodo nuevo: en abanico alrededor de quien lo despliega. */
    place(id, near = null, index = 0, total = 1) {
      const n = raw.get(id);
      const size = graph.getNodeAttribute(id, "size");
      let x = (Math.random() - 0.5) * 40;
      let y = (Math.random() - 0.5) * 40;
      if (n.tipo === "poder" && ANCHORS[n.poder]) {
        [x, y] = ANCHORS[n.poder];
      } else if (!near && total > 1) {
        // Nodos iniciales de una capa (estados, finalidades): alrededor de todo
        const ang = (index / total) * Math.PI * 2 + (n.tipo === "finalidad" ? Math.PI / 4 : 0);
        x = Math.cos(ang) * LAYER_RADIUS;
        y = Math.sin(ang) * LAYER_RADIUS;
      } else if (near && simNodes.has(near)) {
        const p = simNodes.get(near);
        let base = Math.random() * Math.PI * 2;
        let cx = 0, cy = 0, c = 0;
        view.forEachNeighbor(near, (m) => {
          const q = simNodes.get(m);
          if (q) { cx += q.x; cy += q.y; c++; }
        });
        // Alejándose del centro de los vecinos que ya tiene (normalmente, de su padre)
        if (c) base = Math.atan2(p.y - cy / c, p.x - cx / c);
        const spread = Math.min(Math.PI * 2, 0.35 * total + 0.6);
        const ang = base + (total > 1 ? (index / (total - 1) - 0.5) * spread : 0);
        const r = 60 + p.r + size + Math.min(120, total * 2.5);
        x = p.x + Math.cos(ang) * r;
        y = p.y + Math.sin(ang) * r;
      }
      makeSimNode(id, x, y);
      return { x, y };
    },

    remove(id) {
      simNodes.delete(id);
    },

    reset() {},

    /** Tras agregar o quitar nodos. preTicks: acomodo previo sin dibujar (vistas grandes). */
    update({ alpha = 0.6, preTicks = 0 } = {}) {
      ensureSimulation();
      rebuild();
      if (preTicks) {
        simulation.stop().alpha(alpha);
        for (let i = 0; i < preTicks; i++) simulation.tick();
        syncPositions();
        alpha = Math.min(alpha, 0.08);
      }
      simulation.alpha(alpha).restart();
    },

    posOf(id) {
      return simNodes.get(id);
    },

    /** Ejecuta fn cuando la simulación casi se asentó (o tras `maxDelay` ms). */
    whenSettled(fn, maxDelay = 1500) {
      clearTimeout(frameTimer);
      simulation.on("tick.frame", null);
      const run = () => {
        clearTimeout(frameTimer);
        simulation.on("tick.frame", null);
        fn();
      };
      simulation.on("tick.frame", () => {
        if (simulation.alpha() < 0.12) run();
      });
      frameTimer = setTimeout(run, maxDelay);
    },

    /** Qué encuadrar al enfocar un nodo: él, sus vecinos y lo que se acaba de desplegar. */
    focusIds(node, added = []) {
      const own = raw.get(node).tipo === "poder";
      const cluster = view.neighbors(node).filter((m) => state.allowed.has(m) && (own || raw.get(m).tipo !== "poder"));
      return { must: [node, ...cluster, ...added, ...state.extra], may: [] };
    },

    drag(id, x, y) {
      const s = simNodes.get(id);
      if (!s) return;
      if (s.fx == null) simulation.alphaTarget(0.15).restart();
      s.fx = x;
      s.fy = y;
    },

    dragEnd(id) {
      const s = simNodes.get(id);
      if (s) {
        s.fx = null;
        s.fy = null;
      }
      simulation.alphaTarget(0);
    },

    onMetric() {
      for (const [id, s] of simNodes) s.r = graph.getNodeAttribute(id, "size");
      simulation.force("collide").radius(collideRadius);
      simulation.alpha(0.3).restart();
    },
  };
}
