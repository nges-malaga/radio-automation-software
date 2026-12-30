//! Tarjetas de sonido (cpal: WASAPI en Windows, y ASIO si se elige un driver).
//!
//! Con ASIO, el driver elegido pasa a ser la salida «Predeterminada» (el
//! reloj del motor) y sus entradas van al mismo reloj, así que no necesitan
//! colchón: la latencia queda en el búfer del driver.
//!
//! La salida predeterminada es el reloj del motor: su callback mezcla y
//! reparte. Las demas tarjetas reciben su parte por anillos sin bloqueo y la
//! remuestrean con un lazo de deriva (cada tarjeta tiene su propio reloj).
//! La salida Streaming va por otro anillo a un hilo que alimenta FFmpeg.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};
use rtrb::{Consumer, Producer, RingBuffer};

use super::core::Core;
use super::graph::{InsertFeed, DEFAULT_DEVICE, STREAM_DEVICE};
use super::resamp::{Drift, Stretch};

/// Frecuencia interna del motor (y del streaming).
pub const ENGINE_RATE: u32 = 48000;

/// Reloj común del motor (ms desde que arrancó el proceso) y última vez que
/// la tarjeta pidió audio: sirve para saber si un parón viene de la tarjeta.
static EPOCH: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
pub static LAST_RENDER_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn clock_ms() -> u64 {
    EPOCH.get_or_init(Instant::now).elapsed().as_millis() as u64
}
/// Capacidad de los anillos: 1 s de estereo.
const RING_SAMPLES: usize = ENGINE_RATE as usize * 2;

pub struct SecSink {
    pub device: String,
    prod: Producer<f32>,
}

/// Audio que entra por un anillo con otro reloj (retorno de un insert):
/// remuestreo a la frecuencia del motor y colchon para absorber la deriva
/// entre relojes.
pub struct InsertReturn {
    pub device: String,
    cons: Consumer<f32>,
    stretch: Stretch,
    drift: Drift,
    buf: Vec<f32>,
    dev_rate: u32,
    /// Colchon minimo (s)
    min_secs: f64,
    /// Colchon de partida, al que vuelve cuando se estabiliza (s)
    base_secs: f64,
    /// Bloques seguidos sin quedarse sin datos (para volver a encoger el colchon)
    calm: u32,
    primed: bool,
    active: bool,
}

impl InsertReturn {
    pub fn new(device: String, cons: Consumer<f32>, dev_rate: u32) -> Self {
        Self::with_cushion(device, cons, dev_rate, cushion_secs())
    }

    /// Con otro colchón de partida (entradas ASIO: mismo reloj que la salida).
    pub(crate) fn with_cushion(device: String, cons: Consumer<f32>, dev_rate: u32, secs: f64) -> Self {
        Self {
            device,
            cons,
            stretch: Stretch::new(),
            drift: Drift::default(),
            buf: vec![0.0; 4096 * 2],
            dev_rate,
            min_secs: secs,
            base_secs: secs,
            calm: 0,
            primed: false,
            active: false,
        }
    }

    /// Genera `n` frames a la frecuencia del motor. Si aun no hay colchon o
    /// el anillo se queda sin datos, el insert queda inactivo y el grafo usa
    /// el seco (no enmudece el canal).
    fn produce(&mut self, n: usize) {
        let base = self.dev_rate.max(1) as f64 / ENGINE_RATE as f64;
        let target = (n as f64 * base * block_mult()).max(self.dev_rate.max(1) as f64 * self.min_secs);
        let mut fill = self.cons.slots() as f64 / 2.0 + self.stretch.pending();
        if fill > target * trim_mult() {
            let drop = ((fill - target) as usize) * 2;
            for _ in 0..drop.min(self.cons.slots()) {
                let _ = self.cons.pop();
            }
            fill = self.cons.slots() as f64 / 2.0 + self.stretch.pending();
        }
        if !self.primed {
            if fill < target {
                self.active = false;
                return;
            }
            self.primed = true;
        }
        let ratio = self.drift.ratio(base, fill, target);
        let need = n * 2;
        if self.buf.len() < need {
            self.buf.resize(need, 0.0);
        }
        let InsertReturn { cons, stretch, buf, .. } = self;
        let mut starved = false;
        stretch.process(
            n,
            ratio,
            |b, want| {
                for _ in 0..want {
                    match (cons.pop(), cons.pop()) {
                        (Ok(l), Ok(r)) => {
                            b.push(l);
                            b.push(r);
                        }
                        _ => {
                            starved = true;
                            b.push(0.0);
                            b.push(0.0);
                        }
                    }
                }
            },
            |k, l, r| {
                buf[k * 2] = l;
                buf[k * 2 + 1] = r;
            },
        );
        self.active = !starved;
        if starved {
            self.primed = false;
            self.calm = 0;
            // Llega a trozos mas grandes que el colchon: se agranda (hasta un tope).
            self.min_secs = (self.min_secs * 1.5).min(cushion_cap());
        } else {
            // 20 s sin cortes: se vuelve a encoger hacia el minimo (no se queda
            // grande para siempre por un tropiezo puntual).
            self.calm += n as u32;
            if self.calm > ENGINE_RATE * 20 {
                self.calm = 0;
                self.min_secs = (self.min_secs / 1.5).max(self.base_secs);
            }
        }
    }
}

/// Lo que protege el candado del motor.
pub struct Shared {
    pub core: Core,
    sinks: Vec<SecSink>,
    stream_tap: Option<Producer<f32>>,
    /// Retorno para los oyentes de las llamadas (lo lee el WebView)
    pub ret_tap: Option<Producer<f32>>,
    /// Salidas de envio de los inserts
    insert_sinks: Vec<SecSink>,
    /// Retornos de los inserts (entradas del equipo)
    pub(crate) returns: Vec<InsertReturn>,
    /// Audio que manda el WebView (preescucha y llamadas), con su reloj
    pub apps: Vec<InsertReturn>,
    /// Otras salidas de la tarjeta reloj (pares 3-4... de un driver ASIO)
    master_extra: Vec<String>,
}

impl Shared {
    /// Salida que no es una tarjeta (NDI): recibe su audio como una tarjeta más.
    pub(crate) fn add_sink(&mut self, sink: SecSink) {
        self.sinks.retain(|s| s.device != sink.device);
        self.sinks.push(sink);
    }
    pub(crate) fn remove_sink(&mut self, device: &str) {
        self.sinks.retain(|s| s.device != device);
    }
}

pub(crate) fn sec_sink(device: String, prod: Producer<f32>) -> SecSink {
    SecSink { device, prod }
}

pub type SharedRef = Arc<Mutex<Shared>>;

pub fn new_shared() -> SharedRef {
    Arc::new(Mutex::new(Shared { core: Core::new(ENGINE_RATE), sinks: Vec::new(), stream_tap: None, ret_tap: None, insert_sinks: Vec::new(), returns: Vec::new(), apps: Vec::new(), master_extra: Vec::new() }))
}

/// Candado que sobrevive a un panico en otro hilo (la radio no se para).
pub fn lock(shared: &SharedRef) -> MutexGuard<'_, Shared> {
    shared.lock().unwrap_or_else(|e| e.into_inner())
}

fn push_all(prod: &mut Producer<f32>, data: &[f32]) -> bool {
    if prod.slots() < data.len() {
        return false; // nadie consume (tarjeta parada): se descarta
    }
    for &x in data {
        let _ = prod.push(x);
    }
    true
}

/// Entrada de red (otro estudio por SRT o una URL) o NDI: no es una tarjeta.
pub fn is_net(id: &str) -> bool {
    id.starts_with(NET_PREFIX) || super::ndiio::is_ndi(id)
}

pub const NET_PREFIX: &str = "net:";

/// Un id de dispositivo es el nombre de la tarjeta o `nombre#N`, donde N es el
/// par de canales (1 = canales 1-2, 2 = 3-4...). Sin sufijo es el par 1.
pub fn split_pair(id: &str) -> (&str, usize) {
    if let Some((name, n)) = id.rsplit_once('#') {
        if let Ok(n) = n.parse::<usize>() {
            if n >= 1 && !name.is_empty() {
                return (name, n);
            }
        }
    }
    (id, 1)
}

