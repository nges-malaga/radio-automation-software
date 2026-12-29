import { useEffect, useRef, useState } from "react";
import { onAsk, type Ask } from "./touch";

/**
 * Lo que necesita el mando en la ventana táctil: esa ventana nunca coge el
 * foco, así que ni el teclado físico ni las listas y avisos de Windows sirven.
 */
export function TouchKit() {
  return (
    <>
      <Keys />
      <Picker />
      <Asker />
    </>
  );
}

// ------------------------------------------------------------ teclado

type Field = HTMLInputElement | HTMLTextAreaElement;
const TEXT = new Set(["text", "search", "number", "password", "tel", "url", "email", ""]);
const isField = (e: Element | null): e is Field =>
  !!e && ((e instanceof HTMLInputElement && TEXT.has(e.type)) || e instanceof HTMLTextAreaElement) && !e.disabled && !e.readOnly;

const LETTERS = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
  ["a", "s", "d", "f", "g", "h", "j", "k", "l", "ñ"],
  ["z", "x", "c", "v", "b", "n", "m", ",", "."],
];
const SIGNS = [
  ["á", "é", "í", "ó", "ú", "ü", "ç", "à", "è", "ò"],
  ["¿", "?", "¡", "!", ":", ";", "(", ")", "\"", "'"],
  ["-", "_", "/", "&", "@", "#", "%", "+", "=", "*"],
  ["€", "$", "«", "»", "…", "·", "º", "ª", ","],
];
const NUMS = [["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"], ["-", "0", "."]];

/** Cambia el valor como si se hubiera tecleado (React se entera por «input»). */
function put(el: Field, value: string, caret: number | null) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  if (caret !== null) {
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      /* los numéricos no tienen cursor */
    }
  }
}

function type(el: Field, what: string | "back") {
  let a: number | null = null;
  let b: number | null = null;
  try {
    a = el.selectionStart;
    b = el.selectionEnd;
  } catch {
    /* numéricos */
  }
  const v = el.value;
  const from = a ?? v.length;
  const to = b ?? v.length;
  if (what === "back") {
    const cut = from === to ? Math.max(0, from - 1) : from;
    return put(el, v.slice(0, cut) + v.slice(to), a === null ? null : cut);
  }
  const next = v.slice(0, from) + what + v.slice(to);
  if (el.maxLength > 0 && next.length > el.maxLength) return;
  put(el, next, a === null ? null : from + what.length);
}

