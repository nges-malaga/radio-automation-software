//! Miniatura de supervisión de las salidas de vídeo monitorizadas.
//!
//! Por cada salida marcada como monitorizada corre un FFmpeg liviano que lee
//! la misma fuente que se emite, la reduce y deja el JPEG en memoria. Ajustes
//! y el móvil piden la última imagen cada segundo; el panel principal la ve
//! seguida en http://127.0.0.1:<puerto>/s/<salida>.mjpg, al ritmo elegido en
//! Ajustes › Vídeo (`return_fps`).
//!
//! Si FFmpeg se corta (se cae la fuente) se relanza solo, como un watchdog, y
//! al parar la emisión se detiene todo.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

/// Ritmo del retorno: 1, 12 o 25 (fluido: los fps de la emisión, 30 como mucho).
static RETURN_FPS: AtomicU32 = AtomicU32::new(25);

pub fn set_return_fps(fps: u32) {
    RETURN_FPS.store(fps, Ordering::Relaxed);
}

/// Argumentos de salida del FFmpeg del retorno.
fn out_args(fps: u32) -> Vec<String> {
    let v: Vec<&str> = match fps {
        0 | 1 => vec!["-map", "0:v", "-vf", "fps=1,scale=320:-2", "-q:v", "4"],
        2..=15 => vec!["-map", "0:v", "-vf", "fps=12,scale=640:-2:flags=bilinear", "-q:v", "5"],
        // Sin cambiar el ritmo de la fuente: pasar 25 a 24 daría un tirón por segundo.
        _ => vec!["-map", "0:v", "-vf", "scale=640:-2:flags=bilinear", "-fpsmax", "30", "-q:v", "5"],
    };
    v.into_iter().map(String::from).collect()
}

/// Tamaño de la imagen del retorno a ese ritmo.
fn size(fps: u32) -> (usize, usize) {
    if fps <= 1 { (320, 180) } else { (640, 360) }
}

/// La captura de la ventana, ya reducida por la tarjeta gráfica y solo a los
/// fps que se van a ver: al procesador le llegan 9 veces menos puntos. None =
/// esta fuente no es una captura así.
fn por_grafica(args: &[String], fps: u32) -> Option<Vec<String>> {
    let (w, h) = size(fps);
    let mut hay = false;
    let v = args
        .iter()
        .map(|a| {
            let Some(rest) = a.strip_prefix("gfxcapture=") else { return a.clone() };
            hay = true;
            let propio = |k: &str| rest.split([':', ',']).find_map(|o| o.strip_prefix(k)).and_then(|n| n.parse::<u32>().ok());
            let ritmo = match fps { 0 | 1 => 1, 2..=15 => 12, _ => propio("max_framerate=").unwrap_or(30).min(30) };
            let mut s = rest.to_string();
            if let Some(n) = propio("max_framerate=") {
                s = s.replace(&format!("max_framerate={n}"), &format!("max_framerate={ritmo}:width={w}:height={h}:resize_mode=scale_aspect"));
            }
            if let Some(n) = propio("fps=") {
                s = s.replace(&format!(",fps={n}"), &format!(",fps={ritmo}"));
            }
            format!("gfxcapture={s}")
        })
        .collect();
    hay.then_some(v)
}

/// La imagen la monta OmniCaster (vídeo directo): se reduce aquí mismo, sin
/// otro FFmpeg que reciba 1080p para tirar casi todo.
fn montada(args: &[String], id: &str, stop: &AtomicBool, fps: u32) -> bool {
    let Some(mut m) = args.iter().find_map(|a| crate::vrender::Mirilla::de(a, size(fps))) else { return false };
    let cada = Duration::from_secs_f64(1.0 / match fps { 0 | 1 => 1.0, 2..=15 => 12.0, _ => 30.0 });
    let (w, h) = size(fps);
    while !stop.load(Ordering::SeqCst) && fps == RETURN_FPS.load(Ordering::Relaxed) {
        let t = Instant::now();
        // Aunque no cambie (una carátula) se manda una por segundo: sigue viva
        if let Some((rgb, _)) = m.nuevo() {
            let mut j = Vec::new();
            if jpeg_encoder::Encoder::new(&mut j, 78).encode(&rgb, w as u16, h as u16, jpeg_encoder::ColorType::Rgb).is_ok() {
                update(id, j);
            }
        } else if frames().lock().unwrap_or_else(|e| e.into_inner()).get(id).is_some_and(|s| s.lock().unwrap_or_else(|e| e.into_inner()).at.is_some_and(|a| a.elapsed() > Duration::from_secs(1))) {
            m.repite();
        }
        thread::sleep(cada.saturating_sub(t.elapsed()).max(Duration::from_millis(2)));
    }
    true
}

