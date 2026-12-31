//! Sincronía del sonido con la webcam, solo en las emisiones de vídeo.
//!
//! La imagen de una webcam llega más tarde que la mezcla. El micro de la propia
//! webcam (que nunca sale al aire) oye lo mismo que los micros del estudio, así
//! que comparando lo que oye con la mezcla final se sabe cuánto se separan. La
//! mezcla que va a RTMP/WHIP se retrasa eso más lo que tarda la imagen respecto
//! a ese sonido: casi siempre es lo que más pesa (la medida de sonido puede ser
//! hasta negativa) y se mide una vez, con una palmada ante la cámara. El audio
//! por SRT o Icecast, los auriculares y la FM no pasan por aquí.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rustfft::{num_complex::Complex, FftPlanner};
use serde::{Deserialize, Serialize};

pub const MAX_MS: f64 = 2000.0;
const RATE: f64 = 48_000.0;

#[derive(Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Cfg {
    pub enabled: bool,
    /// Entrada de audio de la webcam
    pub mic_id: String,
    /// Lo medido (ms); lo guarda la ventana
    pub measured_ms: f64,
    /// Ajuste fino (ms)
    pub trim_ms: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Medida {
    pub ms: f64,
    /// 0..1
    pub confianza: f64,
}

static CFG: Mutex<Option<Cfg>> = Mutex::new(None);
/// Retardo pedido, en µs
static META: AtomicU64 = AtomicU64::new(0);
/// Sube cuando hay que ir de golpe (botón, ajuste a mano) y no poco a poco
static SALTO: AtomicU32 = AtomicU32::new(0);

pub fn retardo_ms() -> f64 {
    META.load(Ordering::Relaxed) as f64 / 1000.0
}

/// Ajustes de la consola. `suave`: corrige sin que se note (comprobación automática).
#[tauri::command]
pub fn avsync_config(cfg: Cfg, suave: bool) -> f64 {
    let ms = if cfg.enabled { (cfg.measured_ms + cfg.trim_ms).clamp(0.0, MAX_MS) } else { 0.0 };
    let us = if ms.is_finite() { (ms * 1000.0).round() as u64 } else { 0 };
    if META.swap(us, Ordering::SeqCst) != us && !suave {
        SALTO.fetch_add(1, Ordering::SeqCst);
    }
    *CFG.lock().unwrap_or_else(|e| e.into_inner()) = Some(cfg);
    us as f64 / 1000.0
}

// ------------------------------------------------------------ el retardo

/// Velocidad a la que se corrige: 0,4 % (100 ms en 25 s); no se oye.
const PASO: f64 = 0.004;
const FUNDIDO: usize = 960;

/// Línea de retardo de una emisión de vídeo (s16 estéreo a 48 kHz).
pub struct Retardo {
    buf: Vec<[i16; 2]>,
    pos: usize,
    /// Retardo actual, en muestras
    cur: f64,
    salto: u32,
    /// Fundido hacia otro retardo: (de dónde, muestras que quedan)
    fundido: Option<(f64, usize)>,
}

impl Default for Retardo {
    fn default() -> Self {
        Retardo { buf: Vec::new(), pos: 0, cur: retardo_ms() * RATE / 1000.0, salto: SALTO.load(Ordering::SeqCst), fundido: None }
    }
}

impl Retardo {
    pub fn pasa(&mut self, data: &[u8]) -> Vec<u8> {
        let salto = SALTO.load(Ordering::SeqCst);
        let golpe = std::mem::replace(&mut self.salto, salto) != salto;
        self.aplica(data, (retardo_ms() * RATE / 1000.0).round(), golpe)
    }

    fn lee(&self, d: f64) -> [f64; 2] {
        let n = self.buf.len();
        let (i, f) = (d.floor() as usize, d.fract());
        let a = self.buf[(self.pos + n - i) % n];
        if f == 0.0 {
            return [a[0] as f64, a[1] as f64];
        }
        let b = self.buf[(self.pos + n - i - 1) % n];
        [a[0] as f64 * (1.0 - f) + b[0] as f64 * f, a[1] as f64 * (1.0 - f) + b[1] as f64 * f]
    }

