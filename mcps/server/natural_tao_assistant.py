import asyncio
import json
import random
from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client
from openai import OpenAI
from datetime import datetime, timedelta, timezone
import os
import sys
from pathlib import Path

# Debug path construction
current_file = __file__
server_dir = os.path.dirname(current_file)
tao_app_dir = os.path.dirname(server_dir)
project_root = os.path.dirname(tao_app_dir)
env_path = os.path.join(project_root, ".env")

# Add tao_app_dir (mcps directory) to sys.path for imports
if tao_app_dir not in sys.path:
    sys.path.insert(0, tao_app_dir)

# Now import from mcp_servers (after path is added)
from mcp_servers.tool_descriptions import TOOL_DESCRIPTIONS  # noqa: E402
from mcp_servers.bittensor_docs_index import BittensorDocsIndex  # noqa: E402
from mcp_servers.config import MCP_INSTRUCTIONS  # noqa: E402

# Import session memory system
from session_memory import SessionMemoryManager  # noqa: E402

# Which surface is asking. Shapes only how the RESPONSE is worded — never tool
# planning, so the same question gathers the same data everywhere.
_WALLET_USER_STYLE = (
    "Answer in plain everyday words; skip programming, command-line and API "
    "instructions unless they explicitly ask."
)
CLIENT_CONTEXT_NOTES = {
    "mobile": (
        f"The person is using the TAO.app mobile wallet on a phone. {_WALLET_USER_STYLE}"
    ),
    "extension": (
        "The person is using the TAO.app browser extension wallet. "
        f"{_WALLET_USER_STYLE}"
    ),
    "web": "The person is using the TAO.app website.",
    "api": (
        "The request comes from a developer calling the API directly; technical "
        "detail and code examples are welcome."
    ),
}


def client_context_note(client_context: str | None) -> str:
    """One prompt line describing the asking surface; empty for unknown/absent."""
    note = CLIENT_CONTEXT_NOTES.get(client_context or "")
    return f"\nCLIENT CONTEXT: {note}\n" if note else ""


# Model Configuration - OpenRouter as primary, Groq as fallback
# Simple query classification model
CLASSIFICATION_MODEL = os.getenv("CLASSIFICATION_MODEL", "openai/gpt-oss-20b:nitro")
# Tool selection and parameter planning model
PLANNING_MODEL = os.getenv("PLANNING_MODEL", "openai/gpt-oss-20b:nitro")
# Natural language response generation model
RESPONSE_MODEL = os.getenv("RESPONSE_MODEL", "deepseek/deepseek-v4-flash")
# Session summarization model
SUMMARY_MODEL = os.getenv("SUMMARY_MODEL", "openai/gpt-oss-20b:nitro")
# Summarization interval (every N turns)
SUMMARY_INTERVAL = int(os.getenv("SAVANT_SUMMARY_INTERVAL", "4"))

# Smart routing thresholds
COMPLEXITY_THRESHOLD = os.getenv("COMPLEXITY_THRESHOLD", "medium")  # low, medium, high
TOKEN_THRESHOLD = int(
    os.getenv("TOKEN_THRESHOLD", "8000")
)  # Use Claude-4 for contexts above this token count

# Acknowledgment model
ACKNOWLEDGMENT_MODEL = "openai/gpt-oss-20b:nitro"

# Primary model (used for response generation and smart responses)
PRIMARY_MODEL = RESPONSE_MODEL
# Secondary model (used as first fallback — different model family for redundancy)
SECONDARY_MODEL = "qwen/qwen3.5-flash-02-23"
# Groq fallback (independent provider, last resort)
GROQ_FALLBACK_MODEL = "groq/openai/gpt-oss-20b"


# Model provider configuration - OpenRouter primary, Groq fallback
def create_openai_client(model_name: str) -> OpenAI | None:
    """Create OpenAI client based on model provider prefix.

    Routing: groq/ → Groq, chutes/ → Chutes, everything else → OpenRouter.
    Returns None if the required API key for the provider is missing.
    """
    if model_name.startswith("groq/"):
        groq_api_key = os.getenv("GROQ_API_KEY")
        if not groq_api_key:
            return None
        return OpenAI(api_key=groq_api_key, base_url="https://api.groq.com/openai/v1")

    if model_name.startswith("chutes/"):
        chutes_api_key = os.getenv("CHUTES_API_TOKEN")
        if not chutes_api_key:
            raise ValueError(f"CHUTES_API_TOKEN not found in .env file at {env_path}")
        return OpenAI(api_key=chutes_api_key, base_url="https://llm.chutes.ai/v1")

    # Default: OpenRouter (handles deepseek/, qwen/, anthropic/, etc.)
    openrouter_api_key = os.getenv("OPENROUTER_API_KEY")
    if not openrouter_api_key:
        raise ValueError(f"OPENROUTER_API_KEY not found in .env file at {env_path}")
    return OpenAI(api_key=openrouter_api_key, base_url="https://openrouter.ai/api/v1")


def get_model_name(model_config: str) -> str:
    """Strip provider prefix to get the actual model name for the API.

    groq/ models: strip prefix (e.g. groq/openai/gpt-oss-20b → openai/gpt-oss-20b)
    chutes/ models: explicit mapping (HuggingFace-style IDs)
    Everything else (OpenRouter): pass through as-is
    """
    if model_config.startswith("groq/"):
        return model_config[len("groq/") :]

    chutes_mappings = {
        "chutes/deepseek-v3-0324": "deepseek-ai/DeepSeek-V3-0324",
        "chutes/qwen-3-32b": "Qwen/Qwen3-32B",
    }
    if model_config in chutes_mappings:
        return chutes_mappings[model_config]

    return model_config


