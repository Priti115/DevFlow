import * as vscode from 'vscode';
import { EslintEngine } from './review/EslintEngine';
import { SecurityScanner } from './review/SecurityScanner';
import { DependencyEngine } from './review/DependencyEngine';
import { CodeReviewReport, Finding, ReviewSummary } from './review/types';

export type { CodeReviewReport, Finding } from './review/types';

const MAX_FILES = 250;
const SEVERITY_RANK: Record<Finding['severity'], number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

export class CodeReviewService {
    public static async runWorkspaceReview(
        onProgress?: (stage: string) => void,
        token?: vscode.CancellationToken
    ): Promise<CodeReviewReport> {
        const errors: string[] = [];
        const security: Finding[] = [];
        const quality: Finding[] = [];
        let dependency: Finding[] = [];

        onProgress?.('Scanning source files…');
        const files = await vscode.workspace.findFiles(
            '**/*.{ts,tsx,js,jsx}',
            '**/{node_modules,.git,out,dist,build,coverage}/**',
            MAX_FILES
        );

        for (const uri of files) {
            if (token?.isCancellationRequested) {
                break;
            }
            const relPath = vscode.workspace.asRelativePath(uri);
            try {
                const bytes = await vscode.workspace.fs.readFile(uri);
                const content = Buffer.from(bytes).toString('utf8');
                if (content.includes('\0')) {
                    continue;
                }

                for (const finding of EslintEngine.analyze(relPath, content)) {
                    (finding.category === 'security' ? security : quality).push(finding);
                }
                security.push(...SecurityScanner.scan(relPath, content));
            } catch {
                // Skip unreadable files.
            }
        }

        onProgress?.('Auditing dependencies…');
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (workspaceRoot) {
            const auditResult = await DependencyEngine.analyze(workspaceRoot);
            dependency = auditResult.findings;
            errors.push(...auditResult.errors);
        } else {
            errors.push('No workspace folder open; dependency audit skipped.');
        }

        security.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
        quality.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
        dependency.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

        const summary = this._buildSummary([...security, ...quality, ...dependency]);
        const insights = this._buildInsights(security, quality, dependency, summary);

        return {
            generatedAt: new Date().toISOString(),
            summary,
            findings: { security, quality, dependency },
            insights,
            errors
        };
    }

    private static _buildSummary(all: Finding[]): ReviewSummary {
        const summary: ReviewSummary = { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: all.length };
        for (const finding of all) {
            summary[finding.severity]++;
        }
        return summary;
    }

    /** Deterministic, rule-based summary (no LLM) built from the aggregated findings. */
    private static _buildInsights(
        security: Finding[],
        quality: Finding[],
        dependency: Finding[],
        summary: ReviewSummary
    ): { riskAssessment: string; recommendations: string } {
        const worst = summary.critical > 0
            ? 'critical'
            : summary.high > 0
                ? 'high'
                : summary.medium > 0
                    ? 'medium'
                    : summary.low > 0
                        ? 'low'
                        : 'none';

        const riskAssessment = summary.total === 0
            ? 'No issues were found by the security scan, ESLint, or dependency audit. The codebase looks clean based on the current checks.'
            : `Scan found ${summary.total} issue(s): ${summary.critical} critical, ${summary.high} high, ${summary.medium} medium, ${summary.low} low, ${summary.info} info across security (${security.length}), code quality (${quality.length}), and dependencies (${dependency.length}). Overall risk level: ${worst}.`;

        const topFindings = (findings: Finding[], label: string) => {
            const top = findings.filter((f) => f.severity === 'critical' || f.severity === 'high').slice(0, 3);
            return top.map((f) => `Fix ${label.toLowerCase()} issue "${f.title}"${f.file ? ` in ${f.file}${f.line ? ':' + f.line : ''}` : ''}.`);
        };

        const recommendationLines = [
            ...topFindings(security, 'Security'),
            ...topFindings(dependency, 'Dependency'),
            ...topFindings(quality, 'Code quality')
        ].slice(0, 6);

        const recommendations = recommendationLines.length
            ? recommendationLines.map((line) => `- ${line}`).join('\n')
            : summary.total > 0
                ? '- Review the remaining low/medium severity findings when convenient.'
                : '- No action needed. Re-run Code Review after future changes.';

        return { riskAssessment, recommendations };
    }
}
