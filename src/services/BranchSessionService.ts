import * as vscode from 'vscode';

export interface TicketSession {
    ticketId: number;
    branchName?: string;
    baseBranch?: string;
    workingBranch?: string;
    branchReady?: boolean;
    discoveredFiles?: any[];
    discoveryReasoning?: string[];
    agentPayload?: any;
    agentOutput?: string;
    agentCompleted?: boolean;
    appliedFiles?: string[];
    prUrl?: string;
}

type SessionMap = Record<string, TicketSession>;

export class BranchSessionService {
    private static readonly fileName = 'devflow-session.json';

    public static async getSession(ticketId: number): Promise<TicketSession | undefined> {
        const sessions = await this.readSessions();
        return sessions[String(ticketId)];
    }

    public static async saveSession(ticketId: number, update: Partial<TicketSession>): Promise<void> {
        const sessions = await this.readSessions();
        const key = String(ticketId);
        const existing = sessions[key] || { ticketId };
        sessions[key] = {
            ...existing,
            ...update,
            ticketId
        };
        await this.writeSessions(sessions);
    }

    public static async saveTicketBranch(ticketId: number, branch: string, baseBranch?: string): Promise<void> {
        await this.saveSession(ticketId, {
            branchName: branch,
            workingBranch: branch,
            baseBranch: baseBranch,
            branchReady: true
        });
    }

    public static async getTicketBranch(ticketId: number): Promise<string | undefined> {
        const session = await this.getSession(ticketId);
        return session?.workingBranch || session?.branchName;
    }

    public static async removeTicketBranch(ticketId: number): Promise<void> {
        const sessions = await this.readSessions();
        delete sessions[String(ticketId)];
        await this.writeSessions(sessions);
    }

    public static async hasTicketBranch(ticketId: number): Promise<boolean> {
        return Boolean(await this.getTicketBranch(ticketId));
    }

    private static getFileUri(): vscode.Uri {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            throw new Error('Open a workspace before saving branch sessions.');
        }
        return vscode.Uri.joinPath(folder.uri, '.vscode', this.fileName);
    }

    private static getDirectoryUri(): vscode.Uri {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            throw new Error('Open a workspace before saving branch sessions.');
        }
        return vscode.Uri.joinPath(folder.uri, '.vscode');
    }

    private static async readSessions(): Promise<SessionMap> {
        try {
            const content = await vscode.workspace.fs.readFile(this.getFileUri());
            return JSON.parse(Buffer.from(content).toString('utf8')) as SessionMap;
        } catch {
            return {};
        }
    }

    private static async writeSessions(sessions: SessionMap): Promise<void> {
        const fileUri = this.getFileUri();
        await vscode.workspace.fs.createDirectory(this.getDirectoryUri());
        await vscode.workspace.fs.writeFile(
            fileUri,
            Buffer.from(JSON.stringify(sessions, null, 2), 'utf8')
        );
    }
}
