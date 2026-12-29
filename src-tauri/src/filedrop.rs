//! Archivos que manda la nube a este equipo (orden `fileDownload`): lo que se
//! envía al bot de Telegram y no es música va a la carpeta «Descargas».

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};

use crate::AppState;

pub(crate) const MAX_BYTES: u64 = 2000 * 1024 * 1024;
/// Hueco que se deja siempre libre en el disco.
pub(crate) const RESERVE: u64 = 200 * 1024 * 1024;

/// De uno en uno: ni se pisan los nombres ni se llena la línea.
static ONE: Mutex<()> = Mutex::new(());

/// Carpeta «Descargas»: en el quiosco, la compartida por la red; si no, la del usuario.
fn downloads_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let p = app.path();
    let home = || p.home_dir().map(|h| h.join("Descargas"));
    let dir = if crate::winstate::is_kiosk() { home() } else { p.download_dir().or_else(|_| home()) };
    dir.map_err(|_| "No encuentro la carpeta «Descargas»".to_string())
}

/// Nombre de archivo sin rutas ni caracteres que Windows o la red no admitan.
pub(crate) fn clean_name(raw: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let s: String = last
        .chars()
        .map(|c| if c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    // Sin puntos ni espacios en los extremos («..», «.oculto», «nombre.»)
    let s = s.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let (stem, ext) = split_ext(s);
    // Límite de los discos: 255 bytes (con sitio para « (2)» y «.part»)
    let mut stem = stem.to_string();
    while stem.len() + ext.len() > 200 && stem.pop().is_some() {}
    let stem = stem.trim_end();
    let base = stem.split('.').next().unwrap_or("").trim().to_uppercase();
    let reserved = matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (base.len() == 4 && (base.starts_with("COM") || base.starts_with("LPT")) && base.ends_with(|c: char| c.is_ascii_digit()));
    match (stem.is_empty(), reserved) {
        (true, _) => format!("archivo{ext}"),
        (_, true) => format!("_{stem}{ext}"),
        _ => format!("{stem}{ext}"),
    }
}

/// («Guion», «.pdf»); una «extensión» larga o con espacios no lo es.
fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 && name.len() - i <= 12 && !name[i..].contains(' ') => name.split_at(i),
        _ => (name, ""),
    }
}

fn numbered(dir: &Path, name: &str, n: u32) -> PathBuf {
    if n == 1 {
        return dir.join(name);
    }
    let (stem, ext) = split_ext(name);
    dir.join(format!("{stem} ({n}){ext}"))
}

pub(crate) fn sha_of(p: &Path) -> Option<String> {
    let mut f = std::fs::File::open(p).ok()?;
    let mut h = Sha256::new();
    std::io::copy(&mut f, &mut h).ok()?;
    Some(format!("{:x}", h.finalize()))
}

/// Primer nombre libre, o el archivo si ya estaba guardado (la orden llegó dos veces).
pub(crate) fn place(dir: &Path, name: &str, size: u64, sha: &str) -> Result<PathBuf, PathBuf> {
    let mut n = 1;
    loop {
        let p = numbered(dir, name, n);
        match std::fs::symlink_metadata(&p) {
            Err(_) => return Ok(p),
            Ok(m) if m.is_file() && (size == 0 || m.len() == size) && sha_of(&p).as_deref() == Some(sha) => return Err(p),
            Ok(_) => n += 1,
        }
    }
}

