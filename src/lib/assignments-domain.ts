export const ASSIGNMENT_BUCKET = "assignment-submissions";
export const MAX_ASSIGNMENT_FILE_SIZE = 25 * 1024 * 1024;

export type AssignmentFileInput = { name: string; type: string; size: number };

/** File types students may hand in, keyed by extension. Mirrors the storage bucket's allowed types. */
export const ASSIGNMENT_FILE_TYPES: Record<string, string[]> = {
  pdf: ["application/pdf"],
  doc: ["application/msword"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ppt: ["application/vnd.ms-powerpoint"],
  pptx: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  xls: ["application/vnd.ms-excel"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  txt: ["text/plain"],
  csv: ["text/csv", "application/vnd.ms-excel", "text/plain"],
  zip: ["application/zip", "application/x-zip-compressed"],
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  png: ["image/png"],
};

export const ASSIGNMENT_ACCEPT = Object.keys(ASSIGNMENT_FILE_TYPES)
  .map((extension) => `.${extension}`)
  .join(",");

export const ASSIGNMENT_ALLOWED_MIME_TYPES = [
  ...new Set(Object.values(ASSIGNMENT_FILE_TYPES).flat()),
];

/** Throws a student-friendly message when the file is not acceptable; returns the cleaned details. */
export function validateAssignmentFile(file: AssignmentFileInput | undefined) {
  const name = typeof file?.name === "string" ? file.name.trim() : "";
  if (!name || name.length > 180) throw new Error("Choose a file with a shorter name.");
  const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
  const allowedTypes = ASSIGNMENT_FILE_TYPES[extension];
  if (!allowedTypes) {
    throw new Error("Upload a PDF, Word, PowerPoint, Excel, text, CSV, ZIP, JPG or PNG file.");
  }
  // Browsers sometimes leave the type blank for Office files, so only reject a clearly wrong one.
  if (file?.type && !allowedTypes.includes(file.type)) {
    throw new Error("The file type does not match its file name.");
  }
  if (!Number.isFinite(file?.size) || (file?.size ?? 0) <= 0) {
    throw new Error("This file is empty.");
  }
  if ((file?.size ?? 0) > MAX_ASSIGNMENT_FILE_SIZE) {
    throw new Error("Files must be smaller than 25 MB.");
  }
  return { name, type: file?.type ?? "", size: file?.size ?? 0 };
}

export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type SubmissionState = "not_submitted" | "submitted" | "late" | "graded" | "overdue";

/** The one label a student sees for where an assignment stands. */
export function submissionState(
  assignment: { due_at: string | null },
  submission: { is_late: boolean; graded_at: string | null } | undefined,
  now = Date.now(),
): SubmissionState {
  if (submission?.graded_at) return "graded";
  if (submission) return submission.is_late ? "late" : "submitted";
  if (assignment.due_at && Date.parse(assignment.due_at) < now) return "overdue";
  return "not_submitted";
}

/** Value for <input type="datetime-local"> in the user's own time zone. */
export function toDateTimeLocal(iso: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const offsetMs = date.getTimezoneOffset() * 60 * 1000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

export function fromDateTimeLocal(value: string) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
