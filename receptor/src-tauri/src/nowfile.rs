//! «Ahora suena» en archivos: `<carpeta>/<nombre>.txt` con la plantilla y la
//! carátula como `<nombre>.jpg` o `.png` (para OBS, RDS, una web…). Se
//! escriben de forma atómica (archivo temporal + renombrar), así quien los lee
//! nunca ve uno a medias.

use std::path::Path;

use crate::cloud::Song;
use crate::config::NowFile;

/// Variables de la plantilla (también las que ofrece la interfaz).
pub const VARS: &[&str] = &["%ARTIST%", "%TITLE%", "%ALBUM%", "%DURATION%", "%NEXT_ARTIST%", "%NEXT_TITLE%", "%STATION%"];

fn mmss(secs: f64) -> String {
    if !(secs > 0.0) {
        return String::new();
    }
    let s = secs.round() as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

/// Texto con la plantilla. Sin canción (directo, programa hablado): el nombre
/// de la emisora.
pub fn render(template: &str, song: Option<&Song>, next: Option<&Song>, station: &str) -> String {
    let Some(s) = song.filter(|s| !s.title.trim().is_empty() || !s.artist.trim().is_empty()) else {
        return station.trim().to_string();
    };
    let n = next.cloned().unwrap_or_default();
    let out = template
        .replace("%ARTISTS%", s.artist.trim())
        .replace("%ARTIST%", s.artist.trim())
        .replace("%TITLE%", s.title.trim())
        .replace("%ALBUM%", s.album.trim())
        .replace("%DURATION%", &mmss(s.duration))
        .replace("%NEXT_ARTIST%", n.artist.trim())
        .replace("%NEXT_TITLE%", n.title.trim())
        .replace("%STATION%", station.trim());
    // Si falta un dato (p. ej. sin artista), no quedan separadores sueltos.
    out.trim().trim_matches(|c: char| c == '-' || c == '·' || c == '|' || c == ',').trim().to_string()
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("part");
    std::fs::write(&tmp, bytes).map_err(|e| format!("No se pudo escribir {}: {e}", path.display()))?;
    // En Windows, renombrar sobre un archivo abierto por otro programa puede
    // fallar un instante: se reintenta y, si no, se escribe directamente.
    for _ in 0..5 {
        if std::fs::rename(&tmp, path).is_ok() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let _ = std::fs::remove_file(&tmp);
    std::fs::write(path, bytes).map_err(|e| format!("No se pudo escribir {}: {e}", path.display()))
}

fn safe_name(name: &str) -> String {
    let n: String = name.trim().chars().filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|')).collect();
    if n.is_empty() { "currentsong".into() } else { n }
}

/// Escribe el texto y la carátula. `cover`: imagen de la canción (o el logo
/// de la emisora si no tiene) en cualquier formato; se convierte al elegido.
pub fn write(cfg: &NowFile, text: &str, cover: Option<&[u8]>) -> Result<(), String> {
    let dir = Path::new(cfg.folder.trim());
    if cfg.folder.trim().is_empty() || !dir.is_dir() {
        return Err("La carpeta de «Ahora suena» no existe".into());
    }
    let base = dir.join(safe_name(&cfg.name));
    write_atomic(&base.with_extension("txt"), text.as_bytes())?;
    let fmt = match cfg.cover.as_str() {
        "png" => Some(("png", image::ImageFormat::Png)),
        "none" => None,
        _ => Some(("jpg", image::ImageFormat::Jpeg)),
    };
    if let Some((ext, format)) = fmt {
        let path = base.with_extension(ext);
        match cover.and_then(|b| image::load_from_memory(b).ok()) {
            Some(img) => {
                let mut out = std::io::Cursor::new(Vec::new());
                let res = if format == image::ImageFormat::Jpeg {
                    image::DynamicImage::ImageRgb8(img.to_rgb8()).write_to(&mut out, format)
                } else {
                    img.write_to(&mut out, format)
                };
                res.map_err(|e| format!("No se pudo convertir la carátula: {e}"))?;
                write_atomic(&path, out.get_ref())?;
            }
            // Sin carátula: se quita la anterior para no enseñar la de otra canción.
            None => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(a: &str, t: &str) -> Song {
        Song { artist: a.into(), title: t.into(), album: "Disco".into(), duration: 205.0, ..Default::default() }
    }

    #[test]
    fn template() {
        let s = song("Evan Craft", "Cielo Y Tierra");
        assert_eq!(render("%ARTISTS% - %TITLE%", Some(&s), None, "NGRADIO"), "Evan Craft - Cielo Y Tierra");
        assert_eq!(render("%TITLE% (%DURATION%) · %STATION%", Some(&s), None, "NGRADIO"), "Cielo Y Tierra (3:25) · NGRADIO");
        assert_eq!(render("%ARTIST% - %TITLE%", Some(&song("", "Solo título")), None, "NGRADIO"), "Solo título");
        assert_eq!(render("%ARTIST% - %TITLE%", None, None, "NGRADIO"), "NGRADIO");
        let n = song("Sam Rivera", "Rise");
        assert_eq!(render("Después: %NEXT_ARTIST% - %NEXT_TITLE%", Some(&s), Some(&n), ""), "Después: Sam Rivera - Rise");
    }

    #[test]
    fn writes_files() {
        let dir = std::env::temp_dir().join(format!("nowfile-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(4, 4).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let cfg = NowFile { enabled: true, folder: dir.to_string_lossy().into(), ..Default::default() };
        write(&cfg, "A - B", Some(png.get_ref())).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("currentsong.txt")).unwrap(), "A - B");
        let jpg = std::fs::read(dir.join("currentsong.jpg")).unwrap();
        assert_eq!(&jpg[..2], &[0xFF, 0xD8]);
        write(&cfg, "C - D", None).unwrap();
        assert!(!dir.join("currentsong.jpg").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
