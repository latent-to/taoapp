import sys
from pathlib import Path

# Add parent directory to path for imports from mcp_servers
sys.path.insert(0, str(Path(__file__).parent.parent))

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse, HTMLResponse
from fastapi.middleware.cors import CORSMiddleware
import uvicorn
from typing import Literal

from pydantic import BaseModel
import asyncio
import logging
import json
import time
import httpx
from streaming_tao_assistant import FastTAOAssistant
from session_memory import SessionMemoryManager
from mcp_servers.config import TAO_APP_API

app = FastAPI(title="TAO Analytics API", version="1.0.0")
logging.basicConfig(
    level=logging.ERROR, format="%(asctime)s - %(levelname)s - %(message)s"
)

# Enable CORS for frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# Request models
class InitialContext(BaseModel):
    """Context passed from frontend to avoid redundant ClickHouse queries."""

    messages: list[dict] | None = None  # Rolling window messages
    session_memory: dict | None = None  # entities, summary, counters


class QueryRequest(BaseModel):
    query: str
    user_id: str = "default"
    session_id: str | None = None  # For session memory persistence
    auth_token: str | None = None  # For authenticated API calls (injected by proxy)
    initial_context: InitialContext | None = None  # Frontend-provided context
    # Which surface is asking; shapes only how the response is worded.
    client_context: Literal["mobile", "extension", "web", "api"] | None = None


class HealthResponse(BaseModel):
    status: str
    timestamp: float


# Global assistant instance (simple approach)
assistant = None

# Per-session memory managers (keyed by session_id)
session_memories: dict[str, SessionMemoryManager] = {}
session_last_access: dict[str, float] = {}
SESSION_TTL_SECONDS = 1800  # 30 minutes

# Shared async HTTP client (reused across requests for efficiency)
_http_client: httpx.AsyncClient | None = None


async def get_http_client() -> httpx.AsyncClient:
    """Get or create shared async HTTP client."""
    global _http_client
    if _http_client is None:
        _http_client = httpx.AsyncClient(timeout=5.0)
    return _http_client


def cleanup_expired_sessions():
    """Remove sessions that haven't been accessed in TTL_SECONDS."""
    now = time.time()
    expired = [
        sid
        for sid, last_access in session_last_access.items()
        if now - last_access > SESSION_TTL_SECONDS
    ]
    for sid in expired:
        session_memories.pop(sid, None)
        session_last_access.pop(sid, None)
    if expired:
        print(f"[INFO] Cleaned up {len(expired)} expired session memories")


async def load_session_memory(session_id: str, auth_token: str | None) -> dict:
    """Load session memory from the API backend."""
    if not auth_token:
        return {}
    try:
        client = await get_http_client()
        response = await client.get(
            f"{TAO_APP_API}/api/beta/mcp/sessions/{session_id}/memory",
            headers={"Authorization": auth_token},
        )
        if response.status_code == 200:
            return response.json().get("memory", {})
    except Exception as e:
        print(f"[WARN] Failed to load session memory: {e}")
    return {}


async def load_session_messages(
    session_id: str, auth_token: str | None, limit: int = 20
) -> list[dict]:
    """Load recent messages from the API backend to rebuild rolling window."""
    if not auth_token:
        return []
    try:
        client = await get_http_client()
        response = await client.get(
            f"{TAO_APP_API}/api/beta/mcp/sessions/{session_id}/messages",
            headers={"Authorization": auth_token},
            params={"limit": limit},
        )
        if response.status_code == 200:
            data = response.json()
            messages = data.get("messages", [])
            # Convert to simple format for session memory
            return [
                {"role": m.get("role"), "content": m.get("content")} for m in messages
            ]
    except Exception as e:
        print(f"[WARN] Failed to load session messages: {e}")
    return []


async def save_session_memory(session_id: str, memory: dict, auth_token: str | None):
    """Save session memory to the API backend."""
    if not auth_token:
        return
    try:
        client = await get_http_client()
        response = await client.put(
            f"{TAO_APP_API}/api/beta/mcp/sessions/{session_id}/memory",
            headers={"Authorization": auth_token, "Content-Type": "application/json"},
            json=memory,
        )
        if response.status_code not in (200, 404):
            logging.warning(
                f"Failed to save session memory: status {response.status_code}"
            )
    except Exception as e:
        logging.exception("Error saving session memory", exc_info=e)