/// Avisa a quien ve el retorno seguido de que hay imagen nueva.
static NEW_FRAME: Condvar = Condvar::new();

/// Ultima miniatura de cada monitor ("monitor:<salida>").
fn frames() -> &'static Mutex<HashMap<String, Arc<Mutex<Latest>>>> {
    static F: OnceLock<Mutex<HashMap<String, Arc<Mutex<Latest>>>>> = OnceLock::new();
    F.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Diagnostico en vivo de cada monitor: intentos de arranque del FFmpeg,
/// cuadros recibidos y el ultimo error (para "¿por que va negro?").
#[derive(Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diag {
    attempts: u64,
    frames: u64,
    last_error: Option<String>,
}

fn diags() -> &'static Mutex<HashMap<String, Diag>> {
    static D: OnceLock<Mutex<HashMap<String, Diag>>> = OnceLock::new();
    D.get_or_init(|| Mutex::new(HashMap::new()))
}

fn diag_patch(id: &str, f: impl FnOnce(&mut Diag)) {
    let mut all = diags().lock().unwrap_or_else(|e| e.into_inner());
    f(all.entry(id.to_string()).or_default());
}

/// Estado de los monitores en marcha (por salida, sin el prefijo "monitor:").
#[tauri::command]
pub fn monitor_diag() -> HashMap<String, Diag> {
    diags().lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Señales de paro de los monitores en marcha.
fn live() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static L: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Cuando se paró cada monitor a mano (para que el supervisor del respaldo no
/// lo vuelva a encender si lo apagaron después de construirse su fuente).
fn tombstones() -> &'static Mutex<HashMap<String, std::time::Instant>> {
    static T: OnceLock<Mutex<HashMap<String, std::time::Instant>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Default)]
struct Latest {
    jpeg: Vec<u8>,
    at: Option<Instant>,
    seq: u64,
}

fn clear(id: &str) {
    frames().lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    diags().lock().unwrap_or_else(|e| e.into_inner()).remove(id);
}

/// Pone en marcha (o reemplaza) la miniatura de una salida.
pub fn start(ffmpeg: &Path, input_args: Vec<String>, id: String) {
    diag_patch(&id, |d| {
        d.attempts = 0;
        d.frames = 0;
        d.last_error = None;
    });
    let stop = Arc::new(AtomicBool::new(false));
    let mut live = live().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(prev) = live.insert(id.clone(), stop.clone()) {
        prev.store(true, Ordering::SeqCst);
    }
    drop(live);
    tombstones().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    let ffmpeg = ffmpeg.to_path_buf();
    let _ = thread::Builder::new().name("miradio-monitor".into()).spawn(move || {
        // Si la gráfica no sabe reducirla (FFmpeg o driver antiguos), como antes
        let mut grafica = true;
        while !stop.load(Ordering::SeqCst) {
            let fps = RETURN_FPS.load(Ordering::Relaxed);
            if montada(&input_args, &id, &stop, fps) {
                continue;
            }
            let ligera = if grafica { por_grafica(&input_args, fps) } else { None };
            let antes = diags().lock().unwrap_or_else(|e| e.into_inner()).get(&id).map(|d| d.frames).unwrap_or(0);
            let spawn_err = run_once(&ffmpeg, ligera.as_deref().unwrap_or(&input_args), &id, &stop, fps);
            if ligera.is_some() && diags().lock().unwrap_or_else(|e| e.into_inner()).get(&id).map(|d| d.frames).unwrap_or(0) == antes {
                grafica = false;
            }
            // Se cambió el ritmo en Ajustes: vuelve ya con el nuevo.
            if !stop.load(Ordering::SeqCst) && fps != RETURN_FPS.load(Ordering::Relaxed) {
                continue;
            }
            diag_patch(&id, |dg| {
                dg.attempts += 1;
                if let Some(err) = &spawn_err {
                    dg.last_error = Some(err.clone());
                }
            });
            if stop.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(Duration::from_secs(2));
        }
        clear(&id);
    });
}

