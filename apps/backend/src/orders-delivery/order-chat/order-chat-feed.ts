import { StoryEntry } from '../orders/order-story';
import { ChatMessageRow } from './order-chat-repository';
import { FeedCursor } from './order-chat-validation';

export type FeedEntry =
  | { readonly kind: 'system'; readonly id: string; readonly atMs: number; readonly text: string }
  | { readonly kind: 'message'; readonly id: string; readonly atMs: number; readonly message: ChatMessageRow };

const rankOf = (e: FeedEntry): 0 | 1 => (e.kind === 'system' ? 0 : 1);

function compare(a: FeedCursor, b: FeedCursor): number {
  return a.atMs - b.atMs || a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export const cursorOf = (e: FeedEntry): FeedCursor => ({ atMs: e.atMs, rank: rankOf(e), id: e.id });

export function systemEntries(story: readonly StoryEntry[]): FeedEntry[] {
  return story.map((s, index) => ({ kind: 'system', id: s.sourceId ?? `s:${String(index)}`, atMs: Date.parse(s.at), text: s.text }));
}

export interface FeedPage {
  readonly entries: readonly FeedEntry[];
  readonly hasMore: boolean;
}

export function pageOf(messages: readonly ChatMessageRow[], milestones: readonly FeedEntry[], before: FeedCursor | null, limit: number): FeedPage {
  const seen = new Set<string>();
  const system = milestones.filter((e) => {
    if (seen.has(e.id) || (before !== null && compare(cursorOf(e), before) >= 0)) {
      return false;
    }
    seen.add(e.id);
    return true;
  });
  const typed: FeedEntry[] = messages.map((message) => ({ kind: 'message', id: message.messageId, atMs: message.atMs, message }));
  const newestFirst = [...system, ...typed].sort((a, b) => compare(cursorOf(b), cursorOf(a)));
  const hasMore = newestFirst.length > limit;
  return { entries: newestFirst.slice(0, limit).reverse(), hasMore };
}
