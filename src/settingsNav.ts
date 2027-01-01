import { DEFAULT_SETTINGS, type Settings } from "./types";
import { fold } from "./fold";
import INDEX from "./settingsIndex.json";

export type SettingsTab =
  | "general" | "programs"
  | "autodj" | "mediatypes" | "events" | "campaigns" | "actions"
  | "sound" | "plugins" | "talk" | "video"
  | "streaming" | "calls"
  | "cloud" | "mobile" | "ai" | "api" | "notify"
  | "backup" | "remote" | "network";

export interface NavItem {
  label: string;
  /** Lo que se encuentra dentro: sale al pasar el ratón y cuenta para el buscador */
  sub: string;
  /** Una página, o varias afines que comparten sitio en el menú */
  tabs: { id: SettingsTab; label: string; linux?: boolean }[];
}

/** Menú lateral de Ajustes, por áreas de trabajo de la emisora. */
export const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: "Emisora",
    items: [
      { label: "General", sub: "Identidad, apariencia y arranque", tabs: [{ id: "general", label: "General" }] },
      { label: "Programas", sub: "Metadatos, cartelas y grabación del directo", tabs: [{ id: "programs", label: "Programas" }] },
    ],
  },
  {
    title: "Programación",
    items: [
      { label: "AutoDJ", sub: "Rotación, energía, intros y tipos de medio", tabs: [{ id: "autodj", label: "Rotación" }, { id: "mediatypes", label: "Tipos de medio" }] },
      { label: "Eventos y campañas", sub: "Emisiones programadas, cuñas y jingles", tabs: [{ id: "events", label: "Eventos" }, { id: "campaigns", label: "Campañas" }] },
      { label: "Acciones", sub: "Secuencias de órdenes con un botón", tabs: [{ id: "actions", label: "Acciones" }] },
    ],
  },
  {
    title: "Audio y vídeo",
    items: [
      { label: "Consola", sub: "Canales, buses, salidas y plugins", tabs: [{ id: "sound", label: "Canales y buses" }, { id: "plugins", label: "Plugins VST" }] },
      { label: "Botón HABLAR", sub: "Micros, música, luz ON AIR y su secuencia", tabs: [{ id: "talk", label: "Botón HABLAR" }] },
      { label: "Vídeo", sub: "PGM, retorno, fuentes y encoder", tabs: [{ id: "video", label: "Vídeo" }] },
    ],
  },
  {
    title: "Emisión",
    items: [
      { label: "Streaming", sub: "Icecast, FLAC, AAC, RTMP y NDI", tabs: [{ id: "streaming", label: "Streaming" }] },
      { label: "Llamadas", sub: "Oyentes al aire desde NGRADIO", tabs: [{ id: "calls", label: "Llamadas" }] },
    ],
  },
  {
    title: "Conexiones",
    items: [
      { label: "Nube (maestro)", sub: "Equipos de la emisora y panel web", tabs: [{ id: "cloud", label: "Nube (maestro)" }] },
      { label: "Control remoto", sub: "Directo, lista y consola desde el móvil", tabs: [{ id: "mobile", label: "Control remoto" }] },
      { label: "Inteligencia artificial", sub: "Metadatos IA, asistente y transcripción", tabs: [{ id: "ai", label: "Inteligencia artificial" }] },
      { label: "API y avisos", sub: "Datos para la web y notificaciones por eventos", tabs: [{ id: "api", label: "API" }, { id: "notify", label: "Notificaciones" }] },
    ],
  },
  {
    title: "Sistema",
    items: [
      {
        label: "Mantenimiento",
        sub: "Actualizaciones, copias de seguridad y diagnóstico",
        tabs: [{ id: "backup", label: "Mantenimiento" }, { id: "remote", label: "Acceso remoto", linux: true }, { id: "network", label: "Red", linux: true }],
      },
    ],
  },
];

