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

const EFFORT_LABELS: Record<string, string> = {
  low: 'low · 轻量快速',
  medium: 'medium · 均衡推荐',
  high: 'high · 深度推理',
  xhigh: 'xhigh · 超深度推理',
  max: 'max · 最高深度',
  ultra: 'ultra · 极限自动委派',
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
    }, 2400);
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
      : ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

  const modelOptions = [
    `<option value="" ${cfg.model === '' ? 'selected' : ''}>跟随默认 (${esc(defs.model)})</option>`,
    ...catalog.map(
      (m) =>
        `<option value="${esc(m.slug)}" ${cfg.model === m.slug ? 'selected' : ''}>${esc(m.display_name)} (${esc(m.slug)})</option>`,
    ),
  ];
  if (cfg.model && !catalog.some((m) => m.slug === cfg.model)) {
    modelOptions.push(`<option value="${esc(cfg.model)}" selected>${esc(cfg.model)}</option>`);
  }

  const effortOptions = [
    `<option value="" ${cfg.reasoning_effort === '' ? 'selected' : ''}>跟随默认 (${esc(defs.reasoning_effort)})</option>`,
    ...effortList.map(
      (eff) =>
        `<option value="${esc(eff)}" ${cfg.reasoning_effort === eff ? 'selected' : ''}>${esc(EFFORT_LABELS[eff] || eff)}</option>`,
    ),
  ];
  if (cfg.reasoning_effort && !effortList.includes(cfg.reasoning_effort)) {
    effortOptions.push(
      `<option value="${esc(cfg.reasoning_effort)}" selected>${esc(EFFORT_LABELS[cfg.reasoning_effort] || cfg.reasoning_effort)}</option>`,
    );
  }

  const fastLabel = activeModelMeta?.fast_description
    ? `快速 · ${activeModelMeta.fast_description}`
    : '快速 · Fast 模式（消耗更快）';
  const speedNorm: 'standard' | 'fast' =
    cfg.speed_tier === 'fast' || cfg.speed_tier === 'priority' ? 'fast' : 'standard';
  const effectiveEffort = cfg.reasoning_effort || defs.reasoning_effort;
  const activePreset = detectActivePreset(cfg.reasoning_effort, speedNorm);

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
                  : '在主对话中让 Gemini 派发编码或实验任务，或先在上方预设你偏好的模型与思考强度档位。'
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
              ${state.codex_bin ? 'CLI Ready' : 'CLI 未安装'}
            </span>
          </div>
          <div class="row-nowrap">
            ${
              job
                ? `<span class="badge ${esc(job.status)}">${job.status === 'running' ? '<span class="pulse-dot"></span>' : ''}${esc(statusLabel)}</span>`
                : ''
            }
            ${job ? `<span class="elapsed-chip">${esc(formatDuration(job.elapsed_sec))}</span>` : ''}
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
                <span class="chip">${esc(job.reasoning_effort)}</span>
                <span class="chip ${job.speed_tier === 'fast' ? 'fast' : ''}">
                  ${job.speed_tier === 'fast' ? `${icon('zap', 'icon-xs')} 快速` : '标准速度'}
                </span>
                <span class="chip">${esc(job.sandbox_mode)}</span>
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

      <!-- Collapsible Execution Settings Card -->
      <section class="card">
        <button class="settings-toggle" id="btn-toggle-settings" aria-expanded="${settingsOpen}">
          <span class="card-title">${icon('sliders')} 执行档位控制</span>
          <div class="row-nowrap">
            <span class="save-toast ${saveToastVisible ? 'visible' : ''}">${icon('check', 'icon-xs')} 已保存</span>
            <span class="icon chevron ${settingsOpen ? 'open' : ''}">${icon('chevronDown')}</span>
          </div>
        </button>

        ${
          !settingsOpen
            ? `
              <div class="settings-summary">
                <span class="chip accent">${esc(cfg.model || defs.model)}</span>
                <span class="chip">${esc(effectiveEffort)}</span>
                <span class="chip ${speedNorm === 'fast' ? 'fast' : ''}">${speedNorm === 'fast' ? '⚡ 快速' : '标准速度'}</span>
                <span class="chip">${esc(cfg.sandbox_mode)}</span>
                ${cfg.lock_overrides ? `<span class="chip lock">${icon('lock', 'icon-xs')} 已锁定</span>` : ''}
              </div>
            `
            : `
              <div class="settings-body">
                <div class="preset-row">
                  <button class="preset-pill ${activePreset === 'fast-lite' ? 'active' : ''}" data-preset="fast-lite">
                    ${icon('zap', 'icon-xs')} 极速轻量
                  </button>
                  <button class="preset-pill ${activePreset === 'balanced' ? 'active' : ''}" data-preset="balanced">
                    ${icon('scale', 'icon-xs')} 均衡默认
                  </button>
                  <button class="preset-pill ${activePreset === 'deep' ? 'active' : ''}" data-preset="deep">
                    ${icon('brain', 'icon-xs')} 深度攻坚
                  </button>
                  <button class="preset-pill ${activePreset === 'fast-deep' ? 'active' : ''}" data-preset="fast-deep">
                    ${icon('rocket', 'icon-xs')} 极速攻坚
                  </button>
                </div>

                <div class="ctrl-grid">
                  <div class="field">
                    <label for="cfg-model">执行模型（同步自本机 Codex）</label>
                    <select id="cfg-model">${modelOptions.join('')}</select>
                  </div>
                  <div class="field">
                    <label for="cfg-effort">思考强度（reasoning_effort）</label>
                    <select id="cfg-effort">${effortOptions.join('')}</select>
                  </div>
                  <div class="field">
                    <label for="cfg-speed">执行速度</label>
                    <select id="cfg-speed">
                      <option value="standard" ${speedNorm === 'standard' ? 'selected' : ''}>普通 · 标准速度</option>
                      <option value="fast" ${speedNorm === 'fast' ? 'selected' : ''}>${esc(fastLabel)}</option>
                    </select>
                  </div>
                  <div class="field">
                    <label for="cfg-sandbox">沙盒权限（sandbox）</label>
                    <select id="cfg-sandbox">
                      <option value="workspace-write" ${cfg.sandbox_mode === 'workspace-write' ? 'selected' : ''}>workspace-write（默认安全）</option>
                      <option value="read-only" ${cfg.sandbox_mode === 'read-only' ? 'selected' : ''}>read-only（只读分析）</option>
                      <option value="danger-full-access" ${cfg.sandbox_mode === 'danger-full-access' ? 'selected' : ''}>danger-full-access（允许联网/装包）</option>
                    </select>
                  </div>
                </div>

                <div class="switch-row">
                  <label class="switch-label">
                    <input class="switch-input" id="cfg-lock" type="checkbox" ${cfg.lock_overrides ? 'checked' : ''} />
                    <span class="switch-track"></span>
                    <span>锁定面板档位（优先于 Gemini 传参）</span>
                  </label>
                  <span class="muted">下次任务生效</span>
                </div>
              </div>
            `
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

  document.getElementById('btn-load-diff')?.addEventListener('click', () => void loadDiff());

  document.getElementById('cfg-model')?.addEventListener('change', (e) => {
    void updateSettings({ model: (e.target as HTMLSelectElement).value });
  });
  document.getElementById('cfg-effort')?.addEventListener('change', (e) => {
    void updateSettings({ reasoning_effort: (e.target as HTMLSelectElement).value });
  });
  document.getElementById('cfg-speed')?.addEventListener('change', (e) => {
    void updateSettings({ speed_tier: (e.target as HTMLSelectElement).value });
  });
  document.getElementById('cfg-sandbox')?.addEventListener('change', (e) => {
    void updateSettings({ sandbox_mode: (e.target as HTMLSelectElement).value });
  });
  document.getElementById('cfg-lock')?.addEventListener('change', (e) => {
    void updateSettings({ lock_overrides: (e.target as HTMLInputElement).checked });
  });

  document.querySelectorAll<HTMLButtonElement>('.preset-pill').forEach((btn) => {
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
