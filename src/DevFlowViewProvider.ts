import * as vscode from 'vscode';
import { AdoService } from './services/AdoService';
import { TicketService } from './services/TicketService';
import { Ticket } from './types/ticket';

export class DevFlowViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'devflow.mainView';

    private _view?: vscode.WebviewView;
    private _connected = false;
    private _pollInterval?: NodeJS.Timeout;
    private _windowStateDisposable?: vscode.Disposable;

    constructor(private readonly context: vscode.ExtensionContext) {
        this._windowStateDisposable = vscode.window.onDidChangeWindowState((e) => {
            if (e.focused && this._connected) {
                this._handleFetchTickets({ silent: true });
            }
        });
        this.context.subscriptions.push(this._windowStateDisposable);
    }

    private _startPolling() {
        this._stopPolling();
        this._pollInterval = setInterval(() => {
            if (this._connected) {
                this._handleFetchTickets({ silent: true });
            }
        }, 10000);
    }

    private _stopPolling() {
        if (this._pollInterval) {
            clearInterval(this._pollInterval);
            this._pollInterval = undefined;
        }
    }

    // ── Auto reconnect ─────────────────────────────────────────────────────────

    private async initializeConnection(): Promise<void> {
        try {
            this._post({ type: 'status', state: 'connecting' });

            const isValid = await AdoService.validateConnection(this.context);
            this._connected = isValid;

            if (isValid) {
                this._startPolling();
                await this._handleFetchProjects();
                await this._handleFetchTickets();
            } else {
                this._stopPolling();
            }

            this._post({ type: 'status', state: this._connected ? 'connected' : 'disconnected' });
        } catch (error) {
            this._connected = false;
            this._stopPolling();
            console.error('DevFlow auto reconnect failed:', error);
        }
    }

    resolveWebviewView(webviewView: vscode.WebviewView) {
        this._view = webviewView;
        webviewView.webview.options = { enableScripts: true };
        webviewView.webview.html = this._buildHtml();

        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible && this._connected) {
                this._handleFetchTickets({ silent: true });
            }
        });

        webviewView.onDidDispose(() => {
            this._stopPolling();
        });

        this.initializeConnection();

        webviewView.webview.onDidReceiveMessage(async (msg) => {
            switch (msg.type) {
                case 'connect':
                    await this._handleConnect();
                    break;
                case 'disconnect':
                    await this._handleDisconnect();
                    break;
                case 'fetchTickets':
                    await this._handleFetchTickets();
                    break;
                case 'fetchProjects':
                    await this._handleFetchProjects();
                    break;
                case 'selectProject':
                    await this._handleSelectProject(msg.project);
                    break;
                case 'openTicket':
                    this._handleOpenTicket(msg.id);
                    break;
                case 'openCodeReview':
                    await vscode.commands.executeCommand('devflow.codeReview.open');
                    break;
            }
        });
    }


    // ── Connect ────────────────────────────────────────────────────────────────

    private async _handleConnect() {
        const orgUrl = await vscode.window.showInputBox({
            title: 'Azure DevOps — Step 1/2',
            prompt: 'Organization URL',
            placeHolder: 'https://dev.azure.com/your-org',
            ignoreFocusOut: true
        });
        if (!orgUrl) { return; }

        const pat = await vscode.window.showInputBox({
            title: 'Azure DevOps — Step 2/2',
            prompt: 'Personal Access Token (PAT)',
            password: true,
            ignoreFocusOut: true
        });
        if (!pat) { return; }

        // Show connecting state
        this._post({ type: 'status', state: 'connecting' });

        await AdoService.saveCredentials(this.context, pat, orgUrl);
        const ok = await AdoService.validateConnection(this.context);

        if (ok) {
            this._connected = true;
            this._startPolling();
            this._post({ type: 'status', state: 'connected' });
            await this._handleFetchProjects();
            await this._handleFetchTickets();
        } else {
            this._stopPolling();
            // Clear bad credentials
            await AdoService.clearCredentials(this.context);
            this._post({ type: 'status', state: 'disconnected' });
            vscode.window.showErrorMessage('DevFlow: Connection failed — check your org URL and PAT.');
        }
    }

    // ── Disconnect ─────────────────────────────────────────────────────────────

    private async _handleDisconnect() {
        this._stopPolling();
        await AdoService.clearCredentials(this.context);
        this._connected = false;
        this._post({ type: 'status', state: 'disconnected' });
        this._post({ type: 'projectsLoaded', projects: [], selected: undefined });
        this._post({ type: 'ticketsLoaded', tickets: [] });
        vscode.window.showInformationMessage('DevFlow: Disconnected from Azure DevOps.');
    }

    // ── Projects ───────────────────────────────────────────────────────────────

    private async _handleFetchProjects() {
        try {
            const projects = await AdoService.getProjects(this.context);
            let currentProject = await AdoService.getProject(this.context);
            if ((!currentProject || !projects.includes(currentProject)) && projects.length > 0) {
                currentProject = projects[0];
                await AdoService.setProject(this.context, currentProject);
            }
            this._post({ type: 'projectsLoaded', projects, selected: currentProject });
        } catch (err: any) {
            this._post({ type: 'projectsError', message: err.message });
        }
    }

    private async _handleSelectProject(project: string) {
        await AdoService.setProject(this.context, project);
        await this._handleFetchTickets();
    }

    // ── Fetch Tickets ──────────────────────────────────────────────────────────

    private async _handleFetchTickets(options: { silent?: boolean } = {}) {
        if (!this._connected) {
            if (!options.silent) {
                this._post({ type: 'ticketsError', message: 'Not connected. Please connect first.' });
            }
            return;
        }

        if (!options.silent) {
            this._post({ type: 'ticketsLoading' });
        }

        try {
            const tickets = await TicketService.getInstance().fetchAssignedTickets(this.context);
            this._post({ type: 'ticketsLoaded', tickets, silent: options.silent });
        } catch (err: any) {
            if (!options.silent) {
                this._post({ type: 'ticketsError', message: err.message });
                vscode.window.showErrorMessage(`DevFlow: ${err.message}`);
            }
        }
    }

    private _handleOpenTicket(id: number) {
        const ticket = TicketService.getInstance().getTicketById(id);
        if (ticket) {
            vscode.commands.executeCommand('devflow.openTicketDetails', ticket);
        } else {
            vscode.window.showErrorMessage(`DevFlow: Ticket #${id} not found.`);
        }
    }

    private _post(msg: object) {
        this._view?.webview.postMessage(msg);
    }

    // ── HTML ───────────────────────────────────────────────────────────────────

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
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
  }

  /* ── Header ── */
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .brand { font-weight: 700; font-size: 13px; letter-spacing: 0.3px; }
  .conn-pill {
    display: flex; align-items: center; gap: 5px;
    font-size: 11px; color: var(--vscode-descriptionForeground);
  }
  .dot {
    width: 7px; height: 7px; border-radius: 50%;
    background: var(--vscode-charts-orange);
    transition: background 0.3s;
  }
  .dot.connected  { background: var(--vscode-charts-green, #4ec9b0); }
  .dot.connecting { background: var(--vscode-charts-yellow, #dcdcaa); }

  .btn-connect {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none; border-radius: 3px;
    padding: 3px 10px; font-size: 11px; cursor: pointer;
  }
  .btn-connect:hover { background: var(--vscode-button-hoverBackground); }
  .btn-connect:disabled { opacity: 0.5; cursor: default; }

  .btn-disconnect {
    background: transparent;
    color: var(--vscode-descriptionForeground);
    border: 1px solid var(--vscode-button-secondaryBackground, var(--vscode-panel-border));
    border-radius: 3px;
    padding: 3px 10px; font-size: 11px; cursor: pointer;
  }
  .btn-disconnect:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-errorForeground); }

  #projectSelect {
    background: var(--vscode-dropdown-background);
    color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border);
    border-radius: 3px;
    font-size: 11px;
    padding: 2px 4px;
    max-width: 110px;
  }

  /* ── Nav rows ── */
  .nav-item {
    display: flex; align-items: center; gap: 10px;
    padding: 10px 12px 10px 10px;
    border-left: 3px solid transparent;
    border-bottom: 1px solid var(--vscode-panel-border);
    cursor: pointer;
    transition: background 100ms ease;
    user-select: none;
  }
  .nav-item:hover { background: var(--vscode-list-hoverBackground); }
  .nav-item:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }

  .nav-item.tickets  { border-left-color: var(--vscode-charts-blue); }
  .nav-item.review   { border-left-color: var(--vscode-charts-purple); }

  .nav-label { flex: 1; }
  .nav-title { font-size: 13px; font-weight: 600; }
  .nav-sub   { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
  .chev      { opacity: 0.55; font-size: 14px; }

  .badge {
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    font-size: 11px; font-weight: 700;
    padding: 1px 6px; border-radius: 10px;
    min-width: 20px; text-align: center;
  }
  .badge.hidden { display: none; }

  .btn-refresh {
    background: transparent;
    border: none;
    color: var(--vscode-descriptionForeground);
    cursor: pointer;
    padding: 2px 6px;
    font-size: 14px;
    line-height: 1;
    border-radius: 3px;
    margin-right: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .btn-refresh:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-list-hoverBackground);
  }

  /* ── Ticket list ── */
  #ticketList { display: none; }

  .ticket-item {
    display: flex; align-items: flex-start; gap: 8px;
    padding: 8px 12px 8px 16px;
    border-bottom: 1px solid var(--vscode-panel-border);
    cursor: pointer;
    transition: background 100ms ease;
  }
  .ticket-item:hover { background: var(--vscode-list-hoverBackground); }
  .ticket-info { flex: 1; min-width: 0; }
  .ticket-title {
    font-size: 12px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ticket-meta { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 2px; }

  .state-badge {
    font-size: 10px; padding: 1px 6px; border-radius: 10px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    white-space: nowrap; flex-shrink: 0;
  }

  /* ── Status messages ── */
  .info-msg {
    padding: 10px 14px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }

</style>
</head>
<body>

<!-- Header -->
<div class="header">
  <span class="brand">DevFlow</span>
  <div class="conn-pill">
    <span class="dot" id="statusDot"></span>
    <span id="statusText">Not connected</span>
  </div>
  <select id="projectSelect" style="display:none;"></select>
  <button class="btn-connect" id="btnConnect">Connect</button>
  <button class="btn-disconnect" id="btnDisconnect" style="display:none;">Disconnect</button>
</div>

<!-- Nav items -->
<div class="nav-item tickets" id="navTickets" role="button" tabindex="0">
  <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 6h12M4 10h12M4 14h8"/></svg>
  <div class="nav-label">
    <div class="nav-title">Tickets</div>
    <div class="nav-sub">Assigned to you</div>
  </div>
  <button class="btn-refresh" id="btnRefreshTickets" title="Refresh Tickets">⟳</button>
  <span class="badge hidden" id="ticketBadge">0</span>
  <span class="chev">›</span>
</div>

<div id="ticketList"></div>

<div class="nav-item review" id="navCodeReview" role="button" tabindex="0">
  <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5 3 10l4 5"/><path d="M13 5l4 5-4 5"/></svg>
  <div class="nav-label"><div class="nav-title">Code Review</div><div class="nav-sub">Security, dependencies, and quality</div></div>
  <span class="chev">›</span>
</div>

<script>
  const vscode = acquireVsCodeApi();

  const dot        = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const btnConnect = document.getElementById('btnConnect');
  const btnDisconnect = document.getElementById('btnDisconnect');
  const navTickets = document.getElementById('navTickets');
  const btnRefreshTickets = document.getElementById('btnRefreshTickets');
  const ticketList = document.getElementById('ticketList');
  const ticketBadge = document.getElementById('ticketBadge');
  const projectSelect = document.getElementById('projectSelect');
  const navCodeReview = document.getElementById('navCodeReview');

  // ── UI helpers ──────────────────────────────────────────────────────────────

  function setStatus(state) {
    dot.className = 'dot ' + state;
    if (state === 'connected') {
      statusText.textContent = 'Connected';
      btnConnect.style.display = 'none';
      btnDisconnect.style.display = '';
      btnDisconnect.disabled = false;
    } else if (state === 'connecting') {
      statusText.textContent = 'Connecting…';
      btnConnect.disabled = true;
      btnDisconnect.style.display = 'none';
    } else {
      statusText.textContent = 'Not connected';
      btnConnect.style.display = '';
      btnConnect.disabled = false;
      btnDisconnect.style.display = 'none';
      projectSelect.style.display = 'none';
      ticketList.innerHTML = '';
      ticketList.style.display = 'none';
      ticketBadge.textContent = '0';
      ticketBadge.classList.add('hidden');
    }
  }

  function renderTickets(tickets, silent) {
    ticketBadge.textContent = tickets.length;
    ticketBadge.classList.toggle('hidden', tickets.length === 0);

    if (tickets.length === 0) {
      ticketList.innerHTML = '<div class="info-msg">No active tickets assigned to you.</div>';
    } else {
      ticketList.innerHTML = tickets.map(t => \`
        <div class="ticket-item" data-id="\${t.id}" role="button" tabindex="0" onclick="openTicket(\${t.id})">
          <div class="ticket-info">
            <div class="ticket-title">#\${t.id} \${escHtml(t.title)}</div>
            <div class="ticket-meta">\${escHtml(t.createdDate ? new Date(t.createdDate).toLocaleDateString() : '')}</div>
          </div>
          <span class="state-badge">\${escHtml(t.state)}</span>
        </div>
      \`).join('');
    }

    if (ticketOpen || !silent) {
      ticketList.style.display = ticketOpen ? 'block' : 'none';
    }
  }

  function escHtml(str) {
    return String(str)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function openTicket(id) {
    vscode.postMessage({ type: 'openTicket', id });
  }

  // ── Event listeners ─────────────────────────────────────────────────────────

  btnConnect.addEventListener('click', () => {
    vscode.postMessage({ type: 'connect' });
  });

  btnDisconnect.addEventListener('click', () => {
    btnDisconnect.disabled = true;
    vscode.postMessage({ type: 'disconnect' });
  });

  if (btnRefreshTickets) {
    btnRefreshTickets.addEventListener('click', (e) => {
      e.stopPropagation();
      vscode.postMessage({ type: 'fetchTickets' });
    });
  }

  projectSelect.addEventListener('change', () => {
    vscode.postMessage({ type: 'selectProject', project: projectSelect.value });
  });

  let ticketOpen = false;
  navTickets.addEventListener('click', () => {
    ticketOpen = !ticketOpen;
    if (ticketOpen) {
      ticketList.style.display = 'block';
      vscode.postMessage({ type: 'fetchTickets' });
    } else {
      ticketList.style.display = 'none';
    }
  });

  navTickets.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') navTickets.click();
  });

  navCodeReview.addEventListener('click', () => {
    vscode.postMessage({ type: 'openCodeReview' });
  });

  navCodeReview.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') navCodeReview.click();
  });

  // ── Messages from extension ─────────────────────────────────────────────────

  window.addEventListener('message', ({ data: msg }) => {
    switch (msg.type) {
      case 'status':
        setStatus(msg.state);
        break;
      case 'ticketsLoading':
        ticketList.innerHTML = '<div class="info-msg">Loading…</div>';
        ticketList.style.display = 'block';
        break;
      case 'ticketsLoaded':
        renderTickets(msg.tickets, msg.silent);
        break;
      case 'projectsLoaded':
        projectSelect.innerHTML = msg.projects.map(p => \`<option value="\${escHtml(p)}"\${msg.selected === p ? ' selected' : ''}>\${escHtml(p)}</option>\`).join('');
        projectSelect.style.display = msg.projects.length > 0 ? '' : 'none';
        break;
      case 'ticketsError':
        ticketList.innerHTML = \`<div class="info-msg" style="color:var(--vscode-errorForeground)">\${escHtml(msg.message)}</div>\`;
        ticketList.style.display = 'block';
        break;
    }
  });
</script>
</body>
</html>`;
    }
}
