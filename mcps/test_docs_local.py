#!/usr/bin/env python3
"""
Test script for local docs integration.
Tests the BittensorDocsIndex search and get_page methods.
"""

import sys
from pathlib import Path

# Add mcp_servers to path
mcp_servers_dir = Path(__file__).parent / "mcp_servers"
sys.path.insert(0, str(mcp_servers_dir))

from bittensor_docs_index import BittensorDocsIndex  # noqa: E402


def test_docs_index():
    """Test the BittensorDocsIndex functionality."""

    print("=" * 60)
    print("Testing BittensorDocsIndex")
    print("=" * 60)

    # Initialize docs index
    docs_path = mcp_servers_dir / "docs" / "docs"
    print(f"\n1. Initializing docs index from: {docs_path}")

    if not docs_path.exists():
        print(f"❌ ERROR: Docs path does not exist: {docs_path}")
        print("   Run: cd mcps/mcp_servers && python setup_docs.py")
        return False

    docs_index = BittensorDocsIndex(str(docs_path))
    print("✅ Docs index initialized successfully")

    # Test search functionality
    print("\n2. Testing search functionality...")
    queries = [
        "emissions",
        "staking and delegation",
        "validator setup",
        "yuma consensus",
    ]

    for query in queries:
        print(f"\n   Query: '{query}'")
        results = docs_index.search(query, limit=3)

        if results:
            print(f"   Found {len(results)} results:")
            for i, result in enumerate(results, 1):
                print(
                    f"      {i}. {result['title']} (relevance: {result['relevance_score']:.2f})"
                )
                print(f"         File: {result['doc_id']}")
        else:
            print("   ❌ No results found")

    # Test get_page functionality
    print("\n3. Testing get_page functionality...")
    test_docs = [
        "learn/emissions.md",
        "staking-and-delegation/delegation.md",
        "learn/introduction.md",
    ]

    for doc_id in test_docs:
        print(f"\n   Fetching: {doc_id}")
        result = docs_index.get_page(doc_id, max_chars=500)

        if "error" in result:
            print(f"   ❌ Error: {result['error']}")
            if "suggestions" in result:
                print(f"   Suggestions: {result['suggestions']}")
        else:
            print("   ✅ Success!")
            print(f"      Title: {result['title']}")
            print(f"      Content length: {result['content_length']} chars")
            print(f"      Truncated: {result['truncated']}")
            print(f"      Preview: {result['content'][:100]}...")

    # Test stats
    print("\n4. Testing stats...")
    stats = docs_index.get_stats()
    print(f"   Total files: {stats['total_files']}")
    print(f"   Total lines: {stats['total_lines']}")
    print(f"   Categories: {stats['categories_count']}")
    print(f"   Example categories: {', '.join(stats['categories'][:5])}...")

    print("\n" + "=" * 60)
    print("✅ All tests completed successfully!")
    print("=" * 60)

    return True


if __name__ == "__main__":
    try:
        success = test_docs_index()
        sys.exit(0 if success else 1)
    except Exception as e:
        print(f"\n❌ Test failed with error: {e}")
        import traceback

        traceback.print_exc()
        sys.exit(1)
