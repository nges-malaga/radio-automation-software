//! Permiso para emitir (OmniCaster Cloud).
//!
//! La dirección y las claves del servidor de la emisora viven en la nube. Una
//! salida marcada «la da la nube» no las tiene: al emitir se piden aquí y solo
//! las recibe el equipo que tiene la antena. Los demás quedan en espera.
//!
//!   POST {api}/v1/node/emision  {equipo, os, app, quiere, sale}
//!     -> {activa, permiso, datos?: {audio: {host, port, passphrase, latencyMs} | null, video: {url} | null}, emite}
//!
//! Regla de oro: **un fallo de la nube nunca corta la emisión**. Solo se para
//! si la nube contesta, con todas las letras, que la antena la tiene otro.
//! Para poder volver tras un reinicio con la nube caída, el que tiene la antena
//! guarda los datos en este equipo (en Windows, cifrados para este usuario) y
//! los borra al perderla.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

const FILE: &str = "emision.bin";
const CADA: Duration = Duration::from_secs(10);
/// Tras parar, los datos aguantan este rato: «Aplicar cambios» para y arranca.
const SUELTA: Duration = Duration::from_secs(25);
/// Sin nube al arrancar: fallos seguidos antes de usar lo guardado, y cuánto vale.
const FALLOS: u32 = 3;
const CADUCA_SECS: u64 = 12 * 3600;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Audio {
    pub host: String,
    pub port: u16,
    pub passphrase: String,
    pub latency_ms: u32,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Video {
    pub url: String,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Datos {
    pub audio: Option<Audio>,
    pub video: Option<Video>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct Respuesta {
    activa: bool,
    permiso: bool,
    datos: Option<Datos>,
    emite: String,
}

/// Cómo ha ido la pregunta a la nube.
enum Vuelta {
    Contesta(Respuesta),
    /// La nube dice que este equipo no puede (dado de baja, papel sin emisión)
    Niega(String),
    /// Sin red, tiempo agotado, error del servidor…: no se sabe
    Falla(String),
}

/// Lo que hay que hacer con las salidas.
#[derive(Debug, PartialEq, Default)]
struct Accion {
    para: Vec<String>,
    arranca: Vec<String>,
}

#[derive(Default)]
struct Estado {
    /// Salidas que piden emitir con los datos de la nube («icecast:…», «video:…»)
    quiere: BTreeSet<String>,
    datos: Option<Datos>,
    soltado: Option<Instant>,
    fallos: u32,
    /// Por qué espera (para la ventana)
    motivo: String,
}

impl Estado {
    fn vale(&self) -> Option<&Datos> {
        if self.soltado.map(|t| t.elapsed() > SUELTA).unwrap_or(false) {
            return None;
        }
        self.datos.as_ref()
    }

    /// `preguntaba`: si al preguntar quería emitir. `guardado`: lo del disco, si vale.
    fn aplica(&mut self, v: Vuelta, preguntaba: bool, guardado: impl FnOnce() -> Option<Datos>) -> Accion {
        let todas = || self.quiere.iter().cloned().collect::<Vec<_>>();
        match v {
            // Se dijo «ya no quiero»: la respuesta no quita nada (puede haber vuelto a pedirlo)
            Vuelta::Contesta(_) if !preguntaba => Accion::default(),
            Vuelta::Contesta(r) if r.activa && r.permiso && r.datos.is_some() => {
                let ids = todas();
                self.fallos = 0;
                self.motivo.clear();
                let nuevos = r.datos.unwrap_or_default();
                match self.datos.replace(nuevos.clone()) {
                    Some(antes) if antes == nuevos => Accion::default(),
                    // Cambió el servidor o la clave: se rearranca con lo nuevo
                    Some(_) => Accion { para: ids.clone(), arranca: ids },
                    None => Accion { para: vec![], arranca: ids },
                }
            }
            Vuelta::Contesta(r) => {
                self.fallos = 0;
                self.quita(if !r.activa {
                    "Falta poner los datos del servidor en Cloud (SRT y relevo › Permiso para emitir)".to_string()
                } else if r.emite.is_empty() {
                    "La nube no le da la antena a este equipo".to_string()
                } else {
                    format!("La antena la tiene «{}»", r.emite)
                })
            }
            Vuelta::Niega(e) => self.quita(e),
            Vuelta::Falla(e) => {
                self.fallos = self.fallos.saturating_add(1);
                if self.datos.is_some() || !preguntaba {
                    return Accion::default(); // sigue como estaba
                }
                if self.fallos >= FALLOS {
                    if let Some(d) = guardado() {
                        self.datos = Some(d);
                        self.motivo.clear();
                        return Accion { para: vec![], arranca: todas() };
                    }
                }
                self.motivo = format!("Sin respuesta de la nube ({e}); se sigue intentando");
                Accion::default()
            }
        }
    }

    fn quita(&mut self, motivo: String) -> Accion {
        self.motivo = motivo;
        let tenia = self.datos.take().is_some();
        Accion { para: if tenia { self.quiere.iter().cloned().collect() } else { vec![] }, arranca: vec![] }
    }
}

static EST: Mutex<Option<Estado>> = Mutex::new(None);
/// Vueltas pedidas ya (sin esperar a los 10 s)
static TOQUES: Mutex<u64> = Mutex::new(0);
static TIMBRE: Condvar = Condvar::new();

fn con<R>(f: impl FnOnce(&mut Estado) -> R) -> R {
    let mut g = EST.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(Estado::default))
}
fn despierta() {
    *TOQUES.lock().unwrap_or_else(|e| e.into_inner()) += 1;
    TIMBRE.notify_all();
}

/// Se pide emitir (o se deja de pedir): `del_grupo` dice qué salidas toca esta orden.
pub fn cambia(del_grupo: impl Fn(&str) -> bool, piden: Vec<String>) {
    let cambio = con(|e| {
        let antes = e.quiere.clone();
        e.quiere.retain(|id| !del_grupo(id));
        e.quiere.extend(piden);
        if e.quiere.is_empty() {
            if !antes.is_empty() {
                e.soltado = Some(Instant::now());
            }
        } else {
            if e.vale().is_none() {
                e.datos = None;
            }
            e.soltado = None;
        }
        antes != e.quiere
    });
    if cambio {
        despierta();
    }
}

/// Los datos, si este equipo tiene la antena.
pub fn datos() -> Option<Datos> {
    con(|e| e.vale().cloned())
}
pub fn motivo() -> String {
    con(|e| if e.motivo.is_empty() { "Pidiendo la antena a la nube…".to_string() } else { e.motivo.clone() })
}

// ---------------------------------------------------------------- equipo

/// Identifica a este ordenador, no a su alta: si se copia la carpeta de datos a
/// otro, los dos comparten alta pero no pueden tener la antena a la vez.
pub fn equipo(dir: &Path) -> String {
    use sha2::{Digest, Sha256};
    static ID: Mutex<String> = Mutex::new(String::new());
    let mut g = ID.lock().unwrap_or_else(|e| e.into_inner());
    if g.is_empty() {
        let mut base = maquina();
        if base.is_empty() {
            // Sin identificador del sistema: uno al azar, guardado
            let p = dir.join("equipo.id");
            base = std::fs::read_to_string(&p).unwrap_or_default().trim().to_string();
            if base.len() < 16 {
                base = uuid::Uuid::new_v4().simple().to_string();
                let _ = std::fs::write(&p, &base);
            }
        }
        *g = Sha256::digest(format!("omnicaster-equipo:{base}").as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
    }
    g.clone()
}

#[cfg(windows)]
fn maquina() -> String {
    use std::os::windows::process::CommandExt;
    let guid = std::process::Command::new("reg")
        .args(["query", r"HKLM\SOFTWARE\Microsoft\Cryptography", "/v", "MachineGuid", "/reg:64"])
        .creation_flags(0x0800_0000)
        .output()
        .ok()
        .and_then(|o| String::from_utf8_lossy(&o.stdout).split_whitespace().last().map(str::to_string))
        .filter(|s| s.len() >= 32)
        .unwrap_or_default();
    if guid.is_empty() { guid } else { format!("{guid}:{}", std::env::var("COMPUTERNAME").unwrap_or_default()) }
}
#[cfg(target_os = "linux")]
fn maquina() -> String {
    let id = std::fs::read_to_string("/etc/machine-id").unwrap_or_default().trim().to_string();
    if id.is_empty() { id } else { format!("{id}:{}", std::fs::read_to_string("/etc/hostname").unwrap_or_default().trim()) }
}
#[cfg(not(any(windows, target_os = "linux")))]
fn maquina() -> String {
    String::new()
}

const SISTEMA: &str = if cfg!(windows) { "Windows" } else if cfg!(target_os = "macos") { "Mac" } else { "Linux" };

// ---------------------------------------------------------------- lo guardado

#[derive(Serialize, Deserialize)]
struct Guardado {
    /// Última vez que la nube confirmó la antena (s)
    at: u64,
    node: String,
    datos: Datos,
}

fn ahora() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn guarda(dir: &Path, node: &str, datos: &Datos) {
    let g = Guardado { at: ahora(), node: node.to_string(), datos: datos.clone() };
    let Some(b) = serde_json::to_vec(&g).ok().and_then(|b| sella(&b)) else { return };
    let p = dir.join(FILE);
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let _ = std::fs::remove_file(&p);
        if let Ok(mut f) = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&p) {
            let _ = f.write_all(&b);
        }
    }
    #[cfg(not(unix))]
    let _ = std::fs::write(&p, b);
}
fn lee(dir: &Path, node: &str) -> Option<Datos> {
    let g: Guardado = serde_json::from_slice(&abre(&std::fs::read(dir.join(FILE)).ok()?)?).ok()?;
    let edad = ahora().checked_sub(g.at)?;
    (g.node == node && edad < CADUCA_SECS).then_some(g.datos)
}
fn borra(dir: &Path) {
    let _ = std::fs::remove_file(dir.join(FILE));
}

/// Windows: DPAPI, solo lo abre este usuario en este equipo.
#[cfg(windows)]
fn dpapi(b: &[u8], sellar: bool) -> Option<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
    let entra = CRYPT_INTEGER_BLOB { cbData: b.len() as u32, pbData: b.as_ptr() as *mut u8 };
    let mut sale = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    // SAFETY: los dos bloques viven durante la llamada; la salida la reserva Windows y se libera aquí.
    unsafe {
        let ok = if sellar {
            CryptProtectData(&entra, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut sale)
        } else {
            CryptUnprotectData(&entra, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut sale)
        };
        if ok == 0 || sale.pbData.is_null() {
            return None;
        }
        let v = std::slice::from_raw_parts(sale.pbData, sale.cbData as usize).to_vec();
        LocalFree(sale.pbData as _);
        Some(v)
    }
}
#[cfg(windows)]
fn sella(b: &[u8]) -> Option<Vec<u8>> {
    dpapi(b, true)
}
#[cfg(windows)]
fn abre(b: &[u8]) -> Option<Vec<u8>> {
    dpapi(b, false)
}
#[cfg(not(windows))]
fn sella(b: &[u8]) -> Option<Vec<u8>> {
    Some(b.to_vec())
}
#[cfg(not(windows))]
fn abre(b: &[u8]) -> Option<Vec<u8>> {
    Some(b.to_vec())
}

