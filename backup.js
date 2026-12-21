// Backup brains for when Gemini is busy: Groq first, then OpenRouter (both speak the OpenAI chat format).
// Takes a Gemini-shaped request and returns a Gemini-shaped answer, so the rest of Nexus doesn't need to know.
const LS = localStorage;
const GROQ = ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'qwen/qwen3-32b', 'openai/gpt-oss-20b'];
const OPENROUTER = ['openai/gpt-oss-120b:free', 'meta-llama/llama-3.3-70b-instruct:free', 'deepseek/deepseek-chat-v3.1:free', 'qwen/qwen3-235b-a22b:free'];
const VISION = { groq: ['meta-llama/llama-4-scout-17b-16e-instruct', 'meta-llama/llama-4-maverick-17b-128e-instruct'], openrouter: ['meta-llama/llama-4-maverick:free', 'google/gemma-3-27b-it:free'] };
const cool = {};

export const backupOn = () => !!(LS.nxGroqKey || LS.nxOpenRouterKey);

function toOpenAI(g) {
  const msgs = [];
  const sys = (g.systemInstruction || g.system_instruction)?.parts?.map((p) => p.text).join('\n');
  if (sys) msgs.push({ role: 'system', content: sys });
  const ids = []; let n = 0, images = false;
  for (const c of g.contents || []) {
    let text = ''; const calls = [], imgs = [];
    for (const p of c.parts || []) {
      if (p.functionCall) { const id = 'call_' + n++; ids.push(id); calls.push({ id, type: 'function', function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args || {}) } }); }
      else if (p.functionResponse) msgs.push({ role: 'tool', tool_call_id: ids.shift() || 'call_x', content: JSON.stringify(p.functionResponse.response || {}).slice(0, 12000) });
      else if (p.inlineData) { images = true; imgs.push({ type: 'image_url', image_url: { url: `data:${p.inlineData.mimeType};base64,${p.inlineData.data}` } }); }
      else if (p.text && !p.thought) text += p.text;
    }
    const role = c.role === 'model' ? 'assistant' : 'user';
    if (calls.length) msgs.push({ role: 'assistant', content: text || '', tool_calls: calls });
    else if (imgs.length) msgs.push({ role, content: [...(text ? [{ type: 'text', text }] : []), ...imgs] });
    else if (text) msgs.push({ role, content: text });
  }
  const out = { messages: msgs, temperature: g.generationConfig?.temperature ?? 0.7 };
  if (g.generationConfig?.maxOutputTokens) out.max_tokens = Math.max(800, g.generationConfig.maxOutputTokens);
  const fns = (g.tools || []).flatMap((t) => t.functionDeclarations || []);
  if (fns.length) out.tools = fns.map((f) => ({ type: 'function', function: { name: f.name, description: f.description, parameters: f.parameters || { type: 'object', properties: {} } } }));
  if ((g.tools || []).some((t) => t.google_search)) msgs.unshift({ role: 'system', content: "You can't browse the web right now. Answer from what you know and say plainly if it may be out of date." });
  if (g.generationConfig?.responseMimeType === 'application/json') {
    out.response_format = { type: 'json_object' };
    msgs.push({ role: 'system', content: 'Return a JSON object. If the answer is a list, return {"items": [ ... ]}.' + (g.generationConfig.responseSchema ? ' Follow this schema: ' + JSON.stringify(g.generationConfig.responseSchema) : '') });
  }
  return { body: out, images };
}

function fromOpenAI(r) {
  const m = r.choices?.[0]?.message; if (!m) return null;
  let text = (m.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  try { const o = JSON.parse(text); if (o && !Array.isArray(o) && Object.keys(o).length === 1 && Array.isArray(o.items)) text = JSON.stringify(o.items); } catch {}
  const parts = [];
  if (text) parts.push({ text });
  for (const tc of m.tool_calls || []) { let args = {}; try { args = JSON.parse(tc.function.arguments || '{}'); } catch {} parts.push({ functionCall: { name: tc.function.name, args } }); }
  return parts.length ? { candidates: [{ content: { role: 'model', parts } }] } : null;
}

export async function backupCall(gem) {
  const { body, images } = toOpenAI(gem);
  const routes = [];
  if (LS.nxGroqKey) for (const m of images ? VISION.groq : GROQ) routes.push(['https://api.groq.com/openai/v1/chat/completions', LS.nxGroqKey, m, 'Groq']);
  if (LS.nxOpenRouterKey) for (const m of images ? VISION.openrouter : OPENROUTER) routes.push(['https://openrouter.ai/api/v1/chat/completions', LS.nxOpenRouterKey, m, 'OpenRouter']);
  let last = 'no backup key';
  for (const [url, key, model, who] of routes) {
    if ((cool[model] || 0) > Date.now()) continue;
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 45000);
    try {
      const r = await fetch(url, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, 'HTTP-Referer': location.origin + location.pathname, 'X-Title': 'Nexus' }, body: JSON.stringify({ ...body, model }) });
      if (!r.ok) { last = `${who} ${r.status}`; if (r.status === 401) { last = `${who} key was rejected`; break; } cool[model] = Date.now() + (r.status === 429 ? 5 : 2) * 6e4; continue; }
      const out = fromOpenAI(await r.json()); if (!out) { last = `${who} gave an empty answer`; continue; }
      LS.nxGeminiModel = `${who} · ${model.split('/').pop().replace(/:free$/, '')}`;
      return out;
    } catch (e) { last = e.name === 'AbortError' ? `${model} took too long` : e.message; cool[model] = Date.now() + 6e4; }
    finally { clearTimeout(timer); }
  }
  throw new Error('backup brains unavailable (' + last + ')');
}

export async function backupTest(which) {
  const keep = { g: LS.nxGroqKey, o: LS.nxOpenRouterKey };
  try { if (which === 'groq') LS.removeItem('nxOpenRouterKey'); else LS.removeItem('nxGroqKey'); await backupCall({ contents: [{ role: 'user', parts: [{ text: 'Say OK' }] }] }); return LS.nxGeminiModel; }
  finally { if (keep.g) LS.nxGroqKey = keep.g; if (keep.o) LS.nxOpenRouterKey = keep.o; }
}
