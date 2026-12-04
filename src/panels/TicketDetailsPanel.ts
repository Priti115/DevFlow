import * as vscode from 'vscode';
import * as path from 'path';
import { Ticket } from '../types/ticket';
import { DiscoveryResult, FileDiscoveryService, DiscoveredFile } from '../services/FileDiscoveryService';
import { CopilotService } from '../services/CopilotService';
import { ChangeApplyService } from '../services/ChangeApplyService';
import { GitService } from '../services/GitService';
import { BranchSessionService } from '../services/BranchSessionService';
import { PullRequestResult, PullRequestService } from '../services/PullRequestService';
import { GroqService } from '../services/GroqService';
import { GitDiffService } from '../services/GitDiffService';
import { PrImpactAnalysisResult } from '../types/prImpact';

export class TicketDetailsPanel {
    public static currentPanel: TicketDetailsPanel | undefined;
    private readonly _panel: vscode.WebviewPanel;
    private _disposables: vscode.Disposable[] = [];
    private _ticket: Ticket;
    private _cancellationTokenSource?: vscode.CancellationTokenSource;
    private _lastContextPackage: any;
    private _lastDiscoveryResult?: DiscoveryResult;
    private _lastPrImpactResult?: PrImpactAnalysisResult;
    private readonly _context: vscode.ExtensionContext;

    private constructor(panel: vscode.WebviewPanel, ticket: Ticket, context: vscode.ExtensionContext) {
        this._panel = panel;
        this._ticket = ticket;
        this._context = context;
        this._update();
        this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

        this._panel.webview.onDidReceiveMessage(
            async (message) => {
                switch (message.type) {
                    case 'findRelevantFiles':
                        await this._handleFindRelevantFiles();
                        break;
                    case 'loadBranches':
                        await this._handleLoadBranches();
                        break;
                    case 'loadBranchSession':
                        await this._handleLoadBranchSession();
                        break;
                    case 'continueWorking':
                        await this._handleContinueWorking(message.branch);
                        break;
                    case 'createNewBranch':
                        this._panel.webview.postMessage({ type: 'newBranchMode' });
                        break;
                    case 'startWork':
                        await this._handleStartWork(message.baseBranch, message.workingBranch);
                        break;
                    case 'navigateMethod':
                        await this._handleNavigateMethod(message.file, message.line);
                        break;
                    case 'solveWithAgent':
                        await this._handleSolveWithAgent(message.relevantFiles);
                        break;
                    case 'confirmStartAgent':
                        await this._handleStartAgent();
                        break;
                    case 'applyChanges':
                        await this._handleApplyChanges(message.content);
                        break;
                    case 'reviewChanges':
                        await this._handleReviewChanges(message.content);
                        break;
                    case 'openInCopilotChat':
                        await this._handleOpenInCopilotChat();
                        break;
                    case 'loadPullRequestBranches':
                        await this._handleLoadPullRequestBranches();
                        break;
                    case 'createPullRequest':
                        await this._handleCreatePullRequest(message);
                        break;
                    case 'analyzePrImpact':
                        await this._handleAnalyzePrImpact(message.targetBranch);
                        break;
                    case 'openEnvFile':
                        await this._handleOpenEnvFile();
                        break;
                    case 'copyPrImpactSummary':
                        await this._handleCopyPrImpactSummary();
                        break;
                    case 'cancelAgent':
                        if (this._cancellationTokenSource) {
                            this._cancellationTokenSource.cancel();
                        }
                        break;
                }
            },
            null,
            this._disposables
        );
    }

