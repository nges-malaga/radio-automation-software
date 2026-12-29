//! Barrera del ratón y monitor táctil en Windows.
//!
//! Muchos monitores táctiles se presentan a Windows como un ratón: cada toque
//! mueve el único puntero que hay. Con el puntero encerrado en la pantalla de
//! Studio (`ClipCursor`) el clic caía en el borde, encima de la ✕ de cerrar.
//!
//! Aquí se mira cada movimiento antes de que mueva el puntero (gancho de bajo
//! nivel) y de qué aparato viene (entrada en crudo: un panel táctil da
//! posiciones absolutas; un ratón, desplazamientos). Los del ratón que se salen
//! se frenan; los del panel se quitan de en medio y se le entregan a la página
//! del mando como toques, sin tocar el puntero ni el foco de nadie.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

pub type Rect = [i32; 4]; // izquierda, arriba, derecha, abajo (píxeles físicos)

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Cfg {
    /// Pantalla de la que no debe salir el ratón
    pub wall: Option<Rect>,
    /// Pantalla ocupada por el mando táctil, y su escala
    pub touch: Option<Rect>,
    pub scale: f64,
    /// El ratón no entra en la táctil
    pub block: bool,
}

impl Cfg {
    pub fn active(&self) -> bool {
        self.wall.is_some() || self.touch.is_some()
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Finger {
    Down(i32, i32),
    Move(i32, i32),
    Up,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Btn {
    LeftDown,
    LeftUp,
    Other,
}

/// Un salto así entre dos avisos no lo hace una mano con un ratón.
const JUMP: i32 = 250;
/// Un paquete del panel trae el movimiento y el botón juntos: con esto sobra.
const FRESH: Duration = Duration::from_millis(60);

fn inside(r: &Rect, x: i32, y: i32) -> bool {
    x >= r[0] && x < r[2] && y >= r[1] && y < r[3]
}

/// Las decisiones, sin nada de Windows (para poder probarlas).
#[derive(Default)]
pub struct Brain {
    pub cfg: Cfg,
    /// Ya se ha visto un panel que se hace pasar por ratón
    pub panel_known: bool,
    /// Lo último que se movió fue algo que se quitó (adónde quería ir)
    cand: Option<(i32, i32)>,
    /// Último movimiento quitado y cuándo, aunque el ratón se haya movido después:
    /// los avisos en crudo de dos aparatos a la vez pueden llegar cruzados
    eaten: Option<((i32, i32), Instant)>,
    /// Botones ya resueltos sin esperar al crudo, que llegará tarde
    late: Vec<Btn>,
    /// Botones que ha anunciado la entrada en crudo y de quién son
    raw_btns: VecDeque<(Btn, bool)>,
    pressed: bool,
    pos: (i32, i32),
    cur: (i32, i32),
    home: (i32, i32),
}

impl Brain {
    fn blocked(&self, x: i32, y: i32, far: bool) -> bool {
        self.cfg.wall.is_some_and(|r| !inside(&r, x, y)) || self.cfg.touch.is_some_and(|r| inside(&r, x, y)) && (self.cfg.block || self.panel_known || far)
    }

    /// Algo quiere llevar el puntero a (x, y); ahora está en `cur`. `open`:
    /// Ctrl+Mayús. Devuelve si se quita.
    pub fn on_move(&mut self, (x, y): (i32, i32), cur: (i32, i32), open: bool) -> bool {
        let far = (x - cur.0).abs().max((y - cur.1).abs()) > JUMP;
        if open || !self.blocked(x, y, far) {
            self.cand = None;
            if open {
                self.eaten = None;
            }
            self.home = (x, y);
            return false;
        }
        self.cand = Some((x, y));
        self.eaten = Some(((x, y), Instant::now()));
        self.cur = cur;
        true
    }

    /// El ratón (ya se sabe que era él) empuja fuera: dónde se deja el puntero.
    fn edge(&self, (x, y): (i32, i32)) -> Option<(i32, i32)> {
        // Estaba ya fuera (un toque de verdad lo arrastra): vuelve a donde lo dejó el ratón.
        if self.blocked(self.cur.0, self.cur.1, true) {
            return Some(self.home);
        }
        // Un salto largo era el dedo, aunque este aviso sea del ratón.
        if (x - self.cur.0).abs().max((y - self.cur.1).abs()) > JUMP {
            return None;
        }
        // Se queda pegado al borde.
        self.cfg.wall.map(|r| (x.clamp(r[0], r[2] - 1), y.clamp(r[1], r[3] - 1)))
    }

    /// Lo mismo, visto en crudo: `abs` = posición absoluta de un aparato de verdad.
    /// Devuelve el toque que hay que entregar y dónde poner el puntero.
    pub fn on_raw(&mut self, abs: bool, btns: &[Btn]) -> (Option<Finger>, Option<(i32, i32)>) {
        let spot = self.eaten.filter(|_| abs).filter(|(_, t)| self.pressed || t.elapsed() < FRESH).map(|(p, _)| p);
        let panel = spot.is_some();
        if spot.is_some_and(|(x, y)| self.cfg.touch.is_some_and(|r| inside(&r, x, y))) {
            self.panel_known = true;
        }
        for b in btns {
            if let Some(i) = self.late.iter().position(|k| k == b) {
                self.late.remove(i);
                continue;
            }
            if self.raw_btns.len() > 32 {
                self.raw_btns.pop_front();
            }
            self.raw_btns.push_back((*b, panel));
        }
        if let Some(p) = spot {
            let moved = p != self.pos;
            self.pos = p;
            return ((self.pressed && moved).then(|| self.at(true)), None);
        }
        // Una sola vez por movimiento quitado; el botón que venga detrás es del ratón.
        (None, (!abs).then(|| self.cand.take()).flatten().and_then(|p| self.edge(p)))
    }

    fn at(&self, moving: bool) -> Finger {
        let (x, y) = self.pos;
        let (x, y) = self.cfg.touch.map_or((x, y), |r| (x.clamp(r[0], r[2] - 1), y.clamp(r[1], r[3] - 1)));
        if moving { Finger::Move(x, y) } else { Finger::Down(x, y) }
    }

    /// Un botón: ¿es del panel? Entonces no llega a nadie más.
    pub fn on_button(&mut self, b: Btn) -> (bool, Option<Finger>) {
        let mut panel = None;
        while let Some((k, p)) = self.raw_btns.pop_front() {
            if k == b {
                panel = Some(p);
                break;
            }
        }
        let panel = panel.unwrap_or_else(|| {
            // El crudo aún no ha llegado. Ante la duda no se pulsa nada en
            // Studio: si acaba de moverse el dedo, es suyo.
            self.late.push(b);
            if self.late.len() > 8 {
                self.late.remove(0);
            }
            let recent = self.eaten.filter(|(_, t)| t.elapsed() < FRESH);
            match b {
                Btn::LeftDown if self.pressed => false,
                Btn::LeftUp => self.pressed && recent.is_some(),
                _ => {
                    if let Some((p, _)) = recent {
                        self.pos = p;
                    }
                    recent.is_some()
                }
            }
        });
        if !panel {
            return (false, None);
        }
        let on_touch = self.cfg.touch.is_some_and(|r| inside(&r, self.pos.0, self.pos.1));
        match b {
            Btn::LeftDown if on_touch => {
                self.pressed = true;
                (true, Some(self.at(false)))
            }
            Btn::LeftUp if self.pressed => {
                self.pressed = false;
                (true, Some(Finger::Up))
            }
            _ => (true, None),
        }
    }

    /// Otra configuración: un dedo a medias se suelta.
    pub fn set(&mut self, cfg: Cfg) -> Option<Finger> {
        self.cfg = cfg;
        self.cand = None;
        self.eaten = None;
        self.late.clear();
        self.raw_btns.clear();
        std::mem::take(&mut self.pressed).then_some(Finger::Up)
    }
}

#[cfg(windows)]
pub use win::{release, set, start};

#[cfg(windows)]
mod win {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{mpsc, Mutex, OnceLock};

    use tauri::{AppHandle, Manager};
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[repr(C)]
    struct MouseLl {
        pt: Point,
        data: u32,
        flags: u32,
        time: u32,
        extra: usize,
    }
    #[repr(C)]
    struct Msg {
        hwnd: isize,
        message: u32,
        w: usize,
        l: isize,
        time: u32,
        pt: Point,
        private: u32,
    }
    #[repr(C)]
    struct RawDevice {
        page: u16,
        usage: u16,
        flags: u32,
        hwnd: isize,
    }
    /// RAWINPUT de un ratón (cabecera + RAWMOUSE), 64 bits.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct RawMouse {
        kind: u32,
        size: u32,
        device: isize,
        wparam: usize,
        flags: u16,
        _pad: u16,
        buttons: u16,
        data: u16,
        raw: u32,
        x: i32,
        y: i32,
        extra: u32,
    }
    type HookProc = unsafe extern "system" fn(i32, usize, isize) -> isize;

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowsHookExW(id: i32, f: HookProc, module: isize, thread: u32) -> isize;
        fn UnhookWindowsHookEx(h: isize) -> i32;
        fn CallNextHookEx(h: isize, code: i32, w: usize, l: isize) -> isize;
        fn GetMessageW(m: *mut Msg, hwnd: isize, min: u32, max: u32) -> i32;
        fn DispatchMessageW(m: *const Msg) -> isize;
        fn PostThreadMessageW(thread: u32, msg: u32, w: usize, l: isize) -> i32;
        fn SetTimer(hwnd: isize, id: usize, ms: u32, f: usize) -> usize;
        fn GetCursorPos(p: *mut Point) -> i32;
        fn SetCursorPos(x: i32, y: i32) -> i32;
        fn GetAsyncKeyState(vkey: i32) -> i16;
        fn CreateWindowExW(ex: u32, class: *const u16, name: *const u16, style: u32, x: i32, y: i32, w: i32, h: i32, parent: isize, menu: isize, inst: isize, param: usize) -> isize;
        fn RegisterRawInputDevices(d: *const RawDevice, n: u32, size: u32) -> i32;
        fn GetRawInputData(h: isize, cmd: u32, data: *mut RawMouse, size: *mut u32, header: u32) -> u32;
        fn GetRawInputBuffer(data: *mut u64, size: *mut u32, header: u32) -> u32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentThreadId() -> u32;
        fn GetCurrentThread() -> isize;
        fn SetThreadPriority(h: isize, p: i32) -> i32;
    }

    const WM_APPLY: u32 = 0x8001;
    const WM_INPUT: u32 = 0x00FF;
    const WM_TIMER: u32 = 0x0113;
    const HEADER: u32 = 24;

    static THREAD: AtomicU32 = AtomicU32::new(0);
    static CFG: Mutex<Cfg> = Mutex::new(Cfg { wall: None, touch: None, scale: 1.0, block: false });
    static OUT: OnceLock<mpsc::Sender<(Finger, Cfg)>> = OnceLock::new();
    static NOTE: OnceLock<fn(&str)> = OnceLock::new();

    thread_local! {
        static BRAIN: RefCell<Brain> = RefCell::new(Brain::default());
        static HOOK: Cell<isize> = const { Cell::new(0) };
        static WINDOW: Cell<isize> = const { Cell::new(0) };
    }

    /// Solo para las pruebas automáticas: los toques simulados no traen aparato.
    fn simulated() -> bool {
        static T: OnceLock<bool> = OnceLock::new();
        *T.get_or_init(|| std::env::var_os("OC_PANEL_SIMULADO").is_some())
    }

    /// Una vez, al arrancar: quién entrega los toques y dónde se anota.
    pub fn start(app: AppHandle, note: fn(&str)) {
        let _ = NOTE.set(note);
        let (tx, rx) = mpsc::channel::<(Finger, Cfg)>();
        if OUT.set(tx).is_err() {
            return;
        }
        let _ = std::thread::Builder::new().name("oc-dedo".into()).spawn(move || {
            let mut next = None;
            loop {
                let Some((mut f, cfg)) = next.take().or_else(|| rx.recv().ok()) else { return };
                // De varios movimientos seguidos basta el último.
                while let Finger::Move(..) = f {
                    match rx.try_recv() {
                        Ok((n @ Finger::Move(..), _)) => f = n,
                        Ok(other) => {
                            next = Some(other);
                            break;
                        }
                        Err(_) => break,
                    }
                }
                deliver(&app, f, &cfg);
                if matches!(f, Finger::Move(..)) && next.is_none() {
                    std::thread::sleep(Duration::from_millis(6));
                }
            }
        });
    }

    /// El toque, directo a la página del mando (sin puntero de por medio).
    fn deliver(app: &AppHandle, f: Finger, cfg: &Cfg) {
        let Some(win) = app.get_webview_window("touch") else { return };
        let r = cfg.touch.unwrap_or_default();
        let k = if cfg.scale > 0.1 { cfg.scale } else { 1.0 };
        let (kind, at) = match f {
            Finger::Down(x, y) => ("touchStart", Some((x, y))),
            Finger::Move(x, y) => ("touchMove", Some((x, y))),
            Finger::Up => ("touchEnd", None),
        };
        let points = at.map(|(x, y)| format!("{{\"x\":{:.1},\"y\":{:.1},\"id\":1,\"force\":1}}", (x - r[0]) as f64 / k, (y - r[1]) as f64 / k)).unwrap_or_default();
        let json = format!("{{\"type\":\"{kind}\",\"touchPoints\":[{points}]}}");
        let _ = win.with_webview(move |w| unsafe {
            let Ok(core) = w.controller().CoreWebView2() else { return };
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
            let _ = core.CallDevToolsProtocolMethod(&HSTRING::from("Input.dispatchTouchEvent"), &HSTRING::from(json.as_str()), &done);
        });
    }

    pub fn set(cfg: Cfg) {
        *CFG.lock().unwrap_or_else(|e| e.into_inner()) = cfg;
        let id = THREAD.load(Ordering::SeqCst);
        if id != 0 {
            unsafe { PostThreadMessageW(id, WM_APPLY, 0, 0) };
            return;
        }
        if !cfg.active() {
            return;
        }
        let (tx, rx) = mpsc::channel();
        let ok = std::thread::Builder::new().name("oc-raton".into()).spawn(move || unsafe { run(tx) });
        if ok.is_ok() {
            let _ = rx.recv_timeout(Duration::from_secs(2));
        }
    }

    /// Al cerrar: el ratón queda libre.
    pub fn release() {
        set(Cfg::default());
    }

    unsafe fn run(ready: mpsc::Sender<()>) {
        // Cada movimiento del ratón pasa por este hilo: no puede llegar tarde.
        SetThreadPriority(GetCurrentThread(), 15);
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        WINDOW.set(CreateWindowExW(0, class.as_ptr(), class.as_ptr(), 0, 0, 0, 0, 0, -3, 0, 0, 0)); // solo mensajes
        SetTimer(0, 0, 10_000, 0);
        apply();
        THREAD.store(GetCurrentThreadId(), Ordering::SeqCst);
        let _ = ready.send(());
        let mut m: Msg = std::mem::zeroed();
        while GetMessageW(&mut m, 0, 0, 0) > 0 {
            match m.message {
                WM_APPLY => apply(),
                // Windows quita el gancho sin avisar si alguna vez tardó; se repone.
                WM_TIMER if m.hwnd == 0 => {
                    if HOOK.get() != 0 {
                        install(true);
                    }
                }
                WM_INPUT => {
                    let mut r: RawMouse = std::mem::zeroed();
                    let mut size = std::mem::size_of::<RawMouse>() as u32;
                    if GetRawInputData(m.l, 0x1000_0003, &mut r, &mut size, HEADER) as i32 > 0 {
                        raw(&r);
                    }
                    DispatchMessageW(&m);
                }
                _ => {
                    DispatchMessageW(&m);
                }
            }
        }
    }

    fn apply() {
        let cfg = *CFG.lock().unwrap_or_else(|e| e.into_inner());
        let old = BRAIN.with_borrow(|b| b.cfg);
        let up = BRAIN.with_borrow_mut(|b| b.set(cfg));
        if let (Some(f), Some(tx)) = (up, OUT.get()) {
            let _ = tx.send((f, old));
        }
        unsafe { install(cfg.active()) };
    }

    unsafe fn install(on: bool) {
        let old = HOOK.replace(0);
        if on {
            // Primero el nuevo y luego fuera el viejo: ni un instante sin barrera.
            let h = SetWindowsHookExW(14, hook, 0, 0);
            if h == 0 {
                note("Barrera del ratón: Windows no dejó poner el gancho");
            }
            HOOK.set(h);
        }
        if old != 0 {
            UnhookWindowsHookEx(old);
        }
        // Ratones (página 1, uso 2), también sin tener el foco; o dejar de escucharlos.
        let d = RawDevice { page: 1, usage: 2, flags: if on { 0x100 } else { 1 }, hwnd: if on { WINDOW.get() } else { 0 } };
        RegisterRawInputDevices(&d, 1, std::mem::size_of::<RawDevice>() as u32);
    }

    fn note(s: &str) {
        if let Some(f) = NOTE.get() {
            f(s);
        }
    }

    fn send(f: Option<Finger>, cfg: Cfg) {
        if let (Some(f), Some(tx)) = (f, OUT.get()) {
            let _ = tx.send((f, cfg));
        }
    }

    fn raw(r: &RawMouse) {
        if r.kind != 0 {
            return;
        }
        let abs = r.flags & 1 != 0 && (r.device != 0 || simulated());
        let mut btns = [Btn::Other; 5];
        let mut n = 0;
        for (bit, b) in [(1, Btn::LeftDown), (2, Btn::LeftUp), (0x3C, Btn::Other)] {
            if r.buttons & bit != 0 {
                btns[n] = b;
                n += 1;
            }
        }
        let (f, put, cfg, new) = BRAIN.with_borrow_mut(|b| {
            let known = b.panel_known;
            let (f, put) = b.on_raw(abs, &btns[..n]);
            (f, put, b.cfg, b.panel_known && !known)
        });
        send(f, cfg);
        if let Some((x, y)) = put {
            unsafe { SetCursorPos(x, y) };
        }
        if new {
            note("Monitor táctil: Windows lo ve como un ratón; sus toques van directos al mando");
        }
    }

    /// Lo que haya en crudo y aún no se ha leído (llega antes que su botón).
    unsafe fn drain() {
        let mut buf = [0u64; 512];
        loop {
            let mut size = std::mem::size_of_val(&buf) as u32;
            let n = GetRawInputBuffer(buf.as_mut_ptr(), &mut size, HEADER);
            if n == 0 || n == u32::MAX {
                return;
            }
            let mut at = 0usize;
            for _ in 0..n {
                if at + std::mem::size_of::<RawMouse>() > std::mem::size_of_val(&buf) {
                    return;
                }
                let r = *(buf.as_ptr().cast::<u8>().add(at) as *const RawMouse);
                raw(&r);
                at += (r.size as usize + 7) & !7;
            }
        }
    }

    unsafe extern "system" fn hook(code: i32, w: usize, l: isize) -> isize {
        if code < 0 || BRAIN.with(|b| b.try_borrow_mut().is_err()) {
            return CallNextHookEx(0, code, w, l);
        }
        drain();
        let m = &*(l as *const MouseLl);
        let eat = match w as u32 {
            0x0200 => {
                let mut c = Point::default();
                GetCursorPos(&mut c);
                let open = GetAsyncKeyState(0x11) < 0 && GetAsyncKeyState(0x10) < 0;
                BRAIN.with_borrow_mut(|b| b.on_move((m.pt.x, m.pt.y), (c.x, c.y), open))
            }
            msg @ (0x0201 | 0x0202 | 0x0204 | 0x0205 | 0x0207 | 0x0208 | 0x020B | 0x020C) => {
                let b = match msg {
                    0x0201 => Btn::LeftDown,
                    0x0202 => Btn::LeftUp,
                    _ => Btn::Other,
                };
                let (eat, f, cfg) = BRAIN.with_borrow_mut(|br| {
                    let (e, f) = br.on_button(b);
                    (e, f, br.cfg)
                });
                send(f, cfg);
                eat
            }
            _ => false,
        };
        if eat {
            1
        } else {
            CallNextHookEx(0, code, w, l)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STUDIO: Rect = [0, 0, 1920, 1080];
    const TOUCH: Rect = [1920, 0, 3840, 1080];

    fn brain(wall: bool, block: bool) -> Brain {
        Brain { cfg: Cfg { wall: wall.then_some(STUDIO), touch: Some(TOUCH), scale: 1.0, block }, ..Default::default() }
    }

    /// Un paquete del panel tal como llega: movimiento, crudo y, si hay, botón.
    fn panel(b: &mut Brain, p: (i32, i32), btn: Option<Btn>, cur: (i32, i32)) -> (bool, bool, Vec<Finger>) {
        let mut out = Vec::new();
        let mv = b.on_move(p, cur, false);
        let (f, put) = b.on_raw(true, btn.as_slice());
        assert_eq!(put, None, "el panel no mueve el puntero");
        out.extend(f);
        let mut eat = true;
        if let Some(k) = btn {
            let (e, f) = b.on_button(k);
            eat = e;
            out.extend(f);
        }
        (mv, eat, out)
    }

    #[test]
    fn el_toque_del_panel_no_llega_a_studio() {
        for (wall, block) in [(true, true), (false, true), (false, false)] {
            let mut b = brain(wall, block);
            let cur = (1900, 10); // al lado de la X
            assert_eq!(panel(&mut b, (2500, 400), Some(Btn::LeftDown), cur), (true, true, vec![Finger::Down(2500, 400)]), "{wall} {block}");
            assert_eq!(panel(&mut b, (2510, 420), None, cur).2, vec![Finger::Move(2510, 420)]);
            // Mientras, el ratón arrastra y hace clic en Studio: todo pasa.
            assert_eq!(b.on_move((1800, 20), cur, false), false);
            b.on_raw(false, &[Btn::LeftDown]);
            assert_eq!(b.on_button(Btn::LeftDown), (false, None));
            assert_eq!(panel(&mut b, (2510, 420), Some(Btn::LeftUp), cur), (true, true, vec![Finger::Up]));
            b.on_raw(false, &[Btn::LeftUp]);
            assert_eq!(b.on_button(Btn::LeftUp), (false, None));
            assert!(b.panel_known);
        }
    }

    /// Avisos cruzados: el crudo de uno llega después de que se mueva el otro.
    #[test]
    fn avisos_cruzados() {
        let mut b = brain(true, true);
        // El ratón arrastra; el dedo toca; el crudo del ratón llega tarde.
        assert!(!b.on_move((120, 120), (112, 120), false));
        assert!(b.on_move((2500, 400), (120, 120), false));
        assert_eq!(b.on_raw(false, &[]), (None, None), "el puntero no salta al borde");
        // El ratón se mueve antes de que llegue el crudo del dedo.
        assert!(!b.on_move((128, 120), (120, 120), false));
        b.on_raw(true, &[Btn::LeftDown]);
        assert_eq!(b.on_button(Btn::LeftDown), (true, Some(Finger::Down(2500, 400))));
        // Con el dedo puesto, clic del ratón cuyo crudo llega tarde.
        assert_eq!(b.on_button(Btn::LeftDown), (false, None));
        b.on_raw(false, &[Btn::LeftDown]);
        b.on_raw(false, &[Btn::LeftUp]);
        assert_eq!(b.on_button(Btn::LeftUp), (false, None));
        // El botón del dedo antes que su crudo: nunca pulsa en Studio.
        assert!(b.on_move((2500, 400), (128, 120), false));
        assert_eq!(b.on_button(Btn::LeftUp), (true, Some(Finger::Up)));
        b.on_raw(true, &[Btn::LeftUp]);
        assert!(b.on_move((2600, 500), (128, 120), false));
        assert_eq!(b.on_button(Btn::LeftDown), (true, Some(Finger::Down(2600, 500))));
    }

    #[test]
    fn el_raton_se_queda_en_su_pantalla() {
        let mut b = brain(true, true);
        assert_eq!(b.on_move((1910, 500), (1900, 500), false), false);
        assert!(b.on_move((1935, 505), (1910, 500), false));
        assert_eq!(b.on_raw(false, &[]), (None, Some((1919, 505))));
        assert!(!b.panel_known);
        // Clic en el borde con el ratón: es suyo.
        b.on_raw(false, &[Btn::LeftDown]);
        assert_eq!(b.on_button(Btn::LeftDown), (false, None));
        // Ctrl+Mayús abre
        assert_eq!(b.on_move((1935, 505), (1919, 505), true), false);
        // Sin barrera ni panel visto, cruza libremente
        let mut b = brain(false, false);
        assert_eq!(b.on_move((1935, 505), (1910, 500), false), false);
    }

    /// Un táctil de verdad arrastra el puntero: al mover el ratón, vuelve.
    #[test]
    fn el_puntero_vuelve_a_donde_estaba() {
        let mut b = brain(true, true);
        assert_eq!(b.on_move((700, 300), (690, 300), false), false);
        assert!(b.on_move((2503, 402), (2500, 400), false));
        assert_eq!(b.on_raw(false, &[]), (None, Some((700, 300))));
    }

    /// Solo el bloqueo del monitor de locutorio, sin mando táctil: el toque se pierde, pero no pulsa nada.
    #[test]
    fn sin_mando_tactil_el_toque_no_pulsa_studio() {
        let mut b = Brain { cfg: Cfg { wall: Some(STUDIO), ..Default::default() }, ..Default::default() };
        assert_eq!(panel(&mut b, (2500, 400), Some(Btn::LeftDown), (100, 100)), (true, true, vec![]));
        assert_eq!(panel(&mut b, (2500, 400), Some(Btn::LeftUp), (100, 100)), (true, true, vec![]));
    }

    #[test]
    fn al_cambiar_de_ajustes_se_suelta_el_dedo() {
        let mut b = brain(true, true);
        panel(&mut b, (2500, 400), Some(Btn::LeftDown), (100, 100));
        assert_eq!(b.set(Cfg::default()), Some(Finger::Up));
        assert_eq!(b.set(Cfg::default()), None);
    }
}
