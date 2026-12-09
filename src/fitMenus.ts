/**
 * Menús contextuales siempre enteros dentro de la ventana. Vale para todos los
 * `.ctx-menu` de la aplicación: si un menú se sale por abajo o por la derecha,
 * se desplaza (con `translate`, que React no toca) hasta caber; si es más alto
 * que la ventana, ocupa todo el alto y se desplaza por dentro.
 */
const SEL = ".ctx-menu, .plrow-block-menu-fixed, .show-picker-menu, .mx-gear-menu";
const M = 6;

function fit(el: HTMLElement) {
  const vh = window.innerHeight;
  const vw = window.innerWidth;
  el.style.maxHeight = `${vh - 2 * M}px`;
  if (getComputedStyle(el).overflowY === "visible") el.style.overflowY = "auto";
  // Posición sin el ajuste anterior.
  const dx0 = Number(el.dataset.fitDx || 0);
  const dy0 = Number(el.dataset.fitDy || 0);
  const r = el.getBoundingClientRect();
  const top = r.top - dy0;
  const left = r.left - dx0;
  let dy = 0;
  let dx = 0;
  if (top + r.height > vh - M) dy = vh - M - r.height - top;
  if (top + dy < M) dy = M - top;
  if (left + r.width > vw - M) dx = vw - M - r.width - left;
  if (left + dx < M) dx = M - left;
  if (dx !== dx0 || dy !== dy0) {
    el.dataset.fitDx = String(dx);
    el.dataset.fitDy = String(dy);
    el.style.translate = `${dx}px ${dy}px`;
  }
}

export function installMenuFit() {
  const seen = new WeakSet<Element>();
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) fit(e.target as HTMLElement);
  });
  const scan = (root: ParentNode) => {
    root.querySelectorAll<HTMLElement>(SEL).forEach((el) => {
      if (!seen.has(el)) {
        seen.add(el);
        ro.observe(el);
      }
      fit(el);
    });
  };
  new MutationObserver((muts) => {
    let any = false;
    for (const m of muts) if (m.addedNodes.length || m.type === "attributes") any = true;
    if (any) scan(document);
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
  window.addEventListener("resize", () => scan(document));
}
