#!/usr/bin/env python3
"""
Mobile Alert Monitor

Monitors subnet metrics and sends Expo push notifications to mobile devices
when their alerts are triggered.

Usage:
    python -m etl.python.mobile_alert_monitor
"""

import os
import sys
import aiohttp
from datetime import datetime, timezone
from dataclasses import dataclass
from typing import Literal, Optional
from uuid import uuid4

import uvloop

from etl.python.utils.utils import clickhouse_conn, logger

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"


@dataclass
class MobileAlert:
    """Represents a mobile alert from the database"""

    id: str
    device_id: str
    netuid: int
    metric: Literal[
        "price",
        "total_volume_pct_change",
        "price_1h_pct_change",
        "price_1d_pct_change",
    ]
    condition: Literal["above", "below"]
    target_value: float
    expo_push_token: str


@dataclass
class SubnetMetrics:
    """Represents current subnet metrics data"""

    netuid: int
    subnet_name: str
    price: float
    total_volume_pct_change: float
    price_1h_pct_change: float
    price_1d_pct_change: float
    last_updated: datetime

    def get_metric_value(self, metric: str) -> float:
        """Get the value for a specific metric"""
        metric_mapping = {
            "price": self.price,
            "total_volume_pct_change": self.total_volume_pct_change,
            "price_1h_pct_change": self.price_1h_pct_change,
            "price_1d_pct_change": self.price_1d_pct_change,
        }
        return metric_mapping.get(metric, 0.0)

    def get_metric_display_name(self, metric: str) -> str:
        """Get display name for a metric"""
        metric_names = {
            "price": "Price",
            "total_volume_pct_change": "Volume Change",
            "price_1h_pct_change": "1H Price Change",
            "price_1d_pct_change": "24H Price Change",
        }
        return metric_names.get(metric, "Unknown")

    def get_metric_unit(self, metric: str) -> str:
        """Get unit for a metric"""
        metric_units = {
            "price": "TAO",
            "total_volume_pct_change": "%",
            "price_1h_pct_change": "%",
            "price_1d_pct_change": "%",
        }
        return metric_units.get(metric, "")

    def should_trigger_alert(self, alert: MobileAlert) -> bool:
        """Check if alert should trigger"""
        # Skip price-related alerts if price is 0.0 (missing/null from API)
        # This prevents false positives when price data is unavailable
        if alert.metric == "price" and self.price == 0.0:
            return False

        current_value = self.get_metric_value(alert.metric)

        # Use standard above/below logic
        if alert.condition == "above":
            return current_value >= alert.target_value
        elif alert.condition == "below":
            return current_value <= alert.target_value

        return False


def safe_float(value: Optional[float | int | str], default: float = 0.0) -> float:
    """Safely convert a value to float, handling None and missing values"""
    if value is None:
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


class TaoApiClient:
    """Client for fetching subnet metrics from TAO API"""

    def __init__(self):
        self.base_url = "https://api.tao.app/api/beta"
        self.session = None
        self.api_key = os.getenv("TAO_API_KEY")
        self.headers = {"X-API-Key": self.api_key} if self.api_key else {}

    async def __aenter__(self):
        self.session = aiohttp.ClientSession()
        return self

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        if self.session:
            await self.session.close()

    async def get_subnet_metrics(self) -> list[SubnetMetrics]:
        """Fetch current subnet metrics from the public TAO API endpoint"""
        try:
            url = f"{self.base_url}/subnet_screener"
            async with self.session.get(url, headers=self.headers) as response:
                if response.status != 200:
                    logger.error(f"Failed to fetch subnet metrics: {response.status}")
                    return []
                data = await response.json()
                metrics = []
                for item in data:
                    try:
                        netuid = int(item.get("netuid"))
                        metrics.append(
                            SubnetMetrics(
                                netuid=netuid,
                                subnet_name=item.get("subnet_name", f"Subnet {netuid}"),
                                price=safe_float(item.get("price")),
                                total_volume_pct_change=safe_float(
                                    item.get("total_volume_pct_change")
                                ),
                                price_1h_pct_change=safe_float(
                                    item.get("price_1h_pct_change")
                                ),
                                price_1d_pct_change=safe_float(
                                    item.get("price_1d_pct_change")
                                ),
                                last_updated=datetime.now(timezone.utc),
                            )
                        )
                    except Exception as e:
                        netuid = item.get("netuid", "unknown")
                        logger.warning(
                            f"Skipping subnet {netuid} due to parsing error: {e}"
                        )
                        continue  # Skip this item but continue processing others
                return metrics
        except Exception as e:
            logger.error(f"Error fetching subnet metrics: {e}")
            return []


