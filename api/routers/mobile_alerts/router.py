from datetime import datetime, timezone
from fastapi import APIRouter, HTTPException, Depends, Query

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    RegisterDeviceRequest,
    RegisterDeviceResponse,
    MobileAlert,
    CreateMobileAlertRequest,
    UpdateMobileAlertRequest,
    MobileAlertResponse,
    MobileAlertsListResponse,
)

router = APIRouter()


def get_timestamp_ms() -> str:
    """Get current UTC timestamp with millisecond precision for DateTime64(3)."""
    now = datetime.now(timezone.utc)
    return now.strftime("%Y-%m-%d %H:%M:%S") + f".{now.microsecond // 1000:03d}"


# --- Endpoints ---


@router.post(
    "/devices",
    response_model=RegisterDeviceResponse,
    tags=["mobile"],
)
async def register_device(
    data: RegisterDeviceRequest,
    client=Depends(get_clickhouse_client),
):
    """Register a mobile device with its Expo push token."""
    try:
        current_timestamp = get_timestamp_ms()

        insert_query = """
            INSERT INTO default.mobile_devices (
                device_id,
                expo_push_token,
                platform,
                app_version,
                is_active,
                updated_at
            ) VALUES (
                %(device_id)s,
                %(expo_push_token)s,
                %(platform)s,
                %(app_version)s,
                true,
                %(updated_at)s
            )
        """

        await client.query(
            insert_query,
            parameters={
                "device_id": data.device_id,
                "expo_push_token": data.expo_push_token,
                "platform": data.platform,
                "app_version": data.app_version or "",
                "updated_at": current_timestamp,
            },
        )

        logger.info(f"Registered device {data.device_id}")
        return RegisterDeviceResponse(
            success=True,
            message="Device registered successfully",
        )

    except Exception as error:
        logger.exception("Error registering device", exc_info=error)
        raise HTTPException(
            status_code=500, detail=f"Failed to register device: {str(error)}"
        )


@router.post(
    "/alerts",
    response_model=MobileAlertResponse,
    tags=["mobile"],
)
async def create_alert(
    data: CreateMobileAlertRequest,
    client=Depends(get_clickhouse_client),
):
    """Create a new mobile price alert."""
    try:
        current_timestamp = get_timestamp_ms()

        insert_query = """
            INSERT INTO default.mobile_alerts (
                id,
                device_id,
                netuid,
                metric,
                condition,
                target_value,
                is_enabled,
                updated_at
            ) VALUES (
                %(id)s,
                %(device_id)s,
                %(netuid)s,
                %(metric)s,
                %(condition)s,
                %(target_value)s,
                true,
                %(updated_at)s
            )
        """

        await client.query(
            insert_query,
            parameters={
                "id": data.id,
                "device_id": data.device_id,
                "netuid": data.netuid,
                "metric": data.metric,
                "condition": data.condition,
                "target_value": data.target_value,
                "updated_at": current_timestamp,
            },
        )

        logger.info(f"Created alert {data.id} for device {data.device_id}")
        return MobileAlertResponse(
            success=True,
            message="Alert created successfully",
            alert=MobileAlert(
                id=data.id,
                device_id=data.device_id,
                netuid=data.netuid,
                metric=data.metric,
                condition=data.condition,
                target_value=data.target_value,
                is_enabled=True,
            ),
        )

    except Exception as error:
        logger.exception("Error creating alert", exc_info=error)
        raise HTTPException(
            status_code=500, detail=f"Failed to create alert: {str(error)}"
        )


@router.get(
    "/alerts",
    response_model=MobileAlertsListResponse,
    tags=["mobile"],
)
async def list_alerts(
    device_id: str = Query(..., description="Device ID to list alerts for"),
    client=Depends(get_clickhouse_client),
):
    """List all alerts for a device."""
    try:
        query = """
            SELECT 
                id,
                argMax(netuid, updated_at) as netuid,
                argMax(metric, updated_at) as metric,
                argMax(condition, updated_at) as cond,
                argMax(target_value, updated_at) as target_value,
                argMax(is_enabled, updated_at) as is_enabled
            FROM default.mobile_alerts
            WHERE device_id = %(device_id)s
            GROUP BY id
            ORDER BY max(updated_at) DESC
        """

        result = await client.query(query, parameters={"device_id": device_id})

        alerts = [
            MobileAlert(
                id=row[0],
                device_id=device_id,
                netuid=row[1],
                metric=row[2],
                condition=row[3],
                target_value=row[4],
                is_enabled=row[5],
            )
            for row in result.result_rows
        ]

        return MobileAlertsListResponse(success=True, alerts=alerts)

    except Exception as error:
        logger.exception("Error listing alerts", exc_info=error)
        raise HTTPException(
            status_code=500, detail=f"Failed to list alerts: {str(error)}"
        )