    fn aplica(&mut self, data: &[u8], meta: f64, golpe: bool) -> Vec<u8> {
        if self.buf.is_empty() {
            self.buf = vec![[0; 2]; (MAX_MS / 1000.0 * RATE) as usize + 16];
        }
        if golpe && self.cur != meta {
            self.fundido = Some((self.cur, FUNDIDO));
            self.cur = meta;
        }
        let n = self.buf.len();
        let mut out = Vec::with_capacity(data.len());
        for f in data.chunks_exact(4) {
            self.pos = (self.pos + 1) % n;
            self.buf[self.pos] = [i16::from_le_bytes([f[0], f[1]]), i16::from_le_bytes([f[2], f[3]])];
            if self.cur != meta {
                let d = meta - self.cur;
                self.cur = if d.abs() <= PASO { meta } else { self.cur + PASO * d.signum() };
            }
            let mut v = self.lee(self.cur);
            if let Some((de, quedan)) = self.fundido {
                let viejo = self.lee(de);
                let g = quedan as f64 / FUNDIDO as f64;
                v = [v[0] * (1.0 - g) + viejo[0] * g, v[1] * (1.0 - g) + viejo[1] * g];
                self.fundido = (quedan > 1).then_some((de, quedan - 1));
            }
            for x in v {
                out.extend((x.round().clamp(-32768.0, 32767.0) as i16).to_le_bytes());
            }
        }
        out
    }
}

// ------------------------------------------------------------ lo que se oye

/// Los últimos segundos de una señal (8 kHz) y a qué hora llegó cada muestra.
struct Oido {
    rate: f64,
    /// Media de las muestras que caen en cada muestra de 8 kHz
    acc: (f64, u32),
    fase: f64,
    sig: VecDeque<f32>,
    /// Muestras de entrada en total
    total: u64,
    /// Muestras de 8 kHz en total
    sal: u64,
    /// (hora de llegada, muestras de entrada hasta ahí)
    llegadas: VecDeque<(Instant, u64)>,
}

const R8: f64 = 8000.0;
const VENTANA_S: f64 = 6.0;

impl Oido {
    fn new(rate: f64) -> Oido {
        Oido { rate, acc: (0.0, 0), fase: 0.0, sig: VecDeque::new(), total: 0, sal: 0, llegadas: VecDeque::new() }
    }
    fn mete(&mut self, mono: impl Iterator<Item = f32>, ahora: Instant) {
        for v in mono {
            self.acc.0 += v as f64;
            self.acc.1 += 1;
            self.total += 1;
            self.fase += R8 / self.rate;
            if self.fase >= 1.0 {
                self.fase -= 1.0;
                self.sig.push_back((self.acc.0 / self.acc.1 as f64) as f32);
                self.acc = (0.0, 0);
                self.sal += 1;
            }
        }
        self.llegadas.push_back((ahora, self.total));
        let max = ((VENTANA_S + 3.0) * R8) as usize;
        while self.sig.len() > max {
            self.sig.pop_front();
        }
        while self.llegadas.front().map(|l| ahora.duration_since(l.0).as_secs_f64() > VENTANA_S + 3.0).unwrap_or(false) {
            self.llegadas.pop_front();
        }
    }
    /// Segundo (desde `base`) en que llega la muestra 0: el mínimo, porque un
    /// bloque puede venir con retraso pero nunca adelantado.
    fn origen(&self, base: Instant) -> Option<f64> {
        self.llegadas.iter().map(|(t, n)| t.saturating_duration_since(base).as_secs_f64() - *n as f64 / self.rate).min_by(f64::total_cmp)
    }
    /// Las muestras entre dos horas (s desde `base`); None si aún no están.
    fn tramo(&self, base: Instant, desde: f64, n: usize) -> Option<Vec<f32>> {
        let i = ((desde - self.origen(base)?) * R8).round() as i64 - (self.sal as i64 - self.sig.len() as i64);
        if i < 0 || i as usize + n > self.sig.len() {
            return None;
        }
        Some(self.sig.range(i as usize..i as usize + n).copied().collect())
    }
}

