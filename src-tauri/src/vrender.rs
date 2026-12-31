//! Realizador: monta la imagen de la emisión dentro de OmniCaster.
//!
//! Hasta ahora la imagen se dibujaba en una ventana, se le hacían fotos (la
//! captura del sistema, o un JPEG 25 veces por segundo) y FFmpeg las volvía a
//! procesar. Aquí el vídeo que suena lo descodifica FFmpeg (con la gráfica si
//! puede), se le ponen encima los rótulos ya dibujados y sale en el formato
//! que quieren los codificadores. Una carátula fija se dibuja una sola vez.
//!
//! No depende de la pantalla: si el panel se cuelga, sigue con lo que suena
//! preguntando al motor de audio.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver as Rx, TryRecvError};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use ab_glyph::{Font, FontRef, ScaleFont};
use image::{imageops::FilterType, RgbaImage};
use serde::Deserialize;
use tauri::{AppHandle, Listener};

// ------------------------------------------------------------ lo que hay que enseñar

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
struct Capture {
    source: String,
    ndi: Option<String>,
    /// Preparada pero sin salir (AUTO con Habla cerrado)
    standby: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Scene {
    track_id: String,
    file: String,
    is_video: bool,
    pos: f64,
    playing: bool,
    title: String,
    artist: String,
    cover: String,
    audio_mode: String,
    logo: String,
    station_name: String,
    capture: Option<Capture>,
    capture_fallback: Option<String>,
    /// Imagen del programa en directo: sale cuando no hay señal de vídeo
    program_image: String,
    /// Canción que suena, en un rincón de la cartela o la portada del programa
    song: Option<Song>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Song {
    title: String,
    artist: String,
    cover: String,
    /// "br" | "bl" | "tr" | "tl"
    corner: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    /// Pantalla de emisión (con cámaras o NDI si están elegidas)
    Program,
    /// Siempre lo que suena
    NowPlaying,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Program => "program",
            Kind::NowPlaying => "np",
        }
    }
}

static STATE: Mutex<Option<(Scene, Instant)>> = Mutex::new(None);
static APP: OnceLock<AppHandle> = OnceLock::new();
static ENABLED: AtomicBool = AtomicBool::new(false);
/// Captura de la ventana de emisión, para una cámara local (la abre la ventana)
static WINDOW_ARGS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn on_startup(app: AppHandle) {
    app.listen_any("video://state", |e| {
        if let Ok(s) = serde_json::from_str::<Scene>(e.payload()) {
            *STATE.lock().unwrap_or_else(|e| e.into_inner()) = Some((s, Instant::now()));
        }
    });
    let _ = APP.set(app);
}

/// Ajustes › Vídeo › «Vídeo directo». `window`: cómo capturar la ventana de
/// emisión (solo se usa con una cámara conectada a este equipo).
pub fn configure(on: bool, window: Option<Vec<String>>) {
    ENABLED.store(on, Ordering::SeqCst);
    *WINDOW_ARGS.lock().unwrap_or_else(|e| e.into_inner()) = window.unwrap_or_default();
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

fn current(kind: Kind) -> Option<Scene> {
    let (mut s, at) = STATE.lock().unwrap_or_else(|e| e.into_inner()).clone()?;
    let age = at.elapsed();
    // El panel manda el estado 5 veces por segundo. Si calla, manda el motor.
    if age > Duration::from_secs(3) {
        if let Some(e) = from_engine(&s) {
            s = e;
        } else if s.playing {
            s.pos += age.as_secs_f64();
        }
    } else if s.playing {
        s.pos += age.as_secs_f64();
    }
    // El segundo exacto lo sabe el motor; lo del panel llega con retraso.
    if s.playing {
        if let Some((id, _, _, pos)) = engine_now() {
            if id == s.track_id {
                s.pos = pos;
            }
        }
    }
    if kind == Kind::NowPlaying {
        s.capture = None;
    }
    Some(s)
}

/// Lo que suena según el motor, preguntándole como mucho 5 veces por segundo.
fn engine_now() -> Option<(String, String, String, f64)> {
    type Now = Option<(String, String, String, f64)>;
    static LAST: Mutex<Option<(Now, Instant)>> = Mutex::new(None);
    let mut g = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().map(|(_, at)| at.elapsed() > Duration::from_millis(200)).unwrap_or(true) {
        *g = Some((crate::engine::now(APP.get()?), Instant::now()));
    }
    let (now, at) = g.as_ref()?;
    now.clone().map(|(a, b, c, p)| (a, b, c, p + at.elapsed().as_secs_f64()))
}

/// Lo que suena según el motor de audio (panel colgado o recargándose).
fn from_engine(last: &Scene) -> Option<Scene> {
    static CACHE: Mutex<Option<Scene>> = Mutex::new(None);
    let app = APP.get()?;
    let (id, title, artist, pos) = engine_now()?;
    let mut g = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().map(|s| s.track_id != id).unwrap_or(true) {
        use tauri::Manager;
        let track = app.path().app_data_dir().ok().and_then(|d| crate::library::read_library_public(&d).into_iter().find(|t| t.id == id));
        let mut s = last.clone();
        s.track_id = id;
        s.title = title;
        s.artist = artist;
        s.file = String::new();
        s.cover = String::new();
        s.is_video = false;
        if let Some(t) = track {
            s.is_video = is_video(&t.file);
            s.file = t.file;
            s.cover = t.cover;
        }
        *g = Some(s);
    }
    let mut s = g.clone()?;
    s.capture = last.capture.clone();
    s.playing = true;
    s.pos = pos;
    Some(s)
}

fn is_video(file: &str) -> bool {
    let ext = std::path::Path::new(file).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    matches!(ext.as_str(), "mp4" | "m4v" | "mov" | "webm" | "mkv" | "ogv" | "avi")
}

// ------------------------------------------------------------ imagen YUV 4:2:0 (BT.709)

/// Fotograma yuv420p compacto.
type Frame = Arc<Vec<u8>>;

fn frame_len(w: usize, h: usize) -> usize {
    w * h * 3 / 2
}

fn black(w: usize, h: usize) -> Vec<u8> {
    let mut v = vec![128u8; frame_len(w, h)];
    v[..w * h].fill(16);
    v
}

#[inline]
fn luma(r: i32, g: i32, b: i32) -> u8 {
    (16 + ((47 * r + 157 * g + 16 * b + 128) >> 8)) as u8
}
#[inline]
fn chroma(r: i32, g: i32, b: i32) -> (u8, u8) {
    (
        (128 + ((-26 * r - 86 * g + 112 * b + 128) >> 8)).clamp(16, 240) as u8,
        (128 + ((112 * r - 102 * g - 10 * b + 128) >> 8)).clamp(16, 240) as u8,
    )
}

/// `px`: 4 bytes por píxel; `ri`/`bi`: dónde van el rojo y el azul.
fn to_yuv(px: &[u8], w: usize, h: usize, ri: usize, bi: usize) -> Vec<u8> {
    let mut out = vec![0u8; frame_len(w, h)];
    let (y_plane, uv) = out.split_at_mut(w * h);
    let (u_plane, v_plane) = uv.split_at_mut(w * h / 4);
    for (row, line) in y_plane.chunks_exact_mut(w).zip(px.chunks_exact(w * 4)) {
        for (o, p) in row.iter_mut().zip(line.chunks_exact(4)) {
            *o = luma(p[ri] as i32, p[1] as i32, p[bi] as i32);
        }
    }
    for y in 0..h / 2 {
        let a = &px[y * 2 * w * 4..(y * 2 + 1) * w * 4];
        let b = &px[(y * 2 + 1) * w * 4..(y * 2 + 2) * w * 4];
        for x in 0..w / 2 {
            let i = x * 8;
            let s = |c: usize| (a[i + c] as i32 + a[i + 4 + c] as i32 + b[i + c] as i32 + b[i + 4 + c] as i32 + 2) >> 2;
            let (cu, cv) = chroma(s(ri), s(1), s(bi));
            u_plane[y * w / 2 + x] = cu;
            v_plane[y * w / 2 + x] = cv;
        }
    }
    out
}

/// Rótulo ya convertido: solo se guarda el rectángulo que ocupa.
struct Patch {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
    /// (alfa, luma) por píxel
    luma: Vec<(u8, u8)>,
    /// (alfa, u, v) por cada 2x2
    chroma: Vec<(u8, u8, u8)>,
}

impl Patch {
    /// Recorta `img` (del tamaño del fotograma) a lo que no es transparente.
    fn from_layer(img: &RgbaImage) -> Option<Patch> {
        let (w, h) = (img.width() as usize, img.height() as usize);
        let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
        for (x, y, p) in img.enumerate_pixels() {
            if p[3] > 0 {
                x0 = x0.min(x as usize);
                x1 = x1.max(x as usize + 1);
                y0 = y0.min(y as usize);
                y1 = y1.max(y as usize + 1);
            }
        }
        if x1 <= x0 {
            return None;
        }
        let (x0, y0) = (x0 & !1, y0 & !1);
        let (pw, ph) = (((x1 - x0 + 1) & !1).min(w - x0), ((y1 - y0 + 1) & !1).min(h - y0));
        let mut l = Vec::with_capacity(pw * ph);
        for y in 0..ph {
            for x in 0..pw {
                let p = img.get_pixel((x0 + x) as u32, (y0 + y) as u32);
                l.push((p[3], luma(p[0] as i32, p[1] as i32, p[2] as i32)));
            }
        }
        let mut c = Vec::with_capacity(pw * ph / 4);
        for y in 0..ph / 2 {
            for x in 0..pw / 2 {
                let (mut a, mut r, mut g, mut b) = (0i32, 0i32, 0i32, 0i32);
                for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    let p = img.get_pixel((x0 + x * 2 + dx) as u32, (y0 + y * 2 + dy) as u32);
                    let k = p[3] as i32;
                    a += k;
                    r += p[0] as i32 * k;
                    g += p[1] as i32 * k;
                    b += p[2] as i32 * k;
                }
                let (u, v) = if a > 0 { chroma(r / a, g / a, b / a) } else { (128, 128) };
                c.push(((a / 4) as u8, u, v));
            }
        }
        Some(Patch { x: x0, y: y0, w: pw, h: ph, luma: l, chroma: c })
    }

    fn blend(&self, f: &mut [u8], w: usize, h: usize) {
        #[inline]
        fn mix(d: &mut u8, s: u8, a: u8) {
            let a = a as i32 + (a >> 7) as i32; // 0..256
            *d = (*d as i32 + (((s as i32 - *d as i32) * a) >> 8)) as u8;
        }
        for y in 0..self.h {
            let row = &mut f[(self.y + y) * w + self.x..][..self.w];
            for (d, (a, l)) in row.iter_mut().zip(&self.luma[y * self.w..(y + 1) * self.w]) {
                if *a > 0 {
                    mix(d, *l, *a);
                }
            }
        }
        let (cw, u0) = (w / 2, w * h);
        let v0 = u0 + w * h / 4;
        for y in 0..self.h / 2 {
            for x in 0..self.w / 2 {
                let (a, u, v) = self.chroma[y * (self.w / 2) + x];
                if a > 0 {
                    let i = (self.y / 2 + y) * cw + self.x / 2 + x;
                    mix(&mut f[u0 + i], u, a);
                    mix(&mut f[v0 + i], v, a);
                }
            }
        }
    }
}