// ---------------------------------------------------------------- la pregunta

fn pregunta(join: &crate::cloud::JoinFile, equipo: &str, quiere: bool, sale: bool) -> Vuelta {
    let body = serde_json::json!({ "equipo": equipo, "os": SISTEMA, "app": env!("CARGO_PKG_VERSION"), "quiere": quiere, "sale": sale });
    let r = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(8))
        .user_agent(concat!("OmniCaster/", env!("CARGO_PKG_VERSION")))
        .build()
        .post(&format!("{}/v1/node/emision", join.api.trim().trim_end_matches('/')))
        .set("Authorization", &format!("Bearer {}", join.token))
        .set("Content-Type", "application/json")
        .send_string(&body.to_string());
    match r {
        Ok(r) => match r.into_string().ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).filter(|v| v.get("activa").is_some()) {
            Some(v) => serde_json::from_value(v).map(Vuelta::Contesta).unwrap_or_else(|_| Vuelta::Falla("respuesta no válida".into())),
            // Un proxy o una página de aviso no es la nube
            None => Vuelta::Falla("respuesta no válida".into()),
        },
        // Solo cuenta como un «no» si lo dice la nube, con su mensaje (no un cortafuegos)
        Err(ureq::Error::Status(c @ (401 | 403), r)) => match r.into_string().ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).and_then(|v| v["error"].as_str().map(str::to_string)) {
            Some(e) => Vuelta::Niega(format!("La nube no deja emitir a este equipo: {e}")),
            None => Vuelta::Falla(format!("error {c}")),
        },
        Err(ureq::Error::Status(404, _)) => Vuelta::Falla("la nube todavía no da permisos de emisión".into()),
        Err(ureq::Error::Status(c, _)) => Vuelta::Falla(format!("error {c}")),
        Err(_) => Vuelta::Falla("sin conexión".into()),
    }
}

