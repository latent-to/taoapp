"""
Bittensor Documentation Index and Search Engine

Provides fast local search capabilities for Bittensor developer documentation.
Optimized for MCP tool usage with response format options.
"""

import os
import re
from pathlib import Path
from typing import List, Dict, Any, Optional, Literal
from dataclasses import dataclass, asdict
from functools import lru_cache


@dataclass
class DocumentMetadata:
    """Metadata extracted from a documentation file."""

    path: str
    title: Optional[str] = None
    size_bytes: int = 0
    line_count: int = 0
    category: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class BittensorDocsIndex:
    """Index and search engine for Bittensor documentation."""

    def __init__(self, docs_root: str):
        self.docs_root = Path(docs_root)
        if not self.docs_root.exists():
            raise ValueError(f"Documentation root does not exist: {docs_root}")

    @lru_cache(maxsize=200)
    def get_document_metadata(self, file_path: str) -> DocumentMetadata:
        """Extract metadata from a markdown file with caching."""
        path = Path(file_path)

        try:
            with open(path, "r", encoding="utf-8") as f:
                content = f.read()
                lines = content.split("\n")

            # Extract title from frontmatter or first heading
            title = None
            if lines and lines[0].strip() == "---":
                # Parse YAML frontmatter
                for i, line in enumerate(lines[1:], 1):
                    if line.strip() == "---":
                        break
                    if line.startswith("title:"):
                        title = line.split("title:", 1)[1].strip().strip("\"'")
                        break

            # Fallback to first # heading
            if not title:
                for line in lines:
                    if line.startswith("# "):
                        title = line[2:].strip()
                        break

            # Determine category from path
            try:
                relative_path = path.relative_to(self.docs_root)
                category = (
                    str(relative_path.parts[0])
                    if len(relative_path.parts) > 1
                    else "root"
                )
            except ValueError:
                category = "unknown"

            return DocumentMetadata(
                path=str(path),
                title=title or path.stem,
                size_bytes=path.stat().st_size,
                line_count=len(lines),
                category=category,
            )
        except Exception:
            return DocumentMetadata(path=str(path), title=path.stem)

    def _get_markdown_files(self, search_path: Optional[Path] = None) -> List[Path]:
        """
        Get all markdown files, excluding those starting with underscore.
        Files like _synchronized-halving.md are ignored.
        """
        root = search_path or self.docs_root
        return [f for f in root.rglob("*.md") if not f.name.startswith("_")]

    def _fuzzy_match(self, query: str, text: str) -> float:
        """
        Calculate similarity score between query and text.
        From PR #885 - proven scoring algorithm with stopword filtering.

        Args:
            query: Search query string
            text: Text to match against

        Returns:
            Similarity score between 0.0 and 1.0
        """
        query_lower = query.lower()
        text_lower = text.lower()

        # Exact match bonus
        if query_lower in text_lower:
            return 1.0

        # Common stopwords to ignore in Bittensor context
        stopwords = {
            "the",
            "and",
            "for",
            "with",
            "this",
            "that",
            "from",
            "are",
            "how",
            "what",
            "can",
            "you",
            "will",
            "your",
            "bittensor",
            "in",
            "on",
            "to",
            "a",
        }

        # Word overlap score (filter stopwords)
        query_words = set(
            w for w in query_lower.split() if w not in stopwords and len(w) > 2
        )
        text_words = set(
            w for w in text_lower.split() if w not in stopwords and len(w) > 2
        )

        if query_words:
            overlap = len(query_words & text_words) / len(query_words)
        else:
            overlap = 0.0

        # Sequence similarity (using difflib)
        from difflib import SequenceMatcher

        seq_similarity = SequenceMatcher(None, query_lower, text_lower).ratio()

        # Weighted combination (favor word overlap for keyword matching)
        return (overlap * 0.7) + (seq_similarity * 0.3)

    def _extract_tags(self, file_path: Path) -> List[str]:
        """
        Auto-extract tags/keywords from document content.
        Replaces hardcoded tags from PR #885.

        Args:
            file_path: Path to markdown file

        Returns:
            List of extracted keyword tags
        """
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                content = f.read()

            # Extract first 2000 chars for better keyword coverage (captures more page content)
            preview = content[:2000].lower()

            # Remove common stopwords
            stopwords = {
                "the",
                "and",
                "for",
                "with",
                "this",
                "that",
                "from",
                "are",
                "how",
                "what",
                "can",
                "you",
                "will",
                "your",
            }

            # Extract words (alphanumeric, 3+ chars)
            import re

            words = re.findall(r"\b[a-z]{3,}\b", preview)

            # Count frequency
            from collections import Counter

            word_freq = Counter(word for word in words if word not in stopwords)

            # Get top 20 most common words as tags
            tags = [word for word, count in word_freq.most_common(20)]

            # Also add filename as tag (important for specific queries)
            filename_tags = file_path.stem.lower().replace("-", " ").split()
            tags.extend(
                [tag for tag in filename_tags if len(tag) > 2 and tag not in stopwords]
            )

            return list(set(tags))  # Remove duplicates

        except Exception:
            # Fallback to filename
            return [
                word
                for word in file_path.stem.lower().replace("-", " ").split()
                if len(word) > 2
            ]

    def search_content(
        self,
        query: str,
        case_sensitive: bool = False,
        max_results: int = 10,
        category: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Search for text across documentation files.

        Args:
            query: Search query (supports regex patterns)
            case_sensitive: Enable case-sensitive search
            max_results: Maximum number of files to return
            category: Filter by category/folder

        Returns:
            List of matches with context
        """
        results = []
        flags = 0 if case_sensitive else re.IGNORECASE
        try:
            # Try query as regex pattern first
            pattern = re.compile(query, flags)
        except re.error:
            # If regex is invalid, escape and try as literal string
            pattern = re.compile(re.escape(query), flags)

        # Determine search path
        search_path = self.docs_root / category if category else self.docs_root
        if not search_path.exists():
            return []

        for md_file in self._get_markdown_files(search_path):
            try:
                with open(md_file, "r", encoding="utf-8") as f:
                    content = f.read()
                    lines = content.split("\n")

                matches = []
                for line_num, line in enumerate(lines, 1):
                    if pattern.search(line):
                        # Get context: 2 lines before and after
                        start = max(0, line_num - 3)
                        end = min(len(lines), line_num + 2)
                        context = "\n".join(lines[start:end])

                        matches.append(
                            {
                                "line": line_num,
                                "text": line.strip()[:200],  # Limit line length
                                "context": context[:500],  # Limit context length
                            }
                        )

                        if len(matches) >= 3:  # Max 3 matches per file for conciseness
                            break

                if matches:
                    metadata = self.get_document_metadata(str(md_file))
                    try:
                        relative_path = str(md_file.relative_to(self.docs_root))
                    except ValueError:
                        relative_path = md_file.name

                    results.append(
                        {
                            "file": relative_path,
                            "title": metadata.title,
                            "category": metadata.category,
                            "matches": matches,
                            "match_count": len(matches),
                        }
                    )

                if len(results) >= max_results:
                    break

            except Exception:
                continue

        return results

    def semantic_search(
        self, topic: str, max_results: int = 10
    ) -> List[Dict[str, Any]]:
        """
        Search using weighted scoring with title, tags, content, and category.

        Scoring weights:
        - Title match: 35%
        - Tags match: 25%
        - Content snippet: 30%
        - Category match: 10%

        Args:
            topic: Topic or concept to search for
            max_results: Maximum number of documents to return

        Returns:
            List of relevant documents with relevance scores
        """
        # Get all markdown files (excluding underscore-prefixed files)
        all_docs = []
        for md_file in self._get_markdown_files():
            try:
                metadata = self.get_document_metadata(str(md_file))

                # Extract tags automatically
                tags = self._extract_tags(md_file)

                # Read first 2000 chars for content matching (captures more page content including key info)
                try:
                    with open(md_file, "r", encoding="utf-8") as f:
                        content_snippet = f.read(2000).lower()
                except Exception:
                    content_snippet = ""

                # Calculate score using weighted formula
                scores = []

                # Title match (35% weight)
                title_score = self._fuzzy_match(topic, metadata.title)
                scores.append(title_score * 0.35)

                # Tag matches (25% weight) - get best matching tag
                tag_scores = [self._fuzzy_match(topic, tag) for tag in tags]
                max_tag_score = max(tag_scores) if tag_scores else 0.0
                scores.append(max_tag_score * 0.25)

                # Content snippet match (30% weight)
                content_score = self._fuzzy_match(topic, content_snippet)
                scores.append(content_score * 0.30)

                # Category match (10% weight)
                category_score = self._fuzzy_match(topic, metadata.category or "")
                scores.append(category_score * 0.10)

                # Sum weighted scores
                total_score = sum(scores)

                # Only include if score > 0
                if total_score > 0:
                    try:
                        relative_path = str(md_file.relative_to(self.docs_root))
                    except ValueError:
                        relative_path = md_file.name

                    all_docs.append(
                        {
                            "file": relative_path,
                            "title": metadata.title,
                            "category": metadata.category,
                            "relevance_score": total_score,
                            "match_count": 1,  # For compatibility
                            "matches": [],  # For compatibility
                            "match_reasons": [f"Score: {total_score:.2f}"],
                        }
                    )

            except Exception:
                continue

        # Sort by relevance score (descending)
        all_docs.sort(key=lambda x: x["relevance_score"], reverse=True)

        return all_docs[:max_results]

    def read_document(
        self,
        file_path: str,
        response_format: Literal["summary", "concise", "detailed"] = "concise",
    ) -> Dict[str, Any]:
        """
        Read a documentation file with format options.

        Args:
            file_path: Path to file (relative or absolute)
            response_format:
                - summary: Title, category, preview (~200 tokens)
                - concise: Headers and key sections (~800 tokens)
                - detailed: Full content

        Returns:
            Document content with metadata
        """
        # Handle both relative and absolute paths
        if os.path.isabs(file_path):
            path = Path(file_path)
        else:
            path = self.docs_root / file_path

        # Security: Validate path is within docs_root (prevent path traversal)
        try:
            resolved_path = path.resolve()
            resolved_root = self.docs_root.resolve()

            # Check if resolved path is within docs_root (prevent path traversal)
            # Use is_relative_to() for proper path validation (Python 3.9+)
            try:
                resolved_path.relative_to(resolved_root)
            except ValueError:
                # Path is outside docs_root
                return {
                    "error": f"Document not found: {file_path}",
                    "doc_id": file_path,
                }
        except Exception:
            return {
                "error": f"Document not found: {file_path}",
                "doc_id": file_path,
            }

        if not path.exists():
            # Find similar files for suggestions
            similar = self._find_similar_files(file_path)
            return {
                "error": f"File not found: {file_path}",
                "suggestions": similar[:3] if similar else [],
                "tip": "Use search_bittensor_docs() to find relevant documentation",
            }

        try:
            with open(path, "r", encoding="utf-8") as f:
                lines = f.readlines()

            full_content = "".join(lines)
            metadata = self.get_document_metadata(str(path))

            try:
                relative_path = str(path.relative_to(self.docs_root))
            except ValueError:
                relative_path = path.name

            # Format based on response_format
            if response_format == "summary":
                # Just title, category, and first paragraph
                first_para = full_content.split("\n\n")[0][:300] if full_content else ""
                return {
                    "file": relative_path,
                    "title": metadata.title,
                    "category": metadata.category,
                    "lines": len(lines),
                    "preview": first_para,
                    "format": "summary",
                }

            elif response_format == "concise":
                # Extract headers, code blocks, and key content
                important_lines = []
                in_code_block = False

                for line in full_content.split("\n"):
                    # Keep headers
                    if line.startswith("#"):
                        important_lines.append(line)
                    # Keep code blocks
                    elif line.startswith("```"):
                        in_code_block = not in_code_block
                        important_lines.append(line)
                    elif in_code_block:
                        important_lines.append(line)
                    # Keep lists
                    elif line.strip().startswith(("- ", "* ", "1. ", "2. ", "3. ")):
                        important_lines.append(line)

                # Limit output
                concise_content = "\n".join(important_lines[:150])  # ~800 tokens

                return {
                    "file": relative_path,
                    "title": metadata.title,
                    "category": metadata.category,
                    "lines": len(lines),
                    "content": concise_content,
                    "format": "concise",
                }

            else:  # detailed
                # Limit full content to prevent token overflow
                max_chars = 8000  # ~2000 tokens
                content = full_content[:max_chars]
                if len(full_content) > max_chars:
                    content += "\n\n... [content truncated, use concise format for full structure]"

                return {
                    "file": relative_path,
                    "title": metadata.title,
                    "category": metadata.category,
                    "lines": len(lines),
                    "content": content,
                    "format": "detailed",
                }

        except Exception as e:
            return {"error": f"Error reading file: {str(e)}"}

    def _find_similar_files(self, file_path: str, max_results: int = 3) -> List[str]:
        """Find files with similar names."""
        stem = Path(file_path).stem.lower()
        similar = []

        for md_file in self.docs_root.rglob("*.md"):
            if stem in md_file.stem.lower():
                try:
                    similar.append(str(md_file.relative_to(self.docs_root)))
                except ValueError:
                    similar.append(md_file.name)

        return similar[:max_results]

    def list_categories(self) -> List[Dict[str, Any]]:
        """List all documentation categories with file counts."""
        categories = {}

        for md_file in self.docs_root.rglob("*.md"):
            try:
                relative = md_file.relative_to(self.docs_root)
                if len(relative.parts) > 1:
                    category = relative.parts[0]
                    if category not in categories:
                        categories[category] = {"name": category, "file_count": 0}
                    categories[category]["file_count"] += 1
            except ValueError:
                continue

        return sorted(categories.values(), key=lambda x: x["name"])

    def get_stats(self) -> Dict[str, Any]:
        """Get statistics about the documentation."""
        total_files = 0
        total_lines = 0
        categories = set()

        for md_file in self.docs_root.rglob("*.md"):
            metadata = self.get_document_metadata(str(md_file))
            total_files += 1
            total_lines += metadata.line_count
            if metadata.category:
                categories.add(metadata.category)

        return {
            "total_files": total_files,
            "total_lines": total_lines,
            "categories_count": len(categories),
            "categories": sorted(list(categories)),
        }

    def search(
        self, query: str, limit: int = 12, filters: Optional[Dict] = None
    ) -> List[Dict[str, Any]]:
        """
        Search documentation pages using semantic search.
        Compatible with PR #885 interface for natural_tao_assistant.py.

        Args:
            query: Search query string
            limit: Maximum number of results to return
            filters: Optional filters dict (not currently used)

        Returns:
            List of search result dictionaries with doc_id, title, file_path, snippet, relevance_score
        """
        # Use semantic search internally
        results = self.semantic_search(topic=query, max_results=limit)

        # Format results to match expected interface
        formatted_results = []
        for result in results:
            # Generate content snippet for search results
            try:
                file_path = self.docs_root / result["file"]
                with open(file_path, "r", encoding="utf-8") as f:
                    content = f.read(2000)
                    # Clean frontmatter and get first paragraph
                    lines = content.split("\n")
                    clean_lines = []
                    # Frontmatter must start at line 0 with ---
                    in_frontmatter = lines and lines[0].strip() == "---"
                    frontmatter_closed = False
                    for i, line in enumerate(lines):
                        if line.strip() == "---":
                            if i == 0 and in_frontmatter:
                                # Opening frontmatter delimiter, skip it
                                continue
                            elif in_frontmatter and not frontmatter_closed:
                                # Closing frontmatter delimiter
                                frontmatter_closed = True
                                in_frontmatter = False
                                continue
                            # Otherwise it's a horizontal rule, skip it but don't change state
                            continue
                        if (
                            not in_frontmatter
                            and line.strip()
                            and not line.startswith("#")
                            and not line.startswith("import ")
                        ):
                            clean_lines.append(line.strip())
                        if len(" ".join(clean_lines)) > 500:
                            break
                    snippet = (
                        " ".join(clean_lines)[:500] + "..."
                        if clean_lines
                        else f"Documentation page: {result['title']}"
                    )
            except Exception:
                snippet = f"Documentation page: {result['title']}"

            formatted_results.append(
                {
                    "doc_id": result["file"],  # Use file path as doc_id
                    "title": result["title"],
                    "file_path": result["file"],
                    "snippet": snippet,
                    "relevance_score": result.get("relevance_score", 1.0),
                    "category": result["category"],
                }
            )

        return formatted_results

    def get_page(self, doc_id: str, max_chars: int = 8000) -> Dict[str, Any]:
        """
        Read full page content from local markdown file.
        Compatible with PR #885 interface for MCP tool.

        Args:
            doc_id: Document identifier (file path relative to docs_root)
            max_chars: Maximum characters to return

        Returns:
            Dictionary with doc_id, title, file_path, content, content_length, truncated
        """
        # Handle doc_id as file path
        file_path = doc_id

        # Use read_document with detailed format
        result = self.read_document(file_path, response_format="detailed")

        # Check for error
        if "error" in result:
            return {
                "error": result["error"],
                "doc_id": doc_id,
                "suggestions": result.get("suggestions", []),
            }

        # Extract and clean content
        content = result.get("content", "")

        # Remove frontmatter and clean up MDX/JSX
        content = self._clean_markdown_content(content)

        full_length = len(content)
        truncated = len(content) > max_chars

        if truncated:
            content = content[:max_chars] + "\n\n... [content truncated]"

        # Generate URL for docs.learnbittensor.org (Docusaurus site)
        # Pattern: file_path without .md/.mdx extension
        # Note: .mdx must be replaced before .md since .md is a substring of .mdx
        url_path = result["file"].replace(".mdx", "").replace(".md", "")
        url = f"https://docs.learnbittensor.org/{url_path}"

        return {
            "doc_id": doc_id,
            "title": result["title"],
            "file_path": result["file"],
            "url": url,
            "content": content,
            "content_length": full_length,
            "truncated": truncated,
        }

    def _remove_jsx_components(self, text: str) -> str:
        """
        Remove JSX/React components from text, handling nested components correctly.
        Uses a stack-based approach to match opening and closing tags.

        Args:
            text: Text containing JSX components

        Returns:
            Text with all JSX components removed
        """
        result = []
        i = 0
        while i < len(text):
            # Look for opening JSX tag: <ComponentName ...>
            match = re.match(r"<([A-Z][a-zA-Z]*)([^>]*)>", text[i:])
            if match:
                component_name = match.group(1)
                tag_content = match.group(0)
                i += len(tag_content)

                # Check if it's a self-closing tag
                if tag_content.rstrip().endswith("/>"):
                    # Self-closing tag, skip it
                    continue

                # Find matching closing tag using stack
                stack = [component_name]
                start_pos = i

                while i < len(text) and stack:
                    # Look for opening or closing tags
                    next_tag = re.search(r"</?([A-Z][a-zA-Z]*)([^>]*)>", text[i:])
                    if not next_tag:
                        # No more tags found, break
                        break

                    tag_end = i + next_tag.end()
                    tag_name = next_tag.group(1)
                    full_tag = next_tag.group(0)

                    # Check if it's a closing tag
                    if full_tag.startswith("</"):
                        # Closing tag - check if it matches the top of stack
                        if stack and stack[-1] == tag_name:
                            stack.pop()
                            if not stack:
                                # Found matching closing tag, skip entire component
                                i = tag_end
                                break
                            else:
                                i = tag_end
                        else:
                            # Mismatched closing tag, skip it
                            i = tag_end
                    elif full_tag.rstrip().endswith("/>"):
                        # Self-closing tag, skip it
                        i = tag_end
                    else:
                        # Opening tag - push to stack
                        stack.append(tag_name)
                        i = tag_end

                # If stack is not empty, we didn't find a matching closing tag
                # Skip the opening tag and continue
                if stack:
                    i = start_pos + 1
            else:
                # No JSX tag found, copy character
                result.append(text[i])
                i += 1

        return "".join(result)

    def _clean_markdown_content(self, markdown: str) -> str:
        """
        Clean markdown content by removing frontmatter, imports, and JSX components.

        Args:
            markdown: Raw markdown content

        Returns:
            Cleaned markdown string
        """
        # Remove YAML frontmatter (--- ... ---)
        content = re.sub(r"^---\s*\n.*?\n---\s*\n", "", markdown, flags=re.DOTALL)

        # Remove import statements (common in MDX)
        content = re.sub(r"^import\s+.*?;?\s*$", "", content, flags=re.MULTILINE)

        # Remove JSX/React components (handles nested components correctly)
        content = self._remove_jsx_components(content)
        # Also remove self-closing JSX tags
        content = re.sub(r"<[A-Z][a-zA-Z]*[^/>]*/>", "", content)

        # Clean up excessive whitespace
        content = re.sub(r"\n\s*\n\s*\n+", "\n\n", content)
        content = content.strip()

        return content


if __name__ == "__main__":
    """Test the BittensorDocsIndex functionality."""
    from pathlib import Path

    print("=" * 60)
    print("Testing BittensorDocsIndex")
    print("=" * 60)

    # Initialize docs index
    docs_path = Path(__file__).parent / "docs" / "docs"
    print(f"\n1. Initializing from: {docs_path}")

    if not docs_path.exists():
        print(f"❌ ERROR: Docs path does not exist: {docs_path}")
        print("   Run: python setup_docs.py")
        exit(1)

    docs_index = BittensorDocsIndex(str(docs_path))
    print("✅ Docs index initialized")

    # Test search
    print("\n2. Testing search()...")
    test_queries = ["emissions", "validator staking", "yuma consensus"]

    for query in test_queries:
        print(f"\n   Query: '{query}'")
        results = docs_index.search(query, limit=3)
        if results:
            for i, result in enumerate(results, 1):
                print(f"      {i}. {result['title']}")
                print(f"         File: {result['doc_id']}")
                print(f"         Relevance: {result['relevance_score']:.2f}")
        else:
            print("      No results")

    # Test get_page
    print("\n3. Testing get_page()...")
    test_doc = "learn/emissions.md"
    print(f"\n   Fetching: {test_doc}")

    result = docs_index.get_page(test_doc, max_chars=500)
    if "error" in result:
        print(f"   ❌ Error: {result['error']}")
    else:
        print("   ✅ Success!")
        print(f"      Title: {result['title']}")
        print(f"      Content length: {result['content_length']} chars")
        print(f"      Truncated: {result['truncated']}")
        print(f"      Preview:\n{result['content'][:200]}...")

    # Test stats
    print("\n4. Stats:")
    stats = docs_index.get_stats()
    print(f"   Total files: {stats['total_files']}")
    print(f"   Total lines: {stats['total_lines']}")
    print(f"   Categories: {stats['categories_count']}")

    print("\n" + "=" * 60)
    print("✅ All tests completed!")
    print("=" * 60)
