/* Paleta y tema (compartidos por la vista y los modos de visualización). */

export const PODER_COLORS = {
  legislativo: "#8b5cf6",
  ejecutivo: "#2563eb",
  judicial: "#d97706",
  autonomo: "#059669",
};

export const TYPE_COLORS = {
  entidad_federativa: "#e11d74",
  ley: "#7c8aa0",
  finalidad: "#865727",
  funcion: "#865727",
  subfuncion: "#865727",
};

export const EDGE_COLORS = {
  contiene: "#8291a8",
  adscribe: "#8291a8",
  coordina: "#0ea5e9",
  administra: "#f59e0b",
  financia: "#22c55e",
  transfiere_a: "#e11d74",
  fundamento: "#a78bfa",
  agrupa: "#8291a8",
  destina_a: "#a9713a",
  gasta_en: "#0f9488",
};

/** Valores leídos de las variables CSS (cambian con el modo claro/oscuro). */
export const theme = {};

export function readTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();
  theme.label = v("--label");
  theme.muted = v("--muted");
  theme.halo = v("--graph-bg");
  theme.faded = v("--faded");
  theme.fadedEdge = v("--faded-edge");
  theme.accent = v("--accent");
  theme.border = v("--border");
  theme.dark = matchMedia("(prefers-color-scheme: dark)").matches;
  dimCache.clear();
}

/** Mezcla un color con el fondo (sin canal alfa: evita artefactos de mezcla en WebGL). */
export function mix(hex, bg, alpha) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = p(hex);
  const b = p(bg.length === 4 ? "#" + [...bg.slice(1)].map((c) => c + c).join("") : bg);
  return "#" + a.map((v, i) => Math.round(v * alpha + b[i] * (1 - alpha)).toString(16).padStart(2, "0")).join("");
}

export function edgeBaseColor(tipo) {
  return mix(EDGE_COLORS[tipo], theme.halo, theme.dark ? 0.5 : 0.6);
}

const dimCache = new Map();
export function dimColor(hex) {
  if (!dimCache.has(hex)) dimCache.set(hex, mix(hex, theme.halo, theme.dark ? 0.3 : 0.22));
  return dimCache.get(hex);
}

export function nodeColor(n) {
  if (TYPE_COLORS[n.tipo]) return TYPE_COLORS[n.tipo];
  return PODER_COLORS[n.poder] || "#64748b";
}

/* ------------------------------------------------------------------ *
 * Ejecución del presupuesto (ejercido / aprobado): escala divergente
 * naranja (subejercicio) ↔ gris (en línea) ↔ azul (sobreejercicio).
 * Cada brazo se validó como rampa ordinal en ambos temas; el modo oscuro
 * invierte la luminosidad para que los extremos sigan siendo los más visibles.
 * ------------------------------------------------------------------ */
export const EXEC_BINS = [
  { key: "lt50", max: 0.5, label: "Menos de 50%", light: "#c2510f", dark: "#ffa774" },
  { key: "50-80", max: 0.8, label: "50% a 80%", light: "#f47230", dark: "#e76624" },
  { key: "80-95", max: 0.95, label: "80% a 95%", light: "#f5a06e", dark: "#a63f0b" },
  { key: "95-105", max: 1.05, label: "95% a 105% (en línea)", light: "#a8a8a8", dark: "#6b7280" },
  { key: "105-120", max: 1.2, label: "105% a 120%", light: "#84b9f3", dark: "#1757ac" },
  { key: "120-200", max: 2, label: "120% a 200%", light: "#257de0", dark: "#338ced" },
  { key: "gt200", max: Infinity, label: "200% o más", light: "#0f4a96", dark: "#9dc8f7" },
];

export const EXEC_SPECIAL = {
  sinAprobado: { key: "sinAprobado", label: "Sin monto aprobado (todo el gasto fue adicional)", light: "#000000", dark: "#f8fafc" },
  sinDato: { key: "sinDato", label: "Sin presupuesto (p. ej., leyes)", light: "#d4d4d8", dark: "#334155" },
};

const EXEC_BY_KEY = Object.fromEntries([...EXEC_BINS, ...Object.values(EXEC_SPECIAL)].map((b) => [b.key, b]));

/** Ejecución de un presupuesto: { key, ratio } (ratio = ejercido / aprobado, o null). */
export function execInfo(b) {
  if (!b) return { key: "sinDato", ratio: null };
  const a = b.aprobado || 0;
  const e = b.ejercido || 0;
  if (a <= 0) return { key: e > 0 ? "sinAprobado" : "sinDato", ratio: null };
  const ratio = e / a;
  return { key: EXEC_BINS.find((bin) => ratio < bin.max).key, ratio };
}

export function execColor(key) {
  const bin = EXEC_BY_KEY[key] || EXEC_SPECIAL.sinDato;
  return theme.dark ? bin.dark : bin.light;
}

export function execLabel(key) {
  return (EXEC_BY_KEY[key] || EXEC_SPECIAL.sinDato).label;
}
