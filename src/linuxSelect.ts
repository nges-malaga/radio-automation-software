/**
 * Desplegables propios en Linux. El <select> de WebKitGTK abre un menú del
 * sistema: sale blanco, recortado a unas pocas filas si está cerca del borde y
 * se cierra solo cuando la página se repinta. Aquí se sustituye por una lista
 * nuestra para todos los <select>, sin tocar cada uno: al elegir se cambia el
 * valor y se avisa con los eventos normales (input y change).
 */

interface Open {
  sel: HTMLSelectElement;
  box: HTMLDivElement;
  items: { el: HTMLDivElement; value: string; index: number; text: string }[];
  active: number;
  title: string | null;
}

const GAP = 4;
const EDGE = 8;
const MAX_H = 420;

let open: Open | null = null;
let typed = "";
let typedAt = 0;

function close() {
  open?.box.remove();
  open?.sel.removeAttribute("aria-expanded");
  if (open?.title && !open.sel.title) open.sel.title = open.title;
  open = null;
  typed = "";
}

function setActive(i: number, scroll = true) {
  if (!open || !open.items[i]) return;
  open.items[open.active]?.el.classList.remove("on");
  open.active = i;
  const el = open.items[i].el;
  el.classList.add("on");
  if (scroll) el.scrollIntoView({ block: "nearest" });
}

function choose(i: number) {
  if (!open) return;
  const { sel, items } = open;
  const it = items[i];
  close();
  if (!it || !sel.isConnected || sel.disabled) return;
  // Mientras estaba abierta la lista puede haber cambiado: manda el valor.
  const opts = Array.from(sel.options);
  const at = opts[it.index]?.value === it.value ? it.index : opts.findIndex((o) => o.value === it.value);
  if (at < 0 || at === sel.selectedIndex) return;
  sel.selectedIndex = at;
  sel.dispatchEvent(new Event("input", { bubbles: true }));
  sel.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Hueco de la ventana y escala, medidos: valen con cualquier tamaño de interfaz (zoom). */
function viewport() {
  const p = document.createElement("div");
  p.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none";
  const q = document.createElement("div");
  q.style.cssText = "width:100px;height:1px";
  p.append(q);
  document.body.append(p);
  const v = p.getBoundingClientRect();
  const k = q.getBoundingClientRect().width / 100 || 1;
  p.remove();
  return { w: v.width, h: v.height, k };
}

function place(sel: HTMLSelectElement, box: HTMLDivElement) {
  const { w: vw, h: vh, k } = viewport();
  const px = (n: number) => `${n / k}px`;
  const r = sel.getBoundingClientRect();
  const gap = GAP * k;
  const edge = EDGE * k;
  const below = vh - r.bottom - gap - edge;
  const above = r.top - gap - edge;
  const keep = box.scrollTop;
  box.style.maxHeight = "none";
  box.style.minWidth = px(r.width);
  box.style.maxWidth = px(vw - edge * 2);
  box.style.left = "0px";
  box.style.top = "0px";
  box.style.bottom = "auto";
  const n = box.getBoundingClientRect();
  const want = Math.min(MAX_H * k, n.height);
  const up = below < want && above > below;
  box.style.maxHeight = px(Math.max(60 * k, Math.min(want, up ? above : below)));
  box.style.left = px(Math.max(edge, Math.min(r.left, vw - n.width - edge)));
  if (up) {
    box.style.top = "auto";
    box.style.bottom = px(vh - r.top + gap);
  } else box.style.top = px(r.bottom + gap);
  box.scrollTop = keep;
}

function show(sel: HTMLSelectElement) {
  close();
  const box = document.createElement("div");
  box.className = "lx-select";
  box.setAttribute("role", "listbox");
  const items: Open["items"] = [];
  let group: Element | null = null;
  Array.from(sel.options).forEach((o, index) => {
    const g = o.parentElement instanceof HTMLOptGroupElement ? o.parentElement : null;
    if (g && g !== group) {
      const h = document.createElement("div");
      h.className = "lx-select-group";
      h.textContent = g.label;
      box.append(h);
    }
    group = g;
    if (o.hidden) return;
    const el = document.createElement("div");
    el.className = "lx-select-item";
    el.setAttribute("role", "option");
    el.textContent = o.label || o.text || "\u00a0";
    if (o.title) el.title = o.title;
    if (index === sel.selectedIndex) {
      el.classList.add("sel");
      el.setAttribute("aria-selected", "true");
    }
    if (o.disabled || g?.disabled) el.classList.add("off");
    else {
      const n = items.length;
      items.push({ el, value: o.value, index, text: (o.label || o.text).toLocaleLowerCase() });
      el.addEventListener("mousemove", () => open?.active !== n && setActive(n, false));
      el.addEventListener("click", () => choose(n));
    }
    box.append(el);
  });
  // Lo que pasa dentro no llega a la fila, la ventana flotante… que lo contiene.
  for (const t of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "wheel", "contextmenu"])
    box.addEventListener(t, (e) => {
      e.stopPropagation();
      // (también evita que un <label> que lo envuelva reaccione)
      if (t === "click" || (t === "mousedown" && e.target !== box)) e.preventDefault();
    });
  // Dentro del mismo contenedor: así las ventanas que se cierran «al pulsar
  // fuera» no lo toman por fuera. Con popover queda por encima de todo.
  (sel.parentElement ?? document.body).append(box);
  if (typeof box.showPopover === "function") {
    box.popover = "manual";
    box.showPopover();
  }
  sel.setAttribute("aria-expanded", "true");
  // Sin el globo de ayuda encima de la lista mientras está abierta.
  const title = sel.getAttribute("title");
  sel.removeAttribute("title");
  box.title = "";
  open = { sel, box, items, active: -1, title };
  place(sel, box);
  const cur = items.findIndex((i) => i.index === sel.selectedIndex);
  setActive(cur < 0 ? 0 : cur, false);
  const el = open.items[open.active]?.el;
  if (el) box.scrollTop = el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2;
}

