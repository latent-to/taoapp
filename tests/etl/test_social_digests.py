"""Discord digests and X posts: markup, leak checks, summary validation, scraper, rows."""

import asyncio
from datetime import date, datetime, timedelta, timezone

import pytest

from etl.python import inserter_social_analytics as inserter
from etl.python.social_analytics import discord_scraper
from etl.python.social_analytics.discord_data_evaluator import (
    Digest,
    DigestError,
    DigestPoint,
    build_model_input,
    clip,
    validate_digest,
)
from etl.python.social_analytics.discord_markup import (
    FILE_PLACEHOLDER,
    LINK_PLACEHOLDER,
    find_leaks,
    resolve_markup,
    scrub_links,
)
from etl.python.social_analytics.discord_scraper import (
    DiscordChannelScraper,
    DiscordMessage,
    DiscordScrapeError,
    parse_message,
    snowflake_for,
)
from etl.python.social_analytics.subnet_discord_mapping import SubnetChannels
from etl.python.social_analytics.x_posts import parse_post_time, post_rows

UTC = timezone.utc


def _message(message_id, content, minute=0, author="alice", reply_to=None, **kw):
    return DiscordMessage(
        message_id=message_id,
        author_id=kw.get("author_id", author),
        author_name=author,
        author_is_bot=kw.get("bot", False),
        content=content,
        timestamp=datetime(2026, 9, 30, 12, minute, tzinfo=UTC),
        reply_to_id=reply_to,
        mention_names=kw.get("mentions", {}),
    )


# --- markup -------------------------------------------------------------------


def test_resolve_markup_turns_every_token_into_text():
    text = resolve_markup(
        "hi <@1> <@!2> <@3> in <#10> <#11> by <@&99> at <t:1700000000:R> <:gm:5> <a:wave:6>",
        {"1": "Kat", "2": "Bob"},
        {"10": "general"},
    )
    assert text == (
        "hi @Kat @Bob someone in #general #channel by @role "
        "at 2023-11-14T22:13:20Z :gm: :wave:"
    )


def test_links_and_real_domains_become_placeholders_but_dotted_usernames_stay():
    text = scrub_links(
        "claim at evil.xyz or https://x.com/a, ping joseph.lay, version v0.3.6, Next.js"
    )
    assert text == (
        f"claim at {LINK_PLACEHOLDER} or {LINK_PLACEHOLDER} ping joseph.lay, "
        "version v0.3.6, Next.js"
    )


@pytest.mark.parametrize(
    "text",
    ["claim at evil.xyz", "go to пример.рф", "visit xn--80ak6aa92e.com", "bücher.de"],
)
def test_domains_including_international_ones_are_caught(text):
    assert LINK_PLACEHOLDER in scrub_links(text)
    assert find_leaks(text) == ["domain"]


def test_code_file_names_become_a_file_placeholder_never_a_domain():
    assert scrub_links("update miner.py, run.sh and README.md") == (
        f"update {FILE_PLACEHOLDER}, {FILE_PLACEHOLDER} and {FILE_PLACEHOLDER}"
    )
    # A scam on a file-like TLD is not a domain to the model either.
    assert scrub_links("claim at rewards.sh") == f"claim at {FILE_PLACEHOLDER}"
    # The model's output is still checked strictly.
    assert find_leaks("claim at rewards.sh") == ["domain"]


@pytest.mark.parametrize(
    "domain", ["Taoclaim.Xyz", "tao-rewards.Io", "evil.Xyz", "EVIL.XYZ", "deployed.No"]
)
def test_a_capital_letter_never_gets_a_domain_past_the_scrub(domain):
    assert scrub_links(f"claim at {domain} today") == (
        f"claim at {LINK_PLACEHOLDER} today"
    )
    assert find_leaks(f"claim at {domain} today") == ["domain"]


def test_a_capital_letter_on_a_file_tld_is_still_a_placeholder():
    assert scrub_links("claim at Rewards.Sh") == f"claim at {FILE_PLACEHOLDER}"


def test_placeholders_in_the_models_output_are_leaks():
    assert find_leaks(f"notes at {LINK_PLACEHOLDER}") == ["placeholder"]
    assert find_leaks(f"edit {FILE_PLACEHOLDER}") == ["placeholder"]