async def get_session_memory_manager(
    session_id: str | None,
    auth_token: str | None,
    initial_context: InitialContext | None = None,
) -> SessionMemoryManager:
    """Get or create a session memory manager for the given session_id.

    If initial_context is provided (from frontend), skip ClickHouse queries.
    If no session_id, creates a fresh temporary memory manager (not persisted).
    """
    # Periodic cleanup
    cleanup_expired_sessions()

    # No session_id = create fresh memory for this request (don't use global shared memory)
    if not session_id:
        memory_manager = SessionMemoryManager()
        # If frontend provided initial_context, use it
        if initial_context and (
            initial_context.session_memory or initial_context.messages
        ):
            memory_manager.load_from_dict(
                initial_context.session_memory or {}, initial_context.messages or []
            )
        return memory_manager

    # Update last access time
    session_last_access[session_id] = time.time()

    # Return existing memory manager if available
    if session_id in session_memories:
        return session_memories[session_id]

    # Create new memory manager
    memory_manager = SessionMemoryManager()

    # If frontend provided initial_context, use it directly (no ClickHouse queries)
    if initial_context and (initial_context.session_memory or initial_context.messages):
        persisted_memory = initial_context.session_memory or {}
        messages = initial_context.messages or []
        memory_manager.load_from_dict(persisted_memory, messages)
    else:
        # Fallback: load from ClickHouse (only on first request if no initial_context)
        persisted_memory, messages = await asyncio.gather(
            load_session_memory(session_id, auth_token),
            load_session_messages(session_id, auth_token, limit=20),
        )
        if persisted_memory or messages:
            memory_manager.load_from_dict(persisted_memory, messages)

    session_memories[session_id] = memory_manager
    return memory_manager


async def get_assistant():
    """Get or create the TAO assistant"""
    global assistant
    if assistant is None:
        try:
            assistant = await FastTAOAssistant().connect()
            print("✅ Fast TAO assistant connected with instant acknowledgments")
        except Exception as e:
            print(f"❌ Failed to connect assistant: {e}")
            raise
    return assistant


# Enhanced streaming assistant for real-time updates
class StreamingTAOAssistant:
    def __init__(self, base_assistant):
        self.assistant = base_assistant
        self.update_queue = asyncio.Queue()

    async def send_update(self, type_: str, message: str, data=None):
        """Send update to client"""
        update = {
            "type": type_,
            "message": message,
            "timestamp": time.time(),
            "data": data or {},
        }
        await self.update_queue.put(json.dumps(update))

    async def process_with_updates(
        self, query: str, memory=None, client_context: str | None = None
    ):
        """Process query with real-time updates - pass memory through (thread-safe)

        Args:
            query: The user's query string
            memory: SessionMemoryManager instance for this request
            client_context: Which surface is asking (shapes response wording only)
        """
        mem = memory or SessionMemoryManager()  # Create fresh if not provided
        try:
            await self.send_update("start", f"Processing: {query}")

            # Step 1: Classification
            await self.send_update("classify", "Analyzing your question...")
            query_type = await self.assistant._classify_query(query)

            if query_type != "TAO_RELATED":
                if query_type == "TRANSACTION":
                    await self.send_update(
                        "transaction", "🚨 Processing transaction request..."
                    )
                    result = await self.assistant._handle_transaction_request(
                        query, memory=mem
                    )
                    await self.send_update("complete", "Transaction ready!")
                    await self.update_queue.put(None)
                    return result

                # Handle non-TAO queries directly
                if query_type == "HELP":
                    result = await self.assistant._get_help_response()
                else:
                    result = await self.assistant._get_unrelated_response()

                await self.send_update("complete", "Response ready")
                await self.update_queue.put(None)  # End signal
                return result

            # Step 2: Tool planning
            await self.send_update("planning", "Determining best tools to use...")
            tools_plan, complexity = await self.assistant._determine_tools_needed(
                query, memory=mem
            )

            if not tools_plan:
                result = "I'm not sure how to help with that TAO question. Try asking about prices, subnets, or portfolio data."
                await self.send_update("complete", "Response ready")
                await self.update_queue.put(None)
                return result

            tool_names = [t.get("tool", "unknown") for t in tools_plan]
            await self.send_update(
                "tools_selected",
                f"Using {len(tool_names)} tools",
                {"tools": tool_names},
            )

            # Step 3: Execute tools (pass memory through)
            tool_results = []
            for i, tool_plan in enumerate(tools_plan):
                tool_name = tool_plan.get("tool", "")
                params = tool_plan.get("params", {})

                await self.send_update(
                    "tool_start",
                    f"Executing {tool_name}...",
                    {"tool": tool_name, "step": i + 1, "total": len(tools_plan)},
                )

                result = await self.assistant._execute_tool(
                    tool_name, params, memory=mem
                )
                result["tool_name"] = tool_name
                tool_results.append(result)

                if result.get("success"):
                    await self.send_update(
                        "tool_complete",
                        f"✅ {tool_name} completed",
                        {"tool": tool_name},
                    )
                else:
                    await self.send_update(
                        "tool_error",
                        f"❌ {tool_name} failed: {result.get('error', 'Unknown error')}",
                        {"tool": tool_name},
                    )

            # Step 4: Generate response (pass memory through)
            await self.send_update(
                "generating", "Analyzing results and generating response..."
            )
            final_response = await self.assistant._generate_response(
                query,
                tool_results,
                complexity,
                memory=mem,
                client_context=client_context,
            )

            await self.send_update("complete", "Analysis complete!")
            await self.update_queue.put(None)  # End signal

            return final_response

        except Exception as e:
            await self.send_update("error", f"Error: {str(e)}")
            await self.update_queue.put(None)
            raise


