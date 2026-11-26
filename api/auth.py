import os
import re
import secrets
from datetime import datetime, timezone, timedelta
from typing import Optional

import jwt
from fastapi import Header, HTTPException

# Reuse the same SS58-like wallet format to validate addresses
WALLET_ADDRESS_PATTERN = re.compile(r"^5[1-9A-HJ-NP-Za-km-z]{47}$")

JWT_SECRET = os.getenv("JWT_SECRET", "").strip()
NONCE_SECRET = os.getenv("NONCE_SECRET", "").strip() or JWT_SECRET
JWT_ALGORITHMS = ["HS256"]

# Token expiration settings
AUTH_TOKEN_EXPIRY_DAYS = 7
NONCE_TOKEN_EXPIRY_MINUTES = 5


def validate_auth_config() -> None:
    """
    Validate auth configuration at startup.
    Call this during application initialization to fail fast if secrets are missing.
    Raises ValueError if required secrets are not configured.
    """
    errors = []

    if not JWT_SECRET:
        errors.append("JWT_SECRET environment variable is not set")

    if not NONCE_SECRET:
        errors.append(
            "NONCE_SECRET environment variable is not set (and JWT_SECRET fallback unavailable)"
        )

    # The nonce and access secrets must differ. If they share a value, a nonce
    # token (which any unauthenticated caller can mint for any address via
    # /auth/nonce) verifies as an access token and bypasses signature checks.
    if JWT_SECRET and NONCE_SECRET and JWT_SECRET == NONCE_SECRET:
        errors.append(
            "JWT_SECRET and NONCE_SECRET must be different values "
            "(set NONCE_SECRET explicitly; do not rely on the JWT_SECRET fallback)"
        )

    if errors:
        raise ValueError(f"Auth configuration error: {'; '.join(errors)}")


def _extract_bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    if not authorization.startswith("Bearer "):
        return None
    return authorization.split(" ", 1)[1].strip() or None


def _decode_jwt(token: str) -> dict:
    if not JWT_SECRET:
        raise HTTPException(status_code=500, detail="Internal server error")
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=JWT_ALGORITHMS)
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid token")

    # Only access tokens are valid here. Reject nonce tokens even when they
    # carry a valid signature (e.g. if the nonce and access secrets ever match),
    # so a nonce token can never be replayed as an access token. Access tokens
    # issued before token_type existed have neither marker and still pass.
    if (
        payload.get("token_type") == "nonce"
        or payload.get("purpose") == "authentication"
    ):
        raise HTTPException(status_code=401, detail="Invalid token")

    return payload


def validate_wallet_address(address: str) -> bool:
    """Validate SS58 wallet address format."""
    return bool(WALLET_ADDRESS_PATTERN.match(address))


def generate_nonce() -> str:
    """
    Generate cryptographically secure nonce (16 bytes, 32 hex characters): 128 bits, kept
    short so the sign-in message fits what a hardware wallet signs in full.
    """
    return secrets.token_hex(16)


def create_nonce_token(
    nonce: str,
    address: str,
    domain: str,
    message_sha256: str,
    issued_at: datetime,
    expires_at: datetime,
) -> str:
    """
    Short-lived JWT for one sign-in: its nonce, the address, the site it is for, and the
    hash of the message the wallet is to sign. It expires with the message.
    """
    if not NONCE_SECRET:
        raise HTTPException(status_code=500, detail="Internal server error")

    payload = {
        "nonce": nonce,
        "address": address,
        "domain": domain,
        "message_sha256": message_sha256,
        "purpose": "authentication",
        "token_type": "nonce",
        "iat": issued_at,
        "exp": expires_at,
    }
    return jwt.encode(payload, NONCE_SECRET, algorithm="HS256")


def verify_nonce_token(token: str) -> Optional[dict]:
    """Verify nonce token and return payload if valid."""
    if not NONCE_SECRET:
        return None
    try:
        payload = jwt.decode(token, NONCE_SECRET, algorithms=JWT_ALGORITHMS)
        if payload.get("purpose") != "authentication":
            return None
        return payload
    except jwt.ExpiredSignatureError:
        return None
    except jwt.InvalidTokenError:
        return None


def create_auth_token(address: str) -> str:
    """Create authentication JWT with wallet address."""
    if not JWT_SECRET:
        raise HTTPException(status_code=500, detail="Internal server error")

    now = datetime.now(timezone.utc)
    payload = {
        "address": address,
        "token_type": "access",
        "issued_at": now.isoformat(),
        "iat": now,
        "exp": now + timedelta(days=AUTH_TOKEN_EXPIRY_DAYS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm="HS256")


def get_token_expiry(token: str) -> Optional[str]:
    """Extract expiry date from JWT token."""
    try:
        payload = jwt.decode(token, options={"verify_signature": False})
        exp = payload.get("exp")
        if exp:
            return datetime.fromtimestamp(exp, tz=timezone.utc).isoformat()
        return None
    except (jwt.InvalidTokenError, TypeError, OSError, OverflowError, ValueError):
        # jwt.InvalidTokenError: malformed token
        # TypeError: exp is not a number
        # OSError/OverflowError: timestamp out of range
        # ValueError: invalid timestamp value
        return None


def get_token_issued_at(token: str) -> Optional[str]:
    """Extract issued_at date from JWT token."""
    try:
        payload = jwt.decode(token, options={"verify_signature": False})
        # First try our custom issued_at field (ISO string)
        issued_at = payload.get("issued_at")
        if issued_at:
            return issued_at
        # Fall back to standard iat claim (unix timestamp)
        iat = payload.get("iat")
        if iat:
            return datetime.fromtimestamp(iat, tz=timezone.utc).isoformat()
        return None
    except (jwt.InvalidTokenError, TypeError, OSError, OverflowError, ValueError):
        return None


def get_authenticated_address(
    authorization: Optional[str] = Header(default=None, alias="Authorization"),
) -> str:
    """
    FastAPI dependency that returns the authenticated wallet address from a JWT.
    Requires an Authorization header with a Bearer token. Cookies are intentionally
    ignored to reduce CSRF risk.
    """
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing authentication token")

    payload = _decode_jwt(token)
    address = payload.get("address")

    if not isinstance(address, str) or not WALLET_ADDRESS_PATTERN.match(address):
        raise HTTPException(status_code=401, detail="Invalid token payload")

    return address


def get_optional_authenticated_address(
    authorization: Optional[str] = Header(default=None, alias="Authorization"),
) -> Optional[str]:
    """
    FastAPI dependency that returns the authenticated wallet address if present,
    or None if no valid token is provided.
    """
    token = _extract_bearer_token(authorization)
    if not token:
        return None

    try:
        payload = _decode_jwt(token)
        address = payload.get("address")
        if isinstance(address, str) and WALLET_ADDRESS_PATTERN.match(address):
            return address
    except HTTPException:
        pass

    return None