/// Canales que ofrece una tarjeta.
fn max_channels(dev: &cpal::Device, output: bool) -> usize {
    let mut n = if output {
        dev.default_output_config().map(|c| c.channels() as usize).unwrap_or(2)
    } else {
        dev.default_input_config().map(|c| c.channels() as usize).unwrap_or(2)
    };
    // Salidas: solo los canales que Windows da de verdad (su formato). Una
    // tarjeta 5.1 configurada como estereo ya no ofrece pares que no pueden
    // sonar por separado. (VB-Matrix y similares dan 8 en su formato.)
    if output {
        return n;
    }
    if let Ok(cfgs) = dev.supported_input_configs() {
        for c in cfgs {
            n = n.max(c.channels() as usize);
        }
    }
    n
}

fn list_devices(output: bool) -> Vec<String> {
    let host = cpal::default_host();
    let mut names: Vec<String> = Vec::new();
    let devs = if output { host.output_devices() } else { host.input_devices() };
    if let Ok(devs) = devs {
        for d in devs {
            let Ok(n) = d.name() else { continue };
            if names.contains(&n) {
                continue;
            }
            push_pairs(&mut names, &n, &d, output);
        }
    }
    if let Some(drv) = asio_driver() {
        if let Some(d) = asio_device(&drv) {
            push_pairs(&mut names, &format!("{ASIO_PREFIX}{drv}"), &d, output);
        }
    }
    names
}

/// Una tarjeta y, si es multicanal (p. ej. VB-Matrix VAIO, 8 canales), cada
/// par de canales como una salida/entrada más.
fn push_pairs(names: &mut Vec<String>, n: &str, d: &cpal::Device, output: bool) {
    let pairs = (max_channels(d, output) / 2).clamp(1, 32);
    names.push(n.to_string());
    for k in 2..=pairs {
        names.push(format!("{n}#{k}"));
    }
}

// ------------------------------------------------------------ ASIO

/// Las tarjetas ASIO se nombran «ASIO: <driver>» (y sus pares, «#2»...).
pub const ASIO_PREFIX: &str = "ASIO: ";

static ASIO_DRIVER: Mutex<String> = Mutex::new(String::new());

/// Driver ASIO elegido en los ajustes ("" = solo WASAPI). Se lee al abrir.
pub fn set_asio_driver(name: &str) {
    *ASIO_DRIVER.lock().unwrap_or_else(|e| e.into_inner()) = name.trim().to_string();
}

fn asio_driver() -> Option<String> {
    let n = ASIO_DRIVER.lock().unwrap_or_else(|e| e.into_inner()).clone();
    (!n.is_empty()).then_some(n)
}

/// Drivers ASIO instalados (vacío fuera de Windows). Se leen del registro
/// sin cargarlos: cargar un driver ASIO descarga el que esté sonando.
pub fn list_asio_drivers() -> Vec<String> {
    #[cfg(windows)]
    {
        return asio_sys::Asio::new().driver_names();
    }
    #[allow(unreachable_code)]
    Vec::new()
}

/// El driver ASIO se carga UNA vez y se reutiliza para todo (listar, salida y
/// entrada). Cada `Host` ASIO nuevo vuelve a cargar el driver, y el SDK de
/// Steinberg descarga el que estaba sonando: se caía todo al tocar la consola.
/// Además entrada y salida tienen que salir del mismo `Device` para compartir
/// los búferes del driver.
#[cfg(windows)]
static ASIO_DEV: Mutex<Option<(String, cpal::Device)>> = Mutex::new(None);

#[cfg(windows)]
fn asio_device(name: &str) -> Option<cpal::Device> {
    let mut g = ASIO_DEV.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((n, d)) = g.as_ref() {
        if n == name {
            return Some(d.clone());
        }
    }
    *g = None;
    let host = cpal::host_from_id(cpal::HostId::Asio).ok()?;
    let dev = host.devices().ok()?.find(|d| d.name().map(|n| n == name).unwrap_or(false))?;
    *g = Some((name.to_string(), dev.clone()));
    Some(dev)
}

#[cfg(not(windows))]
fn asio_device(_name: &str) -> Option<cpal::Device> {
    None
}