/// ¿Puede (re)arrancarse el monitor a partir de una fuente construida en
/// `built`? Si lo pararon a mano DESPUES de construirse esa fuente, no: la
/// decision del operador manda.
pub fn resumable(id: &str, built: std::time::Instant) -> bool {
    match tombstones()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id)
    {
        Some(stopped_at) => *stopped_at < built,
        None => true,
    }
}

/// Para todas las miniaturas (y borra las imagenes memorizadas).
pub fn stop_all() {
    let stops: Vec<(String, Arc<AtomicBool>)> = {
        let mut live = live().lock().unwrap_or_else(|e| e.into_inner());
        live.drain().collect()
    };
    let now = std::time::Instant::now();
    for (id, stop) in stops {
        stop.store(true, Ordering::SeqCst);
        tombstones().lock().unwrap_or_else(|e| e.into_inner()).insert(id, now);
    }
    frames().lock().unwrap_or_else(|e| e.into_inner()).clear();
}

/// Ids de los monitores vivos ("monitor:<salida>").
pub fn live_ids() -> Vec<String> {
    live().lock()
        .unwrap_or_else(|e| e.into_inner())
        .keys()
        .cloned()
        .collect()
}

/// Para un monitor concreto (y borra su ultima imagen).
pub fn stop_id(id: &str) {
    if let Some(stop) = live().lock().unwrap_or_else(|e| e.into_inner()).remove(id) {
        stop.store(true, Ordering::SeqCst);
        tombstones().lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), std::time::Instant::now());
    }
    frames().lock().unwrap_or_else(|e| e.into_inner()).remove(id);
}

/// Lanza un FFmpeg de miniatura y va dejando los JPEG que suelta. Termina
/// cuando FFmpeg se corta (y el llamador lo relanza) o cuando llega la señal
/// de paro (con la que además mata al FFmpeg, porque la lectura se bloquea).
fn run_once(ffmpeg: &Path, input_args: &[String], id: &str, stop: &Arc<AtomicBool>, fps: u32) -> Option<String> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-nostdin", "-loglevel", "error"])
        .args(crate::streaming::merge_vf(
            input_args
                .iter()
                .cloned()
                .chain(out_args(fps))
                .collect(),
        ))
        .args(["-f", "mjpeg", "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::streaming::configure_no_window(&mut cmd);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => return Some(format!("no arranco FFmpeg ({e})")),
    };
    let stdout = child.stdout.take();
    let shared_child = Arc::new(Mutex::new(child));
    let killer_child = shared_child.clone();
    let killer_stop = stop.clone();
    // Este FFmpeg terminó por su cuenta: el vigilante también se va (antes se
    // quedaba esperando a la señal de paro y, con la fuente caída, se
    // acumulaba uno nuevo cada 2 s).
    let finished = Arc::new(AtomicBool::new(false));
    let killer_done = finished.clone();
    let killer = thread::spawn(move || {
        let changed = || RETURN_FPS.load(Ordering::Relaxed) != fps;
        while !killer_stop.load(Ordering::SeqCst) && !killer_done.load(Ordering::SeqCst) && !changed() {
            thread::sleep(Duration::from_millis(100));
        }
        if killer_stop.load(Ordering::SeqCst) || changed() {
            if let Ok(mut child) = killer_child.lock() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    });
    let Some(mut stdout) = stdout else {
        finished.store(true, Ordering::SeqCst);
        let _ = shared_child.lock().map(|mut c| {
            let _ = c.kill();
            c.wait()
        });
        let _ = killer.join();
        return None;
    };
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 32 * 1024];
    loop {
        let n = match stdout.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        buf.extend_from_slice(&chunk[..n]);
        while let Some(frame) = take_first_jpeg(&mut buf) {
            update(id, frame);
        }
        // Un FFmpeg que responde sin soltar imagen no golpea la memoria.
        if buf.len() > 8 * 1024 * 1024 {
            buf.clear();
        }
    }
    drop(stdout);
    finished.store(true, Ordering::SeqCst);
    let _ = killer.join();
    let _ = shared_child.lock().map(|mut child| child.wait());
    None
}

