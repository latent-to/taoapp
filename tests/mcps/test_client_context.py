import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

# The Savant server needs the MCP SDK, which the API test environment lacks.
pytest.importorskip("mcp")

# The Savant server imports its siblings as top-level modules.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "mcps" / "server"))

from natural_tao_assistant import (  # noqa: E402
    CLIENT_CONTEXT_NOTES,
    client_context_note,
)
from server import QueryRequest  # noqa: E402


@pytest.mark.parametrize("client_context", sorted(CLIENT_CONTEXT_NOTES))
def test_known_client_context_gives_its_note(client_context):
    note = client_context_note(client_context)
    assert note == f"\nCLIENT CONTEXT: {CLIENT_CONTEXT_NOTES[client_context]}\n"


@pytest.mark.parametrize("client_context", [None, "", "desktop"])
def test_absent_or_unknown_client_context_gives_no_note(client_context):
    assert client_context_note(client_context) == ""


@pytest.mark.parametrize("client_context", sorted(CLIENT_CONTEXT_NOTES))
def test_query_request_accepts_each_known_client_context(client_context):
    request = QueryRequest(query="hi", client_context=client_context)
    assert request.client_context == client_context


def test_query_request_defaults_to_no_client_context():
    assert QueryRequest(query="hi").client_context is None


def test_query_request_rejects_unlisted_client_context():
    with pytest.raises(ValidationError):
        QueryRequest(query="hi", client_context="desktop")
