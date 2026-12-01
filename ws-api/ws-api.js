'use strict';

const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const jwt = require('jsonwebtoken');
const { expressjwt: ejwt } = require('express-jwt');
const http = require('http');
const https = require('https');
const helmet = require('helmet');
const fs = require('fs');
const crypto = require('crypto');
const runtime = require('../lib/classes/runtime');
const logger = require('../lib/logger.js');
const pick = require('../lib/utils.js').pick;
const { authenticate, isPasswordHash, getDummyHash } = require('../lib/password.js');
const LoginLimiter = require('../lib/login-limiter.js');
const ms = require('ms');
const stringify = require('json-stringify-safe');

// Placeholder shipped in old default configs and docs. It must never be accepted as a real secret.
const PLACEHOLDER_SECRET = 'YOUR_SECRET';

/**
 * Normalizes the configured base path: '' (root), '/runnerty', '/a/b' (no trailing slash).
 */
function normalizeBasePath(basePath) {
  if (!basePath) return '';
  const trimmed = basePath.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.startsWith('/') ? trimmed : '/' + trimmed;
}

function resolveSecret(apiConfig) {
  if (apiConfig.secret && apiConfig.secret !== PLACEHOLDER_SECRET) {
    return apiConfig.secret;
  }
  logger.warn(
    'API: general.api.secret is not set (or uses the placeholder value). A random secret will be used: ' +
      'tokens will not be valid after a restart.'
  );
  return crypto.randomBytes(32).toString('hex');
}

function loginLimiterFromConfig(apiConfig) {
  // Values may come as strings from interpolated config (@ENV...):
  let maxAttempts = Number(apiConfig.login_max_attempts ?? 5);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 0) {
    logger.warn(`API: invalid general.api.login_max_attempts (${apiConfig.login_max_attempts}), using 5.`);
    maxAttempts = 5;
  }
  let blockTimeMs = ms('15m');
  if (apiConfig.login_block_time !== undefined) {
    const parsed =
      typeof apiConfig.login_block_time === 'number'
        ? apiConfig.login_block_time
        : ms(String(apiConfig.login_block_time));
    if (parsed > 0) {
      blockTimeMs = parsed;
    } else {
      logger.warn(`API: invalid general.api.login_block_time (${apiConfig.login_block_time}), using 15m.`);
    }
  }
  return new LoginLimiter({ maxAttempts, blockTimeMs });
}

/**
 * Values may come as strings from interpolated config (e.g. "@ENV(TRUST_PROXY)" -> "1"): "true"/"false" and numbers
 * are converted, other strings are IPs, subnets or names.
 */