def count_tokens_rough(text: str) -> int:
    """
    Rough token estimation - approximately 4 characters per token
    This is a simple approximation for routing decisions
    """
    return len(text) // 4


def ensure_utc_datetime(dt_input) -> str:
    """
    Convert datetime input to UTC ISO string
    Handles various input formats and ensures UTC timezone
    """
    if isinstance(dt_input, str):
        try:
            # Try to parse the string
            if "T" in dt_input:
                # ISO format
                if dt_input.endswith("Z"):
                    return dt_input[:-1] + "+00:00"  # Convert Z to +00:00
                elif "+" in dt_input or dt_input.endswith(("00:00", "30:00")):
                    # Has timezone info, convert to UTC
                    dt = datetime.fromisoformat(dt_input.replace("Z", "+00:00"))
                    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "")
                else:
                    # No timezone, assume local and convert to UTC
                    dt = datetime.fromisoformat(dt_input)
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)  # Treat as UTC
                    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "")
            else:
                # Non-ISO format, assume local
                dt = datetime.fromisoformat(dt_input)
                return dt.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "")
        except ValueError:
            # If parsing fails, return current UTC time
            return datetime.now(timezone.utc).isoformat().replace("+00:00", "")
    elif isinstance(dt_input, datetime):
        if dt_input.tzinfo is None:
            dt_input = dt_input.replace(tzinfo=timezone.utc)
        return dt_input.astimezone(timezone.utc).isoformat().replace("+00:00", "")
    else:
        # Default to current UTC time
        return datetime.now(timezone.utc).isoformat().replace("+00:00", "")


def extract_first_balanced_json_object(text: str) -> str | None:
    """Find the first `{...}` block with proper brace depth (ignores braces inside strings)."""
    start = text.find("{")
    if start == -1:
        return None
    depth = 0
    in_string = False
    escape = False
    for i in range(start, len(text)):
        c = text[i]
        if escape:
            escape = False
            continue
        if in_string:
            if c == "\\":
                escape = True
            elif c == '"':
                in_string = False
            continue
        if c == '"':
            in_string = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    return None


