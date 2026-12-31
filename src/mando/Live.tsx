import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { MandoTabsCtx } from "../platform";
import { askHere, IS_TOUCH } from "./touch";
import { MandoLibrary } from "./Library";
import { MandoPlaylist, type AirList } from "./Playlist";
import { TalkButton, TalkEnable } from "../components/TalkButton";
import { ActionPad, ActionsEditor } from "../components/Actions";
import type { PadAction } from "../actions";
import type { ListActView, SuggestView, ActionRun, TalkScene } from "../types";
import { mandoPfl, startAudio, useMandoPfl } from "../mandoPfl";
import { unmuteIos } from "./Listen";
import { trackUrl, openMediaServer } from "../api";
import type { VideoState } from "../videoSurface";
import { IconBolt, IconNext, IconSearch, IconPause, IconPlay, IconPrev, IconX } from "../icons";
import { callMain, callMainTimeout, onMainState } from "../bridge";
import { listen } from "@tauri-apps/api/event";
import { LiveBar } from "../components/LiveBar";
import { DeckZone } from "../components/DeckZone";
import { PlaylistZone } from "../components/PlaylistZone";
import { PlayerBar } from "../components/PlayerBar";
import { AudienceModal } from "../components/Audience";
import { LiveCheckModal } from "../components/LiveCheckModal";
import type { Block, PlaylistRow, Settings } from "../types";

/** Lo que publica Studio para el mando (ver App.tsx, «Mando (iPad)»). */
type LiveSnap = {
  playlists: { id: string; name: string }[];
  viewId: string;
  airId: string;
  rows: PlaylistRow[];
  playingRow: number;
  nextRow: number;
  nextElsewhere: string;
  acts?: ListActView[];
  suggest?: SuggestView;
  autoIds: string[];
  estStart: string[];
  pastVisible: number;
  loop: boolean;
  loopNote: string;
  leavingRow: number;
  blocks: Block[];
  pgm?: { monitorId: string; smooth: boolean; onAir: boolean };
  /** Lista que suena; `rows` va vacío si es la misma que se ve */
  air?: Omit<AirList, "rows"> & { rows: PlaylistRow[] | null };
  deck: {
    live: boolean;
    title: string;
    artist: string;
    album: string;
    cover: string;
    next: string | null;
    nextArtist: string;
    nextAlbum: string;
    nextCover: string;
    nextDuration: number;
  };
  paused: boolean;
  autopilot: boolean;
  fadeSeconds: number;
  hasPlaylist: boolean;
  defaultBlockId: string;
  rotationValue?: string;
  autoEventLabel: string | null;
  talkReady?: boolean;
  talkOn?: boolean;
  talkScene?: TalkScene;
  actions?: PadAction[];
  actionRun?: ActionRun | null;
  liveCheck?: { deadline: number; total: number } | null;
};

const run = (what: string, ...args: unknown[]) =>
  void callMain("mandoDo", what, args).catch((e) => window.alert(e instanceof Error ? e.message : String(e)));

/** «¿Sigues ahí?» también en el mando: se contesta desde el móvil. */
function MandoLiveCheck({ snap }: { snap: LiveSnap }) {
  if (!snap.liveCheck) return null;
  return (
    <LiveCheckModal
      deadline={snap.liveCheck.deadline}
      total={snap.liveCheck.total}
      program=""
      onContinue={() => run("liveCheck", "continue")}
      onEnd={() => run("liveCheck", "end")}
    />
  );
}

