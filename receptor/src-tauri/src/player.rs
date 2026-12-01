//! Salida por la tarjeta de sonido: un anillo de audio estéreo (f32) que
//! llenan FFmpeg (señal SRT o respaldo) y vacía la tarjeta.
//!
//! El reloj de la tarjeta y el del estudio nunca son idénticos: para que el
//! colchón no crezca ni se vacíe con las horas, cada cierto número de muestras
//! se salta o se repite una (imperceptible) según esté por encima o por debajo
//! del objetivo.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};
use rtrb::{Consumer, Producer, RingBuffer};

/// Lo que se comparte con la tarjeta y con la interfaz.
#[derive(Default)]
pub struct Meters {
    /// Pico de cada lado desde la última lectura (bits de f32)
    peak_l: AtomicU32,
    peak_r: AtomicU32,
    /// Colchón en ms
    pub buffer_ms: AtomicU32,
    /// Cortes por falta de audio
    pub underruns: AtomicU32,
    /// Ganancia lineal (bits de f32)
    gain: AtomicU32,
    pub failed: AtomicBool,
}

impl Meters {
    pub fn set_gain_db(&self, db: f32) {
        let g = 10f32.powf(db.clamp(-24.0, 6.0) / 20.0);
        self.gain.store(g.to_bits(), Ordering::Relaxed);
    }
    fn gain(&self) -> f32 {
        f32::from_bits(self.gain.load(Ordering::Relaxed))
    }
    /// Picos desde la última llamada (0..1+).
    pub fn take_peaks(&self) -> (f32, f32) {
        (f32::from_bits(self.peak_l.swap(0, Ordering::Relaxed)), f32::from_bits(self.peak_r.swap(0, Ordering::Relaxed)))
    }
    fn peak(&self, l: f32, r: f32) {
        // Los f32 positivos ordenan igual que sus bits: fetch_max sirve.
        self.peak_l.fetch_max(l.abs().to_bits(), Ordering::Relaxed);
        self.peak_r.fetch_max(r.abs().to_bits(), Ordering::Relaxed);
    }
}

/// Productor compartido: los dos lectores (SRT y respaldo) escriben por turnos.
pub type Feed = Arc<Mutex<Producer<f32>>>;

pub struct Player {
    _stream: cpal::Stream,
    pub rate: u32,
    pub feed: Feed,
    pub meters: Arc<Meters>,
    pub device_name: String,
}

/// Tarjetas de salida disponibles.
pub fn devices() -> Vec<String> {
    let host = cpal::default_host();
    let mut out: Vec<String> = host
        .output_devices()
        .map(|it| it.filter_map(|d| d.name().ok()).collect())
        .unwrap_or_default();
    out.sort();
    out.dedup();
    out
}

/// Colchón objetivo (s) y máximo antes de tirar audio.
const TARGET_SECS: f32 = 0.25;
const MAX_SECS: f32 = 2.0;
/// Cada cuántas muestras se puede corregir una.
const DRIFT_EVERY: u32 = 500;

/// Estado del callback (va dentro de la tarjeta).
pub struct Drain {
    cons: Consumer<f32>,
    meters: Arc<Meters>,
    rate: u32,
    primed: bool,
    count: u32,
    last: (f32, f32),
}

impl Drain {
    pub fn new(cons: Consumer<f32>, meters: Arc<Meters>, rate: u32) -> Self {
        Self { cons, meters, rate, primed: false, count: 0, last: (0.0, 0.0) }
    }

    /// Siguiente par estéreo (con la corrección de deriva y la ganancia).
    pub fn next(&mut self) -> (f32, f32) {
        let fill = self.cons.slots() / 2;
        let target = (self.rate as f32 * TARGET_SECS) as usize;
        if !self.primed {
            if fill < target {
                return (0.0, 0.0);
            }
            self.primed = true;
        }
        if fill > (self.rate as f32 * MAX_SECS) as usize {
            // Se quedó atrás (cambio de fuente, tarjeta parada): vuelta al objetivo.
            for _ in 0..(fill - target) * 2 {
                let _ = self.cons.pop();
            }
        }
        self.count = self.count.wrapping_add(1);
        let correct = self.count % DRIFT_EVERY == 0;
        if correct && fill < target / 2 {
            // Va escaso: se repite la anterior sin gastar del anillo.
            return self.out(self.last);
        }
        if correct && fill > target * 3 / 2 {
            let _ = self.cons.pop();
            let _ = self.cons.pop();
        }
        match (self.cons.pop(), self.cons.pop()) {
            (Ok(l), Ok(r)) => {
                self.last = (l, r);
                self.out((l, r))
            }
            _ => {
                self.primed = false;
                self.meters.underruns.fetch_add(1, Ordering::Relaxed);
                (0.0, 0.0)
            }
        }
    }

    fn out(&self, (l, r): (f32, f32)) -> (f32, f32) {
        let g = self.meters.gain();
        let (l, r) = (l * g, r * g);
        self.meters.peak(l, r);
        (l, r)
    }

