import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBootstrap, loadRuntimeSettings, validateSetting, saveRuntimeSetting } from '../src/config.js';
import { Store } from '../src/store.js';

const secrets = { TELEGRAM_BOT_TOKEN: 'bot-secret', PANEL_API_KEY: 'panel-secret', TELEGRAM_OWNER_ID: '1234' };

test('boot requires three credentials; API key is never an editable setting', () => {
  assert.deepEqual(loadBootstrap(secrets), {
    ownerId: 1234, botToken: 'bot-secret', panelApiKey: 'panel-secret', databasePath: '/data/scheduler.sqlite',
  });
  for (const key of Object.keys(secrets)) {
    assert.throws(() => loadBootstrap({ ...secrets, [key]: '' }), /Missing secret|OWNER_ID/);
  }
  assert.throws(() => loadBootstrap({ ...secrets, PANEL_API_KEY_FILE: '/secret' }), /not both/);
  assert.equal(loadBootstrap({ ...secrets, PANEL_API_KEY: '', PANEL_API_KEY_FILE: '/secret' }, () => 'from-file').panelApiKey, 'from-file');
  assert.throws(() => validateSetting('panelApiKey', 'other-secret'), /Unsupported setting/);
  assert.throws(() => validateSetting('botToken', 'other-secret'), /Unsupported setting/);
  assert.throws(() => validateSetting('ownerId', 2), /Unsupported setting/);
});

test('fresh SQLite installs start without panel and dry-run; settings survive reload', () => {
  const store = new Store(':memory:');
  try {
    const bootstrap = loadBootstrap(secrets);
    const first = loadRuntimeSettings(store, bootstrap, secrets);
    assert.equal(first.panelBaseUrl, '');
    assert.equal(first.dryRun, true);
    assert.equal(first.alertChatId, 1234);
    assert.deepEqual(first.target, { id: null, name: '', coreConfigId: null });
    saveRuntimeSetting(store, first, 'panelBaseUrl', 'https://example.com');
    saveRuntimeSetting(store, first, 'checkIntervalSeconds', 45);
    assert.equal(first.checkIntervalMs, 45_000);
    const next = loadRuntimeSettings(store, bootstrap, { PANEL_BASE_URL: 'https://ignored.example' });
    assert.equal(next.panelBaseUrl, 'https://example.com');
    assert.equal(next.checkIntervalSeconds, 45);
    assert.equal(next.dryRun, true);
  } finally { store.close(); }
});

test('existing installations migrate legacy env settings only once', () => {
  const store = new Store(':memory:');
  try {
    const bootstrap = loadBootstrap(secrets);
    const config = loadRuntimeSettings(store, bootstrap, {
      ...secrets, PANEL_BASE_URL: 'https://old.example', TARGET_NODE_ID: '67', TARGET_NODE_NAME: 'Other node',
      TARGET_CORE_CONFIG_ID: '3', NIGHT_START: '03:00', NIGHT_END: '09:00',
      DRY_RUN: 'false', PRODUCTION_WRITE_CONFIRMATION: 'I_APPROVE_NODE_66_WRITES',
      TELEGRAM_ALLOWED_USER_IDS: '1234,5678', TELEGRAM_ALERT_CHAT_ID: '5678',
    });
    assert.equal(config.dryRun, false);
    assert.equal(config.target.id, 67);
    assert.equal(config.nightStart, '03:00');
    assert.equal(config.alertChatId, 5678);
    assert.deepEqual(store.listAdmins(), [5678]);
    const next = loadRuntimeSettings(store, bootstrap, { ...secrets, DRY_RUN: 'true', TARGET_NODE_ID: '66' });
    assert.equal(next.target.id, 67);
    assert.equal(next.dryRun, false);
    assert.equal(store.getSetting('cfg:version'), '2');
  } finally { store.close(); }
});

test('legacy live mode without explicit approval fails closed', () => {
  const store = new Store(':memory:');
  try {
    const config = loadRuntimeSettings(store, loadBootstrap(secrets), { ...secrets, DRY_RUN: 'false' });
    assert.equal(config.dryRun, true);
  } finally { store.close(); }
});

test('legacy URL without explicit node env carries old fixed node 66 safely', () => {
  const store = new Store(':memory:');
  try {
    const config = loadRuntimeSettings(store, loadBootstrap(secrets), {
      ...secrets, PANEL_BASE_URL: 'https://old.example', DRY_RUN: 'true',
    });
    assert.deepEqual(config.target, { id: 66, name: 'IDDidicate-DE', coreConfigId: 1 });
  } finally { store.close(); }
});

test('mutable settings validate HTTPS origin, clocks, time zones, ranges', () => {
  assert.equal(validateSetting('panelBaseUrl', 'https://example.com/'), 'https://example.com');
  for (const url of ['http://example.com', 'https://a.example/api/', 'https://user:pass@a.example', 'https://a.example?key=x']) {
    assert.throws(() => validateSetting('panelBaseUrl', url));
  }
  assert.equal(validateSetting('timezone', 'Europe/Berlin'), 'Europe/Berlin');
  assert.throws(() => validateSetting('timezone', 'fake/location'));
  assert.throws(() => validateSetting('nightStart', '24:00'));
  assert.throws(() => validateSetting('targetNodeId', '1.5'));
  assert.throws(() => validateSetting('nightCoefficient', '-1'));
  assert.throws(() => validateSetting('nightCoefficient', '11'));
  assert.equal(validateSetting('normalCoefficient', '1.5'), 1.5);
  assert.throws(() => validateSetting('checkIntervalSeconds', '29'));
});
