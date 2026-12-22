//! Ajustes del receptor (`<datos>/receptor.json`) y su credencial.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Named {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub role: String,
}

/// Archivo de alta (.omnicaster) que da el panel del maestro para un receptor.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Join {
    pub omnicaster: String,
    pub v: u32,
    pub api: String,
    pub station: Named,
    pub node: Named,
    pub token: String,
}

/// Conexión a mano (sin maestro): para probar o si no hay credencial.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Manual {
    pub host: String,
    pub port: u16,
    pub latency_ms: u32,
    pub passphrase: String,
}

impl Default for Manual {
    fn default() -> Self {
        Self { host: String::new(), port: 9710, latency_ms: 500, passphrase: String::new() }
    }
}

/// «Ahora suena» en archivos (para OBS, RDS, webs…): un .txt con la plantilla
/// y la carátula con el mismo nombre.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct NowFile {
    pub enabled: bool,
    /// Carpeta de destino
    pub folder: String,
    /// Nombre sin extensión (currentsong → currentsong.txt / .jpg)
    pub name: String,
    /// Plantilla del texto (%ARTIST% - %TITLE%…)
    pub template: String,
    /// "jpg", "png" o "none"
    pub cover: String,
}

impl Default for NowFile {
    fn default() -> Self {
        Self { enabled: false, folder: String::new(), name: "currentsong".into(), template: "%ARTIST% - %TITLE%".into(), cover: "jpg".into() }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    /// Credencial del maestro (None = sin dar de alta)
    pub join: Option<Join>,
    /// Usar la conexión a mano en vez de la del maestro
    pub use_manual: bool,
    pub manual: Manual,
    /// Señal del estudio elegida (id de la emisión SRT); vacía = la primera activa
    pub offer_id: String,
    /// Tarjeta de salida (nombre); vacía = la predeterminada de Windows
    pub device: String,
    /// Respaldo (antiguo, una sola fuente): se pasa a `backups` al cargar
    #[serde(skip_serializing_if = "String::is_empty")]
    pub backup: String,
    /// Fuentes de respaldo por orden de preferencia: archivo, carpeta o URL.
    /// Si una falla, entra la siguiente; el respaldo del estudio va al final.
    pub backups: Vec<String>,
    /// Nivel de salida en dB (-24 a +6)
    pub gain_db: f32,
    /// Arrancar con Windows
    pub autostart: bool,
    /// Archivos con lo que suena
    pub now_file: NowFile,
    /// Procesado para el emisor FM (L/R procesado o MPX con RDS)
    pub fm: crate::fm::FmConfig,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            join: None,
            use_manual: false,
            manual: Manual::default(),
            offer_id: String::new(),
            device: String::new(),
            backup: String::new(),
            backups: Vec::new(),
            gain_db: 0.0,
            autostart: true,
            now_file: NowFile::default(),
            fm: crate::fm::FmConfig::default(),
        }
    }
}

fn path(dir: &Path) -> PathBuf {
    dir.join("receptor.json")
}

pub fn load(dir: &Path) -> Config {
    let mut c: Config = std::fs::read_to_string(path(dir)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let old = std::mem::take(&mut c.backup);
    if c.backups.is_empty() && !old.trim().is_empty() {
        c.backups.push(old.trim().to_string());
    }
    c.backups.retain(|b| !b.trim().is_empty());
    c
}

pub fn save(dir: &Path, c: &Config) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let body = serde_json::to_string_pretty(c).map_err(|e| e.to_string())?;
    let tmp = dir.join("receptor.json.part");
    std::fs::write(&tmp, body).map_err(|e| format!("No se pudo guardar: {e}"))?;
    std::fs::rename(&tmp, path(dir)).map_err(|e| format!("No se pudo guardar: {e}"))
}

/// Comprueba la credencial: tiene que ser un alta de receptor de un maestro https.
pub fn parse_join(text: &str) -> Result<Join, String> {
    let j: Join = serde_json::from_str(text.trim().trim_start_matches('\u{feff}'))
        .map_err(|_| "No es una credencial de OmniCaster (archivo .omnicaster del maestro)".to_string())?;
    if j.omnicaster != "join" || j.v != 1 {
        return Err("No es una credencial de alta, o es de una versión que este receptor no entiende".into());
    }
    let api = j.api.trim().trim_end_matches('/').to_string();
    if !(api.starts_with("https://") || api.starts_with("http://localhost") || api.starts_with("http://127.")) {
        return Err("La dirección del maestro no es segura (tiene que ser https)".into());
    }
    if !j.token.starts_with("ocn_") || j.node.id.is_empty() || j.station.id.is_empty() {
        return Err("La credencial está incompleta".into());
    }
    if j.node.role != "receptor" {
        return Err("Esta credencial es de un equipo de estudio, no de un receptor. En el panel del maestro, da de alta un equipo de tipo «Receptor SRT».".into());
    }
    Ok(Join { api, ..j })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_must_be_a_receptor() {
        let ok = r#"{"omnicaster":"join","v":1,"api":"https://cloud.ngradio.es/","station":{"id":"s1","name":"NGRADIO"},"node":{"id":"n1","name":"Antena Málaga","role":"receptor"},"token":"ocn_x"}"#;
        let j = parse_join(ok).unwrap();
        assert_eq!(j.api, "https://cloud.ngradio.es");
        assert!(parse_join(&ok.replace("receptor", "main")).unwrap_err().contains("receptor"));
        assert!(parse_join(&ok.replace("https://", "http://")).is_err());
        assert!(parse_join("hola").is_err());
    }
}
