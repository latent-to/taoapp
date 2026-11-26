"""GET /api/beta/chain/runtime-errors names the runtime that executed a block."""

from tests.conftest import FakeQueryResult

SWAP_ROWS = [
    (7, "SubtensorModule", 84, "SlippageTooHigh", "Slippage is too high."),
    (
        28,
        "Swap",
        3,
        "PriceLimitExceeded",
        "The operation would exceed the price limit.",
    ),
]


def test_returns_the_errors_of_the_blocks_runtime(test_app_factory):
    app = test_app_factory(
        [
            FakeQueryResult(result_rows=[(391,)]),
            FakeQueryResult(result_rows=SWAP_ROWS),
        ]
    )
    response = app.get("/api/beta/chain/runtime-errors", params={"block": 7817400})
    assert response.status_code == 200
    assert response.json() == {
        "spec_version": 391,
        "errors": [
            {
                "pallet_index": 7,
                "pallet": "SubtensorModule",
                "error_index": 84,
                "error": "SlippageTooHigh",
                "description": "Slippage is too high.",
            },
            {
                "pallet_index": 28,
                "pallet": "Swap",
                "error_index": 3,
                "error": "PriceLimitExceeded",
                "description": "The operation would exceed the price limit.",
            },
        ],
    }


def test_404_before_the_first_recorded_runtime(test_app_factory):
    app = test_app_factory([FakeQueryResult(result_rows=[])])
    response = app.get("/api/beta/chain/runtime-errors", params={"block": 1})
    assert response.status_code == 404


def test_404_when_the_runtime_has_no_errors_recorded_yet(test_app_factory):
    app = test_app_factory(
        [FakeQueryResult(result_rows=[(484,)]), FakeQueryResult(result_rows=[])]
    )
    response = app.get("/api/beta/chain/runtime-errors", params={"block": 9_400_000})
    assert response.status_code == 404


def test_block_is_required(test_app_factory):
    app = test_app_factory([])
    assert app.get("/api/beta/chain/runtime-errors").status_code == 422
