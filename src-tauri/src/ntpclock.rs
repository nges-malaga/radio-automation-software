//! Hora de Internet (NTP) para todo lo que sale al exterior.
//!
//! El reloj de Windows del ordenador de emisión puede ir desfasado. No se toca: al arrancar y cada
//! 5 minutos se mide el desfase respecto a un servidor NTP (time.cloudflare.com, pool.ntp.org; si
//! el UDP 123 está cerrado, la hora de Cloudflare por HTTPS) y se suma donde la hora sale fuera:
//! historial de emisión (STARTTIME/LASTPLAYED de la API, nube), avisos y marcas.
//!
//! `now()` → hora NTP como `SystemTime`; `now_secs()` / `now_ms()` → epoch.

use std::net::UdpSocket;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const NTP_EPOCH: f64 = 2_208_988_800.0;
const SERVERS: [&str; 2] = ["time.cloudflare.com:123", "pool.ntp.org:123"];
const REFRESH: Duration = Duration::from_secs(300);

static OFFSET_MS: AtomicI64 = AtomicI64::new(0);
static SYNCED: AtomicBool = AtomicBool::new(false);
static STATUS: Mutex<Option<ClockStatus>> = Mutex::new(None);

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockStatus {
    /// Hora NTP − hora de Windows, en ms (positivo: Windows va atrasado)
    pub offset_ms: i64,
    pub server: String,
    /// Epoch ms (NTP) de la última medición
    pub synced_at: i64,
    pub rtt_ms: i64,
    pub error: String,
}

fn sys_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Desfase actual (ms) que hay que sumar al reloj de Windows.
pub fn offset_ms() -> i64 {
    OFFSET_MS.load(Ordering::Relaxed)
}

/// Hora NTP en ms.
pub fn now_ms() -> i64 {
    sys_ms() + offset_ms()
}

/// Hora NTP en segundos.
pub fn now_secs() -> u64 {
    (now_ms().max(0) / 1000) as u64
}

/// Hora NTP como `SystemTime`.
pub fn now() -> SystemTime {
    let off = offset_ms();
    let t = SystemTime::now();
    if off >= 0 {
        t + Duration::from_millis(off as u64)
    } else {
        t.checked_sub(Duration::from_millis((-off) as u64)).unwrap_or(t)
    }
}

pub fn status() -> ClockStatus {
    STATUS.lock().ok().and_then(|g| g.clone()).unwrap_or(ClockStatus {
        offset_ms: offset_ms(),
        server: String::new(),
        synced_at: 0,
        rtt_ms: 0,
        error: if SYNCED.load(Ordering::Relaxed) { String::new() } else { "aún sin medir".into() },
    })
}

fn read_ts(b: &[u8], off: usize) -> f64 {
    let s = u32::from_be_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]) as f64;
    let f = u32::from_be_bytes([b[off + 4], b[off + 5], b[off + 6], b[off + 7]]) as f64;
    (s - NTP_EPOCH) * 1000.0 + f / 4_294_967_296.0 * 1000.0
}

/// Una consulta SNTP: (desfase ms, ida y vuelta ms).
pub fn query(server: &str) -> Result<(f64, f64), String> {
    let sock = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
    sock.set_read_timeout(Some(Duration::from_secs(3))).ok();
    sock.connect(server).map_err(|e| format!("{server}: {e}"))?;
    let mut pkt = [0u8; 48];
    pkt[0] = 0x23; // versión 4, modo cliente
    let t1 = sys_ms() as f64;
    let t1i = Instant::now();
    sock.send(&pkt).map_err(|e| format!("{server}: {e}"))?;
    let mut buf = [0u8; 64];
    let n = sock.recv(&mut buf).map_err(|e| format!("{server}: {e}"))?;
    let t4 = t1 + t1i.elapsed().as_secs_f64() * 1000.0;
    if n < 48 || (buf[0] & 0x07) != 4 || buf[1] == 0 || buf[1] > 15 {
        return Err(format!("{server}: respuesta no válida"));
    }
    let t2 = read_ts(&buf, 32);
    let t3 = read_ts(&buf, 40);
    Ok((((t2 - t1) + (t3 - t4)) / 2.0, (t4 - t1) - (t3 - t2)))
}

