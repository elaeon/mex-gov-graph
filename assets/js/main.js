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
import { setupShare, exportPng } from "./share.js";

const VERSION = "1.0.2";
const DATA_URL = "graph/mexico_government_graph_2025.json";
// Modo para insertar en otra página (<iframe>): sin barras, solo el grafo
const EMBED = /(?:^#|&)embed=1(?:&|$)/.test(location.hash);
const TYPE_ORDER = ["poder", "ramo", "unidad_responsable", "entidad_federativa", "ley"];
const PODER_ORDER = ["ejecutivo", "legislativo", "judicial", "autonomo"];

/* Tipos de visualización. Cada modo decide dónde van los nodos; el resto (datos, despliegue,
 * filtros, panel, búsqueda, cámara) es común. */
const DEFAULT_MODE = "radial";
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

const state = {
  hovered: null,
  selected: null,
  focus: null,
  focusSet: new Set(),
  cascade: new Set(), // ancestros + descendientes visibles del foco (no se atenúan)
  metric: "ejercido",
  colorBy: "poder", // "poder" | "ejecucion"
  allowed: new Set(), // nodos permitidos por los filtros
  expanded: new Set(), // nodos desplegados
  revealers: new Map(), // nodo no base -> Set de nodos que lo desplegaron
  extra: new Set(), // nodos desplegados en cadena desde la selección (se resaltan con ella)
  autoBy: new Map(), // nodo desplegado automáticamente -> quien lo desplegó (p. ej. Secretaría -> ramo)
  filters: {
    poder: new Set(Object.keys(PODER_COLORS)),
    tipo: new Set(TYPE_ORDER),
    tipoUr: new Set(),
    edges: new Set(Object.keys(EDGE_TYPES)),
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

function sizeFor(n, metric) {
  if (n.tipo === "ley") return 5;
  const b = budgetOf(n);
  const v = b ? b[metric] || 0 : 0;
  const t = v > 0 ? Math.min(1, Math.max(0, (Math.log10(v) - 6) / 7)) : 0; // 1e6 .. 1e13
  const k = Math.pow(t, 1.5);
  switch (n.tipo) {
    case "poder": return 20 + 12 * t;
    case "ramo": return 6 + 14 * k;
    case "entidad_federativa": return 5 + 8 * k;
    default: return 3.5 + 12 * k;
  }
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

function buildGraph(data) {
  for (const n of data.nodes) {
    raw.set(n.id, n);
    graph.addNode(n.id, {
      label: shortLabel(displayName(n), 48),
      size: sizeFor(n, state.metric),
      color: colorOf(n),
      tipo: n.tipo,
      // Solo los poderes llevan su nombre siempre; el resto, al pasar el cursor o al seleccionarlo
      forceLabel: n.tipo === "poder",
      labelSize: n.tipo === "poder" ? 16 : n.tipo === "ramo" ? 13 : 12,
      labelWeight: n.tipo === "poder" ? "700" : n.tipo === "ramo" ? "600" : "normal",
    });
  }
  for (const e of data.edges) {
    graph.addEdge(e.source, e.target, {
      ...e,
      size: edgeSize(e, state.metric),
      color: edgeBaseColor(e.tipo),
    });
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
  if (!ignoreTipo && !f.tipo.has(n.tipo)) return false;
  if (n.poder && PODER_COLORS[n.poder] && !f.poder.has(n.poder)) return false;
  const k = tipoUrKey(n);
  if (k && !f.tipoUr.has(k)) return false;
  return true;
}

function recomputeAllowed() {
  state.allowed = new Set(graph.filterNodes((n) => isNodeAllowed(n)));
}

/* ------------------------------------------------------------------ *
 * Vista progresiva: desplegar / contraer
 * ------------------------------------------------------------------ */
/** Vecinos que se mostrarían al desplegar un nodo (respetando filtros). */
function candidatesOf(id) {
  const out = new Set();
  graph.forEachEdge(id, (edge, attrs, s, t) => {
    if (!state.filters.edges.has(attrs.tipo)) return;
    const other = s === id ? t : s;
    if (state.allowed.has(other)) out.add(other);
  });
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
    const other = s === id ? t : s;
    if (view.hasNode(other) && !view.hasEdge(edge)) view.addEdgeWithKey(edge, s, t, { ...attrs });
  });
  return true;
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
    if (kids.length === 1 && hiddenCount(kids[0]) > 0) {
      state.autoBy.set(kids[0], id);
      added = added.concat(kids[0], expand(kids[0], { chain: true }));
    }
  }
  return added;
}

function collapse(id) {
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
}

function resetView() {
  for (const id of view.nodes()) if (!isBase(id)) removeFromView(id);
  state.expanded.clear();
  state.revealers.clear();
  state.autoBy.clear();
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
  $("#view-status").textContent = `Mostrando ${formatInt(view.order)} de ${formatInt(graph.order)} nodos`;
}

/** Tras agregar o quitar nodos. `opts` son pistas para el modo (p. ej. energía de la simulación). */
function afterStructureChange(opts = {}) {
  updateCounts();
  computeFocus();
  mode.update(opts);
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

function computeFocus() {
  const focus = state.hovered || state.selected;
  state.focus = focus && isShown(focus) ? focus : null;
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
  if (state.focus === state.selected) {
    for (const id of state.extra) if (isShown(id)) state.focusSet.add(id);
  }
}

function nodeReducer(node, data) {
  const res = { ...data };
  if (!state.allowed.has(node)) {
    res.hidden = true;
    return res;
  }
  if (state.focus) {
    if (node === state.focus) {
      // El nodo bajo el cursor solo se resalta: su nombre ya va en el recuadro (tooltip)
      res.highlighted = true;
      res.zIndex = 3;
    } else if (state.focusSet.has(node)) {
      res.zIndex = 2;
    } else {
      res.color = dimColor(data.color);
      res.label = "";
      res.forceLabel = false;
      res.zIndex = 0;
    }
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
  if (state.focus) {
    const [s, t] = view.extremities(edge);
    const inExtra = state.focus === state.selected && (state.extra.has(s) || state.extra.has(t)) && state.focusSet.has(s) && state.focusSet.has(t);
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
  }
  return res;
}

/* ------------------------------------------------------------------ *
 * Etiquetas: solo del nodo seleccionado y de los poderes (el cursor muestra el recuadro)
 * ------------------------------------------------------------------ */
let viewCenter = null; // centro del layout en pantalla (para las etiquetas radiales)

/**
 * Etiqueta con halo y contador "+N" de conexiones ocultas. En el modo radial se escribe a lo largo
 * del radio, hacia fuera; en el lado izquierdo se voltea para leerse de izquierda a derecha.
 */
function drawLabel(ctx, data, settings) {
  if (!data.label) return;
  const size = data.labelSize || settings.labelSize;
  const weight = data.labelWeight || settings.labelWeight;
  ctx.save();
  ctx.font = `${weight} ${size}px ${settings.labelFont}`;
  ctx.translate(data.x, data.y);
  let flip = false;
  if (mode.radialLabels && viewCenter) {
    const ang = Math.atan2(data.y - viewCenter.y, data.x - viewCenter.x);
    flip = Math.cos(ang) < 0;
    ctx.rotate(flip ? ang + Math.PI : ang);
  }
  const off = data.size + 5;
  const w = ctx.measureText(data.label).width;
  const x = flip ? -off - w : off;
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
    const px = flip ? x - 6 - pw : x + w + 6;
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
    labelFont: fontFamily,
    // Sin etiquetas automáticas: solo las forzadas (poderes, seleccionado) y la del cursor
    labelRenderedSizeThreshold: 1e6,
    defaultDrawNodeLabel: drawLabel,
    defaultDrawNodeHover: drawHover,
    minEdgeThickness: 1,
    minCameraRatio: 0.08,
    maxCameraRatio: 30,
    stagePadding: 20,
  });
  // Marco de coordenadas fijo (1 unidad ≈ 1 px con zoom 1): la vista no "salta" al agregar nodos.
  const w = container.clientWidth, h = container.clientHeight;
  renderer.setCustomBBox({ x: [-w / 2, w / 2], y: [-h / 2, h / 2] });

  renderer.createCanvasContext("backdrop", { beforeLayer: "edges" });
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

  const tooltip = $("#tooltip");
  const showTooltip = (node, x, y) => {
    const n = raw.get(node);
    const b = budgetOf(n);
    const metric = state.metric;
    const amount = b ? `${METRIC_LABELS[metric]}: <b>${formatMoney(b[metric])}</b>` : "";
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
    const w = container.clientWidth;
    const h = container.clientHeight;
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

  renderer.on("enterNode", ({ node, event }) => {
    if (state.dragged) return;
    state.hovered = node;
    computeFocus();
    container.classList.add("hovering");
    showTooltip(node, event.x, event.y);
    renderer.refresh({ skipIndexation: true });
  });
  renderer.on("leaveNode", () => {
    if (state.dragged) return;
    state.hovered = null;
    computeFocus();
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
  renderer.on("clickStage", () => {
    if (state.selected) selectNode(null);
  });

  // Arrastrar nodos
  renderer.on("downNode", ({ node }) => {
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
    } else if (state.hovered) positionTooltip(event.x, event.y);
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

/** Estado de cámara que encuadra `ids` (posiciones finales según el modo activo). */
function cameraTarget(ids) {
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
  let ratio = Math.max(pw / Math.max(200, w), ph / Math.max(200, h));
  ratio = Math.min(Math.max(ratio, mode.minRatio), 30);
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
function frameNodes(ids, { zoomIn = true, duration = 700 } = {}) {
  const target = cameraTarget(ids);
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
}

/** Cambia entre los modos del grafo y la tabla. */
function setView(name) {
  if (name === TABLE) {
    if (table.isOpen) return;
    table.open();
    document.body.dataset.view = TABLE;
    $("#tooltip").hidden = true;
    syncViewButtons();
    writeHash();
    return;
  }
  const wasTable = table?.isOpen;
  if (wasTable) {
    table.close();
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
  return out;
}

function hashFor({ embed = EMBED } = {}) {
  const parts = [`vista=${currentView()}`];
  if (state.selected) parts.push(`nodo=${encodeURIComponent(state.selected)}`);
  if (state.colorBy !== "poder") parts.push(`color=${state.colorBy}`);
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
  const viewName = { radial: "Vista radial", vinculos: "Vista de vínculos" }[mode.name] || "Vista";
  const colorName = state.colorBy === "ejecucion" ? "Color: ejecución del presupuesto (ejercido vs. aprobado)" : "Color: poder";
  const sel = state.selected ? ` · Seleccionado: ${displayName(raw.get(state.selected))}` : "";
  const legend =
    state.colorBy === "ejecucion"
      ? [...EXEC_BINS, EXEC_SPECIAL.sinAprobado].map((b) => ({ color: execColor(b.key), label: execLabel(b.key) }))
      : [
          ...PODER_ORDER.map((p) => ({ color: PODER_COLORS[p], label: PODER_LABELS[p] })),
          { color: TYPE_COLORS.entidad_federativa, label: NODE_TYPE_PLURAL.entidad_federativa },
          { color: TYPE_COLORS.ley, label: NODE_TYPE_PLURAL.ley },
        ];
  const css = getComputedStyle(document.documentElement);
  const slug = state.selected ? "-" + state.selected.replace(/[^a-z0-9]+/gi, "-").toLowerCase() : "";
  return exportPng(renderer, {
    title: "Gobierno de México 2025 · Poderes, ramos y presupuesto",
    subtitle: `${viewName} · ${colorName}${sel} · ${formatInt(view.order)} de ${formatInt(graph.order)} nodos`,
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
  const prev = state.selected;
  state.selected = node;
  state.extra = new Set();
  if (node && node !== prev) collapseOutside(node);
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
    renderer.refresh({ skipIndexation: true });
    return;
  }
  renderDetails(node);
  if (camera === "cluster") mode.whenSettled(() => frameFocus(node, [...state.extra]));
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
    for (const r of state.revealers.get(id) || []) stack.push(r);
  }
  return keep;
}

/** Solo una selección desplegada a la vez: pliega lo que no lleva al nodo nuevo. */
function collapseOutside(node) {
  const keep = pathTo(node);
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
  f.tipo.add(n.tipo);
  if (n.poder && PODER_COLORS[n.poder]) f.poder.add(n.poder);
  const k = tipoUrKey(n);
  if (k) f.tipoUr.add(k);
  syncFilterInputs();
  recomputeAllowed();
}

function dotColor(id) {
  return graph.getNodeAttribute(id, "color");
}

function nodeButton(id, value = "") {
  const n = raw.get(id);
  return `<li><button type="button" data-node="${escapeHtml(id)}" title="${escapeHtml(displayName(n))}">
      <span class="dot" style="background:${dotColor(id)}"></span>
      <span class="n-name">${escapeHtml(displayName(n))}</span>
      ${value ? `<span class="n-val">${escapeHtml(value)}</span>` : ""}
    </button></li>`;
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

function listSection(title, items, key) {
  if (!items.length) return "";
  const shown = items.slice(0, LIST_LIMIT);
  const rest = items.length - shown.length;
  return `<h3>${escapeHtml(title)} <span class="count">(${formatInt(items.length)})</span></h3>
    <ul class="nlist" data-list="${key}">${shown.map((it) => nodeButton(it.id, it.label)).join("")}</ul>
    ${rest > 0 ? `<button type="button" class="more-btn" data-more="${key}">Ver ${formatInt(rest)} más</button>` : ""}`;
}

let currentLists = {};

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
      parts.push(`<button type="button" class="action-btn" data-action="toggle" aria-pressed="${expanded}">
        <svg viewBox="0 0 24 24" aria-hidden="true">${expanded ? '<path d="M5 12h14"/>' : '<path d="M12 5v14M5 12h14"/>'}</svg>${label}</button>`);
    }
  }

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
  if (n.sin_presupuesto) facts.push(["Presupuesto", "Sin presupuesto asignado"]);
  if (n.fecha_version) facts.push(["Versión", escapeHtml(n.fecha_version)]);
  if (n.archivo) facts.push(["Archivo", `<code>${escapeHtml(n.archivo)}</code>`]);
  facts.push(["Conexiones", formatInt(graph.degree(node))]);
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

  // Vecinos agrupados por relación y dirección
  const groups = new Map();
  const fundamento = [];
  graph.forEachEdge(node, (edge, attrs, source, target) => {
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
    "administra:out", "financia:out", "coordina:out", "adscribe:out", "contiene:out", "transfiere_a:out", "fundamento:out",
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
    const more = ev.target.closest("[data-more]");
    if (more) {
      const key = more.dataset.more;
      const ul = panel.querySelector(`ul[data-list="${CSS.escape(key)}"]`);
      ul.innerHTML = currentLists[key].map((it) => nodeButton(it.id, it.label)).join("");
      more.remove();
    }
  });
  $("#btn-close-details").addEventListener("click", () => selectNode(null));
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
  $("#filter-edges").innerHTML = Object.keys(EDGE_TYPES)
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
      recomputeAllowed();
      if (state.selected && !state.allowed.has(state.selected)) selectNode(null);
      updateCounts();
      computeFocus();
      mode.onFilter?.();
      renderer.refresh();
      if (state.selected) renderDetails(state.selected);
      table.refresh();
    }
  });

  $("#color-select").addEventListener("change", (ev) => setColorBy(ev.target.value));

  $("#metric-select").addEventListener("change", (ev) => {
    state.metric = ev.target.value;
    const upd = (id, attrs) => ({ ...attrs, size: sizeFor(raw.get(id), state.metric) });
    graph.updateEachNodeAttributes(upd, { attributes: ["size"] });
    view.updateEachNodeAttributes(upd);
    const updE = (id, attrs) => ({ ...attrs, size: edgeSize(attrs, state.metric) });
    graph.updateEachEdgeAttributes(updE, { attributes: ["size"] });
    view.updateEachEdgeAttributes(updE);
    mode.onMetric();
    if (state.selected) renderDetails(state.selected);
  });

  $("#btn-view-reset").addEventListener("click", () => {
    selectNode(null);
    resetView();
    mode.whenSettled(() => frameAll({ zoomIn: true }), 900);
  });
  $("#btn-view-all").addEventListener("click", () => {
    showAll();
    frameAll({ zoomIn: true });
  });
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
    <a href="${DATA_URL}" download>Descargar JSON</a> ·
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
      rank: TYPE_ORDER.indexOf(n.tipo),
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
  return [NODE_TYPE_LABELS[n.tipo], n.clave].filter(Boolean).join(" · ");
}

function setupSearch() {
  const input = $("#search-input");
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
      else if (state.selected) selectNode(null);
    }
  });

  window.addEventListener("hashchange", () => {
    const { vista, nodo, color } = readHash();
    setColorBy(color);
    if (vista && vista !== currentView()) setView(vista);
    if (nodo !== state.selected) selectNode(nodo);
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
    const resp = await fetch(DATA_URL);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    meta = data.meta;

    loaderText.textContent = "Construyendo el grafo…";
    state.colorBy = readHash().color === "ejecucion" ? "ejecucion" : "poder";
    buildGraph(data);
    recomputeAllowed();
    buildFilters(data);
    buildSearchIndex();
    renderStats();
    setColorBy(state.colorBy);
    renderLegend();
    table = createTableView({
      raw,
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

    const ctx = { graph, view, raw, state, parentOf, sizeFor, metrics: Object.keys(METRIC_LABELS) };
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
    window.grafo = { graph, view, renderer, modes, get mode() { return mode; }, setMode, setView, setColorBy, selectNode, expand, collapse, toggleExpand, downloadPng, shareLink };

    const initial = readHash();
    if (initial.nodo) selectNode(initial.nodo, { updateHash: false });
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
