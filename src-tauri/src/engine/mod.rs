//! Motor de audio nativo (beta): reproduccion, mesa y tarjetas en Rust.
//!
//! La interfaz manda ordenes con `engine_cmd` y recibe el estado por el
//! evento `engine://state` (posicion, indice, fin, avisos y VU) ~30 veces/s.

pub mod core;
pub mod dsp;
pub mod vst;
pub mod graph;
#[cfg(target_os = "linux")]
mod alsain;
pub mod io;
pub use io::open_reference;
pub mod live;
pub mod loader;
pub mod marks;
pub mod pcm;
pub mod player;
pub mod netin;
pub mod ndiio;
pub mod pfl;
pub mod relay;
pub mod resamp;
pub mod voices;

#[cfg(test)]
mod tests;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use self::graph::{MixConfig, Plan};
use self::io::{lock, Io, SharedRef, ENGINE_RATE};
use self::loader::DecodeCache;
use self::player::{Event, Player, TrackInfo};
use self::voices::Voice;
use crate::streaming::StreamingState;

struct Ctl {
    player: Player,
    loader: DecodeCache,
}

#[allow(dead_code)] // io y vst_used se guardan para que vivan lo mismo que el motor
pub struct Engine {
    shared: SharedRef,
    ctl: Arc<Mutex<Ctl>>,
    io: Arc<Io>,
    stop: Arc<AtomicBool>,
    meters: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    app: AppHandle,
    /// Lector del audio en directo (para pararlo)
    live_stop: Mutex<Option<Arc<AtomicBool>>>,
    relay_stop: Mutex<Option<Arc<AtomicBool>>>,
    /// Entradas de red activas (estudios amigos): configuración y parada
    net_inputs: Mutex<std::collections::HashMap<String, (netin::NetInCfg, Arc<AtomicBool>)>>,
    /// Anillos del audio que manda el WebView (preescucha, llamadas)
    app_feeds: Mutex<std::collections::HashMap<String, (u32, rtrb::Producer<f32>)>>,
    /// Lector del retorno a los oyentes (mix-minus)
    ret_cons: Mutex<rtrb::Consumer<f32>>,
    /// Ya se han usado plugins VST (para descargarlos si se quitan todos)
    vst_used: Arc<AtomicBool>,
    /// Ultima configuracion de la mesa pendiente de aplicar (la aplica un
    /// hilo aparte: cargar plugins puede tardar y nada debe esperarlo).
    mixer_next: Arc<(Mutex<Option<MixConfig>>, std::sync::Condvar)>,
}

