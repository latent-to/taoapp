from dataclasses import dataclass
from typing import Self, Sequence, Optional

from scalecodec.utils.math import fixed_to_float

from etl.python.constants import ROOT_TAO_STAKE_WEIGHT
from etl.python.utils.utils import (
    u16_normalized_float,
    u64_normalized_float,
    get_netuid_and_mechid_by_storage_index,
)


@dataclass
class SubnetIdentity:
    """Dataclass for subnet identity information."""

    subnet_name: str
    github_repo: str
    subnet_contact: str
    subnet_url: str
    logo_url: str
    discord: str
    description: str
    additional: str

    @classmethod
    def _from_dict(cls, decoded: dict) -> Self:
        """Returns a SubnetIdentity object from decoded chain data."""
        return cls(
            subnet_name=decoded["subnet_name"],
            github_repo=decoded["github_repo"],
            subnet_contact=decoded["subnet_contact"],
            subnet_url=decoded["subnet_url"],
            logo_url=decoded["logo_url"],
            discord=decoded["discord"],
            description=decoded["description"],
            additional=decoded["additional"],
        )


class DynamicInfo:
    def __init__(self, dynamic_info: dict):
        self.netuid: int = dynamic_info["netuid"]
        self.owner_hotkey: str = dynamic_info["owner_hotkey"]
        self.owner_coldkey: str = dynamic_info["owner_coldkey"]
        self.symbol: str = bytes(
            [int(b) for b in dynamic_info["token_symbol"]]
        ).decode()
        self.subnet_name: str = bytes(
            [int(b) for b in dynamic_info["subnet_name"]]
        ).decode()
        self.tempo: int = dynamic_info["tempo"]
        self.last_step: int = dynamic_info["last_step"]
        self.blocks_since_last_step: int = dynamic_info["blocks_since_last_step"]
        self.emission: int = dynamic_info["emission"]
        self.alpha_in: int = dynamic_info["alpha_in"]
        self.alpha_out: int = dynamic_info["alpha_out"]
        self.tao_in: int = dynamic_info["tao_in"]
        self.alpha_out_emission: int = dynamic_info["alpha_out_emission"]
        self.alpha_in_emission: int = dynamic_info["alpha_in_emission"]
        self.tao_in_emission: int = dynamic_info["tao_in_emission"]
        self.pending_alpha_emission: int = dynamic_info["pending_alpha_emission"]
        self.pending_root_emission: int = dynamic_info["pending_root_emission"]
        self.subnet_volume: int = dynamic_info["subnet_volume"]
        self.network_registered_at: int = dynamic_info["network_registered_at"]
        self.subnet_identity: Optional[SubnetIdentity] = (
            SubnetIdentity(**dynamic_info["subnet_identity"])
            if dynamic_info.get("subnet_identity")
            else None
        )
        self.price = dynamic_info.get("price")
        self.moving_price: float = fixed_to_float(dynamic_info["moving_price"], 32)

    @classmethod
    def from_list(cls, dynamic_info_list: Sequence[dict]) -> list[Self]:
        return [cls(d) for d in dynamic_info_list]


