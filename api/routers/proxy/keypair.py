import os
from typing import Union

from fastapi import APIRouter, Depends, HTTPException
from api.auth import get_authenticated_address
from api.pydantic_models import ProxyGenerateRequest, ProxyGenerateResponse
from infisical_sdk import InfisicalSDKClient
from infisical_sdk.infisical_requests import APIError
from bittensor_wallet.keypair import Keypair

from api import logger

router = APIRouter()


def get_infisical_client() -> InfisicalSDKClient:
    """Initialize and authenticate Infisical client"""
    try:
        client = InfisicalSDKClient(host="https://us.infisical.com")

        client_id = os.getenv("INFISICAL_PROXY_ACCOUNTS_CLIENT_ID")
        client_secret = os.getenv("INFISICAL_PROXY_ACCOUNTS_CLIENT_SECRET")

        client.auth.universal_auth.login(
            client_id=client_id,
            client_secret=client_secret,
        )
        return client
    except Exception as e:
        logger.error(f"Failed to initialize Infisical client: {e}")
        raise HTTPException(
            status_code=500, detail="Failed to connect to secret management service"
        )


def generate_proxy_keypair() -> dict:
    """
    Generate a new random proxy keypair using bittensor-wallet.
    """
    mnemonic = Keypair.generate_mnemonic()
    keypair = Keypair.create_from_mnemonic(mnemonic)
    address = keypair.ss58_address

    return {
        "mnemonic": mnemonic,
        "address": address,
    }


def store_controller_proxy_mapping(
    client: InfisicalSDKClient, controller_account: str, proxy_address: str
) -> None:
    """Store controller -> proxy mapping in Infisical"""
    try:
        # Check if secret already exists using list_secrets
        try:
            secrets = client.secrets.list_secrets(
                project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
                environment_slug=os.getenv("ENVIRONMENT"),
                secret_path="/controller_proxy_mapping",
            )

            # Check if our secret name exists in the list
            existing_secret = None
            for secret in secrets.secrets:
                if secret.secretName == controller_account:
                    existing_secret = secret
                    break

            if existing_secret:
                # Secret exists, check if the value matches
                if existing_secret.secretValue == proxy_address:
                    logger.info(
                        f"Controller->proxy mapping already exists with same value: {controller_account} -> {proxy_address}"
                    )
                    return
                else:
                    # Update existing secret with new proxy address
                    client.secrets.update_secret_by_name(
                        current_secret_name=controller_account,
                        project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
                        secret_path="/controller_proxy_mapping",
                        environment_slug=os.getenv("ENVIRONMENT"),
                        secret_value=proxy_address,
                        secret_comment=f"Controller to proxy mapping for {controller_account}",
                        skip_multiline_encoding=False,
                    )
                    logger.info(
                        f"Updated controller->proxy mapping: {controller_account} -> {proxy_address}"
                    )
                    return
        except Exception:
            # If list_secrets fails, fall back to get_secret_by_name approach
            try:
                existing_secret = client.secrets.get_secret_by_name(
                    secret_name=controller_account,
                    project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
                    environment_slug=os.getenv("ENVIRONMENT"),
                    secret_path="/controller_proxy_mapping",
                )
                if existing_secret and existing_secret.secretValue:
                    if existing_secret.secretValue == proxy_address:
                        logger.info(
                            f"Controller->proxy mapping already exists with same value: {controller_account} -> {proxy_address}"
                        )
                        return
                    else:
                        # Update existing secret with new proxy address
                        client.secrets.update_secret_by_name(
                            current_secret_name=controller_account,
                            project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
                            secret_path="/controller_proxy_mapping",
                            environment_slug=os.getenv("ENVIRONMENT"),
                            secret_value=proxy_address,
                            secret_comment=f"Controller to proxy mapping for {controller_account}",
                            skip_multiline_encoding=False,
                        )
                        logger.info(
                            f"Updated controller->proxy mapping: {controller_account} -> {proxy_address}"
                        )
                        return
            except Exception:
                # Secret doesn't exist, proceed with creation
                pass

        # Create new secret if it doesn't exist
        client.secrets.create_secret_by_name(
            secret_name=controller_account,
            project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
            secret_path="/controller_proxy_mapping",
            environment_slug=os.getenv("ENVIRONMENT"),
            secret_value=proxy_address,
            secret_comment=f"Controller to proxy mapping for {controller_account}",
            skip_multiline_encoding=False,
        )
        logger.info(
            f"Stored controller->proxy mapping: {controller_account} -> {proxy_address}"
        )
    except Exception as e:
        logger.error(
            f"Failed to store controller->proxy mapping for {controller_account}: {e}"
        )
        raise HTTPException(
            status_code=500,
            detail=f"Failed to store controller->proxy mapping for {controller_account}",
        )


