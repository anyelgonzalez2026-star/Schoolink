"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { LIVE_REACTIONS, type LivePerson, type LiveReaction } from "@/lib/live-types";
import { Avatar, Badge, Card, CardHeader } from "@/components/ui";

type Props = {
  classId: string;
  currentUserId: string;
};

type RoomResponse = { topic?: string; people?: LivePerson[]; error?: string };

function validPeople(value: unknown): LivePerson[] {
  if (!Array.isArray(value)) return [];
  return value.filter((p): p is LivePerson => !!p && typeof p === "object" && typeof (p as LivePerson).user_id === "string");
}

async function liveAction<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/live/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || "Live classroom action failed.");
  return data;
}

export function LiveClassroom({ classId, currentUserId }: Props) {
  const [people, setPeople] = useState<LivePerson[]>([]);
  const [reactions, setReactions] = useState<LiveReaction[]>([]);
  const [topic, setTopic] = useState("");
  const [connected, setConnected] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const me = people.find((p) => p.user_id === currentUserId);

  useEffect(() => {
    let active = true;
    let client: ReturnType<typeof createClient> | null = null;
    let channel: ReturnType<ReturnType<typeof createClient>["channel"]> | null = null;

    const start = async () => {
      try {
        const response = await fetch(`/api/live/room?classId=${encodeURIComponent(classId)}`, { cache: "no-store" });
        const room = (await response.json().catch(() => ({}))) as RoomResponse;
        if (!response.ok) throw new Error(room.error || "Live classroom is unavailable.");
        if (!active) return;
        setPeople(validPeople(room.people));
        setTopic(room.topic || "");
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
        const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        if (!url || !anonKey) throw new Error("Realtime is not configured.");
        client = createClient(url, anonKey, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        channel = client
          .channel(room.topic || "", { config: { broadcast: { self: false } } })
          .on("broadcast", { event: "state" }, ({ payload }) => {
            setPeople(validPeople(payload?.people));
          })
          .on("broadcast", { event: "reaction" }, ({ payload }) => {
            const reaction = payload as LiveReaction;
            if (!reaction || typeof reaction.id !== "string" || typeof reaction.value !== "string") return;
            setReactions((current) => [...current.slice(-5), reaction]);
            window.setTimeout(() => {
              setReactions((current) => current.filter((r) => r.id !== reaction.id));
            }, 4500);
          })
          .subscribe((status) => {
            if (active) setConnected(status === "SUBSCRIBED");
          });
      } catch (cause) {
        if (active) {
          setConnected(false);
          setError(cause instanceof Error ? cause.message : "Live classroom is unavailable.");
        }
      }
    };

    void start();
    return () => {
      active = false;
      if (client && channel) void client.removeChannel(channel);
    };
  }, [classId]);

  useEffect(() => {
    let active = true;
    const beat = async () => {
      try {
        const result = await liveAction<{ people: LivePerson[] }>({ classId, action: "heartbeat" });
        if (active) {
          setPeople(result.people);
          setError(null);
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Live classroom is unavailable.");
      }
    };
    void beat();
    const timer = window.setInterval(beat, 25000);
    return () => {
      active = false;
      window.clearInterval(timer);
      void liveAction({ classId, action: "leave" }).catch(() => {});
    };
  }, [classId]);

  const reactionsUi = useMemo(
    () => reactions.map((reaction) => (
      <span key={reaction.id} className="badge">
        {reaction.value} {reaction.name}
      </span>
    )),
    [reactions]
  );

  const toggleHand = async () => {
    setPending(true);
    try {
      const result = await liveAction<{ people: LivePerson[] }>({
        classId,
        action: "hand",
        raised: !me?.hand_raised,
      });
      setPeople(result.people);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not raise your hand.");
    } finally {
      setPending(false);
    }
  };

  const react = async (value: string) => {
    try {
      const result = await liveAction<{ reaction: LiveReaction }>({ classId, action: "reaction", value });
      setReactions((current) => [...current.slice(-5), result.reaction]);
      window.setTimeout(() => {
        setReactions((current) => current.filter((r) => r.id !== result.reaction.id));
      }, 4500);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send the reaction.");
    }
  };

  return (
    <Card>
      <CardHeader
        title="Live classroom"
        subtitle={`${people.length} ${people.length === 1 ? "person" : "people"} present`}
        action={<Badge tone={connected ? "green" : "amber"}>{connected ? "Realtime on" : "Connecting"}</Badge>}
      />
      <div className="card-body stack-sm">
        <div className="row wrap" style={{ gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm${me?.hand_raised ? " btn-primary" : ""}`}
            onClick={toggleHand}
            disabled={pending || !topic}
            aria-pressed={!!me?.hand_raised}
          >
            {me?.hand_raised ? "Lower hand" : "Raise hand"}
          </button>
          <div className="row" style={{ gap: 4 }} aria-label="Send a reaction">
            {LIVE_REACTIONS.map((reaction) => (
              <button
                key={reaction}
                type="button"
                className="btn btn-sm"
                onClick={() => react(reaction)}
                disabled={!topic}
                aria-label={`React with ${reaction}`}
                style={{ padding: "4px 8px" }}
              >
                {reaction}
              </button>
            ))}
          </div>
          <span className="tiny muted">Presence updates every 25 seconds.</span>
        </div>
        {error ? <div className="alert alert-danger">{error}</div> : null}
        <div className="row wrap" style={{ gap: 10 }}>
          {people.length ? (
            people.map((person) => (
              <div key={person.user_id} className="row" style={{ gap: 6 }}>
                <Avatar name={person.name} color={person.avatar_color} />
                <div>
                  <div className="small" style={{ fontWeight: 600 }}>
                    {person.name}{person.user_id === currentUserId ? " (you)" : ""}
                  </div>
                  <div className="tiny muted">{person.hand_raised ? "✋ Hand raised" : person.role}</div>
                </div>
              </div>
            ))
          ) : (
            <span className="small muted">No one is in the live room yet.</span>
          )}
        </div>
        {reactions.length ? (
          <div className="row wrap" style={{ gap: 8 }} aria-live="polite">
            {reactionsUi}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
