'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.setTimeout(60000);

const repoRoot = path.join(__dirname, '..');
const index = path.join(repoRoot, 'index.js');

let tmpDir;
let configPath;
let planPath;

function runnerty(args, timeout = 20000, input) {
  const res = spawnSync(process.execPath, [index, ...args], {
    cwd: repoRoot,
    env: { ...process.env, RUNNERTY_TEST: 'true' },
    encoding: 'utf8',
    timeout,
    input
  });
  return { status: res.status, signal: res.signal, stdout: res.stdout, output: `${res.stdout}${res.stderr}` };
}

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runnerty-cli-'));
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'end2end', 'config.json'), 'utf8'));
  config.general.modulesPath = path.join(__dirname, 'end2end');
  configPath = path.join(tmpDir, 'config.json');
  planPath = path.join(tmpDir, 'plan.json');
  fs.writeFileSync(configPath, JSON.stringify(config));
  fs.writeFileSync(
    planPath,
    JSON.stringify({
      chains: [
        {
          id: 'OK_CHAIN',
          name: 'OK_CHAIN',
          processes: [{ id: 'OK', name: 'OK', exec: { id: 'shell_default', command: 'printf ok' } }]
        },
        {
          id: 'FAIL_CHAIN',
          name: 'FAIL_CHAIN',
          processes: [{ id: 'FAIL', name: 'FAIL', exec: { id: 'shell_default', command: 'exit 3' } }]
        },
        {
          id: 'PARALLEL',
          name: 'PARALLEL',
          iterable: 'parallel',
          input: [{ CMD: 'CMD' }],
          processes: [{ id: 'P', name: 'P', exec: { id: 'shell_default', command: '@GV(CMD)' } }]
        },
        {
          id: 'SERIE',
          name: 'SERIE',
          iterable: 'serie',
          input: [{ CMD: 'CMD' }],
          processes: [{ id: 'P', name: 'P', exec: { id: 'shell_default', command: '@GV(CMD)' } }]
        },
        {
          id: 'NS_CHAIN',
          name: 'NS_CHAIN',
          namespace: 'reports',
          processes: [{ id: 'NS', name: 'NS', exec: { id: 'shell_default', command: 'printf ns' } }]
        }
      ]
    })
  );
  // Config and plan only need to be readable (read-only volumes, ConfigMaps...):
  fs.chmodSync(configPath, 0o444);
  fs.chmodSync(planPath, 0o444);
});

afterAll(() => {
  fs.chmodSync(configPath, 0o644);
  fs.chmodSync(planPath, 0o644);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('CLI exit codes', () => {
  test('forced chain that ends OK with --end exits 0 (read-only config and plan)', () => {
    const res = runnerty(['-c', configPath, '-p', planPath, '-f', 'OK_CHAIN', '--end']);
    expect(res.output).not.toContain('EACCES');
    expect(res.status).toBe(0);
  });

  test('forced chain that fails with --end exits 1', () => {
    const res = runnerty(['-c', configPath, '-p', planPath, '-f', 'FAIL_CHAIN', '--end']);
    expect(res.status).toBe(1);
  });

  test('a missing config file exits 1', () => {
    const res = runnerty(['-c', path.join(tmpDir, 'missing.json')]);
    expect(res.status).toBe(1);
  });

  test('forcing an unknown chain exits 1 instead of hanging', () => {
    const res = runnerty(['-c', configPath, '-p', planPath, '-f', 'UNKNOWN', '--end']);
    expect(res.signal).toBeNull();
    expect(res.status).toBe(1);
    expect(res.output).toContain('UNKNOWN');
  });
});

describe('CLI --end with iterable chains', () => {
  const forced = (chainId, commands) =>
    runnerty([
      '-c',
      configPath,
      '-p',
      planPath,
      '-f',
      chainId,
      '--input_values',
      JSON.stringify(commands.map(CMD => ({ CMD }))),
      '--end'
    ]);

  test.each(['PARALLEL', 'SERIE'])('%s: waits for every iteration and exits 1 if a later one fails', chainId => {
    const started = Date.now();
    const res = forced(chainId, ['true', 'sleep 1 && false']);
    expect(res.status).toBe(1);
    expect(Date.now() - started).toBeGreaterThan(1000);
  });

  test.each(['PARALLEL', 'SERIE'])('%s: exits 0 when every iteration ends', chainId => {
    const started = Date.now();
    const res = forced(chainId, ['true', 'sleep 1 && true']);
    expect(res.status).toBe(0);
    expect(Date.now() - started).toBeGreaterThan(1000);
  });
});

describe('CLI options', () => {
  test('-n loads only the chains of the namespace', () => {
    const ok = runnerty(['-c', configPath, '-p', planPath, '-n', 'reports', '-f', 'NS_CHAIN', '--end']);
    const outside = runnerty(['-c', configPath, '-p', planPath, '-n', 'reports', '-f', 'OK_CHAIN', '--end']);
    expect(ok.status).toBe(0);
    expect(outside.status).toBe(1);
    expect(outside.output).toContain('OK_CHAIN has not been found');
  });

  test('-en (legacy short flag) excludes the chains of the namespace', () => {
    const res = runnerty(['-c', configPath, '-p', planPath, '-en', 'reports', '-f', 'NS_CHAIN', '--end']);
    expect(res.status).toBe(1);
    expect(res.output).toContain('NS_CHAIN has not been found');
  });

  test('--exclude_namespace excludes the chains of the namespace', () => {
    const res = runnerty([
      '-c',
      configPath,
      '-p',
      planPath,
      '--exclude_namespace',
      'reports',
      '-f',
      'OK_CHAIN',
      '--end'
    ]);
    expect(res.status).toBe(0);
  });

  test('-v prints the version', () => {
    const res = runnerty(['-v']);
    expect(res.status).toBe(0);
    expect(res.output).toContain(require('../package.json').version);
  });
});

describe('CLI hash-password', () => {
  test('prints only the hash of the password read from stdin', async () => {
    const { verifyPassword } = require('../lib/password.js');
    const res = runnerty(['hash-password'], 20000, 'my secret\n');
    expect(res.status).toBe(0);
    const hash = res.stdout.trim();
    expect(hash).toMatch(/^scrypt:/);
    expect(hash.split('\n')).toHaveLength(1);
    await expect(verifyPassword('my secret', hash)).resolves.toBe(true);
  });

  test('an empty password exits 1', () => {
    const res = runnerty(['hash-password'], 20000, '');
    expect(res.status).toBe(1);
    expect(res.stdout.trim()).toBe('');
  });
});
