BEGIN;

-- Invoke as a maintenance operator, once per application. No elevated privileges.
CREATE FUNCTION public.authlab_prune(target_tenant uuid, target_app uuid)
RETURNS TABLE(login_rows bigint, audit_rows bigint, event_rows bigint)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  limits public."Tenant"%ROWTYPE;
BEGIN
  PERFORM set_config('authlab.tenant', target_tenant::text, true);
  PERFORM set_config('authlab.application', target_app::text, true);
  SELECT t.* INTO STRICT limits FROM public."Tenant" t
    JOIN public."Application" a ON a."tenantId" = t.id
    WHERE t.id = target_tenant AND a.id = target_app;

  DELETE FROM public."LoginAttempt" WHERE "tenantId" = target_tenant AND "applicationId" = target_app
    AND "createdAt" < now() - make_interval(days => limits."loginRetentionDays");
  GET DIAGNOSTICS login_rows = ROW_COUNT;
  DELETE FROM public."AuditLog" WHERE "tenantId" = target_tenant AND "applicationId" = target_app
    AND "createdAt" < now() - make_interval(days => limits."auditRetentionDays");
  GET DIAGNOSTICS audit_rows = ROW_COUNT;
  DELETE FROM public."SecurityEvent" WHERE "tenantId" = target_tenant AND "applicationId" = target_app
    AND "createdAt" < now() - make_interval(days => limits."eventRetentionDays");
  GET DIAGNOSTICS event_rows = ROW_COUNT;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION public.authlab_prune(uuid, uuid) FROM PUBLIC;
COMMIT;
