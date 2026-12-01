# Runnerty ChangeLog

# [3.6.1](01/12/2026)

### Bug Fixes

- **process:** `SIGINT` and `SIGTERM` did not wait for the running chains: runnerty exited at once. A dependency sends the signal again to the process as soon as it receives it, and that echo was taken as the second signal (the one that forces the exit). A signal that arrives less than 500 ms after the previous one is now ignored, so the first one waits for the running chains and a second one still forces the exit.
- **queues:** a chain queued while runnerty was starting (a trigger fired before the queues were ready) was lost. It now runs as soon as the queues are loaded.

<a name="3.6.1"></a>

# [3.6.0](01/12/2026)

### Upgrade notes

Most of the changes below are bug and security fixes. Before upgrading, check these points:

- **Node.js 22.13 or later is required.** Node 18 and 20 are end-of-life, and several updated dependencies need Node 22. With an older Node, runnerty exits on startup with a message showing the required version.
- **API secret.** The placeholder `YOUR_SECRET` is no longer accepted. Set `general.api.secret`; without it a random secret is used and the tokens are not valid after a restart. Tokens signed with `YOUR_SECRET` are rejected.
- **API passwords.** Empty passwords are no longer valid. Plain text passwords still work, with a warning on startup: hash them with `runnerty hash-password`.
- **API TLS.** With `ssl` enabled, `key` and `cert` are required: runnerty no longer falls back to plain HTTP.
- **Exit codes.** Fatal errors exit with code 1 (it was 0). With `--end`, the exit code is 1 if a forced chain ends with error, and runnerty waits for every iteration of an iterable chain.
- **Overwritten custom values** (API `forceStart`, `--custom_values`, runnerty.io) only apply to that execution; they no longer stay for the next ones.
- **Trigger servers** (`general.servers`): each server only requires its own authentication and only serves its own endpoints.
- **Calendars:** recurring events are applied on every occurrence, and the end of an event is exclusive.
- **Interpreter** (`@runnerty/interpreter-core` 3.1.3): `@ADD` adds its arguments instead of joining them (`@ADD(2,3)` was `"023"`), and values can reference other values.
- **CLI:** the legacy short flags (`-fp`, `-fd`, `-fpd`, `-en`, `-sg`, `-ws`) keep working; the help shows the long options.

### Security

- **api:** requests with an invalid body (e.g. malformed JSON) could skip the JWT check and reach the routes. Authentication is now checked before parsing the body and errors never fall through to the routes.
- **api:** the placeholder secret `YOUR_SECRET` is no longer accepted. If `general.api.secret` is not set, a random secret is generated on startup (tokens are not valid after a restart).
- **api:** `token_expiration_time` (seconds) is now applied to the issued tokens.
- **api:** credentials are compared in constant time.
- **api:** errors are returned as JSON without stack traces.
- **api / servers:** with `ssl` enabled but without `key` or `cert`, the API and the trigger servers started on plain HTTP. They now refuse to start, before opening any port.
- **api:** failed logins are limited: after `general.api.login_max_attempts` failures (default 5) of the same IP and user, `POST /auth` answers `429` (with `Retry-After`) for `login_block_time` (default `15m`). `0` disables it. Failed logins are logged.
- **api:** new `general.api.trust_proxy` (express `trust proxy`: `true`, number of proxies, IPs/subnets or `loopback`...). Behind a reverse proxy it makes the login attempts limit and the logs use the client IP; without it `X-Forwarded-For` is ignored, so it cannot be used to skip the limit. An invalid value stops the startup with a clear message.
- **api:** user passwords can be stored as scrypt hashes instead of plain text: generate them with `runnerty hash-password` (plain text passwords keep working). When hashes are used, every login attempt costs the same time whatever the user, so the response time does not reveal which users exist. Empty passwords are never valid.
- **api:** the `POST /auth` body is limited to 10kb, and the failed login limit keeps a bounded amount of memory without letting a flood of user names lift a block. Attempts are counted before the password is checked, so a burst of parallel requests cannot exceed the limit. A warning is logged when requests come through a proxy (`X-Forwarded-For`) or a unix socket without `trust_proxy`.

