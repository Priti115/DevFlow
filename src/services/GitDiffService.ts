import * as vscode from 'vscode';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { DiffStats } from '../types/prImpact';

const execFileAsync = promisify(execFile);

export class GitDiffService {
    private static readonly EXCLUDE_PATHS = [
        ':!node_modules',
        ':!dist',
        ':!build',
        ':!coverage',
        ':!out',
        ':!*.lock',
        ':!package-lock.json',
        ':!yarn.lock',
        ':!pnpm-lock.yaml',
        ':!*.map',
        ':!.vscode',
        ':!.env*',
        ':!*.log'
    ];

    private static getWorkspaceRoot(): string {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
            throw new Error('Open a workspace folder containing a Git repository first.');
        }
        return workspaceFolder.uri.fsPath;
    }

    /**
     * Finds the base branch (e.g. main, master, or user-selected branch).
     */
    public static async getCandidateBaseBranch(explicitBase?: string): Promise<string> {
        if (explicitBase && explicitBase.trim().length > 0) {
            return explicitBase.trim();
        }

        const cwd = this.getWorkspaceRoot();
        try {
            const { stdout } = await execFileAsync('git', ['branch', '--list', 'main', 'master'], { cwd });
            const branches = stdout.split(/\r?\n/).map(b => b.replace(/^\*?\s+/, '').trim()).filter(Boolean);
            if (branches.includes('main')) {
                return 'main';
            }
            if (branches.includes('master')) {
                return 'master';
            }
        } catch {
            // fallback
        }

        return 'main';
    }

    /**
     * Collects all relevant git changes excluding lock files, node_modules, build outputs, etc.
     */
    public static async collectDiff(targetBaseBranch?: string): Promise<{ diff: string; stats: DiffStats }> {
        const cwd = this.getWorkspaceRoot();
        const base = await this.getCandidateBaseBranch(targetBaseBranch);

        let currentBranch = '';
        try {
            const { stdout } = await execFileAsync('git', ['branch', '--show-current'], { cwd });
            currentBranch = stdout.trim();
        } catch {
            currentBranch = 'HEAD';
        }

        let diffOutput = '';
        let strategyUsed = '';

        // Strategy 1: If we have a feature branch distinct from base branch, try diff against base
        if (currentBranch && currentBranch !== base) {
            try {
                const args = ['diff', `${base}...HEAD`, '--', ...this.EXCLUDE_PATHS];
                const res = await execFileAsync('git', args, { cwd });
                if (res.stdout && res.stdout.trim().length > 0) {
                    diffOutput = res.stdout;
                    strategyUsed = `${base}...HEAD`;
                }
            } catch {
                // If main doesn't exist locally or commit not found, try without triple dot
                try {
                    const args = ['diff', base, '--', ...this.EXCLUDE_PATHS];
                    const res = await execFileAsync('git', args, { cwd });
                    if (res.stdout && res.stdout.trim().length > 0) {
                        diffOutput = res.stdout;
                        strategyUsed = base;
                    }
                } catch {
                    // Fallthrough to working tree changes
                }
            }
        }

        // Strategy 2: If no branch diff found, or we are on base branch, collect uncommitted & staged changes vs HEAD
        if (!diffOutput.trim()) {
            try {
                const args = ['diff', 'HEAD', '--', ...this.EXCLUDE_PATHS];
                const res = await execFileAsync('git', args, { cwd });
                if (res.stdout && res.stdout.trim().length > 0) {
                    diffOutput = res.stdout;
                    strategyUsed = 'HEAD';
                }
            } catch {
                // Try unstaged + staged separately
            }
        }

        // Strategy 3: Unstaged changes alone
        if (!diffOutput.trim()) {
            try {
                const res1 = await execFileAsync('git', ['diff', '--', ...this.EXCLUDE_PATHS], { cwd });
                const res2 = await execFileAsync('git', ['diff', '--staged', '--', ...this.EXCLUDE_PATHS], { cwd });
                diffOutput = [res1.stdout, res2.stdout].filter(Boolean).join('\n');
                strategyUsed = 'working_tree';
            } catch {
                diffOutput = '';
            }
        }

        const stats = this.computeStats(diffOutput, currentBranch, base);
        return {
            diff: diffOutput,
            stats
        };
    }

    private static computeStats(diff: string, sourceBranch?: string, targetBranch?: string): DiffStats {
        if (!diff.trim()) {
            return {
                filesChanged: 0,
                insertions: 0,
                deletions: 0,
                sourceBranch,
                targetBranch
            };
        }

        const fileMatches = diff.match(/^diff --git/gm);
        const filesChanged = fileMatches ? fileMatches.length : 0;

        let insertions = 0;
        let deletions = 0;

        const lines = diff.split(/\r?\n/);
        for (const line of lines) {
            if (line.startsWith('+++') || line.startsWith('---')) {
                continue;
            }
            if (line.startsWith('+')) {
                insertions++;
            } else if (line.startsWith('-')) {
                deletions++;
            }
        }

        return {
            filesChanged: filesChanged > 0 ? filesChanged : (insertions > 0 || deletions > 0 ? 1 : 0),
            insertions,
            deletions,
            sourceBranch,
            targetBranch
        };
    }
}