// ------------------------------------------------------------ dibujo

struct Fonts {
    regular: Vec<FontRef<'static>>,
    bold: Vec<FontRef<'static>>,
}

fn fonts() -> &'static Fonts {
    static F: OnceLock<Fonts> = OnceLock::new();
    F.get_or_init(|| {
        macro_rules! set {
            ($w:literal) => {
                [
                    &include_bytes!(concat!("../fonts/inter-latin-", $w, ".ttf"))[..],
                    &include_bytes!(concat!("../fonts/inter-latin-ext-", $w, ".ttf"))[..],
                    &include_bytes!(concat!("../fonts/inter-greek-", $w, ".ttf"))[..],
                    &include_bytes!(concat!("../fonts/inter-cyrillic-", $w, ".ttf"))[..],
                ]
            };
        }
        let load = |l: [&'static [u8]; 4]| l.into_iter().filter_map(|b| FontRef::try_from_slice(b).ok()).collect();
        Fonts { regular: load(set!("500")), bold: load(set!("800")) }
    })
}

struct Text<'a> {
    text: &'a str,
    /// Tamaño como en CSS (alto de la «eme»)
    size: f32,
    bold: bool,
    alpha: f32,
    spacing: f32,
}

impl Text<'_> {
    /// (letra, fuente, avance) de cada carácter que se puede dibujar
    fn glyphs(&self) -> Vec<(ab_glyph::GlyphId, usize, f32)> {
        let set = if self.bold { &fonts().bold } else { &fonts().regular };
        self.text
            .chars()
            .filter(|c| !c.is_control())
            .filter_map(|c| {
                let i = set.iter().position(|f| f.glyph_id(c).0 != 0)?;
                let id = set[i].glyph_id(c);
                Some((id, i, set[i].as_scaled(self.scale(&set[i])).h_advance(id) + self.spacing))
            })
            .collect()
    }

    fn scale(&self, f: &FontRef) -> f32 {
        self.size * f.height_unscaled() / f.units_per_em().unwrap_or(2048.0)
    }

    fn width(&self) -> f32 {
        self.glyphs().iter().map(|g| g.2).sum()
    }

    fn draw(&self, img: &mut RgbaImage, x: f32, baseline: f32) {
        let set = if self.bold { &fonts().bold } else { &fonts().regular };
        let mut pen = x;
        for (id, i, adv) in self.glyphs() {
            let g = id.with_scale_and_position(self.scale(&set[i]), ab_glyph::point(pen, baseline));
            if let Some(o) = set[i].outline_glyph(g) {
                let b = o.px_bounds();
                o.draw(|gx, gy, c| {
                    let (px, py) = (b.min.x as i32 + gx as i32, b.min.y as i32 + gy as i32);
                    over(img, px, py, [255, 255, 255], c.min(1.0) * self.alpha);
                });
            }
            pen += adv;
        }
    }
}

/// Corta con «…» lo que no quepa.
fn fit_text(t: &Text, max: f32) -> String {
    if t.width() <= max {
        return t.text.to_string();
    }
    let mut chars: Vec<char> = t.text.chars().collect();
    while chars.len() > 1 {
        chars.pop();
        let s = format!("{}…", chars.iter().collect::<String>().trim_end());
        if (Text { text: &s, ..*t }).width() <= max {
            return s;
        }
    }
    String::new()
}

/// Reparte en dos líneas por palabras (la segunda, cortada si no cabe).
fn wrap2(t: &Text, max: f32) -> Vec<String> {
    if t.width() <= max {
        return vec![t.text.to_string()];
    }
    let words: Vec<&str> = t.text.split_whitespace().collect();
    let mut n = 0;
    while n < words.len() && (Text { text: &words[..n + 1].join(" "), ..*t }).width() <= max {
        n += 1;
    }
    if n == 0 {
        return vec![fit_text(t, max)];
    }
    let rest = words[n..].join(" ");
    vec![words[..n].join(" "), fit_text(&Text { text: &rest, ..*t }, max)]
}

/// Pinta un píxel con transparencia (alfa «encima de»).
fn over(img: &mut RgbaImage, x: i32, y: i32, c: [u8; 3], a: f32) {
    if a <= 0.0 || x < 0 || y < 0 || x >= img.width() as i32 || y >= img.height() as i32 {
        return;
    }
    let p = img.get_pixel_mut(x as u32, y as u32);
    let da = p[3] as f32 / 255.0;
    let oa = a + da * (1.0 - a);
    for k in 0..3 {
        p[k] = ((c[k] as f32 * a + p[k] as f32 * da * (1.0 - a)) / oa).round() as u8;
    }
    p[3] = (oa * 255.0).round() as u8;
}

/// Cuánto cubre el píxel un rectángulo de esquinas redondas (0..1).
fn rounded(x: f32, y: f32, w: f32, h: f32, r: f32) -> f32 {
    let dx = (r - x).max(x - (w - r)).max(0.0);
    let dy = (r - y).max(y - (h - r)).max(0.0);
    (r - (dx * dx + dy * dy).sqrt() + 0.5).clamp(0.0, 1.0)
}

fn load_image(path: &str) -> Option<RgbaImage> {
    if path.is_empty() {
        return None;
    }
    let img = image::ImageReader::open(path).ok()?.with_guessed_format().ok()?.decode().ok()?;
    Some(img.to_rgba8())
}

