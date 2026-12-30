// The CRM's AI connection, the same way RelayDock connects: pick a service (ScaleMax by default), paste the key, and
// the CRM checks it, lists the models it can call and picks the protocol (native Anthropic Messages for Claude models,
// OpenAI-compatible for the rest). One connection for the whole CRM: the technician, the sales bot, the assistant.
// The key is stored encrypted and never sent to the browser.
import { getSettings, setSettings } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';

const SCALEMAX = 'https://api.scalemax.pro';
export const SERVICES = [
  { id: 'scalemax', name: 'ScaleMax', kind: 'anthropic', baseUrl: SCALEMAX, keyUrl: 'https://dashboard.scalemax.pro', blurb: 'One prepaid key for Claude, GPT, Gemini, Grok, DeepSeek, Qwen and more' },
  { id: 'anthropic', name: 'Anthropic (Claude)', kind: 'anthropic', baseUrl: null, keyPrefixes: ['sk-ant-'], keyUrl: 'https://console.anthropic.com/settings/keys', blurb: 'Claude Opus, Sonnet and Haiku' },
  { id: 'openai', name: 'OpenAI', kind: 'openai_compatible', baseUrl: 'https://api.openai.com/v1', keyPrefixes: ['sk-proj-', 'sk-svcacct-', 'sk-admin-'], keyUrl: 'https://platform.openai.com/api-keys', blurb: 'GPT models' },
  { id: 'gemini', name: 'Google Gemini', kind: 'openai_compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyPrefixes: ['AIza'], keyUrl: 'https://aistudio.google.com/apikey', blurb: 'Gemini models' },
  { id: 'xai', name: 'xAI (Grok)', kind: 'openai_compatible', baseUrl: 'https://api.x.ai/v1', keyPrefixes: ['xai-'], keyUrl: 'https://console.x.ai', blurb: 'Grok models' },
  { id: 'openrouter', name: 'OpenRouter', kind: 'openai_compatible', baseUrl: 'https://openrouter.ai/api/v1', keyPrefixes: ['sk-or-'], keyUrl: 'https://openrouter.ai/keys', verifyPath: '/key', blurb: 'Hundreds of models behind one key' },
  { id: 'deepseek', name: 'DeepSeek', kind: 'openai_compatible', baseUrl: 'https://api.deepseek.com/v1', keyUrl: 'https://platform.deepseek.com/api_keys', blurb: 'DeepSeek chat and reasoning models' },
  { id: 'mistral', name: 'Mistral', kind: 'openai_compatible', baseUrl: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys', blurb: 'Mistral models' },
  { id: 'groq', name: 'Groq', kind: 'openai_compatible', baseUrl: 'https://api.groq.com/openai/v1', keyPrefixes: ['gsk_'], keyUrl: 'https://console.groq.com/keys', blurb: 'Very fast open models' },
  { id: 'together', name: 'Together AI', kind: 'openai_compatible', baseUrl: 'https://api.together.xyz/v1', keyUrl: 'https://api.together.ai/settings/api-keys', blurb: 'Open models' },
  { id: 'fireworks', name: 'Fireworks AI', kind: 'openai_compatible', baseUrl: 'https://api.fireworks.ai/inference/v1', keyPrefixes: ['fw_'], keyUrl: 'https://fireworks.ai/account/api-keys', blurb: 'Fast open models' },
  { id: 'cerebras', name: 'Cerebras', kind: 'openai_compatible', baseUrl: 'https://api.cerebras.ai/v1', keyPrefixes: ['csk-'], keyUrl: 'https://cloud.cerebras.ai', blurb: 'Very fast open models' },
  { id: 'moonshot', name: 'Moonshot (Kimi)', kind: 'openai_compatible', baseUrl: 'https://api.moonshot.ai/v1', keyUrl: 'https://platform.moonshot.ai/console/api-keys', blurb: 'Kimi models' },
  { id: 'qwen', name: 'Alibaba Qwen', kind: 'openai_compatible', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://modelstudio.console.alibabacloud.com', blurb: 'Qwen models' },
  { id: 'zai', name: 'Z.ai (GLM)', kind: 'openai_compatible', baseUrl: 'https://api.z.ai/api/paas/v4', keyUrl: 'https://z.ai/manage-apikey/apikey-list', blurb: 'GLM models' },
];

const NOT_CHAT = /(image|imagine|video|embed|veo|sora|imagen|seedance|seedream|kling|hailuo|runway|flux|ideogram|recraft|stable-diffusion|sdxl|midjourney|nano-banana|tts|speech|whisper|transcribe|dall-e|moderation|rerank|realtime)/i;
export const isChatModel = (id) => !NOT_CHAT.test(id);
export const isClaudeModel = (id) => /^(claude|fable)-/i.test(id);

/** Best default: newest Claude Opus, then Sonnet, then Fable, then a GPT, then whatever comes first. */
export function pickModel(ids) {
  const chat = ids.filter(isChatModel);
  const ver = (id) => ((id.match(/(\d+)[.-](\d+)/) || id.match(/(\d+)/)) || [0, 0]).slice(1).map(Number);
  const newest = (re) => chat.filter((m) => re.test(m)).sort((a, b) => {
    const [x, y] = [ver(a), ver(b)];
    return (y[0] - x[0]) || ((y[1] || 0) - (x[1] || 0)) || a.length - b.length;
  })[0];
  return newest(/^claude-opus/) || newest(/^claude-sonnet/) || newest(/^fable/) || newest(/^gpt-/) || chat[0] || null;
}

const http = () => globalThis.__kokalAiFetch || fetch;   // tests swap this
async function getJson(url, headers) {
  try {
    const r = await http()(url, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(10_000) });
    let json = null;
    try { json = await r.json(); } catch { /* not JSON */ }
    return { ok: r.ok, status: r.status, json };
  } catch { return { ok: false, status: 0, json: null }; }
}
const ids = (j) => ((j && j.data) || []).map((m) => m.id).filter((x) => typeof x === 'string');

/** "12.50 credit" style summary from a usage response, whatever its exact shape. */
export function balanceFrom(j) {
  const found = [];
  const walk = (o, p, d) => {
    if (!o || typeof o !== 'object' || d > 3) return;
    for (const [k, v] of Object.entries(o)) {
      const name = p ? `${p}.${k}` : k;
      if ((typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v))) && /(remain|balance|credit|available|left)/i.test(k)) found.push(`${name}: ${v}`);
      else walk(v, name, d + 1);
    }
  };
  walk(j, '', 0);
  return found.slice(0, 3).join(' · ') || null;
}

