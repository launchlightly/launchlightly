// HTTPS in front of the local LaunchLightly, because parts of the Terraform provider always
// call https://. Usage: node tls-proxy.mjs <cert.pem> <key.pem> [port]
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { request } from 'node:http';

const [cert, key, port = '8443'] = process.argv.slice(2);
createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
  const up = request({ host: '127.0.0.1', port: 8787, method: req.method, path: req.url, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('error', () => { res.writeHead(502); res.end(); });
  req.pipe(up);
}).listen(Number(port), '127.0.0.1', () => console.log(`TLS proxy on https://127.0.0.1:${port}`));
