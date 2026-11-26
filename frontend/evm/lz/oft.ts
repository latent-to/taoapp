import { erc20Abi, parseUnits, TransactionReceipt } from 'viem';
import {
    Chain as LZChain,
    chainAndStageToEndpointId,
    ChainType,
    endpointIdToChainType,
    endpointIdToNetwork,
    Stage as LZStage,
    EndpointVersion,
} from '@layerzerolabs/lz-definitions';

import { oftAbi } from '../abi/oft';
import {
    Config as WagmiConfig,
    getPublicClient,
    readContract,
    simulateContract,
    writeContract,
} from '@wagmi/core';
import { addressToBytes32 } from '@layerzerolabs/lz-v2-utilities';
import { u8aToHex } from '@polkadot/util';
import { estimateContractGas } from 'viem/actions';

type Address = HexString;
type TxHash = HexString;
type HexString = `0x${string}`;

export async function checkApproval(
    wagmiArgs: {
        wagmiConfig: WagmiConfig;
    },
    srcChainName: LZChain,
    srcOftAddress: Address,
    amountUnits: bigint,
    from: Address,
    gasLimit: bigint
): Promise<{ gasEstimate: bigint | undefined; approval: boolean }> {
    const publicClient = getPublicClient(wagmiArgs.wagmiConfig);
    if (!publicClient) {
        throw new Error('Public client not found');
    }

    const srcEid = chainAndStageToEndpointId(srcChainName, LZStage.MAINNET, EndpointVersion.V2);

    if (endpointIdToChainType(srcEid) !== ChainType.EVM) {
        throw new Error(`non-EVM srcEid (${srcEid}) not supported here`);
    }

    let gasEstimate: bigint | undefined;
    // 6️⃣ Check if approval is required (for OFT Adapters) and handle approval
    try {
        const underlyingAddress = await readContract(wagmiArgs.wagmiConfig, {
            address: srcOftAddress,
            abi: oftAbi,
            functionName: 'token',
        });

        const approvalRequired = await readContract(wagmiArgs.wagmiConfig, {
            address: srcOftAddress,
            abi: oftAbi,
            functionName: 'approvalRequired',
        });

        if (approvalRequired) {
            const currentAllowance = await readContract(wagmiArgs.wagmiConfig, {
                address: underlyingAddress,
                abi: erc20Abi,
                functionName: 'allowance',
                args: [from, srcOftAddress],
            });

            if (currentAllowance < amountUnits) {
                gasEstimate = await publicClient.estimateContractGas({
                    address: underlyingAddress,
                    account: from,
                    abi: erc20Abi,
                    functionName: 'approve',
                    args: [srcOftAddress, amountUnits],
                    gas: gasLimit,
                });

                return { approval: true, gasEstimate: gasEstimate };
            }
        }
    } catch (error) {
        // If approvalRequired() doesn't exist or fails, assume it's a regular OFT (not an adapter)
    }
    return { approval: false, gasEstimate };
}

export async function doApproval(
    wagmiArgs: {
        waitForTransactionReceipt: (
            wagmiConfig: WagmiConfig,
            tx: any
        ) => Promise<TransactionReceipt>;
        wagmiConfig: WagmiConfig;
    },
    srcChainName: LZChain,
    srcOftAddress: Address,
    amountUnits: bigint,
    from: Address,
    gasLimit?: bigint
): Promise<TxHash | undefined> {
    const srcEid = chainAndStageToEndpointId(srcChainName, LZStage.MAINNET, EndpointVersion.V2);

    if (endpointIdToChainType(srcEid) !== ChainType.EVM) {
        throw new Error(`non-EVM srcEid (${srcEid}) not supported here`);
    }

    // 6️⃣ Check if approval is required (for OFT Adapters) and handle approval
    try {
        // 3️⃣ fetch the underlying ERC-20
        const underlyingAddress = await readContract(wagmiArgs.wagmiConfig, {
            address: srcOftAddress,
            abi: oftAbi,
            functionName: 'token',
        });

        const approvalRequired = await readContract(wagmiArgs.wagmiConfig, {
            address: srcOftAddress,
            abi: oftAbi,
            functionName: 'approvalRequired',
        });
        if (approvalRequired) {
            const currentAllowance = await readContract(wagmiArgs.wagmiConfig, {
                address: underlyingAddress,
                abi: erc20Abi,
                functionName: 'allowance',
                args: [from, srcOftAddress],
            });

            if (currentAllowance < amountUnits) {
                const { result } = await simulateContract(wagmiArgs.wagmiConfig, {
                    address: underlyingAddress,
                    abi: erc20Abi,
                    functionName: 'approve',
                    args: [srcOftAddress, amountUnits],
                    gas: gasLimit,
                });
                if (!result) {
                    throw new Error('Approval simulation failed');
                }

                const approveTxHash = await writeContract(wagmiArgs.wagmiConfig, {
                    address: underlyingAddress,
                    abi: erc20Abi,
                    functionName: 'approve',
                    args: [srcOftAddress, amountUnits],
                    gas: gasLimit,
                });

                return approveTxHash;
            }
        }
    } catch (error) {
        // If approvalRequired() doesn't exist or fails, assume it's a regular OFT (not an adapter)
        // But if it's a user cancellation or other error, we should propagate it
        throw error;
    }
}

