//! Procesadores de dinamica del motor nativo: nivelador, compresor y
//! limitador de salida. Todo a 48 kHz, estereo entrelazado.

use serde::Deserialize;

/// Nivelador automatico (igual que el de la mesa web), al estilo de un
/// «rider»: solo actua cuando la entrada pasa el umbral del detector.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct LevelerCfg {
    pub enabled: bool,
    pub target_lufs: f64,
    /// Subida maxima (dB)
    pub max_gain_db: f64,
    /// Bajada maxima (dB); si falta, la misma que la subida
    pub max_cut_db: Option<f64>,
    /// Por debajo de esta sonoridad (corto plazo, LUFS) no mide ni corrige
    pub detector_db: f64,
    /// "slow" o "fast"
    pub speed: String,
    /// Con la entrada por debajo del umbral: "hold" (mantiene) o "return" (vuelve a 0 dB)
    pub idle: String,
}

impl Default for LevelerCfg {
    fn default() -> Self {
        LevelerCfg {
            enabled: false,
            target_lufs: -16.0,
            max_gain_db: 9.0,
            max_cut_db: None,
            detector_db: -40.0,
            speed: "slow".into(),
            idle: "hold".into(),
        }
    }
}

/// Compresor clasico (umbral, ratio, ataque, relajacion, ganancia de salida).
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct CompressorCfg {
    pub enabled: bool,
    pub threshold_db: f64,
    pub ratio: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
    pub makeup_db: f64,
}

impl Default for CompressorCfg {
    fn default() -> Self {
        CompressorCfg { enabled: false, threshold_db: -18.0, ratio: 3.0, attack_ms: 10.0, release_ms: 200.0, makeup_db: 0.0 }
    }
}

/// Puerta de ruido: cierra el canal (lo baja `range_db`) cuando la señal
/// queda por debajo del umbral, para que un micrófono abierto sin nadie
/// hablando no meta el ruido de sala ni la voz del otro micro (que, subida
/// por el nivelador, se oye como eco).
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct GateCfg {
    pub enabled: bool,
    pub threshold_db: f64,
    /// Cuánto baja al cerrar (dB, positivo); 80 o más = silencio total
    pub range_db: f64,
    pub attack_ms: f64,
    pub hold_ms: f64,
    pub release_ms: f64,
}

impl Default for GateCfg {
    fn default() -> Self {
        GateCfg { enabled: false, threshold_db: -45.0, range_db: 30.0, attack_ms: 1.0, hold_ms: 250.0, release_ms: 300.0 }
    }
}

/// Puerta de ruido con histéresis (abre en el umbral, cierra 4 dB por
/// debajo), mantenimiento y rampas de ataque y relajación sin clics.
#[derive(Clone, Copy, Debug)]
pub struct Gate {
    open_lvl: f32,
    close_lvl: f32,
    floor: f32,
    env_decay: f32,
    att: f32,
    rel: f32,
    hold: u32,
    hold_left: u32,
    env: f32,
    gain: f32,
    open: bool,
    /// Pico de entrada (antes de la puerta) desde la última lectura, para la interfaz
    peak_in: f32,
}

impl Gate {
    pub fn new(cfg: &GateCfg) -> Option<Gate> {
        if !cfg.enabled {
            return None;
        }
        let rate = 48_000.0f32;
        let coef = |ms: f64| (-1.0 / (rate * (ms.max(0.05) as f32) / 1000.0)).exp();
        let thr = cfg.threshold_db.clamp(-80.0, 0.0) as f32;
        let range = cfg.range_db.clamp(0.0, 120.0) as f32;
        Some(Gate {
            open_lvl: 10f32.powf(thr / 20.0),
            close_lvl: 10f32.powf((thr - 4.0) / 20.0),
            floor: if range >= 80.0 { 0.0 } else { 10f32.powf(-range / 20.0) },
            env_decay: coef(10.0),
            att: coef(cfg.attack_ms),
            rel: coef(cfg.release_ms),
            hold: (rate * cfg.hold_ms.clamp(0.0, 5000.0) as f32 / 1000.0) as u32,
            hold_left: 0,
            env: 0.0,
            gain: if range >= 80.0 { 0.0 } else { 10f32.powf(-range / 20.0) },
            open: false,
            peak_in: 0.0,
        })
    }

    /// Sigue en el estado en que estaba (sin abrir y cerrar al tocar la mesa).
    pub fn carry(mut self, prev: Option<&Gate>) -> Gate {
        if let Some(p) = prev {
            self.env = p.env;
            self.gain = p.gain.max(self.floor);
            self.open = p.open;
            self.hold_left = p.hold_left.min(self.hold);
        }
        self
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    /// (pico de entrada, ganancia actual, abierta) y reinicia el pico.
    pub fn take_meter(&mut self) -> (f32, f32, bool) {
        let p = self.peak_in;
        self.peak_in = 0.0;
        (p, self.gain, self.open)
    }

    pub fn process(&mut self, buf: &mut [f32]) {
        for f in buf.chunks_exact_mut(2) {
            let lvl = f[0].abs().max(f[1].abs());
            self.peak_in = self.peak_in.max(lvl);
            self.env = if lvl > self.env { lvl } else { self.env * self.env_decay };
            if self.env >= self.open_lvl {
                self.open = true;
                self.hold_left = self.hold;
            } else if self.env < self.close_lvl {
                if self.hold_left > 0 {
                    self.hold_left -= 1;
                } else {
                    self.open = false;
                }
            }
            let target = if self.open { 1.0 } else { self.floor };
            let c = if target > self.gain { self.att } else { self.rel };
            self.gain = target + (self.gain - target) * c;
            f[0] *= self.gain;
            f[1] *= self.gain;
        }
    }
}

/// Biquad estereo (formulas RBJ).
#[derive(Clone, Copy, Default)]
pub struct Biquad {
    b: [f32; 3],
    a: [f32; 2],
    z: [[f32; 2]; 2],
}

impl Biquad {
    fn highpass(rate: f32, f0: f32, q: f32) -> Self {
        let w = 2.0 * std::f32::consts::PI * f0 / rate;
        let (sn, cs) = w.sin_cos();
        let alpha = sn / (2.0 * q);
        let a0 = 1.0 + alpha;
        Biquad {
            b: [(1.0 + cs) / 2.0 / a0, -(1.0 + cs) / a0, (1.0 + cs) / 2.0 / a0],
            a: [-2.0 * cs / a0, (1.0 - alpha) / a0],
            z: [[0.0; 2]; 2],
        }
    }

    fn highshelf(rate: f32, f0: f32, gain_db: f32) -> Self {
        let a = 10f32.powf(gain_db / 40.0);
        let w = 2.0 * std::f32::consts::PI * f0 / rate;
        let (sn, cs) = w.sin_cos();
        let alpha = sn / 2.0 * std::f32::consts::SQRT_2;
        let sa = 2.0 * a.sqrt() * alpha;
        let a0 = (a + 1.0) - (a - 1.0) * cs + sa;
        Biquad {
            b: [
                a * ((a + 1.0) + (a - 1.0) * cs + sa) / a0,
                -2.0 * a * ((a - 1.0) + (a + 1.0) * cs) / a0,
                a * ((a + 1.0) + (a - 1.0) * cs - sa) / a0,
            ],
            a: [2.0 * ((a - 1.0) - (a + 1.0) * cs) / a0, ((a + 1.0) - (a - 1.0) * cs - sa) / a0],
            z: [[0.0; 2]; 2],
        }
    }

    fn lowpass(rate: f32, f0: f32, q: f32) -> Self {
        let w = 2.0 * std::f32::consts::PI * f0 / rate;
        let (sn, cs) = w.sin_cos();
        let alpha = sn / (2.0 * q);
        let a0 = 1.0 + alpha;
        Biquad {
            b: [(1.0 - cs) / 2.0 / a0, (1.0 - cs) / a0, (1.0 - cs) / 2.0 / a0],
            a: [-2.0 * cs / a0, (1.0 - alpha) / a0],
            z: [[0.0; 2]; 2],
        }
    }

