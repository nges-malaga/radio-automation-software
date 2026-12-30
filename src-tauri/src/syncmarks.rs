//! Marcas de sincronía hacia StreamCore: por cada conexión FLAC (Ogg) a
//! Icecast, «en la muestra N de esta conexión suena la canción X en el
//! segundo P». La conexión se reconoce por SCSESSION, que va en los
//! comentarios del propio Ogg; la muestra N es la posición Ogg (granule) que
//! StreamCore ve llegar, así que el servidor sabe en qué punto exacto del HLS
//! cae cada canción, sin estimar retrasos.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::engine::marks;

/// Salidas con marcas: id del proceso («icecast:<id>») → (URL de StreamCore, clave)
static CFG: Mutex<Option<HashMap<String, (String, String)>>> = Mutex::new(None);

/// Estado de envío para que la interfaz lo enseñe: id → (ok, mensaje)
static STATUS: Mutex<Option<HashMap<String, (bool, String)>>> = Mutex::new(None);

/// A dónde van las marcas: a StreamCore a través de la nube (con el alta de
/// este equipo, sin saber la clave de StreamCore) o directas. Con `via` vacío
/// (ajustes de antes) siguen directas si hay dirección puesta.
pub fn destino(via: &str, url: &str, token: &str, join: Option<(String, String)>) -> (String, String) {
    let url = url.trim().trim_end_matches('/');
    if via == "cloud" || (via.is_empty() && url.is_empty()) {
        return join.map(|(api, t)| (format!("{}/v1/node/streamcore/marcas", api.trim().trim_end_matches('/')), t)).unwrap_or_default();
    }
    if url.is_empty() { Default::default() } else { (format!("{url}/api/sync/marks"), token.trim().to_string()) }
}

/// `url`: dirección completa a la que se mandan (vacía = no se mandan).
pub fn configure(process_id: &str, url: &str, token: &str) {
    let mut g = CFG.lock().unwrap_or_else(|e| e.into_inner());
    let m = g.get_or_insert_with(HashMap::new);
    let url = url.trim();
    if url.is_empty() {
        m.remove(process_id);
    } else {
        m.insert(process_id.to_string(), (url.to_string(), token.trim().to_string()));
    }
}

pub struct SyncOut {
    pub session: String,
    queue: Mutex<Vec<Value>>,
    stop: AtomicBool,
    /// Frames (48 kHz) mandados a este FFmpeg y última marca ya convertida
    pub sent: Mutex<(u64, u64)>,
}

impl Drop for SyncOut {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// Si la salida tiene marcas y es Ogg: añade SCSESSION a los argumentos y
/// arranca el envío.
pub fn attach(process_id: &str, args: &mut Vec<String>) -> Option<Arc<SyncOut>> {
    let (url, token) = CFG.lock().ok()?.as_ref()?.get(process_id)?.clone();
    // Ogg (FLAC por Icecast): comentario SCSESSION. MPEG-TS (SRT con PCM):
    // service_provider, que la entrada SRT de StreamCore pasa a su Ogg.
    let f = args.windows(2).position(|w| w[0] == "-f" && (w[1] == "ogg" || w[1] == "mpegts"))?;
    let session = uuid::Uuid::new_v4().simple().to_string()[..16].to_string();
    let tag = if args[f + 1] == "ogg" { format!("SCSESSION={session}") } else { format!("service_provider=SCSESSION:{session}") };
    args.splice(f..f, ["-metadata".to_string(), tag]);
    let out = Arc::new(SyncOut { session, queue: Mutex::new(Vec::new()), stop: AtomicBool::new(false), sent: Mutex::new((0, 0)) });
    let weak = Arc::downgrade(&out);
    let pid = process_id.to_string();
    let _ = std::thread::Builder::new().name("miradio-syncmarks".into()).spawn(move || sender(weak, pid, url, token));
    Some(out)
}

/// Al mandar un trozo de PCM a FFmpeg: convierte las marcas nuevas a
/// muestra de esta conexión. `chunk_tap` es el frame del tap con el que
/// empieza el trozo.
pub fn on_chunk(out: &SyncOut, chunk_tap: u64, frames: u64) {
    let mut s = out.sent.lock().unwrap_or_else(|e| e.into_inner());
    let (sent, seq) = *s;
    let mut last = seq;
    let mut add = Vec::new();
    for m in marks::since(seq) {
        if m.tap >= chunk_tap + frames {
            break;
        }
        last = m.seq;
        let mut g = sent as i64 + (m.tap as i64 - chunk_tap as i64);
        let mut pos = m.pos;
        if g < 0 {
            // Marca anterior al arranque de esta conexión: se lleva a su inicio.
            if !m.id.is_empty() {
                pos += -g as f64 / 48_000.0;
            }
            g = 0;
        }
        add.push(json!({ "g": g, "id": m.id, "title": m.title, "artist": m.artist, "pos": (pos * 1000.0).round() / 1000.0, "duration": m.duration }));
    }
    *s = (sent + frames, last);
    drop(s);
    if !add.is_empty() {
        let mut q = out.queue.lock().unwrap_or_else(|e| e.into_inner());
        q.extend(add);
        let n = q.len();
        if n > 300 {
            q.drain(..n - 300);
        }
    }
}

fn set_status(id: &str, ok: bool, msg: String) {
    let mut g = STATUS.lock().unwrap_or_else(|e| e.into_inner());
    g.get_or_insert_with(HashMap::new).insert(id.to_string(), (ok, msg));
}

fn sender(out: std::sync::Weak<SyncOut>, pid: String, url: String, token: String) {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(15))
        .user_agent(concat!("OmniCaster/", env!("CARGO_PKG_VERSION")))
        .build();
    let nube = url.ends_with("/v1/node/streamcore/marcas");
    loop {
        std::thread::sleep(Duration::from_secs(2));
        let Some(o) = out.upgrade() else { return };
        if o.stop.load(Ordering::SeqCst) {
            return;
        }
        let batch: Vec<Value> = o.queue.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if batch.is_empty() {
            continue;
        }
        let body = json!({ "session": o.session, "rate": 48000, "marks": batch });
        let session = o.session.clone();
        drop(o);
        let r = agent
            .post(&url)
            .set("Authorization", &format!("Bearer {token}"))
            .set("Content-Type", "application/json")
            .send_string(&body.to_string());
        match r {
            Ok(_) => {
                if let Some(o) = out.upgrade() {
                    let mut q = o.queue.lock().unwrap_or_else(|e| e.into_inner());
                    let n = batch.len().min(q.len());
                    q.drain(..n);
                }
                set_status(&pid, true, format!("Marcas enviadas{} (conexión {session})", if nube { " por la nube" } else { "" }));
            }
            // La nube explica qué pasa (falta la clave, StreamCore no contesta…)
            Err(ureq::Error::Status(c, r)) if nube => {
                let why = r.into_string().ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["error"].as_str().map(str::to_string));
                set_status(&pid, false, why.unwrap_or_else(|| format!("La nube respondió {c}")));
            }
            Err(ureq::Error::Status(c, _)) => set_status(&pid, false, format!("StreamCore respondió {c}{}", if c == 401 || c == 403 { ": revisa la clave" } else { "" })),
            Err(e) => set_status(&pid, false, format!("Sin conexión con {} ({e})", if nube { "la nube" } else { "StreamCore" })),
        }
    }
}

