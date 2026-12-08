import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers,
} from 'baileys';
import { generateReply, HANDOFF_TEXT, readKeyFile } from './reply.js';
import { shouldReply, senderNumber, digitsOnly } from './gate.js';
import { usePgAuthState } from './auth-pg.js';
import http from 'node:http';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const DEFAULTS = {
  authDir: './auth',
  logDir: './logs',
  pairingNumber: '',
  testMode: true,
  testAllowlist: [],
  replyToAllInLiveMode: true,
  handoffNumber: '',
  forwardHandoffs: false,
  geminiModel: 'gemini-3.5-flash-lite',
  geminiApiKeyEnv: 'GEMINI_API_KEY',
  maxReplyChars: 900,
  seenFile: './logs/seen.json',
};

const configPath = process.env.CONFIG_PATH || path.resolve(ROOT, 'config.json');
if (!fs.existsSync(configPath)) {
  console.error(`missing config: ${configPath} (copy config.example.json to config.json and fill it in)`);
  process.exit(1);
}
const config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(configPath, 'utf8')) };

const authDir = path.resolve(ROOT, config.authDir);
const logDir = path.resolve(ROOT, config.logDir);
const seenPath = path.resolve(ROOT, config.seenFile);
fs.mkdirSync(authDir, { recursive: true });
fs.mkdirSync(logDir, { recursive: true });

function log(entry) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
  console.log(line);
  try {
    const file = path.join(logDir, `bot-${new Date().toISOString().slice(0, 10)}.jsonl`);
    fs.appendFileSync(file, line + '\n');
  } catch (e) {
    console.error('log write failed', e);
  }
}

// Tiny HTTP endpoint so a free host (Render) keeps the service awake and can health-check it.
const PORT = Number(process.env.PORT || 0);
if (PORT) {
  http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('wa-bot ok\n');
  }).listen(PORT, () => log({ event: 'http_listening', port: PORT }));
}

let seen = new Set();
try { seen = new Set(JSON.parse(fs.readFileSync(seenPath, 'utf8'))); } catch {}
function alreadySeen(id) {
  if (!id) return false;
  if (seen.has(id)) return true;
  seen.add(id);
  if (seen.size > 2000) seen = new Set([...seen].slice(-1500));
  try { fs.writeFileSync(seenPath, JSON.stringify([...seen])); } catch {}
  return false;
}

function extractText(msg) {
  if (!msg) return '';
  const m = msg.ephemeralMessage?.message
    || msg.viewOnceMessage?.message
    || msg.viewOnceMessageV2?.message
    || msg.documentWithCaptionMessage?.message
    || msg;
  return m.conversation
    || m.extendedTextMessage?.text
    || m.imageMessage?.caption
    || m.videoMessage?.caption
    || m.documentMessage?.caption
    || m.buttonsResponseMessage?.selectedDisplayText
    || m.listResponseMessage?.title
    || m.templateButtonReplyMessage?.selectedDisplayText
    || '';
}

function isIgnorable(msg) {
  if (!msg) return true;
  const m = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg.viewOnceMessageV2?.message || msg;
  return Boolean(
    m.protocolMessage
    || m.senderKeyDistributionMessage
    || m.reactionMessage
    || m.pollUpdateMessage
    || m.messageContextInfo === undefined && false
  );
}

async function handleMessage(sock, m) {
  const jid = m.key?.remoteJid;
  if (!jid || m.key?.fromMe) return;
  if (!m.message) return;
  if (isIgnorable(m.message)) return;

  const number = senderNumber(jid);
  const gate = shouldReply({ jid, number, config });
  if (!gate.ok) {
    log({ event: 'skip', number, reason: gate.reason });
    return;
  }

  const text = extractText(m.message).trim();
  if (!text) {
    log({ event: 'skip', number, reason: 'no_text' });
    return;
  }

  if (alreadySeen(m.key.id)) {
    log({ event: 'skip', number, reason: 'duplicate', id: m.key.id });
    return;
  }

  log({ event: 'inbound', number, name: m.pushName || '', text });

  await sock.sendPresenceUpdate('composing', jid).catch(() => {});
  let out;
  try {
    out = await generateReply({ text, number, pushName: m.pushName || '', config });
  } catch (e) {
    log({ event: 'reply_error', number, error: String(e) });
    out = { text: HANDOFF_TEXT, needsHuman: true, reason: 'exception' };
  }
  await sock.sendPresenceUpdate('paused', jid).catch(() => {});

  let body = out.blocked ? HANDOFF_TEXT : (out.text || '').trim();
  if (!body) body = HANDOFF_TEXT;
  if (body.length > config.maxReplyChars) body = body.slice(0, config.maxReplyChars);

  try {
    await sock.sendMessage(jid, { text: body }, { quoted: m });
    log({ event: 'replied', number, out: body, needsHuman: !!out.needsHuman, reason: out.reason || '' });
  } catch (e) {
    log({ event: 'send_failed', number, error: String(e) });
  }

  if (out.needsHuman && config.forwardHandoffs && config.handoffNumber) {
    const handoffJid = `${digitsOnly(config.handoffNumber)}@s.whatsapp.net`;
    try {
      await sock.sendMessage(handoffJid, { text: `تحويل من ${number}:\n${text}\n\nرد البوت: ${body}` });
      log({ event: 'handoff_forwarded', number, to: digitsOnly(config.handoffNumber) });
    } catch (e) {
      log({ event: 'handoff_failed', error: String(e) });
    }
  }
}