export async function quoteSend(
    wagmiArgs: {
        wagmiConfig: WagmiConfig;
    },
    srcChainName: LZChain,
    dstChainName: LZChain,
    srcOftAddress: Address,
    amountUnits: bigint,
    maxSlippage: number, // as a percent
    from: Address,
    to: Address,
    gasLimit: bigint
): Promise<
    | { gasEstimate: bigint | undefined; msgFee: { nativeFee: bigint; lzTokenFee: bigint } }
    | undefined
> {
    const publicClient = getPublicClient(wagmiArgs.wagmiConfig);
    if (!publicClient) {
        throw new Error('Public client not found');
    }

    const srcEid = chainAndStageToEndpointId(srcChainName, LZStage.MAINNET, EndpointVersion.V2);
    const dstEid = chainAndStageToEndpointId(dstChainName, LZStage.MAINNET, EndpointVersion.V2);

    if (endpointIdToChainType(srcEid) !== ChainType.EVM) {
        throw new Error(`non-EVM srcEid (${srcEid}) not supported here`);
    }

    // // 6️⃣ Check if approval is required (for OFT Adapters) and handle approval
    // try {
    //     // 3️⃣ fetch the underlying ERC-20
    //     const underlyingAddress = await readContract(wagmiArgs.wagmiConfig, {
    //         address: srcOftAddress,
    //         abi: oftAbi,
    //         functionName: 'token',
    //     });

    //     const approvalRequired = await readContract(wagmiArgs.wagmiConfig, {
    //         address: srcOftAddress,
    //         abi: oftAbi,
    //         functionName: 'approvalRequired',
    //     });
    //     if (approvalRequired) {
    //         const currentAllowance = await readContract(wagmiArgs.wagmiConfig, {
    //             address: underlyingAddress,
    //             abi: erc20Abi,
    //             functionName: 'allowance',
    //             args: [
    //                 from,
    //                 srcOftAddress,
    //             ],
    //         });

    //         if (currentAllowance < amountUnits) {
    //             return undefined; // Can't bridge if approval is required
    //         }
    //     }
    // } catch (error) {
    //     // If approvalRequired() doesn't exist or fails, assume it's a regular OFT (not an adapter)
    // }

    const toAsBytes32Hex = u8aToHex(addressToBytes32(to));

    // 9️⃣ build sendParam and dispatch
    const sendParam = {
        dstEid,
        to: toAsBytes32Hex,
        amountLD: amountUnits,
        minAmountLD: BigInt(amountUnits - amountUnits / BigInt(1 / maxSlippage)),
        extraOptions: '0x' as `0x${string}`,
        composeMsg: '0x' as `0x${string}`,
        oftCmd: '0x' as `0x${string}`,
    };

    // 10️⃣ Quote (MessagingFee = { nativeFee, lzTokenFee })
    let msgFee: { nativeFee: bigint; lzTokenFee: bigint };
    try {
        msgFee = await readContract(wagmiArgs.wagmiConfig, {
            address: srcOftAddress,
            abi: oftAbi,
            functionName: 'quoteSend',
            args: [sendParam, false],
        });
    } catch (error) {
        console.error(
            'ERROR_QUOTING_NATIVE_GAS_COST',
            `For network: ${endpointIdToNetwork(srcEid)}, OFT: ${srcOftAddress}`
        );
        throw error;
    }
    let gasEstimate: bigint;
    try {
        gasEstimate = await publicClient.estimateContractGas({
            address: srcOftAddress,
            account: from,
            abi: oftAbi,
            functionName: 'send',
            args: [sendParam, msgFee, to],
            gas: gasLimit,
            value: msgFee.nativeFee,
        });
    } catch (error) {
        console.error(
            'ERROR_SENDING_TRANSACTION',
            `For network: ${endpointIdToNetwork(srcEid)}, OFT: ${srcOftAddress}`
        );
        return { gasEstimate: undefined, msgFee: msgFee };
    }

    return { gasEstimate: gasEstimate, msgFee: msgFee };
}

