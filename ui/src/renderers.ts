import { icon } from './icons';

export interface StreamEvent {
  ts: number;
  type: string;
  text: string;
}

export type EventKind = 'command' | 'file' | 'reasoning' | 'message' | 'error' | 'system';

export function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!),
  );
}

export function classifyEvent(ev: StreamEvent): { kind: EventKind; label: string } {
  const t = (ev.type || '').toLowerCase();
  const txt = (ev.text || '').trim();
  const txtLower = txt.toLowerCase();

  if (
    t.includes('error') ||
    t.includes('fail') ||
    t === 'stderr' ||
    txtLower.startsWith('error:') ||
    txtLower.includes('"type": "error"')
  ) {
    return { kind: 'error', label: '错误' };
  }
  if (
    txt.startsWith('$ ') ||
    t.includes('command') ||
    t.includes('exec') ||
    t.includes('shell') ||
    txtLower.includes('"command_execution"')
  ) {
    return { kind: 'command', label: '命令执行' };
  }
  if (
    txt.startsWith('file:') ||
    t.includes('file') ||
    t.includes('patch') ||
    t.includes('edit') ||
    txtLower.includes('"file_change"')
  ) {
    return { kind: 'file', label: '文件变更' };
  }
  if (
    t.includes('reason') ||
    t.includes('think') ||
    t.includes('thought') ||
    txtLower.includes('"reasoning"')
  ) {
    return { kind: 'reasoning', label: '思考过程' };
  }
  if (
    t.includes('message') ||
    t.includes('assistant') ||
    t.includes('agent') ||
    (t === 'item.completed' && txt.length > 0 && !txt.startsWith('{'))
  ) {
    return { kind: 'message', label: '汇报输出' };
  }
  return { kind: 'system', label: ev.type || '事件' };
}

function eventIconName(kind: EventKind) {
  switch (kind) {
    case 'command':
      return 'terminal' as const;
    case 'file':
      return 'fileCode' as const;
    case 'reasoning':
      return 'sparkles' as const;
    case 'message':
      return 'message' as const;
    case 'error':
      return 'alert' as const;
    default:
      return 'activity' as const;
  }
}

export function formatEventTime(ts: number, baseTs?: number): string {
  if (!ts) return '';
  if (baseTs && ts >= baseTs) {
    const delta = Math.max(0, ts - baseTs);
    return `+${delta.toFixed(1)}s`;
  }
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function renderEventFeed(
  events: StreamEvent[],
  filter: 'all' | EventKind,
  expandedSet: Set<number>,
): { html: string; counts: Record<'all' | EventKind, number> } {
  const counts: Record<'all' | EventKind, number> = {
    all: events.length,
    command: 0,
    file: 0,
    reasoning: 0,
    message: 0,
    error: 0,
    system: 0,
  };

  const baseTs = events.length > 0 ? events[0].ts : undefined;
  const rows: string[] = [];

  events.forEach((ev, idx) => {
    const { kind, label } = classifyEvent(ev);
    counts[kind] += 1;

    if (filter !== 'all' && kind !== filter) return;

    const rawText = ev.text || '';
    const isLong = rawText.length > 180;
    const isExpanded = expandedSet.has(idx);
    const displayText = isLong && !isExpanded ? `${rawText.slice(0, 180)}…` : rawText;
    const timeLabel = formatEventTime(ev.ts, baseTs);

    rows.push(`
      <div class="event-item kind-${kind}">
        <div class="event-icon">${icon(eventIconName(kind), 'icon-xs')}</div>
        <div class="event-body">
          <div class="event-head">
            <span class="event-tag">${esc(label)}${kind !== 'system' && ev.type ? ` · ${esc(ev.type)}` : ''}</span>
            <span class="event-time">${esc(timeLabel)}</span>
          </div>
          <div class="event-text">${esc(displayText)}</div>
          ${
            isLong
              ? `<button class="event-expand-btn" data-ev-idx="${idx}">${isExpanded ? '收起' : '展开全部'}</button>`
              : ''
          }
        </div>
      </div>
    `);
  });

  const html =
    rows.length > 0
      ? rows.join('')
      : `<div class="empty-state" style="padding:18px 12px"><div class="empty-desc">当前筛选条件下暂无事件。</div></div>`;

  return { html, counts };
}

export function renderDiffHtml(diffText: string): { html: string; added: number; removed: number } {
  const trimmed = diffText.trim();
  if (!trimmed || trimmed === '(无 Diff 变更)') {
    return {
      html: `<div class="empty-state" style="padding:18px 12px"><div class="empty-desc">暂无未提交的 Git Diff 变更。</div></div>`,
      added: 0,
      removed: 0,
    };
  }

  let added = 0;
  let removed = 0;
  const lines = diffText.split(/\r?\n/);
  const rendered: string[] = [];

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/b\/(.+)$/);
      const title = m ? m[1] : line;
      rendered.push(`<div class="diff-line diff-file">${esc(title)}</div>`);
    } else if (
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode')
    ) {
      rendered.push(`<div class="diff-line diff-meta">${esc(line)}</div>`);
    } else if (line.startsWith('@@')) {
      rendered.push(`<div class="diff-line diff-hunk">${esc(line)}</div>`);
    } else if (line.startsWith('+')) {
      added += 1;
      rendered.push(`<div class="diff-line diff-add">${esc(line)}</div>`);
    } else if (line.startsWith('-')) {
      removed += 1;
      rendered.push(`<div class="diff-line diff-del">${esc(line)}</div>`);
    } else {
      rendered.push(`<div class="diff-line diff-ctx">${esc(line || ' ')}</div>`);
    }
  }

  return {
    html: `<div class="diff-viewer">${rendered.join('')}</div>`,
    added,
    removed,
  };
}