/// Olvida el driver cargado (tras un fallo: se vuelve a cargar de cero
/// cuando se hayan cerrado sus conexiones).
fn asio_reset() {
    #[cfg(windows)]
    {
        *ASIO_DEV.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// Nombre (sin el par) de la tarjeta ASIO que hace de reloj, si la hay.
fn asio_master_name() -> Option<String> {
    asio_driver().map(|d| format!("{ASIO_PREFIX}{d}"))
}

/// Frecuencia a la que se abre una tarjeta: las ASIO, a 48 kHz si pueden
/// (la del motor: sin remuestrear); las demás, la suya.
fn pick_rate(dev: &cpal::Device, output: bool, asio: bool) -> u32 {
    let def = if output { dev.default_output_config() } else { dev.default_input_config() };
    let def = def.map(|c| c.sample_rate().0).unwrap_or(ENGINE_RATE);
    // Linux no tiene una frecuencia «del sistema»: cpal decía 44,1 kHz y todo se
    // remuestreaba. Se pide la del motor, igual que en las entradas.
    if !asio && !cfg!(target_os = "linux") {
        return def;
    }
    let ok = |r: cpal::SampleRate| r.0 >= ENGINE_RATE;
    let fits = if output {
        dev.supported_output_configs().map(|mut it| it.any(|c| ok(c.max_sample_rate()) && c.min_sample_rate().0 <= ENGINE_RATE)).unwrap_or(false)
    } else {
        dev.supported_input_configs().map(|mut it| it.any(|c| ok(c.max_sample_rate()) && c.min_sample_rate().0 <= ENGINE_RATE)).unwrap_or(false)
    };
    if fits { ENGINE_RATE } else { def }
}

/// Búfer del driver ASIO (muestras): 128 en baja latencia o el margen
/// elegido; dentro de lo que admite el driver. Entrada y salida usan el mismo.
fn asio_frames(range: &cpal::SupportedBufferSize, rate: u32) -> u32 {
    let _ = rate;
    let want = match BUFFER_MS.load(Ordering::Relaxed) {
        0 => 128,
        1..=20 => 256,
        21..=40 => 512,
        41..=80 => 1024,
        _ => 2048,
    };
    match range {
        cpal::SupportedBufferSize::Range { min, max } => want.clamp(*min, (*max).max(*min)),
        cpal::SupportedBufferSize::Unknown => want,
    }
}

/// Nombres de las tarjetas de salida disponibles (con sus pares de canales).
pub fn list_outputs() -> Vec<String> {
    #[allow(unused_mut)]
    let mut list = list_devices(true);
    // cpal no ve las tarjetas que ya están sonando: se añaden.
    #[cfg(target_os = "linux")]
    {
        for n in super::alsain::list_output_cards() {
            if !list.contains(&n) {
                list.push(n);
            }
        }
        if crate::winstate::is_kiosk() {
            list.retain(|n| !super::alsain::is_generic(parse_input(n).0));
        }
    }
    list
}

/// Tarjeta de salida y si es ASIO. Con un driver ASIO elegido, la
/// «Predeterminada» es ese driver.
fn find_output(id: &str) -> Option<(cpal::Device, bool)> {
    let host = cpal::default_host();
    let (id, _, _) = parse_input(id);
    if id == DEFAULT_DEVICE {
        if let Some(drv) = asio_driver() {
            if let Some(d) = asio_device(&drv) {
                return Some((d, true));
            }
        }
        return host.default_output_device().map(|d| (d, false));
    }
    if let Some(drv) = id.strip_prefix(ASIO_PREFIX) {
        return asio_device(drv).map(|d| (d, true));
    }
    host.output_devices().ok()?.find(|d| d.name().map(|n| n == id).unwrap_or(false)).map(|d| (d, false))
}

/// Nombres de las entradas disponibles (para el retorno de los inserts).
pub fn list_inputs() -> Vec<String> {
    #[cfg(target_os = "linux")]
    return super::alsain::list_inputs();
    #[cfg(not(target_os = "linux"))]
    list_devices(false)
}

/// Tarjeta a la que lleva una entrada (en el quiosco, «default» es una de verdad).
fn input_card(id: &str) -> String {
    let name = parse_input(id).0;
    #[cfg(target_os = "linux")]
    return super::alsain::canonical(name);
    #[cfg(not(target_os = "linux"))]
    name.to_string()
}

/// Lo que pasa en cada tarjeta de entrada: para saber si llega señal y por dónde.
#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputStatus {
    /// Tarjeta real
    pub card: String,
    pub open: bool,
    pub error: String,
    pub rate: u32,
    pub channels: usize,
    /// Pico de cada canal desde la última consulta (0..1)
    pub peaks: Vec<f32>,
}

static IN_STATUS: Mutex<Vec<InputStatus>> = Mutex::new(Vec::new());

fn with_status(card: &str, f: impl FnOnce(&mut InputStatus)) {
    let mut g = IN_STATUS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = g.iter_mut().find(|s| s.card == card) {
        f(s);
    } else {
        let mut s = InputStatus { card: card.to_string(), ..Default::default() };
        f(&mut s);
        g.push(s);
    }
}

/// Estado de la tarjeta de una entrada; pone a cero sus picos.
pub fn input_status(id: &str) -> InputStatus {
    let card = input_card(id);
    let mut out = InputStatus { card: card.clone(), ..Default::default() };
    with_status(&card, |s| {
        out = s.clone();
        s.peaks.iter_mut().for_each(|p| *p = 0.0);
    });
    out
}

/// Apunta los picos de un bloque (en el hilo de audio: nunca espera).
fn note_peaks(card: &str, frames: &[f32], channels: usize) {
    let Ok(mut g) = IN_STATUS.try_lock() else { return };
    let Some(s) = g.iter_mut().find(|s| s.card == card) else { return };
    if s.peaks.len() != channels {
        s.peaks.resize(channels, 0.0);
        s.channels = channels;
    }
    for f in frames.chunks_exact(channels) {
        for (p, v) in s.peaks.iter_mut().zip(f) {
            *p = p.max(v.abs());
        }
    }
}

/// Id de entrada -> (tarjeta, primer canal, mono). `nombre!K` es el canal K
/// solo; `nombre#P` o `nombre`, el par P.
pub fn parse_input(id: &str) -> (&str, usize, bool) {
    if let Some((name, k)) = id.rsplit_once('!') {
        if let Ok(k) = k.parse::<usize>() {
            if k >= 1 && !name.is_empty() {
                return (name, k - 1, true);
            }
        }
    }
    let (name, pair) = split_pair(id);
    (name, (pair - 1) * 2, false)
}

fn find_input(id: &str) -> Option<(cpal::Device, bool)> {
    let host = cpal::default_host();
    let (id, _, _) = parse_input(id);
    if id == DEFAULT_DEVICE {
        return host.default_input_device().map(|d| (d, false));
    }
    if let Some(drv) = id.strip_prefix(ASIO_PREFIX) {
        return asio_device(drv).map(|d| (d, true));
    }
    host.input_devices().ok()?.find(|d| d.name().map(|n| n == id).unwrap_or(false)).map(|d| (d, false))
}

/// Margen de las tarjetas (ms). Se lee al abrir cada tarjeta.
static BUFFER_MS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(40);

/// Margen de las tarjetas de sonido (de los ajustes). 0 = el mínimo de Windows.
pub fn set_buffer_ms(ms: u32) {
    BUFFER_MS.store(ms.min(200), Ordering::Relaxed);
}

/// Margen 0 = baja latencia: la tarjeta principal al minimo de Windows y los
/// colchones de las entradas y tarjetas secundarias lo justo.
fn low_latency() -> bool {
    BUFFER_MS.load(Ordering::Relaxed) == 0
}

/// Colchón mínimo de las tarjetas secundarias y retornos (s).
fn cushion_secs() -> f64 {
    if low_latency() {
        0.012
    } else {
        (BUFFER_MS.load(Ordering::Relaxed) as f64 * 1.5 / 1000.0).max(0.03)
    }
}

/// Bloques del motor que se guardan como colchón.
fn block_mult() -> f64 {
    if low_latency() { 1.5 } else { 3.0 }
}

/// A partir de cuántas veces el colchón se tira lo que sobra.
fn trim_mult() -> f64 {
    if low_latency() { 2.0 } else { 4.0 }
}

/// Lo más que crece el colchón de una entrada que se queda sin datos (s).
fn cushion_cap() -> f64 {
    if low_latency() { 0.06 } else { 0.3 }
}

/// Abre una salida; `fill(buf, channels)` rellena f32 entrelazado.
fn open_output<F>(device: &cpal::Device, asio: bool, fill: F, failed: Arc<AtomicBool>) -> Result<(cpal::Stream, u32, usize), String>
where
    F: FnMut(&mut [f32], usize) + Send + 'static,
{
    let supported = device
        .default_output_config()
        .map_err(|e| format!("La tarjeta no da su formato: {e}"))?;
    let rate = pick_rate(device, true, asio);
    let format = supported.sample_format();
    let range = supported.buffer_size().clone();
    let mut config: cpal::StreamConfig = supported.into();
    config.sample_rate = cpal::SampleRate(rate);
    let channels = config.channels.max(1) as usize;
    // Búfer de la tarjeta con margen: si el equipo va cargado y el audio se
    // retrasa un momento, la tarjeta sigue sonando con lo que tiene guardado
    // en vez de cortarse. Si la tarjeta no lo acepta, el de siempre.
    // 0 = baja latencia: se piden 10 ms y Windows da su mínimo.
    let ms = match BUFFER_MS.load(Ordering::Relaxed) {
        0 => 10,
        v => v,
    };
    config.buffer_size = cpal::BufferSize::Fixed(if asio { asio_frames(&range, rate) } else { (rate as u64 * ms as u64 / 1000) as u32 });
    // `fill` solo se puede usar una vez: se envuelve para el segundo intento.
    let fill = Arc::new(Mutex::new(fill));
    let make = |cfg: &cpal::StreamConfig| {
        let f = fill.clone();
        let cb = move |buf: &mut [f32], ch: usize| {
            if let Ok(mut g) = f.try_lock() {
                (g)(buf, ch)
            }
        };
        match format {
            SampleFormat::F32 => build::<f32, _>(device, cfg, cb, failed.clone()),
            SampleFormat::I16 => build::<i16, _>(device, cfg, cb, failed.clone()),
            SampleFormat::I32 => build::<i32, _>(device, cfg, cb, failed.clone()),
            SampleFormat::U16 => build::<u16, _>(device, cfg, cb, failed.clone()),
            other => Err(format!("Formato de tarjeta no soportado: {other}")),
        }
    };
    let stream = match make(&config) {
        Ok(s) => Ok(s),
        Err(_) => {
            config.buffer_size = cpal::BufferSize::Default;
            make(&config)
        }
    }?;
    stream.play().map_err(|e| format!("No se pudo arrancar la tarjeta: {e}"))?;
    Ok((stream, rate, channels))
}

fn build<T, F>(device: &cpal::Device, config: &cpal::StreamConfig, mut fill: F, failed: Arc<AtomicBool>) -> Result<cpal::Stream, String>
where
    T: SizedSample + FromSample<f32>,
    F: FnMut(&mut [f32], usize) + Send + 'static,
{
    let channels = config.channels.max(1) as usize;
    let mut scratch: Vec<f32> = vec![0.0; 16384];
    device
        .build_output_stream::<T, _, _>(
            config,
            move |data: &mut [T], _| {
                if scratch.len() < data.len() {
                    scratch.resize(data.len(), 0.0);
                }
                let s = &mut scratch[..data.len()];
                s.iter_mut().for_each(|x| *x = 0.0);
                fill(s, channels);
                for (d, v) in data.iter_mut().zip(s.iter()) {
                    *d = T::from_sample(v.clamp(-1.0, 1.0));
                }
            },
            move |_err| failed.store(true, Ordering::SeqCst),
            None,
        )
        .map_err(|e| format!("No se pudo abrir la tarjeta: {e}"))
}

/// Un canal (o par) que se saca de una conexión de entrada compartida.
struct InputTap {
    first: usize,
    mono: bool,
    prod: Producer<f32>,
}

/// Abre la tarjeta una vez y reparte cada bloque a todos sus canales: todos
/// reciben las mismas muestras en el mismo instante (mismo retardo).
/// Los canales se pueden cambiar sin cerrar la conexión (`taps` compartido):
/// con ASIO, reabrir una entrada con la salida en marcha tumba el driver.
fn open_input_taps(card: &str, taps: Arc<Mutex<Vec<InputTap>>>, failed: Arc<AtomicBool>, open: Opener) -> Result<(Box<dyn std::any::Any>, u32), String> {
    let name = card.to_string();
    let mut scratch: Vec<f32> = Vec::with_capacity(16384);
    // Un solo callback: extrae cada canal con la misma rutina que build_input.
    let push = move |frames: &[f32], channels: usize| {
        note_peaks(&name, frames, channels);
        // Si el hilo de tarjetas está cambiando los canales, se pierde un bloque.
        let Ok(mut taps) = taps.try_lock() else { return };
        for t in taps.iter_mut() {
            scratch.clear();
            split_frames(frames, channels, t.first, t.mono, &mut scratch);
            for &v in scratch.iter() {
                let _ = t.prod.push(v);
            }
        }
    };
    match open {
        Opener::Cpal(device, asio) => open_input_raw(&device, asio, push, failed).map(|(s, r)| (Box::new(s) as Box<dyn std::any::Any>, r)),
        #[cfg(target_os = "linux")]
        Opener::Alsa(src) => super::alsain::open(&src, low_latency(), push, failed).map(|(s, r)| (Box::new(s) as Box<dyn std::any::Any>, r)),
    }
}

/// Con qué se abre una entrada.
enum Opener {
    Cpal(cpal::Device, bool),
    #[cfg(target_os = "linux")]
    Alsa(super::alsain::Source),
}

fn opener(card: &str, id: &str) -> Option<Opener> {
    #[cfg(target_os = "linux")]
    if let Some(s) = super::alsain::find(card) {
        return Some(Opener::Alsa(s));
    }
    let _ = card;
    find_input(id).map(|(d, asio)| Opener::Cpal(d, asio))
}

/// Abre una entrada solo para escucharla y medir (no llega a la consola).
pub fn open_reference<P>(id: &str, push: P, failed: Arc<AtomicBool>) -> Result<(Box<dyn std::any::Any>, u32), String>
where
    P: FnMut(&[f32], usize) + Send + 'static,
{
    match opener(&input_card(id), id).ok_or("El micrófono de la webcam no aparece: mira que esté conectada")? {
        Opener::Cpal(device, asio) => open_input_raw(&device, asio, push, failed).map(|(s, r)| (Box::new(s) as Box<dyn std::any::Any>, r)),
        #[cfg(target_os = "linux")]
        Opener::Alsa(src) => super::alsain::open(&src, low_latency(), push, failed).map(|(s, r)| (Box::new(s) as Box<dyn std::any::Any>, r)),
    }
}

/// Una tarjeta de entrada abierta.
struct InCard {
    opened: Opened,
    ids: Vec<String>,
    taps: Arc<Mutex<Vec<InputTap>>>,
    rate: u32,
    /// Driver ASIO que hace de reloj (mismo reloj que la salida)
    same_clock: bool,
}

/// Anillos nuevos para `ids` y sus lectores para el motor.
fn make_taps(ids: &[String], rate: u32, same_clock: bool) -> (Vec<InputTap>, Vec<InsertReturn>) {
    let mut taps = Vec::with_capacity(ids.len());
    let mut rets = Vec::with_capacity(ids.len());
    for id in ids {
        let (prod, cons) = RingBuffer::<f32>::new((rate as usize).saturating_mul(2).max(8192));
        let (_, first, mono) = parse_input(id);
        taps.push(InputTap { first, mono, prod });
        // Entrada del mismo driver ASIO que la salida: mismo reloj, basta con
        // un colchón mínimo (lo justo para un bloque).
        rets.push(if same_clock { InsertReturn::with_cushion(id.clone(), cons, rate, 0.002) } else { InsertReturn::new(id.clone(), cons, rate) });
    }
    (taps, rets)
}

/// Saca de un bloque intercalado el par de canales desde `first` (o el canal
/// `first` solo, duplicado en L y R, si `mono`). Si la tarjeta tiene menos
/// canales, se usa el último. Par 1 (`first` 0), par 2 (2)...; mono K: K-1.
fn split_frames(data: &[f32], channels: usize, first: usize, mono: bool, out: &mut Vec<f32>) {
    let a = first.min(channels - 1);
    for f in data.chunks_exact(channels) {
        let l = f[a];
        if !mono && a + 1 < channels {
            out.push(l);
            out.push(f[a + 1]);
        } else {
            out.push(l);
            out.push(l);
        }
    }
}

/// Entrada en bruto: entrega cada bloque intercalado en f32 con su número de canales.
fn open_input_raw<P>(device: &cpal::Device, asio: bool, push: P, failed: Arc<AtomicBool>) -> Result<(cpal::Stream, u32), String>
where
    P: FnMut(&[f32], usize) + Send + 'static,
{
    let supported = device
        .default_input_config()
        .map_err(|e| format!("La entrada no da su formato: {e}"))?;
    let format = supported.sample_format();
    let range = supported.buffer_size().clone();
    let mut config: cpal::StreamConfig = supported.into();
    // ASIO: misma frecuencia y mismo búfer que la salida del driver.
    let rate = pick_rate(device, false, asio);
    config.sample_rate = cpal::SampleRate(rate);
    if asio {
        config.buffer_size = cpal::BufferSize::Fixed(asio_frames(&range, rate));
    }
    let stream = match format {
        SampleFormat::F32 => build_input_raw::<f32, P>(device, &config, push, failed),
        SampleFormat::I16 => build_input_raw::<i16, P>(device, &config, push, failed),
        SampleFormat::I32 => build_input_raw::<i32, P>(device, &config, push, failed),
        SampleFormat::U16 => build_input_raw::<u16, P>(device, &config, push, failed),
        SampleFormat::I24 => build_input_raw::<cpal::I24, P>(device, &config, push, failed),
        SampleFormat::F64 => build_input_raw::<f64, P>(device, &config, push, failed),
        other => return Err(format!("Formato de entrada no soportado: {other}")),
    }?;
    stream.play().map_err(|e| format!("No se pudo arrancar la entrada: {e}"))?;
    Ok((stream, rate))
}

fn build_input_raw<T, P>(device: &cpal::Device, config: &cpal::StreamConfig, mut push: P, failed: Arc<AtomicBool>) -> Result<cpal::Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
    P: FnMut(&[f32], usize) + Send + 'static,
{
    let channels = config.channels.max(1) as usize;
    let mut conv: Vec<f32> = Vec::with_capacity(16384);
    device
        .build_input_stream::<T, _, _>(
            config,
            move |data: &[T], _| {
                conv.clear();
                conv.extend(data.iter().map(|&x| f32::from_sample(x)));
                push(&conv, channels);
            },
            move |_err| failed.store(true, Ordering::SeqCst),
            None,
        )
        .map_err(|e| format!("No se pudo abrir la entrada: {e}"))
}

#[inline]
fn put(out: &mut [f32], channels: usize, k: usize, l: f32, r: f32) {
    put_at(out, channels, k, 0, l, r);
}

/// Escribe un par estereo a partir del canal `off` (0 = canales 1-2, 2 = 3-4...).
/// Si la tarjeta no llega a ese par, no se escribe nada.
#[inline]
fn put_at(out: &mut [f32], channels: usize, k: usize, off: usize, l: f32, r: f32) {
    put_sel(out, channels, k, off, false, l, r)
}

/// Como `put_at`; con `mono`, escribe solo el canal `off` (mezcla L+R).
#[inline]
fn put_sel(out: &mut [f32], channels: usize, k: usize, off: usize, mono: bool, l: f32, r: f32) {
    // Se suma: el bufer llega a cero y varias salidas pueden ir a la misma tarjeta.
    let base = k * channels;
    if mono {
        if off < channels {
            out[base + off] += 0.5 * (l + r);
        }
        return;
    }
    if channels == 1 {
        if off == 0 {
            out[base] += 0.5 * (l + r);
        }
    } else if off + 1 < channels {
        out[base + off] += l;
        out[base + off + 1] += r;
    }
}

/// Al salir del callback, anota cuánto ha tardado (media suave).
struct LoadGuard<'a> {
    started: Instant,
    budget: f64,
    load: &'a mut f64,
}

