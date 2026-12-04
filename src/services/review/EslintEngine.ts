import { Linter } from 'eslint';
import * as tseslint from 'typescript-eslint';
import { Finding } from './types';

// Core (plugin-free) rules that catch risky patterns; kept separate so they surface under "Security".
const SECURITY_RULES = new Set(['no-eval', 'no-implied-eval', 'no-new-func', 'no-script-url', 'no-caller']);

const RULES: Record<string, any> = {
    'no-eval': 'error',
    'no-implied-eval': 'error',
    'no-new-func': 'error',
    'no-script-url': 'error',
    'no-caller': 'error',
    'no-debugger': 'warn',
    'eqeqeq': 'warn',
    'no-var': 'warn',
    'no-empty': 'warn',
    'no-fallthrough': 'warn',
    'no-duplicate-imports': 'warn',
    'curly': 'warn',
    'complexity': ['warn', 15]
};

export class EslintEngine {
    private static linter = new Linter({ configType: 'flat' });

    public static analyze(relPath: string, content: string): Finding[] {
        const isTs = /\.tsx?$/.test(relPath);
        const findings: Finding[] = [];

        try {
            const config: Linter.Config = {
                languageOptions: {
                    ecmaVersion: 2022,
                    sourceType: 'module',
                    ...(isTs ? { parser: tseslint.parser } : {})
                },
                rules: RULES
            };

            const messages = this.linter.verify(content, config, relPath);
            for (const m of messages) {
                if (!m.ruleId) {
                    continue;
                }
                const isSecurity = SECURITY_RULES.has(m.ruleId);
                findings.push({
                    id: `eslint:${relPath}:${m.line}:${m.ruleId}`,
                    category: isSecurity ? 'security' : 'quality',
                    severity: isSecurity ? 'high' : (m.severity === 2 ? 'medium' : 'low'),
                    title: m.ruleId,
                    message: m.message,
                    file: relPath,
                    line: m.line,
                    ruleId: m.ruleId,
                    source: 'eslint'
                });
            }
        } catch {
            // Ignore per-file parse errors (e.g. unsupported syntax) so one bad file doesn't stop the scan.
        }

        return findings;
    }
}
