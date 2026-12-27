import type { CommentRecord, PullRequestRecords, ThreadRecords } from './stenographer.service.js';
import type { Suggestion } from './suggestions.js';

export type CommentSource =
  | {
      kind: 'thread';
      threadId: string;
      rootCommentId: bigint;
      path: string;
      isCouncilThread: boolean;
    }
  | { kind: 'main' | 'review'; url: string };

export interface PromptComment {
  ref?: string;
  author: string;
  isBot: boolean;
  writtenAt: string;
  text: string;
  suggestions?: Suggestion[];
  path?: string;
  lines?: ThreadRecords['lines'];
}

export interface SelectedComments {
  /** Threads of carried claims, no ref. */
  repliesByThread: Map<string, PromptComment[]>;
  /** Everything else, with ref 'R1', 'R2', ... */
  comments: PromptComment[];
  /** By ref. */
  sources: Map<string, CommentSource>;
  /** Key to `updatedAt`. */
  readComments: Record<string, string>;
  leftOut: number;
}

const replyBudgetInBytes = 30_000;
const totalBudgetInBytes = 60_000;

interface Candidate {
  key: string;
  record: CommentRecord;
  entry: PromptComment;
  source: CommentSource;
}

const entryOf = ({ author, createdAt, text }: CommentRecord): PromptComment => ({
  author: author.login,
  isBot: author.isBot,
  writtenAt: createdAt,
  text,
});

function candidatesOf(
  { threads, mainThread, reviews }: PullRequestRecords,
  { repo, prNumber }: { repo: string; prNumber: number }
): Candidate[] {
  const pageUrl = `https://github.com/${repo}/pull/${prNumber}`;
  const threadComments = threads.flatMap(
    ({ threadId, rootCommentId, isStartedByCouncil, path, lines, records }) => {
      const source = {
        kind: 'thread' as const,
        threadId,
        rootCommentId,
        path,
        isCouncilThread: isStartedByCouncil,
      };

      return records.map((record) => ({
        key: `thread:${record.id}`,
        record,
        entry: {
          ...entryOf(record),
          path,
          lines,
          ...(record.suggestions.length > 0 && { suggestions: record.suggestions }),
        },
        source,
      }));
    }
  );

  return [
    ...threadComments,
    ...mainThread.map((record) => ({
      key: `main:${record.id}`,
      record,
      entry: entryOf(record),
      source: { kind: 'main' as const, url: `${pageUrl}#issuecomment-${record.id}` },
    })),
    ...reviews.map((record) => ({
      key: `review:${record.id}`,
      record,
      entry: entryOf(record),
      source: { kind: 'review' as const, url: `${pageUrl}#pullrequestreview-${record.id}` },
    })),
  ];
}

const newestFirst = ({ record: first }: Candidate, { record: second }: Candidate) =>
  second.updatedAt.localeCompare(first.updatedAt) || Number(second.id - first.id);

const oldestFirst = ({ record: first }: Candidate, { record: second }: Candidate) =>
  first.createdAt.localeCompare(second.createdAt) || Number(first.id - second.id);

const sizeInBytes = ({ entry }: Candidate) => Buffer.byteLength(JSON.stringify(entry));

/** Newest first: one that does not fit is skipped, a smaller one after it can still fit. */
function chooseWithin(candidates: Candidate[], budgetInBytes: number) {
  const chosen: Candidate[] = [];
  let usedBytes = 0;

  for (const candidate of candidates.toSorted(newestFirst)) {
    const size = sizeInBytes(candidate);

    if (usedBytes + size <= budgetInBytes) {
      chosen.push(candidate);
      usedBytes += size;
    }
  }

  return { chosen, usedBytes };
}

export function selectComments(
  records: PullRequestRecords,
  carriedThreadIds: ReadonlySet<string>,
  alreadyRead: Readonly<Record<string, string>>,
  pullRequest: { repo: string; prNumber: number }
): SelectedComments {
  const fresh = candidatesOf(records, pullRequest).filter(
    ({ key, record }) => alreadyRead[key] !== record.updatedAt
  );
  const isReply = ({ source }: Candidate) =>
    source.kind === 'thread' && carriedThreadIds.has(source.threadId);
  const replies = chooseWithin(fresh.filter(isReply), replyBudgetInBytes);
  const others = chooseWithin(
    fresh.filter((candidate) => !isReply(candidate)),
    totalBudgetInBytes - replies.usedBytes
  );
  const chosen = [...replies.chosen, ...others.chosen].toSorted(oldestFirst);
  const selected: SelectedComments = {
    repliesByThread: new Map(),
    comments: [],
    sources: new Map(),
    readComments: { ...alreadyRead },
    leftOut: fresh.length - chosen.length,
  };

  for (const candidate of chosen) {
    const { key, record, entry, source } = candidate;
    selected.readComments[key] = record.updatedAt;

    if (source.kind === 'thread' && isReply(candidate)) {
      const earlier = selected.repliesByThread.get(source.threadId) ?? [];
      selected.repliesByThread.set(source.threadId, [...earlier, entry]);
    } else {
      const ref = `R${selected.comments.length + 1}`;
      selected.comments.push({ ref, ...entry });
      selected.sources.set(ref, source);
    }
  }

  return selected;
}
