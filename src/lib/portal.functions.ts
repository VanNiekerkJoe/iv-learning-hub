import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/integrations/supabase/types";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  isRecentlyDeleted,
  readPasswordState,
  registrationReference,
  STARTER_MODULES,
  validateNewPassword,
} from "@/lib/learning-domain";

type PortalDb = SupabaseClient<Database>;

type PortalContext = {
  userId: string;
  claims: { email?: string };
  supabase: PortalDb;
};

type RegistrationDocumentInput = {
  name: string;
  type: string;
  size: number;
};

export type StudentRegistrationInput = {
  fullNames: string;
  surname: string;
  cellPhone: string;
  southAfricanIdNumber: string;
  passportNumber: string;
  passportCountry: string;
  gender: string;
  disability: string;
  ethnicity: string;
  homeLanguage: string;
  fullHomeAddress: string;
  province: string;
  postalCode: string;
  email: string;
  passedGrade12: boolean;
  qualificationName: string;
  employedAtRealEstateCompany: boolean;
  realEstateCompany: string;
  paymentPlan: "once_off" | "monthly";
  declarationAccepted: boolean;
  signatureName: string;
  signatureDate: string;
  documents: {
    identity: RegistrationDocumentInput;
    education: RegistrationDocumentInput;
    ffc?: RegistrationDocumentInput;
  };
  website: string;
};

export type AssignmentInput = {
  id?: string;
  moduleId: string;
  title: string;
  instructions: string;
  dueAt: string | null;
  maxMarks: number | null;
  isPublished: boolean;
};

const REGISTRATION_BUCKET = "student-registration-documents";
const MAX_REGISTRATION_FILE_SIZE = 10 * 1024 * 1024;

const ASSIGNMENT_BUCKET = "iv-assignment-submissions";
const MAX_ASSIGNMENT_FILE_SIZE = 25 * 1024 * 1024;

function cleanRegistrationText(value: unknown, field: string, maxLength = 500) {
  if (typeof value !== "string") throw new Error(`${field} is required.`);
  const clean = value.trim();
  if (!clean || clean.length > maxLength) {
    throw new Error(`${field} must be between 1 and ${maxLength} characters.`);
  }
  return clean;
}

function validateRegistrationDocument(document: RegistrationDocumentInput, field: string) {
  const name = cleanRegistrationText(document?.name, `${field} file name`, 180);
  if (!["application/pdf", "image/jpeg", "image/png"].includes(document?.type)) {
    throw new Error(`${field} must be a PDF, JPG, or PNG file.`);
  }
  if (
    !Number.isFinite(document?.size) ||
    document.size <= 0 ||
    document.size > MAX_REGISTRATION_FILE_SIZE
  ) {
    throw new Error(`${field} must be smaller than 10 MB.`);
  }
  const extension = name.split(".").at(-1)?.toLowerCase();
  const expectedExtensions: Record<string, string[]> = {
    "application/pdf": ["pdf"],
    "image/jpeg": ["jpg", "jpeg"],
    "image/png": ["png"],
  };
  if (!extension || !(expectedExtensions[document.type] ?? []).includes(extension)) {
    throw new Error(`${field} file type does not match its file name.`);
  }
  return { name, type: document.type, size: document.size };
}

function validateStudentRegistration(input: StudentRegistrationInput) {
  if (input.website) return null;
  const southAfricanIdNumber = String(input.southAfricanIdNumber ?? "").trim();
  const passportNumber = String(input.passportNumber ?? "").trim();
  if (!southAfricanIdNumber && !passportNumber) {
    throw new Error("Enter a South African ID number or passport number.");
  }
  if (southAfricanIdNumber && !/^\d{13}$/.test(southAfricanIdNumber)) {
    throw new Error("The South African ID number must contain 13 digits.");
  }
  if (passportNumber && !input.passportCountry?.trim()) {
    throw new Error("Enter the country that issued the passport.");
  }
  if (!input.passedGrade12) {
    throw new Error("Confirm that you passed Grade 12 before registering.");
  }
  if (
    !["once_off", "monthly"].includes(input.paymentPlan) ||
    typeof input.declarationAccepted !== "boolean" ||
    !input.declarationAccepted
  ) {
    throw new Error("Choose a payment plan and accept the registration declaration.");
  }
  if (
    typeof input.employedAtRealEstateCompany !== "boolean" ||
    (input.employedAtRealEstateCompany && !input.realEstateCompany?.trim())
  ) {
    throw new Error("Enter the real estate company where you are employed.");
  }
  const email = cleanRegistrationText(input.email, "Email address", 180).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
  const signatureDate = cleanRegistrationText(input.signatureDate, "Signature date", 20);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(signatureDate)) throw new Error("Choose a valid signature date.");
  return {
    fullNames: cleanRegistrationText(input.fullNames, "Full names", 180),
    surname: cleanRegistrationText(input.surname, "Surname", 120),
    cellPhone: cleanRegistrationText(input.cellPhone, "Cell phone number", 40),
    southAfricanIdNumber: southAfricanIdNumber || "",
    passportNumber: passportNumber || "",
    passportCountry: String(input.passportCountry ?? "").trim(),
    gender: cleanRegistrationText(input.gender, "Gender", 50),
    disability: cleanRegistrationText(input.disability, "Disability", 200),
    ethnicity: cleanRegistrationText(input.ethnicity, "Ethnicity", 50),
    homeLanguage: cleanRegistrationText(input.homeLanguage, "Home language", 100),
    fullHomeAddress: cleanRegistrationText(input.fullHomeAddress, "Full home address", 600),
    province: cleanRegistrationText(input.province, "Province", 100),
    postalCode: cleanRegistrationText(input.postalCode, "Postal code", 20),
    email,
    passedGrade12: input.passedGrade12,
    qualificationName: cleanRegistrationText(input.qualificationName, "Qualification name", 240),
    employedAtRealEstateCompany: input.employedAtRealEstateCompany,
    realEstateCompany: String(input.realEstateCompany ?? "").trim(),
    paymentPlan: input.paymentPlan,
    declarationAccepted: true,
    signatureName: cleanRegistrationText(input.signatureName, "Signature", 240),
    signatureDate,
    documents: {
      identity: validateRegistrationDocument(input.documents?.identity, "ID or passport"),
      education: validateRegistrationDocument(input.documents?.education, "Matric document"),
      ffc: input.employedAtRealEstateCompany
        ? validateRegistrationDocument(input.documents?.ffc!, "Fidelity Fund Certificate")
        : undefined,
    },
  };
}

