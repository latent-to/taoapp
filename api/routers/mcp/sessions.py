import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import re

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException

from api import logger
from api.database import get_clickhouse_client
from api.auth import get_authenticated_address
from api.utils import generate_session_id, generate_session_title, generate_share_id
from api.pydantic_models import (
    MessageCreateRequest,
    MessageListResponse,
    MessageResponse,
    SessionCreateRequest,
    SessionListResponse,
    SessionMemoryUpdateRequest,
    SessionResponse,
    ShareInfoResponse,
)

router = APIRouter()

# Validation patterns
WALLET_ADDRESS_PATTERN = re.compile(r"^5[1-9A-HJ-NP-Za-km-z]{47}$")
SESSION_ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
SHARE_ID_PATTERN = re.compile(
    r"^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$",
    re.IGNORECASE,  # UUIDs are case-insensitive per RFC 4122
)


def validate_wallet_address(address: str) -> None:
    """Validate wallet address format to prevent injection."""
    if not WALLET_ADDRESS_PATTERN.match(address):
        raise HTTPException(status_code=400, detail="Invalid wallet address format")


def validate_session_id(session_id: str) -> None:
    """Validate session ID format to prevent injection."""
    if not SESSION_ID_PATTERN.match(session_id):
        raise HTTPException(status_code=400, detail="Invalid session ID format")


def validate_share_id(share_id: str) -> None:
    """Validate share ID (UUID) format to prevent injection."""
    if not SHARE_ID_PATTERN.match(share_id):
        raise HTTPException(status_code=400, detail="Invalid share ID format")


def utc_now() -> datetime:
    """Get current UTC datetime as timezone-aware."""
    return datetime.now(timezone.utc)


# Per-session write locks: the sequence_number read-then-insert in add_message
# must not interleave, or two concurrent messages get the same number. One
# uvicorn worker per container, so with multiple replicas the guarantee is
# per-process (conservative); the read-side ORDER BY tie-break keeps any
# duplicates in a stable order. Entries are reference-counted and removed when
# the last holder releases, so the registry does not grow unboundedly.
_session_write_locks: dict[str, list] = {}


@asynccontextmanager
async def _session_write_lock(session_id: str):
    entry = _session_write_locks.get(session_id)
    if entry is None:
        entry = _session_write_locks[session_id] = [asyncio.Lock(), 0]
    entry[1] += 1
    try:
        async with entry[0]:
            yield
    finally:
        entry[1] -= 1
        if entry[1] == 0:
            _session_write_locks.pop(session_id, None)