static MEZCLA: Mutex<Option<Oido>> = Mutex::new(None);
static MIDIENDO: AtomicBool = AtomicBool::new(false);

/// La mezcla final, tal como va a los codificadores (s16 estéreo 48 kHz).
pub fn feed(data: &[u8]) {
    if !MIDIENDO.load(Ordering::Relaxed) {
        return;
    }
    if let Some(o) = MEZCLA.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        let ahora = Instant::now();
        o.mete(data.chunks_exact(4).map(|f| (i16::from_le_bytes([f[0], f[1]]) as f32 + i16::from_le_bytes([f[2], f[3]]) as f32) / 65536.0), ahora);
    }
}

/// ¿Hay voz? Parte del tramo por encima de −55 dBFS y bastante por encima de su fondo.
fn activo(x: &[f32]) -> bool {
    let mut e: Vec<f64> = x.chunks(400).map(|c| c.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / c.len() as f64).collect();
    e.sort_by(f64::total_cmp);
    !e.is_empty() && e[e.len() * 7 / 10] > 10f64.powf(-5.5)
}

/// Cuánto llega `web` más tarde que `mezcla` (ms), por correlación cruzada con
/// las frecuencias igualadas (GCC-PHAT): la sala, el ecualizador o la música
/// que la webcam no oye apenas la mueven.
fn desfase(mezcla: &[f32], web: &[f32], min_ms: f64, max_ms: f64) -> Option<Medida> {
    let n = (mezcla.len() + web.len()).next_power_of_two();
    let mut plan = FftPlanner::<f64>::new();
    let fft = plan.plan_fft_forward(n);
    let trans = |x: &[f32]| {
        let len = x.len().max(1) as f64;
        let mut v: Vec<Complex<f64>> = x
            .iter()
            .enumerate()
            .map(|(i, s)| Complex::new(*s as f64 * (0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / len).cos()), 0.0))
            .collect();
        v.resize(n, Complex::default());
        fft.process(&mut v);
        v
    };
    let (a, b) = (trans(mezcla), trans(web));
    // Banda de la voz
    let hz = |k: usize| if k <= n / 2 { k } else { n - k } as f64 * R8 / n as f64;
    let mut c: Vec<Complex<f64>> = (0..n)
        .map(|k| {
            let z = b[k] * a[k].conj();
            let m = z.norm();
            if m < 1e-12 || !(150.0..3600.0).contains(&hz(k)) { Complex::default() } else { z / m.powf(0.85) }
        })
        .collect();
    plan.plan_fft_inverse(n).process(&mut c);
    let (lo, hi) = ((min_ms * R8 / 1000.0) as i64, (max_ms * R8 / 1000.0) as i64);
    let at = |l: i64| c[l.rem_euclid(n as i64) as usize].re.abs();
    let mejor = (lo..=hi).max_by(|x, y| at(*x).total_cmp(&at(*y)))?;
    let pico = at(mejor);
    // Contra el mayor de los demás picos (fuera de sus ecos cercanos) y el fondo
    let otro = (lo..=hi).filter(|l| (l - mejor).abs() > 240).map(at).fold(0.0, f64::max);
    let fondo = ((lo..=hi).map(|l| at(l).powi(2)).sum::<f64>() / (hi - lo + 1) as f64).sqrt();
    if pico <= 0.0 || otro <= 0.0 {
        return None;
    }
    let (r1, r2) = (pico / otro, pico / fondo);
    let conf = (((r1 - 1.2) / 1.3).clamp(0.0, 1.0) * ((r2 - 4.0) / 6.0).clamp(0.0, 1.0)).sqrt();
    let (p, q) = (at(mejor - 1), at(mejor + 1));
    let fino = if p + q < 2.0 * pico { 0.5 * (p - q) / (p - 2.0 * pico + q) } else { 0.0 };
    Some(Medida { ms: (mejor as f64 + fino) * 1000.0 / R8, confianza: conf })
}

