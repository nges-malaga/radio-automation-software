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
# gancho de bajo nivel
class MS(C.Structure): _fields_=[('pt',W.POINT),('data',W.DWORD),('flags',W.DWORD),('time',W.DWORD),('extra',C.c_size_t)]
PROC=C.WINFUNCTYPE(C.c_ssize_t,C.c_int,C.c_size_t,C.POINTER(MS))
u.CallNextHookEx.argtypes=[C.c_void_p,C.c_int,C.c_size_t,C.c_void_p]; u.CallNextHookEx.restype=C.c_ssize_t
u.SetWindowsHookExW.argtypes=[C.c_int,PROC,C.c_void_p,W.DWORD]; u.SetWindowsHookExW.restype=C.c_void_p
seen=[]; wall=[0]
def cb(n,w,l):
    m=l.contents
    if n>=0:
        touch=(m.extra&0xFFFFFF00)==0xFF515700
        if len(seen)<12: seen.append((hex(w),m.pt.x,m.pt.y,hex(m.extra),m.flags))
        if touch: return 1
        if wall[0] and w==0x200 and m.pt.x>=half-20: u.SetCursorPos(half-21,m.pt.y); return 1
    return u.CallNextHookEx(None,n,w,C.cast(l,C.c_void_p))
P=PROC(cb)
def hook():
    print('gancho',bool(u.SetWindowsHookExW(14,P,None,0))); m=W.MSG()
    while u.GetMessageW(C.byref(m),None,0,0)>0: pass
threading.Thread(target=hook,daemon=True).start(); time.sleep(.5)
prueba('3 con gancho'); print('  visto',seen); seen.clear()
prueba('3b gancho arrastre',drag=120)
wall[0]=1; prueba('4 gancho + pared propia'); u.SetCursorPos(100,100); u.mouse_event(1,2000,0,0,0); time.sleep(.3); print('  raton empujado fuera:',pos())
wall[0]=0; u.ClipCursor(C.byref(r)); prueba('5 gancho + ClipCursor'); u.ClipCursor(None)
subprocess.run(['powershell','-c',"Add-Type -A System.Windows.Forms,System.Drawing;$b=New-Object Drawing.Bitmap(%d,%d);[Drawing.Graphics]::FromImage($b).CopyFromScreen(0,0,0,0,$b.Size);$b.Save('a.png')"%(sw,sh)])