/// Respaldo sin UDP: «ts=1733650000.123» de https://time.cloudflare.com/cdn-cgi/trace.
fn https_time() -> Result<(f64, f64), String> {
    let t1 = sys_ms() as f64;
    let t1i = Instant::now();
    let body = ureq::get("https://time.cloudflare.com/cdn-cgi/trace")
        .timeout(Duration::from_secs(4))
        .call()
        .map_err(|e| e.to_string())?
        .into_string()
        .map_err(|e| e.to_string())?;
    let rtt = t1i.elapsed().as_secs_f64() * 1000.0;
    let ts = body
        .lines()
        .find_map(|l| l.strip_prefix("ts="))
        .and_then(|v| v.trim().parse::<f64>().ok())
        .ok_or("HTTPS: respuesta sin hora")?;
    Ok((ts * 1000.0 - (t1 + rtt / 2.0), rtt))
}

/// Mide el desfase (varias consultas; se queda la de menor ida y vuelta).
pub fn sync_now() -> ClockStatus {
    let mut best: Option<(f64, f64, String)> = None;
    let mut last_err = String::new();
    'outer: for s in SERVERS {
        for _ in 0..3 {
            match query(s) {
                Ok((off, rtt)) => {
                    if best.as_ref().map_or(true, |b| rtt < b.1) {
                        best = Some((off, rtt, s.trim_end_matches(":123").to_string()));
                    }
                }
                Err(e) => last_err = e,
            }
        }
        if best.is_some() {
            break 'outer;
        }
    }
    if best.is_none() {
        match https_time() {
            Ok((off, rtt)) => best = Some((off, rtt, "time.cloudflare.com (HTTPS)".into())),
            Err(e) => last_err = e,
        }
    }
    let st = match best {
        Some((off, rtt, server)) => {
            let off = off.round() as i64;
            let prev = OFFSET_MS.swap(off, Ordering::Relaxed);
            if !SYNCED.swap(true, Ordering::Relaxed) || (off - prev).abs() > 50 {
                crate::perflog::note(&format!(
                    "Hora NTP: el reloj de Windows va {:+.3} s respecto a {server}",
                    -(off as f64) / 1000.0
                ));
            }
            ClockStatus { offset_ms: off, server, synced_at: sys_ms() + off, rtt_ms: rtt.round() as i64, error: String::new() }
        }
        None => ClockStatus {
            offset_ms: offset_ms(),
            server: String::new(),
            synced_at: 0,
            rtt_ms: 0,
            error: if last_err.is_empty() { "sin respuesta".into() } else { last_err },
        },
    };
    if let Ok(mut g) = STATUS.lock() {
        *g = Some(st.clone());
    }
    st
}

/// Primera medición y refresco cada 5 minutos (en segundo plano).
pub fn start() {
    std::thread::Builder::new()
        .name("hora-ntp".into())
        .spawn(|| loop {
            sync_now();
            std::thread::sleep(REFRESH);
        })
        .ok();
}

/// Para la interfaz: desfase y última medición.
#[tauri::command]
pub fn clock_status() -> ClockStatus {
    status()
}

/// Vuelve a medir ahora.
#[tauri::command]
pub async fn clock_sync() -> ClockStatus {
    tauri::async_runtime::spawn_blocking(sync_now).await.unwrap_or_else(|_| status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_fake_server() {
        // Un «NTP» local que va 7,5 s por delante.
        let srv = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = srv.local_addr().unwrap();
        std::thread::spawn(move || {
            let mut b = [0u8; 48];
            let (_, from) = srv.recv_from(&mut b).unwrap();
            let mut out = [0u8; 48];
            out[0] = 0x24;
            out[1] = 2;
            let w = |o: &mut [u8; 48], at: usize, ms: f64| {
                let t = ms / 1000.0 + NTP_EPOCH;
                o[at..at + 4].copy_from_slice(&(t.floor() as u32).to_be_bytes());
                o[at + 4..at + 8].copy_from_slice(&(((t % 1.0) * 4_294_967_296.0) as u32).to_be_bytes());
            };
            let now = sys_ms() as f64 + 7500.0;
            w(&mut out, 32, now);
            w(&mut out, 40, now);
            srv.send_to(&out, from).unwrap();
        });
        let (off, rtt) = query(&addr.to_string()).unwrap();
        assert!((off - 7500.0).abs() < 50.0, "desfase {off}");
        assert!(rtt < 100.0);
    }
}
