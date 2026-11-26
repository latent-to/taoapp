"""
API client utilities for TAO.app MCP server
"""

import requests
import base64
from datetime import datetime, timedelta, timezone
from typing import Optional, Any
from config import TAO_APP_API, HEADERS, API_ENDPOINTS, GITHUB_API_BASE, GITHUB_HEADERS


def ensure_utc_timestamp(timestamp_input) -> str:
    """
    Ensure timestamp is in UTC format for API calls
    This is a safety net to prevent timezone issues
    """
    if not timestamp_input:
        return timestamp_input

    if isinstance(timestamp_input, str):
        try:
            # If it already looks like UTC ISO format, return as-is
            if "T" in timestamp_input and not timestamp_input.endswith(("Z", "+00:00")):
                # Parse and ensure UTC
                dt = datetime.fromisoformat(timestamp_input)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "")
            return timestamp_input
        except ValueError:
            return timestamp_input
    return timestamp_input


class TaoAppClient:
    """Client for TAO.app API interactions"""

    def __init__(self):
        self.base_url = TAO_APP_API
        self.headers = HEADERS
        self.endpoints = API_ENDPOINTS

    def make_request(
        self, endpoint: str, params: Optional[dict[str, Any]] = None
    ) -> dict[str, Any]:
        """
        Make a GET request to the TAO.app API with UTC timestamp conversion

        Args:
            endpoint: API endpoint path
            params: Query parameters

        Returns:
            JSON response data
        """
        if params:
            # Convert any datetime parameters to UTC
            datetime_param_names = ["start", "end", "datetime", "timestamp"]
            converted_params = {}
            for key, value in params.items():
                if key in datetime_param_names:
                    converted_params[key] = ensure_utc_timestamp(value)
                else:
                    converted_params[key] = value
            params = converted_params

        url = f"{self.base_url}{endpoint}"
        response = requests.get(url, headers=self.headers, params=params or {})
        response.raise_for_status()
        return response.json()

    def get_macro_analytics(
        self,
        interval: str = "5min",
        start: Optional[str] = None,
        end: Optional[str] = None,
    ):
        """Get aggregated macro TAO analytics"""
        params = {"interval": interval}
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        return self.make_request(self.endpoints["macro_aggregated"], params)

    def get_subnet_trading_analytics(
        self,
        interval: str = "15min",
        netuid: Optional[int] = None,
        start: Optional[str] = None,
        end: Optional[str] = None,
    ):
        """Get subnet trading analytics"""
        params = {"interval": interval}
        if netuid:
            params["netuid"] = netuid
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        return self.make_request(self.endpoints["subnets_aggregated"], params)

    def get_subnet_holders(self, netuid: int, limit: int = 50):
        """Get subnet holders with optional limit"""
        params = {"netuid": netuid}
        response = self.make_request(self.endpoints["subnet_holders"], params)

        # Process response to limit results and add metadata
        number_of_holders = len(response) if isinstance(response, list) else 0
        top_holders = response[:limit] if isinstance(response, list) else []

        return {"number_of_holders": number_of_holders, "top_holders": top_holders}

    def get_subnets_info(self):
        """Get all subnets information"""
        return self.make_request(self.endpoints["subnets_info"])

    def get_subnet_info(self, netuid: int):
        """Get detailed subnet information"""
        # Get all subnets data
        all_subnets = self.make_request(self.endpoints["subnet_info"])

        # Find the specific subnet by netuid
        if isinstance(all_subnets, list):
            for subnet in all_subnets:
                if subnet.get("netuid") == netuid:
                    return subnet
            raise ValueError(f"Subnet {netuid} not found")
        elif isinstance(all_subnets, dict):
            # If it's a dict with netuid as keys
            if str(netuid) in all_subnets:
                return all_subnets[str(netuid)]
            elif netuid in all_subnets:
                return all_subnets[netuid]
            else:
                raise ValueError(f"Subnet {netuid} not found")
        else:
            raise ValueError("Unexpected API response format")

    def get_subnet_valuation(
        self,
        netuid: int,
        start: Optional[str] = None,
        end: Optional[str] = None,
        page: int = 1,
        page_size: int = 100,
    ):
        """Get subnet valuation data"""
        params = {"netuid": netuid, "page": page, "page_size": page_size}
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        return self.make_request(self.endpoints["subnet_valuation"], params)

    def get_subnet_transactions(
        self,
        netuid: int,
        coldkey: Optional[str] = None,
        start: Optional[str] = None,
        end: Optional[str] = None,
        page: int = 1,
        page_size: int = 100,
    ):
        """Get subnet transactions"""
        params = {"netuid": netuid, "page": page, "page_size": page_size}
        if coldkey:
            params["coldkey"] = coldkey
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        return self.make_request(self.endpoints["subnet_transactions"], params)

    def get_subnet_ohlc(
        self, netuid: int, start: str, end: str, interval_minutes: int = 15
    ):
        """Get subnet OHLC data"""
        params = {
            "netuid": netuid,
            "start": start,
            "end": end,
            "interval_minutes": interval_minutes,
        }
        return self.make_request(self.endpoints["subnet_ohlc"], params)

    def get_tao_metrics(self):
        """Get current TAO metrics"""
        return self.make_request(self.endpoints["current_metrics"])

    def get_root_apy(self, start: Optional[str] = None, end: Optional[str] = None):
        """Get root network APY"""
        params = {}
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        return self.make_request(self.endpoints["root_apy"], params)

    def get_alpha_apy(
        self, netuid: int, start: Optional[str] = None, end: Optional[str] = None
    ):
        """Get alpha APY for subnet"""
        params = {"netuid": netuid}
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        return self.make_request(self.endpoints["alpha_apy"], params)

    def get_user_transactions(
        self,
        coldkey: str,
        start: Optional[str] = None,
        end: Optional[str] = None,
        page: int = 1,
        page_size: int = 100,
    ):
        """Get user transaction history"""
        params = {"coldkey": coldkey, "page": page, "page_size": page_size}
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        return self.make_request(self.endpoints["portfolio_transactions"], params)

    def get_user_transfers(
        self,
        coldkey: str,
        direction: Optional[str] = None,
        start: Optional[str] = None,
        end: Optional[str] = None,
        page: int = 1,
        page_size: int = 100,
        include_subnet_accounts: bool = False,
    ):
        """Get TAO transfers for a specific coldkey"""
        params = {"coldkey": coldkey, "page": page, "page_size": page_size}
        if direction:
            params["direction"] = direction
        if start:
            params["start"] = ensure_utc_timestamp(start)
        if end:
            params["end"] = ensure_utc_timestamp(end)
        if include_subnet_accounts:
            params["include_subnet_accounts"] = True
        return self.make_request(self.endpoints["transfers"], params)

    def get_user_stake_transfers_external(
        self,
        coldkey: str,
        direction: Optional[str] = None,
        start: Optional[str] = None,
        end: Optional[str] = None,
        page: int = 1,
        page_size: int = 100,
        include_subnet_accounts: bool = False,
    ):
        """Get external stake transfers (between coldkeys, same hotkey and netuid)"""
        params = {"coldkey": coldkey, "page": page, "page_size": page_size}
        if direction:
            params["direction"] = direction
        if start:
            params["start"] = ensure_utc_timestamp(start)
        if end:
            params["end"] = ensure_utc_timestamp(end)
        if include_subnet_accounts:
            params["include_subnet_accounts"] = True
        return self.make_request(self.endpoints["stake_transfers_external"], params)

    def get_user_stake_transfers_internal(
        self,
        coldkey: str,
        start: Optional[str] = None,
        end: Optional[str] = None,
        page: int = 1,
        page_size: int = 100,
    ):
        """Get internal stake transfers (between hotkeys, same coldkey and netuid)"""
        params = {"coldkey": coldkey, "page": page, "page_size": page_size}
        if start:
            params["start"] = ensure_utc_timestamp(start)
        if end:
            params["end"] = ensure_utc_timestamp(end)
        return self.make_request(self.endpoints["stake_transfers_internal"], params)

    def get_user_portfolio_allocation(self, coldkey: str):
        """Get user portfolio allocation"""
        params = {"coldkey": coldkey}
        return self.make_request(self.endpoints["portfolio_allocation"], params)

    def get_subnet_screener(self):
        """Get subnet screener data"""
        return self.make_request(self.endpoints["subnet_screener"])

    def get_metagraph(self, netuid: int):
        limit: int = (
            256  # limit to 256 uids ( SN1 with 1024 neurons will make context blew-up)
        )
        endpoint = f"{self.endpoints['metagraph']}/{netuid}"
        response = self.make_request(endpoint)

        if not response or not isinstance(response, list):
            return response

        # Limit results and optimize structure
        neurons = response[:limit]

        if not neurons:
            return {"neurons": [], "meta": {}}

        # Extract common metadata from first neuron
        meta = {
            "block_number": neurons[0].get("block_number"),
            "netuid": neurons[0].get("netuid"),
        }

        # Remove redundant fields from each neuron
        optimized_neurons = []
        for neuron in neurons:
            optimized = {
                "uid": neuron.get("uid"),
                "hotkey": neuron.get("hotkey"),
                "coldkey": neuron.get("coldkey"),
                "vtrust": neuron.get("validator_trust", 0.0),
                "trust": neuron.get("trust", 0.0),
                "stake": neuron.get("stake", 0.0),
                "tao_stake": neuron.get("tao_stake", 0.0),
                "alpha_stake": neuron.get("alpha_stake", 0.0),
                "dividend": neuron.get("dividend", 0.0),
                "incentive": neuron.get("incentive", 0.0),
                "emission": neuron.get("emission", 0.0),
                "tao_divs": neuron.get("tao_dividends_per_hotkey", 0.0),
                "alpha_divs": neuron.get("alpha_dividends_per_hotkey", 0.0),
                "nominated": neuron.get("nominated_stake", 0.0),
            }
            optimized_neurons.append(optimized)

        return {"meta": meta, "neurons": optimized_neurons}

    def get_social(self, netuid: int):
        """
        Get a subnet's daily Discord digests and X posts for today and the 14 days before it.

        Both requests carry the same UTC calendar days, computed once, so the
        two lists always cover the same period.

        Args:
            netuid: Subnet ID to get social analytics for

        Returns:
            dict: {"digests": [...], "posts": [...]}
        """
        today = datetime.now(timezone.utc).date()
        days = {
            "start": (today - timedelta(days=14)).isoformat(),
            "end": today.isoformat(),
        }
        base = f"{self.endpoints['social']}/{netuid}"
        return {
            "digests": self.make_request(f"{base}/digests", days),
            "posts": self.make_request(f"{base}/posts", days),
        }

    def get_subnet_about(self, netuid: int):
        """Get subnet about page content"""
        params = {"netuid": netuid}
        return self.make_request(self.endpoints["subnet_about"], params)

    def get_validator_stakes(self):
        """Get validator stake info across all subnets"""
        return self.make_request(self.endpoints["validator_stakes"])

    def get_validator_identities(self):
        """Get validator hotkey to name mapping"""
        return self.make_request(self.endpoints["validator_identities"])

    def get_subnet_tags(self):
        """Get subnet tags/categories"""
        return self.make_request(self.endpoints["subnet_tags"])

    def get_subnet_identity_changes(self, netuid: int):
        """Get historical identity changes for a subnet"""
        params = {"netuid": netuid}
        return self.make_request(self.endpoints["subnet_identity_changes"], params)

    def get_extrinsic(self, block_number: int, extrinsic_idx: int):
        """Get a specific extrinsic by block number and index"""
        endpoint = f"{self.endpoints['block_extrinsic']}/{block_number}/extrinsics/{extrinsic_idx}"
        return self.make_request(endpoint)

    def get_extrinsic_events(self, block_number: int, extrinsic_idx: int):
        """Get events for a specific extrinsic"""
        endpoint = (
            f"{self.endpoints['block_extrinsic']}/{block_number}/{extrinsic_idx}/events"
        )
        return self.make_request(endpoint)

    def get_extrinsic_by_tx_hash(self, tx_hash: str):
        """Get an extrinsic by transaction hash"""
        endpoint = f"{self.endpoints['tx_lookup']}/{tx_hash}"
        return self.make_request(endpoint)

    def get_events(
        self,
        event_name: Optional[str] = None,
        netuid: Optional[int] = None,
        start: Optional[str] = None,
        end: Optional[str] = None,
        coldkey: Optional[str] = None,
        hotkey: Optional[str] = None,
        page: int = 1,
        page_size: int = 100,
    ):
        """Search/filter on-chain events"""
        params: dict[str, Any] = {"page": page, "page_size": page_size}
        if event_name:
            params["event_name"] = event_name
        if netuid is not None:
            params["netuid"] = netuid
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        if coldkey:
            params["coldkey"] = coldkey
        if hotkey:
            params["hotkey"] = hotkey
        return self.make_request(self.endpoints["block_events"], params)

    def get_taoapp_address(self):
        """Get TAO.app validator address"""
        try:
            res = self.make_request(self.endpoints["taoapp_address"])
            taoapp_address = str(res)
            return taoapp_address
        except Exception as e:
            raise Exception(f"Error fetching TAO.app validator address: {e}")