export async function sendEvm(
    wagmiArgs: {
        sendEvmTransactionAsync: (tx: any) => Promise<TxHash>;
        waitForTransactionReceipt: (
            wagmiConfig: WagmiConfig,
            tx: any
        ) => Promise<TransactionReceipt>;
        wagmiConfig: WagmiConfig;
    },
    srcChainName: LZChain,
    dstChainName: LZChain,
    srcOftAddress: Address,
    amountUnits: bigint,
    maxSlippage: number, // as a percent
    from: Address,
    to: Address,
    gasLimit: bigint
): Promise<TxHash> {
    const srcEid = chainAndStageToEndpointId(srcChainName, LZStage.MAINNET, EndpointVersion.V2);
    const dstEid = chainAndStageToEndpointId(dstChainName, LZStage.MAINNET, EndpointVersion.V2);

    if (endpointIdToChainType(srcEid) !== ChainType.EVM) {
        throw new Error(`non-EVM srcEid (${srcEid}) not supported here`);
    }

    // 3️⃣ fetch the underlying ERC-20

    // 6️⃣ Check if approval is required (for OFT Adapters) and handle approval
    let currentAllowance: bigint | undefined;
    try {
        const underlyingAddress = await readContract(wagmiArgs.wagmiConfig, {
            address: srcOftAddress,
            abi: oftAbi,
            functionName: 'token',
        });

        const approvalRequired = await readContract(wagmiArgs.wagmiConfig, {
            address: srcOftAddress,
            abi: oftAbi,
            functionName: 'approvalRequired',
        });
        if (approvalRequired) {
            currentAllowance = await readContract(wagmiArgs.wagmiConfig, {
                address: underlyingAddress,
                abi: erc20Abi,
                functionName: 'allowance',
                args: [from, srcOftAddress],
            });
        }
    } catch (error) {
        // If approvalRequired() doesn't exist or fails, assume it's a regular OFT (not an adapter)
    }

    if (currentAllowance && currentAllowance < amountUnits) {
        // Approval is required. Throw error.
        throw new Error('Approval is required');
    }

    const toAsBytes32Hex = u8aToHex(addressToBytes32(to));

    // 9️⃣ build sendParam and dispatch
    const sendParam = {
        dstEid,
        to: toAsBytes32Hex,
        amountLD: amountUnits,
        minAmountLD: BigInt(amountUnits - amountUnits / BigInt(1 / maxSlippage)),
        extraOptions: '0x' as `0x${string}`,
        composeMsg: '0x' as `0x${string}`,
        oftCmd: '0x' as `0x${string}`,
    };

    // 10️⃣ Quote (MessagingFee = { nativeFee, lzTokenFee })
    let msgFee: { nativeFee: bigint; lzTokenFee: bigint };
    try {
        msgFee = await readContract(wagmiArgs.wagmiConfig, {
            address: srcOftAddress,
            abi: oftAbi,
            functionName: 'quoteSend',
            args: [sendParam, false],
        });
    } catch (error) {
        console.error(
            'ERROR_QUOTING_NATIVE_GAS_COST',
            `For network: ${endpointIdToNetwork(srcEid)}, OFT: ${srcOftAddress}`
        );
        throw error;
    }
    let txHash: `0x${string}`;
    try {
        txHash = await writeContract(wagmiArgs.wagmiConfig, {
            address: srcOftAddress,
            abi: oftAbi,
            functionName: 'send',
            args: [sendParam, msgFee, to],
            gas: gasLimit,
            value: msgFee.nativeFee,
        });
    } catch (error) {
        console.error(
            'ERROR_SENDING_TRANSACTION',
            `For network: ${endpointIdToNetwork(srcEid)}, OFT: ${srcOftAddress}`
        );
        throw error;
    }

    return txHash;
}

