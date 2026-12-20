/*
 * Who may approve each vault's runs, counted on this wallet from the seats the chain holds and the company's directory,
 * and the open run the most removals have outrun.
 */
import {
  activeSeatsOnTheChain,
  approversFrom,
  rightsBelievedIn
} from '../../../../packages/web-shared/src/approvers-read.js';
import { governedCallServiceThrough } from '../../../../packages/web-shared/src/governed-call-through-the-view.js';
import type { ApproverRoster, SeatRights } from '../../../../src/core/vault-approvers.js';
import type { CompanyReach } from './company-reach.js';

type DirectoryReach = Pick<CompanyReach, 'roster' | 'judges' | 'accountId' | 'label' | 'account' | 'companyKeys'>;

/** Each seat's rights as the directory this wallet believes holds them, by its leaf. */
const rightsBelievedHere = async (r: DirectoryReach): Promise<ReadonlyMap<string, SeatRights>> => {
  const here = await r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster)();
  return rightsBelievedIn(here.dir.seats);
};

/** The seats the roster names active and the chain holds now: the ones the company's records have admitted. */
export const admittedSeatsHere = async (r: Pick<CompanyReach, 'roster' | 'holders'>): Promise<string[]> => {
  const [account, held] = await Promise.all([r.roster(), r.holders()]);
  return activeSeatsOnTheChain(account.signers, held.seats);
};

/** The admitted seats whose directory entry this wallet does not believe yet, so counted on no vault: each one's wallet
 * files its entry when its holder next opens the company there, or the company removes them. */
export const seatsWithNoRightsRead = async (r: DirectoryReach & Pick<CompanyReach, 'holders'>): Promise<string[]> => {
  const [admitted, rightsOf] = await Promise.all([admittedSeatsHere(r), rightsBelievedHere(r)]);
  return admitted.filter((leaf) => !rightsOf.has(leaf.toLowerCase()));
};

/** Who may approve each vault's runs (`approversFrom`, the count the page makes too), for the check that a change leaves
 * no vault unable to pay; `removals` and `o.removal` add the approvals the runs open on the chain still need. */
export const approversHere = async (
  r: Pick<
    CompanyReach,
    'roster' | 'holders' | 'builder' | 'judges' | 'accountId' | 'label' | 'account' | 'companyKeys'
  >,
  removals?: () => Promise<{ readonly removals: number; readonly run: string | null; readonly open?: string | null }>,
  o: { readonly removal?: boolean } = {}
): Promise<ApproverRoster> => {
  const [held, wide] = await Promise.all([r.holders(), r.builder.companyWide()]);
  const outrun = removals === undefined ? undefined : await removals();
  return approversFrom({
    held,
    companyWide: wide,
    rights: await rightsBelievedHere(r),
    ...(outrun === undefined ? {} : { outrun }),
    ...(o.removal === true ? { removal: true } : {})
  });
};

/** The run open on the chain that the most removals have outrun, and how many; `open` is one open run whether or not
 * any removal has outrun it, named as the company's records name it or else by its chain identity. */
export const runsOutrunHere = async (
  r: CompanyReach
): Promise<{ readonly removals: number; readonly run: string | null; readonly open: string | null }> => {
  const runs = await r.builder.runsOutrun({ account: r.account, indexer: r.chain.indexer });
  let most: { removals: number; chainId: string | null } = { removals: 0, chainId: null };
  for (const [chainId, removals] of Object.entries(runs))
    if (removals > most.removals) most = { removals, chainId: chainId.toLowerCase() };
  const first =
    Object.keys(runs)
      .map((x) => x.toLowerCase())
      .sort()[0] ?? null;
  if (most.chainId === null && first === null) return { removals: 0, run: null, open: null };
  const listed = await governedCallServiceThrough(r.stepView).sealedProposals!(r.accountId).catch(
    () => [] as readonly { id: string; chainId: string }[]
  );
  const nameOf = (chainId: string): string => {
    const named = (listed as readonly { id: string; chainId: string }[]).find(
      (p) => String(p.chainId).toLowerCase() === chainId
    );
    return named === undefined ? chainId : `${named.id} (${chainId})`;
  };
  const open = nameOf(most.chainId ?? first!);
  return { removals: most.removals, run: most.chainId === null ? null : nameOf(most.chainId), open };
};
