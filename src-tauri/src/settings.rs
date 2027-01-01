use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use tauri::State;

use crate::AppState;
use crate::library::Track;

const SETTINGS_FILE: &str = "settings.json";
const HISTORY_FILE: &str = "history.json";
const SESSION_FILE: &str = "session.json";
const MAX_HISTORY: usize = 800;

/// Chat de NGRADIO en OmniCaster (usa la direccion y el token de Llamadas).
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatSettings {
    pub enabled: bool,
    pub name: String,
    pub floating: bool,
    pub collapsed: bool,
}

/// Ventana «Mando táctil».
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct TouchSettings {
    pub open: bool,
    /// Pantalla elegida («nombre|x,y»); vacío = donde esté la ventana
    pub monitor: String,
    pub full: bool,
    /// A pantalla completa, el ratón no entra en ella
    pub cursor_wall: bool,
    /// Escucha (PFL): salida propia, o vacío = la misma que Studio
    pub pfl_device_id: String,
}

/// Ventana de video de la emision (pantalla completa en un monitor).
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoScreenSettings {
    pub enabled: bool,
    pub monitor: u32,
    /// "cover" | "logo" | "black"
    pub audio_mode: String,
    /// "program" (lo que suena) o "capture" (la capturadora elegida)
    pub source: String,
    /// Entrada de video que se muestra en la pantalla y se emite por las salidas
    pub capture_input_id: String,
    /// Espejo horizontal solo en la ventana de los locutores
    pub mirror: bool,
    /// Si la capturadora no tiene senal: "program" (lo que suena) o "none" (negro)
    pub capture_fallback: String,
    /// Encierra el raton en el monitor de OmniCaster (Ctrl+Mayus lo libera)
    pub cursor_wall: bool,
    /// La camara sale sola con Habla y se quita al cerrarlo
    pub auto_talk: bool,
    /// Camara fija en el monitor de los locutores (vacio = lo mismo que se emite)
    pub monitor_input_id: String,
    /// Canción sobre la imagen del programa en LIVE: "br" | "bl" | "tr" | "tl" | "off"
    pub song_corner: String,
}

impl Default for VideoScreenSettings {
    fn default() -> Self {
        VideoScreenSettings {
            enabled: false,
            monitor: 1,
            audio_mode: "cover".into(),
            source: "program".into(),
            capture_input_id: String::new(),
            mirror: false,
            capture_fallback: "program".into(),
            cursor_wall: false,
            auto_talk: false,
            monitor_input_id: String::new(),
            song_corner: "br".into(),
        }
    }
}

/// Intros: audios de un bloque especial que suenan sobre el hueco entre el
/// inicio de la cancion y su punto de intro.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct IntroSettings {
    pub enabled: bool,
    /// Bloque con los audios de intro
    pub block_id: String,
    /// "start" (al principio del hueco) o "end" (acabando en el punto de intro)
    pub align: String,
    /// Canciones que deben sonar antes de volver a poner un intro
    pub gap_songs: u32,
    /// Volumen del intro respecto al archivo (dB)
    pub gain_db: f64,
}

impl Default for IntroSettings {
    fn default() -> Self {
        IntroSettings { enabled: false, block_id: String::new(), align: "end".into(), gap_songs: 3, gain_db: 0.0 }
    }
}

/// Plugins VST3: carpetas extra donde buscar y plugins que no interesan.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct VstSettings {
    pub extra_folders: Vec<String>,
    /// Rutas de plugins ocultos en el selector
    pub hidden: Vec<String>,
}

/// Un tipo de medio y su tratamiento. El id "" es la música.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaTypeCfg {
    pub id: String,
    pub label: String,
    /// Color de su etiqueta en las listas (#rrggbb)
    pub color: String,
    /// Transición al terminar: "music" (como la música: TRANSICIÓN de la
    /// barra, con fundido), "constant" (cruce corto de potencia constante)
    /// o "dry" (cambio seco). Los puntos puestos a mano siempre mandan.
    pub transition: String,
    /// Duración del cruce de potencia constante (s)
    pub crossfade: f64,
    /// Sale en la vista Música, OmniCaster Music y Subsonic
    pub in_music: bool,
    /// El AutoDJ lo elige en la rotación general (si no, solo desde listas)
    pub autodj: bool,
    /// Lleva ficha IA de energía (y cuenta en «Sin energía»)
    pub energy: bool,
    /// Se nivela el volumen (normalización) como la música
    pub normalize: bool,
    /// Metadatos al emitirse (vacío = los del archivo), como en los eventos
    pub meta: Option<StreamMeta>,
}

impl Default for MediaTypeCfg {
    fn default() -> Self {
        MediaTypeCfg {
            id: String::new(),
            label: String::new(),
            color: String::new(),
            transition: "music".into(),
            crossfade: 1.0,
            in_music: true,
            autodj: true,
            energy: true,
            normalize: true,
            meta: None,
        }
    }
}

pub fn default_media_types() -> Vec<MediaTypeCfg> {
    let t = |id: &str, label: &str, color: &str, transition: &str, music: bool| MediaTypeCfg {
        id: id.into(),
        label: label.into(),
        color: color.into(),
        transition: transition.into(),
        crossfade: 1.0,
        in_music: music,
        autodj: music,
        energy: music,
        normalize: true,
        meta: None,
    };
    vec![
        t("", "Música", "#5b9cff", "music", true),
        t("jingle", "Jingle", "#ffb84d", "constant", false),
        t("program", "Programa", "#59d98c", "constant", false),
        t("podcast", "Podcast", "#4dd6ff", "music", false),
        t("commercial", "Cuña", "#ff7ab6", "constant", false),
    ]
}

impl Settings {
    /// Tratamiento de un tipo de medio (desconocido o vacío = música).
    pub fn media_rule(&self, id: &str) -> MediaTypeCfg {
        media_rule_in(&self.media_types, id)
    }
}

fn media_rule_in(list: &[MediaTypeCfg], id: &str) -> MediaTypeCfg {
    let id = if id == "music" { "" } else { id };
    list.iter()
        .find(|m| m.id == id)
        .cloned()
        .or_else(|| default_media_types().into_iter().find(|m| m.id == id))
        .or_else(|| list.iter().find(|m| m.id.is_empty()).cloned())
        .unwrap_or_default()
}

/// Tipos de medio vigentes, para los módulos sin ajustes a mano (motor,
/// análisis, nube). Se renueva al leer o guardar los ajustes.
static MEDIA_RULES: std::sync::RwLock<Vec<MediaTypeCfg>> = std::sync::RwLock::new(Vec::new());

pub fn media_rule(id: &str) -> MediaTypeCfg {
    let g = MEDIA_RULES.read().unwrap_or_else(|e| e.into_inner());
    media_rule_in(&g, id)
}

fn set_media_rules(list: &[MediaTypeCfg]) {
    if let Ok(mut g) = MEDIA_RULES.write() {
        if g.as_slice() != list {
            *g = list.to_vec();
        }
    }
}

/// Claves para completar los enlaces de las canciones cuando Odesli no los da.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PlatformApi {
    pub spotify_client_id: String,
    pub spotify_client_secret: String,
    pub youtube_api_key: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub vst: VstSettings,
    /// Linux (quiosco): control remoto por VNC
    pub remote: RemoteSettings,
    /// Control desde el móvil (página web en la red del estudio)
    pub mobile: crate::mobile::MobileConfig,
    /// El mando en un monitor táctil de este equipo
    pub touch: TouchSettings,
    pub fade_seconds: u32,
    /// Al cruzar, la siguiente entra con fundido (subiendo desde cero). Por
    /// defecto entra a volumen completo y solo baja la que sale: así no se
    /// apaga el arranque de las canciones enérgicas.
    pub fade_in_next: bool,
    /// Margen de las tarjetas de sonido (ms): búfer de la tarjeta y colchón de
    /// las secundarias. Más = menos cortes con el equipo cargado, más retardo.
    pub audio_buffer_ms: u32,
    /// Driver ASIO del motor nativo ("" = tarjetas de Windows, WASAPI).
    pub audio_driver: String,
    /// Reproducir la lista automaticamente al abrir la app.
    pub auto_play_on_start: bool,
    /// Al cambiar el título o el artista de una canción, renombrar también
    /// su archivo («Artista - Título.ext»). El enlace se actualiza solo.
    #[serde(default = "yes")]
    pub rename_files: bool,
    /// Pasar a FLAC (sin pérdida) la copia de los WAV que se importan.
    #[serde(default = "yes")]
    pub wav_to_flac: bool,
    /// Qué es este equipo: "broadcast" (emite), "workstation" (puesto de
    /// trabajo: organiza, no emite) o "" (aún sin elegir).
    pub station_mode: String,
    /// Carpeta para la música que se baja de la nube ("" = la de datos)
    pub cloud_media_dir: String,
    /// Catálogo propio de la emisora: dirección ("" = no se usa) y token
    pub catalog_url: String,
    pub catalog_token: String,
    /// Pasar a la siguiente pista (o reanudar) si hay silencio.
    pub silence_detection: bool,
    /// Umbral de silencio en dBFS (RMS).
    pub silence_threshold_db: f32,
    /// Motor de audio: "web" o "native" (beta).
    /// Canciones emitidas que siguen visibles en la lista.
    pub past_visible: u32,
    /// Cuántas canciones ya emitidas se conservan en la lista que suena
    /// (0 = todas). Las más antiguas se quitan de la lista (no de la biblioteca).
    pub keep_played: u32,
    /// Tamaño de la interfaz en % (100 = normal)
    pub ui_scale: u32,
    /// "normal", "alto" o "maximo"
    pub ui_contrast: String,
    /// Tema: "dark", "light" o "system"
    pub ui_theme: String,
    /// Curva de energía del día para el AutoDJ (usa la ficha IA de cada canción).
    pub energy_curve: EnergyCurve,
    /// Tipos de medio (Música, Jingle, Programa…) y cómo se tratan.
    pub media_types: Vec<MediaTypeCfg>,
    /// Idiomas habilitados para clasificar canciones (codigos)
    pub languages: Vec<String>,
    /// Probabilidad (%) de cada idioma en el AutoDJ; "" = sin idioma
    pub language_weights: HashMap<String, f64>,
    /// Avisos GET/POST ante eventos (cambio de cancion, errores...)
    pub notifications: Vec<crate::notify::Notification>,
    /// Intros superpuestos sobre el hueco inicio→intro de las canciones
    pub intros: IntroSettings,
    /// Pisadores (voz en off de la nube); lo interpreta la interfaz
    pub pisadores: serde_json::Value,
    /// Música › Listas: orden y grupos; lo interpreta la interfaz
    pub block_layout: serde_json::Value,
    /// VU de la pantalla principal: "master" o "streaming"
    pub vu_source: String,
    /// Ventana de video de la emision
    pub video_screen: VideoScreenSettings,
    /// Sincronía de la mezcla con la webcam en el vídeo; la lleva la interfaz (avsync.rs)
    pub av_sync: serde_json::Value,
    /// Presets propios de los efectos de la consola
    pub fx_presets: Vec<serde_json::Value>,
    /// Ancho del panel de musica (px); 0 = automatico
    pub left_panel_width: f64,
    /// Chat de NGRADIO
    pub chat: ChatSettings,
    pub audio_engine: String,
    pub api: crate::rbapi::ApiConfig,
    pub autopilot_enabled: bool,
    /// Rellenar la lista cuando queden menos pistas por delante que este numero
    pub autopilot_min_upcoming: u32,
    /// Al rellenar, dejar la lista con este numero de pistas por delante
    pub autopilot_fill_to: u32,
    /// Minutos sin repetir el mismo titulo
    pub repeat_title_minutes: u32,
    /// Minutos sin repetir el mismo artista
    pub repeat_artist_minutes: u32,
    /// Minutos sin repetir la misma pista
    pub repeat_track_minutes: u32,
    /// Evitar dos temas consecutivos del mismo artista en la lista
    pub avoid_consecutive_artist: bool,
    pub master_volume: f32,
    /// Carpeta de musica predefinida (los arrastres se copian ahi).
    /// Vacia = carpeta interna de la app.
    pub music_path: String,
    /// Bloques musicales de los que elige el piloto automatico.
    /// Vacio = toda la biblioteca.
    pub auto_blocks: Vec<String>,
    /// Bloque por defecto del AutoDJ. Vacio = usar auto_blocks o toda la biblioteca.
    pub default_block_id: String,
    /// Modo LIVE: la barra auxiliar muestra el programa seleccionado y sus
    /// metadatos sustituyen a los de la cancion.
    pub live_mode: bool,
    /// Relevo: recibir al estudio físico por SRT y pasarlo al aire
    pub studio_relay: StudioRelay,
    /// Estudio: mandar la señal sola al relevo que publique el maestro
    pub relay_send: bool,
    /// Calidad hacia el relevo: "pcm" (sin pérdida) o "aac"
    pub relay_codec: String,
    /// Archivo de emisión (grabación continua en tramos de 30 min)
    pub broadcast_archive: crate::archive::ArchiveConfig,
    /// Entradas de red (estudios amigos) como canales de la mesa
    pub net_inputs: Vec<serde_json::Value>,
    /// Botón HABLAR del mando: micros que abre, música que baja, cuánto y fundido
    pub talk: Option<serde_json::Value>,
    /// HABLAR activo: lo que había antes (para dejarlo igual al cerrar)
    pub talk_active: Option<serde_json::Value>,
    /// Acciones del control remoto: secuencias de órdenes con nombre
    pub actions: Vec<serde_json::Value>,
    /// Escucha (PFL) del estudio: tarjeta por la que sale
    pub pfl_device_id: String,
    /// La escucha del estudio lleva el máster cuando no hay ningún PFL pulsado
    pub pfl_master: bool,
    /// Programa que esta en antena en modo LIVE.
    pub live_program_id: String,
    /// Programas preparados de antemano.
    pub programs: Vec<Program>,
    /// Archivo "now playing" que se escribe con la cancion que suena.
    /// Vacio = no escribir nada.
    pub now_playing_path: String,
    /// Plantilla del archivo nowplaying. Por defecto "artista - titulo".
    pub now_playing_template: String,
    /// Archivo "live" con el programa en directo. Vacio = en la misma
    /// carpeta que el nowplaying, con el nombre "live.txt".
    pub live_file_path: String,
    /// Plantilla del archivo live. Por defecto "artista - titulo".
    pub live_template: String,
    /// Objetivo de sonoridad integrada para la normalizacion.
    pub target_lufs: f64,
    /// Techo de pico real al aplicar la ganancia de normalizacion.
    pub true_peak_db: f64,
    pub radio_name: String,
    pub slogan: String,
    pub logo_path: String,
    pub campaigns: Vec<Campaign>,
    pub events: Vec<StationEvent>,
    /// Interruptor general de eventos; si esta apagado no se lanza ninguno.
    pub events_enabled: bool,
    pub mixer_channels: Vec<MixerChannel>,
    pub mixer_buses: Vec<MixerBus>,
    /// Entradas y salidas habilitadas para la mesa.
    pub audio_devices: Vec<AudioDeviceSetting>,
    /// Analisis de metadatos con Ollama local.
    pub ai: AiSettings,
    /// Claves de las API de plataformas (enlaces de las canciones). Solo en este equipo.
    pub platform_api: PlatformApi,
    /// Bus cuya señal muestra el VU de salida; vacio = salida general.
    pub monitor_bus_id: String,
    /// Tarjeta de salida del Master; vacio = salida predeterminada.
    pub master_output_device_id: String,
    /// Tarjeta de salida de monitorizacion/preescucha; vacio = predeterminada.
    pub monitor_output_device_id: String,
    pub video: VideoSettings,
    pub streaming: StreamingSettings,
    pub studio_calls: StudioCallsSettings,
    /// Grabación de los directos (la interfaz lo gestiona; aquí solo se guarda)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_record: Option<serde_json::Value>,
    /// Comprobación de presencia en directo («¿Sigues ahí?»)
    pub live_check: Option<serde_json::Value>,
}