class NaturalTAOAssistant:
    def __init__(self, api_key=None):
        # Primary client (OpenRouter — deepseek-v4-flash for responses)
        self.primary_client = create_openai_client(PRIMARY_MODEL)
        self.classification_client = create_openai_client(CLASSIFICATION_MODEL)
        self.planning_client = create_openai_client(PLANNING_MODEL)
        self.response_client = self.primary_client

        # Secondary OpenRouter model (different family for redundancy)
        self.secondary_client = create_openai_client(SECONDARY_MODEL)
        # Groq fallback (independent provider, last resort — None if GROQ_API_KEY absent)
        self.groq_fallback_client = create_openai_client(GROQ_FALLBACK_MODEL)

        self.tools = {}
        self.session = None
        self._stdio_context = None
        self._read_stream = None
        self._write_stream = None

        # Simple conversation memory
        self.recent_results = []
        # Subnet mapping for name resolution
        self.subnet_mapping = {}

        # Initialize documentation index for local search
        docs_path = Path(tao_app_dir) / "mcp_servers" / "docs" / "docs"
        self.docs_index = (
            BittensorDocsIndex(str(docs_path)) if docs_path.exists() else None
        )

    async def connect(self):
        """Connect to the TAO MCP server"""
        # Get all required environment variables
        env = {
            "TAO_API_KEY": os.getenv("TAO_API_KEY"),
            "OPENROUTER_API_KEY": os.getenv("OPENROUTER_API_KEY"),
            "GROQ_API_KEY": os.getenv("GROQ_API_KEY"),
            "ANTHROPIC_API_KEY": os.getenv("ANTHROPIC_API_KEY"),
            "TAO_APP_API": os.getenv("TAO_APP_API", "https://api.tao.app"),
        }

        # Filter out None values
        env = {k: v for k, v in env.items() if v is not None}

        python_path = sys.executable
        mcp_script_path = os.path.join(tao_app_dir, "mcp_servers", "tao_app_mcp.py")

        server_params = StdioServerParameters(
            command=python_path,
            args=[mcp_script_path],
            env=env,  # Pass environment variables to the MCP server process
        )

        try:
            self._stdio_context = stdio_client(server_params)
            (
                self._read_stream,
                self._write_stream,
            ) = await self._stdio_context.__aenter__()

            self.session = ClientSession(self._read_stream, self._write_stream)
            await self.session.__aenter__()

            await self.session.initialize()
            print("✅ Connected to TAO MCP server!")

            # Build subnet name mapping
            self.subnet_mapping = await self._build_subnet_mapping()
            print(f"[DEBUG] Loaded {len(self.subnet_mapping)} subnet name mappings")

            await self._discover_tools()
            return self

        except Exception as e:
            print(f"[ERROR] Connection error details: {str(e)}")
            print(f"[ERROR] Error type: {type(e)}")
            import traceback

            print(f"[ERROR] Connection traceback: {traceback.format_exc()}")
            await self.close()
            raise

    async def _discover_tools(self):
        """Discover available tools"""

        try:
            tools_result = await self.session.list_tools()
            tools_count = len(tools_result.tools) if tools_result.tools else 0

            for tool in tools_result.tools:
                self.tools[tool.name] = {
                    "description": tool.description,
                    "schema": tool.inputSchema,
                    "required": tool.inputSchema.get("required", []),
                    "properties": tool.inputSchema.get("properties", {}),
                }

            print(
                f"[DEBUG] MCP session.list_tools() returned {tools_count} tools, successfully loaded {len(self.tools)} TAO analytics tools"
            )

            if len(self.tools) == 0:
                print(
                    "[ERROR] No tools were discovered! This indicates an MCP connection issue."
                )

        except Exception as e:
            print(f"[ERROR] Tool discovery failed: {str(e)}")
            import traceback

            print(f"[ERROR] Tool discovery traceback: {traceback.format_exc()}")

    async def _classify_query(self, query: str) -> str:
        """Simple query classification"""
        current_datetime = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M")

        classification_prompt = f"""Classify this user query about TAO/Bittensor:
            Query: "{query}"
            Current datetime: "{current_datetime}"

            Respond with just one word:
            - TAO_RELATED: Questions about Bittensor, TAO, subnets, prices, analytics
            - HELP: Questions about what you can do or available tools  
            - TRANSACTION: Buy, sell, stake, unstake requests

            - UNRELATED: Everything else

            Classification:"""

        try:
            response = self.classification_client.chat.completions.create(
                model=get_model_name(CLASSIFICATION_MODEL),
                messages=[{"role": "user", "content": classification_prompt}],
                temperature=0,
                max_tokens=10,
            )

            result = (response.choices[0].message.content or "").strip()
            return (
                result
                if result in ["TAO_RELATED", "HELP", "TRANSACTION", "UNRELATED"]
                else "TAO_RELATED"
            )

        except Exception:
            return "TAO_RELATED"  # Default to attempting analysis

    async def _determine_tools_needed(
        self, query: str, memory: SessionMemoryManager | None = None
    ) -> tuple[list[dict], str]:
        """Determine which tools to use and assess query complexity"""
        mem = memory or SessionMemoryManager()
        try:
            # Build detailed tool information with schemas
            tool_info = ""
            for name, info in self.tools.items():
                tool_info += f"\n{name}:\n"
                tool_info += f"  Description: {info['description']}\n"
                tool_info += f"  Required parameters: {info['required']}\n"
                tool_info += "  Parameters:\n"

                for param_name, param_schema in info["properties"].items():
                    param_type = param_schema.get("type", "string")
                    param_desc = param_schema.get("description", "")
                    param_format = param_schema.get("format", "")

                    tool_info += f"    - {param_name} ({param_type})"
                    if param_format:
                        tool_info += f" [format: {param_format}]"
                    if param_desc:
                        tool_info += f": {param_desc}"
                    tool_info += "\n"

            print(
                f"[DEBUG] Found {len(self.tools)} tools, tool_info length: {len(tool_info)}"
            )

            if not tool_info:
                print(
                    "[ERROR] No tools discovered! This might indicate a connection issue."
                )
                return [], "low"

            # Build conversation context using session memory
            print("[DEBUG] Building conversation context from session memory...")
            memory_context = mem.get_conversation_context_string("planning")
            conversation_context = ""
            if memory_context:
                conversation_context = f"\n\n{memory_context}"
                conversation_context += "\nConsider the conversation context when determining tools and parameters. If the user refers to 'that subnet', 'the price', 'my portfolio', etc., use context to understand what they mean.\n"

            # Add cache hints for planning
            cached_keys = mem.tool_cache.get_cached_keys()
            if cached_keys:
                conversation_context += f"\nNote: Recent cached results available for: {', '.join(cached_keys[:5])}\n"

            print(f"[DEBUG] Conversation context length: {len(conversation_context)}")

            # Pre-filter documentation pages using local semantic search
            print("[DEBUG] Pre-filtering documentation pages...")
            docs_section = ""
            if self.docs_index:
                try:
                    docs_candidates = self.docs_index.search(
                        query, limit=12
                    )  # Get top 12 candidates
                    if docs_candidates:
                        docs_section = "\n\nAVAILABLE DOCUMENTATION PAGES (pre-filtered by relevance to query):\n"
                        for i, doc in enumerate(docs_candidates, 1):
                            docs_section += f'{i}. {doc["title"]} (file: "{doc["doc_id"]}", category: {doc["category"]}, relevance: {doc["relevance_score"]:.2f})\n'
                            docs_section += f"   Preview: {doc['snippet']}\n"
                        docs_section += "\nTo fetch documentation content, use get_doc_page(doc_id, max_chars=8000). Use lower values (3000-4000) only when combining with multiple other tools to save context.\n"
                        docs_section += "Use docs when user asks 'how does X work?', 'explain Y', 'what is Z?', or needs educational/conceptual information.\n"
                        docs_section += "Combine docs with analytics tools when user wants both explanation AND current data.\n"
                    else:
                        docs_section = "\n\nNo relevant documentation pages found for this query.\n"
                except Exception as e:
                    print(f"[DEBUG] Docs pre-filtering failed: {e}")
                    docs_section = ""

            # Get current date for context
            current_date = datetime.now(timezone.utc).isoformat().replace("+00:00", "")
            current_year = datetime.now(timezone.utc).year

            # Generate UTC date examples for the prompt
            utc_now = datetime.now(timezone.utc)
            past_month_utc = (
                (utc_now - timedelta(days=30)).isoformat().replace("+00:00", "")
            )
            yesterday_utc = (
                (utc_now - timedelta(days=1)).isoformat().replace("+00:00", "")
            )

            planning_prompt = f"""{MCP_INSTRUCTIONS}

Based on this query and conversation context, determine which tools to use and their exact parameters, AND assess the complexity of the query.

Current Query: "{query}"
{conversation_context}
Current date/time (UTC): {current_date}

Available tools with their parameter schemas:
{tool_info}
{docs_section}

CRITICAL PARAMETER FORMATTING RULES:
1. Use this year ({current_year}) when user mentions dates without specifying a year. Never use 2024 or before.
2. For date/time parameters (start, end): MUST use ISO-8601 format in UTC timezone
3. For netuid parameters: MUST be integers (e.g., 13, not "13")
4. For interval parameters: Use exact strings like "1d", "1hour", "15min"
5. ALL timestamps must be in UTC - do not use local time

SUBNET NAME TO ID MAPPING:
When users refer to subnets by name, use this mapping to find the correct netuid:
{json.dumps(self.subnet_mapping, indent=2) if hasattr(self, "subnet_mapping") and self.subnet_mapping else "No mapping available"}

SUBNET IDENTIFICATION RULES:
- If user mentions a subnet by name (e.g., "Ridges", "Hone", "Zeus"), look up the netuid from the mapping above
- The mapping is case-insensitive
- Always use the netuid (integer) in tool parameters, never the subnet name
- If no exact match found, try to find the closest match or ask for clarification

TRANSACTION AMOUNT RULES:
- For generate_transaction tool, the amount_type parameter determines what amount represents:
  * amount_type="TAO": amount is the TAO amount (e.g., "sell 10 TAO" → amount=10.0, amount_type="TAO")
  * amount_type="ALPHA": amount is the Alpha token amount (e.g., "sell 100 alpha" → amount=100.0, amount_type="ALPHA")
  * amount_type="USD": amount is the USD amount (e.g., "buy $100 worth" → amount=100.0, amount_type="USD")
- Examples:
  * "buy 2 TAO of SN13" → generate_transaction("stake", 13, 2.0, "TAO")
  * "sell 50 alpha tokens from SN18" → generate_transaction("unstake", 18, 50.0, "ALPHA")
  * "buy 100 alpha of SN1" → generate_transaction("stake", 1, 100.0, "ALPHA")
  * "buy $100 worth of SN13" → generate_transaction("stake", 13, 100.0, "USD")

Date calculation examples (ALL IN UTC):
- "past month" = start: "{past_month_utc}", end: "{current_date}"
- "yesterday" = start: "{yesterday_utc}", end: "{current_date}"

COMPLEXITY ASSESSMENT:
Assess query complexity based on:
- LOW: Simple single data point queries (current price, basic info)
- MEDIUM: Multi-data queries requiring analysis or comparison
- HIGH: Complex portfolio analysis, multi-timeframe comparisons, detailed analytics

Respond with ONLY a JSON object (no other text):
{{
  "tools": [
    {{"tool": "tool_name", "params": {{"param1": "value1"}}, "reason": "explanation"}}
  ],
  "complexity": "low|medium|high"
}}

Maximum 3 tools. Use exact parameter types and formats as specified in the schemas above."""

            print(f"[DEBUG] Planning prompt length: {len(planning_prompt)}")
            print(f"[DEBUG] Making Tool planning API call with model: {PLANNING_MODEL}")

            # Add timeout to the Tool planning API call
            import asyncio

            async def make_openai_call():
                return self.planning_client.chat.completions.create(
                    model=get_model_name(PLANNING_MODEL),
                    messages=[{"role": "user", "content": planning_prompt}],
                    temperature=0.1,
                    max_tokens=1200,  # Increased for complexity assessment
                    timeout=30.0,  # Add 30 second timeout
                    stream=False,
                )

            try:
                response = await asyncio.wait_for(make_openai_call(), timeout=35.0)
                print("[DEBUG] Tool planning API call completed successfully")
            except asyncio.TimeoutError:
                print("[ERROR] Tool planning API call timed out after 35 seconds")
                return [], "medium"
            except Exception as api_error:
                print(f"[ERROR] Tool planning API call failed: {str(api_error)}")
                return [], "medium"

            # Try to extract JSON from response
            content = (response.choices[0].message.content or "").strip()

            json_str = extract_first_balanced_json_object(content)

            if json_str:
                print(f"[DEBUG] Extracted JSON: {json_str}")

                try:
                    result = json.loads(json_str)
                    tools_plan = result.get("tools", [])
                    complexity = result.get("complexity", "medium")

                    print(
                        f"[DEBUG] Successfully parsed {len(tools_plan)} tools with complexity: {complexity}"
                    )
                    return tools_plan[:3], complexity  # Max 3 tools
                except json.JSONDecodeError:
                    # Fallback to old format if new format fails
                    try:
                        tools_plan = json.loads(json_str)
                        if isinstance(tools_plan, list):
                            return tools_plan[:3], "medium"
                    except Exception:
                        pass

            print("[ERROR] No valid JSON found in response")
            return [], "medium"

        except Exception as e:
            print(f"[ERROR] Planning error details: {str(e)}")
            import traceback

            print(f"[ERROR] Traceback: {traceback.format_exc()}")
            return [], "medium"

    async def _execute_tool(self, tool_name: str, params: dict, memory=None) -> dict:
        """Execute a single tool call with UTC datetime conversion and caching"""
        mem = memory or SessionMemoryManager()

        if tool_name not in self.tools:
            return {"error": f"Tool {tool_name} not available"}

        # Validate required parameters
        required = self.tools[tool_name]["required"]
        missing = [p for p in required if p not in params]

        if missing:
            return {"error": f"Missing required parameters: {missing}"}

        # Convert any datetime parameters to UTC
        datetime_params = ["start", "end", "datetime", "timestamp"]
        converted_params = params.copy()

        for param_name, param_value in params.items():
            if param_name in datetime_params and param_value:
                try:
                    # Convert to UTC and ensure proper format
                    converted_params[param_name] = ensure_utc_datetime(param_value)
                    print(
                        f"[DEBUG] Converted {param_name}: {param_value} -> {converted_params[param_name]} (UTC)"
                    )
                except Exception as e:
                    print(f"[WARNING] Failed to convert {param_name} to UTC: {e}")
                    # Keep original value if conversion fails

        # Check cache before executing
        cached_result, cache_hit = mem.check_cache(tool_name, converted_params)
        if cache_hit:
            print(f"[DEBUG] Cache HIT for {tool_name} - returning cached result")
            return {"success": True, "data": cached_result, "cached": True}

        try:
            result = await self.session.call_tool(tool_name, converted_params)

            # Extract data from result
            data = {}
            if hasattr(result, "content"):
                for item in result.content:
                    if hasattr(item, "text"):
                        text = item.text.strip()
                        try:
                            data = json.loads(text)
                        except Exception:
                            data = {"raw_text": text}

            # Cache the result if cacheable
            cache_key = mem.cache_result(tool_name, converted_params, data)
            if cache_key:
                print(f"[DEBUG] Cached result for {tool_name} with key: {cache_key}")

            return {"success": True, "data": data, "cached": False}

        except Exception as e:
            return {"error": str(e)}

    async def _generate_response(
        self,
        query: str,
        tool_results: list[dict],
        complexity: str = "medium",
        memory=None,
        client_context: str | None = None,
    ) -> tuple[str, str]:
        mem = memory or SessionMemoryManager()
        """Generate natural response with conversation context and smart model routing"""

        # Prepare context from tool results
        context = ""
        docs_citations = []  # Track docs pages used for citation

        for i, result in enumerate(tool_results):
            if result.get("success"):
                tool_name = result.get("tool_name", f"Tool {i + 1}")
                data = result.get("data", {})
                context += f"\n{tool_name} results:\n{json.dumps(data, indent=2)}\n"

                # Track docs pages for citation
                if tool_name == "get_doc_page" and isinstance(data, dict):
                    doc_title = data.get("title", "")
                    doc_url = data.get("url", "")
                    if doc_title and doc_url:
                        docs_citations.append({"title": doc_title, "url": doc_url})

        # Build conversation context using session memory for response generation
        memory_context = mem.get_conversation_context_string("response")
        conversation_context = ""
        if memory_context:
            conversation_context = f"\n\n{memory_context}"
            conversation_context += "\nUse this conversation context to provide relevant, coherent responses that acknowledge previous discussion.\n"

        if not conversation_context.strip():
            conversation_context = "TAO.app (or TAO app) is an advanced analytics platform, decentralized exchange, and API provider for the subnets on Bittensor."

        # Build docs citation section if docs were used
        docs_citation_section = ""
        if docs_citations:
            docs_citation_section = "\n\nDOCUMENTATION CITATIONS:\n"
            docs_citation_section += "You used the following documentation pages. At the end of your response, add a 'Sources:' section with markdown links:\n"
            for doc in docs_citations:
                docs_citation_section += f"- {doc['title']}: {doc['url']}\n"
            docs_citation_section += "\nFormat the citations section EXACTLY like this (use markdown link format):\n"
            docs_citation_section += "Sources:\n"
            docs_citation_section += (
                "- [Page Title](https://docs.learnbittensor.org/path/to/page)\n"
            )
            docs_citation_section += "- [Another Page Title](https://docs.learnbittensor.org/path/to/another-page)\n"
            docs_citation_section += "\nUse markdown link format: '- [Title](url)'"

        response_prompt = f"""{MCP_INSTRUCTIONS}
{client_context_note(client_context)}
Answer the user's question naturally and helpfully using the data provided and conversation context.

            Current User Question: "{query}"
            {conversation_context}

            Data from tools:
            {context}
            {docs_citation_section}

            CRITICAL INSTRUCTIONS:
            - Answer directly and conversationally, acknowledging previous conversation if relevant
            - If the user is asking follow-up questions, reference previous discussion appropriately
            - Focus on what the user actually asked in their current message
            - Use specific numbers and data points when available
            - Keep it concise but informative
            - If data shows interesting patterns, mention them briefly
            - Don't over-explain or create unnecessary sections
            - Write like you're having a helpful conversation with memory of what was discussed
            - Do not use data from taostats.io and don't mention it in your response
            - If you include any Discord links in your response, add your security warning above them.
            
            DOCUMENTATION CITATIONS:
            - If you used documentation pages (get_doc_page tool results), you MUST include a "Sources:" section at the end of your response
            - Format EXACTLY like this (use markdown link format):
              Sources:
              - [Page Title](https://docs.learnbittensor.org/path/to/page)
              - [Another Page Title](https://docs.learnbittensor.org/path/to/another-page)
            - Use markdown link format: "- [Title](url)"
            - Only cite docs pages that were actually used in your answer
            - Place citations at the very end, after your main response

            CURRENCY & UNITS:
            - TAO = Base token of Bittensor network (like ETH on Ethereum)
            - Alpha = Subnet-specific tokens (like individual ERC-20 tokens, each subnet has its own)
            - OHLC data are ALWAYS denominated in TAO, never USD ($)
            - Subnet Alpha prices are denominated in TAO (e.g., "1 Alpha = 0.5 TAO")
            - When users "stake" they buy Alpha tokens with TAO
            - Portfolio values: stake=Alpha amount, tao_staked=TAO value, dtao_value=TAO value
            - NEVER confuse Alpha token amounts with TAO amounts
            - Always specify which token you're referring to: "1000 Alpha tokens worth 500 TAO"

            BASE CONTEXT:
            - Subnet 0 (root) is special: price always 1 TAO, no miners. Validators can register and TAO-holders can stake TAO. See docs: https://docs.bittensor.com/subnets/understanding-subnets#subnet-zero

            TRANSACTIONS:
            - User must click UI to confirm - no text confirmation
            - Don't mention partial fills or limit price
            - NO reminder or notes section at the end
            - Mention beta disclaimer such as verify transaction details before confirming

            Response:"""

        total_input_tokens = count_tokens_rough(response_prompt)

        print(
            f"[DEBUG] Smart routing - Complexity: {complexity}, Input tokens: {total_input_tokens}"
        )

        def try_provider(client, model_config: str, provider_name: str):
            """Attempt to generate response with a provider. Returns (response, model) or raises."""
            model_name = get_model_name(model_config)
            print(f"[DEBUG] Trying {provider_name} with model {model_config}")
            response = client.chat.completions.create(
                model=model_name,
                messages=[{"role": "user", "content": response_prompt}],
                temperature=0.3,
                timeout=30.0,
                stream=False,
            )
            print(f"[DEBUG] {provider_name} response successful")
            out = response.choices[0].message.content
            if out is None or not str(out).strip():
                raise ValueError("model returned empty response content")
            return out, model_config

        # Provider chain: OpenRouter (primary) → OpenRouter (secondary) → Groq (if key set)
        providers = [
            (self.primary_client, PRIMARY_MODEL, "OpenRouter"),
            (self.secondary_client, SECONDARY_MODEL, "OpenRouter"),
        ]
        if self.groq_fallback_client:
            providers.append((self.groq_fallback_client, GROQ_FALLBACK_MODEL, "Groq"))

        last_error = None
        for client, model_config, provider_name in providers:
            try:
                return try_provider(client, model_config, provider_name)
            except Exception as e:
                print(f"[ERROR] {provider_name} failed: {e}")
                last_error = e
                continue

        # All providers failed - return error response
        error_message = str(last_error) if last_error else "Unknown error"
        print(f"[ERROR] All response generation methods failed: {error_message}")

        if "maximum context length is" in error_message.lower():
            return (
                "Sorry, but your question requires processing too much data at once. Could you try being more specific or focus on a shorter time window? For example, instead of analyzing all wallet activity, you could ask about recent transactions or a specific subnet's performance.",
                "error",
            )
        else:
            return (
                "Sorry, I'm having trouble coming up with a good answer to your question. Could you please try asking me again or refresh the page?",
                "error",
            )

    async def _get_help_response(self) -> str:
        """Simple help response"""
        return """I'm your TAO analytics assistant! I can help you with:

            • **Market data**: TAO price, volume, market cap
            • **Subnet analysis**: Individual subnet metrics, holders, performance  
            • **Portfolio tracking**: Your balances and PnL (provide your coldkey)
            • **Trading data**: Transaction history, OHLC charts
            • **Yield information**: Root network APR and subnet APYs

            Just ask me naturally! For example:
            - "What's the current TAO price?"
            - "Tell me about subnet 18"  
            - "Show me my portfolio for coldkey [your-address]"
            - "Which subnets are performing best?"

            What would you like to know about TAO?"""

    async def _get_unrelated_response(self) -> str:
        """Polite redirect for unrelated queries"""
        responses = [
            "I'm specialized in TAO and Bittensor analytics. I can help with TAO prices, subnet data, and portfolio analysis. What would you like to know about Bittensor?",
            "I focus on TAO/Bittensor data only. Ask me about subnet performance, TAO market metrics, or your portfolio analysis!",
            "I'm your TAO analytics assistant - I can only help with Bittensor-related questions. What TAO data are you interested in?",
        ]

        return random.choice(responses)

    async def _get_smart_response(
        self, query: str, client_context: str | None = None
    ) -> str:
        """Smart fallback using gpt-oss-20b for social queries and basic questions"""

        # Build context from tool descriptions for basic Bittensor questions
        bittensor_context = ""
        query_lower = query.lower()

        # Add relevant context based on query keywords
        if any(
            word in query_lower
            for word in ["bittensor", "subnet", "validator", "staking", "tao", "alpha"]
        ):
            # Inject relevant tool descriptions as knowledge base
            relevant_tools = [
                "get_tao_metrics",
                "get_subnets_info",
                "get_alpha_apy",
                "get_subnet_info",
            ]
            for tool in relevant_tools:
                if tool in TOOL_DESCRIPTIONS:
                    bittensor_context += f"\n{TOOL_DESCRIPTIONS[tool]}\n"

        smart_prompt = f"""{MCP_INSTRUCTIONS}
{client_context_note(client_context)}
Respond to this user query naturally and helpfully.

Query: "{query}"

Context about TAO/Bittensor system:
{bittensor_context}

Instructions:
- If user asks about support, help, or who to contact, provide the SUPPORT info from your identity above
- If you include any Discord links in your response, add your security warning above them
- If it's a social query (thanks, hello, greeting), respond warmly and mention you can help with TAO analytics
- If it's a basic question about Bittensor concepts, use the context above to provide a helpful explanation
- Keep answers concise unless the user asks for code, a table, or step-by-step detail—then be complete

Response:"""

        try:
            response = self.primary_client.chat.completions.create(
                model=get_model_name(PRIMARY_MODEL),
                messages=[{"role": "user", "content": smart_prompt}],
                temperature=0.3,
                max_tokens=2048,
                timeout=30.0,
            )
            raw = response.choices[0].message.content
            return (raw or "").strip()
        except Exception as e:
            print(f"[ERROR] Smart response failed: {e}")
            if any(
                word in query_lower
                for word in ["thanks", "thank", "nice", "good", "great"]
            ):
                return "You're welcome! Let me know if you need any other TAO analytics or subnet data."
            return "Hi! I'm your TAO analytics assistant. What can I help you analyze today?"

    async def process_query(
        self,
        query: str,
        memory: SessionMemoryManager | None = None,
        client_context: str | None = None,
    ) -> dict:
        """Main query processing with session memory

        Args:
            query: The user's query string
            memory: SessionMemoryManager instance for this request (avoids global state)
            client_context: Which surface is asking (shapes response wording only)
        """
        mem = memory or SessionMemoryManager()

        print(f"Processing: {query}")

        # Step 1: Quick classification
        query_type = await self._classify_query(query)

        if query_type == "UNRELATED":
            response = await self._get_unrelated_response()
            # Update session memory even for unrelated queries
            mem.add_turn(user_message=query, savant_response=response)
            return {
                "response": response,
                "tools_used": [],
                "params_used": [],
                "model_used": "rule-based",
            }

        if query_type == "HELP":
            response = await self._get_help_response()
            # Update session memory for help queries
            mem.add_turn(user_message=query, savant_response=response)
            return {
                "response": response,
                "tools_used": [],
                "params_used": [],
                "model_used": "rule-based",
            }
        if query_type == "TRANSACTION":
            return await self._handle_transaction_request(query, memory=mem)

        # Step 2: Determine tools needed
        print("Determining tools...")
        tools_plan, complexity = await self._determine_tools_needed(query, memory=mem)

        if not tools_plan:
            response = await self._get_smart_response(
                query, client_context=client_context
            )
            # Update session memory for smart responses
            mem.add_turn(user_message=query, savant_response=response)
            return {
                "response": response,
                "tools_used": [],
                "params_used": [],
                "model_used": PRIMARY_MODEL,
            }

        # Step 3: Execute tools
        print(f"Using {len(tools_plan)} tools...")
        tool_results = []
        tools_used = []
        params_used = []

        for tool_plan in tools_plan:
            tool_name = tool_plan.get("tool", "")
            params = tool_plan.get("params", {})
            reason = tool_plan.get("reason", "")

            print(f"  - {tool_name}: {reason}")
            print(f"  - Params: {params}")

            result = await self._execute_tool(tool_name, params, memory=mem)
            result["tool_name"] = tool_name
            tool_results.append(result)

            # Track successful tools
            if result.get("success"):
                tools_used.append(tool_name)
                params_used.append(params)

            # Stop if we hit an error on a critical tool
            if not result.get("success") and not tool_results:
                break

        # Step 4: Generate natural response
        print("Generating response...")
        response, model_used = await self._generate_response(
            query, tool_results, complexity, memory=mem, client_context=client_context
        )

        # Store recent results for context (keep it simple)
        self.recent_results.append(
            {
                "query": query,
                "tools_used": tools_used,
                "params_used": params_used,
                "model_used": model_used,
                "timestamp": datetime.now(),
            }
        )

        # Keep only recent results
        self.recent_results = self.recent_results[-5:]

        # Update session memory with this turn
        tools_used_with_params = [
            {"tool": tool_plan.get("tool", ""), "params": tool_plan.get("params", {})}
            for tool_plan in tools_plan
        ]
        mem.add_turn(
            user_message=query,
            savant_response=response,
            tools_used=tools_used_with_params,
            tool_results=tool_results,
        )

        # Check if any tool was generate_transaction and extract transaction data
        transaction_data = None
        for tool_result in tool_results:
            if tool_result.get(
                "tool_name"
            ) == "generate_transaction" and tool_result.get("success"):
                transaction_data = tool_result.get("data", {})
                print(
                    f"[DEBUG] Found transaction data in regular flow: {transaction_data}"
                )
                break

        return {
            "response": response,
            "tools_used": tools_used,
            "params_used": params_used,
            "model_used": model_used,
            "complexity": complexity,
            "transaction_data": transaction_data,
        }

    async def _build_subnet_mapping(self) -> dict[str, int]:
        """Build a mapping dictionary of subnet names to their IDs"""
        try:
            # Get all subnets info
            subnets_result = await self.session.call_tool("get_subnets_info", {})

            # Extract data from result
            subnets_data = []
            if hasattr(subnets_result, "content"):
                for item in subnets_result.content:
                    if hasattr(item, "text"):
                        text = item.text.strip()
                        try:
                            subnets_data = json.loads(text)
                            break
                        except Exception:
                            continue

            # Build the mapping
            subnet_mapping = {}
            if isinstance(subnets_data, list):
                for subnet in subnets_data:
                    name = subnet.get("subnet_name", "").strip()
                    netuid = subnet.get("netuid")

                    if name and netuid is not None:
                        # Store the exact name (case-insensitive lookup)
                        subnet_mapping[name.lower()] = netuid

                        # Also store by netuid as string for direct lookup
                        subnet_mapping[str(netuid)] = netuid

            return subnet_mapping

        except Exception as e:
            print(f"[ERROR] Failed to build subnet mapping: {e}")
            return {}

    async def _handle_transaction_request(self, query: str, memory=None) -> dict:
        """Handle transaction requests with special care"""
        mem = memory or SessionMemoryManager()
        print("🚨 TRANSACTION REQUEST - Handling with care!")

        # Use planning model to generate transaction
        tools_plan, complexity = await self._determine_tools_needed(query, memory=mem)

        if not tools_plan or tools_plan[0].get("tool") != "generate_transaction":
            response = "I couldn't understand your transaction request. Please specify what you want to buy/sell and the amount."
            mem.add_turn(user_message=query, savant_response=response)
            return {
                "response": response,
                "tools_used": [],
                "params_used": [],
                "model_used": "rule-based",
                "transaction_data": None,
            }

        # Execute ONLY the transaction tool
        tool_plan = tools_plan[0]
        print(
            f"[DEBUG] Executing transaction tool: {tool_plan['tool']} with params: {tool_plan['params']}"
        )
        result = await self._execute_tool(
            tool_plan["tool"], tool_plan["params"], memory=mem
        )
        print(f"[DEBUG] Tool execution result: {result}")

        if result.get("success"):
            transaction_data = result.get("data", {})
            print(f"[DEBUG] Transaction data extracted: {transaction_data}")

            # Create clean response
            human_desc = transaction_data.get("human_description", "Transaction ready")
            response = f"⚠️ **TRANSACTION READY** ⚠️\n\n{human_desc}\n\nPlease review carefully before signing."

            # Update session memory for transaction
            tools_used_with_params = [
                {"tool": tool_plan["tool"], "params": tool_plan["params"]}
            ]
            mem.add_turn(
                user_message=query,
                savant_response=response,
                tools_used=tools_used_with_params,
                tool_results=[result],
            )

            response_dict = {
                "response": response,
                "tools_used": [tool_plan["tool"]],
                "params_used": [tool_plan["params"]],
                "model_used": "transaction-handler",
                "transaction_data": transaction_data,  # <- NEW FIELD FOR FRONTEND
            }
            print(
                f"[DEBUG] Returning transaction response with transaction_data: {response_dict}"
            )
            return response_dict
        else:
            error_response = (
                f"Transaction generation failed: {result.get('error', 'Unknown error')}"
            )
            mem.add_turn(user_message=query, savant_response=error_response)
            return {
                "response": error_response,
                "tools_used": [],
                "params_used": [],
                "model_used": "transaction-handler",
                "transaction_data": None,
            }

    async def close(self):
        """Clean shutdown"""
        if self.session:
            try:
                await self.session.__aexit__(None, None, None)
            except BaseException:
                pass

        if self._stdio_context:
            try:
                await self._stdio_context.__aexit__(None, None, None)
            except BaseException:
                pass


