//! Catálogo propio de la emisora: baja a la carpeta de música un archivo que
//! ya está en su bucket y comprueba que ha llegado entero. Los videoclips van
//! aparte, a la subcarpeta `video/`, y no entran en la biblioteca.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use crate::filedrop::{clean_name, disk_error, free_space, place, sha_of, MAX_BYTES, RESERVE};
use crate::AppState;

/// De uno en uno: ni se pisan los nombres ni se llena la línea.
static ONE: Mutex<()> = Mutex::new(());
/// Los vídeos, en su propia fila: uno largo no deja esperando a la música.
static ONE_CLIP: Mutex<()> = Mutex::new(());

const AUDIO: &[&str] = &["flac", "mp3"];
const VIDEO: &[&str] = &["mp4"];
/// Subcarpeta de los videoclips dentro de la carpeta de música
const CLIPS_DIR: &str = "video";

/// Nombre real que manda el servidor (`filename*` antes que `filename`).
pub(crate) fn disposition_name(h: &str) -> Option<String> {
    let mut plain = None;
    // Los «;» de dentro de las comillas no separan.
    let mut quoted = false;
    let parts = h.split(|c: char| {
        if c == '"' {
            quoted = !quoted;
        }
        c == ';' && !quoted
    });
    for p in parts {
        let Some((k, v)) = p.split_once('=') else { continue };
        let v = v.trim();
        match k.trim().to_ascii_lowercase().as_str() {
            "filename*" => {
                let raw = v.splitn(3, '\'').nth(2)?;
                return Some(percent_encoding::percent_decode_str(raw).decode_utf8_lossy().into_owned());
            }
            "filename" => plain = Some(v.trim_matches('"').to_string()),
            _ => {}
        }
    }
    plain
}

fn has_ext(name: &str, list: &[&str]) -> bool {
    Path::new(name).extension().and_then(|e| e.to_str()).is_some_and(|e| list.contains(&e.to_ascii_lowercase().as_str()))
}

/// ¿Es un vídeo bajado del catálogo? El escaneo de carpetas no lo mete en la música.
pub(crate) fn is_clip(music: &Path, p: &Path) -> bool {
    p.starts_with(music.join(CLIPS_DIR)) && has_ext(&p.to_string_lossy(), VIDEO)
}

/// El mismo archivo, aunque tenga otro nombre (solo se leen los que miden igual).
fn same_file(dir: &Path, size: u64, sha: &str) -> Option<PathBuf> {
    std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        !has_ext(&p.to_string_lossy(), &["part"])
            && std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() == size)
            && sha_of(p).as_deref() == Some(sha)
    })
}

/// Baja un videoclip a `dir`. El segundo valor dice si ya estaba.
fn fetch_clip(dir: &Path, url: &str, token: &str, fallback: &str, sha: &str, size: u64, on: impl Fn(f64)) -> Result<(PathBuf, bool), String> {
    let _one = ONE_CLIP.lock().unwrap_or_else(|e| e.into_inner());
    let sha = sha.trim().to_lowercase();
    if size > 0 {
        if let Some(p) = same_file(dir, size, &sha) {
            return Ok((p, true));
        }
    }
    fetch(dir, url, token, fallback, &sha, size, VIDEO, true, on)
}

/// Baja una canción a `dir`.
fn fetch_song(dir: &Path, url: &str, token: &str, fallback: &str, sha: &str, size: u64, on: impl Fn(f64)) -> Result<PathBuf, String> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    fetch(dir, url, token, fallback, sha, size, AUDIO, false, on).map(|(p, _)| p)
}

