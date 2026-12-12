// AudioWorklet tap: hands room sound to the main thread in 4096-sample blocks for the echo tape.
class WallTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(4096); this.n = 0; }
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (ch) {
      const room = this.buf.length - this.n, k = Math.min(room, ch.length);
      this.buf.set(ch.subarray(0, k), this.n); this.n += k;
      if (this.n >= this.buf.length) {
        this.port.postMessage(this.buf.slice(0));
        this.n = 0;
        if (k < ch.length) { this.buf.set(ch.subarray(k), 0); this.n = ch.length - k; }
      }
    }
    return true;
  }
}
registerProcessor('wall-tap', WallTap);