/// Programa de emisión preparado con antelacion: tiene titulo, portada y
/// una hora opcional de inicio. En modo LIVE sustituye los metadatos de la
/// canción que suena.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Program {
    pub id: String,
    pub name: String,
    /// Artista / bajada (el "artista" en los metadatos)
    pub subtitle: String,
    /// Metadatos como los de una cancion
    pub album: String,
    pub year: String,
    pub genre: String,
    /// Ruta de la imagen de portada
    pub cover: String,
    /// Imagen 16:9 que se emite en su directo cuando no hay señal de vídeo
    pub image: String,
    /// Hora de inicio prevista ("22:00"); vacio = sin hora
    pub starts_at: String,
    pub enabled: bool,
    /// Lista a la que van las grabaciones de este programa
    pub record_block_id: String,
    /// Horario (días, inicio y fin): dentro no salta «¿Sigues ahí?»
    pub schedules: Vec<ScheduleBlock>,
}

/// Entrada o salida de audio habilitada en Ajustes > Sonido.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioDeviceSetting {
    pub id: String,
    /// "audioinput" o "audiooutput"
    pub kind: String,
    /// Nombre del sistema
    pub label: String,
    /// Alias visible en la mesa; vacio = usar label
    pub name: String,
    pub enabled: bool,
}

/// Analisis de metadatos con un Ollama local.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct AiSettings {
    /// Motor de analisis: "ollama" (servidor local), "opencode" (CLI local) o
    /// "cloud" (servicio compatible con OpenAI).
    pub provider: String,
    /// Direccion del servidor Ollama.
    pub url: String,
    /// Modelo que se usara para clasificar (ollama: "llama3.1:8b";
    /// opencode: "proveedor/modelo"; vacio = el que tenga OpenCode por defecto).
    pub model: String,
    /// Orden para invocar OpenCode; vacio = "opencode".
    pub opencode_path: String,
    /// URL del servicio en la nube compatible con OpenAI; vacio = api.openai.com/v1.
    pub cloud_url: String,
    /// Clave (API key) del servicio en la nube.
    pub cloud_key: String,
    /// Modelo del servicio en la nube (p. ej. "gpt-4o-mini" o
    /// "llama-3.3-70b-versatile" en Groq).
    pub cloud_model: String,
    /// Escuchar el directo (Whisper en este equipo) para que el asistente
    /// de canciones sepa de qué se habla. Gasta procesador.
    pub listen_live: bool,
    /// Rellenar solas (en segundo plano) las fichas IA de las canciones nuevas.
    pub enrich_auto: bool,
    /// Interruptor general de las funciones de IA de este equipo (asistente,
    /// fichas, escucha del directo). Apagado de serie: gastan recursos.
    pub enabled: bool,
    /// No buscar solas sugerencias para la playlist durante el directo
    pub suggest_off: bool,
    /// Transcribir con la tarjeta NVIDIA (descarga aparte, ~457 MB)
    pub whisper_gpu: bool,
}

