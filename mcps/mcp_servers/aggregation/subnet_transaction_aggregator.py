"""
Fixed Subnet Transaction Aggregation Module
Corrects volume calculation logic and adds proper MCP tool description
"""

from typing import Any, Optional
from collections import defaultdict
from datetime import datetime
import statistics


class SubnetTransactionAggregator:
    """Handles aggregation of subnet trading data to prevent context overflow"""

    def __init__(self):
        self.default_start_date = "2025-02-14T00:00:00"  # dTAO launch date - HARDCODED
        self.max_individual_transactions = 50  # Threshold for aggregation

    def should_aggregate(
        self, total_transactions: int, aggregate: Optional[bool] = None
    ) -> bool:
        """Determine if aggregation should be applied to prevent context overflow"""
        if aggregate is None:
            return total_transactions > self.max_individual_transactions
        return aggregate

    def aggregate_subnet_transactions(
        self,
        transactions: list[dict],
        netuid: int,
        total_count: int,
        coldkey_filter: Optional[str] = None,
    ) -> dict[str, Any]:
        """
        Aggregate subnet transactions into comprehensive analytics
        Primary goal: Prevent context window blow-up while maintaining analytical value

        FIXED: Proper volume calculation logic for buy/sell operations
        """

        # Initialize analytics structures
        trading_analytics = {
            "buy_transactions": 0,
            "sell_transactions": 0,
            "total_tao_volume": 0,  # Total TAO that changed hands (both directions)
            "total_alpha_volume": 0,  # Total Alpha that changed hands (both directions)
            "buy_volume_tao": 0,  # TAO spent on purchases
            "sell_volume_tao": 0,  # TAO received from sales
            "buy_volume_alpha": 0,  # Alpha purchased
            "sell_volume_alpha": 0,  # Alpha sold
            "unique_traders": set(),
            "unique_validators": set(),
            "price_analytics": {
                "min_price": float("inf"),
                "max_price": 0,
                "avg_price": 0,
                "price_volatility": 0,
                "all_prices": [],
            },
            "volume_analytics": {
                "largest_trade_tao": 0,
                "smallest_trade_tao": float("inf"),
                "avg_trade_size_tao": 0,
                "median_trade_size_tao": 0,
                "trade_sizes": [],
            },
        }

        # Time-based analytics (daily aggregation)
        daily_analytics = defaultdict(
            lambda: {
                "transactions": 0,
                "buy_volume_tao": 0,  # TAO spent buying Alpha
                "sell_volume_tao": 0,  # TAO received selling Alpha
                "buy_volume_alpha": 0,  # Alpha purchased
                "sell_volume_alpha": 0,  # Alpha sold
                "unique_traders": set(),
                "unique_validators": set(),
                "price_range": {"min": float("inf"), "max": 0},
                "avg_price": 0,
                "total_prices": [],
                "buy_transactions": 0,
                "sell_transactions": 0,
            }
        )

        # Validator analytics
        validator_analytics = defaultdict(
            lambda: {
                "total_transactions": 0,
                "buy_transactions": 0,
                "sell_transactions": 0,
                "total_volume_tao": 0,  # Total TAO volume through this validator
                "unique_traders": set(),
                "avg_trade_size": 0,
                "price_range": {"min": float("inf"), "max": 0},
            }
        )

        # Trader analytics (if specific coldkey provided)
        trader_analytics = {}
        if coldkey_filter:
            trader_analytics = {
                "total_transactions": 0,
                "buy_transactions": 0,
                "sell_transactions": 0,
                "total_tao_invested": 0,
                "total_tao_received": 0,
                "total_alpha_bought": 0,
                "total_alpha_sold": 0,
                "avg_buy_price": 0,
                "avg_sell_price": 0,
                "trading_days": set(),
                "validators_used": set(),
            }

        # Process each transaction
        for transaction in transactions:
            self._process_transaction(
                transaction,
                trading_analytics,
                daily_analytics,
                validator_analytics,
                trader_analytics,
                coldkey_filter,
            )

        # Calculate derived metrics
        self._calculate_derived_metrics(
            trading_analytics, daily_analytics, validator_analytics, trader_analytics
        )

        # Clean up data structures
        self._cleanup_data_structures(
            trading_analytics, daily_analytics, validator_analytics
        )

        return self._build_aggregated_response(
            trading_analytics,
            daily_analytics,
            validator_analytics,
            trader_analytics,
            transactions,
            netuid,
            total_count,
            coldkey_filter,
        )

    def _process_transaction(
        self,
        transaction: dict,
        trading_analytics: dict,
        daily_analytics: dict,
        validator_analytics: dict,
        trader_analytics: dict,
        coldkey_filter: Optional[str],
    ):
        """Process individual transaction and update all analytics"""

        event_type = transaction.get("event_id", "")
        amount_in = transaction.get("amount_in", 0)
        amount_out = transaction.get("amount_out", 0)
        price = transaction.get("price", 0)
        timestamp = transaction.get("timestamp", "")
        coldkey = transaction.get("coldkey", "")
        validator = transaction.get("hotkey", "")

        # Parse timestamp
        try:
            dt = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
            date_key = dt.strftime("%Y-%m-%d")
        except:
            date_key = timestamp[:10]

        # Update trading analytics
        trading_analytics["unique_traders"].add(coldkey)
        trading_analytics["unique_validators"].add(validator)

        # Price analytics
        if price > 0:
            trading_analytics["price_analytics"]["all_prices"].append(price)
            trading_analytics["price_analytics"]["min_price"] = min(
                trading_analytics["price_analytics"]["min_price"], price
            )
            trading_analytics["price_analytics"]["max_price"] = max(
                trading_analytics["price_analytics"]["max_price"], price
            )

        # Daily analytics
        daily_analytics[date_key]["transactions"] += 1
        daily_analytics[date_key]["unique_traders"].add(coldkey)
        daily_analytics[date_key]["unique_validators"].add(validator)
        if price > 0:
            daily_analytics[date_key]["total_prices"].append(price)
            daily_analytics[date_key]["price_range"]["min"] = min(
                daily_analytics[date_key]["price_range"]["min"], price
            )
            daily_analytics[date_key]["price_range"]["max"] = max(
                daily_analytics[date_key]["price_range"]["max"], price
            )

        # Validator analytics
        validator_analytics[validator]["total_transactions"] += 1
        validator_analytics[validator]["unique_traders"].add(coldkey)
        if price > 0:
            validator_analytics[validator]["price_range"]["min"] = min(
                validator_analytics[validator]["price_range"]["min"], price
            )
            validator_analytics[validator]["price_range"]["max"] = max(
                validator_analytics[validator]["price_range"]["max"], price
            )

        # FIXED: Process buy/sell transactions with correct volume logic
        if "Added" in event_type:  # StakeAdded = Buy Alpha with TAO
            self._process_buy_transaction(
                amount_in,
                amount_out,
                price,
                date_key,
                validator,
                trading_analytics,
                daily_analytics,
                validator_analytics,
                trader_analytics,
                coldkey,
                coldkey_filter,
            )
        elif "Removed" in event_type:  # StakeRemoved = Sell Alpha for TAO
            self._process_sell_transaction(
                amount_in,
                amount_out,
                price,
                date_key,
                validator,
                trading_analytics,
                daily_analytics,
                validator_analytics,
                trader_analytics,
                coldkey,
                coldkey_filter,
            )

        # Trader-specific analytics
        if coldkey_filter and coldkey == coldkey_filter:
            trader_analytics["total_transactions"] += 1
            trader_analytics["trading_days"].add(date_key)
            trader_analytics["validators_used"].add(validator)

    def _process_buy_transaction(
        self,
        amount_in: float,
        amount_out: float,
        price: float,
        date_key: str,
        validator: str,
        trading_analytics: dict,
        daily_analytics: dict,
        validator_analytics: dict,
        trader_analytics: dict,
        coldkey: str,
        coldkey_filter: Optional[str],
    ):
        """
        FIXED: Process buy transaction analytics
        StakeAdded: amount_in = TAO spent, amount_out = Alpha received
        """
        tao_spent = amount_in
        alpha_received = amount_out

        # Trading analytics
        trading_analytics["buy_transactions"] += 1
        trading_analytics["buy_volume_tao"] += tao_spent
        trading_analytics["buy_volume_alpha"] += alpha_received
        trading_analytics["total_tao_volume"] += tao_spent  # Add to total volume
        trading_analytics["total_alpha_volume"] += alpha_received

        # Track trade size (in TAO terms)
        trading_analytics["volume_analytics"]["trade_sizes"].append(tao_spent)
        trading_analytics["volume_analytics"]["largest_trade_tao"] = max(
            trading_analytics["volume_analytics"]["largest_trade_tao"], tao_spent
        )
        trading_analytics["volume_analytics"]["smallest_trade_tao"] = min(
            trading_analytics["volume_analytics"]["smallest_trade_tao"], tao_spent
        )

        # Daily analytics
        daily_analytics[date_key]["buy_transactions"] += 1
        daily_analytics[date_key]["buy_volume_tao"] += tao_spent
        daily_analytics[date_key]["buy_volume_alpha"] += alpha_received

        # Validator analytics
        validator_analytics[validator]["buy_transactions"] += 1
        validator_analytics[validator]["total_volume_tao"] += tao_spent

        # Trader analytics
        if coldkey_filter and coldkey == coldkey_filter:
            trader_analytics["buy_transactions"] += 1
            trader_analytics["total_tao_invested"] += tao_spent
            trader_analytics["total_alpha_bought"] += alpha_received

    def _process_sell_transaction(
        self,
        amount_in: float,
        amount_out: float,
        price: float,
        date_key: str,
        validator: str,
        trading_analytics: dict,
        daily_analytics: dict,
        validator_analytics: dict,
        trader_analytics: dict,
        coldkey: str,
        coldkey_filter: Optional[str],
    ):
        """
        FIXED: Process sell transaction analytics
        StakeRemoved: amount_in = Alpha sold, amount_out = TAO received
        """
        alpha_sold = amount_in
        tao_received = amount_out

        # Trading analytics
        trading_analytics["sell_transactions"] += 1
        trading_analytics["sell_volume_tao"] += tao_received
        trading_analytics["sell_volume_alpha"] += alpha_sold
        trading_analytics["total_tao_volume"] += tao_received  # Add to total volume
        trading_analytics["total_alpha_volume"] += alpha_sold

        # Track trade size (in TAO terms)
        trading_analytics["volume_analytics"]["trade_sizes"].append(tao_received)
        trading_analytics["volume_analytics"]["largest_trade_tao"] = max(
            trading_analytics["volume_analytics"]["largest_trade_tao"], tao_received
        )
        trading_analytics["volume_analytics"]["smallest_trade_tao"] = min(
            trading_analytics["volume_analytics"]["smallest_trade_tao"], tao_received
        )

        # Daily analytics
        daily_analytics[date_key]["sell_transactions"] += 1
        daily_analytics[date_key]["sell_volume_tao"] += tao_received
        daily_analytics[date_key]["sell_volume_alpha"] += alpha_sold

        # Validator analytics
        validator_analytics[validator]["sell_transactions"] += 1
        validator_analytics[validator]["total_volume_tao"] += tao_received

        # Trader analytics
        if coldkey_filter and coldkey == coldkey_filter:
            trader_analytics["sell_transactions"] += 1
            trader_analytics["total_tao_received"] += tao_received
            trader_analytics["total_alpha_sold"] += alpha_sold

    def _calculate_derived_metrics(
        self,
        trading_analytics: dict,
        daily_analytics: dict,
        validator_analytics: dict,
        trader_analytics: dict,
    ):
        """Calculate derived metrics after processing all transactions"""

        # Price analytics
        prices = trading_analytics["price_analytics"]["all_prices"]
        if prices:
            trading_analytics["price_analytics"]["avg_price"] = sum(prices) / len(
                prices
            )
            if len(prices) > 1:
                trading_analytics["price_analytics"]["price_volatility"] = (
                    statistics.stdev(prices) / statistics.mean(prices)
                )

        # Volume analytics
        trade_sizes = trading_analytics["volume_analytics"]["trade_sizes"]
        if trade_sizes:
            trading_analytics["volume_analytics"]["avg_trade_size_tao"] = sum(
                trade_sizes
            ) / len(trade_sizes)
            trading_analytics["volume_analytics"]["median_trade_size_tao"] = (
                statistics.median(trade_sizes)
            )

        # Daily analytics averages
        for date_key, day_data in daily_analytics.items():
            if day_data["total_prices"]:
                day_data["avg_price"] = sum(day_data["total_prices"]) / len(
                    day_data["total_prices"]
                )

        # Validator analytics averages
        for validator, val_data in validator_analytics.items():
            if val_data["total_transactions"] > 0:
                val_data["avg_trade_size"] = (
                    val_data["total_volume_tao"] / val_data["total_transactions"]
                )

        # Trader analytics averages
        if trader_analytics and trader_analytics.get("total_alpha_bought", 0) > 0:
            trader_analytics["avg_buy_price"] = (
                trader_analytics["total_tao_invested"]
                / trader_analytics["total_alpha_bought"]
            )
        if trader_analytics and trader_analytics.get("total_alpha_sold", 0) > 0:
            trader_analytics["avg_sell_price"] = (
                trader_analytics["total_tao_received"]
                / trader_analytics["total_alpha_sold"]
            )

    def _cleanup_data_structures(
        self, trading_analytics: dict, daily_analytics: dict, validator_analytics: dict
    ):
        """Clean up data structures for JSON serialization"""

        # Convert sets to lists and clean up infinite values
        trading_analytics["unique_traders"] = len(trading_analytics["unique_traders"])
        trading_analytics["unique_validators"] = len(
            trading_analytics["unique_validators"]
        )

        if trading_analytics["price_analytics"]["min_price"] == float("inf"):
            trading_analytics["price_analytics"]["min_price"] = 0
        if trading_analytics["volume_analytics"]["smallest_trade_tao"] == float("inf"):
            trading_analytics["volume_analytics"]["smallest_trade_tao"] = 0

        # Remove raw data arrays to save space
        del trading_analytics["price_analytics"]["all_prices"]
        del trading_analytics["volume_analytics"]["trade_sizes"]

        # Clean daily analytics
        for date_key, day_data in daily_analytics.items():
            day_data["unique_traders"] = len(day_data["unique_traders"])
            day_data["unique_validators"] = len(day_data["unique_validators"])
            if day_data["price_range"]["min"] == float("inf"):
                day_data["price_range"]["min"] = 0
            del day_data["total_prices"]

        # Clean validator analytics
        for validator, val_data in validator_analytics.items():
            val_data["unique_traders"] = len(val_data["unique_traders"])
            if val_data["price_range"]["min"] == float("inf"):
                val_data["price_range"]["min"] = 0

    def _build_aggregated_response(
        self,
        trading_analytics: dict,
        daily_analytics: dict,
        validator_analytics: dict,
        trader_analytics: dict,
        transactions: list,
        netuid: int,
        total_count: int,
        coldkey_filter: Optional[str],
    ) -> dict[str, Any]:
        """Build the final aggregated response"""

        response = {
            "subnet_summary": {
                "netuid": netuid,
                "total_transactions": total_count,
                "buy_transactions": trading_analytics["buy_transactions"],
                "sell_transactions": trading_analytics["sell_transactions"],
                "total_tao_volume": round(trading_analytics["total_tao_volume"], 6),
                "total_alpha_volume": round(trading_analytics["total_alpha_volume"], 6),
                "buy_volume_tao": round(trading_analytics["buy_volume_tao"], 6),
                "sell_volume_tao": round(trading_analytics["sell_volume_tao"], 6),
                "buy_volume_alpha": round(trading_analytics["buy_volume_alpha"], 6),
                "sell_volume_alpha": round(trading_analytics["sell_volume_alpha"], 6),
                "unique_traders": trading_analytics["unique_traders"],
                "unique_validators": trading_analytics["unique_validators"],
                "price_range": {
                    "min": round(trading_analytics["price_analytics"]["min_price"], 8),
                    "max": round(trading_analytics["price_analytics"]["max_price"], 8),
                    "average": round(
                        trading_analytics["price_analytics"]["avg_price"], 8
                    ),
                },
                "volume_analytics": {
                    "largest_trade_tao": round(
                        trading_analytics["volume_analytics"]["largest_trade_tao"], 6
                    ),
                    "smallest_trade_tao": round(
                        trading_analytics["volume_analytics"]["smallest_trade_tao"], 6
                    ),
                    "avg_trade_size_tao": round(
                        trading_analytics["volume_analytics"]["avg_trade_size_tao"], 6
                    ),
                    "median_trade_size_tao": round(
                        trading_analytics["volume_analytics"]["median_trade_size_tao"],
                        6,
                    ),
                },
            },
            "daily_breakdown": dict(daily_analytics),
            "validator_breakdown": dict(validator_analytics),
            "recent_transactions": transactions[-10:],  # Last 10 for context
            "sample_transactions": transactions[:5],  # First 5 for reference
            "aggregated": True,
            "aggregation_reason": "Context window optimization",
            "total_data_points": total_count,
            "summary_note": f"Aggregated {total_count} transactions for subnet {netuid} to prevent context overflow",
        }

        # Add trader-specific analytics if coldkey filter was used
        if coldkey_filter and trader_analytics:
            response["trader_analytics"] = {
                "coldkey": coldkey_filter,
                "total_transactions": trader_analytics["total_transactions"],
                "buy_transactions": trader_analytics["buy_transactions"],
                "sell_transactions": trader_analytics["sell_transactions"],
                "total_tao_invested": round(
                    trader_analytics.get("total_tao_invested", 0), 6
                ),
                "total_tao_received": round(
                    trader_analytics.get("total_tao_received", 0), 6
                ),
                "total_alpha_bought": round(
                    trader_analytics.get("total_alpha_bought", 0), 6
                ),
                "total_alpha_sold": round(
                    trader_analytics.get("total_alpha_sold", 0), 6
                ),
                "avg_buy_price": round(trader_analytics.get("avg_buy_price", 0), 8),
                "avg_sell_price": round(trader_analytics.get("avg_sell_price", 0), 8),
                "trading_days": len(trader_analytics.get("trading_days", set())),
                "validators_used": len(trader_analytics.get("validators_used", set())),
            }

        return response


# Global instance
subnet_transaction_aggregator = SubnetTransactionAggregator()