    /// Campana (EQ paramétrico, RBJ).
    fn peaking(rate: f32, f0: f32, q: f32, gain_db: f32) -> Self {
        let a = 10f32.powf(gain_db / 40.0);
        let w = 2.0 * std::f32::consts::PI * f0 / rate;
        let (sn, cs) = w.sin_cos();
        let alpha = sn / (2.0 * q);
        let a0 = 1.0 + alpha / a;
        Biquad {
            b: [(1.0 + alpha * a) / a0, -2.0 * cs / a0, (1.0 - alpha * a) / a0],
            a: [-2.0 * cs / a0, (1.0 - alpha / a) / a0],
            z: [[0.0; 2]; 2],
        }
    }

    fn allpass(rate: f32, f0: f32, q: f32) -> Self {
        let w = 2.0 * std::f32::consts::PI * f0 / rate;
        let (sn, cs) = w.sin_cos();
        let alpha = sn / (2.0 * q);
        let a0 = 1.0 + alpha;
        Biquad {
            b: [(1.0 - alpha) / a0, -2.0 * cs / a0, (1.0 + alpha) / a0],
            a: [-2.0 * cs / a0, (1.0 - alpha) / a0],
            z: [[0.0; 2]; 2],
        }
    }

    #[inline]
    fn tick(&mut self, ch: usize, x: f32) -> f32 {
        let z = &mut self.z[ch];
        let y = self.b[0] * x + z[0];
        z[0] = self.b[1] * x - self.a[0] * y + z[1];
        z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

/// Nivelador como el de la mesa web: mide la sonoridad (filtro K
/// simplificado) a corto plazo (0,4 s) para decidir si hay señal y a largo
/// plazo (3 s lento / 1 s rapido) para llevar la ganancia al objetivo, dentro
/// de los margenes de subida y bajada; detras, un limitador de pico.
/// Por debajo del umbral del detector no mide ni corrige: el ruido de sala o
/// un micro callado no se suben.
#[derive(Clone, Copy)]
pub struct Leveler {
    target_lufs: f32,
    max_up: f32,
    max_cut: f32,
    thr_on: f32,
    thr_off: f32,
    lt_tau: f32,
    up_rate: f32,
    down_rate: f32,
    idle_return: bool,
    hp: Biquad,
    shelf: Biquad,
    st: f32,
    ms: f32,
    primed: bool,
    active: bool,
    gain_db: f32,
    gain: f32,
    /// Atenuacion actual del limitador (1 = nada)
    lim: f32,
}

const ST_TAU: f32 = 0.4;

fn to_lufs(ms: f32) -> f32 {
    -0.691 + 10.0 * ms.max(1e-12).log10()
}

impl Leveler {
    pub fn new(cfg: &LevelerCfg) -> Option<Leveler> {
        if !cfg.enabled {
            return None;
        }
        let rate = 48_000.0;
        let fast = cfg.speed == "fast";
        let max_up = cfg.max_gain_db.clamp(0.0, 24.0) as f32;
        let thr = cfg.detector_db.clamp(-80.0, -10.0) as f32;
        Some(Leveler {
            target_lufs: cfg.target_lufs as f32,
            max_up,
            max_cut: cfg.max_cut_db.map(|v| v.clamp(0.0, 24.0) as f32).unwrap_or(max_up),
            thr_on: thr,
            thr_off: thr - 3.0,
            lt_tau: if fast { 1.0 } else { 3.0 },
            up_rate: if fast { 6.0 } else { 2.0 },
            down_rate: if fast { 15.0 } else { 6.0 },
            idle_return: cfg.idle == "return",
            hp: Biquad::highpass(rate, 38.0, 0.5),
            shelf: Biquad::highshelf(rate, 1500.0, 4.0),
            st: 0.0,
            ms: 0.0,
            primed: false,
            active: false,
            gain_db: 0.0,
            gain: 1.0,
            lim: 1.0,
        })
    }

    /// Conserva lo medido al rehacer la mesa (cambiar un fader no lo reinicia).
    pub fn carry(mut self, prev: Option<&Leveler>) -> Leveler {
        if let Some(p) = prev {
            self.hp.z = p.hp.z;
            self.shelf.z = p.shelf.z;
            self.st = p.st;
            self.ms = p.ms;
            self.primed = p.primed;
            self.active = p.active;
            self.gain_db = p.gain_db.clamp(-self.max_cut, self.max_up);
            self.gain = p.gain;
            self.lim = p.lim;
        }
        self
    }

    /// (sonoridad corto plazo, largo plazo, ganancia dB, actuando) para la pantalla.
    pub fn meter(&self) -> (f32, f32, f32, bool) {
        (to_lufs(self.st), if self.primed { to_lufs(self.ms) } else { -120.0 }, self.gain_db, self.active)
    }

    pub fn process(&mut self, buf: &mut [f32], frames: usize) {
        let mut sum = 0.0f32;
        for f in buf.chunks_exact(2) {
            let l = self.shelf.tick(0, self.hp.tick(0, f[0]));
            let r = self.shelf.tick(1, self.hp.tick(1, f[1]));
            sum += 0.5 * (l * l + r * r);
        }
        let inst = sum / frames.max(1) as f32;
        let dt = frames as f32 / 48_000.0;
        self.st += (1.0 - (-dt / ST_TAU).exp()) * (inst - self.st);
        let st_lufs = to_lufs(self.st);
        self.active = if self.active { st_lufs >= self.thr_off } else { st_lufs >= self.thr_on };
        if self.active {
            if !self.primed {
                self.ms = self.st;
                self.primed = true;
            } else {
                self.ms += (1.0 - (-dt / self.lt_tau).exp()) * (inst - self.ms);
            }
            let wanted = (self.target_lufs - to_lufs(self.ms)).clamp(-self.max_cut, self.max_up);
            let delta = wanted - self.gain_db;
            self.gain_db += if delta > 0.0 { delta.min(self.up_rate * dt) } else { delta.max(-self.down_rate * dt) };
        } else if self.idle_return {
            // Sin señal: vuelve despacio a 0 dB
            let d = -self.gain_db;
            self.gain_db += d.clamp(-1.5 * dt, 1.5 * dt);
        }
        // Rampa de ganancia en el bloque y limitador a -1 dBFS.
        let target = 10f32.powf(self.gain_db / 20.0);
        let step = (target - self.gain) / frames.max(1) as f32;
        let thr = 0.891;
        let release = (-1.0 / (0.12 * 48_000.0f32)).exp();
        let mut g = self.gain;
        for f in buf.chunks_exact_mut(2) {
            g += step;
            let l = f[0] * g;
            let r = f[1] * g;
            let peak = l.abs().max(r.abs());
            let need = if peak > thr { thr / peak } else { 1.0 };
            self.lim = if need < self.lim { need } else { need.min(1.0 - (1.0 - self.lim) * release) };
            f[0] = l * self.lim;
            f[1] = r * self.lim;
        }
        self.gain = target;
    }
}

#[cfg(test)]
mod leveler_tests {
    use super::*;

    fn tone(amp: f32, secs: f32, lv: &mut Leveler) -> f32 {
        let mut out = 0.0;
        let blocks = (secs * 48_000.0 / 480.0) as usize;
        let mut ph = 0.0f32;
        for _ in 0..blocks {
            let mut b = vec![0.0f32; 960];
            for f in b.chunks_exact_mut(2) {
                ph += 2.0 * std::f32::consts::PI * 1000.0 / 48_000.0;
                let v = amp * ph.sin();
                f[0] = v;
                f[1] = v;
            }
            lv.process(&mut b, 480);
            out = lv.gain_db;
        }
        out
    }

    #[test]
    fn rider_ignores_room_noise_below_detector() {
        let cfg = LevelerCfg { enabled: true, detector_db: -40.0, ..Default::default() };
        let mut lv = Leveler::new(&cfg).unwrap();
        // Ruido de sala a unos -50 LUFS: no debe subirlo
        let g = tone(0.003, 10.0, &mut lv);
        assert!(g.abs() < 0.01, "subió el ruido {g}");
        // Voz baja (~-26 LUFS): sube hacia el objetivo
        let g = tone(0.05, 10.0, &mut lv);
        assert!(g > 5.0, "no subió la voz {g}");
        // Vuelve el silencio: mantiene
        let held = tone(0.003, 5.0, &mut lv);
        assert!((held - g).abs() < 0.5);
    }

    #[test]
    fn idle_return_goes_back_to_unity() {
        let cfg = LevelerCfg { enabled: true, idle: "return".into(), ..Default::default() };
        let mut lv = Leveler::new(&cfg).unwrap();
        assert!(tone(0.05, 10.0, &mut lv) > 5.0);
        assert!(tone(0.0, 10.0, &mut lv).abs() < 0.1);
    }
}

/// Compresor de pico con rodilla suave (6 dB), detector estereo enlazado.
#[derive(Clone, Copy, Debug)]
pub struct Compressor {
    thr: f32,
    ratio: f32,
    att: f32,
    rel: f32,
    makeup: f32,
    /// Reduccion actual (dB, <= 0)
    gr_db: f32,
    /// Para la pantalla: pico de entrada y maxima reduccion desde la ultima lectura
    peak_in: f32,
    gr_max: f32,
}

impl Compressor {
    pub fn new(cfg: &CompressorCfg) -> Option<Compressor> {
        if !cfg.enabled {
            return None;
        }
        let rate = 48_000.0f32;
        let coef = |ms: f64| (-1.0 / (rate * (ms.max(0.1) as f32) / 1000.0)).exp();
        Some(Compressor {
            thr: cfg.threshold_db.clamp(-60.0, 0.0) as f32,
            ratio: cfg.ratio.clamp(1.0, 20.0) as f32,
            att: coef(cfg.attack_ms),
            rel: coef(cfg.release_ms),
            makeup: 10f32.powf(cfg.makeup_db.clamp(0.0, 24.0) as f32 / 20.0),
            gr_db: 0.0,
            peak_in: 0.0,
            gr_max: 0.0,
        })
    }

    pub fn carry(mut self, prev: Option<&Compressor>) -> Compressor {
        if let Some(p) = prev {
            self.gr_db = p.gr_db;
        }
        self
    }

    /// Reduccion de ganancia actual en dB (para mostrarla).
    pub fn reduction_db(&self) -> f32 {
        self.gr_db
    }

    /// (pico de entrada, maxima reduccion en dB) y reinicia ambos.
    pub fn take_meter(&mut self) -> (f32, f32) {
        let m = (self.peak_in, self.gr_max);
        self.peak_in = 0.0;
        self.gr_max = 0.0;
        m
    }

    pub fn process(&mut self, buf: &mut [f32]) {
        let knee = 6.0f32;
        let slope = 1.0 - 1.0 / self.ratio;
        for f in buf.chunks_exact_mut(2) {
            let peak = f[0].abs().max(f[1].abs()).max(1e-9);
            self.peak_in = self.peak_in.max(peak);
            let x = 20.0 * peak.log10();
            let over = x - self.thr;
            let want = if over <= -knee / 2.0 {
                0.0
            } else if over >= knee / 2.0 {
                -slope * over
            } else {
                let k = over + knee / 2.0;
                -slope * k * k / (2.0 * knee)
            };
            let c = if want < self.gr_db { self.att } else { self.rel };
            self.gr_db = want + c * (self.gr_db - want);
            self.gr_max = self.gr_max.min(self.gr_db);
            let g = 10f32.powf(self.gr_db / 20.0) * self.makeup;
            f[0] *= g;
            f[1] *= g;
        }
    }
}

/// Limitador de seguridad de cada salida: nada pasa de -1 dBFS (evita el
/// recorte duro de la tarjeta, que suena roto).
#[derive(Clone, Copy, Debug)]
pub struct Limiter {
    lim: f32,
}

impl Default for Limiter {
    fn default() -> Self {
        Limiter { lim: 1.0 }
    }
}

impl Limiter {
    pub fn process(&mut self, buf: &mut [f32]) {
        let thr = 0.891f32;
        let release = (-1.0 / (0.08 * 48_000.0f32)).exp();
        for f in buf.chunks_exact_mut(2) {
            let peak = f[0].abs().max(f[1].abs());
            let need = if peak > thr { thr / peak } else { 1.0 };
            self.lim = if need < self.lim { need } else { need.min(1.0 - (1.0 - self.lim) * release) };
            f[0] *= self.lim;
            f[1] *= self.lim;
        }
    }
}

#[cfg(test)]
mod gate_tests {
    use super::*;

    fn tone(frames: usize, amp: f32) -> Vec<f32> {
        (0..frames).flat_map(|i| {
            let v = amp * (i as f32 * 0.05).sin();
            [v, v]
        }).collect()
    }

    fn peak(b: &[f32]) -> f32 {
        b.iter().fold(0.0f32, |a, x| a.max(x.abs()))
    }

    #[test]
    fn gate_mutes_bleed_and_opens_for_voice() {
        let mut g = Gate::new(&GateCfg { enabled: true, ..GateCfg::default() }).unwrap();
        // Fuga del otro micro a -55 dBFS: queda 30 dB más baja.
        let mut quiet = tone(48_000, 10f32.powf(-55.0 / 20.0));
        g.process(&mut quiet);
        let tail = peak(&quiet[48_000..]);
        assert!(tail < 10f32.powf(-80.0 / 20.0), "la puerta no cerró: {tail}");
        // Voz a -20 dBFS: abre casi al momento.
        let mut voice = tone(4800, 0.1);
        g.process(&mut voice);
        assert!(peak(&voice[480..]) > 0.095, "la puerta no abrió");
        assert!(g.is_open());
        // Tras la voz, se mantiene abierta el tiempo de hold y luego cierra.
        let mut after = tone(48_000, 10f32.powf(-55.0 / 20.0));
        g.process(&mut after);
        assert!(!g.is_open());
        assert!(Gate::new(&GateCfg::default()).is_none());
    }
}

// ------------------------------------------------------------ maximizador

/// Maximizador (como el L1 de Waves): sube la señal hasta el umbral y la
/// limita «de ladrillo» con anticipación, sin pasar nunca del techo.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct MaximizerCfg {
    pub enabled: bool,
    /// Umbral (dB, <= 0): cuánto se empuja la señal contra el techo
    pub threshold_db: f64,
    /// Techo de salida (dBFS)
    pub ceiling_db: f64,
    /// Relajación (ms)
    pub release_ms: f64,
    /// Relajación automática según el programa (ARC)
    pub auto_release: bool,
    /// "single" (banda única, como el L1) o "multi" (5 bandas, como el L3)
    pub mode: String,
    /// Perfil del multibanda: "transparente", "radio", "urbano" o "hablado"
    pub profile: String,
}

impl Default for MaximizerCfg {
    fn default() -> Self {
        MaximizerCfg {
            enabled: false,
            threshold_db: -6.0,
            ceiling_db: -1.0,
            release_ms: 100.0,
            auto_release: true,
            mode: "single".into(),
            profile: "radio".into(),
        }
    }
}

/// Cortes entre las 5 bandas (Hz).
pub const MB_CROSS: [f32; 4] = [120.0, 500.0, 2000.0, 7000.0];

/// Perfil del multibanda: color (dB por banda), dónde empieza a limitar cada
/// banda respecto al techo (dB) y cuánto (ratio).
struct MbProfile {
    gain_db: [f32; 5],
    offset_db: [f32; 5],
    ratio: f32,
}

fn mb_profile(name: &str) -> MbProfile {
    match name {
        "transparente" => MbProfile { gain_db: [0.0; 5], offset_db: [4.0; 5], ratio: 2.5 },
        "urbano" => MbProfile { gain_db: [2.5, 0.5, 0.0, 1.0, 1.5], offset_db: [-2.0, -1.0, -1.0, -1.0, -1.0], ratio: 5.0 },
        "hablado" => MbProfile { gain_db: [-2.0, 0.0, 1.0, 2.0, 0.0], offset_db: [0.0, -1.0, -2.0, -2.0, 0.0], ratio: 4.0 },
        _ => MbProfile { gain_db: [1.0, 0.0, 0.0, 1.0, 1.0], offset_db: [0.0; 5], ratio: 4.0 },
    }
}

/// Filtro Linkwitz-Riley de 4.º orden (dos Butterworth en serie).
#[derive(Clone, Copy)]
struct Lr4 {
    a: Biquad,
    b: Biquad,
}

impl Lr4 {
    fn low(f: f32) -> Lr4 {
        Lr4 { a: Biquad::lowpass(48_000.0, f, std::f32::consts::FRAC_1_SQRT_2), b: Biquad::lowpass(48_000.0, f, std::f32::consts::FRAC_1_SQRT_2) }
    }
    fn high(f: f32) -> Lr4 {
        Lr4 { a: Biquad::highpass(48_000.0, f, std::f32::consts::FRAC_1_SQRT_2), b: Biquad::highpass(48_000.0, f, std::f32::consts::FRAC_1_SQRT_2) }
    }
    #[inline]
    fn tick(&mut self, ch: usize, x: f32) -> f32 {
        let y = self.a.tick(ch, x);
        self.b.tick(ch, y)
    }
}

/// Limitador de una banda (envolvente de pico, rodilla suave).
#[derive(Clone, Copy)]
struct BandComp {
    thr_db: f32,
    slope: f32,
    att: f32,
    rel: f32,
    gr_db: f32,
    gain: f32,
    gr_max: f32,
    /// Ganancia a la que va `gain` (al cambiar de ajuste, sin salto)
    gain_to: f32,
    /// El umbral se mide antes de la ganancia de la banda (compresor) o después (maximizador)
    pre: bool,
}

/// Las 5 bandas: se separan (con la fase igualada para que, sin limitar,
/// sumen exactamente la señal), se limita cada una y se vuelven a sumar.
#[derive(Clone)]
pub struct MultiBand {
    lp: [Lr4; 4],
    hp: [Lr4; 4],
    /// Igualación de fase: banda i pasa por los pasatodo de los cortes j > i
    ap: [[Option<Biquad>; 3]; 3],
    comp: [BandComp; 5],
}

impl MultiBand {
    fn new(cfg: &MaximizerCfg, ceiling_db: f32) -> MultiBand {
        let p = mb_profile(&cfg.profile);
        let att_ms = [15.0f32, 8.0, 4.0, 2.0, 1.0];
        let rel_ms = [400.0f32, 250.0, 150.0, 100.0, 80.0];
        let scale = if cfg.auto_release { 1.0 } else { (cfg.release_ms as f32 / 100.0).clamp(0.2, 5.0) };
        let coef = |ms: f32| (-1.0 / (ms.max(0.05) * 0.001 * 48_000.0)).exp();
        let mut comp = [BandComp { thr_db: 0.0, slope: 0.0, att: 0.0, rel: 0.0, gr_db: 0.0, gain: 1.0, gr_max: 0.0, gain_to: 1.0, pre: false }; 5];
        for (i, c) in comp.iter_mut().enumerate() {
            c.thr_db = ceiling_db - 8.0 + p.offset_db[i];
            c.slope = 1.0 - 1.0 / p.ratio;
            c.att = coef(att_ms[i]);
            c.rel = coef(rel_ms[i] * scale);
            c.gain = 10f32.powf(p.gain_db[i] / 20.0);
            c.gain_to = c.gain;
        }
        MultiBand::with(comp)
    }

