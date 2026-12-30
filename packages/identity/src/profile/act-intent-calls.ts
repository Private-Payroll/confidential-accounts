/**
 * What each action a wallet runs may call on the service, through the page: one list of routes per action. A
 * call to a route an action's list does not name is refused before it is made.
 */
import type { CallRoute } from './act-intent-shape.js';

/** The transaction our service adds the fee to, handed back to be sent by the wallet that asked. */
export const FEE_SPONSORED: CallRoute = Object.freeze({ method: 'POST', path: '/api/accounts/:record/fee' });

/** The service calls finishing a company makes: its creation recorded, and the fee of each call the wallet sends. */
export const FINISH_COMPANY_CALLS: readonly CallRoute[] = Object.freeze([
  Object.freeze({ method: 'POST', path: '/api/accounts/:record/creation' } as const),
  FEE_SPONSORED
]);

/** What sending a change of the super admins asks: the changes and signatures our service keeps, and each update's fee. */
export const CHANGE_SUPER_ADMINS_CALLS: readonly CallRoute[] = Object.freeze([
  Object.freeze({ method: 'GET', path: '/api/accounts/:record/committee-change/signatures' } as const),
  FEE_SPONSORED
]);

/** The service call a recovery makes: the fee of each call it sends, which the person's own DUST pays when it cannot. */
export const RECOVERY_CALLS: readonly CallRoute[] = Object.freeze([FEE_SPONSORED]);

/** A list with each route once, the first copy kept and every route frozen, because `routeOf` reads only the first match. */
const once = (routes: readonly CallRoute[]): readonly CallRoute[] =>
  Object.freeze(
    routes
      .filter((r, i, all) => all.findIndex((x) => x.method === r.method && x.path === r.path) === i)
      .map((r) => Object.freeze({ ...r }))
  );

/**
 * Every read of the company's choice of service an act makes: an act that lists all of them reads the choice, and one
 * that misses any is handed to our service without reading it.
 */
