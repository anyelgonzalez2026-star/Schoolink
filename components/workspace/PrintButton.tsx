"use client";

import { Icon } from "@/components/icons";

export function PrintButton({ label = "Print / Save as PDF" }: { label?: string }) {
  return (
    <button type="button" className="btn" onClick={() => window.print()}>
      <Icon name="download" /> {label}
    </button>
  );
}