async def get_active_mobile_alerts() -> list[MobileAlert]:
    """Fetch enabled mobile alerts with their device's Expo push token"""
    async with clickhouse_conn() as client:
        query = """
            WITH active_devices AS (
                SELECT device_id, expo_push_token
                FROM default.mobile_devices
                WHERE is_active = true AND expo_push_token != ''
                ORDER BY updated_at DESC
                LIMIT 1 BY device_id
            ),
            last_triggers AS (
                SELECT alert_id, MAX(triggered_at) as last_triggered_at
                FROM default.mobile_alert_triggers
                GROUP BY alert_id
            )
            SELECT 
                a.id AS id,
                a.device_id AS device_id,
                a.netuid AS netuid,
                a.metric AS metric,
                a.condition AS condition,
                a.target_value AS target_value,
                ad.expo_push_token AS expo_push_token
            FROM default.mobile_alerts a
            JOIN active_devices ad ON a.device_id = ad.device_id
            LEFT JOIN last_triggers lt ON a.id = lt.alert_id
            WHERE a.is_enabled = true
              AND (lt.last_triggered_at IS NULL 
                   OR lt.last_triggered_at < now() - INTERVAL 1 HOUR)
            ORDER BY a.updated_at DESC
            LIMIT 1 BY a.id
        """
        result = await client.query(query)

        return [
            MobileAlert(
                id=row[0],
                device_id=row[1],
                netuid=row[2],
                metric=row[3],
                condition=row[4],
                target_value=row[5],
                expo_push_token=row[6],
            )
            for row in result.result_rows
        ]


async def deactivate_device(token: str):
    """Deactivate a device with an invalid/unregistered push token"""
    escaped_token = token.replace("'", "''")
    async with clickhouse_conn() as client:
        await client.command(f"""
            ALTER TABLE default.mobile_devices
            UPDATE is_active = false
            WHERE expo_push_token = '{escaped_token}'
        """)
    logger.info(f"🚫 Deactivated device with token: {token[:20]}...")


async def send_expo_notification(
    token: str, title: str, body: str, data: dict
) -> tuple[bool, str]:
    """Send push notification via Expo's push service"""
    payload = {
        "to": token,
        "title": title,
        "body": body,
        "sound": "default",
        "badge": 1,
        "data": data,
        "priority": "high",
    }

    try:
        async with aiohttp.ClientSession() as session:
            async with session.post(EXPO_PUSH_URL, json=payload) as response:
                result = await response.json()
                if response.status == 200:
                    # Expo returns status in data field
                    if isinstance(result, dict) and result.get("data"):
                        expo_data = result["data"]
                        # Handle both single notification and batch responses
                        if isinstance(expo_data, list):
                            expo_data = expo_data[0]
                        if expo_data.get("status") == "ok":
                            return True, ""
                        # Handle error responses
                        error = expo_data.get("message", "Unknown error")
                        details = expo_data.get("details", {})
                        # Deactivate device if token is no longer valid
                        if details.get("error") == "DeviceNotRegistered":
                            await deactivate_device(token)
                        return False, error
                    return False, "Invalid response format"
                error = result.get("message", f"HTTP {response.status}")
                return False, error
    except Exception as e:
        logger.error(f"Exception sending Expo notification: {e}")
        return False, str(e)


async def log_trigger(
    alert: MobileAlert,
    trigger_value: float,
    success: bool,
    error: str,
) -> str:
    """Log alert trigger to audit table. Returns the trigger ID."""
    trigger_id = str(uuid4())
    async with clickhouse_conn() as client:
        await client.insert(
            "default.mobile_alert_triggers",
            [
                [
                    trigger_id,
                    alert.id,
                    alert.device_id,
                    alert.netuid,
                    alert.metric,
                    trigger_value,
                    alert.target_value,
                    alert.condition,
                    success,
                    error or "",
                    datetime.now(timezone.utc),
                ]
            ],
            column_names=[
                "id",
                "alert_id",
                "device_id",
                "netuid",
                "metric",
                "trigger_value",
                "target_value",
                "condition",
                "notification_sent",
                "notification_error",
                "triggered_at",
            ],
        )
    return trigger_id