/// Suelta el primer JPEG del bufer. El MJPEG pega los cuadros uno tras otro:
/// el corte es entre la marca de inicio del cuadro que está bufando y la del
/// siguiente — lo que queda en el bufer arranca en el siguiente JPEG.
fn take_first_jpeg(buf: &mut Vec<u8>) -> Option<Vec<u8>> {
    let mut soi: Option<usize> = None;
    let mut i = 0;
    while i + 1 < buf.len() {
        if buf[i] == 0xFF && buf[i + 1] == 0xD8 {
            if let Some(start) = soi {
                let frame = buf[start..i].to_vec();
                buf.drain(..i);
                return Some(frame);
            }
            soi = Some(i);
            i += 2;
        } else {
            i += 1;
        }
    }
    None
}

fn update(id: &str, jpeg: Vec<u8>) {
    diag_patch(id, |d| d.frames += 1);
    let mut slots = frames().lock().unwrap_or_else(|e| e.into_inner());
    let slot = slots.entry(id.to_string()).or_default();
    let mut latest = slot.lock().unwrap_or_else(|e| e.into_inner());
    latest.jpeg = jpeg;
    latest.at = Some(Instant::now());
    latest.seq += 1;
    drop(latest);
    drop(slots);
    NEW_FRAME.notify_all();
}

/// Retorno seguido (MJPEG): cada imagen en cuanto llega. Un lector lento se
/// salta imágenes, no acumula retraso.
fn serve_stream(req: tiny_http::Request, id: &str) {
    let mut w = req.into_writer();
    let head = "HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n\
                Cache-Control: no-cache, no-store\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n--frame\r\n";
    if w.write_all(head.as_bytes()).and_then(|_| w.flush()).is_err() {
        return;
    }
    let mut seen = 0u64;
    let mut last = Instant::now();
    // Sin imagen un rato largo: se cierra (el panel vuelve a pedirlo).
    while last.elapsed() < Duration::from_secs(20) {
        let jpeg = {
            let slots = frames().lock().unwrap_or_else(|e| e.into_inner());
            let fresh = slots.get(id).and_then(|s| {
                let l = s.lock().unwrap_or_else(|e| e.into_inner());
                (l.seq != seen && !l.jpeg.is_empty()).then(|| (l.seq, l.jpeg.clone()))
            });
            match fresh {
                Some((seq, j)) => {
                    seen = seq;
                    j
                }
                None => {
                    let _ = NEW_FRAME.wait_timeout(slots, Duration::from_millis(500));
                    continue;
                }
            }
        };
        last = Instant::now();
        // El separador va detrás de cada imagen: así se pinta al momento.
        let mut part = format!("Content-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n", jpeg.len()).into_bytes();
        part.extend_from_slice(&jpeg);
        part.extend_from_slice(b"\r\n--frame\r\n");
        if w.write_all(&part).and_then(|_| w.flush()).is_err() {
            return;
        }
    }
}

/// ¿Está llegando imagen? (el panel no debe enseñar una congelada como buena)
#[tauri::command]
pub fn monitor_alive(id: String) -> bool {
    let slots = frames().lock().unwrap_or_else(|e| e.into_inner());
    slots.get(&format!("monitor:{id}")).is_some_and(|s| {
        let l = s.lock().unwrap_or_else(|e| e.into_inner());
        l.at.is_some_and(|t| t.elapsed() < Duration::from_secs(3))
    })
}

