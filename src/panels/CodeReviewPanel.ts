import * as vscode from 'vscode';
import { CodeReviewService, CodeReviewReport } from '../services/CodeReviewService';

export class CodeReviewPanel {
    public static currentPanel: CodeReviewPanel | undefined;
    private readonly _panel: vscode.WebviewPanel;
    private _disposables: vscode.Disposable[] = [];
    private _cancellationTokenSource?: vscode.CancellationTokenSource;

    private constructor(panel: vscode.WebviewPanel) {
        this._panel = panel;
        this._panel.webview.html = this._buildHtml();
        this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

        this._panel.webview.onDidReceiveMessage(async (message) => {
            switch (message.type) {
                case 'runReview':
                    await this._handleRunReview();
                    break;
                case 'solveFindingWithAgent':
                    await this._handleSolveFindingWithAgent(message.finding);
                    break;
                case 'solveAllWithAgent':
                    await this._handleSolveAllWithAgent(message.category, message.findings);
                    break;
                case 'openFile':
                    await this._handleOpenFile(message.file, message.line);
                    break;
            }
        }, null, this._disposables);

        // Kick off a scan immediately so the panel is never empty on open.
        this._handleRunReview();
    }

    public static render(context: vscode.ExtensionContext) {
        if (CodeReviewPanel.currentPanel) {
            CodeReviewPanel.currentPanel._panel.reveal(vscode.ViewColumn.One);
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            'devflowCodeReview',
            'DevFlow | Code Review',
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        CodeReviewPanel.currentPanel = new CodeReviewPanel(panel);
    }

    private async _handleRunReview() {
        this._cancellationTokenSource?.cancel();
        this._cancellationTokenSource = new vscode.CancellationTokenSource();
        const token = this._cancellationTokenSource.token;

        this._post({ type: 'reviewLoading', stage: 'Starting Code Review…' });
        try {
            const report = await CodeReviewService.runWorkspaceReview((stage) => {
                this._post({ type: 'reviewLoading', stage });
            }, token);
            if (!token.isCancellationRequested) {
                this._post({ type: 'reviewLoaded', report });
            }
        } catch (error: any) {
            const message = error instanceof Error ? error.message : String(error);
            this._post({ type: 'reviewError', message });
        }
    }

    private async _handleOpenFile(file: string, line?: number) {
        if (!file) {
            return;
        }
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            return;
        }
        try {
            const uri = vscode.Uri.joinPath(folder.uri, file);
            const document = await vscode.workspace.openTextDocument(uri);
            const editor = await vscode.window.showTextDocument(document, vscode.ViewColumn.Beside);
            if (line && line > 0) {
                const position = new vscode.Position(line - 1, 0);
                editor.selection = new vscode.Selection(position, position);
                editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
            }
        } catch (error: any) {
            vscode.window.showErrorMessage(`DevFlow: could not open ${file}. ${error.message}`);
        }
    }

    private async _handleSolveFindingWithAgent(finding: any) {
        const location = finding?.file ? `${finding.file}${finding.line ? `:${finding.line}` : ''}` : 'the affected area';
        const query = `Fix the following ${finding?.category ?? ''} issue found during an automated code review.\n\nTitle: ${finding?.title}\nSeverity: ${finding?.severity}\nLocation: ${location}\nDetails: ${finding?.message}\n\nOpen the relevant file(s), apply a safe, minimal fix, and briefly explain the change.`;
        await this._openInAgentChat(query);
    }

    private async _handleSolveAllWithAgent(category: string, findings: any[]) {
        const list = (findings ?? []).slice(0, 20).map((f: any) =>
            `- [${String(f.severity).toUpperCase()}] ${f.title} (${f.file ?? 'n/a'}${f.line ? ':' + f.line : ''}): ${f.message}`
        ).join('\n');
        const query = `Fix the following ${category} findings from an automated code review, prioritizing the most severe first. Apply safe, minimal fixes and briefly explain each change.\n\n${list}`;
        await this._openInAgentChat(query);
    }

    private async _openInAgentChat(query: string) {
        try {
            await vscode.commands.executeCommand('workbench.action.chat.open', { query, mode: 'agent' });
        } catch {
            try {
                await vscode.commands.executeCommand('workbench.action.chat.open', query);
            } catch {
                await vscode.env.clipboard.writeText(query);
                vscode.window.showWarningMessage(
                    'DevFlow: could not open Copilot Chat. The prompt was copied to your clipboard instead.'
                );
            }
        }
    }