/// Espacio libre del disco donde está la carpeta (None = no se sabe, p. ej. en red).
pub(crate) fn free_space(dir: &Path) -> Option<u64> {
    let real = dir.canonicalize().ok()?;
    // Windows: «\\?\C:\…» → «C:\…»
    let real = PathBuf::from(real.to_string_lossy().trim_start_matches(r"\\?\").to_string());
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks.list().iter().filter(|d| real.starts_with(d.mount_point())).max_by_key(|d| d.mount_point().as_os_str().len()).map(|d| d.available_space())
}

pub(crate) fn disk_error(e: std::io::Error) -> String {
    // 28 = ENOSPC (Linux); 112 y 39 = disco lleno (Windows)
    match e.raw_os_error() {
        Some(28) if cfg!(unix) => "Disco lleno".into(),
        Some(112) | Some(39) if cfg!(windows) => "Disco lleno".into(),
        _ => format!("No se pudo guardar: {e}"),
    }
}

fn host(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://127.0.0.1:").map(|_| &url["http://".len()..]))?;
    rest.split(['/', '?', '#']).next().filter(|h| !h.is_empty() && !h.contains('@'))
}

fn fetch(dir: &Path, api: &str, url: &str, name: &str, size: u64, sha: &str) -> Result<PathBuf, String> {
    let sha = sha.trim().to_lowercase();
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("La orden no trae la huella del archivo".into());
    }
    // Solo de la nube a la que está unido este equipo
    if host(url).is_none() || host(url) != host(api) {
        return Err("El enlace no es de la nube de la emisora".into());
    }
    if size > MAX_BYTES {
        return Err("El archivo pasa de 2000 MB".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("No se pudo abrir la carpeta «Descargas»: {e}"))?;
    let name = clean_name(name);
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(already) = place(dir, &name, size, &sha) {
        return Ok(already);
    }
    if free_space(dir).is_some_and(|f| f < size + RESERVE) {
        return Err("Disco lleno".into());
    }
    let part = dir.join(format!("{name}.part"));
    let res = (|| {
        // Sin límite total (un archivo grande tarda), pero no se queda colgado si se corta.
        let ag = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(20)).timeout_read(Duration::from_secs(60)).redirects(0).build();
        let r = ag.get(url).call().map_err(|e| match e {
            ureq::Error::Status(403, _) => "El enlace ha caducado".to_string(),
            ureq::Error::Status(404, _) => "El archivo ya no está en la nube".to_string(),
            ureq::Error::Status(c, _) => format!("La nube ha respondido con un error ({c})"),
            _ => "Sin conexión con la nube".to_string(),
        })?;
        if r.status() != 200 {
            return Err(format!("La nube ha respondido con un error ({})", r.status()));
        }
        let mut body = r.into_reader();
        let mut out = std::fs::File::create(&part).map_err(disk_error)?;
        let (mut h, mut total, mut buf) = (Sha256::new(), 0u64, vec![0u8; 128 * 1024]);
        loop {
            let n = body.read(&mut buf).map_err(|_| "Se cortó la descarga".to_string())?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > MAX_BYTES {
                return Err("El archivo pasa de 2000 MB".into());
            }
            h.update(&buf[..n]);
            out.write_all(&buf[..n]).map_err(disk_error)?;
        }
        out.sync_all().map_err(disk_error)?;
        drop(out);
        if format!("{:x}", h.finalize()) != sha {
            return Err("El archivo ha llegado dañado".into());
        }
        let dest = match place(dir, &name, total, &sha) {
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

/// Baja un archivo de la nube a «Descargas». Vuelve cuando ya está guardado, con su ruta.
#[tauri::command]
pub async fn file_download(app: AppHandle, state: State<'_, AppState>, url: String, name: String, size: u64, sha256: String) -> Result<String, String> {
    let dir = downloads_dir(&app)?;
    let api = crate::cloud::read_join(&state.data_dir).ok_or("Este equipo no está unido a la nube")?.api;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        crate::perflog::background_thread();
        let _ = tx.send(fetch(&dir, &api, &url, &name, size, &sha256));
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
    fn names_are_safe() {
        assert_eq!(clean_name("Guion domingo.pdf"), "Guion domingo.pdf");
        assert_eq!(clean_name("../../etc/passwd"), "passwd");
        assert_eq!(clean_name("C:\\Windows\\x.dll"), "x.dll");
        assert_eq!(clean_name("a:b?.zip"), "a_b_.zip");
        assert_eq!(clean_name(".."), "archivo");
        assert_eq!(clean_name("con.txt"), "_con.txt");
        assert_eq!(clean_name("nul"), "_nul");
        let long = clean_name(&format!("{}.pdf", "ñ".repeat(300)));
        assert!(long.len() <= 200 && long.ends_with("ñ.pdf"));
    }

    #[test]
    fn downloads_checks_and_never_overwrites() {
        let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let api = format!("http://127.0.0.1:{}", srv.server_addr().to_ip().unwrap().port());
        std::thread::spawn(move || {
            for r in srv.incoming_requests() {
                let code = if r.url().contains("caducado") { 403 } else { 200 };
                let _ = r.respond(tiny_http::Response::from_string("hola").with_status_code(code));
            }
        });
        let dir = std::env::temp_dir().join(format!("oc-drop-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let sha = format!("{:x}", Sha256::digest(b"hola"));
        let url = format!("{api}/descarga/x");
        let get = |u: &str, s: &str| fetch(&dir, &api, u, "Guion.pdf", 4, s);
        assert_eq!(get(&url, &sha).unwrap(), dir.join("Guion.pdf"));
        assert_eq!(get(&url, &sha).unwrap(), dir.join("Guion.pdf"), "la misma orden dos veces");
        std::fs::write(dir.join("Guion.pdf"), "otro").unwrap();
        assert_eq!(get(&url, &sha).unwrap(), dir.join("Guion (2).pdf"));
        assert_eq!(std::fs::read(dir.join("Guion.pdf")).unwrap(), b"otro");
        assert_eq!(get(&url, &"0".repeat(64)).unwrap_err(), "El archivo ha llegado dañado");
        assert_eq!(get(&format!("{api}/caducado"), &"1".repeat(64)).unwrap_err(), "El enlace ha caducado");
        assert!(get("https://malo.example/x", &sha).is_err());
        assert!(fetch(&dir, "https://cloud.ngradio.es", "https://cloud.ngradio.es@malo.example/x", "a", 1, &sha).is_err());
        assert_eq!(fetch(&dir, &api, &url, "a", MAX_BYTES + 1, &sha).unwrap_err(), "El archivo pasa de 2000 MB");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2, "sin restos .part");
        assert!(free_space(&dir).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
