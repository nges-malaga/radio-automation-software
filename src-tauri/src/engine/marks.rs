//! Marcas de sincronía: qué canción (y en qué segundo de su archivo) suena
//! en cada muestra que sale hacia los codificadores de emisión.
//!
//! La muestra se cuenta en el «tap» de emisión: el anillo que va del motor a
//! los encoders. La mesa anota cuántas muestras ha escrito en él y en qué
//! frame del motor; el hilo de control crea las marcas con esa cuenta, y la
//! emisión las convierte a «muestra N de esta conexión» al mandarlas.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// Frames escritos en el tap de emisión (desde que arrancó el motor) y frame
/// del motor al que corresponde esa cuenta (los dos tras el último bloque).
pub static TAP_WRITTEN: AtomicU64 = AtomicU64::new(0);
pub static TAP_AT_FRAME: AtomicU64 = AtomicU64::new(0);
/// Frame del tap con el que empieza el trozo que se está mandando ahora a
/// los encoders (lo pone el hilo que vacía el anillo).
pub static CHUNK_TAP: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    #[serde(skip)]
    pub seq: u64,
    /// Frame del tap de emisión (48 kHz)
    #[serde(skip)]
    pub tap: u64,
    /// Id de la pista en OmniCaster ("" = no suena ninguna canción: directo, pausa)
    pub id: String,
    pub title: String,
    pub artist: String,
    /// Segundo del archivo que suena en esa muestra
    pub pos: f64,
    /// Duración del archivo (s)
    pub duration: f64,
}

struct Log {
    next: u64,
    list: VecDeque<Mark>,
}

static LOG: Mutex<Log> = Mutex::new(Log { next: 1, list: VecDeque::new() });

/// Frame del tap que corresponde al frame `frame` del motor.
pub fn tap_for(frame: u64) -> u64 {
    let w = TAP_WRITTEN.load(Ordering::Relaxed);
    let at = TAP_AT_FRAME.load(Ordering::Relaxed);
    if frame >= at {
        w + (frame - at)
    } else {
        w.saturating_sub(at - frame)
    }
}

/// Motor nuevo: el tap empieza de cero.
pub fn reset() {
    TAP_WRITTEN.store(0, Ordering::SeqCst);
    TAP_AT_FRAME.store(0, Ordering::SeqCst);
    CHUNK_TAP.store(0, Ordering::SeqCst);
    LOG.lock().unwrap_or_else(|e| e.into_inner()).list.clear();
}

pub fn push(mut m: Mark) {
    let mut g = LOG.lock().unwrap_or_else(|e| e.into_inner());
    m.seq = g.next;
    g.next += 1;
    g.list.push_back(m);
    while g.list.len() > 64 {
        g.list.pop_front();
    }
}

/// Marcas posteriores a `after` (número de secuencia).
pub fn since(after: u64) -> Vec<Mark> {
    let g = LOG.lock().unwrap_or_else(|e| e.into_inner());
    g.list.iter().filter(|m| m.seq > after).cloned().collect()
}

/// Decide cuándo anotar: al cambiar de canción, al saltar dentro de ella y
/// cada pocos segundos (así el servidor nunca depende de una sola marca).
#[derive(Default)]
pub struct Marker {
    last_id: Option<String>,
    last_pos: f64,
    last_frame: u64,
}

impl Marker {
    pub fn tick(&mut self, frame: u64, rate: f64, now: Option<(String, String, String, f64, f64)>) {
        let (id, title, artist, pos, duration) = now.unwrap_or_default();
        let elapsed = frame.saturating_sub(self.last_frame) as f64 / rate;
        let expected = self.last_pos + if id.is_empty() { 0.0 } else { elapsed };
        let changed = self.last_id.as_deref() != Some(id.as_str());
        let jumped = !changed && (pos - expected).abs() > 0.25;
        if !(changed || jumped || elapsed >= 5.0) {
            return;
        }
        push(Mark { seq: 0, tap: tap_for(frame), id: id.clone(), title, artist, pos, duration });
        self.last_id = Some(id);
        self.last_pos = pos;
        self.last_frame = frame;
    }
}

/// Las pruebas que tocan el registro común van de una en una.
#[cfg(test)]
pub static TEST_LOCK: Mutex<()> = Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_on_change_jump_and_period() {
        let _g = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        TAP_WRITTEN.store(1000, Ordering::Relaxed);
        TAP_AT_FRAME.store(5000, Ordering::Relaxed);
        assert_eq!(tap_for(5480), 1480);
        let start = since(0).last().map(|m| m.seq).unwrap_or(0);
        let mut mk = Marker::default();
        let t = |s: f64| Some(("a".to_string(), "T".to_string(), "A".to_string(), s, 200.0));
        mk.tick(5000, 48000.0, t(10.0)); // nueva
        mk.tick(5000 + 48000, 48000.0, t(11.0)); // sigue igual: nada
        mk.tick(5000 + 96000, 48000.0, t(30.0)); // salto
        mk.tick(5000 + 96000 + 48000 * 6, 48000.0, t(36.0)); // periódica
        let got: Vec<Mark> = since(start).into_iter().filter(|m| m.id == "a").collect();
        assert_eq!(got.len(), 3);
        assert_eq!(got[0].tap, 1000);
        assert!((got[1].pos - 30.0).abs() < 1e-9);
    }
}
