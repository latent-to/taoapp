# Public address labels

Account labels name the addresses the site shows: curated exchange, bridge and protocol accounts, subnet owners, and the identities accounts set for themselves on chain. One lookup, `GET /api/beta/address/labels?addresses=…`, covers all of them, so every component that renders an SS58 address resolves it the same way.

## Data flow

`serving.account_labels` is the single table the API reads. The refreshable materialized view `clickhouse/schema/views/refreshable/account_labels_mv.sql` rebuilds it every 10 minutes from four sources, and when an address appears in more than one, the lowest `priority` wins:

| Priority | Source | Table | Kind |
|---|---|---|---|
| 1 | `curated` | `default.labelled_accounts FINAL` (reviewed by us; has `kind`, `slug`, `url` columns) | `exchange`, `bridge`, `system` |
| 2 | `subnet_owner` | `serving.subnet_screener` owner coldkeys, labelled "<Subnet name> owner" with the subnet's `netuid` | `subnet_owner` |
| 3 | `coldkey_identity` | `raw.coldkey_identity` (names coldkeys set for themselves) | `identity` |
| 4 | `validator_identity` | `raw.validator_identity` (names validators set for their hotkeys) | `validator` |
| 5 | `subnet_owner_hotkey` | `serving.subnet_screener` owner hotkeys that differ from the coldkey, same label; below the validator identity because 88 owner hotkeys also run a named validator | `subnet_owner` |

On-chain names are free text, so the view drops empty names, names that repeat or abbreviate the address, names over 64 characters, names containing control characters, and coldkey names that match a curated label case-insensitively (a coldkey identity named "Binance" never shows; validator hotkeys keep such names because exchange validator fleets legitimately carry them). Ties within a priority break on `netuid`, then `label`, so refreshes are deterministic. The `image` column carries the on-chain identity image for the two identity sources and is empty for the others.

Migration `033_account_labels.sql` creates the serving table and view and extends `default.labelled_accounts` with the `kind`, `slug` and `url` columns. It also merged the addresses that used to live in `frontend/lib/wallets_mapping.json` into `labelled_accounts`; that file was removed, so the curated table is now the only place a hand-maintained label lives.

Apply ClickHouse migration `029_address_label_suggestions.sql` before deploying suggestion submission. No backfill is required for either migration.

## API

`GET /address/labels?addresses=…` accepts up to 100 addresses and returns one row per labelled address: `{address, label, kind, slug, image, url, source, netuid}`. `kind` is one of `exchange`, `bridge`, `system`, `subnet_owner`, `identity`, `validator`; `source` is `curated`, `subnet_owner`, `coldkey_identity`, `validator_identity` or `subnet_owner_hotkey`; `slug` names a bundled logo under `/other-logos/{slug}.png` (empty when there is none); `image` is the on-chain identity image URL (empty when there is none); `netuid` is the subnet a `subnet_owner` label refers to, else `-1`. `GET /address/labels/search?q=…` searches the same table by label text and backs the command palette.

## Frontend

`frontend/lib/address-labels.ts` holds the `AddressLabel` type, `SS58_ADDRESS_PATTERN`, `fetchAddressLabel(address)` (coalesces the labels rendered in one frame into batched requests of at most 100) and `fetchAddressLabels(addresses)` for bulk client-side lookups. Three components build on it:

- `components/ui/address-display.tsx` (`AddressDisplay`) is the one address cell: avatar, label or shortened address, optional copy button. It links to the portfolio page, or the validator page with `variant="hotkey"`, and `href={null}` renders plain text. `tag="replace"` (default) shows the label instead of the shortened address, `tag="inline"` shows the tag pill beside it, and `tag="none"` skips the lookup. A self-declared coldkey identity (`kind: identity`) is never allowed to replace the address: it always renders as the grey inline pill, so a name anyone can set cannot pass for a verified label. Pill colours encode the source: violet for curated labels, amber for subnet owners, grey for on-chain identities. `head`/`tail` control the truncation and the full address always stays in the hover title and on the clipboard. It also exports `shortenAddress`.
- `components/ui/address-name-tag.tsx` exports `useAddressLabel(address)` (react-query, five-minute cache) and `AddressNameTag`, a small pill for sites where the surrounding markup should stay as it is.
- `components/ui/address-avatar.tsx` (`AddressAvatar`) shows the curated logo, else the on-chain identity image, else the identicon.

Labels are added only where a third-party address is displayed (counterparties, destinations, hotkeys in confirmations, addresses Savant mentions), never where the raw value is required (inputs, select values, copied text, URLs) and never for the user's own extension accounts. Sites that already show a validator identity name keep that logic; labels only cover addresses that would otherwise render as bare truncated text.

The portfolio header accepts label suggestions and corrections from an authenticated wallet. A public source URL is required. Suggestions remain private and pending in `default.address_label_suggestions`; they never automatically replace published labels. Submission is limited to five per wallet per hour and 200 globally per hour. The global bucket is checked first; wallet denials refund its slot, and failed database inserts refund both slots. Limits are shared through memcached, with a per-process fallback during cache outages. Labels reject Unicode control and format characters (including zero-width joiners) and line/paragraph separators.

The search palette combines published label matches with on-chain subnet identities. A pasted address opens its portfolio first, with owned subnet pages listed separately. Name and netuid searches show subnet pages without adding unrequested owner address rows. Published label matches follow synchronous subnet, block, extrinsic, address, and page results, and asynchronous updates preserve the selected destination. Address results show the full address beside the published label or subnet name and open the portfolio; duplicate addresses are combined. On-chain names and logos use the existing shared five-minute chain cache. Names fall back to indexed screener names when RPC is unavailable or the chain has no name, then to `Subnet N` if neither exists. Missing or failed logos fall back to the owner identicon.

Address tags in portfolios, subnet transactions, transfers, stake moves, block extrinsics, Savant messages, transaction confirmations and copyable address fields preserve the underlying address and copy behavior. Lookups are batched (at most 100 addresses) and cached for five minutes.
