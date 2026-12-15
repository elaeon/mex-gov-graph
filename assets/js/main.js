import Graph from "graphology";
import Sigma from "sigma";
import {
  formatMoney,
  formatMoneyFull,
  formatInt,
  normalize,
  escapeHtml,
  NODE_TYPE_LABELS,
  NODE_TYPE_PLURAL,
  PODER_LABELS,
  TIPO_RAMO_LABELS,
  SIN_CLASIFICAR,
  EDGE_TYPES,
  EDGE_STEP,
  BASE_EDGES,
  FUNC_TYPES,
  isFunc,
  LAYERS,
  LAYER_OF,
  BUDGET_FIELDS,
  METRIC_LABELS,
} from "./format.js";
import {
  PODER_COLORS,
  TYPE_COLORS,
  EDGE_COLORS,
  EXEC_BINS,
  EXEC_SPECIAL,
  theme,
  readTheme,
  edgeBaseColor,
  dimColor,
  nodeColor,
  execInfo,
  execColor,
  execLabel,
} from "./colors.js";
import { createRadialMode } from "./mode-radial.js";
import { createVinculosMode } from "./mode-vinculos.js";
import { createTableView } from "./table-view.js";
import { setupShare, exportPng, toast } from "./share.js";
import { MEASURES, MONEY_METRICS, createMeasures } from "./measures.js";
import { shortestPath } from "./path.js";
import { createFlowLayer } from "./flows.js";
import { createHitTest } from "./hit.js";
import { loadData } from "./data.js";
import { createBreakdown } from "./breakdown.js";

