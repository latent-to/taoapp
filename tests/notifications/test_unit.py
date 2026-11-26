"""Pure unit tests: crossing rules, event ids, text, ss58, ids, config, Expo messages."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest

from notifications import ids, ss58
from notifications.chain import decode_events, index_extrinsics
from notifications.config import ConfigError, load_settings
from notifications.expander import (
    Step,
    crosses,
    merged_crossing,
    price_event_id,
    rearm_point,
    segments,
)
from notifications.expo import MAX_PAYLOAD_BYTES, build_message
from notifications.facts import BlockFacts
from notifications.reader import build_facts, price_steps
from notifications.text import format_tao, render

from fakes import make_block


class TestCrossing:
    def test_above_fires_when_price_moves_up_through_target(self):
        assert crosses("above", 100, 99, 100)
        assert crosses("above", 100, 50, 150)
        assert not crosses("above", 100, 100, 101)  # already at target before
        assert not crosses("above", 100, 101, 99)  # moving down

    def test_below_fires_when_price_moves_down_through_target(self):
        assert crosses("below", 100, 101, 100)
        assert crosses("below", 100, 150, 50)
        assert not crosses("below", 100, 100, 99)
        assert not crosses("below", 100, 99, 101)

    def test_unknown_condition_never_fires(self):
        assert not crosses("sideways", 100, 0, 1000)


class TestPriceSteps:
    def test_first_price_is_stored_but_fires_nothing(self):
        steps, upserts = price_steps([{"netuid": 1, "price": 5}], {}, set())
        assert steps == []
        assert upserts == [(1, 5)]

    def test_changed_price_makes_a_step(self):
        steps, upserts = price_steps([{"netuid": 1, "price": 7}], {1: 5}, set())
        assert [(s.netuid, s.prev, s.cur) for s in steps] == [(1, 5, 7)]
        assert upserts == [(1, 7)]

    def test_unchanged_zero_root_and_removed_are_ignored(self):
        prices = [
            {"netuid": 0, "price": 10**9},
            {"netuid": 1, "price": 5},
            {"netuid": 2, "price": 0},
            {"netuid": 3, "price": 9},
        ]
        steps, upserts = price_steps(prices, {1: 5, 2: 4, 3: 8}, {3})
        assert steps == []
        assert upserts == []


class TestFacts:
    def test_round_trip(self):
        block = make_block(10, prices={1: 100}, removed=[7])
        index_extrinsics(block)
        decoded, undecoded = decode_events(block)
        assert [(e.module, e.name, e.fields) for e in decoded] == [
            ("SubtensorModule", "NetworkRemoved", {"netuid": 7})
        ]
        assert undecoded == []
        steps, _ = price_steps(block.prices, {1: 90}, {7})
        facts = build_facts(block, decoded, 0, steps, [7])
        data = json.loads(json.dumps(facts.to_json()))
        back = BlockFacts.from_json(data)
        assert back.removed_subnets == [7]
        assert [(s.netuid, s.prev, s.cur) for s in back.prices] == [(1, 90, 100)]
        assert len(back.extrinsics) == 1 and back.extrinsics[0].success is True
        assert (
            back.extrinsics[0].hash == "0x" + block.extrinsics[1].extrinsic_hash.hex()
        )
        assert back.block_time == block.timestamp

    def test_wrong_version_rejected(self):
        with pytest.raises(ValueError):
            BlockFacts.from_json({"v": 99})

    def test_undecodable_event_is_counted_not_raised(self):
        bad = {
            "extrinsic_idx": None,
            "event": {
                "module_id": "SubtensorModule",
                "event_id": "NetworkRemoved",
                "attributes": {},
            },
        }
        block = make_block(11, extra_events=[bad])
        index_extrinsics(block)
        decoded, undecoded = decode_events(block)
        assert decoded == []
        assert undecoded == [("SubtensorModule", "NetworkRemoved")]


def _steps(*triples):
    t0 = datetime(2026, 11, 5, tzinfo=timezone.utc)
    return [Step(b, t0 + timedelta(seconds=12 * b), p, c) for b, p, c in triples]


class TestMergedCrossing:
    def test_single_step_is_the_plain_rule(self):
        segs = segments(_steps((50, 90, 110)), [])
        assert merged_crossing(segs, 0, "above", 100) == (110, 50)
        assert merged_crossing(segs, 0, "above", 110) == (110, 50)  # target <= cur
        assert merged_crossing(segs, 0, "above", 90) is None  # prev < target fails
        assert merged_crossing(segs, 0, "below", 100) is None
        assert merged_crossing(segments(_steps((50, 110, 90)), []), 0, "below", 90) == (
            90,
            50,
        )

    def test_spike_inside_the_run_fires_at_the_extreme(self):
        segs = segments(_steps((50, 90, 120), (51, 120, 70), (52, 70, 90)), [])
        assert merged_crossing(segs, 0, "above", 100) == (120, 50)
        assert merged_crossing(segs, 0, "below", 80) == (70, 50)
        assert merged_crossing(segs, 0, "above", 130) is None

    def test_watch_armed_inside_the_run_starts_after_its_block(self):
        segs = segments(_steps((50, 90, 110), (51, 110, 95), (52, 95, 103)), [])
        assert merged_crossing(segs, 50, "above", 100) is None  # start 110
        assert merged_crossing(segs, 51, "above", 100) == (103, 52)
        assert merged_crossing(segs, 52, "above", 100) is None  # no later step

    def test_removal_splits_the_run(self):
        steps = _steps((50, 90, 110), (56, 50, 120))
        segs = segments(steps, [52])
        assert [g.lower for g in segs] == [-1, 52]
        # Old watch: only the step before the removal.
        assert merged_crossing(segs, 40, "above", 115) is None
        assert merged_crossing(segs, 40, "above", 100) == (110, 50)
        # New watch: only the step after it.
        assert merged_crossing(segs, 55, "above", 100) == (120, 56)
        assert merged_crossing(segs, 55, "above", 95) == (120, 56)

    def test_removal_without_later_steps(self):
        segs = segments(_steps((50, 90, 110)), [52])
        assert [g.lower for g in segs] == [-1]
        assert merged_crossing(segs, 55, "above", 100) is None


class TestRearmPoint:
    T0 = datetime(2026, 11, 5, tzinfo=timezone.utc)

    def _segs(self, *triples):
        return segments(_steps(*triples), [])

    def test_first_step_that_meets_cooldown_and_margin(self):
        # Block 50 fired at T0 + 600 s (its step time); 51 at +612 s is too
        # early, 52 at +624 s is still too early, so the +60 s line falls at
        # block 55 (+660 s): the first step at or after it with prev past
        # 995 wins.
        segs = self._segs(
            (51, 1100, 990), (52, 990, 1010), (55, 1010, 990), (56, 990, 1010)
        )
        fired = self.T0 + timedelta(seconds=12 * 50)
        assert rearm_point(segs, 49, "above", 1000, Decimal("0.005"), fired) == 55
        # Block 56's prev 990 is past the margin and after the cooldown.
        assert rearm_point(segs, 55, "above", 1000, Decimal("0.005"), fired) == 55

    def test_margin_edges(self):
        fired = self.T0
        assert (
            rearm_point(
                self._segs((51, 996, 997)), 0, "above", 1000, Decimal("0.005"), fired
            )
            is None
        )
        assert (
            rearm_point(
                self._segs((51, 995, 997)), 0, "above", 1000, Decimal("0.005"), fired
            )
            == 50
        )
        assert (
            rearm_point(
                self._segs((51, 1004, 1003)), 0, "below", 1000, Decimal("0.005"), fired
            )
            is None
        )
        assert (
            rearm_point(
                self._segs((51, 1005, 1003)), 0, "below", 1000, Decimal("0.005"), fired
            )
            == 50
        )

    def test_nothing_eligible(self):
        late = self.T0 + timedelta(days=1)
        assert (
            rearm_point(
                self._segs((51, 990, 1010)), 0, "above", 1000, Decimal("0.005"), late
            )
            is None
        )
        assert (
            rearm_point(
                self._segs((51, 990, 1010)),
                51,
                "above",
                1000,
                Decimal("0.005"),
                self.T0,
            )
            is None
        )

    def test_segment_boundary(self):
        segs = segments(_steps((50, 990, 1010), (56, 500, 600)), [52])
        # Old watch: its segment ends at the removal; the new subnet's step
        # is never considered for it even though 500 is "past the margin".
        assert rearm_point(segs, 40, "above", 1000, Decimal("0.005"), self.T0) == 49
        assert rearm_point(segs, 51, "above", 1000, Decimal("0.005"), self.T0) is None


class TestEventId:
    def test_price_event_id_shape(self):
        wid = uuid.UUID(int=1)
        assert price_event_id(wid, 3, "0xabc", "above") == f"{wid}:3:0xabc:above"


class TestText:
    def test_format_tao(self):
        assert format_tao(10**9) == "1"
        assert format_tao(1234500000) == "1.2345"
        assert format_tao("500") == "0.0000005"

    @pytest.mark.parametrize("hide", [False, True])
    def test_every_known_type_renders(self, hide):
        values = {
            "price_crossed": {
                "netuid": 3,
                "price_rao": "2000000000",
                "target_rao": "1500000000",
                "direction": "above",
            },
            "subnet_removed": {"netuid": 3},
            "digest": {"count": 4},
            "still_watching": {"days_left": 7},
        }
        for t, v in values.items():
            title, body = render(t, v, hide)
            assert title and body

    def test_hide_amounts_omits_prices(self):
        v = {
            "netuid": 3,
            "price_rao": "2000000000",
            "target_rao": "1500000000",
            "direction": "above",
        }
        _, shown = render("price_crossed", v, False)
        _, hidden = render("price_crossed", v, True)
        assert "2" in shown and "1.5" in shown
        assert "2 TAO" not in hidden and "1.5" not in hidden

    def test_merged_notice_says_reached(self):
        v = {
            "netuid": 3,
            "price_rao": "2000000000",
            "target_rao": "1500000000",
            "direction": "above",
        }
        assert "is 2 TAO" in render("price_crossed", v, False)[1]
        assert (
            "reached 2 TAO" in render("price_crossed", {**v, "merged": True}, False)[1]
        )

    def test_digest_text(self):
        assert render("digest", {"v": 1, "kind": "price"}, True) == (
            "More alerts fired",
            "More price alerts fired this hour. See history.",
        )

    def test_unknown_type_falls_back(self):
        assert render("mystery", {}, False) == (
            "TAO.app",
            "You have a new notification.",
        )


class TestSS58:
    def test_round_trip(self):
        addr = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"  # Alice
        key = ss58.to_bytes(addr)
        assert len(key) == 32
        assert ss58.to_ss58(key) == addr

    def test_invalid_rejected(self):
        with pytest.raises(ss58.InvalidAddress):
            ss58.to_bytes("not-an-address")
        # Hex is not SS58, whatever its length (the decoder passes 0x through).
        for hex_text in ("0x1234", "0x" + "ab" * 32, "0Xzz", ""):
            with pytest.raises(ss58.InvalidAddress):
                ss58.to_bytes(hex_text)
        with pytest.raises(ss58.InvalidAddress):
            ss58.to_ss58(b"short")

    def test_hex_to_bytes(self):
        key = ss58.hex_to_bytes("0x" + "ab" * 32)
        assert key == bytes.fromhex("ab" * 32)
        with pytest.raises(ss58.InvalidAddress):
            ss58.hex_to_bytes("0xzz")


class TestIds:
    def test_uuid7_is_monotonic_and_versioned(self):
        a = [ids.uuid7() for _ in range(500)]
        assert all(x.version == 7 for x in a)
        assert a == sorted(a)
        assert len(set(a)) == 500

    def test_boundary_orders_by_time(self):
        t = datetime(2026, 1, 1, tzinfo=timezone.utc)
        before = ids.uuid7(int((t - timedelta(seconds=1)).timestamp() * 1000))
        after = ids.uuid7(int((t + timedelta(seconds=1)).timestamp() * 1000))
        boundary = ids.uuid7_boundary(t)
        assert before < boundary < after
        assert abs((ids.uuid7_time(after) - t).total_seconds() - 1) < 0.01


class TestConfig:
    def test_defaults(self, settings):
        assert settings.api_port == 8090
        assert settings.recovery_gap_blocks == 7200
        assert settings.operator_port is None
        assert str(settings.margin_floor) == "0.005"

    def test_requires_database_url(self, monkeypatch):
        monkeypatch.delenv("DATABASE_URL", raising=False)
        with pytest.raises(ConfigError):
            load_settings()

    def test_bad_values_fail_fast(self, env):
        env.setenv("HEAD_POLL_SECONDS", "zero")
        with pytest.raises(ConfigError):
            load_settings()
        env.setenv("HEAD_POLL_SECONDS", "6")
        env.setenv("MARGIN_FLOOR", "0.001")
        with pytest.raises(ConfigError):
            load_settings()

    def test_step3_settings(self, env):
        settings = load_settings()
        assert settings.register_rate_per_minute == 20
        assert settings.installation_rate_per_minute == 60
        assert settings.rate_limit_proxy_hops == 1
        assert settings.attestation_challenge_ttl_seconds == 300
        assert settings.app_attest_app_ids == ()
        assert settings.play_integrity_service_account_json is None
        env.setenv("APP_ATTEST_APP_IDS", "ABCDE12345.app.tao, ABCDE12345.app.tao.dev")
        assert load_settings().app_attest_app_ids == (
            "ABCDE12345.app.tao",
            "ABCDE12345.app.tao.dev",
        )
        env.setenv("APP_ATTEST_APP_IDS", "no-team-prefix")
        with pytest.raises(ConfigError):
            load_settings()
        env.delenv("APP_ATTEST_APP_IDS")

    def test_service_account_must_be_a_key_and_is_not_echoed(self, env):
        env.setenv("PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON", "secret-not-json")
        with pytest.raises(ConfigError) as stop:
            load_settings()
        assert "secret-not-json" not in str(stop.value)
        env.setenv("PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON", '{"client_email": "a@b"}')
        with pytest.raises(ConfigError):
            load_settings()
        key = '{"client_email": "a@b", "private_key": "k", "token_uri": "https://t"}'
        env.setenv("PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON", key)
        assert load_settings().play_integrity_service_account_json == key


class TestExpoMessage:
    def _msg(self, platform="ios", **kw):
        return build_message(
            token="ExponentPushToken[abc]",
            platform=platform,
            notice_id="n1",
            notice_type="price_crossed",
            values={
                "netuid": 3,
                "price_rao": "2000000000",
                "target_rao": "1500000000",
                "direction": "above",
                "watch_id": "w1",
            },
            hide_amounts=False,
            android_data_only=kw.pop("android_data_only", False),
            collapse_id="w1",
            **kw,
        )

    def test_price_message_fields(self):
        m = self._msg()
        assert m["priority"] == "high" and m["ttl"] == 900
        assert m["collapseId"] == "w1" and "tag" not in m
        assert m["mutableContent"] is True
        assert m["data"]["type"] == "price_crossed" and m["data"]["screen"] == "subnet"
        assert m["title"] and m["body"]

    def test_android_tag_and_data_only(self):
        m = self._msg(platform="android")
        assert m["tag"] == "w1" and "title" in m
        m2 = self._msg(platform="android", android_data_only=True)
        assert "title" not in m2 and "body" not in m2

    def test_payload_trimmed_to_limit(self):
        m = build_message(
            token="t",
            platform="ios",
            notice_id="n",
            notice_type="price_crossed",
            values={
                "netuid": 1,
                "price_rao": "1",
                "target_rao": "1",
                "direction": "above",
                "blob": "x" * 10_000,
            },
            hide_amounts=False,
            android_data_only=False,
        )
        assert len(json.dumps(m, separators=(",", ":")).encode()) <= MAX_PAYLOAD_BYTES
        assert "blob" not in m["data"]


class TestHeartbeat:
    def test_only_required_loops_decide_health(self, monkeypatch):
        from notifications.metrics import Heartbeat

        hb = Heartbeat(stale_after=10)
        ok, ages = hb.healthy()
        assert not ok and ages == {}  # nothing has reported yet
        hb.beat("reader")
        hb.beat("sampler")
        assert hb.healthy()[0]
        # A job handler that has not run for ages does not matter.
        hb._beats["deliverer"] = hb._beats["reader"] - 10_000
        assert hb.healthy()[0]
        # A stale required loop does.
        hb._beats["reader"] -= 11
        ok, ages = hb.healthy()
        assert not ok and ages["reader"] > 10

    @pytest.mark.asyncio
    async def test_worker_app_health_and_metrics(self):
        import httpx

        from notifications.metrics import Heartbeat, make_worker_app

        hb = Heartbeat(stale_after=10)
        app = make_worker_app(hb)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://w"
        ) as c:
            assert (await c.get("/health")).status_code == 503
            hb.beat("reader")
            hb.beat("sampler")
            r = await c.get("/health")
            assert r.status_code == 200 and r.json()["status"] == "healthy"
            m = await c.get("/metrics")
            assert (
                m.status_code == 200 and b"notifications_cursor_lag_blocks" in m.content
            )
            assert (await c.get("/nope")).status_code == 404


class TestRao:
    def test_float_and_string_targets_are_exact(self):
        import json

        from notifications.api.models import CreateAlertRequest
        from notifications.api.routes_alerts import to_rao

        for raw, expected in (
            ('{"netuid":1,"condition":"above","target":0.3}', 300_000_000),
            ('{"netuid":1,"condition":"above","target":"0.3"}', 300_000_000),
            ('{"netuid":1,"condition":"above","target":0.1}', 100_000_000),
            ('{"netuid":1,"condition":"above","target":1e-9}', 1),
        ):
            # FastAPI path: json.loads, then python-mode validation.
            model = CreateAlertRequest.model_validate(json.loads(raw))
            assert to_rao(model.target) == expected, raw

    def test_more_than_nine_decimals_is_rejected(self):
        import pytest as _pytest
        from pydantic import ValidationError

        from notifications.api.models import CreateAlertRequest, PatchAlertRequest

        with _pytest.raises(ValidationError):
            CreateAlertRequest(netuid=1, condition="above", target="0.0000000015")
        with _pytest.raises(ValidationError):
            PatchAlertRequest(target="0.0000000015")
        assert PatchAlertRequest(target="0.000000001").target is not None

    def test_metric_reason_is_bounded(self):
        from notifications.deliverer import metric_reason

        assert metric_reason("DeviceNotRegistered") == "DeviceNotRegistered"
        assert metric_reason("request:expo returned 400: whatever body") == "other"
        assert metric_reason(None) == "other"