async function hashRegistrationToken(token: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function registrationPath(registrationId: string, kind: string, fileName: string) {
  const extension = fileName.split(".").at(-1)?.toLowerCase() ?? "pdf";
  return `${registrationId}/${kind}.${extension}`;
}

const PASSWORD_CHANGE_REQUIRED_MESSAGE = "Please create your own password before continuing.";
const PASSWORD_RESET_REPEAT_WINDOW_MS = 10 * 60 * 1000;

function generateTemporaryPassword() {
  return `IV!${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

async function requireActiveProfile(
  context: PortalContext,
  options: { allowPasswordChange?: boolean } = {},
) {
  const { data: profile, error } = await context.supabase
    .from("profiles")
    .select("id, full_name, student_id, role, active, terms_accepted_at")
    .eq("id", context.userId)
    .maybeSingle();

  if (error || !profile) throw new Error("Your learning account could not be found.");
  if (!profile.active)
    throw new Error("This account is currently inactive. Contact IV Consulting for help.");

  let mustChangePassword = false;
  let passwordChangedAt: string | null = null;
  let passwordResetRequestedAt: string | null = null;
  if (process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: authUser, error: authError } = await supabaseAdmin.auth.admin.getUserById(
      context.userId,
    );
    if (authError || !authUser.user) throw new Error("Your account could not be verified.");
    const passwordState = readPasswordState(authUser.user.app_metadata);
    mustChangePassword = passwordState.mustChange;
    passwordChangedAt = passwordState.changedAt;
    passwordResetRequestedAt = passwordState.requestedAt;
  }
  if (mustChangePassword && !options.allowPasswordChange) {
    throw new Error(PASSWORD_CHANGE_REQUIRED_MESSAGE);
  }
  return {
    ...profile,
    email: context.claims.email ?? "",
    mustChangePassword,
    passwordChangedAt,
    passwordResetRequestedAt,
  };
}

async function requireAdministrator(userId: string, supabase: PortalDb) {
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("id, role, active")
    .eq("id", userId)
    .maybeSingle();
  if (error || !profile || !profile.active || profile.role !== "admin") {
    throw new Error("Administrator access is required for this action.");
  }
}

// ---------------------------------------------------------------------------
// Student registration
// ---------------------------------------------------------------------------

export const beginStudentRegistration = createServerFn({ method: "POST" })
  .validator((input: StudentRegistrationInput) => validateStudentRegistration(input))
  .handler(async ({ data }) => {
    if (!data) return { ignored: true as const };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const registrationId = crypto.randomUUID();
    const submissionToken = crypto.randomUUID() + crypto.randomUUID();
    const tokenHash = await hashRegistrationToken(submissionToken);
    const paths = {
      identity: await registrationPath(
        registrationId,
        "identity-document",
        data.documents.identity.name,
      ),
      education: await registrationPath(
        registrationId,
        "education-document",
        data.documents.education.name,
      ),
      ...(data.documents.ffc
        ? {
            ffc: await registrationPath(registrationId, "ffc-document", data.documents.ffc.name),
          }
        : {}),
    };

    const { error: insertError } = await supabaseAdmin.from("student_registrations").insert({
      id: registrationId,
      submission_token_hash: tokenHash,
      full_names: data.fullNames,
      surname: data.surname,
      cell_phone: data.cellPhone,
      south_african_id_number: data.southAfricanIdNumber || null,
      passport_number: data.passportNumber || null,
      passport_country: data.passportCountry || null,
      gender: data.gender,
      disability: data.disability,
      ffc_document_path: paths.ffc ?? null,
      ffc_document_name: data.documents.ffc?.name ?? null,
      ethnicity: data.ethnicity,
      home_language: data.homeLanguage,
      full_home_address: data.fullHomeAddress,
      province: data.province,
      postal_code: data.postalCode,
      email: data.email,
      passed_grade_12: data.passedGrade12,
      qualification_name: data.qualificationName,
      employed_at_real_estate_company: data.employedAtRealEstateCompany,
      real_estate_company: data.employedAtRealEstateCompany ? data.realEstateCompany : "",
      payment_plan: data.paymentPlan,
      id_document_path: paths.identity,
      id_document_name: data.documents.identity.name,
      education_document_path: paths.education,
      education_document_name: data.documents.education.name,
      declaration_accepted: data.declarationAccepted,
      signature_name: data.signatureName,
      signature_date: data.signatureDate,
    });
    if (insertError) throw new Error("Your registration could not be started. Please try again.");

    const uploadEntries = await Promise.all(
      (Object.entries(paths) as [keyof typeof paths, string][]).map(async ([key, path]) => {
        const { data: upload, error } = await supabaseAdmin.storage
          .from(REGISTRATION_BUCKET)
          .createSignedUploadUrl(path);
        if (error || !upload) {
          await supabaseAdmin.from("student_registrations").delete().eq("id", registrationId);
          throw new Error("Secure document uploads could not be prepared. Please try again.");
        }
        return [key, { path, token: upload.token, signedUrl: upload.signedUrl }] as const;
      }),
    );

    return {
      ignored: false as const,
      registrationId,
      submissionToken,
      uploads: Object.fromEntries(uploadEntries) as Record<
        keyof typeof paths,
        { path: string; token: string; signedUrl: string }
      >,
    };
  });

export const completeStudentRegistration = createServerFn({ method: "POST" })
  .validator((input: { registrationId: string; submissionToken: string }) => {
    if (
      typeof input.registrationId !== "string" ||
      !input.registrationId ||
      typeof input.submissionToken !== "string" ||
      !input.submissionToken
    ) {
      throw new Error("The registration upload could not be completed.");
    }
    return input;
  })
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: registration, error } = await supabaseAdmin
      .from("student_registrations")
      .select("id, status, submission_token_hash, id_document_path, education_document_path, ffc_document_path")
      .eq("id", data.registrationId)
      .maybeSingle();
    if (error || !registration || registration.status !== "draft") {
      throw new Error("This registration cannot be submitted. Start the form again.");
    }
    if (
      (await hashRegistrationToken(data.submissionToken)) !== registration.submission_token_hash
    ) {
      throw new Error("Secure registration confirmation failed. Start the form again.");
    }

    const { data: uploaded, error: listError } = await supabaseAdmin.storage
      .from(REGISTRATION_BUCKET)
      .list(data.registrationId, { limit: 10 });
    if (listError) throw new Error("Your uploaded documents could not be verified.");
    const uploadedNames = new Set((uploaded ?? []).map((file) => file.name));
    const expectedPaths = [
      registration.id_document_path,
      registration.education_document_path,
      ...(registration.ffc_document_path ? [registration.ffc_document_path] : []),
    ];
    if (expectedPaths.some((path) => !uploadedNames.has(path.split("/").at(-1) ?? ""))) {
      throw new Error("One or more documents did not upload. Please upload all documents again.");
    }

    const { error: updateError } = await supabaseAdmin
      .from("student_registrations")
      .update({ status: "pending", updated_at: new Date().toISOString() })
      .eq("id", data.registrationId)
      .eq("status", "draft");
    if (updateError) throw new Error("Your registration could not be submitted.");
    return { submitted: true };
  });

function validateSubmissionCredentials(input: { registrationId: string; submissionToken: string }) {
  if (
    typeof input?.registrationId !== "string" ||
    !input.registrationId ||
    typeof input?.submissionToken !== "string" ||
    !input.submissionToken
  ) {
    throw new Error("We couldn't verify your registration. Please try again.");
  }
  return { registrationId: input.registrationId, submissionToken: input.submissionToken };
}

async function requireOwnRegistration(registrationId: string, submissionToken: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: registration, error } = await supabaseAdmin
    .from("student_registrations")
    .select("id, status, submission_token_hash, payment_proof_path, payment_proof_uploaded_at")
    .eq("id", registrationId)
    .maybeSingle();
  if (
    error ||
    !registration ||
    (await hashRegistrationToken(submissionToken)) !== registration.submission_token_hash
  ) {
    throw new Error("We couldn't verify your registration. Please check your details.");
  }
  if (registration.status !== "pending") {
    throw new Error(
      registration.status === "approved"
        ? "Your registration has already been approved. You can sign in once you receive your login details."
        : "Proof of payment can only be added to a registration that is waiting for review.",
    );
  }
  return { supabaseAdmin, registration };
}

export const beginPaymentProofUpload = createServerFn({ method: "POST" })
  .validator(
    (input: {
      registrationId: string;
      submissionToken: string;
      document: RegistrationDocumentInput;
    }) => ({
      ...validateSubmissionCredentials(input),
      document: validateRegistrationDocument(input.document, "Proof of payment"),
    }),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin, registration } = await requireOwnRegistration(
      data.registrationId,
      data.submissionToken,
    );
    const path = await registrationPath(registration.id, "proof-of-payment", data.document.name);
    if (registration.payment_proof_path && registration.payment_proof_path !== path) {
      await supabaseAdmin.storage
        .from(REGISTRATION_BUCKET)
        .remove([registration.payment_proof_path]);
    }
    const { data: upload, error } = await supabaseAdmin.storage
      .from(REGISTRATION_BUCKET)
      .createSignedUploadUrl(path, { upsert: true });
    if (error || !upload) {
      throw new Error("Secure upload could not be prepared. Please try again.");
    }
    return { path, token: upload.token };
  });

export const completePaymentProofUpload = createServerFn({ method: "POST" })
  .validator((input: { registrationId: string; submissionToken: string; fileName: string }) => ({
    ...validateSubmissionCredentials(input),
    fileName: cleanRegistrationText(input?.fileName, "File name", 180),
  }))
  .handler(async ({ data }) => {
    const { supabaseAdmin, registration } = await requireOwnRegistration(
      data.registrationId,
      data.submissionToken,
    );
    const path = await registrationPath(registration.id, "proof-of-payment", data.fileName);
    const { data: files, error: listError } = await supabaseAdmin.storage
      .from(REGISTRATION_BUCKET)
      .list(registration.id, { limit: 10 });
    if (listError) throw new Error("Your proof of payment could not be verified.");
    if (!(files ?? []).some((file) => file.name === path.split("/").at(-1))) {
      throw new Error("The file did not upload. Please try again.");
    }
    const now = new Date().toISOString();
    const { error: updateError } = await supabaseAdmin
      .from("student_registrations")
      .update({
        payment_proof_path: path,
        payment_proof_name: data.fileName,
        payment_proof_uploaded_at: now,
        updated_at: now,
      })
      .eq("id", registration.id)
      .eq("status", "pending");
    if (updateError) throw new Error("Your proof of payment could not be saved.");
    return { received: true as const, uploadedAt: now };
  });

export const findRegistrationForPayment = createServerFn({ method: "POST" })
  .validator((input: { reference: string; email: string }) => {
    const reference = String(input?.reference ?? "")
      .toUpperCase()
      .replace(/^REG-?/, "")
      .replace(/[^A-Z0-9]/g, "");
    const email = String(input?.email ?? "")
      .trim()
      .toLowerCase();
    if (reference.length !== 8 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error(
        "Enter your reference number (like REG-1A2B3C4D) and the email you registered with.",
      );
    }
    return { reference, email };
  })
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: candidates, error } = await supabaseAdmin
      .from("student_registrations")
      .select("id, status, payment_plan, payment_proof_uploaded_at, email")
      .eq("email", data.email)
      .in("status", ["pending", "approved"])
      .limit(25);
    const match = (candidates ?? []).find(
      (item) => registrationReference(item.id) === `REG-${data.reference}`,
    );
    const notFound =
      "We couldn't find a registration with that reference and email. Check both and try again.";
    if (error || !match) throw new Error(notFound);
    if (match.status !== "pending") {
      throw new Error(
        "This registration has already been approved. You'll receive your login details from IV Consulting.",
      );
    }
    const submissionToken = crypto.randomUUID() + crypto.randomUUID();
    const { error: updateError } = await supabaseAdmin
      .from("student_registrations")
      .update({ submission_token_hash: await hashRegistrationToken(submissionToken) })
      .eq("id", match.id)
      .eq("status", "pending");
    if (updateError) throw new Error(notFound);
    return {
      registrationId: match.id,
      submissionToken,
      email: match.email,
      paymentPlan: match.payment_plan,
      proofUploaded: Boolean(match.payment_proof_uploaded_at),
    };
  });

export const listStudentRegistrations = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: registrations, error } = await supabaseAdmin
      .from("student_registrations")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(250);
    if (error) throw new Error("Student registrations could not be loaded.");

    return {
      registrations: await Promise.all(
        (registrations ?? []).map(async (registration) => {
          const proofPath = registration.payment_proof_uploaded_at
            ? registration.payment_proof_path
            : null;
          const [identity, education, payment] = await Promise.all([
            supabaseAdmin.storage
              .from(REGISTRATION_BUCKET)
              .createSignedUrl(registration.id_document_path, 600),
            supabaseAdmin.storage
              .from(REGISTRATION_BUCKET)
              .createSignedUrl(registration.education_document_path, 600),
            proofPath
              ? supabaseAdmin.storage.from(REGISTRATION_BUCKET).createSignedUrl(proofPath, 600)
              : Promise.resolve({ data: null }),
          ] as const);
          const ffc = registration.ffc_document_path
            ? await supabaseAdmin.storage
                .from(REGISTRATION_BUCKET)
                .createSignedUrl(registration.ffc_document_path, 600)
            : null;
          return {
            ...registration,
            submission_token_hash: undefined,
            reference: registrationReference(registration.id),
            paymentReceived: Boolean(registration.payment_proof_uploaded_at),
            documentUrls: {
              identity: identity.data?.signedUrl ?? "",
              education: education.data?.signedUrl ?? "",
              payment: payment.data?.signedUrl ?? "",
              ffc: ffc?.data?.signedUrl ?? "",
            },
          };
        }),
      ),
    };
  });

export const reviewStudentRegistration = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { registrationId: string; action: "approve" | "reject"; notes: string }) => {
    if (
      typeof input.registrationId !== "string" ||
      !input.registrationId ||
      !["approve", "reject"].includes(input.action) ||
      typeof input.notes !== "string" ||
      input.notes.length > 2000
    ) {
      throw new Error("Choose a valid registration decision.");
    }
    return { ...input, notes: input.notes.trim() };
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: registration, error: registrationError } = await supabaseAdmin
      .from("student_registrations")
      .select("*")
      .eq("id", data.registrationId)
      .maybeSingle();
    if (registrationError || !registration || registration.status !== "pending") {
      throw new Error("This registration is no longer waiting for a decision.");
    }

    const reviewedAt = new Date().toISOString();
    if (data.action === "reject") {
      const { error } = await supabaseAdmin
        .from("student_registrations")
        .update({
          status: "rejected",
          reviewed_by: context.userId,
          reviewed_at: reviewedAt,
          review_notes: data.notes,
          updated_at: reviewedAt,
        })
        .eq("id", registration.id)
        .eq("status", "pending");
      if (error) throw new Error("The registration could not be rejected.");
      return { status: "rejected" as const };
    }

    const password = generateTemporaryPassword();
    const { data: authUser, error: createUserError } = await supabaseAdmin.auth.admin.createUser({
      email: registration.email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: `${registration.full_names} ${registration.surname}`.trim(),
      },
      app_metadata: { must_change_password: true },
    });
    if (createUserError || !authUser.user) {
      throw new Error(
        "The student account could not be created. Check whether this email already has an account.",
      );
    }

    const studentUuid = authUser.user.id;
    const studentId = `IV-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
    try {
      const { error: profileError } = await supabaseAdmin.from("profiles").upsert(
        {
          id: studentUuid,
          full_name: `${registration.full_names} ${registration.surname}`.trim(),
          student_id: studentId,
          role: "student",
          active: true,
        },
        { onConflict: "id" },
      );
      if (profileError) throw new Error("The student profile could not be created.");

      const { error: roleError } = await supabaseAdmin
        .from("user_roles")
        .upsert({ user_id: studentUuid, role: "student" }, { onConflict: "user_id,role" });
      if (roleError) throw new Error("Student access could not be prepared.");

      const { data: modules, error: moduleError } = await supabaseAdmin
        .from("modules")
        .select("id")
        .in(
          "title",
          STARTER_MODULES.map((module) => module.title),
        );
      if (moduleError) throw new Error("Course assignments could not be loaded.");
      if (modules?.length) {
        const { error: assignmentError } = await supabaseAdmin
          .from("student_modules")
          .insert(modules.map((module) => ({ student_id: studentUuid, module_id: module.id })));
        if (assignmentError) throw new Error("Course assignments could not be saved.");
      }

      const { error: approvalError } = await supabaseAdmin
        .from("student_registrations")
        .update({
          status: "approved",
          reviewed_by: context.userId,
          reviewed_at: reviewedAt,
          review_notes: data.notes,
          student_profile_id: studentUuid,
          updated_at: reviewedAt,
        })
        .eq("id", registration.id)
        .eq("status", "pending");
      if (approvalError) throw new Error("The approved registration could not be saved.");
    } catch (error) {
      await supabaseAdmin.from("student_modules").delete().eq("student_id", studentUuid);
      await supabaseAdmin.from("user_roles").delete().eq("user_id", studentUuid);
      await supabaseAdmin.from("profiles").delete().eq("id", studentUuid);
      await supabaseAdmin.auth.admin.deleteUser(studentUuid);
      throw error;
    }

    return {
      status: "approved" as const,
      login: {
        name: `${registration.full_names} ${registration.surname}`.trim(),
        email: registration.email,
        studentId,
        temporaryPassword: password,
        loginPath: "/",
      },
    };
  });

