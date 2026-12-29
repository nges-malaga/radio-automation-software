//! Protocolo `media://` para los archivos que el protocolo de recursos de
//! Tauri sirve con un tipo que el WebView no reproduce: los .m4v se detectan
//! como `video/x-m4v` y Chromium/WebView2 los rechaza. Aqui se sirven como
//! `video/mp4` (son MP4), con peticiones por rangos para poder buscar.

use std::io::{Read, Seek, SeekFrom};

use tauri::http::{header, Request, Response, StatusCode};

/// Extensiones que pasan por aqui. Ademas de .m4v, los videos y las
/// portadas que dibuja la ventana «Lo que suena» en un lienzo: este protocolo
/// manda Access-Control-Allow-Origin y el lienzo no queda «contaminado» (si
/// no, no se podria sacar la imagen como JPEG).
pub const EXTENSIONS: [&str; 13] =
    ["m4v", "mp4", "mov", "webm", "mkv", "ogv", "jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"];

const CHUNK: u64 = 4 * 1024 * 1024;

fn mime(ext: &str) -> &'static str {
    match ext {
        "m4v" | "mp4" | "mov" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "ogv" => "video/ogg",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    }
}

fn error(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(status).body(Vec::new()).unwrap_or_default()
}

/// Ruta del archivo a partir de la URL (media://localhost/<ruta codificada>
/// o http://media.localhost/<ruta codificada> en Windows).
fn path_of(req: &Request<Vec<u8>>) -> String {
    let raw = req.uri().path().trim_start_matches('/');
    let bytes: Vec<u8> = percent_encoding::percent_decode(raw.as_bytes()).collect();
    String::from_utf8_lossy(&bytes).into_owned()
}

/// "bytes=inicio-fin" (fin opcional).
fn parse_range(v: &str, len: u64) -> Option<(u64, u64)> {
    let v = v.trim().strip_prefix("bytes=")?;
    let (a, b) = v.split_once('-')?;
    let (start, end) = if a.is_empty() {
        // Ultimos N bytes
        let n: u64 = b.parse().ok()?;
        (len.saturating_sub(n), len.saturating_sub(1))
    } else {
        let s: u64 = a.parse().ok()?;
        let e = if b.is_empty() { len.saturating_sub(1) } else { b.parse::<u64>().ok()?.min(len.saturating_sub(1)) };
        (s, e)
    };
    (start <= end && start < len).then_some((start, end))
}

pub fn handle(req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = path_of(req);
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    // Solo archivos multimedia: este protocolo no sirve cualquier archivo.
    if !EXTENSIONS.contains(&ext.as_str()) {
        return error(StatusCode::FORBIDDEN);
    }
    let Ok(mut file) = std::fs::File::open(&path) else { return error(StatusCode::NOT_FOUND) };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).map(|v| parse_range(v, len));
    let (start, end, partial) = match range {
        Some(None) => {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                .body(Vec::new())
                .unwrap_or_default();
        }
        Some(Some((s, e))) => (s, e.min(s + CHUNK - 1), true),
        // Una imagen va entera (no se pide por trozos).
        None if mime(&ext).starts_with("image/") => (0, len.saturating_sub(1), false),
        None => (0, len.saturating_sub(1).min(CHUNK - 1), len > CHUNK),
    };
    let mut buf = vec![0u8; if len == 0 { 0 } else { (end - start + 1) as usize }];
    if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut buf).is_err() {
        return error(StatusCode::INTERNAL_SERVER_ERROR);
    }
    let mut b = Response::builder()
        .header(header::CONTENT_TYPE, mime(&ext))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CONTENT_LENGTH, buf.len().to_string());
    if partial {
        b = b.status(StatusCode::PARTIAL_CONTENT).header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"));
    } else {
        b = b.status(StatusCode::OK);
    }
    b.body(buf).unwrap_or_default()
}

// ------------------------------------------------------------ servidor local (Linux)

/// En Linux los reproductores de WebKitGTK (cue, vídeos) no abren los
/// protocolos propios de la app («asset://», «media://»): la petición se queda
/// colgada y no suena nada. Se les sirve lo mismo por HTTP en 127.0.0.1, con
/// una clave nueva en cada arranque para que ningún otro programa lo use.
/// Devuelve «http://127.0.0.1:<puerto>/<clave>/» ("" si no se pudo abrir).
#[tauri::command]
pub fn media_base() -> String {
    if cfg!(target_os = "linux") { media_server() } else { String::new() }
}

/// La misma, en cualquier sistema: la ventana del mando táctil es una página
/// web y no puede abrir los protocolos de la app.
#[tauri::command]
pub fn media_server() -> String {
    static BASE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    BASE.get_or_init(|| serve().unwrap_or_default()).clone()
}

const AUDIO: [(&str, &str); 14] = [
    ("mp3", "audio/mpeg"), ("flac", "audio/flac"), ("wav", "audio/wav"), ("m4a", "audio/mp4"), ("aac", "audio/aac"),
    ("ogg", "audio/ogg"), ("oga", "audio/ogg"), ("opus", "audio/ogg"), ("aif", "audio/aiff"), ("aiff", "audio/aiff"),
    ("wma", "audio/x-ms-wma"), ("mp2", "audio/mpeg"), ("wv", "audio/x-wavpack"), ("ape", "audio/x-ape"),
];

