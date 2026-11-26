from api.utils import append_search_condition


def test_empty_search_is_noop():
    conditions: list[str] = ["coldkey = %(coldkey)s"]
    params: dict = {"coldkey": "abc"}
    append_search_condition(conditions, params, "   ", ["coldkey", "target_coldkey"])
    assert conditions == ["coldkey = %(coldkey)s"]
    assert params == {"coldkey": "abc"}


def test_none_search_is_noop():
    conditions: list[str] = []
    params: dict = {}
    append_search_condition(conditions, params, None, ["coldkey"])
    assert conditions == []
    assert params == {}


def test_prefix_search_uses_case_insensitive_prefix():
    conditions: list[str] = []
    params: dict = {}
    append_search_condition(conditions, params, "5hp", ["coldkey", "target_coldkey"])
    assert conditions == [
        (
            "(positionCaseInsensitive(coldkey, %(search)s) = 1 OR "
            "positionCaseInsensitive(target_coldkey, %(search)s) = 1)"
        )
    ]
    assert params["search"] == "5hp"


def test_full_address_search_uses_case_insensitive_prefix():
    conditions: list[str] = []
    params: dict = {}
    address = "5" + "A" * 47
    append_search_condition(conditions, params, address, ["coldkey", "target_coldkey"])
    assert conditions == [
        (
            "(positionCaseInsensitive(coldkey, %(search)s) = 1 OR "
            "positionCaseInsensitive(target_coldkey, %(search)s) = 1)"
        )
    ]
    assert params["search"] == address


def test_contains_mode_is_case_insensitive():
    conditions: list[str] = []
    params: dict = {}
    append_search_condition(
        conditions, params, "Transfer", ["callmodule", "callfunction"], mode="contains"
    )
    assert conditions == [
        (
            "(positionCaseInsensitive(callmodule, %(search)s) > 0 OR "
            "positionCaseInsensitive(callfunction, %(search)s) > 0)"
        )
    ]
    assert params["search"] == "Transfer"


def test_search_term_is_trimmed_and_capped():
    conditions: list[str] = []
    params: dict = {}
    append_search_condition(conditions, params, "  " + "x" * 200, ["hotkey"])
    assert params["search"] == "x" * 128
    assert conditions == ["(positionCaseInsensitive(hotkey, %(search)s) = 1)"]