// ---------------------------------------------------------------------------
// Portal profile & dashboard
// ---------------------------------------------------------------------------

export const getPortalProfile = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    requireActiveProfile(context as PortalContext, { allowPasswordChange: true }),
  );

export const getLearningDashboard = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const profile = await requireActiveProfile(context as PortalContext, {
      allowPasswordChange: true,
    });
    if (profile.mustChangePassword) {
      return { profile, modules: [], folders: [], content: [], progress: [] };
    }
    const { data: assigned, error: assignmentError } = await context.supabase
      .from("student_modules")
      .select("module_id")
      .eq("student_id", context.userId);
    if (assignmentError) throw new Error("Your course assignments could not be loaded.");

    const moduleIds = (assigned ?? []).map((row) => row.module_id);
    if (moduleIds.length === 0)
      return { profile, modules: [], folders: [], content: [], progress: [] };

    const [moduleResult, contentResult, folderResult, progressResult] = await Promise.all([
      context.supabase
        .from("modules")
        .select("id, title, description, position")
        .in("id", moduleIds)
        .order("position"),
      context.supabase
        .from("content_items")
        .select("id, module_id, folder_id, type, title, description, position, storage_path")
        .in("module_id", moduleIds)
        .eq("is_hidden", false)
        .is("deleted_at", null)
        .order("position"),
      context.supabase
        .from("content_folders")
        .select("id, module_id, parent_folder_id, title, description, position, created_at")
        .in("module_id", moduleIds)
        .order("position"),
      context.supabase
        .from("progress")
        .select("content_id, status, position_seconds, updated_at")
        .eq("student_id", context.userId),
    ]);

    for (const result of [moduleResult, contentResult, folderResult, progressResult]) {
      if (result.error) throw new Error("Your learning dashboard could not be loaded.");
    }
    return {
      profile,
      modules: moduleResult.data ?? [],
      folders: folderResult.data ?? [],
      content: contentResult.data ?? [],
      progress: progressResult.data ?? [],
    };
  });

export const getLearningModule = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input: { moduleId: string }) => input)
  .handler(async ({ data, context }) => {
    const profile = await requireActiveProfile(context as PortalContext);
    const { data: moduleAccess, error: assignmentError } = await context.supabase
      .from("student_modules")
      .select("module_id")
      .eq("student_id", context.userId)
      .eq("module_id", data.moduleId)
      .maybeSingle();
    if (profile.role !== "admin" && (assignmentError || !moduleAccess)) {
      throw new Error("This course is not assigned to your account.");
    }
    const [moduleResult, contentResult, folderResult, progressResult] = await Promise.all([
      context.supabase
        .from("modules")
        .select("id, title, description, position")
        .eq("id", data.moduleId)
        .maybeSingle(),
      context.supabase
        .from("content_items")
        .select("id, module_id, folder_id, type, title, description, position, storage_path")
        .eq("module_id", data.moduleId)
        .eq("is_hidden", false)
        .is("deleted_at", null)
        .order("position"),
      context.supabase
        .from("content_folders")
        .select("id, module_id, parent_folder_id, title, description, position, created_at")
        .eq("module_id", data.moduleId)
        .order("position"),
      context.supabase
        .from("progress")
        .select("content_id, status, position_seconds, updated_at")
        .eq("student_id", context.userId),
    ]);
    if (
      moduleResult.error ||
      !moduleResult.data ||
      contentResult.error ||
      folderResult.error ||
      progressResult.error
    ) {
      throw new Error("This course could not be loaded.");
    }
    return {
      profile,
      module: moduleResult.data,
      folders: folderResult.data ?? [],
      content: contentResult.data ?? [],
      progress: progressResult.data ?? [],
    };
  });