async def stream_generator(query: str, client_context: str | None = None):
    """Generate streaming response - creates fresh memory per request (thread-safe)"""
    try:
        base_assistant = await get_assistant()
        streaming_assistant = StreamingTAOAssistant(base_assistant)

        # Create fresh memory for this request (thread-safe)
        request_memory = SessionMemoryManager()

        # Start processing - pass memory as parameter
        process_task = asyncio.create_task(
            streaming_assistant.process_with_updates(
                query, memory=request_memory, client_context=client_context
            )
        )

        # Stream updates
        while True:
            try:
                # Wait for update with timeout
                update = await asyncio.wait_for(
                    streaming_assistant.update_queue.get(), timeout=1.0
                )

                if update is None:  # End signal
                    break

                yield f"data: {update}\n\n"

            except asyncio.TimeoutError:
                # Send keepalive
                yield f"data: {json.dumps({'type': 'keepalive', 'timestamp': time.time()})}\n\n"

        # Get final result
        try:
            final_result = await process_task

            # Add session memory from the request-scoped memory
            if isinstance(final_result, dict):
                session_memory_data = {
                    "entities": request_memory.get_entities(),
                    "cachedKeys": request_memory.tool_cache.get_cached_keys(),
                    "turnCount": request_memory.turn_count,
                    "hasSummary": request_memory.summary is not None,
                    "lastSummaryTurn": request_memory.last_summary_turn,
                }
                if request_memory.summary:
                    session_memory_data["summary"] = {
                        "user_intent": request_memory.summary.get("user_intent", ""),
                        "turn_summaries": request_memory.summary.get(
                            "turn_summaries", []
                        ),
                    }
                final_result["session_memory"] = session_memory_data

            yield f"data: {json.dumps({'type': 'result', 'data': final_result})}\n\n"
        except Exception:
            logging.exception("Error while generating final streaming result")
            yield f"data: {json.dumps({'type': 'error', 'message': 'An internal error has occurred.'})}\n\n"

    except Exception:
        logging.exception("Error in stream_generator")
        yield f"data: {json.dumps({'type': 'error', 'message': 'An internal error has occurred.'})}\n\n"


# API Endpoints
@app.get("/health", response_model=HealthResponse)
async def health_check():
    """Health check endpoint"""
    try:
        await get_assistant()
        return HealthResponse(status="healthy", timestamp=time.time())
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"Service unavailable: {str(e)}")


