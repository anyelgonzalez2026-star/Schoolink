"use client";

import { useEffect } from "react";
import { markThreadReadAction } from "@/app/actions/communication";

export function MarkThreadRead({ threadId }: { threadId: string }) {
  useEffect(() => {
    markThreadReadAction(threadId).catch(() => {});
  }, [threadId]);
  return null;
}
