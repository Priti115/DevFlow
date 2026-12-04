import * as vscode from 'vscode';
import { Ticket } from '../types/ticket';
import { ContentMatch, ContentSearchService } from './ContentSearchService';
import { MethodDiscoveryService, RelevantMethod } from './MethodDiscoveryService';
import { SymbolMatch, SymbolSearchService } from './SymbolSearchService';
import { TicketUnderstanding, TicketUnderstandingService } from './TicketUnderstandingService';

export interface DiscoveredFile {
    path: string;
    relativePath: string;
    score: number;
    matchedSymbols: Array<Pick<SymbolMatch, 'symbol' | 'kind' | 'line'>>;
    relevantMethods: RelevantMethod[];
    reasoning: string[];
}

export interface DiscoveryResult {
    files: DiscoveredFile[];
    symbols: SymbolMatch[];
    methods: RelevantMethod[];
    reasoning: string[];
    confidence: number;
    warning: string;
}

type CandidateFile = DiscoveredFile & {
    pathScore: number;
    contentScore: number;
    symbolScore: number;
    intentScore: number;
    rawScore: number;
};

export class FileDiscoveryService {
    private static readonly infrastructurePattern = /(^|\/)(\.vscode|\.git|node_modules|dist|build|out|coverage|\.next|target)(\/|$)/i;

    public static async findRelevantFiles(ticket: Ticket): Promise<DiscoveryResult> {
        const understanding = TicketUnderstandingService.understand(ticket.title, ticket.description);
        const searchTerms = [...new Set((understanding.searchTerms ?? []).filter(Boolean))];
        if (searchTerms.length === 0) {
            const warning = 'Warning: Current workspace may not contain code related to this ticket. Verify that the correct repository/project is open.';
            return {
                files: [],
                symbols: [],
                methods: [],
                reasoning: ['No useful search terms were extracted from the ticket.'],
                confidence: 0,
                warning
            };
        }

        const excludePattern = '**/{.vscode,.git,node_modules,dist,build,out,coverage,.next,target}/**';
        const workspaceFiles = await vscode.workspace.findFiles('**/*', excludePattern, 1500);
        const candidates = new Map<string, CandidateFile>();

        for (const uri of workspaceFiles) {
            const relativePath = vscode.workspace.asRelativePath(uri);
            if (this.isInfrastructurePath(relativePath)) {
                continue;
            }

            const pathScore = this.calculatePathScore(relativePath, searchTerms, understanding);
            if (pathScore > 0 || this.isLikelyFile(relativePath, understanding)) {
                const file = this.ensureCandidate(candidates, uri.fsPath, relativePath);
                file.pathScore += pathScore;
                file.intentScore += this.intentBoost(relativePath, understanding);
                if (pathScore > 0) {
                    file.reasoning.push('Filename or path matched ticket search terms.');
                }
                if (this.isLikelyFile(relativePath, understanding)) {
                    file.reasoning.push(`Matched ${understanding.intent} likely-file pattern.`);
                }
            }
        }

        const [contentMatches, symbols] = await Promise.all([
            ContentSearchService.searchContent(searchTerms),
            SymbolSearchService.searchSymbols([...new Set([...searchTerms, ...understanding.likelySymbols])])
        ]);

        for (const match of contentMatches) {
            const relativePath = vscode.workspace.asRelativePath(match.filePath);
            if (this.isInfrastructurePath(relativePath)) {
                continue;
            }

            const file = this.ensureCandidate(candidates, match.filePath, relativePath);
            file.contentScore += match.score;
            file.reasoning.push(match.reason);
        }

        for (const symbol of symbols) {
            const relativePath = vscode.workspace.asRelativePath(symbol.file);
            if (this.isInfrastructurePath(relativePath)) {
                continue;
            }

            const file = this.ensureCandidate(candidates, symbol.file, relativePath);
            file.symbolScore += symbol.score;
            file.matchedSymbols.push({
                symbol: symbol.symbol,
                kind: symbol.kind,
                line: symbol.line
            });
            file.reasoning.push(`Matched ${symbol.kind.toLowerCase()} ${symbol.symbol}.`);
        }

        const rankedFiles = [...candidates.values()]
            .map((file) => {
                const weightedScore = this.hybridScore(file) + file.intentScore + this.getFileTypeWeight(file.relativePath);
                return { ...file, rawScore: weightedScore };
            })
            .filter((file) => file.rawScore > 0)
            .sort((a, b) => b.rawScore - a.rawScore);

        const topFiles = rankedFiles.slice(0, 10);
        const methods = await MethodDiscoveryService.findRelevantMethods(
            topFiles.map((file) => file.path),
            searchTerms
        );

        for (const file of topFiles) {
            file.relevantMethods = methods.filter((method) => method.file === file.path).slice(0, 5);
        }

        const evaluation = this.evaluateDiscoverySummary(topFiles, understanding);
        const maxScore = topFiles[0]?.rawScore ?? 1;
        const files = topFiles.map(({ pathScore, contentScore, symbolScore, intentScore, rawScore, ...file }) => ({
            ...file,
            score: maxScore > 0 ? (rawScore / maxScore) * 0.99 : 0
        }));

        return {
            files,
            symbols,
            methods,
            reasoning: this.buildReasoning(understanding, files, contentMatches),
            confidence: evaluation.confidence,
            warning: evaluation.warning
        };
    }

    public static isInfrastructurePath(relativePath: string): boolean {
        const normalized = relativePath.replace(/\\/g, '/');
        return this.infrastructurePattern.test(normalized);
    }

