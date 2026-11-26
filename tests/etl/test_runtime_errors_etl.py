"""Row building and runtime selection for etl.python.runtime_errors_etl."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from etl.python.runtime_errors_etl import fetch_runtime_errors, runtime_error_rows


def pallet(index: int, name: str, errors):
    # Pallets and error variants are scalecodec objects whose decoded dict is `.value`
    return SimpleNamespace(
        value={"index": index},
        name=name,
        errors=None if errors is None else [SimpleNamespace(value=e) for e in errors],
    )


PALLETS = [
    pallet(0, "System", None),
    pallet(
        28,
        "Swap",
        [
            {
                "name": "FeeRateTooHigh",
                "index": 0,
                "fields": [],
                "docs": ["The fee rate is too high"],
            },
            {
                "name": "PriceLimitExceeded",
                "index": 3,
                "fields": [],
                "docs": [" The operation would", "exceed the price limit. "],
            },
        ],
    ),
]


def test_runtime_error_rows_flattens_every_pallet_variant():
    assert runtime_error_rows(391, PALLETS) == [
        {
            "spec_version": 391,
            "pallet_index": 28,
            "pallet": "Swap",
            "error_index": 0,
            "error": "FeeRateTooHigh",
            "description": "The fee rate is too high",
        },
        {
            "spec_version": 391,
            "pallet_index": 28,
            "pallet": "Swap",
            "error_index": 3,
            "error": "PriceLimitExceeded",
            "description": "The operation would exceed the price limit.",
        },
    ]


def substrate(block_hash, runtime_version):
    return SimpleNamespace(
        get_block_hash=AsyncMock(return_value=block_hash),
        init_runtime=AsyncMock(
            return_value=SimpleNamespace(
                runtime_version=runtime_version,
                metadata=SimpleNamespace(pallets=PALLETS),
            )
        ),
    )


@pytest.mark.asyncio
async def test_reads_the_metadata_of_the_block_after_the_upgrade():
    chain = substrate("0xabc", 391)
    rows = await fetch_runtime_errors(chain, 7_800_000, 391)
    chain.get_block_hash.assert_awaited_once_with(7_800_001)
    chain.init_runtime.assert_awaited_once_with(block_hash="0xabc")
    assert [r["error"] for r in rows] == ["FeeRateTooHigh", "PriceLimitExceeded"]


@pytest.mark.asyncio
async def test_defers_an_upgrade_at_the_chain_head():
    assert await fetch_runtime_errors(substrate(None, 391), 9_400_000, 484) is None


@pytest.mark.asyncio
async def test_skips_a_block_that_reports_another_spec():
    assert await fetch_runtime_errors(substrate("0xabc", 390), 7_800_000, 391) is None
