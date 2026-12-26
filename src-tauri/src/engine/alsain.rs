//! Entradas de sonido en Linux, directas con ALSA (sin cpal).
//!
//! cpal abre las tarjetas a través de una capa que inventa canales (siempre
//! «32»), las quita de la lista mientras están en uso, corta varios segundos
//! si la captura se atrasa una vez y ofrece «default» y «pipewire», que en el
//! quiosco no llevan a ninguna tarjeta (PipeWire allí solo lleva los cables).
//! Aquí se abre la tarjeta tal cual, con todos sus canales y a 48 kHz si puede.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use alsa::pcm::{Access, Format, HwParams, PCM};
use alsa::{Direction, ValueOr};

const RATE: u32 = 48000;
const MAX_CHANNELS: u32 = 64;
const CABLES_CONF: &str = "/etc/alsa/conf.d/60-miradio-cables.conf";

#[derive(Clone, Debug, PartialEq)]
pub struct Source {
    /// Nombre que ve el usuario (y con el que se guarda en los ajustes)
    pub name: String,
    pub pcm: String,
    /// Número de tarjeta (None = cable virtual)
    pub card: Option<i32>,
    pub capture: bool,
    pub playback: bool,
    pub usb: bool,
}

/// `/proc/asound/pcm`: «01-00: USB Audio : USB Audio : playback 1 : capture 1»
/// -> (tarjeta, dispositivo, nombre, reproduce, graba)
fn parse_pcm(text: &str) -> Vec<(i32, i32, String, bool, bool)> {
    text.lines()
        .filter_map(|l| {
            let mut parts = l.split(':').map(str::trim);
            let (c, d) = parts.next()?.split_once('-')?;
            let _id = parts.next()?;
            let name = parts.next().unwrap_or("").to_string();
            let rest: Vec<&str> = parts.collect();
            Some((c.parse().ok()?, d.parse().ok()?, name, rest.iter().any(|x| x.starts_with("playback")), rest.iter().any(|x| x.starts_with("capture"))))
        })
        .collect()
}

/// Nombres sin repetir. El primer dispositivo de cada tarjeta lleva el nombre
/// de la tarjeta; los demás, también el suyo.
fn name_sources(cards: &[(i32, String, bool)], pcms: &[(i32, i32, String, bool, bool)]) -> Vec<Source> {
    let mut out: Vec<Source> = Vec::new();
    for (idx, card, usb) in cards {
        for (k, (_, dev, sub, playback, capture)) in pcms.iter().filter(|p| p.0 == *idx).enumerate() {
            let base = if k == 0 { card.clone() } else { format!("{card} ({sub})") };
            let mut name = base.clone();
            let mut n = 2;
            while out.iter().any(|s| s.name == name) {
                name = format!("{base} ({n})");
                n += 1;
            }
            out.push(Source { name, pcm: format!("hw:{idx},{dev}"), card: Some(*idx), capture: *capture, playback: *playback, usb: *usb });
        }
    }
    out
}

/// Tarjetas del equipo y cables virtuales. No abre ninguna: también salen las
/// que están en uso.
pub fn sources() -> Vec<Source> {
    let mut cards = Vec::new();
    for c in alsa::card::Iter::new().flatten() {
        let idx = c.get_index();
        let Ok(name) = c.get_name() else { continue };
        cards.push((idx, name, std::path::Path::new(&format!("/proc/asound/card{idx}/usbid")).exists()));
    }
    let pcms = parse_pcm(&std::fs::read_to_string("/proc/asound/pcm").unwrap_or_default());
    let mut out = name_sources(&cards, &pcms);
    for l in std::fs::read_to_string(CABLES_CONF).unwrap_or_default().lines() {
        if let Some(n) = l.strip_prefix("pcm.miradio_cable").and_then(|r| r.split_whitespace().next()) {
            out.push(Source { name: format!("OmniCaster Cable {n}"), pcm: format!("miradio_cable{n}"), card: None, capture: true, playback: true, usb: false });
        }
    }
    out
}

/// Nombres del sistema que no son una tarjeta.
pub fn is_generic(name: &str) -> bool {
    matches!(name, "default" | "pipewire" | "pulse" | "jack" | "oss")
}

/// En el quiosco, «predeterminada» es una tarjeta de verdad: la USB si la hay
/// (la mesa) y si no, la primera que grabe. Fuera del quiosco decide el sistema.
pub fn canonical(name: &str) -> String {
    if is_generic(name) && crate::winstate::is_kiosk() {
        let list = sources();
        let real = || list.iter().filter(|s| s.capture && s.card.is_some());
        if let Some(s) = real().find(|s| s.usb).or_else(|| real().next()) {
            return s.name.clone();
        }
    }
    name.to_string()
}

