import * as assert from 'assert';
import * as vscode from 'vscode';
import { FileDiscoveryService } from '../services/FileDiscoveryService';
import { TicketUnderstandingService } from '../services/TicketUnderstandingService';

suite('Context Discovery', () => {
	vscode.window.showInformationMessage('Start all tests.');

	test('detects component intent for rendering issues', () => {
		const understanding = TicketUnderstandingService.understand('Navbar not rendering', 'The navbar component is blank in the header.');

		assert.ok(understanding.searchTerms.includes('navbar'));
		assert.ok(understanding.intentTerms.some((term) => term.toLowerCase() === 'navbar'));
		assert.ok((FileDiscoveryService as any).intentBoost('src/components/Navbar.tsx', understanding) > 0);
	});

	test('excludes infrastructure paths and applies file-type penalties', () => {
		assert.ok((FileDiscoveryService as any).isInfrastructurePath('src/.vscode/settings.json'));
		assert.ok((FileDiscoveryService as any).isInfrastructurePath('node_modules/react/index.js'));
		assert.ok((FileDiscoveryService as any).isInfrastructurePath('src/target/generated.txt'));
		assert.ok((FileDiscoveryService as any).getFileTypeWeight('src/components/Navbar.tsx') > 0);
		assert.ok((FileDiscoveryService as any).getFileTypeWeight('README.md') < 0);
		assert.ok((FileDiscoveryService as any).getFileTypeWeight('package.json') < 0);
	});

	test('returns a suspicious workspace warning for weak matches', () => {
		const result = (FileDiscoveryService as any).evaluateDiscoverySummary([], {
			intent: 'General Code Change',
			entities: [],
			technologies: [],
			searchTerms: ['navbar'],
			likelyFiles: [],
			likelySymbols: [],
			intentTerms: ['navbar']
		});

		assert.ok(result.warning.includes('Current workspace may not contain code related to this ticket'));
		assert.ok(result.confidence < 50);
	});
});
