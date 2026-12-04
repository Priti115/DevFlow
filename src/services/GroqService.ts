import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import axios, { AxiosError } from 'axios';
import { PrImpactAnalysisResult } from '../types/prImpact';

export class GroqService {
    private static readonly GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
    private static readonly DEFAULT_MODEL = 'openai/gpt-oss-120b';
    // Fallback models to try if the primary model is unavailable. Allow an env override via GROQ_MODEL.
    private static readonly FALLBACK_MODELS = [
        'openai/gpt-oss-20b',
        'groq/compound',
        'groq/compound-mini',
        'qwen/qwen3.8-27b',
        'openai/gpt-oss-safeguard-20b'
    ];
    private static readonly REQUEST_TIMEOUT_MS = 35000;
    private static readonly MAX_RETRIES = 2;

    /**
     * Returns the preferred .env path: the first workspace folder if open, else cwd.
     * process.cwd() in the extension host is NOT reliably the workspace folder, so
     * the workspace folder must always be preferred when available.
     */
    private static getPreferredEnvPath(): string {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (workspaceFolders && workspaceFolders.length > 0) {
            return path.join(workspaceFolders[0].uri.fsPath, '.env');
        }
        return path.join(process.cwd(), '.env');
    }

    /**
     * Ensures that a .env file exists in the first workspace folder.
     * If not, creates one with a GROQ_API_KEY placeholder.
     */
    public static async ensureEnvFile(): Promise<string | undefined> {
        const envPath = this.getPreferredEnvPath();
        try {
            if (!fs.existsSync(envPath)) {
                await fs.promises.writeFile(envPath, 'GROQ_API_KEY=YOUR_GROQ_API_KEY\n', 'utf-8');
            }
            return envPath;
        } catch (error) {
            console.error('Failed to ensure .env file exists:', error instanceof Error ? error.message : String(error));
            return undefined;
        }
    }

    /**
     * Loads the GROQ_API_KEY from the environment or .env file in the workspace.
     * Does NOT log or leak the key.
     */
    public static async getApiKey(): Promise<string | undefined> {
        // 1. Prefer the workspace folder's .env (or cwd if no workspace is open)
        const envPath = this.getPreferredEnvPath();
        try {
            if (fs.existsSync(envPath)) {
                const content = await fs.promises.readFile(envPath, 'utf-8');
                const key = this.parseKeyFromEnv(content);
                if (key && this.isValidKey(key)) {
                    return key;
                }
            }
        } catch {
            // Avoid logging sensitive file contents
        }

        // 2. Fall back to process.env
        if (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim().length > 0) {
            const key = process.env.GROQ_API_KEY.trim();
            if (this.isValidKey(key)) {
                return key;
            }
        }

        return undefined;
    }