export const getTemporaryContentAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { contentId: string }) => input)
  .handler(async ({ data, context }) => {
    const profile = await requireActiveProfile(context as PortalContext);
    const { data: content, error } = await context.supabase
      .from("content_items")
      .select("id, module_id, type, title, storage_path, is_hidden, deleted_at")
      .eq("id", data.contentId)
      .maybeSingle();
    if (error || !content || content.deleted_at || content.is_hidden) {
      throw new Error("This learning item is not available.");
    }
    if (profile.role !== "admin") {
      const { data: assignment } = await context.supabase
        .from("student_modules")
        .select("module_id")
        .eq("student_id", context.userId)
        .eq("module_id", content.module_id)
        .maybeSingle();
      if (!assignment) throw new Error("This learning item is outside your assigned courses.");
    }

    const ip =
      getRequestHeader("cf-connecting-ip") ??
      getRequestHeader("x-forwarded-for")?.split(",")[0]?.trim() ??
      "";
    const userAgent = getRequestHeader("user-agent") ?? "";
    const { error: logError } = await context.supabase.from("access_logs").insert({
      student_id: context.userId,
      content_id: content.id,
      event: "opened",
      ip,
      user_agent: userAgent.slice(0, 600),
    });
    if (logError) throw new Error("This learning activity could not be recorded.");

    const { data: signedFile, error: signingError } = await context.supabase.storage
      .from("iv-learning-content")
      .createSignedUrl(content.storage_path, 60 * 60);
    if (signingError || !signedFile)
      throw new Error("A temporary learning link could not be created.");
    return {
      url: signedFile.signedUrl,
      type: content.type,
      title: content.title,
      expiresInSeconds: 60 * 60,
    };
  });

export const saveLearningProgress = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (input: {
      contentId: string;
      status: "in_progress" | "completed";
      positionSeconds: number;
    }) => {
      if (
        !input.contentId ||
        !Number.isFinite(input.positionSeconds) ||
        input.positionSeconds < 0
      ) {
        throw new Error("Learning progress is invalid.");
      }
      return input;
    },
  )
  .handler(async ({ data, context }) => {
    await requireActiveProfile(context as PortalContext);
    const { error } = await context.supabase.from("progress").upsert({
      student_id: context.userId,
      content_id: data.contentId,
      status: data.status,
      position_seconds: data.positionSeconds,
      updated_at: new Date().toISOString(),
    });
    if (error) throw new Error("Your learning progress could not be saved.");
    return { saved: true };
  });

export const acceptCopyrightNotice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { error } = await context.supabase
      .from("profiles")
      .update({ terms_accepted_at: new Date().toISOString() })
      .eq("id", context.userId);
    if (error) throw new Error("Your acceptance could not be saved.");
    return { accepted: true };
  });

export const updateOwnName = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { fullName: string }) => {
    const fullName = typeof input?.fullName === "string" ? input.fullName.trim() : "";
    if (!fullName || fullName.length > 120) {
      throw new Error("Enter a name between 1 and 120 characters.");
    }
    return { fullName };
  })
  .handler(async ({ data, context }) => {
    await requireActiveProfile(context as PortalContext, { allowPasswordChange: true });
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("profiles")
      .update({ full_name: data.fullName })
      .eq("id", context.userId);
    if (error) throw new Error("Your name could not be saved.");
    return { saved: true };
  });

// ---------------------------------------------------------------------------
// Password management
// ---------------------------------------------------------------------------

export const requestOwnPasswordReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { note?: string }) => {
    const note = typeof input?.note === "string" ? input.note.trim() : "";
    if (note.length > 300) throw new Error("Keep your message under 300 characters.");
    return { note };
  })
  .handler(async ({ data, context }) => {
    const profile = await requireActiveProfile(context as PortalContext);
    if (profile.role !== "student") {
      throw new Error("Administrators can change their password in Settings.");
    }
    if (profile.passwordResetRequestedAt) return { requestedAt: profile.passwordResetRequestedAt };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.getUserById(
      context.userId,
    );
    if (authError || !authData.user) throw new Error("Your account could not be verified.");
    const requestedAt = new Date().toISOString();
    const { error } = await supabaseAdmin.auth.admin.updateUserById(context.userId, {
      app_metadata: {
        ...(authData.user.app_metadata ?? {}),
        password_reset_request: { requested_at: requestedAt, note: data.note },
      },
    });
    if (error) throw new Error("Your request could not be sent. Please try again.");
    return { requestedAt };
  });

export const completePasswordSetup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { password: string }) => {
    if (typeof input?.password !== "string") throw new Error("Enter a new password.");
    const problem = validateNewPassword(input.password);
    if (problem) throw new Error(problem);
    return { password: input.password };
  })
  .handler(async ({ data, context }) => {
    const profile = await requireActiveProfile(context as PortalContext, {
      allowPasswordChange: true,
    });
    if (!profile.mustChangePassword) {
      throw new Error(
        "Your password has already been set. If you have forgotten it, ask IV Consulting to allow a reset.",
      );
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.getUserById(
      context.userId,
    );
    if (authError || !authData.user) throw new Error("Your account could not be verified.");
    const { error } = await supabaseAdmin.auth.admin.updateUserById(context.userId, {
      password: data.password,
      app_metadata: {
        ...(authData.user.app_metadata ?? {}),
        must_change_password: false,
        password_reset_request: null,
        password_changed_at: new Date().toISOString(),
      },
    });
    if (error) {
      throw new Error(
        /different|same/i.test(error.message)
          ? "Choose a password that is different from your temporary password."
          : "Your new password could not be saved. Please try again.",
      );
    }
    return { updated: true };
  });

async function findAuthUserByEmail(email: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const perPage = 1000;
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const match = data.users.find((user) => user.email?.toLowerCase() === email);
    if (match) return match;
    if (data.users.length < perPage) break;
  }
  return null;
}

export const requestPasswordReset = createServerFn({ method: "POST" })
  .validator((input: { email: string; note?: string }) => {
    const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 180) {
      throw new Error("Enter the email address you use to sign in.");
    }
    const note = typeof input.note === "string" ? input.note.trim() : "";
    if (note.length > 300) throw new Error("Keep your message under 300 characters.");
    return { email, note };
  })
  .handler(async ({ data }) => {
    const received = { received: true as const };
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const user = await findAuthUserByEmail(data.email);
      if (!user) return received;
      const { data: profile } = await supabaseAdmin
        .from("profiles")
        .select("role, active")
        .eq("id", user.id)
        .maybeSingle();
      if (!profile || profile.role !== "student" || !profile.active) return received;

      const { requestedAt } = readPasswordState(user.app_metadata);
      if (requestedAt && Date.now() - Date.parse(requestedAt) < PASSWORD_RESET_REPEAT_WINDOW_MS) {
        return received;
      }
      const { error } = await supabaseAdmin.auth.admin.updateUserById(user.id, {
        app_metadata: {
          ...(user.app_metadata ?? {}),
          password_reset_request: { requested_at: new Date().toISOString(), note: data.note },
        },
      });
      if (error) throw error;
    } catch (error) {
      console.error(
        "Password reset enquiry failed",
        error instanceof Error ? error.message : "unknown error",
      );
      throw new Error("Your request could not be sent. Please try again or contact IV Consulting.");
    }
    return received;
  });

export const resolvePasswordReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { studentId: string; action: "approve" | "decline" }) => {
    if (
      typeof input?.studentId !== "string" ||
      !input.studentId ||
      !["approve", "decline"].includes(input.action)
    ) {
      throw new Error("Choose a student and a valid password reset decision.");
    }
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: profile }, { data: authData, error: authError }] = await Promise.all([
      supabaseAdmin
        .from("profiles")
        .select("id, full_name, student_id, role")
        .eq("id", data.studentId)
        .maybeSingle(),
      supabaseAdmin.auth.admin.getUserById(data.studentId),
    ]);
    if (!profile || authError || !authData.user)
      throw new Error("That student could not be found.");
    if (profile.role !== "student") {
      throw new Error("Passwords can only be reset here for student accounts.");
    }
    const currentMetadata = authData.user.app_metadata ?? {};

    if (data.action === "decline") {
      const { error } = await supabaseAdmin.auth.admin.updateUserById(profile.id, {
        app_metadata: { ...currentMetadata, password_reset_request: null },
      });
      if (error) throw new Error("The request could not be dismissed.");
      return { status: "declined" as const };
    }

    const temporaryPassword = generateTemporaryPassword();
    const { error } = await supabaseAdmin.auth.admin.updateUserById(profile.id, {
      password: temporaryPassword,
      app_metadata: {
        ...currentMetadata,
        must_change_password: true,
        password_reset_request: null,
        password_reset_by: context.userId,
        password_reset_at: new Date().toISOString(),
      },
    });
    if (error) throw new Error("A new temporary password could not be created.");
    return {
      status: "approved" as const,
      login: {
        name: profile.full_name,
        email: authData.user.email ?? "",
        studentId: profile.student_id,
        temporaryPassword,
        loginPath: "/",
      },
    };
  });

