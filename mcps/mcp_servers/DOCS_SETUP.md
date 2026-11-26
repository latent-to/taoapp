# Documentation Setup

The Savant assistant uses local Bittensor documentation for answering questions.

## Quick Setup

Run the setup script to download the latest docs:

```bash
cd mcps/mcp_servers
python3 docs_sync.py
```

This clones or updates `latent-to/developer-docs` in `mcps/mcp_servers/docs/`.
The local search engine reads the downloaded Markdown files without needing
network requests during searches.

## Why Local Docs?

- **Fast**: No HTTP requests (instant search)
- **Reliable**: Works offline
- **Up-to-date**: Run `docs_sync.py` anytime to pull latest docs
- **Zero maintenance**: Auto-discovers all docs, no hardcoded lists

## Directory Structure

```
mcps/mcp_servers/
├── docs_sync.py          # Run this to install/update docs
├── bittensor_docs_index.py # Search engine for local docs
└── docs/                   # Git repo (gitignored)
    └── docs/               # Actual markdown files
        ├── learn/
        ├── subnets/
        ├── validators/
        └── ...
```

## Verification

After running setup, verify:

```bash
python3 -c "from bittensor_docs_index import BittensorDocsIndex; idx = BittensorDocsIndex('docs/docs'); print(f'Found {len(list(idx.docs_root.rglob(\"*.md\")))} docs')"
```

The command prints the number of Markdown files in the downloaded documentation.

## Updating Docs

To get the latest documentation:

```bash
cd mcps/mcp_servers
python3 docs_sync.py  # Will pull latest from main branch
```

