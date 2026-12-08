import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { readPasswordState } from "@/lib/learning-domain";
import {
  ASSIGNMENT_BUCKET,
  MAX_ASSIGNMENT_FILE_SIZE,
  validateAssignmentFile,
  type AssignmentFileInput,
} from "@/lib/assignments-domain";

/**
 * The assignment tables are created through Lovable (see docs/assignments-lovable-prompt.md), so they
 * are not in the generated Supabase types yet. A loose client keeps this file compiling before and
 * after the generated types are refreshed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseDb = SupabaseClient<any, "public", any>;

type PortalContext = {
  userId: string;
  claims: { email?: string };
  supabase: unknown;
};

const db = (context: PortalContext) => context.supabase as LooseDb;

async function requireActiveUser(context: PortalContext) {
  const { data: profile, error } = await db(context)
    .from("profiles")
    .select("id, full_name, student_id, role, active")
    .eq("id", context.userId)
    .maybeSingle();
  if (error || !profile) throw new Error("Your learning account could not be found.");
  if (!profile.active) {
    throw new Error("This account is currently inactive. Contact IV Consulting for help.");
  }
  if (process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: authUser, error: authError } = await supabaseAdmin.auth.admin.getUserById(
      context.userId,
    );
    if (authError || !authUser.user) throw new Error("Your account could not be verified.");
    if (readPasswordState(authUser.user.app_metadata).mustChange) {
      throw new Error("Please create your own password before continuing.");
    }
  }
  return profile as { id: string; full_name: string; student_id: string; role: string };
}

async function requireAdmin(context: PortalContext) {
  const profile = await requireActiveUser(context);
  if (profile.role !== "admin") {
    throw new Error("Administrator access is required for this action.");
  }
  return profile;
}

async function adminClient() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as LooseDb;
}

function cleanText(value: unknown, field: string, maxLength: number, required = true) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw new Error(`${field} is not valid.`);
  const clean = value.trim();
  if (required && !clean) throw new Error(`${field} is required.`);
  if (clean.length > maxLength)
    throw new Error(`${field} must be ${maxLength} characters or fewer.`);
  return clean;
}

function cleanId(value: unknown, field: string) {
  if (typeof value !== "string" || !/^[0-9a-f-]{36}$/i.test(value)) {
    throw new Error(`${field} is not valid.`);
  }
  return value;
}

function safeFileName(name: string) {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-120);
}

type AssignmentRow = {
  id: string;
  module_id: string;
  title: string;
  description: string;
  due_at: string | null;
  allow_late: boolean;
  max_mark: number | null;
  is_published: boolean;
  created_at: string;
};

type SubmissionRow = {
  id: string;
  assignment_id: string;
  student_id: string;
  file_path: string;
  file_name: string;
  file_size: number;
  comment: string;
  submitted_at: string;
  is_late: boolean;
  attempt_count: number;
  mark: number | null;
  feedback: string;
  graded_at: string | null;
};

const ASSIGNMENT_COLUMNS =
  "id, module_id, title, description, due_at, allow_late, max_mark, is_published, created_at";
const SUBMISSION_COLUMNS =
  "id, assignment_id, student_id, file_path, file_name, file_size, comment, submitted_at, is_late, attempt_count, mark, feedback, graded_at";

function isPastDue(assignment: Pick<AssignmentRow, "due_at">, now = Date.now()) {
  return Boolean(assignment.due_at) && Date.parse(assignment.due_at as string) < now;
}

/* -------------------------------------------------------------------------- */
/* Student functions                                                          */
/* -------------------------------------------------------------------------- */

export const listMyAssignments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ctx = context as PortalContext;
    await requireActiveUser(ctx);
    // Row-level security only returns published assignments in modules assigned to this student.
    const [assignments, submissions, modules] = await Promise.all([
      db(ctx)
        .from("assignments")
        .select(ASSIGNMENT_COLUMNS)
        .eq("is_published", true)
        .order("due_at", { ascending: true, nullsFirst: false }),
      db(ctx)
        .from("assignment_submissions")
        .select(SUBMISSION_COLUMNS)
        .eq("student_id", ctx.userId),
      db(ctx).from("modules").select("id, title, position").order("position"),
    ]);
    if (assignments.error || submissions.error || modules.error) {
      throw new Error("Your assignments could not be loaded.");
    }
    return {
      assignments: (assignments.data ?? []) as AssignmentRow[],
      submissions: ((submissions.data ?? []) as SubmissionRow[]).map((row) => ({
        ...row,
        file_path: undefined,
      })),
      modules: (modules.data ?? []) as { id: string; title: string; position: number }[],
    };
  });