impl Drop for LoadGuard<'_> {
    fn drop(&mut self) {
        if self.budget > 0.0 {
            let now = self.started.elapsed().as_secs_f64() / self.budget;
            *self.load = *self.load * 0.95 + now * 0.05;
            AUDIO_LOAD.store((*self.load * 1000.0).min(100_000.0) as u32, Ordering::Relaxed);
        }
    }
}

fn scopeguard_load(started: Instant, budget: f64, load: &mut f64) -> LoadGuard<'_> {
    LoadGuard { started, budget, load }
}

/// Carga del motor de audio (milésimas del tiempo de cada bloque).
static AUDIO_LOAD: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// % del tiempo de cada bloque que tarda el motor en mezclarlo (100 = al límite:
/// por encima se oirían cortes).
pub fn audio_load() -> f32 {
    AUDIO_LOAD.load(Ordering::Relaxed) as f32 / 10.0
}

/// Callback de la tarjeta reloj: mezcla el motor y reparte.
/// Otra salida de la tarjeta reloj (un par de un driver ASIO): mismo
/// remuestreo que la principal, en paralelo.
struct ExtraOut {
    id: String,
    off: usize,
    mono: bool,
    stretch: Stretch,
    pending: Vec<f32>,
}

fn master_fill(shared: SharedRef, dev_rate: u32) -> impl FnMut(&mut [f32], usize) + Send + 'static {
    let mut stretch = Stretch::new();
    let ratio = ENGINE_RATE as f64 / dev_rate.max(1) as f64;
    let mut load = 0.0f64;
    let mut extra: Vec<ExtraOut> = Vec::new();
    move |out: &mut [f32], channels: usize| {
        let started = Instant::now();
        LAST_RENDER_MS.store(clock_ms(), std::sync::atomic::Ordering::Relaxed);
        let frames = out.len() / channels;
        let budget = frames as f64 / dev_rate.max(1) as f64;
        let _measure = scopeguard_load(started, budget, &mut load);
        let mut g = lock(&shared);
        let Shared { core, sinks, stream_tap, ret_tap, insert_sinks, returns, apps, master_extra } = &mut *g;
        if extra.len() != master_extra.len() || extra.iter().zip(master_extra.iter()).any(|(e, id)| e.id != *id) {
            extra = master_extra
                .iter()
                .map(|id| {
                    let (_, off, mono) = parse_input(id);
                    ExtraOut { id: id.clone(), off, mono, stretch: Stretch::new(), pending: Vec::new() }
                })
                .collect();
        }
        let mut tap_pushed = 0u64;
        stretch.process(
            frames,
            ratio,
            |buf, n| {
                // Retornos de los inserts: cada uno se remuestrea al motor.
                for r in returns.iter_mut() {
                    r.produce(n);
                }
                for a in apps.iter_mut() {
                    a.produce(n);
                }
                let app_feeds: Vec<InsertFeed> = ["app:preview", "app:call"]
                    .iter()
                    .map(|k| match apps.iter().find(|a| a.device == *k && a.active) {
                        Some(a) => InsertFeed { data: &a.buf[..n * 2], active: true },
                        None => InsertFeed { data: &[], active: false },
                    })
                    .collect();
                let feeds: Vec<InsertFeed> = core
                    .plan
                    .inserts
                    .iter()
                    .map(|ins| {
                        // Sin salida de envio no se usa el retorno: el canal
                        // sigue seco en vez de quedarse mudo.
                        if !insert_sinks.iter().any(|s| s.device == ins.send_device) {
                            return InsertFeed { data: &[], active: false };
                        }
                        match returns.iter().find(|r| r.device == ins.return_device && r.active) {
                            Some(r) => InsertFeed { data: &r.buf[..n * 2], active: true },
                            None => InsertFeed { data: &[], active: false },
                        }
                    })
                    .collect();
                let in_feeds: Vec<InsertFeed> = core
                    .plan
                    .inputs
                    .iter()
                    .map(|key| match returns.iter().find(|r| r.device == *key && r.active) {
                        Some(r) => InsertFeed { data: &r.buf[..n * 2], active: true },
                        None => InsertFeed { data: &[], active: false },
                    })
                    .collect();
                core.render_apps(n, &feeds, &in_feeds, &app_feeds, |plan, _off, m| {
                    let s = m * 2;
                    match plan.out_index(DEFAULT_DEVICE) {
                        Some(d) => buf.extend_from_slice(&plan.outs[d].buf[..s]),
                        None => buf.extend(std::iter::repeat(0.0).take(s)),
                    }
                    for sink in sinks.iter_mut() {
                        if let Some(i) = plan.out_index(&sink.device) {
                            push_all(&mut sink.prod, &plan.outs[i].buf[..s]);
                        }
                    }
                    for e in extra.iter_mut() {
                        match plan.out_index(&e.id) {
                            Some(i) => e.pending.extend_from_slice(&plan.outs[i].buf[..s]),
                            None => e.pending.extend(std::iter::repeat(0.0).take(s)),
                        }
                    }
                    for (i, ins) in plan.inserts.iter().enumerate() {
                        let Some(blk) = plan.insert_sends.get(i) else { continue };
                        if let Some(sink) = insert_sinks.iter_mut().find(|s| s.device == ins.send_device) {
                            push_all(&mut sink.prod, &blk.buf[..s]);
                        }
                    }
                    if let Some(tap) = ret_tap.as_mut() {
                        push_all(tap, &plan.ret[..s]);
                    }
                    if let Some(tap) = stream_tap.as_mut() {
                        if push_all(tap, &plan.program[..s]) {
                            tap_pushed += m as u64;
                        }
                    }
                    super::pfl::feed(&plan.pfl, s);
                });
            },
            |k, l, r| put(out, channels, k, l, r),
        );
        // Cuenta del tap de emisión para las marcas de sincronía.
        super::marks::TAP_WRITTEN.fetch_add(tap_pushed, std::sync::atomic::Ordering::Relaxed);
        super::marks::TAP_AT_FRAME.store(core.play.now, std::sync::atomic::Ordering::Relaxed);
        // Los otros pares de la tarjeta reloj, con su propio remuestreo
        // (mismo estado que el principal: piden lo mismo que se generó).
        for e in extra.iter_mut() {
            let ExtraOut { off, mono, stretch, pending, .. } = e;
            let mut pos = 0usize;
            stretch.process(
                frames,
                ratio,
                |b, n| {
                    for _ in 0..n {
                        let (l, r) = match (pending.get(pos * 2), pending.get(pos * 2 + 1)) {
                            (Some(&l), Some(&r)) => (l, r),
                            _ => (0.0, 0.0),
                        };
                        b.push(l);
                        b.push(r);
                        pos += 1;
                    }
                },
                |k, l, r| put_sel(out, channels, k, *off, *mono, l, r),
            );
            let used = (pos * 2).min(pending.len());
            pending.drain(..used);
            // Nunca acumula (si el principal pidió menos de lo generado).
            if pending.len() > ENGINE_RATE as usize {
                pending.clear();
            }
        }
    }
}

