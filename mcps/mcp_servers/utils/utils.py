from decimal import Decimal, ROUND_DOWN
from typing import Union

# Bittensor uses 9 decimal places (10^9 RAO = 1 TAO)
RAO_PER_TAO = 1_000_000_000  # 1 billion
TAO_DECIMALS = 9


def rao_to_tao(rao_amount: Union[str, int, float]) -> str:
    """
    Convert RAO to TAO

    Args:
        rao_amount: Amount in RAO (string, int, or float)

    Returns:
        Amount in TAO as string with proper decimal formatting

    Examples:
        rao_to_tao(1000000000) -> "1.0"
        rao_to_tao("5000000000") -> "5.0"
        rao_to_tao(1500000000) -> "1.5"
        rao_to_tao(123456789) -> "0.123456789"
    """
    if not rao_amount and rao_amount != 0:
        return "0"

    try:
        # Convert to Decimal for precise arithmetic
        rao_decimal = Decimal(str(rao_amount))

        # Ensure we're working with whole RAO (no decimals)
        if rao_decimal % 1 != 0:
            raise ValueError("RAO amount should be a whole number (no decimal places)")

        # Convert to TAO
        tao_decimal = rao_decimal / Decimal(RAO_PER_TAO)

        # Format to remove unnecessary trailing zeros
        tao_str = str(tao_decimal.normalize())

        return tao_str

    except (ValueError, TypeError) as e:
        raise ValueError(f"Invalid RAO amount: {rao_amount}. Error: {e}")


def tao_to_rao(tao_amount: Union[str, int, float]) -> str:
    """
    Convert TAO to RAO

    Args:
        tao_amount: Amount in TAO (string, int, or float)

    Returns:
        Amount in RAO as string (whole number)

    Examples:
        tao_to_rao(1.0) -> "1000000000"
        tao_to_rao("5.5") -> "5500000000"
        tao_to_rao(0.123456789) -> "123456789"
    """
    if not tao_amount and tao_amount != 0:
        return "0"

    try:
        # Convert to Decimal for precise arithmetic
        tao_decimal = Decimal(str(tao_amount))

        # Check for too many decimal places
        if tao_decimal.as_tuple().exponent < -TAO_DECIMALS:
            raise ValueError(f"TAO amount has more than {TAO_DECIMALS} decimal places")

        # Convert to RAO
        rao_decimal = tao_decimal * Decimal(RAO_PER_TAO)

        # Round down to ensure we have whole RAO
        rao_whole = rao_decimal.quantize(Decimal("1"), rounding=ROUND_DOWN)

        return str(int(rao_whole))

    except (ValueError, TypeError) as e:
        raise ValueError(f"Invalid TAO amount: {tao_amount}. Error: {e}")


def format_tao(tao_amount: Union[str, int, float], decimals: int = 4) -> str:
    """
    Format TAO amount for display with specified decimal places

    Args:
        tao_amount: Amount in TAO
        decimals: Number of decimal places to show (default: 4)

    Returns:
        Formatted TAO string

    Examples:
        format_tao(1.123456789, 2) -> "1.12"
        format_tao(0.123456789, 6) -> "0.123457"
    """
    try:
        tao_decimal = Decimal(str(tao_amount))

        # Round to specified decimal places
        rounded = tao_decimal.quantize(Decimal("0." + "0" * decimals))

        return str(rounded)

    except (ValueError, TypeError) as e:
        raise ValueError(f"Invalid TAO amount: {tao_amount}. Error: {e}")


def format_rao(rao_amount: Union[str, int, float]) -> str:
    """
    Format RAO amount with thousands separators for readability

    Args:
        rao_amount: Amount in RAO

    Returns:
        Formatted RAO string with commas

    Examples:
        format_rao(1000000000) -> "1,000,000,000"
        format_rao("5500000000") -> "5,500,000,000"
    """
    try:
        rao_int = int(float(rao_amount))
        return f"{rao_int:,}"

    except (ValueError, TypeError) as e:
        raise ValueError(f"Invalid RAO amount: {rao_amount}. Error: {e}")


def is_valid_tao_amount(tao_amount: Union[str, int, float]) -> bool:
    """
    Check if a TAO amount is valid (positive and within decimal limits)

    Args:
        tao_amount: Amount to validate

    Returns:
        True if valid, False otherwise
    """
    try:
        tao_decimal = Decimal(str(tao_amount))

        # Must be non-negative
        if tao_decimal < 0:
            return False

        # Must not have more than 9 decimal places
        if tao_decimal.as_tuple().exponent < -TAO_DECIMALS:
            return False

        return True

    except (ValueError, TypeError):
        return False


def is_valid_rao_amount(rao_amount: Union[str, int, float]) -> bool:
    """
    Check if a RAO amount is valid (positive whole number)

    Args:
        rao_amount: Amount to validate

    Returns:
        True if valid, False otherwise
    """
    try:
        rao_decimal = Decimal(str(rao_amount))

        # Must be non-negative
        if rao_decimal < 0:
            return False

        # Must be a whole number
        if rao_decimal % 1 != 0:
            return False

        return True

    except (ValueError, TypeError):
        return False


# Example usage and testing
if __name__ == "__main__":
    # Test conversions
    test_cases = [
        (1000000000, "1.0"),  # 1 TAO
        (5000000000, "5.0"),  # 5 TAO
        (1500000000, "1.5"),  # 1.5 TAO
        (123456789, "0.123456789"),  # ~0.123 TAO
        (1, "0.000000001"),  # 1 RAO
    ]

    print("RAO to TAO conversions:")
    for rao, expected_tao in test_cases:
        result = rao_to_tao(rao)
        print(f"{format_rao(rao)} RAO = {result} TAO (expected: {expected_tao})")

    print("\nTAO to RAO conversions:")
    for rao, tao in test_cases:
        result = tao_to_rao(tao)
        print(f"{tao} TAO = {format_rao(result)} RAO (expected: {format_rao(rao)})")

    print("\nFormatted display:")
    print(f"1.123456789 TAO = {format_tao(1.123456789, 4)} TAO (4 decimals)")
    print(f"0.123456789 TAO = {format_tao(0.123456789, 6)} TAO (6 decimals)")
