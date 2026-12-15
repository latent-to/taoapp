import { HexString } from '@polkadot/util/types';
import { useWatchAsset, useSwitchChain } from 'wagmi';
import { Button } from '../ui/button';
import { FiPlus } from 'react-icons/fi';

interface Token {
    address: HexString;
    symbol: string;
    decimals: number;
    chainId: number;
    logo: string;
}

export function AddToMetamaskButton({ token }: { token: Token }): React.JSX.Element {
    const { watchAsset } = useWatchAsset();
    const { switchChain } = useSwitchChain();

    const handleAddToMetamask = async () => {
        switchChain({ chainId: token.chainId });
        watchAsset({
            type: 'ERC20',
            options: {
                address: token.address,
                symbol: token.symbol,
                decimals: token.decimals,
                image: token.logo,
            },
        });
    };

    return (
        <Button
            size="sm"
            variant="ghost"
            className="h-6 w-6 p-0"
            onClick={() => handleAddToMetamask()}
        >
            <FiPlus className="size-icon-md" />
        </Button>
    );
}
