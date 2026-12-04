import * as vscode from 'vscode';
import { GroqService } from '../services/GroqService';
import { GitDiffService } from '../services/GitDiffService';
import { PrImpactAnalysisResult } from '../types/prImpact';

export class PrImpactPanel {
    public static currentPanel: PrImpactPanel | undefined;
    private readonly _panel: vscode.WebviewPanel;
    private _disposables: vscode.Disposable[] = [];
    private _targetBaseBranch?: string;
    private _isLoading = false;
    private _lastResult?: PrImpactAnalysisResult;
    private _lastError?: string;

    private constructor(panel: vscode.WebviewPanel, targetBaseBranch?: string) {
        this._panel = panel;
        this._targetBaseBranch = targetBaseBranch;

        this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

        this._panel.webview.onDidReceiveMessage(
            async (message) => {
                switch (message.type) {
                    case 'runAnalysis':
                        await this.runAnalysis(message.targetBaseBranch || this._targetBaseBranch);
                        break;
                    case 'dismiss':
                        this._panel.dispose();
                        break;
                    case 'openEnvFile':
                        await this.openEnvFile();
                        break;
                    case 'copySummary':
                        await this.copySummaryToClipboard();
                        break;
                }
            },
            null,
            this._disposables
        );

        this._update();
        // Trigger initial analysis
        this.runAnalysis(this._targetBaseBranch);
    }