pub fn find(name: &str) -> Option<Source> {
    sources().into_iter().find(|s| s.capture && s.name == name)
}

/// Canales de cada entrada ya vistos (una tarjeta en uso no se puede consultar).
static CHANNELS: Mutex<Option<HashMap<String, u32>>> = Mutex::new(None);

fn remember(name: &str, n: u32) {
    CHANNELS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(name.to_string(), n);
}

fn channels_of(s: &Source) -> u32 {
    if s.card.is_none() {
        return 8;
    }
    if let Some(n) = CHANNELS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(&s.name).copied()) {
        return n;
    }
    let n = PCM::new(&s.pcm, Direction::Capture, true).ok().and_then(|p| HwParams::any(&p).and_then(|h| h.get_channels_max()).ok());
    match n {
        Some(n) => {
            let n = n.clamp(1, MAX_CHANNELS);
            remember(&s.name, n);
            n
        }
        None => 2,
    }
}

/// Entradas para elegir, con sus pares de canales («nombre#2» = canales 3-4).
pub fn list_inputs() -> Vec<String> {
    let mut out = Vec::new();
    for s in sources().iter().filter(|s| s.capture) {
        out.push(s.name.clone());
        for k in 2..=channels_of(s).div_ceil(2) {
            out.push(format!("{}#{k}", s.name));
        }
    }
    out
}

/// Tarjetas con salida (las que sabe abrir cpal: el primer dispositivo de cada una).
pub fn list_output_cards() -> Vec<String> {
    let mut seen = Vec::new();
    sources()
        .into_iter()
        .filter(|s| {
            let first = s.card.is_some() && !seen.contains(&s.card);
            seen.push(s.card);
            first && s.playback
        })
        .map(|s| s.name)
        .collect()
}

fn bytes(f: Format) -> usize {
    match f {
        Format::S16LE => 2,
        Format::S243LE => 3,
        _ => 4,
    }
}

fn to_f32(f: Format, data: &[u8], out: &mut Vec<f32>) {
    out.clear();
    match f {
        Format::S16LE => out.extend(data.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)),
        Format::S243LE => out.extend(data.chunks_exact(3).map(|b| i32::from_le_bytes([0, b[0], b[1], b[2]]) as f32 / 2147483648.0)),
        Format::S24LE => out.extend(data.chunks_exact(4).map(|b| i32::from_le_bytes([0, b[0], b[1], b[2]]) as f32 / 2147483648.0)),
        Format::S32LE => out.extend(data.chunks_exact(4).map(|b| i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f32 / 2147483648.0)),
        _ => out.extend(data.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))),
    }
}

struct Conf {
    rate: u32,
    channels: u32,
    format: Format,
    period: usize,
}

/// `channels`: los que se piden; None = todos los de la tarjeta.
fn configure(pcm: &PCM, channels: Option<u32>, period_ms: u32) -> Result<Conf, alsa::Error> {
    let hw = HwParams::any(pcm)?;
    hw.set_access(Access::RWInterleaved)?;
    let mut last = Ok(());
    for f in [Format::S32LE, Format::S243LE, Format::S24LE, Format::S16LE, Format::FloatLE] {
        last = hw.set_format(f);
        if last.is_ok() {
            break;
        }
    }
    last?;
    let want = match channels {
        Some(n) => n,
        None => hw.get_channels_max()?.clamp(1, MAX_CHANNELS),
    };
    hw.set_channels_near(want)?;
    // Si la tarjeta ya suena a otra frecuencia, se queda en la suya.
    let rate = hw.set_rate_near(RATE, ValueOr::Nearest)?;
    let period = hw.set_period_size_near((rate * period_ms / 1000) as i64, ValueOr::Nearest)?;
    hw.set_buffer_size_near(period * 10)?;
    pcm.hw_params(&hw)?;
    let cur = pcm.hw_params_current()?;
    let conf = Conf { rate: cur.get_rate()?, channels: cur.get_channels()?, format: cur.get_format()?, period: cur.get_period_size()?.max(16) as usize };
    let sw = pcm.sw_params_current()?;
    sw.set_avail_min(conf.period as i64)?;
    pcm.sw_params(&sw)?;
    pcm.prepare()?;
    Ok(conf)
}

fn explain(e: &alsa::Error) -> String {
    match e.errno() {
        libc::EBUSY => "la está usando otro programa".into(),
        libc::ENODEV | libc::ENOENT | libc::ENXIO => "no está conectada".into(),
        libc::EACCES | libc::EPERM => "Linux no da permiso para usarla (grupo «audio»)".into(),
        _ => e.to_string(),
    }
}

