import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Same fallback line the Cloudflare worker uses.
export const HANDOFF_TEXT = 'ثواني وهخلي حد من الفريق يرد عليك.';

const KB_PATH = path.resolve(ROOT, 'knowledge_base.json');
let kb = {};
try { kb = JSON.parse(fs.readFileSync(KB_PATH, 'utf8')); } catch { kb = {}; }

let systemPrompt = '';
try {
  const mod = await import(pathToFileURL(path.resolve(ROOT, 'prompt.js')).href);
  systemPrompt = mod.SYSTEM_PROMPT || mod.default || '';
} catch { systemPrompt = ''; }
if (!systemPrompt) systemPrompt = 'انت موظف مبيعات لشركة ترست لمعدات المخابز. رد بالعامية المصرية، قصير، ومتقولش سعر مش في البيانات.';

const SYSTEM = `${systemPrompt}\n\nKNOWLEDGE_BASE:\n${JSON.stringify(kb)}`;

// ---- prices the bot is allowed to state --------------------------------
const PRICE_SET = new Set();
const KB_NUMBERS = new Set();
const ARABIC_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };
function normalizeDigits(s) {
  return String(s).replace(/[٠-٩]/g, (d) => ARABIC_DIGITS[d]).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}
function numericTokens(s) {
  return (normalizeDigits(s).match(/\d[\d.,]*/g) || []).map((t) => t.replace(/[.,]+$/, ''));
}
(function collect(value) {
  if (value == null) return;
  if (typeof value === 'number') { KB_NUMBERS.add(String(value)); return; }
  if (typeof value === 'string') { numericTokens(value).forEach((t) => KB_NUMBERS.add(t)); return; }
  if (Array.isArray(value)) { value.forEach(collect); return; }
  if (typeof value === 'object') Object.values(value).forEach(collect);
})(kb);
for (const product of kb.products || []) {
  for (const variant of product.variants || []) {
    if (variant.bot_may_quote_price && variant.price_egp_excl_tax) {
      PRICE_SET.add(String(variant.price_egp_excl_tax));
      PRICE_SET.add(String(variant.price_egp_excl_tax).replace(/\B(?=(\d{3})+(?!\d))/g, ','));
    }
  }
}

const CURRENCY = /(جنيه|ج\.م|ج\.م\.|EGP|egp|LE\b|ألف|الف)/;
export function priceGuard(reply) {
  const text = normalizeDigits(reply);
  for (const segment of text.split(/[\n.!؟?]+/)) {
    if (!CURRENCY.test(segment)) continue;
    for (const token of numericTokens(segment)) {
      if (PRICE_SET.has(token)) continue;
      if (KB_NUMBERS.has(token) || KB_NUMBERS.has(token.replace(/,/g, ''))) continue;
      return { ok: false, blockedNumber: token };
    }
  }
  return { ok: true };
}

// ---- short per-contact history (same shape the worker keeps in KV) -----
const DATA_DIR = path.resolve(ROOT, 'data');
const HISTORY_PATH = path.join(DATA_DIR, 'history.json');
fs.mkdirSync(DATA_DIR, { recursive: true });
let history = {};
try { history = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')); } catch { history = {}; }
const HISTORY_TTL_MS = 14 * 24 * 60 * 60 * 1000;
function getHistory(number) {
  const entry = history[number];
  if (!entry || Date.now() - entry.updatedAt > HISTORY_TTL_MS) return [];
  return entry.turns || [];
}
function saveHistory(number, turns) {
  history[number] = { updatedAt: Date.now(), turns: turns.slice(-20) };
  try { fs.writeFileSync(HISTORY_PATH, JSON.stringify(history)); } catch {}
}

// ---- model call --------------------------------------------------------
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: { type: 'STRING' },
    handoff: { type: 'BOOLEAN' },
    quote: {
      type: 'OBJECT',
      properties: {
        ready: { type: 'BOOLEAN' },
        customer_name: { type: 'STRING' },
        phone: { type: 'STRING' },
        items: { type: 'STRING' },
        notes: { type: 'STRING' },
      },
    },
  },
  required: ['reply', 'handoff'],
};

