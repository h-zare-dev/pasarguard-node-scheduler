import { readFileSync } from 'node:fs';

export const DEFAULTS = Object.freeze({
  panelBaseUrl: '', targetNodeId: null, targetNodeName: '', targetCoreConfigId: null,
  timezone: 'Asia/Tehran', nightStart: '02:00', nightEnd: '07:00',
  normalCoefficient: 1, nightCoefficient: 0, checkIntervalSeconds: 60,
  dryRun: true,
});

const LEGACY_FIELDS = Object.freeze({
  PANEL_BASE_URL: 'panelBaseUrl', TARGET_NODE_ID: 'targetNodeId',
  TARGET_NODE_NAME: 'targetNodeName', TARGET_CORE_CONFIG_ID: 'targetCoreConfigId',
  SCHEDULE_TIMEZONE: 'timezone', NIGHT_START: 'nightStart', NIGHT_END: 'nightEnd',
  NORMAL_COEFFICIENT: 'normalCoefficient', NIGHT_COEFFICIENT: 'nightCoefficient',
  CHECK_INTERVAL_SECONDS: 'checkIntervalSeconds',
});

function secret(env, name, readSecretFile) {
  const file = env[`${name}_FILE`];
  if (file && env[name]) throw new Error(`Provide ${name} or ${name}_FILE, not both`);
  const value = file ? readSecretFile(file, 'utf8').trim() : (env[name] ?? '').trim();
  if (!value) throw new Error(`Missing secret ${name} or ${name}_FILE`);
  return value;
}

export function loadBootstrap(env = process.env, readSecretFile = readFileSync) {
  const ownerId = Number(env.TELEGRAM_OWNER_ID);
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0) throw new Error('TELEGRAM_OWNER_ID must be a positive integer');
  return Object.freeze({
    ownerId,
    botToken: secret(env, 'TELEGRAM_BOT_TOKEN', readSecretFile),
    panelApiKey: secret(env, 'PANEL_API_KEY', readSecretFile),
    databasePath: env.DATABASE_PATH ?? '/data/scheduler.sqlite',
  });
}

export function validateSetting(key, input) {
  const value = String(input).trim();
  if (key === 'panelBaseUrl') {
    if (!value) return '';
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw new Error('Panel URL must be an HTTPS origin without a path or credentials');
    }
    return url.origin;
  }
  if (key === 'targetNodeName') {
    if (!value || value.length > 100 || /[\r\n]/.test(value)) throw new Error('Node name must be 1–100 characters');
    return value;
  }
  if (key === 'timezone') {
    try { new Intl.DateTimeFormat('en-US', { timeZone: value }); }
    catch { throw new Error('Use a valid IANA time zone, e.g. Asia/Tehran'); }
    return value;
  }
  if (key === 'nightStart' || key === 'nightEnd') {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('Time must be HH:MM (24-hour clock)');
    return value;
  }
  const numbers = {
    targetNodeId: [1, 1_000_000, true], targetCoreConfigId: [1, 1_000_000, true],
    nightCoefficient: [0, 10, false], normalCoefficient: [0, 10, false],
    checkIntervalSeconds: [30, 3600, true],
  };
  if (Object.hasOwn(numbers, key)) {
    const [min, max, integer] = numbers[key];
    const n = Number(value);
    if (!value || !Number.isFinite(n) || (integer && !Number.isSafeInteger(n)) || n < min || n > max) {
      throw new Error(`Invalid ${key}; allowed ${min}–${max}${integer ? ' (integer)' : ''}`);
    }
    return n;
  }
  throw new Error('Unsupported setting');
}

export function loadRuntimeSettings(store, bootstrap, legacyEnv = process.env) {
  if (store.getSetting('cfg:version') !== '2') {
    // The original release hard-coded node 66; carry that old identity forward
    // only for an installation with a legacy panel URL (never for a fresh setup).
    if (legacyEnv.PANEL_BASE_URL) {
      for (const [key, value] of [['targetNodeId', 66], ['targetNodeName', 'IDDidicate-DE'],
        ['targetCoreConfigId', 1]]) {
        store.setSetting(`cfg:${key}`, JSON.stringify(value));
      }
    }
    for (const [envKey, key] of Object.entries(LEGACY_FIELDS)) {
      if (legacyEnv[envKey]) store.setSetting(`cfg:${key}`, JSON.stringify(validateSetting(key, legacyEnv[envKey])));
    }
    // Existing approved live installations remain live on migration; missing approval fails closed.
    const approvedLegacy = legacyEnv.DRY_RUN === 'false' &&
      legacyEnv.PRODUCTION_WRITE_CONFIRMATION === 'I_APPROVE_NODE_66_WRITES';
    store.setSetting('cfg:dryRun', JSON.stringify(!approvedLegacy));
    if (legacyEnv.TELEGRAM_ALERT_CHAT_ID) {
      const chatId = Number(legacyEnv.TELEGRAM_ALERT_CHAT_ID);
      if (Number.isSafeInteger(chatId) && chatId > 0) store.setSetting('cfg:alertChatId', JSON.stringify(chatId));
    }
    for (const idText of (legacyEnv.TELEGRAM_ALLOWED_USER_IDS ?? '').split(',')) {
      const id = Number(idText.trim());
      if (Number.isSafeInteger(id) && id > 0 && id !== bootstrap.ownerId) store.addAdmin(id);
    }
    store.setSetting('cfg:version', '2');
  }
  const config = { ...bootstrap };
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    let value = fallback;
    try {
      const stored = store.getSetting(`cfg:${key}`);
      if (stored) value = key === 'dryRun' ? JSON.parse(stored) : validateSetting(key, JSON.parse(stored));
    } catch { throw new Error(`Invalid persisted setting: ${key}`); }
    if (key === 'dryRun' && typeof value !== 'boolean') throw new Error('Invalid persisted dryRun setting');
    config[key] = value;
  }
  if (config.nightStart === config.nightEnd) throw new Error('Invalid persisted schedule: start and end must differ');
  config.alertChatId = Number(store.getSetting('cfg:alertChatId', String(bootstrap.ownerId)));
  if (!Number.isSafeInteger(config.alertChatId) || config.alertChatId <= 0) config.alertChatId = bootstrap.ownerId;
  config.target = { id: config.targetNodeId, name: config.targetNodeName, coreConfigId: config.targetCoreConfigId };
  config.checkIntervalMs = config.checkIntervalSeconds * 1000;
  return config;
}

export function saveRuntimeSetting(store, config, key, value) {
  store.setSetting(`cfg:${key}`, JSON.stringify(value));
  config[key] = value;
  if (key === 'checkIntervalSeconds') config.checkIntervalMs = value * 1000;
  if (['targetNodeId', 'targetNodeName', 'targetCoreConfigId'].includes(key)) {
    config.target = { id: config.targetNodeId, name: config.targetNodeName, coreConfigId: config.targetCoreConfigId };
  }
}
