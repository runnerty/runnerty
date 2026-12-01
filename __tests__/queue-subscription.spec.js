'use strict';

const runtime = require('../lib/classes/runtime');

runtime.config = { general: { queues: { refreshInterval: 10 } } };
const QueueSubscription = require('../lib/classes/queue-subscription');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('queue subscription', () => {
  test('a failed chain start releases a named queue', async () => {
    const started = [];
    runtime.plan = {
      startChain: chainId => {
        started.push(chainId);
        return chainId === 'FAILS' ? Promise.reject(new Error('boom')) : Promise.resolve();
      }
    };
    runtime.processQueues = { q1: [] };
    runtime.processQueues.q1.push({ chainId: 'FAILS', uId: 'FAILS_main', queue: 'q1', priority: 0 });
    runtime.processQueues.q1.push({ chainId: 'NEXT', uId: 'NEXT_main', queue: 'q1', priority: 0 });

    new QueueSubscription({ queue: 'q1' });
    await sleep(100);

    expect(started).toEqual(['FAILS', 'NEXT']);
    expect(runtime.processQueues.q1_RUN).toEqual({});
  });
});
