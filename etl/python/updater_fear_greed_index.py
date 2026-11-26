import datetime
import pandas as pd
import os
import logging
import time
import clickhouse_connect
import uvloop
from clickhouse_connect.driver import AsyncClient

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    handlers=[logging.StreamHandler()],
)
logger = logging.getLogger("fear_greed_index")


async def get_clickhouse_client() -> "AsyncClient":
    """Creates a ClickHouse client connection."""
    return await clickhouse_connect.get_async_client(
        host=os.getenv("CLICKHOUSE_HOST", "localhost"),
        port=int(os.getenv("CLICKHOUSE_PORT", 0)),
        user=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", ""),
        autogenerate_session_id=False,
        secure=bool(os.getenv("CLICKHOUSE_SECURE", "1").lower() in ("1", "true")),
    )


async def ensure_fear_greed_index_table(client):
    try:
        check_query = """
        SELECT count() FROM system.tables 
        WHERE database = 'serving' AND name = 'fear_greed_index'
        """
        result = await client.query(check_query)
        table_exists = result.result_rows[0][0] > 0

        if not table_exists:
            create_query = """
            CREATE TABLE serving.fear_greed_index
            (
                `timestamp` DateTime64(6),
                `sum_of_prices` Float64,
                `market_momentum` Float64,
                `volatility` Float64,
                `buying_pressure` Float64,
                `capital_flow` Float64,
                `market_strength` Float64,
                `rsi` Float64,
                `fear_greed_index` Float64,
                `sentiment` String
            )
            ENGINE = MergeTree()
            ORDER BY timestamp
            TTL timestamp + INTERVAL 1 YEAR
            """
            await client.command(create_query)
    except Exception as e:
        logger.error(f"Error ensuring fear_greed_index table exists: {e}")
        raise


async def update_fear_greed_index_table(client, df):
    try:
        # Make sure timestamps are datetime objects
        df_to_insert = df.copy()
        if "timestamp" in df_to_insert.columns:
            df_to_insert["timestamp"] = pd.to_datetime(df_to_insert["timestamp"])

        await client.command("TRUNCATE TABLE serving.fear_greed_index")
        await client.insert(
            "serving.fear_greed_index",
            df_to_insert.values.tolist(),
            column_names=df_to_insert.columns.tolist(),
        )
    except Exception as e:
        logger.error(f"Error updating fear_greed_index table: {e}")
        raise


async def fetch_subnet_data_for_blocks(client, blocks):
    try:
        query = """
        SELECT 
            netuid,
            block_number,
            alpha_in,
            alpha_out,
            tao_in,
            price,
            tao_in_emission
        FROM default.dynamic_info_all_subnets
        WHERE block_number IN %(blocks)s
        """
        params = {"blocks": blocks}
        result = await client.query(query, parameters=params)

        if not result.result_rows:
            return {}

        subnets_by_block = {}
        for row in result.result_rows:
            subnet = type("SubnetInfo", (), {})()
            subnet.netuid = row[0]
            subnet.block_number = row[1]
            subnet.alpha_in = row[2]
            subnet.alpha_out = row[3]
            subnet.tao_in = row[4]
            subnet.price = row[5]
            subnet.tao_in_emission = row[6]

            block_num = subnet.block_number
            if block_num not in subnets_by_block:
                subnets_by_block[block_num] = []

            subnets_by_block[block_num].append(subnet)

        return subnets_by_block
    except Exception as e:
        logger.error(f"Error fetching subnet data for blocks: {e}")
        return {}


async def fetch_subnet_volume_data(client, netuids, start_date, end_date):
    try:
        start_datetime = (
            datetime.datetime.fromisoformat(start_date)
            if isinstance(start_date, str)
            else start_date
        )
        end_datetime = (
            datetime.datetime.fromisoformat(end_date)
            if isinstance(end_date, str)
            else end_date
        )

        query = """
        SELECT 
            toStartOfInterval(bi.timestamp, INTERVAL 1 DAY) AS timestamp,
            se.netuid AS netuid,
            sumIf(se.amount_in, se.event_id = 'StakeAdded') - sumIf(se.amount_in, se.event_id = 'StakeRemoved') AS net_volume_tao
        FROM 
            default.staking_events_all_subnets AS se
        INNER JOIN 
            default.block_info AS bi ON se.block_number = bi.block_number
        WHERE
            se.netuid IN %(netuids)s AND
            se.op_type = 'trade' AND
            bi.timestamp BETWEEN %(start)s AND %(end)s
        GROUP BY 
            se.netuid, timestamp
        ORDER BY
            timestamp DESC
        """

        params = {
            "netuids": list(netuids),
            "start": start_datetime,
            "end": end_datetime,
        }

        result = await client.query(query, parameters=params)

        volume_data = []
        for row in result.result_rows:
            timestamp, netuid, net_volume_tao = row
            volume_data.append(
                {
                    "date_str": timestamp.strftime("%Y-%m-%d"),
                    "netuid": netuid,
                    "net_volume_tao": net_volume_tao,
                }
            )

        return volume_data
    except Exception as e:
        logger.error(f"Error fetching volume data: {e}")
        return []