/// De varias medidas, la que comparten la mayoría (±8 ms).
fn acuerdo(m: &[Medida]) -> Option<Medida> {
    let buenas: Vec<&Medida> = m.iter().filter(|x| x.confianza >= 0.25).collect();
    let mut grupo: Vec<f64> = buenas.iter().map(|x| buenas.iter().filter(|y| (y.ms - x.ms).abs() <= 8.0).map(|y| y.ms).collect::<Vec<_>>()).max_by_key(|g| g.len())?;
    if grupo.len() < 3 || grupo.len() * 2 <= buenas.len() {
        return None;
    }
    grupo.sort_by(f64::total_cmp);
    let ms = grupo[grupo.len() / 2];
    let c = buenas.iter().filter(|x| (x.ms - ms).abs() <= 8.0).map(|x| x.confianza).sum::<f64>() / grupo.len() as f64;
    Some(Medida { ms, confianza: c })
}

struct Fin;
impl Drop for Fin {
    fn drop(&mut self) {
        MIDIENDO.store(false, Ordering::SeqCst);
        *MEZCLA.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

fn mide(mic: &str, tope: Duration) -> Result<Medida, String> {
    if mic.trim().is_empty() {
        return Err("Elige antes el micrófono de la webcam".into());
    }
    if MIDIENDO.swap(true, Ordering::SeqCst) {
        return Err("Ya se está midiendo".into());
    }
    let _fin = Fin;
    *MEZCLA.lock().unwrap_or_else(|e| e.into_inner()) = Some(Oido::new(RATE));
    let base = Instant::now();
    let web: Arc<Mutex<Option<Oido>>> = Arc::default();
    let (w, failed) = (web.clone(), Arc::new(AtomicBool::new(false)));
    // La frecuencia se sabe al abrir: lo que llegue antes no cuenta
    let (_abierta, rate) = crate::engine::open_reference(mic, move |frames: &[f32], ch: usize| {
        let ahora = Instant::now();
        if let Some(o) = w.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            o.mete(frames.chunks_exact(ch.max(1)).map(|f| f.iter().sum::<f32>() / f.len() as f32), ahora);
        }
    }, failed.clone())?;
    *web.lock().unwrap_or_else(|e| e.into_inner()) = Some(Oido::new(rate as f64));
    let (n, mut medidas) = ((VENTANA_S * R8) as usize, Vec::new());
    let (mut hubo_mezcla, mut hubo_web, mut voz) = (false, false, false);
    while base.elapsed() < tope {
        std::thread::sleep(Duration::from_millis(1000));
        if failed.load(Ordering::SeqCst) {
            return Err("Se ha perdido la conexión con el micrófono de la webcam".into());
        }
        let desde = base.elapsed().as_secs_f64() - VENTANA_S - 0.3;
        let a = MEZCLA.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|o| { hubo_mezcla |= o.total > 0; o.tramo(base, desde, n) });
        let b = web.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|o| { hubo_web |= o.sig.iter().any(|v| v.abs() > 1e-4); o.tramo(base, desde, n) });
        let (Some(a), Some(b)) = (a, b) else { continue };
        if !activo(&a) || !activo(&b) {
            continue;
        }
        voz = true;
        medidas.extend(desfase(&a, &b, -300.0, 1500.0));
        if let Some(m) = acuerdo(&medidas) {
            return Ok(m);
        }
    }
    Err(if !hubo_mezcla {
        "No llega sonido a Streaming: enciende la emisión de vídeo o revisa el bus".into()
    } else if !hubo_web {
        "El micrófono de la webcam no da señal: mira que no esté silenciado en el sistema".into()
    } else if !voz {
        "No se oye voz: habla con el micro abierto mientras mide".into()
    } else {
        "La medida no es clara: habla más cerca de la webcam, sin altavoces sonando".to_string()
    })
}