    public static render(ticket: Ticket, context: vscode.ExtensionContext) {
        if (TicketDetailsPanel.currentPanel) {
            TicketDetailsPanel.currentPanel._panel.dispose();
        }

        const panel = vscode.window.createWebviewPanel(
            'ticketDetails',
            `DevFlow | Ticket #${ticket.id}`,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        TicketDetailsPanel.currentPanel = new TicketDetailsPanel(panel, ticket, context);
    }

    private async _handleLoadBranches() {
        try {
            const branches = await GitService.getBranches();
            this._panel.webview.postMessage({ type: 'branchesLoaded', branches });
        } catch (error: any) {
            this._panel.webview.postMessage({ type: 'branchError', message: error.message });
        }
    }

    private async _handleLoadBranchSession() {
        try {
            const session = await BranchSessionService.getSession(this._ticket.id);
            this._panel.webview.postMessage({ type: 'sessionLoaded', session });
            if (session?.workingBranch || session?.branchName) {
                this._panel.webview.postMessage({
                    type: 'branchSessionLoaded',
                    branch: session.workingBranch || session.branchName
                });
            }
        } catch (error: any) {
            this._panel.webview.postMessage({ type: 'branchSessionError', message: error.message });
        }
    }

    private async _handleContinueWorking(branch: string) {
        try {
            await GitService.checkoutBranch(branch);
            await BranchSessionService.saveSession(this._ticket.id, {
                workingBranch: branch,
                branchReady: true
            });
            this._panel.webview.postMessage({
                type: 'workReady',
                baseBranch: branch,
                workingBranch: branch
            });
        } catch (error: any) {
            this._panel.webview.postMessage({ type: 'branchError', message: error.message });
        }
    }

    private async _handleStartWork(baseBranch: string, workingBranch: string) {
        if (!baseBranch || !workingBranch.trim()) {
            this._panel.webview.postMessage({ type: 'branchError', message: 'Select a base branch and enter a new branch name.' });
            return;
        }

        try {
            await GitService.startWork(baseBranch, workingBranch.trim());
            await BranchSessionService.saveSession(this._ticket.id, {
                workingBranch: workingBranch.trim(),
                baseBranch,
                branchReady: true
            });
            this._panel.webview.postMessage({
                type: 'workReady',
                baseBranch,
                workingBranch: workingBranch.trim()
            });
        } catch (error: any) {
            this._panel.webview.postMessage({ type: 'branchError', message: error.message });
        }
    }

    private async _handleFindRelevantFiles() {
        try {
            this._panel.webview.postMessage({ type: 'discoveringFiles' });
            const discovery = await FileDiscoveryService.findRelevantFiles(this._ticket);
            this._lastDiscoveryResult = discovery;
            await BranchSessionService.saveSession(this._ticket.id, {
                discoveredFiles: discovery.files,
                discoveryReasoning: discovery.reasoning
            });
            this._panel.webview.postMessage({
                type: 'filesDiscovered',
                files: discovery.files,
                reasoning: discovery.reasoning
            });
        } catch (error: any) {
            vscode.window.showErrorMessage(`Error finding relevant files: ${error.message}`);
            this._panel.webview.postMessage({ type: 'discoveryError', message: error.message });
        }
    }

    private async _handleNavigateMethod(file: string, line: number) {
        try {
            const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
            const editor = await vscode.window.showTextDocument(document, vscode.ViewColumn.One);
            const position = new vscode.Position(Math.max(0, line - 1), 0);
            editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
            editor.selection = new vscode.Selection(position, position);
        } catch (error: any) {
            vscode.window.showErrorMessage(`DevFlow: could not open method location. ${error.message}`);
        }
    }

    private async _handleLoadPullRequestBranches() {
        try {
            const [sourceBranch, branches] = await Promise.all([
                PullRequestService.getCurrentBranch(),
                PullRequestService.getAvailableTargetBranches()
            ]);
            this._panel.webview.postMessage({ type: 'pullRequestBranchesLoaded', sourceBranch, branches });
        } catch (error: any) {
            this._panel.webview.postMessage({ type: 'pullRequestError', message: error.message });
        }
    }

    private async _handleCreatePullRequest(message: any) {
        try {
            // Also trigger impact analysis in parallel if not done yet
            this._handleAnalyzePrImpact(message.targetBranch);

            const result = await vscode.commands.executeCommand<PullRequestResult>('devflow.createPullRequest', {
                ticket: this._ticket,
                input: {
                    sourceBranch: message.sourceBranch,
                    targetBranch: message.targetBranch,
                    title: message.title,
                    description: message.description
                }
            });
            if (result?.url) {
                await BranchSessionService.saveSession(this._ticket.id, {
                    prUrl: result.url
                });
            }
            this._panel.webview.postMessage({ type: 'pullRequestCreated', result });
            vscode.window.showInformationMessage(
                result?.url ? `Pull request created: ${result.url}` : 'Pull request created successfully.'
            );
        } catch (error: any) {
            this._panel.webview.postMessage({ type: 'pullRequestError', message: error.message });
            vscode.window.showErrorMessage(`DevFlow: ${error.message}`);
        }
    }

    private async _handleAnalyzePrImpact(targetBranch?: string) {
        this._panel.webview.postMessage({ type: 'prImpactLoading' });

        try {
            const apiKey = await GroqService.validateApiKeyOrPrompt();
            if (!apiKey) {
                this._panel.webview.postMessage({
                    type: 'prImpactError',
                    message: 'Groq API Key Missing. Add GROQ_API_KEY to your .env file to enable PR Impact Analysis.',
                    isMissingKey: true
                });
                return;
            }

            const { diff, stats } = await GitDiffService.collectDiff(targetBranch);
            const result = await GroqService.analyzeGitDiff(diff);
            result.diffStats = stats;
            this._lastPrImpactResult = result;

            this._panel.webview.postMessage({
                type: 'prImpactLoaded',
                result
            });
        } catch (error: any) {
            const message = error instanceof Error ? error.message : String(error);
            this._panel.webview.postMessage({
                type: 'prImpactError',
                message,
                isMissingKey: message.includes('API Key')
            });

            vscode.window.showErrorMessage(
                '⚠ Analysis Failed: Unable to analyze git changes using Groq. Please review manually or try again.',
                'Retry'
            ).then((choice) => {
                if (choice === 'Retry') {
                    this._handleAnalyzePrImpact(targetBranch);
                }
            });
        }
    }

    private async _handleOpenEnvFile() {
        await GroqService.ensureEnvFile();
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (workspaceFolders && workspaceFolders.length > 0) {
            const envUri = vscode.Uri.file(path.join(workspaceFolders[0].uri.fsPath, '.env'));
            try {
                const doc = await vscode.workspace.openTextDocument(envUri);
                await vscode.window.showTextDocument(doc);
            } catch {
                vscode.window.showErrorMessage('Could not open .env file.');
            }
        }
    }

    private async _handleCopyPrImpactSummary() {
        if (!this._lastPrImpactResult) {
            return;
        }
        const r = this._lastPrImpactResult;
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

    private async _handleSolveWithAgent(relevantFiles: DiscoveredFile[]) {
        try {
            this._panel.webview.postMessage({ type: 'preparingContext' });
            
            // Read file contents for the selected relevant files
            const filesWithContents = await Promise.all(
                relevantFiles.map(async (f: any) => {
                    try {
                        const content = await vscode.workspace.fs.readFile(vscode.Uri.file(f.path));
                        return {
                            ...f,
                            content: Buffer.from(content).toString('utf-8')
                        };
                    } catch (err) {
                        return { ...f, content: 'Error reading file' };
                    }
                })
            );

            this._lastContextPackage = {
                ticket: {
                    id: this._ticket.id,
                    title: this._ticket.title,
                    description: this._ticket.description,
                },
                relevantFiles: filesWithContents,
                symbols: this._lastDiscoveryResult?.symbols ?? relevantFiles.flatMap((file) => file.matchedSymbols),
                methods: this._lastDiscoveryResult?.methods ?? relevantFiles.flatMap((file) => file.relevantMethods),
                reasoning: this._lastDiscoveryResult?.reasoning ?? []
            };

            await BranchSessionService.saveSession(this._ticket.id, {
                agentPayload: this._lastContextPackage
            });

            this._panel.webview.postMessage({ type: 'contextPrepared', payload: this._lastContextPackage });
        } catch (error: any) {
            vscode.window.showErrorMessage(`Error preparing context: ${error.message}`);
        }
    }

    private async _handleStartAgent() {
        if (!this._lastContextPackage) {
            const session = await BranchSessionService.getSession(this._ticket.id);
            if (session?.agentPayload) {
                this._lastContextPackage = session.agentPayload;
            } else {
                return;
            }
        }

        this._cancellationTokenSource = new vscode.CancellationTokenSource();
        this._panel.webview.postMessage({ type: 'agentStarted' });

        let fullOutput = '';
        try {
            await CopilotService.executeTicket(
                this._lastContextPackage,
                (chunk) => {
                    fullOutput += chunk;
                    this._panel.webview.postMessage({ type: 'agentChunk', chunk });
                },
                this._cancellationTokenSource.token
            );
            await BranchSessionService.saveSession(this._ticket.id, {
                agentOutput: fullOutput,
                agentCompleted: true
            });
            this._panel.webview.postMessage({ type: 'agentCompleted' });
        } catch (error: any) {
            if (fullOutput) {
                await BranchSessionService.saveSession(this._ticket.id, {
                    agentOutput: fullOutput,
                    agentCompleted: false
                });
            }
            vscode.window.showErrorMessage(`Agent error: ${error.message}`);
            this._panel.webview.postMessage({ type: 'agentError', message: error.message });
        }
    }

    private async _handleApplyChanges(content: string) {
        try {
            const edits = await ChangeApplyService.parseEdits(content ?? '');
            if (edits.length === 0) {
                vscode.window.showWarningMessage(
                    'DevFlow: the agent response contained no file blocks to apply. Re-run the agent, or use "Continue in Copilot Chat".'
                );
                return;
            }

            await ChangeApplyService.apply(edits);
            const appliedFiles = edits.map(e => e.relativePath);
            await BranchSessionService.saveSession(this._ticket.id, {
                appliedFiles
            });
            this._panel.webview.postMessage({
                type: 'changesApplied',
                files: appliedFiles
            });

            const choice = await vscode.window.showInformationMessage(
                `DevFlow applied changes to ${edits.length} file(s). Changed lines are highlighted in green.`,
                'Keep',
                'Undo All'
            );
            if (choice === 'Undo All') {
                await ChangeApplyService.undoLast();
            } else if (choice === 'Keep') {
                ChangeApplyService.clearHighlights();
            }
        } catch (error: any) {
            vscode.window.showErrorMessage(`DevFlow: failed to apply changes. ${error.message}`);
        }
    }

    private async _handleReviewChanges(content: string) {
        try {
            const edits = await ChangeApplyService.parseEdits(content ?? '');
            if (edits.length === 0) {
                vscode.window.showWarningMessage('DevFlow: the agent response contained no file blocks to review.');
                return;
            }
            await ChangeApplyService.review(edits);
        } catch (error: any) {
            vscode.window.showErrorMessage(`DevFlow: failed to open the diff view. ${error.message}`);
        }
    }

    private async _handleOpenInCopilotChat() {
        if (!this._lastContextPackage) {
            const session = await BranchSessionService.getSession(this._ticket.id);
            if (session?.agentPayload) {
                this._lastContextPackage = session.agentPayload;
            }
        }
        const contextPackage = this._lastContextPackage ?? {
            ticket: { id: this._ticket.id, title: this._ticket.title, description: this._ticket.description },
            relevantFiles: []
        };
        const query = CopilotService.buildChatPrompt(contextPackage);

        try {
            await vscode.commands.executeCommand('workbench.action.chat.open', {
                query,
                mode: 'agent'
            });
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

    public dispose() {
        TicketDetailsPanel.currentPanel = undefined;
        this._panel.dispose();
        while (this._disposables.length) {
            const disposable = this._disposables.pop();
            if (disposable) {
                disposable.dispose();
            }
        }
    }

    private _update() {
        const webview = this._panel.webview;
        webview.html = this._getHtmlForWebview();
    }

    private _getHtmlForWebview() {
        const t = this._ticket;
        return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';"/>
    <title>DevFlow | Ticket #${t.id}</title>
    <style>
        *, *::before, *::after { box-sizing: border-box; }

        body {
            font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif);
            color: var(--vscode-foreground);
            background-color: var(--vscode-editor-background);
            padding: 20px;
            display: flex;
            flex-direction: column;
            gap: 20px;
            position: relative;
        }
        h1, h2, h3 { color: var(--vscode-editor-foreground); margin: 0; }
        .header {
            display: flex;
            flex-direction: column;
            gap: 8px;
            border-bottom: 1px solid var(--vscode-panel-border);
            padding-bottom: 20px;
        }
        .header-top-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            flex-wrap: wrap;
        }
        .meta { display: flex; gap: 20px; font-size: 13px; color: var(--vscode-descriptionForeground); align-items: center; }
        .badge { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); padding: 2px 8px; border-radius: 12px; font-size: 11px; }
        
        .section {
            background: var(--vscode-sideBar-background);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 6px;
            padding: 16px;
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        
        button {
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            padding: 8px 16px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 13px;
            align-self: flex-start;
            font-weight: 500;
            transition: all 0.15s ease;
        }
        button:hover { background: var(--vscode-button-hoverBackground); }
        button:disabled { opacity: 0.5; cursor: not-allowed; }

        .btn-ai-impact {
            background: linear-gradient(135deg, #3B82F6 0%, #8B5CF6 100%);
            color: white;
            box-shadow: 0 4px 12px rgba(59, 130, 246, 0.3);
            border-radius: 6px;
            display: inline-flex;
            align-items: center;
            gap: 6px;
        }
        .btn-ai-impact:hover {
            opacity: 0.95;
            box-shadow: 0 6px 16px rgba(59, 130, 246, 0.45);
        }

        select, input, textarea {
            color: var(--vscode-input-foreground);
            background: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            padding: 6px 8px;
            border-radius: 3px;
            font-size: 13px;
        }
        textarea { min-height: 130px; resize: vertical; font-family: var(--vscode-font-family); line-height: 1.45; }
        label { display: flex; flex-direction: column; gap: 6px; font-weight: 600; }

        #newBranchForm {
            display: flex;
            flex-direction: column;
            gap: 12px;
        }

        .branch-actions {
            margin-top: 16px;
        }

        .branch-actions button {
            min-width: 120px;
        }
        
        .file-list { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; }
        .file-item { display: flex; justify-content: space-between; padding: 8px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); border-radius: 4px; }
        .file-path { font-family: var(--vscode-editor-font-family); font-size: 12px; }
        .file-match { font-size: 12px; font-weight: bold; color: var(--vscode-charts-green); }
        .method-list { margin: 4px 0 0 16px; font-size: 12px; }
        .method-link { color: var(--vscode-textLink-foreground); cursor: pointer; }
        .reason-list { margin: 4px 0 0 16px; font-size: 12px; color: var(--vscode-descriptionForeground); }

        .pr-form {
            display: flex;
            flex-direction: column;
            gap: 12px;
        }

        .pr-form select, .pr-form input, .pr-form textarea {
            width: 100%;
        }

        .pr-actions {
            margin-top: 8px;
            display: flex;
            gap: 10px;
            align-items: center;
            flex-wrap: wrap;
        }
        
        pre { background: var(--vscode-editor-background); padding: 10px; border-radius: 4px; overflow: auto; font-family: var(--vscode-editor-font-family); font-size: 12px; border: 1px solid var(--vscode-panel-border); }
        .hidden { display: none !important; }

        /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
           FLOATING AI REVIEW PANEL (Top Right)
        ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
        .floating-pr-panel {
            position: fixed;
            top: 20px;
            right: 20px;
            width: 460px;
            max-width: calc(100vw - 40px);
            background: #0F172A;
            border: 1px solid #334155;
            border-radius: 16px;
            box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255, 255, 255, 0.08);
            z-index: 10000;
            overflow: hidden;
            display: flex;
            flex-direction: column;
            color: #F8FAFC;
            animation: slideInFromRight 0.35s cubic-bezier(0.16, 1, 0.3, 1), fadeIn 0.3s ease;
            backdrop-filter: blur(12px);
        }

        @keyframes slideInFromRight {
            from { transform: translateX(60px); opacity: 0; }
            to { transform: translateX(0); opacity: 1; }
        }

        @keyframes fadeIn {
            from { opacity: 0; }
            to { opacity: 1; }
        }

        .floating-header {
            padding: 14px 18px;
            background: linear-gradient(180deg, rgba(30, 41, 59, 0.8) 0%, rgba(15, 23, 42, 0.95) 100%);
            border-bottom: 1px solid #334155;
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 10px;
        }

        .header-title-block {
            display: flex;
            flex-direction: column;
            gap: 2px;
        }

        .header-title-line {
            display: flex;
            align-items: center;
            gap: 8px;
        }

        .ai-title {
            font-size: 14px;
            font-weight: 700;
            color: #F8FAFC;
            display: flex;
            align-items: center;
            gap: 6px;
        }

        .conf-badge {
            background: rgba(56, 189, 248, 0.15);
            border: 1px solid rgba(56, 189, 248, 0.4);
            color: #38BDF8;
            font-size: 11px;
            font-weight: 600;
            padding: 1px 7px;
            border-radius: 10px;
        }

        .ai-sub {
            font-size: 11px;
            color: #94A3B8;
        }

        .header-controls {
            display: flex;
            align-items: center;
            gap: 4px;
        }

        .ctrl-btn {
            background: transparent;
            border: 1px solid transparent;
            color: #94A3B8;
            border-radius: 4px;
            width: 26px;
            height: 26px;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            padding: 0;
            transition: all 0.15s ease;
        }

        .ctrl-btn:hover {
            background: #1E293B;
            border-color: #334155;
            color: #F8FAFC;
        }

        .floating-body {
            padding: 16px 18px;
            display: flex;
            flex-direction: column;
            gap: 14px;
            max-height: calc(85vh - 70px);
            overflow-y: auto;
        }

        .floating-body::-webkit-scrollbar {
            width: 5px;
        }
        .floating-body::-webkit-scrollbar-track {
            background: transparent;
        }
        .floating-body::-webkit-scrollbar-thumb {
            background: #334155;
            border-radius: 3px;
        }

        .ai-card-section {
            background: #1E293B;
            border: 1px solid #334155;
            border-radius: 10px;
            overflow: hidden;
        }

        .ai-card-head {
            padding: 8px 12px;
            background: rgba(15, 23, 42, 0.6);
            border-bottom: 1px solid #334155;
            font-size: 11px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.5px;
            color: #94A3B8;
            display: flex;
            align-items: center;
            justify-content: space-between;
        }

        .ai-card-content {
            padding: 10px 12px;
            display: flex;
            flex-direction: column;
            gap: 8px;
        }

        .impact-item {
            background: rgba(15, 23, 42, 0.4);
            border: 1px solid rgba(51, 65, 85, 0.5);
            border-radius: 6px;
            padding: 8px 10px;
            display: flex;
            flex-direction: column;
            gap: 3px;
        }

        .impact-item-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
        }

