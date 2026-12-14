/**
 * 极简 i18n：字典以 UI 里的英文源文案为 key，中文表给出译文；
 * 缺项直接回退到 key（即英文），所以新增文案不需要先登记。
 * 只负责界面文案，辩论内容与服务端生成的提示保持原样。
 */

export type Locale = 'en' | 'zh';

export const LOCALE_STORAGE_KEY = 'agent-debate-locale';

export const LOCALE_OPTIONS: { value: Locale; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文' },
];

const ZH: Record<string, string> = {
  // 通用
  'Access token': '访问令牌',
  'Access token required': '需要访问令牌',
  'Access token required.': '需要访问令牌。',
  'Enter the access token to continue.': '请输入访问令牌后继续。',
  'That access token was rejected.': '该访问令牌无效。',
  'This instance requires the AGENT_DEBATE_ACCESS_TOKEN value before it can serve any debate data.':
    '当前实例需要提供 AGENT_DEBATE_ACCESS_TOKEN 才能返回辩论数据。',
  'This instance sets AGENT_DEBATE_ACCESS_TOKEN. Enter the token to continue.':
    '当前实例启用了 AGENT_DEBATE_ACCESS_TOKEN，请输入令牌后继续。',
  Continue: '继续',
  'Forget the saved token': '清除已保存的令牌',
  'Checking…': '验证中…',
  Unlock: '解锁',
  'Loading…': '加载中…',
  'Loading sessions...': '正在加载会话……',
  Dismiss: '忽略',
  Cancel: '取消',
  Settings: '设置',

  // 工作区
  'Lightweight Multi-Agent Chat': '轻量级多 Agent 讨论',
  'Model settings': '模型设置',
  'Collapse sidebar': '收起侧边栏',
  'Expand sidebar': '展开侧边栏',
  'New Debate Scenario': '新建辩论场景',
  'A model is configured': '已配置模型',
  'No model configured': '尚未配置模型',
  'Search: {backend} · Storage: local JSON': '检索：{backend} · 存储：本地 JSON',
  'Aux model: {provider} · {model}': '辅助模型：{provider} · {model}',
  'Saved Discussions ({count})': '已保存的讨论（{count}）',
  'Continue discussion': '追加讨论',
  'Focus for the next turns': '下一轮的讨论焦点',
  'Tell the panel what to dig into, or leave it empty to just let them continue.':
    '告诉 panel 接下来要深挖什么，留空则直接继续讨论。',
  'Adjust the topic, the goal or add a focus before the discussion continues.':
    '在讨论继续之前，可以调整议题、目标或补充讨论焦点。',
  'The participant asked the group to focus on: {focus}':
    '参与者希望本轮重点讨论：{focus}',
  Consensus: '已达成共识',
  Conflict: '存在分歧',
  'No debates yet.': '还没有任何辩论。',
  '{count} agents': '{count} 位 Agent',
  'Delete debate': '删除辩论',
  'Group Chat': '群聊',
  Dashboard: '看板',
  'Welcome to AgentDebate': '欢迎使用 AgentDebate',
  'Spin up a lightweight WeChat-style group discussion where AI personas debate, research live web sources, shift their stances dynamically, and synthesize a clear consensus or conflict map.':
    '快速开启一场微信群聊式的轻量讨论：多个 AI 人设互相辩论、实时联网检索、动态调整立场，并最终形成清晰的共识或分歧图谱。',
  'Custom Debate Setup': '自定义辩论设置',
  'Try: Monolith vs Microservices': '试用：单体架构 vs 微服务',
  'Connecting to debate engine...': '正在连接辩论引擎……',
  '{name} is evaluating arguments...': '{name} 正在评估论据……',
  '{name} is researching: {query}': '{name} 正在检索：{query}',
  'Synthesizing final consensus & conflict report...': '正在生成最终的共识与分歧报告……',
  'Failed to start debate ({status})': '启动辩论失败（{status}）',
  'Failed to create starter debate': '创建示例辩论失败',
  'Failed to conclude debate': '生成结论失败',
  'Failed to send message': '发送消息失败',
  'Could not delete debate': '删除辩论失败',
  'Stream interrupted': '连接中断',

  // 会话状态
  draft: '草稿',
  running: '进行中',
  paused: '已暂停',
  completed: '已完成',

  // 群聊面板
  Live: '进行中',
  Completed: '已结束',
  Paused: '已暂停',
  Ready: '待开始',
  'Turn {current}/{max}': '第 {current}/{max} 轮',
  'Toggle Scenario Brief': '展开/收起议题简介',
  Brief: '简介',
  Agents: '成员',
  Setup: '配置',
  'View and edit the topic, goal and turn settings': '查看并修改议题、目标与轮数设置',
  'Discussion setup': '讨论配置',
  'Changes apply from the next turn.': '修改从下一轮发言开始生效。',
  'Failed to update the discussion setup': '更新讨论配置失败',
  'View and edit the agents of this discussion': '查看并修改本次讨论的 Agent 配置',
  'Changes apply from the next turn. The stance score and the agent list are fixed. Renaming an agent changes how @mentions are matched.':
    '修改从下一轮发言开始生效；立场分值与成员数量不可更改。给 Agent 改名会改变 @提及 的匹配方式。',
  'Save changes': '保存修改',
  'Failed to update agents': '更新 Agent 配置失败',
  Avatar: '头像',
  Pause: '暂停',
  'Start Debate': '开始辩论',
  Resume: '恢复',
  'Stop and synthesize final consensus or conflict summary': '停止辩论并生成共识/分歧总结',
  Conclude: '结束并总结',
  'Topic: ': '议题：',
  'Goal: ': '目标：',
  'Background: ': '背景：',
  'You (Participant)': '你（参与者）',
  'Cited data': '引用资料',
  'typing…': '正在输入…',
  'Mention:': '提及：',
  'Interject in the group chat (use @Name to direct the next speaker)...':
    '在群聊中插话（用 @名字 指定下一位发言者）……',
  Send: '发送',

  // 看板
  'Live Views': '实时观点',
  Research: '检索',
  Outcome: '结论',
  'Stance Spread': '立场分歧度',
  '{count} pts': '{count} 分',
  '(consensus target ≤ {threshold})': '（共识目标 ≤ {threshold}）',
  Converged: '已收敛',
  Divergent: '存在分歧',
  'Agent Positions': 'Agent 立场',
  'Opinion Shift Timeline': '观点变化时间线',
  '-100 Oppose · 0 Neutral · +100 Support': '-100 反对 · 0 中立 · +100 支持',
  'Agent opinion shift timeline chart': 'Agent 观点变化时间线图',
  'Turn {turn}': '第 {turn} 轮',
  'Score {score}': '分值 {score}',
  'Turn {turn} · {tool}': '第 {turn} 轮 · {tool}',
  'URL Reader': '网页读取',
  'Web Search': '联网搜索',
  'No results returned.': '没有返回结果。',
  'No external research triggered yet. Agents automatically run web searches or read URLs when they need external facts during the debate.':
    '尚未触发外部检索。辩论中需要外部事实时，Agent 会自动联网搜索或读取链接。',
  'Outcome Not Generated Yet': '尚未生成结论',
  'Run the debate to completion or click below to synthesize a consensus or conflict summary now.':
    '让辩论跑完，或点击下方按钮立即生成共识/分歧总结。',
  'Generate Outcome Now': '立即生成结论',
  Copied: '已复制',
  'Copy MD': '复制 MD',
  'Export .md': '导出 .md',
  'Unified Consensus Reached': '已达成统一共识',
  'No Full Consensus · Structured Conflict Summary': '未完全达成共识 · 结构化分歧总结',
  'Shared Agreements': '共同认可',
  'Core Conflicts & Arguments': '核心分歧与论据',
  'Evidence: {text}': '依据：{text}',
  'Cited Evidence': '引用证据',
  'Recommended Next Steps': '建议的后续行动',

  // 新建辩论弹窗
  'Configure Debate Scenario': '配置辩论场景',
  'Pick a template or define your topic, background, and agent personas':
    '选择一个模板，或自定义议题、背景与 Agent 人设',
  'Starter Templates': '预设模板',
  'Session Title': '会话标题',
  'e.g., Monolith vs Microservices': '例如：单体架构 vs 微服务',
  'Max Turns': '最大轮数',
  'Spread Goal': '分歧目标',
  Language: '辩论语言',
  Auto: '自动',
  English: '英语',
  中文: '中文',
  'Debate Topic / Core Proposition': '辩论议题 / 核心命题',
  'What specific question or decision should the group debate?': '这个小组要辩论的具体问题或决策是什么？',
  'Discussion Goal': '讨论目标',
  'What outcome should the group aim for?': '希望小组达成什么样的结果？',
  'Background Context (Optional)': '背景信息（可选）',
  'Constraints, metrics, team size, budget...': '约束条件、指标、团队规模、预算……',
  'Reference URLs (Optional, one per line — auto-fetched when debate starts)':
    '参考链接（可选，每行一个 —— 辩论开始时自动抓取）',
  'Participants ({count}/6)': '参与成员（{count}/6）',
  'AI Suggest Agents': 'AI 推荐 Agent',
  'Add Agent': '新增 Agent',
  'Avatar Emoji': '头像表情',
  Name: '名称',
  'Role / Title': '角色 / 头衔',
  Stance: '立场',
  'Agent Color': 'Agent 颜色',
  'Remove agent': '移除 Agent',
  'Persona, biases, and debating style...': '人设、偏好与辩论风格……',
  'Initial 1-sentence thesis...': '初始观点（一句话）……',
  'Per-Agent Model Override': '单独指定模型',
  'Default (global setting)': '默认（全局设置）',
  ' (no key)': '（无密钥）',
  'Model override (blank = profile default)': '模型覆盖（留空 = 使用档案默认模型）',
  'No model profile is configured yet.': '还没有配置任何模型档案。',
  'Add an API key in Settings': '在设置中添加 API 密钥',
  ', or keep using the environment variables.': '，或继续使用环境变量。',
  'Create Group Chat': '创建群聊',
  'Enter a topic first so AI can suggest relevant agents.': '请先填写议题，AI 才能推荐合适的 Agent。',
  'Failed to suggest agents': '推荐 Agent 失败',
  'Failed to create debate': '创建辩论失败',

  // 设置页
  'Model Settings': '模型设置',
  'Keys are stored in the local file': '密钥保存在本地文件',
  '(plain text) and are never written into a debate record or an export.':
    '（明文）中，不会写入任何辩论记录或导出文件。',
  'Back to workspace': '返回工作区',
  'Model profiles': '模型档案',
  'Add profile': '新增档案',
  'A profile is one endpoint + one key + a default model. Each agent picks a profile when a debate is created.':
    '一个档案 = 一个接口地址 + 一个密钥 + 一个默认模型。创建辩论时，每个 Agent 单独选择要使用的档案。',
  'No profile yet. Add one to configure your first key, or keep using the environment variables from .env.local.':
    '还没有任何档案。新增一个来配置第一个密钥，或继续使用 .env.local 中的环境变量。',
  'Profile name, e.g. OpenAI / DeepSeek / local Ollama': '档案名称，例如 OpenAI / DeepSeek / 本地 Ollama',
  'Context length in tokens, e.g. 128000 (blank = no limit)':
    '上下文长度（token），例如 128000（留空 = 不限制）',
  'Max output in tokens, e.g. 4096 (blank = default)':
    '最大输出（token），例如 4096（留空 = 使用默认值）',
  'Delete profile': '删除档案',
  'Default model': '默认模型',
  'Default model, e.g. gpt-4o-mini': '默认模型，例如 gpt-4o-mini',
  'Base URL (blank = official endpoint; local: http://localhost:11434/v1)':
    '接口地址（留空 = 官方地址；本地：http://localhost:11434/v1）',
  'Saved {key} — leave blank to keep it': '已保存 {key} —— 留空则保持不变',
  'API key': 'API 密钥',
  'Test connection': '测试连接',
  'List models': '获取模型列表',
  'Clear the saved key': '清除已保存的密钥',
  'The endpoint offers {count} models.': '该接口共有 {count} 个模型。',
  'Used by every agent that does not pick a profile of its own.':
    '未单独选择档案的 Agent 都使用它。',
  'From the environment (.env.local)': '使用环境变量（.env.local）',
  'Auxiliary model': '辅助模型',
  'Moderator routing and research planning; a cheaper model is enough.':
    '用于主持人调度与检索规划，用便宜的模型即可。',
  'Same as the default model': '与默认模型相同',
  'Optional: override the auxiliary model name': '可选：覆盖辅助模型名称',
  'Web research': '联网检索',
  'Without a key, research falls back to DuckDuckGo/Wikipedia scraping, which is less reliable.':
    '未配置密钥时，检索会退回 DuckDuckGo/Wikipedia 抓取，稳定性较差。',
  'Clear the saved search key': '清除已保存的检索密钥',
  'Save settings': '保存设置',
  'Settings saved.': '设置已保存。',
  'Failed to load settings': '加载设置失败',
  'Failed to save settings': '保存设置失败',
  'OpenAI-compatible (OpenAI / DeepSeek / Ollama …)': 'OpenAI 兼容（OpenAI / DeepSeek / Ollama …）',
  'Google Gemini': 'Google Gemini',
  'Anthropic Claude': 'Anthropic Claude',
  'Auto (from environment)': '自动（取自环境变量）',
  Tavily: 'Tavily',
  Serper: 'Serper',
  'DuckDuckGo (no key)': 'DuckDuckGo（无需密钥）',
  'Interface language': '界面语言',
  'Applies immediately and is remembered by this browser only.':
    '切换后立即生效，仅保存在当前浏览器。',

  // 错误页
  'The workspace failed to render': '工作区渲染失败',
  'An unexpected rendering error occurred.': '发生了未预期的渲染错误。',
  'Try again': '重试',

  // 服务端：模型与检索配置提示（/api/health、/api/settings）
  'The auxiliary model profile "{id}" no longer exists, so auxiliary calls use the default model.':
    '辅助模型档案“{id}”已不存在，辅助调用改用默认模型。',
  'The auxiliary profile "{name}" has no usable API key, so moderator routing and research planning fail until one is configured.':
    '辅助档案“{name}”没有可用的 API 密钥，配置之前主持人调度与检索规划都会失败。',
  'LLM_AUX_PROVIDER="{value}" is not supported (openai | gemini | anthropic); the aux model falls back to the default provider.':
    'LLM_AUX_PROVIDER="{value}" 不受支持（openai | gemini | anthropic），辅助模型回退到默认服务商。',
  'LLM_AUX_MODEL="{model}" is set without LLM_AUX_PROVIDER, so it will be sent to the default provider ({provider}). Set LLM_AUX_PROVIDER if the aux model is hosted on a different provider.':
    '设置了 LLM_AUX_MODEL="{model}" 但没有 LLM_AUX_PROVIDER，它会被发送给默认服务商（{provider}）。如果辅助模型托管在别的服务商，请设置 LLM_AUX_PROVIDER。',
  'LLM_AUX_BASE_URL="{url}" is not a local endpoint, so OPENAI_API_KEY is never sent to it. Use a local Ollama/vLLM server, or configure a remote provider through OPENAI_BASE_URL instead.':
    'LLM_AUX_BASE_URL="{url}" 不是本地地址，OPENAI_API_KEY 不会发送给它。请使用本地 Ollama/vLLM 服务，或通过 OPENAI_BASE_URL 配置远程服务商。',
  'LLM_AUX_BASE_URL="{url}" is not a valid http(s) URL and is ignored.':
    'LLM_AUX_BASE_URL="{url}" 不是合法的 http(s) 地址，已忽略。',
  'No search API key is configured: web research falls back to zero-key DuckDuckGo/Wikipedia scraping, which is less reliable. Add a Tavily or Serper key in Settings, or set TAVILY_API_KEY / SERPER_API_KEY.':
    '未配置检索 API 密钥：联网检索会退回免密钥的 DuckDuckGo/Wikipedia 抓取，稳定性较差。可在设置中添加 Tavily 或 Serper 密钥，或设置 TAVILY_API_KEY / SERPER_API_KEY。',
  'A {backend} search backend is selected but no API key is configured, so research falls back to DuckDuckGo.':
    '已选择 {backend} 检索后端但没有配置 API 密钥，检索会退回 DuckDuckGo。',
  'No model is configured.': '尚未配置模型。',
  'Add a model profile in Settings': '请在设置中添加模型档案',
  'The default model profile "{id}" no longer exists, so calls fall back to the environment configuration.':
    '默认模型档案“{id}”已不存在，调用会回退到环境变量配置。',

  // 服务端：模型调用错误
  'No API key is available for this endpoint. Add a model profile with a key in Settings, or point the endpoint at a local Ollama/vLLM server. A custom per-agent or aux base URL only works for local endpoints, because the server never forwards your key to a third-party host.':
    '该接口没有可用的 API 密钥。请在设置中添加模型档案并填写密钥，或把接口地址指向本地 Ollama/vLLM 服务。自定义的 Agent 或辅助接口地址仅支持本地端点，服务器不会把你的密钥转发给第三方主机。',
  'OpenAI-compatible API error ({status}): {detail}': 'OpenAI 兼容接口报错（{status}）：{detail}',
  'The endpoint rejected the API key (401): {detail}. Check the key of the model profile used by this call in Settings.':
    '接口拒绝了 API 密钥（401）：{detail}。请在设置中检查本次调用所用模型档案的密钥。',
  'GEMINI_API_KEY is not configured in .env.local.': '未在 .env.local 中配置 GEMINI_API_KEY。',
  'Gemini API error ({status}): {detail}': 'Gemini 接口报错（{status}）：{detail}',
  'ANTHROPIC_API_KEY is not configured in .env.local.': '未在 .env.local 中配置 ANTHROPIC_API_KEY。',
  'Anthropic API error ({status}): {detail}': 'Anthropic 接口报错（{status}）：{detail}',
  'Endpoint error ({status}): {detail}': '接口报错（{status}）：{detail}',
  'LLM request timed out after {ms}ms': '模型请求超时（{ms} 毫秒）',
  'The model "{model}" used its whole output budget ({tokens} tokens) without producing a reply. Raise "Max output" for this profile in Settings, or pick a model that does not spend its budget on reasoning.':
    '模型“{model}”用完了全部输出预算（{tokens} token）却没有产出任何回复。请在设置中调大该档案的“最大输出”，或换用不会把预算花在推理上的模型。',
  'The model "{model}" did not answer within its output budget ({tokens} tokens), and the retry with a bigger budget failed as well: {error}. Raise "Max output" for this profile in Settings, or pick a model that does not spend its budget on reasoning.':
    '模型“{model}”在输出预算（{tokens} token）内没有给出回复，加大预算重试也失败了：{error}。请在设置中调大该档案的“最大输出”，或换用不会把预算花在推理上的模型。',

  // 服务端：设置页测试连接
  'Invalid request': '请求无效',
  'Invalid settings': '设置无效',
  'A model is required to test the connection.': '测试连接需要先填写模型名称。',
  'Connected. {model} replied: {reply}': '连接成功。{model} 回复：{reply}',
  'Profile name is required': '档案名称不能为空',
  'Default model is required': '默认模型不能为空',
  'Profile id may only contain letters, digits, "-" and "_"': '档案 id 只能包含字母、数字、"-" 和 "_"',
  'Base URL must start with http:// or https://': '接口地址必须以 http:// 或 https:// 开头',
  'Duplicate profile id "{id}".': '档案 id“{id}”重复。',
  'Profile "{name}": a base URL only applies to OpenAI-compatible profiles.':
    '档案“{name}”：接口地址仅适用于 OpenAI 兼容档案。',
  '{field} refers to an unknown profile "{id}".': '{field} 指向了不存在的档案“{id}”。',
  'Context length': '上下文长度',
  'Max output': '最大输出',
  '{label} must be a whole number of tokens': '{label} 必须是整数 token',
  '{label} must be at least {min}': '{label} 不能小于 {min}',
  '{label} must be at most {max}': '{label} 不能大于 {max}',
  'Profile "{name}": max output must be smaller than the context length.':
    '档案“{name}”：最大输出必须小于上下文长度。',

  // 服务端：接口错误
  'Debate session not found': '找不到该辩论会话',
  'Pause debate before deleting': '删除前请先暂停辩论',
  'Invalid payload': '请求内容无效',
  'Invalid message': '消息无效',
  'Stream failed': '流式连接失败',
  'The debate has no agent or participant messages to synthesize yet.':
    '辩论中还没有 Agent 或参与者的消息，无法生成结论。',
  'Failed to generate outcome': '生成结论失败',
  'Model profile "{id}" does not exist. Pick one in Settings.':
    '模型档案“{id}”不存在，请在设置中重新选择。',
  'Agent id may only contain letters, digits, "-" and "_"': 'Agent id 只能包含字母、数字、"-" 和 "_"',
  'Agent color must be a hex value such as #07C160': 'Agent 颜色必须是十六进制值，例如 #07C160',
  'Model base URL must start with http:// or https://': '模型接口地址必须以 http:// 或 https:// 开头',
  'Reference URLs must start with http:// or https://': '参考链接必须以 http:// 或 https:// 开头',
  'Duplicate agent id "{id}"': 'Agent id“{id}”重复',
  'Duplicate agent name "{name}"': 'Agent 名称“{name}”重复',
  'Agents can be edited but not added or removed. Unknown agent: "{id}".':
    '只能修改 Agent，不能新增或删除。未知的 Agent：“{id}”。',

  // 服务端：辩论引擎
  'Discussion created: "{title}" · {count} participants': '讨论已创建：“{title}” · {count} 位参与者',
  'Debate is already running': '辩论已在运行中',
  'Debate session was deleted': '辩论会话已被删除',
  'Debate session was deleted.': '辩论会话已被删除。',
  'Debate loop failed': '辩论流程执行失败',

  'The discussion is closed after {turns} turns. {headline} — the full consensus and conflict map is in the Outcome panel.':
    '讨论在第 {turns} 轮后结束。{headline} —— 完整的共识与分歧图谱见「结论」面板。',
  'The moderator already ended the discussion. Refreshing the final outcome...':
    '主持人已结束讨论，正在刷新最终结论……',
  'Reached max turns ({max}). Generating final outcome...': '已达到最大轮数（{max}），正在生成最终结论……',
  'Moderator is selecting next speaker...': '主持人正在选择下一位发言者……',
  'AI moderator unavailable ({failures}). Falling back to automatic turn rotation.':
    'AI 主持人不可用（{failures}），已回退为自动轮流发言。',
  'Moderator determined discussion has reached a conclusion.': '主持人判断讨论已得出结论。',
  'Research planning unavailable ({failures}). Continuing without web search this turn.':
    '检索规划不可用（{failures}），本轮不进行联网检索。',
  'Web search fell back to {backend} after {failures}.': '联网搜索在 {failures} 之后回退到 {backend}。',
  'External research failed for "{query}" — {error}': '“{query}”的外部检索失败 —— {error}',
  '{name} read {url} ({count} source)': '{name} 读取了 {url}（{count} 条来源）',
  '{name} searched "{query}" ({count} results)': '{name} 搜索了“{query}”（{count} 条结果）',
  '{name} returned an empty reply; the turn was recorded without a message.':
    '{name} 返回了空回复；本轮已记录但没有消息。',
  '{name} could not reply this turn — {error}': '{name} 本轮发言失败 —— {error}',
  '{name} stayed silent this turn (the model returned an empty reply).':
    '{name} 本轮保持沉默（模型返回了空回复）。',
  '{name} shifted stance {from} → {to} ({delta}): {reason}':
    '{name} 的立场从 {from} 变为 {to}（{delta}）：{reason}',
  '_(reply interrupted before it finished)_': '_（回复在完成前被中断）_',
  '{label} call failed — {message}': '{label} 调用失败 —— {message}',
  'aux model': '辅助模型',
  'default model': '默认模型',
  'agent model': 'Agent 模型',
  'unknown error': '未知错误',
  'Transcript summary (model synthesis unavailable)': '聊天记录摘要（模型无法生成结论）',
  'The synthesis model could not return a structured report for this debate, so this summary was derived directly from the transcript.\n\n{agents}':
    '模型未能为本次辩论返回结构化报告，以下摘要直接来自聊天记录。\n\n{agents}',
  'Review the group chat transcript for the full arguments and citations.':
    '查看群聊记录以了解完整的论据与引用。',
  '{agent} consulted "{query}"': '{agent} 查阅了“{query}”',

  // 服务端：检索
  'No snippet available.': '暂无摘要。',
  Result: '结果',
  '{backend} (selected in Settings but no API key is configured)':
    '{backend}（已在设置中选中但未配置 API 密钥）',
  'Tavily ({error})': 'Tavily（{error}）',
  'Serper ({error})': 'Serper（{error}）',
  'DuckDuckGo (no parseable results)': 'DuckDuckGo（没有可解析的结果）',
  'DuckDuckGo (HTTP {status})': 'DuckDuckGo（HTTP {status}）',
  'Wikipedia ({error})': 'Wikipedia（{error}）',
  'Tavily error ({status})': 'Tavily 报错（{status}）',
  'Serper error ({status})': 'Serper 报错（{status}）',
  'Unsupported URL protocol: {protocol}': '不支持的 URL 协议：{protocol}',
  'Blocked private/local hostname: {hostname}': '已拦截内网/本地主机名：{hostname}',
  'Blocked private/local address: {hostname}': '已拦截内网/本地地址：{hostname}',
  'Could not resolve host: {hostname}': '无法解析主机：{hostname}',
  'Blocked private address for host {hostname}: {address}': '主机 {hostname} 解析到被拦截的内网地址：{address}',
  'Response body exceeds the {bytes} byte decompression limit': '响应体超过 {bytes} 字节的解压上限',
  'Response body exceeds the {bytes} byte limit': '响应体超过 {bytes} 字节上限',
  'Too many redirects while fetching {url}': '抓取 {url} 时重定向次数过多',
  'HTTP {status} fetching {url}': '抓取 {url} 时返回 HTTP {status}',
  'No readable text extracted from page.': '未能从页面提取到可读文本。',
  'Failed to fetch reference URL: {message}': '参考链接抓取失败：{message}',

  // 服务端：本地材料
  'Invalid upload': '上传内容无效',
  'No file was uploaded.': '没有上传任何文件。',
  'Too many materials (limit {limit}).': '材料过多（上限 {limit} 个）。',
  'Unsupported file type: {name}': '不支持的文件类型：{name}',
  'The file is too large (max {max} KB): {name}': '文件过大（上限 {max} KB）：{name}',
  'The file has no readable text: {name}': '文件没有可读内容：{name}',
  'Uploaded material (the source documents of this discussion):':
    '上传的材料（本次讨论的原始资料）：',

  // 界面：本地材料
  'Local material': '本地材料',
  'Local material (Optional, uploaded from this computer)':
    '本地材料（可选，从本机上传文件）',
  'The agents read these documents as part of the discussion material.':
    'Agent 会把这些文档作为讨论材料来阅读。',
  '{count} file(s) selected': '已选择 {count} 个文件',
  'Add material': '添加材料',
  'Remove material': '移除材料',
  'No material uploaded yet.': '还没有上传材料。',
};

/**
 * 翻译并填充 `{name}` 占位符；译文缺失时回退到 key 本身。
 */
export function translate(
  locale: Locale,
  key: string,
  vars?: Record<string, string | number>
): string {
  const template = locale === 'zh' ? ZH[key] ?? key : key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  );
}

export function getStoredLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    return window.localStorage.getItem(LOCALE_STORAGE_KEY) === 'zh' ? 'zh' : 'en';
  } catch {
    return 'en';
  }
}

/**
 * 服务端提示按请求语言生成：客户端每次请求都带上这个头，
 * 缺省或非法值一律按英文处理。
 */
export const LOCALE_HEADER = 'x-agent-debate-locale';

export function getRequestLocale(req: Request): Locale {
  return req.headers.get(LOCALE_HEADER) === 'zh' ? 'zh' : 'en';
}

export function setStoredLocale(locale: Locale): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // 隐私模式下可能无法写入，本次会话内仍然生效。
  }
}
