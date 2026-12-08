import { describe, expect, it } from "vitest";

import {
  formatFileSize,
  fromDateTimeLocal,
  submissionState,
  toDateTimeLocal,
  validateAssignmentFile,
} from "@/lib/assignments-domain";

describe("validateAssignmentFile", () => {
  it("accepts a normal PDF", () => {
    expect(
      validateAssignmentFile({ name: "essay.pdf", type: "application/pdf", size: 1000 }),
    ).toEqual({
      name: "essay.pdf",
      type: "application/pdf",
      size: 1000,
    });
  });

  it("accepts Office files when the browser leaves the type blank", () => {
    expect(() => validateAssignmentFile({ name: "work.docx", type: "", size: 10 })).not.toThrow();
  });

  it("rejects unsupported extensions, mismatched types, empty and oversized files", () => {
    expect(() => validateAssignmentFile({ name: "run.exe", type: "", size: 10 })).toThrow();
    expect(() => validateAssignmentFile({ name: "a.pdf", type: "image/png", size: 10 })).toThrow();
    expect(() =>
      validateAssignmentFile({ name: "a.pdf", type: "application/pdf", size: 0 }),
    ).toThrow();
    expect(() =>
      validateAssignmentFile({ name: "a.pdf", type: "application/pdf", size: 26 * 1024 * 1024 }),
    ).toThrow(/25 MB/);
    expect(() => validateAssignmentFile(undefined)).toThrow();
  });
});

describe("submissionState", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const past = "2026-12-01T12:00:00Z";
  const future = "2026-12-20T12:00:00Z";

  it("describes where an assignment stands", () => {
    expect(submissionState({ due_at: future }, undefined, now)).toBe("not_submitted");
    expect(submissionState({ due_at: past }, undefined, now)).toBe("overdue");
    expect(submissionState({ due_at: null }, undefined, now)).toBe("not_submitted");
    expect(submissionState({ due_at: past }, { is_late: false, graded_at: null }, now)).toBe(
      "submitted",
    );
    expect(submissionState({ due_at: past }, { is_late: true, graded_at: null }, now)).toBe("late");
    expect(submissionState({ due_at: past }, { is_late: true, graded_at: past }, now)).toBe(
      "graded",
    );
  });
});

describe("formatting helpers", () => {
  it("formats file sizes", () => {
    expect(formatFileSize(500)).toBe("500 B");
    expect(formatFileSize(2048)).toBe("2 KB");
    expect(formatFileSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("round-trips datetime-local values", () => {
    const iso = "2026-12-10T08:30:00.000Z";
    expect(fromDateTimeLocal(toDateTimeLocal(iso))).toBe(iso);
    expect(toDateTimeLocal(null)).toBe("");
    expect(fromDateTimeLocal("")).toBeNull();
  });
});