const VERSION = "1.1.0";
const DATA_URL = "graph/mexico_government_graph_extendido_2025.compacto.json"; // la genera scripts/compactar.py
const DOWNLOAD_URL = "graph/mexico_government_graph_extendido_2025.json"; // los mismos datos, legibles
// Modo para insertar en otra página (<iframe>): sin barras, solo el grafo
const EMBED = /(?:^#|&)embed=1(?:&|$)/.test(location.hash);
const TYPE_ORDER = ["poder", "ramo", "unidad_responsable", "entidad_federativa", "ley"];
const PODER_ORDER = ["ejecutivo", "legislativo", "judicial", "autonomo"];

/* Tipos de visualización. Cada modo decide dónde van los nodos; el resto (datos, despliegue,
 * filtros, panel, búsqueda, cámara) es común. */
const DEFAULT_MODE = "radial";
// Relaciones que llevan dinero (se animan con partículas y forman la vista "Flujos de dinero")
const MONEY_EDGES = ["administra", "financia", "transfiere_a"];
// Tipos a los que se aplica el umbral de tamaño (los poderes y las leyes siempre se ven)
const THRESHOLD_TYPES = new Set(["ramo", "unidad_responsable", "entidad_federativa"]);
// En las rutas, las relaciones de fundamento legal cuentan doble: se prefieren la jerarquía y el dinero
// Las capas de gasto, más: casi todos los entes gastan en la Ciudad de México o en "Función Pública"
const PATH_WEIGHT = { fundamento: 2, agrupa: 2, destina_a: 3, gasta_en: 3 };
const MAX_ZOOM_OUT = 60; // cuánto se puede alejar la cámara (en un teléfono, el radial completo lo necesita)
const HOVER_RADIUS = 7; // px mínimos del nodo bajo el cursor, para ver cuál se tomó
const HOVER_EDGE = 2; // px mínimos de las relaciones del nodo bajo el cursor
const PATH = "__path"; // "revelador" de los nodos que se muestran por una ruta
const LAYER = "__capa"; // "revelador" de los nodos que trae una capa encendida
// Vecinos que se despliegan por cada relación de una capa (los de mayor gasto); el panel los lista todos
const LAYER_LIMIT = 40;
const TABLE = "tabla"; // la tabla no es un modo del grafo: se abre encima y conserva el modo de abajo
const MODE_HINTS = {
  radial: "Cada <b>anillo</b> es un nivel de la jerarquía y cada <b>sector</b> de color, un poder. Los nodos se reparten de forma uniforme en su anillo.",
  vinculos: "Los nodos se acomodan por sus <b>vínculos</b>: lo relacionado queda cerca, y los vecinos se recorren al desplegar.",
};

/* ------------------------------------------------------------------ *
 * Estado
 * ------------------------------------------------------------------ */
// `graph` tiene todos los datos; `view` solo lo que se está mostrando (lo que dibuja sigma).
const graph = new Graph({ type: "directed", multi: true, allowSelfLoops: false });
const view = new Graph({ type: "directed", multi: true, allowSelfLoops: false });
const raw = new Map(); // id -> nodo original del JSON
let meta = null;
let renderer = null;
let searchIndex = [];
let mode = null; // modo de visualización activo
const modes = {};
let table = null; // vista de tabla
let share = null; // menú "Compartir"
let breakdown = null; // en qué y dónde gasta cada ente (ver breakdown.js)
let measures = null; // valores de cada medida de tamaño por nodo
let flows = null; // capa de partículas de los flujos de dinero
const FLOW_NODES = new Set(); // nodos con alguna relación de dinero

const state = {
  hovered: null,
  selected: null,
  focus: null,
  focusSet: new Set(),
  cascade: new Set(), // ancestros + descendientes visibles del foco (no se atenúan)
  metric: "ejercido", // monto que se muestra en recuadros, panel y grosor de aristas
  sizeBy: "ejercido", // medida del tamaño de los nodos (ver measures.js)
  sorted: false, // radial: nodos de menor a mayor en el sentido de las manecillas del reloj
  minPct: 0, // umbral: porcentaje de nodos más pequeños que se ocultan
  minValue: null,
  minPass: null, // Set de nodos que pasan el umbral (y sus ancestros), o null sin umbral
  forced: new Set(), // nodos que se pidieron explícitamente (búsqueda, enlace): ignoran umbral y flujos
  flowsOnly: false, // vista "Flujos de dinero"
  layers: new Set(), // capas encendidas (ver LAYERS)
  savedEdges: null, // relaciones activas antes de entrar a "Flujos de dinero"
  path: null, // { from, to, nodes, edges, nodeSet, edgeSet }
  picking: null, // origen de una ruta mientras se elige el destino
  hoveredEdge: null,
  colorBy: "poder", // "poder" | "ejecucion"
  allowed: new Set(), // nodos permitidos por los filtros
  expanded: new Set(), // nodos desplegados
  allShown: false, // se acaba de usar "Mostrar todo"
  revealers: new Map(), // nodo no base -> Set de nodos que lo desplegaron
  extra: new Set(), // nodos desplegados en cadena desde la selección (se resaltan con ella)
  autoBy: new Map(), // nodo desplegado automáticamente -> quien lo desplegó (p. ej. Secretaría -> ramo)
  filters: {
    poder: new Set(Object.keys(PODER_COLORS)),
    tipo: new Set([...TYPE_ORDER, ...FUNC_TYPES]),
    tipoUr: new Set(),
    edges: new Set(BASE_EDGES),
  },
  dragged: null,
  dragMoved: false,
};

const $ = (sel) => document.querySelector(sel);

/* ------------------------------------------------------------------ *
 * Datos
 * ------------------------------------------------------------------ */
function budgetOf(n) {
  return n.presupuesto_total || n.presupuesto || n.transferencias_recibidas || null;
}

function sizeFor(n, key) {
  return measures.sizeFor(n, key);
}

function edgeSize(e, metric) {
  if (!e.monto) return 1;
  const v = e.monto[metric] || 0;
  if (v <= 0) return 1;
  const t = Math.min(1, Math.max(0, (Math.log10(v) - 7) / 6)); // 1e7 .. 1e13
  return 1 + 4.5 * t * t;
}

/** Color de un nodo según el criterio elegido (poder o ejecución del presupuesto). */
function colorOf(n) {
  if (state.colorBy === "ejecucion") return execColor(n.tipo === "ley" ? "sinDato" : execInfo(budgetOf(n)).key);
  return nodeColor(n);
}

/** Nombre para mostrar: los ramos llevan su clave para distinguirlos de UR homónimas. */
function displayName(n) {
  return n.tipo === "ramo" ? `${n.clave} · ${n.nombre}` : n.nombre;
}

function shortLabel(text, max = 40) {
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

function ramoId(n) {
  if (n.ramo === undefined || n.ramo === null) return null;
  const id = `ramo:${String(n.ramo).padStart(2, "0")}`;
  return graph.hasNode(id) ? id : null;
}

function tipoUrKey(n) {
  return n.tipo === "unidad_responsable" ? n.tipo_ur || SIN_CLASIFICAR : null;
}

function isBase(id) {
  const t = raw.get(id).tipo;
  return t === "poder" || t === "ramo";
}

/** ¿La relación se dibuja? Las de una capa, solo si está encendida. */
function layerOn(tipo) {
  const layer = LAYER_OF[tipo];
  return !layer || state.layers.has(layer);
}

/** Nodos que se pueden mostrar con las capas actuales. */
function isAvailable(n) {
  return !isFunc(n) || state.layers.has("funcion");
}

function availableCount() {
  let c = 0;
  for (const n of raw.values()) if (isAvailable(n)) c++;
  return c;
}

function buildGraph(data) {
  for (const n of data.nodes) raw.set(n.id, n);
  measures = createMeasures({ raw, budgetOf });
  for (const n of data.nodes) {
    graph.addNode(n.id, {
      label: shortLabel(displayName(n), 48),
      size: sizeFor(n, state.sizeBy),
      color: colorOf(n),
      tipo: n.tipo,
      // Solo los poderes (y las finalidades, las raíces de su capa) llevan su nombre siempre; el
      // resto, al pasar el cursor o al seleccionarlo
      forceLabel: n.tipo === "poder" || n.tipo === "finalidad",
      labelSize: n.tipo === "poder" ? 16 : n.tipo === "ramo" ? 13 : 12,
      labelWeight: n.tipo === "poder" ? "700" : n.tipo === "ramo" ? "600" : "normal",
    });
  }
  for (const e of data.edges) {
    graph.addEdge(e.source, e.target, {
      ...e,
      // La clasificación del gasto también es un árbol: se usa igual que la jerarquía
      jerarquico: e.jerarquico || e.tipo === "agrupa",
      size: edgeSize(e, state.metric),
      color: edgeBaseColor(e.tipo),
    });
    if (MONEY_EDGES.includes(e.tipo)) {
      FLOW_NODES.add(e.source);
      FLOW_NODES.add(e.target);
    }
  }
  for (const n of data.nodes) {
    const k = tipoUrKey(n);
    if (k) state.filters.tipoUr.add(k);
  }
}

function parentOf(node) {
  let parent = null;
  graph.forEachInEdge(node, (edge, attrs, source) => {
    if (!parent && attrs.jerarquico) parent = source;
  });
  return parent;
}

/* ------------------------------------------------------------------ *
 * Filtros
 * ------------------------------------------------------------------ */
function isNodeAllowed(id, { ignoreTipo = false } = {}) {
  const n = raw.get(id);
  const f = state.filters;
  if (!ignoreTipo && (!isAvailable(n) || !f.tipo.has(n.tipo))) return false;
  if (n.poder && PODER_COLORS[n.poder] && !f.poder.has(n.poder)) return false;
  const k = tipoUrKey(n);
  if (k && !f.tipoUr.has(k)) return false;
  if (!state.forced.has(id)) {
    if (state.flowsOnly && !FLOW_NODES.has(id)) return false;
    if (state.minPass && THRESHOLD_TYPES.has(n.tipo) && !state.minPass.has(id)) return false;
  }
  return true;
}

function recomputeAllowed() {
  state.allowed = new Set(graph.filterNodes((n) => isNodeAllowed(n)));
}

/**
 * Umbral de tamaño: oculta el `minPct`% de ramos, unidades y estados con menor valor de la medida
 * activa. Se conservan los ancestros de lo que pasa, para poder llegar a ello desplegando.
 */
function computeThreshold() {
  state.minPass = null;
  state.minValue = null;
  if (!state.minPct) return;
  const items = [];
  for (const n of raw.values()) if (THRESHOLD_TYPES.has(n.tipo)) items.push([n.id, measures.magnitude(n, state.sizeBy)]);
  const vals = items.map((x) => x[1]).sort((a, b) => a - b);
  const thr = vals[Math.min(vals.length - 1, Math.floor((vals.length * state.minPct) / 100))];
  const pass = new Set();
  for (const [id, v] of items) {
    if (v <= 0 || v < thr) continue;
    for (let p = id; p && !pass.has(p); p = parentOf(p)) pass.add(p);
  }
  state.minValue = thr;
  state.minPass = pass;
}

/** Tras cambiar filtros, umbral o la vista de flujos. */
function applyFilters() {
  recomputeAllowed();
  if (state.selected && !state.allowed.has(state.selected)) selectNode(null);
  if (state.path && state.path.nodes.some((id) => !state.allowed.has(id))) clearPath();
  updateCounts();
  computeFocus();
  mode.onFilter?.();
  renderer.refresh();
  if (state.selected) renderDetails(state.selected);
  table.refresh();
}

/* ------------------------------------------------------------------ *
 * Vista progresiva: desplegar / contraer
 * ------------------------------------------------------------------ */
/** Vecinos que se mostrarían al desplegar un nodo (respetando filtros). */
function candidatesOf(id) {
  const out = new Set();
  const spend = {}; // relaciones de las capas de gasto: solo las mayores
  graph.forEachEdge(id, (edge, attrs, s, t) => {
    if (!state.filters.edges.has(attrs.tipo)) return;
    const other = s === id ? t : s;
    if (!state.allowed.has(other)) return;
    if (LAYER_OF[attrs.tipo] && attrs.monto) (spend[attrs.tipo] ||= []).push([other, attrs.monto.ejercido]);
    else out.add(other);
  });
  for (const list of Object.values(spend)) {
    if (list.length > LAYER_LIMIT) list.sort((a, b) => b[1] - a[1]).length = LAYER_LIMIT;
    for (const [other] of list) out.add(other);
  }
  return [...out];
}

function hiddenCount(id) {
  let c = 0;
  for (const m of candidatesOf(id)) if (!view.hasNode(m)) c++;
  return c;
}

/** Agrega un nodo a la vista; el modo activo decide dónde aparece. */
function addToView(id, near = null, index = 0, total = 1) {
  if (view.hasNode(id)) return false;
  const a = graph.getNodeAttributes(id);
  const p = mode.place(id, near, index, total);
  view.addNode(id, { ...a, x: p.x, y: p.y });
  graph.forEachEdge(id, (edge, attrs, s, t) => {
    if (!layerOn(attrs.tipo)) return;
    const other = s === id ? t : s;
    if (view.hasNode(other) && !view.hasEdge(edge)) view.addEdgeWithKey(edge, s, t, { ...attrs });
  });
  return true;
}

let batchDepth = 0;

/**
 * Agrupa cambios en la vista. Sigma vuelve a procesar todo el grafo por cada relación que se quita:
 * con miles, la página se congela y la memoria se dispara. Aquí lo procesa una sola vez, al final.
 */
function batch(fn) {
  if (!renderer) return fn();
  if (batchDepth++ === 0) renderer.refresh = () => renderer;
  try {
    return fn();
  } finally {
    if (--batchDepth === 0) {
      delete renderer.refresh; // vuelve el método de sigma
      renderer.refresh({ schedule: true });
    }
  }
}

function removeFromView(id) {
  if (!view.hasNode(id)) return;
  view.dropNode(id);
  mode.remove(id);
  state.expanded.delete(id);
  state.revealers.delete(id);
  if (state.hovered === id) state.hovered = null;
}

function addRevealer(id, by) {
  if (isBase(id)) return;
  if (!state.revealers.has(id)) state.revealers.set(id, new Set());
  state.revealers.get(id).add(by);
}

/** Despliega un nodo. Devuelve los nodos agregados. */
function expand(id, { chain = true } = {}) {
  if (!view.hasNode(id)) return [];
  state.expanded.add(id);
  const cands = candidatesOf(id).sort((a, b) => (raw.get(a).tipo > raw.get(b).tipo ? 1 : -1));
  const fresh = cands.filter((c) => !view.hasNode(c));
  fresh.forEach((c, i) => addToView(c, id, i, fresh.length));
  cands.forEach((c) => addRevealer(c, id));
  // Si solo aparece un hijo jerárquico con dependencias propias (p. ej. la "Secretaría" de un ramo),
  // desplegarlo también para ahorrar un clic.
  let added = [...fresh];
  if (chain) {
    const kids = fresh.filter((c) => parentOf(c) === id);
    if (kids.length === 1 && !isFunc(raw.get(kids[0])) && hiddenCount(kids[0]) > 0) {
      state.autoBy.set(kids[0], id);
      added = added.concat(kids[0], expand(kids[0], { chain: true }));
    }
  }
  return added;
}

function collapse(id) {
  batch(() => collapseNode(id));
}

function collapseNode(id) {
  state.expanded.delete(id);
  state.autoBy.delete(id);
  const orphans = [];
  for (const [node, set] of state.revealers) {
    if (set.delete(id) && set.size === 0) orphans.push(node);
  }
  for (const node of orphans) {
    if (!view.hasNode(node)) continue;
    collapse(node);
    if (node === state.selected) continue; // no quitar el nodo seleccionado
    removeFromView(node);
  }
}

/** Asegura que un nodo esté en la vista desplegando su ruta jerárquica. */
function ensureVisible(id, depth = 0) {
  if (view.hasNode(id)) return;
  if (!state.allowed.has(id)) {
    allowNode(id);
  }
  const chain = [];
  for (let p = parentOf(id); p; p = parentOf(p)) chain.unshift(p);
  for (const a of chain) {
    if (!view.hasNode(a)) ensureVisible(a, depth + 1);
    if (!state.expanded.has(a) || !view.hasNode(id)) expand(a, { chain: false });
  }
  if (view.hasNode(id)) return;
  // Sin padre jerárquico (leyes, estados): mostrarlo junto a un vecino visible
  let anchor = candidatesOf(id).find((m) => view.hasNode(m));
  if (!anchor && depth < 3) {
    anchor = candidatesOf(id).find((m) => isBase(m)) || candidatesOf(id)[0];
    if (anchor) ensureVisible(anchor, depth + 1);
  }
  addToView(id, anchor);
  if (anchor) addRevealer(id, anchor);
  else addRevealer(id, "__pin");
}

function addBaseNodes() {
  // Poderes y, alrededor de cada uno, sus ramos
  for (const p of PODER_ORDER) {
    const id = `poder:${p}`;
    if (!graph.hasNode(id) || !state.allowed.has(id)) continue;
    addToView(id);
    const ramos = graph.outNeighbors(id).filter((r) => raw.get(r).tipo === "ramo" && state.allowed.has(r));
    ramos.forEach((r, i) => addToView(r, id, i, ramos.length));
  }
  // Ramos que no cuelguen de un poder (por si acaso)
  graph.forEachNode((id) => {
    if (isBase(id) && state.allowed.has(id)) addToView(id);
  });
  addLayerRoots();
}

/** Punto de partida de cada capa encendida: las finalidades del gasto o los estados. */
function addLayerRoots() {
  for (const [layer, tipo] of [["funcion", "finalidad"], ["estado", "entidad_federativa"]]) {
    if (!state.layers.has(layer)) continue;
    const ids = [...state.allowed].filter((id) => raw.get(id).tipo === tipo);
    ids.forEach((id, i) => {
      addToView(id, null, i, ids.length);
      addRevealer(id, LAYER);
    });
  }
}

/** Solo los nodos iniciales, sin nada desplegado. */
function clearView() {
  batch(() => {
    for (const id of view.nodes()) if (!isBase(id)) removeFromView(id);
  });
  state.expanded.clear();
  state.revealers.clear();
  state.autoBy.clear();
  state.allShown = false;
}

function resetView() {
  clearView();
  mode.reset();
  addBaseNodes();
  afterStructureChange({ alpha: 0.8 });
}

function showAll() {
  // Recorrido en anchura desde los nodos visibles, para que cada nodo nazca junto a quien lo revela
  const queue = view.nodes();
  const seen = new Set(queue);
  while (queue.length) {
    const id = queue.shift();
    const cands = candidatesOf(id);
    const fresh = cands.filter((c) => !seen.has(c));
    fresh.forEach((c, i) => {
      seen.add(c);
      addToView(c, id, i, fresh.length);
      queue.push(c);
    });
    cands.forEach((c) => addRevealer(c, id));
    state.expanded.add(id);
  }
  state.allShown = true;
  afterStructureChange({ alpha: 1, preTicks: 220 });
}

function updateCounts() {
  view.updateEachNodeAttributes(
    (id, a) => {
      a.more = state.expanded.has(id) ? 0 : hiddenCount(id);
      return a;
    },
    // sin "hints": obliga a sigma a reindexar (puede haber nodos recién agregados)
  );
  $("#view-status").textContent = `Mostrando ${formatInt(shownCount())} de ${formatInt(availableCount())} nodos${state.flowsOnly ? " · flujos de dinero" : ""}`;
}

/** Nodos de la vista que los filtros (umbral incluido) dejan ver. */
function shownCount() {
  let c = 0;
  view.forEachNode((id) => {
    if (state.allowed.has(id)) c++;
  });
  return c;
}

/** Tras agregar o quitar nodos. `opts` son pistas para el modo (p. ej. energía de la simulación). */
function afterStructureChange(opts = {}) {
  updateCounts();
  computeFocus();
  mode.update(opts);
  // Cambió el foco: todos los nodos y relaciones deben recalcular si van atenuados
  renderer?.refresh();
}

/* ------------------------------------------------------------------ *
 * Foco (hover / selección)
 * ------------------------------------------------------------------ */
function isShown(id) {
  return view.hasNode(id) && state.allowed.has(id);
}

/**
 * Cascada de un nodo: su cadena de ancestros y todos sus descendientes visibles. Solo se atenúan
 * las ramas hermanas (y las de sus ancestros); en un poder, solo los otros poderes y lo suyo.
 */
function cascadeOf(node) {
  const set = new Set([node]);
  for (let p = parentOf(node); p; p = parentOf(p)) if (isShown(p)) set.add(p);
  const stack = [node];
  const seen = new Set(stack);
  while (stack.length) {
    const id = stack.pop();
    graph.forEachOutEdge(id, (edge, attrs, s, child) => {
      if (!attrs.jerarquico || seen.has(child)) return;
      seen.add(child);
      if (isShown(child)) set.add(child);
      stack.push(child);
    });
  }
  return set;
}

/**
 * El foco (lo que atenúa al resto) es solo el nodo seleccionado con clic. Pasar el cursor no atenúa:
 * al recorrer varios nodos, toda la pantalla parpadearía.
 */
function computeFocus() {
  state.focus = state.selected && isShown(state.selected) ? state.selected : null;
  state.focusSet = new Set();
  state.cascade = new Set();
  if (!state.focus) return;
  state.cascade = cascadeOf(state.focus);
  for (const id of state.cascade) state.focusSet.add(id);
  const addNeighbors = (id) =>
    view.forEachEdge(id, (edge, attrs, s, t) => {
      if (!state.filters.edges.has(attrs.tipo)) return;
      const other = s === id ? t : s;
      if (isShown(other)) state.focusSet.add(other);
    });
  addNeighbors(state.focus);
  for (const id of state.extra) if (isShown(id)) state.focusSet.add(id);
}

function nodeReducer(node, data) {
  const res = { ...data };
  if (!state.allowed.has(node)) {
    res.hidden = true;
    return res;
  }
  if (state.focus) {
    if (state.focusSet.has(node)) {
      res.zIndex = 2;
    } else {
      res.color = dimColor(data.color);
      res.label = "";
      res.forceLabel = false;
      res.zIndex = 0;
    }
  } else if (state.path) {
    // Ruta: sus nodos con nombre; el resto, atenuado
    if (state.path.nodeSet.has(node)) {
      res.label = data.label;
      res.highlighted = true;
      res.forceLabel = true;
      res.showLabel = true;
      res.zIndex = 3;
    } else {
      res.color = dimColor(data.color);
      res.label = "";
      res.forceLabel = false;
      res.zIndex = 0;
    }
  }
  if (node === state.hovered) {
    // El nodo bajo el cursor se resalta, sin tocar a los demás; su nombre ya va en el recuadro
    res.color = data.color;
    res.size = Math.max(res.size, HOVER_RADIUS / renderer.scaleSize(1));
    res.highlighted = true;
    res.zIndex = 3;
  }
  if (node === state.selected) {
    // El nombre en el lienzo es exclusivo del nodo seleccionado (clic)
    res.label = data.label;
    res.highlighted = true;
    res.forceLabel = true;
    res.showLabel = true;
    res.zIndex = 3;
  }
  return res;
}

function edgeReducer(edge, data) {
  const res = { ...data };
  if (!state.filters.edges.has(data.tipo)) {
    res.hidden = true;
    return res;
  }
  const [s, t] = view.extremities(edge);
  if (state.focus) {
    const inExtra = (state.extra.has(s) || state.extra.has(t)) && state.focusSet.has(s) && state.focusSet.has(t);
    if (s === state.focus || t === state.focus || inExtra) {
      res.color = EDGE_COLORS[data.tipo];
      res.size = Math.max(data.size, 1.4) * 1.4;
      res.type = "arrow";
      res.zIndex = 1;
    } else if (data.jerarquico && state.cascade.has(s) && state.cascade.has(t)) {
      // Resto de la cascada (abuelos, nietos…): color normal, sin atenuar
      res.zIndex = 1;
    } else {
      res.color = theme.fadedEdge;
      res.zIndex = 0;
    }
  } else if (state.path) {
    if (state.path.edgeSet.has(edge)) {
      res.color = EDGE_COLORS[data.tipo];
      res.size = Math.max(data.size, 2) * 1.6;
      res.type = "arrow";
      res.zIndex = 2;
    } else {
      res.color = theme.fadedEdge;
      res.zIndex = 0;
    }
  }
  if (state.hovered && (s === state.hovered || t === state.hovered) && !state.path?.edgeSet.has(edge)) {
    // Relaciones directas del nodo bajo el cursor. Las de jerarquía son grises: van en un tono más
    // fuerte, porque con el suyo casi no se distinguen de las demás. En los poderes no: son decenas
    // de líneas a la vez y sería un destello
    const strong = raw.get(state.hovered).tipo !== "poder";
    res.color = strong && data.jerarquico ? theme.muted : EDGE_COLORS[data.tipo];
    res.size = strong ? Math.max(data.size * 1.4, HOVER_EDGE / renderer.scaleSize(1)) : data.size * 1.4;
    res.type = "arrow";
    res.zIndex = 2;
  }
  if (edge === state.hoveredEdge) {
    res.color = EDGE_COLORS[data.tipo];
    res.size = Math.max(data.size, 1.5) * 2;
    res.type = "arrow";
    res.zIndex = 3;
  }
  return res;
}

/** Partículas de una relación con monto: solo si está a la vista y no atenuada. */
function flowStyle(edge, attrs) {
  // Las capas de gasto son un desglose, no dinero que pase de un ente a otro
  if (table?.isOpen || LAYER_OF[attrs.tipo] || !state.filters.edges.has(attrs.tipo)) return null;
  const [s, t] = view.extremities(edge);
  if (!state.allowed.has(s) || !state.allowed.has(t)) return null;
  const near = state.hovered && (s === state.hovered || t === state.hovered);
  if (near) return { color: EDGE_COLORS[attrs.tipo], alpha: 0.9 };
  if (state.focus && s !== state.focus && t !== state.focus) return null;
  if (!state.focus && state.path && !state.path.edgeSet.has(edge)) return null;
  return { color: EDGE_COLORS[attrs.tipo], alpha: 0.9 };
}

/* ------------------------------------------------------------------ *
 * Etiquetas: solo del nodo seleccionado y de los poderes (el cursor muestra el recuadro)
 * ------------------------------------------------------------------ */
let viewCenter = null; // centro del layout en pantalla (para las etiquetas radiales)

/**
 * Etiqueta con halo y contador "+N" de conexiones ocultas. En el modo radial se escribe a lo largo
 * del radio, hacia fuera; en el lado izquierdo se voltea para leerse de izquierda a derecha. Las del
 * anillo de afuera (la clasificación del gasto) van hacia dentro, para que no se corten.
 */
function drawLabel(ctx, data, settings) {
  if (!data.label) return;
  const size = data.labelSize || settings.labelSize;
  const weight = data.labelWeight || settings.labelWeight;
  ctx.save();
  ctx.font = `${weight} ${size}px ${settings.labelFont}`;
  ctx.translate(data.x, data.y);
  let left = false; // el texto va a la izquierda del nodo
  if (mode.radialLabels && viewCenter) {
    const ang = Math.atan2(data.y - viewCenter.y, data.x - viewCenter.x);
    const turned = Math.cos(ang) < 0;
    ctx.rotate(turned ? ang + Math.PI : ang);
    left = turned !== isFunc(data);
  }
  const off = data.size + 5;
  const w = ctx.measureText(data.label).width;
  const x = left ? -off - w : off;
  ctx.lineJoin = "round";
  ctx.lineWidth = 4;
  ctx.strokeStyle = theme.halo;
  ctx.strokeText(data.label, x, size / 3);
  ctx.fillStyle = theme.label;
  ctx.fillText(data.label, x, size / 3);
  if (data.more > 0) {
    const text = `+${data.more}`;
    const fs = Math.max(10, size - 2);
    ctx.font = `600 ${fs}px ${settings.labelFont}`;
    const pw = ctx.measureText(text).width + 10;
    const ph = fs + 6;
    const px = left ? x - 6 - pw : x + w + 6;
    ctx.fillStyle = theme.accent;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(px, -ph / 2, pw, ph, ph / 2);
    else ctx.rect(px, -ph / 2, pw, ph);
    ctx.fill();
    ctx.fillStyle = theme.halo;
    ctx.fillText(text, px + 5, fs / 3);
  }
  ctx.restore();
}

function drawHover(ctx, data, settings) {
  ctx.beginPath();
  ctx.arc(data.x, data.y, data.size + 3, 0, Math.PI * 2);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = theme.label;
  ctx.stroke();
  if (data.showLabel) drawLabel(ctx, data, settings);
}

/* ------------------------------------------------------------------ *
 * Capa de fondo (debajo de las aristas): lo que dibuje el modo y un anillo
 * alrededor de los nodos que tienen conexiones por desplegar
 * ------------------------------------------------------------------ */
let backdropCtx = null;
let fontFamily = "sans-serif";

function drawBackdrop() {
  if (!backdropCtx) return;
  const { width, height } = renderer.getDimensions();
  const ctx = backdropCtx;
  ctx.clearRect(0, 0, width, height);
  mode.drawBackdrop?.(ctx, renderer, fontFamily);

  ctx.lineWidth = 1.75;
  // Con la escala de ejecución (que usa azules) el anillo va en gris para no confundirse con un dato
  ctx.strokeStyle = state.colorBy === "ejecucion" ? theme.muted : theme.accent;
  view.forEachNode((id, a) => {
    if (!a.more || !state.allowed.has(id) || id === state.selected) return;
    if (state.focus && !state.focusSet.has(id)) return;
    const d = renderer.getNodeDisplayData(id);
    if (!d || d.hidden) return;
    const p = renderer.framedGraphToViewport(d);
    const r = renderer.scaleSize(d.size) + 3;
    if (p.x < -r || p.y < -r || p.x > width + r || p.y > height + r) return;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.stroke();
  });
}

/* ------------------------------------------------------------------ *
 * Sigma
 * ------------------------------------------------------------------ */
function waitForSize(el) {
  return new Promise((resolve) => {
    const check = () => (el.clientWidth > 0 && el.clientHeight > 0 ? resolve() : requestAnimationFrame(check));
    check();
  });
}

function createRenderer() {
  const container = $("#graph");
  fontFamily = getComputedStyle(document.body).fontFamily;
  renderer = new Sigma(view, container, {
    allowInvalidContainer: true,
    nodeReducer,
    edgeReducer,
    zIndex: true,
    renderEdgeLabels: false,
    enableEdgeEvents: true, // recuadro al pasar el cursor por una relación
    labelFont: fontFamily,
    // Sin etiquetas automáticas: solo las forzadas (poderes, seleccionado) y la del cursor
    labelRenderedSizeThreshold: 1e6,
    defaultDrawNodeLabel: drawLabel,
    defaultDrawNodeHover: drawHover,
    minEdgeThickness: 1,
    minCameraRatio: 0.08,
    maxCameraRatio: MAX_ZOOM_OUT,
    stagePadding: 20,
  });
  // Marco de coordenadas fijo (1 unidad ≈ 1 px con zoom 1): la vista no "salta" al agregar nodos.
  const w = container.clientWidth, h = container.clientHeight;
  renderer.setCustomBBox({ x: [-w / 2, w / 2], y: [-h / 2, h / 2] });

  renderer.createCanvasContext("backdrop", { beforeLayer: "edges" });
  // Antes del primer resize, para que sigma le dé el tamaño del contenedor
  flows = createFlowLayer({ renderer, view, style: flowStyle });
  renderer.resize(true);
  backdropCtx = renderer.getCanvases().backdrop.getContext("2d");
  renderer.on("beforeRender", () => {
    viewCenter = renderer.graphToViewport({ x: 0, y: 0 });
  });
  renderer.on("afterRender", drawBackdrop);
  renderer.refresh();

  new ResizeObserver(() => {
    if (container.clientWidth && container.clientHeight) renderer.resize().refresh();
  }).observe(container);

  const hit = createHitTest({ renderer, view, isShown });

  const tooltip = $("#tooltip");
  const showTooltip = (node, x, y) => {
    const n = raw.get(node);
    const b = budgetOf(n);
    const metric = state.metric;
    let amount = b ? `${METRIC_LABELS[metric]}: <b>${formatMoney(b[metric])}</b>` : "";
    if (!MONEY_METRICS.includes(state.sizeBy)) {
      const v = measures.valueOf(n, state.sizeBy);
      if (v !== null) amount += `${amount ? "<br>" : ""}${MEASURES[state.sizeBy].short}: <b>${measures.format(state.sizeBy, v)}</b>`;
    }
    const exec = state.colorBy === "ejecucion" && b ? execText(b) : "";
    const metaTxt = [NODE_TYPE_LABELS[n.tipo], n.poder && PODER_LABELS[n.poder]].filter(Boolean).join(" · ");
    const more = state.expanded.has(node) ? 0 : hiddenCount(node);
    const hint = more
      ? `Clic para ver ${formatInt(more)} ${more === 1 ? "conexión" : "conexiones"}`
      : state.expanded.has(node) && node === state.selected
        ? "Clic para ocultar sus conexiones"
        : "";
    tooltip.innerHTML = `<div class="t-name">${escapeHtml(displayName(n))}</div>
      <div class="t-meta">${escapeHtml(metaTxt)}</div>
      ${amount ? `<div class="t-amount">${amount}</div>` : ""}
      ${exec ? `<div class="t-exec"><span class="exec-sw" style="background:${graph.getNodeAttribute(node, "color")}"></span>${exec}</div>` : ""}
      ${hint ? `<div class="t-hint">${hint}</div>` : ""}`;
    tooltip.hidden = false;
    positionTooltip(x, y);
  };
  const positionTooltip = (x, y) => {
    const { w, h } = freeArea(); // sin lo que tapa el panel de detalle
    const tw = tooltip.offsetWidth;
    const th = tooltip.offsetHeight;
    let left = x + 16;
    let top = y + 16;
    if (left + tw > w - 8) left = x - tw - 16;
    if (top + th > h - 8) top = y - th - 16;
    tooltip.style.left = `${Math.max(8, left)}px`;
    tooltip.style.top = `${Math.max(8, top)}px`;
  };
  const hideTooltip = () => (tooltip.hidden = true);

  // Recuadro de una relación: tipo, origen → destino y, si lleva dinero, sus montos
  const showEdgeTooltip = (edge, x, y) => {
    const a = view.getEdgeAttributes(edge);
    const [s, t] = view.extremities(edge);
    const kind = EDGE_TYPES[a.tipo]?.label || a.tipo;
    const verb = EDGE_STEP[a.tipo]?.out || "→";
    let extra = "";
    if (a.monto) {
      const m = a.monto;
      extra = `<div class="t-amount">${METRIC_LABELS[state.metric]}: <b>${formatMoney(m[state.metric])}</b></div>`;
      if (state.metric !== "aprobado" && m.aprobado !== undefined) extra += `<div class="t-meta">Aprobado: ${formatMoney(m.aprobado)}</div>`;
      const ex = execText(m);
      if (ex) extra += `<div class="t-meta">${escapeHtml(ex)}</div>`;
    } else if (a.articulo) extra = `<div class="t-meta">Art. ${escapeHtml(a.articulo)}</div>`;
    tooltip.innerHTML = `<div class="t-kind"><span class="t-line" style="background:${EDGE_COLORS[a.tipo]}"></span>${escapeHtml(kind)}</div>
      <div class="t-name">${escapeHtml(shortLabel(displayName(raw.get(s)), 70))}</div>
      <div class="t-rel">${escapeHtml(verb)}</div>
      <div class="t-name">${escapeHtml(shortLabel(displayName(raw.get(t)), 70))}</div>${extra}`;
    tooltip.hidden = false;
    positionTooltip(x, y);
  };

  renderer.on("enterNode", ({ node, event }) => {
    if (state.dragged) return;
    state.hoveredEdge = null;
    renderer.hoveredEdge = null; // para que sigma avise de nuevo al volver del nodo a la relación
    state.hovered = node;
    container.classList.add("hovering");
    showTooltip(node, event.x, event.y);
    renderer.refresh({ skipIndexation: true });
  });
  renderer.on("leaveNode", () => {
    if (state.dragged) return;
    state.hovered = null;
    container.classList.remove("hovering");
    hideTooltip();
    renderer.refresh({ skipIndexation: true });
  });
  renderer.on("clickNode", ({ node }) => {
    if (state.dragMoved) return;
    hideTooltip();
    if (node === state.selected) toggleExpand(node);
    else selectNode(node, { camera: "cluster" });
  });
  const clickOutside = () => {
    if (state.picking) return cancelPicking();
    if (state.path) return clearPath();
    if (state.selected) selectNode(null);
  };
  renderer.on("clickStage", clickOutside);
  renderer.on("clickEdge", clickOutside);
  renderer.on("enterEdge", ({ edge, event }) => {
    if (state.dragged || state.hovered) return;
    state.hoveredEdge = edge;
    container.classList.add("hovering");
    showEdgeTooltip(edge, event.x, event.y);
    renderer.refresh({ skipIndexation: true });
  });
  renderer.on("leaveEdge", () => {
    if (!state.hoveredEdge) return;
    state.hoveredEdge = null;
    if (!state.hovered) {
      container.classList.remove("hovering");
      hideTooltip();
    }
    renderer.refresh({ skipIndexation: true });
  });

  // Arrastrar nodos
  renderer.on("downNode", ({ node, event }) => {
    // Con la tolerancia no basta estar cerca: ahí se mueve el mapa, no el nodo
    if (!hit.touches(node, event)) return;
    state.dragged = node;
    state.dragMoved = false;
  });
  renderer.on("moveBody", ({ event }) => {
    if (state.dragged) {
      const p = renderer.viewportToGraph(event);
      mode.drag(state.dragged, p.x, p.y);
      state.dragMoved = true;
      container.classList.add("dragging");
      hideTooltip();
      event.preventSigmaDefault();
      event.original.preventDefault();
      event.original.stopPropagation();
    } else if (state.hovered || state.hoveredEdge) positionTooltip(event.x, event.y);
  });
  const endDrag = () => {
    if (!state.dragged) return;
    mode.dragEnd(state.dragged);
    state.dragged = null;
    container.classList.remove("dragging");
    setTimeout(() => (state.dragMoved = false), 0);
  };
  renderer.on("upNode", endDrag);
  renderer.on("upStage", endDrag);
  renderer.on("upEdge", endDrag);
}

/* ------------------------------------------------------------------ *
 * Cámara
 * ------------------------------------------------------------------ */
/** Zona libre del contenedor (descontando el panel de detalle). */
function freeArea() {
  const container = $("#graph");
  const cr = container.getBoundingClientRect();
  const panel = $("#details");
  let w = cr.width, h = cr.height, shiftX = 0, shiftY = 0;
  if (!panel.hidden) {
    const pr = panel.getBoundingClientRect();
    if (pr.width < cr.width * 0.9) {
      const cover = Math.max(0, cr.right - pr.left);
      w -= cover;
      shiftX = cover / 2;
    } else {
      const cover = Math.max(0, cr.bottom - pr.top);
      h -= cover;
      shiftY = cover / 2;
    }
  }
  return { w, h, shiftX, shiftY };
}

/**
 * Estado de cámara que encuadra `ids` (posiciones finales según el modo activo).
 * `screenPad`: margen extra en píxeles de pantalla (el de base se encoge al alejar la cámara).
 */
function cameraTarget(ids, { screenPad = 0 } = {}) {
  const pts = ids
    .filter((id) => view.hasNode(id) && mode.posOf(id))
    .map((id) => ({ ...mode.posOf(id), s: view.getNodeAttribute(id, "size") }));
  if (!pts.length) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x - p.s);
    maxX = Math.max(maxX, p.x + p.s);
    minY = Math.min(minY, p.y - p.s);
    maxY = Math.max(maxY, p.y + p.s);
  }
  const camera = renderer.getCamera();
  const { w, h, shiftX, shiftY } = freeArea();
  // Proyección con zoom 1 para medir cuántos píxeles ocupa la caja
  const base = { ...camera.getState(), ratio: 1 };
  const a = renderer.graphToViewport({ x: minX, y: minY }, { cameraState: base });
  const b = renderer.graphToViewport({ x: maxX, y: maxY }, { cameraState: base });
  const PAD = 110; // margen para la etiqueta del nodo seleccionado
  const pw = Math.abs(b.x - a.x) + 2 * PAD;
  const ph = Math.abs(b.y - a.y) + 2 * PAD;
  let ratio = Math.max(pw / Math.max(200, w - 2 * screenPad), ph / Math.max(200, h - 2 * screenPad));
  ratio = Math.min(Math.max(ratio, mode.minRatio), MAX_ZOOM_OUT);
  const center = renderer.graphToViewport({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, { cameraState: base });
  const c = renderer.viewportToFramedGraph(center, { cameraState: base });
  const target = { x: c.x, y: c.y, ratio, angle: camera.angle };
  if (shiftX || shiftY) {
    const { width, height } = renderer.getDimensions();
    const o1 = renderer.viewportToFramedGraph({ x: width / 2, y: height / 2 }, { cameraState: target });
    const o2 = renderer.viewportToFramedGraph({ x: width / 2 + shiftX, y: height / 2 + shiftY }, { cameraState: target });
    target.x += o2.x - o1.x;
    target.y += o2.y - o1.y;
  }
  return target;
}

/** zoomIn=false: solo aleja si hace falta (no acerca de golpe). */
function frameNodes(ids, { zoomIn = true, duration = 700, screenPad = 0 } = {}) {
  const target = cameraTarget(ids, { screenPad });
  if (!target) return;
  const camera = renderer.getCamera();
  if (!zoomIn) target.ratio = Math.max(target.ratio, camera.ratio);
  if (duration) camera.animate(target, { duration });
  else camera.setState(target);
}

function frameAll(opts) {
  frameNodes(view.filterNodes((n) => state.allowed.has(n)), opts);
}

/**
 * Encuadra el foco de un nodo: lo imprescindible (`must`) y, de lo opcional (`may`),
 * solo lo que no obligue a alejar la cámara más allá de lo legible.
 */
function frameFocus(node, added = [], opts = {}) {
  const { must, may, readable = Infinity } = mode.focusIds(node, added);
  const ids = [...must];
  const limit = Math.max(readable, cameraTarget(must)?.ratio || 0);
  for (const m of may) {
    const t = cameraTarget([...ids, m]);
    if (t && t.ratio <= limit) ids.push(m);
  }
  frameNodes(ids, opts);
}

/* ------------------------------------------------------------------ *
 * Tipo de visualización
 * ------------------------------------------------------------------ */
function setMode(name) {
  if (!modes[name]) name = DEFAULT_MODE;
  if (mode && mode.name === name) return;
  const prev = mode;
  prev?.deactivate();
  mode = modes[name];
  mode.activate({ from: prev?.name });
  document.body.dataset.mode = name;
  syncViewButtons();
  $("#mode-hint").innerHTML = MODE_HINTS[name];
  try {
    if (!EMBED) localStorage.setItem("vista", name);
  } catch {}
  if (!prev || !renderer) return;
  afterStructureChange({ alpha: 1 });
  renderer.refresh();
  writeHash();
  mode.whenSettled(() => (state.selected ? frameFocus(state.selected, [...state.extra]) : frameAll({ zoomIn: true })));
}

function currentView() {
  return table?.isOpen ? TABLE : mode.name;
}

function syncViewButtons() {
  const v = currentView();
  document.querySelectorAll(".mode-switch [data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === v)));
  // El orden solo existe en los anillos del radial; en las otras vistas el botón queda sin marcar
  const sorted = state.sorted && v === "radial";
  $("#btn-sort").setAttribute("aria-pressed", String(sorted));
  $("#sort-hint").hidden = !sorted;
}

/** Cambia entre los modos del grafo y la tabla. */
function setView(name) {
  if (name === "radial" && state.flowsOnly) setFlowsOnly(false, { camera: false });
  if (name === TABLE) {
    if (table.isOpen) return;
    table.open();
    flows?.setPaused(true);
    document.body.dataset.view = TABLE;
    $("#tooltip").hidden = true;
    syncViewButtons();
    writeHash();
    return;
  }
  const wasTable = table?.isOpen;
  if (wasTable) {
    table.close();
    flows?.setPaused(false);
    document.body.dataset.view = "grafo";
  }
  setMode(name);
  syncViewButtons();
  if (wasTable) {
    writeHash();
    renderer.refresh();
  }
}

/* ------------------------------------------------------------------ *
 * Color de los nodos: por poder o por ejecución del presupuesto
 * ------------------------------------------------------------------ */
function setColorBy(value) {
  value = value === "ejecucion" ? "ejecucion" : "poder";
  $("#color-select").value = value;
  document.body.dataset.color = value;
  if (value === state.colorBy) return;
  state.colorBy = value;
  applyColors();
  if (renderer) writeHash();
}

/** Recalcula el color de todos los nodos (cambio de criterio o de tema claro/oscuro). */
function applyColors() {
  const upd = (id, attrs) => ({ ...attrs, color: colorOf(raw.get(id)) });
  graph.updateEachNodeAttributes(upd, { attributes: ["color"] });
  view.updateEachNodeAttributes(upd, { attributes: ["color"] });
  renderLegend();
  if (state.selected) renderDetails(state.selected);
  table?.refresh();
}

function renderLegend() {
  const wrap = $("#exec-legend-wrap");
  wrap.hidden = state.colorBy !== "ejecucion";
  if (wrap.hidden) return;
  const counts = {};
  for (const n of raw.values()) {
    if (!isAvailable(n)) continue;
    const k = n.tipo === "ley" ? "sinDato" : execInfo(budgetOf(n)).key;
    counts[k] = (counts[k] || 0) + 1;
  }
  const item = (bin) => `<li><span class="swatch" style="background:${execColor(bin.key)}"></span>
    <span class="name">${escapeHtml(execLabel(bin.key))}</span><span class="count">${formatInt(counts[bin.key] || 0)}</span></li>`;
  $("#exec-legend").innerHTML =
    `<li class="arm">Subejercicio</li>${EXEC_BINS.slice(0, 3).map(item).join("")}` +
    item(EXEC_BINS[3]) +
    `<li class="arm">Sobreejercicio</li>${EXEC_BINS.slice(4).map(item).join("")}` +
    `<li class="arm">Otros</li>${item(EXEC_SPECIAL.sinAprobado)}${item(EXEC_SPECIAL.sinDato)}`;
}

/* ------------------------------------------------------------------ *
 * Enlace (#vista=radial&nodo=ramo:12&color=ejecucion)
 * ------------------------------------------------------------------ */
function readHash() {
  const out = {};
  const v = location.hash.match(/vista=([a-z]+)/);
  if (v) out.vista = v[1];
  const c = location.hash.match(/color=([a-z]+)/);
  out.color = c ? c[1] : null;
  const m = location.hash.match(/nodo=([^&]+)/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    out.nodo = graph.hasNode(id) ? id : null;
  } else out.nodo = null;
  const t = location.hash.match(/tam=([a-zA-Z]+)/);
  out.tam = t && MEASURES[t[1]] ? t[1] : "ejercido";
  const mn = location.hash.match(/min=(\d+)/);
  out.min = mn ? Number(mn[1]) : 0;
  out.orden = /(?:^#|&)orden=1(?:&|$)/.test(location.hash);
  out.flujos = /(?:^#|&)flujos=1(?:&|$)/.test(location.hash);
  const cp = location.hash.match(/capas=([a-z,]+)/);
  out.capas = cp ? cp[1].split(",").filter((k) => LAYERS[k]) : [];
  const r = location.hash.match(/ruta=([^&]+)/);
  out.ruta = null;
  if (r) {
    const ends = r[1].split(",").map(decodeURIComponent);
    if (ends.length === 2 && ends.every((id) => graph.hasNode(id))) out.ruta = ends;
  }
  return out;
}

function hashFor({ embed = EMBED } = {}) {
  const parts = [`vista=${currentView()}`];
  if (state.selected) parts.push(`nodo=${encodeURIComponent(state.selected)}`);
  if (state.path) parts.push(`ruta=${encodeURIComponent(state.path.from)},${encodeURIComponent(state.path.to)}`);
  if (state.colorBy !== "poder") parts.push(`color=${state.colorBy}`);
  if (state.sizeBy !== "ejercido") parts.push(`tam=${state.sizeBy}`);
  if (state.minPct) parts.push(`min=${state.minPct}`);
  if (state.sorted && mode.name === "radial") parts.push("orden=1");
  if (state.layers.size) parts.push(`capas=${Object.keys(LAYERS).filter((k) => state.layers.has(k)).join(",")}`);
  if (state.flowsOnly) parts.push("flujos=1");
  if (embed) parts.push("embed=1");
  return `#${parts.join("&")}`;
}

/** Enlace al estado actual (vista, nodo y color); `embed` para el <iframe>. */
function shareLink(embed = false) {
  return location.origin + location.pathname + hashFor({ embed });
}

function writeHash() {
  history.replaceState(null, "", hashFor());
  if (EMBED) $("#embed-link").href = shareLink(false);
}

/* ------------------------------------------------------------------ *
 * Imagen PNG de la vista actual
 * ------------------------------------------------------------------ */
function downloadPng({ source } = {}) {
  const viewName =
    ({ radial: "Vista radial", vinculos: "Vista de vínculos" }[mode.name] || "Vista") + (state.flowsOnly ? " · Flujos de dinero" : "");
  const colorName = state.colorBy === "ejecucion" ? "Color: ejecución del presupuesto (ejercido vs. aprobado)" : "Color: poder";
  const sel = state.selected
    ? ` · Seleccionado: ${displayName(raw.get(state.selected))}`
    : state.path
      ? ` · Ruta: ${raw.get(state.path.from).nombre} → ${raw.get(state.path.to).nombre}`
      : "";
  const sizeName =
    (state.sizeBy !== "ejercido" ? ` · Tamaño: ${MEASURES[state.sizeBy].label.toLowerCase()}` : "") +
    (state.sorted && mode.name === "radial" ? " · De menor a mayor (manecillas del reloj)" : "") +
    (state.minPct ? ` · Sin el ${state.minPct}% más pequeño` : "") +
    (state.layers.size ? ` · ${Object.keys(LAYERS).filter((k) => state.layers.has(k)).map((k) => LAYERS[k].label).join(" y ")}` : "");
  const legend =
    state.colorBy === "ejecucion"
      ? [...EXEC_BINS, EXEC_SPECIAL.sinAprobado].map((b) => ({ color: execColor(b.key), label: execLabel(b.key) }))
      : [
          ...PODER_ORDER.map((p) => ({ color: PODER_COLORS[p], label: PODER_LABELS[p] })),
          { color: TYPE_COLORS.entidad_federativa, label: NODE_TYPE_PLURAL.entidad_federativa },
          { color: TYPE_COLORS.ley, label: NODE_TYPE_PLURAL.ley },
          ...(state.layers.has("funcion") ? [{ color: TYPE_COLORS.funcion, label: NODE_TYPE_PLURAL.funcion }] : []),
        ];
  const css = getComputedStyle(document.documentElement);
  const slugOf = (id) => id.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  const slug = state.selected
    ? "-" + slugOf(state.selected)
    : state.path
      ? `-ruta-${slugOf(state.path.from)}-${slugOf(state.path.to)}`
      : state.flowsOnly
        ? "-flujos"
        : "";
  return exportPng(renderer, {
    title: "Gobierno de México 2025 · Poderes, ramos y presupuesto",
    subtitle: `${viewName} · ${colorName}${sizeName}${sel} · ${formatInt(shownCount())} de ${formatInt(availableCount())} nodos`,
    legend,
    source: source || `Fuente: Cuenta Pública 2025 · ${location.host}${location.pathname}`,
    filename: `gobierno-mx-2025-${mode.name}${slug}.png`,
    area: { width: freeArea().w, height: freeArea().h },
    colors: {
      background: theme.halo,
      band: css.getPropertyValue("--surface").trim(),
      border: theme.border,
      ink: theme.label,
      muted: theme.muted,
    },
  });
}

/* ------------------------------------------------------------------ *
 * Selección y panel de detalle
 * ------------------------------------------------------------------ */
/**
 * Selecciona un nodo: lo hace visible (desplegando su ruta), despliega sus conexiones
 * y abre el panel. camera: "cluster" (encuadra su foco) | "none".
 */
function selectNode(node, { camera = "cluster", updateHash = true, expandIt = true } = {}) {
  if (node && !graph.hasNode(node)) node = null;
  // Eligiendo el destino de una ruta: el nodo elegido (clic, búsqueda o panel) es el destino
  if (state.picking) {
    if (node && node !== state.picking) {
      showPath(state.picking, node);
      return;
    }
    cancelPicking();
    if (!node) return;
  }
  if (state.path) {
    clearPath({ silent: true });
    if (!node) {
      $("#details").hidden = true;
      afterStructureChange({ alpha: 0.4 });
      if (updateHash) writeHash();
      return;
    }
  }
  if (node && !state.allowed.has(node)) allowNode(node);
  const prev = state.selected;
  state.selected = node;
  state.extra = new Set();
  if (node && node !== prev) batch(() => collapseOutside(node));
  if (node) {
    ensureVisible(node);
    if (expandIt && !state.expanded.has(node)) {
      const added = expand(node);
      const direct = new Set(view.neighbors(node));
      state.extra = new Set(added.filter((id) => !direct.has(id)));
    }
  }
  // El nodo anterior pudo haberse quedado sin "revelador": ahora sí se puede ocultar
  if (prev && prev !== node && !isBase(prev) && state.revealers.get(prev)?.size === 0 && !state.expanded.has(prev)) {
    removeFromView(prev);
  }
  afterStructureChange({ alpha: 0.5 });
  if (updateHash) writeHash();
  if (!node) {
    $("#details").hidden = true;
    return;
  }
  renderDetails(node);
  if (camera === "cluster") mode.whenSettled(() => frameFocus(node, [...state.extra]));
}

/* ------------------------------------------------------------------ *
 * Ruta entre dos nodos
 * ------------------------------------------------------------------ */
function startPicking(from) {
  state.picking = from;
  const banner = $("#path-banner");
  banner.querySelector(".pb-from").textContent = shortLabel(displayName(raw.get(from)), 48);
  banner.hidden = false;
  $("#search-input").placeholder = "Busca el destino de la ruta…";
}

function cancelPicking() {
  if (!state.picking) return;
  state.picking = null;
  $("#path-banner").hidden = true;
  $("#search-input").placeholder = $("#search-input").dataset.placeholder;
}

/** Muestra la ruta más corta entre dos nodos con los filtros activos. Devuelve false si no hay. */
function showPath(from, to, { updateHash = true, camera = true } = {}) {
  for (const id of [from, to]) if (!state.allowed.has(id)) allowNode(id);
  const res = shortestPath(graph, from, to, {
    nodeOk: (id) => state.allowed.has(id),
    edgeOk: (a) => state.filters.edges.has(a.tipo),
    weightOf: (a) => PATH_WEIGHT[a.tipo] || 1,
  });
  if (!res) {
    toast(`No hay una ruta entre «${shortLabel(raw.get(from).nombre, 40)}» y «${shortLabel(raw.get(to).nombre, 40)}» con los filtros actuales.`);
    return false;
  }
  cancelPicking();
  clearPath({ silent: true });
  // La ruta se muestra sola: se pliega todo lo desplegado y se agregan sus nodos
  state.selected = null;
  state.extra = new Set();
  clearView();
  res.nodes.forEach((id, i) => {
    if (!view.hasNode(id)) addToView(id, res.nodes[i - 1] ?? null);
    addRevealer(id, PATH);
  });
  state.path = { from, to, nodes: res.nodes, edges: res.edges, nodeSet: new Set(res.nodes), edgeSet: new Set(res.edges) };
  afterStructureChange({ alpha: 0.6 });
  renderPath();
  renderer.refresh();
  if (updateHash) writeHash();
  if (camera) mode.whenSettled(() => frameNodes(res.nodes, { zoomIn: true, screenPad: 70 }));
  return true;
}

/** Quita la ruta y los nodos que solo estaban por ella. `silent`: sin redibujar ni tocar el enlace. */
function clearPath({ silent = false } = {}) {
  if (!state.path) return;
  state.path = null;
  batch(() => {
    for (const [id, set] of [...state.revealers]) {
      if (set.delete(PATH) && set.size === 0 && !state.expanded.has(id)) removeFromView(id);
    }
  });
  addLayerRoots();
  if (silent) return;
  $("#details").hidden = true;
  afterStructureChange({ alpha: 0.4 });
  renderer.refresh();
  writeHash();
}

function renderPath() {
  const p = state.path;
  const parts = [];
  const steps = p.edges.length;
  parts.push(`<div class="d-kicker"><svg class="k-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6H14a4 4 0 0 1 0 8h-4a4 4 0 0 0 0 8"/></svg>Ruta entre dos nodos</div>`);
  parts.push(`<h2 id="details-title">${escapeHtml(raw.get(p.from).nombre)} → ${escapeHtml(raw.get(p.to).nombre)}</h2>`);
  parts.push(`<p class="path-sum">${formatInt(steps)} ${steps === 1 ? "relación" : "relaciones"} de distancia. Es la ruta más corta con las relaciones visibles; el fundamento legal cuenta doble${state.layers.size ? " y el desglose del gasto, triple," : ""} para preferir la jerarquía y el dinero.</p>`);
  parts.push(`<div class="action-row">
    <button type="button" class="action-btn" data-action="reverse-path">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3"/></svg>Invertir</button>
    <button type="button" class="action-btn" data-action="clear-path">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>Quitar ruta</button></div>`);
  const items = [];
  p.nodes.forEach((id, i) => {
    if (i > 0) {
      const e = p.edges[i - 1];
      const a = graph.getEdgeAttributes(e);
      const fwd = graph.source(e) === p.nodes[i - 1];
      const verb = (EDGE_STEP[a.tipo] || { out: a.tipo, in: a.tipo })[fwd ? "out" : "in"];
      const extra = a.monto ? ` · ${formatMoney(a.monto[state.metric])} ${METRIC_LABELS[state.metric].toLowerCase()}` : a.articulo ? ` · Art. ${a.articulo}` : "";
      items.push(`<li class="step-rel"><span class="step-line" style="background:${EDGE_COLORS[a.tipo]}"></span>${escapeHtml(verb + extra)}</li>`);
    }
    items.push(nodeButton(id, NODE_TYPE_LABELS[raw.get(id).tipo]).replace("<li>", '<li class="step-node">'));
  });
  parts.push(`<ol class="nlist path-steps">${items.join("")}</ol>`);
  const panel = $("#details");
  $("#details-body").innerHTML = parts.join("");
  panel.hidden = false;
  panel.setAttribute("aria-labelledby", "details-title");
  panel.scrollTop = 0;
  panel.dataset.shown = "";
}

/**
 * Ruta que lleva a un nodo: sus ancestros en la jerarquía y, de forma recursiva, los nodos
 * desplegados que lo mostraron (p. ej. Salud → su ley → …).
 */
function pathTo(node) {
  const keep = new Set();
  const stack = [node];
  while (stack.length) {
    const id = stack.pop();
    if (keep.has(id) || !graph.hasNode(id)) continue;
    keep.add(id);
    for (let p = parentOf(id); p; p = parentOf(p)) stack.push(p);
    // Tras "Mostrar todo" con capas, cada nodo lo "muestran" todos los que gastan igual: solo cuenta
    // su jerarquía, o no se plegaría nada
    if (state.allShown && state.layers.size) continue;
    for (const r of state.revealers.get(id) || []) stack.push(r);
  }
  return keep;
}

/** Solo una selección desplegada a la vez: pliega lo que no lleva al nodo nuevo. */
function collapseOutside(node) {
  const keep = pathTo(node);
  state.allShown = false;
  // Lo desplegado en cadena (la "Secretaría" de un ramo) es parte del nodo que lo desplegó
  for (let changed = true; changed; ) {
    changed = false;
    for (const [child, by] of state.autoBy) {
      if (keep.has(by) && !keep.has(child)) {
        keep.add(child);
        changed = true;
      }
    }
  }
  // Lo desplegado debajo del nodo nuevo también se queda: al subir a un ancestro (p. ej. un poder)
  // se sigue viendo su cascada completa
  const inside = (id) => {
    for (let p = id; p; p = parentOf(p)) if (p === node) return true;
    return false;
  };
  for (const id of [...state.expanded]) {
    if (!keep.has(id) && !inside(id) && state.expanded.has(id)) collapse(id);
  }
  // Lo que quedó visible sin nadie que lo muestre (p. ej. la selección anterior) se retira
  for (const [id, set] of [...state.revealers]) {
    if (set.size === 0 && !keep.has(id) && !inside(id) && !state.expanded.has(id) && view.hasNode(id)) removeFromView(id);
  }
}

function toggleExpand(node) {
  if (state.expanded.has(node)) {
    collapse(node);
    state.extra = new Set([...state.extra].filter((id) => view.hasNode(id)));
    afterStructureChange({ alpha: 0.4 });
  } else {
    const added = expand(node);
    if (node === state.selected) {
      const direct = new Set(view.neighbors(node));
      state.extra = new Set(added.filter((id) => !direct.has(id)));
    }
    afterStructureChange({ alpha: 0.6 });
    mode.whenSettled(() => frameFocus(node, added, { zoomIn: false }));
  }
  if (state.selected === node) renderDetails(node);
}

function allowNode(node) {
  const n = raw.get(node);
  const f = state.filters;
  if (!isAvailable(n)) {
    setLayers([...state.layers, "funcion"], { updateHash: false, keepSelection: false });
    toast("Se encendió la capa «En qué se gasta».");
  }
  f.tipo.add(n.tipo);
  if (n.poder && PODER_COLORS[n.poder]) f.poder.add(n.poder);
  const k = tipoUrKey(n);
  if (k) f.tipoUr.add(k);
  // Lo pedido explícitamente (y su ruta jerárquica) se ve aunque no pase el umbral o los flujos
  for (let p = node; p; p = parentOf(p)) state.forced.add(p);
  syncFilterInputs();
  recomputeAllowed();
}

function dotColor(id) {
  return graph.getNodeAttribute(id, "color");
}

function nodeButton(id, value = "", share = null) {
  const n = raw.get(id);
  return `<li><button type="button" data-node="${escapeHtml(id)}" title="${escapeHtml(displayName(n))}">
      <span class="dot" style="background:${dotColor(id)}"></span>
      <span class="n-name">${escapeHtml(displayName(n))}</span>
      ${value ? `<span class="n-val">${escapeHtml(value)}</span>` : ""}
      ${share === null ? "" : shareBar(share)}
    </button></li>`;
}

/** Barra con la parte del total (el porcentaje ya va escrito junto al monto). */
function shareBar(share) {
  return `<span class="n-bar" aria-hidden="true"><span style="width:${Math.min(100, share * 100).toFixed(1)}%"></span></span>`;
}

/** Elemento de una lista del panel: un nodo (`id`) o solo un concepto (`name`). */
function listItem(it) {
  if (it.id) return nodeButton(it.id, it.label, it.share ?? null);
  return `<li><div class="n-row" title="${escapeHtml(it.name)}"><span class="n-name">${escapeHtml(it.name)}</span>
      <span class="n-val">${escapeHtml(it.label)}</span>${shareBar(it.share)}</div></li>`;
}

function budgetTable(b) {
  return `<table class="budget"><tbody>${BUDGET_FIELDS.filter(([k]) => b[k] !== undefined)
    .map(([k, label]) => {
      const v = b[k];
      const cls = k === "ampliacion" ? (v < 0 ? "neg" : v > 0 ? "pos" : "") : "";
      return `<tr><th scope="row">${label}</th><td class="${cls}" title="${formatMoneyFull(v)}">${formatMoney(v)}</td></tr>`;
    })
    .join("")}</tbody></table>`;
}

const pctFmt = new Intl.NumberFormat("es-MX", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** "Ejercido: 112.3% del aprobado (sobreejercicio)" */
function execText(b) {
  const { key, ratio } = execInfo(b);
  if (key === "sinAprobado") return "Sin monto aprobado: todo lo ejercido fue adicional";
  if (ratio === null) return "";
  const kind = ratio < 0.95 ? " (subejercicio)" : ratio >= 1.05 ? " (sobreejercicio)" : "";
  return `Ejercido: ${pctFmt.format(ratio * 100)}% del aprobado${kind}`;
}

const LIST_LIMIT = 12;

function listSection(title, items, key, { limit = LIST_LIMIT, note = "" } = {}) {
  if (!items.length) return "";
  const shown = items.slice(0, limit);
  const rest = items.length - shown.length;
  return `<h3>${escapeHtml(title)} <span class="count">(${formatInt(items.length)})</span></h3>
    ${note ? `<p class="hint">${note}</p>` : ""}
    <ul class="nlist" data-list="${key}">${shown.map(listItem).join("")}</ul>
    ${rest > 0 ? `<button type="button" class="more-btn" data-more="${key}">Ver ${formatInt(rest)} más</button>` : ""}`;
}

let currentLists = {};

const SHARE_LIMIT = 5; // renglones de cada desglose antes de "Ver más"

/** Sección de un desglose: cada renglón con su monto, su porcentaje y una barra. */
function shareSection(title, items, key, opts = {}) {
  const pct = (s) => (s > 0 && s < 0.001 ? "<0.1" : pctFmt.format(s * 100));
  currentLists[key] = items.map((it) => ({ ...it, label: `${formatMoney(it.v)} · ${pct(it.share)}%` }));
  return listSection(title, currentLists[key], key, { limit: SHARE_LIMIT, ...opts });
}

/** Aviso de que el mapa no despliega a todos los de la lista. */
function layerNote(count, layer) {
  return state.layers.has(layer) && count > LAYER_LIMIT ? `En el mapa se despliegan los ${LAYER_LIMIT} con mayor gasto.` : "";
}

/** En qué y dónde gasta un ente (siempre lo ejercido), o quién gasta en un estado o una subfunción. */
function breakdownSections(n) {
  if (n.tipo === "subfuncion") {
    const list = breakdown.spenders(n.id, "destina_a");
    return shareSection("Quién gasta en esto", list, "gastan", { limit: LIST_LIMIT, note: layerNote(list.length, "funcion") });
  }
  if (n.tipo === "entidad_federativa") {
    const g = n.gasto_federal_directo;
    if (!g) return "";
    const list = breakdown.spenders(n.id, "gasta_en");
    return `<h3>Gasto federal directo</h3>
      <p class="note"><b>${formatMoney(g.ejercido)}</b> ejercidos por los entes federales en el estado. Es aparte de las transferencias que recibe su gobierno.${
        n.clave === "09" ? " Las oficinas centrales registran aquí su gasto, así que el monto mide dónde se registra, no a quién beneficia." : ""
      }</p>${shareSection("Quién gasta aquí", list, "gastan", { note: layerNote(list.length, "estado") })}`;
  }
  const d = ["unidad_responsable", "ramo", "poder"].includes(n.tipo) ? breakdown.of(n) : null;
  if (!d) return "";
  const sum = d.added ? "Suma de sus unidades. " : "";
  const total = n.presupuesto_total?.ejercido;
  const off = n.tipo === "ramo" && Math.abs(total - d.total) > 1;
  // Los ramos que solo transfieren a los estados ya llevan esa lista ("Transfiere a")
  const own = n.tipo === "ramo" && graph.someOutEdge(n.id, (e, a) => a.tipo === "transfiere_a");
  return [
    `<p class="note">Desglose de lo ejercido. ${sum}${
      off ? `Da ${formatMoney(d.total)}, distinto del total del ramo, porque una de sus entidades recibe dinero de dos ramos. ` : ""
    }Es el mismo presupuesto visto de varias formas, no dinero adicional.</p>`,
    shareSection("En qué se gasta", d.funcion, "funcion"),
    own ? "" : shareSection("Dónde se gasta", d.estado, "estado"),
    shareSection("Tipo de gasto", d.capitulo, "capitulo"),
    d.fuente.length > 1 ? shareSection("Origen del dinero", d.fuente, "fuente") : "",
  ].join("");
}

function pathBtn() {
  return `<button type="button" class="action-btn" data-action="pick-path" title="Encuentra cómo se conecta con otro nodo">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6H14a4 4 0 0 1 0 8h-4a4 4 0 0 0 0 8"/></svg>Ruta hacia…</button>`;
}

function renderDetails(node) {
  const n = raw.get(node);
  const metric = state.metric;
  const b = budgetOf(n);
  const color = dotColor(node);
  const parts = [];
  currentLists = {};

  // Encabezado y ruta jerárquica
  const kicker = [NODE_TYPE_LABELS[n.tipo], n.poder && PODER_LABELS[n.poder]].filter(Boolean).join(" · ");
  parts.push(`<div class="d-kicker"><span class="dot" style="background:${color}"></span>${escapeHtml(kicker)}</div>`);
  parts.push(`<h2 id="details-title">${escapeHtml(n.nombre)}</h2>`);
  const chain = [];
  for (let p = parentOf(node); p && chain.length < 8; p = parentOf(p)) chain.unshift(p);
  if (chain.length) {
    parts.push(
      `<nav class="crumbs" aria-label="Ruta jerárquica">${chain
        .map((p) => `<button type="button" data-node="${escapeHtml(p)}">${escapeHtml(shortLabel(displayName(raw.get(p)), 36))}</button>`)
        .join('<span class="sep">›</span>')}</nav>`,
    );
  }

  // Desplegar / contraer
  const total = candidatesOf(node).length;
  if (total) {
    const expanded = state.expanded.has(node);
    const hidden = hiddenCount(node);
    const label = expanded
      ? "Ocultar conexiones"
      : `Mostrar ${formatInt(hidden)} ${hidden === 1 ? "conexión" : "conexiones"}`;
    if (expanded || hidden) {
      parts.push(`<div class="action-row"><button type="button" class="action-btn" data-action="toggle" aria-pressed="${expanded}">
        <svg viewBox="0 0 24 24" aria-hidden="true">${expanded ? '<path d="M5 12h14"/>' : '<path d="M12 5v14M5 12h14"/>'}</svg>${label}</button>${pathBtn()}</div>`);
    } else parts.push(`<div class="action-row">${pathBtn()}</div>`);
  } else parts.push(`<div class="action-row">${pathBtn()}</div>`);

  // Monto principal
  if (b) {
    const label = n.tipo === "entidad_federativa" ? "Transferencias recibidas" : "Presupuesto";
    let bar = "";
    const ex = execInfo(b);
    const barColor = state.colorBy === "ejecucion" ? execColor(ex.key) : "";
    if (ex.ratio !== null) {
      const pct = ex.ratio * 100;
      bar = `<div class="bar" aria-hidden="true"><span style="width:${Math.min(100, pct).toFixed(1)}%${barColor ? `;background:${barColor}` : ""}"></span></div>
        <div class="bar-label">${execText(b)}</div>`;
    } else if (ex.key === "sinAprobado") {
      bar = `<div class="bar-label">${execText(b)}</div>`;
    }
    parts.push(`<div class="d-hero">
      <div class="label">${label} ${METRIC_LABELS[metric].toLowerCase()}</div>
      <div class="value" title="${formatMoneyFull(b[metric])}">${formatMoney(b[metric])}</div>${bar}</div>`);
  }

  // Datos generales
  const facts = [];
  if (n.clave) facts.push(["Clave", escapeHtml(n.clave)]);
  const rId = n.tipo !== "ramo" ? ramoId(n) : null;
  if (rId) facts.push(["Ramo", `<button type="button" class="link-btn" data-node="${escapeHtml(rId)}">${escapeHtml(displayName(raw.get(rId)))}</button>`]);
  if (n.tipo_ramo) facts.push(["Tipo de ramo", escapeHtml(TIPO_RAMO_LABELS[n.tipo_ramo] || n.tipo_ramo)]);
  if (n.tipo === "unidad_responsable") facts.push(["Tipo de UR", escapeHtml(n.tipo_ur || SIN_CLASIFICAR)]);
  if (n.plazas !== undefined) facts.push(["Plazas", formatInt(n.plazas)]);
  else if (measures.plazasOf(n) > 0) facts.push(["Plazas", `${formatInt(measures.plazasOf(n))} <span class="muted">(suma de sus unidades)</span>`]);
  const pp = measures.valueOf(n, "porPlaza");
  if (pp !== null) facts.push(["Ejercido por plaza", formatMoney(pp)]);
  if (n.sin_presupuesto) facts.push(["Presupuesto", "Sin presupuesto asignado"]);
  if (n.fecha_version) facts.push(["Versión", escapeHtml(n.fecha_version)]);
  if (n.archivo) facts.push(["Archivo", `<code>${escapeHtml(n.archivo)}</code>`]);
  facts.push(["Conexiones", formatInt(graph.filterEdges(node, (e, a) => layerOn(a.tipo)).length)]);
  parts.push(`<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`);

  if (n.nota) parts.push(`<p class="note">${escapeHtml(n.nota)}</p>`);

  if (b) parts.push(`<h3>Detalle del presupuesto</h3>${budgetTable(b)}`);

  if (n.no_distribuible) {
    parts.push(`<h3>No distribuible geográficamente</h3>${budgetTable(n.no_distribuible)}`);
  }

  if (n.presupuesto_por_ramo) {
    const rows = Object.entries(n.presupuesto_por_ramo)
      .map(([clave, pb]) => ({ id: `ramo:${clave}`, v: pb[metric] || 0 }))
      .filter((r) => graph.hasNode(r.id))
      .sort((a, b) => b.v - a.v)
      .map((r) => ({ id: r.id, label: formatMoney(r.v) }));
    currentLists.porRamo = rows;
    parts.push(listSection(`Presupuesto por ramo (${METRIC_LABELS[metric].toLowerCase()})`, rows, "porRamo"));
  }

  parts.push(breakdownSections(n));

  // Vecinos agrupados por relación y dirección
  const groups = new Map();
  const fundamento = [];
  graph.forEachEdge(node, (edge, attrs, source, target) => {
    if (attrs.tipo === "destina_a" || attrs.tipo === "gasta_en") return; // van en el desglose
    const dir = source === node ? "out" : "in";
    const other = dir === "out" ? target : source;
    if (attrs.tipo === "fundamento" && dir === "in") {
      fundamento.push({ id: other, label: attrs.articulo ? `Art. ${attrs.articulo}` : "" });
      return;
    }
    const key = `${attrs.tipo}:${dir}`;
    if (!groups.has(key)) groups.set(key, []);
    let v = null;
    if (attrs.monto) v = attrs.monto[metric];
    else if (attrs.tipo !== "fundamento") {
      const ob = budgetOf(raw.get(other));
      v = ob ? ob[metric] : null;
    }
    const label =
      attrs.tipo === "fundamento"
        ? attrs.articulo ? `Art. ${attrs.articulo}` : ""
        : v !== null && v !== undefined ? formatMoney(v) : "";
    groups.get(key).push({ id: other, v: v ?? -Infinity, label });
  });
  for (const f of n.fundamento || []) {
    const id = `ley:${f.ley}`;
    if (!fundamento.some((x) => x.id === id && x.label === `Art. ${f.articulo}`) && graph.hasNode(id)) {
      fundamento.push({ id, label: f.articulo ? `Art. ${f.articulo}` : "" });
    }
  }

  const order = [
    "contiene:in", "adscribe:in", "coordina:in", "administra:in", "financia:in", "transfiere_a:in",
    "administra:out", "financia:out", "coordina:out", "adscribe:out", "contiene:out", "transfiere_a:out", "fundamento:out", "agrupa:out",
  ];
  if (fundamento.length) {
    currentLists.fundamento = fundamento;
    parts.push(listSection(EDGE_TYPES.fundamento.in, fundamento, "fundamento"));
  }
  for (const key of order) {
    const items = groups.get(key);
    if (!items) continue;
    items.sort((a, b) => b.v - a.v || raw.get(a.id).nombre.localeCompare(raw.get(b.id).nombre, "es"));
    const [tipo, dir] = key.split(":");
    currentLists[key] = items;
    parts.push(listSection(EDGE_TYPES[tipo][dir], items, key));
  }
  const panel = $("#details");
  const wasHidden = panel.hidden;
  const scroll = panel.scrollTop;
  $("#details-body").innerHTML = parts.join("");
  panel.hidden = false;
  panel.setAttribute("aria-labelledby", "details-title");
  // (No usar data-node en el panel: los clics lo confundirían con un enlace a un nodo)
  panel.scrollTop = wasHidden || panel.dataset.shown !== node ? 0 : scroll;
  panel.dataset.shown = node;
}

function setupDetailsEvents() {
  const panel = $("#details");
  panel.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-node]");
    if (btn) {
      selectNode(btn.dataset.node);
      return;
    }
    if (ev.target.closest("[data-action=toggle]") && state.selected) {
      toggleExpand(state.selected);
      return;
    }
    if (ev.target.closest("[data-action=pick-path]") && state.selected) {
      startPicking(state.selected);
      return;
    }
    if (ev.target.closest("[data-action=clear-path]")) {
      clearPath();
      return;
    }
    if (ev.target.closest("[data-action=reverse-path]") && state.path) {
      showPath(state.path.to, state.path.from, { camera: false });
      return;
    }
    const more = ev.target.closest("[data-more]");
    if (more) {
      const key = more.dataset.more;
      const ul = panel.querySelector(`ul[data-list="${CSS.escape(key)}"]`);
      ul.innerHTML = currentLists[key].map(listItem).join("");
      more.remove();
    }
  });
  $("#btn-close-details").addEventListener("click", () => {
    if (state.path) clearPath();
    else selectNode(null);
  });
  $("#btn-cancel-path").addEventListener("click", cancelPicking);
}

/* ------------------------------------------------------------------ *
 * Filtros y leyenda
 * ------------------------------------------------------------------ */
function checkItem({ group, value, label, count, swatch, swatchClass = "", checked = true }) {
  return `<label class="check${checked ? "" : " off"}">
    <input type="checkbox" data-group="${group}" value="${escapeHtml(value)}" ${checked ? "checked" : ""}>
    ${swatch ? `<span class="swatch ${swatchClass}" style="background:${swatch}"></span>` : ""}
    <span class="name">${escapeHtml(label)}</span>
    <span class="count">${formatInt(count)}</span>
  </label>`;
}

function buildFilters(data) {
  const count = (pred) => data.nodes.filter(pred).length;

  $("#filter-poder").innerHTML = PODER_ORDER.map((p) =>
    checkItem({ group: "poder", value: p, label: PODER_LABELS[p], count: count((n) => n.poder === p), swatch: PODER_COLORS[p] }),
  ).join("");

  const typeSwatch = { poder: "#475569", ramo: "#64748b", unidad_responsable: "#94a3b8", ...TYPE_COLORS };
  $("#filter-tipo").innerHTML = TYPE_ORDER.map((t) =>
    checkItem({ group: "tipo", value: t, label: NODE_TYPE_PLURAL[t], count: count((n) => n.tipo === t), swatch: typeSwatch[t] }),
  ).join("");

  const edgeCounts = {};
  for (const e of data.edges) edgeCounts[e.tipo] = (edgeCounts[e.tipo] || 0) + 1;
  $("#filter-edges").innerHTML = BASE_EDGES
    .filter((t) => edgeCounts[t])
    .map((t) =>
      checkItem({ group: "edges", value: t, label: EDGE_TYPES[t].label, count: edgeCounts[t], swatch: EDGE_COLORS[t], swatchClass: "line" }),
    )
    .join("");

  const urCounts = {};
  for (const n of data.nodes) {
    const k = tipoUrKey(n);
    if (k) urCounts[k] = (urCounts[k] || 0) + 1;
  }
  $("#filter-tipo-ur").innerHTML = Object.entries(urCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, c]) => checkItem({ group: "tipoUr", value: k, label: k, count: c }))
    .join("");

  $("#sidebar").addEventListener("change", (ev) => {
    const input = ev.target;
    if (input.matches("input[type=checkbox][data-group]")) {
      const set = state.filters[input.dataset.group];
      if (input.checked) set.add(input.value);
      else set.delete(input.value);
      input.closest(".check").classList.toggle("off", !input.checked);
      applyFilters();
    }
  });

  $("#color-select").addEventListener("change", (ev) => setColorBy(ev.target.value));

  $("#metric-select").addEventListener("change", (ev) => setSizeBy(ev.target.value));

  $("#btn-sort").addEventListener("click", () => {
    const on = !(state.sorted && currentView() === "radial");
    if (on && currentView() !== "radial") setView("radial");
    setSorted(on);
  });

  // Umbral: se aplica mientras se arrastra, como mucho una vez por cuadro
  let minFrame = 0;
  $("#min-range").addEventListener("input", (ev) => {
    const v = Number(ev.target.value);
    cancelAnimationFrame(minFrame);
    minFrame = requestAnimationFrame(() => setMinPct(v));
  });

  $("#btn-view-reset").addEventListener("click", () => {
    if (state.flowsOnly) return setFlowsOnly(false);
    selectNode(null);
    resetView();
    mode.whenSettled(() => frameAll({ zoomIn: true }), 900);
  });
  $("#btn-view-all").addEventListener("click", () => {
    if (state.flowsOnly) setFlowsOnly(false, { camera: false });
    else clearPath();
    showAll();
    frameAll({ zoomIn: true });
  });
  $("#btn-flows").addEventListener("click", () => setFlowsOnly(!state.flowsOnly));
  for (const btn of document.querySelectorAll("[data-layer]")) {
    btn.addEventListener("click", () => {
      const next = new Set(state.layers);
      if (!next.delete(btn.dataset.layer)) next.add(btn.dataset.layer);
      if (currentView() === TABLE) setView(mode.name);
      setLayers(next);
    });
  }
}

