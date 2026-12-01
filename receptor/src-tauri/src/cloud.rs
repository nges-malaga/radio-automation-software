//! Lo que el receptor pide al maestro (OmniCaster Cloud) con su credencial.
//!
//! Contrato:
//!   GET  {api}/v1/station/srt
//!        -> {station:{id,name,slogan,logoUrl}, host, backupUrl, offers:[{id,name,port,latencyMs,passphrase,codec,enabled}], updatedAt}
//!   POST {api}/v1/station/srt/status
//!        <- {state, detail, offerId, version}
//!   GET  {api}/v1/station/srt/live
//!        -> {onAir, live, song:{id,title,artist,album,duration,startedAt,coverUrl}, next:{title,artist}}
//!   GET  station.logoUrl / song.coverUrl (con el token si son del propio maestro)

use std::io::Read;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::config::{Join, Manual};

#[derive(Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Offer {
    pub id: String,
    pub name: String,
    pub port: u16,
    pub latency_ms: u32,
    pub passphrase: String,
    pub codec: String,
    pub enabled: bool,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Station {
    pub id: String,
    pub name: String,
    pub slogan: String,
    /// Logo de la emisora (absoluta o relativa al maestro); vacía si no tiene
    pub logo_url: String,
}

#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Song {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Segundos
    pub duration: f64,
    /// Cuándo empezó (ms desde 1970)
    pub started_at: Option<u64>,
    pub cover_url: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Live {
    pub on_air: bool,
    pub live: bool,
    pub song: Option<Song>,
    pub next: Option<Song>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct OfferSet {
    pub station: Station,
    pub host: String,
    /// Respaldo que manda el estudio para todos los receptores (URL de un stream)
    pub backup_url: String,
    pub offers: Vec<Offer>,
    pub updated_at: u64,
}

/// Adónde llamar.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub host: String,
    pub port: u16,
    pub latency_ms: u32,
    #[serde(skip_serializing)]
    pub passphrase: String,
    /// Nombre para enseñar («NGRADIO · SRT AAC»)
    pub label: String,
    pub offer_id: String,
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(20))
        .user_agent(concat!("OmniCaster-Receptor/", env!("CARGO_PKG_VERSION")))
        .build()
}

fn net_err(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(401, _) => "El maestro no reconoce esta credencial (¿se dio de baja el receptor?)".into(),
        ureq::Error::Status(403, _) => "Esta credencial no tiene permiso para recibir la señal".into(),
        ureq::Error::Status(404, _) => "El maestro todavía no admite receptores SRT".into(),
        ureq::Error::Status(c, _) => format!("El maestro respondió {c}"),
        ureq::Error::Transport(t) => format!("Sin conexión con el maestro ({t})"),
    }
}

pub fn fetch(join: &Join) -> Result<OfferSet, String> {
    let r = agent()
        .get(&format!("{}/v1/station/srt", join.api))
        .set("Authorization", &format!("Bearer {}", join.token))
        .call()
        .map_err(net_err)?;
    let text = r.into_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("Respuesta del maestro no válida: {e}"))
}

pub fn live(join: &Join) -> Result<Live, String> {
    let r = agent()
        .get(&format!("{}/v1/station/srt/live", join.api))
        .set("Authorization", &format!("Bearer {}", join.token))
        .call()
        .map_err(net_err)?;
    let text = r.into_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("Respuesta del maestro no válida: {e}"))
}

/// Descarga una imagen (logo o carátula). Las del propio maestro van con el
/// token; las de fuera, sin él. Devuelve (bytes, tipo).
pub fn image(join: &Join, url: &str) -> Result<(Vec<u8>, String), String> {
    let url = url.trim();
    let (full, own) = if url.starts_with("http://") || url.starts_with("https://") {
        (url.to_string(), url.starts_with(&format!("{}/", join.api)))
    } else {
        (format!("{}/{}", join.api, url.trim_start_matches('/')), true)
    };
    let mut req = agent().get(&full);
    if own {
        req = req.set("Authorization", &format!("Bearer {}", join.token));
    }
    let r = req.call().map_err(net_err)?;
    let ct = r.content_type().to_string();
    if !ct.starts_with("image/") {
        return Err(format!("no es una imagen ({ct})"));
    }
    let mut buf = Vec::new();
    std::io::Read::read_to_end(&mut r.into_reader().take(4 * 1024 * 1024), &mut buf).map_err(|e| e.to_string())?;
    Ok((buf, ct))
}

/// Elige la señal: la configurada; si no, la primera activa; si no, la primera.
pub fn choose(set: &OfferSet, want: &str) -> Option<Target> {
    let host = set.host.trim();
    if host.is_empty() {
        return None;
    }
    let o = set
        .offers
        .iter()
        .find(|o| !want.is_empty() && o.id == want)
        .or_else(|| set.offers.iter().find(|o| o.enabled))
        .or_else(|| set.offers.first())?;
    let label = match (set.station.name.trim(), o.name.trim()) {
        ("", n) => n.to_string(),
        (s, "") => s.to_string(),
        (s, n) => format!("{s} · {n}"),
    };
    Some(Target {
        host: host.to_string(),
        port: o.port,
        latency_ms: o.latency_ms.clamp(20, 8000),
        passphrase: o.passphrase.clone(),
        label,
        offer_id: o.id.clone(),
    })
}

pub fn manual_target(m: &Manual) -> Option<Target> {
    let host = m.host.trim();
    if host.is_empty() || m.port == 0 {
        return None;
    }
    Some(Target {
        host: host.to_string(),
        port: m.port,
        latency_ms: m.latency_ms.clamp(20, 8000),
        passphrase: m.passphrase.trim().to_string(),
        label: format!("{host}:{}", m.port),
        offer_id: String::new(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusBody<'a> {
    state: &'a str,
    detail: &'a str,
    offer_id: &'a str,
    version: &'a str,
}

/// Cuenta al maestro cómo está el receptor (para verlo en el panel).
pub fn report(join: &Join, state: &str, detail: &str, offer_id: &str) -> Result<(), String> {
    let body = serde_json::to_string(&StatusBody { state, detail, offer_id, version: env!("CARGO_PKG_VERSION") }).map_err(|e| e.to_string())?;
    agent()
        .post(&format!("{}/v1/station/srt/status", join.api))
        .set("Authorization", &format!("Bearer {}", join.token))
        .set("Content-Type", "application/json")
        .send_string(&body)
        .map(|_| ())
        .map_err(net_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chooses_configured_then_enabled() {
        let set: OfferSet = serde_json::from_str(
            r#"{"station":{"id":"s","name":"NGRADIO"},"host":"83.1.2.3","offers":[
                {"id":"a","name":"Pruebas","port":9001,"latencyMs":800,"passphrase":"","codec":"aac","enabled":false},
                {"id":"b","name":"FM","port":9000,"latencyMs":500,"passphrase":"clave secreta 1","codec":"mp2","enabled":true}]}"#,
        )
        .unwrap();
        let t = choose(&set, "").unwrap();
        assert_eq!((t.port, t.offer_id.as_str(), t.label.as_str()), (9000, "b", "NGRADIO · FM"));
        assert_eq!(choose(&set, "a").unwrap().latency_ms, 800);
        assert_eq!(choose(&set, "zzz").unwrap().offer_id, "b");
        let empty = OfferSet { host: String::new(), ..set };
        assert!(choose(&empty, "").is_none());
    }
}
