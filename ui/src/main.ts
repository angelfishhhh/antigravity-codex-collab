import './styles.css';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { BRAND_SVG, icon } from './icons';
import {
  EventKind,
  StreamEvent,
  esc,
  formatCompactTokens,
  formatPlanLabel,
  formatResetTime,
  gitStatusClass,
  renderDiffHtml,
  renderEventFeed,
  renderSafeMarkdown,
  splitFilePath,
} from './renderers';

interface JobSummary {
  job_id: string;
  title: string;
  working_dir: string;
  status: string;
  elapsed_sec: number;
  session_id: string;
  base_commit: string;
  model: string;
  reasoning_effort: string;
  speed_tier: string;
  sandbox_mode: string;
  error: string;
}

interface ExecSettings {
  model: string;
  reasoning_effort: string;
  speed_tier: string;
  sandbox_mode: string;
  lock_overrides: boolean;
}

interface ModelCatalogItem {
  slug: string;
  display_name: string;
  description: string;
  priority: number;
  default_reasoning_level: string;
  supported_reasoning_levels: Array<{ effort: string; description: string }>;
  supports_fast: boolean;
  fast_description: string;
}

interface DashboardState {
  active_job: JobSummary | null;
  events: StreamEvent[];
  stderr_tail: string[];
  last_message: string;
  jobs: JobSummary[];
  working_dir: string;
  changed_files: Array<{ status: string; path: string; abs_path: string }>;
  collab_docs: Record<string, string>;
  settings: ExecSettings;
  codex_defaults: { model: string; reasoning_effort: string; speed_tier: string };
  model_catalog: ModelCatalogItem[];
  codex_bin: string;
}

interface UsageWindow {
  slot: string;
  label: string;
  window_duration_mins: number | null;
  used_percent: number;
  remaining_percent: number;
  resets_at: number | null;
}

interface UsageBucket {
  limit_id: string;
  limit_name: string;
  normal_model_slug: string;
  plan_type: string;
  windows: UsageWindow[];
  credits: { has_credits: boolean; unlimited: boolean; balance: string } | null;
  individual_limit: { used: string; limit: string; remaining_percent: number; resets_at: number } | null;
  spend_control_reached: boolean | null;
  rate_limit_reached_type: string | null;
}

interface AccountUsageState {
  ok: boolean;
  fetched_at: number;
  error?: string;
  account?: {
    type: string;
    email: string;
    plan_type: string;
    workspace_name: string;
  } | null;
  ordinary_usage_allowed?: boolean | null;
  buckets?: UsageBucket[];
  reset_credits_available?: number;
  rate_limit_error?: string;
  token_summary?: {
    lifetime_tokens: number | null;
    peak_daily_tokens: number | null;
    current_streak_days: number | null;
    longest_streak_days: number | null;
  } | null;
  daily_usage?: Array<{ date: string; tokens: number }>;
}

const EFFORT_SHORT: Record<string, { label: string; desc: string }> = {
  low: { label: '低', desc: '轻量快响应' },
  medium: { label: '中', desc: '均衡推荐' },
  high: { label: '高', desc: '深度推理' },
  xhigh: { label: '超高', desc: '复杂攻坚' },
  max: { label: '最高', desc: '极深思考' },
  ultra: { label: '极限', desc: '自动委派' },
};

const SANDBOX_SHORT: Record<
  string,
  { label: string; desc: string; dot: 'safe' | 'info' | 'danger'; tone: '' | 'tone-safe' | 'tone-danger' }
> = {
  'read-only': { label: '只读', desc: '仅分析不改文件', dot: 'safe', tone: 'tone-safe' },
  'workspace-write': { label: '工作区', desc: '仅可写当前项目', dot: 'info', tone: '' },
  'danger-full-access': { label: '完全放行', desc: '允许联网与装包', dot: 'danger', tone: 'tone-danger' },
};

const STATUS_LABELS: Record<string, string> = {
  running: '运行中',
  succeeded: '已完成',
  failed: '失败',
  timeout: '超时',
  cancelled: '已中止',
};

const app = new App({ name: 'Codex Console', version: '2.0.0' }, {});
const root = document.getElementById('app')!;

let state: DashboardState | null = null;
let selectedJobId = '';
let activeTab: 'timeline' | 'files' | 'docs' = 'timeline';
let eventFilter: 'all' | EventKind = 'all';
let expandedEvents = new Set<number>();
let selectedDocName = '';
let cachedDiff = '';
let isLoadingDiff = false;
let isRefreshing = false;
let settingsOpen = true;
let settingsTouchedByUser = false;
let usageOpen = false;
let usageLoading = false;
let usageData: AccountUsageState | null = null;
let reviewDraft = '';
let copiedKey: '' | 'resume' | 'report' = '';
let copyTimer: number | null = null;
let saveToastVisible = false;
let saveToastTimer: number | null = null;
let pollTimer: number | null = null;
let canSendMessage = false;
let lastEventCount = 0;

function applyTheme(theme?: string) {
  if (!theme) return;
  applyDocumentTheme(theme as 'light' | 'dark');
  document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
}

function toFileUri(absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/');
  return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
}

function joinPath(baseDir: string, ...segments: string[]): string {
  const sep = baseDir.includes('\\') && !baseDir.includes('/') ? '\\' : '/';
  const cleanedBase = baseDir.replace(/[\\/]+$/, '');
  return [cleanedBase, ...segments].join(sep);
}

async function openFileInHost(absPath: string) {
  try {
    await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri: toFileUri(absPath) },
      } as unknown as Parameters<typeof app.request>[0],
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
  } catch {
    // 非侧边栏模式（如 global 视图）时静默忽略
  }
}