@dataclass
class MetagraphInfo:
    # Subnet index
    netuid: int
    mechid: int

    # Name and symbol
    name: str
    symbol: str
    identity: Optional[SubnetIdentity]
    network_registered_at: int

    # Keys for owner.
    owner_hotkey: Optional[str]  # hotkey
    owner_coldkey: Optional[str]  # coldkey

    # Tempo terms.
    block: int  # block at call.
    tempo: int  # epoch tempo
    last_step: int
    blocks_since_last_step: int

    # Subnet emission terms
    subnet_emission: int  # subnet emission via tao
    alpha_in: int  # amount of alpha in reserve
    alpha_out: int  # amount of alpha outstanding
    tao_in: int  # amount of tao injected per block
    alpha_out_emission: int  # amount injected in alpha reserves per block
    alpha_in_emission: int  # amount injected outstanding per block
    tao_in_emission: int  # amount of tao injected per block
    pending_alpha_emission: int  # pending alpha to be distributed
    pending_root_emission: int  # pending tao for root divs to be distributed
    subnet_volume: int  # volume of the subnet in TAO
    moving_price: Optional[float]  # subnet moving price.

    # Hparams for epoch
    rho: int  # subnet rho param
    kappa: float  # subnet kappa param

    # Validator params
    min_allowed_weights: float  # min allowed weights per val
    max_weights_limit: float  # max allowed weights per val
    weights_version: int  # allowed weights version
    weights_rate_limit: int  # rate limit on weights.
    activity_cutoff: int  # validator weights cut off period in blocks
    max_validators: int  # max allowed validators.

    # Registration
    num_uids: int
    max_uids: int
    burn: int  # current burn cost.
    difficulty: float  # current difficulty.
    registration_allowed: bool  # allows registrations.
    pow_registration_allowed: bool  # pow registration enabled.
    immunity_period: int  # subnet miner immunity period
    min_difficulty: float  # min pow difficulty
    max_difficulty: float  # max pow difficulty
    min_burn: int  # min tao burn
    max_burn: int  # max tao burn
    adjustment_alpha: float  # adjustment speed for registration params.
    adjustment_interval: int  # pow and burn adjustment interval
    target_regs_per_interval: int  # target registrations per interval
    max_regs_per_block: int  # max registrations per block.
    serving_rate_limit: int  # axon serving rate limit

    # CR
    commit_reveal_weights_enabled: bool  # Is CR enabled.
    commit_reveal_period: int  # Commit reveal interval

    # Bonds
    liquid_alpha_enabled: bool  # Bonds liquid enabled.
    alpha_high: float  # Alpha param high
    alpha_low: float  # Alpha param low
    bonds_moving_avg: float  # Bonds moving avg

    # Metagraph info.
    hotkeys: list[str]  # hotkey per UID
    coldkeys: list[str]  # coldkey per UID
    # Unused here currently
    # identities: list[Optional[ChainIdentity]]  # coldkeys identities
    # axons: list[AxonInfo]  # UID axons.
    active: list[bool]  # Active per UID
    validator_permit: list[bool]  # Val permit per UID
    pruning_score: list[float]  # Pruning per UID
    last_update: list[int]  # Last update per UID
    emission: list[int]  # Emission per UID
    dividends: list[float]  # Dividends per UID
    incentives: list[float]  # Mining incentives per UID
    consensus: list[float]  # Consensus per UID
    trust: list[float]  # Trust per UID
    rank: list[float]  # Rank per UID
    block_at_registration: list[int]  # Reg block per UID
    alpha_stake: list[int]  # Alpha staked per UID
    tao_stake: list[float]  # TAO staked per UID
    total_stake: list[int]  # Total stake per UID

    # Dividend break down.
    tao_dividends_per_hotkey: list[
        tuple[str, int]
    ]  # List of dividend payouts in tao via root.
    alpha_dividends_per_hotkey: list[
        tuple[str, int]
    ]  # List of dividend payout in alpha via subnet.

    # List of validators
    validators: Optional[list[str]]

    # Currently unused here
    # commitments: Optional[tuple[tuple[str, str]]]

    @classmethod
    def from_dict(cls, decoded: dict) -> "MetagraphInfo":
        """Returns a MetagraphInfo object from decoded chain data."""
        # Subnet index
        _netuid, _mechid = get_netuid_and_mechid_by_storage_index(decoded["netuid"])

        # Name and symbol
        if name := decoded.get("name"):
            decoded.update({"name": bytes(name).decode()})

        if symbol := decoded.get("symbol"):
            decoded.update({"symbol": bytes(symbol).decode()})

        ii_list = []
        if decoded.get("identity") is not None:
            ii_list.append("identity")

        if decoded.get("identities") is not None:
            ii_list.append("identities")

        return cls(
            # Subnet index
            netuid=_netuid,
            mechid=_mechid,
            # Name and symbol
            name=decoded["name"],
            symbol=decoded["symbol"],
            identity=decoded["identity"],
            network_registered_at=decoded["network_registered_at"],
            # Keys for owner.
            owner_hotkey=decoded.get("owner_hotkey"),
            owner_coldkey=decoded.get("owner_coldkey"),
            # Tempo terms.
            block=decoded["block"],
            tempo=decoded["tempo"],
            last_step=decoded["last_step"],
            blocks_since_last_step=decoded["blocks_since_last_step"],
            # Subnet emission terms
            subnet_emission=decoded["subnet_emission"],
            alpha_in=decoded["alpha_in"],
            alpha_out=decoded["alpha_out"],
            tao_in=decoded["tao_in"],
            alpha_out_emission=decoded["alpha_out_emission"],
            alpha_in_emission=decoded["alpha_in_emission"],
            tao_in_emission=decoded["tao_in_emission"],
            pending_alpha_emission=decoded["pending_alpha_emission"],
            pending_root_emission=decoded["pending_root_emission"],
            subnet_volume=decoded["subnet_volume"],
            moving_price=(
                fixed_to_float(mp, 32)
                if (mp := decoded.get("moving_price")) is not None
                else None
            ),
            # Hparams for epoch
            rho=decoded["rho"],
            kappa=decoded["kappa"],
            # Validator params
            min_allowed_weights=(
                u16_normalized_float(decoded["min_allowed_weights"])
                if decoded.get("min_allowed_weights") is not None
                else None
            ),
            max_weights_limit=(
                u16_normalized_float(decoded["max_weights_limit"])
                if decoded["max_weights_limit"] is not None
                else None
            ),
            weights_version=decoded["weights_version"],
            weights_rate_limit=decoded["weights_rate_limit"],
            activity_cutoff=decoded["activity_cutoff"],
            max_validators=decoded["max_validators"],
            # Registration
            num_uids=decoded["num_uids"],
            max_uids=decoded["max_uids"],
            burn=decoded["burn"],
            difficulty=(
                u64_normalized_float(decoded["difficulty"])
                if decoded["difficulty"] is not None
                else None
            ),
            registration_allowed=decoded["registration_allowed"],
            pow_registration_allowed=decoded["pow_registration_allowed"],
            immunity_period=decoded["immunity_period"],
            min_difficulty=(
                u64_normalized_float(decoded["min_difficulty"])
                if decoded["min_difficulty"] is not None
                else None
            ),
            max_difficulty=(
                u64_normalized_float(decoded["max_difficulty"])
                if decoded["max_difficulty"] is not None
                else None
            ),
            min_burn=decoded["min_burn"],
            max_burn=decoded["max_burn"],
            adjustment_alpha=(
                u64_normalized_float(decoded["adjustment_alpha"])
                if decoded["adjustment_alpha"] is not None
                else None
            ),
            adjustment_interval=decoded["adjustment_interval"],
            target_regs_per_interval=decoded["target_regs_per_interval"],
            max_regs_per_block=decoded["max_regs_per_block"],
            serving_rate_limit=decoded["serving_rate_limit"],
            # CR
            commit_reveal_weights_enabled=decoded["commit_reveal_weights_enabled"],
            commit_reveal_period=decoded["commit_reveal_period"],
            # Bonds
            liquid_alpha_enabled=decoded["liquid_alpha_enabled"],
            alpha_high=(
                u16_normalized_float(decoded["alpha_high"])
                if decoded["alpha_high"] is not None
                else None
            ),
            alpha_low=(
                u16_normalized_float(decoded["alpha_low"])
                if decoded["alpha_low"] is not None
                else None
            ),
            bonds_moving_avg=(
                u64_normalized_float(decoded["bonds_moving_avg"])
                if decoded["bonds_moving_avg"] is not None
                else None
            ),
            # Metagraph info.
            hotkeys=decoded.get("hotkeys"),
            coldkeys=decoded.get("coldkeys"),
            # Unused currently
            # identities=decoded["identities"],
            # axons=decoded.get("axons", []),
            active=decoded["active"],
            validator_permit=decoded["validator_permit"],
            pruning_score=(
                [u16_normalized_float(ps) for ps in decoded.get("pruning_score", [])]
                if decoded.get("pruning_score") is not None
                else None
            ),
            last_update=decoded["last_update"],
            emission=decoded.get("emission"),
            dividends=(
                [u16_normalized_float(dv) for dv in decoded.get("dividends", [])]
                if decoded.get("dividends") is not None
                else None
            ),
            incentives=(
                [u16_normalized_float(ic) for ic in decoded.get("incentives", [])]
                if decoded.get("incentives") is not None
                else None
            ),
            consensus=(
                [u16_normalized_float(cs) for cs in decoded.get("consensus", [])]
                if decoded.get("consensus") is not None
                else None
            ),
            trust=(
                [u16_normalized_float(tr) for tr in decoded.get("trust", [])]
                if decoded.get("trust") is not None
                else None
            ),
            rank=(
                [u16_normalized_float(rk) for rk in decoded.get("rank", [])]
                if decoded.get("rank") is not None
                else None
            ),
            block_at_registration=decoded["block_at_registration"],
            alpha_stake=decoded.get("alpha_stake"),
            tao_stake=(
                [ts * ROOT_TAO_STAKE_WEIGHT for ts in decoded["tao_stake"]]
                if decoded.get("tao_stake") is not None
                else None
            ),
            total_stake=decoded.get("total_stake"),
            # Dividend break down
            tao_dividends_per_hotkey=decoded.get("tao_dividends_per_hotkey"),
            alpha_dividends_per_hotkey=decoded.get("alpha_dividends_per_hotkey"),
            validators=decoded.get("validators"),
            # commitments=get_selective_metagraph_commitments(decoded),
        )