    fn with(comp: [BandComp; 5]) -> MultiBand {
        let q = std::f32::consts::FRAC_1_SQRT_2;
        let mut ap: [[Option<Biquad>; 3]; 3] = [[None; 3]; 3];
        for (i, row) in ap.iter_mut().enumerate() {
            for (k, slot) in row.iter_mut().enumerate() {
                let j = i + 1 + k;
                if j < 4 {
                    *slot = Some(Biquad::allpass(48_000.0, MB_CROSS[j], q));
                }
            }
        }
        MultiBand { lp: MB_CROSS.map(Lr4::low), hp: MB_CROSS.map(Lr4::high), ap, comp }
    }

    /// Máxima reducción de cada banda desde la última lectura (dB, <= 0).
    fn take_gr(&mut self) -> [f32; 5] {
        let mut out = [0.0; 5];
        for (o, c) in out.iter_mut().zip(self.comp.iter_mut()) {
            *o = c.gr_max;
            c.gr_max = 0.0;
        }
        out
    }

    #[inline]
    fn tick(&mut self, x0: f32, x1: f32) -> (f32, f32) {
        let mut bands = [[0.0f32; 2]; 5];
        let mut rest = [x0, x1];
        for i in 0..4 {
            for ch in 0..2 {
                bands[i][ch] = self.lp[i].tick(ch, rest[ch]);
                rest[ch] = self.hp[i].tick(ch, rest[ch]);
            }
        }
        bands[4] = rest;
        for (i, row) in self.ap.iter_mut().enumerate() {
            for ap in row.iter_mut().flatten() {
                for ch in 0..2 {
                    bands[i][ch] = ap.tick(ch, bands[i][ch]);
                }
            }
        }
        let (mut y0, mut y1) = (0.0, 0.0);
        for (b, c) in bands.iter().zip(self.comp.iter_mut()) {
            c.gain += (c.gain_to - c.gain) * BAND_GLIDE;
            let l = b[0] * c.gain;
            let r = b[1] * c.gain;
            let pk = if c.pre { b[0].abs().max(b[1].abs()) } else { l.abs().max(r.abs()) }.max(1e-9);
            let over = 20.0 * pk.log10() - c.thr_db;
            // Rodilla suave de 6 dB
            let want = if over <= -3.0 {
                0.0
            } else if over >= 3.0 {
                -c.slope * over
            } else {
                let k = over + 3.0;
                -c.slope * k * k / 12.0
            };
            let co = if want < c.gr_db { c.att } else { c.rel };
            c.gr_db = want + co * (c.gr_db - want);
            if c.gr_db < c.gr_max {
                c.gr_max = c.gr_db;
            }
            let g = 10f32.powf(c.gr_db / 20.0);
            y0 += l * g;
            y1 += r * g;
        }
        (y0, y1)
    }
}

/// Paso por muestra de la ganancia de una banda (unos 40 ms hasta llegar).
const BAND_GLIDE: f32 = 1.0 / (0.04 * 48_000.0);

/// Una banda del compresor multibanda.
#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct BandCfg {
    pub threshold_db: f64,
    pub ratio: f64,
    /// Ganancia de la banda (dB), después de comprimir
    pub gain_db: f64,
}

impl Default for BandCfg {
    fn default() -> Self {
        BandCfg { threshold_db: -18.0, ratio: 2.0, gain_db: 0.0 }
    }
}

/// Compresor multibanda: las mismas 5 bandas del maximizador, cada una con
/// su umbral, su ratio y su ganancia.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct MultibandCfg {
    pub enabled: bool,
    pub bands: Vec<BandCfg>,
    pub attack_ms: f64,
    pub release_ms: f64,
}

