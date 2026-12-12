import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isAuthorized, unauthorizedResponse } from '@/lib/auth';
import { getRequestLocale, translate } from '@/lib/i18n';
import { generateJson } from '@/lib/llm';
import { AGENT_COLORS } from '@/lib/templates';
import type { AgentConfig } from '@/lib/types';

const SuggestSchema = z.object({
  topic: z.string().min(3),
  goal: z.string().optional().default(''),
  background: z.string().optional().default(''),
  language: z.enum(['auto', 'en', 'zh']).optional().default('auto'),
});

export async function POST(req: Request) {
  if (!isAuthorized(req)) return unauthorizedResponse();
  const locale = getRequestLocale(req);
  try {
    const body = SuggestSchema.parse(await req.json());
    const hasCjk = /[\u4e00-\u9fff]/.test(body.topic + body.goal);
    const langHint =
      body.language === 'zh' || (body.language === 'auto' && hasCjk)
        ? 'Use Simplified Chinese (简体中文) for all agent names, roles, personas, and theses.'
        : 'Use natural English for all agent names, roles, personas, and theses.';

    const result = await generateJson<{
      title?: string;
      agents?: Array<{
        name: string;
        role: string;
        avatar: string;
        persona: string;
        initialStanceScore: number;
        initialThesis: string;
      }>;
    }>({
      locale,
      temperature: 0.7,
      maxTokens: 1200,
      messages: [
        {
          role: 'system',
          content: `You design balanced, realistic multi-agent debate panels. ${langHint}
Return ONLY valid JSON:
{
  "title": "short 3-8 word debate title",
  "agents": [
    {
      "name": "realistic person name",
      "role": "concise job/domain title",
      "avatar": "1 fitting emoji",
      "persona": "2 sentences describing expertise, priorities, and debating style",
      "initialStanceScore": <integer -85 to 85 representing initial stance toward the proposal>,
      "initialThesis": "1 concise sentence of their starting thesis"
    }
  ]
}
Create 3 or 4 agents with genuinely contrasting perspectives (e.g., advocate, skeptic, pragmatic domain specialist).`,
        },
        {
          role: 'user',
          content: `Topic: ${body.topic}\nGoal: ${body.goal || 'Reach an informed consensus or map the core trade-offs.'}\nBackground: ${body.background || 'None specified.'}`,
        },
      ],
    });

    const agents: AgentConfig[] = (result.agents || []).slice(0, 5).map((a, idx) => ({
      id: `agent-${crypto.randomUUID().slice(0, 6)}`,
      name: a.name || `Agent ${idx + 1}`,
      role: a.role || 'Analyst',
      avatar: a.avatar || '🤖',
      color: AGENT_COLORS[idx % AGENT_COLORS.length],
      persona: a.persona || 'Analytical debater.',
      initialStanceScore: Math.max(-100, Math.min(100, Math.round(Number(a.initialStanceScore) || 0))),
      initialThesis: a.initialThesis || 'Evaluating the evidence.',
    }));

    return NextResponse.json({
      title: result.title || body.topic.slice(0, 50),
      agents,
    });
  } catch (err) {
    return NextResponse.json(
      { error: (err as Error).message || translate(locale, 'Failed to suggest agents') },
      { status: 400 }
    );
  }
}
