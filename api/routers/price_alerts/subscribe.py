from datetime import datetime, timezone
from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Depends, Query

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    PriceAlertSubscriptionRequest,
    PriceAlertSubscriptionResponse,
)

router = APIRouter()


@router.post(
    "/alerts/subscribe",
    response_model=PriceAlertSubscriptionResponse,
    include_in_schema=False,
)
async def subscribe_price_alerts(
    data: PriceAlertSubscriptionRequest,
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Subscribe to price alerts by storing push notification subscription and alert preferences.
    Uses INSERT for upserts in ReplacingMergeTree to preserve alert history.
    This endpoint is not included in the API documentation.
    """
    try:
        current_timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

        # For ReplacingMergeTree, we use INSERT to upsert records
        # ClickHouse will automatically handle deduplication based on primary key (id, netuid)
        # and keep the latest version based on updated_at timestamp
        alerts_processed = 0

        for alert in data.alerts:
            insert_query = """
                INSERT INTO default.alert_subscriptions (
                    id,
                    netuid,
                    subnet_name,
                    metric,
                    condition,
                    target_value,
                    is_active,
                    endpoint,
                    p256dh,
                    auth,
                    created_at,
                    updated_at
                ) VALUES (
                    %(id)s,
                    %(netuid)s,
                    %(subnet_name)s,
                    %(metric)s,
                    %(condition)s,
                    %(target_value)s,
                    %(is_active)s,
                    %(endpoint)s,
                    %(p256dh)s,
                    %(auth)s,
                    %(created_at)s,
                    %(updated_at)s
                )
            """

            # For new records, use current timestamp for created_at
            # For existing records being updated, we preserve the original created_at if available
            created_at = (
                alert.createdAt
                if hasattr(alert, "createdAt") and alert.createdAt
                else current_timestamp
            )

            await client.query(
                insert_query,
                parameters={
                    "id": alert.id,
                    "netuid": alert.netuid,
                    "subnet_name": alert.subnetName,
                    "metric": alert.metric,
                    "condition": alert.condition,
                    "target_value": alert.targetValue,
                    "is_active": alert.isActive,
                    "endpoint": data.endpoint,
                    "p256dh": data.p256dh,
                    "auth": data.auth,
                    "created_at": created_at,
                    "updated_at": current_timestamp,
                },
            )

            alerts_processed += 1

        active_count = len([a for a in data.alerts if a.isActive])
        logger.info(
            f"Successfully processed {alerts_processed} alerts ({active_count} active) for endpoint"
        )

        return PriceAlertSubscriptionResponse(
            success=True,
            message=f"Successfully processed {alerts_processed} alerts ({active_count} active)",
        )

    except Exception as error:
        logger.exception("Error subscribing to price alerts", exc_info=error)
        raise HTTPException(
            status_code=500, detail=f"Failed to subscribe to price alerts: {str(error)}"
        )


@router.put(
    "/alerts/subscribe",
    response_model=PriceAlertSubscriptionResponse,
    include_in_schema=False,
)
async def update_price_alerts(
    data: PriceAlertSubscriptionRequest,
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Update existing price alerts subscription using INSERT for ReplacingMergeTree.
    Preserves alert history through ClickHouse's automatic deduplication.
    This endpoint is not included in the API documentation.
    """
    try:
        current_timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

        # For ReplacingMergeTree, we use INSERT to upsert records
        # ClickHouse will automatically deduplicate based on primary key and keep latest version
        alerts_processed = 0

        for alert in data.alerts:
            # First, check if we have an existing record to preserve created_at
            check_query = """
                SELECT created_at
                FROM default.alert_subscriptions 
                WHERE id = %(id)s AND endpoint = %(endpoint)s
                ORDER BY updated_at DESC
                LIMIT 1
            """

            result = await client.query(
                check_query, parameters={"id": alert.id, "endpoint": data.endpoint}
            )

            # Use existing created_at if found, otherwise use current timestamp
            if result.result_rows:
                existing_created_at = result.result_rows[0][0]
                created_at = (
                    existing_created_at.strftime("%Y-%m-%d %H:%M:%S")
                    if existing_created_at
                    else current_timestamp
                )
            else:
                # Try to get created_at from the alert object (from frontend)
                created_at = (
                    alert.createdAt
                    if hasattr(alert, "createdAt") and alert.createdAt
                    else current_timestamp
                )

            # Insert new version of the record
            insert_query = """
                INSERT INTO default.alert_subscriptions (
                    id,
                    netuid,
                    subnet_name,
                    metric,
                    condition,
                    target_value,
                    is_active,
                    endpoint,
                    p256dh,
                    auth,
                    created_at,
                    updated_at
                ) VALUES (
                    %(id)s,
                    %(netuid)s,
                    %(subnet_name)s,
                    %(metric)s,
                    %(condition)s,
                    %(target_value)s,
                    %(is_active)s,
                    %(endpoint)s,
                    %(p256dh)s,
                    %(auth)s,
                    %(created_at)s,
                    %(updated_at)s
                )
            """

            await client.query(
                insert_query,
                parameters={
                    "id": alert.id,
                    "netuid": alert.netuid,
                    "subnet_name": alert.subnetName,
                    "metric": alert.metric,
                    "condition": alert.condition,
                    "target_value": alert.targetValue,
                    "is_active": alert.isActive,
                    "endpoint": data.endpoint,
                    "p256dh": data.p256dh,
                    "auth": data.auth,
                    "created_at": created_at,
                    "updated_at": current_timestamp,
                },
            )

            alerts_processed += 1

        active_count = len([a for a in data.alerts if a.isActive])
        logger.info(
            f"Successfully updated {alerts_processed} alerts ({active_count} active) for endpoint"
        )

        return PriceAlertSubscriptionResponse(
            success=True,
            message=f"Successfully updated {alerts_processed} alerts ({active_count} active)",
        )

    except Exception as error:
        logger.exception("Error updating price alerts", exc_info=error)
        raise HTTPException(
            status_code=500, detail=f"Failed to update price alerts: {str(error)}"
        )


@router.delete(
    "/alerts/{alert_id}",
    response_model=PriceAlertSubscriptionResponse,
    include_in_schema=False,
)
async def delete_price_alert(
    alert_id: str,
    endpoint: str = Query(..., description="Push subscription endpoint"),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Delete a specific price alert by marking it as deleted.
    This endpoint is not included in the API documentation.
    """
    try:
        current_timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

        # Soft delete by inserting a record with is_active = false and a deletion timestamp
        # This preserves audit trail while effectively removing the alert
        delete_query = """
            INSERT INTO default.alert_subscriptions (
                id,
                netuid,
                subnet_name,
                metric,
                condition,
                target_value,
                is_active,
                endpoint,
                p256dh,
                auth,
                created_at,
                updated_at
            ) 
            SELECT 
                id,
                netuid,
                subnet_name,
                metric,
                condition,
                target_value,
                false as is_active,
                endpoint,
                p256dh,
                auth,
                created_at,
                %(current_timestamp)s as updated_at
            FROM default.alert_subscriptions FINAL
            WHERE id = %(alert_id)s AND endpoint = %(endpoint)s
            ORDER BY updated_at DESC
            LIMIT 1
        """

        result = await client.query(
            delete_query,
            parameters={
                "alert_id": alert_id,
                "endpoint": endpoint,
                "current_timestamp": current_timestamp,
            },
        )

        logger.info(f"Successfully deleted alert {alert_id} for endpoint")

        return PriceAlertSubscriptionResponse(
            success=True, message=f"Successfully deleted alert {alert_id}"
        )

    except Exception as error:
        logger.exception("Error deleting price alert", exc_info=error)
        raise HTTPException(
            status_code=500, detail=f"Failed to delete price alert: {str(error)}"
        )