/// Escala cubriendo `w`x`h` (recorta lo que sobra).
fn cover_fit(img: &RgbaImage, w: u32, h: u32) -> RgbaImage {
    let k = (w as f64 / img.width() as f64).max(h as f64 / img.height() as f64);
    let (cw, ch) = ((w as f64 / k).round().max(1.0) as u32, (h as f64 / k).round().max(1.0) as u32);
    let (cw, ch) = (cw.min(img.width()), ch.min(img.height()));
    let cut = image::imageops::crop_imm(img, (img.width() - cw) / 2, (img.height() - ch) / 2, cw, ch).to_image();
    image::imageops::resize(&cut, w, h, FilterType::Triangle)
}

fn paste(img: &mut RgbaImage, src: &RgbaImage, x: i32, y: i32, radius: f32, alpha: f32) {
    let (w, h) = (src.width() as f32, src.height() as f32);
    for (sx, sy, p) in src.enumerate_pixels() {
        let k = if radius > 0.0 { rounded(sx as f32 + 0.5, sy as f32 + 0.5, w, h, radius) } else { 1.0 };
        over(img, x + sx as i32, y + sy as i32, [p[0], p[1], p[2]], p[3] as f32 / 255.0 * k * alpha);
    }
}

/// Imagen entera encajada (logo).
fn contain(img: &RgbaImage, w: f32, h: f32) -> RgbaImage {
    let k = (w / img.width() as f32).min(h / img.height() as f32);
    let size = |v: u32| ((v as f32 * k).round() as u32).max(1);
    image::imageops::resize(img, size(img.width()), size(img.height()), FilterType::Triangle)
}

/// Imagen fija: carátula con título, logo o negro.
fn draw_card(s: &Scene, kind: Kind, w: usize, h: usize) -> Vec<u8> {
    let (fw, fh) = (w as f32, h as f32);
    let mut img = RgbaImage::from_pixel(w as u32, h as u32, image::Rgba([0, 0, 0, 255]));
    match s.audio_mode.as_str() {
        "black" => {}
        "logo" => {
            let k = if kind == Kind::Program { 0.4 } else { 0.5 };
            if let Some(l) = load_image(&s.logo) {
                let l = contain(&l, fw * k, fh * k);
                paste(&mut img, &l, (w as i32 - l.width() as i32) / 2, (h as i32 - l.height() as i32) / 2, 0.0, 1.0);
            } else if !s.station_name.is_empty() {
                let t = Text { text: &s.station_name, size: fh * 0.07, bold: true, alpha: 1.0, spacing: 0.0 };
                let text = fit_text(&t, fw * 0.9);
                let t = Text { text: &text, ..t };
                t.draw(&mut img, (fw - t.width()) / 2.0, fh * 0.5 + t.size * 0.35);
            }
        }
        _ => {
            img = RgbaImage::from_pixel(w as u32, h as u32, image::Rgba([0x0b, 0x0d, 0x12, 255]));
            let cover = load_image(&s.cover);
            if let Some(c) = &cover {
                // Desenfoque: en pequeño y ampliado, que es lo mismo y casi gratis.
                let small = image::imageops::blur(&cover_fit(c, 96, 54), 3.0);
                let big = image::imageops::resize(&small, w as u32, h as u32, FilterType::CatmullRom);
                for (d, p) in img.pixels_mut().zip(big.pixels()) {
                    for k in 0..3 {
                        d[k] = (p[k] as f32 * 0.4) as u8;
                    }
                }
            }
            let side = (fh * 0.42).round();
            let title = Text { text: s.title.trim(), size: fh * 0.07, bold: true, alpha: 1.0, spacing: 0.0 };
            let artist = Text { text: s.artist.trim(), size: fh * 0.042, bold: false, alpha: 0.85, spacing: 0.0 };
            let station_text = s.station_name.to_uppercase();
            let station = Text { text: &station_text, size: fh * 0.024, bold: false, alpha: 0.55, spacing: fh * 0.0024 };
            let gap = fh * 0.05;
            let max = fw * 0.9 - side - gap * 3.0;
            let lines = wrap2(&title, max);
            let artist_line = fit_text(&artist, max);
            let station_line = fit_text(&station, max);
            let text_w = lines
                .iter()
                .map(|l| Text { text: l, ..title }.width())
                .chain([Text { text: &artist_line, ..artist }.width(), Text { text: &station_line, ..station }.width()])
                .fold(0.0, f32::max);
            let x0 = ((fw - (side + gap + text_w)) / 2.0).round();
            let y0 = ((fh - side) / 2.0).round();
            match &cover {
                Some(c) => paste(&mut img, &cover_fit(c, side as u32, side as u32), x0 as i32, y0 as i32, fh * 0.02, 1.0),
                None => paste(&mut img, &RgbaImage::from_pixel(side as u32, side as u32, image::Rgba([0x1c, 0x20, 0x30, 255])), x0 as i32, y0 as i32, fh * 0.02, 1.0),
            }
            let tx = x0 + side + gap;
            let lh = title.size * 1.1;
            let block = lh * lines.len() as f32 + fh * 0.015 + artist.size * 1.4 + fh * 0.04 + station.size * 1.4;
            let mut y = (fh - block) / 2.0;
            for l in &lines {
                Text { text: l, ..title }.draw(&mut img, tx, y + title.size * 0.9);
                y += lh;
            }
            y += fh * 0.015;
            Text { text: &artist_line, ..artist }.draw(&mut img, tx, y + artist.size);
            y += artist.size * 1.4 + fh * 0.04;
            Text { text: &station_line, ..station }.draw(&mut img, tx, y + station.size);
        }
    }
    to_yuv(img.as_raw(), w, h, 0, 2)
}

/// Imagen del programa a pantalla completa (entera, sin recortar).
fn draw_slate(src: &RgbaImage, w: usize, h: usize) -> Vec<u8> {
    let mut img = RgbaImage::from_pixel(w as u32, h as u32, image::Rgba([0, 0, 0, 255]));
    let fitted = if (src.width() as usize, src.height() as usize) == (w, h) { src.clone() } else { resize_contain(src, w as u32, h as u32) };
    paste(&mut img, &fitted, (w as i32 - fitted.width() as i32) / 2, (h as i32 - fitted.height() as i32) / 2, 0.0, 1.0);
    to_yuv(img.as_raw(), w, h, 0, 2)
}

/// Encajada entera en `w`x`h`, con buena calidad.
fn resize_contain(src: &RgbaImage, w: u32, h: u32) -> RgbaImage {
    let k = (w as f64 / src.width() as f64).min(h as f64 / src.height() as f64);
    let size = |v: u32, max: u32| ((v as f64 * k).round() as u32).clamp(1, max);
    image::imageops::resize(src, size(src.width(), w), size(src.height(), h), FilterType::Lanczos3)
}

/// Guarda en `dir` la imagen de pantalla de un programa, a 1920×1080.
/// Devuelve dónde y el tamaño original.
pub fn import_slate(src: &std::path::Path, dir: &std::path::Path, stamp: u64) -> Result<(std::path::PathBuf, u32, u32), String> {
    use image::ImageDecoder;
    const W: u32 = 1920;
    const H: u32 = 1080;
    if !src.is_file() {
        return Err("La imagen no existe".into());
    }
    let bad = |e: image::ImageError| format!("No se puede leer la imagen: {e}");
    let reader = image::ImageReader::open(src).and_then(|r| r.with_guessed_format()).map_err(|e| e.to_string())?;
    let ext = match reader.format() {
        Some(image::ImageFormat::Png) => "png",
        Some(image::ImageFormat::Jpeg) => "jpg",
        Some(image::ImageFormat::WebP) => "webp",
        _ => return Err("Formato de imagen no soportado (png, jpg o webp)".into()),
    };
    let mut dec = reader.into_decoder().map_err(bad)?;
    // Las fotos de móvil llegan tumbadas, con el giro apuntado aparte.
    let turn = dec.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = image::DynamicImage::from_decoder(dec).map_err(bad)?;
    img.apply_orientation(turn);
    let img = img.to_rgba8();
    let (w, h) = img.dimensions();
    if (w, h) == (W, H) && turn == image::metadata::Orientation::NoTransforms {
        let dest = dir.join(format!("{stamp}-pantalla.{ext}"));
        std::fs::copy(src, &dest).map_err(|e| format!("No se pudo copiar la imagen: {e}"))?;
        return Ok((dest, w, h));
    }
    let mut out = RgbaImage::from_pixel(W, H, image::Rgba([0, 0, 0, 255]));
    let fitted = resize_contain(&img, W, H);
    if fitted.dimensions() != (W, H) {
        let small = image::imageops::blur(&cover_fit(&img, 96, 54), 3.0);
        let big = image::imageops::resize(&small, W, H, FilterType::CatmullRom);
        for (d, p) in out.pixels_mut().zip(big.pixels()) {
            for k in 0..3 {
                d[k] = (p[k] as f32 * 0.4 * p[3] as f32 / 255.0) as u8;
            }
        }
    }
    paste(&mut out, &fitted, (W as i32 - fitted.width() as i32) / 2, (H as i32 - fitted.height() as i32) / 2, 0.0, 1.0);
    let dest = dir.join(format!("{stamp}-pantalla.png"));
    image::DynamicImage::ImageRgba8(out).to_rgb8().save_with_format(&dest, image::ImageFormat::Png).map_err(|e| format!("No se pudo guardar la imagen: {e}"))?;
    Ok((dest, w, h))
}

