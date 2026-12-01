//! FFmpeg del receptor: el que haya junto al programa, el descargado en
//! `<datos>/ffmpeg` o el del sistema. En Windows, si no hay ninguno, se
//! descarga solo (BtbN/FFmpeg-Builds, LGPL, comprobando su SHA-256).

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use sha2::{Digest, Sha256};

const BASE: &str = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest";
const FLAVOR: &str = "win64-lgpl";

fn exe_name() -> &'static str {
    if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    }
}

fn managed(dir: &Path) -> PathBuf {
    dir.join("ffmpeg").join(exe_name())
}

/// FFmpeg a usar, si hay alguno.
pub fn find(dir: &Path) -> Option<PathBuf> {
    if let Ok(p) = std::env::var("OMNICASTER_FFMPEG") {
        let p = PathBuf::from(p);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Some(p) = std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join(exe_name()))) {
        if p.is_file() {
            return Some(p);
        }
    }
    let m = managed(dir);
    if m.is_file() {
        return Some(m);
    }
    // El del sistema (PATH)
    let mut cmd = std::process::Command::new(exe_name());
    cmd.arg("-version").stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    crate::receiver::no_window(&mut cmd);
    cmd.status().ok().filter(|s| s.success()).map(|_| PathBuf::from(exe_name()))
}

/// Elige de checksums.sha256 la versión estable más alta para Windows
/// (`ffmpeg-nX.Y-latest-win64-lgpl-X.Y.zip`); si no hay, master.
pub fn choose_asset(checksums: &str) -> Option<(String, String)> {
    let mut best: Option<((u32, u32), String, String)> = None;
    let mut master: Option<(String, String)> = None;
    for line in checksums.lines() {
        let mut parts = line.split_whitespace();
        let (Some(sha), Some(name)) = (parts.next(), parts.next()) else { continue };
        let name = name.trim_start_matches('*');
        if sha.len() != 64 || !name.ends_with(".zip") || name.contains("-shared") {
            continue;
        }
        if name == format!("ffmpeg-master-latest-{FLAVOR}.zip") {
            master = Some((name.to_string(), sha.to_lowercase()));
            continue;
        }
        let Some(rest) = name.strip_prefix("ffmpeg-n") else { continue };
        let Some((ver, tail)) = rest.split_once("-latest-") else { continue };
        if !tail.starts_with(&format!("{FLAVOR}-")) {
            continue;
        }
        let mut it = ver.split('.').map(|x| x.parse::<u32>().ok());
        let (Some(Some(a)), Some(Some(b))) = (it.next(), it.next()) else { continue };
        if best.as_ref().map(|(v, _, _)| (a, b) > *v).unwrap_or(true) {
            best = Some(((a, b), name.to_string(), sha.to_lowercase()));
        }
    }
    best.map(|(_, n, s)| (n, s)).or(master)
}

/// Descarga e instala FFmpeg en `<datos>/ffmpeg`. `progress(0..1)`.
pub fn download(dir: &Path, mut progress: impl FnMut(f64)) -> Result<PathBuf, String> {
    if !cfg!(windows) {
        return Err("Instala FFmpeg con el gestor de paquetes del sistema (p. ej. sudo apt install ffmpeg)".into());
    }
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .redirects(8)
        .user_agent("OmniCaster-Receptor")
        .build();
    let sums = agent
        .get(&format!("{BASE}/checksums.sha256"))
        .call()
        .map_err(|e| format!("No se pudo consultar FFmpeg: {e}"))?
        .into_string()
        .map_err(|e| e.to_string())?;
    let (asset, sha) = choose_asset(&sums).ok_or("No se encontró FFmpeg para Windows")?;
    let resp = agent.get(&format!("{BASE}/{asset}")).call().map_err(|e| format!("No se pudo descargar FFmpeg: {e}"))?;
    let total: u64 = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0);
    let root = dir.join("ffmpeg");
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let part = root.join("download.part");
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut reader = resp.into_reader();
    let mut buf = vec![0u8; 256 * 1024];
    let mut got = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("Se cortó la descarga de FFmpeg: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        std::io::Write::write_all(&mut file, &buf[..n]).map_err(|e| e.to_string())?;
        got += n as u64;
        if total > 0 {
            progress(got as f64 / total as f64);
        }
    }
    drop(file);
    if format!("{:x}", hasher.finalize()) != sha {
        let _ = std::fs::remove_file(&part);
        return Err("La descarga de FFmpeg no coincide con su firma: se descarta".into());
    }
    let res = std::fs::File::open(&part).map_err(|e| e.to_string()).and_then(|f| extract_exe(f, &root));
    let _ = std::fs::remove_file(&part);
    res?;
    Ok(managed(dir))
}

fn extract_exe<R: Read + std::io::Seek>(src: R, dir: &Path) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(src).map_err(|e| format!("Zip de FFmpeg dañado: {e}"))?;
    let index = (0..zip.len())
        .find(|&i| zip.by_index(i).map(|f| f.name().replace('\\', "/").ends_with("bin/ffmpeg.exe")).unwrap_or(false))
        .ok_or("El zip no trae ffmpeg.exe")?;
    let tmp = dir.join("ffmpeg.part");
    {
        let mut f = zip.by_index(index).map_err(|e| e.to_string())?;
        let mut out = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        std::io::copy(&mut f, &mut out).map_err(|e| format!("No se pudo escribir ffmpeg.exe: {e}"))?;
    }
    std::fs::rename(&tmp, dir.join("ffmpeg.exe")).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_highest_lgpl() {
        let sums = "\
1111111111111111111111111111111111111111111111111111111111111111  ffmpeg-master-latest-win64-lgpl.zip
2222222222222222222222222222222222222222222222222222222222222222  ffmpeg-n8.1-latest-win64-lgpl-8.1.zip
3333333333333333333333333333333333333333333333333333333333333333  ffmpeg-n9.0-latest-win64-lgpl-shared-9.0.zip
4444444444444444444444444444444444444444444444444444444444444444  ffmpeg-n9.0-latest-win64-gpl-9.0.zip
5555555555555555555555555555555555555555555555555555555555555555  ffmpeg-n9.0-latest-win64-lgpl-9.0.zip
";
        let (name, sha) = choose_asset(sums).unwrap();
        assert_eq!(name, "ffmpeg-n9.0-latest-win64-lgpl-9.0.zip");
        assert!(sha.starts_with("5555"));
    }
}