def test_find_leaks_names_each_kind():
    assert find_leaks("tagging user 461070713080512513") == ["long_digits"]
    assert find_leaks("hotkey 5ECYdR9iBW2sZxZN55CMP4kG4XNvsm4v9EeAzzzzzzzzzzzz") == [
        "ss58_address"
    ]
    assert find_leaks("hash 0xdeadbeefdeadbeefdeadbeef") == ["hex_hash"]
    assert find_leaks("see https://evil.xyz/claim") == ["url", "domain"]
    assert find_leaks("airdrop at evil.xyz") == ["domain"]
    assert find_leaks("joseph.lay shipped v0.3.7 and max 4611686018") == []


# --- summary validation -------------------------------------------------------


def test_clip_cuts_at_a_word_boundary():
    assert clip("short", 10) == "short"
    assert clip("one two three four", 12) == "one two…"


def test_validate_digest_maps_refs_to_message_ids():
    digest = validate_digest(
        {
            "headline": "Race 11 moved to Oct 2",
            "points": [{"text": "Submissions paused", "refs": ["m1", "m2", "m1"]}],
        },
        {"m1": "111", "m2": "222"},
    )
    assert digest.headline == "Race 11 moved to Oct 2"
    assert [(p.text, p.sources) for p in digest.points] == [
        ("Submissions paused", ["111", "222"])
    ]


def test_validate_digest_drops_points_with_unknown_refs_or_leaks():
    digest = validate_digest(
        {
            "headline": "Update",
            "points": [
                {"text": "made up", "refs": ["m9"]},
                {"text": "half real", "refs": ["m1", "m9"]},
                {"text": "no source", "refs": []},
                {"text": "claim at evil.xyz", "refs": ["m1"]},
                {"text": "real one", "refs": ["m1"]},
                {"text": "two", "refs": ["m1"]},
                {"text": "three", "refs": ["m1"]},
                {"text": "four", "refs": ["m1"]},
            ],
        },
        {"m1": "111"},
    )
    assert [p.text for p in digest.points] == ["real one", "two", "three"]


@pytest.mark.parametrize(
    "raw",
    [
        {"headline": "ok", "points": [{"text": "x", "refs": ["m9"]}]},
        {"headline": "ok", "points": []},
        {"headline": "ok", "points": "oops"},
        {"headline": "ok", "points": [["x"]]},
        {"headline": "ok", "points": [{"text": "x", "refs": "m1"}]},
        [1, 2],
    ],
)
def test_validate_digest_fails_the_day_when_nothing_is_backed(raw):
    with pytest.raises(DigestError):
        validate_digest(raw, {"m1": "111"})


@pytest.mark.parametrize("headline", ["", "claim at evil.xyz", "see [link]"])
def test_a_bad_headline_falls_back_to_the_first_point(headline):
    digest = validate_digest(
        {
            "headline": headline,
            "points": [{"text": "Race 11 moved to Oct 2 at 12pm PT", "refs": ["m1"]}],
        },
        {"m1": "111"},
    )
    assert digest.headline == "Race 11 moved to Oct 2 at 12pm PT"


def test_model_input_has_keys_resolved_text_and_no_raw_ids():
    data, key_to_id = build_model_input(
        [
            _message("111", "release <@1> at evil.xyz", minute=0),
            _message("222", "thanks", minute=1, author="bob", reply_to="111"),
        ],
        {},
    )
    assert key_to_id == {"m1": "111", "m2": "222"}
    assert "111" not in data and "evil.xyz" not in data
    assert '"reply_to": "m1"' in data and "someone" in data


# --- scraper ------------------------------------------------------------------


def _raw(message_id, minute, content="hi", type_=0, **kw):
    return {
        "id": message_id,
        "type": type_,
        "content": content,
        "timestamp": f"2026-09-30T12:{minute:02d}:00.000000+00:00",
        "author": {
            "id": kw.get("author_id", "u1"),
            "username": "u",
            **kw.get("author", {}),
        },
        "mentions": kw.get("mentions", []),
        "attachments": kw.get("attachments", []),
        "message_reference": kw.get("reference"),
    }