// ---------------------------------------------------------------------------
// Admin portal data
// ---------------------------------------------------------------------------

export const listAdminPortalData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const [
      { data: profiles, error: profileError },
      { data: modules, error: moduleError },
      { data: items, error: itemError },
      { data: folders, error: folderError },
      { data: logs, error: logError },
    ] = await Promise.all([
      context.supabase
        .from("profiles")
        .select("id, full_name, student_id, role, active, created_at, terms_accepted_at")
        .order("created_at", { ascending: false })
        .limit(250),
      context.supabase.from("modules").select("id, title, description, position").order("position"),
      context.supabase
        .from("content_items")
        .select(
          "id, module_id, folder_id, type, title, description, storage_path, position, is_hidden, deleted_at, created_at",
        )
        .order("created_at", { ascending: false })
        .limit(400),
      context.supabase
        .from("content_folders")
        .select("id, module_id, parent_folder_id, title, description, position, created_at")
        .order("position"),
      context.supabase
        .from("access_logs")
        .select("id, student_id, content_id, event, ip, created_at")
        .order("created_at", { ascending: false })
        .limit(400),
    ]);
    if (profileError || moduleError || itemError || folderError || logError)
      throw new Error("The administration list could not be loaded.");

    const usersById = new Map<string, ReturnType<typeof readPasswordState> & { email: string }>();
    if (process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: authUsers, error: authError } = await supabaseAdmin.auth.admin.listUsers({
        page: 1,
        perPage: 1000,
      });
      if (authError) throw new Error("Student contact details could not be loaded.");
      for (const user of authUsers.users) {
        usersById.set(user.id, {
          email: user.email ?? "",
          ...readPasswordState(user.app_metadata),
        });
      }
    }

    return {
      profiles: (profiles ?? []).map((profile) => {
        const account = usersById.get(profile.id);
        return {
          ...profile,
          email: account?.email ?? "",
          must_change_password: account?.mustChange ?? false,
          password_reset_requested_at: account?.requestedAt ?? null,
          password_reset_note: account?.note ?? "",
        };
      }),
      modules: modules ?? [],
      folders: folders ?? [],
      items: items ?? [],
      logs: logs ?? [],
    };
  });

export const setupStarterModules = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const starterTitles = STARTER_MODULES.map((module) => module.title);
    const { data: existingModules, error: existingModulesError } = await supabaseAdmin
      .from("modules")
      .select("id, title")
      .in("title", starterTitles);
    if (existingModulesError) throw new Error("Existing learning modules could not be checked.");

    const existingTitles = new Set((existingModules ?? []).map((module) => module.title));
    const missingModules = STARTER_MODULES.filter((module) => !existingTitles.has(module.title));
    if (missingModules.length) {
      const { error: insertError } = await supabaseAdmin
        .from("modules")
        .insert(missingModules.map((module) => ({ ...module })));
      if (insertError) throw new Error("The starter learning modules could not be created.");
    }

    const { data: modules, error: moduleLookupError } = await supabaseAdmin
      .from("modules")
      .select("id")
      .in("title", starterTitles);
    if (moduleLookupError || !modules?.length) {
      throw new Error("The starter learning modules could not be loaded.");
    }

    const studentIds: string[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data: students, error: studentError } = await supabaseAdmin
        .from("profiles")
        .select("id")
        .eq("role", "student")
        .eq("active", true)
        .order("id")
        .range(offset, offset + 999);
      if (studentError) throw new Error("Active student accounts could not be loaded.");
      studentIds.push(...(students ?? []).map((student) => student.id));
      if ((students?.length ?? 0) < 1000) break;
    }

    const assignments = studentIds.flatMap((studentId) =>
      modules.map((module) => ({ student_id: studentId, module_id: module.id })),
    );
    for (let offset = 0; offset < assignments.length; offset += 500) {
      const { error: assignmentError } = await supabaseAdmin
        .from("student_modules")
        .upsert(assignments.slice(offset, offset + 500), {
          onConflict: "student_id,module_id",
        });
      if (assignmentError) {
        throw new Error(
          "The starter modules were created, but student assignments could not be saved.",
        );
      }
    }

    return {
      addedModules: missingModules.length,
      assignedStudents: studentIds.length,
      moduleCount: modules.length,
    };
  });

export const invitePortalStudent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (input: { email: string; fullName: string; studentId: string; moduleIds: string[] }) => {
      if (
        typeof input.email !== "string" ||
        typeof input.fullName !== "string" ||
        typeof input.studentId !== "string" ||
        !Array.isArray(input.moduleIds) ||
        input.moduleIds.some((moduleId) => typeof moduleId !== "string" || !moduleId)
      ) {
        throw new Error("Enter the student’s name, student ID, email, and course assignments.");
      }
      const email = input.email.trim().toLowerCase();
      const fullName = input.fullName.trim();
      const studentId = input.studentId.trim();
      if (!email.includes("@") || !fullName || !studentId) {
        throw new Error("Add a name, student ID, and valid email address.");
      }
      return { email, fullName, studentId, moduleIds: [...new Set(input.moduleIds)] };
    },
  )
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [
      { data: existingStudent, error: studentLookupError },
      { data: modules, error: moduleError },
    ] = await Promise.all([
      supabaseAdmin.from("profiles").select("id").eq("student_id", data.studentId).maybeSingle(),
      data.moduleIds.length
        ? context.supabase.from("modules").select("id").in("id", data.moduleIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (studentLookupError || moduleError) {
      throw new Error("Student details could not be checked. Please try again.");
    }
    if (existingStudent) throw new Error("That student ID is already in use.");
    if (modules?.length !== data.moduleIds.length) {
      throw new Error(
        "One or more selected course folders no longer exist. Refresh and try again.",
      );
    }
    const { data: invitation, error } = await supabaseAdmin.auth.admin.inviteUserByEmail(
      data.email,
      {
        data: { full_name: data.fullName },
      },
    );
    if (error || !invitation.user) throw new Error("The student invitation could not be sent.");
    const studentUuid = invitation.user.id;
    const { error: flagError } = await supabaseAdmin.auth.admin.updateUserById(studentUuid, {
      app_metadata: {
        ...(invitation.user.app_metadata ?? {}),
        must_change_password: true,
      },
    });
    if (flagError) {
      throw new Error("The invitation was sent, but the first sign-in setup could not be saved.");
    }
    const { error: profileError } = await supabaseAdmin.from("profiles").upsert({
      id: studentUuid,
      full_name: data.fullName,
      student_id: data.studentId,
      role: "student",
      active: true,
    });
    if (profileError)
      throw new Error("The invitation was sent, but the student details could not be saved.");
    const { error: roleError } = await supabaseAdmin
      .from("user_roles")
      .upsert({ user_id: studentUuid, role: "student" }, { onConflict: "user_id,role" });
    if (roleError)
      throw new Error("The invitation was sent, but course access could not be prepared.");
    if (data.moduleIds.length) {
      const { error: assignmentError } = await supabaseAdmin.from("student_modules").upsert(
        data.moduleIds.map((moduleId) => ({ student_id: studentUuid, module_id: moduleId })),
        { onConflict: "student_id,module_id" },
      );
      if (assignmentError)
        throw new Error("The invitation was sent, but course assignments could not be saved.");
    }
    return { invited: true };
  });

export const updateStudentPortalAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (input: {
      studentId: string;
      fullName: string;
      role: "student" | "admin";
      active: boolean;
      moduleIds: string[];
    }) => {
      if (
        typeof input.studentId !== "string" ||
        !input.studentId ||
        typeof input.fullName !== "string" ||
        !input.fullName.trim() ||
        (input.role !== "student" && input.role !== "admin") ||
        typeof input.active !== "boolean" ||
        !Array.isArray(input.moduleIds) ||
        input.moduleIds.some((moduleId) => typeof moduleId !== "string" || !moduleId)
      ) {
        throw new Error("Enter a valid name, account type, and course assignments.");
      }
      return {
        ...input,
        fullName: input.fullName.trim(),
        moduleIds: [...new Set(input.moduleIds)],
      };
    },
  )
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    if (data.role !== "admin" || !data.active) {
      const { data: activeAdministrators, error: administratorError } = await context.supabase
        .from("profiles")
        .select("id")
        .eq("role", "admin")
        .eq("active", true);
      if (administratorError) {
        throw new Error("Administrator access could not be checked before saving.");
      }
      const targetIsActiveAdministrator = activeAdministrators?.some(
        (administrator) => administrator.id === data.studentId,
      );
      if (targetIsActiveAdministrator && (activeAdministrators?.length ?? 0) <= 1) {
        throw new Error("Keep at least one active administrator account.");
      }
    }
    const { data: existingAssignments, error: assignmentLookupError } = await context.supabase
      .from("student_modules")
      .select("module_id")
      .eq("student_id", data.studentId);
    if (assignmentLookupError) throw new Error("Existing course assignments could not be loaded.");
    const staleModuleIds = (existingAssignments ?? [])
      .map((assignment) => assignment.module_id)
      .filter((moduleId) => !data.moduleIds.includes(moduleId));

    const { data: updatedProfile, error: updateError } = await context.supabase
      .from("profiles")
      .update({ full_name: data.fullName, role: data.role, active: data.active })
      .eq("id", data.studentId)
      .select("id")
      .maybeSingle();
    if (updateError || !updatedProfile) throw new Error("Student details could not be updated.");
    if (data.moduleIds.length) {
      const { error: assignmentError } = await context.supabase.from("student_modules").upsert(
        data.moduleIds.map((moduleId) => ({
          student_id: data.studentId,
          module_id: moduleId,
        })),
        { onConflict: "student_id,module_id" },
      );
      if (assignmentError) throw new Error("Course assignments could not be saved.");
    }
    if (staleModuleIds.length) {
      const { error: removeError } = await context.supabase
        .from("student_modules")
        .delete()
        .eq("student_id", data.studentId)
        .in("module_id", staleModuleIds);
      if (removeError) throw new Error("Some old course assignments could not be removed.");
    }
    return { saved: true };
  });

