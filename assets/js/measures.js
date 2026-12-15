// Medidas para el tamaño de los nodos (y para el umbral que oculta los más pequeños).
import { formatMoney, formatInt, isFunc } from "./format.js";

export const MONEY_METRICS = ["aprobado", "modificado", "ejercido"];

export const MEASURES = {
  aprobado: {
    label: "Presupuesto aprobado",
    short: "Aprobado",
    money: true,
    hint: "Escala logarítmica. Las leyes tienen tamaño fijo.",
  },
  modificado: {
    label: "Presupuesto modificado",
    short: "Modificado",
    money: true,
    hint: "Escala logarítmica. Las leyes tienen tamaño fijo.",
  },
  ejercido: {
    label: "Presupuesto ejercido",
    short: "Ejercido",
    money: true,
    hint: "Escala logarítmica. Las leyes tienen tamaño fijo.",
  },
  ampliacion: {
    label: "Ampliación o reducción",
    short: "Ampliación / reducción",
    money: true,
    signed: true,
    hint: "Tamaño según cuánto cambió el presupuesto aprobado, sea ampliación o reducción. El signo se ve en el recuadro y en el panel.",
  },
  plazas: {
    label: "Plazas",
    short: "Plazas",
    money: false,
    hint: "Plazas del analítico de plazas, casi todas del Poder Ejecutivo. Ramos y poderes suman las de sus unidades.",
  },
  porPlaza: {
    label: "Gasto ejercido por plaza",
    short: "Ejercido por plaza",
    money: true,
    hint: "Presupuesto ejercido entre plazas, solo donde hay plazas registradas. Incluye todo el gasto, no solo la nómina.",
  },
};

const log10 = Math.log10;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * Valores de cada medida por nodo. `budgetOf(n)` da el presupuesto; las plazas de ramos y
 * poderes se suman a partir de sus unidades responsables.
 */
export function createMeasures({ raw, budgetOf }) {
  const plazasAgg = new Map();
  const ramoKey = (n) => (n.ramo === undefined || n.ramo === null ? null : `ramo:${String(n.ramo).padStart(2, "0")}`);
  for (const n of raw.values()) {
    if (n.tipo !== "unidad_responsable" || !n.plazas) continue;
    const r = ramoKey(n);
    if (!r || !raw.has(r)) continue;
    plazasAgg.set(r, (plazasAgg.get(r) || 0) + n.plazas);
    const p = raw.get(r).poder;
    if (p) plazasAgg.set(`poder:${p}`, (plazasAgg.get(`poder:${p}`) || 0) + n.plazas);
  }

  function plazasOf(n) {
    if (n.tipo === "unidad_responsable") return n.plazas ?? null;
    return plazasAgg.get(n.id) ?? null;
  }

  /** Valor de una medida (con signo en la ampliación), o null si el nodo no lo tiene. */
  function valueOf(n, key) {
    if (n.tipo === "ley") return null;
    if (key === "plazas") return plazasOf(n);
    const b = budgetOf(n);
    if (key === "porPlaza") {
      const p = plazasOf(n);
      return p > 0 && b && b.ejercido !== undefined ? b.ejercido / p : null;
    }
    if (!b || b[key] === undefined || b[key] === null) return null;
    return b[key];
  }

  /** Magnitud que decide el tamaño y el umbral. */
  function magnitude(n, key) {
    const v = valueOf(n, key);
    return v === null ? 0 : Math.abs(v);
  }

  // Escala logarítmica: fija para el dinero (como antes) y a partir de los datos para el resto
  const scales = new Map();
  function scaleOf(key) {
    if (MONEY_METRICS.includes(key)) return [6, 13];
    if (scales.has(key)) return scales.get(key);
    const vals = [];
    for (const n of raw.values()) {
      // La clasificación funcional no cuenta: cambiaría el tamaño del resto
      if (n.tipo === "poder" || n.tipo === "ley" || isFunc(n)) continue;
      const v = magnitude(n, key);
      if (v > 0) vals.push(v);
    }
    vals.sort((a, b) => a - b);
    const lo = vals.length ? log10(vals[Math.floor(vals.length * 0.02)]) : 0;
    const hi = vals.length ? log10(vals[vals.length - 1]) : 1;
    const s = [lo, Math.max(hi, lo + 1)];
    scales.set(key, s);
    return s;
  }

  function sizeFor(n, key) {
    if (n.tipo === "ley") return 5;
    const v = magnitude(n, key);
    const [lo, hi] = scaleOf(key);
    const t = v > 0 ? clamp01((log10(v) - lo) / (hi - lo)) : 0;
    const k = Math.pow(t, 1.5);
    switch (n.tipo) {
      case "poder": return 20 + 12 * t;
      case "ramo": return 6 + 14 * k;
      case "entidad_federativa": return 5 + 8 * k;
      case "finalidad": return 9 + 9 * k;
      case "funcion": return 6 + 9 * k;
      case "subfuncion": return 4.5 + 8 * k;
      default: return 3.5 + 12 * k;
    }
  }

  function format(key, v) {
    if (v === null || v === undefined) return "—";
    return MEASURES[key].money ? formatMoney(v) : formatInt(v);
  }

  return { valueOf, magnitude, sizeFor, format, plazasOf };
}
