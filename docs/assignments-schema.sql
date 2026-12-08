-- Assignments feature: tables, row-level security and the private submissions bucket.
-- Run via Lovable (preferred) or the Supabase SQL editor. Safe to run once.

CREATE TABLE public.assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module_id uuid NOT NULL REFERENCES public.modules(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 180),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  due_at timestamptz,
  allow_late boolean NOT NULL DEFAULT true,
  max_mark numeric(8,2) CHECK (max_mark IS NULL OR max_mark > 0),
  is_published boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.assignment_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES public.assignments(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  file_path text NOT NULL,
  file_name text NOT NULL,
  file_size bigint NOT NULL CHECK (file_size > 0),
  file_type text NOT NULL DEFAULT '',
  comment text NOT NULL DEFAULT '' CHECK (char_length(comment) <= 1000),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  is_late boolean NOT NULL DEFAULT false,
  attempt_count integer NOT NULL DEFAULT 1,
  mark numeric(8,2) CHECK (mark IS NULL OR mark >= 0),
  feedback text NOT NULL DEFAULT '' CHECK (char_length(feedback) <= 2000),
  graded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  graded_at timestamptz,
  UNIQUE (assignment_id, student_id)
);

CREATE INDEX assignments_module_idx ON public.assignments(module_id, is_published);
CREATE INDEX assignment_submissions_student_idx ON public.assignment_submissions(student_id);

ALTER TABLE public.assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assignment_submissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage assignments"
  ON public.assignments FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Students read published assignments in their modules"
  ON public.assignments FOR SELECT TO authenticated
  USING (
    is_published = TRUE AND EXISTS (
      SELECT 1 FROM public.student_modules sm
      WHERE sm.module_id = assignments.module_id AND sm.student_id = auth.uid()
    )
  );

-- Students never write submissions directly: the server validates the deadline and file, then writes.
CREATE POLICY "Admins manage submissions"
  ON public.assignment_submissions FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Students read their own submissions"
  ON public.assignment_submissions FOR SELECT TO authenticated
  USING (student_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.assignments TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.assignment_submissions TO authenticated;
GRANT ALL ON public.assignments TO service_role;
GRANT ALL ON public.assignment_submissions TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'assignment-submissions', 'assignment-submissions', false, 26214400,
  ARRAY[
    'application/pdf', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain', 'text/csv', 'application/zip', 'application/x-zip-compressed',
    'image/jpeg', 'image/png'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE POLICY "Admins can read assignment submissions"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'assignment-submissions' AND public.has_role(auth.uid(), 'admin'));