async function scalemax(key) {
  const bearer = { authorization: `Bearer ${key}` };
  // Credit keys live under /v1, token-pack keys under /token/v1.
  for (const [prefix, keyType] of [['', 'API-credit key'], ['/token', 'token-pack key']]) {
    const usage = await getJson(`${SCALEMAX}${prefix}/v1/usage`, bearer);
    if (!usage.ok) continue;
    const list = ids((await getJson(`${SCALEMAX}${prefix}/v1/models`, bearer)).json).filter(isChatModel);
    return { service: 'scalemax', label: 'ScaleMax', keyType, balance: balanceFrom(usage.json),
      models: list.map((id) => (isClaudeModel(id) ? { id, kind: 'anthropic', baseUrl: `${SCALEMAX}${prefix}` } : { id, kind: 'openai_compatible', baseUrl: `${SCALEMAX}${prefix}/v1` })),
      recommended: pickModel(list) };
  }
  return null;
}
async function anthropic(key) {
  const r = await getJson('https://api.anthropic.com/v1/models?limit=100', { 'x-api-key': key, 'anthropic-version': '2023-06-01' });
  if (!r.ok) return null;
  const list = ids(r.json);
  return { service: 'anthropic', label: 'Claude', keyType: null, balance: null, models: list.map((id) => ({ id, kind: 'anthropic', baseUrl: null })), recommended: pickModel(list) };
}
async function openaiStyle(s, key, base = s.baseUrl) {
  const auth = { authorization: `Bearer ${key}` };
  if (s.verifyPath && !(await getJson(`${base}${s.verifyPath}`, auth)).ok) return null;
  if (!s.verifyPath) {
    // A bad key gets 401/403 on an empty chat request; a good one a 400 (nothing runs, nothing is billed).
    const c = await http()(`${base}/chat/completions`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!c || c.status === 401 || c.status === 403) return null;
  }
  const r = await getJson(`${base}/models`, auth);
  if (!r.ok) return null;
  const list = ids(r.json).filter(isChatModel);
  return { service: s.id, label: s.name, keyType: null, balance: null, models: list.map((id) => ({ id, kind: 'openai_compatible', baseUrl: base })), recommended: pickModel(list) };
}
const tryService = (s, key) => (s.id === 'scalemax' ? scalemax(key) : s.id === 'anthropic' ? anthropic(key) : openaiStyle(s, key));

