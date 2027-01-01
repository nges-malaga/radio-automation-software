//! Reproductor de radio con decks y crossfade (version nativa de audio.ts).
//!
//! Corre en el hilo de control: cada pocos milisegundos `tick` mira donde va
//! la pista y programa cruces, fundidos y saltos sobre las voces del motor.
//! La decodificacion es asincrona: las operaciones que necesitan una pista
//! aun no decodificada quedan pendientes y se completan en un tick posterior.

use std::sync::Arc;

use serde::Deserialize;

use super::pcm::Pcm;
use super::voices::{Env, Voice, Voices};

/// Parte del motor que maneja el reproductor (vive bajo el candado de audio).
pub struct PlayCore {
    pub rate: u32,
    /// Reloj del motor en frames
    pub now: u64,
    pub voices: Voices,
    /// Cuñas de las acciones: suenan por el canal de música, pero no las para
    /// ni las funde el transporte de la lista.
    pub carts: Voices,
    /// Nivel cuadratico medio reciente de la musica (deteccion de silencio)
    pub music_ms: f32,
    /// Nivel cuadratico medio de lo que recibe el streaming (detector de silencio)
    pub sig_ms: f32,
    /// El detector de silencio solo vale si la musica tiene canal en la mesa
    pub sig_valid: bool,
    /// Audio de internet en directo (eventos de emision)
    pub live: Option<super::live::LiveIn>,
}

impl PlayCore {
    pub fn new(rate: u32) -> Self {
        PlayCore { rate, now: 0, voices: Voices::default(), carts: Voices::default(), music_ms: 0.0, sig_ms: 0.0, sig_valid: true, live: None }
    }

    pub fn secs(&self, frames: u64) -> f64 {
        frames as f64 / self.rate as f64
    }

    pub fn frames(&self, secs: f64) -> u64 {
        (secs.max(0.0) * self.rate as f64).round() as u64
    }
}

/// Cuña sin Segue: la siguiente orden sale este tiempo antes de su final.
const CART_LEAD: f64 = 0.12;

/// Una cuña de una acción que está sonando.
struct CartOn {
    voice: u64,
    id: String,
    /// Instante en que ya puede entrar lo siguiente (Segue)
    mix_at: u64,
    mixed: bool,
    /// Instante en que empieza su Fade Out, y su final
    fade_at: Option<u64>,
    end_at: u64,
}

/// Datos de una pista que el motor necesita (el resto de la ficha se ignora).
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TrackInfo {
    pub id: String,
    pub file: String,
    pub title: String,
    pub artist: String,
    pub trim_start: f64,
    pub trim_end: Option<f64>,
    pub trim_manual: bool,
    pub gain_db: Option<f64>,
    pub mix_point: f64,
    pub fade_out_start: f64,
    pub duration_secs: f64,
    /// Tipo de medio ("" = música; «jingle»…). Jingles, programas y
    /// comerciales no llevan fundidos automáticos.
    pub media_type: String,
    /// Puntos de mezcla/fade puestos por el análisis (no a mano)
    pub markers_auto: bool,
    /// Intro superpuesto (audio de un bloque de intros o pisador) sobre esta pista
    pub intro_overlay: Option<Overlay>,
    /// Pisador del final: suena sobre el paso a la siguiente
    pub outro_overlay: Option<Overlay>,
}

impl TrackInfo {
    fn overlays(&self) -> impl Iterator<Item = &Overlay> {
        self.intro_overlay.iter().chain(self.outro_overlay.iter())
    }
}

/// Audios superpuestos de la pista que ya están cargados.
fn ready_overlays(t: &TrackInfo, ld: &mut dyn Loader) -> Vec<(Overlay, Arc<Pcm>)> {
    t.overlays()
        .filter_map(|o| match ld.get(&o.as_track()) {
            Load::Ready(p) => Some((o.clone(), p)),
            _ => None,
        })
        .collect()
}

/// Audio que suena encima del hueco inicio→intro de una pista.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Overlay {
    pub file: String,
    /// Segundo del archivo de la pista donde empieza
    pub at: f64,
    pub gain_db: f64,
    /// Cut in y cut out del propio audio (segundos de su archivo)
    pub from: f64,
    pub to: Option<f64>,
    /// Su fade out: desde aquí (segundos de su archivo) baja hasta el final
    pub fade_out: f64,
    #[serde(skip)]
    pub key: String,
}

impl Overlay {
    /// Ficha para pedirlo al cargador (mismo cache que las pistas).
    fn as_track(&self) -> TrackInfo {
        TrackInfo { id: self.key.clone(), file: self.file.clone(), ..Default::default() }
    }
}

/// Pide la pista y su intro, sin esperar.
fn want_all(ld: &mut dyn Loader, t: &TrackInfo) {
    ld.want(t);
    for o in t.overlays() {
        ld.want(&o.as_track());
    }
}

fn trim_start_of(t: &TrackInfo) -> f64 {
    t.trim_start.max(0.0)
}

fn trim_end_of(t: &TrackInfo, duration: f64) -> f64 {
    let start = trim_start_of(t);
    let mut raw = t.trim_end.unwrap_or(duration);
    // Un recorte automatico que se come mas de la mitad de la cancion es un
    // error del analisis, no silencio: se ignora. El recorte manual se respeta.
    if !t.trim_manual && t.trim_end.is_some() && raw < duration / 2.0 {
        raw = duration;
    }
    (start + 0.2).max(duration.min(raw))
}

