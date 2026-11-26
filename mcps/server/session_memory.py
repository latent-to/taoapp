"""
Session Memory System for Savant MCP Bot

Components:
1. SessionMemory - Conversation state with rolling window (last N full turns, where N = SUMMARY_INTERVAL - 1)
2. ToolResultCache - 3-minute TTL cache for expensive tool results
3. EntityExtractor - Regex-based extraction of coldkeys and netuids
4. SessionMemoryManager - Orchestrates memory updates, entity tracking, and LLM summarization

Key behaviors:
- Rolling window keeps last (SUMMARY_INTERVAL - 1) full turns (user + savant) for immediate context (default: 3 turns)
- Entities (coldkeys, netuids) are extracted from messages and tool results
- LLM summarization runs every N turns (configurable via SAVANT_SUMMARY_INTERVAL env var, default: 4)
- On session load, only essential data is persisted; rolling window is rebuilt from messages
"""

import hashlib
import json
import os
import re
import time
from dataclasses import dataclass, field
from typing import Any

from openai import OpenAI


# Lazy import to avoid circular dependency with natural_tao_assistant.py
def _get_summary_model():
    """Get summary model from natural_tao_assistant config."""
    try:
        from natural_tao_assistant import SUMMARY_MODEL

        return SUMMARY_MODEL
    except ImportError:
        return os.getenv("SUMMARY_MODEL", "openai/gpt-oss-20b:nitro")


def _get_summary_interval():
    """Get summary interval from natural_tao_assistant config."""
    try:
        from natural_tao_assistant import SUMMARY_INTERVAL

        return SUMMARY_INTERVAL
    except ImportError:
        return int(os.getenv("SAVANT_SUMMARY_INTERVAL", "4"))


def create_summary_client() -> OpenAI:
    """Create client for summarization using the shared provider router."""
    try:
        from natural_tao_assistant import create_openai_client

        return create_openai_client(_get_summary_model())
    except ImportError:
        openrouter_api_key = os.getenv("OPENROUTER_API_KEY")
        if not openrouter_api_key:
            raise ValueError("OPENROUTER_API_KEY not found in environment")
        return OpenAI(
            api_key=openrouter_api_key, base_url="https://openrouter.ai/api/v1"
        )


@dataclass
class SessionMemory:
    """
    Session memory state with hybrid rolling window.

    Fields:
    - recent_turns: Last (SUMMARY_INTERVAL - 1) full turns (user + Savant) for immediate context (default: 3 turns)
    - entities: Extracted coldkeys and netuids
    - summary: LLM-generated summary {"user_intent", "turn_summaries": []}
    - last_summary_turn: Turn number when summary was last generated
    - turn_count: Total conversation turns

    Note: recent_turns are rebuilt from savant_chat_messages
    on session load to avoid storing duplicate data.
    """

    recent_turns: list = field(default_factory=list)
    entities: dict = field(default_factory=lambda: {"coldkeys": [], "netuids": []})
    summary: dict | None = None  # {"user_intent": "", "turn_summaries": []}
    last_summary_turn: int = 0
    turn_count: int = 0

    def to_dict(self) -> dict:
        """Convert to dictionary for ClickHouse persistence.

        Only persists essential data - rolling window is rebuilt from messages.
        """
        return {
            "entities": self.entities,
            "summary": self.summary,
            "last_summary_turn": self.last_summary_turn,
            "turn_count": self.turn_count,
        }

    @classmethod
    def from_dict(cls, data: dict) -> "SessionMemory":
        """Create SessionMemory from persisted dictionary."""
        return cls(
            recent_turns=[],
            entities=data.get("entities", {"coldkeys": [], "netuids": []}),
            summary=data.get("summary"),
            last_summary_turn=data.get("last_summary_turn")
            or data.get("lastSummaryTurn")
            or 0,
            turn_count=data.get("turn_count") or data.get("turnCount") or 0,
        )

    def to_context_string(self) -> str:
        """Convert to a compact context string for LLM prompts."""
        parts = []

        # Add LLM summary if available
        if self.summary:
            if self.summary.get("user_intent"):
                parts.append(f"User intent: {self.summary['user_intent']}")
            if self.summary.get("turn_summaries"):
                # Show last 3-4 turn summaries (most recent)
                summaries = self.summary["turn_summaries"][-4:]
                parts.append(f"Previous turns: {'; '.join(summaries)}")

        # Add entities
        if self.entities.get("coldkeys"):
            parts.append(f"Known coldkeys: {', '.join(self.entities['coldkeys'][:3])}")
        if self.entities.get("netuids"):
            parts.append(
                f"Discussed subnets: {', '.join(map(str, self.entities['netuids'][:5]))}"
            )

        return "\n".join(parts)