fn serve() -> Option<String> {
    let server = tiny_http::Server::http("127.0.0.1:0").ok()?;
    let port = server.server_addr().to_ip()?.port();
    let key = uuid::Uuid::new_v4().simple().to_string();
    let base = format!("http://127.0.0.1:{port}/{key}/");
    std::thread::Builder::new()
        .name("oc-media".into())
        .spawn(move || {
            for req in server.incoming_requests() {
                let key = key.clone();
                std::thread::spawn(move || answer(req, &key));
            }
        })
        .ok()?;
    Some(base)
}

fn answer(req: tiny_http::Request, key: &str) {
    let head = |k: &str, v: &str| tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).ok();
    let fail = |req: tiny_http::Request, code: u16| {
        let _ = req.respond(tiny_http::Response::empty(code));
    };
    let url = req.url().split('?').next().unwrap_or("").to_string();
    let Some(raw) = url.strip_prefix('/').and_then(|u| u.strip_prefix(key)).and_then(|u| u.strip_prefix('/')) else {
        return fail(req, 403);
    };
    let bytes: Vec<u8> = percent_encoding::percent_decode(raw.as_bytes()).collect();
    let path = String::from_utf8_lossy(&bytes).into_owned();
    let ext = std::path::Path::new(&path).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let kind = match AUDIO.iter().find(|(e, _)| *e == ext) {
        Some((_, m)) => *m,
        None if EXTENSIONS.contains(&ext.as_str()) => mime(&ext),
        None => return fail(req, 403),
    };
    let Ok(mut file) = std::fs::File::open(&path) else { return fail(req, 404) };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let range = req.headers().iter().find(|h| h.field.equiv("Range")).map(|h| parse_range(h.value.as_str(), len));
    let (start, end, code) = match range {
        Some(None) => return fail(req, 416),
        Some(Some((s, e))) => (s, e, 206),
        None => (0, len.saturating_sub(1), 200),
    };
    if file.seek(SeekFrom::Start(start)).is_err() {
        return fail(req, 500);
    }
    let n = if len == 0 { 0 } else { end - start + 1 };
    let mut headers: Vec<_> = [
        head("Content-Type", kind),
        head("Accept-Ranges", "bytes"),
        head("Access-Control-Allow-Origin", "*"),
    ]
    .into_iter()
    .flatten()
    .collect();
    if code == 206 {
        headers.extend(head("Content-Range", &format!("bytes {start}-{end}/{len}")));
    }
    let _ = req.respond(tiny_http::Response::new(tiny_http::StatusCode(code), headers, file.take(n), Some(n as usize), None));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(parse_range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(parse_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=200-", 100), None);
    }

    #[test]
    fn serves_m4v_as_mp4_with_ranges() {
        let dir = std::env::temp_dir().join("miradio-media-test");
        let _ = std::fs::create_dir_all(&dir);
        let f = dir.join("prueba vídeo.m4v");
        std::fs::write(&f, (0..=255u8).collect::<Vec<u8>>()).unwrap();
        let enc = percent_encoding::utf8_percent_encode(&f.to_string_lossy(), percent_encoding::NON_ALPHANUMERIC).to_string();
        let req = Request::builder().uri(format!("media://localhost/{enc}")).header("Range", "bytes=10-19").body(Vec::new()).unwrap();
        let r = handle(&req);
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.headers()[header::CONTENT_TYPE], "video/mp4");
        assert_eq!(r.body(), &(10..=19u8).collect::<Vec<u8>>());
        // Otro tipo de archivo: prohibido
        let req = Request::builder().uri("media://localhost/%2Fetc%2Fpasswd").body(Vec::new()).unwrap();
        assert_eq!(handle(&req).status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn servidor_local() {
        let p = std::env::temp_dir().join(format!("oc media {}.mp3", std::process::id()));
        std::fs::write(&p, b"0123456789").unwrap();
        let base = serve().unwrap();
        let enc = p.display().to_string().replace(' ', "%20").replace('/', "%2F");
        let r = ureq::get(&format!("{base}{enc}")).set("Range", "bytes=2-5").call().unwrap();
        assert_eq!((r.status(), r.header("Content-Range").unwrap()), (206, "bytes 2-5/10"));
        assert_eq!(r.into_string().unwrap(), "2345");
        assert_eq!(ureq::get(&format!("{base}{enc}")).call().unwrap().into_string().unwrap(), "0123456789");
        let code = |u: &str| match ureq::get(u).call() {
            Err(ureq::Error::Status(c, _)) => c,
            _ => 0,
        };
        // Sin la clave, o un archivo que no es de sonido ni imagen, no.
        let root = base.split('/').take(3).collect::<Vec<_>>().join("/");
        assert_eq!(code(&format!("{root}/otra/{enc}")), 403);
        assert_eq!(code(&format!("{base}%2Fetc%2Fpasswd")), 403);
        assert_eq!(code(&format!("{base}%2Fno%2Festa.mp3")), 404);
        let _ = std::fs::remove_file(p);
    }
}