def test_parse_message_keeps_discussion_and_drops_notices():
    assert parse_message(_raw("1", 0, type_=7), "c") is None
    assert parse_message(_raw("1", 0, content=""), "c") is None
    assert parse_message(_raw("1", 0, content="", attachments=[{}]), "c").content == (
        "[attachment]"
    )
    reply = parse_message(
        _raw(
            "2",
            0,
            type_=19,
            reference={"message_id": "1"},
            mentions=[{"id": "9", "username": "kat", "global_name": "Kat"}],
        ),
        "c",
    )
    assert reply.reply_to_id == "1" and reply.mention_names == {"9": "Kat"}
    relay = _raw("3", 0, author={"username": "mogmachine"})
    assert parse_message(relay, "1368959417936252998") is None
    assert parse_message(relay, "c") is not None
    no_username = _raw("4", 0)
    no_username["author"] = {"id": "u9", "global_name": "Nine"}
    assert parse_message(no_username, "c").author_name == "Nine"


def _scraper_with(responses):
    """A scraper whose _get answers from a list of (path, params) -> result."""
    scraper = DiscordChannelScraper(token="t")
    calls = []

    async def fake_get(session, path, params=None):
        calls.append((path, params))
        result = responses.pop(0)
        if isinstance(result, Exception):
            raise result
        return result

    scraper._get = fake_get
    return scraper, calls


START = datetime(2026, 9, 30, tzinfo=UTC)
END = START + timedelta(days=1)
# A message id from inside the scraped day: the channel was active then.
RECENT_ID = str(snowflake_for(START + timedelta(hours=12)))


def test_scrape_range_pages_from_end_and_stops_at_start():
    page = [_raw(str(100 + m), m) for m in (59, 30, 1)]
    older = {
        "id": "50",
        "type": 0,
        "content": "old",
        "timestamp": "2026-09-29T23:59:00+00:00",
        "author": {"id": "u"},
    }
    scraper, calls = _scraper_with(
        [{"last_message_id": RECENT_ID}, [page[0]], page + [older]]
    )
    messages = asyncio.run(scraper.scrape_range("c", START, END))
    assert [m.message_id for m in messages] == ["101", "130", "159"]
    assert calls[2][1] == {"limit": 100, "before": str(snowflake_for(END))}


def test_scrape_range_fails_when_a_later_page_fails():
    full_page = [_raw(str(1000 - i), 59 - (i % 59)) for i in range(100)]
    scraper, _ = _scraper_with(
        [
            {"last_message_id": RECENT_ID},
            [full_page[0]],
            full_page,
            DiscordScrapeError("Discord API 500"),
        ]
    )
    with pytest.raises(DiscordScrapeError):
        asyncio.run(scraper.scrape_range("c", START, END))


def test_scrape_range_reports_unreadable_channel_instead_of_quiet():
    scraper, _ = _scraper_with([{"last_message_id": RECENT_ID}, []])
    with pytest.raises(DiscordScrapeError, match="cannot read"):
        asyncio.run(scraper.scrape_range("c", START, END))


def test_scrape_range_of_a_channel_without_messages_is_empty():
    scraper, _ = _scraper_with([{"last_message_id": None}])
    assert asyncio.run(scraper.scrape_range("c", START, END)) == []


class _Response:
    def __init__(self, status, body):
        self.status, self._body = status, body

    async def json(self):
        return self._body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


class _Session:
    def __init__(self, responses):
        self.responses = responses

    def get(self, url, headers=None, params=None):
        return self.responses.pop(0)


def test_get_waits_out_rate_limits_and_raises_on_errors(monkeypatch):
    async def no_sleep(_):
        return None

    monkeypatch.setattr(discord_scraper.asyncio, "sleep", no_sleep)
    scraper = DiscordChannelScraper(token="t")
    session = _Session([_Response(429, {"retry_after": 0.1}), _Response(200, [1])])
    assert asyncio.run(scraper._get(session, "/x")) == [1]
    with pytest.raises(DiscordScrapeError, match="403"):
        asyncio.run(scraper._get(_Session([_Response(403, {})]), "/x"))


def test_get_retries_server_errors(monkeypatch):
    async def no_sleep(_):
        return None

    monkeypatch.setattr(discord_scraper.asyncio, "sleep", no_sleep)
    scraper = DiscordChannelScraper(token="t")
    session = _Session([_Response(502, {}), _Response(503, {}), _Response(200, [7])])
    assert asyncio.run(scraper._get(session, "/x")) == [7]
    failing = _Session(
        [_Response(500, {}) for _ in range(discord_scraper.MAX_ATTEMPTS)]
    )
    with pytest.raises(DiscordScrapeError, match="API 500"):
        asyncio.run(scraper._get(failing, "/x"))


