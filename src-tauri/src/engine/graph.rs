//! Mesa de mezclas nativa: canales -> buses o salidas, buses -> salidas.
//!
//! `Plan::build` traduce la configuracion (la misma de Ajustes) a una
//! estructura por indices, con los buffers ya reservados, para que el render
//! del hilo de audio no reserve memoria ni busque por nombre.

use serde::Deserialize;

/// Lecturas de la puerta y el nivelador de una tira, para la pantalla.
#[derive(Clone, Copy, Default, Debug)]
pub struct StripDyn {
    pub gate: Option<(f32, f32, bool)>,
    pub lv: Option<(f32, f32, f32, bool)>,
    pub comp: Option<(f32, f32)>,
    pub max: Option<(f32, f32, f32)>,
    /// Multibanda: reducción de cada banda (dB)
    pub maxb: Option<[f32; 5]>,
    /// Compresor multibanda: reducción de cada banda (dB)
    pub mbc: Option<[f32; 5]>,
    /// Procesador de voz: reducción del de-esser (dB)
    pub voice: Option<f32>,
}

use super::dsp::{Compressor, CompressorCfg, Gate, GateCfg, Leveler, LevelerCfg, Limiter, Maximizer, MaximizerCfg, Multiband, MultibandCfg, ProbeResult, Voice, VoiceCfg, VoiceProbe};
use super::vst::{Host as VstHost, PluginCfg};
use std::sync::Arc;

pub const DEFAULT_DEVICE: &str = "default";
pub const STREAM_DEVICE: &str = "streaming";
/// Salida «Ninguna»: la senal no va a ninguna tarjeta (solo envios).
pub const NONE_DEVICE: &str = "none";
/// Salida virtual: lo que llega aquí lo escucha la IA (Whisper), no suena.
pub const IA_DEVICE: &str = "whisper";
pub const MIN_GAIN_DB: f64 = -60.0;
pub const MAX_GAIN_DB: f64 = 12.0;
/// Frames maximos por bloque; bloques mayores se parten.
pub const MAX_BLOCK: usize = 4096;

pub fn db_to_gain(db: f64) -> f32 {
    if !db.is_finite() || db <= MIN_GAIN_DB {
        0.0
    } else {
        10f64.powf(db.min(MAX_GAIN_DB) / 20.0) as f32
    }
}

/// Plugins activos ya cargados de una ranura (los que faltan se saltan).
fn fx_of(cfgs: &[PluginCfg]) -> Vec<Arc<VstHost>> {
    cfgs.iter().filter(|p| p.enabled && !p.off).filter_map(|p| super::vst::get(&p.id)).collect()
}

/// Id de captura de una entrada: `nombre` (canales 1-2), `nombre#P` (par P) o
/// `nombre!K` (un solo canal K, para canales en mono).
fn input_key(name: &str, channel: u32, mono: bool) -> String {
    // Las entradas de red llegan siempre en estéreo: el modo mono del canal
    // (suma, izquierda, derecha) se aplica luego en la tira.
    if name == NONE_DEVICE || super::io::is_net(name) {
        return name.to_string();
    }
    if mono && channel > 0 {
        return format!("{name}!{channel}");
    }
    let pair = channel.max(1);
    if pair == 1 {
        name.to_string()
    } else {
        format!("{name}#{pair}")
    }
}