fn norm_gain_of(t: &TrackInfo) -> f32 {
    // Tipos de medio sin nivelar (Ajustes › Tipos de medio): tal cual.
    if !t.media_type.is_empty() && !crate::settings::media_rule(&t.media_type).normalize {
        return 1.0;
    }
    match t.gain_db {
        Some(db) if db.is_finite() => (10f64.powf(db / 20.0)).clamp(0.01, 16.0) as f32,
        _ => 1.0,
    }
}

pub enum Load {
    Ready(Arc<Pcm>),
    Pending,
    Failed(String),
}

/// Fuente de PCM decodificado (cache con decodificacion en segundo plano).
pub trait Loader {
    /// Devuelve la pista si ya esta; si no, la pide y devuelve Pending.
    fn get(&mut self, t: &TrackInfo) -> Load;
    /// Pide la pista sin esperar.
    fn want(&mut self, t: &TrackInfo) {
        let _ = self.get(t);
    }
    /// Indica que pistas conviene conservar en memoria.
    fn keep(&mut self, ids: &[&str]);
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Tick { pos: f64, total: f64 },
    Index(i64),
    Ended,
    Diag(String),
    /// Cuña de una acción: «ready», «start», «end» o «error»
    Cart { id: String, state: &'static str, message: String },
}

#[derive(Clone, Copy, Debug)]
struct Deck {
    voice: u64,
    start_at: u64,
    /// Segundos del PCM donde empezo esta voz
    from: f64,
    /// Base de la pista (inicio del recorte)
    offset: f64,
    /// Fin de la pista (fin del recorte)
    end: f64,
    /// Duracion total del archivo (diagnostico)
    duration: f64,
    fade_out_set: bool,
    /// Hasta aquí dura su fundido de entrada: el de salida no lo pisa
    rise_until: u64,
}

enum Pending {
    Play { idx: usize, pos: Option<f64>, seek_rel: Option<f64>, fast: bool, xfade: bool },
    Prepare { idx: usize, pos_rel: f64 },
    Crossfade { next: usize, keep_current: bool, remaining: f64 },
}

pub struct Player {
    pub fade_seconds: f64,
    /// La siguiente entra con fundido; si no, a volumen completo (con un
    /// arranque de 30 ms para que no chasquee) y solo baja la que sale.
    pub fade_in: bool,
    /// Solo para pruebas: fuerza la duración del cruce de los tipos sin
    /// fundidos (si no, la de Ajustes › Tipos de medio).
    pub whole_xfade: Option<f64>,
    /// El cruce en marcha es de potencia constante (segundos; 0 = no)
    eq_next: f64,
    pub loop_playlist: bool,
    pub silence_skip: bool,
    pub silence_threshold_db: f64,

    playlist: Vec<TrackInfo>,
    index: i64,
    deck: Option<Deck>,
    paused_offset: Option<f64>,
    fading_until: Option<u64>,
    preloaded_for: i64,
    fade_attempt_for: i64,
    silent_since: Option<u64>,
    pending: Option<Pending>,
    /// Pistas que fallaron seguidas al intentar sonar (evita bucles)
    fail_streak: usize,
    events: Vec<Event>,
    /// Superpuestos ya programados (o pasados) de la pista que suena
    ovl_done: Vec<String>,
    /// Cuñas de las acciones cargadas (id → ficha y audio) y las que suenan
    carts: std::collections::HashMap<String, (TrackInfo, Arc<Pcm>)>,
    carts_on: Vec<CartOn>,
}

const SILENCE_SECONDS: f64 = 3.0;
const PRELOAD_LEAD: f64 = 30.0;

impl Default for Player {
    fn default() -> Self {
        Player {
            fade_seconds: 6.0,
            fade_in: false,
            whole_xfade: None,
            eq_next: 0.0,
            loop_playlist: false,
            silence_skip: false,
            silence_threshold_db: -55.0,
            playlist: Vec::new(),
            index: -1,
            deck: None,
            paused_offset: None,
            fading_until: None,
            preloaded_for: -1,
            fade_attempt_for: -1,
            silent_since: None,
            pending: None,
            fail_streak: 0,
            ovl_done: Vec::new(),
            carts: Default::default(),
            carts_on: Vec::new(),
            events: Vec::new(),
        }
    }
}

impl Player {
    pub fn drain_events(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.events)
    }

    pub fn index(&self) -> i64 {
        self.index
    }

    /// Id de la pista actual ("" si no hay)
    pub fn current_id(&self) -> String {
        usize::try_from(self.index).ok().and_then(|i| self.playlist.get(i)).map(|t| t.id.clone()).unwrap_or_default()
    }

    /// Sin nadie al mando la lista no se acaba nunca: se repite.
    pub fn keep_going(&mut self, core: &mut PlayCore, ld: &mut dyn Loader) {
        self.loop_playlist = true;
        // Se había acabado justo antes de notarlo.
        if self.deck.is_none() && self.pending.is_none() && self.paused_offset.is_none() && self.index >= 0 && !self.playlist.is_empty() {
            self.play_at(0, core, ld);
        }
    }

    pub fn is_paused(&self) -> bool {
        self.paused_offset.is_some()
    }