function Keys() {
  const [el, setEl] = useState<Field | null>(null);
  const [shift, setShift] = useState(false);
  const [signs, setSigns] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const cur = useRef<Field | null>(null);
  const close = () => {
    const old = cur.current;
    cur.current = null;
    setEl(null);
    // Sin foco de verdad no hay «blur»: se avisa, que muchos campos guardan ahí.
    if (old && !document.hasFocus()) old.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    old?.blur();
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const tap = (e: Event) => {
      const t = e.target as Element | null;
      if (box.current?.contains(t)) return;
      if (isField(t)) {
        if (cur.current === t) return;
        if (cur.current) closeRef.current();
        cur.current = t;
        setShift(false);
        setSigns(false);
        setEl(t);
      } else if (cur.current) closeRef.current();
    };
    document.addEventListener("click", tap, true);
    return () => document.removeEventListener("click", tap, true);
  }, []);
  // El mando se encoge para que el campo no quede debajo del teclado.
  useEffect(() => {
    document.documentElement.classList.toggle("tk-on", !!el);
    if (!el) return;
    const t = window.setTimeout(() => el.scrollIntoView({ block: "nearest" }), 60);
    // El campo desapareció (se cerró su panel): fuera teclado.
    const gone = window.setInterval(() => !el.isConnected && closeRef.current(), 400);
    return () => {
      window.clearTimeout(t);
      window.clearInterval(gone);
    };
  }, [el]);
  if (!el) return null;
  const numeric = el instanceof HTMLInputElement && (el.type === "number" || el.inputMode === "numeric");
  const press = (k: string) => {
    type(el, shift && !signs ? k.toUpperCase() : k);
    if (shift) setShift(false);
  };
  const enter = () => {
    if (el instanceof HTMLTextAreaElement) return type(el, "\n");
    const go = el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    if (go) el.form?.requestSubmit();
    close();
  };
  const key = (label: string, on: () => void, cls = "", aria?: string) => (
    <button key={label} type="button" className={`tk-key ${cls}`} aria-label={aria} onPointerDown={(e) => (e.preventDefault(), on())} onMouseDown={(e) => e.preventDefault()}>
      {label}
    </button>
  );
  const rows = numeric ? NUMS : signs ? SIGNS : LETTERS;
  return (
    <div className={`tk ${numeric ? "tk-num" : ""}`} ref={box} role="group" aria-label="Teclado en pantalla">
      {rows.map((r, i) => (
        <div className="tk-row" key={i}>
          {!numeric && i === 3 && key("⇧", () => setShift((v) => !v), shift ? "wide on" : "wide", "Mayúsculas")}
          {r.map((k) => key(shift && !signs ? k.toUpperCase() : k, () => press(k)))}
          {i === 3 && key("⌫", () => type(el, "back"), "wide", "Borrar")}
        </div>
      ))}
      <div className="tk-row">
        {!numeric && key(signs ? "abc" : "áé?!", () => setSigns((v) => !v), "wide", signs ? "Letras" : "Acentos y signos")}
        {!numeric && key(" ", () => press(" "), "space", "Espacio")}
        {key("↵", enter, "wide accent", "Intro")}
        {key("▾", close, "wide", "Ocultar el teclado")}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ listas desplegables

function Picker() {
  const [sel, setSel] = useState<HTMLSelectElement | null>(null);
  useEffect(() => {
    const at = (e: Event) => (e.target as Element | null)?.closest?.("select") as HTMLSelectElement | null;
    const stop = (e: Event) => at(e) && e.preventDefault();
    const tap = (e: Event) => {
      const s = at(e);
      if (!s) return;
      e.preventDefault();
      if (!s.disabled) setSel(s);
    };
    document.addEventListener("mousedown", stop, true);
    document.addEventListener("click", tap, true);
    return () => {
      document.removeEventListener("mousedown", stop, true);
      document.removeEventListener("click", tap, true);
    };
  }, []);
  if (!sel) return null;
  const pick = (v: string) => {
    setSel(null);
    if (v === sel.value) return;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(sel, v);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  };
  return (
    <div className="tk-shade" onClick={(e) => e.target === e.currentTarget && setSel(null)}>
      <div className="tk-list" role="listbox" aria-label={sel.getAttribute("aria-label") ?? "Elegir"}>
        {Array.from(sel.options).map((o, i) => (
          <button key={`${o.value}${i}`} type="button" role="option" aria-selected={o.value === sel.value} className={o.value === sel.value ? "on" : ""} disabled={o.disabled} onClick={() => pick(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ avisos y preguntas

function Asker() {
  const [q, setQ] = useState<Ask[]>([]);
  useEffect(() => {
    onAsk((a) => setQ((v) => [...v, a]));
    const old = window.alert;
    window.alert = (m?: unknown) => setQ((v) => [...v, { text: String(m ?? ""), ask: false, done: () => undefined }]);
    return () => {
      onAsk(null);
      window.alert = old;
    };
  }, []);
  const a = q[0];
  if (!a) return null;
  const end = (ok: boolean) => {
    setQ((v) => v.slice(1));
    a.done(ok);
  };
  return (
    <div className="tk-shade">
      <div className="tk-ask" role="alertdialog" aria-label={a.text}>
        <p>{a.text}</p>
        <div>
          {a.ask && (
            <button type="button" className="btn" onClick={() => end(false)}>
              Cancelar
            </button>
          )}
          <button type="button" className="btn btn-accent" onClick={() => end(true)}>
            Aceptar
          </button>
        </div>
      </div>
    </div>
  );
}
