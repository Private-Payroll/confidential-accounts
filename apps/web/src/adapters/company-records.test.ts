// @vitest-environment jsdom
import { sealVendor, type VendorRecord } from 'vaults-core/core/vendor-record.js';
import { signCompanyFiling, toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { publicAmount } from 'vaults-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  filedPerson,
  kr,
  LABEL,
  load,
  MADE,
  NIGHT,
  OTHER_VK,
  payable,
  peopleAre,
  putTheStandInsBack,
  REAL_ADDRESSES,
  ROUTE,
  sealedRun,
  SEAT,
  strings,
  VK
} from './company-records.test-support.js';
import { aViewOf } from './page-view.test-support.js';

beforeEach(putTheStandInsBack);
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('opening a company', () => {
  /* RED WHEN: the name or signers are not the opened record's, or how many must approve is not what the wallet read off the chain. */
  it('opens the company with the keys saved for the person', async () => {
    const { readCompany } = await load();
    const c = await readCompany('u1', aViewOf('c1'));
    expect(c.of).toBe('open');
    if (c.of !== 'open') return;
    expect([c.name, c.signers.map((s) => s.name), c.approvalsNeeded]).toEqual([
      'Northwind',
      ['Priya', 'Sam'],
      { of: 'read', value: 2 }
    ]);
  });

  /* RED WHEN: how many must approve is read off the service's record (which says 2 here), or off the wallet's committee threshold (1), or something is shown when the wallet could not say. */
  it('says how many must approve as the wallet read it off the chain, and nothing when the wallet cannot say', async () => {
    const { readCompany } = await load();
    kr.approvals = 3;
    const read = await readCompany('u1', aViewOf('c1'));
    expect(read.of === 'open' && read.approvalsNeeded).toEqual({ of: 'read', value: 3 });
    kr.approvals = undefined;
    const unsaid = await readCompany('u1', aViewOf('c1'));
    expect(unsaid.of === 'open' && unsaid.approvalsNeeded).toEqual({ of: 'unreadable' });
  });

  it("ENTERING THE COMPANY STARTS NO ANCHOR: ITS RECORDS ARE ANCHORED AT THE END OF A SEAT ACTION IN A SIGNER'S WALLET", async () => {
    const { readCompany, readVaultName } = await load();
    expect((await readCompany('u1', aViewOf('c1'))).of).toBe('open');
    await readVaultName('u1', aViewOf('c1'), 'd1'.repeat(32));
    /* RED WHEN: opening a company starts an anchor on the page, a transaction signed with no press and listed in no window. */
    expect(kr.anchoring).toEqual([]);
  });

  /* RED WHEN: a tab with no open saved keys is not said to have no keys for the company, or one whose open keys hold none is not said to be locked; or a refusal is handed on in the service's words. */
  /* RED WHEN: a company whose roster this device does not believe is told "it did not finish", so nobody learns why it will not open. */
  it('says a roster this device does not believe as that', async () => {
    const { readCompany } = await load();
    const { RosterNotBelieved } = await import('vaults-web-shared/roster-here.js');
    const was = kr.account;
    kr.account = new RosterNotBelieved("This device does not believe the company's roster it was given (x).");
    try {
      expect(await readCompany('u1', aViewOf('c1'))).toEqual({ of: 'refused', why: 'roster-not-believed' });
    } finally {
      kr.account = was;
    }
  });

  it("writes which check of the company's signers refused, and what stopped it, to the console report, and nothing the service served", async () => {
    const { readCompany } = await load();
    const { RosterNotBelieved, ROSTER_CHECK } = await import('vaults-web-shared/roster-here.js');
    const was = kr.account;
    const warned: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      warned.push(String(line));
    });
    vi.stubEnv('VITE_DEV_ERROR_SINK', '1');
    const served = `it has no entry for the seat ${'5e'.repeat(32)}`;
    kr.account = new RosterNotBelieved(
      `This device does not believe the company's roster it was given (${served}).`,
      null,
      null,
      {
        check: ROSTER_CHECK.seatUnnamed,
        stoppedBy: ['SeatNotReadOnTheChain']
      }
    );
    try {
      expect(await readCompany('u1', aViewOf('c1'))).toEqual({ of: 'refused', why: 'roster-not-believed' });
      /* RED WHEN: the page refuses a company's signers and its console report does not say which check refused, the error's class and what stopped it. */
      expect(warned).toContain(
        "read checking the company's signers: refused at seat-unnamed (RosterNotBelieved); stopped by SeatNotReadOnTheChain"
      );
      /* RED WHEN: the console report carries the refusal's message, which can name a seat or anything else the service served. */
      expect(warned.join('\n')).not.toContain('5e'.repeat(32));
    } finally {
      kr.account = was;
      warn.mockRestore();
    }
  });

  it('says once that a company with no account on the network yet has no signers to check, and never as a refusal', async () => {
    const { readCompany } = await load();
    const { RosterNotBelieved, ROSTER_CHECK } = await import('vaults-web-shared/roster-here.js');
    const was = kr.account;
    const warned: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      warned.push(String(line));
    });
    vi.stubEnv('VITE_DEV_ERROR_SINK', '1');
    kr.account = new RosterNotBelieved('no account', null, null, { check: ROSTER_CHECK.noAccount });
    try {
      await readCompany('u1', aViewOf('c1'));
      await readCompany('u1', aViewOf('c1'));
      const said = warned.filter((l) => l.includes("checking the company's signers"));
      /* RED WHEN: a company with no account yet is logged as a refusal of its signers, or logged again at every read. */
      expect(said).toEqual([
        "read checking the company's signers: not checked, because the company has no account on the network yet"
      ]);
    } finally {
      kr.account = was;
      warn.mockRestore();
    }
  });

  it("names why the filer of the company's roster is not believed, by its code alone", async () => {
    const { readCompany } = await load();
    const { RosterNotBelieved, ROSTER_CHECK } = await import('vaults-web-shared/roster-here.js');
    const was = kr.account;
    const warned: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      warned.push(String(line));
    });
    vi.stubEnv('VITE_DEV_ERROR_SINK', '1');
    kr.account = new RosterNotBelieved(`not believed (${'5e'.repeat(32)})`, null, null, {
      check: ROSTER_CHECK.filerNotBelieved,
      because: 'no-entry'
    });
    try {
      await readCompany('u1', aViewOf('c1'));
      /* RED WHEN: a roster refused for its filer is logged without the reason's code, or with the refusal's own words. */
      expect(warned).toContain(
        "read checking the company's signers: refused at filer-not-believed (RosterNotBelieved); because no-entry"
      );
      expect(warned.join('\n')).not.toContain('5e'.repeat(32));
    } finally {
      kr.account = was;
      warn.mockRestore();
    }
  });

  it('says whether the keys are locked, not here, or refused, each apart', async () => {
    const { readCompany } = await load();
    kr.keys = false;
    kr.canOpen = false;
    expect(await readCompany('u1', aViewOf('c1'))).toEqual({ of: 'locked' });
    kr.canOpen = true;
    expect(await readCompany('u1', aViewOf('c1'))).toEqual({ of: 'no-keys-here' });
    kr.keys = true;
    kr.account = null;
    /* RED WHEN: a person whose seat is saved here, waiting for the company's key, is told the company is not set up here. */
    expect(await readCompany('u1', aViewOf('c1'))).toEqual({ of: 'refused', why: 'records-not-read-yet' });
    kr.account = {
      id: 'c1',
      name: 'Northwind',
      signers: [
        { id: 's1', name: 'Priya' },
        { id: 's2', name: 'Sam' }
      ]
    };
    kr.answers[ROUTE()] = new TypeError('fetch failed');
    expect(await readCompany('u1', aViewOf('c1'))).toEqual({ of: 'refused', why: 'unreachable' });
    kr.answers[ROUTE()] = new Error('a sentence the service wrote');
    expect(await readCompany('u1', aViewOf('c1'))).toEqual({ of: 'refused', why: 'did-not-finish' });
    kr.user = 'somebody else';
    expect(await readCompany('u1', aViewOf('c1'))).toEqual({ of: 'refused', why: 'not-signed-in' });
  });

  /* RED WHEN: opening the saved keys asks the account when this build does not know where it is, or a refusal is not handed on as a code. */
  it("opens the saved keys with the person's account, and says why when it cannot", async () => {
    const { openWithYourAccount } = await load();
    expect(await openWithYourAccount('u1')).toEqual({ of: 'done' });
    expect(kr.opened).toBe(1);
    vi.resetModules();
    vi.stubEnv('VITE_WALLET_ORIGIN', '');
    const bare = await import('./company-records.js');
    expect(await bare.openWithYourAccount('u1')).toEqual({ of: 'refused', why: 'not-set-up' });
    expect(kr.opened).toBe(1);
  });

  it('opens the saved keys with the company whose pages are open, and with none once they are left', async () => {
    const { companyPagesOpen, openWithYourAccount, readCompany } = await load();
    kr.openedWith = [];
    await openWithYourAccount('u1');
    const leave = companyPagesOpen('c1');
    await openWithYourAccount('u1');
    /* RED WHEN: the open press on a company's pages does not name that company, so its vault balances need another window. */
    expect(kr.openedWith).toEqual([undefined, 'c1']);
    leave();
    await readCompany('u1', aViewOf('c1'));
    await openWithYourAccount('u1');
    /* RED WHEN: the open press away from a company's pages names the company last read, so its key is held while it is not open. */
    expect(kr.openedWith).toEqual([undefined, 'c1', undefined]);
  });
});

