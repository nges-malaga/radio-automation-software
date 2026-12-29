//! «Enlace directo»: baja a la carpeta de música el archivo de audio de una
//! URL (promos de sellos, tiendas…). El archivo se mira antes de meterlo: si
//! no es audio, o ya está en la biblioteca, no queda nada en el disco.

use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use crate::catalog::disposition_name;
use crate::filedrop::{clean_name, disk_error, free_space, place, sha_of, MAX_BYTES, RESERVE};
use crate::library::Track;
use crate::AppState;

const AUDIO: [&str; 9] = ["flac", "mp3", "ogg", "oga", "opus", "wav", "m4a", "aac", "aiff"];

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Fetched {
    /// Dónde está el archivo (el que ya había, si es un duplicado)
    path: String,
    /// Canción de la biblioteca que ya lo era ("" = es nueva)
    duplicate_of: String,
    sha256: String,
}

fn audio_ext(name: &str) -> Option<String> {
    let e = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    AUDIO.contains(&e.as_str()).then_some(e)
}

fn ext_of_type(ct: &str) -> Option<&'static str> {
    Some(match ct.split(';').next()?.trim().to_ascii_lowercase().as_str() {
        "audio/flac" | "audio/x-flac" => "flac",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/ogg" | "application/ogg" => "ogg",
        "audio/opus" => "opus",
        "audio/wav" | "audio/x-wav" | "audio/wave" | "audio/vnd.wave" => "wav",
        "audio/mp4" | "audio/x-m4a" | "audio/m4a" => "m4a",
        "audio/aac" => "aac",
        "audio/aiff" | "audio/x-aiff" => "aiff",
        _ => return None,
    })
}

/// Último trozo de la dirección, sin parámetros.
fn url_name(url: &str) -> String {
    let path = url.split(['?', '#']).next().unwrap_or("");
    let path = path.splitn(4, '/').nth(3).unwrap_or("");
    percent_encoding::percent_decode_str(path.rsplit('/').next().unwrap_or("")).decode_utf8_lossy().into_owned()
}

/// Nombre y extensión: lo que diga el servidor, la dirección o el tipo.
/// Sin nombre fiable, "" (se pondrá «artista - título»).
fn name_for(disposition: Option<&str>, url: &str, ct: &str) -> Option<(String, String)> {
    let said = disposition.and_then(disposition_name).filter(|n| !n.trim().is_empty());
    for n in [said.clone(), Some(url_name(url))].into_iter().flatten() {
        if let Some(e) = audio_ext(&n) {
            return Some((clean_name(&n), e));
        }
    }
    let e = ext_of_type(ct)?;
    Some((said.map(|n| clean_name(&format!("{n}.{e}"))).unwrap_or_default(), e.to_string()))
}

fn existing<'a>(tracks: &'a [Track], size: u64, sha: &str, isrc: &str) -> Option<&'a Track> {
    let isrc = crate::library::clean_isrc(isrc);
    tracks.iter().find(|t| {
        (isrc.is_some() && crate::library::clean_isrc(&t.isrc) == isrc)
            // La huella solo se calcula de los que ocupan lo mismo.
            || (std::fs::metadata(&t.file).is_ok_and(|m| m.is_file() && m.len() == size) && sha_of(Path::new(&t.file)).as_deref() == Some(sha))
    })
}

