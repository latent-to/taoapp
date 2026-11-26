"""
Transaction aggregation module for high-volume trading analytics.
Transforms individual trades into comprehensive analytical insights.
"""

from typing import Any, Optional
from collections import defaultdict
from datetime import datetime
import statistics


class UserTransactionAggregator:
    """Handles aggregation of trading data for comprehensive analytics"""

    def __init__(self):
        self.default_start_date = "2025-02-14T00:00:00"  # dTAO launch date

    def should_aggregate(
        self, total_trades: int, aggregate: Optional[bool], max_individual_trades: int
    ) -> bool:
        """Determine if aggregation should be applied"""
        if aggregate is None:
            return total_trades > max_individual_trades
        return aggregate

    def aggregate_trading_data(
        self, trades: list[dict], total_count: int
    ) -> dict[str, Any]:
        """Create comprehensive trading analytics"""

        # Initialize subnet analytics
        subnet_analytics = defaultdict(
            lambda: {
                "total_trades": 0,
                "buy_trades": 0,
                "sell_trades": 0,
                "total_tao_invested": 0,
                "total_alpha_bought": 0,
                "total_tao_received": 0,
                "total_alpha_sold": 0,
                "net_tao_flow": 0,
                "realized_pnl": 0,
                "weighted_avg_buy_price": 0,
                "weighted_avg_sell_price": 0,
                "price_range": {"min": float("inf"), "max": 0, "first": 0, "last": 0},
                "avg_trade_size_tao": 0,
                "largest_trade_tao": 0,
                "smallest_trade_tao": float("inf"),
                "first_trade_date": None,
                "last_trade_date": None,
                "trading_duration_days": 0,
                "validators_used": set(),
                "primary_validator": None,
                "validator_trade_counts": defaultdict(int),
                "daily_trade_counts": defaultdict(int),
                "volatility_exposure": 0,
                "all_prices": [],
            }
        )

        # Daily analytics
        daily_stats = defaultdict(
            lambda: {
                "trades": 0,
                "tao_in": 0,
                "tao_out": 0,
                "net_flow": 0,
                "alpha_bought": 0,
                "alpha_sold": 0,
                "avg_buy_price": 0,
                "avg_sell_price": 0,
                "price_range": {"min": float("inf"), "max": 0},
                "subnets_traded": set(),
                "validators_used": set(),
                "buy_trades": 0,
                "sell_trades": 0,
                "total_volume": 0,
            }
        )

        # Time-based analytics
        weekly_stats = defaultdict(
            lambda: {"trades": 0, "tao_volume": 0, "net_flow": 0}
        )

        monthly_stats = defaultdict(
            lambda: {"trades": 0, "tao_in": 0, "tao_out": 0, "net_flow": 0}
        )

        # Trading behavior analytics (simplified)
        trading_patterns = {
            "time_of_day_pattern": defaultdict(int),
            "day_of_week_pattern": defaultdict(int),
        }

        # Portfolio metrics
        portfolio_metrics = {
            "total_invested": 0,
            "total_received": 0,
            "net_cash_flow": 0,
            "unique_subnets": set(),
            "unique_validators": set(),
            "trading_experience_days": 0,
            "most_traded_subnet": None,
        }

        # Process each trade
        for trade in trades:
            self._process_trade(
                trade,
                subnet_analytics,
                daily_stats,
                weekly_stats,
                monthly_stats,
                trading_patterns,
                portfolio_metrics,
            )

        # Calculate derived metrics
        self._calculate_derived_metrics(
            subnet_analytics, portfolio_metrics, total_count, trades
        )

        # Clean up data structures
        self._cleanup_data_structures(subnet_analytics, daily_stats)

        return self._build_response(
            subnet_analytics,
            daily_stats,
            weekly_stats,
            monthly_stats,
            trading_patterns,
            portfolio_metrics,
            trades,
            total_count,
        )

    def _process_trade(
        self,
        trade: dict,
        subnet_analytics: dict,
        daily_stats: dict,
        weekly_stats: dict,
        monthly_stats: dict,
        trading_patterns: dict,
        portfolio_metrics: dict,
    ):
        """Process a single trade and update analytics"""

        subnet_id = trade.get("netuid")
        event_type = trade.get("event_id", "")
        amount_in = trade.get("amount_in", 0)
        amount_out = trade.get("amount_out", 0)
        price = trade.get("price", 0)
        timestamp = trade.get("timestamp", "")
        validator = trade.get("hotkey", "")

        # Parse timestamp
        try:
            dt = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
            date_key = dt.strftime("%Y-%m-%d")
            week_key = dt.strftime("%Y-W%U")
            month_key = dt.strftime("%Y-%m")
            hour = dt.hour
            weekday = dt.strftime("%A")
        except (ValueError, AttributeError):
            date_key = week_key = month_key = timestamp[:10]
            hour = weekday = 0

        # Update subnet analytics
        stats = subnet_analytics[subnet_id]
        stats["total_trades"] += 1
        stats["validators_used"].add(validator)
        stats["validator_trade_counts"][validator] += 1
        stats["daily_trade_counts"][date_key] += 1

        # Track timing and prices
        if not stats["first_trade_date"] or timestamp < stats["first_trade_date"]:
            stats["first_trade_date"] = timestamp
            stats["price_range"]["first"] = price
        if not stats["last_trade_date"] or timestamp > stats["last_trade_date"]:
            stats["last_trade_date"] = timestamp
            stats["price_range"]["last"] = price

        if price > 0:
            stats["all_prices"].append(price)
            stats["price_range"]["min"] = min(stats["price_range"]["min"], price)
            stats["price_range"]["max"] = max(stats["price_range"]["max"], price)

        # Update daily stats
        daily_stats[date_key]["trades"] += 1
        daily_stats[date_key]["subnets_traded"].add(subnet_id)
        daily_stats[date_key]["validators_used"].add(validator)
        daily_stats[date_key]["total_volume"] += (
            amount_in if "Added" in event_type else amount_out
        )

        if price > 0:
            daily_stats[date_key]["price_range"]["min"] = min(
                daily_stats[date_key]["price_range"]["min"], price
            )
            daily_stats[date_key]["price_range"]["max"] = max(
                daily_stats[date_key]["price_range"]["max"], price
            )

        # Process buy/sell trades
        if "Added" in event_type:
            self._process_buy_trade(
                stats,
                daily_stats[date_key],
                weekly_stats[week_key],
                monthly_stats[month_key],
                portfolio_metrics,
                amount_in,
                amount_out,
                price,
            )
        elif "Removed" in event_type:
            self._process_sell_trade(
                stats,
                daily_stats[date_key],
                weekly_stats[week_key],
                monthly_stats[month_key],
                portfolio_metrics,
                amount_in,
                amount_out,
                price,
            )

        # Time pattern analysis
        trading_patterns["time_of_day_pattern"][hour] += 1
        trading_patterns["day_of_week_pattern"][weekday] += 1

        # Update portfolio metrics
        portfolio_metrics["unique_subnets"].add(subnet_id)
        portfolio_metrics["unique_validators"].add(validator)

    def _process_buy_trade(
        self,
        stats: dict,
        daily_stats: dict,
        weekly_stats: dict,
        monthly_stats: dict,
        portfolio_metrics: dict,
        amount_in: float,
        amount_out: float,
        price: float,
    ):
        """Process buy trade analytics"""

        stats["buy_trades"] += 1
        stats["total_tao_invested"] += amount_in
        stats["total_alpha_bought"] += amount_out
        stats["net_tao_flow"] -= amount_in
        stats["largest_trade_tao"] = max(stats["largest_trade_tao"], amount_in)
        stats["smallest_trade_tao"] = min(stats["smallest_trade_tao"], amount_in)

        portfolio_metrics["total_invested"] += amount_in

        # Daily tracking
        daily_stats["buy_trades"] += 1
        daily_stats["tao_in"] += amount_in
        daily_stats["alpha_bought"] += amount_out
        daily_stats["net_flow"] -= amount_in

        if daily_stats["alpha_bought"] > 0:
            daily_stats["avg_buy_price"] = (
                daily_stats["tao_in"] / daily_stats["alpha_bought"]
            )

        # Weekly/Monthly tracking
        weekly_stats["trades"] += 1
        weekly_stats["tao_volume"] += amount_in
        weekly_stats["net_flow"] -= amount_in

        monthly_stats["trades"] += 1
        monthly_stats["tao_in"] += amount_in
        monthly_stats["net_flow"] -= amount_in

    def _process_sell_trade(
        self,
        stats: dict,
        daily_stats: dict,
        weekly_stats: dict,
        monthly_stats: dict,
        portfolio_metrics: dict,
        amount_in: float,
        amount_out: float,
        price: float,
    ):
        """Process sell trade analytics"""

        stats["sell_trades"] += 1
        stats["total_tao_received"] += amount_out
        stats["total_alpha_sold"] += amount_in
        stats["net_tao_flow"] += amount_out

        portfolio_metrics["total_received"] += amount_out

        # Calculate realized P&L
        if stats["total_alpha_bought"] > 0:
            avg_cost_basis = stats["total_tao_invested"] / stats["total_alpha_bought"]
            stats["realized_pnl"] += (price - avg_cost_basis) * amount_in

        # Daily tracking
        daily_stats["sell_trades"] += 1
        daily_stats["tao_out"] += amount_out
        daily_stats["alpha_sold"] += amount_in
        daily_stats["net_flow"] += amount_out

        if daily_stats["alpha_sold"] > 0:
            daily_stats["avg_sell_price"] = (
                daily_stats["tao_out"] / daily_stats["alpha_sold"]
            )

        # Weekly/Monthly tracking
        weekly_stats["trades"] += 1
        weekly_stats["tao_volume"] += amount_out
        weekly_stats["net_flow"] += amount_out

        monthly_stats["trades"] += 1
        monthly_stats["tao_out"] += amount_out
        monthly_stats["net_flow"] += amount_out

    def _calculate_derived_metrics(
        self,
        subnet_analytics: dict,
        portfolio_metrics: dict,
        total_count: int,
        trades: list,
    ):
        """Calculate derived metrics after processing all trades"""

        for subnet_id, stats in subnet_analytics.items():
            # Calculate weighted averages
            if stats["total_alpha_bought"] > 0:
                stats["weighted_avg_buy_price"] = (
                    stats["total_tao_invested"] / stats["total_alpha_bought"]
                )
            if stats["total_alpha_sold"] > 0:
                stats["weighted_avg_sell_price"] = (
                    stats["total_tao_received"] / stats["total_alpha_sold"]
                )
            if stats["total_trades"] > 0:
                stats["avg_trade_size_tao"] = (
                    stats["total_tao_invested"] + stats["total_tao_received"]
                ) / stats["total_trades"]

            # Trading duration
            if stats["first_trade_date"] and stats["last_trade_date"]:
                try:
                    start_dt = datetime.fromisoformat(
                        stats["first_trade_date"].replace("Z", "+00:00")
                    )
                    end_dt = datetime.fromisoformat(
                        stats["last_trade_date"].replace("Z", "+00:00")
                    )
                    stats["trading_duration_days"] = (end_dt - start_dt).days
                except (KeyError, ValueError, AttributeError):
                    pass

            # Primary validator
            if stats["validator_trade_counts"]:
                stats["primary_validator"] = max(
                    stats["validator_trade_counts"],
                    key=stats["validator_trade_counts"].get,
                )

            # Volatility
            if len(stats["all_prices"]) > 1:
                stats["volatility_exposure"] = statistics.stdev(
                    stats["all_prices"]
                ) / statistics.mean(stats["all_prices"])

        # Portfolio metrics
        portfolio_metrics["net_cash_flow"] = (
            portfolio_metrics["total_received"] - portfolio_metrics["total_invested"]
        )
        portfolio_metrics["unique_subnets"] = len(portfolio_metrics["unique_subnets"])
        portfolio_metrics["unique_validators"] = len(
            portfolio_metrics["unique_validators"]
        )

        if trades:
            try:
                start_date = datetime.fromisoformat(
                    trades[0]["timestamp"].replace("Z", "+00:00")
                )
                end_date = datetime.fromisoformat(
                    trades[-1]["timestamp"].replace("Z", "+00:00")
                )
                portfolio_metrics["trading_experience_days"] = (
                    end_date - start_date
                ).days
            except (KeyError, ValueError, AttributeError):
                pass

        if subnet_analytics:
            portfolio_metrics["most_traded_subnet"] = max(
                subnet_analytics.keys(),
                key=lambda x: subnet_analytics[x]["total_trades"],
            )

    def _cleanup_data_structures(self, subnet_analytics: dict, daily_stats: dict):
        """Clean up data structures for JSON serialization"""

        for subnet_id, stats in subnet_analytics.items():
            stats["validators_used"] = list(stats["validators_used"])
            stats["validator_trade_counts"] = dict(stats["validator_trade_counts"])
            stats["daily_trade_counts"] = dict(stats["daily_trade_counts"])
            del stats["all_prices"]  # Remove to save space

            if stats["smallest_trade_tao"] == float("inf"):
                stats["smallest_trade_tao"] = 0
            if stats["price_range"]["min"] == float("inf"):
                stats["price_range"]["min"] = 0

        for date_key, day_stats in daily_stats.items():
            day_stats["subnets_traded"] = list(day_stats["subnets_traded"])
            day_stats["validators_used"] = list(day_stats["validators_used"])
            if day_stats["price_range"]["min"] == float("inf"):
                day_stats["price_range"]["min"] = 0

    def _build_response(
        self,
        subnet_analytics: dict,
        daily_stats: dict,
        weekly_stats: dict,
        monthly_stats: dict,
        trading_patterns: dict,
        portfolio_metrics: dict,
        trades: list,
        total_count: int,
    ) -> dict[str, Any]:
        """Build the final aggregated response"""

        # Determine trading style based on actual behavior
        trading_style = "Buy and Hold"
        if (
            portfolio_metrics["total_received"]
            > portfolio_metrics["total_invested"] * 0.2
        ):
            trading_style = "Active Trading"
        elif total_count > 50:
            trading_style = "Frequent Trading"

        return {
            "trading_summary": {
                "total_trades": total_count,
                "trading_style": trading_style,
                "total_tao_invested": round(portfolio_metrics["total_invested"], 6),
                "total_tao_received": round(portfolio_metrics["total_received"], 6),
                "net_cash_flow": round(portfolio_metrics["net_cash_flow"], 6),
                "unique_subnets": portfolio_metrics["unique_subnets"],
                "unique_validators": portfolio_metrics["unique_validators"],
                "trading_period_days": portfolio_metrics["trading_experience_days"],
                "most_active_subnet": portfolio_metrics["most_traded_subnet"],
            },
            "subnet_analytics": dict(subnet_analytics),
            "daily_breakdown": dict(daily_stats),
            "weekly_breakdown": dict(weekly_stats),
            "monthly_breakdown": dict(monthly_stats),
            "trading_patterns": {
                "most_active_hour": max(
                    trading_patterns["time_of_day_pattern"],
                    key=trading_patterns["time_of_day_pattern"].get,
                )
                if trading_patterns["time_of_day_pattern"]
                else 0,
                "most_active_weekday": max(
                    trading_patterns["day_of_week_pattern"],
                    key=trading_patterns["day_of_week_pattern"].get,
                )
                if trading_patterns["day_of_week_pattern"]
                else "Unknown",
                "hourly_distribution": dict(trading_patterns["time_of_day_pattern"]),
                "weekday_distribution": dict(trading_patterns["day_of_week_pattern"]),
            },
            "key_insights": {
                "most_profitable_subnet": max(
                    subnet_analytics.keys(),
                    key=lambda x: subnet_analytics[x]["realized_pnl"],
                )
                if subnet_analytics
                else None,
                "peak_trading_day": max(
                    daily_stats.keys(), key=lambda x: daily_stats[x]["trades"]
                )
                if daily_stats
                else None,
                "highest_volume_day": max(
                    daily_stats.keys(), key=lambda x: daily_stats[x]["total_volume"]
                )
                if daily_stats
                else None,
            },
            "recent_activity": trades[-10:],  # Last 10 trades
            "first_trades": trades[:5],  # First 5 trades
            "aggregated": True,
            "total_data_points": total_count,
            "summary_note": f"Aggregated analytics for {total_count} trades across "
            f"{portfolio_metrics['unique_subnets']} subnets",
        }


# Global instance
user_transaction_aggregator = UserTransactionAggregator()
