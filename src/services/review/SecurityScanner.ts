import { Finding, FindingSeverity } from './types';

interface SecurityPattern {
    regex: RegExp;
    severity: FindingSeverity;
    title: string;
    message: string;
}

// Regex-based heuristics for common risky patterns; complements ESLint's syntax-level checks.
const PATTERNS: SecurityPattern[] = [
    {
        regex: /(api[_-]?key|secret|password|passwd|token)\s*[:=]\s*['"][A-Za-z0-9_\-/+=]{8,}['"]/gi,
        severity: 'critical',
        title: 'Hardcoded credential',
        message: 'Possible hardcoded secret or credential. Move it to environment variables or a secret manager.'
    },
    {
        regex: /AKIA[0-9A-Z]{16}/g,
        severity: 'critical',
        title: 'AWS access key',
        message: 'A string matching an AWS access key ID pattern was found in source.'
    },
    {
        regex: /-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g,
        severity: 'critical',
        title: 'Embedded private key',
        message: 'Private key material appears to be committed to source control.'
    },
    {
        regex: /\beval\s*\(/g,
        severity: 'high',
        title: 'Use of eval',
        message: 'eval() can execute arbitrary code and is a common injection vector.'
    },
    {
        regex: /child_process\.(exec|execSync)\s*\(\s*[`'"][^`'"]*\$\{/g,
        severity: 'high',
        title: 'Command injection risk',
        message: 'Shell command built with interpolated input; use execFile/spawn with an argument array instead.'
    },
    {
        regex: /\.innerHTML\s*=/g,
        severity: 'medium',
        title: 'Unsafe innerHTML assignment',
        message: 'Assigning to innerHTML can lead to XSS if the value contains untrusted input.'
    },
    {
        regex: /rejectUnauthorized\s*:\s*false/g,
        severity: 'high',
        title: 'TLS verification disabled',
        message: 'Disabling certificate validation exposes the app to man-in-the-middle attacks.'
    },
    {
        regex: /http:\/\/(?!localhost|127\.0\.0\.1)[^\s'"`]+/g,
        severity: 'low',
        title: 'Insecure HTTP URL',
        message: 'Non-HTTPS URL found; prefer HTTPS to protect data in transit.'
    }
];

export class SecurityScanner {
    public static scan(relPath: string, content: string): Finding[] {
        const findings: Finding[] = [];
        for (const pattern of PATTERNS) {
            pattern.regex.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = pattern.regex.exec(content))) {
                const line = content.slice(0, match.index).split(/\r?\n/).length;
                findings.push({
                    id: `sec:${relPath}:${line}:${pattern.title}`,
                    category: 'security',
                    severity: pattern.severity,
                    title: pattern.title,
                    message: pattern.message,
                    file: relPath,
                    line,
                    source: 'security-scan'
                });
                if (!pattern.regex.global) {
                    break;
                }
            }
        }
        return findings;
    }
}