    pub fn is_playing(&self, core: &PlayCore) -> bool {
        self.deck.map(|d| core.voices.alive(d.voice)).unwrap_or(false)
            || matches!(self.pending, Some(Pending::Play { .. }))
    }

    pub fn set_playlist(&mut self, tracks: Vec<TrackInfo>, ld: &mut dyn Loader) {
        let prev_id = if self.index >= 0 {
            self.playlist.get(self.index as usize).map(|t| t.id.clone())
        } else {
            None
        };
        self.playlist = tracks;
        for t in self.playlist.iter_mut() {
            for o in t.intro_overlay.iter_mut().chain(t.outro_overlay.iter_mut()) {
                o.key = format!("ovl:{}", o.file);
            }
        }
        for t in self.playlist.iter().take(2) {
            want_all(ld, t);
        }
        if let Some(id) = prev_id {
            // La misma pista puede estar varias veces (una cuña que se repite):
            // se queda la aparición más cercana a donde estaba, no la primera.
            // Antes saltaba a una anterior y volvía a sonar lo que la seguía.
            let old = self.index;
            self.index = self
                .playlist
                .iter()
                .enumerate()
                .filter(|(_, t)| t.id == id)
                .map(|(i, _)| i as i64)
                .min_by_key(|i| ((i - old).abs(), -i))
                .unwrap_or(-1);
        } else if self.index >= self.playlist.len() as i64 {
            self.index = -1;
        }
        self.events.push(Event::Index(self.index));
    }

    pub fn play_at(&mut self, idx: usize, core: &mut PlayCore, ld: &mut dyn Loader) {
        if idx >= self.playlist.len() {
            return;
        }
        self.pending = Some(Pending::Play { idx, pos: None, seek_rel: None, fast: false, xfade: false });
        self.resolve(core, ld);
    }

    pub fn prepare(&mut self, idx: usize, pos_rel: f64, core: &mut PlayCore, ld: &mut dyn Loader) {
        if idx >= self.playlist.len() {
            return;
        }
        self.pending = Some(Pending::Prepare { idx, pos_rel });
        self.resolve(core, ld);
    }

    pub fn restore_at(&mut self, idx: usize, pos_rel: f64, autoplay: bool, core: &mut PlayCore, ld: &mut dyn Loader) {
        if !autoplay {
            self.prepare(idx, pos_rel, core, ld);
            return;
        }
        if idx >= self.playlist.len() {
            return;
        }
        let seek = if pos_rel > 0.0 { Some(pos_rel) } else { None };
        self.pending = Some(Pending::Play { idx, pos: None, seek_rel: seek, fast: false, xfade: false });
        self.resolve(core, ld);
    }

    pub fn toggle(&mut self, core: &mut PlayCore, ld: &mut dyn Loader) {
        if self.index < 0 {
            self.play_at(0, core, ld);
            return;
        }
        if let Some(pos) = self.paused_offset {
            let idx = self.index as usize;
            if idx >= self.playlist.len() {
                self.paused_offset = None;
                return;
            }
            self.pending = Some(Pending::Play { idx, pos: Some(pos), seek_rel: None, fast: false, xfade: false });
            self.resolve(core, ld);
            return;
        }
        if self.deck.map(|d| core.voices.alive(d.voice)).unwrap_or(false) {
            self.pause(core);
            return;
        }
        let idx = self.index as usize;
        self.play_at(idx, core, ld);
    }

    pub fn next(&mut self, core: &mut PlayCore, ld: &mut dyn Loader) {
        let n = self.playlist.len();
        if n == 0 {
            return;
        }
        let i = ((self.index + 1).rem_euclid(n as i64)) as usize;
        self.skip_to(i, core, ld);
    }

    pub fn prev(&mut self, core: &mut PlayCore, ld: &mut dyn Loader) {
        let n = self.playlist.len();
        if n == 0 {
            return;
        }
        let i = ((self.index - 1).rem_euclid(n as i64)) as usize;
        self.skip_to(i, core, ld);
    }

    /// Salto manual: con algo sonando, transicion en vez de corte.
    fn skip_to(&mut self, idx: usize, core: &mut PlayCore, ld: &mut dyn Loader) {
        let xfade = self.deck.is_some() && self.paused_offset.is_none();
        self.pending = Some(Pending::Play { idx, pos: None, seek_rel: None, fast: false, xfade });
        self.resolve(core, ld);
    }

    /// Fundido de salida al saltar: el del crossfade, entre 1 y 4 s.
    fn skip_fade(&self) -> f64 {
        if self.fade_seconds > 0.0 { self.fade_seconds.clamp(1.0, 4.0) } else { 1.5 }
    }

    pub fn seek(&mut self, rel: f64, core: &mut PlayCore, ld: &mut dyn Loader) {
        if self.index < 0 {
            return;
        }
        let idx = self.index as usize;
        let Some(track) = self.playlist.get(idx).cloned() else { return };
        if self.paused_offset.is_some() {
            if let Load::Ready(pcm) = ld.get(&track) {
                let start = trim_start_of(&track);
                let end = trim_end_of(&track, pcm.duration());
                let r = rel.clamp(0.0, (end - start - 0.2).max(0.0));
                self.paused_offset = Some(start + r);
                self.events.push(Event::Tick { pos: r, total: end - start });
            }
            return;
        }
        self.pending = Some(Pending::Play { idx, pos: None, seek_rel: Some(rel), fast: true, xfade: false });
        self.resolve(core, ld);
    }

