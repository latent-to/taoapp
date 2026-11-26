"""
Readable text out of raw Discord message markup, and the leak check that guards
what the summary model writes back.

The model never sees a raw Discord id: mentions become names, channels become
#names, timestamps become ISO times. Links and domain-shaped words become
"[link]" before the model sees them, so a message like "claim at evil.xyz"
cannot be carried into a digest shown to investors.
"""

import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Mapping

LINK_PLACEHOLDER = "[link]"
FILE_PLACEHOLDER = "[file]"
PLACEHOLDERS = (LINK_PLACEHOLDER, FILE_PLACEHOLDER)

# IANA root zone list (https://data.iana.org/TLD/tlds-alpha-by-domain.txt),
# lowercased, IDN entries dropped. A dotted word with an ASCII ending only
# counts as a domain when that ending is a real top-level domain, so usernames
# like "joseph.lay" stay. File names that end in a real TLD ("install.sh") are
# treated as domains on purpose: a scam domain must never slip through.
_TLDS = frozenset(
    line.strip()
    for line in (Path(__file__).parent / "iana_tlds.txt").read_text().splitlines()
    if line.strip() and not line.startswith("#")
)
# Real TLDs that are code file extensions in developer channels ("miner.py").
# In the model's input they become "[file]": the model keeps the fact that a
# file is meant, and still never sees anything shaped like a domain.
_CODE_FILE_TLDS = frozenset({"py", "rs", "md", "sh"})

_USER_MENTION = re.compile(r"<@!?(\d+)>")
_ROLE_MENTION = re.compile(r"<@&\d+>")
_CHANNEL_MENTION = re.compile(r"<#(\d+)>")
_TIMESTAMP = re.compile(r"<t:(-?\d+)(?::[tTdDfFsSR])?>")
_CUSTOM_EMOJI = re.compile(r"<a?:(\w+):\d+>")

_URL = re.compile(r"(?:https?://|www\.)\S+", re.IGNORECASE)
# Labels may be non-ASCII (internationalized domains); the last label is
# letters or punycode.
_DOTTED_WORD = re.compile(
    r"\b(?:[^\W_](?:[\w-]*[^\W_])?\.)+(xn--[a-z0-9-]{1,59}|[^\W\d_]{2,24})\b",
    re.IGNORECASE,
)

_LONG_DIGITS = re.compile(r"\d{17,}")
_SS58 = re.compile(r"\b5[1-9A-HJ-NP-Za-km-z]{47}\b")
_HEX_HASH = re.compile(r"\b0x[0-9a-fA-F]{16,}\b")


def _is_domain(match: re.Match) -> bool:
    tld = match.group(1).lower()
    if tld.startswith("xn--") or not tld.isascii():
        return True
    return tld in _TLDS


def _has_domain(text: str) -> bool:
    return any(_is_domain(m) for m in _DOTTED_WORD.finditer(text))


def _scrub_dotted_word(match: re.Match) -> str:
    if not _is_domain(match):
        return match.group(0)
    # Two sentences joined without a space ("deployed.No more") are scrubbed
    # too: any rule that keeps them also keeps "Taoclaim.Xyz".
    if match.group(1).lower() in _CODE_FILE_TLDS:
        return FILE_PLACEHOLDER
    return LINK_PLACEHOLDER


def scrub_links(text: str) -> str:
    """Replace URLs and domains with placeholders the model reads but never repeats."""
    text = _URL.sub(LINK_PLACEHOLDER, text)
    return _DOTTED_WORD.sub(_scrub_dotted_word, text)


def _iso_from_unix(match: re.Match) -> str:
    try:
        moment = datetime.fromtimestamp(int(match.group(1)), tz=timezone.utc)
    except (OverflowError, OSError, ValueError):
        return "a time"
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def resolve_markup(
    content: str,
    mention_names: Mapping[str, str],
    channel_names: Mapping[str, str],
) -> str:
    """Turn Discord markup into readable text with no raw ids or links.

    mention_names maps a user id to the name Discord sent with the message
    (global_name, else username); channel_names maps a channel id to its name.
    """
    text = _USER_MENTION.sub(
        lambda m: (
            f"@{mention_names[m.group(1)]}"
            if mention_names.get(m.group(1))
            else "someone"
        ),
        content,
    )
    text = _ROLE_MENTION.sub("@role", text)
    text = _CHANNEL_MENTION.sub(
        lambda m: (
            f"#{channel_names[m.group(1)]}"
            if channel_names.get(m.group(1))
            else "#channel"
        ),
        text,
    )
    text = _TIMESTAMP.sub(_iso_from_unix, text)
    text = _CUSTOM_EMOJI.sub(lambda m: f":{m.group(1)}:", text)
    return scrub_links(text)


def find_leaks(text: str) -> list[str]:
    """Names of the things in text that must never reach a reader."""
    checks = (
        ("long_digits", _LONG_DIGITS),
        ("ss58_address", _SS58),
        ("hex_hash", _HEX_HASH),
        ("url", _URL),
    )
    leaks = [name for name, pattern in checks if pattern.search(text)]
    if _has_domain(text):
        leaks.append("domain")
    if any(placeholder in text for placeholder in PLACEHOLDERS):
        leaks.append("placeholder")
    return leaks
