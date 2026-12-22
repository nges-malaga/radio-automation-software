//! Procesado para FM, para el equipo que alimenta el emisor.
//!
//! Tres modos (`FmConfig::modo`):
//!   - "off": el audio tal cual llega del estudio (como siempre).
//!   - "lr":  L/R listo para un emisor con entrada de audio: limitador con
//!            preénfasis (50/75 µs), recortador y filtro de 15 kHz (protege el
//!            piloto de 19 kHz). El preénfasis lo puede poner el emisor (salida
//!            plana) o este equipo (salida ya preenfatizada).
//!   - "mpx": la señal compuesta para un emisor con entrada MPX: lo anterior
//!            más el codificador estéreo (piloto 19 kHz, subportadora 38 kHz) y,
//!            si se quiere, RDS (57 kHz: nombre de la emisora y lo que suena).
//!            Necesita una tarjeta a 192 kHz.

use std::f64::consts::PI;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct FmConfig {
    /// "off" | "lr" | "mpx"
    pub modo: String,
    /// Constante de preénfasis: 50 (Europa) o 75 (América)
    pub preenfasis_us: u32,
    /// Solo en "lr": "emisor" (lo pone el emisor: salida plana) o "receptor"
    pub preenfasis_en: String,
    /// Empuje hacia el limitador (dB): más = más fuerte y más comprimido
    pub empuje_db: f32,
    /// Nivel de salida tras el procesado (dB), para calibrar con el emisor
    pub salida_db: f32,
    /// MPX: estéreo (false = mono, sin piloto)
    pub estereo: bool,
    /// MPX: nivel del piloto en % (8–10 lo normal)
    pub piloto_pct: f32,
    pub rds: bool,
    /// Código PI en hexadecimal (4 cifras), lo asigna la autoridad
    pub rds_pi: String,
    /// Nombre (PS), 8 caracteres; vacío = el de la emisora
    pub rds_ps: String,
    /// Radiotexto con lo que suena
    pub rds_rt: bool,
    /// Tipo de programa (PTY 0–31; 10 = pop, 0 = sin definir)
    pub rds_pty: u8,
    /// RDS en % de la desviación (3–5 lo normal)
    pub rds_pct: f32,
    /// Hora (CT, grupo 4A) cada minuto
    pub rds_ct: bool,
    /// RT+ (artista y título por separado, grupos 3A + 11A)
    pub rds_rtplus: bool,
}

impl Default for FmConfig {
    fn default() -> Self {
        Self {
            modo: "off".into(),
            preenfasis_us: 50,
            preenfasis_en: "emisor".into(),
            empuje_db: 0.0,
            salida_db: 0.0,
            estereo: true,
            piloto_pct: 9.0,
            rds: false,
            rds_pi: String::new(),
            rds_ps: String::new(),
            rds_rt: true,
            rds_pty: 0,
            rds_pct: 4.0,
            rds_ct: true,
            rds_rtplus: true,
        }
    }
}

impl FmConfig {
    pub fn is_mpx(&self) -> bool {
        self.modo == "mpx"
    }
    pub fn is_off(&self) -> bool {
        self.modo != "lr" && self.modo != "mpx"
    }
}

/// Lo que dice el RDS (lo actualiza el hilo de «ahora suena»).
#[derive(Clone, Default)]
pub struct RdsTexto {
    pub ps: String,
    pub rt: String,
    /// RT+: (inicio, longitud) del título y del artista dentro de `rt`, en caracteres
    pub titulo: Option<(usize, usize)>,
    pub artista: Option<(usize, usize)>,
    /// Desfase de la hora local respecto a UTC, en minutos (para el CT)
    pub utc_offset_min: i32,
}
pub static RDS_TEXTO: Mutex<RdsTexto> =
    Mutex::new(RdsTexto { ps: String::new(), rt: String::new(), titulo: None, artista: None, utc_offset_min: 0 });

#[cfg(test)]
pub fn set_rds_texto(ps: &str, rt: &str) {
    let mut t = RDS_TEXTO.lock().unwrap_or_else(|e| e.into_inner());
    t.ps = ps.to_string();
    t.rt = rt.to_string();
    t.titulo = None;
    t.artista = None;
}

pub fn set_rds(t: RdsTexto) {
    *RDS_TEXTO.lock().unwrap_or_else(|e| e.into_inner()) = t;
}

/// Grupo 4A (hora y fecha): `utc_ms` en epoch y el desfase local en minutos.
pub fn ct_group(pi: u16, tp_pty: u16, utc_ms: i64, offset_min: i32) -> [u16; 4] {
    let secs = utc_ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let mjd = (days + 40_587) as u32;
    let hour = (sod / 3600) as u32;
    let min = ((sod % 3600) / 60) as u32;
    let half_hours = (offset_min.unsigned_abs() / 30).min(31);
    let sign = (offset_min < 0) as u32;
    let b = (4 << 12) | tp_pty | ((mjd >> 15) & 0x3) as u16;
    let c = (((mjd & 0x7FFF) << 1) | ((hour >> 4) & 1)) as u16;
    let d = (((hour & 0xF) << 12) | (min << 6) | (sign << 5) | half_hours) as u16;
    [pi, b, c, d]
}

/// Identificador de aplicación de RT+ y su grupo (11A).
pub const RTPLUS_AID: u16 = 0x4BD7;
const RTPLUS_GROUP: u16 = 11;
const RTP_TITLE: u16 = 1;
const RTP_ARTIST: u16 = 4;

