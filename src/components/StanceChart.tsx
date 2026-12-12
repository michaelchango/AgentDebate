'use client';

import React, { useMemo, useState } from 'react';
import type { AgentConfig, StancePoint } from '@/lib/types';
import { useI18n } from './I18nProvider';

interface StanceChartProps {
  agents: AgentConfig[];
  stanceHistory: StancePoint[];
  maxTurns: number;
}

export function StanceChart({ agents, stanceHistory, maxTurns }: StanceChartProps) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState<{
    agent: AgentConfig;
    point: StancePoint;
  } | null>(null);

  const width = 460;
  const height = 210;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const observedMaxTurn = useMemo(() => {
    const maxInHistory = stanceHistory.reduce((acc, p) => Math.max(acc, p.turn), 0);
    return Math.max(4, maxInHistory, Math.min(maxTurns, maxInHistory + 2));
  }, [stanceHistory, maxTurns]);

  const toX = (turn: number) => padLeft + (turn / observedMaxTurn) * plotW;
  const toY = (score: number) => padTop + ((100 - score) / 200) * plotH;

  const seriesByAgent = useMemo(() => {
    return agents.map((agent) => {
      const pts = stanceHistory
        .filter((p) => p.agentId === agent.id)
        .sort((a, b) => a.turn - b.turn);

      const finalPts: StancePoint[] =
        pts.length > 0
          ? pts
          : [
              {
                turn: 0,
                agentId: agent.id,
                score: agent.initialStanceScore,
                delta: 0,
                thesis: agent.initialThesis,
                shiftReason: 'Initial stance',
                timestamp: '',
              },
            ];

      return { agent, points: finalPts };
    });
  }, [agents, stanceHistory]);

  const yTicks = [100, 50, 0, -50, -100];
  const xTicks = useMemo(() => {
    const step = observedMaxTurn <= 8 ? 1 : Math.ceil(observedMaxTurn / 6);
    const ticks: number[] = [];
    for (let t = 0; t <= observedMaxTurn; t += step) ticks.push(t);
    if (ticks[ticks.length - 1] !== observedMaxTurn) ticks.push(observedMaxTurn);
    return ticks;
  }, [observedMaxTurn]);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-xs">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
          {t('Opinion Shift Timeline')}
        </span>
        <span className="text-[11px] text-slate-400">
          {t('-100 Oppose · 0 Neutral · +100 Support')}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full overflow-visible select-none"
        role="img"
        aria-label={t('Agent opinion shift timeline chart')}
      >
        {/* Horizontal gridlines */}
        {yTicks.map((tick) => {
          const y = toY(tick);
          const isZero = tick === 0;
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke={isZero ? '#94a3b8' : '#e2e8f0'}
                strokeWidth={isZero ? 1.2 : 1}
                strokeDasharray={isZero ? '4 3' : undefined}
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 text-[10px]"
              >
                {tick > 0 ? `+${tick}` : tick}
              </text>
            </g>
          );
        })}

        {/* Vertical turn ticks */}
        {xTicks.map((t) => {
          const x = toX(t);
          return (
            <g key={t}>
              <line
                x1={x}
                x2={x}
                y1={padTop}
                y2={height - padBottom}
                stroke="#f1f5f9"
                strokeWidth={1}
              />
              <text
                x={x}
                y={height - 8}
                textAnchor="middle"
                className="fill-slate-400 text-[10px]"
              >
                T{t}
              </text>
            </g>
          );
        })}

        {/* Agent polylines & points */}
        {seriesByAgent.map(({ agent, points }) => {
          const pathData = points
            .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(p.turn).toFixed(1)} ${toY(p.score).toFixed(1)}`)
            .join(' ');

          return (
            <g key={agent.id}>
              {points.length > 1 && (
                <path
                  d={pathData}
                  fill="none"
                  stroke={agent.color}
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={0.9}
                />
              )}
              {points.map((pt) => {
                const isSelected =
                  hovered?.agent.id === agent.id && hovered?.point.turn === pt.turn;
                return (
                  <g key={`${agent.id}-${pt.turn}`}>
                    <circle
                      cx={toX(pt.turn)}
                      cy={toY(pt.score)}
                      r={isSelected ? 5.5 : 3.8}
                      fill={agent.color}
                      stroke="#ffffff"
                      strokeWidth={1.6}
                      className="cursor-pointer transition-all"
                      onMouseEnter={() => setHovered({ agent, point: pt })}
                      onMouseLeave={() => setHovered(null)}
                    />
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>

      {/* Legend */}
      <div className="mt-2 flex flex-wrap gap-2">
        {seriesByAgent.map(({ agent, points }) => {
          const latest = points[points.length - 1];
          return (
            <div
              key={agent.id}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-100 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-700"
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: agent.color }}
              />
              <span className="font-medium">{agent.name}</span>
              <span className="font-mono text-slate-500">
                {latest.score > 0 ? `+${latest.score}` : latest.score}
              </span>
            </div>
          );
        })}
      </div>

      {/* Hover detail */}
      {hovered && (
        <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700">
          <div className="flex items-center justify-between font-medium">
            <span>
              {hovered.agent.avatar} {hovered.agent.name} · {t('Turn {turn}', { turn: hovered.point.turn })}
            </span>
            <span className="font-mono">
              {t('Score {score}', {
                score: hovered.point.score > 0 ? `+${hovered.point.score}` : hovered.point.score,
              })}
              {hovered.point.delta !== 0 && (
                <span
                  className={
                    hovered.point.delta > 0 ? 'ml-1 text-emerald-600' : 'ml-1 text-rose-600'
                  }
                >
                  ({hovered.point.delta > 0 ? `+${hovered.point.delta}` : hovered.point.delta})
                </span>
              )}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-600">{hovered.point.thesis}</p>
        </div>
      )}
    </div>
  );
}
