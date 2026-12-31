//! El receptor: llama por SRT al estudio, saca el audio por la tarjeta y, si
//! no hay señal, pone el respaldo hasta que vuelve (sin huecos: el intento de
//! conexión va a la vez que el respaldo).

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::cloud::{self, Target};
use crate::config::{self, Config};
use crate::player::{self, Feed, Player};

/// Sin ventana de consola para FFmpeg en Windows.
pub fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Lo que ve la interfaz.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// "sinconfig", "ffmpeg", "conectando", "antena", "respaldo", "error"
    pub state: String,
    pub detail: String,
    /// Qué señal («NGRADIO · FM») y adónde llama
    pub label: String,
    pub address: String,
    /// Desde cuándo (s desde 1970)
    pub since: u64,
    pub device: String,
    pub station: String,
    pub offers: Vec<OfferView>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct OfferView {
    pub id: String,
    pub name: String,
    pub enabled: bool,
}

/// Cabecera y «ahora suena» (del maestro), para el frontal.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub name: String,
    pub slogan: String,
    /// Logo como data URL (vacío: el de OmniCaster)
    pub logo: String,
    pub on_air: bool,
    pub live: bool,
    pub song: Option<cloud::Song>,
    pub next: Option<cloud::Song>,
    /// Carátula de la canción como data URL
    pub cover: String,
    /// Respaldos de la emisora (URL), para enseñarlos en Ajustes
    pub master_backups: Vec<String>,
    /// «Ahora suena» en archivos: último texto escrito o el error
    pub now_file_text: String,
    pub now_file_err: String,
    /// Fuente de respaldo sonando ahora
    pub active_backup: String,
}

