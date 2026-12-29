#[path = "../../../src-tauri/src/fingers.rs"]
mod fingers;
#[path = "../../../src-tauri/src/noactivate.rs"]
mod noactivate;
use tauri::{WebviewUrl, WebviewWindowBuilder, PhysicalPosition, PhysicalSize};
fn note(s: &str) { println!("NOTA {s}"); }
fn main() {
    let a: Vec<i32> = std::env::args().skip(1).map(|x| x.parse().unwrap()).collect(); // mitad, alto
    tauri::Builder::default().setup(move |app| {
        fingers::start(app.handle().clone(), note);
        let mk = |l: &str, x: i32, act: bool| {
            let w = WebviewWindowBuilder::new(app, l, WebviewUrl::External(format!("http://127.0.0.1:8899/{l}").parse().unwrap())).decorations(false).focusable(act).focused(act).build().unwrap();
            w.set_position(PhysicalPosition::new(x, 0)).unwrap(); w.set_size(PhysicalSize::new(a[0] as u32, a[1] as u32)).unwrap(); w
        };
        let _m = mk("main", 0, true);
        let t = mk("touch", a[0], false);
        noactivate::never_activate(app.handle(), t);
        // Órdenes por la entrada: pared y bloqueo
        std::thread::spawn(move || for l in std::io::stdin().lines() {
            let l = l.unwrap();
            let s = [0, 0, a[0], a[1]]; let t = [a[0], 0, a[0] * 2, a[1]];
            fingers::set(match l.trim() {
                "todo" => fingers::Cfg { wall: Some(s), touch: Some(t), scale: 1.0, block: true },
                "tactil" => fingers::Cfg { wall: None, touch: Some(t), scale: 1.0, block: false },
                "pared" => fingers::Cfg { wall: Some(s), touch: None, scale: 1.0, block: false },
                _ => fingers::Cfg::default(),
            });
            println!("ORDEN {l}");
        });
        Ok(())
    }).run(tauri::generate_context!()).unwrap();
}