impl Default for MultibandCfg {
    fn default() -> Self {
        MultibandCfg { enabled: false, bands: Vec::new(), attack_ms: 20.0, release_ms: 250.0 }
    }
}

/// Entra y sale mezclándose con la señal limpia (80 ms): una escena puede
/// ponerlo y quitarlo en antena sin chasquido.
#[derive(Clone)]
pub struct Multiband {
    mb: MultiBand,
    wet: f32,
    wet_to: f32,
}

impl Multiband {
    /// `prev`: el que sonaba. Apagado, sigue hasta terminar de irse.
    pub fn next(cfg: &MultibandCfg, prev: Option<&Multiband>) -> Option<Multiband> {
        if !cfg.enabled {
            return prev.filter(|p| p.wet > 0.0).map(|p| Multiband { wet_to: 0.0, ..p.clone() });
        }
        let coef = |ms: f64| (-1.0 / (ms.clamp(0.5, 3000.0) as f32 * 0.001 * 48_000.0)).exp();
        let mut comp = [BandComp { thr_db: 0.0, slope: 0.0, att: coef(cfg.attack_ms), rel: coef(cfg.release_ms), gr_db: 0.0, gain: 1.0, gr_max: 0.0, gain_to: 1.0, pre: true }; 5];
        for (i, c) in comp.iter_mut().enumerate() {
            let b = cfg.bands.get(i).copied().unwrap_or(BandCfg { ratio: 1.0, ..Default::default() });
            c.thr_db = b.threshold_db.clamp(-60.0, 0.0) as f32;
            c.slope = 1.0 - 1.0 / b.ratio.clamp(1.0, 20.0) as f32;
            c.gain_to = 10f32.powf(b.gain_db.clamp(-24.0, 12.0) as f32 / 20.0);
            c.gain = c.gain_to;
            if let Some(old) = prev.map(|p| &p.mb.comp[i]) {
                c.gain = old.gain;
                c.gr_db = old.gr_db;
            }
        }
        let mb = match prev {
            Some(p) => MultiBand { comp, ..p.mb.clone() },
            None => MultiBand::with(comp),
        };
        Some(Multiband { mb, wet: prev.map_or(0.0, |p| p.wet), wet_to: 1.0 })
    }