fn data_url(bytes: &[u8], ct: &str) -> String {
    use base64::Engine;
    format!("data:{ct};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

pub struct Receiver {
    pub dir: PathBuf,
    meta: Mutex<Meta>,
    /// Respaldos de la emisora (del panel de la nube y del estudio), por orden
    master_backups: Arc<Mutex<Vec<String>>>,
    /// Adónde se llama ahora, y si hay que volver a preguntar (ha cambiado en la nube)
    current: Mutex<Option<Target>>,
    retarget: AtomicBool,
    /// Fuente de respaldo que suena ahora (vacía si ninguna)
    active_backup: Arc<Mutex<String>>,
    status: Mutex<Status>,
    /// Cambia cada vez que se tocan los ajustes: la sesión se rehace.
    version: AtomicU64,
    pub meters: Mutex<Option<Arc<player::Meters>>>,
}

impl Receiver {
    pub fn new(dir: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            dir,
            status: Mutex::new(Status { state: "conectando".into(), since: now(), ..Default::default() }),
            version: AtomicU64::new(0),
            meters: Mutex::new(None),
            meta: Mutex::new(Meta::default()),
            master_backups: Arc::new(Mutex::new(Vec::new())),
            current: Mutex::new(None),
            retarget: AtomicBool::new(false),
            active_backup: Arc::new(Mutex::new(String::new())),
        })
    }

    pub fn meta(&self) -> Meta {
        let mut m = self.meta.lock().unwrap_or_else(|e| e.into_inner()).clone();
        m.active_backup = self.active_backup.lock().unwrap_or_else(|e| e.into_inner()).clone();
        m
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set(&self, state: &str, detail: impl Into<String>) {
        let mut g = self.status.lock().unwrap_or_else(|e| e.into_inner());
        if g.state != state {
            g.since = now();
        }
        g.state = state.into();
        g.detail = detail.into();
    }

    fn edit(&self, f: impl FnOnce(&mut Status)) {
        f(&mut self.status.lock().unwrap_or_else(|e| e.into_inner()));
    }

    /// Ajustes cambiados: se vuelve a empezar con ellos.
    pub fn reload(&self) {
        self.version.fetch_add(1, Ordering::SeqCst);
    }

    fn changed(&self, v: u64) -> bool {
        self.version.load(Ordering::SeqCst) != v
    }

    pub fn start(self: &Arc<Self>) {
        let me = self.clone();
        let _ = std::thread::Builder::new().name("receptor".into()).spawn(move || me.run());
        let me = self.clone();
        let _ = std::thread::Builder::new().name("receptor-informe".into()).spawn(move || me.report_loop());
        let me = self.clone();
        let _ = std::thread::Builder::new().name("receptor-ahora".into()).spawn(move || me.meta_loop());
    }

    fn run(self: Arc<Self>) {
        loop {
            let v = self.version.load(Ordering::SeqCst);
            let cfg = config::load(&self.dir);
            let Some(ffmpeg) = self.ensure_ffmpeg(v) else {
                self.wait(v, 10);
                continue;
            };
            let player = match player::start(&cfg.device, cfg.gain_db, &cfg.fm) {
                Ok(p) => p,
                Err(e) => {
                    self.set("error", e);
                    self.wait(v, 5);
                    continue;
                }
            };
            self.edit(|s| s.device = player.device_name.clone());
            *self.meters.lock().unwrap_or_else(|e| e.into_inner()) = Some(player.meters.clone());
            self.session(v, &cfg, &player, &ffmpeg);
            *self.meters.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
    }

    /// Espera hasta `secs` o hasta que cambien los ajustes.
    fn wait(&self, v: u64, secs: u64) {
        let end = Instant::now() + Duration::from_secs(secs);
        while Instant::now() < end && !self.changed(v) {
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    fn ensure_ffmpeg(&self, v: u64) -> Option<PathBuf> {
        if let Some(p) = crate::ffmpeg::find(&self.dir) {
            return Some(p);
        }
        self.set("ffmpeg", "Descargando FFmpeg (solo la primera vez)…");
        let res = crate::ffmpeg::download(&self.dir, |f| {
            if !self.changed(v) {
                self.edit(|s| s.detail = format!("Descargando FFmpeg (solo la primera vez)… {:.0} %", f * 100.0));
            }
        });
        match res {
            Ok(p) => Some(p),
            Err(e) => {
                self.set("error", e);
                None
            }
        }
    }

    /// Adónde llamar: a mano o lo que diga el maestro.
    fn target(&self, cfg: &Config, last: &mut Option<Target>) -> Result<Target, String> {
        if cfg.use_manual {
            let mut t = cloud::manual_target(&cfg.manual).ok_or_else(|| "Falta la dirección o el puerto de la conexión a mano".to_string())?;
            // Sin clave puesta a mano y con credencial: la del estudio (por el maestro),
            // la de la emisión con ese puerto o, si no, la elegida. Así una dirección
            // a mano (VPN, red local) no obliga a copiar la clave automática.
            if t.passphrase.is_empty() {
                if let Some(join) = cfg.join.as_ref() {
                    if let Ok(set) = cloud::fetch(join) {
                        let o = set.offers.iter().find(|o| o.port == t.port).or_else(|| cloud::choose(&set, &cfg.offer_id).and_then(|c| set.offers.iter().find(|o| o.id == c.offer_id)));
                        if let Some(o) = o {
                            t.passphrase = o.passphrase.clone();
                        }
                    }
                }
            }
            return Ok(t);
        }
        let Some(join) = cfg.join.as_ref() else {
            return Err("Sin dar de alta: pulsa «Conectar con código» en Ajustes y acéptalo en el panel de la nube".into());
        };
        match cloud::fetch(join) {
            Ok(set) => {
                *self.master_backups.lock().unwrap_or_else(|e| e.into_inner()) = set.master_backups();
                self.edit(|s| {
                    s.station = if set.station.name.is_empty() { join.station.name.clone() } else { set.station.name.clone() };
                    s.offers = set.offers.iter().map(|o| OfferView { id: o.id.clone(), name: o.name.clone(), enabled: o.enabled }).collect();
                });
                let t = cloud::choose(&set, &cfg.offer_id).ok_or_else(|| "El estudio no ofrece ninguna señal SRT (en OmniCaster: una emisión SRT en modo listener, unida al maestro)".to_string())?;
                *last = Some(t.clone());
                Ok(t)
            }
            // Sin maestro: se sigue con lo último que dijo.
            Err(e) => last.clone().ok_or(e),
        }
    }

    fn session(&self, v: u64, cfg: &Config, player: &Player, ffmpeg: &Path) {
        let live = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        // Respaldo: suena mientras no haya señal (a los 3 s de perderla).
        let backup = {
            let (live, stop, feed, rate) = (live.clone(), stop.clone(), player.feed.clone(), player.rate);
            let own: Vec<String> = cfg.backups.clone();
            // Las del receptor por orden; las de la emisora (por el maestro), al final.
            let master = if cfg.use_manual { Arc::new(Mutex::new(Vec::new())) } else { self.master_backups.clone() };
            let ffmpeg = ffmpeg.to_path_buf();
            let playing = Arc::new(AtomicBool::new(false));
            let flag = playing.clone();
            let active = self.active_backup.clone();
            let h = std::thread::spawn(move || {
                let src = move || {
                    let mut l = own.clone();
                    for m in master.lock().unwrap_or_else(|e| e.into_inner()).iter() {
                        if !l.contains(m) {
                            l.push(m.clone());
                        }
                    }
                    l
                };
                backup_loop(&ffmpeg, src, rate, &feed, &live, &stop, &flag, &active)
            });
            (h, playing)
        };
        let mut last: Option<Target> = None;
        let mut fails = 0u32;
        while !self.changed(v) && !player.meters.failed.load(Ordering::SeqCst) {
            let t = match self.target(cfg, &mut last) {
                Ok(t) => t,
                Err(e) => {
                    self.set(if backup.1.load(Ordering::SeqCst) { "respaldo" } else { "sinconfig" }, e);
                    self.wait(v, 5);
                    continue;
                }
            };
            *self.current.lock().unwrap_or_else(|e| e.into_inner()) = Some(t.clone());
            self.retarget.store(false, Ordering::SeqCst);
            self.edit(|s| {
                s.label = t.label.clone();
                s.address = format!("{}:{}", t.host, t.port);
            });
            if !live.load(Ordering::SeqCst) {
                let state = if backup.1.load(Ordering::SeqCst) { "respaldo" } else { "conectando" };
                self.set(state, format!("Llamando a {}:{}", t.host, t.port));
            }
            let got = self.run_srt(v, ffmpeg, &t, player.rate, &player.feed, &player.meters.failed, &live, &backup.1);
            live.store(false, Ordering::SeqCst);
            if got {
                fails = 0;
                continue; // había señal: se reintenta enseguida
            }
            fails += 1;
            // Cada pocos fallos se vuelve a preguntar al maestro (puede haber cambiado la IP).
            if fails % 6 == 0 {
                last = None;
            }
            self.wait(v, (fails as u64).min(5));
        }
        stop.store(true, Ordering::SeqCst);
        let _ = backup.0.join();
    }

    /// Una llamada SRT. Devuelve si llegó a sonar.
    #[allow(clippy::too_many_arguments)]
    fn run_srt(&self, v: u64, ffmpeg: &Path, t: &Target, rate: u32, feed: &Feed, failed: &AtomicBool, live: &Arc<AtomicBool>, backup_on: &AtomicBool) -> bool {
        let url = format!(
            "srt://{}:{}?mode=caller&latency={}&timeout=5000000&connect_timeout=4000",
            t.host,
            t.port,
            u64::from(t.latency_ms) * 1000
        );
        let mut cmd = Command::new(ffmpeg);
        cmd.args(["-hide_banner", "-nostdin", "-loglevel", "error"]);
        if !t.passphrase.is_empty() {
            cmd.args(["-passphrase", &t.passphrase]);
        }
        cmd.args(["-probesize", "32768", "-analyzeduration", "1000000", "-i", &url]);
        cmd.args(["-vn", "-ac", "2", "-ar", &rate.to_string(), "-f", "f32le", "pipe:1"]);
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        no_window(&mut cmd);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                self.set("error", format!("No se pudo arrancar FFmpeg: {e}"));
                return false;
            }
        };
        let err_line = Arc::new(Mutex::new(String::new()));
        if let Some(se) = child.stderr.take() {
            let el = err_line.clone();
            std::thread::spawn(move || {
                // Se guardan las últimas líneas: libsrt dice el motivo (clave,
                // rechazo) antes del «Input/output error» final de FFmpeg.
                for line in BufReader::new(se).lines().map_while(Result::ok) {
                    let l = line.trim().to_string();
                    if !l.is_empty() {
                        let mut g = el.lock().unwrap_or_else(|e| e.into_inner());
                        g.push_str(&l);
                        g.push('\n');
                        if g.len() > 4000 {
                            let cut = g.len() - 2000;
                            let cut = (cut..g.len()).find(|&i| g.is_char_boundary(i)).unwrap_or(0);
                            g.drain(..cut);
                        }
                    }
                }
            });
        }
        let stdout = child.stdout.take();
        let done = Arc::new(AtomicBool::new(false));
        let got = Arc::new(AtomicBool::new(false));
        let reader = {
            let (feed, live, done, got) = (feed.clone(), live.clone(), done.clone(), got.clone());
            std::thread::spawn(move || {
                if let Some(out) = stdout {
                    pump(out, &feed, || {
                        if !got.swap(true, Ordering::SeqCst) {
                            live.store(true, Ordering::SeqCst);
                        }
                        true
                    });
                }
                done.store(true, Ordering::SeqCst);
            })
        };
        let mut announced = false;
        while !done.load(Ordering::SeqCst) {
            if self.changed(v) || failed.load(Ordering::SeqCst) || self.retarget.load(Ordering::SeqCst) {
                kill(&mut child);
                break;
            }
            if got.load(Ordering::SeqCst) && !announced {
                announced = true;
                self.set("antena", format!("Señal SRT de {}:{}", t.host, t.port));
            }
            if !announced && backup_on.load(Ordering::SeqCst) && self.status().state != "respaldo" {
                self.set("respaldo", format!("Sin señal: suena el respaldo mientras se llama a {}:{}", t.host, t.port));
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        kill(&mut child);
        let _ = reader.join();
        let had = got.load(Ordering::SeqCst);
        if !self.changed(v) {
            let why = err_line.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let why = explain(&why);
            if had {
                self.set("conectando", format!("Se cortó la señal{}; reconectando", if why.is_empty() { String::new() } else { format!(" ({why})") }));
            } else if !why.is_empty() {
                self.edit(|s| s.detail = format!("Sin señal de {}:{}: {why}", t.host, t.port));
            }
        }
        had
    }

    /// Cuenta al maestro el estado cada minuto y en cada cambio.
    fn report_loop(self: Arc<Self>) {
        let mut last = (String::new(), 0u64);
        loop {
            std::thread::sleep(Duration::from_secs(3));
            let cfg = config::load(&self.dir);
            let Some(join) = cfg.join.as_ref().filter(|_| !cfg.use_manual) else { continue };
            let s = self.status();
            let due = last.0 != s.state || now().saturating_sub(last.1) >= 60;
            if !due {
                continue;
            }
            let offer = cfg.offer_id.clone();
            if cloud::report(join, &s.state, &s.detail, &offer).is_ok() || last.0 != s.state {
                last = (s.state.clone(), now());
            }
        }
    }
}

impl Receiver {
    /// Escribe los archivos de «Ahora suena» si ha cambiado algo (canción,
    /// siguiente o ajustes).
    fn write_now_file(&self, nf: &config::NowFile, written: &mut String, cover: Option<&[u8]>) {
        if !nf.enabled {
            written.clear();
            return;
        }
        let (text, key) = {
            let m = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            let text = crate::nowfile::render(&nf.template, m.song.as_ref(), m.next.as_ref(), &m.name);
            let cover_len = cover.map(|c| c.len()).unwrap_or(0);
            (text.clone(), format!("{text}|{cover_len}|{}", serde_json::to_string(nf).unwrap_or_default()))
        };
        if key == *written {
            return;
        }
        let res = crate::nowfile::write(nf, &text, cover);
        let mut m = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        match res {
            Ok(()) => {
                *written = key;
                m.now_file_text = text;
                m.now_file_err.clear();
            }
            Err(e) => m.now_file_err = e,
        }
    }

    /// Logo, nombre y «ahora suena» del maestro: cada 5 s lo que suena, cada
    /// minuto la cabecera. El logo se guarda en disco para arrancar sin red.
    fn meta_loop(self: Arc<Self>) {
        let cache = self.dir.join("logo.cache");
        if let Ok(raw) = std::fs::read(&cache) {
            if let Some(i) = raw.iter().position(|&b| b == b'\n') {
                let ct = String::from_utf8_lossy(&raw[..i]).to_string();
                self.meta.lock().unwrap_or_else(|e| e.into_inner()).logo = data_url(&raw[i + 1..], &ct);
            }
        }
        let (mut logo_url, mut song_id, mut brand_at) = (String::new(), String::new(), Instant::now() - Duration::from_secs(3600));
        // Imágenes originales (para los archivos de «Ahora suena»)
        let mut logo_raw: Option<Vec<u8>> = std::fs::read(&cache).ok().and_then(|raw| raw.iter().position(|&b| b == b'\n').map(|i| raw[i + 1..].to_vec()));
        let mut cover_raw: Option<Vec<u8>> = None;
        let mut written = String::new();
        let mut global_at: Option<u64> = None;
        loop {
            let cfg = config::load(&self.dir);
            match cfg.join.as_ref() {
                Some(join) => {
                    if brand_at.elapsed() >= Duration::from_secs(60) {
                        brand_at = Instant::now();
                        if let Ok(set) = cloud::fetch(join) {
                            let mb = set.master_backups();
                            *self.master_backups.lock().unwrap_or_else(|e| e.into_inner()) = mb.clone();
                            self.meta.lock().unwrap_or_else(|e| e.into_inner()).master_backups = mb;
                            // Han cambiado la señal en el panel: se pasa a ella sin tocar el sonido de la tarjeta.
                            if global_at.replace(set.global_at).map(|a| a != set.global_at).unwrap_or(false) && !cfg.use_manual {
                                let now = cloud::choose(&set, &cfg.offer_id);
                                if now.is_some() && now != *self.current.lock().unwrap_or_else(|e| e.into_inner()) {
                                    self.retarget.store(true, Ordering::SeqCst);
                                }
                            }
                            let name = if set.station.name.is_empty() { join.station.name.clone() } else { set.station.name.clone() };
                            {
                                let mut m = self.meta.lock().unwrap_or_else(|e| e.into_inner());
                                m.name = name;
                                m.slogan = set.station.slogan.clone();
                            }
                            let lu = set.station.logo_url.trim().to_string();
                            if lu.is_empty() {
                                logo_url.clear();
                                logo_raw = None;
                                self.meta.lock().unwrap_or_else(|e| e.into_inner()).logo.clear();
                                let _ = std::fs::remove_file(&cache);
                            } else if lu != logo_url {
                                if let Ok((bytes, ct)) = cloud::image(join, &lu) {
                                    logo_url = lu;
                                    let mut raw = ct.as_bytes().to_vec();
                                    raw.push(b'\n');
                                    raw.extend_from_slice(&bytes);
                                    let _ = std::fs::write(&cache, raw);
                                    logo_raw = Some(bytes.clone());
                                    self.meta.lock().unwrap_or_else(|e| e.into_inner()).logo = data_url(&bytes, &ct);
                                }
                            }
                        } else if self.meta.lock().unwrap_or_else(|e| e.into_inner()).name.is_empty() {
                            self.meta.lock().unwrap_or_else(|e| e.into_inner()).name = join.station.name.clone();
                        }
                    }
                    if let Ok(l) = cloud::live(join) {
                        let id = l.song.as_ref().map(|s| format!("{}|{}|{}", s.id, s.title, s.started_at.unwrap_or(0))).unwrap_or_default();
                        let mut cover = None;
                        if id != song_id {
                            song_id = id;
                            let img = l.song.as_ref().filter(|s| !s.cover_url.is_empty()).and_then(|s| cloud::image(join, &s.cover_url).ok());
                            cover_raw = img.as_ref().map(|(b, _)| b.clone());
                            cover = Some(img.map(|(b, ct)| data_url(&b, &ct)).unwrap_or_default());
                        }
                        let mut m = self.meta.lock().unwrap_or_else(|e| e.into_inner());
                        m.on_air = l.on_air;
                        m.live = l.live;
                        m.song = l.song;
                        m.next = l.next;
                        if let Some(c) = cover {
                            m.cover = c;
                        }
                        drop(m);
                        self.write_now_file(&cfg.now_file, &mut written, cover_raw.as_deref().or(logo_raw.as_deref()));
                    }
                }
                None => {
                    let mut m = self.meta.lock().unwrap_or_else(|e| e.into_inner());
                    m.song = None;
                    m.next = None;
                    m.cover.clear();
                    song_id.clear();
                }
            }
            if cfg.fm.rds {
                let m = self.meta.lock().unwrap_or_else(|e| e.into_inner());
                let t = rds_texts(&cfg.fm, &m.name, m.song.as_ref());
                drop(m);
                crate::fm::set_rds(t);
            }
            std::thread::sleep(Duration::from_secs(5));
        }
    }
}

/// Lo que dice el RDS: nombre (PS, 8 caracteres), radiotexto con lo que
/// suena, dónde van el título y el artista (RT+) y la zona horaria (CT).
pub fn rds_texts(fm: &crate::fm::FmConfig, station: &str, song: Option<&cloud::Song>) -> crate::fm::RdsTexto {
    let base = if fm.rds_ps.trim().is_empty() { station } else { fm.rds_ps.as_str() };
    let mut ps: String = base.trim().to_uppercase().chars().take(8).collect();
    // Centrado en los 8 huecos, que es como se ve bien en las radios
    let pad = 8usize.saturating_sub(ps.chars().count());
    ps = format!("{}{}", " ".repeat(pad / 2), ps);
    let clip = |s: &str, n: usize| -> String { s.trim().chars().take(n).collect() };
    let (mut rt, mut titulo, mut artista) = (clip(station, 64), None, None);
    if let Some(s) = song.filter(|_| fm.rds_rt) {
        let (a, t) = (s.artist.trim(), s.title.trim());
        if !t.is_empty() && !a.is_empty() {
            // El artista va primero; si no cabe todo, se recorta el título.
            let a = clip(a, 40);
            let la = a.chars().count();
            let t = clip(t, 64 - la - 3);
            rt = format!("{a} - {t}");
            artista = Some((0, la));
            titulo = Some((la + 3, t.chars().count()));
        } else if !t.is_empty() {
            rt = clip(t, 64);
            titulo = Some((0, rt.chars().count()));
        }
    }
    let utc_offset_min = chrono::Local::now().offset().local_minus_utc() / 60;
    crate::fm::RdsTexto { ps, rt, titulo, artista, utc_offset_min }
}

/// Mensajes de FFmpeg y libsrt en cristiano (de varias líneas, el motivo más claro).
fn explain(text: &str) -> String {
    let l = text.to_ascii_lowercase();
    if l.trim().is_empty() {
        String::new()
    } else if l.contains("badsecret") || l.contains("incorrect passphrase") || l.contains("unsecure") || l.contains("nosecret") {
        "la clave no coincide con la de la emisión del estudio".into()
    } else if l.contains("rejected") || l.contains("reject") {
        "el estudio rechazó la llamada (¿ya hay otro receptor conectado a ese puerto?)".into()
    } else if l.contains("name or service not known") || l.contains("no such host") || l.contains("cannot resolve") || l.contains("failed to resolve") {
        "no se encuentra esa dirección".into()
    } else if l.contains("timed out") || l.contains("connection setup failure") || l.contains("input/output error") || l.contains("i/o error") {
        "no contesta o rechaza la llamada: mira que la emisión SRT esté en marcha en el estudio, que el puerto UDP llegue a ese equipo (router y cortafuegos de Windows) y que la clave sea la misma".into()
    } else {
        text.lines().last().unwrap_or("").chars().take(160).collect()
    }
}

fn kill(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

/// Lee PCM f32le y lo mete en el anillo. `on_data` se llama con cada bloque;
/// si devuelve false, se para.
fn pump(mut out: impl Read, feed: &Feed, mut on_data: impl FnMut() -> bool) {
    let mut buf = vec![0u8; 16 * 1024];
    let mut carry: Vec<u8> = Vec::with_capacity(8);
    loop {
        let n = match out.read(&mut buf) {
            Ok(0) | Err(_) => return,
            Ok(n) => n,
        };
        if !on_data() {
            return;
        }
        carry.extend_from_slice(&buf[..n]);
        let whole = carry.len() / 4 * 4;
        {
            let mut p = feed.lock().unwrap_or_else(|e| e.into_inner());
            for c in carry[..whole].chunks_exact(4) {
                let v = f32::from_le_bytes([c[0], c[1], c[2], c[3]]);
                if p.push(v).is_err() {
                    break; // anillo lleno: la tarjeta tira de él y corrige
                }
            }
        }
        carry.drain(..whole);
    }
}

/// Audios del respaldo: un archivo o los de una carpeta.
fn backup_files(src: &str) -> Vec<PathBuf> {
    let p = PathBuf::from(src);
    if p.is_file() {
        return vec![p];
    }
    let mut v: Vec<PathBuf> = std::fs::read_dir(&p)
        .map(|it| {
            it.filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| {
                    p.extension()
                        .and_then(|x| x.to_str())
                        .map(|x| matches!(x.to_ascii_lowercase().as_str(), "mp3" | "wav" | "flac" | "m4a" | "ogg" | "aac" | "opus"))
                        .unwrap_or(false)
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

/// Respaldo: mientras no hay señal (a los 3 s de perderla), la primera fuente
/// que funcione de la lista. Si una URL no responde o una carpeta está vacía,
/// entra la siguiente; cada vez que se pierde la señal se vuelve a empezar por
/// la primera.
#[allow(clippy::too_many_arguments)]
fn backup_loop(ffmpeg: &Path, sources: impl Fn() -> Vec<String>, rate: u32, feed: &Feed, live: &AtomicBool, stop: &AtomicBool, playing: &AtomicBool, active: &Mutex<String>) {
    let mut lost_at: Option<Instant> = Some(Instant::now());
    let (mut idx, mut turn) = (0usize, 0usize);
    let set_active = |s: &str| *active.lock().unwrap_or_else(|e| e.into_inner()) = s.to_string();
    while !stop.load(Ordering::SeqCst) {
        if live.load(Ordering::SeqCst) {
            if lost_at.is_some() {
                set_active("");
            }
            lost_at = None;
            idx = 0;
            std::thread::sleep(Duration::from_millis(200));
            continue;
        }
        let since = *lost_at.get_or_insert_with(Instant::now);
        let list = sources();
        if list.is_empty() || since.elapsed() < Duration::from_secs(3) {
            std::thread::sleep(Duration::from_millis(200));
            continue;
        }
        if idx >= list.len() {
            // Ninguna ha funcionado: silencio un rato y otra vez desde la primera.
            set_active("");
            idx = 0;
            let until = Instant::now() + Duration::from_secs(5);
            while Instant::now() < until && !live.load(Ordering::SeqCst) && !stop.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(200));
            }
            continue;
        }
        let src = list[idx].trim().to_string();
        let url = is_url(&src);
        let files = if url { Vec::new() } else { backup_files(&src) };
        if !url && files.is_empty() {
            idx += 1;
            continue;
        }
        let mut cmd = Command::new(ffmpeg);
        cmd.args(["-hide_banner", "-nostdin", "-loglevel", "error"]);
        if url {
            // Una emisión en directo (Icecast, HLS…): ya llega a su ritmo; si
            // se corta, FFmpeg reconecta y, si no puede, se pasa a la siguiente.
            cmd.args(["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "8000000", "-i", &src]);
        } else {
            // Un archivo cada vez, en orden y dando la vuelta.
            let file = &files[turn % files.len()];
            turn += 1;
            cmd.args(["-re", "-i"]);
            cmd.arg(file);
        }
        cmd.args(["-vn", "-ac", "2", "-ar", &rate.to_string(), "-f", "f32le", "pipe:1"]);
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        no_window(&mut cmd);
        let Ok(mut child) = cmd.spawn() else {
            std::thread::sleep(Duration::from_secs(2));
            continue;
        };
        set_active(&src);
        playing.store(true, Ordering::SeqCst);
        let started = Instant::now();
        if let Some(out) = child.stdout.take() {
            pump(out, feed, || !live.load(Ordering::SeqCst) && !stop.load(Ordering::SeqCst));
        }
        kill(&mut child);
        playing.store(false, Ordering::SeqCst);
        // Una URL que no da audio (o se cae enseguida): la siguiente fuente.
        if url && started.elapsed() < Duration::from_secs(3) && !live.load(Ordering::SeqCst) {
            idx += 1;
        }
    }
    set_active("");
}

/// Respaldo por URL (Icecast, Shoutcast, HLS…) en vez de archivos.
fn is_url(src: &str) -> bool {
    let s = src.trim().to_ascii_lowercase();
    s.starts_with("http://") || s.starts_with("https://")
}

#[cfg(test)]
mod tests {
    use super::*;
    use rtrb::RingBuffer;

    fn ffmpeg() -> Option<PathBuf> {
        Command::new("ffmpeg").arg("-version").output().ok().filter(|o| o.status.success()).map(|_| PathBuf::from("ffmpeg"))
    }

    /// De verdad: un FFmpeg emite por SRT (listener, con clave) como OmniCaster
    /// y el receptor llama, recibe y lo mete en el anillo. Se salta sin FFmpeg.
    #[test]
    fn receives_srt_from_a_listener() {
        let Some(ff) = ffmpeg() else { return };
        let port = 9741;
        let mut sender = Command::new(&ff)
            .args(["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "8",
                   "-ac", "2", "-c:a", "aac", "-passphrase", "clave secreta 1", "-f", "mpegts"])
            .arg(format!("srt://0.0.0.0:{port}?mode=listener&latency=300000&pkt_size=1316"))
            .stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(700));
        let rx = Receiver::new(std::env::temp_dir());
        let (prod, mut cons) = RingBuffer::<f32>::new(48_000 * 2 * 10);
        let feed: Feed = Arc::new(Mutex::new(prod));
        let t = Target { host: "127.0.0.1".into(), port, latency_ms: 300, passphrase: "clave secreta 1".into(), label: "Prueba".into(), offer_id: String::new() };
        let live = Arc::new(AtomicBool::new(false));
        let (failed, backup) = (AtomicBool::new(false), AtomicBool::new(false));
        let v = rx.version.load(Ordering::SeqCst);
        let got = rx.run_srt(v, &ff, &t, 48_000, &feed, &failed, &live, &backup);
        let _ = sender.kill();
        let _ = sender.wait();
        assert!(got, "no llegó la señal: {:?}", rx.status());
        let n = cons.slots();
        assert!(n > 48_000 * 2 * 3, "solo {n} muestras");
        let peak = (0..n).filter_map(|_| cons.pop().ok()).fold(0f32, |a, x| a.max(x.abs()));
        assert!(peak > 0.05, "llegó silencio");
        // Al cortarse, explica que se cortó y vuelve a llamar
        assert_eq!(rx.status().state, "conectando");
    }

    /// Con la clave equivocada no suena y lo explica.
    #[test]
    fn wrong_key_is_explained() {
        let Some(ff) = ffmpeg() else { return };
        let port = 9742;
        let mut sender = Command::new(&ff)
            .args(["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "sine", "-t", "8", "-c:a", "aac", "-passphrase", "clave secreta 1", "-f", "mpegts"])
            .arg(format!("srt://0.0.0.0:{port}?mode=listener&latency=300000"))
            .stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(700));
        let rx = Receiver::new(std::env::temp_dir());
        let (prod, _cons) = RingBuffer::<f32>::new(1 << 16);
        let feed: Feed = Arc::new(Mutex::new(prod));
        let t = Target { host: "127.0.0.1".into(), port, latency_ms: 300, passphrase: "otra clave distinta".into(), label: String::new(), offer_id: String::new() };
        let (live, failed, backup) = (Arc::new(AtomicBool::new(false)), AtomicBool::new(false), AtomicBool::new(false));
        let got = rx.run_srt(rx.version.load(Ordering::SeqCst), &ff, &t, 48_000, &feed, &failed, &live, &backup);
        let _ = sender.kill();
        let _ = sender.wait();
        assert!(!got);
        assert!(rx.status().detail.contains("clave"), "{}", rx.status().detail);
    }

    /// Respaldo desde una URL (un servidor HTTP que da MP3 en directo).
    #[test]
    fn backup_from_url() {
        let Some(ff) = ffmpeg() else { return };
        let mut server = Command::new(&ff)
            .args(["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "sine=frequency=330", "-t", "15", "-c:a", "libmp3lame", "-f", "mp3", "-listen", "1", "http://127.0.0.1:8791/respaldo"])
            .stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let (prod, mut cons) = RingBuffer::<f32>::new(48_000 * 2 * 30);
        let feed: Feed = Arc::new(Mutex::new(prod));
        let (live, stop, playing) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        let h = {
            let (ff, feed, live, stop, playing) = (ff.clone(), feed.clone(), live.clone(), stop.clone(), playing.clone());
            std::thread::spawn(move || backup_loop(&ff, || vec!["http://127.0.0.1:8791/respaldo".to_string()], 48_000, &feed, &live, &stop, &playing, &Mutex::new(String::new())))
        };
        std::thread::sleep(Duration::from_millis(5000));
        assert!(playing.load(Ordering::SeqCst), "no entró el respaldo por URL");
        let n = cons.slots();
        let peak = (0..n).filter_map(|_| cons.pop().ok()).fold(0f32, |a, x| a.max(x.abs()));
        assert!(n > 48_000 && peak > 0.05, "llegaron {n} muestras, pico {peak}");
        stop.store(true, Ordering::SeqCst);
        let _ = h.join();
        let _ = server.kill();
        let _ = server.wait();
        assert!(is_url(" HTTPS://radio.example/stream") && !is_url("C:\\respaldo"));
    }

    /// Sin señal, el respaldo entra a los 3 s y se calla en cuanto hay señal.
    #[test]
    fn backup_plays_until_live() {
        let Some(ff) = ffmpeg() else { return };
        let dir = std::env::temp_dir().join("receptor-respaldo-test");
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("respaldo.wav");
        let ok = Command::new(&ff).args(["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=220", "-t", "20"]).arg(&file).status().unwrap();
        assert!(ok.success());
        let (prod, mut cons) = RingBuffer::<f32>::new(48_000 * 2 * 30);
        let feed: Feed = Arc::new(Mutex::new(prod));
        let live = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let playing = Arc::new(AtomicBool::new(false));
        let h = {
            let (ff, src, feed, live, stop, playing) = (ff.clone(), dir.to_string_lossy().into_owned(), feed.clone(), live.clone(), stop.clone(), playing.clone());
            std::thread::spawn(move || backup_loop(&ff, move || vec![src.clone()], 48_000, &feed, &live, &stop, &playing, &Mutex::new(String::new())))
        };
        std::thread::sleep(Duration::from_millis(2000));
        assert!(!playing.load(Ordering::SeqCst), "entró antes de 3 s");
        std::thread::sleep(Duration::from_millis(2500));
        assert!(playing.load(Ordering::SeqCst), "no entró el respaldo");
        assert!(cons.slots() > 0);
        live.store(true, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(1500));
        assert!(!playing.load(Ordering::SeqCst), "el respaldo siguió con señal");
        while cons.pop().is_ok() {}
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(cons.slots(), 0, "el respaldo siguió escribiendo");
        stop.store(true, Ordering::SeqCst);
        let _ = h.join();
    }

    #[test]
    fn explains_common_errors() {
        assert!(explain("Connection setup failure: connection timed out").contains("puerto UDP"));
        assert!(explain("Error opening input files: I/O error").contains("clave"));
        assert!(explain("x: REJECT reported from HS processing: Incorrect passphrase\nError opening input: Input/output error").contains("clave"));
        assert!(explain("").is_empty());
    }

    /// Varias fuentes: la primera (URL que no responde y carpeta vacía) falla
    /// y entra la siguiente.
    #[test]
    fn backup_falls_to_next_source() {
        let Some(ff) = ffmpeg() else { return };
        let dir = std::env::temp_dir().join("receptor-respaldo-varias");
        let empty = dir.join("vacia");
        let _ = std::fs::create_dir_all(&empty);
        let file = dir.join("segundo.wav");
        let ok = Command::new(&ff).args(["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=330", "-t", "20"]).arg(&file).status().unwrap();
        assert!(ok.success());
        let (prod, _cons) = RingBuffer::<f32>::new(48_000 * 2 * 30);
        let feed: Feed = Arc::new(Mutex::new(prod));
        let (live, stop, playing) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        let active = Arc::new(Mutex::new(String::new()));
        let list = vec!["http://127.0.0.1:1/nada".to_string(), empty.to_string_lossy().into_owned(), file.to_string_lossy().into_owned()];
        let h = {
            let (ff, feed, live, stop, playing, active) = (ff.clone(), feed.clone(), live.clone(), stop.clone(), playing.clone(), active.clone());
            std::thread::spawn(move || backup_loop(&ff, move || list.clone(), 48_000, &feed, &live, &stop, &playing, &active))
        };
        let until = Instant::now() + Duration::from_secs(15);
        while Instant::now() < until && !active.lock().unwrap().ends_with("segundo.wav") {
            std::thread::sleep(Duration::from_millis(200));
        }
        assert!(active.lock().unwrap().ends_with("segundo.wav"), "no pasó a la tercera fuente: {:?}", active.lock().unwrap());
        assert!(playing.load(Ordering::SeqCst));
        stop.store(true, Ordering::SeqCst);
        let _ = h.join();
    }
}