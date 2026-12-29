//! Catálogo propio de la emisora: baja a la carpeta de música un archivo que
//! ya está en su bucket y comprueba que ha llegado entero.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use crate::filedrop::{clean_name, disk_error, free_space, place, MAX_BYTES, RESERVE};
use crate::AppState;

/// De uno en uno: ni se pisan los nombres ni se llena la línea.
static ONE: Mutex<()> = Mutex::new(());

const AUDIO: [&str; 2] = ["flac", "mp3"];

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

fn is_audio(name: &str) -> bool {
    Path::new(name).extension().and_then(|e| e.to_str()).is_some_and(|e| AUDIO.contains(&e.to_ascii_lowercase().as_str()))
}

fn fetch(dir: &Path, url: &str, token: &str, fallback: &str, sha: &str, size: u64, on: impl Fn(f64)) -> Result<PathBuf, String> {
    let sha = sha.trim().to_lowercase();
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("El catálogo no trae la huella del archivo".into());
    }
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("La dirección del catálogo no es válida".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("No se pudo abrir la carpeta de música: {e}"))?;
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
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
    let name = r.header("content-disposition").and_then(disposition_name).filter(|n| is_audio(n)).unwrap_or_else(|| fallback.replace(['/', '\\'], "_"));
    let name = clean_name(&name);
    let total = r.header("content-length").and_then(|v| v.parse::<u64>().ok()).unwrap_or(size);
    if total > MAX_BYTES {
        return Err("El archivo pasa de 2000 MB".into());
    }
    if let Err(already) = place(dir, &name, total, &sha) {
        return Ok(already);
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
        let dest = match place(dir, &name, got, &sha) {
            Ok(p) => p,
            Err(already) => {
                let _ = std::fs::remove_file(&part);
                return Ok(already);
            }
        };
        std::fs::rename(&part, &dest).map_err(disk_error)?;
        Ok(dest)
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
        let _ = tx.send(fetch(&dir, &url, &token, &fallback, &sha256, size, |f| {
            let _ = app.emit("catalog://progress", serde_json::json!({ "job": job, "fraction": f }));
        }));
    });
    let res = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "La descarga se interrumpió".to_string())?;
    res.map(|p| p.to_string_lossy().into_owned())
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
        let get = |id: u32, token: &str, sha: &str| fetch(&dir, &format!("{api}/tracks/{id}/file"), token, "AC/DC - T.mp3", sha, 5, |_| {});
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
}