/// Un par de canales (o un canal mono) de una tarjeta secundaria: lee su
/// anillo y corrige la deriva con su propio lazo.
struct PairFeed {
    cons: Consumer<f32>,
    stretch: Stretch,
    drift: Drift,
    primed: bool,
    off: usize,
    mono: bool,
}

impl PairFeed {
    fn new(cons: Consumer<f32>, off: usize, mono: bool) -> Self {
        PairFeed { cons, stretch: Stretch::new(), drift: Drift::default(), primed: false, off, mono }
    }

    fn fill(&mut self, out: &mut [f32], channels: usize, base: f64) {
        let frames = out.len() / channels;
        let target = (frames as f64 * base * block_mult()).max(ENGINE_RATE as f64 * cushion_secs());
        let mut fill = self.cons.slots() as f64 / 2.0 + self.stretch.pending();
        // Colchon excesivo (tarjeta recien abierta o atascada): se recorta.
        if fill > target * trim_mult() {
            let drop = ((fill - target) as usize) * 2;
            for _ in 0..drop.min(self.cons.slots()) {
                let _ = self.cons.pop();
            }
            fill = self.cons.slots() as f64 / 2.0 + self.stretch.pending();
        }
        if !self.primed {
            if fill < target {
                return; // silencio hasta tener colchon
            }
            self.primed = true;
        }
        let ratio = self.drift.ratio(base, fill, target);
        let mut starved = false;
        let (off, mono) = (self.off, self.mono);
        let PairFeed { cons, stretch, .. } = self;
        stretch.process(
            frames,
            ratio,
            |buf, n| {
                for _ in 0..n {
                    match (cons.pop(), cons.pop()) {
                        (Ok(l), Ok(r)) => {
                            buf.push(l);
                            buf.push(r);
                        }
                        _ => {
                            starved = true;
                            buf.push(0.0);
                            buf.push(0.0);
                        }
                    }
                }
            },
            |k, l, r| put_sel(out, channels, k, off, mono, l, r),
        );
        if starved {
            self.primed = false;
        }
    }
}

