import net from 'node:net';
import tls from 'node:tls';
import { createHmac } from 'node:crypto';

const DEFAULT_TIMEOUT_MS = 4500;
const MAX_LINES = 50;

function cleanHost(host) {
  return String(host || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/$/, '');
}

function readSmtpResponse(socket, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let buffer = '';
    let statusCode = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ code: statusCode, raw: buffer, timedOut: true });
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('end', onEnd);
    };

    const tryFinish = () => {
      const lines = buffer.split(/\r?\n/).filter(Boolean).slice(0, MAX_LINES);
      if (lines.length === 0) return;

      const lastLine = lines[lines.length - 1];
      const match = /^(\d{3})([\s-])/.exec(lastLine);
      if (!match) return;

      statusCode = Number(match[1]);
      if (match[2] !== ' ') return;

      if (settled) return;
      settled = true;
      cleanup();
      resolve({ code: statusCode, raw: lines.join('\n') });
    };

    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      tryFinish();
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ code: statusCode, raw: `${buffer}\nSocket error: ${err.message}` });
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ code: statusCode, raw: buffer || 'Socket ended without SMTP response' });
    };

    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('end', onEnd);
  });
}

function writeLine(socket, line) {
  socket.write(`${line}\r\n`);
}

function is2xx(code) {
  return code >= 200 && code < 300;
}

function is3xx(code) {
  return code >= 300 && code < 400;
}

function connectSocket({ host, port, protocol, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const opts = { host, port, servername: host };

    const socket =
      protocol === 'ssl'
        ? tls.connect(opts, () => resolve(socket))
        : net.connect(opts, () => resolve(socket));

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => {
      socket.destroy(new Error('Connection timed out'));
    });

    socket.on('error', reject);
  });
}

async function runAuth(socket, authMethod, username, password) {
  if (authMethod === 'PLAIN') {
    const auth = Buffer.from(`\0${username}\0${password}`).toString('base64');
    writeLine(socket, `AUTH PLAIN ${auth}`);
    return readSmtpResponse(socket);
  }

  if (authMethod === 'LOGIN') {
    writeLine(socket, 'AUTH LOGIN');
    let resp = await readSmtpResponse(socket);
    if (!is3xx(resp.code)) return resp;

    writeLine(socket, Buffer.from(username).toString('base64'));
    resp = await readSmtpResponse(socket);
    if (!is3xx(resp.code)) return resp;

    writeLine(socket, Buffer.from(password).toString('base64'));
    return readSmtpResponse(socket);
  }

  if (authMethod === 'CRAM-MD5') {
    writeLine(socket, 'AUTH CRAM-MD5');
    const challengeResp = await readSmtpResponse(socket);
    if (!is3xx(challengeResp.code)) return challengeResp;

    const firstLine = challengeResp.raw.split(/\r?\n/).find(Boolean) || '';
    const challengeBase64 = firstLine.slice(4).trim();
    const challenge = Buffer.from(challengeBase64, 'base64');

    const hmac = createHmac('md5', password).update(challenge).digest('hex');

    const auth = Buffer.from(`${username} ${hmac}`).toString('base64');
    writeLine(socket, auth);
    return readSmtpResponse(socket);
  }

  const fallback = Buffer.from(`${username}\0${username}\0${password}`).toString('base64');
  writeLine(socket, `AUTH ${authMethod} ${fallback}`);
  return readSmtpResponse(socket);
}

function buildAttempts(forcedPort) {
  if (forcedPort) {
    const order =
      forcedPort === 465
        ? ['ssl', 'tls', 'none']
        : ['tls', 'none', 'ssl'];

    return order.flatMap((enc) => [
      {
        port: forcedPort,
        encryption: enc,
        protocol: enc === 'ssl' ? 'ssl' : 'tcp',
        authMethod: 'LOGIN',
      },
      {
        port: forcedPort,
        encryption: enc,
        protocol: enc === 'ssl' ? 'ssl' : 'tcp',
        authMethod: 'PLAIN',
      },
    ]);
  }

  return [
    { port: 587, encryption: 'tls', protocol: 'tcp', authMethod: 'LOGIN' },
    { port: 587, encryption: 'tls', protocol: 'tcp', authMethod: 'PLAIN' },
    { port: 465, encryption: 'ssl', protocol: 'ssl', authMethod: 'LOGIN' },
    { port: 465, encryption: 'ssl', protocol: 'ssl', authMethod: 'PLAIN' },
    { port: 2525, encryption: 'tls', protocol: 'tcp', authMethod: 'LOGIN' },
    { port: 2525, encryption: 'tls', protocol: 'tcp', authMethod: 'PLAIN' },
    { port: 25, encryption: 'none', protocol: 'tcp', authMethod: 'LOGIN' },
    { port: 25, encryption: 'none', protocol: 'tcp', authMethod: 'PLAIN' },
  ];
}