fn open_pcm(s: &Source, period_ms: u32) -> Result<(PCM, Conf), String> {
    // Quien mira la lista de tarjetas las abre un instante: se insiste un poco.
    let open = |name: &str| {
        let mut tries = 0;
        loop {
            match PCM::new(name, Direction::Capture, true) {
                Err(e) if e.errno() == libc::EBUSY && tries < 8 => {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(60));
                }
                r => return r,
            }
        }
    };
    let fixed = if s.card.is_none() { Some(8) } else { None };
    let first = open(&s.pcm).and_then(|p| configure(&p, fixed, period_ms).map(|c| (p, c)));
    match first {
        Ok(r) => Ok(r),
        // Formato raro (p. ej. canales sin intercalar): con la capa de conversión de ALSA.
        Err(e) if s.card.is_some() && !matches!(e.errno(), libc::EBUSY | libc::ENODEV | libc::EACCES) => {
            let ch = channels_of(s);
            open(&format!("plug{}", s.pcm)).and_then(|p| configure(&p, Some(ch), period_ms).map(|c| (p, c))).map_err(|_| explain(&e))
        }
        Err(e) => Err(explain(&e)),
    }
}

/// En el quiosco nadie más toca el mezclador de la tarjeta: si la captura está
/// apagada o a cero de fábrica, se abre (como haría un escritorio normal).
fn wake_capture(card: i32) {
    let Ok(m) = alsa::Mixer::new(&format!("hw:{card}"), true) else { return };
    for el in m.iter() {
        let Some(s) = alsa::mixer::Selem::new(el) else { continue };
        let ch = alsa::mixer::SelemChannelId::mono();
        if s.has_capture_switch() && s.get_capture_switch(ch) == Ok(0) {
            let _ = s.set_capture_switch_all(1);
        }
        if s.has_capture_volume() {
            let (min, max) = s.get_capture_volume_range();
            if max > min && s.get_capture_volume(ch) == Ok(min) {
                let zero = s.ask_capture_db_vol(alsa::mixer::MilliBel::from_db(0.0), alsa::Round::Floor).ok().filter(|v| *v > min && *v <= max);
                let _ = s.set_capture_volume_all(zero.unwrap_or(max));
            }
        }
    }
}

