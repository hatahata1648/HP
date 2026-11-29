// マイク音声を16kHz・16bit PCMに変換して、約100msごとに { pcm, rms }(音量)をメインスレッドへ送る
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000; // sampleRate は AudioContext の実レート
    this.pos = 0;                    // 入力側の読み取り位置(小数)
    this.prev = 0;
    this.out = new Int16Array(1600);
    this.n = 0;
    this.sq = 0; // 音量計算用の二乗和
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    // 線形補間でダウンサンプリング
    while (this.pos < ch.length) {
      const i = Math.floor(this.pos);
      const frac = this.pos - i;
      const a = i === 0 ? this.prev : ch[i - 1];
      const b = ch[i];
      const s = Math.max(-1, Math.min(1, a + (b - a) * frac));
      this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      this.sq += s * s;
      if (this.n === this.out.length) {
        const rms = Math.sqrt(this.sq / this.n);
        this.port.postMessage({ pcm: this.out.buffer, rms }, [this.out.buffer]);
        this.out = new Int16Array(1600);
        this.n = 0;
        this.sq = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= ch.length;
    this.prev = ch[ch.length - 1];
    return true;
  }
}
registerProcessor('mic-processor', MicProcessor);
