//! Vídeo emitido sin salir de la tarjeta gráfica (Windows + NVIDIA).
//!
//! Lo normal: la gráfica captura la ventana de emisión, la imagen baja a la
//! memoria, el procesador la reduce y le cambia el formato de color, y vuelve
//! a subir a la gráfica para comprimirse (NVENC). Aquí se hace todo dentro.
//!
//! Va apagado de serie y no se usa sin haberlo probado antes en este equipo:
//! `probe` graba a la vez la misma imagen por los dos caminos, compara los
//! colores y mide lo que gasta el procesador. Si en antena falla, la salida
//! vuelve sola al modo normal (ver `supervise` en streaming.rs).

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const FILE: &str = "gpu-video.json";
/// Lo que se cambia de la captura normal (ver `program_video_input_args`)
const PLAIN_TAIL: &str = ",hwdownload,format=bgra,format=yuv420p,fps=";
/// La ventana principal: durante la prueba enseña barras de color
const TEST_WINDOW: &str = "(?i)^OmniCaster . Estudio";

/// Resultado de la prueba (se guarda: vale mientras no cambie FFmpeg).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    ffmpeg: String,
    stamp: String,
    /// true: scale_d3d11 pasa la imagen a NV12; false: la convierte NVENC
    nv12: bool,
    /// Quitar las etiquetas de color: el modo normal no las lleva
    untag: bool,
    /// Procesador que gasta FFmpeg en cada modo (% de un núcleo)
    pub cpu_plain: f64,
    pub cpu_gpu: f64,
}

/// Fallo en antena: hasta reiniciar o repetir la prueba, modo normal.
static OFF: Mutex<Option<String>> = Mutex::new(None);

pub fn disable(why: &str) {
    crate::crashlog::note(&format!("Vídeo en la gráfica: falló y se vuelve al modo normal ({why})"));
    if let Ok(mut o) = OFF.lock() {
        *o = Some(why.chars().take(300).collect());
    }
}

fn off_reason() -> Option<String> {
    OFF.lock().ok().and_then(|o| o.clone())
}

/// ¿El corte es de la conexión y no de la gráfica? (entonces no se cambia de modo)
pub fn is_network(reason: &str) -> bool {
    let r = reason.to_ascii_lowercase();
    let has = |l: &[&str]| l.iter().any(|w| r.contains(w));
    !has(&["d3d11", "nvenc", "gfxcapture", "capture", "hwaccel", "hw_frames", "filter"])
        && has(&["connection", "network", "rtmp", "timed out", "broken pipe", "10053", "10054", "10060", "i/o error", "tls", "http", "resolve"])
}

fn stamp(ffmpeg: &Path) -> String {
    let Ok(m) = std::fs::metadata(ffmpeg) else { return String::new() };
    let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
    format!("{}-{t}", m.len())
}

fn load(data_dir: &Path, ffmpeg: &Path) -> Option<Probe> {
    let p: Probe = serde_json::from_slice(&std::fs::read(data_dir.join(FILE)).ok()?).ok()?;
    (p.ffmpeg == ffmpeg.to_string_lossy() && p.stamp == stamp(ffmpeg) && !p.stamp.is_empty()).then_some(p)
}

/// Los mismos argumentos sin bajar la imagen de la gráfica. None = no es una
/// salida que se pueda hacer así (otra fuente, otro compresor, recortes…).
fn rewrite(args: &[String], nv12: bool, untag: bool) -> Option<Vec<String>> {
    let after = |k: &str| args.iter().position(|a| a == k).and_then(|i| args.get(i + 1));
    if after("-c:v")? != "h264_nvenc" {
        return None;
    }
    if args.iter().any(|a| a == "-filter_complex") || after("-vf").is_some_and(|f| !f.starts_with("setpts=") || f.contains(',')) {
        return None;
    }
    let (w, h) = after("-s")?.split_once('x')?;
    let (w, h): (u32, u32) = (w.parse().ok()?, h.parse().ok()?);
    let mut out = Vec::with_capacity(args.len() + 4);
    let mut captured = false;
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if let Some((head, fps)) = a.strip_prefix("gfxcapture=").and_then(|r| r.split_once(PLAIN_TAIL)) {
            captured = true;
            // Reserva de imágenes: NVENC retiene alguna mientras comprime
            let nv = if nv12 { ",scale_d3d11=format=nv12" } else { "" };
            out.push(format!(
                "gfxcapture={head}:width={w}:height={h}:resize_mode=scale:scale_mode=bicubic:extra_hw_frames=16,fps={fps}{nv}"
            ));
        } else if a == "-s" || a == "-pix_fmt" {
            i += 1;
        } else if a == "h264_nvenc" {
            out.extend([a.clone(), "-delay".into(), "0".into()]);
            if untag {
                out.extend(["-bsf:v".into(), UNTAG.into()]);
            }
        } else {
            out.push(a.clone());
        }
        i += 1;
    }
    captured.then_some(out)
}