### Features

- **calendars:** on startup, calendars referenced by triggers (`calendars.allow` / `calendars.disallow`) that are not loaded are reported (the trigger ignores them, so a typo went unnoticed).
- **cli:** `runnerty hash-password` prints a scrypt hash for `general.api.users` (hidden prompt, or stdin: `printf '%s' "$PASSWORD" | runnerty hash-password`).

### Bug Fixes

- **api:** `POST /auth` and `GET /health` only worked without a token when `basePath` was `/runnerty`. They now follow the configured `basePath`.
- **api:** `GET /process/:chainId/:uniqueId/:processId` always failed with 500.
- **api:** unknown chains returned `200 {}` instead of `404` in `GET /chain` and `GET /processes`.
- **api:** `POST /process/retry|end|kill` ignored the default `uniqueId` (`<chainId>_main`) and the user in the logs was always `undefined`.
- **api:** `POST /process/end` with `continueChain` failed when restarting the chain processes.
- **api:** `POST /process/retry` ignored `once`: with `once: true` (or `"true"`) the process now runs just once, without its configured retries.
- **api:** `POST /process/end` continued the chain when `continueChain` was the string `"false"` (form bodies).
- **api:** `login_max_attempts` can be set from an environment variable (`@ENV(...)`).
- **core:** forced executions (`-f`) without `-fd` threw a `TypeError` when a process with dependent chains ended.
- **core:** when a chain ended, the other chains (running or already finished) were rescheduled and lost the input values and overwritten custom values of their execution (also used by the API to retry or end a process).
- **core:** the `input` of a chain was built with the custom values resolved in the previous execution, so a forced execution leaked its values into the next one. The context of each execution is now built from scratch.
- **core:** custom values overwritten in an execution (API `forceStart`, runnerty.io, `--custom_values`) persisted in later executions of the chain.
- **core:** parallel iterable chains stored promises in the parent process child chains, breaking its status and `stop`.
- **core:** `process.end(false)` / `process.error(false, false)` still sent notifications and wrote the output.
- **core:** numeric `depends_process` comparisons truncated decimals (`1.5 $gt 1.2` was false).
- **core:** `input_values` given as a JSON string were ignored.
- **queues:** a chain that failed to start blocked its queue forever.
- **config:** config, plan and chain files no longer need write permissions (read-only volumes).
- **config:** remote (URL) config and plan files were never loaded, and basic auth credentials were not sent.
- **config:** in a remote config the expressions of `defaults` were evaluated once when loading; they are now kept for each execution, as in a local config.
- **plan:** in a remote plan, `chain_path` references are resolved against the URL of the plan (they were looked up on the local disk), and its credentials are only sent to the same origin.
- **calendars:** calendars from `general.calendars` are registered with the configured name (the file name keeps working as an alias). URL calendars were never loaded; now they are, and an unreachable URL is logged without stopping the startup.
- **calendars:** recurring events (`RRULE`, with `EXDATE`) are now applied on every occurrence (only the first one counted), and the end of an event is exclusive, as in iCalendar (a chain scheduled exactly at the end of an event now runs).
- **servers:** all `general.servers` shared one express app: the authentication of a server applied to the others (a server with `apikey` also required the `users` of another one) and every endpoint answered on every port. Each server now has its own app. Two `unix_socket` servers were rejected as duplicated, the api key is compared in constant time and errors are answered as JSON.
- **notifiers:** a notifier type missing from the modules path caused an infinite loop.
- **cli:** fatal errors (missing config, unknown forced chain...) exited with code 0; `-f UNKNOWN --end` never exited.
- **cli:** `--end` now exits with code 1 if a forced chain ends with error, and waits correctly for chains with retries.
- **cli:** `--end` with a forced iterable chain exited (with code 0) when the first iteration finished. It now waits for every iteration and its exit code reflects all of them.
- **cli:** `migrate-cron` tried to run the project after migrating it.
- **cli:** `new` and `add` failed with paths containing spaces.
- **runnerty.io:** each reconnection started a new health check loop.
- **cli:** `Runnerty stopped.` was printed after any CLI command (`new`, `add`...), not only when the orchestrator was running.
- **process:** `SIGTERM` is now handled like `SIGINT` (waits for running chains; a second signal forces the exit).
- **logs:** several debug/error messages were logged character by character.
- **core:** a failing notification could leave a process or a chain stuck (a process never settled; a chain did not start its dependent chains). Notification errors are now logged and never interrupt the execution.
- **plan:** an invalid plan file reported `[object Object]` instead of the validation error.

