// Natural neural voice: Kokoro-82M (free, Apache-licensed) running on-device via kokoro-js.
import { KokoroTTS } from 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js';
let tts = null, loading = null;
async function load() {
  if (tts) return tts;
  if (!loading) loading = KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
    dtype: 'q8', device: 'wasm',
    progress_callback: (p) => { if (p.status === 'progress_total') self.postMessage({ type: 'progress', pct: p.progress }); },
  }).then((t) => (tts = t));
  return loading;
}
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') { await load(); self.postMessage({ type: 'ready' }); return; }
    if (data.type === 'say') {
      const t = await load();
      const audio = await t.generate(data.text, { voice: data.voice || 'bf_emma', speed: data.speed || 1 });
      const pcm = audio.audio; // Float32Array
      self.postMessage({ type: 'audio', id: data.id, pcm, rate: audio.sampling_rate }, [pcm.buffer]);
    }
  } catch (e) { self.postMessage({ type: 'error', id: data.id, message: String(e?.message || e) }); }
};