fn norm_device(id: &str) -> String {
    let s = id.trim();
    if s.is_empty() {
        DEFAULT_DEVICE.to_string()
    } else {
        s.to_string()
    }
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct InputCfg {
    pub kind: String,
    pub app: String,
    pub device_id: String,
    /// Estereo: par de canales (1 = 1-2...). Mono: canal de la tarjeta (0 = los dos lados)
    pub channel: u32,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct OutputCfg {
    pub kind: String,
    pub id: String,
}

/// Insert por tarjetas: la senal sale por `send_device_id` y vuelve por
/// `return_device_id` (una entrada del equipo).
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct InsertCfg {
    pub enabled: bool,
    pub send_device_id: String,
    pub return_device_id: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ChannelCfg {
    pub id: String,
    pub input: InputCfg,
    pub output: OutputCfg,
    pub gain_db: f64,
    pub muted: bool,
    pub pan: f64,
    pub solo: bool,
    /// "" (estereo), "sum" (L+R), "left" (solo L) o "right" (solo R), sacado por los dos lados
    pub mono_mode: String,
    /// Ganancia de entrada (dB), antes de inserts y fader
    pub input_gain_db: f64,
    /// "off", "slow" o "fast"; si no es "off", sustituye a input_gain_db
    pub agc: String,
    pub sends: Vec<SendCfg>,
    pub insert: InsertCfg,
    /// Puerta de ruido (lo primero, antes de la ganancia de entrada)
    pub gate: GateCfg,
    /// Procesador de voz (filtro, EQ y de-esser), antes del nivelador
    pub voice: VoiceCfg,
    pub leveler: LevelerCfg,
    pub compressor: CompressorCfg,
    /// Compresor multibanda (tras el compresor)
    pub multiband: MultibandCfg,
    /// Maximizador (lo ultimo de la cadena, tras los plugins)
    pub maximizer: MaximizerCfg,
    /// Plugins VST3 (en orden, despues del compresor)
    pub plugins: Vec<PluginCfg>,
    /// En el grupo que se sincroniza: se retrasa para igualar la latencia
    /// de plugins del canal mas lento del grupo.
    pub sync: bool,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SendCfg {
    pub bus_id: String,
    pub gain_db: f64,
    pub pre: bool,
    pub muted: bool,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BusCfg {
    pub id: String,
    pub output_device_id: String,
    /// Salidas adicionales (el bus suena igual por todas)
    pub extra_output_ids: Vec<String>,
    pub gain_db: f64,
    pub muted: bool,
    pub pan: f64,
    pub insert: InsertCfg,
    pub leveler: LevelerCfg,
    pub compressor: CompressorCfg,
    /// Compresor multibanda (tras el compresor)
    pub multiband: MultibandCfg,
    /// Maximizador (lo ultimo de la cadena, tras los plugins)
    pub maximizer: MaximizerCfg,
    /// Plugins VST3 (en orden, despues del compresor)
    pub plugins: Vec<PluginCfg>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MixConfig {
    pub mixer_channels: Vec<ChannelCfg>,
    pub mixer_buses: Vec<BusCfg>,
    pub monitor_bus_id: String,
    /// Salida de escucha (PFL) del estudio: tarjeta o cascos
    pub pfl_device_id: String,
    /// Salida propia de la escucha del mando táctil ("" = la del estudio)
    pub pfl_touch_device_id: String,
    /// Sin ningún PFL pulsado, la escucha del estudio lleva el Master
    pub pfl_master: bool,
}

/// Id de la escucha (PFL) del propio estudio; las demás son de los mandos.
pub const PFL_STUDIO: &str = "studio";
/// Id de la escucha del mando táctil cuando tiene su propia salida.
pub const PFL_TOUCH: &str = "tactil";

/// Una escucha PFL: lo que se oye antes del fader de las tiras elegidas o,
/// si no hay ninguna, el Master (si `master`). Cada dispositivo (el estudio y
/// cada mando) tiene la suya.
pub struct Pfl {
    pub id: String,
    pub keys: Vec<String>,
    pub master: bool,
    pub buf: Vec<f32>,
    /// Alguna tira elegida ha sonado en este bloque
    active: bool,
}

/// Fuente de un canal.
#[derive(Clone, Debug, PartialEq)]
pub enum Source {
    Music,
    Preview,
    Call,
    /// Entrada fisica (id de dispositivo)
    Input(usize),
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Dest {
    Bus(usize),
    Out(usize),
}

/// Un insert activo de la mesa (canal o bus).
pub struct InsertRoute {
    pub key: String,
    pub send_device: String,
    pub return_device: String,
}

/// Salida de un insert: el audio seco que hay que entregar al procesador.
pub struct InsertSend {
    pub device: String,
    pub buf: Vec<f32>,
}

/// Audio que llega del procesador externo para un insert.
pub struct InsertFeed<'a> {
    pub data: &'a [f32],
    pub active: bool,
}

/// Ganancia que se mueve en rampa durante un bloque (sin chasquidos).
#[derive(Clone, Copy, Debug)]
pub struct Smooth {
    pub cur: f32,
    pub target: f32,
}

impl Smooth {
    fn new(v: f32) -> Self {
        Smooth { cur: v, target: v }
    }

    /// Rampa del bloque: (inicio, paso por frame); el ultimo frame llega al objetivo.
    #[inline]
    fn gains(&mut self, frames: usize) -> (f32, f32) {
        let start = self.cur;
        let step = if frames > 0 { (self.target - start) / frames as f32 } else { 0.0 };
        self.cur = self.target;
        (start, step)
    }
}

/// Pico por lado desde la ultima lectura (medidores de la mesa).
#[derive(Clone, Copy, Debug, Default)]
pub struct Meter {
    pub l: f32,
    pub r: f32,
}

impl Meter {
    #[inline]
    fn feed(&mut self, buf: &[f32]) {
        for f in buf.chunks_exact(2) {
            self.l = self.l.max(f[0].abs());
            self.r = self.r.max(f[1].abs());
        }
    }

    /// Canal en silencio: el medidor sigue mostrando la señal (con su fader),
    /// la interfaz la pinta en gris.
    #[inline]
    fn feed_scaled(&mut self, buf: &[f32], gl: f32, gr: f32) {
        for f in buf.chunks_exact(2) {
            self.l = self.l.max((f[0] * gl).abs());
            self.r = self.r.max((f[1] * gr).abs());
        }
    }
}

struct Send {
    /// Un bus o la salida virtual «IA (Whisper)»
    to: Dest,
    /// Ganancia del envio (antes del fader incluye silencio y solo del canal)
    g: Smooth,
    pre: bool,
}

struct Chan {
    key: String,
    src: Source,
    /// Ganancia final por lado: fader, silencio, solo y panorama
    gl: Smooth,
    gr: Smooth,
    dest: Dest,
    sends: Vec<Send>,
    meter: Meter,
    pan: f64,
    open: bool,
    /// Ganancia del medidor cuando está en silencio (fader y panorama)
    mg: (f32, f32),
    /// 0 estereo, 1 suma L+R, 2 solo L, 3 solo R
    mono: u8,
    input_gain: f32,
    agc: Option<Agc>,
    gate: Option<Gate>,
    voice: Option<Voice>,
    leveler: Option<Leveler>,
    comp: Option<Compressor>,
    mbc: Option<Multiband>,
    fx: Vec<Arc<VstHost>>,
    max: Option<Maximizer>,
    /// Indice en `Plan::inserts`, si el canal tiene insert
    insert: Option<usize>,
    sync: bool,
    delay: DelayLine,
    /// Medida para «Igualar micros» (solo mientras se calibra)
    probe: Option<Box<VoiceProbe>>,
}

/// Linea de retardo (compensacion de latencia de los canales sincronizados).
/// Hasta 1 s; la memoria se reserva al montar la mesa, no en el audio.
struct DelayLine {
    buf: Vec<f32>,
    pos: usize,
}

const MAX_DELAY: usize = 48_000;

impl DelayLine {
    fn new(sync: bool) -> DelayLine {
        DelayLine { buf: if sync { vec![0.0; MAX_DELAY * 2] } else { Vec::new() }, pos: 0 }
    }

    /// Retrasa `d` muestras el audio estereo entrelazado de `io`.
    fn process(&mut self, io: &mut [f32], d: usize) {
        let len = self.buf.len() / 2;
        if len == 0 {
            return;
        }
        let d = d.min(len - 1);
        for f in io.chunks_exact_mut(2) {
            let w = self.pos;
            self.buf[w * 2] = f[0];
            self.buf[w * 2 + 1] = f[1];
            let r = (w + len - d) % len;
            f[0] = self.buf[r * 2];
            f[1] = self.buf[r * 2 + 1];
            self.pos = (w + 1) % len;
        }
    }
}

struct Bus {
    key: String,
    gl: Smooth,
    gr: Smooth,
    /// Salidas por las que suena (una o varias)
    out: Vec<usize>,
    buf: Vec<f32>,
    meter: Meter,
    pan: f64,
    open: bool,
    /// Ganancia del medidor cuando está en silencio (fader y panorama)
    mg: (f32, f32),
    /// Indice en `Plan::inserts`, si el bus tiene insert
    insert: Option<usize>,
    leveler: Option<Leveler>,
    comp: Option<Compressor>,
    mbc: Option<Multiband>,
    fx: Vec<Arc<VstHost>>,
    max: Option<Maximizer>,
}

/// Balance estereo: -1 todo a la izquierda, 1 a la derecha.
fn balance(gain: f32, pan: f64) -> (f32, f32) {
    let p = if pan.is_finite() { pan.clamp(-1.0, 1.0) as f32 } else { 0.0 };
    let l = if p > 0.0 { 1.0 - p } else { 1.0 };
    let r = if p < 0.0 { 1.0 + p } else { 1.0 };
    (gain * l, gain * r)
}

pub struct Out {
    pub device: String,
    pub buf: Vec<f32>,
    /// La salida Streaming no lleva volumen maestro
    pub is_stream: bool,
    vol: Smooth,
    limiter: Limiter,
}

pub struct Plan {
    chans: Vec<Chan>,
    buses: Vec<Bus>,
    pub outs: Vec<Out>,
    /// Dispositivos de entrada que usa algun canal (indice = Source::Input)
    pub inputs: Vec<String>,
    /// Bus que se mide en el VU (si no, la salida predeterminada)
    monitor_bus: Option<usize>,
    /// Salida virtual «IA (Whisper)», si algo va a ella
    ia_out: Option<usize>,
    stream_out: Option<usize>,
    default_out: usize,
    pub monitor: Vec<f32>,
    pub program: Vec<f32>,
    /// Retorno a los que llaman: todo menos su propia voz (mix-minus)
    pub ret: Vec<f32>,
    /// Tramo del canal ya con su fader (para envios y medidor)
    tmp: Vec<f32>,
    mono: Vec<f32>,
    pre: Vec<f32>,
    lv: Vec<f32>,
    /// Inserts activos, en el mismo orden que `insert_sends`
    pub inserts: Vec<InsertRoute>,
    /// Audio seco de cada insert (se entrega a la tarjeta de envio)
    pub insert_sends: Vec<InsertSend>,
    /// Escuchas PFL (la del estudio y las de los mandos)
    pub pfl: Vec<Pfl>,
    /// Escuchas que salen por una tarjeta de este equipo, y por cuál
    pfl_outs: Vec<(&'static str, usize)>,
}

/// Registra el insert de un canal o bus. Sin envio y retorno elegidos no hay
/// insert (asi el ajuste a medias suena directo).
fn insert_of(cfg: &InsertCfg, key: &str, inserts: &mut Vec<InsertRoute>) -> Option<usize> {
    if !cfg.enabled {
        return None;
    }
    let send = cfg.send_device_id.trim();
    let ret = cfg.return_device_id.trim();
    if send.is_empty() || ret.is_empty() {
        return None;
    }
    inserts.push(InsertRoute { key: key.to_string(), send_device: send.to_string(), return_device: ret.to_string() });
    Some(inserts.len() - 1)
}

/// Suma con ganancias distintas por lado (cada una en rampa).
fn add_scaled2(dst: &mut [f32], src: &[f32], gl: (f32, f32), gr: (f32, f32)) {
    let (mut l, sl) = gl;
    let (mut r, sr) = gr;
    for (d, s) in dst.chunks_exact_mut(2).zip(src.chunks_exact(2)) {
        l += sl;
        r += sr;
        d[0] += s[0] * l;
        d[1] += s[1] * r;
    }
}

fn scale2(buf: &mut [f32], gl: (f32, f32), gr: (f32, f32)) {
    let (mut l, sl) = gl;
    let (mut r, sr) = gr;
    if sl == 0.0 && sr == 0.0 && l == 1.0 && r == 1.0 {
        return;
    }
    for f in buf.chunks_exact_mut(2) {
        l += sl;
        r += sr;
        f[0] *= l;
        f[1] *= r;
    }
}

fn add_scaled(dst: &mut [f32], src: &[f32], g: (f32, f32)) {
    let (mut v, step) = g;
    for (d, s) in dst.chunks_exact_mut(2).zip(src.chunks_exact(2)) {
        v += step;
        d[0] += s[0] * v;
        d[1] += s[1] * v;
    }
}

/// Control automatico de ganancia por bloques, sencillo y estable.
#[derive(Clone, Copy, Debug)]
struct Agc {
    mode: u8,
    target_db: f32,
    max_gain_db: f32,
    up_db_s: f32,
    down_db_s: f32,
    gain_db: f32,
    ms: f32,
    primed: bool,
}

impl Agc {
    fn new(mode: &str) -> Option<Agc> {
        let (m, up, down) = match mode {
            "slow" => (1, 1.5, 4.0),
            "fast" => (2, 8.0, 16.0),
            _ => return None,
        };
        Some(Agc { mode: m, target_db: -18.0, max_gain_db: 18.0, up_db_s: up, down_db_s: down, gain_db: 0.0, ms: 0.0, primed: false })
    }

    fn gain_for(&mut self, buf: &[f32], frames: usize) -> f32 {
        let mut sum = 0.0f32;
        for f in buf {
            sum += f * f;
        }
        let inst = (sum / buf.len().max(1) as f32).max(1e-12);
        let inst_db = 10.0 * inst.log10();
        // En silencio (o casi) no se sube: se mantiene la ganancia.
        if !inst.is_finite() || inst_db < -50.0 {
            return 10f32.powf(self.gain_db / 20.0);
        }
        let dt = frames as f32 / 48_000.0;
        if !self.primed {
            self.ms = inst;
            self.primed = true;
        } else {
            let coeff = 1.0 - (-dt / 3.0).exp();
            self.ms += coeff * (inst - self.ms);
        }
        let level = 10.0 * self.ms.max(1e-12).log10();
        let wanted = (self.target_db - level).clamp(-self.max_gain_db, self.max_gain_db);
        let delta = wanted - self.gain_db;
        let rate = if delta > 0.0 { self.up_db_s } else { self.down_db_s };
        self.gain_db += delta.clamp(-rate * dt, rate * dt);
        10f32.powf(self.gain_db / 20.0)
    }
}

fn scale(buf: &mut [f32], g: (f32, f32)) {
    let (mut v, step) = g;
    if step == 0.0 && v == 1.0 {
        return;
    }
    for f in buf.chunks_exact_mut(2) {
        v += step;
        f[0] *= v;
        f[1] *= v;
    }
}

impl Plan {
    /// Construye el plan. `prev` permite conservar las ganancias actuales
    /// para que un cambio de fader se haga en rampa y no a saltos.
    pub fn build(cfg: &MixConfig, volume: f32, prev: Option<&Plan>) -> Plan {
        let buf = || vec![0f32; MAX_BLOCK * 2];
        let mut outs: Vec<Out> = Vec::new();
        let out_index = |dev: &str, outs: &mut Vec<Out>| -> usize {
            let d = norm_device(dev);
            if let Some(i) = outs.iter().position(|o| o.device == d) {
                return i;
            }
            // Streaming e IA no llevan el volumen maestro
            let is_stream = d == STREAM_DEVICE;
            let v = if is_stream || d == IA_DEVICE { 1.0 } else { volume };
            outs.push(Out { device: d, buf: buf(), is_stream, vol: Smooth::new(v), limiter: Limiter::default() });
            outs.len() - 1
        };
        let default_out = out_index(DEFAULT_DEVICE, &mut outs);

        // Ganancias actuales del plan anterior (rampa en vez de salto).
        let prev_lr = |key: &str, l: f32, r: f32| -> (Smooth, Smooth) {
            let cur = prev.and_then(|p| {
                p.chans
                    .iter()
                    .find(|c| c.key == key)
                    .map(|c| (c.gl.cur, c.gr.cur))
                    .or_else(|| p.buses.iter().find(|b| b.key == key).map(|b| (b.gl.cur, b.gr.cur)))
            });
            let (cl, cr) = cur.unwrap_or((l, r));
            (Smooth { cur: cl, target: l }, Smooth { cur: cr, target: r })
        };
        let prev_send = |key: &str, to: Dest, target: f32| -> Smooth {
            let cur = prev
                .and_then(|p| p.chans.iter().find(|c| c.key == key))
                .and_then(|c| c.sends.iter().find(|s| s.to == to))
                .map(|s| s.g.cur);
            Smooth { cur: cur.unwrap_or(target), target }
        };

        let mut inserts: Vec<InsertRoute> = Vec::new();
        let mut buses = Vec::new();
        for b in &cfg.mixer_buses {
            let g = if b.muted { 0.0 } else { db_to_gain(b.gain_db) };
            let (l, r) = balance(g, b.pan);
            let mut out: Vec<usize> = Vec::new();
            for dev in std::iter::once(&b.output_device_id).chain(b.extra_output_ids.iter()) {
                // «Ninguna» solo cuenta si es la única salida.
                if norm_device(dev) == NONE_DEVICE && (!out.is_empty() || !b.extra_output_ids.is_empty()) {
                    continue;
                }
                let i = out_index(dev, &mut outs);
                if !out.contains(&i) {
                    out.push(i);
                }
            }
            let key = format!("bus:{}", b.id);
            let (gl, gr) = prev_lr(&key, l, r);
            let insert = insert_of(&b.insert, &key, &mut inserts);
            let pb = prev.and_then(|p| p.buses.iter().find(|x| x.key == key));
            let leveler = Leveler::new(&b.leveler).map(|lv| lv.carry(pb.and_then(|x| x.leveler.as_ref())));
            let comp = Compressor::new(&b.compressor).map(|c| c.carry(pb.and_then(|x| x.comp.as_ref())));
            let mbc = Multiband::next(&b.multiband, pb.and_then(|x| x.mbc.as_ref()));
            let max = Maximizer::new(&b.maximizer).map(|m| m.carry(pb.and_then(|x| x.max.as_ref())));
            buses.push(Bus { gl, gr, key, out, buf: buf(), meter: Meter::default(), pan: b.pan, open: !b.muted, mg: balance(db_to_gain(b.gain_db), b.pan), insert, leveler, comp, mbc, fx: fx_of(&b.plugins), max });
        }
        let bus_ids: Vec<&str> = cfg.mixer_buses.iter().map(|b| b.id.as_str()).collect();

        // Sin solo en sitio: callaba la antena por accidente (para escuchar está el PFL).
        let any_solo = false;
        let mut inputs: Vec<String> = Vec::new();
        let mut chans = Vec::new();
        for c in &cfg.mixer_channels {
            let src = if c.input.kind == "app" {
                match c.input.app.as_str() {
                    "preview" => {
                        Source::Preview
                    }
                    "call" => {
                        Source::Call
                    }
                    _ => {
                        Source::Music
                    }
                }
            } else {
                let name = norm_device(&c.input.device_id);
                let mono = !c.mono_mode.is_empty() && c.mono_mode != "off";
                let d = input_key(&name, c.input.channel, mono);
                let i = inputs.iter().position(|x| *x == d).unwrap_or_else(|| {
                    inputs.push(d);
                    inputs.len() - 1
                });
                Source::Input(i)
            };
            let dest = if c.output.kind == "bus" {
                match bus_ids.iter().position(|id| *id == c.output.id) {
                    Some(i) => Dest::Bus(i),
                    None => Dest::Out(default_out),
                }
            } else {
                Dest::Out(out_index(&c.output.id, &mut outs))
            };
            // Con algun canal en solo, los demas se callan (solo en el sitio).
            let open = !c.muted && (!any_solo || c.solo);
            let g = if open { db_to_gain(c.gain_db) } else { 0.0 };
            let (l, r) = balance(g, c.pan);
            let key = format!("ch:{}", c.id);
            let (gl, gr) = prev_lr(&key, l, r);
            let mut sends = Vec::new();
            for sc in &c.sends {
                // Envío directo a la escucha de la IA (sin bus de por medio)
                let to = if sc.bus_id == IA_DEVICE {
                    Dest::Out(out_index(IA_DEVICE, &mut outs))
                } else {
                    let Some(bus) = bus_ids.iter().position(|id| *id == sc.bus_id) else { continue };
                    Dest::Bus(bus)
                };
                // No se envia a su propia salida (se sumaria dos veces).
                if dest == to {
                    continue;
                }
                let base = if sc.muted { 0.0 } else { db_to_gain(sc.gain_db) };
                let target = if sc.pre { if open { base } else { 0.0 } } else { base };
                sends.push(Send { to, g: prev_send(&key, to, target), pre: sc.pre });
            }
            let insert = insert_of(&c.insert, &key, &mut inserts);
            let input_gain = if c.input_gain_db.is_finite() { 10f64.powf(c.input_gain_db.clamp(-60.0, 24.0) / 20.0) as f32 } else { 1.0 };
            let agc = Agc::new(&c.agc).map(|mut a| {
                // Sigue desde la ganancia que llevaba (sin saltos al tocar la mesa).
                if let Some(old) = prev.and_then(|p| p.chans.iter().find(|x| x.key == key)).and_then(|x| x.agc) {
                    if old.mode == a.mode {
                        a = old;
                    }
                }
                a
            });
            let pc = prev.and_then(|p| p.chans.iter().find(|x| x.key == key));
            let gate = Gate::new(&c.gate).map(|g| g.carry(pc.and_then(|x| x.gate.as_ref())));
            let leveler = Leveler::new(&c.leveler).map(|lv| lv.carry(pc.and_then(|x| x.leveler.as_ref())));
            let comp = Compressor::new(&c.compressor).map(|x| x.carry(pc.and_then(|y| y.comp.as_ref())));
            let mbc = Multiband::next(&c.multiband, pc.and_then(|x| x.mbc.as_ref()));
            let max = Maximizer::new(&c.maximizer).map(|m| m.carry(pc.and_then(|y| y.max.as_ref())));
            let voice = Voice::new(&c.voice).map(|v| v.carry(pc.and_then(|y| y.voice.as_ref())));
            chans.push(Chan { gl, gr, key, src, dest, sends, meter: Meter::default(), pan: c.pan, open, mg: balance(db_to_gain(c.gain_db), c.pan), input_gain, agc, gate, voice, leveler, comp, mbc, fx: fx_of(&c.plugins), max, mono: match c.mono_mode.as_str() { "sum" => 1, "left" => 2, "right" => 3, _ => 0 }, insert, sync: c.sync, delay: DelayLine::new(c.sync), probe: pc.and_then(|x| x.probe.clone())});
        }

        // Escucha del estudio: nunca por la salida que va al aire.
        let mut pfl_outs: Vec<(&'static str, usize)> = Vec::new();
        for (id, dev) in [(PFL_STUDIO, &cfg.pfl_device_id), (PFL_TOUCH, &cfg.pfl_touch_device_id)] {
            let d = norm_device(dev);
            if dev.trim().is_empty() || [DEFAULT_DEVICE, STREAM_DEVICE, NONE_DEVICE, IA_DEVICE].contains(&d.as_str()) {
                continue;
            }
            let i = out_index(&d, &mut outs);
            // Por la misma tarjeta que el estudio no hay dos escuchas: es la suya.
            if pfl_outs.iter().all(|(_, k)| *k != i) {
                pfl_outs.push((id, i));
            }
        }
        // Las escuchas siguen igual al cambiar la mesa.
        let mut pfl: Vec<Pfl> = prev
            .map(|p| p.pfl.iter().map(|x| Pfl { id: x.id.clone(), keys: x.keys.clone(), master: x.master, buf: buf(), active: false }).collect())
            .unwrap_or_default();
        // La escucha del estudio siempre lleva el Master cuando no hay ningún PFL pulsado (como una
        // mesa). Existe desde que se monta la mesa: antes no existía hasta que la interfaz mandaba el
        // primer PFL, y al arrancar no se oía nada hasta tocar la opción.
        let own = pfl_outs.iter().any(|(id, _)| *id == PFL_TOUCH);
        pfl.retain(|x| own || x.id != PFL_TOUCH);
        for id in [PFL_STUDIO, PFL_TOUCH].into_iter().filter(|id| own || *id == PFL_STUDIO) {
            match pfl.iter_mut().find(|x| x.id == id) {
                Some(st) => st.master = true,
                None => pfl.push(Pfl { id: id.to_string(), keys: Vec::new(), master: true, buf: buf(), active: false }),
            }
        }

        // Volumen maestro: continua desde el anterior si lo habia.
        if let Some(p) = prev {
            for o in outs.iter_mut() {
                if let Some(po) = p.outs.iter().find(|x| x.device == o.device) {
                    o.vol.cur = po.vol.cur;
                    o.limiter = po.limiter;
                }
            }
        }

        let monitor_bus = if cfg.monitor_bus_id.is_empty() {
            None
        } else {
            cfg.mixer_buses.iter().position(|b| b.id == cfg.monitor_bus_id)
        };
        let ia_out = outs.iter().position(|o| o.device == IA_DEVICE);
        crate::aidj::set_channel_source(ia_out.is_some());
        let stream_out = outs.iter().position(|o| o.is_stream);
        let insert_sends: Vec<InsertSend> =
            inserts.iter().map(|i| InsertSend { device: i.send_device.clone(), buf: buf() }).collect();
        Plan {
            chans,
            buses,
            outs,
            inputs,
            monitor_bus,
            ia_out,
            stream_out,
            default_out,
            monitor: buf(),
            program: buf(),
            ret: buf(),
            tmp: buf(),
            mono: buf(),
            pre: buf(),
            lv: buf(),
            inserts,
            insert_sends,
            pfl,
            pfl_outs,
        }
    }

    /// Elige qué se escucha en la escucha `id` (vacío y sin Master = la quita).
    pub fn set_pfl(&mut self, id: &str, keys: Vec<String>, master: bool) {
        if keys.is_empty() && !master && id != PFL_STUDIO {
            self.pfl.retain(|p| p.id != id);
            return;
        }
        let master = master || id == PFL_STUDIO;
        match self.pfl.iter_mut().find(|p| p.id == id) {
            Some(p) => {
                p.keys = keys;
                p.master = master;
            }
            None => self.pfl.push(Pfl { id: id.to_string(), keys, master, buf: vec![0f32; MAX_BLOCK * 2], active: false }),
        }
    }

    /// Hay algun canal con la musica de la app.
    pub fn has_music(&self) -> bool {
        self.chans.iter().any(|c| c.src == Source::Music)
    }

    /// Tarjetas de envio y entradas de retorno de los inserts activos.
    pub fn insert_devices(&self) -> (Vec<String>, Vec<String>) {
        let mut sends = Vec::new();
        let mut returns = Vec::new();
        for i in &self.inserts {
            if !sends.contains(&i.send_device) {
                sends.push(i.send_device.clone());
            }
            if !returns.contains(&i.return_device) {
                returns.push(i.return_device.clone());
            }
        }
        // Las entradas fisicas de los canales se capturan igual que los retornos.
        for i in &self.inputs {
            if i != NONE_DEVICE && !returns.contains(i) {
                returns.push(i.clone());
            }
        }
        (sends, returns)
    }

    /// Mueve un fader en vivo (mientras se arrastra), sin rehacer la mesa.
    pub fn live_gain(&mut self, key: &str, db: f64) {
        if let Some(c) = self.chans.iter_mut().find(|c| c.key == key) {
            c.mg = balance(db_to_gain(db), c.pan);
            let (l, r) = balance(if c.open { db_to_gain(db) } else { 0.0 }, c.pan);
            c.gl.target = l;
            c.gr.target = r;
        } else if let Some(b) = self.buses.iter_mut().find(|b| b.key == key) {
            b.mg = balance(db_to_gain(db), b.pan);
            let (l, r) = balance(if b.open { db_to_gain(db) } else { 0.0 }, b.pan);
            b.gl.target = l;
            b.gr.target = r;
        }
    }

    /// Picos de cada canal y bus desde la ultima lectura (y los reinicia).
    /// Los canales con puerta de ruido llevan además (entrada, ganancia, abierta).
    /// Empieza a medir los canales `keys` (vacío = deja de medir todos).
    pub fn probe_start(&mut self, keys: &[String], rate: f32) {
        for c in self.chans.iter_mut() {
            c.probe = if keys.contains(&c.key) { Some(Box::new(VoiceProbe::new(rate))) } else { None };
        }
    }

    /// Lo medido hasta ahora en cada canal que se está midiendo.
    pub fn probe_results(&self) -> Vec<(String, Option<ProbeResult>)> {
        self.chans.iter().filter_map(|c| c.probe.as_ref().map(|p| (c.key.clone(), p.result()))).collect()
    }

    pub fn take_meters(&mut self) -> Vec<(String, f32, f32, StripDyn)> {
        let mut out = Vec::with_capacity(self.chans.len() + self.buses.len());
        for c in self.chans.iter_mut() {
            let dy = StripDyn { gate: c.gate.as_mut().map(|g| g.take_meter()), lv: c.leveler.as_ref().map(|l| l.meter()), comp: c.comp.as_mut().map(|x| x.take_meter()), max: c.max.as_mut().map(|x| x.take_meter()), maxb: c.max.as_mut().and_then(|x| x.take_bands()), mbc: c.mbc.as_mut().map(|x| x.take_gr()), voice: c.voice.as_mut().map(|v| v.take_meter()) };
            out.push((c.key.clone(), c.meter.l, c.meter.r, dy));
            c.meter = Meter::default();
        }
        for b in self.buses.iter_mut() {
            let dy = StripDyn { gate: None, lv: b.leveler.as_ref().map(|l| l.meter()), comp: b.comp.as_mut().map(|x| x.take_meter()), max: b.max.as_mut().map(|x| x.take_meter()), maxb: b.max.as_mut().and_then(|x| x.take_bands()), mbc: b.mbc.as_mut().map(|x| x.take_gr()), voice: None };
            out.push((b.key.clone(), b.meter.l, b.meter.r, dy));
            b.meter = Meter::default();
        }
        out
    }

    pub fn set_volume(&mut self, v: f32) {
        for o in self.outs.iter_mut() {
            if !o.is_stream && o.device != IA_DEVICE {
                o.vol.target = v;
            }
        }
    }

    pub fn out_index(&self, device: &str) -> Option<usize> {
        self.outs.iter().position(|o| o.device == device)
    }

    /// Mezcla un bloque de `frames` (<= MAX_BLOCK). Las fuentes son estereo
    /// entrelazado; `inputs[i]` corresponde a `self.inputs[i]`.
    pub fn render(&mut self, frames: usize, music: &[f32], preview: &[f32], call: &[f32], inputs: &[&[f32]]) {
        self.render_inserts(frames, music, preview, call, inputs, &[]);
    }

    /// Igual que `render`, pero con el audio que devuelven los procesadores
    /// externos de los inserts (`insert_returns[i]` para `inserts[i]`).
    pub fn render_inserts(
        &mut self,
        frames: usize,
        music: &[f32],
        preview: &[f32],
        call: &[f32],
        inputs: &[&[f32]],
        insert_returns: &[InsertFeed],
    ) {
        let n = frames.min(MAX_BLOCK) * 2;
        for s in self.insert_sends.iter_mut() {
            s.buf[..n].iter_mut().for_each(|x| *x = 0.0);
        }
        for b in self.buses.iter_mut() {
            b.buf[..n].iter_mut().for_each(|x| *x = 0.0);
        }
        for o in self.outs.iter_mut() {
            o.buf[..n].iter_mut().for_each(|x| *x = 0.0);
        }
        for p in self.pfl.iter_mut() {
            p.buf[..n].iter_mut().for_each(|x| *x = 0.0);
            p.active = false;
        }
        let silence: &[f32] = &[];
        self.ret[..n].iter_mut().for_each(|x| *x = 0.0);

        // Latencia de plugins del canal mas lento del grupo sincronizado.
        let sync_max: u32 = self
            .chans
            .iter()
            .filter(|c| c.sync)
            .map(|c| c.fx.iter().map(|f| f.latency()).sum::<u32>())
            .max()
            .unwrap_or(0);
        for c in self.chans.iter_mut() {
            let mut src: &[f32] = match c.src {
                Source::Music => music,
                Source::Preview => preview,
                Source::Call => call,
                Source::Input(i) => inputs.get(i).copied().unwrap_or(silence),
            };
            // Puerta de ruido, lo primero: sobre el nivel real del micro, antes
            // de que el control automático o el nivelador suban el ruido de sala
            // o la voz del otro micro (que se oía como eco).
            let gated = src.len() >= n && c.gate.is_some();
            if gated {
                self.pre[..n].copy_from_slice(&src[..n]);
                if let Some(g) = c.gate.as_mut() {
                    g.process(&mut self.pre[..n]);
                }
            }
            // Ganancia de entrada (o control automatico).
            if src.len() >= n && (c.agc.is_some() || c.input_gain != 1.0) {
                if !gated {
                    self.pre[..n].copy_from_slice(&src[..n]);
                }
                let gain = match c.agc.as_mut() {
                    Some(agc) => agc.gain_for(&self.pre[..n], frames),
                    None => c.input_gain,
                };
                for d in self.pre[..n].iter_mut() {
                    *d *= gain;
                }
                src = &self.pre[..n];
            } else if gated {
                src = &self.pre[..n];
            }
            // Insert de canal: se envia la senal seca y, si el procesador ya
            // devuelve audio, se usa el retorno en lugar del seco.
            if let Some(ii) = c.insert {
                let has_src = src.len() >= n;
                if let Some(send) = self.insert_sends.get_mut(ii) {
                    if has_src {
                        for (d, s) in send.buf[..n].chunks_exact_mut(2).zip(src[..n].chunks_exact(2)) {
                            d[0] += s[0];
                            d[1] += s[1];
                        }
                    }
                }
                if let Some(feed) = insert_returns.get(ii) {
                    if has_src && feed.active && feed.data.len() >= n {
                        src = &feed.data[..n];
                    }
                }
            }
            // Mono: L y R se mezclan y salen iguales por los dos lados.
            if c.mono != 0 && src.len() >= n {
                for (d, s) in self.mono[..n].chunks_exact_mut(2).zip(src[..n].chunks_exact(2)) {
                    let m = match c.mono {
                        2 => s[0],
                        3 => s[1],
                        _ => (s[0] + s[1]) * 0.5,
                    };
                    d[0] = m;
                    d[1] = m;
                }
                src = &self.mono[..n];
            }
            if let Some(p) = c.probe.as_mut() {
                if src.len() >= n {
                    p.process(&src[..n]);
                }
            }
            // Nivelador y compresor del canal (antes del fader).
            if (c.voice.is_some() || c.leveler.is_some() || c.comp.is_some() || c.mbc.is_some() || !c.fx.is_empty() || c.max.is_some() || c.sync) && src.len() >= n {
                self.lv[..n].copy_from_slice(&src[..n]);
                if let Some(v) = c.voice.as_mut() {
                    v.process(&mut self.lv[..n], c.mono != 0);
                }
                if let Some(lv) = c.leveler.as_mut() {
                    lv.process(&mut self.lv[..n], frames);
                }
                if let Some(cp) = c.comp.as_mut() {
                    cp.process(&mut self.lv[..n]);
                }
                if let Some(mb) = c.mbc.as_mut() {
                    mb.process(&mut self.lv[..n]);
                }
                for fx in &c.fx {
                    fx.process(&mut self.lv[..n], frames);
                }
                if let Some(mx) = c.max.as_mut() {
                    mx.process(&mut self.lv[..n]);
                }
                // Grupo sincronizado: espera lo que le falta para ir a la par del mas lento.
                if c.sync {
                    let own: u32 = c.fx.iter().map(|f| f.latency()).sum();
                    c.delay.process(&mut self.lv[..n], sync_max.saturating_sub(own) as usize);
                }
                src = &self.lv[..n];
            }
            // PFL: antes del fader (y del silencio), con su procesado.
            if src.len() >= n {
                for p in self.pfl.iter_mut() {
                    if p.keys.iter().any(|k| *k == c.key) {
                        p.active = true;
                        for (d, v) in p.buf[..n].iter_mut().zip(src[..n].iter()) {
                            *d += *v;
                        }
                    }
                }
            }
            let gl = c.gl.gains(frames);
            let gr = c.gr.gains(frames);
            let sends: &mut Vec<Send> = &mut c.sends;
            if src.len() < n {
                for s in sends.iter_mut() {
                    s.g.gains(frames);
                }
                continue;
            }
            // Canal con su fader en `tmp`: salida, envios post y medidor.
            let tmp = &mut self.tmp[..n];
            tmp.iter_mut().for_each(|x| *x = 0.0);
            add_scaled2(tmp, &src[..n], gl, gr);
            if c.open {
                c.meter.feed(tmp);
            } else {
                c.meter.feed_scaled(&src[..n], c.mg.0, c.mg.1);
            }
            if c.src != Source::Call {
                for (o, v) in self.ret[..n].iter_mut().zip(tmp.iter()) {
                    *o += *v;
                }
            }
            let dst = match c.dest {
                Dest::Bus(i) => &mut self.buses[i].buf[..n],
                Dest::Out(i) => &mut self.outs[i].buf[..n],
            };
            for (o, v) in dst.iter_mut().zip(tmp.iter()) {
                *o += *v;
            }
            for s in sends.iter_mut() {
                let g = s.g.gains(frames);
                let bus = match s.to {
                    Dest::Bus(i) => &mut self.buses[i].buf[..n],
                    Dest::Out(i) => &mut self.outs[i].buf[..n],
                };
                if s.pre {
                    add_scaled(bus, &src[..n], g);
                } else {
                    add_scaled(bus, tmp, g);
                }
            }
        }
        // Una fuente de la app sin canal no sale por ningun sitio: la interfaz
        // lo avisa y deja crear el canal (nada de enrutados ocultos).
        for (bi, b) in self.buses.iter_mut().enumerate() {
            // Insert de bus: se envia la suma del bus antes del fader/pan y,
            // cuando hay retorno, este sustituye al seco.
            if let Some(ii) = b.insert {
                if let Some(send) = self.insert_sends.get_mut(ii) {
                    for (d, s) in send.buf[..n].chunks_exact_mut(2).zip(b.buf[..n].chunks_exact(2)) {
                        d[0] += s[0];
                        d[1] += s[1];
                    }
                }
                if let Some(feed) = insert_returns.get(ii) {
                    if feed.active && feed.data.len() >= n {
                        b.buf[..n].copy_from_slice(&feed.data[..n]);
                    }
                }
            }
            if let Some(lv) = b.leveler.as_mut() {
                lv.process(&mut b.buf[..n], frames);
            }
            if let Some(cp) = b.comp.as_mut() {
                cp.process(&mut b.buf[..n]);
            }
            if let Some(mb) = b.mbc.as_mut() {
                mb.process(&mut b.buf[..n]);
            }
            for fx in &b.fx {
                fx.process(&mut b.buf[..n], frames);
            }
            if let Some(mx) = b.max.as_mut() {
                mx.process(&mut b.buf[..n]);
            }
            for p in self.pfl.iter_mut() {
                if p.keys.iter().any(|k| *k == b.key) {
                    p.active = true;
                    for (d, v) in p.buf[..n].iter_mut().zip(b.buf[..n].iter()) {
                        *d += *v;
                    }
                }
            }
            let gl = b.gl.gains(frames);
            let gr = b.gr.gains(frames);
            if !b.open {
                b.meter.feed_scaled(&b.buf[..n], b.mg.0, b.mg.1);
            }
            scale2(&mut b.buf[..n], gl, gr);
            if b.open {
                b.meter.feed(&b.buf[..n]);
            }
            for &oi in &b.out {
                let out = &mut self.outs[oi].buf[..n];
                for (o, s) in out.iter_mut().zip(b.buf[..n].iter()) {
                    *o += *s;
                }
            }
            if self.monitor_bus == Some(bi) {
                self.monitor[..n].copy_from_slice(&b.buf[..n]);
            }
        }
        // Escuchas del estudio y del mando táctil: a su salida (con el volumen de esa salida).
        for &(id, po) in &self.pfl_outs {
            let master = self.stream_out.unwrap_or(self.default_out);
            if let Some(p) = self.pfl.iter_mut().find(|p| p.id == id) {
                if !p.active && p.master && master != po {
                    let (a, b) = if master < po { let (x, y) = self.outs.split_at_mut(po); (&x[master], &mut y[0]) } else { let (x, y) = self.outs.split_at_mut(master); (&y[0], &mut x[po]) };
                    for (d, v) in b.buf[..n].iter_mut().zip(a.buf[..n].iter()) {
                        *d += *v;
                    }
                } else if p.active {
                    for (d, v) in self.outs[po].buf[..n].iter_mut().zip(p.buf[..n].iter()) {
                        *d += *v;
                    }
                }
            }
        }
        for o in self.outs.iter_mut() {
            let g = o.vol.gains(frames);
            scale(&mut o.buf[..n], g);
            // Nada pasa de -1 dBFS: sin recorte duro en la tarjeta ni en el streaming.
            o.limiter.process(&mut o.buf[..n]);
        }
        if let Some(i) = self.ia_out {
            crate::aidj::feed_f32(&self.outs[i].buf[..n]);
        }
        if self.monitor_bus.is_none() {
            self.monitor[..n].copy_from_slice(&self.outs[self.default_out].buf[..n]);
        }
        match self.stream_out {
            Some(s) => self.program[..n].copy_from_slice(&self.outs[s].buf[..n]),
            None => self.program[..n].copy_from_slice(&self.outs[self.default_out].buf[..n]),
        }
        // Escuchas de los mandos sin PFL pulsado: lo que sale al aire.
        for p in self.pfl.iter_mut() {
            if !p.active && p.master && p.id != PFL_STUDIO {
                p.buf[..n].copy_from_slice(&self.program[..n]);
            }
        }
    }
}

#[cfg(test)]
mod delay_tests {
    use super::*;

    #[test]
    fn delay_line_delays_exactly() {
        let mut d = DelayLine::new(true);
        // 4 tramas de 3 marcos: un impulso en el marco 0 sale en el marco 5.
        let mut out = Vec::new();
        for block in 0..4 {
            let mut io = vec![0.0f32; 6];
            if block == 0 {
                io[0] = 1.0;
                io[1] = -1.0;
            }
            d.process(&mut io, 5);
            out.extend(io);
        }
        let pos = out.chunks_exact(2).position(|f| f[0] == 1.0).unwrap();
        assert_eq!(pos, 5);
        assert_eq!(out[pos * 2 + 1], -1.0);
        // Sin canal sincronizado no se reserva memoria.
        assert!(DelayLine::new(false).buf.is_empty());
    }
}

#[cfg(test)]
mod echo_tests {
    use super::*;

    /// Pasa ruido identico en L y R (una «voz centrada») por la mesa de un
    /// settings.json real (MIRADIO_MIX_JSON) y busca en cada salida: L != R,
    /// copias retrasadas (eco/peine) o inversion de fase.
    #[test]
    fn mix_keeps_centre_clean() {
        let Ok(path) = std::env::var("MIRADIO_MIX_JSON") else { return };
        let mut cfg: MixConfig = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        // Sin inserts (no hay tarjetas): se prueba la mesa en si.
        for c in cfg.mixer_channels.iter_mut() {
            c.insert.enabled = false;
        }
        for b in cfg.mixer_buses.iter_mut() {
            b.insert.enabled = false;
        }
        let mut plan = Plan::build(&cfg, 1.0, None);
        let total = 48_000 * 6;
        let mut seed = 12345u32;
        let mut input = Vec::with_capacity(total);
        for _ in 0..total {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            input.push(((seed >> 8) as f32 / 16_777_216.0 - 0.5) * 0.2);
        }
        let mut outs: Vec<Vec<f32>> = vec![Vec::new(); plan.outs.len()];
        let silence = vec![0.0f32; MAX_BLOCK * 2];
        let mut pos = 0;
        while pos < total {
            let n = (total - pos).min(MAX_BLOCK);
            let mut music = vec![0.0f32; n * 2];
            for i in 0..n {
                music[i * 2] = input[pos + i];
                music[i * 2 + 1] = input[pos + i];
            }
            plan.render(n, &music, &silence[..n * 2], &silence[..n * 2], &[]);
            for (k, o) in plan.outs.iter().enumerate() {
                outs[k].extend_from_slice(&o.buf[..n * 2]);
            }
            pos += n;
        }
        let mut problems = Vec::new();
        for (k, o) in plan.outs.iter().enumerate() {
            let out = &outs[k];
            let frames = out.len() / 2;
            let energy: f32 = out.iter().map(|x| x * x).sum::<f32>() / out.len().max(1) as f32;
            if energy < 1e-9 {
                eprintln!("salida «{}»: silencio", o.device);
                continue;
            }
            let mut lr = 0.0f32;
            for f in out.chunks_exact(2) {
                lr = lr.max((f[0] - f[1]).abs());
            }
            // Correlacion cruzada con la entrada (desde 2 s: niveladores asentados)
            let start = 96_000;
            let corr = |lag: usize, ch: usize| -> f32 {
                let mut s = 0.0f64;
                let mut e = 0.0f64;
                let mut x = 0.0f64;
                for i in start..frames {
                    let a = out[i * 2 + ch] as f64;
                    let b = input[i - lag] as f64;
                    s += a * b;
                    e += a * a;
                    x += b * b;
                }
                (s / (e.sqrt() * x.sqrt()).max(1e-12)) as f32
            };
            let mut best = (0usize, 0.0f32);
            for lag in 0..4800 {
                let c = corr(lag, 0);
                if c.abs() > best.1.abs() {
                    best = (lag, c);
                }
            }
            let mut second = (0usize, 0.0f32);
            for lag in 0..4800 {
                if (lag as i64 - best.0 as i64).abs() < 2 {
                    continue;
                }
                let c = corr(lag, 0);
                if c.abs() > second.1.abs() {
                    second = (lag, c);
                }
            }
            eprintln!(
                "salida «{}»: L-R max {lr:.5}, copia principal retraso {} (corr {:.3}), segunda copia retraso {} (corr {:.3})",
                o.device, best.0, best.1, second.0, second.1
            );
            if lr > 1e-3 || best.1 < 0.9 || second.1.abs() > 0.1 {
                problems.push(o.device.clone());
            }
        }
        assert!(problems.is_empty(), "salidas con problemas: {problems:?}");
    }
}

#[cfg(test)]
mod song_tests {
    use super::*;

    fn seg_stats(x: &[f32], rate: usize) -> Vec<(f32, f32)> {
        // (correlacion L-R, lado/medio en dB) por tramos de 5 s
        let w = rate * 5;
        let frames = x.len() / 2;
        let mut v = Vec::new();
        let mut i = 0;
        while i + w <= frames {
            let (mut sl, mut sr, mut slr, mut m, mut d) = (0f64, 0f64, 0f64, 0f64, 0f64);
            for k in i..i + w {
                let l = x[k * 2] as f64;
                let r = x[k * 2 + 1] as f64;
                sl += l * l;
                sr += r * r;
                slr += l * r;
                m += ((l + r) / 2.0).powi(2);
                d += ((l - r) / 2.0).powi(2);
            }
            v.push(((slr / (sl.sqrt() * sr.sqrt()).max(1e-12)) as f32, (10.0 * (d / m.max(1e-12)).log10()) as f32));
            i += w;
        }
        v
    }

    /// La cancion real por la mesa real y el remuestreo a la tarjeta:
    /// el estereo (correlacion y lado/medio) no debe cambiar.
    #[test]
    fn song_through_mixer_keeps_image() {
        let (Ok(song), Ok(mix)) = (std::env::var("MIRADIO_SONG"), std::env::var("MIRADIO_MIX_JSON")) else { return };
        let pcm = crate::engine::pcm::decode_file(std::path::Path::new(&song), 48_000).unwrap();
        let cfg: MixConfig = serde_json::from_slice(&std::fs::read(mix).unwrap()).unwrap();
        let mut plan = Plan::build(&cfg, 1.0, None);
        let d = plan.out_index("default").expect("salida default");
        let silence = vec![0.0f32; MAX_BLOCK * 2];
        let mut engine_out = Vec::with_capacity(pcm.data.len());
        let frames = pcm.data.len() / 2;
        let mut pos = 0;
        while pos < frames {
            let n = (frames - pos).min(MAX_BLOCK);
            plan.render(n, &pcm.data[pos * 2..(pos + n) * 2], &silence[..n * 2], &silence[..n * 2], &[]);
            engine_out.extend_from_slice(&plan.outs[d].buf[..n * 2]);
            pos += n;
        }
        // Tarjeta a 44,1 kHz como en muchos equipos
        let mut st = crate::engine::resamp::Stretch::new();
        let mut card = Vec::new();
        let mut src_pos = 0usize;
        let ratio = 48_000.0 / 44_100.0;
        let total_out = (frames as f64 / ratio) as usize - 4096;
        let mut done = 0;
        while done < total_out {
            let n = 441.min(total_out - done);
            st.process(
                n,
                ratio,
                |buf, k| {
                    for _ in 0..k {
                        let (l, r) = if src_pos < frames { (engine_out[src_pos * 2], engine_out[src_pos * 2 + 1]) } else { (0.0, 0.0) };
                        buf.push(l);
                        buf.push(r);
                        src_pos += 1;
                    }
                },
                |_, l, r| {
                    card.push(l);
                    card.push(r);
                },
            );
            done += n;
        }
        let a = seg_stats(&pcm.data, 48_000);
        let b = seg_stats(&engine_out, 48_000);
        let c = seg_stats(&card, 44_100);
        let mut worst = 0f32;
        for i in 0..a.len().min(b.len()).min(c.len()) {
            eprintln!("{:4}s archivo corr {:.3} lado {:6.1} dB | mesa corr {:.3} lado {:6.1} dB | tarjeta corr {:.3} lado {:6.1} dB", i * 5, a[i].0, a[i].1, b[i].0, b[i].1, c[i].0, c[i].1);
            worst = worst.max((a[i].1 - b[i].1).abs()).max((a[i].1 - c[i].1).abs());
        }
        assert!(worst < 3.0, "la imagen estereo cambia hasta {worst} dB");
    }
}

#[cfg(test)]
mod pfl_tests {
    use super::*;

    fn cfg(pfl_device: &str, master: bool) -> MixConfig {
        serde_json::from_value(serde_json::json!({
            "mixerChannels": [
                {"id": "mus", "name": "Música", "input": {"kind": "app", "app": "music", "deviceId": ""}, "output": {"kind": "device", "deviceId": "default"}, "gainDb": 0, "muted": false},
                {"id": "cue", "name": "Cue", "input": {"kind": "app", "app": "preview", "deviceId": ""}, "output": {"kind": "device", "deviceId": "default"}, "gainDb": 0, "muted": true}
            ],
            "mixerBuses": [],
            "monitorBusId": "",
            "pflDeviceId": pfl_device,
            "pflMaster": master
        }))
        .unwrap()
    }

    fn block(v: f32) -> Vec<f32> {
        vec![v; 256 * 2]
    }

    #[test]
    fn pfl_is_prefader_and_off_air() {
        let mut plan = Plan::build(&cfg("Cascos", false), 1.0, None);
        // Recién montada la mesa (sin que la interfaz haya mandado nada) la escucha ya lleva el Master.
        assert!(plan.pfl.iter().any(|p| p.id == PFL_STUDIO && p.master && p.keys.is_empty()));
        let cascos = plan.out_index("Cascos").expect("salida de escucha");
        let air = plan.out_index("default").unwrap();
        // El cue está en silencio en la mesa, pero con PFL se oye por los cascos.
        plan.set_pfl(PFL_STUDIO, vec!["ch:cue".into()], false);
        plan.set_pfl("mando-a", vec!["ch:mus".into()], true);
        for _ in 0..40 {
            plan.render(256, &block(0.1), &block(0.3), &block(0.0), &[]);
        }
        let c = plan.outs[cascos].buf[100];
        assert!((c - 0.3).abs() < 0.02, "cascos {c}");
        // Al aire solo la música (el cue sigue callado).
        assert!((plan.outs[air].buf[100] - 0.1).abs() < 0.02, "aire {}", plan.outs[air].buf[100]);
        // El mando oye su PFL (la música), no el del estudio.
        let m = plan.pfl.iter().find(|p| p.id == "mando-a").unwrap().buf[100];
        assert!((m - 0.1).abs() < 0.02, "mando {m}");
        // Sin PFL, el mando oye el Master y la escucha del estudio también (siempre, sin opción).
        plan.set_pfl("mando-a", vec![], true);
        plan.set_pfl(PFL_STUDIO, vec![], false);
        plan.render(256, &block(0.1), &block(0.3), &block(0.0), &[]);
        assert!((plan.pfl.iter().find(|p| p.id == "mando-a").unwrap().buf[100] - plan.program[100]).abs() < 1e-6);
        assert!((plan.outs[cascos].buf[100] - 0.1).abs() < 0.02, "cascos sin PFL {}", plan.outs[cascos].buf[100]);
        // Quitar la escucha de un mando la borra; la del estudio se queda.
        plan.set_pfl("mando-a", vec![], false);
        assert!(plan.pfl.iter().all(|p| p.id != "mando-a"));
        // Se mantiene al rehacer la mesa.
        plan.set_pfl(PFL_STUDIO, vec!["ch:cue".into()], false);
        let plan2 = Plan::build(&cfg("Cascos", true), 1.0, Some(&plan));
        let st = plan2.pfl.iter().find(|p| p.id == PFL_STUDIO).unwrap();
        assert_eq!(st.keys, vec!["ch:cue".to_string()]);
        assert!(st.master);
    }

    #[test]
    fn pfl_never_on_air_output() {
        let plan = Plan::build(&cfg("default", false), 1.0, None);
        assert!(plan.pfl_outs.is_empty());
    }

    /// La táctil con su propia salida: cada técnico oye lo suyo.
    #[test]
    fn touch_has_its_own_pfl_output() {
        let mk = |studio: &str, touch: &str, prev: Option<&Plan>| {
            let mut c = cfg(studio, false);
            c.pfl_touch_device_id = touch.into();
            Plan::build(&c, 1.0, prev)
        };
        let mut plan = mk("Cascos", "Cascos 2", None);
        plan.set_pfl(PFL_TOUCH, vec!["ch:cue".into()], true);
        for _ in 0..40 {
            plan.render(256, &block(0.1), &block(0.3), &block(0.0), &[]);
        }
        let at = |p: &Plan, d: &str| p.outs[p.out_index(d).unwrap()].buf[100];
        assert!((at(&plan, "Cascos 2") - 0.3).abs() < 0.02, "táctil: el cue");
        assert!((at(&plan, "Cascos") - 0.1).abs() < 0.02, "estudio: el Master");
        assert!((at(&plan, "default") - 0.1).abs() < 0.02, "el aire no cambia");
        // Al rehacer la mesa sigue igual; por la misma tarjeta es la del estudio.
        let again = mk("Cascos", "Cascos 2", Some(&plan));
        assert_eq!(again.pfl.iter().find(|p| p.id == PFL_TOUCH).unwrap().keys, vec!["ch:cue".to_string()]);
        for same in ["Cascos", ""] {
            let p = mk("Cascos", same, Some(&plan));
            assert_eq!(p.pfl_outs.len(), 1);
            assert!(p.pfl.iter().all(|x| x.id != PFL_TOUCH));
        }
        // El estudio sin escucha y la táctil con la suya.
        assert_eq!(mk("", "Cascos 2", None).pfl_outs.len(), 1);
    }
}
