//! OmniCaster Receptor SRT: recibe la señal del estudio (por SRT, con la
//! credencial que da el maestro) y la saca por la tarjeta de sonido hacia el
//! emisor FM. Vive en la bandeja del sistema y arranca con Windows.

#![cfg_attr(all(not(debug_assertions), windows), windows_subsystem = "windows")]

mod fm;
mod ntpclock;
mod cloud;
mod config;
mod ffmpeg;
mod player;
mod nowfile;
mod receiver;

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::DialogExt;

use receiver::Receiver;

struct App {
    rx: Arc<Receiver>,
}

/// Ajustes tal como los ve la interfaz (sin el token de la credencial).
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct View {
    has_credential: bool,
    station: String,
    receptor_name: String,
    master: String,
    use_manual: bool,
    manual: config::Manual,
    offer_id: String,
    device: String,
    backups: Vec<String>,
    gain_db: f32,
    autostart: bool,
    now_file: config::NowFile,
    now_vars: Vec<String>,
    fm: fm::FmConfig,
    version: String,
}

fn view(c: &config::Config) -> View {
    View {
        has_credential: c.join.is_some(),
        station: c.join.as_ref().map(|j| j.station.name.clone()).unwrap_or_default(),
        receptor_name: c.join.as_ref().map(|j| j.node.name.clone()).unwrap_or_default(),
        master: c.join.as_ref().map(|j| j.api.clone()).unwrap_or_default(),
        use_manual: c.use_manual,
        manual: c.manual.clone(),
        offer_id: c.offer_id.clone(),
        device: c.device.clone(),
        backups: c.backups.clone(),
        gain_db: c.gain_db,
        autostart: c.autostart,
        now_file: c.now_file.clone(),
        now_vars: nowfile::VARS.iter().map(|s| s.to_string()).collect(),
        fm: c.fm.clone(),
        version: env!("CARGO_PKG_VERSION").into(),
    }
}

#[tauri::command]
fn get_settings(app: State<'_, App>) -> View {
    view(&config::load(&app.rx.dir))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Patch {
    use_manual: Option<bool>,
    manual: Option<config::Manual>,
    offer_id: Option<String>,
    device: Option<String>,
    backups: Option<Vec<String>>,
    gain_db: Option<f32>,
    autostart: Option<bool>,
    now_file: Option<config::NowFile>,
    fm: Option<fm::FmConfig>,
}

#[tauri::command]
fn save_settings(handle: AppHandle, app: State<'_, App>, patch: Patch) -> Result<View, String> {
    let mut c = config::load(&app.rx.dir);
    let before = c.clone();
    if let Some(v) = patch.use_manual { c.use_manual = v; }
    if let Some(v) = patch.manual {
        let k = v.passphrase.trim().chars().count();
        if k > 0 && !(10..=64).contains(&k) {
            return Err("La clave SRT tiene que tener entre 10 y 64 caracteres (o ir vacía)".into());
        }
        c.manual = v;
    }
    if let Some(v) = patch.offer_id { c.offer_id = v; }
    if let Some(v) = patch.device { c.device = v; }
    if let Some(v) = patch.backups {
        let mut list: Vec<String> = Vec::new();
        for b in v.into_iter().map(|b| b.trim().to_string()).filter(|b| !b.is_empty()) {
            if !list.contains(&b) {
                list.push(b);
            }
        }
        c.backups = list;
    }
    if let Some(v) = patch.autostart { c.autostart = v; }
    if let Some(v) = patch.now_file { c.now_file = v; }
    if let Some(mut v) = patch.fm {
        v.rds_pi = v.rds_pi.trim().trim_start_matches("0x").to_ascii_uppercase();
        if v.rds && (v.rds_pi.len() != 4 || u16::from_str_radix(&v.rds_pi, 16).is_err()) {
            return Err("El código PI del RDS son 4 cifras hexadecimales (p. ej. E2A1); lo da la autoridad de telecomunicaciones".into());
        }
        if !["off", "lr", "mpx"].contains(&v.modo.as_str()) {
            v.modo = "off".into();
        }
        v.rds_ps = v.rds_ps.chars().take(8).collect();
        c.fm = v;
    }
    let gain_only = patch.gain_db.is_some();
    if let Some(v) = patch.gain_db { c.gain_db = v.clamp(-24.0, 6.0); }
    config::save(&app.rx.dir, &c)?;
    apply_autostart(&handle, c.autostart);
    // El nivel se cambia en caliente; lo demás rehace la conexión.
    let mut rest = c.clone();
    rest.gain_db = before.gain_db;
    rest.autostart = before.autostart;
    rest.now_file = before.now_file.clone();
    if gain_only {
        if let Some(m) = app.rx.meters.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            m.set_gain_db(c.gain_db);
        }
    }
    if rest != before {
        app.rx.reload();
    }
    Ok(view(&c))
}

