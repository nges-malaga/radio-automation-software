//! «Pared» del ratón: lo mantiene en el monitor de OmniCaster para no perderlo
//! en la pantalla de emisión ni cruzarse con quien usa el mando táctil.
//! Windows: `fingers.rs`; Linux (X11): se vigila el puntero y se devuelve.
//!
//! Con Ctrl y Mayús pulsadas la pared se abre. Se suelta al desactivarla y al
//! cerrar la aplicación.

#[cfg(target_os = "linux")]
static WALL: std::sync::Mutex<Option<[i32; 4]>> = std::sync::Mutex::new(None);

/// Linux (X11): se vigila el raton y se le devuelve al monitor si sale (cada
/// 8 ms, imperceptible).
#[cfg(target_os = "linux")]
fn ensure_thread() {
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let _ = std::thread::Builder::new().name("miradio-cursor-wall".into()).spawn(|| {
            let mut wall: Option<crate::x11util::Wall> = None;
            loop {
                let rect = *WALL.lock().unwrap_or_else(|e| e.into_inner());
                match rect {
                    Some(r) => {
                        if wall.is_none() {
                            wall = crate::x11util::Wall::new();
                        }
                        if let Some(w) = &wall {
                            w.keep_inside(r);
                        }
                        std::thread::sleep(std::time::Duration::from_millis(8));
                    }
                    None => {
                        wall = None;
                        std::thread::sleep(std::time::Duration::from_millis(200));
                    }
                }
            }
        });
    });
}

/// Rectángulos en píxeles físicos (izq, arriba, der, abajo). `studio`: pantalla
/// de Studio; `wall`: el ratón no sale de ella; `touch`: pantalla que llena el
/// mando táctil (con su escala); `block`: el ratón no entra en la táctil.
#[tauri::command]
pub fn cursor_wall(studio: [i32; 4], wall: bool, touch: Option<[i32; 4]>, scale: f64, block: bool) {
    let block = block && touch.is_some();
    #[cfg(windows)]
    crate::fingers::set(crate::fingers::Cfg { wall: wall.then_some(studio), touch, scale, block });
    #[cfg(target_os = "linux")]
    {
        let _ = scale;
        ensure_thread();
        *WALL.lock().unwrap_or_else(|e| e.into_inner()) = (wall || block).then_some(studio);
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = (studio, wall, scale, block);
}

/// Al cerrar la aplicacion el raton queda libre.
pub fn release() {
    #[cfg(windows)]
    crate::fingers::release();
    #[cfg(target_os = "linux")]
    {
        *WALL.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}
