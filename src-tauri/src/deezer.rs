//! Buscador de metadatos de Deezer (API publica, sin cuenta).
//!
//! Solo consulta datos publicos: titulo, artista, album, fecha, caratula y
//! preview de 30 s. NO descarga audio: el archivo que se importa es siempre
//! uno que el usuario ya tiene (compra, CD, promo...).

use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

const API: &str = "https://api.deezer.com";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeezerTrack {
    pub id: u64,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_secs: u64,
    pub preview: String,
    pub cover: String,
    /// Portada grande (para guardar como caratula). En el detalle, la de
    /// Apple Music o Spotify si la tienen; si no, la de Deezer.
    pub cover_big: String,
    /// De dónde sale cover_big: "apple", "spotify" o "deezer"
    pub cover_source: String,
    pub year: String,
    pub genre: String,
    /// ISRC (solo en el detalle de la canción; normalizado, o vacío)
    pub isrc: String,
}

fn get_json(url: &str, query: &[(&str, &str)]) -> Result<Value, String> {
    let mut req = ureq::get(url).timeout(Duration::from_secs(12));
    for (k, v) in query {
        req = req.query(k, v);
    }
    let body = req
        .call()
        .map_err(|e| format!("No se pudo consultar Deezer: {e}"))?
        .into_string()
        .map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    if let Some(err) = v.get("error") {
        let msg = err.get("message").and_then(Value::as_str).unwrap_or("error");
        return Err(format!("Deezer: {msg}"));
    }
    Ok(v)
}

fn s(v: &Value, path: &[&str]) -> String {
    let mut cur = v;
    for p in path {
        match cur.get(*p) {
            Some(n) => cur = n,
            None => return String::new(),
        }
    }
    cur.as_str().unwrap_or_default().to_string()
}

fn parse_track(v: &Value) -> DeezerTrack {
    let date = s(v, &["release_date"]);
    DeezerTrack {
        id: v.get("id").and_then(Value::as_u64).unwrap_or(0),
        title: s(v, &["title"]),
        artist: s(v, &["artist", "name"]),
        album: s(v, &["album", "title"]),
        duration_secs: v.get("duration").and_then(Value::as_u64).unwrap_or(0),
        preview: s(v, &["preview"]),
        cover: s(v, &["album", "cover_medium"]),
        cover_big: {
            let xl = s(v, &["album", "cover_xl"]);
            if xl.is_empty() { s(v, &["album", "cover_big"]) } else { xl }
        },
        cover_source: "deezer".to_string(),
        year: date.get(..4).unwrap_or_default().to_string(),
        genre: String::new(),
        isrc: crate::library::clean_isrc(&s(v, &["isrc"])).unwrap_or_default(),
    }
}

/// Busca canciones por texto libre (maximo 25 resultados).
#[tauri::command]
pub async fn deezer_search(query: String) -> Result<Vec<DeezerTrack>, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let v = get_json(&format!("{API}/search"), &[("q", &q), ("limit", "25")])?;
        Ok(v.get("data")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(parse_track).collect())
            .unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Detalle de una cancion: fecha de salida, genero del album y la caratula
/// de Apple Music o Spotify (mejores que las de Deezer); la de Deezer queda
/// solo si ninguna de las dos tiene la cancion.
#[tauri::command]
pub async fn deezer_track(state: tauri::State<'_, crate::AppState>, id: u64) -> Result<DeezerTrack, String> {
    let dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let v = get_json(&format!("{API}/track/{id}"), &[])?;
        let mut t = parse_track(&v);
        if let Some(album_id) = v.pointer("/album/id").and_then(Value::as_u64) {
            if let Ok(a) = get_json(&format!("{API}/album/{album_id}"), &[]) {
                if t.year.is_empty() {
                    t.year = s(&a, &["release_date"]).get(..4).unwrap_or_default().to_string();
                }
                t.genre = a
                    .pointer("/genres/data/0/name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
            }
        }
        let api = crate::settings::read_settings(&dir).platform_api;
        if let Some(c) = crate::platforms::cover_lookup(&api, &t.isrc, &t.title, &t.artist, &t.album, t.duration_secs) {
            t.cover_big = c.url;
            t.cover_source = c.source.to_string();
        }
        Ok(t)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ------------------------------------------------------------ fotos de artistas

/// Foto de un artista (Deezer), guardada en <datos>/artistas/. Devuelve la
/// ruta del archivo, o None si Deezer no lo conoce. Lo que ya se busco no se
/// vuelve a pedir (tampoco los que no tienen foto, durante un mes).
#[tauri::command]
pub async fn artist_image(state: tauri::State<'_, crate::AppState>, name: String) -> Result<Option<String>, String> {
    let dir = state.data_dir.join("artistas");
    tauri::async_runtime::spawn_blocking(move || artist_image_blocking(&dir, &name))
        .await
        .map_err(|e| e.to_string())?
}

fn artist_key(name: &str) -> String {
    use sha2::{Digest, Sha256};
    let norm: String = name.trim().to_lowercase();
    format!("{:x}", Sha256::digest(norm.as_bytes()))[..20].to_string()
}

fn artist_image_blocking(dir: &std::path::Path, name: &str) -> Result<Option<String>, String> {
    let name = name.trim();
    if name.is_empty() || name.eq_ignore_ascii_case("Artista desconocido") {
        return Ok(None);
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let key = artist_key(name);
    let img = dir.join(format!("{key}.jpg"));
    if img.is_file() {
        return Ok(Some(img.to_string_lossy().into_owned()));
    }
    // Buscado hace poco y sin foto: no se insiste.
    let none = dir.join(format!("{key}.none"));
    if let Ok(m) = std::fs::metadata(&none) {
        let fresh = m.modified().ok().and_then(|t| t.elapsed().ok()).map(|d| d.as_secs() < 30 * 24 * 3600).unwrap_or(false);
        if fresh {
            return Ok(None);
        }
    }
    let v = get_json(&format!("{API}/search/artist"), &[("q", name), ("limit", "5")])?;
    let wanted = name.to_lowercase();
    let list = v.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
    // Mejor el que se llama exactamente igual; si no, el primero.
    let hit = list
        .iter()
        .find(|a| s(a, &["name"]).to_lowercase() == wanted)
        .or_else(|| list.first());
    let url = hit.map(|a| s(a, &["picture_big"])).unwrap_or_default();
    // Deezer devuelve una silueta gris cuando no hay foto (…/artist//…).
    if url.is_empty() || url.contains("/artist//") {
        let _ = std::fs::write(&none, b"");
        return Ok(None);
    }
    let mut bytes = Vec::new();
    use std::io::Read;
    ureq::get(&url)
        .timeout(Duration::from_secs(15))
        .call()
        .map_err(|e| format!("No se pudo descargar la foto: {e}"))?
        .into_reader()
        .take(5 * 1024 * 1024)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() < 500 {
        let _ = std::fs::write(&none, b"");
        return Ok(None);
    }
    std::fs::write(&img, &bytes).map_err(|e| e.to_string())?;
    Ok(Some(img.to_string_lossy().into_owned()))
}
