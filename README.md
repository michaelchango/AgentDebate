# AgentDebate — Lightweight Multi-Agent Discussion Platform

A simple, lightweight multi-agent debate system built with **Next.js (TypeScript)**, **Tailwind CSS**, and **SSE streaming** — without heavy agent harnesses.

## Features

- **Scenario Setup**: Configure topics, goals, background context, reference URLs, max turns, and agent personas/stances. Includes starter templates (English & Chinese), 1-click **AI Suggest Agents**, and per-agent model profile selection.
- **Editable While Discussing**: The **Agents** and **Setup** editors stay usable during a debate — adjust a persona, the topic, the goal, the turn budget or the material, and the change applies from the next turn.
- **Local Material**: Upload documents from your computer (txt/md/csv/tsv/json/yaml/html/xml). Only their text is extracted and kept on your machine, in `data/uploads/`, and the agents read it as discussion material.
- **Focus & Steering**: Give the panel a focus ("compare the two rollout strategies on cost and risk") to dig into one point, or pull a drifting discussion back on course.
- **Continue Anytime**: A finished debate can be continued — the panel gets the same budget again and writes a fresh report. There is no ceiling on the total number of turns; 40 is simply the default.
- **Bilingual UI**: English and 中文, switchable in the settings page; the choice is remembered in this browser only.
- **WeChat-Style Group Chat**: Agents debate in a familiar group-chat UI with `@mention` routing, inline research & stance-shift pills, live token streaming, and human participant interjection/pause/resume anytime. Reloading the page or opening a second tab re-attaches to a debate that is still running; if every client disconnects, the debate pauses on its own after a 20-second grace period.
- **External Research**: Built-in zero-key DuckDuckGo/Wikipedia search and HTML URL reader, with optional Tavily or Serper API key upgrades.
- **Real-Time Dashboard**: Live multi-line Opinion Shift Chart (`-100` to `+100`), per-agent stance cards, convergence spread meter, and chronological research activity feed.
- **Outcome Generation & Persistence**: Synthesizes either a unified consensus or a structured conflict & argument summary with Markdown export, and the moderator closes the discussion with a closing statement. Sessions persist locally under `data/debates/`.
- **Visible Degradation**: If the AI moderator or the research planner cannot be reached, the debate keeps working on a documented fallback and says so in the UI instead of quietly skipping features.

### Discussion flow

1. **Start** — the panel debates until the turn budget (40 by default) is used up.
2. **Steer** — post a message in the chat, or open **Agents** / **Setup** to adjust
   the personas, the topic, the goal, the material or the turn budget; every
   change applies from the next turn.
3. **Conclude** — the moderator ends the discussion with a closing statement and
   a consensus/conflict report.
4. **Continue** — press **Continue discussion / 追加讨论** to give the panel another
   stretch of turns. Adjust the focus or the direction first; a fresh report is
   written at the end.

## Quick Start

1. Install dependencies:
   ```bash
   pnpm install
   ```

2. Configure environment variables:
   ```bash
   cp .env.example .env.local
   ```
   Set at least one provider key (`OPENAI_API_KEY`, `GEMINI_API_KEY`, or `ANTHROPIC_API_KEY`), or point `OPENAI_BASE_URL` to a local Ollama/vLLM server.

3. Run the development server:
   ```bash
   pnpm dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

## Configuration

### Model settings (web UI)

Open **/settings** (linked from the sidebar) to configure models without touching
`.env.local`:

- **Model profiles** — a profile is one endpoint + one key + a default model.
  Create as many as you need (OpenAI, DeepSeek, a local Ollama, …). Each profile
  has **Test connection** and **List models** buttons, so a typo is caught before
  a debate starts. A profile can also declare a **context length** and a **max
  output**; the transcript handed to the model is trimmed to fit that context
  window, so a small local model no longer overflows.
- **Default profile** — used by every agent that does not pick one.
- **Auxiliary profile** — the cheaper model for moderator routing and research
  planning.
- **Web research** — Tavily, Serper, or the zero-key fallback.

When a debate is created, each agent picks a profile under *Per-Agent Model
Override*. The debate record only stores the profile id, never the key.

Keys live in `data/settings.json` (plain text, git-ignored) and are never
written into a debate record or an export. The settings file takes precedence
over the environment variables below, which stay the fallback for deployments.

### Auxiliary model (moderator + research planning)

The moderator's speaker routing and the research planner can run on a cheaper
model than the debating agents:

```bash
LLM_AUX_PROVIDER=openai       # openai | gemini | anthropic
LLM_AUX_MODEL=gpt-4o-mini
LLM_AUX_BASE_URL=             # optional, OpenAI-compatible endpoints only
```

`LLM_AUX_PROVIDER` and `LLM_AUX_MODEL` belong together. A model name is always
sent to the provider that serves it, so setting only the model points it at the
default provider — which fails whenever the aux model lives elsewhere. The app
detects this and reports it in the sidebar.

If an auxiliary call still fails at runtime, the debate falls back to the default
provider, then to deterministic turn rotation (moderator) or no web search
(research planner), and shows an amber notice explaining what was degraded.

### Custom base URLs

A per-agent model override (Scenario setup) or `LLM_AUX_BASE_URL` may point at a
**local** OpenAI-compatible server such as Ollama or vLLM. The server never
forwards `OPENAI_API_KEY` to a host it was not configured for, so a remote URL
in those fields is rejected instead of leaking the key. For a remote
OpenAI-compatible provider, set `OPENAI_BASE_URL` instead — that is the endpoint
the key belongs to — or create a profile for it in **/settings**, which pairs a
remote endpoint with its own key.

### Access token

The API is unauthenticated by default so a single-user local run needs no setup.
Set a shared token to require one:

```bash
AGENT_DEBATE_ACCESS_TOKEN=some-long-random-value
```

Every API call then has to send `x-agent-debate-token: <token>`; the web UI
prompts for it once and keeps it in `localStorage`. Put the app behind a
reverse proxy as well if it is reachable beyond localhost — the token protects
the API, not the static page.

## Tests & Build

```bash
pnpm lint
pnpm test
pnpm build
```

`pnpm test` runs the unit suite plus an integration suite that drives the
orchestrator against a stub LLM server, covering speaker fallback, partial
reply recovery, turn accounting, the moderator's closing statement, continuing
a finished discussion and the uploaded material.

## Security Notes

- Sessions are stored under `data/debates/` as a small `<id>.meta.json` plus an append-only `<id>.log.jsonl` transcript, so a turn does not rewrite the whole file. Uploaded material lives in `data/uploads/` and is never written into a debate record or an export. Run it locally, or protect it with `AGENT_DEBATE_ACCESS_TOKEN` plus a reverse proxy.
- Outbound URL fetching rejects private/local hosts (including IPv6, numeric IPv4 encodings, 6to4/Teredo and redirect hops), resolves DNS once and pins the approved address into the socket so a host cannot rebind into the private network between the check and the connection, and caps both the raw and the decompressed response size. It is still a user-driven fetcher — only point it at URLs you trust.
- Model-generated reports are validated before they are stored, so a malformed synthesis response degrades to a plain summary instead of breaking the dashboard.
- No request-level authentication exists beyond the optional shared token; anyone who can reach the API can create, read and delete debates.