impl Drop for Engine {
    fn drop(&mut self) {
        if let Some(s) = self.live_stop.lock().ok().and_then(|mut g| g.take()) {
            s.store(true, Ordering::SeqCst);
        }
        self.relay_stop();
        self.net_inputs_set(Vec::new());
        self.stop.store(true, Ordering::SeqCst);
        self.mixer_next.1.notify_all();
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

#[derive(Default)]
pub struct EngineState(Mutex<Option<Engine>>);

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
enum OutEvent {
    Tick { pos: f64, total: f64 },
    Index { index: i64 },
    Ended,
    Diag { message: String },
    Cart { id: String, state: &'static str, message: String },
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct StatePayload {
    events: Vec<OutEvent>,
    index: i64,
    playing: bool,
    paused: bool,
    level: f32,
    db: f32,
    level_l: f32,
    level_r: f32,
    db_l: f32,
    db_r: f32,
    stream_level: f32,
    stream_db: f32,
    stream_level_l: f32,
    stream_level_r: f32,
    stream_db_l: f32,
    stream_db_r: f32,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Op {
    SetPlaylist { tracks: Vec<TrackInfo> },
    PlayAt { index: usize },
    Prepare { index: usize, pos: f64 },
    RestoreAt { index: usize, pos: f64, autoplay: bool },
    Toggle,
    Pause,
    Stop,
    Next,
    Prev,
    Seek { secs: f64 },
    Options {
        fade_seconds: f64,
        loop_playlist: bool,
        silence_skip: bool,
        silence_threshold_db: f64,
        #[serde(default)]
        fade_in: bool,
    },
    Volume { value: f32 },
    Mixer { config: MixConfig },
    /// Activa el envio de medidores por tira (ventana Mixer abierta)
    Meters { on: bool },
    /// Fader en vivo mientras se arrastra ("ch:<id>" o "bus:<id>")
    LiveGain { key: String, db: f64 },
    /// Cuñas de las acciones: cargar, lanzar y parar
    CartLoad { track: TrackInfo },
    CartPlay { id: String },
    CartStop { secs: f64 },
    /// Pausa con fundido (entra un evento en directo)
    FadePause { secs: f64 },
    /// Audio de internet en directo, con fundido de entrada
    LiveStart { url: String, fade_in: f64 },
    /// Termina el directo con fundido de salida
    LiveStop { fade_out: f64 },
    /// Equipo de relevo: espera la señal del estudio por SRT y la pasa al aire
    RelayStart { cfg: relay::RelayCfg },
    RelayStop,
    /// Entradas de red (otros estudios) disponibles como canal de la mesa
    NetInputs { list: Vec<netin::NetInCfg> },
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LiveEvent {
    state: &'static str,
    message: String,
}

#[derive(Serialize, Clone)]
struct StripMeter {
    key: String,
    l: f32,
    r: f32,
    /// Puerta de ruido: pico de entrada (antes de la puerta), ganancia y si está abierta
    #[serde(skip_serializing_if = "Option::is_none")]
    gi: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gg: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    go: Option<bool>,
    /// Nivelador: sonoridad corto y largo plazo (LUFS), ganancia (dB) y si actúa
    #[serde(skip_serializing_if = "Option::is_none")]
    ls: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ll: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lg: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    la: Option<bool>,
    /// Compresor: pico de entrada y reducción (dB)
    #[serde(skip_serializing_if = "Option::is_none")]
    ci: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cr: Option<f32>,
    /// Maximizador: pico de entrada, pico de salida y atenuación (dB)
    #[serde(skip_serializing_if = "Option::is_none")]
    mi: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mo: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ma: Option<f32>,
    /// Multibanda: reducción de cada banda (dB)
    #[serde(skip_serializing_if = "Option::is_none")]
    mb: Option<[f32; 5]>,
    /// Compresor multibanda: reducción de cada banda (dB)
    #[serde(skip_serializing_if = "Option::is_none")]
    mc: Option<[f32; 5]>,
    /// Procesador de voz: reducción del de-esser (dB)
    #[serde(skip_serializing_if = "Option::is_none")]
    vd: Option<f32>,
}

fn lock_ctl(ctl: &Arc<Mutex<Ctl>>) -> std::sync::MutexGuard<'_, Ctl> {
    ctl.lock().unwrap_or_else(|e| e.into_inner())
}

impl Engine {
    fn start(app: AppHandle) -> Engine {
        if let Ok(dir) = app.path().app_data_dir() {
            vst::set_state_dir(dir.join("vst"));
            // Margen de las tarjetas (antes de abrir ninguna)
            let st = crate::settings::read_settings_public(&dir);
            io::set_buffer_ms(st.audio_buffer_ms);
            io::set_asio_driver(&st.audio_driver);
        }
        let shared = io::new_shared();
        let (ret_prod, ret_cons) = rtrb::RingBuffer::<f32>::new(ENGINE_RATE as usize * 2);
        lock(&shared).ret_tap = Some(ret_prod);
        let sink = app.state::<StreamingState>().sink();
        let io = Arc::new(Io::start(shared.clone(), Box::new(move |pcm: &[u8]| sink.push(pcm))));
        let ctl = Arc::new(Mutex::new(Ctl { player: Player::default(), loader: DecodeCache::new(ENGINE_RATE) }));
        let stop = Arc::new(AtomicBool::new(false));
        let meters = Arc::new(AtomicBool::new(false));
        let thread = {
            let (shared, ctl, io, stop, meters, app) = (shared.clone(), ctl.clone(), io.clone(), stop.clone(), meters.clone(), app.clone());
            std::thread::Builder::new()
                .name("miradio-engine".into())
                .spawn(move || {
                    crate::rt::boost_thread();
                    control_loop(app, shared, ctl, io, stop, meters)
                })
                .ok()
        };
        let vst_used = Arc::new(AtomicBool::new(false));
        let mixer_next: Arc<(Mutex<Option<MixConfig>>, std::sync::Condvar)> = Arc::new((Mutex::new(None), std::sync::Condvar::new()));
        {
            let (shared, io, stop, vst_used, next) = (shared.clone(), io.clone(), stop.clone(), vst_used.clone(), mixer_next.clone());
            let _ = std::thread::Builder::new().name("miradio-mixer-apply".into()).spawn(move || {
                crate::rt::boost_thread();
                loop {
                    let config = {
                        let (m, cv) = &*next;
                        let mut g = m.lock().unwrap_or_else(|e| e.into_inner());
                        loop {
                            if stop.load(Ordering::SeqCst) {
                                return;
                            }
                            if let Some(c) = g.take() {
                                break c;
                            }
                            g = cv.wait_timeout(g, Duration::from_millis(500)).unwrap_or_else(|e| e.into_inner()).0;
                        }
                    };
                    apply_mixer(&shared, &io, &vst_used, config);
                }
            });
        }
        Engine { shared, ctl, io, stop, meters, thread, app, live_stop: Mutex::new(None), relay_stop: Mutex::new(None), net_inputs: Mutex::new(Default::default()), app_feeds: Mutex::new(Default::default()), ret_cons: Mutex::new(ret_cons), vst_used, mixer_next }
    }

    fn apply(&self, op: Op) {
        // La mesa se aplica en su propio hilo: quien la manda (la ventana)
        // no espera, y si llegan varias seguidas solo cuenta la ultima.
        if let Op::Mixer { config } = op {
            let (m, cv) = &*self.mixer_next;
            *m.lock().unwrap_or_else(|e| e.into_inner()) = Some(config);
            cv.notify_one();
            return;
        }
        let mut ctl = lock_ctl(&self.ctl);
        let Ctl { player, loader } = &mut *ctl;
        match op {
            Op::Mixer { .. } => {}
            Op::Volume { value } => lock(&self.shared).core.set_volume(value),
            Op::Meters { on } => self.meters.store(on, Ordering::SeqCst),
            Op::LiveGain { key, db } => lock(&self.shared).core.plan.live_gain(&key, db),
            Op::Options { fade_seconds, loop_playlist, silence_skip, silence_threshold_db, fade_in } => {
                player.fade_seconds = fade_seconds.clamp(0.0, 30.0);
                player.fade_in = fade_in;
                player.loop_playlist = loop_playlist;
                player.silence_skip = silence_skip;
                player.silence_threshold_db = silence_threshold_db.clamp(-90.0, -10.0);
            }
            Op::SetPlaylist { tracks } => player.set_playlist(tracks, loader),
            Op::CartLoad { track } => {
                let ctl = self.ctl.clone();
                let _ = std::thread::Builder::new().name("miradio-cart".into()).spawn(move || {
                    let path = std::path::Path::new(&track.file);
                    let res = if track.file.trim().is_empty() || !crate::cloudsync::ensure_local(path) {
                        Err("el archivo no está disponible".to_string())
                    } else {
                        pcm::decode_file(path, ENGINE_RATE)
                    };
                    lock_ctl(&ctl).player.cart_loaded(track, res);
                });
            }
            Op::LiveStart { url, fade_in } => {
                drop(ctl);
                self.live_start(url, fade_in);
            }
            Op::LiveStop { fade_out } => {
                drop(ctl);
                self.live_stop(fade_out);
            }
            Op::RelayStart { cfg } => {
                drop(ctl);
                self.relay_start(cfg);
            }
            Op::RelayStop => {
                drop(ctl);
                self.relay_stop();
            }
            Op::NetInputs { list } => {
                drop(ctl);
                self.net_inputs_set(list);
            }
            op => {
                let mut g = lock(&self.shared);
                let core = &mut g.core.play;
                match op {
                    Op::PlayAt { index } => player.play_at(index, core, loader),
                    Op::Prepare { index, pos } => player.prepare(index, pos, core, loader),
                    Op::RestoreAt { index, pos, autoplay } => player.restore_at(index, pos, autoplay, core, loader),
                    Op::Toggle => player.toggle(core, loader),
                    Op::Pause => player.pause(core),
                    Op::FadePause { secs } => player.fade_pause(secs, core),
                    Op::CartPlay { id } => player.cart_play(&id, core),
                    Op::CartStop { secs } => player.cart_stop(secs, core),
                    Op::Stop => player.stop(core),
                    Op::Next => player.next(core, loader),
                    Op::Prev => player.prev(core, loader),
                    Op::Seek { secs } => player.seek(secs, core, loader),
                    _ => {}
                }
            }
        }
    }
}

/// Aplica una configuracion de la mesa: primero los plugins (sin ningun
/// candado: pueden tardar), luego el cambio de plan, que es instantaneo.
fn apply_mixer(shared: &SharedRef, io: &Arc<Io>, vst_used: &AtomicBool, config: MixConfig) {
    let slots: Vec<vst::PluginCfg> = config
        .mixer_channels
        .iter()
        .flat_map(|c| c.plugins.iter())
        .chain(config.mixer_buses.iter().flat_map(|b| b.plugins.iter()))
        .filter(|p| !p.id.is_empty())
        .cloned()
        .collect();
    if !slots.is_empty() || vst_used.swap(!slots.is_empty(), Ordering::SeqCst) {
        for e in vst::ensure(slots) {
            io.errors.lock().unwrap_or_else(|x| x.into_inner()).push(format!("VST: {e}"));
        }
    }
    let old = {
        let mut g = lock(shared);
        let vol = g.core.volume();
        let plan = Plan::build(&config, vol, Some(&g.core.plan));
        let devices: Vec<String> = plan.outs.iter().filter(|o| o.device != graph::NONE_DEVICE && o.device != graph::IA_DEVICE).map(|o| o.device.clone()).collect();
        let (sends, returns) = plan.insert_devices();
        io.set_route(devices, sends, returns);
        g.core.swap_plan(plan)
    };
    drop(old);
}

impl Engine {
    fn live_start(&self, url: String, fade_in: f64) {
        self.live_stop(0.05);
        let ffmpeg = match crate::netstream::ffmpeg_or_err(&self.app) {
            Ok(f) => f,
            Err(e) => {
                let _ = self.app.emit("engine://live", LiveEvent { state: "error", message: e });
                return;
            }
        };
        // 30 s de buffer y 2,5 s de colchón: las emisiones por internet (HLS sobre
        // todo) llegan a trozos; con 0,6 s se oían saltos.
        let (mut live, mut prod) = live::LiveIn::new(ENGINE_RATE, 30.0, 2.5);
        let stop = Arc::new(AtomicBool::new(false));
        {
            let mut g = lock(&self.shared);
            let now = g.core.play.now;
            let f = g.core.play.frames(fade_in.max(0.02));
            live.gain.schedule(now, 0.0, now + f, 1.0);
            let old = g.core.play.live.replace(live);
            drop(g);
            drop(old);
        }
        if let Ok(mut g) = self.live_stop.lock() {
            *g = Some(stop.clone());
        }
        let app = self.app.clone();
        let _ = std::thread::Builder::new().name("miradio-live".into()).spawn(move || {
            let (mut child, out) = match crate::netstream::spawn(&ffmpeg, &url, ENGINE_RATE) {
                Ok(x) => x,
                Err(e) => {
                    let _ = app.emit("engine://live", LiveEvent { state: "error", message: e });
                    return;
                }
            };
            let _ = app.emit("engine://live", LiveEvent { state: "started", message: String::new() });
            let mut got = false;
            crate::netstream::pump(out, stop.clone(), |s| {
                got = got || !s.is_empty();
                live::push_blocking(&mut prod, s, &stop)
            });
            let _ = child.kill();
            let _ = child.wait();
            if !stop.load(Ordering::SeqCst) {
                let message = if got { "La emisión de internet se ha cortado".to_string() } else { "No se pudo abrir la emisión de internet".to_string() };
                let _ = app.emit("engine://live", LiveEvent { state: "error", message });
            }
        });
    }

    fn relay_start(&self, cfg: relay::RelayCfg) {
        self.relay_stop();
        let ffmpeg = match crate::netstream::ffmpeg_or_err(&self.app) {
            Ok(f) => f,
            Err(e) => {
                let _ = self.app.emit("engine://relay", LiveEvent { state: "error", message: e });
                return;
            }
        };
        let stop = Arc::new(AtomicBool::new(false));
        if let Ok(mut g) = self.relay_stop.lock() {
            *g = Some(stop.clone());
        }
        let (shared, app) = (self.shared.clone(), self.app.clone());
        let _ = std::thread::Builder::new().name("miradio-relay".into()).spawn(move || relay::run(ffmpeg, cfg, shared, app, stop));
    }

    /// Arranca, cambia o para las entradas de red según la lista nueva.
    fn net_inputs_set(&self, list: Vec<netin::NetInCfg>) {
        let Ok(mut map) = self.net_inputs.lock() else { return };
        let keep: std::collections::HashSet<String> = list.iter().map(|c| c.id.clone()).collect();
        map.retain(|id, (cfg, stop)| {
            let same = keep.contains(id) && list.iter().any(|c| c == cfg);
            if !same {
                stop.store(true, Ordering::SeqCst);
            }
            same
        });
        let mut ffmpeg = None;
        for cfg in list {
            if cfg.id.is_empty() || map.contains_key(&cfg.id) {
                continue;
            }
            if ffmpeg.is_none() {
                match crate::netstream::ffmpeg_or_err(&self.app) {
                    Ok(f) => ffmpeg = Some(f),
                    Err(e) => {
                        let _ = self.app.emit("engine://netin", serde_json::json!({"id": cfg.id, "state": "error", "message": e}));
                        return;
                    }
                }
            }
            let stop = Arc::new(AtomicBool::new(false));
            map.insert(cfg.id.clone(), (cfg.clone(), stop.clone()));
            let (shared, app, ff) = (self.shared.clone(), self.app.clone(), ffmpeg.clone().unwrap());
            let _ = std::thread::Builder::new().name("miradio-netin".into()).spawn(move || netin::run(ff, cfg, shared, app, stop));
        }
    }

    fn relay_stop(&self) {
        if let Some(s) = self.relay_stop.lock().ok().and_then(|mut g| g.take()) {
            s.store(true, Ordering::SeqCst);
        }
    }

    fn live_stop(&self, fade_out: f64) {
        if let Some(s) = self.live_stop.lock().ok().and_then(|mut g| g.take()) {
            // El lector se para al terminar el fundido (se quita en control_loop).
            let mut g = lock(&self.shared);
            let now = g.core.play.now;
            let f = g.core.play.frames(fade_out.max(0.02));
            if let Some(l) = g.core.play.live.as_mut() {
                l.gain.ramp(now, 0.0, f);
                l.stop_at = Some(now + f);
            }
            drop(g);
            let _ = std::thread::Builder::new().spawn(move || {
                std::thread::sleep(Duration::from_secs_f64(fade_out.max(0.02) + 0.2));
                s.store(true, Ordering::SeqCst);
            });
        }
    }
}

fn control_loop(
    app: AppHandle,
    shared: SharedRef,
    ctl: Arc<Mutex<Ctl>>,
    io: Arc<Io>,
    stop: Arc<AtomicBool>,
    meters_on: Arc<AtomicBool>,
) {
    let mut spare: Vec<Voice> = Vec::with_capacity(16);
    let mut spare_carts: Vec<Voice> = Vec::with_capacity(16);
    let mut last_on = std::time::Instant::now() - Duration::from_secs(60);
    let mut last_emit = std::time::Instant::now();
    let mut pending_events: Vec<OutEvent> = Vec::new();
    // Diagnóstico de parones de los medidores: cuánto se esperó a cada
    // candado y hace cuánto que la tarjeta no pide audio. Va a rendimiento.log.
    let mut last_meter = std::time::Instant::now();
    let mut worst = (0u128, 0u128);
    let mut marker = marks::Marker::default();
    let mut mark_tick = 0u32;
    while !stop.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(15));
        let mut strips: Option<Vec<(String, f32, f32, graph::StripDyn)>> = None;
        if !meters_on.load(Ordering::Relaxed) {
            last_meter = std::time::Instant::now();
        }
        let (events, index, playing, paused, level, db, lr, slevel, sdb, slr) = {
            let t_ctl = std::time::Instant::now();
            let mut c = lock_ctl(&ctl);
            let w_ctl = t_ctl.elapsed().as_millis();
            let Ctl { player, loader } = &mut *c;
            let t_sh = std::time::Instant::now();
            let mut g = lock(&shared);
            let w_sh = t_sh.elapsed().as_millis();
            worst = (worst.0.max(w_ctl), worst.1.max(w_sh));
            player.tick(&mut g.core.play, loader);
            // Panel colgado: si la radio estaba sonando (no si se paró a
            // propósito, p. ej. en un directo), la lista no se acaba.
            if crate::uiwatch::down() {
                if last_on.elapsed() < Duration::from_secs(45) {
                    player.keep_going(&mut g.core.play, loader);
                }
            }
            if player.is_playing(&g.core.play) {
                last_on = std::time::Instant::now();
            }
            // Las voces terminadas se liberan aqui, fuera del hilo de audio.
            std::mem::swap(&mut g.core.play.voices.dead, &mut spare);
            std::mem::swap(&mut g.core.play.carts.dead, &mut spare_carts);
            let now = g.core.play.now;
            let ended_live = if g.core.play.live.as_ref().map(|l| l.finished(now)).unwrap_or(false) { g.core.play.live.take() } else { None };
            let (level, db) = g.core.monitor_level();
            let lr = g.core.monitor_level_lr();
            let (slevel, sdb) = g.core.stream_level();
            let slr = g.core.stream_level_lr();
            let playing = player.is_playing(&g.core.play);
            mark_tick += 1;
            if mark_tick >= 6 {
                mark_tick = 0;
                let np = if playing { player.now_playing(&g.core.play) } else { None };
                marker.tick(g.core.play.now, g.core.play.rate as f64, np);
            }
            if meters_on.load(Ordering::Relaxed) && last_emit.elapsed() >= Duration::from_millis(33) {
                let mut list = g.core.plan.take_meters();
                let (l, r) = (g.core.monitor_peak_l, g.core.monitor_peak_r);
                list.push(("master".to_string(), l, r, graph::StripDyn::default()));
                strips = Some(list);
                let gap = last_meter.elapsed().as_millis();
                if gap > 300 {
                    let card = io::clock_ms().saturating_sub(io::LAST_RENDER_MS.load(Ordering::Relaxed));
                    crate::perflog::note(&format!(
                        "Medidores parados {gap} ms: espera al reproductor {} ms, espera a la mezcla {} ms, la tarjeta no pide audio desde hace {card} ms",
                        worst.0, worst.1
                    ));
                }
                last_meter = std::time::Instant::now();
                worst = (0, 0);
            }
            drop(g);
            drop(ended_live); // libera el buffer y deja que el lector termine
            (player.drain_events(), player.index(), playing, player.is_paused(), level, db, lr, slevel, sdb, slr)
        };
        spare.clear();
        spare_carts.clear();
        for e in events {
            pending_events.push(match e {
                Event::Tick { pos, total } => OutEvent::Tick { pos, total },
                Event::Index(index) => OutEvent::Index { index },
                Event::Ended => OutEvent::Ended,
                Event::Diag(message) => OutEvent::Diag { message },
                Event::Cart { id, state, message } => OutEvent::Cart { id, state, message },
            });
        }
        for message in io.take_errors() {
            pending_events.push(OutEvent::Diag { message });
        }
        // ~30 actualizaciones por segundo; los ticks intermedios sobran.
        if last_emit.elapsed() >= Duration::from_millis(33) || pending_events.iter().any(|e| !matches!(e, OutEvent::Tick { .. })) {
            let mut out: Vec<OutEvent> = Vec::new();
            let mut last_tick = None;
            for e in pending_events.drain(..) {
                match e {
                    OutEvent::Tick { .. } => last_tick = Some(e),
                    other => {
                        if let Some(t) = last_tick.take() {
                            out.push(t);
                        }
                        out.push(other);
                    }
                }
            }
            if let Some(t) = last_tick {
                out.push(t);
            }
            let ((level_l, db_l), (level_r, db_r)) = lr;
            let ((stream_level_l, stream_db_l), (stream_level_r, stream_db_r)) = slr;
            let _ = app.emit("engine://state", StatePayload {
                events: out,
                index,
                playing,
                paused,
                level,
                db,
                level_l,
                level_r,
                db_l,
                db_r,
                stream_level: slevel,
                stream_db: sdb,
                stream_level_l,
                stream_level_r,
                stream_db_l,
                stream_db_r,
            });
            if let Some(list) = strips.take() {
                let list: Vec<StripMeter> = list
                    .into_iter()
                    .map(|(key, l, r, d)| {
                        let (g, lv, cp, mx, mb, vd) = (d.gate, d.lv, d.comp, d.max, d.maxb, d.voice);
                        StripMeter {
                            key, l, r,
                            gi: g.map(|x| x.0), gg: g.map(|x| x.1), go: g.map(|x| x.2),
                            ls: lv.map(|x| x.0), ll: lv.map(|x| x.1), lg: lv.map(|x| x.2), la: lv.map(|x| x.3),
                            ci: cp.map(|x| x.0), cr: cp.map(|x| x.1),
                            mi: mx.map(|x| x.0), mo: mx.map(|x| x.1), ma: mx.map(|x| x.2),
                            mb,
                            mc: d.mbc,
                            vd,
                        }
                    })
                    .collect();
                let _ = app.emit("engine://meters", list);
            }
            last_emit = std::time::Instant::now();
        }
    }
}

#[tauri::command]
pub fn engine_start(app: AppHandle, state: State<'_, EngineState>) -> Result<(), String> {
    let mut g = state.0.lock().map_err(|_| "El motor no responde".to_string())?;
    if g.is_none() {
        *g = Some(Engine::start(app.clone()));
    }
    Ok(())
}

/// Lo que suena ahora, para que un panel recargado se enganche sin cortarlo.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: String,
    pub index: i64,
    pub playing: bool,
    pub paused: bool,
}

/// None si el motor no está en marcha (arranque normal).
#[tauri::command]
pub fn engine_snapshot(state: State<'_, EngineState>) -> Option<Snapshot> {
    let g = state.0.lock().ok()?;
    let engine = g.as_ref()?;
    let ctl = lock_ctl(&engine.ctl);
    let s = lock(&engine.shared);
    let p = &ctl.player;
    Some(Snapshot { id: p.current_id(), index: p.index(), playing: p.is_playing(&s.core.play), paused: p.is_paused() })
}

/// Lo que suena: id, título, artista y segundo del archivo.
pub fn now(app: &AppHandle) -> Option<(String, String, String, f64)> {
    let state = app.try_state::<EngineState>()?;
    let g = state.0.lock().ok()?;
    let engine = g.as_ref()?;
    let ctl = lock_ctl(&engine.ctl);
    let s = lock(&engine.shared);
    let (id, title, artist, pos, _) = ctl.player.now_playing(&s.core.play)?;
    Some((id, title, artist, pos))
}

#[tauri::command]
pub fn engine_stop(state: State<'_, EngineState>) -> Result<(), String> {
    let engine = state.0.lock().map_err(|_| "El motor no responde".to_string())?.take();
    drop(engine);
    Ok(())
}

/// Antes de instalar una actualización: se para el sonido y los plugins
/// quedan «congelados» (nunca descargados). Si aquí se descargaran, algunos
/// (WaveShell de Waves) reventaban el proceso al soltarse y la app moría antes
/// de que el instalador arrancara: parecía que «cerra y no pasa nada». Sin
/// descarga, el instalador mata el proceso sin riesgo y sigue su curso.
pub fn shutdown_for_update(state: &EngineState) {
    vst::freeze();
    let engine = state.0.lock().ok().and_then(|mut g| g.take());
    drop(engine);
}

/// Ordenes al motor en su propio hilo y en orden: la ventana nunca espera.
/// Antes se aplicaban en el hilo principal de la app, y si el audio estaba
/// ocupado (un plugin VST lento o colgado mientras se toca su editor) toda la
/// aplicación se quedaba congelada esperando.
static OPS: std::sync::OnceLock<std::sync::mpsc::Sender<Op>> = std::sync::OnceLock::new();

fn ops_sender(app: &AppHandle) -> &'static std::sync::mpsc::Sender<Op> {
    OPS.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<Op>();
        let app = app.clone();
        let _ = std::thread::Builder::new().name("miradio-engine-ops".into()).spawn(move || {
            while let Ok(op) = rx.recv() {
                let state = app.state::<EngineState>();
                let g = state.0.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(engine) = g.as_ref() {
                    engine.apply(op);
                }
            }
        });
        tx
    })
}

