"""The names routers and the app import from ``api.cache``."""


def test_the_public_api_names_are_importable():
    import api.cache as package

    missing = [name for name in package.__all__ if not hasattr(package, name)]
    assert missing == []
    assert {"cache", "mark_degraded", "init_cache", "reset_cache"} <= set(
        package.__all__
    )
