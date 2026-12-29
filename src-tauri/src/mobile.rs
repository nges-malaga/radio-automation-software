//! Control desde el móvil: una página web que sirve OmniCaster en la red del
//! estudio (o por WireGuard). El móvil entra con un PIN, recibe el estado en
//! directo (SSE) y manda órdenes, que ejecuta la ventana principal como si se
//! pulsaran allí: una sola lógica para todo.
//!
//!   GET  /                 la página (todo en un archivo)
//!   POST /api/login        {"pin"} -> {"token"}
//!   GET  /api/events?t=    estado en directo (text/event-stream)
//!   POST /api/cmd?t=       {"cmd": …} -> evento «mobile://cmd» a la ventana principal
//!   GET  /api/cover?t=&f=  portada (solo las del estado publicado)
//!   GET  /api/snap?t=&src= imagen de lo que se emite (np | ndi:NOMBRE | out:SALIDA)
//!   GET  /api/sys?t=       monitor del sistema
//!
//! Mando (iPad): la interfaz de Studio en el navegador, con sus propios
//! componentes (consola, plugins, directo). Habla con la ventana principal
//! como lo hacen las ventanas de herramientas, por el puente de eventos:
//!   GET  /mando/…          la aplicación (va dentro de OmniCaster)
//!   GET  /api/bus?t=       eventos de la principal y del motor (text/event-stream)
//!   POST /api/emit?t=      {"event": "bridge://call", "payload": …}