function formatInlineMarkdown(escapedText: string): string {
  // Inline code first so asterisks inside code aren't formatted
  const codeSlots: string[] = [];
  let s = escapedText.replace(/`([^`]+)`/g, (_, code: string) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i: string) => codeSlots[Number(i)] || '');
  return s;
}

/**
 * Lightweight, XSS-safe Markdown renderer for Codex final reports & .collab docs.
 * All raw text is HTML-escaped before markdown tags are emitted.
 */
export function renderSafeMarkdown(raw: string): string {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inCode = false;
  let codeBuf: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const line of lines) {
    if (line.trimStart().startsWith('```')) {
      closeList();
      if (!inCode) {
        inCode = true;
        codeBuf = [];
      } else {
        out.push(`<pre class="md-code">${esc(codeBuf.join('\n'))}</pre>`);
        inCode = false;
      }
      continue;
    }

    if (inCode) {
      codeBuf.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      closeList();
      out.push('<hr />');
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      closeList();
      const level = hMatch[1].length;
      out.push(`<h${level}>${formatInlineMarkdown(esc(hMatch[2]))}</h${level}>`);
      continue;
    }

    if (trimmed.startsWith('> ')) {
      closeList();
      out.push(`<blockquote>${formatInlineMarkdown(esc(trimmed.slice(2)))}</blockquote>`);
      continue;
    }

    const taskMatch = trimmed.match(/^[-*]\s+\[([ xX])\]\s+(.+)$/);
    if (taskMatch) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      const checked = taskMatch[1].toLowerCase() === 'x';
      out.push(
        `<li class="task-item"><span class="task-box ${checked ? 'checked' : ''}">${checked ? '✓' : ''}</span><span>${formatInlineMarkdown(esc(taskMatch[2]))}</span></li>`,
      );
      continue;
    }

    const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (ulMatch) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${formatInlineMarkdown(esc(ulMatch[1]))}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${formatInlineMarkdown(esc(trimmed))}</p>`);
  }

  if (inCode) {
    out.push(`<pre class="md-code">${esc(codeBuf.join('\n'))}</pre>`);
  }
  closeList();

  return `<div class="md-view">${out.join('')}</div>`;
}

export function splitFilePath(relPath: string): { name: string; dir: string } {
  const norm = relPath.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  if (idx === -1) return { name: norm, dir: '' };
  return { name: norm.slice(idx + 1), dir: norm.slice(0, idx) };
}

export function gitStatusClass(status: string): string {
  const s = status.trim().toUpperCase();
  if (s.includes('?')) return 'st-a';
  if (s.includes('A')) return 'st-a';
  if (s.includes('D')) return 'st-d';
  if (s.includes('R')) return 'st-r';
  if (s.includes('M')) return 'st-m';
  return 'st-u';
}

export function formatCompactTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function formatPlanLabel(planType: string, accType?: string): string {
  if (accType === 'apiKey') return 'API Key';
  const map: Record<string, string> = {
    free: 'Free',
    go: 'Go',
    plus: 'Plus',
    pro: 'Pro',
    prolite: 'Pro Lite',
    promax: 'Pro Max',
    team: 'Team',
    business: 'Business',
    enterprise: 'Enterprise',
    edu: 'Edu',
    edu_plus: 'Edu Plus',
    edu_pro: 'Edu Pro',
  };
  const key = (planType || '').toLowerCase();
  return map[key] || (planType ? planType.toUpperCase() : 'ChatGPT');
}

export function formatResetTime(resetsAt: number | null | undefined): { relative: string; absolute: string } {
  if (!resetsAt) return { relative: '', absolute: '' };
  const nowSec = Math.floor(Date.now() / 1000);
  const diff = resetsAt - nowSec;
  let relative = '即将重置';
  if (diff > 60) {
    const days = Math.floor(diff / 86400);
    const hours = Math.floor((diff % 86400) / 3600);
    const mins = Math.floor((diff % 3600) / 60);
    if (days > 0) {
      relative = hours > 0 ? `${days} 天 ${hours} 小时后重置` : `${days} 天后重置`;
    } else if (hours > 0) {
      relative = mins > 0 ? `${hours} 小时 ${mins} 分钟后重置` : `${hours} 小时后重置`;
    } else {
      relative = `${mins} 分钟后重置`;
    }
  }
  const d = new Date(resetsAt * 1000);
  const pad = (v: number) => String(v).padStart(2, '0');
  const absolute = Number.isNaN(d.getTime())
    ? ''
    : `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return { relative, absolute };
}