class ToolResultCache:
    """
    TTL-based cache for tool results.

    - TTL: 3 minutes (180 seconds)
    - Cache key: {tool_name}:{md5(json.dumps(params, sort_keys=True))}
    - Cacheable tools: get_tao_metrics, get_subnets_info, get_subnet_info, get_alpha_apy, get_root_apy
    - Non-cacheable: Portfolio queries, transaction generation (user-specific or mutating)
    """

    TTL_SECONDS = 180  # 3 minutes

    # Tools that can be cached (not user-specific or mutating)
    CACHEABLE_TOOLS = {
        "get_tao_metrics",
        "get_subnets_info",
        "get_subnet_info",
        "get_alpha_apy",
        "get_root_apy",
        "get_doc_page",
        "get_subnet_ohlc",
        "get_tao_ohlc",
        "get_extrinsic",
    }

    def __init__(self):
        self._cache: dict[str, tuple[Any, float]] = {}  # key -> (result, timestamp)

    def _make_key(self, tool_name: str, params: dict) -> str:
        """Generate cache key from tool name and parameters."""
        params_str = json.dumps(params, sort_keys=True)
        params_hash = hashlib.md5(params_str.encode()).hexdigest()[:12]
        return f"{tool_name}:{params_hash}"

    def is_cacheable(self, tool_name: str) -> bool:
        """Check if a tool's results can be cached."""
        return tool_name in self.CACHEABLE_TOOLS

    def get(self, tool_name: str, params: dict) -> tuple[Any, bool]:
        """
        Get cached result if available and not expired.

        Returns:
            (result, hit): result is the cached data, hit is True if cache hit
        """
        if not self.is_cacheable(tool_name):
            return None, False

        key = self._make_key(tool_name, params)
        if key not in self._cache:
            return None, False

        result, timestamp = self._cache[key]
        if time.time() - timestamp > self.TTL_SECONDS:
            # Expired, remove from cache
            del self._cache[key]
            return None, False

        return result, True

    def set(self, tool_name: str, params: dict, result: Any) -> str | None:
        """
        Cache a tool result.

        Returns:
            cache_key if cached, None if not cacheable
        """
        if not self.is_cacheable(tool_name):
            return None

        key = self._make_key(tool_name, params)
        self._cache[key] = (result, time.time())
        return key

    def get_cached_keys(self) -> list[str]:
        """Get list of currently valid cache keys."""
        now = time.time()
        valid_keys = []
        expired_keys = []

        for key, (_, timestamp) in self._cache.items():
            if now - timestamp <= self.TTL_SECONDS:
                valid_keys.append(key)
            else:
                expired_keys.append(key)

        # Clean up expired entries
        for key in expired_keys:
            del self._cache[key]

        return valid_keys


