"""Global constants loaded from environment variables."""

import os

EXTRINSICS_TABLE = os.getenv("EXTRINSICS_TABLE", "raw.refined_extrinsics_v2")
EVENTS_TABLE = os.getenv("EVENTS_TABLE", "raw.events_processed_v3")
EMISSIONS_TABLE = os.getenv("EMISSIONS_TABLE", "raw.emissions_daily_v2")

# Global beta-basket escrow coldkey (Root Reborn, spec 441):
# PalletId("subtensr").into_sub_account_truncating(b"beta/esc"). Keyless; every
# validator's basket fund is held as (validator_hotkey, ESCROW, netuid) stake
# positions under it. Its stake moves without StakeAdded/StakeRemoved events,
# and it must be excluded from per-coldkey emission/holder attribution.
BETA_ESCROW_COLDKEY = "5EYCAe5jLQhn6ofDSwHx3AZmsZPVFHnKpstqap4vqwDWtp7s"
