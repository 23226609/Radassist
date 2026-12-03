// One sender for RadAssist email. Azure Communication Services, resource radassist-acs.
// The connection string is ACS_CONNECTION_STRING in backend/.env. It is never defaulted or guessed.
// Digests, urgent mail, patient mail, and the agent notify tool all send through here.

const EMAIL_TIMEOUT_MS = 45_000;
const DEFAULT_SENDER = 'DoNotReply@bea841cf-6a1c-4660-8978-566871702bb6.azurecomm.net';

const senderAddress = () => String(process.env.ACS_SENDER_ADDRESS || '').trim() || DEFAULT_SENDER;
const emailConfigured = () => Boolean(String(process.env.ACS_CONNECTION_STRING || '').trim());

// Replaced by the tests, so no real email is sent from them.
let cachedConn = '';
let cachedClient = null;
let customFactory = null;

function defaultEmailClientFactory(connectionString) {
  if (cachedClient && cachedConn === connectionString) return cachedClient;
  const { EmailClient } = require('@azure/communication-email');
  cachedConn = connectionString;
  cachedClient = new EmailClient(connectionString);
  return cachedClient;
}

function _setEmailClientFactory(factory) {
  customFactory = factory;
  cachedConn = '';
  cachedClient = null;
}

/**
 * Send one plain-text email. Throws if the service is not set up or the send fails.
 * @param {{ to: string, subject: string, text: string }} message
 * @returns {Promise<{ messageId: string, status: string }>}
 */
async function sendPlainEmail({ to, subject, text }) {
  if (!emailConfigured()) {
    throw new Error('Email is not available: the email service is not set up (ACS_CONNECTION_STRING).');
  }
  const address = String(to || '').trim();
  if (!address) throw new Error('Email is not available: there is no recipient.');

  const conn = process.env.ACS_CONNECTION_STRING.trim();
  const client = (customFactory || defaultEmailClientFactory)(conn);
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Azure Communication Services did not finish in time.')), EMAIL_TIMEOUT_MS);
    if (timer.unref) timer.unref();
  });
  let poller;
  try {
    const result = await Promise.race([
      (async () => {
        poller = await client.beginSend({
          senderAddress: senderAddress(),
          content: { subject, plainText: text },
          recipients: { to: [{ address }] },
        });
        return poller.pollUntilDone();
      })(),
      timeoutPromise,
    ]);
    const status = String(result?.status || '');
    if (status && status !== 'Succeeded') {
      throw new Error(`Azure Communication Services email ${status}${result?.error?.message ? `: ${result.error.message}` : ''}`);
    }
    return { messageId: String(result?.id || ''), status: status || 'Succeeded' };
  } catch (err) {
    if (poller && typeof poller.stopPolling === 'function') {
      try { poller.stopPolling(); } catch { /* ignore */ }
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = {
  sendPlainEmail,
  emailConfigured,
  senderAddress,
  _setEmailClientFactory,
};