#[tauri::command]
pub fn engine_cmd(app: AppHandle, state: State<'_, EngineState>, op: Op) -> Result<(), String> {
    // Sin esperar: si el motor está ocupado aplicando otra orden, se da por
    // en marcha y la orden se encola.
    if let Ok(g) = state.0.try_lock() {
        if g.is_none() {
            return Err("El motor nativo no está en marcha".to_string());
        }
    }
    ops_sender(&app).send(op).map_err(|_| "El motor no responde".to_string())
}

/// Escucha PFL: qué tiras se oyen en la escucha `id` (la del estudio,
/// "studio", o la de un mando) y si sin ninguna se oye el Master.
pub fn pfl_set(app: &tauri::AppHandle, id: &str, keys: Vec<String>, master: bool) -> Result<(), String> {
    use tauri::Manager;
    let state = app.try_state::<EngineState>().ok_or("El motor nativo no está en marcha")?;
    let g = state.0.lock().map_err(|_| "El motor no responde".to_string())?;
    let engine = g.as_ref().ok_or_else(|| "El motor nativo no está en marcha".to_string())?;
    lock(&engine.shared).core.plan.set_pfl(id, keys, master);
    Ok(())
}

#[tauri::command]
pub fn engine_pfl(app: tauri::AppHandle, id: String, keys: Vec<String>, master: bool) -> Result<(), String> {
    pfl_set(&app, id.trim(), keys, master)
}

