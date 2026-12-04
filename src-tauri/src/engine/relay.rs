//! Toma de antena del estudio (equipo de relevo, p. ej. un VPS): espera a que
//! el estudio físico llame por SRT y, en cuanto llega su señal, la pasa al
//! aire con un fundido por encima de la programación propia. Si la señal se
//! corta más de `hold_secs`, la quita y avisa para que siga la programación.
//!
//! FFmpeg escucha en el puerto (modo listener) y entrega PCM f32 estéreo; el
//! audio entra por la misma vía que las emisiones de internet de los eventos
//! (`core.play.live`), con su corrección de reloj.

use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::io::{lock, SharedRef, ENGINE_RATE};
use super::live::{self, LiveIn};

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct RelayCfg {
    pub port: u16,
    pub passphrase: String,
    pub latency_ms: u32,
    /// Segundos sin señal antes de devolver la antena a la programación
    pub hold_secs: f64,
    /// Fundido de entrada y salida (s)
    pub fade: f64,
}

impl Default for RelayCfg {
    fn default() -> Self {
        RelayCfg { port: 9720, passphrase: String::new(), latency_ms: 500, hold_secs: 4.0, fade: 2.0 }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RelayEvent {
    /// "waiting" (escuchando), "on" (el estudio en antena), "off" (se cortó),
    /// "error" (FFmpeg no arranca o el puerto no está libre), "stopped"
    state: &'static str,
    message: String,
}

fn emit(app: &AppHandle, state: &'static str, message: String) {
    let _ = app.emit("engine://relay", RelayEvent { state, message });
}

/// Argumentos de FFmpeg: escucha SRT en `port` y saca f32le estéreo.
/// La clave va como opción (en la URL FFmpeg no descodifica %XX).
pub fn args(cfg: &RelayCfg) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-nostdin", "-loglevel", "error", "-fflags", "+discardcorrupt", "-probesize", "32768", "-analyzeduration", "1000000"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let pass = cfg.passphrase.trim();
    if !pass.is_empty() {
        a.push("-passphrase".into());
        a.push(pass.to_string());
    }
    a.push("-i".into());
    a.push(format!("srt://0.0.0.0:{}?mode=listener&latency={}", cfg.port, cfg.latency_ms.clamp(20, 8000) as u64 * 1000));
    a.extend(["-vn", "-f", "f32le", "-ac", "2", "-ar"].iter().map(|s| s.to_string()));
    a.push(ENGINE_RATE.to_string());
    a.push("pipe:1".into());
    a
}

fn now_ms(t0: Instant) -> u64 {
    t0.elapsed().as_millis() as u64
}

/// Bucle del receptor: escucha, pasa al aire mientras llega señal y vuelve a
/// escuchar al cortarse, hasta que `stop`.
pub fn run(ffmpeg: PathBuf, cfg: RelayCfg, shared: SharedRef, app: AppHandle, stop: Arc<AtomicBool>) {
    let t0 = Instant::now();
    let mut fails = 0u32;
    while !stop.load(Ordering::SeqCst) {
        emit(&app, "waiting", String::new());
        let mut cmd = Command::new(&ffmpeg);
        cmd.args(args(&cfg)).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        crate::streaming::configure_no_window(&mut cmd);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                emit(&app, "error", format!("No se pudo ejecutar FFmpeg: {e}"));
                return;
            }
        };
        let out = match child.stdout.take() {
            Some(o) => o,
            None => {
                let _ = child.kill();
                return;
            }
        };
        // Última línea de error de FFmpeg (clave equivocada, puerto ocupado…)
        let last_err = Arc::new(Mutex::new(String::new()));
        if let Some(mut err) = child.stderr.take() {
            let last_err = last_err.clone();
            let _ = std::thread::Builder::new().name("miradio-relay-err".into()).spawn(move || {
                let mut s = String::new();
                let _ = err.read_to_string(&mut s);
                if let Some(l) = s.lines().rev().find(|l| !l.trim().is_empty()) {
                    *last_err.lock().unwrap_or_else(|e| e.into_inner()) = l.trim().to_string();
                }
            });
        }
        let child: Arc<Mutex<Child>> = Arc::new(Mutex::new(child));
        let last = Arc::new(AtomicU64::new(0));
        let on_air = Arc::new(AtomicBool::new(false));
        let done = Arc::new(AtomicBool::new(false));
        // Vigilante: si deja de llegar audio, se corta (FFmpeg puede quedarse
        // esperando mucho más), y con «stop» también.
        {
            let (child, last, on_air, done, stop) = (child.clone(), last.clone(), on_air.clone(), done.clone(), stop.clone());
            let hold_ms = (cfg.hold_secs.clamp(1.0, 60.0) * 1000.0) as u64;
            let _ = std::thread::Builder::new().name("miradio-relay-dog".into()).spawn(move || {
                while !done.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(200));
                    let silent = on_air.load(Ordering::SeqCst) && now_ms(t0).saturating_sub(last.load(Ordering::SeqCst)) > hold_ms;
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
                // Llega el estudio: entra al aire con fundido.
                let (mut li, p) = LiveIn::new(ENGINE_RATE, 10.0, 0.4);
                let mut g = lock(&shared);
                let now = g.core.play.now;
                let f = g.core.play.frames(cfg.fade.max(0.02));
                li.gain.schedule(now, 0.0, now + f, 1.0);
                let old = g.core.play.live.replace(li);
                drop(g);
                drop(old);
                prod = Some(p);
                on_air.store(true, Ordering::SeqCst);
                emit(&app, "on", String::new());
            }
            match prod.as_mut() {
                Some(p) => live::push_blocking(p, s, &stop),
                None => true,
            }
        });
        done.store(true, Ordering::SeqCst);
        {
            let mut c = child.lock().unwrap_or_else(|e| e.into_inner());
            let _ = c.kill();
            let _ = c.wait();
        }
        if on_air.load(Ordering::SeqCst) {
            // Se fue el estudio (o se apaga el relevo): fuera con fundido.
            let mut g = lock(&shared);
            let now = g.core.play.now;
            let f = g.core.play.frames(cfg.fade.max(0.02));
            if let Some(l) = g.core.play.live.as_mut() {
                l.gain.ramp(now, 0.0, f);
                l.stop_at = Some(now + f);
            }
            drop(g);
            emit(&app, "off", String::new());
            fails = 0;
        } else if !stop.load(Ordering::SeqCst) {
            // FFmpeg terminó sin que llamara nadie: error (puerto ocupado,
            // clave…). Se reintenta, cada vez con más calma.
            std::thread::sleep(Duration::from_millis(300));
            let msg = last_err.lock().unwrap_or_else(|e| e.into_inner()).clone();
            if !msg.is_empty() {
                emit(&app, "error", msg);
            }
            fails += 1;
        }
        if stop.load(Ordering::SeqCst) {
            break;
        }
        std::thread::sleep(Duration::from_millis((500 * fails.min(10) as u64).max(300)));
    }
    emit(&app, "stopped", String::new());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listener_args() {
        let cfg = RelayCfg { port: 9720, passphrase: "clave-secreta-123".into(), latency_ms: 500, ..Default::default() };
        let a = args(&cfg).join(" ");
        assert!(a.contains("-passphrase clave-secreta-123 -i srt://0.0.0.0:9720?mode=listener&latency=500000"), "{a}");
        assert!(a.ends_with("-f f32le -ac 2 -ar 48000 pipe:1"));
        let cfg = RelayCfg { passphrase: " ".into(), ..Default::default() };
        assert!(!args(&cfg).iter().any(|x| x == "-passphrase"));
    }
}