class GitHubClient:
    """Client for GitHub API interactions"""

    def __init__(self):
        self.base_url = GITHUB_API_BASE
        self.headers = GITHUB_HEADERS

    def get_readme(self, repo_owner: str, repo_name: str) -> str:
        """
        Fetch README content from a GitHub repository

        Args:
            repo_owner: Repository owner/organization
            repo_name: Repository name

        Returns:
            README content as string or error message
        """
        url = f"{self.base_url}/repos/{repo_owner}/{repo_name}/readme"

        try:
            response = requests.get(url, headers=self.headers)
            response.raise_for_status()

            # README content is base64 encoded
            content = response.json()["content"]
            decoded_content = base64.b64decode(content).decode("utf-8")
            return decoded_content

        except requests.exceptions.RequestException as e:
            return f"Error fetching README: {e}"
        except (KeyError, ValueError) as e:
            return f"Error parsing README response: {e}"

    def get_repo_activity(self, repo_owner: str, repo_name: str) -> dict:
        """
        Fetch GitHub repository activity metrics

        Args:
            repo_owner: Repository owner/organization
            repo_name: Repository name

        Returns:
            Dictionary containing activity metrics or error information
        """
        try:
            # Fetch repository info
            repo_url = f"{self.base_url}/repos/{repo_owner}/{repo_name}"
            repo_response = requests.get(repo_url, headers=self.headers, timeout=10)
            repo_response.raise_for_status()
            repo_data = repo_response.json()

            # Fetch recent commits (last 30 days)
            commits_url = f"{self.base_url}/repos/{repo_owner}/{repo_name}/commits"
            commits_params = {"per_page": 100, "page": 1}
            commits_response = requests.get(
                commits_url, headers=self.headers, params=commits_params, timeout=10
            )
            commits_response.raise_for_status()
            commits_data = commits_response.json()

            # Calculate commit frequency (last 30 days)
            from datetime import datetime, timedelta

            thirty_days_ago = datetime.now(timezone.utc) - timedelta(days=30)
            recent_commits = []
            recent_commit_details = []
            if isinstance(commits_data, list):
                for commit in commits_data:
                    if "commit" in commit and "author" in commit["commit"]:
                        commit_date_str = commit["commit"]["author"].get("date")
                        if commit_date_str:
                            commit_date = datetime.fromisoformat(
                                commit_date_str.replace("Z", "+00:00")
                            )
                            if commit_date >= thirty_days_ago:
                                recent_commits.append(commit)
                                # Store last 10 commits with details
                                if len(recent_commit_details) < 10:
                                    commit_info = {
                                        "sha": commit.get("sha", "")[:7],
                                        "message": commit["commit"].get("message", ""),
                                        "author": commit["commit"]["author"].get(
                                            "name", ""
                                        ),
                                        "date": commit_date_str,
                                        "url": commit.get("html_url", ""),
                                    }
                                    recent_commit_details.append(commit_info)

            # Fetch contributors
            contributors_url = (
                f"{self.base_url}/repos/{repo_owner}/{repo_name}/contributors"
            )
            contributors_params = {"per_page": 10, "page": 1}
            contributors_response = requests.get(
                contributors_url,
                headers=self.headers,
                params=contributors_params,
                timeout=10,
            )
            contributors_response.raise_for_status()
            contributors_data = contributors_response.json()

            # Build activity metrics
            activity = {
                "stars": repo_data.get("stargazers_count", 0),
                "forks": repo_data.get("forks_count", 0),
                "watchers": repo_data.get("watchers_count", 0),
                "open_issues": repo_data.get("open_issues_count", 0),
                "commits_last_30_days": len(recent_commits),
                "recent_commits": recent_commit_details,
                "total_contributors": len(contributors_data)
                if isinstance(contributors_data, list)
                else 0,
                "top_contributors": [
                    {
                        "login": c.get("login", ""),
                        "contributions": c.get("contributions", 0),
                    }
                    for c in (
                        contributors_data[:5]
                        if isinstance(contributors_data, list)
                        else []
                    )
                ],
                "last_updated": repo_data.get("updated_at", ""),
                "last_pushed": repo_data.get("pushed_at", ""),
                "default_branch": repo_data.get("default_branch", "main"),
                "language": repo_data.get("language", ""),
                "license": repo_data.get("license", {}).get("name", "")
                if repo_data.get("license")
                else "",
            }

            return activity

        except requests.exceptions.RequestException as e:
            return {"error": f"Error fetching GitHub activity: {e}"}
        except (KeyError, ValueError) as e:
            return {"error": f"Error parsing GitHub activity response: {e}"}


# Create singleton instances
tao_client = TaoAppClient()
github_client = GitHubClient()
