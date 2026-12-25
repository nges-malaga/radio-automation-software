import { useEffect } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LiveCheckModal } from "./components/LiveCheckModal";

/** Pitido corto por los altavoces del PC (no sale al aire: el aire va por el motor). */
function beep() {
  try {
    const ctx = new AudioContext();
    const t = ctx.currentTime;
    for (const [i, f] of [880, 660].entries()) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.18);
      g.gain.linearRampToValueAtTime(0.25, t + i * 0.18 + 0.02);
      g.gain.linearRampToValueAtTime(0, t + i * 0.18 + 0.16);
      o.connect(g).connect(ctx.destination);
      o.start(t + i * 0.18);
      o.stop(t + i * 0.18 + 0.17);
    }
    window.setTimeout(() => void ctx.close(), 600);
  } catch {
    /* sin audio */
  }
}

/** Ventana aparte, siempre encima: responde a la principal y se cierra. */
export function LiveCheckWindow() {
  const q = new URLSearchParams(window.location.search);
  const deadline = Number(q.get("deadline")) || Date.now() + 60_000;
  const total = Number(q.get("total")) || 60;
  const program = q.get("program") ?? "";
  useEffect(() => {
    document.body.classList.add("lcheck-win");
    beep();
    const t = window.setInterval(beep, 10_000);
    return () => window.clearInterval(t);
  }, []);
  const answer = (action: "continue" | "end") => {
    void emitTo("main", "livecheck://answer", { action }).finally(() => {
      void getCurrentWindow().destroy().catch(() => undefined);
    });
  };
  return <LiveCheckModal deadline={deadline} total={total} program={program} onContinue={() => answer("continue")} onEnd={() => answer("end")} />;
}