/* ------------------------------------------------------------------ *
 * Tamaño de los nodos y umbral
 * ------------------------------------------------------------------ */
function setSizeBy(key, { updateHash = true } = {}) {
  if (!MEASURES[key]) key = "ejercido";
  const changed = key !== state.sizeBy;
  state.sizeBy = key;
  const metricChanged = MONEY_METRICS.includes(key) && key !== state.metric;
  if (MONEY_METRICS.includes(key)) state.metric = key;
  $("#metric-select").value = key;
  $("#size-hint").textContent = MEASURES[key].hint;
  if (!changed && !metricChanged) return;
  const upd = (id, attrs) => ({ ...attrs, size: sizeFor(raw.get(id), state.sizeBy) });
  graph.updateEachNodeAttributes(upd, { attributes: ["size"] });
  view.updateEachNodeAttributes(upd);
  if (metricChanged) {
    const updE = (id, attrs) => ({ ...attrs, size: edgeSize(attrs, state.metric) });
    graph.updateEachEdgeAttributes(updE, { attributes: ["size"] });
    view.updateEachEdgeAttributes(updE);
  }
  if (!renderer) return;
  if (state.minPct) {
    computeThreshold();
    applyFilters();
  }
  renderThreshold();
  mode.onMetric();
  if (state.sorted && mode.name === "radial") followFocus();
  if (state.selected) renderDetails(state.selected);
  else if (state.path) renderPath();
  if (updateHash) writeHash();
}

