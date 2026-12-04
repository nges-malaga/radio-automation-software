//! Entradas de red: otro estudio (o cualquier emisión) como un canal más de
//! la consola. FFmpeg recibe por SRT (esperando la llamada o llamando) o una
//! URL (Icecast, HLS…) y entrega PCM; entra en la mesa por la misma vía que
//! los retornos de las tarjetas (`InsertReturn`, con su corrección de reloj),
//! con el id `net:<id>`. Si la señal se corta, el canal queda en silencio y se
//! vuelve a escuchar/llamar solo.

use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rtrb::RingBuffer;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::io::{lock, InsertReturn, SharedRef, ENGINE_RATE, NET_PREFIX};

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct NetInCfg {
    pub id: String,
    pub name: String,
    /// "listen" (espera la llamada SRT), "call" (llama por SRT) o "url"
    pub mode: String,
    pub host: String,
    pub port: u16,
    pub passphrase: String,
    pub latency_ms: u32,
    pub url: String,
}

impl Default for NetInCfg {
    fn default() -> Self {
        NetInCfg { id: String::new(), name: String::new(), mode: "listen".into(), host: String::new(), port: 9730, passphrase: String::new(), latency_ms: 300, url: String::new() }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct NetEvent {
    id: String,
    /// "waiting", "on", "off", "error", "stopped"
    state: &'static str,
    message: String,
}

/// Último estado de cada entrada, para la ventana de Ajustes al abrirse.
static STATE: Mutex<Option<std::collections::HashMap<String, NetEvent>>> = Mutex::new(None);

fn emit(app: &AppHandle, id: &str, state: &'static str, message: String) {
    if let Ok(mut g) = STATE.lock() {
        let m = g.get_or_insert_with(Default::default);
        if state == "stopped" {
            m.remove(id);
        } else {
            m.insert(id.to_string(), NetEvent { id: id.to_string(), state, message: message.clone() });
        }
    }
    let _ = app.emit("engine://netin", NetEvent { id: id.to_string(), state, message });
}

#[tauri::command]
pub fn netin_status() -> Vec<serde_json::Value> {
    let g = STATE.lock().unwrap_or_else(|e| e.into_inner());
    g.as_ref().map(|m| m.values().filter_map(|e| serde_json::to_value(e).ok()).collect()).unwrap_or_default()
}

pub fn args(cfg: &NetInCfg) -> Result<Vec<String>, String> {
    let mut a: Vec<String> = ["-hide_banner", "-nostdin", "-loglevel", "error", "-fflags", "+discardcorrupt", "-probesize", "32768", "-analyzeduration", "1000000"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let input = match cfg.mode.as_str() {
        "url" => {
            let u = cfg.url.trim();
            if u.is_empty() {
                return Err("Falta la dirección".into());
            }
            a.extend(["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5"].iter().map(|s| s.to_string()));
            u.to_string()
        }
        mode => {
            let pass = cfg.passphrase.trim();
            if !pass.is_empty() {
                a.push("-passphrase".into());
                a.push(pass.to_string());
            }
            let lat = cfg.latency_ms.clamp(20, 8000) as u64 * 1000;
            if mode == "call" {
                let h = cfg.host.trim();
                if h.is_empty() {
                    return Err("Falta la dirección del otro estudio".into());
                }
                let h = if h.contains(':') && !h.starts_with('[') { format!("[{h}]") } else { h.to_string() };
                format!("srt://{h}:{}?mode=caller&latency={lat}", cfg.port)
            } else {
                format!("srt://0.0.0.0:{}?mode=listener&latency={lat}", cfg.port)
            }
        }
    };
    a.push("-i".into());
    a.push(input);
    a.extend(["-vn", "-f", "f32le", "-ac", "2", "-ar"].iter().map(|s| s.to_string()));
    a.push(ENGINE_RATE.to_string());
    a.push("pipe:1".into());
    Ok(a)
}

fn now_ms(t0: Instant) -> u64 {
    t0.elapsed().as_millis() as u64
}

/// Bucle de una entrada: recibe, la mete en la mesa mientras llega audio y
/// vuelve a empezar al cortarse, hasta `stop`.
pub fn run(ffmpeg: PathBuf, cfg: NetInCfg, shared: SharedRef, app: AppHandle, stop: Arc<AtomicBool>) {
    let key = format!("{NET_PREFIX}{}", cfg.id);
    let t0 = Instant::now();
    let mut fails = 0u32;
    let remove = |shared: &SharedRef| {
        let mut g = lock(shared);
        g.returns.retain(|r| r.device != key);
    };
    while !stop.load(Ordering::SeqCst) {
        let argv = match args(&cfg) {
            Ok(a) => a,
            Err(e) => {
                emit(&app, &cfg.id, "error", e);
                return;
            }
        };
        emit(&app, &cfg.id, "waiting", String::new());
        let mut cmd = Command::new(&ffmpeg);
        cmd.args(argv).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        crate::streaming::configure_no_window(&mut cmd);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                emit(&app, &cfg.id, "error", format!("No se pudo ejecutar FFmpeg: {e}"));
                return;
            }
        };
        let Some(out) = child.stdout.take() else {
            let _ = child.kill();
            return;
        };
        let last_err = Arc::new(Mutex::new(String::new()));
        if let Some(mut err) = child.stderr.take() {
            let last_err = last_err.clone();
            let _ = std::thread::Builder::new().name("miradio-netin-err".into()).spawn(move || {
                let mut s = String::new();
                let _ = err.read_to_string(&mut s);
                if let Some(l) = s.lines().rev().find(|l| !l.trim().is_empty()) {
                    *last_err.lock().unwrap_or_else(|e| e.into_inner()) = l.trim().to_string();
                }
            });
        }
        let child: Arc<Mutex<Child>> = Arc::new(Mutex::new(child));
        let last = Arc::new(AtomicU64::new(0));
        let on = Arc::new(AtomicBool::new(false));
        let done = Arc::new(AtomicBool::new(false));
        {
            let (child, last, on, done, stop) = (child.clone(), last.clone(), on.clone(), done.clone(), stop.clone());
            let _ = std::thread::Builder::new().name("miradio-netin-dog".into()).spawn(move || {
                while !done.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(250));
                    let silent = on.load(Ordering::SeqCst) && now_ms(t0).saturating_sub(last.load(Ordering::SeqCst)) > 4000;
                    if silent || stop.load(Ordering::SeqCst) {
                        let _ = child.lock().unwrap_or_else(|e| e.into_inner()).kill();
                        break;
                    }
                }
            });
        }
        let mut prod = None;
        crate::netstream::pump(out, stop.clone(), |s| {
            if s.is_empty() {
                return true;
            }
            last.store(now_ms(t0), Ordering::SeqCst);
            if prod.is_none() {
                // Llega señal: entra en la mesa como retorno con su colchón
                // (la red no va al reloj de la tarjeta).
                let (p, c) = RingBuffer::<f32>::new(ENGINE_RATE as usize * 2 * 3);
                let mut g = lock(&shared);
                g.returns.retain(|r| r.device != key);
                g.returns.push(InsertReturn::with_cushion(key.clone(), c, ENGINE_RATE, 0.25));
                drop(g);
                prod = Some(p);
                on.store(true, Ordering::SeqCst);
                emit(&app, &cfg.id, "on", String::new());
            }
            if let Some(p) = prod.as_mut() {
                // Si la mesa no consume (canal sin usar), se descarta.
                if p.slots() >= s.len() {
                    for &x in s {
                        let _ = p.push(x);
                    }
                }
            }
            true
        });
        done.store(true, Ordering::SeqCst);
        {
            let mut c = child.lock().unwrap_or_else(|e| e.into_inner());
            let _ = c.kill();
            let _ = c.wait();
        }
        remove(&shared);
        if on.load(Ordering::SeqCst) {
            emit(&app, &cfg.id, "off", String::new());
            fails = 0;
        } else if !stop.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(300));
            let msg = last_err.lock().unwrap_or_else(|e| e.into_inner()).clone();
            if !msg.is_empty() {
                emit(&app, &cfg.id, "error", msg);
            }
            fails += 1;
        }
        if stop.load(Ordering::SeqCst) {
            break;
        }
        std::thread::sleep(Duration::from_millis((500 * fails.min(10) as u64).max(500)));
    }
    remove(&shared);
    emit(&app, &cfg.id, "stopped", String::new());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn srt_and_url_args() {
        let l = NetInCfg { id: "a".into(), passphrase: "clave-larga-123".into(), ..Default::default() };
        let a = args(&l).unwrap().join(" ");
        assert!(a.contains("-passphrase clave-larga-123 -i srt://0.0.0.0:9730?mode=listener&latency=300000"), "{a}");
        let c = NetInCfg { mode: "call".into(), host: "estudio.example.com".into(), port: 9731, ..Default::default() };
        assert!(args(&c).unwrap().join(" ").contains("srt://estudio.example.com:9731?mode=caller"));
        let u = NetInCfg { mode: "url".into(), url: "https://radio.example.com/live.mp3".into(), ..Default::default() };
        let a = args(&u).unwrap().join(" ");
        assert!(a.contains("-reconnect 1") && a.contains("-i https://radio.example.com/live.mp3"));
        assert!(args(&NetInCfg { mode: "call".into(), ..Default::default() }).is_err());
    }
}
