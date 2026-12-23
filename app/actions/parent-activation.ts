"use server";

import { redirect } from "next/navigation";
import { createSession, logAudit } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { adminCreateUser, adminDeleteUser, supabaseAuthConfigured } from "@/lib/supabase-auth";
import { completeParentActivation, lookupParentActivation } from "@/lib/parent-activation";

const PAGE = "/activate-parent";

function back(token: string, message: string): never {
  const params = new URLSearchParams({ error: message });
  if (token) params.set("token", token);
  redirect(`${PAGE}?${params.toString()}`);
}

export async function activateParentAction(formData: FormData) {
  const token = String(formData.get("token") || "").trim();
  const name = String(formData.get("name") || "").trim().slice(0, 120);
  const password = String(formData.get("password") || "");
  const confirm = String(formData.get("confirm_password") || "");

  if (!token) back("", "The activation link is missing.");
  if (!supabaseAuthConfigured()) back(token, "Account activation is not configured on this deployment.");
  const found = await lookupParentActivation(token);
  if (!found.ok) {
    const messages: Record<string, string> = {
      used: "This activation link was already used. Sign in instead.",
      expired: "This activation link expired. Ask your school for a new one.",
      revoked: "This activation link was replaced by a newer one. Ask your school for the latest link.",
      not_pending: "This account is already active. Sign in instead.",
      invalid: "This activation link is not valid.",
    };
    back("", messages[found.reason] || messages.invalid);
  }
  if (!name) back(token, "Enter your full name.");
  if (password.length < 8) back(token, "Use a password with at least 8 characters.");
  if (password !== confirm) back(token, "The passwords do not match.");

  const created = await adminCreateUser({
    email: found.parent.email,
    password,
    name,
    metadata: { schoolink_user_id: found.parent.id, role: "parent", school_id: found.parent.school_id },
  });
  if (created.error || !created.data?.id) {
    const message = /already|exists|registered/i.test(created.error || "")
      ? "An account with this email already exists. Sign in instead."
      : created.error || "The identity provider could not create the account.";
    back(token, message);
  }

  const done = await completeParentActivation({
    recordId: found.recordId,
    parentId: found.parent.id,
    schoolId: found.parent.school_id,
    name,
    authUserId: created.data.id,
  });
  if (!done) {
    await adminDeleteUser(created.data.id);
    back("", "This account was already activated. Sign in instead.");
  }

  await logAudit(found.parent.id, found.parent.school_id, "parent_activation.complete", found.parent.id, {
    email: found.parent.email,
  });
  await notify([found.parent.id], {
    category: "family",
    title: "Your family account is active",
    body: "Your Schoolink account is ready. Your school still verifies each child link before student records are shared.",
    link: "/dashboard",
  });
  await createSession(found.parent.id);
  redirect("/dashboard");
}
