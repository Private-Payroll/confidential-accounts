/** A report on disk that is only ever added to, so what one run wrote is still there after the next. */
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Adds `text` to `file`, making it with `header` and its folder the first time. It never throws: what is reported on goes on without its report. */
export function appendReport(file: string, header: string, text: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, (existsSync(file) ? '' : header) + text);
  } catch {
    /* the report is a convenience; what it reports on is not */
  }
}