@app.post("/api/query")
async def query_sync(request: QueryRequest):
    """Synchronous query endpoint - creates fresh memory per request (thread-safe)"""
    try:
        assistant = await get_assistant()

        # Create fresh memory for this request (thread-safe)
        request_memory = SessionMemoryManager()

        # Pass memory as parameter instead of using global state
        result = await assistant.process_query(
            request.query, memory=request_memory, client_context=request.client_context
        )

        # Get session memory from the request-scoped memory
        session_memory = {
            "entities": request_memory.get_entities(),
            "cachedKeys": request_memory.tool_cache.get_cached_keys(),
            "turnCount": request_memory.turn_count,
            "hasSummary": request_memory.summary is not None,
            "lastSummaryTurn": request_memory.last_summary_turn,
        }
        if request_memory.summary:
            session_memory["summary"] = {
                "user_intent": request_memory.summary.get("user_intent", ""),
                "turn_summaries": request_memory.summary.get("turn_summaries", []),
            }

        response_data = {
            "query": request.query,
            "response": result.get("response", ""),
            "tools_used": result.get("tools_used", []),
            "params_used": result.get("params_used", []),
            "model_used": result.get("model_used", "unknown"),
            "transaction_data": result.get("transaction_data", None),
            "complexity": result.get("complexity", "unknown"),
            "timestamp": time.time(),
            "session_memory": session_memory,
        }

        # Include transaction data if present
        if result.get("transaction_data"):
            response_data["transaction_data"] = result["transaction_data"]

        return response_data

    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/query/stream")
async def query_stream(request: QueryRequest):
    """Streaming query endpoint (session memory handles context)"""
    try:
        return StreamingResponse(
            stream_generator(request.query, request.client_context),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "Access-Control-Allow-Origin": "*",
            },
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# User-friendly streaming generator
async def user_friendly_stream_generator(
    query: str,
    session_id: str | None = None,
    auth_token: str | None = None,
    initial_context: InitialContext | None = None,
    client_context: str | None = None,
):
    """Generate user-friendly streaming response with per-session memory (handles context)"""
    try:
        base_assistant = await get_assistant()

        # Get or create per-session memory manager (use initial_context to skip ClickHouse)
        session_memory_manager = await get_session_memory_manager(
            session_id, auth_token, initial_context
        )

        # Use queue for streaming
        update_queue = asyncio.Queue()

        async def queue_callback(type_: str, message: str):
            update = {"type": type_, "message": message, "timestamp": time.time()}
            await update_queue.put(json.dumps(update))

        # Start processing with streaming - pass memory as parameter (thread-safe)
        process_task = asyncio.create_task(
            base_assistant.process_query_with_streaming(
                query,
                queue_callback,
                memory=session_memory_manager,
                client_context=client_context,
            )
        )

        # Stream updates
        while True:
            try:
                update = await asyncio.wait_for(update_queue.get(), timeout=1.0)
                yield f"data: {update}\n\n"
                if process_task.done():
                    break
            except asyncio.TimeoutError:
                yield f"data: {json.dumps({'type': 'keepalive', 'timestamp': time.time()})}\n\n"
                if process_task.done():
                    break

        # Get final result
        try:
            final_result = await process_task

            # Get memory from the session manager (always available now)
            memory = session_memory_manager

            if memory and isinstance(final_result, dict):
                session_memory_data = {
                    "entities": memory.get_entities(),
                    "cachedKeys": memory.tool_cache.get_cached_keys(),
                    "turnCount": memory.turn_count,
                    "hasSummary": memory.summary is not None,
                    "lastSummaryTurn": memory.last_summary_turn,
                }
                if memory.summary:
                    session_memory_data["summary"] = {
                        "user_intent": memory.summary.get("user_intent", ""),
                        "turn_summaries": memory.summary.get("turn_summaries", []),
                    }
                final_result["session_memory"] = session_memory_data

                # Persist session memory for subsequent turns (turn_count > 1)
                if (
                    session_id
                    and auth_token
                    and isinstance(memory, SessionMemoryManager)
                    and memory.turn_count > 1
                ):
                    try:
                        await save_session_memory(
                            session_id, memory.memory.to_dict(), auth_token
                        )
                    except Exception as e:
                        logging.exception("Error saving session memory", exc_info=e)

            yield f"data: {json.dumps({'type': 'result', 'data': final_result})}\n\n"
        except Exception as e:
            logging.exception("Error during processing final result", exc_info=e)
            yield f"data: {json.dumps({'type': 'error', 'message': 'I had trouble processing that. Please try again later.'})}\n\n"
    except Exception as e:
        logging.error("Service error: %s", str(e), exc_info=True)
        yield f"data: {json.dumps({'type': 'error', 'message': 'Service temporarily unavailable. Please try again later.'})}\n\n"


