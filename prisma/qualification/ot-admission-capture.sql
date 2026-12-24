-- Offline qualification only. Not part of the automatic deployment chain.
BEGIN;
-- Preserve the original creation instant across a new, unpaid admission.
ALTER TABLE public.ot_neutral_report_reservation
  ADD COLUMN readmitted_at timestamptz(3),
  DROP CONSTRAINT ot_neutral_time_shape,
  ADD CONSTRAINT ot_neutral_time_shape CHECK (
    (readmitted_at IS NULL OR readmitted_at >= created_at) AND
    official_oldest_retrieved_at <= official_retrieved_at AND
    official_retrieved_at <= COALESCE(readmitted_at,created_at) AND
    deadline_retrieved_at <= COALESCE(readmitted_at,created_at) AND
    precheckout_lease_expires_at > COALESCE(readmitted_at,created_at) AND
    (qa_completed_at IS NULL OR (qa_started_at IS NOT NULL AND qa_completed_at>=qa_started_at))
  );
CREATE FUNCTION public.ot_stamp_readmission() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='INSERT' THEN NEW.readmitted_at:=NULL;
  ELSIF OLD.status='ABANDONED' AND NEW.status='RESERVED' THEN
    IF OLD.paid_admitted_at IS NOT NULL OR NEW.paid_admitted_at IS NOT NULL THEN RAISE EXCEPTION 'Paid reservation'; END IF;
    NEW.readmitted_at:=clock_timestamp();
  ELSE NEW.readmitted_at:=OLD.readmitted_at;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ot_stamp_readmission() FROM PUBLIC;
CREATE TRIGGER ot_stamp_readmission BEFORE INSERT OR UPDATE ON public.ot_neutral_report_reservation
  FOR EACH ROW EXECUTE FUNCTION public.ot_stamp_readmission();
CREATE TABLE public.ot_admission_capture (
  reservation_id text NOT NULL REFERENCES public.ot_neutral_report_reservation(id),
  admission_sha256 text NOT NULL CHECK (admission_sha256 ~ '^[0-9a-f]{64}$'),
  delivery_binding text NOT NULL CHECK (delivery_binding ~ '^[0-9a-f]{64}$'),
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
GRANT SELECT, INSERT (reservation_id,admission_sha256,payload,delivery_binding) ON public.ot_admission_capture TO ot_neutral_runtime;
CREATE POLICY capture_read ON public.ot_admission_capture FOR SELECT TO ot_neutral_runtime USING (
  EXISTS (SELECT 1 FROM public.ot_neutral_report_reservation r WHERE r.id=reservation_id AND r.admission_sha256=ot_admission_capture.admission_sha256 AND r.status IN ('RESERVED','STAGED','PROMOTED'))
);
CREATE POLICY capture_insert ON public.ot_admission_capture FOR INSERT TO ot_neutral_runtime WITH CHECK (
  EXISTS (SELECT 1 FROM public.ot_neutral_report_reservation r WHERE r.id=reservation_id AND r.admission_sha256=ot_admission_capture.admission_sha256 AND r.status='RESERVED' AND r.paid_admitted_at IS NULL)
);
COMMIT;