### Removed

- **cli:** `--memorylimit` code (the option was never declared and it rewrote the global npm `runnerty` binary).

### Maintenance

- **lint:** ESLint migrated to flat config (`eslint.config.js`). Babel parser removed.
- **lint:** technical debt cleaned up and the ESLint recommended rules enforced as errors (no warnings left): `Object.hasOwn`, no rethrowing `try/catch`, errors keep their `cause`, no `async` promise executors.
- **ci:** workflow runs on `main` with Node 22 and 24.
- **tests:** end-to-end tests against a live instance, observed through the API: scheduled triggers, calendars, server triggers, timeouts, `chain_path`, output filter/order and shutdown.
- **engines:** Node `>=22.13.0` is required (Node 18 and 20 are end-of-life; several dependencies already required Node 18+, and the updated ones load ES modules with `require()`).
- **dependencies:** minor/patch updates (axios 1.21, express 4.22, ajv 8.20, helmet 8.3, lodash 4.18, morgan 1.12, socket.io-client 4.8.4, winston 3.19, among others).
- **dependencies:** `@runnerty/interpreter-core` 3.1.3 and `@runnerty/module-core` 3.1.4 (security updates and bug fixes): `npm audit` reports no vulnerabilities.
- **dependencies:** major updates: commander 15, cron-parser 5, node-ical 0.27, better-ajv-errors 3, dotenv 18, npm-package-arg 13; dev: jest 30, eslint 10.
- **dependencies:** removed `colors` (pinned to 1.4.0 after the sabotaged 1.4.1), `chalk` and `boxen`: the CLI uses Node's `util.styleText`, which also disables colors when the output is not a terminal.
- **cli:** the legacy multi-letter short flags (`-fp`, `-fd`, `-fpd`, `-en`, `-sg`, `-ws`) keep working, although commander no longer supports them: they are translated to their long option. The help now shows the long options.
- **cli:** the Node version check runs synchronously before anything else and exits with code 1.
- **package:** only `index.js`, `lib/`, `ws-api/` and the docs are published (test logs and repository config were included). Removed the non-existent `bin` directory and unused dev dependencies.

<a name="3.6.0"></a>

# [3.5.0](08/10/2024)

### Features

- **depends-process** new process status conditions
- **dependencies:** minor dependency updates

<a name="3.5.0"></a>

# [3.4.4](03/11/2023)

### Features

- **dependencies:** upgrade interpreter-core

<a name="3.4.4"></a>

# [3.4.3](31/10/2023)

### Features

- **common:** return shared output data on error
- **dependencies:** minor dependency updates

<a name="3.4.3"></a>

# [3.4.2](07/09/2023)

### Features

- **api:** allowed to include a general base path to the endpoint
- **api:** silent mode is included in the API log

<a name="3.4.2"></a>

# [3.4.1](06/09/2023)

### Bug Fixes

- **api:** health api typo

# [3.4.0](06/09/2023)

### Features

- **api:** access to health api allowed without authentication
- **dependencies:** minor dependency updates

