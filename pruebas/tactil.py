import ctypes as C, ctypes.wintypes as W, threading, time, json, subprocess, os, tempfile, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
u=C.WinDLL('user32',use_last_error=True); k=C.WinDLL('kernel32')
u.SetProcessDpiAwarenessContext(C.c_void_p(-4))
log=[]
PAGE=b'''<body style="margin:0;height:100vh;background:#246"><script>
const s=t=>fetch('/l',{method:'POST',body:t});let n=0;
for(const t of ['pointerdown','pointerup','click','pointercancel'])addEventListener(t,e=>s(t+':'+e.pointerType+':'+Math.round(e.clientX)),true);
addEventListener('pointermove',e=>{if(e.pointerType!='mouse'||n++<3)s('move:'+e.pointerType+':'+Math.round(e.clientX))},true);
addEventListener('touchstart',e=>s('touchstart:'+e.touches.length),{capture:true,passive:true});s('listo')</script>'''
class H(BaseHTTPRequestHandler):
    def log_message(s,*a): pass
    def do_GET(s): s.send_response(200); s.send_header('Content-Type','text/html'); s.end_headers(); s.wfile.write(PAGE)
    def do_POST(s): log.append(s.rfile.read(int(s.headers['Content-Length'])).decode()); s.send_response(204); s.end_headers()
srv=ThreadingHTTPServer(('127.0.0.1',8899),H); threading.Thread(target=srv.serve_forever,daemon=True).start()
sw,sh=u.GetSystemMetrics(0),u.GetSystemMetrics(1); print('pantalla',sw,sh,'digitalizador',hex(u.GetSystemMetrics(94)))
half=sw//2
edge=next(p for p in (r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',r'C:\Program Files\Google\Chrome\Application\chrome.exe') if os.path.exists(p))
subprocess.Popen([edge,'--app=http://127.0.0.1:8899/','--no-first-run','--user-data-dir='+tempfile.mkdtemp(),f'--window-position={half},0',f'--window-size={half},{sh-60}'])
for _ in range(60):
    if 'listo' in log: break
    time.sleep(.5)
time.sleep(3); print('navegador',log)
class PI(C.Structure): _fields_=[('pointerType',W.DWORD),('pointerId',C.c_uint32),('frameId',C.c_uint32),('flags',C.c_uint32),('src',W.HANDLE),('hwnd',W.HWND),('px',W.POINT),('hm',W.POINT),('pxr',W.POINT),('hmr',W.POINT),('t',W.DWORD),('hist',C.c_uint32),('inp',C.c_int32),('keys',W.DWORD),('perf',C.c_uint64),('btn',C.c_int)]
class TI(C.Structure): _fields_=[('p',PI),('tf',C.c_uint32),('tm',C.c_uint32),('rc',W.RECT),('rcr',W.RECT),('ori',C.c_uint32),('pres',C.c_uint32)]
print('inyeccion',u.InitializeTouchInjection(4,3),C.get_last_error())
def inj(x,y,fl):
    t=TI(); t.p.pointerType=2; t.p.pointerId=0; t.p.flags=fl; t.p.px=W.POINT(x,y); t.tm=7; t.rc=W.RECT(x-4,y-4,x+4,y+4); t.ori=90; t.pres=32000
    r=u.InjectTouchInput(1,C.byref(t))
    if not r: print('  fallo inyectar',C.get_last_error())
def pos(): p=W.POINT(); u.GetCursorPos(C.byref(p)); return p.x,p.y
def tap(x,y,drag=0):
    inj(x,y,0x10000|2|4)
    for i in range(6): time.sleep(.02); inj(x+drag*i//5,y,0x20000|2|4)
    a=pos(); inj(x+drag,y,0x40000); return a
def prueba(n,x=half+half//2,y=sh//2,drag=0):
    u.SetCursorPos(100,100); time.sleep(.3); log.clear(); a=tap(x,y,drag); time.sleep(.8)
    print(f'{n:34s} cursor durante {a} despues {pos()}  pagina {log[:9]}')
prueba('1 toque'); prueba('1b arrastre',drag=120)
r=W.RECT(0,0,half-20,sh); u.ClipCursor(C.byref(r)); prueba('2 con pared ClipCursor'); prueba('2b pared arrastre',drag=120); u.ClipCursor(None)
# panel que se presenta como raton (posicion absoluta)
class MI(C.Structure): _fields_=[('dx',W.LONG),('dy',W.LONG),('d',W.DWORD),('f',W.DWORD),('t',W.DWORD),('e',C.c_size_t)]
class IN(C.Structure): _fields_=[('type',W.DWORD),('mi',MI)]
def abs_(x,y,f):
    i=IN(0,MI(int(x*65535/(sw-1)),int(y*65535/(sh-1)),0,0x8000|f,0,0)); u.SendInput(1,C.byref(i),C.sizeof(IN))
def panel(n):
    u.SetCursorPos(100,100); time.sleep(.3); log.clear(); x,y=half+half//2,sh//2
    abs_(x,y,1); time.sleep(.03); abs_(x,y,3); time.sleep(.08); abs_(x,y,5); time.sleep(.8); print(f'{n:34s} cursor {pos()} pagina {log[:6]}')
panel('6 panel-raton'); u.ClipCursor(C.byref(r)); panel('7 panel-raton con pared'); u.ClipCursor(None)
