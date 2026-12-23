/** Who holds the company's contracts on the chain, and the routes a change of who holds them is signed, kept and sent by. */
import express from 'express';
import { joinedBy, superAdminChangeBytes } from 'midnight-identity/profile/committee-sign';
import { whyNotInstallable } from 'midnight-identity/profile/request';
import { ANOTHER_REQUEST_HOLDS_IT } from 'vaults-core/core/another-request-holds-it.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { saysNothingWasSent } from 'vaults-core/core/jobs.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type ContractOwingAChange, contractsOwingAChange } from 'vaults-core/midnight/committee-change.js';
import { authorityView, type ContractAuthorityView } from 'vaults-core/midnight/company-authority.js';
import type { AuthorityRead } from 'vaults-core/midnight/ledger.js';
import { type Committee, sameCommittee } from 'vaults-core/midnight/vault-committee.js';
import { z } from 'zod';

import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { refusalForCommitteeChange } from '../wiring/deploy-and-handover-submission.js';
import { aGivenSignatureCounts, committeeSignaturesKept, NONE_COUNTS } from './committee-signatures-kept.js';
import { type CompanyVaultReads, fold, HEX64 } from './company-vault-reads-and-sends.js';
import type { CompanyVaultDeps } from './company-vaults.js';
import { companyScopeOf } from './request-scope.js';
import { answerHeld, type Claim, claimed } from './send-claims.js';
import { changesKeptFor, CONTRACTS_A_CHANGE_NAMES, superAdminChangeRoutes } from './super-admin-changes-kept.js';
import { superAdminOrMember, theLedgersCheck } from './super-admin-guard.js';

const ANOTHER_REQUEST =
  'another request is changing who holds this contract right now, so nothing was kept or sent. Try again in a moment.';