@router.put(
    "/alerts/{alert_id}",
    response_model=MobileAlertResponse,
    tags=["mobile"],
)
async def update_alert(
    alert_id: str,
    data: UpdateMobileAlertRequest,
    device_id: str = Query(..., description="Device ID that owns this alert"),
    client=Depends(get_clickhouse_client),
):
    """Update an existing alert (enable/disable, change target value)."""
    try:
        current_timestamp = get_timestamp_ms()

        # Fetch existing alert using subquery to avoid alias conflict
        fetch_query = """
            SELECT id, netuid, metric, cond, target_value, is_enabled
            FROM (
                SELECT 
                    id,
                    argMax(netuid, updated_at) as netuid,
                    argMax(metric, updated_at) as metric,
                    argMax(condition, updated_at) as cond,
                    argMax(target_value, updated_at) as target_value,
                    argMax(is_enabled, updated_at) as is_enabled
                FROM default.mobile_alerts
                WHERE id = %(alert_id)s AND device_id = %(device_id)s
                GROUP BY id
            )
            LIMIT 1
        """

        result = await client.query(
            fetch_query, parameters={"alert_id": alert_id, "device_id": device_id}
        )

        if not result.result_rows:
            raise HTTPException(status_code=404, detail="Alert not found")

        row = result.result_rows[0]
        existing = MobileAlert(
            id=row[0],
            device_id=device_id,
            netuid=row[1],
            metric=row[2],
            condition=row[3],
            target_value=row[4],
            is_enabled=row[5],
        )

        # Merge updates
        new_is_enabled = (
            data.is_enabled if data.is_enabled is not None else existing.is_enabled
        )
        new_target_value = (
            data.target_value
            if data.target_value is not None
            else existing.target_value
        )
        new_condition = (
            data.condition if data.condition is not None else existing.condition
        )

        # Insert updated record (ReplacingMergeTree will handle dedup)
        insert_query = """
            INSERT INTO default.mobile_alerts (
                id,
                device_id,
                netuid,
                metric,
                condition,
                target_value,
                is_enabled,
                updated_at
            ) VALUES (
                %(id)s,
                %(device_id)s,
                %(netuid)s,
                %(metric)s,
                %(condition)s,
                %(target_value)s,
                %(is_enabled)s,
                %(updated_at)s
            )
        """

        await client.query(
            insert_query,
            parameters={
                "id": existing.id,
                "device_id": existing.device_id,
                "netuid": existing.netuid,
                "metric": existing.metric,
                "condition": new_condition,
                "target_value": new_target_value,
                "is_enabled": new_is_enabled,
                "updated_at": current_timestamp,
            },
        )

        logger.info(f"Updated alert {alert_id}")
        return MobileAlertResponse(
            success=True,
            message="Alert updated successfully",
            alert=MobileAlert(
                id=existing.id,
                device_id=existing.device_id,
                netuid=existing.netuid,
                metric=existing.metric,
                condition=new_condition,
                target_value=new_target_value,
                is_enabled=new_is_enabled,
            ),
        )

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error updating alert", exc_info=error)
        raise HTTPException(
            status_code=500, detail=f"Failed to update alert: {str(error)}"
        )


@router.delete(
    "/alerts/{alert_id}",
    response_model=MobileAlertResponse,
    tags=["mobile"],
)
async def delete_alert(
    alert_id: str,
    device_id: str = Query(..., description="Device ID that owns this alert"),
    client=Depends(get_clickhouse_client),
):
    """Delete an alert permanently from the database."""
    try:
        # First check if alert exists and belongs to device
        check_query = """
            SELECT count() as cnt
            FROM default.mobile_alerts
            WHERE id = %(alert_id)s AND device_id = %(device_id)s
        """

        result = await client.query(
            check_query, parameters={"alert_id": alert_id, "device_id": device_id}
        )

        if not result.result_rows or result.result_rows[0][0] == 0:
            raise HTTPException(status_code=404, detail="Alert not found")

        # Delete all rows for this alert (including historical versions)
        delete_query = """
            ALTER TABLE default.mobile_alerts
            DELETE WHERE id = %(alert_id)s AND device_id = %(device_id)s
        """

        await client.query(
            delete_query, parameters={"alert_id": alert_id, "device_id": device_id}
        )

        logger.info(f"Deleted alert {alert_id}")
        return MobileAlertResponse(
            success=True,
            message="Alert deleted successfully",
        )

    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error deleting alert", exc_info=error)
        raise HTTPException(
            status_code=500, detail=f"Failed to delete alert: {str(error)}"
        )
