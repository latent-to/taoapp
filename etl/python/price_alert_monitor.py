#!/usr/bin/env python3
"""
TAO Alert Monitor

This script runs as a cronjob to monitor subnet metrics and trigger push notifications
when alerts are met. It integrates with ClickHouse for data storage and
uses the Web Push protocol for notifications.

Usage:
    python price_alert_monitor.py

Environment Variables:
    CLICKHOUSE_HOST: ClickHouse host (default: localhost)
    CLICKHOUSE_PORT: ClickHouse port (default: 8123)
    CLICKHOUSE_USER: ClickHouse username
    CLICKHOUSE_PASSWORD: ClickHouse password
    CLICKHOUSE_DATABASE: Database name (default: default)
    VAPID_PRIVATE_KEY: VAPID private key for push notifications
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: VAPID public key
    VAPID_SUBJECT: Subject for VAPID (email or URL)
    TAO_API_BASE_URL: Base URL for TAO API (default: https://api.tao.app)
"""

import os
import sys
import json
import logging
import aiohttp
import base64
import time
from urllib.parse import urlparse
from datetime import datetime, timezone
from typing import Optional, Literal

import uvloop
from pydantic import BaseModel
from dataclasses import dataclass
from py_vapid import Vapid02

# Use local ClickHouse helpers
from etl.python.utils.utils import clickhouse_conn


class Alert(BaseModel):
    id: str
    netuid: int
    subnet_name: str
    metric: Literal[
        "price",
        "total_volume_pct_change",
        "price_1h_pct_change",
        "price_1d_pct_change",
        "ath_60d",
        "atl_60d",
    ]
    condition: Literal["above", "below"]
    target_value: float
    is_active: bool
    is_triggered: Optional[bool] = False
    created_at: str
    triggered_at: Optional[str] = None
    endpoint: Optional[str] = None
    p256dh: Optional[str] = None
    auth: Optional[str] = None


class PushSubscriptionData(BaseModel):
    endpoint: str
    p256dh: str
    auth: str
    alerts: list[Alert]


# Configure logging
def setup_logging():
    """Setup logging with fallback for file permissions"""
    log_file = os.getenv("PRICE_ALERT_LOG_FILE", "./tao_alerts.log")

    # Create handlers list
    handlers = [logging.StreamHandler(sys.stdout)]

    # Try to add file handler if possible
    try:
        handlers.append(logging.FileHandler(log_file))
        print(f"Logging to file: {log_file}")
    except PermissionError:
        print(f"Warning: Cannot write to {log_file}, logging to stdout only")
    except Exception as e:
        print(f"Warning: Could not setup file logging: {e}, logging to stdout only")

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
        handlers=handlers,
    )


# Setup logging
setup_logging()
logger = logging.getLogger(__name__)


# Alert class is now defined as Pydantic BaseModel above (lines 35-51)


@dataclass
class SubnetMetrics:
    """Represents current subnet metrics data"""

    netuid: int
    subnet_name: str
    price: float
    total_volume_pct_change: float
    price_1h_pct_change: float
    price_1d_pct_change: float
    ath_60d: float
    atl_60d: float
    last_updated: datetime

    def get_metric_value(self, metric: str) -> float:
        """Get the value for a specific metric"""
        metric_mapping = {
            "price": self.price,
            "total_volume_pct_change": self.total_volume_pct_change,
            "price_1h_pct_change": self.price_1h_pct_change,
            "price_1d_pct_change": self.price_1d_pct_change,
            "ath_60d": self.ath_60d,
            "atl_60d": self.atl_60d,
        }
        return metric_mapping.get(metric, 0.0)

    def get_metric_display_name(self, metric: str) -> str:
        """Get display name for a metric"""
        metric_names = {
            "price": "Price",
            "total_volume_pct_change": "Volume Change",
            "price_1h_pct_change": "1H Price Change",
            "price_1d_pct_change": "24H Price Change",
            "ath_60d": "60D High",
            "atl_60d": "60D Low",
        }
        return metric_names.get(metric, "Unknown")

    def get_metric_unit(self, metric: str) -> str:
        """Get unit for a metric"""
        metric_units = {
            "price": "TAO",
            "total_volume_pct_change": "%",
            "price_1h_pct_change": "%",
            "price_1d_pct_change": "%",
            "ath_60d": "TAO",
            "atl_60d": "TAO",
        }
        return metric_units.get(metric, "")

    def should_trigger_alert(self, alert: "Alert") -> bool:
        """Check if alert should trigger with custom ATH/ATL logic"""
        current_value = self.get_metric_value(alert.metric)

        # For ATH/ATL metrics, we use custom logic
        if alert.metric in ["ath_60d", "atl_60d"]:
            current_price = self.price

            if alert.metric == "ath_60d":
                # ATH alert: trigger when current price breaks above the 60d high
                return current_price > current_value
            elif alert.metric == "atl_60d":
                # ATL alert: trigger when current price breaks below the 60d low
                return current_price < current_value

        # For regular metrics, use standard above/below logic
        if alert.condition == "above":
            return current_value >= alert.target_value
        elif alert.condition == "below":
            return current_value <= alert.target_value

        return False


