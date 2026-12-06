import { useContext, useEffect, useState } from "react";
import { MandoTabsCtx } from "../platform";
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
  const [pos, setPos] = useState<{ cur: number; total: number; spinning: boolean; recSecs?: number | null }>({ cur: 0, total: 0, spinning: false });
  const [settings, setSettings] = useState<Settings | null>(null);
  const [audience, setAudience] = useState(false);
  const tabs = useContext(MandoTabsCtx);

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
      listen<{ cur: number; total: number; spinning: boolean; recSecs?: number | null }>("mando://pos", (e) => setPos(e.payload)),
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
      <div className="mando-live-list">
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
          onDropTrack={() => undefined}
          blocks={snap.blocks}
          onPreview={() => window.alert("La preescucha se hace en Studio.")}
          onEditMeta={() => window.alert("Los datos de la pista se editan en Studio.")}
          onEditCuts={() => window.alert("Los cortes se editan en Studio.")}
          onToggleBlock={(trackId, blockId) => run("toggle-block", trackId, blockId)}
        />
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
        preview={null}
        onPreviewToggle={() => undefined}
        onPreviewStop={() => undefined}
        onPreviewSeek={() => undefined}
        autoPreview={false}
        onAutoPreview={() => undefined}
      />
      {audience && <AudienceModal onClose={() => setAudience(false)} />}
    </div>
  );
}
