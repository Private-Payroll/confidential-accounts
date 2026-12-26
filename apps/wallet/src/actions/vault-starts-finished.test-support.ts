/* Carries each vault whose adoption waits for approvals on to the end of its start, on the count harness's company. */
// First: it registers the mocks, and what is loaded before them keeps the real modules.
import './company-harness.test-support.js';

import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';

import { type Company, runIntent, STARTS_HELD } from './company-harness.test-support.js';

const { adoptionsOpenOnTheChain, first, second, keptNow, vaultStateOnTheChain } = STARTS_HELD;

const STATE_ASKED = /^query \(\$address: HexEncoded!\) \{ contract\(address: \$address\) \{ state \} \}$/u;
const jsonOf = (body: unknown): unknown => {
  if (typeof body !== 'string') return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};
/** The indexer as a wallet reads a contract's state at it over HTTP: each vault the test's chain holds. Every other fetch goes to `before`. */
export const withVaultStatesOnTheChain = (before: typeof fetch): typeof fetch =>
  (async (url: string | URL | Request, init?: RequestInit) => {
    const asked = jsonOf(init?.body);
    const query = bodyField(asked, 'query');
    if (typeof query !== 'string' || !STATE_ASKED.test(query)) return before(url, init);
    const state = await vaultStateOnTheChain(bodyString(bodyField(asked, 'variables'), 'address'));
    return new Response(JSON.stringify({ data: { contract: state === null ? null : { state } } }), {
      headers: { 'content-type': 'application/json' }
    });
  }) as typeof fetch;

/* The company's proposals the service holds that were not among `before`, as the second seat's approval names them. */
const proposalsFiledSince = async (company: Company, before: ReadonlySet<string>): Promise<string> => {
  const now = (await keptNow.at(company.fields.record).read((reads) => reads.listProposals()))
    .map((p) => String(p.id))
    .filter((id) => !before.has(id));
  if (now.length !== 1) throw new Error(`the start filed ${now.length} proposals, not one`);
  return now[0]!;
};
const proposalsNow = async (company: Company): Promise<ReadonlySet<string>> =>
  new Set((await keptNow.at(company.fields.record).read((reads) => reads.listProposals())).map((p) => String(p.id)));

/* The start of `vault` carried on to its end, from its adoption raised as `adoption`. */
const startFinished = async (company: Company, vault: string, adoption: string): Promise<void> => {
  const approve = async (kind: string, proposal: string) => {
    const done = await runIntent(
      'approve-proposal',
      { name: 'approve-proposal', fields: { ...company.fields, kind, vault, proposal } },
      company,
      second
    );
    if (done.told['state'] !== 'carried-out')
      throw new Error(`the ${kind} approved was ${JSON.stringify(done.told)}, not carried out`);
  };
  await approve('adopt-vault', adoption);
  const before = await proposalsNow(company);
  const raised = await runIntent(
    'create-vault',
    { name: 'create-vault', fields: { ...company.fields, vault } },
    company,
    first
  );
  if (raised.told['round'] !== 'first-secret')
    throw new Error(
      `the vault ${vault} was left at ${JSON.stringify(raised.told)}, not waiting for its first secret's approvals`
    );
  await approve('vault-secret', await proposalsFiledSince(company, before));
};

/** Finishes the start of every vault of `company` whose adoption the chain holds open, each signer from their own wallet. */
export const vaultStartsFinished = async (company: Company): Promise<void> => {
  const filed = await keptNow.at(company.fields.record).read((reads) => reads.listProposals());
  const before = globalThis.fetch;
  globalThis.fetch = withVaultStatesOnTheChain(before);
  try {
    for (const { id, vault } of adoptionsOpenOnTheChain()) {
      const proposal = filed.find((p) => String(p.chainId).toLowerCase() === id);
      if (proposal !== undefined) await startFinished(company, vault, String(proposal.id));
    }
  } finally {
    globalThis.fetch = before;
  }
};
