//! Archivo de emisión: graba siempre lo que sale al aire en archivos de 30
//! minutos cuadrados con el reloj (14:00, 14:30…), apunta en cada uno qué
//! sonaba y desde qué segundo (canciones, secciones de un programa), y borra
//! lo que tenga más de las horas que se conservan.
//!
//! Para repetir una franja, `archive_replay` une los tramos de esa franja en
//! un archivo con sus capítulos y lo añade a la biblioteca: al emitirse, el
//! título que sale va cambiando igual que la primera vez.
//!
//! El audio es el mismo que va a los encoders (`feed`, desde streaming).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use chrono::{DateTime, Local, TimeZone};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::library::Chapter;
use crate::liverec::RecMeta;
use crate::AppState;

/// Duración de cada archivo (s).
pub const SEGMENT_SECS: i64 = 1800;

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ArchiveConfig {
    pub enabled: bool,
    /// Carpeta ("" = «Archivo de emisión» dentro de la música)
    pub folder: String,
    /// Horas que se conservan
    pub hours: u32,
    /// "aac" o "flac"
    pub codec: String,
    pub bitrate_kbps: u32,
}

impl Default for ArchiveConfig {
    fn default() -> Self {
        ArchiveConfig { enabled: false, folder: String::new(), hours: 24, codec: "aac".into(), bitrate_kbps: 192 }
    }
}

impl ArchiveConfig {
    fn ext(&self) -> &'static str {
        if self.codec == "flac" {
            "flac"
        } else {
            "m4a"
        }
    }
}

/// Archivo que se está grabando: su inicio real (epoch s) y su ruta.
#[derive(Clone, Default)]
struct Current {
    start: i64,
    path: PathBuf,
}

struct Arch {
    tx: Option<SyncSender<Vec<u8>>>,
    writer: Option<JoinHandle<()>>,
    dir: PathBuf,
    config: ArchiveConfig,
    meta: Arc<Mutex<RecMeta>>,
    current: Arc<Mutex<Current>>,
    failed: Arc<AtomicBool>,
}

static ACTIVE: AtomicBool = AtomicBool::new(false);
static ARCH: Mutex<Option<Arch>> = Mutex::new(None);

/// Audio que sale al aire (s16le 48 kHz estéreo).
pub fn feed(data: &[u8]) {
    if !ACTIVE.load(Ordering::Relaxed) {
        return;
    }
    if let Ok(g) = ARCH.try_lock() {
        if let Some(tx) = g.as_ref().and_then(|a| a.tx.as_ref()) {
            let _ = tx.try_send(data.to_vec());
        }
    }
}

pub fn dir_of(data_dir: &Path, config: &ArchiveConfig) -> PathBuf {
    if config.folder.trim().is_empty() {
        crate::library::music_dir_of(&data_dir.to_path_buf()).join("Archivo de emisión")
    } else {
        PathBuf::from(config.folder.trim())
    }
}

fn seg_start(t: i64) -> i64 {
    t - t.rem_euclid(SEGMENT_SECS)
}

/// Nombre por el inicio real (con segundos: el primero tras arrancar no
/// empieza en punto; los demás, a las :00 o :30 exactas).
fn seg_name(start: i64, ext: &str) -> String {
    let dt: DateTime<Local> = Local.timestamp_opt(start, 0).single().unwrap_or_else(Local::now);
    format!("{}.{ext}", dt.format("%Y-%m-%d_%H-%M-%S"))
}

/// Inicio (epoch s) de un archivo del archivo por su nombre.
fn parse_name(name: &str) -> Option<i64> {
    let stem = name.split('.').next()?;
    let naive = chrono::NaiveDateTime::parse_from_str(stem, "%Y-%m-%d_%H-%M-%S").ok()?;
    Local.from_local_datetime(&naive).earliest().map(|d| d.timestamp())
}

fn sidecar(path: &Path) -> PathBuf {
    let mut p = path.as_os_str().to_owned();
    p.push(".tramos.json");
    PathBuf::from(p)
}

