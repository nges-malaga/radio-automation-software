//! Vigilante de la interfaz.
//!
//! El dibujo de las ventanas corre en procesos aparte (WebView2 / WebKit). Si
//! el del panel se cuelga o se muere, el motor de audio, la emisión y las
//! grabaciones siguen vivos aquí, pero nadie mandaba: al acabarse la lista
//! llegaba el silencio. Ahora se le pregunta cada 5 s; si no contesta en 30 s:
//!   1. la lista pasa a repetirse sola hasta que vuelva (ver `down`),
//!   2. se recarga el panel, que se engancha a lo que ya suena sin cortarlo.
//!
//! Se cuentan preguntas sin contestar, no segundos: así un equipo que vuelve
//! de estar suspendido no parece colgado.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

/// Preguntas seguidas sin respuesta
static MISSED: AtomicU32 = AtomicU32::new(0);
static STARTED: AtomicBool = AtomicBool::new(false);
static RELOADED: AtomicU32 = AtomicU32::new(0);

const EVERY: Duration = Duration::from_secs(5);
const LOST: u32 = 6;

/// ¿Está el panel sin responder?
pub fn down() -> bool {
    MISSED.load(Ordering::Relaxed) >= LOST
}

/// ¿Toca recargar tras `missed` preguntas sin contestar? A los 30 s, luego
/// cada minuto las tres primeras veces y después cada 5 minutos.
fn should_reload(missed: u32) -> bool {
    match missed {
        m if m < LOST => false,
        m if m <= LOST + 24 => (m - LOST) % 12 == 0,
        m => (m - LOST - 24) % 60 == 0,
    }
}

/// El panel contesta (y, la primera vez, pone en marcha la vigilancia).
/// Devuelve cuántas veces se ha recargado solo.
#[tauri::command]
pub fn ui_pong(app: AppHandle, window: tauri::WebviewWindow) -> u32 {
    if window.label() == "main" {
        if down() {
            crate::perflog::note("Interfaz: el panel vuelve a responder");
        }
        MISSED.store(0, Ordering::Relaxed);
        if !STARTED.swap(true, Ordering::SeqCst) {
            let _ = std::thread::Builder::new().name("oc-uiwatch".into()).spawn(move || watch(app));
        }
    }
    RELOADED.load(Ordering::Relaxed)
}

fn watch(app: AppHandle) {
    loop {
        std::thread::sleep(EVERY);
        let Some(w) = app.get_webview_window("main") else { return };
        let missed = MISSED.fetch_add(1, Ordering::Relaxed) + 1;
        let _ = w.emit_to("main", "ui://ping", ());
        if should_reload(missed) {
            RELOADED.fetch_add(1, Ordering::Relaxed);
            let text = format!("Interfaz: el panel no responde desde hace {} s; se recarga (la radio sigue sonando)", missed * EVERY.as_secs() as u32);
            crate::perflog::note(&text);
            restart(&w);
        }
    }
}

fn restart(w: &tauri::WebviewWindow) {
    // Un proceso colgado no atiende a «recargar»: en Linux se termina antes.
    #[cfg(target_os = "linux")]
    {
        let _ = w.with_webview(|p| {
            use webkit2gtk::WebViewExt;
            p.inner().terminate_web_process();
            p.inner().reload();
        });
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = w.reload();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuando_recarga() {
        let at: Vec<u32> = (0..200).filter(|m| should_reload(*m)).collect();
        assert_eq!(at, vec![6, 18, 30, 90, 150]);
    }
}