async function copyText(text: string, key: 'resume' | 'report') {
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    ok = false;
  }

  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      ok = true;
    } catch {
      ok = false;
    }
  }

  if (ok) {
    copiedKey = key;
    if (copyTimer !== null) window.clearTimeout(copyTimer);
    render();
    copyTimer = window.setTimeout(() => {
      copiedKey = '';
      render();
    }, 1800);
  }
}

async function refreshDashboard(manual = false) {
  if (manual) {
    isRefreshing = true;
    render();
  }
  try {
    const res = await app.callServerTool({
      name: 'app_get_dashboard',
      arguments: { job_id: selectedJobId },
    });
    if (res.structuredContent) {
      state = res.structuredContent as unknown as DashboardState;
      if (!selectedJobId && state.active_job) {
        selectedJobId = state.active_job.job_id;
      }
      if (!settingsTouchedByUser && state.active_job?.status === 'running') {
        settingsOpen = false;
      }
      isRefreshing = false;
      render();
      schedulePolling();
    }
  } catch (err) {
    isRefreshing = false;
    console.error('poll failed', err);
    if (manual) render();
  }
}

async function fetchAccountUsage() {
  if (usageLoading) return;
  usageLoading = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_get_account_usage',
      arguments: {},
    });
    if (res.structuredContent) {
      usageData = res.structuredContent as unknown as AccountUsageState;
    } else {
      usageData = {
        ok: false,
        fetched_at: Date.now() / 1000,
        error: '未收到用量响应，请刷新 MCP Server 后重试。',
      };
    }
  } catch (err) {
    usageData = {
      ok: false,
      fetched_at: Date.now() / 1000,
      error: `查询用量失败：${err instanceof Error ? err.message : String(err)}（如刚更新插件，请先在 MCP Servers 中刷新 codex-collab_codex-executor）`,
    };
  } finally {
    usageLoading = false;
    render();
  }
}

async function loadDiff() {
  if (!state?.working_dir) return;
  isLoadingDiff = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_get_diff',
      arguments: {
        working_dir: state.working_dir,
        base_commit: state.active_job?.base_commit || '',
      },
    });
    const sc = res.structuredContent as { diff?: string } | undefined;
    cachedDiff = sc?.diff || '(无 Diff 变更)';
  } finally {
    isLoadingDiff = false;
    render();
  }
}

function schedulePolling() {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (state?.active_job?.status === 'running') {
    pollTimer = window.setTimeout(() => void refreshDashboard(false), 1500);
  }
}

async function updateSettings(patch: Partial<ExecSettings>) {
  const res = await app.callServerTool({
    name: 'app_update_settings',
    arguments: patch as Record<string, unknown>,
  });
  if (res.structuredContent) {
    state = res.structuredContent as unknown as DashboardState;
    saveToastVisible = true;
    if (saveToastTimer !== null) window.clearTimeout(saveToastTimer);
    render();
    saveToastTimer = window.setTimeout(() => {
      saveToastVisible = false;
      render();
    }, 2200);
  }
}

async function sendReviewMessage(text: string) {
  if (!canSendMessage) return;
  await app.sendMessage({
    role: 'user',
    content: [{ type: 'text', text }],
  });
}

