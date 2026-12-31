import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { callMain } from "../bridge";
import { PROMPTER_DEFAULT, countLeft, fmtCount, prompterPos, type LocutorSong, type PrompterState } from "../prompter";
import { versosDe, versosEn, type Verso } from "../letra";
import { canvasUrl } from "../videoSurface";
import { OnAirNotes } from "./OnAirNotes";

/**
 * Apuntador en el monitor de los locutores: hora y fecha (de Internet, no del
 * reloj de Windows), y el aviso, el texto o el guion que mande el operador.
 */
export function PrompterOverlay({ onAir = false }: { onAir?: boolean }) {
  const [s, setS] = useState<PrompterState>(PROMPTER_DEFAULT);
  useEffect(() => {
    void callMain<PrompterState>("prompterGet")
      .then((v) => v && setS({ ...PROMPTER_DEFAULT, ...v }))
      .catch(() => undefined);
    const off = listen<PrompterState>("prompter://state", (e) => setS({ ...PROMPTER_DEFAULT, ...e.payload }));
    return () => void off.then((f) => f());
  }, []);

  const showText = s.mode === "texto" || s.mode === "guion";
  return (
    <div className={`pro ${showText ? (s.full ? "pro-full" : "pro-half") : ""}`} aria-live="polite">
      <NowPlaying card={s.song && !(showText && s.full)} lyrics={s.lyrics && s.mode === "off" && !onAir} notes={s.notes && s.mode === "off"} onAir={onAir} />
      {s.clock && <Clock big={!showText || !s.full} />}
      {s.mode === "aviso" && s.countEnd > 0 && <Countdown s={s} />}
      {s.mode === "aviso" && !s.countEnd && s.aviso && (
        <div key={s.rev} className={`pro-aviso pro-aviso-${s.color}`}>
          <span>{s.aviso}</span>
        </div>
      )}
      {s.mode === "texto" && <FitText text={s.texto} />}
      {s.mode === "guion" && <Guion s={s} />}
    </div>
  );
}

/**
 * Lo que suena: carátula y título arriba a la izquierda y, con los micros
 * cerrados, la letra en español abajo. Solo se pinta si la ventana principal
 * lo manda: no lo hace cuando esta pantalla es la que se emite.
 */
function NowPlaying({ card, lyrics, notes, onAir }: { card: boolean; lyrics: boolean; notes: boolean; onAir: boolean }) {
  const [song, setSong] = useState<LocutorSong | null>(null);
  const last = useRef<{ s: LocutorSong; at: number } | null>(null);
  /** false = el programa ha dicho que aquí no se pinte nada (esta ventana se emite) */
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    const off = listen<LocutorSong | null>("locutor://song", (e) => {
      const n = e.payload;
      setAllowed(!!n);
      if (!n) {
        last.current = null;
        return setSong(null);
      }
      const p = last.current?.s;
      last.current = { s: n, at: performance.now() };
      if (!p || p.id !== n.id || p.title !== n.title || p.artist !== n.artist || p.cover !== n.cover || p.card !== n.card || p.next !== n.next) setSong(n);
    });
    const t = window.setInterval(() => {
      if (last.current && performance.now() - last.current.at > 2500) {
        last.current = null;
        setSong(null);
      }
    }, 500);
    return () => {
      void off.then((f) => f());
      window.clearInterval(t);
    };
  }, []);
  // Al cerrar los micros espera un momento: abrir y cerrar no hace parpadear la letra.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!lyrics) return setOpen(false);
    const t = window.setTimeout(() => setOpen(true), 1200);
    return () => window.clearTimeout(t);
  }, [lyrics]);
  // (las notas siguen aunque la canción acabe: puede que se esté hablando de ella)
  const apuntes = <OnAirNotes id={song?.id ?? ""} next={song?.next ?? ""} title={song?.title ?? ""} onAir={onAir} show={notes && allowed && (!!song || onAir)} />;
  if (!song) return <>{apuntes}</>;
  return (
    <>
      {apuntes}
      {card && song.card && song.title && (
        <div className="pro-song" key={`${song.id}|${song.title}`}>
          {song.cover && <img src={canvasUrl(song.cover)} alt="" onError={(e) => (e.currentTarget.style.display = "none")} />}
          <span>
            <b>{song.title}</b>
            {song.artist && <i>{song.artist}</i>}
          </span>
        </div>
      )}
      {open && song.id && <Lyrics key={song.id} id={song.id} at={last} />}
    </>
  );
}