async def update_trigger_notification_status(
    trigger_id: str,
    success: bool,
    error: str,
):
    """Update the notification status of an existing trigger log entry"""
    # Escape single quotes in error message for SQL safety
    escaped_error = (error or "").replace("'", "''")
    async with clickhouse_conn() as client:
        await client.command(
            f"""
            ALTER TABLE default.mobile_alert_triggers
            UPDATE notification_sent = {1 if success else 0},
                   notification_error = '{escaped_error}'
            WHERE id = '{trigger_id}'
            """
        )


def format_notification(alert: MobileAlert, metrics: SubnetMetrics) -> tuple[str, str]:
    """Format notification title and body"""
    current_value = metrics.get_metric_value(alert.metric)
    metric_name = metrics.get_metric_display_name(alert.metric)
    unit = metrics.get_metric_unit(alert.metric)

    title = f"🔔 {metrics.subnet_name} Alert"
    if unit == "%":
        body = f"{metric_name} is {current_value:.2f}%"
    else:
        body = f"{metric_name} is {current_value:.6f} {unit}"

    return title, body


class MobileAlertMonitor:
    """Main alert monitoring service"""

    def __init__(self):
        pass

    async def process_alerts(self):
        """Main processing loop"""
        try:
            logger.info("🔄 Checking alerts...")

            # Fetch active alerts
            alerts = await get_active_mobile_alerts()
            if not alerts:
                logger.info("ℹ️ No active alerts found")
                return

            logger.info(f"📱 {len(alerts)} active alerts")

            # Fetch current metrics
            async with TaoApiClient() as api_client:
                subnet_metrics = await api_client.get_subnet_metrics()

            if not subnet_metrics:
                logger.error("❌ No metrics available")
                return

            # Create metric lookup dictionary
            metric_lookup = {metric.netuid: metric for metric in subnet_metrics}

            # Check each alert
            alerts_triggered = 0
            notifications_sent = 0
            notifications_failed = 0

            for alert in alerts:
                try:
                    if alert.netuid not in metric_lookup:
                        logger.warning(f"⚠️ No data for SN{alert.netuid}")
                        continue

                    subnet_metric = metric_lookup[alert.netuid]

                    # Check if alert should trigger
                    if not subnet_metric.should_trigger_alert(alert):
                        continue

                    alerts_triggered += 1
                    trigger_value = subnet_metric.get_metric_value(alert.metric)

                    # Log trigger FIRST (before sending notification) to prevent duplicates
                    # If logging fails, we skip sending notification to avoid duplicate spam
                    try:
                        trigger_id = await log_trigger(
                            alert, trigger_value, success=False, error=""
                        )
                    except Exception as log_error:
                        logger.error(
                            f"❌ Failed to log trigger for alert {alert.id}: {log_error}. "
                            "Skipping notification to prevent duplicates."
                        )
                        continue  # Skip this alert to prevent duplicate notifications

                    # Format notification
                    title, body = format_notification(alert, subnet_metric)

                    # Send notification
                    success, error = await send_expo_notification(
                        token=alert.expo_push_token,
                        title=title,
                        body=body,
                        data={
                            "screen": "SubnetDetail",
                            "netuid": alert.netuid,
                            "alert_id": alert.id,
                            "metric": alert.metric,
                            "trigger_value": trigger_value,
                        },
                    )

                    # Update trigger log with actual notification result
                    try:
                        await update_trigger_notification_status(
                            trigger_id, success, error
                        )
                    except Exception as update_error:
                        logger.error(
                            f"⚠️ Failed to update trigger log {trigger_id}: {update_error}. "
                            "Notification was sent but status not updated."
                        )
                        # Don't fail the whole operation - notification was sent

                    if success:
                        notifications_sent += 1
                        logger.info(f"✅ Sent alert {alert.id} (SN{alert.netuid})")
                    else:
                        notifications_failed += 1
                        logger.error(f"❌ Failed alert {alert.id}: {error}")

                except Exception as e:
                    logger.error(f"❌ Error alert {alert.id}: {e}")
                    continue  # Continue with next alert instead of crashing

            logger.info(
                f"✅ {alerts_triggered} triggered, {notifications_sent} sent, {notifications_failed} failed"
            )

        except Exception:
            raise


async def main():
    """Main entry point"""
    try:
        logger.info("🚀 Mobile Alert Monitor starting")

        monitor = MobileAlertMonitor()
        await monitor.process_alerts()

        logger.info("✅ Mobile Alert Monitor complete")

    except Exception as e:
        logger.error(f"💥 Fatal: {e}")
        sys.exit(1)


if __name__ == "__main__":
    uvloop.run(main())
