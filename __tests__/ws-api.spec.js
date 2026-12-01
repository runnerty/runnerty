'use strict';

const http = require('http');
const jwt = require('jsonwebtoken');
const runtime = require('../lib/classes/runtime');
const defaults = require('../lib/config/defaults.json');
const { pick } = require('../lib/utils.js');
const { createApp, normalizeBasePath, normalizeTrustProxy, urlForLog } = require('../ws-api/ws-api.js');

function makeFakePlan() {
  const calls = [];
  const proc = {
    id: 'P1',
    name: 'Process 1',
    status: 'end',
    retries: 0,
    internalField: 'must-not-be-exposed',
    isErrored: () => false,
    isEnded: () => true,
    isRunning: () => false
  };
  const erroredProc = {
    id: 'P2',
    name: 'Process 2',
    status: 'error',
    isErrored: () => true,
    start: jest.fn(() => Promise.resolve())
  };
  const stoppedProc = {
    id: 'P3',
    name: 'Process 3',
    status: 'stop',
    isEnded: () => false,
    isRunning: () => false,
    end: jest.fn(() => Promise.resolve())
  };
  const startProcesses = jest.fn(() => Promise.resolve());
  const chain = {
    id: 'C1',
    startProcesses,
    uId: 'C1_main',
    name: 'Chain 1',
    status: 'running',
    internalField: 'must-not-be-exposed',
    processes: [proc],
    getProcessById: id => ({ P1: proc, P2: erroredProc, P3: stoppedProc })[id]
  };
  const plan = {
    getAllChains: _pick => [pick(chain, _pick)],
    getChainsByStatus: (status, _pick) => (status === chain.status ? [pick(chain, _pick)] : []),
    getChainById: (chainId, uniqueId) => (chainId === 'C1' && uniqueId === 'C1_main' ? chain : undefined),
    forceQueueChain: (...args) => calls.push(['forceQueueChain', ...args]),
    stopChain: (chainId, uniqueId) => {
      if (chainId !== 'C1') throw new Error(`Chain not found: ID ${chainId}`);
      calls.push(['stopChain', chainId, uniqueId]);
    }
  };
  return { plan, calls, erroredProc, startProcesses };
}

