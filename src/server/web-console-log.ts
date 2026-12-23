/** Keeps what a development page reported: each post appended to a report on disk, redacted again here so no secret reaches the file. */
import { resolve } from 'node:path';

import { redactSecrets } from 'vaults-core/core/redact-secrets.js';

import { settingsFrom } from '../settings.js';
import { appendReport } from './report-file.js';

/** One thing the browser said, as it arrives on the wire. */
export type WebConsoleEntry = { level: string; message: string; stack?: string };

/** How many entries one post may carry. Beyond this the rest are dropped. */
export const MAX_ENTRIES = 200;

/** The file `WEB_CONSOLE_LOG` names, read as each post is written, so a test can name its own. */
export const webConsoleLogPath = (): string => resolve(settingsFrom().WEB_CONSOLE_LOG);

/** Said once, when the file is created, so a stranger opening it knows what it is. */
const HEADER = [
  'REPORT-WEB-CONSOLE: what the browser said',
  '',
  'Every uncaught error, rejection, console message and failed request from a page',
  'served by the development build, with the time and the address of the page it',
  'came from. Appended to, not overwritten: a page that reloads after it breaks is',
  'the ordinary case, and overwriting would throw away the reason it reloaded.',
  '',
  'Anything shaped like a key, a seed, a token or a password is removed before it',
  'reaches this file.',
  '',
  ''
].join('\n');

/** What one post looks like in the file; the page's address is redacted too, since a query string can carry a token. */
export const renderWebConsole = (page: string, entries: readonly WebConsoleEntry[], at: Date): string => {
  const lines = [`${at.toISOString()}  ${redactSecrets(page)}`];
  for (const entry of entries.slice(0, MAX_ENTRIES)) {
    lines.push(`  ${String(entry.level).slice(0, 20).padEnd(14)} ${redactSecrets(entry.message)}`);
    if (entry.stack) {
      for (const line of redactSecrets(entry.stack).split('\n').slice(0, 20)) {
        if (line.trim()) lines.push(`                 ${line.trim()}`);
      }
    }
  }
  return `${lines.join('\n')}\n\n`;
};

/** Appends one post, creating the file and its folder if needed. It never throws: a page that cannot be observed still works. */
export const appendWebConsole = (page: string, entries: readonly WebConsoleEntry[], at: Date = new Date()): void => {
  appendReport(webConsoleLogPath(), HEADER, renderWebConsole(page, entries, at));
};
