import { NextResponse } from "next/server";
import { all } from "@/lib/db";
import { getCurrentUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { visibleStudySets } from "@/lib/flashcards";
import { csvResponse, toolMeta } from "@/lib/study-tools";

export const runtime = "nodejs";

type Row = {
  id: string;
  app?: string;
  owner_id: string;
  owner_name: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  updated_at: string;
};

const TOOL_TITLES: Record<string, string> = {
  repetition: "Study repetition plans",
  formats: "Study question formats",
  generations: "Generated study quizzes",
  mistakes: "Study mistake notes",
  shelves: "Shared study shelves",
  goals: "Study goals",
  analytics: "Saved study analytics views",
};

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required for a study report." }, { status: 403 });
  }
  const type = new URL(request.url).searchParams.get("type") || "repetition";
  const admin = isSchoolAdmin(user);
  const staff = isStaff(user);

  if (type === "cards") {
    const setId = new URL(request.url).searchParams.get("set") || "";
    const sets = await visibleStudySets(user);
    const allowed = new Set(
      sets.filter((set) => admin || set.owner_id === user.id || user.role === "student" || user.role === "parent").map((set) => set.id)
    );
    if (setId && !allowed.has(setId)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const ids = setId ? [setId] : [...allowed];
    if (!ids.length) return csvResponse(["Card", "Back", "Set", "Position", "Interval days", "Ease", "Lapses", "Review decision", "Review note"], [], "schoolink-study-cards.csv");
    const cards = await all<{ id: string; front: string; back: string; set_title: string; position: number; interval_days: number; ease: number; lapses: number }>(
      `SELECT c.id, c.front, c.back, ss.title AS set_title, c.position, c.interval_days, c.ease, c.lapses
       FROM cards c JOIN study_sets ss ON ss.id = c.set_id
       WHERE c.set_id IN (${ids.map(() => "?").join(",")}) AND ss.school_id = ?
       ORDER BY ss.title, c.position LIMIT 5000`,
      ...ids, user.school_id
    );
    const reviews = await all<{ status: string; body: string | null; meta: string | null }>(
      "SELECT status, body, meta FROM records WHERE app = 'study_card_review' AND school_id = ?",
      user.school_id
    );
    const reviewByCard = new Map<string, { status: string; note: string }>();
    for (const row of reviews) {
      const meta = toolMeta(row.meta);
      if (meta.card_id) reviewByCard.set(String(meta.card_id), { status: row.status, note: row.body || "" });
    }
    const rows = cards.map((card) => {
      const review = reviewByCard.get(card.id);
      return [card.front, card.back, card.set_title, card.position, card.interval_days, card.ease, card.lapses, review?.status || "", review?.note || ""];
    });
    await logAudit(user.id, user.school_id, "study.cards.export", setId || "visible", { rows: rows.length, role: user.role });
    return csvResponse(["Card", "Back", "Set", "Position", "Interval days", "Ease", "Lapses", "Review decision", "Review note"], rows, "schoolink-study-cards.csv");
  }

  if (!TOOL_TITLES[type]) return NextResponse.json({ error: "Unknown report type" }, { status: 400 });
  if (type === "goals") {
    const children = user.role === "parent"
      ? (await all<{ id: string }>("SELECT student_id AS id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id)).map((row) => row.id)
      : [];
    const goals = await all<Row>(
      `SELECT r.id, r.owner_id, u.name AS owner_name, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.updated_at
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'study_goal' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 2000`,
      user.school_id
    );
    const visible = goals.filter((goal) => {
      if (user.role === "student") return goal.owner_id === user.id;
      if (user.role === "parent") return children.includes(goal.owner_id);
      if (admin) return true;
      return (toolMeta(goal.meta).shared_with || []).includes(user.id);
    });
    const rows = visible.map((goal) => {
      const meta = toolMeta(goal.meta);
      return [goal.owner_name, goal.title, goal.status, Number(meta.target_reviews) || 0, Number(meta.target_cards) || 0, meta.due_date || "", (meta.shared_with || []).length, meta.review_status || "", meta.feedback || "", goal.updated_at];
    });
    await logAudit(user.id, user.school_id, "study.goals.export", "csv", { rows: rows.length, role: user.role });
    return csvResponse(["Learner", "Goal", "Status", "Review target", "Mastery target", "Target date", "Shared staff", "Review", "Feedback", "Updated"], rows, "schoolink-study-goals.csv");
  }

  if (user.role === "parent") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const app = type === "repetition" ? "study_repetition_plan"
    : type === "formats" ? "study_question_format"
      : type === "generations" ? "study_generation"
        : type === "mistakes" ? "study_mistake_note"
          : type === "shelves" ? "study_library_shelf"
            : "study_analytics_view";
  const records = await all<Row>(
    `SELECT r.id, r.owner_id, u.name AS owner_name, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.updated_at
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 2000`,
    app, user.school_id
  );
  const visible = records.filter((row) => {
    if (admin) return true;
    if (row.owner_id === user.id) return true;
    const meta = toolMeta(row.meta);
    if ((meta.shared_with || []).includes(user.id)) return true;
    if (type === "shelves" && row.status === "published") return true;
    return staff && row.visibility === "school";
  });
  const header = ["Owner", "Title", "Detail", "Status", "Visibility", "Pinned", "Archived", "Shared staff", "Review", "Feedback", "Updated"];
  const rows = visible.map((row) => {
    const meta = toolMeta(row.meta);
    return [
      row.owner_name,
      row.title,
      row.subtitle || row.body || "",
      row.status,
      row.visibility,
      meta.pinned ? "yes" : "no",
      meta.archived ? "yes" : "no",
      (meta.shared_with || []).length,
      meta.review_status || (meta.decision as string) || "",
      meta.feedback || "",
      row.updated_at,
    ];
  });
  await logAudit(user.id, user.school_id, `study.${type}.export`, "csv", { rows: rows.length, role: user.role });
  return csvResponse(header, rows, `schoolink-study-${type}.csv`);
}
