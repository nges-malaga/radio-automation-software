/**
 * Apuntador (teleprompter) del monitor de los locutores.
 *
 * Lo maneja el operador desde Studio o desde el control remoto; lo pinta el
 * monitor de los locutores (VideoOutWindow). El estado vive en la ventana
 * principal, que es la única que lo cambia (así la hora con la que avanza el
 * guion es siempre la del ordenador de Studio, no la de cada móvil).
 *
 * - aviso: un mensaje corto, grande y luminoso (parpadea), o una cuenta atrás.
 * - texto: un texto fijo que se ajusta al espacio.
 * - guion: un texto que va subiendo solo; se puede pausar y mover con flechas.
 */

export type PrompterMode = "off" | "aviso" | "texto" | "guion";
export type PrompterColor = "rojo" | "ambar" | "verde" | "azul";

export interface PrompterState {
  mode: PrompterMode;
  /** Texto del aviso */
  aviso: string;
  color: PrompterColor;
  /** Texto fijo */
  texto: string;
  /** Guion */
  guion: string;
  /** Velocidad del guion: líneas por segundo */
  speed: number;
  /** Tamaño de letra del guion (1 = normal) */
  size: number;
  playing: boolean;
  /** Posición del guion (en líneas) en el instante `at` */
  pos: number;
  /** ms (reloj de Studio) en que se fijó `pos` */
  at: number;
  /** Ocupar toda la pantalla (si no, la mitad de abajo) */
  full: boolean;
  /** Reloj y fecha en el monitor */
  clock: boolean;
  /** Carátula, título y artista de lo que suena, en una esquina */
  song: boolean;
  /** Letra en español de lo que suena, con los micros cerrados */
  lyrics: boolean;
  /** Notas de la base de conocimiento para comentar la canción */
  notes: boolean;
  /** Cuenta atrás: ms (reloj de Studio) en que llega a cero; 0 = aviso normal */
  countEnd: number;
  /** Texto encima de la cuenta atrás («Entras en») */
  countLabel: string;
  /** Cambia en cada envío (para que el aviso vuelva a llamar la atención) */
  rev: number;
}

export const PROMPTER_DEFAULT: PrompterState = {
  mode: "off",
  aviso: "",
  color: "rojo",
  texto: "",
  guion: "",
  speed: 0.6,
  size: 1,
  playing: false,
  pos: 0,
  at: 0,
  full: false,
  clock: true,
  song: true,
  lyrics: true,
  notes: true,
  countEnd: 0,
  countLabel: "",
  rev: 0,
};

/** Cuánto está cada nota: lo que se tarda en leerla (de 5 a 9 segundos). */
export const noteMs = (texto: string) => Math.min(9000, Math.max(5000, 2500 + texto.length * 40));
/** Cuánto se queda fija al terminar la canción o al abrir los micros. */
export const NOTE_HOLD_MS = 15_000;

export const SPEED_MIN = 0.1;
export const SPEED_MAX = 3;

/** Lo que suena, para el monitor (cada medio segundo; si deja de llegar, no se pinta). */
export interface LocutorSong {
  /** Canción de la biblioteca ("" = programa u otra cosa: sin letra) */
  id: string;
  title: string;
  artist: string;
  cover: string;
  pos: number;
  dur: number;
  playing: boolean;
  /** La que viene después: sus notas se van preparando */
  next: string;
  /** El monitor ya enseña la portada a toda pantalla: sin tarjeta */
  card: boolean;
}

/** Posición actual del guion (líneas). */
export function prompterPos(s: PrompterState, now = Date.now()): number {
  if (s.mode !== "guion" || !s.playing) return s.pos;
  return Math.max(0, s.pos + ((now - s.at) / 1000) * s.speed);
}

export type PrompterAction =
  | { do: "aviso"; text: string; color?: PrompterColor }
  | { do: "count"; secs: number; label: string; color?: PrompterColor }
  | { do: "texto"; text: string }
  | { do: "guion"; text: string; play?: boolean }
  | { do: "off" }
  | { do: "play" }
  | { do: "pause" }
  | { do: "toggle" }
  | { do: "nudge"; lines: number }
  | { do: "restart" }
  | { do: "speed"; value: number }
  | { do: "size"; value: number }
  | { do: "full"; value: boolean }
  | { do: "clock"; value: boolean }
  | { do: "song"; value: boolean }
  | { do: "lyrics"; value: boolean }
  | { do: "notes"; value: boolean };

/** Aplica una orden del operador. `now` = reloj de Studio. */
export function prompterReduce(prev: PrompterState, a: PrompterAction, now = Date.now()): PrompterState {
  const s = { ...PROMPTER_DEFAULT, ...prev };
  const pos = prompterPos(s, now);
  const clean = (t: string) => String(t ?? "").slice(0, 20000);
  switch (a.do) {
    case "aviso":
      return { ...s, mode: "aviso", aviso: clean(a.text).slice(0, 300), color: a.color ?? s.color, countEnd: 0, rev: s.rev + 1 };
    case "count": {
      const secs = Math.min(24 * 3600, Math.max(1, Math.round(Number(a.secs) || 0)));
      return { ...s, mode: "aviso", aviso: "", countLabel: clean(a.label).slice(0, 80), countEnd: now + secs * 1000, color: a.color ?? s.color, rev: s.rev + 1 };
    }
    case "texto":
      return { ...s, mode: "texto", texto: clean(a.text), rev: s.rev + 1 };
    case "guion":
      return { ...s, mode: "guion", guion: clean(a.text), pos: 0, at: now, playing: a.play ?? false, rev: s.rev + 1 };
    case "off":
      return { ...s, mode: "off", playing: false, pos, at: now, countEnd: 0, rev: s.rev + 1 };
    case "play":
      return { ...s, playing: true, pos, at: now };
    case "pause":
      return { ...s, playing: false, pos, at: now };
    case "toggle":
      return { ...s, playing: !s.playing, pos, at: now };
    case "nudge":
      return { ...s, pos: Math.max(0, pos + a.lines), at: now };
    case "restart":
      return { ...s, pos: 0, at: now };
    case "speed":
      return { ...s, speed: Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(a.value * 100) / 100)), pos, at: now };
    case "size":
      return { ...s, size: Math.min(2.5, Math.max(0.5, Math.round(a.value * 10) / 10)) };
    case "full":
      return { ...s, full: a.value };
    case "clock":
      return { ...s, clock: a.value };
    case "song":
      return { ...s, song: a.value };
    case "lyrics":
      return { ...s, lyrics: a.value };
    case "notes":
      return { ...s, notes: a.value };
  }
  return s;
}

/** «m:ss» (o «h:mm:ss») que faltan para la cuenta atrás; 0 o menos = ya. */
export function countLeft(s: PrompterState, now = Date.now()): number {
  return Math.ceil((s.countEnd - now) / 1000);
}
export function fmtCount(secs: number): string {
  const v = Math.max(0, secs);
  const h = Math.floor(v / 3600);
  const m = Math.floor((v % 3600) / 60);
  const ss = String(v % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