/** Ordena los nodos del radial por tamaño: de menor a mayor en el sentido de las manecillas. */
function setSorted(on, { updateHash = true } = {}) {
  on = !!on;
  if (on === state.sorted) return;
  state.sorted = on;
  syncViewButtons();
  if (mode.name === "radial") {
    mode.onSort();
    followFocus();
  }
  if (updateHash) writeHash();
}

/** Si los nodos cambiaron de lugar, la cámara sigue a la selección o a la ruta. */
function followFocus() {
  if (state.selected) frameFocus(state.selected, [...state.extra]);
  else if (state.path) frameNodes(state.path.nodes, { screenPad: 70 });
}

function setMinPct(pct, { updateHash = true } = {}) {
  pct = Math.max(0, Math.min(95, Math.round(Number(pct) / 5) * 5 || 0));
  $("#min-range").value = String(pct);
  if (pct === state.minPct) return renderThreshold();
  state.minPct = pct;
  state.forced.clear();
  computeThreshold();
  renderThreshold();
  if (!renderer) return;
  applyFilters();
  if (updateHash) writeHash();
}

function renderThreshold() {
  const out = $("#min-out");
  const range = $("#min-range");
  range.setAttribute("aria-valuetext", state.minPct ? `Ocultar el ${state.minPct}% más pequeño` : "Sin ocultar");
  if (!state.minPct) {
    out.textContent = "Se muestran todos los nodos.";
    return;
  }
  let kept = 0, total = 0;
  for (const n of raw.values()) {
    if (!THRESHOLD_TYPES.has(n.tipo)) continue;
    total++;
    if (state.minPass.has(n.id)) kept++;
  }
  const m = MEASURES[state.sizeBy];
  out.innerHTML = `Se ocultan los de ${escapeHtml(m.short.toLowerCase())} menor a <b>${escapeHtml(measures.format(state.sizeBy, state.minValue))}</b>.
    Quedan ${formatInt(kept)} de ${formatInt(total)} ramos, unidades y estados.`;
}