    private _post(msg: object) {
        this._panel.webview.postMessage(msg);
    }

    public dispose() {
        CodeReviewPanel.currentPanel = undefined;
        this._cancellationTokenSource?.cancel();
        this._panel.dispose();
        while (this._disposables.length) {
            this._disposables.pop()?.dispose();
        }
    }

    private _buildHtml(): string {
        return /* html */`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';"/>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    font-family: var(--vscode-font-family);
    font-size: 13px;
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    padding: 24px 32px 48px;
    max-width: 980px;
    margin: 0 auto;
  }

  .review-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
  .review-header h1 { font-size: 20px; font-weight: 700; }
  .review-header .review-sub { font-size: 12px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
  .btn-rerun { font-size: 12px; padding: 6px 14px; border-radius: 6px; border: none; background: var(--vscode-button-background); color: var(--vscode-button-foreground); cursor: pointer; }
  .btn-rerun:hover { background: var(--vscode-button-hoverBackground); }
  .btn-rerun:disabled { opacity: .6; cursor: default; }

  .review-status { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 10px 0 18px; display: flex; align-items: center; gap: 8px; }
  .spinner { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--vscode-descriptionForeground); border-top-color: transparent; animation: spin 0.8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  .review-summary { display: flex; gap: 10px; margin-bottom: 20px; flex-wrap: wrap; }
  .summary-chip { display: flex; flex-direction: column; align-items: center; background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background)); border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 10px 18px; min-width: 68px; }
  .chip-count { font-size: 22px; font-weight: 700; }
  .summary-chip span:last-child { font-size: 10px; color: var(--vscode-descriptionForeground); text-transform: uppercase; letter-spacing: .5px; margin-top: 2px; }

  .review-category { border: 1px solid var(--vscode-panel-border); border-radius: 10px; margin-bottom: 14px; overflow: hidden; }
  .category-header { display: flex; align-items: center; gap: 10px; padding: 12px 16px; cursor: pointer; background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background)); }
  .category-header .chev { margin-left: auto; transition: transform .15s; font-size: 12px; color: var(--vscode-descriptionForeground); }
  .category-header.expanded .chev { transform: rotate(180deg); }
  .cat-icon { font-size: 16px; }
  .cat-title { font-weight: 600; font-size: 13px; }
  .cat-badges { display: flex; gap: 5px; flex-wrap: wrap; margin-left: 10px; }
  .sev-badge { font-size: 10px; padding: 3px 8px; border-radius: 10px; text-transform: capitalize; white-space: nowrap; }
  .sev-badge.sev-clean { background: color-mix(in srgb, var(--vscode-charts-green, #89d185) 20%, transparent); color: var(--vscode-charts-green, #89d185); }

  .category-body { display: none; padding: 12px 16px 16px; }
  .btn-solve-all { margin-bottom: 10px; font-size: 11px; padding: 5px 12px; border-radius: 5px; border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); cursor: pointer; }
  .btn-solve-all:hover { background: var(--vscode-button-secondaryHoverBackground); }

  .finding-card { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 10px 0; border-top: 1px solid var(--vscode-panel-border); }
  .finding-card:first-of-type { border-top: none; }
  .finding-main { display: flex; gap: 10px; flex: 1; min-width: 0; }
  .sev-dot { width: 9px; height: 9px; border-radius: 50%; margin-top: 5px; flex-shrink: 0; }
  .finding-text { min-width: 0; }
  .finding-title { font-size: 12.5px; font-weight: 600; word-break: break-word; }
  .finding-message { font-size: 11.5px; color: var(--vscode-descriptionForeground); margin-top: 3px; word-break: break-word; }
  .finding-loc { font-size: 11px; color: var(--vscode-textLink-foreground); margin-top: 4px; font-family: var(--vscode-editor-font-family, monospace); cursor: pointer; }
  .finding-loc:hover { text-decoration: underline; }
  .btn-solve { flex-shrink: 0; font-size: 11px; padding: 5px 10px; border-radius: 5px; border: none; background: var(--vscode-button-background); color: var(--vscode-button-foreground); cursor: pointer; }
  .btn-solve:hover { background: var(--vscode-button-hoverBackground); }

  .review-insights { margin-top: 16px; padding: 14px 16px; border-radius: 10px; background: var(--vscode-textBlockQuote-background, var(--vscode-editorWidget-background)); border-left: 3px solid var(--vscode-textLink-foreground); }
  .review-insights h3 { font-size: 12.5px; margin: 10px 0 5px; }
  .review-insights h3:first-child { margin-top: 0; }
  .review-insights p, .review-insights pre { font-size: 12px; color: var(--vscode-descriptionForeground); white-space: pre-wrap; font-family: var(--vscode-font-family); }

  .review-errors { margin-top: 12px; }
  .review-errors pre { white-space: pre-wrap; font-size: 11.5px; color: var(--vscode-errorForeground); }

  .info-msg { color: var(--vscode-descriptionForeground); font-size: 12px; padding: 6px 0; }
  .empty-state { text-align: center; padding: 60px 20px; color: var(--vscode-descriptionForeground); }
  .empty-state .empty-icon { font-size: 32px; margin-bottom: 10px; }
</style>
</head>
<body>

<div class="review-header">
  <div>
    <h1>Code Review</h1>
    <div class="review-sub">Security &amp; risk, code quality (ESLint), and dependency vulnerabilities (npm audit)</div>
  </div>
  <button class="btn-rerun" id="btnRerun">Re-run Scan</button>
</div>

<div class="review-status" id="reviewStatus"></div>
<div id="reviewSections">
  <div class="empty-state">
    <div class="empty-icon">🔍</div>
    <div>Preparing the code review…</div>
  </div>
</div>

<script>
  const vscode = acquireVsCodeApi();
  const btnRerun = document.getElementById('btnRerun');
  const reviewStatus = document.getElementById('reviewStatus');
  const reviewSections = document.getElementById('reviewSections');

  function escHtml(str) {
    return String(str)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function escAttr(str) {
    return escHtml(str).replace(/'/g, '&#39;');
  }

  const severityColor = {
    critical: 'var(--vscode-charts-red, #f14c4c)',
    high: 'var(--vscode-charts-orange, #ff8c00)',
    medium: 'var(--vscode-charts-yellow, #cca700)',
    low: 'var(--vscode-charts-blue, #3794ff)',
    info: 'var(--vscode-descriptionForeground)'
  };

  function renderCategory(cat) {
    const findings = cat.findings || [];
    const countsBySeverity = findings.reduce((acc, f) => { acc[f.severity] = (acc[f.severity] || 0) + 1; return acc; }, {});
    const badgeHtml = ['critical','high','medium','low','info']
      .filter(sev => countsBySeverity[sev])
      .map(sev => \`<span class="sev-badge" style="background:color-mix(in srgb, \${severityColor[sev]} 20%, transparent);color:\${severityColor[sev]}">\${countsBySeverity[sev]} \${sev}</span>\`)
      .join('');

    const listHtml = findings.length
      ? findings.map(f => \`
        <div class="finding-card">
          <div class="finding-main">
            <span class="sev-dot" style="background:\${severityColor[f.severity]}"></span>
            <div class="finding-text">
              <div class="finding-title">\${escHtml(f.title)}</div>
              <div class="finding-message">\${escHtml(f.message)}</div>
              \${f.file ? \`<div class="finding-loc" data-open-file='\${escAttr(JSON.stringify({ file: f.file, line: f.line }))}'>\${escHtml(f.file)}\${f.line ? ':' + f.line : ''}</div>\` : ''}
            </div>
          </div>
          <button class="btn-solve" data-solve-finding='\${escAttr(JSON.stringify(f))}'>Solve with Agent</button>
        </div>
      \`).join('')
      : '<div class="info-msg">No findings in this category. Nice work!</div>';

    return \`
      <section class="review-category">
        <div class="category-header">
          <span class="cat-icon">\${cat.icon}</span>
          <span class="cat-title">\${cat.label}</span>
          <span class="cat-badges">\${badgeHtml || '<span class="sev-badge sev-clean">clean</span>'}</span>
          <span class="chev">▾</span>
        </div>
        <div class="category-body">
          \${findings.length ? \`<button class="btn-solve-all" data-solve-all="\${cat.key}" data-findings='\${escAttr(JSON.stringify(findings))}'>Solve all \${findings.length} with Agent</button>\` : ''}
          \${listHtml}
        </div>
      </section>\`;
  }

  function renderReviewReport(report) {
    const s = report.summary;
    const summaryHtml = \`
      <div class="review-summary">
        <div class="summary-chip"><span class="chip-count" style="color:\${severityColor.critical}">\${s.critical}</span><span>Critical</span></div>
        <div class="summary-chip"><span class="chip-count" style="color:\${severityColor.high}">\${s.high}</span><span>High</span></div>
        <div class="summary-chip"><span class="chip-count" style="color:\${severityColor.medium}">\${s.medium}</span><span>Medium</span></div>
        <div class="summary-chip"><span class="chip-count" style="color:\${severityColor.low}">\${s.low}</span><span>Low</span></div>
        <div class="summary-chip"><span class="chip-count">\${s.total}</span><span>Total</span></div>
      </div>\`;

    const categories = [
      { key: 'security', label: 'Security & Risk', icon: '🛡️', findings: report.findings.security },
      { key: 'quality', label: 'Code Review', icon: '🧩', findings: report.findings.quality },
      { key: 'dependency', label: 'Dependencies', icon: '📦', findings: report.findings.dependency }
    ];
    const categoriesHtml = categories.map(renderCategory).join('');

    const insightsHtml = \`
      <div class="review-insights">
        <h3>Risk Assessment</h3>
        <p>\${escHtml(report.insights.riskAssessment)}</p>
        <h3>Recommendations</h3>
        <pre>\${escHtml(report.insights.recommendations)}</pre>
      </div>\`;

    const errorsHtml = report.errors.length
      ? \`<div class="review-errors"><h3>Scan Warnings</h3><pre>\${escHtml(report.errors.join('\\n'))}</pre></div>\`
      : '';

    reviewSections.innerHTML = summaryHtml + categoriesHtml + insightsHtml + errorsHtml;

    reviewSections.querySelectorAll('[data-solve-finding]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const finding = JSON.parse(btn.getAttribute('data-solve-finding'));
        vscode.postMessage({ type: 'solveFindingWithAgent', finding });
      });
    });

    reviewSections.querySelectorAll('[data-solve-all]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const category = btn.getAttribute('data-solve-all');
        const findings = JSON.parse(btn.getAttribute('data-findings'));
        vscode.postMessage({ type: 'solveAllWithAgent', category, findings });
      });
    });

    reviewSections.querySelectorAll('[data-open-file]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const { file, line } = JSON.parse(el.getAttribute('data-open-file'));
        vscode.postMessage({ type: 'openFile', file, line });
      });
    });

    reviewSections.querySelectorAll('.category-header').forEach(header => {
      header.classList.add('expanded');
      header.nextElementSibling.style.display = 'block';
      header.addEventListener('click', () => {
        const body = header.nextElementSibling;
        const collapsed = body.style.display === 'none';
        body.style.display = collapsed ? 'block' : 'none';
        header.classList.toggle('expanded', collapsed);
      });
    });
  }

  btnRerun.addEventListener('click', () => {
    btnRerun.disabled = true;
    vscode.postMessage({ type: 'runReview' });
  });

  window.addEventListener('message', ({ data: msg }) => {
    switch (msg.type) {
      case 'reviewLoading':
        btnRerun.disabled = true;
        reviewStatus.style.color = '';
        reviewStatus.innerHTML = '<span class="spinner"></span><span>' + escHtml(msg.stage) + '</span>';
        break;
      case 'reviewLoaded':
        btnRerun.disabled = false;
        reviewStatus.textContent = msg.report.errors.length
          ? 'Completed with some scan warnings.'
          : 'Completed';
        renderReviewReport(msg.report);
        break;
      case 'reviewError':
        btnRerun.disabled = false;
        reviewStatus.textContent = 'Code Review failed';
        reviewStatus.style.color = 'var(--vscode-errorForeground)';
        reviewSections.innerHTML = \`<div class="info-msg">\${escHtml(msg.message)}</div>\`;
        break;
    }
  });
</script>
</body>
</html>`;
    }
}
