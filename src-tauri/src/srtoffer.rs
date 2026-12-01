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
//!   PUT {api}/v1/station/srt  {host, offers:[{id,name,port,latencyMs,passphrase,codec,enabled}]}
//! (con el token del nodo). Se repite cada 10 minutos para seguir la IP.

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

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OfferSet {
    /// Dirección pública fija (dominio o IP). Vacía: la pone el maestro.
    pub host: String,
    pub offers: Vec<Offer>,
}

/// Emisiones SRT en listener de los ajustes.
pub fn offers_of(streams: &[IcecastStream]) -> OfferSet {
    let srt: Vec<&IcecastStream> = streams
        .iter()
        .filter(|s| s.protocol.trim().eq_ignore_ascii_case("srt") && s.srt_mode.trim().eq_ignore_ascii_case("listener"))
        .collect();
    let host = srt.iter().map(|s| s.srt_public_host.trim()).find(|h| !h.is_empty()).unwrap_or("").to_string();
    OfferSet {
        host,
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
        loop {
            std::thread::sleep(Duration::from_secs(20));
            let Some(join) = crate::cloud::read_join(&dir) else {
                last = None;
                continue;
            };
            let set = offers_of(&crate::settings::read_settings(&dir).streaming.icecast);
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
        let set = offers_of(&[a, s("b", "srt", "caller"), s("c", "icecast", "listener")]);
        assert_eq!(set.host, "estudio.ngradio.es");
        assert_eq!(set.offers.len(), 1);
        assert_eq!(set.offers[0].id, "a");
        assert_eq!(set.offers[0].passphrase, "clave secreta 1");
        assert_eq!(set.offers[0].codec, "aac");
        let json = serde_json::to_string(&set).unwrap();
        assert!(json.contains("\"latencyMs\":500"), "{json}");
    }
}