/// Rótulos sobre un vídeo: ficha abajo a la izquierda y logo arriba a la derecha.
fn draw_overlay(s: &Scene, w: usize, h: usize) -> Vec<Patch> {
    let (fw, fh) = (w as f32, h as f32);
    let mut out: Vec<Patch> = draw_song(&s.title, &s.artist, &s.cover, "bl", 0.58, w, h).into_iter().collect();
    if let Some(l) = load_image(&s.logo) {
        let l = contain(&l, fw * 0.16, fh * 0.11);
        let mut top = RgbaImage::new(w as u32, h as u32);
        paste(&mut top, &l, (fw * 0.965) as i32 - l.width() as i32, (fh * 0.035) as i32, 0.0, 0.92);
        out.extend(Patch::from_layer(&top));
    }
    out
}

/// Rótulo de una canción (carátula, título y artista) en la esquina `corner`,
/// con un ancho máximo de `wide` veces la pantalla.
fn draw_song(title: &str, artist: &str, cover: &str, corner: &str, wide: f32, w: usize, h: usize) -> Option<Patch> {
    let (fw, fh) = (w as f32, h as f32);
    let mut img = RgbaImage::new(w as u32, h as u32);
    let (px, py, gap, side) = (fh * 0.022, fh * 0.016, fh * 0.016, (fh * 0.09).round());
    let title = Text { text: title.trim(), size: fh * 0.034, bold: true, alpha: 1.0, spacing: 0.0 };
    let who = if artist.trim().is_empty() { "Artista desconocido" } else { artist.trim() };
    let artist = Text { text: who, size: fh * 0.021, bold: false, alpha: 0.85, spacing: 0.0 };
    let max = fw * wide - side - gap - px * 2.0;
    let (t1, t2) = (fit_text(&title, max), fit_text(&artist, max));
    let (title, artist) = (Text { text: &t1, ..title }, Text { text: &t2, ..artist });
    let bw = (px * 2.0 + side + gap + title.width().max(artist.width())).ceil();
    let bh = (py * 2.0 + side).ceil();
    let x0 = if corner.ends_with('l') { fw * 0.04 } else { fw * 0.96 - bw }.round();
    let y0 = if corner.starts_with('t') { fh * 0.065 } else { fh * (1.0 - 0.065) - bh }.round();
    let r = fh * 0.014;
    for y in 0..bh as i32 {
        for x in 0..bw as i32 {
            let k = rounded(x as f32 + 0.5, y as f32 + 0.5, bw, bh, r);
            let a = 0.30 + 0.45 * (y as f32 / bh);
            over(&mut img, x0 as i32 + x, y0 as i32 + y, [8, 10, 14], a * k);
        }
    }
    let art = load_image(cover)
        .map(|c| cover_fit(&c, side as u32, side as u32))
        .unwrap_or_else(|| RgbaImage::from_pixel(side as u32, side as u32, image::Rgba([0x1c, 0x20, 0x30, 255])));
    paste(&mut img, &art, (x0 + px) as i32, (y0 + py) as i32, fh * 0.009, 1.0);
    let tx = x0 + px + side + gap;
    let block = title.size * 1.15 + fh * 0.004 + artist.size * 1.25;
    let ty = y0 + (bh - block) / 2.0;
    title.draw(&mut img, tx, ty + title.size * 0.92);
    artist.draw(&mut img, tx, ty + title.size * 1.15 + fh * 0.004 + artist.size * 0.95);
    Patch::from_layer(&img)
}

// ------------------------------------------------------------ vídeo

/// FFmpeg que entrega fotogramas del tamaño y ritmo de la salida.
struct Decoder {
    child: Child,
    rx: Rx<Vec<u8>>,
    /// Segundo del archivo del primer fotograma
    start: f64,
    fps: f64,
    /// Fotogramas ya recogidos
    taken: u64,
    ended: bool,
    born: Instant,
}

impl Drop for Decoder {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

const TO_YUV709: &str = "setsar=1,format=yuv420p";

impl Decoder {
    fn spawn(input: Vec<String>, start: f64, w: usize, h: usize, fps: u32, live: bool) -> Option<Decoder> {
        let app = APP.get()?;
        let ffmpeg = crate::streaming::find_ffmpeg(app)?;
        Self::spawn_with(&ffmpeg, input, start, w, h, fps, live)
    }