fn fetch(tmp: &Path, dir: &Path, url: &str, tracks: impl FnOnce() -> Vec<Track>, on: impl Fn(f64)) -> Result<Fetched, String> {
    let url = url.trim();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Pega una dirección que empiece por https://".into());
    }
    for d in [tmp, dir] {
        std::fs::create_dir_all(d).map_err(disk_error)?;
    }
    let ag = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(20)).timeout_read(Duration::from_secs(60)).build();
    let r = ag.get(url).call().map_err(|e| match e {
        ureq::Error::Status(404 | 410, r) => format!("Ese enlace ya no existe ({})", r.status()),
        ureq::Error::Status(c @ (401 | 403), _) => format!("Ese enlace pide permiso o ha caducado ({c})"),
        ureq::Error::Status(c, _) => format!("El servidor ha respondido con un error ({c})"),
        _ => "No se puede conectar con ese enlace".to_string(),
    })?;
    if r.status() != 200 {
        return Err(format!("El servidor no ha dado el archivo ({})", r.status()));
    }
    let ct = r.header("content-type").unwrap_or("").to_string();
    if ct.to_ascii_lowercase().starts_with("text/html") {
        return Err("Ese enlace abre una página web, no un archivo de audio".into());
    }
    let (mut name, ext) = name_for(r.header("content-disposition"), r.get_url(), &ct)
        .or_else(|| name_for(None, url, &ct))
        .ok_or("Ese enlace no es un archivo de audio (FLAC, MP3, WAV, OGG, M4A…)")?;
    let total = r.header("content-length").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    if total > MAX_BYTES {
        return Err("El archivo pasa de 2000 MB".into());
    }
    if free_space(dir).is_some_and(|f| f < total + RESERVE) {
        return Err("Disco lleno".into());
    }
    let part = tmp.join(format!("enlace-{}.{ext}", uuid::Uuid::new_v4().simple()));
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
            if total > 0 && got as f64 / total as f64 - told >= 0.02 {
                told = got as f64 / total as f64;
                on(told.min(1.0));
            }
        }
        out.sync_all().map_err(disk_error)?;
        drop(out);
        if total > 0 && got < total {
            return Err("Se cortó la descarga".into());
        }
        let sha = format!("{:x}", h.finalize());
        let (title, artist, _, _, _, secs, isrc) = crate::library::read_metadata(&part, String::new(), String::new());
        if secs <= 0.0 && crate::engine::pcm::probe_duration(&part).unwrap_or(0.0) <= 0.0 {
            return Err("El archivo no es audio o está dañado".into());
        }
        if let Some(t) = existing(&tracks(), got, &sha, &isrc) {
            let _ = std::fs::remove_file(&part);
            return Ok(Fetched { path: t.file.clone(), duplicate_of: t.id.clone(), sha256: sha });
        }
        if name.is_empty() {
            let or = |s: &str, d: &str| if s.trim().is_empty() { d.to_string() } else { s.replace(['/', '\\'], "_") };
            name = clean_name(&format!("{} - {}.{ext}", or(&artist, "Artista desconocido"), or(&title, "Sin título")));
        }
        let dest = match place(dir, &name, got, &sha) {
            Ok(p) => {
                // La carpeta de música puede estar en otro disco.
                if std::fs::rename(&part, &p).is_err() {
                    std::fs::copy(&part, &p).map_err(|e| {
                        let _ = std::fs::remove_file(&p);
                        disk_error(e)
                    })?;
                    let _ = std::fs::remove_file(&part);
                }
                p
            }
            // Ya estaba en la carpeta, sin catalogar.
            Err(already) => {
                let _ = std::fs::remove_file(&part);
                already
            }
        };
        Ok(Fetched { path: dest.to_string_lossy().into_owned(), duplicate_of: String::new(), sha256: sha })
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    res
}

