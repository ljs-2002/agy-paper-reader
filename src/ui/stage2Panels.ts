import {
  LintIssue,
  LlmProfilePublic,
  PaperDocument,
  PaperReviewAiJob,
  ReaderSettings,
  ReviewDisposition,
  ReviewItem,
  ReviewRunRecord,
  ReviewTemplate,
} from '../shared/types.js';
import { escHtml, renderMarkdown } from './markdown.js';

const CAT_META: Record<ReviewItem['category'], { label: string; cls: string }> = {
  summary: { label: '总结', cls: 'st-draft' },
  strength: { label: '优点', cls: 'st-answered' },
  weakness: { label: '缺点/漏洞', cls: 'st-err' },
  question: { label: '疑问', cls: 'st-pending' },
  suggestion: { label: '建议', cls: 'st-ripple' },
  score: { label: '评分', cls: 'st-answered' },
};

const DISP_LABELS: Record<ReviewDisposition, string> = {
  pending: '待处理',
  proposal_linked: '已关联提案',
  resolved: '已解决',
  wont_fix: '暂不采纳',
};

export function renderReviewsDrawerTab(params: {
  paper: PaperDocument;
  runs: ReviewRunRecord[];
  items: ReviewItem[];
  jobs: PaperReviewAiJob[];
  collapsedReviewIds: Set<string>;
  reviewFilter: 'all' | 'pending' | 'weakness';
  baseRef: string;
}): string {
  const { paper, runs, items, jobs, collapsedReviewIds, reviewFilter, baseRef } = params;
  const isWriteMode = paper.sourceType === 'latex';
  const effectiveFilter = !isWriteMode && reviewFilter === 'pending' ? 'all' : reviewFilter;

  const filteredItems = items.filter((it) => {
    if (effectiveFilter === 'pending') return it.disposition === 'pending';
    if (effectiveFilter === 'weakness') return it.category === 'weakness' || it.category === 'question';
    return true;
  });

  const anyExpanded = filteredItems.some((it) => !collapsedReviewIds.has(it.id));

  return `
    <div class="drawer-head">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
        <strong style="font-size:13px;">${isWriteMode ? `⚖ 模拟审稿 & 追踪 (${items.length})` : `⚖ 审稿辅助 (${items.length})`}</strong>
        <button class="mini-btn" data-action="open-api-settings" title="配置外部审稿 API、Code Reviewer 同步与翻译通道">⚙ API/翻译</button>
      </div>
      <div class="drawer-actions">
        <button class="mini-btn active" data-action="open-review-launcher">⚖ 外部模型审稿</button>
        <button class="mini-btn" data-action="open-paperreview-modal">🌐 PaperReview.ai</button>
        <button class="mini-btn" data-action="open-paste-review-modal">📋 粘贴审稿</button>
        ${
          filteredItems.length > 0
            ? `<button class="mini-btn" data-action="toggle-all-review-cards">${anyExpanded ? '↕ 全部折叠' : '↕ 全部展开'}</button>`
            : ''
        }
        ${isWriteMode && items.length > 0 ? `<button class="mini-btn" data-action="generate-rebuttal">📝 导 Rebuttal</button>` : ''}
        ${isWriteMode && baseRef ? `<button class="mini-btn" data-action="generate-changelog">📜 导修订日志</button>` : ''}
      </div>
    </div>

    <div class="drawer-filters">
      <button class="chip ${effectiveFilter === 'all' ? 'active' : ''}" data-action="set-review-filter" data-filter="all">全部 (${items.length})</button>
      ${
        isWriteMode
          ? `<button class="chip ${effectiveFilter === 'pending' ? 'active' : ''}" data-action="set-review-filter" data-filter="pending">待处理 (${items.filter((i) => i.disposition === 'pending').length})</button>`
          : ''
      }
      <button class="chip ${effectiveFilter === 'weakness' ? 'active' : ''}" data-action="set-review-filter" data-filter="weakness">缺点/疑问</button>
    </div>

    <div class="drawer-list">
      ${
        jobs.length > 0
          ? jobs
              .slice(0, 4)
              .map(
                (j) => `
            <div class="notice-banner notice-row ${j.status === 'done' ? 'notice-ok' : j.status === 'failed' ? 'notice-err' : 'notice-info'}" style="margin-bottom:4px;padding:6px 9px;font-size:12px;">
              <div style="min-width:0;flex:1;">
                <div><strong>PaperReview.ai</strong> <code>${escHtml(j.token.slice(0, 14))}</code> · ${j.status === 'polling' ? `⏳ 轮询中 (第 ${j.attempts} 次)` : j.status === 'done' ? '✅ 已拉取' : '⚠ 停止'}</div>
                ${j.error ? `<div style="font-size:11px;margin-top:2px;">${escHtml(j.error)}</div>` : ''}
              </div>
              ${j.status !== 'done' ? `<button class="mini-btn" data-action="check-paperreview-now" data-job-id="${escHtml(j.id)}">立即检查</button>` : ''}
            </div>
          `,
              )
              .join('')
          : ''
      }

      ${
        runs.filter((r) => r.status === 'running' || r.status === 'failed').length > 0
          ? runs
              .filter((r) => r.status === 'running' || r.status === 'failed')
              .map(
                (r) => `
            <div class="notice-banner notice-row ${r.status === 'running' ? 'notice-info' : 'notice-err'}" style="margin-bottom:4px;padding:6px 9px;font-size:12px;">
              <div style="min-width:0;flex:1;">
                <strong>${escHtml(r.title)}</strong>
                ${r.status === 'running' ? ' · ⏳ 正在由外部模型审稿...' : ` · ❌ ${escHtml(r.error || '审稿失败')}`}
              </div>
              ${r.status === 'failed' ? `<button class="mini-btn" data-action="delete-review-run" data-run-id="${escHtml(r.id)}">✕</button>` : ''}
            </div>
          `,
              )
              .join('')
          : ''
      }

      ${
        runs.filter((r) => r.status === 'done').length > 0
          ? `
        <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:4px;">
          ${runs
            .filter((r) => r.status === 'done')
            .map(
              (r) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;background:var(--surface-subtle);font-size:11.5px;">
              <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                <strong>${escHtml(r.title)}</strong>
                ${r.overallScore ? `<span class="status-pill st-answered" style="margin-left:4px;">${escHtml(r.overallScore)}</span>` : ''}
                ${r.scopeLabel ? `<span style="color:var(--text-soft);margin-left:4px;">(${escHtml(r.scopeLabel)})</span>` : ''}
              </div>
              <button class="mini-btn" data-action="delete-review-run" data-run-id="${escHtml(r.id)}" title="删除此次审稿记录">🗑</button>
            </div>
          `,
            )
            .join('')}
        </div>
      `
          : ''
      }

      ${
        filteredItems.length === 0
          ? `<div style="text-align:center;color:var(--text-soft);font-size:12.5px;padding:24px 10px;">暂无审稿意见。<br/>可点击「⚖ 外部模型审稿」模拟目标顶会审稿人，或粘贴 PaperReview.ai Token / OpenReview 意见导入。</div>`
          : filteredItems
              .map((it) => {
                const cm = CAT_META[it.category] || CAT_META.suggestion;
                const isCollapsed = collapsedReviewIds.has(it.id);
                const preview = it.content.replace(/\s+/g, ' ').slice(0, 72);
                const borderCol =
                  it.category === 'weakness'
                    ? 'var(--tag-red-fg)'
                    : it.category === 'strength'
                      ? 'var(--tag-green-fg)'
                      : it.category === 'question'
                        ? 'var(--tag-amber-fg)'
                        : 'var(--accent)';

                return `
                  <div class="note-card" data-review-item="${escHtml(it.id)}" style="border-left-color:${borderCol};">
                    <div class="note-card-top" style="cursor:pointer;user-select:none;" data-action="toggle-review-card" data-item-id="${escHtml(it.id)}">
                      <div style="display:flex;align-items:center;gap:5px;min-width:0;flex:1;">
                        <span class="status-pill ${cm.cls}">${cm.label}</span>
                        ${it.severity === 'major' ? `<span class="status-pill st-err">Major</span>` : ''}
                        <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(it.title)}</strong>
                      </div>
                      <span style="font-size:11px;color:var(--accent);flex-shrink:0;">${isCollapsed ? '展开 ▼' : '收起 ▲'}</span>
                    </div>

                    ${
                      isCollapsed
                        ? `<div style="font-size:12px;color:var(--text-soft);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(preview)}</div>`
                        : `
                      <div style="font-size:11px;color:var(--text-soft);margin-bottom:5px;display:flex;align-items:center;justify-content:space-between;gap:4px;">
                        <span>${escHtml(it.sourceLabel)}</span>
                        ${
                          it.blockId || it.sectionId
                            ? `<button class="mini-btn" data-action="jump-hl" data-target-id="${escHtml(it.blockId || it.sectionId || '')}">↗ 跳至 ${escHtml(it.blockId || it.sectionId || '')}</button>`
                            : ''
                        }
                      </div>
                      <div class="md-body" style="font-size:12.6px;margin-bottom:8px;">${renderMarkdown(it.content)}</div>
                      ${
                        isWriteMode && it.linkedProposalIds.length > 0
                          ? `<div style="font-size:11.5px;color:var(--accent);margin-bottom:6px;">🔗 已关联 ${it.linkedProposalIds.length} 份内联修改提案</div>`
                          : ''
                      }
                      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;border-top:1px solid var(--border-soft);padding-top:6px;">
                        ${
                          isWriteMode
                            ? `
                          <select class="mini-btn" data-action="change-review-disposition" data-item-id="${escHtml(it.id)}" title="处理状态追踪">
                            ${(['pending', 'proposal_linked', 'resolved', 'wont_fix'] as ReviewDisposition[])
                              .map((d) => `<option value="${d}" ${d === it.disposition ? 'selected' : ''}>${DISP_LABELS[d]}</option>`)
                              .join('')}
                          </select>
                          <div style="display:flex;gap:4px;">
                            <button class="mini-btn" data-action="copy-review-item" data-item-id="${escHtml(it.id)}">📋 复制</button>
                            <button class="mini-btn active" data-action="open-handoff-review" data-item-id="${escHtml(it.id)}">💡 附思路转交主对话修改</button>
                          </div>
                        `
                            : `
                          <button class="mini-btn" data-action="copy-review-item" data-item-id="${escHtml(it.id)}">📋 复制此条意见</button>
                        `
                        }
                      </div>
                    `
                    }
                  </div>
                `;
              })
              .join('')
      }
    </div>
  `;
}

export function renderLintDrawerTab(issues: LintIssue[], runningLint: boolean): string {
  const errCount = issues.filter((i) => i.severity === 'error').length;
  const warnCount = issues.filter((i) => i.severity === 'warning').length;
  const ruleLabels: Record<LintIssue['rule'], string> = {
    broken_ref: '断链 \\ref',
    broken_cite: '缺失 \\cite',
    inconsistent_abbrev: '缩写不统一',
    todo_marker: '草稿 TODO',
    red_draft: '残留标红',
  };

  return `
    <div class="drawer-head">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
        <strong style="font-size:13px;">🩺 LaTeX 静态体检（零 Token）</strong>
        <button class="mini-btn active" data-action="run-lint" ${runningLint ? 'disabled' : ''}>${runningLint ? '扫描中...' : '🔍 立即扫描'}</button>
      </div>
      <div style="font-size:11.5px;color:var(--text-soft);margin-top:4px;">
        检查悬空 \\ref / 缺失 \\cite / Fig.&Figure 混用 / TODO / \\textcolor{red}。
        ${issues.length > 0 ? `<strong style="color:var(--text);">${errCount} 错误 · ${warnCount} 警告</strong>` : ''}
      </div>
    </div>
    <div class="drawer-list">
      ${
        issues.length === 0
          ? `<div style="text-align:center;color:var(--text-soft);font-size:12.5px;padding:28px 10px;">点击上方「🔍 立即扫描」即可在本地毫秒级排查常见投稿硬伤。<br/>（若刚扫描完且为空，说明未发现问题！）</div>`
          : issues
              .map(
                (i) => `
            <div class="note-card" style="border-left-color:${i.severity === 'error' ? 'var(--tag-red-fg)' : 'var(--tag-amber-fg)'};">
              <div class="note-card-top">
                <div style="display:flex;align-items:center;gap:5px;">
                  <span class="status-pill ${i.severity === 'error' ? 'st-err' : 'st-pending'}">${ruleLabels[i.rule]}</span>
                  <code style="font-size:11px;">${escHtml(i.fileRelPath)}:${i.line}</code>
                </div>
                ${
                  i.blockId || i.sectionId
                    ? `<button class="mini-btn" data-action="jump-hl" data-target-id="${escHtml(i.blockId || i.sectionId || '')}">↗ 定位</button>`
                    : ''
                }
              </div>
              <div style="font-size:12.4px;margin-bottom:4px;">${escHtml(i.message)}</div>
              ${i.snippet ? `<div style="font-family:monospace;font-size:11px;background:var(--surface-subtle);padding:4px 6px;border-radius:5px;overflow-x:auto;">${escHtml(i.snippet)}</div>` : ''}
            </div>
          `,
              )
              .join('')
      }
    </div>
  `;
}

export function renderApiAndTranslationModalBody(params: {
  profiles: LlmProfilePublic[];
  codeReviewerSynced: boolean;
  codeReviewerConfigPath: string | null;
  settings: ReaderSettings;
  editingProfile?: LlmProfilePublic | null;
}): string {
  const { profiles, codeReviewerSynced, codeReviewerConfigPath, settings, editingProfile } = params;
  const ownProfiles = profiles.filter((p) => p.origin === 'paper-reader');
  const crProfiles = profiles.filter((p) => p.origin === 'code-reviewer');

  const profileOpts = (selected: string | null | undefined) =>
    [
      `<option value="">（自动选择第一个可用 Profile）</option>`,
      ...profiles.map(
        (p) =>
          `<option value="${escHtml(p.id)}" ${p.id === selected ? 'selected' : ''}>${p.origin === 'code-reviewer' ? '[CR同步] ' : ''}${escHtml(p.name)} — ${escHtml(p.model)}</option>`,
      ),
    ].join('');

  return `
    <div style="border:1px solid var(--border);border-radius:9px;padding:10px 12px;margin-bottom:12px;background:var(--surface-subtle);">
      <div style="font-weight:700;font-size:13px;margin-bottom:8px;">🌐 翻译引擎与默认模型分工（审稿与翻译独立）</div>
      <div class="form-row">
        <label>中文翻译通道（点击「🌐 译此段 / 补全中文对照」时使用）</label>
        <select id="cfgTransEngine" class="followup-input">
          <option value="agent_flash" ${settings.translationEngine === 'agent_flash' ? 'selected' : ''}>🚀 Antigravity 轻量模型（自动派发 Flash 子智能体，不占主对话）</option>
          <option value="external_api" ${settings.translationEngine === 'external_api' ? 'selected' : ''}>⚡ 外部轻量 API 直连（后台分块并发 JSON 翻译，零主对话消耗）</option>
          <option value="agent_main" ${settings.translationEngine === 'agent_main' ? 'selected' : ''}>🧠 当前主对话 Agent 直接翻译</option>
        </select>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
        <div class="form-row" style="margin-bottom:0;">
          <label>默认外部审稿 Profile（推荐强推理模型）</label>
          <select id="cfgReviewProfile" class="followup-input">${profileOpts(settings.reviewProfileId)}</select>
        </div>
        <div class="form-row" style="margin-bottom:0;">
          <label>默认外部翻译 Profile（推荐快且便宜模型）</label>
          <select id="cfgTransProfile" class="followup-input">${profileOpts(settings.translationProfileId)}</select>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;margin-top:8px;">
        <button class="icon-btn primary" data-action="save-engine-settings">保存分工配置</button>
      </div>
    </div>

    ${
      codeReviewerSynced
        ? `
      <div class="notice-banner notice-ok" style="margin-bottom:10px;font-size:12px;">
        <span>🔗 已自动免密只读同步 <strong>${crProfiles.length}</strong> 个来自 <code>code-reviewer</code> 插件的 API Profile（无需重复配置 Key！）</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;">
        ${crProfiles
          .map(
            (p) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border:1px solid var(--border);border-radius:8px;font-size:12px;">
            <div style="min-width:0;">
              <strong>${escHtml(p.name)}</strong> <span class="status-pill st-answered">Code Reviewer 同步</span>
              <div style="color:var(--text-soft);font-size:11.5px;">${escHtml(p.model)} · ${escHtml(p.protocol)} · Key: ${escHtml(p.api_key_masked || '无')}</div>
            </div>
            <button class="mini-btn" data-action="test-llm-profile" data-profile-id="${escHtml(p.id)}">🔌 测连通</button>
          </div>
        `,
          )
          .join('')}
      </div>
    `
        : `<div class="notice-banner notice-info" style="margin-bottom:10px;font-size:12px;">未在 ${escHtml(codeReviewerConfigPath || '~/.gemini/config/plugin-data/code-reviewer/config.json')} 检测到 Code Reviewer Profile，你可以在下方独立添加 API。</div>`
    }

    <div style="font-weight:700;font-size:13px;margin-bottom:6px;">🔑 Paper Reader 独立 API Profiles (${ownProfiles.length})</div>
    ${
      ownProfiles.length > 0
        ? `
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;">
        ${ownProfiles
          .map(
            (p) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border:1px solid var(--border);border-radius:8px;font-size:12px;">
            <div style="min-width:0;">
              <strong>${escHtml(p.name)}</strong>
              <div style="color:var(--text-soft);font-size:11.5px;">${escHtml(p.model)} · ${escHtml(p.protocol)} · Key: ${escHtml(p.api_key_masked || '无')}</div>
            </div>
            <div style="display:flex;gap:4px;">
              <button class="mini-btn" data-action="test-llm-profile" data-profile-id="${escHtml(p.id)}">🔌 测连通</button>
              <button class="mini-btn" data-action="edit-llm-profile" data-profile-id="${escHtml(p.id)}">✏</button>
              <button class="mini-btn dismiss" data-action="delete-llm-profile" data-profile-id="${escHtml(p.id)}">🗑</button>
            </div>
          </div>
        `,
          )
          .join('')}
      </div>
    `
        : ''
    }

    <details ${ownProfiles.length === 0 || editingProfile ? 'open' : ''} style="border:1px solid var(--border);border-radius:9px;padding:10px 12px;">
      <summary style="cursor:pointer;font-weight:700;font-size:12.5px;">${editingProfile ? `✏ 编辑 Profile: ${escHtml(editingProfile.name)}` : '+ 新增独立 API Profile（例如专用轻量翻译模型）'}</summary>
      <div style="margin-top:10px;">
        <input type="hidden" id="profId" value="${escHtml(editingProfile?.id || '')}" />
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div class="form-row">
            <label>名称</label>
            <input id="profName" class="followup-input" value="${escHtml(editingProfile?.name || '')}" placeholder="如：DeepSeek 翻译 / GPT-5 审稿" />
          </div>
          <div class="form-row">
            <label>协议</label>
            <select id="profProtocol" class="followup-input">
              <option value="openai_chat" ${(editingProfile?.protocol || 'openai_chat') === 'openai_chat' ? 'selected' : ''}>OpenAI Chat (/chat/completions)</option>
              <option value="openai_responses" ${editingProfile?.protocol === 'openai_responses' ? 'selected' : ''}>OpenAI Responses (/responses)</option>
              <option value="anthropic_messages" ${editingProfile?.protocol === 'anthropic_messages' ? 'selected' : ''}>Anthropic Messages (/messages)</option>
            </select>
          </div>
        </div>
        <div class="form-row">
          <label>Base URL</label>
          <input id="profBaseUrl" class="followup-input" value="${escHtml(editingProfile?.base_url || '')}" placeholder="例如：https://api.openai.com/v1" />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div class="form-row">
            <label>API Key${editingProfile?.has_api_key ? '（留空保持原 Key）' : ''}</label>
            <input id="profApiKey" class="followup-input" type="password" placeholder="${editingProfile?.has_api_key ? editingProfile.api_key_masked : 'sk-...'}" />
          </div>
          <div class="form-row">
            <label>模型名称</label>
            <input id="profModel" class="followup-input" value="${escHtml(editingProfile?.model || '')}" placeholder="如：gpt-4o-mini / claude-sonnet-4-5" />
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
          <div class="form-row">
            <label>推理强度</label>
            <select id="profReasoning" class="followup-input">
              ${['default', 'off', 'low', 'medium', 'high'].map((r) => `<option value="${r}" ${(editingProfile?.reasoning_effort || 'default') === r ? 'selected' : ''}>${r}</option>`).join('')}
            </select>
          </div>
          <div class="form-row">
            <label>代理模式</label>
            <select id="profProxyMode" class="followup-input">
              <option value="system" ${(editingProfile?.proxy_mode || 'system') === 'system' ? 'selected' : ''}>跟随系统代理</option>
              <option value="direct" ${editingProfile?.proxy_mode === 'direct' ? 'selected' : ''}>直连 (direct)</option>
              <option value="custom" ${editingProfile?.proxy_mode === 'custom' ? 'selected' : ''}>自定义代理</option>
            </select>
          </div>
          <div class="form-row">
            <label>自定义代理 URL</label>
            <input id="profProxyUrl" class="followup-input" value="${escHtml(editingProfile?.proxy_url || '')}" placeholder="http://127.0.0.1:7890" />
          </div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:6px;">
          <button class="icon-btn primary" data-action="submit-llm-profile">保存此 Profile</button>
        </div>
      </div>
    </details>
  `;
}

export function renderExternalReviewLauncherModalBody(params: {
  paper: PaperDocument;
  settings?: ReaderSettings;
  profiles: LlmProfilePublic[];
  venues: string[];
  templates: ReviewTemplate[];
  defaultProfileId?: string | null;
  focusChapterFile?: string | null;
}): string {
  const { paper, settings, profiles, venues, templates, defaultProfileId, focusChapterFile } = params;
  const chapters = paper.latex?.chapterFiles || [];

  const extSkillsMap = new Map<string, { name: string; skillMdPath: string }>();
  for (const s of [
    ...(settings?.skillBindings?.externalSkills || []),
    ...(paper.skillBindings?.externalSkills || []),
  ]) {
    if (!s?.name || !s?.skillMdPath) continue;
    const key = s.skillMdPath.trim().replace(/\\/g, '/').toLowerCase();
    if (!extSkillsMap.has(key)) extSkillsMap.set(key, s);
  }
  const extSkills = Array.from(extSkillsMap.values());

  return `
    ${
      profiles.length === 0
        ? `<div class="notice-banner notice-row notice-err" style="margin-bottom:10px;"><span>尚未配置外部 LLM Profile。请先前往「⚙ 设置 → API 与翻译」配置，或安装配置 Code Reviewer。</span><button class="mini-btn" data-action="open-api-settings">去设置</button></div>`
        : ''
    }
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      <div class="form-row">
        <label>外部审稿模型 Profile</label>
        <select id="revProfileSel" class="followup-input">
          ${profiles
            .map(
              (p) =>
                `<option value="${escHtml(p.id)}" ${p.id === defaultProfileId ? 'selected' : ''}>${p.origin === 'code-reviewer' ? '[CR] ' : ''}${escHtml(p.name)} (${escHtml(p.model)})</option>`,
            )
            .join('')}
        </select>
      </div>
      <div class="form-row">
        <label>目标投稿会议 / 期刊</label>
        <select id="revVenueSel" class="followup-input">
          ${venues.map((v) => `<option value="${escHtml(v)}">${escHtml(v)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-row">
      <label>自定义会议名（仅选 Custom Venue 时生效，或覆盖上方）</label>
      <input id="revCustomVenue" class="followup-input" placeholder="留空则使用上方所选会议" />
    </div>
    <div class="form-row">
      <label>审稿人风格模板</label>
      <select id="revTemplateSel" class="followup-input">
        ${templates.map((t) => `<option value="${escHtml(t.id)}">${escHtml(t.name)} (${escHtml(t.style)})${t.builtIn ? '' : ' [自定义]'}</option>`).join('')}
      </select>
    </div>
    <details style="border:1px dashed var(--border);border-radius:8px;padding:7px 10px;margin-bottom:10px;font-size:12px;">
      <summary style="cursor:pointer;font-weight:600;">+ 保存 / 管理自定义审稿风格模板</summary>
      <div style="margin-top:8px;">
        ${
          templates.some((t) => !t.builtIn)
            ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px;">
                ${templates
                  .filter((t) => !t.builtIn)
                  .map(
                    (t) => `<span class="chip">${escHtml(t.name)} <button class="mini-btn" style="padding:0 4px;margin-left:3px;" data-action="delete-review-template" data-template-id="${escHtml(t.id)}">✕</button></span>`,
                  )
                  .join('')}
              </div>`
            : ''
        }
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
          <input id="tplNameInp" class="followup-input" placeholder="模板名（如：实验质疑专家）" />
          <input id="tplStyleInp" class="followup-input" placeholder="风格标签（如：Ablation Skeptic）" />
        </div>
        <textarea id="tplPromptTa" class="note-textarea" style="min-height:60px;margin-top:6px;" placeholder="自定义 System Prompt（例如：你是一位极其挑剔的系统领域顶会审稿人，重点质疑 baseline 公平性与消融完整性...）"></textarea>
        <div style="display:flex;justify-content:flex-end;margin-top:6px;">
          <button class="mini-btn active" data-action="save-review-template">💾 保存为可复用模板</button>
        </div>
      </div>
    </details>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      <div class="form-row">
        <label>审稿范围</label>
        <select id="revScopeSel" class="followup-input">
          <option value="whole_paper" ${!focusChapterFile ? 'selected' : ''}>整篇论文</option>
          ${chapters.length > 0 ? `<option value="chapter" ${focusChapterFile ? 'selected' : ''}>指定分章 .tex 文件</option>` : ''}
          <option value="section">指定章节 (Section)</option>
        </select>
      </div>
      <div class="form-row">
        <label>指定分章 / Section（按范围生效）</label>
        <select id="revTargetSel" class="followup-input">
          ${chapters.map((c) => `<option value="ch:${escHtml(c)}" ${c === focusChapterFile ? 'selected' : ''}>[文件] ${escHtml(c)}</option>`).join('')}
          ${paper.sections.map((s) => `<option value="sec:${escHtml(s.id)}">[节] ${escHtml(s.titleEn)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-row">
      <label>额外审稿关注点（可选）</label>
      <textarea id="revExtraInstr" class="note-textarea" style="min-height:68px;" placeholder="例如：重点检查第 4 节实验对比是否充分、是否存在数据泄漏风险、数学符号前后是否一致..."></textarea>
    </div>
    ${
      paper.sourceType === 'latex'
        ? `
      <div class="notice-banner notice-row ${extSkills.length > 0 ? 'notice-info' : ''}" style="margin:8px 0 10px;padding:7px 10px;font-size:12px;">
        <div style="min-width:0;flex:1;">
          ${
            extSkills.length > 0
              ? `🧩 本次外部模型审稿将附带 <strong>${extSkills.length}</strong> 个外部审稿 Skill：${extSkills.map((s) => `<code>${escHtml(s.name)}</code>`).join('、')}`
              : `🧩 未勾选外部模型审稿 Skill（可在「⚙ 设置 → 写作 Skills」中与主 Agent 分开勾选）`
          }
        </div>
        <button class="mini-btn" data-action="open-skills">调整 Skills</button>
      </div>
      <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;margin:6px 0 12px;cursor:pointer;">
        <input type="checkbox" id="revIncludeProposals" />
        同时让外部模型给出内联 LaTeX 修改提案（默认关闭，仅做审稿批判）
      </label>
    `
        : ''
    }
    <div style="display:flex;justify-content:flex-end;gap:8px;${paper.sourceType === 'latex' ? '' : 'margin-top:10px;'}">
      <button class="icon-btn" data-action="close-generic-modal">取消</button>
      <button class="icon-btn primary" data-action="submit-external-review" ${profiles.length === 0 ? 'disabled' : ''}>🚀 开始外部模型审稿</button>
    </div>
  `;
}
