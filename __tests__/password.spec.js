'use strict';

const { hashPassword, verifyPassword, isPasswordHash } = require('../lib/password.js');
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