    pub fn pause(&mut self, core: &mut PlayCore) {
        self.pending = None;
        let Some(d) = self.deck else { return };
        let pos = self.deck_pos(&d, core);
        self.paused_offset = Some(pos.clamp(d.from, d.end));
        self.events.push(Event::Tick { pos: self.paused_offset.unwrap() - d.offset, total: d.end - d.offset });
        core.voices.stop_all_now();
        self.deck = None;
        self.fading_until = None;
    }

    /// Pausa con fundido de `secs` (entrada de un evento en directo).
    pub fn fade_pause(&mut self, secs: f64, core: &mut PlayCore) {
        self.pending = None;
        let Some(d) = self.deck else { return };
        let pos = self.deck_pos(&d, core);
        self.paused_offset = Some(pos.clamp(d.from, d.end));
        self.events.push(Event::Tick { pos: self.paused_offset.unwrap() - d.offset, total: d.end - d.offset });
        core.voices.fade_stop_all(core.now, core.frames(secs.max(0.02)));
        self.deck = None;
        self.fading_until = None;
    }

    /// Detiene todo sin recordar posicion (lista vaciada, cierre).
    pub fn stop(&mut self, core: &mut PlayCore) {
        self.pending = None;
        core.voices.fade_stop_all(core.now, core.frames(0.05));
        self.deck = None;
        self.paused_offset = None;
        self.fading_until = None;
    }

    // ------------------------------------------------------------ internals

    /// Lo que suena ahora para las marcas de sincronía:
    /// (id, título, artista, segundo del archivo, duración).
    pub fn now_playing(&self, core: &PlayCore) -> Option<(String, String, String, f64, f64)> {
        let d = self.deck?;
        if self.index < 0 || core.now < d.start_at {
            return None;
        }
        let t = self.playlist.get(self.index as usize)?;
        Some((t.id.clone(), t.title.clone(), t.artist.clone(), self.deck_pos(&d, core), d.duration))
    }

    fn deck_pos(&self, d: &Deck, core: &PlayCore) -> f64 {
        if core.now <= d.start_at {
            d.from
        } else {
            d.from + core.secs(core.now - d.start_at)
        }
    }

    fn resolve(&mut self, core: &mut PlayCore, ld: &mut dyn Loader) {
        let Some(p) = self.pending.take() else { return };
        match p {
            Pending::Play { idx, pos, seek_rel, fast, xfade } => {
                let Some(track) = self.playlist.get(idx).cloned() else { return };
                match ld.get(&track) {
                    Load::Pending => self.pending = Some(Pending::Play { idx, pos, seek_rel, fast, xfade }),
                    Load::Failed(e) => self.load_failed(idx, &track, &e, core, ld),
                    Load::Ready(pcm) => {
                        self.fail_streak = 0;
                        let dur = pcm.duration();
                        let start = trim_start_of(&track).min((dur - 0.2).max(0.0));
                        let end = trim_end_of(&track, dur);
                        let at = match (pos, seek_rel) {
                            (Some(p), _) => p,
                            (None, Some(rel)) => start + rel.clamp(0.0, (end - start - 0.2).max(0.0)),
                            (None, None) => start,
                        };
                        // Siguiente/anterior con algo sonando: la actual se
                        // funde (no se corta en seco) y la nueva entra ya.
                        let out = if xfade { self.skip_fade() } else { 0.05 };
                        core.voices.fade_stop_all(core.now, core.frames(out));
                        self.paused_offset = None;
                        if self.index != idx as i64 {
                            self.index = idx as i64;
                            self.events.push(Event::Index(self.index));
                        } else if pos.is_none() && seek_rel.is_none() {
                            self.events.push(Event::Index(self.index));
                        }
                        let delay = if fast { 0.03 } else { 0.05 };
                        let ovl = ready_overlays(&track, ld);
                        self.start_deck(&track, pcm, at, delay, core, ovl);
                        if let Some(next) = self.playlist.get(idx + 1) {
                            want_all(ld, next);
                        }
                    }
                }
            }
            Pending::Prepare { idx, pos_rel } => {
                let Some(track) = self.playlist.get(idx).cloned() else { return };
                match ld.get(&track) {
                    Load::Pending => self.pending = Some(Pending::Prepare { idx, pos_rel }),
                    Load::Failed(e) => self.events.push(Event::Diag(format!("{}: {e}", track.title))),
                    Load::Ready(pcm) => {
                        let dur = pcm.duration();
                        let start = trim_start_of(&track).min((dur - 0.2).max(0.0));
                        let end = trim_end_of(&track, dur);
                        self.index = idx as i64;
                        let off = (start + pos_rel.max(0.0)).min(end - 0.2).max(start);
                        self.paused_offset = Some(off);
                        self.events.push(Event::Index(self.index));
                        self.events.push(Event::Tick { pos: off - start, total: end - start });
                    }
                }
            }
            Pending::Crossfade { next, keep_current, remaining } => {
                self.finish_crossfade(next, keep_current, remaining, core, ld);
            }
        }
    }

