// Escucha del mando: PCM estéreo entrelazado que llega de Studio por la red.
// Empieza a sonar con ~120 ms de colchón; si se vacía, vuelve a esperar; si
// se acumula más de ~400 ms (relojes distintos), salta a ~150 ms.
class ListenProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = sampleRate * 2 * 4;
    this.buf = new Float32Array(this.cap);
    this.r = 0;
    this.w = 0;
    this.fill = 0;
    this.playing = false;
    this.pre = Math.round(sampleRate * 0.12) * 2;
    this.max = Math.round(sampleRate * 0.4) * 2;
    this.keep = Math.round(sampleRate * 0.15) * 2;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (!(d instanceof Float32Array)) return;
      for (let i = 0; i < d.length; i++) {
        this.buf[this.w] = d[i];
        this.w = (this.w + 1) % this.cap;
      }
      this.fill = Math.min(this.cap, this.fill + d.length);
      if (this.fill > this.max) {
        const drop = this.fill - this.keep;
        this.r = (this.r + drop) % this.cap;
        this.fill -= drop;
      }
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    const L = out[0], R = out[1] || out[0];
    if (!this.playing && this.fill >= this.pre) this.playing = true;
    for (let i = 0; i < L.length; i++) {
      if (this.playing && this.fill >= 2) {
        L[i] = this.buf[this.r];
        R[i] = this.buf[(this.r + 1) % this.cap];
        this.r = (this.r + 2) % this.cap;
        this.fill -= 2;
      } else {
        L[i] = 0;
        R[i] = 0;
        if (this.playing) this.playing = false;
      }
    }
    return true;
  }
}
registerProcessor("mando-listen", ListenProcessor);