/// Grupo 3A: anuncia que RT+ va en los grupos 11A.
pub fn rtplus_announce(pi: u16, tp_pty: u16) -> [u16; 4] {
    let b = (3 << 12) | tp_pty | (RTPLUS_GROUP << 1);
    [pi, b, 0x0000, RTPLUS_AID]
}

/// Grupo 11A con las dos etiquetas (título y artista).
pub fn rtplus_tags(pi: u16, tp_pty: u16, toggle: bool, running: bool, t1: Option<(usize, usize)>, t2: Option<(usize, usize)>) -> [u16; 4] {
    let (ty1, s1, l1) = match t1 {
        Some((s, l)) if l > 0 && s < 64 => (RTP_TITLE, s as u16, (l.min(64 - s) - 1) as u16),
        _ => (0, 0, 0),
    };
    let (ty2, s2, l2) = match t2 {
        Some((s, l)) if l > 0 && s < 64 => (RTP_ARTIST, s as u16, (l.min(32).min(64 - s) - 1) as u16),
        _ => (0, 0, 0),
    };
    let b = (RTPLUS_GROUP << 12) | tp_pty | ((toggle as u16) << 4) | ((running as u16) << 3) | ((ty1 >> 3) & 0x7);
    let c = ((ty1 & 0x7) << 13) | ((s1 & 0x3F) << 7) | ((l1 & 0x3F) << 1) | ((ty2 >> 5) & 1);
    let d = ((ty2 & 0x1F) << 11) | ((s2 & 0x3F) << 5) | (l2 & 0x1F);
    [pi, b, c, d]
}

// ------------------------------------------------------------ filtros

