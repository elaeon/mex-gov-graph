// Carga del grafo en formato compacto (lo genera scripts/compactar.py, donde está descrito).
// Devuelve { meta, nodes, edges } con la misma forma que el JSON legible.

const FORMATO = 1;
const MONTOS = new Set([
  "presupuesto", "presupuesto_total", "transferencias_recibidas", "no_distribuible",
  "gasto_no_distribuible", "gasto_extranjero", "gasto_federal_directo",
]);
const MONTOS_POR_CLAVE = new Set(["presupuesto_por_ramo"]);
const PERFILES = new Set(["perfil_capitulo", "perfil_fuente"]);

const mapValues = (obj, fn) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v)]));

/** Montos en centavos y como diferencias -> objeto en pesos. */
function monto([aprobado = 0, modificado = 0, dDevengado = 0, dEjercido = 0, adefas = 0, dPagado = 0]) {
  const devengado = modificado + dDevengado;
  return {
    aprobado: aprobado / 100,
    modificado: modificado / 100,
    devengado: devengado / 100,
    pagado: (devengado - adefas + dPagado) / 100,
    ejercido: (devengado + dEjercido) / 100,
    adefas: adefas / 100,
    ampliacion: (modificado - aprobado) / 100,
  };
}

const perfil = ([aprobado, ejercido]) => ({ aprobado: aprobado / 100, ejercido: ejercido / 100 });

function valor(key, v) {
  if (MONTOS.has(key)) return monto(v);
  if (MONTOS_POR_CLAVE.has(key)) return mapValues(v, monto);
  if (PERFILES.has(key)) return mapValues(v, perfil);
  return v;
}

/** Fila `i` de un grupo guardado en columnas. */
function fila(grupo, i, out) {
  Object.assign(out, grupo.fijos);
  for (const k in grupo.cols) {
    const v = grupo.cols[k][i];
    if (v !== null) out[k] = valor(k, v);
  }
  return out;
}

export function decode(c) {
  if (c.formato !== FORMATO) throw new Error(`formato de datos ${c.formato} no reconocido`);
  const nodes = [];
  for (const g of c.nodos) for (let i = 0; i < g.n; i++) nodes.push(fila(g, i, { tipo: g.tipo }));
  const edges = [];
  for (const g of c.aristas) {
    let s = 0;
    for (let i = 0; i < g.n; i++) {
      s += g.s[i];
      const e = fila(g, i, { source: nodes[s].id, target: nodes[g.t[i]].id, tipo: g.tipo });
      // 0: el monto es todo el presupuesto del origen
      if (g.m) e.monto = g.m[i] === 0 ? nodes[s].presupuesto : monto(g.m[i]);
      edges.push(e);
    }
  }
  return { meta: c.meta, nodes, edges };
}

export async function loadData(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return decode(await resp.json());
}
