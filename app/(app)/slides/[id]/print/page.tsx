import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, canAccessClass, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { SLIDE_THEMES } from "@/components/productivity/types";
import { PrintButton } from "@/components/workspace/PrintButton";
import { Icon } from "@/components/icons";

export const metadata = { title: "Print presentation" };

export default async function DeckPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const deck = await one<{ id: string; school_id: string | null; owner_id: string; title: string; theme: string; visibility: string; class_id: string | null; updated_at: string; owner_name: string }>(
    `SELECT d.*, u.name AS owner_name FROM decks d JOIN users u ON u.id = d.owner_id WHERE d.id = ?`, id
  );
  if (!deck) notFound();
  const sameSchool = !!user.school_id && deck.school_id === user.school_id;
  const classAllowed = deck.visibility === "class" && !!deck.class_id ? await canAccessClass(user, deck.class_id) : false;
  const allowed = deck.owner_id === user.id || (sameSchool && (isSchoolAdmin(user) || deck.visibility === "school" || classAllowed));
  if (!allowed) notFound();
  const canEdit = deck.owner_id === user.id || (sameSchool && isSchoolAdmin(user));
  const slides = await all<{ id: string; title: string; body: string; notes: string; layout: string }>(
    `SELECT id, title, body, ${canEdit ? "notes" : "'' AS notes"}, layout FROM slides WHERE deck_id = ? ORDER BY position`, id
  );
  const theme = SLIDE_THEMES[deck.theme] || SLIDE_THEMES.ocean;

  return (
    <div className="fade-in">
      <style>{`
        .print-page { page-break-after: always; break-after: page; margin-bottom: 22px; }
        .print-slide { position: relative; width: 100%; aspect-ratio: 16 / 9; padding: 6%; box-sizing: border-box; border-radius: 10px; overflow: hidden; }
        .print-slide h2 { font-size: clamp(20px, 4vw, 44px); margin: 0 0 14px; }
        .print-slide p { font-size: clamp(13px, 2vw, 22px); line-height: 1.55; white-space: pre-line; margin: 0; }
        .print-slide.title-slide { display: flex; flex-direction: column; justify-content: center; text-align: center; }
        .print-notes { margin-top: 10px; padding: 10px 12px; border-left: 3px solid #94a3b8; background: #f8fafc; color: #334155; font-size: 12px; white-space: pre-line; }
        @media print {
          @page { size: landscape; margin: 0; }
          .no-print { display: none !important; }
          .print-slide { border-radius: 0; width: 100vw; height: 100vh; aspect-ratio: auto; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .print-notes { font-size: 9pt; border-left: 0; background: #fff; page-break-before: always; }
          .sidebar, .topbar, .skip-link, .offline-bar { display: none !important; }
          .main { margin-left: 0 !important; }
          .content { padding: 0 !important; max-width: none !important; }
          body { background: #fff; }
        }
      `}</style>
      <div className="row-between wrap mb-2 no-print">
        <div className="row wrap">
          <Link href={`/slides/${deck.id}`} className="btn btn-sm"><Icon name="chevron-left" /> Back to deck</Link>
          <span className="small muted">{deck.title} · {slides.length} slides · {deck.owner_name}</span>
        </div>
        <PrintButton />
      </div>
      <p className="tiny muted no-print" style={{ marginBottom: 12 }}>
        Print at landscape, or choose “Save as PDF” in the print dialog. Speaker notes are shown here only for editors and are hidden when printed.
      </p>
      {slides.map((slide, i) => (
        <div key={slide.id} className="print-page">
          <section
            className={`print-slide${slide.layout === "title" ? " title-slide" : ""}`}
            style={{ background: theme.bg, color: theme.fg }}
          >
            <div style={{ position: "absolute", top: 18, left: 26, width: 36, height: 4, background: theme.accent, borderRadius: 4 }} />
            {slide.layout === "title" ? (
              <>
                <h2>{slide.title || "Untitled slide"}</h2>
                <p>{slide.body}</p>
              </>
            ) : (
              <>
                <h2>{slide.title || "Untitled slide"}</h2>
                <p>{slide.layout === "bullets" ? slide.body.split("\n").filter(Boolean).map((line) => `• ${line}`).join("\n") : slide.body}</p>
              </>
            )}
            <div style={{ position: "absolute", bottom: 14, right: 20, fontSize: 11, opacity: 0.55 }}>{i + 1} / {slides.length}</div>
          </section>
          {canEdit && slide.notes ? <div className="print-notes"><strong>Speaker notes {i + 1}:</strong> {slide.notes}</div> : null}
        </div>
      ))}
      {!slides.length ? <p className="small muted">This presentation has no slides.</p> : null}
      <p className="tiny muted no-print" style={{ marginTop: 16 }}>Made By Anyel Gonzalez</p>
    </div>
  );
}
