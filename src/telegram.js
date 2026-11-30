import { log } from './log.js';
import { validateSetting } from './config.js';

const ACTIONS = Object.freeze({
  zero: { title: 'Set night coefficient', execute: (scheduler, id) => scheduler.manualCoefficient(scheduler.config.nightCoefficient, id) },
  normal: { title: 'Set normal coefficient', execute: (scheduler, id) => scheduler.manualCoefficient(scheduler.config.normalCoefficient, id) },
  disable: { title: 'Disable node', execute: (scheduler, id) => scheduler.changeNodeStatus('disabled', id) },
  enable: { title: 'Enable node', execute: (scheduler, id) => scheduler.changeNodeStatus('connecting', id) },
  pause: { title: 'Pause automation (restore normal coefficient)', execute: (scheduler, id) => scheduler.setAutomation(false, id) },
  resume: { title: 'Resume automation', execute: (scheduler, id) => scheduler.setAutomation(true, id) },
});

const baseKeyboard = [
  [{ text: '📊 Status', callback_data: 'status' }, { text: '📜 Recent activity', callback_data: 'history' }],
  [{ text: '🌙 Night coefficient', callback_data: 'do:zero' }, { text: '☀️ Normal coefficient', callback_data: 'do:normal' }],
  [{ text: '🛑 Disable node', callback_data: 'do:disable' }, { text: '✅ Enable node', callback_data: 'do:enable' }],
  [{ text: '⏸ Pause schedule', callback_data: 'do:pause' }, { text: '▶️ Resume schedule', callback_data: 'do:resume' }],
];

const FIELDS = Object.freeze({
  panelBaseUrl: 'Panel HTTPS URL', timezone: 'Time zone (IANA)',
  nightStart: 'Night start HH:MM', nightEnd: 'Night end HH:MM',
  nightCoefficient: 'Night coefficient 0–10', normalCoefficient: 'Normal coefficient 0–10',
  checkIntervalSeconds: 'Check interval in seconds (30–3600)',
});

const b = (title, action) => ({ text: title, callback_data: action });
const back = [b('⬅️ Settings', 'cfg:home'), b('🏠 Main', 'status')];

const menus = Object.freeze({
  panel: [[b('🔗 Panel URL', 'edit:panelBaseUrl')], back],
  node: [[b('🖥 Change node (ID, name, core)', 'edit:node')], back],
  schedule: [
    [b('🌙 Night start', 'edit:nightStart'), b('☀️ Night end', 'edit:nightEnd')],
    [b('🌙 Night coefficient', 'edit:nightCoefficient'), b('☀️ Normal coefficient', 'edit:normalCoefficient')],
    [b('🌍 Time zone', 'edit:timezone'), b('⏱ Check interval', 'edit:checkIntervalSeconds')], back,
  ],
  mode: [[b('🧪 Switch to DRY-RUN', 'mode:dry'), b('🔴 Enable LIVE', 'mode:live')], back],
  admins: [[b('➕ Add admin', 'edit:addAdmin'), b('➖ Remove admin', 'edit:removeAdmin')], back],
  alerts: [[b('🔔 Alert recipient ID', 'edit:alertChatId')], back],
});

export class TelegramBot {
  constructor({ config, store, scheduler, fetcher = globalThis.fetch, onIntervalChanged = () => {} }) {
    this.config = config;
    this.store = store;
    this.scheduler = scheduler;
    this.fetcher = fetcher;
    this.onIntervalChanged = onIntervalChanged;
  }

