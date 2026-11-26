import asyncio
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Optional, Any, Iterable

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from fastapi.websockets import WebSocketState

from api import logger
from api.database import ClickHouseClientSingleton

router = APIRouter()


def _bar_from_row(row: dict) -> dict[str, Any]:
    return {
        "time": row["time_window_unix_ms"],
        "open": row["open"],
        "high": row["high"],
        "low": row["low"],
        "close": row["close"],
        "volume": row["volume"],
    }


def _enrich_in_progress_bar(
    current: dict[str, Any], previous: Optional[dict[str, Any]]
) -> dict[str, Any]:
    """Seed open from the previous close when the current bucket has no price range yet."""
    open_ = current["open"]
    high = current["high"]
    low = current["low"]
    close = current["close"]

    if previous is not None and high == low:
        prev_close = previous["close"]
        open_ = prev_close
        high = max(open_, close)
        low = min(open_, close)

    return {
        "time": current["time"],
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": current["volume"],
    }


def _latest_enriched_bars(
    rows: Iterable[dict],
) -> dict[tuple[int, int], dict[str, Any]]:
    grouped: dict[tuple[int, int], list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        key = (row["netuid"], row["interval_minutes"])
        grouped[key].append(_bar_from_row(row))

    enriched: dict[tuple[int, int], dict[str, Any]] = {}
    for key, bars in grouped.items():
        bars.sort(key=lambda bar: bar["time"], reverse=True)
        enriched[key] = _enrich_in_progress_bar(
            bars[0], bars[1] if len(bars) > 1 else None
        )
    return enriched


class ConnectionManager:
    active_connections: dict[int, dict[int, set[WebSocket]]]
    monitoring_task: Optional[asyncio.Task]
    latest_bars: dict[int, dict[int, dict]]
    update_tasks: set[asyncio.Task]
    current_subscriptions: list[tuple[int, int]]
    client: ClickHouseClientSingleton
    connection_last_activity: dict[WebSocket, float]
    _loop: Optional[asyncio.AbstractEventLoop]

    def __init__(self, client: ClickHouseClientSingleton):
        # Store active connections by netuid and resolution
        self.active_connections = defaultdict(lambda: defaultdict(set))
        self.monitoring_task = None
        self.latest_bars = defaultdict(lambda: defaultdict(lambda: defaultdict(dict)))
        self.update_tasks = set()
        self.current_subscriptions = []
        self.client = client
        self.connection_last_activity = {}
        self._loop = None

    def _get_loop_time(self) -> float:
        """Get monotonic time from the event loop (avoids system clock issues)."""
        if self._loop is None:
            self._loop = asyncio.get_running_loop()
        return self._loop.time()

    def touch(self, websocket: WebSocket) -> None:
        """Record liveness for a connection (successful send or received message)."""
        self.connection_last_activity[websocket] = self._get_loop_time()

    @property
    def active_conns(self) -> int:
        """
        Gives total number of active connections.
        """
        return sum(
            len(connections)
            for subnet in self.active_connections.values()
            for connections in subnet.values()
        )

    async def connect(self, websocket: WebSocket, netuid: int, resolution: int):
        await websocket.accept()

        self.active_connections[netuid][resolution].add(websocket)
        self.touch(websocket)
        logger.info(f"New connection for netuid: {netuid}, resolution: {resolution}")

        logger.info(
            f"[websocket_endpoint] Fetching initial bar for netuid={netuid}, resolution={resolution}min"
        )
        initial_bar = self.latest_bars[netuid][resolution] or await get_latest_bar(
            self.client, self, netuid, resolution
        )
        if initial_bar:
            try:
                await websocket.send_json(initial_bar)
                # Update activity timestamp after successful send to prevent premature stale cleanup
                self.touch(websocket)
            except WebSocketDisconnect:
                logger.warning(
                    "[websocket_endpoint] Websocket disconnected before initial bar send."
                )
        else:
            logger.warning("[websocket_endpoint] No initial bar available to send")

        if self.monitoring_task is None or self.monitoring_task.done():
            if self.monitoring_task is not None:
                logger.error(
                    "Previous monitoring task ended unexpectedly: "
                    f"{self.monitoring_task.exception() if not self.monitoring_task.cancelled() else 'cancelled'}"
                )
            self.monitoring_task = asyncio.create_task(self.monitor_subnets_data())
            logger.info("Monitoring task started.")
        logger.info(f"Active connections: {self.active_conns}")

    async def disconnect(self, websocket: WebSocket, netuid: int, resolution: int):
        # Drop activity tracking even if the socket is already gone from
        # active_connections (e.g. stale cleanup raced the endpoint's own cleanup).
        self.connection_last_activity.pop(websocket, None)
        # Remove the connection if it exists
        try:
            self.active_connections[netuid][resolution].remove(websocket)
            if websocket.state == WebSocketState.CONNECTED:
                await websocket.close()

            logger.info(f"Disconnected from netuid: {netuid}, resolution: {resolution}")
            logger.info(f"Active connections: {self.active_conns}")
        except KeyError:
            logger.error(
                f"Attempted to disconnect from netuid: {netuid}, resolution: {resolution}, "
                f"but websocket does not exist in dict."
            )
        except Exception as e:
            logger.exception(
                f"Error occurred while disconnecting websocket: netuid: {netuid}, resolution: {resolution}",
                exc_info=e,
            )

    async def _cleanup_stale_connections(self, max_age_seconds: float = 120.0):
        """Remove connections that are stale or in a bad state."""
        now = self._get_loop_time()
        stale_connections = []

        for netuid in list(self.active_connections.keys()):
            for resolution in list(self.active_connections[netuid].keys()):
                for websocket in list(self.active_connections[netuid][resolution]):
                    should_remove = False
                    reason = ""

                    # Check connection state
                    if websocket.client_state != WebSocketState.CONNECTED:
                        should_remove = True
                        reason = f"bad state: {websocket.client_state}"

                    # Check for stale connections (no activity for max_age_seconds)
                    elif websocket not in self.connection_last_activity:
                        should_remove = True
                        reason = "no activity tracking"

                    elif (
                        now - self.connection_last_activity[websocket] > max_age_seconds
                    ):
                        should_remove = True
                        reason = f"stale for {now - self.connection_last_activity[websocket]:.0f}s"

                    if should_remove:
                        stale_connections.append(
                            (websocket, netuid, resolution, reason)
                        )

        # Clean up stale connections
        for websocket, netuid, resolution, reason in stale_connections:
            logger.warning(
                f"Cleaning up stale connection for netuid={netuid}, resolution={resolution}: {reason}"
            )
            try:
                await self.disconnect(websocket, netuid, resolution)
            except Exception as e:
                logger.error(f"Error cleaning up stale connection: {e}")

        if stale_connections:
            logger.info(
                f"Cleaned up {len(stale_connections)} stale connections. Active: {self.active_conns}"
            )

    def update_latest_bars(self, data: Iterable[dict]) -> None:
        self.latest_bars.clear()
        for (netuid, interval_minutes), bar in _latest_enriched_bars(data).items():
            self.latest_bars[netuid][interval_minutes] = bar

    async def monitor_subnets_data(self):
        while True:
            try:
                # Clean up stale connections before querying
                await self._cleanup_stale_connections()

                netuids_intervals = [
                    (netuid, interval)
                    for netuid in self.active_connections
                    for interval in self.active_connections[netuid]
                    if self.active_connections[netuid][interval]
                ]
                self.current_subscriptions = netuids_intervals
                if netuids_intervals:
                    logger.info(f"Fetching new data for {netuids_intervals}")
                    await get_latest_bars(
                        client=self.client,
                        manager=self,
                        netuids_interval_minutes=netuids_intervals,
                    )
            except Exception as e:
                logger.exception(
                    "Error in subnet monitoring loop; retrying next cycle", exc_info=e
                )
            await asyncio.sleep(4)

    async def send_all_updates(self) -> None:
        async def send_update(
            conn: WebSocket, netuid_: int, resolution_: int, data: dict
        ) -> None:
            try:
                await conn.send_json(data)
                self.touch(conn)
            except RuntimeError:
                await self.disconnect(conn, netuid_, resolution_)

        disconnects = []
        connections = self.active_connections
        try:
            for netuid in self.latest_bars.keys():
                for resolution in self.latest_bars[netuid].keys():
                    for connection in connections[netuid][resolution]:
                        try:
                            if connection.client_state == WebSocketState.CONNECTED:
                                _update_task = asyncio.create_task(
                                    send_update(
                                        connection,
                                        netuid,
                                        resolution,
                                        self.latest_bars[netuid][resolution],
                                    )
                                )
                                self.update_tasks.add(_update_task)
                                _update_task.add_done_callback(
                                    self.update_tasks.discard
                                )
                            else:
                                disconnects.append(
                                    self.disconnect(connection, netuid, resolution)
                                )
                        except Exception as e:
                            logger.exception("Error sending update", exc_info=e)
        finally:
            await asyncio.gather(*disconnects)


async def get_latest_bars(
    client: ClickHouseClientSingleton,
    manager: ConnectionManager,
    netuids_interval_minutes: list[tuple[int, int]],
):
    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    intervals = sorted(set(i for _, i in netuids_interval_minutes))
    max_interval = max(intervals)
    # Look back two full buckets so we can seed the in-progress candle from the prior close.
    start = now - timedelta(minutes=2 * max_interval)

    unique_netuids = sorted(set(n for n, _ in netuids_interval_minutes))
    unique_netuids_sql = ", ".join(str(n) for n in unique_netuids)

    pair_literals = ", ".join(f"({n}, {i})" for n, i in netuids_interval_minutes)

    # 1 block ≈ 12 seconds, ~5 blocks/min. Cover two buckets with buffer.
    blocks_needed = max(1000, int(max_interval * 5 * 4))

    # Pre-fetch max block (fast single-row query on indexed column)
    max_block_result = await client.query(
        "SELECT max(block_number) FROM default.block_info"
    )
    max_block = (
        max_block_result.result_rows[0][0] if max_block_result.result_rows else 0
    )
    min_block = max_block - blocks_needed

    # Build CASE expression for interval-based timestamp bucketing
    ohlc_case = " ".join(
        f"WHEN p.interval_minutes = {i} THEN toStartOfInterval(bi.timestamp, INTERVAL {i} MINUTE)"
        for i in intervals
    )
    vol_case = " ".join(
        f"WHEN p.interval_minutes = {i} THEN toStartOfInterval(bi.timestamp, INTERVAL {i} MINUTE)"
        for i in intervals
    )

    query = f"""
    WITH
        pairs AS (
            SELECT * FROM VALUES('netuid UInt16, interval_minutes UInt16', {pair_literals})
        ),
        ohlc AS (
            SELECT
                d.netuid AS netuid,
                p.interval_minutes AS interval_minutes,
                CASE {ohlc_case} END AS ts,
                argMin(d.price, bi.timestamp) AS open,
                max(d.price) AS high,
                min(d.price) AS low,
                argMax(d.price, bi.timestamp) AS close
            FROM default.dynamic_info_all_subnets AS d
            INNER JOIN default.block_info AS bi FINAL ON d.block_number = bi.block_number
            INNER JOIN pairs AS p ON d.netuid = p.netuid
            WHERE d.netuid IN ({unique_netuids_sql})
              AND d.block_number >= {min_block}
              AND bi.timestamp >= %(start)s
            GROUP BY d.netuid, p.interval_minutes, ts
        ),
        volume AS (
            SELECT
                se.netuid AS netuid,
                p.interval_minutes AS interval_minutes,
                CASE {vol_case} END AS ts,
                sumIf(se.amount_in, se.event_id = 'StakeAdded') + sumIf(se.amount_in, se.event_id = 'StakeRemoved') AS total_volume_alpha
            FROM default.staking_events_all_subnets AS se
            INNER JOIN default.block_info AS bi FINAL ON se.block_number = bi.block_number
            INNER JOIN pairs AS p ON se.netuid = p.netuid
            WHERE se.netuid IN ({unique_netuids_sql})
              AND se.op_type = 'trade'
              AND se.block_number >= {min_block}
              AND bi.timestamp >= %(start)s
            GROUP BY se.netuid, p.interval_minutes, ts
        )
    SELECT
        time_window_unix_ms,
        netuid,
        interval_minutes,
        open,
        high,
        low,
        close,
        volume
    FROM (
        SELECT
            toUnixTimestamp(ohlc.ts) * 1000 AS time_window_unix_ms,
            ohlc.netuid AS netuid,
            ohlc.interval_minutes AS interval_minutes,
            ohlc.open AS open,
            ohlc.high AS high,
            ohlc.low AS low,
            ohlc.close AS close,
            COALESCE(volume.total_volume_alpha, 0) AS volume,
            row_number() OVER (
                PARTITION BY ohlc.netuid, ohlc.interval_minutes
                ORDER BY ohlc.ts DESC
            ) AS rn
        FROM ohlc
        LEFT JOIN volume ON ohlc.ts = volume.ts
            AND ohlc.netuid = volume.netuid
            AND ohlc.interval_minutes = volume.interval_minutes
    )
    WHERE rn <= 2
    """
    params = {
        "start": start,
    }

    results = await client.query(query, params)
    manager.update_latest_bars(results.named_results())
    await manager.send_all_updates()


async def get_latest_bar(
    client: ClickHouseClientSingleton,
    manager: ConnectionManager,
    netuid: int,
    interval_minutes: int,
) -> Optional[dict[str, Any]]:
    """Fetch the latest OHLC bar data for a specific subnet and resolution."""
    try:
        # Look back two buckets so the in-progress candle can open at the prior close.
        now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
        start = now - timedelta(minutes=2 * max(interval_minutes, 2))

        logger.info(
            f"[get_latest_bar] Fetching data for netuid={netuid}, interval={interval_minutes}min"
        )
        logger.info(f"[get_latest_bar] Time range: start={start.isoformat()}")

        # 1 block ≈ 12 seconds, ~5 blocks/min. Cover two buckets with buffer.
        blocks_needed = max(1000, int(interval_minutes * 5 * 4))

        query = f"""
            WITH 
                max_block_info AS (
                    SELECT 
                        max(block_number) AS max_block,
                        max(timestamp) AS max_timestamp,
                        max(block_number) - {blocks_needed} AS min_block
                    FROM default.block_info
                ),
                block_data AS (
                    SELECT 
                        d.block_number AS block_number,
                        d.price AS price,
                        CASE 
                            WHEN b.timestamp = '1970-01-01 00:00:00' THEN 
                                max_timestamp + (d.block_number - max_block) * 12 
                            ELSE b.timestamp 
                        END AS calculated_timestamp
                    FROM default.dynamic_info_all_subnets d 
                    LEFT ANY JOIN default.block_info b ON d.block_number = b.block_number
                    CROSS JOIN max_block_info
                    WHERE d.netuid = %(netuid)s
                      AND d.block_number >= (SELECT min_block FROM max_block_info)
                ),
                ohlc AS (
                    SELECT 
                        toStartOfInterval(calculated_timestamp, INTERVAL %(interval_minutes)s MINUTE) AS timestamp,
                        argMin(price, calculated_timestamp) AS open,
                        max(price) AS high,
                        min(price) AS low,
                        argMax(price, calculated_timestamp) AS close
                    FROM block_data
                    WHERE calculated_timestamp >= %(start)s
                    GROUP BY timestamp
                ),
                volume AS (
                    SELECT 
                        toStartOfInterval(bi.timestamp, INTERVAL 3 MINUTE) AS timestamp,
                        sumIf(se.amount_in, se.event_id = 'StakeAdded') + sumIf(se.amount_in, se.event_id = 'StakeRemoved') AS total_volume_alpha
                    FROM default.staking_events_all_subnets AS se 
                    INNER JOIN default.block_info AS bi FINAL ON se.block_number = bi.block_number
                    WHERE se.netuid = %(netuid)s AND se.op_type = 'trade' AND bi.timestamp >= %(start)s
                    GROUP BY timestamp
                )
            SELECT 
                toUnixTimestamp(ohlc.timestamp) * 1000 AS time_window_unix_ms,
                ohlc.open,
                ohlc.high,
                ohlc.low,
                ohlc.close,
                COALESCE(volume.total_volume_alpha, 0) AS volume
            FROM ohlc LEFT JOIN volume ON ohlc.timestamp = volume.timestamp
            ORDER BY ohlc.timestamp DESC
            LIMIT %(limit)s
        """
        params = {
            "netuid": netuid,
            "interval_minutes": interval_minutes,
            "start": start,
            "limit": 2,
        }
        result = await client.query(query, parameters=params)

        if not result.result_rows:
            logger.info("No result rows")
            return None

        rows = [dict(zip(result.column_names, row)) for row in result.result_rows]
        rows[0]["netuid"] = netuid
        rows[0]["interval_minutes"] = interval_minutes
        if len(rows) > 1:
            rows[1]["netuid"] = netuid
            rows[1]["interval_minutes"] = interval_minutes

        processed_bar = _latest_enriched_bars(rows)[(netuid, interval_minutes)]
        manager.latest_bars[netuid][interval_minutes] = processed_bar
        return processed_bar

    except Exception as e:
        logger.exception("[get_latest_bar] Error fetching latest bar", exc_info=e)
        import traceback

        traceback.print_exception(e)
        return None


@router.websocket("/subnets/{netuid}/{resolution}")
async def websocket_endpoint(
    netuid: int,
    resolution: int,
    websocket: WebSocket,
) -> None:
    """WebSocket endpoint for real-time OHLC data updates."""
    logger.info(f"Initiating websocket connection to {netuid}")
    # Start with validation
    if netuid < 0:
        await websocket.close(code=1008, reason="Invalid netuid")
        return

    if resolution < 1:
        await websocket.close(code=1008, reason="Invalid resolution")
        return
    manager = websocket.state.connection_manager
    logger.info(
        f"[websocket_endpoint] Accepting connection for netuid={netuid}, resolution={resolution}min"
    )
    # Accept the connection
    await manager.connect(websocket, netuid, resolution)

    try:
        # Keep the websocket open
        while True:
            try:
                data = await asyncio.wait_for(websocket.receive_text(), timeout=20)
                logger.info(
                    f"[websocket_endpoint] Received message from client: {data}"
                )
                manager.touch(websocket)
            except asyncio.TimeoutError:
                # Keepalive proves the socket is healthy even when ClickHouse is
                # down and no bar updates are flowing — without this, an outage
                # longer than the stale threshold would reap live connections.
                await websocket.send_json({"type": "ping"})
                manager.touch(websocket)
    except WebSocketDisconnect:
        # Client disconnected
        logger.info(
            f"[websocket_endpoint] Client disconnected for netuid={netuid}, resolution={resolution}min"
        )
    except Exception as e:
        logger.exception(
            "[websocket_endpoint] Error in websocket connection", exc_info=e
        )
        import traceback

        traceback.print_exception(e)
    finally:
        # Clean up
        logger.info(
            f"[websocket_endpoint] Cleaning up for netuid={netuid}, resolution={resolution}min"
        )
        try:
            await manager.disconnect(websocket, netuid, resolution)
        except RuntimeError:
            pass
