# Lovable prompt: assignments database setup

The assignments code is already in the repo. It needs these tables and the storage bucket, which
`AGENTS.md` says must be created through Lovable. Paste the prompt below into Lovable.

---

Please add the database objects for an assignments feature. Use the SQL in
`docs/assignments-schema.sql` exactly as written: tables `assignments` and
`assignment_submissions`, their row-level security policies and grants, and the private storage
bucket `assignment-submissions` (25 MB limit, admin read policy). Do not change any existing tables
or policies. Students must not get direct insert/update access to `assignment_submissions`; the
server writes those rows using the service role. After it runs, regenerate the Supabase types.
