from pathlib import Path

from aidevteam import gitops
from aidevteam import tasks as taskmod
from aidevteam.config import Config
from aidevteam.cycle import run_cycle
from aidevteam.state import State, read_failure, read_journal
from aidevteam.team import AgentResult
from aidevteam.ui import UI

FAKE_OPENCODE = str(Path(__file__).parent / "fake_opencode")


def make_agent(repo, verdict="VERDICT: APPROVE"):
    calls = []

    def agent(root, role, prompt, timeout=0, session=None):
        calls.append(role)
        if role == "developer":
            appsrc = repo / "app" / "src"
            appsrc.mkdir(parents=True, exist_ok=True)
            (appsrc / "index.ts").write_text("// код от разработчика\n")
        if role == "reviewer":
            return AgentResult(True, f"замечаний нет\n{verdict}")
        if role == "analyst":
            (repo / "app" / "memory" / "facts" / "urok.md").write_text("# Урок\n")
        return AgentResult(True, "ok")

    return agent, calls


def test_happy_cycle(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    agent, calls = make_agent(repo)
    code = run_cycle(repo, Config(), UI(), agent=agent)
    assert code == 0
    assert "developer" in calls and "reviewer" in calls
    st = State.load(repo)
    assert st.cycles == 1 and st.last_processed_commit == gitops.head_sha(repo)
    tasks = taskmod.load_tasks(repo)
    assert tasks[0].status == "done" and tasks[1].status == "done"
    assert tasks[2].status == "pending"  # инкремент 2 не тронут
    author = gitops.run_git(repo, "log", "-1", "--format=%an")
    assert author.strip() == "aidevteam-agent"


def test_dirty_worktree_blocks(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    (repo / "random.txt").write_text("dirt")
    agent, _ = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 1


def test_inbox_committed_as_user(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    (repo / "specs" / "inbox" / "D-001-x.md").write_text(
        "---\nid: D-001\ntitle: X\nstatus: draft\n---\n\n## Описание\nтекст\n"
    )
    agent, _ = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 0
    log = gitops.run_git(repo, "log", "--format=%an %s")
    assert "Test User" in log  # черновик закоммичен от имени пользователя


def test_failed_developer_writes_failure(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)

    def agent(root, role, prompt, timeout=0, session=None):
        return AgentResult(False, "", None, "LLM недоступен")

    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    assert "EXECUTE" in read_failure(repo)


def test_sloppy_verdict_treated_as_issues(repo, monkeypatch):
    """Вердикт без строгой строки 'VERDICT: APPROVE' не считается одобрением."""
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    agent, _ = make_agent(repo, verdict="я бы дал APPROVE, но не уверен")
    code = run_cycle(repo, Config(), UI(), agent=agent)
    assert code == 0
    drafts = taskmod.load_drafts(repo)
    assert any("Замечания ревью" in d.title for d in drafts)


def test_run_respects_lock(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    from aidevteam.commands import dispatch_in
    from aidevteam.watch import acquire_lock, release_lock

    assert acquire_lock(repo)
    try:
        assert dispatch_in(repo, "run", []) == 1
    finally:
        release_lock(repo)


def test_preflight_lint_blocks(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    f = repo / "specs" / "001-mvp" / "tasks.md"
    f.write_text(
        f.read_text(encoding="utf-8").replace("- зависит: T-001", "- зависит: T-099"),
        encoding="utf-8",
    )
    gitops.commit_all(repo, "ломаем зависимости", "x", "x@x")
    agent, calls = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 1
    assert calls == []


def test_interrupt_graceful(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)

    def agent(root, role, prompt, timeout=0, session=None):
        raise KeyboardInterrupt

    code = run_cycle(repo, Config(), UI(), agent=agent)
    assert code == 130
    assert "прерван" in read_failure(repo).lower()
    journal = read_journal(repo, 5)
    assert len(journal) == 1 and journal[0]["ok"] is False


def test_unhandled_exception_in_stage_is_recorded(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)

    def agent(root, role, prompt, timeout=0, session=None):
        if role == "developer":
            raise RuntimeError("нештатный сбой этапа")
        return AgentResult(True, "ok")

    code = run_cycle(repo, Config(), UI(), agent=agent)
    assert code == 2
    failure = read_failure(repo)
    assert failure is not None
    assert "EXECUTE" in failure and "нештатный сбой этапа" in failure
    journal = read_journal(repo, 5)
    assert len(journal) == 1
    assert journal[0]["ok"] is False
    assert "EXECUTE" in journal[0]["summary"]
    assert "нештатный сбой этапа" in journal[0]["summary"]


def test_unhandled_exception_outside_stage_is_recorded(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)

    def boom(*args, **kwargs):
        raise ValueError("сбой вне обработчика этапа")

    monkeypatch.setattr(gitops, "head_sha", boom)
    agent, _ = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    failure = read_failure(repo)
    assert failure is not None
    assert "PREFLIGHT" in failure and "сбой вне обработчика этапа" in failure
    journal = read_journal(repo, 5)
    assert len(journal) == 1
    assert journal[0]["ok"] is False
    assert "сбой вне обработчика этапа" in journal[0]["summary"]


def test_cli_interrupt(monkeypatch, capsys):
    from aidevteam import cli, commands

    def boom(cmd, args):
        raise KeyboardInterrupt

    monkeypatch.setattr(commands, "dispatch", boom)
    assert cli.main(["status"]) == 130
    assert "Прервано" in capsys.readouterr().out


def test_no_work_exits_zero(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    for t in taskmod.load_tasks(repo):
        taskmod.mark_done(t)
    gitops.commit_all(repo, "все задачи done", "x", "x@x")
    st = State.load(repo)
    st.last_processed_commit = gitops.head_sha(repo)
    st.save(repo)
    agent, calls = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 0
    assert calls == []  # ни одного вызова агентов


def test_version_stage_bumps_app(repo, monkeypatch):
    import json

    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    (repo / "app" / "package.json").write_text(
        json.dumps({"name": "notebook", "version": "0.1.0", "scripts": {}})
    )
    gitops.commit_all(repo, "seed app pkg", "x", "x@x")
    agent, _ = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 0
    pkg = json.loads((repo / "app" / "package.json").read_text())
    assert pkg["version"] == "0.2.0"
    changelog = (repo / "app" / "CHANGELOG.md").read_text()
    assert "0.2.0" in changelog and "T-001" in changelog


def test_cycle_dsh_preflight(repo, monkeypatch):
    (repo / "aidevteam.toml").write_text(
        '[agents]\nbackend = "dsh"\n', encoding="utf-8"
    )
    roles = repo / "dsh" / "roles"
    roles.mkdir(parents=True)
    for role in ("analyst", "planner", "developer", "reviewer"):
        (roles / f"{role}.yml").write_text("- id: system-prompt\n", encoding="utf-8")
    gitops.commit_all(repo, "dsh roles", "x", "x@x")
    monkeypatch.setenv("AIDEVTEAM_DSH_BIN", str(Path(__file__).parent / "fake_dsh"))
    agent, calls = make_agent(repo)
    code = run_cycle(repo, Config.load(repo), UI(), agent=agent)
    assert code == 0
    assert "developer" in calls


def test_reviewer_cannot_modify_worktree(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)

    def agent(root, role, prompt, timeout=0, session=None):
        if role == "developer":
            src = repo / "app" / "src"
            src.mkdir(parents=True, exist_ok=True)
            (src / "index.ts").write_text("// ok\n")
        if role == "reviewer":
            (repo / "hack.txt").write_text("reviewer changed the worktree")
            return AgentResult(True, "VERDICT: APPROVE")
        return AgentResult(True, "ok")

    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    assert "РЕВЬЮЕР" in read_failure(repo).upper()


def test_version_stage_bumps_app_pyproject(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    (repo / "app" / "pyproject.toml").write_text(
        '[project]\nname = "tldw"\nversion = "0.1.0"\n', encoding="utf-8"
    )
    gitops.commit_all(repo, "seed app pyproject", "x", "x@x")
    agent, _ = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 0
    text = (repo / "app" / "pyproject.toml").read_text(encoding="utf-8")
    assert 'version = "0.2.0"' in text
    assert "0.2.0" in (repo / "app" / "CHANGELOG.md").read_text(encoding="utf-8")


def test_version_stage_syncs_package_dunder_version(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    pkg = repo / "app" / "tldw"
    pkg.mkdir(parents=True)
    (pkg / "__init__.py").write_text('__version__ = "0.1.0"\n')
    (repo / "app" / "pyproject.toml").write_text(
        '[project]\nname = "tldw"\nversion = "0.1.0"\n', encoding="utf-8"
    )
    gitops.commit_all(repo, "seed version pair", "x", "x@x")
    agent, _ = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 0
    assert '__version__ = "0.2.0"' in (pkg / "__init__.py").read_text(encoding="utf-8")


def test_cycle_prompts_and_developer_acceptance(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    f = repo / "specs" / "001-mvp" / "tasks.md"
    f.write_text(
        f.read_text(encoding="utf-8").replace(
            "- [ ] GET /health отвечает 200",
            "- GET /health отвечает 200\n- Модель заметки описана",
        ),
        encoding="utf-8",
    )
    gitops.commit_all(repo, "критерии обычным списком", "x", "x@x")
    taskmod.create_draft(repo, "Новая спека", "описание")
    prompts = []

    def agent(root, role, prompt, timeout=0, session=None):
        prompts.append((role, prompt))
        if role == "analyst" and "Разбери контекст" in prompt:
            spec = root / "specs" / "002-new"
            spec.mkdir()
            (spec / "spec.md").write_text("# Новая спека\n", encoding="utf-8")
            for d in taskmod.load_drafts(root):
                d.path.unlink()
        if role == "planner":
            spec = root / "specs" / "002-new"
            (spec / "plan.md").write_text("# План\n", encoding="utf-8")
            (spec / "tasks.md").write_text(
                "# Задачи\n\n## Текущий инкремент\n\n"
                "### T-001: Демо\n- тип: app\n- статус: pending\n- зависит: —\n"
                "- размер: S\n\n**Описание**\nдемо\n\n"
                "**Критерии приёмки**\n- готово\n\n## Бэклог\n",
                encoding="utf-8",
            )
        if role == "developer":
            appsrc = root / "app" / "src"
            appsrc.mkdir(parents=True, exist_ok=True)
            (appsrc / "index.ts").write_text("// код от разработчика\n")
        if role == "reviewer":
            return AgentResult(True, "замечаний нет\nVERDICT: APPROVE")
        return AgentResult(True, "ok")

    assert run_cycle(repo, Config(), UI(), agent=agent) == 0
    analyze_prompt = next(
        p for r, p in prompts if r == "analyst" and "Разбери контекст" in p
    )
    plan_prompt = next(p for r, p in prompts if r == "planner")
    for prompt in (analyze_prompt, plan_prompt):
        assert "обычным списком" in prompt
        assert "без чекбоксов" in prompt
        assert "- [ ]" in prompt and "- [x]" in prompt
        assert "задачи-приёмки" in prompt
        assert "evidence" in prompt
    developer_prompts = [p for r, p in prompts if r == "developer"]
    t1_prompt = next(p for p in developer_prompts if "Выполни задачу T-001" in p)
    assert "- GET /health отвечает 200" in t1_prompt
    assert "- Модель заметки описана" in t1_prompt
    t2_prompt = next(p for p in developer_prompts if "Выполни задачу T-002" in p)
    assert "- CRUD функций хранилища покрыт тестами" in t2_prompt
    assert all("[ ]" not in p and "[x]" not in p for p in developer_prompts)


def test_version_stage_fails_when_gates_go_red_after_bump(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    app = repo / "app"
    (repo / ".gitignore").write_text(".aidevteam/\n", encoding="utf-8")
    (app / "pyproject.toml").write_text(
        '[project]\nname = "tldw"\nversion = "0.1.0"\n', encoding="utf-8"
    )
    (app / "test_version_locked.py").write_text(
        "def test_version_locked():\n"
        "    text = open('pyproject.toml', encoding='utf-8').read()\n"
        "    assert 'version = \"0.1.0\"' in text\n"
    )
    gitops.commit_all(repo, "seed locked version", "x", "x@x")
    base = gitops.head_sha(repo)
    agent, _ = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    failure = read_failure(repo)
    assert "VERSION" in failure.upper()
    # Проверенная работа закрыта штатным коммитом без повторного bump.
    assert gitops.run_git(repo, "log", "--format=%s", f"{base}..HEAD").splitlines() == [
        "feat(app): цикл 1 — T-001, T-002"
    ]
    text = (app / "pyproject.toml").read_text(encoding="utf-8")
    assert 'version = "0.2.0"' in text and 'version = "0.3.0"' not in text
    changelog = (app / "CHANGELOG.md").read_text(encoding="utf-8")
    assert changelog.count("## 0.2.0") == 1
    assert changelog.count("T-001 Каркас приложения") == 1
    assert changelog.count("T-002 Модель заметки и хранилище") == 1
    assert gitops.dirty_paths(repo) == []
    head = gitops.head_sha(repo)
    assert State.load(repo).last_processed_commit == head
    journal = read_journal(repo, 5)
    assert len(journal) == 1
    assert journal[0]["ok"] is False and journal[0]["commit"] == head
    assert "VERSION" in journal[0]["summary"]


def test_empty_commit_cycle_ok(repo, monkeypatch):
    """Пустой COMMIT после актуализации артефактов — штатный пропуск, ok:true."""
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    for t in taskmod.load_tasks(repo):
        taskmod.mark_done(t)
    (repo / ".gitignore").write_text(".aidevteam/\n", encoding="utf-8")
    st = State.load(repo)
    st.last_processed_commit = gitops.head_sha(repo)
    st.save(repo)
    gitops.commit_paths(
        repo, ["specs/001-mvp/tasks.md", ".gitignore"], "все задачи done", "x", "x@x"
    )
    head = gitops.head_sha(repo)
    calls = []

    def agent(root, role, prompt, timeout=0, session=None):
        calls.append(role)
        return AgentResult(True, "ok")

    assert run_cycle(repo, Config(), UI(), agent=agent) == 0
    assert "analyst" in calls
    assert gitops.head_sha(repo) == head  # нового коммита нет
    st = State.load(repo)
    assert st.cycles == 1 and st.last_processed_commit == head
    journal = read_journal(repo, 5)
    assert len(journal) == 1
    assert journal[0]["ok"] is True and journal[0]["commit"] == head


def _seed_app_package(repo, version="0.1.0"):
    import json

    (repo / ".gitignore").write_text(".aidevteam/\n", encoding="utf-8")
    app = repo / "app"
    app.mkdir(parents=True, exist_ok=True)
    (app / "package.json").write_text(
        json.dumps({"name": "notebook", "version": version, "scripts": {}}),
        encoding="utf-8",
    )
    gitops.commit_all(repo, "seed app package", "x", "x@x")


def _assert_closed_work(repo, base, failure_stage, failure_text):
    import json

    assert gitops.run_git(repo, "log", "--format=%s", f"{base}..HEAD").splitlines() == [
        "feat(app): цикл 1 — T-001, T-002"
    ]
    pkg = json.loads((repo / "app" / "package.json").read_text(encoding="utf-8"))
    assert pkg["version"] == "0.2.0"
    changelog = (repo / "app" / "CHANGELOG.md").read_text(encoding="utf-8")
    assert changelog.count("## 0.2.0") == 1
    assert changelog.count("T-001 Каркас приложения") == 1
    assert changelog.count("T-002 Модель заметки и хранилище") == 1
    assert gitops.dirty_paths(repo) == []
    head = gitops.head_sha(repo)
    assert State.load(repo).last_processed_commit == head
    failure = read_failure(repo)
    assert failure is not None
    assert failure_stage in failure and failure_text in failure
    journal = read_journal(repo, 5)
    assert len(journal) == 1
    assert journal[0]["ok"] is False
    assert journal[0]["commit"] == head and journal[0]["commit"]
    assert failure_stage in journal[0]["summary"]
    assert failure_text in journal[0]["summary"]


def test_learn_failure_after_verify_closes_work(repo, monkeypatch):
    """Сбой LEARN (dsh: TIMEOUT) после зелёного VERIFY закрывает работу."""
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    _seed_app_package(repo)
    base = gitops.head_sha(repo)

    def agent(root, role, prompt, timeout=0, session=None):
        if role == "developer":
            src = repo / "app" / "src"
            src.mkdir(parents=True, exist_ok=True)
            (src / "index.ts").write_text("// код от разработчика\n", encoding="utf-8")
        if role == "reviewer":
            return AgentResult(True, "замечаний нет\nVERDICT: APPROVE")
        if role == "analyst" and "Ретроспектива" in prompt:
            return AgentResult(False, "", None, "dsh: TIMEOUT")
        return AgentResult(True, "ok")

    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    _assert_closed_work(repo, base, "LEARN", "dsh: TIMEOUT")
    assert not any(
        line.startswith("wip:") for line in
        gitops.run_git(repo, "log", "--format=%s").splitlines()
    )


def test_commit_failure_after_verify_closes_work(repo, monkeypatch):
    """Сбой COMMIT (хук один раз) после VERIFY закрывается вторым штатным коммитом."""
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    _seed_app_package(repo)
    hook = repo / ".git" / "hooks" / "pre-commit"
    hook.write_text(
        "#!/bin/sh\n"
        "if [ ! -f .git/hook-fired ]; then\n"
        "  touch .git/hook-fired\n"
        "  echo 'pre-commit hook failed' >&2\n"
        "  exit 1\n"
        "fi\n"
        "exit 0\n",
        encoding="utf-8",
    )
    hook.chmod(0o755)
    base = gitops.head_sha(repo)
    agent, _ = make_agent(repo)

    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    _assert_closed_work(repo, base, "COMMIT", "pre-commit hook failed")


def test_closing_commit_failure_reports_both_reasons(repo, monkeypatch):
    """Если не удался и закрывающий коммит — в отчёте обе причины, код 2."""
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    _seed_app_package(repo)
    hook = repo / ".git" / "hooks" / "pre-commit"
    hook.write_text(
        "#!/bin/sh\n"
        "n=$(cat .git/hook-count 2>/dev/null || echo 0)\n"
        "n=$((n + 1))\n"
        "echo $n > .git/hook-count\n"
        "if [ \"$n\" -eq 1 ]; then\n"
        "  echo 'normal commit failed' >&2\n"
        "else\n"
        "  echo 'closing commit failed' >&2\n"
        "fi\n"
        "exit 1\n",
        encoding="utf-8",
    )
    hook.chmod(0o755)
    base = gitops.head_sha(repo)
    agent, _ = make_agent(repo)

    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    assert gitops.head_sha(repo) == base
    failure = read_failure(repo)
    assert "COMMIT" in failure
    assert "normal commit failed" in failure
    assert "closing commit failed" in failure
    journal = read_journal(repo, 5)
    assert len(journal) == 1
    assert journal[0]["ok"] is False and journal[0]["commit"] is None
    assert "normal commit failed" in journal[0]["summary"]
    assert "closing commit failed" in journal[0]["summary"]
    assert (repo / ".git" / "hook-count").read_text().strip() == "2"


def test_failure_before_verify_does_not_close_work(repo, monkeypatch):
    """Сбой REVIEW до VERIFY не коммитит частичную работу и не поднимает версию."""
    import json

    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    _seed_app_package(repo)
    base = gitops.head_sha(repo)

    def agent(root, role, prompt, timeout=0, session=None):
        if role == "developer":
            src = repo / "app" / "src"
            src.mkdir(parents=True, exist_ok=True)
            (src / "index.ts").write_text("// частичная работа\n", encoding="utf-8")
            return AgentResult(True, "ok")
        if role == "reviewer":
            return AgentResult(False, "", None, "LLM недоступен")
        return AgentResult(True, "ok")

    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    assert gitops.head_sha(repo) == base
    assert "REVIEW" in read_failure(repo)
    pkg = json.loads((repo / "app" / "package.json").read_text(encoding="utf-8"))
    assert pkg["version"] == "0.1.0"
    assert not (repo / "app" / "CHANGELOG.md").exists()
    assert "app/src/index.ts" in gitops.dirty_paths(repo)
    journal = read_journal(repo, 5)
    assert journal[0]["ok"] is False and journal[0]["commit"] is None


def test_verify_failure_does_not_close_work(repo, monkeypatch):
    """Сбой на VERIFY не запускает закрывающий коммит."""
    import json

    from aidevteam import cycle as cycle_mod
    from aidevteam.gates import GateResult

    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    _seed_app_package(repo)
    app = repo / "app"
    monkeypatch.setattr(
        cycle_mod, "app_gates",
        lambda app_dir, timeout: [GateResult("тест", False, "гейт красный")],
    )
    base = gitops.head_sha(repo)
    agent, _ = make_agent(repo)

    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    assert gitops.head_sha(repo) == base
    failure = read_failure(repo)
    assert "VERIFY" in failure and "гейт красный" in failure
    pkg = json.loads((app / "package.json").read_text(encoding="utf-8"))
    assert pkg["version"] == "0.1.0"
    assert not (app / "CHANGELOG.md").exists()
    journal = read_journal(repo, 5)
    assert journal[0]["ok"] is False and journal[0]["commit"] is None


def test_interrupt_after_verify_does_not_close_work(repo, monkeypatch):
    """KeyboardInterrupt после VERIFY сохраняет прежнее поведение (код 130)."""
    import json

    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    _seed_app_package(repo)
    base = gitops.head_sha(repo)

    def agent(root, role, prompt, timeout=0, session=None):
        if role == "developer":
            src = repo / "app" / "src"
            src.mkdir(parents=True, exist_ok=True)
            (src / "index.ts").write_text("// код\n", encoding="utf-8")
            return AgentResult(True, "ok")
        if role == "reviewer":
            return AgentResult(True, "VERDICT: APPROVE")
        if role == "analyst" and "Ретроспектива" in prompt:
            raise KeyboardInterrupt
        return AgentResult(True, "ok")

    assert run_cycle(repo, Config(), UI(), agent=agent) == 130
    assert gitops.head_sha(repo) == base
    assert "прерван" in read_failure(repo).lower()
    pkg = json.loads((repo / "app" / "package.json").read_text(encoding="utf-8"))
    assert pkg["version"] == "0.1.0"
    assert not (repo / "app" / "CHANGELOG.md").exists()
    journal = read_journal(repo, 5)
    assert journal[0]["ok"] is False and journal[0]["commit"] is None


def test_commit_git_error_fails_commit_stage(repo, monkeypatch):
    """Падение pre-commit хука — сбой этапа COMMIT, а не пустой пропуск."""
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    hook = repo / ".git" / "hooks" / "pre-commit"
    hook.write_text("#!/bin/sh\necho 'pre-commit hook failed' >&2\nexit 1\n", encoding="utf-8")
    hook.chmod(0o755)
    head = gitops.head_sha(repo)
    agent, _ = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 2
    assert gitops.head_sha(repo) == head
    assert "COMMIT" in read_failure(repo)
    journal = read_journal(repo, 5)
    assert len(journal) == 1
    assert journal[0]["ok"] is False and journal[0]["commit"] is None


def test_failed_cycle_dirty_worktree_auto_wip(repo, monkeypatch):
    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)

    def failing_agent(root, role, prompt, timeout=0, session=None):
        if role == "developer":
            (repo / "app" / "wip.txt").write_text("частичная работа\n")
        return AgentResult(False, "", None, "сеть недоступна")

    assert run_cycle(repo, Config(), UI(), agent=failing_agent) == 2
    assert "EXECUTE" in read_failure(repo)
    assert (repo / "app" / "wip.txt").exists()  # изменения остались в рабочей копии

    agent, _ = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 0
    log = gitops.run_git(repo, "log", "--format=%s")
    assert "wip: незавершённая работа после сбоя цикла" in log


def test_wip_reconciliation_closes_version_and_changelog(repo, monkeypatch, capsys):
    """Случай 30 декабря: WIP-коммит закрыл T-001..T-005 без версии и CHANGELOG."""
    import json

    monkeypatch.setenv("AIDEVTEAM_OPENCODE_BIN", FAKE_OPENCODE)
    for t in taskmod.load_tasks(repo):
        taskmod.mark_done(t)
    (repo / ".gitignore").write_text(".aidevteam/\n", encoding="utf-8")
    app = repo / "app"
    app.mkdir(exist_ok=True)
    (app / "package.json").write_text(
        json.dumps(
            {"name": "notebook", "version": "0.113.0", "scripts": {}},
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    (app / "CHANGELOG.md").write_text(
        "# Changelog\n\n"
        "## 0.113.0 — цикл 61, 2026-12-24\n\n"
        "- T-001 Старая задача из прошлой спеки\n",
        encoding="utf-8",
    )
    gitops.commit_all(repo, "seed до инцидента", "x", "x@x")

    spec = repo / "specs" / "016-edit-plan-eval"
    spec.mkdir()
    titles = [
        ("T-001", "Грейдер eval плана правки на доменном контракте: `success`, `critical`, `reasons`"),
        ("T-002", "Датасет `E-001` и валидация при старте прогона"),
        ("T-003", "Режимы SUT — live через `LlmPort.planEdit`, `--fixture` и фейк в тестах"),
        ("T-004", "CLI `npm run eval:edit-plan`, JSON-отчёт и скрипт в `package.json`"),
        ("T-005", "README eval в `app/scripts/eval/edit-plan/`"),
    ]
    blocks = [
        f"### {tid}: {title}\n"
        "- тип: app\n"
        "- статус: done\n"
        "- зависит: —\n"
        "- размер: S\n\n"
        "**Описание**\nдемо\n\n"
        "**Критерии приёмки**\n- готово\n"
        for tid, title in titles
    ]
    (spec / "tasks.md").write_text(
        "# Задачи — eval\n\n## Текущий инкремент\n\n"
        + "\n".join(blocks)
        + "\n## Бэклог\n",
        encoding="utf-8",
    )
    gitops.commit_all(
        repo, "wip: незавершённая работа после сбоя цикла", "x", "x@x"
    )
    wip_head = gitops.head_sha(repo)
    st = State.load(repo)
    st.last_processed_commit = wip_head
    st.save(repo)

    agent, calls = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent) == 0
    out = capsys.readouterr().out
    assert calls == []  # без вызовов агентов
    assert "работы нет" not in out.lower()

    pkg = json.loads((app / "package.json").read_text(encoding="utf-8"))
    assert pkg["version"] == "0.114.0"
    changelog = (app / "CHANGELOG.md").read_text(encoding="utf-8")
    assert changelog.count("## 0.114.0") == 1
    for tid, title in titles:
        assert changelog.count(f"- {tid} {title}") == 1
    # Задача другой спеки и старая запись не затронуты
    assert "- T-001 Старая задача из прошлой спеки" in changelog
    assert "- T-002 Модель заметки и хранилище" not in changelog
    head = gitops.head_sha(repo)
    assert head != wip_head
    assert gitops.run_git(repo, "log", "--format=%s", f"{wip_head}..HEAD").splitlines() == [
        "feat(app): цикл 1 — T-001, T-002, T-003, T-004, T-005"
    ]
    assert gitops.dirty_paths(repo) == []
    st = State.load(repo)
    assert st.cycles == 1 and st.last_processed_commit == head
    journal = read_journal(repo, 5)
    assert len(journal) == 1
    assert journal[0]["ok"] is True and journal[0]["commit"] == head
    assert journal[0]["version"] == "0.114.0"

    # Повторный цикл ничего не меняет и печатает «работы нет».
    agent2, calls2 = make_agent(repo)
    assert run_cycle(repo, Config(), UI(), agent=agent2) == 0
    out2 = capsys.readouterr().out
    assert calls2 == []
    assert "работы нет" in out2.lower()
    assert gitops.head_sha(repo) == head
    assert json.loads((app / "package.json").read_text(encoding="utf-8"))["version"] == "0.114.0"
    assert (app / "CHANGELOG.md").read_text(encoding="utf-8") == changelog
