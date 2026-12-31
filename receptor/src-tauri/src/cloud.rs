//! Lo que el receptor pide al maestro (OmniCaster Cloud) con su credencial.
//!
//! Contrato:
//!   GET  {api}/v1/station/srt
//!        -> {station:{id,name,slogan,logoUrl}, host, backupUrl, backups:[url], globalAt, offers:[{id,name,port,latencyMs,passphrase,codec,enabled}], updatedAt}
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
    /// Todos los respaldos de la emisora, por orden (nubes nuevas)
    pub backups: Vec<String>,
    /// Cuándo se cambió la configuración global de los receptores en la nube
    pub global_at: u64,
    pub offers: Vec<Offer>,
    pub updated_at: u64,
}

impl OfferSet {
    /// Respaldos de la emisora, por orden. Una nube anterior solo manda uno.
    pub fn master_backups(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for b in self.backups.iter().chain(std::iter::once(&self.backup_url)) {
            let b = b.trim();
            if !b.is_empty() && !out.iter().any(|x| x == b) {
                out.push(b.to_string());
            }
        }
        out
    }
}

// ---- Darse de alta con un código: este receptor lo enseña y se acepta en el panel de la nube

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PairCode {
    pub api: String,
    pub code: String,
    pub secret: String,
    pub expires_in: u64,
}

/// «cloud.ngradio.es» → «https://cloud.ngradio.es» (siempre https, salvo pruebas locales).
fn clean_api(raw: &str) -> Result<String, String> {
    let t = raw.trim().trim_end_matches('/');
    let host = t.trim_start_matches("https://").trim_start_matches("http://").split('/').next().unwrap_or("");
    if host.is_empty() || host.contains(char::is_whitespace) {
        return Err("Escribe la dirección de la nube (p. ej. cloud.ngradio.es)".into());
    }
    let local = host.starts_with("localhost") || host.starts_with("127.");
    Ok(format!("{}://{host}", if local { "http" } else { "https" }))
}

fn post(url: &str, body: serde_json::Value) -> Result<serde_json::Value, String> {
    let read = |r: ureq::Response| r.into_string().ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok());
    match agent().post(url).set("content-type", "application/json").send_string(&body.to_string()) {
        Ok(r) => read(r).ok_or_else(|| "Esa dirección no es de una nube de OmniCaster".to_string()),
        Err(ureq::Error::Status(c, r)) => {
            Err(read(r).and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from)).unwrap_or_else(|| format!("La nube ha respondido con un error ({c})")))
        }
        Err(_) => Err("No hay conexión con la nube. Comprueba la red y la dirección".into()),
    }
}

pub fn pair_start(api: &str) -> Result<PairCode, String> {
    let api = clean_api(api)?;
    let name = std::env::var("COMPUTERNAME").ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "Receptor".into());
    let v = post(&format!("{api}/v1/pair/start"), serde_json::json!({ "name": name.trim(), "kind": "receptor" }))?;
    let p: PairCode = serde_json::from_value(v).map_err(|e| e.to_string())?;
    if p.code.is_empty() || p.secret.is_empty() {
        return Err("Esa dirección no es de una nube de OmniCaster".into());
    }
    Ok(PairCode { api, ..p })
}

/// (estado, credencial): «pending», «approved», «rejected» o «expired».
pub fn pair_poll(p: &PairCode) -> Result<(String, Option<String>), String> {
    let v = post(&format!("{}/v1/pair/poll", clean_api(&p.api)?), serde_json::json!({ "code": p.code, "secret": p.secret }))?;
    let state = v.get("state").and_then(|s| s.as_str()).unwrap_or("pending").to_string();
    let join = v.get("join").filter(|j| j.is_object() && state == "approved").map(|j| j.to_string());
    Ok((state, join))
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

    /// Alta con código contra una nube de mentira.
    #[test]
    fn alta_con_codigo() {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            let join = r#"{"omnicaster":"join","v":1,"api":"https://c.es","station":{"id":"s","name":"NG"},"node":{"id":"n","name":"Antena","role":"receptor"},"token":"ocn_x"}"#;
            let mut seen = Vec::new();
            for body in [r#"{"code":"ABC-234","secret":"zz","expiresIn":900}"#.to_string(), r#"{"state":"pending"}"#.into(), format!(r#"{{"state":"approved","join":{join}}}"#)] {
                let (mut s, _) = l.accept().unwrap();
                let mut b = Vec::new();
                let mut t = [0u8; 2048];
                loop {
                    let n = s.read(&mut t).unwrap();
                    b.extend_from_slice(&t[..n]);
                    if String::from_utf8_lossy(&b).ends_with('}') || n == 0 {
                        break;
                    }
                }
                seen.push(String::from_utf8_lossy(&b).to_string());
                write!(s, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
            seen
        });
        let p = pair_start(&format!("127.0.0.1:{port}")).unwrap();
        assert_eq!((p.code.as_str(), p.expires_in), ("ABC-234", 900));
        assert_eq!(pair_poll(&p).unwrap(), ("pending".to_string(), None));
        let (st, join) = pair_poll(&p).unwrap();
        assert_eq!(st, "approved");
        assert_eq!(crate::config::parse_join(&join.unwrap()).unwrap().node.name, "Antena");
        let seen = h.join().unwrap();
        assert!(seen[0].starts_with("POST /v1/pair/start") && seen[0].contains(r#""kind":"receptor""#));
        assert!(seen[1].contains(r#""secret":"zz""#));
        assert_eq!(clean_api("http://cloud.ngradio.es/x").unwrap(), "https://cloud.ngradio.es");
        assert!(clean_api("  ").is_err());
    }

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
        assert!(set.master_backups().is_empty() && set.global_at == 0);
        let vieja: OfferSet = serde_json::from_str(r#"{"backupUrl":" https://a "}"#).unwrap();
        assert_eq!(vieja.master_backups(), ["https://a"]);
        let nueva: OfferSet = serde_json::from_str(r#"{"backupUrl":"https://a","backups":["https://a","https://b",""],"globalAt":7}"#).unwrap();
        assert_eq!((nueva.master_backups(), nueva.global_at), (vec!["https://a".to_string(), "https://b".into()], 7));
        let empty = OfferSet { host: String::new(), ..set };
        assert!(choose(&empty, "").is_none());
    }
}