async function loadSubmittableAssignment(ctx: PortalContext, assignmentId: string) {
  const { data: assignment, error } = await db(ctx)
    .from("assignments")
    .select(ASSIGNMENT_COLUMNS)
    .eq("id", assignmentId)
    .eq("is_published", true)
    .maybeSingle();
  if (error || !assignment) throw new Error("This assignment is not available to you.");
  const typed = assignment as AssignmentRow;
  if (isPastDue(typed) && !typed.allow_late) {
    throw new Error("The deadline for this assignment has passed and late submissions are closed.");
  }
  return typed;
}

async function assertNotGraded(ctx: PortalContext, assignmentId: string) {
  const { data: existing } = await db(ctx)
    .from("assignment_submissions")
    .select("id, graded_at")
    .eq("assignment_id", assignmentId)
    .eq("student_id", ctx.userId)
    .maybeSingle();
  if (existing?.graded_at) {
    throw new Error(
      "This submission has already been marked. Ask your administrator to reopen it if you need to resubmit.",
    );
  }
}

export const beginAssignmentSubmission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { assignmentId: string; file: AssignmentFileInput }) => ({
    assignmentId: cleanId(input?.assignmentId, "Assignment"),
    file: validateAssignmentFile(input?.file),
  }))
  .handler(async ({ data, context }) => {
    const ctx = context as PortalContext;
    await requireActiveUser(ctx);
    await loadSubmittableAssignment(ctx, data.assignmentId);
    await assertNotGraded(ctx, data.assignmentId);
    const path = `${data.assignmentId}/${ctx.userId}/${crypto.randomUUID()}-${safeFileName(data.file.name)}`;
    const admin = await adminClient();
    const { data: upload, error } = await admin.storage
      .from(ASSIGNMENT_BUCKET)
      .createSignedUploadUrl(path);
    if (error || !upload) {
      throw new Error("Secure upload could not be prepared. Please try again.");
    }
    return { path, token: upload.token };
  });

export const completeAssignmentSubmission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (input: { assignmentId: string; path: string; fileName: string; comment: string }) => ({
      assignmentId: cleanId(input?.assignmentId, "Assignment"),
      path: cleanText(input?.path, "File path", 400),
      fileName: cleanText(input?.fileName, "File name", 180),
      comment: cleanText(input?.comment, "Comment", 1000, false),
    }),
  )
  .handler(async ({ data, context }) => {
    const ctx = context as PortalContext;
    await requireActiveUser(ctx);
    const assignment = await loadSubmittableAssignment(ctx, data.assignmentId);
    await assertNotGraded(ctx, data.assignmentId);

    const folder = `${data.assignmentId}/${ctx.userId}`;
    if (!data.path.startsWith(`${folder}/`) || data.path.slice(folder.length + 1).includes("/")) {
      throw new Error("That file does not belong to your submission.");
    }
    const admin = await adminClient();
    const objectName = data.path.slice(folder.length + 1);
    const { data: files, error: listError } = await admin.storage
      .from(ASSIGNMENT_BUCKET)
      .list(folder, { limit: 100, search: objectName.slice(0, 36) });
    if (listError) throw new Error("Your submission could not be verified.");
    const uploaded = (files ?? []).find((file: { name: string }) => file.name === objectName);
    if (!uploaded) throw new Error("The file did not upload. Please try again.");
    const size = Number(uploaded.metadata?.size ?? 0);
    if (!size || size > MAX_ASSIGNMENT_FILE_SIZE) {
      await admin.storage.from(ASSIGNMENT_BUCKET).remove([data.path]);
      throw new Error("The uploaded file is empty or larger than 25 MB.");
    }

    const { data: previous } = await admin
      .from("assignment_submissions")
      .select("id, file_path, attempt_count")
      .eq("assignment_id", data.assignmentId)
      .eq("student_id", ctx.userId)
      .maybeSingle();

    const now = new Date().toISOString();
    const row = {
      assignment_id: data.assignmentId,
      student_id: ctx.userId,
      file_path: data.path,
      file_name: data.fileName,
      file_size: size,
      file_type: String(uploaded.metadata?.mimetype ?? ""),
      comment: data.comment,
      submitted_at: now,
      is_late: isPastDue(assignment),
      attempt_count: (previous?.attempt_count ?? 0) + 1,
    };
    const { error: saveError } = previous
      ? await admin.from("assignment_submissions").update(row).eq("id", previous.id)
      : await admin.from("assignment_submissions").insert(row);
    if (saveError) {
      await admin.storage.from(ASSIGNMENT_BUCKET).remove([data.path]);
      throw new Error("Your submission could not be saved. Please try again.");
    }
    if (previous?.file_path && previous.file_path !== data.path) {
      await admin.storage.from(ASSIGNMENT_BUCKET).remove([previous.file_path]);
    }
    return { submittedAt: now, isLate: row.is_late };
  });

