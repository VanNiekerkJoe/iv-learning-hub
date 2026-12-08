ALTER TABLE public.student_registrations
  ADD COLUMN IF NOT EXISTS disability text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS ffc_document_path text,
  ADD COLUMN IF NOT EXISTS ffc_document_name text;