async function startApi(apiOverrides = {}) {
  const { plan, calls, erroredProc, startProcesses } = makeFakePlan();
  runtime.plan = plan;
  const apiConfig = Object.assign(JSON.parse(JSON.stringify(defaults.general.api)), {
    users: [{ user: 'admin', password: 'pw' }],
    log_display_level: 'silent'
  });
  Object.assign(apiConfig, apiOverrides);
  const server = createApp(apiConfig).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const { port } = server.address();

  function request(method, path, { token, body, rawBody, headers: extraHeaders } = {}) {
    return new Promise((resolve, reject) => {
      const headers = { ...extraHeaders };
      let payload;
      if (rawBody !== undefined) {
        payload = rawBody;
        headers['Content-Type'] = 'application/json';
      } else if (body !== undefined) {
        payload = JSON.stringify(body);
        headers['Content-Type'] = 'application/json';
      }
      if (payload !== undefined) headers['Content-Length'] = Buffer.byteLength(payload);
      if (token) headers.Authorization = `Bearer ${token}`;

      const req = http.request({ host: '127.0.0.1', port, method, path, headers }, res => {
        let data = '';
        res.on('data', chunk => (data += chunk));
        res.on('end', () => {
          let json;
          try {
            json = data ? JSON.parse(data) : undefined;
          } catch (err) {
            json = undefined;
          }
          resolve({ status: res.statusCode, headers: res.headers, text: data, json });
        });
      });
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  async function login(prefix = '') {
    const res = await request('POST', `${prefix}/auth`, { body: { user: 'admin', password: 'pw' } });
    return res.json.token;
  }

  return {
    calls,
    erroredProc,
    startProcesses,
    request,
    login,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

describe('API - authentication (no basePath)', () => {
  let api;
  beforeAll(async () => {
    api = await startApi();
  });
  afterAll(() => api.close());

  test('POST /auth with valid credentials returns a token', async () => {
    const res = await api.request('POST', '/auth', { body: { user: 'admin', password: 'pw' } });
    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(typeof res.json.token).toBe('string');
  });

  test('POST /auth with a wrong password does not return a token', async () => {
    const res = await api.request('POST', '/auth', { body: { user: 'admin', password: 'nope' } });
    expect(res.json.success).toBe(false);
    expect(res.json.token).toBeUndefined();
  });

  test('GET /health does not require a token', async () => {
    const res = await api.request('GET', '/health');
    expect(res.status).toBe(200);
  });

  test('GET /chains without token is rejected', async () => {
    const res = await api.request('GET', '/chains');
    expect(res.status).toBe(401);
  });

  test('malformed JSON body without token never reaches the routes', async () => {
    const read = await api.request('GET', '/chains', { rawBody: '{' });
    const force = await api.request('POST', '/chain/forceStart/C1', { rawBody: '{' });
    const stop = await api.request('POST', '/chain/stop/C1/C1_main', { rawBody: '{' });

    expect(read.status).toBe(401);
    expect(force.status).toBe(401);
    expect(stop.status).toBe(401);
    expect(read.text).not.toContain('C1');
    expect(api.calls).toEqual([]);
  });

  test('a token signed with the placeholder secret "YOUR_SECRET" is rejected', async () => {
    const forged = jwt.sign({ user: 'attacker' }, 'YOUR_SECRET');
    const res = await api.request('GET', '/chains', { token: forged });
    expect(res.status).toBe(401);
  });

  test('a valid token gives access', async () => {
    const token = await api.login();
    const res = await api.request('GET', '/chains', { token });
    expect(res.status).toBe(200);
    expect(res.json[0].id).toBe('C1');
    expect(res.json[0].internalField).toBeUndefined();
  });

  test('malformed JSON body with a valid token returns a JSON 400 and does nothing', async () => {
    const token = await api.login();
    const res = await api.request('POST', '/chain/forceStart/C1', { token, rawBody: '{' });
    expect(res.status).toBe(400);
    expect(res.json).toBeDefined();
    expect(api.calls).toEqual([]);
  });
});

describe('API - authentication with basePath', () => {
  let api;
  beforeAll(async () => {
    api = await startApi({ basePath: '/runnerty/' });
  });
  afterAll(() => api.close());

  test('POST <basePath>/auth and GET <basePath>/health do not require a token', async () => {
    const auth = await api.request('POST', '/runnerty/auth', { body: { user: 'admin', password: 'pw' } });
    const health = await api.request('GET', '/runnerty/health');
    expect(auth.json.success).toBe(true);
    expect(health.status).toBe(200);
  });

  test('other routes under basePath require a token', async () => {
    const res = await api.request('GET', '/runnerty/chains');
    expect(res.status).toBe(401);

    const token = await api.login('/runnerty');
    const ok = await api.request('GET', '/runnerty/chains', { token });
    expect(ok.status).toBe(200);
  });
});

describe('API - secret and token expiration', () => {
  let api;
  beforeAll(async () => {
    api = await startApi({ secret: 'my-real-secret', token_expiration_time: 60 });
  });
  afterAll(() => api.close());

  test('tokens expire after token_expiration_time seconds', async () => {
    const token = await api.login();
    const decoded = jwt.decode(token);
    expect(decoded.exp - decoded.iat).toBe(60);
  });

  test('a token signed with the configured secret is accepted', async () => {
    const token = jwt.sign({ user: 'external' }, 'my-real-secret');
    const res = await api.request('GET', '/chains', { token });
    expect(res.status).toBe(200);
  });

  test('an expired token is rejected', async () => {
    const token = jwt.sign({ user: 'admin', exp: Math.floor(Date.now() / 1000) - 10 }, 'my-real-secret');
    const res = await api.request('GET', '/chains', { token });
    expect(res.status).toBe(401);
  });
});

describe('API - routes', () => {
  let api;
  let token;
  beforeAll(async () => {
    api = await startApi();
    token = await api.login();
  });
  afterAll(() => api.close());

  test('GET /process/:chainId/:uniqueId/:processId returns the picked process', async () => {
    const res = await api.request('GET', '/process/C1/C1_main/P1', { token });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id: 'P1', name: 'Process 1', status: 'end' });
    expect(res.json.internalField).toBeUndefined();
  });

  test('unknown chain returns 404 (JSON, no stack trace)', async () => {
    const chain = await api.request('GET', '/chain/NOPE/NOPE_main', { token });
    const processes = await api.request('GET', '/processes/NOPE/NOPE_main', { token });
    const proc = await api.request('GET', '/process/NOPE/NOPE_main/P1', { token });
    for (const res of [chain, processes, proc]) {
      expect(res.status).toBe(404);
      expect(res.json.message).toContain('NOPE');
      expect(res.text).not.toContain('<!DOCTYPE');
    }
  });

  test('POST /chain/stop of an unknown chain returns a JSON 404', async () => {
    const res = await api.request('POST', '/chain/stop/NOPE/NOPE_main', { token });
    expect(res.status).toBe(404);
    expect(res.json.message).toContain('NOPE');
  });

  test('body routes default uniqueId to <chainId>_main', async () => {
    // P1 is ended, so it cannot be killed (423). A 404 would mean the chain was not found.
    const res = await api.request('POST', '/process/kill', { token, body: { chainId: 'C1', processId: 'P1' } });
    expect(res.status).toBe(423);
  });

  test('POST /chain/forceStart queues the chain', async () => {
    const res = await api.request('POST', '/chain/forceStart/C1', {
      token,
      body: { input: [{ a: 1 }], custom_values: { b: 2 }, processId: 'P1' }
    });
    expect(res.status).toBe(200);
    expect(api.calls).toContainEqual(['forceQueueChain', 'C1', 'C1_main', [{ a: 1 }], { b: 2 }, 'P1']);
  });
});

describe('normalizeBasePath', () => {
  test.each([
    [undefined, ''],
    ['', ''],
    ['/', ''],
    ['/runnerty', '/runnerty'],
    ['/runnerty/', '/runnerty'],
    ['runnerty', '/runnerty'],
    ['/a/b/', '/a/b']
  ])('%p -> %p', (input, expected) => {
    expect(normalizeBasePath(input)).toBe(expected);
  });
});

describe('API - login attempts limit', () => {
  let api;
  beforeAll(async () => {
    api = await startApi({ login_max_attempts: 3, login_block_time: '1m' });
  });
  afterAll(() => api.close());

  const attempt = (user, password) => api.request('POST', '/auth', { body: { user, password } });

  test('blocks a user after the configured failed attempts, even with the right password', async () => {
    for (let i = 0; i < 3; i++) {
      const res = await attempt('admin', 'wrong');
      expect(res.status).toBe(200);
      expect(res.json.success).toBe(false);
    }
    const blocked = await attempt('admin', 'pw');
    expect(blocked.status).toBe(429);
    expect(blocked.json.success).toBe(false);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  test('the block is per user', async () => {
    const res = await attempt('nobody', 'x');
    expect(res.status).toBe(200);
  });
});

describe('API - login attempts limit reset and disabled', () => {
  test('a successful login resets the failed attempts', async () => {
    const api = await startApi({ login_max_attempts: 2 });
    try {
      await api.request('POST', '/auth', { body: { user: 'admin', password: 'wrong' } });
      expect((await api.request('POST', '/auth', { body: { user: 'admin', password: 'pw' } })).json.success).toBe(true);
      await api.request('POST', '/auth', { body: { user: 'admin', password: 'wrong' } });
      expect((await api.request('POST', '/auth', { body: { user: 'admin', password: 'pw' } })).json.success).toBe(true);
    } finally {
      await api.close();
    }
  });

  test('login_max_attempts 0 disables the limit', async () => {
    const api = await startApi({ login_max_attempts: 0 });
    try {
      for (let i = 0; i < 10; i++) await api.request('POST', '/auth', { body: { user: 'admin', password: 'wrong' } });
      expect((await api.request('POST', '/auth', { body: { user: 'admin', password: 'pw' } })).json.success).toBe(true);
    } finally {
      await api.close();
    }
  });
});

describe('API - login attempts limit with parallel requests', () => {
  test('a burst of parallel logins cannot try more passwords than the limit', async () => {
    const { hashPassword } = require('../lib/password.js');
    const api = await startApi({
      login_max_attempts: 5,
      users: [{ user: 'admin', password: await hashPassword('right') }]
    });
    try {
      const attempts = Array.from({ length: 30 }, (_, i) =>
        api.request('POST', '/auth', { body: { user: 'admin', password: i === 20 ? 'right' : `guess${i}` } })
      );
      const results = await Promise.all(attempts);
      expect(results.filter(res => res.status === 200)).toHaveLength(5);
      expect(results.filter(res => res.status === 429)).toHaveLength(25);
      expect(results.some(res => res.json.success)).toBe(false);
    } finally {
      await api.close();
    }
  });
});

describe('API - hashed passwords', () => {
  let api;
  beforeAll(async () => {
    const { hashPassword } = require('../lib/password.js');
    api = await startApi({
      users: [
        { user: 'admin', password: await hashPassword('hashed-pw') },
        { user: 'legacy', password: 'plain-pw' }
      ]
    });
  });
  afterAll(() => api.close());

  test('a scrypt hash authenticates with the original password only', async () => {
    const ok = await api.request('POST', '/auth', { body: { user: 'admin', password: 'hashed-pw' } });
    const hashAsPassword = await api.request('POST', '/auth', { body: { user: 'admin', password: 'scrypt:x:y' } });
    const wrong = await api.request('POST', '/auth', { body: { user: 'admin', password: 'nope' } });
    expect(ok.json.success).toBe(true);
    expect(hashAsPassword.json.success).toBe(false);
    expect(wrong.json.success).toBe(false);
  });

  test('plain text passwords keep working next to hashed ones', async () => {
    const res = await api.request('POST', '/auth', { body: { user: 'legacy', password: 'plain-pw' } });
    expect(res.json.success).toBe(true);
  });

  test('unknown users are rejected', async () => {
    const res = await api.request('POST', '/auth', { body: { user: 'ghost', password: 'hashed-pw' } });
    expect(res.json.success).toBe(false);
  });
});

describe('API - trust_proxy', () => {
  const fail = (api, ip) =>
    api.request('POST', '/auth', { body: { user: 'admin', password: 'wrong' }, headers: { 'X-Forwarded-For': ip } });
  const login = (api, ip) =>
    api.request('POST', '/auth', { body: { user: 'admin', password: 'pw' }, headers: { 'X-Forwarded-For': ip } });

  test('without trust_proxy, X-Forwarded-For cannot be used to skip the limit', async () => {
    const api = await startApi({ login_max_attempts: 2 });
    try {
      await fail(api, '1.1.1.1');
      await fail(api, '2.2.2.2');
      expect((await login(api, '3.3.3.3')).status).toBe(429);
    } finally {
      await api.close();
    }
  });

  test('with a trusted proxy, each client IP has its own limit', async () => {
    const api = await startApi({ login_max_attempts: 2, trust_proxy: 'loopback' });
    try {
      await fail(api, '1.1.1.1');
      await fail(api, '1.1.1.1');
      expect((await login(api, '1.1.1.1')).status).toBe(429);
      const other = await login(api, '2.2.2.2');
      expect(other.status).toBe(200);
      expect(other.json.success).toBe(true);
    } finally {
      await api.close();
    }
  });

  test('an invalid trust_proxy value fails with a clear message', () => {
    expect(() => createApp({ ...defaults.general.api, users: [], trust_proxy: 'not an ip' })).toThrow(
      'invalid general.api.trust_proxy'
    );
  });

  test('the config schema accepts the documented values', () => {
    const Ajv = require('ajv').default;
    const ajv = new Ajv({ strict: false, allowUnionTypes: true });
    const apiSchema = require('../lib/schemas/config.json').properties.config.properties.general.properties.api;
    const validate = ajv.compile(apiSchema);
    for (const trust_proxy of [true, 1, 'loopback', '10.0.0.0/8', ['loopback', '10.0.0.1']]) {
      expect(validate({ port: 3456, trust_proxy })).toBe(true);
    }
    expect(validate({ port: 3456, trust_proxy: { a: 1 } })).toBe(false);
  });
});

describe('API - review fixes', () => {
  const logger = require('../lib/logger.js');

  test('the login body is limited to 10kb', async () => {
    const api = await startApi();
    try {
      const res = await api.request('POST', '/auth', { body: { user: 'x'.repeat(20000), password: 'y' } });
      expect(res.status).toBe(413);
      expect(res.json.message).toBeDefined();
    } finally {
      await api.close();
    }
  });

  test('POST /process/retry: once is only true for true or "true"', async () => {
    const api = await startApi();
    try {
      const token = await api.login();
      const retry = once =>
        api.request('POST', '/process/retry', { token, body: { chainId: 'C1', processId: 'P2', once } });
      await retry('false');
      await retry(true);
      await retry('true');
      await retry(undefined);
      expect(api.erroredProc.start.mock.calls).toEqual([
        [true, false],
        [true, true],
        [true, true],
        [true, false]
      ]);
    } finally {
      await api.close();
    }
  });

  test('X-Forwarded-For without trust_proxy logs a warning once', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const api = await startApi();
    try {
      await api.request('GET', '/health', { headers: { 'X-Forwarded-For': '1.1.1.1' } });
      await api.request('GET', '/health', { headers: { 'X-Forwarded-For': '2.2.2.2' } });
      const proxyWarnings = warn.mock.calls.filter(([msg]) => String(msg).includes('X-Forwarded-For'));
      expect(proxyWarnings).toHaveLength(1);
    } finally {
      warn.mockRestore();
      await api.close();
    }
  });

  test('trust_proxy and login_max_attempts given as strings (interpolated config)', async () => {
    expect(normalizeTrustProxy('1')).toBe(1);
    expect(normalizeTrustProxy('true')).toBe(true);
    expect(normalizeTrustProxy('false')).toBe(false);
    expect(normalizeTrustProxy('')).toBe(false);
    expect(normalizeTrustProxy('loopback')).toBe('loopback');
    expect(normalizeTrustProxy(['loopback'])).toEqual(['loopback']);

    const api = await startApi({ trust_proxy: 'loopback', login_max_attempts: '2' });
    try {
      const fail = () =>
        api.request('POST', '/auth', {
          body: { user: 'admin', password: 'wrong' },
          headers: { 'X-Forwarded-For': '9.9.9.9' }
        });
      await fail();
      await fail();
      expect((await fail()).status).toBe(429);
    } finally {
      await api.close();
    }
  });
});

describe('API - options through the config loader', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const utils = require('../lib/utils.js');

  test('login_max_attempts can come from an environment variable', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runnerty-api-config-'));
    const configPath = path.join(dir, 'config.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        general: {
          modulesPath: path.join(__dirname, 'end2end'),
          api: {
            port: 3456,
            users: [{ user: 'admin', password: 'pw' }],
            log_display_level: 'silent',
            login_max_attempts: '@ENV(RUNNERTY_TEST_LOGIN_ATTEMPTS)'
          }
        },
        triggers: [],
        executors: [],
        notifiers: [],
        global_values: []
      })
    );
    process.env.RUNNERTY_TEST_LOGIN_ATTEMPTS = '2';
    let api;
    try {
      const config = await utils.loadGeneralConfig(configPath);
      expect(config.general.api.login_max_attempts).toBe('2');

      api = await startApi(config.general.api);
      const fail = () => api.request('POST', '/auth', { body: { user: 'admin', password: 'wrong' } });
      await fail();
      await fail();
      expect((await fail()).status).toBe(429);
    } finally {
      delete process.env.RUNNERTY_TEST_LOGIN_ATTEMPTS;
      if (api) await api.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('API - continueChain', () => {
  test('POST /process/end only continues the chain for true or "true"', async () => {
    const api = await startApi();
    try {
      const token = await api.login();
      const end = continueChain =>
        api.request('POST', '/process/end', { token, body: { chainId: 'C1', processId: 'P3', continueChain } });
      expect((await end('false')).status).toBe(200);
      expect((await end(false)).status).toBe(200);
      expect(api.startProcesses).not.toHaveBeenCalled();
      await end('true');
      await end(true);
      expect(api.startProcesses).toHaveBeenCalledTimes(2);
    } finally {
      await api.close();
    }
  });
});

describe('API - secrets in logs and config', () => {
  test('tokens and api keys in the URL are never logged', () => {
    expect(urlForLog('/chains?token=abc.def.ghi')).toBe('/chains?token=[REDACTED]');
    expect(urlForLog('/x?a=1&token=t&b=2')).toBe('/x?a=1&token=[REDACTED]&b=2');
    expect(urlForLog('/x?API_KEY=k')).toBe('/x?API_KEY=[REDACTED]');
    expect(urlForLog('/chains')).toBe('/chains');
  });

  test('the request log does not contain the token', async () => {
    const lines = [];
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(chunk => {
      lines.push(String(chunk));
      return true;
    });
    let api;
    try {
      api = await startApi({ log_display_level: 'tiny' });
      const token = await api.login();
      await api.request('GET', `/chains?token=${token}`);
    } finally {
      write.mockRestore();
      if (api) await api.close();
    }
    const log = lines.join('');
    expect(log).toContain('/chains?token=[REDACTED]');
    expect(log).not.toMatch(/token=ey/);
  });

  test('plain text passwords are reported on startup', () => {
    const logger = require('../lib/logger.js');
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      createApp({
        ...defaults.general.api,
        secret: 's',
        users: [
          { user: 'legacy', password: 'plain' },
          { user: 'admin', password: 'scrypt:YWJjZGVmZ2hpamtsbW5vcA==:YWJjZGVmZ2hpamtsbW5vcA==' }
        ]
      });
      const messages = warn.mock.calls.map(([msg]) => String(msg)).filter(msg => msg.includes('plain text'));
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('legacy');
      expect(messages[0]).not.toContain('admin');
    } finally {
      warn.mockRestore();
    }
  });
});
