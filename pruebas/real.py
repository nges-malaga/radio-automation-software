import ctypes as C, ctypes.wintypes as W, threading, time, subprocess, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
u=C.WinDLL('user32',use_last_error=True); u.SetProcessDpiAwarenessContext(C.c_void_p(-4)); u.GetForegroundWindow.restype=W.HWND
log=[]; est={}
PAGE='''<meta charset=utf-8><body style="margin:0;height:100vh;overflow:hidden;font:20px sans-serif;background:%s"><script>
const q=[];let b=false;async function go(){if(b)return;b=true;while(q.length)await fetch('/l',{method:'POST',body:q.shift()});b=false}
const s=t=>{q.push('%s '+t);go()};
for(const t of ['pointerdown','pointerup','click','pointercancel'])addEventListener(t,e=>s(t+':'+e.pointerType+':'+Math.round(e.clientX)+','+Math.round(e.clientY)),true);
</script><input id=i autofocus style="position:absolute;left:10px;top:10px;width:200px"><input id=r type=range value=0 style="position:absolute;left:20px;top:100px;width:300px;margin:0;height:40px">
<div id=l style="position:absolute;left:20px;top:200px;width:300px;height:300px;overflow-y:auto;background:#fff"><div style="height:4000px;background:linear-gradient(red,blue)"></div></div>
<script>i.oninput=()=>s('texto='+i.value);r.oninput=()=>s('fader='+r.value);let z=0;l.onscroll=()=>{z=l.scrollTop};setInterval(()=>{if(z){s('scroll='+Math.round(z));z=0}},300);i.focus();s('listo')</script>'''
class H(BaseHTTPRequestHandler):
    def log_message(s,*a): pass
    def do_GET(s): n=s.path[1:]; b=(PAGE%('#246' if n=='touch' else '#642',n)).encode(); s.send_response(200); s.send_header('Content-Type','text/html'); s.end_headers(); s.wfile.write(b)
    def do_POST(s): log.append(s.rfile.read(int(s.headers['Content-Length'])).decode()); s.send_response(204); s.end_headers()
