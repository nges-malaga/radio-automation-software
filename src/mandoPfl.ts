import { useSyncExternalStore } from "react";

/** Mando: su escucha (PFL propio y si está escuchando), compartida entre la consola y el directo. */
type St = { keys: string[]; listening: boolean };
let st: St = { keys: [], listening: false };
const subs = new Set<() => void>();
const set = (p: Partial<St>) => {
  st = { ...st, ...p };
  for (const f of subs) f();
};
export const mandoPfl = {
  get: () => st,
  setKeys: (keys: string[]) => set({ keys }),
  setListening: (listening: boolean) => set({ listening }),
};
export function useMandoPfl(): St {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => st,
  );
}

/** El AudioContext se crea con un toque (Safari): se guarda aquí para que lo
 *  pueda arrancar tanto «Escuchar» como el PFL del cue. */
let ctx: AudioContext | null = null;
export function audioCtx(): AudioContext | null {
  return ctx;
}
export async function startAudio(): Promise<AudioContext> {
  if (!ctx) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC({ sampleRate: 48000, latencyHint: "interactive" });
  }
  await ctx.resume().catch(() => undefined);
  return ctx;
}
