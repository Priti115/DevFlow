export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingCategory = 'security' | 'quality' | 'dependency';

export interface Finding {
    id: string;
    category: FindingCategory;
    severity: FindingSeverity;
    title: string;
    message: string;
    file?: string;
    line?: number;
    ruleId?: string;
    source: 'eslint' | 'npm-audit' | 'security-scan';
}

export interface ReviewSummary {
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
    total: number;
}

export interface CodeReviewReport {
    generatedAt: string;
    summary: ReviewSummary;
    findings: {
        security: Finding[];
        quality: Finding[];
        dependency: Finding[];
    };
    insights: {
        riskAssessment: string;
        recommendations: string;
    };
    errors: string[];
}
