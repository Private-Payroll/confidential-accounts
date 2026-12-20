import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it, onTestFinished } from 'vitest';

import { ranDirectly } from './run-directly.mjs';

/* A script started directly runs on every Node, the ones without import.meta.main included. */
describe('whether a module is the file node was started with', () => {
  it("takes Node's own answer where it gives one", () => {
    /* RED WHEN: a Node that says a module was imported has it run as if started. */
    expect(ranDirectly({ main: false, url: import.meta.url }, ['node', import.meta.filename])).toBe(false);
    expect(ranDirectly({ main: true, url: import.meta.url }, ['node'])).toBe(true);
  });

  it('compares the started file with the module on a Node that gives no answer, links resolved', () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-directly-'));
    onTestFinished(() => rmSync(dir, { recursive: true }));
    const script = join(dir, 'a', 'door.mjs');
    mkdirSync(join(dir, 'a'));
    mkdirSync(join(dir, 'b'));
    writeFileSync(script, '');
    writeFileSync(join(dir, 'b', 'door.mjs'), '');
    symlinkSync(join(dir, 'a'), join(dir, 'link'));
    const meta = { url: pathToFileURL(script).href };
    /* RED WHEN: a script run directly on such a Node does nothing, as `import.meta.main` alone leaves it. */
    expect(ranDirectly(meta, ['node', script])).toBe(true);
    expect(ranDirectly(meta, ['node', join(dir, 'link', 'door.mjs')])).toBe(true);
    /* RED WHEN: a file of the same name elsewhere, or no file at all, runs the module's script on import. */
    expect(ranDirectly(meta, ['node', join(dir, 'b', 'door.mjs')])).toBe(false);
    expect(ranDirectly(meta, ['node'])).toBe(false);
  });
});