pub struct Capture {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Abre la entrada y entrega cada bloque intercalado con su número de canales.
pub fn open<P>(s: &Source, low_latency: bool, mut push: P, failed: Arc<AtomicBool>) -> Result<(Capture, u32), String>
where
    P: FnMut(&[f32], usize) + Send + 'static,
{
    if let Some(c) = s.card {
        if crate::winstate::is_kiosk() {
            wake_capture(c);
        }
    }
    let (pcm, conf) = open_pcm(s, if low_latency { 4 } else { 10 })?;
    remember(&s.name, conf.channels);
    let rate = conf.rate;
    pcm.start().map_err(|e| explain(&e))?;
    let stop = Arc::new(AtomicBool::new(false));
    let end = stop.clone();
    let thread = std::thread::Builder::new()
        .name("oc-entrada".into())
        .spawn(move || {
            realtime();
            let ch = conf.channels as usize;
            let mut raw = vec![0u8; conf.period * ch * bytes(conf.format)];
            let mut out: Vec<f32> = Vec::with_capacity(conf.period * ch);
            let mut quiet = 0;
            let mut trips = 0;
            while !end.load(Ordering::Relaxed) {
                let r = match pcm.wait(Some(200)) {
                    Ok(false) => {
                        // 3 s sin que la tarjeta entregue nada: se vuelve a abrir.
                        quiet += 1;
                        if quiet >= 15 {
                            break;
                        }
                        continue;
                    }
                    Ok(true) => pcm.io_bytes().readi(&mut raw),
                    Err(e) => Err(e),
                };
                match r {
                    Ok(n) if n > 0 => {
                        quiet = 0;
                        trips = 0;
                        to_f32(conf.format, &raw[..n * ch * bytes(conf.format)], &mut out);
                        push(&out, ch);
                    }
                    Ok(_) => {}
                    Err(e) if e.errno() == libc::EAGAIN => {}
                    Err(e) => {
                        // Se atrasó: se retoma en el acto, sin cerrar la tarjeta.
                        trips += 1;
                        if trips > 20 || pcm.try_recover(e, true).is_err() || (pcm.state() != alsa::pcm::State::Running && pcm.start().is_err()) {
                            break;
                        }
                    }
                }
            }
            if !end.load(Ordering::Relaxed) {
                failed.store(true, Ordering::SeqCst);
            }
        })
        .map_err(|e| e.to_string())?;
    Ok((Capture { stop, thread: Some(thread) }, rate))
}

/// Prioridad de tiempo real si el sistema la da.
fn realtime() {
    unsafe {
        let p = libc::sched_param { sched_priority: 20 };
        let _ = libc::pthread_setschedparam(libc::pthread_self(), libc::SCHED_RR, &p);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nombres_de_tarjetas() {
        let pcms = parse_pcm(
            "00-00: CA0132 Analog : CA0132 Analog : playback 1 : capture 1\n00-01: CA0132 Digital : CA0132 Digital : playback 1\n00-02: Alt : CA0132 Alt Analog : capture 1\n01-00: USB Audio : USB Audio : playback 1 : capture 1\n02-00: USB Audio : USB Audio : playback 1 : capture 1\n",
        );
        assert_eq!(pcms.len(), 5);
        let s = name_sources(&[(0, "HDA Creative".into(), false), (1, "MG-XU".into(), true), (2, "MG-XU".into(), true)], &pcms);
        let n: Vec<_> = s.iter().filter(|x| x.capture).map(|x| (x.name.as_str(), x.pcm.as_str())).collect();
        assert_eq!(n, vec![("HDA Creative", "hw:0,0"), ("HDA Creative (CA0132 Alt Analog)", "hw:0,2"), ("MG-XU", "hw:1,0"), ("MG-XU (2)", "hw:2,0")]);
        assert!(!s[1].capture && s[1].playback);
    }

    #[test]
    fn formatos() {
        let mut o = Vec::new();
        to_f32(Format::S16LE, &[0, 0x40, 0, 0xC0], &mut o);
        assert_eq!(o, vec![0.5, -0.5]);
        to_f32(Format::S243LE, &[0, 0, 0x40, 0, 0, 0xC0], &mut o);
        assert_eq!(o, vec![0.5, -0.5]);
        to_f32(Format::S24LE, &[0, 0, 0x40, 0, 0, 0, 0xC0, 0xFF], &mut o);
        assert_eq!(o, vec![0.5, -0.5]);
        to_f32(Format::S32LE, &[0, 0, 0, 0x40, 0, 0, 0, 0xC0], &mut o);
        assert_eq!(o, vec![0.5, -0.5]);
    }

    /// Captura de verdad por ALSA (un PCM que lee de un archivo).
    #[test]
    fn captura_de_un_pcm() {
        let dir = std::env::temp_dir().join(format!("oc-alsa-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // 4 canales S32: solo el tercero lleva señal (0,25)
        let mut raw = Vec::new();
        for _ in 0..48000 {
            for v in [0i32, 0, 1 << 29, 0] {
                raw.extend(v.to_le_bytes());
            }
        }
        std::fs::write(dir.join("in.raw"), raw).unwrap();
        let conf = dir.join("asound.conf");
        std::fs::write(
            &conf,
            format!("pcm.oc_prueba {{ type file slave.pcm {{ type null }} file /dev/null infile \"{}\" format raw }}\n", dir.join("in.raw").display()),
        )
        .unwrap();
        std::env::set_var("ALSA_CONFIG_PATH", format!("/usr/share/alsa/alsa.conf:{}", conf.display()));
        let pcm = PCM::new("oc_prueba", Direction::Capture, true).unwrap();
        let c = configure(&pcm, Some(4), 10).unwrap();
        assert_eq!((c.rate, c.channels), (48000, 4));
        drop(pcm);
        let got = Arc::new(Mutex::new((0usize, vec![0f32; 4])));
        let g = got.clone();
        let src = Source { name: "Prueba".into(), pcm: "oc_prueba".into(), card: None, capture: true, playback: false, usb: false };
        let failed = Arc::new(AtomicBool::new(false));
        let (cap, rate) = open(&src, false, move |d, ch| {
            let mut g = g.lock().unwrap();
            g.0 = ch;
            for f in d.chunks_exact(ch) {
                for (k, v) in f.iter().enumerate().take(4) {
                    g.1[k] = g.1[k].max(v.abs());
                }
            }
            std::thread::sleep(Duration::from_millis(5));
        }, failed.clone())
        .unwrap();
        std::thread::sleep(Duration::from_millis(100));
        drop(cap);
        let g = got.lock().unwrap();
        eprintln!("canales {} picos {:?}", g.0, g.1);
        assert_eq!(rate, 48000);
        assert_eq!(g.0, 8);
        assert!(g.1.iter().any(|v| (*v - 0.25).abs() < 1e-6));
        assert!(!failed.load(Ordering::SeqCst));
        let _ = std::fs::remove_dir_all(dir);
    }
}
