import { ReactNode } from 'react';
import { AddressDisplay } from '@/components/ui/address-display';

// Validate wallet address format (48 chars, starts with 5, alphanumeric only)
function isValidWalletAddress(address: string): boolean {
    return /^5[a-zA-Z0-9]{47}$/.test(address);
}

// Sanitize URLs to prevent XSS via dangerous URL schemes
export function sanitizeUrl(url: string): string | null {
    // Normalize by trimming all leading/trailing whitespace, including Unicode spaces
    let normalized = url.replace(/^[\s\u0000-\u001F\u007F]+|[\s\u0000-\u001F\u007F]+$/g, '');

    // Reject empty strings after normalization
    if (!normalized) {
        return null;
    }

    // Strip any remaining leading control characters/newlines that might hide the scheme
    normalized = normalized.replace(/^[\u0000-\u001F\u007F]+/, '');

    // Reject protocol-relative URLs (//evil.com) and backslash-based variants
    if (normalized.startsWith('//') || normalized.startsWith('\\\\')) {
        return null;
    }

    // Lowercase for case-insensitive scheme checks
    const lower = normalized.toLowerCase();

    // Reject clearly dangerous schemes regardless of case
    const dangerousSchemes = ['javascript:', 'data:', 'vbscript:', 'file:', 'blob:'];
    if (dangerousSchemes.some(scheme => lower.startsWith(scheme))) {
        return null;
    }

    // Allow relative URLs (safe relative paths without a scheme)
    if (
        normalized.startsWith('/') ||
        normalized.startsWith('#') ||
        normalized.startsWith('./') ||
        normalized.startsWith('../')
    ) {
        return normalized;
    }

    // Allow only specific safe protocols for absolute URLs (whitelist approach)
    try {
        const parsed = new URL(normalized);
        if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
            return normalized;
        }
    } catch {
        // Invalid URL, reject it
    }
    return null;
}

