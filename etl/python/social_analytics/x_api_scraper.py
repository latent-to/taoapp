"""
Twitter/X scraper using TwitterAPI.io Advanced Search.
Docs: https://docs.twitterapi.io/api-reference/endpoint/tweet_advanced_search

Required environment variable:
- TWITTER_API_KEY: API key from TwitterAPI.io

Optional:
- TWITTER_API_MIN_INTERVAL: minimum seconds between requests (default 5; the
  current TwitterAPI.io tier allows 1 request per 5 seconds). The throttle is
  process-wide, shared by every TwitterScraper instance.

Usage:
    scraper = TwitterScraper.create()
    tweets = scraper.get_user_tweets("chutes_ai")
"""

import os
import threading
import time
import requests
from typing import Optional, Any
from etl.python.utils.utils import logger

# Process-wide throttle state: the inserter builds a new scraper per subnet,
# so a per-instance limiter would not enforce the tier limit.
_throttle_lock = threading.Lock()
_last_request_at: Optional[float] = None


def _min_request_interval() -> float:
    try:
        return max(0.0, float(os.getenv("TWITTER_API_MIN_INTERVAL", "5")))
    except ValueError:
        return 5.0


def _throttled_get(url: str, **kwargs) -> requests.Response:
    """``requests.get`` spaced to the tier limit.

    The lock is held for the whole wait + request + stamp, so requests are
    strictly serialized process-wide and every gap is measured from the
    previous request's *completion* (the server counts from its response, not
    from the request start). A concurrent caller therefore queues behind an
    in-flight request instead of racing it.
    """
    global _last_request_at
    interval = _min_request_interval()
    with _throttle_lock:
        if _last_request_at is not None:
            wait = interval - (time.monotonic() - _last_request_at)
            if wait > 0:
                logger.debug(f"TwitterAPI throttle: sleeping {wait:.2f}s")
                time.sleep(wait)
        try:
            return requests.get(url, **kwargs)
        finally:
            _last_request_at = time.monotonic()


