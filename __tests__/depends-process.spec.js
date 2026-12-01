'use strict';

const { getAction } = require('../lib/depends-process');

function action(depends_process, chainProcesses = []) {
  return getAction({ depends_process }, chainProcesses, {});
}

describe('depends_process conditions', () => {
  test.each([
    ['1.5', { $gt: '1.2' }, 'run'],
    ['1.2', { $gt: '1.5' }, 'ignore'],
    ['2.5', { $lte: '2.5' }, 'run'],
    ['10', { $gt: '9' }, 'run'],
    ['1.50', { $eq: '1.5' }, 'run']
  ])('%p %p -> %p', async (key, condition, expected) => {
    await expect(action({ [key]: condition })).resolves.toBe(expected);
  });

  test('process status conditions', async () => {
    const processes = [
      { id: 'A', status: 'end' },
      { id: 'B', status: 'running' },
      { id: 'C', status: 'error' }
    ];
    await expect(action({ $end: 'A' }, processes)).resolves.toBe('run');
    await expect(action({ $end: 'B' }, processes)).resolves.toBe('wait');
    await expect(action({ $fail: 'C' }, processes)).resolves.toBe('run');
    await expect(action({ $end: 'C' }, processes)).resolves.toBe('ignore');
    await expect(action({ $finalized: 'C' }, processes)).resolves.toBe('run');
    await expect(action({ $and: [{ $end: 'A' }, { $fail: 'C' }] }, processes)).resolves.toBe('run');
  });
});
