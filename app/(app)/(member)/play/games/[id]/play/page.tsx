import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff, canAccessClass } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { GameChallenge } from "@/components/games/GameChallenge";
import { Badge, Card, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { parseGameMeta, questionOptions, type GameMeta } from "@/lib/games";

export const metadata = { title: "Play challenge" };

export default async function ChallengePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const config = await one<{ id: string; school_id: string; owner_id: string; title: string; status: string; visibility: string; meta: string | null }>(
    "SELECT id, school_id, owner_id, title, status, visibility, meta FROM records WHERE id = ? AND app = 'game_config'", id
  );
  if (!config || !user.school_id || config.school_id !== user.school_id) notFound();
  const meta = parseGameMeta<GameMeta>(config.meta, {});
  const manager = config.owner_id === user.id || ["admin", "principal"].includes(user.role);
  if (!manager && (config.status !== "published" || config.visibility === "private")) notFound();
  if (user.role === "parent") notFound();
  if (meta.class_id && !(await canAccessClass(user, meta.class_id))) notFound();
  if (!meta.quiz_id) notFound();
  const questions = await all<{ id: string; prompt: string; options: string; points: number }>(
    "SELECT id, prompt, options, points FROM questions WHERE quiz_id = ? AND type = 'mcq' ORDER BY position LIMIT ?",
    meta.quiz_id, meta.question_limit || 10
  );
  const preview = isStaff(user);
  if (!questions.length) {
    return (
      <div className="fade-in">
        <PageHeader eyebrow="Play" title="Challenge unavailable" subtitle="The source quiz has no multiple-choice questions." />
        <Card><div className="card-body"><Link className="btn" href={`/play/games/${id}`}>Back to game</Link></div></Card>
      </div>
    );
  }

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/play/games">Game library</Link><Icon name="chevron-right" size={12} /><Link href={`/play/games/${id}`}>{config.title}</Link><Icon name="chevron-right" size={12} /><span>Play</span></div>
      <PageHeader
        eyebrow={preview ? "Staff preview" : "Student challenge"}
        title={config.title}
        subtitle={`${questions.length} questions · ${meta.seconds_per_question || 20} seconds each${meta.accessibility?.extra_time ? " · extra-time support applied" : ""}`}
        actions={<Badge tone={preview ? "amber" : "green"}>{preview ? "Preview, no score saved" : "Scored on submit"}</Badge>}
      />
      <GameChallenge
        gameId={config.id}
        title={config.title}
        questions={questions.map((question) => ({
          id: question.id,
          prompt: question.prompt,
          options: questionOptions(question.options),
          points: Number(question.points) || 1,
        }))}
        seconds={meta.seconds_per_question || 20}
        accessibility={meta.accessibility || {}}
        preview={preview}
      />
    </div>
  );
}
