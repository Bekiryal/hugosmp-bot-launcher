const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const BEARER = /\bBearer\s+[^\s,;]+/gi;
const TOKENISH = /\b(?:access_token|refresh_token|client_secret|user_code)=?[^\s&;,]*/gi;

export function sanitizeLogMessage(input) {
  const text = String(input ?? '');
  return text
    .replace(EMAIL, '[E-Mail]')
    .replace(BEARER, 'Bearer [redacted]')
    .replace(TOKENISH, '[redacted]')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .slice(0, 500);
}

export function friendlyError(error) {
  const message = String(error?.message || error || '').toLowerCase();
  if (message.includes('does this account own minecraft') || message.includes('failed to obtain profile')) {
    return 'Für dieses Microsoft-Konto wurde kein Java Edition Profil gefunden.';
  }
  if (message.includes('timed out') || message.includes('timeout')) return 'Zeitüberschreitung beim Verbindungsaufbau.';
  if (message.includes('econnrefused') || message.includes('enotfound') || message.includes('getaddrinfo')) {
    return 'Serveradresse nicht erreichbar. Prüfe Adresse und Port in den Einstellungen.';
  }
  if (message.includes('socket hang up') || message.includes('socketclosed')) return 'Die Verbindung zum Server wurde beendet.';
  if (message.includes('invalid') && message.includes('token')) return 'Microsoft-Anmeldung abgelaufen. Bitte erneut anmelden.';
  return 'Verbindung fehlgeschlagen. Weitere Details stehen im individuellen Bot-Log.';
}
