//! Escuchas PFL de los mandos: el audio de cada una sale por la red al
//! dispositivo que la pidió (la del estudio va a su tarjeta, en `graph`).
//! El hilo de audio solo prueba el candado: si está ocupado, ese bloque se
//! salta (es una escucha, no el aire).

use std::sync::Mutex;

use rtrb::{Consumer, Producer, RingBuffer};

use super::graph::{Pfl, PFL_STUDIO};

static SINKS: Mutex<Vec<(String, Producer<f32>)>> = Mutex::new(Vec::new());

/// Un mando empieza a escuchar: anillo de ~2 s.
pub fn register(id: &str) -> Consumer<f32> {
    let (p, c) = RingBuffer::<f32>::new(48_000 * 2 * 2);
    let mut g = SINKS.lock().unwrap_or_else(|e| e.into_inner());
    g.retain(|(i, _)| i != id);
    g.push((id.to_string(), p));
    c
}

pub fn unregister(id: &str) {
    SINKS.lock().unwrap_or_else(|e| e.into_inner()).retain(|(i, _)| i != id);
}

/// Hilo de audio: reparte el bloque de cada escucha a quien la oye.
pub fn feed(pfl: &[Pfl], samples: usize) {
    if pfl.is_empty() {
        return;
    }
    let Ok(mut g) = SINKS.try_lock() else { return };
    for p in pfl.iter().filter(|p| p.id != PFL_STUDIO) {
        if let Some((_, prod)) = g.iter_mut().find(|(i, _)| *i == p.id) {
            let data = &p.buf[..samples.min(p.buf.len())];
            if prod.slots() >= data.len() {
                for &x in data {
                    let _ = prod.push(x);
                }
            }
        }
    }
}