/// Callback de una tarjeta secundaria: UNA sola conexion por tarjeta con
/// todos sus pares (1-2, 3-4, 5-6...). Antes cada par abria su propia
/// conexion: en una tarjeta 5.1 que Windows tiene como estereo, el sistema o
/// el driver repartia esa senal por los otros canales (en 3-4 se oia lo de
/// 1-2, con la diferencia L-R: la voz centrada desaparecia, «karaoke»).
fn device_fill(mut pairs: Vec<PairFeed>, dev_rate: u32) -> impl FnMut(&mut [f32], usize) + Send + 'static {
    let base = ENGINE_RATE as f64 / dev_rate.max(1) as f64;
    move |out: &mut [f32], channels: usize| {
        for p in pairs.iter_mut() {
            p.fill(out, channels, base);
        }
    }
}


enum IoCmd {
    Route { outputs: Vec<String>, sends: Vec<String>, returns: Vec<String> },
    Shutdown,
}

/// Hilo que posee las tarjetas (los streams no se pueden mover entre hilos).
pub struct Io {
    tx: Sender<IoCmd>,
    thread: Option<JoinHandle<()>>,
    feeder: Option<JoinHandle<()>>,
    feeder_stop: Arc<AtomicBool>,
    pub errors: Arc<Mutex<Vec<String>>>,
}

struct Opened {
    _stream: Box<dyn std::any::Any>,
    failed: Arc<AtomicBool>,
}

impl Io {
    /// Arranca las tarjetas. `stream_out` recibe PCM s16le 48 kHz estereo
    /// de la salida de programa para los encoders.
    pub fn start(shared: SharedRef, stream_out: Box<dyn Fn(&[u8]) + Send>) -> Io {
        let errors = Arc::new(Mutex::new(Vec::new()));
        let (tx, rx) = mpsc::channel();

        // Streaming: anillo + hilo que convierte y envia cada 20 ms.
        let (prod, mut cons) = RingBuffer::<f32>::new(RING_SAMPLES * 2);
        super::marks::reset();
        lock(&shared).stream_tap = Some(prod);
        let feeder_stop = Arc::new(AtomicBool::new(false));
        let stop = feeder_stop.clone();
        let feeder = std::thread::Builder::new()
            .name("miradio-stream-feed".into())
            .spawn(move || {
                crate::rt::boost_thread();
                let mut bytes: Vec<u8> = Vec::with_capacity(16384);
                // Muestras (no frames) leídas del tap: el frame es la mitad.
                let mut tap_read = 0u64;
                // Cadencia fija por reloj (no `sleep` encadenado): en Windows
                // el sleep de 20 ms puede durar 31 ms y el audio sale a ráfagas.
                let step = Duration::from_millis(20);
                let mut next = std::time::Instant::now() + step;
                while !stop.load(Ordering::SeqCst) {
                    let now = std::time::Instant::now();
                    if next > now {
                        std::thread::sleep(next - now);
                    } else if now - next > step * 5 {
                        next = now;
                    }
                    next += step;
                    bytes.clear();
                    super::marks::CHUNK_TAP.store(tap_read / 2, Ordering::SeqCst);
                    while let Ok(v) = cons.pop() {
                        tap_read += 1;
                        let s = (v.clamp(-1.0, 1.0) * if v < 0.0 { 32768.0 } else { 32767.0 }) as i16;
                        bytes.extend_from_slice(&s.to_le_bytes());
                    }
                    if !bytes.is_empty() {
                        stream_out(&bytes);
                    }
                }
            })
            .ok();

        let errs = errors.clone();
        let thread = std::thread::Builder::new()
            .name("miradio-audio-io".into())
            .spawn(move || {
                crate::rt::boost_thread();
                io_thread(shared, rx, errs)
            })
            .ok();
        Io { tx, thread, feeder, feeder_stop, errors }
    }

    /// Tarjetas que necesita la mesa: salidas, envios y retornos de inserts.
    pub fn set_route(&self, outputs: Vec<String>, sends: Vec<String>, returns: Vec<String>) {
        let _ = self.tx.send(IoCmd::Route { outputs, sends, returns });
    }