export const SERVICE_CHOICE_READS: readonly CallRoute[] = Object.freeze(
  (
    [
      { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/versions' },
      { method: 'GET', path: '/api/accounts/:record/directory' },
      { method: 'POST', path: '/api/accounts/:record/manifest/entries' },
      { method: 'POST', path: '/api/accounts/:record/manifest/newest', reads: true },
      { method: 'POST', path: '/api/accounts/:record/manifest/tree/proofs', reads: true },
      { method: 'GET', path: '/api/accounts/:record/manifest/tree/pending', query: ['root'] },
      { method: 'GET', path: '/api/accounts/:record/manifest/tree/headers', query: ['after', 'limit'] }
    ] satisfies CallRoute[]
  ).map((r) => Object.freeze(r))
);

/**
 * Every read the company's view makes through the service, which every action reading the company includes. Each POST
 * here is marked `reads` and changes nothing; the account's call state is read from the chain, so it is not here.
 */
export const VIEW_READS: readonly CallRoute[] = once([
  { method: 'GET', path: '/api/accounts/:record' },
  { method: 'GET', path: '/api/accounts/:record/directory' },
  { method: 'POST', path: '/api/accounts/:record/manifest/newest', reads: true },
  { method: 'POST', path: '/api/accounts/:record/manifest/tree/proofs', reads: true },
  { method: 'GET', path: '/api/accounts/:record/manifest/tree/pending', query: ['root'] },
  { method: 'GET', path: '/api/accounts/:record/manifest/tree/headers', query: ['after', 'limit'] },
  { method: 'POST', path: '/api/accounts/:record/records/read', reads: true },
  { method: 'POST', path: '/api/accounts/:record/vault-records/read', reads: true },
  { method: 'POST', path: '/api/accounts/:record/handovers', reads: true },
  { method: 'GET', path: '/api/accounts/:record/proposals' },
  { method: 'GET', path: '/api/accounts/:record/people' },
  { method: 'GET', path: '/api/accounts/:record/runs' },
  { method: 'GET', path: '/api/accounts/:record/invites' },
  { method: 'GET', path: '/api/accounts/:record/vaults' },
  { method: 'GET', path: '/api/accounts/:record/vault-keys/offers' },
  { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/standing', reads: true }
]);

/**
 * The calls an action on a company's records makes: the view's reads, one record read at a time, and the filing of
 * this seat's directory entry, vault keys, roster and manifest entries.
 */
export const COMPANY_RECORD_CALLS: readonly CallRoute[] = once([
  ...VIEW_READS,
  { method: 'PUT', path: '/api/accounts/:record/directory/:version' },
  { method: 'PUT', path: '/api/accounts/:record/vault-keys' },
  { method: 'POST', path: '/api/accounts/:record/roster' },
  { method: 'POST', path: '/api/accounts/:record/manifest/entries' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/versions' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/:version' }
]);

/**
 * What every seat action adds for its upkeep: handovers, the roster and vault records refiled, a vault secret's change
 * finished, the anchor, fee sponsorship, read grants refiled, and the change of the pay key raised and closed in the records.
 */
export const UPKEEP_CALLS: readonly CallRoute[] = Object.freeze(
  (
    [
      { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/versions' },
      { method: 'PUT', path: '/api/accounts/:record/records/:kind/:id/:version' },
      FEE_SPONSORED,
      { method: 'GET', path: '/api/accounts/:record/employees/:employee/handover' },
      { method: 'PUT', path: '/api/accounts/:record/directory/:version' },
      { method: 'POST', path: '/api/accounts/:record/roster' },
      { method: 'POST', path: '/api/accounts/:record/manifest/tree/headers' },
      { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind' },
      { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/versions' },
      { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
      { method: 'PUT', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
      { method: 'POST', path: '/api/accounts/:record/proposals' },
      { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/closed' },
      { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/carried' }
    ] satisfies CallRoute[]
  ).map((r) => Object.freeze(r))
);

/** The company's record calls with the upkeep every seat action adds. */
export const RECORDS_AND_UPKEEP_CALLS: readonly CallRoute[] = once([...COMPANY_RECORD_CALLS, ...UPKEEP_CALLS]);

/**
 * What creating a vault adds: the service's record of it once the chain shows it, and its name, proposals, pool and
 * secret records. The wallet sends the vault.
 */
export const CREATE_VAULT_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'PUT', path: '/api/accounts/:record/records/:kind/:id/:version' },
  { method: 'POST', path: '/api/accounts/:record/proposals' },
  { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/carried' },
  { method: 'POST', path: '/api/accounts/:record/vaults' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/versions' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  { method: 'PUT', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  ...UPKEEP_CALLS
]);

/**
 * What a private deposit asks of the page: the view's reads, the records read to believe the vault's, and the vault's
 * records read and filed. Of the company's records only roster and grants are written; the wallet sends the deposit.
 */
export const PRIVATE_DEPOSIT_CALLS: readonly CallRoute[] = once([
  ...VIEW_READS,
  { method: 'POST', path: '/api/accounts/:record/manifest/entries' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/versions' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/:version' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/versions' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  { method: 'PUT', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  { method: 'PUT', path: '/api/accounts/:record/records/roster/:id/:version' },
  { method: 'PUT', path: '/api/accounts/:record/records/grants/:id/:version' },
  ...UPKEEP_CALLS.filter((u) => !(u.method === 'PUT' && u.path === '/api/accounts/:record/records/:kind/:id/:version'))
]);

/** What a public deposit asks of the page: the reads that open the company and its choice of service, and the fee. */
export const PUBLIC_DEPOSIT_CALLS: readonly CallRoute[] = once([
  ...VIEW_READS,
  ...SERVICE_CHOICE_READS,
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/versions' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/:version' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/versions' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  FEE_SPONSORED
]);

/**
 * What a one-off payment asks of the page: the records read to believe the vault, policy, proposals and runs, the
 * one-off's own record and entries filed. The wallet sends the raise and the payment itself.
 */
export const ONE_OFF_PAYMENT_CALLS: readonly CallRoute[] = once([
  ...VIEW_READS,
  { method: 'POST', path: '/api/accounts/:record/manifest/entries' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/versions' },
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/:version' },
  { method: 'PUT', path: '/api/accounts/:record/records/:kind/:id/:version' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/versions' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  { method: 'PUT', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  { method: 'POST', path: '/api/accounts/:record/proposals' },
  ...UPKEEP_CALLS
]);

/**
 * What inviting somebody reads and writes: the company's records, the invitation filed, the offer read, and for a seat
 * offered by address the proposal raised.
 */
export const INVITE_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/invites' },
  { method: 'GET', path: '/api/invites/:invitation/offer' },
  { method: 'POST', path: '/api/accounts/:record/proposals' },
  ...UPKEEP_CALLS.filter((u) => !COMPANY_RECORD_CALLS.some((c) => c.method === u.method && c.path === u.path))
]);

/**
 * What approving a proposal reads and writes for every kind: the records, the proposal's standing, and the proposal closed
 * in the records once carried out. The raise routes are for one use only, after a removal is carried out, so the one who left opens nothing.
 */
export const APPROVE_PROPOSAL_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  ...ONE_OFF_PAYMENT_CALLS.filter((o) => !(o.method === 'POST' && o.path === '/api/accounts/:record/proposals')),
  { method: 'POST', path: '/api/accounts/:record/proposals' },
  { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/closed' },
  { method: 'GET', path: '/api/accounts/:record/vendors/:vendor/handover' },
  { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/carried' },
  { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/closed' },
  ...UPKEEP_CALLS
]);

/**
 * What changing the approvals needed reads and writes: the records, the proposal filed or sent again, its standing,
 * and the proposal closed in the records once carried out.
 */
export const CHANGE_THRESHOLD_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/proposals' },
  { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/closed' },
  ...UPKEEP_CALLS.filter((u) => !COMPANY_RECORD_CALLS.some((c) => c.method === u.method && c.path === u.path))
]);

/**
 * What retiring a vault reads and writes: what changing the approvals needed does. The vault's own retire goes from the
 * wallet to the chain, its fee paid by the sponsorship the upkeep lists.
 */
export const RETIRE_VAULT_CALLS: readonly CallRoute[] = CHANGE_THRESHOLD_CALLS;

/** What raising a change of policy reads and writes: what changing the approvals needed does, the policy's record filed. */
export const SET_POLICY_CALLS: readonly CallRoute[] = CHANGE_THRESHOLD_CALLS;

/**
 * What raising a payroll run asks of the page: the records, runs, people and vendors read, the vaults' records the
 * money is read from, the proposal filed or sent again and its standing.
 */
export const RAISE_RUN_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/runs' },
  { method: 'GET', path: '/api/accounts/:record/vendors/:vendor/handover' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/versions' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  { method: 'PUT', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  { method: 'POST', path: '/api/accounts/:record/proposals' },
  ...UPKEEP_CALLS
]);

/**
 * What paying an approved payroll run asks of the page: the records and runs read, the vaults' records read and filed,
 * and the proposal's standing. The wallet sends the plan's payments and merges itself.
 */
export const PAY_RUN_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/versions' },
  { method: 'GET', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  { method: 'PUT', path: '/api/accounts/:record/vaults/:vault/records/:kind/:version' },
  ...UPKEEP_CALLS
]);

/**
 * What withdrawing a proposal reads and writes: the records, the proposal's standing, and the proposal closed in the
 * records once the chain closed it, or marked withdrawn there when the chain never held it.
 */
export const WITHDRAW_PROPOSAL_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  FEE_SPONSORED,
  { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/cancel' },
  { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/closed' }
]);

/** Removing a signer: what changing the approvals needed calls, and once carried out what changing each vault's secret calls. */
export const REMOVE_SIGNER_CALLS: readonly CallRoute[] = once([
  ...CHANGE_THRESHOLD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/carried' }
]);

/**
 * Changing the vault secrets after a removal: the records, the secret run raised, sent and read, the secret
 * and copies written, the proposal marked carried out, the vault's records, and the upkeep.
 */
export const ROTATE_VAULT_SECRETS_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/proposals' },
  ...UPKEEP_CALLS
]);

/**
 * What admitting a signer seated by address reads and writes: the company, roster and proposals read, and the roster
 * filed with the person in it, in one call.
 */
export const ADMIT_SIGNER_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/signers/:signer/admit' },
  ...UPKEEP_CALLS.filter((u) => !COMPANY_RECORD_CALLS.some((c) => c.method === u.method && c.path === u.path))
]);

/**
 * What admitting a person or a vendor reads and writes: the records, people, invitations and the handover read, and
 * the record filed active in one call.
 */
export const ADMIT_PERSON_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'GET', path: '/api/accounts/:record/employees/:employee/handover' },
  { method: 'POST', path: '/api/accounts/:record/employees/:employee/admit' },
  { method: 'GET', path: '/api/accounts/:record/vendors/:vendor/handover' },
  { method: 'POST', path: '/api/accounts/:record/vendors/:vendor/admit' },
  ...UPKEEP_CALLS.filter(
    (u) =>
      !COMPANY_RECORD_CALLS.some((c) => c.method === u.method && c.path === u.path) &&
      !(u.method === 'GET' && u.path === '/api/accounts/:record/employees/:employee/handover')
  )
]);

