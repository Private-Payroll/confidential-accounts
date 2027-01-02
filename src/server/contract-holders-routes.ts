/**
 * Who holds the company's contracts on the chain, and the routes that keep the signatures on a change of who holds
 * them.
 */
import express from 'express';
import { whyNotInstallable } from 'midnight-identity/profile/request';
import { ANOTHER_REQUEST_HOLDS_IT } from 'vaults-core/core/another-request-holds-it.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type ContractOwingAChange, contractsOwingAChange } from 'vaults-core/midnight/committee-change.js';
import { authorityView, type ContractAuthorityView } from 'vaults-core/midnight/company-authority.js';
import type { AuthorityRead } from 'vaults-core/midnight/ledger.js';
import { type Committee, sameCommittee } from 'vaults-core/midnight/vault-committee.js';
import { z } from 'zod';

import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { aGivenSignatureCounts, committeeSignaturesKept, NONE_COUNTS } from './committee-signatures-kept.js';
import { type CompanyVaultReads, fold, HEX64 } from './company-vault-reads-and-sends.js';
import type { CompanyVaultDeps } from './company-vaults.js';
import { companyScopeOf } from './request-scope.js';
import { claimed } from './send-claims.js';
import { changesKeptFor, superAdminChangeRoutes } from './super-admin-changes-kept.js';

const ANOTHER_REQUEST =
  'another request is changing who holds this contract right now, so nothing was kept or sent. Try again in a moment.';

