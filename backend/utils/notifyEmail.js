// One sender for RadAssist email. Azure Communication Services, resource radassist-acs.
// The connection string is ACS_CONNECTION_STRING in backend/.env. It is never defaulted or guessed.
// Digests, urgent mail, patient mail, and the agent notify tool all send through here.

const EMAIL_TIMEOUT_MS = 45_000;
const DEFAULT_SENDER = 'DoNotReply@bea841cf-6a1c-4660-8978-566871702bb6.azurecomm.net';

const senderAddress = () => String(process.env.ACS_SENDER_ADDRESS || '').trim() || DEFAULT_SENDER;
const emailConfigured = () => Boolean(String(process.env.ACS_CONNECTION_STRING || '').trim());

// Replaced by the tests, so no real email is sent from them.
let emailClientFactory = (connectionString) => {
  const { EmailClient } = require('@azure/communication-email');
  return new EmailClient(connectionString);
};

function _setEmailClientFactory(factory) {
  emailClientFactory = factory;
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

  const client = emailClientFactory(process.env.ACS_CONNECTION_STRING.trim());
  const poller = await client.beginSend({
    senderAddress: senderAddress(),
    content: { subject, plainText: text },
    recipients: { to: [{ address }] },
  });
  const result = await Promise.race([
    poller.pollUntilDone(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Azure Communication Services did not finish in time.')), EMAIL_TIMEOUT_MS).unref()),
  ]);
  const status = String(result?.status || '');
  if (status && status !== 'Succeeded') {
    throw new Error(`Azure Communication Services email ${status}${result?.error?.message ? `: ${result.error.message}` : ''}`);
  }
  return { messageId: String(result?.id || ''), status: status || 'Succeeded' };
}

module.exports = {
  sendPlainEmail,
  emailConfigured,
  senderAddress,
  _setEmailClientFactory,
};