    pub fn take_gr(&mut self) -> [f32; 5] {
        self.mb.take_gr()
    }

    pub fn process(&mut self, buf: &mut [f32]) {
        if self.wet <= 0.0 && self.wet_to <= 0.0 {
            return;
        }
        let step = 1.0 / (0.08 * 48_000.0);
        for f in buf.chunks_exact_mut(2) {
            self.wet = if self.wet < self.wet_to { (self.wet + step).min(self.wet_to) } else { (self.wet - step).max(self.wet_to) };
            let (l, r) = self.mb.tick(f[0], f[1]);
            f[0] += (l - f[0]) * self.wet;
            f[1] += (r - f[1]) * self.wet;
        }
    }
}

#[cfg(test)]
mod multiband_tests {
    use super::*;

    /// «Hueco para la voz», el preset de src/fxPresets.ts.
    fn voice_gap() -> MultibandCfg {
        let b = |threshold_db, ratio, gain_db| BandCfg { threshold_db, ratio, gain_db };
        MultibandCfg { enabled: true, bands: vec![b(-20.0, 1.5, 0.0), b(-26.0, 2.0, -1.5), b(-34.0, 3.0, -3.0), b(-36.0, 3.0, -2.5), b(-30.0, 1.5, 0.0)], attack_ms: 15.0, release_ms: 300.0 }
    }

    /// Música de mentira: un tono por banda, con los niveles de una canción a −16 LUFS.
    fn song(n: usize, at: usize) -> Vec<f32> {
        let tones = [(70.0f32, -14.0f32), (250.0, -19.0), (1000.0, -22.0), (3500.0, -28.0), (10_000.0, -36.0)];
        (at..at + n).flat_map(|i| {
            let v: f32 = tones.iter().map(|(f, db)| 10f32.powf(db / 20.0) * (2.0 * std::f32::consts::PI * f * i as f32 / 48_000.0).sin()).sum();
            [v, v]
        }).collect()
    }

    /// Nivel (dB) de un tono dentro de la señal.
    fn level(b: &[f32], f: f32) -> f32 {
        let (mut re, mut im) = (0.0f64, 0.0f64);
        let n = b.len() / 2;
        for i in 0..n {
            let w = 2.0 * std::f64::consts::PI * f as f64 * i as f64 / 48_000.0;
            re += b[i * 2] as f64 * w.cos();
            im += b[i * 2] as f64 * w.sin();
        }
        20.0 * ((re.hypot(im) * 2.0 / n as f64).max(1e-9) as f32).log10()
    }

    #[test]
    fn voice_gap_lowers_speech_and_keeps_the_rest() {
        let mut m = Multiband::next(&voice_gap(), None).unwrap();
        let mut b = song(96_000, 0);
        m.process(&mut b);
        let (dry, wet) = (song(48_000, 48_000), &b[96_000..]);
        let d: Vec<f32> = [70.0, 250.0, 1000.0, 3500.0, 10_000.0].iter().map(|f| level(wet, *f) - level(&dry, *f)).collect();
        eprintln!("hueco para la voz (dB por banda): {d:.1?}");
        assert!(d[0] > -3.0 && d[4] > -2.0, "graves y brillo se quedan {d:?}");
        assert!(d[2] < -8.0 && d[2] > -14.0 && d[3] < -6.0, "la zona de la voz baja {d:?}");
    }

    #[test]
    fn goes_in_and_out_without_clicks() {
        let jump = |b: &[f32]| b.chunks_exact(2).map(|f| f[0]).collect::<Vec<_>>().windows(3).map(|w| (w[2] - 2.0 * w[1] + w[0]).abs()).fold(0.0f32, f32::max);
        let n = 480;
        let (mut all, mut m) = (Vec::new(), None::<Multiband>);
        for k in 0..200 {
            // Entra a los 0,5 s y sale al segundo y medio
            if k == 50 || k == 150 {
                m = Multiband::next(&MultibandCfg { enabled: k == 50, ..voice_gap() }, m.as_ref());
            }
            let mut b = song(n, k * n);
            if let Some(x) = m.as_mut() {
                x.process(&mut b);
            }
            all.extend(b);
        }
        let clean = jump(&song(96_000, 0));
        assert!(jump(&all) < clean * 1.1, "chasquido {} frente a {clean}", jump(&all));
        // Al salir del todo, la señal es exactamente la original, y ya no gasta
        let end = song(n, 199 * n);
        assert_eq!(&all[all.len() - n * 2..], &end[..]);
        assert!(Multiband::next(&MultibandCfg::default(), m.as_ref()).is_none());
    }

    #[test]
    fn flat_bands_do_not_colour() {
        let flat = MultibandCfg { enabled: true, bands: vec![BandCfg { ratio: 1.0, ..Default::default() }; 5], ..Default::default() };
        let mut b = song(96_000, 0);
        Multiband::next(&flat, None).unwrap().process(&mut b);
        for f in [70.0, 250.0, 1000.0, 3500.0, 10_000.0] {
            let d = level(&b[96_000..], f) - level(&song(48_000, 48_000), f);
            assert!(d.abs() < 0.2, "{f} Hz {d}");
        }
    }
}

/// Muestras de anticipación (1,3 ms a 48 kHz): lo que tarda en bajar antes del pico.
pub const MAX_LOOKAHEAD: usize = 64;

/// Limitador con anticipación: la ganancia necesaria en cada muestra
/// (techo / pico) se toma como el mínimo de una ventana de `MAX_LOOKAHEAD`,
/// se suaviza con una media de la misma ventana y se aplica a la señal
/// retrasada: así baja en rampa antes del pico y nunca lo deja pasar. La
/// subida es exponencial (relajación), más corta tras picos sueltos y más
/// larga con limitación continuada si va en automático.
#[derive(Clone)]
pub struct Maximizer {
    pre: f32,
    ceil: f32,
    release_ms: f32,
    auto: bool,
    delay: Vec<f32>,
    need: Vec<f32>,
    mins: Vec<f32>,
    mins_sum: f64,
    pos: usize,
    gain: f32,
    /// Atenuación media (dB, para la relajación automática)
    avg_gr: f32,
    // Pantalla
    peak_in: f32,
    peak_out: f32,
    gr_max: f32,
    /// Modo multibanda (como el L3): las bandas antes del limitador final
    multi: Option<Box<MultiBand>>,
}

impl Maximizer {
    pub fn new(cfg: &MaximizerCfg) -> Option<Maximizer> {
        if !cfg.enabled {
            return None;
        }
        let l = MAX_LOOKAHEAD;
        Some(Maximizer {
            pre: 10f32.powf(-(cfg.threshold_db.clamp(-30.0, 0.0) as f32) / 20.0),
            ceil: 10f32.powf(cfg.ceiling_db.clamp(-12.0, 0.0) as f32 / 20.0),
            release_ms: cfg.release_ms.clamp(1.0, 2000.0) as f32,
            auto: cfg.auto_release,
            delay: vec![0.0; l * 2],
            need: vec![1.0; l],
            mins: vec![1.0; l],
            mins_sum: l as f64,
            pos: 0,
            gain: 1.0,
            avg_gr: 0.0,
            peak_in: 0.0,
            peak_out: 0.0,
            gr_max: 0.0,
            multi: (cfg.mode == "multi").then(|| Box::new(MultiBand::new(cfg, cfg.ceiling_db.clamp(-12.0, 0.0) as f32))),
        })
    }

