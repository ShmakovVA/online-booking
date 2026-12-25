import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';

const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
export const CLIENT_ID = 'test-client.apps.googleusercontent.com';

/**
Поддельный Google: страница выбора аккаунта, ключи и выпуск токенов, в том числе заведомо плохих.
*/
export async function startFakeGoogle() {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const foreign = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const google = { account: { sub: 'g-1', email: 'anna@example.com' } };
  google.token = (nonce, claims = {}, { header = {}, forged = false } = {}) => {
    const body = [
      b64({ alg: 'RS256', kid: 'k1', ...header }),
      b64({
        iss: 'https://accounts.google.com',
        aud: CLIENT_ID,
        exp: Math.floor(Date.now() / 1000) + 600,
        nonce,
        email_verified: true,
        ...google.account,
        ...claims,
      }),
    ].join('.');
    return `${body}.${sign('RSA-SHA256', Buffer.from(body), (forged ? foreign : pair).privateKey).toString('base64url')}`;
  };
  const server = createServer((request, res) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/certs') {
      return res.end(
        JSON.stringify({ keys: [{ ...pair.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' }] }),
      );
    }
    // Firefox сам запрашивает /favicon.ico: это не вход
    if (url.pathname !== '/auth') return res.writeHead(404).end();
    const q = url.searchParams;
    google.lastRequest = Object.fromEntries(q);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<form method="post" action="${q.get('redirect_uri')}">
      <input type="hidden" name="state" value="${q.get('state')}">
      <input type="hidden" name="id_token" value="${google.token(q.get('nonce'))}">
      <button>Продолжить как ${google.account.email}</button></form>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  google.env = { GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_AUTH_URL: `${origin}/auth`, GOOGLE_CERTS_URL: `${origin}/certs` };
  google.stop = () => {
    server.close();
    server.closeAllConnections();
  };

  /**
  Вход без браузера: проходит поток целиком и оставляет cookie в клиенте.
  */
  google.signIn = async (client, options = {}) => {
    const start = await client.get('/auth/google?next=/my');
    const { searchParams } = new URL(start.headers.get('location'));
    const token = google.token(options.nonce ?? searchParams.get('nonce'), options.claims, options);
    return client.send(
      'POST',
      '/auth/google/callback',
      new URLSearchParams({ state: options.state ?? searchParams.get('state'), id_token: token }).toString(),
      { 'content-type': 'application/x-www-form-urlencoded' },
    );
  };
  return google;
}