    pub fn take_errors(&self) -> Vec<String> {
        std::mem::take(&mut *self.errors.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

impl Drop for Io {
    fn drop(&mut self) {
        let _ = self.tx.send(IoCmd::Shutdown);
        self.feeder_stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        if let Some(t) = self.feeder.take() {
            let _ = t.join();
        }
    }
}

fn io_thread(shared: SharedRef, rx: Receiver<IoCmd>, errors: Arc<Mutex<Vec<String>>>) {
    let report = |m: String| errors.lock().unwrap_or_else(|e| e.into_inner()).push(m);
    let mut master: Option<Opened> = None;
    let mut master_retry = Instant::now();
    let mut wanted: Vec<String> = Vec::new();
    // Tarjeta -> (conexion, ids que lleva: (id, es envio de insert))
    let mut cards: HashMap<String, (Opened, Vec<(String, bool)>)> = HashMap::new();
    let mut retry_at: HashMap<String, Instant> = HashMap::new();
    let mut wanted_sends: Vec<String> = Vec::new();
    let mut wanted_returns: Vec<String> = Vec::new();
    // Tarjeta de entrada -> conexión y canales que lleva
    let mut ret_secs: HashMap<String, InCard> = HashMap::new();
    let mut ret_retry: HashMap<String, Instant> = HashMap::new();
    let mut master_warned = false;
    let mut ndi = super::ndiio::NdiIo::default();

    loop {
        // Con ASIO, entrada y salida son el mismo driver: si cae una, se
        // reabren las dos (el driver se descarga y se vuelve a cargar).
        if ret_secs.values().any(|c| c.same_clock && c.opened.failed.load(Ordering::SeqCst)) {
            if let Some(m) = master.as_ref() {
                m.failed.store(true, Ordering::SeqCst);
            }
        }
        // Tarjeta reloj
        if master.as_ref().map(|m| m.failed.load(Ordering::SeqCst)).unwrap_or(true) && Instant::now() >= master_retry {
            let was_open = master.is_some();
            master = None;
            let clock_inputs: Vec<String> = ret_secs.iter().filter(|(_, c)| c.same_clock).map(|(k, _)| k.clone()).collect();
            if !clock_inputs.is_empty() {
                let mut g = lock(&shared);
                for k in &clock_inputs {
                    if let Some(c) = ret_secs.remove(k) {
                        g.returns.retain(|r| !c.ids.contains(&r.device));
                    }
                }
            }
            // ASIO caído: se descarga el driver para cargarlo limpio.
            if was_open && asio_driver().is_some() {
                asio_reset();
            }
            match find_output(DEFAULT_DEVICE) {
                Some((dev, asio)) => {
                    let failed = Arc::new(AtomicBool::new(false));
                    // La frecuencia real se conoce al abrir: se pide antes.
                    let rate = pick_rate(&dev, true, asio);
                    match open_output(&dev, asio, master_fill(shared.clone(), rate), failed.clone()) {
                        Ok((stream, _, _)) => {
                            master = Some(Opened { _stream: Box::new(stream), failed });
                            master_warned = false;
                        }
                        Err(e) => {
                            if !master_warned {
                                report(format!("Salida predeterminada: {e}"));
                                master_warned = true;
                            }
                        }
                    }
                }
                None => {
                    if !master_warned {
                        report("No hay salida de audio predeterminada".into());
                        master_warned = true;
                    }
                }
            }
            master_retry = Instant::now() + Duration::from_secs(2);
        }

        // Tarjetas secundarias y envios de inserts: una conexion por tarjeta
        // con todos sus pares.
        let mut desired: HashMap<String, Vec<(String, bool)>> = HashMap::new();
        // NDI (entradas y salidas): no son tarjetas, las lleva ndiio.rs.
        ndi.sync(&shared, &wanted, &wanted_returns, &report);
        for (id, send) in wanted.iter().filter(|i| !super::ndiio::is_ndi(i)).map(|i| (i, false)).chain(wanted_sends.iter().map(|i| (i, true))) {
            let name = parse_input(id).0.to_string();
            let list = desired.entry(name).or_default();
            if !list.iter().any(|(x, s)| x == id && *s == send) {
                list.push((id.clone(), send));
            }
        }
        for list in desired.values_mut() {
            list.sort();
        }
        // Los pares del driver ASIO que hace de reloj no se abren aparte (el
        // driver solo admite una salida): los saca la propia salida principal.
        {
            let extra: Vec<String> = match asio_master_name() {
                Some(m) => desired.remove(&m).unwrap_or_default().into_iter().filter(|(_, send)| !send).map(|(id, _)| id).collect(),
                None => Vec::new(),
            };
            let mut g = lock(&shared);
            if g.master_extra != extra {
                g.master_extra = extra;
            }
        }
        cards.retain(|name, (o, ids)| {
            let failed = o.failed.load(Ordering::SeqCst);
            if failed {
                retry_at.insert(name.clone(), Instant::now() + Duration::from_secs(3));
            }
            !failed && desired.get(name) == Some(ids)
        });
        {
            let open_ids = |send: bool| -> Vec<String> {
                cards
                    .values()
                    .flat_map(|(_, ids)| ids.iter().filter(|(_, s)| *s == send).map(|(i, _)| i.clone()))
                    .collect()
            };
            let outs = open_ids(false);
            let sends = open_ids(true);
            let mut g = lock(&shared);
            g.sinks.retain(|s| outs.contains(&s.device) || super::ndiio::is_ndi(&s.device));
            g.insert_sinks.retain(|s| sends.contains(&s.device));
        }
        for (name, ids) in desired.iter() {
            if cards.contains_key(name) || retry_at.get(name).map(|t| Instant::now() < *t).unwrap_or(false) {
                continue;
            }
            let Some((dev, asio)) = find_output(name) else {
                if !retry_at.contains_key(name) {
                    report(format!("La tarjeta «{name}» no está disponible"));
                }
                retry_at.insert(name.clone(), Instant::now() + Duration::from_secs(5));
                continue;
            };
            let rate = pick_rate(&dev, true, asio);
            let mut feeds = Vec::new();
            let mut prods = Vec::new();
            for (id, send) in ids {
                let (prod, cons) = RingBuffer::<f32>::new(RING_SAMPLES);
                let (_, off, mono) = parse_input(id);
                feeds.push(PairFeed::new(cons, off, mono));
                prods.push((id.clone(), *send, prod));
            }
            let failed = Arc::new(AtomicBool::new(false));
            match open_output(&dev, asio, device_fill(feeds, rate), failed.clone()) {
                Ok((stream, _, channels)) => {
                    let mut g = lock(&shared);
                    for (id, send, prod) in prods {
                        let (_, off, mono) = parse_input(&id);
                        let need = if mono { off + 1 } else { off + 2 };
                        if need > channels {
                            report(format!(
                                "«{id}»: Windows solo da {channels} canales a «{name}», así que los canales {}-{} no suenan. \
                                 Configura la tarjeta como 5.1 o 7.1 (Configuración de sonido › la tarjeta › Configurar altavoces) \
                                 y desactiva las «Mejoras de audio» para que no reparta el sonido entre canales.",
                                off + 1,
                                off + 2
                            ));
                        }
                        let sink = SecSink { device: id, prod };
                        if send {
                            g.insert_sinks.push(sink);
                        } else {
                            g.sinks.push(sink);
                        }
                    }
                    drop(g);
                    cards.insert(name.clone(), (Opened { _stream: Box::new(stream), failed }, ids.clone()));
                    retry_at.remove(name);
                }
                Err(e) => {
                    report(format!("«{name}»: {e}"));
                    retry_at.insert(name.clone(), Instant::now() + Duration::from_secs(5));
                }
            }
        }

        // Entradas (micros, líneas) y retornos de los inserts: UNA conexión por
        // tarjeta para todos sus canales. Con una conexión por canal, cada una
        // llevaba su propio colchón y su propio retardo: dos micros de la misma
        // tarjeta (p. ej. L y R por separado) se desfasaban unos ms entre sí y
        // la voz, que entra por los dos, sonaba con eco (filtro peine).
        let mut by_card: Vec<(String, Vec<String>)> = Vec::new();
        // Las entradas de red («net:…») no son tarjetas: las lleva netin.rs.
        for id in wanted_returns.iter().filter(|id| !is_net(id)) {
            let card = input_card(id);
            match by_card.iter_mut().find(|(c, _)| *c == card) {
                Some((_, ids)) => {
                    if !ids.contains(id) {
                        ids.push(id.clone());
                    }
                }
                None => by_card.push((card, vec![id.clone()])),
            }
        }
        for (_, ids) in by_card.iter_mut() {
            ids.sort();
        }
        ret_secs.retain(|card, c| {
            let failed = c.opened.failed.load(Ordering::SeqCst);
            if failed {
                ret_retry.insert(card.clone(), Instant::now() + Duration::from_secs(3));
            }
            let keep = !failed && by_card.iter().any(|(k, _)| k == card);
            if !keep {
                with_status(card, |s| s.open = false);
            }
            keep
        });
        // Otros canales de una tarjeta ya abierta: se cambian sin reabrirla.
        for (card, want) in by_card.iter() {
            let Some(c) = ret_secs.get_mut(card) else { continue };
            if &c.ids == want {
                continue;
            }
            let (taps, rets) = make_taps(want, c.rate, c.same_clock);
            *c.taps.lock().unwrap_or_else(|e| e.into_inner()) = taps;
            let mut g = lock(&shared);
            g.returns.retain(|r| !c.ids.contains(&r.device) && !want.contains(&r.device));
            g.returns.extend(rets);
            c.ids = want.clone();
        }
        {
            let open: Vec<&String> = ret_secs.values().flat_map(|c| c.ids.iter()).collect();
            let mut g = lock(&shared);
            g.returns.retain(|r| open.contains(&&r.device) || is_net(&r.device));
        }
        for (card, ids) in by_card.iter() {
            if ret_secs.contains_key(card) || ret_retry.get(card).map(|t| Instant::now() < *t).unwrap_or(false) {
                continue;
            }
            let Some(op) = opener(card, &ids[0]) else {
                with_status(card, |s| {
                    s.open = false;
                    s.error = "no está conectada a este equipo".into();
                });
                if !ret_retry.contains_key(card) {
                    report(format!("Entrada «{card}» no disponible"));
                }
                ret_retry.insert(card.clone(), Instant::now() + Duration::from_secs(5));
                continue;
            };
            // La frecuencia con la que se abrirá (puede ser 96/192 kHz).
            let (rate, asio) = match &op {
                Opener::Cpal(dev, asio) => (pick_rate(dev, false, *asio), *asio),
                #[cfg(target_os = "linux")]
                Opener::Alsa(_) => (ENGINE_RATE, false),
            };
            let same_clock = asio && master.is_some() && asio_master_name().as_deref() == Some(card.as_str());
            let (taps, rets) = make_taps(ids, rate, same_clock);
            let taps = Arc::new(Mutex::new(taps));
            let failed = Arc::new(AtomicBool::new(false));
            match open_input_taps(card, taps.clone(), failed.clone(), op) {
                Ok((stream, real)) => {
                    with_status(card, |s| {
                        s.open = true;
                        s.error.clear();
                        s.rate = real;
                    });
                    // Si el driver no aceptó la frecuencia pedida, anillos nuevos a la suya.
                    let rets = if real != rate {
                        let (t, r) = make_taps(ids, real, same_clock);
                        *taps.lock().unwrap_or_else(|e| e.into_inner()) = t;
                        r
                    } else {
                        rets
                    };
                    {
                        let mut g = lock(&shared);
                        g.returns.retain(|r| !ids.contains(&r.device));
                        g.returns.extend(rets);
                    }
                    ret_secs.insert(card.clone(), InCard { opened: Opened { _stream: stream, failed }, ids: ids.clone(), taps, rate: real, same_clock });
                    ret_retry.remove(card);
                }
                Err(e) => {
                    with_status(card, |s| {
                        s.open = false;
                        s.error = e.clone();
                    });
                    report(format!("Entrada «{card}»: {e}"));
                    ret_retry.insert(card.clone(), Instant::now() + Duration::from_secs(5));
                }
            }
        }

        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(IoCmd::Route { outputs, sends, returns }) => {
                wanted = outputs
                    .into_iter()
                    .filter(|d| d != DEFAULT_DEVICE && d != STREAM_DEVICE)
                    .collect();
                wanted_sends = sends
                    .into_iter()
                    .filter(|d| d != DEFAULT_DEVICE && d != STREAM_DEVICE)
                    .collect();
                wanted_returns = returns;
                retry_at.retain(|name, _| {
                    wanted.iter().chain(wanted_sends.iter()).any(|id| parse_input(id).0 == name.as_str())
                });
                ret_retry.retain(|card, _| wanted_returns.iter().any(|id| input_card(id) == *card));
            }
            Ok(IoCmd::Shutdown) | Err(RecvTimeoutError::Disconnected) => {
                ndi.stop_all(&shared);
                break;
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
    {
        let mut g = lock(&shared);
        g.sinks.clear();
        g.insert_sinks.clear();
        g.returns.clear();
    }
    drop(ret_secs);
    drop(cards);
    drop(master);
}

#[cfg(test)]
mod card_tests {
    use super::*;

    /// Una tarjeta de 4 canales: cada micro (mono) sale de su canal, el par
    /// 3-4 sale en estéreo y el que pide un canal que no existe usa el último.
    #[test]
    fn split_frames_takes_each_channel() {
        let data: Vec<f32> = (0..3).flat_map(|f| (0..4).map(move |c| (f * 10 + c) as f32)).collect();
        let mut out = Vec::new();
        split_frames(&data, 4, 0, true, &mut out);
        assert_eq!(out, [0.0, 0.0, 10.0, 10.0, 20.0, 20.0]);
        out.clear();
        split_frames(&data, 4, 1, true, &mut out);
        assert_eq!(out, [1.0, 1.0, 11.0, 11.0, 21.0, 21.0]);
        out.clear();
        split_frames(&data, 4, 2, false, &mut out);
        assert_eq!(out, [2.0, 3.0, 12.0, 13.0, 22.0, 23.0]);
        out.clear();
        split_frames(&data, 4, 9, true, &mut out);
        assert_eq!(&out[..2], [3.0, 3.0]);
    }

    /// Dos canales de la misma tarjeta, alimentados desde la misma conexión,
    /// salen sin desfase entre ellos aunque el motor tire con otro ritmo.
    #[test]
    fn taps_of_one_card_stay_aligned() {
        let (mut pa, ca) = RingBuffer::<f32>::new(1 << 16);
        let (mut pb, cb) = RingBuffer::<f32>::new(1 << 16);
        let mut ra = InsertReturn::new("tarjeta!1".into(), ca, 44_100);
        let mut rb = InsertReturn::new("tarjeta!2".into(), cb, 44_100);
        let mut t = 0u32;
        let mut checked = 0;
        for block in 0..400 {
            // La tarjeta entrega bloques de tamaño irregular, como Windows.
            let frames = if block % 3 == 0 { 441 } else { 470 };
            let mut data = Vec::with_capacity(frames * 2);
            for _ in 0..frames {
                let v = ((t as f32) * 0.05).sin();
                data.extend_from_slice(&[v, v * 0.5]); // canal 1 y canal 2 de la tarjeta
                t += 1;
            }
            let (mut sa, mut sb) = (Vec::new(), Vec::new());
            split_frames(&data, 2, 0, true, &mut sa);
            split_frames(&data, 2, 1, true, &mut sb);
            for &v in &sa { let _ = pa.push(v); }
            for &v in &sb { let _ = pb.push(v); }
            ra.produce(480);
            rb.produce(480);
            assert_eq!(ra.active, rb.active);
            if ra.active {
                for (x, y) in ra.buf[..960].iter().zip(rb.buf[..960].iter()) {
                    assert!((x * 0.5 - y).abs() < 1e-5, "desfase entre canales de la misma tarjeta");
                }
                checked += 1;
            }
        }
        assert!(checked > 100);
    }

    /// Una conexion por tarjeta: cada par suena solo en sus canales (lo de
    /// 1-2 no aparece en 3-4) y dos salidas al mismo par se suman.
    #[test]
    fn pairs_land_on_their_own_channels() {
        let (mut p1, c1) = RingBuffer::<f32>::new(RING_SAMPLES);
        let (mut p2, c2) = RingBuffer::<f32>::new(RING_SAMPLES);
        let (mut p3, c3) = RingBuffer::<f32>::new(RING_SAMPLES);
        for _ in 0..20_000 {
            let _ = p1.push(0.5); // par 1: L
            let _ = p1.push(-0.5); // par 1: R
            let _ = p2.push(0.25);
            let _ = p2.push(0.25);
            let _ = p3.push(0.1); // tambien al par 1 (se suma)
            let _ = p3.push(0.1);
        }
        let mut fill = device_fill(
            vec![PairFeed::new(c1, 0, false), PairFeed::new(c2, 2, false), PairFeed::new(c3, 0, false)],
            ENGINE_RATE,
        );
        let channels = 6;
        let mut out = vec![0.0f32; 256 * channels];
        fill(&mut out, channels);
        let f = &out[200 * channels..201 * channels];
        assert!((f[0] - 0.6).abs() < 1e-3 && (f[1] + 0.4).abs() < 1e-3, "{f:?}");
        assert!((f[2] - 0.25).abs() < 1e-3 && (f[3] - 0.25).abs() < 1e-3, "{f:?}");
        assert!(f[4].abs() < 1e-6 && f[5].abs() < 1e-6, "{f:?}");
    }
}