// ---------------------------------------------------------------------------
// Content folders & modules
// ---------------------------------------------------------------------------

export const savePortalFolder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (input: {
      id?: string;
      moduleId: string;
      parentFolderId?: string | null;
      title: string;
      description: string;
    }) => {
      if (
        typeof input.moduleId !== "string" ||
        (input.id !== undefined && typeof input.id !== "string") ||
        (input.parentFolderId !== undefined &&
          input.parentFolderId !== null &&
          typeof input.parentFolderId !== "string") ||
        typeof input.title !== "string" ||
        typeof input.description !== "string"
      ) {
        throw new Error("Enter a folder name and description.");
      }
      const title = input.title.trim();
      const description = input.description.trim();
      if (!input.moduleId || !title || title.length > 100 || description.length > 500) {
        throw new Error(
          "Add a folder name up to 100 characters and a description up to 500 characters.",
        );
      }
      return { ...input, title, description, parentFolderId: input.parentFolderId ?? null };
    },
  )
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    if (data.parentFolderId) {
      const { data: parent, error: parentError } = await context.supabase
        .from("content_folders")
        .select("id, module_id")
        .eq("id", data.parentFolderId)
        .maybeSingle();
      if (parentError || !parent || parent.module_id !== data.moduleId) {
        throw new Error("The selected parent folder is invalid.");
      }
      if (data.id === data.parentFolderId) {
        throw new Error("A folder cannot contain itself.");
      }
    }
    let siblingQuery = context.supabase
      .from("content_folders")
      .select("id, title")
      .eq("module_id", data.moduleId);
    siblingQuery = data.parentFolderId
      ? siblingQuery.eq("parent_folder_id", data.parentFolderId)
      : siblingQuery.is("parent_folder_id", null);
    const { data: siblings, error: siblingError } = await siblingQuery;
    if (siblingError) throw new Error("Existing folders could not be checked.");
    if (
      siblings?.some(
        (folder) =>
          folder.id !== data.id && folder.title.trim().toLowerCase() === data.title.toLowerCase(),
      )
    ) {
      throw new Error("A folder with that name already exists here.");
    }

    if (data.id) {
      const { data: updated, error } = await context.supabase
        .from("content_folders")
        .update({
          module_id: data.moduleId,
          parent_folder_id: data.parentFolderId,
          title: data.title,
          description: data.description,
        })
        .eq("id", data.id)
        .select("id")
        .maybeSingle();
      if (error || !updated) throw new Error("This folder could not be updated.");
      return { id: updated.id, saved: true };
    }

    const position = siblings?.length ?? 0;
    const { data: inserted, error } = await context.supabase
      .from("content_folders")
      .insert({
        module_id: data.moduleId,
        parent_folder_id: data.parentFolderId,
        title: data.title,
        description: data.description,
        position,
      })
      .select("id")
      .single();
    if (error || !inserted) throw new Error("This folder could not be created.");
    return { id: inserted.id, saved: true };
  });

export const deletePortalFolder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { id: string }) => {
    if (typeof input.id !== "string" || !input.id) throw new Error("Choose a folder to delete.");
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const [{ data: children, error: childError }, { data: items, error: itemError }] =
      await Promise.all([
        context.supabase.from("content_folders").select("id").eq("parent_folder_id", data.id),
        context.supabase.from("content_items").select("id").eq("folder_id", data.id).limit(1),
      ]);
    if (childError || itemError)
      throw new Error("This folder could not be checked before deleting.");
    if (children?.length || items?.length) {
      throw new Error("This folder must be empty before it can be deleted.");
    }
    const { data: deleted, error } = await context.supabase
      .from("content_folders")
      .delete()
      .eq("id", data.id)
      .select("id")
      .maybeSingle();
    if (error || !deleted) throw new Error("This folder could not be deleted.");
    return { deleted: true };
  });

export const savePortalModule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { id?: string; title: string; description: string }) => {
    if (
      typeof input.title !== "string" ||
      typeof input.description !== "string" ||
      (input.id !== undefined && typeof input.id !== "string")
    ) {
      throw new Error("Enter a folder name and description.");
    }
    const title = input.title.trim();
    const description = input.description.trim();
    if (!title || title.length > 100 || description.length > 500) {
      throw new Error(
        "Add a module name up to 100 characters and a description up to 500 characters.",
      );
    }
    return { ...input, title, description };
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { data: modules, error: listError } = await context.supabase
      .from("modules")
      .select("id, title, position");
    if (listError) throw new Error("Course folders could not be checked.");
    if (
      modules?.some(
        (module) =>
          module.id !== data.id && module.title.trim().toLowerCase() === data.title.toLowerCase(),
      )
    ) {
      throw new Error("A course folder already uses that name. Choose a different name.");
    }

    if (data.id) {
      const { data: updated, error } = await context.supabase
        .from("modules")
        .update({ title: data.title, description: data.description })
        .eq("id", data.id)
        .select("id")
        .maybeSingle();
      if (error || !updated) throw new Error("This course folder could not be updated.");
      return { id: updated.id, saved: true };
    }

    const position =
      data.title.toLowerCase() === "induction"
        ? 0
        : Math.max(0, ...(modules ?? []).map((module) => module.position)) + 1;
    const { data: inserted, error } = await context.supabase
      .from("modules")
      .insert({ title: data.title, description: data.description, position })
      .select("id")
      .single();
    if (error || !inserted) throw new Error("This course folder could not be created.");
    return { id: inserted.id, saved: true };
  });

export const deletePortalModule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { id: string }) => {
    if (typeof input.id !== "string" || !input.id) {
      throw new Error("Choose a course folder to delete.");
    }
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const [
      { data: module, error: moduleError },
      { data: items, error: itemError },
      { data: assignments, error: assignmentError },
    ] = await Promise.all([
      context.supabase.from("modules").select("id").eq("id", data.id).maybeSingle(),
      context.supabase.from("content_items").select("id").eq("module_id", data.id).limit(1),
      context.supabase
        .from("student_modules")
        .select("student_id")
        .eq("module_id", data.id)
        .limit(1),
    ]);
    if (moduleError || itemError || assignmentError) {
      throw new Error("This course folder could not be checked before deleting.");
    }
    if (!module) throw new Error("This course folder no longer exists. Refresh and try again.");
    if (items?.length || assignments?.length) {
      throw new Error(
        "This folder still has course content or student assignments. Delete its content and remove its student assignments first.",
      );
    }
    const { data: deleted, error } = await context.supabase
      .from("modules")
      .delete()
      .eq("id", data.id)
      .select("id")
      .maybeSingle();
    if (error || !deleted) throw new Error("This course folder could not be deleted.");
    return { deleted: true };
  });

export const savePortalContent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (input: {
      id?: string;
      moduleId: string;
      folderId?: string | null;
      type: "pdf" | "video" | "audio";
      title: string;
      description: string;
      storagePath: string;
      publish: boolean;
    }) => {
      if (
        typeof input.moduleId !== "string" ||
        typeof input.type !== "string" ||
        !["pdf", "video", "audio"].includes(input.type) ||
        typeof input.title !== "string" ||
        typeof input.description !== "string" ||
        typeof input.storagePath !== "string" ||
        typeof input.publish !== "boolean" ||
        (input.id !== undefined && typeof input.id !== "string") ||
        (input.folderId !== undefined &&
          input.folderId !== null &&
          typeof input.folderId !== "string")
      ) {
        throw new Error("Check the course item details and try again.");
      }
      if (
        !input.title.trim() ||
        input.title.trim().length > 180 ||
        input.description.length > 1000 ||
        !input.moduleId ||
        !input.storagePath.startsWith(`${input.moduleId}/`)
      ) {
        throw new Error("Choose a course and a title before saving this item.");
      }
      return input;
    },
  )
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { data: module, error: moduleError } = await context.supabase
      .from("modules")
      .select("id")
      .eq("id", data.moduleId)
      .maybeSingle();
    if (moduleError || !module) {
      throw new Error("This course folder no longer exists. Refresh and try again.");
    }
    if (data.folderId) {
      const { data: folder, error: folderError } = await context.supabase
        .from("content_folders")
        .select("id, module_id")
        .eq("id", data.folderId)
        .maybeSingle();
      if (folderError || !folder || folder.module_id !== data.moduleId) {
        throw new Error("The selected content folder no longer exists.");
      }
    }
    if (data.id) {
      const { data: updated, error } = await context.supabase
        .from("content_items")
        .update({
          module_id: data.moduleId,
          folder_id: data.folderId ?? null,
          type: data.type,
          title: data.title.trim(),
          description: data.description.trim(),
          storage_path: data.storagePath,
          is_hidden: !data.publish,
        })
        .eq("id", data.id)
        .is("deleted_at", null)
        .select("id")
        .maybeSingle();
      if (error || !updated) throw new Error("This learning item could not be updated.");
    } else {
      const { data: last } = await context.supabase
        .from("content_items")
        .select("position")
        .eq("module_id", data.moduleId)
        .order("position", { ascending: false })
        .limit(1);
      const { error } = await context.supabase.from("content_items").insert({
        position: (last?.[0]?.position ?? 0) + 1,
        module_id: data.moduleId,
        folder_id: data.folderId ?? null,
        type: data.type,
        title: data.title.trim(),
        description: data.description.trim(),
        storage_path: data.storagePath,
        is_hidden: !data.publish,
      });
      if (error) throw new Error("This learning item could not be saved.");
    }
    return { saved: true };
  });