        .impact-item-title {
            font-size: 12px;
            font-weight: 600;
            color: #F1F5F9;
        }

        .impact-item-desc {
            font-size: 11px;
            color: #94A3B8;
            line-height: 1.4;
        }

        .badge-pill {
            font-size: 10px;
            font-weight: 700;
            padding: 1px 6px;
            border-radius: 4px;
            letter-spacing: 0.3px;
            text-transform: uppercase;
            flex-shrink: 0;
        }

        .badge-pill.HIGH {
            background: rgba(239, 68, 68, 0.15);
            border: 1px solid rgba(239, 68, 68, 0.4);
            color: #EF4444;
        }

        .badge-pill.MEDIUM {
            background: rgba(245, 158, 11, 0.15);
            border: 1px solid rgba(245, 158, 11, 0.4);
            color: #F59E0B;
        }

        .flow-row {
            display: flex;
            align-items: flex-start;
            gap: 6px;
            font-size: 11px;
            line-height: 1.4;
        }

        .flow-dot {
            color: #EF4444;
            font-size: 13px;
            margin-top: 1px;
        }

        .flow-name {
            font-weight: 600;
            color: #F8FAFC;
        }

        .flow-reason {
            color: #94A3B8;
        }

        .ai-checklist {
            display: flex;
            flex-direction: column;
            gap: 6px;
        }