function detectActivePreset(effort: string, speedNorm: 'standard' | 'fast'): string {
  if (effort === 'low' && speedNorm === 'fast') return 'fast-lite';
  if (effort === 'medium' && speedNorm === 'standard') return 'balanced';
  if (effort === 'high' && speedNorm === 'standard') return 'deep';
  if (effort === 'xhigh' && speedNorm === 'fast') return 'fast-deep';
  return '';
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function pctLevel(used: number): 'ok' | 'warn' | 'high' {
  if (used >= 85) return 'high';
  if (used >= 60) return 'warn';
  return 'ok';
}

function getHeadlineUsagePct(): number | null {
  const buckets = usageData?.buckets;
  if (!usageData?.ok || !buckets || buckets.length === 0) return null;
  const firstWin = buckets[0]?.windows?.[0];
  return firstWin ? firstWin.used_percent : null;
}

function renderUsagePanel(): string {
  if (!usageOpen) return '';

  if (usageLoading && !usageData) {
    return `
      <section class="usage-card">
        <div class="usage-acc-row">
          <span class="card-title">${icon('gauge')} Codex 账号实时用量</span>
          <button class="btn icon-only sm" id="btn-close-usage" title="收起">${icon('close', 'icon-xs')}</button>
        </div>
        <div class="boot-shell" style="min-height:110px;padding:14px">
          <div class="boot-spinner"></div>
          <div class="boot-title">正在查询已关联的 GPT 账号用量…</div>
          <div class="boot-sub">直接从 Codex 实时拉取订阅与限额窗口</div>
        </div>
      </section>
    `;
  }

  if (!usageData || !usageData.ok) {
    return `
      <section class="usage-card">
        <div class="usage-acc-row">
          <span class="card-title">${icon('gauge')} Codex 账号实时用量</span>
          <div class="row-nowrap">
            <button class="btn sm ${usageLoading ? 'spinning' : ''}" id="btn-refresh-usage" ${usageLoading ? 'disabled' : ''}>
              ${icon('refresh', 'icon-xs')} 重试
            </button>
            <button class="btn icon-only sm" id="btn-close-usage" title="收起">${icon('close', 'icon-xs')}</button>
          </div>
        </div>
        <div class="banner warn">
          ${icon('alert')}
          <div>${esc(usageData?.error || '无法读取账号用量信息，请确认已执行 codex login。')}</div>
        </div>
      </section>
    `;
  }

  const acc = usageData.account;
  const planText = formatPlanLabel(acc?.plan_type || usageData.buckets?.[0]?.plan_type || '', acc?.type);
  const buckets = usageData.buckets || [];
  const allowed = usageData.ordinary_usage_allowed;

  const statusPill =
    allowed === false
      ? `<span class="badge failed">已触及限额</span>`
      : allowed === true
        ? `<span class="badge succeeded">额度正常</span>`
        : '';

  const quotaRows: string[] = [];
  for (const b of buckets) {
    const bucketPrefix =
      buckets.length > 1 ? `${b.limit_name || b.normal_model_slug || b.limit_id} · ` : '';

    if (b.windows && b.windows.length > 0) {
      for (const w of b.windows) {
        const lvl = pctLevel(w.used_percent);
        const rst = formatResetTime(w.resets_at);
        quotaRows.push(`
          <div class="quota-item">
            <div class="quota-top">
              <span class="quota-title">${esc(bucketPrefix + w.label)}</span>
              <span class="quota-pct ${lvl}">已用 ${w.used_percent}%</span>
            </div>
            <div class="quota-track">
              <div class="quota-fill ${lvl}" style="width:${Math.max(2, Math.min(100, w.used_percent))}%"></div>
            </div>
            <div class="quota-foot">
              <span>剩余 <strong>${w.remaining_percent}%</strong></span>
              <span>${rst.relative ? `${esc(rst.relative)}${rst.absolute ? ` (${esc(rst.absolute)})` : ''}` : '动态窗口'}</span>
            </div>
          </div>
        `);
      }
    } else if (b.credits?.unlimited) {
      quotaRows.push(`
        <div class="quota-item">
          <div class="quota-top">
            <span class="quota-title">${esc(bucketPrefix + '当前订阅额度')}</span>
            <span class="quota-pct ok">无窗口限额 · Unlimited</span>
          </div>
        </div>
      `);
    }

    if (b.credits?.has_credits) {
      quotaRows.push(`
        <div class="quota-item">
          <div class="quota-top">
            <span class="quota-title">扩展 Credits 余额</span>
            <span class="quota-pct ok">${esc(b.credits.balance)}</span>
          </div>
        </div>
      `);
    }

    if (b.individual_limit) {
      const usedPct = Math.max(0, 100 - b.individual_limit.remaining_percent);
      const lvl = pctLevel(usedPct);
      const rst = formatResetTime(b.individual_limit.resets_at);
      quotaRows.push(`
        <div class="quota-item">
          <div class="quota-top">
            <span class="quota-title">个人额度控制（${esc(b.individual_limit.used)} / ${esc(b.individual_limit.limit)}）</span>
            <span class="quota-pct ${lvl}">剩余 ${b.individual_limit.remaining_percent}%</span>
          </div>
          <div class="quota-track">
            <div class="quota-fill ${lvl}" style="width:${Math.max(2, Math.min(100, usedPct))}%"></div>
          </div>
          ${rst.relative ? `<div class="quota-foot"><span></span><span>${esc(rst.relative)}</span></div>` : ''}
        </div>
      `);
    }
  }

  let quotaBody = '';
  if (quotaRows.length > 0) {
    quotaBody = `<div class="quota-list">${quotaRows.join('')}</div>`;
  } else if (usageData.rate_limit_error) {
    quotaBody = `<div class="banner warn">${icon('alert')} <div>${esc(usageData.rate_limit_error)}</div></div>`;
  } else if (acc?.type === 'apiKey') {
    quotaBody = `<div class="muted">当前为 API Key 按量计费模式，无 ChatGPT 订阅周期限额。</div>`;
  } else {
    quotaBody = `<div class="muted">当前账号未返回限额窗口（可能不限周期额度或尚未产生用量）。</div>`;
  }

  const resetCreditsBanner =
    usageData.reset_credits_available && usageData.reset_credits_available > 0
      ? `<div class="row"><span class="chip accent">${icon('sparkles', 'icon-xs')} 含 ${usageData.reset_credits_available} 次官方免费额度重置机会</span></div>`
      : '';

  const ts = usageData.token_summary;
  const kpiBlock = ts
    ? `
      <div class="kpi-grid">
        <div class="kpi-box">
          <span class="kpi-label">累计 Token</span>
          <span class="kpi-val">${esc(formatCompactTokens(ts.lifetime_tokens))}</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">单日峰值</span>
          <span class="kpi-val">${esc(formatCompactTokens(ts.peak_daily_tokens))}</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">连续活跃</span>
          <span class="kpi-val">${ts.current_streak_days ?? '—'} 天</span>
        </div>
      </div>
    `
    : '';

  const daily = usageData.daily_usage || [];
  let sparkBlock = '';
  if (daily.length > 1) {
    const maxTok = Math.max(1, ...daily.map((d) => d.tokens));
    const bars = daily
      .map((d) => {
        const h = Math.max(8, Math.round((d.tokens / maxTok) * 100));
        return `<div class="spark-bar" style="height:${h}%" title="${esc(d.date)} · ${esc(formatCompactTokens(d.tokens))} tokens"></div>`;
      })
      .join('');
    sparkBlock = `
      <div class="spark-wrap">
        <div class="row space-between">
          <span class="muted">近 ${daily.length} 天 Token 趋势</span>
          <span class="muted mono">${esc(daily[0].date.slice(5))} → ${esc(daily[daily.length - 1].date.slice(5))}</span>
        </div>
        <div class="spark-bars">${bars}</div>
      </div>
    `;
  }

  return `
    <section class="usage-card">
      <div class="usage-acc-row">
        <div class="usage-acc-info">
          <span class="plan-pill">${esc(planText)}</span>
          ${acc?.email ? `<span class="usage-email" title="${esc(acc.email)}">${esc(acc.email)}</span>` : ''}
          ${acc?.workspace_name ? `<span class="chip">${esc(acc.workspace_name)}</span>` : ''}
          ${statusPill}
        </div>
        <div class="row-nowrap">
          <button class="btn icon-only sm ${usageLoading ? 'spinning' : ''}" id="btn-refresh-usage" title="重新向 GPT 账号拉取实时用量" ${usageLoading ? 'disabled' : ''}>
            ${icon('refresh', 'icon-xs')}
          </button>
          <button class="btn icon-only sm" id="btn-close-usage" title="收起">${icon('close', 'icon-xs')}</button>
        </div>
      </div>
      ${quotaBody}
      ${resetCreditsBanner}
      ${kpiBlock}
      ${sparkBlock}
    </section>
  `;
}

function render() {
  if (!state) {
    root.innerHTML = `
      <div class="boot-shell">
        <div class="boot-spinner"></div>
        <div class="boot-title">等待 Codex 任务数据…</div>
      </div>
    `;
    return;
  }

  // Snapshot interactive state before DOM update to avoid interrupting typing or scrolling
  const prevTextarea = document.getElementById('review-note') as HTMLTextAreaElement | null;
  let hadNoteFocus = false;
  let noteSelStart = 0;
  let noteSelEnd = 0;
  if (prevTextarea) {
    reviewDraft = prevTextarea.value;
    hadNoteFocus = document.activeElement === prevTextarea;
    noteSelStart = prevTextarea.selectionStart ?? reviewDraft.length;
    noteSelEnd = prevTextarea.selectionEnd ?? reviewDraft.length;
  }

  const prevEventList = document.querySelector<HTMLElement>('.event-list');
  const prevScrollTop = prevEventList ? prevEventList.scrollTop : 0;
  const wasAtBottom = prevEventList
    ? prevEventList.scrollHeight - prevEventList.scrollTop - prevEventList.clientHeight < 28
    : true;

  const job = state.active_job;
  const cfg = state.settings;
  const defs = state.codex_defaults;
  const catalog = state.model_catalog || [];
  const docNames = Object.keys(state.collab_docs || {});

  if (docNames.length > 0 && (!selectedDocName || !state.collab_docs[selectedDocName])) {
    selectedDocName = docNames[0];
  }

  const activeSlug = cfg.model || defs.model;
  const activeModelMeta = catalog.find((m) => m.slug === activeSlug) || catalog[0];
  const effortList =
    activeModelMeta && activeModelMeta.supported_reasoning_levels.length > 0
      ? activeModelMeta.supported_reasoning_levels.map((e) => e.effort)
      : ['low', 'medium', 'high', 'xhigh'];

  const modelOptions = [
    `<option value="" ${cfg.model === '' ? 'selected' : ''}>默认 · ${esc(defs.model)}</option>`,
    ...catalog.map(
      (m) =>
        `<option value="${esc(m.slug)}" ${cfg.model === m.slug ? 'selected' : ''}>${esc(m.display_name)}${m.display_name !== m.slug ? ` · ${esc(m.slug)}` : ''}</option>`,
    ),
  ];
  if (cfg.model && !catalog.some((m) => m.slug === cfg.model)) {
    modelOptions.push(`<option value="${esc(cfg.model)}" selected>${esc(cfg.model)}</option>`);
  }

  const speedNorm: 'standard' | 'fast' =
    cfg.speed_tier === 'fast' || cfg.speed_tier === 'priority' ? 'fast' : 'standard';
  const activePreset = detectActivePreset(cfg.reasoning_effort, speedNorm);

  // High-signal concise values for the 4 Codex Desktop Spec Tiles
  const modelTileVal = cfg.model
    ? activeModelMeta?.display_name || cfg.model
    : activeModelMeta?.display_name || defs.model;
  const modelTileSub = cfg.model ? cfg.model : '跟随 CLI 默认';

  const rawEff = cfg.reasoning_effort || defs.reasoning_effort;
  const effMeta = EFFORT_SHORT[rawEff] || { label: rawEff || '默认', desc: 'CLI 默认档' };
  const effortTileVal = cfg.reasoning_effort ? effMeta.label : `默认·${effMeta.label}`;
  const effortTileSub = effMeta.desc;

  const speedTileVal = speedNorm === 'fast' ? '⚡ 快速' : '标准';
  const speedTileSub =
    speedNorm === 'fast' ? activeModelMeta?.fast_description || 'Priority 加速' : '常规速率';

  const sandboxMeta = SANDBOX_SHORT[cfg.sandbox_mode] || SANDBOX_SHORT['workspace-write'];

  const effortButtons = [
    `<button class="seg-btn ${cfg.reasoning_effort === '' ? 'active' : ''}" data-effort="">默认</button>`,
    ...effortList.map((eff) => {
      const info = EFFORT_SHORT[eff] || { label: eff, desc: eff };
      return `<button class="seg-btn ${cfg.reasoning_effort === eff ? 'active' : ''}" data-effort="${esc(eff)}" title="${esc(eff)} · ${esc(info.desc)}">${esc(info.label)}</button>`;
    }),
  ].join('');

  const jobOptions = state.jobs
    .map(
      (j) =>
        `<option value="${esc(j.job_id)}" ${j.job_id === job?.job_id ? 'selected' : ''}>${esc(j.title)} · ${esc(STATUS_LABELS[j.status] || j.status)} (${esc(j.job_id)})</option>`,
    )
    .join('');

  // Build active tab content
  let tabBody = '';
  if (activeTab === 'timeline') {
    const { html: feedHtml, counts } = renderEventFeed(state.events, eventFilter, expandedEvents);
    const filters: Array<{ id: 'all' | EventKind; label: string }> = [
      { id: 'all', label: '全部' },
      { id: 'command', label: '命令' },
      { id: 'file', label: '文件' },
      { id: 'reasoning', label: '思考' },
      { id: 'error', label: '错误' },
    ];

    const filterHtml = filters
      .map(
        (f) => `
        <button class="filter-chip ${eventFilter === f.id ? 'active' : ''}" data-filter="${f.id}">
          ${f.label} <span class="cnt">${counts[f.id]}</span>
        </button>`,
      )
      .join('');

    const eventSection =
      state.events.length > 0
        ? `
          <div class="filter-bar">${filterHtml}</div>
          <div class="event-list">${feedHtml}</div>
        `
        : `
          <div class="empty-state">
            <div class="empty-icon">${icon('terminal', 'icon-lg')}</div>
            <div class="empty-title">${job ? '等待事件流输出…' : 'Codex 引擎已就绪'}</div>
            <div class="empty-desc">
              ${
                job
                  ? 'Codex 正在后台初始化会话，事件将在此实时滚动展示。'
                  : '在主对话中让 Gemini 派发编码或实验任务，或先在上方快速切好模型、思考强度与权限档位。'
              }
            </div>
          </div>
        `;

    const stderrSection =
      state.stderr_tail && state.stderr_tail.length > 0
        ? `
          <div class="card">
            <div class="card-header">
              <span class="card-title" style="color:var(--danger)">${icon('alert')} 诊断输出（stderr）</span>
              <span class="muted tabular">${state.stderr_tail.length} 行</span>
            </div>
            <div class="stderr-box">${esc(state.stderr_tail.join('\n'))}</div>
          </div>
        `
        : '';

    const finalReportSection = state.last_message
      ? `
        <div class="card">
          <div class="card-header" style="margin-bottom:8px">
            <span class="card-title">${icon('sparkles')} Codex 最终汇报</span>
            <button class="btn sm ${copiedKey === 'report' ? 'success-soft' : ''}" id="btn-copy-report">
              ${icon(copiedKey === 'report' ? 'check' : 'copy', 'icon-xs')}
              ${copiedKey === 'report' ? '已复制' : '复制汇报'}
            </button>
          </div>
          ${renderSafeMarkdown(state.last_message)}
        </div>
      `
      : '';

    tabBody = `
      <div class="card">
        <div class="card-header">
          <span class="card-title">${icon('activity')} 实时事件流</span>
          <span class="muted tabular">共 ${state.events.length} 条</span>
        </div>
        ${eventSection}
      </div>
      ${stderrSection}
      ${finalReportSection}
    `;
  } else if (activeTab === 'files') {
    const fileRows = state.changed_files
      .map((f) => {
        const { name, dir } = splitFilePath(f.path);
        const stClass = gitStatusClass(f.status);
        return `
          <div class="file-item" data-abs="${esc(f.abs_path)}" title="${esc(f.path)}">
            <div class="file-left">
              <span class="git-badge ${stClass}">${esc(f.status || 'M')}</span>
              <div class="file-path-wrap">
                <span class="file-name">${esc(name)}</span>
                ${dir ? `<span class="file-dir">${esc(dir)}</span>` : ''}
              </div>
            </div>
            <span class="file-open-hint">打开 ${icon('externalLink', 'icon-xs')}</span>
          </div>
        `;
      })
      .join('');

    const diffBlock = cachedDiff ? renderDiffHtml(cachedDiff) : null;

    tabBody = `
      <div class="card">
        <div class="card-header">
          <span class="card-title">${icon('gitDiff')} 工作区变更文件</span>
          <button class="btn sm ${isLoadingDiff ? 'spinning' : ''}" id="btn-load-diff" ${!state.working_dir || isLoadingDiff ? 'disabled' : ''}>
            ${icon('refresh', 'icon-xs')}
            ${isLoadingDiff ? '加载中…' : '查看 Git Diff'}
          </button>
        </div>
        ${
          fileRows
            ? `<div class="file-list">${fileRows}</div>`
            : `
              <div class="empty-state" style="padding:20px 12px">
                <div class="empty-icon">${icon('fileCode', 'icon-lg')}</div>
                <div class="empty-title">工作区干净</div>
                <div class="empty-desc">当前项目暂无未提交的 Git 文件变更。</div>
              </div>
            `
        }
      </div>
      ${
        diffBlock
          ? `
            <div class="card">
              <div class="card-header">
                <span class="card-title">${icon('fileCode')} 增量 Diff 预览</span>
                ${
                  diffBlock.added > 0 || diffBlock.removed > 0
                    ? `<span class="diff-stats"><span class="stat-add">+${diffBlock.added}</span><span class="stat-del">-${diffBlock.removed}</span></span>`
                    : ''
                }
              </div>
              ${diffBlock.html}
            </div>
          `
          : ''
      }
    `;
  } else {
    if (docNames.length === 0) {
      tabBody = `
        <div class="card">
          <div class="empty-state">
            <div class="empty-icon">${icon('fileText', 'icon-lg')}</div>
            <div class="empty-title">暂无 .collab/ 契约文档</div>
            <div class="empty-desc">启动 codex-collab 协同流程后，SPEC.md、TASK_CURRENT.md 与 EXPERIMENTS.md 会自动在此展示。</div>
          </div>
        </div>
      `;
    } else {
      const currentContent = state.collab_docs[selectedDocName] || '';
      const docPills = docNames
        .map(
          (name) =>
            `<button class="doc-pill ${name === selectedDocName ? 'active' : ''}" data-doc="${esc(name)}">${esc(name)}</button>`,
        )
        .join('');
      const docAbsPath = state.working_dir ? joinPath(state.working_dir, '.collab', selectedDocName) : '';

      tabBody = `
        <div class="card">
          <div class="card-header" style="margin-bottom:8px">
            <span class="card-title">${icon('fileText')} .collab/${esc(selectedDocName)}</span>
            ${
              docAbsPath
                ? `<button class="btn sm" id="btn-open-doc" data-abs="${esc(docAbsPath)}">在编辑器打开 ${icon('externalLink', 'icon-xs')}</button>`
                : ''
            }
          </div>
          <div class="doc-switcher">${docPills}</div>
          ${renderSafeMarkdown(currentContent)}
        </div>
      `;
    }
  }

  const resumeCmd = job?.session_id ? `codex resume ${job.session_id}` : '';
  const statusLabel = job ? STATUS_LABELS[job.status] || job.status.toUpperCase() : '';
  const headlinePct = getHeadlineUsagePct();

  root.innerHTML = `
    <div class="shell">
      <!-- Top Header -->
      <header class="topbar">
        <div class="topbar-brand-row">
          <div class="brand">
            <span class="brand-mark">${BRAND_SVG}</span>
            <span class="brand-title">Codex Console</span>
            <span class="cli-pill ${state.codex_bin ? 'ok' : 'missing'}" title="${esc(state.codex_bin || '未检测到 codex CLI')}">
              <span class="dot"></span>
              ${state.codex_bin ? 'Ready' : '未安装'}
            </span>
          </div>
          <div class="row-nowrap">
            ${
              job
                ? `<span class="badge ${esc(job.status)}">${job.status === 'running' ? '<span class="pulse-dot"></span>' : ''}${esc(statusLabel)}</span>`
                : ''
            }
            ${job ? `<span class="elapsed-chip">${esc(formatDuration(job.elapsed_sec))}</span>` : ''}
            <button class="usage-btn ${usageOpen ? 'active' : ''}" id="btn-usage" title="实时查询已关联 GPT 账号的订阅用量">
              ${icon('gauge', 'icon-xs')}
              <span>用量</span>
              ${
                headlinePct !== null
                  ? `<span class="usage-mini-pct ${pctLevel(headlinePct)}">${headlinePct}%</span>`
                  : ''
              }
            </button>
            <button class="btn icon-only ${isRefreshing ? 'spinning' : ''}" id="btn-refresh" title="刷新面板">
              ${icon('refresh')}
            </button>
            ${
              job?.status === 'running'
                ? `<button class="btn danger sm" id="btn-cancel" title="中止任务">${icon('stop', 'icon-xs')} 中止</button>`
                : ''
            }
          </div>
        </div>

        ${
          state.jobs.length > 0
            ? `
              <div class="topbar-job-row">
                <div class="job-select-wrap">
                  <select id="job-select" aria-label="选择任务">${jobOptions}</select>
                </div>
              </div>
            `
            : ''
        }
      </header>

      <!-- Dynamic Account Usage Panel -->
      ${renderUsagePanel()}

      ${
        !state.codex_bin
          ? `<div class="banner warn">${icon('alert')} <div>未检测到本地 <code>codex</code> 命令。请先在终端运行 <code>npm install -g @openai/codex</code> 并执行 <code>codex login</code>。</div></div>`
          : ''
      }

      ${
        job?.error
          ? `<div class="banner error">${icon('alert')} <div><strong>任务异常：</strong>${esc(job.error)}</div></div>`
          : ''
      }

      <!-- Active Job Meta & One-Click Resume Strip -->
      ${
        job
          ? `
            <div class="meta-strip">
              <div class="meta-chips">
                <span class="chip accent">${esc(job.model)}</span>
                <span class="chip">${esc(EFFORT_SHORT[job.reasoning_effort]?.label || job.reasoning_effort)}</span>
                <span class="chip ${job.speed_tier === 'fast' ? 'fast' : ''}">
                  ${job.speed_tier === 'fast' ? `${icon('zap', 'icon-xs')} 快速` : '标准'}
                </span>
                <span class="chip">${esc(SANDBOX_SHORT[job.sandbox_mode]?.label || job.sandbox_mode)}</span>
              </div>
              ${
                resumeCmd
                  ? `
                    <button class="resume-copy-btn ${copiedKey === 'resume' ? 'copied' : ''}" id="btn-copy-resume" title="点击复制接管命令：${esc(resumeCmd)}">
                      ${icon(copiedKey === 'resume' ? 'check' : 'copy', 'icon-xs')}
                      <span class="resume-copy-text">${copiedKey === 'resume' ? '已复制 resume 命令' : esc(resumeCmd)}</span>
                    </button>
                  `
                  : ''
              }
            </div>
          `
          : ''
      }

      <!-- Codex Desktop Style Execution Control Dock -->
      <section class="cdx-dock">
        <div class="cdx-dock-head">
          <button class="cdx-dock-trigger" id="btn-toggle-settings" aria-expanded="${settingsOpen}">
            ${icon('sliders')}
            <span>执行档位</span>
            <span class="icon chevron ${settingsOpen ? 'open' : ''}">${icon('chevronDown', 'icon-xs')}</span>
          </button>
          <div class="row-nowrap">
            <span class="save-toast ${saveToastVisible ? 'visible' : ''}">${icon('check', 'icon-xs')} 已保存</span>
            <button
              class="lock-pill ${cfg.lock_overrides ? 'locked' : ''}"
              id="btn-toggle-lock"
              title="${cfg.lock_overrides ? '已锁定：优先使用面板档位，覆盖 Gemini 传参' : '未锁定：允许 Gemini 按任务动态指定档位'}"
            >
              ${icon(cfg.lock_overrides ? 'lock' : 'unlock', 'icon-xs')}
              <span>${cfg.lock_overrides ? '面板锁定' : '允许覆盖'}</span>
            </button>
          </div>
        </div>

        <!-- 4-Tile Concise High-Signal Spec Summary -->
        <div class="spec-grid">
          <div class="spec-tile" title="${esc(activeSlug)}">
            <span class="spec-k">模型 ${icon('cpu', 'icon-xs')}</span>
            <span class="spec-v">${esc(modelTileVal)}</span>
            <span class="spec-sub">${esc(modelTileSub)}</span>
          </div>
          <div class="spec-tile">
            <span class="spec-k">思考 ${icon('brain', 'icon-xs')}</span>
            <span class="spec-v">${esc(effortTileVal)}</span>
            <span class="spec-sub">${esc(effortTileSub)}</span>
          </div>
          <div class="spec-tile ${speedNorm === 'fast' ? 'tone-fast' : ''}">
            <span class="spec-k">速度 ${icon('zap', 'icon-xs')}</span>
            <span class="spec-v">${esc(speedTileVal)}</span>
            <span class="spec-sub">${esc(speedTileSub)}</span>
          </div>
          <div class="spec-tile ${sandboxMeta.tone}">
            <span class="spec-k">权限 ${icon('shield', 'icon-xs')}</span>
            <span class="spec-v"><span class="spec-dot ${sandboxMeta.dot}"></span>${esc(sandboxMeta.label)}</span>
            <span class="spec-sub">${esc(sandboxMeta.desc)}</span>
          </div>
        </div>

        ${
          settingsOpen
            ? `
              <div class="cdx-controls">
                <!-- Model Row -->
                <div class="cdx-row">
                  <div class="cdx-row-head">
                    <label class="cdx-label" for="cfg-model">模型</label>
                    <span class="cdx-hint">同步本机 Codex 目录</span>
                  </div>
                  <select id="cfg-model">${modelOptions.join('')}</select>
                </div>

                <!-- Reasoning Effort Segmented Bar -->
                <div class="cdx-row">
                  <div class="cdx-row-head">
                    <span class="cdx-label">思考强度</span>
                    <span class="cdx-hint">${esc(effortTileSub)}</span>
                  </div>
                  <div class="seg-bar" role="group" aria-label="思考强度">
                    ${effortButtons}
                  </div>
                </div>

                <!-- Speed & Sandbox Split Row -->
                <div class="cdx-split">
                  <div class="cdx-row">
                    <div class="cdx-row-head">
                      <span class="cdx-label">速度</span>
                      <span class="cdx-hint">${speedNorm === 'fast' ? '2x 加速' : '常规'}</span>
                    </div>
                    <div class="seg-bar" role="group" aria-label="执行速度">
                      <button class="seg-btn ${speedNorm === 'standard' ? 'active' : ''}" data-speed="standard">标准</button>
                      <button class="seg-btn ${speedNorm === 'fast' ? 'active tone-fast' : ''}" data-speed="fast">
                        ${icon('zap', 'icon-xs')} 快速
                      </button>
                    </div>
                  </div>

                  <div class="cdx-row">
                    <div class="cdx-row-head">
                      <span class="cdx-label">权限</span>
                      <span class="cdx-hint">${esc(sandboxMeta.desc)}</span>
                    </div>
                    <div class="seg-bar" role="group" aria-label="沙盒权限">
                      <button class="seg-btn ${cfg.sandbox_mode === 'read-only' ? 'active tone-safe' : ''}" data-sandbox="read-only">只读</button>
                      <button class="seg-btn ${cfg.sandbox_mode === 'workspace-write' ? 'active' : ''}" data-sandbox="workspace-write">工作区</button>
                      <button class="seg-btn ${cfg.sandbox_mode === 'danger-full-access' ? 'active tone-danger' : ''}" data-sandbox="danger-full-access">放行</button>
                    </div>
                  </div>
                </div>

                <!-- Quick Presets Strip -->
                <div class="preset-strip">
                  <span class="preset-strip-label">快捷档位</span>
                  <button class="preset-chip ${activePreset === 'fast-lite' ? 'active' : ''}" data-preset="fast-lite">
                    ${icon('zap', 'icon-xs')} 极速轻量
                  </button>
                  <button class="preset-chip ${activePreset === 'balanced' ? 'active' : ''}" data-preset="balanced">
                    ${icon('scale', 'icon-xs')} 均衡
                  </button>
                  <button class="preset-chip ${activePreset === 'deep' ? 'active' : ''}" data-preset="deep">
                    ${icon('brain', 'icon-xs')} 深度
                  </button>
                  <button class="preset-chip ${activePreset === 'fast-deep' ? 'active' : ''}" data-preset="fast-deep">
                    ${icon('rocket', 'icon-xs')} 极速攻坚
                  </button>
                </div>
              </div>
            `
            : ''
        }
      </section>

      <!-- Segmented Navigation Tabs -->
      <nav class="tabs" role="tablist">
        <button class="tab ${activeTab === 'timeline' ? 'active' : ''}" data-tab="timeline" role="tab">
          ${icon('activity', 'icon-xs')} 事件流
          <span class="tab-count">${state.events.length}</span>
        </button>
        <button class="tab ${activeTab === 'files' ? 'active' : ''}" data-tab="files" role="tab">
          ${icon('gitDiff', 'icon-xs')} 变更
          <span class="tab-count">${state.changed_files.length}</span>
        </button>
        <button class="tab ${activeTab === 'docs' ? 'active' : ''}" data-tab="docs" role="tab">
          ${icon('fileText', 'icon-xs')} 文档
          <span class="tab-count">${docNames.length}</span>
        </button>
      </nav>

      <!-- Main Tab Content -->
      ${tabBody}

      <!-- Human Intervention / Review Dock -->
      ${
        canSendMessage && job
          ? `
            <section class="card review-card">
              <div class="card-header">
                <span class="card-title">${icon('message')} 人工介入 / 审阅指令</span>
                <span class="muted">发回 Gemini 主对话</span>
              </div>
              <textarea id="review-note" placeholder="可选：输入你希望 Gemini 重点审阅的方向，或打回 Codex 修复的具体要求…">${esc(reviewDraft)}</textarea>
              <div class="review-actions">
                <button class="btn primary" id="btn-review">${icon('send', 'icon-xs')} 交叉审阅</button>
                <button class="btn success-soft" id="btn-approve">${icon('checkCircle', 'icon-xs')} 验收并合并</button>
                <button class="btn danger-soft" id="btn-reject">${icon('rotateCcw', 'icon-xs')} 打回续接修复</button>
              </div>
            </section>
          `
          : ''
      }
    </div>
  `;

  // Restore scroll position & active textarea focus cleanly
  const nextEventList = document.querySelector<HTMLElement>('.event-list');
  if (nextEventList) {
    if (wasAtBottom && state.events.length >= lastEventCount) {
      nextEventList.scrollTop = nextEventList.scrollHeight;
    } else {
      nextEventList.scrollTop = prevScrollTop;
    }
  }
  lastEventCount = state.events.length;

  const nextTextarea = document.getElementById('review-note') as HTMLTextAreaElement | null;
  if (nextTextarea) {
    nextTextarea.addEventListener('input', () => {
      reviewDraft = nextTextarea.value;
    });
    if (hadNoteFocus) {
      nextTextarea.focus();
      nextTextarea.setSelectionRange(noteSelStart, noteSelEnd);
    }
  }

  // Bind event listeners
  document.getElementById('job-select')?.addEventListener('change', (e) => {
    selectedJobId = (e.target as HTMLSelectElement).value;
    cachedDiff = '';
    expandedEvents.clear();
    lastEventCount = 0;
    void refreshDashboard(true);
  });

  document.getElementById('btn-refresh')?.addEventListener('click', () => void refreshDashboard(true));

  document.getElementById('btn-usage')?.addEventListener('click', () => {
    usageOpen = !usageOpen;
    if (usageOpen) {
      void fetchAccountUsage();
    } else {
      render();
    }
  });
  document.getElementById('btn-refresh-usage')?.addEventListener('click', () => void fetchAccountUsage());
  document.getElementById('btn-close-usage')?.addEventListener('click', () => {
    usageOpen = false;
    render();
  });

  document.getElementById('btn-cancel')?.addEventListener('click', async () => {
    if (!job) return;
    await app.callServerTool({ name: 'app_cancel_job', arguments: { job_id: job.job_id } });
    await refreshDashboard(false);
  });

  document.getElementById('btn-copy-resume')?.addEventListener('click', () => {
    if (resumeCmd) void copyText(resumeCmd, 'resume');
  });

  document.getElementById('btn-copy-report')?.addEventListener('click', () => {
    if (state?.last_message) void copyText(state.last_message, 'report');
  });

  document.getElementById('btn-toggle-settings')?.addEventListener('click', () => {
    settingsTouchedByUser = true;
    settingsOpen = !settingsOpen;
    render();
  });

  document.getElementById('btn-toggle-lock')?.addEventListener('click', () => {
    void updateSettings({ lock_overrides: !cfg.lock_overrides });
  });

  document.getElementById('btn-load-diff')?.addEventListener('click', () => void loadDiff());

  document.getElementById('cfg-model')?.addEventListener('change', (e) => {
    void updateSettings({ model: (e.target as HTMLSelectElement).value });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-effort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void updateSettings({ reasoning_effort: btn.dataset.effort ?? '' });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const spd = btn.dataset.speed;
      if (spd) void updateSettings({ speed_tier: spd });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-sandbox]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sb = btn.dataset.sandbox;
      if (sb) void updateSettings({ sandbox_mode: sb });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.preset-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.preset;
      if (p === 'fast-lite') void updateSettings({ reasoning_effort: 'low', speed_tier: 'fast' });
      if (p === 'balanced') void updateSettings({ reasoning_effort: 'medium', speed_tier: 'standard' });
      if (p === 'deep') void updateSettings({ reasoning_effort: 'high', speed_tier: 'standard' });
      if (p === 'fast-deep') void updateSettings({ reasoning_effort: 'xhigh', speed_tier: 'fast' });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab as 'timeline' | 'files' | 'docs';
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.filter-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      eventFilter = (btn.dataset.filter || 'all') as 'all' | EventKind;
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.event-expand-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.evIdx);
      if (expandedEvents.has(idx)) {
        expandedEvents.delete(idx);
      } else {
        expandedEvents.add(idx);
      }
      render();
    });
  });

  document.querySelectorAll<HTMLElement>('.file-item').forEach((el) => {
    el.addEventListener('click', () => {
      const abs = el.dataset.abs;
      if (abs) void openFileInHost(abs);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.doc-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedDocName = btn.dataset.doc || '';
      render();
    });
  });

  document.getElementById('btn-open-doc')?.addEventListener('click', (e) => {
    const abs = (e.currentTarget as HTMLElement).dataset.abs;
    if (abs) void openFileInHost(abs);
  });

  const getNote = () => reviewDraft.trim();
  document.getElementById('btn-review')?.addEventListener('click', () => {
    if (!job) return;
    const note = getNote();
    void sendReviewMessage(
      `请对 Codex 任务 ${job.job_id}（session_id: ${job.session_id || 'N/A'}）执行交叉审阅，检查 git diff ${job.base_commit} 与验收结果。${note ? `\n补充关注点：${note}` : ''}`,
    );
  });
  document.getElementById('btn-approve')?.addEventListener('click', () => {
    if (!job) return;
    void sendReviewMessage(`我已确认任务 ${job.job_id} 验收通过，请整理总结并执行分支合并与收尾。`);
  });
  document.getElementById('btn-reject')?.addEventListener('click', () => {
    if (!job) return;
    const note = getNote() || '请根据最新审阅问题修复。';
    void sendReviewMessage(
      `请使用 resume_codex_task（session_id: ${job.session_id}）打回给 Codex 续接修复以下问题：\n${note}`,
    );
  });
}

// 必须在 connect() 前注册全部事件处理器
app.ontoolinput = () => {
  root.innerHTML = `
    <div class="boot-shell">
      <div class="boot-spinner"></div>
      <div class="boot-title">正在启动 Codex 任务…</div>
      <div class="boot-sub">即将切换至实时监控视图</div>
    </div>
  `;
};

app.ontoolresult = (result) => {
  if (result.structuredContent) {
    state = result.structuredContent as unknown as DashboardState;
    if (state.active_job) selectedJobId = state.active_job.job_id;
    render();
    schedulePolling();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot() {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  canSendMessage = Boolean(app.getHostCapabilities()?.message);
  if (!state) {
    await refreshDashboard(false);
  }
}

void boot();
