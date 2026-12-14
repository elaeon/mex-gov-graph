/* Compartir: copiar enlace, descargar la vista como PNG e insertar en otra página. */

/** Copia texto al portapapeles (con respaldo para navegadores o iframes sin la API). */
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  ta.remove();
  return ok;
}

let toastTimer = 0;
export function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.hidden = false;
  el.classList.remove("out");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add("out");
    toastTimer = setTimeout(() => (el.hidden = true), 250);
  }, 2200);
}

/**
 * Compone todas las capas del grafo (WebGL y 2D) en un PNG con una franja de créditos abajo.
 * sigma dibuja de forma síncrona en refresh(), así que las capas WebGL se pueden copiar justo
 * después sin necesidad de `preserveDrawingBuffer`.
 */
export function exportPng(renderer, { title, subtitle, legend = [], source, filename, colors, area }) {
  renderer.refresh();
  const layers = [...renderer.getContainer().querySelectorAll("canvas")];
  const { width, height } = renderer.getDimensions();
  const dpr = layers[0].width / width;
  // Solo la zona del mapa que se ve (sin lo que tapa el panel de detalle)
  const W = Math.round((area?.width ?? width) * dpr);
  const H = Math.round((area?.height ?? height) * dpr);
  const px = (v) => Math.round(v * dpr);
  const font = getComputedStyle(document.body).fontFamily;

  // Medir la leyenda para saber cuántas líneas ocupa
  const measure = document.createElement("canvas").getContext("2d");
  measure.font = `${px(12)}px ${font}`;
  const pad = px(16);
  const items = legend.map((it) => ({ ...it, w: px(12) + px(6) + measure.measureText(it.label).width + px(14) }));
  const lines = [];
  let line = [];
  let lw = 0;
  for (const it of items) {
    if (line.length && lw + it.w > W - 2 * pad) {
      lines.push(line);
      line = [];
      lw = 0;
    }
    line.push(it);
    lw += it.w;
  }
  if (line.length) lines.push(line);
  const band = px(58) + lines.length * px(20);

  const out = document.createElement("canvas");
  out.width = W;
  out.height = H + band;
  const ctx = out.getContext("2d");
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, out.width, out.height);
  for (const c of layers) ctx.drawImage(c, 0, 0, W, H, 0, 0, W, H);

  // Franja de créditos
  ctx.fillStyle = colors.band;
  ctx.fillRect(0, H, W, band);
  ctx.fillStyle = colors.border;
  ctx.fillRect(0, H, W, Math.max(1, px(1)));
  ctx.textBaseline = "alphabetic";
  let y = H + px(24);
  ctx.font = `700 ${px(15)}px ${font}`;
  ctx.fillStyle = colors.ink;
  ctx.fillText(title, pad, y);
  ctx.font = `${px(11)}px ${font}`;
  ctx.fillStyle = colors.muted;
  ctx.textAlign = "right";
  ctx.fillText(source, W - pad, y);
  ctx.textAlign = "left";
  y += px(20);
  ctx.font = `${px(12)}px ${font}`;
  ctx.fillText(subtitle, pad, y);
  for (const ln of lines) {
    y += px(20);
    let x = pad;
    for (const it of ln) {
      ctx.fillStyle = it.color;
      ctx.beginPath();
      ctx.arc(x + px(6), y - px(4), px(5), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = colors.ink;
      ctx.font = `${px(12)}px ${font}`;
      ctx.fillText(it.label, x + px(16), y);
      x += it.w;
    }
  }

  return new Promise((resolve) => {
    out.toBlob((blob) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      resolve(blob);
    }, "image/png");
  });
}

/**
 * Menú "Compartir" de la barra superior.
 * ctx: { link(embed) -> URL, isTable() -> bool, png() -> Promise }
 */
export function setupShare(ctx) {
  const btn = document.getElementById("btn-share");
  const menu = document.getElementById("share-menu");
  const embedBox = document.getElementById("share-embed");
  const embedCode = document.getElementById("share-embed-code");
  const embedBtn = menu.querySelector('[data-share="embed"]');
  const pngBtn = menu.querySelector('[data-share="png"]');
  const pngNote = document.getElementById("share-png-note");

  const iframe = () =>
    `<iframe src="${ctx.link(true)}" width="100%" height="600" style="border:0" loading="lazy" ` +
    `allow="fullscreen; clipboard-write" title="Grafo del Gobierno de México 2025"></iframe>`;

  const isOpen = () => !menu.hidden;
  const open = () => {
    const table = ctx.isTable();
    pngBtn.disabled = table;
    pngNote.textContent = table ? "No disponible en la tabla: usa «Descargar CSV»" : "La vista actual del mapa, con créditos";
    embedBox.hidden = true;
    embedBtn.setAttribute("aria-expanded", "false");
    menu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    menu.querySelector("button:not(:disabled)")?.focus();
  };
  const close = ({ focus = true } = {}) => {
    if (!isOpen()) return;
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    if (focus) btn.focus();
  };

  btn.addEventListener("click", () => (isOpen() ? close() : open()));
  document.addEventListener("pointerdown", (ev) => {
    if (isOpen() && !menu.contains(ev.target) && !btn.contains(ev.target)) close({ focus: false });
  });

  menu.addEventListener("click", async (ev) => {
    const item = ev.target.closest("[data-share]");
    if (!item || item.disabled) return;
    const action = item.dataset.share;
    if (action === "link") {
      const ok = await copyText(ctx.link(false));
      close();
      toast(ok ? "Enlace copiado" : "No se pudo copiar el enlace");
    } else if (action === "png") {
      close();
      await ctx.png();
      toast("Imagen descargada");
    } else if (action === "embed") {
      const show = embedBox.hidden;
      embedBox.hidden = !show;
      embedBtn.setAttribute("aria-expanded", String(show));
      if (show) {
        embedCode.value = iframe();
        embedCode.focus();
        embedCode.select();
      }
    } else if (action === "copy-embed") {
      const ok = await copyText(embedCode.value);
      close();
      toast(ok ? "Código copiado" : "No se pudo copiar el código");
    }
  });

  return { isOpen, close };
}
