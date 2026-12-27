import * as L from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import type { ActEnded, ActingChannel, StepAt } from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';
import { of } from 'rxjs';
import {
  dustSpentOn,
  type Finished,
  finishedFrom,
  theFeeFor,
  withItsFeeAdded
} from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { updateIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { committeeReadsOf } from 'vaults-web-shared/committee-reads.js';
import type { ProposalFile } from 'vaults-web-shared/governance-from-the-chain.js';
import type { SuperAdminWorker } from 'vaults-web-shared/super-admin-asks.js';
import { superAdminLedgerOf } from 'vaults-web-shared/super-admin-ledger.js';
import {
  A,
  ACCOUNT,
  ADD_CAROL,
  ADOPTED,
  alice,
  approvedBy,
  B,
  bob,
  C,
  changeOf,
  companyOnChain,
  CREATED,
  LABEL,
  ledgerKey,
  O,
  RETIRED,
  type World,
  world
} from 'vaults-web-shared/super-admins-over-a-test-chain.test-support.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { describe, expect, it, vi } from 'vitest';

import type { OwnWalletDoors } from '../chain/sent-straight-to-the-chain.js';
import type { LabelOnAccount } from '../chain/view-doors.js';
import { changeSuperAdminsAction, type ChangeSuperAdminsReach } from './change-super-admins.js';
import type { Words } from './definition.js';
import { facadeOf } from './own-wallet-double.test-support.js';
import { runAction } from './run.js';

/* A super admin who is no member sends the change through the wallet's own runner: real updates and signatures, with only
 * the network, our service and the person's DUST stood in for. */

const secret = newSecret();
const b64 = (tx: { serialize(): Uint8Array }) => Buffer.from(tx.serialize()).toString('base64');

/** What the network makes of a finished transaction: the one update in it, applied as the ledger checks it. */
const landIn = async (w: World, tx: Finished): Promise<void> => {
  const updates = [...(tx.intents?.values() ?? [])].flatMap((i) => i.actions);
  for (const u of updates) {
    if (!(u instanceof L.MaintenanceUpdate)) throw new Error('not a change of who holds a contract');
    const to = u.updates[0];
    if (!(to instanceof L.ReplaceAuthority)) throw new Error('the update replaces no authority');
    await w.take(
      JSON.stringify({
        address: String(u.address),
        counter: u.counter.toString(),
        to: { committee: to.authority.committee, threshold: to.authority.threshold },
        signatures: u.signatures.map(([index, signature]) => ({ index: Number(index), signature }))
      })
    );
  }
};

interface Given {
  readonly w: World;
  readonly file: ProposalFile;
  /** Our service pays each fee; refuses with these words where they are given. */
  readonly payerSays?: string;
  /** The person's answer when their own DUST is offered. */
  readonly ownDust?: boolean;
  readonly change?: string | null;
  readonly label?: LabelOnAccount;
  /** What our service answers for the signatures it keeps, in place of the file's. */
  readonly kept?: { readonly status: number; readonly body: unknown };
}

const ranWith = async (o: Given) => {
  const { w, file } = o;
  const log: string[] = [];
  const asked: string[] = [];
  const reach: ChangeSuperAdminsReach = {
    chain: () => ({
      indexer: { indexerUri: 'https://i.example', indexerWsUri: 'wss://i.example' },
      ownWallet: (): OwnWalletDoors => ({
        ledger: async () => ({
          Transaction: {
            deserialize: (_s, _p, b, raw): L.Transaction<L.SignatureEnabled, L.Proofish, L.Bindingish> =>
              b === 'binding'
                ? finishedFrom(raw)
                : L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', raw)
          }
        }),
        signSegment: () => vi.fn<ReturnType<OwnWalletDoors['signSegment']>>(),
        facade: async () =>
          facadeOf({
            dust: {
              state: {
                subscribe: (x: { next: (s: unknown) => void }) => {
                  x.next({ progress: { isConnected: true, isStrictlyComplete: () => true } });
                  return { unsubscribe: () => undefined };
                }
              }
            },
            state: () => of({ activeProtocolVersion: DefaultForkSchedule.v9 }),
            adoptTransaction: finishedFrom,
            estimateTransactionFee: async (tx: Finished) => dustSpentOn(tx),
            balanceFinalizedTransaction: async (tx: Finished) => {
              log.push('own DUST pays');
              return { originalTransaction: tx, balancingTransaction: theFeeFor(tx) };
            },
            signRecipe: async (r: unknown) => r,
            finalizeRecipe: async (r: { originalTransaction: Finished }) => withItsFeeAdded(r.originalTransaction),
            submitTransaction: async (tx: Finished | { originalTransaction: Finished }) => {
              await landIn(w, 'originalTransaction' in tx ? tx.originalTransaction : tx);
            },
            revert: async () => undefined
          })
      })
    }),
    superAdmins: () =>
      standIn<SuperAdminWorker>({ reads: () => committeeReadsOf(w.readers, w.chain), ledger: superAdminLedgerOf(L) }),
    labelOn: async () => o.label ?? { of: 'carries', label: LABEL },
    build: async ({ read, to, signatures }) => {
      if (read.state !== 'read') throw new Error('built over a contract nobody read');
      const { counter } = read.authority;
      const update = signatures.reduce(
        (u, s) => u.addSignature(BigInt(s.index), ledgerKey(s.signature)),
        new L.MaintenanceUpdate(
          read.address,
          [
            new L.ReplaceAuthority(
              new L.ContractMaintenanceAuthority(to.committee.map(ledgerKey), to.threshold, counter + 1n)
            )
          ],
          counter
        )
      );
      return {
        have: signatures.length,
        required: read.authority.threshold,
        indexesSigned: signatures.map((s) => s.index),
        counted: signatures,
        proven: updateIn(update).serialize()
      };
    },
    now: Date.now,
    pause: async () => undefined,
    watch: { everyMs: 1, withinMs: 2 }
  };
  const served = o.kept ?? {
    status: 200,
    body: {
      signatures: file.signatures!.map((s) => ({ ...s, to: ADD_CAROL })),
      changes: [
        {
          chainId: file.chainId,
          company: LABEL,
          salt: file.salt,
          change: changeOf(file),
          raisedBy: { key: A, signature: 'aa'.repeat(64) },
          joined: file.joined
        }
      ]
    }
  };
  const ended: ActEnded[] = [];
  const { says, more } = await runAction({
    definition: changeSuperAdminsAction(reach),
    request: standIn<ActRequest>({
      kind: 'act',
      nonce: 'n1',
      expiresAt: Date.now() + 600_000,
      hearsProgress: true,
      requester: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
      intent: {
        name: 'change-super-admins',
        fields: {
          record: 'acc_1',
          company: LABEL,
          account: ACCOUNT,
          ...(o.change === null ? {} : { change: o.change ?? file.chainId })
        }
      }
    }),
    channel: standIn<ActingChannel>({
      step: () => true,
      call: async (_at: StepAt, method: 'GET' | 'PUT' | 'POST', path: string, body?: string) => {
        log.push(`${method} ${path.replace('/api/accounts/acc_1/', '')}`);
        if (path.endsWith('/committee-change/signatures')) return { of: 'answered' as const, ...served };
        if (o.payerSays !== undefined)
          return { of: 'answered' as const, status: 503, body: { nothingWasSent: true, error: o.payerSays } };
        const { tx }: { tx: string } = JSON.parse(String(body));
        const paid = { tx: b64(withItsFeeAdded(finishedFrom(Buffer.from(tx, 'base64')))) };
        return { of: 'answered' as const, status: 200, body: paid };
      },
      answer: (a: ActEnded) => {
        ended.push(a);
        return true;
      }
    }),
    held: { identity: identityFromSecret(secret), secret, account: 0, wallet: { drewTheLabel: () => false } },
    stop: new AbortController().signal,
    confirm: async (lines, _cut, asks) => {
      asked.push(...lines.map((l) => l.key));
      return asks === 'fee' ? o.ownDust === true : true;
    }
  });
  const shown = [...(says === null ? [] : [says]), ...more].map((l: Words) => l.key);
  return { ended: ended[0]!, log, asked, shown };
};

const signed = async (contracts = companyOnChain()) => {
  const w = world(contracts);
  return { w, file: await approvedBy(w, ADD_CAROL, [alice, bob]) };
};
const FEE = 'POST fee';
const held = (w: World) => [ACCOUNT, ADOPTED, RETIRED].map((a) => w.contracts[a]!.committee.length);

describe('A SUPER ADMIN WITH NO SEAT SENDS THE CHANGE FROM THEIR OWN WALLET', () => {
  it('our service pays each fee and their wallet sends each update, with no saved key and no record read', async () => {
    const { w, file } = await signed();
    const got = await ranWith({ w, file });
    /* RED WHEN: a super admin who is no member cannot send, a read of the company's records is asked for them, or our service is asked to send. */
    expect(got.ended).toMatchObject({ ended: 'done', outcome: { state: 'changed', changed: 3, left: 0, notHeld: 0 } });
    expect(got.log).toEqual(['GET committee-change/signatures', FEE, FEE, FEE]);
    expect(held(w)).toEqual([3, 3, 3]);
    /* RED WHEN: a fee is asked for before the person has read who joins and which contracts change. */
    expect(got.asked).toEqual([
      'act.change-super-admins.confirm.after',
      'act.change-super-admins.confirm.joins',
      'act.change-super-admins.confirm.contracts'
    ]);
    expect(got.shown).toEqual(['act.change-super-admins.end.changed']);
  });

  it('where our service pays none, their own DUST does on their yes, and on their no nothing is sent and why is said', async () => {
    const first = await signed();
    const paid = await ranWith({ ...first, payerSays: 'our fee payer is empty.', ownDust: true });
    /* RED WHEN: a change waits on our fee payer though the person said their own DUST pays. */
    expect([paid.ended.ended, held(first.w)]).toEqual(['done', [3, 3, 3]]);
    expect(paid.log.filter((l) => l === 'own DUST pays')).toHaveLength(3);
    const second = await signed();
    const no = await ranWith({ ...second, payerSays: 'our fee payer is empty.', ownDust: false });
    expect(no.ended).toMatchObject({ ended: 'stopped' });
    expect([second.w.sends, held(second.w)]).toEqual([[], [2, 2, 2]]);
    /* RED WHEN: a change nobody paid for ends without saying which contract and why. */
    expect(no.ended).toMatchObject({
      refused: expect.stringMatching(/^act\.change-super-admins\.why\.(not-sent|may-be-sent)$/)
    });
  });

  it('names a vault other keys hold before paying and at the end, and tells the page it is not a plain done', async () => {
    const c = companyOnChain();
    const view = { vaults: [ADOPTED, CREATED].map((a) => Uint8Array.from(Buffer.from(a, 'hex'))), retiredAt: [] };
    const { w, file } = await signed({ ...c, [ACCOUNT]: { ...c[ACCOUNT]!, view } });
    const got = await ranWith({ w, file });
    /* RED WHEN: a vault left with other keys is not named to the person before anybody pays, or the end reads as everything changed. */
    expect(got.asked).toContain('act.change-super-admins.confirm.others-hold');
    expect(got.shown).toEqual(['act.change-super-admins.end.others-hold']);
    expect(got.ended).toMatchObject({ ended: 'done', outcome: { state: 'others-hold', changed: 2, notHeld: 1 } });
    expect(w.contracts[CREATED]!.committee).toEqual([O]);
  });
});

describe('WHAT IT WILL NOT TAKE ON THE WORD OF THE PAGE OR OUR SERVICE', () => {
  it('an account that is not the company named, and a change our service does not keep', async () => {
    const { w, file } = await signed();
    const other = await ranWith({
      w,
      file,
      label: { of: 'carries', label: companyLabelFrom(`co_${'99'.repeat(32)}`) }
    });
    /* RED WHEN: a page naming another account has its contracts changed under this company's name. */
    expect(other.ended).toMatchObject({ refused: 'act.change-super-admins.why.another-account' });
    const none = await ranWith({ w, file, change: 'ee'.repeat(32) });
    expect(none.ended).toMatchObject({ refused: 'act.change-super-admins.why.no-change' });
    const altered = { chainId: file.chainId, company: LABEL, salt: file.salt, joined: file.joined };
    const forged = await ranWith({
      w,
      file,
      kept: {
        status: 200,
        body: { signatures: file.signatures, changes: [{ ...altered, change: { ...changeOf(file), threshold: 1 } }] }
      }
    });
    /* RED WHEN: a change our service altered is sent under the identity every signer saw. */
    expect(forged.ended).toMatchObject({
      refused: 'act.change-super-admins.why.not-this-change',
      code: 'not-this-change'
    });
    expect(w.sends).toEqual([]);
  });

  it('signatures our service says it keeps count only on the chain, and signatures it cannot give stop it before anybody pays', async () => {
    const { w, file } = await signed();
    const short = { ...file, signatures: file.signatures!.filter((s) => s.index === 0) };
    const got = await ranWith({ w, file: short });
    /* RED WHEN: a contract is sent for on fewer signatures than the chain asks. */
    expect(got.ended).toMatchObject({ code: 'not-enough' });
    const down = await ranWith({ w, file, kept: { status: 503, body: { error: 'away' } } });
    expect(down.ended).toMatchObject({ refused: 'act.change-super-admins.why.signatures-unread' });
    expect([w.sends, down.log]).toEqual([[], ['GET committee-change/signatures']]);
  });

  it('with no change named, brings a vault left behind to the committee the account holds', async () => {
    const { w, file } = await signed();
    w.contracts[ACCOUNT] = { ...w.contracts[ACCOUNT]!, committee: [A, B, C], counter: 4n };
    const got = await ranWith({ w, file, change: null });
    /* RED WHEN: a company half changed can only be finished by raising the change again. */
    expect(got.ended).toMatchObject({ ended: 'done', outcome: { state: 'changed', changed: 2 } });
    expect(held(w)).toEqual([3, 3, 3]);
  });
});
