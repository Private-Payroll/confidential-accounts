-- Every company and person row is read and written only under the scope its transaction sets; a missing or empty
-- setting matches no row. The tables' owner and the views it owns read every row.

-- An id is its company's own, so no unique key on a company table holds it apart from its company.
DROP INDEX proposals_one_per_id;
DROP INDEX runs_one_per_id;
DROP INDEX company_sealed_records_one_payroll_per_person;

CREATE FUNCTION invitation_company() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT company FROM invitation_tokens WHERE token = NULLIF(current_setting('app.invitation', true), '')
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'companies', 'account_deploys', 'account_openings', 'committee_signatures', 'company_claims', 'company_deploy',
    'company_keys', 'company_members', 'company_pending_signers', 'company_profile', 'company_readers',
    'company_sealed_records', 'company_vaults', 'directories', 'invites', 'manifest_entries', 'proposal_filings',
    'proposals', 'run_filings', 'runs', 'super_admin_changes', 'tree_changes', 'tree_headers', 'tree_leaves',
    'tree_nodes', 'vault_key_index', 'vault_keys_offers', 'vault_sealed_records',
    'company_addresses', 'company_labels'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      $p$CREATE POLICY company_scope ON %I USING (company = NULLIF(current_setting('app.company', true), ''))$p$, t);
  END LOOP;
  -- An invitation reaches only its own company's rows of the tables its commands read or write.
  FOREACH t IN ARRAY ARRAY[
    'companies', 'company_members', 'company_pending_signers', 'company_profile', 'company_deploy', 'company_keys',
    'directories', 'tree_changes'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY invitation_reads ON %I FOR SELECT USING (company = (SELECT invitation_company()))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['companies', 'company_pending_signers'] LOOP
    EXECUTE format(
      'CREATE POLICY invitation_writes ON %I FOR UPDATE USING (company = (SELECT invitation_company()))', t);
  END LOOP;
END
$$;

ALTER TABLE invitation_tokens ENABLE ROW LEVEL SECURITY;
-- An invitation's token is never removed, so its company may read, claim and keep it, never delete it.
CREATE POLICY company_reads ON invitation_tokens FOR SELECT
  USING (company = NULLIF(current_setting('app.company', true), ''));
CREATE POLICY company_claims ON invitation_tokens FOR INSERT
  WITH CHECK (company = NULLIF(current_setting('app.company', true), ''));
CREATE POLICY company_keeps ON invitation_tokens FOR UPDATE
  USING (company = NULLIF(current_setting('app.company', true), ''));

CREATE POLICY invitation_holds ON company_claims USING (company = (SELECT invitation_company())
  AND key = 'seat ' || NULLIF(current_setting('app.invitation', true), ''));

CREATE POLICY invitation_reads ON invites FOR SELECT
  USING (token = NULLIF(current_setting('app.invitation', true), '') AND company = (SELECT invitation_company()));
CREATE POLICY invitation_files ON invites FOR INSERT
  WITH CHECK (token = NULLIF(current_setting('app.invitation', true), '') AND company = (SELECT invitation_company()));
CREATE POLICY invitation_writes ON invites FOR UPDATE
  USING (token = NULLIF(current_setting('app.invitation', true), '') AND company = (SELECT invitation_company()));

CREATE POLICY by_token ON invitation_tokens FOR SELECT
  USING (token = NULLIF(current_setting('app.invitation', true), ''));
CREATE POLICY claimed_by_token ON invitation_tokens FOR INSERT
  WITH CHECK (token = NULLIF(current_setting('app.invitation', true), '') AND company = (SELECT invitation_company()));
CREATE POLICY by_label ON company_labels FOR SELECT USING (label = NULLIF(current_setting('app.label', true), ''));
CREATE POLICY by_address ON company_addresses FOR SELECT
  USING (address = NULLIF(current_setting('app.address', true), ''));

CREATE POLICY own_membership ON company_members FOR SELECT
  USING (NULLIF(current_setting('app.person', true), '') IS NOT NULL
    AND body @> jsonb_build_array(NULLIF(current_setting('app.person', true), '')));
CREATE POLICY own_membership ON company_pending_signers FOR SELECT
  USING (NULLIF(current_setting('app.person', true), '') IS NOT NULL
    AND body @> jsonb_build_array(jsonb_build_object('userId', NULLIF(current_setting('app.person', true), ''))));
CREATE INDEX company_readers_by_person ON company_readers USING gin (body jsonb_path_ops);
CREATE POLICY own_membership ON company_readers FOR SELECT
  USING (NULLIF(current_setting('app.person', true), '') IS NOT NULL
    AND body @> jsonb_build_object('readers',
      jsonb_build_object('userIds', jsonb_build_array(NULLIF(current_setting('app.person', true), '')))));
CREATE POLICY own_membership ON companies FOR SELECT
  USING (NULLIF(current_setting('app.person', true), '') IS NOT NULL AND company IN (
    SELECT company FROM company_members UNION ALL SELECT company FROM company_pending_signers
    UNION ALL SELECT company FROM company_readers));

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON users USING (id = NULLIF(current_setting('app.person', true), ''));
CREATE POLICY by_wallet_key ON users FOR SELECT
  USING (wallet_key = NULLIF(current_setting('app.wallet_key', true), ''));

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON sessions USING (user_id = NULLIF(current_setting('app.person', true), ''));
CREATE POLICY by_token ON sessions FOR SELECT
  USING (token_hash = decode(NULLIF(current_setting('app.session', true), ''), 'hex'));
CREATE POLICY renewed_by_token ON sessions FOR UPDATE
  USING (token_hash = decode(NULLIF(current_setting('app.session', true), ''), 'hex'));

-- Non-content columns only, read across every company by the service's start and its address book.
CREATE VIEW company_contracts AS
  SELECT c.company, c.created_at, d.body ->> 'contractAddress' AS contract_address,
         d.body ->> 'addressSource' AS address_source, f.body ->> 'wiring' AS wiring
  FROM companies c JOIN company_profile f USING (company) JOIN company_deploy d USING (company);
CREATE VIEW user_ids AS SELECT DISTINCT id FROM users;
CREATE VIEW store_records_held AS
  SELECT (EXISTS (SELECT 1 FROM companies) OR EXISTS (SELECT 1 FROM users) OR EXISTS (SELECT 1 FROM sessions)
    OR EXISTS (SELECT 1 FROM company_sealed_records) OR EXISTS (SELECT 1 FROM vault_sealed_records)) AS held;

CREATE FUNCTION tables_owner() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'companies'::regclass
$$;

-- Only the two logins and the tables' owner may connect; a database's CONNECT rights are not copied to a clone of it.
CREATE FUNCTION only_the_logins_connect(service text, backup text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I, %I, %I', current_database(), service, backup, tables_owner());
END
$$;
REVOKE EXECUTE ON FUNCTION only_the_logins_connect(text, text) FROM PUBLIC;

-- Makes the service and backup logins and their rights; run by a superuser after every migration. Only the backup
-- login bypasses row-level security, and no login but those two may connect.
CREATE FUNCTION provision_logins(service text, service_password text, backup text, backup_password text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  owner text := tables_owner();
  r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = service) THEN
    EXECUTE format('CREATE ROLE %I LOGIN', service);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = backup) THEN
    EXECUTE format('CREATE ROLE %I LOGIN', backup);
  END IF;
  EXECUTE format('ALTER ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD %L',
    service, service_password);
  EXECUTE format('ALTER ROLE %I LOGIN NOSUPERUSER BYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD %L',
    backup, backup_password);
  PERFORM only_the_logins_connect(service, backup);
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I, %I', service, backup);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', service);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', service);
  EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA public TO %I', backup);
  EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', backup);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
    owner, service);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I',
    owner, service);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON TABLES TO %I', owner, backup);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON SEQUENCES TO %I', owner, backup);
  -- Default privileges cannot tell a view from a table, so every view is held to SELECT here.
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm') LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON %I FROM %I', r.relname, service);
  END LOOP;
  -- A sign-in's row changes only by its expiry and its revocation.
  EXECUTE format('REVOKE UPDATE ON sessions FROM %I', service);
  EXECUTE format('GRANT UPDATE (expires_at, revoked_at) ON sessions TO %I', service);
  EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON schema_migrations FROM %I', service);
END
$$;
REVOKE EXECUTE ON FUNCTION provision_logins(text, text, text, text) FROM PUBLIC;
