//! CD de música: detectar el disco, buscar sus datos y grabarlo en FLAC.
//!
//! - El disco se lee con cdparanoia (relee y corrige los errores de lectura);
//!   la tabla de pistas, directamente del lector. Solo en Linux (quiosco).
//! - Los datos salen de MusicBrainz por el identificador del disco y, si no
//!   está, de MusicBrainz y Deezer por álbum y artista. Cada propuesta se
//!   compara con la duración real de las pistas del disco.
//! - La portada, como en el resto de la app: Apple Music, Spotify y, si no
//!   la tienen, la de la ficha encontrada.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha1::{Digest, Sha1};
use tauri::{AppHandle, Emitter, State};

use crate::AppState;

/// Sectores por segundo y bytes de audio por sector de un CD.
const FPS: u32 = 75;
const SECTOR: u64 = 2352;
/// En un CD con parte de datos al final, el audio acaba este tanto antes.
const DATA_GAP: u32 = 11_400;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CdTrack {
    pub number: u32,
    /// Sector de inicio (sin los 150 de la entradilla)
    pub start: u32,
    pub sectors: u32,
    pub duration_secs: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CdDisc {
    pub device: String,
    /// Identificador del disco en MusicBrainz
    pub disc_id: String,
    /// Fin del audio (sector, sin la entradilla)
    pub leadout: u32,
    pub tracks: Vec<CdTrack>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CdStatus {
    /// Hay lector de CD en este equipo
    pub drive: bool,
    /// Está instalado lo necesario para leerlo
    pub ready: bool,
    pub disc: Option<CdDisc>,
    pub error: String,
}

/// Pistas de audio a partir de la tabla del disco: (número, sector, ¿datos?).
fn disc_from_toc(device: &str, entries: &[(u32, u32, bool)], leadout: u32) -> Option<CdDisc> {
    let last_audio = entries.iter().rposition(|e| !e.2)?;
    // Parte de datos detrás del audio (CD «enhanced»)
    let end = match entries.get(last_audio + 1) {
        Some(d) => d.1.saturating_sub(DATA_GAP),
        None => leadout,
    };
    let mut tracks = Vec::new();
    for (i, &(number, start, data)) in entries.iter().enumerate().take(last_audio + 1) {
        if data {
            continue;
        }
        let next = if i == last_audio { end } else { entries[i + 1].1 };
        let sectors = next.saturating_sub(start);
        tracks.push(CdTrack { number, start, sectors, duration_secs: f64::from(sectors) / f64::from(FPS) });
    }
    let first = entries.first()?.0;
    let offsets: Vec<u32> = entries[..=last_audio].iter().map(|e| e.1 + 150).collect();
    let disc_id = musicbrainz_id(first, entries[last_audio].0, end + 150, &offsets);
    Some(CdDisc { device: device.to_string(), disc_id, leadout: end, tracks })
}

/// Identificador de disco de MusicBrainz (offsets con la entradilla de 150).
fn musicbrainz_id(first: u32, last: u32, leadout: u32, offsets: &[u32]) -> String {
    let mut h = Sha1::new();
    h.update(format!("{first:02X}{last:02X}{leadout:08X}"));
    for i in 1..100u32 {
        let v = if i >= first { offsets.get((i - first) as usize).copied().unwrap_or(0) } else { 0 };
        h.update(format!("{v:08X}"));
    }
    base64::engine::general_purpose::STANDARD
        .encode(h.finalize())
        .replace('+', ".")
        .replace('/', "_")
        .replace('=', "-")
}

// ------------------------------------------------------------------ lector

#[cfg(target_os = "linux")]
mod drive {
    use super::*;
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::OpenOptionsExt;

    const READTOCHDR: u64 = 0x5305;
    const READTOCENTRY: u64 = 0x5306;
    const EJECT: u64 = 0x5309;
    const DRIVE_STATUS: u64 = 0x5326;
    const LOCKDOOR: u64 = 0x5329;
    const DISC_OK: i32 = 4;
    const LEADOUT: u8 = 0xAA;

    #[repr(C)]
    struct TocHdr {
        first: u8,
        last: u8,
    }
    #[repr(C)]
    struct TocEntry {
        track: u8,
        adr_ctrl: u8,
        format: u8,
        lba: i32,
        datamode: u8,
    }

    pub fn devices() -> Vec<String> {
        (0..4).map(|i| format!("/dev/sr{i}")).filter(|p| Path::new(p).exists()).collect()
    }

    fn open(dev: &str) -> std::io::Result<std::fs::File> {
        // Sin bloqueo: abrirlo no espera al disco ni cierra la bandeja.
        std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC).open(dev)
    }

    /// ¿Hay un disco puesto y listo?
    pub fn has_disc(dev: &str) -> Result<bool, String> {
        let f = open(dev).map_err(|e| match e.raw_os_error() {
            Some(libc::EACCES) | Some(libc::EPERM) => "Este usuario no tiene permiso para usar el lector de CD".to_string(),
            _ => format!("No se pudo abrir el lector de CD: {e}"),
        })?;
        Ok(unsafe { libc::ioctl(f.as_raw_fd(), DRIVE_STATUS as _, i32::MAX as libc::c_long) } == DISC_OK)
    }

    /// Tabla de pistas (None = no es un CD de música).
    pub fn read(dev: &str) -> Option<CdDisc> {
        let f = open(dev).ok()?;
        let fd = f.as_raw_fd();
        let mut h = TocHdr { first: 0, last: 0 };
        if unsafe { libc::ioctl(fd, READTOCHDR as _, &mut h as *mut TocHdr) } < 0 || h.first == 0 || h.last < h.first {
            return None;
        }
        let entry = |n: u8| -> Option<(u32, bool)> {
            let mut e = TocEntry { track: n, adr_ctrl: 0, format: 1, lba: 0, datamode: 0 };
            let r = unsafe { libc::ioctl(fd, READTOCENTRY as _, &mut e as *mut TocEntry) };
            (r >= 0 && e.lba >= 0).then(|| (e.lba as u32, (e.adr_ctrl >> 4) & 4 != 0))
        };
        let mut list = Vec::new();
        for n in h.first..=h.last {
            let (lba, data) = entry(n)?;
            list.push((u32::from(n), lba, data));
        }
        disc_from_toc(dev, &list, entry(LEADOUT)?.0)
    }

    pub fn eject(dev: &str) -> Result<(), String> {
        let f = open(dev).map_err(|e| e.to_string())?;
        unsafe { libc::ioctl(f.as_raw_fd(), LOCKDOOR as _, 0 as libc::c_long) };
        if unsafe { libc::ioctl(f.as_raw_fd(), EJECT as _, 0 as libc::c_long) } < 0 {
            return Err(format!("No se pudo expulsar el CD: {}", std::io::Error::last_os_error()));
        }
        Ok(())
    }
}

#[cfg(not(target_os = "linux"))]
mod drive {
    use super::*;
    pub fn devices() -> Vec<String> {
        Vec::new()
    }
    pub fn has_disc(_: &str) -> Result<bool, String> {
        Ok(false)
    }
    pub fn read(_: &str) -> Option<CdDisc> {
        None
    }
    pub fn eject(_: &str) -> Result<(), String> {
        Err("Los CD solo se leen en el quiosco (Linux)".into())
    }
}

/// Último disco leído: mientras siga puesto no se vuelve a molestar al lector.
/// (dispositivo, disco; None = hay un disco, pero no es de música)
static LAST: Mutex<Option<(String, Option<CdDisc>)>> = Mutex::new(None);

fn cdparanoia() -> Command {
    let mut c = Command::new("cdparanoia");
    // La AppImage pone sus bibliotecas por delante: los programas del sistema, con las suyas.
    c.env_remove("LD_LIBRARY_PATH");
    c
}

fn has_cdparanoia() -> bool {
    static OK: AtomicBool = AtomicBool::new(false);
    if OK.load(Ordering::Relaxed) {
        return true;
    }
    let ok = cdparanoia().arg("-V").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok();
    OK.store(ok, Ordering::Relaxed);
    ok
}

fn status() -> CdStatus {
    let devs = drive::devices();
    if devs.is_empty() {
        return CdStatus::default();
    }
    let mut st = CdStatus { drive: true, ready: has_cdparanoia(), ..Default::default() };
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    // Grabando: el lector está ocupado y el disco es el que es.
    if RIP.lock().unwrap_or_else(|e| e.into_inner()).running {
        st.disc = last.as_ref().and_then(|l| l.1.clone());
        return st;
    }
    for dev in &devs {
        match drive::has_disc(dev) {
            Ok(true) => {
                if last.as_ref().map(|l| &l.0 != dev).unwrap_or(true) {
                    *last = Some((dev.clone(), drive::read(dev)));
                }
                st.disc = last.as_ref().and_then(|l| l.1.clone());
                return st;
            }
            Ok(false) => {}
            Err(e) => st.error = e,
        }
    }
    *last = None;
    st
}

#[tauri::command]
pub async fn cd_status() -> Result<CdStatus, String> {
    tauri::async_runtime::spawn_blocking(status).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cd_eject(device: String) -> Result<(), String> {
    if RIP.lock().unwrap_or_else(|e| e.into_inner()).running {
        return Err("Se está grabando el CD".into());
    }
    if !drive::devices().contains(&device) {
        return Err("No hay lector de CD".into());
    }
    tauri::async_runtime::spawn_blocking(move || drive::eject(&device)).await.map_err(|e| e.to_string())?
}

// ------------------------------------------------------------ datos del álbum

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AlbumTrack {
    pub title: String,
    pub artist: String,
    pub isrc: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Album {
    /// "musicbrainz" o "deezer"
    pub source: String,
    pub id: String,
    pub album: String,
    pub artist: String,
    pub year: String,
    pub genre: String,
    pub cover: String,
    pub disc: u32,
    pub discs: u32,
    pub tracks: Vec<AlbumTrack>,
    /// Encontrado por el identificador del propio disco
    pub exact: bool,
    /// Diferencia media de duración por pista con el CD (segundos)
    pub diff_secs: Option<f64>,
}

fn agent() -> ureq::Agent {
    // MusicBrainz exige un nombre de programa con contacto.
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .user_agent(concat!("OmniCaster/", env!("CARGO_PKG_VERSION"), " ( https://ngradio.es )"))
        .build()
}

/// JSON de una dirección (Ok(None) = no existe).
fn get(ag: &ureq::Agent, url: &str, query: &[(&str, &str)]) -> Result<Option<Value>, String> {
    let mut req = ag.get(url);
    for (k, v) in query {
        req = req.query(k, v);
    }
    match req.call() {
        Ok(r) => serde_json::from_str(&r.into_string().map_err(|e| e.to_string())?).map(Some).map_err(|e| e.to_string()),
        Err(ureq::Error::Status(404, _)) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn txt(v: &Value, ptr: &str) -> String {
    v.pointer(ptr).and_then(Value::as_str).unwrap_or_default().trim().to_string()
}

fn arr<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

/// Artistas de MusicBrainz, separados por coma como en la biblioteca.
fn credit(v: &Value) -> String {
    let names: Vec<String> = arr(v, "artist-credit").iter().map(|a| txt(a, "/name")).filter(|n| !n.is_empty()).collect();
    names.join(", ")
}

/// Diferencia media de duración con el disco; None si no cuadra el número de pistas.
fn diff(tracks: &[AlbumTrack], disc: &CdDisc) -> Option<f64> {
    if tracks.len() != disc.tracks.len() || tracks.is_empty() {
        return None;
    }
    let d: Vec<f64> = tracks.iter().zip(&disc.tracks).filter_map(|(a, b)| a.duration_secs.map(|x| (x - b.duration_secs).abs())).collect();
    (!d.is_empty()).then(|| d.iter().sum::<f64>() / d.len() as f64)
}

/// Una edición de MusicBrainz: el disco (de los que traiga) que cuadra con el puesto.
fn from_musicbrainz(r: &Value, disc: &CdDisc) -> Option<Album> {
    let artist = credit(r);
    let media = arr(r, "media");
    let mut best: Option<(bool, f64, Album)> = None;
    for (i, m) in media.iter().enumerate() {
        let tracks: Vec<AlbumTrack> = arr(m, "tracks")
            .iter()
            .map(|t| {
                let a = credit(t);
                AlbumTrack {
                    title: txt(t, "/title"),
                    artist: if a.is_empty() { artist.clone() } else { a },
                    isrc: crate::library::clean_isrc(&txt(t, "/recording/isrcs/0")).unwrap_or_default(),
                    duration_secs: t.get("length").and_then(Value::as_f64).map(|ms| ms / 1000.0),
                }
            })
            .collect();
        if tracks.len() != disc.tracks.len() || tracks.is_empty() {
            continue;
        }
        let exact = arr(m, "discs").iter().any(|d| txt(d, "/id") == disc.disc_id);
        let d = diff(&tracks, disc);
        let genre = arr(r, "genres").iter().max_by_key(|g| g.get("count").and_then(Value::as_i64).unwrap_or(0)).map(|g| txt(g, "/name")).unwrap_or_default();
        let id = txt(r, "/id");
        let has_front = r.pointer("/cover-art-archive/front").and_then(Value::as_bool).unwrap_or(false);
        let al = Album {
            source: "musicbrainz".into(),
            album: txt(r, "/title"),
            artist: artist.clone(),
            year: txt(r, "/date").get(..4).unwrap_or_default().to_string(),
            genre,
            cover: if has_front { format!("https://coverartarchive.org/release/{id}/front-1200") } else { String::new() },
            id,
            disc: m.get("position").and_then(Value::as_u64).unwrap_or(i as u64 + 1) as u32,
            discs: media.len() as u32,
            tracks,
            exact,
            diff_secs: d,
        };
        let score = d.unwrap_or(999.0);
        if best.as_ref().map(|b| (exact, -score) > (b.0, -b.1)).unwrap_or(true) {
            best = Some((exact, score, al));
        }
    }
    best.map(|b| b.2)
}

/// Los que cuadran con el disco delante, sin repetir el mismo álbum.
fn rank(mut list: Vec<Album>) -> Vec<Album> {
    list.sort_by(|a, b| {
        b.exact.cmp(&a.exact).then(a.diff_secs.unwrap_or(999.0).total_cmp(&b.diff_secs.unwrap_or(999.0)))
    });
    let mut seen = std::collections::HashSet::new();
    list.retain(|a| seen.insert(format!("{}|{}|{}|{}", a.album.to_lowercase(), a.artist.to_lowercase(), a.year, a.disc)));
    list.truncate(8);
    list
}

const MB: &str = "https://musicbrainz.org/ws/2";
const MB_INC: &str = "recordings+artist-credits+isrcs+genres+discids";

/// Busca el disco puesto por su identificador (y por su tabla de pistas).
#[tauri::command]
pub async fn cd_lookup(disc: CdDisc) -> Result<Vec<Album>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (Some(first), Some(last)) = (disc.tracks.first(), disc.tracks.last()) else { return Ok(Vec::new()) };
        let mut toc = format!("{} {} {}", first.number, last.number, disc.leadout + 150);
        for t in &disc.tracks {
            toc.push_str(&format!(" {}", t.start + 150));
        }
        let ag = agent();
        let ask = |inc: &str| get(&ag, &format!("{MB}/discid/{}", disc.disc_id), &[("toc", &toc), ("inc", inc), ("cdstubs", "no"), ("fmt", "json")]);
        // Si por disco no admite pedir el estilo, sin él.
        let v = ask("recordings artist-credits isrcs genres")
            .or_else(|_| {
                std::thread::sleep(Duration::from_millis(1100));
                ask("recordings artist-credits isrcs")
            })
            .map_err(|e| format!("No se pudo consultar MusicBrainz: {e}"))?;
        let list: Vec<Album> = v.iter().flat_map(|v| arr(v, "releases")).filter_map(|r| from_musicbrainz(r, &disc)).collect();
        // Por la tabla de pistas también salen discos parecidos: solo los que clavan las duraciones.
        Ok(rank(list.into_iter().filter(|a| a.exact || a.diff_secs.is_some_and(|d| d < 3.0)).collect()))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn lucene(s: &str) -> String {
    s.replace(['"', '\\'], " ").trim().to_string()
}

fn search_musicbrainz(album: &str, artist: &str, disc: &CdDisc) -> Result<Vec<Album>, String> {
    let ag = agent();
    let mut q = Vec::new();
    if !album.is_empty() {
        q.push(format!("release:({})", lucene(album).split_whitespace().map(|w| format!("\"{w}\"")).collect::<Vec<_>>().join(" AND ")));
    }
    if !artist.is_empty() {
        q.push(format!("artist:({})", lucene(artist).split_whitespace().map(|w| format!("\"{w}\"")).collect::<Vec<_>>().join(" AND ")));
    }
    let v = get(&ag, &format!("{MB}/release"), &[("query", &q.join(" AND ")), ("limit", "25"), ("fmt", "json")])?;
    let n = disc.tracks.len() as u64;
    let ids: Vec<String> = v
        .iter()
        .flat_map(|v| arr(v, "releases"))
        .filter(|r| arr(r, "media").iter().any(|m| m.get("track-count").and_then(Value::as_u64) == Some(n)))
        .map(|r| txt(r, "/id"))
        .take(4)
        .collect();
    let mut out = Vec::new();
    for id in ids {
        // MusicBrainz pide como mucho una consulta por segundo.
        std::thread::sleep(Duration::from_millis(1100));
        if let Ok(Some(r)) = get(&ag, &format!("{MB}/release/{id}"), &[("inc", &MB_INC.replace('+', " ")), ("fmt", "json")]) {
            out.extend(from_musicbrainz(&r, disc));
        }
    }
    Ok(out)
}

/// Álbum de Deezer; en los de varios discos, el que cuadra con el puesto.
fn from_deezer(a: &Value, tracks: &[Value], disc: &CdDisc) -> Option<Album> {
    let artist = txt(a, "/artist/name");
    let num = |t: &Value| t.get("disk_number").and_then(Value::as_u64).unwrap_or(1) as u32;
    let discs = tracks.iter().map(num).max().unwrap_or(1);
    (1..=discs)
        .filter_map(|d| {
            let list: Vec<AlbumTrack> = tracks
                .iter()
                .filter(|t| num(t) == d)
                .map(|t| AlbumTrack {
                    title: txt(t, "/title"),
                    artist: { let x = txt(t, "/artist/name"); if x.is_empty() { artist.clone() } else { x } },
                    isrc: crate::library::clean_isrc(&txt(t, "/isrc")).unwrap_or_default(),
                    duration_secs: t.get("duration").and_then(Value::as_f64),
                })
                .collect();
            let diff_secs = diff(&list, disc)?;
            Some(Album {
                source: "deezer".into(),
                id: a.get("id").map(|v| v.to_string()).unwrap_or_default(),
                album: txt(a, "/title"),
                artist: artist.clone(),
                year: txt(a, "/release_date").get(..4).unwrap_or_default().to_string(),
                genre: txt(a, "/genres/data/0/name"),
                cover: txt(a, "/cover_xl"),
                disc: d,
                discs,
                tracks: list,
                exact: false,
                diff_secs: Some(diff_secs),
            })
        })
        .min_by(|a, b| a.diff_secs.unwrap_or(999.0).total_cmp(&b.diff_secs.unwrap_or(999.0)))
}

fn search_deezer(album: &str, artist: &str, disc: &CdDisc) -> Result<Vec<Album>, String> {
    const API: &str = "https://api.deezer.com";
    let ag = agent();
    let q = format!("{artist} {album}");
    let v = get(&ag, &format!("{API}/search/album"), &[("q", q.trim()), ("limit", "15")])?;
    let n = disc.tracks.len() as u64;
    let mut out = Vec::new();
    for a in v.iter().flat_map(|v| arr(v, "data")).filter(|a| a.get("nb_tracks").and_then(Value::as_u64).is_some_and(|k| k >= n)).take(6) {
        let Some(id) = a.get("id").and_then(Value::as_u64) else { continue };
        let (Ok(Some(full)), Ok(Some(tr))) = (get(&ag, &format!("{API}/album/{id}"), &[]), get(&ag, &format!("{API}/album/{id}/tracks"), &[("limit", "200")])) else { continue };
        out.extend(from_deezer(&full, arr(&tr, "data"), disc));
    }
    Ok(out)
}

/// Busca por álbum y artista (basta uno de los dos) los que tienen las
/// mismas pistas que el disco puesto.
#[tauri::command]
pub async fn cd_search(disc: CdDisc, album: String, artist: String) -> Result<Vec<Album>, String> {
    let (album, artist) = (album.trim().to_string(), artist.trim().to_string());
    if album.is_empty() && artist.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (mb, dz) = std::thread::scope(|s| {
            let a = s.spawn(|| search_musicbrainz(&album, &artist, &disc));
            let b = s.spawn(|| search_deezer(&album, &artist, &disc));
            let caida = || Err("la búsqueda falló".to_string());
            (a.join().unwrap_or_else(|_| caida()), b.join().unwrap_or_else(|_| caida()))
        });
        if let (Err(e), Err(_)) = (&mb, &dz) {
            return Err(format!("No se pudo buscar el álbum: {e}"));
        }
        let mut list = mb.unwrap_or_default();
        list.extend(dz.unwrap_or_default());
        Ok(rank(list))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Portada del álbum: Apple Music o Spotify; si no la tienen, la de la ficha.
#[tauri::command]
pub async fn cd_cover(state: State<'_, AppState>, album: Album) -> Result<String, String> {
    let dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(t) = album.tracks.first() else { return Ok(album.cover) };
        let api = crate::settings::read_settings(&dir).platform_api;
        let secs = t.duration_secs.unwrap_or(0.0) as u64;
        Ok(crate::platforms::cover_lookup(&api, &t.isrc, &t.title, &t.artist, &album.album, secs).map(|c| c.url).unwrap_or(album.cover))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ------------------------------------------------------------------ grabar

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RipTrack {
    pub number: u32,
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub isrc: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RipRequest {
    pub disc: CdDisc,
    pub album: String,
    pub album_artist: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub genre: String,
    /// Dirección de la portada ("" = sin portada)
    #[serde(default)]
    pub cover: String,
    #[serde(default)]
    pub disc_number: u32,
    #[serde(default)]
    pub disc_total: u32,
    #[serde(default)]
    pub block_id: String,
    pub tracks: Vec<RipTrack>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RipState {
    pub running: bool,
    pub album: String,
    /// Pista del CD que se está leyendo
    pub number: u32,
    /// Posición en lo que se va a grabar (desde 0) y cuántas son
    pub index: usize,
    pub total: usize,
    /// 0..1 de la pista en curso
    pub fraction: f64,
    /// Pistas terminadas y ya en la biblioteca
    pub done: Vec<u32>,
    /// Pistas con trozos que el lector no pudo recuperar
    pub damaged: Vec<u32>,
    pub failed: Vec<RipFail>,
    pub cancelled: bool,
    pub ids: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RipFail {
    pub number: u32,
    pub error: String,
}

static RIP: Mutex<RipState> = Mutex::new(RipState {
    running: false,
    album: String::new(),
    number: 0,
    index: 0,
    total: 0,
    fraction: 0.0,
    done: Vec::new(),
    damaged: Vec::new(),
    failed: Vec::new(),
    cancelled: false,
    ids: Vec::new(),
});
static CANCEL: AtomicBool = AtomicBool::new(false);

fn update(app: Option<&AppHandle>, f: impl FnOnce(&mut RipState)) {
    let st = {
        let mut st = RIP.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut st);
        st.clone()
    };
    if let Some(app) = app {
        let _ = app.emit("cd://rip", st);
    }
}

#[tauri::command]
pub fn cd_rip_state() -> RipState {
    RIP.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
pub fn cd_cancel() {
    CANCEL.store(true, Ordering::Relaxed);
}

/// Espera a un programa mirando si se cancela; `tick` se llama varias veces por segundo.
fn wait(mut child: Child, mut tick: impl FnMut()) -> Result<std::process::ExitStatus, String> {
    loop {
        if CANCEL.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Cancelado".into());
        }
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            return Ok(s);
        }
        tick();
        std::thread::sleep(Duration::from_millis(300));
    }
}

/// Lee una pista del CD a WAV. Devuelve si quedó algún trozo sin recuperar.
fn read_track(mut cmd: Command, device: &str, track: &CdTrack, wav: &Path, mut progress: impl FnMut(f64)) -> Result<bool, String> {
    let mut child = cmd
        .args(["-e", "-w", "-d", device])
        .arg(track.number.to_string())
        .arg(wav)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("No se pudo abrir cdparanoia: {e}"))?;
    // Lo que cuenta mientras lee: solo interesan los saltos («skip») y el último mensaje.
    let err = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let (mut skips, mut last) = (0u32, String::new());
        if let Some(e) = err {
            for line in BufReader::new(e).split(b'\n').map_while(Result::ok) {
                let l = String::from_utf8_lossy(&line);
                if l.contains("[skip]") {
                    skips += 1;
                } else if !l.starts_with("##:") && !l.trim().is_empty() {
                    last = l.trim().chars().take(200).collect();
                }
            }
        }
        (skips, last)
    });
    let expected = u64::from(track.sectors) * SECTOR;
    let st = wait(child, || {
        let len = std::fs::metadata(wav).map(|m| m.len()).unwrap_or(0);
        progress((len as f64 / expected.max(1) as f64).min(1.0));
    });
    let (skips, last) = reader.join().unwrap_or_default();
    if !st?.success() {
        return Err(if last.is_empty() { "El lector no pudo leer la pista".into() } else { format!("El lector no pudo leer la pista ({last})") });
    }
    let len = std::fs::metadata(wav).map(|m| m.len()).unwrap_or(0);
    if len < expected {
        return Err("La pista se ha leído a medias".into());
    }
    Ok(skips > 0)
}

fn flac_args(wav: &Path, cover: Option<&Path>, req: &RipRequest, t: &RipTrack, out: &Path) -> Vec<String> {
    let p = |x: &Path| x.to_string_lossy().into_owned();
    let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-y", "-i"].iter().map(|s| s.to_string()).collect();
    a.push(p(wav));
    if let Some(c) = cover {
        a.extend(["-i".into(), p(c)]);
    }
    a.extend(["-map", "0:a"].iter().map(|s| s.to_string()));
    if cover.is_some() {
        a.extend(["-map", "1:v", "-c:v", "copy", "-disposition:v", "attached_pic", "-metadata:s:v", "comment=Cover (front)"].iter().map(|s| s.to_string()));
    }
    // Tal cual está en el CD: 44,1 kHz y 16 bits
    a.extend(["-c:a", "flac", "-compression_level", "8", "-sample_fmt", "s16", "-map_metadata", "-1"].iter().map(|s| s.to_string()));
    let mut tag = |k: &str, v: &str| {
        if !v.trim().is_empty() {
            a.extend(["-metadata".to_string(), format!("{k}={}", v.trim())]);
        }
    };
    tag("title", &t.title);
    tag("artist", &t.artist);
    tag("album", &req.album);
    tag("album_artist", &req.album_artist);
    tag("date", &req.year);
    tag("genre", &req.genre);
    tag("ISRC", &t.isrc);
    tag("track", &format!("{}/{}", t.number, req.disc.tracks.len()));
    if req.disc_total > 1 {
        tag("disc", &format!("{}/{}", req.disc_number.max(1), req.disc_total));
    }
    a.extend(["-f".into(), "flac".into(), p(out)]);
    a
}

fn run_ffmpeg(ffmpeg: &Path, args: Vec<String>) -> Result<(), String> {
    let mut c = Command::new(ffmpeg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    let child = c.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| format!("No se pudo abrir FFmpeg: {e}"))?;
    if wait(child, || {})?.success() { Ok(()) } else { Err("FFmpeg no pudo crear el FLAC".into()) }
}

/// Descarga la portada (JPEG o PNG, que son las que caben en un FLAC).
fn fetch_cover(url: &str, dir: &Path) -> Option<PathBuf> {
    if !url.starts_with("https://") {
        return None;
    }
    let mut data = Vec::new();
    agent().get(url).call().ok()?.into_reader().take(15 * 1024 * 1024).read_to_end(&mut data).ok()?;
    let ext = crate::library::sniff_image_ext(&data).filter(|e| matches!(*e, "jpg" | "jpeg" | "png"))?;
    let p = dir.join(format!("portada.{ext}"));
    std::fs::write(&p, data).ok()?;
    Some(p)
}

fn rip_one(paranoia: Command, ffmpeg: &Path, data_dir: &PathBuf, tmp: &Path, cover: Option<&Path>, req: &RipRequest, t: &RipTrack, progress: impl FnMut(f64)) -> Result<(String, bool), String> {
    let cd = req.disc.tracks.iter().find(|x| x.number == t.number).ok_or("Esa pista no está en el CD")?;
    let wav = tmp.join(format!("{:02}.wav", t.number));
    let flac = tmp.join(format!("{:02}.flac", t.number));
    let res = (|| {
        let damaged = read_track(paranoia, &req.disc.device, cd, &wav, progress)?;
        let with = run_ffmpeg(ffmpeg, flac_args(&wav, cover, req, t, &flac));
        if with.is_err() {
            if cover.is_none() || CANCEL.load(Ordering::Relaxed) {
                with?;
            } else {
                // Una portada rara no puede dejar fuera la canción
                run_ffmpeg(ffmpeg, flac_args(&wav, None, req, t, &flac))?;
            }
        }
        let id = crate::library::add_ripped(data_dir, &flac, &t.artist, &t.title, &req.block_id)?;
        Ok((id, damaged))
    })();
    let _ = std::fs::remove_file(&wav);
    let _ = std::fs::remove_file(&flac);
    res
}

/// Graba en FLAC las pistas elegidas y las mete en la biblioteca, una a una.
/// Vuelve enseguida: el avance llega por el evento `cd://rip`.
#[tauri::command]
pub async fn cd_rip(app: AppHandle, state: State<'_, AppState>, req: RipRequest) -> Result<(), String> {
    if req.tracks.is_empty() {
        return Err("No hay ninguna pista elegida".into());
    }
    if req.tracks.iter().any(|t| t.title.trim().is_empty() || t.artist.trim().is_empty()) {
        return Err("Todas las pistas necesitan título y artista".into());
    }
    if !drive::devices().contains(&req.disc.device) {
        return Err("No hay lector de CD".into());
    }
    if !has_cdparanoia() {
        return Err("Falta el programa cdparanoia: sudo apt install cdparanoia".into());
    }
    let ffmpeg = crate::streaming::find_ffmpeg(&app).ok_or_else(crate::ffmpeg_dl::missing_message)?;
    // El disco puesto tiene que ser el de la ficha (podrían haberlo cambiado).
    let dev = req.disc.device.clone();
    let now = tauri::async_runtime::spawn_blocking(move || drive::read(&dev)).await.map_err(|e| e.to_string())?;
    if now.map(|d| d.disc_id) != Some(req.disc.disc_id.clone()) {
        return Err("El CD ya no es el mismo: vuelve a ponerlo".into());
    }
    {
        let mut st = RIP.lock().unwrap_or_else(|e| e.into_inner());
        if st.running {
            return Err("Ya se está grabando un CD".into());
        }
        *st = RipState { running: true, album: req.album.clone(), total: req.tracks.len(), number: req.tracks[0].number, ..Default::default() };
    }
    CANCEL.store(false, Ordering::Relaxed);
    let data_dir = state.data_dir.clone();
    std::thread::spawn(move || {
        let tmp = data_dir.join("cd-temp");
        let _ = std::fs::remove_dir_all(&tmp);
        let _ = std::fs::create_dir_all(&tmp);
        let cover = fetch_cover(&req.cover, &tmp);
        for (i, t) in req.tracks.iter().enumerate() {
            if CANCEL.load(Ordering::Relaxed) {
                break;
            }
            update(Some(&app), |s| {
                s.index = i;
                s.number = t.number;
                s.fraction = 0.0;
            });
            let r = rip_one(cdparanoia(), &ffmpeg, &data_dir, &tmp, cover.as_deref(), &req, t, |f| update(Some(&app), |s| s.fraction = f));
            update(Some(&app), |s| match r {
                Ok((id, damaged)) => {
                    s.done.push(t.number);
                    s.ids.push(id);
                    if damaged {
                        s.damaged.push(t.number);
                    }
                }
                Err(_) if CANCEL.load(Ordering::Relaxed) => {}
                Err(error) => s.failed.push(RipFail { number: t.number, error }),
            });
        }
        let _ = std::fs::remove_dir_all(&tmp);
        update(Some(&app), |s| {
            s.running = false;
            s.cancelled = CANCEL.load(Ordering::Relaxed);
        });
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn disc(secs: &[f64]) -> CdDisc {
        let mut pos = 0;
        let tracks = secs.iter().enumerate().map(|(i, s)| {
            let sectors = (s * 75.0) as u32;
            let t = CdTrack { number: i as u32 + 1, start: pos, sectors, duration_secs: *s };
            pos += sectors;
            t
        }).collect();
        CdDisc { device: "/dev/sr0".into(), disc_id: "ID".into(), leadout: pos, tracks }
    }

    /// Ejemplo de la documentación de MusicBrainz.
    #[test]
    fn disc_id_matches_musicbrainz_docs() {
        let e: Vec<(u32, u32, bool)> = [150, 15363, 32314, 46592, 63414, 80489].iter().enumerate().map(|(i, o)| (i as u32 + 1, o - 150, false)).collect();
        let d = disc_from_toc("/dev/sr0", &e, 95462 - 150).unwrap();
        assert_eq!(d.disc_id, "49HHV7Eb8UKF3aQiNmu1GR8vKTY-");
        assert_eq!(d.tracks.len(), 6);
        assert_eq!(d.tracks[0].sectors, 15363 - 150);
    }

    #[test]
    fn data_track_at_the_end_is_left_out() {
        let d = disc_from_toc("/dev/sr0", &[(1, 0, false), (2, 10_000, false), (3, 50_000, true)], 90_000).unwrap();
        assert_eq!(d.tracks.len(), 2);
        assert_eq!(d.leadout, 50_000 - DATA_GAP);
        assert_eq!(d.tracks[1].sectors, 50_000 - DATA_GAP - 10_000);
        assert!(disc_from_toc("/dev/sr0", &[(1, 0, true)], 90_000).is_none(), "un CD de datos no es de música");
    }

    #[test]
    fn musicbrainz_picks_the_disc_that_fits() {
        let r = json!({"id":"r1","title":"Álbum","date":"2004-05-01","artist-credit":[{"name":"Marcos Witt"}],"genres":[{"name":"latin","count":1},{"name":"worship","count":4}],
          "cover-art-archive":{"front":true},
          "media":[
            {"position":1,"tracks":[{"title":"A","length":100000},{"title":"B","length":100000}]},
            {"position":2,"tracks":[{"title":"C","length":200000,"recording":{"isrcs":["ESA011700123"]}},{"title":"D","length":180000,"artist-credit":[{"name":"X"},{"name":"Y"}]}]}]});
        let a = from_musicbrainz(&r, &disc(&[201.0, 180.0])).unwrap();
        assert_eq!((a.disc, a.discs, a.year.as_str(), a.genre.as_str()), (2, 2, "2004", "worship"));
        assert_eq!(a.tracks[0].isrc, "ESA011700123");
        assert_eq!(a.tracks[0].artist, "Marcos Witt");
        assert_eq!(a.tracks[1].artist, "X, Y");
        assert!((a.diff_secs.unwrap() - 0.5).abs() < 0.01);
        assert!(from_musicbrainz(&r, &disc(&[1.0, 2.0, 3.0])).is_none());
    }

    #[test]
    fn deezer_multi_disc_and_ranking() {
        let al = json!({"id":7,"title":"Doble","artist":{"name":"Z"},"release_date":"2010-01-01","cover_xl":"https://x/y.jpg","genres":{"data":[{"name":"Gospel"}]}});
        let tr = vec![json!({"title":"a","duration":100,"disk_number":1}), json!({"title":"b","duration":150,"disk_number":2,"isrc":"ESA011700123"})];
        let a = from_deezer(&al, &tr, &disc(&[151.0])).unwrap();
        assert_eq!((a.disc, a.tracks[0].title.as_str()), (2, "b"));
        let exact = Album { exact: true, album: "E".into(), diff_secs: Some(9.0), ..Default::default() };
        let r = rank(vec![a.clone(), a, exact]);
        assert_eq!(r.len(), 2);
        assert!(r[0].exact);
    }

    /// Grabación completa con un lector de mentira: cdparanoia simulado, FFmpeg de verdad.
    #[cfg(target_os = "linux")]
    #[test]
    fn rips_tags_and_adds_to_library() {
        use std::os::unix::fs::PermissionsExt;
        if Command::new("ffmpeg").arg("-version").output().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("oc-cd-{}", std::process::id()));
        let tmp = dir.join("tmp");
        std::fs::create_dir_all(&tmp).unwrap();
        // 5 = la salida; escribe 2 s de audio y avisa de un salto
        let fake = dir.join("fake.sh");
        std::fs::write(&fake, "#!/bin/sh\nffmpeg -loglevel error -y -f lavfi -i sine=440:r=44100:d=2 -ac 2 \"$6\"\necho '##: 6 [skip] @ 1176' >&2\n").unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let cover = dir.join("c.png");
        assert!(Command::new("ffmpeg").args(["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=red:s=64x64", "-frames:v", "1"]).arg(&cover).status().unwrap().success());
        let req = RipRequest {
            disc: disc(&[2.0]), album: "Disco «Uno»".into(), album_artist: "Varios".into(), year: "1999".into(), genre: "Adoración".into(),
            cover: String::new(), disc_number: 1, disc_total: 2, block_id: "b1".into(),
            tracks: vec![RipTrack { number: 1, title: "Canción / prueba".into(), artist: "Ana, Luis".into(), isrc: "ESA011700123".into() }],
        };
        let (id, damaged) = rip_one(Command::new(&fake), Path::new("ffmpeg"), &dir, &tmp, Some(&cover), &req, &req.tracks[0], |_| {}).unwrap();
        assert!(damaged);
        let lib = crate::library::read_library_public(&dir);
        let t = lib.iter().find(|t| t.id == id).unwrap();
        assert_eq!((t.title.as_str(), t.artist.as_str(), t.album.as_str()), ("Canción / prueba", "Ana, Luis", "Disco «Uno»"));
        assert_eq!((t.year.as_str(), t.genre.as_str(), t.isrc.as_str(), t.album_artist.as_str()), ("1999", "Adoración", "ESA011700123", "Varios"));
        assert_eq!((t.audio_rate, t.audio_bits), (44_100, 16));
        assert!((t.duration_secs - 2.0).abs() < 0.05);
        assert_eq!(t.blocks, vec!["b1".to_string()]);
        assert!(!t.cover.is_empty(), "portada");
        assert!(t.file.ends_with("Ana, Luis - Canción prueba.flac"), "{}", t.file);
        assert_eq!(std::fs::read_dir(&tmp).unwrap().count(), 0, "sin restos");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
