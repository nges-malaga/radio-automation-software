//! WAV importados -> FLAC, en segundo plano.
//!
//! Al importar, la canción entra como WAV (se puede usar al momento). Después,
//! de una en una y con prioridad baja, FFmpeg crea el FLAC, se comprueba que el
//! audio es idéntico muestra a muestra y solo entonces la ficha pasa a apuntar
//! al FLAC. La copia en WAV se borra pasado un rato (`GRACE`), por si algo la
//! estaba leyendo. El original del usuario no se toca nunca: aquí solo entran
//! las copias que hace `import_files` en la carpeta de música.
//!
//! Se quedan en WAV los de coma flotante, 32 y 8 bits: FLAC no los guarda igual.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::library::Track;

const STATE_FILE: &str = "wav-a-flac.json";
/// Lo que se conserva el WAV después de cambiarlo por el FLAC.
const GRACE: u64 = 10 * 60;
const MAX_TRIES: u8 = 3;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct Job {
    id: String,
    tries: u8,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct Trash {
    wav: String,
    flac: String,
    at: u64,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct State {
    pending: Vec<Job>,
    trash: Vec<Trash>,
    /// Tamaño del WAV de las ya convertidas: para reconocerlo si se vuelve a importar.
    sizes: HashMap<String, u64>,
}

static LOCK: Mutex<()> = Mutex::new(());
static RUNNING: AtomicBool = AtomicBool::new(false);

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn load(dir: &Path) -> State {
    fs::read(dir.join(STATE_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn update<R>(dir: &Path, f: impl FnOnce(&mut State) -> R) -> R {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut st = load(dir);
    let r = f(&mut st);
    let tmp = dir.join(format!("{STATE_FILE}.tmp"));
    if let Ok(b) = serde_json::to_vec(&st) {
        if fs::write(&tmp, b).is_ok() {
            let _ = fs::rename(&tmp, dir.join(STATE_FILE));
        }
    }
    r
}

/// Canciones que aún esperan su FLAC (la nube no sube el WAV mientras tanto).
/// Sin conversión en marcha (falta FFmpeg…) no se espera a nadie.
pub fn pending_ids(dir: &Path) -> std::collections::HashSet<String> {
    if !RUNNING.load(Ordering::Relaxed) {
        return Default::default();
    }
    load(dir).pending.into_iter().map(|j| j.id).collect()
}

/// Tamaño del WAV original de cada canción convertida.
pub fn wav_sizes(dir: &Path) -> HashMap<String, u64> {
    load(dir).sizes
}

pub(crate) fn is_wav(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("wav"))
}

/// Bits de un WAV de PCM entero que FLAC guarda sin pérdida (16 o 24).
fn lossless_bits(path: &Path) -> Option<u16> {
    let mut f = fs::File::open(path).ok()?;
    let mut h = [0u8; 12];
    f.read_exact(&mut h).ok()?;
    if !matches!(&h[0..4], b"RIFF" | b"RF64") || &h[8..12] != b"WAVE" {
        return None;
    }
    for _ in 0..64 {
        let mut c = [0u8; 8];
        f.read_exact(&mut c).ok()?;
        let len = u32::from_le_bytes([c[4], c[5], c[6], c[7]]);
        if &c[0..4] == b"fmt " {
            let mut b = vec![0u8; (len as usize).clamp(16, 64)];
            f.read_exact(&mut b).ok()?;
            let u = |i: usize| u16::from_le_bytes([b[i], b[i + 1]]);
            // Extensible: el formato de verdad va en el subformato.
            let tag = if u(0) == 0xFFFE && b.len() >= 26 { u(24) } else { u(0) };
            let (channels, bits) = (u(2), u(14));
            return (tag == 1 && matches!(bits, 16 | 24) && (1..=8).contains(&channels)).then_some(bits);
        }
        f.seek(SeekFrom::Current(i64::from(len) + i64::from(len & 1))).ok()?;
    }
    None
}

fn ffmpeg_cmd(ffmpeg: &Path) -> Command {
    let mut c = Command::new(ffmpeg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Sin ventana y con la prioridad más baja: solo usa lo que sobra.
        c.creation_flags(0x0800_0000 | 0x0000_0040);
    }
    c.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "1"]).stdin(Stdio::null()).stderr(Stdio::null());
    c
}

/// Huella del audio (no del archivo): dos archivos con la misma suenan igual.
fn audio_md5(ffmpeg: &Path, file: &Path) -> Result<String, String> {
    let out = ffmpeg_cmd(ffmpeg)
        .arg("-xerror")
        .arg("-i")
        .arg(file)
        .args(["-map", "0:a:0", "-c:a", "pcm_s24le", "-f", "md5", "-"])
        .output()
        .map_err(|e| format!("No se pudo abrir FFmpeg: {e}"))?;
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if out.status.success() && s.starts_with("MD5=") { Ok(s) } else { Err("No se pudo leer el audio para comprobarlo".into()) }
}

fn encode(ffmpeg: &Path, wav: &Path, out: &Path, bits: u16, t: &Track, cover: Option<&Path>) -> Result<(), String> {
    let mut c = ffmpeg_cmd(ffmpeg);
    c.args(["-threads", "1", "-y", "-i"]).arg(wav);
    if let Some(p) = cover {
        c.arg("-i").arg(p);
    }
    c.args(["-map", "0:a:0"]);
    if cover.is_some() {
        c.args(["-map", "1:v:0", "-c:v", "copy", "-disposition:v", "attached_pic", "-metadata:s:v", "comment=Cover (front)"]);
    }
    c.args(["-c:a", "flac", "-compression_level", "5", "-sample_fmt", if bits == 16 { "s16" } else { "s32" }]);
    for (k, v) in [
        ("title", &t.title),
        ("artist", &t.artist),
        ("album", &t.album),
        ("album_artist", &t.album_artist),
        ("genre", &t.genre),
        ("date", &t.year),
        ("ISRC", &t.isrc),
    ] {
        if !v.trim().is_empty() {
            c.arg("-metadata").arg(format!("{k}={}", v.trim()));
        }
    }
    let st = c.args(["-f", "flac"]).arg(out).stdout(Stdio::null()).status().map_err(|e| format!("No se pudo abrir FFmpeg: {e}"))?;
    if st.success() { Ok(()) } else { Err("FFmpeg no pudo crear el FLAC".into()) }
}

/// Crea el FLAC junto al WAV (con nombre provisional) y comprueba que el audio
/// es idéntico. Si algo falla no queda nada a medias.
fn convert(ffmpeg: &Path, wav: &Path, bits: u16, t: &Track, cover: Option<&Path>) -> Result<PathBuf, String> {
    let mut tmp = wav.as_os_str().to_owned();
    tmp.push(".omnicaster-tmp");
    let tmp = PathBuf::from(tmp);
    let res = (|| {
        if encode(ffmpeg, wav, &tmp, bits, t, cover).is_err() {
            // Con la carátula no ha podido: sin ella.
            encode(ffmpeg, wav, &tmp, bits, t, None)?;
        }
        if audio_md5(ffmpeg, wav)? != audio_md5(ffmpeg, &tmp)? {
            return Err("El FLAC no salió idéntico al WAV".to_string());
        }
        Ok(())
    })();
    if let Err(e) = res {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(tmp)
}

enum Done {
    Converted,
    /// No hay nada que convertir (borrada, formato que se queda en WAV…)
    Skip,
}

fn one(ffmpeg: &Path, dir: &Path, id: &str) -> Result<Done, String> {
    let Some(t) = crate::library::read_library_internal(dir).into_iter().find(|t| t.id == id) else { return Ok(Done::Skip) };
    let wav = PathBuf::from(t.file.trim());
    if !is_wav(&wav) || !wav.is_file() {
        return Ok(Done::Skip);
    }
    let Some(bits) = lossless_bits(&wav) else { return Ok(Done::Skip) };
    let before = crate::analysis::file_signature(&wav);
    let size = fs::metadata(&wav).map(|m| m.len()).unwrap_or(0);
    let cover = Some(PathBuf::from(crate::library::cover_abs(dir, &t.cover)))
        .filter(|p| p.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "jpg" | "jpeg" | "png")));
    let tmp = convert(ffmpeg, &wav, bits, &t, cover.as_deref())?;

    let _g = crate::library::lock_library();
    let mut lib = crate::library::read_library_internal(dir);
    let Some(t) = lib.iter_mut().find(|t| t.id == id) else {
        let _ = fs::remove_file(&tmp);
        return Ok(Done::Skip);
    };
    // Mientras tanto se renombró, se relinkó o cambió el archivo: otra vez.
    if Path::new(t.file.trim()) != wav || crate::analysis::file_signature(&wav) != before {
        let _ = fs::remove_file(&tmp);
        return Err("El archivo cambió mientras se convertía".into());
    }
    let folder = wav.parent().ok_or("El archivo no tiene carpeta")?;
    let stem = wav.file_stem().and_then(|s| s.to_str()).unwrap_or("Pista");
    let flac = crate::library::unique_dest(folder, stem, "flac");
    if let Err(e) = fs::rename(&tmp, &flac) {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    t.file = flac.to_string_lossy().into_owned();
    // Es el mismo audio: el análisis (sonoridad, marcas) sigue valiendo.
    if t.analysis_sig == before {
        t.analysis_sig = crate::analysis::file_signature(&flac);
    }
    crate::library::refresh_audio_quality(t);
    if let Err(e) = crate::library::write_library(dir, &lib) {
        let _ = fs::remove_file(&flac);
        return Err(e);
    }
    update(dir, |st| {
        st.trash.push(Trash { wav: wav.to_string_lossy().into_owned(), flac: flac.to_string_lossy().into_owned(), at: now() });
        st.sizes.insert(id.to_string(), size);
    });
    Ok(Done::Converted)
}

/// Borra los WAV ya sustituidos hace rato. Nunca uno que use alguna canción
/// ni si falta su FLAC.
fn empty_trash(dir: &Path, grace: u64) {
    let due: Vec<Trash> = load(dir).trash.into_iter().filter(|t| now().saturating_sub(t.at) >= grace).collect();
    if due.is_empty() {
        return;
    }
    let lib = crate::library::read_library_internal(dir);
    let mut gone = Vec::new();
    for t in due {
        let wav = Path::new(&t.wav);
        let used = lib.iter().any(|x| Path::new(x.file.trim()) == wav);
        // Si la ficha apunta al FLAC y no está (disco desconectado), el WAV se
        // guarda. Que se haya renombrado al editar el título no importa.
        let safe = Path::new(&t.flac).is_file() || !lib.iter().any(|x| x.file.trim() == t.flac);
        if used || !wav.exists() || (safe && fs::remove_file(wav).is_ok()) {
            gone.push(t.wav);
        }
    }
    update(dir, |st| st.trash.retain(|t| !gone.contains(&t.wav)));
}

/// Canciones recién importadas en WAV: a la cola.
pub fn queue(app: &AppHandle, dir: &Path, ids: Vec<String>) {
    if ids.is_empty() {
        return;
    }
    update(dir, |st| {
        for id in ids {
            if !st.pending.iter().any(|j| j.id == id) {
                st.pending.push(Job { id, tries: 0 });
            }
        }
    });
    start(app, dir, Duration::from_secs(5));
}

pub fn on_startup(app: &AppHandle, dir: &Path) {
    let st = load(dir);
    if !st.pending.is_empty() || !st.trash.is_empty() {
        start(app, dir, Duration::from_secs(60));
    }
}

fn start(app: &AppHandle, dir: &Path, wait: Duration) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let (app, dir) = (app.clone(), dir.to_path_buf());
    let spawned = std::thread::Builder::new().name("miradio-wav-flac".into()).spawn(move || {
        crate::perflog::background_thread();
        std::thread::sleep(wait);
        run(&app, &dir);
    });
    if spawned.is_err() {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

fn run(app: &AppHandle, dir: &Path) {
    // Se busca una vez; si no está, se intenta en la próxima importación o arranque.
    let mut looked = false;
    let mut ffmpeg: Option<PathBuf> = None;
    loop {
        let on = crate::settings::read_settings_public(&dir.to_path_buf()).wav_to_flac;
        if !on {
            // Opción apagada: lo que quede en cola se queda en WAV.
            update(dir, |st| st.pending.clear());
        }
        if let Some(job) = load(dir).pending.first().cloned() {
            if !looked {
                looked = true;
                ffmpeg = crate::streaming::find_ffmpeg(app);
            }
            if let Some(ff) = ffmpeg.clone() {
                let res = one(&ff, dir, &job.id);
                if let Err(e) = &res {
                    eprintln!("WAV a FLAC: {e}");
                }
                update(dir, |st| {
                    st.pending.retain(|j| j.id != job.id);
                    // Al final de la cola; tras varios fallos se queda en WAV.
                    if res.is_err() && job.tries + 1 < MAX_TRIES {
                        st.pending.push(Job { id: job.id.clone(), tries: job.tries + 1 });
                    }
                });
                if matches!(res, Ok(Done::Converted)) {
                    let _ = app.emit("library://changed", ());
                    let _ = app.emit("cloud://library", ());
                }
                // Un respiro entre canciones: el disco también es de la emisión.
                std::thread::sleep(Duration::from_secs(if res.is_err() { 10 } else { 1 }));
                continue;
            }
        }
        empty_trash(dir, GRACE);
        let st = load(dir);
        let stuck = looked && ffmpeg.is_none();
        if st.trash.is_empty() && (st.pending.is_empty() || stuck) {
            RUNNING.store(false, Ordering::SeqCst);
            // Por si entró algo justo ahora.
            if stuck || load(dir).pending.is_empty() || RUNNING.swap(true, Ordering::SeqCst) {
                return;
            }
        }
        std::thread::sleep(Duration::from_secs(5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ff(args: &[&str], out: &Path) {
        assert!(Command::new("ffmpeg").args(["-loglevel", "error", "-y"]).args(args).arg(out).status().unwrap().success());
    }

    #[test]
    fn converts_checks_and_cleans() {
        if Command::new("ffmpeg").arg("-version").output().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("omnicaster-wavflac-{}", std::process::id()));
        let music = dir.join("musica");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&music).unwrap();
        let src = ["-f", "lavfi", "-i", "anoisesrc=c=pink:a=0.4:d=3:r=44100:seed=7", "-ac", "2", "-c:a"];
        let mut lib = Vec::new();
        for (id, codec) in [("a", "pcm_s16le"), ("b", "pcm_s24le"), ("c", "pcm_f32le"), ("d", "pcm_s32le")] {
            let w = music.join(format!("Canción {id}.wav"));
            let mut a = src.to_vec();
            a.push(codec);
            ff(&a, &w);
            lib.push(Track {
                id: id.into(),
                title: format!("Canción {id}"),
                artist: "Artista ñ".into(),
                analysis_sig: crate::analysis::file_signature(&w),
                file: w.to_string_lossy().into_owned(),
                ..Default::default()
            });
        }
        // Ya hay un FLAC con ese nombre: no se pisa.
        fs::write(music.join("Canción a.flac"), b"otro").unwrap();
        crate::library::write_library(&dir, &lib).unwrap();
        let ffm = Path::new("ffmpeg");
        assert!(matches!(one(ffm, &dir, "a"), Ok(Done::Converted)));
        assert!(matches!(one(ffm, &dir, "b"), Ok(Done::Converted)));
        assert!(matches!(one(ffm, &dir, "c"), Ok(Done::Skip)));
        assert!(matches!(one(ffm, &dir, "d"), Ok(Done::Skip)));
        assert!(matches!(one(ffm, &dir, "zz"), Ok(Done::Skip)));
        let now_lib = crate::library::read_library_internal(&dir);
        let f = |id: &str| now_lib.iter().find(|t| t.id == id).unwrap().clone();
        assert!(f("a").file.ends_with("Canción a (2).flac"));
        assert_eq!(fs::read(music.join("Canción a.flac")).unwrap(), b"otro");
        assert!(f("b").file.ends_with("Canción b.flac"));
        assert_eq!((f("a").audio_bits, f("b").audio_bits, f("b").audio_rate), (16, 24, 44100));
        assert_eq!(f("b").analysis_sig, crate::analysis::file_signature(Path::new(&f("b").file)));
        assert!(f("c").file.ends_with(".wav") && f("d").file.ends_with(".wav"));
        for id in ["a", "b"] {
            let w = music.join(format!("Canción {id}.wav"));
            assert_eq!(audio_md5(ffm, &w).unwrap(), audio_md5(ffm, Path::new(&f(id).file)).unwrap());
        }
        // Se reconoce el mismo WAV si se vuelve a importar.
        let w = music.join("Canción b.wav");
        assert_eq!(wav_sizes(&dir)["b"], fs::metadata(&w).unwrap().len());
        // El WAV se conserva un rato y luego se borra; los demás no.
        empty_trash(&dir, GRACE);
        assert!(w.exists());
        empty_trash(&dir, 0);
        assert!(!w.exists() && music.join("Canción c.wav").exists() && load(&dir).trash.is_empty());
        // Un WAV cortado o roto no se sustituye.
        fs::write(music.join("roto.wav"), b"RIFF0000WAVEfmt ").unwrap();
        assert_eq!(lossless_bits(&music.join("roto.wav")), None);
        assert!(!fs::read_dir(&music).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("omnicaster-tmp")));
        let _ = fs::remove_dir_all(&dir);
    }
}
