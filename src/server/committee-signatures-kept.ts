/**
 * The signatures the service keeps for a change of who holds a company's contracts, per contract and counter, so super
 * admins can sign on different devices and times; each place signs for one committee at a time, so nothing outgrows it.
 */
import { type CollectedCommitteeSignatures, signaturesAt } from 'vaults-core/core/committee-kept.js';
import { bare as fold } from 'vaults-core/midnight/account-deploy.js';
import type { PlaceSignature } from 'vaults-core/midnight/company-authority.js';
import { type Committee, sameCommittee } from 'vaults-core/midnight/vault-committee.js';

import { type PostgresStore, versionOf } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';

/** What the routes of a change of the committee read and write of the signatures kept. */
export const committeeSignaturesKept = (deps: { readonly store: Pick<PostgresStore, 'at'> }) => {
  /* The signatures kept for one contract's update to `to` at `counter`: none for a counter the chain has moved past. */
  const keptRecord = async (
    scope: CompanyWriteScopeOf,
    address: string,
    counter: bigint
  ): Promise<CollectedCommitteeSignatures | null> =>
    signaturesAt(await deps.store.at(scope).read((r) => r.getCommitteeSignatures(address)), counter);
  const keptFor = async (
    scope: CompanyWriteScopeOf,
    address: string,
    counter: bigint,
    to: Committee
  ): Promise<PlaceSignature[]> =>
    (
      (await keptRecord(scope, address, counter))?.proposed.find((p) => sameCommittee(p.to as Committee, to))
        ?.signatures ?? []
    ).map((x) => ({ index: x.index, signature: { tag: x.signature.tag, value: x.signature.value } }));
  /**
   * Keeps `counted` as the signatures for `to` at `counter`, and whether that update was sent: its places come off every
   * other committee, an emptied committee is dropped, and so is every committee `sendable` refuses.
   */
  const keep = (
    scope: CompanyWriteScopeOf,
    address: string,
    counter: bigint,
    to: Committee,
    counted: readonly PlaceSignature[],
    sentAt?: string | null,
    sendable?: (other: Committee) => boolean
  ): Promise<void> =>
    deps.store.at(scope).write(async (ops) => {
      const held = await ops.getCommitteeSignatures(address);
      const before = signaturesAt(held, counter);
      const places = new Set(counted.map((c) => c.index));
      const others = (before?.proposed ?? [])
        .filter((p) => !sameCommittee(p.to as Committee, to) && (sendable === undefined || sendable(p.to as Committee)))
        .map((p) => ({ to: p.to, signatures: p.signatures.filter((x) => !places.has(x.index)) }))
        .filter((p) => p.signatures.length > 0);
      await ops.putCommitteeSignatures(
        {
          accountId: scope.company,
          address: fold(address),
          counter: counter.toString(),
          proposed: [
            ...others,
            {
              to: { committee: to.committee.map((k) => ({ tag: k.tag, value: k.value })), threshold: to.threshold },
              signatures: counted.map((c) => ({
                index: c.index,
                signature: { tag: c.signature.tag, value: c.signature.value }
              }))
            }
          ],
          sentAt: sentAt === undefined ? (before?.sentAt ?? null) : sentAt
        },
        held === null ? 0 : versionOf(held)
      );
    });
  return { keptRecord, keptFor, keep };
};

/** Words for signatures refused because none of those given counted: what lets them be kept. */
export const NONE_COUNTS =
  'none of the signatures given counts under the committee holding this contract on the chain, so nothing was kept. ' +
  'A key on that committee signs the update from its wallet, at the counter the chain holds the contract at.';

/** Whether at least one signature a request gave is among those that counted. */
export const aGivenSignatureCounts = (given: readonly PlaceSignature[], counted: readonly PlaceSignature[]): boolean =>
  given.some((g) =>
    counted.some(
      (c) =>
        c.index === g.index &&
        c.signature.tag.toLowerCase() === g.signature.tag.toLowerCase() &&
        fold(c.signature.value) === fold(g.signature.value)
    )
  );
