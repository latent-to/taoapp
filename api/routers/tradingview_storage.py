from fastapi import APIRouter, HTTPException, Query, Request, Depends
from fastapi.responses import JSONResponse
import json
from datetime import datetime, timezone
import uuid
from clickhouse_connect.driver import AsyncClient
from api.auth import get_authenticated_address
from api.database import get_clickhouse_client
from api.pydantic_models import (
    ChartInfo,
    ChartListResponse,
    ChartSaveResponse,
    ChartLoadResponse,
    ErrorResponse,
)

# Setup logging
from api import logger

router = APIRouter()


def error_payload(message: str) -> dict:
    """JSONResponse cannot serialize a Pydantic model, so error bodies are dumped here.

    Passing the model itself raises during render and turns every handled error into
    an opaque 500 with no body, which TradingView surfaces as a bare failure.
    """
    return ErrorResponse(message=message).model_dump()


# Test endpoint to verify routes are working
@router.get("/test")
async def test_endpoint():
    """Test endpoint to verify TradingView storage routes are working"""
    return {"status": "ok", "message": "TradingView storage API is working"}


@router.get("/health")
async def health_check(clickhouse_client: AsyncClient = Depends(get_clickhouse_client)):
    """Health check endpoint to verify database connectivity"""
    try:
        # Test database connection
        await clickhouse_client.query("SELECT 1")

        # Count charts in database
        chart_count = await clickhouse_client.query(
            "SELECT COUNT(*) FROM tradingview_charts"
        )
        total_charts = chart_count.result_rows[0][0] if chart_count.result_rows else 0

        return {
            "status": "ok",
            "database": "connected",
            "tables": "ready",
            "total_charts": total_charts,
            "message": "TradingView storage is healthy",
        }
    except Exception as e:
        logger.error(f"[TradingView Storage] Health check failed: {e}")
        return {
            "status": "error",
            "database": "error",
            "message": "TradingView storage is unavailable",
        }


@router.get("/debug/charts")
async def debug_charts(
    client: str = Query("tao.app", description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Debug endpoint to see what charts are stored"""
    try:
        result = await clickhouse_client.query(
            "SELECT id, name, symbol, resolution, timestamp, length(content) as content_size "
            "FROM tradingview_charts "
            "WHERE client_id = %(client)s AND user_id = %(user)s ORDER BY timestamp DESC",
            {"client": client, "user": auth_address},
        )

        charts = []
        for row in result.result_rows:
            charts.append(
                {
                    "id": str(row[0]),
                    "name": str(row[1]),
                    "symbol": str(row[2]),
                    "resolution": str(row[3]),
                    "timestamp": int(row[4]),
                    "content_size": int(row[5]),
                }
            )

        return {
            "status": "ok",
            "client_id": client,
            "user_id": auth_address,
            "chart_count": len(charts),
            "charts": charts,
        }
    except Exception as e:
        logger.exception("[Debug Charts] Failed to retrieve charts", exc_info=e)
        return JSONResponse(
            status_code=500,
            content=error_payload(message="An internal error has occurred"),
        )


def generate_chart_id(chart_name: str, symbol: str, user_id: str = "") -> str:
    """Generate a unique chart ID based on the chart name, symbol, and user"""
    # For default charts, create a predictable ID per user/symbol so they overwrite each other
    if chart_name.lower() in ["default", "untitled chart", ""]:
        namespace = uuid.NAMESPACE_DNS
        return str(uuid.uuid5(namespace, f"default_{user_id[:6]}_{symbol}"))
    else:
        # For named charts, create unique IDs
        namespace = uuid.NAMESPACE_DNS
        return str(
            uuid.uuid5(namespace, f"{chart_name}_{symbol}_{user_id[:6]}_{uuid.uuid4()}")
        )


# Chart Layout Endpoints


@router.post("/{api_version}/charts")
async def save_chart(
    api_version: str,
    request: Request,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Save a chart layout"""
    try:
        try:
            content_type = request.headers.get("content-type", "")
            if "application/json" in content_type:
                payload = await request.json()
                raw_content = payload.get("content", "")
                name = payload.get("name", "Default") or "Default"
                symbol = payload.get("symbol", "")
                resolution = payload.get("resolution", "")
            else:
                form = await request.form()
                raw_content = form.get("content", "")
                name = form.get("name", "Default") or "Default"
                symbol = form.get("symbol", "")
                resolution = form.get("resolution", "")

            if not isinstance(raw_content, str):
                raw_content = str(raw_content or "")
            if not raw_content.strip():
                raise HTTPException(
                    status_code=400,
                    detail="Failed to parse request: missing chart content",
                )
            try:
                content = json.dumps(json.loads(raw_content))
            except json.JSONDecodeError:
                raise HTTPException(
                    status_code=400,
                    detail="Failed to parse request: invalid chart content",
                )
            timestamp = int(datetime.now(timezone.utc).timestamp())
            chart_id = generate_chart_id(name, symbol, auth_address)

        except HTTPException as e:
            logger.error(f"HTTPException: {e}")
            raise HTTPException(
                status_code=e.status_code, detail=f"Failed to parse request: {str(e)}"
            )
        except Exception as e:
            logger.error(f"Error parsing request: {e}")
            raise HTTPException(
                status_code=500,
                detail="Failed to parse request: An internal error has occurred on saving chart",
            )

        # Save to ClickHouse
        try:
            # Use ClickHouse-specific INSERT syntax
            await clickhouse_client.insert(
                "tradingview_charts",
                [
                    [
                        chart_id,
                        client,
                        auth_address,
                        name,
                        symbol,
                        resolution,
                        content,
                        timestamp,
                    ]
                ],
                column_names=[
                    "id",
                    "client_id",
                    "user_id",
                    "name",
                    "symbol",
                    "resolution",
                    "content",
                    "timestamp",
                ],
            )
        except Exception as db_error:
            logger.error(
                f"[TradingView Storage] Database error saving chart: {db_error}"
            )
            raise HTTPException(
                status_code=500,
                detail="Database error: An internal error has occurred on saving chart",
            )

        # Return the response in the format TradingView expects
        response = {"status": "ok", "id": chart_id}
        return JSONResponse(
            content=response,
            media_type="application/json",
            headers={"Access-Control-Allow-Origin": "*"},
        )

    except HTTPException as e:
        logger.error(f"Error saving chart: {e.detail}")
        return JSONResponse(
            status_code=e.status_code, content=error_payload(message=str(e.detail))
        )
    except Exception as e:
        logger.exception("Error saving chart", exc_info=e)
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on saving chart"
            ),
        )