#[allow(clippy::too_many_arguments)]
fn fetch(dir: &Path, url: &str, token: &str, fallback: &str, sha: &str, size: u64, exts: &[&str], any_name: bool, on: impl Fn(f64)) -> Result<(PathBuf, bool), String> {
    let sha = sha.trim().to_lowercase();
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("El catálogo no trae la huella del archivo".into());
    }
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("La dirección del catálogo no es válida".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("No se pudo abrir la carpeta de música: {e}"))?;
    let ag = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(20)).timeout_read(Duration::from_secs(60)).build();
    let mut req = ag.get(url);
    if !token.is_empty() {
        req = req.set("Authorization", &format!("Bearer {token}"));
    }
    let r = req.call().map_err(|e| match e {
        ureq::Error::Status(401 | 403, _) => "El catálogo no acepta el token: revísalo en Ajustes › Nube".to_string(),
        ureq::Error::Status(404 | 410, _) => "Ese archivo ya no está en el catálogo".to_string(),
        ureq::Error::Status(c, _) => format!("El catálogo ha respondido con un error ({c})"),
        _ => "Sin conexión con el catálogo".to_string(),
    })?;
    let name = r.header("content-disposition").and_then(disposition_name).filter(|n| has_ext(n, exts)).unwrap_or_else(|| fallback.replace(['/', '\\'], "_"));
    let name = clean_name(&name);
    let total = r.header("content-length").and_then(|v| v.parse::<u64>().ok()).unwrap_or(size);
    if total > MAX_BYTES {
        return Err("El archivo pasa de 2000 MB".into());
    }
    if let Err(already) = place(dir, &name, total, &sha) {
        return Ok((already, true));
    }
    if free_space(dir).is_some_and(|f| f < total + RESERVE) {
        return Err("Disco lleno".into());
    }
    let part = dir.join(format!("{name}.part"));
    let res = (|| {
        let mut body = r.into_reader();
        let mut out = std::fs::File::create(&part).map_err(disk_error)?;
        let (mut h, mut got, mut buf, mut told) = (Sha256::new(), 0u64, vec![0u8; 128 * 1024], 0.0f64);
        loop {
            let n = body.read(&mut buf).map_err(|_| "Se cortó la descarga".to_string())?;
            if n == 0 {
                break;
            }
            got += n as u64;
            if got > MAX_BYTES {
                return Err("El archivo pasa de 2000 MB".into());
            }
            h.update(&buf[..n]);
            out.write_all(&buf[..n]).map_err(disk_error)?;
            let f = if total > 0 { (got as f64 / total as f64).min(1.0) } else { 0.0 };
            if f - told >= 0.02 {
                told = f;
                on(f);
            }
        }
        out.sync_all().map_err(disk_error)?;
        drop(out);
        if format!("{:x}", h.finalize()) != sha {
            return Err("El archivo ha llegado dañado (no coincide su sha256)".into());
        }
        if let Some(p) = any_name.then(|| same_file(dir, got, &sha)).flatten() {
            let _ = std::fs::remove_file(&part);
            return Ok((p, true));
        }
        let dest = match place(dir, &name, got, &sha) {
            Ok(p) => p,
            Err(already) => {
                let _ = std::fs::remove_file(&part);
                return Ok((already, true));
            }
        };
        std::fs::rename(&part, &dest).map_err(disk_error)?;
        Ok((dest, false))
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    res
}

/// Baja una canción del catálogo a la carpeta de música. Devuelve su ruta.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn catalog_download(
    app: AppHandle,
    state: State<'_, AppState>,
    job: String,
    url: String,
    token: String,
    fallback: String,
    sha256: String,
    size: u64,
) -> Result<String, String> {
    let dir = crate::library::music_dir_of(&state.data_dir);
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        crate::perflog::background_thread();
        let _ = tx.send(fetch_song(&dir, &url, &token, &fallback, &sha256, size, |f| {
            let _ = app.emit("catalog://progress", serde_json::json!({ "job": job, "fraction": f }));
        }));
    });
    let res = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "La descarga se interrumpió".to_string())?;
    res.map(|p| p.to_string_lossy().into_owned())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipSaved {
    path: String,
    /// El mismo archivo ya estaba en la carpeta
    existed: bool,
}