fn read_chapters(path: &Path) -> Vec<Chapter> {
    std::fs::read(sidecar(path)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn chapter(at: f64, m: &RecMeta) -> Chapter {
    Chapter {
        at: (at * 10.0).round() / 10.0,
        title: m.title.clone(),
        artist: m.artist.clone(),
        album: m.album.clone(),
        genre: m.genre.clone(),
        cover: m.cover.clone(),
    }
}

/// Apunta un tramo en los tramos del archivo `path`.
fn append(path: &Path, at: f64, m: &RecMeta) {
    let mut list = read_chapters(&path);
    if let Some(last) = list.last() {
        if last.title == m.title && last.artist == m.artist && last.album == m.album {
            return;
        }
    }
    list.push(chapter(at, m));
    if let Ok(json) = serde_json::to_vec_pretty(&list) {
        let _ = std::fs::write(sidecar(path), json);
    }
}

fn now_s() -> i64 {
    Local::now().timestamp()
}

/// FFmpeg para un archivo (uno por media hora: lo cambia el hilo escritor
/// justo al pasar la hora, sin perder muestras).
fn ffmpeg_args(config: &ArchiveConfig, out: &Path) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", "48000", "-ac", "2", "-i", "pipe:0"].iter().map(|s| s.to_string()).collect();
    if config.codec == "flac" {
        a.extend(["-c:a", "flac", "-compression_level", "5", "-sample_fmt", "s16", "-f", "flac"].iter().map(|s| s.to_string()));
    } else {
        a.extend(["-c:a".to_string(), "aac".to_string(), "-b:a".to_string(), format!("{}k", config.bitrate_kbps.clamp(64, 320))]);
        // MP4 fragmentado: sirve aunque OmniCaster se cierre de golpe.
        a.extend(["-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4"].iter().map(|s| s.to_string()));
    }
    a.push("-y".into());
    a.push(out.to_string_lossy().into_owned());
    a
}

fn spawn_file(ffmpeg: &Path, config: &ArchiveConfig, out: &Path) -> Option<(Child, std::process::ChildStdin)> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(ffmpeg_args(config, out)).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
    crate::streaming::configure_no_window(&mut cmd);
    let mut child = cmd.spawn().ok()?;
    let stdin = child.stdin.take()?;
    Some((child, stdin))
}

/// Cierra un archivo sin frenar al escritor.
fn finish(child: Child, stdin: std::process::ChildStdin) {
    drop(stdin);
    let _ = std::thread::Builder::new().name("miradio-archive-close".into()).spawn(move || {
        let mut child = child;
        let _ = child.wait();
    });
}

fn stop_locked(g: &mut Option<Arch>) {
    ACTIVE.store(false, Ordering::SeqCst);
    if let Some(mut a) = g.take() {
        a.tx.take();
        if let Some(w) = a.writer.take() {
            let _ = w.join();
        }
    }
}

/// Aplica la configuración (arranca, para o rearranca si cambió).
#[tauri::command]
pub fn archive_apply(app: AppHandle, state: State<'_, AppState>, config: ArchiveConfig) -> Result<bool, String> {
    let mut g = ARCH.lock().unwrap_or_else(|e| e.into_inner());
    let dir = dir_of(&state.data_dir, &config);
    if let Some(a) = g.as_ref() {
        if config.enabled && a.config == config && a.dir == dir {
            return Ok(true);
        }
    }
    stop_locked(&mut g);
    if !config.enabled {
        return Ok(false);
    }
    let ffmpeg = crate::streaming::find_ffmpeg(&app).ok_or_else(crate::ffmpeg_dl::missing_message)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("No se pudo crear la carpeta del archivo {}: {e}", dir.display()))?;
    let meta = Arc::new(Mutex::new(RecMeta::default()));
    let current = Arc::new(Mutex::new(Current::default()));
    let failed = Arc::new(AtomicBool::new(false));
    let (tx, rx) = sync_channel::<Vec<u8>>(500);
    let writer = {
        let (dir, config, meta, current, failed) = (dir.clone(), config.clone(), meta.clone(), current.clone(), failed.clone());
        std::thread::Builder::new()
            .name("miradio-archive".into())
            .spawn(move || {
                let ext = config.ext();
                let mut open: Option<(Child, std::process::ChildStdin, i64)> = None;
                while let Ok(chunk) = rx.recv() {
                    let now = now_s();
                    let seg = seg_start(now);
                    // Cambio de media hora (o primer audio): archivo nuevo.
                    let switch = match &open {
                        Some((_, _, s)) => seg_start(*s) != seg,
                        None => true,
                    };
                    if switch {
                        if let Some((c, i, _)) = open.take() {
                            finish(c, i);
                        }
                        let start = if now - seg < 2 { seg } else { now };
                        let path = dir.join(seg_name(start, ext));
                        match spawn_file(&ffmpeg, &config, &path) {
                            Some((c, i)) => {
                                *current.lock().unwrap_or_else(|e| e.into_inner()) = Current { start, path: path.clone() };
                                let m = meta.lock().unwrap_or_else(|e| e.into_inner()).clone();
                                if !m.title.is_empty() || !m.artist.is_empty() {
                                    append(&path, 0.0, &m);
                                }
                                open = Some((c, i, start));
                            }
                            None => {
                                failed.store(true, Ordering::SeqCst);
                                break;
                            }
                        }
                    }
                    if let Some((_, stdin, _)) = open.as_mut() {
                        if stdin.write_all(&chunk).is_err() {
                            failed.store(true, Ordering::SeqCst);
                            break;
                        }
                    }
                }
                if let Some((c, i, _)) = open.take() {
                    finish(c, i);
                }
            })
            .map_err(|e| e.to_string())?
    };
    *g = Some(Arch { tx: Some(tx), writer: Some(writer), dir, config, meta, current, failed });
    ACTIVE.store(true, Ordering::SeqCst);
    crate::crashlog::note("Archivo de emisión en marcha");
    Ok(true)
}

