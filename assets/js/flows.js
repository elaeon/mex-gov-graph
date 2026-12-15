// Partículas que recorren las relaciones con monto (transferencias, financiamiento,
// administración) en el sentido en que va el dinero. Capa propia entre aristas y nodos.

const SPACING = 26; // px entre partículas
const SPEED = 34; // px por segundo

/**
 * `style(edge, attrs)` devuelve { color, alpha } para dibujar una arista o null para omitirla.
 * Respeta prefers-reduced-motion: entonces las partículas quedan quietas (solo marcan el sentido).
 */
export function createFlowLayer({ renderer, view, style }) {
  renderer.createCanvasContext("flows", { afterLayer: "edges" });
  const ctx = renderer.getCanvases().flows.getContext("2d");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  let money = null; // aristas con monto en la vista (se recalcula al cambiar la vista)
  const dirty = () => (money = null);
  view.on("edgeAdded", dirty);
  view.on("edgeDropped", dirty);
  view.on("cleared", dirty);
  view.on("edgesCleared", dirty);

  let paused = false;
  let raf = 0;

  function draw(now) {
    const { width, height } = renderer.getDimensions();
    ctx.clearRect(0, 0, width, height);
    if (paused) return false;
    if (!money) money = view.filterEdges((e, a) => !!a.monto);
    if (!money.length) return false;
    const phase = reduced.matches ? SPACING / 2 : ((now / 1000) * SPEED) % SPACING;
    let drawn = false;
    for (const edge of money) {
      if (!view.hasEdge(edge)) continue;
      const attrs = view.getEdgeAttributes(edge);
      const st = style(edge, attrs);
      if (!st) continue;
      const [s, t] = view.extremities(edge);
      const ds = renderer.getNodeDisplayData(s);
      const dt = renderer.getNodeDisplayData(t);
      if (!ds || !dt || ds.hidden || dt.hidden) continue;
      const a = renderer.framedGraphToViewport(ds);
      const b = renderer.framedGraphToViewport(dt);
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      const ra = renderer.scaleSize(ds.size) + 2;
      const rb = renderer.scaleSize(dt.size) + 2;
      if (len < ra + rb + 4) continue;
      // Fuera de pantalla por completo: nada que dibujar
      if (Math.max(a.x, b.x) < 0 || Math.min(a.x, b.x) > width || Math.max(a.y, b.y) < 0 || Math.min(a.y, b.y) > height) continue;
      const r = 1.6 + Math.min(2.4, (attrs.size || 1) * 0.45);
      ctx.globalAlpha = st.alpha;
      ctx.fillStyle = st.color;
      ctx.beginPath();
      for (let d = ra + phase; d < len - rb; d += SPACING) {
        const x = a.x + (dx * d) / len, y = a.y + (dy * d) / len;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();
      drawn = true;
    }
    ctx.globalAlpha = 1;
    return drawn;
  }

  function loop(now) {
    draw(now);
    raf = requestAnimationFrame(loop);
  }

  // Con movimiento reducido no hay animación: se redibuja junto con sigma
  function start() {
    cancelAnimationFrame(raf);
    if (reduced.matches) {
      raf = 0;
      draw(0);
    } else raf = requestAnimationFrame(loop);
  }
  renderer.on("afterRender", () => {
    if (reduced.matches) draw(0);
  });
  reduced.addEventListener("change", start);
  start();

  return {
    /** Oculta la capa (p. ej. mientras la tabla cubre el grafo). */
    setPaused(v) {
      paused = v;
      if (reduced.matches) draw(0);
    },
    redraw: () => draw(performance.now()),
  };
}
