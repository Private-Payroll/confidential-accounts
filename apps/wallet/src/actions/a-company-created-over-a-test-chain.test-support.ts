/**
 * A company created by the wallet's own runner, builder and sends over a ledger in memory that checks every signature,
 * with our service and the network answering as a test has them answer, and each press stopped where a test stops it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as L from '@midnightntwrk/ledger-v9';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { createVerifierKey } from '@midnightntwrk/midnight-js-types';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import type { ActEnded, CalledOver } from 'midnight-identity/profile/channel';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { SealedKeyring } from 'midnight-identity/profile/unlock';
import { of } from 'rxjs';
import * as accountModule from 'vaults-contracts/account';
import { toHex } from 'vaults-core/core/crypto.js';
import {
  DEPLOYED_CIRCUITS,
  FIRST_STEP_CIRCUITS,
  LATER_STEP_CIRCUITS,
  PLUGIN_CIRCUITS
} from 'vaults-core/midnight/deferral.js';
import { refusedAtTheDoor } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import {
  dustSpentOn,
  type Finished,
  finishedFrom,
  theFeeFor,
  withItsFeeAdded
} from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import type { Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { openKeyring, sealKeyring, tidiedWith } from 'vaults-web-shared/keyring-blob.js';
import { newestTimeToLive } from 'vaults-web-shared/vault-builder.js';
import type { Provable } from 'vaults-web-shared/vault-proof-workers.js';
import { onTestFailed, onTestFinished, vi } from 'vitest';

import { liveConstruction } from '../chain/account-as-constructed.js';
import { type AccountBuilderAsk, accountBuilderDeps, answerAccountAsk } from '../chain/account-builder.js';
import { accountBuilding } from '../chain/account-builder-client.js';
import { labelReader } from '../chain/company-label-on-chain.js';
import { owedStepOf } from '../chain/creation-chain.js';
import type { OwnWalletDoors } from '../chain/sent-straight-to-the-chain.js';
import { keyringSealKeyFor } from '../keyring/seal-key.js';
import { aBuilderAnswering, keptFor } from './a-company-kept-to-be-finished.test-support.js';
import { anActingChannel, endedInto } from './a-company-reach.test-support.js';
import type { Words } from './definition.js';
import { finishCompanyAction } from './finish-company.js';
import type { FinishCompanyReach } from './finish-company-run.js';
import { facadeOf } from './own-wallet-double.test-support.js';
import { runAction } from './run.js';
import { handedInFor, marksInMemory } from './seats-the-words-make.test-support.js';

const NET = 'undeployed';
const MANAGED = join(import.meta.dirname, '../../../../contracts/managed');
const keysRead = new Map<string, Uint8Array>();
/** A verifier key as built, read from the disk once: a press reads every key, and one slow or failed read stops it. */
const keyFile = (c: string): Uint8Array => {
  const key = keysRead.get(c) ?? new Uint8Array(readFileSync(join(MANAGED, 'keys', `${c}.verifier`)));
  keysRead.set(c, key);
  return key.slice();
};
const bytesOf = (b: string) => new Uint8Array(Buffer.from(b, 'base64'));
const asB64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const ASKER = { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' };

/** What the network does with one transaction handed to it. */
export type Taken =
  /** Lands, and says so. */
  | 'lands'
  /** Lands, and the connection drops before it says so. */
  | 'lands-unsaid'
  /** Is refused at the node's door, and never lands. */
  | 'refused'
  /** Is taken in with no answer; it lands only when `poolLands` is called. */
  | 'waits';

/** What our service does with what the page hands it: as it should, with an error, no answer, or a yes it does not mean. */
export type Serves = 'as-it-should' | 'fails' | 'unreached' | 'lies';

/** Each thing a press does that leaves the wallet, in order, by which a test cuts a press and reads what it did. */
export type Did =
  | 'kept'
  | 'recorded'
  | 'fee account-deploy'
  | 'fee creation-step'
  | 'fee account-call'
  | 'sent account-deploy'
  | 'sent creation-step'
  | 'sent account-call'
  | 'asked the person';

const isAnAsk = (x: object): x is AccountBuilderAsk => 'id' in x && 'ask' in x;

const isACall = (action: object): boolean => 'entryPoint' in action;

/** The builder this wallet runs, over the keys on disk, with circuit proofs stood in for: the chain here checks none. */
const theWalletsBuilder = async () => {
  const deps = await accountBuilderDeps()();
  const NEVER_ASKED: L.ProvingProvider = {
    check: async () => {
      throw new Error('asked to check a circuit');
    },
    prove: async () => {
      throw new Error('asked to prove a circuit');
    },
    lookupKey: async () => undefined
  };
  /* A call's proofs are left out; a deploy and an update carry none, and are proved as they are. */
  const prove = async (tx: Provable) =>
    tx instanceof L.Transaction && ![...(tx.intents?.values() ?? [])].flatMap((i) => i.actions).some(isACall)
      ? tx.prove(NEVER_ASKED, L.CostModel.initialCostModel())
      : tx;
  /* This screen environment does not take the Node Buffer the provider hashes for bytes, so verifiers are read here. */
  const accountZkConfig = Object.assign(new NodeZkConfigProvider<string>(MANAGED), {
    getVerifierKey: async (circuit: string) => createVerifierKey(keyFile(circuit))
  });
  const loaded = Object.assign(deps, { prove, accountZkConfig });
  return accountBuilding(() =>
    aBuilderAnswering(async (ask) => {
      const asked = { ...ask, id: 1 };
      if (!isAnAsk(asked)) throw new Error('that is no ask of the builder');
      return answerAccountAsk(async () => loaded, asked);
    })
  );
};

/** A transaction of a creation read with its proofs stood in for, so a fee can be merged into it: it carries none of its own. */
const readable = (raw: Uint8Array): Unproven => {
  try {
    const tx = L.Transaction.deserialize<L.SignatureEnabled, L.Proof, L.PreBinding>(
      'signature',
      'proof',
      'pre-binding',
      raw
    );
    const [intent] = tx.intents?.values() ?? [];
    const [action] = intent?.actions ?? [];
    if (intent === undefined || action === undefined) throw new Error('the transaction does nothing');
    const again = L.Intent.new(intent.ttl);
    if (action instanceof L.ContractDeploy)
      return L.Transaction.fromParts(NET, undefined, undefined, again.addDeploy(action));
    if (action instanceof L.MaintenanceUpdate)
      return L.Transaction.fromParts(NET, undefined, undefined, again.addMaintenanceUpdate(action));
    throw new Error('a proven call is not read here');
  } catch {
    return L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', raw);
  }
};

const kindOf = (tx: Unproven): 'account-deploy' | 'creation-step' | 'account-call' => {
  const [action] = [...(tx.intents?.values() ?? [])].flatMap((i) => i.actions);
  if (action instanceof L.ContractDeploy) return 'account-deploy';
  return action instanceof L.MaintenanceUpdate ? 'creation-step' : 'account-call';
};

/** The ledger in memory: each transaction applied at the chain's own time with its signatures checked. */
class TestChain {
  state = L.LedgerState.blank(NET);
  readonly landed = new Set<string>();
  readonly deploys: string[] = [];
  readonly pool: { readonly tx: Unproven; readonly names: readonly string[] }[] = [];
  /** Why the ledger refused each transaction it refused, for a test that fails to say. */
  readonly refused: string[] = [];
  constructor(readonly time: () => number) {}
  apply(tx: Unproven, names: readonly string[]): boolean {
    const at = new Date(this.time());
    const s = new L.WellFormedStrictness();
    s.enforceBalancing = false;
    s.verifyNativeProofs = false;
    s.verifyContractProofs = false;
    s.enforceLimits = true;
    s.verifySignatures = true;
    const seconds = BigInt(Math.floor(at.getTime() / 1000));
    const block = { secondsSinceEpoch: seconds, secondsSinceEpochErr: 30, parentBlockHash: '00'.repeat(32) };
    try {
      const [next, r] = this.state.apply(
        tx.bind().wellFormed(this.state, s, at),
        new L.TransactionContext(this.state, { ...block, lastBlockTime: seconds - 6n })
      );
      if (r.type !== 'success') return this.refuses(tx, r.error);
      this.state = next;
    } catch (e) {
      return this.refuses(tx, e);
    }
    for (const name of names) this.landed.add(name);
    for (const intent of tx.intents?.values() ?? [])
      for (const a of intent.actions) if (a instanceof L.ContractDeploy) this.deploys.push(String(a.address));
    return true;
  }
  private refuses(tx: Unproven, why: unknown): false {
    this.refused.push(`${kindOf(tx)}: ${String(why)}`);
    return false;
  }
  /** Everything taken in with no answer goes into a block now; what the chain refuses by then is dropped. */
  poolLands(): void {
    for (const { tx, names } of this.pool.splice(0)) this.apply(tx, names);
  }
  contract(address: string): L.ContractState | null {
    try {
      return this.state.index(address) ?? null;
    } catch {
      return null;
    }
  }
}

/* A call here is never proved, so it keeps the seat's secrets, each short of its last byte and then the next value's length
 * mark. Where the two are equal the wallet's own check stops the press, so the last byte drawn is one no mark can be. */
const NEVER_A_MARK = /[26ae]$/u;
const aFounder = async () => {
  for (;;) {
    const secret = newSecret();
    const identity = identityFromSecret(secret);
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(identity, label);
    const inTheCall = Object.values(keys.accounts).flatMap((seat) => [seat.signingSecret, seat.blinding]);
    if (inTheCall.length > 0 && inTheCall.every((s) => NEVER_A_MARK.test(s))) {
      return { secret, identity, label, keys, creation };
    }
  }
};

/** One company founded by one wallet, pressed as often as a test presses it. */
export async function aCompanyToFinish(minutesAheadOfThisDevice = 0) {
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { secret, identity, label, keys, creation } = await aFounder();
  const now = () => Date.now();
  const chain = new TestChain(() => now() + minutesAheadOfThisDevice * 60_000);
  /** What the network does with each transaction in turn; one past the list lands. */
  const network: Taken[] = [];
  const service = {
    records: 'as-it-should' as Serves,
    pays: 'as-it-should' as Serves | 'refuses',
    holds: null as { deploy: string; inserts: readonly string[] } | null
  };
  const person = { paysTheFee: false };
  /** Whether the page keeps the saved keys it is handed. */
  const page = { keeps: true };
  const did: Did[] = [];
  const pressed: unknown[] = [];
  /* Without this a failure says only that a press stopped, never what stopped it. */
  onTestFailed(() => {
    console.error(`each press: ${JSON.stringify(pressed)}\nthe ledger refused: ${JSON.stringify(chain.refused)}`);
  });
  let cutAt: { readonly at: Did; readonly nth: number } | null = null;
  let window = new AbortController();
  let onPause: () => void = () => chain.poolLands();
  const doing = (what: Did): void => {
    did.push(what);
    if (cutAt !== null && cutAt.at === what && did.filter((d) => d === what).length === cutAt.nth) window.abort();
  };

  const read = new Map<string, Unproven>();
  const byName = new Map<string, Unproven>();
  const readOnce = (raw: Uint8Array): Unproven => {
    const key = asB64(raw);
    const known = read.get(key);
    if (known !== undefined) return known;
    const tx = readable(raw);
    read.set(key, tx);
    for (const name of tx.identifiers()) byName.set(name, tx);
    return tx;
  };
  const submit = async (handed: Finished | { readonly originalTransaction: Finished }): Promise<void> => {
    const names = ('originalTransaction' in handed ? handed.originalTransaction : handed).identifiers();
    const tx = names.map((n) => byName.get(n)).find((t) => t !== undefined);
    if (tx === undefined) throw new Error('the wallet sent a transaction it never read');
    const taken = network.shift() ?? 'lands';
    if (taken === 'waits') chain.pool.push({ tx, names });
    const refused = taken === 'refused' || (taken !== 'waits' && !chain.apply(tx, names));
    doing(`sent ${kindOf(tx)}`);
    if (refused) throw await refusedAtTheDoor(1010, 'Custom error: 170');
    if (taken !== 'lands') throw new Error('the connection to the node dropped');
  };
  const ownWallet = (): OwnWalletDoors => ({
    ledger: async () => ({
      Transaction: {
        deserialize: (_s: 'signature', _p: 'proof', binding: 'pre-binding' | 'binding', raw: Uint8Array) =>
          binding === 'binding' ? finishedFrom(raw) : readOnce(raw)
      }
    }),
    signSegment: () => () => {
      throw new Error('a fee in DUST is signed by nothing here');
    },
    pace: { lookEveryMs: 5, noAnswerAfterMs: 60 },
    chain: {
      status: async (name) =>
        chain.landed.has(name) ? { found: true, status: 'SUCCESS', segments: [] } : { found: false },
      newestBlockTime: async () => chain.time()
    },
    facade: async () =>
      facadeOf({
        dust: {
          state: {
            subscribe: (w: { next: (s: unknown) => void }) => {
              w.next({ progress: { isConnected: true, isStrictlyComplete: () => true } });
              return { unsubscribe: () => undefined };
            }
          }
        },
        state: () => of({ activeProtocolVersion: DefaultForkSchedule.v9 }),
        adoptTransaction: (raw: Uint8Array) => finishedFrom(raw),
        estimateTransactionFee: async (tx: Finished) => dustSpentOn(tx),
        balanceFinalizedTransaction: async (tx: Finished) => ({
          originalTransaction: tx,
          balancingTransaction: theFeeFor(tx)
        }),
        signRecipe: async (r: never) => r,
        finalizeRecipe: async (r: never) => r,
        submitTransaction: submit,
        revert: async () => undefined
      })
  });

  const answered = (status: number, body: unknown): CalledOver => ({ of: 'answered', status, body });
  const recorded = (made: { deploy: string; inserts: readonly string[] }): CalledOver => {
    doing('recorded');
    if (service.records === 'unreached') return 'unreached';
    if (service.records === 'fails') return answered(500, { error: 'the service could not write it' });
    const first = service.holds === null;
    if (service.records === 'as-it-should') service.holds = made;
    return answered(first ? 201 : 200, { state: 'deploy-sent' });
  };
  /* As the fee route judges it: a creation is paid for only as it was recorded. */
  const fee = (asked: { kind: 'account-deploy' | 'creation-step' | 'account-call'; tx: string }): CalledOver => {
    doing(`fee ${asked.kind}`);
    if (service.pays === 'unreached') return 'unreached';
    if (service.pays === 'fails') return answered(500, {});
    if (service.pays === 'refuses')
      return answered(422, { nothingWasSent: true, error: 'it has paid its most for today.' });
    if (service.pays === 'lies') return answered(200, { tx: asked.tx });
    if (asked.kind !== 'account-call' && service.holds === null)
      return answered(409, { error: 'no creation of this company is recorded, so none is paid for.' });
    return answered(200, { tx: asB64(withItsFeeAdded(finishedFrom(bytesOf(asked.tx))).serialize()) });
  };

  const accountKeys = [...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS];
  const digests = (of_: readonly string[]) =>
    new Map(
      of_.map((c): [string, Uint8Array] => [c, new Uint8Array(Buffer.from(accountModule.expectedVk[c]!, 'hex'))])
    );
  const reach: FinishCompanyReach<L.ContractOperationVersionedVerifierKey, L.VerifierKeyInsert, L.MaintenanceUpdate> = {
    build: await theWalletsBuilder(),
    chain: {
      presence: async (account) => ({ held: chain.contract(account) !== null, blockTime: chain.time() }),
      account: async (account) => {
        const held = chain.contract(account);
        if (held === null) return null;
        return {
          state: held.serialize(),
          parameters: L.LedgerParameters.initialParameters().serialize(),
          owed: owedStepOf(held)
        };
      }
    },
    ownWallet,
    ledger: async () => L,
    construction: liveConstruction,
    built: () => ({ of: 'built', keys: { first: digests(FIRST_STEP_CIRCUITS), later: digests(LATER_STEP_CIRCUITS) } }),
    verifiers: () => new Map(accountKeys.map((c): [string, Uint8Array] => [c, keyFile(c)])),
    network: NET,
    labelIn: labelReader,
    pause: async (_ms, signal) => {
      if (signal.aborted) throw new Error('stopped');
      onPause();
      await new Promise((r) => setTimeout(r, 1));
    },
    now,
    timeToLive: async (tx) => newestTimeToLive({ ledger: L }, [bytesOf(tx)])
  };

  let handedIn: { sealed: SealedKeyring | null; version: number } = handedInFor(identity, ASKER, 'usr_a', keys);
  const key = toHex(keyringSealKeyFor(identity, { requester: ASKER, person: 'usr_a' }));
  const keysNow = () => openKeyring(handedIn.sealed!, key).keyring;

  /** One press of the page: the action run whole over the wallet's runner, cut where the test cuts it. */
  const press = async (o: { cutAt?: Did; nth?: number; account?: number | null } = {}) => {
    window = new AbortController();
    did.length = 0;
    cutAt = o.cutAt === undefined ? null : { at: o.cutAt, nth: o.nth ?? 1 };
    const asked: (readonly Words[])[] = [];
    const paths: string[] = [];
    const ended: ActEnded[] = [];
    const run = await runAction({
      definition: finishCompanyAction(reach),
      request: {
        schema: 'midnight-identity/disclosure-request/v1',
        kind: 'act',
        requester: ASKER,
        purpose: 'A test.',
        nonce: 'n1',
        expiresAt: now() + 25 * 60_000,
        hearsProgress: true,
        intent: { name: 'finish-company', fields: { company: label } },
        person: 'usr_a',
        keyring: handedIn
      },
      channel: anActingChannel({
        call: async (_at, method, path, body) => {
          paths.push(`${method} ${path.replace(creation.accountId, ':record')}`);
          const sent = JSON.parse(body ?? 'null');
          return path.endsWith('/creation') ? recorded(sent) : fee(sent);
        },
        keep: async (_at, sealed) => {
          if (!page.keeps) return 'refused';
          handedIn = { sealed, version: handedIn.version + 1 };
          doing('kept');
          return { of: 'kept', version: handedIn.version };
        },
        answer: endedInto(ended)
      }),
      held: {
        identity,
        secret,
        wallet: { drewTheLabel: (l) => l === label },
        ...(o.account === null ? {} : { account: o.account ?? 0 })
      },
      stop: window.signal,
      now,
      marks: marksInMemory(),
      confirm: async (lines) => {
        asked.push(lines);
        doing('asked the person');
        return person.paysTheFee;
      }
    });
    const { ended: how, step } = run.ended;
    pressed.push({ how, step, says: run.says, did: [...did], asked });
    return { ended: how, step, says: run.says, did: [...did], asked, paths };
  };
  const account = () => keysNow().creations?.[creation.accountId]?.deploy?.account ?? chain.deploys[0] ?? '';
  return {
    identity,
    label,
    accountId: creation.accountId,
    chain,
    network,
    service,
    person,
    page,
    reach,
    press,
    keysNow,
    account,
    kept: () => keysNow().creations?.[creation.accountId],
    /** The company started again from the page: its creation set aside in the saved keys, as the wallet writes it. */
    startedAgain: () => {
      const aside = tidiedWith(keysNow(), [{ record: creation.accountId, what: 'aside' }]);
      handedIn = { sealed: sealKeyring(aside, key).sealed, version: handedIn.version + 1 };
    },
    /** Moves the chain's time and this device's on together, until the test ends. */
    later: (minutes: number) => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 });
    },
    onEachPause: (f: () => void) => {
      onPause = f;
    }
  };
}

/** A company to finish, as a test holds it. */
export type CompanyToFinish = Awaited<ReturnType<typeof aCompanyToFinish>>;
