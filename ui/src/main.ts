import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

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
  events: Array<{ ts: number; type: string; text: string }>;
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
  low: 'low（轻量快速）',
  medium: 'medium（均衡推荐）',
  high: 'high（深度推理）',
  xhigh: 'xhigh（超深度推理）',
  max: 'max（最高深度）',
  ultra: 'ultra（极限自动委派）',
};

const app = new App({ name: 'Codex Console', version: '2.0.0' }, {});
const root = document.getElementById('app')!;

let state: DashboardState | null = null;
let selectedJobId = '';
let activeTab: 'timeline' | 'files' | 'docs' = 'timeline';
let cachedDiff = '';
let pollTimer: number | null = null;
let canSendMessage = false;
let saveHint = '';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function toFileUri(absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/');
  return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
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

async function refreshDashboard() {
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
      render();
      schedulePolling();
    }
  } catch (err) {
    console.error('poll failed', err);
  }
}

async function loadDiff() {
  if (!state?.working_dir) return;
  const res = await app.callServerTool({
    name: 'app_get_diff',
    arguments: {
      working_dir: state.working_dir,
      base_commit: state.active_job?.base_commit || '',
    },
  });
  const sc = res.structuredContent as { diff?: string } | undefined;
  cachedDiff = sc?.diff || '(无 Diff 变更)';
  render();
}

function schedulePolling() {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (state?.active_job?.status === 'running') {
    pollTimer = window.setTimeout(() => void refreshDashboard(), 1500);
  }
}

async function updateSettings(patch: Partial<ExecSettings>) {
  const res = await app.callServerTool({
    name: 'app_update_settings',
    arguments: patch as Record<string, unknown>,
  });
  if (res.structuredContent) {
    state = res.structuredContent as unknown as DashboardState;
    saveHint = '已保存（下一次任务/续接生效）';
    render();
  }
}

async function sendReviewMessage(text: string) {
  if (!canSendMessage) return;
  await app.sendMessage({
    role: 'user',
    content: [{ type: 'text', text }],
  });
}

