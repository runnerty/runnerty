'use strict';

const path = require('path');
const runtime = require('../lib/classes/runtime');
const Chain = require('../lib/classes/chain');
const Process = require('../lib/classes/process');
const { init } = require('../lib/init');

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

describe('Core (in-process plan)', () => {
  beforeAll(async () => {
    await init(configPath, { plan: planPath });
  });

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
