/**
 * A signer invited by address takes the seat from their own wallet: it opens the offer, finds a free seat, proves
 * `seatInvited` with the address's coin key, and asks to be admitted; the coin key and the seat's secrets never leave it.
 */
import { encodeContractAddress } from '@midnight-ntwrk/compact-runtime';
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

import { handedOver } from '../../../../packages/web-shared/src/hand-over.js';
import {
  type Keyring,
  type PendingSeat,
  withNewSeat,
  withPendingSeat,
  withSeatSetAside
} from '../../../../packages/web-shared/src/keyring-blob.js';
import { signerMaterialOf } from '../../../../packages/web-shared/src/private-state.js';
import { retiredInTheDirectory } from '../../../../packages/web-shared/src/role-change-on-device.js';
import { fromHex, type Hex, signingPublicKeyOf, toHex } from '../../../../src/core/crypto.js';
import {
  acceptanceProofOf,
  invitationIdOf,
  offerExpiredRefusal,
  openOffer,
  thresholdTheInvitationSets
} from '../../../../src/core/invitation.js';
import { sealToInbox } from '../../../../src/core/sealed-records.js';
import { proveSeatKeys } from '../../../../src/core/seat-invite-proof.js';
import { rightsRecordFor } from '../../../../src/core/seat-rights.js';
import type { PendingSignerPayload } from '../../../../src/core/types.js';
import { messageOf } from '../../../../src/core/what-was-thrown.js';
import { watchFor } from '../keyring/nothing-secret-crosses.js';
import { seatAt } from '../keyring/seat-at.js';
import { heldAt } from './claim-by-address.js';
import { pinnedFor } from './company-pin.js';
import { type ActionDefinition, type ActionStep, type StepContext, StepRefused, type Words } from './definition.js';
import { handOverFor, handOverMarked } from './hand-over-in-the-wallet.js';
import { seated } from './holders-moved-here.js';
import { pinnedAndOwedHere } from './seat-invited-pinned.js';
import { fieldOf, isSealed, refuse, type SeatInvitedReach, why } from './seat-invited-reach.js';
import {
  directoryServed,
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

/** Whether the chain's read of the roles came back as a refusal rather than the entries asked for. */
const refusedIn = (read: readonly AccountRoleEntry[] | Words): read is Words => !Array.isArray(read);

/**
 * The action. Each step works out what is done from the chain, the invitation and the saved keys, never from a count,
 * so a step taken up again neither takes a seat twice nor asks for admission twice.
 */
export function seatInvitedAction(reach: SeatInvitedReach): ActionDefinition {
  /*
   * The first seat number whose pay-key slot is empty, that no other kept seat holds, and whose leaf (at the invitation's
   * rights or at all vaults) and signing key no entry of the company's directory names, retired seats included.
   */
  const freeSeatOf = async <T extends Tried>(
    ctx: StepContext,
    o: Opened,
    mine: readonly T[],
    keptByAnother: ReadonlySet<string>
  ): Promise<T | undefined> => {
    const account = readAccountAddress(ctx.intent.fields['account'])!;
    const label = readCompanyLabel(ctx.intent.fields['company'])!;
    const chain = reach.chain();
    if (chain.roles === undefined) return refuse('no-slots');
    const slotKeyOf = await reach.payKeyWrapKeyOf();
    const accountBytes = encodeContractAddress(account);
    const slots = mine.map((d) => toHex(slotKeyOf(accountBytes, fromHex(d.signingSecret), 0n)).toLowerCase());
    const read = await chain.roles(account, label, slots);
    if (refusedIn(read)) throw new StepRefused(read);
    const filled = new Set(read.filter((r) => r.value !== null).map((r) => r.key.toLowerCase()));
    const named = await namedByTheCompany(ctx, o, mine);
    return mine.find(
      (d, n) =>
        !filled.has(slots[n]!) &&
        !keptByAnother.has(signingPublicKeyOf(d.signingSecret).toLowerCase()) &&
        !named.has(d.leaf) &&
        !named.has(d.leafAtAll) &&
        !named.has(signingPublicKeyOf(d.signingSecret).toLowerCase())
    );
  };

  const stepsFor = (): readonly ActionStep[] => {
    let opened: Opened | null = null;
    let seat: Seat | null = null;
    /* Whether the seat the saved keys hold on the company is one the chain removed, to be set aside before the new one is kept. */
    let setAside = false;

    /* The offer, from the service with the link's token. Once the service has closed it (accepted or expired), or
     * cannot be read, from the seat this wallet kept for the same invitation (its id is the link's) on this company. */
    const open = async (ctx: StepContext): Promise<Opened> => {
      if (opened !== null) return opened;
      const f = ctx.intent.fields;
      const label = readCompanyLabel(f['company']);
      const account = readAccountAddress(f['account']);
      const token = f['token'] as Hex | undefined;
      if (label === null || account === null || token === undefined || !/^[0-9a-f]{64}$/u.test(token))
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
          acceptance
        };
        return opened;
      };
      const got = await ctx.invitations.offer(invitation);
      const sealed = fieldOf(got.body, 'offer');
      // A company that took the invitation back is believed even when a seat for it is kept (and then the words say that seat may be taken); any other closed or unreadable answer resumes from the kept offer.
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
        acceptance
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
      const scheme = await reach.commitments();
      /* The compiled account's leaf scheme, as the reach hands it, read through one name for every leaf worked out below. */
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
      setAside = left !== null && retiredInTheDirectory(company, await directoryServed(ctx, company), left);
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
      const fromKept = (p: PendingSeat): Seat | null => {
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
        const kept = fromKept(keptForThis);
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
      /* A seat number another invitation's kept seat holds is not chosen: its keys are the same, and a kept seat is never written over. */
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
     * The question the seating asks before it keeps a new seat: the company's fingerprint, read from the label and the
     * account the invitation names, which the person compares with the one their inviter gave them themselves.
     */
    const fingerprintAsked = (label: CompanyLabel, account: AccountAddress): readonly Words[] => [
      { key: 'act.seat-invited.confirm.fingerprint', values: { fingerprint: companyFingerprint(label, account) } },
      { key: 'act.seat-invited.confirm.differs' }
    ];

    /* The seat as kept before its leaf is published: under its signing public key, with what the admission needs. */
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
        offer: o.offer
      }
    });

    return [
      {
        title: { key: 'act.seat-invited.step.seat' },
        run: async (ctx) => {
          /* The request to be admitted names the sign-in, so with none named no seat is taken that could never be admitted. */
          if (ctx.person === null || ctx.person === '') return refuse('no-sign-in');
          const o = await open(ctx);
          const at = heldAt(ctx.held.identity, reach.network, o.offer.byAddress.address);
          if (at === null || at.kind !== 'shielded') return refuse('not-held');
          if (ctx.keyring === null) return refuse('no-keys-to-keep');
          const s = await seatOf(ctx, o);
          const account = readAccountAddress(ctx.intent.fields['account'])!;
          const company = ctx.intent.fields['record']!;
          const proposal = o.offer.invited.terms.proposal!.toLowerCase();
          /* Kept before anything is proved or relayed: the saved keys hold the seat whatever happens after. A seat
           * kept new is kept only once the person confirmed the company's fingerprint, and kept as confirmed. */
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
          const took =
            (await reach.builder().invitedSeats({ account, indexer: reach.chain().indexer, proposals: [proposal] }))[
              proposal
            ] ?? null;
          if (took !== null) {
            if (took.toLowerCase() !== s.leaf) refuse('taken-by-another');
            return;
          }
          /* Refused before anything is proved when the threshold the invitation sets exceeds the seats held once this one is. */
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
              proposalSalt: o.offer.byAddress.proposalSalt,
              material: signerMaterialOf(s),
              invite: { coinSecretKey, addressSalt: o.offer.invited.terms.invite!.salt },
              chain: { accountState: state!.accountState, parameters: state!.parameters }
            });
          } catch (e) {
            return refuse('not-built', { says: messageOf(e) });
          }
          const viaService = async (): Promise<void> => {
            const sent = await ctx.invitations.seat(o.invitation, { acceptance: o.acceptance, tx });
            if (sent.status !== 200) {
              const said = fieldOf(sent.body, 'error');
              refuse('not-sent', { says: typeof said === 'string' ? said : `the service answered ${sent.status}` });
            }
          };
          const handed = { over: false };
          ctx.movesWhoHolds(
            [ctx.invitations.seatCall(o.invitation), { circuit: 'seatInvited', contract: String(account) }],
            seated(s.leaf, Number(threshold))
          );
          const over = handOverMarked(handOverFor(ctx, reach.chain()), handed);
          try {
            await handedOver(over, {
              tx,
              call: { kind: 'account-call', contract: account, circuit: 'seatInvited' },
              viaService,
              after: async () => undefined
            });
          } catch (e) {
            /*
             * Once this wallet handed the seat to the chain itself, on any path, the seat may be taken, and the step
             * says so. Otherwise, on the chain path, the person's own wallet's refusal, in this step's words.
             */
            if (e instanceof StepRefused) throw e;
            if (handed.over) refuse('may-be-sent', { says: messageOf(e) });
            if (over.path === 'service') throw e;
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
            return await pinnedAndOwedHere(reach, ctx, company, s);
          const signingPublicKey = signingPublicKeyOf(s.signingSecret).toLowerCase() as Hex;
          const wrappingPublicKey = toHex(
            x25519.getPublicKey(Uint8Array.from(s.wrappingSecret.match(/../gu)!.map((x) => Number.parseInt(x, 16))))
          ) as Hex;
          const published = { signingPublicKey, wrappingPublicKey, leafCommitment: s.leaf };
          /* The proof names the sign-in the request is for, so with none named no request is made that every device would refuse. */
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
          /* Asked again after an answer that never came back, the service gives back the id it gave the first time. */
          const asked = await ctx.invitations.acceptSigner(o.invitation, {
            acceptance: o.acceptance,
            waiting: sealToInbox(waiting, o.inbox),
            leaf: s.leaf
          });
          const id = fieldOf(asked.body, 'id');
          if (asked.status !== 201 || typeof id !== 'string') {
            /* Already asked, or the service failed after it may have filed it: the seat is on the chain and kept, so this ends
             * waiting for admission, and the next act on the company keeps it under the roster's id. */
            const refused = fieldOf(asked.body, 'refused');
            if ((asked.status === 410 && refused === 'used') || asked.status >= 500)
              return await pinnedAndOwedHere(reach, ctx, company, s);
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
          await pinnedAndOwedHere(reach, ctx, company, s);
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
