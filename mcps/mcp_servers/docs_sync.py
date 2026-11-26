from pathlib import Path
from typing import Optional
from dulwich import porcelain
from dulwich.errors import NotGitRepository


REPO_URL = "https://github.com/latent-to/developer-docs.git"
# Target docs directory alongside this file: mcps/mcp_servers/docs
DOCS_DIR = Path(__file__).parent / "docs"


def _ensure_clone_or_open(repo_path: Path, repo_url: str) -> Optional[Path]:
    """
    Ensure the repository exists at repo_path. If it doesn't exist, clone it.
    If it exists and is a git repo, open it. If the directory exists but is not
    a git repo and not empty, skip without modifying existing files.
    """
    try:
        if repo_path.exists():
            # Try opening as a repo
            try:
                porcelain.open_repo_closing(str(repo_path))
                return repo_path
            except NotGitRepository:
                # Directory exists but is not a git repo
                # If empty directory, clone into it; otherwise, skip to avoid cleanup
                if not any(repo_path.iterdir()):
                    porcelain.clone(repo_url, str(repo_path), checkout=True)
                    return repo_path
                print(
                    f"⚠️  {repo_path} exists and is not a git repo; skipping without changes."
                )
                return None
        # Path does not exist; clone fresh
        repo_path.parent.mkdir(parents=True, exist_ok=True)
        porcelain.clone(repo_url, str(repo_path), checkout=True)
        return repo_path
    except Exception as e:
        print(f"❌ Git error during clone/open: {e}")
        return None


def _sync_repo(repo_path: Path, repo_url: str) -> None:
    """
    Fetch and pull latest changes from origin.
    """
    try:
        # Pull latest changes
        porcelain.pull(str(repo_path), repo_url)
        print(f"✅ Documentation repo synced: {repo_path}")
    except Exception as e:
        print(f"❌ Git error during sync: {e}")


def sync_docs() -> None:
    """
    Pull latest changes from the docs repository.
    Non-destructive: does not remove or clean any files.
    """
    print("🔧 Syncing Bittensor documentation...")
    print(f"📁 Target: {DOCS_DIR}")
    repo_path = _ensure_clone_or_open(DOCS_DIR, REPO_URL)
    if repo_path is None:
        return
    _sync_repo(repo_path, REPO_URL)


if __name__ == "__main__":
    sync_docs()
