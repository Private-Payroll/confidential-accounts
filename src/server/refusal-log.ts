/** Keeps why the service refused a request: one entry for each, appended to a report on disk, redacted on the way there. */
import { resolve } from 'node:path';

import { redactSecrets } from 'vaults-core/core/redact-secrets.js';

import { settingsFrom } from '../settings.js';
import { appendReport } from './report-file.js';

/** The file `REFUSAL_LOG` names, read as each entry is written, so a test can name its own. */
export const refusalLogPath = (): string => resolve(settingsFrom().REFUSAL_LOG);

/** Said once, when the file is created, so a stranger opening it knows what it is. */
const HEADER = [
  'REPORT-REFUSALS: what the service refused, and why',
  '',
  'One entry for each request the service refused and wrote down: a 400 for a request it',
  'could not do, a 422 or a 502 for a call it relayed that was refused or failed, and a',
  '401 for a request from somebody who is not signed in. Each entry has the time, the',
  'status, the method and the path, then the kind of error and the sentence the person',
  'was given. For a 401 the sentence is always "not signed in" and the kind is the cause:',
  'no credential, two session cookies, a sign-in that is revoked, unknown or expired, or',
  'a person this service does not hold. That cause is kept only here and is never sent',
  'back to the caller. A known person is named by the first characters of their id.',
  'Appended to, not overwritten, because a walk that hits thirteen refusals needs all',
  'thirteen and not the last one.',
  '',
  'Reason and path are redacted here, and the browser received them unredacted: the page',
  'has its own redactor on the way to the wire, and this file has this one on the way to',
  'disk. Anything shaped like a key, a seed, a token or a password is removed before it',
  'reaches this file, so a line here and the sentence a person saw are the same message',
  'and not the same string, and where they differ this one is the safe one.',
  '',
  'This header is worded in long sentences on purpose: twelve short words in a row have',
  'the shape of a seed phrase, and a header written in short words is one every search',
  'of this file trips over.',
  '',
  ''
].join('\n');

/** What one refusal looks like, exported so the format has a test with no filesystem. */
export const renderRefusal = (
  method: string,
  path: string,
  status: number,
  kind: string,
  reason: string,
  at: Date
): string =>
  `${at.toISOString()}  ${status} ${String(method).slice(0, 10).toUpperCase().padEnd(6)} ` +
  `${redactSecrets(path)}\n` +
  `                            ${String(kind).slice(0, 40)}: ${redactSecrets(reason)}\n`;

/** Appends one refusal, creating the file and its folder if needed. It never throws: a service that cannot write its report still answers. */
export const appendRefusal = (
  method: string,
  path: string,
  status: number,
  kind: string,
  reason: string,
  at: Date = new Date()
): void => {
  appendReport(refusalLogPath(), HEADER, renderRefusal(method, path, status, kind, reason, at));
};
