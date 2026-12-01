'use strict';

const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const runtime = require('../lib/classes/runtime');
const utils = require('../lib/utils.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function request(target, method, requestPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const options = { method, path: requestPath, headers: { ...headers } };
    if (typeof target === 'number') {
      options.host = '127.0.0.1';
      options.port = target;
    } else {
      options.socketPath = target;
    }
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request(options, res => {
      let data = '';
      res.on('data', chunk => (data += chunk));
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const basicAuth = { Authorization: 'Basic ' + Buffer.from('u:p').toString('base64') };

async function waitListening(server) {
  if (server.httpServer.listening) return;
  await new Promise(resolve => server.httpServer.once('listening', resolve));
}

async function closeServers() {
  for (const server of Object.values(runtime.servers)) {
    if (server.httpServer && server.httpServer.listening) {
      await new Promise(resolve => server.httpServer.close(resolve));
    }
  }
  runtime.servers = {};
}

describe('trigger servers (general.servers)', () => {
  let basicPort;
  let keyPort;

  beforeAll(async () => {
    basicPort = await freePort();
    keyPort = await freePort();
    runtime.servers = {};
    runtime.config = {
      general: {
        servers: [
          { id: 'basic', port: basicPort, endpoint: '/basic', users: [{ user: 'u', password: 'p' }] },
          { id: 'key', port: keyPort, endpoint: '/key', apikey: 'K' }
        ]
      }
    };
    await utils.loadServers();
    runtime.servers.basic.router.get('/x', (req, res) => res.send({ ok: 'basic' }));
    runtime.servers.key.router.get('/x', (req, res) => res.send({ ok: 'key' }));
    runtime.servers.key.router.post('/x', (req, res) => res.send({ body: req.body }));
    await waitListening(runtime.servers.basic);
    await waitListening(runtime.servers.key);
  });
  afterAll(closeServers);

  test('each server only requires its own authentication', async () => {
    expect((await request(keyPort, 'GET', '/key/x', { headers: { 'x-api-key': 'K' } })).status).toBe(200);
    expect((await request(basicPort, 'GET', '/basic/x', { headers: basicAuth })).status).toBe(200);
  });

  test('each server rejects requests without valid credentials', async () => {
    expect((await request(keyPort, 'GET', '/key/x')).status).toBe(401);
    expect((await request(keyPort, 'GET', '/key/x', { headers: { 'x-api-key': 'wrong' } })).status).toBe(401);
    expect((await request(basicPort, 'GET', '/basic/x')).status).toBe(401);
  });

  test('the api key is also accepted in the query', async () => {
    expect((await request(keyPort, 'GET', '/key/x?api_key=K')).status).toBe(200);
    expect((await request(keyPort, 'GET', '/key/x?api_key=no')).status).toBe(401);
  });

  test('the endpoints of a server are not served on the port of another one', async () => {
    const res = await request(basicPort, 'GET', '/key/x', { headers: { ...basicAuth, 'x-api-key': 'K' } });
    expect(res.status).toBe(404);
  });

  test('JSON bodies are parsed and malformed ones answer a JSON 400', async () => {
    const ok = await request(keyPort, 'POST', '/key/x', { headers: { 'x-api-key': 'K' }, body: '{"a":1}' });
    expect(JSON.parse(ok.text)).toEqual({ body: { a: 1 } });
    const bad = await request(keyPort, 'POST', '/key/x', { headers: { 'x-api-key': 'K' }, body: '{' });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.text).error).toBeDefined();
  });
});

describe('trigger servers config validation', () => {
  afterEach(closeServers);

  test('duplicated ids or ports are rejected', async () => {
    runtime.config = {
      general: {
        servers: [
          { id: 'a', port: 1, endpoint: '/a' },
          { id: 'a', port: 2, endpoint: '/b' }
        ]
      }
    };
    await expect(utils.loadServers()).rejects.toThrow('server id duplicated: a');

    runtime.config = {
      general: {
        servers: [
          { id: 'a', port: 1, endpoint: '/a' },
          { id: 'b', port: 1, endpoint: '/b' }
        ]
      }
    };
    await expect(utils.loadServers()).rejects.toThrow('server port duplicated');
  });

  test('several unix socket servers are allowed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runnerty-sock-'));
    try {
      runtime.config = {
        general: {
          servers: [
            { id: 's1', unix_socket: path.join(dir, 's1.sock'), endpoint: '/s1' },
            { id: 's2', unix_socket: path.join(dir, 's2.sock'), endpoint: '/s2' }
          ]
        }
      };
      await utils.loadServers();
      runtime.servers.s2.router.get('/x', (req, res) => res.send({ ok: 's2' }));
      await waitListening(runtime.servers.s2);
      const res = await request(path.join(dir, 's2.sock'), 'GET', '/s2/x');
      expect(res.status).toBe(200);
    } finally {
      await closeServers();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('TLS configuration', () => {
  afterEach(closeServers);

  function isListening(port) {
    return new Promise(resolve => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => resolve(false));
    });
  }

  test('a trigger server with ssl but without key or cert is rejected and no port is opened', async () => {
    const plainPort = await freePort();
    const tlsPort = await freePort();
    runtime.servers = {};
    runtime.config = {
      general: {
        servers: [
          { id: 'plain', port: plainPort, endpoint: '/plain' },
          { id: 'tls', port: tlsPort, endpoint: '/tls', ssl: true, cert: '/tmp/cert.pem' }
        ]
      }
    };
    await expect(utils.loadServers()).rejects.toThrow('server tls: ssl is enabled but key, cert and port are required');
    expect(await isListening(tlsPort)).toBe(false);
    expect(await isListening(plainPort)).toBe(false);
  });

  test('the API with ssl but without key or cert is not started', async () => {
    const startApi = require('../ws-api/ws-api.js');
    const port = await freePort();
    runtime.config = { general: { api: { port, ssl: true, users: [{ user: 'a', password: 'b' }] } } };
    expect(() => startApi()).toThrow('general.api.ssl is enabled but key, cert and port are required');
    expect(await isListening(port)).toBe(false);
  });
});
