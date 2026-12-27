-- An invitation's transaction holds no claim any more: the invited person's own wallet takes the seat on the chain.
DROP POLICY invitation_holds ON company_claims;

-- A vault's row keeps when the service recorded it, under that name. Who holds the vault, and that it is the company's,
-- are read from the chain, so what the row said of them, which nothing had checked, goes with the copy of its deploy.
ALTER TABLE company_vaults RENAME COLUMN deployed_at TO recorded_at;
UPDATE company_vaults
   SET body = (body - 'deployedAt' - 'deployRef' - 'intended' - 'bornHeld' - 'deploy')
              || jsonb_build_object('recordedAt', recorded_at);
