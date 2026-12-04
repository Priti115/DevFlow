export interface TicketUnderstanding {
    intent: string;
    entities: string[];
    technologies: string[];
    searchTerms: string[];
    likelyFiles: string[];
    likelySymbols: string[];
    intentTerms: string[];
}

export class TicketUnderstandingService {
    public static understand(title: string, description: string): TicketUnderstanding {
        const text = this.stripHtml(`${title || ''} ${description || ''}`);
        const lowerText = text.toLowerCase();
        const entities = this.extractQuotedEntities(text);
        const keywords = this.extractKeywords(text);
        const componentIntent = this.detectComponentIntent(lowerText, keywords, entities);

        if (this.isWebsiteTitleChange(lowerText)) {
            const searchTerms = [...new Set([
                'title',
                'document.title',
                '<title',
                'head',
                'html',
                ...entities,
                ...keywords
            ])];

            return {
                intent: 'UI Metadata Change',
                entities,
                technologies: this.detectTechnologies(lowerText),
                searchTerms,
                likelyFiles: ['index.html', 'public/index.html', 'app.tsx', 'app.jsx', 'main.tsx', 'main.jsx'],
                likelySymbols: ['App', 'title'],
                intentTerms: searchTerms
            };
        }

        if (componentIntent) {
            const terms = [...new Set([...componentIntent.terms, ...keywords, ...entities])];
            return {
                intent: componentIntent.intent,
                entities,
                technologies: this.detectTechnologies(lowerText),
                searchTerms: terms,
                likelyFiles: componentIntent.likelyFiles,
                likelySymbols: componentIntent.likelySymbols,
                intentTerms: componentIntent.terms
            };
        }

        const terms = [...new Set([...keywords, ...entities])];
        return {
            intent: 'General Code Change',
            entities,
            technologies: this.detectTechnologies(lowerText),
            searchTerms: terms,
            likelyFiles: [],
            likelySymbols: terms,
            intentTerms: terms
        };
    }

    private static detectComponentIntent(
        lowerText: string,
        keywords: string[],
        entities: string[]
    ): { intent: string; terms: string[]; likelyFiles: string[]; likelySymbols: string[] } | undefined {
        const allTerms = [...new Set([...keywords, ...entities].map((value) => value.toLowerCase()))];

        if (/(login|signin|sign in|auth|authentication|oauth)/.test(lowerText)) {
            const terms = ['login', 'auth', 'signin', 'authentication'];
            return {
                intent: 'Authentication Issue',
                terms: terms.filter((term) => lowerText.includes(term) || allTerms.includes(term)),
                likelyFiles: ['Login.tsx', 'Login.jsx', 'AuthService.ts', 'auth.ts', 'Authentication.ts', 'Auth.ts'],
                likelySymbols: ['Login', 'Auth', 'Authentication']
            };
        }

        if (/(navbar|nav bar|header)/.test(lowerText)) {
            const terms = ['navbar', 'header', 'nav'];
            return {
                intent: 'Component Rendering Issue',
                terms: terms.filter((term) => lowerText.includes(term) || allTerms.includes(term)),
                likelyFiles: ['Navbar.tsx', 'Navbar.jsx', 'Header.tsx', 'Header.jsx', 'Nav.tsx', 'Nav.jsx'],
                likelySymbols: ['Navbar', 'Header', 'Nav']
            };
        }

        if (/(card|widget|panel)/.test(lowerText)) {
            const terms = ['card', 'panel', 'widget'];
            return {
                intent: 'Component Bug',
                terms: terms.filter((term) => lowerText.includes(term) || allTerms.includes(term)),
                likelyFiles: ['Card.tsx', 'Card.jsx', 'Panel.tsx', 'Widget.tsx'],
                likelySymbols: ['Card', 'Panel', 'Widget']
            };
        }

        if (/(dashboard|profile|sidebar|modal|form)/.test(lowerText)) {
            const terms = ['dashboard', 'profile', 'sidebar', 'modal', 'form'];
            return {
                intent: 'Component Issue',
                terms: terms.filter((term) => lowerText.includes(term) || allTerms.includes(term)),
                likelyFiles: ['Dashboard.tsx', 'Profile.tsx', 'Sidebar.tsx', 'Modal.tsx', 'Form.tsx'],
                likelySymbols: ['Dashboard', 'Profile', 'Sidebar', 'Modal', 'Form']
            };
        }

        return undefined;
    }

    private static isWebsiteTitleChange(text: string): boolean {
        return /\b(change|update|set|rename)\b/.test(text)
            && /\b(website|site|browser|page)?\s*title\b/.test(text);
    }

    private static stripHtml(value: string): string {
        return value.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    }

    private static extractQuotedEntities(text: string): string[] {
        const quoted = [...text.matchAll(/["'“”](.+?)["'“”]/g)].map((match) => match[1].trim());
        const titleTarget = /\b(?:to|as)\s+([A-Z][\w]*(?:\s+[A-Z][\w]*)*)/.exec(text)?.[1];
        return [...new Set([...quoted, ...(titleTarget ? [titleTarget] : [])])];
    }

    private static extractKeywords(text: string): string[] {
        const words = this.stripHtml(text).toLowerCase().match(/\b[a-z][a-z0-9.]{2,}\b/g) || [];
        const stopWords = new Set([
            'the', 'and', 'for', 'with', 'this', 'that', 'you', 'not', 'are', 'from',
            'have', 'but', 'all', 'what', 'can', 'will', 'any', 'which', 'there',
            'has', 'was', 'were', 'they', 'their', 'when', 'how', 'about', 'out',
            'like', 'one', 'then', 'into', 'change', 'update', 'set', 'rename'
        ]);
        return [...new Set(words.filter((word) => !stopWords.has(word)))];
    }

    private static detectTechnologies(text: string): string[] {
        const technologies: string[] = [];
        if (/\breact\b|jsx|tsx/.test(text)) {
            technologies.push('React');
        }
        if (/\bhtml\b|website|browser|page/.test(text)) {
            technologies.push('HTML');
        }
        if (/\btypescript\b|tsx|\.ts\b/.test(text)) {
            technologies.push('TypeScript');
        }
        return technologies;
    }
}
