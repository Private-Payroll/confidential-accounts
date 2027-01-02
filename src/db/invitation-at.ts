/** The reads and writes an invitation's link is served, each one transaction that sees only that invitation's rows. */
import { alreadyOnTheCompany } from 'vaults-core/core/invitation.js';
import type { Invite, SealedAccount } from 'vaults-core/core/types.js';
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';

import type { CompanyScope, CompanyStore, CompanyWrite } from './company-store.js';
import { namedBy, seatsOf, waitsAsPendingSigner, writePart } from './company-store/account-parts.js';
import { invitationIn, putInvite, setHandover } from './company-store/invites.js';
import { directoryFilingsOf, directoryPassedOver } from './company-store/records-log.js';
import { versionOf } from './company-store/versioned.js';
import type { InvitationScopeOf } from './scopes.js';

/** How a link names the company it invites to. */
export interface CompanyNamed {
  readonly companyLabel: string | null;
  readonly contractAddress: string | null;
  readonly keyEpoch: number;
}

/** What the company's directory is believed from: how it is named, and its filings with the versions passed over. */
export interface DirectoryRead {
  readonly named: CompanyNamed | null;
  readonly filings: DirectoryFiling[];
  readonly passed: ReadonlySet<number>;
}

/** Why a seat request was not filed. */
export type SeatRequestRefused = 'not-found' | 'already-on-this-account';

type PendingSigner = SealedAccount['pendingSigners'][number] & { readonly userId: string };

/** What an invitation's link may read and write, and nothing else. */
export class InvitationAt {
  constructor(
    private readonly store: CompanyStore,
    private readonly scope: InvitationScopeOf
  ) {}

  private read<T>(fn: (s: CompanyScope) => Promise<T>): Promise<T | null> {
    return this.store.readInvitation(this.scope, fn);
  }

  private write<T>(fn: (s: CompanyWrite) => Promise<T>): Promise<T | null> {
    return this.store.inInvitation(this.scope, fn);
  }

  /** Refuses an invitation other than the one this link opened, before anything is written. */
  private own(...invites: readonly Invite[]): void {
    const other = invites.find((i) => i.token !== this.scope.token);
    if (other !== undefined)
      throw new Error('this writes another invitation than the one its link opened, so nothing was written.');
  }

  /** The invitation as it stands now. */
  invite(): Promise<Invite | null> {
    return this.read((s) => invitationIn(s, this.scope.token));
  }

  /** The label, account address and key epoch of the company the invitation is to. */
  companyNamed(): Promise<CompanyNamed | null> {
    return this.read(namedBy);
  }

  /** Whether the company holds the seat request `id` waiting for `person`. */
  async waitsFor(id: string, person: string): Promise<boolean> {
    return (await this.read((s) => waitsAsPendingSigner(s, id, person))) === true;
  }

  /** What the company's directory is believed from. */
  directoryRead(): Promise<DirectoryRead | null> {
    return this.read(async (s) => ({
      named: await namedBy(s),
      filings: await directoryFilingsOf(s),
      passed: await directoryPassedOver(s)
    }));
  }

  /**
   * Accepts a payee's invitation, keeping what their device sealed for the company.
   * @throws VersionMoved when the invitation changed since `read`.
   */
  async acceptAsPayee(read: Invite, acceptedAt: string, handover: Invite['handover']): Promise<void> {
    this.own(read);
    await this.write(async (s) => {
      const accepted = await putInvite(s, { ...read, acceptedAt }, versionOf(read));
      await setHandover(s, read.token, handover, accepted);
    });
  }

  /**
   * Files a seat request, and the invitation as it stands after it, unless the person is already on the company.
   * @throws VersionMoved when the invitation or the company's pending signers changed since they were read.
   */
  async fileSeatRequest(
    pending: PendingSigner,
    read: Invite,
    after: Invite,
    seatIsGone = false
  ): Promise<SeatRequestRefused | 'filed'> {
    this.own(read, after);
    const filed = await this.write(async (s): Promise<SeatRequestRefused | 'filed'> => {
      const seats = await seatsOf(s);
      if (seats === null) return 'not-found';
      /*
       * Nobody is ever taken off the members here, so the caller must say when the chain holds no seat for this person.
       */
      const listed = seatIsGone ? { ...seats, memberUserIds: [] } : seats;
      if (alreadyOnTheCompany(listed, pending.userId)) return 'already-on-this-account';
      await writePart(s, 'pendingSigners', [...seats.pendingSigners, pending], seats.pendingVersion);
      await putInvite(s, after, versionOf(read));
      return 'filed';
    });
    return filed ?? 'not-found';
  }
}
