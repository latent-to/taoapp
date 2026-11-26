import pytest

from tests.conftest import FakeQueryResult

URL = "/api/beta/block/6000000/events/15"


@pytest.mark.parametrize("extrinsic_idx", [2, 65535])
def test_event_location_found(test_app_factory, extrinsic_idx):
    client = test_app_factory([FakeQueryResult(result_rows=[(extrinsic_idx,)])])
    response = client.get(URL)
    assert response.status_code == 200
    assert response.json() == {"extrinsic_idx": extrinsic_idx}


def test_event_location_missing(test_app_factory):
    client = test_app_factory([FakeQueryResult(result_rows=[])])
    response = client.get(URL)
    assert response.status_code == 200
    assert response.json() is None


def test_event_location_query_failure(test_app_factory):
    # An empty response list makes the fake client raise on the first query.
    client = test_app_factory([])
    response = client.get(URL)
    assert response.status_code == 500
    assert response.json() == {"detail": "Failed to resolve event 6000000-15"}


@pytest.mark.parametrize("block,index", [(6000000, -1), (-1, 15)])
def test_event_location_rejects_negative_parameters(test_app_factory, block, index):
    client = test_app_factory([])
    assert client.get(f"/api/beta/block/{block}/events/{index}").status_code == 422


def test_event_location_is_not_in_public_schema(test_app_factory):
    client = test_app_factory([])
    assert (
        "/api/beta/block/{block_number}/events/{event_idx}"
        not in client.app.openapi()["paths"]
    )