/** The routes that say who holds the company's contracts and keep the signatures on a change of it: none sends one. */
export function contractHoldersRoutes(r: express.Router, reads: CompanyVaultReads): void {
  const {
    deps,
    guard,
    accountOf,
    NO_COMPANY,
    accountCommittee,
    companyOf,
    authorityOf,
    listedVaults,
    contractOf,
    superAdminOrMemberHere
  } = reads;

  /* ---- who holds the company's rules ---- */

  /*
   * Every contract of the company, which is its account and each vault the account lists, with who holds each on the
   * chain now. When the list of vaults could not be read, this answers the request itself and returns null.
   */
  const companyContracts = async (companyAddress: Hex, res: express.Response) => {
    const listed = await listedVaults(companyAddress);
    if (listed.of === 'unread') {
      res.status(503).json({
        nothingWasSent: true,
        error: `the chain could not be asked which vaults the company has (${listed.why}). Try again in a minute.`
      });
      return null;
    }
    const out: { contract: 'account' | 'vault'; read: AuthorityRead }[] = [
      { contract: 'account', read: await authorityOf(companyAddress) }
    ];
    for (const v of listed.addresses) out.push({ contract: 'vault', read: await authorityOf(v as Hex) });
    return out;
  };

  /**
   * Whether the settings screen offers a change, and the sentence beside it. Both come from the same list the change
   * screen is built from.
   */
  const changeOffered = (committee: Committee | null, owed: readonly ContractOwingAChange[]) => {
    if (committee === null) {
      return {
        possible: false,
        why: "No committee holds this company's account on the chain yet, so there is nothing to change its vaults to."
      };
    }
    const vaultsBehind = owed.filter((c) => c.contract === 'vault').length;
    if (owed.length === 0) {
      return {
        possible: false,
        why:
          'No change is waiting. Every contract listed above that could be read is held by the committee that holds ' +
          "the company's account."
      };
    }
    return {
      possible: true,
      why:
        `${vaultsBehind} vault${vaultsBehind === 1 ? ' is' : 's are'} still held by the super admins from before they last ` +
        'changed. Until a vault is changed, the keys of the super admins who left can still change its rules. Payments ' +
        'into and out of it go on as before. The super admins who hold each one now sign the change in their own ' +
        'wallets, and once enough have signed, one of their wallets sends it.'
    };
  };

  r.get('/api/accounts/:id/authority', ...guard, async (_req, res) => {
    const account = await accountOf(res);
    const { company, committee, why } = await accountCommittee(companyOf(res), account);
    const contracts: ContractAuthorityView[] = [];
    const listed = company === null ? [] : await companyContracts(company.address, res);
    if (listed === null) return;
    for (const c of listed) contracts.push(authorityView(c.contract, c.read, committee));
    res.json({
      company: company === null ? null : { address: company.address, label: account.companyLabel ?? null },
      committee,
      why,
      contracts,
      change: changeOffered(
        committee,
        company === null || committee === null ? [] : contractsOwingAChange(listed, committee).owed
      )
    });
  });

  /* ---- a change of who holds the company's contracts ---- */

  /*
   * The signatures kept, and who may use the routes below: a member, or a super admin whose signed request
   * `superAdminOrMember` lets in.
   */
  const { keptFor, keep } = committeeSignaturesKept(deps);
  /*
   * For a vault, which of the other committees kept for it can still be installed: only the one that holds the account
   * on the chain now.
   */
  const sendableFor = async (
    contract: 'account' | 'vault',
    companyAddress: Hex
  ): Promise<((c: Committee) => boolean) | undefined> => {
    const accountNow = contract === 'vault' ? await authorityOf(companyAddress) : null;
    if (accountNow?.state !== 'read') return undefined;
    const held: Committee = {
      committee: accountNow.authority.committee.map((k) => ({ tag: k.tag, value: k.value })),
      threshold: accountNow.authority.threshold
    };
    return (c) => sameCommittee(c, held);
  };
  const superAdmins = [deps.signedIn, express.json({ limit: '4mb' }), superAdminOrMemberHere];

  /* One request at a time per contract, across every copy of this service: two devices at once would read the same
   * signatures, and one overwrite the other's. The second is told that another request is under way. */
  const oneAtATime = async (
    scope: CompanyWriteScopeOf,
    address: string,
    work: () => Promise<void>
  ): Promise<'done' | 'held'> => {
    const claim = await claimed(deps.store.at(scope), `committee ${fold(address)}`);
    if (claim === null) return 'held';
    try {
      await work();
      return 'done';
    } finally {
      await claim.release();
    }
  };
  superAdminChangeRoutes(r, { superAdmins, store: deps.store, company: deps.company, authorityOf });

  /*
   * The vaults not held by the committee that holds the company's account, read from the chain each time. Nothing is
   * taken from a change still in progress.
   */
  r.get('/api/accounts/:id/committee-change', ...superAdmins, async (_req, res) => {
    const account = await accountOf(res);
    const scope = companyScopeOf(res);
    const { company, committee, why } = await accountCommittee(companyOf(res), account);
    if (company === null || committee === null) {
      res.json({
        company: company?.address ?? null,
        label: account.companyLabel ?? null,
        to: null,
        why,
        contracts: [],
        notChangeable: []
      });
      return;
    }
    const contracts = await companyContracts(company.address, res);
    if (contracts === null) return;
    const { owed, notChangeable } = contractsOwingAChange(contracts, committee);
    res.json({
      company: company.address,
      /* The company's label, from the same record as the address: what the signer's wallet derives its key from. */
      label: account.companyLabel ?? null,
      to: committee,
      why: null,
      contracts: await Promise.all(
        owed.map(async (c) => ({
          contract: c.contract,
          address: c.address,
          counter: c.counter.toString(),
          now: c.now,
          signedIndexes: (await keptFor(scope, c.address, c.counter, committee)).map((x) => x.index),
          required: c.now.threshold
        }))
      ),
      notChangeable
    });
  });

  const KEY = z.object({ tag: z.string().min(1).max(32), value: z.string().regex(/^[0-9a-f]{1,256}$/u) }).strict();
  const TO = z.object({ committee: z.array(KEY).min(1).max(64), threshold: z.number().int() }).strict();

  /* Keeps signatures on changes of who holds contracts, each only when it verifies under the contract's committee on
   * the chain, at its counter there. Nothing is kept unless this request gave at least one such. Nothing is sent. */
  r.post('/api/accounts/:id/committee-change/signatures', ...superAdmins, async (req, res) => {
    const body = z
      .object({
        to: TO,
        signatures: z
          .array(
            z
              .object({
                address: z.string().regex(HEX64),
                counter: z.string().regex(/^[0-9]{1,20}$/u),
                index: z.number().int().min(0).max(1023),
                signature: KEY
              })
              .strict()
          )
          .min(1)
          .max(64)
      })
      .strict()
      .safeParse(req.body);
    if (!body.success) {
      res.status(400).json({
        nothingWasSent: true,
        error: "these are not signatures on a change of a contract's committee. Nothing was kept or sent."
      });
      return;
    }
    const to: Committee = body.data.to;
    const notInstallable = whyNotInstallable(to);
    if (notInstallable !== null) {
      res.status(409).json({
        nothingWasSent: true,
        error: `these signatures are on a committee that cannot be installed: ${notInstallable} Nothing was kept or sent.`
      });
      return;
    }
    const account = await accountOf(res);
    const scope = companyScopeOf(res);
    const company = await deps.company(account.id);
    if (company === null) {
      res.status(409).json({ nothingWasSent: true, error: `${NO_COMPANY} Nothing was kept or sent.` });
      return;
    }
    const assemble = deps.committeeChange;
    if (assemble === undefined) {
      res.status(503).json({
        nothingWasSent: true,
        error: 'this deployment does not check committee changes, so nothing was kept.'
      });
      return;
    }
    const results: Record<string, unknown>[] = [];
    const byAddress = new Map<string, typeof body.data.signatures>();
    for (const sig of body.data.signatures) byAddress.set(sig.address, [...(byAddress.get(sig.address) ?? []), sig]);
    for (const [address, given] of byAddress) {
      const turn = await oneAtATime(scope, address, async () => {
        const which = await contractOf(company.address, address);
        if (typeof which === 'string') {
          results.push({ address, state: 'refused', nothingWasSent: true, error: which });
          return;
        }
        const read = await authorityOf(address as Hex);
        if (read.state !== 'read') {
          results.push({
            address,
            state: 'refused',
            nothingWasSent: true,
            error: `the chain could not be asked who holds ${which.label} (${read.why}).`
          });
          return;
        }
        if (given.some((g) => g.counter !== read.authority.counter.toString())) {
          results.push({
            address,
            state: 'refused',
            nothingWasSent: true,
            error: `${which.label} has been changed since these signatures were made, so they no longer count. Sign again.`
          });
          return;
        }
        const places = given.map((g) => ({ index: g.index, signature: g.signature }));
        let assembled: Awaited<ReturnType<NonNullable<CompanyVaultDeps['committeeChange']>>>;
        try {
          assembled = await assemble({
            read,
            to,
            label: which.label,
            signatures: [...(await keptFor(scope, address, read.authority.counter, to)), ...places]
          });
        } catch (e) {
          results.push({
            address,
            state: 'refused',
            nothingWasSent: true,
            error: messageOf(e)
          });
          return;
        }
        if (!aGivenSignatureCounts(places, assembled.counted)) {
          results.push({ address, state: 'refused', nothingWasSent: true, error: NONE_COUNTS });
          return;
        }
        await keep(
          scope,
          address,
          read.authority.counter,
          to,
          assembled.counted,
          await sendableFor(which.contract, company.address)
        );
        results.push({
          address,
          state: 'kept',
          have: assembled.have,
          required: assembled.required,
          indexesSigned: assembled.indexesSigned
        });
      });
      if (turn === 'held') {
        results.push({
          address,
          state: 'refused',
          nothingWasSent: true,
          error: ANOTHER_REQUEST,
          ...ANOTHER_REQUEST_HOLDS_IT
        });
      }
    }
    res.json({ results });
  });

  /* Returns every signature kept for this company's contracts. Each device counts only those that verify. */
  r.get('/api/accounts/:id/committee-change/signatures', ...superAdmins, async (_req, res) => {
    const kept = await deps.store.at(companyScopeOf(res)).read((rows) => rows.listCommitteeSignatures());
    res.json({
      signatures: kept
        .filter((k) => Array.isArray(k.proposed))
        .flatMap((k) =>
          k.proposed.flatMap((p) =>
            p.signatures.map((x) => ({
              address: k.address,
              counter: k.counter,
              index: x.index,
              signature: x.signature,
              to: p.to
            }))
          )
        ),
      changes: await changesKeptFor(deps.store, companyScopeOf(res))
    });
  });
}
