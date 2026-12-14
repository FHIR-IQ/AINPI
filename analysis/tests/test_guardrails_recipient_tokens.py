"""recipient_token_status: open-sharing recipient expiry check."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from guardrails_audit import recipient_token_status  # noqa: E402

DAY = 86_400_000
NOW = 1_800_000_000_000


def rec(name, *days_from_now):
    return {"name": name, "tokens": [{"expiration_time": NOW + d * DAY} for d in days_from_now]}


def test_all_far_from_expiry_passes():
    ok, detail = recipient_token_status([rec("a", 90), rec("b", 30)], NOW)
    assert ok is True
    assert "2 open-sharing" in detail


def test_expiring_inside_window_fails():
    ok, detail = recipient_token_status([rec("a", 90), rec("b", 3)], NOW)
    assert ok is False
    assert "b expires in 3 day(s)" in detail
    assert "a " not in detail.split(".")[0]


def test_recipient_with_no_tokens_reads_as_expired():
    # An expired token drops out of the tokens list entirely.
    ok, detail = recipient_token_status([{"name": "ainpi-public", "tokens": []}], NOW)
    assert ok is False
    assert "ainpi-public expired" in detail


def test_past_expiry_fails():
    ok, detail = recipient_token_status([rec("a", -1)], NOW)
    assert ok is False and "a expired" in detail


def test_rotation_uses_newest_token():
    # Old token lapses in 2 days, new one has 90: not a failure.
    ok, _ = recipient_token_status([rec("datavant", 2, 90)], NOW)
    assert ok is True


def test_no_open_recipients_passes():
    ok, detail = recipient_token_status([], NOW)
    assert ok is True and "0 open-sharing" in detail
