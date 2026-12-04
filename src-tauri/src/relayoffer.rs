//! Relevo automático por el maestro (OmniCaster Cloud): nada que configurar a
//! mano en el estudio.
//!
//! - El equipo de relevo (papel «backup», p. ej. el VPS) con «Relevo: señal
//!   del estudio» activado publica en el maestro dónde espera la llamada: su
//!   puerto, latencia y clave (la IP la pone el maestro: la pública desde la
//!   que le llega).
//! - El estudio (papel «main») la lee cada 30 s y avisa a la ventana
//!   (`relay://offer`), que crea y arranca sola la salida SRT hacia el relevo.
//!
//! Contrato con el maestro (con el token del nodo):
//!   PUT {api}/v1/station/relay   {port, latencyMs, passphrase, enabled}   (solo un nodo de relevo)
//!   GET {api}/v1/station/relay   -> {host, port, latencyMs, passphrase, enabled, name, updatedAt}
//!                                   (404 si no hay relevo publicado)

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// Lo que publica el relevo.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Publish {
    pub port: u16,
    pub latency_ms: u32,
    pub passphrase: String,
    pub enabled: bool,
}

/// Lo que lee el estudio.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RelayOffer {
    pub host: String,
    pub port: u16,
    pub latency_ms: u32,
    pub passphrase: String,
    pub enabled: bool,
    /// Nombre del nodo de relevo (para mostrarlo)
    pub name: String,
}

static LAST: Mutex<Option<RelayOffer>> = Mutex::new(None);

const REFRESH: Duration = Duration::from_secs(600);

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(30))
        .user_agent(concat!("OmniCaster/", env!("CARGO_PKG_VERSION")))
        .build()
}

fn net_err(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(404, _) => "el maestro todavía no admite el relevo".to_string(),
        ureq::Error::Status(c, _) => format!("el maestro respondió {c}"),
        ureq::Error::Transport(t) => format!("sin conexión ({t})"),
    }
}

/// Por IPv4 si se puede: el maestro apunta la IP desde la que llega la
/// publicación, y el estudio (casi siempre solo con IPv4) tiene que poder llamarla.
fn agent_v4() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(30))
        .user_agent(concat!("OmniCaster/", env!("CARGO_PKG_VERSION")))
        .resolver(|addr: &str| -> std::io::Result<Vec<std::net::SocketAddr>> {
            use std::net::ToSocketAddrs;
            let all: Vec<std::net::SocketAddr> = addr.to_socket_addrs()?.collect();
            let v4: Vec<std::net::SocketAddr> = all.iter().copied().filter(|a| a.is_ipv4()).collect();
            Ok(if v4.is_empty() { all } else { v4 })
        })
        .build()
}

fn publish(join: &crate::cloud::JoinFile, p: &Publish) -> Result<(), String> {
    let body = serde_json::to_string(p).map_err(|e| e.to_string())?;
    agent_v4()
        .put(&format!("{}/v1/station/relay", join.api))
        .set("Authorization", &format!("Bearer {}", join.token))
        .set("Content-Type", "application/json")
        .send_string(&body)
        .map(|_| ())
        .map_err(net_err)
}

/// Oferta del relevo; None si no hay ninguno publicado (o el maestro no lo admite).
fn fetch(join: &crate::cloud::JoinFile) -> Result<Option<RelayOffer>, String> {
    match agent().get(&format!("{}/v1/station/relay", join.api)).set("Authorization", &format!("Bearer {}", join.token)).call() {
        Ok(r) => {
            let text = r.into_string().map_err(|e| e.to_string())?;
            let o: RelayOffer = serde_json::from_str(&text).map_err(|e| format!("respuesta no válida: {e}"))?;
            Ok(usable(o))
        }
        Err(ureq::Error::Status(404, _)) => Ok(None),
        Err(e) => Err(net_err(e)),
    }
}

/// Solo vale una oferta completa y activa.
fn usable(o: RelayOffer) -> Option<RelayOffer> {
    let ok = o.enabled && !o.host.trim().is_empty() && o.port > 0;
    ok.then_some(o)
}

/// Lo que publica este equipo si es el relevo con la toma de antena activada.
fn publish_of(settings: &crate::settings::Settings) -> Publish {
    let r = &settings.studio_relay;
    Publish { port: r.port, latency_ms: r.latency_ms, passphrase: r.passphrase.trim().to_string(), enabled: r.enabled }
}

/// Última oferta leída (para la ventana al abrir).
#[tauri::command]
pub fn relay_offer() -> Option<RelayOffer> {
    LAST.lock().ok().and_then(|g| g.clone())
}

pub fn on_startup(app: AppHandle, dir: &Path) {
    let dir: PathBuf = dir.to_path_buf();
    let _ = std::thread::Builder::new().name("miradio-relay-offer".into()).spawn(move || {
        let mut sent: Option<(String, Publish)> = None;
        let mut sent_at = Instant::now();
        let mut warned = String::new();
        let mut first = true;
        loop {
            std::thread::sleep(Duration::from_secs(if first { 5 } else { 30 }));
            first = false;
            let Some(join) = crate::cloud::read_join(&dir) else {
                sent = None;
                set_offer(&app, None);
                continue;
            };
            let role = join.node.role.as_str();
            if role == "backup" {
                let settings = crate::settings::read_settings(&dir);
                let p = publish_of(&settings);
                // Sin activar y sin nada publicado antes: no se molesta al maestro.
                if sent.is_none() && !p.enabled {
                    continue;
                }
                let same = sent.as_ref().map(|(api, s)| *api == join.api && *s == p).unwrap_or(false);
                if same && sent_at.elapsed() < REFRESH {
                    continue;
                }
                match publish(&join, &p) {
                    Ok(()) => warned.clear(),
                    Err(e) => {
                        if e != warned {
                            crate::crashlog::note(&format!("Relevo al maestro: {e}"));
                            warned = e;
                        }
                    }
                }
                sent = Some((join.api.clone(), p));
                sent_at = Instant::now();
            } else if role == "main" || role.is_empty() {
                match fetch(&join) {
                    Ok(o) => {
                        warned.clear();
                        set_offer(&app, o);
                    }
                    Err(e) => {
                        if e != warned {
                            crate::crashlog::note(&format!("Relevo desde el maestro: {e}"));
                            warned = e;
                        }
                    }
                }
            }
        }
    });
}

fn set_offer(app: &AppHandle, o: Option<RelayOffer>) {
    let mut g = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if *g != o {
        *g = o.clone();
        drop(g);
        let _ = app.emit("relay://offer", o);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offer_needs_host_port_and_enabled() {
        let o = RelayOffer { host: "51.1.2.3".into(), port: 9720, latency_ms: 500, passphrase: "x".repeat(16), enabled: true, name: "VPS".into() };
        assert!(usable(o.clone()).is_some());
        assert!(usable(RelayOffer { enabled: false, ..o.clone() }).is_none());
        assert!(usable(RelayOffer { host: " ".into(), ..o.clone() }).is_none());
        let parsed: RelayOffer = serde_json::from_str(r#"{"host":"h","port":9720,"latencyMs":800,"passphrase":"p","enabled":true,"updatedAt":1}"#).unwrap();
        assert_eq!(parsed.latency_ms, 800);
    }

    #[test]
    fn publish_body_is_camel_case() {
        let p = Publish { port: 9720, latency_ms: 500, passphrase: "abc".into(), enabled: true };
        let v = serde_json::to_value(&p).unwrap();
        assert_eq!(v["latencyMs"], 500);
        assert_eq!(v["enabled"], true);
    }
}