@app.post("/api/query/user-stream")
async def user_friendly_stream(request: QueryRequest):
    """User-friendly streaming endpoint with fast acknowledgment + hidden CoT"""
    try:
        return StreamingResponse(
            user_friendly_stream_generator(
                request.query,
                request.session_id,
                request.auth_token,
                request.initial_context,  # Pass initial_context to skip ClickHouse
                request.client_context,
            ),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "Access-Control-Allow-Origin": "*",
            },
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/tools")
async def get_available_tools():
    """Get list of available tools"""
    try:
        assistant = await get_assistant()
        # FastTAOAssistant wraps NaturalTAOAssistant, so access tools through the underlying assistant
        underlying_tools = (
            assistant.assistant.tools if hasattr(assistant, "assistant") else {}
        )
        tools_info = {}
        for name, info in underlying_tools.items():
            tools_info[name] = {
                "description": info["description"][:200] + "..."
                if len(info["description"]) > 200
                else info["description"],
                "required_params": info["required"],
            }
        return {"tools": tools_info, "total_count": len(tools_info)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Serve static files (optional - for simple UI)
@app.get("/")
async def serve_index():
    """Serve simple test UI"""
    html_content = """
    <!DOCTYPE html>
    <html>
    <head>
        <title>TAO Analytics Test</title>
        <style>
            body { font-family: Arial, sans-serif; max-width: 800px; margin: 50px auto; padding: 20px; }
            .container { background: #f5f5f5; padding: 20px; border-radius: 8px; }
            input[type="text"] { width: 70%; padding: 10px; margin: 10px 0; }
            button { padding: 10px 20px; margin: 10px 5px; cursor: pointer; }
            .response { background: white; padding: 15px; margin: 20px 0; border-radius: 5px; border-left: 4px solid #007acc; }
            .updates { background: #f9f9f9; padding: 10px; margin: 10px 0; font-family: monospace; font-size: 12px; max-height: 200px; overflow-y: auto; }
        </style>
    </head>
    <body>
        <div class="container">
            <h1>🚀 TAO Analytics API Test</h1>
            <input type="text" id="queryInput" placeholder="Ask about TAO, subnets, or portfolios..." />
            <br>
            <button onclick="querySync()">Query (Sync)</button>
            <button onclick="queryStream()">Query (Stream)</button>
            <button onclick="queryUserStream()">Query (User Stream)</button>
            <button onclick="getTools()">Show Tools</button>

            <div id="updates" class="updates" style="display:none;"></div>
            <div id="response" class="response"></div>
        </div>

        <script>
            async function querySync() {
                const query = document.getElementById('queryInput').value;
                if (!query) return;

                document.getElementById('response').innerHTML = 'Processing...';

                try {
                    const response = await fetch('/api/query', {
                        method: 'POST',
                        headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify({query, user_id: 'test'})
                    });

                    const data = await response.json();
                    document.getElementById('response').innerHTML = `<strong>Response:</strong><br>${data.response}`;
                } catch (error) {
                    document.getElementById('response').innerHTML = `Error: ${error.message}`;
                }
            }

            async function queryStream() {
                const query = document.getElementById('queryInput').value;
                if (!query) return;

                const updatesDiv = document.getElementById('updates');
                const responseDiv = document.getElementById('response');

                updatesDiv.style.display = 'block';
                updatesDiv.innerHTML = '';
                responseDiv.innerHTML = 'Starting stream...';

                try {
                    const response = await fetch('/api/query/stream', {
                        method: 'POST',
                        headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify({query, user_id: 'test'})
                    });

                    const reader = response.body.getReader();
                    const decoder = new TextDecoder();

                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;

                        const chunk = decoder.decode(value);
                        const lines = chunk.split('\\n');

                        for (const line of lines) {
                            if (line.startsWith('data: ')) {
                                try {
                                    const data = JSON.parse(line.slice(6));

                                    if (data.type === 'result') {
                                        responseDiv.innerHTML = `<strong>Final Result:</strong><br>${data.data}`;
                                    } else if (data.type === 'error') {
                                        responseDiv.innerHTML = `<strong>Error:</strong><br>${data.message}`;
                                    } else if (data.type !== 'keepalive') {
                                        updatesDiv.innerHTML += `[${data.type}] ${data.message}<br>`;
                                        updatesDiv.scrollTop = updatesDiv.scrollHeight;
                                    }
                                } catch (e) {
                                    // Ignore JSON parse errors for incomplete chunks
                                }
                            }
                        }
                    }
                } catch (error) {
                    responseDiv.innerHTML = `Stream error: ${error.message}`;
                }
            }

            async function queryUserStream() {
                const query = document.getElementById('queryInput').value;
                if (!query) return;

                const updatesDiv = document.getElementById('updates');
                const responseDiv = document.getElementById('response');

                updatesDiv.style.display = 'block';
                updatesDiv.innerHTML = '';
                responseDiv.innerHTML = 'Starting user-friendly stream...';

                try {
                    const response = await fetch('/api/query/user-stream', {
                        method: 'POST',
                        headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify({query, user_id: 'test'})
                    });

                    const reader = response.body.getReader();
                    const decoder = new TextDecoder();

                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;

                        const chunk = decoder.decode(value);
                        const lines = chunk.split('\\n');

                        for (const line of lines) {
                            if (line.startsWith('data: ')) {
                                try {
                                    const data = JSON.parse(line.slice(6));

                                    if (data.type === 'acknowledgment') {
                                        updatesDiv.innerHTML += `<div style="color: #007acc; font-weight: bold;">💬 ${data.message}</div>`;
                                    } else if (data.type === 'progress') {
                                        updatesDiv.innerHTML += `<div style="color: #666;">🔄 ${data.message}</div>`;
                                    } else if (data.type === 'complete') {
                                        updatesDiv.innerHTML += `<div style="color: #28a745; font-weight: bold;">✅ ${data.message}</div>`;
                                    } else if (data.type === 'result') {
                                        responseDiv.innerHTML = `<strong>Response:</strong><br>${data.data.response}`;
                                    } else if (data.type === 'error') {
                                        responseDiv.innerHTML = `<strong>Error:</strong><br>${data.message}`;
                                    }
                                    
                                    updatesDiv.scrollTop = updatesDiv.scrollHeight;
                                } catch (e) {
                                    // Ignore JSON parse errors for incomplete chunks
                                }
                            }
                        }
                    }
                } catch (error) {
                    responseDiv.innerHTML = `Stream error: ${error.message}`;
                }
            }

            async function getTools() {
                try {
                    const response = await fetch('/api/tools');
                    const data = await response.json();

                    let toolsList = `<strong>Available Tools (${data.total_count}):</strong><br><br>`;
                    for (const [name, info] of Object.entries(data.tools)) {
                        toolsList += `<strong>${name}</strong><br>${info.description}<br><br>`;
                    }

                    document.getElementById('response').innerHTML = toolsList;
                } catch (error) {
                    document.getElementById('response').innerHTML = `Error: ${error.message}`;
                }
            }
        </script>
    </body>
    </html>
    """
    return HTMLResponse(content=html_content)


@app.on_event("startup")
async def startup_event():
    """Initialize the assistant on startup"""
    print("🚀 Starting TAO Analytics Server...")
    try:
        await get_assistant()
        print("✅ TAO assistant ready!")
    except Exception as e:
        print(f"❌ Failed to initialize assistant: {e}")


@app.on_event("shutdown")
async def shutdown_event():
    """Cleanup on shutdown"""
    global assistant, _http_client
    if assistant:
        await assistant.close()
        print("👋 TAO assistant disconnected")
    if _http_client:
        await _http_client.aclose()
        _http_client = None


if __name__ == "__main__":
    print("🚀 Starting TAO Analytics Server on http://0.0.0.0:8080")
    uvicorn.run(
        "server:app",
        host="0.0.0.0",
        port=8080,
        reload=True,
    )