    fn spawn_with(ffmpeg: &std::path::Path, input: Vec<String>, start: f64, w: usize, h: usize, fps: u32, live: bool) -> Option<Decoder> {
        let mut cmd = Command::new(ffmpeg);
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
        cmd.args(input);
        cmd.args(["-map", "0:v:0", "-an", "-sn", "-dn", "-vf"]);
        cmd.arg(format!(
            "fps={fps},scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:out_color_matrix=bt709:out_range=tv,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,{TO_YUV709}"
        ));
        cmd.args(["-f", "rawvideo", "pipe:1"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        crate::streaming::configure_no_window(&mut cmd);
        let mut child = cmd.spawn().ok()?;
        let mut out = child.stdout.take()?;
        let (tx, rx) = sync_channel::<Vec<u8>>(if live { 2 } else { 8 });
        thread::Builder::new()
            .name("oc-video".into())
            .spawn(move || loop {
                let mut f = vec![0u8; frame_len(w, h)];
                if out.read_exact(&mut f).is_err() || tx.send(f).is_err() {
                    return;
                }
            })
            .ok()?;
        Some(Decoder { child, rx, start, fps: fps as f64, taken: 0, ended: false, born: Instant::now() })
    }

    fn file(path: &str, at: f64, w: usize, h: usize, fps: u32, hw: bool) -> Option<Decoder> {
        Self::spawn(file_args(path, at, hw), at, w, h, fps, false)
    }

    /// Fotograma que toca en el segundo `pos` (None = aún el de antes).
    fn frame_at(&mut self, pos: f64) -> Option<Vec<u8>> {
        let want = ((pos - self.start) * self.fps).floor() as i64;
        let mut last = None;
        while (self.taken as i64) <= want {
            match self.rx.try_recv() {
                Ok(f) => {
                    self.taken += 1;
                    last = Some(f);
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.ended = true;
                    break;
                }
            }
        }
        last
    }

    /// Lo último que haya llegado (cámaras).
    fn newest(&mut self) -> Option<Vec<u8>> {
        let mut last = None;
        loop {
            match self.rx.try_recv() {
                Ok(f) => {
                    self.taken += 1;
                    last = Some(f);
                }
                Err(TryRecvError::Empty) => return last,
                Err(TryRecvError::Disconnected) => {
                    self.ended = true;
                    return last;
                }
            }
        }
    }

    /// Segundos que la imagen va por detrás (+) o por delante (-) del sonido.
    fn drift(&self, pos: f64) -> f64 {
        pos - (self.start + self.taken as f64 / self.fps)
    }
}

/// Cartela en vídeo: el mismo archivo, sin fin y sin salto.
fn loop_args(path: &str, hw: bool) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    if hw {
        a.extend(["-hwaccel".into(), "auto".into()]);
    }
    a.extend(["-stream_loop".into(), "-1".into(), "-i".into(), path.to_string()]);
    a
}

fn file_args(path: &str, at: f64, hw: bool) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    if hw {
        a.extend(["-hwaccel".into(), "auto".into()]);
    }
    a.extend(["-ss".into(), format!("{:.3}", at.max(0.0)), "-i".into(), path.to_string()]);
    a
}

// ------------------------------------------------------------ montaje

struct Renderer {
    /// Imagen, su número y si es de una cámara
    latest: Mutex<(Frame, u64, bool)>,
    used: Mutex<Instant>,
    fps: AtomicU32,
}

type Key = (Kind, usize, usize);

fn renderers() -> &'static Mutex<HashMap<Key, Arc<Renderer>>> {
    static R: OnceLock<Mutex<HashMap<Key, Arc<Renderer>>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

fn renderer(kind: Kind, w: usize, h: usize, fps: u32) -> Arc<Renderer> {
    let mut map = renderers().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(r) = map.get(&(kind, w, h)) {
        r.fps.fetch_max(fps, Ordering::SeqCst);
        *r.used.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        return r.clone();
    }
    let r = Arc::new(Renderer { latest: Mutex::new((Arc::new(black(w, h)), 0, false)), used: Mutex::new(Instant::now()), fps: AtomicU32::new(fps) });
    map.insert((kind, w, h), r.clone());
    let me = r.clone();
    let _ = thread::Builder::new().name("oc-realizador".into()).spawn(move || run(kind, w, h, me));
    r
}

/// Estado del montaje de una salida.
#[derive(Default)]
struct Work {
    card_key: String,
    overlay_key: String,
    overlay: Vec<Patch>,
    dec: Option<Decoder>,
    dec_file: String,
    /// Falló con la gráfica: se descodifica con el procesador
    soft: bool,
    dead_file: String,
    /// Imagen de programa que no se pudo leer
    bad_slate: String,
    /// Último fotograma del programa sin el rótulo de la canción, y ese rótulo
    base: Option<Frame>,
    song_key: String,
    song: Option<Patch>,
    /// Cuándo salió el primer fotograma de la cartela en vídeo
    slate_at: Option<Instant>,
    /// Último fotograma limpio del vídeo (los rótulos van aparte)
    clean: Option<Vec<u8>>,
    cam: Option<Decoder>,
    cam_at: Option<Instant>,
    cam_try: Option<Instant>,
    ndi_seq: u64,
    fps: u32,
    /// Lo último montado viene de una cámara (llega tarde ella sola)
    en_camara: bool,
}

impl Work {
    fn step(&mut self, s: &Scene, kind: Kind, w: usize, h: usize, fps: u32) -> Option<Frame> {
        if self.fps != fps {
            self.fps = fps;
            self.dec = None;
            self.dec_file.clear();
            self.cam = None;
        }
        // Prioridad: cámara, vídeo musical, imagen del programa, canción.
        let standby = s.capture.as_ref().filter(|c| c.standby);
        if let Some(name) = standby.and_then(|c| c.ndi.as_deref()).filter(|n| !n.is_empty()) {
            // Se sigue recibiendo para que al abrir Habla salga al instante.
            crate::ndi::keep(name);
        }
        if let Some(c) = s.capture.as_ref().filter(|c| !c.standby) {
            if let Some(name) = c.ndi.as_deref().filter(|n| !n.is_empty()) {
                self.cam = None;
                if let Some(r) = crate::ndi::fitted(name, w, h, &mut self.ndi_seq) {
                    self.forget();
                    self.en_camara = true;
                    return r.map(|px| Arc::new(to_yuv(&px, w, h, 2, 0)));
                }
            } else if let Some(r) = self.camera(w, h, fps) {
                self.forget();
                self.en_camara = true;
                return r;
            }
            if !s.is_video || s.capture_fallback.as_deref() == Some("none") {
                if let Some(f) = self.slate(s, w, h, fps) {
                    return self.con_cancion(f, s, w, h);
                }
            }
            if s.capture_fallback.as_deref() == Some("none") {
                self.forget();
                self.card_key = "negro".into();
                return Some(Arc::new(black(w, h)));
            }
        } else {
            self.cam = None;
            self.cam_at = None;
            if !s.is_video {
                if let Some(f) = self.slate(s, w, h, fps) {
                    return self.con_cancion(f, s, w, h);
                }
            }
        }
        if s.is_video && self.dead_file != s.file {
            return self.video(s, kind, w, h, fps);
        }
        self.dec = None;
        self.dec_file.clear();
        let key = format!("{}|{}|{}|{}|{}|{}", s.audio_mode, s.title, s.artist, s.cover, s.logo, s.station_name);
        if key != self.card_key {
            self.card_key = key;
            let f = Arc::new(draw_card(s, kind, w, h));
            return self.con_cancion(Some(f), s, w, h);
        }
        self.con_cancion(None, s, w, h)
    }

    /// Pone el rótulo de la canción sobre la imagen del programa. `fresh`: la
    /// imagen, si ha cambiado; si solo cambia la canción, se usa la última.
    fn con_cancion(&mut self, fresh: Option<Frame>, s: &Scene, w: usize, h: usize) -> Option<Frame> {
        let key = s.song.as_ref().map(|c| format!("{}|{}|{}|{}", c.title, c.artist, c.cover, c.corner)).unwrap_or_default();
        let igual = key == self.song_key;
        if !igual {
            self.song = s.song.as_ref().and_then(|c| draw_song(&c.title, &c.artist, &c.cover, &c.corner, 0.4, w, h));
            self.song_key = key;
        }
        if fresh.is_none() && igual {
            return None;
        }
        if fresh.is_some() {
            self.base = fresh;
        }
        let base = self.base.as_ref()?;
        let Some(p) = &self.song else { return Some(base.clone()) };
        let mut f = (**base).clone();
        p.blend(&mut f, w, h);
        Some(Arc::new(f))
    }

    /// Imagen del programa. None = no tiene o no se puede leer (sigue el
    /// respaldo de siempre); Some(None) = ya está puesta.
    #[allow(clippy::option_option)]
    fn slate(&mut self, s: &Scene, w: usize, h: usize, fps: u32) -> Option<Option<Frame>> {
        if s.program_image.is_empty() || self.bad_slate == s.program_image {
            return None;
        }
        if is_video(&s.program_image) {
            return self.slate_video(&s.program_image, |hw| Decoder::spawn(loop_args(&s.program_image, hw), 0.0, w, h, fps, false));
        }
        let key = format!("imagen|{}", s.program_image);
        if key == self.card_key {
            return Some(None);
        }
        let Some(img) = load_image(&s.program_image) else {
            self.bad_slate = s.program_image.clone();
            return None;
        };
        self.forget();
        self.card_key = key;
        Some(Some(Arc::new(draw_slate(&img, w, h))))
    }

    /// Cartela en vídeo: en bucle y con su propio reloj, sin seguir a la canción
    /// (no vuelve a empezar en cada cambio de pista).
    #[allow(clippy::option_option)]
    fn slate_video(&mut self, file: &str, open: impl Fn(bool) -> Option<Decoder>) -> Option<Option<Frame>> {
        let key = format!("bucle|{file}");
        if self.dec_file != key {
            self.forget();
            self.dec_file = key;
            self.soft = false;
            self.slate_at = None;
            self.dec = open(true);
        }
        let pos = self.slate_at.map(|t| t.elapsed().as_secs_f64()).unwrap_or(0.0);
        let Some(d) = &mut self.dec else {
            self.bad_slate = file.to_string();
            self.forget();
            return None;
        };
        let frame = d.frame_at(pos);
        if d.taken > 0 && (self.slate_at.is_none() || d.drift(pos) > 1.0) {
            // Empieza a contar con el primer fotograma; si el equipo no llega,
            // sigue desde donde va en vez de correr para alcanzarse.
            let gone = Duration::from_secs_f64(d.taken.saturating_sub(1) as f64 / d.fps);
            self.slate_at = Instant::now().checked_sub(gone);
        }
        if d.ended {
            if d.taken == 0 {
                if self.soft {
                    self.bad_slate = file.to_string();
                    self.forget();
                    return None;
                }
                self.soft = true;
            }
            self.slate_at = None;
            self.dec = open(!self.soft);
        }
        Some(frame.map(Arc::new))
    }

    /// Al volver a la carátula o al vídeo hay que ponerlos otra vez.
    fn forget(&mut self) {
        self.card_key.clear();
        self.base = None;
        self.dec = None;
        self.dec_file.clear();
    }

