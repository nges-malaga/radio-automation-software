import { useEffect, useRef, useState } from "react";
import { token } from "./transport";

/** Mando: escuchar en este dispositivo el PFL propio o, sin PFL, el Master. */
export function MandoListen({ listening, onToggle }: { listening: boolean; onToggle: (on: boolean) => void }) {
  const [err, setErr] = useState("");
  const [vol, setVol] = useState(() => Number(localStorage.getItem("omnicaster.mando.vol") ?? "0.8") || 0.8);
  const ctxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);

  useEffect(() => {
    if (gainRef.current) gainRef.current.gain.value = vol;
    try {
      localStorage.setItem("omnicaster.mando.vol", String(vol));
    } catch {
      /* sin almacenamiento */
    }
  }, [vol]);

  useEffect(() => {
    if (!listening) return;
    let stop = false;
    const abort = new AbortController();
    const ctx = ctxRef.current!;
    void (async () => {
      try {
        const gain = ctx.createGain();
        gain.gain.value = vol;
        gainRef.current = gain;
        const sink = await makeSink(ctx, gain);
        gain.connect(ctx.destination);
        const id = localStorage.getItem("omnicaster.mando.id") ?? "mando";
        while (!stop) {
          const r = await fetch(`/api/listen?t=${encodeURIComponent(token())}&id=${encodeURIComponent(id)}`, { signal: abort.signal, cache: "no-store" });
          if (!r.ok || !r.body) throw new Error("Studio no manda la escucha");
          setErr("");
          const reader = r.body.getReader();
          let carry: Uint8Array | null = null;
          for (;;) {
            const { done, value } = await reader.read();
            if (done || stop) break;
            let bytes = value;
            if (carry) {
              const m = new Uint8Array(carry.length + bytes.length);
              m.set(carry);
              m.set(bytes, carry.length);
              bytes = m;
              carry = null;
            }
            const whole = bytes.length - (bytes.length % 2);
            if (whole < bytes.length) carry = bytes.slice(whole);
            const view = new DataView(bytes.buffer, bytes.byteOffset, whole);
            const f = new Float32Array(whole / 2);
            for (let i = 0; i < f.length; i++) f[i] = view.getInt16(i * 2, true) / 32768;
            sink.push(f);
          }
          if (!stop) await new Promise((res) => setTimeout(res, 1000));
        }
        sink.close();
      } catch (e) {
        if (!stop) {
          setErr(e instanceof Error ? e.message : String(e));
          onToggle(false);
        }
      }
    })();
    return () => {
      stop = true;
      abort.abort();
      gainRef.current = null;
    };
  }, [listening]);

  const toggle = async () => {
    if (listening) {
      onToggle(false);
      return;
    }
    // iOS: con el modo silencio activado, Web Audio solo suena por cascos.
    // Se pide sesión de «reproducción» (como una app de música), que suena
    // por el altavoz aunque el iPad esté en silencio.
    unmuteIos();
    // Safari: el audio se arranca al tocar.
    if (!ctxRef.current) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctxRef.current = new AC({ sampleRate: 48000, latencyHint: "interactive" });
    }
    await ctxRef.current.resume().catch(() => undefined);
    onToggle(true);
  };

  return (
    <span className="mando-listen">
      <button type="button" className={`btn btn-sm ${listening ? "btn-accent" : ""}`} onClick={() => void toggle()} title="Oír en este dispositivo el PFL o, sin PFL, lo que sale al aire">
        🎧 {listening ? "Escuchando" : "Escuchar"}
      </button>
      {listening && <input type="range" min={0} max={1} step={0.01} value={vol} onChange={(e) => setVol(Number(e.target.value))} aria-label="Volumen de escucha" />}
      {err && <span className="hint update-error">{err}</span>}
    </span>
  );
}

type Sink = { push: (f: Float32Array) => void; close: () => void };

/** AudioWorklet solo existe en contexto seguro (HTTPS); por http en la red
 *  local Safari no lo da, así que se usa ScriptProcessor con el mismo colchón. */