/**
 * What changing a person or a vendor reads and writes: the records, people, runs and proposals read, and the next
 * version of the record filed in one call.
 */
export const CHANGE_PERSON_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/people/:person/status' },
  { method: 'POST', path: '/api/accounts/:record/people/:person/details' },
  { method: 'PUT', path: '/api/accounts/:record/records/:kind/:id/:version' },
  ...UPKEEP_CALLS.filter((u) => !COMPANY_RECORD_CALLS.some((c) => c.method === u.method && c.path === u.path))
]);

/**
 * What filing the company's choice of service, or of where its payments are proved, reads and writes: the choice's
 * versions already filed, and the next one filed in one call and entered.
 */
export const CHOOSE_COMPANY_SERVICE_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'PUT', path: '/api/accounts/:record/records/:kind/:id/:version' },
  ...UPKEEP_CALLS.filter((u) => !COMPANY_RECORD_CALLS.some((c) => c.method === u.method && c.path === u.path))
]);

/**
 * What giving or taking away a read grant reads and writes: the grants already filed, the next version filed and entered,
 * and the readers handed to the service once the change is in force.
 */
export const GRANT_READ_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'PUT', path: '/api/accounts/:record/records/:kind/:id/:version' },
  { method: 'POST', path: '/api/accounts/:record/readers' },
  ...UPKEEP_CALLS
]);

