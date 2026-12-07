import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import {
  deleteAssignment,
  getAssignmentSubmissionFile,
  listAdminAssignments,
  listAssignmentSubmissions,
  listStudentAssignments,
  reviewAssignmentSubmission,
  saveAssignment,
  submitAssignment,
  type AssignmentInput,
} from "@/lib/portal.functions";

const BLUE = "#00AEEF";
const RED = "#D4202A";
const ORANGE = "#F5A31A";

type StudentAssignmentRow = Awaited<
  ReturnType<typeof listStudentAssignments>
>["assignments"][number];
type AdminAssignmentRow = Awaited<
  ReturnType<typeof listAdminAssignments>
>["assignments"][number];

function statusLabel(assignment: StudentAssignmentRow) {
  const sub = assignment.my_submission;
  if (!sub) return { text: "Not submitted", color: ORANGE };
  if (sub.status === "marked") return { text: `Marked${sub.marks != null ? ` · ${sub.marks}/${assignment.max_marks ?? "?"}` : ""}`, color: BLUE };
  if (sub.status === "returned") return { text: "Returned for changes", color: RED };
  return { text: "Submitted", color: BLUE };
}

function isOverdue(dueAt: string | null, submitted: boolean) {
  return !submitted && !!dueAt && Date.parse(dueAt) < Date.now();
}

/* ------------------------------ Student side ------------------------------ */

