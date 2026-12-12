import type { DebateSession } from './types';

export function sessionToMarkdown(session: DebateSession): string {
  const lines: string[] = [];
  lines.push(`# ${session.title}`);
  lines.push('');
  lines.push(`- **Topic:** ${session.scenario.topic}`);
  lines.push(`- **Goal:** ${session.scenario.goal}`);
  lines.push(`- **Status:** ${session.status} (${session.currentTurn}/${session.scenario.maxTurns} turns)`);
  lines.push(`- **Updated:** ${session.updatedAt}`);
  lines.push('');

  if (session.scenario.background) {
    lines.push('## Background');
    lines.push(session.scenario.background);
    lines.push('');
  }

  if (session.outcome) {
    const o = session.outcome;
    lines.push(`## Outcome: ${o.reachedConsensus ? 'Consensus Reached' : 'Structured Conflict Summary'}`);
    lines.push(`### ${o.headline}`);
    lines.push(o.summary);
    lines.push('');

    if (o.consensusStatement) {
      lines.push('### Unified Consensus');
      lines.push(o.consensusStatement);
      lines.push('');
    }

    if (o.agreements.length > 0) {
      lines.push('### Points of Agreement');
      for (const a of o.agreements) lines.push(`- ${a}`);
      lines.push('');
    }

    if (o.conflicts.length > 0) {
      lines.push('### Unresolved Conflicts & Arguments');
      for (const c of o.conflicts) {
        lines.push(`#### ${c.point}`);
        for (const p of c.positions) {
          lines.push(`- **${p.agentName}:** ${p.stance}${p.evidence ? ` _(Evidence: ${p.evidence})_` : ''}`);
        }
        lines.push('');
      }
    }

    if (o.keyEvidence.length > 0) {
      lines.push('### Key External Evidence Cited');
      for (const ev of o.keyEvidence) {
        lines.push(`- ${ev.claim} — [${ev.sourceTitle}](${ev.sourceUrl})`);
      }
      lines.push('');
    }

    if (o.nextSteps.length > 0) {
      lines.push('### Recommended Next Steps');
      for (const step of o.nextSteps) lines.push(`- [ ] ${step}`);
      lines.push('');
    }
  }

  lines.push('## Agent Stance Progression');
  for (const agent of session.agents) {
    const history = session.stanceHistory.filter((s) => s.agentId === agent.id);
    const latest = history[history.length - 1];
    lines.push(
      `- **${agent.name} (${agent.role}):** Initial \`${agent.initialStanceScore}\` → Final \`${
        latest ? latest.score : agent.initialStanceScore
      }\` — ${latest ? latest.thesis : agent.initialThesis}`
    );
  }
  lines.push('');

  lines.push('## Group Chat Transcript');
  for (const msg of session.messages) {
    if (msg.senderType === 'system') {
      lines.push(`> *[Turn ${msg.turn} · ${msg.senderName}]* ${msg.content}`);
    } else {
      const stance = msg.stanceSnapshot ? ` *(Stance: ${msg.stanceSnapshot.score})*` : '';
      lines.push(`**${msg.senderName}**${msg.senderRole ? ` (${msg.senderRole})` : ''}${stance}: ${msg.content}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