/// Mide (con alguien hablando) cuánto va el micro de la webcam por detrás de la mezcla.
#[tauri::command]
pub async fn avsync_measure(mic_id: String, secs: u32) -> Result<Medida, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let r = mide(&mic_id, Duration::from_secs(secs.clamp(8, 60) as u64));
        crate::perflog::note(&match &r {
            Ok(m) => format!("Sincronía webcam: {:.0} ms (confianza {:.0} %)", m.ms, m.confianza * 100.0),
            Err(e) => format!("Sincronía webcam: {e}"),
        });
        r
    })
    .await
    .map_err(|e| e.to_string())?
}

// ------------------------------------------------------------ la palmada

/// Fotogramas alrededor de una palmada, con lo que llega cada uno después de
/// oírse en el micro de la webcam.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Palmada {
    pub fotos: Vec<Foto>,
    /// El que parece el del golpe
    pub sugerida: usize,
}
#[derive(Serialize, Clone, Debug)]
pub struct Foto {
    pub ms: f64,
    /// data:image/jpeg
    pub img: String,
}

const BLOQUE: usize = 40; // 5 ms a 8 kHz
/// Muestra donde empieza el primer golpe seco: 20 dB de golpe sobre lo de antes.
fn golpe(x: &[f32]) -> Option<usize> {
    let e: Vec<f64> = x
        .chunks_exact(BLOQUE)
        .scan(0.0f32, |ant, c| {
            Some(c.iter().map(|v| { let d = *v - *ant; *ant = *v; (d as f64).powi(2) }).sum::<f64>() / BLOQUE as f64)
        })
        .collect();
    (60..e.len()).find_map(|i| {
        let mut antes = e[i - 60..i - 1].to_vec();
        antes.sort_by(f64::total_cmp);
        // Por encima del fondo y también de lo más fuerte que acaba de sonar (una voz)
        if e[i] < 1e-5 || e[i] < antes[antes.len() / 2] * 100.0 || e[i] < antes[antes.len() - 3] * 12.0 {
            return None;
        }
        // Principio exacto dentro del bloque
        let pico = x[i * BLOQUE..(i + 1) * BLOQUE].iter().fold(0.0f32, |a, v| a.max(v.abs()));
        (i * BLOQUE..(i + 1) * BLOQUE).find(|k| x[*k].abs() > pico * 0.3)
    })
}

/// Las manos corren y se paran en seco al juntarse: el último fotograma antes de la mayor frenada.
fn frenada(mov: &[f64]) -> usize {
    (1..mov.len()).max_by(|a, b| (mov[a - 1] - mov[*a]).total_cmp(&(mov[b - 1] - mov[*b]))).map(|k| k - 1).unwrap_or(0)
}

fn mueve(a: &[u8], b: &[u8]) -> f64 {
    a.iter().zip(b).step_by(4).map(|(x, y)| (*x as f64 - *y as f64).abs()).filter(|d| *d > 12.0).sum::<f64>() / a.len().max(1) as f64
}

const ANTES_S: f64 = 0.1;
const DESPUES_S: f64 = 1.0;