/// «Igualar micros»: con `start`, empieza a medir esos canales («ch:<id>»;
/// vacío = deja de medir). Devuelve lo medido hasta ahora.
#[tauri::command]
pub fn engine_probe(state: State<'_, EngineState>, start: Option<Vec<String>>) -> Result<Vec<serde_json::Value>, String> {
    let g = state.0.lock().map_err(|_| "El motor no responde".to_string())?;
    let engine = g.as_ref().ok_or_else(|| "El motor nativo no está en marcha".to_string())?;
    let mut sh = lock(&engine.shared);
    if let Some(keys) = start {
        sh.core.plan.probe_start(&keys, ENGINE_RATE as f32);
        return Ok(Vec::new());
    }
    Ok(sh
        .core
        .plan
        .probe_results()
        .into_iter()
        .map(|(key, r)| serde_json::json!({ "key": key, "result": r }))
        .collect())
}

#[tauri::command]
pub fn engine_devices() -> Vec<String> {
    io::list_outputs()
}

impl Engine {
    /// Audio s16le estereo que manda el WebView (preescucha o llamadas) a su
    /// frecuencia; el motor lo remuestrea y absorbe la deriva de reloj.
    fn feed(&self, src: &str, rate: u32, data: &[u8]) {
        let key = format!("app:{src}");
        let mut feeds = self.app_feeds.lock().unwrap_or_else(|e| e.into_inner());
        let fresh = feeds.get(&key).map(|(r, _)| *r != rate).unwrap_or(true);
        if fresh {
            let (prod, cons) = rtrb::RingBuffer::<f32>::new((rate.max(8000) as usize) * 2);
            let mut g = lock(&self.shared);
            g.apps.retain(|a| a.device != key);
            g.apps.push(io::InsertReturn::new(key.clone(), cons, rate));
            drop(g);
            feeds.insert(key.clone(), (rate, prod));
        }
        if let Some((_, prod)) = feeds.get_mut(&key) {
            for c in data.chunks_exact(2) {
                let v = i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0;
                let _ = prod.push(v);
            }
        }
    }
}

