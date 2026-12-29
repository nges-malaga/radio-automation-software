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

class MI(C.Structure): _fields_=[('dx',W.LONG),('dy',W.LONG),('d',W.DWORD),('f',W.DWORD),('t',W.DWORD),('e',C.c_size_t)]
class IN(C.Structure): _fields_=[('type',W.DWORD),('mi',MI)]
def send(dx,dy,f):
    i=IN(0,MI(dx,dy,0,f,0,0)); u.SendInput(1,C.byref(i),C.sizeof(IN))
def abs_(x,y,f): send(int(x*65536/sw)+1,int(y*65536/sh)+1,0x8000|f)
def panel(x,y):
    abs_(x,y,1); time.sleep(.01); abs_(x,y,3); time.sleep(.06); abs_(x+5,y,1); time.sleep(.02); abs_(x+5,y,5)
# "Studio" en la mitad izquierda: apunta los clics que le caen
import tkinter as tk
stu=[]
def ven():
    r=tk.Tk(); r.overrideredirect(1); r.geometry(f'{half-20}x{sh}+0+0'); r.attributes('-topmost',1)
    for ev in ('<Button-1>','<ButtonRelease-1>'): r.bind(ev,lambda e,ev=ev: stu.append((ev[1:-3],e.x_root,e.y_root)))
    r.mainloop()
threading.Thread(target=ven,daemon=True).start(); time.sleep(2)
# entrada en crudo + gancho: orden y si el gancho la tapa
class MS(C.Structure): _fields_=[('pt',W.POINT),('data',W.DWORD),('flags',W.DWORD),('time',W.DWORD),('extra',C.c_size_t)]
class RID(C.Structure): _fields_=[('page',W.USHORT),('usage',W.USHORT),('flags',W.DWORD),('hwnd',W.HWND)]
class RM(C.Structure): _fields_=[('usFlags',W.USHORT),('pad',W.USHORT),('btn',W.USHORT),('bdata',W.USHORT),('raw',C.c_ulong),('x',C.c_long),('y',C.c_long),('extra',C.c_ulong)]
class RH(C.Structure): _fields_=[('type',W.DWORD),('size',W.DWORD),('dev',W.HANDLE),('wp',C.c_size_t)]
class RI(C.Structure): _fields_=[('h',RH),('m',RM)]
WP=C.WINFUNCTYPE(C.c_ssize_t,W.HWND,C.c_uint,C.c_size_t,C.c_ssize_t); u.DefWindowProcW.argtypes=[W.HWND,C.c_uint,C.c_size_t,C.c_ssize_t]; u.DefWindowProcW.restype=C.c_ssize_t
class WC(C.Structure): _fields_=[('style',C.c_uint),('proc',WP),('a',C.c_int),('b',C.c_int),('inst',W.HANDLE),('ic',W.HANDLE),('cur',W.HANDLE),('bg',W.HANDLE),('mn',W.LPCWSTR),('cn',W.LPCWSTR)]
PROC=C.WINFUNCTYPE(C.c_ssize_t,C.c_int,C.c_size_t,C.POINTER(MS))
u.CallNextHookEx.argtypes=[C.c_void_p,C.c_int,C.c_size_t,C.c_void_p]; u.CallNextHookEx.restype=C.c_ssize_t
u.SetWindowsHookExW.argtypes=[C.c_int,PROC,C.c_void_p,W.DWORD]; u.SetWindowsHookExW.restype=C.c_void_p
u.CreateWindowExW.restype=W.HWND; u.CreateWindowExW.argtypes=[W.DWORD,W.LPCWSTR,W.LPCWSTR,W.DWORD,C.c_int,C.c_int,C.c_int,C.c_int,W.HWND,W.HANDLE,W.HANDLE,C.c_void_p]
u.GetRawInputData.argtypes=[C.c_ssize_t,C.c_uint,C.c_void_p,C.POINTER(C.c_uint),C.c_uint]
seq=[]; tapa=[0]
def cb(n,w,l):
    m=l.contents
    seq.append(('G',{0x200:'mov',0x201:'abajo',0x202:'arriba'}.get(w,hex(w)),m.pt.x,m.pt.y,m.flags,hex(m.extra)))
    if tapa[0] and (tapa[0]==2 or m.pt.x>=half): return 1
    return u.CallNextHookEx(None,n,w,C.cast(l,C.c_void_p))
def wp(h,m,w,l):
    if m==0xFF:
        r=RI(); z=C.c_uint(C.sizeof(RI)); u.GetRawInputData(l,0x10000003,C.byref(r),C.byref(z),C.sizeof(RH))
        seq.append(('C','abs' if r.m.usFlags&1 else 'rel',r.m.x,r.m.y,hex(r.m.btn),r.h.dev))
    return u.DefWindowProcW(h,m,w,l)
P=PROC(cb); WPP=WP(wp)
def hook():
    c=WC(); c.proc=WPP; c.cn='crudo'; u.RegisterClassW(C.byref(c)); h=u.CreateWindowExW(0,'crudo','',0,0,0,0,0,None,None,None,None)
    d=RID(1,2,0x100,h); print('crudo',u.RegisterRawInputDevices(C.byref(d),1,C.sizeof(RID)),'gancho',bool(u.SetWindowsHookExW(14,P,None,0))); m=W.MSG()
    while u.GetMessageW(C.byref(m),None,0,0)>0: u.DispatchMessageW(C.byref(m))
threading.Thread(target=hook,daemon=True).start(); time.sleep(1)
r=W.RECT(0,0,half-30,sh); X=half+half//2; Y=sh//2
def caso(n,f,muestra=0):
    u.SetCursorPos(100,100); time.sleep(.3); log.clear(); stu.clear(); seq.clear(); f(); time.sleep(.8)
    print(f'{n:26s} cursor {pos()} | mando {log[:6]} | Studio recibe {stu}'); 
    if muestra: print('    ',seq[:14])
caso('A tactil',lambda:tap(X,Y),1)
u.ClipCursor(C.byref(r)); caso('A tactil+pared',lambda:tap(X,Y),1); caso('B raton+pared',lambda:panel(X,Y),1); u.ClipCursor(None)
caso('B raton',lambda:panel(X,Y),1)
tapa[0]=1; caso('B raton, gancho tapa',lambda:panel(X,Y),1); caso('A tactil, gancho tapa',lambda:tap(X,Y),1); tapa[0]=0
