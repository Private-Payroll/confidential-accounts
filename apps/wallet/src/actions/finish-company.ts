import { sha256 } from '@noble/hashes/sha2.js';
import { base64 } from '@scure/base';
import type { RelayLabel } from 'midnight-identity/profile/channel';
import { committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import { type CompanyLabel, readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { buildCreationInsert, type CreationUpdate } from 'midnight-identity/profile/contract-keys';
import { type CreationLedger, creationShown } from 'midnight-identity/profile/creation-sign';

import type {
  GovernedCallOrder,
  OpenedRound,
  SignerMaterial
} from '../../../../packages/web-shared/src/governed-call-builder.js';
import { withCompanyKey } from '../../../../packages/web-shared/src/governed-call-on-device.js';
import { type SavedCreation, withCreation, withoutCreation } from '../../../../packages/web-shared/src/keyring-blob.js';
import { signerMaterialOf } from '../../../../packages/web-shared/src/private-state.js';
import { NO_ASSET } from '../../../../src/core/assets.js';
import { type Hex, signingPublicKeyOf, toHex } from '../../../../src/core/crypto.js';
import {
  isProposalFilingFor,
  newProposalId,
  PAY_KEY,
  PAY_KEY_SUMMARY,
  PROPOSAL_ID,
  raiseByOf,
  sealGovernanceProposal,
  type SignedProposalFiling,
  signProposalFiling
} from '../../../../src/core/proposal-filing.js';
import { CREATION_STEPS } from '../../../../src/midnight/deferral.js';
import { A_STEP_IS_BUILT_AGAIN_BELOW_MS } from '../../../../src/midnight/intent-lifetime.js';
import type { ConstructionDeps } from '../chain/account-as-constructed.js';
import { startingStateRefusal } from '../chain/account-as-constructed.js';
import type { PayKeyStandingAnswered } from '../chain/account-builder.js';
import type { AccountBuilding } from '../chain/account-builder-client.js';
import type { CreationChain } from '../chain/creation-chain.js';
import type { BuiltAccountKeys } from '../chain/this-builds-account-keys.js';
import { FOUNDING_SEAT } from '../keyring/founding-seat.js';
import { pinCompany, pinHeldFor } from './company-pin.js';
import type { CompanyChain } from './company-reach.js';
import { type ActionDefinition, type ActionStep, type ShownLine, type StepContext, StepRefused } from './definition.js';
import { type Found, foundingRead, refuse, why } from './finish-company-founding.js';
import { registryEntryOwed, registryWriteThrough, type SeatToEnter } from './registry-entry.js';

/** Finishing a company founded in this wallet, as one action in five steps (the account sent, then finished, then its
 * pay-record key proposed, approved and sealed), each step reading from the chain where it stands. */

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
  readonly labelIn: (serializedState: Uint8Array) => CompanyLabel | null;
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
const randomHex32 = (): string => toHex(crypto.getRandomValues(new Uint8Array(32)));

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
      insert: c.signed!.tx,
      now: clock.now()
    });
    if (again.account.toLowerCase() !== c.deploy!.account) refuse('carried-elsewhere');
    const at = reach.now();
    const next: SavedCreation = {
      ...c,
      deploy: { ...c.deploy!, tx: again.deploy, builtAt: at },
      signed: { ...c.signed!, tx: again.insert, builtAt: at }
    };
    await keep(ctx, f, next);
    return next;
  };

  /* The life a transaction has left by the chain's clock; one whose time to live cannot be read has none. */
  const lifeLeft = async (tx: string, clock: Clock): Promise<number> => {
    const ttl = await reach.timeToLive(tx);
    return ttl === null ? Number.NEGATIVE_INFINITY : ttl - clock.now();
  };

  /* The transactions still to land, carried again and kept first when the life they have left by the chain's clock is
   * under what the service needs to send them, so a late relay never leaves a deploy too old to send. */
  const sendable = async (
    ctx: StepContext,
    f: Found,
    clock: Clock,
    which: 'both' | 'second'
  ): Promise<{ c: SavedCreation; carried: boolean }> => {
    const c = f.creation;
    const left =
      which === 'both'
        ? Math.min(await lifeLeft(c.deploy!.tx, clock), await lifeLeft(c.signed!.tx, clock))
        : await lifeLeft(c.signed!.tx, clock);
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

  /* The account's deploy and its second step, signed with the company's committee key, built here and kept. */
  const creationBuilt = async (
    ctx: StepContext,
    f: Found,
    from: SavedCreation,
    clock: Clock
  ): Promise<SavedCreation> => {
    let c = from;
    const built = reach.built();
    if (built.of !== 'built') return refuse('not-built-with-keys');
    const { keys } = built;
    const second = verifiersFor(CREATION_STEPS.second);
    const deploy = await reach.build({
      ask: 'account-deploy',
      network: reach.network,
      foundingLeaf: f.seat.leaf,
      label: f.label,
      foundingKey: f.seat.walletKey,
      verifiers: verifiersFor([...CREATION_STEPS.first, ...CREATION_STEPS.second]),
      now: clock.now()
    });
    const insert = second.map(([circuit, key]) => ({ circuit, key }));
    const notAsMade = await startingStateRefusal(await reach.construction(), {
      deploy: deploy.tx,
      label: f.label,
      foundingKey: f.seat.walletKey,
      insert,
      build: keys,
      digest: sha256
    });
    if (notAsMade !== null) refuse('deploy-not-as-made');
    const L = await reach.ledger();
    const shown = creationShown(
      L,
      ctx.held.identity,
      {
        company: f.label,
        account: readAccountAddress(deploy.account) ?? refuse('deploy-not-as-made'),
        deploy: deploy.tx,
        insert
      },
      keys,
      sha256,
      reach.labelIn
    );
    const update = buildCreationInsert(L, {
      address: shown.account,
      counter: 0n,
      onChain: shown.deployed,
      keys: new Map(insert.map((k) => [k.circuit, base64.decode(k.key)] as [string, Uint8Array])),
      steps: { first: shown.deployed, second: shown.inserted }
    });
    const signed = L.signData(committeeSigningKeyFor(ctx.held.identity, f.label), update.update.dataToSign);
    const signature = { tag: String(signed.tag), value: String(signed.value) };
    const finished = await reach.build({
      ask: 'finished-creation',
      network: reach.network,
      account: shown.account,
      signature,
      verifiers: second,
      now: clock.now()
    });
    const at = reach.now();
    c = {
      ...c,
      deploy: { account: shown.account, tx: deploy.tx, insert, builtAt: at },
      signed: { tx: finished.tx, signature, builtAt: at },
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
        const ready = await sendable(ctx, f, clock, 'both');
        await relay(
          ctx,
          ready.c.deploy!.tx,
          { what: ready.carried ? 'creation-again' : 'creation', also: ready.c.signed!.tx },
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
        const ready = await sendable(ctx, f, clock, 'both');
        if (ready.carried)
          await relay(ctx, ready.c.deploy!.tx, { what: 'creation-again', also: ready.c.signed!.tx }, clock);
        await waitAWhile(ctx);
      }
      let sent = false;
      for (;;) {
        const seen = await reach.chain.account(account);
        if (seen !== null && seen.finished) {
          entryOwed(ctx, f, account);
          return;
        }
        const clock = await chainClock(account);
        const ready = await sendable(ctx, f, clock, 'second');
        if (ready.carried) sent = false;
        if (!sent) {
          await relay(ctx, ready.c.signed!.tx, { what: 'creation-finish' }, clock);
          sent = true;
        }
        await waitAWhile(ctx);
      }
    }
  };

  /* ---------------------------------------------------------------- 3-5. the pay-record key */
  const standing = async (f: Found) => {
    const account = f.creation.deploy?.account ?? refuse('not-sent');
    const seen = (await reach.chain.account(account)) ?? refuse('not-on-the-chain');
    const chain = { accountState: b64(seen.state), parameters: b64(seen.parameters) };
    const read = await reach.build({
      ask: 'pay-key-standing',
      account,
      accountState: chain.accountState,
      key: f.payRecordKey,
      signingSecret: f.seat.signingSecret,
      wrappingPublicKey: f.seat.wrappingPublicKey
    });
    if (read.standing.committed !== null && !read.standing.isThisKey) refuse('other-pay-record-key');
    return { account, chain, standing: read.standing };
  };
  const until = async (ctx: StepContext, f: Found, done: (s: PayKeyStandingAnswered) => boolean): Promise<void> => {
    for (;;) {
      if (done((await standing(f)).standing)) return;
      await waitAWhile(ctx);
    }
  };
  const call = async (
    f: Found,
    at: Awaited<ReturnType<typeof standing>>,
    order: GovernedCallOrder,
    writtenAt?: string
  ): Promise<string> => {
    const r = at.standing.round;
    const payKey = { kind: 'pay-key', commitment: r.commitment } as const;
    const opened: OpenedRound = {
      chainId: r.proposal,
      digest: r.payload,
      vault: at.standing.noVault,
      salt: r.salt,
      summary: PAY_KEY_SUMMARY,
      governance: payKey,
      half: { assetId: NO_ASSET, changeAmount: '0', changeBatchDigest: ZERO },
      ...(writtenAt === undefined ? {} : { raiseBy: raiseByOf(writtenAt) })
    } as OpenedRound;
    const material: SignerMaterial = signerMaterialOf(f.seat);
    const built = await reach.build({
      ask: 'governed-call',
      network: reach.network,
      account: at.account,
      order,
      material,
      chain: at.chain,
      opened
    });
    return built.tx;
  };
  const payKeyOf = (r: PayKeyStandingAnswered['round']) => ({ kind: 'pay-key', commitment: r.commitment }) as const;

  /* The proposal's record, sealed under the company's founding key and signed by the founding seat, handed to the service
   * with `tx`, its raise, when there is one: the service keeps the record before it sends the raise, or sends nothing. */
  const writtenDown = async (
    ctx: StepContext,
    f: Found,
    at: Awaited<ReturnType<typeof standing>>,
    tx?: string,
    writtenAt = new Date(reach.now()).toISOString(),
    earlier?: SignedProposalFiling
  ): Promise<SignedProposalFiling | undefined> => {
    const r = at.standing.round;
    const filing =
      earlier ??
      signProposalFiling(
        f.creation.accountId,
        {
          id: newProposalId(),
          digest: r.payload as Hex,
          chainId: r.proposal as Hex,
          keyEpoch: 0,
          createdAt: writtenAt,
          sealed: sealGovernanceProposal(
            withCompanyKey(
              {
                accountId: f.creation.accountId,
                kind: PAY_KEY,
                summary: PAY_KEY_SUMMARY,
                noVault: at.standing.noVault as Hex,
                body: { commitment: r.commitment as Hex },
                change: { asset: NO_ASSET, amount: 0n, batchDigest: ZERO as Hex, salt: r.salt as Hex },
                proposedBy: f.signerId
              },
              f.companyKey
            )
          )
        },
        f.seat.signingSecret
      );
    const answer = await ctx.creation.payKeyProposal(f.creation.accountId, {
      proposal: filing,
      proposalSalt: r.salt,
      ...(tx === undefined ? {} : { tx })
    });
    const told: object = typeof answer.body === 'object' && answer.body !== null ? answer.body : {};
    const proposal = 'proposal' in told ? told.proposal : undefined;
    const id = typeof proposal === 'object' && proposal !== null && 'id' in proposal ? proposal.id : undefined;
    if (answer.status >= 200 && answer.status < 300 && typeof id === 'string' && PROPOSAL_ID.test(id)) return undefined;
    const nothingWasSent = 'nothingWasSent' in told && told.nothingWasSent === true;
    /* A record of this proposal written down earlier, whose deadline a raise must carry: believed only as this seat's own
     * signed record of this very proposal, and the raise then built again from it, once. */
    if (
      tx !== undefined &&
      earlier === undefined &&
      answer.status === 409 &&
      nothingWasSent &&
      'code' in told &&
      told.code === 'raise-under-its-record'
    ) {
      const rec = 'record' in told ? told.record : undefined;
      if (
        isProposalFilingFor(f.creation.accountId, rec) &&
        rec.filedBy.publicKey.toLowerCase() === signingPublicKeyOf(f.seat.signingSecret).toLowerCase() &&
        rec.chainId.toLowerCase() === r.proposal.toLowerCase() &&
        rec.digest.toLowerCase() === r.payload.toLowerCase()
      ) {
        return rec;
      }
    }
    const says =
      'error' in told && typeof told.error === 'string' ? told.error : `the service answered ${answer.status}.`;
    /* A raise the service may have sent stops the action without words of nothing sent; pressing again reads the chain. */
    if (tx !== undefined && !nothingWasSent) throw new Error(says);
    throw new StepRefused(why('not-written-down', { says }));
  };

  const propose: ActionStep = {
    title: { key: 'act.finish-company.step.propose' },
    run: async (ctx) => {
      const f = await prepared(ctx);
      const at = await standing(f);
      if (at.standing.committed !== null) return;
      const r = at.standing.round;
      if (r.open) {
        /*
         * Already on the chain: its record serves the records alone, so a record the service does not take is said in
         * this wallet's window and the approval and the seal still run, as they did before records were written down.
         */
        try {
          await writtenDown(ctx, f, at);
        } catch (e) {
          if (!(e instanceof StepRefused)) throw e;
          ctx.show({
            key: 'act.finish-company.over.not-written-down',
            values: { says: String(e.words.values?.['says'] ?? '') }
          });
        }
        return;
      }
      /*
       * The raise carries the deadline of the record written down with it, so both name one time. A record of it the
       * service already holds, from an earlier press, is the one record: the raise is built again with its deadline.
       */
      const order = {
        circuit: 'propose',
        payKey: payKeyOf(r),
        half: {
          assetId: NO_ASSET,
          assetBlinding: randomHex32(),
          proposalSalt: r.salt,
          changeAmount: '0',
          changeBatchDigest: ZERO
        },
        proposal: r.proposal
      } as GovernedCallOrder;
      const writtenAt = new Date(reach.now()).toISOString();
      const earlier = await writtenDown(ctx, f, at, await call(f, at, order, writtenAt), writtenAt);
      if (earlier !== undefined) {
        await writtenDown(ctx, f, at, await call(f, at, order, earlier.createdAt), earlier.createdAt, earlier);
      }
      await until(ctx, f, (s) => s.round.open || s.committed !== null);
    }
  };

  const approve: ActionStep = {
    title: { key: 'act.finish-company.step.approve' },
    run: async (ctx) => {
      const f = await prepared(ctx);
      const at = await standing(f);
      const r = at.standing.round;
      if (at.standing.committed !== null || BigInt(r.approvals) >= BigInt(r.needed)) return;
      /* This seat's approval is already counted, read from the chain: nothing is approved again, and the others approve. */
      if (r.approvedHere) refuse('counted-waiting');
      await relay(
        ctx,
        await call(f, at, {
          circuit: 'approve',
          proposal: r.proposal,
          of: { governance: payKeyOf(r), proposalSalt: r.salt }
        } as GovernedCallOrder),
        { what: 'pay-key-approve' }
      );
      /* This seat's own approval on the chain, never a count another signer's approval can also raise. */
      await until(ctx, f, (s) => s.round.approvedHere || s.committed !== null);
    }
  };

  const seal: ActionStep = {
    title: { key: 'act.finish-company.step.seal' },
    run: async (ctx) => {
      const f = await prepared(ctx);
      const at = await standing(f);
      /* Committed by another signer's wallet: this seat's copy is not sealed here, and the creation is finished. */
      if (!at.standing.sealedMine && at.standing.committed === null) {
        const r = at.standing.round;
        await relay(
          ctx,
          await call(f, at, {
            circuit: 'sealPayKey',
            wrap: at.standing.wrap,
            commitment: r.commitment,
            proposal: r.proposal,
            proposalSalt: r.salt
          } as GovernedCallOrder),
          { what: 'pay-key-seal' }
        );
        await until(ctx, f, (s) => s.sealedMine);
      }
      /* Finished: what was kept of the creation is no longer needed, and dropping it is the end of the action. */
      await ctx.keyring!.keep((k) => withoutCreation(k, f.creation.accountId));
    }
  };

  return [send, finish, propose, approve, seal];
}