/** Signed, short-lived download link. Students can only fetch their own file; admins can fetch any. */
export const getSubmissionDownloadUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { submissionId: string }) => ({
    submissionId: cleanId(input?.submissionId, "Submission"),
  }))
  .handler(async ({ data, context }) => {
    const ctx = context as PortalContext;
    const profile = await requireActiveUser(ctx);
    const admin = await adminClient();
    const { data: submission, error } = await admin
      .from("assignment_submissions")
      .select("id, student_id, file_path, file_name")
      .eq("id", data.submissionId)
      .maybeSingle();
    if (error || !submission) throw new Error("This submission could not be found.");
    if (profile.role !== "admin" && submission.student_id !== ctx.userId) {
      throw new Error("You can only open your own submissions.");
    }
    const { data: signed, error: signError } = await admin.storage
      .from(ASSIGNMENT_BUCKET)
      .createSignedUrl(submission.file_path, 600, { download: submission.file_name });
    if (signError || !signed) throw new Error("A download link could not be created.");
    return { url: signed.signedUrl, fileName: submission.file_name as string };
  });

/* -------------------------------------------------------------------------- */
/* Administrator functions                                                    */
/* -------------------------------------------------------------------------- */

export const listAdminAssignments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ctx = context as PortalContext;
    await requireAdmin(ctx);
    const [assignments, submissions, profiles, assignments_modules] = await Promise.all([
      db(ctx)
        .from("assignments")
        .select(ASSIGNMENT_COLUMNS)
        .order("created_at", { ascending: false })
        .limit(500),
      db(ctx)
        .from("assignment_submissions")
        .select(SUBMISSION_COLUMNS)
        .order("submitted_at", { ascending: false })
        .limit(5000),
      db(ctx)
        .from("profiles")
        .select("id, full_name, student_id, role, active")
        .eq("role", "student")
        .limit(2000),
      db(ctx).from("student_modules").select("student_id, module_id").limit(20000),
    ]);
    if (assignments.error || submissions.error || profiles.error || assignments_modules.error) {
      throw new Error(
        "Assignments could not be loaded. Has the assignments database setup been run?",
      );
    }
    const students = new Map(
      (
        (profiles.data ?? []) as {
          id: string;
          full_name: string;
          student_id: string;
          active: boolean;
        }[]
      ).map((person) => [person.id, person]),
    );
    const modulesByStudent = new Map<string, Set<string>>();
    for (const link of (assignments_modules.data ?? []) as {
      student_id: string;
      module_id: string;
    }[]) {
      if (!modulesByStudent.has(link.student_id)) modulesByStudent.set(link.student_id, new Set());
      modulesByStudent.get(link.student_id)?.add(link.module_id);
    }
    const submissionsByAssignment = new Map<string, SubmissionRow[]>();
    for (const submission of (submissions.data ?? []) as SubmissionRow[]) {
      const list = submissionsByAssignment.get(submission.assignment_id) ?? [];
      list.push(submission);
      submissionsByAssignment.set(submission.assignment_id, list);
    }

    return {
      assignments: ((assignments.data ?? []) as AssignmentRow[]).map((assignment) => {
        const submitted = submissionsByAssignment.get(assignment.id) ?? [];
        const submittedIds = new Set(submitted.map((submission) => submission.student_id));
        const expected = [...students.values()].filter(
          (student) =>
            student.active && modulesByStudent.get(student.id)?.has(assignment.module_id),
        );
        return {
          ...assignment,
          submissions: submitted.map((submission) => ({
            ...submission,
            file_path: undefined,
            student_name: students.get(submission.student_id)?.full_name ?? "Unknown student",
            student_number: students.get(submission.student_id)?.student_id ?? "",
          })),
          missing: expected
            .filter((student) => !submittedIds.has(student.id))
            .map((student) => ({
              id: student.id,
              name: student.full_name,
              student_number: student.student_id,
            })),
          expectedCount: expected.length,
        };
      }),
    };
  });