fn set_join(app: &App, text: &str) -> Result<View, String> {
    let j = config::parse_join(text)?;
    let mut c = config::load(&app.rx.dir);
    c.join = Some(j);
    c.use_manual = false;
    c.offer_id.clear();
    config::save(&app.rx.dir, &c)?;
    app.rx.reload();
    Ok(view(&c))
}

/// Credencial pegada como texto.
#[tauri::command]
fn set_credential(app: State<'_, App>, text: String) -> Result<View, String> {
    set_join(&app, &text)
}

/// Alta con código: se pide a la nube y se enseña.
#[tauri::command]
async fn pair_start(api: String) -> Result<cloud::PairCode, String> {
    tauri::async_runtime::spawn_blocking(move || cloud::pair_start(&api)).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairPoll {
    state: String,
    view: Option<View>,
}

/// ¿Lo han aceptado ya? Al aceptarse, la credencial se guarda sola.
#[tauri::command]
async fn pair_poll(handle: AppHandle, pair: cloud::PairCode) -> Result<PairPoll, String> {
    let (state, join) = tauri::async_runtime::spawn_blocking(move || cloud::pair_poll(&pair)).await.map_err(|e| e.to_string())??;
    let view = match join {
        // La llave se da una sola vez: si no vale (otro papel), se dice y hay que pedir otro código.
        Some(j) => Some(set_join(&handle.state::<App>(), &j).map_err(|e| format!("!{e}"))?),
        None => None,
    };
    Ok(PairPoll { state, view })
}

/// Credencial desde un archivo .omnicaster.
#[tauri::command]
async fn pick_credential(handle: AppHandle) -> Result<Option<View>, String> {
    let Some(file) = handle.dialog().file().add_filter("Credencial de OmniCaster", &["omnicaster", "json"]).blocking_pick_file() else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    if std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) > 64 * 1024 {
        return Err("No es una credencial de OmniCaster".into());
    }
    let text = std::fs::read_to_string(&path).map_err(|e| format!("No se pudo leer: {e}"))?;
    let app = handle.state::<App>();
    set_join(&app, &text).map(Some)
}

#[tauri::command]
fn clear_credential(app: State<'_, App>) -> Result<View, String> {
    let mut c = config::load(&app.rx.dir);
    c.join = None;
    config::save(&app.rx.dir, &c)?;
    app.rx.reload();
    Ok(view(&c))
}

/// Respaldo: `folder` = carpeta; si no, un archivo.
#[tauri::command]
async fn pick_backup(handle: AppHandle, folder: bool) -> Option<String> {
    let d = handle.dialog().file();
    let picked = if folder {
        d.blocking_pick_folder()
    } else {
        d.add_filter("Audio", &["mp3", "wav", "flac", "m4a", "ogg", "aac", "opus"]).blocking_pick_file()
    };
    picked.and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    available: bool,
    version: String,
    current: String,
    notes: String,
}

/// ¿Hay versión nueva del receptor?
#[tauri::command]
async fn check_update(handle: AppHandle) -> Result<UpdateInfo, String> {
    use tauri_plugin_updater::UpdaterExt;
    let current = env!("CARGO_PKG_VERSION").to_string();
    let up = handle.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| format!("No se pudo comprobar: {e}"))?;
    Ok(match up {
        Some(u) => UpdateInfo { available: true, version: u.version.clone(), current, notes: u.body.clone().unwrap_or_default() },
        None => UpdateInfo { available: false, version: String::new(), current, notes: String::new() },
    })
}

