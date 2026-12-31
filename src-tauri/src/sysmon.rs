//! Monitor del sistema: carga general (CPU, memoria, red, motor de audio) y,
//! solo cuando se pide el detalle, núcleos, procesos de OmniCaster (WebView,
//! FFmpeg…) y disco. Cada consulta refresca lo justo: muy poco coste.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use serde::Serialize;
use sysinfo::{Disks, Networks, Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{Manager, State};

pub struct SysMon {
    inner: Mutex<Inner>,
}

struct Inner {
    sys: System,
    nets: Networks,
    last_net: Option<Instant>,
}

impl Default for SysMon {
    fn default() -> Self {
        SysMon {
            inner: Mutex::new(Inner { sys: System::new(), nets: Networks::new_with_refreshed_list(), last_net: None }),
        }
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetIf {
    name: String,
    rx_bps: f64,
    tx_bps: f64,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Proc {
    name: String,
    /// % del equipo entero (todos los núcleos = 100)
    cpu: f32,
    mem: u64,
    count: u32,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    /// % de CPU del equipo
    cpu: f32,
    mem_used: u64,
    mem_total: u64,
    /// Bits por segundo (todas las tarjetas de red menos la local)
    rx_bps: f64,
    tx_bps: f64,
    /// % del tiempo que el motor de audio usa de cada bloque (100 = al límite)
    audio_load: f32,
    /// OmniCaster entero (con WebView y FFmpeg): % del equipo y memoria
    app_cpu: f32,
    app_mem: u64,
    // Detalle
    cores: Vec<f32>,
    nets: Vec<NetIf>,
    procs: Vec<Proc>,
    /// Los programas ajenos a OmniCaster que más procesador gastan
    others: Vec<Proc>,
    /// Lo que gastan todos los programas ajenos juntos
    others_cpu: f32,
    disk_free: u64,
    disk_total: u64,
    /// Tarjeta gráfica (None = no hay o no se puede medir)
    #[serde(skip_serializing_if = "Option::is_none")]
    gpu: Option<crate::gpumon::GpuInfo>,
}

fn is_loopback(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n == "lo" || n.contains("loopback")
}

/// Windows enseña cada tarjeta de red varias veces, una por filtro («Ethernet
/// 2-WFP Native MAC Layer LightWeight Filter-0000»), con el mismo tráfico.
fn is_filter_copy(name: &str, all: &[String]) -> bool {
    let numbered = name.rsplit_once('-').is_some_and(|(_, n)| n.len() == 4 && n.bytes().all(|b| b.is_ascii_digit()));
    numbered && all.iter().any(|b| b.len() < name.len() && name.strip_prefix(b.as_str()).is_some_and(|r| r.starts_with('-')))
}

/// Parte de la interfaz según el tipo de proceso de WebView2 (`--type=`).
fn webview_part(cmd: &[std::ffi::OsString]) -> &'static str {
    let kind = cmd.iter().find_map(|a| a.to_str()?.strip_prefix("--type=").map(str::to_string)).unwrap_or_default();
    match kind.as_str() {
        "renderer" => "Interfaz: ventanas",
        "gpu-process" => "Interfaz: dibujo en pantalla",
        "utility" => "Interfaz: red, audio y vídeo",
        _ => "Interfaz (WebView)",
    }
}

/// Grupo al que se suma un proceso hijo de OmniCaster.
fn group_of(name: &str, cmd: &[std::ffi::OsString]) -> &'static str {
    let n = name.to_ascii_lowercase();
    if n.contains("ffmpeg") {
        "FFmpeg (emisión y vídeo)"
    } else if n.contains("webview") || n.contains("webkit") {
        webview_part(cmd)
    } else {
        "Otros procesos de OmniCaster"
    }
}

#[tauri::command]
pub fn sys_stats(app: tauri::AppHandle, mon: State<'_, SysMon>, detail: bool) -> Stats {
    compute(&app, &mon, detail)
}

/// Lo mismo, para otros módulos (el control desde el móvil).
pub fn compute(app: &tauri::AppHandle, mon: &SysMon, detail: bool) -> Stats {
    let mut g = mon.inner.lock().unwrap_or_else(|e| e.into_inner());
    let Inner { sys, nets, last_net } = &mut *g;
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    let ncpu = sys.cpus().len().max(1) as f32;
    let mut s = Stats {
        cpu: sys.global_cpu_usage(),
        mem_used: sys.used_memory(),
        mem_total: sys.total_memory(),
        audio_load: crate::engine::io::audio_load(),
        gpu: crate::gpumon::latest(),
        ..Default::default()
    };

    // Red: diferencia desde la consulta anterior
    nets.refresh(true);
    let dt = last_net.map(|t| t.elapsed().as_secs_f64()).unwrap_or(0.0);
    *last_net = Some(Instant::now());
    let names: Vec<String> = nets.list().keys().cloned().collect();
    for (name, data) in nets.list() {
        if is_loopback(name) || is_filter_copy(name, &names) {
            continue;
        }
        let (rx, tx) = if dt > 0.05 {
            (data.received() as f64 * 8.0 / dt, data.transmitted() as f64 * 8.0 / dt)
        } else {
            (0.0, 0.0)
        };
        s.rx_bps += rx;
        s.tx_bps += tx;
        if detail && (rx > 0.0 || tx > 0.0 || data.total_received() > 0) {
            s.nets.push(NetIf { name: name.clone(), rx_bps: rx, tx_bps: tx });
        }
    }
    s.nets.sort_by(|a, b| (b.rx_bps + b.tx_bps).total_cmp(&(a.rx_bps + a.tx_bps)));

    // Procesos: en resumen solo el propio; en detalle, también sus hijos.
    let me = Pid::from_u32(std::process::id());
    let kind = ProcessRefreshKind::nothing().with_cpu().with_memory();
    if detail {
        // La orden de arranque dice qué parte de la interfaz es (se lee una vez)
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind.with_cmd(sysinfo::UpdateKind::OnlyIfNotSet));
    } else {
        sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[me]), false, kind);
    }
    let mut groups: Vec<Proc> = Vec::new();
    if let Some(p) = sys.process(me) {
        s.app_cpu = p.cpu_usage() / ncpu;
        s.app_mem = p.memory();
        groups.push(Proc { name: "OmniCaster (motor y audio)".into(), cpu: s.app_cpu, mem: s.app_mem, count: 1 });
    }
    if detail {
        // Descendientes (WebView, FFmpeg…): se sube por los padres hasta OmniCaster.
        let procs = sys.processes();
        let mut others: HashMap<String, Proc> = HashMap::new();
        for (pid, p) in procs {
            if *pid == me {
                continue;
            }
            let mut cur = p.parent();
            let mut depth = 0;
            let mut ours = false;
            while let Some(pp) = cur {
                if pp == me {
                    ours = true;
                    break;
                }
                depth += 1;
                if depth > 6 {
                    break;
                }
                cur = procs.get(&pp).and_then(|x| x.parent());
            }
            // En Linux los hilos salen como procesos: ya van sumados en el suyo
            if p.thread_kind().is_some() {
                continue;
            }
            let cpu = p.cpu_usage() / ncpu;
            if !ours {
                // El 0 de Windows es el tiempo libre, no un programa
                if pid.as_u32() != 0 {
                    let name = p.name().to_string_lossy().into_owned();
                    let o = others.entry(name.clone()).or_insert(Proc { name, cpu: 0.0, mem: 0, count: 0 });
                    o.cpu += cpu;
                    o.mem += p.memory();
                    o.count += 1;
                    s.others_cpu += cpu;
                }
                continue;
            }
            let name = group_of(&p.name().to_string_lossy(), p.cmd());
            match groups.iter_mut().find(|g| g.name == name) {
                Some(g) => {
                    g.cpu += cpu;
                    g.mem += p.memory();
                    g.count += 1;
                }
                None => groups.push(Proc { name: name.into(), cpu, mem: p.memory(), count: 1 }),
            }
            s.app_cpu += cpu;
            s.app_mem += p.memory();
        }
        s.others = others.into_values().filter(|o| o.cpu >= 0.5).collect();
        s.others.sort_by(|a, b| b.cpu.total_cmp(&a.cpu));
        s.others.truncate(5);
        s.cores = sys.cpus().iter().map(|c| c.cpu_usage()).collect();
        // Disco donde están los datos (biblioteca, copias…)
        if let Ok(dir) = app.path().app_data_dir() {
            let disks = Disks::new_with_refreshed_list();
            if let Some(d) = disks
                .list()
                .iter()
                .filter(|d| dir.starts_with(d.mount_point()))
                .max_by_key(|d| d.mount_point().as_os_str().len())
            {
                s.disk_free = d.available_space();
                s.disk_total = d.total_space();
            }
        }
    }
    groups.sort_by(|a, b| b.cpu.total_cmp(&a.cpu));
    s.procs = groups;
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_each_network_card_once() {
        let all: Vec<String> = ["Ethernet 2", "Ethernet 2-WFP Native MAC Layer LightWeight Filter-0000", "Ethernet 2-QoS Packet Scheduler-0000", "Wi-Fi", "Ethernet"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let left: Vec<&str> = all.iter().filter(|n| !is_filter_copy(n, &all)).map(|s| s.as_str()).collect();
        assert_eq!(left, ["Ethernet 2", "Wi-Fi", "Ethernet"]);
    }

    #[test]
    fn splits_the_interface() {
        let part = |a: &str| webview_part(&["msedgewebview2.exe".into(), a.into()]);
        assert_eq!(part("--type=renderer"), "Interfaz: ventanas");
        assert_eq!(part("--type=gpu-process"), "Interfaz: dibujo en pantalla");
        assert_eq!(part("--embedded-browser-webview=1"), "Interfaz (WebView)");
    }
}