/// Baja un videoclip del catálogo a la subcarpeta `video/` de la carpeta de
/// música. No se da de alta en la biblioteca.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn clip_download(
    app: AppHandle,
    state: State<'_, AppState>,
    job: String,
    url: String,
    token: String,
    fallback: String,
    sha256: String,
    size: u64,
) -> Result<ClipSaved, String> {
    let dir = crate::library::music_dir_of(&state.data_dir).join(CLIPS_DIR);
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        crate::perflog::background_thread();
        let _ = tx.send(fetch_clip(&dir, &url, &token, &fallback, &sha256, size, |f| {
            let _ = app.emit("catalog://progress", serde_json::json!({ "job": job, "fraction": f }));
        }));
    });
    let (path, existed) = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "La descarga se interrumpió".to_string())??;
    Ok(ClipSaved { path: path.to_string_lossy().into_owned(), existed })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nombre_del_servidor() {
        assert_eq!(disposition_name("attachment; filename=\"Ana; Luz - Sol.flac\"").as_deref(), Some("Ana; Luz - Sol.flac"));
        assert_eq!(disposition_name("attachment; filename=\"x.flac\"; filename*=UTF-8''Ni%C3%B1a%20-%20Mar.flac").as_deref(), Some("Niña - Mar.flac"));
        assert_eq!(disposition_name("inline"), None);
    }

    #[test]
    fn baja_comprueba_y_no_deja_restos() {
        let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let api = format!("http://127.0.0.1:{}", srv.server_addr().to_ip().unwrap().port());
        std::thread::spawn(move || {
            for r in srv.incoming_requests() {
                let ok = r.headers().iter().any(|h| h.field.equiv("Authorization") && h.value.as_str() == "Bearer clave");
                let mut resp = tiny_http::Response::from_string("audio").with_status_code(if ok { 200 } else { 401 });
                if r.url().contains("/1/") {
                    resp.add_header(tiny_http::Header::from_bytes("Content-Disposition", "attachment; filename=\"../Ana - Sol.flac\"").unwrap());
                }
                let _ = r.respond(resp);
            }
        });
        let dir = std::env::temp_dir().join(format!("oc-cat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let sha = format!("{:x}", Sha256::digest(b"audio"));
        let get = |id: u32, token: &str, sha: &str| fetch_song(&dir, &format!("{api}/tracks/{id}/file"), token, "AC/DC - T.mp3", sha, 5, |_| {});
        // sha256 distinto: error y ni rastro del archivo.
        assert!(get(1, "clave", &"0".repeat(64)).unwrap_err().contains("sha256"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        assert!(get(1, "otra", &sha).unwrap_err().contains("token"));
        assert_eq!(get(1, "clave", &sha).unwrap(), dir.join("Ana - Sol.flac"));
        assert_eq!(get(1, "clave", &sha).unwrap(), dir.join("Ana - Sol.flac"), "dos veces, un archivo");
        // Sin nombre del servidor: «artista - título».
        assert_eq!(get(2, "clave", &sha).unwrap(), dir.join("AC_DC - T.mp3"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn videoclips_aparte() {
        let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let api = format!("http://127.0.0.1:{}", srv.server_addr().to_ip().unwrap().port());
        let asked = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = asked.clone();
        std::thread::spawn(move || {
            for r in srv.incoming_requests() {
                count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let mut resp = tiny_http::Response::from_string("video");
                // El 3 dice llamarse .exe: no vale y se usa «artista - título».
                let name = if r.url().contains("/3/") { "x.exe" } else { "../Ana - Sol (Oficial).mp4" };
                resp.add_header(tiny_http::Header::from_bytes("Content-Disposition", format!("attachment; filename=\"{name}\"")).unwrap());
                let _ = r.respond(resp);
            }
        });
        let music = std::env::temp_dir().join(format!("oc-clip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&music);
        let dir = music.join(CLIPS_DIR);
        let sha = format!("{:x}", Sha256::digest(b"video"));
        let files = || std::fs::read_dir(&dir).unwrap().count();
        let hits = || asked.load(std::sync::atomic::Ordering::SeqCst);
        let get = |id: u32, sha: &str, size: u64| fetch_clip(&dir, &format!("{api}/clips/{id}/file"), "", "AC/DC - T.mp4", sha, size, |_| {});
        // sha256 distinto: error y ni rastro del archivo.
        assert!(get(1, &"0".repeat(64), 5).unwrap_err().contains("sha256"));
        assert_eq!(files(), 0);
        // Con el nombre del servidor, sin salirse de la carpeta.
        let saved = dir.join("Ana - Sol (Oficial).mp4");
        assert_eq!(get(1, &sha, 5).unwrap(), (saved.clone(), false));
        // Repetido: ni se duplica ni se vuelve a pedir.
        let before = hits();
        assert_eq!(get(1, &sha, 5).unwrap(), (saved.clone(), true));
        assert_eq!(hits(), before);
        // Ya está con otro nombre y el catálogo no dice el tamaño: se baja, se compara y no se duplica.
        let other = dir.join("Otro nombre.mp4");
        std::fs::rename(&saved, &other).unwrap();
        assert_eq!(get(1, &sha.to_uppercase(), 0).unwrap(), (other.clone(), true));
        assert_eq!(files(), 1);
        std::fs::remove_file(&other).unwrap();
        assert_eq!(get(3, &sha, 5).unwrap(), (dir.join("AC_DC - T.mp4"), false));
        // Fuera de la música al escanear; lo demás de la carpeta, como siempre.
        assert!(is_clip(&music, &dir.join("a.mp4")));
        assert!(!is_clip(&music, &dir.join("a.flac")) && !is_clip(&music, &music.join("a.mp4")));
        let _ = std::fs::remove_dir_all(&music);
    }
}