def test_get_does_not_wait_after_the_last_attempt(monkeypatch):
    waits = []

    async def record_sleep(seconds):
        waits.append(seconds)

    monkeypatch.setattr(discord_scraper.asyncio, "sleep", record_sleep)
    scraper = DiscordChannelScraper(token="t")
    scraper.request_delay = 0
    failing = _Session(
        [_Response(500, {}) for _ in range(discord_scraper.MAX_ATTEMPTS)]
    )
    with pytest.raises(DiscordScrapeError, match="API 500"):
        asyncio.run(scraper._get(failing, "/x"))
    backoff = [seconds for seconds in waits if seconds]
    assert backoff == [2**n for n in range(discord_scraper.MAX_ATTEMPTS - 1)]


def test_scrape_range_of_a_channel_silent_since_start_is_empty_without_reading():
    old_id = str(snowflake_for(START - timedelta(days=3)))
    scraper, calls = _scraper_with([{"last_message_id": old_id}])
    assert asyncio.run(scraper.scrape_range("c", START, END)) == []
    assert len(calls) == 1


def test_scrape_range_reports_hidden_message_content_instead_of_quiet():
    hidden = [_raw(str(100 + m), m, content="") for m in (30, 10)]
    scraper, _ = _scraper_with(
        [{"last_message_id": RECENT_ID}, [hidden[0]], hidden, []]
    )
    with pytest.raises(DiscordScrapeError, match="Message Content"):
        asyncio.run(scraper.scrape_range("c", START, END))


def test_get_turns_timeouts_into_scrape_errors(monkeypatch):
    async def no_sleep(_):
        return None

    class _TimeoutSession:
        def get(self, url, headers=None, params=None):
            raise asyncio.TimeoutError()

    monkeypatch.setattr(discord_scraper.asyncio, "sleep", no_sleep)
    with pytest.raises(DiscordScrapeError, match="TimeoutError"):
        asyncio.run(DiscordChannelScraper(token="t")._get(_TimeoutSession(), "/x"))


def test_snowflake_matches_discord_epoch():
    assert snowflake_for(datetime(2015, 1, 1, tzinfo=UTC)) == 0
    moment = datetime(2026, 10, 1, 17, 12, 35, 900000, tzinfo=UTC)
    assert snowflake_for(moment) >> 22 == 1555266193168933026 >> 22


# --- rows ---------------------------------------------------------------------


def test_ok_always_outranks_quiet_and_newer_wins():
    early = datetime(2026, 9, 30, tzinfo=UTC)
    late = early + timedelta(hours=5)
    assert inserter.digest_version("ok", early) > inserter.digest_version("quiet", late)
    assert inserter.digest_version("ok", late) > inserter.digest_version("ok", early)


def test_days_to_cover_are_complete_utc_days_oldest_first():
    assert inserter.days_to_cover(2, date(2026, 10, 2)) == [
        date(2026, 9, 30),
        date(2026, 10, 1),
    ]


def test_digest_row_counts_people_without_bots():
    messages = [
        _message("1", "a", author="a"),
        _message("2", "b", author="a"),
        _message("3", "c", author="bot", bot=True),
    ]
    now = datetime(2026, 10, 1, tzinfo=UTC)
    row = inserter.digest_row(15, date(2026, 9, 30), "c1", messages, None, now)
    assert dict(zip(inserter.DIGEST_COLUMNS, row)) | {"version": 0} == {
        "netuid": 15,
        "day": date(2026, 9, 30),
        "server_id": "799672011265015819",
        "channel_id": "c1",
        "status": "quiet",
        "headline": "",
        "points": [],
        "total_messages": 3,
        "unique_authors": 1,
        "generated_at": now,
        "version": 0,
    }


def test_post_rows_take_the_id_from_the_url_and_dedupe():
    fetched = datetime(2026, 10, 1, tzinfo=UTC)
    rows = post_rows(
        15,
        [
            {
                "url": "https://x.com/oro/status/42",
                "datetime": "2026-09-29T04:44:44",
                "text": "a &amp; b",
                "username": "oro",
            },
            {
                "url": "https://twitter.com/oro/status/42",
                "datetime": "Tue Sep 29 04:44:44 +0000 2026",
                "text": "a &amp; b",
            },
            {"url": "https://x.com/oro", "datetime": "2026-09-29T04:44:44"},
            {"url": "https://x.com/oro/status/43", "datetime": ""},
        ],
        fetched,
    )
    assert len(rows) == 1
    assert rows[0][1] == "42" and rows[0][5] == "a & b"
    assert rows[0][6] == datetime(2026, 9, 29, 4, 44, 44, tzinfo=UTC)


