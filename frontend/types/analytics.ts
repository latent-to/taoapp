/**
 * Type definitions for Plausible Analytics events
 *
 * This file defines the structure of analytics events used throughout the application.
 * Add new event types here to ensure type safety when tracking events.
 */

/**
 * Subnet swap-related analytics events
 */
export type SubnetSwapEvents = {
    /**
     * Triggered when a user stakes TAO to receive Alpha
     */
    stake: {
        /** Subnet ID */
        subnet_id: number;
        /** Amount of TAO staked */
        amount: number;
        /** Validator hotkey */
        validator_hotkey: string;
        /** Validator name if available */
        validator_name?: string;
    };

    /**
     * Triggered when a user unstakes Alpha to receive TAO
     */
    unstake: {
        /** Subnet ID */
        subnet_id: number;
        /** Amount of Alpha unstaked */
        amount: number;
        /** Validator hotkey */
        validator_hotkey: string;
        /** Validator name if available */
        validator_name?: string;
        /** Price in TAO */
        price: number;
    };

    /**
     * Triggered when a transaction fails
     */
    transaction_failure: {
        /** Type of transaction */
        transaction_type: 'stake' | 'unstake' | 'move_stake';
        /** Subnet ID */
        subnet_id: number;
        /** Error message */
        error_message: string;
    };

    move_stake: {
        /** Subnet ID */
        subnet_id: number;
        /** Amount of TAO moved */
        amount: number;
        /** Source validator hotkey */
        from_validator_hotkey: string;
        /** Destination validator hotkey */
        to_validator_hotkey: string;
        /** Price in TAO */
        price: number;
    };

    twap_stake: {
        controller_account: string;
        subnet_id: number;
        amount_tao: number;
        direction: 'buy' | 'sell';
    };
};

/**
 * Savant chat prompt analytics event
 */
export type SavantChatEvents = {
    /**
     * Triggered when a user sends a prompt
     */
    prompt: {
        /** Input tokens (estimated) */
        input_tokens: number;
        /** Output tokens (estimated) */
        output_tokens: number;
        /** Response time in milliseconds */
        response_time_ms: number;
    };

    /**
     * Triggered when a user creates a share link
     */
    savant_share_created: {};
};

/**
 * Developer API subscription analytics events
 */
export type DeveloperApiEvents = {
    /**
     * Triggered when an API key is created
     */
    api_key_created: {
        tier_id: string;
        tier_name: string;
        months: number;
        is_paid: boolean;
    };

    /**
     * Triggered when an API key is renewed or extended
     */
    api_key_renewed: {
        key_id: string;
        tier: string;
        months: number;
        is_renewal: boolean;
        total_cost_tao: number;
    };

    /**
     * Triggered when a subscription-related payment fails
     */
    subscription_payment_failed: {
        tier_id?: string;
        tier_name?: string;
        key_id?: string;
        tier?: string;
        months: number;
        is_renewal?: boolean;
        error_message: string;
    };
};

/**
 * Bridge disclaimer analytics event
 */
export type BridgeDisclaimerEvents = {
    /**
     * Triggered when a user signs the bridge disclaimer
     */
    bridge_disclaimer_signed: {
        /** EVM wallet address that signed */
        address: string;
        /** The disclaimer message that was signed */
        message: string;
        /** The signature produced */
        signature: string;
        /** Timestamp when signed */
        timestamp: string;
    };
};