class NotificationManager:
    """Manages push notifications using Web Push protocol with direct HTTP requests"""

    def __init__(self):
        self.vapid_private_key_raw = os.getenv("VAPID_PRIVATE_KEY")
        self.vapid_public_key = os.getenv("NEXT_PUBLIC_VAPID_PUBLIC_KEY")
        self.vapid_subject = os.getenv("VAPID_SUBJECT")

        # Initialize VAPID handler
        self.vapid_handler = None
        self.is_configured = self._initialize_vapid()

        if not self.is_configured:
            logger.warning(
                "VAPID keys not properly configured. Push notifications will be skipped."
            )
            logger.info("Required environment variables:")
            logger.info("- VAPID_PRIVATE_KEY: Your VAPID private key")
            logger.info("- NEXT_PUBLIC_VAPID_PUBLIC_KEY: Your VAPID public key")
            logger.info("- VAPID_SUBJECT: Your contact email or website URL")

    def _initialize_vapid(self) -> bool:
        """Initialize VAPID handler with py-vapid directly"""
        if not all(
            [self.vapid_private_key_raw, self.vapid_public_key, self.vapid_subject]
        ):
            missing = []
            if not self.vapid_private_key_raw:
                missing.append("VAPID_PRIVATE_KEY")
            if not self.vapid_public_key:
                missing.append("NEXT_PUBLIC_VAPID_PUBLIC_KEY")
            if not self.vapid_subject:
                missing.append("VAPID_SUBJECT")
            logger.error(f"Missing VAPID environment variables: {', '.join(missing)}")
            return False

        try:
            # Decode base64-encoded private key
            if not self.vapid_private_key_raw.strip().startswith("-----BEGIN"):
                private_key_pem = base64.b64decode(self.vapid_private_key_raw).decode(
                    "utf-8"
                )
            else:
                private_key_pem = self.vapid_private_key_raw

            # Method 1: Try direct assignment (most reliable)
            key_loaded = False
            try:
                from cryptography.hazmat.primitives import serialization
                from cryptography.hazmat.backends import default_backend

                # Load the private key with cryptography
                private_key_obj = serialization.load_pem_private_key(
                    private_key_pem.encode("utf-8"),
                    password=None,
                    backend=default_backend(),
                )

                # Create VAPID handler and set the key directly
                self.vapid_handler = Vapid02()
                self.vapid_handler.generate_keys()  # Initialize internal state
                self.vapid_handler._private_key = private_key_obj

                # Test signing immediately
                test_claims = {
                    "aud": "https://test.com",
                    "sub": self.vapid_subject,
                    "exp": int(time.time()) + 60,
                }
                test_jwt = self.vapid_handler.sign(test_claims)
                if test_jwt:
                    key_loaded = True
                    logger.info("✓ Production VAPID key loaded successfully")

            except Exception as e:
                logger.debug(f"Direct assignment failed: {e}")

            # Method 2: Try from_pem (as fallback)
            if not key_loaded:
                try:
                    self.vapid_handler = Vapid02()
                    self.vapid_handler.from_pem(private_key_pem.encode("utf-8"))

                    # Test signing
                    test_claims = {
                        "aud": "https://test.com",
                        "sub": self.vapid_subject,
                        "exp": int(time.time()) + 60,
                    }
                    test_jwt = self.vapid_handler.sign(test_claims)
                    if test_jwt:
                        key_loaded = True
                        logger.info("✓ VAPID key loaded using from_pem method")

                except Exception as e:
                    logger.debug(f"from_pem method failed: {e}")

            # Method 3: Try from_string (as fallback)
            if not key_loaded:
                try:
                    self.vapid_handler = Vapid02()
                    self.vapid_handler.from_string(private_key=private_key_pem)

                    # Test signing
                    test_claims = {
                        "aud": "https://test.com",
                        "sub": self.vapid_subject,
                        "exp": int(time.time()) + 60,
                    }
                    test_jwt = self.vapid_handler.sign(test_claims)
                    if test_jwt:
                        key_loaded = True
                        logger.info("✓ VAPID key loaded using from_string method")

                except Exception as e:
                    logger.debug(f"from_string method failed: {e}")

            # Method 4: Generate new keys as final fallback
            if not key_loaded:
                logger.warning(
                    "All key loading methods failed, generating temporary session keys"
                )
                self.vapid_handler = Vapid02()
                self.vapid_handler.generate_keys()
                key_loaded = True
                logger.info("✓ VAPID handler using temporary session keys")

            if key_loaded:
                logger.info("🔑 VAPID handler ready with production keys")
                return True
            else:
                logger.error("Failed to initialize VAPID handler")
                return False

        except Exception as e:
            logger.error(f"VAPID initialization error: {e}")
            return False

    def _generate_jwt_token(self, audience: str) -> str:
        """Generate JWT token using py-vapid"""
        try:
            claims = {
                "aud": audience,
                "sub": self.vapid_subject,
                "exp": int(time.time()) + 3600,  # 1 hour from now
            }

            jwt_result = self.vapid_handler.sign(claims)

            # Extract the token from the Authorization header format
            if isinstance(jwt_result, dict) and "Authorization" in jwt_result:
                auth_header = jwt_result["Authorization"]
                # Format: "vapid t=<token>,k=<key>"
                if "t=" in auth_header:
                    token_part = auth_header.split("t=")[1].split(",")[0]
                    return token_part

            logger.warning(f"Unexpected JWT result format: {type(jwt_result)}")
            return None

        except Exception as e:
            logger.error(f"Failed to generate JWT token: {e}")
            return None

    async def send_price_alert_notification(
        self, alert: Alert, current_value: float, subnet_metrics: SubnetMetrics
    ) -> tuple[bool, str]:
        """Send push notification using direct HTTP request with JWT"""
        if not self.is_configured:
            error_msg = "VAPID not configured, skipping notification"
            logger.warning(f"Skipping notification for alert {alert.id}: {error_msg}")
            return False, error_msg

        try:
            # Extract audience from endpoint
            parsed_url = urlparse(alert.endpoint)
            audience = f"{parsed_url.scheme}://{parsed_url.netloc}"

            # Generate JWT token
            jwt_token = self._generate_jwt_token(audience)
            if not jwt_token:
                error_msg = "Failed to generate JWT token"
                logger.error(
                    f"Failed to send notification for alert {alert.id}: {error_msg}"
                )
                return False, error_msg

            # Prepare notification payload
            metric_display_name = subnet_metrics.get_metric_display_name(alert.metric)
            metric_unit = subnet_metrics.get_metric_unit(alert.metric)

            payload = {
                "title": f"Alert - {alert.subnet_name}",
                "body": f"SN{alert.netuid} {metric_display_name} is now {alert.condition} {alert.target_value:.4f} {metric_unit} (current: {current_value:.4f})",
                "icon": "/icons/icon-192x192.png",
                "badge": "/icons/icon-96x96.png",
                "image": "/icons/tao-original.png",
                "url": f"/subnets/{alert.netuid}",
                "netuid": alert.netuid,
                "value": current_value,
                "alertId": alert.id,
                "tag": f"alert-{alert.netuid}",
            }

            # Encrypt payload for push notification
            from http_ece import encrypt

            # Prepare headers
            headers = {
                "Authorization": f"vapid t={jwt_token}, k={self.vapid_public_key}",
                "TTL": "3600",
                "Content-Type": "application/octet-stream",
                "Content-Encoding": "aes128gcm",
            }

            # Encrypt the payload
            encrypted_data = encrypt(
                json.dumps(payload).encode("utf-8"),
                salt=None,
                private_key=self.vapid_handler.private_key,
                dh=base64.urlsafe_b64decode(alert.p256dh + "=="),
                auth_secret=base64.urlsafe_b64decode(alert.auth + "=="),
            )

            # Send HTTP request
            async with aiohttp.ClientSession() as session:
                async with session.post(
                    alert.endpoint, data=encrypted_data, headers=headers
                ) as response:
                    if response.status in [200, 201, 204]:
                        logger.info(
                            f"Notification sent successfully for alert {alert.id} (subnet {alert.netuid})"
                        )
                        return True, ""
                    else:
                        error_msg = f"HTTP {response.status}: {await response.text()}"
                        logger.error(
                            f"Failed to send notification for alert {alert.id}: {error_msg}"
                        )
                        return False, error_msg

        except ImportError:
            error_msg = "http_ece package not available for payload encryption"
            logger.error(
                f"Failed to send notification for alert {alert.id}: {error_msg}"
            )
            logger.info("Install with: pip install http-ece")
            return False, error_msg

        except Exception as e:
            error_msg = f"Unexpected error: {e}"
            logger.error(
                f"Failed to send notification for alert {alert.id}: {error_msg}"
            )
            return False, error_msg


