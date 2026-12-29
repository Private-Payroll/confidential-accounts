/** What an invited seat's admission does wherever it ends: the joiner's pin, its private registry entry, and the seats
 * of earlier invitations nobody took let go. */
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { signingPublicKeyOf } from 'vaults-core/core/crypto.js';

import { pinHeldFor, pinTheJoiner } from './company-pin.js';
import type { StepContext } from './definition.js';
import { registryEntryOwed, registryWriteThrough, type SeatToEnter } from './registry-entry.js';
import type { SeatInvitedReach } from './seat-invited-reach.js';
import type { Seat } from './seat-invited-seat-found.js';
import { seatsNeverTakenLetGo } from './seats-never-taken.js';

/**
 * Pins the company to the account the person confirmed once the chain seats the seat, and names its registry entry
 * owed once the seat is saved; a failed read of the account's holders leaves both for the next reach of the company.
 */
async function pinnedAndOwedHere(reach: SeatInvitedReach, ctx: StepContext, company: string, s: Seat): Promise<void> {
  const label = readCompanyLabel(ctx.intent.fields['company']);
  const account = readAccountAddress(ctx.intent.fields['account']);
  if (label === null || account === null || ctx.keyring === null) return;
  let leaves: readonly string[];
  try {
    const holders = await reach.chain().holders(account, label);
    leaves = 'seats' in holders ? holders.seats : [];
  } catch {
    return; /* who holds the account could not be read: the pin and the entry wait for the next reach of the company */
  }
  const pending = ctx.keyring.open().read().pendingSeats?.[signingPublicKeyOf(s.signingSecret).toLowerCase()];
  if (pending !== undefined) await pinTheJoiner(ctx, pending, s.leaf, leaves, account);
  const held = pinHeldFor(ctx, label, account);
  const kept = ctx.keyring.open().read().accounts[company];
  const builder = reach.accountBuilder;
  if (held === null || kept === undefined || builder === undefined) return;
  const seat: SeatToEnter = {
    accountId: company,
    label,
    account,
    n: s.n,
    scope: s.scope,
    leaf: s.leaf,
    ...(s.rights === undefined ? {} : { rights: s.rights }),
    ...(kept.registry === undefined ? {} : { mark: kept.registry })
  };
  if (!registryEntryOwed(seat, { pinned: held.account, page: account }, leaves)) return;
  ctx.registryEntryOwed?.(async (c) => {
    await registryWriteThrough(
      c,
      {
        accountId: company,
        network: reach.network,
        build: builder(),
        now: Date.now,
        ...(reach.chain().ownWallet === undefined ? {} : { ownWallet: reach.chain().ownWallet }),
        read: async (registry) => {
          const address = readAccountAddress(registry);
          const at = address === null ? null : await reach.chain().callState(address);
          return at === null ? null : { registryState: at.accountState, parameters: at.parameters };
        }
      },
      seat
    );
  });
}

/** Ends an admission: the pin and the entry first, then any seat kept here for an earlier invitation nobody took. */
export async function admissionEnded(
  reach: SeatInvitedReach,
  ctx: StepContext,
  company: string,
  s: Seat
): Promise<void> {
  await pinnedAndOwedHere(reach, ctx, company, s);
  const label = readCompanyLabel(ctx.intent.fields['company']);
  const account = readAccountAddress(ctx.intent.fields['account']);
  if (label === null || account === null) return;
  await seatsNeverTakenLetGo(ctx, {
    accountId: company,
    label,
    account,
    builder: reach.builder(),
    chain: reach.chain()
  });
}
