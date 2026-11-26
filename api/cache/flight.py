"""Single-flight: requests for the same key in one process share one computation.

The first request for a key (the leader) computes; concurrent requests (waiters)
wait for its outcome. Registry entries are per event loop so apps running on
different loops never wait on each other.
"""

import asyncio
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional

from fastapi import Response

from api.cache import codec, settings

# Response parts a waiter can rebuild: (status, body, headers, media type).
Snapshot = tuple[int, bytes, dict[str, str], Optional[str]]


@dataclass
class Outcome:
    """What a leader request produced, shared with same-process waiters."""

    error: Optional[Exception] = None
    value: Any = codec.UNSET
    headers: Optional[dict[str, str]] = None
    snapshot: Optional[Snapshot] = None
    # The result cannot be shared and is not worth waiting for again.
    compute_own: bool = False

    @property
    def shareable(self) -> bool:
        return (
            self.error is not None
            or self.value is not codec.UNSET
            or self.snapshot is not None
        )


# One future per key being computed by a leader request, keyed by event loop too.
IN_FLIGHT: dict[tuple[int, str], "asyncio.Future[Outcome]"] = {}

# Computations still running after the request that started them has gone.
DETACHED: set["asyncio.Future[Any]"] = set()


def detached_count() -> int:
    DETACHED.difference_update({f for f in DETACHED if f.done()})
    return len(DETACHED)


def snapshot(result: Response) -> Optional[Snapshot]:
    """Parts of a plain Response that waiters can rebuild; None if it cannot be
    shared (streaming or body-less responses)."""
    body = getattr(result, "body", None)
    if not isinstance(body, (bytes, bytearray)):
        return None
    headers = {
        k: v
        for k, v in result.headers.items()
        if k.lower() not in ("content-length", "content-type")
    }
    return result.status_code, bytes(body), headers, result.media_type


def rebuild(parts: Snapshot) -> Response:
    status_code, body, headers, media_type = parts
    rebuilt = Response(
        content=body, status_code=status_code, headers=headers, media_type=media_type
    )
    rebuilt.headers[settings.CACHE_STATUS_HEADER] = "MISS"
    return rebuilt


class Flight:
    """This request's role in single-flight for one key.

    ``elect`` decides whether this request serves a cached entry, shares a
    leader's outcome, or becomes the leader. The caller must always call
    ``release`` (in a ``finally``) so a leader publishes its outcome and leaves
    the registry, including when it fails or is cancelled.

    ``registry_key`` is the ``IN_FLIGHT`` key, ``(event loop id, cache key)``; it
    is not the plain cache-key string used by ``store`` and the decorator.
    """

    def __init__(self, key: str):
        self.registry_key = (id(asyncio.get_running_loop()), key)
        self.leader: Optional["asyncio.Future[Outcome]"] = None
        self.outcome: Optional[Outcome] = None
        # The computation that publishes the outcome once the leader's request is gone.
        self._owner: Optional["asyncio.Future[Any]"] = None

    async def elect(
        self, read: Callable[[], Awaitable[Optional[tuple]]]
    ) -> tuple[Optional[tuple], Optional[Outcome]]:
        """Run the bounded election. Returns ``(hit, shared)``.

        ``hit`` is a cache entry to serve, ``shared`` is a leader's outcome to
        reuse, and when both are ``None`` this request must compute (as the
        leader if ``self.leader`` is set, otherwise on its own).
        """
        loop = asyncio.get_running_loop()
        hit = await read()
        shared: Optional[Outcome] = None
        for _ in range(settings.MAX_ELECTION_ROUNDS):
            if hit is not None:
                break
            in_flight = IN_FLIGHT.get(self.registry_key)
            if in_flight is None:
                self.leader = loop.create_future()
                IN_FLIGHT[self.registry_key] = self.leader
                # The previous leader may have stored its entry between our read
                # and this registration.
                hit = await read()
                break
            try:
                shared = await asyncio.wait_for(
                    asyncio.shield(in_flight), settings.FOLLOW_TIMEOUT_SECONDS
                )
            except asyncio.TimeoutError:
                shared = None
            hit = await read()
            if (
                hit is not None
                or shared is None
                or shared.shareable
                or shared.compute_own
            ):
                break
            # The leader left nothing to share (e.g. it was cancelled): elect
            # again, so one waiter takes over and the rest wait.
            shared = None
        return hit, shared

    def hand_over(self, computation: "asyncio.Future[Any]", seconds: float) -> bool:
        """The leader's request is gone but ``computation`` is still running.

        The key stays registered, so waiters keep waiting instead of starting the
        same work again, and ``computation`` publishes the outcome when it ends.
        It is cancelled after ``seconds`` if it is still running by then. Returns
        False, and takes nothing over, when ``MAX_DETACHED_LEADERS`` are already
        running: the caller must then cancel ``computation``.
        """
        if detached_count() >= settings.MAX_DETACHED_LEADERS:
            return False
        self._owner = computation
        DETACHED.add(computation)
        timer = asyncio.get_running_loop().call_later(
            max(seconds, 0), computation.cancel
        )

        def finished(done: "asyncio.Future[Any]") -> None:
            timer.cancel()
            DETACHED.discard(done)
            if not done.cancelled():
                done.exception()  # retrieved: the outcome already carries it
            self._publish()

        computation.add_done_callback(finished)
        return True

    def release(self) -> None:
        if self._owner is not None:
            return  # the computation publishes when it ends
        self._publish()

    def _publish(self) -> None:
        if self.leader is None:
            return
        if IN_FLIGHT.get(self.registry_key) is self.leader:
            del IN_FLIGHT[self.registry_key]
        if not self.leader.done():
            self.leader.set_result(self.outcome or Outcome())