@router.post("/mcp/sessions/create", response_model=SessionResponse)
async def create_session(
    data: SessionCreateRequest,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Create new chat session for authenticated wallet user.
    """
    try:
        validate_wallet_address(data.wallet_address)
        if data.wallet_address != auth_address:
            raise HTTPException(status_code=403, detail="Wallet mismatch")

        title = generate_session_title(data.user_query)
        session_id = generate_session_id()
        now = utc_now()

        # Use provided session_memory or default to empty dict
        session_memory_json = (
            json.dumps(data.session_memory) if data.session_memory else "{}"
        )

        # Insert timezone-aware UTC datetime - clickhouse-connect will handle it correctly
        await client.insert(
            "feedback.savant_chat_sessions",
            [
                [
                    session_id,
                    auth_address,
                    title,
                    session_memory_json,  # Use provided memory or empty dict
                    now,
                    now,
                ]
            ],
            column_names=[
                "session_id",
                "wallet_address",
                "session_title",
                "session_memory",
                "created_at",
                "updated_at",
            ],
        )

        return SessionResponse(
            session_id=session_id,
            wallet_address=auth_address,
            session_title=title,
            created_at=now.isoformat(),
            updated_at=now.isoformat(),
        )

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error creating session", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.post("/mcp/sessions/{session_id}/message", response_model=MessageResponse)
async def add_message(
    session_id: str,
    data: MessageCreateRequest,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Add a message to a session (user or savant).
    """
    try:
        validate_session_id(session_id)
        validate_wallet_address(data.wallet_address)
        if data.wallet_address != auth_address:
            raise HTTPException(status_code=403, detail="Wallet mismatch")

        ownership_query = """
            SELECT 1
            FROM feedback.savant_chat_sessions
            WHERE session_id = %(session_id)s
              AND wallet_address = %(auth_address)s
            LIMIT 1
        """
        ownership_result = await client.query(
            ownership_query,
            parameters={"session_id": session_id, "auth_address": auth_address},
        )

        if ownership_result.row_count == 0:
            raise HTTPException(
                status_code=403, detail="Session not found or access denied"
            )

        message_id = generate_session_id()

        async with _session_write_lock(session_id):
            # Get next sequence number
            seq_query = """
                SELECT coalesce(max(sequence_number), -1) + 1 as next_seq
                FROM feedback.savant_chat_messages
                WHERE session_id = %(session_id)s
            """
            seq_result = await client.query(
                seq_query, parameters={"session_id": session_id}
            )
            next_seq = seq_result.first_row[0] if seq_result.row_count > 0 else 0

            # Insert message
            now = utc_now()

            await client.insert(
                "feedback.savant_chat_messages",
                [
                    [
                        message_id,
                        session_id,
                        auth_address,
                        data.role,
                        data.content,
                        now,
                        next_seq,
                        data.model_used,
                        data.tools_used,
                        data.params_used,
                    ]
                ],
                column_names=[
                    "message_id",
                    "session_id",
                    "wallet_address",
                    "role",
                    "content",
                    "timestamp",
                    "sequence_number",
                    "model_used",
                    "tools_used",
                    "params_used",
                ],
            )

        # Update session's updated_at timestamp for activity tracking
        session_query = """
            SELECT 
                min(created_at) as created_at,
                argMax(session_title, updated_at) as title,
                argMax(session_memory, updated_at) as session_memory
            FROM feedback.savant_chat_sessions
            WHERE session_id = %(session_id)s
            GROUP BY session_id
        """
        session_result = await client.query(
            session_query, parameters={"session_id": session_id}
        )

        if session_result.row_count > 0:
            original_created_at = session_result.first_row[0]
            current_title = session_result.first_row[1] or ""
            current_memory = session_result.first_row[2] or "{}"

            # Normalize datetime from ClickHouse - ensure it's timezone-aware UTC
            if isinstance(original_created_at, datetime):
                if original_created_at.tzinfo is None:
                    original_created_at = original_created_at.replace(
                        tzinfo=timezone.utc
                    )
                else:
                    original_created_at = original_created_at.astimezone(timezone.utc)

            await client.insert(
                "feedback.savant_chat_sessions",
                [
                    [
                        session_id,
                        auth_address,
                        current_title,
                        current_memory,
                        original_created_at,
                        now,
                    ]
                ],
                column_names=[
                    "session_id",
                    "wallet_address",
                    "session_title",
                    "session_memory",
                    "created_at",
                    "updated_at",
                ],
            )

        return MessageResponse(
            message_id=message_id,
            role=data.role,
            content=data.content,
            timestamp=now.isoformat(),
            sequence_number=next_seq,
            model_used=data.model_used,
            tools_used=data.tools_used,
            user_feedback="",
        )

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error adding message", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.get("/mcp/sessions/{session_id}/messages", response_model=MessageListResponse)
async def get_messages(
    session_id: str,
    limit: int = 100,
    include_memory: bool = True,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get all messages for a session.
    Optionally includes session_memory for combined fetch (reduces ClickHouse queries).
    """
    try:
        validate_session_id(session_id)
        if limit < 1 or limit > 1000:
            raise HTTPException(
                status_code=400, detail="Limit must be between 1 and 1000"
            )

        # Combined: verify ownership + fetch session_memory in one query
        session_query = """
            SELECT argMax(session_memory, updated_at) as session_memory
            FROM feedback.savant_chat_sessions
            WHERE session_id = %(session_id)s
              AND wallet_address = %(auth_address)s
            GROUP BY session_id
        """
        session_result = await client.query(
            session_query,
            parameters={"session_id": session_id, "auth_address": auth_address},
        )

        if session_result.row_count == 0:
            raise HTTPException(
                status_code=403, detail="Session not found or access denied"
            )

        # Parse session_memory
        session_memory = None
        if include_memory:
            memory_json = session_result.first_row[0] or "{}"
            try:
                session_memory = json.loads(memory_json) if memory_json else {}
            except json.JSONDecodeError:
                session_memory = {}

        # Get messages
        messages_query = """
            SELECT
                message_id,
                role,
                content,
                timestamp,
                sequence_number,
                model_used,
                tools_used,
                params_used
            FROM feedback.savant_chat_messages
            WHERE session_id = %(session_id)s
              AND wallet_address = %(auth_address)s
            ORDER BY sequence_number ASC, timestamp ASC, message_id ASC
            LIMIT %(limit)s
        """
        result = await client.query(
            messages_query,
            parameters={
                "session_id": session_id,
                "auth_address": auth_address,
                "limit": limit,
            },
        )

        messages = []
        for row in result.result_rows:
            timestamp_dt = row[3]
            messages.append(
                MessageResponse(
                    message_id=row[0],
                    role=row[1],
                    content=row[2],
                    timestamp=timestamp_dt.isoformat()
                    if hasattr(timestamp_dt, "isoformat")
                    else str(timestamp_dt),
                    sequence_number=row[4],
                    model_used=row[5] or "",
                    tools_used=row[6] if row[6] else [],
                    params_used=row[7] if row[7] else [],
                    user_feedback="",
                )
            )

        return MessageListResponse(messages=messages, session_memory=session_memory)

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error getting messages", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.get("/mcp/sessions", response_model=SessionListResponse)
async def list_sessions(
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    List user's chat sessions (most recent activity first).
    """
    try:
        query = """
            SELECT
                session_id,
                wallet_address,
                argMax(session_title, updated_at) AS session_title,
                argMax(created_at, updated_at)    AS created_at,
                max(updated_at)                   AS last_updated_at
            FROM feedback.savant_chat_sessions
            WHERE wallet_address = %(auth_address)s
            GROUP BY session_id, wallet_address
            ORDER BY last_updated_at DESC
        """
        result = await client.query(query, parameters={"auth_address": auth_address})

        sessions = []
        for row in result.result_rows:
            # Datetimes from UTC columns are already in UTC (naive or aware)
            created_at_dt = row[3]
            updated_at_dt = row[4]

            sessions.append(
                SessionResponse(
                    session_id=row[0],
                    wallet_address=row[1],
                    session_title=row[2] if row[2] else "New conversation",
                    created_at=created_at_dt.isoformat()
                    if hasattr(created_at_dt, "isoformat")
                    else str(created_at_dt),
                    updated_at=updated_at_dt.isoformat()
                    if hasattr(updated_at_dt, "isoformat")
                    else str(updated_at_dt),
                )
            )

        return SessionListResponse(sessions=sessions, total_count=len(sessions))

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error listing sessions", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.delete("/mcp/sessions/{session_id}")
async def delete_session(
    session_id: str,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Delete a session and its messages.
    """
    try:
        validate_session_id(session_id)

        # Delete session with ownership check in WHERE clause
        # This is a single atomic operation
        await client.command(
            """
            ALTER TABLE feedback.savant_chat_sessions 
            DELETE
            WHERE session_id = %(session_id)s 
              AND wallet_address = %(auth_address)s
            """,
            parameters={"session_id": session_id, "auth_address": auth_address},
        )

        # Also delete all messages for this session
        await client.command(
            """
            ALTER TABLE feedback.savant_chat_messages 
            DELETE
            WHERE session_id = %(session_id)s 
                AND wallet_address = %(auth_address)s
            """,
            parameters={"session_id": session_id, "auth_address": auth_address},
        )

        return {"success": True, "message": "Session deleted"}

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error deleting session", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.get("/mcp/sessions/{session_id}/memory")
async def get_session_memory(
    session_id: str,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get session memory for a session.
    Returns the persisted session memory JSON.
    """
    try:
        validate_session_id(session_id)

        query = """
            SELECT argMax(session_memory, updated_at) as session_memory
            FROM feedback.savant_chat_sessions
            WHERE session_id = %(session_id)s
              AND wallet_address = %(auth_address)s
            GROUP BY session_id
        """
        result = await client.query(
            query, parameters={"session_id": session_id, "auth_address": auth_address}
        )

        if result.row_count == 0:
            raise HTTPException(
                status_code=404, detail="Session not found or access denied"
            )

        memory_json = result.first_row[0] or "{}"
        try:
            memory = json.loads(memory_json) if memory_json else {}
        except json.JSONDecodeError:
            memory = {}

        return {"session_id": session_id, "memory": memory}

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error getting session memory", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.put("/mcp/sessions/{session_id}/memory")
async def update_session_memory(
    session_id: str,
    memory: SessionMemoryUpdateRequest,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Update session memory for a session.
    Persists the session memory JSON to ClickHouse.
    """
    try:
        validate_session_id(session_id)

        # Get current session data
        session_query = """
            SELECT 
                min(created_at) as created_at,
                argMax(session_title, updated_at) as title,
                argMax(session_memory, updated_at) as current_memory
            FROM feedback.savant_chat_sessions
            WHERE session_id = %(session_id)s
              AND wallet_address = %(auth_address)s
            GROUP BY session_id
        """
        session_result = await client.query(
            session_query,
            parameters={"session_id": session_id, "auth_address": auth_address},
        )

        if session_result.row_count == 0:
            raise HTTPException(
                status_code=404, detail="Session not found or access denied"
            )

        original_created_at = session_result.first_row[0]
        current_title = session_result.first_row[1] or ""

        # Normalize datetime
        if isinstance(original_created_at, datetime):
            if original_created_at.tzinfo is None:
                original_created_at = original_created_at.replace(tzinfo=timezone.utc)
            else:
                original_created_at = original_created_at.astimezone(timezone.utc)

        now = utc_now()
        # Convert Pydantic model to dict, excluding None values for cleaner JSON
        memory_dict = memory.model_dump(exclude_none=True)
        memory_json = json.dumps(memory_dict)

        # Insert updated row (ReplacingMergeTree will keep latest by updated_at)
        await client.insert(
            "feedback.savant_chat_sessions",
            [
                [
                    session_id,
                    auth_address,
                    current_title,
                    memory_json,
                    original_created_at,
                    now,
                ]
            ],
            column_names=[
                "session_id",
                "wallet_address",
                "session_title",
                "session_memory",
                "created_at",
                "updated_at",
            ],
        )

        return {"success": True, "session_id": session_id}

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error updating session memory", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.post("/mcp/sessions/{session_id}/share")
async def create_share_link(
    session_id: str,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Create a shareable link for a session.
    Returns a UUID-based share ID that can be used to access the conversation publicly.
    """
    try:
        validate_session_id(session_id)

        # Verify session ownership
        ownership_query = """
            SELECT 1
            FROM feedback.savant_chat_sessions
            WHERE session_id = %(session_id)s AND wallet_address = %(auth_address)s
            LIMIT 1
        """
        ownership_result = await client.query(
            ownership_query,
            parameters={"session_id": session_id, "auth_address": auth_address},
        )

        if ownership_result.row_count == 0:
            raise HTTPException(
                status_code=403, detail="Session not found or access denied"
            )

        # Check for existing active share link
        existing_share_query = """
            SELECT share_id
            FROM feedback.savant_share_mapping
            WHERE session_id = %(session_id)s
              AND wallet_address = %(auth_address)s
              AND is_active = true
            ORDER BY created_at DESC
            LIMIT 1
        """
        existing_share_result = await client.query(
            existing_share_query,
            parameters={"session_id": session_id, "auth_address": auth_address},
        )

        # Return existing share if found
        if existing_share_result.row_count > 0:
            existing_share_id = existing_share_result.first_row[0]
            return {
                "share_id": existing_share_id,
                "share_url": f"/savant/share/{existing_share_id}",
            }

        # Generate new UUID share ID (matches ChatGPT/Claude format)
        share_id = generate_share_id()
        now = utc_now()

        # Insert share mapping
        await client.insert(
            "feedback.savant_share_mapping",
            [[share_id, session_id, auth_address, True, now]],
            column_names=[
                "share_id",
                "session_id",
                "wallet_address",
                "is_active",
                "created_at",
            ],
        )

        return {
            "share_id": share_id,
            "share_url": f"/savant/share/{share_id}",
        }

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error creating share link", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.get("/mcp/shares/{share_id}", response_model=ShareInfoResponse)
async def get_share_info(
    share_id: str,
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get share metadata (public, no authentication required).
    Returns session title and message count for OG image generation.
    """
    try:
        validate_share_id(share_id)

        # Lookup share mapping
        mapping_query = """
            SELECT session_id, is_active, created_at
            FROM feedback.savant_share_mapping
            WHERE share_id = %(share_id)s
            ORDER BY created_at DESC
            LIMIT 1
        """
        mapping_result = await client.query(
            mapping_query, parameters={"share_id": share_id}
        )

        if mapping_result.row_count == 0:
            raise HTTPException(status_code=404, detail="Share not found")

        session_id = mapping_result.first_row[0]
        is_active = mapping_result.first_row[1]
        share_created_at = mapping_result.first_row[2]

        if not is_active:
            raise HTTPException(status_code=404, detail="Share link revoked")

        # Get session title
        session_query = """
            SELECT argMax(session_title, updated_at) as session_title
            FROM feedback.savant_chat_sessions
            WHERE session_id = %(session_id)s
            GROUP BY session_id
        """
        session_result = await client.query(
            session_query, parameters={"session_id": session_id}
        )
        session_title = (
            session_result.first_row[0]
            if session_result.row_count > 0 and session_result.first_row[0]
            else "Savant Conversation"
        )

        # Get message count
        count_query = """
            SELECT count() as cnt
            FROM feedback.savant_chat_messages
            WHERE session_id = %(session_id)s
        """
        count_result = await client.query(
            count_query, parameters={"session_id": session_id}
        )
        message_count = count_result.first_row[0] if count_result.row_count > 0 else 0

        return ShareInfoResponse(
            share_id=share_id,
            session_id=session_id,
            session_title=session_title,
            message_count=message_count,
            is_active=is_active,
            created_at=share_created_at.isoformat()
            if hasattr(share_created_at, "isoformat")
            else str(share_created_at),
        )

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error getting share info", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.get("/mcp/shares/{share_id}/messages", response_model=MessageListResponse)
async def get_shared_session(
    share_id: str,
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get messages from a shared session (public, no authentication required).
    This endpoint allows anyone with a share_id to view the conversation.
    Similar to ChatGPT/Claude share functionality.
    """
    try:
        validate_share_id(share_id)

        # Step 1: Lookup session_id from share_id
        mapping_query = """
            SELECT session_id, is_active
            FROM feedback.savant_share_mapping
            WHERE share_id = %(share_id)s
            LIMIT 1
        """
        mapping_result = await client.query(
            mapping_query, parameters={"share_id": share_id}
        )

        if mapping_result.row_count == 0:
            raise HTTPException(status_code=404, detail="Shared conversation not found")

        session_id = mapping_result.first_row[0]
        is_active = mapping_result.first_row[1]

        if not is_active:
            raise HTTPException(
                status_code=404, detail="This share link has been revoked"
            )

        # Step 2: Check if session exists and get title
        session_query = """
            SELECT
                argMax(session_title, updated_at) as session_title,
                count() as session_count
            FROM feedback.savant_chat_sessions
            WHERE session_id = %(session_id)s
            GROUP BY session_id
        """
        session_result = await client.query(
            session_query, parameters={"session_id": session_id}
        )

        if session_result.row_count == 0:
            raise HTTPException(status_code=404, detail="Shared session not found")

        session_title = (
            session_result.first_row[0]
            if session_result.first_row[0]
            else "Savant Conversation"
        )

        # Get messages (no wallet_address filter - public access)
        messages_query = """
            SELECT
                message_id,
                role,
                content,
                timestamp,
                sequence_number,
                model_used,
                tools_used,
                params_used
            FROM feedback.savant_chat_messages
            WHERE session_id = %(session_id)s
            ORDER BY sequence_number ASC, timestamp ASC, message_id ASC
            LIMIT 100
        """
        result = await client.query(
            messages_query, parameters={"session_id": session_id}
        )

        messages = []
        for row in result.result_rows:
            messages.append(
                MessageResponse(
                    message_id=row[0],
                    role=row[1],
                    content=row[2],
                    timestamp=row[3].isoformat()
                    if hasattr(row[3], "isoformat")
                    else str(row[3]),
                    sequence_number=row[4],
                    model_used=row[5] or "",
                    tools_used=row[6] if row[6] else [],
                    params_used=row[7] if row[7] else [],
                    user_feedback="",
                )
            )

        return MessageListResponse(messages=messages, session_title=session_title)

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error getting shared session", exc_info=error)
        raise HTTPException(status_code=500, detail="Internal server error")
