'use strict';

// End to end tests against a real Runnerty instance (a child process started as a user would, without -f).
// The state is observed through the API instead of the console output.
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

jest.setTimeout(60000);

const repoRoot = path.join(__dirname, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

function request(port, method, requestPath, { token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const allHeaders = { ...headers };
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      allHeaders['Content-Type'] = 'application/json';
      allHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) allHeaders.Authorization = `Bearer ${token}`;
    const req = http.request({ host: '127.0.0.1', port, method, path: requestPath, headers: allHeaders }, res => {
      let data = '';
      res.on('data', chunk => (data += chunk));
      res.on('end', () => {
        let json;
        try {
          json = data ? JSON.parse(data) : undefined;
        } catch (err) {
          json = undefined;
        }
        resolve({ status: res.statusCode, text: data, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

// All-day event in iCalendar format (DTEND is exclusive).
function icsDay(date) {
  const format = d =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//runnerty//tests//EN',
    'BEGIN:VEVENT',
    `UID:${format(date)}@runnerty.test`,
    'DTSTAMP:20260101T000000Z',
    `DTSTART;VALUE=DATE:${format(date)}`,
    `DTEND;VALUE=DATE:${format(next)}`,
    'SUMMARY:test',
    'END:VEVENT',
    'END:VCALENDAR',
    ''
  ].join('\n');
}

const shell = (id, command, extra = {}) => ({ id, name: id, exec: { id: 'shell_default', command }, ...extra });
const everySecond = (extra = {}) => ({ id: 'schedule_default', schedule_interval: '*/1 * * * * *', ...extra });

let tmpDir;
let child;
let output = '';
let apiPort;
let serverPort;
let token;

const api = (method, requestPath, options = {}) => request(apiPort, method, requestPath, { token, ...options });

async function getChain(id) {
  const res = await api('GET', `/chain/${id}/${id}_main`);
  if (res.status !== 200) throw new Error(`GET chain ${id}: ${res.status} ${res.text}`);
  return res.json;
}

async function waitForChain(id, condition, timeout = 15000) {
  const start = Date.now();
  let chain;
  for (;;) {
    chain = await getChain(id);
    if (condition(chain)) return chain;
    if (Date.now() - start > timeout) {
      throw new Error(`Timeout waiting for chain ${id}. Last state: ${JSON.stringify(chain)}\n--- output:\n${output}`);
    }
    await sleep(50);
  }
}

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runnerty-live-'));
  apiPort = await freePort();
  serverPort = await freePort();

  const today = new Date();
  fs.writeFileSync(path.join(tmpDir, 'today.ics'), icsDay(today));
  fs.writeFileSync(path.join(tmpDir, 'other-day.ics'), icsDay(new Date(2001, 0, 1)));

  const config = {
    general: {
      modulesPath: path.join(__dirname, 'end2end'),
      queues: { refreshInterval: 50 },
      calendars: { today: path.join(tmpDir, 'today.ics'), other_day: path.join(tmpDir, 'other-day.ics') },
      api: {
        port: apiPort,
        secret: 'live-tests-secret',
        users: [{ user: 'admin', password: 'pw' }],
        log_display_level: 'silent',
        chainsFieldsResponse: [
          'id',
          'uId',
          'status',
          'started_at',
          'ended_at',
          'custom_values',
          'processes.id',
          'processes.status',
          'processes.msg_output',
          'processes.data_output',
          'processes.started_at',
          'processes.ended_at',
          'processes.duration_seconds'
        ]
      },
      servers: [{ id: 'hooks', port: serverPort, endpoint: '/hooks', apikey: 'server-key' }]
    },
    triggers: [
      { id: 'schedule_default', type: '@runnerty-trigger-schedule' },
      { id: 'server_default', type: '@runnerty-trigger-server' }
    ],
    executors: [{ id: 'shell_default', type: '@runnerty-executor-shell' }],
    notifiers: [{ id: 'console_default', type: '@runnerty-notifier-console' }],
    global_values: []
  };

  const rows = [
    { n: 3, kind: 'a' },
    { n: 1, kind: 'b' },
    { n: 2, kind: 'a' },
    { n: 1, kind: 'a' }
  ];

  const plan = {
    chains: [
      { id: 'SCHEDULED', name: 'SCHEDULED', triggers: [everySecond()], processes: [shell('P', 'printf scheduled')] },
      {
        id: 'CAL_ALLOWED',
        name: 'CAL_ALLOWED',
        triggers: [everySecond({ calendars: { allow: 'today' } })],
        processes: [shell('P', 'printf allowed')]
      },
      {
        id: 'CAL_NOT_ALLOWED',
        name: 'CAL_NOT_ALLOWED',
        triggers: [everySecond({ calendars: { allow: 'other_day' } })],
        processes: [shell('P', 'printf not-allowed')]
      },
      {
        id: 'CAL_DISALLOWED',
        name: 'CAL_DISALLOWED',
        triggers: [everySecond({ calendars: { disallow: 'today' } })],
        processes: [shell('P', 'printf disallowed')]
      },
      {
        id: 'TIMEOUT',
        name: 'TIMEOUT',
        processes: [shell('SLOW', 'sleep 5', { timeout: { delay: '300ms', action: 'error' } })]
      },
      { id: 'LONG', name: 'LONG', processes: [shell('SLOW', 'sleep 5')] },
      {
        id: 'HOOK',
        name: 'HOOK',
        custom_values: { WHO: 'nobody' },
        triggers: [{ id: 'server_default', server: { id: 'hooks', path: '/run', method: 'post' } }],
        processes: [shell('P', 'printf @GV(WHO)')]
      },
      {
        id: 'FORCED',
        name: 'FORCED',
        custom_values: { VALUE: 'default' },
        processes: [shell('P', 'printf @GV(VALUE)')]
      },
      { chain_path: 'chains/linked.json' },
      {
        id: 'OUTPUT',
        name: 'OUTPUT',
        processes: [
          {
            id: 'P',
            name: 'P',
            exec: { id: 'shell_default', command: `printf '${JSON.stringify(rows)}'`, outputJSON: true },
            output_filter: { kind: 'a' },
            output_order: ['n asc']
          }
        ]
      }
    ]
  };

  fs.mkdirSync(path.join(tmpDir, 'chains'));
  fs.writeFileSync(
    path.join(tmpDir, 'chains', 'linked.json'),
    JSON.stringify({ id: 'LINKED', name: 'LINKED', processes: [shell('P', 'printf linked')] })
  );
  fs.writeFileSync(path.join(tmpDir, 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(tmpDir, 'plan.json'), JSON.stringify(plan));

  child = spawn(process.execPath, [path.join(repoRoot, 'index.js'), '-c', path.join(tmpDir, 'config.json')], {
    cwd: tmpDir,
    env: { ...process.env, RUNNERTY_TEST: 'true' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', chunk => (output += chunk));
  child.stderr.on('data', chunk => (output += chunk));
  child.exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));

  // Wait for the API:
  const start = Date.now();
  for (;;) {
    try {
      const health = await request(apiPort, 'GET', '/health');
      if (health.status === 200) break;
    } catch (err) {
      // Not listening yet
    }
    if (Date.now() - start > 15000) throw new Error(`Runnerty did not start:\n${output}`);
    await sleep(50);
  }

  const login = await request(apiPort, 'POST', '/auth', { body: { user: 'admin', password: 'pw' } });
  token = login.json.token;
});

afterAll(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGKILL');
    await child.exited;
  }
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('live: triggers', () => {
  test('a scheduled chain runs on its own (no forced execution)', async () => {
    const chain = await waitForChain('SCHEDULED', c => c.status === 'end');
    expect(chain.started_at).toBeDefined();
    expect(chain.processes[0]).toMatchObject({ id: 'P', status: 'end', msg_output: 'scheduled' });

    // ...and again on the next tick:
    const again = await waitForChain('SCHEDULED', c => c.status === 'end' && c.started_at !== chain.started_at);
    expect(new Date(again.started_at).getTime()).toBeGreaterThan(new Date(chain.started_at).getTime());
  });

  test('calendars allow or prevent the scheduled executions', async () => {
    const allowed = await waitForChain('CAL_ALLOWED', c => c.status === 'end');
    expect(allowed.processes[0].msg_output).toBe('allowed');

    // Several ticks later, the chains whose calendar does not permit today have never started:
    await waitForChain('CAL_ALLOWED', c => c.status === 'end' && c.started_at !== allowed.started_at);
    for (const id of ['CAL_NOT_ALLOWED', 'CAL_DISALLOWED']) {
      const chain = await getChain(id);
      expect(chain.status).toBe('stop');
      expect(chain.started_at).toBeUndefined();
    }
  });

  test('a server trigger starts its chain with the values of the request', async () => {
    const unauthorized = await request(serverPort, 'POST', '/hooks/run', { body: { WHO: 'intruder' } });
    expect(unauthorized.status).toBe(401);

    const res = await request(serverPort, 'POST', '/hooks/run', {
      body: { WHO: 'webhook' },
      headers: { 'x-api-key': 'server-key' }
    });
    expect(res.status).toBe(200);

    const chain = await waitForChain('HOOK', c => c.status === 'end');
    expect(chain.processes[0].msg_output).toBe('webhook');
  });
});

describe('live: API', () => {
  test('requires a token', async () => {
    const res = await request(apiPort, 'GET', '/chains');
    expect(res.status).toBe(401);
  });

  test('lists the chains of the plan, including the ones loaded with chain_path', async () => {
    const res = await api('GET', '/chains');
    expect(res.status).toBe(200);
    const ids = res.json.map(chain => chain.id);
    expect(ids).toEqual(expect.arrayContaining(['SCHEDULED', 'HOOK', 'FORCED', 'LINKED', 'OUTPUT']));
  });

  test('forceStart runs a chain with custom values, only for that execution', async () => {
    const first = await api('POST', '/chain/forceStart/FORCED', { body: { custom_values: { VALUE: 'from-api' } } });
    expect(first.status).toBe(200);
    const overwritten = await waitForChain('FORCED', c => c.status === 'end');
    expect(overwritten.processes[0].msg_output).toBe('from-api');

    await api('POST', '/chain/forceStart/FORCED', { body: {} });
    const defaults = await waitForChain('FORCED', c => c.status === 'end' && c.started_at !== overwritten.started_at);
    expect(defaults.processes[0].msg_output).toBe('default');
  });

  test('a chain loaded with chain_path runs', async () => {
    await api('POST', '/chain/forceStart/LINKED', { body: {} });
    const chain = await waitForChain('LINKED', c => c.status === 'end');
    expect(chain.processes[0].msg_output).toBe('linked');
  });

  test('forceStart of an unknown chain answers 404', async () => {
    const res = await api('POST', '/chain/forceStart/NOPE', { body: {} });
    expect(res.status).toBe(404);
  });

  test('a running process can be read and killed', async () => {
    await api('POST', '/chain/forceStart/LONG', { body: {} });
    await waitForChain('LONG', c => c.processes[0].status === 'running');

    const proc = await api('GET', '/process/LONG/LONG_main/SLOW');
    expect(proc.json).toMatchObject({ id: 'SLOW', status: 'running' });

    const kill = await api('POST', '/process/kill', { body: { chainId: 'LONG', processId: 'SLOW' } });
    expect(kill.status).toBe(200);

    // Long before the 5 seconds of the command, the process and its chain are no longer running:
    const chain = await waitForChain('LONG', c => c.status !== 'running', 3000);
    expect(chain.processes[0].status).not.toBe('running');
    expect(chain.processes[0].msg_output).toContain('KILLED');
  });
});

describe('live: processes', () => {
  // Only what the core does is checked here (the process is given up after its timeout). What the executor does
  // with the timeout action and with the operating system process is its own responsibility.
  test('a process that exceeds its timeout is stopped', async () => {
    const started = Date.now();
    await api('POST', '/chain/forceStart/TIMEOUT', { body: {} });
    const chain = await waitForChain('TIMEOUT', c => c.status !== 'running' && c.status !== 'stop', 3000);

    expect(Date.now() - started).toBeLessThan(3000);
    expect(chain.processes[0].status).not.toBe('running');
    expect(chain.processes[0].msg_output).toBe('KILLED timeout');
  });

  test('output_filter and output_order are applied to the data output', async () => {
    await api('POST', '/chain/forceStart/OUTPUT', { body: {} });
    const chain = await waitForChain('OUTPUT', c => c.status === 'end');
    expect(JSON.parse(chain.processes[0].data_output)).toEqual([
      { n: 1, kind: 'a' },
      { n: 2, kind: 'a' },
      { n: 3, kind: 'a' }
    ]);
  });
});

describe('live: shutdown', () => {
  test('SIGTERM waits for the running chains, and a second signal forces the exit', async () => {
    await api('POST', '/chain/forceStart/LONG', { body: {} });
    await waitForChain('LONG', c => c.status === 'running');

    child.kill('SIGTERM');
    // Still alive: the chain (sleep 5) is running.
    expect(await Promise.race([child.exited, sleep(1500).then(() => 'alive')])).toBe('alive');
    // The scheduled chains of the plan may be running too: LONG only has to be among them.
    expect(output).toMatch(/There are chains running at this time \([^)]*\bLONG\b[^)]*\)/);

    child.kill('SIGTERM');
    const result = await Promise.race([child.exited, sleep(2000).then(() => 'timeout')]);
    expect(result).toEqual({ code: 0, signal: null });
  });
});
