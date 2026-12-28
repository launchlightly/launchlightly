// A small OpenID Connect provider for tests: discovery, authorize (signs in whoever the
// test says, at once), token (checks the client secret and PKCE) and JWKS.
import { createServer } from 'node:http';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

export function startOidc({ port = 8798, clientId = 'launchlightly-test', clientSecret = 'test-client-secret' } = {}) {
  const issuer = `http://127.0.0.1:${port}`;
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map();
  const state = { next: null };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const sign = (claims, key = privateKey) => {
    const data = `${b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64(claims)}`;
    return `${data}.${createSign('RSA-SHA256').update(data).sign(key).toString('base64url')}`;
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, issuer);
    const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'] });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] });
    if (url.pathname === '/authorize') {
      const q = url.searchParams;
      if (q.get('client_id') !== clientId || q.get('code_challenge_method') !== 'S256') return json(400, { error: 'invalid_request' });
      const code = randomBytes(8).toString('hex');
      codes.set(code, { user: state.next, nonce: q.get('nonce'), challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
      const back = new URL(q.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.get('state'));
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const form = new URLSearchParams(raw);
      const entry = codes.get(form.get('code'));
      codes.delete(form.get('code'));
      if (!entry || form.get('client_id') !== clientId || form.get('client_secret') !== clientSecret) return json(400, { error: 'invalid_grant' });
      const verifier = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      if (verifier !== entry.challenge || form.get('redirect_uri') !== entry.redirect) return json(400, { error: 'invalid_grant', error_description: 'PKCE or redirect mismatch' });
      const u = entry.user;
      const claims = { iss: issuer, aud: clientId, sub: u.sub, email: u.email, email_verified: u.verified !== false, name: u.name, nonce: entry.nonce,
        iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300 };
      return json(200, { access_token: 'x', token_type: 'Bearer', id_token: sign(claims, u.forged ? other.privateKey : privateKey) });
    }
    json(404, { error: 'not_found' });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, issuer, state })));
}