def test_parse_post_time_reads_both_sources_in_utc():
    assert parse_post_time("Tue Dec 10 07:00:30 +0000 2024") == datetime(
        2024, 12, 10, 7, 0, 30, tzinfo=UTC
    )
    assert parse_post_time("2026-09-29T04:44:44Z").tzinfo == UTC
    assert parse_post_time("garbage") is None


def test_run_keeps_going_after_one_subnet_fails(monkeypatch):
    """A crash in one subnet (scrape or insert) never stops the rest of the run."""
    from etl.python.social_analytics.subnet_discord_mapping import SubnetChannels

    async def channels():
        return SubnetChannels({1: "c1", 2: "c2", 3: "c3"}, {})

    async def scrape(self, channel_id, start, end):
        if channel_id == "c1":
            raise RuntimeError("unexpected crash")
        return []

    class FakeClient:
        def __init__(self):
            self.inserted = []

        async def query(self, sql, parameters=None):
            class R:
                result_rows = []

            return R()

        async def insert(self, table, rows, column_names=None):
            if table == "social.discord_digests" and rows[0][0] == 2:
                raise ConnectionError("insert failed")
            self.inserted.append((table, rows))

    client = FakeClient()

    class Conn:
        async def __aenter__(self):
            return client

        async def __aexit__(self, *exc):
            return False

    monkeypatch.setattr(inserter, "fetch_subnet_channels", channels)
    monkeypatch.setattr(
        inserter.DiscordChannelScraper, "__init__", lambda self, token=None: None
    )
    monkeypatch.setattr(inserter.DiscordChannelScraper, "scrape_range", scrape)
    monkeypatch.setattr(
        inserter.DiscordDigestWriter, "__init__", lambda self, api_key=None: None
    )
    monkeypatch.setattr(inserter, "SUBNET_MAPPING", {})
    monkeypatch.setattr(inserter, "scrape_x_tweets", lambda netuid: [])
    monkeypatch.setattr(inserter, "clickhouse_conn", lambda: Conn())

    async def verify(_):
        return None

    monkeypatch.setattr(inserter, "verify_social_tables", verify)

    report = asyncio.run(inserter.run(inserter.parse_args(["--days", "1"])))

    errors = {(e.netuid, e.detail.split(":")[0]) for e in report if e.status == "error"}
    assert (1, "RuntimeError") in errors
    assert (2, "insert failed, ConnectionError") in errors
    assert [
        rows[0][0]
        for table, rows in client.inserted
        if table == "social.discord_digests"
    ] == [3]
    # Two subnets failed and the third was only quiet: nothing proves the
    # pipeline works, so the run counts as an outage.
    assert inserter.is_outage(report)


def test_one_failing_day_keeps_the_other_days():
    day1, day2 = date(2026, 9, 29), date(2026, 9, 30)

    class Scraper:
        async def scrape_range(self, channel_id, start, end):
            return [
                DiscordMessage(
                    "1",
                    "a",
                    "A",
                    False,
                    "x",
                    datetime(2026, 9, 29, 12, tzinfo=UTC),
                    None,
                ),
                DiscordMessage(
                    "2",
                    "a",
                    "A",
                    False,
                    "y",
                    datetime(2026, 9, 30, 12, tzinfo=UTC),
                    None,
                ),
            ]

    class Writer:
        def write(self, messages, names):
            if messages[0].message_id == "2":
                raise AttributeError("'list' object has no attribute 'get'")
            return Digest("H", [DigestPoint("P", ["1"])])

    rows, entries = asyncio.run(
        inserter.digest_subnet(
            1, "c", [day1, day2], SubnetChannels({}, {}), Scraper(), Writer()
        )
    )
    assert [r[1] for r in rows] == [day1]
    assert [(e.day, e.status) for e in entries] == [(day1, "ok"), (day2, "error")]


