from datetime import datetime, time
from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, Path, HTTPException, Depends

from api.cache import cache
from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import NetworkGraph, NetworkNode, NetworkEdge

router = APIRouter()


@router.get(
    "/graph/network/{coldkey}",
    response_model=NetworkGraph,
    summary="(Paid) Get Address Network Graph",
    description="Build a coldkey network graph based on transfer and stake transfer events",
)
@cache(expire=12)
async def get_network_graph(
    coldkey: str = Path(..., description="Center coldkey for the network graph"),
    client: AsyncClient = Depends(get_clickhouse_client),
    start_date: Optional[datetime] = Query(
        None, description="Start date for filtering transfers"
    ),
    end_date: Optional[datetime] = Query(
        None, description="End date for filtering transfers"
    ),
):
    """
    Get social network graph centered around a specific coldkey.

    Returns a graph structure with:
    - nodes: list of unique coldkey addresses (center + 1 layer connections)
    - edges: list of unique directed interactions (aggregated per type and direction)
    """
    try:
        # Build date filter clause and query parameters
        date_filter = ""
        query_params = {"coldkey": coldkey}

        if start_date:
            # Ensure start time defaults to 00:00:00
            start_datetime = datetime.combine(start_date.date(), time.min)
            date_filter += " AND timestamp >= %(start_date)s"
            query_params["start_date"] = start_datetime

        if end_date:
            # Ensure end time defaults to 23:59:59
            end_datetime = datetime.combine(end_date.date(), time(23, 59, 59))
            date_filter += " AND timestamp <= %(end_date)s"
            query_params["end_date"] = end_datetime

        # Optimized query to get unique 1-layer directed edges and nodes
        transfer_query = f"""
        WITH transfer_edges_raw AS (
            SELECT 
                coldkey as from_address,
                target_coldkey as to_address,
                'transfer' as type
            FROM raw.transfer_events
            WHERE (coldkey = %(coldkey)s OR target_coldkey = %(coldkey)s) {date_filter}
                AND coldkey != target_coldkey  -- Exclude self-transfers
                AND coldkey != ''
                AND target_coldkey != ''
                AND tao > 0
        ),
        stake_transfer_edges_raw AS (
            SELECT 
                coldkey as from_address,
                COALESCE(target_coldkey, hotkey) as to_address,
                'stake_transfer' as type
            FROM raw.stake_transferred_events
            WHERE (coldkey = %(coldkey)s OR target_coldkey = %(coldkey)s OR hotkey = %(coldkey)s) {date_filter}
                AND coldkey != COALESCE(target_coldkey, hotkey)  -- Exclude self-transfers
                AND coldkey != ''
                AND COALESCE(target_coldkey, hotkey) != ''
                AND tao > 0
        ),
        all_edges AS (
            SELECT DISTINCT from_address, to_address, type
            FROM transfer_edges_raw
            UNION DISTINCT
            SELECT DISTINCT from_address, to_address, type
            FROM stake_transfer_edges_raw
        ),
        all_addresses AS (
            SELECT DISTINCT from_address as address FROM all_edges
            UNION DISTINCT
            SELECT DISTINCT to_address as address FROM all_edges
            UNION DISTINCT
            SELECT %(coldkey)s as address  -- Include center even if isolated
        )
        SELECT 
            'edges' as result_type,
            from_address,
            to_address,
            type,
            '' as dummy1,
            '' as dummy2,
            0 as dummy3
        FROM all_edges
        
        UNION ALL
        
        SELECT 
            'nodes' as result_type,
            address as from_address,
            '' as to_address,
            '' as type,
            '' as dummy1,
            '' as dummy2,
            0 as dummy3
        FROM all_addresses
        ORDER BY result_type, from_address
        """

        # Execute the query
        result = await client.query(transfer_query, query_params)

        # Process results
        nodes = []
        edges = []
        seen_nodes = set()

        for row in result.named_results():
            if row["result_type"] == "nodes":
                addr = row["from_address"]
                if addr not in seen_nodes:
                    nodes.append(NetworkNode(address=addr))
                    seen_nodes.add(addr)
            elif row["result_type"] == "edges":
                edges.append(
                    NetworkEdge(
                        from_address=row["from_address"],
                        to_address=row["to_address"],
                        type=row["type"],
                    )
                )

        logger.info(
            f"Network graph generated for coldkey {coldkey} with {len(nodes)} nodes and {len(edges)} edges"
        )

        return NetworkGraph(nodes=nodes, edges=edges)

    except HTTPException as e:
        logger.exception("Error generating network graph on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error generating network graph", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