/* ------------------------------------------------------------------ *
 * Flujos de dinero: solo las relaciones con monto y los nodos que unen
 * ------------------------------------------------------------------ */
/**
 * Capas opcionales: enciende exactamente las de `names`. La vista se arma de nuevo desde los nodos
 * iniciales y conserva la selección (o "Mostrar todo"). `keepSelection: false`: quien llama va a
 * seleccionar otro nodo enseguida.
 */
function setLayers(names, { updateHash = true, keepSelection = true } = {}) {
  const next = new Set([...names].filter((k) => LAYERS[k]));
  const same = next.size === state.layers.size && [...next].every((k) => state.layers.has(k));
  if (same) return;
  if (next.size && state.flowsOnly) setFlowsOnly(false, { updateHash: false, camera: false });
  const all = shownCount() >= state.allowed.size;
  const selected = state.selected;
  const path = state.path;
  clearPath({ silent: true });
  state.layers = next;
  for (const [k, layer] of Object.entries(LAYERS)) {
    for (const t of layer.edges) state.filters.edges[next.has(k) ? "add" : "delete"](t);
  }
  syncLayerInputs();
  if (!renderer) return recomputeAllowed();
  state.selected = null;
  state.extra = new Set();
  recomputeAllowed();
  clearView();
  addBaseNodes();
  afterStructureChange({ alpha: 0.8 });
  renderLegend();
  if (keepSelection) {
    if (all) showAll();
    const ends = path && state.allowed.has(path.from) && state.allowed.has(path.to);
    if (ends) showPath(path.from, path.to, { updateHash: false });
    else if (selected && state.allowed.has(selected)) selectNode(selected, { updateHash: false });
    else {
      $("#details").hidden = true;
      mode.whenSettled(() => frameAll({ zoomIn: true }), 1200);
    }
  }
  if (updateHash) writeHash();
}