use std::collections::HashSet;
use std::io::{Cursor, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

const PAGE: &str = include_str!("mobile/index.html");
const MAX_BODY: usize = 64 * 1024;
/// Las llamadas del mando llevan los ajustes enteros (la consola guarda así).
const MAX_EMIT: usize = 16 * 1024 * 1024;

/// Eventos que se pasan al mando: respuestas y estado de la principal, y los
/// medidores y avisos del motor.
const RELAY: &[&str] = &["bridge://reply", "bridge://state", "engine://meters", "mixer://meters", "engine://netin", "engine://relay", "engine://state", "engine://track", "engine://ended", "mando://event", "mando://live", "mando://pos", "mando://pgm", "prompter://state"];
/// Eventos que el mando puede mandar (solo llamadas a la principal).
const EMIT_OK: &[&str] = &["bridge://call"];

/// Conexiones del mando abiertas: cada una con su cola (si no da abasto, se
/// descartan mensajes: casi todo son medidores).
/// ON AIR (micros abiertos / HABLAR): lo pone la ventana principal; lo lee el cartel /onair.
static ON_AIR: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static ON_AIR_FRAME: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn onair_set(on: bool, frame: Option<bool>) {
    ON_AIR.store(on, std::sync::atomic::Ordering::Relaxed);
    ON_AIR_FRAME.store(frame.unwrap_or(false), std::sync::atomic::Ordering::Relaxed);
}

/// Para el monitor de los locutores al abrirse: ¿hay que pintar el marco ON AIR?
#[tauri::command]
pub fn onair_get() -> serde_json::Value {
    serde_json::json!({
        "on": ON_AIR.load(std::sync::atomic::Ordering::Relaxed),
        "frame": ON_AIR_FRAME.load(std::sync::atomic::Ordering::Relaxed),
    })
}

static BUS: Mutex<Vec<(u64, std::sync::mpsc::SyncSender<Arc<String>>)>> = Mutex::new(Vec::new());
static BUS_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn bus_send(name: &str, payload: &str) {
    let msg = Arc::new(format!("event: {name}\ndata: {}\n\n", payload.replace('\n', " ")));
    let mut g = BUS.lock().unwrap_or_else(|e| e.into_inner());
    g.retain(|(_, tx)| !matches!(tx.try_send(msg.clone()), Err(std::sync::mpsc::TrySendError::Disconnected(_))));
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MobileConfig {
    pub enabled: bool,
    pub port: u16,
    pub pin: String,
}

impl Default for MobileConfig {
    fn default() -> Self {
        MobileConfig { enabled: false, port: 8080, pin: String::new() }
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MobileStatus {
    running: bool,
    port: u16,
    /// Direcciones para abrir en el móvil
    urls: Vec<String>,
    error: Option<String>,
}

struct Shared {
    /// Último estado publicado por la ventana principal (JSON)
    snapshot: Arc<String>,
    seq: u64,
    /// Portadas que se pueden servir (las del estado)
    covers: HashSet<String>,
    token: String,
    pin: String,
    /// Intentos fallidos seguidos (se espera tras varios)
    fails: u32,
    last_fail: Option<Instant>,
}

struct Running {
    server: Arc<tiny_http::Server>,
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
    app: AppHandle,
    listeners: Vec<tauri::EventId>,
}

impl Running {
    fn shutdown(mut self) {
        use tauri::Listener;
        for id in self.listeners.drain(..) {
            self.app.unlisten(id);
        }
        BUS.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.stop.store(true, Ordering::SeqCst);
        self.server.unblock();
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}

pub struct MobileState {
    shared: Arc<(Mutex<Shared>, Condvar)>,
    running: Mutex<Option<Running>>,
    config: Mutex<Option<MobileConfig>>,
    error: Mutex<Option<String>>,
}

impl Default for MobileState {
    fn default() -> Self {
        MobileState {
            shared: Arc::new((
                Mutex::new(Shared {
                    snapshot: Arc::new("{}".into()),
                    seq: 0,
                    covers: HashSet::new(),
                    token: new_token(),
                    pin: String::new(),
                    fails: 0,
                    last_fail: None,
                }),
                Condvar::new(),
            )),
            running: Mutex::new(None),
            config: Mutex::new(None),
            error: Mutex::new(None),
        }
    }
}

fn new_token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

fn lan_addresses() -> Vec<String> {
    let nets = sysinfo::Networks::new_with_refreshed_list();
    let mut v: Vec<String> = nets
        .list()
        .iter()
        .flat_map(|(_, d)| d.ip_networks().iter().map(|n| n.addr))
        .filter(|a| a.is_ipv4() && !a.is_loopback())
        .map(|a| a.to_string())
        .filter(|a| !a.starts_with("169.254."))
        .collect();
    v.sort();
    v.dedup();
    v
}

fn status_of(state: &MobileState) -> MobileStatus {
    let running = state.running.lock().map(|r| r.is_some()).unwrap_or(false);
    let port = state.config.lock().ok().and_then(|c| c.as_ref().map(|c| c.port)).unwrap_or(0);
    MobileStatus {
        running,
        port,
        urls: if running { lan_addresses().into_iter().map(|a| format!("http://{a}:{port}")).collect() } else { Vec::new() },
        error: state.error.lock().ok().and_then(|e| e.clone()),
    }
}

/// Arranca, para o reinicia el servidor según la configuración.
#[tauri::command]
pub fn mobile_apply(app: AppHandle, state: State<'_, MobileState>, config: MobileConfig) -> MobileStatus {
    let pin = config.pin.trim().to_string();
    {
        let mut sh = state.shared.0.lock().unwrap_or_else(|e| e.into_inner());
        if sh.pin != pin {
            // PIN nuevo: los móviles que ya entraron tienen que volver a entrar.
            sh.pin = pin.clone();
            sh.token = new_token();
        }
    }
    let mut cfg = state.config.lock().unwrap_or_else(|e| e.into_inner());
    let mut running = state.running.lock().unwrap_or_else(|e| e.into_inner());
    let restart = cfg.as_ref().map(|c| c.enabled != config.enabled || c.port != config.port).unwrap_or(true) || (config.enabled && running.is_none());
    if restart {
        if let Some(r) = running.take() {
            r.shutdown();
        }
        let mut err = state.error.lock().unwrap_or_else(|e| e.into_inner());
        *err = None;
        if config.enabled {
            if pin.len() < 4 {
                *err = Some("Pon un PIN de al menos 4 cifras".into());
            } else {
                match start(app, state.shared.clone(), config.port) {
                    Ok(r) => *running = Some(r),
                    Err(e) => *err = Some(e),
                }
            }
        }
    }
    *cfg = Some(config);
    drop(running);
    drop(cfg);
    status_of(&state)
}

#[tauri::command]
pub fn mobile_status(state: State<'_, MobileState>) -> MobileStatus {
    status_of(&state)
}

/// La ventana principal publica su estado (JSON) y las portadas que usa.
#[tauri::command]
pub fn mobile_publish(state: State<'_, MobileState>, snapshot: String, covers: Vec<String>) {
    let (lock, cv) = &*state.shared;
    let mut sh = lock.lock().unwrap_or_else(|e| e.into_inner());
    if *sh.snapshot == snapshot {
        return;
    }
    sh.snapshot = Arc::new(snapshot);
    sh.seq += 1;
    sh.covers = covers.into_iter().collect();
    cv.notify_all();
}

/// Puerto y llave del mando para la ventana táctil de este equipo.
pub(crate) fn local_access(state: &MobileState) -> Option<(u16, String)> {
    if state.running.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
        return None;
    }
    let port = state.config.lock().unwrap_or_else(|e| e.into_inner()).as_ref()?.port;
    let token = state.shared.0.lock().unwrap_or_else(|e| e.into_inner()).token.clone();
    Some((port, token))
}

fn start(app: AppHandle, shared: Arc<(Mutex<Shared>, Condvar)>, port: u16) -> Result<Running, String> {
    let server = Arc::new(tiny_http::Server::http(("0.0.0.0", port)).map_err(|e| format!("No se pudo abrir el puerto {port}: {e}"))?);
    let stop = Arc::new(AtomicBool::new(false));
    let mut threads = Vec::new();
    let app2 = app.clone();
    // Un hilo recibe; cada conexión va en su propio hilo (los eventos en directo
    // mantienen la conexión abierta).
    let (srv, st) = (server.clone(), stop.clone());
    let t = std::thread::Builder::new()
        .name("omnicaster-movil".into())
        .spawn(move || {
            while !st.load(Ordering::SeqCst) {
                let req = match srv.recv_timeout(Duration::from_millis(500)) {
                    Ok(Some(r)) => r,
                    Ok(None) => continue,
                    Err(_) => break,
                };
                let (app, shared, st) = (app.clone(), shared.clone(), st.clone());
                let _ = std::thread::Builder::new().name("omnicaster-movil-req".into()).spawn(move || serve(&app, &shared, &st, req));
            }
        })
        .map_err(|e| e.to_string())?;
    threads.push(t);
    use tauri::Listener;
    let listeners = RELAY.iter().map(|name| app2.listen_any(*name, move |ev| bus_send(name, ev.payload()))).collect();
    Ok(Running { server, stop, threads, app: app2, listeners })
}

fn header(k: &str, v: &str) -> tiny_http::Header {
    tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).expect("cabecera")
}

fn reply(req: tiny_http::Request, status: u16, ct: &str, body: Vec<u8>) {
    let resp = tiny_http::Response::new(
        tiny_http::StatusCode(status),
        vec![header("Content-Type", ct), header("Cache-Control", "no-store"), header("X-Content-Type-Options", "nosniff")],
        Cursor::new(body),
        None,
        None,
    );
    let _ = req.respond(resp);
}

fn json(req: tiny_http::Request, status: u16, v: serde_json::Value) {
    reply(req, status, "application/json; charset=utf-8", v.to_string().into_bytes());
}

fn query(url: &str, key: &str) -> Option<String> {
    let q = url.split_once('?').map(|(_, q)| q).unwrap_or("");
    form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == key).map(|(_, v)| v.into_owned())
}

fn body_of(req: &mut tiny_http::Request) -> Option<serde_json::Value> {
    let mut buf = Vec::new();
    req.as_reader().take(MAX_BODY as u64 + 1).read_to_end(&mut buf).ok()?;
    if buf.len() > MAX_BODY {
        return None;
    }
    serde_json::from_slice(&buf).ok()
}

/// Compara sin delatar por el tiempo cuántos caracteres coinciden.
fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Logo de OmniCaster (si la emisora no tiene el suyo).
const APP_LOGO: &[u8] = include_bytes!("../../src/assets/logo.png");

/// Nombre (o «OmniCaster Studio») y ruta del logo de la emisora.
fn brand(app: &AppHandle) -> (String, String) {
    use tauri::Manager;
    let Ok(dir) = app.path().app_data_dir() else { return ("OmniCaster Studio".into(), String::new()) };
    let s = crate::settings::read_settings_public(&dir);
    let name = if s.radio_name.trim().is_empty() { "OmniCaster Studio".to_string() } else { s.radio_name.trim().to_string() };
    (name, s.logo_path.trim().to_string())
}

fn serve(app: &AppHandle, shared: &Arc<(Mutex<Shared>, Condvar)>, stop: &AtomicBool, mut req: tiny_http::Request) {
    let url = req.url().to_string();
    let path = url.split('?').next().unwrap_or("/").to_string();
    let method = req.method().as_str().to_ascii_uppercase();
    if method == "GET" && (path == "/" || path == "/index.html") {
        // La página lleva la versión: si OmniCaster se actualiza, el móvil
        // (también instalado como app) se recarga solo.
        let page = PAGE.replace("__OC_VERSION__", &app.package_info().version.to_string());
        return reply(req, 200, "text/html; charset=utf-8", page.into_bytes());
    }
    if method == "GET" && path == "/manifest.webmanifest" {
        let (name, _) = brand(app);
        let m = serde_json::json!({
            "name": name, "short_name": name, "start_url": "/", "display": "standalone",
            "background_color": "#0e1116", "theme_color": "#0e1116",
            "icons": [{"src": "/logo", "sizes": "512x512", "type": "image/png"}]
        });
        return reply(req, 200, "application/manifest+json", m.to_string().into_bytes());
    }
    if method == "GET" && path == "/mando/manifest.webmanifest" {
        let (name, _) = brand(app);
        let m = serde_json::json!({
            "name": format!("{name} · Mando"), "short_name": name, "start_url": "/mando/", "scope": "/mando/", "display": "fullscreen",
            "display_override": ["fullscreen", "standalone"], "orientation": "any", "background_color": "#0e1116", "theme_color": "#0e1116",
            "icons": [{"src": "/logo", "sizes": "512x512", "type": "image/png"}]
        });
        return reply(req, 200, "application/manifest+json", m.to_string().into_bytes());
    }
    // El mando: archivos de la aplicación (van dentro de OmniCaster).
    if method == "GET" && (path == "/mando" || path.starts_with("/mando/")) {
        let rel = path.trim_start_matches('/').trim_end_matches('/');
        let file = if rel == "mando" { "mando/index.html".to_string() } else { rel.to_string() };
        if file.contains("..") {
            return reply(req, 400, "text/plain", Vec::new());
        }
        return match app.asset_resolver().get(file.clone()) {
            Some(a) if file.ends_with(".html") || !a.mime_type.starts_with("text/html") => {
                let ct = if a.mime_type.starts_with("text/") || a.mime_type.contains("javascript") { format!("{}; charset=utf-8", a.mime_type) } else { a.mime_type.clone() };
                reply(req, 200, &ct, a.bytes)
            }
            _ => reply(req, 404, "text/plain", Vec::new()),
        };
    }
    // Nombre y logo de la emisora (públicos: se ven antes de entrar)
    if method == "GET" && path == "/api/brand" {
        let (name, _) = brand(app);
        return json(req, 200, serde_json::json!({ "name": name }));
    }
    if method == "GET" && (path == "/logo" || path == "/apple-touch-icon.png") {
        let (_, logo) = brand(app);
        let custom = (!logo.is_empty()).then(|| std::fs::read(&logo).ok()).flatten();
        return match custom {
            Some(bytes) => {
                let ct = match logo.rsplit('.').next().map(|e| e.to_ascii_lowercase()).as_deref() {
                    Some("jpg") | Some("jpeg") => "image/jpeg",
                    Some("webp") => "image/webp",
                    Some("gif") => "image/gif",
                    Some("svg") => "image/svg+xml",
                    _ => "image/png",
                };
                reply(req, 200, ct, bytes)
            }
            None => reply(req, 200, "image/png", APP_LOGO.to_vec()),
        };
    }
    if method == "POST" && path == "/api/login" {
        let pin = body_of(&mut req).and_then(|v| v.get("pin").and_then(|p| p.as_str()).map(String::from)).unwrap_or_default();
        let (lock, _) = &**shared;
        let wait = {
            let sh = lock.lock().unwrap_or_else(|e| e.into_inner());
            // Tras 5 fallos seguidos, 30 s de espera entre intentos.
            sh.fails >= 5 && sh.last_fail.map(|t| t.elapsed() < Duration::from_secs(30)).unwrap_or(false)
        };
        if wait {
            return json(req, 429, serde_json::json!({"error": "Demasiados intentos: espera 30 segundos"}));
        }
        let mut sh = lock.lock().unwrap_or_else(|e| e.into_inner());
        if !sh.pin.is_empty() && same(pin.trim(), &sh.pin) {
            sh.fails = 0;
            let token = sh.token.clone();
            drop(sh);
            return json(req, 200, serde_json::json!({"token": token}));
        }
        sh.fails += 1;
        sh.last_fail = Some(Instant::now());
        drop(sh);
        std::thread::sleep(Duration::from_millis(600));
        return json(req, 401, serde_json::json!({"error": "PIN incorrecto"}));
    }
    // Cartel ON AIR para cualquier pantalla o tableta del estudio: /onair?pin=PIN
    if method == "GET" && path == "/onair" {
        return reply(req, 200, "text/html; charset=utf-8", ONAIR_HTML.as_bytes().to_vec());
    }
    if method == "GET" && path == "/api/onair" {
        let pin = query(&url, "pin").unwrap_or_default();
        let ok = {
            let (lock, _) = &**shared;
            let sh = lock.lock().unwrap_or_else(|e| e.into_inner());
            !sh.pin.is_empty() && same(pin.trim(), &sh.pin)
        };
        if !ok {
            return json(req, 401, serde_json::json!({"error": "PIN incorrecto"}));
        }
        return json(req, 200, serde_json::json!({"on": ON_AIR.load(std::sync::atomic::Ordering::Relaxed)}));
    }
    // Botón HABLAR desde un pulsador o interruptor (Shelly u otro aparato que
    // llame a una dirección web): /api/talk?pin=PIN&do=on|off|toggle
    if method == "GET" && path == "/api/talk" {
        let pin = query(&url, "pin").unwrap_or_default();
        let what = query(&url, "do").unwrap_or_else(|| "toggle".into());
        if !matches!(what.as_str(), "on" | "off" | "toggle") {
            return json(req, 400, serde_json::json!({"error": "do debe ser on, off o toggle"}));
        }
        let (lock, _) = &**shared;
        let mut sh = lock.lock().unwrap_or_else(|e| e.into_inner());
        let locked = sh.fails >= 5 && sh.last_fail.map(|t| t.elapsed() < Duration::from_secs(30)).unwrap_or(false);
        if locked {
            return json(req, 429, serde_json::json!({"error": "Demasiados intentos: espera 30 segundos"}));
        }
        if sh.pin.is_empty() || !same(pin.trim(), &sh.pin) {
            sh.fails += 1;
            sh.last_fail = Some(Instant::now());
            drop(sh);
            return json(req, 401, serde_json::json!({"error": "PIN incorrecto"}));
        }
        sh.fails = 0;
        drop(sh);
        let _ = app.emit_to("main", "talk://cmd", what.clone());
        return json(req, 200, serde_json::json!({"ok": true, "do": what}));
    }
    // A partir de aquí, con token.
    let token = query(&url, "t").unwrap_or_default();
    let ok = {
        let sh = shared.0.lock().unwrap_or_else(|e| e.into_inner());
        same(&token, &sh.token)
    };
    if !ok {
        return json(req, 401, serde_json::json!({"error": "Vuelve a entrar con el PIN"}));
    }
    match (method.as_str(), path.as_str()) {
        ("GET", "/api/events") => events(shared, stop, req, &token),
        ("GET", "/api/bus") => bus(shared, stop, req, &token),
        ("GET", "/api/listen") => {
            let id = query(&url, "id").unwrap_or_default().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(40).collect::<String>();
            if id.is_empty() || id == crate::engine::graph::PFL_STUDIO || id == crate::engine::graph::PFL_TOUCH {
                return json(req, 400, serde_json::json!({"error": "falta id"}));
            }
            listen(app, shared, stop, req, &token, &id)
        }
        ("POST", "/api/emit") => {
            let mut buf = Vec::new();
            let _ = req.as_reader().take(MAX_EMIT as u64 + 1).read_to_end(&mut buf);
            let v: Option<serde_json::Value> = if buf.len() > MAX_EMIT { None } else { serde_json::from_slice(&buf).ok() };
            match v {
                Some(v) if v.get("event").and_then(|e| e.as_str()).is_some_and(|e| EMIT_OK.contains(&e)) => {
                    let event = v["event"].as_str().unwrap_or_default().to_string();
                    let _ = app.emit(&event, v.get("payload").cloned().unwrap_or_default());
                    json(req, 200, serde_json::json!({"ok": true}))
                }
                _ => json(req, 400, serde_json::json!({"error": "evento no permitido"})),
            }
        }
        ("POST", "/api/cmd") => match body_of(&mut req) {
            Some(cmd) if cmd.get("cmd").and_then(|c| c.as_str()).is_some() => {
                let _ = app.emit_to("main", "mobile://cmd", cmd);
                json(req, 200, serde_json::json!({"ok": true}))
            }
            _ => json(req, 400, serde_json::json!({"error": "orden no válida"})),
        },
        ("GET", "/api/snap") => {
            let src = query(&url, "src").unwrap_or_default();
            match crate::ndi::snapshot_jpeg(&src) {
                Some(jpeg) => reply(req, 200, "image/jpeg", jpeg),
                None => reply(req, 204, "image/jpeg", Vec::new()),
            }
        }
        ("GET", "/api/cover") => {
            let f = query(&url, "f").unwrap_or_default();
            let allowed = shared.0.lock().map(|sh| sh.covers.contains(&f)).unwrap_or(false);
            if !allowed {
                return reply(req, 404, "text/plain", Vec::new());
            }
            match std::fs::read(&f) {
                Ok(bytes) => {
                    let ct = match f.rsplit('.').next().map(|e| e.to_ascii_lowercase()).as_deref() {
                        Some("png") => "image/png",
                        Some("webp") => "image/webp",
                        Some("gif") => "image/gif",
                        _ => "image/jpeg",
                    };
                    reply(req, 200, ct, bytes)
                }
                Err(_) => reply(req, 404, "text/plain", Vec::new()),
            }
        }
        ("GET", "/api/img") => {
            // Portadas para el mando: solo archivos de imagen.
            let f = query(&url, "f").unwrap_or_default();
            let ct = match f.rsplit('.').next().map(|e| e.to_ascii_lowercase()).as_deref() {
                Some("png") => "image/png",
                Some("webp") => "image/webp",
                Some("gif") => "image/gif",
                Some("jpg") | Some("jpeg") => "image/jpeg",
                _ => return reply(req, 404, "text/plain", Vec::new()),
            };
            match std::fs::read(&f) {
                Ok(bytes) => reply(req, 200, ct, bytes),
                Err(_) => reply(req, 404, "text/plain", Vec::new()),
            }
        }
        ("GET", "/api/block") => {
            // Pistas de una lista de la biblioteca (las más nuevas primero).
            let id = query(&url, "id").unwrap_or_default();
            let Some(st) = app.try_state::<crate::AppState>() else {
                return json(req, 503, serde_json::json!({"error": "sin biblioteca"}));
            };
            let lib = crate::library::read_library_internal(&st.data_dir);
            let mut list: Vec<&crate::library::Track> = lib.iter().filter(|t| t.blocks.iter().any(|b| *b == id)).collect();
            list.reverse();
            list.sort_by(|a, b| b.added_at.cmp(&a.added_at));
            let rows: Vec<serde_json::Value> = list
                .iter()
                .map(|t| serde_json::json!({"id": t.id, "title": t.title, "artist": t.artist, "dur": t.duration_secs, "missing": t.file.trim().is_empty() || !std::path::Path::new(t.file.trim()).is_file()}))
                .collect();
            json(req, 200, serde_json::json!({"tracks": rows}))
        }
        ("GET", "/api/audience") => {
            // Oyentes ahora y, si se piden días, la audiencia por franjas.
            let days: u32 = query(&url, "days").and_then(|d| d.parse().ok()).unwrap_or(0);
            let now = match (app.try_state::<crate::rbapi::ApiState>(), app.try_state::<crate::AppState>()) {
                (Some(api), Some(st)) => serde_json::to_value(crate::rbapi::listeners_snapshot(&api, &st.data_dir)).unwrap_or_default(),
                _ => serde_json::Value::Null,
            };
            let stats = if days > 0 { serde_json::to_value(crate::rbapi::audience::stats(days)).unwrap_or_default() } else { serde_json::Value::Null };
            json(req, 200, serde_json::json!({"now": now, "stats": stats}))
        }
        ("GET", "/api/sys") => {
            let stats = app.try_state::<crate::sysmon::SysMon>().map(|m| crate::sysmon::compute(app, &m, true));
            match stats {
                Some(s) => json(req, 200, serde_json::to_value(s).unwrap_or_default()),
                None => json(req, 503, serde_json::json!({"error": "sin monitor"})),
            }
        }
        _ => reply(req, 404, "text/plain", Vec::new()),
    }
}

/// Estado en directo: se manda al conectar y cada vez que cambia (con un
/// latido cada 15 s para que la conexión no se cierre).
fn events(shared: &Arc<(Mutex<Shared>, Condvar)>, stop: &AtomicBool, req: tiny_http::Request, token: &str) {
    let mut w = req.into_writer();
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: keep-alive\r\nX-Accel-Buffering: no\r\n\r\n";
    if w.write_all(head.as_bytes()).and_then(|_| w.flush()).is_err() {
        return;
    }
    let (lock, cv) = &**shared;
    let mut sent = 0u64;
    loop {
        if stop.load(Ordering::SeqCst) {
            return;
        }
        let (snap, seq, current) = {
            let mut sh = lock.lock().unwrap_or_else(|e| e.into_inner());
            if sh.seq == sent {
                sh = cv.wait_timeout(sh, Duration::from_secs(15)).unwrap_or_else(|e| e.into_inner()).0;
            }
            (sh.snapshot.clone(), sh.seq, sh.token.clone())
        };
        // PIN cambiado: este móvil tiene que volver a entrar.
        if !same(&current, token) {
            let _ = w.write_all(b"event: logout\ndata: {}\n\n");
            let _ = w.flush();
            return;
        }
        let msg = if seq != sent {
            sent = seq;
            format!("data: {}\n\n", snap.replace('\n', " "))
        } else {
            ": latido\n\n".to_string()
        };
        if w.write_all(msg.as_bytes()).and_then(|_| w.flush()).is_err() {
            return;
        }
    }
}

/// Escucha de un mando (su PFL o el Master): PCM 16 bits, 48 kHz, estéreo,
/// según sale del motor. Al cortarse, la escucha se quita del motor.
fn listen(app: &AppHandle, shared: &Arc<(Mutex<Shared>, Condvar)>, stop: &AtomicBool, req: tiny_http::Request, token: &str, id: &str) {
    let mut w = req.into_writer();
    let head = "HTTP/1.1 200 OK\r\nContent-Type: audio/L16;rate=48000;channels=2\r\nCache-Control: no-store\r\nConnection: close\r\nX-Accel-Buffering: no\r\n\r\n";
    if w.write_all(head.as_bytes()).and_then(|_| w.flush()).is_err() {
        return;
    }
    let mut cons = crate::engine::pfl::register(id);
    let mut out: Vec<u8> = Vec::with_capacity(48_000);
    let mut last_check = Instant::now();
    loop {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        out.clear();
        while let Ok(x) = cons.pop() {
            let v = (x.clamp(-1.0, 1.0) * 32767.0) as i16;
            out.extend_from_slice(&v.to_le_bytes());
            if out.len() >= 48_000 {
                break;
            }
        }
        if out.is_empty() {
            std::thread::sleep(Duration::from_millis(10));
        } else if w.write_all(&out).and_then(|_| w.flush()).is_err() {
            break;
        }
        if last_check.elapsed() > Duration::from_secs(5) {
            last_check = Instant::now();
            let current = shared.0.lock().map(|sh| sh.token.clone()).unwrap_or_default();
            if !same(&current, token) {
                break;
            }
        }
    }
    crate::engine::pfl::unregister(id);
    let _ = crate::engine::pfl_set(app, id, Vec::new(), false);
}

/// Eventos para el mando: los de la principal y el motor, según llegan.
fn bus(shared: &Arc<(Mutex<Shared>, Condvar)>, stop: &AtomicBool, req: tiny_http::Request, token: &str) {
    let mut w = req.into_writer();
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: keep-alive\r\nX-Accel-Buffering: no\r\n\r\n";
    if w.write_all(head.as_bytes()).and_then(|_| w.flush()).is_err() {
        return;
    }
    let (tx, rx) = std::sync::mpsc::sync_channel::<Arc<String>>(512);
    let id = BUS_ID.fetch_add(1, Ordering::SeqCst);
    BUS.lock().unwrap_or_else(|e| e.into_inner()).push((id, tx));
    let _ = w.write_all(b"event: hello\ndata: {}\n\n").and_then(|_| w.flush());
    loop {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        let msg = match rx.recv_timeout(Duration::from_secs(15)) {
            Ok(m) => m,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                let current = shared.0.lock().map(|sh| sh.token.clone()).unwrap_or_default();
                if !same(&current, token) {
                    let _ = w.write_all(b"event: logout\ndata: {}\n\n");
                    let _ = w.flush();
                    break;
                }
                Arc::new(": latido\n\n".to_string())
            }
            Err(_) => break,
        };
        if w.write_all(msg.as_bytes()).and_then(|_| w.flush()).is_err() {
            break;
        }
    }
    BUS.lock().unwrap_or_else(|e| e.into_inner()).retain(|(i, _)| *i != id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_time_compare() {
        assert!(same("1234", "1234"));
        assert!(!same("1234", "1235"));
        assert!(!same("123", "1234"));
    }

    #[test]
    fn query_values() {
        assert_eq!(query("/api/cover?t=abc&f=%2Fhome%2Fx.jpg", "f").as_deref(), Some("/home/x.jpg"));
        assert_eq!(query("/api/events", "t"), None);
    }
}

/// Luz ON AIR (Shelly u otro aparato): llama a una dirección web de la red local.
#[tauri::command]
pub async fn http_ping(url: String) -> Result<u16, String> {
    let u = url.trim().to_string();
    if !(u.starts_with("http://") || u.starts_with("https://")) {
        return Err("La dirección debe empezar por http://".into());
    }
    tauri::async_runtime::spawn_blocking(move || ping_with_auth(&u))
    .await
    .map_err(|e| e.to_string())?
}

/// Saca «usuario:contraseña@» de la dirección (si lo lleva).
fn split_userinfo(url: &str) -> (String, Option<(String, String)>) {
    let Some((scheme, rest)) = url.split_once("://") else { return (url.to_string(), None) };
    let host_end = rest.find('/').unwrap_or(rest.len());
    let (auth_host, path) = rest.split_at(host_end);
    match auth_host.rsplit_once('@') {
        Some((info, host)) => {
            let (user, pass) = info.split_once(':').unwrap_or((info, ""));
            let dec = |v: &str| form_urlencoded::parse(format!("x={v}").as_bytes()).next().map(|(_, v)| v.into_owned()).unwrap_or_default();
            (format!("{scheme}://{host}{path}"), Some((dec(user), dec(pass))))
        }
        None => (url.to_string(), None),
    }
}

fn digest_param<'a>(h: &'a str, key: &str) -> Option<&'a str> {
    let i = h.find(&format!("{key}="))?;
    let v = &h[i + key.len() + 1..];
    if let Some(q) = v.strip_prefix('"') {
        q.split('"').next()
    } else {
        v.split(',').next().map(|x| x.trim())
    }
}