export const changePortalContentState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { id: string; action: "hide" | "publish" | "delete" | "restore" }) => {
    if (
      typeof input.id !== "string" ||
      !input.id ||
      !["hide", "publish", "delete", "restore"].includes(input.action)
    ) {
      throw new Error("Choose a valid action for this course item.");
    }
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { data: current, error: findError } = await context.supabase
      .from("content_items")
      .select("id, deleted_at")
      .eq("id", data.id)
      .maybeSingle();
    if (findError || !current) throw new Error("This learning item no longer exists.");
    const recentlyDeleted = current.deleted_at ? isRecentlyDeleted(current.deleted_at) : false;
    if (
      (data.action === "restore" && !recentlyDeleted) ||
      (data.action !== "restore" && data.action !== "delete" && current.deleted_at) ||
      (data.action === "delete" && current.deleted_at)
    ) {
      throw new Error("This learning item has changed. Refresh the page and try again.");
    }
    let update: Database["public"]["Tables"]["content_items"]["Update"];
    if (data.action === "delete")
      update = { deleted_at: new Date().toISOString(), is_hidden: true };
    else if (data.action === "restore") update = { deleted_at: null, is_hidden: true };
    else update = { is_hidden: data.action === "hide" };
    const { data: changed, error } = await context.supabase
      .from("content_items")
      .update(update)
      .eq("id", data.id)
      .select("id")
      .maybeSingle();
    if (error || !changed) throw new Error("This learning item could not be changed.");
    return { saved: true };
  });

export const permanentlyDeletePortalContent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { id: string }) => {
    if (typeof input.id !== "string" || !input.id) {
      throw new Error("Choose a course item to permanently delete.");
    }
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { data: item, error: itemError } = await context.supabase
      .from("content_items")
      .select("id, storage_path, deleted_at")
      .eq("id", data.id)
      .maybeSingle();
    if (itemError || !item) throw new Error("This course item no longer exists.");
    if (!item.deleted_at || isRecentlyDeleted(item.deleted_at)) {
      throw new Error(
        "Course items can only be permanently deleted after 30 days in Recently deleted.",
      );
    }

    const { error: storageError } = await context.supabase.storage
      .from("iv-learning-content")
      .remove([item.storage_path]);
    if (storageError) throw new Error("The private course file could not be removed.");

    const { data: deleted, error: deleteError } = await context.supabase
      .from("content_items")
      .delete()
      .eq("id", data.id)
      .eq("deleted_at", item.deleted_at)
      .select("id")
      .maybeSingle();
    if (deleteError || !deleted) {
      throw new Error(
        "The course record changed while deleting. Refresh and check Recently deleted.",
      );
    }
    return { deleted: true };
  });

// ---------------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------------

export const listStudentAssignments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const profile = await requireActiveProfile(context as PortalContext);
    const [assignmentsResult, submissionsResult] = await Promise.all([
      context.supabase
        .from("assignments")
        .select(
          "id, module_id, title, instructions, due_at, max_marks, created_at, modules!inner(title)",
        )
        .eq("is_published", true)
        .is("deleted_at", null)
        .order("created_at", { ascending: false }),
      context.supabase
        .from("assignment_submissions")
        .select(
          "assignment_id, text_answer, file_name, status, marks, feedback, submitted_at, updated_at",
        )
        .eq("student_id", context.userId),
    ]);
    if (assignmentsResult.error || submissionsResult.error) {
      throw new Error("Assignments could not be loaded.");
    }
    const visibleAssignmentIds = new Set((assignmentsResult.data ?? []).map((row) => row.id));
    const submissions = new Map(
      (submissionsResult.data ?? [])
        .filter((row) => visibleAssignmentIds.has(row.assignment_id))
        .map((row) => [row.assignment_id, row]),
    );
    return {
      profile,
      assignments: (assignmentsResult.data ?? []).map((row) => ({
        ...row,
        my_submission: submissions.get(row.id) ?? null,
      })),
    };
  });

export const submitAssignment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (input: {
      assignmentId: string;
      textAnswer: string;
      file: { name: string; path: string } | null;
    }) => {
      if (!input.assignmentId) throw new Error("Assignment is required.");
      const text = (input.textAnswer ?? "").trim();
      if (!text && !input.file) {
        throw new Error("Add written work or attach a file before submitting.");
      }
      if (text.length > 10000) throw new Error("Written work must be 10,000 characters or fewer.");
      if (input.file && input.file.name.length > 180) {
        throw new Error("File name is too long.");
      }
      if (input.file && !input.file.path) {
        throw new Error("The attached file could not be verified.");
      }
      return { ...input, textAnswer: text };
    },
  )
  .handler(async ({ data, context }) => {
    await requireActiveProfile(context as PortalContext);
    const { data: assignment, error } = await context.supabase
      .from("assignments")
      .select("id, module_id, is_published, deleted_at")
      .eq("id", data.assignmentId)
      .maybeSingle();
    if (error || !assignment || !assignment.is_published || assignment.deleted_at) {
      throw new Error("This assignment is not available.");
    }
    const { data: access } = await context.supabase
      .from("student_modules")
      .select("module_id")
      .eq("student_id", context.userId)
      .eq("module_id", assignment.module_id)
      .maybeSingle();
    if (!access) {
      throw new Error("This assignment is outside your assigned courses.");
    }
    if (data.file) {
      if (!data.file.path.startsWith(`${context.userId}/`)) {
        throw new Error("The attached file could not be verified.");
      }
      const fileName = data.file.path.split("/").at(-1) ?? "";
      const dir = data.file.path.split("/").slice(0, -1).join("/");
      const { data: listed, error: listError } = await context.supabase.storage
        .from(ASSIGNMENT_BUCKET)
        .list(dir, { search: fileName, limit: 1 });
      if (listError || !listed?.some((entry) => entry.name === fileName)) {
        throw new Error("The attached file could not be verified.");
      }
    }
    const { data: existing } = await context.supabase
      .from("assignment_submissions")
      .select("id, status")
      .eq("assignment_id", data.assignmentId)
      .eq("student_id", context.userId)
      .maybeSingle();
    if (existing && existing.status !== "submitted") {
      throw new Error("This submission has already been reviewed and can no longer be changed.");
    }
    const now = new Date().toISOString();
    const row = {
      assignment_id: data.assignmentId,
      student_id: context.userId,
      text_answer: data.textAnswer,
      file_path: data.file?.path ?? null,
      file_name: data.file?.name ?? "",
      submitted_at: now,
    };
    if (existing) {
      const { data: updated, error: saveError } = await context.supabase
        .from("assignment_submissions")
        .update(row)
        .eq("id", existing.id)
        .eq("status", "submitted")
        .select("id")
        .maybeSingle();
      if (saveError || !updated) {
        throw new Error("Your submission could not be saved. Refresh and try again.");
      }
    } else {
      const { error: saveError } = await context.supabase
        .from("assignment_submissions")
        .insert(row);
      if (saveError) throw new Error("Your submission could not be saved.");
    }
    return { saved: true };
  });

export const saveAssignment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: AssignmentInput) => {
    if (!input.moduleId) throw new Error("Choose a module for this assignment.");
    const title = (input.title ?? "").trim();
    if (!title || title.length > 200) throw new Error("Title must be 1–200 characters.");
    if ((input.instructions ?? "").length > 5000) {
      throw new Error("Instructions must be 5,000 characters or fewer.");
    }
    const dueAt =
      input.dueAt && Number.isFinite(Date.parse(input.dueAt))
        ? new Date(input.dueAt).toISOString()
        : null;
    const maxMarks =
      input.maxMarks === null || input.maxMarks === undefined ? null : Number(input.maxMarks);
    if (maxMarks !== null && (!Number.isFinite(maxMarks) || maxMarks < 0 || maxMarks > 9999)) {
      throw new Error("Maximum marks must be a number between 0 and 9999.");
    }
    return {
      ...input,
      title,
      instructions: (input.instructions ?? "").trim(),
      dueAt,
      maxMarks,
    };
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { data: module, error: moduleError } = await context.supabase
      .from("modules")
      .select("id")
      .eq("id", data.moduleId)
      .maybeSingle();
    if (moduleError || !module) {
      throw new Error("The selected module no longer exists. Refresh and try again.");
    }
    const row = {
      module_id: data.moduleId,
      title: data.title,
      instructions: data.instructions,
      due_at: data.dueAt,
      max_marks: data.maxMarks,
      is_published: data.isPublished,
      updated_at: new Date().toISOString(),
    };
    const query = data.id
      ? context.supabase.from("assignments").update(row).eq("id", data.id)
      : context.supabase.from("assignments").insert(row).select("id").single();
    const { error } = await query;
    if (error) throw new Error("The assignment could not be saved.");
    return { saved: true };
  });