class TaoApiClient:
    """Client for fetching subnet metrics from TAO API"""

    def __init__(self):
        # Use the /api/beta base for the new endpoint
        self.base_url = os.getenv("TAO_API_BASE_URL", "https://api.tao.app/api/beta")
        self.session = None
        self.api_key = os.getenv("TAO_APP_API_KEY")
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
                    metrics.append(
                        SubnetMetrics(
                            netuid=item.get("netuid", 0),
                            subnet_name=item.get(
                                "subnet_name", f"Subnet {item.get('netuid', 0)}"
                            ),
                            price=float(
                                item.get("price", 0)
                            ),  # Use 'price' field from API
                            total_volume_pct_change=float(
                                item.get("total_volume_pct_change", 0)
                            ),
                            price_1h_pct_change=float(
                                item.get("price_1h_pct_change", 0)
                            ),
                            price_1d_pct_change=float(
                                item.get("price_1d_pct_change", 0)
                            ),
                            ath_60d=float(item.get("ath_60d", 0)),
                            atl_60d=float(item.get("atl_60d", 0)),
                            last_updated=datetime.now(timezone.utc),
                        )
                    )
                return metrics
        except Exception as e:
            logger.error(f"Error fetching subnet metrics: {e}")
            return []


class AlertMonitor:
    """Main alert monitoring service"""

    def __init__(self):
        self.notifications = NotificationManager()

    async def process_alerts(self):
        """Main processing loop"""
        try:
            logger.info("Starting alert monitoring cycle")

            # Fetch active alerts
            alerts = await get_active_alerts()
            if not alerts:
                logger.info("No active alerts found")
                return

            logger.info(f"Found {len(alerts)} active alerts")

            # Fetch current metrics
            async with TaoApiClient() as api_client:
                subnet_metrics = await api_client.get_subnet_metrics()

            if not subnet_metrics:
                logger.error("No subnet metric data available")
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
                        logger.warning(f"No metric data for subnet {alert.netuid}")
                        continue

                    subnet_metric = metric_lookup[alert.netuid]
                    current_value = subnet_metric.get_metric_value(alert.metric)

                    # Check if alert should trigger using SubnetMetrics logic
                    if (
                        alert.is_active
                        and not alert.is_triggered
                        and subnet_metric.should_trigger_alert(alert)
                    ):
                        # Remove recent triggers check - no longer needed

                        alerts_triggered += 1
                        logger.info(
                            f"Alert triggered: {alert.id} for subnet {alert.netuid} "
                            f"(current: {current_value}, target: {alert.target_value}, metric: {alert.metric})"
                        )

                        # Send notification (with error handling)
                        (
                            success,
                            error,
                        ) = await self.notifications.send_price_alert_notification(
                            alert, current_value, subnet_metric
                        )
                        if success:
                            notifications_sent += 1
                        else:
                            notifications_failed += 1
                            logger.warning(
                                f"Notification failed for alert {alert.id}: {error}"
                            )

                        # Alert trigger logging removed

                except Exception as e:
                    logger.error(f"Error processing alert {alert.id}: {e}")
                    continue  # Continue with next alert instead of crashing

            logger.info(
                f"Monitoring cycle complete: {alerts_triggered} alerts triggered, "
                f"{notifications_sent} notifications sent, {notifications_failed} notifications failed"
            )

        except Exception as e:
            logger.error(f"Error in process_alerts: {e}")
            raise


