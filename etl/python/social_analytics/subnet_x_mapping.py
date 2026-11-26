import json
from pathlib import Path

_JSON_FILE = Path(__file__).parent / "subnet_x_mapping.json"


def load_subnet_mapping() -> dict[int, str]:
    """Load subnet X/Twitter mapping from JSON file."""
    if not _JSON_FILE.exists():
        return {}
    with open(_JSON_FILE) as f:
        data = json.load(f)
    # Convert string keys to int
    return {int(k): v for k, v in data.items()}


# For backwards compatibility with existing imports
SUBNET_MAPPING = load_subnet_mapping()