/** Works out the service from a key: the one picked, or the one whose keys look like this. */
export async function detect(key, { service = 'scalemax', baseUrl = '' } = {}) {
  key = String(key || '').trim();
  if (!key) throw Object.assign(new Error('Paste the API key.'), { status: 400 });
  if (baseUrl) {
    const base = String(baseUrl).replace(/\/+$/, '');
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/\S*)?$/i.test(base)) throw Object.assign(new Error('The address must start with https://'), { status: 400 });
    const custom = { id: 'custom', name: new URL(base).hostname, kind: 'openai_compatible', baseUrl: base };
    const found = (await openaiStyle(custom, key)) || (base.endsWith('/v1') ? null : await openaiStyle(custom, key, `${base}/v1`));
    if (found) return { ...found, baseUrl: base };
    throw Object.assign(new Error(`${custom.name} didn't accept that key.`), { status: 400 });
  }
  const picked = SERVICES.find((s) => s.id === service) || SERVICES[0];
  const byPrefix = SERVICES.find((s) => s.keyPrefixes?.some((p) => key.startsWith(p)));
  const tried = new Set();
  for (const s of [byPrefix, picked, SERVICES[0], /^sk-[A-Za-z0-9_-]{20,}$/.test(key) ? SERVICES.find((x) => x.id === 'openai') : null]) {
    if (!s || tried.has(s.id)) continue;
    tried.add(s.id);
    const found = await tryService(s, key);
    if (found) return found;
  }
  throw Object.assign(new Error(`${picked.name} didn't accept that key. Check it was copied in full, or pick another service.`), { status: 400 });
}

/** Saves a checked connection. The key is encrypted; the models list is kept to pick from. */
export async function connect({ key, service, baseUrl, model }) {
  const d = await detect(key, { service, baseUrl });
  const chosen = d.models.find((m) => m.id === model) ? model : d.recommended;
  if (!chosen) throw Object.assign(new Error('That key works, but it can\'t call any chat model.'), { status: 400 });
  setSettings({ ai_service: d.service, ai_key: encrypt(String(key).trim()), ai_models: JSON.stringify(d.models), ai_model: chosen, ai_balance: d.balance || '', ai_key_type: d.keyType || '' });
  return aiView();
}
export function setModel(model) {
  const models = JSON.parse(getSettings().ai_models || '[]');
  if (!models.find((m) => m.id === model)) throw Object.assign(new Error('Pick one of the models your key can call.'), { status: 400 });
  setSettings({ ai_model: model });
  return aiView();
}
export const disconnect = () => { setSettings({ ai_service: '', ai_key: '', ai_models: '[]', ai_model: '', ai_balance: '', ai_key_type: '' }); return aiView(); };

/** For Settings: what is connected (never the key). */
export function aiView() {
  const s = getSettings();
  const models = JSON.parse(s.ai_models || '[]');
  const svc = SERVICES.find((x) => x.id === s.ai_service);
  return { connected: !!(s.ai_key && s.ai_model), service: s.ai_service || null, service_name: svc?.name || s.ai_service || null, model: s.ai_model || null,
    models: models.map((m) => m.id), balance: s.ai_balance || null, key_type: s.ai_key_type || null,
    key_hint: s.ai_key ? `••••${decrypt(s.ai_key).slice(-4)}` : null,
    services: SERVICES.map(({ id, name, blurb, keyUrl }) => ({ id, name, blurb, keyUrl })) };
}
export const aiReady = () => { const s = getSettings(); return !!(s.ai_key && s.ai_model); };

