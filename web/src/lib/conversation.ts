/**
 * Cold-email conversation shape: our first email, follow-ups sent before any answer, the
 * lead's replies, and our answers to them. Used by the thread list and the thread timeline.
 */
import type { Message, Thread } from "@/lib/types";
import { span } from "@/lib/format";

export type StepKind = "first" | "followup" | "reply" | "answer" | "received";

export interface Step {
  kind: StepKind;
  label: string;
}

const isReply = (m: Message) => m.direction === "inbound" && !m.labels.includes("spam");

/** One label per message, in thread order (oldest first). */
export function conversationSteps(messages: Message[]): Step[] {
  let sent = 0;
  let replies = 0;
  let seenReply = false;
  return messages.map((m) => {
    if (m.direction === "inbound") {
      if (!isReply(m)) return { kind: "received", label: "Received" };
      replies++;
      // Mail that starts the thread from outside is an incoming email, not a reply.
      if (!sent && !seenReply) {
        seenReply = true;
        return { kind: "received", label: "Received" };
      }
      seenReply = true;
      return { kind: "reply", label: replies === 1 ? "Reply" : `Reply ${replies}` };
    }
    if (seenReply) return { kind: "answer", label: "Your reply" };
    sent++;
    return sent === 1 ? { kind: "first", label: "First email" } : { kind: "followup", label: `Follow-up ${sent - 1}` };
  });
}

export type ThreadState = { kind: "new-reply" | "replied" | "answered" | "awaiting" | "received"; label: string };

/** Where a thread stands, for the list and the thread header. */
export function threadState(t: Thread, now = Date.now()): ThreadState | null {
  const out = t.outbound_count ?? 0;
  const inb = t.inbound_count ?? 0;
  if (t.outbound_count === undefined) return null;
  if (inb > 0 && t.last_direction === "inbound") {
    return t.labels.includes("unread") ? { kind: "new-reply", label: out ? "New reply" : "New" } : { kind: out ? "replied" : "received", label: out ? "Replied" : "Received" };
  }
  if (inb > 0) return { kind: "answered", label: "You replied" };
  if (out > 0) {
    const since = t.last_outbound_at ? ` · ${span(now - Date.parse(t.last_outbound_at))}` : "";
    return { kind: "awaiting", label: `Awaiting reply${since}` };
  }
  return null;
}

/** "Replied after 2 days" from the first email to the first reply. */
export function replyLatency(t: Thread, messages: Message[]): string | null {
  const first = messages.find((m) => m.direction === "outbound");
  if (!first || !t.first_reply_at) return null;
  const ms = Date.parse(t.first_reply_at) - Date.parse(first.timestamp);
  return ms > 0 ? `Replied after ${span(ms)}` : null;
}
