//! Oferta SRT del estudio en el maestro (OmniCaster Cloud).
//!
//! Las emisiones SRT en modo listener son señales a las que un Receptor SRT
//! puede llamar. Si este equipo está unido a un maestro, se le publica qué
//! puertos escucha, con qué latencia y clave, para que los receptores dados de
//! alta en el maestro (con su credencial) sepan adónde llamar sin configurar
//! nada a mano. La dirección pública la pone el maestro (la IP desde la que
//! llega esta publicación) salvo que se indique una en el ajuste de la emisión.
//!
//! Contrato con el maestro:
//!   PUT {api}/v1/station/srt       {host, offers:[{id,name,port,latencyMs,passphrase,codec,enabled}], brand:{name,slogan}, backupUrl}
//!   PUT {api}/v1/station/srt/logo  (el logo de la emisora, PNG/JPEG/WebP/SVG en bruto, con su Content-Type;
//!                                   solo cuando cambia)
//! (con el token del nodo). La oferta se repite cada 10 minutos para seguir la IP.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::settings::IcecastStream;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub id: String,
    pub name: String,
    pub port: u16,
    pub latency_ms: u32,
    pub passphrase: String,
    pub codec: String,
    pub enabled: bool,
}

/// Nombre y eslogan de la emisora, para la cabecera del receptor.
#[derive(Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Brand {
    pub name: String,
    pub slogan: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OfferSet {
    /// Dirección pública fija (dominio o IP). Vacía: la pone el maestro.
    pub host: String,
    pub offers: Vec<Offer>,
    pub brand: Brand,
    /// Respaldo para los receptores: URL de un stream (vacía: ninguno)
    pub backup_url: String,
}

/// Emisiones SRT en listener de los ajustes.
pub fn offers_of(streams: &[IcecastStream]) -> OfferSet {
    let srt: Vec<&IcecastStream> = streams
        .iter()
        .filter(|s| s.protocol.trim().eq_ignore_ascii_case("srt") && s.srt_mode.trim().eq_ignore_ascii_case("listener"))
        .collect();
    let host = srt.iter().map(|s| s.srt_public_host.trim()).find(|h| !h.is_empty()).unwrap_or("").to_string();
    let backup_url = srt
        .iter()
        .map(|s| s.srt_backup_url.trim())
        .find(|u| u.starts_with("http://") || u.starts_with("https://"))
        .unwrap_or("")
        .to_string();
    OfferSet {
        host,
        backup_url,
        brand: Brand::default(),
        offers: srt
            .iter()
            .filter(|s| s.port > 0)
            .map(|s| Offer {
                id: s.id.clone(),
                name: s.name.trim().to_string(),
                port: s.port,
                latency_ms: s.srt_latency_ms.clamp(20, 8000),
                passphrase: s.srt_passphrase.trim().to_string(),
                codec: s.codec.to_ascii_lowercase(),
                enabled: s.enabled,
            })
            .collect(),
    }
}

const REFRESH: Duration = Duration::from_secs(600);

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(30))
        .user_agent(concat!("OmniCaster/", env!("CARGO_PKG_VERSION")))
        .build()
}

/// Logo de la emisora (de Ajustes › Emisora) para los receptores.
fn logo_of(path: &str) -> Option<(Vec<u8>, &'static str)> {
    let p = Path::new(path.trim());
    let ct = match p.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => return None,
    };
    let meta = std::fs::metadata(p).ok()?;
    if meta.len() == 0 || meta.len() > 1024 * 1024 {
        return None;
    }
    Some((std::fs::read(p).ok()?, ct))
}

fn publish_logo(join: &crate::cloud::JoinFile, bytes: &[u8], ct: &str) -> Result<(), String> {
    agent()
        .put(&format!("{}/v1/station/srt/logo", join.api))
        .set("Authorization", &format!("Bearer {}", join.token))
        .set("Content-Type", ct)
        .send_bytes(bytes)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn digest(b: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(b))
}