    private static isValidKey(key: string): boolean {
        if (!key) {
            return false;
        }
        const trimmed = key.trim().replace(/^["']|["']$/g, '');
        if (
            trimmed === '' ||
            trimmed === 'YOUR_GROQ_API_KEY' ||
            trimmed === 'gsk_xxxxxxxxxxxxxxxxxxxxx' ||
            trimmed.includes('YOUR_GROQ_API_KEY')
        ) {
            return false;
        }
        return trimmed.length > 5;
    }

    private static parseKeyFromEnv(content: string): string | undefined {
        const lines = content.split(/\r?\n/);
        for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith('#') || !trimmed.includes('=')) {
                continue;
            }
            const equalsIdx = trimmed.indexOf('=');
            const key = trimmed.slice(0, equalsIdx).trim();
            let val = trimmed.slice(equalsIdx + 1).trim();

            if (key === 'GROQ_API_KEY') {
                // Remove surrounding quotes if present
                if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                    val = val.slice(1, -1).trim();
                }
                return val;
            }
        }
        return undefined;
    }

    /**
     * Checks if Groq API key is configured. If not, shows the required toast notification.
     */
    public static async validateApiKeyOrPrompt(): Promise<string | null> {
        const envPath = await this.ensureEnvFile();
        const apiKey = await this.getApiKey();

        if (!apiKey) {
            const openLabel = 'Open .env (cwd)';
            vscode.window.showWarningMessage(
                '⚠ Groq API Key Missing: Add GROQ_API_KEY to the .env file in the current working directory to enable PR Impact Analysis.',
                openLabel
            ).then((selection) => {
                if (selection === openLabel && envPath) {
                    vscode.workspace.openTextDocument(vscode.Uri.file(envPath)).then((doc) => {
                        vscode.window.showTextDocument(doc);
                    });
                }
            });
            return null;
        }

        return apiKey;
    }

    /**
     * Sends the git diff to Groq and parses the structured response.
     */
    public static async analyzeGitDiff(diff: string): Promise<PrImpactAnalysisResult> {
        const apiKey = await this.validateApiKeyOrPrompt();
        if (!apiKey) {
            throw new Error('Groq API Key is missing. Add GROQ_API_KEY to your .env file to enable PR Impact Analysis.');
        }

        const trimmedDiff = diff.trim();
        if (!trimmedDiff || trimmedDiff.length === 0) {
            return {
                newFeatures: [],
                criticalChanges: [],
                productionRisks: [],
                brokenFlows: [],
                mustTest: [],
                mergeStatus: 'SAFE',
                confidenceScore: 100,
                explanation: 'No changes detected in working tree or between branches.',
                hasNoProductionImpact: true,
                analyzedAt: new Date().toISOString()
            };
        }

        // Check if diff is trivial or contains only non-functional modifications
        if (this.isDiffTriviallyNonFunctional(trimmedDiff)) {
            return {
                newFeatures: [],
                criticalChanges: [],
                productionRisks: [],
                brokenFlows: [],
                mustTest: [],
                mergeStatus: 'SAFE',
                confidenceScore: 98,
                explanation: 'No significant functionality or business logic changes found. The changes only affect formatting, comments, documentation, or styles.',
                hasNoProductionImpact: true,
                analyzedAt: new Date().toISOString()
            };
        }

        const prompt = this.buildPrompt(trimmedDiff);

        // Build ordered list of candidate models: env override, default, then fallbacks
        const envModel = (process.env.GROQ_MODEL || '').trim();
        const candidates: string[] = [];
        if (envModel) { candidates.push(envModel); }
        candidates.push(this.DEFAULT_MODEL, ...this.FALLBACK_MODELS);

        let lastError: unknown;

        for (const model of candidates) {
            for (let attempt = 1; attempt <= this.MAX_RETRIES + 1; attempt++) {
                try {
                    const response = await axios.post(
                        this.GROQ_API_URL,
                        {
                            model,
                            messages: [
                                {
                                    role: 'system',
                                    content: 'You are an expert Production Risk Analyzer. Analyze the provided Git Diff and return ONLY valid JSON matching the exact schema requested without markdown wrap or conversational filler.'
                                },
                                {
                                    role: 'user',
                                    content: prompt
                                }
                            ],
                            temperature: 0.1,
                            response_format: { type: 'json_object' }
                        },
                        {
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${apiKey}`
                            },
                            timeout: this.REQUEST_TIMEOUT_MS
                        }
                    );

                    const content = response.data?.choices?.[0]?.message?.content;
                    if (!content) {
                        throw new Error('Groq returned an empty response.');
                    }

                    const parsed = this.parseAndNormalizeResponse(content);
                    return parsed;
                } catch (error) {
                    lastError = error;
                    if (axios.isAxiosError(error)) {
                        const axiosErr = error as AxiosError;
                        const status = axiosErr.response?.status;

                        // Invalid key — stop immediately
                        if (status === 401) {
                            throw new Error('Invalid GROQ_API_KEY. Please verify the key in your .env file.');
                        }

                        // Model decommissioned, not found, or access denied — try next candidate
                        if (status === 404 || status === 403 || status === 400) {
                            // try next model
                            break; // break retry loop and try next model
                        }
                    }

                    // transient errors: retry with backoff
                    if (attempt <= this.MAX_RETRIES) {
                        const delay = attempt * 1000;
                        await new Promise((resolve) => setTimeout(resolve, delay));
                        continue;
                    }
                    // exhausted retries for this model; move to next model
                    break;
                }
            }
            // continue to next model candidate
        }

        // If we reached here all models failed
        const tried = candidates.join(', ');
        const hint = 'Verify your GROQ_API_KEY has access to the requested model or set a compatible model via the GROQ_MODEL environment variable.';
        throw new Error(`Unable to analyze git changes using Groq. Tried models: ${tried}. ${this.sanitizeErrorMessage(lastError)}. ${hint}`);
    }

    private static sanitizeErrorMessage(error: unknown): string {
        if (!error) {
            return 'Unknown error occurred.';
        }
        if (axios.isAxiosError(error)) {
            const status = error.response?.status;
            const msg = (error.response?.data as any)?.error?.message || error.message;
            // Ensure no keys or URLs with keys are reflected
            return `Request failed with status ${status || 'network'}: ${msg}`;
        }
        if (error instanceof Error) {
            return error.message;
        }
        return String(error);
    }

    private static buildPrompt(diff: string): string {
        // Cap diff if extraordinarily large to prevent token overflow while keeping high context
        const MAX_DIFF_LENGTH = 70000;
        let truncatedDiff = diff;
        if (diff.length > MAX_DIFF_LENGTH) {
            truncatedDiff = diff.slice(0, MAX_DIFF_LENGTH) + '\n\n... [Diff truncated due to size limit] ...';
        }

        return `You are an expert Production Risk Analyzer.

Analyze the provided Git Diff.

Ignore:
- Formatting changes
- Comments
- CSS-only updates
- Variable renames
- Imports
- Refactoring without behavioral impact

Only identify:
1. Newly added functionality.
2. Business logic modifications.
3. Production risks.
4. Critical execution path changes.
5. User workflows that might break.
6. Merge safety assessment.

Return ONLY valid JSON.

{
  "newFeatures": [
    {
      "title": "",
      "description": ""
    }
  ],
  "criticalChanges": [
    {
      "title": "",
      "impact": "",
      "severity": "HIGH|MEDIUM"
    }
  ],
  "productionRisks": [
    {
      "title": "",
      "reason": "",
      "severity": "HIGH|MEDIUM"
    }
  ],
  "brokenFlows": [
    {
      "flow": "",
      "reason": ""
    }
  ],
  "mustTest": [
    ""
  ],
  "mergeStatus": "SAFE|REVIEW_REQUIRED|HIGH_RISK",
  "confidenceScore": 95,
  "explanation": "Short summary explaining the merge recommendation"
}

Git Diff:

${truncatedDiff}`;
    }

    private static parseAndNormalizeResponse(rawContent: string): PrImpactAnalysisResult {
        let cleanContent = rawContent.trim();

        // Extract JSON if wrapped in markdown code blocks
        if (cleanContent.startsWith('```')) {
            cleanContent = cleanContent.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
        }

        // Find outer curly braces
        const firstBrace = cleanContent.indexOf('{');
        const lastBrace = cleanContent.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace !== -1) {
            cleanContent = cleanContent.slice(firstBrace, lastBrace + 1);
        }

        let parsed: any;
        try {
            parsed = JSON.parse(cleanContent);
        } catch (err) {
            throw new Error('Failed to parse AI response as valid JSON.');
        }

        const newFeatures = Array.isArray(parsed.newFeatures)
            ? parsed.newFeatures
                .filter((item: any) => item && typeof item.title === 'string' && item.title.trim().length > 0)
                .map((item: any) => ({
                    title: String(item.title).trim(),
                    description: String(item.description || '').trim()
                }))
            : [];

        const criticalChanges = Array.isArray(parsed.criticalChanges)
            ? parsed.criticalChanges
                .filter((item: any) => item && typeof item.title === 'string' && item.title.trim().length > 0)
                .map((item: any) => ({
                    title: String(item.title).trim(),
                    impact: String(item.impact || '').trim(),
                    severity: (item.severity === 'HIGH' || item.severity === 'MEDIUM') ? item.severity : 'MEDIUM'
                }))
            : [];

        const productionRisks = Array.isArray(parsed.productionRisks)
            ? parsed.productionRisks
                .filter((item: any) => item && typeof item.title === 'string' && item.title.trim().length > 0)
                .map((item: any) => ({
                    title: String(item.title).trim(),
                    reason: String(item.reason || '').trim(),
                    severity: (item.severity === 'HIGH' || item.severity === 'MEDIUM') ? item.severity : 'MEDIUM'
                }))
            : [];

        const brokenFlows = Array.isArray(parsed.brokenFlows)
            ? parsed.brokenFlows
                .filter((item: any) => item && (typeof item.flow === 'string' || typeof item.reason === 'string'))
                .map((item: any) => ({
                    flow: String(item.flow || item.title || 'User Flow').trim(),
                    reason: String(item.reason || item.description || '').trim()
                }))
            : [];

        const mustTest = Array.isArray(parsed.mustTest)
            ? parsed.mustTest
                .map((t: any) => (typeof t === 'string' ? t.trim() : (t?.item || t?.flow || '')))
                .filter((t: string) => t.length > 0)
            : [];

        let mergeStatus: 'SAFE' | 'REVIEW_REQUIRED' | 'HIGH_RISK' = 'SAFE';
        if (parsed.mergeStatus === 'HIGH_RISK' || parsed.mergeStatus === 'REVIEW_REQUIRED' || parsed.mergeStatus === 'SAFE') {
            mergeStatus = parsed.mergeStatus;
        } else {
            if (productionRisks.some((r: any) => r.severity === 'HIGH') || criticalChanges.some((c: any) => c.severity === 'HIGH')) {
                mergeStatus = 'HIGH_RISK';
            } else if (productionRisks.length > 0 || criticalChanges.length > 0 || brokenFlows.length > 0) {
                mergeStatus = 'REVIEW_REQUIRED';
            }
        }

        let confidenceScore = typeof parsed.confidenceScore === 'number' ? Math.round(parsed.confidenceScore) : 92;
        if (confidenceScore < 10) { confidenceScore = 90; }
        if (confidenceScore > 100) { confidenceScore = 100; }

        const hasNoProductionImpact =
            newFeatures.length === 0 &&
            criticalChanges.length === 0 &&
            productionRisks.length === 0 &&
            brokenFlows.length === 0;

        let explanation = parsed.explanation ? String(parsed.explanation).trim() : undefined;
        if (!explanation) {
            if (hasNoProductionImpact) {
                explanation = 'No significant functionality or business logic changes found.';
            } else if (mergeStatus === 'SAFE') {
                explanation = 'Changes appear safe with low production risk and standard validation requirements.';
            } else if (mergeStatus === 'HIGH_RISK') {
                explanation = 'High risk modifications detected in critical paths or permission/validation logic. Extensive review and staging testing recommended.';
            } else {
                explanation = 'Critical logic updates detected. Recommended to review and test the highlighted user flows before merging.';
            }
        }

        return {
            newFeatures,
            criticalChanges,
            productionRisks,
            brokenFlows,
            mustTest,
            mergeStatus: hasNoProductionImpact ? 'SAFE' : mergeStatus,
            confidenceScore,
            explanation,
            hasNoProductionImpact,
            analyzedAt: new Date().toISOString()
        };
    }

    private static isDiffTriviallyNonFunctional(diff: string): boolean {
        const lines = diff.split(/\r?\n/);
        const changedLines = lines.filter((line) => (line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---'));
        if (changedLines.length === 0) {
            return true;
        }

        // Check if all changed lines are comments, whitespace, or css/formatting
        const isAllTrivial = changedLines.every((line) => {
            const content = line.slice(1).trim();
            return (
                content.length === 0 ||
                content.startsWith('//') ||
                content.startsWith('/*') ||
                content.startsWith('*') ||
                content.startsWith('<!--') ||
                content.startsWith('#') ||
                content.startsWith('import ') ||
                content.startsWith('export {') ||
                content.includes('eslint-disable') ||
                content.includes('console.log')
            );
        });

        return isAllTrivial;
    }
}
