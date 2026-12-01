const utils = require('../lib/utils');
const loadConfigSection = utils.loadConfigSection;

const basic_config_mockup = {
  executors: [{ id: 'shell_default', type: '@runnerty/executor-shell' }],
  general: {
    api: {
      port: 3456,
      secret: 'YOUR_SECRET',
      limit_req: '20mb',
      propertiesExcludesInResponse: [Array]
    },
    planFilePath: '~/plan.json'
  },
  notifiers: [],
  global_values: [],
  historyEnabled: false
};

describe('loadConfigSection function', () => {
  it('throws an error when config is undefined', async () => {
    await expect(loadConfigSection()).rejects.toThrow('config must be defined.');
  });

  it('rejects when the section is not defined in an empty config', async () => {
    await expect(loadConfigSection({}, 'executors')).rejects.toEqual('Section executors not found in config file.');
  });

  it('rejects when the section is not defined in the config file', async () => {
    await expect(loadConfigSection(basic_config_mockup, 'fake_section', 'id_config')).rejects.toEqual(
      'Section fake_section not found in config file.'
    );
  });

  it('rejects when the id_config is not defined', async () => {
    await expect(loadConfigSection(basic_config_mockup, 'executors')).rejects.toEqual(
      'Config for undefined not found in section executors'
    );
  });

  it('rejects when the id_config is not found', async () => {
    await expect(loadConfigSection(basic_config_mockup, 'executors', 'fake_id_config')).rejects.toEqual(
      'Config for fake_id_config not found in section executors'
    );
  });

  it('resolves with the config section', async () => {
    await expect(loadConfigSection(basic_config_mockup, 'executors', 'shell_default')).resolves.toEqual({
      id: 'shell_default',
      type: '@runnerty/executor-shell'
    });
  });
});

describe('loadRemoteFile function', () => {
  const http = require('http');
  let server;
  let baseUrl;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const expected = 'Basic ' + Buffer.from('user:secret').toString('base64');
      if (req.url === '/private.json' && req.headers.authorization !== expected) {
        res.writeHead(401);
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"general":{"queues":{"refreshInterval":10}}}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise(resolve => server.close(resolve)));

  it('returns the remote content as text', async () => {
    const content = await utils.loadRemoteFile(`${baseUrl}/public.json`);
    expect(typeof content).toBe('string');
    expect(JSON.parse(content).general.queues.refreshInterval).toBe(10);
  });

  it('sends basic auth credentials', async () => {
    const content = await utils.loadRemoteFile(`${baseUrl}/private.json`, 'user', 'secret');
    expect(JSON.parse(content).general).toBeDefined();
  });

  it('rejects with wrong credentials', async () => {
    await expect(utils.loadRemoteFile(`${baseUrl}/private.json`, 'user', 'wrong')).rejects.toThrow('401');
  });
});

describe('calendars', () => {
  const fs = require('fs');
  const http = require('http');
  const path = require('path');
  const runtime = require('../lib/classes/runtime');
  const icsPath = path.join(__dirname, 'end2end', 'calendars', 'festivos-2026.ics');
  const christmas = new Date(2026, 11, 25, 10, 0, 0);
  const otherDay = new Date(2026, 11, 22, 10, 0, 0);

  it('registers each calendar with its configured name', async () => {
    runtime.config = { general: { calendars: { holidays: icsPath } } };
    await utils.loadCalendars(path.join(__dirname, 'end2end', 'config.json'));

    expect(runtime.calendars.holidays).toBeDefined();
    // Also available by file name, as in previous versions:
    expect(runtime.calendars['festivos-2026']).toBe(runtime.calendars.holidays);
    await expect(utils.checkCalendar({ disallow: 'holidays' }, christmas)).resolves.toBe(false);
    await expect(utils.checkCalendar({ disallow: 'holidays' }, otherDay)).resolves.toBe(true);
    await expect(utils.checkCalendar({ allow: 'holidays' }, christmas)).resolves.toBe(true);
  });

  it('loads calendars from a URL', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/calendar' });
      res.end(fs.readFileSync(icsPath));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${server.address().port}/holidays.ics`;
      runtime.config = { general: { calendars: { remote_holidays: url } } };
      await utils.loadCalendars(path.join(__dirname, 'end2end', 'config.json'));

      await expect(utils.checkCalendar({ disallow: 'remote_holidays' }, christmas)).resolves.toBe(false);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('an unreachable URL calendar does not stop the startup', async () => {
    const server = http.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));

    runtime.config = {
      general: { calendars: { offline: `http://127.0.0.1:${port}/x.ics`, holidays: icsPath } }
    };
    await expect(utils.loadCalendars(path.join(__dirname, 'end2end', 'config.json'))).resolves.toBeUndefined();
    expect(runtime.calendars.offline).toBeUndefined();
    expect(runtime.calendars.holidays).toBeDefined();
  });
});

describe('consoleAjvErrors function', () => {
  it('prints a readable description of the validation errors', () => {
    const Ajv = require('ajv').default;
    const ajv = new Ajv({ allErrors: true });
    const schema = {
      type: 'object',
      properties: { port: { type: 'number' } },
      required: ['port']
    };
    const data = { port: 'not-a-number' };
    ajv.validate(schema, data);

    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      utils.consoleAjvErrors(schema, data, ajv.errors);
      const output = log.mock.calls.map(args => args.join(' ')).join('\n');
      expect(output).toContain('port');
      expect(output).toContain('number');
    } finally {
      log.mockRestore();
    }
  });
});

