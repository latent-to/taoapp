import aiohttp
import pandas as pd
import os

import uvloop

from etl.python.utils.utils import (
    insert_df_to_clickhouse,
    clickhouse_conn,
    logger,
)

URL = "https://pro-api.coinmarketcap.com/v2/cryptocurrency/quotes/historical"

UCID = "22974"
HEADERS = {
    "X-CMC_PRO_API_KEY": os.getenv("COINMARKETCAP_API_KEY"),
    "Accept": "application/json",
}
PARAMS = {
    "id": UCID,
    "interval": "5m",
}

START_DATE = os.getenv("START_DATE")
END_DATE = os.getenv("END_DATE")

if START_DATE:
    PARAMS["time_start"] = START_DATE
if END_DATE:
    PARAMS["time_end"] = END_DATE


async def main():
    logger.info(
        f"Fetching tao_coin_metrics with params: interval={PARAMS['interval']}, "
        f"time_start={PARAMS.get('time_start')}, time_end={PARAMS.get('time_end')}"
    )
    async with aiohttp.ClientSession(headers=HEADERS) as session:
        response = await session.get(URL, params=PARAMS)
        response.raise_for_status()

        data = await response.json()

    # Extract the list of quotes from the data
    quotes = data["data"]["quotes"]

    # Create a list to store the processed data
    processed_data = []

    # Extract the relevant fields from each quote
    for quote_data in quotes:
        timestamp = quote_data["timestamp"]
        usd_data = quote_data["quote"]["USD"]

        # Create a dictionary with all the fields we want
        quote_dict = {
            "timestamp": timestamp,
            "price": usd_data["price"],
            "market_cap": usd_data["market_cap"],
            "max_supply": 21000000,
            "circulating_supply": usd_data["circulating_supply"],
            "total_supply": usd_data["total_supply"],
            "volume_24h": usd_data["volume_24h"],
            "volume_change_24h": 0,
            "percent_change_24h": usd_data["percent_change_24h"],
            "fdv": 0,
        }

        processed_data.append(quote_dict)

    # Convert the list of dictionaries to a DataFrame
    df = pd.DataFrame(processed_data)

    # Convert timestamp strings to datetime objects
    df["timestamp"] = pd.to_datetime(df["timestamp"])

    print(df)

    async with clickhouse_conn() as client:
        query_summary = await insert_df_to_clickhouse(
            client, "serving.tao_coin_metrics", df
        )
        logger.info(
            f"serving.tao_coin_metrics SUMMARY: {query_summary.summary['written_rows']} written rows, {query_summary.summary['result_rows']} result rows"
        )


if __name__ == "__main__":
    uvloop.run(main())