def store_proxy_mnemonic(
    client: InfisicalSDKClient, proxy_address: str, mnemonic: str
) -> None:
    """Store proxy mnemonic in Infisical"""
    try:
        # Check if secret already exists using list_secrets (more explicit)
        try:
            secrets = client.secrets.list_secrets(
                project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
                environment_slug=os.getenv("ENVIRONMENT"),
                secret_path="/mnemonic",
            )

            # Check if our secret name exists in the list
            secret_exists = any(
                secret.secretName == proxy_address for secret in secrets.secrets
            )

            if secret_exists:
                logger.info(f"Mnemonic already exists for proxy: {proxy_address}")
                return
        except Exception:
            # If list_secrets fails, fall back to get_secret_by_name approach
            try:
                existing_secret = client.secrets.get_secret_by_name(
                    secret_name=proxy_address,
                    project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
                    environment_slug=os.getenv("ENVIRONMENT"),
                    secret_path="/mnemonic",
                )
                if existing_secret and existing_secret.secretValue:
                    logger.info(f"Mnemonic already exists for proxy: {proxy_address}")
                    return
            except Exception:
                # Secret doesn't exist, proceed with creation
                pass

        # Create the secret if it doesn't exist
        client.secrets.create_secret_by_name(
            secret_name=proxy_address,
            project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
            secret_path="/mnemonic",
            environment_slug=os.getenv("ENVIRONMENT"),
            secret_value=mnemonic,
            secret_comment=f"Mnemonic for proxy account {proxy_address}",
            skip_multiline_encoding=False,
        )
        logger.info(f"Stored mnemonic for proxy: {proxy_address}")
    except Exception as e:
        logger.error(f"Failed to store mnemonic for proxy {proxy_address}: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Failed to store mnemonic for proxy {proxy_address}",
        )


def get_proxy_address_for_controller(
    client: InfisicalSDKClient, controller_account: str
) -> Union[str, None]:
    """
    Retrieve proxy address for a controller account from Infisical.

    Returns None only when no mapping exists; transient lookup failures are
    re-raised so callers never mistake an outage for a missing proxy (which
    could lose user funds or overwrite an existing mapping).
    """
    try:
        secret = client.secrets.get_secret_by_name(
            secret_name=controller_account,
            project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
            environment_slug=os.getenv("ENVIRONMENT"),
            secret_path="/controller_proxy_mapping",
        )
    except APIError as e:
        # Infisical reports a missing secret as 404 (400 on older versions);
        # anything else (auth failure, 5xx) is a lookup failure, not "no proxy"
        if e.status_code in (400, 404):
            logger.info(
                f"No existing proxy found for controller {controller_account}: {e}"
            )
            return None
        logger.error(f"Proxy lookup failed for controller {controller_account}: {e}")
        raise
    except Exception as e:
        logger.error(f"Proxy lookup failed for controller {controller_account}: {e}")
        raise

    if secret and secret.secretValue:
        proxy_address = secret.secretValue
        return proxy_address
    else:
        logger.warning(
            f"Secret found but no secretValue for controller: {controller_account}"
        )
        return None


def delete_controller_proxy_mapping(
    client: InfisicalSDKClient, controller_account: str
) -> None:
    """Delete controller -> proxy mapping in Infisical"""
    try:
        client.secrets.delete_secret_by_name(
            secret_name=controller_account,
            project_id=os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID"),
            secret_path="/controller_proxy_mapping",
            environment_slug=os.getenv("ENVIRONMENT"),
        )
        logger.info(f"Deleted controller->proxy mapping for {controller_account}")
    except Exception as e:
        logger.error(
            f"Failed to delete controller->proxy mapping for {controller_account}: {e}"
        )
        raise HTTPException(
            status_code=500,
            detail=f"Failed to delete controller->proxy mapping for {controller_account}",
        )


@router.post("/proxy/retrieve", response_model=ProxyGenerateResponse)
async def retrieve_proxy_account(
    request: ProxyGenerateRequest,
    auth_address: str = Depends(get_authenticated_address),
):
    """
    Retrieve or generate a proxy account for the authenticated controller.

    This endpoint:
    1. Checks if a proxy already exists for the controller account in controller_proxy_mapping
    2. If found, returns the existing proxy address
    3. If not found, generates a new proxy account and stores it in Infisical immediately
    4. Returns the proxy address and whether it's a new account
    """
    try:
        # Validate proxy type
        if request.proxyType != "Staking":
            raise HTTPException(
                status_code=400, detail="Only 'Staking' proxy type is supported"
            )

        # Validate controller account format (basic SS58 validation)
        if not request.controllerAccount or len(request.controllerAccount) < 47:
            raise HTTPException(
                status_code=400, detail="Invalid controller account address"
            )

        # The proxy mapping may only be read or created for the wallet
        # that authenticated via JWT
        if request.controllerAccount != auth_address:
            raise HTTPException(status_code=403, detail="Wallet mismatch")

        # Initialize Infisical client
        infisical_client = get_infisical_client()

        # Check if proxy already exists for this controller
        existing_proxy_address = get_proxy_address_for_controller(
            infisical_client, request.controllerAccount
        )

        if existing_proxy_address:
            logger.info(
                f"Found existing proxy for controller: {request.controllerAccount} -> {existing_proxy_address}"
            )
            return ProxyGenerateResponse(
                proxyAccountAddress=existing_proxy_address, isNewAccount=False
            )

        # No proxy found, generate new one and store it immediately
        logger.info(
            f"Generating new proxy account for controller {request.controllerAccount}"
        )
        proxy_data = generate_proxy_keypair()

        # Store both controller->proxy mapping and proxy mnemonic in Infisical immediately
        store_controller_proxy_mapping(
            infisical_client, request.controllerAccount, proxy_data["address"]
        )
        store_proxy_mnemonic(
            infisical_client, proxy_data["address"], proxy_data["mnemonic"]
        )

        logger.info(
            f"Successfully generated and stored new proxy: {request.controllerAccount} -> {proxy_data['address']}"
        )

        return ProxyGenerateResponse(
            proxyAccountAddress=proxy_data["address"], isNewAccount=True
        )

    except HTTPException:
        # Re-raise HTTP exceptions as-is
        raise
    except Exception as e:
        logger.exception("Unexpected error in retrieve_proxy_account", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="An unexpected error occurred while retrieving proxy account",
        )
