//! Ventanas que reciben toques y clics pero nunca se activan.

#[cfg(not(windows))]
pub fn never_activate(_app: &tauri::AppHandle, _win: tauri::WebviewWindow) {}

/// El estilo «no activar» no cubre todos los casos (la página pide el foco al
/// tocarla): además se contesta «no» cuando Windows pregunta si se activa.
#[cfg(windows)]
pub fn never_activate(app: &tauri::AppHandle, win: tauri::WebviewWindow) {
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
    const WM_ACTIVATE: u32 = 0x0006;
    const WM_GIVE_BACK: u32 = 0x8000 + 0x0C70;
    /// MA_NOACTIVATE y PA_NOACTIVATE valen lo mismo.
    const NO_ACTIVATE: isize = 3;

    pub type SubclassProc = unsafe extern "system" fn(isize, u32, usize, isize, usize, usize) -> isize;

    #[link(name = "comctl32")]
    extern "system" {
        pub fn SetWindowSubclass(hwnd: isize, f: SubclassProc, id: usize, data: usize) -> i32;
        fn DefSubclassProc(hwnd: isize, msg: u32, w: usize, l: isize) -> isize;
    }

    #[link(name = "user32")]
    extern "system" {
        fn PostMessageW(hwnd: isize, msg: u32, w: usize, l: isize) -> i32;
        fn SetForegroundWindow(hwnd: isize) -> i32;
    }

    pub unsafe extern "system" fn proc_(hwnd: isize, msg: u32, w: usize, l: isize, _id: usize, _data: usize) -> isize {
        match msg {
            WM_MOUSEACTIVATE | WM_POINTERACTIVATE => NO_ACTIVATE,
            // Con un táctil de verdad la página pide el foco por su cuenta: se
            // devuelve enseguida a la ventana que lo tenía.
            WM_ACTIVATE if w & 0xFFFF != 0 => {
                let r = DefSubclassProc(hwnd, msg, w, l);
                if l != 0 {
                    PostMessageW(hwnd, WM_GIVE_BACK, 0, l);
                }
                r
            }
            WM_GIVE_BACK => {
                SetForegroundWindow(l);
                0
            }
            _ => DefSubclassProc(hwnd, msg, w, l),
        }
    }
}
