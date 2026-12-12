import { promises as fs } from 'node:fs';
import path from 'node:path';
import { sanitizeStoredOutcome } from './outcome';
import type {
  ChatMessage,
  DebateSession,
  DebateSummary,
  ResearchEvent,
  StancePoint,
} from './types';

/**
 * A session is stored as two files:
 *
 *   <id>.meta.json   the small mutable state (scenario, agents, status, outcome)
 *   <id>.log.jsonl   the append-only transcript (messages, stance shifts, research)
 *
 * Ending a turn therefore costs one small file rewrite plus one append, instead
 * of re-serializing the whole transcript every time. That keeps the total disk
 * traffic of a debate linear in the number of messages rather than quadratic.
 *
 * Sessions written by older versions (a single <id>.json file) are still read,
 * and are migrated to the new layout on the next write.
 */

const MAX_CACHED_SESSIONS = 8;

type SessionMeta = Omit<DebateSession, 'messages' | 'stanceHistory' | 'researchLog'>;

type LogEntry =
  | { k: 'm'; d: ChatMessage }
  | { k: 's'; d: StancePoint }
  | { k: 'r'; d: ResearchEvent };

interface SessionItems {
  messages: ChatMessage[];
  stanceHistory: StancePoint[];
  researchLog: ResearchEvent[];
}

function getDataDir(): string {
  return process.env.AGENT_DEBATE_DATA_DIR || path.join(process.cwd(), 'data', 'debates');
}

function sanitizeId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean) {
    throw new Error('Invalid debate session id');
  }
  return clean;
}

function getMetaPath(id: string): string {
  return path.join(getDataDir(), `${sanitizeId(id)}.meta.json`);
}

function getLogPath(id: string): string {
  return path.join(getDataDir(), `${sanitizeId(id)}.log.jsonl`);
}

function getLegacyPath(id: string): string {
  return path.join(getDataDir(), `${sanitizeId(id)}.json`);
}

// The data directory is created once per directory. Checking it on every write
// costs a syscall that grows the cost of a turn without buying anything.
let ensuredDir: string | null = null;

async function ensureDir(): Promise<void> {
  const dir = getDataDir();
  if (ensuredDir === dir) return;
  await fs.mkdir(dir, { recursive: true });
  ensuredDir = dir;
}

// Identifies a session together with the directory it lives in, so pointing
// the server at another data directory never reuses the previous state.
function sessionKey(id: string): string {
  return path.join(getDataDir(), sanitizeId(id));
}

// Serializes every read-modify-write cycle per session id so the debate loop
// and concurrent user messages can never clobber each other's writes.
const sessionLocks = new Map<string, Promise<void>>();

function withSessionLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const key = sessionKey(id);
  const previous = sessionLocks.get(key) ?? Promise.resolve();
  const result = previous.then(fn, fn);
  const tail = result.then(
    () => undefined,
    () => undefined
  );
  sessionLocks.set(key, tail);
  void tail.then(() => {
    if (sessionLocks.get(key) === tail) {
      sessionLocks.delete(key);
    }
  });
  return result;
}

/**
 * The fingerprint of a file on disk. `exists` is part of it: a missing file
 * and an empty one are different states, and a legacy session has neither a
 * meta nor a log file, so the stamp has to say so explicitly.
 */
interface FileStamp {
  exists: boolean;
  mtimeMs: number;
  size: number;
}

const MISSING_STAMP: FileStamp = { exists: false, mtimeMs: 0, size: 0 };