    fn video(&mut self, s: &Scene, kind: Kind, w: usize, h: usize, fps: u32) -> Option<Frame> {
        self.base = None;
        self.card_key.clear();
        if self.dec_file != s.file {
            self.dec_file = s.file.clone();
            self.soft = false;
            self.clean = Some(black(w, h));
            self.dec = Decoder::file(&s.file, s.pos, w, h, fps, true);
        }
        let mut fresh = false;
        let mut again = false;
        if let Some(d) = &mut self.dec {
            if let Some(f) = d.frame_at(s.pos) {
                self.clean = Some(f);
                fresh = true;
            }
            let drift = d.drift(s.pos);
            if d.ended && d.taken == 0 {
                // No ha salido nada: sin la gráfica; y si tampoco, la carátula.
                if self.soft {
                    self.dead_file = s.file.clone();
                    self.dec = None;
                    return None;
                }
                self.soft = true;
                again = true;
            } else if drift < -0.5 || (drift > 1.0 && !d.ended && d.born.elapsed() > Duration::from_secs(3)) {
                // Han movido la canción, o el equipo no llegaba a tiempo.
                again = true;
            }
        }
        if again {
            // Un pelín por delante: lo que tarda en salir el primer fotograma.
            let lead = if s.playing { 0.25 } else { 0.0 };
            self.dec = Decoder::file(&s.file, s.pos + lead, w, h, fps, !self.soft);
        }
        // Rótulos (solo en la pantalla de emisión, como en la ventana).
        let key = if kind == Kind::Program { format!("{}|{}|{}|{}", s.title, s.artist, s.cover, s.logo) } else { String::new() };
        if key != self.overlay_key {
            self.overlay = if key.is_empty() { Vec::new() } else { draw_overlay(s, w, h) };
            self.overlay_key = key;
            fresh = true;
        }
        if !fresh {
            return None;
        }
        let mut f = self.clean.clone()?;
        for p in &self.overlay {
            p.blend(&mut f, w, h);
        }
        Some(Arc::new(f))
    }

    /// Cámara de este equipo: la abre la ventana de emisión, de ahí se toma.
    /// None = no hay imagen (al respaldo); Some(None) = sin novedad.
    #[allow(clippy::option_option)]
    fn camera(&mut self, w: usize, h: usize, fps: u32) -> Option<Option<Frame>> {
        let args = WINDOW_ARGS.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if args.is_empty() {
            return None;
        }
        if self.cam.as_ref().map(|c| c.ended).unwrap_or(true) && self.cam_try.map(|t| t.elapsed() > Duration::from_secs(3)).unwrap_or(true) {
            self.cam_try = Some(Instant::now());
            self.cam = Decoder::spawn(args, 0.0, w, h, fps, true);
        }
        let f = self.cam.as_mut().and_then(|c| c.newest());
        if f.is_some() {
            self.cam_at = Some(Instant::now());
        }
        if self.cam_at.map(|t| t.elapsed() < Duration::from_secs(3)).unwrap_or(false) {
            Some(f.map(Arc::new))
        } else {
            None
        }
    }
}

fn run(kind: Kind, w: usize, h: usize, r: Arc<Renderer>) {
    let mut work = Work::default();
    let mut next = Instant::now();
    loop {
        if r.used.lock().map(|u| u.elapsed() > Duration::from_secs(10)).unwrap_or(true) {
            let mut map = renderers().lock().unwrap_or_else(|e| e.into_inner());
            if r.used.lock().map(|u| u.elapsed() > Duration::from_secs(10)).unwrap_or(true) {
                map.remove(&(kind, w, h));
                return;
            }
        }
        let fps = r.fps.load(Ordering::SeqCst).clamp(1, 60);
        if let Some(s) = current(kind) {
            work.en_camara = false;
            let f = work.step(&s, kind, w, h, fps);
            if let Some(f) = f {
                let mut l = r.latest.lock().unwrap_or_else(|e| e.into_inner());
                l.2 = work.en_camara;
                l.0 = f;
                l.1 += 1;
            }
        }
        let tick = Duration::from_secs_f64(1.0 / fps as f64);
        next += tick;
        let now = Instant::now();
        if next > now {
            thread::sleep(next - now);
        } else if now - next > tick * 5 {
            next = now;
        }
    }
}

// ------------------------------------------------------------ hacia FFmpeg

/// Marca que se cambia por el número de sonido de cada FFmpeg al arrancarlo.
pub const SPAWN: &str = "ARRANQUE";

/// Sonido entregado a un FFmpeg, en bytes PCM (48 kHz estéreo de 16 bits).
pub type Fed = Arc<AtomicU64>;

static FEDS: Mutex<Vec<(u64, std::sync::Weak<AtomicU64>)>> = Mutex::new(Vec::new());

/// La imagen de este FFmpeg irá al compás de su sonido (no del reloj): ni la
/// deriva de la tarjeta ni un corte de audio los separan.
/// `video`: emisión de vídeo, con la mezcla retrasada por la webcam (src/avsync.rs):
/// lo que no es una cámara se retrasa igual para que siga encajando.
pub fn follow_audio(args: &mut [String], video: bool) -> Fed {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let fed: Fed = Arc::default();
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    let mut used = false;
    for a in args.iter_mut().filter(|a| a.contains("/scene?")) {
        *a = a.replace(SPAWN, &format!("{id}{}", if video { "&av=1" } else { "" }));
        used = true;
    }
    if used {
        let mut l = FEDS.lock().unwrap_or_else(|e| e.into_inner());
        l.retain(|(_, w)| w.strong_count() > 0);
        l.push((id, Arc::downgrade(&fed)));
    }
    fed
}

/// Retrasa las imágenes que no son de cámara lo mismo que la mezcla.
#[derive(Default)]
struct Cola {
    f: std::collections::VecDeque<(Frame, bool)>,
}
impl Cola {
    fn pasa(&mut self, f: Frame, camara: bool, n: usize) -> Frame {
        self.f.push_back((f.clone(), camara));
        while self.f.len() > n + 1 {
            self.f.pop_front();
        }
        if camara {
            return f;
        }
        // De la cámara a otra cosa: el tramo que falta lo llena la cámara (su sonido aún está saliendo)
        self.f.front().map(|x| x.0.clone()).unwrap_or(f)
    }
}

/// Entrada de FFmpeg con la imagen montada, del tamaño y ritmo de la salida.
pub fn ffmpeg_input(now_playing: bool, w: u32, h: u32, fps: u32) -> Result<Vec<String>, String> {
    let kind = if now_playing { Kind::NowPlaying } else { Kind::Program };
    let (w, h, fps) = (w.clamp(16, 7680) & !1, h.clamp(16, 4320) & !1, fps.clamp(1, 60));
    let base = crate::ndi::server_url()?;
    Ok([
        "-thread_queue_size", "16", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-color_range", "tv", "-colorspace", "bt709",
        "-color_primaries", "bt709", "-color_trc", "bt709", "-video_size",
    ]
    .into_iter()
    .map(String::from)
    .chain([format!("{w}x{h}"), "-framerate".into(), fps.to_string(), "-i".into(), format!("{base}/scene?k={}&w={w}&h={h}&fps={fps}&fed={SPAWN}", kind.name())])
    .collect())
}

/// /scene?k=…&w=…&h=…&fps=…&fed=… : fotogramas yuv420p, sin fin. Con `fed`
/// van al compás del sonido de ese FFmpeg; si no, a ritmo fijo.
pub fn serve(req: tiny_http::Request, program: bool, w: usize, h: usize, fps: u32, fed: Option<u64>, av: bool) {
    let fed = fed.and_then(|id| FEDS.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|f| f.0 == id).map(|f| f.1.clone()));
    let r = renderer(if program { Kind::Program } else { Kind::NowPlaying }, w, h, fps);
    let mut out = req.into_writer();
    let head = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
    if out.write_all(head.as_bytes()).and_then(|_| out.flush()).is_err() {
        return;
    }
    let fps = fps.max(1) as f64;
    let begin = Instant::now();
    let mut sent = 0u64;
    let mut cola = Cola::default();
    loop {
        *r.used.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        let due = match &fed {
            Some(f) => match f.upgrade() {
                Some(f) => f.load(Ordering::SeqCst) as f64 / 192_000.0 * fps,
                None => return, // ese FFmpeg ya no está
            },
            None => begin.elapsed().as_secs_f64() * fps,
        };
        let ahead = sent as f64 - due;
        if ahead > 0.0 {
            thread::sleep(Duration::from_secs_f64((ahead / fps).clamp(0.002, 0.1)));
            continue;
        }
        let (f, camara) = {
            let l = r.latest.lock().unwrap_or_else(|e| e.into_inner());
            (l.0.clone(), l.2)
        };
        let f = if av { cola.pasa(f, camara, (crate::avsync::retardo_ms() / 1000.0 * fps).round() as usize) } else { f };
        if out.write_all(&f).and_then(|_| out.flush()).is_err() {
            return;
        }
        sent += 1;
    }
}