// Format inline markdown (bold, italic, code, wallet addresses, links)
export function formatInlineMarkdown(text: string, showIdenticon = true): ReactNode {
    const parts: ReactNode[] = [];
    let currentText = text;
    let key = 0;

    while (currentText.length > 0) {
        // Wallet addresses (check FIRST, before bold/code so they're not consumed)
        const walletMatch = currentText.match(/\b(5[a-zA-Z0-9]{47})\b/);

        // Markdown links [text](url) - handles URLs with nested parentheses like Wikipedia links
        const linkMatch = currentText.match(/\[([^\]]+)\]\(([^()]*(?:\([^()]*\)[^()]*)*)\)/);

        // Bold text **text**
        const boldMatch = currentText.match(/\*\*(.*?)\*\*/);

        // Inline code `code`
        const codeMatch = currentText.match(/`([^`]+)`/);

        // Find which match comes first
        const matches = [
            { type: 'wallet', match: walletMatch, index: walletMatch?.index ?? Infinity },
            { type: 'link', match: linkMatch, index: linkMatch?.index ?? Infinity },
            { type: 'bold', match: boldMatch, index: boldMatch?.index ?? Infinity },
            { type: 'code', match: codeMatch, index: codeMatch?.index ?? Infinity },
        ].sort((a, b) => a.index - b.index);

        const firstMatch = matches[0];

        if (firstMatch.index === Infinity) {
            // No more matches, add the rest
            parts.push(currentText);
            break;
        }

        // Add text before the match
        const beforeMatch = currentText.slice(0, firstMatch.index);
        if (beforeMatch) {
            parts.push(beforeMatch);
        }

        if (firstMatch.type === 'wallet' && walletMatch) {
            const walletAddress = walletMatch[1];
            // Validate wallet address format before using
            if (isValidWalletAddress(walletAddress)) {
                const encodedAddress = encodeURIComponent(walletAddress);
                // The full address stays visible (head covers all 48 characters);
                // a known label is shown as a tag beside it.
                parts.push(
                    <span
                        key={key++}
                        className="inline-flex"
                        onClick={e => {
                            e.stopPropagation();
                        }}
                    >
                        <AddressDisplay
                            address={walletAddress}
                            href={`/portfolio/${encodedAddress}`}
                            head={48}
                            tail={0}
                            avatar={showIdenticon ? 16 : false}
                            tag="inline"
                            textClassName="text-xs"
                        />
                    </span>
                );
            } else {
                // Invalid wallet format - render as plain text
                parts.push(<span key={key++}>{walletAddress}</span>);
            }
            currentText = currentText.slice((walletMatch.index || 0) + walletMatch[0].length);
        } else if (firstMatch.type === 'link' && linkMatch) {
            const linkText = linkMatch[1];
            const linkUrl = linkMatch[2];
            const safeUrl = sanitizeUrl(linkUrl);
            if (safeUrl) {
                // React automatically escapes text content in JSX, preventing XSS
                // The URL is already validated by sanitizeUrl()
                parts.push(
                    <a
                        key={key++}
                        href={safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-500 underline transition-colors hover:text-blue-600"
                        onClick={e => {
                            e.stopPropagation();
                        }}
                    >
                        {linkText}
                    </a>
                );
            } else {
                // Unsafe URL - render as plain text (React escapes this automatically)
                parts.push(<span key={key++}>{linkText}</span>);
            }
            currentText = currentText.slice((linkMatch.index || 0) + linkMatch[0].length);
        } else if (firstMatch.type === 'bold' && boldMatch) {
            parts.push(
                <strong key={key++} className="text-foreground font-semibold">
                    {formatInlineMarkdown(boldMatch[1], showIdenticon)}
                </strong>
            );
            currentText = currentText.slice((boldMatch.index || 0) + boldMatch[0].length);
        } else if (firstMatch.type === 'code' && codeMatch) {
            parts.push(
                <code key={key++} className="bg-muted rounded px-1 py-0.5 font-mono text-xs">
                    {codeMatch[1]}
                </code>
            );
            currentText = currentText.slice((codeMatch.index || 0) + codeMatch[0].length);
        }
    }

    return parts;
}

function isTableRow(line: string): boolean {
    const t = line.trim();
    return t.startsWith('|') && t.endsWith('|') && t.length > 1;
}

function isTableSeparator(line: string): boolean {
    const t = line.trim();
    if (!t.startsWith('|') || !t.endsWith('|')) return false;
    const cells = t.split('|').slice(1, -1);
    return cells.length > 0 && cells.every(c => /^\s*:?-{1,}:?\s*$/.test(c));
}

function parseTableAlignments(separatorLine: string): ('left' | 'center' | 'right')[] {
    return separatorLine
        .trim()
        .split('|')
        .slice(1, -1)
        .map(c => {
            const t = c.trim();
            if (t.startsWith(':') && t.endsWith(':')) return 'center';
            if (t.endsWith(':')) return 'right';
            return 'left';
        });
}

export function renderMarkdown(content: string, showIdenticon = true): ReactNode {
    const lines = content.split('\n');
    const elements: ReactNode[] = [];
    let currentParagraph: string[] = [];
    let inCodeBlock = false;
    let codeBlockLines: string[] = [];
    let codeBlockLang = '';

    const flushParagraph = () => {
        if (currentParagraph.length > 0) {
            const paragraphText = currentParagraph.join('\n');
            elements.push(
                <div key={elements.length} className="mb-2 last:mb-0">
                    {formatInlineMarkdown(paragraphText, showIdenticon)}
                </div>
            );
            currentParagraph = [];
        }
    };

    const pushCodeBlock = (lang: string, codeLines: string[]) => {
        elements.push(
            <div
                key={elements.length}
                className="bg-muted/50 border-border mb-2 overflow-x-auto rounded-md border"
            >
                {lang && (
                    <div className="text-muted-foreground border-border border-b px-3 py-1 font-mono text-xs">
                        {lang}
                    </div>
                )}
                <pre className="overflow-x-auto p-3">
                    <code className="text-foreground font-mono text-xs whitespace-pre">
                        {codeLines.join('\n')}
                    </code>
                </pre>
            </div>
        );
    };

    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        const trimmedLine = line.trim();

        // Fenced code blocks
        if (trimmedLine.startsWith('```')) {
            if (!inCodeBlock) {
                flushParagraph();
                inCodeBlock = true;
                codeBlockLang = trimmedLine.slice(3).trim();
                codeBlockLines = [];
                i++;
                continue;
            } else {
                inCodeBlock = false;
                pushCodeBlock(codeBlockLang, codeBlockLines);
                codeBlockLines = [];
                codeBlockLang = '';
                i++;
                continue;
            }
        }

        if (inCodeBlock) {
            codeBlockLines.push(line);
            i++;
            continue;
        }

        // GFM tables: header row followed by separator row
        if (isTableRow(trimmedLine) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
            flushParagraph();
            const headerCells = trimmedLine
                .split('|')
                .slice(1, -1)
                .map(c => c.trim());
            const alignments = parseTableAlignments(lines[i + 1]);

            const bodyRows: string[][] = [];
            let j = i + 2;
            while (j < lines.length && isTableRow(lines[j].trim())) {
                bodyRows.push(
                    lines[j]
                        .trim()
                        .split('|')
                        .slice(1, -1)
                        .map(c => c.trim())
                );
                j++;
            }

            elements.push(
                <div key={elements.length} className="mb-2 overflow-x-auto">
                    <table className="w-full border-collapse text-sm">
                        <thead>
                            <tr className="border-border border-b">
                                {headerCells.map((cell, ci) => (
                                    <th
                                        key={ci}
                                        className="text-muted-foreground px-3 py-1.5 text-xs font-semibold"
                                        style={{ textAlign: alignments[ci] || 'left' }}
                                    >
                                        {formatInlineMarkdown(cell, showIdenticon)}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {bodyRows.map((row, ri) => (
                                <tr key={ri} className="border-border/50 border-b last:border-b-0">
                                    {row.map((cell, ci) => (
                                        <td
                                            key={ci}
                                            className="px-3 py-1.5 text-xs"
                                            style={{
                                                textAlign: alignments[ci] || 'left',
                                            }}
                                        >
                                            {formatInlineMarkdown(cell, showIdenticon)}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );

            i = j;
            continue;
        }

        // Headers
        if (trimmedLine.startsWith('### ')) {
            flushParagraph();
            elements.push(
                <h3 key={elements.length} className="mb-1 text-sm font-bold">
                    {formatInlineMarkdown(trimmedLine.slice(4), showIdenticon)}
                </h3>
            );
        } else if (trimmedLine.startsWith('## ')) {
            flushParagraph();
            elements.push(
                <h2 key={elements.length} className="mb-2 text-base font-bold">
                    {formatInlineMarkdown(trimmedLine.slice(3), showIdenticon)}
                </h2>
            );
        } else if (trimmedLine.startsWith('# ')) {
            flushParagraph();
            elements.push(
                <h1 key={elements.length} className="mb-2 text-lg font-bold">
                    {formatInlineMarkdown(trimmedLine.slice(2), showIdenticon)}
                </h1>
            );
        }
        // Numbered lists
        else if (/^\d+\.\s/.test(trimmedLine)) {
            flushParagraph();
            const num = trimmedLine.match(/^(\d+)\.\s/)![1];
            const listContent = trimmedLine.replace(/^\d+\.\s/, '');
            elements.push(
                <div key={elements.length} className="mb-1 flex">
                    <span className="text-muted-foreground mr-2 min-w-[1.5em] text-right">
                        {num}.
                    </span>
                    <span>{formatInlineMarkdown(listContent, showIdenticon)}</span>
                </div>
            );
        }
        // Bullet list items
        else if (trimmedLine.startsWith('- ') || trimmedLine.startsWith('* ')) {
            flushParagraph();
            elements.push(
                <div key={elements.length} className="mb-1">
                    <span className="mr-2">•</span>
                    {formatInlineMarkdown(trimmedLine.slice(2), showIdenticon)}
                </div>
            );
        }
        // Horizontal rules
        else if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmedLine)) {
            flushParagraph();
            elements.push(<hr key={elements.length} className="border-border my-3 border-t" />);
        }
        // Empty lines
        else if (trimmedLine === '') {
            flushParagraph();
        }
        // Regular content
        else {
            currentParagraph.push(line);
        }

        i++;
    }

    // Handle unclosed code block (common during streaming)
    if (inCodeBlock && codeBlockLines.length > 0) {
        pushCodeBlock(codeBlockLang, codeBlockLines);
    }

    flushParagraph();
    return elements;
}
