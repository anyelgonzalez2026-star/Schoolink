"use client";

import { useState } from "react";
import { signUpAction, startGoogleOAuth } from "@/app/actions/auth";
import { Field } from "./ui";

const ROLES = [
  ["student", "Student"], ["teacher", "Teacher"], ["parent", "Parent / Guardian"],
  ["principal", "Principal"], ["admin", "School Administrator"], ["librarian", "Librarian"],
  ["counselor", "Counselor"], ["it_admin", "IT Administrator"], ["substitute", "Substitute Teacher"],
  ["assistant", "Teaching Assistant"],
];

export function SignUpForm() {
  const [role, setRole] = useState("student");
  return (
    <form action={signUpAction}>
      <div className="form-grid">
        <Field label="Full name" htmlFor="name" required>
          <input id="name" name="name" required autoComplete="name" placeholder="Your full name" />
        </Field>
        <Field label="Email address" htmlFor="email" required>
          <input id="email" name="email" type="email" required autoComplete="email" placeholder="you@school.edu" />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="I am a…" htmlFor="role" required>
          <select id="role" name="role" value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <Field label="Password" htmlFor="password" hint="At least 8 characters." required>
          <input id="password" name="password" type="password" minLength={8} required autoComplete="new-password" />
        </Field>
      </div>

      {role === "student" ? (
        <Field label="Current grade" htmlFor="grade_level" hint="Optional. You can add or change this later.">
          <input id="grade_level" name="grade_level" placeholder="e.g. Grade 10" />
        </Field>
      ) : null}
      {role === "teacher" || role === "substitute" || role === "assistant" ? (
        <div className="form-grid">
          <Field label="Subjects taught" htmlFor="subjects"><input id="subjects" name="subjects" placeholder="e.g. Biology, Chemistry" /></Field>
          <Field label="Grades taught" htmlFor="grades_taught"><input id="grades_taught" name="grades_taught" placeholder="e.g. Grades 9-12" /></Field>
        </div>
      ) : null}
      {role === "parent" ? (
        <div className="form-grid">
          <Field label="Phone number" htmlFor="phone" hint="Used only for authorized school communications."><input id="phone" name="phone" type="tel" placeholder="+1 555 0100" /></Field>
          <Field label="Child's school email" htmlFor="child_email" hint="Optional now. A school administrator must verify this link before you see student information."><input id="child_email" name="child_email" type="email" placeholder="child@school.edu" /></Field>
        </div>
      ) : null}

      <button className="btn btn-primary btn-lg btn-block" type="submit" style={{ marginTop: 6 }}>Create Schoolink account</button>
      <button className="btn btn-lg btn-block" type="submit" formNoValidate formAction={startGoogleOAuth} style={{ marginTop: 8 }}>Continue with Google</button>
      <div className="alert alert-info" style={{ marginTop: 12 }}>
        <strong>Create your account now.</strong> Choosing a school is a separate step in onboarding. Your school verifies membership before classes, student records, or other private school information open. Your personal dashboard and tools work while you wait.
      </div>
      <p className="hint" style={{ marginTop: 10 }}>Creating an account accepts the school&apos;s acceptable-use policy. After sign-up, confirm your email if verification is required on this deployment, then finish onboarding.</p>
    </form>
  );
}
