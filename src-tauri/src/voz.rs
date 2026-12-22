//! Pisadores: voz en off que genera el maestro en la nube (Gemini) para la
//! intro de una canción o el paso entre dos. La clave de Gemini vive en la
//! nube; aquí solo se pide el audio y se guarda en `<datos>/pisadores`.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::State;

use crate::AppState;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Pisador {
    pub file: String,
    pub duration_secs: f64,
    pub texto: String,
}

fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("pisadores")
}

/// Borra los audios de más de 3 días (los pisadores llevan hora y título).
fn limpiar(d: &Path) {
    let Ok(rd) = std::fs::read_dir(d) else { return };
    let limite = SystemTime::now() - Duration::from_secs(3 * 24 * 3600);
    for e in rd.flatten() {
        if let Ok(m) = e.metadata() {
            if m.modified().map(|t| t < limite).unwrap_or(false) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

/// Duración de un WAV PCM (cabecera mínima de 44 bytes o con más trozos).
pub fn wav_secs(b: &[u8]) -> Option<f64> {
    if b.len() < 44 || &b[0..4] != b"RIFF" || &b[8..12] != b"WAVE" {
        return None;
    }
    let u32le = |o: usize| u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
    let u16le = |o: usize| u16::from_le_bytes([b[o], b[o + 1]]);
    let (mut rate, mut ch, mut bits) = (0u32, 0u16, 0u16);
    let mut p = 12;
    while p + 8 <= b.len() {
        let size = u32le(p + 4) as usize;
        match &b[p..p + 4] {
            b"fmt " if p + 24 <= b.len() => {
                ch = u16le(p + 10);
                rate = u32le(p + 12);
                bits = u16le(p + 22);
            }
            b"data" => {
                let bytes = size.min(b.len() - (p + 8));
                let frame = ch as usize * (bits as usize / 8);
                if rate == 0 || frame == 0 {
                    return None;
                }
                return Some((bytes / frame) as f64 / rate as f64);
            }
            _ => {}
        }
        p += 8 + size + (size & 1);
    }
    None
}

/// Pide un pisador al maestro. `req` va tal cual a POST /v1/voz.
#[tauri::command]
pub async fn pisador_generar(state: State<'_, AppState>, req: serde_json::Value) -> Result<Pisador, String> {
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || generar(&data_dir, &req))
        .await
        .map_err(|e| e.to_string())?
}

fn generar(data_dir: &Path, req: &serde_json::Value) -> Result<Pisador, String> {
    let join = crate::cloud::read_join(data_dir)
        .ok_or("Este equipo no está unido a la nube (Ajustes › Nube): los pisadores los genera cloud.ngradio.es")?;
    let body = serde_json::to_string(req).map_err(|e| e.to_string())?;
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(90)).build();
    let resp = agent
        .post(&format!("{}/v1/voz", join.api))
        .set("authorization", &format!("Bearer {}", join.token))
        .set("content-type", "application/json")
        .send_string(&body)
        .map_err(|e| match e {
            ureq::Error::Status(code, r) => {
                let txt = r.into_string().unwrap_or_default();
                let msg = serde_json::from_str::<serde_json::Value>(&txt)
                    .ok()
                    .and_then(|v| v.get("error").and_then(|x| x.as_str()).map(str::to_string))
                    .unwrap_or_else(|| txt.chars().take(200).collect());
                format!("La nube respondió {code}: {msg}")
            }
            e => format!("Sin respuesta de la nube: {e}"),
        })?;
    let texto = resp
        .header("x-texto")
        .map(|t| percent_encoding::percent_decode_str(t).decode_utf8_lossy().into_owned())
        .unwrap_or_default();
    let mut bytes = Vec::new();
    resp.into_reader()
        .take(20 * 1024 * 1024)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("No se pudo leer el audio: {e}"))?;
    let duration_secs = wav_secs(&bytes).ok_or("La nube no devolvió un audio válido")?;
    let d = dir(data_dir);
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    limpiar(&d);
    let hash = hex(&Sha256::digest(&bytes)[..12]);
    let file = d.join(format!("{hash}.wav"));
    std::fs::write(&file, &bytes).map_err(|e| format!("No se pudo guardar el pisador: {e}"))?;
    Ok(Pisador { file: file.to_string_lossy().into_owned(), duration_secs, texto })
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duracion_wav() {
        let rate = 24000u32;
        let frames = 36000u32;
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&(36 + frames * 2).to_le_bytes());
        b.extend_from_slice(b"WAVEfmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&rate.to_le_bytes());
        b.extend_from_slice(&(rate * 2).to_le_bytes());
        b.extend_from_slice(&2u16.to_le_bytes());
        b.extend_from_slice(&16u16.to_le_bytes());
        b.extend_from_slice(b"data");
        b.extend_from_slice(&(frames * 2).to_le_bytes());
        b.resize(b.len() + frames as usize * 2, 0);
        assert!((wav_secs(&b).unwrap() - 1.5).abs() < 1e-9);
        assert!(wav_secs(b"hola").is_none());
    }
}
