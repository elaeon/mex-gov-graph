// Ruta más corta entre dos nodos del grafo completo (las relaciones se recorren en ambos sentidos).

/**
 * Dijkstra sobre `graph`. `nodeOk(id)` y `edgeOk(attrs)` limitan el recorrido (filtros activos);
 * `weightOf(attrs)` da el costo de cada relación. Devuelve { nodes, edges } en orden, o null.
 */
export function shortestPath(graph, from, to, { nodeOk = () => true, edgeOk = () => true, weightOf = () => 1 } = {}) {
  if (!graph.hasNode(from) || !graph.hasNode(to)) return null;
  if (from === to) return { nodes: [from], edges: [] };
  const dist = new Map([[from, 0]]);
  const prev = new Map(); // nodo -> [nodo anterior, arista]
  const done = new Set();
  // Cola de prioridad sencilla (montículo binario)
  const heap = [[0, from]];
  const push = (item) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };

  while (heap.length) {
    const [d, id] = pop();
    if (done.has(id)) continue;
    done.add(id);
    if (id === to) break;
    graph.forEachEdge(id, (edge, attrs, s, t) => {
      if (!edgeOk(attrs)) return;
      const other = s === id ? t : s;
      if (done.has(other) || (other !== to && !nodeOk(other))) return;
      const nd = d + weightOf(attrs);
      if (nd < (dist.get(other) ?? Infinity)) {
        dist.set(other, nd);
        prev.set(other, [id, edge]);
        push([nd, other]);
      }
    });
  }
  if (!prev.has(to)) return null;
  const nodes = [to];
  const edges = [];
  for (let id = to; id !== from; ) {
    const [p, e] = prev.get(id);
    edges.unshift(e);
    nodes.unshift(p);
    id = p;
  }
  return { nodes, edges };
}
