// Desglose del gasto ejercido de un nodo: en qué se gasta (subfunción), dónde (estado), por tipo de
// gasto (capítulo) y de dónde sale el dinero (fuente). Es el mismo presupuesto visto de otra forma,
// no dinero adicional. Los ramos y poderes suman sus unidades.

const KEY = "ejercido";

/** Lista de { id | name, v } de mayor a menor, sin ceros, con su parte del total. */
function ranked(map, total, toItem) {
  return [...map]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => ({ ...toItem(k), v, share: total > 0 ? v / total : 0 }));
}

export function createBreakdown({ raw, graph, meta }) {
  const capitulos = meta.catalogo_capitulos || {};
  const fuentes = meta.catalogo_fuentes || {};

  // Nodos con presupuesto propio (unidades y ramos que opera Hacienda) de cada ramo y poder
  const members = new Map();
  const addMember = (key, n) => {
    if (!members.has(key)) members.set(key, []);
    members.get(key).push(n);
  };
  for (const n of raw.values()) {
    if (!n.presupuesto) continue;
    addMember(`ramo:${String(n.ramo).padStart(2, "0")}`, n);
    addMember(`poder:${n.poder}`, n);
  }

  const cache = new Map();

  /** Desglose de una unidad, un ramo o un poder; null si no tiene presupuesto que desglosar. */
  function of(n) {
    if (cache.has(n.id)) return cache.get(n.id);
    const own = n.tipo === "unidad_responsable" ? (n.presupuesto ? [n] : []) : members.get(n.id) || [];
    const sum = { funcion: new Map(), estado: new Map(), capitulo: new Map(), fuente: new Map() };
    const add = (map, k, v) => map.set(k, (map.get(k) || 0) + v);
    let total = 0, sinEstado = 0, extranjero = 0;
    for (const m of own) {
      total += m.presupuesto[KEY];
      graph.forEachOutEdge(m.id, (edge, a, s, t) => {
        if (a.tipo === "destina_a") add(sum.funcion, t, a.monto[KEY]);
        // El reparto a los estados de los ramos 23, 28 y 33 ya viene como transferencias
        else if (a.tipo === "gasta_en" || a.tipo === "transfiere_a") add(sum.estado, t, a.monto[KEY]);
      });
      sinEstado += (m.gasto_no_distribuible?.[KEY] || 0) + (m.no_distribuible?.[KEY] || 0);
      extranjero += m.gasto_extranjero?.[KEY] || 0;
      for (const [k, v] of Object.entries(m.perfil_capitulo || {})) add(sum.capitulo, k, v[KEY]);
      for (const [k, v] of Object.entries(m.perfil_fuente || {})) add(sum.fuente, k, v[KEY]);
    }
    let res = null;
    if (total > 0) {
      const byId = (id) => ({ id });
      const estado = ranked(sum.estado, total, byId);
      for (const [name, v] of [["Sin estado asignado", sinEstado], ["En el extranjero", extranjero]]) {
        if (v > 0) estado.push({ name, v, share: v / total });
      }
      res = {
        total,
        added: own.length > 1 || own[0] !== n, // suma de varias unidades
        funcion: ranked(sum.funcion, total, byId),
        estado,
        capitulo: ranked(sum.capitulo, total, (k) => ({ name: capitulos[k] || `Capítulo ${k}` })),
        fuente: ranked(sum.fuente, total, (k) => ({ name: fuentes[k] || `Fuente ${k}` })),
      };
    }
    cache.set(n.id, res);
    return res;
  }

  /** Quién gasta en una subfunción (`destina_a`) o en un estado (`gasta_en`), de mayor a menor. */
  function spenders(id, tipo) {
    const map = new Map();
    let total = 0;
    graph.forEachInEdge(id, (edge, a, s) => {
      if (a.tipo !== tipo) return;
      map.set(s, a.monto[KEY]);
      total += a.monto[KEY];
    });
    return ranked(map, total, (k) => ({ id: k }));
  }

  return { of, spenders };
}
