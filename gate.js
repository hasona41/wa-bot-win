// Decide whether an inbound message should get a bot reply.
// Phase 1 (testMode true): only numbers in testAllowlist are answered.
// Phase 2 (testMode false): every inbound DM is answered, per replyToAllInLiveMode.

export function digitsOnly(value) {
  return String(value || '').replace(/[^0-9]/g, '');
}

export function senderNumber(jid) {
  // 201234567890:12@s.whatsapp.net -> 201234567890
  return digitsOnly(String(jid || '').split('@')[0].split(':')[0]);
}

export function shouldReply({ jid, number, config }) {
  if (!jid || !number) return { ok: false, reason: 'no_sender' };
  if (jid === 'status@broadcast') return { ok: false, reason: 'status' };
  if (jid.endsWith('@g.us')) return { ok: false, reason: 'group' };
  if (jid.endsWith('@broadcast')) return { ok: false, reason: 'broadcast' };
  if (jid.endsWith('@newsletter')) return { ok: false, reason: 'newsletter' };

  if (config.testMode) {
    const allow = (config.testAllowlist || []).map(digitsOnly).filter(Boolean);
    if (!allow.includes(digitsOnly(number))) {
      return { ok: false, reason: 'not_in_test_allowlist' };
    }
    return { ok: true, reason: 'test_allowlist' };
  }

  if (config.replyToAllInLiveMode === false) return { ok: false, reason: 'live_mode_replies_disabled' };
  return { ok: true, reason: 'live' };
}