threading.Thread(target=ThreadingHTTPServer(('127.0.0.1',8899),H).serve_forever,daemon=True).start()
sw,sh=u.GetSystemMetrics(0),u.GetSystemMetrics(1); half=sw//2; H_=sh
p=subprocess.Popen([r'pruebas\app\target\debug\tactil.exe',str(half),str(H_)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,bufsize=1,env={**os.environ,'OC_PANEL_SIMULADO':'1'})
threading.Thread(target=lambda:[print('   app>',l.rstrip()) for l in p.stdout],daemon=True).start()
def orden(x): p.stdin.write(x+'\n'); p.stdin.flush(); time.sleep(1)
for _ in range(80):
    if sum('listo' in x for x in log)>=2: break
    time.sleep(.5)
time.sleep(3); print('arranque',log)
class MI(C.Structure): _fields_=[('dx',W.LONG),('dy',W.LONG),('d',W.DWORD),('f',W.DWORD),('t',W.DWORD),('e',C.c_size_t)]
class KI(C.Structure): _fields_=[('vk',W.WORD),('sc',W.WORD),('f',W.DWORD),('t',W.DWORD),('e',C.c_size_t)]
class UU(C.Union): _fields_=[('mi',MI),('ki',KI)]
class IN(C.Structure): _anonymous_=['u']; _fields_=[('type',W.DWORD),('u',UU)]
def mouse(dx,dy,f): i=IN(0,UU(mi=MI(dx,dy,0,f,0,0))); u.SendInput(1,C.byref(i),C.sizeof(IN))
def tecla(c):
    for f in (0,2): i=IN(1,UU(ki=KI(ord(c.upper()),0,f,0,0))); u.SendInput(1,C.byref(i),C.sizeof(IN)); time.sleep(.02)
def ab(x,y,f=0): mouse(int(x*65536/sw)+1,int(y*65536/sh)+1,0x8001|f)
def pos(): q=W.POINT(); u.GetCursorPos(C.byref(q)); return q.x,q.y
fg=lambda:u.GetForegroundWindow()
def toque(x,y): ab(x,y); ab(x,y,2); time.sleep(.07); ab(x,y,4)
def arr(x,y,x2,y2,n=15):
    ab(x,y,2)
    for i in range(1,n+1): time.sleep(.016); ab(x+(x2-x)*i//n,y+(y2-y)*i//n)
    time.sleep(.03); ab(x2,y2,4)
def raton_a(x,y): u.SetCursorPos(x,y); time.sleep(.2)
def caso(n,f,esp=1.2):
    log.clear(); a=pos(); g=fg(); f(); time.sleep(esp); print(f'{n}\n   cursor {a}->{pos()}  foco igual {fg()==g}\n   mando  {[x[6:] for x in log if x[0]=="t"][:14]}\n   studio {[x[5:] for x in log if x[0]=="m"][:14]}',flush=True)
T=half
raton_a(100,25); mouse(0,0,2); mouse(0,0,4); time.sleep(.5)
orden('todo')
raton_a(half-10,10)
caso('1 toque con barrera (puntero junto a la X)',lambda:toque(T+400,60))
caso('2 fader con el dedo',lambda:arr(T+30,120,T+230,120))
caso('3 lista con el dedo',lambda:arr(T+100,480,T+100,230))
def tec():
    tecla('a'); toque(T+400,60); tecla('b'); arr(T+230,120,T+80,120); tecla('c')
caso('4 escribir en Studio mientras se toca',tec)
def dos():
    raton_a(30,120); mouse(0,0,2); ab(T+30,120,2)
    for i in range(20): mouse(8,0,1); ab(T+30+i*8,120); time.sleep(.016)
    mouse(0,0,4); time.sleep(.05); ab(T+190,120,4)
caso('5 fader con raton en Studio Y con el dedo a la vez',dos)
raton_a(300,300)
caso('6 raton empuja contra la tactil',lambda:[(mouse(20,0,1),time.sleep(.01)) for _ in range(40)])
caso('6b clic del raton en su sitio',lambda:(raton_a(300,600),mouse(0,0,2),mouse(0,0,4)))
import random
def dura():
    n=[0,0]; mal=[0]; fin=[0]
    raton_a(400,600)
    def raton():
        random.seed(1)
        while not fin[0]:
            for _ in range(random.randint(1,12)): mouse(random.randint(-3,3),random.randint(-3,3),1); time.sleep(.002)
            if random.random()<.3: mouse(0,0,2); time.sleep(random.random()*.02); mouse(0,0,4); n[0]+=1
            if not (300<pos()[0]<half): mal[0]+=1; u.SetCursorPos(400,600)
    h=threading.Thread(target=raton); h.start()
    for i in range(300): toque(T+350+i%40,60+i%30); n[1]+=1; time.sleep(.03)
    fin[0]=1; h.join(); time.sleep(3)
    m=[x for x in log if x.startswith('main')]; t=[x for x in log if x.startswith('touch')]
    print(f'   raton: {n[0]} clics hechos, Studio recibe {sum("pointerdown" in x for x in m)} (de dedo: {sum("touch:" in x for x in m)}); dedo: {n[1]} toques, mando recibe {sum("pointerdown:touch" in x for x in t)} y {sum("click:touch" in x for x in t)} clics (de raton: {sum("mouse" in x for x in t)}); saltos del puntero {mal[0]}'); log.clear()
for _ in range(3): caso('5b fader doble',dos)
orden('todo'); caso('PRUEBA DURA',dura); caso('PRUEBA DURA 2',dura)
def dura2():
    # un solo hilo, como los aparatos de verdad: el dedo arrastra sin parar y el raton hace clics en medio
    raton_a(400,600); n=0; random.seed(2)
    for v in range(25):
        ab(T+350,60,2)
        for i in range(30):
            ab(T+350+i,60)
            if random.random()<.4: mouse(random.randint(-2,2),0,1)
            if random.random()<.3: mouse(0,0,2); ab(T+351+i,60); mouse(0,0,4); n+=1
            time.sleep(.003)
        ab(T+380,60,4); time.sleep(.02)
    time.sleep(2); m=[x for x in log if x[0]=='m']; t=[x for x in log if x[0]=='t']
    print(f'   raton {n} clics, Studio {sum("click:mouse" in x for x in m)}; dedo 25 arrastres, mando {sum("pointerdown:touch" in x for x in t)} y {sum(("pointerup:touch" in x or "pointercancel" in x) for x in t)} finales; de mas en mando {sum("mouse" in x for x in t)}'); log.clear()
caso('PRUEBA DURA 3',dura2)
orden('todo'); raton_a(half-60,300)
caso('6c toque pegado al borde con el raton al lado',lambda:toque(T+15,310))
orden('pared'); raton_a(half-10,10); caso('7 solo bloqueo del monitor, toque fuera',lambda:toque(T+400,60))
orden('tactil'); raton_a(200,600); caso('8 sin bloqueo, toque',lambda:toque(T+400,60))
orden('nada'); raton_a(200,600); caso('9 todo quitado: el raton cruza',lambda:[(mouse(20,0,1),time.sleep(.01)) for _ in range(40)])
orden('todo'); raton_a(200,600)
class PI(C.Structure): _fields_=[('pointerType',W.DWORD),('pointerId',C.c_uint32),('frameId',C.c_uint32),('flags',C.c_uint32),('src',W.HANDLE),('hwnd',W.HWND),('px',W.POINT),('hm',W.POINT),('pxr',W.POINT),('hmr',W.POINT),('t',W.DWORD),('hist',C.c_uint32),('inp',C.c_int32),('keys',W.DWORD),('perf',C.c_uint64),('btn',C.c_int)]
class TI(C.Structure): _fields_=[('p',PI),('tf',C.c_uint32),('tm',C.c_uint32),('rc',W.RECT),('rcr',W.RECT),('ori',C.c_uint32),('pres',C.c_uint32)]
u.InitializeTouchInjection(2,3)
def inj(x,y,fl): t=TI(); t.p.pointerType=2; t.p.flags=fl; t.p.px=W.POINT(x,y); t.tm=7; t.rc=W.RECT(x-4,y-4,x+4,y+4); t.ori=90; t.pres=32000; u.InjectTouchInput(1,C.byref(t))
caso('10 tactil de verdad',lambda:(inj(T+400,60,0x10006),time.sleep(.05),inj(T+400,60,0x40000)))
caso('10a teclado justo tras el toque',lambda:(raton_a(100,25),mouse(0,0,2),mouse(0,0,4),time.sleep(.3),inj(T+400,60,0x10006),time.sleep(.05),inj(T+400,60,0x40000),time.sleep(.15),tecla('x')))
caso('10b el raton se mueve despues',lambda:[(mouse(3,0,1),time.sleep(.02)) for _ in range(5)]); caso('10c teclado tras el toque',lambda:tecla('d'))
p.kill()
