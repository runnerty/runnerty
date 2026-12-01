'use strict';

const crypto = require('crypto');
const { hashPassword, verifyPassword, isPasswordHash, authenticate, getDummyHash } = require('../lib/password.js');
const LoginLimiter = require('../lib/login-limiter.js');

describe('password hashes', () => {
  test('hashPassword produces a salted scrypt hash that verifies', async () => {
    const hash = await hashPassword('s3cret');
    const other = await hashPassword('s3cret');
    expect(isPasswordHash(hash)).toBe(true);
    expect(hash).toMatch(/^scrypt:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(other).not.toBe(hash);
    await expect(verifyPassword('s3cret', hash)).resolves.toBe(true);
    await expect(verifyPassword('S3cret', hash)).resolves.toBe(false);
  });

  test('plain text passwords keep working', async () => {
    expect(isPasswordHash('plain')).toBe(false);
    await expect(verifyPassword('plain', 'plain')).resolves.toBe(true);
    await expect(verifyPassword('plain', 'other')).resolves.toBe(false);
  });

  test('invalid input never verifies', async () => {
    await expect(verifyPassword(undefined, 'plain')).resolves.toBe(false);
    await expect(verifyPassword('x', undefined)).resolves.toBe(false);
    await expect(verifyPassword('x', 'scrypt:')).resolves.toBe(false);
    await expect(verifyPassword('x', 'scrypt:c2FsdA==:YQ==')).resolves.toBe(false);
    await expect(hashPassword('')).rejects.toThrow('empty');
  });
});

describe('LoginLimiter', () => {
  const key = LoginLimiter.key('127.0.0.1', 'admin');

  test('blocks a key after maxAttempts failures for blockTimeMs', () => {
    const limiter = new LoginLimiter({ maxAttempts: 3, blockTimeMs: 1000 });
    limiter.fail(key, 0);
    limiter.fail(key, 10);
    expect(limiter.blockedFor(key, 20)).toBe(0);
    limiter.fail(key, 20);
    expect(limiter.blockedFor(key, 20)).toBe(1000);
    expect(limiter.blockedFor(key, 1019)).toBe(1);
    expect(limiter.blockedFor(key, 1020)).toBe(0);
    expect(limiter.blockedFor(LoginLimiter.key('127.0.0.1', 'other'), 20)).toBe(0);
  });

  test('failures older than the window are forgotten', () => {
    const limiter = new LoginLimiter({ maxAttempts: 2, blockTimeMs: 1000 });
    limiter.fail(key, 0);
    limiter.fail(key, 1500);
    expect(limiter.blockedFor(key, 1500)).toBe(0);
  });

  test('a successful login resets the key', () => {
    const limiter = new LoginLimiter({ maxAttempts: 2, blockTimeMs: 1000 });
    limiter.fail(key, 0);
    limiter.reset(key);
    limiter.fail(key, 10);
    expect(limiter.blockedFor(key, 10)).toBe(0);
  });

  test('maxAttempts 0 disables the limit', () => {
    const limiter = new LoginLimiter({ maxAttempts: 0, blockTimeMs: 1000 });
    for (let i = 0; i < 50; i++) limiter.fail(key, i);
    expect(limiter.blockedFor(key, 50)).toBe(0);
  });

  test('memory is bounded', () => {
    const limiter = new LoginLimiter({ maxAttempts: 5, blockTimeMs: 1000, maxEntries: 100 });
    for (let i = 0; i < 1000; i++) limiter.fail(LoginLimiter.key('10.0.0.1', `user${i}`), i);
    expect(limiter.entries.size).toBeLessThanOrEqual(100);
  });
});

describe('authenticate (no user enumeration by timing)', () => {
  let users;
  beforeAll(async () => {
    users = [
      { user: 'admin', password: await hashPassword('hashed-pw') },
      { user: 'legacy', password: 'plain-pw' }
    ];
    await getDummyHash();
  });

  test.each([
    ['known user, right password', 'admin', 'hashed-pw', true],
    ['known user, wrong password', 'admin', 'nope', false],
    ['known user, missing password', 'admin', undefined, false],
    ['known user, numeric password', 'admin', 0, false],
    ['plain text user, right password', 'legacy', 'plain-pw', true],
    ['plain text user, wrong password', 'legacy', 'nope', false],
    ['unknown user', 'ghost', 'hashed-pw', false],
    ['unknown user, missing password', 'ghost', undefined, false],
    ['user that is not a string', { $ne: 1 }, 'x', false]
  ])('%s: exactly one scrypt check', async (label, user, password, expected) => {
    const scrypt = jest.spyOn(crypto, 'scrypt');
    try {
      await expect(authenticate(users, user, password)).resolves.toBe(expected);
      expect(scrypt).toHaveBeenCalledTimes(1);
    } finally {
      scrypt.mockRestore();
    }
  });

  test('without hashed passwords no scrypt check is done', async () => {
    const scrypt = jest.spyOn(crypto, 'scrypt');
    try {
      await expect(authenticate([{ user: 'a', password: 'b' }], 'a', 'b')).resolves.toBe(true);
      await expect(authenticate([{ user: 'a', password: 'b' }], 'x', 'b')).resolves.toBe(false);
      expect(scrypt).not.toHaveBeenCalled();
    } finally {
      scrypt.mockRestore();
    }
  });

  test('empty passwords are never valid', async () => {
    await expect(authenticate([{ user: 'a', password: '' }], 'a', '')).resolves.toBe(false);
  });
});

describe('LoginLimiter (review fixes)', () => {
  test('keys have a fixed size whatever the user name', () => {
    expect(LoginLimiter.key('1.2.3.4', 'x'.repeat(1e6))).toHaveLength(64);
  });

  test('a flood of other user names does not lift a block', () => {
    const limiter = new LoginLimiter({ maxAttempts: 5, blockTimeMs: 60000, maxEntries: 100 });
    const admin = LoginLimiter.key('1.1.1.1', 'admin');
    for (let i = 0; i < 5; i++) limiter.fail(admin, 0);
    for (let i = 0; i < 10000; i++) limiter.fail(LoginLimiter.key('1.1.1.1', `user${i}`), 1);
    expect(limiter.blockedFor(admin, 2)).toBeGreaterThan(0);
    expect(limiter.entries.size).toBeLessThanOrEqual(1000);
  });
});

describe('scrypt concurrency', () => {
  test('a burst of checks never runs more than the limit at the same time', async () => {
    const { MAX_CONCURRENT_SCRYPT } = require('../lib/password.js');
    const hash = await hashPassword('pw');
    const original = crypto.scrypt;
    let running = 0;
    let maxRunning = 0;
    const scrypt = jest.spyOn(crypto, 'scrypt').mockImplementation((...args) => {
      const callback = args[args.length - 1];
      running++;
      maxRunning = Math.max(maxRunning, running);
      original(...args.slice(0, -1), (err, key) => {
        running--;
        callback(err, key);
      });
    });
    try {
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) => verifyPassword(i === 5 ? 'pw' : 'no', hash))
      );
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(maxRunning).toBe(MAX_CONCURRENT_SCRYPT);
    } finally {
      scrypt.mockRestore();
    }
  });
});