pub fn on_startup(app: AppHandle, dir: &Path) {
    let dir: PathBuf = dir.to_path_buf();
    let _ = std::thread::Builder::new().name("miradio-permiso".into()).spawn(move || {
        let id = equipo(&dir);
        let (mut visto, mut pedia, mut anotado, mut guardado_at) = (0u64, false, String::new(), 0u64);
        loop {
            {
                // Sin nada que pedir se duerme hasta que lo despierten
                let g = TOQUES.lock().unwrap_or_else(|e| e.into_inner());
                let espera = if pedia { CADA } else { Duration::from_secs(3600) };
                let (g, _) = TIMBRE.wait_timeout_while(g, espera, |n| *n == visto).unwrap_or_else(|e| e.into_inner());
                visto = *g;
            }
            let ids: Vec<String> = con(|e| e.quiere.iter().cloned().collect());
            let quiere = !ids.is_empty();
            if !quiere && !pedia {
                continue;
            }
            pedia = quiere;
            let join = crate::cloud::read_join(&dir);
            let node = join.as_ref().map(|j| j.node.id.clone()).unwrap_or_default();
            let sale = app.try_state::<crate::streaming::StreamingState>().map(|s| crate::streaming::saliendo(&s, &ids)).unwrap_or(false);
            let v = match &join {
                Some(j) => pregunta(j, &id, quiere, sale),
                None => Vuelta::Niega("Este equipo no está unido a la nube (Ajustes › Nube)".into()),
            };
            let (accion, datos, motivo) = con(|e| {
                let a = e.aplica(v, quiere, || lee(&dir, &node));
                (a, e.datos.clone(), e.motivo.clone())
            });
            match &datos {
                Some(d) if quiere && (!accion.arranca.is_empty() || ahora().saturating_sub(guardado_at) > 600) && con(|e| e.fallos) == 0 => {
                    guarda(&dir, &node, d);
                    guardado_at = ahora();
                }
                None if quiere && con(|e| e.fallos) == 0 => {
                    borra(&dir);
                    guardado_at = 0;
                }
                _ => {}
            }
            let nota = if datos.is_some() { "con la antena".to_string() } else { motivo };
            if quiere && nota != anotado {
                crate::crashlog::note(&format!("Permiso para emitir: {nota}"));
                anotado = nota;
                let _ = app.emit("emision://cambio", serde_json::json!({ "arranca": accion.arranca }));
            } else if !accion.arranca.is_empty() || !accion.para.is_empty() {
                let _ = app.emit("emision://cambio", serde_json::json!({ "arranca": accion.arranca }));
            }
            // Parar no espera a la ventana: quien pierde la antena calla ya
            if !accion.para.is_empty() && accion.arranca.is_empty() {
                if let Some(s) = app.try_state::<crate::streaming::StreamingState>() {
                    crate::streaming::pon_en_espera(&s, &accion.para);
                }
                let _ = app.emit("emision://cambio", serde_json::json!({ "arranca": [] }));
            }
        }
    });
}

