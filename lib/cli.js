'use strict';

const commander = require('commander');
const program = new commander.Command();
const path = require('path');
const newProject = require('./cli/new.js');
const addModule = require('./cli/add.js');
const migrateCrontab = require('./cli/migrate-crontab.js');
const hashPassword = require('./cli/hash-password.js');
const colors = require('./colors.js');
const version = require('../package.json').version;

// Multi-letter short flags (-fp, -fd...) are not supported by commander since v13.
// They are kept for backward compatibility by translating them to their long option.
const LEGACY_SHORT_FLAGS = {
  '-fp': '--force_process',
  '-fd': '--force_chain_dependents',
  '-fpd': '--force_process_dependents',
  '-en': '--exclude_namespace',
  '-sg': '--skip_git',
  '-ws': '--without_scaffold'
};

function translateLegacyFlags(argv) {
  return argv.map(arg => LEGACY_SHORT_FLAGS[arg] || arg);
}

class Cli {
  constructor() {
    this.configFilePath = path.join(process.cwd(), 'config.json');
    this.options = {};
    this.mustContinue = true;
    process.title = require('../package.json').name;
  }

  async init() {
    await this.setOptions();
  }

  get program() {
    return this.options;
  }

  async setOptions() {
    program.name('runnerty');
    program.version(colors.bold(`${colors.green(version)}`), '-v, --version');
    // CHECK ARGS APP:
    program
      .command('run', { isDefault: true })
      .description('run a project')
      .action((_, _options) => {
        this.options = _options.opts();
      })
      .option('-c, --config <path>', `set config path. defaults to ${this.configFilePath}`, filePath => {
        this.configFilePath = filePath;
      })
      .option('-p, --plan <plan_path>', 'Overwrite path file plan of config file.')
      .option(
        '-f, --force_chain_exec <chain_id>',
        'Force chain execution (For development tests). It is possible to set a list of comma separated items'
      )
      .option(
        '--force_process <proccess_id>',
        'Force process execution. You must also indicate the chain_id (For development tests). Alias: -fp'
      )
      .option(
        '--force_chain_dependents',
        'It should be indicated in case you want the chains that depend on the forced chains to be executed (For development tests). Alias: -fd'
      )
      .option(
        '--force_process_dependents',
        'It should be indicated in case you want the processes that depend on the forced processes to be executed (For development tests). Alias: -fpd'
      )
      .option('--end', 'End runnerty on force chain execution (-f) (For development tests).')
      .option(
        '--input_values <inputValues>',
        'Input values for force chain execution (-f) (For development tests): --input_values \'[{"iter1V1":"A","iter1V2":"B"},{"iter21":"1",...]\''
      )
      .option(
        '--custom_values <customValues>',
        'Custom values for force chain execution (-f) (For development tests): --custom_values \'{"customValue_1":"v1",...}\''
      )
      .option('--config_user <config_user>', 'User for remote (url) config file (Basic Auth User)')
      .option('--config_password <config_password>', 'Password for remote (url) config file (Basic Auth Password)')
      .option(
        '-n, --namespace <namespace>',
        'Enable the chains of the indicated namespace. It is possible to set a list of comma separated items'
      )
      .option(
        '--exclude_namespace <namespace>',
        'Disable the chains of the indicated namespace. It is possible to set a list of comma separated items. Alias: -en'
      )
      .option('--env-file <env_file_path>', 'Read in a file of environment variables', envFilePath => {
        this.envFile = envFilePath;
      });

    // init project:
    program
      .command('new [project]')
      .alias('n')
      .description('create a new project')
      .option('--skip_git', 'do not initialize a git repository. Alias: -sg')
      .action(async (project, options) => {
        await newProject(project, options);
        this.mustContinue = false;
      })
      .addHelpText(
        'after',
        [
          '',
          'Examples:',
          '  $ runnerty new my_runnerty_project',
          '  $ runnerty new my_runnerty_project --skip_git'
        ].join('\n')
      );

    // add module:
    program
      .command('add <module>')
      .alias('a')
      .description('add runnerty module')
      // config path:
      .option('-c, --config <path>', `set config.json path to add module.`)
      .option('-p, --package <path>', `set package.json path to add module.`, filePath => {
        this.packageFilePath = filePath;
      })
      // without scaffold:
      .option('--without_scaffold', 'do not include scaffolding in add module. Alias: -ws')
      .action(async (module, options) => {
        await addModule(module, options);
        this.mustContinue = false;
      })
      .addHelpText(
        'after',
        ['', 'Examples:', '  $ runnerty add @runnerty/executor-shell', '  $ runnerty add own_executor'].join('\n')
      );

    // migrate-cron:
    program
      .command('migrate-cron [project] [crontab_path]')
      .alias('mc')
      .description('migrate crontab to new runnerty project')
      .action(async (project, crontab_path) => {
        await migrateCrontab(project, crontab_path);
        this.mustContinue = false;
      })
      .addHelpText(
        'after',
        [
          '',
          'Examples:',
          '  $ runnerty migrate-cron my_runnerty_migrated_project',
          '  $ runnerty mc my_runnerty_migrated_project /usr/lib/cron/tabs/my_user'
        ].join('\n')
      );

    // hash-password:
    program
      .command('hash-password')
      .description('print a hash of a password for general.api.users (reads it from the terminal or stdin)')
      .action(async () => {
        await hashPassword();
        this.mustContinue = false;
      })
      .addHelpText(
        'after',
        [
          '',
          'Examples:',
          '  $ runnerty hash-password',
          '  $ printf "%s" "$API_PASSWORD" | runnerty hash-password'
        ].join('\n')
      );

    await program.parseAsync(translateLegacyFlags(process.argv));
  }
}

module.exports = Cli;