function render() {
  if (!state) {
    root.innerHTML = `<div class="muted">等待 Codex 任务数据...</div>`;
    return;
  }

  const job = state.active_job;
  const cfg = state.settings;
  const defs = state.codex_defaults;
  const catalog = state.model_catalog || [];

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
    ? `快速（${activeModelMeta.fast_description}）`
    : '快速（Fast 模式，消耗更快）';
  const speedNorm = cfg.speed_tier === 'fast' || cfg.speed_tier === 'priority' ? 'fast' : 'standard';

  const jobOptions = state.jobs
    .map(
      (j) =>
        `<option value="${esc(j.job_id)}" ${j.job_id === job?.job_id ? 'selected' : ''}>${esc(j.title)} (${esc(j.job_id)} · ${esc(j.status)})</option>`,
    )
    .join('');

  let tabBody = '';
  if (activeTab === 'timeline') {
    const evLines = state.events.map((e) => `[${e.type}] ${e.text}`).join('\n');
    tabBody = `
      <div class="card">
        <div class="muted" style="margin-bottom:6px">实时事件流（最近 ${state.events.length} 条）</div>
        <pre>${esc(evLines || '(尚无事件输出)')}</pre>
      </div>
      ${
        state.last_message
          ? `<div class="card"><div class="muted" style="margin-bottom:6px">Codex 最终汇报</div><pre>${esc(state.last_message)}</pre></div>`
          : ''
      }
    `;
  } else if (activeTab === 'files') {
    const fileRows = state.changed_files
      .map(
        (f) =>
          `<div class="file-item" data-abs="${esc(f.abs_path)}"><span><code>${esc(f.status)}</code> ${esc(f.path)}</span><span class="muted">打开 ↗</span></div>`,
      )
      .join('');
    tabBody = `
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:6px">
          <span class="muted">变更文件（点击在侧边栏打开）</span>
          <button class="btn" id="btn-load-diff">刷新 Git Diff</button>
        </div>
        ${fileRows || '<div class="muted">(工作区暂无未提交变更)</div>'}
      </div>
      ${cachedDiff ? `<div class="card"><pre>${esc(cachedDiff)}</pre></div>` : ''}
    `;
  } else {
    const docEntries = Object.entries(state.collab_docs);
    tabBody =
      docEntries
        .map(
          ([name, content]) =>
            `<div class="card"><div style="font-weight:600;margin-bottom:6px">.collab/${esc(name)}</div><pre>${esc(content)}</pre></div>`,
        )
        .join('') || '<div class="card muted">当前项目尚未生成 .collab/ 契约文档。</div>';
  }

  root.innerHTML = `
    <div class="row header">
      <div class="row">
        <select id="job-select">${jobOptions || '<option value="">暂无任务</option>'}</select>
        ${job ? `<span class="badge ${esc(job.status)}">${esc(job.status.toUpperCase())}</span>` : ''}
        ${job ? `<span class="muted">${job.elapsed_sec}s</span>` : ''}
      </div>
      <div class="row">
        <button class="btn" id="btn-refresh">刷新</button>
        ${job?.status === 'running' ? `<button class="btn danger" id="btn-cancel">中止执行</button>` : ''}
      </div>
    </div>

    ${
      !state.codex_bin
        ? `<div class="warn-banner">未检测到本地 <code>codex</code> 命令。请先在终端运行 <code>npm install -g @openai/codex</code> 并执行 <code>codex login</code>。</div>`
        : ''
    }

    ${
      job?.session_id
        ? `<div class="muted" style="margin-top:8px">当前档位：<code>${esc(job.model)}</code> / <code>${esc(job.reasoning_effort)}</code> / <code>${job.speed_tier === 'fast' ? '快速' : '普通'}</code> · 接管命令：<code>codex resume ${esc(job.session_id)}</code></div>`
        : ''
    }

    <div class="card" style="margin-top:10px">
      <div class="row" style="justify-content:space-between">
        <span style="font-weight:600">Codex 执行档位</span>
        <div class="row">
          <button class="btn preset-btn" data-preset="fast-lite">极速轻量</button>
          <button class="btn preset-btn" data-preset="balanced">均衡默认</button>
          <button class="btn preset-btn" data-preset="deep">深度攻坚</button>
          <button class="btn preset-btn" data-preset="fast-deep">极速攻坚</button>
        </div>
      </div>
      <div class="ctrl-grid">
        <div class="field">
          <label>执行模型（同步自本机 Codex）</label>
          <select id="cfg-model">${modelOptions.join('')}</select>
        </div>
        <div class="field">
          <label>思考强度（reasoning_effort）</label>
          <select id="cfg-effort">${effortOptions.join('')}</select>
        </div>
        <div class="field">
          <label>执行速度</label>
          <select id="cfg-speed">
            <option value="standard" ${speedNorm === 'standard' ? 'selected' : ''}>普通（标准速度）</option>
            <option value="fast" ${speedNorm === 'fast' ? 'selected' : ''}>${esc(fastLabel)}</option>
          </select>
        </div>
        <div class="field">
          <label>沙盒权限（sandbox）</label>
          <select id="cfg-sandbox">
            <option value="workspace-write" ${cfg.sandbox_mode === 'workspace-write' ? 'selected' : ''}>workspace-write（默认安全）</option>
            <option value="read-only" ${cfg.sandbox_mode === 'read-only' ? 'selected' : ''}>read-only（只读分析）</option>
            <option value="danger-full-access" ${cfg.sandbox_mode === 'danger-full-access' ? 'selected' : ''}>danger-full-access（允许联网/装包）</option>
          </select>
        </div>
      </div>
      <div class="row" style="justify-content:space-between;margin-top:8px">
        <label class="row muted" style="cursor:pointer">
          <input id="cfg-lock" type="checkbox" ${cfg.lock_overrides ? 'checked' : ''} />
          锁定面板档位（优先于 Gemini 传参）
        </label>
        <span class="muted">${esc(saveHint)}</span>
      </div>
    </div>

    <div class="row tabs">
      <button class="tab ${activeTab === 'timeline' ? 'active' : ''}" data-tab="timeline">实时事件流</button>
      <button class="tab ${activeTab === 'files' ? 'active' : ''}" data-tab="files">变更文件 (${state.changed_files.length})</button>
      <button class="tab ${activeTab === 'docs' ? 'active' : ''}" data-tab="docs">.collab 文档</button>
    </div>

    ${tabBody}

    ${
      canSendMessage && job
        ? `
      <div class="card">
        <div class="muted" style="margin-bottom:6px">人工介入 / 审阅指令（直接发回 Gemini 对话）</div>
        <textarea id="review-note" placeholder="可选：输入你的修改意见或补充要求..."></textarea>
        <div class="row">
          <button class="btn primary" id="btn-review">让 Gemini 交叉审阅</button>
          <button class="btn" id="btn-approve">验收通过并合并分支</button>
          <button class="btn danger" id="btn-reject">打回 Codex 续接修复</button>
        </div>
      </div>`
        : ''
    }
  `;

  document.getElementById('job-select')?.addEventListener('change', (e) => {
    selectedJobId = (e.target as HTMLSelectElement).value;
    cachedDiff = '';
    void refreshDashboard();
  });
  document.getElementById('btn-refresh')?.addEventListener('click', () => void refreshDashboard());
  document.getElementById('btn-cancel')?.addEventListener('click', async () => {
    if (!job) return;
    await app.callServerTool({ name: 'app_cancel_job', arguments: { job_id: job.job_id } });
    await refreshDashboard();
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
  document.querySelectorAll<HTMLButtonElement>('.preset-btn').forEach((btn) => {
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

  document.querySelectorAll<HTMLElement>('.file-item').forEach((el) => {
    el.addEventListener('click', () => {
      const abs = el.dataset.abs;
      if (abs) void openFileInHost(abs);
    });
  });

  const getNote = () => (document.getElementById('review-note') as HTMLTextAreaElement | null)?.value.trim() || '';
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
  root.innerHTML = `<div class="muted">正在启动 Codex 任务...</div>`;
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
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot() {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  canSendMessage = Boolean(app.getHostCapabilities()?.message);
  if (!state) {
    await refreshDashboard();
  }
}

void boot();
