/**
 * A signer invited by address takes their seat from their own wallet: opens the offer, finds a free seat, proves
 * `seatInvited` with the address's coin key and asks to be admitted. That key and the seat's secrets never leave it.
 */
import { ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { x25519 } from '@noble/curves/ed25519.js';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import {
  type AccountAddress,
  type CompanyLabel,
  readAccountAddress,
  readCompanyLabel
} from 'midnight-identity/profile/company-label';
import { companyFingerprint } from 'midnight-identity/profile/fingerprint';
import type { AccountRoleEntry } from 'midnight-identity/profile/records-key';
import { fromHex, type Hex, HEX64, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import {
  acceptanceProofOf,
  invitationIdOf,
  offerExpiredRefusal,
  openOffer,
  thresholdTheInvitationSets
} from 'vaults-core/core/invitation.js';
import { sealToInbox } from 'vaults-core/core/sealed-records.js';
import { proveSeatKeys } from 'vaults-core/core/seat-invite-proof.js';
import { rightsRecordFor } from 'vaults-core/core/seat-rights.js';
import type { PendingSignerPayload } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { handedOver, RECORDED_ALREADY } from 'vaults-web-shared/hand-over.js';
import {
  type Keyring,
  type PendingSeat,
  withNewSeat,
  withPendingSeat,
  withSeatSetAside
} from 'vaults-web-shared/keyring-blob.js';
import { signerMaterialOf } from 'vaults-web-shared/private-state.js';

import { watchFor } from '../keyring/nothing-secret-crosses.js';
import { sealingKeyOfSeat } from '../keyring/own-copy-opener.js';
import { seatAt } from '../keyring/seat-at.js';
import { heldAt } from './claim-by-address.js';
import { pinnedFor } from './company-pin.js';
import { type ActionDefinition, type ActionStep, type StepContext, StepRefused, type Words } from './definition.js';
import { handOverMarked, handOverOfAStep } from './hand-over-in-the-wallet.js';
import { seated } from './holders-moved-here.js';
import { admissionEnded } from './seat-invited-pinned.js';
import { fieldOf, isSealed, refuse, type SeatInvitedReach, why } from './seat-invited-reach.js';
import {
  isByAddress,
  leafOfKept,
  leafTheChainLeft,
  MOST_SEATS,
  namedByTheCompany,
  type Opened,
  type Seat,
  type Tried
} from './seat-invited-seat-found.js';

/** The coin secret key a held address proves with, watched so it never leaves this wallet; the keys are cleared after. */
const coinSecretKeyOf = (seed: Parameters<typeof ZswapSecretKeys.fromSeed>[0]): Hex => {
  const keys = ZswapSecretKeys.fromSeed(seed);
  const raw = keys.coinSecretKey.yesIKnowTheSecurityImplicationsOfThis_serialize();
  const coinSecretKey = toHex(raw.slice(raw.length - 32)) as Hex;
  watchFor(coinSecretKey);
  raw.fill(0);
  try {
    keys.clear();
  } catch {
    /* the keys are dropped either way */
  }
  return coinSecretKey;
};

/** A kept seat as this action holds one, or null for one kept with too little to take it up again. */
const seatKept = (p: PendingSeat, scheme: Parameters<typeof leafOfKept>[1]): Seat | null => {
  if (typeof p.seat !== 'number' || p.opening === undefined) return null;
  return {
    n: p.seat,
    signingSecret: p.signingSecret,
    wrappingSecret: p.wrappingSecret,
    blinding: p.blinding,
    scope: p.scope,
    ...(p.rights === undefined ? {} : { rights: p.rights }),
    opening: p.opening,
    leaf: leafOfKept(p, scheme) as Hex
  };
};

/** Whether the chain's read of the roles came back as a refusal rather than the entries asked for. */
const refusedIn = (read: readonly AccountRoleEntry[] | Words): read is Words => !Array.isArray(read);

/**
 * The action. Each step works out from the chain, the invitation and the saved keys what is already done, so repeating
 * a step neither takes a second seat nor asks twice to be admitted.
 */
export function seatInvitedAction(reach: SeatInvitedReach): ActionDefinition {
  /*
   * The first of this wallet's seat numbers that no other saved seat uses and that the company's directory does not
   * name, retired seats included.
   */
  const freeSeatOf = async <T extends Tried>(
    ctx: StepContext,
    o: Opened,
    mine: readonly T[],
    keptByAnother: ReadonlySet<string>
  ): Promise<T | undefined> => {
    const named = await namedByTheCompany(ctx, o, mine);
    return mine.find(
      (d) =>
        !keptByAnother.has(signingPublicKeyOf(d.signingSecret).toLowerCase()) &&
        !named.has(d.leaf) &&
        !named.has(d.leafAtAll) &&
        !named.has(signingPublicKeyOf(d.signingSecret).toLowerCase())
    );
  };

  /** Whether the account holds a retirement mark for `leaf`, which only a carried removal of that seat writes. */
  const removalCarriedOf = async (ctx: StepContext, leaf: string): Promise<boolean> => {
    const account = readAccountAddress(ctx.intent.fields['account'])!;
    const label = readCompanyLabel(ctx.intent.fields['company'])!;
    const chain = reach.chain();
    if (chain.roles === undefined) return refuse('removal-not-filed');
    const key = toHex((await reach.retiredSeatKeyOf())(fromHex(leaf))).toLowerCase();
    const read = await chain.roles(account, label, [key]);
    if (refusedIn(read)) throw new StepRefused(read);
    return read.some((r) => r.key.toLowerCase() === key && r.value !== null);
  };

  const stepsFor = (): readonly ActionStep[] => {
    let opened: Opened | null = null;
    let seat: Seat | null = null;
    /*
     * Whether the seat saved for this company was removed on the chain. It is then set aside before the new one is
     * saved.
     */
    let setAside = false;

    /*
     * The offer, from the service by the link's token. When the service has closed it or cannot be read, it comes from
     * the seat this wallet saved for the same invitation.
     */
    const open = async (ctx: StepContext): Promise<Opened> => {
      if (opened !== null) return opened;
      const f = ctx.intent.fields;
      const label = readCompanyLabel(f['company']);
      const account = readAccountAddress(f['account']);
      const token = f['token'] as Hex | undefined;
      if (label === null || account === null || token === undefined || !HEX64.test(token))
        return refuse('not-a-company');
      /* A label this wallet pinned to another account is refused before anything is read or derived for this one. */
      const pin = pinnedFor(ctx, label);
      if (pin.of === 'pinned' && pin.account !== String(account).toLowerCase()) return refuse('pinned-elsewhere');
      const invitation = invitationIdOf(token);
      const acceptance = acceptanceProofOf(token) as Hex;
      const fromKept = (): Opened | null => {
        const held = ctx.keyring?.open().read();
        const p = Object.values(held?.pendingSeats ?? {}).find(
          (x) => x.accountId === f['record'] && x.joining?.invitation === invitation
        );
        const j = p?.joining;
        if (
          j === undefined ||
          !isByAddress(j.offer) ||
          j.label !== label ||
          j.account.toLowerCase() !== String(account).toLowerCase()
        )
          return null;
        opened = {
          offer: j.offer,
          inbox: j.inbox,
          inviter: p!.invitedBy,
          label: j.label,
          account: j.account,
          invitation,
          acceptance,
          ...(j.expiresAt === undefined ? {} : { expiresAt: j.expiresAt })
        };
        return opened;
      };
      const got = await ctx.invitations.offer(invitation);
      const sealed = fieldOf(got.body, 'offer');
      // An invitation the company took back is believed even when a seat is saved for it. Any other closed or
      // unreadable answer goes on from the saved offer.
      if (got.status === 410 && fieldOf(got.body, 'refused') === 'withdrawn')
        return refuse(fromKept() === null ? 'withdrawn' : 'withdrawn-kept');
      if (got.status !== 200 || !isSealed(sealed)) return fromKept() ?? refuse('no-offer');
      let signed: ReturnType<typeof openOffer>;
      try {
        signed = openOffer(sealed, token);
      } catch {
        return fromKept() ?? refuse('no-offer');
      }
      const o = signed.offer;
      if (offerExpiredRefusal(o, Date.now()) !== null) return fromKept() ?? refuse('expired');
      if (
        o.company !== f['record'] ||
        o.label !== label ||
        String(o.account).toLowerCase() !== String(account).toLowerCase()
      )
        return refuse('another-company');
      const offer = o.for;
      if (
        offer.kind !== 'signer' ||
        !isByAddress(offer) ||
        offer.invited.terms.invite === undefined ||
        offer.invited.terms.proposal === undefined
      ) {
        return refuse('not-by-address');
      }
      opened = {
        offer,
        inbox: o.inboxPublicKey as Hex,
        inviter: o.inviter,
        label,
        account: String(account),
        invitation,
        acceptance,
        expiresAt: o.expiresAt
      };
      return opened;
    };

    /* The seat this invitation takes: the one the chain shows it took, else the seat kept for it, else the first of this
     * wallet's seats the account does not hold whose pay-key wrap slot is empty. */
    const seatOf = async (ctx: StepContext, o: Opened): Promise<Seat> => {
      if (seat !== null) return seat;
      const label = readCompanyLabel(ctx.intent.fields['company'])!;
      const account = readAccountAddress(ctx.intent.fields['account'])!;
      const company = ctx.intent.fields['record']!;
      /* How the compiled account makes a seat's leaf, used for every leaf below. */
      const scheme = await reach.commitments();
      const walletKey = {
        tag: 'schnorr' as const,
        value: String(committeeKeyFor(ctx.held.identity, label).value).toLowerCase()
      };
      const scope = o.offer.invited.terms.invite!.scope.toLowerCase() as Hex;
      const rights = rightsRecordFor(o.offer.invited.terms, scope);
      const proposal = o.offer.invited.terms.proposal!.toLowerCase();
      const holders = await reach.chain().holders(account, label);
      if (!('seats' in holders)) throw new StepRefused(holders);
      const onChain = new Set(holders.seats.map((x) => x.toLowerCase()));
      const held: Keyring = ctx.keyring?.open().read() ?? { accounts: {} };
      const left = leafTheChainLeft(held.accounts[company], onChain, scheme);
      setAside = left !== null && (await removalCarriedOf(ctx, left));
      if (left !== null && !setAside) return refuse('removal-not-filed');
      const took =
        (await reach.builder().invitedSeats({ account, indexer: reach.chain().indexer, proposals: [proposal] }))[
          proposal
        ] ?? null;
      const keptHere = Object.values(held.pendingSeats ?? {}).filter((p) => p.accountId === company);
      const keptForThis =
        keptHere.find((p) => String(p.invited?.terms.proposal ?? '').toLowerCase() === proposal) ?? null;

      const derive = (n: number) => {
        const s = seatAt(ctx.held.identity, label, n, scope, scheme);
        return {
          n,
          signingSecret: s.signingSecret,
          wrappingSecret: s.wrappingSecret,
          blinding: s.blinding,
          scope,
          leaf: s.leaf,
          ...(rights === null ? {} : { rights }),
          leafAtAll: s.leafAtAll,
          opening: { publicKey: s.publicKey as string, scope, blinding: s.blinding, walletKey, salt: s.salt }
        };
      };
      const asSeat = (d: ReturnType<typeof derive>): Seat => {
        const { leafAtAll: _all, ...s } = d;
        return s;
      };

      if (took !== null) {
        const t = took.toLowerCase();
        for (let n = 0; n < MOST_SEATS; n += 1) {
          const d = derive(n);
          if (d.leaf === t) {
            seat = asSeat(d);
            return seat;
          }
        }
        return refuse('taken-by-another');
      }

      if (keptForThis !== null) {
        const kept = seatKept(keptForThis, scheme);
        if (kept !== null && kept.scope === scope) {
          seat = kept;
          return seat;
        }
      }
      if (held.accounts[company] !== undefined && !setAside) return refuse('already-seated');
      if (keptHere.some((p) => p !== keptForThis && onChain.has(leafOfKept(p, scheme))))
        return refuse('already-seated');
      const founder = holders.foundingCommittee.some(
        (k) => k.tag === walletKey.tag && String(k.value).toLowerCase() === walletKey.value
      );
      if (founder && onChain.has(String(holders.founding).toLowerCase())) return refuse('already-seated');
      const mine = Array.from({ length: MOST_SEATS }, (_, n) => derive(n));
      if (mine.some((d) => onChain.has(d.leaf) || onChain.has(d.leafAtAll))) return refuse('already-seated');
      /*
       * Skips a seat number saved for another invitation: both would have the same keys, and a saved seat is never
       * written over.
       */
      const keptByAnother = new Set(
        Object.values(held.pendingSeats ?? {})
          .filter((p) => p !== keptForThis)
          .map((p) => p.signingPublicKey.toLowerCase())
      );

      const free = await freeSeatOf(ctx, o, mine, keptByAnother);
      if (free === undefined) return refuse('no-free-seat');
      seat = asSeat(free);
      return seat;
    };

    /*
     * The question asked before a new seat is saved: the company's fingerprint, which the person compares with the one
     * their inviter gave them.
     */
    const fingerprintAsked = (label: CompanyLabel, account: AccountAddress): readonly Words[] => [
      { key: 'act.seat-invited.confirm.fingerprint', values: { fingerprint: companyFingerprint(label, account) } },
      { key: 'act.seat-invited.confirm.differs' }
    ];

    /* The seat as it is saved before its leaf is public, with what asking for admission needs. */
    const pendingOf = (company: string, s: Seat, o: Opened): PendingSeat => ({
      accountId: company,
      signingPublicKey: signingPublicKeyOf(s.signingSecret).toLowerCase() as Hex,
      signingSecret: s.signingSecret,
      wrappingSecret: s.wrappingSecret,
      blinding: s.blinding,
      scope: s.scope,
      ...(s.rights === undefined ? {} : { rights: s.rights }),
      ...(o.inviter === undefined ? {} : { invitedBy: o.inviter }),
      opening: s.opening,
      invited: o.offer.invited,
      seat: s.n,
      joining: {
        invitation: o.invitation,
        acceptance: o.acceptance,
        inbox: o.inbox,
        label: o.label,
        account: o.account,
        offer: o.offer,
        ...(o.expiresAt === undefined ? {} : { expiresAt: o.expiresAt })
      }
    });

    return [
      {
        title: { key: 'act.seat-invited.step.seat' },
        run: async (ctx) => {
          /*
           * The request to be admitted names the signed-in person. Without one, no seat is taken, because it could
           * never be admitted.
           */
          if (ctx.person === null || ctx.person === '') return refuse('no-sign-in');
          const o = await open(ctx);
          const at = heldAt(ctx.held.identity, reach.network, o.offer.byAddress.address);
          if (at === null || at.kind !== 'shielded') return refuse('not-held');
          if (ctx.keyring === null) return refuse('no-keys-to-keep');
          const s = await seatOf(ctx, o);
          const account = readAccountAddress(ctx.intent.fields['account'])!;
          const company = ctx.intent.fields['record']!;
          const proposal = o.offer.invited.terms.proposal!.toLowerCase();
          /*
           * Saved before anything is proved or sent, so the seat's keys survive whatever happens next. A new seat is
           * saved only after the person confirmed the company's fingerprint.
           */
          const pending = pendingOf(company, s, o);
          const before = ctx.keyring.open().read();
          /* A seat kept under the same key, confirmed for another account under this label, is asked about again. */
          const keptAs = before.pendingSeats?.[pending.signingPublicKey];
          const keepsNew =
            (setAside || before.accounts[company] === undefined) &&
            (keptAs === undefined ||
              String(keptAs.joining?.account ?? '').toLowerCase() !== String(account).toLowerCase());
          if (keepsNew) await ctx.confirm(fingerprintAsked(readCompanyLabel(ctx.intent.fields['company'])!, account));
          if (setAside) await ctx.keyring.keep((k) => withSeatSetAside(k, company));
          const keptNow = ctx.keyring.open().read();
          if (
            keptNow.accounts[company] === undefined &&
            keptNow.pendingSeats?.[pending.signingPublicKey] === undefined
          ) {
            await ctx.keyring.keep((k) =>
              withPendingSeat(k, { ...pending, joining: { ...pending.joining!, confirmed: true } })
            );
          }
          const takenBy = async (): Promise<string | null> =>
            (await reach.builder().invitedSeats({ account, indexer: reach.chain().indexer, proposals: [proposal] }))[
              proposal
            ] ?? null;
          const took = await takenBy();
          if (took !== null) {
            if (took.toLowerCase() !== s.leaf) refuse('taken-by-another');
            return;
          }
          /*
           * Refused before proving when the invitation sets a threshold higher than the number of seats after this one.
           */
          const threshold = thresholdTheInvitationSets(o.offer.invited.terms.invite);
          if (threshold !== '0') {
            const holders = await reach.chain().holders(account, readCompanyLabel(ctx.intent.fields['company'])!);
            if (!('seats' in holders)) throw new StepRefused(holders);
            const seatsOnceTaken = holders.seats.length + 1;
            if (BigInt(threshold) > BigInt(seatsOnceTaken))
              refuse('threshold-above-the-seats', { threshold, seats: seatsOnceTaken });
          }
          const state = await reach.chain().callState(account);
          if (state === null) refuse('not-on-chain');
          const coinSecretKey = coinSecretKeyOf(ctx.held.identity.moneyAt(at.account).zswap);
          let tx: string;
          try {
            tx = await reach.builder().seatInvited({
              account,
              proposal,
              intoVacatedSlot: false,
              newThreshold: threshold,
              sealingKey: sealingKeyOfSeat(ctx.held.identity, readCompanyLabel(ctx.intent.fields['company'])!, s.n),
              proposalSalt: o.offer.byAddress.proposalSalt,
              material: signerMaterialOf(s),
              invite: { coinSecretKey, addressSalt: o.offer.invited.terms.invite!.salt },
              chain: { accountState: state!.accountState, parameters: state!.parameters }
            });
          } catch (e) {
            return refuse('not-built', { says: messageOf(e) });
          }
          const handed = { over: false };
          ctx.movesWhoHolds([{ circuit: 'seatInvited', contract: String(account) }], seated(s.leaf, Number(threshold)));
          const step = { company, chain: reach.chain(), invitation: { id: o.invitation, acceptance: o.acceptance } };
          const over = handOverMarked(handOverOfAStep(ctx, step), handed);
          try {
            await handedOver(over, {
              tx,
              call: { kind: 'account-call', contract: account, circuit: 'seatInvited' },
              before: RECORDED_ALREADY,
              shown: async () => (await takenBy())?.toLowerCase() === s.leaf
            });
          } catch (e) {
            /*
             * After this wallet handed the call over, the seat may be taken, and the step says so. Otherwise the
             * refusal is the wallet's own, in this step's words.
             */
            if (e instanceof StepRefused) throw e;
            if (handed.over) refuse('may-be-sent', { says: messageOf(e) });
            refuse('not-sent', { says: messageOf(e) });
          }
        }
      },
      {
        title: { key: 'act.seat-invited.step.admission' },
        run: async (ctx) => {
          const o = await open(ctx);
          const company = ctx.intent.fields['record']!;
          if (ctx.keyring === null) return refuse('no-saved-keys');
          const s = await seatOf(ctx, o);
          if (ctx.keyring.open().read().accounts[company] !== undefined)
            return await admissionEnded(reach, ctx, company, s);
          const signingPublicKey = signingPublicKeyOf(s.signingSecret).toLowerCase() as Hex;
          const wrappingPublicKey = toHex(
            x25519.getPublicKey(Uint8Array.from(s.wrappingSecret.match(/../gu)!.map((x) => Number.parseInt(x, 16))))
          ) as Hex;
          const published = { signingPublicKey, wrappingPublicKey, leafCommitment: s.leaf };
          /* Every device refuses a request that names no signed-in person, so none is made. */
          const person = ctx.person;
          if (person === null || person === '') return refuse('no-sign-in-after');
          const waiting: PendingSignerPayload = {
            name: o.offer.name,
            role: o.offer.role,
            ...published,
            opening: s.opening,
            person,
            invited: o.offer.invited,
            seatProof: proveSeatKeys(
              { accountId: company, nonce: o.offer.seat.nonce, secret: o.offer.seat.secret },
              published,
              { person, invitationId: o.invitation }
            )
          };
          /* If an earlier answer was lost, the service returns the same id again. */
          const asked = await ctx.invitations.acceptSigner(o.invitation, {
            acceptance: o.acceptance,
            waiting: sealToInbox(waiting, o.inbox),
            leaf: s.leaf
          });
          const id = fieldOf(asked.body, 'id');
          if (asked.status !== 201 || typeof id !== 'string') {
            /*
             * Already asked, or the service failed after it may have filed the request. The seat is on the chain and
             * saved, so the act ends waiting for admission.
             */
            const refused = fieldOf(asked.body, 'refused');
            if ((asked.status === 410 && refused === 'used') || asked.status >= 500)
              return await admissionEnded(reach, ctx, company, s);
            const said = fieldOf(asked.body, 'error');
            return refuse('not-asked', {
              says: typeof said === 'string' ? said : `the service answered ${asked.status}`
            });
          }
          await ctx.keyring.keep((k) =>
            withNewSeat(k, company, {
              signerId: id,
              signingSecret: s.signingSecret,
              wrappingSecret: s.wrappingSecret,
              blinding: s.blinding,
              scope: s.scope,
              ...(s.rights === undefined ? {} : { rights: s.rights }),
              opening: s.opening,
              invited: o.offer.invited,
              ...(o.inviter === undefined ? {} : { invitedBy: o.inviter }),
              seat: s.n
            })
          );
          await admissionEnded(reach, ctx, company, s);
        }
      }
    ];
  };

  return Object.freeze({
    headline: 'act.seat-invited.headline',
    shown: async (intent) => [
      {
        key: 'act.seat-invited.shown.company',
        values: { label: String(intent.fields['company'] ?? '') },
        from: 'page' as const
      },
      { key: 'act.seat-invited.shown.address', from: 'action' as const },
      { key: 'act.seat-invited.shown.nothing-else', from: 'action' as const }
    ],
    checks: [
      { key: 'act.seat-invited.check.offer' },
      { key: 'act.seat-invited.check.address' },
      { key: 'act.seat-invited.check.chain' }
    ],
    check: async (intent) =>
      readCompanyLabel(intent.fields['company']) === null || readAccountAddress(intent.fields['account']) === null
        ? why('not-a-company')
        : null,
    steps: () => stepsFor()
  } satisfies ActionDefinition);
}
