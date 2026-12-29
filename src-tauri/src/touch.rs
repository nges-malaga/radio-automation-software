//! «Mando táctil»: el mando en una ventana propia para un monitor táctil de
//! este mismo equipo. Lo usa otra persona mientras se trabaja con el ratón: la
//! ventana recibe los toques pero nunca se activa, así el teclado y el foco se
//! quedan donde estaban.

use tauri::{Manager, State, WebviewWindow};

use crate::mobile::MobileState;

pub const LABEL: &str = "touch";

/// Dirección del mando en este equipo, ya con la llave (no pide el PIN).
#[tauri::command]
pub fn touch_url(window: WebviewWindow, state: State<'_, MobileState>) -> Result<String, String> {
    // La llave solo se le da a la ventana principal.
    if window.label() != "main" {
        return Err("Solo desde la ventana principal".into());
    }
    let (port, token) = crate::mobile::local_access(&state).ok_or("El control remoto no está en marcha")?;
    Ok(format!("http://127.0.0.1:{port}/mando/?tactil=1#t={token}"))
}

/// Se llama con la ventana recién creada.
#[tauri::command]
pub fn touch_ready(app: tauri::AppHandle) {
    let Some(win) = app.get_webview_window(LABEL) else { return };
    crate::noactivate::never_activate(&app, win);
}
