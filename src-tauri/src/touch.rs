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
    never_activate(&app, win);
}

#[cfg(not(windows))]
fn never_activate(_app: &tauri::AppHandle, _win: WebviewWindow) {}

/// El estilo «no activar» no cubre todos los casos (la página pide el foco al
/// tocarla): además se contesta «no» cuando Windows pregunta si se activa.
#[cfg(windows)]
fn never_activate(app: &tauri::AppHandle, win: WebviewWindow) {
    let _ = app.run_on_main_thread(move || {
        if let Ok(h) = win.hwnd() {
            unsafe { sys::SetWindowSubclass(h.0 as isize, sys::proc_, 0x0C70, 0) };
        }
    });
}

#[cfg(windows)]
mod sys {
    const WM_MOUSEACTIVATE: u32 = 0x0021;
    const WM_POINTERACTIVATE: u32 = 0x024B;
    /// MA_NOACTIVATE y PA_NOACTIVATE valen lo mismo.
    const NO_ACTIVATE: isize = 3;

    pub type SubclassProc = unsafe extern "system" fn(isize, u32, usize, isize, usize, usize) -> isize;

    #[link(name = "comctl32")]
    extern "system" {
        pub fn SetWindowSubclass(hwnd: isize, f: SubclassProc, id: usize, data: usize) -> i32;
        fn DefSubclassProc(hwnd: isize, msg: u32, w: usize, l: isize) -> isize;
    }

    pub unsafe extern "system" fn proc_(hwnd: isize, msg: u32, w: usize, l: isize, _id: usize, _data: usize) -> isize {
        match msg {
            WM_MOUSEACTIVATE | WM_POINTERACTIVATE => NO_ACTIVATE,
            _ => DefSubclassProc(hwnd, msg, w, l),
        }
    }
}