const ITEMS = NAV_GROUPS.flatMap((g) => g.items);
export const navItemOf = (tab: SettingsTab): NavItem => ITEMS.find((i) => i.tabs.some((t) => t.id === tab)) ?? ITEMS[0];
export const isSettingsTab = (x: unknown): x is SettingsTab => ITEMS.some((i) => i.tabs.some((t) => t.id === x));
/** «AutoDJ › Tipos de medio» */
export function tabPath(tab: SettingsTab): string {
  const item = navItemOf(tab);
  const t = item.tabs.find((x) => x.id === tab);
  return item.tabs.length > 1 && t && t.label !== item.label ? `${item.label} › ${t.label}` : item.label;
}

// -------------------------------------------------------------- buscador

export interface SettingHit {
  tab: SettingsTab;
  /** Vacío: el apartado entero */
  label: string;
  path: string;
}

/** Otras formas de llamar a lo mismo. */
const ALSO: Record<string, string> = {
  "Luz ON AIR": "lámpara bombilla testigo rojo piloto",
  "Qué hace el botón": "secuencia acciones órdenes tiempo micros",
  "Secuencia del botón": "acciones órdenes pasos",
  "Música que baja": "ducking atenuación bajar volumen",
  Tema: "modo claro oscuro colores",
  "Buffer de audio": "latencia retardo cortes",
  "Encoder de vídeo": "tarjeta gráfica nvidia gpu",
  "Crear copia": "backup seguridad",
  "Detección de silencio": "hueco",
};

/** Busca por nombre y, después, por lo que dicen las ayudas. Sin acentos y por palabras sueltas. */
export function searchSettings(q: string, linux: boolean, max = 14): SettingHit[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const tabs = ITEMS.flatMap((i) => i.tabs.filter((t) => linux || !t.linux).map((t) => ({ t, i })));
  const ok = new Set(tabs.map(({ t }) => t.id));
  const rows = [
    ...tabs.map(({ t, i }) => ({ tab: t.id, label: "", name: `${t.label} ${i.tabs.length > 1 ? "" : i.label}`, more: i.sub })),
    ...(INDEX as { tab: string; label: string; help: string }[])
      .filter((r) => ok.has(r.tab as SettingsTab))
      .map((r) => ({ tab: r.tab as SettingsTab, label: r.label, name: r.label, more: `${ALSO[r.label] ?? ""} ${tabPath(r.tab as SettingsTab)} ${r.help}` })),
  ];
  return rows
    .map((r, n) => {
      const name = fold(r.name);
      const more = fold(r.more);
      if (!words.every((w) => name.includes(w) || more.includes(w))) return null;
      const starts = (w: string) => name.split(/[^\p{L}\d]+/u).some((x) => x.startsWith(w));
      const also = fold(ALSO[r.label] ?? "");
      const score = words.reduce((a, w) => a + (starts(w) ? 10 : name.includes(w) ? 6 : also.includes(w) ? 5 : 1), 0) + (name.startsWith(words[0]) ? 4 : 0) + (r.label ? 0 : 1);
      return { r, n, score };
    })
    .filter((x) => x !== null)
    .sort((a, b) => b.score - a.score || a.n - b.n)
    .slice(0, max)
    .map(({ r }) => ({ tab: r.tab, label: r.label, path: tabPath(r.tab) }));
}

/** Los que no están en DEFAULT_SETTINGS */
const SERIE: Partial<Settings> = { renameFiles: true, wavToFlac: true, fadeInNext: false };

/** ¿Alguno de estos ajustes es distinto de como viene de serie? Vacío o sin poner cuenta como de serie. */
export function changedSettings(s: Settings, keys: (keyof Settings)[]): boolean {
  return keys.some((k) => s[k] !== undefined && s[k] !== null && s[k] !== "" && JSON.stringify(s[k]) !== JSON.stringify(SERIE[k] ?? DEFAULT_SETTINGS[k]));
}