async def fetch_active_netuids(client):
    try:
        query = """
        SELECT netuid
        FROM serving.subnet_identity FINAL
        WHERE is_active = true
        """
        result = await client.query(query)
        return {row[0] for row in result.result_rows}
    except Exception as e:
        logger.error(f"Error fetching active netuids: {e}")
        return set()


async def fetch_current_block_from_clickhouse(client):
    try:
        query = """
        SELECT MAX(block_number) FROM default.dynamic_info_all_subnets
        """
        result = await client.query(query)
        if result.result_rows and result.result_rows[0][0]:
            return result.result_rows[0][0]
        else:
            raise ValueError("Could not determine current block")
    except Exception as e:
        logger.error(f"Error fetching current block: {e}")
        raise


async def fetch_data():
    start_time = time.time()
    logger.info("Starting data collection process")

    start_block = 4_920_351
    hourly_step = 1200
    seconds_per_block = 12
    tao_per_block = 1

    current_date = datetime.datetime.now()

    client = await get_clickhouse_client()

    try:
        current_block = await fetch_current_block_from_clickhouse(client)
        render_start_block = int(os.getenv("RENDER_START_BLOCK_NUMBER", start_block))

        if current_block <= start_block:
            blocks = list(range(0, current_block + 1, hourly_step))
        else:
            blocks = list(
                range(
                    render_start_block,
                    current_block + 1,
                    hourly_step,
                )
            )

        if blocks[-1] != current_block:
            blocks.append(current_block)

        subnets_by_block = await fetch_subnet_data_for_blocks(client, blocks)

        active_netuids_filter = await fetch_active_netuids(client)

        subnet_data = []
        active_netuids = set()

        logger.info(f"Processing {len(blocks)} blocks...")
        for block in blocks:
            subnets = subnets_by_block.get(block, None)
            if not subnets:
                continue

            total_price = 0
            active_subnets = 0
            root_alpha_out = 0
            total_value_with_slippage = 0

            for subnet in subnets:
                try:
                    if subnet.netuid == 0:
                        root_alpha_out = (
                            float(subnet.alpha_out)
                            if hasattr(subnet, "alpha_out")
                            else 0
                        )
                        continue

                    if subnet.netuid not in active_netuids_filter:
                        continue

                    tao_in = float(subnet.tao_in) if hasattr(subnet, "tao_in") else 0
                    alpha_in = (
                        float(subnet.alpha_in) if hasattr(subnet, "alpha_in") else 0
                    )
                    alpha_out = (
                        float(subnet.alpha_out) if hasattr(subnet, "alpha_out") else 0
                    )

                    price_float = float(subnet.price) if hasattr(subnet, "price") else 0

                    value_with_slippage = 0
                    if alpha_in > 0 and tao_in > 0 and alpha_out > 0:
                        value_with_slippage = tao_in - (
                            (tao_in * alpha_in) / (alpha_in + alpha_out)
                        )

                    total_price += price_float
                    total_value_with_slippage += value_with_slippage
                    active_subnets += 1

                    active_netuids.add(subnet.netuid)

                except Exception as e:
                    logger.debug(
                        f"Error processing subnet {subnet.netuid if hasattr(subnet, 'netuid') else 'unknown'}: {e}"
                    )

            seconds_difference = (current_block - block) * seconds_per_block
            days_difference = seconds_difference / 86400
            block_date = current_date - datetime.timedelta(days=days_difference)

            subnet_data.append(
                {
                    "block": block,
                    "date_str": block_date.strftime("%Y-%m-%d"),
                    "timestamp": block_date.date(),
                    "sum_of_prices": total_price,
                    "active_subnets": active_subnets,
                    "root_alpha_out": root_alpha_out,
                }
            )

        df_subnet_raw = pd.DataFrame(subnet_data)
        if df_subnet_raw.empty:
            logger.error("No subnet data found")
            return None

        earliest_date = df_subnet_raw["date_str"].min()
        latest_date = df_subnet_raw["date_str"].max()

        df_subnets = (
            df_subnet_raw.groupby("date_str")
            .agg(
                {
                    "block": "last",
                    "timestamp": "last",
                    "sum_of_prices": "mean",
                    "active_subnets": "mean",
                    "root_alpha_out": "mean",
                }
            )
            .reset_index()
        )

        df_subnets["total_blocks_since_start"] = df_subnets["block"] - start_block
        df_subnets["tao_injected"] = (
            df_subnets["total_blocks_since_start"] * tao_per_block
        )

        tao_reserves_data = []

        reserves_subnets_by_block = subnets_by_block

        logger.info(f"Processing TAO reserves for {len(df_subnets)} days...")
        for idx, row in enumerate(df_subnets.iterrows()):
            _, row_data = row
            date_str = row_data["date_str"]
            last_block = row_data["block"]
            subnets = reserves_subnets_by_block.get(last_block, None)

            if subnets:
                total_tao_in = 0
                for subnet in subnets:
                    try:
                        if subnet.netuid == 0:
                            continue
                        if subnet.netuid not in active_netuids_filter:
                            continue
                        tao_in = (
                            float(subnet.tao_in) if hasattr(subnet, "tao_in") else 0
                        )
                        total_tao_in += tao_in
                    except Exception as e:
                        logger.debug(f"Error processing TAO reserves for subnet: {e}")
                tao_reserves_data.append(
                    {"date_str": date_str, "tao_reserves": total_tao_in}
                )
            else:
                tao_reserves_data.append({"date_str": date_str, "tao_reserves": 0})

        df_tao_reserves = pd.DataFrame(tao_reserves_data)
        df_subnets = pd.merge(df_subnets, df_tao_reserves, on="date_str", how="left")

        try:
            volume_data = await fetch_subnet_volume_data(
                client, active_netuids, earliest_date, latest_date
            )

            df_volume = pd.DataFrame(volume_data) if volume_data else pd.DataFrame()

            df_merged = df_subnets.copy()

            if not df_volume.empty:
                volume_agg = (
                    df_volume.groupby("date_str")["net_volume_tao"].sum().reset_index()
                )
                df_merged = pd.merge(df_merged, volume_agg, on="date_str", how="left")
            else:
                df_merged["net_volume_tao"] = 0

            df_merged = df_merged.sort_values("date_str")
            elapsed_time = time.time() - start_time
            logger.info(f"Data collection completed in {elapsed_time:.2f} seconds")
            return df_merged

        except Exception as e:
            logger.error(f"Error processing volume data: {e}")
            elapsed_time = time.time() - start_time
            logger.info(
                f"Data collection partially completed in {elapsed_time:.2f} seconds"
            )
            return df_subnets

    finally:
        await client.close()