/// Respuesta Digest (RFC 7616, SHA-256: la de las Shelly Gen2/Gen3).
fn digest_header(www: &str, user: &str, pass: &str, uri: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    let algo = digest_param(www, "algorithm").unwrap_or("MD5");
    if !algo.eq_ignore_ascii_case("SHA-256") {
        return None;
    }
    let h = |s: String| -> String { Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect() };
    let realm = digest_param(www, "realm").unwrap_or("");
    let nonce = digest_param(www, "nonce")?;
    let qop_auth = digest_param(www, "qop").map(|q| q.split(',').any(|x| x.trim() == "auth")).unwrap_or(false);
    let ha1 = h(format!("{user}:{realm}:{pass}"));
    let ha2 = h(format!("GET:{uri}"));
    let cnonce = format!("{:016x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0) as u64);
    let nc = "00000001";
    let resp = if qop_auth { h(format!("{ha1}:{nonce}:{nc}:{cnonce}:auth:{ha2}")) } else { h(format!("{ha1}:{nonce}:{ha2}")) };
    let mut out = format!(r#"Digest username="{user}", realm="{realm}", nonce="{nonce}", uri="{uri}", algorithm=SHA-256, response="{resp}""#);
    if qop_auth {
        out.push_str(&format!(r#", qop=auth, nc={nc}, cnonce="{cnonce}""#));
    }
    if let Some(o) = digest_param(www, "opaque") {
        out.push_str(&format!(r#", opaque="{o}""#));
    }
    Some(out)
}

/// GET a un aparato de la red (luz ON AIR…). Si tiene contraseña, va en la dirección:
/// `http://admin:clave@IP/…` (Shelly Gen2/Gen3: Digest SHA-256; Gen1 y otros: Basic).
fn ping_with_auth(url: &str) -> Result<u16, String> {
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(4)).build();
    let (clean, cred) = split_userinfo(url);
    let fail = |e: ureq::Error| match e {
        ureq::Error::Status(401, _) if cred.is_none() => {
            "El aparato tiene contraseña: ponla en la dirección, así: http://admin:TU_CLAVE@IP/…".to_string()
        }
        ureq::Error::Status(401, _) => "Contraseña incorrecta (el usuario de las Shelly es «admin»)".to_string(),
        ureq::Error::Status(code, _) => format!("El aparato respondió {code}"),
        e => format!("Sin respuesta: {e}"),
    };
    match agent.get(&clean).call() {
        Ok(r) => Ok(r.status()),
        Err(ureq::Error::Status(401, resp)) => {
            let Some((user, pass)) = cred.clone() else { return Err(fail(ureq::Error::Status(401, resp))) };
            let www = resp.header("www-authenticate").unwrap_or("").to_string();
            let auth = if www.to_ascii_lowercase().starts_with("digest") {
                let path = clean.splitn(4, '/').nth(3).map(|p| format!("/{p}")).unwrap_or_else(|| "/".into());
                digest_header(&www, &user, &pass, &path).ok_or("El aparato pide una contraseña de un tipo que OmniCaster no sabe usar".to_string())?
            } else {
                use base64::Engine;
                format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}")))
            };
            agent.get(&clean).set("Authorization", &auth).call().map(|r| r.status()).map_err(fail)
        }
        Err(e) => Err(fail(e)),
    }
}

/// Cartel ON AIR a pantalla completa (se enciende con los micros / HABLAR).
const ONAIR_HTML: &str = r#"<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<title>ON AIR</title><style>
html,body{margin:0;height:100%;background:#0a0a0a;overflow:hidden;font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif}
#s{position:fixed;inset:0;display:grid;place-items:center;transition:background .25s}
#t{font-size:min(19vw,42vh);white-space:nowrap;font-weight:900;letter-spacing:.04em;color:#2a1212;border:min(1.6vw,3vh) solid #2a1212;border-radius:min(4vw,6vh);
padding:0 .25em;line-height:1.15;transition:all .25s;user-select:none}
body.on #s{background:#1a0000}
body.on #t{color:#ff2a2a;border-color:#ff2a2a;text-shadow:0 0 .12em #ff0000,0 0 .4em #ff000088;box-shadow:0 0 .3em #ff000066,inset 0 0 .3em #ff000044}
#m{position:fixed;left:0;right:0;bottom:10px;text-align:center;color:#555;font-size:13px}
form{position:fixed;inset:0;display:none;place-items:center;background:#0a0a0a}
form div{display:flex;gap:8px}input,button{font-size:22px;padding:10px 14px;border-radius:10px;border:1px solid #333;background:#151515;color:#eee}
</style></head><body><div id="s"><div id="t">ON AIR</div></div><div id="m"></div>
<form id="f"><div><input id="p" type="password" inputmode="numeric" placeholder="PIN"><button>Entrar</button></div></form>
<script>
const q=new URLSearchParams(location.search);let pin=q.get("pin")||localStorage.getItem("onair.pin")||"";
const f=document.getElementById("f"),m=document.getElementById("m");
f.onsubmit=e=>{e.preventDefault();pin=document.getElementById("p").value.trim();localStorage.setItem("onair.pin",pin);f.style.display="none";};
if(!pin)f.style.display="grid";
let wake=null;async function keep(){try{wake=await navigator.wakeLock.request("screen")}catch{}}keep();document.addEventListener("visibilitychange",()=>document.visibilityState==="visible"&&keep());
async function tick(){if(!pin)return setTimeout(tick,1000);try{const r=await fetch("/api/onair?pin="+encodeURIComponent(pin),{cache:"no-store"});
if(r.status===401){localStorage.removeItem("onair.pin");pin="";f.style.display="grid";m.textContent="PIN incorrecto";}
else{const j=await r.json();document.body.classList.toggle("on",!!j.on);m.textContent="";localStorage.setItem("onair.pin",pin);}}
catch{m.textContent="Sin conexión con Studio";}setTimeout(tick,400)}tick();
</script></body></html>"#;

#[cfg(test)]
mod auth_tests {
    use super::*;

    #[test]
    fn userinfo_and_digest() {
        let (u, c) = split_userinfo("http://admin:cla%40ve@10.10.2.85/rpc/Light.Set?id=0&on=true");
        assert_eq!(u, "http://10.10.2.85/rpc/Light.Set?id=0&on=true");
        assert_eq!(c, Some(("admin".into(), "cla@ve".into())));
        assert_eq!(split_userinfo("http://10.0.0.1/x").1, None);
        let www = r#"Digest qop="auth", realm="shellydimmerg3-dcb4d9d50f74", nonce="1734800000", algorithm=SHA-256"#;
        let h = digest_header(www, "admin", "x", "/rpc/Light.Set?id=0&on=true").unwrap();
        assert!(h.starts_with(r#"Digest username="admin", realm="shellydimmerg3-dcb4d9d50f74", nonce="1734800000""#), "{h}");
        assert!(h.contains("qop=auth") && h.contains("algorithm=SHA-256"));
    }
}