fn publish(join: &crate::cloud::JoinFile, set: &OfferSet) -> Result<(), String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(30))
        .user_agent(concat!("OmniCaster/", env!("CARGO_PKG_VERSION")))
        .build();
    let body = serde_json::to_string(set).map_err(|e| e.to_string())?;
    agent
        .put(&format!("{}/v1/station/srt", join.api))
        .set("Authorization", &format!("Bearer {}", join.token))
        .set("Content-Type", "application/json")
        .send_string(&body)
        .map(|_| ())
        .map_err(|e| match e {
            // Un maestro que aún no conoce /srt: no es un fallo de este equipo.
            ureq::Error::Status(404, _) => "el maestro todavía no admite receptores SRT".to_string(),
            ureq::Error::Status(c, _) => format!("el maestro respondió {c}"),
            ureq::Error::Transport(t) => format!("sin conexión ({t})"),
        })
}

/// Hilo que mantiene la oferta al día (cambios de ajustes y la IP pública).
pub fn on_startup(dir: &Path) {
    let dir: PathBuf = dir.to_path_buf();
    let _ = std::thread::Builder::new().name("miradio-srt-offer".into()).spawn(move || {
        let mut last: Option<(String, OfferSet)> = None;
        let mut sent_at = Instant::now();
        let mut warned = String::new();
        let mut logo_sent = String::new();
        loop {
            std::thread::sleep(Duration::from_secs(20));
            let Some(join) = crate::cloud::read_join(&dir) else {
                last = None;
                continue;
            };
            let settings = crate::settings::read_settings(&dir);
            let mut set = offers_of(&settings.streaming.icecast);
            set.brand = Brand { name: settings.radio_name.trim().to_string(), slogan: settings.slogan.trim().to_string() };
            let same = last.as_ref().map(|(api, s)| *api == join.api && *s == set).unwrap_or(false);
            // Sin ofertas y sin nada publicado antes: no se molesta al maestro.
            if last.is_none() && set.offers.is_empty() {
                continue;
            }
            if same && sent_at.elapsed() < REFRESH {
                continue;
            }
            match publish(&join, &set) {
                Ok(()) => {
                    last = Some((join.api.clone(), set));
                    sent_at = Instant::now();
                    warned.clear();
                    // El logo, solo si ha cambiado (o al arrancar).
                    if let Some((bytes, ct)) = logo_of(&settings.logo_path) {
                        let key = format!("{}:{}", join.api, digest(&bytes));
                        if key != logo_sent && publish_logo(&join, &bytes, ct).is_ok() {
                            logo_sent = key;
                        }
                    }
                }
                Err(e) => {
                    if e != warned {
                        crate::crashlog::note(&format!("Oferta SRT al maestro: {e}"));
                        warned = e;
                    }
                    // Se reintenta en la siguiente vuelta (o a los 10 min si el maestro no la admite).
                    sent_at = Instant::now();
                    last = Some((join.api.clone(), set));
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(id: &str, protocol: &str, mode: &str) -> IcecastStream {
        let mut st = IcecastStream::default();
        st.id = id.into();
        st.name = format!("SRT {id}");
        st.protocol = protocol.into();
        st.srt_mode = mode.into();
        st.port = 9000;
        st.srt_passphrase = " clave secreta 1 ".into();
        st.codec = "AAC".into();
        st
    }

    #[test]
    fn only_srt_listeners_are_offered() {
        let mut a = s("a", "srt", "listener");
        a.srt_public_host = "estudio.ngradio.es".into();
        a.srt_backup_url = " https://stream.ngradio.es/respaldo ".into();
        let set = offers_of(&[a, s("b", "srt", "caller"), s("c", "icecast", "listener")]);
        assert_eq!(set.host, "estudio.ngradio.es");
        assert_eq!(set.backup_url, "https://stream.ngradio.es/respaldo");
        assert_eq!(set.offers.len(), 1);
        assert_eq!(set.offers[0].id, "a");
        assert_eq!(set.offers[0].passphrase, "clave secreta 1");
        assert_eq!(set.offers[0].codec, "aac");
        let json = serde_json::to_string(&set).unwrap();
        assert!(json.contains("\"latencyMs\":500") && json.contains("\"backupUrl\""), "{json}");
    }
}