def market_momentum(df):
    roc_5d = df["sum_of_prices"].pct_change(5).fillna(0) * 100
    roc_21d = df["sum_of_prices"].pct_change(21).fillna(0) * 100
    blend = 0.7 * roc_5d + 0.3 * roc_21d
    upper = blend.rolling(30, min_periods=7).quantile(0.90).fillna(5)
    lower = blend.rolling(30, min_periods=7).quantile(0.10).fillna(-5)
    range_factor = (upper - lower).clip(lower=0.3)
    norm = 50 + ((blend - (lower + upper) / 2) / range_factor) * 50
    return norm.clip(0, 100).fillna(50)


def volatility(df):
    price_trend = df["sum_of_prices"].pct_change(10).fillna(0)
    high = df["sum_of_prices"].rolling(10).max()
    low = df["sum_of_prices"].rolling(10).min()
    prev_close = df["sum_of_prices"].shift(1)
    range_vol = (high - low) / prev_close
    range_vol = range_vol.rolling(14, min_periods=5).mean() * 100
    direction_factor = 1 - (price_trend.clip(-0.2, 0.2) + 0.2) / 0.4
    combined_signal = 50 - (range_vol * direction_factor * 5)
    upper = combined_signal.rolling(30, min_periods=7).quantile(0.95).fillna(75)
    lower = combined_signal.rolling(30, min_periods=7).quantile(0.05).fillna(25)
    range_factor = (upper - lower).clip(lower=10)
    norm = ((combined_signal - lower) / range_factor) * 100
    return norm.clip(0, 100).fillna(50)


def buying_pressure(df):
    if "net_volume_tao" not in df.columns:
        return pd.Series(50, index=df.index)
    volume = df["net_volume_tao"].fillna(0)
    cum_vol = volume.cumsum()
    vol_ema_fast = cum_vol.ewm(span=7, min_periods=3).mean()
    vol_ema_slow = cum_vol.ewm(span=21, min_periods=7).mean()
    vol_trend = ((vol_ema_fast / vol_ema_slow) - 1) * 100
    vol_mean = vol_trend.rolling(20, min_periods=5).mean()
    vol_std = vol_trend.rolling(20, min_periods=5).std().clip(lower=0.001)
    vol_z = (vol_trend - vol_mean) / vol_std
    norm = 50 + (vol_z * 15)
    return norm.clip(0, 100).fillna(50)