/**
 * Changing a signer's role: the seat's removal, then the person's invitation by address at the new role.
 */
export const CHANGE_ROLE_CALLS: readonly CallRoute[] = once([...REMOVE_SIGNER_CALLS, ...INVITE_CALLS]);

/**
 * What a reader's wallet reads to believe the read grants in force: the view's reads and the grants' versions. Nothing
 * is written or sent.
 */
export const READER_KEYS_CALLS: readonly CallRoute[] = once([
  ...VIEW_READS,
  { method: 'GET', path: '/api/accounts/:record/records/:kind/:id/versions' }
]);

/** The upkeep's routes a list built on the company's records does not already name. */
const UPKEEP_BEYOND_RECORDS: readonly CallRoute[] = UPKEEP_CALLS.filter(
  (u) => !COMPANY_RECORD_CALLS.some((c) => c.method === u.method && c.path === u.path)
);

/**
 * What withdrawing a person waiting for a seat reads and writes: the records, and the one withdrawal signed by this
 * seat. The chain's proposals are read by the wallet itself, never asked of the service.
 */
export const WITHDRAW_WAITING_SIGNER_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/signers/:signer/withdraw' },
  ...UPKEEP_BEYOND_RECORDS
]);

/**
 * What sending a signer's invitation again reads and writes: the seat and the proposal that seated the person are read,
 * and the new invitation is filed.
 */
export const REISSUE_INVITATION_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/invites' },
  ...UPKEEP_BEYOND_RECORDS
]);

/**
 * What taking a re-issued invitation reads: the records and the re-issued offer. It writes nothing but the seat's
 * registry entry, whose fee our service pays.
 */
export const TAKE_REISSUE_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'GET', path: '/api/invites/:invitation/offer' },
  FEE_SPONSORED
]);

/** What a signer invited by address reads and writes to take the seat; the registry entry's fee is ours and handed back. */
export const SEAT_INVITED_CALLS: readonly CallRoute[] = once([
  { method: 'GET', path: '/api/invites/:invitation/offer' },
  { method: 'POST', path: '/api/invites/:invitation/seats-named', reads: true },
  { method: 'POST', path: '/api/invites/:invitation/accept-signer' },
  FEE_SPONSORED
]);

/**
 * What adding a signer from their code reads and writes: the seat read, the invitation filed, and the person's
 * request for a seat filed under it, sealed to the company.
 */
export const ADD_SIGNER_BY_CODE_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/invites' },
  { method: 'POST', path: '/api/invites/:invitation/accept-signer' },
  ...UPKEEP_BEYOND_RECORDS
]);

/**
 * What proposing the seat of a person waiting reads and writes: the records, runs and roster read, the proposal
 * raised with this seat's approval, and the person admitted once the chain holds their seat.
 */
export const RAISE_WAITING_SIGNER_CALLS: readonly CallRoute[] = once([
  ...COMPANY_RECORD_CALLS,
  { method: 'POST', path: '/api/accounts/:record/proposals' },
  { method: 'POST', path: '/api/accounts/:record/signers/:signer/admit' },
  ...UPKEEP_BEYOND_RECORDS
]);
