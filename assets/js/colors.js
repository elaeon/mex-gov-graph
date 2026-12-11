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
};

export const EDGE_COLORS = {
  contiene: "#8291a8",
  adscribe: "#8291a8",
  coordina: "#0ea5e9",
  administra: "#f59e0b",
  financia: "#22c55e",
  transfiere_a: "#e11d74",
  fundamento: "#a78bfa",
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
