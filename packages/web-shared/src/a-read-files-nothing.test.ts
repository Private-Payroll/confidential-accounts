/** A read of a vault's records files nothing (`recordsReadHere`): its store holds no signing key and refuses to file before anything is sent. */
import { type Hex, newSigningKeypair, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { sealPool } from 'vaults-core/midnight/vault-pool.js';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { describe, expect, it } from 'vitest';

import { believeAll, NO_NOTES } from './company-view.test-support.js';
import { HttpSealedPoolStore } from './http-sealed-pool-store.js';
import type { InvitationSend as WireSend } from './invitation-refusals.js';
import type { ThroughTheView } from './sealed-store-reach.js';
import { ReadFilesNothing } from './sealed-store-refusals.js';
import { readRoutesOverSend } from './testing/service-routes-in-memory.js';
import { storeReachOver } from './testing/writes-over-a-send.js';
import { recordsReadHere } from './vault-page-doors.js';

const VAULT = 'ab'.repeat(32);
const SIGNING = newSigningKeypair();
const WRAPPING = newWrappingKeypair();

describe("a read of a vault's records files nothing", () => {
  it('reads the newest version a filing store filed, and refuses to file one before anything is sent', async () => {
    const filed = new Map<string, unknown>();
    const sent: string[] = [];
    const send: WireSend = async (path, init) => {
      sent.push(`${init.method} ${path}`);
      if (init.method === 'PUT') {
        const wire: unknown = JSON.parse(init.body!);
        filed.set(path, wire);
        return {
          status: 201,
          body: { filed: true, record: 'pool', version: bodyField(wire, 'version'), digest: bodyField(wire, 'digest') }
        };
      }
      const newest = [...filed.values()].at(-1) ?? null;
      return { status: 200, body: { record: 'pool', filed: newest } };
    };
    const pool = sealPool(VAULT, NO_NOTES, [{ id: 'aa'.repeat(32), wrappingPublicKey: WRAPPING.publicKey }], 1, 'pool');
    await new HttpSealedPoolStore(
      'pool',
      storeReachOver(readRoutesOverSend(send, { directory: 'empty', newest: 'none-entered' }), 'acc_reads'),
      SIGNING.secret,
      believeAll
    ).put(VAULT, pool);
    /* The company's view as the read reaches it: each read answered from what was filed, each filing or entry recorded as sent. */
    const viewed: ThroughTheView = {
      vaultRecord: async (asked) => {
        sent.push(`read ${asked.record}`);
        return (await send(`/api/accounts/acc_reads/vaults/${asked.vault}/records/${asked.record}`, { method: 'GET' }))
          .body;
      },
      companyRecord: async () => {
        throw new Error('a read of a vault reads no company record');
      },
      file: async (w) => {
        sent.push(`file ${w.to}`);
        return null;
      },
      manifest: {
        newest: async () => {
          throw new Error('a read asks no newest version');
        },
        enter: async () => {
          sent.push('enter');
        }
      },
      company: 'acc_read'
    };
    const reading = recordsReadHere(believeAll, viewed)('pool');
    /* RED WHEN: the read's store does not read what a filing store filed. */
    expect((await reading.get(VAULT))?.version).toBe(1);
    sent.length = 0;
    const again = sealPool(
      VAULT,
      NO_NOTES,
      [{ id: 'aa'.repeat(32), wrappingPublicKey: WRAPPING.publicKey }],
      2,
      'pool'
    );
    /* RED WHEN: a read files a version, signed with whatever key it could reach. */
    await expect(reading.put(VAULT, again)).rejects.toThrow(ReadFilesNothing);
    expect(sent).toEqual([]);
    /* RED WHEN: a store built to file can still be built with no signing key. */
    expect(
      () =>
        new HttpSealedPoolStore(
          'pool',
          storeReachOver(readRoutesOverSend(send, { directory: 'empty', newest: 'none-entered' }), 'acc_reads'),
          '' as Hex,
          believeAll
        )
    ).toThrow(/no signing key/);
  });
});
