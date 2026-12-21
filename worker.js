// Nexus AI worker: runs free Hugging Face models in the browser (WebGPU, or WASM fallback).
import { pipeline, TextStreamer, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

env.allowLocalModels = false;
env.useBrowserCache = true; // models are cached after the first download

let chat = null, chatId = null, embedder = null, stopFlag = false;

const send = (type, data = {}) => self.postMessage({ type, ...data });

async function hasWebGPU() {
  try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch { return false; }
}

function progress(kind) {
  return (p) => {
    if (p.status === 'progress_total') send('progress', { kind, pct: p.progress, loaded: p.loaded, total: p.total });
    else if (p.status === 'progress' && p.total) send('progress_file', { kind, file: p.file, pct: p.progress });
  };
}

async function loadChat({ id, dtype, webgpuOnly }) {
  if (chatId === id && chat) return send('chat_ready', { id, device: chat._nxDevice });
  if (chat) { try { await chat.dispose(); } catch {} chat = null; chatId = null; }
  const gpu = await hasWebGPU();
  if (webgpuOnly && !gpu) throw new Error('This model needs WebGPU, which this browser or phone does not offer. Pick Light or Balanced.');
  const device = gpu ? 'webgpu' : 'wasm';
  const first = gpu ? (dtype?.gpu || 'q4f16') : (dtype?.cpu || 'q4');
  const tries = [...new Set([first, 'q4', 'q8'])];
  let lastErr;
  for (const dt of tries) {
    try { chat = await pipeline('text-generation', id, { device, dtype: dt, progress_callback: progress('chat') }); break; }
    catch (e) { lastErr = e; send('progress_note', { text: `Trying another format for this phone (${dt} unavailable)…` }); }
  }
  if (!chat) throw lastErr;
  chat._nxDevice = device; chatId = id;
  send('chat_ready', { id, device });
}

async function loadEmbedder() {
  if (embedder) return send('embed_ready');
  embedder = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8', device: 'wasm', progress_callback: progress('embed') });
  send('embed_ready');
}

function clean(t) {
  return t.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/^\s+/, '');
}

async function generate({ rid, messages, max, sample, temperature }) {
  if (!chat) throw new Error('No model loaded');
  stopFlag = false;
  let acc = '';
  const isQwen3 = /qwen3/i.test(chatId);
  if (isQwen3) { // switch off Qwen3's slow "thinking" mode
    const last = messages[messages.length - 1];
    last.content += ' /no_think';
  }
  const streamer = new TextStreamer(chat.tokenizer, {
    skip_prompt: true, skip_special_tokens: true,
    callback_function: (t) => { acc += t; send('token', { rid, text: clean(acc) }); if (stopFlag) throw new Error('stopped'); },
  });
  try {
    const gen = sample ? { do_sample: true, temperature: temperature || 0.7, top_p: 0.9, top_k: 40 } : { do_sample: false };
    const out = await chat(messages, { max_new_tokens: max || 320, repetition_penalty: 1.15, no_repeat_ngram_size: 0, streamer, ...gen });
    const text = clean(out[0].generated_text.at(-1)?.content ?? acc);
    send('done', { rid, text });
  } catch (e) {
    if (e.message === 'stopped') send('done', { rid, text: clean(acc) });
    else throw e;
  }
}

async function embed({ rid, texts }) {
  if (!embedder) await loadEmbedder();
  const out = await embedder(texts, { pooling: 'mean', normalize: true });
  const dim = out.dims[out.dims.length - 1];
  const vecs = [];
  for (let i = 0; i < texts.length; i++) vecs.push(Array.from(out.data.slice(i * dim, (i + 1) * dim)));
  send('vecs', { rid, vecs });
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') await loadChat(data);
    else if (data.type === 'load_embed') await loadEmbedder();
    else if (data.type === 'gen') await generate(data);
    else if (data.type === 'embed') await embed(data);
    else if (data.type === 'stop') stopFlag = true;
    else if (data.type === 'unload') { if (chat) await chat.dispose(); chat = null; chatId = null; send('unloaded'); }
  } catch (e) {
    send('error', { rid: data.rid, op: data.type, message: String(e?.message || e) });
  }
};
