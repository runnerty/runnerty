'use strict';

// Remote (URL) config and plans, served by local HTTP servers.
const http = require('http');
const path = require('path');
const utils = require('../lib/utils.js');
const FilePlan = require('../lib/classes/file-plan.js');

const USER = 'user';
const PASSWORD = 'secret';
const AUTH = 'Basic ' + Buffer.from(`${USER}:${PASSWORD}`).toString('base64');

const chain = id => ({
  id,
  name: id,
  processes: [{ id: 'P', name: 'P', exec: { id: 'shell_default', command: 'true' } }]
});

function serve(routes) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization });
    const route = routes[req.url];
    if (!route) {
      res.writeHead(404);
      return res.end();
    }
    if (route.auth && req.headers.authorization !== AUTH) {
      res.writeHead(401);
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(typeof route.body === 'function' ? route.body() : route.body));
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise(done => server.close(done))
      });
    });
  });
}

describe('remote plan split in files (chain_path)', () => {
  let main;
  let other;

  beforeAll(async () => {
    other = await serve({ '/external.json': { body: chain('EXTERNAL') } });
    main = await serve({
      '/project/plan.json': {
        auth: true,
        body: () => ({
          chains: [
            { chain_path: 'chains/relative.json' },
            { chain_path: `${main.url}/project/chains/absolute.json` },
            { chain_path: `${other.url}/external.json` },
            chain('INLINE')
          ]
        })
      },
      '/project/chains/relative.json': { auth: true, body: chain('RELATIVE') },
      '/project/chains/absolute.json': { auth: true, body: chain('ABSOLUTE') }
    });
  });
  afterAll(async () => {
    await main.close();
    await other.close();
  });

  test('references are resolved against the URL of the plan, with its credentials only for the same origin', async () => {
    const filePlan = new FilePlan(`${main.url}/project/plan.json`, undefined, USER, PASSWORD);
    await filePlan.init([], []);

    expect(filePlan.plan.chains.map(c => c.id)).toEqual(['RELATIVE', 'ABSOLUTE', 'EXTERNAL', 'INLINE']);
    // Same origin: the credentials of the plan are sent.
    expect(main.requests.map(r => r.url)).toEqual(
      expect.arrayContaining(['/project/plan.json', '/project/chains/relative.json', '/project/chains/absolute.json'])
    );
    expect(main.requests.every(r => r.authorization === AUTH)).toBe(true);
    // Another origin: never.
    expect(other.requests).toEqual([{ url: '/external.json', authorization: undefined }]);
  });
});

describe('remote config', () => {
  test('the expressions of defaults are kept for the executions, as in a local config', async () => {
    const message = 'END @GV(CHAIN_ID) @GETDATE(YYYY-MM-DD)';
    const server = await serve({
      '/config.json': {
        body: {
          general: { modulesPath: path.join(__dirname, 'end2end') },
          triggers: [],
          executors: [{ id: 'shell_default', type: '@runnerty-executor-shell' }],
          notifiers: [{ id: 'console_default', type: '@runnerty-notifier-console' }],
          global_values: [],
          defaults: { chain: { notifications: { on_end: [{ id: 'console_default', message }] } } }
        }
      }
    });
    try {
      const config = await utils.loadRemoteGeneralConfig(`${server.url}/config.json`);
      expect(config.defaults.chain.notifications.on_end[0].message).toBe(message);
      expect(config.executors[0].id).toBe('shell_default');
    } finally {
      await server.close();
    }
  });
});