function syncLayerInputs() {
  document.querySelectorAll("[data-layer]").forEach((b) => b.setAttribute("aria-pressed", String(state.layers.has(b.dataset.layer))));
  $("#layers-hint").hidden = !state.layers.size;
  $("#btn-view-all").title = `Muestra los ${formatInt(availableCount())} nodos`;
}

function setFlowsOnly(on, { updateHash = true, camera = true } = {}) {
  on = !!on;
  $("#btn-flows").setAttribute("aria-pressed", String(on));
  if (on === state.flowsOnly) return;
  cancelPicking();
  clearPath({ silent: true });
  if (state.selected) selectNode(null, { updateHash: false });
  if (on) {
    setLayers([], { updateHash: false, keepSelection: false });
    state.savedEdges = new Set(state.filters.edges);
    state.filters.edges = new Set(MONEY_EDGES);
  } else {
    state.filters.edges = state.savedEdges || new Set(BASE_EDGES);
    state.savedEdges = null;
  }
  state.flowsOnly = on;
  state.forced.clear();
  // En el radial los estados (que comparten los mismos ramos de origen) se amontonan: los flujos
  // se ven en Vínculos, donde cada estado queda junto a quien le transfiere
  if (on && currentView() !== "vinculos") setView("vinculos");
  syncFilterInputs();
  recomputeAllowed();
  resetView();
  if (on) showAll();
  table.refresh();
  renderer.refresh();
  if (camera) mode.whenSettled(() => frameAll({ zoomIn: true }), 1200);
  if (updateHash) writeHash();
}

