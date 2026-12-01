'use strict';

const path = require('path');
const runtime = require('../lib/classes/runtime');
const Chain = require('../lib/classes/chain');
const Process = require('../lib/classes/process');
const { init } = require('../lib/init');

const interpreterVersion = require('@runnerty/interpreter-core/package.json').version;
const resolvesReferences = require('semver').gte(interpreterVersion, '3.1.3');

jest.setTimeout(30000);

const configPath = path.join(__dirname, 'end2end', 'config.json');
const planPath = path.join(__dirname, 'end2end', 'plan_core.json');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(condition, timeout = 10000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error('waitFor: timeout');
    await sleep(25);
  }
}

function getChain(id) {
  return runtime.plan.getChainById(id, id + '_main');
}

beforeAll(async () => {
  await init(configPath, { plan: planPath });
});

describe('Core (in-process plan)', () => {
  test('overwritten custom_values only apply to the execution that receives them', async () => {
    const chain = getChain('CV');

    await runtime.plan.startChain('CV', 'CV_main', [], { KV: 'OVERWRITTEN' });
    expect(chain.processes[0].msg_output).toBe('OVERWRITTEN');

    // The values of the last execution survive other chains ending (API retry/end of a process):
    await runtime.plan.startChain('INPUT_A', 'INPUT_A_main');
    expect(chain.custom_values).toEqual({ KV: 'OVERWRITTEN' });
    await chain.processes[0].start(true);
    expect(chain.processes[0].msg_output).toBe('OVERWRITTEN');

    // A new execution without overwritten values uses the plan values again:
    await runtime.plan.startChain('CV', 'CV_main', [], undefined);
    expect(chain.processes[0].msg_output).toBe('DEFAULT');
    expect(chain.custom_values).toEqual({ KV: 'DEFAULT' });
  });

  test('the input and the custom values of an execution never come from the previous one', async () => {
    const chain = getChain('INPUT_CV');
    const output = () => chain.processes[0].msg_output;

    await runtime.plan.startChain('INPUT_CV', 'INPUT_CV_main', [], { TAG: 'FIRST' });
    expect(output()).toBe('FIRST');

    await runtime.plan.startChain('INPUT_CV', 'INPUT_CV_main', [], undefined);
    expect(output()).toBe('BASE');

    await runtime.plan.startChain('INPUT_CV', 'INPUT_CV_main', [], { TAG: 'THIRD' });
    expect(output()).toBe('THIRD');
  });

  test('a running chain keeps its input when another chain ends', async () => {
    const chainB = getChain('INPUT_B');
    const runB = runtime.plan.startChain('INPUT_B', 'INPUT_B_main', [{ f: 'REAL' }]);
    await sleep(200);
    // INPUT_A ends while INPUT_B is still running B1:
    await runtime.plan.startChain('INPUT_A', 'INPUT_A_main');
    await runB;

    expect(chainB.getProcessById('B2').msg_output).toBe('REAL');
  });

  test('parallel iterable child chains: childs_chains only contains chains', async () => {
    await runtime.plan.startChain('PAR_LAUNCHER', 'PAR_LAUNCHER_main');
    const launcherProcess = getChain('PAR_LAUNCHER').getProcessById('L1');

    await waitFor(() => launcherProcess.childs_chains_status === 'end');

    expect(launcherProcess.childs_chains.length).toBe(3);
    expect(launcherProcess.childs_chains.every(chain => chain instanceof Chain)).toBe(true);
    const outputs = launcherProcess.childs_chains.map(chain => chain.processes[0].msg_output).sort();
    expect(outputs).toEqual(['1', '2', '3']);
  });
});

describe('Process end/error options', () => {
  function fakeProcess() {
    return {
      hr_started_time: process.hrtime(),
      notificate: jest.fn().mockResolvedValue(),
      write_output: jest.fn().mockResolvedValue(),
      setOutputShare: jest.fn().mockResolvedValue(),
      historicize: jest.fn()
    };
  }

  test('end() notifies and writes the output by default', async () => {
    const proc = fakeProcess();
    await Process.prototype.end.call(proc);
    expect(proc.notificate).toHaveBeenCalledWith('on_end');
    expect(proc.write_output).toHaveBeenCalled();
    expect(proc.status).toBe('end');
  });

  test('end(false, false) neither notifies nor writes the output', async () => {
    const proc = fakeProcess();
    await Process.prototype.end.call(proc, false, false);
    expect(proc.notificate).not.toHaveBeenCalled();
    expect(proc.write_output).not.toHaveBeenCalled();
  });

  test('error(false, false) neither notifies nor writes the output', async () => {
    const proc = fakeProcess();
    await Process.prototype.error.call(proc, false, false);
    expect(proc.notificate).not.toHaveBeenCalled();
    expect(proc.write_output).not.toHaveBeenCalled();
    expect(proc.status).toBe('error');
  });
});