    public static render(context: vscode.ExtensionContext, targetBaseBranch?: string) {
        if (PrImpactPanel.currentPanel) {
            PrImpactPanel.currentPanel._panel.reveal(vscode.ViewColumn.Beside);
            PrImpactPanel.currentPanel.runAnalysis(targetBaseBranch);
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            'prImpactAnalyzer',
            '🛡 PR Impact Analysis',
            vscode.ViewColumn.Beside,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        PrImpactPanel.currentPanel = new PrImpactPanel(panel, targetBaseBranch);
    }

    public async runAnalysis(targetBaseBranch?: string) {
        if (targetBaseBranch) {
            this._targetBaseBranch = targetBaseBranch;
        }

        this._isLoading = true;
        this._lastError = undefined;
        this._panel.webview.postMessage({ type: 'analysisLoading' });

        try {
            // Check for API key before running
            const apiKey = await GroqService.validateApiKeyOrPrompt();
            if (!apiKey) {
                this._isLoading = false;
                this._lastError = 'Groq API Key Missing. Add GROQ_API_KEY to your .env file to enable PR Impact Analysis.';
                this._panel.webview.postMessage({
                    type: 'analysisError',
                    error: this._lastError,
                    isMissingKey: true
                });
                return;
            }

            const { diff, stats } = await GitDiffService.collectDiff(this._targetBaseBranch);
            const result = await GroqService.analyzeGitDiff(diff);
            result.diffStats = stats;

            this._lastResult = result;
            this._isLoading = false;
            this._panel.webview.postMessage({ type: 'analysisLoaded', result });
        } catch (error: any) {
            this._isLoading = false;
            const errorMsg = error instanceof Error ? error.message : String(error);
            this._lastError = errorMsg;
            this._panel.webview.postMessage({
                type: 'analysisError',
                error: errorMsg,
                isMissingKey: errorMsg.includes('API Key')
            });

            vscode.window.showErrorMessage(
                '⚠ Analysis Failed: Unable to analyze git changes using Groq. Please review manually or try again.',
                'Retry'
            ).then((choice) => {
                if (choice === 'Retry') {
                    this.runAnalysis(this._targetBaseBranch);
                }
            });
        }
    }

    private async openEnvFile() {
        await GroqService.ensureEnvFile();
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (workspaceFolders && workspaceFolders.length > 0) {
            const envUri = vscode.Uri.joinPath(workspaceFolders[0].uri, '.env');
            try {
                const doc = await vscode.workspace.openTextDocument(envUri);
                await vscode.window.showTextDocument(doc);
            } catch (err) {
                vscode.window.showErrorMessage('Could not open .env file.');
            }
        }
    }

    private async copySummaryToClipboard() {
        if (!this._lastResult) {
            return;
        }
        const r = this._lastResult;
        const text = [
            `🛡 PR Impact Analysis (Confidence: ${r.confidenceScore}%)`,
            `Status: ${r.mergeStatus}`,
            `Summary: ${r.explanation || ''}`,
            '',
            r.newFeatures.length > 0 ? `✅ New Features:\n${r.newFeatures.map(f => `- ${f.title}: ${f.description}`).join('\n')}` : '',
            r.criticalChanges.length > 0 ? `⚠ Critical Logic Changes:\n${r.criticalChanges.map(c => `- [${c.severity}] ${c.title}: ${c.impact}`).join('\n')}` : '',
            r.productionRisks.length > 0 ? `🔥 Production Risks:\n${r.productionRisks.map(p => `- [${p.severity}] ${p.title}: ${p.reason}`).join('\n')}` : '',
            r.brokenFlows.length > 0 ? `🚨 Possible Broken Flows:\n${r.brokenFlows.map(b => `- ${b.flow}: ${b.reason}`).join('\n')}` : '',
            r.mustTest.length > 0 ? `🧪 Must Test Checklist:\n${r.mustTest.map(t => `- [ ] ${t}`).join('\n')}` : ''
        ].filter(Boolean).join('\n\n');

        await vscode.env.clipboard.writeText(text);
        vscode.window.showInformationMessage('PR Impact Analysis summary copied to clipboard.');
    }

    public dispose() {
        PrImpactPanel.currentPanel = undefined;
        this._panel.dispose();
        while (this._disposables.length) {
            const disposable = this._disposables.pop();
            if (disposable) {
                disposable.dispose();
            }
        }
    }

    private _update() {
        this._panel.webview.html = PrImpactPanel.getWebviewContent();
    }

    public static getWebviewContent(): string {
        return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';"/>
<title>PR Impact Analysis</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  :root {
    --bg-main: #0B1120;
    --bg-card: #0F172A;
    --bg-card-sub: #1E293B;
    --border-color: #334155;
    --text-main: #F8FAFC;
    --text-muted: #94A3B8;
    --text-dim: #64748B;
    --accent-blue: #38BDF8;
    --accent-purple: #A855F7;
    --severity-high: #EF4444;
    --severity-high-bg: rgba(239, 68, 68, 0.15);
    --severity-high-border: rgba(239, 68, 68, 0.4);
    --severity-med: #F59E0B;
    --severity-med-bg: rgba(245, 158, 11, 0.15);
    --severity-med-border: rgba(245, 158, 11, 0.4);
    --status-safe: #10B981;
    --status-safe-bg: rgba(16, 185, 129, 0.15);
    --status-safe-border: rgba(16, 185, 129, 0.4);
    --radius-lg: 16px;
    --radius-md: 10px;
    --radius-sm: 6px;
    --shadow-floating: 0 25px 50px -12px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255, 255, 255, 0.08);
  }

  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13px;
    line-height: 1.5;
    color: var(--text-main);
    background: var(--bg-main);
    padding: 20px;
    min-height: 100vh;
    display: flex;
    justify-content: center;
    align-items: flex-start;
  }