describe('each read, on its own', () => {
  /* RED WHEN: one read that fails hides the reads that worked, or is handed on as nothing (an empty list) instead of unreadable. */
  it('hands on every read that worked beside one that did not', async () => {
    const { readCompany } = await load();
    kr.answers[ROUTE('/vaults')] = new Error('the chain could not be read');
    kr.answers[ROUTE('/people')] = new TypeError('fetch failed');
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open') throw new Error('not open');
    /* The vaults are the wallet's own read of the chain, whatever the service's list of them did. */
    expect([c.proposals.of, c.runs.of, c.people.of, c.vaults.of, c.invitations.of]).toEqual([
      'read',
      'read',
      'unreadable',
      'read',
      'read'
    ]);
  });

  /* RED WHEN: a run or proposal sealed under another key is shown as read, which would be plausible rubbish; or the runs failing hides the proposals. */
  it('hands on runs sealed under another key as unreadable, and still reads the proposals', async () => {
    const { readCompany } = await load();
    kr.answers[ROUTE('/runs')] = [sealedRun('run_0000000000r9', '2026-10', 'draft', [], {}, OTHER_VK)];
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open') throw new Error('not open');
    expect([c.runs.of === 'read' ? c.runs.value.map((r) => r.unread) : null, c.proposals.of]).toEqual([[true], 'read']);
  });

  /* RED WHEN: the viewing key is sent to the service on any read - the people's included, which used to carry it in its address. */
  it('sends the viewing key on no read', async () => {
    const { readCompany } = await load();
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open') throw new Error('not open');
    expect(c.people.of).toBe('read');
    expect(kr.asked.filter((p) => p.includes(VK))).toEqual([]);
    expect(kr.asked.some((p) => p.endsWith('/state') || p.includes('/state?'))).toBe(false);
  });

  /* RED WHEN: an active person is shown as paid at an address, or with a payslip key, their own wallet did not sign, or with no code at all: they must be named not payable with why, and kept off the people shown. */
  it('names an active person not payable, with why, when they are not payable at what their own wallet signed', async () => {
    const { readCompany } = await load();
    const ana = {
      id: 'emp_e1',
      name: 'Ana',
      title: 'Engineer',
      asset: NIGHT.code,
      baseAmount: 1n,
      startDate: '2026-01-01',
      status: 'active'
    };
    const good = payable(1, 'shielded');
    for (const [what, p] of [
      [
        'another address',
        { ...ana, ...good, address: { kind: 'shielded', bech32: payable(3, 'shielded').address.bech32 } }
      ],
      ['another payslip key', { ...ana, ...good, wrappingPublicKey: 'ee'.repeat(32) }],
      ['no code', { ...ana, ...good, payeeCode: null }],
      [
        'a code changed after it was signed',
        { ...ana, ...good, payeeCode: { ...good.payeeCode, person: 'usr_mallory' } }
      ],
      ['a code for another company', { ...ana, ...payable(1, 'shielded', `co_${'c2'.repeat(32)}`) }]
    ] as const) {
      kr.answers[ROUTE('/people')] = { people: [filedPerson(p, false)] };
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.peopleBelief?.of !== 'read') throw new Error(`not read: ${what}`);
      expect(c.people.of, what).toBe('unreadable');
      expect(
        c.peopleBelief.value.notPayable.map((x) => [x.person.id, x.why !== '']),
        what
      ).toEqual([['emp_e1', true]]);
    }
    kr.answers[ROUTE('/people')] = { people: [filedPerson({ ...ana, ...good }, false)] };
    const c = await readCompany('u1', aViewOf('c1'));
    expect(c.of === 'open' && c.people.of === 'read' && c.people.value.map((x) => x.id)).toEqual(['emp_e1']);
    expect(c.of === 'open' && c.peopleBelief?.of === 'read' && c.peopleBelief.value.notPayable).toEqual([]);
  });

  /* RED WHEN: a person added by an unshielded address with no claim of it their own wallet signed (or a forged one) is shown as payable. */
  it("does not show a person added by an unshielded address as payable without their wallet's signed claim of it", async () => {
    const { readCompany } = await load();
    const typed = REAL_ADDRESSES['2 unshielded']!.bech32;
    kr.answers[ROUTE('/people')] = {
      people: [
        filedPerson(
          {
            id: 'emp_e2',
            name: 'Bo',
            title: 'Designer',
            asset: NIGHT.code,
            baseAmount: 1n,
            startDate: '2026-02-01',
            status: 'active',
            invitedAddress: typed,
            ...payable(2, 'unshielded'),
            addressClaim: { kind: 'unshielded', address: typed, signature: 'ff'.repeat(64) }
          },
          false
        )
      ]
    };
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.peopleBelief?.of !== 'read') throw new Error('not read');
    expect(c.people.of).toBe('unreadable');
    expect(c.peopleBelief.value.notPayable.map((x) => [x.person.id, /claim/u.test(x.why)])).toEqual([['emp_e2', true]]);
  });

  /* RED WHEN: a person added by an unshielded address is read as payable on the page without their wallet's signed claim checked by the vault builder, or is read at all when the builder cannot check it. */
  it('checks the signed claim of a person added by an unshielded address in the vault builder, and reads no people when it cannot', async () => {
    const { readCompany } = await load();
    const typed = REAL_ADDRESSES['2 unshielded']!.bech32;
    const claim = { kind: 'unshielded', address: typed, verifyingKey: 'aa'.repeat(32), signature: 'ff'.repeat(64) };
    kr.answers[ROUTE('/people')] = {
      people: [
        filedPerson(
          {
            id: 'emp_e2',
            name: 'Bo',
            title: 'Designer',
            asset: NIGHT.code,
            baseAmount: 1n,
            startDate: '2026-02-01',
            status: 'active',
            invitedAddress: typed,
            ...payable(2, 'unshielded'),
            addressClaim: claim
          },
          false
        )
      ]
    };
    const held = await readCompany('u1', aViewOf('c1'));
    expect(held.of === 'open' && held.people.of === 'read' && held.people.value.map((p) => p.id)).toEqual(['emp_e2']);
    expect(kr.claims).toEqual([
      {
        claim,
        f: expect.objectContaining({ company: LABEL, person: 'emp_e2', payslipKey: '02'.repeat(32), address: typed })
      }
    ]);
    kr.claimAnswer = "the claim's signature is not the address's";
    const refused = await readCompany('u1', aViewOf('c1'));
    if (refused.of !== 'open' || refused.peopleBelief?.of !== 'read') throw new Error('not read');
    expect(refused.people.of).toBe('unreadable');
    expect(refused.peopleBelief.value.notPayable.map((x) => [x.person.id, x.why.includes(kr.claimAnswer!)])).toEqual([
      ['emp_e2', true]
    ]);
    kr.claimCheck = false;
    const unchecked = await readCompany('u1', aViewOf('c1'));
    expect(unchecked.of === 'open' && [unchecked.people.of, unchecked.peopleBelief?.of]).toEqual([
      'unreadable',
      'unreadable'
    ]);
  });

  /* RED WHEN: the company's read does not tell an accepted signer from a seated one by the roster and the chain, or counts a change of signers at the threshold where a stored bar is higher. */
  it('reads each signer as accepted or seated, and the approvals a change of signers needs with the vaults at that number', async () => {
    const { readCompany } = await load();
    const leaf = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
    const was = kr.account;
    kr.account = {
      id: 'c1',
      name: 'Northwind',
      signers: [
        { id: 's1', name: 'Priya', status: 'active', leafCommitment: leaf(1) },
        { id: 's2', name: 'Sam', status: 'pending', leafCommitment: leaf(2) }
      ],
      waited: [leaf(2), leaf(3)]
    };
    kr.seats = [leaf(1), leaf(2), leaf(3)];
    kr.approvals = 2;
    kr.policyBar = 3;
    kr.vaultThresholds = [{ vault: 'ab'.repeat(32), threshold: 3 }];
    const c = await readCompany('u1', aViewOf('c1'));
    kr.account = was;
    if (c.of !== 'open') throw new Error('not open');
    expect(c.signerStandings).toEqual({
      of: 'read',
      value: [
        { id: 's1', name: 'Priya', accepted: false, seatOnChain: true, you: false, entryFiled: null, leaf: leaf(1) },
        { id: 's2', name: 'Sam', accepted: true, seatOnChain: true, you: false, entryFiled: null, leaf: leaf(2) },
        /* RED WHEN: the page builds where each signer stands without the seats the roster read waits for, so a seat the network holds is left off. */
        {
          id: leaf(3),
          name: '',
          accepted: false,
          seatOnChain: true,
          you: false,
          entryFiled: null,
          leaf: leaf(3),
          waiting: true
        }
      ]
    });
    expect(c.approvalsForSigners).toEqual({
      of: 'read',
      value: { count: 3, raisedAboveTheAccount: true, vaultsAtThatNumber: ['ab'.repeat(32)], seated: 3 }
    });
    expect(c.approvalsNeeded).toEqual({ of: 'read', value: 2 });
  });

  it('marks as you the one signer whose signing key is the seat this device holds, whatever the names say, and whose entry the directory holds', async () => {
    const { readCompany } = await load();
    const leaf = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
    const was = kr.account;
    /* The founding seat saved under the name the create step gives a person with no name, and the signer signed in here named apart. */
    kr.account = {
      id: 'c1',
      name: 'Northwind',
      signers: [
        { id: 'sF', name: 'You', status: 'active', leafCommitment: leaf(1), signingPublicKey: 'b1'.repeat(32) },
        { id: 's1', name: 'Work laptop', status: 'active', leafCommitment: leaf(2), signingPublicKey: 'A1'.repeat(32) }
      ]
    };
    kr.seats = [leaf(1), leaf(2)];
    kr.entries = [leaf(1)];
    try {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.signerStandings?.of !== 'read') throw new Error('not open');
      /* RED WHEN: the signer marked as you is chosen by name, by order or by anything but the signing key of the seat this device holds. */
      expect(c.signerStandings.value.map((s) => [s.name, s.you])).toEqual([
        ['You', false],
        ['Work laptop', true]
      ]);
      /* RED WHEN: a seated signer whose entry the company's directory does not hold is not told apart from one whose entry it holds. */
      expect(c.signerStandings.value.map((s) => s.entryFiled)).toEqual([true, false]);
      kr.entries = null;
      const unread = await readCompany('u1', aViewOf('c1'));
      if (unread.of !== 'open' || unread.signerStandings?.of !== 'read') throw new Error('not open');
      /* RED WHEN: a directory this device could not read is told as an entry not filed. */
      expect(unread.signerStandings.value.map((s) => s.entryFiled)).toEqual([null, null]);
    } finally {
      kr.account = was;
    }
  });

  it('marks as you only the row with both the seat id and the signing key this device holds, never a second row carrying its key', async () => {
    const { readCompany } = await load();
    const leaf = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
    const was = kr.account;
    /* A second row a believed filer put under this device's signing key, beside this device's own seat. */
    kr.account = {
      id: 'c1',
      name: 'Northwind',
      signers: [
        { id: 'sX', name: 'Copy', status: 'pending', leafCommitment: leaf(3), signingPublicKey: 'a1'.repeat(32) },
        { id: 's1', name: 'Work laptop', status: 'active', leafCommitment: leaf(2), signingPublicKey: 'a1'.repeat(32) }
      ]
    };
    kr.seats = [leaf(2), leaf(3)];
    try {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.signerStandings?.of !== 'read') throw new Error('not open');
      /* RED WHEN: a row carrying this device's signing key under another id than this device's own seat is marked as you. */
      expect(c.signerStandings.value.map((s) => [s.id, s.you])).toEqual([
        ['sX', false],
        ['s1', true]
      ]);
    } finally {
      kr.account = was;
    }
  });

  /* RED WHEN: a record this device does not believe, or one the directory names and the service did not give, is shown as a person or left unsaid. */
  it('names the records it does not believe, and those named and not given', async () => {
    const { readCompany } = await load();
    kr.named = { person: ['emp_ghost'] };
    kr.unbelieved = ['emp_e1'];
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.peopleBelief?.of !== 'read') throw new Error('not read');
    expect([...c.peopleBelief.value.notBelieved].sort()).toEqual(['emp_e1', 'emp_ghost']);
    /* RED WHEN: people not believed are dropped from the people read and the screens lose them without a word. */
    expect(c.people.of).toBe('unreadable');
  });

  /* RED WHEN: a record filed for another company reads as a person, or hides the people that are fine; one sealed under another key reads as a person. */
  it('names a record that is not a person of this company, or one that does not open here, as refused, and hands on the people as unreadable', async () => {
    const { readCompany } = await load();
    const ana = {
      id: 'emp_e1',
      name: 'Ana',
      title: 'Engineer',
      asset: NIGHT.code,
      baseAmount: 1n,
      startDate: '2026-01-01',
      status: 'pending',
      address: null
    };
    kr.answers[ROUTE('/people')] = {
      people: [filedPerson(ana, false, VK, 'c2'), filedPerson({ ...ana, id: 'emp_e3', name: 'Cat' }, false)]
    };
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.peopleBelief?.of !== 'read') throw new Error('not read');
    expect(c.peopleBelief.value.refused.map((x) => x.id)).toEqual(['emp_e1']);
    /* RED WHEN: a refused id is listed again among those not believed. */
    expect(c.peopleBelief.value.notBelieved).toEqual([]);
    expect(c.people.of).toBe('unreadable');
    kr.answers[ROUTE('/people')] = { people: [filedPerson(ana, false, OTHER_VK)] };
    const d = await readCompany('u1', aViewOf('c1'));
    if (d.of !== 'open') throw new Error('not open');
    expect([
      d.people.of,
      d.peopleBelief?.of === 'read' && d.peopleBelief.value.refused.map((x) => x.id),
      d.runs.of
    ]).toEqual(['unreadable', ['emp_e1'], 'read']);
  });

  /* RED WHEN: a person whose record was refused is left out of the people while the people read still says it is complete. */
  it('does not call the people complete when a record was refused, even one this device lists as believed nowhere else', async () => {
    const { readCompany } = await load();
    peopleAre.answer = () => ({
      people: [],
      notBelieved: [],
      notPayable: [],
      refused: [{ id: 'emp_e1', why: 'it is filed for another company' }]
    });
    try {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.peopleBelief?.of !== 'read') throw new Error('not read');
      expect(c.people.of).toBe('unreadable');
      /* RED WHEN: the page that names the refused record is not told which it is. */
      expect(c.peopleBelief.value.refused.map((x) => x.id)).toEqual(['emp_e1']);
      expect(c.peopleBelief.value.notBelieved).toEqual([]);
    } finally {
      peopleAre.answer = null;
    }
    /* With nothing refused, left out or not payable, the same read is complete. */
    peopleAre.answer = () => ({ people: [], notBelieved: [], notPayable: [], refused: [] });
    try {
      const c = await readCompany('u1', aViewOf('c1'));
      expect(c.of === 'open' && c.people).toEqual({ of: 'read', value: [] });
    } finally {
      peopleAre.answer = null;
    }
  });

  /* RED WHEN: the vendors are not read with the belief check, or a pending vendor whose hand-over waits is shown as not yet invited-and-waiting, or a vendor the directory names and the service did not give is dropped. */
  it('reads the vendors, each with where it stands and whether a hand-over waits, and names the ones it does not believe', async () => {
    const { readCompany } = await load();
    const vendor = (id: string, name: string) => ({
      versions: [
        toCompanyWire(
          signCompanyFiling(
            sealVendor(
              {
                id,
                accountId: 'c1',
                name,
                email: null,
                network: 'stagenet',
                startDate: '2026-10-01',
                terms: { kind: 'one-off' },
                status: 'pending',
                address: null,
                wrappingPublicKey: null,
                handedOverBy: null,
                admittedBy: null,
                admittedAt: null,
                ...MADE
              } as VendorRecord,
              1,
              1,
              VK
            ),
            SEAT
          )
        )
      ]
    });
    kr.named = { vendor: ['ven_aa11aa11aa11aa11aa11', 'ven_bb22bb22bb22bb22bb22', 'ven_ghost'] };
    kr.answers[ROUTE('/records/vendor/ven_aa11aa11aa11aa11aa11/versions')] = vendor('ven_aa11aa11aa11aa11aa11', 'Vee');
    kr.answers[ROUTE('/records/vendor/ven_bb22bb22bb22bb22bb22/versions')] = vendor('ven_bb22bb22bb22bb22bb22', 'Wes');
    kr.answers[ROUTE('/vendors/ven_aa11aa11aa11aa11aa11/handover')] = { inbox: { sealed: 'x' } };
    kr.answers[ROUTE('/vendors/ven_bb22bb22bb22bb22bb22/handover')] = { inbox: null };
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.vendorsBelief?.of !== 'read') throw new Error('not read');
    /* RED WHEN: a vendor this device does not believe is dropped from the vendors read without a word. */
    expect(c.vendors?.of).toBe('unreadable');
    expect(c.vendorsBelief.value.vendors.map((v) => [v.id, v.standing, v.handedOver, v.termsKind, v.paid])).toEqual([
      ['ven_aa11aa11aa11aa11aa11', 'waiting-for-check', true, 'one-off', 'not-set-up'],
      ['ven_bb22bb22bb22bb22bb22', 'invited', false, 'one-off', 'not-set-up']
    ]);
    expect(c.vendorsBelief.value.notBelieved).toEqual(['ven_ghost']);
    expect(c.vendorsBelief.value.notPayable).toEqual([]);
    kr.named = { vendor: ['ven_aa11aa11aa11aa11aa11', 'ven_bb22bb22bb22bb22bb22'] };
    const d = await readCompany('u1', aViewOf('c1'));
    expect(d.of === 'open' && d.vendors?.of === 'read' && d.vendors.value.vendors.length).toBe(2);
  });

  /* RED WHEN: a vendor's panel cannot show what they are paid, their dates, how they are admitted or whether they will be paid; a vendor the check will not pay is left out of `rows` or not marked with why; or a vendor who is paid is marked. */
  it('reads each vendor with their terms, dates and how to admit them, and keeps one who will not be paid in the rows, marked with why', async () => {
    const { readCompany } = await load();
    const vendor = (id: string, name: string, over: Record<string, unknown>) => ({
      versions: [
        toCompanyWire(
          signCompanyFiling(
            sealVendor(
              {
                id,
                accountId: 'c1',
                name,
                email: null,
                network: 'stagenet',
                startDate: '2026-10-01',
                terms: { kind: 'one-off' },
                status: 'pending',
                address: null,
                wrappingPublicKey: null,
                handedOverBy: null,
                admittedBy: null,
                admittedAt: null,
                ...MADE,
                ...over
              } as VendorRecord,
              1,
              1,
              VK
            ),
            SEAT
          )
        )
      ]
    });
    kr.named = { vendor: ['ven_aa11aa11aa11aa11aa11', 'ven_cc33cc33cc33cc33cc33'] };
    kr.answers[ROUTE('/records/vendor/ven_aa11aa11aa11aa11aa11/versions')] = vendor('ven_aa11aa11aa11aa11aa11', 'Vee', {
      terms: { kind: 'monthly', asset: NIGHT.code, amount: 2_500_000n },
      endDate: '2026-12-31',
      invitedAddress: payable(2, 'unshielded').address.bech32
    });
    kr.answers[ROUTE('/records/vendor/ven_cc33cc33cc33cc33cc33/versions')] = vendor('ven_cc33cc33cc33cc33cc33', 'Cy', {
      status: 'active',
      admittedAt: '2026-10-02T00:00:00.000Z'
    });
    kr.answers[ROUTE('/vendors/ven_aa11aa11aa11aa11aa11/handover')] = { inbox: { sealed: 'x' } };
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.vendorsBelief?.of !== 'read') throw new Error('not read');
    const { rows, vendors, notPayable } = c.vendorsBelief.value;
    expect(rows.map((v) => [v.id, v.name, v.standing, v.notPayable !== null && v.notPayable !== ''])).toEqual([
      ['ven_cc33cc33cc33cc33cc33', 'Cy', 'active', true],
      ['ven_aa11aa11aa11aa11aa11', 'Vee', 'waiting-for-check', false]
    ]);
    expect(notPayable.map((n) => [n.vendor.id, n.why !== ''])).toEqual([['ven_cc33cc33cc33cc33cc33', true]]);
    expect(rows.find((v) => v.id === 'ven_cc33cc33cc33cc33cc33')!.notPayable).toBe(notPayable[0]!.why);
    expect(vendors.map((v) => v.id)).toEqual(['ven_aa11aa11aa11aa11aa11']);
    const vee = rows.find((v) => v.name === 'Vee')!;
    expect([vee.termsKind, vee.asset, vee.endDate, vee.admitBy, vee.admittedAt]).toEqual([
      'monthly',
      NIGHT.code,
      '2026-12-31',
      'claim',
      null
    ]);
    expect(vee.monthly).toEqual(publicAmount(2_500_000n, NIGHT.decimals, NIGHT.symbol));
    const cy = rows.find((v) => v.name === 'Cy')!;
    expect([cy.termsKind, cy.asset, cy.monthly, cy.endDate, cy.admitBy, cy.admittedAt]).toEqual([
      'one-off',
      null,
      null,
      null,
      'fingerprint',
      '2026-10-02T00:00:00.000Z'
    ]);
  });

  /* RED WHEN: a vendor who has not been admitted yet, or who has left, and whose record names an address that does not hold, is marked as one this device will not pay (only an active vendor can be, as only an active person can), so a vendor waiting for the check loses the admit control; or an active one is not marked; or the guard on `vendors` is lifted by one who is not an active vendor. */
  it('marks as not payable only an active vendor, as for a person, and never one who is not admitted yet or has left', async () => {
    const { readCompany } = await load();
    const ids = {
      cy: 'ven_cc33cc33cc33cc33cc33',
      lee: 'ven_ee55ee55ee55ee55ee55',
      wes: 'ven_dd44dd44dd44dd44dd44',
      di: 'ven_ff66ff66ff66ff66ff66'
    };
    const vendor = (id: string, name: string, over: Record<string, unknown>) => ({
      versions: [
        toCompanyWire(
          signCompanyFiling(
            sealVendor(
              {
                id,
                accountId: 'c1',
                name,
                email: null,
                network: 'stagenet',
                startDate: '2026-10-01',
                terms: { kind: 'one-off' },
                status: 'pending',
                address: null,
                wrappingPublicKey: null,
                handedOverBy: null,
                admittedBy: null,
                admittedAt: null,
                ...MADE,
                ...over
              } as VendorRecord,
              1,
              1,
              VK
            ),
            SEAT
          )
        )
      ]
    });
    const set = (named: string[]) => {
      kr.named = { vendor: named };
      kr.answers[ROUTE(`/records/vendor/${ids.cy}/versions`)] = vendor(ids.cy, 'Cy', {
        status: 'active',
        admittedAt: '2026-10-02T00:00:00.000Z'
      });
      kr.answers[ROUTE(`/records/vendor/${ids.lee}/versions`)] = vendor(ids.lee, 'Lee', {
        status: 'leaver',
        admittedAt: '2026-10-02T00:00:00.000Z',
        address: payable(1, 'shielded').address
      });
      kr.answers[ROUTE(`/records/vendor/${ids.wes}/versions`)] = vendor(ids.wes, 'Wes', {
        address: payable(2, 'shielded').address
      });
      kr.answers[ROUTE(`/records/vendor/${ids.di}/versions`)] = vendor(ids.di, 'Di', {});
      kr.answers[ROUTE(`/vendors/${ids.wes}/handover`)] = { inbox: { sealed: 'x' } };
      for (const id of [ids.cy, ids.lee, ids.di]) kr.answers[ROUTE(`/vendors/${id}/handover`)] = { inbox: null };
    };
    set([ids.cy, ids.lee, ids.wes, ids.di]);
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.vendorsBelief?.of !== 'read') throw new Error('not read');
    expect(c.vendorsBelief.value.rows.map((v) => [v.name, v.standing, v.notPayable !== null])).toEqual([
      ['Cy', 'active', true],
      ['Di', 'invited', false],
      ['Lee', 'leaver', false],
      ['Wes', 'waiting-for-check', false]
    ]);
    expect(c.vendorsBelief.value.notPayable.map((n) => n.vendor.name)).toEqual(['Cy']);
    expect(c.vendors?.of).toBe('unreadable');
    set([ids.lee, ids.wes, ids.di]);
    const d = await readCompany('u1', aViewOf('c1'));
    if (d.of !== 'open' || d.vendorsBelief?.of !== 'read') throw new Error('not read');
    expect([
      d.vendors?.of,
      d.vendorsBelief.value.notPayable,
      d.vendorsBelief.value.rows.map((v) => v.notPayable)
    ]).toEqual(['read', [], [null, null, null]]);
    /* RED WHEN: a vendor's row loses the address their entry holds, or invents one for a vendor whose entry holds none, so the payee list would offer an address nobody gave. */
    expect(d.vendorsBelief.value.rows.map((v) => [v.name, v.address])).toEqual([
      ['Di', null],
      ['Lee', payable(1, 'shielded').address.bech32],
      ['Wes', payable(2, 'shielded').address.bech32]
    ]);
  });

  /* RED WHEN: a vendor with no payment address yet is taken to be paid publicly or privately (a screen would then draw the Public pill, or promise privacy, before an address decides it), or one with an address is not. */
  it('knows how a vendor is paid only when the record holds the address that decides it', async () => {
    const { readCompany, visibilityKnown } = await load();
    const vendor = (id: string, name: string, over: Record<string, unknown>) => ({
      versions: [
        toCompanyWire(
          signCompanyFiling(
            sealVendor(
              {
                id,
                accountId: 'c1',
                name,
                email: null,
                network: 'stagenet',
                startDate: '2026-10-01',
                terms: { kind: 'monthly', asset: NIGHT.code, amount: 2_500_000n },
                status: 'active',
                address: null,
                wrappingPublicKey: null,
                handedOverBy: null,
                admittedBy: null,
                admittedAt: '2026-10-02T00:00:00.000Z',
                ...MADE,
                ...over
              } as VendorRecord,
              1,
              1,
              VK
            ),
            SEAT
          )
        )
      ]
    });
    kr.named = { vendor: ['ven_aa11aa11aa11aa11aa11', 'ven_bb22bb22bb22bb22bb22', 'ven_cc33cc33cc33cc33cc33'] };
    kr.answers[ROUTE('/records/vendor/ven_aa11aa11aa11aa11aa11/versions')] = vendor('ven_aa11aa11aa11aa11aa11', 'Ada', {
      ...payable(1, 'shielded')
    });
    kr.answers[ROUTE('/records/vendor/ven_bb22bb22bb22bb22bb22/versions')] = vendor('ven_bb22bb22bb22bb22bb22', 'Bea', {
      ...payable(2, 'unshielded')
    });
    kr.answers[ROUTE('/records/vendor/ven_cc33cc33cc33cc33cc33/versions')] = vendor(
      'ven_cc33cc33cc33cc33cc33',
      'Cal',
      {}
    );
    for (const id of ['ven_aa11aa11aa11aa11aa11', 'ven_bb22bb22bb22bb22bb22', 'ven_cc33cc33cc33cc33cc33'])
      kr.answers[ROUTE(`/vendors/${id}/handover`)] = { inbox: null };
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.vendorsBelief?.of !== 'read') throw new Error('not read');
    expect(c.vendorsBelief.value.rows.map((v) => [v.name, v.paid, visibilityKnown(v.paid)])).toEqual([
      ['Ada', 'privately', true],
      ['Bea', 'publicly', true],
      ['Cal', 'not-set-up', false]
    ]);
  });

  /* RED WHEN: anything the service or a record wrote in words reaches a screen, or a code is handed on that is not one of its set. */
  it("hands on codes, ids, dates and names, never the service's words", async () => {
    const { readCompany } = await load();
    kr.vaults = { ['ab'.repeat(32)]: { onChain: true, started: true } };
    const c = await readCompany('u1', aViewOf('c1'));
    const all = strings(c);
    expect(all.filter((s) => /sentence|wrote/.test(s))).toEqual([]);
    expect(
      all
        .filter((s) => /\.(standing|paid|kind|status|of)=/.test(s))
        .map((s) => s.replace(/^.*=/, ''))
        .sort()
        .filter((v, i, a) => a.indexOf(v) === i)
    ).toEqual([
      'active',
      'add-signer',
      'employee',
      'held-by-committee',
      'invited',
      'leaver',
      'not-known',
      'not-set-up',
      'open',
      'payroll',
      'privately',
      'publicly',
      'read',
      'signer',
      'unknown',
      'vendor',
      'waiting-for-check'
    ]);
  });
});
