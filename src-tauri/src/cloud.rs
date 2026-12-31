//! Unión a un maestro en la nube (omnicaster-cloud).
//!
//! El archivo de alta (.omnicaster) que da el panel del maestro se guarda en
//! `<datos>/maestro.json`. Su token es la llave de este equipo: no va en los
//! ajustes (que se exportan en las copias de seguridad), va aparte.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::AppState;

const FILE: &str = "maestro.json";

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Named {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub role: String,
}

/// Archivo de alta tal como lo da el maestro.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct JoinFile {
    pub omnicaster: String,
    pub v: u32,
    pub api: String,
    pub station: Named,
    pub node: Named,
    pub token: String,
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE)
}

/// Datos de la unión (None = este equipo no está unido a un maestro).
pub fn read_join(data_dir: &Path) -> Option<JoinFile> {
    read(data_dir)
}

fn read(data_dir: &Path) -> Option<JoinFile> {
    let text = std::fs::read_to_string(path(data_dir)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Comprueba que es un archivo de alta válido.
pub fn parse_join(text: &str) -> Result<JoinFile, String> {
    let j: JoinFile = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|_| "No es un archivo de alta de OmniCaster (.omnicaster)".to_string())?;
    if j.omnicaster != "join" || j.v != 1 {
        return Err("Este archivo no es de alta o es de una versión que esta OmniCaster no entiende".into());
    }
    let api = j.api.trim().trim_end_matches('/');
    if !(api.starts_with("https://") || api.starts_with("http://localhost") || api.starts_with("http://127.")) {
        return Err("La dirección del maestro no es segura (tiene que ser https)".into());
    }
    if !j.token.starts_with("ocn_") || j.node.id.is_empty() || j.station.id.is_empty() {
        return Err("El archivo de alta está incompleto".into());
    }
    Ok(JoinFile { api: api.to_string(), ..j })
}

/// Datos de la unión (con el token: la interfaz lo usa para conectarse).
#[tauri::command]
pub fn cloud_get(state: State<'_, AppState>) -> Option<JoinFile> {
    read(&state.data_dir)
}

/// Une este equipo al maestro con su archivo de alta.
#[tauri::command]
pub fn cloud_join(state: State<'_, AppState>, file: String) -> Result<JoinFile, String> {
    let meta = std::fs::metadata(&file).map_err(|e| format!("No se pudo abrir el archivo: {e}"))?;
    if meta.len() > 64 * 1024 {
        return Err("No es un archivo de alta de OmniCaster (.omnicaster)".into());
    }
    let text = std::fs::read_to_string(&file).map_err(|e| format!("No se pudo leer el archivo: {e}"))?;
    save_join(&state.data_dir, &text)
}

fn save_join(data_dir: &Path, text: &str) -> Result<JoinFile, String> {
    let j = parse_join(text)?;
    let body = serde_json::to_string_pretty(&j).map_err(|e| e.to_string())?;
    std::fs::write(path(data_dir), body).map_err(|e| format!("No se pudo guardar: {e}"))?;
    crate::crashlog::note(&format!("Unido al maestro {} como «{}»", j.api, j.node.name));
    Ok(j)
}

// ---- Unirse con un código: este equipo lo enseña y se acepta en el panel de la nube

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PairCode {
    pub api: String,
    pub code: String,
    pub secret: String,
    pub expires_in: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PairPoll {
    /// "pending", "approved", "rejected" o "expired"
    pub state: String,
    pub join: Option<JoinFile>,
}

/// «cloud.ngradio.es» → «https://cloud.ngradio.es» (siempre https, salvo pruebas locales).
fn clean_api(raw: &str) -> Result<String, String> {
    let t = raw.trim().trim_end_matches('/');
    let host = t.trim_start_matches("https://").trim_start_matches("http://").split('/').next().unwrap_or("");
    if host.is_empty() || host.contains(char::is_whitespace) {
        return Err("Escribe la dirección de la nube (p. ej. cloud.ngradio.es)".into());
    }
    let local = host.starts_with("localhost") || host.starts_with("127.");
    Ok(format!("{}://{host}", if local { "http" } else { "https" }))
}

fn post(url: &str, body: serde_json::Value) -> Result<serde_json::Value, String> {
    let read = |r: ureq::Response| r.into_string().ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok());
    match ureq::post(url).timeout(std::time::Duration::from_secs(15)).set("content-type", "application/json").send_string(&body.to_string()) {
        Ok(r) => read(r).ok_or_else(|| "Esa dirección no es de una nube de OmniCaster".to_string()),
        Err(ureq::Error::Status(c, r)) => Err(read(r)
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
            .unwrap_or_else(|| format!("La nube ha respondido con un error ({c})"))),
        Err(_) => Err("No hay conexión con la nube. Comprueba la red y la dirección".into()),
    }
}

pub fn machine_name() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "OmniCaster".into())
}