type LZTransferReturnType = {
    metadata: {
        properties: {
            approvalRequired: boolean;
        };
    };
    transactionData: {
        approvalTransaction: {
            data: `0x${string}`;
            to: `0x${string}`;
            gasLimit: string;
            value: string | undefined;
        };
        preparedTransaction: {
            data: `0x${string}`;
            to: `0x${string}`;
            gasLimit: string;
            value: string | undefined;
        };
    };
};

// async function getLzData(lzData: any): Promise<LZTransferReturnType> {
//     if (!process.env.NEXT_PUBLIC_API_LZ_BASE_URL) {
//         throw new Error('NEXT_PUBLIC_API_LZ_BASE_URL is not set');
//     }

//     const baseUrl = new URL(process.env.NEXT_PUBLIC_API_LZ_BASE_URL, '/transfer');
//     baseUrl.searchParams.set('srcChainName', lzData.srcChainName);
//     baseUrl.searchParams.set('dstChainName', lzData.dstChainName);
//     baseUrl.searchParams.set('oftAddress', lzData.oftAddress);
//     baseUrl.searchParams.set('amount', lzData.amount);
//     baseUrl.searchParams.set('from', lzData.from);
//     baseUrl.searchParams.set('to', lzData.to);
//     baseUrl.searchParams.set('validate', lzData.validate);
//     const response = await fetch(baseUrl.toString());

//     const data = await response.json();
//     return data;
// }

// async function getLzTxFromApi(
//     wagmiArgs: {
//         sendEvmTransactionAsync: (tx: any) => Promise<`0x${string}`>;
//         waitForTransactionReceipt: (
//             wagmiConfig: WagmiConfig,
//             tx: any
//         ) => Promise<TransactionReceipt>;
//         wagmiConfig: WagmiConfig;
//     },
//     srcChainName: string,
//     dstChainName: string,
//     oftAddress: `0x${string}`,
//     amount: string,
//     from: `0x${string}`,
//     to: `0x${string}`
// ): Promise<`0x${string}` | undefined> {
//     // Use LZ API to get tx data for bridging
//     const lzResult = await getLzData({
//         srcChainName: srcChainName,
//         dstChainName: dstChainName,
//         oftAddress: oftAddress,
//         amount: parseUnits(amount, 18).toString(),
//         from: from,
//         to: to,
//         validate: true,
//     });

//     if (!lzResult) {
//         console.error('bridgeLZ', 'No lzResult found');
//         throw new Error('Invalid Bridge Route');
//     }

//     let approvalTxPayload;
//     if (lzResult['metadata']['properties']['approvalRequired']) {
//         const approvalTx = lzResult['transactionData']['approvalTransaction'];
//         approvalTxPayload = {
//             ...approvalTx,
//             value: approvalTx['value'] ? parseUnits(approvalTx['value'], 18) : undefined,
//         };

//         const tx_approval_hash = await wagmiArgs.sendEvmTransactionAsync(approvalTxPayload);
//         await wagmiArgs.waitForTransactionReceipt(wagmiArgs.wagmiConfig, {
//             confirmations: 1,
//             hash: tx_approval_hash,
//         }); // Wait for approval tx to be confirmed
//     }

//     const preparedTx = lzResult['transactionData']['preparedTransaction'];
//     const preparedTxPayload = {
//         ...preparedTx,
//         value: preparedTx['value'] ? parseUnits(preparedTx['value'], 18) : undefined,
//     };

//     const txHash = await wagmiArgs.sendEvmTransactionAsync(preparedTxPayload);

//     return txHash;
// }

export async function makeAndSendLzTx(
    wagmiArgs: {
        sendEvmTransactionAsync: (tx: any) => Promise<`0x${string}`>;
        waitForTransactionReceipt: (
            wagmiConfig: WagmiConfig,
            tx: any
        ) => Promise<TransactionReceipt>;
        wagmiConfig: WagmiConfig;
    },
    srcChainName: LZChain,
    dstChainName: LZChain,
    oftAddress: `0x${string}`,
    amountUnits: bigint,
    maxSlippage: number, // as a percent
    from: `0x${string}`,
    to: `0x${string}`,
    gasLimit: bigint
): Promise<`0x${string}` | undefined> {
    //const txHash = await getLzTxFromApi(wagmiArgs, srcChainName, dstChainName, oftAddress, amount, from, to)
    const txHash = await sendEvm(
        wagmiArgs,
        srcChainName,
        dstChainName,
        oftAddress,
        amountUnits,
        maxSlippage,
        from,
        to,
        gasLimit
    );

    return txHash;
}