    fn load_failed(&mut self, idx: usize, track: &TrackInfo, err: &str, core: &mut PlayCore, ld: &mut dyn Loader) {
        let name = if track.title.is_empty() { "Pista" } else { track.title.as_str() };
        self.events.push(Event::Diag(format!("No se pudo leer «{name}»: {err}. Se pasa a la siguiente.")));
        self.fail_streak += 1;
        if self.fail_streak < self.playlist.len() && idx + 1 < self.playlist.len() {
            self.play_at(idx + 1, core, ld);
        } else {
            self.fail_streak = 0;
            self.deck = None;
            self.events.push(Event::Tick { pos: 0.0, total: 0.0 });
            self.events.push(Event::Ended);
        }
    }

    fn start_deck(&mut self, track: &TrackInfo, pcm: Arc<Pcm>, position: f64, delay: f64, core: &mut PlayCore, ovl: Vec<(Overlay, Arc<Pcm>)>) {
        let dur = pcm.duration();
        let end = trim_end_of(track, dur);
        let start = trim_start_of(track).max((end - 0.3).min(position));
        let start_at = core.now + core.frames(delay);
        let rate = core.rate as f64;
        let voice = core.voices.add(Voice {
            id: 0,
            pcm,
            start_at,
            from: (start * rate) as usize,
            end: (end * rate) as usize,
            stop_at: None,
            gain: Env::constant(1.0),
            norm: norm_gain_of(track),
        });
        self.deck = Some(Deck {
            voice,
            start_at,
            from: start,
            offset: trim_start_of(track),
            end,
            duration: dur,
            fade_out_set: false,
            rise_until: start_at,
        });
        self.add_overlay(track, ovl, start, start_at, core);
        self.fading_until = None;
        self.preloaded_for = -1;
        self.fade_attempt_for = -1;
        self.silent_since = None;
    }

    /// Programa el intro sobre la pista que arranca en `start_at` desde `from`.
    fn add_overlay(&mut self, _track: &TrackInfo, ovl: Vec<(Overlay, Arc<Pcm>)>, from: f64, start_at: u64, core: &mut PlayCore) {
        self.ovl_done.clear();
        for (o, pcm) in ovl {
            self.add_one_overlay(&o, pcm, from, start_at, core);
        }
    }

    fn add_one_overlay(&mut self, o: &Overlay, pcm: Arc<Pcm>, from: f64, start_at: u64, core: &mut PlayCore) {
        self.ovl_done.push(o.key.clone());
        let delay = o.at - from;
        if delay < -0.05 {
            return; // ya se paso el momento
        }
        let begin = start_at + core.frames(delay.max(0.0));
        // Sus cortes, en muestras del propio audio
        let rate = core.rate as f64;
        let end = o.to.map_or(pcm.frames(), |t| ((t.max(0.0) * rate) as usize).min(pcm.frames()));
        let first = (o.from.max(0.0) * rate) as usize;
        if first >= end {
            return;
        }
        let mut gain = Env::constant(1.0);
        let fade = (o.fade_out.max(0.0) * rate) as usize;
        if fade > first && fade < end {
            gain.schedule(begin + (fade - first) as u64, 1.0, begin + (end - first) as u64, 0.0);
        }
        core.voices.add(Voice {
            id: 0,
            pcm,
            start_at: begin,
            from: first,
            end,
            stop_at: None,
            gain,
            norm: (10f64.powf(o.gain_db / 20.0)).clamp(0.01, 16.0) as f32,
        });
    }

    /// Un pisador que llega con la pista ya sonando (se genera mientras
    /// suena) se programa en cuanto está cargado, si aún no pasó su momento.
    fn late_overlays(&mut self, d: &Deck, core: &mut PlayCore, ld: &mut dyn Loader) {
        if self.paused_offset.is_some() || self.index < 0 {
            return;
        }
        let Some(t) = self.playlist.get(self.index as usize) else { return };
        let missing: Vec<Overlay> = t.overlays().filter(|o| !self.ovl_done.contains(&o.key)).cloned().collect();
        for o in missing {
            if let Load::Ready(p) = ld.get(&o.as_track()) {
                self.add_one_overlay(&o, p, d.from, d.start_at, core);
            }
        }
    }

    fn mix_point_of(&self, idx: i64) -> f64 {
        self.playlist
            .get(idx.max(0) as usize)
            .filter(|t| !(t.markers_auto && crate::library::no_auto_fades(&t.media_type)))
            .map(|t| t.mix_point.max(0.0))
            .unwrap_or(0.0)
    }

    /// El mix va al final de la pista: en la primera mitad se ignora.
    fn usable_mix_point(&self, d: &Deck) -> f64 {
        let p = self.mix_point_of(self.index);
        if p <= 0.0 {
            return 0.0;
        }
        let middle = d.offset + (d.end - d.offset) / 2.0;
        if p > middle && p < d.end {
            p
        } else {
            0.0
        }
    }

    /// Fade out: el de su punto. En jingles, programas y comerciales solo
    /// si está puesto a mano (el automático no cuenta).
    fn fade_out_of(&self, idx: i64) -> f64 {
        self.playlist
            .get(idx.max(0) as usize)
            .filter(|t| !(t.markers_auto && crate::library::no_auto_fades(&t.media_type)))
            .map(|t| t.fade_out_start.max(0.0))
            .unwrap_or(0.0)
    }

    /// Jingle, programa o comercial: sin cruce automático.
    fn whole(&self, idx: i64) -> bool {
        idx >= 0 && self.playlist.get(idx as usize).is_some_and(|t| crate::library::no_auto_fades(&t.media_type))
    }

