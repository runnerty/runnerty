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
