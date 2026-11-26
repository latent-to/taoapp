from collections import defaultdict

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
import pandas as pd
import uvloop
from clickhouse_connect.driver.exceptions import DatabaseError

from etl.python.constants import RPC_ENDPOINT
from etl.python.pool import Pool
from etl.python.utils.subtensor import Subtensor
from etl.python.utils.utils import get_clickhouse_connection, as_tao


async def main():
    endpoint = RPC_ENDPOINT
    async with AsyncSubstrateInterface(
        RPC_ENDPOINT, chain_name="Bittensor"
    ) as substrate:
        subnets = await Subtensor.all_subnets(substrate)

    tao_weight = 0.18
    root_tao = as_tao(subnets[0].tao_in)

    pools = [
        Pool(
            netuid=si.netuid,
            tao_in=as_tao(si.tao_in),
            alpha_in=as_tao(si.alpha_in),
            alpha_out=as_tao(si.alpha_out),
            moving_price=float(si.moving_price),
        )
        for si in subnets
        if si.netuid != 0 and as_tao(si.alpha_in) + as_tao(si.alpha_out) > 1
    ]

    prices = defaultdict(list)  # SN netuid -> list of prices
    tao_needed = defaultdict(
        list
    )  # SN netuid -> TAO needed to keep at the above prices
    root_props = defaultdict(list)  # SN netuid -> root_prop

    blocks = 361
    root_prop = None
    for pool in pools:
        netuid = pool.name
        sn_emission = as_tao(subnets[netuid].tao_in_emission)

        for i in range(blocks):
            root_prop = float((tao_weight * root_tao)) / float(
                ((tao_weight * root_tao) + pool.alpha_out + pool.alpha_in)
            )

            pool.inject(sn_emission, min(sn_emission / pool.price, 1), 1)

            prices[netuid].append(pool.price)
            if pool.price > sn_emission:
                tao_needed[netuid].append(pool.sell(root_prop * 0.41))
            else:
                tao_needed[netuid].append(0)
            root_props[netuid].append(root_prop)

        print(
            f"SN{netuid:02}: root_prop: {root_prop * 100:.2f}% \t {sum(tao_needed[netuid]):.2f} "
            f"TAO needed to keep price at {pool.price:.8f} for {blocks} blocks."
        )

    # Create and sort the data
    subnet_ids = list(range(len(pools) + 1))
    tao_needed_sums = [0] + [
        sum(tao_needed[netuid]) for netuid in range(1, len(pools) + 1)
    ]

    print("Connecting to ClickHouse...")
    client = await get_clickhouse_connection()
    print("Connected to ClickHouse")

    df = pd.DataFrame({"netuid": subnet_ids, "tao_needed": tao_needed_sums})

    table_name = f"serving.price_sustainability_{blocks}_blocks"
    data_list = df.values.tolist()

    create_table = f"""
        CREATE TABLE IF NOT EXISTS {table_name}
        (
            netuid Int64,
            tao_needed Float64
        )
        ENGINE = MergeTree()
        PRIMARY KEY netuid
        ORDER BY netuid
    """

    print(f"Updating {table_name}...")
    await client.command(f"DROP TABLE IF EXISTS {table_name}")
    await client.command(create_table)

    try:
        await client.insert(table_name, data_list, column_names=df.columns.tolist())
        print("Data successfully inserted")
    except DatabaseError as e:
        print(f"Error inserting data: {e}")

    await client.close()

    # sorted_pairs = sorted(zip(subnet_ids, tao_needed_sums), key=lambda x: x[1], reverse=True)
    # sorted_subnet_ids, sorted_tao_needed_sums = zip(*sorted_pairs)

    # # Create figure and axis objects with specific size
    # fig, ax = plt.subplots(figsize=(10, 6))

    # # Plot bars first to establish the axis limits
    # bars = ax.bar(range(len(sorted_subnet_ids)), sorted_tao_needed_sums, color='#4B8BBE', zorder=2)

    # # Rest of the styling
    # ax.set_xlabel('Subnet')
    # ax.set_ylabel('TAO')
    # ax.set_title(f'Total TAO Needed to Sustain Prices for 360 Blocks from #{sub.block} ({time.strftime("%Y-%m-%d %H:%M:%S")})', color='white')
    # ax.set_xticks(range(len(sorted_subnet_ids)))
    # ax.set_xticklabels(sorted_subnet_ids, rotation=90, color='white')
    # ax.tick_params(axis='y', colors='white')
    # ax.grid(axis='y', zorder=1)
    # ax.set_ylim(top=50)  # Set upper y-limit to 40

    # # Style customization
    # ax.xaxis.label.set_color('white')
    # ax.yaxis.label.set_color('white')
    # ax.title.set_fontsize(19)
    # ax.tick_params(colors='white', axis='both', labelsize=13)
    # ax.xaxis.label.set_fontsize(16)
    # ax.yaxis.label.set_fontsize(16)
    # fig.patch.set_facecolor('#424242')
    # ax.set_facecolor('#2F2F2F')

    # plt.tight_layout()
    # plt.show()


if __name__ == "__main__":
    uvloop.run(main())
