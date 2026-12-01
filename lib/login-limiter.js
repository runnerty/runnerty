'use strict';

const crypto = require('crypto');

/**
 * In-memory limit of failed logins.
 * After `maxAttempts` failures of the same key within `blockTimeMs`, the key is blocked for `blockTimeMs`.
 * A successful login resets the key. `maxAttempts` = 0 disables the limit.
 */
class LoginLimiter {
  constructor({ maxAttempts = 5, blockTimeMs = 15 * 60 * 1000, maxEntries = 10000 } = {}) {
    this.maxAttempts = maxAttempts;
    this.blockTimeMs = blockTimeMs;
    this.maxEntries = maxEntries;
    this.entries = new Map();
  }

  // Fixed size key: the user name comes from the request and may be huge.
  static key(ip, user) {
    return crypto.createHash('sha256').update(`${ip}|${user}`).digest('hex');
  }

  /**
   * Milliseconds the key is still blocked (0 if it is not blocked).
   */
  blockedFor(key, now = Date.now()) {
    if (!this.maxAttempts) return 0;
    const entry = this.entries.get(key);
    if (!entry) return 0;
    if (entry.blockedUntil > now) return entry.blockedUntil - now;
    if (now - entry.firstFailure >= this.blockTimeMs) this.entries.delete(key);
    return 0;
  }

  fail(key, now = Date.now()) {
    if (!this.maxAttempts) return;
    let entry = this.entries.get(key);
    if (!entry || now - entry.firstFailure >= this.blockTimeMs) {
      entry = { failures: 0, firstFailure: now, blockedUntil: 0 };
    }
    entry.failures += 1;
    if (entry.failures >= this.maxAttempts) entry.blockedUntil = now + this.blockTimeMs;
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.prune(now);
  }

  reset(key) {
    this.entries.delete(key);
  }

  // Bounded memory. Blocked keys are kept (dropping them would let a flood of other user names lift a block);
  // they are only dropped past a hard limit far above maxEntries.
  prune(now) {
    if (this.entries.size <= this.maxEntries) return;
    for (const [key, entry] of this.entries) {
      if (entry.blockedUntil <= now && now - entry.firstFailure >= this.blockTimeMs) this.entries.delete(key);
    }
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries) break;
      if (entry.blockedUntil <= now) this.entries.delete(key);
    }
    const hardLimit = this.maxEntries * 10;
    for (const key of this.entries.keys()) {
      if (this.entries.size <= hardLimit) break;
      this.entries.delete(key);
    }
  }
}

module.exports = LoginLimiter;
