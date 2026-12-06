import { useContext, useEffect, useState } from "react";
import { MandoTabsCtx } from "../platform";
import { MandoLibrary } from "./Library";
import { mandoPfl, startAudio, useMandoPfl } from "../mandoPfl";
import { unmuteIos } from "./Listen";
import { trackUrl } from "../api";
import { callMain, callMainTimeout, onMainState } from "../bridge";
import { listen } from "@tauri-apps/api/event";
import { LiveBar } from "../components/LiveBar";
import { DeckZone } from "../components/DeckZone";
import { PlaylistZone } from "../components/PlaylistZone";
import { PlayerBar } from "../components/PlayerBar";
import { AudienceModal } from "../components/Audience";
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
  autoIds: string[];
  estStart: string[];
  pastVisible: number;
  loop: boolean;
  loopNote: string;
  leavingRow: number;
  blocks: Block[];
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
};

const run = (what: string, ...args: unknown[]) =>
  void callMain("mandoDo", what, args).catch((e) => window.alert(e instanceof Error ? e.message : String(e)));

/** Directo en el mando: programa, lo que suena, la playlist y el transporte, como en Studio. */
export function MandoLive({ onOpenMixer }: { onOpenMixer: () => void }) {
  const [snap, setSnap] = useState<LiveSnap | null>(null);
  type Cue = { title: string; artist: string; cover: string; playing: boolean; pos: number; from: number; to: number } | null;
  const [pos, setPos] = useState<{ cur: number; total: number; spinning: boolean; recSecs?: number | null; preview?: Cue }>({ cur: 0, total: 0, spinning: false });
  const [lib, setLib] = useState(() => localStorage.getItem("omnicaster.mando.lib") === "1");
  useEffect(() => {
    localStorage.setItem("omnicaster.mando.lib", lib ? "1" : "0");
  }, [lib]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [audience, setAudience] = useState(false);
  const tabs = useContext(MandoTabsCtx);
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
        void callMainTimeout<{ settings: Settings }>(4000, "getState")
          .then((s) => alive && s?.settings && ((gotSettings = true), setSettings(s.settings)))
          .catch(() => undefined);
    };
    load();
    const retry = window.setInterval(() => (gotSnap && gotSettings ? window.clearInterval(retry) : load()), 1000);
    const offs = [
      listen<LiveSnap>("mando://live", (e) => setSnap(e.payload)),
      listen<{ cur: number; total: number; spinning: boolean; recSecs?: number | null; preview?: Cue }>("mando://pos", (e) => setPos(e.payload)),
      onMainState<{ settings: Settings }>((s) => s?.settings && setSettings(s.settings)),
    ];
    return () => {
      alive = false;
      window.clearInterval(retry);
      for (const o of offs) void o.then((fn) => fn());
    };
  }, []);

  if (!snap || !settings) return <div className="mando-live-wait">Cargando el directo…</div>;
  const d = snap.deck;
  // PFL del cue en este iPad: el canal (o canales) cuya entrada es el Cue.
  const cueKeys = (settings.mixerChannels ?? []).filter((c) => c.input?.kind === "app" && c.input.app === "preview").map((c) => `ch:${c.id}`);
  const cueOn = pfl.listening && cueKeys.length > 0 && cueKeys.every((k) => pfl.keys.includes(k));
  const toggleCuePfl = async () => {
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
    <div className="mando-live">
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
        />
      </div>
      <div className={`mando-live-list ${lib ? "with-lib" : ""}`}>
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
            if (window.confirm(`¿Eliminar la lista «${name}»?${snap.viewId === snap.airId ? " Es la que está sonando." : ""}`)) run("remove-list");
          }}
          onClearPlaylist={() => {
            const name = snap.playlists.find((p) => p.id === snap.viewId)?.name ?? "";
            if (window.confirm(`¿Vaciar la lista «${name}»?${snap.viewId === snap.airId && snap.playingRow >= 0 ? " La que está sonando termina con normalidad." : ""}`)) run("clear-list");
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
        />
        {lib && <MandoLibrary onClose={() => setLib(false)} run={run} />}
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
      />
      {audience && <AudienceModal onClose={() => setAudience(false)} />}
    </div>
  );
}
