-- Tamper-evident cryptographic hash chain on audit_logs (Phase 4 Item 6 Follow-up 5).
-- Every insert receives a monotonic gapless chainSeq (via transaction advisory lock),
-- prevHash, and deterministic SHA-256 entryHash computed inside a SECURITY DEFINER
-- BEFORE INSERT trigger so blind INSERT-only writers (SYSTEM_AUDIT) cannot read or forge history.

ALTER TABLE "audit_logs"
  ADD COLUMN IF NOT EXISTS "chainSeq" INTEGER,
  ADD COLUMN IF NOT EXISTS "prevHash" TEXT,
  ADD COLUMN IF NOT EXISTS "entryHash" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "audit_logs_chainSeq_key" ON "audit_logs"("chainSeq");

CREATE OR REPLACE FUNCTION sms_compute_audit_entry_hash(
  p_chain_seq integer,
  p_prev_hash text,
  p_id text,
  p_actor_role text,
  p_action text,
  p_resource text,
  p_resource_id text,
  p_status text,
  p_created_at timestamp(3) without time zone
) RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT encode(
    sha256(
      convert_to(
        concat_ws(
          '|',
          p_chain_seq::text,
          p_prev_hash,
          p_id,
          coalesce(p_actor_role, ''),
          p_action,
          p_resource,
          coalesce(p_resource_id, ''),
          p_status,
          to_char(p_created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ),
        'UTF8'
      )
    ),
    'hex'
  );
$$;

-- Backfill existing historical rows deterministically in chronological order
-- Table owner sms_migrator temporarily lifts FORCE RLS inside this DDL transaction to backfill historical rows.
ALTER TABLE "audit_logs" NO FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  rec RECORD;
  v_seq integer := 0;
  v_prev text := repeat('0', 64);
  v_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(78901234);
  SELECT coalesce(MAX("chainSeq"), 0) INTO v_seq FROM "audit_logs";
  IF v_seq > 0 THEN
    SELECT "entryHash" INTO v_prev FROM "audit_logs" WHERE "chainSeq" = v_seq;
  END IF;

  FOR rec IN
    SELECT "id", "actorRole", "action", "resource", "resourceId", "status", "createdAt"
    FROM "audit_logs"
    WHERE "chainSeq" IS NULL
    ORDER BY "createdAt" ASC, "id" ASC
  LOOP
    v_seq := v_seq + 1;
    v_hash := sms_compute_audit_entry_hash(
      v_seq,
      v_prev,
      rec."id",
      rec."actorRole",
      rec."action",
      rec."resource",
      rec."resourceId",
      rec."status"::text,
      rec."createdAt"::timestamp(3)
    );
    UPDATE "audit_logs"
      SET "chainSeq" = v_seq,
          "prevHash" = v_prev,
          "entryHash" = v_hash
      WHERE "id" = rec."id";
    v_prev := v_hash;
  END LOOP;
END;
$$;

ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION sms_audit_logs_hash_chain_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev_seq integer;
  v_prev_hash text;
  v_old_uid text;
  v_old_roles text;
BEGIN
  PERFORM pg_advisory_xact_lock(78901234);

  IF NEW."createdAt" IS NULL THEN
    NEW."createdAt" := timezone('UTC', clock_timestamp())::timestamp(3);
  ELSE
    NEW."createdAt" := NEW."createdAt"::timestamp(3);
  END IF;

  v_old_uid := current_setting('app.user_id', true);
  v_old_roles := current_setting('app.role_codes', true);

  IF v_old_uid IS NULL OR btrim(v_old_uid) = '' THEN
    PERFORM set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true);
  END IF;
  PERFORM set_config('app.role_codes', 'PRINCIPAL', true);

  SELECT "chainSeq", "entryHash"
    INTO v_prev_seq, v_prev_hash
    FROM "audit_logs"
    WHERE "chainSeq" IS NOT NULL
    ORDER BY "chainSeq" DESC
    LIMIT 1;

  PERFORM set_config('app.user_id', COALESCE(v_old_uid, ''), true);
  PERFORM set_config('app.role_codes', COALESCE(v_old_roles, ''), true);

  NEW."chainSeq" := COALESCE(v_prev_seq, 0) + 1;
  NEW."prevHash" := COALESCE(v_prev_hash, repeat('0', 64));
  NEW."entryHash" := sms_compute_audit_entry_hash(
    NEW."chainSeq",
    NEW."prevHash",
    NEW."id",
    NEW."actorRole",
    NEW."action",
    NEW."resource",
    NEW."resourceId",
    NEW."status"::text,
    NEW."createdAt"
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_hash_chain ON "audit_logs";
CREATE TRIGGER trg_audit_logs_hash_chain
  BEFORE INSERT ON "audit_logs"
  FOR EACH ROW
  EXECUTE FUNCTION sms_audit_logs_hash_chain_trigger();

GRANT EXECUTE ON FUNCTION sms_compute_audit_entry_hash(
  integer, text, text, text, text, text, text, text, timestamp without time zone
) TO sms_app;