export const saveAssignment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (input: {
      id?: string;
      moduleId: string;
      title: string;
      description: string;
      dueAt: string | null;
      allowLate: boolean;
      maxMark: number | null;
      publish: boolean;
    }) => {
      const dueAt = input?.dueAt ? String(input.dueAt) : null;
      if (dueAt && !Number.isFinite(Date.parse(dueAt))) throw new Error("Choose a valid due date.");
      const maxMark =
        input?.maxMark === null || input?.maxMark === undefined ? null : Number(input.maxMark);
      if (maxMark !== null && (!Number.isFinite(maxMark) || maxMark <= 0 || maxMark > 100000)) {
        throw new Error("The total marks must be a positive number.");
      }
      return {
        id: input?.id ? cleanId(input.id, "Assignment") : undefined,
        moduleId: cleanId(input?.moduleId, "Module"),
        title: cleanText(input?.title, "Title", 180),
        description: cleanText(input?.description, "Instructions", 4000, false),
        dueAt: dueAt ? new Date(dueAt).toISOString() : null,
        allowLate: Boolean(input?.allowLate),
        maxMark,
        publish: Boolean(input?.publish),
      };
    },
  )
  .handler(async ({ data, context }) => {
    const ctx = context as PortalContext;
    const admin = await requireAdmin(ctx);
    const fields = {
      module_id: data.moduleId,
      title: data.title,
      description: data.description,
      due_at: data.dueAt,
      allow_late: data.allowLate,
      max_mark: data.maxMark,
      is_published: data.publish,
      updated_at: new Date().toISOString(),
    };
    if (data.id) {
      const { data: updated, error } = await db(ctx)
        .from("assignments")
        .update(fields)
        .eq("id", data.id)
        .select("id")
        .maybeSingle();
      if (error || !updated) throw new Error("This assignment could not be updated.");
    } else {
      const { error } = await db(ctx)
        .from("assignments")
        .insert({ ...fields, created_by: admin.id });
      if (error) throw new Error("This assignment could not be created.");
    }
    return { saved: true as const };
  });

export const deleteAssignment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { id: string }) => ({ id: cleanId(input?.id, "Assignment") }))
  .handler(async ({ data, context }) => {
    const ctx = context as PortalContext;
    await requireAdmin(ctx);
    const admin = await adminClient();
    const { data: submissions } = await admin
      .from("assignment_submissions")
      .select("file_path")
      .eq("assignment_id", data.id);
    const paths = ((submissions ?? []) as { file_path: string }[]).map((row) => row.file_path);
    if (paths.length) await admin.storage.from(ASSIGNMENT_BUCKET).remove(paths);
    const { error } = await db(ctx).from("assignments").delete().eq("id", data.id);
    if (error) throw new Error("This assignment could not be deleted.");
    return { deleted: true as const };
  });

/** Records a mark and feedback. Clearing both reopens the submission so the student can resubmit. */
export const gradeSubmission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { submissionId: string; mark: number | null; feedback: string }) => {
    const mark = input?.mark === null || input?.mark === undefined ? null : Number(input.mark);
    if (mark !== null && (!Number.isFinite(mark) || mark < 0)) {
      throw new Error("Enter a mark of zero or more.");
    }
    return {
      submissionId: cleanId(input?.submissionId, "Submission"),
      mark,
      feedback: cleanText(input?.feedback, "Feedback", 2000, false),
    };
  })
  .handler(async ({ data, context }) => {
    const ctx = context as PortalContext;
    const admin = await requireAdmin(ctx);
    const { data: submission, error } = await db(ctx)
      .from("assignment_submissions")
      .select("id, assignment_id")
      .eq("id", data.submissionId)
      .maybeSingle();
    if (error || !submission) throw new Error("This submission could not be found.");
    if (data.mark !== null) {
      const { data: assignment } = await db(ctx)
        .from("assignments")
        .select("max_mark")
        .eq("id", submission.assignment_id)
        .maybeSingle();
      if (
        assignment?.max_mark !== null &&
        assignment?.max_mark !== undefined &&
        data.mark > assignment.max_mark
      ) {
        throw new Error(`The mark cannot be more than ${assignment.max_mark}.`);
      }
    }
    const reopen = data.mark === null && !data.feedback;
    const { error: updateError } = await db(ctx)
      .from("assignment_submissions")
      .update({
        mark: data.mark,
        feedback: data.feedback,
        graded_by: reopen ? null : admin.id,
        graded_at: reopen ? null : new Date().toISOString(),
      })
      .eq("id", data.submissionId);
    if (updateError) throw new Error("The mark could not be saved.");
    return { saved: true as const, reopened: reopen };
  });
