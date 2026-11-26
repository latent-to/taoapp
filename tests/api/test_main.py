import pytest


def test_root(test_app_factory):
    test_app = test_app_factory({})
    response = test_app.get("/", follow_redirects=False)
    assert response.status_code == 307
    assert response.headers.get("location") == "https://tao.app/developer"


def test_health(test_app_factory):
    test_app = test_app_factory({})
    response = test_app.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"


@pytest.mark.asyncio
async def test_ready_check(test_app_factory):
    fake_data = {"status": "ready"}
    test_app = test_app_factory(fake_data)

    response = test_app.get("/ready")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ready"