/// La imagen que se emite, fotograma a fotograma, para medir su retraso.
pub struct Mirilla {
    r: Arc<Renderer>,
    w: usize,
    h: usize,
    visto: u64,
    sale: (usize, usize),
}

impl Mirilla {
    /// La misma que ya sale a las emisiones; si no la monta OmniCaster, una pequeña aparte.
    pub fn abre() -> Mirilla {
        let hay = renderers().lock().unwrap_or_else(|e| e.into_inner()).iter().find(|((k, _, _), _)| *k == Kind::Program).map(|((_, w, h), r)| (*w, *h, r.clone()));
        let (w, h, r) = hay.unwrap_or_else(|| (320, 180, renderer(Kind::Program, 320, 180, 30)));
        let visto = r.latest.lock().unwrap_or_else(|e| e.into_inner()).1;
        Mirilla { r, w, h, visto, sale: (Self::W, Self::H) }
    }
    /// La imagen que pide una entrada de `ffmpeg_input`, reducida a `sale`.
    pub fn de(arg: &str, sale: (usize, usize)) -> Option<Mirilla> {
        let q = arg.split_once("/scene?")?.1;
        let v = |k: &str| q.split('&').find_map(|p| p.strip_prefix(k)?.strip_prefix('='));
        let n = |k: &str| v(k).and_then(|x| x.parse::<usize>().ok()).filter(|x| *x > 0);
        let kind = if v("k")? == Kind::Program.name() { Kind::Program } else { Kind::NowPlaying };
        let (w, h, fps) = (n("w")?, n("h")?, n("fps")? as u32);
        Some(Mirilla { r: renderer(kind, w, h, fps), w, h, visto: u64::MAX, sale })
    }
    /// La próxima vez se da la imagen aunque sea la misma.
    pub fn repite(&mut self) {
        self.visto = u64::MAX;
    }
    /// Fotograma nuevo (reducido, RGB) y si es de la cámara.
    pub fn nuevo(&mut self) -> Option<(Vec<u8>, bool)> {
        *self.r.used.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        let (f, camara) = {
            let l = self.r.latest.lock().unwrap_or_else(|e| e.into_inner());
            if l.1 == self.visto {
                return None;
            }
            self.visto = l.1;
            (l.0.clone(), l.2)
        };
        Some((reduce(&f, self.w, self.h, self.sale.0, self.sale.1), camara))
    }
    pub const W: usize = 240;
    pub const H: usize = 134;
}

/// yuv420p → RGB más pequeño (media de la luz de cada bloque: los rótulos no se rompen).
fn reduce(f: &[u8], w: usize, h: usize, tw: usize, th: usize) -> Vec<u8> {
    let mut rgb = Vec::with_capacity(tw * th * 3);
    let (pw, ph) = ((w / tw).max(1), (h / th).max(1));
    for ty in 0..th {
        let y = ty * h / th;
        for tx in 0..tw {
            let x = tx * w / tw;
            let c = (y / 2).min(h / 2 - 1) * (w / 2) + (x / 2).min(w / 2 - 1);
            let mut suma = 0u32;
            for yy in y..y + ph {
                suma += f[yy * w + x..yy * w + x + pw].iter().map(|v| *v as u32).sum::<u32>();
            }
            let l = 1.164 * (suma as f32 / (pw * ph) as f32 - 16.0);
            let (u, v) = (f[w * h + c] as f32 - 128.0, f[w * h * 5 / 4 + c] as f32 - 128.0);
            rgb.extend([(l + 1.793 * v) as u8, (l - 0.213 * u - 0.533 * v) as u8, (l + 2.112 * u) as u8]);
        }
    }
    rgb
}

