import type { AgentConfig, ScenarioConfig } from './types';

export interface ScenarioTemplate {
  id: string;
  label: string;
  badge: string;
  title: string;
  scenario: ScenarioConfig;
  agents: AgentConfig[];
}

export const AGENT_COLORS = [
  '#07C160', // WeChat Green
  '#2563EB', // Royal Blue
  '#D97706', // Amber
  '#DC2626', // Crimson
  '#7C3AED', // Violet
  '#0891B2', // Cyan
];

export const SCENARIO_TEMPLATES: ScenarioTemplate[] = [
  {
    id: 'ai-microservices',
    label: 'Should our 12-person startup migrate from a monolith to microservices?',
    badge: 'Engineering · EN',
    title: 'Monolith vs Microservices Migration',
    scenario: {
      topic: 'Should a 12-engineer B2B SaaS startup migrate its core Node.js/Postgres monolith to microservices right now?',
      goal: 'Reach an actionable architectural decision for the next 12 months with clear triggers and trade-offs.',
      background:
        'Current monolith serves 400 enterprise customers at ~1,200 RPS peak. Deployments take 18 minutes and occasional noisy-neighbor CPU spikes happen during nightly PDF/AI batch jobs.',
      referenceUrls: [],
      maxTurns: 10,
      language: 'en',
      consensusThreshold: 25,
    },
    agents: [
      {
        id: 'agent-1',
        name: 'Alex Chen',
        role: 'Principal Systems Architect',
        avatar: '🏗️',
        color: '#2563EB',
        persona:
          'Advocates modular monoliths first, skeptical of premature distributed systems complexity, cites Conway’s Law and operational overhead.',
        initialStanceScore: -65,
        initialThesis: 'Stay on a modular monolith; extract only the CPU-heavy PDF/AI worker.',
      },
      {
        id: 'agent-2',
        name: 'Maya Patel',
        role: 'Platform & Scale Lead',
        avatar: '⚡',
        color: '#07C160',
        persona:
          'Focused on independent deployability, fault isolation, and unblocking 3 product squads stepping on each other’s toes.',
        initialStanceScore: 60,
        initialThesis: 'Split high-churn domains into 3-4 services now to restore deployment velocity.',
      },
      {
        id: 'agent-3',
        name: 'Liam Brooks',
        role: 'CFO & Ops Pragmatist',
        avatar: '📊',
        color: '#D97706',
        persona:
          'Evaluates engineering ROI, cloud infra spend, on-call burnout, and opportunity cost vs shipping customer features.',
        initialStanceScore: -20,
        initialThesis: 'Only split what hurts revenue or reliability; avoid a 6-month infra rewrite.',
      },
    ],
  },
  {
    id: 'open-source-ai-strategy',
    label: '企业内部 AI 助手：自建开源模型还是直接采购闭源 API？',
    badge: '技术战略 · 中文',
    title: '企业 AI 架构：开源自建 vs 闭源 API',
    scenario: {
      topic: '一家 500 人规模的金融科技公司，建设内部知识库与研发 Copilot，应该优先选择私有化部署开源大模型（如 Qwen/DeepSeek），还是直接接入头部闭源商业 API？',
      goal: '在合规、成本、效果与迭代速度之间达成可落地的技术选型共识或明确分歧边界。',
      background:
        '公司有 2 名专职算法/MLOps 工程师，预算有限（年预算约 60 万人民币），部分业务涉及脱敏后的客户合同与内部风控规则。',
      referenceUrls: [],
      maxTurns: 10,
      language: 'zh',
      consensusThreshold: 25,
    },
    agents: [
      {
        id: 'agent-1',
        name: '林远',
        role: '信息安全与合规总监',
        avatar: '🛡️',
        color: '#DC2626',
        persona: '高度关注数据出境、隐私泄露与金融监管审计，倾向本地私有化可控部署，但愿意在严格脱敏前提下讨论混合方案。',
        initialStanceScore: 70,
        initialThesis: '核心业务必须坚持开源模型私有化部署，数据绝对不能出内网。',
      },
      {
        id: 'agent-2',
        name: '苏敏',
        role: '效能与产品负责人',
        avatar: '🚀',
        color: '#07C160',
        persona: '实用主义者，看重上线速度、复杂推理准确率与员工真实留存率，担心 2 人团队运维 GPU 集群拖垮进度。',
        initialStanceScore: -60,
        initialThesis: '优先采购企业版闭源 API 快速验证 ROI，2 人团队扛不住自建运维。',
      },
      {
        id: 'agent-3',
        name: '陈默',
        role: 'MLOps 架构师',
        avatar: '⚙️',
        color: '#2563EB',
        persona: '熟悉 vLLM、量化推理成本与模型评测基准，善于用真实 token 账单与延迟数据拆解方案。',
        initialStanceScore: 10,
        initialThesis: '可以按敏感等级分层路由：普通研发用 API，涉密文档走轻量开源模型。',
      },
    ],
  },
  {
    id: 'four-day-workweek',
    label: 'Should tech companies adopt a 4-day workweek permanently?',
    badge: 'Policy & Ops · EN',
    title: '4-Day Workweek Policy Debate',
    scenario: {
      topic: 'Should mid-sized software companies adopt a permanent 4-day (32-hour) workweek at 100% pay?',
      goal: 'Assess productivity evidence, customer support coverage, and competitive impact to form a clear recommendation.',
      background:
        'Recent global trials (UK, Iceland) reported maintained output and lower burnout, while critics worry about client responsiveness and startup pace.',
      referenceUrls: [],
      maxTurns: 10,
      language: 'en',
      consensusThreshold: 25,
    },
    agents: [
      {
        id: 'agent-1',
        name: 'Elena Rostova',
        role: 'People & Culture VP',
        avatar: '🌱',
        color: '#07C160',
        persona: 'Data-driven HR leader citing retention, deep-work focus, and reduced burnout.',
        initialStanceScore: 75,
        initialThesis: '32-hour weeks cut meetings and boost retention without losing output.',
      },
      {
        id: 'agent-2',
        name: 'Marcus Vance',
        role: 'VP of Customer & Sales',
        avatar: '💼',
        color: '#DC2626',
        persona: 'Worried about 5-day enterprise SLA expectations, deal velocity, and staggered scheduling complexity.',
        initialStanceScore: -55,
        initialThesis: 'Enterprise clients expect 5-day responsiveness; permanent 4-day risks losing deals.',
      },
      {
        id: 'agent-3',
        name: 'Dr. Kenji Sato',
        role: 'Organizational Economist',
        avatar: '🔬',
        color: '#7C3AED',
        persona: 'Examines empirical trial data, selection bias in studies, and conditions where 4-day weeks succeed or fail.',
        initialStanceScore: 5,
        initialThesis: 'Evidence is promising for async teams, but fails without strict meeting cuts and coverage rotation.',
      },
    ],
  },
];