function normalizeTrustProxy(trustProxy) {
  if (typeof trustProxy !== 'string') return trustProxy;
  const value = trustProxy.trim();
  if (value === '' || value === 'false') return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

/**
 * general.api.trust_proxy -> express 'trust proxy': which proxies are trusted to set X-Forwarded-For,
 * so req.ip (login attempts limit, logs) is the client IP and not the proxy IP.
 * Accepts true, a number of hops, IPs/subnets ('10.0.0.1', '10.0.0.0/8') or names ('loopback', 'uniquelocal').
 * @returns {boolean} Whether a proxy is trusted.
 */
function applyTrustProxy(app, configured) {
  const trustProxy = normalizeTrustProxy(configured);
  if (trustProxy === undefined || trustProxy === false) return false;
  try {
    app.set('trust proxy', trustProxy);
  } catch (err) {
    throw new Error(`API: invalid general.api.trust_proxy (${JSON.stringify(trustProxy)}): ${err.message}`, {
      cause: err
    });
  }
  if (trustProxy === true) {
    logger.warn(
      'API: trust_proxy is true, any X-Forwarded-For header is trusted. Use the number of proxies or their IPs if ' +
        'clients can reach the API directly.'
    );
  }
  return true;
}

// The token may come in the URL (?token=): it is never written to the request log.
function urlForLog(url) {
  return String(url).replace(/([?&](?:token|api_key)=)[^&#]*/gi, '$1[REDACTED]');
}

function requestUser(req) {
  return req.auth?.user;
}

/**
 * Creates the API express application (without listening).
 */
function createApp(apiConfig) {
  const app = express();
  const router = express.Router();
  const apiPlan = runtime.plan;
  const basePath = normalizeBasePath(apiConfig.basePath);
  const secret = resolveSecret(apiConfig);
  const users = apiConfig.users || [];
  const plainPasswordUsers = users.filter(u => !isPasswordHash(u.password)).map(u => u.user);
  if (plainPasswordUsers.length) {
    logger.warn(
      `API: users with a plain text password (${plainPasswordUsers.join(', ')}). ` +
        'Store a hash instead: generate it with "runnerty hash-password".'
    );
  }
  const loginLimiter = loginLimiterFromConfig(apiConfig);
  // Prepared in advance so the first login does not take longer:
  if (users.some(u => isPasswordHash(u.password))) getDummyHash();

  app.disable('x-powered-by');
  const trustProxy = applyTrustProxy(app, apiConfig.trust_proxy);
  if (!trustProxy) {
    // A proxy in front of the API without trust_proxy: every client has the proxy IP and the failed login limit
    // is shared by all of them (anyone could block a user). Warn once.
    let warned = false;
    app.use((req, res, next) => {
      if (!warned && req.headers['x-forwarded-for']) {
        warned = true;
        logger.warn(
          'API: requests with X-Forwarded-For but general.api.trust_proxy is not set: the client IP is the proxy IP ' +
            'and the failed login limit is shared by all the clients. Set trust_proxy (e.g. 1).'
        );
      }
      next();
    });
  }

  app.use((req, res, next) => {
    res.header('Content-Type', 'application/json');
    next();
  });

  // = SECURITY =====================================
  app.use(helmet());
  // = CORS =========================================
  app.use(cors(apiConfig.cors));
  // ================================================

  // = LOG ==========================================
  if (apiConfig.log_display_level && apiConfig.log_display_level !== 'silent') {
    morgan.token('url', req => urlForLog(req.originalUrl || req.url));
    app.use(morgan(apiConfig.log_display_level));
  }

  // = AUTH =========================================
  // Authentication is checked before parsing the body: a request without a valid token
  // must never reach a route, whatever its body contains.
  app.use(
    ejwt({
      secret,
      algorithms: ['HS256'],
      getToken: req => {
        // Gets token from authorization or url query
        if (req.headers.authorization && req.headers.authorization.split(' ')[0] === 'Bearer') {
          return req.headers.authorization.split(' ')[1];
        } else if (req.query && req.query.token) {
          return req.query.token;
        }
        return null;
      }
    }).unless({
      path: [`${basePath}/auth`, `${basePath}/health`]
    })
  );

  // = BODY =========================================
  // Small body for the login (the default limit_req is 20mb):
  app.use(`${basePath}/auth`, express.json({ limit: '10kb' }), express.urlencoded({ extended: true, limit: '10kb' }));
  app.use(
    express.urlencoded({
      extended: true
    })
  );
  app.use(
    express.json({
      limit: apiConfig.limit_req
    })
  );

  // = ROUTES =======================================
  app.use(basePath || '/', router);

  // = ERRORS =======================================
  // Always the last middleware. Responds JSON and never exposes stack traces.
  app.use((err, req, res, next) => {
    if (err.name === 'UnauthorizedError') {
      return res.status(401).send({ message: 'Unauthorized' });
    }
    const status = err.status || err.statusCode;
    if (status >= 400 && status < 500) {
      return res.status(status).send({ message: err.expose && err.message ? err.message : 'Bad request' });
    }
    logger.error('API error', err);
    return res.status(500).send({ message: 'Internal server error' });
  });

  /**
   * [POST] Auth. Generates JWT token.
   *
   * Body input:
   * - user (string)
   * - password (string)
   *
   * Output: object
   */
  router.post('/auth', async (req, res, next) => {
    try {
      const user = req.body?.user;
      const password = req.body?.password;

      if (!user) {
        return res.json({
          success: false,
          message: 'Authentication failed. User not found.'
        });
      }

      const limiterKey = LoginLimiter.key(req.ip, user);
      const blockedMs = loginLimiter.blockedFor(limiterKey);
      if (blockedMs) {
        res.set('Retry-After', String(Math.ceil(blockedMs / 1000)));
        return res.status(429).send({
          success: false,
          message: 'Too many failed login attempts. Try again later.'
        });
      }

      // The attempt is counted before checking the password: the check is asynchronous (scrypt), and counting it
      // afterwards would let a burst of parallel requests try many passwords before the first failure is recorded.
      loginLimiter.fail(limiterKey);
      const granted = await authenticate(users, user, password);

      if (!granted) {
        // User name sanitized: it comes from the request (no fake log lines).
        const userForLog = String(user)
          .slice(0, 64)
          .replace(/[\r\n]/g, ' ');
        logger.warn(`API: failed login for user "${userForLog}" from ${req.ip}`);
        return res.json({
          success: false,
          message: 'Authentication failed.'
        });
      }

      loginLimiter.reset(limiterKey);
      const signOptions = { algorithm: 'HS256' };
      if (apiConfig.token_expiration_time) {
        // Seconds
        signOptions.expiresIn = apiConfig.token_expiration_time;
      }
      const token = jwt.sign({ user: user }, secret, signOptions);
      res.json({
        success: true,
        message: 'Run your token!',
        token: token
      });
    } catch (err) {
      next(err);
    }
  });

  /**
   * [GET] health. Check runnerty instance health
   *
   * Output: object
   */
  router.get('/health', (req, res) => {
    res.end();
  });

  /**
   * [GET] Get al the chains in the current plan.
   *
   * Output: chains (JSON)
   */
  router.get('/chains', (req, res) => {
    const output = apiPlan.getAllChains(apiConfig.chainsFieldsResponse);
    res.send(stringify(output));
  });

  /**
   * [GET] Get all chain on specified status.
   *
   * Params input:
   * - status (string)
   *
   * Output:
   * - chains array (JSON)
   */
  router.get('/chains/status/:status', (req, res) => {
    const status = req.params.status;
    const output = apiPlan.getChainsByStatus(status, apiConfig.chainsFieldsResponse);
    res.send(stringify(output));
  });

  /**
   * [GET] Get chain for specified chainId
   *
   * Params input:
   * - chainId (string)
   * - uniqueId (string)
   *
   * Output: chain (JSON)
   */
  router.get('/chain/:chainId/:uniqueId', (req, res) => {
    const chainId = req.params.chainId;
    const uniqueId = req.params.uniqueId;
    const chain = apiPlan.getChainById(chainId, uniqueId);

    if (chain) {
      res.send(stringify(pick(chain, apiConfig.chainsFieldsResponse)));
    } else {
      res.status(404).send({ message: `Chain "${chainId}" not found` });
    }
  });

  /**
   * [POST] Force start a chain.
   *
   * Params input:
   * - chainId (string)
   *
   * Body input:
   * - input (objects array) input for an iterable chain
   * - custom_values (JSON) custom values to replace in chain processes
   * - processId (string) initial process
   */
  router.post('/chain/forceStart/:chainId', (req, res) => {
    const chainId = req.params.chainId;
    const body = req.body || {};
    const custom_values_str = JSON.stringify(body.custom_values);
    const input_str = JSON.stringify(body.input);

    logger.info(
      `API - CHAIN START FORCED by ${requestUser(req)}: chainId:${chainId}, process:${body.processId}, custom_values:${custom_values_str}, input:${input_str}`
    );
    try {
      runtime.plan.forceQueueChain(chainId, chainId + '_main', body.input, body.custom_values, body.processId);
      res.send();
    } catch (err) {
      res.status(404).send({ message: err.message });
    }
  });

  /**
   * [GET] Get all processes from a specified chain by chainId.
   *
   * Params input:
   * - chainId (string)
   * - uniqueId (string)
   *
   * Output: processes (objects array)
   */
  router.get('/processes/:chainId/:uniqueId', (req, res) => {
    const chainId = req.params.chainId;
    const uniqueId = req.params.uniqueId;
    const chain = apiPlan.getChainById(chainId, uniqueId);

    if (chain) {
      const pickedChain = pick(chain, apiConfig.chainsFieldsResponse);
      res.send(stringify(pickedChain.processes || []));
    } else {
      res.status(404).send({ message: `Chain "${chainId}" not found` });
    }
  });

  /**
   * [POST] Kills a non-iterable chain specified by chainId
   *
   * Params input:
   * - chainId (string)
   * - uniqueId (string)
   */
  router.post('/chain/stop/:chainId/:uniqueId', (req, res) => {
    const chainId = req.params.chainId;
    const uniqueId = req.params.uniqueId;

    try {
      apiPlan.stopChain(chainId, uniqueId);
      logger.info(`Chain "${chainId}" killed by ${requestUser(req)}`);
      res.json('');
    } catch (err) {
      res.status(404).send({ message: err.message });
    }
  });

  /**
   * [GET] Gets a process specified by chainId and processId
   *
   * Params input:
   * - chainId (string)
   * - uniqueId (string)
   * - processId (string)
   *
   * Output: process (object)
   */
  router.get('/process/:chainId/:uniqueId/:processId', (req, res) => {
    const chainId = req.params.chainId;
    const uniqueId = req.params.uniqueId;
    const processId = req.params.processId;

    const chain = apiPlan.getChainById(chainId, uniqueId);

    if (chain) {
      const process = chain.getProcessById(processId);
      if (process) {
        res.send(stringify(pick(process, apiConfig.processFieldsResponse)));
      } else {
        res.status(404).send({ message: `Process "${processId}" not found in chain "${chainId}"` });
      }
    } else {
      res.status(404).send({ message: `Chain "${chainId}" not found` });
    }
  });

  /**
   * Process retry. Tries to resume process stopped due to execution failure.
   * Body input:
   * - chainId (string) chain identificator
   * - uniqueId (string - default chainId + '_main') chain unique identificator
   * - processId (string) process identificator
   * - once (boolean - default false) true for retry execution just once,
   *   false for preconfigured retries
   */
  router.post('/process/retry', (req, res) => {
    const body = req.body || {};
    const chainId = body.chainId;
    const uniqueId = body.uniqueId || chainId + '_main';
    const processId = body.processId;
    // Also from urlencoded bodies ('true'/'false' strings):
    const once = body.once === true || body.once === 'true';

    logger.info(`Retrying process "${processId}" from chain "${chainId}" by ${requestUser(req)}`);

    const chain = apiPlan.getChainById(chainId, uniqueId);

    if (chain) {
      const process = chain.getProcessById(processId);
      if (process) {
        if (process.isErrored()) {
          res.json('');
          process.start(true, once).catch(err => {
            logger.error('Retrying process:' + err);
          });
        } else {
          res.status(423).send({ message: `Process "${processId}" from chain "${chainId}" is not in errored status` });
        }
      } else {
        res.status(404).send({ message: `Process "${processId}" not found in chain "${chainId}"` });
      }
    } else {
      res.status(404).send({ message: `Chain "${chainId}" not found` });
    }
  });

  /**
   * End process. Tries to set chain's process to end.
   * Body input:
   * - chainId (string) chain identificator
   * - uniqueId (string - default chainId + '_main') chain unique identificator
   * - processId (string) process identificator
   * - continueChain (boolean - default false) true to continue chain's
   *   execution processes, false to stop chain execution.
   */
  router.post('/process/end', (req, res) => {
    const body = req.body || {};
    const chainId = body.chainId;
    const uniqueId = body.uniqueId || chainId + '_main';
    const processId = body.processId;
    // Also from urlencoded bodies ('true'/'false' strings):
    const continueChain = body.continueChain === true || body.continueChain === 'true';

    logger.info(`Setting process "${processId}" to end, from chain "${chainId}" by ${requestUser(req)}`);

    const chain = apiPlan.getChainById(chainId, uniqueId);

    if (chain) {
      const process = chain.getProcessById(processId);
      if (process) {
        if (!process.isEnded() && !process.isRunning()) {
          res.json();

          process.execute_return = '';
          process.execute_err_return = '';
          process.end().catch(err => {
            logger.error(`Error setting process "${processId}" from chain "${chainId}" to end: ${err}`);
          });

          if (continueChain) {
            chain.startProcesses({}).catch(err => {
              logger.error(
                `Error in startProcesses next to set end process "${processId}" from chain "${chainId}" by ${requestUser(req)}:` +
                  err
              );
            });
          }
        } else {
          res.status(423).send({
            message: `It's not possible to set process "${processId}" from chain "${chainId}" to end because it's ${process.status}`
          });
        }
      } else {
        res.status(404).send({ message: `Process "${processId}" not found in chain "${chainId}"` });
      }
    } else {
      res.status(404).send({ message: `Chain "${chainId}" not found` });
    }
  });

  /**
   * Process kill. Tries to kill a chain's process.
   * Body input:
   * - chainId (string) chain identificator
   * - uniqueId (string - default chainId + '_main') chain unique identificator
   * - processId (string) process identificator
   */
  router.post('/process/kill', (req, res) => {
    const body = req.body || {};
    const chainId = body.chainId;
    const uniqueId = body.uniqueId || chainId + '_main';
    const processId = body.processId;

    logger.info(`Killing process "${processId}" from chain "${chainId}" by ${requestUser(req)}`);

    const chain = apiPlan.getChainById(chainId, uniqueId);

    if (chain) {
      const process = chain.getProcessById(processId);
      if (process) {
        if (process.isRunning()) {
          res.send();
          process.stop(requestUser(req) + ' REQUEST KILL PROCESS ' + processId + ' FROM CHAIN ' + chainId);
        } else {
          res.status(423).send({
            message: `Is not posible kill process "${processId}" from chain "${chainId}" to end because is ${process.status}`
          });
        }
      } else {
        res.status(404).send({ message: `Process "${processId}" not found in chain "${chainId}"` });
      }
    } else {
      res.status(404).send({ message: `Chain "${chainId}" not found` });
    }
  });

  return app;
}

/**
 * Starts the private API server (HTTPS, UNIX socket or HTTP) from runtime.config.general.api.
 */
function startApi() {
  const apiConfig = runtime.config.general.api;
  const app = createApp(apiConfig);
  const basePathMsg = apiConfig.basePath ? ` (base path: ${normalizeBasePath(apiConfig.basePath)})` : '';
  let server;
  let port;

  // A configuration that asks for TLS must never fall back to plain HTTP:
  if (apiConfig.ssl && !(apiConfig.key && apiConfig.cert && apiConfig.port)) {
    throw new Error('API: general.api.ssl is enabled but key, cert and port are required. The API is not started.');
  }

  if (apiConfig.ssl && apiConfig.key && apiConfig.cert && apiConfig.port) {
    server = https.createServer(
      {
        key: fs.readFileSync(apiConfig.key, 'utf8'),
        cert: fs.readFileSync(apiConfig.cert, 'utf8')
      },
      app
    );
    port = apiConfig.port;
    logger.info(`Starting [HTTPS] private API on port ${port}${basePathMsg}`);
  } else if (apiConfig.unix_socket) {
    server = http.createServer(app);
    port = apiConfig.unix_socket;
    logger.info(`Starting [UNIX SOCKET] private API on ${port}${basePathMsg}`);
    if (!normalizeTrustProxy(apiConfig.trust_proxy)) {
      logger.warn(
        'API: on a unix socket there is no client IP: the failed login limit is per user for all the clients. ' +
          'Set general.api.trust_proxy if a proxy sets X-Forwarded-For.'
      );
    }
  } else if (apiConfig.port) {
    server = http.createServer(app);
    port = apiConfig.port;
    logger.info(`Starting [HTTP] private API on port ${port}${basePathMsg}`);
  }

  if (server) {
    server.on('error', err => {
      logger.error('Cannot start the API server', err);
    });
    server.listen(port, () => {
      logger.info('Listening...');
    });
  } else {
    logger.error('Not private API server provided');
  }
  return server;
}

module.exports = startApi;
module.exports.createApp = createApp;
module.exports.normalizeBasePath = normalizeBasePath;
module.exports.normalizeTrustProxy = normalizeTrustProxy;
module.exports.urlForLog = urlForLog;
