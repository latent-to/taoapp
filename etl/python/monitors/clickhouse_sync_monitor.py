#!/usr/bin/env python3
import asyncio
import smtplib
import os
from email.message import EmailMessage
import abc
from async_substrate_interface.async_substrate import AsyncSubstrateInterface

from etl.python.constants import ARCHIVE_ENDPOINT
from etl.python.utils.utils import clickhouse_conn, logger
import pandas as pd


class TableTest(abc.ABC):
    """Base class for individual table tests"""

    def __init__(self, name, conn=None, current_block=None):
        self.name = name
        self.conn = conn
        self.current_block = current_block

    def set_context(self, conn, current_block):
        """Set connection and current block for this test"""
        self.conn = conn
        self.current_block = current_block

    @abc.abstractmethod
    async def run(self, table_name):
        """Run the test and return (is_passing, details)"""
        pass

    def get_failure_message(self, table_name, details):
        """Get a detailed message for when the test fails"""
        return f"Test '{self.name}' failed for table {table_name}.\nDetails: {details}"

    async def query_to_dataframe(self, query):
        """Execute a query and return results as a DataFrame"""
        # Ensure we have a valid connection, not the context manager itself
        if not hasattr(self.conn, "query"):
            raise ValueError(
                "Invalid connection object. Make sure the connection is properly initialized."
            )

        result = await self.conn.query(query)
        if not result.result_rows:
            return pd.DataFrame()
        return pd.DataFrame(result.result_rows, columns=result.column_names)


class BlockSyncTest(TableTest):
    """Test if table's latest block is within acceptable range of current block"""

    def __init__(self, max_block_difference=25, conn=None, current_block=None):
        super().__init__("Block Synchronization", conn, current_block)
        self.max_block_difference = max_block_difference

    async def run(self, table_name):
        query = f"SELECT MAX(block_number) as latest_block FROM {table_name}"
        result = await self.query_to_dataframe(query)

        if result.empty or result["latest_block"].iloc[0] is None:
            return False, "No blocks found in table"

        latest_block = result["latest_block"].iloc[0]
        block_diff = self.current_block - latest_block
        is_synced = block_diff <= self.max_block_difference

        details = {
            "latest_block": latest_block,
            "current_block": self.current_block,
            "block_difference": block_diff,
            "max_allowed_difference": self.max_block_difference,
        }

        return is_synced, details

    def get_failure_message(self, table_name, details):
        return (
            f"Block sync test failed for table {table_name}:\n"
            f"Subtensor current block: {details['current_block']}\n"
            f"Table latest block: {details['latest_block']}\n"
            f"Block difference: {details['block_difference']}\n"
            f"Maximum allowed difference: {details['max_allowed_difference']}"
        )


class RowCountTest(TableTest):
    """Test if table has sufficient rows for a specific block"""

    def __init__(
        self, min_row_count=100, block_selector="latest", conn=None, current_block=None
    ):
        super().__init__("Row Count", conn, current_block)
        self.min_row_count = min_row_count
        self.block_selector = block_selector  # "latest" or specific block

    async def run(self, table_name):
        # First get the block to check
        if self.block_selector == "latest":
            query = f"SELECT MAX(block_number) as block FROM {table_name}"
            result = await self.query_to_dataframe(query)
            if result.empty or result["block"].iloc[0] is None:
                return False, "No blocks found in table"
            block = result["block"].iloc[0]
        else:
            block = self.block_selector

        # Then check row count for that block
        query = f"SELECT COUNT(*) as row_count FROM {table_name} WHERE block_number = {block}"
        result = await self.query_to_dataframe(query)

        if result.empty:
            return False, f"No data found for block {block}"

        row_count = result["row_count"].iloc[0]
        is_sufficient = row_count >= self.min_row_count

        details = {
            "block": block,
            "row_count": row_count,
            "min_required": self.min_row_count,
        }

        return is_sufficient, details

    def get_failure_message(self, table_name, details):
        return (
            f"Row count test failed for table {table_name}:\n"
            f"Block: {details['block']}\n"
            f"Row count: {details['row_count']}\n"
            f"Minimum required: {details['min_required']}"
        )


