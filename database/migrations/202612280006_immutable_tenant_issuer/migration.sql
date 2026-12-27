BEGIN;

CREATE FUNCTION authlab_immutable_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'tenant issuer identifier is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER immutable_tenant_id BEFORE UPDATE OF id ON "Tenant"
  FOR EACH ROW EXECUTE FUNCTION authlab_immutable_tenant_id();

COMMIT;
