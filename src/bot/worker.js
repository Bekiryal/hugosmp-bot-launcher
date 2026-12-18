import 'dotenv/config';
import { createRequire } from 'node:module';
import { Authflow, Titles } from 'prismarine-auth';
import { createEncryptedCacheFactory } from '../auth/secure-cache.js';
import { friendlyError, sanitizeLogMessage } from '../logging/safe-log.js';

const require = createRequire(import.meta.url);
const mineflayer = require('mineflayer');
let bot = null;
let stopped = false;
let spawned = false;
let afkState = false;
let afkResponseTimer = null;
let resourceTimer = null;

function send(message) {
  if (process.connected) process.send(message);
}

function log(level, message) {
  send({ type: 'log', level, message: sanitizeLogMessage(message) });
}

function stripFormatting(value) {
  return String(value || '').replace(/§[0-9a-fk-or]/gi, '').replace(/\s+/g, ' ').trim();
}

function isPositiveAfkConfirmation(value) {
  const text = stripFormatting(value).toLowerCase();
  if (!/\b(afk|away)\b/.test(text)) return false;
  if (/\b(not|no longer|isn't|is not|disabled|off|failed|cannot|can't)\b/.test(text)) return false;
  return [
    /\byou(?:'re| are)\s+(?:now\s+)?(?:afk|away)\b/,
    /\bnow\s+you(?:'re| are)\s+(?:afk|away)\b/,
    /\b(?:you have|you've)\s+(?:been\s+)?(?:set|marked)\s+(?:as\s+)?(?:afk|away)\b/,
    /\b(?:afk|away)(?:\s+mode|\s+status)?\s+(?:is\s+)?(?:enabled|activated|active|on)\b/,
    /\b(?:entered|entering)\s+(?:afk|away)(?:\s+mode)?\b/,
    /\b(?:set|marked)\s+(?:to\s+)?(?:afk|away)\b/
  ].some((pattern) => pattern.test(text));
}

function onChatText(message) {
  const text = stripFormatting(message);
  if (!text) return;
  if (isPositiveAfkConfirmation(text) && !afkState) {
    afkState = true;
    clearTimeout(afkResponseTimer);
    send({ type: 'afk', active: true, at: new Date().toISOString() });
    log('success', `Servernachricht: ${text}`);
  } else {
    log('chat', text);
  }
}

function makeMicrosoftAuth(accountId) {
  return (client, options) => {
    const authflow = new Authflow(
      accountId,
      createEncryptedCacheFactory(accountId),
      {
        flow: 'live',
        authTitle: Titles.MinecraftNintendoSwitch,
        deviceType: 'Nintendo'
      },
      (data) => {
        send({
          type: 'auth-code',
          verificationUri: data.verification_uri,
          userCode: data.user_code,
          expiresAt: Date.now() + (Number(data.expires_in) || 900) * 1000
        });
      }
    );
    client.authflow = authflow;
    authflow.getMinecraftJavaToken({ fetchProfile: true, fetchCertificates: !options.disableChatSigning })
      .then(({ token, profile, certificates }) => {
        if (!profile || profile.error) throw new Error('Minecraft Java Profil ist nicht verfügbar.');
        options.haveCredentials = token !== null;
        Object.assign(client, certificates || {});
        const session = { accessToken: token, selectedProfile: profile, availableProfile: [profile] };
        client.session = session;
        client.username = profile.name;
        options.accessToken = token;
        client.emit('session', session);
        send({ type: 'player', playerName: profile.name });
        send({ type: 'status', status: 'connecting' });
        options.connect(client);
      })
      .catch((error) => {
        if (stopped) return;
        send({ type: 'status', status: 'error', error: friendlyError(error) });
        log('error', friendlyError(error));
        client.emit('error', error);
        setTimeout(() => process.exit(1), 100).unref?.();
      });
  };
}

async function start(config) {
  if (bot || stopped) return;
  send({ type: 'status', status: 'authenticating' });
  log('info', `Verbinde mit ${config.host}:${config.port} · Minecraft ${config.version}.`);
  let cpuBaseline = process.cpuUsage();
  let timeBaseline = process.hrtime.bigint();
  resourceTimer = setInterval(() => {
    const now = process.hrtime.bigint();
    const elapsedMs = Number(now - timeBaseline) / 1e6;
    const cpuDelta = process.cpuUsage(cpuBaseline);
    cpuBaseline = process.cpuUsage();
    timeBaseline = now;
    send({
      type: 'resources',
      cpuPercent: elapsedMs > 0 ? ((cpuDelta.user + cpuDelta.system) / (elapsedMs * 1000)) * 100 : 0,
      rssBytes: process.memoryUsage().rss,
      heapBytes: process.memoryUsage().heapUsed
    });
  }, 5000);
  resourceTimer.unref?.();

  try {
    const client = require('minecraft-protocol').createClient({
      username: config.id,
      auth: makeMicrosoftAuth(config.id),
      host: config.host,
      port: config.port,
      version: config.version,
      hideErrors: true,
      disableChatSigning: false,
      clientSettings: { viewDistance: 6, locale: 'de_de' }
    });
    bot = mineflayer.createBot({
      client,
      username: config.id,
      viewDistance: 'tiny',
      chat: 'enabled',
      loadInternalPlugins: true,
      hideErrors: true,
      logErrors: false
    });
    bot.on('error', (error) => {
      if (!stopped) {
        log('error', friendlyError(error));
        send({ type: 'status', status: 'error', error: friendlyError(error) });
      }
    });
    bot.on('kicked', (reason) => {
      const safeReason = stripFormatting(typeof reason === 'string' ? reason : JSON.stringify(reason));
      log('warn', `Server hat getrennt: ${safeReason || 'ohne Begründung'}`);
    });
    bot.on('messagestr', (message) => onChatText(message));
    bot.on('spawn', () => {
      if (spawned || stopped) return;
      spawned = true;
      send({ type: 'status', status: 'online' });
      log('success', 'Vollständig verbunden. Sende /afk.');
      bot.chat('/afk');
      afkResponseTimer = setTimeout(() => {
        if (!afkState) log('warn', 'Keine eindeutige AFK-Bestätigung vom Server erhalten.');
      }, 15000);
      afkResponseTimer.unref?.();
    });
    bot.on('end', (reason) => {
      clearTimeout(afkResponseTimer);
      if (afkState) {
        afkState = false;
        send({ type: 'afk', active: false });
      }
      if (!stopped) {
        log('warn', `Verbindung beendet${reason ? `: ${stripFormatting(reason)}` : ''}.`);
        send({ type: 'status', status: 'offline' });
      }
      bot = null;
      if (!stopped) setTimeout(() => process.exit(1), 250).unref?.();
    });
  } catch (error) {
    log('error', friendlyError(error));
    send({ type: 'status', status: 'error', error: friendlyError(error) });
    process.exitCode = 1;
  }
}

function stop(reason = 'user') {
  if (stopped) return;
  stopped = true;
  clearTimeout(afkResponseTimer);
  clearInterval(resourceTimer);
  if (afkState) {
    afkState = false;
    send({ type: 'afk', active: false });
  }
  send({ type: 'status', status: 'stopping' });
  log('info', 'Bot wird getrennt.');
  if (bot) {
    const current = bot;
    bot = null;
    current.quit('Manager stop');
    setTimeout(() => process.exit(0), 1200).unref?.();
  } else {
    process.exit(0);
  }
}

process.on('message', (message) => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'start') start(message).catch((error) => {
    log('error', friendlyError(error));
    send({ type: 'status', status: 'error', error: friendlyError(error) });
    process.exit(1);
  });
  if (message.type === 'stop') stop(message.reason);
});

process.on('disconnect', () => stop('backend-disconnected'));
process.on('SIGTERM', () => stop('sigterm'));
process.on('SIGINT', () => stop('sigint'));