interface LetraEs {
  letra: string;
  es: boolean;
  pendiente: boolean;
}
function Lyrics({ id, at }: { id: string; at: { current: { s: LocutorSong; at: number } | null } }) {
  const [versos, setVersos] = useState<Verso[]>([]);
  const [tag, setTag] = useState("");
  const [now, setNow] = useState({ i: -1, ahora: "", luego: "", aprox: false });
  useEffect(() => {
    let alive = true;
    const pon = (l: LetraEs | null) => {
      if (!alive || !l) return;
      setVersos(versosDe(l.letra));
      setTag(l.es ? "" : l.pendiente ? "Traduciendo…" : "Sin traducir");
    };
    void (async () => {
      const l = await invoke<LetraEs | null>("cloud_letra", { id, traduce: false });
      pon(l);
      if (alive && l?.pendiente) pon((await invoke<LetraEs | null>("cloud_letra", { id, traduce: true })) ?? { ...l, pendiente: false });
    })().catch(() => alive && setTag((t) => (t ? "Sin traducir" : t)));
    return () => {
      alive = false;
    };
  }, [id]);
  useEffect(() => {
    if (!versos.length) return;
    const tick = () => {
      const c = at.current;
      if (!c || c.s.id !== id) return;
      const n = versosEn(versos, c.s.pos + (c.s.playing ? (performance.now() - c.at) / 1000 : 0), c.s.dur);
      setNow((p) => (p.i === n.i && p.ahora === n.ahora && p.luego === n.luego ? p : n));
    };
    tick();
    const t = window.setInterval(tick, 150);
    return () => window.clearInterval(t);
  }, [versos, id, at]);
  if (!now.ahora && !now.luego) return null;
  return (
    <div className="pro-lyr" aria-hidden="true">
      {now.ahora && (
        <p key={now.i} className={now.aprox ? "pro-lyr-aprox" : ""}>
          {now.ahora}
        </p>
      )}
      {now.luego && <p className="pro-lyr-next">{now.luego}</p>}
      {tag && <small>{tag}</small>}
    </div>
  );
}

/** Hora de Internet: el desfase lo mide el núcleo (NTP) cada pocos minutos. */
function useNtpOffset() {
  const [off, setOff] = useState(0);
  useEffect(() => {
    const read = () =>
      void invoke<{ offsetMs: number }>("clock_status")
        .then((c) => setOff(Number(c?.offsetMs) || 0))
        .catch(() => undefined);
    read();
    const t = window.setInterval(read, 60_000);
    return () => window.clearInterval(t);
  }, []);
  return off;
}

function Clock({ big }: { big: boolean }) {
  const off = useNtpOffset();
  const [now, setNow] = useState(() => Date.now() + off);
  useEffect(() => {
    let t = 0;
    const tick = () => {
      const n = Date.now() + off;
      setNow(n);
      t = window.setTimeout(tick, 1000 - (n % 1000) + 5);
    };
    tick();
    return () => window.clearTimeout(t);
  }, [off]);
  const d = new Date(now);
  const time = d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const date = d.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return (
    <div className={`pro-clock ${big ? "pro-clock-big" : ""}`}>
      <span className="pro-time">{time}</span>
      <span className="pro-date">{date.charAt(0).toUpperCase() + date.slice(1)}</span>
    </div>
  );
}

/** Texto fijo: el tamaño de letra más grande con el que cabe entero. */
function FitText({ text }: { text: string }) {
  const box = useRef<HTMLDivElement | null>(null);
  const inner = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const b = box.current;
      const i = inner.current;
      if (!b || !i) return;
      let lo = 12;
      let hi = 400;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        i.style.fontSize = `${mid}px`;
        if (i.scrollHeight <= b.clientHeight && i.scrollWidth <= b.clientWidth) lo = mid;
        else hi = mid;
      }
      i.style.fontSize = `${lo}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [text]);
  return (
    <div className="pro-text" ref={box}>
      <div className="pro-text-in" ref={inner}>
        {text}
      </div>
    </div>
  );
}

/** Guion que sube solo (o en pausa), con la línea de lectura marcada. */
function Guion({ s }: { s: PrompterState }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const el = ref.current;
      if (el) {
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 40;
        el.style.transform = `translateY(${-prompterPos(s, Date.now()) * lh}px)`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [s]);
  return (
    <div className="pro-guion" style={{ ["--pro-size" as string]: String(s.size) }}>
      <div className="pro-guion-line" aria-hidden="true" />
      {!s.playing && <div className="pro-guion-paused">PAUSA</div>}
      <div className="pro-guion-text" ref={ref}>
        {s.guion}
      </div>
    </div>
  );
}

/** Cuenta atrás: grande, con su texto encima; al llegar a cero, «¡YA!» parpadeando rápido. */
function Countdown({ s }: { s: PrompterState }) {
  const [, force] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => force((n) => n + 1), 200);
    return () => window.clearInterval(t);
  }, []);
  const left = countLeft(s);
  return (
    <div key={s.rev} className={`pro-aviso pro-count pro-aviso-${s.color} ${left <= 0 ? "pro-count-zero" : left <= 10 ? "pro-count-last" : ""}`}>
      {s.countLabel && <span className="pro-count-label">{s.countLabel}</span>}
      <span className="pro-count-time">{left > 0 ? fmtCount(left) : "¡YA!"}</span>
    </div>
  );
}