def test_report_status_not_text_decides_errors_and_outage():
    ok = inserter.ReportEntry(
        5, "discord", "ok", "40 messages, Validator error fixed", date(2026, 10, 1)
    )
    failed = inserter.ReportEntry(
        6, "discord", "error", "DiscordScrapeError: 403", date(2026, 10, 1)
    )
    assert not inserter.is_outage([ok, failed])
    assert inserter.is_outage([failed])
    assert inserter.is_outage(
        [inserter.ReportEntry(None, "mapping", "error", "no token")]
    )
    x_ok = inserter.ReportEntry(8, "x", "ok", "3 posts")
    x_failed = inserter.ReportEntry(7, "x", "error", "XScrapeError: boom")
    assert inserter.is_outage([ok, x_failed])
    assert not inserter.is_outage([ok, x_ok, x_failed])


def test_quiet_days_do_not_hide_a_summarizer_outage():
    quiet = inserter.ReportEntry(1, "discord", "quiet", "0 messages", date(2026, 10, 1))
    failed = inserter.ReportEntry(
        2, "discord", "error", "DigestError: x", date(2026, 10, 1)
    )
    ok = inserter.ReportEntry(3, "discord", "ok", "5 messages, H", date(2026, 10, 1))
    assert inserter.is_outage([quiet, failed])
    assert not inserter.is_outage([quiet, failed, ok])
    assert not inserter.is_outage([quiet])


def test_a_second_run_with_only_permanent_errors_is_not_an_outage():
    day, earlier = date(2026, 10, 1), date(2026, 9, 30)
    quiet = inserter.ReportEntry(1, "discord", "quiet", "0 messages", day)
    failed = inserter.ReportEntry(2, "discord", "error", "DiscordScrapeError: 403", day)

    def summarized(on):
        return inserter.ReportEntry(None, "discord", "skipped", "90 subnets", on)

    assert inserter.is_outage([quiet, failed])
    assert not inserter.is_outage([summarized(day), quiet, failed])
    # A digest of an earlier day says nothing about the day that failed.
    assert inserter.is_outage([summarized(earlier), quiet, failed])
    assert not inserter.is_outage([summarized(day)])
    # A missing key is an outage whatever is already stored.
    setup = inserter.ReportEntry(None, "setup", "error", "ValueError: no key")
    assert inserter.is_outage([summarized(day), setup])


def test_missing_groq_key_still_collects_x_posts(monkeypatch):
    async def channels():
        return SubnetChannels({1: "c1"}, {})

    def no_key(self, api_key=None):
        raise ValueError("GROQ_API_KEY is not set")

    monkeypatch.setattr(inserter, "fetch_subnet_channels", channels)
    monkeypatch.setattr(
        inserter.DiscordChannelScraper, "__init__", lambda self, token=None: None
    )
    monkeypatch.setattr(inserter.DiscordDigestWriter, "__init__", no_key)
    monkeypatch.setattr(inserter, "SUBNET_MAPPING", {1: "acct"})
    monkeypatch.setattr(
        inserter,
        "scrape_x_tweets",
        lambda netuid: [
            {"url": "https://x.com/a/status/1", "datetime": "2026-09-29T04:44:44"}
        ],
    )

    report = asyncio.run(
        inserter.run(inserter.parse_args(["--days", "1", "--dry-run"]))
    )

    assert [(e.source, e.status) for e in report] == [("setup", "error"), ("x", "ok")]
    assert str(report[0]).startswith(
        "all subnets setup error: ValueError: GROQ_API_KEY"
    )
    assert inserter.is_outage(report)


def test_main_fails_the_job_when_nothing_could_be_read(monkeypatch):
    async def total_outage(args):
        return [
            inserter.ReportEntry(
                1, "discord", "error", "DigestError: x", date(2026, 10, 1)
            )
        ]

    monkeypatch.setattr(inserter, "run", total_outage)
    with pytest.raises(SystemExit) as exit_info:
        asyncio.run(inserter.main(["--days", "1"]))
    assert exit_info.value.code == 1


def test_hidden_content_majority_fails_but_a_few_odd_messages_do_not():
    visible = _raw("100", 30, content="hey <@bot> are you there")
    hidden = [_raw(str(101 + i), 20 - i, content="") for i in range(2)]
    scraper, _ = _scraper_with(
        [{"last_message_id": RECENT_ID}, [visible], [visible] + hidden, []]
    )
    with pytest.raises(DiscordScrapeError, match="2 of 3"):
        asyncio.run(scraper.scrape_range("c", START, END))

    normal = [_raw(str(200 + i), 40 - i, content=f"msg {i}") for i in range(3)]
    odd = _raw("300", 5, content="")
    scraper, _ = _scraper_with(
        [{"last_message_id": RECENT_ID}, [normal[0]], normal + [odd], []]
    )
    messages = asyncio.run(scraper.scrape_range("c", START, END))
    assert [m.message_id for m in messages] == ["202", "201", "200"]