    fn note_fill(&self) {
        let ms = (self.cons.slots() / 2) as u64 * 1000 / self.rate.max(1) as u64;
        self.meters.buffer_ms.store(ms as u32, Ordering::Relaxed);
    }
}

pub fn start(device: &str, gain_db: f32) -> Result<Player, String> {
    let host = cpal::default_host();
    let dev = if device.trim().is_empty() {
        host.default_output_device()
    } else {
        host.output_devices().ok().and_then(|mut it| it.find(|d| d.name().map(|n| n == device).unwrap_or(false)))
    }
    .ok_or_else(|| {
        if device.is_empty() {
            "No hay tarjeta de sonido de salida".to_string()
        } else {
            format!("La tarjeta «{device}» no está conectada")
        }
    })?;
    let name = dev.name().unwrap_or_default();
    let supported = dev.default_output_config().map_err(|e| format!("La tarjeta no da su formato: {e}"))?;
    let rate = supported.sample_rate().0;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let (prod, cons) = RingBuffer::<f32>::new(rate as usize * 2 * 6);
    let meters = Arc::new(Meters::default());
    meters.set_gain_db(gain_db);
    let drain = Drain::new(cons, meters.clone(), rate);
    let stream = match format {
        SampleFormat::F32 => build::<f32>(&dev, &config, drain, meters.clone()),
        SampleFormat::I16 => build::<i16>(&dev, &config, drain, meters.clone()),
        SampleFormat::I32 => build::<i32>(&dev, &config, drain, meters.clone()),
        SampleFormat::U16 => build::<u16>(&dev, &config, drain, meters.clone()),
        other => return Err(format!("Formato de salida no soportado: {other}")),
    }?;
    stream.play().map_err(|e| format!("No se pudo arrancar la tarjeta: {e}"))?;
    Ok(Player { _stream: stream, rate, feed: Arc::new(Mutex::new(prod)), meters, device_name: name })
}

fn build<T>(dev: &cpal::Device, config: &cpal::StreamConfig, mut drain: Drain, meters: Arc<Meters>) -> Result<cpal::Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = config.channels.max(1) as usize;
    dev.build_output_stream::<T, _, _>(
        config,
        move |data: &mut [T], _| {
            for frame in data.chunks_exact_mut(channels) {
                let (l, r) = drain.next();
                if channels == 1 {
                    frame[0] = T::from_sample(((l + r) * 0.5).clamp(-1.0, 1.0));
                } else {
                    frame[0] = T::from_sample(l.clamp(-1.0, 1.0));
                    frame[1] = T::from_sample(r.clamp(-1.0, 1.0));
                    for x in frame.iter_mut().skip(2) {
                        *x = T::from_sample(0.0f32);
                    }
                }
            }
            drain.note_fill();
        },
        move |_e| meters.failed.store(true, Ordering::SeqCst),
        None,
    )
    .map_err(|e| format!("No se pudo abrir la tarjeta: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fill(p: &mut Producer<f32>, frames: usize, v: f32) {
        for _ in 0..frames {
            let _ = p.push(v);
            let _ = p.push(-v);
        }
    }

    #[test]
    fn waits_for_cushion_then_plays() {
        let (mut p, c) = RingBuffer::<f32>::new(48_000 * 2 * 6);
        let m = Arc::new(Meters::default());
        m.set_gain_db(0.0);
        let mut d = Drain::new(c, m.clone(), 48_000);
        fill(&mut p, 1000, 0.5);
        assert_eq!(d.next(), (0.0, 0.0)); // aún sin colchón
        fill(&mut p, 12_000, 0.5);
        assert_eq!(d.next(), (0.5, -0.5));
        let (l, r) = m.take_peaks();
        assert!((l - 0.5).abs() < 1e-6 && (r - 0.5).abs() < 1e-6);
    }

    #[test]
    fn drift_keeps_cushion_near_target() {
        // La fuente va un 0,1 % más rápida que la tarjeta durante 10 minutos.
        let rate = 48_000u32;
        let (mut p, c) = RingBuffer::<f32>::new(rate as usize * 2 * 6);
        let m = Arc::new(Meters::default());
        m.set_gain_db(0.0);
        let mut d = Drain::new(c, m.clone(), rate);
        let mut acc = 0.0f64;
        for _ in 0..(600 * 100) {
            // bloques de 10 ms
            acc += rate as f64 / 100.0 * 1.001;
            let n = acc as usize;
            acc -= n as f64;
            fill(&mut p, n, 0.1);
            for _ in 0..(rate / 100) {
                d.next();
            }
        }
        let fill_s = (d.cons.slots() / 2) as f32 / rate as f32;
        assert!(fill_s < 0.5, "el colchón creció a {fill_s} s");
        assert_eq!(m.underruns.load(Ordering::Relaxed), 0);
    }
}