class EntityExtractor:
    """
    Deterministic regex-based entity extraction.
    No LLM calls - pure regex patterns.
    """

    # Coldkey pattern: SS58 addresses start with 5 and are 48 chars
    COLDKEY_PATTERN = re.compile(r"5[A-HJ-NP-Za-km-z1-9]{47}")

    # Netuid patterns: "sn13", "subnet 18", "SN-5", "subnet#13", "netuid 8"
    NETUID_PATTERNS = [
        re.compile(r"(?:sn|subnet|netuid)[-#\s]*(\d+)", re.IGNORECASE),
        re.compile(r"subnet\s*(\d+)", re.IGNORECASE),
    ]

    @classmethod
    def extract_coldkeys(cls, text: str) -> list[str]:
        """Extract coldkey addresses from text."""
        matches = cls.COLDKEY_PATTERN.findall(text)
        return list(set(matches))  # Deduplicate

    @classmethod
    def extract_netuids(cls, text: str) -> list[int]:
        """Extract netuid integers from text."""
        netuids = set()
        for pattern in cls.NETUID_PATTERNS:
            for match in pattern.findall(text):
                try:
                    netuid = int(match)
                    if 0 <= netuid <= 128:  # Valid netuid range
                        netuids.add(netuid)
                except ValueError:
                    continue
        return sorted(netuids)

    @classmethod
    def extract_all(cls, text: str) -> dict:
        """Extract all entity types from text."""
        return {
            "coldkeys": cls.extract_coldkeys(text),
            "netuids": cls.extract_netuids(text),
        }

    @classmethod
    def extract_from_tool_result(cls, tool_name: str, result: dict) -> dict:
        """Extract entities from successful tool results."""
        entities = {"coldkeys": [], "netuids": []}

        if not isinstance(result, dict):
            return entities

        # Extract from get_subnet_info response
        if tool_name == "get_subnet_info":
            netuid = result.get("netuid")
            if netuid is not None:
                entities["netuids"].append(int(netuid))

        # Extract from get_portfolio response
        if tool_name == "get_portfolio":
            coldkey = result.get("coldkey")
            if coldkey:
                entities["coldkeys"].append(coldkey)
            # Also extract netuids from portfolio holdings
            holdings = result.get("holdings", [])
            for holding in holdings:
                netuid = holding.get("netuid")
                if netuid is not None:
                    entities["netuids"].append(int(netuid))

        # Extract from subnets list response
        if tool_name == "get_subnets_info" and isinstance(result, list):
            for subnet in result:
                netuid = subnet.get("netuid")
                if netuid is not None:
                    entities["netuids"].append(int(netuid))

        return entities