let attempts = 0;
let unpairedRetries = 0;

// A fresh socket is not ready to take a pairing request the instant it is created:
// asking too early fails with "Connection Closed" and the socket then drops as logged out.
// So the request waits for the first QR event and retries a few times.
function makePairingRequester(sock, target) {
  let requested = false;
  const request = async () => {
    if (requested || !target) return;
    requested = true;
    for (let i = 0; i < 8; i += 1) {
      try {
        const code = await sock.requestPairingCode(target);
        fs.writeFileSync(path.join(logDir, 'pairing-code.txt'), `${target} ${code}\n`);
        log({ event: 'pairing_code', number: target, code });
        console.log(`\n=== PAIRING CODE: ${code} ===  enter it on the phone for +${target}\n`);
        return true;
      } catch (e) {
        log({ event: 'pairing_retry', attempt: i + 1, error: String(e) });
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    log({ event: 'pairing_failed_all', number: target });
    requested = false;
    return false;
  };
  return request;
}

async function start() {
  const usePg = Boolean(process.env.DATABASE_URL);
  const { state, saveCreds } = usePg
    ? await usePgAuthState(process.env.DATABASE_URL)
    : await useMultiFileAuthState(authDir);
  const { version } = await fetchLatestBaileysVersion();
  log({ event: 'starting', geminiKey: process.env.GEMINI_API_KEY ? 'env' : (readKeyFile() ? 'gemini-key.txt' : 'MISSING'), authStore: usePg ? 'postgres' : 'files', authDir: usePg ? null : authDir, registered: !!state.creds.registered, version: version.join('.') });

  const sock = makeWASocket({
    auth: state,
    version,
    browser: Browsers.ubuntu('Chrome'),
    syncFullHistory: false,
    markOnlineOnConnect: false,
    generateHighQualityLinkPreview: false,
  });

  sock.ev.on('creds.update', saveCreds);

  const pairingTarget = digitsOnly(config.pairingNumber);
  const requestPairingCodeRetry = makePairingRequester(sock, pairingTarget);


  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      log({ event: 'qr_received_ignored', note: 'pairing-code mode, QR not used' });
      if (!state.creds.registered) requestPairingCodeRetry();
    }
    if (connection === 'open') {
      attempts = 0;
      log({ event: 'connected', user: sock.user?.id || '' });
    }
    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      log({ event: 'connection_closed', statusCode, loggedOut });
      if (loggedOut) {
        if (!state.creds.registered && unpairedRetries < 3) {
          unpairedRetries += 1;
          log({ event: 'logged_out_unpaired', action: 'wiping auth and asking for a fresh pairing code', attempt: unpairedRetries });
          try { fs.rmSync(authDir, { recursive: true, force: true }); } catch {}
          setTimeout(() => start().catch((e) => log({ event: 'restart_failed', error: String(e) })), 2000);
          return;
        }
        log({ event: 'logged_out', action: 'auth folder is dead, delete it and re-pair' });
        process.exit(2);
      }
      const delay = Math.min(60000, 3000 * Math.pow(2, Math.min(attempts++, 4)));
      log({ event: 'reconnect_scheduled', delayMs: delay });
      setTimeout(() => start().catch((e) => log({ event: 'restart_failed', error: String(e) })), delay);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages || []) {
      try { await handleMessage(sock, m); } catch (e) { log({ event: 'handler_error', error: String(e) }); }
    }
  });

  return sock;
}

process.on('unhandledRejection', (e) => log({ event: 'unhandled_rejection', error: String(e) }));
process.on('SIGTERM', () => { log({ event: 'sigterm' }); process.exit(0); });
process.on('SIGINT', () => { log({ event: 'sigint' }); process.exit(0); });

start().catch((e) => {
  log({ event: 'start_failed', error: String(e) });
  process.exit(1);
});