/** The routes that say who holds the company's contracts and carry a change of it. */
export function contractHoldersRoutes(r: express.Router, reads: CompanyVaultReads): void {
  const { deps, now, guard, accountOf, NO_COMPANY, accountCommittee, authorityOf, HANDOVER_LIFETIME_MS } = reads;

  /* ---- who holds the company's rules ---- */

  /* Who holds each seat is not answered here: a device names each committee key from the seats it believes. */
  const NO_HOLDERS: ReadonlyMap<string, string> = new Map();

  /*
   * Every vault the company's account lists on the chain, the only thing that makes a vault the company's here (never a
   * deployer's pin or this service's records). Empty when the chain could not be asked.
   */
  const listedVaults = async (companyAddress: Hex): Promise<string[]> => {
    if (deps.chain.accountVaults === undefined) return [];
    try {
      return [...new Set((await deps.chain.accountVaults(companyAddress)).map(fold))].filter(
        (v) => HEX64.test(v) && v !== fold(companyAddress)
      );
    } catch {
      return []; /* a vault this read cannot list is refused by `contractOf` and left off the view; nothing is kept or sent for it */
    }
  };

  /* Every contract of the company, the account and each vault it lists, with who holds each on the chain now. */
  const companyContracts = async (_account: SealedAccount, companyAddress: Hex) => {
    const out: { contract: 'account' | 'vault'; read: AuthorityRead; bornHeld: boolean }[] = [
      { contract: 'account', read: await authorityOf(companyAddress), bornHeld: true }
    ];
    for (const v of await listedVaults(companyAddress))
      out.push({ contract: 'vault', read: await authorityOf(v as Hex), bornHeld: true });
    return out;
  };

  /** Whether the settings screen offers a change, and the sentence beside it, from the list the change view is built from. */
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
        'wallets, and once enough have signed, a device sends it.'
    };
  };

  r.get('/api/accounts/:id/authority', ...guard, async (_req, res) => {
    const account = await accountOf(res);
    const { company, committee, why } = await accountCommittee(account);
    const serviceKey = deps.account.temporaryKey ?? null;
    const contracts: ContractAuthorityView[] = [];
    const listed = company === null ? [] : await companyContracts(account, company.address);
    for (const c of listed) contracts.push(authorityView(c.contract, c.read, committee, NO_HOLDERS, serviceKey));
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
   * **THE SIGNATURES KEPT, AND WHO MAY USE THE FOUR ROUTES BELOW**: a member, or
   * a super admin whose signed request `superAdminOrMember` lets in.
   */
  const { keptRecord, keptFor, keep } = committeeSignaturesKept(deps);
  /* For a vault, which other committees kept for it can still be sent: only the one the account holds on the chain now. */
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
  const superAdmins = [
    deps.signedIn,
    express.json({ limit: '4mb' }),
    superAdminOrMember({
      member: deps.member,
      store: deps.store,
      companyAddress: async (id) => (await deps.company(id))?.address ?? null,
      authorityOf
    })
  ];

  /* Which of this company's contracts an address is, read from the chain: the account, or a vault the account lists. */
  const contractOf = async (
    companyAddress: string,
    address: string
  ): Promise<{ contract: 'account' | 'vault'; label: string } | string> => {
    if (fold(address) === fold(companyAddress)) return { contract: 'account', label: "the company's account" };
    return (await listedVaults(companyAddress as Hex)).includes(fold(address))
      ? { contract: 'vault', label: `vault ${address}` }
      : "this company has no contract at that address: the company's account does not list a vault there on the chain.";
  };

  /*
   * One request at a time per contract, on any instance: two devices asking at once would otherwise both read the same
   * signatures and both send, so a second is answered as held while the first holds the contract's claim.
   */
  const oneAtATime = async (
    scope: CompanyWriteScopeOf,
    address: string,
    work: (renewed: Claim['renewed']) => Promise<void>
  ): Promise<'done' | 'held'> => {
    const claim = await claimed(deps.store.at(scope), `committee ${fold(address)}`);
    if (claim === null) return 'held';
    try {
      await work(claim.renewed);
      return 'done';
    } finally {
      await claim.release();
    }
  };
  superAdminChangeRoutes(r, { superAdmins, store: deps.store, company: deps.company, authorityOf });

  /*
   * The vaults not held by the committee holding the company's account, read from the chain each time; nothing taken
   * from a change in progress is offered.
   */
  r.get('/api/accounts/:id/committee-change', ...superAdmins, async (_req, res) => {
    const account = await accountOf(res);
    const scope = companyScopeOf(res);
    const { company, committee, why } = await accountCommittee(account);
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
    const { owed, notChangeable } = contractsOwingAChange(await companyContracts(account, company.address), committee);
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
  const PLACE = z.object({ index: z.number().int().min(0).max(1023), signature: KEY }).strict();

  /*
   * Signatures on contracts' committee updates kept: only those that verify under the committee holding each on the
   * chain, at its counter, and only when one this request gave is among them. Nothing is sent.
   */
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
        error: 'this deployment does not check or send committee changes, so nothing was kept.'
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
          undefined,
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

  /* **EVERY SIGNATURE KEPT FOR THIS COMPANY'S CONTRACTS, HANDED BACK**, for each device to count only where it verifies. */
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

  const CHANGE = z
    .object({
      company: z.string().min(1).max(256),
      salt: z.string().regex(HEX64),
      change: z
        .object({
          kind: z.literal('super-admins'),
          from: TO,
          committee: z.array(KEY).min(1).max(64),
          threshold: z.number().int(),
          contracts: CONTRACTS_A_CHANGE_NAMES
        })
        .strict(),
      joined: z.array(z.object({ key: KEY, signature: z.string().regex(/^[0-9a-f]{128}$/u) }).strict()).max(64)
    })
    .strict();

  /* The keys an update puts on a contract that did not sign the change with their own key. */
  const unsignedJoins = async (
    change: z.infer<typeof CHANGE>,
    company: NonNullable<Awaited<ReturnType<CompanyVaultDeps['company']>>>,
    read: Extract<AuthorityRead, { state: 'read' }>,
    to: Committee
  ) => {
    const L = await theLedgersCheck();
    const bytes = superAdminChangeBytes(change.company, company.address, change.salt, change.change);
    const holders = read.authority.committee;
    const joins = to.committee.filter(
      (k) => !holders.some((h) => fold(h.tag) === fold(k.tag) && fold(h.value) === fold(k.value))
    );
    const unsigned = joins.filter(
      (k) =>
        !change.joined.some(
          (j) =>
            fold(j.key.tag) === fold(k.tag) && fold(j.key.value) === fold(k.value) && joinedBy(L, bytes, k, j.signature)
        )
    );
    return unsigned;
  };

  /* Whether the company's account holds `to` on the chain at a counter past the one the change was raised at. */
  const accountHoldsItPast = async (
    company: NonNullable<Awaited<ReturnType<CompanyVaultDeps['company']>>>,
    first: z.infer<typeof CHANGE>['change']['contracts'][number],
    to: Committee
  ) => {
    const accountNow = await authorityOf(company.address);
    const current =
      accountNow.state === 'read' &&
      accountNow.authority.counter > BigInt(first.counter) &&
      sameCommittee(
        {
          committee: accountNow.authority.committee.map((k) => ({ tag: k.tag, value: k.value })),
          threshold: accountNow.authority.threshold
        },
        to
      );
    return current;
  };

  /** What a send needs once the chain would take the update: the contract, the counter read, and who asked. */
  interface UpdateToSend {
    readonly res: express.Response;
    readonly refuse: (status: number, error: string) => void;
    readonly assemble: NonNullable<CompanyVaultDeps['committeeChange']>;
    readonly account: SealedAccount;
    readonly address: string;
    readonly read: Extract<AuthorityRead, { state: 'read' }>;
    readonly to: Committee;
    readonly which: { readonly contract: 'account' | 'vault'; readonly label: string };
    readonly company: NonNullable<Awaited<ReturnType<CompanyVaultDeps['company']>>>;
    readonly given: readonly z.infer<typeof PLACE>[];
    readonly renewed: Claim['renewed'];
  }

  /* The update assembled from the signatures kept and given, kept as sent before it goes, and sent once. */
  const sendTheUpdate = async ({
    res,
    refuse,
    assemble,
    account,
    address,
    read,
    to,
    which,
    company,
    given,
    renewed
  }: UpdateToSend) => {
    const scope = companyScopeOf(res);
    const record = await keptRecord(scope, address, read.authority.counter);
    if (record?.sentAt != null && now().getTime() - Date.parse(record.sentAt) < HANDOVER_LIFETIME_MS) {
      refuse(
        409,
        `an update of ${which.label} at this counter was sent and the chain has not shown it yet, and once the first lands ` +
          'the chain refuses a second: with no fee when the first changed who holds it, after its fee when it did not. Wait for the ' +
          'first, then read the chain again.'
      );
      return;
    }
    let assembled: Awaited<ReturnType<NonNullable<CompanyVaultDeps['committeeChange']>>>;
    try {
      assembled = await assemble({
        read,
        to,
        label: which.label,
        signatures: [...(await keptFor(scope, address, read.authority.counter, to)), ...given]
      });
    } catch (e) {
      refuse(409, messageOf(e));
      return;
    }
    if (assembled.proven === null) {
      if (aGivenSignatureCounts(given, assembled.counted))
        await keep(
          scope,
          address,
          read.authority.counter,
          to,
          assembled.counted,
          undefined,
          await sendableFor(which.contract, company.address)
        );
      refuse(
        409,
        `${assembled.have} of the ${assembled.required} signatures the committee holding ${which.label} on the chain needs ` +
          'verify, and the chain refuses an update short of that before it takes it.'
      );
      return;
    }
    /* Marked sent before it goes, so a second request, here or in another process, is refused rather than paid. */
    await keep(scope, address, read.authority.counter, to, assembled.counted, now().toISOString());
    try {
      const sent = await deps.ledger.sendVault!(
        account.id,
        `changing the committee holding ${which.label}`,
        'proven-moving-nothing',
        assembled.proven,
        (tx) => refusalForCommitteeChange(tx, { address, to, onChain: read.authority, contract: which.contract }),
        deps.readers.proven,
        { started: renewed }
      );
      res.json({ state: 'sent', txRef: sent.ref, have: assembled.have, required: assembled.required });
    } catch (e) {
      const nothing = saysNothingWasSent(e);
      /* Only a refusal that says nothing was sent frees the counter for another send; one that may have landed does not. */
      if (nothing) await keep(scope, address, read.authority.counter, to, assembled.counted, null);
      res.status(nothing ? 422 : 502).json({ nothingWasSent: nothing, error: messageOf(e) });
    }
  };

  /*
   * One contract's update sent on a device's request, only when the chain would take it, once per counter, and only
   * once the signatures that verify reach the threshold of the committee holding it, read before any fee is paid.
   */
  r.post('/api/accounts/:id/committee-change/send', ...superAdmins, async (req, res) => {
    const body = z
      .object({
        address: z.string().regex(HEX64),
        counter: z.string().regex(/^[0-9]{1,20}$/u),
        to: TO,
        signatures: z.array(PLACE).max(64).optional(),
        change: CHANGE.optional()
      })
      .strict()
      .safeParse(req.body);
    if (!body.success) {
      res.status(400).json({
        nothingWasSent: true,
        error: "this is not a request to send one contract's committee update. Nothing was sent."
      });
      return;
    }
    const { address, change } = body.data;
    const to: Committee = body.data.to;
    const refuse = (status: number, error: string) => {
      res.status(status).json({ nothingWasSent: true, error: `${error} Nothing was sent.` });
    };
    const notInstallable = whyNotInstallable(to);
    if (notInstallable !== null) {
      refuse(409, `the committee asked for cannot be installed: ${notInstallable}`);
      return;
    }
    const account = await accountOf(res);
    const company = await deps.company(account.id);
    if (company === null) {
      refuse(409, NO_COMPANY);
      return;
    }
    const assemble = deps.committeeChange;
    if (assemble === undefined || typeof deps.ledger.sendVault !== 'function') {
      res
        .status(503)
        .json({ nothingWasSent: true, error: 'this deployment does not send committee changes, so nothing was sent.' });
      return;
    }
    const turn = await oneAtATime(companyScopeOf(res), address, async (renewed) => {
      const which = await contractOf(company.address, address);
      if (typeof which === 'string') {
        refuse(409, which);
        return;
      }
      const read = await authorityOf(address as Hex);
      if (read.state !== 'read') {
        refuse(503, `the chain could not be asked who holds ${which.label} (${read.why}).`);
        return;
      }
      if (body.data.counter !== read.authority.counter.toString()) {
        refuse(
          409,
          `${which.label} is at counter ${read.authority.counter} on the chain, not ${body.data.counter}, so an update signed ` +
            'at that counter would be refused: after its fee when its signatures still verify under the committee holding it now, ' +
            'with no fee when they do not. Read the chain again and sign at its counter.'
        );
        return;
      }
      if (change !== undefined) {
        const installs: Committee = { committee: change.change.committee, threshold: change.change.threshold };
        if (!sameCommittee(installs, to)) {
          refuse(409, 'the committee asked for is not the one this change installs.');
          return;
        }
        const first = change.change.contracts[0]!;
        if (first.contract !== 'account' || fold(first.address) !== fold(company.address)) {
          refuse(409, "this change does not name the company's account first.");
          return;
        }
        if (!change.change.contracts.some((c) => fold(c.address) === fold(address))) {
          refuse(409, `this change does not name ${which.label}.`);
          return;
        }
        const unsigned = await unsignedJoins(change, company, read, to);
        if (unsigned.length > 0) {
          refuse(
            409,
            `${unsigned.length} key${unsigned.length === 1 ? '' : 's'} this update puts on ${which.label} ${unsigned.length === 1 ? 'has' : 'have'} ` +
              'not signed the change with its own key, so the update is not sent: a key nobody holds is never put on a contract.'
          );
          return;
        }
        if (which.contract === 'vault') {
          const current = await accountHoldsItPast(company, first, to);
          if (!current) {
            refuse(
              409,
              "the company's account does not yet hold this committee on the chain, and a vault's update is sent only once it does. " +
                "Send the account's update first."
            );
            return;
          }
        }
      } else {
        const held = await accountCommittee(account);
        if (held.committee === null || !sameCommittee(held.committee, to)) {
          refuse(
            409,
            "without a change of the super admins, a contract is changed only to the committee holding the company's " +
              'account on the chain now, and that is not the committee asked for.'
          );
          return;
        }
      }
      await sendTheUpdate({
        res,
        refuse,
        assemble,
        account,
        address,
        read,
        to,
        which,
        company,
        given: body.data.signatures ?? [],
        renewed
      });
    });
    if (turn === 'held') {
      answerHeld(res, ANOTHER_REQUEST);
    }
  });
}
