//! NDI en la consola, sin plugins: una fuente NDI de la red como entrada de un
//! canal (`ndi:<fuente>`) y la salida de un canal o bus como fuente NDI
//! (`ndi:<nombre>`). Usa el NDI Runtime (ver crate::ndi).
//!
//! - Entrada: el audio llega por crate::ndi::audio_subscribe (s16le estéreo a
//!   48 kHz) y entra en la mesa como un retorno con colchón (`InsertReturn`),
//!   como las entradas de red: NDI no va al reloj de la tarjeta.
//! - Salida: la mesa deja el audio en un anillo (`SecSink`, como una tarjeta) y
//!   un hilo lo manda a NDI cada 10 ms.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rtrb::RingBuffer;

use super::io::{lock, sec_sink, InsertReturn, SharedRef, ENGINE_RATE};

pub const NDI_PREFIX: &str = "ndi:";

pub fn is_ndi(id: &str) -> bool {
    id.starts_with(NDI_PREFIX)
}

/// Nombre de la fuente o de la salida, sin el prefijo.
pub fn ndi_name(id: &str) -> &str {
    id.strip_prefix(NDI_PREFIX).unwrap_or(id).trim()
}

/// Entradas y salidas NDI abiertas (las lleva el hilo de E/S de la consola).
#[derive(Default)]
pub struct NdiIo {
    inputs: HashMap<String, Arc<AtomicBool>>,
    outputs: HashMap<String, Arc<AtomicBool>>,
    warned: HashMap<String, Instant>,
}

impl NdiIo {
    /// Abre lo que se pide y cierra lo que ya no.
    pub fn sync(&mut self, shared: &SharedRef, outputs: &[String], returns: &[String], report: &dyn Fn(String)) {
        let want_in: Vec<&String> = returns.iter().filter(|i| is_ndi(i)).collect();
        let want_out: Vec<&String> = outputs.iter().filter(|i| is_ndi(i)).collect();
        self.inputs.retain(|id, stop| {
            let keep = want_in.contains(&id) && !stop.load(Ordering::SeqCst);
            if !keep {
                stop.store(true, Ordering::SeqCst);
            }
            keep
        });
        self.outputs.retain(|id, stop| {
            let keep = want_out.contains(&id) && !stop.load(Ordering::SeqCst);
            if !keep {
                stop.store(true, Ordering::SeqCst);
                lock(shared).remove_sink(id);
            }
            keep
        });
        if (want_in.len() > self.inputs.len() || want_out.len() > self.outputs.len()) && crate::ndi::runtime().is_err() {
            if self.warned.get("runtime").map(|t| t.elapsed() > Duration::from_secs(60)).unwrap_or(true) {
                report("NDI: falta el NDI Runtime. Instálalo desde la consola (⚙ › Instalar NDI) o con NDI Tools.".into());
                self.warned.insert("runtime".into(), Instant::now());
            }
            return;
        }
        for id in want_in {
            if self.inputs.contains_key(id) {
                continue;
            }
            let stop = Arc::new(AtomicBool::new(false));
            let (id2, shared2, stop2) = (id.clone(), shared.clone(), stop.clone());
            if std::thread::Builder::new().name("miradio-ndi-in".into()).spawn(move || run_input(id2, shared2, stop2)).is_ok() {
                self.inputs.insert(id.clone(), stop);
            }
        }
        for id in want_out {
            if self.outputs.contains_key(id) {
                continue;
            }
            let name = ndi_name(id).to_string();
            if name.is_empty() {
                continue;
            }
            let sender = match crate::ndi::Sender::new(&name) {
                Ok(s) => s,
                Err(e) => {
                    report(format!("Salida NDI «{name}»: {e}"));
                    continue;
                }
            };
            let (prod, mut cons) = RingBuffer::<f32>::new(ENGINE_RATE as usize * 2);
            lock(shared).add_sink(sec_sink(id.clone(), prod));
            let stop = Arc::new(AtomicBool::new(false));
            let stop2 = stop.clone();
            let ok = std::thread::Builder::new()
                .name("miradio-ndi-out".into())
                .spawn(move || {
                    let mut inter: Vec<f32> = Vec::with_capacity(ENGINE_RATE as usize);
                    let mut planar: Vec<f32> = Vec::new();
                    while !stop2.load(Ordering::SeqCst) {
                        std::thread::sleep(Duration::from_millis(10));
                        let n = cons.slots() & !1;
                        if n == 0 {
                            continue;
                        }
                        inter.clear();
                        if let Ok(chunk) = cons.read_chunk(n) {
                            let (a, b) = chunk.as_slices();
                            inter.extend_from_slice(a);
                            inter.extend_from_slice(b);
                            chunk.commit_all();
                        }
                        sender.audio_f32_stereo(&inter, &mut planar);
                    }
                })
                .is_ok();
            if ok {
                self.outputs.insert(id.clone(), stop);
            } else {
                lock(shared).remove_sink(id);
            }
        }
    }

    pub fn stop_all(&mut self, shared: &SharedRef) {
        for (_, s) in self.inputs.drain() {
            s.store(true, Ordering::SeqCst);
        }
        for (id, s) in self.outputs.drain() {
            s.store(true, Ordering::SeqCst);
            lock(shared).remove_sink(&id);
        }
    }
}

/// Recibe una fuente NDI y la mete en la mesa. Si se corta, el canal queda en
/// silencio y se vuelve a conectar sola.
fn run_input(id: String, shared: SharedRef, stop: Arc<AtomicBool>) {
    let source = ndi_name(&id).to_string();
    let remove = |shared: &SharedRef| lock(shared).returns.retain(|r| r.device != id);
    while !stop.load(Ordering::SeqCst) {
        let rx = match crate::ndi::audio_subscribe(&source) {
            Ok(rx) => rx,
            Err(_) => {
                std::thread::sleep(Duration::from_secs(2));
                continue;
            }
        };
        let mut prod = None;
        let mut silent_since = Instant::now();
        loop {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(pcm) => {
                    silent_since = Instant::now();
                    if prod.is_none() {
                        let (p, c) = RingBuffer::<f32>::new(ENGINE_RATE as usize * 2 * 3);
                        let mut g = lock(&shared);
                        g.returns.retain(|r| r.device != id);
                        g.returns.push(InsertReturn::with_cushion(id.clone(), c, ENGINE_RATE, 0.12));
                        drop(g);
                        prod = Some(p);
                    }
                    if let Some(p) = prod.as_mut() {
                        let n = pcm.len() / 2;
                        if p.slots() >= n {
                            for k in 0..n {
                                let _ = p.push(i16::from_le_bytes([pcm[k * 2], pcm[k * 2 + 1]]) as f32 / 32768.0);
                            }
                        }
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    // Sin audio 3 s: se suelta y se vuelve a pedir la fuente.
                    if silent_since.elapsed() > Duration::from_secs(3) {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        remove(&shared);
        if !stop.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(500));
        }
    }
    remove(&shared);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert!(is_ndi("ndi:ESTUDIO (Vmix)"));
        assert_eq!(ndi_name("ndi: NGRadio Audio "), "NGRadio Audio");
        assert!(!is_ndi("Altavoces (Realtek)"));
    }
}