    /// Conserva el estado (sin cortes) al rehacer la mesa.
    pub fn carry(mut self, prev: Option<&Maximizer>) -> Maximizer {
        if let Some(p) = prev {
            self.delay.copy_from_slice(&p.delay);
            self.need.copy_from_slice(&p.need);
            self.mins.copy_from_slice(&p.mins);
            self.mins_sum = p.mins_sum;
            self.pos = p.pos;
            self.gain = p.gain;
            self.avg_gr = p.avg_gr;
            // Mismo modo: se conservan los filtros y las envolventes de las bandas
            if let (Some(m), Some(pm)) = (self.multi.as_mut(), p.multi.as_ref()) {
                m.lp = pm.lp;
                m.hp = pm.hp;
                m.ap = pm.ap;
                for (c, pc) in m.comp.iter_mut().zip(pm.comp.iter()) {
                    c.gr_db = pc.gr_db;
                }
            }
        }
        self
    }

    /// Reducción de cada banda (multibanda) desde la última lectura.
    pub fn take_bands(&mut self) -> Option<[f32; 5]> {
        self.multi.as_mut().map(|m| m.take_gr())
    }

    /// (pico de entrada, pico de salida, máxima atenuación dB) y los reinicia.
    pub fn take_meter(&mut self) -> (f32, f32, f32) {
        let m = (self.peak_in, self.peak_out, self.gr_max);
        self.peak_in = 0.0;
        self.peak_out = 0.0;
        self.gr_max = 0.0;
        m
    }

    pub fn process(&mut self, buf: &mut [f32]) {
        let l = MAX_LOOKAHEAD;
        let rate = 48_000.0f32;
        let avg_k = 1.0 - (-1.0 / (0.5 * rate)).exp();
        for f in buf.chunks_exact_mut(2) {
            self.peak_in = self.peak_in.max(f[0].abs().max(f[1].abs()));
            let (mut x0, mut x1) = (f[0] * self.pre, f[1] * self.pre);
            if let Some(m) = self.multi.as_mut() {
                (x0, x1) = m.tick(x0, x1);
            }
            let peak = x0.abs().max(x1.abs());
            let need = if peak > self.ceil { self.ceil / peak } else { 1.0 };
            let i = self.pos;
            // Ventana: mínimo de lo que hará falta en las próximas L muestras.
            self.need[i] = need;
            let mut m = 1.0f32;
            for &v in &self.need {
                m = m.min(v);
            }
            self.mins_sum += (m - self.mins[i]) as f64;
            self.mins[i] = m;
            let target = (self.mins_sum / l as f64) as f32;
            // Bajar ya (la media hace la rampa); subir con la relajación.
            if target < self.gain {
                self.gain = target;
            } else {
                let rel = if self.auto {
                    // Picos sueltos sueltan rápido; limitación continua, despacio.
                    30.0 + 570.0 * (self.avg_gr / 6.0).clamp(0.0, 1.0)
                } else {
                    self.release_ms
                };
                let k = 1.0 - (-1.0 / (rel * 0.001 * rate)).exp();
                self.gain += (target - self.gain) * k;
            }
            // Sale la muestra de hace L-1 (alineada con su ganancia).
            let rd = (i + 1) % l;
            let y0 = self.delay[rd * 2] * self.gain;
            let y1 = self.delay[rd * 2 + 1] * self.gain;
            self.delay[i * 2] = x0;
            self.delay[i * 2 + 1] = x1;
            self.pos = (i + 1) % l;
            // Red de seguridad: nada por encima del techo.
            let o0 = y0.clamp(-self.ceil, self.ceil);
            let o1 = y1.clamp(-self.ceil, self.ceil);
            f[0] = o0;
            f[1] = o1;
            let gr_db = 20.0 * self.gain.max(1e-6).log10();
            self.avg_gr += (-gr_db - self.avg_gr) * avg_k;
            self.gr_max = self.gr_max.min(gr_db);
            self.peak_out = self.peak_out.max(o0.abs().max(o1.abs()));
        }
    }
}

#[cfg(test)]
mod maximizer_tests {
    use super::*;

    #[test]
    fn never_exceeds_ceiling_and_raises_loudness() {
        let cfg = MaximizerCfg { enabled: true, threshold_db: -8.0, ceiling_db: -1.0, ..Default::default() };
        let mut mx = Maximizer::new(&cfg).unwrap();
        let ceil = 10f32.powf(-1.0 / 20.0);
        let mut ph = 0.0f32;
        let (mut rms_in, mut rms_out, mut n) = (0.0f64, 0.0f64, 0usize);
        let mut max_out = 0.0f32;
        for block in 0..400 {
            let mut b = vec![0.0f32; 960];
            for (k, f) in b.chunks_exact_mut(2).enumerate() {
                ph += 2.0 * std::f32::consts::PI * 220.0 / 48_000.0;
                // Música con golpes: seno a -12 dBFS y un pico a 0 dBFS de vez en cuando
                let hit = if (block * 480 + k) % 48_000 < 30 { 1.0 } else { 0.25 };
                let v = hit * ph.sin();
                f[0] = v;
                f[1] = v;
            }
            if block > 5 {
                for f in b.chunks_exact(2) {
                    rms_in += (f[0] * f[0]) as f64;
                }
            }
            mx.process(&mut b);
            if block > 5 {
                for f in b.chunks_exact(2) {
                    max_out = max_out.max(f[0].abs());
                    rms_out += (f[0] * f[0]) as f64;
                    n += 1;
                }
            }
        }
        assert!(max_out <= ceil + 1e-6, "pasa del techo: {max_out}");
        let gain_db = 10.0 * (rms_out / rms_in).log10();
        let _ = n;
        assert!(gain_db > 4.0, "no sube la sonoridad: {gain_db:.1} dB");
        let (_, out, gr) = mx.take_meter();
        assert!(out <= ceil + 1e-6 && gr < -1.0);
    }

    #[test]
    fn multiband_split_sums_flat() {
        // Sin limitar (perfil transparente y señal baja), las 5 bandas
        // suman la señal con la misma magnitud a cualquier frecuencia.
        for &freq in &[60.0f32, 300.0, 1000.0, 4000.0, 12000.0] {
            let cfg = MaximizerCfg { enabled: true, mode: "multi".into(), profile: "transparente".into(), ..Default::default() };
            let mut mb = MultiBand::new(&cfg, 0.0);
            let (mut ein, mut eout) = (0.0f64, 0.0f64);
            for k in 0..48_000 {
                let x = 0.01 * (2.0 * std::f32::consts::PI * freq * k as f32 / 48_000.0).sin();
                let (y, _) = mb.tick(x, x);
                if k > 24_000 {
                    ein += (x * x) as f64;
                    eout += (y * y) as f64;
                }
            }
            let db = 10.0 * (eout / ein).log10();
            assert!(db.abs() < 0.3, "{freq} Hz: {db:.2} dB");
        }
    }

    #[test]
    fn multiband_respects_ceiling() {
        let cfg = MaximizerCfg { enabled: true, threshold_db: -10.0, ceiling_db: -1.0, mode: "multi".into(), ..Default::default() };
        let mut mx = Maximizer::new(&cfg).unwrap();
        let ceil = 10f32.powf(-1.0 / 20.0);
        let mut max_out = 0.0f32;
        let mut ph = [0.0f32; 3];
        for _ in 0..200 {
            let mut b = vec![0.0f32; 960];
            for f in b.chunks_exact_mut(2) {
                for (p, fr) in ph.iter_mut().zip([55.0f32, 900.0, 6000.0]) {
                    *p += 2.0 * std::f32::consts::PI * fr / 48_000.0;
                }
                let v = 0.4 * ph[0].sin() + 0.3 * ph[1].sin() + 0.2 * ph[2].sin();
                f[0] = v;
                f[1] = v;
            }
            mx.process(&mut b);
            for f in b.chunks_exact(2) {
                max_out = max_out.max(f[0].abs());
            }
        }
        assert!(max_out <= ceil + 1e-6, "{max_out}");
        let bands = mx.take_bands().unwrap();
        assert!(bands.iter().any(|g| *g < -1.0), "{bands:?}");
    }