/// Biquad (forma directa II transpuesta).
#[derive(Clone, Copy, Default)]
struct Bq {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Bq {
    fn run(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// Primer orden (1 + s/wz)/(1 + s/wp) por bilineal con las dos frecuencias
/// precompensadas. Preénfasis: cero en 1/(2πτ), polo arriba. Desénfasis: al revés.
fn shelf(rate: f64, fz: f64, fp: f64) -> Bq {
    let k = |f: f64| (PI * f / rate).tan();
    let (wz, wp) = (k(fz), k(fp));
    // H(z) con s = (1 - z^-1)/(1 + z^-1) (escala 1, las w ya llevan tan)
    let b0 = (1.0 + 1.0 / wz) / (1.0 + 1.0 / wp);
    let b1 = (1.0 - 1.0 / wz) / (1.0 + 1.0 / wp);
    let a1 = (1.0 - 1.0 / wp) / (1.0 + 1.0 / wp);
    Bq { b0, b1, b2: 0.0, a1, a2: 0.0, z1: 0.0, z2: 0.0 }
}

fn pole_freq(rate: f64) -> f64 {
    // El polo del preénfasis, por encima de la banda pero por debajo de Nyquist.
    (rate * 0.42).min(21_000.0)
}

fn bessel_i0(x: f64) -> f64 {
    let mut sum = 1.0;
    let mut term = 1.0;
    let y = x * x / 4.0;
    for k in 1..50 {
        term *= y / (k as f64 * k as f64);
        sum += term;
        if term < 1e-12 * sum {
            break;
        }
    }
    sum
}

/// Paso bajo FIR (ventana de Kaiser). `fc` = corte, `beta` ~ 7 (70 dB).
pub fn kaiser_lowpass(rate: f64, fc: f64, taps: usize, beta: f64) -> Vec<f64> {
    let n = taps | 1;
    let m = (n - 1) as f64 / 2.0;
    let wc = fc / rate;
    let i0b = bessel_i0(beta);
    let mut h: Vec<f64> = (0..n)
        .map(|i| {
            let x = i as f64 - m;
            let sinc = if x == 0.0 { 2.0 * wc } else { (2.0 * PI * wc * x).sin() / (PI * x) };
            let r = x / m;
            sinc * bessel_i0(beta * (1.0 - r * r).max(0.0).sqrt()) / i0b
        })
        .collect();
    let s: f64 = h.iter().sum();
    for v in &mut h {
        *v /= s;
    }
    h
}

/// FIR estéreo con línea de retardo circular duplicada (sin módulo en el bucle).
struct Fir {
    h: Vec<f32>,
    buf: Vec<[f32; 2]>,
    pos: usize,
}

impl Fir {
    fn new(h: &[f64]) -> Self {
        let n = h.len();
        Self { h: h.iter().map(|&v| v as f32).collect(), buf: vec![[0.0; 2]; n * 2], pos: 0 }
    }
    fn run(&mut self, x: [f32; 2]) -> [f32; 2] {
        let n = self.h.len();
        self.pos = if self.pos == 0 { n - 1 } else { self.pos - 1 };
        self.buf[self.pos] = x;
        self.buf[self.pos + n] = x;
        let w = &self.buf[self.pos..self.pos + n];
        let (mut l, mut r) = (0.0f32, 0.0f32);
        for (c, s) in self.h.iter().zip(w) {
            l += c * s[0];
            r += c * s[1];
        }
        [l, r]
    }
}

// ------------------------------------------------------------ procesador L/R

/// Limitador con anticipación (el pico se ve venir y la ganancia ya ha bajado).
struct Limiter {
    look: usize,
    delay: Vec<[f64; 2]>,
    peaks: Vec<f64>,
    pos: usize,
    gain: f64,
    release: f64,
    ceiling: f64,
}

impl Limiter {
    fn new(rate: f64, ceiling: f64) -> Self {
        let look = (rate * 0.004) as usize + 1;
        Self {
            look,
            delay: vec![[0.0; 2]; look],
            peaks: vec![0.0; look],
            pos: 0,
            gain: 1.0,
            release: (-1.0 / (rate * 0.15)).exp(),
            ceiling,
        }
    }
    fn run(&mut self, x: [f64; 2]) -> [f64; 2] {
        let out = self.delay[self.pos];
        self.delay[self.pos] = x;
        self.peaks[self.pos] = x[0].abs().max(x[1].abs());
        self.pos = (self.pos + 1) % self.look;
        // Pico de lo que viene en los próximos ms (ventana corta: barato)
        let peak = self.peaks.iter().cloned().fold(0.0, f64::max);
        let want = if peak > self.ceiling { self.ceiling / peak } else { 1.0 };
        self.gain = if want < self.gain { want } else { want + (self.gain - want) * self.release };
        [out[0] * self.gain, out[1] * self.gain]
    }
}

/// Cadena común: empuje → preénfasis → limitador → recortador → 15 kHz.
/// Devuelve la señal preenfatizada y limitada a ±1 (aprox.).
pub struct FmProc {
    drive: f64,
    pre: [Bq; 2],
    lim: Limiter,
    lp: Fir,
    de: Option<[Bq; 2]>,
    out_gain: f32,
}

/// Techo del limitador/recortador (deja sitio al rebote del filtro de 15 kHz).
const TECHO: f64 = 0.92;

impl FmProc {
    /// `deemph_out`: deshacer el preénfasis a la salida (el emisor lo pone).
    pub fn new(rate: u32, cfg: &FmConfig, deemph_out: bool, out_db: f32) -> Self {
        let rate = rate as f64;
        let tau = if cfg.preenfasis_us == 75 { 75e-6 } else { 50e-6 };
        let fz = 1.0 / (2.0 * PI * tau);
        let fp = pole_freq(rate);
        // Corte a 15,5 kHz con transición hasta ~17,5: a 19 kHz, más de 60 dB.
        let taps = ((rate / 48_000.0) * 131.0).round() as usize;
        let h = kaiser_lowpass(rate, 16_200.0, taps.max(63), 7.0);
        Self {
            drive: 10f64.powf(cfg.empuje_db.clamp(-12.0, 18.0) as f64 / 20.0),
            pre: [shelf(rate, fz, fp); 2],
            lim: Limiter::new(rate, TECHO),
            lp: Fir::new(&h),
            de: deemph_out.then(|| [shelf(rate, fp, fz); 2]),
            out_gain: 10f32.powf(out_db.clamp(-24.0, 12.0) / 20.0),
        }
    }

    pub fn run(&mut self, l: f32, r: f32) -> (f32, f32) {
        let x = [l as f64 * self.drive, r as f64 * self.drive];
        let p = [self.pre[0].run(x[0]), self.pre[1].run(x[1])];
        let m = self.lim.run(p);
        let c = [m[0].clamp(-TECHO, TECHO), m[1].clamp(-TECHO, TECHO)];
        let f = self.lp.run([c[0] as f32, c[1] as f32]);
        let (mut a, mut b) = (f[0] as f64, f[1] as f64);
        if let Some(de) = self.de.as_mut() {
            a = de[0].run(a);
            b = de[1].run(b);
        }
        ((a as f32) * self.out_gain, (b as f32) * self.out_gain)
    }
}

// ------------------------------------------------------------ RDS

/// Polinomio generador de RDS: x^10 + x^8 + x^7 + x^5 + x^4 + x^3 + 1
const RDS_POLY: u32 = 0x5B9;
const OFF_A: u32 = 0x0FC;
const OFF_B: u32 = 0x198;
const OFF_C: u32 = 0x168;
const OFF_D: u32 = 0x1B4;

/// Palabra de 26 bits: 16 de información + 10 de comprobación (con su offset).
pub fn rds_block(info: u16, offset: u32) -> u32 {
    let mut reg: u32 = 0;
    for i in (0..16).rev() {
        let bit = ((info >> i) & 1) as u32;
        let fb = ((reg >> 9) & 1) ^ bit;
        reg = (reg << 1) & 0x3FF;
        if fb == 1 {
            reg ^= RDS_POLY & 0x3FF;
        }
    }
    ((info as u32) << 10) | (reg ^ offset)
}

/// Juego de caracteres de RDS (EBU): ASCII tal cual; lo español, a su código.
pub fn rds_char(c: char) -> u8 {
    match c {
        ' '..='~' => c as u8,
        'á' => 0x80, 'à' => 0x81, 'é' => 0x82, 'è' => 0x83, 'í' => 0x84, 'ì' => 0x85, 'ó' => 0x86, 'ò' => 0x87,
        'ú' => 0x88, 'ù' => 0x89, 'Ñ' => 0x8A, 'Ç' => 0x8B, '¡' => 0x8E,
        'â' => 0x90, 'ä' => 0x91, 'ê' => 0x92, 'ë' => 0x93, 'î' => 0x94, 'ï' => 0x95, 'ô' => 0x96, 'ö' => 0x97,
        'û' => 0x98, 'ü' => 0x99, 'ñ' => 0x9A, 'ç' => 0x9B,
        'Á' | 'À' | 'Â' | 'Ä' => b'A', 'É' | 'È' | 'Ê' | 'Ë' => b'E', 'Í' | 'Ì' | 'Î' | 'Ï' => b'I',
        'Ó' | 'Ò' | 'Ô' | 'Ö' => b'O', 'Ú' | 'Ù' | 'Û' | 'Ü' => b'U', '¿' => b'?',
        '‘' | '’' | '´' => b'\'', '“' | '”' | '«' | '»' => b'"', '–' | '—' => b'-',
        _ => b' ',
    }
}

fn rds_text(s: &str, len: usize) -> Vec<u8> {
    let mut v: Vec<u8> = s.chars().map(rds_char).take(len).collect();
    v.resize(len, b' ');
    v
}

/// Genera la secuencia de bits: 0A (nombre), 2A (radiotexto), 4A (hora, cada
/// minuto) y 3A + 11A (RT+).
pub struct RdsBits {
    pi: u16,
    pty: u16,
    stereo: bool,
    ps: Vec<u8>,
    rt: Vec<u8>,
    /// Segmentos de 4 caracteres que hay que mandar (hasta el fin de texto)
    rt_segs: usize,
    rt_on: bool,
    ct_on: bool,
    rtp_on: bool,
    ab: bool,
    last_rt: String,
    tags: (Option<(usize, usize)>, Option<(usize, usize)>),
    rtp_toggle: bool,
    offset_min: i32,
    last_minute: i64,
    group: u32,
    ps_seg: u16,
    rt_seg: u16,
    /// Reloj (epoch ms) para el CT; en las pruebas se fija
    clock: fn() -> i64,
    bits: Vec<u8>,
    pos: usize,
}

impl RdsBits {
    pub fn new(cfg: &FmConfig) -> Self {
        let pi = u16::from_str_radix(cfg.rds_pi.trim().trim_start_matches("0x"), 16).unwrap_or(0xE000);
        Self {
            pi,
            pty: (cfg.rds_pty.min(31)) as u16,
            stereo: cfg.estereo,
            ps: rds_text("", 8),
            rt: rds_text("", 64),
            rt_segs: 16,
            rt_on: cfg.rds_rt,
            ct_on: cfg.rds_ct,
            rtp_on: cfg.rds_rt && cfg.rds_rtplus,
            ab: false,
            last_rt: String::new(),
            tags: (None, None),
            rtp_toggle: false,
            offset_min: 0,
            last_minute: -1,
            group: 0,
            ps_seg: 0,
            rt_seg: 0,
            clock: crate::ntpclock::now_ms,
            bits: Vec::new(),
            pos: 0,
        }
    }

    fn refresh(&mut self) {
        let Ok(t) = RDS_TEXTO.try_lock() else { return };
        self.ps = rds_text(&t.ps, 8);
        self.offset_min = t.utc_offset_min;
        if t.rt != self.last_rt {
            self.last_rt = t.rt.clone();
            self.rt = rds_text(&t.rt, 64);
            let n = t.rt.chars().count().min(64);
            if n < 64 {
                self.rt[n] = 0x0D; // fin del texto
            }
            self.rt_segs = ((n + 1).div_ceil(4)).clamp(1, 16);
            self.rt_seg = 0;
            self.ab = !self.ab; // los receptores borran el texto anterior
            self.tags = (t.titulo, t.artista);
            self.rtp_toggle = !self.rtp_toggle; // cambio de canción
        }
    }

    fn next_group(&mut self) -> [u16; 4] {
        let g = self.group;
        self.group = self.group.wrapping_add(1);
        if g % 4 == 0 {
            self.refresh();
        }
        let tp_pty = self.pty << 5;
        // Hora: en cuanto empieza un minuto nuevo.
        if self.ct_on {
            let now = (self.clock)();
            let minute = now.div_euclid(60_000);
            if minute != self.last_minute {
                let first = self.last_minute < 0;
                self.last_minute = minute;
                // Al arrancar no se manda a mitad de minuto: espera al siguiente.
                if !first {
                    return ct_group(self.pi, tp_pty, minute * 60_000, self.offset_min);
                }
            }
        }
        // Ciclo de 16 grupos (~1,4 s): nombre, radiotexto y, al final, RT+.
        let k = g % 16;
        let rtp = self.rtp_on && self.tags != (None, None);
        if k == 15 && rtp {
            return if (g / 16) % 2 == 0 {
                rtplus_tags(self.pi, tp_pty, self.rtp_toggle, true, self.tags.0, self.tags.1)
            } else {
                rtplus_announce(self.pi, tp_pty)
            };
        }
        let es_ps = !self.rt_on || matches!(k, 0..=3 | 8..=11);
        if es_ps {
            let seg = self.ps_seg;
            self.ps_seg = (self.ps_seg + 1) % 4;
            // DI: el bit d0 (estéreo) va en el segmento 3
            let di = if seg == 3 && self.stereo { 1 } else { 0 };
            let b = tp_pty | (1 << 3) /* música */ | (di << 2) | seg;
            let c = 0xE0CD; // sin frecuencias alternativas
            let d = ((self.ps[seg as usize * 2] as u16) << 8) | self.ps[seg as usize * 2 + 1] as u16;
            [self.pi, b, c, d]
        } else {
            let seg = self.rt_seg;
            self.rt_seg = (self.rt_seg + 1) % self.rt_segs as u16;
            let b = (2 << 12) | tp_pty | ((self.ab as u16) << 4) | seg;
            let i = seg as usize * 4;
            let c = ((self.rt[i] as u16) << 8) | self.rt[i + 1] as u16;
            let d = ((self.rt[i + 2] as u16) << 8) | self.rt[i + 3] as u16;
            [self.pi, b, c, d]
        }
    }

    pub fn next_bit(&mut self) -> u8 {
        if self.pos >= self.bits.len() {
            let g = self.next_group();
            self.bits.clear();
            for (info, off) in g.iter().zip([OFF_A, OFF_B, OFF_C, OFF_D]) {
                let w = rds_block(*info, off);
                for i in (0..26).rev() {
                    self.bits.push(((w >> i) & 1) as u8);
                }
            }
            self.pos = 0;
        }
        let b = self.bits[self.pos];
        self.pos += 1;
        b
    }
}

/// Banda base de RDS: bits diferenciales en bifase, con el filtrado de la norma.
struct RdsWave {
    bits: RdsBits,
    /// Pulso bifase filtrado, muestreado a RES puntos por bit, de -SPAN a +SPAN bits
    pulse: Vec<f32>,
    /// Símbolos (+1/-1) vigentes, el más reciente al final
    syms: Vec<f32>,
    prev: u8,
    /// Posición dentro del bit actual (0..1)
    phase: f64,
    step: f64,
}

const RES: usize = 256;
const SPAN: usize = 3;

impl RdsWave {
    fn new(rate: f64, cfg: &FmConfig) -> Self {
        // Respuesta del filtro de la norma: H(f) = cos(π f Td / 4) para f < 2/Td.
        // h(t) = ∫ H(f) cos(2π f t) df (numérico); el pulso bifase es h(t) - h(t - Td/2).
        let td = 1.0;
        let h = |t: f64| -> f64 {
            let n = 400;
            let fmax = 2.0 / td;
            let df = fmax / n as f64;
            (0..n).map(|k| {
                let f = (k as f64 + 0.5) * df;
                (PI * f * td / 4.0).cos() * (2.0 * PI * f * t).cos() * df
            }).sum::<f64>() * 2.0
        };
        let total = 2 * SPAN * RES;
        let mut pulse: Vec<f64> = (0..total)
            .map(|i| {
                let t = i as f64 / RES as f64 - SPAN as f64;
                h(t + 0.25) - h(t - 0.25) // centrado en el bit
            })
            .collect();
        let peak = pulse.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        for v in &mut pulse {
            *v /= peak;
        }
        Self {
            bits: RdsBits::new(cfg),
            pulse: pulse.into_iter().map(|v| v as f32).collect(),
            syms: vec![0.0; 2 * SPAN + 1],
            prev: 0,
            phase: 0.0,
            step: 1187.5 / rate,
        }
    }

    fn next(&mut self) -> f32 {
        self.phase += self.step;
        if self.phase >= 1.0 {
            self.phase -= 1.0;
            let b = self.bits.next_bit();
            let d = b ^ self.prev;
            self.prev = d;
            self.syms.remove(0);
            self.syms.push(if d == 1 { 1.0 } else { -1.0 });
        }
        // El símbolo k (contando hacia atrás desde el último) está centrado en -k bits.
        let mut acc = 0.0f32;
        for (k, s) in self.syms.iter().rev().enumerate() {
            let t = self.phase + k as f64 - 0.5; // tiempo respecto al centro de ese símbolo
            let idx = ((t + SPAN as f64) * RES as f64) as isize;
            if idx >= 0 && (idx as usize) < self.pulse.len() {
                acc += s * self.pulse[idx as usize];
            }
        }
        acc
    }
}

// ------------------------------------------------------------ MPX

/// Factor de sobremuestreo del MPX (48 kHz de audio → 192 kHz).
pub const MPX_UP: usize = 4;
pub const MPX_RATE: u32 = 192_000;
pub const MPX_AUDIO_RATE: u32 = 48_000;

/// Interpolador ×4 polifásico (paso bajo a 192 kHz con corte por debajo de 19 kHz).
struct Interp {
    phases: Vec<Vec<f32>>,
    hist: Vec<[f32; 2]>,
    pos: usize,
    len: usize,
}

impl Interp {
    fn new() -> Self {
        let h = kaiser_lowpass(MPX_RATE as f64, 16_800.0, 4 * 64 + 1, 8.0);
        let len = h.len().div_ceil(MPX_UP);
        let phases = (0..MPX_UP)
            .map(|p| (0..len).map(|k| h.get(k * MPX_UP + p).map(|&v| (v * MPX_UP as f64) as f32).unwrap_or(0.0)).collect())
            .collect();
        Self { phases, hist: vec![[0.0; 2]; len * 2], pos: 0, len }
    }
    fn push(&mut self, x: [f32; 2]) {
        self.pos = if self.pos == 0 { self.len - 1 } else { self.pos - 1 };
        self.hist[self.pos] = x;
        self.hist[self.pos + self.len] = x;
    }
    fn get(&self, phase: usize) -> [f32; 2] {
        let w = &self.hist[self.pos..self.pos + self.len];
        let (mut l, mut r) = (0.0f32, 0.0f32);
        for (c, s) in self.phases[phase].iter().zip(w) {
            l += c * s[0];
            r += c * s[1];
        }
        [l, r]
    }
}

pub struct Mpx {
    proc: FmProc,
    interp: Interp,
    sub: usize,
    /// Tablas de un periodo exacto: 192 muestras = 19 ciclos de 19 kHz
    s1: Vec<f32>,
    s2: Vec<f32>,
    s3: Vec<f32>,
    n: usize,
    stereo: bool,
    pilot: f32,
    rds_level: f32,
    rds: Option<RdsWave>,
    audio: f32,
    out_gain: f32,
}

impl Mpx {
    pub fn new(cfg: &FmConfig) -> Self {
        let n = 192;
        let tab = |m: f64| -> Vec<f32> { (0..n).map(|i| (2.0 * PI * m * 19.0 * i as f64 / n as f64).sin() as f32).collect() };
        let pilot = if cfg.estereo { (cfg.piloto_pct.clamp(0.0, 12.0) / 100.0) as f32 } else { 0.0 };
        let rds_level = if cfg.rds { (cfg.rds_pct.clamp(0.0, 10.0) / 100.0) as f32 } else { 0.0 };
        Self {
            proc: FmProc::new(MPX_AUDIO_RATE, cfg, false, 0.0),
            interp: Interp::new(),
            sub: 0,
            s1: tab(1.0),
            s2: tab(2.0),
            s3: tab(3.0),
            n: 0,
            stereo: cfg.estereo,
            pilot,
            rds_level,
            rds: cfg.rds.then(|| RdsWave::new(MPX_RATE as f64, cfg)),
            audio: (1.0 - pilot - rds_level).max(0.5) / TECHO as f32,
            out_gain: 10f32.powf(cfg.salida_db.clamp(-24.0, 12.0) / 20.0),
        }
    }

    /// Siguiente muestra MPX (192 kHz). `src` da el siguiente par de audio (48 kHz).
    pub fn next(&mut self, mut src: impl FnMut() -> (f32, f32)) -> f32 {
        if self.sub == 0 {
            let (l, r) = src();
            let (a, b) = self.proc.run(l, r);
            self.interp.push([a, b]);
        }
        let [l, r] = self.interp.get(self.sub);
        self.sub = (self.sub + 1) % MPX_UP;
        let i = self.n;
        self.n = (self.n + 1) % self.s1.len();
        let m = (l + r) * 0.5;
        let s = if self.stereo { (l - r) * 0.5 } else { 0.0 };
        let mut x = self.audio * (m + s * self.s2[i]) + self.pilot * self.s1[i];
        if let Some(rds) = self.rds.as_mut() {
            x += self.rds_level * rds.next() * self.s3[i];
        }
        x * self.out_gain
    }
}

/// Cadena de salida que va en el callback de la tarjeta.
pub enum Chain {
    Off,
    Lr(Box<FmProc>),
    Mpx(Box<Mpx>),
}

impl Chain {
    /// `card_rate`: la de la tarjeta (en MPX, 192 kHz).
    pub fn new(cfg: &FmConfig, card_rate: u32) -> Self {
        match cfg.modo.as_str() {
            "lr" => Chain::Lr(Box::new(FmProc::new(card_rate, cfg, cfg.preenfasis_en != "receptor", cfg.salida_db))),
            "mpx" => Chain::Mpx(Box::new(Mpx::new(cfg))),
            _ => Chain::Off,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn goertzel(x: &[f32], rate: f64, f: f64) -> f64 {
        let w = 2.0 * PI * f / rate;
        let c = 2.0 * w.cos();
        let (mut s1, mut s2) = (0.0f64, 0.0f64);
        for &v in x {
            let s = v as f64 + c * s1 - s2;
            s2 = s1;
            s1 = s;
        }
        ((s1 * s1 + s2 * s2 - c * s1 * s2).sqrt()) * 2.0 / x.len() as f64
    }

    fn sine(f: f64, rate: f64, amp: f64, i: usize) -> f32 {
        (amp * (2.0 * PI * f * i as f64 / rate).sin()) as f32
    }

    #[test]
    fn rds_checkword_divides() {
        // Comprobación independiente: división larga del bloque sin offset.
        for &(info, off) in &[(0x1234u16, OFF_A), (0xE0CD, OFF_C), (0x0000, OFF_B), (0xFFFF, OFF_D)] {
            let w = rds_block(info, off) ^ off;
            let mut rem = w as u64;
            let g = (1u64 << 10) | RDS_POLY as u64;
            for i in (10..26).rev() {
                if rem & (1 << i) != 0 {
                    rem ^= g << (i - 10);
                }
            }
            assert_eq!(rem, 0, "info {info:04x}");
        }
        assert_eq!(rds_block(0, OFF_A), OFF_A);
    }

    #[test]
    fn rds_grupos_y_texto() {
        set_rds_texto("NGRADIO", "Canción de prueba");
        let cfg = FmConfig { rds: true, rds_pi: "E2A1".into(), rds_ct: false, ..Default::default() };
        let mut b = RdsBits::new(&cfg);
        let g0 = b.next_group();
        assert_eq!(g0[0], 0xE2A1);
        assert_eq!(g0[1] >> 12, 0, "grupo 0A");
        assert_eq!(g0[3], u16::from_be_bytes([b'N', b'G']));
        for _ in 0..3 {
            b.next_group();
        }
        let g4 = b.next_group();
        assert_eq!(g4[1] >> 12, 2, "grupo 2A");
        assert_eq!(g4[2], u16::from_be_bytes([b'C', b'a']));
        assert_eq!(g4[3], u16::from_be_bytes([b'n', b'c']));
        assert_eq!(rds_char('ó'), 0x86);
        assert_eq!(rds_char('ñ'), 0x9A);
    }

    #[test]
    fn lr_corta_por_encima_de_15k_y_no_pasa_del_techo() {
        let rate = 48_000.0;
        let cfg = FmConfig { modo: "lr".into(), preenfasis_en: "receptor".into(), empuje_db: 12.0, ..Default::default() };
        let mut p = FmProc::new(48_000, &cfg, false, 0.0);
        let mut out = Vec::new();
        for i in 0..96_000 {
            // Tono fuerte de 1 kHz + algo a 19 kHz que no debe salir
            let x = sine(1000.0, rate, 0.9, i) + sine(19_000.0, rate, 0.3, i);
            let (l, _) = p.run(x, x);
            out.push(l);
        }
        let tail = &out[48_000..];
        let peak = tail.iter().fold(0.0f32, |m, v| m.max(v.abs()));
        assert!(peak < 1.0, "pico {peak}");
        let a1k = goertzel(tail, rate, 1000.0);
        let a19 = goertzel(tail, rate, 19_000.0);
        assert!(20.0 * (a19 / a1k).log10() < -55.0, "19 kHz a {} dB", 20.0 * (a19 / a1k).log10());
    }

    #[test]
    fn mpx_piloto_estereo_y_rds() {
        let cfg = FmConfig { modo: "mpx".into(), rds: true, rds_pi: "E2A1".into(), rds_ct: false, ..Default::default() };
        let mut m = Mpx::new(&cfg);
        let mut i = 0usize;
        let mut out = Vec::new();
        // Solo canal izquierdo a 1 kHz: tiene que aparecer la subportadora (37 y 39 kHz)
        for _ in 0..(192_000 * 2) {
            out.push(m.next(|| {
                let v = sine(1000.0, 48_000.0, 0.5, i);
                i += 1;
                (v, 0.0)
            }));
        }
        let t = &out[96_000..];
        let rate = 192_000.0;
        let pilot = goertzel(t, rate, 19_000.0);
        assert!((pilot - 0.09).abs() < 0.005, "piloto {pilot}");
        let mono = goertzel(t, rate, 1000.0);
        let lsb = goertzel(t, rate, 37_000.0);
        let usb = goertzel(t, rate, 39_000.0);
        assert!(mono > 0.1, "mono {mono}");
        // L sola: S = M, y cada banda lateral lleva la mitad
        assert!((lsb / mono - 0.5).abs() < 0.08 && (usb / mono - 0.5).abs() < 0.08, "S {lsb} {usb} vs {mono}");
        // RDS: se demodula con la tercera armónica del piloto (misma fase) por tramos de medio bit.
        let s3: Vec<f64> = (0..192).map(|k| (2.0 * PI * 57.0 * k as f64 / 192.0).sin()).collect();
        let tramo = 80;
        let cs: Vec<f64> = t.chunks(tramo).enumerate().map(|(j, c)| c.iter().enumerate().map(|(k, &v)| v as f64 * s3[(j * tramo + k) % 192]).sum::<f64>() * 2.0 / c.len() as f64).collect();
        let rms = (cs.iter().map(|v| v * v).sum::<f64>() / cs.len() as f64).sqrt();
        assert!(rms > 0.015 && rms < 0.045, "RDS demodulado {rms}");
        let peak = t.iter().fold(0.0f32, |a, v| a.max(v.abs()));
        assert!(peak <= 1.05, "MPX sin pasarse: {peak}");
        // Nada en la zona entre 15 y 19 kHz ni entre 53 y 54 (sin rebotes del audio)
        let hueco = goertzel(t, rate, 17_000.0);
        assert!(hueco < 0.002, "17 kHz {hueco}");
    }

    #[test]
    fn rds_se_puede_decodificar() {
        // Se demodula el MPX, se leen los símbolos bifase y se deshace el
        // diferencial: tienen que salir los mismos bits que genera RdsBits.
        let cfg = FmConfig { modo: "mpx".into(), rds: true, rds_pi: "E2A1".into(), rds_ct: false, ..Default::default() };
        let mut m = Mpx::new(&cfg);
        set_rds_texto("NGRADIO", "Canción de prueba");
        let mut esperado = RdsBits::new(&cfg);
        let step = 1187.5 / MPX_RATE as f64;
        let nbits = 600usize;
        let total = ((nbits as f64 + 3.0) / step) as usize;
        let s3: Vec<f64> = (0..192).map(|k| (2.0 * PI * 57.0 * k as f64 / 192.0).sin()).collect();
        let x: Vec<f64> = (0..total).map(|n| m.next(|| (0.0, 0.0)) as f64 * s3[n % 192] * 2.0).collect();
        // Media móvil centrada (quita lo de 114 kHz y el ruido)
        let w = 24usize;
        let y: Vec<f64> = (0..total).map(|n| {
            let a = n.saturating_sub(w / 2);
            let b = (n + w / 2).min(total - 1);
            x[a..=b].iter().sum::<f64>() / (b - a + 1) as f64
        }).collect();
        let mut prev = 0u8;
        let mut errores = 0;
        for j in 0..nbits {
            let c = (j as f64 + 1.5) / step;
            let q = 0.25 / step;
            let v = y[(c - q) as usize] - y[(c + q) as usize];
            let d = (v > 0.0) as u8;
            let b = d ^ prev;
            prev = d;
            if b != esperado.next_bit() {
                errores += 1;
            }
        }
        assert_eq!(errores, 0, "bits mal: {errores} de {nbits}");
    }

    #[test]
    fn ct_codifica_fecha_y_hora() {
        // 2026-12-22 19:05 UTC, España en invierno (+60 min)
        let ms = 1_797_966_300_000i64; // comprobado abajo
        let g = ct_group(0xE2A1, 10 << 5, ms, 60);
        assert_eq!(g[1] >> 12, 4);
        assert_eq!(g[1] & (1 << 11), 0, "versión A");
        let mjd = (((g[1] & 3) as u32) << 15) | (g[2] >> 1) as u32;
        let hour = (((g[2] & 1) as u32) << 4) | (g[3] >> 12) as u32;
        let min = ((g[3] >> 6) & 0x3F) as u32;
        let off = (g[3] & 0x1F) as i32 * if g[3] & 0x20 != 0 { -30 } else { 30 };
        // MJD 61396 = 22-12-2026 (51544 era el 1-1-2000; 9852 días después)
        assert_eq!(mjd, 51_544 + 9_852);
        assert_eq!((hour, min, off), (19, 5, 60));
        assert_eq!(ms / 86_400_000, 20_809, "22-12-2026 en días desde 1970");
        // Desfase negativo (América): signo y medias horas
        let g2 = ct_group(0, 0, ms, -300);
        assert_eq!(g2[3] & 0x3F, 0x20 | 10);
    }

    #[test]
    fn ct_se_manda_al_cambiar_de_minuto() {
        use std::sync::atomic::{AtomicI64, Ordering::Relaxed};
        static T: AtomicI64 = AtomicI64::new(0);
        T.store(1_797_966_300_000 + 30_000, Relaxed);
        let cfg = FmConfig { rds: true, rds_pi: "E2A1".into(), ..Default::default() };
        let mut b = RdsBits::new(&cfg);
        b.clock = || T.load(Relaxed);
        // A mitad de minuto no se manda (al arrancar)
        for _ in 0..20 {
            assert_ne!(b.next_group()[1] >> 12, 4);
        }
        T.store(1_797_966_360_000 + 40, Relaxed);
        let g = b.next_group();
        assert_eq!(g[1] >> 12, 4, "en el minuto nuevo va el CT");
        assert_eq!((g[3] >> 6) & 0x3F, 6);
        for _ in 0..20 {
            assert_ne!(b.next_group()[1] >> 12, 4, "solo una vez por minuto");
        }
    }

    #[test]
    fn rtplus_marca_titulo_y_artista() {
        let rt = "Marcos Witt - Tu fidelidad";
        set_rds(RdsTexto { ps: "NGRADIO".into(), rt: rt.into(), titulo: Some((14, 12)), artista: Some((0, 11)), utc_offset_min: 60 });
        let cfg = FmConfig { rds: true, rds_pi: "E2A1".into(), rds_ct: false, ..Default::default() };
        let mut b = RdsBits::new(&cfg);
        let grupos: Vec<[u16; 4]> = (0..64).map(|_| b.next_group()).collect();
        let anuncio = grupos.iter().find(|g| g[1] >> 12 == 3).expect("hay 3A");
        assert_eq!(anuncio[3], RTPLUS_AID);
        assert_eq!(anuncio[1] & 0x1F, 11 << 1, "en los grupos 11A");
        let t = grupos.iter().find(|g| g[1] >> 12 == 11).expect("hay 11A");
        let ty1 = (((t[1] & 7) as u16) << 3) | (t[2] >> 13);
        let s1 = (t[2] >> 7) & 0x3F;
        let l1 = ((t[2] >> 1) & 0x3F) + 1;
        let ty2 = (((t[2] & 1) as u16) << 5) | (t[3] >> 11);
        let s2 = (t[3] >> 5) & 0x3F;
        let l2 = (t[3] & 0x1F) + 1;
        assert_eq!((ty1, s1, l1), (1, 14, 12));
        assert_eq!((ty2, s2, l2), (4, 0, 11));
        assert_ne!(t[1] & (1 << 3), 0, "running");
        let chars: Vec<char> = rt.chars().collect();
        assert_eq!(chars[14..26].iter().collect::<String>(), "Tu fidelidad");
        // El radiotexto solo manda los segmentos necesarios (26 + fin = 7)
        let segs: std::collections::BTreeSet<u16> = grupos.iter().filter(|g| g[1] >> 12 == 2).map(|g| g[1] & 0xF).collect();
        assert_eq!(segs.len(), 7);
    }

    #[test]
    fn mono_sin_piloto() {
        let cfg = FmConfig { modo: "mpx".into(), estereo: false, ..Default::default() };
        let mut m = Mpx::new(&cfg);
        let out: Vec<f32> = (0..96_000).map(|_| m.next(|| (0.1, -0.1))).collect();
        assert!(goertzel(&out[48_000..], 192_000.0, 19_000.0) < 1e-4);
    }
}
