"""
A collection of some of the previously-in-bittensor reusable Subtensor calls
"""

from async_substrate_interface import AsyncSubstrateInterface

from etl.python.data import DynamicInfo


class Subtensor:
    @staticmethod
    async def all_subnets(
        substrate: AsyncSubstrateInterface,
        block_hash: str | None = None,
        include_price: bool = True,
    ) -> list[DynamicInfo]:
        """
        Returns a list of `DynamicInfo` objects corresponding to all subnets,
        including SN price if `include_price` is `True`
        """
        decoded: list[dict] = await substrate.runtime_call(
            api="SubnetInfoRuntimeApi",
            method="get_all_dynamic_info",
            block_hash=block_hash,
        )
        if include_price:
            prices: list[dict] = await substrate.runtime_call(
                api="SwapRuntimeApi",
                method="current_alpha_price_all",
                block_hash=block_hash,
            )
            for price_entry in prices:
                nuid = price_entry["netuid"]
                for sn_entry in decoded:
                    if sn_entry["netuid"] == nuid:
                        sn_entry["price"] = price_entry["price"]
                        break

        return DynamicInfo.from_list(decoded)

    @staticmethod
    async def get_dynamic_info(
        substrate: AsyncSubstrateInterface,
        netuid: int,
        block_hash: str | None = None,
        include_price: bool = True,
    ) -> dict:
        """
        Returns a single dict (not a `DynamicInfo` object) corresponding to the specified
        subnet netuid and block hash
        """
        result = await substrate.runtime_call(
            "SubnetInfoRuntimeApi",
            "get_dynamic_info",
            params=[netuid],
            block_hash=block_hash,
        )
        if include_price:
            if netuid == 0:
                result["price"] = 1000000000
            else:
                price_rao: int = await substrate.runtime_call(
                    api="SwapRuntimeApi",
                    method="current_alpha_price",
                    params=[netuid],
                    block_hash=block_hash,
                )
                result["price"] = price_rao
        return result