async function statFile(filePath: string): Promise<FileStamp> {
  try {
    const stat = await fs.stat(filePath);
    return { exists: true, mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return { ...MISSING_STAMP };
  }
}

function sameStamp(a: FileStamp, b: FileStamp): boolean {
  return a.exists === b.exists && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

type SessionLayout = 'split' | 'legacy' | 'missing';

interface SessionStamps {
  layout: SessionLayout;
  meta: FileStamp;
  log: FileStamp;
  legacy: FileStamp;
}

/**
 * Works out which layout a session is stored in and fingerprints the files
 * that carry its content. A legacy session is recognized by the absence of a
 * meta file, not by a zeroed-out stamp, so it can never be mistaken for a
 * session that simply has no transcript yet.
 */
async function inspectSession(id: string): Promise<SessionStamps> {
  // All three files are fingerprinted every time. The legacy file is normally
  // gone, but a migration that was interrupted half-way leaves it behind, and
  // the next write has to be able to notice it and clean it up.
  const [meta, log, legacy] = await Promise.all([
    statFile(getMetaPath(id)),
    statFile(getLogPath(id)),
    statFile(getLegacyPath(id)),
  ]);
  const layout: SessionLayout = meta.exists ? 'split' : legacy.exists ? 'legacy' : 'missing';
  return { layout, meta, log, legacy };
}

interface CachedSession {
  stamps: SessionStamps;
  session: DebateSession;
  /** True when the transcript file is known to end with a line break. */
  logComplete: boolean;
}

/**
 * Parsed sessions are kept in memory so repeated reads inside a turn are free.
 * The cache is validated against the files on disk and dropped when they
 * change, and it is bounded so a long-running server cannot grow without end.
 */
const sessionCache = new Map<string, CachedSession>();

function cacheSession(
  key: string,
  session: DebateSession,
  stamps: SessionStamps,
  logComplete: boolean
): void {
  sessionCache.delete(key);
  sessionCache.set(key, { stamps, session, logComplete });
  while (sessionCache.size > MAX_CACHED_SESSIONS) {
    const oldest = sessionCache.keys().next();
    if (oldest.done) break;
    sessionCache.delete(oldest.value);
  }
}

function invalidateCache(id: string): void {
  sessionCache.delete(sessionKey(id));
}

function cacheHit(cached: CachedSession, stamps: SessionStamps): boolean {
  if (cached.stamps.layout !== stamps.layout) return false;
  if (stamps.layout === 'split') {
    return sameStamp(cached.stamps.meta, stamps.meta) && sameStamp(cached.stamps.log, stamps.log);
  }
  if (stamps.layout === 'legacy') {
    return sameStamp(cached.stamps.legacy, stamps.legacy);
  }
  return false;
}

/**
 * A private deep copy of a session. The cache keeps its own copy and hands out
 * copies, so neither a caller nor a mutator can corrupt the stored state —
 * not even by editing a single transcript entry in place.
 */
function snapshotSession(session: DebateSession): DebateSession {
  return structuredClone(session);
}

/**
 * Reads a file, retrying once on ENOENT. Writes go through a tmp file plus
 * rename, which can momentarily hide the target, and a live session must
 * never be reported as missing because of that.
 */
async function readFileWithRetry(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    await new Promise((resolve) => setTimeout(resolve, 30));
    return fs.readFile(filePath, 'utf-8');
  }
}

function toMeta(session: DebateSession): SessionMeta {
  const { messages: _m, stanceHistory: _s, researchLog: _r, ...meta } = session;
  return meta;
}

function toSummary(session: DebateSession): DebateSummary {
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    topic: session.scenario.topic,
    agentCount: session.agents.length,
    currentTurn: session.currentTurn,
    maxTurns: session.scenario.maxTurns,
    reachedConsensus: session.outcome?.reachedConsensus,
    updatedAt: session.updatedAt,
  };
}

function parseLog(raw: string): SessionItems {
  const messages: ChatMessage[] = [];
  const stanceHistory: StancePoint[] = [];
  const researchLog: ResearchEvent[] = [];

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry: LogEntry;
    try {
      entry = JSON.parse(trimmed) as LogEntry;
    } catch {
      // A torn final line from an interrupted append is skipped rather than
      // invalidating the whole transcript.
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    if (entry.k === 'm') messages.push(entry.d);
    else if (entry.k === 's') stanceHistory.push(entry.d);
    else if (entry.k === 'r') researchLog.push(entry.d);
  }

  return { messages, stanceHistory, researchLog };
}