export function StudentAssignmentsPanel({ moduleId }: { moduleId?: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof listStudentAssignments>> | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = () => listStudentAssignments().then(setData).catch((e) => toast.error(e.message));
  useEffect(() => { void load(); }, []);

  if (!data) return <p className="py-8 text-center text-muted-foreground">Loading assignments…</p>;
   const visibleAssignments = moduleId 
    ? data.assignments.filter(a => a.module_id === moduleId) 
    : data.assignments;

  if (visibleAssignments.length === 0)
    return <p className="py-8 text-center text-muted-foreground">No assignments have been published for your modules yet.</p>;

  return (
    <div className="space-y-4">
         {visibleAssignments.map((assignment) => {
        const badge = statusLabel(assignment);
        const overdue = isOverdue(assignment.due_at, !!assignment.my_submission);
        const open = openId === assignment.id;
        return (
          <div key={assignment.id} className="rounded-lg border bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-bold">{assignment.title}</h3>
                <p className="text-sm text-muted-foreground">{assignment.modules?.title}</p>
              </div>
              <div className="flex items-center gap-3">
                <span className="rounded-full px-3 py-1 text-xs font-semibold text-white" style={{ backgroundColor: badge.color }}>
                  {badge.text}
                </span>
                <Button size="sm" style={{ backgroundColor: BLUE }} onClick={() => setOpenId(open ? null : assignment.id)}>
                  {open ? "Close" : assignment.my_submission ? "View / update" : "Open"}
                </Button>
              </div>
            </div>
            {assignment.due_at && (
              <p className={`mt-2 text-sm ${overdue ? "font-semibold" : "text-muted-foreground"}`} style={overdue ? { color: RED } : undefined}>
                Due: {new Date(assignment.due_at).toLocaleString()}{overdue ? " — overdue" : ""}
                {assignment.max_marks != null ? ` · Max ${assignment.max_marks} marks` : ""}
              </p>
            )}
            {open && (
              <AssignmentSubmissionForm
                assignment={assignment}
                busy={savingId === assignment.id}
                onSubmit={async (textAnswer, file) => {
                  setSavingId(assignment.id);
                  try {
                    let uploaded: { name: string; path: string } | null = null;
                    if (file) {
                      const path = `${data.profile.id}/${assignment.id}/${crypto.randomUUID()}-${file.name.replace(/[^\w.\-]+/g, "_")}`;
                      const { error } = await supabase.storage
                        .from("iv-assignment-submissions")
                        .upload(path, file, { upsert: true });
                      if (error) throw new Error("Your file could not be uploaded.");
                      uploaded = { name: file.name, path };
                    }
                    await submitAssignment({ data: { assignmentId: assignment.id, textAnswer, file: uploaded } });
                    toast.success("Assignment submitted.");
                    setOpenId(null);
                    await load();
                  } catch (error) {
                    toast.error(error instanceof Error ? error.message : "Submission failed.");
                  } finally {
                    setSavingId(null);
                  }
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function AssignmentSubmissionForm({
  assignment,
  busy,
  onSubmit,
}: {
  assignment: StudentAssignmentRow;
  busy: boolean;
  onSubmit: (textAnswer: string, file: File | null) => Promise<void>;
}) {
  const existing = assignment.my_submission;
  const [text, setText] = useState(existing?.text_answer ?? "");
  const [file, setFile] = useState<File | null>(null);
  const locked = existing?.status === "marked";

  return (
    <div className="mt-4 space-y-3 border-t pt-4">
      {assignment.instructions && (
        <div className="rounded-md bg-muted p-3 text-sm whitespace-pre-wrap">{assignment.instructions}</div>
      )}
      {locked ? (
        <div className="space-y-2 text-sm">
          <p className="font-semibold" style={{ color: BLUE }}>Your submission</p>
          {existing.file_name && <p>Attached file: {existing.file_name}</p>}
          {existing.text_answer && <p className="whitespace-pre-wrap">{existing.text_answer}</p>}
          {existing.feedback && (
            <div className="rounded-md border p-3">
              <p className="font-semibold">Feedback from your facilitator</p>
              <p className="whitespace-pre-wrap">{existing.feedback}</p>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="space-y-1">
            <Label htmlFor={`answer-${assignment.id}`}>Your written answer</Label>
            <Textarea id={`answer-${assignment.id}`} rows={6} value={text} onChange={(e) => setText(e.target.value)}
              placeholder="Type your answer here, or attach a file below (or both)." />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`file-${assignment.id}`}>Attach a file (PDF, Word, images — max 25 MB)</Label>
            <Input id={`file-${assignment.id}`} type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            {existing?.file_name && !file && <p className="text-sm text-muted-foreground">Currently attached: {existing.file_name}</p>}
          </div>
          <Button disabled={busy} style={{ backgroundColor: BLUE }} onClick={() => void onSubmit(text, file)}>
            {busy ? "Submitting…" : existing ? "Update submission" : "Submit assignment"}
          </Button>
          {existing?.status === "returned" && existing.feedback && (
            <div className="rounded-md border p-3 text-sm">
              <p className="font-semibold" style={{ color: RED }}>Returned for changes</p>
              <p className="whitespace-pre-wrap">{existing.feedback}</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ------------------------------- Admin side ------------------------------- */

export function AdminAssignmentsPanel() {
  const [data, setData] = useState<Awaited<ReturnType<typeof listAdminAssignments>> | null>(null);
  const [editing, setEditing] = useState<Partial<AssignmentInput> | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);

  const load = () => listAdminAssignments().then(setData).catch((e) => toast.error(e.message));
  useEffect(() => { void load(); }, []);

  if (!data) return <p className="py-8 text-center text-muted-foreground">Loading…</p>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold">Assignments</h2>
        <Button style={{ backgroundColor: BLUE }} onClick={() =>
          setEditing({ moduleId: data.modules[0]?.id ?? "", title: "", instructions: "", dueAt: null, maxMarks: null, isPublished: false })
        }>
          + Create assignment
        </Button>
      </div>

      {editing && (
        <AssignmentForm
          modules={data.modules}
          initial={editing}
          onCancel={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); }}
        />
      )}

      {data.assignments.length === 0 ? (
        <p className="text-muted-foreground">No assignments yet. Click “Create assignment” to set the first one.</p>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          {data.assignments.map((assignment) => (
            <div key={assignment.id} className="flex flex-wrap items-center justify-between gap-2 border-b p-4 last:border-b-0">
              <div>
                <p className="font-semibold">{assignment.title}</p>
                <p className="text-sm text-muted-foreground">
                  {data.modules.find((m) => m.id === assignment.module_id)?.title ?? "Unknown module"}
                  {assignment.due_at ? ` · Due ${new Date(assignment.due_at).toLocaleString()}` : ""}
                  {!assignment.is_published ? " · Draft (hidden from students)" : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setViewingId(viewingId === assignment.id ? null : assignment.id)}>
                  Submissions ({assignment.submission_count})
                </Button>
                <Button size="sm" variant="outline" onClick={() =>
                  setEditing({ id: assignment.id, moduleId: assignment.module_id, title: assignment.title,
                    instructions: assignment.instructions, dueAt: assignment.due_at, maxMarks: assignment.max_marks,
                    isPublished: assignment.is_published })
                }>
                  Edit
                </Button>
                <Button size="sm" variant="destructive" onClick={() => {
                  if (window.confirm(`Remove '${assignment.title}'? Students will no longer see it and its submissions will be deleted.`)) {
                    deleteAssignment({ data: { assignmentId: assignment.id } })
                      .then(() => { toast.success("Assignment removed."); void load(); })
                      .catch((e) => toast.error(e.message));
                  }
                }}>
                  Delete
                </Button>
              </div>
              {viewingId === assignment.id && <SubmissionsList assignmentId={assignment.id} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function AssignmentForm({
  modules,
  initial,
  onCancel,
  onSaved,
}: {
  modules: { id: string; title: string }[];
  initial: Partial<AssignmentInput>;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<AssignmentInput>({
    id: initial.id,
    moduleId: initial.moduleId ?? modules[0]?.id ?? "",
    title: initial.title ?? "",
    instructions: initial.instructions ?? "",
    dueAt: initial.dueAt ?? null,
    maxMarks: initial.maxMarks ?? null,
    isPublished: initial.isPublished ?? false,
  });
  const [busy, setBusy] = useState(false);

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label>Module</Label>
          <select className="h-9 w-full rounded-md border bg-transparent px-2" value={form.moduleId}
            onChange={(e) => setForm({ ...form, moduleId: e.target.value })}>
            {modules.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label>Title</Label>
          <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Module 2 written test" />
        </div>
        <div className="space-y-1">
          <Label>Due date (optional)</Label>
          <Input type="datetime-local" value={form.dueAt ? form.dueAt.slice(0, 16) : ""}
            onChange={(e) => setForm({ ...form, dueAt: e.target.value ? new Date(e.target.value).toISOString() : null })} />
        </div>
        <div className="space-y-1">
          <Label>Maximum marks (optional)</Label>
          <Input type="number" min={0} value={form.maxMarks ?? ""} onChange={(e) =>
            setForm({ ...form, maxMarks: e.target.value === "" ? null : Number(e.target.value) })} />
        </div>
      </div>
      <div className="space-y-1">
        <Label>Instructions for students</Label>
        <Textarea rows={4} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.isPublished} onChange={(e) => setForm({ ...form, isPublished: e.target.checked })} />
        Publish — students can see and submit this assignment
      </label>
      <div className="flex gap-2">
        <Button disabled={busy} style={{ backgroundColor: BLUE }} onClick={() => {
          setBusy(true);
          saveAssignment({ data: form })
            .then(() => { toast.success("Assignment saved."); onSaved(); })
            .catch((e) => toast.error(e.message))
            .finally(() => setBusy(false));
        }}>
          {busy ? "Saving…" : "Save assignment"}
        </Button>
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

function SubmissionsList({ assignmentId }: { assignmentId: string }) {
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof listAssignmentSubmissions>> | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    listAssignmentSubmissions({ data: { assignmentId } }).then(setDetail).catch((e) => setError(e.message));
  }, [assignmentId]);

  if (error) return <p className="w-full text-sm" style={{ color: RED }}>{error}</p>;
  if (!detail) return <p className="w-full text-sm text-muted-foreground">Loading submissions…</p>;
  if (detail.submissions.length === 0)
    return <p className="w-full text-sm text-muted-foreground">No submissions yet.</p>;

  return (
    <div className="w-full space-y-3 border-t pt-3">
      {detail.submissions.map((submission) => (
        <div key={submission.id} className="rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">{submission.profiles?.full_name} ({submission.profiles?.student_id})</p>
            <p className="text-sm text-muted-foreground">
              {new Date(submission.submitted_at).toLocaleString()} · {submission.status}
            </p>
          </div>
          {submission.text_answer && <p className="mt-2 whitespace-pre-wrap text-sm">{submission.text_answer}</p>}
          {submission.file_path && (
            <button className="mt-2 text-sm font-semibold underline" style={{ color: BLUE }}
              onClick={() =>
                getAssignmentSubmissionFile({ data: { submissionId: submission.id } })
                  .then((r) => window.open(r.url, "_blank", "noopener"))
                  .catch((e) => toast.error(e.message))
              }>
              Download attached file ({submission.file_name})
            </button>
          )}
          {submission.status === "marked" && submission.marks != null && (
            <p className="mt-2 text-sm font-semibold">Marked: {submission.marks}/{detail.assignment.max_marks ?? "?"}</p>
          )}
          {submission.feedback && (
            <p className="mt-1 text-sm whitespace-pre-wrap text-muted-foreground">Feedback: {submission.feedback}</p>
          )}
          <ReviewForm submissionId={submission.id} disabled={submission.status !== "submitted"} />
        </div>
      ))}
    </div>
  );
}

function ReviewForm({ submissionId, disabled }: { submissionId: string; disabled: boolean }) {
  const [marks, setMarks] = useState<string>("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  return (
    <div className="mt-3 space-y-2 border-t pt-2">
      {!open ? (
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          {disabled ? "Edit review" : "Review / mark"}
        </Button>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input type="number" min={0} placeholder="Marks" value={marks} onChange={(e) => setMarks(e.target.value)} />
            <Input placeholder="Feedback for the student" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} style={{ backgroundColor: BLUE }} onClick={() => {
              setBusy(true);
              reviewAssignmentSubmission({ data: { submissionId, status: "marked", marks: marks === "" ? null : Number(marks), feedback } })
                .then(() => toast.success("Submission marked."))
                .catch((e) => toast.error(e.message))
                .finally(() => setBusy(false));
            }}>
              Mark
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => {
              setBusy(true);
              reviewAssignmentSubmission({ data: { submissionId, status: "returned", marks: null, feedback } })
                .then(() => toast.success("Returned to student for changes."))
                .catch((e) => toast.error(e.message))
                .finally(() => setBusy(false));
            }}>
              Return for changes
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </>
      )}
    </div>
  );
}