function connection() {
  const s = getSettings();
  if (!s.ai_key || !s.ai_model) throw Object.assign(new Error('Connect an AI model in Settings → AI first.'), { status: 400, code: 'KOKAL_NO_AI' });
  const m = JSON.parse(s.ai_models || '[]').find((x) => x.id === s.ai_model) || { id: s.ai_model, kind: 'anthropic', baseUrl: null };
  return { key: decrypt(s.ai_key), model: m.id, kind: m.kind, baseUrl: m.baseUrl };
}

// ---- One model call, with tools. Messages use Anthropic's shape:
//   { role: 'user'|'assistant', content: string | [{type:'text',text} | {type:'tool_use',id,name,input} | {type:'tool_result',tool_use_id,content}] }
// tools: [{ name, description, input_schema }]. Returns { text, toolUses: [{id,name,input}], content (assistant blocks) }.
const blocks = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : c);

export async function chat({ system = '', messages, tools = [], maxTokens = 2000 }) {
  const c = connection();
  return c.kind === 'anthropic' ? anthropicCall(c, system, messages, tools, maxTokens) : openaiCall(c, system, messages, tools, maxTokens);
}

async function post(url, headers, body) {
  const r = await http()(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = j?.error?.message || j?.message || (typeof j?.error === 'string' ? j.error : '') || `HTTP ${r.status}`;
    throw Object.assign(new Error(`The AI model refused: ${msg}`), { status: 502 });
  }
  return j;
}

async function anthropicCall(c, system, messages, tools, maxTokens) {
  const base = (c.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  const headers = { 'x-api-key': c.key, 'anthropic-version': '2023-06-01', ...(c.baseUrl ? { authorization: `Bearer ${c.key}` } : {}) };
  const j = await post(`${base}/v1/messages`, headers, { model: c.model, max_tokens: maxTokens, system: system || undefined,
    messages: messages.map((m) => ({ role: m.role, content: blocks(m.content) })), tools: tools.length ? tools : undefined });
  const content = (j.content || []).filter((b) => b.type === 'text' || b.type === 'tool_use');
  return { text: content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(), toolUses: content.filter((b) => b.type === 'tool_use').map(({ id, name, input }) => ({ id, name, input: input || {} })), content };
}

async function openaiCall(c, system, messages, tools, maxTokens) {
  const out = system ? [{ role: 'system', content: system }] : [];
  for (const m of messages) {
    const bs = blocks(m.content);
    if (m.role === 'assistant') {
      const calls = bs.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
      out.push({ role: 'assistant', content: bs.filter((b) => b.type === 'text').map((b) => b.text).join('\n') || null, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const b of bs.filter((x) => x.type === 'tool_result')) out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: typeof b.content === 'string' ? b.content : JSON.stringify(b.content) });
      const text = bs.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (text) out.push({ role: 'user', content: text });
    }
  }
  const j = await post(`${c.baseUrl.replace(/\/+$/, '')}/chat/completions`, { authorization: `Bearer ${c.key}` }, { model: c.model, max_tokens: maxTokens, messages: out,
    tools: tools.length ? tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) : undefined });
  const msg = j.choices?.[0]?.message || {};
  const toolUses = (msg.tool_calls || []).map((t) => { let input = {}; try { input = JSON.parse(t.function.arguments || '{}'); } catch { /* bad JSON: empty */ } return { id: t.id, name: t.function.name, input }; });
  const text = String(msg.content || '').trim();
  return { text, toolUses, content: [...(text ? [{ type: 'text', text }] : []), ...toolUses.map((t) => ({ type: 'tool_use', ...t }))] };
}

/** One answer as text, no tools. */
export async function ask(system, prompt, maxTokens = 1200) {
  return (await chat({ system, messages: [{ role: 'user', content: prompt }], maxTokens })).text;
}
/** One answer as JSON (the model is asked for JSON only; a code fence around it is fine). */
export async function askJson(system, prompt, maxTokens = 1200) {
  const t = await ask(`${system}\nAnswer with JSON only, no other text.`, prompt, maxTokens);
  const m = t.match(/\{[\s\S]*\}/);
  try { return JSON.parse(m ? m[0] : t); } catch { throw Object.assign(new Error('The AI model didn\'t answer in the expected format. Try again.'), { status: 502 }); }
}