function serializeEntry(kind: 'm' | 's' | 'r', data: unknown): string {
  return JSON.stringify({ k: kind, d: data });
}

/**
 * Reads the transcript file. The second value tells whether the file ends with
 * a line break, which decides if the next append needs a separator.
 */
async function readItems(id: string): Promise<{ items: SessionItems; logComplete: boolean }> {
  try {
    const raw = await readFileWithRetry(getLogPath(id));
    return {
      items: parseLog(raw),
      logComplete: raw.length === 0 || raw.endsWith('\n'),
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        items: { messages: [], stanceHistory: [], researchLog: [] },
        logComplete: true,
      };
    }
    throw err;
  }
}

/** Reads a session written by an older version (one JSON file per session). */
async function readLegacySession(id: string): Promise<DebateSession | null> {
  try {
    const raw = await readFileWithRetry(getLegacyPath(id));
    const parsed = JSON.parse(raw) as DebateSession;
    if (!parsed || !Array.isArray(parsed.messages)) return null;
    if (parsed.outcome) {
      parsed.outcome = sanitizeStoredOutcome(parsed.outcome);
    }
    return parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

interface LoadedSession {
  session: DebateSession;
  logComplete: boolean;
}

async function loadSession(id: string, stamps: SessionStamps): Promise<LoadedSession | null> {
  if (stamps.layout === 'legacy') {
    const session = await readLegacySession(id);
    if (!session) return null;
    // A legacy session has no transcript file, so there is nothing to append to.
    return { session, logComplete: true };
  }

  // The transcript is read before the meta on purpose. A session is deleted by
  // removing the meta file first, so reading the meta last turns "deleted
  // while we were reading it" into a clean "not found" instead of a session
  // whose meta survived but whose transcript had already been removed.
  const { items, logComplete } = await readItems(id);

  let metaRaw: string;
  try {
    metaRaw = await readFileWithRetry(getMetaPath(id));
  } catch (err) {
    // The session was deleted between the inspection and the read.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }

  const meta = JSON.parse(metaRaw) as SessionMeta;
  const session: DebateSession = {
    ...meta,
    messages: items.messages,
    stanceHistory: items.stanceHistory,
    researchLog: items.researchLog,
  };
  if (session.outcome) {
    session.outcome = sanitizeStoredOutcome(session.outcome);
  }
  return { session, logComplete };
}

/**
 * Returns the cached session when it still matches the files on disk, and
 * re-reads it otherwise. The object it returns belongs to the cache and must
 * not be mutated; callers work on a snapshot instead.
 */
async function readSession(id: string, stamps: SessionStamps): Promise<LoadedSession | null> {
  const key = sessionKey(id);
  const cached = sessionCache.get(key);
  if (cached && cacheHit(cached, stamps)) {
    return { session: cached.session, logComplete: cached.logComplete };
  }
  const loaded = await loadSession(id, stamps);
  if (!loaded) return null;
  cacheSession(key, loaded.session, stamps, loaded.logComplete);
  return loaded;
}

async function writeMetaFile(id: string, session: DebateSession): Promise<void> {
  const filePath = getMetaPath(id);
  const tmpPath = `${filePath}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(toMeta(session), null, 2), 'utf-8');
  await fs.rename(tmpPath, filePath);
}

async function writeLogFile(id: string, session: DebateSession): Promise<void> {
  const filePath = getLogPath(id);
  const tmpPath = `${filePath}.tmp`;
  const lines: string[] = [];
  for (const message of session.messages) lines.push(serializeEntry('m', message));
  for (const stance of session.stanceHistory) lines.push(serializeEntry('s', stance));
  for (const research of session.researchLog) lines.push(serializeEntry('r', research));
  await fs.writeFile(tmpPath, `${lines.join('\n')}\n`, 'utf-8');
  await fs.rename(tmpPath, filePath);
}

/**
 * Appends whole lines to the transcript without rewriting what is there.
 * `endsWithNewline` says whether the file already ends with a line break; a
 * line left half-written by an interrupted process has to be closed off
 * first, otherwise the two would merge into one broken line.
 */
async function appendLogLines(
  filePath: string,
  lines: string[],
  endsWithNewline: boolean
): Promise<void> {
  if (lines.length === 0) return;
  const separator = endsWithNewline ? '' : '\n';
  await fs.appendFile(filePath, `${separator}${lines.join('\n')}\n`, 'utf-8');
}

/** Drops the stale single-file version of a session once it was migrated. */
async function removeLegacyFile(id: string): Promise<void> {
  try {
    await fs.unlink(getLegacyPath(id));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

export async function listDebates(): Promise<DebateSummary[]> {
  await ensureDir();
  const names = await fs.readdir(getDataDir());
  const summaries: DebateSummary[] = [];

  const metaIds = new Set<string>();
  for (const name of names) {
    if (name.endsWith('.meta.json')) {
      metaIds.add(name.slice(0, -'.meta.json'.length));
    }
  }

  for (const name of names) {
    if (name.endsWith('.meta.json')) {
      try {
        const raw = await readFileWithRetry(path.join(getDataDir(), name));
        const meta = JSON.parse(raw) as SessionMeta;
        // The summary only needs the meta file, so the transcript is never read.
        summaries.push(
          toSummary({
            ...meta,
            messages: [],
            stanceHistory: [],
            researchLog: [],
          })
        );
      } catch {
        // Skip malformed files rather than crashing listing
      }
    } else if (name.endsWith('.json')) {
      const id = name.slice(0, -'.json'.length);
      // A legacy file next to a migrated session is stale; the meta file wins.
      if (metaIds.has(id)) continue;
      try {
        const raw = await readFileWithRetry(path.join(getDataDir(), name));
        const session = JSON.parse(raw) as DebateSession;
        if (session && Array.isArray(session.messages)) {
          summaries.push(toSummary(session));
        }
      } catch {
        // Skip malformed files rather than crashing listing
      }
    }
  }

  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Reads a session. The returned object is a private copy: editing it never
 * changes what is stored, and never changes what another reader sees.
 */
export async function getDebate(id: string): Promise<DebateSession | null> {
  const key = sanitizeId(id);
  const stamps = await inspectSession(key);
  if (stamps.layout === 'missing') return null;

  const loaded = await readSession(key, stamps);
  if (!loaded) return null;
  return snapshotSession(loaded.session);
}

/**
 * Writes the full session: the meta file plus a rewritten transcript.
 * Used when a session is created or when the transcript must be rebuilt.
 */
export async function saveDebate(session: DebateSession): Promise<DebateSession> {
  return withSessionLock(session.id, async () => {
    const key = sanitizeId(session.id);
    const updated: DebateSession = {
      ...session,
      updatedAt: new Date().toISOString(),
    };
    await ensureDir();
    await writeMetaFile(key, updated);
    await writeLogFile(key, updated);
    // The session now lives in the split layout; the old file is stale.
    await removeLegacyFile(key);
    const stamps = await inspectSession(key);
    cacheSession(sessionKey(key), snapshotSession(updated), stamps, true);
    return snapshotSession(updated);
  });
}

/**
 * Atomically applies `mutator` to the latest known session state.
 * Returns the persisted session, or null when the session does not exist.
 *
 * Only the newly added transcript entries are appended; the meta file is
 * rewritten because it is small and changes on almost every turn.
 */
export async function updateDebate(
  id: string,
  mutator: (session: DebateSession) => DebateSession | void
): Promise<DebateSession | null> {
  return withSessionLock(id, async () => {
    const key = sanitizeId(id);
    const stamps = await inspectSession(key);
    if (stamps.layout === 'missing') return null;

    // The cached copy is reused while it still matches the files on disk, so
    // extending a turn does not re-read the transcript it is about to grow.
    const loaded = await readSession(key, stamps);
    if (!loaded) return null;
    const base = loaded.session;

    // The mutator works on a private copy, so a write that fails cannot leave
    // the cache holding state that never reached the disk.
    const draft = snapshotSession(base);

    // The transcript of the cached session, used to tell an append from a
    // rewrite. The draft holds the very same entries, so a rewrite still shows
    // up as a difference, and no extra copy of the transcript is needed.
    const previousMessages = base.messages;
    const previousStances = base.stanceHistory;
    const previousResearch = base.researchLog;

    const mutated = mutator(draft) ?? draft;
    const updated: DebateSession = {
      ...mutated,
      updatedAt: new Date().toISOString(),
    };

    const appendOnly =
      isAppendOnly(updated.messages, previousMessages) &&
      isAppendOnly(updated.stanceHistory, previousStances) &&
      isAppendOnly(updated.researchLog, previousResearch);

    try {
      await ensureDir();

      // The meta file goes first: it carries the turn counter and the status.
      // If the process dies before the transcript is written, the debate
      // resumes one turn ahead of the transcript (a missing entry) instead of
      // replaying a turn that was already recorded, which would duplicate a
      // message and pay for the same model call twice.
      await writeMetaFile(key, updated);

      // A legacy session has no transcript file yet, so its transcript has to
      // be written in full; appending alone would drop what it already had.
      const canAppend = stamps.layout === 'split' && stamps.log.exists && appendOnly;

      if (canAppend) {
        const lines: string[] = [];
        for (const message of updated.messages.slice(previousMessages.length)) {
          lines.push(serializeEntry('m', message));
        }
        for (const stance of updated.stanceHistory.slice(previousStances.length)) {
          lines.push(serializeEntry('s', stance));
        }
        for (const research of updated.researchLog.slice(previousResearch.length)) {
          lines.push(serializeEntry('r', research));
        }
        await appendLogLines(getLogPath(key), lines, loaded.logComplete);
      } else {
        // The transcript was rewritten rather than extended: rebuild it.
        await writeLogFile(key, updated);
      }

      // The single-file version is stale in the split layout as well: a
      // migration interrupted between writing the meta file and removing the
      // old one leaves it behind, and nothing else would ever remove it.
      if (stamps.legacy.exists) {
        await removeLegacyFile(key);
      }
    } catch (err) {
      // The in-memory copy may no longer match the files; drop it so the next
      // read rebuilds the session from disk.
      invalidateCache(key);
      throw err;
    }

    const newStamps = await inspectSession(key);
    // The cache owns the persisted object; the caller gets a copy of it.
    cacheSession(sessionKey(key), updated, newStamps, true);
    return snapshotSession(updated);
  });
}

/**
 * True when `next` is `previous` plus extra items appended at the end.
 * Anything else (a rewrite, a reorder, a removal, or an entry that was edited
 * in place) forces a full rebuild, so no change can slip through unnoticed.
 *
 * The comparison is by content rather than identity because the draft is a
 * deep copy of the cached session; identity would report every entry as
 * changed and turn every append into a full rewrite.
 */
function isAppendOnly<T>(next: T[], previous: T[]): boolean {
  if (next.length < previous.length) return false;
  for (let i = 0; i < previous.length; i++) {
    if (next[i] === previous[i]) continue;
    if (JSON.stringify(next[i]) !== JSON.stringify(previous[i])) return false;
  }
  return true;
}

export async function deleteDebate(id: string): Promise<boolean> {
  return withSessionLock(id, async () => {
    const key = sanitizeId(id);
    invalidateCache(key);

    let removed = false;
    for (const filePath of [getMetaPath(key), getLogPath(key), getLegacyPath(key)]) {
      try {
        await fs.unlink(filePath);
        removed = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    return removed;
  });
}