/// Baja el audio de `url` a la carpeta de música (sin catalogarlo todavía).
#[tauri::command]
pub async fn url_download(app: AppHandle, state: State<'_, AppState>, job: String, url: String) -> Result<Fetched, String> {
    let data = state.data_dir.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        crate::perflog::background_thread();
        let (tmp, dir) = (data.join(crate::video::CONVERT_DIR), crate::library::music_dir_of(&data));
        let _ = tx.send(fetch(&tmp, &dir, &url, || crate::library::read_library_public(&data), |f| {
            let _ = app.emit("url://progress", serde_json::json!({ "job": job, "fraction": f }));
        }));
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "La descarga se interrumpió".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Un segundo de WAV (con `n` se distinguen).
    fn wav(n: u8) -> Vec<u8> {
        let data = vec![n; 16000];
        let mut v = b"RIFF".to_vec();
        v.extend((36 + data.len() as u32).to_le_bytes());
        v.extend(b"WAVEfmt ");
        v.extend(16u32.to_le_bytes());
        for x in [1u16, 1] {
            v.extend(x.to_le_bytes());
        }
        for x in [8000u32, 16000] {
            v.extend(x.to_le_bytes());
        }
        for x in [2u16, 16] {
            v.extend(x.to_le_bytes());
        }
        v.extend(b"data");
        v.extend((data.len() as u32).to_le_bytes());
        v.extend(data);
        v
    }

    #[test]
    fn nombres() {
        let n = |d: Option<&str>, u: &str, c: &str| name_for(d, u, c).map(|x| x.0);
        assert_eq!(n(Some("attachment; filename=\"Ana - Sol.flac\""), "https://x.es/d?id=1", "").as_deref(), Some("Ana - Sol.flac"));
        assert_eq!(n(None, "https://x.es/promo/Ni%C3%B1a%20-%20Mar.MP3?t=a/b.zip", "application/octet-stream").as_deref(), Some("Niña - Mar.MP3"));
        assert_eq!(n(Some("attachment; filename=\"Ana\""), "https://x.es/d", "audio/mpeg").as_deref(), Some("Ana.mp3"));
        assert_eq!(name_for(None, "https://x.es/descargar", "audio/flac; q=1"), Some((String::new(), "flac".into())));
        assert_eq!(n(None, "https://x.es", "application/zip"), None);
    }

    #[test]
    fn baja_duplicados_y_errores() {
        let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let api = format!("http://127.0.0.1:{}", srv.server_addr().to_ip().unwrap().port());
        std::thread::spawn(move || {
            for r in srv.incoming_requests() {
                let h = |k: &str, v: &str| tiny_http::Header::from_bytes(k, v).unwrap();
                let _ = match r.url() {
                    "/promo" => r.respond(tiny_http::Response::from_data(wav(1)).with_header(h("Content-Disposition", "attachment; filename=\"Ana - Sol.wav\""))),
                    "/tienda" => r.respond(tiny_http::Response::from_data(wav(2)).with_header(h("Content-Type", "audio/wav"))),
                    "/roto.mp3" => r.respond(tiny_http::Response::from_string("nada")),
                    "/web.mp3" => r.respond(tiny_http::Response::from_string("<html>").with_header(h("Content-Type", "text/html"))),
                    _ => r.respond(tiny_http::Response::empty(404)),
                };
            }
        });
        let root = std::env::temp_dir().join(format!("oc-url-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (tmp, dir) = (root.join("tmp"), root.join("musica"));
        let get = |p: &str, lib: Vec<Track>| fetch(&tmp, &dir, &format!("{api}{p}"), || lib, |_| {});
        let files = |d: &Path| std::fs::read_dir(d).unwrap().count();

        let a = get("/promo", vec![]).unwrap();
        assert_eq!((Path::new(&a.path), a.duplicate_of.as_str()), (dir.join("Ana - Sol.wav").as_path(), ""));
        assert_eq!(std::fs::read(&a.path).unwrap(), wav(1));
        // Sin nombre ni etiquetas.
        assert!(get("/tienda", vec![]).unwrap().path.ends_with("Artista desconocido - Sin título.wav"));
        // Ya en la biblioteca con otro nombre: no se duplica.
        let other = root.join("otra.wav");
        std::fs::rename(&a.path, &other).unwrap();
        let t = Track { id: "t1".into(), file: other.display().to_string(), ..Default::default() };
        let d = get("/promo", vec![t]).unwrap();
        assert_eq!((d.duplicate_of.as_str(), Path::new(&d.path)), ("t1", other.as_path()));
        assert_eq!(files(&dir), 1);
        let isrc = Track { id: "t2".into(), isrc: "ES-A01-23-45678".into(), ..Default::default() };
        assert_eq!(existing(&[isrc], 1, "x", "esa012345678").unwrap().id, "t2");
        // Errores: claros y sin restos.
        assert!(get("/no", vec![]).unwrap_err().contains("404"));
        assert!(get("/roto.mp3", vec![]).unwrap_err().contains("no es audio"));
        assert!(get("/web.mp3", vec![]).unwrap_err().contains("página web"));
        assert!(fetch(&tmp, &dir, "file:///etc/passwd", Vec::new, |_| {}).is_err());
        assert_eq!((files(&tmp), files(&dir)), (0, 1));
        let _ = std::fs::remove_dir_all(&root);
    }
}
