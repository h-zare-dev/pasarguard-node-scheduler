import { DEFAULTS } from './config.js';
const formatters = new Map();

export function tehranParts(date = new Date(), timezone = 'Asia/Tehran') {
  if (!formatters.has(timezone)) formatters.set(timezone, new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }));
  const parts = Object.fromEntries(formatters.get(timezone).formatToParts(date)
    .filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute),
  };
}

function dateKey({ year, month, day }) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function scheduleAt(date = new Date(), config = DEFAULTS) {
  const local = tehranParts(date, config.timezone);
  const minutes = local.hour * 60 + local.minute;
  const start = Number(config.nightStart.slice(0, 2)) * 60 + Number(config.nightStart.slice(3));
  const end = Number(config.nightEnd.slice(0, 2)) * 60 + Number(config.nightEnd.slice(3));
  const night = start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
  const previousDay = (night && start > end && minutes < end) || (!night && start < end && minutes < start);
  const windowDay = previousDay ? new Date(Date.UTC(local.year, local.month - 1, local.day - 1)) : null;
  const windowKey = night
    ? `night:${windowDay ? windowDay.toISOString().slice(0, 10) : dateKey(local)}`
    : `normal:${windowDay ? windowDay.toISOString().slice(0, 10) : dateKey(local)}`;
  return { night, coefficient: night ? config.nightCoefficient : config.normalCoefficient, windowKey,
    localTime: `${dateKey(local)} ${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}` };
}

export function desiredCoefficient(now, store, config = DEFAULTS) {
  const schedule = scheduleAt(now, config);
  if (store.getSetting('automation_enabled', 'true') !== 'true') {
    return { ...schedule, enabled: false, source: 'paused' };
  }
  const override = store.getSetting('manual_override', '');
  if (override) {
    try {
      const parsed = JSON.parse(override);
      if (parsed.windowKey === schedule.windowKey && Number.isFinite(parsed.coefficient) && parsed.coefficient >= 0 && parsed.coefficient <= 10) {
        return { ...schedule, coefficient: parsed.coefficient, enabled: true, source: 'manual-override' };
      }
    } catch { /* Invalid historic state falls back to schedule. */ }
  }
  return { ...schedule, enabled: true, source: 'schedule' };
}
