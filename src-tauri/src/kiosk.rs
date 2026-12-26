//! Quiosco Linux: un solo OmniCaster a la vez, sin molestar al que está abierto.
//!
//! El quiosco tiene un bucle (`miradio-quiosco`) que vuelve a abrir OmniCaster
//! cuando se cierra. Al actualizar o reiniciar desde la app, esta se relanza
//! sola y el bucle abría otra más cada 2 s: cada intento veía que ya había una
//! y traía el panel principal al frente, robando el foco a Ajustes.
//!
//! Ahora el que llega segundo espera, sin gastar nada, a que se cierre el
//! primero. Entonces termina, y el bucle abre uno nuevo (con el programa ya
//! actualizado, no con la versión con la que se quedó esperando).

use std::fs::File;
use std::path::Path;
use std::sync::OnceLock;

/// Abierto mientras viva el proceso: al terminar, el sistema suelta el bloqueo.
static LOCK: OnceLock<File> = OnceLock::new();

#[derive(Debug, PartialEq)]
pub enum Turn {
    /// No había otro: adelante.
    First,
    /// Había otro y ya se ha cerrado.
    Waited,
}

fn take(path: &Path) -> std::io::Result<(Turn, File)> {
    let f = File::options().create(true).truncate(false).write(true).open(path)?;
    match f.try_lock() {
        Ok(()) => Ok((Turn::First, f)),
        Err(std::fs::TryLockError::WouldBlock) => {
            f.lock()?;
            Ok((Turn::Waited, f))
        }
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

/// ¿Está en marcha el bucle que vuelve a abrir OmniCaster?
fn loop_running() -> bool {
    let Ok(rd) = std::fs::read_dir("/proc") else { return false };
    rd.flatten().any(|e| {
        std::fs::read(e.path().join("cmdline"))
            .map(|c| c.split(|b| *b == 0).any(|a| a.ends_with(b"/miradio-quiosco")))
            .unwrap_or(false)
    })
}

/// Lo primero al arrancar, solo en el quiosco.
pub fn wait_turn() {
    if !crate::winstate::is_kiosk() {
        return;
    }
    let dir = std::env::var_os("XDG_RUNTIME_DIR").map(std::path::PathBuf::from).filter(|d| d.is_dir()).unwrap_or_else(std::env::temp_dir);
    // Si no se puede bloquear, se sigue como siempre.
    let Ok((turn, f)) = take(&dir.join("omnicaster.lock")) else { return };
    if turn == Turn::Waited && loop_running() {
        drop(f);
        std::process::exit(0);
    }
    let _ = LOCK.set(f);
}

/// Cómo dibuja la interfaz. Por defecto WebKitGTK recompone la ventana entera
/// con cada cambio, y los medidores cambian 25 veces por segundo: sin una
/// gráfica que lo acelere, eso era casi todo el procesador que gastaba la
/// interfaz. Sin composición repinta solo el trozo que cambia.
///
/// Se decide al arrancar y para todas las ventanas: cambiarlo en una ya creada
/// deja la rueda del ratón sin mover las listas. Con vídeo en uso se queda el
/// modo de siempre (en el vídeo sí cambia la ventana entera en cada imagen).
/// `OMNICASTER_DIBUJO=completo` o `ligero` lo fuerza.
pub fn choose_drawing() {
    const VAR: &str = "WEBKIT_DISABLE_COMPOSITING_MODE";
    if std::env::var_os(VAR).is_some() {
        return;
    }
    let light = match std::env::var("OMNICASTER_DIBUJO").as_deref() {
        Ok("completo") => false,
        Ok("ligero") => true,
        _ => {
            let base = std::env::var_os("XDG_DATA_HOME")
                .map(std::path::PathBuf::from)
                .or_else(|| std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".local/share")));
            let settings = base
                .and_then(|b| std::fs::read(b.join("com.miradio.app/settings.json")).ok())
                .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
                .unwrap_or_default();
            !uses_video(&settings)
        }
    };
    if light {
        std::env::set_var(VAR, "1");
    }
}

/// ¿Hay alguna ventana de vídeo que se vaya a abrir?
fn uses_video(s: &serde_json::Value) -> bool {
    let on = |v: &serde_json::Value| v.as_bool().unwrap_or(false);
    on(&s["videoScreen"]["enabled"])
        || (on(&s["video"]["enabled"]) && s["video"]["outputs"].as_array().is_some_and(|o| o.iter().any(|x| on(&x["enabled"]))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn dibujo_segun_el_video() {
        use serde_json::json;
        assert!(!uses_video(&serde_json::Value::Null));
        assert!(!uses_video(&json!({"videoScreen": {"enabled": false}, "video": {"enabled": true, "outputs": []}})));
        assert!(!uses_video(&json!({"video": {"enabled": false, "outputs": [{"enabled": true}]}})));
        assert!(uses_video(&json!({"video": {"enabled": true, "outputs": [{"enabled": true}]}})));
        assert!(uses_video(&json!({"videoScreen": {"enabled": true}})));
    }

    #[test]
    fn el_segundo_espera_al_primero() {
        let p = std::env::temp_dir().join(format!("oc-lock-{}", std::process::id()));
        let (t, first) = take(&p).unwrap();
        assert_eq!(t, Turn::First);
        let p2 = p.clone();
        let start = Instant::now();
        let h = std::thread::spawn(move || take(&p2).unwrap().0);
        std::thread::sleep(Duration::from_millis(400));
        assert!(!h.is_finished());
        drop(first);
        assert_eq!(h.join().unwrap(), Turn::Waited);
        assert!(start.elapsed() >= Duration::from_millis(400));
        let _ = std::fs::remove_file(p);
    }
}