  /* ── Main Container (Floating Panel) ── */
  .pr-impact-panel {
    width: 100%;
    max-width: 480px;
    background: var(--bg-card);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-floating);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    animation: slideInRight 0.35s cubic-bezier(0.16, 1, 0.3, 1), fadeIn 0.3s ease;
    position: relative;
  }

  @keyframes slideInRight {
    from {
      transform: translateX(40px);
      opacity: 0;
    }
    to {
      transform: translateX(0);
      opacity: 1;
    }
  }

  @keyframes fadeIn {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  /* ── Header ── */
  .panel-header {
    padding: 16px 20px;
    background: linear-gradient(180deg, rgba(30, 41, 59, 0.7) 0%, rgba(15, 23, 42, 0.9) 100%);
    border-bottom: 1px solid var(--border-color);
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .header-left {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .header-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .panel-title {
    font-size: 15px;
    font-weight: 700;
    letter-spacing: -0.2px;
    color: var(--text-main);
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .shield-icon {
    font-size: 16px;
  }

  .confidence-pill {
    background: rgba(56, 189, 248, 0.12);
    border: 1px solid rgba(56, 189, 248, 0.3);
    color: var(--accent-blue);
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 12px;
    letter-spacing: 0.2px;
  }

  .panel-subtitle {
    font-size: 12px;
    color: var(--text-muted);
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .icon-btn {
    background: transparent;
    border: 1px solid transparent;
    color: var(--text-muted);
    border-radius: var(--radius-sm);
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .icon-btn:hover {
    background: var(--bg-card-sub);
    border-color: var(--border-color);
    color: var(--text-main);
  }

  /* ── Panel Body ── */
  .panel-body {
    padding: 18px 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    max-height: calc(100vh - 120px);
    overflow-y: auto;
  }

  /* Custom Scrollbar */
  .panel-body::-webkit-scrollbar {
    width: 6px;
  }
  .panel-body::-webkit-scrollbar-track {
    background: transparent;
  }
  .panel-body::-webkit-scrollbar-thumb {
    background: #334155;
    border-radius: 3px;
  }

  /* ── Sections ── */
  .analysis-section {
    background: var(--bg-card-sub);
    border: 1px solid rgba(51, 65, 85, 0.7);
    border-radius: var(--radius-md);
    overflow: hidden;
    transition: border-color 0.2s ease;
  }

  .analysis-section:hover {
    border-color: rgba(100, 116, 139, 0.7);
  }

  .section-header {
    padding: 10px 14px;
    background: rgba(15, 23, 42, 0.5);
    border-bottom: 1px solid rgba(51, 65, 85, 0.5);
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--text-muted);
  }

  .section-title {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--text-main);
  }

  .section-content {
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  /* ── Item Cards ── */
  .item-card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    background: rgba(15, 23, 42, 0.4);
    border: 1px solid rgba(51, 65, 85, 0.4);
  }

  .item-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .item-title {
    font-weight: 600;
    font-size: 13px;
    color: #F1F5F9;
  }

  .item-desc {
    font-size: 12px;
    color: #94A3B8;
    line-height: 1.45;
  }

  /* ── Badges ── */
  .badge-severity {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 4px;
    letter-spacing: 0.3px;
    text-transform: uppercase;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .badge-severity.HIGH {
    background: var(--severity-high-bg);
    border: 1px solid var(--severity-high-border);
    color: var(--severity-high);
  }

  .badge-severity.MEDIUM {
    background: var(--severity-med-bg);
    border: 1px solid var(--severity-med-border);
    color: var(--severity-med);
  }

  /* ── Broken Flows ── */
  .flow-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: 12px;
    line-height: 1.4;
  }

  .flow-bullet {
    color: #EF4444;
    font-size: 14px;
    line-height: 1;
    margin-top: 2px;
  }

  .flow-text strong {
    color: #F8FAFC;
  }

  .flow-text span {
    color: #94A3B8;
  }

  /* ── Checklist ── */
  .checklist {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .checklist-item {
    display: flex;
    align-items: center;
    gap: 10px;
    cursor: pointer;
    user-select: none;
    font-size: 12px;
    color: #E2E8F0;
    transition: color 0.15s ease;
  }

  .checklist-item input[type="checkbox"] {
    appearance: none;
    -webkit-appearance: none;
    width: 16px;
    height: 16px;
    border: 1.5px solid #475569;
    border-radius: 4px;
    background: #0F172A;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.15s ease;
    flex-shrink: 0;
  }

  .checklist-item input[type="checkbox"]:checked {
    background: #10B981;
    border-color: #10B981;
  }

  .checklist-item input[type="checkbox"]:checked::after {
    content: "✓";
    font-size: 11px;
    color: white;
    font-weight: 700;
  }

  .checklist-item.checked {
    color: #64748B;
    text-decoration: line-through;
  }

  /* ── Final Status Banner ── */
  .status-banner {
    padding: 16px;
    border-radius: var(--radius-md);
    display: flex;
    flex-direction: column;
    gap: 8px;
    border: 1px solid;
    margin-top: 4px;
  }

  .status-banner.SAFE {
    background: linear-gradient(135deg, rgba(16, 185, 129, 0.18) 0%, rgba(15, 23, 42, 0.8) 100%);
    border-color: var(--status-safe-border);
  }

  .status-banner.REVIEW_REQUIRED {
    background: linear-gradient(135deg, rgba(245, 158, 11, 0.18) 0%, rgba(15, 23, 42, 0.8) 100%);
    border-color: var(--severity-med-border);
  }

  .status-banner.HIGH_RISK {
    background: linear-gradient(135deg, rgba(239, 68, 68, 0.22) 0%, rgba(15, 23, 42, 0.9) 100%);
    border-color: var(--severity-high-border);
  }

  .banner-badge-title {
    font-size: 15px;
    font-weight: 800;
    letter-spacing: 0.3px;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .SAFE .banner-badge-title { color: #34D399; }
  .REVIEW_REQUIRED .banner-badge-title { color: #FBBF24; }
  .HIGH_RISK .banner-badge-title { color: #F87171; }

  .banner-explanation {
    font-size: 12px;
    color: #CBD5E1;
    line-height: 1.5;
  }

  /* ── No Impact Box ── */
  .no-impact-box {
    padding: 24px 20px;
    background: rgba(16, 185, 129, 0.08);
    border: 1px solid rgba(16, 185, 129, 0.3);
    border-radius: var(--radius-md);
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
  }

  .no-impact-title {
    font-size: 14px;
    font-weight: 700;
    color: #34D399;
  }

  .no-impact-desc {
    font-size: 12px;
    color: #94A3B8;
  }

  /* ── Skeleton Loading ── */
  .skeleton-container {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 20px 0;
  }

  .loading-header {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 8px;
    margin-bottom: 10px;
  }

  .loading-spinner {
    width: 32px;
    height: 32px;
    border: 3px solid rgba(56, 189, 248, 0.2);
    border-top-color: var(--accent-blue);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  .loading-title {
    font-size: 14px;
    font-weight: 700;
    color: var(--text-main);
  }

  .loading-sub {
    font-size: 12px;
    color: var(--text-muted);
  }

  .skeleton-bar {
    height: 16px;
    background: linear-gradient(90deg, #1E293B 25%, #334155 50%, #1E293B 75%);
    background-size: 200% 100%;
    animation: shimmer 1.5s infinite;
    border-radius: 4px;
  }

  @keyframes shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }

  .skeleton-card {
    height: 60px;
    background: #1E293B;
    border-radius: var(--radius-sm);
    border: 1px solid #334155;
  }

  /* ── Error Box ── */
  .error-box {
    padding: 20px;
    background: rgba(239, 68, 68, 0.1);
    border: 1px solid rgba(239, 68, 68, 0.3);
    border-radius: var(--radius-md);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 12px;
  }

  .error-title {
    font-size: 14px;
    font-weight: 700;
    color: #F87171;
  }

  .error-msg {
    font-size: 12px;
    color: #CBD5E1;
    line-height: 1.45;
  }

  .btn-primary {
    background: #2563EB;
    color: white;
    border: none;
    border-radius: var(--radius-sm);
    padding: 8px 16px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .btn-primary:hover {
    background: #1D4ED8;
  }

  .btn-secondary {
    background: #334155;
    color: var(--text-main);
    border: 1px solid #475569;
    border-radius: var(--radius-sm);
    padding: 8px 16px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .btn-secondary:hover {
    background: #475569;
  }

  .btn-row {
    display: flex;
    gap: 8px;
    margin-top: 4px;
  }

  .hidden {
    display: none !important;
  }
</style>
</head>
<body>

<div class="pr-impact-panel" id="mainPanel">
  <!-- Header -->
  <div class="panel-header">
    <div class="header-left">
      <div class="header-title-row">
        <span class="panel-title"><span class="shield-icon">🛡</span> PR Impact Analysis</span>
        <span class="confidence-pill" id="confidenceBadge">Confidence: --%</span>
      </div>
      <div class="panel-subtitle">AI detected production-impacting changes.</div>
    </div>
    <div class="header-actions">
      <button class="icon-btn" id="btnCopy" title="Copy Summary to Clipboard">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
      </button>
      <button class="icon-btn" id="btnRefresh" title="Re-analyze Git Diff">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
      </button>
    </div>
  </div>

  <!-- Body -->
  <div class="panel-body">
    <!-- Loading View -->
    <div id="loadingView" class="skeleton-container">
      <div class="loading-header">
        <div class="loading-spinner"></div>
        <div class="loading-title">🔍 Analyzing Git Diff...</div>
        <div class="loading-sub">Detecting production risks and functionality changes...</div>
      </div>
      <div class="skeleton-bar" style="width: 70%;"></div>
      <div class="skeleton-card"></div>
      <div class="skeleton-bar" style="width: 50%;"></div>
      <div class="skeleton-card"></div>
      <div class="skeleton-card"></div>
    </div>

    <!-- Error View -->
    <div id="errorView" class="error-box hidden">
      <div class="error-title" id="errorTitle">⚠ Analysis Failed</div>
      <div class="error-msg" id="errorMessage">Unable to analyze git changes using Groq. Please review manually or try again.</div>
      <div class="btn-row">
        <button class="btn-primary" id="btnRetry">Retry Analysis</button>
        <button class="btn-secondary hidden" id="btnOpenEnv">Configure .env</button>
      </div>
    </div>

    <!-- No Impact View -->
    <div id="noImpactView" class="no-impact-box hidden">
      <div class="no-impact-title">✅ No Production Impact Detected</div>
      <div class="no-impact-desc">No significant functionality or business logic changes found.</div>
    </div>

    <!-- Results View -->
    <div id="resultsView" class="hidden" style="display: flex; flex-direction: column; gap: 14px;">
      
      <!-- Section 1: New Features -->
      <div class="analysis-section" id="sectionNewFeatures">
        <div class="section-header">
          <span class="section-title">✅ New Features Added</span>
        </div>
        <div class="section-content" id="newFeaturesList"></div>
      </div>

      <!-- Section 2: Critical Logic Changes -->
      <div class="analysis-section" id="sectionCriticalChanges">
        <div class="section-header">
          <span class="section-title">⚠ Critical Logic Changes</span>
        </div>
        <div class="section-content" id="criticalChangesList"></div>
      </div>

      <!-- Section 3: Production Risks -->
      <div class="analysis-section" id="sectionProductionRisks">
        <div class="section-header">
          <span class="section-title">🔥 Production Risks</span>
        </div>
        <div class="section-content" id="productionRisksList"></div>
      </div>

      <!-- Section 4: Broken Flows -->
      <div class="analysis-section" id="sectionBrokenFlows">
        <div class="section-header">
          <span class="section-title">🚨 Possible Broken Flows</span>
        </div>
        <div class="section-content" id="brokenFlowsList"></div>
      </div>

      <!-- Section 5: Test Checklist -->
      <div class="analysis-section" id="sectionTestChecklist">
        <div class="section-header">
          <span class="section-title">🧪 Must Test Before Merge</span>
        </div>
        <div class="section-content">
          <div class="checklist" id="mustTestChecklist"></div>
        </div>
      </div>

      <!-- Final Status Banner -->
      <div class="status-banner" id="statusBanner">
        <div class="banner-badge-title" id="statusBannerTitle">✅ SAFE TO MERGE</div>
        <div class="banner-explanation" id="statusBannerExplanation">Changes are validated and safe to merge into target branch.</div>
      </div>

    </div>
  </div>
</div>

<script>
  const vscode = acquireVsCodeApi();

  const loadingView = document.getElementById('loadingView');
  const errorView = document.getElementById('errorView');
  const errorTitle = document.getElementById('errorTitle');
  const errorMessage = document.getElementById('errorMessage');
  const btnRetry = document.getElementById('btnRetry');
  const btnOpenEnv = document.getElementById('btnOpenEnv');
  const noImpactView = document.getElementById('noImpactView');
  const resultsView = document.getElementById('resultsView');
  const confidenceBadge = document.getElementById('confidenceBadge');
  const btnCopy = document.getElementById('btnCopy');
  const btnRefresh = document.getElementById('btnRefresh');

  const sectionNewFeatures = document.getElementById('sectionNewFeatures');
  const newFeaturesList = document.getElementById('newFeaturesList');
  const sectionCriticalChanges = document.getElementById('sectionCriticalChanges');
  const criticalChangesList = document.getElementById('criticalChangesList');
  const sectionProductionRisks = document.getElementById('sectionProductionRisks');
  const productionRisksList = document.getElementById('productionRisksList');
  const sectionBrokenFlows = document.getElementById('sectionBrokenFlows');
  const brokenFlowsList = document.getElementById('brokenFlowsList');
  const sectionTestChecklist = document.getElementById('sectionTestChecklist');
  const mustTestChecklist = document.getElementById('mustTestChecklist');
  const statusBanner = document.getElementById('statusBanner');
  const statusBannerTitle = document.getElementById('statusBannerTitle');
  const statusBannerExplanation = document.getElementById('statusBannerExplanation');

  function showLoading() {
    loadingView.classList.remove('hidden');
    errorView.classList.add('hidden');
    noImpactView.classList.add('hidden');
    resultsView.classList.add('hidden');
    confidenceBadge.textContent = 'Confidence: --%';
  }

  function showError(msg, isMissingKey) {
    loadingView.classList.add('hidden');
    noImpactView.classList.add('hidden');
    resultsView.classList.add('hidden');
    errorView.classList.remove('hidden');

    if (isMissingKey) {
      errorTitle.textContent = '⚠ Groq API Key Missing';
      errorMessage.textContent = 'Add GROQ_API_KEY to your .env file to enable PR Impact Analysis.';
      btnOpenEnv.classList.remove('hidden');
    } else {
      errorTitle.textContent = '⚠ Analysis Failed';
      errorMessage.textContent = msg || 'Unable to analyze git changes using Groq. Please review manually or try again.';
      btnOpenEnv.classList.add('hidden');
    }
  }

  function renderResult(result) {
    loadingView.classList.add('hidden');
    errorView.classList.add('hidden');

    confidenceBadge.textContent = 'Confidence: ' + (result.confidenceScore || 92) + '%';

    // No-noise rule check
    if (result.hasNoProductionImpact) {
      noImpactView.classList.remove('hidden');
      resultsView.classList.add('hidden');
      return;
    }

    noImpactView.classList.add('hidden');
    resultsView.classList.remove('hidden');

    // Section 1: New Features
    if (result.newFeatures && result.newFeatures.length > 0) {
      sectionNewFeatures.classList.remove('hidden');
      newFeaturesList.innerHTML = result.newFeatures.map(f => \`
        <div class="item-card">
          <div class="item-title">\${escapeHtml(f.title)}</div>
          \${f.description ? \`<div class="item-desc">\${escapeHtml(f.description)}</div>\` : ''}
        </div>
      \`).join('');
    } else {
      sectionNewFeatures.classList.add('hidden');
    }

    // Section 2: Critical Logic Changes
    if (result.criticalChanges && result.criticalChanges.length > 0) {
      sectionCriticalChanges.classList.remove('hidden');
      criticalChangesList.innerHTML = result.criticalChanges.map(c => \`
        <div class="item-card">
          <div class="item-card-header">
            <span class="item-title">\${escapeHtml(c.title)}</span>
            <span class="badge-severity \${c.severity}">\${c.severity}</span>
          </div>
          \${c.impact ? \`<div class="item-desc">\${escapeHtml(c.impact)}</div>\` : ''}
        </div>
      \`).join('');
    } else {
      sectionCriticalChanges.classList.add('hidden');
    }

    // Section 3: Production Risks
    if (result.productionRisks && result.productionRisks.length > 0) {
      sectionProductionRisks.classList.remove('hidden');
      productionRisksList.innerHTML = result.productionRisks.map(p => \`
        <div class="item-card">
          <div class="item-card-header">
            <span class="item-title">\${escapeHtml(p.title)}</span>
            <span class="badge-severity \${p.severity}">\${p.severity}</span>
          </div>
          \${p.reason ? \`<div class="item-desc">\${escapeHtml(p.reason)}</div>\` : ''}
        </div>
      \`).join('');
    } else {
      sectionProductionRisks.classList.add('hidden');
    }

    // Section 4: Broken Flows
    if (result.brokenFlows && result.brokenFlows.length > 0) {
      sectionBrokenFlows.classList.remove('hidden');
      brokenFlowsList.innerHTML = result.brokenFlows.map(b => \`
        <div class="flow-item">
          <span class="flow-bullet">•</span>
          <div class="flow-text">
            <strong>\${escapeHtml(b.flow)}</strong>\${b.reason ? \`: <span>\${escapeHtml(b.reason)}</span>\` : ''}
          </div>
        </div>
      \`).join('');
    } else {
      sectionBrokenFlows.classList.add('hidden');
    }

    // Section 5: Test Checklist
    if (result.mustTest && result.mustTest.length > 0) {
      sectionTestChecklist.classList.remove('hidden');
      mustTestChecklist.innerHTML = result.mustTest.map((item, idx) => \`
        <label class="checklist-item" id="checkItem_\${idx}">
          <input type="checkbox" onchange="toggleItem(\${idx})"/>
          <span>\${escapeHtml(item)}</span>
        </label>
      \`).join('');
    } else {
      sectionTestChecklist.classList.add('hidden');
    }

    // Final Status Banner
    const status = result.mergeStatus || 'SAFE';
    statusBanner.className = 'status-banner ' + status;
    if (status === 'HIGH_RISK') {
      statusBannerTitle.innerHTML = '🚫 HIGH RISK';
    } else if (status === 'REVIEW_REQUIRED') {
      statusBannerTitle.innerHTML = '⚠ REVIEW REQUIRED';
    } else {
      statusBannerTitle.innerHTML = '✅ SAFE TO MERGE';
    }

    statusBannerExplanation.textContent = result.explanation || 'No high risk production changes detected.';
  }

  function toggleItem(idx) {
    const el = document.getElementById('checkItem_' + idx);
    if (el) {
      el.classList.toggle('checked');
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  btnRetry.addEventListener('click', () => {
    showLoading();
    vscode.postMessage({ type: 'runAnalysis' });
  });

  btnOpenEnv.addEventListener('click', () => {
    vscode.postMessage({ type: 'openEnvFile' });
  });

  btnCopy.addEventListener('click', () => {
    vscode.postMessage({ type: 'copySummary' });
  });

  btnRefresh.addEventListener('click', () => {
    showLoading();
    vscode.postMessage({ type: 'runAnalysis' });
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'analysisLoading':
        showLoading();
        break;
      case 'analysisLoaded':
        renderResult(msg.result);
        break;
      case 'analysisError':
        showError(msg.error, msg.isMissingKey);
        break;
    }
  });
</script>

</body>
</html>`;
    }
}