/// Descarga e instala la versión nueva y vuelve a abrir el receptor (corta el
/// audio unos segundos).
#[tauri::command]
async fn install_update(handle: AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let Some(u) = handle.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| format!("No se pudo comprobar: {e}"))? else {
        return Err("Ya está al día".into());
    };
    u.download_and_install(|_, _| {}, || {}).await.map_err(|e| format!("No se pudo instalar: {e}"))?;
    handle.restart();
}

#[tauri::command]
fn devices() -> Vec<String> {
    player::devices()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Live {
    /// false = en la bandeja o minimizada: la ventana no se redibuja
    visible: bool,
    status: receiver::Status,
    /// Picos en dBFS (-90 = nada)
    l: f32,
    r: f32,
    buffer_ms: u32,
    underruns: u32,
}

#[tauri::command]
fn meta(app: State<'_, App>) -> receiver::Meta {
    app.rx.meta()
}

#[tauri::command]
fn live(window: tauri::WebviewWindow, app: State<'_, App>) -> Live {
    let visible = window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false);
    let (l, r, buffer_ms, underruns) = match app.rx.meters.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        Some(m) => {
            let (l, r) = m.take_peaks();
            (l, r, m.buffer_ms.load(std::sync::atomic::Ordering::Relaxed), m.underruns.load(std::sync::atomic::Ordering::Relaxed))
        }
        None => (0.0, 0.0, 0, 0),
    };
    let db = |x: f32| if x <= 1e-5 { -90.0 } else { (20.0 * x.log10()).max(-90.0) };
    Live { visible, status: app.rx.status(), l: db(l), r: db(r), buffer_ms, underruns }
}

fn apply_autostart(handle: &AppHandle, on: bool) {
    let al = handle.autolaunch();
    let is = al.is_enabled().unwrap_or(false);
    if on && !is {
        let _ = al.enable();
    } else if !on && is {
        let _ = al.disable();
    }
}

/// Windows 11: esquinas redondeadas también sin el marco de Windows.
#[cfg(windows)]
fn round_corners(w: &tauri::WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
    if let Ok(hwnd) = w.hwnd() {
        let pref = DWMWCP_ROUND;
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0 as _,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                &pref as *const _ as *const core::ffi::c_void,
                std::mem::size_of_val(&pref) as u32,
            );
        }
    }
}
#[cfg(not(windows))]
fn round_corners(_w: &tauri::WebviewWindow) {}

fn show(handle: &AppHandle) {
    if let Some(w) = handle.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        // Al salir de la bandeja se vuelve a pedir: con la ventana oculta al
        // arrancar, Windows puede no aplicar las esquinas redondeadas.
        round_corners(&w);
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--oculto"])))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            ntpclock::start();
            let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let rx = Receiver::new(dir.clone());
            rx.start();
            app.manage(App { rx });
            let cfg = config::load(&dir);
            apply_autostart(app.handle(), cfg.autostart);

            let open = MenuItem::with_id(app, "abrir", "Abrir el receptor", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "salir", "Salir (deja de recibir)", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::with_id("receptor")
                .tooltip("OmniCaster Receptor")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id().as_ref() {
                    "abrir" => show(app),
                    "salir" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        show(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            if let Some(w) = app.get_webview_window("main") {
                round_corners(&w);
            }
            // Arrancado con Windows: directo a la bandeja.
            if std::env::args().any(|a| a == "--oculto") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            Ok(())
        })
        .on_window_event(|w, e| {
            // Cerrar la ventana no para el receptor: se queda en la bandeja.
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            set_credential,
            pick_credential,
            pair_start,
            pair_poll,
            clear_credential,
            pick_backup,
            devices,
            live,
            meta,
            check_update,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("no se pudo arrancar el receptor");
}
