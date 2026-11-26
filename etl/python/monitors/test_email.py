#!/usr/bin/env python3
"""
Test script for sending email alerts using environment variables.
Used to verify that the email configuration works before setting up the monitoring script.
"""

import os
import smtplib
import sys
from email.message import EmailMessage
import logging

# Set up logging
formatter = logging.Formatter(
    "%(asctime)s [%(filename)s:%(lineno)d] %(levelname)s - %(message)s"
)
console_handler = logging.StreamHandler()
console_handler.setFormatter(formatter)
logger = logging.getLogger("email_test")
logger.setLevel(logging.INFO)
logger.addHandler(console_handler)


def send_test_email():
    """Send a test email using environment variables"""
    # Read environment variables
    smtp_server = os.environ.get("SMTP_SERVER", "smtp.gmail.com")
    smtp_port = int(os.environ.get("SMTP_PORT", "465"))
    smtp_user = os.environ.get("SMTP_USER")
    smtp_password = os.environ.get("SMTP_PASSWORD")
    from_email = os.environ.get("ALERT_EMAIL_FROM")
    to_email = os.environ.get("ALERT_EMAIL_TO")
    subject = os.environ.get("EMAIL_SUBJECT", "Test Email from ClickHouse Monitor")
    debug = os.environ.get("SMTP_DEBUG", "0") == "1"

    # Validate required environment variables
    if not all([smtp_user, smtp_password, from_email, to_email]):
        logger.error(
            "Missing required environment variables: SMTP_USER, SMTP_PASSWORD, ALERT_EMAIL_FROM, ALERT_EMAIL_TO"
        )
        return False

    logger.info(f"Sending test email from {from_email} to {to_email}")
    logger.info(f"Using SMTP server: {smtp_server}:{smtp_port}")
    logger.info(f"Debug: {debug}")

    # Create the email message
    msg = EmailMessage()
    msg.set_content(f"""This is a test email from the ClickHouse monitoring system.

SMTP Configuration:
- Server: {smtp_server}
- Port: {smtp_port}
- User: {smtp_user}

If you received this email, your SMTP configuration is working correctly.
""")
    msg["Subject"] = subject
    msg["From"] = from_email
    msg["To"] = to_email

    try:
        # Create SSL connection
        logger.info("Creating SSL connection")
        server = smtplib.SMTP_SSL(smtp_server, smtp_port)

        # Enable debug output if requested
        if debug:
            server.set_debuglevel(1)

        # Login
        logger.info(f"Attempting login for user {smtp_user}")
        server.login(smtp_user, smtp_password)
        logger.info("Login successful")

        # Send the message
        logger.info("Sending message")
        server.send_message(msg)
        logger.info("Message sent successfully")

        # Close the connection
        server.quit()
        return True

    except Exception as e:
        logger.error(f"Failed to send email: {str(e)}")
        return False


def main():
    logger.info("Email Test Starting")
    success = send_test_email()

    if success:
        logger.info("Email test SUCCESSFUL! 🎉")
        return 0
    else:
        logger.error("Email test FAILED! 😢")
        return 1


if __name__ == "__main__":
    sys.exit(main())