    #[test]
    fn transparent_below_threshold() {
        let cfg = MaximizerCfg { enabled: true, threshold_db: -3.0, ceiling_db: -0.1, ..Default::default() };
        let mut mx = Maximizer::new(&cfg).unwrap();
        let mut b: Vec<f32> = (0..960).map(|i| 0.1 * ((i / 2) as f32 * 0.05).sin()).collect();
        let orig = b.clone();
        mx.process(&mut b);
        mx.process(&mut b.clone());
        // Retrasada L-1 muestras y subida 3 dB, sin limitar
        let g = 10f32.powf(3.0 / 20.0);
        let d = MAX_LOOKAHEAD - 1;
        for k in 0..100 {
            let a = b[(d + k) * 2];
            let e = orig[k * 2] * g;
            assert!((a - e).abs() < 1e-4, "{k}: {a} vs {e}");
        }
    }
}


// ------------------------------------------------------------ procesador de voz

/// Procesador de voz del locutor: filtro de graves, ecualizador de tres
/// mandos (cuerpo, barro, presencia) y de-esser.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceCfg {
    pub enabled: bool,
    /// Filtro de graves (Hz); 0 = sin filtro
    pub hpf_hz: f64,
    /// Cuerpo, campana en `body_hz` (dB)
    pub body_db: f64,
    pub body_hz: f64,
    /// Barro, campana en `mud_hz` (dB; normalmente negativo)
    pub mud_db: f64,
    pub mud_hz: f64,
    /// Presencia, campana en `presence_hz` (dB)
    pub presence_db: f64,
    pub presence_hz: f64,
    /// De-esser: 0 apagado .. 10 máximo
    pub deess: f64,
    /// «Igualar micros»: corrección medida que se suma al estilo
    /// (cuerpo, barro, presencia en dB; de-esser en puntos)
    pub match_db: Vec<f64>,
}

impl Default for VoiceCfg {
    fn default() -> Self {
        VoiceCfg { enabled: false, hpf_hz: 90.0, body_db: 0.0, body_hz: 180.0, mud_db: -2.0, mud_hz: 400.0, presence_db: 3.0, presence_hz: 4000.0, deess: 4.0, match_db: Vec::new() }
    }
}

/// Q de las campanas (cuerpo, barro, presencia).
pub const VOICE_Q: [f32; 3] = [0.9, 1.2, 0.8];
/// Banda del de-esser (Hz).
pub const DEESS_HZ: f32 = 6000.0;

#[derive(Clone)]
pub struct Voice {
    hpf: Option<[Biquad; 2]>,
    eq: Vec<Biquad>,
    ds_on: bool,
    /// Corte en dos (Linkwitz-Riley): suman la señal sin huecos ni picos
    ds_lo: Lr4,
    ds_hi: Lr4,
    ds_thr: f32,
    ds_env: f32,
    ds_att: f32,
    ds_rel: f32,
    ds_gr: f32,
    gr_max: f32,
}

impl Voice {
    pub fn new(cfg: &VoiceCfg) -> Option<Voice> {
        if !cfg.enabled {
            return None;
        }
        let rate = 48_000.0;
        let q = std::f32::consts::FRAC_1_SQRT_2;
        let hpf = (cfg.hpf_hz >= 20.0).then(|| {
            let f = cfg.hpf_hz.clamp(20.0, 300.0) as f32;
            [Biquad::highpass(rate, f, q), Biquad::highpass(rate, f, q)]
        });
        let mut eq = Vec::new();
        let m = |i: usize| cfg.match_db.get(i).copied().filter(|v| v.is_finite()).unwrap_or(0.0).clamp(-9.0, 9.0);
        for (db, hz, qq) in [(cfg.body_db + m(0), cfg.body_hz, VOICE_Q[0]), (cfg.mud_db + m(1), cfg.mud_hz, VOICE_Q[1]), (cfg.presence_db + m(2), cfg.presence_hz, VOICE_Q[2])] {
            let db = db.clamp(-12.0, 12.0) as f32;
            if db.abs() >= 0.05 {
                eq.push(Biquad::peaking(rate, hz.clamp(40.0, 16_000.0) as f32, qq, db));
            }
        }
        let amount = (cfg.deess + m(3)).clamp(0.0, 10.0) as f32;
        let coef = |ms: f32| (-1.0 / (ms * 0.001 * rate)).exp();
        Some(Voice {
            hpf,
            eq,
            ds_on: amount > 0.0,
            ds_lo: Lr4::low(DEESS_HZ),
            ds_hi: Lr4::high(DEESS_HZ),
            // Más cantidad = actúa antes (umbral más bajo de la banda de las «s»)
            ds_thr: -12.0 - 2.5 * amount,
            ds_env: 0.0,
            ds_att: coef(1.0),
            ds_rel: coef(60.0),
            ds_gr: 0.0,
            gr_max: 0.0,
        })
    }

    /// Conserva filtros y envolventes al rehacer la mesa.
    pub fn carry(mut self, prev: Option<&Voice>) -> Voice {
        if let Some(p) = prev {
            if let (Some(h), Some(ph)) = (self.hpf.as_mut(), p.hpf.as_ref()) {
                h[0].z = ph[0].z;
                h[1].z = ph[1].z;
            }
            if self.eq.len() == p.eq.len() {
                for (e, pe) in self.eq.iter_mut().zip(p.eq.iter()) {
                    e.z = pe.z;
                }
            }
            self.ds_lo = p.ds_lo;
            self.ds_hi = p.ds_hi;
            self.ds_env = p.ds_env;
            self.ds_gr = p.ds_gr;
        }
        self
    }

    /// Máxima reducción del de-esser desde la última lectura (dB, <= 0).
    pub fn take_meter(&mut self) -> f32 {
        let m = self.gr_max;
        self.gr_max = 0.0;
        m
    }

    #[inline]
    fn chain(&mut self, ch: usize, mut x: f32) -> f32 {
        if let Some(h) = self.hpf.as_mut() {
            let y = h[0].tick(ch, x);
            x = h[1].tick(ch, y);
        }
        for e in self.eq.iter_mut() {
            x = e.tick(ch, x);
        }
        x
    }

    /// `mono`: L y R son iguales (micro): se procesa una vez y se copia.
    pub fn process(&mut self, buf: &mut [f32], mono: bool) {
        for f in buf.chunks_exact_mut(2) {
            let l = self.chain(0, f[0]);
            let r = if mono { l } else { self.chain(1, f[1]) };
            if !self.ds_on {
                f[0] = l;
                f[1] = r;
                continue;
            }
            // De-esser de banda partida: baja solo la parte aguda cuando las
            // «s» pasan del umbral.
            let ll = self.ds_lo.tick(0, l);
            let hl = self.ds_hi.tick(0, l);
            let (lr, hr) = if mono { (ll, hl) } else { (self.ds_lo.tick(1, r), self.ds_hi.tick(1, r)) };
            let pk = hl.abs().max(hr.abs());
            let co = if pk > self.ds_env { self.ds_att } else { self.ds_rel };
            self.ds_env = pk + co * (self.ds_env - pk);
            let lvl = 20.0 * self.ds_env.max(1e-9).log10();
            let want = (-(lvl - self.ds_thr) * 0.75).clamp(-12.0, 0.0);
            let c2 = if want < self.ds_gr { self.ds_att } else { self.ds_rel };
            self.ds_gr = want + c2 * (self.ds_gr - want);
            if self.ds_gr < self.gr_max {
                self.gr_max = self.ds_gr;
            }
            let g = 10f32.powf(self.ds_gr / 20.0);
            f[0] = ll + g * hl;
            f[1] = if mono { f[0] } else { lr + g * hr };
        }
    }
}

#[cfg(test)]
mod voice_tests {
    use super::*;