        .ai-check-label {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 11px;
            color: #E2E8F0;
            cursor: pointer;
            user-select: none;
        }

        .ai-check-label input[type="checkbox"] {
            appearance: none;
            -webkit-appearance: none;
            width: 14px;
            height: 14px;
            border: 1.5px solid #475569;
            border-radius: 3px;
            background: #0F172A;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
        }

        .ai-check-label input[type="checkbox"]:checked {
            background: #10B981;
            border-color: #10B981;
        }

        .ai-check-label input[type="checkbox"]:checked::after {
            content: "✓";
            font-size: 10px;
            color: white;
            font-weight: 700;
        }

        .ai-check-label.checked {
            text-decoration: line-through;
            color: #64748B;
        }

        /* ── Final Status Banner ── */
        .merge-banner {
            padding: 14px;
            border-radius: 10px;
            display: flex;
            flex-direction: column;
            gap: 6px;
            border: 1px solid;
        }

        .merge-banner.SAFE {
            background: linear-gradient(135deg, rgba(16, 185, 129, 0.18) 0%, rgba(15, 23, 42, 0.8) 100%);
            border-color: rgba(16, 185, 129, 0.4);
        }

        .merge-banner.REVIEW_REQUIRED {
            background: linear-gradient(135deg, rgba(245, 158, 11, 0.18) 0%, rgba(15, 23, 42, 0.8) 100%);
            border-color: rgba(245, 158, 11, 0.4);
        }

        .merge-banner.HIGH_RISK {
            background: linear-gradient(135deg, rgba(239, 68, 68, 0.22) 0%, rgba(15, 23, 42, 0.9) 100%);
            border-color: rgba(239, 68, 68, 0.4);
        }

        .banner-title {
            font-size: 13px;
            font-weight: 800;
            letter-spacing: 0.3px;
            display: flex;
            align-items: center;
            gap: 6px;
        }

