import contextlib
import io

import pytest

from aidevteam.ui import UI
from aidevteam.watch import acquire_lock, has_work, release_lock


def test_has_work_seed(repo):
    assert has_work(repo) is True  # seed-задачи pending


def test_lock(repo):
    assert acquire_lock(repo) is True
    assert acquire_lock(repo) is False  # второй раз — занято живым pid
    release_lock(repo)
    assert acquire_lock(repo) is True
    release_lock(repo)


def test_pause_only_when_idle():
    from aidevteam.watch import _pause_seconds

    assert _pause_seconds(True, 300) == 0.0  # работа была — сразу следующий инкремент
    assert _pause_seconds(False, 300) == 300.0


def _set_interval(repo, seconds=7):
    (repo / "aidevteam.toml").write_text(
        f"[watch]\ninterval_sec = {seconds}\n", encoding="utf-8"
    )


def test_watch_continues_after_failed_cycle_and_sleeps(repo, monkeypatch):
    from aidevteam import cycle as cycle_mod
    from aidevteam import watch as watch_mod

    _set_interval(repo)
    events = []

    def fake_run_cycle(root, cfg, ui):
        events.append(("cycle", len([e for e in events if e[0] == "cycle"]) + 1))
        return 2

    sleeps = 0

    def fake_sleep(seconds):
        nonlocal sleeps
        sleeps += 1
        events.append(("sleep", seconds))
        if sleeps >= 2:
            raise KeyboardInterrupt

    monkeypatch.setattr(cycle_mod, "run_cycle", fake_run_cycle)
    monkeypatch.setattr(watch_mod.time, "sleep", fake_sleep)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = watch_mod.cmd_watch(repo, [], UI())
    assert code == 0
    assert [e for e in events if e[0] == "cycle"] == [("cycle", 1), ("cycle", 2)]
    assert events[:3] == [("cycle", 1), ("sleep", 7.0), ("cycle", 2)]
    assert "наблюдение продолжается" in buf.getvalue()


def test_watch_continues_after_cycle_exception(repo, monkeypatch):
    from aidevteam import cycle as cycle_mod
    from aidevteam import watch as watch_mod

    _set_interval(repo)
    events = []

    def fake_run_cycle(root, cfg, ui):
        tick = len([e for e in events if e[0] == "cycle"]) + 1
        events.append(("cycle", tick))
        if tick == 1:
            raise RuntimeError("авария этапа")
        return 0

    def fake_sleep(seconds):
        events.append(("sleep", seconds))
        if len([e for e in events if e[0] == "sleep"]) >= 2:
            raise KeyboardInterrupt

    monkeypatch.setattr(cycle_mod, "run_cycle", fake_run_cycle)
    monkeypatch.setattr(watch_mod.time, "sleep", fake_sleep)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = watch_mod.cmd_watch(repo, [], UI())
    assert code == 0
    assert events[:3] == [("cycle", 1), ("sleep", 7.0), ("cycle", 2)]
    assert "RuntimeError: авария этапа" in buf.getvalue()
    assert "наблюдение продолжается" in buf.getvalue()


@pytest.mark.parametrize("failure", ["code2", "exception"])
def test_watch_once_returns_zero_after_failure(repo, monkeypatch, failure):
    from aidevteam import cycle as cycle_mod
    from aidevteam import watch as watch_mod

    calls = []

    def fake_run_cycle(root, cfg, ui):
        calls.append(1)
        if failure == "code2":
            return 2
        raise RuntimeError("boom")

    def no_sleep(seconds):
        raise AssertionError("при --once пауза после сбоя не нужна")

    monkeypatch.setattr(cycle_mod, "run_cycle", fake_run_cycle)
    monkeypatch.setattr(watch_mod.time, "sleep", no_sleep)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = watch_mod.cmd_watch(repo, ["--once"], UI())
    assert code == 0
    assert len(calls) == 1
    assert "наблюдение продолжается" in buf.getvalue()


def test_watch_stops_on_keyboard_interrupt_code_130(repo, monkeypatch):
    from aidevteam import cycle as cycle_mod
    from aidevteam import watch as watch_mod

    calls = []

    def fake_run_cycle(root, cfg, ui):
        calls.append(1)
        return 130

    def no_sleep(seconds):
        raise AssertionError("после прерывания наблюдение не продолжается")

    monkeypatch.setattr(cycle_mod, "run_cycle", fake_run_cycle)
    monkeypatch.setattr(watch_mod.time, "sleep", no_sleep)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = watch_mod.cmd_watch(repo, [], UI())
    assert code == 130
    assert len(calls) == 1
    assert "наблюдение остановлено" in buf.getvalue()


def test_watch_keyboard_interrupt_stops_gracefully(repo, monkeypatch):
    from aidevteam import cycle as cycle_mod
    from aidevteam import watch as watch_mod

    def fake_run_cycle(root, cfg, ui):
        raise KeyboardInterrupt

    monkeypatch.setattr(cycle_mod, "run_cycle", fake_run_cycle)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = watch_mod.cmd_watch(repo, [], UI())
    assert code == 0
    assert "Наблюдение остановлено" in buf.getvalue()