def capital_flow(df):
    if "tao_reserves" not in df.columns or "tao_injected" not in df.columns:
        return pd.Series(50, index=df.index)
    reserves_to_injected_ratio = (
        df["tao_reserves"] / df["tao_injected"].clip(lower=1)
    ) * 50
    res_trend = df["tao_reserves"].pct_change(3).fillna(0)
    inj_trend = df["tao_injected"].pct_change(3).fillna(0)
    divergence = res_trend - inj_trend
    signal = 0.4 * reserves_to_injected_ratio.clip(0, 100) + 0.6 * (
        50 + divergence * 1000
    )
    smooth = signal.ewm(span=5, min_periods=2).mean()
    return smooth.clip(0, 100).fillna(50)


def market_strength(df):
    price = df["sum_of_prices"]
    sma50 = price.rolling(
        window=min(50, len(price) // 2), min_periods=min(10, len(price) // 4)
    ).mean()
    price_strength = 50 * (1 + (price / sma50 - 1) * 5).clip(0, 2)
    if "active_subnets" in df.columns:
        subnets = df["active_subnets"]
        subnets_mean = subnets.rolling(30, min_periods=5).mean()
        subnets_std = subnets.rolling(30, min_periods=5).std()
        z_score = (subnets - subnets_mean) / subnets_std.clip(lower=0.1)
        breadth = (50 + z_score * 10).clip(0, 100)
        strength = 0.7 * price_strength + 0.3 * breadth
    else:
        strength = price_strength
    smooth = strength.ewm(span=7, min_periods=3).mean()
    return smooth.clip(0, 100).fillna(50)


def rsi(df, window=14):
    delta = df["sum_of_prices"].diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.ewm(span=window, min_periods=window // 2).mean()
    avg_loss = loss.ewm(span=window, min_periods=window // 2).mean()
    rs = avg_gain / avg_loss.replace(0, 1e-5)
    rsi_val = 100 - (100 / (1 + rs))
    return rsi_val.clip(0, 100).fillna(50)


def classify_fear_greed(value):
    if value >= 75:
        return "Extreme Greed"
    elif value >= 55:
        return "Greed"
    elif value >= 45:
        return "Neutral"
    elif value >= 25:
        return "Fear"
    else:
        return "Extreme Fear"


def fear_greed_index(df):
    weights = {
        "market_momentum": 0.181,
        "volatility": 0.180,
        "buying_pressure": 0.138,
        "capital_flow": 0.174,
        "market_strength": 0.179,
        "rsi": 0.147,
    }

    fg_index = sum(df[metric] * weight for metric, weight in weights.items())
    fg_smooth = fg_index.ewm(span=3, min_periods=1).mean()
    fg_class = fg_smooth.apply(classify_fear_greed)

    if len(fg_smooth) > 0:
        current_value = fg_smooth.iloc[-1]
        current_sentiment = fg_class.iloc[-1]
        logger.info(
            f"Current Fear & Greed Index: {current_value:.1f} - {current_sentiment}"
        )

    return fg_smooth, fg_class


async def run():
    start_time = time.time()
    logger.info("Starting Fear & Greed Index calculation")

    raw_data = await fetch_data()
    if raw_data is None:
        logger.error("Failed to fetch raw data")
        return None

    metrics = pd.DataFrame(
        {
            "timestamp": pd.to_datetime(raw_data["timestamp"]),
            "sum_of_prices": raw_data["sum_of_prices"],
        }
    )

    for name, func in [
        ("market_momentum", market_momentum),
        ("volatility", volatility),
        ("buying_pressure", buying_pressure),
        ("capital_flow", capital_flow),
        ("market_strength", market_strength),
        ("rsi", rsi),
    ]:
        metrics[name] = func(raw_data)

    metrics["fear_greed_index"], metrics["sentiment"] = fear_greed_index(metrics)

    elapsed_time = time.time() - start_time
    logger.info(
        f"Fear & Greed Index calculation completed in {elapsed_time:.2f} seconds"
    )

    # Update the serving.fear_greed_index table
    client = await get_clickhouse_client()
    try:
        await ensure_fear_greed_index_table(client)
        await update_fear_greed_index_table(client, metrics)
    finally:
        await client.close()

    return metrics


if __name__ == "__main__":
    try:
        result_df = uvloop.run(run())
        if result_df is not None:
            logger.info(
                f"Generated Fear & Greed Index with {len(result_df)} data points"
            )
            print(result_df.head())
    except Exception as e:
        logger.exception(f"Error in main execution: {e}")