/// Ultima miniatura de un monitor si es fresca (para el acceso remoto, que
/// consulta poco a poco: usa el mismo FFmpeg que la pestaña Streaming).
pub fn latest_jpeg(id: &str) -> Option<Vec<u8>> {
    let slots = frames().lock().unwrap_or_else(|e| e.into_inner());
    let slot = slots.get(id)?;
    let latest = slot.lock().unwrap_or_else(|e| e.into_inner());
    let fresh = latest.at.map(|t| t.elapsed() < Duration::from_secs(10)).unwrap_or(false);
    (fresh && !latest.jpeg.is_empty()).then(|| latest.jpeg.clone())
}

/// Ultima miniatura en base64, para el <img> de la app (mismo camino que el
/// móvil: directo del registro, sin servidor HTTP de por medio).
#[tauri::command]
pub fn monitor_thumbnail(id: String) -> Option<String> {
    use base64::Engine as _;
    let id = format!("monitor:{id}");
    let jpeg = frames()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .and_then(|slot| {
            let latest = slot.lock().unwrap_or_else(|e| e.into_inner());
            let fresh = latest.at.map(|t| t.elapsed() < Duration::from_secs(15)).unwrap_or(false);
            (fresh && !latest.jpeg.is_empty()).then(|| latest.jpeg.clone())
        })?;
    Some(base64::engine::general_purpose::STANDARD.encode(jpeg))
}

// ------------------------------------------------------------ servidor local

