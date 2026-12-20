import { sha256 } from '@noble/hashes/sha2.js';
import { base64 } from '@scure/base';
import type { RelayLabel } from 'midnight-identity/profile/channel';
import { committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import {
  type AccountAddress,
  type CompanyLabel,
  readAccountAddress,
  readCompanyLabel
} from 'midnight-identity/profile/company-label';
import { buildCreationInsert, type CreationUpdate } from 'midnight-identity/profile/contract-keys';
import { type CreationLedger, creationShown } from 'midnight-identity/profile/creation-sign';

import { type SavedCreation, withCreation, withoutCreation } from '../../../../packages/web-shared/src/keyring-blob.js';
import { signerMaterialOf } from '../../../../packages/web-shared/src/private-state.js';
import { fromHex, toHex } from '../../../../src/core/crypto.js';
import {
  CREATION_STEPS,
  FIRST_STEP_CIRCUITS,
  LATER_STEP_CIRCUITS,
  PLUGIN_CIRCUITS
} from '../../../../src/midnight/deferral.js';
import { A_STEP_IS_BUILT_AGAIN_BELOW_MS } from '../../../../src/midnight/intent-lifetime.js';
import { sealPayKeyTo } from '../../../../src/midnight/on-chain-seal.js';
import type { ConstructionDeps } from '../chain/account-as-constructed.js';
import { startingStateRefusal } from '../chain/account-as-constructed.js';
import type { FoundingSealStanding } from '../chain/account-builder.js';
import type { AccountBuilding } from '../chain/account-builder-client.js';
import type { CreationChain } from '../chain/creation-chain.js';
import type { BuiltAccountKeys } from '../chain/this-builds-account-keys.js';
import { FOUNDING_SEAT } from '../keyring/founding-seat.js';
import { sealingKeyOfSeat } from '../keyring/own-copy-opener.js';
import { pinCompany, pinHeldFor } from './company-pin.js';
import type { CompanyChain } from './company-reach.js';
import { type ActionDefinition, type ActionStep, type ShownLine, type StepContext, StepRefused } from './definition.js';
import { type Found, foundingRead, refuse, why } from './finish-company-founding.js';
import { registryEntryOwed, registryWriteThrough, type SeatToEnter } from './registry-entry.js';

/** Finishing a company founded in this wallet, as one action in three steps (the account sent, then finished, then the
 * founding seat's seal), each step reading from the chain where it stands. */

/** What the action builds and reads with. Each part is this wallet's own; a test hands in its own. */
export interface FinishCompanyReach<K = object, I = object, U extends CreationUpdate = CreationUpdate> {
  readonly build: AccountBuilding;
  readonly chain: CreationChain;
  /** The person's own wallet, which pays a fee from their own DUST on their yes; absent, only our sponsorship can pay. */
  readonly ownWallet?: CompanyChain['ownWallet'];
  readonly ledger: () => Promise<CreationLedger<K, I, U>>;
  readonly construction: () => Promise<ConstructionDeps>;
  readonly built: () => BuiltAccountKeys;
  readonly verifiers: () => ReadonlyMap<string, Uint8Array> | null;
  readonly network: string;
  /** A reader of the label an account's state carries, made once the compiled account contract has loaded. */
  readonly labelIn: () => Promise<(serializedState: Uint8Array) => CompanyLabel | null>;
  /** Waits `ms`, or rejects when `signal` aborts. */
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly now: () => number;
  /** A built transaction's time to live, in milliseconds, or null when it cannot be read. */
  readonly timeToLive: (tx: string) => Promise<number | null>;
}

/** How often the chain is read again while a step waits for what it sent to land. */
export const LOOK_AGAIN_MS = 5_000;

/** How far this device's clock may be from the chain's before a refused step names it. */
export const CLOCK_OFF_MS = 5 * 60_000;

/** The chain's clock as this wallet read it, and whether the account is on the chain. */
interface Clock {
  readonly held: boolean;
  readonly skew: number;
  now(): number;
}

const ZERO = '00'.repeat(32);
const b64 = (bytes: Uint8Array): string => base64.encode(bytes);

export function finishCompanyAction<K, I, U extends CreationUpdate>(
  reach: FinishCompanyReach<K, I, U>
): ActionDefinition {
  const definition: ActionDefinition = {
    headline: 'act.finish-company.headline',
    shown: async (intent): Promise<readonly ShownLine[]> => [
      {
        key: 'act.finish-company.shown.company',
        values: { label: String(intent.fields['company'] ?? '') },
        from: 'page'
      },
      { key: 'act.finish-company.shown.company-check', from: 'action' },
      { key: 'act.finish-company.shown.what', from: 'action' },
      { key: 'act.finish-company.shown.transactions', from: 'action' },
      { key: 'act.finish-company.shown.nothing-else', from: 'action' }
    ],
    checks: [
      { key: 'act.finish-company.check.drawn' },
      { key: 'act.finish-company.check.seat' },
      { key: 'act.finish-company.check.state' },
      { key: 'act.finish-company.check.deploy' },
      { key: 'act.finish-company.check.chain' }
    ],
    check: async (intent, held) => {
      const label = readCompanyLabel(intent.fields['company']);
      if (label === null) return why('not-a-label');
      if (held.wallet === undefined) return why('no-record');
      /* The pin is in the saved keys, which only the steps open: they refuse a pin that is not this wallet's creation. */
      if (!held.wallet.drewTheLabel(label)) return why('not-drawn-here');
      return null;
    },
    steps: (intent) => stepsOf(reach, intent.fields['company'] ?? '')
  };
  return Object.freeze(definition);
}

function stepsOf<K, I, U extends CreationUpdate>(
  reach: FinishCompanyReach<K, I, U>,
  asked: string
): readonly ActionStep[] {
  let found: Found | null = null;

  /* What every step stands on, worked out once per run from the saved keys and this wallet's words. */
  const prepared = async (ctx: StepContext): Promise<Found> => {
    found ??= await foundingRead(ctx, asked);
    return found;
  };

  const keep = async (ctx: StepContext, f: Found, next: SavedCreation): Promise<void> => {
    await ctx.keyring!.keep((k) => withCreation(k, next));
    f.creation = next;
  };

  const verifiersFor = (circuits: readonly string[]): (readonly [string, string])[] => {
    const all = reach.verifiers() ?? refuse('not-built-with-keys');
    return circuits.map((c) => [c, b64(all.get(c) ?? refuse('not-built-with-keys'))] as const);
  };

  /* The chain's clock from this wallet's own indexer, carried forward by this device's clock: every time to live is
   * judged by it, never by a device clock that may be wrong; the skew is kept to name it if a step is refused. */
  const chainClock = async (account: string): Promise<Clock> => {
    const readAt = reach.now();
    const seen = await reach.chain.presence(account);
    const skew = seen.blockTime - readAt;
    return { held: seen.held, skew, now: () => reach.now() + skew };
  };

  /* Carried again, the same account in fresh transactions, kept before either is handed over. */
  const carriedAgain = async (ctx: StepContext, f: Found, clock: Clock): Promise<SavedCreation> => {
    const c = f.creation;
    const again = await reach.build({
      ask: 'creation-again',
      network: reach.network,
      deploy: c.deploy!.tx,
      inserts: c.signed!.map((s) => s.tx),
      now: clock.now()
    });
    if (again.account.toLowerCase() !== c.deploy!.account) refuse('carried-elsewhere');
    const at = reach.now();
    const next: SavedCreation = {
      ...c,
      deploy: { ...c.deploy!, tx: again.deploy, builtAt: at },
      signed: c.signed!.map((s, i) => ({ ...s, tx: again.inserts[i] ?? refuse('carried-elsewhere'), builtAt: at }))
    };
    await keep(ctx, f, next);
    return next;
  };

  /* The life a transaction has left by the chain's clock; one whose time to live cannot be read has none. */
  const lifeLeft = async (tx: string, clock: Clock): Promise<number> => {
    const ttl = await reach.timeToLive(tx);
    return ttl === null ? Number.NEGATIVE_INFINITY : ttl - clock.now();
  };

  /* The transactions still to land (every one, or the later step owed), carried again and kept first when the life they
   * have left by the chain's clock is under what the service needs to send them, so a late relay never sends one too old. */
  const sendable = async (
    ctx: StepContext,
    f: Found,
    clock: Clock,
    owed: number | null
  ): Promise<{ c: SavedCreation; carried: boolean }> => {
    const c = f.creation;
    const still = owed === null ? [c.deploy!.tx, ...c.signed!.map((s) => s.tx)] : [c.signed![owed - 1]!.tx];
    const left = Math.min(...(await Promise.all(still.map((tx) => lifeLeft(tx, clock)))));
    if (left >= A_STEP_IS_BUILT_AGAIN_BELOW_MS) return { c, carried: false };
    return { c: await carriedAgain(ctx, f, clock), carried: true };
  };

  const waitAWhile = (ctx: StepContext): Promise<void> => reach.pause(LOOK_AGAIN_MS, ctx.signal);

  /* A relay the page did not take stops the action; when this device's clock is far from the chain's, the window names
   * the clock, the first thing to set right before pressing again. */
  const relay = async (ctx: StepContext, tx: string, label: RelayLabel, clock?: Clock): Promise<void> => {
    try {
      await ctx.relay(tx, label);
    } catch (e) {
      if (clock !== undefined && Math.abs(clock.skew) > CLOCK_OFF_MS) {
        throw new StepRefused(
          why(clock.skew > 0 ? 'clock-behind' : 'clock-ahead', { minutes: Math.round(Math.abs(clock.skew) / 60_000) })
        );
      }
      throw e;
    }
  };

  /* Each later step of the account's creation, signed with the company's committee key at once, its counter fixed by
   * its place, and built here as its own transaction. */
  const laterStepsSigned = async (
    ctx: StepContext,
    f: Found,
    account: AccountAddress,
    insert: readonly { circuit: string; key: string }[],
    clock: Clock
  ): Promise<{ tx: string; signature: { tag: string; value: string } }[]> => {
    const L = await reach.ledger();
    const signing = committeeSigningKeyFor(ctx.held.identity, f.label);
    const signed: { tx: string; signature: { tag: string; value: string } }[] = [];
    for (let step = 1; step < CREATION_STEPS.length; step++) {
      const circuits: readonly string[] = CREATION_STEPS[step]!;
      const keys = insert.filter((k) => circuits.includes(k.circuit));
      const update = buildCreationInsert(L, {
        address: account,
        step,
        onChain: CREATION_STEPS.slice(0, step).flat(),
        keys: new Map(keys.map((k) => [k.circuit, base64.decode(k.key)] as [string, Uint8Array])),
        steps: CREATION_STEPS
      });
      const sig = L.signData(signing, update.update.dataToSign);
      const signature = { tag: String(sig.tag), value: String(sig.value) };
      const finished = await reach.build({
        ask: 'finished-creation',
        network: reach.network,
        account,
        step,
        signature,
        verifiers: keys.map((k) => [k.circuit, k.key] as const),
        now: clock.now()
      });
      signed.push({ tx: finished.tx, signature });
    }
    return signed;
  };

  /* The account's deploy and its later steps, signed with the company's committee key, built here and kept. */
  const creationBuilt = async (
    ctx: StepContext,
    f: Found,
    from: SavedCreation,
    clock: Clock
  ): Promise<SavedCreation> => {
    const built = reach.built();
    if (built.of !== 'built') return refuse('not-built-with-keys');
    const { keys } = built;
    const insert = verifiersFor(LATER_STEP_CIRCUITS).map(([circuit, key]) => ({ circuit, key }));
    const deploy = await reach.build({
      ask: 'account-deploy',
      network: reach.network,
      foundingLeaf: f.seat.leaf,
      label: f.label,
      ...f.start,
      foundingKey: f.seat.walletKey,
      verifiers: verifiersFor([...FIRST_STEP_CIRCUITS, ...LATER_STEP_CIRCUITS, ...PLUGIN_CIRCUITS]),
      now: clock.now()
    });
    const notAsMade = await startingStateRefusal(await reach.construction(), {
      deploy: deploy.tx,
      label: f.label,
      ...f.start,
      foundingKey: f.seat.walletKey,
      insert,
      build: keys,
      digest: sha256
    });
    if (notAsMade !== null) refuse('deploy-not-as-made');
    const shown = creationShown(
      await reach.ledger(),
      ctx.held.identity,
      {
        company: f.label,
        account: readAccountAddress(deploy.account) ?? refuse('deploy-not-as-made'),
        deploy: deploy.tx,
        insert
      },
      keys,
      sha256,
      await reach.labelIn()
    );
    const signed = await laterStepsSigned(ctx, f, shown.account, insert, clock);
    const at = reach.now();
    const c: SavedCreation = {
      ...from,
      deploy: { account: shown.account, tx: deploy.tx, insert, builtAt: at },
      signed: signed.map((one) => ({ ...one, builtAt: at })),
      recorded: false
    };
    await keep(ctx, f, c);
    return c;
  };

  /* ---------------------------------------------------------------- 1. the account sent */
  const send: ActionStep = {
    title: { key: 'act.finish-company.step.send' },
    run: async (ctx) => {
      const f = await prepared(ctx);
      let c = f.creation;
      const clock = await chainClock(c.deploy?.account ?? ZERO);
      if (c.deploy !== null && c.signed !== null && clock.held) return;
      if (c.deploy === null || c.signed === null) {
        c = await creationBuilt(ctx, f, c, clock);
      }
      if ((await pinCompany(ctx, f.label, c.deploy!.account, 'created')).of !== 'pinned')
        refuse('pinned-without-deploy');
      if (!c.recorded) {
        const ready = await sendable(ctx, f, clock, null);
        await relay(
          ctx,
          ready.c.deploy!.tx,
          { what: ready.carried ? 'creation-again' : 'creation', also: ready.c.signed!.map((s) => s.tx) },
          clock
        );
        await keep(ctx, f, { ...ready.c, recorded: true });
      }
    }
  };

  /*
   * The founding seat's entry in the private registry, owed once the account is finished and pinned to it: written by
   * the run after the action's steps, through the one fee path, and never holding up or changing how the action ends.
   */
  const entryOwed = (ctx: StepContext, f: Found, account: string): void => {
    const kept = ctx.keyring?.open().read().accounts[f.creation.accountId];
    if (kept === undefined) return;
    const seat: SeatToEnter = {
      accountId: f.creation.accountId,
      label: f.label,
      account,
      n: kept.seat ?? FOUNDING_SEAT,
      scope: f.seat.scope,
      leaf: f.seat.leaf,
      ...(kept.registry === undefined ? {} : { mark: kept.registry })
    };
    const address = readAccountAddress(account);
    const held = address === null ? null : pinHeldFor(ctx, f.label, address);
    if (held === null || !registryEntryOwed(seat, { pinned: held.account, page: account }, [f.seat.leaf])) return;
    ctx.registryEntryOwed?.(async (c) => {
      await registryWriteThrough(
        c,
        {
          accountId: f.creation.accountId,
          network: reach.network,
          build: reach.build,
          now: reach.now,
          ...(reach.ownWallet === undefined ? {} : { ownWallet: reach.ownWallet }),
          read: async (registry) => {
            const at = await reach.chain.account(registry);
            return at === null ? null : { registryState: b64(at.state), parameters: b64(at.parameters) };
          }
        },
        seat
      );
    });
  };

  /* ---------------------------------------------------------------- 2. the account finished */
  const finish: ActionStep = {
    title: { key: 'act.finish-company.step.finish' },
    run: async (ctx) => {
      const f = await prepared(ctx);
      const account = f.creation.deploy?.account ?? refuse('not-sent');
      for (;;) {
        const clock = await chainClock(account);
        if (clock.held) break;
        const ready = await sendable(ctx, f, clock, null);
        if (ready.carried)
          await relay(
            ctx,
            ready.c.deploy!.tx,
            { what: 'creation-again', also: ready.c.signed!.map((s) => s.tx) },
            clock
          );
        await waitAWhile(ctx);
      }
      let sent: number | null = null;
      for (;;) {
        const seen = await reach.chain.account(account);
        if (seen !== null && seen.owed === null) {
          entryOwed(ctx, f, account);
          return;
        }
        const owed = seen?.owed ?? 1;
        const clock = await chainClock(account);
        const ready = await sendable(ctx, f, clock, owed);
        if (ready.carried) sent = null;
        if (sent !== owed) {
          await relay(ctx, ready.c.signed![owed - 1]!.tx, { what: 'creation-finish' }, clock);
          sent = owed;
        }
        await waitAWhile(ctx);
      }
    }
  };

  /** Where the founding seal stands, read by this wallet's own builder from the account the chain holds. */
  const standing = async (f: Found) => {
    const account = readAccountAddress(f.creation.deploy?.account ?? refuse('not-sent')) ?? refuse('not-sent');
    const seen = (await reach.chain.account(account)) ?? refuse('not-on-the-chain');
    const chain = { accountState: b64(seen.state), parameters: b64(seen.parameters) };
    const read = await reach.build({
      ask: 'founding-seal-standing',
      accountState: chain.accountState,
      key: f.payRecordKey,
      leaf: f.seat.leaf
    });
    if (read.standing.committed !== null && !read.standing.isThisKey) refuse('other-pay-record-key');
    return { account, chain, standing: read.standing };
  };
  const until = async (ctx: StepContext, f: Found, done: (s: FoundingSealStanding) => boolean): Promise<void> => {
    for (;;) {
      if (done((await standing(f)).standing)) return;
      await waitAWhile(ctx);
    }
  };
  /* The founding seat publishes its sealing key and seals the founding pay key to itself, in one call the service relays. */
  const seal: ActionStep = {
    title: { key: 'act.finish-company.step.seal' },
    run: async (ctx) => {
      const f = await prepared(ctx);
      const at = await standing(f);
      if (!at.standing.sealed) {
        const sealingKey = sealingKeyOfSeat(ctx.held.identity, f.label, FOUNDING_SEAT);
        const wrap = sealPayKeyTo({
          account: at.account,
          seat: f.seat.leaf,
          key: f.payRecordKey,
          sealingKey: fromHex(sealingKey)
        });
        const built = await reach.build({
          ask: 'seal-to-seat',
          network: reach.network,
          account: at.account,
          material: signerMaterialOf(f.seat),
          chain: at.chain,
          ...(at.standing.published ? {} : { sealingKey }),
          ...(at.standing.wrapped
            ? {}
            : { wrap: { recipient: f.seat.leaf, sealed: toHex(wrap), payKey: f.payRecordKey } })
        });
        await relay(ctx, built.tx, { what: 'pay-key-seal' });
        await until(ctx, f, (s) => s.sealed);
      }
      await ctx.keyring!.keep((k) => withoutCreation(k, f.creation.accountId));
    }
  };

  return [send, finish, seal];
}
