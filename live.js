// Gemini Live: real-time spoken conversation. Mic audio streams up, Gemini's voice streams back,
// you can interrupt it mid-sentence, and it can use all of Nexus's tools while talking.
const WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
export const LIVE_MODELS = ['gemini-4-live', 'gemini-3.8-live', 'gemini-3.1-flash-live-preview', 'gemini-2.5-flash-native-audio-latest'];

const WORKLET = `
class Mic extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.acc = 0; this.buf = []; this.lvl = 0; this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      let sum = 0;
      for (let i = 0; i < ch.length; i++) {
        const v = ch[i]; sum += v * v;
        this.acc += 1; if (this.acc >= this.ratio) { this.acc -= this.ratio; this.buf.push(Math.max(-1, Math.min(1, v)) * 32767); }
      }
      this.lvl = Math.max(this.lvl * 0.85, Math.sqrt(sum / ch.length));
      if (this.buf.length >= 640) { const out = Int16Array.from(this.buf.splice(0, 640)); this.port.postMessage({ pcm: out.buffer, lvl: this.lvl }, [out.buffer]); }
    }
    return true;
  }
}
registerProcessor('nexus-mic', Mic);`;

const b64 = (buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };

export class LiveSession {
  constructor(o) { Object.assign(this, o); this.active = false; this.sources = []; this.handle = null; this.modelIdx = 0; this.outLevel = 0; }

