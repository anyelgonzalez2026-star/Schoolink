import { Tabs } from "@/components/ui";

type StudyTab = "sets" | "library" | "goals" | "mistakes" | "analytics" | "sessions";

const ITEMS: Array<{ key: StudyTab; href: string; label: string }> = [
  { key: "sets", href: "/study", label: "My sets" },
  { key: "library", href: "/study/library", label: "Library" },
  { key: "goals", href: "/study/goals", label: "Goals" },
  { key: "mistakes", href: "/study/mistakes", label: "Mistakes" },
  { key: "analytics", href: "/study/analytics", label: "Analytics" },
  { key: "sessions", href: "/study/sessions", label: "Planner" },
];

export function StudyTabs({ active }: { active: StudyTab }) {
  return (
    <Tabs
      wrap
      items={ITEMS.map((item) => ({
        href: item.href,
        label: item.label,
        active: item.key === active,
      }))}
    />
  );
}