    fn next_index(&self) -> i64 {
        let n = self.playlist.len() as i64;
        if self.index + 1 < n {
            self.index + 1
        } else if self.loop_playlist && n > 1 {
            0
        } else {
            -1
        }
    }

    // ------------------------------------------------------------ cuñas de las acciones

    /// Deja una cuña lista para sonar (o avisa de que no se pudo leer).
    pub fn cart_loaded(&mut self, t: TrackInfo, res: Result<Arc<Pcm>, String>) {
        let id = t.id.clone();
        let (state, message) = match res {
            Ok(p) => {
                self.carts.insert(id.clone(), (t, p));
                ("ready", String::new())
            }
            Err(e) => ("error", e),
        };
        self.events.push(Event::Cart { id, state, message });
    }

    /// Lanza una cuña ya cargada, con su recorte y su nivel.
    pub fn cart_play(&mut self, id: &str, core: &mut PlayCore) {
        let Some((t, pcm)) = self.carts.get(id).cloned() else {
            self.events.push(Event::Cart { id: id.into(), state: "error", message: "la cuña no está cargada".into() });
            return;
        };
        let end = trim_end_of(&t, pcm.duration());
        let rate = core.rate as f64;
        let from = trim_start_of(&t).min((end - 0.2).max(0.0));
        // Como en la lista: manda el Segue; si no tiene, la transición de su
        // tipo; y si es seca, un pelo antes del final (lo que tarda la orden).
        let auto = t.markers_auto && crate::library::no_auto_fades(&t.media_type);
        let rule = crate::settings::media_rule(&t.media_type);
        let mix = if !auto && t.mix_point > from + (end - from) / 2.0 && t.mix_point < end {
            t.mix_point
        } else if rule.transition == "constant" && rule.crossfade >= 0.1 {
            end - rule.crossfade.min(5.0)
        } else {
            end - CART_LEAD
        };
        let at = |secs: f64| core.now + core.frames((secs - from).max(0.0));
        let (mix_at, end_at) = (at(mix.max(from + (end - from) / 2.0)), at(end));
        let fade_at = (!auto && t.fade_out_start > from && t.fade_out_start < end).then(|| at(t.fade_out_start));
        let voice = core.carts.add(Voice {
            id: 0,
            pcm,
            start_at: core.now,
            from: (from * rate) as usize,
            end: (end * rate) as usize,
            stop_at: None,
            gain: Env::constant(1.0),
            norm: norm_gain_of(&t),
        });
        self.carts_on.push(CartOn { voice, id: id.to_string(), mix_at, mixed: false, fade_at, end_at });
        self.events.push(Event::Cart { id: id.into(), state: "start", message: String::new() });
    }

    /// Corta las cuñas que suenan, con fundido, y suelta las cargadas.
    pub fn cart_stop(&mut self, secs: f64, core: &mut PlayCore) {
        core.carts.fade_stop_all(core.now, core.frames(secs.max(0.02)));
        self.carts.clear();
    }

    fn cart_tick(&mut self, core: &mut PlayCore) {
        let (events, loaded) = (&mut self.events, &mut self.carts);
        self.carts_on.retain_mut(|c| {
            let id = &c.id;
            let on = core.carts.alive(c.voice);
            if on && c.fade_at.is_some_and(|f| core.now >= f) {
                c.fade_at = None;
                if let Some(v) = core.carts.get_mut(c.voice).filter(|v| v.stop_at.is_none()) {
                    let cur = v.gain.value_at(core.now);
                    v.gain.schedule(core.now, cur, c.end_at.max(core.now + 1), 0.0);
                }
            }
            if on && !c.mixed && core.now >= c.mix_at {
                c.mixed = true;
                events.push(Event::Cart { id: id.clone(), state: "mix", message: String::new() });
            }
            if !on {
                loaded.remove(id); // ya sonó: su audio no se queda en memoria
                events.push(Event::Cart { id: id.clone(), state: "end", message: String::new() });
            }
            on
        });
    }