async function tryConnection({ host, username, password, testEmail, attempt, timeoutMs }) {
  let socket;
  try {
    socket = await connectSocket({
      host,
      port: attempt.port,
      protocol: attempt.protocol,
      timeoutMs,
    });

    let response = await readSmtpResponse(socket, timeoutMs);
    if (!is2xx(response.code)) return { success: false, message: `Greeting failed: ${response.raw}` };

    writeLine(socket, 'EHLO vercel-smtp-test');
    response = await readSmtpResponse(socket, timeoutMs);
    if (!is2xx(response.code)) return { success: false, message: `EHLO failed: ${response.raw}` };

    if (attempt.protocol === 'tcp' && /STARTTLS/i.test(response.raw) && attempt.encryption === 'tls') {
      writeLine(socket, 'STARTTLS');
      response = await readSmtpResponse(socket, timeoutMs);
      if (!is2xx(response.code)) return { success: false, message: `STARTTLS refused: ${response.raw}` };

      await new Promise((resolve, reject) => {
        socket.once('error', reject);
        socket = tls.connect({ socket, servername: host }, () => {
          socket.off('error', reject);
          resolve();
        });
      });

      writeLine(socket, 'EHLO vercel-smtp-test');
      response = await readSmtpResponse(socket, timeoutMs);
      if (!is2xx(response.code)) {
        return { success: false, message: `EHLO after STARTTLS failed: ${response.raw}` };
      }
    }

    const authResponse = await runAuth(socket, attempt.authMethod, username, password);
    if (![235, 250, 503].includes(authResponse.code)) {
      return { success: false, message: `Auth failed: ${authResponse.raw}` };
    }

    writeLine(socket, `MAIL FROM:<${username}>`);
    response = await readSmtpResponse(socket, timeoutMs);
    if (!is2xx(response.code)) return { success: false, message: `MAIL FROM failed: ${response.raw}` };

    writeLine(socket, `RCPT TO:<${testEmail}>`);
    response = await readSmtpResponse(socket, timeoutMs);
    if (!is2xx(response.code)) return { success: false, message: `RCPT TO failed: ${response.raw}` };

    writeLine(socket, 'DATA');
    response = await readSmtpResponse(socket, timeoutMs);
    if (!is3xx(response.code)) return { success: false, message: `DATA failed: ${response.raw}` };

    const safeHost = host.replace(/[^a-z0-9.-]/gi, '');
    const now = new Date().toUTCString();
    const messageId = `<smtp-test-${Date.now()}@${safeHost}>`;

    socket.write(
      [
        `Date: ${now}`,
        `From: <${username}>`,
        `To: <${testEmail}>`,
        `Message-ID: ${messageId}`,
        'Subject: SMTP Test from Vercel',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        'This is a test email generated by the Vercel SMTP test tool.',
        '.',
      ].join('\r\n')
    );

    response = await readSmtpResponse(socket, timeoutMs);
    if (!is2xx(response.code)) {
      return { success: false, message: `Email send failed: ${response.raw}` };
    }

    writeLine(socket, 'QUIT');
    return { success: true, message: 'SMTP auth and test email succeeded.' };
  } catch (err) {
    return { success: false, message: err.message };
  } finally {
    if (socket && !socket.destroyed) socket.destroy();
  }
}

async function testSmtpQuick({ host, username, password, testEmail, forcedPort }) {
  const attempts = buildAttempts(forcedPort ? Number(forcedPort) : undefined);
  let lastMessage = 'No SMTP combination succeeded.';

  for (let i = 0; i < attempts.length; i += 1) {
    const current = attempts[i];
    const attemptRes = await tryConnection({
      host,
      username,
      password,
      testEmail,
      attempt: current,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });

    if (attemptRes.success) {
      return {
        success: true,
        attemptsTested: i + 1,
        port: current.port,
        encryption: current.encryption,
        authMethod: current.authMethod,
        message: attemptRes.message,
      };
    }

    if (attemptRes.message) lastMessage = attemptRes.message;
  }

  return {
    success: false,
    attemptsTested: attempts.length,
    message: lastMessage,
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const { host, username, password, testEmail, forcedPort } = req.body || {};

  if (!host || !username || !password || !testEmail) {
    return res.status(400).json({
      success: false,
      error: 'host, username, password and testEmail are required.',
    });
  }

  const cleanedHost = cleanHost(host);

  const result = await testSmtpQuick({
    host: cleanedHost,
    username,
    password,
    testEmail,
    forcedPort,
  });

  const warning =
    'Note: On Vercel, direct SMTP over ports like 25/465/587 can be blocked in some plans/regions.';

  return res.status(200).json({ ...result, warning });
}
