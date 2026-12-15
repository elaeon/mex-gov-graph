// Utilidades de formato y catálogos de etiquetas (español de México).

const currencyFull = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  maximumFractionDigits: 0,
});
const num2 = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 0 });

/** Monto abreviado: "$10.8 billones", "$432.35 mil millones", "$9.6 millones". */
export function formatMoney(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const sign = value < 0 ? "−" : "";
  const v = Math.abs(value);
  if (v >= 1e12) {
    const n = v / 1e12;
    const txt = num2.format(n);
    return `${sign}$${txt} ${txt === "1" ? "billón" : "billones"}`;
  }
  if (v >= 1e9) return `${sign}$${num2.format(v / 1e9)} mil millones`;
  if (v >= 1e6) {
    const txt = num2.format(v / 1e6);
    return `${sign}$${txt} ${txt === "1" ? "millón" : "millones"}`;
  }
  return sign + currencyFull.format(v);
}

/** Monto completo en pesos, sin decimales. */
export function formatMoneyFull(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return currencyFull.format(value);
}

export function formatInt(value) {
  return intFmt.format(value);
}

/** Minúsculas sin acentos, para búsquedas. */
export function normalize(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

export function escapeHtml(text) {
  return String(text ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

export const NODE_TYPE_LABELS = {
  poder: "Poder",
  ramo: "Ramo",
  unidad_responsable: "Unidad responsable",
  entidad_federativa: "Entidad federativa",
  ley: "Ley",
  finalidad: "Finalidad del gasto",
  funcion: "Función del gasto",
  subfuncion: "Subfunción del gasto",
};

export const NODE_TYPE_PLURAL = {
  poder: "Poderes",
  ramo: "Ramos",
  unidad_responsable: "Unidades responsables",
  entidad_federativa: "Entidades federativas",
  ley: "Leyes",
  finalidad: "Finalidades del gasto",
  funcion: "Funciones del gasto",
  subfuncion: "Subfunciones del gasto",
};

/** Clasificación funcional: en qué se gasta, de lo general a lo particular. */
export const FUNC_TYPES = ["finalidad", "funcion", "subfuncion"];
export const isFunc = (n) => FUNC_TYPES.includes(n.tipo);

export const PODER_LABELS = {
  legislativo: "Legislativo",
  ejecutivo: "Ejecutivo",
  judicial: "Judicial",
  autonomo: "Órganos autónomos",
};

export const TIPO_RAMO_LABELS = {
  administrativo: "Administrativo",
  autonomo: "Autónomo",
  general: "General",
  control_directo: "Control presupuestario directo",
  empresa_publica_estado: "Empresa pública del Estado",
};

export const SIN_CLASIFICAR = "Sin clasificar";

/** Relaciones: etiqueta general y cómo se lee desde cada extremo. */
export const EDGE_TYPES = {
  contiene: { label: "Contiene", out: "Contiene", in: "Pertenece a" },
  adscribe: { label: "Adscripción", out: "Unidades adscritas", in: "Adscrita a" },
  coordina: { label: "Coordinación sectorial", out: "Coordina a", in: "Coordinada por" },
  administra: { label: "Administra ramo", out: "Administra", in: "Administrado por" },
  financia: { label: "Financia", out: "Financia a", in: "Financiado por" },
  transfiere_a: { label: "Transferencias a estados", out: "Transfiere a", in: "Recibe recursos de" },
  fundamento: { label: "Fundamento legal", out: "Es fundamento de", in: "Fundamento legal" },
  agrupa: { label: "Clasificación del gasto", out: "Se divide en", in: "Es parte de" },
  destina_a: { label: "En qué se gasta", out: "En qué se gasta", in: "Quién gasta en esto" },
  gasta_en: { label: "Dónde se gasta", out: "Dónde se gasta", in: "Quién gasta aquí" },
};

/**
 * Capas opcionales: desglosan el presupuesto de cada ente (no son dinero adicional). Están apagadas
 * al abrir y no aparecen entre los filtros de relaciones.
 */
export const LAYERS = {
  funcion: { label: "En qué se gasta", edges: ["agrupa", "destina_a"] },
  estado: { label: "Dónde se gasta", edges: ["gasta_en"] },
};
/** Capa a la que pertenece un tipo de relación (undefined: es del grafo de siempre). */
export const LAYER_OF = Object.fromEntries(Object.entries(LAYERS).flatMap(([k, l]) => l.edges.map((t) => [t, k])));
export const BASE_EDGES = Object.keys(EDGE_TYPES).filter((t) => !LAYER_OF[t]);

/** Cómo se lee cada relación como paso de una ruta ("Salud → pertenece a → Poder Ejecutivo"). */
export const EDGE_STEP = {
  contiene: { out: "contiene a", in: "pertenece a" },
  adscribe: { out: "tiene adscrita a", in: "está adscrita a" },
  coordina: { out: "coordina a", in: "es coordinada por" },
  administra: { out: "administra", in: "es administrado por" },
  financia: { out: "financia a", in: "recibe financiamiento de" },
  transfiere_a: { out: "transfiere recursos a", in: "recibe recursos de" },
  fundamento: { out: "es fundamento legal de", in: "tiene como fundamento" },
  agrupa: { out: "incluye", in: "es parte de" },
  destina_a: { out: "gasta en", in: "recibe gasto de" },
  gasta_en: { out: "gasta en", in: "recibe gasto de" },
};

export const BUDGET_FIELDS = [
  ["aprobado", "Aprobado"],
  ["modificado", "Modificado"],
  ["devengado", "Devengado"],
  ["pagado", "Pagado"],
  ["ejercido", "Ejercido"],
  ["ampliacion", "Ampliación / reducción"],
  ["adefas", "ADEFAS"],
];

export const METRIC_LABELS = {
  aprobado: "Aprobado",
  modificado: "Modificado",
  ejercido: "Ejercido",
};