/// Direccion del servidor de miniaturas (lo arranca la primera vez).
pub fn server_url() -> Result<String, String> {
    static URL: OnceLock<Result<String, String>> = OnceLock::new();
    URL.get_or_init(|| {
        let server = tiny_http::Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
        let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("sin puerto")?;
        let server = Arc::new(server);
        thread::Builder::new()
            .name("miradio-monitor-http".into())
            .spawn(move || {
                for req in server.incoming_requests() {
                    thread::spawn(move || serve(req));
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(format!("http://127.0.0.1:{port}"))
    })
    .clone()
}

fn serve(req: tiny_http::Request) {
    let url = req.url().to_string();
    if let Some(id) = url.strip_prefix("/s/").and_then(|r| r.split('?').next()).and_then(|r| r.strip_suffix(".mjpg")) {
        return serve_stream(req, &format!("monitor:{id}"));
    }
    // El navegador por lo general deja ":" tal cual; si lo escapa sera %3A.
    let key = url
        .strip_prefix("/m/")
        .and_then(|r| r.strip_suffix(".jpg"))
        .map(|id| id.replace("%3A", ":").replace("%3a", ":"));
    let Some(id) = key else {
        let _ = req.respond(tiny_http::Response::from_string("ruta invalida").with_status_code(404));
        return;
    };
    let jpeg = frames()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(id.as_str())
        .and_then(|slot| {
            let latest = slot.lock().unwrap_or_else(|e| e.into_inner());
            if latest.jpeg.is_empty() {
                None
            } else {
                Some(latest.jpeg.clone())
            }
        });
    let Some(jpeg) = jpeg else {
        let _ = req.respond(tiny_http::Response::from_string("sin miniatura").with_status_code(503));
        return;
    };
    let mut resp = tiny_http::Response::from_data(jpeg);
    if let Ok(h) = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"image/jpeg"[..]) {
        resp.add_header(h);
    }
    if let Ok(h) = tiny_http::Header::from_bytes(&b"Cache-Control"[..], &b"no-store"[..]) {
        resp.add_header(h);
    }
    if let Ok(h) = tiny_http::Header::from_bytes(&b"Access-Control-Allow-Origin"[..], &b"*"[..]) {
        resp.add_header(h);
    }
    let _ = req.respond(resp);
}

#[tauri::command]
pub fn monitor_server() -> Result<String, String> {
    server_url()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_jpeg_frames() {
        // El MJPEG pega los cuadros: el corte por el SOI siguiente deja el
        // primero completo y guarda el segundo hasta que llegue el tercero.
        let mut jpeg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpeg, 80)
            .encode(&[8u8; 8 * 6 * 4], 8, 6, jpeg_encoder::ColorType::Bgra)
            .unwrap();
        let mut buf = jpeg.clone();
        buf.extend_from_slice(&jpeg);
        let first = take_first_jpeg(&mut buf).unwrap();
        assert_eq!(first, jpeg);
        assert_eq!(take_first_jpeg(&mut buf), None, "con un SOI solo no sale nada");
        buf.extend_from_slice(&jpeg);
        let second = take_first_jpeg(&mut buf).unwrap();
        assert_eq!(second, jpeg);
        assert_eq!(buf.len(), jpeg.len(), "quedo esperando al tercero");
        assert_eq!(take_first_jpeg(&mut buf), None);
    }

    #[test]
    fn la_grafica_reduce_la_captura() {
        let a: Vec<String> = ["-f", "lavfi", "-i", "gfxcapture=window_title='(?i)^OmniCaster Programa$':max_framerate=30:capture_cursor=0,hwdownload,format=bgra,format=yuv420p,fps=30"].map(String::from).to_vec();
        assert_eq!(por_grafica(&a, 25).unwrap()[3], "gfxcapture=window_title='(?i)^OmniCaster Programa$':max_framerate=30:width=640:height=360:resize_mode=scale_aspect:capture_cursor=0,hwdownload,format=bgra,format=yuv420p,fps=30");
        let uno = por_grafica(&a, 1).unwrap()[3].clone();
        assert!(uno.contains("max_framerate=1:width=320:height=180:") && uno.ends_with(",fps=1"), "{uno}");
        assert_eq!(por_grafica(&["-i".into(), "rtmp://x".into()], 25), None);
    }

    #[test]
    fn keeps_last_frame_per_id() {
        update("monitor:pruebas", vec![1, 2, 3]);
        update("monitor:pruebas", vec![9]);
        let slots = frames().lock().unwrap();
        let slot = slots.get("monitor:pruebas").unwrap();
        assert_eq!(slot.lock().unwrap().jpeg, vec![9]);
        drop(slots);
        stop_all();
        assert!(frames().lock().unwrap().get("monitor:pruebas").is_none());
    }

    /// El retorno seguido manda cada imagen con su separador, y sabe si va vivo.
    #[test]
    fn streams_every_new_frame() {
        let base = server_url().unwrap();
        update("monitor:seguido", vec![0xFF, 0xD8, 1]);
        assert!(monitor_alive("seguido".into()) && !monitor_alive("otra".into()));
        let mut s = std::net::TcpStream::connect(base.trim_start_matches("http://")).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        s.write_all(b"GET /s/seguido.mjpg?n=1 HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
        let mut got = Vec::new();
        let mut b = [0u8; 4096];
        for i in 2..=4u8 {
            while !got.ends_with(b"\r\n--frame\r\n") || !got.contains(&0xD8) {
                let n = s.read(&mut b).unwrap();
                got.extend_from_slice(&b[..n]);
            }
            assert!(got.windows(3).any(|w| w == [0xFF, 0xD8, i - 1]));
            got.clear();
            update("monitor:seguido", vec![0xFF, 0xD8, i]);
        }
        stop_id("monitor:seguido");
        assert!(!monitor_alive("seguido".into()));
    }

    /// El mismo registro que mira el móvil («out:<salida>») es el que lee el
    /// deck por el comando: lo que el móvil puede ver, el escritorio tambien.
    #[test]
    fn command_matches_mobile_path() {
        update("monitor:salida", vec![5, 6, 7]);
        let mobile = crate::ndi::snapshot_jpeg("out:salida").expect("movil entro");
        let desk = monitor_thumbnail("salida".to_string()).expect("desk entro");
        use base64::Engine as _;
        assert_eq!(
            base64::engine::general_purpose::STANDARD.decode(desk).unwrap(),
            mobile
        );
        stop_all();
        assert!(monitor_thumbnail("salida".to_string()).is_none(), "sin registro no sale nada");
    }
}