function syncFilterInputs() {
  document.querySelectorAll("#sidebar input[data-group]").forEach((input) => {
    const on = state.filters[input.dataset.group].has(input.value);
    input.checked = on;
    input.closest(".check").classList.toggle("off", !on);
  });
}

function renderStats() {
  const t = meta.totales_control_cp2025 || {};
  const items = [
    ["Aprobado", formatMoney(t.aprobado), formatMoneyFull(t.aprobado)],
    ["Ejercido", formatMoney(t.ejercido), formatMoneyFull(t.ejercido)],
    ["Nodos", formatInt(graph.order), ""],
    ["Relaciones", formatInt(graph.size), ""],
  ];
  $("#stats").innerHTML = items
    .map(([k, v, title]) => `<div title="${title}"><dt>${k}</dt><dd>${v}</dd></div>`)
    .join("");

  $("#sources").innerHTML = `Versión ${VERSION} · Ciclo ${escapeHtml(meta.ciclo)} · ${escapeHtml(meta.unidades)}.<br>
    Fuentes: Cuenta Pública 2025, PEF 2025, analítico de plazas APF y leyes federales.
    Datos generados el ${escapeHtml(meta.generado)}.<br>
    <a href="${DOWNLOAD_URL}" download title="Datos completos y legibles (3.7 MB)">Descargar JSON</a> ·
    Hecho con <a href="https://www.sigmajs.org/" target="_blank" rel="noopener">Sigma.js</a>,
    <a href="https://graphology.github.io/" target="_blank" rel="noopener">Graphology</a> y
    <a href="https://d3js.org/d3-force" target="_blank" rel="noopener">d3-force</a>.`;
}