#[tauri::command]
pub fn syncmarks_status() -> HashMap<String, (bool, String)> {
    STATUS.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn destino_de_las_marcas() {
        let j = || Some(("https://cloud.example.com/".to_string(), "alta".to_string()));
        let nube = ("https://cloud.example.com/v1/node/streamcore/marcas".to_string(), "alta".to_string());
        let directo = ("https://sc.example.com/api/sync/marks".to_string(), "k".to_string());
        assert_eq!(destino("cloud", "https://sc.example.com", "k", j()), nube);
        assert_eq!(destino("", "", "", j()), nube);
        // Ajustes de antes: directas, como estaban
        assert_eq!(destino("", "https://sc.example.com/", " k ", j()), directo);
        assert_eq!(destino("direct", "https://sc.example.com/", "k", None), directo);
        assert_eq!(destino("cloud", "https://sc.example.com", "k", None).0, "");
        assert_eq!(destino("direct", "", "k", j()).0, "");
    }

    #[test]
    fn attach_and_convert() {
        let _g = marks::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        configure("icecast:t", "https://radio.example.com/", "k");
        let mut args: Vec<String> = ["-c:a", "flac", "-f", "ogg", "icecast://x"].iter().map(|s| s.to_string()).collect();
        let out = attach("icecast:t", &mut args).unwrap();
        assert_eq!(args[2], "-metadata");
        assert!(args[3].starts_with("SCSESSION="));
        assert_eq!(&args[4..6], ["-f", "ogg"]);
        let mut ts: Vec<String> = ["-c:a", "s302m", "-f", "mpegts", "srt://x"].iter().map(|s| s.to_string()).collect();
        attach("icecast:t", &mut ts).unwrap();
        assert!(ts[3].starts_with("service_provider=SCSESSION:"));
        let mut aac: Vec<String> = ["-f", "adts", "x"].iter().map(|s| s.to_string()).collect();
        assert!(attach("icecast:t", &mut aac).is_none());

        marks::reset();
        // La marca cae a 100 frames del trozo que empieza en el tap 1000
        marks::push(marks::Mark { seq: 0, tap: 1100, id: "a".into(), title: "T".into(), artist: "A".into(), pos: 12.0, duration: 200.0 });
        on_chunk(&out, 1000, 960);
        let q = out.queue.lock().unwrap().clone();
        assert_eq!(q.len(), 1);
        assert_eq!(q[0]["g"], 100);
        // Trozo siguiente: ya se cuentan los 960 enviados
        marks::push(marks::Mark { seq: 0, tap: 2000, id: "b".into(), title: "U".into(), artist: "B".into(), pos: 0.0, duration: 100.0 });
        on_chunk(&out, 1960, 960);
        assert_eq!(out.queue.lock().unwrap()[1]["g"], 960 + 40);
        configure("icecast:t", "", "");
    }
}