const UNTAG: &str = "h264_metadata=video_full_range_flag=0:colour_primaries=2:transfer_characteristics=2:matrix_coefficients=2";

/// Argumentos para la gráfica, si está activado, probado y vale para esta salida.
pub fn apply(args: &[String], ffmpeg: &Path, enabled: bool, data_dir: &Path) -> Option<Vec<String>> {
    if !enabled || !cfg!(windows) || off_reason().is_some() {
        return None;
    }
    let p = load(data_dir, ffmpeg)?;
    rewrite(args, p.nv12, p.untag)
}

/// Ejecuta FFmpeg con tiempo máximo: (salida, mensajes).
fn run(ffmpeg: &Path, args: &[String], limit: Duration) -> Result<(Vec<u8>, String), String> {
    use std::io::Read;
    let mut cmd = Command::new(ffmpeg);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    crate::streaming::configure_no_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let (mut so, mut se) = (child.stdout.take(), child.stderr.take());
    let out = std::thread::spawn(move || {
        let mut b = Vec::new();
        if let Some(s) = so.as_mut() {
            let _ = s.read_to_end(&mut b);
        }
        b
    });
    let err = std::thread::spawn(move || {
        let mut b = Vec::new();
        if let Some(s) = se.as_mut() {
            let _ = s.read_to_end(&mut b);
        }
        String::from_utf8_lossy(&b).into_owned()
    });
    let start = Instant::now();
    let ok = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st.success()),
            Ok(None) if start.elapsed() < limit => std::thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    match ok {
        Some(true) => Ok((out, err)),
        Some(false) => Err(why(&err)),
        None => Err("la prueba no terminó a tiempo".into()),
    }
}

/// La línea que explica el fallo.
fn why(err: &str) -> String {
    let lines: Vec<&str> = err.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    lines
        .iter()
        .find(|l| {
            let l = l.to_ascii_lowercase();
            ["d3d11", "nvenc", "gfxcapture", "no such filter", "option", "driver"].iter().any(|w| l.contains(w))
                && ["error", "fail", "not ", "no such", "invalid", "cannot", "unable"].iter().any(|w| l.contains(w))
        })
        .or(lines.last())
        .map(|l| l.chars().take(300).collect())
        .unwrap_or_else(|| "FFmpeg se cerró sin decir por qué".into())
}