        .SAFE .banner-title { color: #34D399; }
        .REVIEW_REQUIRED .banner-title { color: #FBBF24; }
        .HIGH_RISK .banner-title { color: #F87171; }

        .banner-exp {
            font-size: 11px;
            color: #CBD5E1;
            line-height: 1.45;
        }

        .no-impact-alert {
            padding: 20px;
            background: rgba(16, 185, 129, 0.1);
            border: 1px solid rgba(16, 185, 129, 0.3);
            border-radius: 10px;
            text-align: center;
            display: flex;
            flex-direction: column;
            gap: 6px;
        }

        .no-impact-h {
            font-size: 13px;
            font-weight: 700;
            color: #34D399;
        }

        .no-impact-p {
            font-size: 11px;
            color: #94A3B8;
        }

        /* ── Skeleton ── */
        .skel-loader {
            display: flex;
            flex-direction: column;
            align-items: center;
            text-align: center;
            gap: 8px;
            padding: 16px 0;
        }

        .skel-spin {
            width: 28px;
            height: 28px;
            border: 3px solid rgba(56, 189, 248, 0.2);
            border-top-color: #38BDF8;
            border-radius: 50%;
            animation: spin 0.8s linear infinite;
        }

        @keyframes spin { to { transform: rotate(360deg); } }

        .skel-title { font-size: 13px; font-weight: 700; color: #F8FAFC; }
        .skel-sub { font-size: 11px; color: #94A3B8; }

        .skel-line {
            width: 100%;
            height: 14px;
            background: linear-gradient(90deg, #1E293B 25%, #334155 50%, #1E293B 75%);
            background-size: 200% 100%;
            animation: shimmer 1.5s infinite;
            border-radius: 4px;
            margin-top: 4px;
        }

        @keyframes shimmer {
            0% { background-position: 200% 0; }
            100% { background-position: -200% 0; }
        }

        .error-card {
            padding: 16px;
            background: rgba(239, 68, 68, 0.12);
            border: 1px solid rgba(239, 68, 68, 0.35);
            border-radius: 10px;
            text-align: center;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 10px;
        }

        .error-card-title {
            font-size: 13px;
            font-weight: 700;
            color: #F87171;
        }

        .error-card-text {
            font-size: 11px;
            color: #CBD5E1;
            line-height: 1.4;
        }

        .btn-retry {
            background: #2563EB;
            color: white;
            border: none;
            padding: 6px 14px;
            border-radius: 4px;
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
        }

        .btn-env {
            background: #334155;
            color: #F8FAFC;
            border: 1px solid #475569;
            padding: 6px 12px;
            border-radius: 4px;
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
        }
    </style>
</head>
<body>

    <!-- Floating PR Impact Analyzer Panel -->
    <div class="floating-pr-panel hidden" id="floatingPrImpactPanel">
        <div class="floating-header">
            <div class="header-title-block">
                <div class="header-title-line">
                    <span class="ai-title">🛡 PR Impact Analysis</span>
                    <span class="conf-badge" id="aiConfidenceBadge">Confidence: --%</span>
                </div>
                <div class="ai-sub">AI detected production-impacting changes.</div>
            </div>
            <div class="header-controls">
                <button class="ctrl-btn" id="btnAiCopy" title="Copy Analysis Summary">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                </button>
                <button class="ctrl-btn" id="btnAiRefresh" title="Re-analyze Git Changes">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
                </button>
                <button class="ctrl-btn" id="btnAiDismiss" title="Dismiss Panel">✕</button>
            </div>
        </div>

        <div class="floating-body">
            <!-- Loading -->
            <div class="skel-loader" id="aiLoadingView">
                <div class="skel-spin"></div>
                <div class="skel-title">🔍 Analyzing Git Diff...</div>
                <div class="skel-sub">Detecting production risks and functionality changes...</div>
                <div class="skel-line" style="width: 80%;"></div>
                <div class="skel-line" style="width: 60%;"></div>
                <div class="skel-line" style="width: 70%;"></div>
            </div>

            <!-- Error -->
            <div class="error-card hidden" id="aiErrorView">
                <div class="error-card-title" id="aiErrorTitle">⚠ Analysis Failed</div>
                <div class="error-card-text" id="aiErrorMessage">Unable to analyze git changes using Groq. Please review manually or try again.</div>
                <div style="display: flex; gap: 6px; margin-top: 4px;">
                    <button class="btn-retry" id="btnAiRetry">Retry</button>
                    <button class="btn-env hidden" id="btnAiOpenEnv">Open .env</button>
                </div>
            </div>

            <!-- No Impact -->
            <div class="no-impact-alert hidden" id="aiNoImpactView">
                <div class="no-impact-h">✅ No Production Impact Detected</div>
                <div class="no-impact-p">No significant functionality or business logic changes found.</div>
            </div>

            <!-- Results -->
            <div id="aiResultsView" class="hidden" style="display: flex; flex-direction: column; gap: 12px;">
                <!-- Section 1: New Features -->
                <div class="ai-card-section" id="aiSecNewFeatures">
                    <div class="ai-card-head">✅ New Features Added</div>
                    <div class="ai-card-content" id="aiListNewFeatures"></div>
                </div>

                <!-- Section 2: Critical Logic Changes -->
                <div class="ai-card-section" id="aiSecCritical">
                    <div class="ai-card-head">⚠ Critical Logic Changes</div>
                    <div class="ai-card-content" id="aiListCritical"></div>
                </div>

                <!-- Section 3: Production Risks -->
                <div class="ai-card-section" id="aiSecRisks">
                    <div class="ai-card-head">🔥 Production Risks</div>
                    <div class="ai-card-content" id="aiListRisks"></div>
                </div>

                <!-- Section 4: Broken Flows -->
                <div class="ai-card-section" id="aiSecFlows">
                    <div class="ai-card-head">🚨 Possible Broken Flows</div>
                    <div class="ai-card-content" id="aiListFlows"></div>
                </div>

                <!-- Section 5: Test Checklist -->
                <div class="ai-card-section" id="aiSecChecklist">
                    <div class="ai-card-head">🧪 Must Test Before Merge</div>
                    <div class="ai-card-content">
                        <div class="ai-checklist" id="aiListChecklist"></div>
                    </div>
                </div>

                <!-- Final Status Banner -->
                <div class="merge-banner" id="aiMergeBanner">
                    <div class="banner-title" id="aiMergeTitle">✅ SAFE TO MERGE</div>
                    <div class="banner-exp" id="aiMergeExp"></div>
                </div>
            </div>
        </div>
    </div>

    <!-- Ticket Details Header -->
    <div class="header">
        <div class="header-top-row">
            <h1>#${t.id} ${this._escapeHtml(t.title)}</h1>
        </div>
        <div class="meta">
            <span><strong>Assigned To:</strong> ${this._escapeHtml(t.assignedTo)}</span>
            <span><strong>Created:</strong> ${new Date(t.createdDate).toLocaleString()}</span>
            <span class="badge">${this._escapeHtml(t.state)}</span>
        </div>
        <div style="margin-top: 10px; line-height: 1.5;">
            ${t.description}
        </div>
    </div>

    <!-- 1. Branch Setup -->
    <div class="section">
        <h2>1. Branch Setup</h2>
        <div id="existingBranch" class="hidden">
            <strong>Current Working Branch:</strong> <span id="currentBranch"></span>
            <div style="display: flex; gap: 8px; margin-top: 8px;">
                <button id="btnContinueWorking">Continue Working</button>
                <button id="btnCreateNewBranch">Create New Branch</button>
            </div>
        </div>
        <div id="newBranchForm">
            <label>Base Branch
                <select id="baseBranch">
                    <option value="">Loading branches...</option>
                </select>
            </label>

            <label>New Branch Name
                <input id="workingBranch" type="text" value="feature-${t.id}-${this._slugify(t.title)}" />
            </label>

            <div class="branch-actions">
                <button id="btnStartWork" disabled>
                    Start Work
                </button>
            </div>
        </div>
        <div id="branchStatus" style="color: var(--vscode-descriptionForeground);">Loading local branches...</div>
    </div>

    <!-- 2. Context Discovery -->
    <div class="section">
        <h2>2. Context Discovery</h2>
        <p>Find relevant files in the workspace based on the ticket details.</p>
        <button id="btnFindFiles" disabled>Find Relevant Files</button>
        <div id="discoveryStatus" class="hidden" style="color: var(--vscode-descriptionForeground); font-style: italic;">Searching...</div>
        <div id="fileResults" class="file-list hidden"></div>
    </div>

    <!-- 3. Agent Execution -->
    <div class="section">
        <h2>3. Agent Execution</h2>
        <p>Prepare the context package with the discovered files and ticket details for the AI Agent.</p>
        <button id="btnSolve" disabled>Start With Agent</button>
        <div id="agentStatus" class="hidden" style="color: var(--vscode-descriptionForeground); font-style: italic;">Preparing context...</div>
        
        <div id="agentPayloadContainer" class="hidden">
            <h3 style="margin-bottom: 8px; font-size: 13px;">Prepared Context Payload:</h3>
            <pre id="agentPayload"></pre>
            <div style="margin-top: 10px; display: flex; gap: 10px;">
                <button id="btnConfirmAgent" style="background: var(--vscode-charts-green); color: white;">Confirm & Start Agent</button>
            </div>
        </div>

        <div id="agentOutputContainer" class="hidden" style="margin-top: 15px; border-top: 1px solid var(--vscode-panel-border); padding-top: 15px;">
            <h3>Agent Output</h3>
            <div id="streamingStatus" style="font-weight: bold; margin-bottom: 10px;">Status: Running...</div>
            <pre id="agentOutput" style="white-space: pre-wrap; word-wrap: break-word; min-height: 100px;"></pre>
            <div id="agentActions" class="hidden" style="margin-top: 10px; display: flex; gap: 10px; flex-wrap: wrap;">
                <button id="btnReviewChanges">Review Changes</button>
                <button id="btnApplyChanges" style="background: var(--vscode-charts-blue); color: white;">Apply Changes</button>
                <button id="btnCopilotChat" style="background: transparent; color: var(--vscode-textLink-foreground); border: 1px solid var(--vscode-panel-border);">Continue in Copilot Chat</button>
            </div>
            <div id="applyResult" class="hidden" style="margin-top: 10px; font-size: 12px; color: var(--vscode-charts-green);"></div>
        </div>
    </div>

    <!-- 4. Pull Request & Impact Analysis -->
    <div class="section">
        <h2>4. Pull Request & Impact Analysis</h2>
        <div class="pr-form">
        <label>Source Branch
            <input id="prSourceBranch" type="text" readonly placeholder="Loading current branch..." />
        </label>
        <label>Target Branch
            <select id="prTargetBranch">
                <option value="">Loading branches...</option>
            </select>
        </label>
        <label>PR Title
            <input id="prTitle" type="text" value="${this._escapeHtml(`Fix #${t.id}: ${t.title}`)}" />
        </label>
        <label>PR Description
            <textarea id="prDescription" rows="5">${this._escapeHtml(this._prDescription())}</textarea>
        </label>
        <div class="pr-actions">
            <button id="btnRaisePr" disabled>Raise PR</button>
            <button id="btnAnalyzePr" class="btn-ai-impact" type="button">🛡 PR Impact</button>
        </div>
        </div>
        <div id="prStatus" style="color: var(--vscode-descriptionForeground);">Start work, then analyze changes or create a pull request when ready.</div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();
        
        const btnFindFiles = document.getElementById('btnFindFiles');
        const discoveryStatus = document.getElementById('discoveryStatus');
        const fileResults = document.getElementById('fileResults');
        const baseBranch = document.getElementById('baseBranch');
        const workingBranch = document.getElementById('workingBranch');
        const btnStartWork = document.getElementById('btnStartWork');
        const branchStatus = document.getElementById('branchStatus');
        const existingBranch = document.getElementById('existingBranch');
        const currentBranch = document.getElementById('currentBranch');
        const newBranchForm = document.getElementById('newBranchForm');
        const btnContinueWorking = document.getElementById('btnContinueWorking');
        const btnCreateNewBranch = document.getElementById('btnCreateNewBranch');
        
        const btnSolve = document.getElementById('btnSolve');
        const agentStatus = document.getElementById('agentStatus');
        const agentPayloadContainer = document.getElementById('agentPayloadContainer');
        const agentPayload = document.getElementById('agentPayload');
        
        const btnConfirmAgent = document.getElementById('btnConfirmAgent');
        const agentOutputContainer = document.getElementById('agentOutputContainer');
        const streamingStatus = document.getElementById('streamingStatus');
        const agentOutput = document.getElementById('agentOutput');
        const agentActions = document.getElementById('agentActions');
        const btnReviewChanges = document.getElementById('btnReviewChanges');
        const btnApplyChanges = document.getElementById('btnApplyChanges');
        const btnCopilotChat = document.getElementById('btnCopilotChat');
        const applyResult = document.getElementById('applyResult');
        const prSourceBranch = document.getElementById('prSourceBranch');
        const prTargetBranch = document.getElementById('prTargetBranch');
        const prTitle = document.getElementById('prTitle');
        const prDescription = document.getElementById('prDescription');
        const btnRaisePr = document.getElementById('btnRaisePr');
        const btnAnalyzePr = document.getElementById('btnAnalyzePr');
        const prStatus = document.getElementById('prStatus');

        // Floating PR Impact UI elements
        const floatingPrImpactPanel = document.getElementById('floatingPrImpactPanel');
        const aiConfidenceBadge = document.getElementById('aiConfidenceBadge');
        const aiLoadingView = document.getElementById('aiLoadingView');
        const aiErrorView = document.getElementById('aiErrorView');
        const aiErrorTitle = document.getElementById('aiErrorTitle');
        const aiErrorMessage = document.getElementById('aiErrorMessage');
        const btnAiRetry = document.getElementById('btnAiRetry');
        const btnAiOpenEnv = document.getElementById('btnAiOpenEnv');
        const aiNoImpactView = document.getElementById('aiNoImpactView');
        const aiResultsView = document.getElementById('aiResultsView');
        const btnAiCopy = document.getElementById('btnAiCopy');
        const btnAiRefresh = document.getElementById('btnAiRefresh');
        const btnAiDismiss = document.getElementById('btnAiDismiss');

        const aiSecNewFeatures = document.getElementById('aiSecNewFeatures');
        const aiListNewFeatures = document.getElementById('aiListNewFeatures');
        const aiSecCritical = document.getElementById('aiSecCritical');
        const aiListCritical = document.getElementById('aiListCritical');
        const aiSecRisks = document.getElementById('aiSecRisks');
        const aiListRisks = document.getElementById('aiListRisks');
        const aiSecFlows = document.getElementById('aiSecFlows');
        const aiListFlows = document.getElementById('aiListFlows');
        const aiSecChecklist = document.getElementById('aiSecChecklist');
        const aiListChecklist = document.getElementById('aiListChecklist');
        const aiMergeBanner = document.getElementById('aiMergeBanner');
        const aiMergeTitle = document.getElementById('aiMergeTitle');
        const aiMergeExp = document.getElementById('aiMergeExp');
        
        let discoveredFiles = [];
        let fullAgentResponse = '';
        let branchReady = false;

        function refreshPrButton() {
            btnRaisePr.disabled = !branchReady || !prSourceBranch.value || !prTargetBranch.value;
        }

        function triggerPrImpactAnalysis() {
            floatingPrImpactPanel.classList.remove('hidden');
            aiLoadingView.classList.remove('hidden');
            aiErrorView.classList.add('hidden');
            aiNoImpactView.classList.add('hidden');
            aiResultsView.classList.add('hidden');
            aiConfidenceBadge.textContent = 'Confidence: --%';
            vscode.postMessage({
                type: 'analyzePrImpact',
                targetBranch: prTargetBranch.value
            });
        }

        btnAnalyzePr.addEventListener('click', () => {
            triggerPrImpactAnalysis();
        });

        btnAiDismiss.addEventListener('click', () => {
            floatingPrImpactPanel.classList.add('hidden');
        });

        btnAiRefresh.addEventListener('click', () => {
            triggerPrImpactAnalysis();
        });

        btnAiRetry.addEventListener('click', () => {
            triggerPrImpactAnalysis();
        });

        btnAiOpenEnv.addEventListener('click', () => {
            vscode.postMessage({ type: 'openEnvFile' });
        });

        btnAiCopy.addEventListener('click', () => {
            vscode.postMessage({ type: 'copyPrImpactSummary' });
        });

        function renderAiImpactResult(result) {
            aiLoadingView.classList.add('hidden');
            aiErrorView.classList.add('hidden');

            aiConfidenceBadge.textContent = 'Confidence: ' + (result.confidenceScore || 92) + '%';

            if (result.hasNoProductionImpact) {
                aiNoImpactView.classList.remove('hidden');
                aiResultsView.classList.add('hidden');
                return;
            }

            aiNoImpactView.classList.add('hidden');
            aiResultsView.classList.remove('hidden');

            // Section 1: New Features
            if (result.newFeatures && result.newFeatures.length > 0) {
                aiSecNewFeatures.classList.remove('hidden');
                aiListNewFeatures.innerHTML = result.newFeatures.map(f => \`
                    <div class="impact-item">
                        <div class="impact-item-title">\${escapeHtml(f.title)}</div>
                        \${f.description ? \`<div class="impact-item-desc">\${escapeHtml(f.description)}</div>\` : ''}
                    </div>
                \`).join('');
            } else {
                aiSecNewFeatures.classList.add('hidden');
            }

            // Section 2: Critical Logic Changes
            if (result.criticalChanges && result.criticalChanges.length > 0) {
                aiSecCritical.classList.remove('hidden');
                aiListCritical.innerHTML = result.criticalChanges.map(c => \`
                    <div class="impact-item">
                        <div class="impact-item-row">
                            <span class="impact-item-title">\${escapeHtml(c.title)}</span>
                            <span class="badge-pill \${c.severity}">\${c.severity}</span>
                        </div>
                        \${c.impact ? \`<div class="impact-item-desc">\${escapeHtml(c.impact)}</div>\` : ''}
                    </div>
                \`).join('');
            } else {
                aiSecCritical.classList.add('hidden');
            }

            // Section 3: Production Risks
            if (result.productionRisks && result.productionRisks.length > 0) {
                aiSecRisks.classList.remove('hidden');
                aiListRisks.innerHTML = result.productionRisks.map(p => \`
                    <div class="impact-item">
                        <div class="impact-item-row">
                            <span class="impact-item-title">\${escapeHtml(p.title)}</span>
                            <span class="badge-pill \${p.severity}">\${p.severity}</span>
                        </div>
                        \${p.reason ? \`<div class="impact-item-desc">\${escapeHtml(p.reason)}</div>\` : ''}
                    </div>
                \`).join('');
            } else {
                aiSecRisks.classList.add('hidden');
            }

            // Section 4: Broken Flows
            if (result.brokenFlows && result.brokenFlows.length > 0) {
                aiSecFlows.classList.remove('hidden');
                aiListFlows.innerHTML = result.brokenFlows.map(b => \`
                    <div class="flow-row">
                        <span class="flow-dot">•</span>
                        <div>
                            <span class="flow-name">\${escapeHtml(b.flow)}</span>\${b.reason ? \`: <span class="flow-reason">\${escapeHtml(b.reason)}</span>\` : ''}
                        </div>
                    </div>
                \`).join('');
            } else {
                aiSecFlows.classList.add('hidden');
            }

            // Section 5: Test Checklist
            if (result.mustTest && result.mustTest.length > 0) {
                aiSecChecklist.classList.remove('hidden');
                aiListChecklist.innerHTML = result.mustTest.map((item, idx) => \`
                    <label class="ai-check-label" id="aiCheck_\${idx}">
                        <input type="checkbox" onchange="toggleAiCheck(\${idx})"/>
                        <span>\${escapeHtml(item)}</span>
                    </label>
                \`).join('');
            } else {
                aiSecChecklist.classList.add('hidden');
            }

            // Final Status Banner
            const status = result.mergeStatus || 'SAFE';
            aiMergeBanner.className = 'merge-banner ' + status;
            if (status === 'HIGH_RISK') {
                aiMergeTitle.innerHTML = '🚫 HIGH RISK';
            } else if (status === 'REVIEW_REQUIRED') {
                aiMergeTitle.innerHTML = '⚠ REVIEW REQUIRED';
            } else {
                aiMergeTitle.innerHTML = '✅ SAFE TO MERGE';
            }
            aiMergeExp.textContent = result.explanation || 'No high risk production changes detected.';
        }

        function toggleAiCheck(idx) {
            const el = document.getElementById('aiCheck_' + idx);
            if (el) {
                el.classList.toggle('checked');
            }
        }

        vscode.postMessage({ type: 'loadBranches' });
        vscode.postMessage({ type: 'loadBranchSession' });
        vscode.postMessage({ type: 'loadPullRequestBranches' });

        btnContinueWorking.addEventListener('click', () => {
            btnContinueWorking.disabled = true;
            branchStatus.textContent = 'Checking out existing working branch...';
            vscode.postMessage({ type: 'continueWorking', branch: currentBranch.textContent });
        });

        btnCreateNewBranch.addEventListener('click', () => {
            existingBranch.classList.add('hidden');
            newBranchForm.classList.remove('hidden');
        });

        baseBranch.addEventListener('change', () => {
            btnStartWork.disabled = !baseBranch.value || !workingBranch.value.trim();
        });

        workingBranch.addEventListener('input', () => {
            btnStartWork.disabled = !baseBranch.value || !workingBranch.value.trim();
        });

        btnStartWork.addEventListener('click', () => {
            btnStartWork.disabled = true;
            branchStatus.textContent = 'Checking out base branch, pulling latest, and creating working branch...';
            vscode.postMessage({
                type: 'startWork',
                baseBranch: baseBranch.value,
                workingBranch: workingBranch.value
            });
        });

        btnFindFiles.addEventListener('click', () => {
            btnFindFiles.disabled = true;
            discoveryStatus.classList.remove('hidden');
            fileResults.classList.add('hidden');
            btnSolve.disabled = true;
            vscode.postMessage({ type: 'findRelevantFiles' });
        });

        btnSolve.addEventListener('click', () => {
            btnSolve.disabled = true;
            agentStatus.classList.remove('hidden');
            agentPayloadContainer.classList.add('hidden');
            agentOutputContainer.classList.add('hidden');
            vscode.postMessage({ type: 'solveWithAgent', relevantFiles: discoveredFiles });
        });

        btnConfirmAgent.addEventListener('click', () => {
            btnConfirmAgent.disabled = true;
            agentPayloadContainer.classList.add('hidden');
            agentOutputContainer.classList.remove('hidden');
            agentOutput.textContent = '';
            fullAgentResponse = '';
            streamingStatus.textContent = 'Status: Running...';
            agentActions.classList.add('hidden');
            vscode.postMessage({ type: 'confirmStartAgent' });
        });

        btnReviewChanges.addEventListener('click', () => {
            vscode.postMessage({ type: 'reviewChanges', content: fullAgentResponse });
        });

        btnApplyChanges.addEventListener('click', () => {
            vscode.postMessage({ type: 'applyChanges', content: fullAgentResponse });
        });

        btnCopilotChat.addEventListener('click', () => {
            vscode.postMessage({ type: 'openInCopilotChat' });
        });

        btnRaisePr.addEventListener('click', () => {
            btnRaisePr.disabled = true;
            prStatus.textContent = 'Creating pull request...';
            vscode.postMessage({
                type: 'createPullRequest',
                sourceBranch: prSourceBranch.value,
                targetBranch: prTargetBranch.value,
                title: prTitle.value,
                description: prDescription.value
            });
        });

        function renderDiscoveredFiles(files) {
            if (!files || files.length === 0) {
                fileResults.innerHTML = '<div style="color: var(--vscode-descriptionForeground);">No relevant files found.</div>';
            } else {
                fileResults.innerHTML = files.map(f => \`
                    <div class="file-item">
                        <div>
                            <div class="file-path">\${escapeHtml(f.relativePath)}</div>
                            <div class="method-list">\${(f.relevantMethods || []).map(m =>
                                \`<div class="method-link" data-file="\${escapeHtml(m.file)}" data-line="\${m.line}">• \${escapeHtml(m.name)}()</div>\`
                            ).join('')}</div>
                            <div class="reason-list">\${(f.reasoning || []).map(reason =>
                                \`<div>• \${escapeHtml(reason)}</div>\`
                            ).join('')}</div>
                        </div>
                        <span class="file-match">\${Math.round(f.score * 100)}% Match</span>
                    </div>
                \`).join('');
                fileResults.querySelectorAll('.method-link').forEach(method => {
                    method.addEventListener('click', () => vscode.postMessage({
                        type: 'navigateMethod',
                        file: method.dataset.file,
                        line: Number(method.dataset.line)
                    }));
                });
                btnSolve.disabled = false;
            }
            fileResults.classList.remove('hidden');
        }

        window.addEventListener('message', event => {
            const message = event.data;
            switch (message.type) {
                case 'sessionLoaded':
                    const session = message.session;
                    if (!session) {
                        break;
                    }
                    if (session.workingBranch || session.branchName) {
                        const bName = session.workingBranch || session.branchName;
                        currentBranch.textContent = bName;
                        existingBranch.classList.remove('hidden');
                        newBranchForm.classList.add('hidden');
                        branchStatus.textContent = 'Active Working Branch: ' + bName;
                        branchStatus.style.color = 'var(--vscode-charts-green)';
                        branchReady = true;
                        prSourceBranch.value = bName;
                        refreshPrButton();
                        btnFindFiles.disabled = false;
                        prStatus.textContent = 'Create a pull request when your manual or agent changes are ready.';
                    }
                    if (session.discoveredFiles && session.discoveredFiles.length > 0) {
                        discoveredFiles = session.discoveredFiles;
                        renderDiscoveredFiles(discoveredFiles);
                    }
                    if (session.agentPayload) {
                        agentPayload.textContent = JSON.stringify(session.agentPayload, null, 2);
                        agentPayloadContainer.classList.remove('hidden');
                        btnConfirmAgent.disabled = false;
                    }
                    if (session.agentOutput) {
                        fullAgentResponse = session.agentOutput;
                        agentOutput.textContent = fullAgentResponse;
                        agentOutputContainer.classList.remove('hidden');
                        if (session.agentCompleted) {
                            streamingStatus.textContent = 'Status: Completed';
                            agentActions.classList.remove('hidden');
                        } else {
                            streamingStatus.textContent = 'Status: Interrupted or Incomplete';
                        }
                    }
                    if (session.appliedFiles && session.appliedFiles.length > 0) {
                        applyResult.textContent = 'Applied to: ' + session.appliedFiles.join(', ');
                        applyResult.classList.remove('hidden');
                    }
                    if (session.prUrl) {
                        prStatus.textContent = 'Pull request created: ' + session.prUrl;
                        prStatus.style.color = 'var(--vscode-charts-green)';
                    }
                    break;
                case 'branchesLoaded':
                    baseBranch.innerHTML = message.branches.map(branch =>
                        '<option value="' + escapeHtml(branch) + '">' + escapeHtml(branch) + '</option>'
                    ).join('');
                    btnStartWork.disabled = message.branches.length === 0 || !workingBranch.value.trim();
                    branchStatus.textContent = message.branches.length
                        ? 'Select a successful base branch and start work.'
                        : 'No local branches found.';
                    break;
                case 'branchSessionLoaded':
                    if (message.branch) {
                        currentBranch.textContent = message.branch;
                        existingBranch.classList.remove('hidden');
                        newBranchForm.classList.add('hidden');
                        branchStatus.textContent = 'Continue working on the existing branch or create a new one.';
                    }
                    break;
                case 'branchSessionError':
                    branchStatus.textContent = message.message;
                    break;
                case 'newBranchMode':
                    branchStatus.textContent = 'Select a base branch and start a new branch.';
                    break;
                case 'workReady':
                    branchStatus.textContent = 'Selected Base Branch: ' + message.baseBranch
                        + ' | Working Branch: ' + message.workingBranch
                        + ' | Status: Ready';
                    branchStatus.style.color = 'var(--vscode-charts-green)';
                    branchReady = true;
                    prSourceBranch.value = message.workingBranch;
                    refreshPrButton();
                    prStatus.textContent = 'Create a pull request or analyze changes when your code updates are ready.';
                    btnFindFiles.disabled = false;
                    break;
                case 'branchError':
                    branchStatus.textContent = 'Branch setup failed: ' + message.message;
                    branchStatus.style.color = 'var(--vscode-errorForeground)';
                    btnStartWork.disabled = false;
                    break;
                case 'discoveringFiles':
                    discoveryStatus.textContent = 'Searching workspace...';
                    break;
                case 'filesDiscovered':
                    discoveryStatus.classList.add('hidden');
                    btnFindFiles.disabled = false;
                    discoveredFiles = message.files;
                    renderDiscoveredFiles(discoveredFiles);
                    break;
                case 'discoveryError':
                    discoveryStatus.textContent = 'Error: ' + message.message;
                    discoveryStatus.style.color = 'var(--vscode-errorForeground)';
                    btnFindFiles.disabled = false;
                    break;
                case 'preparingContext':
                    agentStatus.textContent = 'Preparing context package...';
                    break;
                case 'contextPrepared':
                    agentStatus.classList.add('hidden');
                    btnConfirmAgent.disabled = false;
                    agentPayload.textContent = JSON.stringify(message.payload, null, 2);
                    agentPayloadContainer.classList.remove('hidden');
                    break;
                case 'agentStarted':
                    break;
                case 'agentChunk':
                    fullAgentResponse += message.chunk;
                    agentOutput.textContent = fullAgentResponse;
                    agentOutput.scrollTop = agentOutput.scrollHeight;
                    break;
                case 'agentCompleted':
                    streamingStatus.textContent = 'Status: Completed';
                    agentActions.classList.remove('hidden');
                    break;
                case 'pullRequestBranchesLoaded':
                    prSourceBranch.value = message.sourceBranch || '';
                    prTargetBranch.innerHTML = message.branches
                        .filter(branch => branch !== message.sourceBranch)
                        .map(branch => '<option value="' + escapeHtml(branch) + '">' + escapeHtml(branch) + '</option>')
                        .join('');
                    refreshPrButton();
                    break;
                case 'pullRequestCreated':
                    btnRaisePr.disabled = false;
                    prStatus.textContent = message.result.url
                        ? 'Pull request created: ' + message.result.url
                        : 'Pull request created successfully.';
                    prStatus.style.color = 'var(--vscode-charts-green)';
                    break;
                case 'pullRequestError':
                    btnRaisePr.disabled = false;
                    prStatus.textContent = 'Pull request failed: ' + message.message;
                    prStatus.style.color = 'var(--vscode-errorForeground)';
                    break;
                case 'changesApplied':
                    applyResult.textContent = 'Applied to: ' + message.files.join(', ');
                    applyResult.classList.remove('hidden');
                    break;
                case 'agentError':
                    streamingStatus.textContent = 'Status: Error';
                    streamingStatus.style.color = 'var(--vscode-errorForeground)';
                    agentOutput.textContent += '\\n\\nError: ' + message.message;
                    break;
                case 'prImpactLoading':
                    floatingPrImpactPanel.classList.remove('hidden');
                    aiLoadingView.classList.remove('hidden');
                    aiErrorView.classList.add('hidden');
                    aiNoImpactView.classList.add('hidden');
                    aiResultsView.classList.add('hidden');
                    aiConfidenceBadge.textContent = 'Confidence: --%';
                    break;
                case 'prImpactLoaded':
                    renderAiImpactResult(message.result);
                    break;
                case 'prImpactError':
                    aiLoadingView.classList.add('hidden');
                    aiNoImpactView.classList.add('hidden');
                    aiResultsView.classList.add('hidden');
                    aiErrorView.classList.remove('hidden');
                    if (message.isMissingKey) {
                        aiErrorTitle.textContent = '⚠ Groq API Key Missing';
                        aiErrorMessage.textContent = 'Add GROQ_API_KEY to your .env file to enable PR Impact Analysis.';
                        btnAiOpenEnv.classList.remove('hidden');
                    } else {
                        aiErrorTitle.textContent = '⚠ Analysis Failed';
                        aiErrorMessage.textContent = message.message || 'Unable to analyze git changes using Groq. Please review manually or try again.';
                        btnAiOpenEnv.classList.add('hidden');
                    }
                    break;
            }
        });

        function escapeHtml(value) {
            return String(value || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
        }
    </script>
</body>
</html>`;
    }

    private _escapeHtml(str: string): string {
        if (!str) {
            return '';
        }
        return str
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    private _slugify(str: string): string {
        return str
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 50);
    }

    private _prDescription(): string {
        const summary = this._ticket.title.replace(/^#?\d+\s*/, '').trim();
        return `Ticket: #${this._ticket.id}\n\nSummary:\n${summary}.\n\nFiles Changed:\n- Add files after reviewing changes\n\nTesting:\n- Application loads successfully\n- Relevant behavior verified\n\nImpact:\nUI/code update for the selected ticket\n\nDetails:\n${this._ticket.description
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()}`;
    }
}