  async start() {
    this.active = true;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    this.inCtx = new AudioContext();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    await this.inCtx.audioWorklet.addModule(url);
    this.src = this.inCtx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.inCtx, 'nexus-mic');
    this.node.port.onmessage = ({ data }) => {
      this.inLevel = data.lvl; this.onLevel?.(Math.max(data.lvl * 4, this.outLevel));
      if (this.ready && !this.muted) this.send({ realtimeInput: { audio: { data: b64(data.pcm), mimeType: 'audio/pcm;rate=16000' } } });
    };
    this.src.connect(this.node); // not connected to speakers
    this.outCtx = new AudioContext({ sampleRate: 24000 }); this.next = 0;
    this.analyser = this.outCtx.createAnalyser(); this.analyser.fftSize = 256; this.analyser.connect(this.outCtx.destination);
    const ab = new Uint8Array(this.analyser.frequencyBinCount);
    this.meter = setInterval(() => { this.analyser.getByteTimeDomainData(ab); let m = 0; for (const v of ab) m = Math.max(m, Math.abs(v - 128)); this.outLevel = m / 128; }, 60);
    await this.connect();
  }

  async connect() {
    const model = this.models[this.modelIdx] || this.models[0];
    this.ready = false;
    const ws = this.ws = new WebSocket(`${WS}?key=${encodeURIComponent(this.key)}`);
    ws.onopen = async () => {
      const setup = {
        model: 'models/' + model,
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voice || 'Charon' } } } },
        systemInstruction: { parts: [{ text: await this.system() }] },
        tools: [{ functionDeclarations: this.tools }],
        inputAudioTranscription: {}, outputAudioTranscription: {},
        contextWindowCompression: { slidingWindow: {} },
        sessionResumption: this.handle ? { handle: this.handle } : {},
      };
      ws.send(JSON.stringify({ setup }));
    };
    ws.onmessage = async (e) => {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : await e.data.text());
      if (m.setupComplete) { this.ready = true; this.model = model; this.onState?.('listening'); if (this.greeting) { this.send({ clientContent: { turns: [{ role: 'user', parts: [{ text: this.greeting }] }], turnComplete: true } }); this.greeting = null; } }
      if (m.sessionResumptionUpdate?.newHandle) this.handle = m.sessionResumptionUpdate.newHandle;
      if (m.goAway) this.reconnectSoon = true;
      const sc = m.serverContent;
      if (sc) {
        if (sc.interrupted) { this.stopAudio(); this.onState?.('listening'); }
        if (sc.inputTranscription?.text) this.onUser?.(sc.inputTranscription.text);
        if (sc.outputTranscription?.text) this.onModel?.(sc.outputTranscription.text);
        for (const p of sc.modelTurn?.parts || []) if (p.inlineData?.data) { this.play(p.inlineData); this.onState?.('speaking'); }
        if (sc.turnComplete) this.onTurnDone?.();
      }
      if (m.toolCall?.functionCalls?.length) {
        this.onState?.('working');
        const functionResponses = [];
        for (const c of m.toolCall.functionCalls) {
          let response; try { response = await this.onTool(c.name, c.args || {}); } catch (err) { response = { error: String(err.message || err) }; }
          functionResponses.push({ id: c.id, name: c.name, response });
        }
        this.send({ toolResponse: { functionResponses } });
      }
    };
    ws.onclose = (e) => {
      this.ready = false;
      if (!this.active) return;
      if (!this.model && this.modelIdx < this.models.length - 1) { this.modelIdx++; this.connect(); return; } // model unavailable: try the next
      if (this.reconnectSoon || e.code === 1000 || e.code === 1001 || e.code === 1006) { this.reconnectSoon = false; setTimeout(() => this.active && this.connect(), 300); return; }
      this.onClose?.(e.reason || `Connection closed (${e.code})`); this.stop();
    };
    ws.onerror = () => {};
  }

  send(obj) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(obj)); }
  sendText(text) { this.send({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } }); }

  play({ data, mimeType }) {
    const rate = +((mimeType || '').match(/rate=(\d+)/) || [])[1] || 24000;
    const bin = atob(data), n = bin.length >> 1, f = new Float32Array(n);
    for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v >= 32768) v -= 65536; f[i] = v / 32768; }
    const buf = this.outCtx.createBuffer(1, n, rate); buf.copyToChannel(f, 0);
    const s = this.outCtx.createBufferSource(); s.buffer = buf; s.connect(this.analyser);
    const t = Math.max(this.next, this.outCtx.currentTime + 0.03); s.start(t); this.next = t + buf.duration;
    this.sources.push(s); s.onended = () => { this.sources = this.sources.filter((x) => x !== s); if (!this.sources.length) this.onState?.('listening'); };
  }
  stopAudio() { for (const s of this.sources) try { s.stop(); } catch {} this.sources = []; this.next = 0; }

  async camera(on, kind = 'camera') {
    if (!on) { clearInterval(this.camTimer); this.cam?.getTracks().forEach((t) => t.stop()); this.cam = null; this.camKind = null; return false; }
    if (this.cam) await this.camera(false);
    this.cam = kind === 'screen'
      ? await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 2 }, audio: false })
      : await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: 960 } });
    this.camKind = kind;
    this.cam.getVideoTracks()[0].onended = () => { if (this.camKind === kind) { this.camera(false); this.onVisionEnd?.(kind); } };
    const v = document.createElement('video'); v.srcObject = this.cam; v.muted = true; v.playsInline = true; await v.play();
    const c = document.createElement('canvas');
    this.camTimer = setInterval(() => {
      if (!this.ready || !v.videoWidth) return;
      const k = Math.min(1, (kind === 'screen' ? 1280 : 640) / Math.max(v.videoWidth, v.videoHeight)); // screens need more pixels to read text c.width = v.videoWidth * k; c.height = v.videoHeight * k;
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      this.send({ realtimeInput: { video: { data: c.toDataURL('image/jpeg', kind === 'screen' ? 0.8 : 0.7).split(',')[1], mimeType: 'image/jpeg' } } });
    }, kind === 'screen' ? 1500 : 1000);
    this.videoEl = v; return true;
  }

  stop() {
    this.active = false; this.ready = false;
    try { this.ws?.close(); } catch {}
    this.stopAudio(); this.camera(false); clearInterval(this.meter);
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.inCtx?.close(); this.outCtx?.close(); } catch {}
    this.onState?.('off');
  }
}