/* ------------------------------------------------------------------ *
 * Búsqueda
 * ------------------------------------------------------------------ */
function buildSearchIndex() {
  searchIndex = [];
  for (const [id, n] of raw) {
    const b = budgetOf(n);
    const r = ramoId(n);
    const ramoTxt = r && n.tipo !== "ramo" ? raw.get(r).nombre : "";
    searchIndex.push({
      id,
      name: normalize(n.nombre),
      text: normalize(`${n.nombre} ${n.clave || ""} ${n.tipo === "ramo" ? "ramo " + n.clave : ""} ${ramoTxt}`),
      clave: normalize(n.clave || ""),
      rank: [...TYPE_ORDER, ...FUNC_TYPES].indexOf(n.tipo),
      weight: b ? b.ejercido || 0 : 0,
    });
  }
}

function search(query) {
  const q = normalize(query).trim();
  if (!q) return [];
  const tokens = q.split(/\s+/);
  const results = [];
  for (const item of searchIndex) {
    if (!tokens.every((t) => item.text.includes(t))) continue;
    let score = 4;
    if (item.clave === q) score = 0;
    else if (item.name.startsWith(q)) score = 1;
    else if (item.name.includes(" " + tokens[0])) score = 2;
    else if (tokens.every((t) => item.name.includes(t))) score = 3;
    results.push({ ...item, score });
  }
  results.sort((a, b) => a.score - b.score || a.rank - b.rank || b.weight - a.weight);
  return results.slice(0, 15);
}

function searchMeta(n) {
  if (n.tipo === "unidad_responsable") {
    const r = ramoId(n);
    return r ? `UR · Ramo ${raw.get(r).clave} ${shortLabel(raw.get(r).nombre, 26)}` : "Unidad responsable";
  }
  if (n.tipo === "funcion" || n.tipo === "subfuncion") {
    return `${NODE_TYPE_LABELS[n.tipo]} · ${shortLabel(raw.get(parentOf(n.id)).nombre, 26)}`;
  }
  return [NODE_TYPE_LABELS[n.tipo], n.clave].filter(Boolean).join(" · ");
}

function setupSearch() {
  const input = $("#search-input");
  input.dataset.placeholder = input.placeholder;
  const list = $("#search-results");
  let results = [];
  let active = -1;

  const close = () => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  };
  const render = () => {
    if (!input.value.trim()) return close();
    if (!results.length) {
      list.innerHTML = `<li class="empty" role="option" aria-disabled="true">Sin resultados. Prueba con otra palabra o una clave (p. ej. "IMSS", "12").</li>`;
    } else {
      list.innerHTML = results
        .map((r, i) => {
          const n = raw.get(r.id);
          return `<li id="sr-${i}" role="option" data-node="${escapeHtml(r.id)}" aria-selected="${i === active}">
            <span class="r-dot" style="background:${dotColor(r.id)}"></span>
            <span class="r-name">${escapeHtml(displayName(n))}</span>
            <span class="r-meta">${escapeHtml(searchMeta(n))}</span></li>`;
        })
        .join("");
    }
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (active >= 0) {
      input.setAttribute("aria-activedescendant", `sr-${active}`);
      list.querySelector(`#sr-${active}`)?.scrollIntoView({ block: "nearest" });
    }
  };
  const choose = (id) => {
    close();
    input.blur();
    selectNode(id);
  };

  input.addEventListener("input", () => {
    results = search(input.value);
    active = results.length ? 0 : -1;
    render();
  });
  input.addEventListener("focus", () => {
    if (input.value.trim()) {
      results = search(input.value);
      render();
    }
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" && results.length) {
      active = (active + 1) % results.length;
      render();
      ev.preventDefault();
    } else if (ev.key === "ArrowUp" && results.length) {
      active = (active - 1 + results.length) % results.length;
      render();
      ev.preventDefault();
    } else if (ev.key === "Enter" && active >= 0 && results[active]) {
      choose(results[active].id);
      ev.preventDefault();
    } else if (ev.key === "Escape") {
      close();
      input.blur();
    }
  });
  list.addEventListener("mousedown", (ev) => {
    const li = ev.target.closest("li[data-node]");
    if (li) {
      ev.preventDefault();
      choose(li.dataset.node);
    }
  });
  input.addEventListener("blur", () => setTimeout(close, 120));
}

/* ------------------------------------------------------------------ *
 * Controles generales
 * ------------------------------------------------------------------ */
function setupControls() {
  const camera = () => renderer.getCamera();
  $("#btn-zoom-in").addEventListener("click", () => camera().animatedZoom({ duration: 300 }));
  $("#btn-zoom-out").addEventListener("click", () => camera().animatedUnzoom({ duration: 300 }));
  $("#btn-reset").addEventListener("click", () => frameAll({ zoomIn: true, duration: 500 }));

  document.querySelectorAll(".mode-switch [data-mode]").forEach((btn) => btn.addEventListener("click", () => setView(btn.dataset.mode)));

  const fsBtn = $("#btn-fullscreen");
  if (!document.fullscreenEnabled) fsBtn.hidden = true;
  fsBtn.addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  });

  const sidebar = $("#sidebar");
  const filtersBtn = $("#btn-filters");
  const setSidebar = (open) => {
    sidebar.classList.toggle("open", open);
    filtersBtn.setAttribute("aria-expanded", String(open));
  };
  filtersBtn.addEventListener("click", () => setSidebar(!sidebar.classList.contains("open")));
  $("#btn-close-filters").addEventListener("click", () => setSidebar(false));

  document.addEventListener("keydown", (ev) => {
    const typing = ev.target.matches("input, select, textarea");
    if (ev.key === "Escape" && share?.isOpen()) {
      share.close();
      return;
    }
    if (ev.key === "/" && !typing) {
      ev.preventDefault();
      $("#search-input").focus();
    } else if (ev.key === "Escape" && !typing) {
      if (sidebar.classList.contains("open")) setSidebar(false);
      else if (state.picking) cancelPicking();
      else if (state.path) clearPath();
      else if (state.selected) selectNode(null);
    }
  });

  window.addEventListener("hashchange", () => {
    const h = readHash();
    setColorBy(h.color);
    if (h.vista && h.vista !== currentView()) setView(h.vista);
    setSizeBy(h.tam, { updateHash: false });
    setMinPct(h.min, { updateHash: false });
    setSorted(h.orden, { updateHash: false });
    if (h.flujos !== state.flowsOnly) setFlowsOnly(h.flujos, { updateHash: false });
    if (!h.flujos) setLayers(h.capas, { updateHash: false });
    if (h.ruta) {
      if (!state.path || state.path.from !== h.ruta[0] || state.path.to !== h.ruta[1]) showPath(h.ruta[0], h.ruta[1], { updateHash: false });
    } else {
      if (state.path) clearPath();
      if (h.nodo !== state.selected) selectNode(h.nodo);
    }
  });

  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    readTheme();
    const upd = (id, attrs) => ({ ...attrs, color: edgeBaseColor(attrs.tipo) });
    graph.updateEachEdgeAttributes(upd, { attributes: ["color"] });
    view.updateEachEdgeAttributes(upd);
    applyColors(); // la escala de ejecución tiene tonos propios para cada tema
    renderer.refresh();
  });
}

/* ------------------------------------------------------------------ *
 * Inicio
 * ------------------------------------------------------------------ */
function initialMode() {
  const fromHash = readHash().vista;
  if (modes[fromHash]) return fromHash;
  if (EMBED) return DEFAULT_MODE;
  try {
    const saved = localStorage.getItem("vista");
    if (modes[saved]) return saved;
  } catch {}
  return DEFAULT_MODE;
}

async function main() {
  const loader = $("#loader");
  const loaderText = $("#loader-text");
  try {
    readTheme();
    const data = await loadData(DATA_URL);
    meta = data.meta;

    loaderText.textContent = "Construyendo el grafo…";
    state.colorBy = readHash().color === "ejecucion" ? "ejecucion" : "poder";
    buildGraph(data);
    breakdown = createBreakdown({ raw, graph, meta });
    const h0 = readHash();
    if (!h0.flujos) setLayers(h0.capas);
    setSizeBy(h0.tam, { updateHash: false });
    setMinPct(h0.min, { updateHash: false });
    state.sorted = h0.orden;
    recomputeAllowed();
    buildFilters(data);
    buildSearchIndex();
    renderStats();
    setColorBy(state.colorBy);
    renderLegend();
    table = createTableView({
      raw,
      parentOf,
      budgetOf,
      colorOf: (id) => graph.getNodeAttribute(id, "color"),
      ramoOf: (n) => {
        const r = ramoId(n);
        return r ? raw.get(r) : null;
      },
      passesFilters: (id) => isNodeAllowed(id, { ignoreTipo: true }),
      onOpen: (id) => {
        setView(mode.name);
        selectNode(id);
      },
    });

    const ctx = { graph, view, raw, state, parentOf, layerOn, sizeFor, magnitude: measures.magnitude, metrics: Object.keys(MEASURES) };
    modes.radial = createRadialMode(ctx);
    modes.vinculos = createVinculosMode(ctx);
    setMode(initialMode());
    addBaseNodes();
    afterStructureChange({ alpha: 1, preTicks: 300 });

    await waitForSize($("#graph"));
    createRenderer();
    setupDetailsEvents();
    setupSearch();
    setupControls();
    share = setupShare({ link: shareLink, isTable: () => currentView() === TABLE, png: () => downloadPng() });
    if (EMBED) {
      document.body.dataset.embed = "";
      $("#embed-link").href = shareLink(false);
    }
    frameAll({ zoomIn: true, duration: 0 });
    loader.classList.add("done");
    // Depuración desde la consola
    window.grafo = { graph, view, renderer, modes, get mode() { return mode; }, setMode, setView, setColorBy, selectNode, expand, collapse, toggleExpand, downloadPng, shareLink, state, showPath, clearPath, setSizeBy, setSorted, setMinPct, setFlowsOnly, setLayers, breakdown };

    const initial = readHash();
    if (initial.flujos) setFlowsOnly(true, { updateHash: false, camera: false });
    if (initial.ruta) showPath(initial.ruta[0], initial.ruta[1], { updateHash: false });
    else if (initial.nodo) selectNode(initial.nodo, { updateHash: false });
    else if (initial.flujos) mode.whenSettled(() => frameAll({ zoomIn: true }), 1200);
    if (initial.vista === TABLE) setView(TABLE);
    document.body.dataset.view = currentView() === TABLE ? TABLE : "grafo";
  } catch (err) {
    console.error(err);
    loader.classList.remove("done");
    loader.classList.add("error");
    loader.querySelector(".spinner")?.remove();
    loaderText.textContent =
      location.protocol === "file:"
        ? "No se pudieron cargar los datos. Abre el sitio con un servidor local (python3 -m http.server)."
        : `No se pudieron cargar los datos (${err.message}).`;
  }
}

main();
