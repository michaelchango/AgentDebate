import { extractJson } from './json-extract';
import type { AgentConfig, DebateSession, StancePoint } from './types';

/**
 * Pure stance/debate helpers shared by the server orchestrator and the client
 * dashboard. Kept free of Node-only imports so client components can use them.
 */

export function clampScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(-100, Math.min(100, Math.round(score)));
}

export function getLatestStanceMap(session: DebateSession): Record<string, StancePoint> {
  const map: Record<string, StancePoint> = {};
  for (const agent of session.agents) {
    map[agent.id] = {
      turn: 0,
      agentId: agent.id,
      score: clampScore(agent.initialStanceScore),
      delta: 0,
      thesis: agent.initialThesis,
      shiftReason: 'Initial position',
      timestamp: session.createdAt,
    };
  }
  for (const point of session.stanceHistory) {
    map[point.agentId] = point;
  }
  return map;
}

export function computeStanceSpread(session: DebateSession): {
  min: number;
  max: number;
  spread: number;
  average: number;
} {
  const latest = Object.values(getLatestStanceMap(session));
  if (latest.length === 0) return { min: 0, max: 0, spread: 0, average: 0 };
  const scores = latest.map((s) => s.score);
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const average = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  return { min, max, spread: max - min, average };
}

export function extractMentions(content: string, agents: AgentConfig[]): string[] {
  const mentionedIds: string[] = [];
  for (const agent of agents) {
    const escaped = agent.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const firstWord = agent.name.split(/\s+/)[0]?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fullRe = new RegExp(`@${escaped}(?![\\w-])`, 'i');
    const firstRe = firstWord ? new RegExp(`@${firstWord}(?![\\w-])`, 'i') : null;
    if (fullRe.test(content) || (firstRe && firstRe.test(content))) {
      mentionedIds.push(agent.id);
    }
  }
  return mentionedIds;
}

export const STANCE_START_TAG = '<<<STANCE>>>';
export const STANCE_END_TAG = '<<<END_STANCE>>>';

/**
 * Strips the trailing stance metadata block, leaving only the chat message.
 */
export function extractMessageContent(raw: string): string {
  const startIdx = raw.indexOf(STANCE_START_TAG);
  if (startIdx === -1) return raw.trim();
  return raw.slice(0, startIdx).trim();
}

/**
 * Returns how many characters of the raw stream can be pushed to the client:
 * everything before the stance tag, holding back any trailing partial tag so
 * the metadata block never leaks into the chat bubble. Prose that merely
 * contains `<<<` is streamed normally.
 */
export function computeStreamSafeEnd(raw: string): number {
  const markerIdx = raw.indexOf(STANCE_START_TAG);
  if (markerIdx !== -1) return markerIdx;

  for (let hold = Math.min(STANCE_START_TAG.length - 1, raw.length); hold > 0; hold--) {
    if (raw.endsWith(STANCE_START_TAG.slice(0, hold))) {
      return raw.length - hold;
    }
  }
  return raw.length;
}

export function parseAgentStreamOutput(
  raw: string,
  fallbackStance: StancePoint
): {
  content: string;
  score: number;
  thesis: string;
  shiftReason: string;
} {
  const startIdx = raw.indexOf(STANCE_START_TAG);

  if (startIdx === -1) {
    return {
      content: raw.trim(),
      score: fallbackStance.score,
      thesis: fallbackStance.thesis,
      shiftReason: 'Maintained previous position',
    };
  }

  const content = raw.slice(0, startIdx).trim();
  const afterStart = raw.slice(startIdx + STANCE_START_TAG.length);
  const endIdx = afterStart.indexOf(STANCE_END_TAG);
  const jsonPart = (endIdx === -1 ? afterStart : afterStart.slice(0, endIdx)).trim();

  try {
    const parsed = extractJson<{
      score?: number;
      thesis?: string;
      shiftReason?: string;
    }>(jsonPart);

    const score =
      typeof parsed.score === 'number' ? clampScore(parsed.score) : fallbackStance.score;
    const thesis =
      typeof parsed.thesis === 'string' && parsed.thesis.trim()
        ? parsed.thesis.trim()
        : fallbackStance.thesis;
    const shiftReason =
      typeof parsed.shiftReason === 'string' && parsed.shiftReason.trim()
        ? parsed.shiftReason.trim()
        : score === fallbackStance.score
          ? 'Reinforced current view'
          : 'Updated based on group discussion';

    return { content, score, thesis, shiftReason };
  } catch {
    return {
      content,
      score: fallbackStance.score,
      thesis: fallbackStance.thesis,
      shiftReason: 'Maintained previous position',
    };
  }
}