describe('Process.start', () => {
  function makeProcess(exec) {
    const proc = new Process({
      id: 'P',
      name: 'P',
      exec,
      chain: { uId: 'C_main', custom_values: {}, chainValues: {} }
    });
    jest.spyOn(proc, 'notificate').mockResolvedValue();
    jest.spyOn(proc, 'historicize').mockImplementation(() => {});
    jest.spyOn(proc, 'error').mockResolvedValue();
    jest.spyOn(proc, 'end').mockResolvedValue();
    return proc;
  }

  function withExecutor(type, execMain) {
    const previous = runtime.executors;
    runtime.executors = {
      [type]: class {
        async init() {
          return { execMain, killMain: () => {} };
        }
      }
    };
    return () => (runtime.executors = previous);
  }

  test('a process without executor (dummy) ends', async () => {
    const proc = makeProcess({});
    await expect(proc.start()).resolves.toBeUndefined();
    expect(proc.end).toHaveBeenCalled();
  });

  test('an unknown executor type rejects with a message and marks the process as errored', async () => {
    const proc = makeProcess({ id: 'shell_default' });
    jest.spyOn(proc, 'loadExecutorConfig').mockResolvedValue({ type: 'missing-type' });
    await expect(proc.start()).rejects.toBe('Executor shell_default type is not valid');
    expect(proc.error).toHaveBeenCalledTimes(1);
  });

  test('a failing notification is logged and does not stop the process', async () => {
    const logger = require('../lib/logger.js');
    const executed = jest.fn(resolve => resolve());
    const restore = withExecutor('fake', executed);
    const notifier = { notificate: jest.fn(() => Promise.reject(new Error('notifier down'))) };
    const log = jest.spyOn(logger, 'log').mockImplementation(() => {});
    try {
      const proc = makeProcess({ id: 'shell_default' });
      proc.notificate.mockRestore();
      proc.notifications = { on_start: [notifier] };
      jest.spyOn(proc, 'loadExecutorConfig').mockResolvedValue({ type: 'fake' });

      await expect(proc.start()).resolves.toBeUndefined();

      expect(notifier.notificate).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith('error', expect.stringContaining('notifier down'));
      expect(executed).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
      restore();
    }
  });

  test('a failure before the execution rejects instead of hanging', async () => {
    const proc = makeProcess({ id: 'shell_default' });
    proc.historicize.mockImplementation(() => {
      throw new Error('boom');
    });
    await expect(proc.start()).rejects.toThrow('boom');
  });

  test('the executor settles the execution (the start does not call error() again)', async () => {
    const restore = withExecutor('fake', (resolve, reject) => reject('exit code 3'));
    try {
      const proc = makeProcess({ id: 'shell_default' });
      jest.spyOn(proc, 'loadExecutorConfig').mockResolvedValue({ type: 'fake' });
      await expect(proc.start()).rejects.toBe('exit code 3');
      expect(proc.error).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  test('a synchronous error in the executor is reported as an executor error', async () => {
    const restore = withExecutor('fake', () => {
      throw new Error('cannot spawn');
    });
    try {
      const proc = makeProcess({ id: 'shell_default' });
      jest.spyOn(proc, 'loadExecutorConfig').mockResolvedValue({ type: 'fake' });
      await expect(proc.start()).rejects.toBe('Executor shell_default: Error: cannot spawn');
      expect(proc.error).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });
});

describe('Process retry once (API POST /process/retry)', () => {
  test('once ignores the configured retries; without it they are applied', async () => {
    const chain = getChain('RETRY');
    await runtime.plan.startChain('RETRY', 'RETRY_main');
    const proc = chain.getProcessById('R1');
    await waitFor(() => proc.isErrored());
    expect(proc.retries_count).toBe(2);

    await expect(proc.start(true, true)).rejects.toBeDefined();
    expect(proc.isErrored()).toBe(true);
    expect(proc.retries_count).toBeUndefined();
    expect(proc.retries).toBe(2);

    await expect(proc.start(true)).rejects.toBeDefined();
    expect(proc.retries_count).toBe(2);
  });
});

describe('Chain notifications', () => {
  test('a failing notification does not interrupt the end of the chain', async () => {
    const chain = getChain('CV');
    const notifications = chain.notifications;
    chain.notifications = { on_end: [{ notificate: () => Promise.reject(new Error('notifier down')) }] };
    const startDependents = jest.spyOn(chain, 'startChainsDependients');
    try {
      await runtime.plan.startChain('CV', 'CV_main');
      expect(chain.status).toBe('end');
      // The steps after the notification are done (the chains that depend on this one are started):
      expect(startDependents).toHaveBeenCalledTimes(1);
    } finally {
      startDependents.mockRestore();
      chain.notifications = notifications;
    }
  });
});

describe('Stopping a chain', () => {
  test('an explicit stop also stops the chains started by its finished processes', async () => {
    const parent = getChain('STOP_PARENT');
    runtime.plan.startChain('STOP_PARENT', 'STOP_PARENT_main');
    const launcher = parent.getProcessById('L');
    await waitFor(
      () => (launcher.childs_chains || []).length === 2 && launcher.childs_chains.every(c => c.isRunning())
    );
    expect(launcher.isEnded()).toBe(true);

    runtime.plan.stopChain('STOP_PARENT', 'STOP_PARENT_main');

    await waitFor(() => launcher.childs_chains.every(c => !c.isRunning()), 2000);
    for (const child of launcher.childs_chains) {
      expect(child.status).toBe('stop');
      expect(child.processes[0].isRunning()).toBe(false);
    }
  });
});

// References between values are resolved by @runnerty/interpreter-core 3.1.3 or later.
(resolvesReferences ? describe : describe.skip)('Custom values', () => {
  test('custom values can reference other custom values', async () => {
    const chain = getChain('DERIVED');
    await runtime.plan.startChain('DERIVED', 'DERIVED_main', [], undefined);
    expect(chain.custom_values_resolved).toMatchObject({
      FILE: '/data/prod/out.csv',
      LABEL: '/data/prod/out.csv [prod]'
    });
    expect(chain.processes[0].msg_output.trim()).toBe('/data/prod/out.csv [prod]');

    await runtime.plan.startChain('DERIVED', 'DERIVED_main', [], { ENV: 'dev' });
    expect(chain.processes[0].msg_output.trim()).toBe('/data/dev/out.csv [dev]');
  });
});
