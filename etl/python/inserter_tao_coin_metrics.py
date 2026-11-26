import os
import requests
import pandas as pd
import uvloop

from etl.python.utils.utils import (
    insert_df_to_clickhouse,
    logger,
    UCID,
    clickhouse_conn,
)


def sanitize_coinmarketcap_data(coinmarketcap_data: dict) -> dict:
    return {
        "timestamp": pd.to_datetime(coinmarketcap_data["status"]["timestamp"]).replace(
            tzinfo=None
        ),
        "price": coinmarketcap_data["data"][UCID]["quote"]["USD"]["price"],
        "market_cap": coinmarketcap_data["data"][UCID]["quote"]["USD"]["market_cap"],
        "max_supply": coinmarketcap_data["data"][UCID]["max_supply"],
        "circulating_supply": coinmarketcap_data["data"][UCID]["circulating_supply"],
        "total_supply": coinmarketcap_data["data"][UCID]["total_supply"],
        "volume_24h": coinmarketcap_data["data"][UCID]["quote"]["USD"]["volume_24h"],
        "volume_change_24h": coinmarketcap_data["data"][UCID]["quote"]["USD"][
            "volume_change_24h"
        ],
        "percent_change_24h": coinmarketcap_data["data"][UCID]["quote"]["USD"][
            "percent_change_24h"
        ],
        "fdv": coinmarketcap_data["data"][UCID]["quote"]["USD"][
            "fully_diluted_market_cap"
        ],
    }


async def fetch_and_insert_tao_coin_metrics():
    """Fetch TAO coin metrics from CoinMarketCap and insert into ClickHouse."""
    async with clickhouse_conn() as client:
        # Fetch data from CoinMarketCap API
        headers = {
            "X-CMC_PRO_API_KEY": os.getenv("COINMARKETCAP_API_KEY"),
            "Accept": "application/json",
        }

        response = requests.get(
            "https://pro-api.coinmarketcap.com/v2/cryptocurrency/quotes/latest",
            params={"id": UCID},
            headers=headers,
        )

        if response.status_code != 200:
            logger.error(f"Failed to fetch CoinMarketCap data: {response.status_code}")
            return

        coinmarketcap_data = response.json()
        new_data = sanitize_coinmarketcap_data(coinmarketcap_data)

        # Insert into ClickHouse
        query_summary = await insert_df_to_clickhouse(
            client, "serving.tao_coin_metrics", pd.DataFrame([new_data])
        )
        logger.info(
            f"serving.tao_coin_metrics SUMMARY: {query_summary.summary['written_rows']} written rows, "
            f"{query_summary.summary['result_rows']} result rows"
        )


if __name__ == "__main__":
    uvloop.run(fetch_and_insert_tao_coin_metrics())
