-- Offline qualification only. Not part of the automatic deployment chain.
BEGIN;
CREATE TABLE public.ot_admission_capture (
  reservation_id text NOT NULL REFERENCES public.ot_neutral_report_reservation(id),
  admission_sha256 text NOT NULL CHECK (admission_sha256 ~ '^[0-9a-f]{64}$'),
  payload text NOT NULL CHECK (octet_length(payload) BETWEEN 1 AND 46000000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (reservation_id, admission_sha256)
);
ALTER TABLE public.ot_admission_capture ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ot_admission_capture FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.ot_admission_capture FROM PUBLIC, ot_neutral_runtime;
DO $$ DECLARE role_name text; BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON public.ot_admission_capture FROM %I',role_name);
  END LOOP;
END $$;
GRANT SELECT, INSERT (reservation_id,admission_sha256,payload) ON public.ot_admission_capture TO ot_neutral_runtime;
CREATE POLICY capture_read ON public.ot_admission_capture FOR SELECT TO ot_neutral_runtime USING (
  EXISTS (SELECT 1 FROM public.ot_neutral_report_reservation r WHERE r.id=reservation_id AND r.admission_sha256=ot_admission_capture.admission_sha256 AND r.status IN ('RESERVED','STAGED','PROMOTED'))
);
CREATE POLICY capture_insert ON public.ot_admission_capture FOR INSERT TO ot_neutral_runtime WITH CHECK (
  EXISTS (SELECT 1 FROM public.ot_neutral_report_reservation r WHERE r.id=reservation_id AND r.admission_sha256=ot_admission_capture.admission_sha256 AND r.status='RESERVED' AND r.paid_admitted_at IS NULL)
);
COMMIT;
