from contextlib import AsyncExitStack
from urllib.parse import urlsplit

from async_substrate_interface.async_substrate import AsyncSubstrateInterface


def normalize_rpc_url(url: str) -> tuple[str, str, int | None, str]:
    """Scheme, host, defaulted port, and path for comparing websocket URLs."""
    parts = urlsplit(url)
    scheme = parts.scheme.lower()
    host = (parts.hostname or "").lower()
    if parts.port is not None:
        port = parts.port
    elif scheme == "wss":
        port = 443
    elif scheme == "ws":
        port = 80
    else:
        port = None
    return (scheme, host, port, parts.path or "")


def make_substrate_client(url: str) -> AsyncSubstrateInterface:
    return AsyncSubstrateInterface(
        url,
        ss58_format=42,
        chain_name="Bittensor",
        ws_shutdown_timer=None,
    )


async def connect_substrate_clients(
    stack: AsyncExitStack, lite_url: str, archive_url: str
) -> tuple[AsyncSubstrateInterface, AsyncSubstrateInterface]:
    """Open lite and archive websockets; share one client when URLs match."""
    lite_client = await stack.enter_async_context(make_substrate_client(lite_url))
    if normalize_rpc_url(archive_url) == normalize_rpc_url(lite_url):
        return lite_client, lite_client
    archive_client = await stack.enter_async_context(make_substrate_client(archive_url))
    return lite_client, archive_client