function usable(t: EventTarget | null): HTMLSelectElement | null {
  const sel = t instanceof Element ? t.closest("select") : null;
  return sel && !sel.disabled && !sel.multiple && sel.size <= 1 ? sel : null;
}

function onKey(e: KeyboardEvent) {
  if (!open) {
    const sel = usable(e.target);
    if (sel && !e.ctrlKey && !e.metaKey && [" ", "Enter", "ArrowDown", "ArrowUp", "F4"].includes(e.key)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      show(sel);
    }
    return;
  }
  if (!open.sel.isConnected) return close();
  if (e.key === "Tab") return close();
  if (["Control", "Shift", "Alt", "Meta", "AltGraph"].includes(e.key)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const last = open.items.length - 1;
  const a = open.active;
  if (e.key === "Escape") close();
  else if (e.key === "Enter" || (e.key === " " && !typed)) choose(a);
  else if (e.key === "ArrowDown") setActive(Math.min(last, a + 1));
  else if (e.key === "ArrowUp") setActive(Math.max(0, a - 1));
  else if (e.key === "PageDown") setActive(Math.min(last, a + 10));
  else if (e.key === "PageUp") setActive(Math.max(0, a - 10));
  else if (e.key === "Home") setActive(0);
  else if (e.key === "End") setActive(last);
  else if (e.key.length === 1) {
    // Escribir salta a la opción que empieza así.
    const now = Date.now();
    typed = now - typedAt > 900 ? e.key : typed + e.key;
    typedAt = now;
    const i = open.items.findIndex((x) => x.text.startsWith(typed.toLocaleLowerCase()));
    if (i >= 0) setActive(i);
  }
}

export function installLinuxSelect(): void {
  window.addEventListener(
    "mousedown",
    (e) => {
      if (open?.box.contains(e.target as Node)) return;
      const was = open?.sel;
      close();
      const sel = e.button === 0 ? usable(e.target) : null;
      if (!sel) return;
      e.preventDefault(); // que no salga el del sistema
      sel.focus({ preventScroll: true });
      if (sel !== was) show(sel);
    },
    true,
  );
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", close);
  // Si se desplaza lo que hay debajo, la lista sigue a su desplegable.
  window.addEventListener(
    "scroll",
    (e) => {
      if (!open || open.box.contains(e.target as Node)) return;
      if (open.sel.isConnected) place(open.sel, open.box);
      else close();
    },
    true,
  );
}