fn sv(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// Etiquetas de color de un vídeo: lo que va entre paréntesis en
/// «yuv420p(tv, bt470bg/…, progressive)», sin el barrido.
fn color_tags(info: &str) -> String {
    let Some(rest) = info.lines().find(|l| l.contains("Video: h264")).and_then(|l| l.split("yuv420p").nth(1)) else {
        return String::new();
    };
    let Some(inner) = rest.strip_prefix('(').and_then(|r| r.split(')').next()) else { return String::new() };
    inner.split(',').map(str::trim).filter(|t| *t != "progressive").collect::<Vec<_>>().join(",")
}

/// Miniaturas de 32×18 (YUV 4:4:4) de cada fotograma, y las etiquetas de color.
fn thumbs(ffmpeg: &Path, file: &Path) -> Result<(Vec<u8>, String), String> {
    let mut a = sv(&["-hide_banner", "-nostdin", "-i"]);
    a.push(file.to_string_lossy().into_owned());
    a.extend(sv(&["-vf", "scale=32:18:flags=area,format=yuv444p", "-f", "rawvideo", "pipe:1"]));
    let (raw, info) = run(ffmpeg, &a, Duration::from_secs(20))?;
    Ok((raw, color_tags(&info)))
}

const PLANE: usize = 32 * 18;

/// Diferencia media de color entre dos grabaciones (0..255) y cuánto color
/// había (diferencia entre el más y el menos azul/rojo): con una imagen gris
/// la comparación no diría nada.
fn difference(a: &[u8], b: &[u8]) -> Option<(f64, u8)> {
    let frames = (a.len() / (PLANE * 3)).min(b.len() / (PLANE * 3));
    if frames < 10 {
        return None;
    }
    let (a, b) = (&a[..frames * PLANE * 3], &b[..frames * PLANE * 3]);
    let mut worst: f64 = 0.0;
    for plane in 0..3 {
        let mut sum = 0u64;
        for f in 0..frames {
            let at = (f * 3 + plane) * PLANE;
            sum += a[at..at + PLANE].iter().zip(&b[at..at + PLANE]).map(|(x, y)| x.abs_diff(*y) as u64).sum::<u64>();
        }
        worst = worst.max(sum as f64 / (frames * PLANE) as f64);
    }
    let last = &a[(frames - 1) * PLANE * 3 + PLANE..];
    let (lo, hi) = last.iter().fold((255u8, 0u8), |(l, h), v| (l.min(*v), h.max(*v)));
    Some((worst, hi - lo))
}

/// Procesador gastado, en % de un núcleo (línea «bench:» de `-benchmark`).
fn bench_cpu(info: &str) -> Option<f64> {
    let line = info.lines().rev().find(|l| l.contains("bench: utime="))?;
    let n = |k: &str| line.split(k).nth(1)?.split('s').next()?.trim().parse::<f64>().ok();
    let r = n("rtime=")?;
    (r > 0.5).then(|| (n("utime=")? + n("stime=")?).checked_percent(r))?
}

trait Percent {
    fn checked_percent(self, of: f64) -> Option<f64>;
}
impl Percent for f64 {
    fn checked_percent(self, of: f64) -> Option<f64> {
        let v = self / of * 100.0;
        v.is_finite().then_some((v * 10.0).round() / 10.0)
    }
}

/// La salida normal de prueba: la ventana principal a 720p, 30 fps.
fn plain_test(enc: &[&str], secs: &str) -> Vec<String> {
    let mut a = sv(&["-hide_banner", "-nostdin", "-nostats", "-benchmark", "-y", "-f", "lavfi", "-i"]);
    a.push(format!("gfxcapture=window_title='{TEST_WINDOW}':max_framerate=30:capture_cursor=0{PLAIN_TAIL}30"));
    a.extend(sv(enc));
    a.extend(sv(&["-r", "30", "-s", "1280x720", "-b:v", "4000k", "-g", "60", "-t", secs, "-f", "null", "-"]));
    a
}

/// Un solo FFmpeg graba la misma imagen por los dos caminos.
fn pair_test(enc: &[&str], nv12: bool, normal: &Path, gpu: &Path) -> Vec<String> {
    let mut a = sv(&["-hide_banner", "-nostdin", "-nostats", "-y", "-f", "lavfi", "-i"]);
    a.push(format!(
        "gfxcapture=window_title='{TEST_WINDOW}':max_framerate=30:capture_cursor=0:width=1280:height=720:resize_mode=scale:scale_mode=bicubic:extra_hw_frames=24,fps=30"
    ));
    let tail = if nv12 { "scale_d3d11=format=nv12" } else { "null" };
    a.extend(sv(&["-filter_complex"]));
    a.push(format!("[0:v]split[a][b];[a]hwdownload,format=bgra,format=yuv420p[n];[b]{tail}[g]"));
    let end = sv(&["-r", "30", "-b:v", "6000k", "-g", "60", "-t", "2", "-f", "h264"]);
    a.extend(sv(&["-map", "[n]"]));
    a.extend(sv(enc));
    a.extend(end.clone());
    a.push(normal.to_string_lossy().into_owned());
    a.extend(sv(&["-map", "[g]"]));
    let mut skip = false;
    for e in enc {
        if skip || *e == "-pix_fmt" {
            skip = !skip;
            continue;
        }
        a.push(e.to_string());
    }
    a.extend(sv(&["-delay", "0"]));
    a.extend(end);
    a.push(gpu.to_string_lossy().into_owned());
    a
}

/// La prueba completa. La ventana principal debe estar enseñando las barras.
fn probe(ffmpeg: &Path) -> Result<Probe, String> {
    let enc = crate::hwenc::nvenc(ffmpeg).ok_or("En este equipo no funciona la compresión de NVIDIA (NVENC), y este modo la necesita.")?;
    let dir = std::env::temp_dir().join(format!("omnicaster-gpu-{}", std::process::id()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let res = (|| {
        let (n, g) = (dir.join("normal.h264"), dir.join("gpu.h264"));
        let mut reasons: Vec<String> = Vec::new();
        for nv12 in [false, true] {
            let step = (|| -> Result<Probe, String> {
                run(ffmpeg, &pair_test(&enc, nv12, &n, &g), Duration::from_secs(20))?;
                let ((a, ta), (b, tb)) = (thumbs(ffmpeg, &n)?, thumbs(ffmpeg, &g)?);
                let (diff, color) = difference(&a, &b).ok_or("no llegó imagen suficiente")?;
                if color < 80 {
                    return Err("no se veían las barras de color: deja OmniCaster a la vista durante la prueba".into());
                }
                if diff > 3.0 {
                    return Err(format!("los colores cambian (diferencia media {diff:.1} de 255)"));
                }
                // Los espectadores deben recibir las mismas etiquetas que hoy
                if ta != tb && !ta.is_empty() {
                    return Err(format!("las etiquetas de color no coinciden ({ta} / {tb})"));
                }
                let untag = ta != tb;
                let plain = plain_test(&enc, "5");
                let gpu = rewrite(&plain, nv12, untag).ok_or("no se pudo preparar la prueba")?;
                let cpu = |args: &[String]| -> Result<f64, String> {
                    let (_, info) = run(ffmpeg, args, Duration::from_secs(20))?;
                    bench_cpu(&info).ok_or_else(|| "no se pudo medir el procesador".to_string())
                };
                let (cpu_plain, cpu_gpu) = (cpu(&plain)?, cpu(&gpu)?);
                if cpu_gpu >= cpu_plain {
                    return Err(format!("no ahorra procesador ({cpu_plain} % de un núcleo en el modo normal, {cpu_gpu} % en la gráfica)"));
                }
                Ok(Probe { ffmpeg: ffmpeg.to_string_lossy().into_owned(), stamp: stamp(ffmpeg), nv12, untag, cpu_plain, cpu_gpu })
            })();
            match step {
                Ok(p) => return Ok(p),
                Err(e) => {
                    crate::crashlog::note(&format!("Vídeo en la gráfica, prueba {}: {e}", if nv12 { "NV12" } else { "directa" }));
                    if !reasons.contains(&e) {
                        reasons.push(e);
                    }
                }
            }
        }
        Err(reasons.join("; "))
    })();
    let _ = std::fs::remove_dir_all(&dir);
    res
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuVideoStatus {
    /// Prueba superada con el FFmpeg actual
    pub probe: Option<Probe>,
    /// Falló en antena y se volvió al modo normal
    pub off: Option<String>,
}

#[tauri::command]
pub async fn gpu_video_status(app: AppHandle) -> GpuVideoStatus {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.state::<crate::AppState>().data_dir.clone();
        GpuVideoStatus { probe: crate::streaming::find_ffmpeg(&app).and_then(|f| load(&dir, &f)), off: off_reason() }
    })
    .await
    .unwrap_or(GpuVideoStatus { probe: None, off: None })
}

/// Prueba el modo en este equipo. Se niega con vídeo en antena; el
/// audio puede seguir (las barras solo tapan la ventana principal).
#[tauri::command]
pub async fn gpu_video_test(app: AppHandle) -> Result<Probe, String> {
    if !cfg!(windows) {
        return Err("Solo está disponible en Windows.".into());
    }
    if crate::streaming::video_on_air(&app.state::<crate::streaming::StreamingState>()) {
        return Err("Se está emitiendo vídeo: detén la emisión de vídeo para hacer la prueba (el audio puede seguir).".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.state::<crate::AppState>().data_dir.clone();
        let ffmpeg: PathBuf = crate::streaming::find_ffmpeg(&app).ok_or("No se encuentra FFmpeg")?;
        let p = probe(&ffmpeg)?;
        std::fs::write(dir.join(FILE), serde_json::to_vec_pretty(&p).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        if let Ok(mut o) = OFF.lock() {
            *o = None;
        }
        Ok(p)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn normal() -> Vec<String> {
        sv(&[
            "-f", "s16le", "-i", "pipe:0", "-f", "lavfi", "-i",
            "gfxcapture=window_title='(?i)^OmniCaster Programa$':max_framerate=25:capture_cursor=0,hwdownload,format=bgra,format=yuv420p,fps=25",
            "-vf", "setpts=PTS+0.2/TB", "-map", "1:v:0", "-map", "0:a:0?", "-c:v", "h264_nvenc", "-preset", "p4", "-pix_fmt", "yuv420p",
            "-r", "25", "-s", "1280x720", "-b:v", "3000k", "-c:a", "aac", "-f", "flv", "rtmp://x/y",
        ])
    }

    #[test]
    fn keeps_the_image_on_the_card() {
        let s = rewrite(&normal(), false, false).unwrap().join(" ");
        assert!(s.contains("capture_cursor=0:width=1280:height=720:resize_mode=scale:scale_mode=bicubic:extra_hw_frames=16,fps=25 -vf setpts=PTS+0.2/TB"), "{s}");
        assert!(!s.contains("hwdownload") && !s.contains("-pix_fmt") && !s.contains("-s 1280"), "{s}");
        assert!(s.contains("-c:v h264_nvenc -delay 0 -preset p4 -r 25 -b:v 3000k -c:a aac"), "{s}");
        let s = rewrite(&normal(), true, true).unwrap().join(" ");
        assert!(s.contains("fps=25,scale_d3d11=format=nv12 ") && s.contains("-bsf:v h264_metadata"), "{s}");
    }

    #[test]
    fn leaves_other_outputs_alone() {
        let swap = |from: &str, to: &str| normal().into_iter().map(|a| if a == from { to.to_string() } else { a }).collect::<Vec<_>>();
        assert!(rewrite(&swap("h264_nvenc", "libx264"), false, false).is_none());
        assert!(rewrite(&swap("setpts=PTS+0.2/TB", "crop=10:10,scale=20:20"), false, false).is_none());
        let other: Vec<String> = normal().into_iter().map(|a| if a.starts_with("gfxcapture") { "http://127.0.0.1/scene?x".into() } else { a }).collect();
        assert!(rewrite(&other, false, false).is_none());
    }

    #[test]
    fn the_real_rtmp_arguments_can_be_rewritten() {
        let args = crate::streaming::test_rtmp_program_args();
        let args: Vec<String> = args.into_iter().map(|a| if a == "libx264" { "h264_nvenc".into() } else { a }).collect();
        assert!(rewrite(&args, false, false).is_some(), "{args:?}");
    }

    #[test]
    fn tells_network_from_card() {
        assert!(is_network("av_interleaved_write_frame(): Broken pipe"));
        assert!(is_network("Error writing trailer of rtmp://a: Error number -10054 occurred"));
        assert!(!is_network("[h264_nvenc] OpenEncodeSessionEx failed: I/O error"));
        assert!(!is_network("la imagen o el envío se quedó parado"));
    }

    #[test]
    fn reads_tags_and_cpu() {
        assert_eq!(color_tags("  Stream #0:0: Video: h264 (High), yuv420p(progressive), 1280x720"), "");
        assert_eq!(color_tags("  Stream #0:0: Video: h264 (High), yuv420p(tv, bt470bg/unknown/unknown, progressive), 1280x720"), "tv,bt470bg/unknown/unknown");
        assert_eq!(bench_cpu("x\nbench: utime=1.000s stime=0.500s rtime=5.000s\nbench: maxrss=1KiB"), Some(30.0));
    }

    /// Con el FFmpeg de este equipo: mismas barras = sin diferencia; con otra
    /// matriz de color (lo que se teme de la gráfica) = se nota y se rechaza.
    #[test]
    fn notices_a_colour_change() {
        let ff = Path::new("/usr/bin/ffmpeg");
        if !ff.is_file() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("oc-gpu-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let make = |name: &str, vf: &str| {
            let f = dir.join(name);
            let mut a = sv(&["-v", "error", "-y", "-f", "lavfi", "-i", "smptebars=s=1280x720:r=30,format=bgra", "-vf", vf, "-c:v", "libx264", "-t", "1", "-f", "h264"]);
            a.push(f.to_string_lossy().into_owned());
            run(ff, &a, Duration::from_secs(20)).unwrap();
            thumbs(ff, &f).unwrap()
        };
        let a = make("a", "format=yuv420p");
        let b = make("b", "format=yuv420p,noise=alls=3");
        let c = make("c", "scale=out_color_matrix=bt709,format=yuv420p");
        let _ = std::fs::remove_dir_all(&dir);
        let (same, color) = difference(&a.0, &b.0).unwrap();
        let (shift, _) = difference(&a.0, &c.0).unwrap();
        eprintln!("igual {same:.2} · otra matriz {shift:.2} · color {color}");
        assert!(same < 2.0 && color > 80, "{same} {color}");
        assert!(shift > 3.0, "{shift}");
    }
}