/** Directo en el mando: programa, lo que suena, la playlist y el transporte, como en Studio. */
export function MandoLive({ onOpenMixer, view = "live" }: { onOpenMixer: () => void; view?: "live" | "programs" | "actions" | "playlist" }) {
  const [snap, setSnap] = useState<LiveSnap | null>(null);
  type Cue = { title: string; artist: string; cover: string; playing: boolean; pos: number; from: number; to: number } | null;
  const [pos, setPos] = useState<{ cur: number; total: number; spinning: boolean; recSecs?: number | null; preview?: Cue }>({ cur: 0, total: 0, spinning: false });
  const [lib, setLib] = useState(() => localStorage.getItem("omnicaster.mando.lib") === "1");
  useEffect(() => {
    localStorage.setItem("omnicaster.mando.lib", lib ? "1" : "0");
  }, [lib]);
  const [find, setFind] = useState(false);
  const pgm = useTouchPgm();
  const [touchPfl, setTouchPfl] = useState<string[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [audience, setAudience] = useState(false);
  const tabs = useContext(MandoTabsCtx);
  const phone = useIsPhone();
  const pfl = useMandoPfl();

  useEffect(() => {
    let alive = true;
    // Al abrir, la conexión con Studio aún puede estar llegando: se reintenta.
    let gotSnap = false;
    let gotSettings = false;
    const load = () => {
      if (!gotSnap)
        void callMainTimeout<LiveSnap>(4000, "mandoLive")
          .then((s) => alive && s && ((gotSnap = true), setSnap(s)))
          .catch(() => undefined);
      if (!gotSettings)
        void callMainTimeout<{ settings: Settings; touchPfl?: string[] }>(4000, "getState")
          .then((s) => alive && s?.settings && ((gotSettings = true), setSettings(s.settings), setTouchPfl(s.touchPfl ?? [])))
          .catch(() => undefined);
    };
    load();
    const retry = window.setInterval(() => (gotSnap && gotSettings ? window.clearInterval(retry) : load()), 1000);
    const offs = [
      listen<LiveSnap>("mando://live", (e) => setSnap(e.payload)),
      listen<{ cur: number; total: number; spinning: boolean; recSecs?: number | null; preview?: Cue }>("mando://pos", (e) => setPos(e.payload)),
      onMainState<{ settings: Settings; touchPfl?: string[] }>((s) => s?.settings && (setSettings(s.settings), setTouchPfl(s.touchPfl ?? []))),
    ];
    return () => {
      alive = false;
      window.clearInterval(retry);
      for (const o of offs) void o.then((fn) => fn());
    };
  }, []);

  if (!snap || !settings) return <div className="mando-live-wait">Cargando el directo…</div>;
  if (view === "actions") return <MandoActions tabs={tabs} snap={snap} settings={settings} />;
  if (view === "playlist")
    return (
      <div className="mph mando-actions mando-pl">
        <MandoLiveCheck snap={snap} />
        <div className="mph-tabs">{tabs}</div>
        {snap.air ? (
          <MandoPlaylist air={{ ...snap.air, rows: snap.air.rows ?? snap.rows }} source={snap.rotationValue ?? snap.defaultBlockId} phone={phone} />
        ) : (
          <div className="mpl-empty">Actualiza Studio para ver aquí la playlist.</div>
        )}
        <TalkButton disabled={snap.talkScene === "manual"} on={!!snap.talkOn} onToggle={(v) => run("talk", v)} />
      </div>
    );
  if (phone)
    return (
      <PhoneLive
        tabs={tabs}
        view={view}
        snap={snap}
        pos={pos}
        settings={settings}
      />
    );
  const d = snap.deck;
  // En la ventana táctil, las acciones van al lado de la playlist (la biblioteca ocupa su sitio).
  const pad = IS_TOUCH && !lib && (snap.actions ?? []).length > 0;
  // PFL del cue en este iPad: el canal (o canales) cuya entrada es el Cue.
  const cueKeys = (settings.mixerChannels ?? []).filter((c) => c.input?.kind === "app" && c.input.app === "preview").map((c) => `ch:${c.id}`);
  const cueOn = IS_TOUCH ? cueKeys.length > 0 && cueKeys.every((k) => touchPfl.includes(k)) : pfl.listening && cueKeys.length > 0 && cueKeys.every((k) => pfl.keys.includes(k));
  const toggleCuePfl = async () => {
    if (IS_TOUCH) {
      const next = cueOn ? touchPfl.filter((k) => !cueKeys.includes(k)) : [...touchPfl, ...cueKeys.filter((k) => !touchPfl.includes(k))];
      setTouchPfl(next);
      return void callMain("touchPfl", next).catch(() => undefined);
    }
    const keys = mandoPfl.get().keys;
    if (cueOn) {
      mandoPfl.setKeys(keys.filter((k) => !cueKeys.includes(k)));
      return;
    }
    mandoPfl.setKeys([...keys, ...cueKeys.filter((k) => !keys.includes(k))]);
    // Si no estaba escuchando, empieza (el toque permite arrancar el audio).
    if (!mandoPfl.get().listening) {
      unmuteIos();
      await startAudio();
      mandoPfl.setListening(true);
    }
  };
  return (
    <div className={`mando-live ${IS_TOUCH ? "touch" : ""}`}>
      <MandoLiveCheck snap={snap} />
      <div className="mando-live-top">
        <div className="mando-live-head">
        {tabs}
        <LiveBar
          programs={(settings.programs ?? []).filter((p) => p.enabled)}
          activeId={settings.liveProgramId}
          live={settings.liveMode}
          onSelect={(id) => run("program", id)}
          onToggleLive={(on) => run("live", on)}
          onOpenPrograms={() => window.alert("Los programas se crean y editan en Studio, en Ajustes › Programas.")}
          onOpenAudience={() => setAudience(true)}
          recSecs={pos.recSecs ?? null}
        />
        <button type="button" className={`mando-lib-btn ${lib ? "on" : ""}`} onClick={() => setLib((v) => !v)} aria-pressed={lib}>
          <span aria-hidden="true">♫</span>
          Biblioteca
        </button>
        </div>
        <DeckZone
          title={d.title}
          artist={d.artist}
          album={d.album}
          cover={d.cover}
          current={pos.cur}
          total={pos.total}
          spinning={pos.spinning}
          next={d.next}
          nextArtist={d.nextArtist}
          nextAlbum={d.nextAlbum}
          nextCover={d.nextCover}
          nextDuration={d.nextDuration}
          onSeek={(s) => run("seek", s)}
          monitorId={(IS_TOUCH && snap.pgm?.monitorId) || null}
          monitorLive={snap.pgm?.smooth}
          onAir={snap.pgm?.onAir}
          videoSource={IS_TOUCH && snap.pgm ? pgm : undefined}
        />
      </div>
      <div className={`mando-live-list ${lib || pad ? "with-lib" : ""}`}>
        <PlaylistZone
          playlists={snap.playlists.map((p) => ({ ...p, trackIds: [] }))}
          activeId={snap.viewId}
          airId={snap.airId}
          rows={snap.rows}
          playingRow={snap.playingRow}
          nextRow={snap.nextRow}
          nextElsewhere={snap.nextElsewhere}
          autoIds={new Set(snap.autoIds)}
          estStart={snap.estStart}
          onSelect={(id) => run("view", id)}
          onSetNext={(i) => run("next-row", i)}
          onClearNext={() => run("clear-next")}
          onGenerate={() => run("generate")}
          pastVisible={snap.pastVisible}
          loop={snap.loop}
          onToggleLoop={() => run("loop")}
          loopNote={snap.loopNote}
          leavingRow={snap.leavingRow}
          onNew={() => run("new")}
          onRemovePlaylist={() => {
            const name = snap.playlists.find((p) => p.id === snap.viewId)?.name ?? "";
            void askHere(`¿Eliminar la lista «${name}»?${snap.viewId === snap.airId ? " Es la que está sonando." : ""}`).then((ok) => ok && run("remove-list"));
          }}
          onClearPlaylist={() => {
            const name = snap.playlists.find((p) => p.id === snap.viewId)?.name ?? "";
            void askHere(`¿Vaciar la lista «${name}»?${snap.viewId === snap.airId && snap.playingRow >= 0 ? " La que está sonando termina con normalidad." : ""}`).then((ok) => ok && run("clear-list"));
          }}
          onRename={(name) => run("rename", name)}
          onPlayRow={(i) => run("play", i)}
          onReorder={(a, b) => run("reorder", a, b)}
          onRemove={(i) => run("remove", i)}
          blocks={snap.blocks}
          onPreview={(i) => run("cue-row", i)}
          onEditMeta={() => window.alert("Los datos de la pista se editan en Studio.")}
          onEditCuts={() => window.alert("Los cortes se editan en Studio.")}
          onToggleBlock={(trackId, blockId) => run("toggle-block", trackId, blockId)}
          onDropTrack={(trackId, at) => run("add", trackId, at)}
          acts={snap.acts}
          actions={snap.actions ?? []}
          onAddAct={(id, row) => run("act-add", id, row)}
          onMoveAct={(uid, row) => run("act-move", uid, row)}
          onRemoveAct={(uid) => run("act-remove", uid)}
          suggest={snap.suggest}
          onSuggest={{
            ask: () => run("sug", "ask"),
            close: () => run("sug", "close"),
            auto: (on) => run("sug", "auto", on),
            cue: (id) => run("sug", "cue", id),
            next: (id) => run("sug", "next", id),
            drop: (id) => run("sug", "drop", id),
          }}
        />
        {lib && <MandoLibrary onClose={() => setLib(false)} run={run} />}
        {pad && (
          <aside className="mside" aria-label="Acciones">
            <FitPad snap={snap} cols={(snap.actions ?? []).length > 16 ? 3 : 2} />
          </aside>
        )}
        {IS_TOUCH && !lib && !find && (
          <button type="button" className={`mfind ${pad ? "by-pad" : ""}`} aria-label="Buscar canción" title="Buscar canción" onClick={() => setFind(true)}>
            <IconSearch size={26} />
          </button>
        )}
        {find && (
          <div className="mfind-shade" onClick={(e) => e.target === e.currentTarget && setFind(false)}>
            <MandoLibrary floating onClose={() => setFind(false)} run={run} />
          </div>
        )}
      </div>
      <PlayerBar
        onOpenMixer={onOpenMixer}
        paused={snap.paused}
        autopilot={snap.autopilot}
        fadeSeconds={snap.fadeSeconds}
        hasPlaylist={snap.hasPlaylist}
        blocks={snap.blocks}
        defaultBlockId={snap.defaultBlockId}
        rotationValue={snap.rotationValue}
        autoEventLabel={snap.autoEventLabel}
        onTogglePlay={() => run("toggle-play")}
        onNext={() => run("next")}
        onPrev={() => run("prev")}
        onAutopilot={(on) => run("autopilot", on)}
        onDefaultBlockChange={(id) => run("rotation", id)}
        onFadeChange={(s) => run("fade", s)}
        preview={pos.preview ? { ...pos.preview, cover: pos.preview.cover ? trackUrl({ file: pos.preview.cover }) : "" } : null}
        onPreviewToggle={() => run("cue-toggle")}
        onPreviewStop={() => run("cue-stop")}
        onPreviewSeek={(f) => run("cue-seek", f)}
        autoPreview={false}
        onAutoPreview={() => undefined}
        cuePfl={cueKeys.length ? cueOn : null}
        onCuePfl={() => void toggleCuePfl()}
        extra={
          <>
            <TalkButton disabled={snap.talkScene === "manual"} on={!!snap.talkOn} onToggle={(v) => run("talk", v)} />
            {snap.talkReady && snap.talkScene && <TalkEnable scene={snap.talkScene} onRecall={(k) => run("scene", k)} />}
          </>
        }
      />
      {audience && <AudienceModal onClose={() => setAudience(false)} />}
    </div>
  );
}

/** Lo que hay en PGM, para la vista previa de la pantalla táctil. */
function useTouchPgm(): () => VideoState | null {
  const last = useRef<{ st: VideoState | null; at: number }>({ st: null, at: 0 });
  useEffect(() => {
    if (!IS_TOUCH) return;
    void openMediaServer().catch(() => undefined);
    const off = listen<VideoState | null>("mando://pgm", (e) => (last.current = { st: e.payload, at: performance.now() }));
    return () => void off.then((f) => f());
  }, []);
  return useCallback(() => {
    const { st, at } = last.current;
    if (!st) return null;
    // Una cámara conectada al equipo ya la tiene abierta Studio: aquí no se abre otra vez.
    const capture = st.capture?.ndi ? st.capture : null;
    if (st.capture && !capture && !st.capture.standby) return { ...st, capture, isVideo: false, programImage: "", cover: "", title: "Cámara en PGM", artist: st.capture.source, pos: 0 };
    return { ...st, capture, pos: st.pos + (st.playing ? (performance.now() - at) / 1000 : 0) };
  }, []);
}

/** Botonera que cabe entera, sin desplazarse: los botones se encogen lo justo. */
function FitPad({ snap, cols }: { snap: LiveSnap; cols?: number }) {
  const n = (snap.actions ?? []).length;
  // Sin columnas fijas: las que dejan los botones más parecidos a una tecla ancha.
  let c = cols ?? 1;
  if (!cols) {
    const ratio = (k: number) => window.innerWidth / k / ((window.innerHeight - 260) / Math.ceil(n / k));
    for (let k = 2; k <= Math.min(n, 6); k++) if (Math.abs(Math.log(ratio(k) / 1.8)) < Math.abs(Math.log(ratio(c) / 1.8))) c = k;
  }
  const rows = Math.max(1, Math.ceil(n / c));
  return (
    <div className={`fitpad ${cols && rows > 5 ? "tight" : ""}`} style={{ "--c": c, "--r": rows } as React.CSSProperties}>
      <ActionPad actions={snap.actions ?? []} run={snap.actionRun ?? null} onRun={(id) => run("action", id)} onStop={() => run("action-stop")} />
    </div>
  );
}

/** Botonera de acciones y su editor. */
function MandoActions({ tabs, snap, settings }: { tabs: React.ReactNode; snap: LiveSnap; settings: Settings }) {
  const [edit, setEdit] = useState(false);
  // Lo recién editado se ve ya, sin esperar a que vuelva de Studio.
  const [local, setLocal] = useState<Settings["actions"] | null>(null);
  useEffect(() => setLocal(null), [settings.actions]);
  return (
    <div className="mph mando-actions">
      <MandoLiveCheck snap={snap} />
      <div className="mph-tabs">{tabs}</div>
      <div className="acx-top">
        <h2>Acciones</h2>
        <button type="button" className={`btn ${edit ? "btn-accent" : ""}`} aria-pressed={edit} onClick={() => setEdit((v) => !v)}>
          {edit ? "Hecho" : "Editar"}
        </button>
      </div>
      <div className="acx-scroll">
        {edit ? (
          <ActionsEditor
            settings={local ? { ...settings, actions: local } : settings}
            onSave={(list) => {
              setLocal(list);
              run("actions-save", list);
            }}
          />
        ) : IS_TOUCH ? (
          <FitPad snap={snap} />
        ) : (
          <ActionPad actions={snap.actions ?? []} run={snap.actionRun ?? null} onRun={(id) => run("action", id)} onStop={() => run("action-stop")} />
        )}
      </div>
      {!edit && snap.talkReady && snap.talkScene && <TalkEnable scene={snap.talkScene} onRecall={(k) => run("scene", k)} />}
      {!edit && <TalkButton disabled={snap.talkScene === "manual"} on={!!snap.talkOn} onToggle={(v) => run("talk", v)} />}
    </div>
  );
}

/** Móvil: pantalla estrecha (vertical). */
export function useIsPhone(): boolean {
  const q = "(max-width: 700px)";
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}

const mmss = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

/** Directo en el móvil: solo lo básico y en columna, para usar con el pulgar. */
function PhoneLive({
  tabs,
  view,
  snap,
  pos,
  settings,
}: {
  tabs: React.ReactNode;
  view: "live" | "programs";
  snap: LiveSnap;
  pos: { cur: number; total: number; spinning: boolean };
  settings: Settings;
}) {
  const d = snap.deck;
  const programs = (settings.programs ?? []).filter((p) => p.enabled);
  const pct = pos.total > 0 ? Math.min(100, (pos.cur / pos.total) * 100) : 0;
  if (view === "programs") {
    // Todos los programas en una sola pantalla, botones grandes, sin desplazar.
    const n = Math.max(1, programs.length);
    // Columnas para que cada botón salga lo más cuadrado posible (las portadas lo son).
    const W = window.innerWidth - 24;
    const H = window.innerHeight - 150;
    let cols = 1;
    let best = Infinity;
    for (let c = 1; c <= Math.min(n, 5); c++) {
      const r = Math.ceil(n / c);
      const ratio = W / c / (H / r);
      const score = Math.abs(Math.log(ratio));
      if (score < best) {
        best = score;
        cols = c;
      }
    }
    return (
      <div className="mph">
        <div className="mph-tabs">{tabs}</div>
        <div className="mph-prog-head">
          <span className="mph-kicker">PROGRAMA EN ANTENA</span>
          <button
            type="button"
            className={`mph-live ${settings.liveMode ? "on" : ""}`}
            onClick={() => run("live", !settings.liveMode)}
            aria-pressed={settings.liveMode}
          >
            ● LIVE
          </button>
        </div>
        <div className="mph-pgrid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${Math.ceil(n / cols)}, 1fr)` }}>
          {programs.length === 0 && <div className="mph-empty">No hay programas. Se crean en Studio, en Ajustes › Programas.</div>}
          {programs.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`mph-pbtn ${p.id === settings.liveProgramId ? "on" : ""} ${p.id === settings.liveProgramId && settings.liveMode ? "live" : ""}`}
              aria-pressed={p.id === settings.liveProgramId}
              onClick={() => p.id !== settings.liveProgramId && run("program", p.id)}
              style={p.cover ? { backgroundImage: `url("${trackUrl({ file: p.cover })}")` } : undefined}
            >
              <span className="mph-pname">{p.name}</span>
            </button>
          ))}
        </div>
        <TalkButton disabled={snap.talkScene === "manual"} on={!!snap.talkOn} onToggle={(v) => run("talk", v)} />
      </div>
    );
  }
  return (
    <div className="mph">
      <MandoLiveCheck snap={snap} />
      <div className="mph-tabs">{tabs}</div>

      <section className="mph-card mph-now">
        <div className="mph-now-top">
          <span className="mph-cover">{d.cover && <img src={trackUrl({ file: d.cover })} alt="" />}</span>
          <div className="mph-now-text">
            <span className="mph-kicker">
              <span className={`mph-dot ${pos.spinning ? "on" : ""}`} /> {d.live ? "EN DIRECTO" : "AL AIRE"}
            </span>
            <span className="mph-title">{d.title || "—"}</span>
            <span className="mph-sub">{d.artist}</span>
          </div>
        </div>
        <div
          className="mph-bar"
          onClick={(e) => {
            if (d.live || pos.total <= 0) return;
            const r = e.currentTarget.getBoundingClientRect();
            const at = ((e.clientX - r.left) / r.width) * pos.total;
            void askHere("¿Saltar a ese punto de la canción que está al aire?").then((ok) => ok && run("seek", at));
          }}
        >
          <span style={{ width: `${pct}%` }} />
        </div>
        <div className="mph-times">
          <span>{mmss(pos.cur)}</span>
          <span className="mph-left">−{mmss(pos.total - pos.cur)}</span>
          <span>{mmss(pos.total)}</span>
        </div>
        <div className="mph-transport">
          <button type="button" className="mph-tbtn" aria-label="Anterior" onClick={() => run("prev")}>
            <IconPrev size={22} />
          </button>
          <button type="button" className="mph-tbtn mph-play" aria-label={snap.paused ? "Reproducir" : "Pausa"} onClick={() => run("toggle-play")}>
            {snap.paused ? <IconPlay size={30} /> : <IconPause size={30} />}
          </button>
          <button type="button" className="mph-tbtn" aria-label="Siguiente" onClick={() => run("next")}>
            <IconNext size={22} />
          </button>
        </div>
        {d.next && (
          <div className="mph-next">
            <span className="mph-cover sm">{d.nextCover && <img src={trackUrl({ file: d.nextCover })} alt="" />}</span>
            <div className="mph-now-text">
              <span className="mph-kicker">A CONTINUACIÓN</span>
              <span className="mph-next-title">{d.next}</span>
              <span className="mph-sub">{d.nextArtist}</span>
            </div>
            <span className="mph-dur">{d.nextDuration > 0 ? mmss(d.nextDuration) : ""}</span>
            {!d.live && (
              <button
                type="button"
                className="mph-discard"
                aria-label={`Descartar ${d.next}`}
                title="Quitarla de la lista y pasar a la siguiente"
                onClick={() => run("discard-next")}
              >
                <IconX size={18} />
              </button>
            )}
          </div>
        )}
      </section>

      <section className="mph-card mph-auto">
        <label className={`mph-switch ${snap.autopilot ? "on" : ""}`}>
          <input type="checkbox" checked={snap.autopilot} onChange={(e) => run("autopilot", e.target.checked)} />
          <span className="mph-switch-track">
            <span />
          </span>
          <span className="mph-switch-label">
            <IconBolt size={14} /> AutoDJ
          </span>
        </label>
        <label className="mph-field">
          <span>Rotación</span>
          <select value={snap.rotationValue ?? snap.defaultBlockId} onChange={(e) => run("rotation", e.target.value)}>
            <option value="">Automático</option>
            {snap.rotationValue === "__library" && (
              <option value="__library" disabled>
                Toda la biblioteca
              </option>
            )}
            {snap.blocks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      </section>
      <TalkButton disabled={snap.talkScene === "manual"} on={!!snap.talkOn} onToggle={(v) => run("talk", v)} />
    </div>
  );
}