def test_embed_poll_and_forwarded_messages_are_read():
    embed = _raw("1", 0, content="")
    embed["embeds"] = [{"title": "Release v2.1", "description": "New scoring"}]
    poll = _raw("2", 0, content="")
    poll["poll"] = {"question": {"text": "Move race to Friday?"}}
    forward = _raw("3", 0, content="")
    forward["message_snapshots"] = [
        {"message": {"content": "Mainnet upgrade at 14:00"}}
    ]
    assert parse_message(embed, "c").content == "Release v2.1\nNew scoring"
    assert parse_message(poll, "c").content == "Poll: Move race to Friday?"
    assert parse_message(forward, "c").content == "Forwarded: Mainnet upgrade at 14:00"


def test_x_read_failures_are_errors_not_zero_posts(monkeypatch):
    class Failing:
        last_search_failed = True

        def get_user_tweets(self, username):
            return []

    class Empty:
        last_search_failed = False

        def get_user_tweets(self, username):
            return []

    monkeypatch.setattr(inserter, "SUBNET_MAPPING", {1: "acct"})

    monkeypatch.setattr(inserter, "create_x_api_scraper", lambda: Failing())
    with pytest.raises(inserter.XScrapeError):
        inserter.scrape_x_tweets(1)

    monkeypatch.setattr(inserter, "create_x_api_scraper", lambda: None)
    with pytest.raises(inserter.XScrapeError):
        inserter.scrape_x_tweets(1)

    monkeypatch.setattr(inserter, "create_x_api_scraper", lambda: Empty())
    assert inserter.scrape_x_tweets(1) == []


class _OkDaysClient:
    """A ClickHouse stand-in that already holds one ok day and records inserts."""

    def __init__(self, ok_rows):
        self.ok_rows = ok_rows
        self.inserted = []

    async def query(self, sql, parameters=None):
        rows = self.ok_rows

        class R:
            result_rows = rows

        return R()

    async def insert(self, table, rows, column_names=None):
        self.inserted.append((table, rows))


def _run_with_client(monkeypatch, client, argv):
    async def channels():
        return SubnetChannels({1: "c1"}, {})

    scraped = []

    async def scrape(self, channel_id, start, end):
        scraped.append((start.date(), end.date()))
        return []

    class Conn:
        async def __aenter__(self):
            return client

        async def __aexit__(self, *exc):
            return False

    async def verify(_):
        return None

    monkeypatch.setattr(inserter, "fetch_subnet_channels", channels)
    monkeypatch.setattr(
        inserter.DiscordChannelScraper, "__init__", lambda self, token=None: None
    )
    monkeypatch.setattr(inserter.DiscordChannelScraper, "scrape_range", scrape)
    monkeypatch.setattr(
        inserter.DiscordDigestWriter, "__init__", lambda self, api_key=None: None
    )
    monkeypatch.setattr(inserter, "SUBNET_MAPPING", {})
    monkeypatch.setattr(inserter, "clickhouse_conn", lambda: Conn())
    monkeypatch.setattr(inserter, "verify_social_tables", verify)
    report = asyncio.run(inserter.run(inserter.parse_args(argv)))
    return report, scraped


def test_days_that_already_have_an_ok_digest_are_skipped_unless_forced(monkeypatch):
    today = datetime.now(UTC).date()
    done = today - timedelta(days=1)

    report, _ = _run_with_client(
        monkeypatch, _OkDaysClient([(1, done)]), ["--days", "2"]
    )
    assert [(e.netuid, e.day, e.status) for e in report if e.source == "discord"] == [
        (None, done, "skipped"),
        (1, today - timedelta(days=2), "quiet"),
    ]

    report, _ = _run_with_client(
        monkeypatch, _OkDaysClient([(1, done)]), ["--days", "2", "--force"]
    )
    assert [e.day for e in report if e.source == "discord"] == [
        today - timedelta(days=2),
        done,
    ]