fn pair_start(api: &str) -> Result<PairCode, String> {
    let api = clean_api(api)?;
    let kind = if cfg!(target_os = "linux") { "quiosco" } else { "estudio" };
    let v = post(&format!("{api}/v1/pair/start"), serde_json::json!({ "name": machine_name(), "kind": kind }))?;
    let p: PairCode = serde_json::from_value(v).map_err(|e| e.to_string())?;
    if p.code.is_empty() || p.secret.is_empty() {
        return Err("Esa dirección no es de una nube de OmniCaster".into());
    }
    Ok(PairCode { api, ..p })
}

fn pair_poll(data_dir: &Path, p: &PairCode) -> Result<PairPoll, String> {
    let v = post(&format!("{}/v1/pair/poll", clean_api(&p.api)?), serde_json::json!({ "code": p.code, "secret": p.secret }))?;
    let state = v.get("state").and_then(|s| s.as_str()).unwrap_or("pending").to_string();
    let join = match v.get("join") {
        Some(j) if state == "approved" => Some(save_join(data_dir, &j.to_string())?),
        _ => None,
    };
    Ok(PairPoll { state, join })
}

/// Pide un código a la nube.
#[tauri::command]
pub async fn cloud_pair_start(api: String) -> Result<PairCode, String> {
    tauri::async_runtime::spawn_blocking(move || pair_start(&api)).await.map_err(|e| e.to_string())?
}

/// ¿Lo han aceptado ya? Al aceptarse, este equipo queda unido.
#[tauri::command]
pub async fn cloud_pair_poll(state: State<'_, AppState>, pair: PairCode) -> Result<PairPoll, String> {
    let dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || pair_poll(&dir, &pair)).await.map_err(|e| e.to_string())?
}

/// Deja el maestro (borra la llave de este equipo).
#[tauri::command]
pub fn cloud_leave(state: State<'_, AppState>) -> Result<(), String> {
    crate::cloudsync::forget(&state.data_dir);
    match std::fs::remove_file(path(&state.data_dir)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Emparejado completo contra una nube de mentira.
    #[test]
    fn joins_with_a_code() {
        let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = srv.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            let mut polls = 0;
            for mut r in srv.incoming_requests() {
                let mut b = String::new();
                let _ = r.as_reader().read_to_string(&mut b);
                let body = if r.url() == "/v1/pair/start" {
                    r#"{"code":"K7P-4QX","secret":"s","expiresIn":900,"panel":"x"}"#.to_string()
                } else {
                    assert!(b.contains("K7P-4QX") && b.contains("\"s\""));
                    polls += 1;
                    if polls == 1 { r#"{"state":"pending","expiresIn":800}"#.into() } else {
                        format!(r#"{{"state":"approved","join":{{"omnicaster":"join","v":1,"api":"http://127.0.0.1:{port}","station":{{"id":"s1","name":"NGRADIO"}},"node":{{"id":"n1","name":"quiosco","role":"studio"}},"token":"ocn_x"}}}}"#)
                    }
                };
                let _ = r.respond(tiny_http::Response::from_string(body));
            }
        });
        let dir = std::env::temp_dir().join(format!("oc-pair-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = pair_start(&format!("127.0.0.1:{port}")).unwrap();
        assert_eq!((p.code.as_str(), p.expires_in), ("K7P-4QX", 900));
        assert_eq!(pair_poll(&dir, &p).unwrap().state, "pending");
        assert!(read_join(&dir).is_none());
        assert_eq!(pair_poll(&dir, &p).unwrap().state, "approved");
        assert_eq!(read_join(&dir).unwrap().node.role, "studio");
        assert_eq!(clean_api(" cloud.ngradio.es/ ").unwrap(), "https://cloud.ngradio.es");
        assert_eq!(clean_api("http://cloud.ngradio.es/x").unwrap(), "https://cloud.ngradio.es");
        assert!(clean_api("").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }


    #[test]
    fn valid_join_file() {
        let t = r#"{"omnicaster":"join","v":1,"api":"https://cloud.ngradio.es/","station":{"id":"s1","name":"NGRADIO"},"node":{"id":"n1","name":"Estudio","role":"main"},"token":"ocn_x"}"#;
        let j = parse_join(t).unwrap();
        assert_eq!(j.api, "https://cloud.ngradio.es");
        assert_eq!(j.node.role, "main");
        assert!(parse_join(&t.replace("https://", "http://")).is_err());
        assert!(parse_join("hola").is_err());
    }
}

#[cfg(test)]
pub(crate) fn write_test_join(data_dir: &Path, api: &str, token: &str) {
    let j = JoinFile { api: api.into(), token: token.into(), ..Default::default() };
    std::fs::create_dir_all(path(data_dir).parent().unwrap()).unwrap();
    std::fs::write(path(data_dir), serde_json::to_string(&j).unwrap()).unwrap();
}
