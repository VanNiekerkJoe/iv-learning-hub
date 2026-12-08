import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Check,
  ChevronDown,
  Clock3,
  Download,
  FileText,
  LoaderCircle,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import {
  beginAssignmentSubmission,
  completeAssignmentSubmission,
  deleteAssignment,
  getSubmissionDownloadUrl,
  gradeSubmission,
  listAdminAssignments,
  listMyAssignments,
  saveAssignment,
} from "@/lib/assignments.functions";
import {
  ASSIGNMENT_ACCEPT,
  ASSIGNMENT_BUCKET,
  formatFileSize,
  fromDateTimeLocal,
  submissionState,
  toDateTimeLocal,
  validateAssignmentFile,
  type SubmissionState,
} from "@/lib/assignments-domain";
import { supabase } from "@/integrations/supabase/client";

type MyData = Awaited<ReturnType<typeof listMyAssignments>>;
type MyAssignment = MyData["assignments"][number];
type MySubmission = MyData["submissions"][number];
type AdminData = Awaited<ReturnType<typeof listAdminAssignments>>;
type AdminAssignment = AdminData["assignments"][number];
type AdminSubmission = AdminAssignment["submissions"][number];
type ModuleOption = { id: string; title: string };

function messageFrom(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

function formatWhen(iso: string | null) {
  if (!iso) return "No deadline";
  return new Date(iso).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" });
}

async function downloadSubmission(submissionId: string) {
  const { url } = await getSubmissionDownloadUrl({ data: { submissionId } });
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

const STATE_LABEL: Record<SubmissionState, string> = {
  not_submitted: "Not submitted",
  submitted: "Submitted",
  late: "Submitted late",
  graded: "Marked",
  overdue: "Overdue",
};

const STATE_CLASS: Record<SubmissionState, string> = {
  not_submitted: "not_started",
  submitted: "in_progress",
  late: "in_progress",
  graded: "completed",
  overdue: "overdue",
};

function StatePill({ state }: { state: SubmissionState }) {
  return <span className={`status-pill ${STATE_CLASS[state]}`}>{STATE_LABEL[state]}</span>;
}

/* -------------------------------------------------------------------------- */
/* Student                                                                    */
/* -------------------------------------------------------------------------- */

function SubmitForm({
  assignment,
  submission,
  onDone,
}: {
  assignment: MyAssignment;
  submission: MySubmission | undefined;
  onDone: (message: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [comment, setComment] = useState(submission?.comment ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const closed =
    Boolean(assignment.due_at) &&
    Date.parse(assignment.due_at as string) < Date.now() &&
    !assignment.allow_late;

  function pick(next: File | null) {
    setError("");
    setFile(null);
    if (!next) return;
    try {
      validateAssignmentFile({ name: next.name, type: next.type, size: next.size });
      setFile(next);
    } catch (caught) {
      setError(messageFrom(caught));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setError("Choose the file you want to hand in.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const upload = await beginAssignmentSubmission({
        data: {
          assignmentId: assignment.id,
          file: { name: file.name, type: file.type, size: file.size },
        },
      });
      const { error: uploadError } = await supabase.storage
        .from(ASSIGNMENT_BUCKET)
        .uploadToSignedUrl(upload.path, upload.token, file, {
          contentType: file.type || undefined,
        });
      if (uploadError) {
        throw new Error("Your file could not be uploaded. Check your connection and try again.");
      }
      const result = await completeAssignmentSubmission({
        data: {
          assignmentId: assignment.id,
          path: upload.path,
          fileName: file.name,
          comment,
        },
      });
      setFile(null);
      onDone(
        result.isLate
          ? "Your assignment was submitted after the deadline."
          : "Your assignment was submitted.",
      );
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  if (submission?.graded_at) return null;
  if (closed) {
    return <p className="form-hint">The deadline has passed and late submissions are closed.</p>;
  }

  return (
    <form className="admin-form assignment-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor={`assignment-file-${assignment.id}`}>
        {submission ? "Replace your submission" : "Upload your work"}
      </label>
      <input
        id={`assignment-file-${assignment.id}`}
        className="file-input"
        type="file"
        accept={ASSIGNMENT_ACCEPT}
        onChange={(event) => pick(event.currentTarget.files?.[0] ?? null)}
        disabled={busy}
      />
      <p className="form-hint">
        PDF, Word, PowerPoint, Excel, text, CSV, ZIP, JPG or PNG. Up to 25 MB.
      </p>
      <label htmlFor={`assignment-comment-${assignment.id}`}>
        Note to your administrator <span>(optional)</span>
      </label>
      <textarea
        id={`assignment-comment-${assignment.id}`}
        className="portal-input form-textarea"
        rows={2}
        maxLength={1000}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        disabled={busy}
      />
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button className="brand-button" type="submit" disabled={busy || !file}>
          {busy ? (
            <LoaderCircle className="spin" aria-hidden="true" />
          ) : (
            <Upload aria-hidden="true" />
          )}
          {busy ? "Uploading…" : submission ? "Resubmit" : "Submit assignment"}
        </button>
      </div>
    </form>
  );
}

/**
 * Lists the signed-in student's assignments with a submit form. Pass moduleId to show only one
 * module's assignments. Renders nothing when there are none, or if assignments are not set up yet.
 */
export function StudentAssignments({ moduleId }: { moduleId?: string }) {
  const [data, setData] = useState<MyData | null>(null);
  const [notice, setNotice] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await listMyAssignments());
    } catch (caught) {
      console.warn("Assignments could not be loaded", caught);
      setData(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const modulesById = useMemo(
    () => new Map((data?.modules ?? []).map((module) => [module.id, module.title])),
    [data],
  );
  const submissionsByAssignment = useMemo(
    () => new Map((data?.submissions ?? []).map((row) => [row.assignment_id, row])),
    [data],
  );
  const assignments = (data?.assignments ?? []).filter(
    (assignment) => !moduleId || assignment.module_id === moduleId,
  );
  if (assignments.length === 0) return null;

  const outstanding = assignments.filter(
    (assignment) => !submissionsByAssignment.has(assignment.id),
  ).length;

  return (
    <section className="assignments-section" aria-labelledby="assignments-title">
      <div className="assignments-heading">
        <div>
          <p className="eyebrow">ASSIGNMENTS</p>
          <h2 id="assignments-title">
            {moduleId ? "Assignments for this module" : "Your assignments"}
          </h2>
        </div>
        <span className="status-pill not_started">
          {outstanding === 0 ? "All handed in" : `${outstanding} to submit`}
        </span>
      </div>
      {notice && (
        <p className="admin-notice" role="status">
          {notice}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice("")}>
            <X aria-hidden="true" />
          </button>
        </p>
      )}
      {downloadError && (
        <p className="inline-error" role="alert">
          {downloadError}
        </p>
      )}
      <div className="assignment-list">
        {assignments.map((assignment) => {
          const submission = submissionsByAssignment.get(assignment.id);
          const state = submissionState(assignment, submission);
          const open = openId === assignment.id;
          return (
            <article className="assignment-card" key={assignment.id}>
              <button
                className="assignment-card-head"
                type="button"
                aria-expanded={open}
                onClick={() => setOpenId(open ? null : assignment.id)}
              >
                <span className="assignment-card-title">
                  <strong>{assignment.title}</strong>
                  <small>
                    {modulesById.get(assignment.module_id) ?? "Module"} ·{" "}
                    <Clock3 aria-hidden="true" /> Due {formatWhen(assignment.due_at)}
                  </small>
                </span>
                <StatePill state={state} />
                <ChevronDown className={open ? "open" : ""} aria-hidden="true" />
              </button>
              {open && (
                <div className="assignment-card-body">
                  {assignment.description && (
                    <p className="assignment-instructions">{assignment.description}</p>
                  )}
                  {assignment.max_mark !== null && (
                    <p className="form-hint">Total marks: {assignment.max_mark}</p>
                  )}
                  {submission && (
                    <div className="file-summary">
                      <FileText aria-hidden="true" />
                      <span>
                        {submission.file_name} · {formatFileSize(submission.file_size)} · sent{" "}
                        {formatWhen(submission.submitted_at)}
                      </span>
                      <button
                        className="text-button"
                        type="button"
                        onClick={() =>
                          void downloadSubmission(submission.id).catch((caught) =>
                            setDownloadError(messageFrom(caught)),
                          )
                        }
                      >
                        <Download aria-hidden="true" /> Download
                      </button>
                    </div>
                  )}
                  {submission?.graded_at && (
                    <div className="assignment-result">
                      <strong>
                        Mark:{" "}
                        {submission.mark === null
                          ? "Feedback only"
                          : assignment.max_mark !== null
                            ? `${submission.mark} / ${assignment.max_mark}`
                            : submission.mark}
                      </strong>
                      {submission.feedback && <p>{submission.feedback}</p>}
                    </div>
                  )}
                  <SubmitForm
                    assignment={assignment}
                    submission={submission}
                    onDone={(message) => {
                      setNotice(message);
                      void load();
                    }}
                  />
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Administrator                                                              */
/* -------------------------------------------------------------------------- */

function AssignmentForm({
  modules,
  assignment,
  onClose,
  onSaved,
}: {
  modules: ModuleOption[];
  assignment: AdminAssignment | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [moduleId, setModuleId] = useState(assignment?.module_id ?? modules[0]?.id ?? "");
  const [title, setTitle] = useState(assignment?.title ?? "");
  const [description, setDescription] = useState(assignment?.description ?? "");
  const [dueAt, setDueAt] = useState(toDateTimeLocal(assignment?.due_at ?? null));
  const [allowLate, setAllowLate] = useState(assignment?.allow_late ?? true);
  const [maxMark, setMaxMark] = useState(assignment?.max_mark?.toString() ?? "");
  const [publish, setPublish] = useState(assignment?.is_published ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await saveAssignment({
        data: {
          ...(assignment ? { id: assignment.id } : {}),
          moduleId,
          title,
          description,
          dueAt: fromDateTimeLocal(dueAt),
          allowLate,
          maxMark: maxMark.trim() ? Number(maxMark) : null,
          publish,
        },
      });
      onSaved(
        assignment
          ? "Assignment updated."
          : publish
            ? "Assignment published."
            : "Assignment saved as a draft.",
      );
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="viewer-backdrop">
      <section
        className="content-form-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="assignment-form-title"
      >
        <header className="viewer-header">
          <div>
            <p className="eyebrow">{assignment ? "EDIT ASSIGNMENT" : "NEW ASSIGNMENT"}</p>
            <h2 id="assignment-form-title">
              {assignment ? "Update assignment" : "Create an assignment"}
            </h2>
          </div>
          <button
            className="icon-button"
            type="button"
            onClick={onClose}
            aria-label="Close"
            disabled={busy}
          >
            <X aria-hidden="true" />
          </button>
        </header>
        <form className="admin-form" onSubmit={(event) => void submit(event)}>
          <label htmlFor="assignment-module">Learning module</label>
          <select
            id="assignment-module"
            className="portal-input"
            value={moduleId}
            onChange={(event) => setModuleId(event.target.value)}
            required
          >
            {modules.map((module) => (
              <option key={module.id} value={module.id}>
                {module.title}
              </option>
            ))}
          </select>
          <label htmlFor="assignment-title">Title</label>
          <input
            id="assignment-title"
            className="portal-input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={180}
            required
          />
          <label htmlFor="assignment-description">
            Instructions <span>(optional)</span>
          </label>
          <textarea
            id="assignment-description"
            className="portal-input form-textarea"
            rows={5}
            maxLength={4000}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <label htmlFor="assignment-due">
            Deadline <span>(optional)</span>
          </label>
          <input
            id="assignment-due"
            className="portal-input"
            type="datetime-local"
            value={dueAt}
            onChange={(event) => setDueAt(event.target.value)}
          />
          <label htmlFor="assignment-marks">
            Total marks <span>(optional)</span>
          </label>
          <input
            id="assignment-marks"
            className="portal-input"
            type="number"
            min="1"
            step="any"
            value={maxMark}
            onChange={(event) => setMaxMark(event.target.value)}
          />
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={allowLate}
              onChange={(event) => setAllowLate(event.target.checked)}
            />{" "}
            Accept late submissions (they are flagged as late)
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={publish}
              onChange={(event) => setPublish(event.target.checked)}
            />{" "}
            Publish now — students in this module can see it
          </label>
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
          <div className="form-actions">
            <button className="outline-button" type="button" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="brand-button" type="submit" disabled={busy}>
              {busy ? (
                <LoaderCircle className="spin" aria-hidden="true" />
              ) : (
                <Check aria-hidden="true" />
              )}
              {busy ? "Saving…" : "Save assignment"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function GradeDialog({
  assignment,
  submission,
  onClose,
  onSaved,
}: {
  assignment: AdminAssignment;
  submission: AdminSubmission;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [mark, setMark] = useState(submission.mark?.toString() ?? "");
  const [feedback, setFeedback] = useState(submission.feedback);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await gradeSubmission({
        data: {
          submissionId: submission.id,
          mark: mark.trim() ? Number(mark) : null,
          feedback,
        },
      });
      onSaved(result.reopened ? "Submission reopened for resubmission." : "Mark saved.");
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="viewer-backdrop">
      <section
        className="content-form-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="grade-title"
      >
        <header className="viewer-header">
          <div>
            <p className="eyebrow">{assignment.title.toUpperCase()}</p>
            <h2 id="grade-title">Mark {submission.student_name}</h2>
          </div>
          <button
            className="icon-button"
            type="button"
            onClick={onClose}
            aria-label="Close"
            disabled={busy}
          >
            <X aria-hidden="true" />
          </button>
        </header>
        <form className="admin-form" onSubmit={(event) => void submit(event)}>
          <label htmlFor="grade-mark">
            Mark{assignment.max_mark !== null ? ` (out of ${assignment.max_mark})` : ""}
          </label>
          <input
            id="grade-mark"
            className="portal-input"
            type="number"
            min="0"
            step="any"
            max={assignment.max_mark ?? undefined}
            value={mark}
            onChange={(event) => setMark(event.target.value)}
          />
          <label htmlFor="grade-feedback">
            Feedback <span>(optional)</span>
          </label>
          <textarea
            id="grade-feedback"
            className="portal-input form-textarea"
            rows={4}
            maxLength={2000}
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
          />
          <p className="form-hint">
            Leave the mark and feedback empty to reopen this submission so the student can resubmit.
          </p>
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
          <div className="form-actions">
            <button className="outline-button" type="button" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button className="brand-button" type="submit" disabled={busy}>
              {busy ? (
                <LoaderCircle className="spin" aria-hidden="true" />
              ) : (
                <Check aria-hidden="true" />
              )}
              Save
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

export function AdminAssignments({
  modules,
  preview = false,
}: {
  modules: ModuleOption[];
  preview?: boolean;
}) {
  const [data, setData] = useState<AdminData | null>(null);
  const [loading, setLoading] = useState(!preview);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<AdminAssignment | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [grading, setGrading] = useState<{
    assignment: AdminAssignment;
    submission: AdminSubmission;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AdminAssignment | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (preview) return;
    setLoading(true);
    setError("");
    try {
      setData(await listAdminAssignments());
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setLoading(false);
    }
  }, [preview]);

  useEffect(() => {
    void load();
  }, [load]);

  const modulesById = useMemo(
    () => new Map(modules.map((module) => [module.id, module.title])),
    [modules],
  );
  const visible = (data?.assignments ?? []).filter(
    (assignment) => moduleFilter === "all" || assignment.module_id === moduleFilter,
  );

  async function remove(assignment: AdminAssignment) {
    setBusy(true);
    try {
      await deleteAssignment({ data: { id: assignment.id } });
      setConfirmDelete(null);
      setNotice("Assignment and its submissions were deleted.");
      await load();
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(false);
    }
  }

  if (preview) {
    return (
      <section className="empty-state">
        <h2>Assignments</h2>
        <p>Assignments are not available in sample preview mode.</p>
      </section>
    );
  }

  return (
    <div className="admin-assignments">
      <div className="assignments-toolbar">
        <select
          className="portal-input"
          aria-label="Filter by module"
          value={moduleFilter}
          onChange={(event) => setModuleFilter(event.target.value)}
        >
          <option value="all">All modules</option>
          {modules.map((module) => (
            <option key={module.id} value={module.id}>
              {module.title}
            </option>
          ))}
        </select>
        <button
          className="brand-button"
          type="button"
          onClick={() => {
            setEditing(null);
            setFormOpen(true);
          }}
          disabled={modules.length === 0}
        >
          <Plus aria-hidden="true" /> New assignment
        </button>
      </div>
      {notice && (
        <p className="admin-notice" role="status">
          {notice}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice("")}>
            <X aria-hidden="true" />
          </button>
        </p>
      )}
      {error && (
        <div className="admin-error" role="alert">
          <span>{error}</span>
          <div className="admin-error-actions">
            <button type="button" className="text-button" onClick={() => void load()}>
              Retry loading
            </button>
          </div>
        </div>
      )}
      {loading && !data && (
        <p className="form-hint">
          <LoaderCircle className="spin" aria-hidden="true" /> Loading assignments…
        </p>
      )}
      {data && visible.length === 0 && (
        <section className="empty-state compact-empty">
          <h2>No assignments yet</h2>
          <p>Create an assignment and students in that module can start submitting their work.</p>
        </section>
      )}
      <div className="assignment-list">
        {visible.map((assignment) => {
          const open = openId === assignment.id;
          const handedIn = assignment.submissions.length;
          return (
            <article className="assignment-card" key={assignment.id}>
              <button
                className="assignment-card-head"
                type="button"
                aria-expanded={open}
                onClick={() => setOpenId(open ? null : assignment.id)}
              >
                <span className="assignment-card-title">
                  <strong>{assignment.title}</strong>
                  <small>
                    {modulesById.get(assignment.module_id) ?? "Module"} · Due{" "}
                    {formatWhen(assignment.due_at)}
                  </small>
                </span>
                <span
                  className={`status-pill ${assignment.is_published ? "completed" : "not_started"}`}
                >
                  {assignment.is_published ? "Published" : "Draft"}
                </span>
                <span className="status-pill in_progress">
                  {handedIn} of {handedIn + assignment.missing.length} submitted
                </span>
                <ChevronDown className={open ? "open" : ""} aria-hidden="true" />
              </button>
              {open && (
                <div className="assignment-card-body">
                  {assignment.description && (
                    <p className="assignment-instructions">{assignment.description}</p>
                  )}
                  <div className="assignment-actions">
                    <button
                      className="outline-button"
                      type="button"
                      onClick={() => {
                        setEditing(assignment);
                        setFormOpen(true);
                      }}
                    >
                      <Pencil aria-hidden="true" /> Edit
                    </button>
                    <button
                      className="outline-button"
                      type="button"
                      onClick={() => setConfirmDelete(assignment)}
                    >
                      <Trash2 aria-hidden="true" /> Delete
                    </button>
                  </div>
                  <h3 className="assignment-subheading">Submissions ({handedIn})</h3>
                  {handedIn === 0 ? (
                    <p className="form-hint">Nothing has been submitted yet.</p>
                  ) : (
                    <ul className="submission-list">
                      {assignment.submissions.map((submission) => (
                        <li key={submission.id} className="submission-row">
                          <div className="submission-who">
                            <strong>{submission.student_name}</strong>
                            <small>
                              {submission.student_number} · {formatWhen(submission.submitted_at)}
                              {submission.attempt_count > 1
                                ? ` · attempt ${submission.attempt_count}`
                                : ""}
                            </small>
                            <small>
                              {submission.file_name} · {formatFileSize(submission.file_size)}
                            </small>
                            {submission.comment && (
                              <small className="submission-comment">“{submission.comment}”</small>
                            )}
                          </div>
                          <StatePill state={submissionState(assignment, submission)} />
                          <span className="submission-mark">
                            {submission.graded_at
                              ? submission.mark === null
                                ? "Feedback"
                                : assignment.max_mark !== null
                                  ? `${submission.mark}/${assignment.max_mark}`
                                  : submission.mark
                              : "—"}
                          </span>
                          <button
                            className="outline-button"
                            type="button"
                            onClick={() =>
                              void downloadSubmission(submission.id).catch((caught) =>
                                setError(messageFrom(caught)),
                              )
                            }
                          >
                            <Download aria-hidden="true" /> Open
                          </button>
                          <button
                            className="outline-button"
                            type="button"
                            onClick={() => setGrading({ assignment, submission })}
                          >
                            {submission.graded_at ? "Edit mark" : "Mark"}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {assignment.missing.length > 0 && (
                    <>
                      <h3 className="assignment-subheading">
                        Not yet submitted ({assignment.missing.length})
                      </h3>
                      <ul className="missing-list">
                        {assignment.missing.map((student) => (
                          <li key={student.id}>
                            {student.name} <small>{student.student_number}</small>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
      {formOpen && (
        <AssignmentForm
          modules={modules}
          assignment={editing}
          onClose={() => setFormOpen(false)}
          onSaved={(message) => {
            setFormOpen(false);
            setNotice(message);
            void load();
          }}
        />
      )}
      {grading && (
        <GradeDialog
          assignment={grading.assignment}
          submission={grading.submission}
          onClose={() => setGrading(null)}
          onSaved={(message) => {
            setGrading(null);
            setNotice(message);
            void load();
          }}
        />
      )}
      {confirmDelete && (
        <div className="viewer-backdrop">
          <section
            className="content-form-card"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-assignment-title"
          >
            <header className="viewer-header">
              <div>
                <p className="eyebrow">DELETE ASSIGNMENT</p>
                <h2 id="delete-assignment-title">Delete “{confirmDelete.title}”?</h2>
              </div>
            </header>
            <div className="admin-form">
              <p>
                This permanently deletes the assignment and all {confirmDelete.submissions.length}{" "}
                submitted file(s). This cannot be undone.
              </p>
              <div className="form-actions">
                <button
                  className="outline-button"
                  type="button"
                  onClick={() => setConfirmDelete(null)}
                  disabled={busy}
                >
                  Cancel
                </button>
                <button
                  className="brand-button"
                  type="button"
                  onClick={() => void remove(confirmDelete)}
                  disabled={busy}
                >
                  {busy ? (
                    <LoaderCircle className="spin" aria-hidden="true" />
                  ) : (
                    <Trash2 aria-hidden="true" />
                  )}
                  Delete permanently
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
