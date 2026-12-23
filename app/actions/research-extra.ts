"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one } from "@/lib/db";
import { isStaff, logAudit, requireUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

type Source = { id: string; author: string; year: string; title: string; publisher: string; url: string };

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function sourcesOf(meta: string | null): Source[] {
  try {
    const parsed = JSON.parse(meta || "{}") as { sources?: unknown };
    if (!Array.isArray(parsed.sources)) return [];
    return parsed.sources.map((raw, index) => {
      if (typeof raw === "string") {
        return { id: `legacy-${index}`, author: "Unknown author", year: "", title: raw, publisher: "", url: "" };
      }
      const source = (raw || {}) as Partial<Source>;
      return {
        id: String(source.id || `legacy-${index}`),
        author: String(source.author || "Unknown author"),
        year: String(source.year || ""),
        title: String(source.title || "Untitled source"),
        publisher: String(source.publisher || ""),
        url: String(source.url || ""),
      };
    });
  } catch {
    return [];
  }
}

type ResearchRow = {
  id: string; school_id: string; owner_id: string; title: string; status: string; visibility: string; meta: string | null;
};

async function projectForOwner(projectId: string, userId: string): Promise<ResearchRow> {
  const project = await one<ResearchRow>(
    "SELECT id, school_id, owner_id, title, status, visibility, meta FROM records WHERE id = ? AND app = 'research'",
    projectId
  );
  if (!project || project.owner_id !== userId) throw new Error("Only the project owner can change this project.");
  return project;
}

/** A staff reviewer records one decision for a school-shared research project. */
export async function reviewResearchProjectAction(formData: FormData) {
  const user = await requireUser();
  const projectId = clean(formData.get("project_id"), 80);
  const note = clean(formData.get("review_note"), 2000);
  if (!user.school_id || !isStaff(user)) throw new Error("Only school staff can review a research project.");
  if (!note) redirect(`/research/${projectId}?error=Write+a+review+note`);
  const project = await one<ResearchRow>(
    "SELECT id, school_id, owner_id, title, status, visibility, meta FROM records WHERE id = ? AND app = 'research'",
    projectId
  );
  if (!project || project.school_id !== user.school_id) throw new Error("Research project not found in your school.");
  if (project.visibility !== "school") throw new Error("The owner must share this project before staff can review it.");
  if (project.owner_id === user.id) throw new Error("Ask another staff member to review your own project.");
  if (project.status === "draft") throw new Error("The owner must submit the project before review.");
  const meta = JSON.parse(project.meta || "{}") as Record<string, unknown>;
  meta.review_status = "reviewed";
  meta.review_note = note;
  meta.reviewed_by = user.id;
  meta.reviewed_by_name = user.name;
  meta.reviewed_at = now();
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify(meta), now(), project.id, user.school_id);
  await notify([project.owner_id], {
    category: "classroom",
    title: `Research review: ${project.title}`,
    body: `${user.name} reviewed your project. Open it to read the note.`,
    link: `/research/${project.id}`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "research.review", project.id, { ownerId: project.owner_id });
  revalidatePath(`/research/${project.id}`);
  redirect(`/research/${project.id}?saved=review`);
}

/** The owner can correct citation fields without deleting and re-adding a source. */
export async function updateResearchSourceAction(formData: FormData) {
  const user = await requireUser();
  const projectId = clean(formData.get("project_id"), 80);
  const sourceId = clean(formData.get("source_id"), 80);
  const project = await projectForOwner(projectId, user.id);
  const sources = sourcesOf(project.meta);
  const index = sources.findIndex((source) => source.id === sourceId);
  if (index < 0) throw new Error("Source not found in this project.");
  const author = clean(formData.get("author"), 200);
  const title = clean(formData.get("source_title"), 300);
  if (!author || !title) redirect(`/research/${projectId}?error=Author+and+source+title+are+required`);
  const url = clean(formData.get("url"), 500);
  if (url && !/^https?:\/\//i.test(url)) redirect(`/research/${projectId}?error=Source+URL+must+start+with+http+or+https`);
  sources[index] = {
    ...sources[index],
    author,
    year: clean(formData.get("year"), 8),
    title,
    publisher: clean(formData.get("publisher"), 200),
    url,
  };
  const meta = { ...(JSON.parse(project.meta || "{}") as Record<string, unknown>), sources };
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(meta), now(), project.id);
  await logAudit(user.id, project.school_id, "research.source.update", project.id, { sourceId });
  revalidatePath(`/research/${project.id}`);
  redirect(`/research/${project.id}?saved=source`);
}
