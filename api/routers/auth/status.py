from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from api.auth import (
    get_optional_authenticated_address,
    get_token_expiry,
    get_token_issued_at,
    _extract_bearer_token,
)
from fastapi import Header

router = APIRouter()


class AuthStatusResponse(BaseModel):
    authenticated: bool
    address: Optional[str] = None
    issued_at: Optional[str] = None
    expires_at: Optional[str] = None


@router.get("/status", response_model=AuthStatusResponse)
async def get_auth_status(
    auth_address: Optional[str] = Depends(get_optional_authenticated_address),
    authorization: Optional[str] = Header(default=None, alias="Authorization"),
):
    """
    Check authentication status.

    Returns authenticated=true with address details if a valid JWT is provided,
    otherwise returns authenticated=false.
    """
    if not auth_address:
        return AuthStatusResponse(authenticated=False)

    # Extract token to get timing info
    token = _extract_bearer_token(authorization)
    expires_at = get_token_expiry(token) if token else None
    issued_at = get_token_issued_at(token) if token else None

    return AuthStatusResponse(
        authenticated=True,
        address=auth_address,
        issued_at=issued_at,
        expires_at=expires_at,
    )