  async api(method, payload = {}, timeoutMs = 12000) {
    let response;
    try {
      response = await this.fetcher(`https://api.telegram.org/bot${this.config.botToken}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch { throw new Error(`Telegram ${method} transport failed`); }
    if (!response.ok) throw new Error(`Telegram ${method} returned HTTP ${response.status}`);
    let data;
    try { data = await response.json(); }
    catch { throw new Error(`Telegram ${method} invalid response`); }
    if (!data.ok) throw new Error(`Telegram ${method} rejected request`);
    return data.result;
  }

  isOwner(id) { return id === this.config.ownerId; }

  isAuthorized(id) {
    return this.isOwner(id) || this.store.hasAdmin(id);
  }

  mainKeyboard(id) {
    const buttons = baseKeyboard.map((row) => row.map((item) => ({ ...item })));
    buttons[1][0].text = `🌙 Coefficient ${this.config.nightCoefficient}`;
    buttons[1][1].text = `☀️ Coefficient ${this.config.normalCoefficient}`;
    return { inline_keyboard: [...buttons,
      ...(this.isOwner(id) ? [[b('⚙️ Settings / Admins', 'cfg:home')]] : [])] };
  }

  async send(chatId, text, replyMarkup = undefined) {
    const markup = replyMarkup === undefined ? this.mainKeyboard(chatId) : replyMarkup;
    return this.api('sendMessage', {
      chat_id: chatId, text: text.slice(0, 3900),
      ...(markup ? { reply_markup: markup } : {}),
    });
  }

  async alert(text) {
    return this.send(this.config.alertChatId, text, null);
  }

  async statusText() {
    const { node, desired, dryRun } = await this.scheduler.status();
    return [
      '🖥 PasarGuard Node Scheduler',
      `Mode: ${dryRun ? '🧪 DRY-RUN (no panel writes)' : '🔴 LIVE'}`,
      node ? `Node: ${node.name} (#${node.id})` : 'Panel/target: NOT CONFIGURED (open Settings)',
      ...(node ? [`Connection: ${node.status}`, `Current coefficient: ${node.usage_coefficient}`] : []),
      `Desired coefficient: ${desired.coefficient} (${desired.source})`,
      `Automation: ${desired.enabled ? 'ON' : 'PAUSED'}`,
      `${this.config.timezone}: ${desired.localTime}`,
      `Schedule: ${this.config.nightStart}→${this.config.nightCoefficient}, ${this.config.nightEnd}→${this.config.normalCoefficient}`,
    ].join('\n');
  }

  async historyText() {
    const history = this.store.recentAudit(10);
    if (!history.length) return 'No recorded activity yet.';
    return `📜 Last ${history.length} events:\n` + history.map((e) =>
      `${e.created_at}\n${e.operation} [${e.outcome}] (${e.source}) ${e.detail}`,
    ).join('\n\n');
  }

  async settingsMenu(id, section = 'home') {
    if (!this.isOwner(id)) return this.send(id, 'Owner access required.');
    const c = this.config;
    if (section === 'home') return this.send(id, [
      '⚙️ Scheduler settings (Owner only)',
      `Panel: ${c.panelBaseUrl || 'NOT SET'}`,
      `Node: ${c.target.id ? `#${c.target.id} / ${c.target.name} / core ${c.target.coreConfigId}` : 'NOT SET'}`,
      `Schedule: ${c.nightStart}–${c.nightEnd} (${c.timezone})`,
      `Coefficients: night ${c.nightCoefficient}, normal ${c.normalCoefficient}`,
      `Check interval: ${c.checkIntervalSeconds}s`,
      `Mode: ${c.dryRun ? 'DRY-RUN' : 'LIVE'}`,
      `Alerts to: ${c.alertChatId}`,
      `Admins: ${this.store.listAdmins().join(', ') || 'none'}`,
      '🔐 Bot token, API key and Owner ID are managed ONLY in the server .env.',
    ].join('\n'), { inline_keyboard: [
      [b('🔗 Panel', 'cfg:panel'), b('🖥 Node', 'cfg:node')],
      [b('🕒 Schedule', 'cfg:schedule'), b('🛡 Mode', 'cfg:mode')],
      [b('👥 Admins', 'cfg:admins'), b('🔔 Alerts', 'cfg:alerts')],
      [b('🏠 Main', 'status')],
    ] });
    return this.send(id, `⚙️ ${section.toUpperCase()} settings\nCurrent values are shown in Settings.\nChanges require confirmation.`,
      { inline_keyboard: menus[section] ?? [back] });
  }

  pendingKey(id) { return `pending_input:${id}`; }

  async askInput(id, key) {
    if (!this.isOwner(id)) return this.send(id, 'Owner access required.');
    const description = {
      ...FIELDS,
      node: 'Node: ID,exact name,core ID (example: 66,IDDidicate-DE,1)',
      addAdmin: 'Numeric Telegram user ID to add',
      removeAdmin: 'Numeric Telegram user ID to remove (not Owner)',
      alertChatId: 'Numeric Telegram user ID (Owner or existing admin)',
    }[key];
    if (!description) return this.send(id, 'Unknown setting.');
    this.store.setSetting(this.pendingKey(id), JSON.stringify({ key, expires: Date.now() + 5 * 60_000 }));
    return this.send(id, `✏️ Send the new value for:\n${description}\n\nExpires in 5 minutes. Send /cancel to abort.`, null);
  }

  async captureInput(id, text) {
    const pendingRaw = this.store.getSetting(this.pendingKey(id));
    if (!pendingRaw) return false;
    let pending;
    try { pending = JSON.parse(pendingRaw); } catch { pending = null; }
    this.store.setSetting(this.pendingKey(id), '');
    if (!pending || pending.expires < Date.now()) {
      await this.send(id, 'Input expired; open Settings again.');
      return true;
    }
    if (typeof text !== 'string' || text.length > 300) {
      await this.send(id, 'Invalid value; open Settings again.');
      return true;
    }
    try {
      let value;
      if (pending.key === 'node') {
        const parts = text.split(',').map((part) => part.trim());
        if (parts.length !== 3) throw new Error('Use ID,NAME,CORE');
        value = { id: validateSetting('targetNodeId', parts[0]),
          name: validateSetting('targetNodeName', parts[1]),
          coreConfigId: validateSetting('targetCoreConfigId', parts[2]) };
      } else if (pending.key === 'addAdmin' || pending.key === 'removeAdmin' || pending.key === 'alertChatId') {
        value = Number(text);
        if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Use a positive numeric user ID');
        if (pending.key === 'removeAdmin' && value === this.config.ownerId) throw new Error('Cannot remove Owner');
      } else {
        value = validateSetting(pending.key, text);
      }
      const nonce = this.store.createConfirmation(id, JSON.stringify({ type: 'setting', key: pending.key, value }));
      return this.send(id, `⚠️ Confirm ${pending.key} → ${typeof value === 'object' ? JSON.stringify(value) : value}?\n` +
        'Panel/node/schedule changes switch the scheduler to DRY-RUN. Re-enable LIVE explicitly afterward.\nExpires in 60 seconds.', {
        inline_keyboard: [[b('✅ Confirm', `confirm:${nonce}`), b('❌ Cancel', 'cancel')]],
      });
    } catch {
      return this.send(id, '⚠️ Invalid setting value. Nothing changed. Open Settings to retry.');
    }
  }

  async applyOwnerSetting(id, command) {
    const { key, value } = command;
    let result;
    if (key === 'node') result = await this.scheduler.updateNode(value, id);
    else if (key === 'addAdmin') {
      if (value === id) throw new Error('Owner is already authorized');
      this.store.addAdmin(value);
      this.store.addAudit(`telegram:${id}`, 'admin', 'added', String(value));
      result = { outcome: 'updated' };
    } else if (key === 'removeAdmin') {
      if (value === id) throw new Error('Cannot remove Owner');
      this.store.removeAdmin(value);
      if (this.config.alertChatId === value) await this.scheduler.setAlertChat(id, id);
      this.store.addAudit(`telegram:${id}`, 'admin', 'removed', String(value));
      result = { outcome: 'updated' };
    } else if (key === 'alertChatId') result = await this.scheduler.setAlertChat(value, id);
    else if (Object.hasOwn(FIELDS, key)) {
      result = await this.scheduler.updateConfig(key, value, id);
      if (key === 'checkIntervalSeconds') this.onIntervalChanged();
    } else throw new Error('Unsupported setting');
    return result;
  }

  async handle(update) {
    const message = update.message;
    const callback = update.callback_query;
    const userId = message?.from?.id ?? callback?.from?.id;
    const chatId = message?.chat?.id ?? callback?.message?.chat?.id;
    const chatType = message?.chat?.type ?? callback?.message?.chat?.type;
    if (!this.isAuthorized(userId) || chatType !== 'private' || chatId !== userId) {
      if (callback) await this.api('answerCallbackQuery', { callback_query_id: callback.id, text: 'Access denied.', show_alert: true });
      log('warn', { event: 'unauthorized-telegram-update' });
      return;
    }

    if (message) {
      const command = (message.text ?? '').split(' ')[0].split('@')[0];
      if (command === '/cancel') {
        this.store.setSetting(this.pendingKey(userId), '');
        await this.send(chatId, 'Cancelled.');
      } else if (this.isOwner(userId) && await this.captureInput(userId, message.text)) {
        return;
      } else if (command === '/settings' && this.isOwner(userId)) {
        await this.settingsMenu(userId);
      } else if (command === '/history') await this.send(chatId, await this.historyText());
      else await this.send(chatId, await this.statusText());
      return;
    }
    if (!callback) return;
    await this.api('answerCallbackQuery', { callback_query_id: callback.id });
    if (callback.data === 'status') return this.send(chatId, await this.statusText());
    if (callback.data === 'history') return this.send(chatId, await this.historyText());

    if (callback.data?.startsWith('cfg:') || callback.data?.startsWith('edit:') ||
        callback.data?.startsWith('mode:')) {
      if (!this.isOwner(userId)) return this.send(chatId, 'Owner access required.');
      if (callback.data.startsWith('cfg:')) return this.settingsMenu(userId, callback.data.slice(4));
      if (callback.data.startsWith('edit:')) return this.askInput(userId, callback.data.slice(5));
      const live = callback.data === 'mode:live';
      if (!live && callback.data !== 'mode:dry') return;
      const nonce = this.store.createConfirmation(userId, JSON.stringify({ type: 'mode', live }));
      return this.send(chatId, live
        ? `🚨 Enable LIVE for node #${this.config.target.id} (${this.config.target.name}, core ${this.config.target.coreConfigId})?\n` +
          `Schedule: ${this.config.nightStart}–${this.config.nightEnd} ${this.config.timezone}; ` +
          `night=${this.config.nightCoefficient}, normal=${this.config.normalCoefficient}.\nReal API writes may begin immediately!`
        : 'Switch to DRY-RUN? Future PasarGuard writes will stop; previously applied coefficients are unchanged.', {
        inline_keyboard: [[b('✅ Confirm', `confirm:${nonce}`), b('❌ Cancel', 'cancel')]],
      });
    }

    if (callback.data?.startsWith('do:')) {
      const action = callback.data.slice(3);
      if (!Object.hasOwn(ACTIONS, action)) return;
      const nonce = this.store.createConfirmation(userId, action);
      return this.send(chatId, `⚠️ Confirm: ${ACTIONS[action].title} for node #${this.config.target.id}?\nExpires in 60 seconds.\nMode: ${this.config.dryRun ? 'DRY-RUN' : 'LIVE (changes panel)'}`, {
        inline_keyboard: [[
          { text: '✅ Confirm', callback_data: `confirm:${nonce}` },
          { text: '❌ Cancel', callback_data: 'cancel' },
        ]],
      });
    }
    if (callback.data === 'cancel') return this.send(chatId, 'Cancelled.');
    if (callback.data?.startsWith('confirm:')) {
      const nonce = callback.data.slice(8);
      const action = this.store.consumeConfirmation(nonce, userId);
      if (!action) return this.send(chatId, 'Confirmation expired or already used.');
      try {
        let result;
        let title;
        if (Object.hasOwn(ACTIONS, action)) {
          title = ACTIONS[action].title;
          result = await ACTIONS[action].execute(this.scheduler, userId);
        } else {
          const parsed = JSON.parse(action);
          if (!this.isOwner(userId)) return this.send(chatId, 'Owner access required.');
          if (parsed.type === 'setting') {
            result = await this.applyOwnerSetting(userId, parsed);
            title = parsed.key;
          } else if (parsed.type === 'mode' && typeof parsed.live === 'boolean') {
            result = await this.scheduler.setLiveMode(parsed.live, userId);
            title = parsed.live ? 'LIVE enabled' : 'DRY-RUN enabled';
          } else throw new Error('Unsupported confirmation');
        }
        await this.send(chatId, `${result.outcome === 'dry-run' ? '🧪 Simulated' : '✅ Completed'}: ${title}\nResult: ${result.outcome}` +
          (result.safety ? `\nMode: ${result.safety}` : ''));
      } catch (error) {
        log('warn', { event: 'telegram-confirmation-failed', reason: error.message });
        await this.send(chatId, `⚠️ Operation failed: ${error.message.slice(0, 160)}. No further action taken.`);
      }
    }
  }

  async run(signal) {
    log('info', { event: 'telegram-polling-started' });
    while (!signal.aborted) {
      try {
        const offset = Number(this.store.getSetting('telegram_offset', '0'));
        const updates = await this.api('getUpdates', {
          offset, timeout: 20, allowed_updates: ['message', 'callback_query'], limit: 30,
        }, 28000);
        if (!Array.isArray(updates)) throw new Error('Telegram getUpdates returned unexpected data');
        for (const update of updates) {
          try { await this.handle(update); }
          catch (error) {
            log('error', { event: 'telegram-update-error', error: error.message });
            this.store.addAudit('telegram', 'update', 'error', 'Telegram update processing failed');
          } finally {
            this.store.setSetting('telegram_offset', String(update.update_id + 1));
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        log('error', { event: 'telegram-poll-error', error: error.message });
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 5000);
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    }
  }
}
