// Índice del buscador de Ajustes, sacado del propio código: cada recuadro, campo y casilla, con su ayuda.
// `node scripts/settings-index.mjs` lo escribe en src/settingsIndex.json. Una prueba avisa si se queda atrás.
import ts from "typescript";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const OUT = resolve(ROOT, "src/settingsIndex.json");
const SKIP = new Set(["Help", "MixerEmbedded", "MixerWindow", "SceneManager", "TalkTimelineView", "ProgramScreen", "Advanced"]);
const clean = (x) => x.replace(/\s+/g, " ").trim();

const files = new Map();
function file(path) {
  if (!files.has(path)) {
    const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const fns = new Map();
    const imports = new Map();
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name) fns.set(st.name.text, st);
      if (ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings) && st.moduleSpecifier.text.startsWith(".")) {
        const p = resolve(dirname(path), `${st.moduleSpecifier.text}.tsx`);
        if (existsSync(p)) for (const e of st.importClause.namedBindings.elements) imports.set(e.name.text, p);
      }
    }
    files.set(path, { sf, fns, imports });
  }
  return files.get(path);
}

const isEl = (n) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n);
const open = (n) => (ts.isJsxElement(n) ? n.openingElement : n);
const tag = (n) => open(n).tagName.getText();
function attr(n, name) {
  const a = open(n).attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText() === name);
  const i = a?.initializer;
  if (!i) return "";
  if (ts.isStringLiteral(i)) return i.text;
  return i.expression && ts.isStringLiteralLike(i.expression) ? i.expression.text : "";
}

/** Texto de un trozo. `help`: solo lo de dentro de las ayudas; si no, solo lo de fuera. */
function text(n, help, inHelp = false) {
  if (ts.isJsxText(n)) return inHelp === help ? n.text : "";
  if (isEl(n)) {
    const t = tag(n);
    if (t === "Help") return ts.isJsxElement(n) ? ` ${n.children.map((c) => text(c, help, true)).join("")} ` : "";
    if (!inHelp && ["select", "input", "option", "button", "textarea", "code"].includes(t)) return "";
  }
  if (ts.isStringLiteralLike(n)) return ts.isJsxExpression(n.parent) || ts.isArrayLiteralExpression(n.parent) ? (inHelp === help ? ` ${n.text} ` : "") : "";
  if (ts.isJsxAttributes(n)) return "";
  if (ts.isJsxExpression(n) && !inHelp && n.expression && !ts.isStringLiteralLike(n.expression)) return "";
  let out = "";
  n.forEachChild((c) => {
    out += text(c, help, inHelp);
  });
  return out;
}

export function buildIndex() {
  const main = resolve(ROOT, "src/components/SettingsPanel.tsx");
  const rows = [];
  const seen = new Set();
  const add = (tab, label, help) => {
    const l = clean(clean(label).split(":")[0].replace(/[()\s:›·]+$/, (m) => (m.includes(")") ? ")" : "")));
    if (l.length < 3 || !/\p{L}{2}/u.test(l)) return;
    const k = `${tab}|${l}`;
    const h = clean(help);
    if (seen.has(k)) {
      const r = rows.find((x) => x.tab === tab && x.label === l);
      if (!r.help) r.help = h;
      return;
    }
    seen.add(k);
    rows.push({ tab, label: l, help: h });
  };
  const visit = (n, tab, path, stack) => {
    if (isEl(n)) {
      const t = tag(n);
      const cls = attr(n, "className");
      const parent = n.parent && ts.isJsxElement(n.parent) ? n.parent : null;
      if (["legend", "h4", "summary"].includes(t) || /\b(field-label|check-field|check-row|talk-sub)\b/.test(cls)) {
        let help = text(n, true);
        // La ayuda suelta de un recuadro cuenta para su título; la de un campo, para el campo
        if (parent && (t === "legend" || cls.includes("field-label"))) help += parent.children.filter((c) => isEl(c) && tag(c) === "Help").map((c) => text(c, true)).join(" ");
        add(tab, text(n, false), help);
      } else if (t === "span" && parent && tag(parent) === "label" && /\bfield\b/.test(attr(parent, "className")) && parent.children.find(isEl) === n && !cls) add(tab, text(n, false), text(n, true));
      if (/^[A-Z]/.test(t)) {
        const label = attr(n, "label") || (t === "VideoOutputsEditor" ? attr(n, "title") : "");
        if (label && t !== "Secs") add(tab, label, attr(n, "help") || attr(n, "hint"));
        if (!SKIP.has(t) && !stack.includes(t)) {
          const f = file(path);
          const from = f.fns.has(t) ? path : f.imports.get(t);
          const fn = from && file(from).fns.get(t);
          if (fn?.body) visit(fn.body, tab, from, [...stack, t]);
        }
      }
    }
    n.forEachChild((c) => visit(c, tab, path, stack));
  };
  const panel = file(main).fns.get("SettingsPanel");
  const roots = (n) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && ts.isBinaryExpression(n.left) && n.left.left.getText() === "tab" && ts.isStringLiteral(n.left.right)) {
      visit(n.right, n.left.right.text, main, []);
      return;
    }
    n.forEachChild(roots);
  };
  roots(panel.body);
  return `[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = buildIndex();
  writeFileSync(OUT, out);
  console.log(`${JSON.parse(out).length} ajustes en el índice`);
}
