import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Scheduler } from '../src/scheduler.js';

const atTehran = (hour, minute = 0) => new Date(Date.UTC(2026, 10, 17, hour, minute) - 3.5 * 3600000);

function setup({ dryRun, hour, status = 'connected', coefficient = 1 }) {
  const store = new Store(':memory:');
  const calls = [];
  let current = { id: 66, name: 'IDDidicate-DE', core_config_id: 1,
    usage_coefficient: coefficient, status };
  const panel = {
    async getNode() { calls.push('GET'); return { ...current }; },
    async updateCoefficient(value) {
      calls.push(`PUT coefficient ${value}`); current = { ...current, usage_coefficient: value }; return { ...current };
    },
    async updateStatus(value) {
      calls.push(`PUT status ${value}`); current = { ...current, status: value }; return { ...current };
    },
  };
  const alerts = [];
  const config = {
    ownerId: 123, panelBaseUrl: 'https://mock.example', dryRun, targetNodeId: 66,
    targetNodeName: 'IDDidicate-DE', targetCoreConfigId: 1,
    target: { id: 66, name: 'IDDidicate-DE', coreConfigId: 1 },
    timezone: 'Asia/Tehran', nightStart: '02:00', nightEnd: '07:00',
    nightCoefficient: 0, normalCoefficient: 1, checkIntervalSeconds: 60, checkIntervalMs: 60_000,
    alertChatId: 123,
  };
  const scheduler = new Scheduler({
    config, store, panel, clock: () => atTehran(hour), notify: async (message) => alerts.push(message),
  });
  return { scheduler, store, calls, alerts, config, panel };
}

test('dry-run never performs PUT, including manual and node status operations', async () => {
  const { scheduler, store, calls } = setup({ dryRun: true, hour: 2 });
  try {
    assert.equal((await scheduler.reconcile()).outcome, 'dry-run');
    assert.equal((await scheduler.manualCoefficient(0, 123)).outcome, 'dry-run');
    assert.equal((await scheduler.changeNodeStatus('disabled', 123)).outcome, 'dry-run');
    assert.equal((await scheduler.setAutomation(false, 123)).outcome, 'dry-run');
    assert.deepEqual(calls.filter((c) => c.startsWith('PUT')), []);
    assert.equal(store.getSetting('automation_enabled', 'true'), 'true');
    assert.ok(store.recentAudit().some((item) => item.outcome === 'dry-run'));
  } finally { store.close(); }
});

test('live reconciliation updates only necessary coefficient and verifies', async () => {
  const { scheduler, store, calls, alerts } = setup({ dryRun: false, hour: 2 });
  try {
    assert.equal((await scheduler.reconcile()).outcome, 'applied');
    assert.equal((await scheduler.reconcile()).outcome, 'unchanged');
    assert.deepEqual(calls.filter((c) => c.startsWith('PUT')), ['PUT coefficient 0']);
    assert.equal(alerts.length, 1);
  } finally { store.close(); }
});

test('disabled node still receives scheduled coefficient; status remains independent', async () => {
  const { scheduler, store, calls } = setup({ dryRun: false, hour: 2, status: 'disabled' });
  try {
    assert.equal((await scheduler.reconcile()).outcome, 'applied');
    assert.equal((await scheduler.changeNodeStatus('connecting', 123)).outcome, 'applied');
    assert.deepEqual(calls.filter((c) => c.startsWith('PUT')), ['PUT coefficient 0', 'PUT status connecting']);
  } finally { store.close(); }
});

test('07:00 restores coefficient even when node is disabled', async () => {
  const { scheduler, store, calls } = setup({ dryRun: false, hour: 7, status: 'disabled', coefficient: 0 });
  try {
    assert.equal((await scheduler.reconcile()).outcome, 'applied');
    assert.deepEqual(calls.filter((c) => c.startsWith('PUT')), ['PUT coefficient 1']);
  } finally { store.close(); }
});

