"""
ETL: fetch SubtensorModule pallet errors from chain, shorten descriptions via Groq,
truncate + insert into ClickHouse raw.subtensor_errors.

Run from taoapp repo root:
  python -m etl.python.subtensor_errors_etl

Env:
  CLICKHOUSE_* — ClickHouse connection (see etl.python.utils.utils)
  GROQ_API_KEY — required for LLM-shortened descriptions; if unset, raw chain docs are used (warning logged)
  GROQ_MODEL — optional, default openai/gpt-oss-120b
  RPC_ENDPOINT — optional, default wss://lite.sub.latent.to:443
"""

import asyncio
import json
import os
import re
from typing import Any

import clickhouse_connect.driver
import pandas as pd
import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from openai import OpenAI

from etl.python.utils.utils import clickhouse_conn, insert_df_to_clickhouse, logger

TABLE_NAME = "raw.subtensor_errors"
DEFAULT_WS_URL = os.environ.get("RPC_ENDPOINT", "wss://lite.sub.latent.to:443")
DEFAULT_PALLET = "SubtensorModule"
SS58_FORMAT = 42
CHAIN_NAME = "Bittensor"
DEFAULT_GROQ_MODEL = os.environ.get("GROQ_MODEL", "openai/gpt-oss-120b")


def _normalize_description(doc: str) -> str:
    return re.sub(r"\s+", " ", doc or "").strip()


async def fetch_pallet_errors(ws_url: str, pallet_name: str) -> list[dict[str, Any]]:
    """Pull metadata errors for one pallet in enum order."""
    async with AsyncSubstrateInterface(
        ws_url, ss58_format=SS58_FORMAT, chain_name=CHAIN_NAME
    ) as substrate:
        errors = await substrate.get_metadata_errors()
    pallet_errors = [e for e in errors if e.get("module_name") == pallet_name]
    if not pallet_errors:
        mods = sorted({e.get("module_name") for e in errors if e.get("module_name")})
        raise RuntimeError(
            f"No errors for pallet {pallet_name!r}. Sample modules: {mods[:25]}"
        )
    rows: list[dict[str, Any]] = []
    for idx, entry in enumerate(pallet_errors):
        name = entry.get("error_name") or ""
        raw = _normalize_description(entry.get("documentation") or "")
        rows.append({"index": idx, "error": name, "raw_description": raw})
    return rows


def _strip_json_fence(text: str) -> str:
    t = text.strip()
    if t.startswith("```"):
        t = re.sub(r"^```(?:json)?\s*", "", t)
        t = re.sub(r"\s*```$", "", t)
    return t.strip()


def concise_descriptions_via_llm(
    rows: list[dict[str, Any]],
    *,
    api_key: str,
    model: str,
    batch_size: int = 45,
) -> list[str]:
    """Ask Groq (OpenAI-compatible) for one concise line per error, same order as rows."""
    client = OpenAI(api_key=api_key, base_url="https://api.groq.com/openai/v1")
    out: list[str] = []

    for start in range(0, len(rows), batch_size):
        chunk = rows[start : start + batch_size]
        payload = [
            {
                "index": r["index"],
                "error": r["error"],
                "raw": r["raw_description"],
            }
            for r in chunk
        ]
        user_msg = (
            "Each object has index, error (Rust variant name), and raw (on-chain docs).\n"
            'Return a JSON object with exactly one key "descriptions" whose value is an array '
            "of strings — one short, user-facing sentence per object, same order as the input. "
            "Target mobile wallet UI: plain English, no markdown, about one line (max ~140 characters each).\n\n"
            f"Input:\n{json.dumps(payload, ensure_ascii=False)}"
        )
        completion = client.chat.completions.create(
            model=model,
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You shorten Substrate/Subtensor blockchain error text for end users. "
                        "When shortening, treat 'coldkey' and 'hotkey' each as single compound words "
                        "(never split with spaces or special characters). For example, use 'hotkey' not "
                        "'hot key' or 'hot*key'. Respond with valid JSON only."
                    ),
                },
                {"role": "user", "content": user_msg},
            ],
            temperature=0.2,
        )
        text = completion.choices[0].message.content
        if not text:
            raise RuntimeError("Empty LLM response")
        parsed = json.loads(_strip_json_fence(text))
        if isinstance(parsed, dict) and "descriptions" in parsed:
            part = parsed["descriptions"]
        elif isinstance(parsed, list):
            part = parsed
        else:
            raise RuntimeError(f"Unexpected LLM JSON shape: {type(parsed)}")
        if not isinstance(part, list) or len(part) != len(chunk):
            raise RuntimeError(
                f"LLM returned {len(part) if isinstance(part, list) else 'non-list'} "
                f"strings, expected {len(chunk)}"
            )
        for s in part:
            out.append(str(s).strip())
    return out


async def ensure_table(client: clickhouse_connect.driver.AsyncClient) -> None:
    await client.command(
        f"""
        CREATE TABLE IF NOT EXISTS {TABLE_NAME}
        (
            `index` UInt16,
            error String,
            description String
        )
        ENGINE = MergeTree
        ORDER BY (`index`)
        """
    )


async def truncate_and_insert(
    client: clickhouse_connect.driver.AsyncClient, df: pd.DataFrame
) -> None:
    await ensure_table(client)
    await client.command(f"TRUNCATE TABLE IF EXISTS {TABLE_NAME}")
    await insert_df_to_clickhouse(client, TABLE_NAME, df)
    logger.info(f"Inserted {len(df)} rows into {TABLE_NAME}")


async def async_main() -> int:
    ws_url = DEFAULT_WS_URL
    pallet = DEFAULT_PALLET
    groq_model = DEFAULT_GROQ_MODEL

    logger.info(f"Fetching metadata from {ws_url!r} pallet={pallet!r}…")
    rows = await fetch_pallet_errors(ws_url, pallet)
    logger.info(f"Fetched {len(rows)} errors")

    api_key = os.getenv("GROQ_API_KEY")
    if api_key:
        logger.info(f"Shortening descriptions with Groq model {groq_model!r}…")
        descriptions = await asyncio.to_thread(
            concise_descriptions_via_llm,
            rows,
            api_key=api_key,
            model=groq_model,
        )
    else:
        logger.warning(
            "GROQ_API_KEY not set; using normalized chain documentation as description (not LLM-shortened)."
        )
        descriptions = [r["raw_description"] for r in rows]

    df = pd.DataFrame(
        {
            "index": [r["index"] for r in rows],
            "error": [r["error"] for r in rows],
            "description": descriptions,
        }
    )

    async with clickhouse_conn() as client:
        await truncate_and_insert(client, df)

    return 0


def main() -> int:
    return uvloop.run(async_main())


if __name__ == "__main__":
    raise SystemExit(main())