class SessionMemoryManager:
    """
    Orchestrates the session memory system.

    Maintains:
    - Rolling window (last (SUMMARY_INTERVAL - 1) full turns: user + Savant, default: 3 turns)
    - Entity store (coldkeys, netuids)
    - LLM summary (generated every N turns, configurable via summary_interval param or SUMMARY_INTERVAL constant)
    - Tool result cache integration
    """

    def __init__(
        self,
        tool_cache: ToolResultCache | None = None,
        summary_interval: int | None = None,
    ):
        self.memory = SessionMemory()
        self.tool_cache = tool_cache or ToolResultCache()
        self.summary_interval = summary_interval or _get_summary_interval()
        # Calculate RECENT_TURNS based on summary interval
        self.RECENT_TURNS = (
            self.summary_interval - 1
        )  # Keep last (SUMMARY_INTERVAL - 1) full turns (default: 3)
        self._all_entities: dict[str, set] = {"coldkeys": set(), "netuids": set()}
        self._summary_client: OpenAI | None = None
        # Buffer for full history (used for summarization)
        self._full_history_buffer: list[dict] = []

    def load_from_dict(self, data: dict, messages: list[dict] | None = None):
        """Load session memory from persisted data and message history.

        Args:
            data: Persisted session memory containing entities, summary, and counters.
            messages: Recent messages to rebuild the rolling window.
                      Format: [{"role": "user"|"Savant", "content": "..."}]
                      Should be ordered oldest to newest.
        """
        # Always rebuild rolling window from messages even if persisted data is empty —
        # sessions created before memory persistence was wired have data={} but valid messages.
        if not data and not messages:
            return
        self.memory = SessionMemory.from_dict(data or {})
        self._all_entities = {
            "coldkeys": set(self.memory.entities.get("coldkeys", [])),
            "netuids": set(self.memory.entities.get("netuids", [])),
        }

        if messages:
            self._rebuild_rolling_window(messages)

        print(
            f"[INFO] Loaded session memory: turn_count={self.memory.turn_count}, entities={self.get_entities()}"
        )

    def _rebuild_rolling_window(self, messages: list[dict]):
        """Rebuild the rolling window from message history.

        Populates recent_turns (last RECENT_TURNS full turns) from the provided message list.

        Args:
            messages: Messages ordered oldest to newest.
                      [{"role": "user"|"Savant", "content": "..."}]
        """
        if not messages:
            return

        # Group messages into turns (user + Savant pairs)
        turns = []
        i = 0
        while i < len(messages):
            if messages[i].get("role") == "user":
                user_msg = messages[i]
                savant_msg = (
                    messages[i + 1]
                    if i + 1 < len(messages) and messages[i + 1].get("role") == "savant"
                    else None
                )
                turns.append((user_msg, savant_msg))
                i += 2 if savant_msg else 1
            else:
                i += 1

        # Recent turns: last RECENT_TURNS full turns
        recent_turn_count = min(self.RECENT_TURNS, len(turns))
        recent_turns_data = turns[-recent_turn_count:] if recent_turn_count > 0 else []

        self.memory.recent_turns = []
        for user_msg, savant_msg in recent_turns_data:
            self.memory.recent_turns.append(
                {"role": "user", "content": user_msg.get("content", "")}
            )
            if savant_msg:
                self.memory.recent_turns.append(
                    {"role": "savant", "content": savant_msg.get("content", "")}
                )

        # Initialize summarization buffer with recent turns
        self._full_history_buffer = list(self.memory.recent_turns)

    @property
    def turn_count(self) -> int:
        """Get current turn count."""
        return self.memory.turn_count

    @property
    def summary(self) -> dict | None:
        """Get current summary."""
        return self.memory.summary

    @property
    def last_summary_turn(self) -> int:
        """Get turn when last summarized."""
        return self.memory.last_summary_turn

    def add_turn(
        self,
        user_message: str,
        savant_response: str,
        tools_used: list[dict] | None = None,
        tool_results: list[dict] | None = None,
    ):
        """
        Add a conversation turn and update memory.

        Args:
            user_message: The user's query
            savant_response: The savant's response
            tools_used: List of {"tool": name, "params": dict} used
            tool_results: List of tool execution results
        """
        self.memory.turn_count += 1

        # Extract entities from user message
        user_entities = EntityExtractor.extract_all(user_message)
        self._merge_entities(user_entities)

        # Extract entities from tool results
        if tool_results:
            for result in tool_results:
                if result.get("success"):
                    tool_name = result.get("tool_name", "")
                    data = result.get("data", {})
                    tool_entities = EntityExtractor.extract_from_tool_result(
                        tool_name, data
                    )
                    self._merge_entities(tool_entities)

        # Add to full history buffer (for summarization)
        self._full_history_buffer.append({"role": "user", "content": user_message})
        self._full_history_buffer.append({"role": "savant", "content": savant_response})

        # Update hybrid rolling window
        self._update_rolling_window(user_message, savant_response)

        # Check if we should summarize
        if self._should_summarize():
            self._run_summarization()

    def _merge_entities(self, new_entities: dict):
        """Merge new entities into the stored entities."""
        for coldkey in new_entities.get("coldkeys", []):
            self._all_entities["coldkeys"].add(coldkey)
        for netuid in new_entities.get("netuids", []):
            self._all_entities["netuids"].add(netuid)
        # Update memory entities
        self.memory.entities["coldkeys"] = list(self._all_entities["coldkeys"])
        self.memory.entities["netuids"] = sorted(self._all_entities["netuids"])

    def _update_rolling_window(self, user_message: str, savant_response: str):
        """Update the rolling window to keep only the last RECENT_TURNS full turns."""
        # Add current turn to recent_turns
        self.memory.recent_turns.append({"role": "user", "content": user_message})
        self.memory.recent_turns.append({"role": "savant", "content": savant_response})

        # Trim to keep only last RECENT_TURNS full turns
        while len(self.memory.recent_turns) > self.RECENT_TURNS * 2:
            self.memory.recent_turns.pop(0)  # Remove oldest message

    def _should_summarize(self) -> bool:
        return self.memory.turn_count >= self.summary_interval and (
            self.memory.turn_count == self.summary_interval
            or (self.memory.turn_count - self.memory.last_summary_turn)
            >= self.summary_interval
        )

    def _run_summarization(self):
        """Run LLM summarization on the full history buffer."""
        try:
            # Get the history to summarize (last 8 turns = 16 messages)
            history_to_summarize = self._full_history_buffer[-16:]

            if len(history_to_summarize) < 4:  # Need at least 2 turns
                return

            summary = self._summarize_with_llm(history_to_summarize)
            if summary:
                self.memory.summary = summary
                self.memory.last_summary_turn = self.memory.turn_count
                print(
                    f"[INFO] Session summary generated at turn {self.memory.turn_count}"
                )

            # Clear history buffer after summarization (keep only what's needed for next summary)
            self._full_history_buffer = self._full_history_buffer[-8:]

        except Exception as e:
            print(f"[ERROR] Summarization failed: {e}")

    def _summarize_with_llm(self, history: list[dict]) -> dict | None:
        """Summarize conversation using LLM with XML output (more reliable than JSON)."""
        if self._summary_client is None:
            try:
                self._summary_client = create_summary_client()
            except Exception as e:
                print(f"[ERROR] Failed to create summary client: {e}")
                return None

        # Format history for prompt
        formatted_history = self._format_history_for_summary(history)

        # Count turns (user+savant pairs)
        turn_count = 0
        i = 0
        while i < len(history):
            if history[i].get("role") == "user":
                # Check if there's a corresponding savant response
                if i + 1 < len(history) and history[i + 1].get("role") == "savant":
                    turn_count += 1
                    i += 2
                else:
                    i += 1
            else:
                i += 1

        # Generate dynamic XML structure example
        turn_examples = "\n".join(
            [
                f"    <turn>T{i + 1}: [topic] → [key facts/numbers from response]</turn>"
                for i in range(turn_count)
            ]
        )

        prompt = f"""Summarize this Bittensor/TAO conversation into structured XML.

Conversation:
{formatted_history}

Output ONLY valid XML with this structure:
<summary>
  <user_intent>one sentence: the user's overall goal or topic</user_intent>
  <turn_summaries>
{turn_examples}
  </turn_summaries>
</summary>

Rules:
- user_intent: high-level goal or topic being discussed
- turn_summaries: use format "T#: [topic] → [key information]"
  - DO NOT write "User asked..." or "Savant replied..."
  - Capture the main point or key information from each turn
  - Include important details: concepts, numbers, names, explanations, insights, news, tweets, summaries,etc.
  - Keep each turn to ONE concise line (max 30 words)
  - Focus on what was learned or discussed, not the conversation structure
- Skip greetings and trivial clarifications
- Every turn with substantive content should have a summary

Output XML only."""

        try:
            summary_model = _get_summary_model()
            try:
                from natural_tao_assistant import get_model_name

                api_model = get_model_name(summary_model)
            except ImportError:
                api_model = summary_model
            response = self._summary_client.chat.completions.create(
                model=api_model,
                messages=[{"role": "user", "content": prompt}],
                temperature=0.1,
                max_tokens=400,  # Increased to accommodate multiple turn summaries
                timeout=10.0,
            )

            raw_content = response.choices[0].message.content
            if raw_content is None:
                print("[ERROR] LLM returned None content")
                return None

            content = raw_content.strip()
            return self._parse_summary_xml(content)
        except Exception as e:
            print(f"[ERROR] Summary LLM call failed: {type(e).__name__}: {e}")
            import traceback

            traceback.print_exc()
            return None

    def _parse_summary_xml(self, xml_content: str) -> dict | None:
        """Parse XML summary response to dict."""

        def extract_tag(content: str, tag: str) -> str:
            """Extract content between XML tags."""
            pattern = rf"<{tag}>\s*(.*?)\s*</{tag}>"
            match = re.search(pattern, content, re.DOTALL | re.IGNORECASE)
            return match.group(1).strip() if match else ""

        def extract_list(content: str, wrapper_tag: str, item_tag: str) -> list[str]:
            """Extract list of items from XML."""
            wrapper_content = extract_tag(content, wrapper_tag)
            if not wrapper_content:
                return []
            pattern = rf"<{item_tag}>\s*(.*?)\s*</{item_tag}>"
            matches = re.findall(pattern, wrapper_content, re.DOTALL | re.IGNORECASE)
            return [m.strip() for m in matches if m.strip()]

        try:
            user_intent = extract_tag(xml_content, "user_intent")
            turn_summaries = extract_list(xml_content, "turn_summaries", "turn")

            # Validate we got at least some content
            if not user_intent and not turn_summaries:
                print(
                    f"[ERROR] Failed to extract any content from XML:\n{xml_content[:500]}"
                )
                return None

            result = {
                "user_intent": user_intent,
                "turn_summaries": turn_summaries,
            }
            return result
        except Exception as e:
            print(f"[ERROR] Failed to parse summary XML: {type(e).__name__}: {e}")
            import traceback

            traceback.print_exc()
            return None

    def _format_history_for_summary(self, history: list[dict]) -> str:
        """Format history for the summarization prompt."""
        parts = []
        for msg in history:
            role = msg.get("role", "unknown").title()
            content = msg.get("content", "")
            # Truncate very long messages
            if len(content) > 500:
                content = content[:500] + "..."
            parts.append(f"{role}: {content}")
        return "\n\n".join(parts)

    def get_conversation_context_string(self, stage: str) -> str:
        """
        Get formatted conversation context string for LLM prompts.

        Args:
            stage: One of "classification", "planning", "response"

        Returns:
            Formatted string for injection into prompts
        """
        if stage == "classification":
            # No context needed - just classify the query itself
            return ""

        if stage == "planning":
            # Entities + last 1-2 turns for reference
            parts = []
            if self.memory.entities.get("coldkeys"):
                parts.append(
                    f"Known coldkeys: {', '.join(self.memory.entities['coldkeys'][:2])}"
                )
            if self.memory.entities.get("netuids"):
                parts.append(
                    f"Referenced subnets: {', '.join(map(str, self.memory.entities['netuids'][:5]))}"
                )
            # Include last 2 messages (1 turn) so the model can resolve pronouns/references
            if self.memory.recent_turns:
                last_two = self.memory.recent_turns[-2:]
                turns_text = "\n".join(
                    f"  {m.get('role', '').title()}: {m.get('content', '')[:200]}"
                    for m in last_two
                )
                parts.append(f"Recent exchange:\n{turns_text}")
            return "\n".join(parts) if parts else ""

        if stage == "response":
            # Summary + recent full turns (last RECENT_TURNS turns)
            parts = []

            # Add LLM summary if available
            if self.memory.summary:
                summary_str = self.memory.to_context_string()
                if summary_str:
                    parts.append(f"Session Context:\n{summary_str}")

            # Recent full turns (last RECENT_TURNS turns)
            if self.memory.recent_turns:
                parts.append("\nRecent conversation:")
                for msg in self.memory.recent_turns:
                    role = msg.get("role", "unknown")
                    content = msg.get("content", "")
                    # Truncate very long messages
                    if len(content) > 500:
                        content = content[:500] + "..."
                    parts.append(f"  {role.title()}: {content}")

            return "\n".join(parts) if parts else ""

        return ""

    def check_cache(self, tool_name: str, params: dict) -> tuple[Any, bool]:
        """Check if tool result is cached."""
        return self.tool_cache.get(tool_name, params)

    def cache_result(self, tool_name: str, params: dict, result: Any) -> str | None:
        """Cache a tool result."""
        return self.tool_cache.set(tool_name, params, result)

    def get_entities(self) -> dict:
        """Get all extracted entities."""
        return {
            "coldkeys": list(self._all_entities["coldkeys"]),
            "netuids": sorted(self._all_entities["netuids"]),
        }

    def reset(self):
        """Reset the session memory."""
        self.memory = SessionMemory()
        self._all_entities = {"coldkeys": set(), "netuids": set()}
        self._full_history_buffer = []
        # Note: tool cache is not cleared - results may still be valid