fn palmada(mic: &str, tope: Duration) -> Result<Palmada, String> {
    if mic.trim().is_empty() {
        return Err("Elige antes el micrófono de la webcam".into());
    }
    let base = Instant::now();
    let web: Arc<Mutex<Option<Oido>>> = Arc::default();
    let (w, failed) = (web.clone(), Arc::new(AtomicBool::new(false)));
    let (_abierta, rate) = crate::engine::open_reference(mic, move |frames: &[f32], ch: usize| {
        let ahora = Instant::now();
        if let Some(o) = w.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            o.mete(frames.chunks_exact(ch.max(1)).map(|f| f.iter().sum::<f32>() / f.len() as f32), ahora);
        }
    }, failed.clone())?;
    *web.lock().unwrap_or_else(|e| e.into_inner()) = Some(Oido::new(rate as f64));
    let mut mirilla = crate::vrender::Mirilla::abre();
    let mut fotos: VecDeque<(f64, Vec<u8>)> = VecDeque::new();
    let (mut camara, mut oyo, mut cuando, mut miro) = (false, false, None::<f64>, 0.0);
    while base.elapsed() < tope {
        std::thread::sleep(Duration::from_millis(3));
        if failed.load(Ordering::SeqCst) {
            return Err("Se ha perdido la conexión con el micrófono de la webcam".into());
        }
        let t = base.elapsed().as_secs_f64();
        if let Some((f, cam)) = mirilla.nuevo() {
            if cam {
                camara = true;
                fotos.push_back((t, f));
            }
            while fotos.front().map(|f| t - f.0 > 4.0).unwrap_or(false) {
                fotos.pop_front();
            }
        }
        if let Some(g) = cuando {
            if t > g + DESPUES_S {
                break;
            }
        } else if t - miro > 0.1 {
            miro = t;
            // El clic del ratón al pulsar el botón no cuenta
            if let Some(o) = web.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                oyo |= o.sig.iter().any(|v| v.abs() > 1e-4);
                let (n, desde) = ((1.5 * R8) as usize, t - 1.6);
                if desde > 0.8 {
                    if let Some(k) = o.tramo(base, desde, n).and_then(|x| golpe(&x)) {
                        cuando = Some(desde + k as f64 / R8);
                    }
                }
            }
        }
    }
    let Some(g) = cuando else {
        return Err(if !oyo {
            "El micrófono de la webcam no da señal: mira que no esté silenciado en el sistema"
        } else {
            "No he oído la palmada: dala fuerte, cerca de la webcam y sin hablar"
        }.into());
    };
    if !camara {
        return Err("La webcam no está en PGM: ponla (con AUTO, abre HABLAR), enciende la emisión de vídeo y repite".into());
    }
    let v: Vec<&(f64, Vec<u8>)> = fotos.iter().filter(|f| f.0 >= g - ANTES_S && f.0 <= g + DESPUES_S).collect();
    if v.len() < 6 {
        return Err("Llegan muy pocas imágenes de la webcam: mira la carga del equipo y repite".into());
    }
    let mov: Vec<f64> = (0..v.len()).map(|i| if i == 0 { 0.0 } else { mueve(&v[i - 1].1, &v[i].1) }).collect();
    let (tw, th) = (crate::vrender::Mirilla::W as u16, crate::vrender::Mirilla::H as u16);
    let mut out = Vec::new();
    for (t, f) in &v {
        let mut j = Vec::new();
        jpeg_encoder::Encoder::new(&mut j, 72).encode(f, tw, th, jpeg_encoder::ColorType::Rgb).map_err(|e| e.to_string())?;
        out.push(Foto { ms: (t - g) * 1000.0, img: format!("data:image/jpeg;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &j)) });
    }
    Ok(Palmada { sugerida: frenada(&mov), fotos: out })
}

/// Espera una palmada ante la cámara y devuelve las imágenes de ese momento.
#[tauri::command]
pub async fn avsync_palmada(mic_id: String) -> Result<Palmada, String> {
    tauri::async_runtime::spawn_blocking(move || palmada(&mic_id, Duration::from_secs(15))).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Azar(u64);
    impl Azar {
        fn n(&mut self) -> f64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 as f64 / u64::MAX as f64) * 2.0 - 1.0
        }
    }
    /// Algo parecido a una voz: sílabas de ruido filtrado con un tono que se mueve.
    fn voz(n: usize, semilla: u64) -> Vec<f64> {
        let mut r = Azar(semilla);
        let (mut lp, mut fase, mut f0, mut env, mut meta) = (0.0, 0.0f64, 120.0, 0.0, 0.0);
        (0..n)
            .map(|i| {
                if i % 1200 == 0 {
                    meta = if r.n() > -0.3 { 0.3 + 0.7 * r.n().abs() } else { 0.0 };
                    f0 = 110.0 + 40.0 * r.n();
                }
                env += (meta - env) * 0.004;
                fase += f0 / R8;
                let pulso = if fase >= 1.0 { fase -= 1.0; 6.0 } else { 0.0 };
                lp += 0.55 * (pulso + 0.35 * r.n() - lp);
                lp * env * 0.12
            })
            .collect()
    }
    /// Lo que oye la webcam: la voz con sala, otro timbre y ruido.
    fn sala(x: &[f64], retardo: usize, ruido: f64, semilla: u64) -> Vec<f32> {
        let mut r = Azar(semilla);
        let ecos: Vec<(usize, f64)> = (0..60).map(|k| (20 + (r.n().abs() * 1600.0) as usize, 0.35 * r.n() * (-(k as f64) / 25.0).exp())).collect();
        let mut ant = 0.0;
        (0..x.len())
            .map(|i| {
                let v = |d: usize| if i >= d { x[i - d] } else { 0.0 };
                let s = v(retardo) + ecos.iter().map(|(d, g)| g * v(retardo + d)).sum::<f64>();
                let y = s - 0.6 * ant;
                ant = s;
                (0.3 * y + ruido * r.n()) as f32
            })
            .collect()
    }

    #[test]
    fn encuentra_el_desfase_con_sala_ruido_y_musica_que_la_webcam_no_oye() {
        let n = (VENTANA_S * R8) as usize;
        for (k, ms) in [(1u64, 0.0), (2, 45.0), (3, 142.0), (4, 380.0), (5, 900.0)] {
            let v = voz(n, 77 + k);
            let musica = voz(n, 999 + k);
            let mezcla: Vec<f32> = v.iter().zip(&musica).map(|(a, m)| (a + 0.35 * m) as f32).collect();
            let web = sala(&v, (ms * R8 / 1000.0) as usize, 0.002, 5 + k);
            let m = desfase(&mezcla, &web, -300.0, 1500.0).unwrap();
            assert!((m.ms - ms).abs() < 2.0 && m.confianza >= 0.25, "{ms}: {m:?}");
        }
    }

    #[test]
    fn la_palmada_se_distingue_de_la_voz() {
        let n = (1.5 * R8) as usize;
        for k in 0..20u64 {
            let mut x: Vec<f32> = sala(&voz(n, 40 + k), 0, 0.002, k + 1).iter().map(|v| v * 0.5).collect();
            assert_eq!(golpe(&x), None, "voz {k}");
            let mut r = Azar(k + 9);
            // Golpe en silencio (se ha callado para darlo)
            for v in x.iter_mut().skip(4000) {
                *v = (0.002 * r.n()) as f32;
            }
            for i in 0..400 {
                x[9000 + i] += (0.7 * r.n() * (-(i as f64) / 60.0).exp()) as f32;
            }
            let g = golpe(&x).unwrap() as i64;
            assert!((g - 9000).abs() <= 16, "{k}: {g}");
        }
    }

    #[test]
    fn la_frenada_es_el_momento_del_golpe() {
        assert_eq!(frenada(&[0.0, 0.1, 0.6, 1.4, 2.2, 0.3, 0.9, 0.7, 0.1]), 4);
        assert_eq!(frenada(&[]), 0);
    }

    #[test]
    fn dos_sonidos_distintos_no_dan_medida() {
        let n = (VENTANA_S * R8) as usize;
        let mut ms = Vec::new();
        for k in 0..12u64 {
            let a: Vec<f32> = voz(n, 10 + k).iter().map(|v| *v as f32).collect();
            let b = sala(&voz(n, 500 + k), 300, 0.002, k + 1);
            ms.extend(desfase(&a, &b, -300.0, 1500.0));
        }
        assert_eq!(acuerdo(&ms), None, "{ms:?}");
    }

    #[test]
    fn acuerdo_de_la_mayoria() {
        let m = |ms: f64| Medida { ms, confianza: 0.6 };
        assert_eq!(acuerdo(&[m(140.0), m(142.0)]), None);
        assert_eq!(acuerdo(&[m(140.0), m(700.0), m(142.0), m(145.0)]).unwrap().ms, 142.0);
        assert_eq!(acuerdo(&[m(140.0), m(300.0), m(142.0), m(301.0), m(500.0), m(700.0), m(141.0)]), None);
    }

    #[test]
    fn la_hora_sale_bien_aunque_los_bloques_lleguen_a_trompicones() {
        // La webcam, 120 ms tarde, a 44,1 kHz y en bloques de 1024 con retrasos al azar
        let base = Instant::now();
        let seg = 8.0;
        let v = voz((seg * R8) as usize, 42);
        let en = |t: f64| v.get((t * R8) as usize).copied().unwrap_or(0.0) as f32;
        let mut r = Azar(9);
        let mut mete = |rate: f64, bloque: usize, tarde: f64| {
            let mut o = Oido::new(rate);
            let mut k = 0usize;
            while ((k + bloque) as f64) < seg * rate {
                let llega = (k + bloque) as f64 / rate + tarde + 0.012 * r.n().abs();
                o.mete((k..k + bloque).map(|i| en(i as f64 / rate)), base + Duration::from_secs_f64(llega));
                k += bloque;
            }
            o
        };
        let (a, b) = (mete(48_000.0, 480, 0.0), mete(44_100.0, 1024, 0.120));
        let n = (VENTANA_S * R8) as usize;
        let m = desfase(&a.tramo(base, 1.5, n).unwrap(), &b.tramo(base, 1.5, n).unwrap(), -300.0, 1500.0).unwrap();
        assert!((m.ms - 120.0).abs() < 4.0, "{m:?}");
        assert!(a.tramo(base, 7.0, n).is_none());
    }

    fn pcm(n: usize, f: impl Fn(usize) -> i16) -> Vec<u8> {
        (0..n).flat_map(|i| { let v = f(i).to_le_bytes(); [v[0], v[1], v[0], v[1]] }).collect()
    }
    fn izq(b: &[u8]) -> Vec<i16> {
        b.chunks_exact(4).map(|f| i16::from_le_bytes([f[0], f[1]])).collect()
    }

    #[test]
    fn retrasa_exacto_y_sin_retardo_no_toca_nada() {
        let mut d = Retardo { cur: 0.0, ..Default::default() };
        let x = pcm(5000, |i| (i * 7 % 9001) as i16);
        assert_eq!(d.aplica(&x, 0.0, false), x);
        let mut d = Retardo { cur: 480.0, ..Default::default() };
        let y = izq(&[d.aplica(&x[..8000], 480.0, false), d.aplica(&x[8000..], 480.0, false)].concat());
        assert!(y[..480].iter().all(|v| *v == 0));
        assert_eq!(y[480..], izq(&x)[..4520]);
    }

    #[test]
    fn corrige_poco_a_poco_o_de_golpe_sin_chasquido() {
        let tono = |i: usize| ((i as f64 * std::f64::consts::TAU * 200.0 / RATE).sin() * 12000.0) as i16;
        let x = pcm(48_000 * 3, tono);
        let salta = |y: &[i16]| y.windows(2).map(|w| (w[1] as i32 - w[0] as i32).abs()).max().unwrap();
        let normal = salta(&izq(&x));
        let mut d = Retardo { cur: 0.0, ..Default::default() };
        d.aplica(&x[..40_000], 0.0, false);
        let y = izq(&d.aplica(&x, 480.0, false));
        assert_eq!(d.cur, 480.0); // 10 ms en 2,5 s
        assert!(salta(&y[..]) <= normal + 40, "{}", salta(&y));
        let y = izq(&d.aplica(&x, 9_000.0, true));
        assert!(salta(&y) <= normal + 60 && d.cur == 9_000.0 && d.fundido.is_none(), "{}", salta(&y));
    }

    #[test]
    fn el_ajuste_se_limita() {
        let c = |measured_ms, trim_ms, enabled| Cfg { enabled, mic_id: "x".into(), measured_ms, trim_ms };
        assert_eq!(avsync_config(c(142.0, 30.0, true), true), 172.0);
        assert_eq!(avsync_config(c(20.0, -80.0, true), true), 0.0);
        assert_eq!(avsync_config(c(1900.0, 400.0, true), true), MAX_MS);
        assert_eq!(avsync_config(c(f64::NAN, 0.0, true), true), 0.0);
        assert_eq!(avsync_config(c(142.0, 0.0, false), true), 0.0);
    }
}