/// Lo que suena al aire ha cambiado: nuevo tramo desde este segundo.
#[tauri::command]
pub fn archive_mark(meta: RecMeta) {
    let g = ARCH.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(a) = g.as_ref() {
        *a.meta.lock().unwrap_or_else(|e| e.into_inner()) = meta.clone();
        let cur = a.current.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if !cur.path.as_os_str().is_empty() {
            append(&cur.path, (now_s() - cur.start).max(0) as f64, &meta);
        }
    }
}

/// Hilo de mantenimiento: borra lo que pasa de las horas que se conservan y
/// suelta el archivo si FFmpeg falló (la ventana lo vuelve a arrancar).
pub fn on_startup() {
    let _ = std::thread::Builder::new().name("miradio-archive-keep".into()).spawn(|| {
        let mut last_clean = 0i64;
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let now = now_s();
            let mut g = ARCH.lock().unwrap_or_else(|e| e.into_inner());
            let Some(a) = g.as_ref() else { continue };
            if a.failed.load(Ordering::SeqCst) {
                crate::crashlog::note("El archivo de emisión se detuvo (FFmpeg no graba)");
                stop_locked(&mut g);
                continue;
            }
            if now - last_clean > 600 {
                last_clean = now;
                let (dir, hours) = (a.dir.clone(), a.config.hours.max(1) as i64);
                drop(g);
                clean(&dir, now - hours * 3600);
            }
        }
    });
}

/// Borra los archivos (y sus tramos) que empezaron antes de `before`.
fn clean(dir: &Path, before: i64) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.ends_with(".tramos.json") {
            continue;
        }
        if let Some(start) = parse_name(&name) {
            if start + SEGMENT_SECS < before {
                let p = e.path();
                let _ = std::fs::remove_file(&p);
                let _ = std::fs::remove_file(sidecar(&p));
            }
        }
    }
}

pub fn shutdown() {
    let mut g = ARCH.lock().unwrap_or_else(|e| e.into_inner());
    stop_locked(&mut g);
}

/// Estado: si graba y qué franja hay guardada.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveStatus {
    pub active: bool,
    pub folder: String,
    /// Inicio (epoch ms) del archivo más antiguo
    pub oldest: i64,
    pub files: usize,
}

#[tauri::command]
pub fn archive_status(state: State<'_, AppState>, config: ArchiveConfig) -> ArchiveStatus {
    let dir = dir_of(&state.data_dir, &config);
    let mut oldest = i64::MAX;
    let mut files = 0;
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.ends_with(".tramos.json") {
                continue;
            }
            if let Some(s) = parse_name(&name) {
                files += 1;
                oldest = oldest.min(s);
            }
        }
    }
    ArchiveStatus { active: ACTIVE.load(Ordering::SeqCst), folder: dir.to_string_lossy().into_owned(), oldest: if files > 0 { oldest * 1000 } else { 0 }, files }
}