/// La nube avisa de que la antena ha cambiado de manos: se pregunta ya.
#[tauri::command]
pub fn emision_ya() {
    if con(|e| !e.quiere.is_empty()) {
        despierta();
    }
}
#[tauri::command]
pub fn emision_equipo(state: State<'_, crate::AppState>) -> String {
    equipo(&state.data_dir)
}
/// ¿Están puestos en la nube los datos del servidor? (antes de borrar los de aquí)
#[tauri::command]
pub async fn emision_comprueba(state: State<'_, crate::AppState>) -> Result<bool, String> {
    let dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let join = crate::cloud::read_join(&dir).ok_or("Este equipo no está unido a la nube (Ajustes › Nube)")?;
        let quiere = con(|e| !e.quiere.is_empty());
        if quiere {
            return Ok(true);
        }
        match pregunta(&join, &equipo(&dir), false, false) {
            Vuelta::Contesta(r) => Ok(r.activa),
            Vuelta::Niega(e) => Err(e),
            Vuelta::Falla(e) => Err(format!("No se pudo preguntar a la nube: {e}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn datos(clave: &str) -> Datos {
        Datos { audio: Some(Audio { host: "1.2.3.4".into(), port: 9710, passphrase: clave.into(), latency_ms: 500 }), video: None }
    }
    fn si(clave: &str) -> Vuelta {
        Vuelta::Contesta(Respuesta { activa: true, permiso: true, datos: Some(datos(clave)), emite: String::new() })
    }
    fn no() -> Vuelta {
        Vuelta::Contesta(Respuesta { activa: true, permiso: false, datos: None, emite: "Estudio 1".into() })
    }
    fn falla() -> Vuelta {
        Vuelta::Falla("sin conexión".into())
    }
    fn est() -> Estado {
        Estado { quiere: ["icecast:a".to_string(), "video:b".to_string()].into(), ..Default::default() }
    }
    fn ids() -> Vec<String> {
        vec!["icecast:a".into(), "video:b".into()]
    }

    #[test]
    fn con_permiso_arranca_una_vez_y_sin_el_para() {
        let mut e = est();
        assert_eq!(e.aplica(si("k"), true, || None), Accion { para: vec![], arranca: ids() });
        assert_eq!(e.aplica(si("k"), true, || None), Accion::default());
        // Cambia la clave en la nube: se rearranca
        assert_eq!(e.aplica(si("k2"), true, || None), Accion { para: ids(), arranca: ids() });
        assert_eq!(e.aplica(no(), true, || None), Accion { para: ids(), arranca: vec![] });
        assert!(e.datos.is_none() && e.motivo.contains("Estudio 1"));
        assert_eq!(e.aplica(no(), true, || None), Accion::default());
    }

    #[test]
    fn un_fallo_de_la_nube_no_corta_la_emision() {
        let mut e = est();
        e.aplica(si("k"), true, || None);
        for _ in 0..500 {
            assert_eq!(e.aplica(falla(), true, || panic!("no hace falta")), Accion::default());
        }
        assert!(e.vale().is_some());
        // Que la nube lo niegue, sí
        assert_eq!(e.aplica(Vuelta::Niega("baja".into()), true, || None).para, ids());
    }

    #[test]
    fn reinicio_con_la_nube_caida_usa_lo_guardado_y_quien_no_la_tenia_espera() {
        let mut e = est();
        assert_eq!(e.aplica(falla(), true, || Some(datos("k"))), Accion::default());
        assert_eq!(e.aplica(falla(), true, || Some(datos("k"))), Accion::default());
        assert_eq!(e.aplica(falla(), true, || Some(datos("k"))).arranca, ids());
        let mut o = est();
        for _ in 0..50 {
            assert_eq!(o.aplica(falla(), true, || None), Accion::default());
        }
        assert!(o.vale().is_none() && o.motivo.contains("nube"));
    }

    #[test]
    fn la_respuesta_a_ya_no_quiero_no_quita_nada() {
        let mut e = est();
        e.aplica(si("k"), true, || None);
        assert_eq!(e.aplica(no(), false, || None), Accion::default());
        assert!(e.vale().is_some());
        e.soltado = Some(Instant::now() - SUELTA - Duration::from_secs(1));
        assert!(e.vale().is_none());
    }

    #[test]
    fn lo_guardado_vale_para_su_alta_y_un_rato() {
        let dir = std::env::temp_dir().join(format!("omni-permiso-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        guarda(&dir, "n1", &datos("k"));
        assert_eq!(lee(&dir, "n1"), Some(datos("k")));
        assert_eq!(lee(&dir, "otra"), None);
        let viejo = Guardado { at: ahora() - CADUCA_SECS - 1, node: "n1".into(), datos: datos("k") };
        std::fs::write(dir.join(FILE), sella(&serde_json::to_vec(&viejo).unwrap()).unwrap()).unwrap();
        assert_eq!(lee(&dir, "n1"), None);
        borra(&dir);
        assert!(!dir.join(FILE).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Un servidor de mentira que contesta siempre lo mismo.
    fn servidor(estado: &'static str, cuerpo: &'static str) -> crate::cloud::JoinFile {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for s in l.incoming().take(1) {
                let mut s = s.unwrap();
                let mut b = [0u8; 4096];
                let _ = s.read(&mut b);
                let _ = s.write_all(format!("HTTP/1.1 {estado}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{cuerpo}", cuerpo.len()).as_bytes());
            }
        });
        crate::cloud::JoinFile { api: format!("http://127.0.0.1:{port}"), token: "ocn_x".into(), ..Default::default() }
    }

    #[test]
    fn que_cuenta_como_un_no() {
        let v = |e, c| pregunta(&servidor(e, c), "equipo-0000000001", true, false);
        assert!(matches!(v("200 OK", r#"{"activa":true,"permiso":true,"datos":{"audio":{"host":"h","port":9710,"passphrase":"p","latencyMs":500},"video":null}}"#),
            Vuelta::Contesta(Respuesta { permiso: true, datos: Some(Datos { audio: Some(Audio { latency_ms: 500, .. }), video: None }), .. })));
        assert!(matches!(v("200 OK", "<html>portal del hotel</html>"), Vuelta::Falla(_)));
        assert!(matches!(v("200 OK", "{}"), Vuelta::Falla(_)));
        assert!(matches!(v("403 Forbidden", "<html>cortafuegos</html>"), Vuelta::Falla(_)));
        assert!(matches!(v("401 Unauthorized", r#"{"error":"Nodo dado de baja"}"#), Vuelta::Niega(_)));
        assert!(matches!(v("500 X", r#"{"error":"x"}"#), Vuelta::Falla(_)));
        let nadie = crate::cloud::JoinFile { api: "http://127.0.0.1:1".into(), ..Default::default() };
        assert!(matches!(pregunta(&nadie, "equipo-0000000001", true, false), Vuelta::Falla(_)));
    }
}