    pub fn tick(&mut self, core: &mut PlayCore, ld: &mut dyn Loader) {
        self.cart_tick(core);
        if self.pending.is_some() {
            self.resolve(core, ld);
        }
        self.keep_cache(ld);
        let Some(mut d) = self.deck else { return };
        self.late_overlays(&d, core, ld);
        let total = d.end - d.offset;
        let pos = self.deck_pos(&d, core);
        let remaining = d.end - pos;

        if pos < d.offset {
            self.events.push(Event::Tick { pos: 0.0, total });
            return;
        }

        if self.silence_skip && core.sig_valid && core.now > d.start_at {
            let threshold = 10f64.powf(self.silence_threshold_db / 20.0);
            let rms = (core.sig_ms.max(0.0) as f64).sqrt();
            if rms < threshold {
                match self.silent_since {
                    None => self.silent_since = Some(core.now),
                    Some(since) if core.secs(core.now - since) >= SILENCE_SECONDS => {
                        self.silent_since = None;
                        self.report_early(&d, "Silencio detectado", pos);
                        let next = self.next_index();
                        if next >= 0 && next != self.index {
                            self.play_at(next as usize, core, ld);
                        } else {
                            self.finish(core, ld);
                        }
                        return;
                    }
                    _ => {}
                }
            } else {
                self.silent_since = None;
            }
        }

        let next = self.next_index();
        if next >= 0 && next != self.index && remaining <= PRELOAD_LEAD.max(self.fade_seconds + 15.0) && self.preloaded_for != next {
            self.preloaded_for = next;
            if let Some(t) = self.playlist.get(next as usize) {
                want_all(ld, t);
            }
        }

        if let Some(until) = self.fading_until {
            if core.now > until {
                self.fading_until = None;
            }
        }
        let crossing = matches!(self.pending, Some(Pending::Crossfade { .. }));
        let fading = self.fading_until.is_some() || crossing;

        if pos >= d.end || !core.voices.alive(d.voice) && core.now > d.start_at {
            self.report_early(&d, "Fin de pista", pos);
            self.finish(core, ld);
            return;
        }

        // Fade out: desde su punto hasta el final, la pista baja al silencio.
        let fade_out = self.fade_out_of(self.index);
        // No espera a que termine de irse la anterior: un spot más corto que el
        // crossfade se quedaba sin él.
        if !d.fade_out_set && core.now >= d.rise_until && fade_out > 0.0 && pos >= fade_out && pos < d.end {
            let now = core.now;
            let until = now + core.frames(d.end - pos);
            if let Some(v) = core.voices.get_mut(d.voice) {
                // Al reanudar o saltar dentro del fundido, a la altura que toca
                let due = ((d.end - pos) / (d.end - fade_out)).clamp(0.0, 1.0) as f32;
                let cur = v.gain.value_at(now).min(due);
                v.gain.schedule(now, cur, until, 0.0);
            }
            d.fade_out_set = true;
            self.deck = Some(d);
        }

        // Punto de mezcla: la siguiente entra ahi y la actual sigue sonando.
        // Jingles, programas y comerciales no se funden: suenan enteros y la
        // siguiente entra a su final (o en su punto Mix, si lo tiene).
        let jingle = self.whole(self.index);
        let mix = self.usable_mix_point(&d);
        // Sin puntos a mano, un cruce corto de potencia constante (o seco).
        let eq_secs = if jingle {
            let rule = self.playlist.get(self.index as usize).map(|t| crate::settings::media_rule(&t.media_type)).unwrap_or_default();
            let secs = self.whole_xfade.unwrap_or(if rule.transition == "constant" { rule.crossfade } else { 0.0 });
            if secs >= 0.1 { secs.min(5.0) } else { 0.0 }
        } else {
            0.0
        };
        let eq = eq_secs > 0.0 && mix <= 0.0 && self.fade_out_of(self.index) <= 0.0;
        let cross_at = if mix > 0.0 {
            mix
        } else if eq {
            d.end - eq_secs
        } else if jingle {
            d.end - 0.05
        } else {
            d.end - self.fade_seconds
        };
        // El Segue y el final de una cuña mandan aunque la anterior aún se esté
        // yendo; el Segue, también con el crossfade a 0.
        let ready = if mix > 0.0 { !crossing } else { self.fade_seconds > 0.0 && if jingle { !crossing } else { !fading } };
        if ready && self.index >= 0 && pos >= cross_at && next >= 0 && next != self.index {
            self.report_early(&d, if mix > 0.0 { "Segue" } else { "Crossfade" }, pos);
            self.eq_next = if eq { eq_secs } else { 0.0 };
            self.begin_crossfade(next as usize, mix > 0.0 || (jingle && !eq), remaining, core, ld);
            return;
        }

        self.events.push(Event::Tick { pos: pos - d.offset, total });
    }

    fn begin_crossfade(&mut self, next: usize, keep_current: bool, remaining: f64, core: &mut PlayCore, ld: &mut dyn Loader) {
        if self.fade_attempt_for == next as i64 {
            return;
        }
        self.fade_attempt_for = next as i64;
        self.preloaded_for = -1;
        self.pending = Some(Pending::Crossfade { next, keep_current, remaining });
        self.resolve(core, ld);
    }