/// Pieza de un archivo del archivo dentro de una franja.
struct Piece {
    path: PathBuf,
    /// Desde y hasta (s dentro del archivo)
    inpoint: f64,
    outpoint: f64,
    /// Dónde empieza esta pieza dentro de la repetición (s)
    offset: f64,
}

/// Qué archivos cubren [start, end) (epoch s). No entra el que se está
/// grabando (todavía no está cerrado).
fn pieces(dir: &Path, start: i64, end: i64, recording: i64) -> Vec<Piece> {
    let mut found: Vec<(i64, PathBuf)> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.ends_with(".tramos.json") {
                continue;
            }
            if let Some(s) = parse_name(&name) {
                if s + SEGMENT_SECS > start && s < end && s < recording {
                    found.push((s, e.path()));
                }
            }
        }
    }
    found.sort_by_key(|x| x.0);
    // Cada archivo dura hasta la siguiente media hora (o hasta el siguiente
    // archivo, si OmniCaster se reinició entre medias). La posición en la
    // repetición se acumula con lo que dura de verdad cada pieza.
    let mut offset = 0.0;
    let mut out = Vec::new();
    for (k, (s, path)) in found.iter().enumerate() {
        let mut len = (seg_start(*s) + SEGMENT_SECS - s) as f64;
        if let Some((next, _)) = found.get(k + 1) {
            len = len.min((next - s) as f64);
        }
        let inpoint = (start - s).max(0) as f64;
        let outpoint = ((end - s) as f64).min(len);
        if outpoint <= inpoint {
            continue;
        }
        out.push(Piece { path: path.clone(), inpoint, outpoint, offset });
        offset += outpoint - inpoint;
    }
    out
}

/// Capítulos de la repetición: los de cada pieza, movidos a su sitio, y el
/// que estaba sonando al empezar cada pieza, desde su inicio.
fn merged_chapters(list: &[Piece]) -> Vec<Chapter> {
    let mut out: Vec<Chapter> = Vec::new();
    for p in list {
        let chs = read_chapters(&p.path);
        let current = chs.iter().filter(|c| c.at <= p.inpoint).last().cloned();
        if let Some(mut c) = current {
            c.at = p.offset;
            out.push(c);
        }
        for c in chs.iter().filter(|c| c.at > p.inpoint && c.at < p.outpoint) {
            let mut c = c.clone();
            c.at = p.offset + (c.at - p.inpoint);
            out.push(c);
        }
    }
    out.sort_by(|a, b| a.at.total_cmp(&b.at));
    out.dedup_by(|b, a| a.title == b.title && a.artist == b.artist && a.album == b.album);
    out
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReplayDone {
    pub track_id: String,
    pub secs: f64,
    pub chapters: usize,
}

/// Une la franja [start_ms, start_ms + mins) en un archivo con sus tramos y lo
/// añade a la biblioteca («Repeticiones»). Si ya se preparó antes, lo reutiliza.
#[tauri::command]
pub async fn archive_replay(app: AppHandle, state: State<'_, AppState>, config: ArchiveConfig, start_ms: i64, mins: u32, name: String) -> Result<ReplayDone, String> {
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || replay(&app, &data_dir, &config, start_ms / 1000, mins, &name))
        .await
        .map_err(|e| e.to_string())?
}