    fn level(cfg: &VoiceCfg, freq: f32, amp: f32) -> f32 {
        let mut v = Voice::new(cfg).unwrap();
        let (mut ei, mut eo) = (0.0f64, 0.0f64);
        let mut buf = vec![0.0f32; 96_000];
        for (k, f) in buf.chunks_exact_mut(2).enumerate() {
            let x = amp * (2.0 * std::f32::consts::PI * freq * k as f32 / 48_000.0).sin();
            f[0] = x;
            f[1] = x;
        }
        let orig = buf.clone();
        v.process(&mut buf, true);
        for (a, b) in orig.chunks_exact(2).zip(buf.chunks_exact(2)).skip(24_000) {
            ei += (a[0] * a[0]) as f64;
            eo += (b[0] * b[0]) as f64;
            assert_eq!(b[0], b[1]);
        }
        (10.0 * (eo / ei).log10()) as f32
    }

    #[test]
    fn eq_shapes_the_voice() {
        let cfg = VoiceCfg { enabled: true, deess: 0.0, ..Default::default() };
        // Graves cortados, barro bajado, presencia subida, el resto casi igual
        assert!(level(&cfg, 40.0, 0.1) < -6.0);
        assert!((level(&cfg, 400.0, 0.1) - -2.0).abs() < 0.3);
        assert!((level(&cfg, 4000.0, 0.1) - 3.0).abs() < 0.3);
        assert!(level(&cfg, 1200.0, 0.1).abs() < 1.0);
    }

    #[test]
    fn deesser_tames_loud_sibilance_only() {
        let cfg = VoiceCfg { enabled: true, hpf_hz: 0.0, body_db: 0.0, mud_db: 0.0, presence_db: 0.0, deess: 8.0, ..Default::default() };
        // «s» fuerte a 7 kHz: baja; voz a 300 Hz: no se toca
        assert!(level(&cfg, 7000.0, 0.5) < -3.0);
        assert!(level(&cfg, 300.0, 0.5).abs() < 0.3);
        // «s» suave: casi no actúa
        assert!(level(&cfg, 7000.0, 0.01) > -1.0);
    }
}

// ------------------------------------------------------------ igualar micros

/// Bandas que se miden de la voz (Hz): cuerpo, barro, presencia y sibilancia.
/// Coinciden con las campanas del procesador de voz.
pub const PROBE_BANDS: [(f32, f32); 4] = [(120.0, 300.0), (300.0, 700.0), (2000.0, 5000.0), (5500.0, 9000.0)];

/// Analizador para «Igualar micros»: mientras el locutor habla mide la
/// sonoridad (filtro K, solo los trozos con voz) y cuánta energía tiene en
/// cada banda respecto al total. Trozos de 100 ms; hasta 2 minutos.
#[derive(Clone)]
pub struct VoiceProbe {
    k: [Biquad; 2],
    bands: [[Biquad; 4]; 4],
    acc_k: f64,
    acc_all: f64,
    acc_b: [f64; 4],
    n: usize,
    block: usize,
    /// (sonoridad del trozo en LUFS, energía total, energía por banda)
    blocks: Vec<(f32, f64, [f64; 4])>,
}

/// Resultado de la medida de un micro.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    /// Sonoridad de la voz (LUFS, solo con voz)
    pub lufs: f32,
    /// Segundos con voz medidos
    pub speech_secs: f32,
    /// Energía de cada banda respecto al total (dB): cuerpo, barro, presencia, sibilancia
    pub bands: [f32; 4],
}

impl VoiceProbe {
    pub fn new(rate: f32) -> VoiceProbe {
        let bp = |lo: f32, hi: f32| [Biquad::highpass(rate, lo, 0.707), Biquad::highpass(rate, lo, 0.707), Biquad::lowpass(rate, hi, 0.707), Biquad::lowpass(rate, hi, 0.707)];
        VoiceProbe {
            k: [Biquad::highshelf(rate, 1500.0, 4.0), Biquad::highpass(rate, 38.0, 0.5)],
            bands: [bp(PROBE_BANDS[0].0, PROBE_BANDS[0].1), bp(PROBE_BANDS[1].0, PROBE_BANDS[1].1), bp(PROBE_BANDS[2].0, PROBE_BANDS[2].1), bp(PROBE_BANDS[3].0, PROBE_BANDS[3].1)],
            acc_k: 0.0,
            acc_all: 0.0,
            acc_b: [0.0; 4],
            n: 0,
            block: (rate / 10.0) as usize,
            blocks: Vec::with_capacity(1200),
        }
    }

    /// Audio estéreo entrelazado; se mide la suma (el micro es mono).
    pub fn process(&mut self, buf: &[f32]) {
        for fr in buf.chunks_exact(2) {
            let x = (fr[0] + fr[1]) * 0.5;
            let k0 = self.k[0].tick(0, x);
            let kx = self.k[1].tick(0, k0);
            self.acc_k += (kx * kx) as f64;
            self.acc_all += (x * x) as f64;
            for (b, f) in self.bands.iter_mut().enumerate() {
                let mut y = x;
                for q in f.iter_mut() {
                    y = q.tick(0, y);
                }
                self.acc_b[b] += (y * y) as f64;
            }
            self.n += 1;
            if self.n >= self.block {
                if self.blocks.len() < self.blocks.capacity() {
                    let ms = self.acc_k / self.n as f64;
                    let lufs = (-0.691 + 10.0 * ms.max(1e-12).log10()) as f32;
                    self.blocks.push((lufs, self.acc_all, self.acc_b));
                }
                self.acc_k = 0.0;
                self.acc_all = 0.0;
                self.acc_b = [0.0; 4];
                self.n = 0;
            }
        }
    }

    /// Con voz: trozos por encima de −50 LUFS y a menos de 20 LU del más
    /// fuerte (las pausas y el ruido de sala no cuentan).
    pub fn result(&self) -> Option<ProbeResult> {
        let top = self.blocks.iter().map(|b| b.0).fold(f32::MIN, f32::max);
        let speech: Vec<&(f32, f64, [f64; 4])> = self.blocks.iter().filter(|b| b.0 > -50.0 && b.0 > top - 20.0).collect();
        if speech.len() < 20 {
            return None;
        }
        let mean = speech.iter().map(|b| 10f64.powf(b.0 as f64 / 10.0)).sum::<f64>() / speech.len() as f64;
        let all: f64 = speech.iter().map(|b| b.1).sum::<f64>().max(1e-12);
        let mut bands = [0.0f32; 4];
        for (i, v) in bands.iter_mut().enumerate() {
            let e: f64 = speech.iter().map(|b| b.2[i]).sum();
            *v = (10.0 * (e.max(1e-15) / all).log10()) as f32;
        }
        Some(ProbeResult { lufs: (10.0 * mean.log10()) as f32, speech_secs: speech.len() as f32 / 10.0, bands })
    }
}

#[cfg(test)]
mod probe_tests {
    use super::*;

    fn tone(f: f32, amp: f32, secs: f32) -> Vec<f32> {
        let n = (48000.0 * secs) as usize;
        (0..n).flat_map(|i| {
            let v = amp * (2.0 * std::f32::consts::PI * f * i as f32 / 48000.0).sin();
            [v, v]
        }).collect()
    }

    #[test]
    fn measures_level_and_bands() {
        // Tono de 1 kHz a −20 dBFS de pico: ≈ −23 LUFS (seno: −3 dB; K casi plano a 1 kHz)
        let mut p = VoiceProbe::new(48000.0);
        p.process(&tone(1000.0, 0.1, 3.0));
        let r = p.result().unwrap();
        assert!((r.lufs + 23.0).abs() < 1.0, "{}", r.lufs);
        // Más fuerte = +6 dB
        let mut q = VoiceProbe::new(48000.0);
        q.process(&tone(1000.0, 0.2, 3.0));
        assert!((q.result().unwrap().lufs - r.lufs - 6.0).abs() < 0.3);
        // Un tono en la presencia sale en su banda y no en el cuerpo
        let mut s = VoiceProbe::new(48000.0);
        s.process(&tone(3200.0, 0.1, 3.0));
        let b = s.result().unwrap().bands;
        assert!(b[2] > -3.5 && b[0] < -25.0, "{b:?}");
        // Silencio o muy poco: sin resultado
        let mut z = VoiceProbe::new(48000.0);
        z.process(&tone(1000.0, 0.1, 1.0));
        assert!(z.result().is_none());
    }
}
