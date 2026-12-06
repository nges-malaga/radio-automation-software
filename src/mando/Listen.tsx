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
        await ctx.audioWorklet.addModule(new URL("listen-worklet.js", document.baseURI).href);
        const node = new AudioWorkletNode(ctx, "mando-listen", { numberOfOutputs: 1, outputChannelCount: [2] });
        const gain = ctx.createGain();
        gain.gain.value = vol;
        gainRef.current = gain;
        node.connect(gain).connect(ctx.destination);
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
            node.port.postMessage(f, [f.buffer]);
          }
          if (!stop) await new Promise((res) => setTimeout(res, 1000));
        }
        node.disconnect();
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