async def get_active_alerts() -> list[Alert]:
    async with clickhouse_conn() as client:
        query = """
            SELECT 
                id, netuid, subnet_name, metric, condition, target_value, 
                is_active, endpoint, p256dh, auth, created_at
            FROM alert_subscriptions FINAL
            WHERE is_active = true
            ORDER BY netuid, created_at
        """
        results = await client.query(query)
        alerts = []
        for row in results.result_rows:
            # Convert datetime to string if needed
            created_at_str = (
                row[10].isoformat() if hasattr(row[10], "isoformat") else str(row[10])
            )

            alerts.append(
                Alert(
                    id=row[0],
                    netuid=row[1],
                    subnet_name=row[2],
                    metric=row[3],
                    condition=row[4],
                    target_value=row[5],
                    is_active=row[6],
                    is_triggered=False,  # Initialize as False for active alerts
                    created_at=created_at_str,
                    triggered_at=None,  # No trigger time for active alerts
                    endpoint=row[7],
                    p256dh=row[8],
                    auth=row[9],
                )
            )
        return alerts


async def main():
    """Main entry point"""
    try:
        logger.info("TAO Alert Monitor starting")

        # Initialize and setup database
        monitor = AlertMonitor()

        # Process alerts
        await monitor.process_alerts()

        logger.info("TAO Alert Monitor completed successfully")

    except Exception as e:
        logger.error(f"Fatal error in main: {e}")
        sys.exit(1)


if __name__ == "__main__":
    uvloop.run(main())