async def main():
    """Simple main loop"""
    assistant = None

    try:
        print("🚀 Starting TAO Analytics Assistant...")
        print("📊 Model Configuration:")
        print(f"  - Classification: {CLASSIFICATION_MODEL}")
        print(f"  - Planning: {PLANNING_MODEL}")
        print(f"  - Response (Primary): {PRIMARY_MODEL}")
        print(f"  - Acknowledgments: {ACKNOWLEDGMENT_MODEL}")
        print("🧠 Fallback Chain:")
        print(f"  - Primary: OpenRouter {PRIMARY_MODEL}")
        print(f"  - Fallback 1: OpenRouter {SECONDARY_MODEL}")
        print(f"  - Fallback 2: Groq {GROQ_FALLBACK_MODEL}")

        assistant = await NaturalTAOAssistant().connect()

        print("\n" + "=" * 50)
        print("TAO ANALYTICS ASSISTANT")
        print("=" * 50)
        print("Ask me about TAO prices, subnet data, or your portfolio!")
        print("Type 'help' for examples or 'exit' to quit.")
        print("=" * 50)

        while True:
            try:
                user_input = input("\n💬 Ask me: ").strip()

                if user_input.lower() in ["exit", "quit"]:
                    break

                if not user_input:
                    continue

                response = await assistant.process_query(user_input, memory=None)

                # Extract response details for debugging
                response_text = (
                    response.get("response", response)
                    if isinstance(response, dict)
                    else response
                )

                # Show debug info if it's a dict response with metadata
                if isinstance(response, dict):
                    complexity = response.get("complexity", "unknown")
                    tools_used = response.get("tools_used", [])
                    model_used = response.get("model_used", "unknown")
                    print(
                        f"\n🤖 [Model: {model_used}, Complexity: {complexity}, Tools: {len(tools_used)}] {response_text}"
                    )
                else:
                    print(f"\n {response_text}")

            except KeyboardInterrupt:
                break
            except Exception as e:
                print(f"\nError: {e}")

    except Exception as e:
        print(f"Failed to start: {e}")
    finally:
        if assistant:
            await assistant.close()
        print("\nGoodbye! 👋")


if __name__ == "__main__":
    asyncio.run(main())
