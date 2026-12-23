/** A report on disk keeps every entry under one header, and never fails what it reports on. */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { appendReport } from './report-file.js';

describe('a report on disk', () => {
  it('is made with its folder and one header, and each entry is added after the last', () => {
    // RED WHEN: an entry replaces the ones before it, or the header is left out or written again.
    const file = join(mkdtempSync(join(tmpdir(), 'report-')), 'logs', 'report');
    appendReport(file, 'HEADER\n', 'one\n');
    appendReport(file, 'HEADER\n', 'two\n');
    expect(readFileSync(file, 'utf8')).toBe('HEADER\none\ntwo\n');
  });

  it('is given up quietly when the disk refuses it', () => {
    // RED WHEN: a report that cannot be written stops the request it was about.
    const folder = mkdtempSync(join(tmpdir(), 'report-'));
    expect(() => appendReport(folder, 'HEADER\n', 'one\n')).not.toThrow();
  });
});