    fn finish_crossfade(&mut self, next: usize, keep_current: bool, remaining: f64, core: &mut PlayCore, ld: &mut dyn Loader) {
        let Some(track) = self.playlist.get(next).cloned() else { return };
        let Some(d) = self.deck else { return };
        let pcm = match ld.get(&track) {
            Load::Pending => {
                self.pending = Some(Pending::Crossfade { next, keep_current, remaining });
                return;
            }
            Load::Failed(e) => {
                let name = if track.title.is_empty() { "Pista" } else { track.title.as_str() };
                self.events.push(Event::Diag(format!("No se pudo leer «{name}»: {e}")));
                // Se salta la que falla: el siguiente cruce ira a la de despues.
                if next + 1 < self.playlist.len() {
                    self.fade_attempt_for = -1;
                    self.begin_crossfade(next + 1, keep_current, remaining, core, ld);
                }
                return;
            }
            Load::Ready(p) => p,
        };
        let now = core.now;
        let eq_secs = std::mem::take(&mut self.eq_next);
        let eq = eq_secs > 0.0;
        let fade_target = if eq { eq_secs.min(remaining).max(0.1) } else { self.fade_seconds.min(remaining).max(0.3) };
        let available = d.end - self.deck_pos(&d, core);
        let dur = pcm.duration();
        let next_start = trim_start_of(&track).min((dur - 0.2).max(0.0));
        let next_end = trim_end_of(&track, dur);
        let start_at = now + core.frames(0.02);
        let rate = core.rate as f64;
        let mut gain = Env::constant(1.0);
        let overlap;
        let mut rise_until = start_at;
        if available <= 0.05 {
            // La decodificacion tardo mas que la pista: empalme limpio.
            core.voices.fade_stop(d.voice, now, core.frames(0.01));
            overlap = 0.0;
        } else {
            overlap = fade_target.min(available);
            // Jingles, programas y comerciales entran siempre a volumen completo.
            let rise = if eq || (self.fade_in && !crate::library::no_auto_fades(&track.media_type)) { overlap } else { 0.03 };
            rise_until = start_at + core.frames(rise);
            if eq {
                gain.schedule_eq(start_at, 0.0, start_at + core.frames(rise), 1.0);
            } else {
                gain.schedule(start_at, 0.001, start_at + core.frames(rise), 1.0);
            }
            if !keep_current {
                let fade_end = now + core.frames(overlap);
                let stop = now + core.frames(overlap + 0.1);
                if let Some(v) = core.voices.get_mut(d.voice) {
                    let cur = v.gain.value_at(now);
                    if eq {
                        v.gain.schedule_eq(now, cur.max(0.001), fade_end, 0.0);
                    } else {
                        v.gain.schedule(now, cur.max(0.001), fade_end, 0.0);
                    }
                    v.stop_at = Some(v.stop_at.map(|s| s.min(stop)).unwrap_or(stop));
                }
            }
            // Con punto de mezcla la actual sigue hasta su final. Desde aquí ya no
            // es la pista actual: si su fade out va después del Segue hay que
            // dejarlo programado, o se quedaba sin hacer y se cortaba en seco.
            let fade_out = self.fade_out_of(self.index);
            if keep_current && !d.fade_out_set && fade_out > 0.0 && fade_out < d.end {
                let pos = self.deck_pos(&d, core);
                let from = now + core.frames((fade_out - pos).max(0.0));
                let until = now + core.frames(d.end - pos);
                if let Some(v) = core.voices.get_mut(d.voice) {
                    let cur = v.gain.value_at(now);
                    v.gain.schedule(from, cur, until, 0.0);
                }
            }
        }
        let voice = core.voices.add(Voice {
            id: 0,
            pcm,
            start_at,
            from: (next_start * rate) as usize,
            end: (next_end * rate) as usize,
            stop_at: None,
            gain,
            norm: norm_gain_of(&track),
        });
        self.deck = Some(Deck {
            voice,
            start_at,
            from: next_start,
            offset: trim_start_of(&track),
            end: next_end,
            duration: dur,
            fade_out_set: false,
            rise_until,
        });
        let ovl = ready_overlays(&track, ld);
        self.add_overlay(&track, ovl, next_start, start_at, core);
        self.fading_until = Some(start_at + core.frames(overlap + 0.2));
        self.index = next as i64;
        self.fade_attempt_for = -1;
        self.silent_since = None;
        self.events.push(Event::Index(self.index));
        if let Some(t) = self.playlist.get(next + 1) {
            want_all(ld, t);
        }
    }

    fn finish(&mut self, core: &mut PlayCore, ld: &mut dyn Loader) {
        core.voices.fade_stop_all(core.now, core.frames(0.01));
        self.deck = None;
        self.fading_until = None;
        self.pending = None;
        let n = self.playlist.len() as i64;
        if self.index >= 0 && self.index + 1 < n {
            self.play_at((self.index + 1) as usize, core, ld);
            return;
        }
        if self.loop_playlist && self.index >= 0 && n > 1 {
            self.play_at(0, core, ld);
            return;
        }
        self.events.push(Event::Tick { pos: 0.0, total: 0.0 });
        self.events.push(Event::Ended);
    }

    /// Si la pista no llega al 80 % de su duracion, explica por que se cambio.
    fn report_early(&mut self, d: &Deck, reason: &str, pos: f64) {
        let total = d.duration;
        if !(total > 0.0) || pos >= total * 0.8 {
            return;
        }
        let Some(t) = self.playlist.get(self.index.max(0) as usize) else { return };
        let f = |s: f64| format!("{s:.1} s");
        let msg = format!(
            "{}: {reason} a los {} de {} · recorte {}–{}{} · mix {} · fade {} · ficha {}",
            if t.title.is_empty() { "Pista" } else { t.title.as_str() },
            f(pos),
            f(total),
            f(t.trim_start),
            t.trim_end.map(f).unwrap_or_else(|| "fin".into()),
            if t.trim_manual { " (manual)" } else { " (auto)" },
            f(t.mix_point),
            f(t.fade_out_start),
            f(t.duration_secs),
        );
        self.events.push(Event::Diag(msg));
    }

    fn keep_cache(&self, ld: &mut dyn Loader) {
        let mut ids: Vec<&str> = Vec::with_capacity(3);
        if self.index >= 0 {
            let i = self.index as usize;
            for t in self.playlist.iter().skip(i).take(2) {
                ids.push(t.id.as_str());
                for o in t.overlays() {
                    ids.push(o.key.as_str());
                }
            }
        }
        if let Some(t) = self.playlist.first() {
            if ids.is_empty() {
                ids.push(t.id.as_str());
            }
        }
        ld.keep(&ids);
    }
}
