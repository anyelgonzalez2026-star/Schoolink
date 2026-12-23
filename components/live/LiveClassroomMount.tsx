"use client";

import dynamic from "next/dynamic";

const Inner = dynamic(() => import("./LiveClassroom").then((mod) => mod.LiveClassroom), {
  ssr: false,
  loading: () => <div className="card"><div className="card-body small muted">Loading live classroom…</div></div>,
});

type Props = {
  classId: string;
  currentUserId: string;
};

export function LiveClassroomMount(props: Props) {
  return <Inner {...props} />;
}
