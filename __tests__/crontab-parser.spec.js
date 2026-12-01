'use strict';

const CronParser = require('../lib/cli/lib/crontab-parser.js');

const crontab = `MAILTO="ops@example.com"
# Backups
0 3 * * * /opt/backup.sh > /var/log/backup.log 2>&1
*/15 9-18 * * 1-5 /opt/check.sh && /opt/notify.sh
30 2 1 jan,jul * /opt/rotate.sh >> /var/log/rotate.log
5 4 * * sun cat /tmp/a | sort
61 * * * * /opt/invalid-minute.sh
`;

describe('crontab parser (migrate-cron)', () => {
  const parser = new CronParser(crontab);

  test('reads MAILTO and comments', () => {
    expect(parser.mailTo).toBe('ops@example.com');
    expect(parser.comentLines).toEqual([' Backups']);
  });

  test('keeps valid cron lines and discards invalid expressions', () => {
    expect(parser.crontabLines.map(line => line.cron)).toEqual([
      '0 3 * * *',
      '*/15 9-18 * * 1-5',
      '30 2 1 jan,jul *',
      '5 4 * * sun'
    ]);
  });

  test('splits commands, dependencies and outputs', () => {
    const [backup, check, rotate, pipe] = parser.crontabLines;
    expect(backup.commands[0].command).toBe('/opt/backup.sh');
    expect(backup.commands[0].outputs[0]).toEqual({ file: '/var/log/backup.log', overwrite: true });
    expect(backup.commands[0].outputs[1].errorToStandard).toBe(true);
    expect(check.commands).toEqual([{ command: '/opt/check.sh', nextRunOnEnd: true }, { command: '/opt/notify.sh' }]);
    expect(rotate.commands[0].outputs).toEqual([{ file: '/var/log/rotate.log', overwrite: false }]);
    expect(pipe.commands[0]).toEqual({ command: 'cat /tmp/a', shareOutputForInputOfNext: true, nextRunOnEnd: true });
  });
});