@router.get("/{api_version}/charts")
async def load_chart_or_list(
    request: Request,
    api_version: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    chart: str = Query(None, description="Chart ID for loading specific chart"),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Load a specific chart layout or list charts"""
    try:
        if chart:
            result = await clickhouse_client.query(
                "SELECT content FROM tradingview_charts FINAL "
                "WHERE id = %(chart)s AND client_id = %(client)s AND user_id = %(user)s",
                {"chart": chart, "client": client, "user": auth_address},
            )

            if not result.result_rows:
                return JSONResponse(
                    status_code=404,
                    content={"status": "error", "message": "Chart not found"},
                )

            response = {
                "status": "ok",
                "data": {
                    "content": result.result_rows[0][0],
                    "name": "Untitled Chart",
                    "id": chart,
                    "timestamp": int(datetime.now(timezone.utc).timestamp()),
                },
            }

            return JSONResponse(
                content=response,
                media_type="application/json",
                headers={"Access-Control-Allow-Origin": "*"},
            )
        else:
            result = await clickhouse_client.query(
                "SELECT id, name, symbol, resolution, timestamp FROM tradingview_charts FINAL "
                "WHERE client_id = %(client)s AND user_id = %(user)s ORDER BY timestamp DESC",
                {"client": client, "user": auth_address},
            )

            charts = []
            for row in result.result_rows:
                chart_info = {
                    "id": str(row[0]),
                    "name": str(row[1]) if row[1] else "Untitled Chart",
                    "symbol": str(row[2]) if row[2] else "",
                    "resolution": str(row[3]) if row[3] else "",
                    "timestamp": int(row[4]) if row[4] else 0,
                }
                charts.append(chart_info)

            response = {"status": "ok", "data": charts}
            return JSONResponse(
                content=response,
                media_type="application/json",
                headers={"Access-Control-Allow-Origin": "*"},
            )

    except Exception as e:
        logger.error(f"Error in load_chart_or_list: {e}")
        return JSONResponse(
            status_code=500,
            content={"status": "error", "message": "An internal error has occurred."},
        )


@router.delete("/{api_version}/charts")
async def delete_chart(
    api_version: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    chart: str = Query(..., description="Chart ID to delete"),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Delete a specific chart layout"""
    try:
        # Check if chart exists
        result = await clickhouse_client.query(
            "SELECT id FROM tradingview_charts FINAL "
            "WHERE id = %(chart)s AND client_id = %(client)s AND user_id = %(user)s",
            {"chart": chart, "client": client, "user": auth_address},
        )

        if not result.result_rows:
            return JSONResponse(
                status_code=404,
                content={"status": "error", "message": "Chart not found"},
            )

        await clickhouse_client.command(
            "ALTER TABLE tradingview_charts DELETE "
            "WHERE id = %(chart)s AND client_id = %(client)s AND user_id = %(user)s",
            {"chart": chart, "client": client, "user": auth_address},
        )

        return JSONResponse(
            content={"status": "ok"}, headers={"Access-Control-Allow-Origin": "*"}
        )

    except Exception as e:
        logger.error(f"Error deleting chart {chart}: {e}")
        return JSONResponse(
            status_code=500,
            content={"status": "error", "message": "An internal error has occurred."},
        )


# Study Templates (Indicator Templates) Endpoints
@router.get("/{api_version}/study_templates")
async def list_study_templates(
    api_version: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """List all saved indicator templates for a user"""
    try:
        result = await clickhouse_client.query(
            "SELECT id, name, symbol, resolution, timestamp FROM tradingview_study_templates "
            "WHERE client_id = %(client_id)s AND user_id = %(user_id)s ORDER BY timestamp DESC",
            {"client_id": client, "user_id": auth_address},
        )

        templates = [
            ChartInfo(
                id=row[0],
                name=row[1] or "Untitled Template",
                symbol=row[2],
                resolution=row[3],
                timestamp=int(row[4]),
            )
            for row in result.result_rows
        ]

        return ChartListResponse(data=templates)

    except Exception as e:
        logger.error(f"Error listing study templates: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(message="An internal error has occurred."),
        )


@router.post("/{api_version}/study_templates")
async def save_study_template(
    api_version: str,
    request: Request,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Save an indicator template"""
    try:
        body = await request.body()
        template_data = json.loads(body)

        name = template_data.get("name", "Default")
        symbol = template_data.get("symbol", "")
        resolution = template_data.get("resolution", "")
        template_id = generate_chart_id(name, symbol, auth_address)
        timestamp = int(datetime.now(timezone.utc).timestamp())
        content = template_data.get("content", "")

        await clickhouse_client.insert(
            "tradingview_study_templates",
            [
                [
                    template_id,
                    client,
                    auth_address,
                    name,
                    symbol,
                    resolution,
                    content,
                    timestamp,
                ]
            ],
            column_names=[
                "id",
                "client_id",
                "user_id",
                "name",
                "symbol",
                "resolution",
                "content",
                "timestamp",
            ],
        )

        return ChartSaveResponse(id=template_id)

    except Exception as e:
        logger.error(f"Error saving study template: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on saving study template"
            ),
        )


@router.get("/{api_version}/study_templates/{template_id}")
async def load_study_template(
    api_version: str,
    template_id: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Load a specific indicator template"""
    try:
        result = await clickhouse_client.query(
            "SELECT content FROM tradingview_study_templates "
            "WHERE id = %(template_id)s AND client_id = %(client_id)s AND user_id = %(user_id)s",
            {"template_id": template_id, "client_id": client, "user_id": auth_address},
        )

        if not result.result_rows:
            return JSONResponse(
                status_code=404,
                content=error_payload(message="Study template not found"),
            )

        content = result.result_rows[0][0]
        template_data = json.loads(content)

        return ChartLoadResponse(data=template_data)

    except Exception as e:
        logger.error(f"Error loading study template {template_id}: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on loading study template"
            ),
        )


@router.delete("/{api_version}/study_templates/{template_id}")
async def delete_study_template(
    api_version: str,
    template_id: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Delete a specific indicator template"""
    try:
        result = await clickhouse_client.query(
            "SELECT id FROM tradingview_study_templates "
            "WHERE id = %(template_id)s AND client_id = %(client_id)s AND user_id = %(user_id)s",
            {"template_id": template_id, "client_id": client, "user_id": auth_address},
        )

        if not result.result_rows:
            return JSONResponse(
                status_code=404,
                content=error_payload(message="Study template not found"),
            )

        await clickhouse_client.command(
            "ALTER TABLE tradingview_study_templates DELETE "
            "WHERE id = %(template_id)s AND client_id = %(client)s AND user_id = %(user)s",
            {"template_id": template_id, "client": client, "user": auth_address},
        )

        return JSONResponse(content={"status": "ok"})

    except Exception as e:
        logger.error(f"Error deleting study template {template_id}: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on deleting study template"
            ),
        )


# Drawing Templates Endpoints
@router.get("/{api_version}/drawing_templates")
async def list_drawing_templates(
    api_version: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """List all saved drawing templates for a user"""
    try:
        result = await clickhouse_client.query(
            "SELECT id, name, symbol, resolution, timestamp FROM tradingview_drawing_templates "
            "WHERE client_id = %(client_id)s AND user_id = %(user_id)s ORDER BY timestamp DESC",
            {"client_id": client, "user_id": auth_address},
        )

        templates = [
            ChartInfo(
                id=row[0],
                name=row[1] or "Untitled Drawing Template",
                symbol=row[2],
                resolution=row[3],
                timestamp=int(row[4]),
            )
            for row in result.result_rows
        ]

        return ChartListResponse(data=templates)

    except Exception as e:
        logger.error(f"Error listing drawing templates: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on listing drawing templates"
            ),
        )


@router.post("/{api_version}/drawing_templates")
async def save_drawing_template(
    api_version: str,
    request: Request,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Save a drawing template"""
    try:
        body = await request.body()
        template_data = json.loads(body)

        name = template_data.get("name", "Default")
        symbol = template_data.get("symbol", "")
        resolution = template_data.get("resolution", "")
        template_id = generate_chart_id(name, symbol, auth_address)
        timestamp = int(datetime.now(timezone.utc).timestamp())
        content = template_data.get("content", "")

        await clickhouse_client.insert(
            "tradingview_drawing_templates",
            [
                [
                    template_id,
                    client,
                    auth_address,
                    name,
                    symbol,
                    resolution,
                    content,
                    timestamp,
                ]
            ],
            column_names=[
                "id",
                "client_id",
                "user_id",
                "name",
                "symbol",
                "resolution",
                "content",
                "timestamp",
            ],
        )

        return ChartSaveResponse(id=template_id)

    except Exception as e:
        logger.error(f"Error saving drawing template: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on saving drawing template"
            ),
        )


@router.get("/{api_version}/drawing_templates/{template_id}")
async def load_drawing_template(
    api_version: str,
    template_id: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Load a specific drawing template"""
    try:
        result = await clickhouse_client.query(
            "SELECT content FROM tradingview_drawing_templates "
            "WHERE id = %(template_id)s AND client_id = %(client_id)s AND user_id = %(user_id)s",
            {"template_id": template_id, "client_id": client, "user_id": auth_address},
        )

        if not result.result_rows:
            return JSONResponse(
                status_code=404,
                content=error_payload(message="Drawing template not found"),
            )

        content = result.result_rows[0][0]
        template_data = json.loads(content)

        return ChartLoadResponse(data=template_data)

    except Exception as e:
        logger.error(f"Error loading drawing template {template_id}: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on loading drawing template"
            ),
        )


@router.delete("/{api_version}/drawing_templates/{template_id}")
async def delete_drawing_template(
    api_version: str,
    template_id: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Delete a specific drawing template"""
    try:
        result = await clickhouse_client.query(
            "SELECT id FROM tradingview_drawing_templates "
            "WHERE id = %(template_id)s AND client_id = %(client_id)s AND user_id = %(user_id)s",
            {"template_id": template_id, "client_id": client, "user_id": auth_address},
        )

        if not result.result_rows:
            return JSONResponse(
                status_code=404,
                content=error_payload(message="Drawing template not found"),
            )

        await clickhouse_client.command(
            "ALTER TABLE tradingview_drawing_templates DELETE "
            "WHERE id = %(template_id)s AND client_id = %(client)s AND user_id = %(user)s",
            {"template_id": template_id, "client": client, "user": auth_address},
        )

        return JSONResponse(content={"status": "ok"})

    except Exception as e:
        logger.error(f"Error deleting drawing template {template_id}: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on deleting drawing template"
            ),
        )


# Drawings Endpoints (for separate drawing storage)
@router.get("/{api_version}/drawings")
async def list_drawings(
    api_version: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """List all saved drawings for a user"""
    try:
        result = await clickhouse_client.query(
            "SELECT id, name, symbol, resolution, timestamp FROM tradingview_drawings "
            "WHERE client_id = %(client_id)s AND user_id = %(user_id)s ORDER BY timestamp DESC",
            {"client_id": client, "user_id": auth_address},
        )

        drawings = [
            ChartInfo(
                id=row[0],
                name=row[1] or "Untitled Drawing",
                symbol=row[2],
                resolution=row[3],
                timestamp=int(row[4]),
            )
            for row in result.result_rows
        ]

        return ChartListResponse(data=drawings)

    except Exception as e:
        logger.error(f"Error listing drawings: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on listing drawings"
            ),
        )


@router.post("/{api_version}/drawings")
async def save_drawing(
    api_version: str,
    request: Request,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Save a drawing"""
    try:
        body = await request.body()
        drawing_data = json.loads(body)

        name = drawing_data.get("name", "Default")
        symbol = drawing_data.get("symbol", "")
        resolution = drawing_data.get("resolution", "")
        drawing_id = generate_chart_id(name, symbol, auth_address)
        timestamp = int(datetime.now(timezone.utc).timestamp())
        content = drawing_data.get("content", "")

        await clickhouse_client.insert(
            "tradingview_drawings",
            [
                [
                    drawing_id,
                    client,
                    auth_address,
                    name,
                    symbol,
                    resolution,
                    content,
                    timestamp,
                ]
            ],
            column_names=[
                "id",
                "client_id",
                "user_id",
                "name",
                "symbol",
                "resolution",
                "content",
                "timestamp",
            ],
        )

        return ChartSaveResponse(id=drawing_id)

    except Exception as e:
        logger.error(f"Error saving drawing: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on saving drawing"
            ),
        )


@router.get("/{api_version}/drawings/{drawing_id}")
async def load_drawing(
    api_version: str,
    drawing_id: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Load a specific drawing"""
    try:
        result = await clickhouse_client.query(
            "SELECT content FROM tradingview_drawings "
            "WHERE id = %(drawing_id)s AND client_id = %(client_id)s AND user_id = %(user_id)s",
            {"drawing_id": drawing_id, "client_id": client, "user_id": auth_address},
        )

        if not result.result_rows:
            return JSONResponse(
                status_code=404, content=error_payload(message="Drawing not found")
            )

        content = result.result_rows[0][0]
        drawing_data = json.loads(content)

        return ChartLoadResponse(data=drawing_data)

    except Exception as e:
        logger.error(f"Error loading drawing {drawing_id}: {e}")
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on loading drawing"
            ),
        )


@router.delete("/{api_version}/drawings/{drawing_id}")
async def delete_drawing(
    api_version: str,
    drawing_id: str,
    client: str = Query(..., description="Client ID"),
    auth_address: str = Depends(get_authenticated_address),
    clickhouse_client: AsyncClient = Depends(get_clickhouse_client),
):
    """Delete a specific drawing"""
    try:
        result = await clickhouse_client.query(
            "SELECT id FROM tradingview_drawings "
            "WHERE id = %(drawing_id)s AND client_id = %(client_id)s AND user_id = %(user_id)s",
            {"drawing_id": drawing_id, "client_id": client, "user_id": auth_address},
        )

        if not result.result_rows:
            return JSONResponse(
                status_code=404, content=error_payload(message="Drawing not found")
            )

        await clickhouse_client.command(
            "ALTER TABLE tradingview_drawings DELETE "
            "WHERE id = %(drawing_id)s AND client_id = %(client)s AND user_id = %(user)s",
            {"drawing_id": drawing_id, "client": client, "user": auth_address},
        )

        return JSONResponse(content={"status": "ok"})

    except Exception as e:
        logger.exception(f"Error deleting drawing {drawing_id}", exc_info=e)
        return JSONResponse(
            status_code=500,
            content=error_payload(
                message="An internal error has occurred on deleting drawing"
            ),
        )
