import test from 'node:test';
import assert from 'node:assert/strict';
import { TelegramBot } from '../src/telegram.js';
import { Store } from '../src/store.js';
import { loadBootstrap, loadRuntimeSettings } from '../src/config.js';

function setup() {
  const store = new Store(':memory:');
  const config = loadRuntimeSettings(store, loadBootstrap({ TELEGRAM_OWNER_ID: '1234',
    TELEGRAM_BOT_TOKEN: 'fake-token', PANEL_API_KEY: 'secret-api-key' }), {});
  const messages = [];
  const invoked = [];
  const scheduler = {
    config,
    status: async () => ({ node: null, desired: { coefficient: 0, source: 'schedule', enabled: true,
      localTime: '2026-11-17 02:00' }, dryRun: config.dryRun }),
    changeNodeStatus: async (status, userId) => { invoked.push([status, userId]); return { outcome: 'dry-run' }; },
    updateConfig: async (key, value, userId) => { invoked.push([key, value, userId]); return { outcome: 'updated', safety: 'DRY-RUN' }; },
    updateNode: async (target, userId) => { invoked.push(['node', target, userId]); return { outcome: 'updated' }; },
    setLiveMode: async (live, userId) => { invoked.push(['mode', live, userId]); return { outcome: 'updated' }; },
    setAlertChat: async (id, userId) => { invoked.push(['alertChatId', id, userId]); return { outcome: 'updated' }; },
  };
  const bot = new TelegramBot({ config, store, scheduler,
    fetcher: async (url, req) => {
      const method = url.slice(url.lastIndexOf('/') + 1);
      const payload = JSON.parse(req.body);
      messages.push({ method, payload });
      return { ok: true, json: async () => ({ ok: true, result: {} }) };
    },
  });
  const msg = (id, value) => ({ message: { from: { id }, chat: { id, type: 'private' }, text: value } });
  const cb = (id, data, label = 'cb') => ({ callback_query: { id: label, from: { id },
    message: { chat: { id, type: 'private' } }, data } });
  const latestMessage = () => messages.filter((item) => item.method === 'sendMessage').at(-1).payload;
  const confirm = async (id) => {
    const nonce = latestMessage().reply_markup.inline_keyboard[0][0].callback_data;
    assert.match(nonce, /^confirm:/);
    await bot.handle(cb(id, nonce));
    return nonce;
  };
  return { store, config, messages, invoked, bot, msg, cb, latestMessage, confirm };
}

test('only authorized private user can execute one-time confirmed actions', async () => {
  const { store, messages, invoked, bot, msg, cb, latestMessage, confirm } = setup();
  try {
    await bot.handle(msg(999, '/start'));
    assert.equal(messages.length, 0);
    await bot.handle(msg(1234, '/start'));
    assert.match(latestMessage().text, /DRY-RUN/);
    assert.ok(latestMessage().reply_markup.inline_keyboard.some((row) => row[0].text.includes('Settings')));
    await bot.handle(cb(1234, 'do:disable'));
    const nonce = await confirm(1234);
    assert.deepEqual(invoked, [['disabled', 1234]]);
    await bot.handle(cb(1234, nonce));
    assert.deepEqual(invoked, [['disabled', 1234]]);
    assert.match(latestMessage().text, /already used/);
  } finally { store.close(); }
});

test('Owner-only settings allow panel/schedule/node/admin editing, without exposing secrets', async () => {
  const { store, config, bot, msg, cb, latestMessage, confirm, invoked } = setup();
  try {
    await bot.handle(msg(1234, '/settings'));
    assert.match(latestMessage().text, /ONLY in the server .env/);
    assert.doesNotMatch(latestMessage().text, /secret-api-key|fake-token/);
    await bot.handle(cb(1234, 'cfg:panel'));
    await bot.handle(cb(1234, 'edit:panelBaseUrl'));
    await bot.handle(msg(1234, 'https://panel.example.com'));
    assert.deepEqual(invoked, []);
    await confirm(1234);
    assert.deepEqual(invoked, [['panelBaseUrl', 'https://panel.example.com', 1234]]);

    await bot.handle(cb(1234, 'edit:node'));
    await bot.handle(msg(1234, '67,Another Node,2'));
    await confirm(1234);
    assert.deepEqual(invoked.at(-1), ['node', { id: 67, name: 'Another Node', coreConfigId: 2 }, 1234]);

    await bot.handle(cb(1234, 'edit:addAdmin'));
    await bot.handle(msg(1234, '5678'));
    await confirm(1234);
    assert.equal(store.hasAdmin(5678), true);
    await bot.handle(msg(5678, '/start'));
    assert.ok(!latestMessage().reply_markup.inline_keyboard.some((row) => row[0].text.includes('Settings')));
    await bot.handle(cb(5678, 'cfg:home'));
    assert.match(latestMessage().text, /Owner access required/);

    await bot.handle(cb(1234, 'edit:removeAdmin'));
    await bot.handle(msg(1234, '5678'));
    await confirm(1234);
    assert.equal(store.hasAdmin(5678), false);
    await bot.handle(cb(1234, 'edit:nightStart'));
    await bot.handle(msg(1234, '03:30'));
    await confirm(1234);
    assert.deepEqual(invoked.at(-1), ['nightStart', '03:30', 1234]);
    assert.equal(config.panelApiKey, 'secret-api-key');
  } finally { store.close(); }
});

test('invalid or expired owner input cannot mutate settings', async () => {
  const { store, bot, msg, cb, invoked, latestMessage } = setup();
  try {
    await bot.handle(cb(1234, 'edit:panelBaseUrl'));
    await bot.handle(msg(1234, 'http://insecure.example'));
    assert.match(latestMessage().text, /Invalid setting value/);
    assert.deepEqual(invoked, []);
    await bot.handle(cb(1234, 'edit:nightStart'));
    store.setSetting('pending_input:1234', JSON.stringify({ key: 'nightStart', expires: 0 }));
    await bot.handle(msg(1234, '02:30'));
    assert.match(latestMessage().text, /expired/);
    await bot.handle(cb(1234, 'edit:removeAdmin'));
    await bot.handle(msg(1234, '1234'));
    assert.match(latestMessage().text, /Invalid setting value/);
  } finally { store.close(); }
});

test('mode changes always require a one-time confirmation', async () => {
  const { store, bot, cb, invoked, confirm } = setup();
  try {
    await bot.handle(cb(1234, 'mode:live'));
    assert.deepEqual(invoked, []);
    await confirm(1234);
    assert.deepEqual(invoked, [['mode', true, 1234]]);
    await bot.handle(cb(1234, 'mode:dry'));
    await confirm(1234);
    assert.deepEqual(invoked.at(-1), ['mode', false, 1234]);
  } finally { store.close(); }
});

test('notifications retain pending state when delivery is unavailable', async () => {
  const { Scheduler } = await import('../src/scheduler.js');
  const store = new Store(':memory:');
  let available = false;
  const scheduler = new Scheduler({ config: { dryRun: true }, store, panel: {},
    notify: async () => { if (!available) throw new Error('unavailable'); } });
  try {
    await scheduler.alert('important');
    assert.equal(store.pendingAlerts().length, 1);
    available = true;
    await scheduler.flushAlerts();
    assert.equal(store.pendingAlerts().length, 0);
  } finally { store.close(); }
});