// Key file fallback for the Windows package: last non-comment line of gemini-key.txt.
export function readKeyFile() {
  try {
    const raw = fs.readFileSync(path.resolve(ROOT, 'gemini-key.txt'), 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/).map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'));
    const last = lines.length ? lines[lines.length - 1] : '';
    return last.replace(/^["']|["']$/g, '').trim();
  } catch { return ''; }
}

// ---- optional n8n brain -------------------------------------------------
// When config.n8nWebhookUrl is set, each inbound message is sent to the n8n
// workflow, which builds the Gemini request and returns { reply, handoff, quote }.
// If n8n is unreachable, slow or answers badly, we fall back to the local
// Gemini path below so the bot still replies.
async function askN8n({ text, number, pushName, config }) {
  const url = config.n8nWebhookUrl || process.env.N8N_WEBHOOK_URL || '';
  if (!url) return null;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, number, pushName, history: getHistory(number) }),
      signal: AbortSignal.timeout(Number(config.n8nTimeoutMs || 15000)),
    });
  } catch { return null; }
  if (!res.ok) return null;
  let data;
  try { data = await res.json(); } catch { return null; }
  const reply = String(data.reply || '').trim();
  if (!reply) return null;
  // n8n answered, but its own model call failed: let the local Gemini path take over
  // instead of sending the bare handoff line to every customer.
  if (data.reason === 'n8n_fallback') return null;
  const guard = priceGuard(reply);
  if (!guard.ok) return { text: HANDOFF_TEXT, needsHuman: true, blocked: true, reason: `price_guard:${guard.blockedNumber}` };
  saveHistory(number, [...getHistory(number), { role: 'user', parts: [{ text }] }, { role: 'model', parts: [{ text: reply }] }]);
  return { text: reply, needsHuman: data.handoff === true || !!data.quote, quote: data.quote || null, reason: 'n8n' };
}

export async function generateReply({ text, number, pushName, config }) {
  const viaN8n = await askN8n({ text, number, pushName, config });
  if (viaN8n) return viaN8n;

  const apiKey = process.env[config.geminiApiKeyEnv || 'GEMINI_API_KEY'] || readKeyFile();
  if (!apiKey) return { text: HANDOFF_TEXT, needsHuman: true, reason: 'no_api_key' };

  const model = config.geminiModel || 'gemini-3.5-flash-lite';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const contents = [...getHistory(number), { role: 'user', parts: [{ text }] }];

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM }] },
        contents,
        generationConfig: { temperature: 0.4, maxOutputTokens: 800, responseMimeType: 'application/json', responseSchema: SCHEMA },
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    return { text: HANDOFF_TEXT, needsHuman: true, reason: `network_${e.name || 'error'}` };
  }
  if (!res.ok) return { text: HANDOFF_TEXT, needsHuman: true, reason: `http_${res.status}` };

  let data;
  try { data = await res.json(); } catch { return { text: HANDOFF_TEXT, needsHuman: true, reason: 'bad_json' }; }
  const raw = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  let out;
  try { out = JSON.parse(raw); } catch { out = { reply: raw, handoff: false }; }

  const reply = String(out.reply || '').trim();
  if (!reply) return { text: HANDOFF_TEXT, needsHuman: true, reason: 'empty_reply' };

  const guard = priceGuard(reply);
  if (!guard.ok) return { text: HANDOFF_TEXT, needsHuman: true, blocked: true, reason: `price_guard:${guard.blockedNumber}` };

  saveHistory(number, [...getHistory(number), { role: 'user', parts: [{ text }] }, { role: 'model', parts: [{ text: reply }] }]);

  const quote = out.quote && out.quote.ready ? out.quote : null;
  return { text: reply, needsHuman: out.handoff === true || !!quote, quote, reason: out.handoff === true ? 'model_handoff' : 'ok' };
}