fn replay(app: &AppHandle, data_dir: &Path, config: &ArchiveConfig, start: i64, mins: u32, name: &str) -> Result<ReplayDone, String> {
    let ffmpeg = crate::streaming::find_ffmpeg(app).ok_or_else(crate::ffmpeg_dl::missing_message)?;
    let dir = dir_of(data_dir, config);
    let end = start + mins.clamp(1, 24 * 60) as i64 * 60;
    let recording = if ACTIVE.load(Ordering::SeqCst) { seg_start(now_s()) } else { i64::MAX };
    let list = pieces(&dir, start, end, recording);
    if list.is_empty() {
        return Err("No hay nada grabado en esa franja (o todavía se está grabando)".into());
    }
    let out_dir = dir.join("Repeticiones");
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let ext = list[0].path.extension().and_then(|e| e.to_str()).unwrap_or("m4a").to_string();
    let from: DateTime<Local> = Local.timestamp_opt(start, 0).single().unwrap_or_else(Local::now);
    let out = out_dir.join(format!("{}_{}min.{ext}", from.format("%Y-%m-%d_%H-%M"), mins));
    let chapters = merged_chapters(&list);
    let secs: f64 = list.iter().map(|p| p.outpoint - p.inpoint).sum();
    // Lista para el concat de FFmpeg (sin recomprimir), con sus cortes.
    let mut txt = String::new();
    for p in &list {
        txt += &format!("file '{}'\n", p.path.to_string_lossy().replace('\'', "'\\''"));
        if p.inpoint > 0.0 {
            txt += &format!("inpoint {:.3}\n", p.inpoint);
        }
        if p.outpoint < (SEGMENT_SECS as f64) - 0.5 {
            txt += &format!("outpoint {:.3}\n", p.outpoint);
        }
    }
    let list_file = out_dir.join(".lista.txt");
    std::fs::write(&list_file, txt).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i"]).arg(&list_file).args(["-c", "copy"]);
    if ext == "m4a" {
        cmd.args(["-movflags", "+faststart"]);
    }
    cmd.arg(&out).stdout(Stdio::null()).stderr(Stdio::piped());
    crate::streaming::configure_no_window(&mut cmd);
    let res = cmd.output().map_err(|e| format!("No se pudo ejecutar FFmpeg: {e}"))?;
    let _ = std::fs::remove_file(&list_file);
    if !res.status.success() || !out.is_file() {
        let err = String::from_utf8_lossy(&res.stderr);
        return Err(format!("No se pudo preparar la repetición: {}", err.lines().last().unwrap_or("error de FFmpeg")));
    }
    if let Ok(json) = serde_json::to_vec_pretty(&chapters) {
        let _ = std::fs::write(sidecar(&out), json);
    }
    let first = chapters.first();
    let title = if name.trim().is_empty() {
        format!("Repetición {} ({})", from.format("%H:%M"), from.format("%d/%m"))
    } else {
        format!("{} ({})", name.trim(), from.format("%d/%m %H:%M"))
    };
    let cover = first.map(|c| c.cover.clone()).unwrap_or_default();
    let id = crate::library::add_recorded(data_dir, &out, (&title, first.map(|c| c.artist.as_str()).unwrap_or(""), "Repeticiones", ""), secs, &cover, chapters.clone(), "")?;
    Ok(ReplayDone { track_id: id, secs, chapters: chapters.len() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_round_trip_and_align() {
        use chrono::Timelike;
        let t = Local.with_ymd_and_hms(2026, 12, 4, 14, 47, 13).unwrap().timestamp();
        let s = seg_start(t);
        let dt = Local.timestamp_opt(s, 0).unwrap();
        assert_eq!((dt.hour(), dt.minute(), dt.second()), (14, 30, 0));
        let n = seg_name(s, "m4a");
        assert_eq!(n, "2026-12-04_14-30-00.m4a");
        assert_eq!(parse_name(&n), Some(s));
        assert_eq!(parse_name("2026-12-04_14-30-00.m4a.tramos.json"), Some(s));
        assert_eq!(parse_name("otra cosa.m4a"), None);
    }

    #[test]
    fn replay_chapters_follow_the_window() {
        let dir = std::env::temp_dir().join(format!("oc-archivo-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let base = Local.with_ymd_and_hms(2026, 12, 4, 10, 0, 0).unwrap().timestamp();
        let m = |t: &str| RecMeta { title: t.into(), artist: "A".into(), ..Default::default() };
        for (seg, list) in [(base, vec![(0.0, "Uno"), (600.0, "Dos"), (1500.0, "Tres")]), (base + 1800, vec![(0.0, "Tres"), (900.0, "Cuatro")])] {
            let path = dir.join(seg_name(seg, "m4a"));
            std::fs::write(&path, b"x").unwrap();
            for (at, t) in list {
                append(&path, at, &m(t));
            }
        }
        // Franja 10:15 – 10:50: empieza con «Dos» (sonaba a las 10:15)
        let list = pieces(&dir, base + 900, base + 3000, i64::MAX);
        assert_eq!(list.len(), 2);
        let ch = merged_chapters(&list);
        let names: Vec<(&str, f64)> = ch.iter().map(|c| (c.title.as_str(), c.at)).collect();
        assert_eq!(names, vec![("Dos", 0.0), ("Tres", 600.0), ("Cuatro", 1800.0)]);
        // El tramo en curso no entra
        assert_eq!(pieces(&dir, base, base + 3600, base + 1800).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