/// Última imagen de «Lo que suena» en JPEG (monitor del móvil).
pub fn snapshot_np() -> Option<Vec<u8>> {
    let map = renderers().lock().unwrap_or_else(|e| e.into_inner());
    let ((_, w, h), r) = map.iter().find(|((k, _, _), _)| *k == Kind::NowPlaying).or_else(|| map.iter().next())?;
    let (w, h, f) = (*w, *h, r.latest.lock().unwrap_or_else(|e| e.into_inner()).0.clone());
    drop(map);
    let mut rgb = Vec::with_capacity(w * h * 3);
    for y in 0..h {
        for x in 0..w {
            let c = y / 2 * (w / 2) + x / 2;
            let l = 1.164 * (f[y * w + x] as f32 - 16.0);
            let (u, v) = (f[w * h + c] as f32 - 128.0, f[w * h * 5 / 4 + c] as f32 - 128.0);
            rgb.extend([(l + 1.793 * v) as u8, (l - 0.213 * u - 0.533 * v) as u8, (l + 2.112 * u) as u8]);
        }
    }
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 80).encode(&rgb, w as u16, h as u16, jpeg_encoder::ColorType::Rgb).ok()?;
    Some(jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene() -> Scene {
        Scene { title: "Canción de prueba con un título muy largo que no cabe".into(), artist: "Señor Ñandú".into(), audio_mode: "cover".into(), station_name: "ngradio".into(), ..Default::default() }
    }

    #[test]
    fn reduce_conserva_el_color() {
        let px: Vec<u8> = (0..64 * 36).flat_map(|i| if i % 64 < 32 { [220u8, 30, 30, 255] } else { [30, 30, 220, 255] }).collect();
        let r = reduce(&to_yuv(&px, 64, 36, 0, 2), 64, 36, 24, 13);
        assert_eq!(r.len(), 24 * 13 * 3);
        assert!(r[0] > 200 && r[2] < 60 && r[23 * 3] < 60 && r[23 * 3 + 2] > 200, "{:?} {:?}", &r[..3], &r[69..72]);
        // Al mismo tamaño o a uno mayor tampoco se sale
        let y = to_yuv(&px, 64, 36, 0, 2);
        assert_eq!((reduce(&y, 64, 36, 64, 36).len(), reduce(&y, 64, 36, 100, 50).len()), (64 * 36 * 3, 15_000));
        assert!(Mirilla::de("http://127.0.0.1:1/scene?k=program&w=64&h=36&fps=25&fed=SPAWN", (32, 18)).unwrap().nuevo().is_some_and(|f| f.0.len() == 32 * 18 * 3));
        assert!(Mirilla::de("rtmp://x", (32, 18)).is_none());
    }

    #[test]
    fn colores() {
        let px: Vec<u8> = [255u8, 255, 255, 255].repeat(4);
        let y = to_yuv(&px, 2, 2, 0, 2);
        assert!(y[0] >= 234 && y[0] <= 236, "{}", y[0]);
        assert!((y[4] as i32 - 128).abs() <= 1 && (y[5] as i32 - 128).abs() <= 1);
        let red = to_yuv(&[255u8, 0, 0, 255].repeat(4), 2, 2, 0, 2);
        assert!((red[0] as i32 - 63).abs() <= 2 && red[5] >= 238, "{red:?}");
        // En BGRA, el mismo rojo.
        assert_eq!(red, to_yuv(&[0u8, 0, 255, 255].repeat(4), 2, 2, 2, 0));
    }

    #[test]
    fn la_imagen_que_no_es_camara_espera_a_la_mezcla() {
        let f = |v: u8| Arc::new(vec![v]);
        let mut c = Cola::default();
        let mut pasa = |v, cam, n| c.pasa(f(v), cam, n)[0];
        assert_eq!([pasa(1, false, 0), pasa(2, false, 0)], [1, 2]);
        // Dos imágenes de retardo
        assert_eq!([pasa(3, false, 2), pasa(4, false, 2), pasa(5, false, 2), pasa(6, false, 2)], [2, 2, 3, 4]);
        // La cámara sale al momento; al volver, primero lo que quedaba de ella
        assert_eq!([pasa(7, true, 2), pasa(8, true, 2), pasa(9, false, 2), pasa(10, false, 2), pasa(11, false, 2)], [7, 8, 7, 8, 9]);
        assert_eq!(pasa(12, false, 0), 12);
    }

    #[test]
    fn textos() {
        let t = Text { text: "Año nuevo", size: 40.0, bold: true, alpha: 1.0, spacing: 0.0 };
        assert!(t.width() > 150.0 && t.width() < 260.0, "{}", t.width());
        assert!(fit_text(&t, 100.0).ends_with('…'));
        assert_eq!(wrap2(&t, 130.0).len(), 2);
    }

    #[test]
    fn rotulos_y_ficha() {
        let s = scene();
        let card = draw_card(&s, Kind::Program, 640, 360);
        assert_eq!(card.len(), frame_len(640, 360));
        assert!(card[..640 * 360].iter().any(|v| *v > 200));
        let mut f = black(640, 360);
        for p in draw_overlay(&s, 640, 360) {
            assert!(p.x + p.w <= 640 && p.y + p.h <= 360);
            p.blend(&mut f, 640, 360);
        }
        assert!(f[..640 * 360].iter().any(|v| *v > 200));
        // Arriba del todo no se toca nada.
        assert!(f[..640 * 100].iter().all(|v| *v == 16));
    }

    #[test]
    fn imagen_del_programa() {
        let dir = std::env::temp_dir().join(format!("oc-img-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // Cuadrada y pequeña: se guarda a 1080p, entera y centrada.
        let src = dir.join("a.png");
        RgbaImage::from_pixel(400, 400, image::Rgba([255, 255, 255, 255])).save(&src).unwrap();
        let (p, w, h) = import_slate(&src, &dir, 1).unwrap();
        assert_eq!((w, h), (400, 400));
        let saved = load_image(&p.display().to_string()).unwrap();
        assert_eq!(saved.dimensions(), (1920, 1080));
        assert_eq!(saved.get_pixel(960, 5)[0], 255);
        assert!(saved.get_pixel(20, 540)[0] < 120);
        // La que ya es 1080p no se toca.
        let hd = dir.join("b.png");
        RgbaImage::from_pixel(1920, 1080, image::Rgba([255, 255, 255, 255])).save(&hd).unwrap();
        let (q, ..) = import_slate(&hd, &dir, 2).unwrap();
        assert_eq!(std::fs::read(&hd).unwrap(), std::fs::read(&q).unwrap());

        let mut s = scene();
        s.program_image = q.display().to_string();
        let white = |f: &Frame| f[..64 * 36].iter().all(|v| *v >= 234);
        let mut wk = Work::default();
        // Audio: la imagen en lugar de la canción, y no se repite el trabajo.
        assert!(white(&wk.step(&s, Kind::Program, 64, 36, 25).unwrap()));
        assert!(wk.step(&s, Kind::Program, 64, 36, 25).is_none());
        // La canción, en su rincón: aparece, cambia y se quita sin rehacer la imagen.
        let mut wk = Work::default();
        assert!(wk.step(&s, Kind::Program, 640, 360, 25).unwrap()[..640 * 360].iter().all(|v| *v >= 234));
        let oscuro = |f: &Frame, x0: usize, y0: usize| (y0..y0 + 180).any(|y| f[y * 640 + x0..y * 640 + x0 + 320].iter().any(|v| *v < 150));
        for (corner, x, y) in [("br", 320, 180), ("bl", 0, 180), ("tr", 320, 0), ("tl", 0, 0)] {
            s.song = Some(Song { title: "Una canción".into(), artist: "Grupo".into(), corner: corner.into(), ..Default::default() });
            let f = wk.step(&s, Kind::Program, 640, 360, 25).unwrap();
            for (qx, qy) in [(0, 0), (320, 0), (0, 180), (320, 180)] {
                assert_eq!(oscuro(&f, qx, qy), (qx, qy) == (x, y), "{corner} {qx} {qy}");
            }
            assert!(wk.step(&s, Kind::Program, 640, 360, 25).is_none());
        }
        s.song = None;
        assert!(wk.step(&s, Kind::Program, 640, 360, 25).unwrap()[..640 * 360].iter().all(|v| *v >= 234));
        // Cámara sin señal con respaldo «negro»: también la imagen.
        s.capture = Some(Capture { source: "cam".into(), ..Default::default() });
        s.capture_fallback = Some("none".into());
        assert!(white(&Work::default().step(&s, Kind::Program, 64, 36, 25).unwrap()));
        // Sin imagen (o si el archivo ya no está): lo de siempre.
        s.program_image = dir.join("no.png").display().to_string();
        assert!(Work::default().step(&s, Kind::Program, 64, 36, 25).unwrap()[0] == 16);
        s.capture = None;
        assert!(!white(&Work::default().step(&s, Kind::Program, 64, 36, 25).unwrap()));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Cartela en vídeo: da la vuelta sola, va a su ritmo y, si no se abre, lo de siempre.
    #[test]
    fn cartela_en_video() {
        let ff = std::path::Path::new("ffmpeg");
        if !Command::new(ff).arg("-version").output().map(|o| o.status.success()).unwrap_or(false) {
            return;
        }
        let p = std::env::temp_dir().join(format!("oc-bucle-{}.mp4", std::process::id()));
        // Un segundo: la luma sube 100 y vuelve a empezar.
        assert!(Command::new(ff)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "nullsrc=s=64x36:r=25:d=1,geq=lum='40+100*T':cb=128:cr=128", "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p"])
            .arg(&p)
            .status()
            .unwrap()
            .success());
        let file = p.display().to_string();
        let open = |_hw: bool| Decoder::spawn_with(ff, loop_args(&file, false), 0.0, 64, 36, 25, false);
        let mut wk = Work::default();
        let (mut seen, t0) = (Vec::new(), Instant::now());
        while seen.len() < 70 && t0.elapsed() < Duration::from_secs(8) {
            if let Some(f) = wk.slate_video(&file, open).expect("cartela") {
                seen.push((wk.slate_at.unwrap().elapsed().as_secs_f64(), f[64 * 18 + 30] as f64));
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(seen.len(), 70);
        for (at, y) in &seen {
            assert!((y - (40.0 + 100.0 * at.fract())).abs() < 9.0 || at.fract() > 0.93 || at.fract() < 0.05, "{at}: {y}");
        }
        assert!(seen.windows(2).filter(|w| w[1].1 < w[0].1 - 50.0).count() >= 2, "no ha dado la vuelta");
        // Un archivo que no es vídeo: se deja de intentar.
        let bad = |_hw: bool| Decoder::spawn_with(ff, loop_args("/no/existe.mp4", false), 0.0, 64, 36, 25, false);
        let mut wk = Work::default();
        let t0 = Instant::now();
        while wk.slate_video("/no/existe.mp4", bad).is_some() {
            assert!(t0.elapsed() < Duration::from_secs(5));
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(wk.bad_slate, "/no/existe.mp4");
        let _ = std::fs::remove_file(p);
    }

    /// Vídeo real: sale el fotograma del segundo pedido.
    #[test]
    fn video_sincronizado() {
        let Ok(o) = Command::new("ffmpeg").arg("-version").output() else { return };
        if !o.status.success() {
            return;
        }
        let p = std::env::temp_dir().join(format!("oc-vr-{}.mp4", std::process::id()));
        // El gris sube con el tiempo: luma = 16 + 20·t
        let ok = Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "nullsrc=s=64x36:r=25:d=8,geq=lum='16+20*T':cb=128:cr=128", "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p"])
            .arg(&p)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !ok {
            return;
        }
        let t0 = 3.0;
        let mut d = Decoder::spawn_with(std::path::Path::new("ffmpeg"), file_args(&p.display().to_string(), t0, false), t0, 64, 36, 25, false).unwrap();
        thread::sleep(Duration::from_millis(1200));
        let f = d.frame_at(t0).unwrap();
        assert!((f[64 * 18 + 30] as f64 - (16.0 + 20.0 * t0)).abs() < 3.0, "{}", f[64 * 18 + 30]);
        for k in 1..=25 {
            thread::sleep(Duration::from_millis(20));
            let pos = t0 + k as f64 * 0.04;
            if let Some(f) = d.frame_at(pos + 0.001) {
                assert!((f[64 * 18 + 30] as f64 - (16.0 + 20.0 * pos)).abs() < 3.0, "{pos}: {}", f[64 * 18 + 30]);
            }
        }
        assert!(d.drift(t0 + 1.0).abs() < 0.1);
        let _ = std::fs::remove_file(p);
    }
}