describe('checkCalendarReferences function', () => {
  const runtime = require('../lib/classes/runtime');

  it('reports the calendars referenced by triggers that are not loaded', () => {
    runtime.calendars = { holidays: {} };
    const chains = [
      { id: 'OK', triggers: [{ id: 'schedule', calendars: { disallow: 'holidays' } }] },
      { id: 'TYPO', triggers: [{ id: 'schedule', calendars: { allow: 'workdays', disallow: 'holydays' } }] },
      { id: 'DISABLED', disable: true, triggers: [{ id: 'schedule', calendars: { allow: 'nope' } }] },
      { id: 'NO_TRIGGERS' },
      { id: 'INTERPOLATED', triggers: [{ id: 'schedule', calendars: { disallow: '@GV(HOLIDAYS_CALENDAR)' } }] }
    ];
    expect(utils.checkCalendarReferences(chains)).toEqual([
      { chain: 'TYPO', trigger: 'schedule', type: 'allow', name: 'workdays' },
      { chain: 'TYPO', trigger: 'schedule', type: 'disallow', name: 'holydays' }
    ]);
  });
});

describe('calendars: recurring events and event limits', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const runtime = require('../lib/classes/runtime');
  let dir;

  // Local dates, as the calendars are evaluated in the time zone of the server.
  const at = (day, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute, 0);
  const stamp = date =>
    `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}T` +
    `${String(date.getHours()).padStart(2, '0')}${String(date.getMinutes()).padStart(2, '0')}00`;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runnerty-cal-'));
    const event = lines => ['BEGIN:VEVENT', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'];
    const calendar = (name, ...events) =>
      fs.writeFileSync(
        path.join(dir, `${name}.ics`),
        ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//runnerty//tests//EN', ...events.flat(), 'END:VCALENDAR', ''].join(
          '\n'
        )
      );

    // All-day event repeated 3 days (1, 2 and 3 of December), except the 2nd:
    calendar(
      'daily',
      event(['UID:daily@test', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261202', 'RRULE:FREQ=DAILY;COUNT=3'])
    );
    calendar(
      'daily_exdate',
      event([
        'UID:exdate@test',
        'DTSTART;VALUE=DATE:20261201',
        'DTEND;VALUE=DATE:20261202',
        'RRULE:FREQ=DAILY;COUNT=3',
        'EXDATE;VALUE=DATE:20261202'
      ])
    );
    // Maintenance window from 22:00 to 23:00, every week (10 and 17 of December):
    calendar(
      'window',
      event([
        'UID:window@test',
        `DTSTART:${stamp(at(10, 22))}`,
        `DTEND:${stamp(at(10, 23))}`,
        'RRULE:FREQ=WEEKLY;COUNT=2'
      ])
    );
    // Single all-day event (the 20th):
    calendar('single', event(['UID:single@test', 'DTSTART;VALUE=DATE:20261220', 'DTEND;VALUE=DATE:20261221']));

    runtime.config = { general: { calendarsFolder: dir } };
    await utils.loadCalendars(path.join(dir, 'config.json'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const blocked = (calendar, date) => utils.checkCalendar({ disallow: calendar }, date).then(run => !run);

  it('every occurrence of a recurring all-day event counts', async () => {
    expect(await blocked('daily', at(1))).toBe(true);
    expect(await blocked('daily', at(2))).toBe(true);
    expect(await blocked('daily', at(3, 23, 59))).toBe(true);
    expect(await blocked('daily', at(4, 0, 0))).toBe(false);
    expect(await blocked('daily', new Date(2026, 10, 30, 23, 59))).toBe(false);
  });

  it('excluded dates (EXDATE) do not count', async () => {
    expect(await blocked('daily_exdate', at(1))).toBe(true);
    expect(await blocked('daily_exdate', at(2))).toBe(false);
    expect(await blocked('daily_exdate', at(3))).toBe(true);
  });

  it('recurring timed events: inside the window only, and the end is exclusive', async () => {
    expect(await blocked('window', at(10, 22, 0))).toBe(true);
    expect(await blocked('window', at(10, 22, 30))).toBe(true);
    expect(await blocked('window', at(10, 23, 0))).toBe(false);
    expect(await blocked('window', at(10, 21, 59))).toBe(false);
    expect(await blocked('window', at(17, 22, 30))).toBe(true);
    expect(await blocked('window', at(24, 22, 30))).toBe(false);
  });

  it('single events: the end is exclusive', async () => {
    expect(await blocked('single', at(20, 0, 0))).toBe(true);
    expect(await blocked('single', at(20, 23, 59))).toBe(true);
    expect(await blocked('single', at(21, 0, 0))).toBe(false);
    expect(await blocked('single', at(19, 23, 59))).toBe(false);
  });

  it('allow calendars use the same rules', async () => {
    await expect(utils.checkCalendar({ allow: 'daily' }, at(2))).resolves.toBe(true);
    await expect(utils.checkCalendar({ allow: 'daily' }, at(4))).resolves.toBe(false);
  });
});