test('pausing automation restores coefficient 1 then persists pause', async () => {
  const { scheduler, store, calls } = setup({ dryRun: false, hour: 2, coefficient: 0 });
  try {
    assert.equal((await scheduler.setAutomation(false, 123)).outcome, 'applied');
    assert.ok(calls.includes('PUT coefficient 1'));
    assert.equal(store.getSetting('automation_enabled'), 'false');
    assert.equal((await scheduler.reconcile()).outcome, 'paused');
  } finally { store.close(); }
});

test('only Owner can edit node and panel; every material change forces DRY-RUN', async () => {
  const { scheduler, store, config, calls } = setup({ dryRun: false, hour: 2 });
  try {
    await assert.rejects(scheduler.updateConfig('panelBaseUrl', 'https://different.example', 555), /Owner/);
    assert.equal(config.dryRun, false);
    await scheduler.updateConfig('panelBaseUrl', 'https://new.example', 123);
    assert.equal(config.dryRun, true);
    assert.equal(config.panelBaseUrl, 'https://new.example');
    await scheduler.updateNode({ id: 67, name: 'Other node', coreConfigId: 4 }, 123);
    assert.deepEqual(config.target, { id: 67, name: 'Other node', coreConfigId: 4 });
    assert.equal(store.getSetting('cfg:targetNodeId'), '67');
    assert.equal((await scheduler.reconcile()).outcome, 'dry-run');
    assert.deepEqual(calls.filter((c) => c.startsWith('PUT')), []);
  } finally { store.close(); }
});

test('LIVE requires exact panel node identity read and explicit Owner action', async () => {
  const { scheduler, store, config, panel } = setup({ dryRun: true, hour: 2 });
  try {
    await assert.rejects(scheduler.setLiveMode(true, 555), /Owner/);
    panel.getNode = async () => { throw new Error('Node identity mismatch'); };
    await assert.rejects(scheduler.setLiveMode(true, 123), /Node identity mismatch/);
    assert.equal(config.dryRun, true);
    panel.getNode = async () => ({ id: 66, name: 'IDDidicate-DE', core_config_id: 1,
      usage_coefficient: 1, status: 'connected' });
    await scheduler.setLiveMode(true, 123);
    assert.equal(config.dryRun, false);
    assert.equal(store.getSetting('cfg:dryRun'), 'false');
    await scheduler.setLiveMode(false, 123);
    assert.equal(config.dryRun, true);
  } finally { store.close(); }
});

test('Owner controls alert recipient and time/coefficients with validation', async () => {
  const { scheduler, store, config } = setup({ dryRun: false, hour: 2 });
  try {
    await assert.rejects(scheduler.setAlertChat(900, 123), /authorized admin/);
    store.addAdmin(900);
    await scheduler.setAlertChat(900, 123);
    assert.equal(config.alertChatId, 900);
    await scheduler.updateConfig('normalCoefficient', '2.5', 123);
    assert.equal(config.normalCoefficient, 2.5);
    assert.equal(config.dryRun, true);
    await assert.rejects(scheduler.updateConfig('nightEnd', '02:00', 123), /must differ/);
    await assert.rejects(scheduler.updateConfig('panelApiKey', 'override', 123), /Unsupported setting/);
  } finally { store.close(); }
});

test('fresh setup refuses LIVE before panel and node are explicitly configured', async () => {
  const { scheduler, store, config } = setup({ dryRun: true, hour: 2 });
  try {
    config.panelBaseUrl = '';
    config.target = { id: null, name: '', coreConfigId: null };
    assert.equal((await scheduler.reconcile()).outcome, 'unconfigured');
    assert.equal((await scheduler.status()).node, null);
    await assert.rejects(scheduler.setLiveMode(true, 123), /Configure panel URL/);
    config.panelBaseUrl = 'https://panel.example';
    await assert.rejects(scheduler.setLiveMode(true, 123), /Configure target node/);
    assert.equal(config.dryRun, true);
  } finally { store.close(); }
});
