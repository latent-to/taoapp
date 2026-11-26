# Transaction preview examples

These are synthetic examples rendered by the production preview and image pipeline. The identities, transaction data, and market quotes are fixtures, not actual activity at the displayed block.

The six examples cover a TAO transfer, add stake, remove stake, a cross-subnet stake transfer, a move between hotkeys, and a failed add-stake call with its submitted parameters.

To regenerate from the frontend directory:

```sh
EXTRINSIC_PREVIEW_OUTPUT_DIR=../docs/images/transaction-previews yarn test:unit lib/__tests__/extrinsic-preview-examples.test.tsx
```

The fixtures use $300/TAO, 0.02 TAO/SN1, and 0.03 TAO/SN2. Production USD estimates use the latest available five-minute historical quotes in the hour preceding the transaction; missing quotes omit the USD estimate. USD values have at most three decimal places. Native-token price limits and calculated execution prices retain four decimals.