impl Default for AiSettings {
    fn default() -> Self {
        Self {
            provider: "ollama".to_string(),
            url: "http://127.0.0.1:11434".to_string(),
            model: "llama3.1:8b".to_string(),
            opencode_path: String::new(),
            cloud_url: String::new(),
            cloud_key: String::new(),
            cloud_model: "gpt-4o-mini".to_string(),
            listen_live: false,
            enrich_auto: false,
            enabled: false,
            suggest_off: false,
            whisper_gpu: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct MixerInput {
    /// "app" o "device"
    pub kind: String,
    /// "music", "preview" o "call" cuando kind = "app"
    pub app: String,
    /// Identificador del dispositivo de entrada cuando kind = "device"
    pub device_id: String,
    /// Estereo: par de canales (1 = 1-2, 2 = 3-4...). Mono: canal (0 = mezcla L+R)
    pub channel: u32,
}

impl Default for MixerInput {
    fn default() -> Self {
        Self {
            kind: "app".to_string(),
            app: "music".to_string(),
            device_id: String::new(),
            channel: 0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct MixerOutput {
    /// "bus" o "device"
    pub kind: String,
    /// id del bus o deviceId de la tarjeta; "default" = salida del sistema
    pub id: String,
}

impl Default for MixerOutput {
    fn default() -> Self {
        Self {
            kind: "device".to_string(),
            id: "default".to_string(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct MixerChannel {
    pub id: String,
    pub name: String,
    pub color: String,
    pub input: MixerInput,
    pub output: MixerOutput,
    /// Ganancia de entrada, antes de inserts y del fader.
    pub input_gain_db: f32,
    /// "off", "slow" o "fast"; si no es "off", ignora input_gain_db.
    pub agc: String,
    pub gain_db: f32,
    pub muted: bool,
    /// Puerta de ruido (antes de la ganancia de entrada)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gate: Option<GateSettings>,
    /// Procesador de voz (motor nativo y web)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice: Option<serde_json::Value>,
    pub leveler: LevelerSettings,
    pub compressor: CompressorSettings,
    /// Compresor multibanda (motor nativo)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub multiband: Option<serde_json::Value>,
    /// Maximizador (motor nativo)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maximizer: Option<MaximizerSettings>,
    /// Plugins VST3 (motor nativo), en orden
    pub plugins: Vec<PluginSlot>,
    /// En el grupo que se sincroniza (compensación de latencia de plugins)
    pub sync: bool,
    pub insert: InsertSettings,
    pub pan: f32,
    pub solo: bool,
    /// "", "sum", "left" o "right"
    pub mono_mode: String,
    pub sends: Vec<MixerSend>,
}

impl Default for MixerChannel {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            color: "#4f8cff".to_string(),
            input: MixerInput::default(),
            output: MixerOutput::default(),
            input_gain_db: 0.0,
            agc: "off".to_string(),
            gain_db: 0.0,
            muted: false,
            gate: None,
            voice: None,
            leveler: LevelerSettings::default(),
            compressor: CompressorSettings::default(),
            multiband: None,
            maximizer: None,
            plugins: Vec::new(),
            sync: false,
            insert: InsertSettings::default(),
            pan: 0.0,
            solo: false,
            mono_mode: String::new(),
            sends: Vec::new(),
        }
    }
}

/// Envio de un canal a un bus.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MixerSend {
    pub bus_id: String,
    pub gain_db: f32,
    pub pre: bool,
    pub muted: bool,
}

/// Insert (envio y retorno por tarjetas) de un canal o bus.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct InsertSettings {
    pub enabled: bool,
    pub send_device_id: String,
    pub return_device_id: String,
}

impl Default for InsertSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            send_device_id: String::new(),
            return_device_id: String::new(),
        }
    }
}

/// Nivelador automatico de ganancia de un canal o bus.
/// Un plugin VST3 en un canal o bus.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PluginSlot {
    pub id: String,
    pub path: String,
    pub name: String,
    /// false = bypass (cargado pero sin procesar)
    pub enabled: bool,
    /// Desactivado: ni se carga ni gasta CPU
    #[serde(default)]
    pub off: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct CompressorSettings {
    pub enabled: bool,
    pub threshold_db: f32,
    pub ratio: f32,
    pub attack_ms: f32,
    pub release_ms: f32,
    pub makeup_db: f32,
}

impl Default for CompressorSettings {
    fn default() -> Self {
        Self { enabled: false, threshold_db: -18.0, ratio: 3.0, attack_ms: 10.0, release_ms: 200.0, makeup_db: 0.0 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct LevelerSettings {
    pub enabled: bool,
    /// Sonoridad objetivo (LUFS).
    pub target_lufs: f32,
    /// Maximo de subida (dB), y de bajada si no hay max_cut_db.
    pub max_gain_db: f32,
    /// Maximo de bajada (dB).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_cut_db: Option<f32>,
    /// Umbral del detector (LUFS): por debajo no actua.
    pub detector_db: f32,
    /// "slow" o "fast"
    pub speed: String,
    /// Sin señal: "hold" o "return"
    pub idle: String,
}

impl Default for LevelerSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            target_lufs: -16.0,
            max_gain_db: 9.0,
            max_cut_db: None,
            detector_db: -40.0,
            speed: "slow".to_string(),
            idle: "hold".to_string(),
        }
    }
}

/// Toma de antena del estudio en un equipo de relevo (VPS).
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct StudioRelay {
    pub enabled: bool,
    pub port: u16,
    pub passphrase: String,
    pub latency_ms: u32,
    pub hold_secs: f64,
    pub fade_secs: f64,
    /// Título que se emite mientras manda el estudio
    pub title: String,
}

impl Default for StudioRelay {
    fn default() -> Self {
        Self { enabled: false, port: 9720, passphrase: String::new(), latency_ms: 500, hold_secs: 4.0, fade_secs: 2.0, title: String::new() }
    }
}

/// Maximizador (como el L1): umbral, techo, relajación y ARC.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct MaximizerSettings {
    pub enabled: bool,
    pub threshold_db: f32,
    pub ceiling_db: f32,
    pub release_ms: f32,
    pub auto_release: bool,
    /// "single" o "multi"
    pub mode: String,
    pub profile: String,
}

impl Default for MaximizerSettings {
    fn default() -> Self {
        Self { enabled: false, threshold_db: -6.0, ceiling_db: -1.0, release_ms: 100.0, auto_release: true, mode: "single".to_string(), profile: "radio".to_string() }
    }
}

/// Puerta de ruido de un canal (motor nativo).
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct GateSettings {
    pub enabled: bool,
    pub threshold_db: f32,
    pub range_db: f32,
    pub attack_ms: f32,
    pub hold_ms: f32,
    pub release_ms: f32,
}

impl Default for GateSettings {
    fn default() -> Self {
        Self { enabled: false, threshold_db: -45.0, range_db: 30.0, attack_ms: 1.0, hold_ms: 250.0, release_ms: 300.0 }
    }
}

#[cfg(test)]
mod dyn_settings_tests {
    use super::*;

    #[test]
    fn gate_and_rider_survive_saving() {
        let json = r#"{"id":"c","gate":{"enabled":true,"thresholdDb":-38,"rangeDb":40,"attackMs":0.5,"holdMs":300,"releaseMs":400},
            "leveler":{"enabled":true,"targetLufs":-18,"maxGainDb":6,"maxCutDb":4,"detectorDb":-35,"speed":"fast","idle":"return"}}"#;
        let ch: MixerChannel = serde_json::from_str(json).unwrap();
        let back = serde_json::to_value(&ch).unwrap();
        assert_eq!(back["gate"]["thresholdDb"], -38.0);
        assert_eq!(back["gate"]["enabled"], true);
        assert_eq!(back["leveler"]["detectorDb"], -35.0);
        assert_eq!(back["leveler"]["maxCutDb"], 4.0);
        assert_eq!(back["leveler"]["speed"], "fast");
        assert_eq!(back["leveler"]["idle"], "return");
        // Sin puerta guardada no se inventa una
        let ch: MixerChannel = serde_json::from_str(r#"{"id":"c"}"#).unwrap();
        assert!(serde_json::to_value(&ch).unwrap().get("gate").is_none());
        let ch: MixerChannel = serde_json::from_str(r#"{"id":"c","maximizer":{"enabled":true,"thresholdDb":-7,"ceilingDb":-0.5,"releaseMs":80,"autoRelease":false,"mode":"multi","profile":"urbano"}}"#).unwrap();
        let back = serde_json::to_value(&ch).unwrap();
        assert_eq!(back["maximizer"]["thresholdDb"], -7.0);
        assert_eq!(back["maximizer"]["autoRelease"], false);
        assert_eq!(back["maximizer"]["mode"], "multi");
        assert_eq!(back["maximizer"]["profile"], "urbano");
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct MixerBus {
    pub id: String,
    pub name: String,
    pub color: String,
    pub output_device_id: String,
    pub gain_db: f32,
    pub muted: bool,
    pub leveler: LevelerSettings,
    pub compressor: CompressorSettings,
    /// Compresor multibanda (motor nativo)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub multiband: Option<serde_json::Value>,
    /// Maximizador (motor nativo)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maximizer: Option<MaximizerSettings>,
    /// Plugins VST3 (motor nativo), en orden
    pub plugins: Vec<PluginSlot>,
    pub insert: InsertSettings,
    pub pan: f32,
    pub sends: Vec<MixerSend>,
    /// Salidas adicionales (el bus suena igual por todas)
    pub extra_output_ids: Vec<String>,
}

impl Default for MixerBus {
    fn default() -> Self {
        Self {
            extra_output_ids: Vec::new(),
            id: String::new(),
            name: String::new(),
            color: "#59d98c".to_string(),
            output_device_id: "default".to_string(),
            gain_db: 0.0,
            muted: false,
            leveler: LevelerSettings::default(),
            compressor: CompressorSettings::default(),
            multiband: None,
            maximizer: None,
            plugins: Vec::new(),
            insert: InsertSettings::default(),
            pan: 0.0,
            sends: Vec::new(),
        }
    }
}

/// Una franja de programacion con sus propios dias y horas.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ScheduleBlock {
    pub id: String,
    pub days: Vec<u8>,
    pub times: Vec<String>,
    pub hourly: bool,
    pub minute: u8,
    pub start: String,
    pub end: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Campaign {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub enabled: bool,
    pub days: Vec<u8>,
    pub times: Vec<String>,
    pub hourly: bool,
    pub minute: u8,
    /// Varias franjas; si esta vacio, se usan days/times/hourly/minute.
    pub schedules: Vec<ScheduleBlock>,
    /// Metadatos que se usan al emitir cada spot.
    pub meta: StreamMeta,
    /// Inicio de la campana (fecha y hora local, YYYY-MM-DDTHH:MM).
    pub start_at: String,
    /// Fin de la campana; vacio = permanente.
    pub end_at: String,
    pub track_ids: Vec<String>,
    pub cursor: usize,
    pub last_fired: String,
}

impl Default for Campaign {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            kind: "ads".to_string(),
            enabled: true,
            days: vec![1, 2, 3, 4, 5, 6, 7],
            times: Vec::new(),
            hourly: false,
            minute: 0,
            schedules: Vec::new(),
            meta: StreamMeta::default(),
            start_at: String::new(),
            end_at: String::new(),
            track_ids: Vec::new(),
            cursor: 0,
            last_fired: String::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct StationEvent {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// "auto" = franja de fuente AutoDJ; "insert" = sonido como siguiente
    pub kind: String,
    pub days: Vec<u8>,
    /// Inicio de la franja (auto) o hora de inserción (insert), HH:MM
    pub start: String,
    /// Horas adicionales para eventos sin fin (auto/insert); vacio = usar `start`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub times: Vec<String>,
    /// Varias franjas; si esta vacio, se usan days/start/times/end.
    pub schedules: Vec<ScheduleBlock>,
    /// "block" o "library"
    pub source_kind: String,
    /// id de lista (con "library": toda la biblioteca)
    pub source_id: String,
    pub track_id: String,
    pub max_wait_secs: u32,
    /// "force" o "cancel"
    pub on_timeout: String,
    pub last_fired: String,
    /// "stream": hora de fin (HH:MM)
    pub end: String,
    /// "stream": direccion del audio de internet (o archivo)
    pub stream_url: String,
    /// "stream": fundido de entrada y salida (s)
    pub fade_secs: f64,
    /// "stream": datos que se muestran mientras suena
    pub meta: StreamMeta,
    /// "insert": "fixed" (pista concreta) o "random" (al azar de source_kind/source_id)
    pub track_mode: String,
    /// "random": dias sin repetir la misma pista a la misma hora (0 = sin regla)
    pub no_repeat_slot_days: u32,
    /// "random": dias sin repetir la misma pista en este evento
    pub no_repeat_event_days: u32,
    /// "random": minutos sin elegir pistas que hayan sonado en antena
    pub no_repeat_air_mins: u32,
    /// "random": pistas elegidas (para las reglas de repeticion)
    pub pick_log: Vec<PickEntry>,
    /// Franja AutoDJ: al entrar, quitar lo que queda por sonar de la lista
    pub clear_list: bool,
}

/// Una pista elegida al azar por un evento.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PickEntry {
    pub slot: String,
    pub track_id: String,
    /// Milisegundos desde epoch
    pub at: u64,
}

/// Metadatos de una emision de internet (como los de una cancion).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct StreamMeta {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub year: String,
    pub genre: String,
    pub comment: String,
    /// Ruta de la portada
    pub cover: String,
}

impl Default for StationEvent {
    fn default() -> Self {
        Self {
            clear_list: false,
            id: String::new(),
            name: String::new(),
            enabled: true,
            kind: "auto".to_string(),
            days: vec![1, 2, 3, 4, 5, 6, 7],
            start: "06:00".to_string(),
            times: Vec::new(),
            schedules: Vec::new(),
            source_kind: "library".to_string(),
            source_id: "a".to_string(),
            track_id: String::new(),
            max_wait_secs: 60,
            on_timeout: "cancel".to_string(),
            last_fired: String::new(),
            end: "07:00".to_string(),
            stream_url: String::new(),
            fade_secs: 3.0,
            meta: StreamMeta::default(),
            track_mode: "fixed".to_string(),
            no_repeat_slot_days: 7,
            no_repeat_event_days: 1,
            no_repeat_air_mins: 120,
            pick_log: Vec::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoInput {
    pub id: String,
    pub name: String,
    /// "file", "rtmp", "ndi" o "capture"
    pub kind: String,
    pub source: String,
    /// Identificador del navegador para previsualizar una capturadora
    pub device_id: String,
    pub enabled: bool,
    /// Encuadre: acercar y centrar la imagen que entra
    pub crop: VideoCrop,
}

/// Encuadre de una entrada: qué parte de la imagen se usa. Al ser el mismo
/// aumento a lo ancho y a lo alto, no se deforma.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoCrop {
    /// 1 = entera; 2 = la mitad de ancho y de alto…
    pub zoom: f64,
    /// Dónde cae el recorte: 0 = izquierda/arriba, 0,5 = centro, 1 = derecha/abajo
    pub x: f64,
    pub y: f64,
}

impl Default for VideoCrop {
    fn default() -> Self {
        Self { zoom: 1.0, x: 0.5, y: 0.5 }
    }
}

impl VideoCrop {
    /// Valores válidos; None = la imagen entera.
    pub fn active(&self) -> Option<VideoCrop> {
        let ok = |v: f64| if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.5 };
        (self.zoom.is_finite() && self.zoom > 1.001).then(|| VideoCrop { zoom: self.zoom.min(8.0), x: ok(self.x), y: ok(self.y) })
    }
}

impl Default for VideoInput {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            kind: "file".to_string(),
            source: String::new(),
            device_id: String::new(),
            enabled: true,
            crop: VideoCrop::default(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoOutput {
    pub id: String,
    pub name: String,
    /// "screen", "decklink", "ndi" o "rtmp"
    pub kind: String,
    pub source: String,
    /// Entrada de video a emitir; "" = la de la pantalla externa.
    pub video_input_id: String,
    /// Respaldo si falla: "" = ninguno, "program" = pantalla de emision,
    /// "nowplaying" = lo que suena.
    pub fallback_video_input_id: String,
    /// "mixer" = salida Encoders; "input" = el de la propia entrada (NDI o
    /// capturadora); "device" = otro dispositivo de audio.
    pub audio_source: String,
    /// Dispositivo de audio de captura.
    pub audio_source_id: String,
    pub enabled: bool,
    /// Miniatura del vídeo que sale (1 fps) en la pestaña Streaming.
    pub monitor: bool,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub bitrate_kbps: u32,
    /// Retardo del video con respecto al audio en la salida (RTMP), ms
    /// (positivo atrasa el video; negativo atrasa el audio).
    pub video_delay_ms: i32,
    /// Solo emite mientras hay programa (LIVE activado); las demás, siempre
    pub only_live: bool,
    /// La dirección la da la nube al equipo que tiene la antena (`source` vacío)
    pub via_cloud: bool,
}

impl Default for VideoOutput {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            kind: "screen".to_string(),
            source: "0".to_string(),
            video_input_id: String::new(),
            fallback_video_input_id: String::new(),
            audio_source: "mixer".to_string(),
            audio_source_id: String::new(),
            enabled: true,
            monitor: false,
            width: 1920,
            height: 1080,
            fps: 25,
            bitrate_kbps: 6000,
            video_delay_ms: 0,
            only_live: false,
            via_cloud: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoSettings {
    pub enabled: bool,
    pub inputs: Vec<VideoInput>,
    pub outputs: Vec<VideoOutput>,
    /// FFmpeg compilado con NDI; vacio = usar el FFmpeg normal.
    pub ndi_ffmpeg_path: String,
    /// Tope de altura para todo el video (720 = 1280x720); 0 = sin tope.
    /// Las salidas mas grandes se reducen y la imagen NDI recibida tambien.
    pub max_height: u32,
    /// Recibir NDI en calidad ligera (la «proxy» del emisor): mucho menos
    /// trafico de red, a costa de resolucion.
    pub ndi_low_bandwidth: bool,
    /// Compresión del vídeo emitido: «auto» (hardware si hay), «nvenc»,
    /// «qsv», «amf» o «x264» (procesador).
    pub encoder: String,
    /// Vídeo directo: la imagen la monta OmniCaster (vrender) en vez de
    /// capturar sus ventanas.
    pub direct: bool,
    /// Emitir la ventana sin sacar la imagen de la gráfica (ver gpuvideo.rs).
    pub gpu_path: bool,
    /// Retorno de la salida en el panel: 1, 12 o 25 (= fluido, los fps de la emisión).
    pub return_fps: u32,
}

impl VideoSettings {
    /// La salida con el tope de resolucion aplicado (misma proporcion).
    /// DeckLink no se toca: necesita un modo exacto de la tarjeta.
    pub fn capped(&self, o: &VideoOutput) -> VideoOutput {
        let mut o = o.clone();
        let max = self.max_height;
        if max >= 144 && o.kind != "decklink" && o.height > max {
            let ratio = max as f64 / o.height as f64;
            o.width = ((o.width as f64 * ratio / 2.0).round() as u32 * 2).max(16);
            o.height = max & !1;
            // Menos pixeles, menos bitrate (sin bajar de 2500 kbps, lo normal en 720p)
            let scaled = (o.bitrate_kbps as f64 * ratio * ratio).round() as u32;
            o.bitrate_kbps = o.bitrate_kbps.min(scaled.max(2500));
        }
        o
    }
}

impl Default for VideoSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            inputs: Vec::new(),
            outputs: Vec::new(),
            ndi_ffmpeg_path: String::new(),
            return_fps: 25,
            max_height: 720,
            ndi_low_bandwidth: false,
            encoder: "auto".into(),
            direct: false,
            gpu_path: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct IcecastStream {
    pub id: String,
    /// "icecast" (por defecto) o "srt". Con SRT no se usan montaje, usuario,
    /// contraseña, TLS ni los datos del directorio.
    pub protocol: String,
    /// SRT: "caller" (OmniCaster llama al receptor) o "listener" (espera a
    /// que el receptor llame; el servidor se ignora)
    pub srt_mode: String,
    /// SRT: latencia (buffer de recuperación de paquetes), en ms
    pub srt_latency_ms: u32,
    /// SRT: clave de cifrado AES (10 a 64 caracteres; vacía = sin cifrar)
    pub srt_passphrase: String,
    /// SRT: Stream ID (algunos receptores lo piden para elegir el canal)
    pub srt_stream_id: String,
    /// SRT listener: dirección pública (dominio o IP) que se da a los
    /// receptores a través del maestro. Vacía: la IP pública que vea el maestro.
    pub srt_public_host: String,
    /// SRT listener: respaldo que se manda a los receptores (URL de un stream)
    pub srt_backup_url: String,
    pub name: String,
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub mount: String,
    pub username: String,
    pub password: String,
    pub tls: bool,
    /// "flac", "aac", "mp3" o "mp2" (FLAC solo en Icecast, MP2 solo en SRT)
    pub codec: String,
    pub bitrate_kbps: u32,
    pub sample_rate: u32,
    pub channels: u8,
    pub public: bool,
    pub station_name: String,
    pub description: String,
    pub genre: String,
    /// Estadisticas de oyentes (opcional): URL o puerto de status-json.xsl
    pub stats_url: String,
    /// Estadísticas de oyentes (la interfaz lo gestiona; aquí solo se guarda)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<serde_json::Value>,
    /// Marcas de sincronía hacia StreamCore (solo FLAC por Icecast)
    pub sync_marks: bool,
    /// Dirección de StreamCore (https://…), sin /api
    pub sync_url: String,
    /// "cloud" (la nube las pasa a StreamCore) | "direct" | "" (ajustes de antes)
    pub sync_via: String,
    /// Clave de marcas de StreamCore (Panel › Integraciones)
    pub sync_token: String,
    /// Servidor, puerto y clave los da la nube al equipo que tiene la antena
    pub via_cloud: bool,
}

impl Default for IcecastStream {
    fn default() -> Self {
        Self {
            stats: None,
            sync_marks: false,
            sync_url: String::new(),
            sync_via: String::new(),
            via_cloud: false,
            sync_token: String::new(),
            id: String::new(),
            protocol: "icecast".to_string(),
            srt_mode: "caller".to_string(),
            srt_latency_ms: 500,
            srt_passphrase: String::new(),
            srt_stream_id: String::new(),
            srt_public_host: String::new(),
            srt_backup_url: String::new(),
            name: String::new(),
            enabled: true,
            host: "localhost".to_string(),
            port: 8000,
            mount: "/miradio".to_string(),
            username: "source".to_string(),
            password: String::new(),
            tls: false,
            codec: "flac".to_string(),
            bitrate_kbps: 0,
            sample_rate: 48000,
            channels: 2,
            public: false,
            station_name: "OmniCaster".to_string(),
            description: String::new(),
            genre: String::new(),
            stats_url: String::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct RtmpOutput {
    pub enabled: bool,
    pub url: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub bitrate_kbps: u32,
    pub keyframe_secs: u32,
    /// Entrada de video a emitir; "" = la de la pantalla externa.
    pub video_input_id: String,
    /// "mixer" = salida Encoders; "device" = audio de una capturadora.
    pub audio_source: String,
    pub audio_source_id: String,
}

impl Default for RtmpOutput {
    fn default() -> Self {
        Self {
            enabled: false,
            url: String::new(),
            width: 1920,
            height: 1080,
            fps: 25,
            bitrate_kbps: 6000,
            keyframe_secs: 2,
            video_input_id: String::new(),
            audio_source: "mixer".to_string(),
            audio_source_id: String::new(),
        }
    }
}

/// Llamadas de oyentes al aire: conexion con el worker de NGRADIO.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StudioCallsSettings {
    pub enabled: bool,
    /// Direccion de la app, por ejemplo https://app.ngradio.es
    pub server_url: String,
    /// Secreto STUDIO_TOKEN del worker
    pub token: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct StreamingSettings {
    pub icecast: Vec<IcecastStream>,
    pub rtmp: RtmpOutput,
    /// Empezar a emitir el audio al abrir OmniCaster
    pub auto_start: bool,
    /// Lo mismo con el vídeo
    pub auto_start_video: bool,
}

impl Default for StreamingSettings {
    fn default() -> Self {
        Self {
            icecast: Vec::new(),
            rtmp: RtmpOutput::default(),
            auto_start: false,
            auto_start_video: false,
        }
    }
}

/// Acceso remoto en Linux. La contraseña de VNC no se guarda aqui (va en
/// ~/.vnc/passwd, cifrada a la manera de VNC).
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteSettings {
    pub vnc: bool,
    /// Solo se acepta VNC por la red de WireGuard
    pub vnc_only_wg: bool,
}

fn yes() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            live_record: None,
            live_check: None,
            vst: VstSettings::default(),
            remote: RemoteSettings::default(),
            mobile: crate::mobile::MobileConfig::default(),
            touch: TouchSettings::default(),
            fade_seconds: 6,
            fade_in_next: false,
            audio_buffer_ms: 40,
            audio_driver: String::new(),
            auto_play_on_start: false,
            rename_files: true,
            wav_to_flac: true,
            station_mode: String::new(),
            cloud_media_dir: String::new(),
            catalog_url: "https://music-bot.ngradio.es".to_string(),
            catalog_token: String::new(),
            silence_detection: false,
            silence_threshold_db: -55.0,
            past_visible: 5,
            keep_played: 0,
            ui_scale: 100,
            ui_contrast: "normal".into(),
            ui_theme: "dark".into(),
            energy_curve: EnergyCurve::default(),
            media_types: default_media_types(),
            languages: ["es", "en", "pt", "de", "fr"].iter().map(|s| s.to_string()).collect(),
            language_weights: HashMap::new(),
            notifications: Vec::new(),
            intros: IntroSettings::default(),
            pisadores: serde_json::Value::Null,
            block_layout: serde_json::Value::Null,
            vu_source: "master".into(),
            video_screen: VideoScreenSettings::default(),
            av_sync: serde_json::Value::Null,
            fx_presets: Vec::new(),
            left_panel_width: 0.0,
            chat: ChatSettings::default(),
            audio_engine: "web".to_string(),
            api: crate::rbapi::ApiConfig::default(),
            autopilot_enabled: false,
            autopilot_min_upcoming: 4,
            autopilot_fill_to: 10,
            repeat_title_minutes: 240,
            repeat_artist_minutes: 120,
            repeat_track_minutes: 480,
            avoid_consecutive_artist: true,
            master_volume: 1.0,
            music_path: String::new(),
            auto_blocks: Vec::new(),
            default_block_id: String::new(),
            live_mode: false,
            studio_relay: StudioRelay::default(),
            relay_send: true,
            relay_codec: "pcm".to_string(),
            broadcast_archive: crate::archive::ArchiveConfig::default(),
            net_inputs: Vec::new(),
            live_program_id: String::new(),
            programs: Vec::new(),
            now_playing_path: String::new(),
            now_playing_template: "{artist} - {title}".to_string(),
            live_file_path: String::new(),
            live_template: "{artist} - {title}".to_string(),
            target_lufs: -9.0,
            true_peak_db: -1.0,
            radio_name: String::new(),
            slogan: "Estudio de automatización".to_string(),
            logo_path: String::new(),
            campaigns: Vec::new(),
            events: Vec::new(),
            events_enabled: true,
            mixer_channels: Vec::new(),
            mixer_buses: Vec::new(),
            talk: None,
            talk_active: None,
            actions: Vec::new(),
            pfl_device_id: String::new(),
            pfl_master: false,
            audio_devices: Vec::new(),
            ai: AiSettings::default(),
            platform_api: PlatformApi::default(),
            monitor_bus_id: String::new(),
            master_output_device_id: String::new(),
            monitor_output_device_id: String::new(),
            video: VideoSettings::default(),
            streaming: StreamingSettings::default(),
            studio_calls: StudioCallsSettings::default(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub track_id: String,
    pub played_at: u64, // epoch segundos
}

pub(crate) fn read_settings(data_dir: &PathBuf) -> Settings {
    let s: Settings = std::fs::read(data_dir.join(SETTINGS_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    crate::ndi::set_limits(s.video.max_height, s.video.ndi_low_bandwidth);
    set_media_rules(&s.media_types);
    crate::monitor::set_return_fps(s.video.return_fps);
    crate::ndi::set_crops(&s.video.inputs);
    s
}

fn write_settings(data_dir: &PathBuf, s: &Settings) -> Result<(), String> {
    crate::ndi::set_limits(s.video.max_height, s.video.ndi_low_bandwidth);
    set_media_rules(&s.media_types);
    crate::monitor::set_return_fps(s.video.return_fps);
    crate::ndi::set_crops(&s.video.inputs);
    let json = serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?;
    std::fs::write(data_dir.join(SETTINGS_FILE), json).map_err(|e| e.to_string())
}

/// Lector para otros modulos (library.rs usa music_path)
pub fn read_settings_public(data_dir: &PathBuf) -> Settings {
    read_settings(data_dir)
}

pub fn read_history_public(data_dir: &PathBuf) -> Vec<HistoryEntry> {
    read_history(data_dir)
}

fn read_history(data_dir: &PathBuf) -> Vec<HistoryEntry> {
    std::fs::read(data_dir.join(HISTORY_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Cambia ids de pistas en el historial y en la sesión (al fusionar duplicados).
pub(crate) fn remap_track_ids(data_dir: &PathBuf, map: &HashMap<String, String>) -> Result<usize, String> {
    let mut history = read_history(data_dir);
    let mut n = 0;
    for h in history.iter_mut() {
        if let Some(to) = map.get(&h.track_id) {
            h.track_id = to.clone();
            n += 1;
        }
    }
    if n > 0 {
        write_history(data_dir, &history)?;
    }
    let file = data_dir.join(SESSION_FILE);
    if let Some(mut ses) = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice::<SessionState>(&b).ok()) {
        if let Some(to) = map.get(&ses.track_id) {
            ses.track_id = to.clone();
            if let Ok(json) = serde_json::to_vec_pretty(&ses) {
                let _ = std::fs::write(&file, json);
            }
        }
    }
    Ok(n)
}

fn write_history(data_dir: &PathBuf, h: &[HistoryEntry]) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(h).map_err(|e| e.to_string())?;
    std::fs::write(data_dir.join(HISTORY_FILE), json).map_err(|e| e.to_string())
}

/// Hora de Internet (NTP), no la del reloj de Windows: el historial sale fuera (API, nube).
fn now_epoch() -> u64 {
    crate::ntpclock::now_secs()
}

/// Hash simple (FNV-1a) con sal, para desempates pseudoaleatorios sin
/// anadir dependencia externa.
fn hash_with_salt(s: &str, salt: u64) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325 ^ salt;
    for b in s.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<Settings, String> {
    Ok(read_settings(&state.data_dir))
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: Settings) -> Result<(), String> {
    write_settings(&state.data_dir, &settings)
}

/// Copia la portada de un programa a la carpeta de la app y devuelve su ruta.
#[tauri::command]
pub fn import_program_cover(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let src = PathBuf::from(path.trim());
    if !src.is_file() {
        return Err("La imagen no existe".to_string());
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !["png", "jpg", "jpeg", "webp", "gif"].contains(&ext.as_str()) {
        return Err("Formato de imagen no soportado (png, jpg, webp o gif)".to_string());
    }
    let dir = state.data_dir.join("programs");
    std::fs::create_dir_all(&dir).map_err(|e| format!("No se pudo preparar la carpeta: {e}"))?;
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.replace([' ', '/', '\\', ':'], "_"))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "programa".to_string());
    let stamp = now_epoch();
    let dest = dir.join(format!("{stamp}-{stem}.{ext}"));
    std::fs::copy(&src, &dest).map_err(|e| format!("No se pudo copiar la portada: {e}"))?;
    Ok(dest.to_string_lossy().into_owned())
}

/// Imagen de un botón de acción. Llega ya reducida («data:image/…;base64,…»),
/// también desde el control remoto, y se guarda junto a las de los programas.
#[tauri::command(async)]
pub fn save_action_image(state: State<'_, AppState>, data: String) -> Result<String, String> {
    use base64::Engine as _;
    let (head, body) = data.split_once(";base64,").ok_or("Imagen no válida")?;
    let ext = match head {
        "data:image/webp" => "webp",
        "data:image/jpeg" => "jpg",
        "data:image/png" => "png",
        _ => return Err("Formato de imagen no soportado".to_string()),
    };
    let bytes = base64::engine::general_purpose::STANDARD.decode(body.trim()).map_err(|_| "Imagen no válida".to_string())?;
    let ok = match ext {
        "webp" => bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "jpg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        _ => bytes.starts_with(b"\x89PNG"),
    };
    if !ok || bytes.len() > 3 * 1024 * 1024 {
        return Err("Imagen no válida o demasiado grande".to_string());
    }
    let dir = state.data_dir.join("programs");
    std::fs::create_dir_all(&dir).map_err(|e| format!("No se pudo preparar la carpeta: {e}"))?;
    // Las que ya no usa ninguna acción se borran al cabo de un día.
    let used: Vec<String> = read_settings_public(&state.data_dir)
        .actions
        .iter()
        .filter_map(|a| a.get("image").and_then(|v| v.as_str()).map(str::to_string))
        .collect();
    for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let p = e.path();
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d.as_secs() > 86_400);
        if old && e.file_name().to_string_lossy().starts_with("accion-") && !used.iter().any(|u| std::path::Path::new(u) == p) {
            let _ = std::fs::remove_file(p);
        }
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let dest = dir.join(format!("accion-{stamp}.{ext}"));
    std::fs::write(&dest, bytes).map_err(|e| format!("No se pudo guardar la imagen: {e}"))?;
    Ok(dest.to_string_lossy().into_owned())
}

/// Imagen de pantalla de un programa: se guarda a 1920×1080. La que ya mide eso
/// se copia tal cual; si no, se encaja entera sobre su propio fondo difuminado.
/// Devuelve la ruta y el tamaño que traía.
#[tauri::command(async)]
pub fn import_program_image(state: State<'_, AppState>, path: String) -> Result<ProgramImage, String> {
    let dir = state.data_dir.join("programs");
    std::fs::create_dir_all(&dir).map_err(|e| format!("No se pudo preparar la carpeta: {e}"))?;
    let (path, width, height) = crate::vrender::import_slate(std::path::Path::new(path.trim()), &dir, now_epoch())?;
    Ok(ProgramImage { path: path.to_string_lossy().into_owned(), width, height })
}

#[derive(Serialize)]
pub struct ProgramImage {
    path: String,
    width: u32,
    height: u32,
}

/// Borra la portada de un programa (solo dentro de la carpeta de la app).
#[tauri::command]
pub fn delete_program_cover(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let dir = state.data_dir.join("programs");
    let target = PathBuf::from(path.trim());
    if target.parent() != Some(dir.as_path()) {
        return Err("Esa imagen no es de OmniCaster".to_string());
    }
    if target.is_file() {
        let _ = std::fs::remove_file(&target);
    }
    Ok(())
}

#[tauri::command]
pub fn set_branding_logo(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<String, String> {
    let dir = state.data_dir.join("branding");
    match path {
        None => {
            let _ = std::fs::remove_dir_all(&dir);
            Ok(String::new())
        }
        Some(raw) => {
            let src = PathBuf::from(raw.trim());
            if !src.is_file() {
                return Err("La imagen no existe".to_string());
            }
            let ext = src
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            if !["png", "jpg", "jpeg", "webp", "gif"].contains(&ext.as_str()) {
                return Err("Formato de imagen no soportado (png, jpg, webp o gif)".to_string());
            }
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let dest = dir.join(format!("logo.{ext}"));
            let tmp = dir.join(format!(".logo-nuevo.{ext}"));
            let _ = std::fs::remove_file(&tmp);
            std::fs::copy(&src, &tmp).map_err(|e| format!("No se pudo copiar el logo: {e}"))?;
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for e in entries.flatten() {
                    let p = e.path();
                    if p != tmp {
                        let _ = std::fs::remove_file(p);
                    }
                }
            }
            std::fs::rename(&tmp, &dest).map_err(|e| format!("No se pudo guardar el logo: {e}"))?;
            Ok(dest.to_string_lossy().into_owned())
        }
    }
}

/// El frontend avisa cuando una pista empieza a sonar; se guarda para las
/// reglas de repeticion.
#[tauri::command]
pub fn report_started(state: State<'_, AppState>, track_id: String) -> Result<(), String> {
    let mut history = read_history(&state.data_dir);
    history.push(HistoryEntry {
        track_id,
        played_at: now_epoch(),
    });
    if history.len() > MAX_HISTORY {
        let cut = history.len() - MAX_HISTORY;
        history.drain(0..cut);
    }
    write_history(&state.data_dir, &history)
}

/// Canciones ya emitidas, de la mas reciente a la mas antigua. Se guarda en
/// history.json, asi que sobrevive a los reinicios de la app.
#[tauri::command(async)]
pub fn list_history(state: State<'_, AppState>) -> Vec<HistoryEntry> {
    let mut entries = read_history(&state.data_dir);
    entries.reverse();
    entries
}

/// Estado de la ultima sesion: lista, pista y posicion. Sirve para
/// continuar la emision donde se quedo al cerrar la app.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SessionState {
    pub playlist_id: String,
    pub track_id: String,
    pub position_secs: f64,
    pub playing: bool,
    pub updated_at: u64,
}

#[tauri::command]
pub fn save_session(state: State<'_, AppState>, session: SessionState) -> Result<(), String> {
    // Cerrando para actualizar: el motor ya está parado y lo que diga el panel
    // («no suena nada») borraría dónde iba.
    if SESSION_FROZEN.load(std::sync::atomic::Ordering::SeqCst) {
        return Ok(());
    }
    let mut session = session;
    session.updated_at = now_epoch();
    write_session(&state.data_dir, &session)
}

/// Se activa al empezar a cerrar para actualizar; se suelta si la instalación falla.
pub static SESSION_FROZEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Entera o nada: un corte a mitad dejaba el archivo a medias y se perdía el punto.
fn write_session(dir: &std::path::Path, session: &SessionState) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(session).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{SESSION_FILE}.tmp"));
    std::fs::write(&tmp, json).and_then(|_| std::fs::rename(&tmp, dir.join(SESSION_FILE))).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_session(state: State<'_, AppState>) -> Option<SessionState> {
    std::fs::read(state.data_dir.join(SESSION_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
}

#[derive(Clone)]
struct Candidate {
    id: String,
    ok_rules: u8, // 3 = cumple pista+titulo+artista
    salt: u64,
    /// Cuándo sonó, si aún no ha pasado el tiempo de repetición (0 = se puede poner)
    again: u64,
}

/// Motor de rotacion estilo RadioDJ/RadioBOSS: elige `count` pistas
/// de la biblioteca para anadir a la lista respetando las reglas.
#[tauri::command(async)]
pub fn auto_pick(
    state: State<'_, AppState>,
    playlist_track_ids: Vec<String>,
    count: u32,
    scope_kind: Option<String>,
    scope_id: Option<String>,
) -> Result<Vec<String>, String> {
    if count == 0 {
        return Ok(vec![]);
    }
    let s = read_settings(&state.data_dir);
    // Solo lo que se puede emitir: lo que está en este equipo o en la nube
    // (se baja ya, por adelantado). Un archivo perdido sin copia en la nube se
    // saltaba al sonar y, como nunca constaba como emitido, se volvía a elegir.
    let library: Vec<crate::library::Track> =
        crate::library::read_library_public(&state.data_dir).into_iter().filter(playable_here).collect();
    let history = read_history(&state.data_dir);
    let picked = pick_tracks(&s, &library, &history, &playlist_track_ids, count, scope_kind, scope_id, now_epoch());
    // Las de la nube que aún no están aquí se bajan ya, antes de que les toque.
    let fetch: Vec<std::path::PathBuf> = picked
        .iter()
        .filter_map(|id| library.iter().find(|t| &t.id == id))
        .map(|t| std::path::PathBuf::from(t.file.trim()))
        .filter(|p| !p.is_file())
        .collect();
    crate::cloudsync::prefetch(fetch);
    Ok(picked)
}

fn playable_here(t: &crate::library::Track) -> bool {
    let f = t.file.trim();
    if f.is_empty() {
        return false;
    }
    let p = std::path::Path::new(f);
    f.starts_with("http://") || f.starts_with("https://") || p.is_file() || crate::cloudsync::is_cloud_file(p)
}

/// Artistas de una ficha: "Alicia Keys, John Mayer" son dos. Minusculas y sin
/// espacios sobrantes; un campo vacio cuenta como un solo artista vacio.
pub fn artists_of(artist: &str) -> Vec<String> {
    let v: Vec<String> = artist
        .split(|c| c == ',' || c == ';')
        .map(|a| a.trim().to_lowercase())
        .filter(|a| !a.is_empty())
        .collect();
    if v.is_empty() {
        vec![artist.trim().to_lowercase()]
    } else {
        v
    }
}

/// Un tramo de la curva de energía: desde `start` (HH:MM) hasta el siguiente.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct EnergyPoint {
    pub start: String,
    /// Energía mínima de la franja: 1 (muy tranquila) a 5 (muy enérgica)
    pub energy: u8,
    /// Energía máxima (0 = la misma que la mínima). Todo lo que cae entre
    /// las dos vale igual; lo de fuera solo si no queda nada dentro.
    #[serde(skip_serializing_if = "is_zero_u8")]
    pub energy_max: u8,
    pub label: String,
}

fn is_zero_u8(v: &u8) -> bool {
    *v == 0
}

/// Curva de energía del día: el AutoDJ busca canciones con la energía de la
/// franja a la hora en que sonarán y, con `smooth`, sin saltos de más de un
/// punto entre una canción y la siguiente.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct EnergyCurve {
    pub enabled: bool,
    pub smooth: bool,
    pub points: Vec<EnergyPoint>,
}

impl Default for EnergyCurve {
    fn default() -> Self {
        let p = |start: &str, energy: u8, energy_max: u8, label: &str| EnergyPoint { start: start.into(), energy, energy_max, label: label.into() };
        Self {
            enabled: false,
            smooth: true,
            points: vec![
                p("06:00", 2, 3, "Amanecer de alabanza"),
                p("09:00", 3, 5, "Actividad"),
                p("13:30", 2, 3, "Almuerzo"),
                p("16:00", 3, 4, "Tarde chillout"),
                p("20:00", 2, 3, "Atardecer"),
                p("22:00", 1, 2, "Noche para descansar"),
            ],
        }
    }
}

fn hhmm(s: &str) -> Option<u32> {
    let (h, m) = s.trim().split_once(':')?;
    let (h, m): (u32, u32) = (h.trim().parse().ok()?, m.trim().parse().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

impl EnergyCurve {
    /// Rango de energía buscado a ese minuto del día ((0, 0) = sin curva).
    pub fn target_at(&self, minute: u32) -> (u8, u8) {
        let mut pts: Vec<(u32, u8, u8)> = self
            .points
            .iter()
            .filter_map(|p| {
                let lo = p.energy.clamp(1, 5);
                let hi = if p.energy_max == 0 { lo } else { p.energy_max.clamp(1, 5) };
                Some((hhmm(&p.start)?, lo.min(hi), lo.max(hi)))
            })
            .collect();
        if !self.enabled || pts.is_empty() {
            return (0, 0);
        }
        pts.sort();
        // El último tramo del día sigue hasta el primero del día siguiente.
        pts.iter().rev().find(|p| p.0 <= minute).or(pts.last()).map(|p| (p.1, p.2)).unwrap_or((0, 0))
    }
}

/// Día de la semana (1 = lunes … 7 = domingo) y minuto del día, hora local.
fn local_day_minute(epoch: u64) -> (u8, u32) {
    use chrono::{Datelike, Local, TimeZone, Timelike};
    Local
        .timestamp_opt(epoch as i64, 0)
        .single()
        .map(|d| (d.weekday().number_from_monday() as u8, d.hour() * 60 + d.minute()))
        .unwrap_or((1, 0))
}

/// Minuto del día (hora local) de un instante unix.
fn local_minute(epoch: u64) -> u32 {
    use chrono::{Local, TimeZone, Timelike};
    Local
        .timestamp_opt(epoch as i64, 0)
        .single()
        .map(|d| d.hour() * 60 + d.minute())
        .unwrap_or(0)
}

/// Nivel de energía que toca ahora dentro del rango `(lo, hi)`, viendo las
/// energías de lo que ya está en la lista (`seq`, la última al final).
/// Va de uno en uno como una ola: se queda unas canciones (1–3) en un nivel,
/// sube o baja uno, rebota en los bordes y a veces da la vuelta antes.
/// Si viene de fuera del rango, se acerca de uno en uno (con `smooth`).
fn wave_level(seq: &[u8], (lo, hi): (u8, u8), smooth: bool, salt: u64) -> u8 {
    let Some(&prev) = seq.last() else { return lo };
    if prev < lo {
        return if smooth { prev + 1 } else { lo };
    }
    if prev > hi {
        return if smooth { prev - 1 } else { hi };
    }
    if lo == hi {
        return lo;
    }
    let run = seq.iter().rev().take_while(|e| **e == prev).count() as u64;
    // Sentido: el del último cambio (sin cambios aún, hacia arriba).
    let up = seq.iter().rev().find(|e| **e != prev).map(|e| *e < prev).unwrap_or(true);
    let mut h = salt ^ (seq.len() as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    h ^= h >> 31;
    h = h.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    h ^= h >> 29;
    let hold = 1 + h % 3;
    if run < hold {
        return prev;
    }
    let flip = (h >> 8) % 4 == 0; // una de cada cuatro, da la vuelta antes
    let step = |up: bool| -> Option<u8> {
        let n = if up { prev.checked_add(1)? } else { prev.checked_sub(1)? };
        (lo..=hi).contains(&n).then_some(n)
    };
    let first = if flip { !up } else { up };
    step(first).or_else(|| step(!first)).unwrap_or(prev)
}

/// Lo que «cuesta» poner una canción de energía `e` (0 = sin ficha) si se
/// busca el rango `(lo, hi)`, ahora toca el nivel `want` y la anterior tenía
/// `prev`. Menos es mejor: primero el nivel que toca, luego el resto del
/// rango, después las sin ficha y, solo si no queda otra, las de fuera.
fn energy_cost(e: u8, (lo, hi): (u8, u8), want: u8, prev: u8, smooth: bool) -> u32 {
    if lo == 0 {
        return 0;
    }
    // Sin energía no se sabe si encaja: va detrás de lo que está en el rango
    // o cerca de él (si no, archivos sin analizar desplazan a la música).
    let mut c = if e == 0 {
        13
    } else {
        let d = 2 * (e as i32 - want as i32).unsigned_abs();
        // De fuera del rango, solo el paso hacia él que toca ahora no penaliza.
        if (e < lo || e > hi) && e != want { 10 + d } else { d }
    };
    if smooth && e > 0 && prev > 0 {
        c += 4 * (e as i32 - prev as i32).unsigned_abs().saturating_sub(1);
    }
    c
}

/// Reparto de idiomas: cuánto pesa cada canción según hace cuánto sonó (las
/// de hace unas 25 ya casi no cuentan).
const LANG_DECAY: f64 = 0.9;

/// Lleva la cuenta de los idiomas que han sonado y dice cuál toca. No es un
/// sorteo suelto en cada canción (con un 50 % salían a menudo cuatro o cinco
/// seguidas del resto): toca el que va más por detrás de su porcentaje.
struct LangTurns {
    /// Idioma → parte que le corresponde (0..1)
    share: HashMap<String, f64>,
    /// Idioma → canciones recientes suyas (las viejas valen menos)
    count: HashMap<String, f64>,
    total: f64,
}

impl LangTurns {
    fn new(weights: &HashMap<String, f64>) -> Self {
        let sum: f64 = weights.values().sum();
        Self { share: weights.iter().map(|(k, w)| (k.clone(), w / sum)).collect(), count: HashMap::new(), total: 0.0 }
    }

    fn played(&mut self, lang: &str) {
        self.count.values_mut().for_each(|c| *c *= LANG_DECAY);
        self.total = self.total * LANG_DECAY + 1.0;
        *self.count.entry(lang.to_string()).or_insert(0.0) += 1.0;
    }

    /// Los idiomas, del que más falta hace al que menos. `rand` da un poco de
    /// variedad para que el orden no sea siempre el mismo.
    fn order(&self, rand: &mut dyn FnMut() -> f64) -> Vec<String> {
        let mut langs: Vec<(&String, &f64)> = self.share.iter().collect();
        langs.sort_by(|a, b| a.0.cmp(b.0));
        let mut v: Vec<(f64, &String)> = langs
            .into_iter()
            .map(|(l, p)| (p * (self.total + 1.0) - self.count.get(l).copied().unwrap_or(0.0) + rand() * 0.25, l))
            .collect();
        v.sort_by(|a, b| b.0.total_cmp(&a.0));
        v.into_iter().map(|(_, l)| l.clone()).collect()
    }
}

/// Eleccion del AutoDJ (sin estado: se puede probar).
#[allow(clippy::too_many_arguments)]
pub fn pick_tracks(
    s: &Settings,
    library: &[Track],
    history: &[HistoryEntry],
    playlist_track_ids: &[String],
    count: u32,
    scope_kind: Option<String>,
    scope_id: Option<String>,
    now: u64,
) -> Vec<String> {
    if library.is_empty() || count == 0 {
        return vec![];
    }
    let mins = |m: u32| u64::from(m) * 60;

    let by_id: HashMap<&str, &Track> = library
        .iter()
        .map(|t| (t.id.as_str(), t))
        .collect();

    // Bloques activos del piloto automatico: vacio = toda la biblioteca.
    // Un evento activo puede sustituirlos por un bloque concreto o por una
    // de las dos bibliotecas.
    let mut pick_blocks = pick_block_ids(s);
    match scope_kind.as_deref() {
        Some("block") => {
            pick_blocks.clear();
            if let Some(id) = scope_id.as_deref().filter(|id| !id.is_empty()) {
                pick_blocks.insert(id.to_string());
            }
        }
        // Toda la biblioteca (ya no hay bibliotecas A y B).
        Some("library") => pick_blocks.clear(),
        _ => {}
    }

    // Ultima vez que sono esa pista, ese artista y ese titulo.
    let mut last_track: HashMap<&str, u64> = HashMap::new();
    let mut last_artist: HashMap<String, u64> = HashMap::new();
    let mut last_title: HashMap<String, u64> = HashMap::new();
    for h in history {
        if let Some(t) = by_id.get(h.track_id.as_str()) {
            let ti = t.title.to_lowercase();
            let e = last_track.entry(t.id.as_str()).or_insert(0);
            if h.played_at > *e {
                *e = h.played_at;
            }
            for ta in artists_of(&t.artist) {
                let e = last_artist.entry(ta).or_insert(0);
                if h.played_at > *e {
                    *e = h.played_at;
                }
            }
            let e = last_title.entry(ti).or_insert(0);
            if h.played_at > *e {
                *e = h.played_at;
            }
        }
    }

    // Artistas de las ultimas pistas de la lista actual, para no poner
    // dos del mismo artista seguidos.
    let tail_artists: Vec<Vec<String>> = playlist_track_ids
        .iter()
        .rev()
        .take(3)
        .filter_map(|id| by_id.get(id.as_str()))
        .map(|t| artists_of(&t.artist))
        .collect();

    let in_playlist: HashSet<&str> = playlist_track_ids.iter().map(|x| x.as_str()).collect();
    let salt = now ^ u64::from(std::process::id());

    // El bloque de intros no entra en la rotacion normal.
    let intro_block = s.intros.block_id.as_str();
    let is_intro = |t: &Track| !intro_block.is_empty() && t.blocks.iter().any(|b| b == intro_block) && !pick_blocks.contains(intro_block);

    let mut candidates: Vec<Candidate> = Vec::new();
    let mut in_scope: HashSet<&str> = HashSet::new();
    for t in library {
        if is_intro(t) || t.disabled {
            continue;
        }
        // Los tipos que no van en la rotación general (jingles, programas…)
        // solo entran si están en una lista elegida a propósito.
        if !t.media_type.is_empty() && pick_blocks.is_empty() && !s.media_rule(&t.media_type).autodj {
            continue;
        }
        if !pick_blocks.is_empty() && !t.blocks.iter().any(|b| pick_blocks.contains(b)) {
            continue;
        }
        if in_playlist.contains(t.id.as_str()) {
            continue; // nada duplicado dentro de la misma lista
        }
        in_scope.insert(t.id.as_str());
        let ok_track =
            now.saturating_sub(*last_track.get(t.id.as_str()).unwrap_or(&0)) >= mins(s.repeat_track_minutes);
        // Todos los artistas de la ficha deben cumplir el tiempo.
        let ok_artist = artists_of(&t.artist)
            .iter()
            .all(|a| now.saturating_sub(*last_artist.get(a).unwrap_or(&0)) >= mins(s.repeat_artist_minutes));
        let ok_title = now.saturating_sub(*last_title.get(&t.title.to_lowercase()).unwrap_or(&0))
            >= mins(s.repeat_title_minutes);
        candidates.push(Candidate {
            id: t.id.clone(),
            ok_rules: ok_track as u8 + ok_title as u8 + ok_artist as u8,
            salt: hash_with_salt(&t.id, salt),
            again: if ok_track { 0 } else { *last_track.get(t.id.as_str()).unwrap_or(&0) },
        });
    }

    // Si el ambito activo no tiene nada disponible, caer a la biblioteca
    // entera antes que dejar la lista sin gas.
    if candidates.is_empty()
        && in_scope.is_empty()
        && !pick_blocks.is_empty()
    {
        for t in library {
            if in_playlist.contains(t.id.as_str()) || is_intro(t) || t.disabled {
                continue;
            }
            // Tampoco aquí entran jingles, programas, cuñas…
            if !t.media_type.is_empty() && !s.media_rule(&t.media_type).autodj {
                continue;
            }
            candidates.push(Candidate {
                id: t.id.clone(),
                ok_rules: 0,
                salt: hash_with_salt(&t.id, salt),
                again: 0,
            });
        }
    }

    // Orden: mas reglas cumplidas primero, luego pseudoaleatorio.
    // Si hay que repetir alguna, la que hace más que sonó: no la de hace un rato.
    candidates.sort_by(|a, b| (a.again > 0).cmp(&(b.again > 0)).then(b.ok_rules.cmp(&a.ok_rules)).then(a.again.cmp(&b.again)).then(a.salt.cmp(&b.salt)));

    let artist_of = |id: &str| -> Vec<String> { by_id.get(id).map(|t| artists_of(&t.artist)).unwrap_or_default() };

    // Probabilidad de cada idioma (%). Sin pesos: todos los idiomas igual.
    let weights: HashMap<String, f64> = s
        .language_weights
        .iter()
        .filter(|(_, w)| w.is_finite() && **w > 0.0)
        .map(|(k, w)| (k.trim().to_ascii_lowercase(), *w))
        .collect();
    let lang_of = |id: &str| -> String { by_id.get(id).map(|t| t.language.trim().to_ascii_lowercase()).unwrap_or_default() };
    // Lo que ha sonado hace poco y lo que ya espera en la lista también cuenta
    // para el reparto. Las cuñas, jingles y programas, no.
    let mut turns0 = LangTurns::new(&weights);
    if !weights.is_empty() {
        let mut recent: Vec<&HistoryEntry> = history.iter().collect();
        recent.sort_by_key(|h| h.played_at);
        let mut ids: Vec<&str> = recent.iter().rev().take(60).rev().map(|h| h.track_id.as_str()).collect();
        // La que suena está en el historial y es la primera de la lista: una vez.
        let skip = usize::from(ids.last().is_some_and(|l| playlist_track_ids.first().is_some_and(|f| f == l)));
        ids.extend(playlist_track_ids.iter().skip(skip).map(String::as_str));
        for t in ids.iter().filter_map(|id| by_id.get(id)) {
            if t.media_type.is_empty() || s.media_rule(&t.media_type).autodj {
                turns0.played(&t.language.trim().to_ascii_lowercase());
            }
        }
    }
    // La hora sin revolver daba siempre casi el mismo primer número (0,105):
    // el idioma de la primera de cada tanda no se sorteaba de verdad.
    let mut rng = hash_with_salt("idiomas", salt.wrapping_mul(0x9E37_79B9_7F4A_7C15)) | 1;
    let mut next_rand = move || {
        // xorshift64: suficiente para repartir idiomas
        rng ^= rng << 13;
        rng ^= rng >> 7;
        rng ^= rng << 17;
        (rng >> 11) as f64 / (1u64 << 53) as f64
    };

    // Pasada 1: respetando artistas consecutivos. Pasada 2: relajada
    // (biblioteca pequena).
    // Curva de energía: hora a la que sonará cada una y energía de la anterior.
    let curve = &s.energy_curve;
    let energy_of = |id: &str| -> u8 { by_id.get(id).map(|t| t.energy).unwrap_or(0) };
    let dur_of = |id: &str| -> f64 { by_id.get(id).map(|t| (t.trim_end.unwrap_or(t.duration_secs) - t.trim_start.max(0.0)).max(0.0)).unwrap_or(0.0) };
    // Energías de lo que ya hay en la lista (para seguir la ola de energía).
    let seq0: Vec<u8> = {
        let mut v: Vec<u8> = playlist_track_ids.iter().rev().map(|id| energy_of(id)).filter(|e| *e > 0).take(12).collect();
        v.reverse();
        v
    };

    let mut result: Vec<String> = Vec::new();
    for relax in [false, true] {
        let mut picked: Vec<String> = Vec::new();
        let mut tail = tail_artists.clone();
        let mut used: HashSet<&str> = HashSet::new();
        // Lo nuevo entra detrás de lo que queda en la lista (unos minutos).
        let mut at = now as f64 + (s.autopilot_min_upcoming as f64) * 60.0;
        let mut seq = seq0.clone();
        let mut turns = LangTurns { share: turns0.share.clone(), count: turns0.count.clone(), total: turns0.total };
        // Lo elegido en esta misma tanda también cuenta para no repetir
        // artista ni título (si no, un mismo artista podía salir cada 2-3).
        let mut batch_artist: HashMap<String, f64> = HashMap::new();
        let mut batch_title: HashMap<String, f64> = HashMap::new();
        while picked.len() < count as usize {
            // Horario permitido de cada canción, a la hora en que sonará
            // (regla fija: no se relaja).
            let (wd, min) = local_day_minute(at as u64);
            let mut eligible: Vec<&Candidate> = candidates
                .iter()
                .filter(|c| !used.contains(c.id.as_str()))
                .filter(|c| by_id.get(c.id.as_str()).map(|t| crate::library::hours_allow(&t.hours, wd, min)).unwrap_or(true))
                .filter(|c| {
                    relax || {
                        let gap_ok = |when: Option<&f64>, m: u32| when.map(|w| at - *w >= mins(m) as f64).unwrap_or(true);
                        let t = by_id.get(c.id.as_str());
                        artist_of(&c.id).iter().all(|a| gap_ok(batch_artist.get(a), s.repeat_artist_minutes))
                            && t.map(|t| gap_ok(batch_title.get(&t.title.to_lowercase()), s.repeat_title_minutes)).unwrap_or(true)
                    }
                })
                .filter(|c| {
                    relax
                        || !s.avoid_consecutive_artist
                        || tail.last().map(|a| !a.iter().any(|x| artist_of(&c.id).contains(x))).unwrap_or(true)
                })
                .collect();
            let target = if curve.enabled { curve.target_at(local_minute(at as u64)) } else { (0, 0) };
            let prev_energy = seq.last().copied().unwrap_or(0);
            let want = if target.0 > 0 { wave_level(&seq, target, curve.smooth, salt) } else { 0 };
            let energy_key = |c: &Candidate| -> u32 {
                if target.0 > 0 { energy_cost(energy_of(&c.id), target, want, prev_energy, curve.smooth) } else { 0 }
            };
            if target.0 > 0 {
                // Primero las reglas de repetición; luego lo que encaja con la curva.
                eligible.sort_by_key(|c| (c.again > 0, std::cmp::Reverse(c.ok_rules), c.again, energy_key(c), c.salt));
            }
            let Some(first) = eligible.first() else { break };
            let mut chosen: &Candidate = first;
            if !weights.is_empty() {
                // El idioma que toca, entre las que mejor cumplen las reglas de
                // repetición (si no, con pocas canciones de un idioma se daba
                // vueltas a esas pocas). Con curva de energía no hace falta el
                // nivel exacto: vale cualquiera dentro del rango de la hora. Antes
                // solo se miraba el nivel exacto y, si ahí no quedaban en español,
                // sonaban las de los demás idiomas.
                let best = energy_key(first);
                let max = if best < 10 { 9 } else { best + 2 };
                let good: Vec<&&Candidate> =
                    eligible.iter().take_while(|c| c.ok_rules == first.ok_rules && (c.again > 0) == (first.again > 0) && energy_key(c) <= max).collect();
                for lang in turns.order(&mut next_rand) {
                    if let Some(c) = good.iter().find(|c| lang_of(&c.id) == lang) {
                        chosen = c;
                        break;
                    }
                }
            }
            if !weights.is_empty() {
                turns.played(&lang_of(&chosen.id));
            }
            used.insert(chosen.id.as_str());
            picked.push(chosen.id.clone());
            tail.push(artist_of(&chosen.id));
            for a in artist_of(&chosen.id) {
                batch_artist.insert(a, at);
            }
            if let Some(t) = by_id.get(chosen.id.as_str()) {
                batch_title.insert(t.title.to_lowercase(), at);
            }
            at += dur_of(&chosen.id).max(60.0);
            let e = energy_of(&chosen.id);
            if e > 0 {
                seq.push(e);
            }
        }
        if result.len() < picked.len() {
            result = picked;
        }
        if result.len() >= count as usize {
            break;
        }
    }
    result
}

/// Bloques de los que saca canciones el AutoDJ. El bloque por defecto
/// manda sobre los bloques marcados en el navegador; si no hay, todos.
pub fn pick_block_ids(s: &Settings) -> HashSet<String> {
    if s.default_block_id.trim().is_empty() {
        s.auto_blocks.iter().cloned().collect()
    } else {
        std::iter::once(s.default_block_id.clone()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings_with(blocks: &[&str], default_block: &str) -> Settings {
        let mut s = Settings::default();
        s.auto_blocks = blocks.iter().map(|b| b.to_string()).collect();
        s.default_block_id = default_block.to_string();
        s
    }

    #[test]
    fn se_guardan_los_ajustes_nuevos() {
        let json = r#"{"liveRecord":{"enabled":true,"format":"aac"},
          "programs":[{"id":"p","name":"X","recordBlockId":"b1"}],
          "events":[{"id":"e","kind":"auto","clearList":true}],
          "mixerBuses":[{"id":"B","outputDeviceId":"default","extraOutputIds":["streaming"]}],
          "streaming":{"icecast":[{"id":"i","stats":{"mode":"other","port":8001}}]}}"#;
        let s: Settings = serde_json::from_str(json).unwrap();
        let back = serde_json::to_value(&s).unwrap();
        assert_eq!(back["liveRecord"]["format"], "aac");
        assert_eq!(back["programs"][0]["recordBlockId"], "b1");
        assert_eq!(back["events"][0]["clearList"], true);
        assert_eq!(back["mixerBuses"][0]["extraOutputIds"][0], "streaming");
        assert_eq!(back["streaming"]["icecast"][0]["stats"]["port"], 8001);
    }

    #[test]
    fn el_bloque_por_defecto_manda_sobre_los_marcados() {
        let s = settings_with(&["uno", "dos"], "tres");
        let ids = pick_block_ids(&s);
        assert_eq!(ids.len(), 1);
        assert!(ids.contains("tres"));
    }

    #[test]
    fn sin_bloque_por_defecto_se_usan_los_marcados() {
        let s = settings_with(&["uno", "dos"], "");
        let ids = pick_block_ids(&s);
        assert_eq!(ids.len(), 2);
        assert!(ids.contains("uno") && ids.contains("dos"));
    }

    #[test]
    fn sin_bloques_la_biblioteca_esta_libre() {
        let s = settings_with(&[], "");
        assert!(pick_block_ids(&s).is_empty());
    }
}

#[cfg(test)]
mod language_tests {
    use super::*;

    fn lib() -> Vec<Track> {
        (0..300)
            .map(|i| {
                let mut t: Track = serde_json::from_value(serde_json::json!({
                    "id": format!("t{i}"), "title": format!("T{i}"), "artist": format!("A{i}"),
                    "durationSecs": 200.0, "file": "", "blocks": [], "tags": []
                }))
                .unwrap();
                t.language = if i % 3 == 0 { "en".into() } else if i % 3 == 1 { "es".into() } else { String::new() };
                t
            })
            .collect()
    }

    fn count(picked: &[String], lib: &[Track], lang: &str) -> usize {
        picked.iter().filter(|id| lib.iter().any(|t| &t.id == *id && t.language == lang)).count()
    }

    /// Lista pequeña y todo sonado hace poco: vuelve la que más hace, no la recién puesta a mano.
    #[test]
    fn if_it_must_repeat_the_oldest_goes_first() {
        let library: Vec<Track> = lib().into_iter().take(5).collect();
        let now = 1_000_000;
        // t0 sonó hace 10 min; t4, hace 50
        let history: Vec<HistoryEntry> = library.iter().enumerate().map(|(i, t)| HistoryEntry { track_id: t.id.clone(), played_at: now - 600 * (i as u64 + 1) }).collect();
        for k in 0..20 {
            let p = pick_tracks(&Settings::default(), &library, &history, &[], 1, None, None, now + k);
            assert_eq!(p, vec![library[4].id.clone()]);
        }
        // Con una sin sonar, esa
        let p = pick_tracks(&Settings::default(), &library, &history[..4], &[], 1, None, None, now);
        assert_eq!(p, vec![library[4].id.clone()]);
    }

    #[test]
    fn weights_shape_the_mix() {
        let library = lib();
        let mut s = Settings::default();
        s.language_weights.insert("es".into(), 80.0);
        s.language_weights.insert("en".into(), 20.0);
        let mut es = 0;
        let mut en = 0;
        let mut none = 0;
        for k in 0..20u64 {
            let p = pick_tracks(&s, &library, &[], &[], 50, None, None, 1_000_000 + k * 7919);
            assert_eq!(p.len(), 50);
            es += count(&p, &library, "es");
            en += count(&p, &library, "en");
            none += count(&p, &library, "");
        }
        let total = (es + en + none) as f64;
        assert!(none == 0, "sin idioma con peso 0 no entra mientras haya otros: {none}");
        let pct = es as f64 / total * 100.0;
        assert!((70.0..90.0).contains(&pct), "es {pct:.1}% (en {en})");
    }

    /// Caso real: 50 % español y el resto repartido, biblioteca con más
    /// canciones de fuera que españolas, y el AutoDJ añadiendo de `tanda` en
    /// `tanda`. Devuelve los idiomas en el orden en que suenan.
    fn emision(s: &Settings, library: &[Track], tanda: u32, canciones: usize) -> Vec<String> {
        let mut history: Vec<HistoryEntry> = Vec::new();
        let mut queue: Vec<String> = Vec::new();
        let mut now = 1_798_616_000u64;
        while history.len() < canciones {
            if queue.len() < 4 {
                let p = pick_tracks(s, library, &history, &queue, tanda.max(4 - queue.len() as u32), None, None, now);
                assert!(!p.is_empty());
                queue.extend(p);
            }
            history.push(HistoryEntry { track_id: queue[0].clone(), played_at: now });
            now += 200;
            // La que suena sigue la primera mientras se elige
            if history.len() > 1 {
                queue.remove(0);
            }
        }
        history.iter().map(|h| library.iter().find(|t| t.id == h.track_id).unwrap().language.clone()).collect()
    }

    fn peor_racha(langs: &[String], fuera_de: &str) -> usize {
        langs.split(|l| l == fuera_de).map(|r| r.len()).max().unwrap_or(0)
    }

    #[test]
    fn el_idioma_principal_no_desaparece() {
        let mut library: Vec<Track> = Vec::new();
        for i in 0..1500 {
            let mut t = lib()[0].clone();
            t.id = format!("t{i}");
            t.title = format!("T{i}");
            t.artist = format!("A{}", i % 700);
            t.language = ["es", "en", "en", "en", "pt", "fr", "it", "es", "en", ""][i % 10].into();
            t.energy = (i / 10 % 5 + 1) as u8;
            library.push(t);
        }
        let mut s = Settings::default();
        for (l, w) in [("es", 50.0), ("en", 25.0), ("pt", 15.0), ("fr", 5.0), ("it", 5.0)] {
            s.language_weights.insert(l.into(), w);
        }
        for energia in [false, true] {
            s.energy_curve.enabled = energia;
            for tanda in [1, 7] {
                let v = emision(&s, &library, tanda, 1000);
                let pct = |l: &str| v.iter().filter(|x| *x == l).count() as f64 / 10.0;
                let r = peor_racha(&v, "es");
                let seguidas_es = v.split(|l| l != "es").map(|x| x.len()).max().unwrap();
                println!("energía {energia}, tanda {tanda}: es {} en {} pt {} fr {} it {} · sin español seguidas {r} · español seguidas {seguidas_es}", pct("es"), pct("en"), pct("pt"), pct("fr"), pct("it"));
                assert!((46.0..=54.0).contains(&pct("es")), "{}", pct("es"));
                assert!((20.0..=30.0).contains(&pct("en")) && (10.0..=20.0).contains(&pct("pt")), "en {} pt {}", pct("en"), pct("pt"));
                assert!(pct("fr") > 2.0 && pct("it") > 2.0);
                // Hay algo de azar: casi siempre 2, alguna vez 3 en 1000 canciones
                assert!(r <= 3 && seguidas_es <= 3, "sin español {r}, español {seguidas_es}");
            }
        }
    }

    #[test]
    fn no_weights_keeps_everything() {
        let library = lib();
        let s = Settings::default();
        let p = pick_tracks(&s, &library, &[], &[], 90, None, None, 42);
        assert_eq!(p.len(), 90);
        assert!(count(&p, &library, "") > 0 && count(&p, &library, "en") > 0);
    }

    #[test]
    fn falls_back_when_language_runs_out() {
        let library = lib();
        let mut s = Settings::default();
        s.language_weights.insert("de".into(), 100.0); // nadie en aleman
        let p = pick_tracks(&s, &library, &[], &[], 10, None, None, 7);
        assert_eq!(p.len(), 10, "no deja la lista sin canciones");
    }
}

#[cfg(test)]
mod artist_tests {
    use super::*;

    #[test]
    fn split_artists() {
        assert_eq!(artists_of("Alicia Keys, John Mayer"), vec!["alicia keys", "john mayer"]);
        assert_eq!(artists_of("  John Mayer "), vec!["john mayer"]);
        assert_eq!(artists_of(""), vec![""]);
    }

    fn t(id: &str, artist: &str) -> Track {
        serde_json::from_value(serde_json::json!({
            "id": id, "title": id, "artist": artist, "durationSecs": 200.0, "file": "", "blocks": [], "tags": []
        }))
        .unwrap()
    }

    #[test]
    fn collaboration_counts_for_each_artist() {
        let library = vec![t("a", "John Mayer"), t("b", "Alicia Keys, John Mayer"), t("c", "Queen")];
        let now = 10_000_000u64;
        let history = vec![HistoryEntry { track_id: "a".into(), played_at: now - 600 }];
        let mut s = Settings::default();
        s.repeat_artist_minutes = 120;
        s.repeat_track_minutes = 0;
        s.repeat_title_minutes = 0;
        let p = pick_tracks(&s, &library, &history, &[], 1, None, None, now);
        assert_eq!(p, vec!["c".to_string()], "con Mayer reciente no puede salir el feat.");
    }

    #[test]
    fn no_consecutive_with_collaborator() {
        let library = vec![t("a", "John Mayer"), t("b", "Alicia Keys, John Mayer"), t("c", "Queen")];
        let mut s = Settings::default();
        s.repeat_artist_minutes = 0;
        s.avoid_consecutive_artist = true;
        let p = pick_tracks(&s, &library, &[], &["a".to_string()], 1, None, None, 5);
        assert_ne!(p, vec!["b".to_string()]);
    }

    #[test]
    fn random_event_fields_roundtrip_and_default() {
        // Un evento guardado antes de existir la pista aleatoria sigue valiendo.
        let old: StationEvent = serde_json::from_str(r#"{"id":"e1","name":"Himno","kind":"insert","start":"08:00","trackId":"t1"}"#).unwrap();
        assert_eq!(old.track_mode, "fixed");
        assert_eq!((old.no_repeat_slot_days, old.no_repeat_event_days, old.no_repeat_air_mins), (7, 1, 120));
        assert!(old.pick_log.is_empty());
        let json = r#"{"id":"e2","kind":"insert","trackMode":"random","sourceKind":"block","sourceId":"b1",
            "noRepeatSlotDays":14,"noRepeatEventDays":0,"noRepeatAirMins":30,
            "pickLog":[{"slot":"08:15","trackId":"t9","at":1761290000000}]}"#;
        let e: StationEvent = serde_json::from_str(json).unwrap();
        assert_eq!(e.track_mode, "random");
        assert_eq!((e.no_repeat_slot_days, e.no_repeat_event_days, e.no_repeat_air_mins), (14, 0, 30));
        assert_eq!(e.pick_log, vec![PickEntry { slot: "08:15".into(), track_id: "t9".into(), at: 1_761_290_000_000 }]);
        let back: StationEvent = serde_json::from_str(&serde_json::to_string(&e).unwrap()).unwrap();
        assert_eq!(back.pick_log, e.pick_log);
    }
}

#[cfg(test)]
mod cap_tests {
    use super::*;

    #[test]
    fn caps_to_720() {
        let v = VideoSettings::default();
        let o = VideoOutput { kind: "rtmp".into(), width: 1920, height: 1080, bitrate_kbps: 6000, ..Default::default() };
        let c = v.capped(&o);
        assert_eq!((c.width, c.height), (1280, 720));
        assert_eq!(c.bitrate_kbps, 2667);
        let d = VideoOutput { kind: "decklink".into(), ..o.clone() };
        assert_eq!(v.capped(&d).height, 1080);
        let off = VideoSettings { max_height: 0, ..Default::default() };
        assert_eq!(off.capped(&o).height, 1080);
    }
}

#[cfg(test)]
mod energy_tests {
    use super::*;

    fn tr(id: &str, energy: u8) -> Track {
        Track { id: id.into(), title: id.into(), artist: format!("art-{id}"), duration_secs: 200.0, energy, library: "a".into(), ..Default::default() }
    }

    #[test]
    fn curve_target_wraps_midnight() {
        let c = EnergyCurve { enabled: true, ..Default::default() };
        assert_eq!(c.target_at(7 * 60), (2, 3));
        assert_eq!(c.target_at(10 * 60), (3, 5));
        assert_eq!(c.target_at(23 * 60), (1, 2));
        assert_eq!(c.target_at(3 * 60), (1, 2)); // madrugada: sigue la noche
        assert_eq!(EnergyCurve::default().target_at(600), (0, 0)); // apagada
        // Rango: dentro vale todo igual; fuera, solo como último recurso
        // Rango: primero el nivel que toca; fuera, solo como último recurso
        assert_eq!(energy_cost(4, (3, 5), 4, 0, false), 0);
        assert!(energy_cost(5, (3, 5), 4, 0, false) < energy_cost(0, (3, 5), 4, 0, false));
        // Sin energía: detrás de la música que se sale un nivel del rango,
        // delante de la que se sale mucho.
        assert!(energy_cost(2, (3, 3), 3, 0, false) < energy_cost(0, (3, 3), 3, 0, false));
        assert!(energy_cost(0, (3, 3), 3, 0, false) < energy_cost(1, (3, 3), 3, 0, false));
    }

    #[test]
    fn picks_energy_of_the_hour_smoothly() {
        let mut s = Settings::default();
        s.energy_curve = EnergyCurve {
            enabled: true,
            smooth: true,
            points: vec![EnergyPoint { start: "00:00".into(), energy: 5, energy_max: 0, label: String::new() }],
        };
        let library: Vec<Track> = (0..40).map(|i| tr(&format!("t{i}"), (i % 5 + 1) as u8)).collect();
        // Viene de una canción de energía 1: no salta directamente a 5.
        let p = pick_tracks(&s, &library, &[], &["t0".to_string()], 4, None, None, 1_000_000);
        let e: Vec<u8> = p.iter().map(|id| library.iter().find(|t| &t.id == id).unwrap().energy).collect();
        assert_eq!(e, vec![2, 3, 4, 5], "{e:?}");
    }

    #[test]
    fn wave_goes_one_step_at_a_time() {
        // Desde 3, dentro de 3–5: nunca salta dos niveles ni sale del rango,
        // y en una tanda larga pasa por los tres niveles.
        for salt in 0..20u64 {
            let mut seq = vec![3u8];
            for _ in 0..30 {
                let n = wave_level(&seq, (3, 5), true, salt);
                assert!((3..=5).contains(&n));
                assert!((n as i32 - *seq.last().unwrap() as i32).abs() <= 1, "{seq:?} -> {n}");
                seq.push(n);
            }
            for lvl in 3..=5 {
                assert!(seq.contains(&lvl), "salt {salt}: {seq:?}");
            }
        }
        // Desde fuera se acerca de uno en uno
        assert_eq!(wave_level(&[1], (3, 5), true, 0), 2);
        assert_eq!(wave_level(&[], (3, 5), true, 0), 3);
    }

    #[test]
    fn picks_follow_the_wave_in_range() {
        let mut s = Settings::default();
        s.energy_curve = EnergyCurve {
            enabled: true,
            smooth: true,
            points: vec![EnergyPoint { start: "00:00".into(), energy: 3, energy_max: 5, label: String::new() }],
        };
        let library: Vec<Track> = (0..200).map(|i| tr(&format!("t{i}"), (i % 5 + 1) as u8)).collect();
        let p = pick_tracks(&s, &library, &[], &[], 20, None, None, 1_000_000);
        let e: Vec<u8> = p.iter().map(|id| library.iter().find(|t| &t.id == id).unwrap().energy).collect();
        assert!(e.iter().all(|x| (3..=5).contains(x)), "{e:?}");
        assert!(e.windows(2).all(|w| (w[0] as i32 - w[1] as i32).abs() <= 1), "{e:?}");
        assert!(e.contains(&5) && e.contains(&3), "{e:?}");
    }

    #[test]
    fn language_weights_do_not_loop_on_the_few_with_language() {
        // Lista grande sin idioma puesto y 4 en español que acaban de sonar:
        // no debe volver a ellas.
        let mut s = Settings::default();
        s.language_weights = [("es".to_string(), 100.0)].into_iter().collect();
        let mut library: Vec<Track> = (0..200).map(|i| tr(&format!("m{i}"), 0)).collect();
        for i in 0..4 {
            let mut t = tr(&format!("es{i}"), 0);
            t.language = "es".into();
            library.push(t);
        }
        let now = 10_000_000;
        let history: Vec<HistoryEntry> =
            (0..4).map(|i| HistoryEntry { track_id: format!("es{i}"), played_at: now - 300 }).collect();
        let p = pick_tracks(&s, &library, &history, &[], 10, None, None, now);
        assert!(p.iter().all(|id| id.starts_with('m')), "{p:?}");
    }

    #[test]
    fn untagged_preachings_do_not_flood_the_list() {
        // Caso real: muchas predicaciones de un mismo artista sin energía ni tipo
        // y música con energía fuera del rango de esa hora.
        let mut s = Settings::default();
        s.repeat_artist_minutes = 60;
        s.energy_curve = EnergyCurve {
            enabled: true,
            smooth: true,
            // Solo energía 3, con pocas canciones de 3 en la biblioteca
            points: vec![EnergyPoint { start: "00:00".into(), energy: 3, energy_max: 3, label: String::new() }],
        };
        let mut library: Vec<Track> = (0..60).map(|i| tr(&format!("m{i}"), [1, 2, 2, 4, 4, 5][i % 6])).collect();
        library.extend((0..3).map(|i| tr(&format!("x{i}"), 3)));
        for i in 0..80 {
            let mut t = tr(&format!("p{i}"), 0);
            t.artist = "Predicadora".into();
            library.push(t);
        }
        let p = pick_tracks(&s, &library, &[], &[], 20, None, None, 1_000_000);
        let preach = p.iter().filter(|id| id.starts_with('p')).count();
        assert!(preach <= 2, "{p:?}");
    }
}

#[cfg(test)]
mod media_type_tests {
    use super::*;

    #[test]
    fn media_rules_fall_back_sensibly() {
        let mut s = Settings::default();
        assert_eq!(s.media_rule("jingle").transition, "constant");
        assert!(!s.media_rule("commercial").in_music);
        assert!(s.media_rule("").in_music && s.media_rule("music").in_music);
        // Tipo propio borrado: como la música
        assert!(s.media_rule("tipo-x1y2").in_music);
        // Ajustes antiguos sin la lista: los de serie
        s.media_types.clear();
        assert_eq!(s.media_rule("program").transition, "constant");
        // Uno propio
        s.media_types = default_media_types();
        s.media_types.push(MediaTypeCfg { id: "cuna".into(), label: "Cuña".into(), transition: "dry".into(), in_music: false, ..Default::default() });
        assert_eq!(s.media_rule("cuna").transition, "dry");
    }
}