async function makeSink(ctx: AudioContext, dest: AudioNode): Promise<Sink> {
  if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
    try {
      await ctx.audioWorklet.addModule(new URL("listen-worklet.js", document.baseURI).href);
      const node = new AudioWorkletNode(ctx, "mando-listen", { numberOfOutputs: 1, outputChannelCount: [2] });
      node.connect(dest);
      return { push: (f) => node.port.postMessage(f, [f.buffer]), close: () => node.disconnect() };
    } catch {
      /* sigue con ScriptProcessor */
    }
  }
  // Corre en el hilo principal del iPad (que también pinta la consola): colchón
  // generoso y, si se vacía un momento, se rellena con silencio sin volver a
  // esperar el colchón entero. La deriva de relojes se corrige poco a poco
  // (un frame de vez en cuando), no a saltos.
  const sr = ctx.sampleRate;
  const cap = sr * 2 * 4;
  const buf = new Float32Array(cap);
  const pre = Math.round(sr * 0.3) * 2;
  const high = Math.round(sr * 0.6) * 2;
  const max = Math.round(sr * 1.5) * 2;
  const keep = Math.round(sr * 0.4) * 2;
  let r = 0,
    w = 0,
    fill = 0,
    playing = false,
    dry = 0;
  const node = ctx.createScriptProcessor(4096, 0, 2);
  node.onaudioprocess = (e) => {
    const L = e.outputBuffer.getChannelData(0);
    const R = e.outputBuffer.getChannelData(1);
    if (!playing && fill >= pre) playing = true;
    // Por encima del colchón alto, se salta 1 frame de cada 200 (inaudible).
    const skipEvery = fill > high ? 200 : 0;
    for (let i = 0; i < L.length; i++) {
      if (playing && fill >= 2) {
        L[i] = buf[r];
        R[i] = buf[(r + 1) % cap];
        r = (r + 2) % cap;
        fill -= 2;
        if (skipEvery && i % skipEvery === 0 && fill >= 2) {
          r = (r + 2) % cap;
          fill -= 2;
        }
        dry = 0;
      } else {
        L[i] = 0;
        R[i] = 0;
        // Solo tras medio segundo sin datos se vuelve a esperar el colchón.
        if (playing && ++dry > sr * 0.5) playing = false;
      }
    }
  };
  node.connect(dest);
  return {
    push: (f) => {
      for (let i = 0; i < f.length; i++) {
        buf[w] = f[i];
        w = (w + 1) % cap;
      }
      fill = Math.min(cap, fill + f.length);
      if (fill > max) {
        const drop = fill - keep;
        r = (r + drop) % cap;
        fill -= drop;
      }
    },
    close: () => {
      node.onaudioprocess = null;
      node.disconnect();
    },
  };
}

let silentEl: HTMLAudioElement | null = null;
function unmuteIos() {
  const nav = navigator as Navigator & { audioSession?: { type: string } };
  try {
    if (nav.audioSession) nav.audioSession.type = "playback";
  } catch {
    /* Safari antiguo */
  }
  // Safari < 17: un <audio> en bucle (silencio) cambia la sesión a reproducción.
  if (!silentEl) {
    const sr = 8000;
    const n = sr / 2;
    const b = new ArrayBuffer(44 + n);
    const v = new DataView(b);
    const w = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF");
    v.setUint32(4, 36 + n, true);
    w(8, "WAVEfmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, sr, true);
    v.setUint32(28, sr, true);
    v.setUint16(32, 1, true);
    v.setUint16(34, 8, true);
    w(36, "data");
    v.setUint32(40, n, true);
    new Uint8Array(b, 44).fill(128);
    silentEl = new Audio(URL.createObjectURL(new Blob([b], { type: "audio/wav" })));
    silentEl.loop = true;
    silentEl.setAttribute("playsinline", "");
  }
  void silentEl.play().catch(() => undefined);
}
