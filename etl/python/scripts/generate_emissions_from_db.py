"""
Generates a CSV of emissions data based on a given coldkey, for importing into Koinly, from Clickhouse
"""

import asyncio
import argparse
from collections import defaultdict
import os
import csv
from etl.python.utils.utils import clickhouse_conn, logger


TABLE = os.getenv("EMISSIONS_TABLE", "raw._test_ck_emissions_v2")
TAO_PRICE = 1e-9


class DBRow:
    def __init__(self, row: tuple):
        self.timestamp = row[0]
        self.block = row[1]
        self.netuid = row[2]
        self.amount = row[3]
        self.as_tao: float = 0.0

    def correct_price(self, price: float | None = None):
        if self.netuid == 0:
            self.as_tao = self.amount * TAO_PRICE
        else:
            self.as_tao = (self.amount * TAO_PRICE) * price


async def main(output_dir: str):
    async with clickhouse_conn() as client:
        cks_query = await client.query(f"SELECT DISTINCT coldkey FROM {TABLE}")
        coldkeys = [x[0] for x in cks_query.result_rows]
        pricing_sql = f"""
                        SELECT netuid, price, block_number
                        FROM default.dynamic_info_all_subnets
                        WHERE (block_number, netuid) IN 
                        (
                            SELECT block, netuid 
                            FROM {TABLE}
                        )
                    """
        # {block: {netuid: price}}
        pricing = defaultdict(dict)
        with await client.query_row_block_stream(
            pricing_sql,
        ) as stream:
            for block in stream:
                for row in block:
                    pricing[row[2]][row[0]] = row[1]
        logger.info(
            f"Gathered pricing data from Clickhouse for {len(pricing.keys())} blocks"
        )
        for coldkey in coldkeys:
            rows: list[DBRow] = []
            sql = f"""
            SELECT timestamp, block, netuid, amount FROM {TABLE} WHERE coldkey = %(coldkey)s
            """
            with await client.query_row_block_stream(
                sql, parameters={"coldkey": coldkey}
            ) as stream:
                for block in stream:
                    for row in block:
                        processed_row = DBRow(row)
                        rows.append(processed_row)
                        # if processed_row.netuid != 0:
                        #     netuids.add(processed_row.netuid)
                        #     blocks.add(processed_row.block)
            logger.info(
                f"Gathered emissions data from Clickhouse for coldkey {coldkey}"
            )
            file = os.path.join(
                os.path.expanduser(output_dir), f"{coldkey}-emissions.csv"
            )
            with open(
                file,
                "w+",
            ) as file:
                writer = csv.DictWriter(
                    file, fieldnames=["Koinly Date", "Amount", "Currency", "Label"]
                )
                writer.writeheader()
                for row in rows:
                    try:
                        row.correct_price(pricing[row.block].get(row.netuid))
                    except TypeError as e:
                        logger.exception(
                            f"Failed to get price for {row.block} at netuid {row.netuid} with pricing {pricing}"
                        )
                        raise e
                    new_row = {
                        "Koinly Date": row.timestamp,
                        "Amount": row.as_tao,
                        "Currency": "TAO",
                        "Label": "Reward",
                    }
                    writer.writerow(new_row)
            logger.info(f"Finished with coldkey {coldkey}. Wrote to {file}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        prog="generate_emissions_from_db.py",
        description="Generates a CSV of emissions data based on a given coldkey, "
        "for importing into Koinly, from Clickhouse",
        epilog="Latent Holdings",
    )
    parser.add_argument(
        "--output", help="The output directory", type=str, default="/tmp/"
    )
    args = parser.parse_args()
    asyncio.run(main(args.output))
