import os
import clickhouse_connect

client = clickhouse_connect.get_client(
    host=os.getenv("CLICKHOUSE_HOST", "localhost"),
    port=int(os.getenv("CLICKHOUSE_PORT", 0)),
    user=os.getenv("CLICKHOUSE_USER", "default"),
    password=os.getenv("CLICKHOUSE_PASSWORD", "changeme"),
    secure=True if os.getenv("CLICKHOUSE_SECURE") == "1" else False,
)

batch_size = 1000
offset = 0

# Get total count
total_count = client.query(
    "SELECT count() FROM default.dynamic_info_all_subnets"
).result_rows[0][0]
print(f"Total rows to process: {total_count}")

processed = 0

while offset < total_count:
    # Read batch
    query = f"""
    SELECT block_number, netuid, price
    FROM default.dynamic_info_all_subnets
    ORDER BY block_number, netuid
    LIMIT {batch_size} OFFSET {offset}
    """

    batch = client.query(query).result_rows

    if not batch:
        break

    # Create temporary table with this batch
    client.command("DROP TABLE IF EXISTS raw.temp_price_updates")
    client.command("""
                   CREATE TABLE raw.temp_price_updates
                   (
                       block_number UInt64,
                       netuid       UInt16,
                       price        Float64
                   ) ENGINE = Memory
                   """)

    # Insert batch into temp table
    client.insert(
        "raw.temp_price_updates",
        batch,
        column_names=["block_number", "netuid", "price"],
    )

    # Update using join
    update_query = """
                   ALTER TABLE raw.emissions_latent_only
                   UPDATE price = (SELECT price
                                   FROM raw.temp_price_updates
                                   WHERE raw.temp_price_updates.block_number = block_number
                                     AND raw.temp_price_updates.netuid = netuid
                                   LIMIT 1)
                   WHERE (block, netuid) IN (SELECT block_number, netuid
                                                    FROM raw.temp_price_updates)
                   SETTINGS mutations_sync = 1
                   """

    client.command(update_query)

    processed += len(batch)
    offset += batch_size

    print(
        f"Processed {processed}/{total_count} rows ({processed / total_count * 100:.2f}%)"
    )

# Cleanup
client.command("DROP TABLE IF EXISTS raw.temp_price_updates")
print("Update complete!")
