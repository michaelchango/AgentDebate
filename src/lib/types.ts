export type LLMProvider = 'openai' | 'gemini' | 'anthropic';

export interface AgentModelConfig {
  /** References a configured model profile; the key itself stays in the settings file. */
  profileId?: string;
  provider?: LLMProvider;
  model?: string;
  baseUrl?: string;
}

export interface AgentConfig {
  id: string;
  name: string;
  role: string;
  avatar: string;
  color: string;
  persona: string;
  initialStanceScore: number; // -100 (Strongly Oppose) to +100 (Strongly Support)
  initialThesis: string;
  modelConfig?: AgentModelConfig;
}

/** A document the participant uploaded for the agents to read. */
export interface MaterialRef {
  id: string;
  name: string;
  bytes: number;
  chars: number;
}

export interface ScenarioConfig {
  topic: string;
  goal: string;
  background: string;
  referenceUrls: string[];
  maxTurns: number;
  language: 'auto' | 'en' | 'zh';
  consensusThreshold: number;
  /** Documents uploaded by the participant; the agents read them as material. */
  materials?: MaterialRef[];
  /** The participant's steering note: what the group should dig into next. */
  focus?: string;
}

export interface StancePoint {
  turn: number;
  agentId: string;
  score: number;
  delta: number;
  thesis: string;
  shiftReason: string;
  timestamp: string;
}

export interface ResearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface ResearchEvent {
  id: string;
  turn: number;
  agentId: string;
  agentName: string;
  tool: 'web_search' | 'fetch_url';
  queryOrUrl: string;
  results: ResearchResult[];
  summary?: string;
  timestamp: string;
}

export interface StanceSnapshot {
  score: number;
  delta: number;
  thesis: string;
  shiftReason: string;
}

export interface ChatMessage {
  id: string;
  turn: number;
  senderType: 'agent' | 'user' | 'system';
  senderId: string;
  senderName: string;
  senderRole?: string;
  avatar?: string;
  color?: string;
  content: string;
  mentions?: string[];
  stanceSnapshot?: StanceSnapshot;
  researchIds?: string[];
  systemKind?: 'research' | 'stance_shift' | 'moderator' | 'status';
  timestamp: string;
}

export interface ConflictPosition {
  agentName: string;
  stance: string;
  evidence: string;
}

export interface ConflictItem {
  point: string;
  positions: ConflictPosition[];
}

export interface EvidenceItem {
  claim: string;
  sourceTitle: string;
  sourceUrl: string;
}

export interface DebateOutcome {
  reachedConsensus: boolean;
  headline: string;
  summary: string;
  consensusStatement?: string;
  agreements: string[];
  conflicts: ConflictItem[];
  keyEvidence: EvidenceItem[];
  nextSteps: string[];
  generatedAt: string;
}

export type DebateStatus = 'draft' | 'running' | 'paused' | 'completed';

export interface BackgroundDoc {
  url: string;
  title: string;
  content: string;
}

export interface DebateSession {
  id: string;
  title: string;
  status: DebateStatus;
  scenario: ScenarioConfig;
  agents: AgentConfig[];
  messages: ChatMessage[];
  stanceHistory: StancePoint[];
  researchLog: ResearchEvent[];
  currentTurn: number;
  fetchedBackgroundContext?: BackgroundDoc[];
  outcome?: DebateOutcome;
  /** Set when the AI moderator ended the discussion early; cleared by a user interjection. */
  moderatorConcluded?: boolean;
  lastError?: string;
  /** Latest non-fatal degradation notice (aux model fallback, skipped research, ...). */
  lastWarning?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DebateSummary {
  id: string;
  title: string;
  status: DebateStatus;
  topic: string;
  agentCount: number;
  currentTurn: number;
  maxTurns: number;
  reachedConsensus?: boolean;
  updatedAt: string;
}

export type SSEEvent =
  | { type: 'session_snapshot'; session: DebateSession }
  | { type: 'moderator_thinking'; turn: number; note: string }
  | { type: 'agent_thinking'; turn: number; agentId: string; agentName: string }
  | { type: 'research_started'; turn: number; agentId: string; agentName: string; tool: string; queryOrUrl: string }
  | { type: 'research_completed'; event: ResearchEvent }
  | { type: 'message_delta'; messageId: string; agentId: string; delta: string }
  | { type: 'message_created'; message: ChatMessage }
  | { type: 'stance_updated'; stance: StancePoint }
  | { type: 'status_changed'; status: DebateStatus; reason?: string }
  | { type: 'outcome_generated'; outcome: DebateOutcome }
  | { type: 'warning'; message: string }
  | { type: 'error'; message: string }
  | { type: 'stream_end' };
