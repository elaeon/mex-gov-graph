/* Vista de tabla: los mismos datos del grafo como filas que se pueden ordenar, filtrar y descargar. */
import { formatInt, formatMoneyFull, normalize, escapeHtml, PODER_LABELS, TIPO_RAMO_LABELS, SIN_CLASIFICAR } from "./format.js";
import { execInfo, execColor } from "./colors.js";

const mdp = new Intl.NumberFormat("es-MX", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pct = new Intl.NumberFormat("es-MX", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const LEVELS = {
  unidad_responsable: { label: "Unidades responsables", file: "unidades-responsables" },
  ramo: { label: "Ramos", file: "ramos" },
  entidad_federativa: { label: "Entidades federativas", file: "entidades-federativas" },
  poder: { label: "Poderes", file: "poderes" },
  subfuncion: { label: "Funciones del gasto", file: "funciones-del-gasto" },
};

/** Filtro por ejecución (agrupa los rangos de la escala). */
const EXEC_GROUPS = {
  todas: { label: "Toda la ejecución", test: () => true },
  sub: { label: "Subejercicio (menos de 95%)", test: (k) => ["lt50", "50-80", "80-95"].includes(k) },
  linea: { label: "En línea (95% a 105%)", test: (k) => k === "95-105" },
  sobre: { label: "Sobreejercicio (más de 105%)", test: (k) => ["105-120", "120-200", "gt200"].includes(k) },
  sinAprobado: { label: "Sin monto aprobado", test: (k) => k === "sinAprobado" },
};

/**
 * ctx: { raw, parentOf(id), budgetOf, colorOf(id), ramoOf(n) -> nodo ramo | null, passesFilters(id), onOpen(id) }
 */
export function createTableView(ctx) {
  const root = document.getElementById("table-view");
  const t = {
    level: "unidad_responsable",
    query: "",
    exec: "todas",
    sort: { key: "ejercido", dir: -1 },
  };
  let rows = []; // filas visibles (después de filtrar y ordenar)
  let built = false;

  /* ---------------- Columnas ---------------- */
  const money = (key, label) => ({
    key, label, num: true, unit: true,
    get: (r) => r.b?.[key] ?? null,
    html: (v) => (v === null ? "—" : `<span title="${formatMoneyFull(v)}">${mdp.format(v / 1e6)}</span>`),
    csv: (v) => (v === null ? "" : String(Math.round(v))),
  });

  function columns() {
    const isEnt = t.level === "entidad_federativa";
    const cols = [
      {
        key: "nombre", label: "Nombre",
        get: (r) => r.name,
        html: (v, r) => `<button type="button" class="t-node" data-node="${escapeHtml(r.id)}" title="Ver en el mapa">
          <span class="dot" style="background:${ctx.colorOf(r.id)}"></span><span>${escapeHtml(v)}</span></button>`,
        csv: (v) => v,
      },
    ];
    cols.push(
      money("aprobado", isEnt ? "Aprobado (transferencias)" : "Aprobado"),
      money("modificado", "Modificado"),
      money("ejercido", "Ejercido"),
      {
        key: "diferencia", label: "Diferencia", num: true, unit: true,
        title: "Ejercido menos aprobado",
        get: (r) => (r.b ? (r.b.ejercido || 0) - (r.b.aprobado || 0) : null),
        html: (v) => (v === null ? "—" : `<span title="${formatMoneyFull(v)}">${v > 0 ? "+" : v < 0 ? "−" : ""}${mdp.format(Math.abs(v) / 1e6)}</span>`),
        csv: (v) => (v === null ? "" : String(Math.round(v))),
      },
      {
        key: "pct", label: "% ejercido", num: true,
        title: "Ejercido como porcentaje del aprobado",
        // Sin monto aprobado cuenta como el mayor sobreejercicio al ordenar
        get: (r) => (r.exec.ratio !== null ? r.exec.ratio : r.exec.key === "sinAprobado" ? Infinity : null),
        html: (v, r) => {
          const sw = `<span class="exec-sw" style="background:${execColor(r.exec.key)}"></span>`;
          if (r.exec.key === "sinAprobado") return `${sw}<span class="muted">Sin aprobado</span>`;
          return v === null ? "—" : `${sw}${pct.format(v * 100)}%`;
        },
        csv: (v, r) => (r.exec.key === "sinAprobado" ? "sin aprobado" : v === null ? "" : (v * 100).toFixed(1)),
      },
    );
    // Descriptivas al final: los montos quedan a la vista sin desplazar la tabla
    const text = (key, label, get) => ({
      key, label, get, cls: "trunc",
      html: (v) => `<span title="${escapeHtml(v)}">${escapeHtml(v)}</span>`,
      csv: (v) => v,
    });
    if (t.level === "unidad_responsable") {
      cols.push(
        {
          key: "plazas", label: "Plazas", num: true,
          get: (r) => (r.n.plazas !== undefined ? r.n.plazas : null),
          html: (v) => (v === null ? "—" : formatInt(v)),
          csv: (v) => (v === null ? "" : String(v)),
        },
        text("clave", "Clave", (r) => r.n.clave || ""),
        text("ramo", "Ramo", (r) => r.ramo),
        text("tipoUr", "Tipo de UR", (r) => r.n.tipo_ur || SIN_CLASIFICAR),
      );
    }
    if (isEnt) {
      cols.push({
        ...money("directo", "Gasto federal directo"),
        title: "Ejercido por los entes federales en el estado, aparte de las transferencias. La Ciudad de México incluye a las oficinas centrales",
        get: (r) => r.n.gasto_federal_directo?.ejercido ?? null,
      });
    }
    if (t.level === "subfuncion") {
      cols.push(
        text("funcion", "Función", (r) => r.funcion),
        text("finalidad", "Finalidad", (r) => r.finalidad),
        text("clave", "Clave", (r) => r.n.clave),
      );
    }
    if (t.level === "ramo") {
      cols.push(
        text("poder", "Poder", (r) => PODER_LABELS[r.n.poder] || ""),
        text("tipoRamo", "Tipo de ramo", (r) => TIPO_RAMO_LABELS[r.n.tipo_ramo] || r.n.tipo_ramo || ""),
      );
    }
    return cols;
  }

  /* ---------------- Datos ---------------- */
  function allRows() {
    const out = [];
    for (const [id, n] of ctx.raw) {
      if (n.tipo !== t.level || !ctx.passesFilters(id)) continue;
      const b = ctx.budgetOf(n);
      const ramo = n.tipo === "unidad_responsable" ? ctx.ramoOf(n) : null;
      const funcion = n.tipo === "subfuncion" ? ctx.parentOf(id) : null;
      const finalidad = funcion && ctx.parentOf(funcion);
      const nameOf = (x) => (x ? ctx.raw.get(x).nombre : "");
      out.push({
        id, n, b,
        name: n.tipo === "ramo" ? `${n.clave} · ${n.nombre}` : n.nombre,
        ramo: ramo ? `${ramo.clave} · ${ramo.nombre}` : "",
        funcion: nameOf(funcion),
        finalidad: nameOf(finalidad),
        exec: execInfo(b),
        search: normalize(`${n.nombre} ${n.clave || ""} ${ramo ? ramo.nombre : ""} ${nameOf(funcion)} ${nameOf(finalidad)}`),
      });
    }
    return out;
  }

  function compute(cols) {
    const q = normalize(t.query).trim().split(/\s+/).filter(Boolean);
    const group = EXEC_GROUPS[t.exec];
    rows = allRows().filter((r) => group.test(r.exec.key) && q.every((w) => r.search.includes(w)));
    const col = cols.find((c) => c.key === t.sort.key) || cols[0];
    const dir = t.sort.dir;
    rows.sort((a, b) => {
      const va = col.get(a);
      const vb = col.get(b);
      // Vacíos siempre al final
      if (va === null || va === "") return vb === null || vb === "" ? 0 : 1;
      if (vb === null || vb === "") return -1;
      if (typeof va === "number") return va === vb ? 0 : (va < vb ? -1 : 1) * dir;
      return String(va).localeCompare(String(vb), "es") * dir;
    });
  }

  /* ---------------- Dibujo ---------------- */
  function buildShell() {
    root.innerHTML = `
      <div class="tv-toolbar">
        <div class="tv-levels" role="group" aria-label="Nivel">
          ${Object.entries(LEVELS)
            .map(([k, v]) => `<button type="button" data-level="${k}" aria-pressed="false">${v.label}</button>`)
            .join("")}
        </div>
        <div class="tv-filters">
          <input type="search" id="tv-query" placeholder="Filtrar por nombre o clave…" aria-label="Filtrar la tabla" autocomplete="off" spellcheck="false">
          <select id="tv-exec" aria-label="Filtrar por ejecución">
            ${Object.entries(EXEC_GROUPS).map(([k, g]) => `<option value="${k}">${g.label}</option>`).join("")}
          </select>
          <button type="button" class="btn tv-csv" id="tv-csv">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>Descargar CSV
          </button>
        </div>
      </div>
      <p class="tv-summary" id="tv-summary" aria-live="polite"></p>
      <div class="tv-scroll" tabindex="0" aria-label="Tabla de presupuesto">
        <table class="tv-table" id="tv-table"></table>
      </div>`;

    root.addEventListener("click", (ev) => {
      const lv = ev.target.closest("[data-level]");
      if (lv) {
        t.level = lv.dataset.level;
        if (!columns().some((c) => c.key === t.sort.key)) t.sort = { key: "ejercido", dir: -1 };
        render();
        return;
      }
      const th = ev.target.closest("[data-sort]");
      if (th) {
        const key = th.dataset.sort;
        const col = columns().find((c) => c.key === key);
        if (t.sort.key === key) t.sort.dir *= -1;
        else t.sort = { key, dir: col.num ? -1 : 1 };
        render();
        return;
      }
      const node = ev.target.closest("[data-node]");
      if (node) {
        ctx.onOpen(node.dataset.node);
        return;
      }
      const tr = ev.target.closest("tr[data-row]");
      if (tr && !window.getSelection()?.toString()) ctx.onOpen(tr.dataset.row);
      if (ev.target.closest("#tv-csv")) downloadCsv();
    });
    root.querySelector("#tv-query").addEventListener("input", (ev) => {
      t.query = ev.target.value;
      render();
    });
    root.querySelector("#tv-exec").addEventListener("change", (ev) => {
      t.exec = ev.target.value;
      render();
    });
    built = true;
  }

  function render() {
    if (!built) buildShell();
    const cols = columns();
    compute(cols);
    root.querySelectorAll("[data-level]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.level === t.level)));

    const head = cols
      .map((c) => {
        const active = c.key === t.sort.key;
        const aria = active ? (t.sort.dir < 0 ? "descending" : "ascending") : "none";
        const arrow = active ? (t.sort.dir < 0 ? "↓" : "↑") : "";
        return `<th scope="col" class="${c.num ? "num" : ""}" aria-sort="${aria}">
          <button type="button" data-sort="${c.key}"${c.title ? ` title="${escapeHtml(c.title)}"` : ""}>${c.label}<span class="arrow" aria-hidden="true">${arrow}</span></button></th>`;
      })
      .join("");

    const body = rows.length
      ? rows
          .map(
            (r) => `<tr data-row="${escapeHtml(r.id)}">${cols
              .map((c, i) => {
                const v = c.get(r);
                const cell = c.html(v, r);
                return i === 0 ? `<th scope="row">${cell}</th>` : `<td class="${c.num ? "num" : c.cls || ""}">${cell}</td>`;
              })
              .join("")}</tr>`,
          )
          .join("")
      : `<tr><td class="empty" colspan="${cols.length}">Ninguna fila coincide con los filtros.</td></tr>`;

    // Totales de las filas visibles
    const sum = (k) => rows.reduce((s, r) => s + (r.b?.[k] || 0), 0);
    const tot = { aprobado: sum("aprobado"), modificado: sum("modificado"), ejercido: sum("ejercido") };
    const totPct = tot.aprobado > 0 ? tot.ejercido / tot.aprobado : null;
    const foot = rows.length
      ? `<tfoot><tr>${cols
          .map((c, i) => {
            if (i === 0) return `<th scope="row">Total (${formatInt(rows.length)})</th>`;
            if (tot[c.key] !== undefined) return `<td class="num" title="${formatMoneyFull(tot[c.key])}">${mdp.format(tot[c.key] / 1e6)}</td>`;
            if (c.key === "diferencia") {
              const d = tot.ejercido - tot.aprobado;
              return `<td class="num">${d > 0 ? "+" : d < 0 ? "−" : ""}${mdp.format(Math.abs(d) / 1e6)}</td>`;
            }
            if (c.key === "pct") return `<td class="num">${totPct === null ? "—" : pct.format(totPct * 100) + "%"}</td>`;
            if (c.key === "directo") {
              const d = rows.reduce((s, r) => s + (c.get(r) || 0), 0);
              return `<td class="num" title="${formatMoneyFull(d)}">${mdp.format(d / 1e6)}</td>`;
            }
            if (c.key === "plazas") return `<td class="num">${formatInt(rows.reduce((s, r) => s + (r.n.plazas || 0), 0))}</td>`;
            return "<td></td>";
          })
          .join("")}</tr></tfoot>`
      : "";

    root.querySelector("#tv-table").innerHTML = `<caption class="sr-only">${LEVELS[t.level].label}: presupuesto en millones de pesos</caption>
      <thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}`;

    root.querySelector("#tv-summary").innerHTML =
      `<b>${formatInt(rows.length)}</b> ${LEVELS[t.level].label.toLowerCase()} · montos en <b>millones de pesos</b> (nominales) · ` +
      `clic en una fila para verla en el mapa. Los filtros de poder y tipo de UR de la barra lateral también aplican aquí.`;
  }

  /* ---------------- CSV ---------------- */
  function downloadCsv() {
    const cols = columns();
    const q = (s) => (/[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const header = cols.map((c) => q(c.unit ? `${c.label} (pesos)` : c.label));
    const lines = [["id", ...header].join(",")];
    for (const r of rows) lines.push([q(r.id), ...cols.map((c) => q(c.csv(c.get(r), r)))].join(","));
    const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `gobierno-mx-2025-${LEVELS[t.level].file}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  return {
    open() {
      root.hidden = false;
      render();
    },
    close() {
      root.hidden = true;
    },
    get isOpen() {
      return !root.hidden;
    },
    /** Vuelve a dibujar si está abierta (cambio de filtros, colores o tema). */
    refresh() {
      if (!root.hidden) render();
    },
  };
}