class TwitterScraper:
    """Twitter scraper using TwitterAPI.io Advanced Search"""

    BASE_URL = "https://api.twitterapi.io/twitter"

    def __init__(self, api_key: str):
        self.api_key = api_key
        self.headers = {
            "X-API-Key": api_key,
            "Content-Type": "application/json",
        }
        # Set when the last search stopped on an error rather than at the end of
        # the results, so an empty answer can be told apart from a failure.
        self.last_search_failed = False

    @classmethod
    def create(cls, api_key: Optional[str] = None) -> Optional["TwitterScraper"]:
        """Factory method to create scraper instance."""
        key = api_key or os.getenv("TWITTER_API_KEY")
        if not key:
            logger.warning("TWITTER_API_KEY not found")
            return None
        return cls(key)

    def check_api_key(self) -> bool:
        """
        Verify the API key against the account-info endpoint.

        Uses ``GET /oapi/my/info`` (account credits), which is free and does
        not consume search credits.

        Returns:
            True if the key is accepted, False if rejected (401/403).

        Raises:
            requests.RequestException: network failure / timeout (the key's
            validity is unknown, not invalid).
        """
        url = "https://api.twitterapi.io/oapi/my/info"
        response = _throttled_get(url, headers=self.headers, timeout=15)
        if response.status_code == 200:
            return True
        if response.status_code in (401, 403):
            logger.error(
                f"TwitterAPI key rejected ({response.status_code}): {response.text}"
            )
            return False
        response.raise_for_status()
        # Unexpected 2xx/3xx: treat as accepted.
        return True

    def get_user_tweets(self, username: str, limit: int = 20) -> list[dict[str, Any]]:
        """
        Fetch most recent tweets from a user.

        Args:
            username: Twitter username (with or without @)
            limit: Max tweets to return (default 20)

        Returns:
            List of tweet dictionaries:
            {text, datetime, url, username, display_name, profile_image_url, media}
        """
        username = username.lstrip("@")
        query = f"from:{username}"

        tweets = self._search_tweets(query, limit)
        tweets = [
            t for t in tweets if t.get("username", "").lower() == username.lower()
        ]
        logger.info(f"TwitterAPI: Fetched {len(tweets)} tweets for @{username}")
        return tweets

    def _search_tweets(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        """Search tweets with pagination."""
        url = f"{self.BASE_URL}/tweet/advanced_search"
        params = {
            "query": query,
            "queryType": "Latest",
        }

        collected: list[dict] = []
        cursor: Optional[str] = None
        retried_429 = False
        self.last_search_failed = False

        while len(collected) < limit:
            if cursor:
                params["cursor"] = cursor

            try:
                response = _throttled_get(
                    url, headers=self.headers, params=params, timeout=30
                )

                if response.status_code == 200:
                    data = response.json()
                    raw_tweets = data.get("tweets", [])

                    if not raw_tweets:
                        break

                    parsed = self._parse_tweets(raw_tweets)
                    collected.extend(parsed)
                    retried_429 = False

                    if not data.get("has_next_page"):
                        break

                    cursor = data.get("next_cursor")
                    if not cursor:
                        break

                elif response.status_code == 401:
                    logger.error("TwitterAPI auth failed - check TWITTER_API_KEY")
                    self.last_search_failed = True
                    break
                elif response.status_code == 429:
                    if not retried_429:
                        # One retry per page: the next _throttled_get waits a
                        # full interval measured from this 429 response.
                        retried_429 = True
                        logger.warning(
                            f"TwitterAPI rate limit, retrying once: {response.text}"
                        )
                        continue
                    logger.warning(f"TwitterAPI rate limit: {response.text}")
                    self.last_search_failed = True
                    break
                else:
                    logger.warning(
                        f"TwitterAPI error: {response.status_code} - {response.text}"
                    )
                    self.last_search_failed = True
                    break

            except requests.exceptions.Timeout:
                logger.error("TwitterAPI request timed out")
                self.last_search_failed = True
                break
            except requests.exceptions.RequestException as e:
                logger.error(f"TwitterAPI request failed: {e}")
                self.last_search_failed = True
                break

        return collected[:limit]

    @staticmethod
    def _parse_tweets(raw_tweets: list[dict]) -> list[dict[str, Any]]:
        """
        Parse raw API response into tweet dictionaries.
        """
        tweets = []

        for item in raw_tweets:
            # Skip retweets and replies: only the account's own posts are shown
            if item.get("retweeted_tweet") or item.get("isReply"):
                continue

            author = item.get("author", {})

            # Extract media URLs
            media_urls = []
            entities = item.get("entities", {})
            for url_obj in entities.get("urls", []):
                expanded = url_obj.get("expanded_url", "")
                if any(
                    ext in expanded
                    for ext in [".jpg", ".png", ".gif", ".mp4", "pbs.twimg.com"]
                ):
                    media_urls.append(expanded)

            tweet = {
                "text": item.get("text", ""),
                "datetime": item.get("createdAt", ""),
                "url": item.get("url", ""),
                "username": author.get("userName", ""),
                "display_name": author.get("name", ""),
                "profile_image_url": author.get("profilePicture", ""),
                "media": media_urls,
            }
            tweets.append(tweet)

        return tweets


# Backward compatibility
def create_x_api_scraper() -> Optional[TwitterScraper]:
    return TwitterScraper.create()


if __name__ == "__main__":
    api_key_ = os.getenv("TWITTER_API_KEY")

    if not api_key_:
        print("Error: TWITTER_API_KEY not set")
        print("Get your API key from https://twitterapi.io/")
        exit(1)

    from etl.python.social_analytics.subnet_x_mapping import SUBNET_MAPPING

    scraper = TwitterScraper(api_key_)
    test_subnets = [1, 13, 64]

    for netuid in test_subnets:
        x_username = SUBNET_MAPPING.get(netuid)

        if not x_username:
            print(f"\nSubnet {netuid}: No X username configured, skipping...")
            continue

        print(f"\n{'=' * 60}")
        print(f"Testing Subnet {netuid}: {x_username}")
        print(f"{'=' * 60}")

        result = scraper.get_user_tweets(x_username, limit=5)

        if result:
            print(f"✓ Fetched {len(result)} tweets")
            print("\nSample tweet:")
            print(f"  Text: {result[0]['text'][:80]}...")
            print(f"  Datetime: {result[0]['datetime']}")
            print(f"  URL: {result[0]['url']}")
            print(f"  Username: @{result[0]['username']}")
            print(f"  Display Name: {result[0]['display_name']}")
            print(f"  Media count: {len(result[0]['media'])}")
        else:
            print("✗ No tweets returned")

    print(f"\n{'=' * 60}")
    print("Testing complete!")