<a name="3.3.6"></a>

# [3.3.6](09/08/2023)

### Bug Fixes

- **api:** problems with jwt session generation

### Features

- **dependencies:** minor dependency updates

<a name="3.3.5"></a>

# [3.3.5](02/08/2023)

### Features

- **dependencies:** minor dependency updates

<a name="3.3.4"></a>

# [3.3.4](28/11/2022)

### Features

- **dependencies:** minor dependency updates

### Bug Fixes

- **common:** in iterable chains only the first value of the input was accessible

<a name="3.3.3"></a>

# [3.3.3](28/06/2022)

### Features

- **dependencies:** minor dependency updates

<a name="3.3.2"></a>

# [3.3.2](06/05/2022)

### Features

- **dependencies:** minor dependency updates

<a name="3.3.1"></a>

# [3.3.1](14/04/2022)

### Features

- **dependencies:** minor dependency updates

<a name="3.3.0"></a>

# [3.3.0](5/2/2022)

### Features

- **common:** by default the environment variables will be read from the `.env` file in the root directory if it exists or from the file specified by cli in env-file
- **cli:** new option --env-file, for reading environment variables from the path of the specified file
- **interpreter:** new @GENV and @ENV functions for reading environment variables

<a name="3.2.7"></a>

# [3.2.7](3/2/2022)

### Bug Fixes

- **common:** fixed empty values comparison in process dependencies (depends_process)

<a name="3.2.6"></a>

# [3.2.6](31/12/2021)

### Features

- **dependencies:** minor dependency updates

<a name="3.2.5"></a>

# [3.2.5](31/12/2021)

### Bug Fixes

- **common:** force refresh of custom_values on each execution of a chain
- **interpreter:** problems with the replacement of environment variables

### Features

- **dependencies:** minor dependency updates

<a name="3.2.4"></a>

# [3.2.4](04/10/2021)

### Bug Fixes

- **common:** correction in loading the default configuration values of chais notifications from the config.json file
- **common:** correction of a problem that could cause a chain to never finish when retries are used (module-core upgrade)
- **common:** improved module loading error control

### Features

- **dependencies:** minor dependency updates

<a name="3.2.3"></a>

# [3.2.3](14/06/2021)

### Bug Fixes

- **api:** the force execution api did not send a response

<a name="3.2.2"></a>

# [3.2.2](31/05/2021)

### Bug Fixes

- **common:** correction in the loading of default configuration values from config.json file

### Tests

- **common:** specific test for load testing and overwriting of default values

<a name="3.2.1"></a>

# [3.2.1](21/05/2021)

### Bug Fixes

- **common:** downgrade of the ajv dependency due to compatibility issues with "better-ajv-errors", caused error when trying to display a clearer description of schema compliance errors

<a name="3.2.0"></a>

# [3.2.0](25/04/2021)

### Features

- **common:** new default configuration for all chains and processes (config.json/defaults)
- **common:** a new possibility is enabled to execute a specific process (-fp) and indicate whether its dependencies should be executed (-fpd) or not
- **common:** graceful shutdown, wait for the end of the chains that are running
- **common:** takes over functionalities of runnerty-cli
- **dependencies:** minor dependency updates

### Bug Fixes

- **common:** in some cases a process with complex dependencies that should not be executed could cause the chain to never finish

### Tests

<a name="3.1.0"></a>

# [3.1.0](27/02/2021)

### Features

- **common:** new chain value exposed CHAIN_QUEUE
- **telemetry:** new chain properties to disable "remoteControl" and sync of "events" and "chain"
- **telemetry:** new meta chain properties to set extra_id
- **dependencies:** minor dependency updates
- **common:** code cleaning and refactoring

### Bug Fixes

- **common:** chain never ends when a process dependent on another that triggers the execution of an iterable chain (with errors) is ignored
- **common:** in complex circumstances a chain with failed processes might not finish
- **common:** minor problems with the use of queues
- **telemetry:** send ended_at on process error

