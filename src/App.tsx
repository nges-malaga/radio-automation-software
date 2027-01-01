import { WindowControls } from "./components/WindowControls";
import { fold } from "./fold";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Suspense, lazy, startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  listTracks,
  listPlaylists,
  savePlaylist,
  deletePlaylist,
  importFiles,
  importFilesDedup,
  deleteTrack,
  scanMusicFolder,
  listBlocks,
  setTrackBlocks,
  createBlock,
  renameBlock,
  deleteBlock,
  pickAudioFiles,
  pickFolder,
  onWindowFileDrop,
  getSettings,
  saveSettings,
  reportStarted,
  autoPick,
  AUDIO_EXTENSIONS,
  VIDEO_EXTENSIONS,
  convertVideos,
  isVideoFile,
  needsVideoConversion,
  pickImageFile,
  setBrandingLogo,
  playUrl,
  trackUrl,
  backfillCovers,
  backfillQuality,
  listHistory,
  loadSession,
  saveSession,
  writeNowPlaying,
  writeNowPlayingImage,
  pickNowPlayingFile,
  getStreamStatus,
  installQuitHandler,
  startStreaming,
  stopStreaming,
  syncStreamMonitors,
  fetchMonitorDiag,
  saveActionImage,
  importProgramVideo,
  deleteProgramCover,
} from "./api";
import { mergeTracks as mergeTracksApi } from "./api";
import { ContextMenu } from "./components/ContextMenu";
import { PROMPTER_DEFAULT, prompterReduce, type LocutorSong, type PrompterAction, type PrompterState } from "./prompter";
import { PrompterControl } from "./components/PrompterControl";
import type { MonitorDiagData } from "./api";
import type {
  Program,
  ScheduleBlock,
  HistoryEntry,
  SessionState,
  Track,
  Playlist,
  PlaylistRow,
  Settings,
  Block,
  Campaign,
  StationEvent,
  VideoInput,
  VideoOutput,
  IcecastStream,
  MixerChannel,
  MixerBus,
  StreamMeta,
  StreamStatus,
} from "./types";
import { DEFAULT_ENERGY_CURVE, AVSYNC_DEFAULT, DEFAULT_SETTINGS, type EnergyCurve, LIVE_CHECK_DEFAULTS, LIVE_RECORD_DEFAULTS, chapterAt, icecastStats, icecastStatsSource, campaignSchedules, effectiveDuration, tramoDe, eventSchedules, type IntroOverlay, type RelayOffer, RELAY_STREAM_ID, BROADCAST_ARCHIVE_DEFAULT } from "./types";
import { pickIntro } from "./intros";
import { LIVE_CHECK_REPEAT_MS, firstAsk, nextAsk } from "./livecheck";
import { nearestIndex, moveRow, posToRow, rowToPos } from "./rowpos";
import { elegirSlot, overlayDe, peticion, pisadoresDe, pasoDe, type PisadorAudio, type PisadorSlot } from "./pisadores";
import { pisadorGenerar } from "./api";
import { EMPTY_TRACK, RadioPlayer } from "./audio";
import { SoundMixer } from "./mixer";
import { StudioCalls, type StudioSnapshot } from "./studioCalls";
import { StreamEncoder } from "./streaming";
import { LiveCheckModal } from "./components/LiveCheckModal";
import { AudienceModal } from "./components/Audience";
import { cloudGet, cloudNode, type LiveState } from "./cloud";
import { TrackEditor } from "./components/TrackEditor";
import { Welcome } from "./components/Welcome";
import { StudioLive } from "./components/StudioLive";
import { AiDj, type AiDjContext } from "./components/AiDj";
import { applyAppearance } from "./appearance";
import { aiEnrichStart, aiEnrichStatus, aiEnrichStop, aiListenSet, aiListenStatus, aiPick, type AiEnrichStatus, type AiPick } from "./api";
import {
  DEFAULT_NOW_PLAYING_TEMPLATE,
  buildCoverJpeg,
  liveFilePath,
  liveImagePath,
  nowPlayingImagePath,
  nowPlayingLine,
  renderNowPlaying,
  type NowPlayingFields,
} from "./nowplaying";
import { withProgram } from "./programCard";
import { SHOWN, useSuggest } from "./useSuggest";
import type { SuggestActions } from "./components/SuggestDock";
import { actsByRow, alignActs, holdsList, newActUid, putAct } from "./listActs";
import { FX_NAMES, setSceneFx, withSceneFx } from "./fxPresets";
import { MusicBrowser } from "./components/MusicBrowser";
import { inMusic, mediaRule, setMediaTypes } from "./mediaTypes";
import { PlaylistZone } from "./components/PlaylistZone";
import { VuMeter } from "./components/VuMeter";
import { WorkspaceLayout } from "./components/WorkspaceLayout";
import { ChatPanel } from "./components/ChatPanel";
import { VideoSwitcher } from "./components/VideoSwitcher";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { NativeAppFeed } from "./nativeFeed";
import { NativePlayer, type EngineSnapshot, type RelayState } from "./nativeEngine";
import {
  closeLiveCheckWindow,
  closeMonitorOut,
  closeNowPlayingOut,
  openLiveCheckWindow,
  closeVideoOut,
  openMonitorOut,
  openNowPlayingOut,
  openToolWindow,
  openVideoOut,
  publishState,
  serveMain,
} from "./bridge";
import type { VideoState } from "./videoSurface";
import { closeTouch, getTouch, monitorKey, openTouch, placeTouch, touchMonitor, touchScreen } from "./touchWindow";
import { checkForUpdate, installUpdate } from "./update";
import { filaDeArranque } from "./arranque";
import { activaDatos, cloudConfigDone, cloudConfigGet, conConfig } from "./unirse";
import { IS_LINUX, appVersion } from "./api";
import { isDragging } from "./dnd";
import { apiApply, apiPublish, backupLastImportLog, confirmAsk, confirmBypass, NO_GUARD, cursorWall, type CursorGuard, type ScreenRect, notifyFire, showLastCrash } from "./api";
import { availableMonitors, currentMonitor } from "@tauri-apps/api/window";
import { emit as emitEvent, listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

/** Órdenes al núcleo que puede pedir el mando del iPad (la consola). */
const REMOTE_INVOKE = new Set(["ndi_native", "engine_pfl", "engine_devices", "engine_inputs", "engine_input_status", "engine_probe", "engine_asio_drivers", "perf_note", "vst_latencies", "vst_list", "netin_status", "syncmarks_status", "listeners_now", "listeners_stats", "ndi_server", "media_server", "monitor_server", "monitor_alive", "monitor_thumbnail"]);
import { TalkButton, TalkEnable } from "./components/TalkButton";
import { SidePanel } from "./components/SidePanel";
import { ActionPad } from "./components/Actions";
import { actionProblem, padActions, runSteps, stepText, type ActionApi } from "./actions";
import { addScene, currentScene, deleteScene, markScene, protectScene, recallNow, renameScene, scenesOf, partOf, planScene, stripOf, talkReady, talkSteps, withStrips, type ScenePlan } from "./talkScenes";
import { applyPatch, type SettingsPatch } from "./settingsPatch";
import type { ActionRun, FxKind, ListAct, ListActView, ScenePart, StudioAction, SuggestView, TalkScene, TouchSettings } from "./types";
import { DeckZoneLive, LiveBarLive, PlayerBarLive, cueTicker, posTicker, recTicker, useEndsAt, useTicker } from "./ticker";
import { Clock } from "./components/Clock";
import { SysMonitor } from "./components/SysMonitor";
import type { SettingsTab } from "./components/SettingsPanel";
import type { NormalizerApi, NormalizerStatus } from "./components/Normalizer";
import { IconGear, IconList, IconWave, LogoRadio } from "./icons";
import { isArchive, isLatest, isRandom, logPick, pickLatest, pickRandom, randomPool, relaxedText } from "./eventPick";

const TOUCH_OFF: TouchSettings = { open: false, monitor: "", full: false, cursorWall: false };
const CAMPAIGN_GRACE_MS = 15 * 60 * 1000;
const EVENT_GRACE_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function parseHM(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

/** Inicio más reciente de una franja, o null si el evento no aplica. */
function eventStartAt(event: StationEvent, now: Date): Date | null {
  let best: Date | null = null;
  for (const block of eventSchedules(event)) {
    for (const value of block.times.length > 0 ? block.times : [block.start ?? event.start]) {
      const start = parseHM(value);
      if (start === null) continue;
      for (let offset = 0; offset <= 7; offset++) {
        const day = new Date(now);
        day.setDate(day.getDate() - offset);
        day.setHours(Math.floor(start / 60), start % 60, 0, 0);
        if (day.getTime() > now.getTime()) continue;
        if (!block.days.includes(dayIso(day))) continue;
        if (!best || day.getTime() > best.getTime()) best = day;
        break;
      }
    }
  }
  return best;
}

/** Próximo inicio de cualquier franja AutoDJ después de `after`. */
function nextAutoStartAfter(events: StationEvent[], after: Date): number {
  let best = Number.POSITIVE_INFINITY;
  for (let offset = 0; offset <= 7; offset++) {
    const day = new Date(after);
    day.setDate(day.getDate() + offset);
    for (const event of events) {
      if (!event.enabled || event.kind !== "auto") continue;
      for (const block of eventSchedules(event)) {
        if (!block.days.includes(dayIso(day))) continue;
        for (const value of block.times.length > 0 ? block.times : [block.start ?? event.start]) {
          const start = parseHM(value);
          if (start === null) continue;
          const at = new Date(day);
          at.setHours(Math.floor(start / 60), start % 60, 0, 0);
          if (at.getTime() <= after.getTime()) continue;
          if (at.getTime() < best) best = at.getTime();
        }
      }
    }
  }
  return best;
}

function eventSourceLabel(event: StationEvent, blocks: Block[]): string {
  if (event.sourceKind === "library") {
    return "Toda la biblioteca";
  }
  return blocks.find((b) => b.id === event.sourceId)?.name ?? "Lista eliminada";
}

/** Emision de internet de un evento que esta sonando. */
interface LiveRun {
  eventId: string;
  name: string;
  url: string;
  /** ms epoch */
  startedAt: number;
  endsAt: number;
  fade: number;
  meta: StreamMeta;
}

/** Franja [inicio, fin) de un evento de emision que contiene `now` (o null). */
function streamWindow(event: StationEvent, now: Date): { start: number; end: number; key: string } | null {
  for (const block of eventSchedules(event)) {
    const from = block.start ?? event.start;
    const to = block.end ?? event.end ?? "";
    const s = parseHM(from);
    const e = parseHM(to);
    if (s === null || e === null || s === e) continue;
    for (const back of [0, 1]) {
      const start = new Date(now);
      start.setDate(start.getDate() - back);
      start.setHours(Math.floor(s / 60), s % 60, 0, 0);
      const end = new Date(start);
      end.setHours(Math.floor(e / 60), e % 60, 0, 0);
      if (e < s) end.setDate(end.getDate() + 1);
      if (now >= start && now < end && block.days.includes(dayIso(start))) {
        return { start: start.getTime(), end: end.getTime(), key: `${dayKey(start)} ${from}` };
      }
    }
  }
  return null;
}

interface PendingInsert {
  eventId: string;
  eventName: string;
  playlistId: string;
  trackId: string;
  deadline: number;
  onTimeout: "force" | "cancel" | "next";
}

/**
 * Dirección de emisión sin su clave para enseñarla en el móvil:
 * «rtmp://a.rtmp.youtube.com/live2/abcd-1234» → «…/live2/••••1234».
 * Al guardar, si vuelve igual, se conserva la de verdad.
 */
function maskStreamUrl(url: string): string {
  const u = url.trim();
  if (!u) return "";
  const noQuery = u.split("?")[0];
  const cut = noQuery.lastIndexOf("/");
  if (cut < 0 || cut >= noQuery.length - 1) return noQuery + (u.includes("?") ? "?••••" : "");
  const key = noQuery.slice(cut + 1);
  return `${noQuery.slice(0, cut + 1)}••••${key.length > 8 ? key.slice(-4) : ""}${u.includes("?") ? "?••••" : ""}`;
}

/** Hora «HH:MM» válida (o null). */
function mobileTime(v: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h < 24 && mi < 60 ? `${String(h).padStart(2, "0")}:${m[2]}` : null;
}

/** Franjas de un evento tal como las ve el móvil (las clásicas se convierten). */
function mobileSchedules(
  schedules: ScheduleBlock[] | undefined,
  days: number[],
  times: string[],
  start: string,
  end: string | undefined,
): ScheduleBlock[] {
  if (schedules?.length) return schedules;
  return [{ id: "s0", days, times: times.filter(Boolean), start, end }];
}

/** Cambios que el móvil puede hacer en un evento, campaña o programa (validados). */
function mobileAgendaPatch(kind: string, p: Record<string, unknown>, blocks: Block[] = []): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  if (typeof p.name === "string") out.name = p.name.trim().slice(0, 120);
  if (typeof p.enabled === "boolean") out.enabled = p.enabled;
  const scheds = Array.isArray(p.schedules) ? (p.schedules as Record<string, unknown>[]) : null;
  if (scheds && kind !== "program") {
    const clean: ScheduleBlock[] = scheds.slice(0, 20).map((b, i) => {
      const days = Array.isArray(b.days) ? (b.days as unknown[]).map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7) : [];
      const times = Array.isArray(b.times) ? (b.times as unknown[]).map((t) => mobileTime(String(t))).filter((t): t is string => !!t) : [];
      const blk: ScheduleBlock = { id: String(b.id ?? `s${i}`), days: Array.from(new Set(days)).sort(), times: Array.from(new Set(times)).sort() };
      if (kind === "campaign") {
        blk.hourly = !!b.hourly;
        blk.minute = Math.max(0, Math.min(59, Math.round(Number(b.minute) || 0)));
      }
      const st = mobileTime(String(b.start ?? ""));
      const en = mobileTime(String(b.end ?? ""));
      if (st) blk.start = st;
      if (en) blk.end = en;
      return blk;
    });
    out.schedules = clean;
    // Los campos clásicos siguen a la primera franja (por si algo los lee)
    const first = clean[0];
    if (first) {
      out.days = first.days;
      if (kind === "event") {
        const st = first.start ?? first.times[0];
        if (st) out.start = st;
        if (first.end) out.end = first.end;
        out.times = first.times.filter((t) => t !== st);
      } else {
        out.times = first.times;
        out.hourly = !!first.hourly;
        out.minute = first.minute ?? 0;
      }
    }
  }
  if (kind === "event") {
    if (p.onTimeout === "next" || p.onTimeout === "force" || p.onTimeout === "cancel") out.onTimeout = p.onTimeout;
    if (p.maxWaitSecs !== undefined) out.maxWaitSecs = Math.max(0, Math.min(3600, Math.round(Number(p.maxWaitSecs) || 0)));
    const k = String(p.kind ?? "");
    if (k === "auto" || k === "insert" || k === "stream") out.kind = k;
    const sk = String(p.sourceKind ?? "");
    if (sk === "block" || sk === "library") out.sourceKind = sk;
    if (typeof p.sourceId === "string") {
      const sid = p.sourceId.trim().slice(0, 80);
      const fails = sk === "block" && !(blocks ?? []).some((b) => b.id === sid);
      out.sourceId = fails ? "a" : sid || "a";
      if (fails) out.sourceKind = "library";
    }
    if (typeof p.streamUrl === "string") out.streamUrl = p.streamUrl.trim().slice(0, 500);
    if (p.trackMode === "random" || p.trackMode === "fixed" || p.trackMode === "latest" || p.trackMode === "archive") out.trackMode = p.trackMode;
    if (typeof p.clearList === "boolean") out.clearList = p.clearList;
    if (p.fadeSecs !== undefined) out.fadeSecs = Math.max(0, Math.min(30, Math.round(Number(p.fadeSecs) || 0)));
    if (typeof p.trackId === "string") out.trackId = p.trackId.trim().slice(0, 80);
    const int = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
    if (p.noRepeatSlotDays !== undefined) out.noRepeatSlotDays = int(p.noRepeatSlotDays, 365);
    if (p.noRepeatEventDays !== undefined) out.noRepeatEventDays = int(p.noRepeatEventDays, 365);
    if (p.noRepeatAirMins !== undefined) out.noRepeatAirMins = int(p.noRepeatAirMins, 10080);
    if (p.meta === null) out.meta = undefined;
    else if (p.meta && typeof p.meta === "object") {
      const m = p.meta as Record<string, unknown>;
      const t = (k: string) => (typeof m[k] === "string" ? (m[k] as string).slice(0, 200) : "");
      // La portada no se cambia desde el móvil: se conserva la que hubiera (ver cfgSave).
      out.meta = { title: t("title"), artist: t("artist"), album: t("album"), year: "", genre: "", comment: t("comment"), cover: "" };
    }
  }
  if (kind === "campaign") {
    const dt = (v: unknown) => (typeof v === "string" && (v === "" || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) ? v : undefined);
    if (dt(p.startAt) !== undefined) out.startAt = dt(p.startAt);
    if (dt(p.endAt) !== undefined) out.endAt = dt(p.endAt);
  }
  if (kind === "program") {
    if (typeof p.subtitle === "string") out.subtitle = p.subtitle.slice(0, 200);
    if (typeof p.startsAt === "string") out.startsAt = p.startsAt.trim() === "" ? "" : mobileTime(p.startsAt) ?? undefined;
    if (out.startsAt === undefined) delete out.startsAt;
  }
  return out;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function dayIso(d: Date): number {
  const n = d.getDay();
  return n === 0 ? 7 : n;
}

function campaignTime(value: string): number | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

function fmtDuration(secs: number): string {
  const total = Math.max(0, Math.round(secs));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function extOk(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  const ext = path.slice(dot + 1).toLowerCase();
  return AUDIO_EXTENSIONS.includes(ext) || VIDEO_EXTENSIONS.includes(ext);
}

/** Metadatos no vacios de una emision programada. */
function hasMeta(meta?: StreamMeta | null): meta is StreamMeta {
  return (
    !!meta &&
    [meta.title, meta.artist, meta.album, meta.year, meta.genre, meta.comment, meta.cover].some(
      (value) => !!value?.trim(),
    )
  );
}

/**
 * Mantiene alineados los metadatos de una lista al insertar, mover o quitar
 * pistas. Los metadatos nuevos se aplican con `overrides`.
 */
function alignPlaylistMeta(
  oldIds: string[],
  oldMeta: (StreamMeta | null | undefined)[] | undefined,
  newIds: string[],
  overrides?: (id: string, index: number) => StreamMeta | null,
): (StreamMeta | null)[] {
  const meta = oldMeta ?? [];
  const used = new Set<number>();
  return newIds.map((id, index) => {
    const override = overrides?.(id, index);
    if (override) return override;
    if (oldIds[index] === id && !used.has(index)) {
      used.add(index);
      return meta[index] ?? null;
    }
    const found = oldIds.findIndex((oldId, oldIndex) => !used.has(oldIndex) && oldId === id);
    if (found >= 0) {
      used.add(found);
      return meta[found] ?? null;
    }
    return null;
  });
}

/** Marca de «inserción» (cuña o evento): en bucle, sale de la lista al sonar. */
const TEMP_SLOT = "~insert";

/** Igual que alignPlaylistMeta, para los huecos de rotación. */
function alignSlots(
  oldIds: string[],
  oldSlots: (string | null | undefined)[] | undefined,
  newIds: string[],
  overrides?: (id: string, index: number) => string | null | undefined,
): (string | null)[] | undefined {
  if (!oldSlots?.some(Boolean) && !overrides) return undefined;
  const slots = oldSlots ?? [];
  const used = new Set<number>();
  const out = newIds.map((id, index) => {
    const o = overrides?.(id, index);
    if (o !== undefined) return o;
    if (oldIds[index] === id && !used.has(index)) {
      used.add(index);
      return slots[index] ?? null;
    }
    const found = oldIds.findIndex((oldId, oldIndex) => !used.has(oldIndex) && oldId === id);
    if (found >= 0) {
      used.add(found);
      return slots[found] ?? null;
    }
    return null;
  });
  return out.some(Boolean) ? out : undefined;
}

const AUTO_EN = "omnicaster-autodj-en-lista";
function leeAutoEn(): Record<string, string[]> {
  try {
    const v = JSON.parse(localStorage.getItem(AUTO_EN) ?? "{}") as Record<string, string[]>;
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => Array.isArray(x))) : {};
  } catch {
    return {};
  }
}

function rowsOf(pl: Playlist | undefined, tracks: Track[]): PlaylistRow[] {
  if (!pl) return [];
  const byId = new Map(tracks.map((t) => [t.id, t]));
  return pl.trackIds.flatMap((id, index) => {
    const t = byId.get(id);
    // Una pista desactivada no suena (ni se ve en la lista) aunque siga en ella.
    if (!t || t.disabled) return [];
    const meta = pl.meta?.[index] ?? null;
    const value = (override: string | undefined, base: string) =>
      override?.trim() ? override : base;
    return [
      {
        id: t.id,
        title: value(meta?.title, t.title),
        artist: value(meta?.artist, t.artist),
        album: value(meta?.album, t.album),
        durationSecs: effectiveDuration(t),
        cover: value(meta?.cover, t.cover),
        blocks: t.blocks,
        video: isVideoFile(t.file),
        meta,
        energy: t.energy ?? 0,
        mediaType: t.mediaType ?? "",
        pos: index,
        slot: pl.slots?.[index] && pl.slots[index] !== TEMP_SLOT ? pl.slots[index]! : undefined,
      },
    ];
  });
}

/** Con el motor nativo, la consola web no toca los canales de musica. */
function webMixerSlice(s: Settings): Pick<Settings, "mixerChannels" | "mixerBuses" | "monitorBusId"> {
  return {
    // Los inserts los lleva el motor nativo (sus tarjetas se eligen por nombre
    // del sistema, no por el id del WebView), asi que aqui se quitan.
    mixerChannels: s.mixerChannels
      // Todo va por el motor nativo (el cue y las llamadas se le
      // mandan desde el WebView): la consola web queda vacia y no suena nada doble.
      .filter(() => false)
      .map((ch) => ({ ...ch, insert: undefined })),
    mixerBuses: [],
    monitorBusId: s.monitorBusId,
  };
}

/** Pasa el antiguo RTMP unico a una salida de video de la lista nueva. */
function migrateLegacyRtmp(settings: Settings): Settings {
  const legacy = settings.streaming.rtmp;
  if (!legacy?.enabled) return settings;
  const url = legacy.url.trim();
  const streaming = {
    ...settings.streaming,
    rtmp: { ...legacy, enabled: false },
  };
  if (!url) return { ...settings, streaming };
  if (
    settings.video.outputs.some(
      (output) => output.kind === "rtmp" && output.source.trim() === url,
    )
  ) {
    return { ...settings, streaming };
  }
  const output: Settings["video"]["outputs"][number] = {
    id: `legacy-rtmp-${Date.now().toString(36)}`,
    name: "RTMP",
    kind: "rtmp",
    source: url,
    videoInputId: legacy.videoInputId || "program",
    fallbackVideoInputId: "",
    audioSource: legacy.audioSource ?? "mixer",
    audioSourceId: legacy.audioSourceId ?? "",
    enabled: true,
    width: legacy.width,
    height: legacy.height,
    fps: legacy.fps,
    bitrateKbps: legacy.bitrateKbps,
  };
  return {
    ...settings,
    streaming,
    video: { ...settings.video, outputs: [...settings.video.outputs, output] },
  };
}

/** Nombre de la emisora; los nombres de serie antiguos cuentan como vacío. */
function stationName(name: string | undefined): string {
  const n = (name ?? "").trim();
  return ["MiRadio", "Mi radio", "OmniCaster"].includes(n) ? "" : n;
}

/** HABLAR: deja micros y música como estaban antes de pulsarlo. */
function talkRestored(s: Settings): Settings {
  const st = s.talkActive;
  if (!st) return s;
  if (s.talk?.scenes?.off) return recallNow(s, "off");
  return {
    ...s,
    talkActive: null,
    mixerChannels: (s.mixerChannels ?? []).map((c) => {
      const k = `ch:${c.id}`;
      let out = c;
      if (st.opened.includes(c.id)) out = { ...out, muted: true };
      if (k in st.music) out = { ...out, gainDb: st.music[k] };
      return out;
    }),
    mixerBuses: (s.mixerBuses ?? []).map((b) => {
      const k = `bus:${b.id}`;
      return k in st.music ? { ...b, gainDb: st.music[k] } : b;
    }),
  };
}

// Ajustes y Librería se cargan al abrirlos por primera vez (arranque más ligero).
const SettingsPanel = lazy(() => import("./components/SettingsPanel").then((m) => ({ default: m.SettingsPanel })));
const CdRipper = lazy(() => import("./components/CdRipper").then((m) => ({ default: m.CdRipper })));
const Normalizer = lazy(() => import("./components/Normalizer").then((m) => ({ default: m.Normalizer })));

export default function App() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const blocksRef = useRef<Block[]>([]);
  blocksRef.current = blocks;
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [activeId, setActiveId] = useState("");
  const [playingRow, setPlayingRow] = useState(-1);
  /** Bucle de la lista que suena (solo sin AutoDJ, que ya la rellena por el final) */
  const loopWantedRef = useRef(false);
  const [paused, setPaused] = useState(true);
  // El segundo que suena va en `posTicker`: aquí solo interesa si cambia la duración.
  const posTotal = useTicker(posTicker, (p) => p.total);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [audienceOpen, setAudienceOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [normalizerOpen, setNormalizerOpen] = useState(false);
  const [normalizerMounted, setNormalizerMounted] = useState(false);
  const [normStatus, setNormStatus] = useState<NormalizerStatus | null>(null);
  const [autoIds, setAutoIds] = useState<Set<string>>(new Set());
  const [, setDropHover] = useState(false);
  const [dropBlockId, setDropBlockId] = useState("");
  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState("");
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [pendingInserts, setPendingInserts] = useState<PendingInsert[]>([]);
  // ---- emision de internet de un evento ----
  const [liveRun, setLiveRun] = useState<LiveRun | null>(null);
  const liveRunRef = useRef<LiveRun | null>(null);
  liveRunRef.current = liveRun;
  // ---- relevo: el estudio físico toma la antena (equipo de relevo / VPS) ----
  const [relay, setRelay] = useState<{ state: RelayState; since: number; message: string } | null>(null);
  const relayOnRef = useRef(false);
  relayOnRef.current = relay?.state === "on";
  const relayPausedRef = useRef(false);
  // Lo que cuenta el estudio por el maestro (lista, fila, qué suena): con el
  // relevo en antena se emiten sus datos, y al caerse se sigue por donde iba.
  const [studioLive, setStudioLive] = useState<LiveState | null>(null);
  const studioLiveRef = useRef<LiveState | null>(null);
  studioLiveRef.current = studioLive;
  useEffect(() => cloudNode.subscribeLive(setStudioLive), []);
  const studioNowId = studioLive && studioLive.row >= 0 ? studioLive.ids[studioLive.row] ?? "" : "";
  const liveTrack = useMemo<Track | null>(
    () =>
      relay?.state === "on"
        ? (() => {
            const fixed = (settings.studioRelay?.title ?? "").trim();
            const local = !fixed && studioNowId ? tracks.find((t) => t.id === studioNowId) : undefined;
            // Con el título fijo puesto, ese; si no, la ficha de lo que suena en
            // el estudio (con su portada, si está en la biblioteca de aquí).
            if (local) return { ...local, id: "relay:studio", durationSecs: 0 };
            const t = studioLive?.title?.trim() && !fixed ? studioLive : null;
            return {
              ...EMPTY_TRACK,
              id: "relay:studio",
              title: t ? t.title : fixed || "En directo desde el estudio",
              artist: t ? t.artist : settings.radioName ?? "",
              durationSecs: 0,
              file: "",
            };
          })()
        : liveRun
        ? {
            ...EMPTY_TRACK,
            id: `live:${liveRun.eventId}`,
            title: liveRun.meta.title,
            artist: liveRun.meta.artist,
            album: liveRun.meta.album,
            genre: liveRun.meta.genre,
            year: liveRun.meta.year,
            durationSecs: Math.max(0, (liveRun.endsAt - liveRun.startedAt) / 1000),
            cover: liveRun.meta.cover,
            file: "",
          }
        : null,
    [liveRun, relay?.state, settings.studioRelay?.title, settings.radioName, studioNowId, studioLive?.title, studioLive?.artist, tracks],
  );
  // Tipos de medio (Ajustes › Tipos de medio) para toda la interfaz
  useEffect(() => setMediaTypes(settings.mediaTypes), [settings.mediaTypes]);
  // El vigilante (uiwatch.rs) pregunta cada 5 s si el panel responde.
  useEffect(() => {
    const pong = () => invoke<number>("ui_pong").catch(() => 0);
    void invoke<EngineSnapshot | null>("engine_snapshot")
      .catch(() => null)
      .then(async (engine) => {
        const times = await pong();
        if (engine && times) showToast("El panel se había quedado colgado y se ha recargado solo. La radio no se ha cortado.");
      });
    const off = listen("ui://ping", () => void pong());
    return () => void off.then((f) => f());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Aviso si la vez anterior se cerró mal (por ejemplo, un plugin)
  useEffect(() => {
    const t = window.setTimeout(() => void showLastCrash(), 2500);
    return () => window.clearTimeout(t);
  }, []);
  const [manualAuto, setManualAuto] = useState<{ id: string; until: number } | null>(null);
  const [streamStatus, setStreamStatus] = useState<StreamStatus | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [cutsTrackId, setCutsTrackId] = useState("");
  const [pendingEdit, setPendingEdit] = useState<{ id: string; n: number; ids?: string[] } | null>(null);
  const [streamBusy, setStreamBusy] = useState(false);
  // Menu de clic derecho para asignar bloques (desde el plato «al aire»).
  const [blockMenu, setBlockMenu] = useState<{ trackId: string; x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<{
    track: Track;
    playing: boolean;
    from: number;
    to: number;
  } | null>(null);
  // Una estación de trabajo organiza, no emite: sin AutoDJ, eventos ni emisión
  // automática (si no, cambiaría las listas de todos los equipos).
  const workstation = settings.stationMode === "workstation";
  const autopilotOn = settings.autopilotEnabled && !workstation;
  const autopilotOnRef = useRef(autopilotOn);
  autopilotOnRef.current = autopilotOn;
  const cutsTrack = tracks.find((track) => track.id === cutsTrackId) ?? null;
  const defaultBlockId = blocks.some((block) => block.id === settings.defaultBlockId)
    ? settings.defaultBlockId
    : "";
  const audioStreamRunning =
    streamStatus?.outputs.some((output) => output.running && output.kind === "icecast") ?? false;
  const videoStreamRunning =
    streamStatus?.outputs.some((output) => output.running && (output.kind === "rtmp" || output.kind === "whip")) ?? false;
  // Piden la antena a la nube: ni emiten ni es un error
  const waitingOf = (st: StreamStatus | null | undefined, video: boolean) =>
    st?.outputs.find((o) => o.state === "waiting" && (o.kind === "icecast") !== video);
  const audioWaiting = !audioStreamRunning && !!waitingOf(streamStatus, false);
  const videoWaiting = !videoStreamRunning && !!waitingOf(streamStatus, true);
  const audioStreamReady = settings.streaming.icecast.some((stream) => stream.enabled);
  const videoStreamReady =
    settings.video.enabled && settings.video.outputs.some((output) => output.enabled && (output.kind === "rtmp" || output.kind === "whip"));

  const playerRef = useRef<RadioPlayer | NativePlayer | null>(null);
  const [native, setNative] = useState<NativePlayer | null>(null);
  /** Posicion exacta (segundos) para la API de ngradio */
  const exactPosRef = useRef({ cur: 0, total: 0 });
  const mixerRef = useRef<SoundMixer | null>(null);
  const streamEncoderRef = useRef<StreamEncoder | null>(null);
  const userPausedRef = useRef(false);
  const autoPlayStartedRef = useRef(false);
  const pausedRef = useRef(true);
  /** Estado de pausa real (pausedRef no siempre se actualiza) */
  const pausedStateRef = useRef(true);
  const sessionRef = useRef<SessionState | null>(null);
  const sessionRestoredRef = useRef(false);
  /** Ya se cargaron los datos guardados (antes, nada de fuera puede tocarlos). */
  const dataLoadedRef = useRef(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  // Música › Listas: orden y grupos, en los ajustes (se sincronizan con la nube).
  const onBlockLayoutChange = useCallback((layout: Settings["blockLayout"]) => {
    setSettings((prev) => {
      if (JSON.stringify(prev.blockLayout ?? null) === JSON.stringify(layout ?? null)) return prev;
      const next = { ...prev, blockLayout: layout };
      void saveSettings(next).catch(() => undefined);
      return next;
    });
  }, []);
  const [showWelcome, setShowWelcome] = useState(false);
  const [showStudioLive, setShowStudioLive] = useState(false);
  const [showAiDj, setShowAiDj] = useState(false);
  /** Pregunta que el asistente hace solo al abrirse (al terminar el directo) */
  const [aiAutoAsk, setAiAutoAsk] = useState<string | undefined>(undefined);
  const pendingCloudRef = useRef<unknown[]>([]);
  const restoringRef = useRef(false);
  const [mixer, setMixer] = useState<SoundMixer | null>(null);
  const studioRef = useRef<StudioCalls | null>(null);
  const [studio, setStudio] = useState<StudioSnapshot>({ status: "off", error: "", calls: [] });
  const [callMuted, setCallMuted] = useState(false);
  const posRef = useRef(posTicker.get());
  const toastTimer = useRef(0);
  const topupBusy = useRef(false);
  const normalizerRef = useRef(false);
  const normApiRef = useRef<NormalizerApi | null>(null);
  const eventFiring = useRef<Set<string>>(new Set());
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const previewFromRef = useRef(0);
  const previewToRef = useRef(0);
  const pendingInsertsRef = useRef(pendingInserts);
  pendingInsertsRef.current = pendingInserts;
  const playRowRef = useRef<(index: number) => void>(() => undefined);

  const showToast = useCallback((msg: string) => {
    if (/^(Error|No se pudo|Falló|Fallo)/.test(msg) && !msg.startsWith("Falló la prueba")) {
      void notifyFire("error", { message: msg }).catch(() => undefined);
    }
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 3200);
  }, []);

  // Minireproductor de cue: suena por el canal «Cue» de la consola
  // (auriculares), nunca por el programa. Se rehace si cambia la consola.
  useEffect(() => {
    if (!mixer) return;
    const audio = new Audio();
    audio.preload = "auto";
    audio.crossOrigin = "anonymous";
    let node: MediaElementAudioSourceNode | null = null;
    try {
      node = mixer.ctx.createMediaElementSource(audio);
      node.connect(mixer.previewInput);
    } catch {
      /* sin Web Audio: sonara por la salida del sistema */
    }
    previewAudioRef.current = audio;
    const playing = (on: boolean) => setPreview((prev) => (!prev || prev.playing === on ? prev : { ...prev, playing: on }));
    const sync = () => {
      if (!previewRef.current) return;
      const to = previewToRef.current;
      if (to > 0 && audio.currentTime >= to) {
        if (!audio.paused) audio.pause();
        cueTicker.set(to);
        playing(false);
        return;
      }
      cueTicker.set(audio.currentTime);
      playing(!audio.paused);
    };
    const onEnded = () => {
      if (previewRef.current) cueTicker.set(previewRef.current.to);
      playing(false);
    };
    audio.addEventListener("timeupdate", sync);
    audio.addEventListener("play", sync);
    audio.addEventListener("pause", sync);
    audio.addEventListener("ended", onEnded);
    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.removeEventListener("timeupdate", sync);
      audio.removeEventListener("play", sync);
      audio.removeEventListener("pause", sync);
      audio.removeEventListener("ended", onEnded);
      try {
        node?.disconnect();
      } catch {
        /* ya desconectado */
      }
      if (previewAudioRef.current === audio) previewAudioRef.current = null;
      setPreview(null);
    };
  }, [mixer]);

  const previewWarned = useRef(false);
  const startPreview = useCallback((track: Track) => {
    const audio = previewAudioRef.current;
    if (!audio) return;
    mixerRef.current?.stopPreview();
    void mixerRef.current?.resume();
    const hasCue = settingsRef.current.mixerChannels.some(
      (c) => c.input.kind === "app" && c.input.app === "preview",
    );
    if (!hasCue && !previewWarned.current) {
      previewWarned.current = true;
      showToast("El cue no tiene canal en la consola: créalo (Sonido) para oírlo en tus auriculares");
    }
    const tramo = tramoDe(track);
    const from = tramo.from;
    const to = Math.max(from + 0.05, tramo.to);
    previewFromRef.current = from;
    previewToRef.current = to;
    const play = () => {
      try {
        audio.currentTime = from;
      } catch {
        /* aun sin metadatos */
      }
      cueTicker.set(from);
      setPreview({ track, playing: true, from, to });
      void audio.play().catch((error) => showToast(`No se pudo escuchar en cue: ${String(error)}`));
    };
    audio.src = playUrl(track.file);
    if (audio.readyState >= 1) play();
    else audio.addEventListener("loadedmetadata", play, { once: true });
  }, [showToast]);

  const togglePreview = useCallback(() => {
    const audio = previewAudioRef.current;
    const current = previewRef.current;
    if (!audio || !current) return;
    if (audio.paused) {
      void mixerRef.current?.resume();
      if (audio.currentTime >= current.to - 0.05) audio.currentTime = current.from;
      void audio.play().catch((error) => showToast(`No se pudo escuchar en cue: ${String(error)}`));
    } else {
      audio.pause();
    }
  }, [showToast]);

  const seekPreview = useCallback((fraction: number) => {
    const audio = previewAudioRef.current;
    const cur = previewRef.current;
    if (!audio || !cur) return;
    try {
      audio.currentTime = cur.from + fraction * (cur.to - cur.from);
    } catch {
      /* sin metadatos aun */
    }
  }, []);
  const [autoPreview, setAutoPreviewState] = useState(() => {
    try {
      return localStorage.getItem("miradio.autoPreview") !== "0";
    } catch {
      return true;
    }
  });
  const setAutoPreview = useCallback((on: boolean) => {
    setAutoPreviewState(on);
    try {
      localStorage.setItem("miradio.autoPreview", on ? "1" : "0");
    } catch {
      /* sin almacenamiento */
    }
  }, []);

  const stopPreview = useCallback(() => {
    const audio = previewAudioRef.current;
    if (audio) {
      audio.pause();
      audio.src = "";
    }
    setPreview(null);
  }, []);

  // Los eventos cambian por minutos; no hace falta re-renderizar cada segundo.
  useEffect(() => {
    const t = window.setInterval(() => setNowTick(Date.now()), 10_000);
    return () => window.clearInterval(t);
  }, []);

  // Evita el menú contextual del navegador (actualizar, guardar, imprimir…)
  // salvo en campos editables, donde copiar/pegar sigue siendo útil.
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, [contenteditable='true']")) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Motor de emisión: al abrir la app se recupera el estado y se evita
  // dejar procesos FFmpeg huérfanos de una recarga anterior.
  useEffect(() => {
    void Promise.all([getStreamStatus(), invoke<EngineSnapshot | null>("engine_snapshot").catch(() => null)])
      .then(([status, engine]) => {
        // Con el motor nativo en marcha, el panel solo se ha recargado: la
        // emisión sigue saliendo y no se toca.
        if (status.running && !engine) {
          void stopStreaming()
            .then(setStreamStatus)
            .catch(() => undefined);
        } else {
          setStreamStatus(status);
        }
      })
      .catch(() => undefined);
    return () => {
      void streamEncoderRef.current?.stop();
      streamEncoderRef.current = null;
      void stopStreaming().catch(() => undefined);
    };
  }, []);

  // Motor de audio
  useEffect(() => {
    const mixer = new SoundMixer();
    mixer.onError = (msg) => showToast(msg);
    mixer.setMasterVolume(settingsRef.current.masterVolume);
    mixer.apply(settingsRef.current);
    mixerRef.current = mixer;
    setMixer(mixer);
    const useNative = settingsRef.current.audioEngine === "native";
    // Motor nativo (beta): la musica la reproduce y mezcla Rust. La consola web
    // sigue con microfonos, cue y llamadas.
    let appFeed: NativeAppFeed | null = null;
    const player = useNative ? new NativePlayer((msg) => showToast(msg)) : new RadioPlayer(mixer);
    if (useNative) {
      mixer.apply(webMixerSlice(settingsRef.current));
      const nat = player as NativePlayer;
      nat.applyMixer(settingsRef.current);
      nat.setVolume(settingsRef.current.masterVolume);
      appFeed = new NativeAppFeed(mixer);
      void mixer.resume();
      void appFeed.start();
      mixer.enableAutoSleep(() => streamEncoderRef.current !== null || (!!previewAudioRef.current && !previewAudioRef.current.paused));
      const s = settingsRef.current;
      nat.fadeSeconds = s.fadeSeconds;
      nat.fadeInNext = s.fadeInNext === true;
      nat.loop = loopWantedRef.current;
      nat.silenceSkip = s.silenceDetection;
      nat.silenceThresholdDb = s.silenceThresholdDb ?? -55;
      const byId = new Map(tracksRef.current.map((t) => [t.id, t]));
      nat.setPlaylist(rowsRef.current.flatMap((r) => byId.get(r.id) ?? []));
      setNative(nat);
    }
    player.onIndexChange = (i) => onPlayerIndexRef.current(i);
    player.onDiag = (msg) => showToast(msg);
    player.onEnded = () => {
      // Con una acción en la lista, la canción que acaba no es el final.
      if (heldRef.current || reachActsRef.current(true)) return;
      holdFloorRef.current = -1;
      setPlayingRow(-1);
      setPaused(true);
    };
    player.onTick = (cur, total) => {
      exactPosRef.current = { cur, total };
      if (holdRef.current && cur >= holdRef.current.exit && total > 0) reachActsRef.current(false);
      const curS = Math.floor(cur);
      const totalS = Math.floor(total);
      if (curS !== posRef.current.cur || totalS !== posRef.current.total) {
        posRef.current = { cur: curS, total: totalS };
        posTicker.set(posRef.current);
      }
    };
    playerRef.current = player;
    return () => {
      player.onIndexChange = null;
      player.onTick = null;
      player.onEnded = null;
      player.onDiag = null;
      player.dispose();
      appFeed?.dispose();
      playerRef.current = null;
      setNative(null);
      mixer.dispose();
      mixerRef.current = null;
      setMixer(null);
    };
  }, [showToast, settings.audioEngine]);

  const active = useMemo(
    () => playlists.find((p) => p.id === activeId) ?? playlists[0],
    [playlists, activeId],
  );
  const loopWanted = !!active?.loop && !autopilotOn;
  loopWantedRef.current = loopWanted;
  useEffect(() => {
    if (playerRef.current) playerRef.current.loop = loopWanted && !holdRef.current;
  }, [loopWanted, native]);

  // Evento de franja AutoDJ activo. Si varios coinciden, manda el que
  // empezó más tarde (y a igualdad, el último de la lista).
  const activeAutoEvent = useMemo(() => {
    // Con el modo LIVE los eventos quedan en pausa.
    if (!settings.eventsEnabled || settings.liveMode || workstation) return null;
    const manual =
      manualAuto && manualAuto.until > nowTick
        ? settings.events.find(
            (event) => event.id === manualAuto.id && event.enabled && event.kind === "auto",
          )
        : null;
    if (manual) {
      const validSource =
        manual.sourceKind === "library"
          ? manual.sourceId === "a" || manual.sourceId === "b"
          : blocks.some((block) => block.id === manual.sourceId);
      if (validSource) return manual;
    }
    const now = new Date(nowTick);
    let bestEvent: StationEvent | null = null;
    let bestStart = -Infinity;
    let bestIndex = -1;
    for (let index = 0; index < settings.events.length; index++) {
      const event = settings.events[index];
      if (!event.enabled || event.kind !== "auto") continue;
      if (event.sourceKind === "block" && !blocks.some((b) => b.id === event.sourceId)) continue;
      const start = eventStartAt(event, now);
      if (!start) continue;
      const at = start.getTime();
      if (at > bestStart || (at === bestStart && index > bestIndex)) {
        bestEvent = event;
        bestStart = at;
        bestIndex = index;
      }
    }
    return bestEvent;
  }, [settings.events, settings.eventsEnabled, settings.liveMode, manualAuto, blocks, nowTick]);
  // Rotación elegida a mano en la barra mientras manda un evento: vale hasta que cambie el evento.
  const [rotationOverride, setRotationOverride] = useState<{ eventId: string; blockId: string } | null>(null);
  const override =
    rotationOverride && activeAutoEvent && rotationOverride.eventId === activeAutoEvent.id ? rotationOverride : null;
  const autoScope = override
    ? override.blockId
      ? { kind: "block" as const, id: override.blockId }
      : null
    : activeAutoEvent
      ? { kind: activeAutoEvent.sourceKind, id: activeAutoEvent.sourceId }
      : null;
  /** Elegir la rotación (barra o móvil): con un evento activo vale mientras dure; si no, se guarda. */
  const chooseRotationRef = useRef<(id: string, from?: string) => void>(() => {});
  /** Lo que muestra el selector de rotación: la lista que usa ahora el AutoDJ */
  const rotationValue = override
    ? override.blockId
    : activeAutoEvent
      ? activeAutoEvent.sourceKind === "block"
        ? activeAutoEvent.sourceId
        : "__library"
      : defaultBlockId;
  chooseRotationRef.current = (id: string, from = "") => {
    const valid = !id || blocks.some((b) => b.id === id);
    if (!valid) return;
    const name = blocks.find((block) => block.id === id)?.name;
    if (activeAutoEvent) {
      setRotationOverride({ eventId: activeAutoEvent.id, blockId: id });
      showToast(`AutoDJ: «${name ?? "automático"}» hasta que termine el evento${from}`);
      return;
    }
    updateSettings({ ...settings, defaultBlockId: id });
    showToast((name ? `AutoDJ: «${name}»` : "AutoDJ: automático (listas de Música)") + from);
  };
  const autoScopeKey = autoScope ? `${autoScope.kind}|${autoScope.id}` : "";
  const autoScopeRef = useRef(autoScope);
  autoScopeRef.current = autoScope;
  const activeAutoEventRef = useRef(activeAutoEvent);
  activeAutoEventRef.current = activeAutoEvent;

  // Filas resueltas con datos de la biblioteca (lista activa: la que suena)
  const rows: PlaylistRow[] = useMemo(() => rowsOf(active, tracks), [active, tracks]);

  // Lista que se ve en pantalla: se puede navegar sin cortar la que suena.
  const [viewId, setViewId] = useState("");
  const view = useMemo(
    () => playlists.find((p) => p.id === viewId) ?? active,
    [playlists, viewId, active],
  );
  const viewRows: PlaylistRow[] = useMemo(
    () => (view && active && view.id === active.id ? rows : rowsOf(view, tracks)),
    [view, active, rows, tracks],
  );
  // Siguiente elegida a mano (clic derecho): de esta lista o de otra.
  const [nextPick, setNextPick] = useState<{ listId: string; index: number } | null>(null);
  const pickRows: PlaylistRow[] | null = useMemo(() => {
    if (!nextPick) return null;
    if (active && nextPick.listId === active.id) return rows;
    return rowsOf(playlists.find((p) => p.id === nextPick.listId), tracks);
  }, [nextPick, active, rows, playlists, tracks]);


  // Programa preparado (se elige con el LIVE apagado o encendido).
  const selectedProgram = useMemo(() => {
    const programs = settings.programs ?? [];
    return programs.find((program) => program.id === settings.liveProgramId) ?? null;
  }, [settings.liveProgramId, settings.programs]);

  // Programa en antena: solo cuando el modo LIVE esta activado.
  const liveProgram = useMemo(() => {
    if (!settings.liveMode) return null;
    return selectedProgram;
  }, [settings.liveMode, selectedProgram]);

  // Directo grabado: el tramo que suena ahora (sus metadatos cambian a lo
  // largo de la pista, como cambiaron en el directo).
  const chapterTrack = useMemo(() => {
    if (liveTrack || playingRow < 0) return null;
    const row = rows[playingRow];
    const track = row ? tracks.find((item) => item.id === row.id) : undefined;
    return track?.chapters?.length ? track : null;
  }, [liveTrack, playingRow, rows, tracks]);
  const playingChapter = useTicker(posTicker, (p) =>
    chapterTrack ? chapterAt(chapterTrack, p.cur + Math.max(0, chapterTrack.trimStart || 0)) : null,
  );

  // Cancion que esta sonando ahora.
  const nowPlayingTrack = useMemo(() => {
    if (liveTrack) return liveTrack;
    if (playingRow < 0) return null;
    const row = rows[playingRow];
    if (!row) return null;
    const base = tracks.find((item) => item.id === row.id);
    if (!base) return null;
    const ch = playingChapter;
    const track = ch
      ? {
          ...base,
          title: ch.title || base.title,
          artist: ch.artist ?? base.artist,
          album: ch.album || base.album,
          genre: ch.genre || base.genre,
          cover: ch.cover || base.cover,
        }
      : base;
    // Metadatos al emitirse: los del evento o campaña; si no, los de su tipo de medio.
    const meta = hasMeta(row.meta) ? row.meta : mediaRule(base.mediaType).meta;
    if (!meta || !hasMeta(meta)) return track;
    return {
      ...track,
      title: meta.title?.trim() || track.title,
      artist: meta.artist?.trim() || track.artist,
      album: meta.album?.trim() || track.album,
      year: meta.year?.trim() || track.year,
      genre: meta.genre?.trim() || track.genre,
      cover: meta.cover?.trim() || track.cover,
    };
  }, [playingRow, rows, tracks, liveTrack, playingChapter]);

  /** Datos de la cancion que suena. */
  const songFields = useMemo<NowPlayingFields | null>(() => {
    if (!nowPlayingTrack) return null;
    const durationSec = Math.max(0, Math.round(effectiveDuration(nowPlayingTrack)));
    const blockNames = nowPlayingTrack.blocks
      .map((id) => blocks.find((block) => block.id === id)?.name ?? "")
      .filter((name) => name !== "")
      .join(", ");
    return {
      artist: nowPlayingTrack.artist ?? "",
      title: nowPlayingTrack.title ?? "",
      album: nowPlayingTrack.album ?? "",
      year: nowPlayingTrack.year ?? "",
      genre: nowPlayingTrack.genre ?? "",
      duration: fmtDuration(durationSec),
      durationSec: String(durationSec),
      radio: settings.radioName ?? "",
      block: blockNames,
      program: "",
      time: new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }),
    };
  }, [nowPlayingTrack, blocks, settings.radioName]);

  /** Datos del programa en antena (modo LIVE). */
  const programFields = useMemo<NowPlayingFields | null>(() => {
    if (!liveProgram) return null;
    return {
      artist: liveProgram.subtitle ?? "",
      title: liveProgram.name ?? "",
      album: liveProgram.album ?? "",
      year: liveProgram.year ?? "",
      genre: liveProgram.genre ?? "",
      duration: "",
      durationSec: "",
      radio: settings.radioName ?? "",
      block: "",
      program: liveProgram.name ?? "",
      time: new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }),
    };
  }, [liveProgram, settings.radioName]);

  // Archivo "now playing": siempre la musica que esta sonando.
  const nowPlayingText = useMemo(() => {
    if (!songFields) return null;
    const template = settings.nowPlayingTemplate?.trim() || DEFAULT_NOW_PLAYING_TEMPLATE;
    return nowPlayingLine(renderNowPlaying(template, songFields));
  }, [songFields, settings.nowPlayingTemplate]);

  // Archivo "live": el programa si el modo LIVE esta activo; si no, la musica.
  const liveText = useMemo(() => {
    const fields = liveProgram ? programFields : songFields;
    if (!fields) return null;
    const template = settings.liveTemplate?.trim() || DEFAULT_NOW_PLAYING_TEMPLATE;
    return nowPlayingLine(renderNowPlaying(template, fields));
  }, [liveProgram, programFields, songFields, settings.liveTemplate]);

  const nowPlayingTextRef = useRef<string | null>(null);
  nowPlayingTextRef.current = nowPlayingText;
  const liveTextRef = useRef<string | null>(null);
  liveTextRef.current = liveText;

  // ---- Grabación del directo: al activar LIVE se graba lo que sale al
  // aire; cada cambio de programa/metadatos es un tramo con su segundo. ----
  const recOnRef = useRef(false);
  const [recording, setRecording] = useState(false);
  const setRecSecs = useCallback((v: number | null) => {
    if (v !== null) recTicker.set(v);
    setRecording(v !== null);
  }, []);
  const recMeta = useMemo(
    () => ({
      title: liveProgram?.name ?? "",
      artist: liveProgram?.subtitle ?? "",
      album: liveProgram?.album ?? "",
      genre: liveProgram?.genre ?? "",
      cover: liveProgram?.cover ?? "",
    }),
    [liveProgram],
  );
  const recMetaRef = useRef(recMeta);
  recMetaRef.current = recMeta;
  useEffect(() => {
    const rec = { ...LIVE_RECORD_DEFAULTS, ...(settings.liveRecord ?? {}) };
    if (settings.liveMode && rec.enabled && !recOnRef.current) {
      recOnRef.current = true;
      setRecSecs(0);
      const blockId = liveProgram?.recordBlockId || rec.blockId || "";
      void invoke("liverec_start", { config: { ...rec, blockId }, meta: recMetaRef.current }).catch((e) => {
        recOnRef.current = false;
        setRecSecs(null);
        showToast(`No se pudo grabar el directo: ${String(e)}`);
      });
    } else if (!settings.liveMode && recOnRef.current) {
      recOnRef.current = false;
      setRecSecs(null);
      void invoke<{ path: string; secs: number; chapters: number; trackId: string; error: string } | null>("liverec_stop")
        .then(async (d) => {
          if (!d) return;
          if (d.error && !d.trackId) {
            showToast(d.error);
            return;
          }
          const mins = Math.round(d.secs / 60);
          const what = `${mins} min, ${d.chapters} ${d.chapters === 1 ? "tramo" : "tramos"}`;
          showToast(d.trackId ? `Directo grabado (${what}) y añadido a la biblioteca` : d.error || `Directo grabado (${what}) en ${d.path}`);
          if (d.trackId) setTracks(await listTracks());
        })
        .catch((e) => showToast(`No se pudo cerrar la grabación: ${String(e)}`));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.liveMode, settings.liveRecord?.enabled]);
  useEffect(() => {
    if (!recOnRef.current) return;
    void invoke("liverec_mark", { meta: recMeta }).catch(() => undefined);
  }, [recMeta]);
  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => {
      void invoke<{ active: boolean; secs: number }>("liverec_status")
        .then((st) => setRecSecs(st.active ? st.secs : null))
        .catch(() => undefined);
    }, 1000);
    return () => window.clearInterval(t);
  }, [recording, setRecSecs]);
  // Archivo de emisión: graba siempre lo que sale al aire (motor nativo:
  // siempre llega el audio; motor web: hace falta el capturador de emisión).
  const archiveCfg = { ...BROADCAST_ARCHIVE_DEFAULT, ...(settings.broadcastArchive ?? {}) };
  const archiveKey = JSON.stringify(archiveCfg);
  useEffect(() => {
    const cfg = JSON.parse(archiveKey);
    const apply = () =>
      void invoke("archive_apply", { config: cfg }).catch((e) => {
        if (cfg.enabled) showToast(`Testigo de emisión: ${String(e)}`);
      });
    apply();
    // Si FFmpeg se cae, se vuelve a arrancar solo.
    const t = cfg.enabled ? window.setInterval(apply, 30_000) : 0;
    return () => window.clearInterval(t);
  }, [archiveKey, showToast]);
  useEffect(() => {
    if (!archiveCfg.enabled || !mixer) return;
    // Se comprueba cada poco: si se para la emisión, el capturador también.
    const ensure = () => {
      if (playerRef.current instanceof NativePlayer || streamEncoderRef.current) return;
      const encoder = new StreamEncoder(mixer, () => undefined);
      streamEncoderRef.current = encoder;
      void encoder.start().catch(() => {
        if (streamEncoderRef.current === encoder) streamEncoderRef.current = null;
      });
    };
    ensure();
    const t = window.setInterval(ensure, 10_000);
    return () => window.clearInterval(t);
  }, [archiveCfg.enabled, mixer]);
  const archiveMeta = useMemo(
    () =>
      liveProgram
        ? { title: liveProgram.name ?? "", artist: liveProgram.subtitle ?? "", album: liveProgram.album ?? "", genre: liveProgram.genre ?? "", cover: liveProgram.cover ?? "" }
        : {
            title: nowPlayingTrack?.title ?? "",
            artist: nowPlayingTrack?.artist ?? "",
            album: nowPlayingTrack?.album ?? "",
            genre: nowPlayingTrack?.genre ?? "",
            cover: nowPlayingTrack?.cover ?? "",
          },
    [liveProgram, nowPlayingTrack],
  );
  const archiveMetaKey = JSON.stringify(archiveMeta);
  useEffect(() => {
    if (!archiveCfg.enabled) return;
    void invoke("archive_mark", { meta: JSON.parse(archiveMetaKey) }).catch(() => undefined);
  }, [archiveMetaKey, archiveCfg.enabled]);
  const nowPlayingErrorRef = useRef("");

  const nowPlayingCoverUrl = useMemo(() => {
    const track = nowPlayingTrack;
    if (!track || !track.cover) return "";
    return trackUrl({ file: track.cover });
  }, [nowPlayingTrack]);

  const liveCoverUrl = useMemo(() => {
    if (liveProgram) return liveProgram.cover ? trackUrl({ file: liveProgram.cover }) : "";
    return nowPlayingCoverUrl;
  }, [liveProgram, nowPlayingCoverUrl]);

  const nowPlayingCoverRef = useRef({ url: "", title: "", artist: "", radio: "" });
  nowPlayingCoverRef.current = {
    url: nowPlayingCoverUrl,
    title: nowPlayingTrack?.title ?? "",
    artist: nowPlayingTrack?.artist ?? "",
    radio: settings.radioName ?? "",
  };
  const liveCoverRef = useRef({ url: "", title: "", artist: "", radio: "" });
  liveCoverRef.current = {
    url: liveCoverUrl,
    title: liveProgram ? liveProgram.name ?? "" : nowPlayingTrack?.title ?? "",
    artist: liveProgram ? liveProgram.subtitle ?? "" : nowPlayingTrack?.artist ?? "",
    radio: settings.radioName ?? "",
  };

  const reportNowPlayingError = useCallback(
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (message === nowPlayingErrorRef.current) return;
      nowPlayingErrorRef.current = message;
      showToast(`No se pudo escribir el nowplaying: ${message}`);
    },
    [showToast],
  );

  /** Escribe una portada como JPEG junto a su archivo de texto. */
  const publishCoverImage = useCallback(
    async (imagePath: string, cover: { url: string; title: string; artist: string; radio: string }) => {
      if (!imagePath) return;
      const data = await buildCoverJpeg(cover.url, {
        title: cover.title,
        artist: cover.artist,
        radio: cover.radio,
      });
      await writeNowPlayingImage(imagePath, data);
    },
    [],
  );

  // Rutas de los dos archivos (y de sus imagenes).
  const nowPlayingPath = settings.nowPlayingPath.trim();
  const nowPlayingImage = nowPlayingImagePath(nowPlayingPath);
  const livePath = liveFilePath(nowPlayingPath, settings.liveFilePath ?? "");
  const liveImage = liveImagePath(livePath);

  useEffect(() => {
    if (!nowPlayingPath || !nowPlayingText) return;
    void writeNowPlaying(nowPlayingPath, nowPlayingText)
      .then(() => {
        nowPlayingErrorRef.current = "";
      })
      .catch(reportNowPlayingError);
    void publishCoverImage(nowPlayingImage, nowPlayingCoverRef.current).catch(reportNowPlayingError);
  }, [
    nowPlayingText,
    nowPlayingPath,
    nowPlayingImage,
    publishCoverImage,
    reportNowPlayingError,
  ]);

  useEffect(() => {
    if (!livePath || !liveText) return;
    void writeNowPlaying(livePath, liveText)
      .then(() => {
        nowPlayingErrorRef.current = "";
      })
      .catch(reportNowPlayingError);
    void publishCoverImage(liveImage, liveCoverRef.current).catch(reportNowPlayingError);
  }, [liveText, livePath, liveImage, publishCoverImage, reportNowPlayingError]);

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const playingRowRef = useRef(playingRow);
  playingRowRef.current = playingRow;
  pausedStateRef.current = paused;
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const settingsRef = useRef(settings);
  const historyRef = useRef<HistoryEntry[]>([]);
  historyRef.current = history;
  settingsRef.current = settings;
  const activeIdRef = useRef("");
  activeIdRef.current = active?.id ?? "";
  const campaignFiring = useRef<Set<string>>(new Set());

  // El reproductor recibe la lista activa; si hay una "siguiente" elegida a
  // mano, tras la actual sigue esa pista (de esta u otra lista) y lo de debajo.
  const nextPickRef = useRef(nextPick);
  nextPickRef.current = nextPick;
  const virtMapRef = useRef<{ listId: string; row: number }[]>([]);
  const virtIdsRef = useRef<string[]>([]);
  // Intros: canciones desde el ultimo intro, plan por pista y ultimo audio usado.
  const introSinceRef = useRef(1000);
  const introPlanRef = useRef<Map<string, IntroOverlay>>(new Map());
  const lastIntroFileRef = useRef("");
  // Pisadores: se piden a la nube por adelantado para las próximas pistas.
  const pisadorSinceRef = useRef(1000);
  const pisadorPlanRef = useRef<Map<string, string>>(new Map());
  const pisadorCacheRef = useRef<Map<string, { audio?: PisadorAudio; error?: string; at?: number; pending?: boolean }>>(new Map());
  const pisadorErrRef = useRef<{ msg: string; at: number }>({ msg: "", at: 0 });
  const [pisadorTick, setPisadorTick] = useState(0);
  const lastStartedIdRef = useRef("");
  const pendingPlayRef = useRef<{ listId: string; row: number } | null>(null);
  const actionById = (id: string) => (settingsRef.current.actions ?? []).find((x) => x.id === id);
  const actsActive = useMemo(() => actsByRow(active?.trackIds ?? [], active?.acts, tracks), [active, tracks]);
  const pickList = nextPick ? playlists.find((p) => p.id === nextPick.listId) : undefined;
  const actsPick = useMemo(() => actsByRow(pickList?.trackIds ?? [], pickList?.acts, tracks), [pickList, tracks]);
  /** Acciones que esperan delante de la entrada `at` del motor, y cuándo se lanzan (segundo de la canción anterior) */
  const holdRef = useRef<{ at: number; acts: ListAct[]; exit: number } | null>(null);
  /** Se está en ellas: la música no sigue sola hasta que terminan */
  const heldRef = useRef<{ stopped: boolean; followed: boolean } | null>(null);
  /** Entrada que se ha mandado sonar a propósito: las acciones de hasta ahí no la frenan */
  const holdFloorRef = useRef(-1);
  const pushListRef = useRef<() => void>(() => undefined);
  pushListRef.current = () => {
    if (!active) return;
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const cur = playingRow;
    let entries = rows.map((r, row) => ({ listId: active.id, row, id: r.id }));
    if (nextPick && pickRows && cur >= 0 && nextPick.index < pickRows.length) {
      entries = entries.slice(0, cur + 1).concat(
        pickRows.slice(nextPick.index).map((r, k) => ({ listId: nextPick.listId, row: nextPick.index + k, id: r.id })),
      );
    }
    // Acciones en la lista. La que para la música o suena ella corta aquí lo que
    // ve el motor: al llegar se lanza y, cuando termina, sigue la lista.
    const from = Math.max(cur, holdFloorRef.current);
    const vecina = (i: number) => i > 0 && entries[i].listId === entries[i - 1].listId && entries[i].row === entries[i - 1].row + 1;
    const lista = (e: { listId: string }) => (e.listId === active.id ? actsActive : actsPick);
    let hold = entries.findIndex((e, i) => i > from && vecina(i) && !!lista(e).get(e.row)?.some((a) => holdsList(actionById(a.actionId))));
    const lastE = entries[entries.length - 1];
    const cola = lastE ? [...(lista(lastE).get(lastE.row + 1) ?? []), ...(loopWanted ? actsActive.get(0) ?? [] : [])] : [];
    const total = entries.length;
    if (hold < 0 && cola.length && cur >= 0 && from < total && holdFloorRef.current < total) hold = total;
    if (cur < 0) hold = -1;
    const antes = hold > 0 ? byId.get(entries[hold - 1].id) : undefined;
    holdRef.current = hold > 0 && antes
      ? {
          at: hold,
          acts: hold < total ? lista(entries[hold]).get(entries[hold].row) ?? [] : cola,
          exit: Math.max(0, pasoDe(antes, settingsRef.current.fadeSeconds) - Math.max(0, antes.trimStart || 0) - 0.4),
        }
      : null;
    if (hold > 0) entries = entries.slice(0, hold);
    if (playerRef.current) playerRef.current.loop = loopWantedRef.current && hold < 0;
    virtMapRef.current = entries.map(({ listId, row }) => ({ listId, row }));
    // Intros: se reparten por adelantado; la pista que ya suena conserva el suyo.
    const cfg = settingsRef.current.intros;
    const plan = new Map<string, IntroOverlay>();
    let since = introSinceRef.current;
    const ids = entries.map((e) => e.id);
    virtIdsRef.current = ids;
    const out = entries.flatMap((e, i) => {
      const t = byId.get(e.id);
      if (!t) return [];
      let ov: IntroOverlay | undefined;
      if (cur >= 0 && i <= cur) {
        ov = introPlanRef.current.get(e.id);
      } else {
        ov = cfg?.enabled ? pickIntro(t, cfg, since, tracks, lastIntroFileRef.current) : undefined;
        since = ov ? 0 : since + 1;
      }
      if (ov) plan.set(e.id, ov);
      return ov ? [{ ...t, introOverlay: ov }] : [t];
    });
    introPlanRef.current = plan;
    // Pisadores: uno cada N canciones, en la intro o en el paso desde la anterior.
    const pcfg = pisadoresDe(settingsRef.current.pisadores);
    const pplan = new Map<string, string>();
    if (pcfg.enabled && pcfg.items.length) {
      let psince = pisadorSinceRef.current;
      const now = Date.now();
      let eta = now + Math.max(0, posRef.current.total - posRef.current.cur) * 1000;
      const cache = pisadorCacheRef.current;
      for (let i = Math.max(0, cur + 1); i < out.length && i <= cur + 4; i++) {
        const t = out[i];
        const prev = i > 0 ? out[i - 1] : undefined;
        const slot: PisadorSlot | undefined = elegirSlot(t, prev, pcfg, psince, new Date(eta), !!t.introOverlay, settingsRef.current.fadeSeconds);
        const before = psince;
        if (slot) {
          pplan.set(t.id, slot.key);
          psince = 0;
          // Solo se pide para las dos siguientes (el resto puede cambiar).
          let c = cache.get(slot.key);
          // Un fallo se reintenta a los 2 minutos (red, clave recién puesta…).
          if (c?.error && now - (c.at ?? 0) > 120_000 && i <= cur + 2) {
            cache.delete(slot.key);
            c = undefined;
          }
          if (!c && i <= cur + 2) {
            cache.set(slot.key, { pending: true });
            const req = peticion(slot, pcfg, new Date(eta));
            pisadorGenerar(req)
              .then((audio) => cache.set(slot.key, { audio }))
              .catch((e) => {
                const msg = String(e);
                cache.set(slot.key, { error: msg, at: Date.now() });
                console.warn("Pisador:", msg);
                const last = pisadorErrRef.current;
                if (last.msg !== msg || now - last.at > 10 * 60_000) {
                  pisadorErrRef.current = { msg, at: Date.now() };
                  showToast(`Pisador: ${msg}`);
                }
              })
              .finally(() => {
                while (cache.size > 40) cache.delete(cache.keys().next().value as string);
                setPisadorTick((n) => n + 1);
              });
          }
          const audio = c?.audio;
          const ov = audio ? overlayDe(slot, audio, pcfg) : undefined;
          if (ov) {
            const hostIdx = slot.momento === "intro" ? i : i - 1;
            out[hostIdx] = slot.momento === "intro" ? { ...out[hostIdx], introOverlay: ov } : { ...out[hostIdx], outroOverlay: ov };
          } else if (c && !c.pending) {
            // Falló o no cupo: esta canción cuenta como una sin pisador.
            pplan.delete(t.id);
            psince = before + 1;
          }
        } else {
          psince += 1;
        }
        eta += Math.max(0, pasoDe(t, settingsRef.current.fadeSeconds) - Math.max(0, t.trimStart || 0)) * 1000;
      }
    }
    // La que ya suena (y su anterior) conservan lo planificado.
    for (const [id, key] of pisadorPlanRef.current) if (!pplan.has(id) && ids.slice(0, cur + 1).includes(id)) pplan.set(id, key);
    pisadorPlanRef.current = pplan;
    playerRef.current?.setPlaylist(out);
    const pending = pendingPlayRef.current;
    if (pending) {
      const idx = entries.findIndex((e) => e.listId === pending.listId && e.row === pending.row);
      if (idx >= 0) {
        pendingPlayRef.current = null;
        playRowRef.current(idx);
      }
    }
  };
  useEffect(() => {
    pushListRef.current();
  }, [active, rows, tracks, nextPick, pickRows, playingRow, settings.intros, settings.pisadores, settings.fadeSeconds, settings.actions, loopWanted, native, pisadorTick]);

  // Indice del reproductor -> lista y fila. Al llegar a una siguiente de otra
  // lista, esa lista pasa a ser la activa.
  const onPlayerIndexRef = useRef<(i: number) => void>(() => undefined);
  onPlayerIndexRef.current = (i: number) => {
    const m = i >= 0 ? virtMapRef.current[i] : undefined;
    if (!m) {
      if (!heldRef.current) setPlayingRow(-1);
      return;
    }
    const seguida = m.listId === activeIdRef.current && m.row === playingRowRef.current + 1 && holdFloorRef.current !== i;
    if (m.listId !== activeIdRef.current) setActiveId(m.listId);
    const startedId = virtIdsRef.current[i] ?? "";
    let anota = false;
    // (el motor repite su índice al recibir la lista: eso no es que haya entrado)
    if (holdFloorRef.current === i || (startedId && startedId !== lastStartedIdRef.current)) holdFloorRef.current = -1;
    if (startedId && startedId !== lastStartedIdRef.current) {
      heldRef.current = null;
      // Acciones sin audio: a la vez que entra la canción que las sigue.
      if (seguida) void runListActs(actsActive.get(m.row) ?? []);
      lastStartedIdRef.current = startedId;
      // Al continuar donde se quedó no es una emisión nueva.
      if (restoringRef.current) restoringRef.current = false;
      else anota = true;
      if (pisadorPlanRef.current.has(startedId)) pisadorSinceRef.current = 0;
      else pisadorSinceRef.current += 1;
      const ov = introPlanRef.current.get(startedId);
      if (ov) {
        introSinceRef.current = 0;
        lastIntroFileRef.current = ov.file;
      } else {
        introSinceRef.current += 1;
      }
    }
    setPlayingRow(m.row);
    if (anota) window.setTimeout(() => anotaEmitidaRef.current(startedId), 0);
    const pick = nextPickRef.current;
    if (pick && pick.listId === m.listId && pick.index === m.row) setNextPick(null);
  };

  // Persistir la carga inicial de ajustes en el motor
  useEffect(() => {
    const p = playerRef.current;
    if (p) {
      p.fadeSeconds = settings.fadeSeconds;
      p.fadeInNext = settings.fadeInNext === true;
      p.loop = loopWantedRef.current && !holdRef.current;
      p.silenceSkip = settings.silenceDetection;
      p.silenceThresholdDb = settings.silenceThresholdDb ?? -55;
      p.setVolume(settings.masterVolume);
      // Con el motor nativo, la consola web (micros, cue) sigue el mismo volumen.
      if (p instanceof NativePlayer) mixerRef.current?.setMasterVolume(settings.masterVolume);
    }
  }, [
    settings.fadeSeconds,
    settings.fadeInNext,
    settings.masterVolume,
    settings.silenceDetection,
    settings.silenceThresholdDb,
  ]);

  // Escucha propia del mando táctil: solo con la ventana abierta y por otra tarjeta que la de Studio.
  const touchDev = settings.touch?.open && settings.mobile?.enabled ? settings.touch.pflDeviceId ?? "" : "";
  const touchOwnPfl = touchDev && touchDev !== settings.pflDeviceId ? touchDev : "";
  // La consola se reconfigura en caliente.
  useEffect(() => {
    const p = playerRef.current;
    if (p instanceof NativePlayer) {
      mixerRef.current?.apply(webMixerSlice(settings));
      p.applyMixer({ ...settings, pflTouchDeviceId: touchOwnPfl });
    } else {
      mixerRef.current?.apply(settings);
    }
  }, [settings.mixerChannels, settings.mixerBuses, settings.monitorBusId, settings.pflDeviceId, settings.pflMaster, touchOwnPfl, native]);

  // Llamadas al aire de NGRADIO: conexion con el worker y entrada a la consola.
  useEffect(() => {
    if (!mixer) return;
    const calls = new StudioCalls(mixer);
    calls.onChange = setStudio;
    studioRef.current = calls;
    calls.configure(settingsRef.current.studioCalls);
    return () => {
      calls.dispose();
      studioRef.current = null;
      setStudio({ status: "off", error: "", calls: [] });
    };
  }, [mixer]);
  useEffect(() => {
    studioRef.current?.configure(settings.studioCalls);
  }, [settings.studioCalls.enabled, settings.studioCalls.serverUrl, settings.studioCalls.token]);
  // Confirmacion al cerrar la ventana, para no cortar la emision sin querer.
  const closeInfoRef = useRef({ playing: false, streaming: false, calls: 0 });
  closeInfoRef.current = {
    playing: playingRow >= 0 && !paused,
    streaming: !!streamStatus?.running,
    calls: studio.calls.length,
  };
  useEffect(() => {
    let off: (() => void) | null = null;
    let cancelled = false;
    void installQuitHandler((action) => {
      const verb = action === "reboot" ? "¿Reiniciar el equipo?" : action === "poweroff" ? "¿Apagar el equipo?" : "¿Cerrar OmniCaster?";
      const i = closeInfoRef.current;
      const extra = [
        i.calls > 0 ? "hay una llamada al aire" : "",
        i.streaming ? "se está emitiendo por streaming" : "",
        i.playing ? "está sonando la emisión" : "",
      ].filter(Boolean);
      return extra.length > 0
        ? `${verb} Ahora mismo ${extra.join(", ")} y se cortará.`
        : verb;
    }).then((fn) => {
      if (cancelled) fn();
      else off = fn;
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);
  const lastCallCount = useRef(0);
  useEffect(() => {
    if (studio.calls.length > lastCallCount.current) {
      showToast(`Llamada al aire: ${studio.calls[studio.calls.length - 1].name}`);
    } else if (studio.calls.length < lastCallCount.current && studio.calls.length === 0) {
      showToast("La llamada ha salido del aire");
    }
    lastCallCount.current = studio.calls.length;
  }, [studio.calls, showToast]);
  const muteCaller = useCallback((muted: boolean) => {
    setCallMuted(muted);
    studioRef.current?.setCallMuted(muted);
  }, []);

  // Continuar donde se quedo la ultima sesion: misma lista, misma pista y
  // misma posicion. Si la app se abrio con "reproducir automaticamente",
  // ademas sigue sonando; si no, queda pausada en ese punto.
  useEffect(() => {
    if (sessionRestoredRef.current) return;
    const session = sessionRef.current;
    if (!session || !session.trackId) return;
    const player = playerRef.current;
    if (!player) return;
    const index = rows.findIndex((row) => row.id === session.trackId);
    if (index < 0) return;
    sessionRestoredRef.current = true;
    restoringRef.current = true;
    // Si estaba sonando al cerrar, sigue sonando; si estaba en pausa, queda
    // preparada en ese punto (salvo que este activo "reproducir al iniciar").
    const wantPlay = settingsRef.current.stationMode !== "workstation" && (session.playing || settings.autoPlayOnStart);
    void (async () => {
      const on = player instanceof NativePlayer ? await player.running() : null;
      if (on && player instanceof NativePlayer) {
        // Panel recargado con la radio sonando: se sigue con lo que hay.
        if (virtIdsRef.current.includes(on.id) || rows.some((row) => row.id === on.id)) {
          setPaused(on.paused);
          pausedRef.current = on.paused;
          return;
        }
        player.dropRunning();
      }
      await player.restoreAt(index, session.positionSecs, wantPlay);
      // No arrancó aunque debía: que suene desde el principio de esa pista.
      if (wantPlay && !player.isPlaying) await playRowRef.current(index);
      setPaused(!player.isPlaying);
      pausedRef.current = !player.isPlaying;
    })()
      .catch((e) => {
        const msg = String(e instanceof Error ? e.message : e);
        void invoke("crash_note", { text: `No se pudo continuar donde se quedó: ${msg}` }).catch(() => undefined);
        showToast(`No se pudo continuar donde se quedó (${msg})${wantPlay ? ": empieza la lista" : ""}`);
        if (wantPlay) void playRowRef.current(index);
      });
  }, [rows, settings.autoPlayOnStart]);

  // Carga inicial de datos
  useEffect(() => {
    void (async () => {
      try {
        const [t, bs, ps, s, hist, session, engine] = await Promise.all([
          listTracks(),
          listBlocks(),
          listPlaylists(),
          getSettings(),
          listHistory().catch(() => [] as HistoryEntry[]),
          loadSession().catch(() => null),
          invoke<EngineSnapshot | null>("engine_snapshot").catch(() => null),
        ]);
        let loaded = migrateLegacyRtmp(s);
        // Primer arranque: el asistente pregunta qué es este equipo. Si ya se
        // usaba (biblioteca o listas), es un equipo que emite: sin preguntar.
        if (!loaded.stationMode) {
          const used = t.length > 0 || ps.some((p) => p.trackIds.length > 0);
          if (used) loaded = { ...loaded, stationMode: "broadcast" };
          else setShowWelcome(true);
        }
        // HABLAR se quedó activo (Studio se cerró hablando): se deja como estaba antes.
        // (si solo se ha recargado el panel, el locutor sigue hablando: no se toca)
        if (loaded.talkActive && !engine) loaded = talkRestored(loaded);
        setTracks(t);
        setBlocks(bs);
        setPlaylists(ps);
        setActiveId(ps[0]?.id ?? "");
        setSettings(loaded);
        if (loaded !== s) void saveSettings(loaded).catch(() => undefined);
        dataLoadedRef.current = true;
        setSettingsLoaded(true);
        // Cambios del maestro que llegaron mientras se cargaba: ahora.
        const early = pendingCloudRef.current;
        pendingCloudRef.current = [];
        if (early.length) window.setTimeout(() => void emitEvent("cloud://apply", early), 0);
        setHistory(hist);
        sessionRef.current = session;
        if (session?.playlistId && ps.some((pl) => pl.id === session.playlistId)) {
          setActiveId(session.playlistId);
        }
        void backfillCovers()
          .then((n) => {
            if (n > 0) void listTracks().then(setTracks).catch(() => undefined);
          })
          .catch(() => undefined)
          .finally(() => {
            // Calidad (Hz, bits, kbps) de las canciones que aun no la tienen.
            void backfillQuality()
              .then((n) => {
                if (n > 0) void listTracks().then(setTracks).catch(() => undefined);
              })
              .catch(() => undefined);
          });
      } catch (e) {
        showToast(`Error al cargar: ${String(e)}`);
      }
    })();
  }, [showToast]);

  const refreshTracksAndBlocks = useCallback(
    async () => {
      const [t, bs] = await Promise.all([listTracks(), listBlocks()]);
      // Sin prisa: lo que haga el operador mientras se repinta va por delante.
      startTransition(() => {
        setTracks(t);
        setBlocks(bs);
      });
    },
    [],
  );

  const openSettings = useCallback((tab?: SettingsTab) => {
    if (tab) setSettingsTab(tab);
    // Ajustes en su propia ventana; si no se puede abrir, como panel.
    void openToolWindow("settings", tab).then((ok) => {
      if (ok) return;
      setSettingsMounted(true);
      setSettingsOpen(true);
    });
  }, []);

  const openNormalizer = useCallback(() => {
    // La librería va en su propia ventana; si no se puede abrir, como panel.
    void openToolWindow("library").then((ok) => {
      if (ok) return;
      normalizerRef.current = true;
      setNormalizerMounted(true);
      setNormalizerOpen(true);
      if (!normStatus) void refreshTracksAndBlocks();
    });
  }, [normStatus, refreshTracksAndBlocks]);

  /** Pausar, reanudar o cancelar el análisis, esté en panel o en ventana. */
  const normControl = useCallback((what: "pause" | "resume" | "cancel") => {
    const api = normApiRef.current;
    if (api) api[what]();
    else void emitEvent("library://control", what);
  }, []);

  const hideNormalizer = useCallback(() => {
    normalizerRef.current = false;
    setNormalizerOpen(false);
    void refreshTracksAndBlocks();
  }, [refreshTracksAndBlocks]);

  // Guardar la sesion para poder continuar donde se quedo al reabrir.
  useEffect(() => {
    let last = "";
    let ultima = { id: "", pos: 0 };
    const save = () => {
      const index = playingRowRef.current;
      // Mientras arranca (aún no ha continuado ni suena nada) no se pisa la
      // sesión guardada: si se cierra en ese momento, se pierde dónde estaba.
      if (index < 0 && ((!sessionRestoredRef.current && !autoPlayStartedRef.current) || restoringRef.current)) return;
      const row = index >= 0 ? rowsRef.current[index] : null;
      if (row) ultima = { id: row.id, pos: posRef.current.cur };
      // Parado con el AutoDJ: se recuerda la última que sonó, no «nada» (al abrir se
      // empezaría la lista desde arriba, con lo ya emitido).
      const session: SessionState = {
        playlistId: activeIdRef.current,
        trackId: row || autopilotOnRef.current ? ultima.id : "",
        positionSecs: ultima.pos,
        playing: index >= 0 && !pausedStateRef.current,
        updatedAt: Date.now(),
      };
      const key = `${session.playlistId}|${session.trackId}|${Math.round(session.positionSecs)}|${session.playing}`;
      if (key === last) return;
      last = key;
      void saveSession(session).catch(() => undefined);
    };
    // En pausa no cambia nada: no se reescribe el archivo sin necesidad.
    const timer = window.setInterval(save, 3000);
    return () => {
      window.clearInterval(timer);
      save();
    };
  }, []);

  // Historial: cada pista que empieza se anota para las reglas de rotación
  // (al entrar en antena, no al cambiar de fila: al pasar a otra lista la fila
  // podía ser la misma y la canción no constaba como emitida).
  const anotaEmitidaRef = useRef<(id: string) => void>(() => undefined);
  anotaEmitidaRef.current = (id) => {
    quitaRepetidasRef.current(id);
    void reportStarted(id)
      .then(() => listHistory())
      .then((entries) => setHistory(entries))
      .catch(() => undefined);
  };
  /** Lo que el AutoDJ ha dejado en cada lista y aún no ha sonado */
  const autoEnRef = useRef<Record<string, string[]>>(null as unknown as Record<string, string[]>);
  if (!autoEnRef.current) autoEnRef.current = leeAutoEn();
  const guardaAutoEn = (listId: string, ids: string[]) => {
    autoEnRef.current = { ...autoEnRef.current, [listId]: ids };
    try {
      localStorage.setItem(AUTO_EN, JSON.stringify(autoEnRef.current));
    } catch {
      /* solo es una ayuda para después de reiniciar */
    }
  };
  /**
   * Suena una canción (puesta a mano, de otra lista, de una acción…): si el
   * AutoDJ la tenía esperando en alguna lista, se quita. Antes volvía a sonar
   * al retomar esa lista.
   */
  const quitaRepetidasRef = useRef<(id: string) => void>(() => undefined);
  quitaRepetidasRef.current = (id) => {
    const t = tracksRef.current.find((x) => x.id === id);
    if (!t || !inMusic(t.mediaType)) return;
    const clave = (x: Track) => `${x.title}|${x.artist}`.trim().toLowerCase();
    const misma = new Set(tracksRef.current.filter((x) => x.id === id || clave(x) === clave(t)).map((x) => x.id));
    for (const [listId, autos] of Object.entries(autoEnRef.current)) {
      const pl = playlistsRef.current.find((p) => p.id === listId);
      const fuera = new Set(autos.filter((x) => misma.has(x)));
      if (!fuera.size) continue;
      guardaAutoEn(listId, autos.filter((x) => !fuera.has(x)));
      if (!pl || pl.loop) continue;
      const enAntena = listId === activeIdRef.current && playingRowRef.current >= 0;
      void mutateById(listId, (ids) => {
        const desde = enAntena ? rowToPos(ids, tracksRef.current, playingRowRef.current) : -1;
        return ids.filter((x, i) => i <= desde || !fuera.has(x) || (enAntena && x === id));
      });
    }
  };

  // Arrastrar archivos desde el escritorio
  const mutateViewRef = useRef<((fn: (ids: string[]) => string[]) => Promise<void>) | null>(null);
  const doImport = useCallback(
    async (paths: string[], library: "a" | "b" = "a", blockId?: string | null, playlistAt?: number, inPlace = false) => {
      const targetBlock =
        blockId && blocksRef.current.some((block) => block.id === blockId) ? blockId : null;
      let ok = paths.filter(extOk);
      if (ok.length === 0) {
        showToast("Formato no reconocido. Usa audio (mp3, wav, flac, m4a…) o vídeo (mp4, m4v, mov, avi, mkv…)");
        return;
      }
      setImporting(true);
      try {
        // Los videos que el reproductor no abre (avi, wmv, mkv…) se pasan a MP4.
        const toConvert = ok.filter(needsVideoConversion);
        // Los convertidos viven en una carpeta temporal: esos siempre se copian.
        let converted: string[] = [];
        if (toConvert.length > 0) {
          showToast(`Convirtiendo ${toConvert.length === 1 ? "1 vídeo" : `${toConvert.length} vídeos`} a MP4…`);
          const off = listen<{ index: number; total: number; name: string; fraction: number }>("video://convert", (e) => {
            const p = e.payload;
            showToast(`Convirtiendo vídeo ${p.index + 1}/${p.total}: ${p.name} ${Math.round(p.fraction * 100)}%`);
          });
          try {
            const res = await convertVideos(toConvert);
            const failed = res.filter((r) => !r.output);
            ok = ok.filter((p) => !needsVideoConversion(p));
            converted = res.flatMap((r) => (r.output ? [r.output] : []));
            if (!inPlace) {
              ok = ok.concat(converted);
              converted = [];
            }
            if (failed.length > 0) showToast(`No se pudo convertir ${failed[0].source.split(/[\\/]/).pop()}: ${failed[0].error ?? ""}`);
          } finally {
            void off.then((f) => f());
          }
        }
        if (ok.length === 0 && converted.length === 0) return;
        // Lo que ya estaba en el catalogo no se copia otra vez; si se suelta
        // sobre una lista, todo queda asignado a esa lista. Desde el Explorador
        // se catalogan en su sitio (sin copiarlos).
        const res =
          converted.length > 0
            ? await (async () => {
                const a = ok.length > 0 ? await importFilesDedup(ok, library, targetBlock, true) : { added: 0, existing: 0, ids: [] as string[] };
                const b = await importFilesDedup(converted, library, targetBlock, false);
                return { added: a.added + b.added, existing: a.existing + b.existing, ids: [...a.ids, ...b.ids] };
              })()
            : await importFilesDedup(ok, library, targetBlock, inPlace);
        setTracks(await listTracks());
        const blockName = targetBlock
          ? blocksRef.current.find((block) => block.id === targetBlock)?.name ?? ""
          : "";
        // Soltadas sobre la lista de emision: entran en ese punto (sin repetir).
        if (playlistAt !== undefined && res.ids.length > 0) {
          await mutateViewRef.current?.((cur) => {
            const fresh = res.ids.filter((id, i) => !cur.includes(id) && res.ids.indexOf(id) === i);
            const copy = [...cur];
            copy.splice(Math.max(0, Math.min(copy.length, playlistAt)), 0, ...fresh);
            return copy;
          });
        }
        const where = blockName
          ? ` en «${blockName}»`
          : playlistAt !== undefined
            ? " y añadidas a la lista"
            : "";
        const parts: string[] = [];
        if (res.added) parts.push(res.added === 1 ? "1 canción nueva" : `${res.added} canciones nuevas`);
        if (res.existing) parts.push(res.existing === 1 ? "1 que ya estaba" : `${res.existing} que ya estaban`);
        showToast(`${parts.join(" y ") || "Nada que importar"}${where}`);
      } catch (e) {
        showToast(`No se pudieron importar: ${String(e)}`);
      } finally {
        setImporting(false);
      }
    },
    [showToast],
  );

  // Destino de los archivos que se arrastran desde el Explorador: solo se
  // ilumina la zona donde caeran (una lista, la biblioteca o la lista).
  type FileTarget =
    | { kind: "block"; id: string; el: HTMLElement }
    | { kind: "library"; el: HTMLElement }
    | { kind: "playlist"; at: number; el: HTMLElement; after: boolean }
    | null;
  const fileOverRef = useRef<HTMLElement | null>(null);
  const fileTargetAt = useCallback((position?: { x: number; y: number }): FileTarget => {
    if (!position) return null;
    const dpr = window.devicePixelRatio || 1;
    const x = position.x / dpr;
    const y = position.y / dpr;
    const hit = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!hit) return null;
    const block = hit.closest<HTMLElement>("[data-block-drop]");
    if (block?.dataset.blockDrop) return { kind: "block", id: block.dataset.blockDrop, el: block };
    const row = hit.closest<HTMLElement>("[data-drop-zone='playlist-row']");
    if (row) {
      const r = row.getBoundingClientRect();
      const after = y > r.top + r.height / 2;
      return { kind: "playlist", at: Number(row.dataset.index ?? 0) + (after ? 1 : 0), el: row, after };
    }
    const end = hit.closest<HTMLElement>("[data-drop-zone='playlist-end']");
    if (end) return { kind: "playlist", at: Number.MAX_SAFE_INTEGER, el: end, after: false };
    const lib = hit.closest<HTMLElement>("[data-file-drop='library']");
    if (lib) return { kind: "library", el: lib };
    return null;
  }, []);
  const markFileTarget = useCallback((t: FileTarget) => {
    const prev = fileOverRef.current;
    if (prev && prev !== t?.el) prev.classList.remove("file-over", "dnd-over", "dnd-over-after");
    fileOverRef.current = t?.el ?? null;
    if (t) {
      t.el.classList.add("file-over", "dnd-over");
      t.el.classList.toggle("dnd-over-after", t.kind === "playlist" && t.after);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onWindowFileDrop({
      onDrop: (paths, position) => {
        if (!alive) return;
        const t = fileTargetAt(position);
        markFileTarget(null);
        setDropHover(false);
        setDropBlockId("");
        if (normalizerRef.current) {
          const dpr = window.devicePixelRatio || 1;
          const cssX = position ? position.x / dpr : window.innerWidth / 2;
          void doImport(paths, cssX < window.innerWidth / 2 ? "a" : "b", t?.kind === "block" ? t.id : null);
        } else if (!t) {
          showToast("Suelta los archivos sobre la biblioteca, una lista o la lista de emisión");
        } else if (t.kind === "block") {
          void doImport(paths, "a", t.id);
        } else if (t.kind === "playlist") {
          void doImport(paths, "a", null, t.at);
        } else {
          void doImport(paths);
        }
      },
      onEnter: (position) => {
        setDropHover(true);
        markFileTarget(fileTargetAt(position));
      },
      onOver: (position) => markFileTarget(fileTargetAt(position)),
      onLeave: () => {
        setDropHover(false);
        setDropBlockId("");
        markFileTarget(null);
      },
    }).then((u) => {
      unlisten = u;
    });
    return () => {
      alive = false;
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickFiles = useCallback(async () => {
    const paths = await pickAudioFiles();
    if (paths && paths.length > 0) await doImport(paths);
  }, [doImport]);


  const removeTrack = useCallback(
    async (t: Track) => {
      try {
        await deleteTrack(t.id);
        setTracks((prev) => prev.filter((x) => x.id !== t.id));
        setBlocks(await listBlocks());
        showToast(`«${t.title}» eliminada de la biblioteca`);
      } catch (e) {
        showToast(`No se pudo eliminar: ${String(e)}`);
      }
    },
    [showToast],
  );

  const handleDeleteTrack = useCallback(
    (track: Track) => void removeTrack(track),
    [removeTrack],
  );
  const assignTrackBlock = useCallback(
    async (trackId: string, blockId: string) => {
      const track = tracksRef.current.find((item) => item.id === trackId);
      if (!track) return;
      if (track.blocks.includes(blockId)) return;
      try {
        await setTrackBlocks(trackId, [...track.blocks, blockId]);
        setTracks((prev) =>
          prev.map((item) =>
            item.id === trackId ? { ...item, blocks: [...item.blocks, blockId] } : item,
          ),
        );
        const name = blocksRef.current.find((block) => block.id === blockId)?.name ?? "lista";
        showToast(`«${track.title}» añadida a ${name}`);
      } catch (error) {
        showToast(`No se pudo asignar a la lista: ${String(error)}`);
      }
    },
    [showToast],
  );
  const handleEditCuts = useCallback((track: Track) => setCutsTrackId(track.id), []);
  const handlePendingEditDone = useCallback(() => setPendingEdit(null), []);


  // ---- listas ----
  const handleCreateBlock = useCallback(
    async (name: string) => {
      const b = await createBlock(name);
      setBlocks((prev) => [...prev, b]);
      showToast(`Lista «${b.name}» creada`);
    },
    [showToast],
  );

  const handleRenameBlock = useCallback(async (id: string, name: string) => {
    await renameBlock(id, name);
    setBlocks(await listBlocks());
  }, []);

  const handleDeleteBlock = useCallback(
    async (id: string) => {
      await deleteBlock(id);
      setBlocks(await listBlocks());
      setTracks(await listTracks());
      setSettings((prev) => {
        const nextS = { ...prev, autoBlocks: prev.autoBlocks.filter((x) => x !== id) };
        void saveSettings(nextS).catch(() => undefined);
        return nextS;
      });
      showToast("Lista eliminada");
    },
    [showToast],
  );

  const toggleAutoBlock = useCallback(
    (blockId: string) => {
      setSettings((prev) => {
        const has = prev.autoBlocks.includes(blockId);
        const nextS = {
          ...prev,
          autoBlocks: has ? prev.autoBlocks.filter((x) => x !== blockId) : [...prev.autoBlocks, blockId],
        };
        void saveSettings(nextS).catch(() => undefined);
        return nextS;
      });
    },
    [],
  );

  // ---- lista en pantalla (puede no ser la que suena) ----
  const playlistsRef = useRef(playlists);
  playlistsRef.current = playlists;
  const viewRowsRef = useRef(viewRows);
  viewRowsRef.current = viewRows;
  const viewIdRef = useRef("");
  viewIdRef.current = view?.id ?? "";

  const mutateById = useCallback(
    async (
      listId: string,
      fn: (ids: string[]) => string[],
      overrides?: (id: string, index: number) => StreamMeta | null,
      slotOverrides?: (id: string, index: number) => string | null | undefined,
      extra?: Partial<Playlist>,
    ) => {
      const pl = playlistsRef.current.find((p) => p.id === listId);
      if (!pl) return;
      const ids = fn(pl.trackIds);
      const updated: Playlist = {
        ...pl,
        ...extra,
        trackIds: ids,
        meta: alignPlaylistMeta(pl.trackIds, pl.meta, ids, overrides),
        slots: alignSlots(pl.trackIds, pl.slots, ids, slotOverrides),
        acts:
          extra?.acts ??
          alignActs(
            pl.trackIds,
            pl.acts,
            ids,
            // En bucle lo ya emitido vuelve a sonar: sus acciones se quedan.
            listId === activeIdRef.current && playingRowRef.current >= 0 && !pl.loop ? rowToPos(pl.trackIds, tracksRef.current, playingRowRef.current) : -1,
          ),
      };
      // La referencia se actualiza ya: dos cambios seguidos (ordenar mientras
      // el AutoDJ añade) parten cada uno del anterior y no se pisan.
      playlistsRef.current = playlistsRef.current.map((p) => (p.id === updated.id ? updated : p));
      setPlaylists((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      // La que suena sigue marcada en su sitio nuevo sin esperar al reproductor
      // (si no, durante un instante la lista y el AutoDJ ven la fila equivocada).
      if (listId === activeIdRef.current && playingRowRef.current >= 0) {
        // playingRow es número de fila (no posición en la lista guardada).
        const byId = new Map(tracksRef.current.map((t) => [t.id, t]));
        const oldPos = rowToPos(pl.trackIds, byId, playingRowRef.current);
        const playingId = pl.trackIds[oldPos];
        const newPos = playingId ? nearestIndex(ids, playingId, oldPos) : -1;
        const now = newPos >= 0 ? posToRow(ids, byId, newPos) : -1;
        if (now >= 0 && now !== playingRowRef.current) {
          playingRowRef.current = now;
          setPlayingRow(now);
        }
      }
      // Si la siguiente elegida esta en esta lista, su posicion puede cambiar.
      const pick = nextPickRef.current;
      if (pick && pick.listId === listId) {
        const id = rowsOf(pl, tracksRef.current)[pick.index]?.id;
        const idx = id ? nearestIndex(rowsOf(updated, tracksRef.current).map((r) => r.id), id, pick.index) : -1;
        setNextPick(idx >= 0 ? { listId, index: idx } : null);
      }
      try {
        await savePlaylist(updated);
      } catch (e) {
        showToast(`No se pudo guardar la lista: ${String(e)}`);
      }
    },
    [showToast],
  );
  const mutateView = useCallback(
    (fn: (ids: string[]) => string[]) => mutateById(viewIdRef.current, fn),
    [mutateById],
  );
  // Editar la lista activa (la que suena)
  const mutateList = useCallback(
    (
      fn: (ids: string[]) => string[],
      overrides?: (id: string, index: number) => StreamMeta | null,
      slotOverrides?: (id: string, index: number) => string | null | undefined,
    ) => mutateById(activeIdRef.current, fn, overrides, slotOverrides),
    [mutateById],
  );
  const mutateListRef = useRef(mutateList);
  mutateListRef.current = mutateList;

  /**
   * Mete `add` en la posicion `at` sin duplicados: si una ya estaba (y no es
   * la que suena) se mueve; la que suena se queda donde esta.
   */
  const placeIds = (cur: string[], add: string[], at: number, listId: string): string[] => {
    const playingId =
      listId === activeIdRef.current && playingRowRef.current >= 0
        ? cur[rowToPos(cur, tracksRef.current, playingRowRef.current)]
        : undefined;
    const moving = new Set(add.filter((id) => id !== playingId));
    let to = Math.max(0, Math.min(cur.length, at));
    const kept: string[] = [];
    cur.forEach((id, k) => {
      if (moving.has(id)) {
        if (k < to) to -= 1;
      } else kept.push(id);
    });
    const unique = [...moving];
    kept.splice(Math.max(0, Math.min(kept.length, to)), 0, ...unique);
    return kept;
  };
  mutateViewRef.current = mutateView;

  /** Emitir desde una fila de la lista en pantalla (si es otra, pasa a ser la activa). */
  const playViewRow = useCallback((i: number) => {
    const listId = viewIdRef.current;
    if (!listId) return;
    if (listId === activeIdRef.current && !nextPickRef.current) {
      playRowRef.current(i);
      return;
    }
    pendingPlayRef.current = { listId, row: i };
    setNextPick(null);
    if (listId !== activeIdRef.current) {
      setPlayingRow(-1);
      setActiveId(listId);
    }
  }, []);

  /** Clic derecho -> "Siguiente": esta fila suena despues de la actual. */
  const setNextRow = useCallback((i: number) => {
    const listId = viewIdRef.current;
    if (!listId) return;
    if (listId === activeIdRef.current && i === playingRowRef.current + 1) {
      setNextPick(null); // ya era la siguiente natural
      return;
    }
    setNextPick({ listId, index: i });
  }, []);

  /** Rellena la lista en pantalla con el AutoDJ (sin tocar la que suena). */
  const generateView = useCallback(async () => {
    const listId = viewIdRef.current;
    const pl = playlistsRef.current.find((p) => p.id === listId);
    if (!pl) return;
    const scope = autoScopeRef.current;
    try {
      const picked = await autoPick(
        viewRowsRef.current.map((r) => r.id),
        Math.max(10, settingsRef.current.autopilotFillTo || 15),
        scope?.kind,
        scope?.id,
      );
      if (picked.length === 0) {
        showToast("El AutoDJ no encontró canciones para esta lista");
        return;
      }
      await mutateById(listId, (ids) => [...ids, ...picked]);
      showToast(`${picked.length} canciones añadidas a «${pl.name}»`);
    } catch (e) {
      showToast(`No se pudo generar la lista: ${String(e)}`);
    }
  }, [mutateById, showToast]);

  const addTrack = useCallback(
    (t: Track) => {
      void mutateView((ids) => [...ids, t.id]);
    },
    [mutateView],
  );

  const dropTrackAt = useCallback(
    (trackId: string, at: number) => {
      const listId = viewIdRef.current;
      // `at` es número de fila: se pasa a posición en la lista guardada.
      void mutateView((ids) => placeIds(ids, [trackId], rowToPos(ids, tracksRef.current, at), listId));
    },
    [mutateView],
  );

  /** Suelta una lista entero en la lista: sus canciones (las que no estan ya). */
  /** Una canción al azar de una lista para un hueco de rotación (con las reglas del AutoDJ). */
  const pickForSlot = useCallback(async (blockId: string, others: string[]): Promise<string | null> => {
    try {
      const [id] = await autoPick(others, 1, "block", blockId);
      // Si la lista ya está entera en la playlist, el AutoDJ caería a toda la biblioteca: no vale.
      if (id && tracksRef.current.find((t) => t.id === id)?.blocks.includes(blockId)) return id;
    } catch {
      /* sin motor de selección: al azar */
    }
    const pool = tracksRef.current.filter((t) => t.blocks.includes(blockId) && !t.disabled && !t.missing);
    const fresh = pool.filter((t) => !others.includes(t.id));
    const from = fresh.length ? fresh : pool;
    return from.length ? from[Math.floor(Math.random() * from.length)].id : null;
  }, []);

  // Rotación con bucle: el hueco que acaba de sonar elige ya otra canción
  // para la próxima vuelta (con las reglas del AutoDJ).
  const prevPlayRowRef = useRef(-1);
  useEffect(() => {
    const prev = prevPlayRowRef.current;
    prevPlayRowRef.current = playingRow;
    if (prev < 0 || prev === playingRow) return;
    const pl = playlistsRef.current.find((p) => p.id === activeIdRef.current);
    if (!pl?.loop || !pl.slots?.some(Boolean) || autopilotOnRef.current) return;
    const row = rowsOf(pl, tracksRef.current)[prev];
    if (!row || row.pos === undefined) return;
    // Cuñas y eventos insertados: en bucle no se quedan para la próxima vuelta.
    if (pl.slots[row.pos] === TEMP_SLOT) {
      const at = row.pos;
      const gone = row.id;
      void mutateById(pl.id, (cur) => (cur[at] === gone ? cur.filter((_, i) => i !== at) : cur));
      return;
    }
    if (!row.slot) return;
    const pos = row.pos;
    const blockId = row.slot;
    const oldId = row.id;
    void pickForSlot(blockId, pl.trackIds.filter((_, i) => i !== pos)).then((id) => {
      if (!id || id === oldId) return;
      void mutateById(
        pl.id,
        (cur) => (cur[pos] === oldId ? cur.map((x, i) => (i === pos ? id : x)) : cur),
        undefined,
        (_x, i) => (i === pos ? blockId : undefined),
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playingRow]);

  /** Suelta una lista como hueco de rotación: suena una canción suya al azar. */
  const insertSlot = useCallback(
    async (blockId: string, at: number) => {
      const listId = viewIdRef.current;
      const pl = playlistsRef.current.find((p) => p.id === listId);
      if (!pl) return;
      const name = blocksRef.current.find((b) => b.id === blockId)?.name ?? "lista";
      const id = await pickForSlot(blockId, pl.trackIds);
      if (!id) {
        showToast(`«${name}» no tiene canciones que se puedan emitir`);
        return;
      }
      // `at` es una fila; en la lista puede haber pistas ocultas (desactivadas).
      const rows = rowsOf(pl, tracksRef.current);
      const pos = at >= rows.length ? pl.trackIds.length : rows[at]?.pos ?? pl.trackIds.length;
      await mutateById(
        listId,
        (cur) => [...cur.slice(0, pos), id, ...cur.slice(pos)],
        undefined,
        (_id, index) => (index === pos ? blockId : undefined),
      );
      showToast(`Rotación de «${name}»: sonará una canción suya al azar`);
    },
    [mutateById, pickForSlot, showToast],
  );

  const dropBlockAt = useCallback(
    (blockId: string, at: number, copy = false) => {
      // Sin Ctrl/Alt: hueco de rotación (una al azar, como en SAM). Con Ctrl/Alt: todas sus canciones.
      if (!copy) {
        void insertSlot(blockId, at);
        return;
      }
      const ids = tracksRef.current.filter((t) => t.blocks.includes(blockId) && !t.missing && !t.disabled).map((t) => t.id);
      if (ids.length === 0) {
        showToast("Esa lista no tiene canciones");
        return;
      }
      let added = 0;
      const listId = viewIdRef.current;
      void mutateView((cur) => {
        added = ids.filter((id) => !cur.includes(id)).length;
        return placeIds(cur, ids, at, listId);
      }).then(() => {
        const name = blocksRef.current.find((b) => b.id === blockId)?.name ?? "lista";
        showToast(added ? `${added} canciones de «${name}» añadidas a la lista` : `Canciones de «${name}» colocadas en la lista`);
      });
    },
    [mutateView, showToast, insertSlot],
  );

  /** Cue de una pista de la lista por la salida de monitorizacion. */
  const previewRow = useCallback(
    (index: number) => {
      const row = viewRowsRef.current[index];
      if (!row) return;
      const track = tracksRef.current.find((t) => t.id === row.id);
      if (track) startPreview(track);
    },
    [startPreview],
  );

  const editRowCuts = useCallback(
    (index: number) => {
      const row = viewRowsRef.current[index];
      if (!row) return;
      setCutsTrackId(row.id);
    },
    [],
  );

  const editRowMeta = useCallback(
    (index: number) => {
      const row = viewRowsRef.current[index];
      if (!row) return;
      setPendingEdit({ id: row.id, n: Date.now(), ids: viewRowsRef.current.map((r) => r.id) });
    },
    [],
  );

  /** Quita o pone una pista en un lista. */
  const toggleRowBlock = useCallback(
    async (trackId: string, blockId: string) => {
      const track = tracksRef.current.find((t) => t.id === trackId);
      if (!track) return;
      const next = track.blocks.includes(blockId)
        ? track.blocks.filter((b) => b !== blockId)
        : [...track.blocks, blockId];
      try {
        await setTrackBlocks(trackId, next);
        // Se refleja al momento; la recarga completa (recuentos de las listas)
        // va detrás sin hacer esperar.
        const upd = (ts: Track[]) => ts.map((t) => (t.id === trackId ? { ...t, blocks: next } : t));
        tracksRef.current = upd(tracksRef.current);
        setTracks(upd);
        void refreshTracksAndBlocks();
      } catch (e) {
        showToast(`No se pudo cambiar la lista: ${String(e)}`);
      }
    },
    [refreshTracksAndBlocks, showToast],
  );

  // Quitar la que esta sonando: sigue sonando hasta el final, la siguiente
  // ya esta preparada y la fila desaparece en cuanto entra la siguiente.
  const [removeAfter, setRemoveAfter] = useState<{ listId: string; trackId: string } | null>(null);
  useEffect(() => applyAppearance(settings), [settings.uiScale, settings.uiContrast, settings.uiTheme]);

  // ---- Asistente de canciones (IA)
  const aiContext = (): AiDjContext => {
    const known = new Map(tracksRef.current.map((t) => [t.id, t]));
    const label = (id: string | undefined) => {
      const t = id ? known.get(id) : undefined;
      return t ? `${t.title} — ${t.artist}` : "";
    };
    const since = Date.now() / 1000 - 3 * 3600;
    const recent = historyRef.current.filter((h) => h.playedAt >= since).map((h) => h.trackId);
    if (workstation) {
      const l = cloudNode.live;
      if (!l) return { nowPlaying: "", upcoming: [], recentIds: recent };
      const up = l.ids.slice(Math.max(0, l.row + 1), l.row + 6);
      return { nowPlaying: label(l.ids[l.row]), upcoming: up.map(label).filter(Boolean), recentIds: [...recent, ...l.ids.slice(Math.max(0, l.row - 20), l.row + 15)] };
    }
    const r = rowsRef.current;
    const at = playingRowRef.current;
    const up = r.slice(Math.max(0, at + 1), at + 6);
    return {
      nowPlaying: at >= 0 && r[at] ? `${r[at].title} — ${r[at].artist}` : "",
      upcoming: up.map((x) => `${x.title} — ${x.artist}`),
      recentIds: [...recent, ...r.slice(Math.max(0, at - 20), at + 15).map((x) => x.id)],
    };
  };
  const aiInsert = async (id: string, where: "next" | "end") => {
    if (workstation) {
      const l = cloudNode.live;
      if (!l) throw new Error("No llega el estado del estudio (¿está conectado a la nube?)");
      await cloudNode.remote({ cmd: "liveInsert", id, at: where === "next" && l.row >= 0 ? l.row + 1 : l.ids.length });
      return;
    }
    if (!tracksRef.current.some((t) => t.id === id)) throw new Error("Esa canción ya no está en la biblioteca");
    await mutateList((ids) => {
      const known = new Map(tracksRef.current.map((t) => [t.id, t]));
      const vis: number[] = [];
      ids.forEach((x, k) => {
        const t = known.get(x);
        if (t && !t.disabled) vis.push(k);
      });
      const row = playingRowRef.current;
      const at = where === "next" && row >= 0 ? (vis[row + 1] ?? ids.length) : ids.length;
      return placeIds(ids, [id], at, activeIdRef.current);
    });
  };
  // Sugerencias en la playlist, según lo que se habla en el directo.
  const sug = useSuggest({
    live: !!settings.liveMode && !workstation,
    auto: !settings.ai?.suggestOff,
    talking: !!settings.talkActive,
    // Los subtítulos los hace la web de la emisora (la misma de Llamadas y Chat).
    ccUrl: () => settingsRef.current.studioCalls.serverUrl.trim() || (/ngradio/i.test(settingsRef.current.radioName ?? "") ? "https://ngradio.es" : ""),
    recent: () => aiContext().recentIds,
  });
  const sugView: SuggestView = useMemo(() => {
    const known = new Map(tracks.map((t) => [t.id, t]));
    // Lo que ya se ha puesto en la lista a mano deja de ser una sugerencia
    const puestas = new Set(rows.slice(Math.max(0, playingRow)).map((r) => r.id));
    return {
      open: sug.open,
      busy: sug.busy,
      auto: !settings.ai?.suggestOff,
      note: sug.note,
      cueId: preview?.playing ? preview.track.id : "",
      cards: sug.picks
        .filter((p) => known.has(p.id) && !puestas.has(p.id))
        .slice(0, SHOWN)
        .map((p) => ({ id: p.id, title: p.title, artist: p.artist, cover: known.get(p.id)?.cover ?? "", durationSecs: p.durationSecs, reason: p.reason })),
    };
  }, [sug.open, sug.busy, sug.note, sug.picks, tracks, rows, playingRow, settings.ai?.suggestOff, preview?.playing, preview?.track.id]);
  const onSuggest: SuggestActions = {
    ask: () => void sug.look(true),
    close: () => sug.setOpen(false),
    auto: (on) => updateSettings({ ...settingsRef.current, ai: { ...(settingsRef.current.ai ?? DEFAULT_SETTINGS.ai), suggestOff: !on } }),
    cue: (id) => {
      if (previewRef.current?.track.id === id) return togglePreview();
      const t = tracksRef.current.find((x) => x.id === id);
      if (t) startPreview(t);
    },
    next: (id) => {
      const t = tracksRef.current.find((x) => x.id === id);
      void aiInsert(id, "next")
        .then(() => {
          if (previewRef.current?.track.id === id && previewRef.current.playing) togglePreview();
          sug.drop(id);
          showToast(`«${t?.title ?? ""}» suena a continuación`);
        })
        .catch((e) => showToast(e instanceof Error ? e.message : String(e)));
    },
    drop: (id) => {
      if (previewRef.current?.track.id === id && previewRef.current.playing) togglePreview();
      sug.drop(id);
    },
  };
  // Escucha del directo: encendida mientras el directo está activo (si se quiere).
  const aiOn = !!settings.ai?.enabled;
  const listenOn = aiOn && !!settings.ai?.listenLive && !!settings.liveMode && !workstation;
  const listenWasOn = useRef(false);
  useEffect(() => {
    void aiListenSet(listenOn).catch(() => undefined);
    if (listenWasOn.current && !listenOn && settings.ai?.listenLive && !settings.liveMode) {
      // Termina el directo: si se ha oído algo, el asistente propone según lo hablado.
      window.setTimeout(() => {
        void aiListenStatus()
          .then((s) => {
            if (s.text.trim()) {
              setAiAutoAsk("");
              setShowAiDj(true);
            }
          })
          .catch(() => undefined);
      }, 1500);
    }
    listenWasOn.current = listenOn;
  }, [listenOn]);

  const removeRow = useCallback(
    (i: number) => {
      const listId = viewIdRef.current;
      if (listId === activeIdRef.current && i === playingRowRef.current) {
        const id = viewRowsRef.current[i]?.id;
        if (id) {
          setRemoveAfter({ listId, trackId: id });
          showToast("Se quitará de la lista cuando termine de sonar");
        }
        return;
      }
      void mutateView((ids) => {
        const k = rowToPos(ids, tracksRef.current, i);
        return ids.filter((_, idx) => idx !== k);
      });
    },
    [mutateView, showToast],
  );
  // Solo se guardan las N últimas emitidas en la lista que suena.
  useEffect(() => {
    const keep = settings.keepPlayed ?? 0;
    if (keep <= 0 || workstation || !dataLoadedRef.current || !active || playingRow < 0) return;
    // En bucle la lista entera vuelve a sonar: no se recorta lo emitido.
    if (loopWantedRef.current) return;
    if (playingRow <= keep) return;
    const listId = active.id;
    const currentId = rows[playingRow]?.id;
    const t = window.setTimeout(() => {
      void mutateById(listId, (ids) => {
        // Posición real (en la lista guardada) de la fila que suena: las
        // pistas que faltan o están desactivadas no tienen fila.
        const byId = new Map(tracksRef.current.map((x) => [x.id, x]));
        const visible = (id: string) => {
          const x = byId.get(id);
          return !!x && !x.disabled;
        };
        let row = -1;
        let cur = -1;
        for (let k = 0; k < ids.length; k += 1) {
          if (!visible(ids[k])) continue;
          row += 1;
          if (row === playingRow) {
            cur = k;
            break;
          }
        }
        if (cur < 0 || ids[cur] !== currentId) return ids; // la lista cambió entretanto
        let from = cur;
        for (let left = keep; from > 0 && left > 0; ) {
          from -= 1;
          if (visible(ids[from])) left -= 1;
        }
        return from > 0 ? ids.slice(from) : ids;
      });
    }, 1500);
    return () => window.clearTimeout(t);
  }, [settings.keepPlayed, playingRow, active?.id, workstation]);

  useEffect(() => {
    if (!removeAfter) return;
    const currentId = playingRow >= 0 && active?.id === removeAfter.listId ? rows[playingRow]?.id : undefined;
    if (currentId === removeAfter.trackId) return; // aun suena
    const { listId, trackId } = removeAfter;
    setRemoveAfter(null);
    void mutateById(listId, (ids) => {
      // Quita la aparicion que ya no suena (la anterior a la actual si se repite).
      const cur = active?.id === listId && playingRow >= 0 ? rowToPos(ids, tracksRef.current, playingRow) : ids.length;
      let at = -1;
      for (let k = Math.min(cur, ids.length - 1); k >= 0; k -= 1) {
        if (ids[k] === trackId) {
          at = k;
          break;
        }
      }
      if (at < 0) at = ids.indexOf(trackId);
      return at < 0 ? ids : ids.filter((_, k) => k !== at);
    });
  }, [removeAfter, playingRow, rows, active, mutateById]);

  const reorderRow = useCallback(
    (from: number, to: number) => {
      // `from` y `to` son filas (to = sitio final de la fila movida). Se mueve
      // la pista de verdad, saltando las que no se ven (desactivadas o borradas).
      void mutateView((ids) => moveRow(ids, tracksRef.current, from, to));
    },
    [mutateView],
  );

  /** Pone una acción (o mueve la que ya está) delante de la fila `row` de una lista. */
  const putInList = (listId: string, act: { uid: string; actionId: string }, row: number) => {
    const pl = playlistsRef.current.find((p) => p.id === listId);
    if (!pl) return;
    const actionId = act.actionId || pl.acts?.find((x) => x.uid === act.uid)?.actionId;
    if (!actionId || !actionById(actionId)) throw new Error("Esa acción ya no existe");
    const acts = putAct(pl.trackIds, pl.acts, { uid: act.uid, actionId }, row <= 0 ? 0 : rowToPos(pl.trackIds, tracksRef.current, row));
    void mutateById(listId, (ids) => ids, undefined, undefined, { acts });
  };
  const dropAct = (listId: string, uid: string) => {
    const pl = playlistsRef.current.find((p) => p.id === listId);
    if (pl?.acts) void mutateById(listId, (ids) => ids, undefined, undefined, { acts: pl.acts.filter((x) => x.uid !== uid) });
  };
  const actViews: ListActView[] = useMemo(() => {
    const out: ListActView[] = [];
    if (!view?.acts?.length) return out;
    const known = new Set(tracks.filter((t) => !t.missing).map((t) => t.id));
    for (const [row, list] of actsByRow(view.trackIds, view.acts, tracks))
      for (const a of list) {
        const def = (settings.actions ?? []).find((x) => x.id === a.actionId);
        out.push({
          uid: a.uid,
          name: def?.name ?? "Acción borrada",
          color: def?.color ?? "#64748b",
          row,
          holds: holdsList(def),
          problem: def ? actionProblem(def, settings, (id) => known.has(id)) : "ya no existe",
        });
      }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, tracks, settings.actions, settings.programs, settings.talk, settings.video]);

  const renamePlaylist = useCallback(
    (name: string) => {
      if (!view) return;
      void (async () => {
        const updated: Playlist = { ...view, name };
        setPlaylists((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
        await savePlaylist(updated);
      })();
    },
    [view],
  );

  const newPlaylist = useCallback(async () => {
    const pl: Playlist = {
      id: `pl-${Date.now()}`,
      name: `Lista ${playlists.length + 1}`,
      trackIds: [],
      meta: [],
    };
    try {
      await savePlaylist(pl);
      setPlaylists((prev) => [...prev, pl]);
      // Se abre en pantalla; la que suena sigue sonando.
      setViewId(pl.id);
    } catch (e) {
      showToast(`No se pudo crear la lista: ${String(e)}`);
    }
  }, [playlists, showToast]);

  const clearActivePlaylist = useCallback(async () => {
    if (!active) return;
    if (view && view.id !== active.id) {
      if (view.trackIds.length === 0 && !view.acts?.length) return showToast("La lista ya está vacía");
      if (!(await confirmAsk(`¿Vaciar la lista «${view.name}»? Se quitan todas sus pistas.`, "Vaciar"))) return;
      if (nextPickRef.current?.listId === view.id) setNextPick(null);
      await mutateById(view.id, () => [], undefined, undefined, { acts: [] });
      showToast(`Lista «${view.name}» vaciada`);
      return;
    }
    if (active.trackIds.length === 0 && !active.acts?.length) {
      showToast("La lista ya está vacía");
      return;
    }
    const playing = playingRowRef.current;
    const keepId = playing >= 0 ? rowsRef.current[playing]?.id : undefined;
    const msg = keepId
      ? `¿Vaciar la lista «${active.name}»? Se quitan todas las pistas menos la que está sonando, que termina con normalidad.`
      : `¿Vaciar la lista «${active.name}»? Se quitan todas sus pistas.`;
    if (!(await confirmAsk(msg, "Vaciar"))) return;
    if (nextPickRef.current?.listId === active.id) setNextPick(null);
    if (keepId) {
      // La que suena sigue sonando: queda sola en la lista.
      await mutateById(active.id, () => [keepId], undefined, undefined, { acts: [] });
      showToast(`Lista «${active.name}» vaciada · sigue sonando la actual`);
      return;
    }
    await mutateById(active.id, () => [], undefined, undefined, { acts: [] });
    showToast(`Lista «${active.name}» vaciada`);
  }, [active, view, mutateList, mutateById, showToast]);

  const removeActivePlaylist = useCallback(async () => {
    if (!active || playlists.length <= 1) return;
    if (view && view.id !== active.id) {
      if (!(await confirmAsk(`¿Eliminar la lista «${view.name}»?`, "Eliminar"))) return;
      try {
        await deletePlaylist(view.id);
        if (nextPickRef.current?.listId === view.id) setNextPick(null);
        setPlaylists((prev) => prev.filter((p) => p.id !== view.id));
        setViewId(active.id);
        showToast("Lista eliminada");
      } catch (e) {
        showToast(`No se pudo eliminar la lista: ${String(e)}`);
      }
      return;
    }
    if (!(await confirmAsk(`¿Eliminar la lista «${active.name}»? Es la que está sonando.`, "Eliminar"))) return;
    try {
      await deletePlaylist(active.id);
      const rest = playlists.filter((p) => p.id !== active.id);
      setPlaylists(rest);
      setActiveId(rest[0].id);
      setPlayingRow(-1);
      showToast("Lista eliminada");
    } catch (e) {
      showToast(`No se pudo eliminar la lista: ${String(e)}`);
    }
  }, [active, view, playlists, showToast]);

  // ---- audio ----
  const playRow = useCallback(
    async (i: number) => {
      const p = playerRef.current;
      if (!p) return;
      userPausedRef.current = false;
      heldRef.current = null;
      if (holdRef.current && i >= holdRef.current.at) {
        holdFloorRef.current = i;
        pushListRef.current();
      } else if (i !== playingRowRef.current) holdFloorRef.current = i;
      try {
        await p.playAt(i);
        setPaused(!p.isPlaying);
      } catch (error) {
        showToast(`No se pudo reproducir: ${String(error)}`);
      }
    },
    [showToast],
  );
  playRowRef.current = (i) => {
    void playRow(i);
  };

  const togglePlay = useCallback(async () => {
    const p = playerRef.current;
    if (!p) return;
    // Parada en una acción de la lista: Play sigue con la canción de después.
    if (heldRef.current && !p.isPlaying) return resumeListRef.current();
    const wasPlaying = p.isPlaying;
    await p.toggle();
    setPaused(!p.isPlaying);
    userPausedRef.current = wasPlaying && !p.isPlaying;
  }, []);

  const stopActionRef = useRef<() => void>(() => undefined);
  const next = useCallback(async () => {
    const p = playerRef.current;
    if (!p) return;
    if (heldRef.current) {
      stopActionRef.current();
      return resumeListRef.current();
    }
    if (reachActsRef.current(true, true)) return;
    await p.next();
    setPaused(!p.isPlaying);
    userPausedRef.current = false;
  }, []);

  const nextRef = useRef(next);
  nextRef.current = next;

  const prev = useCallback(async () => {
    const p = playerRef.current;
    if (!p) return;
    heldRef.current = null;
    await p.prev();
    setPaused(!p.isPlaying);
    userPausedRef.current = false;
  }, []);

  // ---- acciones puestas en la lista ----
  /** Lanza acciones una detrás de otra. Si una no se puede, se avisa y se sigue: la antena no se para. */
  const runListActs = async (acts: ListAct[], alive: () => boolean = () => true) => {
    for (const a of acts) {
      if (!alive()) return;
      const def = actionById(a.actionId);
      if (!def) {
        showToast("Una acción de la lista ya no existe: se salta");
        continue;
      }
      try {
        await runActionRef.current(a.actionId);
      } catch (e) {
        showToast(`Acción «${def.name}» en la lista: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  /** Sigue la lista detrás de la acción. */
  const resumeListRef = useRef<() => Promise<void>>(async () => undefined);
  resumeListRef.current = async () => {
    const p = playerRef.current;
    heldRef.current = null;
    if (!p) return;
    const at = playingRowRef.current + 1;
    const total = nextPickRef.current ? Infinity : rowsRef.current.length;
    if (at < total) {
      if (!p.isPlaying) return playRow(at);
      // Aún suena el final de la anterior: se mezclan, como en un paso normal.
      holdFloorRef.current = at;
      pushListRef.current();
      await p.next();
      setPaused(!p.isPlaying);
      return;
    }
    if (loopWantedRef.current && total > 0) return playRow(0);
    if (p.isPlaying) {
      // Era la última: que termine sola.
      holdFloorRef.current = rowsRef.current.length;
      pushListRef.current();
      return;
    }
    setPlayingRow(-1);
    setPaused(true);
  };
  /** Si la canción que suena es la de antes de unas acciones, las lanza. `skip`: se ha pulsado Siguiente. */
  const reachActsRef = useRef<(force: boolean, skip?: boolean) => boolean>(() => false);
  reachActsRef.current = (force, skip = false) => {
    const h = holdRef.current;
    const p = playerRef.current;
    if (!h || !p || heldRef.current || liveRunRef.current || playingRowRef.current !== h.at - 1) return false;
    if (!force && !p.isPlaying) return false;
    const held = { stopped: false, followed: false };
    heldRef.current = held;
    const alive = () => heldRef.current === held;
    const seguir = () => alive() || held.followed;
    void (async () => {
      const para = h.acts.some((a) => actionById(a.actionId)?.steps.some((s) => s.kind === "stop"));
      if (skip && !para && p instanceof NativePlayer && p.isPlaying) p.fadePause(1.5);
      await runListActs(h.acts, seguir);
      // Con un Stop al final se queda parada, esperando a Play; si no, sigue sola.
      if (alive() && !held.stopped) await resumeListRef.current();
    })();
    return true;
  };

  // Arranque automatico al abrir la app (solo una vez por sesion).
  useEffect(() => {
    if (autoPlayStartedRef.current) return;
    if (!settings.autoPlayOnStart || workstation) return;
    if (!active || rows.length === 0 || !playerRef.current) return;
    // Si hay una sesion que continuar, la restauracion ya arranca donde se quedo.
    const session = sessionRef.current;
    if (session?.trackId && rows.some((row) => row.id === session.trackId)) {
      autoPlayStartedRef.current = true;
      return;
    }
    autoPlayStartedRef.current = true;
    void playRowRef.current(filaDeArranque(rows.map((r) => r.id), "", historyRef.current, autopilotOnRef.current));
  }, [settings.autoPlayOnStart, active, rows.length]);

  // Red de seguridad al abrir: con «Reproducir al iniciar», si a los 25 s no
  // suena nada (y nadie ha pausado), arranca la lista donde se quedó o desde
  // el principio. Queda anotado para saber por qué no arrancó solo.
  const startWatchRef = useRef(false);
  useEffect(() => {
    if (startWatchRef.current || !settings.autoPlayOnStart || workstation) return;
    if (!active || rows.length === 0 || !playerRef.current) return;
    startWatchRef.current = true;
    const timer = window.setTimeout(() => {
      if (userPausedRef.current || playingRowRef.current >= 0 || playerRef.current?.isPlaying) return;
      const session = sessionRef.current;
      const list = rowsRef.current;
      const at = filaDeArranque(list.map((r) => r.id), session?.trackId ?? "", historyRef.current, autopilotOnRef.current);
      void invoke("crash_note", { text: `Al abrir no arrancó la reproducción sola; se arranca la fila ${at + 1}` }).catch(() => undefined);
      showToast("No arrancó solo al abrir: empieza a sonar ahora");
      void playRowRef.current(at);
    }, 25000);
    // Sin cancelar al cambiar la lista (el AutoDJ la toca a menudo): una sola vez.
    void timer;
  }, [settings.autoPlayOnStart, active, rows.length]);

  // Deteccion de silencio: si la reproduccion esta parada, la reanuda.
  useEffect(() => {
    if (!settings.silenceDetection) return;
    if (playingRow >= 0 || userPausedRef.current) return;
    if (!active || rows.length === 0) return;
    // Recién abierto, la canción donde se quedó puede tardar en cargar (tarjetas,
    // plugins): se le da tiempo. Antes, a los 3 s empezaba la lista desde arriba.
    const timer = window.setTimeout(() => {
      if (userPausedRef.current || playingRowRef.current >= 0) return;
      void notifyFire("silence", { message: "silencio detectado" }).catch(() => undefined);
      const sesion = restoringRef.current ? sessionRef.current?.trackId ?? "" : "";
      void playRowRef.current(filaDeArranque(rowsRef.current.map((r) => r.id), sesion, historyRef.current, autopilotOnRef.current));
    }, restoringRef.current ? 20000 : 3000);
    return () => window.clearTimeout(timer);
  }, [settings.silenceDetection, playingRow, active, rows.length]);

  const seek = useCallback((seconds: number) => {
    void playerRef.current?.seek(seconds);
  }, []);

  const updateSettings = useCallback((s: Settings) => {
    // Al momento: dos cambios seguidos de la consola se suman, no se pisan.
    settingsRef.current = s;
    setSettings(s);
    void saveSettings(s).catch(() => undefined);
  }, []);

  // ---- Luz ON AIR: sigue a HABLAR o a los micros abiertos (Ajustes › Botón HABLAR).
  // ON AIR: con HABLAR, o con cualquiera de sus micros abierto (según Ajustes).
  // Durante la secuencia de HABLAR: la luz la llevan sus órdenes, y al cerrar
  // la señal aguanta hasta que se cierran los micros.
  const [lightCmd, setLightCmd] = useState<boolean | null>(null);
  const [airHold, setAirHold] = useState(false);
  const onAir = (() => {
    const t = settings.talk;
    if (!t) return false;
    // En las demás escenas no manda el botón: la señal sigue a los micros abiertos.
    if (t.lightMode === "mics" || !["off", "on"].includes(currentScene(settings))) return t.mics.some((id) => settings.mixerChannels.some((c) => c.id === id && !c.muted));
    return !!settings.talkActive;
  })() || airHold;
  const lightWant = settings.talk && (settings.talk.lightOn || settings.talk.lightOff) ? lightCmd ?? onAir : null;
  // El cartel /onair (cualquier pantalla o tableta del estudio) lo lee de aquí.
  // El monitor de los locutores dibuja el marco rojo (si está activado en Ajustes).
  const onAirFrame = onAir && settings.talk?.screenFrame !== false;
  useEffect(() => {
    void invoke("onair_set", { on: onAir, frame: onAirFrame }).catch(() => undefined);
    void emitEvent("onair://state", { on: onAir, frame: onAirFrame });
  }, [onAir, onAirFrame]);
  // ---- Apuntador del monitor de los locutores (aviso, texto o guion). Solo
  // esta ventana lo cambia; el monitor y el control remoto lo reciben por
  // «prompter://state». Los textos se guardan para el próximo arranque.
  const [prompter, setPrompter] = useState<PrompterState>(() => {
    try {
      const j = JSON.parse(localStorage.getItem("omnicaster.prompter") ?? "null") as Partial<PrompterState> | null;
      return { ...PROMPTER_DEFAULT, ...(j ?? {}), mode: "off", playing: false };
    } catch {
      return PROMPTER_DEFAULT;
    }
  });
  const prompterRef = useRef(prompter);
  const prompterDo = useCallback((a: PrompterAction) => {
    const next = prompterReduce(prompterRef.current, a, Date.now());
    prompterRef.current = next;
    setPrompter(next);
    void emitEvent("prompter://state", { ...next, now: Date.now() });
    try {
      localStorage.setItem("omnicaster.prompter", JSON.stringify(next));
    } catch {
      /* sin almacenamiento */
    }
    return next;
  }, []);
  const [sideReveal, setSideReveal] = useState({ id: "", n: 0 });
  const lightSentRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (lightWant === null || !dataLoadedRef.current || lightSentRef.current === lightWant) return;
    lightSentRef.current = lightWant;
    const url = lightWant ? settings.talk?.lightOn : settings.talk?.lightOff;
    if (url) void invoke("http_ping", { url }).catch((e) => showToast(`Luz ON AIR: ${String(e)}`));
  }, [lightWant]);

  // ---- Escenas de la consola (las del botón HABLAR y las que cree el usuario): al cambiar se
  // guarda la que se deja y se recupera la otra, con fundido en los faders.
  // HABLAR las pone por partes, con su propia secuencia (Ajustes › Botón HABLAR).
  const scenePlanRef = useRef<ScenePlan | null>(null);
  /** Pone una escena, o una parte. Si `stop` lo corta a mitad del fundido, se queda donde iba. */
  const applyScene = useCallback(
    async (scene: TalkScene, part: ScenePart = "all", stop: () => boolean = () => false) => {
      const s0 = settingsRef.current;
      const t = s0.talk;
      if (!t) return;
      let plan = scenePlanRef.current?.scene === currentScene(s0) ? scenePlanRef.current : null;
      let base = s0;
      if (scene !== currentScene(s0)) ({ stored: base, plan } = planScene(s0, plan, scene));
      // La activa no cambia nada, salvo que esté protegida: vuelve a lo guardado.
      else if (!plan && t.protect?.includes(scene)) plan = planScene(s0, null, scene).plan;
      if (!plan) return;
      const parts = plan.parts.filter((x) => part === "all" || x === part);
      plan.parts = plan.parts.filter((x) => !parts.includes(x));
      scenePlanRef.current = plan;
      const { target } = plan;
      const mine = (key: string) => parts.includes(partOf(t, key));
      const jump: typeof target = {};
      const from: Record<string, number> = {};
      const to: Record<string, number> = {};
      for (const key of Object.keys(target).filter(mine)) {
        const now = stripOf(s0, key);
        const goal = target[key];
        // Lo que se abre o se cierra, al momento y ya a su nivel; lo que sigue
        // sonando llega a su nivel con el fundido.
        if (now && !now.muted && !goal.muted && Math.abs(now.gainDb - goal.gainDb) >= 0.05) {
          from[key] = now.gainDb;
          to[key] = goal.gainDb;
          continue;
        }
        if (now) jump[key] = goal;
        delete target[key];
      }
      updateSettings(withSceneFx(markScene(withStrips(base, jump), scene), scene, mine));
      if (parts.includes("mics")) setAirHold(false);
      // Fundido con la ganancia en vivo (sin guardar) y al final se guarda.
      // Si el operador toca un fader mientras tanto, manda él.
      const alive = () => {
        for (const key of Object.keys(from))
          if (stripOf(settingsRef.current, key)?.gainDb !== from[key]) {
            delete from[key];
            delete target[key];
          }
        return Object.keys(from);
      };
      const at: Record<string, number> = { ...from };
      const steps = Object.keys(from).length ? Math.max(1, Math.round(t.fadeMs / 30)) : 0;
      await new Promise((r) => window.setTimeout(r, 0));
      for (let i = 1; i <= steps && !stop(); i++) {
        for (const key of alive()) {
          at[key] = from[key] + (to[key] - from[key]) * (i / steps);
          mixerRef.current?.setLiveGain(key, at[key]);
          const p = playerRef.current;
          if (p instanceof NativePlayer) p.liveGain(key, at[key]);
        }
        await new Promise((r) => window.setTimeout(r, 30));
      }
      const cut = stop();
      const left = alive();
      if (left.length) updateSettings(withStrips(settingsRef.current, Object.fromEntries(left.map((k) => [k, { gainDb: cut ? at[k] : to[k] }]))));
      if (!cut) for (const k of left) delete target[k];
      if (!plan.parts.length && !Object.keys(target).length && scenePlanRef.current === plan) scenePlanRef.current = null;
    },
    [updateSettings],
  );
  const runStudioRef = useRef<
    (a: Pick<StudioAction, "id" | "name" | "steps">, tk: { stop: boolean }, wakers: Set<() => void>, hooks: Pick<ActionApi, "scene" | "light" | "onStep" | "onFail">) => Promise<void>
  >(async () => undefined);
  const sceneSeqRef = useRef<{ scene: TalkScene; stop: boolean; wake: () => void; done: Promise<void> } | null>(null);
  /** Llama a una escena. HABLAR ON, y OFF al salir de él, van con su secuencia; otra llamada a mitad la corta. */
  const recallScene = useCallback(async (scene: TalkScene) => {
    const s0 = settingsRef.current;
    if (!s0.talk || !talkReady(s0)) throw new Error("Configura el botón HABLAR en Studio: Ajustes › Botón HABLAR.");
    if (!scenesOf(s0.talk).some((x) => x.id === scene)) throw new Error("Esa escena ya no existe");
    while (sceneSeqRef.current) {
      const cur = sceneSeqRef.current;
      if (cur.scene === scene) return;
      cur.stop = true;
      cur.wake();
      await cur.done;
    }
    const s = settingsRef.current;
    const from = currentScene(s);
    const t = s.talk!;
    if (scene === from && !t.protect?.includes(scene) && scenePlanRef.current?.scene !== scene) {
      // Se ha cortado antes de tocar nada (p. ej. solo se había encendido la luz)
      setAirHold(false);
      setLightCmd(null);
      return;
    }
    const wakers = new Set<() => void>();
    const tk = { scene, stop: false, wake: () => wakers.forEach((f) => f()), done: Promise.resolve() };
    const steps = scene === "on" && from !== "on" ? talkSteps(t, true) : scene === "off" && from === "on" ? talkSteps(t, false) : [];
    sceneSeqRef.current = tk;
    tk.done = (async () => {
      try {
        // Al cerrar, ON AIR sigue encendido hasta que se cierran los micros.
        if (scene === "off" && from === "on") setAirHold(true);
        if (steps.length)
          await runStudioRef.current({ id: `hablar-${scene}`, name: scene === "on" ? "HABLAR ON" : "HABLAR OFF", steps }, tk, wakers, {
            scene: (_, part) => applyScene(scene, part, () => tk.stop),
            light: (on) => setLightCmd(on),
            onStep: () => undefined,
            onFail: (i, message) => showToast(`HABLAR · orden ${i + 1}: ${message}`),
          });
        // Lo que la secuencia no haya puesto: los micros nunca se quedan a medias.
        if (!tk.stop && (currentScene(settingsRef.current) !== scene || scenePlanRef.current || !steps.length)) await applyScene(scene, "all", () => tk.stop);
      } finally {
        if (sceneSeqRef.current === tk) sceneSeqRef.current = null;
        if (!tk.stop) {
          setAirHold(false);
          setLightCmd(null);
        }
      }
    })();
    await tk.done;
  }, [applyScene]);
  const setTalk = useCallback(
    async (on: boolean) => {
      if (on === !!settingsRef.current.talkActive && !sceneSeqRef.current) return;
      if (on && currentScene(settingsRef.current) === "manual") throw new Error("HABLAR está deshabilitado: habilítalo con el interruptor de al lado");
      await recallScene(on ? "on" : "off");
    },
    [recallScene],
  );
  // ---- Acciones del control remoto: una secuencia cada vez.
  const [actionRun, setActionRun] = useState<ActionRun | null>(null);
  const actionTokenRef = useRef<{ stop: boolean; wake: () => void } | null>(null);
  /** Desde un botón: los fallos al lanzar se ven; el resto va por su cuenta. */
  const lanzaAccion = (id: string) => void runActionRef.current(id);
  const stopAction = useCallback(() => {
    const tk = actionTokenRef.current;
    if (!tk) return;
    tk.stop = true;
    tk.wake();
    const p = playerRef.current;
    if (p instanceof NativePlayer) p.cartStop(0.3);
  }, []);
  stopActionRef.current = stopAction;
  const runActionRef = useRef<(id: string) => Promise<void>>(async () => undefined);
  runActionRef.current = (id) => {
    const a = (settingsRef.current.actions ?? []).find((x) => x.id === id);
    if (!a) throw new Error("Esa acción ya no existe");
    if (actionTokenRef.current) throw new Error("Hay otra acción en marcha: detenla antes");
    const p = playerRef.current;
    if (!(p instanceof NativePlayer)) throw new Error("Las acciones necesitan el motor de audio de Studio en marcha");
    const track = (tid: string) => tracksRef.current.find((t) => t.id === tid && !t.missing);
    const bad = actionProblem(a, settingsRef.current, (tid) => !!track(tid));
    if (bad) throw new Error(`«${a.name}»: ${bad}`);
    // Despertar las esperas al pulsar DETENER.
    const wakers = new Set<() => void>();
    const tk = { stop: false, wake: () => wakers.forEach((f) => f()) };
    actionTokenRef.current = tk;
    let error = "";
    const step = (i: number): ActionRun => ({ id: a.id, step: i, total: a.steps.length, text: a.steps[i] ? stepText(a.steps[i], settingsRef.current) : "", running: true });
    setActionRun(step(0));
    return runStudioRef.current(a, tk, wakers, {
      scene: (sid) => recallScene(sid),
      light: () => undefined,
      onStep: (i) => setActionRun(step(i)),
      onFail: (i, message) => {
        error = `Orden ${i + 1}: ${message}`;
        showToast(`Acción «${a.name}» · ${error}`);
      },
    }).finally(() => {
      actionTokenRef.current = null;
      setActionRun(error ? { ...step(a.steps.length - 1), running: false, error } : null);
    });
  };
  /** Cuñas de las secuencias en marcha (una acción y HABLAR pueden coincidir) */
  const cartsRef = useRef(new Map<string, (state: string, message: string) => void>());
  /** Hace las órdenes de una acción o de HABLAR. */
  runStudioRef.current = (a, tk, wakers, hooks) => {
    const pl = playerRef.current;
    const nat = () => {
      const x = playerRef.current;
      if (!(x instanceof NativePlayer)) throw new Error("necesita el motor de audio de Studio en marcha");
      return x;
    };
    if (pl instanceof NativePlayer) pl.onCart = (e) => cartsRef.current.get(e.id)?.(e.state, e.message);
    const track = (tid: string) => tracksRef.current.find((t) => t.id === tid && !t.missing);
    const until = <T,>(pr: Promise<T>, ms: number, late: string) =>
      new Promise<T | undefined>((ok, ko) => {
        const done = () => (window.clearTimeout(t), wakers.delete(wake));
        const wake = () => (done(), ok(undefined));
        const t = window.setTimeout(() => (done(), late ? ko(new Error(late)) : ok(undefined)), ms);
        wakers.add(wake);
        pr.then((v) => (done(), ok(v)), (e) => (done(), ko(e)));
      });
    const never = new Promise<void>(() => undefined);
    const sleep = (ms: number) => until(never, ms, "").then(() => undefined);
    const key = (i: number) => `${a.id}:${i}`;
    type Cart = { ready: Promise<void>; end: Promise<void>; secs: number; trackId: string };
    const carts = new Map<string, Cart>();
    return runSteps(a.steps, {
      load: (list) => {
        for (const { index, trackId } of list) {
          const t = track(trackId);
          if (!t) continue;
          let okReady = () => undefined as void, koReady = (_: Error) => undefined as void, okEnd = () => undefined as void;
          const ready = new Promise<void>((ok, ko) => ((okReady = ok), (koReady = ko)));
          const end = new Promise<void>((ok) => (okEnd = ok));
          ready.catch(() => undefined);
          carts.set(key(index), { ready, end, trackId, secs: effectiveDuration(t) || 600 });
          cartsRef.current.set(key(index), (state, message) => {
            if (state === "ready") okReady();
            // «mix»: el Segue de la cuña (o casi su final si no tiene).
            else if (state === "mix" || state === "end") okEnd();
            else if (state === "error") (koReady(new Error(message || "no se pudo leer la cuña")), okEnd());
          });
          const x = playerRef.current;
          if (x instanceof NativePlayer) x.cartLoad(key(index), t);
        }
      },
      ready: async (i) => {
        const c = carts.get(key(i));
        if (!c) throw new Error("la cuña no está en la biblioteca");
        await until(c.ready, 20_000, "la cuña tarda demasiado en cargar");
      },
      cart: async (i, wait) => {
        const c = carts.get(key(i));
        if (!c) return;
        nat().cartPlay(key(i));
        // También cuenta en el historial de emisión.
        anotaEmitidaRef.current(c.trackId);
        if (wait) await until(c.end, (c.secs + 20) * 1000, "la cuña no ha terminado a su hora");
      },
      scene: hooks.scene,
      light: hooks.light,
      stop: async (secs) => {
        const p = nat();
        if (heldRef.current) heldRef.current.stopped = true;
        if (!p.isPlaying) return;
        p.fadePause(secs);
        setPaused(true);
        userPausedRef.current = true;
        await sleep(Math.max(60, secs * 1000));
        for (let k = 0; p.isPlaying && k < 20 && !tk.stop; k++) await sleep(50);
      },
      play: async (mode) => {
        const p = nat();
        // Lanzada desde la lista: lo que sigue es la canción de después.
        if (heldRef.current) {
          heldRef.current.followed = true;
          return resumeListRef.current();
        }
        if (mode === "next") return next();
        if (!p.isPlaying) await togglePlay();
      },
      program: (pid) => updateSettings({ ...settingsRef.current, liveProgramId: pid }),
      live: (on) => updateSettings({ ...settingsRef.current, liveMode: on }),
      autodj: (on) => updateSettings({ ...settingsRef.current, autopilotEnabled: on }),
      video: (source) => {
        const s = settingsRef.current;
        const vs = s.videoScreen ?? DEFAULT_SETTINGS.videoScreen;
        updateSettings({
          ...s,
          videoScreen: { ...vs, autoTalk: false, ...(source === "program" ? { source: "program", captureInputId: "" } : { source: "capture", captureInputId: source.slice(8) }) },
        });
      },
      sleep,
      cancelled: () => tk.stop,
      onStep: hooks.onStep,
      onFail: hooks.onFail,
    }).finally(() => {
      // Lo que se lanzó sin esperar sigue sonando hasta su final.
      for (const k of carts.keys()) cartsRef.current.delete(k);
    });
  };
  // HABLAR desde un pulsador o interruptor (Shelly): /api/talk del servidor del móvil.
  useEffect(() => {
    const un = listen<string>("talk://cmd", (e) => {
      const want = e.payload === "toggle" ? !settingsRef.current.talkActive : e.payload === "on";
      void setTalk(want).catch((err) => showToast(err instanceof Error ? err.message : String(err)));
    });
    return () => void un.then((f) => f());
  }, [setTalk]);

  const failStreaming = useCallback(
    (message: string) => {
      showToast(message);
      void streamEncoderRef.current?.stop();
      streamEncoderRef.current = null;
      void stopStreaming()
        .then(setStreamStatus)
        .catch(() => undefined);
    },
    [showToast],
  );


  /** Detiene y vuelve a arrancar para aplicar salidas o ajustes nuevos. */
  const restartStreaming = useCallback(async () => {
    if (streamBusy) return;
    const mixer = mixerRef.current;
    if (!mixer) {
      showToast("La consola todavía no está lista");
      return;
    }
    setStreamBusy(true);
    let failedStatus: StreamStatus | null = null;
    try {
      // Solo se rearranca lo que estaba en marcha (el vídeo no se enciende solo).
      const outs = streamStatusRef.current?.outputs ?? [];
      const audioOn = outs.some((o) => (o.running || o.state === "waiting") && o.kind === "icecast");
      const videoOn = outs.some((o) => (o.running || o.state === "waiting") && (o.kind === "rtmp" || o.kind === "whip"));
      const group = audioOn && videoOn ? "all" : videoOn ? "video" : "audio";
      await streamEncoderRef.current?.stop();
      streamEncoderRef.current = null;
      await stopStreaming().catch(() => undefined);
      const status = await startStreaming(settingsRef.current, group);
      if (!status.running && !status.outputs.some((o) => o.state === "waiting")) {
        failedStatus = status;
        setStreamStatus(status);
        throw new Error(status.lastError ?? "No se pudo iniciar la emisión");
      }
      setStreamStatus(status);
      if (status.needsAudio && !(playerRef.current instanceof NativePlayer)) {
        const encoder = new StreamEncoder(mixer, failStreaming);
        await encoder.start();
        streamEncoderRef.current = encoder;
      }
      showToast(status.lastError ?? "Emisión reiniciada con los cambios");
    } catch (error) {
      await streamEncoderRef.current?.stop();
      streamEncoderRef.current = null;
      if (failedStatus) setStreamStatus(failedStatus);
      else await stopStreaming().then(setStreamStatus).catch(() => setStreamStatus(null));
      showToast(error instanceof Error ? error.message : String(error));
    } finally {
      setStreamBusy(false);
    }
  }, [streamBusy, failStreaming, showToast]);

  /** Arranca o detiene solo el grupo de audio o el de video. */
  const setStreamGroup = useCallback(
    async (group: "audio" | "video", on: boolean) => {
      if (streamBusy) return;
      const mixer = mixerRef.current;
      if (!mixer) {
        showToast("La consola todavía no está lista");
        return;
      }
      setStreamBusy(true);
      try {
        if (on) {
          const status = await startStreaming(settingsRef.current, group);
          setStreamStatus(status);
          const espera = waitingOf(status, group === "video");
          if (!status.running && !espera) throw new Error(status.lastError ?? "No se pudo iniciar la emisión");
          if (status.needsAudio && !(playerRef.current instanceof NativePlayer) && !streamEncoderRef.current) {
            const encoder = new StreamEncoder(mixer, failStreaming);
            await encoder.start();
            streamEncoderRef.current = encoder;
          }
          showToast(
            status.lastError ??
              (espera ? `${espera.name}: pidiendo la antena a la nube` : group === "audio" ? "Emisión de audio iniciada" : "Emisión de vídeo iniciada"),
          );
        } else {
          const status = await stopStreaming(group);
          setStreamStatus(status);
          if (!status.needsAudio && streamEncoderRef.current) {
            await streamEncoderRef.current.stop();
            streamEncoderRef.current = null;
          }
          showToast(group === "audio" ? "Emisión de audio detenida" : "Emisión de vídeo detenida");
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error));
      } finally {
        setStreamBusy(false);
      }
    },
    [streamBusy, failStreaming, showToast],
  );

  // Relevo publicado en el maestro (VPS): el estudio le manda la señal solo,
  // con una emisión SRT que se crea, se ajusta y se arranca sin tocar nada.
  const [relayOffer, setRelayOffer] = useState<RelayOffer | null>(null);
  useEffect(() => {
    let off: (() => void) | null = null;
    let alive = true;
    void invoke<RelayOffer | null>("relay_offer")
      .then((o) => alive && setRelayOffer(o ?? null))
      .catch(() => undefined);
    void listen<RelayOffer | null>("relay://offer", (e) => setRelayOffer(e.payload ?? null)).then((u) => {
      if (alive) off = u;
      else u();
    });
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  const relayWanted =
    !!relayOffer && settings.relaySend !== false && !settings.studioRelay?.enabled && settings.stationMode !== "workstation";
  const relaySendKey = relayWanted && relayOffer
    ? JSON.stringify([relayOffer.host, relayOffer.port, relayOffer.latencyMs, relayOffer.passphrase, settings.relayCodec ?? "pcm"])
    : "";
  useEffect(() => {
    if (!mixer) return;
    const s = settingsRef.current;
    const list = s.streaming?.icecast ?? [];
    const cur = list.find((x) => x.id === RELAY_STREAM_ID);
    const group = `stream:${RELAY_STREAM_ID}` as const;
    if (!relaySendKey || !relayOffer) {
      if (cur?.enabled) {
        const next = { ...s, streaming: { ...s.streaming, icecast: list.map((x) => (x.id === RELAY_STREAM_ID ? { ...x, enabled: false } : x)) } };
        setSettings(next);
        void saveSettings(next).catch(() => undefined);
        void stopStreaming(group)
          .then(setStreamStatus)
          .catch(() => undefined);
      }
      return;
    }
    const codec = s.relayCodec === "aac" ? "aac" : "pcm";
    const stream: IcecastStream = {
      id: RELAY_STREAM_ID,
      name: `Relevo${relayOffer.name ? ` (${relayOffer.name})` : ""}`,
      protocol: "srt",
      srtMode: "caller",
      srtLatencyMs: relayOffer.latencyMs || 500,
      srtPassphrase: relayOffer.passphrase,
      srtStreamId: "",
      srtPublicHost: "",
      srtBackupUrl: "",
      enabled: true,
      host: relayOffer.host,
      port: relayOffer.port,
      mount: "",
      username: "",
      password: "",
      tls: false,
      codec,
      bitrateKbps: codec === "pcm" ? 0 : 256,
      sampleRate: 48000,
      channels: 2,
      stationName: s.radioName || "",
      description: "",
      genre: "",
      public: false,
    };
    const icecast = cur ? list.map((x) => (x.id === RELAY_STREAM_ID ? stream : x)) : [...list, stream];
    const next = { ...s, streaming: { ...s.streaming, icecast } };
    void (async () => {
      try {
        // Panel recargado y el relevo ya sale igual: no se corta.
        if (cur && JSON.stringify(cur) === JSON.stringify(stream)) {
          const now = await getStreamStatus().catch(() => null);
          if (now?.outputs.some((o) => o.id === `icecast:${RELAY_STREAM_ID}` && o.running)) {
            setStreamStatus(now);
            return;
          }
        }
        setSettings(next);
        void saveSettings(next).catch(() => undefined);
        const status = await startStreaming(next, group);
        setStreamStatus(status);
        if (status.needsAudio && !(playerRef.current instanceof NativePlayer) && !streamEncoderRef.current && mixerRef.current) {
          const encoder = new StreamEncoder(mixerRef.current, failStreaming);
          await encoder.start();
          streamEncoderRef.current = encoder;
        }
        showToast(`Señal enviada al relevo${relayOffer.name ? ` «${relayOffer.name}»` : ""}`);
      } catch (error) {
        showToast(`Relevo: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relaySendKey, mixer]);

  // Permiso para emitir: la nube da (o quita) la antena a este equipo. Quitarla lo hace el motor solo; aquí se arrancan
  // las salidas que esperaban y se enseña cómo queda.
  const equipoRef = useRef("");
  useEffect(() => {
    let off: (() => void) | null = null;
    let alive = true;
    let cola = Promise.resolve();
    void listen<{ arranca: string[] }>("emision://cambio", (e) => {
      cola = cola
        .then(async () => {
          for (const id of e.payload?.arranca ?? []) {
            const [tipo, clave] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
            await startStreaming(settingsRef.current, tipo === "icecast" ? `stream:${clave}` : `output:${clave}`);
          }
          const status = await getStreamStatus();
          if (!alive) return;
          const antes = streamStatusRef.current;
          setStreamStatus(status);
          if (status.needsAudio && !(playerRef.current instanceof NativePlayer) && !streamEncoderRef.current && mixerRef.current) {
            const encoder = new StreamEncoder(mixerRef.current, failStreaming);
            await encoder.start();
            streamEncoderRef.current = encoder;
          }
          const espera = status.outputs.find((o) => o.state === "waiting");
          if (e.payload?.arranca?.length) showToast("Este equipo tiene la antena: emitiendo");
          else if (espera && antes?.outputs.some((o) => o.id === espera.id && o.running)) showToast(`Este equipo deja la antena. ${espera.stats ?? ""}`);
        })
        .catch((err) => showToast(err instanceof Error ? err.message : String(err)));
    }).then((u) => {
      if (alive) off = u;
      else u();
    });
    return () => {
      alive = false;
      off?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Salidas de vídeo «solo con programa»: con la emisión de vídeo en marcha,
  // se encienden al activar LIVE y se apagan al quitarlo, sin tocar las demás.
  const liveOutPrev = useRef(settings.liveMode);
  const videoRunningRef = useRef(videoStreamRunning);
  videoRunningRef.current = videoStreamRunning || videoWaiting;
  useEffect(() => {
    if (liveOutPrev.current === settings.liveMode) return;
    liveOutPrev.current = settings.liveMode;
    const s = settingsRef.current;
    if (!videoRunningRef.current || !s.video.enabled) return;
    const outs = s.video.outputs.filter((o) => o.enabled && o.onlyLive && (o.kind === "rtmp" || o.kind === "whip"));
    for (const o of outs) {
      const group = `output:${o.id}` as const;
      void (s.liveMode ? startStreaming(s, group) : stopStreaming(group))
        .then((st) => {
          setStreamStatus(st);
          showToast(`${o.name || "Salida de vídeo"}: ${s.liveMode ? "emitiendo (empieza el programa)" : "parada (fin del programa)"}`);
        })
        .catch((e) => showToast(`${o.name || "Salida de vídeo"}: ${String(e)}`));
    }
  }, [settings.liveMode, showToast]);

  // Unido fuera de la app (el instalador de Linux), o se cortó al unirse: la configuración elegida en el panel, ahora.
  const configVista = useRef(false);
  useEffect(() => {
    if (configVista.current || !settingsLoaded) return;
    configVista.current = true;
    // (con el asistente abierto, se encarga él)
    if (showWelcome || !settingsRef.current.stationMode) return;
    void (async () => {
      const j = await cloudGet();
      const c = j && (await cloudConfigGet());
      if (!j || !c) return;
      updateSettings(conConfig(settingsRef.current, c));
      await cloudConfigDone();
      await activaDatos(j, true);
      showToast(`Este equipo tiene ahora la configuración de «${c.de}». Revisa las tarjetas de sonido antes de emitir`);
    })().catch(() => undefined);
  }, [settingsLoaded, showWelcome, updateSettings, showToast]);

  // Emitir al iniciar (audio, vídeo o los dos): una sola vez, cuando la consola y el motor estan listos.
  const autoStreamDone = useRef(false);
  const setStreamGroupRef = useRef(setStreamGroup);
  setStreamGroupRef.current = setStreamGroup;
  const streamBusyRef = useRef(streamBusy);
  streamBusyRef.current = streamBusy;
  const autoAudio = !!settings.streaming?.autoStart && audioStreamReady;
  const autoVideo = !!settings.streaming?.autoStartVideo && videoStreamReady;
  useEffect(() => {
    // Solo cuenta lo marcado al abrir: marcarlo después no pone a emitir de golpe.
    if (autoStreamDone.current || !mixer || !settingsLoaded || workstation) return;
    autoStreamDone.current = true;
    const pon = async (group: "audio" | "video") => {
      // De uno en uno: mientras arranca otra emisión, la orden se perdería.
      for (let k = 0; k < 120 && streamBusyRef.current; k++) await new Promise((r) => window.setTimeout(r, 500));
      // Se pregunta al motor: si el panel solo se ha recargado, ya se está emitiendo.
      const now = await getStreamStatus().catch(() => null);
      if (now?.outputs.some((o) => (o.running || o.state === "waiting" || o.state === "reconnecting") && (o.kind === "icecast") === (group === "audio"))) setStreamStatus(now);
      else await setStreamGroupRef.current(group, true);
    };
    // Sin limpiar el temporizador: si cambian los ajustes en esos segundos,
    // la emision tiene que arrancar igual (y solo una vez).
    if (autoAudio) window.setTimeout(() => void pon("audio"), 3000);
    // El vídeo, un poco después: la ventana de emisión y la cámara tienen que estar abiertas.
    if (autoVideo) window.setTimeout(() => void pon("video"), 8000);
  }, [mixer, settingsLoaded, workstation, autoAudio, autoVideo]);

  // Salidas del estudio (pantalla/HDMI, NDI, SDI): encendidas siempre que el
  // motor de vídeo esté activo, sin esperar a EMITIR. Se reinician solas al
  // cambiar sus ajustes.
  const localVideoKey = useMemo(() => {
    const v = settings.video;
    if (!v?.enabled) return "";
    const outs = v.outputs.filter((o) => o.enabled && (o.kind === "screen" || o.kind === "ndi" || o.kind === "decklink"));
    if (outs.length === 0) return "";
    return JSON.stringify({
      outs,
      // El encuadre se aplica solo, sin reiniciar, salvo si la salida abre
      // ella misma la cámara.
      inputs: v.inputs.map((i) =>
        i.kind !== "ndi" && outs.some((o) => o.videoInputId === i.id || o.fallbackVideoInputId === i.id)
          ? i
          : { ...i, crop: undefined },
      ),
      maxHeight: v.maxHeight,
      ndiLow: v.ndiLowBandwidth,
      ndiFfmpeg: v.ndiFfmpegPath,
      screen: settings.videoScreen,
    });
  }, [settings.video, settings.videoScreen]);
  // Sincronía webcam: la mezcla se retrasa solo en las salidas de vídeo.
  const avSuave = useRef(true);
  const av = settings.avSync;
  useEffect(() => {
    const s = { ...AVSYNC_DEFAULT, ...(settingsRef.current.avSync ?? {}) };
    const suave = avSuave.current;
    avSuave.current = false;
    void invoke("avsync_config", { cfg: { enabled: s.enabled, micId: s.micId, measuredMs: s.measuredMs, trimMs: s.trimMs }, suave }).catch(() => undefined);
  }, [av?.enabled, av?.micId, av?.measuredMs, av?.trimMs]);
  const midePorWebcam = useCallback(
    async (secs: number, suave: boolean) => {
      const micId = settingsRef.current.avSync?.micId ?? "";
      const m = await invoke<{ ms: number; confianza: number }>("avsync_measure", { micId, secs });
      const cur = { ...AVSYNC_DEFAULT, ...(settingsRef.current.avSync ?? {}) };
      if (cur.micId !== micId) throw new Error("Has cambiado de micrófono mientras medía: repite");
      // En automático, unos pocos ms no merecen mover nada.
      const measuredMs = suave && Math.abs(m.ms - cur.measuredMs) < 8 ? cur.measuredMs : Math.round(m.ms);
      if (suave && !(cur.enabled && cur.auto)) return m;
      avSuave.current = suave && measuredMs !== cur.measuredMs;
      updateSettings({ ...settingsRef.current, avSync: { ...cur, enabled: suave ? cur.enabled : true, measuredMs, lastAt: Date.now(), confidence: m.confianza } });
      return m;
    },
    [updateSettings],
  );
  const avAuto = !!av?.enabled && !!av.auto && !!av.micId && videoStreamRunning;
  useEffect(() => {
    if (!avAuto) return;
    const pide = () => void midePorWebcam(45, true).catch(() => undefined);
    const primero = window.setTimeout(pide, 60_000);
    const cada = window.setInterval(pide, Math.max(5, av?.everyMin ?? 10) * 60_000);
    return () => {
      window.clearTimeout(primero);
      window.clearInterval(cada);
    };
  }, [avAuto, av?.everyMin, midePorWebcam]);
  const localVideoDone = useRef(false);
  useEffect(() => {
    if (!mixer) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          if (!localVideoKey) {
            const status = await stopStreaming("local");
            if (!cancelled) setStreamStatus(status);
            return;
          }
          // La primera vez, si ya salen (panel recargado), se dejan como están.
          if (!localVideoDone.current) {
            localVideoDone.current = true;
            const now = await getStreamStatus().catch(() => null);
            if (now?.localRunning) {
              if (!cancelled) setStreamStatus(now);
              return;
            }
          }
          const status = await startStreaming(settingsRef.current, "local");
          if (cancelled) return;
          setStreamStatus(status);
          if (status.needsAudio && !(playerRef.current instanceof NativePlayer) && !streamEncoderRef.current && mixerRef.current) {
            const encoder = new StreamEncoder(mixerRef.current, failStreaming);
            await encoder.start();
            streamEncoderRef.current = encoder;
          }
          const failed = status.outputs.filter((o) => o.state === "error" && (o.kind === "screen" || o.kind === "ndi" || o.kind === "decklink"));
          if (failed.length > 0) showToast(`Salida de vídeo: ${failed[0].error ?? failed[0].name}`);
        } catch (error) {
          if (!cancelled) showToast(`Salidas de vídeo del estudio: ${error instanceof Error ? error.message : String(error)}`);
        }
      })();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mixer, localVideoKey]);

  useEffect(() => {
    if (!streamStatus?.running && !streamStatus?.localRunning) return;
    const wasRunning = !!streamStatus?.running;
    let alive = true;
    const timer = window.setInterval(() => {
      void getStreamStatus()
        .then((status) => {
          if (!alive) return;
          setStreamStatus(status);
          if (!status.running && wasRunning) {
            void streamEncoderRef.current?.stop();
            streamEncoderRef.current = null;
            showToast(status.lastError ?? "La emisión se detuvo");
          }
        })
        .catch(() => undefined);
    }, 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [streamStatus?.running, streamStatus?.localRunning, showToast]);

  /** Entra la emision de internet de un evento hasta `endsAt`. */
  const startLiveEvent = useCallback(
    (event: StationEvent, endsAt: number, key: string) => {
      const p = playerRef.current;
      if (!p) return;
      const fade = Math.max(0, event.fadeSecs ?? 3);
      const meta: StreamMeta = { title: "", artist: "", album: "", year: "", genre: "", comment: "", cover: "", ...(event.meta ?? {}) };
      p.onLive = (state, message) => {
        if (state === "error" && liveRunRef.current?.eventId === event.id) showToast(`Emisión «${event.name}»: ${message}`);
      };
      if (playingRowRef.current >= 0 && !pausedNowRef.current) p.fadePause(fade);
      void p.startLive((event.streamUrl ?? "").trim(), fade);
      setLiveRun({ eventId: event.id, name: event.name, url: event.streamUrl ?? "", startedAt: Date.now(), endsAt, fade, meta });
      setSettings((prev) => {
        const events = prev.events.map((e) => (e.id === event.id ? { ...e, lastFired: key } : e));
        const nextSettings = { ...prev, events };
        void saveSettings(nextSettings).catch(() => undefined);
        return nextSettings;
      });
      showToast(`En directo: «${event.name}» hasta las ${new Date(endsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
    },
    [showToast],
  );

  /** Termina la emision de internet y la lista sigue con la siguiente canción. */
  const endLiveEvent = useCallback(
    (resume = true) => {
      const run = liveRunRef.current;
      const p = playerRef.current;
      if (!run) return;
      liveRunRef.current = null;
      setLiveRun(null);
      p?.stopLive(run.fade);
      if (resume && p && playingRowRef.current >= 0) void nextRef.current();
    },
    [],
  );

  // Entradas de red (estudios amigos): el motor las recibe y las ofrece como
  // canales de la mesa («Red: nombre»).
  const netKey = native ? JSON.stringify(settings.netInputs ?? []) : "";
  useEffect(() => {
    if (!native) return;
    native.setNetInputs(settingsRef.current.netInputs ?? []);
  }, [native, netKey]);

  // Relevo (VPS): espera la llamada SRT del estudio. Cuando llega, la lista
  // se pausa con fundido y suena el estudio; si se corta, sigue la lista.
  const relayCfg = settings.studioRelay;
  const relayKey =
    relayCfg?.enabled && settings.stationMode !== "workstation"
      ? JSON.stringify([relayCfg.port, relayCfg.passphrase, relayCfg.latencyMs, relayCfg.holdSecs, relayCfg.fadeSecs])
      : "";
  useEffect(() => {
    const p = native;
    if (!p || !relayKey) {
      setRelay(null);
      return;
    }
    const r = settingsRef.current.studioRelay!;
    const fade = Math.max(0, r.fadeSecs ?? 2);
    p.onRelay = (state, message) => {
      if (state === "on") {
        // Manda el estudio: fuera eventos de internet y pausa la lista.
        if (liveRunRef.current) endLiveEvent(false);
        if (playingRowRef.current >= 0 && !pausedNowRef.current) {
          relayPausedRef.current = true;
          p.fadePause(fade);
        }
        showToast("El estudio toma la antena");
      } else if (state === "off") {
        showToast("Se ha cortado la señal del estudio: sigue la programación");
        // Por donde iba el estudio: su lista y la canción siguiente a la que sonaba.
        const sl = studioLiveRef.current;
        const fresh = sl && sl.listId && Date.now() - sl.at < 10 * 60_000 && playlistsRef.current.some((pl) => pl.id === sl.listId);
        if (fresh && sl) {
          const nextRow = sl.nextPick >= 0 ? sl.nextPick : sl.row + 1;
          const nextId = sl.ids[nextRow] ?? "";
          if (sl.listId === activeIdRef.current) {
            const idx = rowsRef.current.findIndex((r, k) => r.id === nextId && k >= Math.max(0, nextRow - 5));
            const row = idx >= 0 ? idx : nextRow;
            if (row < rowsRef.current.length) playRowRef.current(row);
            else void nextRef.current();
          } else {
            pendingPlayRef.current = { listId: sl.listId, row: nextRow };
            setNextPick(null);
            setPlayingRow(-1);
            setActiveId(sl.listId);
          }
        } else if (relayPausedRef.current && playingRowRef.current >= 0) void nextRef.current();
        relayPausedRef.current = false;
      } else if (state === "error" && message) {
        showToast(`Relevo del estudio: ${message}`);
      }
      setRelay((prev) => ({ state, since: state === prev?.state ? prev.since : Date.now(), message }));
    };
    p.startRelay({ port: r.port, passphrase: r.passphrase, latencyMs: r.latencyMs, holdSecs: r.holdSecs, fade });
    return () => {
      p.onRelay = null;
      p.stopRelay();
      if (relayPausedRef.current && playingRowRef.current >= 0) void nextRef.current();
      relayPausedRef.current = false;
      setRelay(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native, relayKey]);

  // Programacion de las emisiones de internet: entran y salen a su hora.
  useEffect(() => {
    const check = () => {
      const s = settingsRef.current;
      const run = liveRunRef.current;
      const now = new Date();
      if (run) {
        const ev = s.events.find((e) => e.id === run.eventId);
        // LIVE: la emision de internet se corta (el estudio toma la antena).
        if (s.liveMode) endLiveEvent(false);
        else if (Date.now() >= run.endsAt || (ev && !ev.enabled)) endLiveEvent(true);
        return;
      }
      if (!s.eventsEnabled || s.liveMode || s.stationMode === "workstation" || relayOnRef.current) return;
      for (const ev of s.events) {
        if (!ev.enabled || ev.kind !== "stream" || !(ev.streamUrl ?? "").trim()) continue;
        const w = streamWindow(ev, now);
        if (!w || ev.lastFired === w.key) continue;
        // Si la app se abre tarde, solo entra si queda al menos un minuto.
        if (w.end - now.getTime() < 60_000) continue;
        startLiveEvent(ev, w.end, w.key);
        return;
      }
    };
    check();
    const t = window.setInterval(check, 1000);
    return () => window.clearInterval(t);
  }, [startLiveEvent, endLiveEvent]);

  const launchEvent = useCallback(
    (event: StationEvent) => {
      if (settingsRef.current.stationMode === "workstation") {
        showToast("Este equipo es una estación de trabajo: los eventos se lanzan desde el estudio");
        return;
      }
      if (!settingsRef.current.eventsEnabled) {
        showToast("Los eventos están desactivados globalmente");
        return;
      }
      if (settingsRef.current.liveMode) {
        showToast("Modo LIVE activo: los eventos están en pausa");
        return;
      }
      if (!event.enabled) {
        showToast(`El evento «${event.name}» está desactivado`);
        return;
      }
      if (event.kind === "stream") {
        if (relayOnRef.current) {
          showToast("El estudio está en antena: la emisión de internet no entra");
          return;
        }
        if (liveRunRef.current) {
          showToast("Ya hay una emisión de internet en directo");
          return;
        }
        // Manual: hasta su hora de fin si cae dentro de la franja; si no, lo que dura la franja.
        const now = new Date();
        const w = streamWindow(event, now);
        const block = eventSchedules(event)[0];
        const s = parseHM(block.start ?? event.start) ?? 0;
        const e = parseHM(block.end ?? event.end ?? "") ?? s;
        const len = ((e - s + 1440) % 1440 || 60) * 60_000;
        startLiveEvent(event, w ? w.end : Date.now() + len, w ? w.key : `${dayKey(now)} manual`);
        return;
      }
      if (event.kind === "auto") {
        const until = nextAutoStartAfter(settingsRef.current.events, new Date());
        setManualAuto({ id: event.id, until });
        showToast(`Evento «${event.name}» activado manualmente`);
        return;
      }

      if (isArchive(event)) {
        // Repetición: se une la franja del archivo de emisión (con sus
        // tramos) en una pista de la biblioteca y se inserta como cualquier otra.
        const from = event.archiveFrom ?? "08:00";
        const [hh, mm] = from.split(":").map((x) => Number(x) || 0);
        const day = new Date();
        day.setDate(day.getDate() - Math.max(0, event.archiveDaysAgo ?? 0));
        day.setHours(hh, mm, 0, 0);
        const mins = Math.max(1, Math.min(720, event.archiveMins ?? 60));
        const config = { ...BROADCAST_ARCHIVE_DEFAULT, ...(settingsRef.current.broadcastArchive ?? {}) };
        showToast(`Evento «${event.name}»: preparando la repetición de las ${from}…`);
        void (async () => {
          try {
            const done = await invoke<{ trackId: string; secs: number; chapters: number }>("archive_replay", {
              config,
              startMs: day.getTime(),
              mins,
              name: event.name,
            });
            const list = await listTracks();
            tracksRef.current = list;
            setTracks(list);
            launchEventRef.current?.({ ...event, trackMode: "fixed", trackId: done.trackId });
          } catch (e) {
            showToast(`Evento «${event.name}»: ${e instanceof Error ? e.message : String(e)}`);
          }
        })();
        return;
      }

      const playing = playingRowRef.current;
      const currentId = playing >= 0 ? rowsRef.current[playing]?.id ?? "" : "";
      let trackId = event.trackId;
      let pickNote = "";
      if (isLatest(event)) {
        const latest = pickLatest(event, tracksRef.current);
        if (!latest) {
          showToast(`El evento «${event.name}» no tiene pistas en su fuente`);
          return;
        }
        trackId = latest.id;
      }
      if (isRandom(event)) {
        const now = new Date();
        const slot = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
        const pick = pickRandom(event, slot, tracksRef.current, historyRef.current, now.getTime(), new Set([currentId]));
        if (!pick.track) {
          showToast(`El evento «${event.name}» no tiene pistas en su fuente`);
          return;
        }
        trackId = pick.track.id;
        pickNote = relaxedText(pick);
        const entry = { slot, trackId, at: now.getTime() };
        setSettings((prev) => {
          const events = prev.events.map((e) => (e.id === event.id ? { ...e, pickLog: logPick(e.pickLog, entry) } : e));
          const nextSettings = { ...prev, events };
          void saveSettings(nextSettings).catch(() => undefined);
          return nextSettings;
        });
      }
      const track = tracksRef.current.find((item) => item.id === trackId);
      if (!track) {
        showToast(`El evento «${event.name}» no tiene una pista disponible`);
        return;
      }
      if (currentId === trackId) {
        showToast(`El evento «${event.name}» ya está sonando`);
        return;
      }
      const playlistId = activeIdRef.current;
      if (!playlistId) {
        showToast("No hay una lista activa para lanzar el evento");
        return;
      }

      let insertedAt = -1;
      void mutateListRef.current(
        (ids) => {
          const copy = ids.filter((id) => id !== trackId);
          const at = Math.max(0, Math.min(copy.length, playing >= 0 ? playing + 1 : 0));
          copy.splice(at, 0, trackId);
          insertedAt = at;
          return copy;
        },
        (_id, index) => (index === insertedAt && hasMeta(event.meta) ? event.meta! : null),
        (_id, index) => (index === insertedAt ? TEMP_SLOT : undefined),
      );

      const item: PendingInsert = {
        eventId: event.id,
        eventName: event.name,
        playlistId,
        trackId,
        deadline: Date.now() + Math.max(0, event.maxWaitSecs) * 1000,
        onTimeout: event.onTimeout,
      };
      setPendingInserts((prev) => [...prev.filter((p) => p.eventId !== event.id), item]);
      showToast(`Evento «${event.name}»: ${isRandom(event) ? `${track.title} a continuación` : "a continuación"}${pickNote}`);
    },
    [showToast, startLiveEvent],
  );
  const launchEventRef = useRef<typeof launchEvent | null>(null);
  launchEventRef.current = launchEvent;

  const chooseMusicFolder = useCallback(async () => {
    try {
      const path = await pickFolder();
      if (!path) return;
      setSettings((prev) => {
        const nextS = { ...prev, musicPath: path };
        void saveSettings(nextS).catch(() => undefined);
        return nextS;
      });
      showToast("Carpeta de música actualizada");
    } catch (e) {
      showToast(`No se pudo elegir la carpeta: ${String(e)}`);
    }
  }, [showToast]);

  const chooseNowPlayingFile = useCallback(async () => {
    try {
      const path = await pickNowPlayingFile(settingsRef.current.nowPlayingPath);
      if (!path) return;
      updateSettings({ ...settingsRef.current, nowPlayingPath: path });
      showToast("Archivo nowplaying elegido");
    } catch (e) {
      showToast(`No se pudo elegir el archivo: ${String(e)}`);
    }
  }, [showToast, updateSettings]);

  const chooseLiveFile = useCallback(async () => {
    try {
      const current = settingsRef.current.liveFilePath?.trim();
      const path = await pickNowPlayingFile(current || "live.txt");
      if (!path) return;
      updateSettings({ ...settingsRef.current, liveFilePath: path });
      showToast("Archivo de directo elegido");
    } catch (e) {
      showToast(`No se pudo elegir el archivo: ${String(e)}`);
    }
  }, [showToast, updateSettings]);

  const writeNowPlayingNow = useCallback(() => {
    const s = settingsRef.current;
    const path = s.nowPlayingPath.trim();
    if (!path) {
      showToast("Elige primero el archivo nowplaying");
      return;
    }
    const text = nowPlayingTextRef.current;
    if (!text) {
      showToast("Ahora mismo no suena ninguna canción");
      return;
    }
    const live = liveFilePath(path, s.liveFilePath ?? "");
    void writeNowPlaying(path, text)
      .then(async (file) => {
        showToast(`Nowplaying escrito en ${file}`);
        try {
          await publishCoverImage(nowPlayingImagePath(path), nowPlayingCoverRef.current);
        } catch (e) {
          showToast(`No se pudo escribir la portada: ${String(e)}`);
        }
        const liveText = liveTextRef.current;
        if (live && liveText) {
          try {
            await writeNowPlaying(live, liveText);
            await publishCoverImage(liveImagePath(live), liveCoverRef.current);
            showToast(`Directo escrito en ${live}`);
          } catch (e) {
            showToast(`No se pudo escribir el archivo live: ${String(e)}`);
          }
        }
      })
      .catch((e) => showToast(`No se pudo escribir: ${String(e)}`));
  }, [showToast, publishCoverImage]);

  const chooseLogo = useCallback(async () => {
    try {
      const path = await pickImageFile();
      if (!path) return;
      const dest = await setBrandingLogo(path);
      setSettings((prev) => {
        const nextS = { ...prev, logoPath: dest };
        void saveSettings(nextS).catch(() => undefined);
        return nextS;
      });
      showToast("Logo actualizado");
    } catch (e) {
      showToast(`No se pudo usar el logo: ${String(e)}`);
    }
  }, [showToast]);

  const removeLogo = useCallback(async () => {
    try {
      await setBrandingLogo(null);
      setSettings((prev) => {
        const nextS = { ...prev, logoPath: "" };
        void saveSettings(nextS).catch(() => undefined);
        return nextS;
      });
      showToast("Logo quitado");
    } catch (e) {
      showToast(`No se pudo quitar el logo: ${String(e)}`);
    }
  }, [showToast]);

  const importForCampaign = useCallback(async (): Promise<Track[]> => {
    const paths = await pickAudioFiles();
    if (!paths || paths.length === 0) return [];
    const ok = paths.filter(extOk);
    if (ok.length === 0) {
      showToast("Formato no reconocido. Usa audio: mp3, wav, flac, ogg, m4a…");
      return [];
    }
    setImporting(true);
    try {
      const added = await importFiles(ok, "a");
      setTracks(await listTracks());
      showToast(added.length === 1 ? "1 audio importado" : `${added.length} audios importados`);
      return added;
    } catch (e) {
      showToast(`No se pudieron importar: ${String(e)}`);
      return [];
    } finally {
      setImporting(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (!autopilotOn || !active) return;
    const check = () => {
      const now = new Date();
      const s = settingsRef.current;
      if (!s.autopilotEnabled) return;
      const rowsNow = rowsRef.current;
      const playing = playingRowRef.current;
      const byId = new Map(tracksRef.current.map((t) => [t.id, t]));
      const currentId = playing >= 0 ? rowsNow[playing]?.id ?? "" : "";
      const due: { campaign: Campaign; key: string; spotId: string; cursor: number }[] = [];

      const dayMs = 24 * 60 * 60 * 1000;
      const nowMs = now.getTime();
      for (const c of s.campaigns) {
        if (!c.enabled || c.trackIds.length === 0) continue;
        const startsAt = campaignTime(c.startAt);
        const endsAt = campaignTime(c.endAt);
        if (startsAt != null && nowMs < startsAt) continue;
        if (endsAt != null && nowMs > endsAt) continue;
        let dueAt: { when: number; key: string } | null = null;
        for (const block of campaignSchedules(c)) {
          const occurrences = block.hourly
            ? [`${pad2(now.getHours())}:${pad2(block.minute ?? 0)}`]
            : block.times;
          for (const t of occurrences) {
            const [hs, ms] = t.split(":");
            const h = Number(hs);
            const m = Number(ms);
            if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
              continue;
            }
            const scheduled = new Date(now);
            scheduled.setHours(h, m, 0, 0);
            let delta = nowMs - scheduled.getTime();
            if (delta < 0) {
              scheduled.setTime(scheduled.getTime() - dayMs);
              delta = nowMs - scheduled.getTime();
            }
            if (delta > CAMPAIGN_GRACE_MS) continue;
            if (startsAt != null && scheduled.getTime() < startsAt) continue;
            if (endsAt != null && scheduled.getTime() > endsAt) continue;
            if (!block.days.includes(dayIso(scheduled))) continue;
            const key = `${dayKey(scheduled)} ${pad2(h)}:${pad2(m)}`;
            if (c.lastFired === key) continue;
            if (campaignFiring.current.has(`${c.id}|${key}`)) continue;
            if (!dueAt || scheduled.getTime() > dueAt.when) {
              dueAt = { when: scheduled.getTime(), key };
            }
          }
        }
        if (!dueAt) continue;

        const lock = `${c.id}|${dueAt.key}`;
        const len = c.trackIds.length;
        const start = ((c.cursor % len) + len) % len;
        let spot: { id: string; cursor: number } | null = null;
        for (let off = 0; off < len; off++) {
          const id = c.trackIds[(start + off) % len];
          if (!byId.has(id) || id === currentId) continue;
          spot = { id, cursor: (start + off + 1) % len };
          break;
        }
        if (!spot) continue;

        campaignFiring.current.add(lock);
        due.push({ campaign: c, key: dueAt.key, spotId: spot.id, cursor: spot.cursor });
      }

      if (due.length === 0) return;
      const base = playing >= 0 ? playing + 1 : rowsNow.length;
      const metaByIndex = new Map<number, StreamMeta>();
      const insertedAt = new Set<number>();
      void mutateListRef.current(
        (ids) => {
          const copy = [...ids];
          due.forEach((d, i) => {
            const at = Math.min(copy.length, base + i);
            copy.splice(at, 0, d.spotId);
            insertedAt.add(at);
            if (hasMeta(d.campaign.meta)) metaByIndex.set(at, d.campaign.meta!);
          });
          return copy;
        },
        (_id, index) => metaByIndex.get(index) ?? null,
        (_id, index) => (insertedAt.has(index) ? TEMP_SLOT : undefined),
      );
      setSettings((prev) => {
        let campaigns = prev.campaigns;
        for (const d of due) {
          campaigns = campaigns.map((c) =>
            c.id === d.campaign.id ? { ...c, lastFired: d.key, cursor: d.cursor } : c,
          );
        }
        const nextS = { ...prev, campaigns };
        void saveSettings(nextS).catch(() => undefined);
        return nextS;
      });
      showToast(
        due.length === 1
          ? `Campaña «${due[0].campaign.name}» insertada`
          : `${due.length} campañas insertadas en la lista`,
      );
    };

    check();
    const timer = window.setInterval(check, 15000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autopilotOn, active?.id, settings.campaigns]);

  // «¿Sigues ahí?»: en directo no se pregunta dentro del horario del programa;
  // pasados 10 min de su final (o a los 60 min si no tiene horario) sale el aviso,
  // y tras «Sigo», cada 15 min. Sin respuesta, fuera del LIVE y vuelve la automatización.
  const [liveCheck, setLiveCheck] = useState<{ deadline: number; total: number } | null>(null);
  const nextAskRef = useRef(Number.POSITIVE_INFINITY);
  const liveProgramOf = (s: Settings) => (s.programs ?? []).find((pr) => pr.id === s.liveProgramId) ?? null;
  useEffect(() => {
    if (settings.liveMode) nextAskRef.current = firstAsk(liveProgramOf(settingsRef.current), new Date());
    else {
      nextAskRef.current = Number.POSITIVE_INFINITY;
      setLiveCheck(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.liveMode, settings.liveProgramId]);
  useEffect(() => {
    const tick = () => {
      const s = settingsRef.current;
      const cfg = { ...LIVE_CHECK_DEFAULTS, ...(s.liveCheck ?? {}) };
      if (!s.liveMode || !cfg.enabled || s.stationMode === "workstation") return;
      const now = new Date();
      nextAskRef.current = nextAsk(liveProgramOf(s), now, nextAskRef.current);
      if (now.getTime() < nextAskRef.current) return;
      nextAskRef.current = Number.POSITIVE_INFINITY; // hasta que se conteste
      const secs = Math.max(10, cfg.seconds || 60);
      setLiveCheck((c) => c ?? { deadline: Date.now() + secs * 1000, total: secs });
    };
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const continueLive = useCallback(() => {
    setLiveCheck(null);
    const now = new Date();
    nextAskRef.current = nextAsk(liveProgramOf(settingsRef.current), now, now.getTime() + LIVE_CHECK_REPEAT_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const endLiveByCheck = useCallback(
    (timedOut: boolean) => {
      setLiveCheck(null);
      const s = settingsRef.current;
      if (!s.liveMode) return;
      updateSettings({ ...s, liveMode: false });
      const p = playerRef.current;
      if (p && !p.isPlaying) void next();
      showToast(
        timedOut
          ? "Nadie respondió a «¿Sigues ahí?»: fin del directo, vuelve la automatización"
          : "Directo terminado: vuelve la automatización",
      );
    },
    [updateSettings, next, showToast],
  );
  useEffect(() => {
    if (!liveCheck) return;
    const t = window.setTimeout(() => endLiveByCheck(true), Math.max(0, liveCheck.deadline - Date.now()));
    return () => window.clearTimeout(t);
  }, [liveCheck, endLiveByCheck]);

  // El aviso va en su propia ventana, siempre encima (del mezclador, del
  // navegador…). Si no se puede abrir, sale dentro de la principal.
  const [liveCheckInWindow, setLiveCheckInWindow] = useState(false);
  useEffect(() => {
    if (!liveCheck) {
      setLiveCheckInWindow(false);
      void closeLiveCheckWindow();
      return;
    }
    let cancelled = false;
    const program = liveProgramOf(settingsRef.current)?.name ?? "";
    void openLiveCheckWindow({ deadline: liveCheck.deadline, total: liveCheck.total, program }).then((ok) => {
      if (!cancelled) setLiveCheckInWindow(ok);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveCheck]);
  useEffect(() => {
    let off: (() => void) | undefined;
    void listen<{ action?: string }>("livecheck://answer", (e) => {
      if (e.payload?.action === "end") endLiveByCheck(false);
      else continueLive();
    }).then((u) => (off = u));
    return () => off?.();
  }, [endLiveByCheck, continueLive]);

  // Al quitar el LIVE, lo que debia sonar durante el directo no se recupera.
  const liveOffAt = useRef(0);
  const wasLive = useRef(settings.liveMode);
  useEffect(() => {
    if (wasLive.current && !settings.liveMode) liveOffAt.current = Date.now();
    wasLive.current = settings.liveMode;
  }, [settings.liveMode]);

  // Eventos de inserción: a la hora exacta, el sonido queda como siguiente.
  useEffect(() => {
    if (!active) return;
    const check = () => {
      const s = settingsRef.current;
      if (!s.eventsEnabled || s.liveMode || s.stationMode === "workstation") return;
      const now = new Date();
      const rowsNow = rowsRef.current;
      const playing = playingRowRef.current;
      const byId = new Map(tracksRef.current.map((t) => [t.id, t]));
      const currentId = playing >= 0 ? rowsNow[playing]?.id ?? "" : "";
      const fires: { event: StationEvent; key: string; at: number; slot: string }[] = [];

      for (const event of s.events) {
        if (!event.enabled || event.kind !== "insert") continue;
        if (isRandom(event)) {
          if (randomPool(event, tracksRef.current).length === 0) continue;
        } else if (isArchive(event)) {
          // La pista se prepara al dispararse (repetición del archivo)
        } else if (!event.trackId || !byId.has(event.trackId) || byId.get(event.trackId)?.disabled) continue;
        let latest: { at: number; key: string; slot: string } | null = null;
        for (const block of eventSchedules(event)) {
          for (const value of block.times.length > 0 ? block.times : [block.start ?? event.start]) {
            const minute = parseHM(value);
            if (minute === null) continue;
            const scheduled = new Date(now);
            scheduled.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
            let delta = now.getTime() - scheduled.getTime();
            if (delta < 0) {
              scheduled.setTime(scheduled.getTime() - DAY_MS);
              delta = now.getTime() - scheduled.getTime();
            }
            if (delta > EVENT_GRACE_MS) continue;
            if (scheduled.getTime() < liveOffAt.current) continue;
            if (!block.days.includes(dayIso(scheduled))) continue;
            const key = `${dayKey(scheduled)} ${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`;
            if (!latest || scheduled.getTime() > latest.at) {
              latest = {
                at: scheduled.getTime(),
                key,
                slot: `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`,
              };
            }
          }
        }
        if (!latest) continue;
        if (event.lastFired === latest.key) continue;
        const lock = `${event.id}|${latest.key}`;
        if (eventFiring.current.has(lock)) continue;
        eventFiring.current.add(lock);
        fires.push({ event, key: latest.key, at: latest.at, slot: latest.slot });
      }

      if (fires.length === 0) return;
      fires.sort((a, b) => a.at - b.at);

      const firedKeys = new Map<string, string>();
      const already: StationEvent[] = [];
      const queue: { event: StationEvent; key: string; trackId: string }[] = [];
      const queuedTracks = new Set<string>();
      const picks = new Map<string, { slot: string; trackId: string; at: number }>();
      const relaxedNotes: string[] = [];
      const nowPick = Date.now();
      for (const fire of fires) {
        firedKeys.set(fire.event.id, fire.key);
        if (isArchive(fire.event)) {
          launchEventRef.current?.(fire.event);
          continue;
        }
        let trackId = fire.event.trackId;
        if (isLatest(fire.event)) {
          const latest = pickLatest(fire.event, tracksRef.current);
          if (!latest) continue;
          trackId = latest.id;
        }
        if (isRandom(fire.event)) {
          const pick = pickRandom(
            fire.event,
            fire.slot,
            tracksRef.current,
            historyRef.current,
            nowPick,
            new Set([currentId, ...queuedTracks]),
          );
          if (!pick.track) continue;
          trackId = pick.track.id;
          picks.set(fire.event.id, { slot: fire.slot, trackId, at: nowPick });
          if (pick.relaxed.length > 0) relaxedNotes.push(`«${fire.event.name}»${relaxedText(pick)}`);
        }
        if (trackId === currentId) {
          already.push(fire.event);
          continue;
        }
        if (queuedTracks.has(trackId)) continue;
        queuedTracks.add(trackId);
        queue.push({ event: fire.event, key: fire.key, trackId });
      }

      const inserted: PendingInsert[] = [];
      if (queue.length > 0) {
        let base = playing >= 0 ? playing + 1 : 0;
        const metaByIndex = new Map<number, StreamMeta>();
        const insertedAt = new Set<number>();
        void mutateListRef.current(
          (ids) => {
            let copy = [...ids];
            for (const item of queue) {
              copy = copy.filter((id) => id !== item.trackId);
              const at = Math.max(0, Math.min(copy.length, base));
              copy.splice(at, 0, item.trackId);
              insertedAt.add(at);
              if (hasMeta(item.event.meta)) metaByIndex.set(at, item.event.meta!);
              base = at + 1;
            }
            return copy;
          },
          (_id, index) => metaByIndex.get(index) ?? null,
          (_id, index) => (insertedAt.has(index) ? TEMP_SLOT : undefined),
        );
        const nowMs = Date.now();
        for (const item of queue) {
          inserted.push({
            eventId: item.event.id,
            eventName: item.event.name,
            playlistId: active.id,
            trackId: item.trackId,
            deadline: nowMs + Math.max(0, item.event.maxWaitSecs) * 1000,
            onTimeout: item.event.onTimeout,
          });
        }
        setPendingInserts((prev) => {
          const ids = new Set(inserted.map((p) => p.eventId));
          return [...prev.filter((p) => !ids.has(p.eventId)), ...inserted];
        });
      }

      if (firedKeys.size > 0) {
        setSettings((prev) => {
          const events = prev.events.map((event) => {
            if (!firedKeys.has(event.id)) return event;
            const pick = picks.get(event.id);
            return {
              ...event,
              lastFired: firedKeys.get(event.id) ?? "",
              ...(pick ? { pickLog: logPick(event.pickLog, pick) } : {}),
            };
          });
          const nextSettings = { ...prev, events };
          void saveSettings(nextSettings).catch(() => undefined);
          return nextSettings;
        });
      }

      if (inserted.length === 1) {
        const wait = inserted[0];
        const limit = queue[0]?.event.maxWaitSecs ?? 0;
        const title = isRandom(queue[0].event) ? byId.get(wait.trackId)?.title : "";
        showToast(
          `Evento «${wait.eventName}»${title ? ` · ${title}` : ""}: a continuación${limit > 0 ? ` (máx. ${limit} s)` : ""}${relaxedNotes.length ? ` ${relaxedNotes[0].slice(relaxedNotes[0].indexOf("»") + 1)}` : ""}`,
        );
      } else if (inserted.length > 1) {
        showToast(`${inserted.length} eventos insertados en la lista`);
      } else if (already.length > 0) {
        showToast(`Evento «${already[0].name}»: ya está sonando`);
      }
    };

    check();
    const timer = window.setInterval(check, 15000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, settings.events, settings.eventsEnabled]);

  // Temporizador de las inserciones pendientes: si la pista actual no
  // termina a tiempo, se lanza o se cancela según el evento.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const pending = pendingInsertsRef.current;
      if (pending.length === 0) return;
      // Durante una emision de internet no se fuerza nada: espera a que termine.
      if (liveRunRef.current) return;
      const rowsNow = rowsRef.current;
      const playing = playingRowRef.current;
      const playlistId = activeIdRef.current;
      const now = Date.now();
      const keep: PendingInsert[] = [];
      const force: PendingInsert[] = [];
      const cancel: PendingInsert[] = [];

      for (const item of pending) {
        if (item.playlistId !== playlistId) continue;
        const index = rowsNow.findIndex((row) => row.id === item.trackId);
        if (index < 0) continue;
        if (playing >= 0 && index <= playing) continue;
        // «Siguiente canción»: espera lo que haga falta, sin cortar ni quitar.
        if (now < item.deadline || item.onTimeout === "next") {
          keep.push(item);
          continue;
        }
        if (item.onTimeout === "force") force.push(item);
        else cancel.push(item);
      }

      if (keep.length === pending.length) return;
      setPendingInserts(keep);

      for (const item of force) {
        const index = rowsRef.current.findIndex((row) => row.id === item.trackId);
        if (index >= 0) {
          playRowRef.current(index);
          showToast(`Evento «${item.eventName}» lanzado al aire`);
        }
      }
      if (cancel.length > 0) {
        const ids = new Set(cancel.map((item) => item.trackId));
        void mutateListRef.current((current) => current.filter((id) => !ids.has(id)));
        showToast(
          cancel.length === 1
            ? `Evento «${cancel[0].eventName}» cancelado: no llegó a tiempo`
            : `${cancel.length} eventos cancelados: no llegaron a tiempo`,
        );
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [showToast]);

  // Una inserción deja de estar pendiente en cuanto suena o se cambia de lista.
  useEffect(() => {
    if (pendingInserts.length === 0) return;
    const currentId = playingRow >= 0 ? rows[playingRow]?.id ?? "" : "";
    setPendingInserts((prev) => {
      const next = prev.filter((item) => {
        if (item.playlistId !== active?.id) return false;
        return item.trackId !== currentId;
      });
      return next.length === prev.length ? prev : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playingRow, rows, active?.id, pendingInserts.length]);

  // AutoDJ
  const setAutopilot = useCallback(
    (on: boolean) => updateSettings({ ...settings, autopilotEnabled: on }),
    [settings, updateSettings],
  );

  // Miniaturas monitorizadas: al marcar o quitar «Monitorizar» con la emisión
  // en marcha (o al arrancar una) se sincronizan sin cortar la emisión.
  const monitorFlagKey = useMemo(
    () =>
      (settings.video?.outputs ?? [])
        .map((o) => `${o.id}:${o.enabled && o.monitor ? 1 : 0}`)
        .join(","),
    [settings.video],
  );
  // Diagnóstico de las miniaturas (para saber por qué van negras, si van).
  useEffect(() => {
    if (!streamStatus?.running) return;
    const t = window.setInterval(() => {
      void fetchMonitorDiag()
        .then((d) => setMDiag(d))
        .catch(() => undefined);
    }, 3000);
    void fetchMonitorDiag().then((d) => setMDiag(d)).catch(() => undefined);
    return () => window.clearInterval(t);
  }, [streamStatus?.running]);
  useEffect(() => {
    if (!streamStatus?.running || !monitorFlagKey.includes(":1")) return;
    const t = window.setTimeout(() => {
      void syncStreamMonitors(settingsRef.current).catch(() => undefined);
    }, 700);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monitorFlagKey, streamStatus?.running]);

  // Evento «Franja AutoDJ» con limpiar: al asignarse la fuente (cambia el
  // alcance del AutoDJ, incluido el arranque manual) se quita lo que queda
  // por sonar de la lista activa; la canción en antena se respeta y el
  // relleno de abajo entra enseguida con la fuente nueva.
  const lastAutoScope = useRef<string | null>(null);
  const scopeGraceUntil = useRef(0);
  useEffect(() => {
    // Al abrir no es que empiece la franja: es que se cargan los ajustes (y
    // el reloj de eventos da su primera vuelta). Durante ese arranque el
    // alcance que salga es el punto de partida y no se limpia nada: antes se
    // borraba la lista (y con ella la canción donde se había quedado).
    if (!dataLoadedRef.current) {
      lastAutoScope.current = null;
      return;
    }
    if (lastAutoScope.current === null) {
      lastAutoScope.current = autoScopeKey;
      scopeGraceUntil.current = Date.now() + 20000;
      return;
    }
    const changed = lastAutoScope.current !== autoScopeKey;
    lastAutoScope.current = autoScopeKey;
    if (!changed || Date.now() < scopeGraceUntil.current) return;
    const event = activeAutoEventRef.current;
    if (!event?.clearList) return;
    const playing = playingRowRef.current;
    // Se quedan lo ya emitido, lo que suena y las inserciones de otros eventos
    // que esperan su turno (boletines, cuñas); solo se va lo que quedaba por
    // sonar. Antes se borraba todo menos la canción en antena (también el
    // historial) y la posición de la que suena se descolocaba.
    const pendingIds = new Set(
      pendingInsertsRef.current.filter((p) => p.playlistId === activeIdRef.current).map((p) => p.trackId),
    );
    if (nextPickRef.current && nextPickRef.current.listId === activeIdRef.current) {
      // La fila elegida a mano deja de existir; lo nuevo manda.
      setNextPick(null);
    }
    void mutateListRef.current((ids) => ids.filter((id, i) => i <= playing || pendingIds.has(id)));
  }, [autoScopeKey]);

  useEffect(() => {
    if (!autopilotOn || !active) return;
    // Mientras se arrastra no se añade nada: la lista no cambia bajo el puntero.
    if (isDragging()) return;
    const upComing = rows.length - (playingRow >= 0 ? playingRow + 1 : 0);
    if (upComing >= settings.autopilotMinUpcoming) return;
    if (topupBusy.current) return;
    topupBusy.current = true;
    const need = Math.max(1, settings.autopilotFillTo - Math.max(0, upComing));
    const scope = autoScopeRef.current;
    // Solo cuenta lo que suena y lo que queda: las ya emitidas que siguen en
    // la lista no deben agotar la lista del evento. Antes, con cientos de
    // canciones emitidas en la lista, las de una lista pequeña (o la del
    // evento al cabo de unas horas) quedaban «ya usadas» y el AutoDJ caía a
    // toda la biblioteca: parecía que el evento no cambiaba nada.
    const fromRow = Math.max(0, playingRow);
    void autoPick(
      rows.slice(fromRow).map((r) => r.id),
      need,
      scope?.kind,
      scope?.id,
    )
      .then((picked) => {
        if (picked.length > 0) {
          setAutoIds((prev) => {
            const nextSet = new Set(prev);
            for (const id of picked) nextSet.add(id);
            return nextSet;
          });
          const quedan = new Set(playlistsRef.current.find((p) => p.id === activeIdRef.current)?.trackIds ?? []);
          guardaAutoEn(activeIdRef.current, [...new Set([...(autoEnRef.current[activeIdRef.current] ?? []).filter((x) => quedan.has(x)), ...picked])]);
          void mutateList((ids) => {
            const copy = [...ids];
            // Posición real de la que suena (no la primera vez que sale su id:
            // una cuña puede estar varias veces en la lista).
            let pIdx = playingRowRef.current >= 0 ? rowToPos(ids, tracksRef.current, playingRowRef.current) : -1;
            const playingId = pIdx >= 0 ? ids[pIdx] : undefined;
            for (const id of picked) {
              if (id === playingId || copy.slice(pIdx + 1).includes(id)) continue; // ya está por sonar
              // Estaba entre las emitidas: se mueve al final (una lista no repite pistas).
              const at = copy.indexOf(id);
              if (at >= 0 && at < pIdx) {
                copy.splice(at, 1);
                pIdx--;
              }
              copy.push(id);
            }
            return copy;
          });
        }
      })
      .catch((e) => showToast(`AutoDJ: ${String(e)}`))
      .finally(() => {
        topupBusy.current = false;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autopilotOn, playingRow, rows, settings, autoScopeKey]);

  // Horas estimadas de emisión de cada pista pendiente
  const songEndsAt = useEndsAt();
  const estStart = useMemo(() => {
    const out: string[] = new Array(rows.length).fill("");
    if (rows.length === 0) return out;
    const current = playingRow; // -1 = parado
    let t = current >= 0 ? songEndsAt : Date.now();
    const hour = new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit" });
    for (let i = 0; i < rows.length; i++) {
      if (i > current) {
        out[i] = hour.format(t);
        t += rows[i].durationSecs * 1000;
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, playingRow, songEndsAt, playingRow < 0 ? nowTick : 0]);

  // ---- API compatible con RadioBOSS (ngradio.es) ----
  // Configuracion: los oyentes salen de las propias emisiones Icecast
  // (activas; si no hay ninguna activa, de todas), cada una con sus
  // estadisticas opcionales por si el servidor las da en otro puerto.
  useEffect(() => {
    const api = settings.api;
    if (!api) return;
    const all = settings.streaming.icecast.filter((x) => x.host.trim());
    const from = (list: IcecastStream[]) => list.flatMap((x) => icecastStatsSource(x) ?? []);
    // Si las emisiones activas no dan oyentes (p. ej. solo SRT hacia StreamCore),
    // se usan las desactivadas que tienen las estadísticas «de otro servidor»
    // (el Icecast de StreamCore sigue contando aunque ya no se le mande audio).
    let icecastSources = from(all.filter((x) => x.enabled));
    if (!icecastSources.length) icecastSources = from(all.filter((x) => icecastStats(x).mode === "other"));
    if (!icecastSources.length && !all.some((x) => x.enabled)) icecastSources = from(all);
    const icecastStatusUrl = icecastSources.map((x) => `${x.base}/status-json.xsl`).join("\n");
    const icecastMounts = icecastSources.map((x) => x.mount);
    void apiApply({ ...api, icecastStatusUrl, icecastMounts, icecastSources } as typeof api).catch(() => undefined);
  }, [settings.api, settings.streaming.icecast]);

  // Estado de la emision: en cada cambio y cada 2 s (la API extrapola la posicion).
  const streamStatusRef = useRef<StreamStatus | null>(null);
  const pausedNowRef = useRef(paused);
  pausedNowRef.current = paused;
  const publishApiState = useCallback(() => {
    if (!settingsRef.current.api?.enabled) return;
    const idx = playingRowRef.current;
    const list = rowsRef.current;
    const byId = new Map(tracksRef.current.map((t) => [t.id, t]));
    const toPub = (id: string | undefined) => {
      const t = id ? byId.get(id) : undefined;
      return t
        ? { id: t.id, artist: t.artist, title: t.title, album: t.album, file: t.file, durationSecs: effectiveDuration(t), cover: t.cover }
        : null;
    };
    const lr = liveRunRef.current;
    const liveNowMs = Date.now();
    const s = settingsRef.current;
    const program = s.liveMode
      ? (s.programs ?? []).find((p) => p.id === s.liveProgramId) ?? null
      : null;
    const programCurrent = program
      ? {
          id: `live:program:${program.id}`,
          artist: program.subtitle ?? "",
          title: program.name ?? "",
          album: program.album ?? "",
          file: "",
          durationSecs: 0,
          cover: program.cover ?? "",
        }
      : null;
    const current = lr
      ? {
          id: `live:${lr.eventId}`,
          artist: lr.meta.artist,
          title: lr.meta.title,
          album: lr.meta.album,
          file: "",
          durationSecs: (lr.endsAt - lr.startedAt) / 1000,
          cover: lr.meta.cover,
        }
      : programCurrent ?? (idx >= 0 ? toPub(list[idx]?.id) : null);
    const isProgram = !lr && programCurrent !== null;
    const pos = lr
      ? { cur: Math.max(0, (liveNowMs - lr.startedAt) / 1000), total: (lr.endsAt - lr.startedAt) / 1000 }
      : isProgram
        ? { cur: 0, total: 0 }
        : exactPosRef.current;
    void apiPublish({
      state: !current ? "stop" : lr || isProgram ? "play" : pausedNowRef.current ? "pause" : "play",
      posMs: current ? Math.max(0, pos.cur * 1000) : 0,
      lenMs: current ? Math.max(0, pos.total * 1000) : 0,
      current,
      next: (() => {
        const pick = nextPickRef.current;
        if (pick) {
          const pl = playlistsRef.current.find((p) => p.id === pick.listId);
          return toPub(rowsOf(pl, tracksRef.current)[pick.index]?.id);
        }
        return idx >= 0 ? toPub(list[idx + 1]?.id) : null;
      })(),
      queue: list.flatMap((r) => toPub(r.id) ?? []),
      currentIndex: isProgram ? -1 : idx,
      castTitle: isProgram ? liveTextRef.current ?? "" : nowPlayingTextRef.current ?? "",
      volume: settingsRef.current.masterVolume ?? 1,
      listName: playlistsRef.current.find((pl) => pl.id === activeIdRef.current)?.name ?? "",
      scheduler: settingsRef.current.eventsEnabled !== false && !settingsRef.current.liveMode,
      live: !!settingsRef.current.liveMode,
      liveProgram: settingsRef.current.liveMode
        ? (settingsRef.current.programs ?? []).find((p) => p.id === settingsRef.current.liveProgramId)?.name ?? ""
        : "",
      encoders: (() => {
        const st = streamStatusRef.current;
        return settingsRef.current.streaming.icecast.map((c) => {
          const out = st?.outputs.find((o) => o.id === `icecast:${c.id}`);
          const status = !c.enabled ? "off" : st?.running && out?.running ? "active" : "idle";
          return {
            name: c.name || `${c.host}:${c.port}${c.mount}`,
            status,
            error: c.enabled && st?.running && !out?.running ? (st?.lastError ?? "") : "",
            host: c.host,
            port: c.port,
            mount: c.mount,
            tls: c.tls,
            codec: c.codec,
            bitrateKbps: c.bitrateKbps,
            sampleRate: c.sampleRate,
            channels: c.channels,
            public: c.public,
            enabled: c.enabled,
          };
        });
      })(),
    }).catch(() => undefined);
  }, []);
  useEffect(() => {
    publishApiState();
  }, [
    playingRow,
    paused,
    rows,
    tracks,
    nextPick,
    publishApiState,
    liveRun,
    settings.liveMode,
    settings.liveProgramId,
    settings.programs,
    settings.liveTemplate,
    settings.nowPlayingTemplate,
  ]);
  useEffect(() => {
    const t = window.setInterval(publishApiState, 2000);
    return () => window.clearInterval(t);
  }, [publishApiState]);

  // Notificaciones: cambio de cancion (CURRENTSONG / LIVE).
  useEffect(() => {
    if (!nowPlayingText && !liveText) return;
    void notifyFire("track", {
      currentsong: nowPlayingText ?? "",
      live: liveText ?? "",
      live_mode: settingsRef.current.liveMode ? "1" : "0",
      state: settingsRef.current.liveMode ? "on" : "off",
      program: liveProgram?.name ?? "",
      artist: liveProgram?.subtitle ?? songFields?.artist ?? "",
      title: liveProgram?.name ?? songFields?.title ?? "",
      album: liveProgram?.album ?? songFields?.album ?? "",
      file: liveProgram ? "" : nowPlayingTrack?.file ?? "",
      duration: liveProgram || !nowPlayingTrack?.durationSecs ? "" : String(Math.round(effectiveDuration(nowPlayingTrack))),
    }).catch(() => undefined);
  }, [nowPlayingText, liveText, songFields, nowPlayingTrack, liveProgram]);

  // Notificaciones del modo LIVE y del cambio de programa (pesan mas que la cancion).
  const liveNotifyRef = useRef<{ live: boolean; program: string } | null>(null);
  useEffect(() => {
    const prev = liveNotifyRef.current;
    const cur = { live: !!settings.liveMode, program: settings.liveProgramId ?? "" };
    liveNotifyRef.current = cur;
    if (!prev) return; // al abrir la app no se avisa
    const vars = {
      text: (cur.live ? liveText : nowPlayingText) ?? "",
      live: liveText ?? "",
      currentsong: nowPlayingText ?? "",
      state: cur.live ? "on" : "off",
      program: selectedProgram?.name ?? "",
      title: cur.live ? selectedProgram?.name ?? "" : songFields?.title ?? "",
      artist: cur.live ? selectedProgram?.subtitle ?? "" : songFields?.artist ?? "",
      message: cur.live ? `LIVE: ${selectedProgram?.name ?? ""}` : "LIVE desactivado",
    };
    if (prev.live !== cur.live) void notifyFire("live", vars).catch(() => undefined);
    else if (cur.live && prev.program !== cur.program)
      void notifyFire("program", { ...vars, message: `Programa: ${selectedProgram?.name ?? ""}` }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.liveMode, settings.liveProgramId]);

  // Estado de la emision (API y notificaciones): servidor conectado / caido.
  const streamWasRef = useRef<boolean | null>(null);
  const needsServerStatus =
    !!settings.api?.enabled ||
    !!settings.notifications?.some((n) => n.enabled && n.events.includes("server"));
  useEffect(() => {
    if (!needsServerStatus) return;
    const t = window.setInterval(() => {
      void getStreamStatus()
        .then((st) => {
          streamStatusRef.current = st;
          if (!settingsRef.current.notifications?.some((n) => n.enabled && n.events.includes("server"))) return;
          const prev = streamWasRef.current;
          streamWasRef.current = st.running;
          if (prev !== null && prev !== st.running) {
            void notifyFire("server", { message: st.running ? "conectado" : "desconectado" }).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(t);
  }, [needsServerStatus]);

  // ---- ventanas de herramientas (Ajustes...) ----
  const [studioPfl, setStudioPfl] = useState<string[]>([]);
  const [touchPfl, setTouchPfl] = useState<string[]>([]);
  const touchKeys = touchOwnPfl ? touchPfl : studioPfl;
  // Canal(es) de la consola que reciben el cue: su PFL va también en la barra del cue.
  const cueKeys = (settings.mixerChannels ?? [])
    .filter((c) => c.input?.kind === "app" && c.input.app === "preview")
    .map((c) => `ch:${c.id}`);
  const bridgeRef = useRef<Record<string, (...args: never[]) => unknown>>({});
  bridgeRef.current = {
    // Vídeo de cartela: se prepara aquí para que siga aunque se cierre Ajustes.
    programScreen: (id: string, path: string) => {
      void importProgramVideo(id, path)
        .then((image) => {
          const cur = settingsRef.current;
          const old = cur.programs?.find((p) => p.id === id);
          if (!old) return deleteProgramCover(image);
          updateSettings({ ...cur, programs: (cur.programs ?? []).map((p) => (p.id === id ? { ...p, image } : p)) });
          showToast(`Cartela en vídeo de «${old.name}» lista`);
          if (old.image) return deleteProgramCover(old.image);
        })
        .catch((e) => showToast(`No se pudo preparar el vídeo de la cartela: ${String(e)}`));
    },
    actionImage: (data: string) => saveActionImage(String(data)),
    prompterGet: () => ({ ...prompterRef.current, now: Date.now() }),
    prompterDo: (a: PrompterAction) => ({ ...prompterDo(a), now: Date.now() }),
    getState: () => ({ settings, studio, callMuted, streaming: !!streamStatus?.running, streamStatus, streamBusy, pfl: studioPfl, touchPfl: touchKeys }),
    restartStreaming: () => void restartStreaming(),
    streamGroup: (group: "audio" | "video", on: boolean) => void setStreamGroup(group, on),
    updateSettings: (s: Settings) => updateSettings(s),
    patchSettings: (p: SettingsPatch) => updateSettings(applyPatch(settingsRef.current, p)),
    chooseMusicFolder: () => chooseMusicFolder(),
    chooseLogo: () => chooseLogo(),
    chooseNowPlayingFile: () => chooseNowPlayingFile(),
    chooseLiveFile: () => chooseLiveFile(),
    writeNowPlayingNow: () => writeNowPlayingNow(),
    removeLogo: () => removeLogo(),
    importForCampaign: () => importForCampaign(),
    launchEvent: (event: StationEvent) => launchEvent(event),
    muteCaller: (muted: boolean) => muteCaller(muted),
    refreshLibrary: () => refreshTracksAndBlocks(),
    // Fusionar duplicados: la biblioteca, las listas guardadas y el historial
    // los cambia el motor; aquí se pasan a la que queda las listas abiertas,
    // las campañas y los eventos.
    mergeTracks: async (keep: string, drop: string[], picks: Record<string, string>) => {
      const res = await mergeTracksApi(keep, drop, picks);
      const gone = new Set(drop.filter((d) => d !== keep));
      const fix = (id: string) => (gone.has(id) ? keep : id);
      setPlaylists((prev) =>
        prev.map((p) => (p.trackIds.some((id) => gone.has(id)) ? { ...p, trackIds: p.trackIds.map(fix) } : p)),
      );
      const touches =
        settings.campaigns.some((c) => c.trackIds.some((id) => gone.has(id))) ||
        settings.events.some((e) => gone.has(e.trackId) || (e.pickLog ?? []).some((x) => gone.has(x.trackId)));
      if (touches) {
        updateSettings({
          ...settings,
          campaigns: settings.campaigns.map((c) => ({ ...c, trackIds: c.trackIds.map(fix) })),
          events: settings.events.map((e) => ({
            ...e,
            trackId: fix(e.trackId),
            pickLog: (e.pickLog ?? []).map((x) => ({ ...x, trackId: fix(x.trackId) })),
          })),
        });
      }
      await refreshTracksAndBlocks();
      return res;
    },
    pickFiles: () => pickFiles(),
    playPreview: async (file: string, start: number, end: number) => {
      const mixer = mixerRef.current;
      if (!mixer) throw new Error("La consola todavía no está lista");
      await mixer.playPreview(
        file,
        start,
        end,
        (pos) => void emitEvent("preview://pos", pos),
        () => void emitEvent("preview://end"),
      );
    },
    stopPreview: () => mixerRef.current?.stopPreview(),
    liveVolume: (v: number) => {
      const p = playerRef.current;
      p?.setVolume(v);
      if (p instanceof NativePlayer) mixerRef.current?.setMasterVolume(v);
    },
    avsyncMeasure: () => midePorWebcam(30, false),
    avsyncClap: () => invoke("avsync_palmada", { micId: settingsRef.current.avSync?.micId ?? "" }),
    liveGain: (key: string, db: number) => {
      mixerRef.current?.setLiveGain(key, db);
      const p = playerRef.current;
      if (p instanceof NativePlayer) p.liveGain(key, db);
    },
    // PFL del estudio (la escucha por los cascos o la tarjeta de preescucha).
    pfl: (keys: string[]) => setStudioPfl(Array.isArray(keys) ? keys.map(String) : []),
    // El de la pantalla táctil: el suyo, o el del estudio si comparten escucha.
    touchPfl: (keys: string[]) => (touchOwnPfl ? setTouchPfl : setStudioPfl)(Array.isArray(keys) ? keys.map(String) : []),
    // Medidores: los pide cada consola abierta (la ventana de la consola y
    // cada mando del iPad, que repite la petición cada pocos segundos).
    meters: (on: boolean, who = "local") => {
      const now = Date.now();
      const m = meterUsersRef.current;
      if (on) m.set(who, now);
      else m.delete(who);
      for (const [k, t] of m) if (k !== "local" && now - t > 20000) m.delete(k);
      const any = m.size > 0;
      setMetersOn(any);
      const p = playerRef.current;
      if (p instanceof NativePlayer) p.setMeters(any);
    },
    // Mando (iPad): el directo (playlist, programas y transporte) como en Studio.
    mandoLive: () => mandoLiveRef.current,
    // Playlist del mando: busca en lo que usa ahora el AutoDJ (su lista, las
    // marcadas en Música o toda la biblioteca), con el mismo filtro que él.
    mandoSource: (q: string, limit = 60) => {
      const s = settingsRef.current;
      const scope = autoScopeRef.current;
      const known = (id: string) => blocksRef.current.some((b) => b.id === id);
      const ids =
        scope?.kind === "library" ? [] : scope?.id ? [scope.id] : s.defaultBlockId && known(s.defaultBlockId) ? [s.defaultBlockId] : (s.autoBlocks ?? []).filter(known);
      const from = new Set(ids);
      const names = ids.map((id) => blocksRef.current.find((b) => b.id === id)?.name ?? "");
      const intro = s.intros?.blockId ?? "";
      const rotates = (t: Track) => !t.mediaType || t.mediaType === "music" || (s.mediaTypes ?? []).find((m) => m.id === t.mediaType)?.autodj !== false;
      const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const words = fold(String(q ?? "")).split(/\s+/).filter(Boolean);
      const queued = new Set(rowsRef.current.slice(Math.max(0, playingRowRef.current)).map((r) => r.id));
      const max = Math.max(1, Math.min(2000, Number(limit) || 60));
      let all = 0;
      let total = 0;
      const hits: { id: string; title: string; artist: string; cover: string; durationSecs: number; queued: boolean }[] = [];
      for (const t of tracksRef.current) {
        if (t.disabled || t.missing) continue;
        if (from.size ? !t.blocks.some((b) => from.has(b)) : !rotates(t)) continue;
        if (intro && !from.has(intro) && t.blocks.includes(intro)) continue;
        all++;
        if (words.length) {
          const hay = fold(`${t.title} ${t.artist} ${t.album} ${t.genre}`);
          if (!words.every((w) => hay.includes(w))) continue;
        }
        total++;
        if (hits.length < max) hits.push({ id: t.id, title: t.title, artist: t.artist, cover: t.cover ?? "", durationSecs: effectiveDuration(t), queued: queued.has(t.id) });
      }
      const name = !names.length ? "Toda la biblioteca" : names.length > 2 ? `${names.length} listas del AutoDJ` : names.join(" y ");
      return { name, all, total, hits };
    },
    // Biblioteca del iPad: busca por título, artista o álbum (sin acentos).
    mandoSearch: (q: string, limit = 80, carts = false) => {
      const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const words = fold(String(q ?? "")).split(/\s+/).filter(Boolean);
      const out: { id: string; title: string; artist: string; album: string; cover: string; durationSecs: number }[] = [];
      // Para las acciones: antes las cuñas, jingles y programas que la música.
      const spoken = (t: Track) => !!t.mediaType && t.mediaType !== "music";
      const all = carts ? [...tracksRef.current.filter(spoken), ...tracksRef.current.filter((t) => !spoken(t))] : tracksRef.current;
      for (const t of all) {
        if (t.disabled || t.missing) continue;
        if (words.length) {
          const hay = fold(`${t.title} ${t.artist} ${t.album} ${t.genre}`);
          if (!words.every((w) => hay.includes(w))) continue;
        }
        out.push({ id: t.id, title: t.title, artist: t.artist, album: t.album, cover: t.cover ?? "", durationSecs: effectiveDuration(t) });
        if (out.length >= Math.min(300, Number(limit) || 80)) break;
      }
      return out;
    },
    openSettings: (tab?: SettingsTab) => openSettings(tab),
    mandoDo: async (what: string, a: unknown[] = []) => {
      const n = (i: number) => Number(a[i] ?? -1);
      const confirmed = async (fn: () => Promise<void> | void) => {
        confirmBypass.on = true;
        try {
          await fn();
        } finally {
          confirmBypass.on = false;
        }
      };
      switch (what) {
        case "view": return setViewId(String(a[0] ?? ""));
        case "play": return playViewRow(n(0));
        case "next-row": return setNextRow(n(0));
        case "clear-next": return setNextPick(null);
        case "reorder": return reorderRow(n(0), n(1));
        case "remove": return removeRow(n(0));
        // ---- Playlist del mando: siempre la lista que suena, se vea la que se vea en Studio.
        case "pl-remove": {
          // La lista puede haberse movido desde que se pintó: manda la canción.
          const id = String(a[1] ?? "");
          const list = rowsRef.current;
          let i = n(0);
          if (list[i]?.id !== id) i = list.findIndex((r, k) => r.id === id && k > playingRowRef.current);
          if (i < 0) throw new Error("Esa canción ya no está en la lista");
          if (i === playingRowRef.current) {
            setRemoveAfter({ listId: activeIdRef.current, trackId: id });
            return { row: i };
          }
          await mutateList((ids) => {
            const k = rowToPos(ids, tracksRef.current, i);
            return ids.filter((_, x) => x !== k);
          });
          return { row: i };
        }
        case "pl-restore":
        case "pl-add": {
          const t = tracksRef.current.find((x) => x.id === String(a[0] ?? ""));
          if (!t || t.disabled || t.missing) throw new Error("Esa canción ya no se puede emitir");
          if (!activeIdRef.current) throw new Error("No hay ninguna lista en Studio");
          const playing = playingRowRef.current;
          if (rowsRef.current[playing]?.id === t.id) throw new Error("Es la que está sonando");
          const at = what === "pl-restore" ? Math.max(playing + 1, n(1)) : a[1] === "next" ? playing + 1 : rowsRef.current.length;
          // «Siguiente» manda sobre la que se hubiera elegido a mano en Studio.
          if (what === "pl-add" && a[1] === "next") setNextPick((nextPickRef.current = null));
          await mutateList((ids) => placeIds(ids, [t.id], rowToPos(ids, tracksRef.current, at), activeIdRef.current));
          return { title: t.title, artist: t.artist };
        }
        case "pl-random": {
          if (!activeIdRef.current) throw new Error("No hay ninguna lista en Studio");
          const scope = autoScopeRef.current;
          const from = Math.max(0, playingRowRef.current);
          const [id] = await autoPick(rowsRef.current.slice(from).map((r) => r.id), 1, scope?.kind, scope?.id);
          const t = tracksRef.current.find((x) => x.id === id);
          if (!t) throw new Error("El AutoDJ no encuentra ninguna canción que poner");
          const next = a[0] === "next";
          if (next) setNextPick((nextPickRef.current = null));
          await mutateList((ids) =>
            placeIds(ids, [t.id], rowToPos(ids, tracksRef.current, next ? playingRowRef.current + 1 : rowsRef.current.length), activeIdRef.current),
          );
          setAutoIds((prev) => new Set(prev).add(t.id));
          return { title: t.title, artist: t.artist };
        }
        case "generate": return void generateView();
        case "loop": {
          if (!view) return;
          return void mutateById(view.id, (ids) => ids, undefined, undefined, { loop: !view.loop });
        }
        case "new": return void newPlaylist();
        case "rename": return renamePlaylist(String(a[0] ?? ""));
        case "clear-list": return confirmed(clearActivePlaylist);
        case "remove-list": return confirmed(removeActivePlaylist);
        case "toggle-block": return toggleRowBlock(String(a[0] ?? ""), String(a[1] ?? ""));
        case "talk": return setTalk(!!a[0]);
        case "scene": {
          const k = String(a[0] ?? "");
          return recallScene(k);
        }
        case "scene-new": {
          if (!talkReady(settingsRef.current)) throw new Error("Configura el botón HABLAR en Studio: Ajustes › Botón HABLAR.");
          return updateSettings(addScene(settingsRef.current, String(a[0] ?? "")));
        }
        case "scene-rename": return updateSettings(renameScene(settingsRef.current, String(a[0] ?? ""), String(a[1] ?? "")));
        case "scene-delete": return updateSettings(deleteScene(settingsRef.current, String(a[0] ?? "")));
        case "scene-protect": return updateSettings(protectScene(settingsRef.current, String(a[0] ?? ""), !!a[1]));
        case "scene-fx": {
          const [scene, key, kind, id] = a.map((x) => String(x ?? ""));
          if (!(kind in FX_NAMES)) throw new Error("Efecto desconocido");
          return updateSettings(setSceneFx(settingsRef.current, scene, key, kind as FxKind, id, scene === currentScene(settingsRef.current)));
        }
        case "action": return void lanzaAccion(String(a[0] ?? ""));
        case "act-add": return putInList(viewIdRef.current, { uid: newActUid(), actionId: String(a[0] ?? "") }, n(1));
        case "act-move": return putInList(viewIdRef.current, { uid: String(a[0] ?? ""), actionId: "" }, n(1));
        case "sug": {
          const [que, x] = a;
          if (que === "auto") return onSuggest.auto(!!x);
          if (que === "ask" || que === "close") return onSuggest[que]();
          if (que === "cue" || que === "next" || que === "drop") return onSuggest[que](String(x ?? ""));
          return;
        }
        case "act-remove": return dropAct(viewIdRef.current, String(a[0] ?? ""));
        case "action-stop": return stopAction();
        // Mando táctil: la página no puede mover su ventana, lo pide aquí.
        case "touch-full": return touchFull(!!a[0]);
        case "touch-pfl": return setTouch({ pflDeviceId: String(a[0] ?? "") });
        case "touch-wall": return setTouch({ cursorWall: !!a[0] });
        case "actions-save": return updateSettings({ ...settingsRef.current, actions: (Array.isArray(a[0]) ? a[0] : []) as StudioAction[] });
        // Desde la Librería: abrir el editor de metadatos en la ventana principal.
        case "edit-meta": {
          setPendingEdit({ id: String(a[0] ?? ""), n: Date.now() });
          void getCurrentWindow().unminimize().catch(() => undefined);
          void getCurrentWindow().setFocus().catch(() => undefined);
          return;
        }
        // Quitar la siguiente de la lista (el AutoDJ rellena cuando quedan pocas).
        case "discard-next": {
          const pick = nextPickRef.current;
          if (pick) {
            setNextPick(null);
            return void mutateById(pick.listId, (ids) => {
              const k = rowToPos(ids, tracksRef.current, pick.index);
              return ids.filter((_, x) => x !== k);
            });
          }
          const i = playingRowRef.current + 1;
          if (playingRowRef.current < 0 || i >= rowsRef.current.length) return;
          return void mutateList((ids) => {
            const k = rowToPos(ids, tracksRef.current, i);
            return ids.filter((_, x) => x !== k);
          });
        }
        // Cue desde el iPad: suena por el canal del cue de Studio.
        case "cue-row": return previewRow(n(0));
        case "cue-track": {
          const t = tracksRef.current.find((x) => x.id === String(a[0] ?? ""));
          return t ? startPreview(t) : undefined;
        }
        case "cue-toggle": return togglePreview();
        case "cue-stop": return stopPreview();
        case "cue-seek": return seekPreview(Number(a[0] ?? 0));
        // Biblioteca del iPad: a la lista que se ve, en `at` (-1 = detrás de la que suena, o al final).
        case "add": {
          const id = String(a[0] ?? "");
          let at = n(1);
          if (at < 0) {
            const air = viewIdRef.current === activeIdRef.current;
            at = air && playingRowRef.current >= 0 ? playingRowRef.current + 1 : viewRowsRef.current.length;
          }
          return dropTrackAt(id, at);
        }
        case "toggle-play": return void togglePlay();
        case "next": return void next();
        case "prev": return void prev();
        case "seek": return seek(n(0));
        case "autopilot": return setAutopilot(!!a[0]);
        case "rotation": return chooseRotationRef.current(String(a[0] ?? ""));
        case "fade": return updateSettings({ ...settings, fadeSeconds: n(0) });
        case "program": return updateSettings({ ...settings, liveProgramId: String(a[0] ?? "") });
        case "live": return updateSettings({ ...settings, liveMode: !!a[0] });
        case "liveCheck": return a[0] === "end" ? endLiveByCheck(false) : continueLive();
        default: throw new Error(`Orden del mando desconocida: ${what}`);
      }
    },
    // Mando (iPad): órdenes al núcleo que la consola necesita, solo estas.
    remoteInvoke: (cmd: string, args: Record<string, unknown>) => {
      if (!REMOTE_INVOKE.has(cmd)) throw new Error(`Orden no disponible en el mando: ${cmd}`);
      // La escucha del estudio solo la cambia el estudio.
      if (cmd === "engine_pfl" && ["studio", "tactil"].includes(String(args?.id ?? ""))) throw new Error("La escucha del estudio no se cambia desde el mando");
      return invoke(cmd, args);
    },
  };
  useEffect(() => {
    const off = serveMain(() => bridgeRef.current);
    return () => {
      void off.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    publishState({ settings, studio, callMuted, streaming: !!streamStatus?.running, streamStatus, streamBusy, pfl: studioPfl, touchPfl: touchKeys });
  }, [settings, studio, callMuted, streamStatus, streamBusy, studioPfl, touchKeys]);
  // PFL del estudio al motor (también al arrancarlo de nuevo).
  useEffect(() => {
    const p = playerRef.current;
    // La escucha del estudio siempre lleva el Master si no hay PFL pulsado (sin opción).
    if (p instanceof NativePlayer) p.setPfl("studio", studioPfl, true);
  }, [studioPfl, native]);
  useEffect(() => {
    const p = playerRef.current;
    if (touchOwnPfl && p instanceof NativePlayer) p.setPfl("tactil", touchPfl, true);
  }, [touchPfl, touchOwnPfl, native]);
  // ---- chat de NGRADIO: acoplado aqui o en su ventana ----
  const chatCfg = settings.chat ?? DEFAULT_SETTINGS.chat;
  useEffect(() => {
    if (chatCfg.enabled && chatCfg.floating) {
      void openToolWindow("chat");
    } else {
      void WebviewWindow.getByLabel("chat").then((w) => w?.destroy()).catch(() => undefined);
    }
  }, [chatCfg.enabled, chatCfg.floating]);
  const setChat = useCallback(
    (patch: Partial<typeof chatCfg>) =>
      updateSettings({ ...settingsRef.current, chat: { ...(settingsRef.current.chat ?? DEFAULT_SETTINGS.chat), ...patch } }),
    [updateSettings],
  );

  // ---- video: lo que suena, para la vista previa y la ventana de emision ----
  const videoSource = useCallback((): VideoState | null => {
    const s = settingsRef.current;
    const vs = s.videoScreen ?? DEFAULT_SETTINGS.videoScreen;
    let program: VideoState | null = null;
    // Programa en directo: su cartela o su portada salen cuando no hay señal de vídeo.
    const onAirProgram = s.liveMode ? s.programs?.find((p) => p.id === s.liveProgramId) : undefined;
    const vacio: VideoState = {
      trackId: onAirProgram ? `program:${onAirProgram.id}` : "",
      file: "",
      isVideo: false,
      pos: 0,
      playing: false,
      title: "",
      artist: "",
      cover: "",
      audioMode: vs.audioMode,
      logo: s.logoPath ?? "",
      stationName: s.radioName ?? "",
    };
    const lr = liveRunRef.current;
    if (lr) {
      program = {
        trackId: `live:${lr.eventId}`,
        file: "",
        isVideo: false,
        pos: 0,
        playing: true,
        title: lr.meta.title,
        artist: lr.meta.artist,
        cover: lr.meta.cover,
        audioMode: vs.audioMode,
        logo: s.logoPath ?? "",
        stationName: s.radioName ?? "",
      };
    } else {
      const idx = playingRowRef.current;
      const row = idx >= 0 ? rowsRef.current[idx] : undefined;
      const t = row ? tracksRef.current.find((x) => x.id === row.id) : undefined;
      if (row && t) {
        program = {
          trackId: t.id,
          file: t.file,
          isVideo: isVideoFile(t.file),
          music: inMusic(t.mediaType),
          pos: Math.max(0, t.trimStart || 0) + exactPosRef.current.cur,
          playing: !pausedNowRef.current,
          title: row.title || t.title,
          artist: row.artist || t.artist,
          cover: row.cover || t.cover,
          audioMode: vs.audioMode,
          logo: s.logoPath ?? "",
          stationName: s.radioName ?? "",
        };
      }
    }
    if (vs.source === "capture") {
      const input = s.video.inputs.find(
        (item) =>
          item.id === vs.captureInputId &&
          (item.kind === "capture" || item.kind === "ndi") &&
          item.enabled &&
          item.source.trim() !== "",
      );
      if (input) {
        // AUTO: la cámara solo sale con Habla abierto (cerrado, queda preparada).
        const standby = !!vs.autoTalk && !s.talkActive;
        const base = withProgram(program ?? { ...vacio, trackId: `capture:${input.id}` }, onAirProgram, vs.songCorner);
        return {
          ...base,
          trackId: standby ? base.trackId : `capture:${input.id}`,
          programTrackId: program?.trackId ?? "",
          mirror: vs.mirror ?? false,
          captureFallback: "program",
          capture:
            input.kind === "ndi"
              ? { source: input.source, ndi: input.source, crop: input.crop, standby }
              : { source: input.source, deviceId: input.deviceId, crop: input.crop, standby },
        };
      }
    }
    if (program) return withProgram(program, onAirProgram, vs.songCorner);
    // Directo sin música puesta (solo hablan): también lo del programa.
    return onAirProgram ? withProgram(vacio, onAirProgram, vs.songCorner) : null;
  }, []);
  // Cámara fija en el monitor de los locutores, se emita lo que se emita.
  const monitorSource = useCallback((): VideoState | null => {
    const s = settingsRef.current;
    const vs = s.videoScreen;
    const input = s.video.inputs.find(
      (i) => i.id === vs?.monitorInputId && (i.kind === "capture" || i.kind === "ndi") && i.enabled && i.source.trim() !== "",
    );
    if (!vs || !input) return null;
    const st: VideoState = videoSource() ?? {
      trackId: "",
      file: "",
      isVideo: false,
      pos: 0,
      playing: false,
      title: "",
      artist: "",
      cover: "",
      audioMode: vs.audioMode,
      logo: s.logoPath ?? "",
      stationName: s.radioName ?? "",
    };
    return {
      ...st,
      trackId: `capture:${input.id}`,
      mirror: vs.mirror ?? false,
      captureFallback: "program",
      capture: { source: input.source, deviceId: input.deviceId, ndi: input.kind === "ndi" ? input.source : undefined, crop: input.crop },
    };
  }, [videoSource]);
  // Ventana de video: se abre/cierra con el ajuste y recibe el estado 5 veces por segundo.
  const videoScreen = settings.videoScreen ?? DEFAULT_SETTINGS.videoScreen;
  // Vídeo directo: la imagen la monta el motor. Con vídeo saliendo no se
  // cambia de modo: cerrar la ventana dejaría sin imagen lo que la captura.
  const wantDirect = settings.video?.direct ?? false;
  const videoOutRunning = streamStatus?.outputs.some((o) => o.running && o.kind !== "icecast") ?? false;
  const [directVideo, setDirectVideo] = useState(wantDirect);
  if (directVideo !== wantDirect && !videoOutRunning) setDirectVideo(wantDirect);
  // Una cámara de este equipo la abre la ventana de emisión: ahí sí hace falta.
  const localCam =
    videoScreen.source === "capture" &&
    (settings.video?.inputs ?? []).some((i) => i.id === videoScreen.captureInputId && i.kind === "capture");
  const ownMonitor = (settings.video?.inputs ?? []).some(
    (i) => i.id === videoScreen.monitorInputId && (i.kind === "capture" || i.kind === "ndi") && i.enabled && i.source.trim() !== "",
  );
  useEffect(() => {
    if (!videoScreen.enabled || !ownMonitor) {
      void closeMonitorOut();
      return;
    }
    let gone = false;
    void openMonitorOut(videoScreen.monitor).then((ok) => {
      if (gone) return;
      if (ok === "hidden") showToast("El retorno de cámara necesita una segunda pantalla: asígnala en Ajustes › Vídeo.");
      else if (!ok) showToast("No se pudo abrir el monitor de locutorio");
    });
    const t = window.setInterval(() => {
      const st = monitorSource();
      if (st) void emitEvent("video://monitor", st);
    }, 200);
    return () => {
      gone = true;
      window.clearInterval(t);
    };
  }, [videoScreen.enabled, videoScreen.monitor, ownMonitor, monitorSource, showToast]);
  // La imagen que se emite no depende del monitor: apagado, o con la cámara
  // fija, la ventana de emisión sigue, oculta.
  const programUsed =
    (settings.video?.enabled ?? false) &&
    settings.video.outputs.some((o) => o.enabled && (!o.videoInputId || o.videoInputId === "program" || o.fallbackVideoInputId === "program"));
  const screenOn = videoScreen.enabled || programUsed;
  const parkedOut = ownMonitor || !videoScreen.enabled;
  useEffect(() => {
    if (!screenOn) {
      void closeVideoOut();
      return;
    }
    let gone = false;
    void openVideoOut(videoScreen.monitor, parkedOut).then((ok) => {
      if (gone) return;
      if (ok === "hidden" && directVideo && !localCam) {
        // Nadie la ve y nadie la captura: sobra.
        void closeVideoOut();
        return;
      }
      if (ok === "hidden" && !parkedOut) showToast("El monitor de locutorio comparte pantalla con OmniCaster y queda oculto (el PGM sigue). Asigna otra salida de pantalla para verlo.");
      else if (!ok) showToast("No se pudo abrir la ventana de PGM");
    });
    const t = window.setInterval(() => {
      if (parkedOut) void emitEvent("video://clean", null);
      const st = videoSource();
      if (st) void emitEvent("video://state", st);
    }, 200);
    return () => {
      gone = true;
      window.clearInterval(t);
    };
  }, [screenOn, parkedOut, videoScreen.monitor, videoSource, showToast, directVideo, localCam]);

  // Canción y letra para los locutores. La ventana de programa es a la vez su
  // monitor si no hay cámara fija: cuando FFmpeg la captura (sin vídeo directo,
  // o con una cámara de este equipo) saldría al aire, así que no se manda.
  const monitorSeEmite = !ownMonitor && programUsed && (!directVideo || localCam);
  const songOnMonitor = videoScreen.enabled && !monitorSeEmite && (prompter.song || prompter.lyrics || prompter.notes);
  useEffect(() => {
    if (!songOnMonitor) return;
    const send = () => {
      const lr = liveRunRef.current;
      const row = playingRowRef.current >= 0 ? rowsRef.current[playingRowRef.current] : undefined;
      const t = row ? tracksRef.current.find((x) => x.id === row.id) : undefined;
      if (!lr && !t) return;
      // Sin cámara puesta, la pantalla ya enseña la canción, en grande o en su rincón.
      const st = ownMonitor ? null : videoSource();
      const entera = !!st?.song || (!!st && (!st.capture || st.capture.standby) && !st.isVideo && !st.programCard && st.audioMode === "cover");
      const song: LocutorSong = lr
        ? { id: "", title: lr.meta.title, artist: lr.meta.artist, cover: lr.meta.cover, pos: 0, dur: 0, playing: true, next: "", card: !entera }
        : {
            id: t!.id,
            title: row!.title || t!.title,
            artist: row!.artist || t!.artist,
            cover: row!.cover || t!.cover,
            pos: Math.max(0, t!.trimStart || 0) + exactPosRef.current.cur,
            dur: t!.durationSecs || 0,
            playing: !pausedNowRef.current,
            next: rowsRef.current[playingRowRef.current + 1]?.id ?? "",
            card: !entera,
          };
      void emitEvent("locutor://song", song);
    };
    send();
    const id = window.setInterval(send, 500);
    return () => window.clearInterval(id);
  }, [songOnMonitor, ownMonitor, videoSource]);
  // Si esa ventana pasa a emitirse (al abrir micros puede entrar la cámara), todo eso se quita ya.
  useEffect(() => {
    if (!songOnMonitor) void emitEvent("locutor://song", null);
  }, [songOnMonitor]);

  // ---- Mando táctil: el mando en su ventana, para un monitor táctil de este equipo ----
  const touch: TouchSettings = { ...TOUCH_OFF, ...settings.touch };
  const setTouch = useCallback((p: Partial<TouchSettings>) => updateSettings({ ...settingsRef.current, touch: { ...TOUCH_OFF, ...settingsRef.current.touch, ...p } }), [updateSettings]);
  const remoteOn = !!settings.mobile?.enabled;
  const touchWanted = touch.open && remoteOn && !workstation;
  const touchPlace = useRef(touch);
  touchPlace.current = touch;
  useEffect(() => {
    if (!touchWanted) {
      void closeTouch().catch(() => undefined);
      return;
    }
    let alive = true;
    let ready = false;
    let tries = 0;
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        if (!ready) {
          await openTouch();
          if (!alive) return void closeTouch().catch(() => undefined);
          ready = true;
          const t = touchPlace.current;
          await placeTouch(t.monitor, t.full);
        } else if (!(await getTouch())) {
          // La han cerrado con su ✕.
          alive = false;
          setTouch({ open: false });
        }
      } catch (e) {
        // Al arrancar, el control remoto tarda un poco en estar en marcha.
        if (alive && !ready && ++tries === 12) showToast(`No se pudo abrir el mando táctil: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        busy = false;
      }
    };
    void tick();
    const t = window.setInterval(() => alive && void tick(), 1500);
    return () => {
      alive = false;
      window.clearInterval(t);
      void closeTouch().catch(() => undefined);
    };
    // Otro PIN u otro puerto: se vuelve a abrir con la llave nueva.
  }, [touchWanted, settings.mobile?.port, settings.mobile?.pin, setTouch, showToast, workstation]);
  useEffect(() => {
    if (touchWanted) void placeTouch(touch.monitor, touch.full).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touch.monitor, touch.full]);
  const touchFull = async (full: boolean) => {
    const m = full ? await touchMonitor().catch(() => null) : null;
    setTouch(m ? { full, monitor: monitorKey(m) } : { full });
  };

  // Pared del ratón: queda en el monitor de OmniCaster y no se pierde en la
  // pantalla de emisión ni se cruza con quien usa la táctil.
  const screenWall = videoScreen.enabled && !!videoScreen.cursorWall;
  const touchFullOn = touchWanted && touch.full;
  useEffect(() => {
    if (!screenWall && !touchFullOn) {
      void cursorWall(NO_GUARD).catch(() => undefined);
      return;
    }
    let last = "";
    const rectOf = (m: { position: { x: number; y: number }; size: { width: number; height: number } }): ScreenRect => [
      m.position.x,
      m.position.y,
      m.position.x + m.size.width,
      m.position.y + m.size.height,
    ];
    const tick = async () => {
      try {
        const [ms, main, tm] = await Promise.all([availableMonitors(), currentMonitor(), touchFullOn ? touchScreen() : null]);
        const target = ms[videoScreen.monitor] ?? ms[0];
        const same = !!main && !!target && main.position.x === target.position.x && main.position.y === target.position.y;
        const g: CursorGuard =
          !main || ms.length < 2
            ? NO_GUARD
            : { studio: rectOf(main), wall: screenWall && !same, touch: tm ? rectOf(tm) : null, scale: tm?.scaleFactor ?? 1, block: !!tm && touch.cursorWall };
        const key = JSON.stringify(g);
        if (key !== last) void cursorWall(g).catch(() => undefined);
        last = key;
      } catch {
        /* sin monitores: sin pared */
      }
    };
    void tick();
    const t = window.setInterval(() => void tick(), 1500);
    return () => {
      window.clearInterval(t);
      void cursorWall(NO_GUARD).catch(() => undefined);
    };
  }, [screenWall, touchFullOn, touch.cursorWall, videoScreen.monitor]);

  // Ventana «Lo que suena» (fuera de pantalla) para las salidas que la emiten.
  const npSize = useMemo(() => {
    const outs = (settings.video?.enabled ? settings.video.outputs : []).filter(
      (o) => o.enabled && (o.videoInputId === "nowplaying" || o.fallbackVideoInputId === "nowplaying"),
    );
    if (outs.length === 0) return null;
    const big = outs.reduce((a, o) => (o.width * o.height > a.width * a.height ? o : a));
    return `${big.width}x${big.height}`;
  }, [settings.video]);
  const directOut = directVideo && (settings.video?.enabled ?? false);
  useEffect(() => {
    if (!npSize || directOut) void closeNowPlayingOut();
    if (!npSize && !directOut) return;
    if (npSize && !directOut) {
      const [w, h] = npSize.split("x").map(Number);
      void openNowPlayingOut(w || 1280, h || 720);
    }
    // Si la pantalla de emisión está abierta, su intervalo ya envía el estado.
    if (screenOn) return;
    const t = window.setInterval(() => {
      const st = videoSource();
      if (st) void emitEvent("video://state", st);
    }, 200);
    return () => window.clearInterval(t);
  }, [npSize, directOut, screenOn, videoSource]);

  // FFmpeg descargado/actualizado por OmniCaster: avisos al empezar y al terminar.
  useEffect(() => {
    let wasBusy = false;
    let announced = false;
    const off = listen<{ busy: boolean; phase: string; error: string | null; done: string | null }>(
      "ffmpeg://progress",
      (e) => {
        const p = e.payload;
        if (p.busy && p.phase === "descargando" && !announced) {
          announced = true;
          showToast("Descargando FFmpeg (emisiones y vídeo)…");
        }
        if (!p.busy && wasBusy) {
          announced = false;
          if (p.error) showToast(`FFmpeg: ${p.error}`);
          else if (p.done && !p.done.includes("al día")) showToast(p.done);
        }
        wasBusy = p.busy;
      },
    );
    return () => {
      void off.then((f) => f());
    };
  }, [showToast]);

  // Resultado de una importacion de copia de seguridad aplicada al arrancar.
  useEffect(() => {
    void backupLastImportLog()
      .then((log) => {
        if (log) showToast(log.includes("falló") ? log.trim() : "Copia de seguridad importada");
      })
      .catch(() => undefined);
    // Aviso si la ultima actualización no llegó a instalarse.
    void invoke("update_trace_last")
      .then((line) => {
        const last = typeof line === "string" ? line : "";
        if (last && !last.includes("OK ") && last.includes("]")) {
          showToast(`La última actualización no llegó a instalarse — reintenta desde Ajustes (=${last.slice(11, 60)})`);
        }
      })
      .catch(() => undefined);
  }, [showToast]);
  // Medidores de la consola web para la ventana Mixer (el motor nativo manda los suyos).
  const [metersOn, setMetersOn] = useState(false);
  const meterUsersRef = useRef(new Map<string, number>());
  useEffect(() => {
    if (!metersOn) return;
    const timer = window.setInterval(() => {
      const mixer = mixerRef.current;
      if (!mixer) return;
      const list = mixer.getStripMeters();
      if (!(playerRef.current instanceof NativePlayer)) {
        const lv = mixer.getMonitorLevel();
        const peak = lv.db <= -60 ? 0 : 10 ** (lv.db / 20);
        list.push({ key: "master", l: peak, r: peak });
      }
      void emitEvent("mixer://meters", list);
    }, 40);
    return () => window.clearInterval(timer);
  }, [metersOn]);
  useEffect(() => {
    void emitEvent("library://changed");
  }, [tracks, blocks]);
  // Progreso del análisis de la librería cuando va en su propia ventana.
  useEffect(() => {
    const off = listen<NormalizerStatus | null>("library://status", (e) => setNormStatus(e.payload));
    return () => {
      void off.then((fn) => fn());
    };
  }, []);

  const [libraryHits, setLibraryHits] = useState<Track[]>([]);
  /** Asistente de canciones desde el control remoto (móvil) */
  const [aiRemote, setAiRemote] = useState<{ busy: boolean; msgs: { role: "user" | "assistant"; text: string; error?: boolean; picks?: AiPick[] }[] }>({ busy: false, msgs: [] });
  const aiRemoteRef = useRef(aiRemote);
  aiRemoteRef.current = aiRemote;
  /** Estado de los metadatos IA (para el control remoto) */
  const [enrichSt, setEnrichSt] = useState<AiEnrichStatus | null>(null);
  useEffect(() => {
    if (!settings.mobile?.enabled || !settings.ai?.enabled) return;
    let alive = true;
    const tick = () => void aiEnrichStatus().then((st) => alive && setEnrichSt((p) => (JSON.stringify(p) === JSON.stringify(st) ? p : st))).catch(() => undefined);
    tick();
    const t = window.setInterval(tick, 15000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [settings.mobile?.enabled, settings.ai?.enabled]);
  const [mDiag, setMDiag] = useState<Record<string, MonitorDiagData>>({});

  const deckRow = rows[playingRow] ?? null;
  // Miniatura del streaming en el panel: la primera salida monitorizada que
  // este en vivo (la misma que se ve en Ajustes > Streaming y en el móvil).
  const streamMonitorId = useMemo(() => {
    const monitored = (settings.video?.outputs ?? []).find(
      (o) => o.monitor && o.enabled && streamStatus?.outputs.some((s) => s.id === `video:${o.id}` && s.running),
    );
    return monitored?.id ?? null;
  }, [settings.video, streamStatus]);
  // A continuacion: la elegida a mano (de cualquier lista) o la de debajo.
  const nextRow =
    nextPick && pickRows
      ? pickRows[nextPick.index] ?? null
      : playingRow >= 0 && playingRow + 1 < rows.length
        ? rows[playingRow + 1]
        : null;

  // ---- Mando (iPad): el directo tal como se ve en Studio ----
  // PGM para la pantalla táctil (si se está emitiendo ya ve el retorno).
  useEffect(() => {
    if (!touchWanted || streamMonitorId) return;
    const send = () => void emitEvent("mando://pgm", videoSource());
    send();
    const t = window.setInterval(send, 500);
    return () => window.clearInterval(t);
  }, [touchWanted, streamMonitorId, videoSource]);
  const mandoLive = {
    playlists: playlists.map((p) => ({ id: p.id, name: p.name })),
    viewId: view?.id ?? "",
    airId: active?.id ?? "",
    rows: viewRows,
    acts: actViews,
    suggest: view?.id === active?.id && !workstation ? sugView : undefined,
    playingRow: view && active && view.id === active.id ? playingRow : -1,
    nextRow: nextPick
      ? nextPick.listId === view?.id
        ? nextPick.index
        : -1
      : view && active && view.id === active.id && playingRow >= 0
        ? playingRow + 1
        : -1,
    nextElsewhere:
      nextPick && nextPick.listId !== view?.id
        ? `${pickRows?.[nextPick.index]?.title ?? ""} · ${playlists.find((p) => p.id === nextPick.listId)?.name ?? ""}`
        : "",
    autoIds: [...autoIds],
    estStart: view && active && view.id === active.id ? estStart : [],
    pastVisible: settings.pastVisible ?? 5,
    loop: !!view?.loop,
    loopNote: view?.id === active?.id && autopilotOn ? "con el AutoDJ activo no hay bucle (la rellena él)" : "",
    leavingRow:
      removeAfter && view?.id === removeAfter.listId && view.id === active?.id && playingRow >= 0 ? playingRow : -1,
    blocks,
    // La lista que suena, para la sección Playlist del mando.
    air: {
      name: active?.name ?? "",
      rows: view && active && view.id === active.id ? null : rows,
      playingRow,
      nextRow: nextPick ? (nextPick.listId === active?.id ? nextPick.index : -1) : playingRow >= 0 ? playingRow + 1 : -1,
      leavingRow: removeAfter && removeAfter.listId === active?.id && playingRow >= 0 ? playingRow : -1,
      estStart,
    },
    // Vista previa de vídeo de la pantalla táctil: el retorno de la salida o, si no se emite, PGM.
    pgm: { monitorId: streamMonitorId ?? "", smooth: (settings.video?.returnFps ?? 25) > 1, onAir: !!liveProgram },
    deck: {
      live: !!liveRun,
      title: liveRun ? liveRun.meta.title : deckRow?.title ?? "",
      artist: liveRun ? liveRun.meta.artist : deckRow?.artist ?? "",
      album: liveRun ? liveRun.meta.album : deckRow?.album ?? "",
      cover: liveRun ? liveRun.meta.cover : deckRow?.cover ?? "",
      next: nextRow ? nextRow.title : null,
      nextArtist: nextRow?.artist ?? "",
      nextAlbum: nextRow?.album ?? "",
      nextCover: nextRow?.cover ?? "",
      nextDuration: nextRow?.durationSecs ?? 0,
    },
    paused,
    autopilot: autopilotOn,
    fadeSeconds: settings.fadeSeconds,
    hasPlaylist: rows.length > 0,
    defaultBlockId,
    rotationValue,
    autoEventLabel: activeAutoEvent ? activeAutoEvent.name || eventSourceLabel(activeAutoEvent, blocks) : null,
    recording,
    talkReady: talkReady(settings),
    talkScene: currentScene(settings),
    actions: padActions(settings),
    actionRun,
    talkOn: !!settings.talkActive,
    touch: { full: touch.full, wall: touch.cursorWall },
    liveCheck: liveCheck && settings.liveMode ? liveCheck : null,
  };
  const mandoLiveKey = JSON.stringify(mandoLive);
  const mandoLiveRef = useRef(mandoLive);
  mandoLiveRef.current = mandoLive;
  const mandoOn = !!settings.mobile?.enabled;
  useEffect(() => {
    if (mandoOn) void emitEvent("mando://live", mandoLiveRef.current);
  }, [mandoLiveKey, mandoOn]);
  const mandoPosRef = useRef({ liveRun, paused, playingRow, recording, preview });
  mandoPosRef.current = { liveRun, paused, playingRow, recording, preview };
  useEffect(() => {
    if (!mandoOn) return;
    const t = window.setInterval(() => {
      const { liveRun: lr, paused: pa, playingRow: pr, recording: rec, preview: pv } = mandoPosRef.current;
      const p = posTicker.get();
      const now = Date.now();
      void emitEvent("mando://pos", {
        cur: lr ? Math.max(0, (now - lr.startedAt) / 1000) : p.cur,
        total: lr ? (lr.endsAt - lr.startedAt) / 1000 : p.total,
        spinning: lr ? true : !pa && pr >= 0,
        recSecs: rec ? recTicker.get() : null,
        preview: pv
          ? { title: pv.track.title, artist: pv.track.artist, cover: pv.track.cover ?? "", playing: pv.playing, pos: cueTicker.get(), from: pv.from, to: pv.to }
          : null,
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [mandoOn]);
  // ---- Control desde el móvil ----
  // El servidor (Rust) sirve la página; aquí se publica el estado y se
  // ejecutan las órdenes que llegan, con la misma lógica que la pantalla.
  const mobileCfg = settings.mobile;
  useEffect(() => {
    void invoke("mobile_apply", { config: mobileCfg ?? { enabled: false, port: 8080, pin: "" } }).catch(() => undefined);
  }, [mobileCfg?.enabled, mobileCfg?.port, mobileCfg?.pin]); // eslint-disable-line react-hooks/exhaustive-deps

  const videoSources = (settings.video?.inputs ?? []).filter(
    (input) => (input.kind === "capture" || input.kind === "ndi") && input.enabled && input.source.trim() !== "",
  );
  const vsNow = settings.videoScreen;
  // Versión y actualización (para verlas y lanzarlas desde el móvil)
  const [mobileUpd, setMobileUpd] = useState<{ version: string; latest: string; available: boolean; busy: string; error: string }>({
    version: "",
    latest: "",
    available: false,
    busy: "",
    error: "",
  });
  useEffect(() => {
    void appVersion().then((v) => setMobileUpd((u) => ({ ...u, version: v }))).catch(() => undefined);
  }, []);
  // Se busca sola cada hora (y al poco de arrancar): antes el móvil solo se
  // enteraba de una versión nueva si alguien pulsaba «Buscar» y se quedaba
  // con el «Está al día» de la última vez.
  useEffect(() => {
    const quiet = () => {
      if (mobileUpdRef.current.busy) return;
      void checkForUpdate()
        .then((r) => setMobileUpd((u) => (u.busy ? u : { ...u, latest: r.latest, available: r.available, error: "" })))
        .catch(() => undefined);
    };
    const first = window.setTimeout(quiet, 30_000);
    const every = window.setInterval(quiet, 60 * 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);
  const blockCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tracks) for (const b of t.blocks) m.set(b, (m.get(b) ?? 0) + 1);
    return m;
  }, [tracks]);
  const mobileSnapshot = useMemo(() => {
    if (!mobileCfg?.enabled) return null;
    const now = deckRow
      ? { title: deckRow.title, artist: deckRow.artist, cover: deckRow.cover || "", dur: posTotal || deckRow.durationSecs, playing: !paused && playingRow >= 0 }
      : { title: "", artist: "", cover: "", dur: 0, playing: false };
    const nextIndex = nextPick ? (nextPick.listId === active?.id ? nextPick.index : -1) : playingRow >= 0 ? playingRow + 1 : -1;
    return {
      blocks: blocks.map((b) => ({ id: b.id, name: b.name, count: blockCounts.get(b.id) ?? 0 })),
      // La rotación que usa ahora el AutoDJ (la del evento si manda uno)
      autodj: rotationValue,
      autodjEvent: activeAutoEvent ? activeAutoEvent.name || eventSourceLabel(activeAutoEvent, blocks) : "",
      lists: playlists.map((p) => ({ id: p.id, name: p.name, current: p.id === active?.id })),
      station: settings.radioName || "OmniCaster",
      listName: active?.name ?? "",
      actions: padActions(settings),
      actionRun,
      now,
      next: nextRow ? { title: nextRow.title, artist: nextRow.artist } : null,
      rows: rows.map((r, i) => ({ i, title: r.title, artist: r.artist, dur: r.durationSecs, auto: autoIds.has(r.id) })),
      playing: playingRow,
      nextRow: nextIndex,
      autopilot: autopilotOn,
      stream: { audioOn: audioStreamRunning, videoOn: videoStreamRunning, audioReady: audioStreamReady, videoReady: videoStreamReady, busy: streamBusy },
      video: {
        sources: [{ key: "program", label: "Playout" }, ...videoSources.map((i) => ({ key: `capture:${i.id}`, label: i.name.trim() || i.source }))],
        current: vsNow?.source === "capture" && (!vsNow.autoTalk || settings.talkActive) ? `capture:${vsNow.captureInputId ?? ""}` : "program",
        monitor: !!vsNow?.enabled,
      },
      mixer: settings.mixerChannels ?? [],
      // Imagen para el monitor de vídeo del móvil. Primero lo que de verdad
      // sale por una emisión monitorizada: la misma miniatura de 1 fps que se
      // ve en Ajustes > Streaming y en el deck (el móvil no abre FFmpeg extra).
      // Si no la hay, la fuente NDI al aire o «Lo que suena».
      // Sin claves: la URL va enmascarada (el móvil la manda igual si no la cambia)
      netOutputs: (settings.video?.outputs ?? [])
        .filter((o) => o.kind === "rtmp" || o.kind === "whip")
        .map((o) => ({ ...o, source: maskStreamUrl(o.source) })),
      videoInputs: (settings.video?.inputs ?? []).map((i) => ({
        id: i.id,
        name: i.name,
        kind: i.kind,
        source: i.source,
        enabled: i.enabled,
      })),
      icecast: settings.streaming.icecast.map((x) => ({
        id: x.id,
        name: x.name,
        enabled: x.enabled,
        host: x.host,
        port: x.port,
        mount: x.mount,
        username: x.username,
        // La contraseña no sale del estudio: solo si la hay
        password: "",
        hasPassword: !!x.password,
        tls: x.tls,
        protocol: x.protocol ?? "icecast",
        srtMode: x.srtMode ?? "caller",
        codec: x.codec,
        bitrateKbps: x.bitrateKbps,
        stationName: x.stationName,
        description: x.description,
        genre: x.genre,
      })),
      buses: settings.mixerBuses ?? [],
      io: {
        inputs: (settings.audioDevices ?? []).filter((d) => d.kind === "audioinput").map((d) => ({ id: d.id, label: d.name || d.label })),
        outputs: (settings.audioDevices ?? []).filter((d) => d.kind === "audiooutput").map((d) => ({ id: d.id, label: d.name || d.label })),
      },
      master: settings.masterVolume,
      snap: (() => {
        if (streamMonitorId) return `out:${streamMonitorId}`;
        if (vsNow?.source === "capture") {
          const input = videoSources.find((i) => i.id === vsNow.captureInputId);
          if (input?.kind === "ndi") return `ndi:${input.source.trim()}`;
        }
        return "np";
      })(),
      hits: libraryHits.map((t) => ({ id: t.id, title: t.title, artist: t.artist })),
      ai: { busy: aiRemote.busy, listen: !!settings.ai?.listenLive, msgs: aiRemote.msgs.slice(-12) },
      aiCfg: {
        enabled: !!settings.ai?.enabled,
        cloudAssistant: cloudNode.status.join?.api ? `${cloudNode.status.join.api.replace(/\/$/, "")}/asistente` : "",
        provider: settings.ai?.provider ?? "ollama",
        model: (settings.ai?.provider === "cloud" ? settings.ai?.cloudModel : settings.ai?.model) ?? "",
        listenLive: !!settings.ai?.listenLive,
        enrichAuto: !!settings.ai?.enrichAuto,
        curve: settings.energyCurve ?? DEFAULT_ENERGY_CURVE,
        enrich: enrichSt,
      },
      monitorDiag: mDiag,
      app: mobileUpd,
      pastVisible: settings.pastVisible ?? 5,
      // Agenda: eventos, campañas y programas (para verlos y cambiarlos)
      agenda: {
        events: (settings.events ?? []).map((e) => ({
          id: e.id,
          name: e.name,
          enabled: e.enabled,
          kind: e.kind,
          schedules: mobileSchedules(e.schedules, e.days, [e.start, ...(e.times ?? [])], e.start, e.end),
          onTimeout: e.onTimeout,
          maxWaitSecs: e.maxWaitSecs,
          random: e.trackMode === "random",
          sourceKind: e.sourceKind,
          sourceId: e.sourceId,
          trackMode: e.trackMode,
          streamUrl: e.streamUrl ?? "",
          clearList: !!e.clearList,
          fadeSecs: e.fadeSecs ?? 3,
          trackId: e.trackId ?? "",
          trackTitle: e.trackId ? (() => { const t = tracks.find((x) => x.id === e.trackId); return t ? `${t.title}${t.artist ? " — " + t.artist : ""}` : "Pista no encontrada"; })() : "",
          noRepeatSlotDays: e.noRepeatSlotDays ?? 0,
          noRepeatEventDays: e.noRepeatEventDays ?? 0,
          noRepeatAirMins: e.noRepeatAirMins ?? 0,
          meta: e.meta ? { title: e.meta.title, artist: e.meta.artist, album: e.meta.album, comment: e.meta.comment } : null,
        })),
        campaigns: (settings.campaigns ?? []).map((c) => ({
          id: c.id,
          name: c.name,
          enabled: c.enabled,
          kind: c.kind,
          schedules: c.schedules?.length
            ? c.schedules
            : [{ id: "s0", days: c.days, times: c.times, hourly: c.hourly, minute: c.minute }],
          startAt: c.startAt,
          endAt: c.endAt,
          spots: c.trackIds.length,
        })),
        programs: (settings.programs ?? []).map((p) => ({ id: p.id, name: p.name, subtitle: p.subtitle, startsAt: p.startsAt, enabled: p.enabled })),
      },
    };
    // pos.cur no entra: el móvil avanza la barra solo (se reenvía cada 10 s).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobileCfg?.enabled, deckRow, nextRow, rows, playingRow, paused, posTotal, nextPick, active, autoIds, autopilotOn, audioStreamRunning, videoStreamRunning, audioStreamReady, videoStreamReady, streamBusy, streamStatus, settings.video, vsNow, settings.talkActive, settings.mixerChannels, settings.radioName, settings.events, settings.campaigns, settings.programs, mobileUpd, settings.pastVisible, blocks, playlists, libraryHits, settings.streaming, settings.mixerBuses, settings.masterVolume, settings.defaultBlockId, rotationValue, activeAutoEvent, settings.audioDevices, mDiag, blockCounts, aiRemote, settings.ai, settings.energyCurve, enrichSt, settings.actions, actionRun]);
  const mobileUpdRef = useRef(mobileUpd);
  mobileUpdRef.current = mobileUpd;
  const mobileSnapRef = useRef(mobileSnapshot);
  mobileSnapRef.current = mobileSnapshot;
  useEffect(() => {
    if (!mobileCfg?.enabled) return;
    const publish = () => {
      const snap = mobileSnapRef.current;
      if (!snap) return;
      const full = { ...snap, now: { ...snap.now, pos: posTicker.get().cur } };
      const covers = [snap.now.cover, ...snap.actions.map((a) => a.image)].filter(Boolean);
      void invoke("mobile_publish", { snapshot: JSON.stringify(full), covers }).catch(() => undefined);
    };
    publish();
    const t = window.setInterval(publish, 10_000);
    return () => window.clearInterval(t);
  }, [mobileCfg?.enabled, mobileSnapshot]);

  const mobileActions = useRef<(c: Record<string, unknown>) => void>(() => undefined);

  // ---- El directo para los estaciones de trabajo: qué suena, la lista en
  // antena y por dónde va (al cambiar algo y cada 10 s).
  const liveKey = `${activeId}|${rows.map((r) => r.id).join(",")}|${playingRow}|${paused}|${nextPick?.index ?? -1}|${autopilotOn}|${settings.liveMode}|${settings.liveProgramId ?? ""}`;
  const listenersRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (workstation) return;
    // Oyentes para la web y la app (vía la nube)
    const loadListeners = () =>
      void invoke<{ total: number; configured: boolean; error: string }>("listeners_now")
        .then((v) => (listenersRef.current = v.configured && !v.error ? v.total : undefined))
        .catch(() => undefined);
    loadListeners();
    const tl = window.setInterval(loadListeners, 10_000);
    return () => window.clearInterval(tl);
  }, [workstation]);
  useEffect(() => {
    if (workstation) return;
    const send = () => {
      if (cloudNode.status.state !== "online") return;
      // Relevo con el estudio en antena: el que cuenta qué suena es el estudio.
      if (relayOnRef.current) return;
      const r = rowsRef.current;
      const i = playingRowRef.current;
      const np = nextPickRef.current;
      const pl = playlistsRef.current.find((p) => p.id === activeIdRef.current);
      cloudNode.sendLive({
        listId: activeIdRef.current,
        listName: pl?.name ?? "",
        ids: r.map((x) => x.id),
        row: i,
        nextPick: np && np.listId === activeIdRef.current ? np.index : -1,
        paused: pausedStateRef.current,
        pos: posRef.current.cur,
        dur: posRef.current.total,
        at: Date.now(),
        autopilot: settingsRef.current.autopilotEnabled,
        live: settingsRef.current.liveMode,
        title: i >= 0 ? (r[i]?.title ?? "") : "",
        artist: i >= 0 ? (r[i]?.artist ?? "") : "",
        program: settingsRef.current.liveMode ? (settingsRef.current.liveProgramId ?? "") : "",
        listeners: listenersRef.current,
      });
    };
    const first = window.setTimeout(send, 300);
    const t = window.setInterval(send, 10_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(t);
    };
  }, [liveKey, workstation]);

  // ---- Maestro en la nube: latido con el estado y órdenes del panel remoto
  // (se ejecutan igual que las del control desde el móvil). ----
  const cloudStatusRef = useRef<() => Record<string, unknown>>(() => ({}));
  cloudStatusRef.current = () => ({
    app: mobileUpd.version,
    onAir: playingRow >= 0 && !paused,
    live: settings.liveMode,
    nowPlaying: songFields ? { title: songFields.title, artist: songFields.artist } : null,
    streaming: { audio: audioStreamRunning, video: videoStreamRunning },
    equipo: equipoRef.current,
    autopilot: autopilotOn,
  });
  useEffect(() => {
    cloudNode.getStatus = () => cloudStatusRef.current();
    cloudNode.onCommand = (cmd) => mobileActions.current(cmd);
    cloudNode.onFile = (name, error) =>
      showToast(error ? `No se pudo guardar «${name}»: ${error}` : `Ha llegado «${name}» a Descargas`);
    // El identificador del equipo va ya en el primer latido
    void invoke<string>("emision_equipo")
      .then((e) => (equipoRef.current = e))
      .catch(() => undefined)
      .then(cloudGet)
      .then((j) => j && cloudNode.start(j))
      .catch(() => undefined);
    return () => cloudNode.stop();
  }, []);
  mobileActions.current = (c) => {
    const num = (k: string) => Number(c[k]);
    const s = settingsRef.current;
    // Órdenes de otro equipo (estación de trabajo): la fila que se toca tiene
    // que ser la que él veía; si la lista cambió entretanto, no se hace.
    const expect = (k: string) => {
      const want = typeof c.expect === "string" ? c.expect : "";
      if (want && rowsRef.current[num(k)]?.id !== want) throw new Error("La lista acaba de cambiar en el estudio; vuelve a intentarlo");
    };
    const visibleIdx = (ids: string[]) => {
      const known = new Map(tracks.map((t) => [t.id, t]));
      const out: number[] = [];
      ids.forEach((id, k) => {
        const t = known.get(id);
        if (t && !t.disabled) out.push(k);
      });
      return out;
    };
    if (["playRow", "setNext", "remove"].includes(String(c.cmd))) expect("i");
    if (c.cmd === "move") expect("from");
    switch (c.cmd) {
      case "liveInsert": {
        // Meter una canción en la lista en antena: {id, at} (at = fila)
        const id = String(c.id ?? "");
        if (!tracks.some((t) => t.id === id)) throw new Error("Esa canción no está en la biblioteca del estudio (aún se está sincronizando)");
        const at = Number.isInteger(num("at")) ? num("at") : rowsRef.current.length;
        void mutateList((ids) => placeIds(ids, [id], visibleIdx(ids)[at] ?? ids.length, activeIdRef.current));
        break;
      }
      case "toggle":
        void togglePlay();
        break;
      case "next":
        void next();
        break;
      case "prev":
        void prev();
        break;
      case "playRow": {
        const i = num("i");
        if (!Number.isInteger(i) || i < 0 || i >= rows.length || !active) return;
        if (nextPickRef.current) {
          pendingPlayRef.current = { listId: active.id, row: i };
          setNextPick(null);
        } else playRowRef.current(i);
        break;
      }
      case "setNext": {
        const i = num("i");
        if (!active || !Number.isInteger(i) || i < 0 || i >= rows.length || i === playingRowRef.current) return;
        setNextPick(i === playingRowRef.current + 1 ? null : { listId: active.id, index: i });
        break;
      }
      case "remove": {
        const i = num("i");
        if (!Number.isInteger(i) || i === playingRowRef.current) return;
        // Fila de la lista que se ve -> posición en la lista guardada (las
        // desactivadas o borradas no se ven, pero siguen ahí).
        void mutateList((ids) => {
          const k = visibleIdx(ids)[i];
          return k === undefined ? ids : ids.filter((_, x) => x !== k);
        });
        break;
      }
      case "move": {
        const from = num("from");
        const to = num("to");
        if (![from, to].every(Number.isInteger)) return;
        void mutateList((ids) => {
          const map = visibleIdx(ids);
          const f = map[from];
          if (f === undefined) return ids;
          const t = map[Math.max(0, Math.min(map.length - 1, to))] ?? ids.length - 1;
          const copy = [...ids];
          const [m] = copy.splice(f, 1);
          copy.splice(Math.max(0, Math.min(copy.length, t)), 0, m);
          return copy;
        });
        break;
      }
      case "autopilot":
        updateSettings({ ...s, autopilotEnabled: !!c.on });
        break;
      case "action":
        try {
          void lanzaAccion(String(c.id ?? ""));
        } catch (e) {
          setActionRun({ id: String(c.id ?? ""), step: 0, total: 1, text: "", running: false, error: e instanceof Error ? e.message : String(e) });
        }
        break;
      case "actionStop":
        stopAction();
        break;
      case "stream":
        if (c.group === "audio" || c.group === "video") void setStreamGroup(c.group, !!c.on);
        break;
      case "video": {
        const key = String(c.key ?? "");
        const vs = s.videoScreen ?? DEFAULT_SETTINGS.videoScreen;
        if (key === "program") updateSettings({ ...s, videoScreen: { ...vs, source: "program", captureInputId: "", autoTalk: false } });
        else if (key.startsWith("capture:")) updateSettings({ ...s, videoScreen: { ...vs, source: "capture", captureInputId: key.slice(8) } });
        break;
      }
      case "monitor": {
        const vs = s.videoScreen ?? DEFAULT_SETTINGS.videoScreen;
        updateSettings({ ...s, videoScreen: { ...vs, enabled: !!c.on } });
        break;
      }
      // ---- Agenda (eventos, campañas, programas) ----
      case "cfgToggle":
      case "cfgSave":
      case "cfgDelete":
      case "cfgDuplicate": {
        const kind = String(c.kind ?? "");
        const id = String(c.id ?? "");
        const key = kind === "event" ? "events" : kind === "campaign" ? "campaigns" : kind === "program" ? "programs" : null;
        if (!key) return;
        const list = (s[key] ?? []) as { id: string; name: string; enabled: boolean }[];
        const item = list.find((x) => x.id === id);
        if (!item) return;
        let next = list;
        if (c.cmd === "cfgToggle") next = list.map((x) => (x.id === id ? { ...x, enabled: !!c.on } : x));
        else if (c.cmd === "cfgDelete") next = list.filter((x) => x.id !== id);
        else if (c.cmd === "cfgDuplicate") {
          const copy = { ...item, id: `${kind[0]}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: `${item.name} (copia)`, enabled: false };
          next = [...list, copy];
        } else {
          const patch = mobileAgendaPatch(kind, (c.patch ?? {}) as Record<string, unknown>, blocks);
          if (!patch) return;
          next = list.map((x) => {
            if (x.id !== id) return x;
            const prevMeta = (x as { meta?: StreamMeta }).meta;
            const meta = patch.meta as StreamMeta | undefined;
            return {
              ...x,
              ...patch,
              ...("meta" in patch
                ? { meta: meta ? { ...meta, year: prevMeta?.year ?? "", genre: prevMeta?.genre ?? "", cover: prevMeta?.cover ?? "" } : undefined }
                : {}),
            };
          });
        }
        updateSettings({ ...s, [key]: next });
        showToast(`Agenda cambiada desde el móvil: ${item.name || "sin nombre"}`);
        break;
      }
      case "updCheck": {
        setMobileUpd((u) => ({ ...u, busy: "Buscando…", error: "" }));
        void checkForUpdate()
          .then((r) => setMobileUpd((u) => ({ ...u, busy: "", latest: r.latest, available: r.available })))
          .catch((e) => setMobileUpd((u) => ({ ...u, busy: "", error: String(e instanceof Error ? e.message : e) })));
        break;
      }
      case "updInstall": {
        if (!mobileUpdRef.current.available) return;
        showToast("Instalando la actualización pedida desde el móvil…");
        setMobileUpd((u) => ({ ...u, busy: "Descargando…", error: "" }));
        void installUpdate((done, total) =>
          setMobileUpd((u) => ({ ...u, busy: total ? `Descargando ${Math.round((done / total) * 100)} %` : "Descargando…" })),
        ).catch((e) => setMobileUpd((u) => ({ ...u, busy: "", error: String(e instanceof Error ? e.message : e) })));
        break;
      }
      case "cfgNewEvent": {
        const patch = mobileAgendaPatch("event", (c.patch ?? {}) as Record<string, unknown>, blocks);
        if (!patch) return;
        const schedules = (patch.schedules ?? []) as ScheduleBlock[];
        const first = schedules[0];
        const ev: StationEvent = {
          id: `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          name: String(patch.name ?? "Evento").slice(0, 120) || "Evento",
          enabled: patch.enabled === undefined ? true : !!patch.enabled,
          kind: (patch.kind as StationEvent["kind"]) ?? "insert",
          days: (patch.days as number[]) ?? [1, 2, 3, 4, 5, 6, 7],
          times: (patch.times as string[]) ?? [],
          start: (patch.start as string) ?? first?.times?.[0] ?? "00:00",
          end: patch.end as string | undefined,
          schedules,
          sourceKind: (patch.sourceKind as StationEvent["sourceKind"]) ?? "library",
          sourceId: String(patch.sourceId ?? "a"),
          trackMode: (patch.trackMode as StationEvent["trackMode"]) ?? "random",
          onTimeout: (patch.onTimeout as StationEvent["onTimeout"]) ?? "cancel",
          maxWaitSecs: (patch.maxWaitSecs as number) ?? 60,
          lastFired: "",
          streamUrl: patch.streamUrl as string | undefined,
          trackId: (patch.trackId as string) ?? "",
          clearList: patch.clearList as boolean | undefined,
          fadeSecs: patch.fadeSecs as number | undefined,
          noRepeatSlotDays: patch.noRepeatSlotDays as number | undefined,
          noRepeatEventDays: patch.noRepeatEventDays as number | undefined,
          noRepeatAirMins: patch.noRepeatAirMins as number | undefined,
          meta: patch.meta as StreamMeta | undefined,
        };
        updateSettings({ ...s, events: [...(s.events ?? []), ev] });
        showToast(`Evento «${ev.name}» creado desde el móvil`);
        break;
      }
      case "cfgNewProgram": {
        const name = String(c.name ?? "").trim().slice(0, 120);
        if (!name) return;
        const p: Program = { id: `p${Date.now().toString(36)}`, name, subtitle: String(c.subtitle ?? "").slice(0, 200), cover: "", startsAt: mobileTime(String(c.startsAt ?? "")) ?? "", enabled: true };
        updateSettings({ ...s, programs: [...(s.programs ?? []), p] });
        break;
      }
      case "fader":
      case "mute": {
        const id = String(c.id ?? "");
        const db = Math.max(-60, Math.min(12, num("db")));
        updateSettings({
          ...s,
          mixerChannels: s.mixerChannels.map((ch) =>
            ch.id !== id ? ch : c.cmd === "fader" ? (Number.isFinite(db) ? { ...ch, gainDb: db } : ch) : { ...ch, muted: !!c.on },
          ),
        });
        break;
      }
      // ---- Consola: arrays completos desde el movil (canal o bus) ----
      case "mixerChannelsUpdate": {
        const list = Array.isArray(c.channels) ? c.channels : [];
        const channels: MixerChannel[] = list.slice(0, 32).map((raw: Record<string, unknown>, i: number): MixerChannel => {
          const ch = raw as unknown as MixerChannel;
          // Plugins e inserts no se tocan desde el móvil: se quedan los que hay
          // (si no, con el PIN se podría cargar cualquier archivo como plugin).
          const prev = (s.mixerChannels ?? []).find((x) => x.id === ch.id);
          return {
            ...ch,
            plugins: prev?.plugins ?? [],
            insert: prev?.insert,
            id: String(ch.id ?? `c${Date.now().toString(36)}${i}`),
            name: String(ch.name ?? `Canal ${i + 1}`).slice(0, 60),
            color: ch.color || "#94a3b8",
            input: ch.input && (ch.input.kind === "device" || ch.input.kind === "app") ? { ...ch.input } : { kind: "device", app: "", deviceId: "none" },
            output: ch.output && (ch.output.kind === "device" || ch.output.kind === "bus") ? { ...ch.output } : { kind: "device", id: "none" },
            gainDb: Math.max(-60, Math.min(12, Number(ch.gainDb) || 0)),
            muted: !!ch.muted,
          };
        });
        updateSettings({ ...s, mixerChannels: channels });
        showToast("Consola actualizada desde el móvil");
        break;
      }
      case "mixerBusesUpdate": {
        const list = Array.isArray(c.buses) ? c.buses : [];
        const buses: MixerBus[] = list.slice(0, 8).map((raw: Record<string, unknown>, i: number): MixerBus => {
          const b = raw as unknown as MixerBus;
          const prev = (s.mixerBuses ?? []).find((x) => x.id === b.id);
          return {
            ...b,
            plugins: prev?.plugins ?? [],
            insert: prev?.insert,
            id: String(b.id ?? `b${Date.now().toString(36)}${i}`),
            name: String(b.name ?? `Bus ${i + 1}`).slice(0, 60),
            color: b.color || "#94a3b8",
            outputDeviceId: String(b.outputDeviceId ?? "default").slice(0, 120) || "default",
            extraOutputIds: Array.isArray(b.extraOutputIds)
              ? b.extraOutputIds.slice(0, 8).map((x) => String(x).slice(0, 120))
              : prev?.extraOutputIds,
            gainDb: Math.max(-60, Math.min(12, Number(b.gainDb) || 0)),
            muted: !!b.muted,
          };
        });
        updateSettings({ ...s, mixerBuses: buses });
        showToast("Buses actualizados desde el móvil");
        break;
      }
      // ---- Consola: buses, master ----
      case "busFader":
      case "busMute": {
        const id = String(c.id ?? "");
        const db = Math.max(-60, Math.min(12, num("db")));
        updateSettings({
          ...s,
          mixerBuses: (s.mixerBuses ?? []).map((b) =>
            b.id !== id ? b : c.cmd === "busFader" ? { ...b, gainDb: Number.isFinite(db) ? db : b.gainDb } : { ...b, muted: !!c.on },
          ),
        });
        break;
      }
      case "masterFader": {
        const v = num("value");
        if (Number.isFinite(v)) updateSettings({ ...s, masterVolume: Math.max(0, Math.min(1, v)) });
        break;
      }
      // ---- Listas y AutoDJ ----
      // ---- Listas de la biblioteca (bloques) desde el móvil ----
      case "blockAddTrack":
      case "blockRemoveTrack": {
        const blockId = String(c.blockId ?? "");
        const t = tracksRef.current.find((x) => x.id === String(c.trackId ?? ""));
        if (!t || !blocks.some((b) => b.id === blockId)) return;
        const add = c.cmd === "blockAddTrack";
        if (add === t.blocks.includes(blockId)) return;
        const next = add ? [...t.blocks, blockId] : t.blocks.filter((b) => b !== blockId);
        void setTrackBlocks(t.id, next)
          .then(() => {
            setTracks((prev) => prev.map((x) => (x.id === t.id ? { ...x, blocks: next } : x)));
            const name = blocks.find((b) => b.id === blockId)?.name ?? "la lista";
            showToast(add ? `«${t.title}» añadida a ${name} desde el móvil` : `«${t.title}» quitada de ${name} desde el móvil`);
          })
          .catch((e) => showToast(`No se pudo cambiar la lista: ${String(e)}`));
        break;
      }
      case "blockCreate": {
        const name = String(c.name ?? "").trim().slice(0, 80);
        if (!name) return;
        void createBlock(name)
          .then(() => refreshTracksAndBlocks())
          .then(() => showToast(`Lista «${name}» creada desde el móvil`))
          .catch((e) => showToast(`No se pudo crear la lista: ${String(e)}`));
        break;
      }
      case "blockRename": {
        const id = String(c.id ?? "");
        const name = String(c.name ?? "").trim().slice(0, 80);
        if (!name || !blocks.some((b) => b.id === id)) return;
        void renameBlock(id, name)
          .then(() => refreshTracksAndBlocks())
          .catch((e) => showToast(`No se pudo renombrar la lista: ${String(e)}`));
        break;
      }
      case "blockDelete": {
        const id = String(c.id ?? "");
        const b = blocks.find((x) => x.id === id);
        if (!b) return;
        void deleteBlock(id)
          .then(() => refreshTracksAndBlocks())
          .then(() => showToast(`Lista «${b.name}» borrada desde el móvil (las canciones siguen en la biblioteca)`))
          .catch((e) => showToast(`No se pudo borrar la lista: ${String(e)}`));
        break;
      }
      case "autodjList": {
        chooseRotationRef.current(String(c.id ?? ""), " (desde el móvil)");
        break;
      }
      case "listSwitch": {
        const id = String(c.id ?? "");
        if (playlistsRef.current.some((p) => p.id === id) && activeIdRef.current !== id) setActiveId(id);
        break;
      }
      case "playlistClear": {
        const playing = playingRowRef.current;
        const keepId = playing >= 0 ? rowsRef.current[playing]?.id : undefined;
        const pick = nextPickRef.current;
        if (pick && pick.listId === activeIdRef.current) setNextPick(null);
        void mutateById(activeIdRef.current, keepId ? () => [keepId] : () => [], undefined, undefined, { acts: [] });
        showToast(
          (autopilotOnRef.current ? "Lista regenerada desde el móvil" : "Lista vaciada desde el móvil") +
            (keepId ? " (sigue sonando la canción en antena)" : ""),
        );
        break;
      }
      case "aiAsk": {
        if (aiRemoteRef.current.busy) return;
        if (!s.ai?.enabled) {
          setAiRemote((r) => ({ busy: false, msgs: [...r.msgs, { role: "user", text: String(c.message ?? "") || "…" }, { role: "assistant", text: "La IA está desactivada en el equipo del estudio (Ajustes › IA). También puedes usar el asistente de la nube: cloud.ngradio.es/asistente", error: true }] }));
          return;
        }
        const message = String(c.message ?? "").slice(0, 1500);
        const history = aiRemoteRef.current.msgs.filter((m) => !m.error).map((m) => ({ role: m.role, text: m.text }));
        const shown = message.trim() || "¿Qué pongo ahora, según lo que se ha hablado?";
        setAiRemote((r) => ({ busy: true, msgs: [...r.msgs, { role: "user", text: shown }] }));
        const ctx = aiContext();
        void aiPick(s.ai ?? DEFAULT_SETTINGS.ai, { message, history, nowPlaying: ctx.nowPlaying, upcoming: ctx.upcoming, recentIds: ctx.recentIds, useTranscript: !!s.ai?.listenLive })
          .then((res) => setAiRemote((r) => ({ busy: false, msgs: [...r.msgs, { role: "assistant", text: res.reply || "Te propongo estas:", picks: res.picks }] })))
          .catch((e) => setAiRemote((r) => ({ busy: false, msgs: [...r.msgs, { role: "assistant", text: String(e), error: true }] })));
        break;
      }
      case "aiInsert": {
        const id = String(c.id ?? "");
        const where = c.where === "next" ? "next" : "end";
        const t = tracksRef.current.find((x) => x.id === id);
        void aiInsert(id, where)
          .then(() => t && showToast(where === "next" ? `«${t.title}» suena a continuación` : `«${t.title}» añadida al final`))
          .catch((e) => showToast(String(e)));
        break;
      }
      case "aiCfg": {
        const ai = { ...(s.ai ?? DEFAULT_SETTINGS.ai) };
        if (typeof c.enabled === "boolean") ai.enabled = c.enabled;
        if (typeof c.listenLive === "boolean") ai.listenLive = c.listenLive;
        if (typeof c.enrichAuto === "boolean") ai.enrichAuto = c.enrichAuto;
        if (typeof c.model === "string" && c.model.trim()) {
          if (ai.provider === "cloud") ai.cloudModel = c.model.trim().slice(0, 120);
          else ai.model = c.model.trim().slice(0, 120);
        }
        updateSettings({ ...s, ai });
        break;
      }
      case "energyCurve": {
        const raw = (c.curve ?? {}) as Record<string, unknown>;
        const pts = Array.isArray(raw.points) ? (raw.points as Record<string, unknown>[]) : [];
        const curve: EnergyCurve = {
          enabled: raw.enabled === true,
          smooth: raw.smooth !== false,
          points: pts.slice(0, 24).map((p) => ({
            start: /^\d{1,2}:\d{2}$/.test(String(p.start ?? "")) ? String(p.start).padStart(5, "0") : "00:00",
            energy: Math.max(1, Math.min(5, Math.round(Number(p.energy) || 3))),
            energyMax: Math.max(0, Math.min(5, Math.round(Number(p.energyMax) || 0))),
            label: String(p.label ?? "").slice(0, 60),
          })),
        };
        updateSettings({ ...s, energyCurve: curve });
        break;
      }
      case "aiEnrich": {
        const p = c.action === "stop" ? aiEnrichStop() : aiEnrichStart(s.ai ?? DEFAULT_SETTINGS.ai);
        void Promise.resolve(p)
          .then(() => aiEnrichStatus())
          .then(setEnrichSt)
          .catch((e) => showToast(String(e)));
        break;
      }
      case "aiReset":
        if (!aiRemoteRef.current.busy) setAiRemote({ busy: false, msgs: [] });
        break;
      case "librarySearch": {
        const q = fold(String(c.q ?? "").trim());
        setLibraryHits(
          q.length < 2
            ? []
            : tracksRef.current
                .filter((t) => !t.missing && !t.disabled && fold(`${t.title} ${t.artist} ${t.album}`).includes(q))
                .slice(0, 80),
        );
        break;
      }
      case "playlistAddTrack": {
        const t = tracksRef.current.find((x) => x.id === c.trackId);
        if (!t) return;
        const tid = t.id;
        void mutateList((ids) => (ids.includes(tid) ? ids : [...ids, tid]));
        setLibraryHits([]);
        showToast(`${t.title} añadida a «${active?.name ?? "la lista"}»`);
        break;
      }
      // ---- Ajustes de emision desde el movil ----
      case "videoInputsUpdate": {
        const list = Array.isArray(c.inputs) ? c.inputs : [];
        const inputs: VideoInput[] = list.slice(0, 32).map((raw: Record<string, unknown>, i: number) => {
          const at = (k2: string) => String(raw[k2] ?? "");
          const k2 = ["file", "rtmp", "ndi", "capture"].includes(at("kind")) ? at("kind") : "ndi";
          const existing = s.video?.inputs?.find((x) => x.id === at("id"));
          return {
            id: existing?.id ?? `i${Date.now().toString(36)}${i}`,
            name: at("name").slice(0, 80),
            kind: k2 as VideoInput["kind"],
            source: at("source").slice(0, 500),
            deviceId: existing?.deviceId ?? "",
            enabled: raw.enabled !== false,
          };
        });
        updateSettings({ ...s, video: { ...s.video, inputs } });
        showToast("Entradas de vídeo actualizadas desde el móvil");
        break;
      }
      case "videoOutputsUpdate": {
        const list = Array.isArray(c.outputs) ? c.outputs : [];
        const fromMobile = list.slice(0, 16).map((raw: Record<string, unknown>, i: number): VideoOutput => {
          const anyRaw = raw as unknown as VideoOutput;
          const kind = anyRaw.kind === "whip" || anyRaw.kind === "rtmp" ? anyRaw.kind : "rtmp";
          return {
            ...anyRaw,
            id: String(anyRaw.id ?? `n${Date.now().toString(36)}${i}`),
            kind,
            name: String(anyRaw.name ?? "").slice(0, 60),
            source: (() => {
              const sent = String(anyRaw.source ?? "").slice(0, 500);
              const real = (s.video?.outputs ?? []).find((o) => o.id === anyRaw.id)?.source ?? "";
              // La URL llegó enmascarada (no la tocaron): se queda la de verdad
              return real && sent === maskStreamUrl(real) ? real : sent;
            })(),
            videoInputId: anyRaw.videoInputId ?? "program",
            fallbackVideoInputId: anyRaw.fallbackVideoInputId ?? "",
            audioSource: anyRaw.audioSource ?? "mixer",
            audioSourceId: anyRaw.audioSourceId ?? "",
            enabled: anyRaw.enabled === true,
            width: Math.max(320, Math.min(7680, Math.round(Number(anyRaw.width) || 1280))),
            height: Math.max(240, Math.min(4320, Math.round(Number(anyRaw.height) || 720))),
            fps: Math.max(1, Math.min(120, Math.round(Number(anyRaw.fps) || 25))),
            bitrateKbps: Math.max(0, Math.min(100000, Math.round(Number(anyRaw.bitrateKbps) || 6000))),
            videoDelayMs: Math.max(-20000, Math.min(20000, Math.round(Number(anyRaw.videoDelayMs) || 0))),
            monitor: anyRaw.monitor === true,
          };
        });
        const keep = (s.video?.outputs ?? []).filter((o) => o.kind !== "rtmp" && o.kind !== "whip");
        updateSettings({ ...s, video: { ...s.video, outputs: [...keep, ...fromMobile] } });
        showToast("Salidas por internet actualizadas desde el móvil");
        break;
      }
      case "streamsUpdate": {
        const list = Array.isArray(c.streams) ? c.streams : [];
        const icecast: IcecastStream[] = list.slice(0, 12).map(
          (raw: Record<string, unknown>, i: number): IcecastStream => {
          const existing = s.streaming.icecast.find((x) => x.id === String(raw.id ?? ""));
          const base = existing ?? ({} as (typeof s.streaming.icecast)[number]);
          const at = (k2: string) => String(raw[k2] ?? "");
          // SRT se configura en el PC: el móvil solo lo enciende o apaga.
          const srt = existing?.protocol === "srt";
          const wanted = at("codec") as IcecastStream["codec"];
          const codec: IcecastStream["codec"] = srt
            ? existing!.codec
            : wanted === "aac" || wanted === "mp3" ? wanted : "flac";
          if (srt) return { ...existing!, enabled: raw.enabled === true, name: at("name").slice(0, 80) || existing!.name };
          return {
            ...base,
            id: existing?.id ?? `st${Date.now().toString(36)}${i}`,
            name: at("name").slice(0, 80) || `Icecast ${i + 1}`,
            enabled: raw.enabled === true,
            host: at("host").slice(0, 120) || "localhost",
            port: Math.max(1, Math.min(65535, Math.round(Number(raw.port) || 8000))),
            mount: at("mount").slice(0, 120) || `/miradio.${codec}`,
            username: at("username").slice(0, 120) || "source",
            // Vacía = sin cambios (el móvil nunca recibe la contraseña)
            password: at("password") ? at("password").slice(0, 200) : base.password ?? "",
            tls: raw.tls === true,
            codec,
            bitrateKbps: codec === "flac" ? 0 : Math.max(32, Math.min(512, Math.round(Number(raw.bitrateKbps) || 128))),
            sampleRate: 48000,
            channels: 2,
            public: raw.public === true,
            stationName: at("stationName").slice(0, 200),
            description: at("description").slice(0, 300),
            genre: at("genre").slice(0, 80),
            }
          },
        );
        updateSettings({ ...s, streaming: { ...s.streaming, icecast, rtmp: s.streaming.rtmp } });
        showToast("Servidores de streaming actualizados desde el móvil");
        break;
      }
    }
  };
  // Sincronización con el maestro: canciones y bloques ya están escritos (se
  // recargan); listas, programas, eventos y campañas los aplica esta ventana.
  useEffect(() => {
    type In = { kind: string; id: string; deleted: boolean; data: unknown };
    // Varios avisos seguidos (la nube aplica por tandas): una sola recarga.
    let libTimer = 0;
    const offLib = listen("cloud://library", () => {
      window.clearTimeout(libTimer);
      libTimer = window.setTimeout(() => void refreshTracksAndBlocks(), 1500);
    });
    const offApply = listen<In[]>("cloud://apply", (e) => {
      const items = Array.isArray(e.payload) ? e.payload : [];
      // Sin los ajustes cargados se guardarían los de fábrica encima de los
      // de verdad: se aplica al terminar de cargar.
      if (!dataLoadedRef.current) {
        pendingCloudRef.current.push(...items);
        return;
      }
      const field = { program: "programs", event: "events", campaign: "campaigns" } as const;
      const sets = items.filter((i) => i.kind in field);
      if (sets.length) {
        setSettings((prev) => {
          const next = { ...prev } as Settings;
          for (const it of sets) {
            const f = field[it.kind as keyof typeof field];
            const list = [...((next[f] as unknown as { id: string }[]) ?? [])];
            const at = list.findIndex((x) => x.id === it.id);
            if (it.deleted) {
              if (at >= 0) list.splice(at, 1);
            } else if (it.data && typeof it.data === "object") {
              if (at >= 0) list[at] = it.data as { id: string };
              else list.push(it.data as { id: string });
            }
            (next as unknown as Record<string, unknown>)[f] = list;
          }
          void saveSettings(next).catch(() => undefined);
          return next;
        });
      }
      for (const it of items.filter((i) => i.kind === "setting" && i.id === "blockLayout" && !i.deleted)) {
        const list = (it.data as { items?: unknown } | null)?.items;
        if (Array.isArray(list)) onBlockLayoutChange(list as Settings["blockLayout"]);
      }
      for (const it of items.filter((i) => i.kind === "playlist")) {
        // La lista que está sonando aquí no se toca desde fuera.
        if (it.id === activeIdRef.current && playingRowRef.current >= 0) continue;
        if (it.deleted) {
          if (playlistsRef.current.length <= 1) continue;
          setPlaylists((prev) => prev.filter((p) => p.id !== it.id));
          if (activeIdRef.current === it.id) setActiveId(playlistsRef.current.find((p) => p.id !== it.id)?.id ?? "");
          void deletePlaylist(it.id).catch(() => undefined);
        } else if (it.data && typeof it.data === "object") {
          const pl = { meta: [], ...(it.data as Playlist), id: it.id };
          setPlaylists((prev) => (prev.some((p) => p.id === pl.id) ? prev.map((p) => (p.id === pl.id ? pl : p)) : [...prev, pl]));
          void savePlaylist(pl).catch(() => undefined);
        }
      }
    });
    return () => {
      void offLib.then((f) => f());
      void offApply.then((f) => f());
    };
  }, [refreshTracksAndBlocks]);
  useEffect(() => {
    const off = listen<Record<string, unknown>>("mobile://cmd", (e) => mobileActions.current(e.payload ?? {}));
    return () => {
      void off.then((f) => f());
    };
  }, []);

  return (
    <div className="app">
      <header className="topbar" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          {settings.logoPath ? (
            <img
              className="brand-logo"
              src={trackUrl({ file: settings.logoPath })}
              alt=""
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
            />
          ) : (
            <LogoRadio size={32} />
          )}
          <div className="brand-txt" data-tauri-drag-region>
            <span className="brand-name" data-tauri-drag-region>{stationName(settings.radioName) || "OmniCaster Studio"}</span>
            <span className="brand-sub" data-tauri-drag-region>
              {settings.slogan.trim() || "Estudio de automatización"}
            </span>
          </div>
        </div>
        <div className="top-drag" data-tauri-drag-region />
        <div className="top-right">
          {importing && <span className="pill pill-warn">Importando…</span>}
          {IS_LINUX && (
            <Suspense fallback={null}>
              <CdRipper tracks={tracks} blocks={blocks} onAdded={() => void refreshTracksAndBlocks()} showToast={showToast} />
            </Suspense>
          )}
          {workstation && (
            <span className="pill pill-auto" title="Este equipo organiza y no emite: sin AutoDJ, eventos ni emisión automática (Ajustes › Maestro)">
              Estación de trabajo
            </span>
          )}
          {aiOn && <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setAiAutoAsk(undefined);
              setShowAiDj(true);
            }}
            title="Asistente de canciones: pide lo que quieres que suene y la IA propone canciones de tu biblioteca"
          >
            IA
          </button>}
          {workstation && (
            <button type="button" className="btn btn-sm btn-accent" onClick={() => setShowStudioLive(true)} title="Control del playout del estudio">
              Directo del estudio
            </button>
          )}
          {autopilotOn && activeAutoEvent && (
            <span
              className="pill pill-event"
              title={`Evento «${activeAutoEvent.name}»: desde las ${activeAutoEvent.start} · ${eventSourceLabel(activeAutoEvent, blocks)}`}
            >
              Evento: {eventSourceLabel(activeAutoEvent, blocks)}
            </span>
          )}
          {autopilotOn && (
            <span className="pill pill-auto">
              AutoDJ</span>
          )}
          <label
            className={`top-switch ${settings.eventsEnabled && !settings.liveMode ? "switch-on" : ""}`}
            title={
              settings.liveMode
                ? "En pausa mientras el modo LIVE está activo; vuelven solos al quitarlo"
                : settings.eventsEnabled
                  ? "Desactivar temporalmente todos los eventos"
                  : "Activar los eventos programados"
            }
          >
            <span className="top-switch-label">{settings.liveMode && settings.eventsEnabled ? "EVENTOS (LIVE)" : "EVENTOS"}</span>
            <span className="switch-track"><span className="switch-knob" /></span>
            <input
              type="checkbox"
              className="sr-only"
              checked={settings.eventsEnabled}
              onChange={(e) => {
                if (!e.target.checked) setManualAuto(null);
                updateSettings({ ...settings, eventsEnabled: e.target.checked });
              }}
            />
          </label>
          <button
            type="button"
            className={`top-live ${audioStreamRunning ? "live" : ""} ${streamBusy || audioWaiting ? "busy" : ""}`}
            onClick={() => void setStreamGroup("audio", !audioStreamRunning && !audioWaiting)}
            disabled={streamBusy || (!audioStreamRunning && !audioWaiting && !audioStreamReady)}
            aria-pressed={audioStreamRunning}
            title={
              audioWaiting
                ? `En espera de la antena. ${waitingOf(streamStatus, false)?.stats ?? ""} Pulsa para dejar de esperar`
                : audioStreamRunning
                ? "Detener la emisión de audio"
                : audioStreamReady
                  ? "Iniciar la emisión de audio"
                  : "Configura una salida Icecast en Streaming"
            }
          >
            <span className="top-live-dot" />
            <span>{audioStreamRunning ? "AUDIO · EN VIVO" : audioWaiting ? "AUDIO · EN ESPERA" : "EMITIR AUDIO"}</span>
          </button>
          <button
            type="button"
            className={`top-live ${videoStreamRunning ? "live" : ""} ${streamBusy || videoWaiting ? "busy" : ""}`}
            onClick={() => void setStreamGroup("video", !videoStreamRunning && !videoWaiting)}
            disabled={streamBusy || (!videoStreamRunning && !videoWaiting && !videoStreamReady)}
            aria-pressed={videoStreamRunning}
            title={
              videoWaiting
                ? `En espera de la antena. ${waitingOf(streamStatus, true)?.stats ?? ""} Pulsa para dejar de esperar`
                : videoStreamRunning
                ? "Detener la emisión de vídeo"
                : videoStreamReady
                  ? "Iniciar la emisión de vídeo"
                  : "Configura una salida de vídeo en Streaming"
            }
          >
            <span className="top-live-dot" />
            <span>{videoStreamRunning ? "VÍDEO · EN VIVO" : videoWaiting ? "VÍDEO · EN ESPERA" : "EMITIR VÍDEO"}</span>
          </button>
          <SysMonitor />
          <Clock />
          <button
            type="button"
            className={`btn btn-sm top-action ${normStatus ? "top-action-busy" : ""}`}
            onClick={openNormalizer}
            title="Abrir la librería: mover entre A/B, normalizar y recortar"
          >
            <IconList size={15} /> Librería
            {normStatus && (
              <span className="top-action-count">
                {normStatus.done}/{normStatus.total}
              </span>
            )}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => openSettings()}
            title="Ajustes de rotación y AutoDJ"
            aria-label="Ajustes"
          >
            <IconGear size={18} />
          </button>
        </div>
        <WindowControls />
      </header>

      <div className="work-row">
      <WorkspaceLayout
        panels={[
          {
            id: "library",
            title: "Biblioteca",
            content: (
              <MusicBrowser
                blockLayout={settingsLoaded ? (settings.blockLayout ?? null) : undefined}
                onBlockLayoutChange={onBlockLayoutChange}
                tracks={tracks}
                blocks={blocks}
                history={history}
                autoBlocks={settings.autoBlocks}
                languages={settings.languages ?? DEFAULT_SETTINGS.languages}
                ai={settings.ai ?? DEFAULT_SETTINGS.ai}
                onToggleAutoBlock={toggleAutoBlock}
                onCreateBlock={handleCreateBlock}
                onRenameBlock={handleRenameBlock}
                onBlocksChanged={async () => setBlocks(await listBlocks())}
                onDeleteBlock={handleDeleteBlock}
                onScan={scanMusicFolder}
                onPickFiles={pickFiles}
                onAdd={addTrack}
                onDelete={handleDeleteTrack}
                onTrackSaved={refreshTracksAndBlocks}
                sourceConfig={{ url: settings.catalogUrl ?? "", token: settings.catalogToken ?? "" }}
                onEditCuts={handleEditCuts}
                pendingEdit={pendingEdit}
                onPendingEditDone={handlePendingEditDone}
                onAssignTrackBlock={assignTrackBlock}
                onPreviewTrack={autoPreview ? startPreview : undefined}
                dropBlockId={dropBlockId}
                onPreviewNow={startPreview}
                onImportPaths={(paths, opts) =>
                  void doImport(paths, "a", opts.blockId ?? null, opts.toPlaylist ? Number.MAX_SAFE_INTEGER : undefined, true)
                }
                showToast={showToast}
              />
            ),
          },
          {
            id: "vu",
            title: "Vúmetro",
            content: (
              <VuMeter
                mixer={native ?? mixer}
                source={settings.vuSource ?? "master"}
                buses={settings.mixerBuses.map((b) => ({ id: b.id, name: b.name }))}
                monitorBusId={settings.monitorBusId}
                onSelect={(vuSource, busId) =>
                  updateSettings({ ...settingsRef.current, vuSource, monitorBusId: busId })
                }
              />
            ),
          },
          {
            id: "center",
            title: "Reproductor y lista",
            content: (
              <div className="workspace-center">
                {relay?.state === "on" && (
                  <div className="call-chip live-chip" role="status">
                    <span className="live-dot live-on" aria-hidden="true" />
                    EN ANTENA DESDE EL ESTUDIO · desde las{" "}
                    {new Date(relay.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </div>
                )}
                {liveRun && (
                  <div className="call-chip live-chip" role="status">
                    <span className="live-dot live-on" aria-hidden="true" />
                    EN DIRECTO · {liveRun.name} · hasta las{" "}
                    {new Date(liveRun.endsAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => endLiveEvent(true)}
                      title="Terminar ya y seguir con la lista"
                    >
                      Terminar
                    </button>
                  </div>
                )}
                {studio.calls.length > 0 && (
                  <button
                    type="button"
                    className="call-chip"
                    onClick={() => muteCaller(!callMuted)}
                    title={callMuted ? "Dar voz al oyente" : "Silenciar al oyente"}
                  >
                    <span className="live-dot live-on" aria-hidden="true" />
                    {callMuted ? "OYENTE SILENCIADO" : "LLAMADA AL AIRE"} ·{" "}
                    {studio.calls[0].name}
                  </button>
                )}
                <LiveBarLive
                  programs={(settings.programs ?? []).filter((program) => program.enabled)}
                  activeId={settings.liveProgramId}
                  live={settings.liveMode}
                  onSelect={(id) => updateSettings({ ...settings, liveProgramId: id })}
                  onToggleLive={(on) => updateSettings({ ...settings, liveMode: on })}
                  onOpenPrograms={() => {
                    setSettingsTab("programs");
                    setSettingsMounted(true);
                    setSettingsOpen(true);
                  }}
                  onOpenAudience={() => setAudienceOpen(true)}
                  recording={recording}
                />
                {audienceOpen && <AudienceModal onClose={() => setAudienceOpen(false)} />}
                {liveCheck && settings.liveMode && !liveCheckInWindow && (
                  <LiveCheckModal
                    deadline={liveCheck.deadline}
                    total={liveCheck.total}
                    program={(settings.programs ?? []).find((pr) => pr.id === settings.liveProgramId)?.name ?? ""}
                    onContinue={continueLive}
                    onEnd={() => endLiveByCheck(false)}
                  />
                )}
                <VideoSwitcher
                  prompterOn={prompter.mode !== "off"}
                  onPrompter={() => setSideReveal((v) => ({ id: "prompter", n: v.n + 1 }))}
                  settings={settings}
                  onChange={(patch) =>
                    updateSettings({
                      ...settings,
                      videoScreen: { ...(settings.videoScreen ?? DEFAULT_SETTINGS.videoScreen), ...patch },
                    })
                  }
                />
                <div
                  className="deck-ctx-wrap"
                  onContextMenu={(e) => {
                    if (liveRun || !deckRow) return;
                    e.preventDefault();
                    setBlockMenu({ trackId: deckRow.id, x: e.clientX, y: e.clientY });
                  }}
                >
                <DeckZoneLive
                  title={liveRun ? liveRun.meta.title : deckRow?.title ?? ""}
                  artist={liveRun ? liveRun.meta.artist : deckRow?.artist ?? ""}
                  album={liveRun ? liveRun.meta.album : deckRow?.album ?? ""}
                  cover={liveRun ? liveRun.meta.cover : deckRow?.cover ?? ""}
                  live={liveRun}
                  spinning={liveRun ? true : !paused && playingRow >= 0}
                  next={nextRow ? nextRow.title : null}
                  nextArtist={nextRow?.artist ?? ""}
                  nextAlbum={nextRow?.album ?? ""}
                  nextCover={nextRow?.cover ?? ""}
                  nextDuration={nextRow?.durationSecs ?? 0}
                  monitorId={streamMonitorId}
                  monitorLive={(settings.video?.returnFps ?? 25) > 1}
                  onAir={!!liveProgram && (videoScreen.enabled || (settings.video?.enabled ?? false))}
                  diag={streamMonitorId ? mDiag[`monitor:${streamMonitorId}`] : undefined}
                  onSeek={seek}
                  isVideo={
                    !liveRun &&
                    !!deckRow &&
                    isVideoFile(tracks.find((t) => t.id === deckRow.id)?.file ?? "")
                  }
                  videoSource={videoSource}
                />
                </div>
                <PlaylistZone
                  playlists={playlists}
                  activeId={view?.id ?? ""}
                  airId={active?.id ?? ""}
                  rows={viewRows}
                  playingRow={view && active && view.id === active.id ? playingRow : -1}
                  nextRow={
                    nextPick
                      ? nextPick.listId === view?.id
                        ? nextPick.index
                        : -1
                      : view && active && view.id === active.id && playingRow >= 0
                        ? playingRow + 1
                        : -1
                  }
                  nextElsewhere={
                    nextPick && nextPick.listId !== view?.id
                      ? `${pickRows?.[nextPick.index]?.title ?? ""} · ${playlists.find((p) => p.id === nextPick.listId)?.name ?? ""}`
                      : ""
                  }
                  autoIds={autoIds}
                  estStart={view && active && view.id === active.id ? estStart : []}
                  onSelect={setViewId}
                  onSetNext={setNextRow}
                  onClearNext={() => setNextPick(null)}
                  onGenerate={() => void generateView()}
                  pastVisible={settings.pastVisible ?? 5}
                  loop={!!view?.loop}
                  onToggleLoop={() => {
                    if (!view) return;
                    void mutateById(view.id, (ids) => ids, undefined, undefined, { loop: !view.loop });
                  }}
                  loopNote={view?.id === active?.id && autopilotOn ? "con el AutoDJ activo no hay bucle (la rellena él)" : ""}
                  leavingRow={
                    removeAfter &&
                    view?.id === removeAfter.listId &&
                    view.id === active?.id &&
                    playingRow >= 0
                      ? playingRow
                      : -1
                  }
                  onNew={() => void newPlaylist()}
                  onRemovePlaylist={() => void removeActivePlaylist()}
                  onClearPlaylist={() => void clearActivePlaylist()}
                  onRename={renamePlaylist}
                  onPlayRow={playViewRow}
                  onReorder={reorderRow}
                  onRemove={removeRow}
                  onDropTrack={dropTrackAt}
                  acts={actViews}
                  suggest={view?.id === active?.id && !workstation ? sugView : undefined}
                  onSuggest={onSuggest}
                  actions={padActions(settings)}
                  onAddAct={(id, row) => putInList(viewIdRef.current, { uid: newActUid(), actionId: id }, row)}
                  onMoveAct={(uid, row) => putInList(viewIdRef.current, { uid, actionId: "" }, row)}
                  onRemoveAct={(uid) => dropAct(viewIdRef.current, uid)}
            onDropBlock={dropBlockAt}
            onDropFiles={(paths, at) => void doImport(paths, "a", null, at, true)}
                  blocks={blocks}
                  onPreview={previewRow}
                  onEditMeta={editRowMeta}
                  onEditCuts={editRowCuts}
                  onToggleBlock={toggleRowBlock}
                />
                {chatCfg.enabled && !chatCfg.floating && (
                  <ChatPanel
                    config={{
                      serverUrl: settings.studioCalls.serverUrl,
                      token: settings.studioCalls.token,
                      name: chatCfg.name || settings.radioName || "Estudio",
                      enabled: chatCfg.enabled,
                    }}
                    floating={false}
                    onToggleFloating={() => setChat({ floating: true })}
                    collapsed={chatCfg.collapsed}
                    onToggleCollapsed={() => setChat({ collapsed: !chatCfg.collapsed })}
                  />
                )}
              </div>
            ),
          },
        ]}
      />
      <SidePanel
        reveal={sideReveal}
        sections={[
          {
            id: "actions",
            title: "Acciones",
            live: !!actionRun?.running,
            tools: (
              <button
                type="button"
                className="btn btn-sm"
                title="Crear y editar acciones (Ajustes › Acciones)"
                onClick={() => {
                  setSettingsTab("actions");
                  setSettingsMounted(true);
                  setSettingsOpen(true);
                }}
              >
                Editar
              </button>
            ),
            content: (
              <ActionPad
                actions={padActions(settings)}
                run={actionRun}
                drag
                onRun={(id) => {
                  try {
                    void lanzaAccion(id);
                  } catch (e) {
                    showToast(e instanceof Error ? e.message : String(e));
                  }
                }}
                onStop={stopAction}
              />
            ),
          },
          {
            id: "prompter",
            title: "Prompter",
            live: prompter.mode !== "off",
            content: <PrompterControl state={prompter} act={(a) => void prompterDo(a)} seEmite={monitorSeEmite} />,
          },
        ]}
      />
      </div>

      <PlayerBarLive
        onOpenMixer={() => void openToolWindow("mixer")}
        touchOn={touchWanted}
        onTouch={() => {
          if (!remoteOn) return showToast("Activa antes el control remoto en Ajustes › Control remoto: el mando táctil lo usa.");
          setTouch({ open: !touch.open });
        }}
        paused={paused}
        autopilot={autopilotOn}
        fadeSeconds={settings.fadeSeconds}
        hasPlaylist={rows.length > 0}
        blocks={blocks}
        defaultBlockId={defaultBlockId}
        rotationValue={rotationValue}
        autoEventLabel={activeAutoEvent ? activeAutoEvent.name || eventSourceLabel(activeAutoEvent, blocks) : null}
        onTogglePlay={() => void togglePlay()}
        onNext={() => void next()}
        onPrev={() => void prev()}
        onAutopilot={setAutopilot}
        onDefaultBlockChange={(id) => chooseRotationRef.current(id)}
        onFadeChange={(s) => updateSettings({ ...settings, fadeSeconds: s })}
        preview={
          preview
            ? {
                title: preview.track.title,
                artist: preview.track.artist,
                cover: preview.track.cover ? trackUrl({ file: preview.track.cover }) : "",
                playing: preview.playing,
                from: preview.from,
                to: preview.to,
              }
            : null
        }
        onPreviewToggle={togglePreview}
        onPreviewStop={stopPreview}
        onPreviewSeek={seekPreview}
        autoPreview={autoPreview}
        onAutoPreview={setAutoPreview}
        cuePfl={cueKeys.length ? cueKeys.every((k) => studioPfl.includes(k)) : null}
        onCuePfl={() =>
          setStudioPfl((cur) =>
            cueKeys.every((k) => cur.includes(k)) ? cur.filter((k) => !cueKeys.includes(k)) : [...cur, ...cueKeys.filter((k) => !cur.includes(k))],
          )
        }
        extra={
          <>
            <TalkButton
              disabled={currentScene(settings) === "manual"}
              on={!!settings.talkActive}
              onSettings={() => openSettings("talk")}
              onToggle={(v) => void setTalk(v).catch((e) => showToast(e instanceof Error ? e.message : String(e)))}
            />
            {talkReady(settings) && (
              <TalkEnable
                scene={currentScene(settings)}
                onRecall={(k) => void recallScene(k).catch((e) => showToast(e instanceof Error ? e.message : String(e)))}
              />
            )}
          </>
        }
      />

      {normalizerMounted && (
        <Suspense fallback={null}>
        <Normalizer
          tracks={tracks}
          blocks={blocks}
          targetLufs={settings.targetLufs}
          truePeakDb={settings.truePeakDb}
          hidden={!normalizerOpen}
          onHide={hideNormalizer}
          onStatus={setNormStatus}
          apiRef={normApiRef}
          onRefresh={refreshTracksAndBlocks}
          languages={settings.languages ?? DEFAULT_SETTINGS.languages}
          onPick={() => void pickFiles()}
          onTarget={(lufs, peak) =>
            updateSettings({ ...settings, targetLufs: lufs, truePeakDb: peak })
          }
          showToast={showToast}
          mixer={mixerRef.current}
        />
        </Suspense>
      )}

      {settingsMounted && (
        <Suspense fallback={null}>
        <SettingsPanel
          settings={settings}
          tracks={tracks}
          blocks={blocks}
          hidden={!settingsOpen}
          onChange={updateSettings}
          onClose={() => setSettingsOpen(false)}
          onPickMusicFolder={() => chooseMusicFolder()}
          onPickLogo={() => chooseLogo()}
          onPickNowPlaying={chooseNowPlayingFile}
          onPickLiveFile={chooseLiveFile}
          onWriteNowPlaying={writeNowPlayingNow}
          onClearLogo={() => removeLogo()}
          onImportAudio={() => importForCampaign()}
          onLaunchEvent={launchEvent}
          showToast={showToast}
          tab={settingsTab}
          onTabChange={setSettingsTab}
          studio={studio}
          callMuted={callMuted}
          onCallMute={muteCaller}
          streamStatus={streamStatus}
          streamBusy={streamBusy}
          onRestartStream={() => void restartStreaming()}
          onToggleStreamGroup={(group, on) => void setStreamGroup(group, on)}
        />
        </Suspense>
      )}

      {showAiDj && aiOn && (
        <AiDj
          ai={settings.ai ?? DEFAULT_SETTINGS.ai}
          context={aiContext}
          insert={aiInsert}
          canNext={workstation ? !!cloudNode.live && cloudNode.live.row >= 0 : playingRow >= 0}
          autoAsk={aiAutoAsk}
          onClose={() => {
            setShowAiDj(false);
            setAiAutoAsk(undefined);
          }}
          showToast={showToast}
        />
      )}
      {showStudioLive && <StudioLive tracks={tracks} onClose={() => setShowStudioLive(false)} showToast={showToast} />}

      {showWelcome && (
        <Welcome
          settings={settings}
          showToast={showToast}
          onDone={(next, rescan) => {
            setSettings(next);
            void saveSettings(next).catch(() => undefined);
            setShowWelcome(false);
            if (rescan) void refreshTracksAndBlocks();
          }}
        />
      )}

      {cutsTrackId && cutsTrack && (
        <TrackEditor
          track={cutsTrack}
          mixer={mixerRef.current}
          onClose={() => setCutsTrackId("")}
          onSaved={() => {
            void refreshTracksAndBlocks();
          }}
          showToast={showToast}
        />
      )}

      {normStatus && !normalizerOpen && (
        <div className={`norm-mini ${normStatus.paused ? "norm-mini-paused" : ""}`} role="status">
          <button
            type="button"
            className="norm-mini-main"
            onClick={openNormalizer}
            title="Abrir la librería"
          >
            <IconWave size={15} />
            <span className="norm-mini-txt">
              <strong>Librería</strong>
              <span title={normStatus.label}>
                {normStatus.paused ? "En pausa" : "Normalizando"} · {normStatus.done}/
                {normStatus.total}
                {normStatus.errors > 0 ? ` · ${normStatus.errors} con error` : ""}
                {normStatus.label ? ` · ${normStatus.label}` : ""}
              </span>
            </span>
            <span className="norm-mini-bar">
              <span
                style={{
                  width: `${(normStatus.done / Math.max(1, normStatus.total)) * 100}%`,
                }}
              />
            </span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => normControl(normStatus.paused ? "resume" : "pause")}
          >
            {normStatus.paused ? "Reanudar" : "Pausar"}
          </button>
          <button
            type="button"
            className="ghost-btn norm-mini-cancel"
            onClick={() => normControl("cancel")}
          >
            Cancelar
          </button>
        </div>
      )}

      {blockMenu && (() => {
        const t = tracks.find((x) => x.id === blockMenu.trackId);
        if (!t) return null;
        return (
          <ContextMenu x={blockMenu.x} y={blockMenu.y} onClose={() => setBlockMenu(null)} title={t.title}>
              <div className="ctx-title">Añadir a una lista</div>
              <div className="ctx-blocks">
                {blocks.length === 0 && <span className="hint">No hay listas creadas.</span>}
                {blocks.map((block) => (
                  <button key={block.id} type="button" className="ctx-item" onClick={() => void toggleRowBlock(t.id, block.id)}>
                    <span className="plrow-block-check">{t.blocks.includes(block.id) ? "✓" : ""}</span>
                    {block.name}
                  </button>
                ))}
              </div>
          </ContextMenu>
        );
      })()}


      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
