import logging

import pytest

from api.utils import ALERT_LOG_MESSAGE
from tests.conftest import FakeQueryResult


@pytest.mark.asyncio
async def test_subnet_screener(test_app_factory, caplog):
    """Test the subnet screener endpoint."""
    # Preps
    route = "/api/beta/subnet_screener"
    wrong_data = {
        # wrong data in `gini_coeff_top_100`
        "netuid": 115,
        "subnet_name": "Cognify",
        "price": 8.999849999,
        "alpha_in": 0.333338889,
        "alpha_out": 0.666661111,
        "tao_in": 3.0,
        "alpha_circ": 0.666661111,
        "total_alpha_staked": 0.666661111,
        "alpha_issued": 1.0,
        "alpha_burned": 0.1,
        "adr": 1.25,
        "liquidation_price": 0.08,
        "market_cap_tao": 8.999849999,
        "circulating_market_cap_tao": 5.999849999,
        "total_market_cap_tao": 8.999849999,
        "fdv_tao": 188996849.979,
        "emission_pct": 0.0,
        "alpha_emitted_pct": 4.7619047619047615e-06,
        "buy_volume_tao_1d": 1.99995,
        "sell_volume_tao_1d": 0.0,
        "total_volume_tao_1d": 1.99995,
        "price_1h_pct_change": 0.0,
        "price_1d_pct_change": 0.0,
        "price_7d_pct_change": 0.0,
        "price_1m_pct_change": 0.0,
        "buy_volume_pct_change": 0.0,
        "sell_volume_pct_change": 0.0,
        "total_volume_pct_change": 0.0,
        "root_prop": 0.9999989934967707,
        "alpha_prop": 1.0065032292623655e-06,
        "owner_emission": 0.18,
        "validator_emission": 0.41,
        "miner_emission": 0.41,
        "root_share": 0.40999958733367597,
        "validator_share_after_root": 4.1266632403e-07,
        "root_capped": False,
        "created_via_lease": False,
        "net_volume_tao_1h": 1.99995,
        "net_volume_tao_24h": 1.99995,
        "net_volume_tao_7d": 1.99995,
        "realized_pnl_tao": 0.0,
        "unrealized_pnl_tao": 3.999899999166689,
        "ath_60d": 8.999849999,
        "atl_60d": 1.0,
        "gini_coeff_top_100": float("-inf"),
        "hhi": 1.0,
        "github_repo": "",
        "subnet_contact": "",
        "subnet_url": "",
        "subnet_website": "",
        "discord": "",
        "additional": "",
        "description": "",
        "logo_url": "",
        "category": "",
        "tags": [],
        "owner_coldkey": "5H3nQjrwCKZGFuvP4iCQjs1sd5ge4JN9zu5kiD1WrSr2StpV",
        "owner_hotkey": "5EhTo9AXu6JCK2voyEz2ftwFq9cmYR1ACj8qobD67MGZKgTV",
        "symbol": "Ѕ",
    }
    correct_data = {
        "netuid": 115,
        "subnet_name": "Cognify",
        "price": 8.999849999,
        "alpha_in": 0.333338889,
        "alpha_out": 0.666661111,
        "tao_in": 3.0,
        "alpha_circ": 0.666661111,
        "total_alpha_staked": 0.666661111,
        "alpha_issued": 1.0,
        "alpha_burned": 0.1,
        "adr": 1.25,
        "liquidation_price": 0.08,
        "market_cap_tao": 8.999849999,
        "circulating_market_cap_tao": 5.999849999,
        "total_market_cap_tao": 8.999849999,
        "fdv_tao": 188996849.979,
        "emission_pct": 0.0,
        "alpha_emitted_pct": 4.7619047619047615e-06,
        "buy_volume_tao_1d": 1.99995,
        "sell_volume_tao_1d": 0.0,
        "total_volume_tao_1d": 1.99995,
        "price_1h_pct_change": 0.0,
        "price_1d_pct_change": 0.0,
        "price_7d_pct_change": 0.0,
        "price_1m_pct_change": 0.0,
        "buy_volume_pct_change": 0.0,
        "sell_volume_pct_change": 0.0,
        "total_volume_pct_change": 0.0,
        "root_prop": 0.9999989934967707,
        "alpha_prop": 1.0065032292623655e-06,
        "owner_emission": 0.18,
        "validator_emission": 0.41,
        "miner_emission": 0.41,
        "root_share": 0.40999958733367597,
        "validator_share_after_root": 4.1266632403e-07,
        "root_capped": False,
        "created_via_lease": False,
        "net_volume_tao_1h": 1.99995,
        "net_volume_tao_24h": 1.99995,
        "net_volume_tao_7d": 1.99995,
        "realized_pnl_tao": 0.0,
        "unrealized_pnl_tao": 3.999899999166689,
        "ath_60d": 8.999849999,
        "atl_60d": 1.0,
        "gini_coeff_top_100": 0.0,
        "hhi": 1.0,
        "github_repo": "",
        "subnet_contact": "",
        "subnet_url": "",
        "subnet_website": "",
        "discord": "",
        "additional": "",
        "description": "",
        "logo_url": "",
        "category": "",
        "tags": [],
        "owner_coldkey": "5H3nQjrwCKZGFuvP4iCQjs1sd5ge4JN9zu5kiD1WrSr2StpV",
        "owner_hotkey": "5EhTo9AXu6JCK2voyEz2ftwFq9cmYR1ACj8qobD67MGZKgTV",
        "symbol": "Ѕ",
    }
    test_response = FakeQueryResult(named_results=[wrong_data, correct_data])
    test_app = test_app_factory([test_response])

    logger = logging.getLogger("taoapp-api")
    logger.propagate = True

    # Call
    with caplog.at_level("ERROR", logger="taoapp-api"):
        response = test_app.get(route)

    # Asserts
    assert response.status_code == 200
    assert response.json() == [correct_data]

    assert ALERT_LOG_MESSAGE in caplog.text
    assert route in caplog.text
    assert str(wrong_data) in caplog.text