/// Retorno para los oyentes de las llamadas: f32 LE estereo a 48 kHz.
/// Si se acumula demasiado (nadie lo leia), se queda con lo ultimo.
#[tauri::command]
pub async fn engine_return_pcm(state: State<'_, EngineState>) -> Result<tauri::ipc::Response, String> {
    let mut out: Vec<u8> = Vec::new();
    if let Ok(g) = state.0.lock() {
        if let Some(engine) = g.as_ref() {
            let mut cons = engine.ret_cons.lock().unwrap_or_else(|e| e.into_inner());
            let keep = (ENGINE_RATE as usize / 10) * 2; // 100 ms
            let avail = cons.slots();
            for _ in 0..avail.saturating_sub(keep) / 2 * 2 {
                let _ = cons.pop();
            }
            out.reserve(cons.slots() * 4);
            while let Ok(v) = cons.pop() {
                out.extend_from_slice(&v.to_le_bytes());
            }
        }
    }
    Ok(tauri::ipc::Response::new(out))
}

/// Plugins VST3 instalados en el equipo (rutas estandar).
#[tauri::command]
pub async fn vst_scan(state: State<'_, crate::AppState>) -> Result<vst::ScanResult, String> {
    let dir = state.data_dir.clone();
    let extra = crate::settings::read_settings_public(&dir).vst.extra_folders;
    let res = tauri::async_runtime::spawn_blocking(move || vst::scan(extra)).await.map_err(|e| e.to_string())?;
    // Se recuerda: la lista para añadir un plugin sale al instante.
    if !res.plugins.is_empty() || !res.folders.is_empty() {
        if let Ok(json) = serde_json::to_vec(&res) {
            let _ = std::fs::write(dir.join(VST_CACHE), json);
        }
    }
    Ok(res)
}

