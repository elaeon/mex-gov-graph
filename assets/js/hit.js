/**
 * Qué nodo está bajo el cursor, con tolerancia: los nodos pequeños miden pocos píxeles y atinarles
 * cuesta trabajo. Si el cursor no está sobre ninguno, cuenta el más cercano a su alcance.
 *
 * Sustituye al método de sigma (que lee el píxel exacto), así que el cursor, el clic y el toque
 * usan la misma regla, y los nodos tienen prioridad sobre las relaciones que pasan junto a ellos.
 */
const REACH = { mouse: 12, touch: 20 }; // px desde el centro del nodo
const RING = 5; // px del borde del nodo al borde exterior de su anillo

/**
 * @param {object} opts
 * @param {Sigma} opts.renderer
 * @param {Graph} opts.view
 * @param {(id) => boolean} opts.isShown  Nodos que se dibujan.
 */
export function createHitTest({ renderer, view, isShown }) {
  let reach = REACH.mouse;
  const onPointer = (ev) => (reach = ev.pointerType === "touch" ? REACH.touch : REACH.mouse);
  const container = renderer.getContainer();
  for (const type of ["pointerdown", "pointermove"]) container.addEventListener(type, onPointer, { capture: true, passive: true });

  /** Distancia en pantalla del punto al centro del nodo y radio del nodo, sin el aumento del cursor. */
  function measure(id, point) {
    const d = renderer.getNodeDisplayData(id);
    if (!d || d.hidden) return null;
    const p = renderer.framedGraphToViewport(d);
    return { dist: Math.hypot(p.x - point.x, p.y - point.y), radius: renderer.scaleSize(view.getNodeAttribute(id, "size")) };
  }

  function nodeAt(point) {
    let inside = null, near = null;
    let bestIn = 1, bestNear = Infinity;
    view.forEachNode((id) => {
      if (!isShown(id)) return;
      const m = measure(id, point);
      if (!m) return;
      if (m.dist <= m.radius) {
        // Sobre varios encimados: aquel a cuyo centro se apunta mejor, en proporción a su tamaño
        const k = m.dist / m.radius;
        if (k <= bestIn) [inside, bestIn] = [id, k];
      } else if (!inside && m.dist <= Math.max(m.radius + RING, reach)) {
        const gap = m.dist - m.radius;
        if (gap < bestNear) [near, bestNear] = [id, gap];
      }
    });
    return inside || near;
  }

  renderer.getNodeAtPosition = nodeAt;

  return {
    nodeAt,
    /** ¿El punto toca el nodo o su anillo? (sin la tolerancia) */
    touches(id, point) {
      const m = measure(id, point);
      return !!m && m.dist <= m.radius + RING;
    },
  };
}
