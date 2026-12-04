import * as assert from 'assert';
import { GroqService } from '../services/GroqService';
import { GitDiffService } from '../services/GitDiffService';

suite('PR Impact Analyzer Test Suite', () => {

    test('GroqService parse and normalization for full payload', async () => {
        const sampleResponse = JSON.stringify({
            newFeatures: [
                { title: 'Inventory Validation', description: 'Added inventory validation prior to checkout' }
            ],
            criticalChanges: [
                { title: 'Checkout Service', impact: 'Checkout now depends on inventory validation', severity: 'HIGH' }
            ],
            productionRisks: [
                { title: 'Timeout Risk', reason: 'Checkout may fail if inventory times out', severity: 'HIGH' }
            ],
            brokenFlows: [
                { flow: 'Checkout', reason: 'Dependent on third party response' }
            ],
            mustTest: ['Checkout', 'Inventory API'],
            mergeStatus: 'HIGH_RISK',
            confidenceScore: 94
        });

        const normalized = (GroqService as any).parseAndNormalizeResponse(sampleResponse);
        assert.strictEqual(normalized.newFeatures.length, 1);
        assert.strictEqual(normalized.criticalChanges.length, 1);
        assert.strictEqual(normalized.criticalChanges[0].severity, 'HIGH');
        assert.strictEqual(normalized.productionRisks.length, 1);
        assert.strictEqual(normalized.brokenFlows.length, 1);
        assert.strictEqual(normalized.mustTest.length, 2);
        assert.strictEqual(normalized.mergeStatus, 'HIGH_RISK');
        assert.strictEqual(normalized.confidenceScore, 94);
        assert.strictEqual(normalized.hasNoProductionImpact, false);
    });

    test('GroqService handles markdown codeblock wrapping', () => {
        const wrappedJson = '```json\n{\n  "newFeatures": [],\n  "criticalChanges": [],\n  "productionRisks": [],\n  "brokenFlows": [],\n  "mustTest": [],\n  "mergeStatus": "SAFE",\n  "confidenceScore": 96\n}\n```';
        const normalized = (GroqService as any).parseAndNormalizeResponse(wrappedJson);
        assert.strictEqual(normalized.mergeStatus, 'SAFE');
        assert.strictEqual(normalized.confidenceScore, 96);
        assert.strictEqual(normalized.hasNoProductionImpact, true);
    });

    test('GroqService detects trivially non-functional diffs (no-noise rule)', () => {
        const commentDiff = `
diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,4 @@
+// This is a comment update
// Another comment
        `;
        const isTrivial = (GroqService as any).isDiffTriviallyNonFunctional(commentDiff);
        assert.strictEqual(isTrivial, true);
    });

    test('GitDiffService computes stats accurately', () => {
        const diff = `
diff --git a/src/file1.ts b/src/file1.ts
--- a/src/file1.ts
+++ b/src/file1.ts
@@ -1,2 +1,3 @@
-old line
+new line 1
+new line 2
        `;
        const stats = (GitDiffService as any).computeStats(diff, 'feature-branch', 'main');
        assert.strictEqual(stats.filesChanged, 1);
        assert.strictEqual(stats.insertions, 2);
        assert.strictEqual(stats.deletions, 1);
        assert.strictEqual(stats.sourceBranch, 'feature-branch');
        assert.strictEqual(stats.targetBranch, 'main');
    });

    test('GroqService key validation rejects placeholder keys', () => {
        assert.strictEqual((GroqService as any).isValidKey('YOUR_GROQ_API_KEY'), false);
        assert.strictEqual((GroqService as any).isValidKey('gsk_xxxxxxxxxxxxxxxxxxxxx'), false);
        assert.strictEqual((GroqService as any).isValidKey(''), false);
        assert.strictEqual((GroqService as any).isValidKey('gsk_validrealapikey123456789'), true);
    });
});
