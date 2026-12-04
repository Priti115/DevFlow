import { execFile } from 'child_process';
import { promisify } from 'util';
import { Finding, FindingSeverity } from './types';

const execFileAsync = promisify(execFile);

export class DependencyEngine {
    public static async analyze(cwd: string): Promise<{ findings: Finding[]; errors: string[] }> {
        const errors: string[] = [];
        let stdout: string | undefined;

        try {
            const result = await execFileAsync('npm', ['audit', '--json'], {
                cwd,
                maxBuffer: 20 * 1024 * 1024,
                windowsHide: true,
                shell: process.platform === 'win32'
            });
            stdout = result.stdout;
        } catch (error: any) {
            // npm audit exits non-zero when vulnerabilities are found; the JSON is still on stdout.
            if (typeof error?.stdout === 'string' && error.stdout.trim().startsWith('{')) {
                stdout = error.stdout;
            } else {
                errors.push(`npm audit failed: ${error?.message ?? String(error)}`);
            }
        }

        if (!stdout) {
            return { findings: [], errors };
        }

        try {
            return { findings: this._parseAudit(stdout), errors };
        } catch {
            errors.push('npm audit: failed to parse audit output.');
            return { findings: [], errors };
        }
    }

    private static _parseAudit(stdout: string): Finding[] {
        const findings: Finding[] = [];
        const data = JSON.parse(stdout);
        const vulnerabilities = data.vulnerabilities ?? {};

        for (const [pkgName, info] of Object.entries<any>(vulnerabilities)) {
            const severity = this._mapSeverity(info.severity);
            const via = Array.isArray(info.via) ? info.via.filter((v: any) => typeof v === 'object') : [];
            const titles: string[] = via.map((v: any) => v.title).filter(Boolean);

            findings.push({
                id: `audit:${pkgName}`,
                category: 'dependency',
                severity,
                title: `Vulnerable dependency: ${pkgName}`,
                message: titles.length
                    ? titles.join('; ')
                    : `${pkgName} has known ${info.severity} severity vulnerabilities. Run "npm audit fix".`,
                source: 'npm-audit'
            });
        }

        return findings;
    }

    private static _mapSeverity(sev: string): FindingSeverity {
        switch (sev) {
            case 'critical': return 'critical';
            case 'high': return 'high';
            case 'moderate': return 'medium';
            case 'low': return 'low';
            default: return 'info';
        }
    }
}