### Tests

- **common:** chains dependences test
- **common:** process dependent on iterable failed ignored with end of chain

<a name="3.0.2"></a>

# [3.0.2](8/02/2021)

### Bug Fixes

- **telemetry:** error blocking plan synchronization in runnerty.io when starting connection

<a name="3.0.1"></a>

# [3.0.1](5/02/2021)

### Features

- **telemetry:** sending of chain namespace and meta
- **telemetry:** If runnerty.io connection is enabled, by default it will wait for a connection before running to avoid loss of events, a timeout can also be established. Configurable from config.json/runnerty.io/ waitForConnection and connectionTimeout
- **dependencies:** minor dependency updates

<a name="3.0.0"></a>

# [3.0.0](31/01/2021)

### Features

- **common:** improvements in the behavior of dependencies between chains
- **common:** the definition of Runnerty modules is externalized to a package [module-core](https://www.npmjs.com/package/@runnerty/module-core)
- **common:** output_fiter: new process property that allows filtering of output_data and extra_output (JSON)
- **common:** output_order: new process property that allows sort of output_data and extra_output (JSON)
- **common:** improvements in reading and parsing calendars (ics)
- **common:** loading calendars by url (ics)
- **common:** code cleaning and refactoring
- **common:** new metadata fields for chains
- **cli:** when we force the execution of a chain only this one will be executed and its dependents, the triggers of the chains will be ignored.
- **cli:** error message is displayed when we indicate a non-existent chainId when forcing an execution
- **cli:** new namespace functionality that allows/disallows to indicate the namespace of the chains to be loaded or ignored
- **interpreter:** Added new UUID functions
- **interpreter:** Added new HTML ESCAPE/UNESCAPE functions
- **telemetry:** sending of plan in case of reconnection
- **dependencies:** minor dependency updates

### Breaking Changes

#### Chain dependencies

- When **depends_chains/chain_id** is defined in a determined chain, the dependent chain will be executed as soon as the depended one finishes.
- When **depends_chains/chain_id+process_id** is defined in a determined chain, that dependent chain will be executed as soon as the defined process finishes. The depended chain will wait until the dependent chain finishes. This behaviour is similar to how **iterable chains** works on Runnerty v2.
- On the other hand, **Iterable chains** definition is not altered at all. Iterable chains in Runnerty v2 are fully compatible with Runnerty v3.

#### Forced chain execution (CLI)

- When we **force the execution** of a chain that chain is inmediately executed. Triggers will be ignored; if that chain have any dependent chain, they will not be executed.
- New parameter **-fd** (force dependents) when we **force execution**. When we force the execution of a chain with arg **-fd** it will also force the execution of its dependent chains.
- Error message is displayed when we indicate a non-existent chainId while forcing an execution.

## Modules

- Runnerty v3.x is not compatible with versions of modules lower than v3.x

<a name="2.9.0"></a>

# [2.9.0](24/12/2020)

### Features

- **common:** the option of iterating over an array of strings is enabled, indicating in "input" the name of the variable instead of the mapping object

<a name="2.8.3"></a>

# [2.8.3](22/12/2020)

### Features

- **dependencies:** minor dependency updates

<a name="2.8.2"></a>

# [2.8.2](12/11/2020)

### Bug Fixes

- **common:** windows incompatibility fix related to node_modules access

<a name="2.8.1"></a>

# [2.8.1](10/11/2020)

### Features

- **dependencies:** minor dependency updates

### Bug Fixes

- **telemetry:** sending of plan in case of reconnection

### Tests

- **common:** schemas update

<a name="2.8.0"></a>

# [2.8.0](21/10/2020)

### Features

- **telemetry:** sending the plan to runnerty.io is enabled
- **dependencies:** minor dependency updates
- **servers:** request limiter available
- **common:** code cleaning and refactoring

### Bug Fixes

- **common:** an error in the writing of the output log can cause the closing of the application

<a name="2.7.1"></a>

# [2.7.1](04/09/2020)

### Features

- **common:** code cleaning and refactoring
- **dependencies:** minor dependency updates

### Bug Fixes

- **common:** inclusion of childs_chains_status in process cleaning function

<a name="2.7.0"></a>

# [2.7.0](28/07/2020)

### Features

- **telemetry:** bidirectional communication with runnerty.io via websockets
- **telemetry:** ready to be able to run and kill chains remotely from runnerty.io
- **servers:** basic auth and apikey authentication available
- **common:** replacement of global by runtime class
- **common:** maximum size limitation of objects for the interpreter
- **common:** code cleaning and refactoring
- **dependencies:** minor dependency updates

### Bug Fixes

- **common:** incorrect notification of failed chain before the end of all processes when running in parallel

<a name="2.6.6"></a>

# [2.6.6](03/06/2020)

### Bug Fixes

- **api:** minor fixes

<a name="2.6.5"></a>

# [2.6.5](01/06/2020)

### Features

- **common:** code cleaning and refactoring
- **dependencies:** minor dependency updates

### Bug Fixes

- **common:** fix write output issue

<a name="2.6.4"></a>

# [2.6.4](25/05/2020)

### Features

- **common:** code cleaning and refactoring
- **dependencies:** minor dependency updates

### Bug Fixes

- **common:** error when trying to load a plan with links chain_path
- **common:** minor fixes

### Tests

- **common:** new plan links chain_path

<a name="2.6.3"></a>

# [2.6.3](17/05/2020)

### Features

- **common:** minor fixes

<a name="2.6.2"></a>

# [2.6.2](16/05/2020)

### Features

- **common:** code cleaning and refactoring
- **common:** minor fixes
- **dependencies:** minor dependency updates

<a name="2.6.1"></a>

# [2.6.1](11/05/2020)

### Bug Fixes

- **common:** fix typo bug

<a name="2.6.0"></a>

# [2.6.0](08/05/2020)

### Features

- **common:** code cleaning and refactoring
- **common:** modified default behavior, when a process fails the chain fails
- **common:** new default properties for processes [docs](./docs/chains.md)
- **common:** improvements in handling chains retries [docs](./docs/chains.md)
- **dependencies:** minor dependency updates
- **dependencies:** replaced request by axios module
- **interpreter:** new date interpreter functions (`DATEFORMAT` and `LASTDAY`) [docs](./docs/functions.md)

### Bug Fixes

- **common:** end of chain ignoring `retry` in progress
- **common:** minor fixes

### Tests

- **common:** new retry test
- **common:** new customsvalues and inputvalues test

<a name="2.5.1"></a>

# [2.5.1](3/12/2019)

### Features

- **dependencies:** minor dependency updates

### Bug Fixes

- **common:** avoid abortion in uncaughtException

<a name="2.5.0"></a>

# [2.5.0](16/10/2019)

### Features

- **common:** error reporting improvement
- **common:** add --end parameter
- **telemetry:** runnerty.io communication debug
- **telemetry:** add execution version on access communication
- **telemetry:** historicize iter-serie process executionId
- **dependencies:** minor dependency updates
- **dependencies:** ajv 6 JSON Schema draft-07 compatibility

### Tests

- **common:** update tests to match changes and generate new

### Bug Fixes

- **common:** wrong notification order
- **common:** incorrect log messages visualization
- **common:** complex prod depen. could cause double exec
- **telemetry:** async pre-death communication resolved

<a name="2.4.0"></a>

# [2.4.0](23/09/2019)

### Features

- **telemetry:** beta telemetry service runnerty.io!
- **common:** standard Node.js module resolution paths
- **common:** it is possible to indicate the plan object in config.json
- **common:** capture of errors uncaught in executors
- **dependencies:** minor dependency updates

### Tests

- **common:** new general tests

### Bug Fixes

- **common:** correction of errors related to the end of iterable strings in case of process error
- **interpreter:** path&urlParse avoid excep. without value

<a name="2.3.0"></a>

# [2.3.0](04/07/2019)

### Features

- **servers:** the use of servers is allowed directly without creating a custom trigger
- **servers:** more information about servers is included [docs](./docs/triggers.md)
- **dependencies** minor dependency updates

<a name="2.2.0"></a>

# [2.2.0-rc1](29/05/2019)

### Features

- **cors:** API cors config is enabled [docs](./docs/api.md)
- **telemetry** alpha telemetry service runnerty.io
- **dependencies** update

### Bug Fixes

- **queues:** there may be overlapping chains where no queue indicates

### Tests

- **common:** fix general tests
- **common:** fix general tests

<a name="2.1.3"></a>

# [2.1.3](04/01/2019)

### Tests

- **common:** more general tests added to the project

### Bug Fixes

- **triggers:** trim function remove line terminator characters

<a name="2.1.2"></a>

# [2.1.2](18/12/2018)

### Bug Fixes

- **common:** errors in the execution of an iterable processes can cause looped

<a name="2.1.1"></a>

# [2.1.1](18/07/2018)

### Bug Fixes

- **common:** CPU 100% usage trying interpret functions of the config

<a name="2.1.0"></a>

# [2.1.0](17/07/2018)

### Features

- **triggers:** servers support. [docs](./docs/triggers.md)
- **interpreter:** string function `GVQ/GETVALUEQUOTED` and `GV` allows quote param. [docs](./docs/functions.md)
- **common:** input/custom_values with more than one object level are converted to key/value. [docs](./docs/usage.md)
- **common:** add config crypto to set password crypto algorithm
- **common:** support Node.js 10.x

### Bug Fixes

- **common:** typo
- **common:** replaceWithSmart (recursiveObjectInterpreter) ignore global_values when objParams is empty
- **common:** ws api custom_value wrong variable setting
- **common:** the functions of the config file are not interpreted
- **common:** output_share: overwriting config.global_values instead of config_raw
- **common:** ws customs_values overwrite default customs_values
- **common:** dynamic recalculate global_values to allow the use dates (@GETDATE)
- **cli:** input_values param ignored in command line force execution mode
- **interpreter:** stringifying errors as empty strings
- **interpreter:** error uncatched
- **interpreter:** logger removed from interpreter-functions throw errors
- **triggers:** compatibility in triggers with input_values that are not array
- **triggers:** triggers send chain information to the interpreter
- **triggers:** triggers send chain information to the interpreter
- **tests:** paths of the config test modules modified for global node_modules support

<a name="2.0.3"></a>

# [2.0.3](07/03/2018)

### Features

- **interpreter:** string function `quote` to quote given string. [docs](./docs/functions.md)
- **interpreter:** string function `stringify` to JSON stringify given object. [docs](./docs/functions.md)

### Bug Fixes

- **interpreter:** resolution of GetValue functions as values [docs](./docs/functions.md)

<a name="2.0.2"></a>

# [2.0.2](01/03/2018)

### Bug Fixes

- **interpreter:** remove float casting [docs](./docs/functions.md)

<a name="2.0.1"></a>

# [2.0.1](27/02/2018)

### Bug Fixes

- **triggers:** inaccessible trigger output [docs](./docs/triggers.md)

<a name="2.0.0"></a>

# [2.0.0](09/02/2018)

### Features

- **triggers:** triggers plugins to fire a chain execution. [docs](./docs/triggers.md)
- **interpreter:** functions that can used in the plan. [docs](./docs/functions.md)
- **queues:** add queues to avoid parallel executions and to establish priorities. [docs](./docs/queues.md)
- **cli:** add force execution and remote plan/config. [docs](./docs/usage.md)

### Tests

- **common:** add general tests to the project

### Bug Fixes

- **common:** several bug fixes