export const deleteAssignment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { assignmentId: string }) => {
    if (!input.assignmentId) throw new Error("Choose an assignment to remove.");
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { data: existingSubmissions, error: lookupError } = await context.supabase
      .from("assignment_submissions")
      .select("id")
      .eq("assignment_id", data.assignmentId)
      .limit(1);
    if (lookupError) {
      throw new Error("The assignment could not be checked before removing.");
    }
    if (existingSubmissions?.length) {
      throw new Error(
        "This assignment already has student submissions. Unpublish it instead of removing it.",
      );
    }
    const { data: deleted, error } = await context.supabase
      .from("assignments")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", data.assignmentId)
      .is("deleted_at", null)
      .select("id")
      .maybeSingle();
    if (error || !deleted) throw new Error("The assignment could not be removed.");
    return { deleted: true };
  });

export const listAdminAssignments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const [assignmentsResult, submissionsResult, modulesResult] = await Promise.all([
      context.supabase
        .from("assignments")
        .select(
          "id, module_id, title, instructions, due_at, max_marks, is_published, deleted_at, created_at",
        )
        .is("deleted_at", null)
        .order("created_at", { ascending: false }),
      context.supabase.from("assignment_submissions").select("assignment_id, status"),
      context.supabase.from("modules").select("id, title").order("position"),
    ]);
    if (assignmentsResult.error || submissionsResult.error || modulesResult.error) {
      throw new Error("Assignments could not be loaded.");
    }
    const visibleAssignmentIds = new Set((assignmentsResult.data ?? []).map((row) => row.id));
    const counts = new Map<string, { total: number; reviewed: number }>();
    for (const row of submissionsResult.data ?? []) {
      if (!visibleAssignmentIds.has(row.assignment_id)) continue;
      const entry = counts.get(row.assignment_id) ?? { total: 0, reviewed: 0 };
      entry.total += 1;
      if (row.status !== "submitted") entry.reviewed += 1;
      counts.set(row.assignment_id, entry);
    }
    return {
      modules: modulesResult.data ?? [],
      assignments: (assignmentsResult.data ?? []).map((row) => ({
        ...row,
        submission_count: counts.get(row.id)?.total ?? 0,
        reviewed_count: counts.get(row.id)?.reviewed ?? 0,
      })),
    };
  });

export const listAssignmentSubmissions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input: { assignmentId: string }) => {
    if (!input.assignmentId) throw new Error("Choose an assignment.");
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const [assignmentResult, submissionsResult] = await Promise.all([
      context.supabase
        .from("assignments")
        .select("id, module_id, title, instructions, due_at, max_marks, is_published")
        .eq("id", data.assignmentId)
        .maybeSingle(),
      context.supabase
        .from("assignment_submissions")
        .select(
          "id, assignment_id, student_id, text_answer, file_path, file_name, status, marks, feedback, submitted_at, updated_at, profiles!assignment_submissions_student_id_fkey(full_name, student_id)",
        )
        .eq("assignment_id", data.assignmentId)
        .order("submitted_at"),
    ]);
    if (assignmentResult.error || !assignmentResult.data || submissionsResult.error) {
      throw new Error("Submissions could not be loaded.");
    }
    return { assignment: assignmentResult.data, submissions: submissionsResult.data ?? [] };
  });

export const reviewAssignmentSubmission = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (input: {
      submissionId: string;
      status: "marked" | "returned";
      marks: number | null;
      feedback: string;
    }) => {
      if (!input.submissionId) throw new Error("Submission is required.");
      if (input.status !== "marked" && input.status !== "returned") {
        throw new Error("Choose a review outcome.");
      }
      const marks =
        input.marks === null || input.marks === undefined ? null : Number(input.marks);
      if (marks !== null && (!Number.isFinite(marks) || marks < 0 || marks > 9999)) {
        throw new Error("Marks must be a number between 0 and 9999.");
      }
      return { ...input, marks, feedback: (input.feedback ?? "").trim().slice(0, 2000) };
    },
  )
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { data: submission, error: lookupError } = await context.supabase
      .from("assignment_submissions")
      .select("id, assignment_id, status")
      .eq("id", data.submissionId)
      .maybeSingle();
    if (lookupError || !submission) {
      throw new Error("This submission no longer exists.");
    }
    if (data.status === "marked" && data.marks === null) {
      const { data: assignment } = await context.supabase
        .from("assignments")
        .select("max_marks")
        .eq("id", submission.assignment_id)
        .maybeSingle();
      if (assignment?.max_marks !== null && assignment?.max_marks !== undefined) {
        throw new Error("Enter marks for this marked submission.");
      }
    }
    const { data: updated, error } = await context.supabase
      .from("assignment_submissions")
      .update({
        status: data.status,
        marks: data.status === "marked" ? data.marks : null,
        feedback: data.feedback,
        reviewed_at: new Date().toISOString(),
        reviewed_by: context.userId,
      })
      .eq("id", data.submissionId)
      .select("id")
      .maybeSingle();
    if (error || !updated) {
      throw new Error("The review could not be saved. Refresh and try again.");
    }
    return { saved: true };
  });

export const getAssignmentSubmissionFile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { submissionId: string }) => {
    if (!input.submissionId) throw new Error("Choose a submission.");
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { data: submission, error } = await context.supabase
      .from("assignment_submissions")
      .select("id, file_path, file_name")
      .eq("id", data.submissionId)
      .maybeSingle();
    if (error || !submission || !submission.file_path) {
      throw new Error("This submission has no attached file.");
    }
    const { data: signed, error: signingError } = await context.supabase.storage
      .from(ASSIGNMENT_BUCKET)
      .createSignedUrl(submission.file_path, 60 * 60);
    if (signingError || !signed) {
      throw new Error("A temporary file link could not be created.");
    }
    return {
      url: signed.signedUrl,
      fileName: submission.file_name,
      expiresInSeconds: 60 * 60,
    };
  });
const ARRANGE_TABLES = {
  module: "modules",
  folder: "content_folders",
  item: "content_items",
} as const;

export const reorderPortalEntries = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { kind: keyof typeof ARRANGE_TABLES; ids: string[] }) => {
    if (
      !Object.hasOwn(ARRANGE_TABLES, input.kind) ||
      !Array.isArray(input.ids) ||
      input.ids.length > 400 ||
      input.ids.some((id) => typeof id !== "string" || !id)
    ) {
      throw new Error("The new order could not be read.");
    }
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    // Position 0 is reserved for Induction, so everything else starts at 1.
    const results = await Promise.all(
      data.ids.map((id, index) =>
        context.supabase
          .from(ARRANGE_TABLES[data.kind])
          .update({ position: index + 1 })
          .eq("id", id),
      ),
    );
    if (results.some((result) => result.error)) throw new Error("The new order could not be saved.");
    return { saved: true };
  });

export const movePortalEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { kind: "folder" | "item"; id: string; folderId: string | null }) => {
    if (
      !["folder", "item"].includes(input.kind) ||
      typeof input.id !== "string" ||
      (input.folderId !== null && typeof input.folderId !== "string")
    ) {
      throw new Error("Choose where to move this.");
    }
    return input;
  })
  .handler(async ({ data, context }) => {
    await requireAdministrator(context.userId, context.supabase as PortalDb);
    const { data: entry } = await context.supabase
      .from(ARRANGE_TABLES[data.kind])
      .select("module_id")
      .eq("id", data.id)
      .maybeSingle();
    const { data: folders, error: folderError } = await context.supabase
      .from("content_folders")
      .select("id, module_id, parent_folder_id");
    if (!entry || folderError) throw new Error("This could not be moved. Refresh and try again.");
    let parent = folders.find((folder) => folder.id === data.folderId);
    if (data.folderId && parent?.module_id !== entry.module_id) {
      throw new Error("Choose a folder in the same module.");
    }
    // A folder must not end up inside itself or one of its own subfolders.
    const seen = new Set<string>();
    while (data.kind === "folder" && parent && !seen.has(parent.id)) {
      if (parent.id === data.id) throw new Error("A folder cannot be moved inside itself.");
      seen.add(parent.id);
      const parentId = parent.parent_folder_id;
      parent = folders.find((folder) => folder.id === parentId);
    }
    const { error } =
      data.kind === "folder"
        ? await context.supabase
            .from("content_folders")
            .update({ parent_folder_id: data.folderId })
            .eq("id", data.id)
        : await context.supabase
            .from("content_items")
            .update({ folder_id: data.folderId })
            .eq("id", data.id);
    if (error) throw new Error("This could not be moved.");
    return { saved: true };
  });