class TableMonitor:
    """Monitor for a ClickHouse table with multiple tests"""

    def __init__(self, table_name, tests=None):
        self.table_name = table_name
        self.tests = tests or []
        self.conn = None

    def add_test(self, test):
        """Add a test to this monitor"""
        self.tests.append(test)

    async def check(self, current_block):
        """Run all tests on this table"""
        logger.info(f"Checking table {self.table_name}")
        all_passing = True

        # Use the clickhouse_conn as an async context manager
        async with clickhouse_conn() as conn:
            # Store the actual connection object, not the context manager
            self.conn = conn

            for test in self.tests:
                try:
                    # Set connection and current block for the test
                    test.set_context(self.conn, current_block)

                    # Run the test
                    is_passing, details = await test.run(self.table_name)

                    if not is_passing:
                        all_passing = False
                        message = test.get_failure_message(self.table_name, details)
                        logger.error(message)
                        self._send_alert(test.name, message)
                    else:
                        logger.info(
                            f"Table {self.table_name} passed test '{test.name}'"
                        )
                except Exception as e:
                    all_passing = False
                    error_msg = f"Error running test '{test.name}' on {self.table_name}: {str(e)}"
                    logger.error(error_msg)
                    self._send_alert(test.name, error_msg)

        return all_passing

    def _send_alert(self, test_name, message_body):
        """Send an alert email for a failed test"""
        send_alert_email(
            subject=f"ALERT: {self.table_name} - {test_name} Test Failed",
            message_body=message_body,
        )


def send_alert_email(subject, message_body):
    """Send an alert email when a test fails"""
    # If SMTP_SERVER not set, skip sending email but still log
    if not os.environ.get("SMTP_SERVER"):
        logger.warning(f"SMTP_SERVER not set, not sending email: {subject}")
        return

    # Check for required environment variables
    smtp_server = os.environ.get("SMTP_SERVER", "smtp.gmail.com")
    smtp_port = int(os.environ.get("SMTP_PORT", "465"))
    smtp_user = os.environ.get("SMTP_USER")
    smtp_password = os.environ.get("SMTP_PASSWORD")
    from_email = os.environ.get("ALERT_EMAIL_FROM")
    to_email = os.environ.get("ALERT_EMAIL_TO")

    # Validate required environment variables
    if not all([smtp_user, smtp_password, from_email, to_email]):
        logger.error(
            "Missing required environment variables: SMTP_USER, SMTP_PASSWORD, ALERT_EMAIL_FROM, ALERT_EMAIL_TO"
        )
        logger.error(f"Cannot send alert: {subject}")
        return

    logger.info(f"Sending alert email from {from_email} to {to_email}")

    msg = EmailMessage()
    msg.set_content(message_body)
    msg["Subject"] = subject
    msg["From"] = from_email
    msg["To"] = to_email

    try:
        # Create SSL connection
        logger.info(f"Connecting to SMTP server {smtp_server}:{smtp_port}")
        server = smtplib.SMTP_SSL(smtp_server, smtp_port)

        # Login
        logger.info(f"Attempting login for user {smtp_user}")
        server.login(smtp_user, smtp_password)

        # Send the message
        server.send_message(msg)
        server.quit()
        logger.info(f"Alert email sent to {to_email}: {subject}")
    except Exception as e:
        logger.error(f"Failed to send alert email: {str(e)}")


async def run_monitors():
    """Run all monitors against the current blockchain state"""
    try:
        # Connect to bittensor network and get current block
        async with AsyncSubstrateInterface(
            ARCHIVE_ENDPOINT, chain_name="Bittensor"
        ) as substrate:
            current_block = await substrate.get_block_number(None)
            logger.info(f"Current block from chain: {current_block}")

            # Create monitors with appropriate tests
            monitors = []

            dynamic_info_monitor = TableMonitor("default.dynamic_info_all_subnets")
            dynamic_info_monitor.add_test(BlockSyncTest(max_block_difference=25))
            dynamic_info_monitor.add_test(RowCountTest(min_row_count=100))
            monitors.append(dynamic_info_monitor)

            balance_monitor = TableMonitor("default.balance")
            balance_monitor.add_test(BlockSyncTest(max_block_difference=361))
            balance_monitor.add_test(RowCountTest(min_row_count=10000))
            monitors.append(balance_monitor)

            metagraph_monitor = TableMonitor("raw.metagraphs")
            metagraph_monitor.add_test(BlockSyncTest(max_block_difference=361))
            monitors.append(metagraph_monitor)

            # Other tables with just block sync test
            for table in [
                "default.staking_events_all_subnets",
                "default.block_info",
                "serving.analytics_macro",
            ]:
                monitor = TableMonitor(table)
                monitor.add_test(BlockSyncTest(max_block_difference=25))
                monitors.append(monitor)

            # # Other tables with just block sync test
            # for table in [
            #     "serving.alpha_apy",
            #     "serving.analytics_metagraphs"
            # ]:
            #     monitor = TableMonitor(table)
            #     monitor.add_test(BlockSyncTest(max_block_difference=361))
            #     monitors.append(monitor)

            # Run all monitors
            for monitor in monitors:
                await monitor.check(current_block)

    except Exception as e:
        error_msg = f"Error running monitors: {str(e)}"
        logger.error(error_msg)
        send_alert_email("ALERT: Monitor Script Error", error_msg)


async def main():
    await run_monitors()


if __name__ == "__main__":
    asyncio.run(main())
