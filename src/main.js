import { writeFileSync } from 'node:fs';
import { loadBootstrap, loadRuntimeSettings } from './config.js';
import { log } from './log.js';
import { Store } from './store.js';
import { PasarGuardClient } from './pasarguard.js';
import { Scheduler } from './scheduler.js';
import { TelegramBot } from './telegram.js';

const bootstrap = loadBootstrap();
const store = new Store(bootstrap.databasePath);
const config = loadRuntimeSettings(store, bootstrap);
const panel = new PasarGuardClient(config);
const abortController = new AbortController();
let timer;
let busy = false;
let stopped = false;

const scheduler = new Scheduler({
  config, store, panel,
  notify: async (message) => bot.alert(message),
});
const bot = new TelegramBot({ config, store, scheduler, onIntervalChanged: () => armTimer() });

function armTimer() {
  clearInterval(timer);
  timer = setInterval(() => { void tick(); }, config.checkIntervalMs);
}

async function tick() {
  if (busy || stopped) return;
  busy = true;
  try {
    await scheduler.reconcile();
  } catch { /* Scheduled next interval; failure already audited and alerted. */ }
  finally {
    try { await scheduler.flushAlerts(); }
    catch { log('warn', { event: 'alert-retry-failed' }); }
    try { writeFileSync('/data/heartbeat', String(Date.now())); }
    catch { log('warn', { event: 'healthcheck-heartbeat-failed' }); }
    busy = false;
  }
}

async function shutdown() {
  if (stopped) return;
  stopped = true;
  clearInterval(timer);
  abortController.abort();
  log('info', { event: 'shutdown-requested' });
  // Wait for serialized writes, but honor Docker's 35-second stop grace.
  await Promise.race([Promise.all([scheduler.queue, scheduler.notificationQueue]), new Promise((resolve) => setTimeout(resolve, 15000))]);
  store.close();
  process.exit(0);
}

process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });

log('info', { event: 'scheduler-started', mode: config.dryRun ? 'dry-run' : 'live', nodeId: config.target.id,
  timezone: config.timezone, intervalMs: config.checkIntervalMs });
await tick();
armTimer();
void bot.run(abortController.signal);