const VST_CACHE: &str = "vst-scan.json";

/// La lista de la última búsqueda (si no hay, se busca). Para elegir un
/// plugin no hace falta volver a recorrer el disco: se actualiza en Ajustes
/// › Plugins, o sola al instalar o quitar uno de los recomendados.
#[tauri::command]
pub async fn vst_list(state: State<'_, crate::AppState>) -> Result<vst::ScanResult, String> {
    if let Some(res) = std::fs::read(state.data_dir.join(VST_CACHE)).ok().and_then(|b| serde_json::from_slice::<vst::ScanResult>(&b).ok()) {
        return Ok(res);
    }
    vst_scan(state).await
}

/// Olvida la lista guardada (al instalar o quitar plugins).
pub fn forget_vst_list(data_dir: &std::path::Path) {
    let _ = std::fs::remove_file(data_dir.join(VST_CACHE));
}

/// Latencia (muestras a 48 kHz) de cada plugin cargado, por id de ranura.
#[tauri::command]
pub fn vst_latencies() -> std::collections::HashMap<String, u32> {
    vst::latencies()
}

/// Abre la ventana del plugin de una ranura (lo carga si hace falta).
/// Copia los ajustes de un plugin a otra ranura (al copiar un FX en la mesa).
#[tauri::command]
pub async fn vst_copy_state(from: String, to: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || vst::copy_state(&from, &to)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn vst_editor(slot: String, path: String, name: String) -> Result<(), String> {
    let cfg = vst::PluginCfg { id: slot, path, name, enabled: true, off: false };
    tauri::async_runtime::spawn_blocking(move || vst::open_editor(cfg)).await.map_err(|e| e.to_string())?
}

/// Preescucha y llamadas del WebView hacia el motor nativo.
#[tauri::command]
pub async fn engine_feed(state: State<'_, EngineState>, src: String, rate: u32, data: Vec<u8>) -> Result<(), String> {
    if src != "preview" && src != "call" {
        return Err("Fuente desconocida".into());
    }
    let g = state.0.lock().map_err(|_| "El motor no responde".to_string())?;
    if let Some(engine) = g.as_ref() {
        engine.feed(&src, rate, &data);
    }
    Ok(())
}

/// Entradas del equipo (para elegir el retorno de un insert).
#[tauri::command]
pub fn engine_inputs() -> Vec<String> {
    let list = io::list_inputs();
    // Para diagnosticar tarjetas que no aparecen: se apunta en rendimiento.log cuando cambia.
    static LAST: std::sync::Mutex<Option<Vec<String>>> = std::sync::Mutex::new(None);
    let mut g = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref() != Some(&list) {
        crate::perflog::note(&format!("Entradas de audio encontradas ({}): {}", list.len(), list.join(" | ")));
        *g = Some(list.clone());
    }
    list
}

/// Si llega señal a la tarjeta de una entrada, y por qué canales.
#[tauri::command]
pub fn engine_input_status(id: String) -> io::InputStatus {
    io::input_status(&id)
}

/// Drivers ASIO instalados (Ajustes › Sonido).
#[tauri::command]
pub async fn engine_asio_drivers() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(io::list_asio_drivers).await.unwrap_or_default()
}