    public static getFileTypeWeight(relativePath: string): number {
        const normalized = relativePath.replace(/\\/g, '/');
        if (this.isInfrastructurePath(normalized)) {
            return -100;
        }

        const fileName = normalized.split('/').pop()?.toLowerCase() || '';

        if (/\.(tsx|jsx)$/i.test(fileName)) {
            return 50;
        }
        if (/\.(ts|js)$/i.test(fileName)) {
            return 40;
        }
        if (/(service|services|auth|api|repository|controller|controllers|routes?)/i.test(normalized)) {
            return 35;
        }
        if (/\.(css|scss|sass|less)$/i.test(fileName)) {
            return 20;
        }
        if (fileName === 'readme.md') {
            return -30;
        }
        if (fileName === 'package.json') {
            return -40;
        }
        if (/\.json$/i.test(fileName)) {
            return -50;
        }

        return 0;
    }

    private static ensureCandidate(
        candidates: Map<string, CandidateFile>,
        path: string,
        relativePath: string
    ): CandidateFile {
        const existing = candidates.get(path);
        if (existing) {
            return existing;
        }

        const file: CandidateFile = {
            path,
            relativePath,
            score: 0,
            pathScore: 0,
            contentScore: 0,
            symbolScore: 0,
            intentScore: 0,
            rawScore: 0,
            matchedSymbols: [],
            relevantMethods: [],
            reasoning: []
        };
        candidates.set(path, file);
        return file;
    }

    private static calculatePathScore(
        relativePath: string,
        searchTerms: string[],
        understanding: TicketUnderstanding
    ): number {
        const lowerPath = relativePath.toLowerCase();
        const fileName = lowerPath.split(/[\\/]/).pop() || '';
        let score = 0;

        for (const term of searchTerms.map((value) => value.toLowerCase())) {
            if (!term || term.length < 2) {
                continue;
            }

            if (fileName.includes(term)) {
                score += 8;
            } else if (lowerPath.includes(term)) {
                score += 3;
            }
        }

        for (const term of understanding.intentTerms ?? []) {
            const lowerTerm = term.toLowerCase();
            if (!lowerTerm || lowerTerm.length < 2) {
                continue;
            }

            if (fileName.includes(lowerTerm)) {
                score += 14;
            } else if (lowerPath.includes(lowerTerm)) {
                score += 8;
            }
        }

        if (this.isLikelyFile(relativePath, understanding)) {
            score += 12;
        }

        return score;
    }

    private static hybridScore(file: CandidateFile): number {
        return 0.3 * file.pathScore + 0.4 * file.contentScore + 0.3 * file.symbolScore;
    }

    public static intentBoost(relativePath: string, understanding: TicketUnderstanding): number {
        const normalized = relativePath.replace(/\\/g, '/').toLowerCase();
        const fileName = normalized.split('/').pop() || '';

        if (!understanding.intentTerms?.length) {
            return 0;
        }

        let score = 0;
        for (const term of understanding.intentTerms) {
            const lowerTerm = term.toLowerCase();
            if (!lowerTerm) {
                continue;
            }

            if (fileName.includes(lowerTerm)) {
                score += 18;
            } else if (normalized.includes(lowerTerm)) {
                score += 8;
            }
        }

        if (understanding.intent === 'UI Metadata Change') {
            const titleFiles = ['index.html', 'public/index.html', 'app.tsx', 'app.jsx', 'main.tsx', 'main.jsx'];
            if (titleFiles.includes(fileName)) {
                score += 25;
            }
        }

        return score;
    }

    private static isLikelyFile(relativePath: string, understanding: TicketUnderstanding): boolean {
        const normalized = relativePath.replace(/\\/g, '/').toLowerCase();
        return understanding.likelyFiles.some((likelyFile) => normalized.endsWith(likelyFile.toLowerCase()));
    }

    private static evaluateDiscoverySummary(
        files: CandidateFile[],
        understanding: TicketUnderstanding
    ): { confidence: number; warning: string } {
        const topScore = files[0]?.rawScore ?? 0;
        const hasHighConfidenceFiles = files.some((file) => file.rawScore >= 45);
        const hasMeaningfulMatch = understanding.searchTerms.some((term) => {
            const value = term.toLowerCase();
            return value.length >= 3 && !['the', 'and', 'for', 'with', 'this', 'that'].includes(value);
        });

        if (!hasHighConfidenceFiles || topScore < 35 || !hasMeaningfulMatch) {
            return {
                confidence: Math.max(0, Math.min(49, Math.round(topScore * 1.2))),
                warning: 'Warning: Current workspace may not contain code related to this ticket. Verify that the correct repository/project is open.'
            };
        }

        const confidence = Math.max(0, Math.min(100, Math.round(topScore * 1.15)));
        return {
            confidence,
            warning: confidence < 50
                ? 'Warning: Current workspace may not contain code related to this ticket. Verify that the correct repository/project is open.'
                : ''
        };
    }

    private static buildReasoning(
        understanding: TicketUnderstanding,
        files: DiscoveredFile[],
        contentMatches: ContentMatch[]
    ): string[] {
        const reasoning = [`Ticket intent: ${understanding.intent}.`];
        if (understanding.intent === 'UI Metadata Change') {
            reasoning.push('Ticket appears related to website title metadata.');
        }

        for (const file of files.slice(0, 5)) {
            const matches = contentMatches.filter((match) => match.filePath === file.path);
            if (matches.length > 0) {
                reasoning.push(matches[0].reason);
            } else if (this.isLikelyFile(file.relativePath, understanding)) {
                reasoning.push(`${file.relativePath} is a likely file for ${understanding.intent}.`);
            }
        }

        return [...new Set(reasoning)];
    }
}
