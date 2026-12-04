export interface NewFeatureItem {
    title: string;
    description: string;
}

export interface CriticalChangeItem {
    title: string;
    impact: string;
    severity: 'HIGH' | 'MEDIUM';
}

export interface ProductionRiskItem {
    title: string;
    reason: string;
    severity: 'HIGH' | 'MEDIUM';
}

export interface BrokenFlowItem {
    flow: string;
    reason: string;
}

export interface DiffStats {
    filesChanged: number;
    insertions: number;
    deletions: number;
    sourceBranch?: string;
    targetBranch?: string;
}

export interface PrImpactAnalysisResult {
    newFeatures: NewFeatureItem[];
    criticalChanges: CriticalChangeItem[];
    productionRisks: ProductionRiskItem[];
    brokenFlows: BrokenFlowItem[];
    mustTest: string[];
    mergeStatus: 'SAFE' | 'REVIEW_REQUIRED' | 'HIGH_RISK';
    confidenceScore: number;
    explanation?: string;
    hasNoProductionImpact?: boolean;
    analyzedAt?: string;
    diffStats?: DiffStats;
}