#[cfg(test)]
mod contract_tests {
    use super::*;

    fn op(j: &str) -> Op {
        serde_json::from_str(j).unwrap_or_else(|e| panic!("{j}: {e}"))
    }

    /// Las ordenes tal como las manda nativeEngine.ts.
    #[test]
    fn ops_from_js() {
        assert!(matches!(op(r#"{"op":"playAt","index":3}"#), Op::PlayAt { index: 3 }));
        assert!(matches!(op(r#"{"op":"restoreAt","index":1,"pos":12.5,"autoplay":true}"#), Op::RestoreAt { index: 1, autoplay: true, .. }));
        assert!(matches!(op(r#"{"op":"seek","secs":30}"#), Op::Seek { .. }));
        assert!(matches!(op(r#"{"op":"toggle"}"#), Op::Toggle));
        assert!(matches!(op(r#"{"op":"volume","value":0.8}"#), Op::Volume { .. }));
        assert!(matches!(
            op(r#"{"op":"options","fadeSeconds":6,"loopPlaylist":false,"silenceSkip":true,"silenceThresholdDb":-55}"#),
            Op::Options { silence_skip: true, .. }
        ));
        let Op::SetPlaylist { tracks } = op(r#"{"op":"setPlaylist","tracks":[{"id":"a","title":"T","artist":"x","file":"C:\\m\\a.flac","trimStart":1.5,"trimEnd":null,"trimManual":false,"gainDb":null,"mixPoint":0,"fadeOutStart":0,"durationSecs":200,"blocks":["b"],"tags":[],"cover":"","lufs":null,"missing":false}]}"#) else { panic!() };
        assert_eq!(tracks[0].trim_start, 1.5);
        assert_eq!(tracks[0].file, "C:\\m\\a.flac");
        let Op::Mixer { config } = op(r##"{"op":"mixer","config":{"mixerChannels":[{"id":"c","name":"Música","color":"#fff","input":{"kind":"app","app":"music","deviceId":""},"output":{"kind":"device","id":"streaming"},"gainDb":-3,"muted":false,"leveler":{"enabled":false,"targetLufs":-16,"maxGainDb":9}}],"mixerBuses":[],"monitorBusId":""}}"##) else { panic!() };
        assert_eq!(config.mixer_channels[0].output.id, "streaming");
    }

    #[test]
    fn state_payload_shape() {
        let p = StatePayload {
            events: vec![OutEvent::Tick { pos: 1.0, total: 2.0 }, OutEvent::Index { index: 2 }, OutEvent::Ended, OutEvent::Diag { message: "x".into() }],
            index: 2,
            playing: true,
            paused: false,
            level: 0.5,
            db: -12.0,
            level_l: 0.4,
            level_r: 0.6,
            db_l: -15.0,
            db_r: -10.0,
            stream_level: 0.25,
            stream_db: -30.0,
            stream_level_l: 0.2,
            stream_level_r: 0.3,
            stream_db_l: -33.0,
            stream_db_r: -28.0,
        };
        let j = serde_json::to_string(&p).unwrap();
        assert_eq!(
            j,
            r#"{"events":[{"type":"tick","pos":1.0,"total":2.0},{"type":"index","index":2},{"type":"ended"},{"type":"diag","message":"x"}],"index":2,"playing":true,"paused":false,"level":0.5,"db":-12.0,"levelL":0.4,"levelR":0.6,"dbL":-15.0,"dbR":-10.0,"streamLevel":0.25,"streamDb":-30.0,"streamLevelL":0.2,"streamLevelR":0.3,"streamDbL":-33.0,"streamDbR":-28.0}"#
        );
    }
}
