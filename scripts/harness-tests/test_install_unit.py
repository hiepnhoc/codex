"""IN: the installers (scripts/install/hcodex-install.sh and .ps1) run against a fake release.

A release is an archive of small stand-in programs plus its `.sha256`, served from 127.0.0.1;
the real installer is pointed at it with HCODEX_BASE_URL. Every run gets a private HOME /
USERPROFILE, temp dir and install dir inside one throwaway folder, and every test checks
afterwards that the real ~/.hcodex/bin, the real PATH and the links in the real home are
exactly as they were. No hcodex binary and no network are needed.

- the .ps1 tests run on Windows only (the stand-in hcodex.exe is built with the C# compiler
  that ships with Windows);
- the .sh tests run natively on Apple Silicon macOS, and elsewhere (Linux, Git Bash) with a
  `uname` that answers like one put first on PATH: the script's platform check is not changed.
"""

from __future__ import annotations

import glob
import hashlib
import http.server
import io
import os
import platform
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile
import threading
import unittest
import zipfile

from harness_lib import REPO, WINDOWS, test_root_dir

INSTALL = os.path.join(REPO, "scripts", "install")
SH = os.path.join(INSTALL, "hcodex-install.sh")
PS1 = os.path.join(INSTALL, "hcodex-install.ps1")
GITHUB = "https://github.com/hiepnhoc/codex/releases"
BASH = shutil.which("bash") or "bash"
POWERSHELL = shutil.which("powershell") or shutil.which("pwsh") or "powershell"
NATIVE_MAC = (platform.system(), platform.machine()) == ("Darwin", "arm64")
MARKER = ".hcodex-install-test-home"
NEW, OLD = "9.9.9-new", "0.0.1-old"
# Nothing listens here: a run that wrongly reaches for the real GitHub fails at once instead.
DEAD_PROXY = "http://127.0.0.1:9"
RELEASES = (
    (None, GITHUB + "/latest/download"),
    ("latest", GITHUB + "/latest/download"),
    ("0.1.0", GITHUB + "/download/hcodex-v0.1.0"),
    ("v0.1.0", GITHUB + "/download/hcodex-v0.1.0"),
    ("hcodex-v0.2.0", GITHUB + "/download/hcodex-v0.2.0"),
)


def posix(path: str) -> str:
    """A path bash on Windows (Git Bash) accepts: forward slashes."""
    return path.replace("\\", "/")


def inside(path: str, folder: str) -> bool:
    path, folder = (os.path.normcase(os.path.realpath(p)) for p in (path, folder))
    return path.startswith(folder.rstrip("\\/") + os.sep)


def put(env: dict, name: str, value: str | None):
    """Set (or with None remove) a variable; Windows variable names are case-insensitive."""
    for key in [k for k in env if k == name or (WINDOWS and k.upper() == name.upper())]:
        del env[key]
    if value is not None:
        env[name] = value


def read(path: str) -> bytes:
    with open(path, "rb") as f:
        return f.read()


# ------------------------------------------------------------------ the real machine, to prove it is left alone


def stat_of(path: str):
    try:
        st = os.lstat(path)
    except OSError:
        return None
    return (st.st_mode, st.st_size, st.st_mtime_ns, os.readlink(path) if stat.S_ISLNK(st.st_mode) else "")


def user_path_in_registry():
    import winreg

    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
        try:
            return winreg.QueryValueEx(key, "Path")
        except FileNotFoundError:
            return None


def real_machine_state() -> dict:
    """What an installer run against the real home would change: the installed binaries, their
    backup, the links that put them on PATH, the user PATH itself."""
    home = os.path.expanduser("~")
    state = {"PATH of this process": os.environ.get("PATH")}
    for folder in (os.path.join(home, ".hcodex", "bin"), os.path.join(home, ".hcodex", "backup")):
        state[folder] = stat_of(folder)
        if os.path.isdir(folder):
            for name in sorted(os.listdir(folder)):
                state[os.path.join(folder, name)] = stat_of(os.path.join(folder, name))
    for folder in (os.path.join(home, ".cargo", "bin"), os.path.join(home, ".local", "bin")):
        for name in ("hcodex", "codex-code-mode-host"):
            state[os.path.join(folder, name)] = stat_of(os.path.join(folder, name))
    if WINDOWS:
        state["user PATH in the registry"] = user_path_in_registry()
    return state


def real_model_caches() -> list[str]:
    return sorted(glob.glob(os.path.join(os.path.expanduser("~"), ".hcodex", "models_cache*.json")))


# ------------------------------------------------------------------ a fake release


class ReleaseServer:
    """Serves `files` (request path -> bytes) on 127.0.0.1 and records every path asked for."""

    def __init__(self, files: dict):
        self.files = dict(files)
        self.requests: list[str] = []
        server = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_GET(self):
                server.requests.append(self.path)
                body = server.files.get(self.path)
                self.send_response(200 if body is not None else 404)
                body = body if body is not None else b"not found\n"
                self.send_header("content-type", "application/octet-stream")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        class Server(http.server.ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, _request, _client_address):
                pass

        self._server = Server(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        threading.Thread(target=self._server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    def close(self):
        self._server.shutdown()
        self._server.server_close()


_WINDOWS_PROGRAMS: dict = {}


def csc() -> str | None:
    """The C# compiler of the .NET Framework that is part of Windows."""
    root = os.path.join(os.environ.get("WINDIR") or r"C:\Windows", "Microsoft.NET")
    for path in (os.path.join(root, "Framework64", "v4.0.30319", "csc.exe"), os.path.join(root, "Framework", "v4.0.30319", "csc.exe")):
        if os.path.exists(path):
            return path
    return None


class MacRelease:
    """What the release workflow publishes for macOS: hcodex-aarch64-apple-darwin.tar.gz."""

    asset = "hcodex-aarch64-apple-darwin.tar.gz"
    names = ("hcodex", "codex-code-mode-host")
    main = "hcodex"

    @staticmethod
    def program(_case, version: str | None) -> bytes:
        """A stand-in hcodex: answers `--version`; with no version, one that does not run."""
        if version is None:
            return b"#!/bin/sh\nexit 1\n"
        return f'#!/bin/sh\necho "hcodex {version}"\n'.encode()

    @staticmethod
    def archive(files: dict) -> bytes:
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
            for name, data in files.items():
                info = tarfile.TarInfo("./" + name)
                info.size = len(data)
                info.mode = 0o755
                tar.addfile(info, io.BytesIO(data))
        return buffer.getvalue()


class WindowsRelease:
    """What the release workflow publishes for Windows: hcodex-x86_64-pc-windows-msvc.zip."""

    asset = "hcodex-x86_64-pc-windows-msvc.zip"
    names = ("hcodex.exe", "codex-code-mode-host.exe", "codex-windows-sandbox-setup.exe", "codex-windows-sandbox-service.exe", "codex-command-runner.exe")
    main = "hcodex.exe"

    @staticmethod
    def program(case, version: str | None, noise: str = "") -> bytes:
        """A stand-in hcodex.exe: prints its version (after `noise` on stderr); with no version,
        prints nothing and exits 1. With the argument `hold` it stays open, like a session."""
        if (version, noise) not in _WINDOWS_PROGRAMS:
            compiler = csc()
            if not compiler:
                case.skipTest("no C# compiler (.NET Framework csc.exe) to build a stand-in hcodex.exe")
            folder = os.path.join(case.box.root, "csc")
            os.makedirs(folder, exist_ok=True)
            source, exe = os.path.join(folder, "program.cs"), os.path.join(folder, "program.exe")
            body = f'System.Console.WriteLine("hcodex {version}"); return 0;' if version else "return 1;"
            if noise:
                body = f'System.Console.Error.WriteLine("{noise}"); ' + body
            hold = 'if (args.Length > 0 && args[0] == "hold") { System.Threading.Thread.Sleep(120000); return 0; } '
            with open(source, "w", encoding="ascii") as f:
                f.write("class Program { static int Main(string[] args) { " + hold + body + " } }\n")
            done = subprocess.run(
                [compiler, "/nologo", "/target:exe", "/out:" + exe, source],
                env=dict(os.environ, TMP=folder, TEMP=folder), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120,
            )
            case.assertEqual(done.returncode, 0, done.stdout + done.stderr)
            _WINDOWS_PROGRAMS[(version, noise)] = read(exe)
            shutil.rmtree(folder, ignore_errors=True)
        return _WINDOWS_PROGRAMS[(version, noise)]

    @staticmethod
    def archive(files: dict) -> bytes:
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, data in files.items():
                archive.writestr(name, data)
        return buffer.getvalue()


# ------------------------------------------------------------------ one throwaway machine per test


class Box:
    def __init__(self, root: str):
        self.root = root
        self.home = os.path.join(root, "home")
        self.tmp = os.path.join(root, "tmp")
        self.install = os.path.join(root, "install", "bin")
        self.backup = os.path.join(root, "kept")
        os.makedirs(self.home)
        os.makedirs(self.tmp)
        with open(os.path.join(self.home, MARKER), "w", encoding="ascii") as f:
            f.write("the home of an installer test\n")


class InstallCase(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        # Registered first, so it runs last: whatever the test did, the real machine is as it was.
        self.addCleanup(self.assert_real_machine_untouched, real_machine_state(), real_model_caches())
        root = os.path.normpath(tempfile.mkdtemp(prefix="hcodex-install-unit-", dir=test_root_dir()))
        self.addCleanup(shutil.rmtree, root, ignore_errors=True)
        self.box = Box(root)

    def assert_real_machine_untouched(self, before: dict, caches: list[str]):
        self.assertEqual(real_machine_state(), before, "an installer test changed the real machine")
        self.assertEqual([path for path in caches if not os.path.exists(path)], [], "an installer test removed the real model cache")


class Scenarios(InstallCase):
    """What both installers promise, told once; the two subclasses run it with their script."""

    flavour = MacRelease

    def shown(self, path: str) -> str:
        """`path` the way this installer is given it and prints it."""
        return path

    def run_installer(self, env: dict) -> tuple[int, str]:
        raise NotImplementedError

    # ---- building blocks

    def release(self, version: str | None = NEW, drop: tuple = (), checksum: str | None = None, prefix: str = "", with_checksum: bool = True):
        """Serve a release; returns (server, the files in its archive)."""
        flavour = self.flavour
        files = {
            name: flavour.program(self, version) if name == flavour.main else f"new {name}\n".encode()
            for name in flavour.names if name not in drop
        }
        archive = flavour.archive(files)
        self.digest = hashlib.sha256(archive).hexdigest()
        served = {f"{prefix}/{flavour.asset}": archive}
        if with_checksum:
            served[f"{prefix}/{flavour.asset}.sha256"] = f"{checksum or self.digest}  {flavour.asset}\n".encode()
        return self.serve(served), files

    def serve(self, files: dict) -> ReleaseServer:
        server = ReleaseServer(files)
        self.addCleanup(server.close)
        return server

    def existing(self, folder: str, names: tuple | None = None) -> dict:
        """An install of the old version in `folder`; returns its files."""
        flavour = self.flavour
        files = {
            name: flavour.program(self, OLD) if name == flavour.main else f"old {name}\n".encode()
            for name in (names or flavour.names)
        }
        os.makedirs(folder)
        for name, data in files.items():
            with open(os.path.join(folder, name), "wb") as f:
                f.write(data)
            os.chmod(os.path.join(folder, name), 0o755)
        return files

    def install(self, server: ReleaseServer | None = None, **overrides) -> tuple[int, str]:
        """Run the installer inside the box. `overrides` are environment variables; None removes one."""
        box = self.box
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("HCODEX_")}
        settings = {
            "HOME": self.shown(box.home), "USERPROFILE": box.home,
            "TMP": self.shown(box.tmp), "TEMP": self.shown(box.tmp), "TMPDIR": self.shown(box.tmp),
            "NO_PROXY": "127.0.0.1,localhost", "HTTPS_PROXY": DEAD_PROXY, "HTTP_PROXY": DEAD_PROXY,
            "HCODEX_INSTALL_DIR": self.shown(box.install), "HCODEX_BACKUP_DIR": self.shown(box.backup),
            "HCODEX_BASE_URL": server.url if server else None,
        }
        if WINDOWS:
            # PowerShell keeps its own caches under the profile it is started with.
            settings.update(LOCALAPPDATA=os.path.join(box.home, "AppData", "Local"), APPDATA=os.path.join(box.home, "AppData", "Roaming"))
        else:
            settings.update(no_proxy="127.0.0.1,localhost", https_proxy=DEAD_PROXY, http_proxy=DEAD_PROXY)
        self.assertNotIn("HCODEX_NO_PATH_UPDATE", overrides, "the tests never let an installer write the user PATH")
        settings.update(overrides)
        settings["HCODEX_NO_PATH_UPDATE"] = "1"
        for name, value in settings.items():
            put(env, name, value)
        # The run may only ever see folders of this box.
        for name in ("HOME", "USERPROFILE", "TMP", "TEMP", "TMPDIR"):
            self.assertTrue(inside(env[name], box.root), f"{name}={env[name]} is outside the test folder")
        for name in ("HCODEX_INSTALL_DIR", "HCODEX_BACKUP_DIR", "LOCALAPPDATA", "APPDATA"):
            if name in env and (WINDOWS or name.startswith("HCODEX_")):
                self.assertTrue(inside(env[name], box.root), f"{name}={env[name]} is outside the test folder")
        return self.run_installer(env)

    def launch(self, argv: list[str], env: dict) -> tuple[int, str]:
        done = subprocess.run(argv, cwd=self.box.root, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=180)
        return done.returncode, done.stdout.decode("utf-8", "replace").replace("\r\n", "\n")

    def home_entries(self) -> list[str]:
        """What is in the test home, aside from what the system itself keeps in a home (PowerShell's AppData, macOS bookkeeping)."""
        return sorted(name for name in os.listdir(self.box.home) if name not in ("AppData", "Library", ".CFUserTextEncoding"))

    def leftovers(self) -> list[str]:
        """Temporary folders of the installer (`mktemp -d`, `hcodex-install-<guid>`) that outlived it."""
        return sorted(name for name in os.listdir(self.box.tmp) if name.startswith(("tmp.", "hcodex-install-")))

    def assert_folder(self, folder: str, files: dict):
        """`folder` holds exactly `files`, byte for byte (no `.new` or `.old` leftovers)."""
        self.assertEqual(sorted(os.listdir(folder)), sorted(files))
        for name, data in files.items():
            self.assertEqual(read(os.path.join(folder, name)), data, f"{name} is not the expected file")
            if not WINDOWS:
                self.assertTrue(os.access(os.path.join(folder, name), os.X_OK), f"{name} is not executable")

    def assert_nothing_installed(self):
        self.assertFalse(os.path.exists(self.box.install), "something was installed")
        self.assertFalse(os.path.exists(self.box.backup), "a backup was made")
        self.assertEqual(self.home_entries(), [MARKER])
        self.assertEqual(self.leftovers(), [], "the installer left its temporary files behind")

    def assert_failed(self, result: tuple[int, str], *messages: str):
        code, output = result
        self.assertNotEqual(code, 0, output)
        flat = re.sub(r"\s+", "", output)  # PowerShell wraps its error text to the console width
        for message in messages:
            self.assertIn(re.sub(r"\s+", "", message), flat, output)
        self.assertNotIn("==> installed", output)

    # ---- the scenarios

    def fresh_install(self):
        server, files = self.release()
        code, output = self.install(server)
        self.assertEqual(code, 0, output)
        self.assert_folder(self.box.install, files)
        asset = self.flavour.asset
        self.assertEqual(server.requests, [f"/{asset}", f"/{asset}.sha256"])
        for line in (f"==> download {server.url}/{asset}", "==> verify checksum", "==> extract", f"==> install -> {self.shown(self.box.install)}", f"==> installed hcodex {NEW}"):
            self.assertIn(line + "\n", output)
        self.assertNotIn("==> backup", output)
        self.assertFalse(os.path.exists(self.box.backup))
        self.assertEqual(self.leftovers(), [], "the installer left its temporary files behind")
        return output

    def wrong_checksum(self):
        server, _files = self.release(checksum="0" * 64)
        result = self.install(server)
        self.assert_failed(result, "sha256 mismatch", "expected " + "0" * 64, "got " + self.digest)
        self.assert_nothing_installed()
        old = self.existing(self.box.install)
        self.assert_failed(self.install(server), "sha256 mismatch")
        self.assert_folder(self.box.install, old)
        self.assertFalse(os.path.exists(self.box.backup))

    def existing_install_is_backed_up(self):
        old = self.existing(self.box.install)
        server, files = self.release()
        code, output = self.install(server)
        self.assertEqual(code, 0, output)
        self.assert_folder(self.box.install, files)
        self.assert_folder(self.box.backup, old)
        self.assertIn(f"==> backup current (hcodex {OLD}) -> {self.shown(self.box.backup)}\n", output)
        self.assertIn(f"==> installed hcodex {NEW}\n", output)
        # An older install that has fewer binaries than the release: what is there is kept.
        second, kept = os.path.join(self.box.root, "second", "bin"), os.path.join(self.box.root, "second", "kept")
        partial = self.existing(second, names=(self.flavour.main,))
        code, output = self.install(server, HCODEX_INSTALL_DIR=self.shown(second), HCODEX_BACKUP_DIR=self.shown(kept))
        self.assertEqual(code, 0, output)
        self.assert_folder(second, files)
        self.assert_folder(kept, partial)

    def no_backup(self):
        self.existing(self.box.install)
        server, files = self.release()
        code, output = self.install(server, HCODEX_NO_BACKUP="1")
        self.assertEqual(code, 0, output)
        self.assert_folder(self.box.install, files)
        self.assertFalse(os.path.exists(self.box.backup), "HCODEX_NO_BACKUP=1 still made a backup")
        self.assertNotIn("==> backup", output)

    def release_maps_to_url(self):
        asset = self.flavour.asset
        for release, base in RELEASES:
            with self.subTest(release=release):
                code, output = self.install(None, HCODEX_RELEASE=release, HCODEX_DRY_RUN="1")
                self.assertEqual(code, 0, output)
                self.assertEqual(output.strip(), f"==> dry run: would download {base}/{asset}")
                self.assert_nothing_installed()
        server, _files = self.release()
        code, output = self.install(server, HCODEX_RELEASE="0.1.0", HCODEX_DRY_RUN="1")
        self.assertEqual((code, output.strip()), (0, f"==> dry run: would download {server.url}/{asset}"))
        self.assertEqual(server.requests, [], "a dry run downloaded something")
        self.assert_nothing_installed()

    def base_url_is_used_as_given(self):
        server, files = self.release(prefix="/mirror/hcodex/v1")
        asset = self.flavour.asset
        code, output = self.install(server, HCODEX_BASE_URL=server.url + "/mirror/hcodex/v1/", HCODEX_RELEASE="0.1.0")
        self.assertEqual(code, 0, output)
        self.assertEqual(server.requests, [f"/mirror/hcodex/v1/{asset}", f"/mirror/hcodex/v1/{asset}.sha256"])
        self.assertIn(f"==> download {server.url}/mirror/hcodex/v1/{asset}\n", output)
        self.assertNotIn("github.com", output)
        self.assert_folder(self.box.install, files)

    def incomplete_archive(self):
        old = self.existing(self.box.install)
        for missing in (self.flavour.names[-1], self.flavour.main):
            with self.subTest(missing=missing):
                server, _files = self.release(drop=(missing,))
                self.assert_failed(self.install(server), f"archive is missing {missing}")
                self.assert_folder(self.box.install, old)
                self.assertFalse(os.path.exists(self.box.backup))
                self.assertEqual(self.leftovers(), [])

    def program_that_does_not_run(self):
        old = self.existing(self.box.install)
        server, _files = self.release(version=None)
        self.assert_failed(self.install(server), "does not run")
        self.assert_folder(self.box.install, old)
        self.assertFalse(os.path.exists(self.box.backup))
        self.assertEqual(self.leftovers(), [])

    def default_locations(self, stale: tuple = ()):
        """Install with no HCODEX_INSTALL_DIR / HCODEX_BACKUP_DIR, over an install that also holds the `stale` files."""
        hcodex_home = os.path.join(self.box.home, ".hcodex")
        old = self.existing(os.path.join(hcodex_home, "bin"))
        for name in stale:
            with open(os.path.join(hcodex_home, "bin", name), "wb") as f:
                f.write(b"left by an earlier update\n")
        for name in ("models_cache.json", "models_cache_hibox.json", "config.toml"):
            with open(os.path.join(hcodex_home, name), "w", encoding="ascii") as f:
                f.write("kept = true\n")
        server, files = self.release()
        code, output = self.install(server, HCODEX_INSTALL_DIR=None, HCODEX_BACKUP_DIR=None)
        self.assertEqual(code, 0, output)
        self.assert_folder(os.path.join(hcodex_home, "bin"), files)
        self.assert_folder(os.path.join(hcodex_home, "backup"), old)
        self.assertEqual(sorted(os.listdir(hcodex_home)), ["backup", "bin", "config.toml"], "the model cache is cleared, the config is not")
        self.assertFalse(os.path.exists(self.box.install))

    def unavailable_release(self):
        asset = self.flavour.asset
        nothing = self.serve({})
        self.assert_failed(self.install(nothing))
        self.assertEqual(nothing.requests[:1], [f"/{asset}"])
        self.assert_nothing_installed()
        unsigned, _files = self.release(with_checksum=False)
        self.assert_failed(self.install(unsigned))
        self.assertEqual(unsigned.requests, [f"/{asset}", f"/{asset}.sha256"])
        self.assert_nothing_installed()


# ------------------------------------------------------------------ the scripts as files


class InstallerFiles(InstallCase):
    def test_IN01_sh_installer_parses(self):
        """hcodex-install.sh passes `bash -n`."""
        script = SH
        if b"\r\n" in read(SH):  # a Windows checkout with autocrlf: check what the release ships
            script = os.path.join(self.box.root, "hcodex-install.sh")
            with open(script, "wb") as f:
                f.write(read(SH).replace(b"\r\n", b"\n"))
        done = subprocess.run([BASH, "-n", posix(script)], capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)

    @unittest.skipUnless(WINDOWS, "the PowerShell parser check needs Windows PowerShell")
    def test_IN02_ps1_installer_parses(self):
        """hcodex-install.ps1 has no PowerShell parse errors (and the check does catch a broken script)."""
        command = (
            "$tokens = $null; $errors = $null; "
            "[void][System.Management.Automation.Language.Parser]::ParseFile($env:IN02_SCRIPT, [ref]$tokens, [ref]$errors); "
            "foreach ($e in $errors) { Write-Output ('line ' + $e.Extent.StartLineNumber + ': ' + $e.Message) }; "
            "exit $errors.Count"
        )
        broken = os.path.join(self.box.root, "broken.ps1")
        with open(broken, "wb") as f:
            f.write(read(PS1) + b"\nif ($true) {\n")
        for script, parses in ((PS1, True), (broken, False)):
            with self.subTest(script=os.path.basename(script)):
                done = subprocess.run(
                    [POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command],
                    env=dict(os.environ, IN02_SCRIPT=script), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120,
                )
                self.assertEqual(done.returncode == 0, parses, done.stdout + done.stderr)

    def test_IN03_installer_settings_are_documented(self):
        """Every HCODEX_* variable an installer reads is described in its header comment, the test switches included."""
        for path, pattern, expected in (
            (SH, r"\$\{(HCODEX_[A-Z_]+)", {"HCODEX_RELEASE", "HCODEX_INSTALL_DIR", "HCODEX_BACKUP_DIR", "HCODEX_NO_BACKUP", "HCODEX_BASE_URL", "HCODEX_DRY_RUN"}),
            (PS1, r"\$env:(HCODEX_[A-Z_]+)", {"HCODEX_RELEASE", "HCODEX_INSTALL_DIR", "HCODEX_BACKUP_DIR", "HCODEX_NO_BACKUP", "HCODEX_BASE_URL", "HCODEX_DRY_RUN", "HCODEX_NO_PATH_UPDATE"}),
        ):
            with self.subTest(script=os.path.basename(path)):
                lines = read(path).decode("utf-8").splitlines()
                body_start = next(n for n, line in enumerate(lines) if not line.startswith("#"))
                header, body = "\n".join(lines[:body_start]), "\n".join(lines[body_start:])
                used = set(re.findall(pattern, body))
                self.assertEqual(used, expected)
                self.assertEqual({name for name in used if name not in header}, set())

    def test_IN04_ps1_installer_is_plain_ascii(self):
        """hcodex-install.ps1 is ASCII: Windows PowerShell 5.1 reads a script without a BOM in the ANSI code page."""
        data = read(PS1)
        self.assertEqual([(n + 1, line) for n, line in enumerate(data.splitlines()) if any(byte > 126 for byte in line)], [])
        self.assertFalse(data.startswith(b"\xef\xbb\xbf"))

    def test_IN05_user_path_is_only_written_without_the_switch(self):
        """In hcodex-install.ps1 the one write of the user PATH sits behind HCODEX_NO_PATH_UPDATE; the .sh edits no shell profile at all."""
        script = read(PS1).decode("utf-8")
        self.assertEqual(script.count("SetEnvironmentVariable("), 1)
        self.assertRegex(script, r'\$NoPathUpdate = \(\$env:HCODEX_NO_PATH_UPDATE -eq "1"\)')
        self.assertRegex(script, r"if \([^\n]*-not \$NoPathUpdate\) \{\r?\n\s*\[Environment\]::SetEnvironmentVariable\(\"Path\"")
        shell = read(SH).decode("utf-8")
        self.assertEqual([line for line in shell.splitlines() if re.search(r">>|\btee\b", line)], [], "the .sh appends to a file: give it HCODEX_NO_PATH_UPDATE too")


# ------------------------------------------------------------------ hcodex-install.sh

_SH_PROBLEM: list = []


def sh_problem() -> str:
    """Why the .sh installer cannot be exercised on this machine ("" when it can)."""
    if not _SH_PROBLEM:
        probe = 'for tool in curl tar shasum mktemp cut; do command -v "$tool" >/dev/null 2>&1 || { echo "$tool"; exit 1; }; done'
        try:
            done = subprocess.run([BASH, "-c", probe], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
            _SH_PROBLEM.append("" if done.returncode == 0 else f"bash has no `{done.stdout.strip() or 'curl/tar/shasum'}`, which hcodex-install.sh needs")
        except (OSError, subprocess.SubprocessError) as error:
            _SH_PROBLEM.append(f"bash does not run: {error}")
    return _SH_PROBLEM[0]


class ShInstaller(Scenarios):
    flavour = MacRelease
    # Elsewhere than Apple Silicon macOS the script's own platform check has to see a Mac.
    uname = None if NATIVE_MAC else ("Darwin", "arm64")

    def setUp(self):
        problem = sh_problem()
        if problem:
            self.skipTest(problem)
        super().setUp()

    def shown(self, path: str) -> str:
        return posix(path) if WINDOWS else path

    def run_installer(self, env: dict) -> tuple[int, str]:
        box = self.box
        script = SH
        if b"\r\n" in read(SH):  # a Windows checkout with autocrlf: run what the release ships
            script = os.path.join(box.root, "hcodex-install.sh")
            with open(script, "wb") as f:
                f.write(read(SH).replace(b"\r\n", b"\n"))
        if self.uname:
            shim = os.path.join(box.root, "shim")
            os.makedirs(shim, exist_ok=True)
            with open(os.path.join(shim, "uname"), "w", encoding="ascii", newline="\n") as f:
                f.write('#!/bin/sh\ncase "${1:-}" in\n  -m) echo "%s" ;;\n  *) echo "%s" ;;\nesac\n' % (self.uname[1], self.uname[0]))
            os.chmod(os.path.join(shim, "uname"), 0o755)
            put(env, "PATH", shim + os.pathsep + env.get("PATH", ""))
        # The shell must see the box as its home before the installer is let loose in it.
        check = subprocess.run([BASH, "-c", f'test -f "$HOME/{MARKER}"'], env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertEqual(check.returncode, 0, "the shell does not take the test folder as HOME")
        return self.launch(["/bin/sh" if NATIVE_MAC else BASH, posix(script)], env)

    def links(self, folder: str) -> dict:
        """What `folder` (a bin dir in the test home) links to, per name."""
        return {name: os.readlink(os.path.join(folder, name)) if not WINDOWS else "copy" for name in sorted(os.listdir(folder))}

    def test_IN06_sh_refuses_other_platforms(self):
        """hcodex-install.sh stops on Linux, Intel macOS and anything else before it downloads a byte."""
        server, _files = self.release()
        for system, machine, message in (
            ("Linux", "x86_64", "this installer is for macOS"),
            ("Linux", "aarch64", "this installer is for macOS"),
            ("Darwin", "x86_64", "no hcodex build for Intel macOS"),
            ("MINGW64_NT-10.0-22000", "x86_64", "unsupported platform MINGW64_NT-10.0-22000/x86_64"),
        ):
            with self.subTest(system=system, machine=machine):
                self.uname = (system, machine)
                for dry_run in (None, "1"):
                    self.assert_failed(self.install(server, HCODEX_DRY_RUN=dry_run), "ERROR: " + message)
                self.assertEqual(server.requests, [])
                self.assert_nothing_installed()

    def test_IN07_sh_fresh_install(self):
        """sh: a fresh install downloads the archive and its checksum, puts both binaries in HCODEX_INSTALL_DIR and links them from ~/.local/bin."""
        self.fresh_install()
        self.assertEqual(self.home_entries(), sorted([MARKER, ".local"]))
        expected = "copy" if WINDOWS else None
        self.assertEqual(self.links(os.path.join(self.box.home, ".local", "bin")), {
            name: expected or f"{self.box.install}/{name}" for name in MacRelease.names
        })

    def test_IN08_sh_wrong_checksum_installs_nothing(self):
        """sh: an archive that does not match its .sha256 is refused; nothing is installed and an existing install stays as it is."""
        self.wrong_checksum()

    def test_IN09_sh_existing_install_is_backed_up(self):
        """sh: the binaries being replaced are first copied to HCODEX_BACKUP_DIR."""
        self.existing_install_is_backed_up()

    def test_IN10_sh_no_backup_switch(self):
        """sh: HCODEX_NO_BACKUP=1 replaces the binaries without keeping a copy."""
        self.no_backup()

    def test_IN11_sh_release_maps_to_the_github_url(self):
        """sh: no HCODEX_RELEASE means `latest/download`; 0.1.0, v0.1.0 and hcodex-v0.2.0 mean `download/hcodex-v<version>` (read with HCODEX_DRY_RUN=1, which downloads nothing)."""
        self.release_maps_to_url()

    def test_IN12_sh_base_url_is_used_as_given(self):
        """sh: with HCODEX_BASE_URL the archive and checksum come from `<that URL>/<asset>`, whatever HCODEX_RELEASE says."""
        self.base_url_is_used_as_given()

    def test_IN13_sh_incomplete_archive_is_refused(self):
        """sh: an archive without one of the two binaries is refused and the existing install stays as it is."""
        self.incomplete_archive()

    def test_IN14_sh_program_that_does_not_run_is_refused(self):
        """sh: a downloaded hcodex that does not answer `--version` is not installed over a working one."""
        self.program_that_does_not_run()

    def test_IN15_sh_default_locations_are_in_the_home(self):
        """sh: without overrides the binaries go to ~/.hcodex/bin, the old ones to ~/.hcodex/backup, the model cache is cleared, and the links go to ~/.cargo/bin when it exists."""
        os.makedirs(os.path.join(self.box.home, ".cargo", "bin"))
        self.default_locations()
        self.assertEqual(self.home_entries(), sorted([MARKER, ".cargo", ".hcodex"]))
        expected = "copy" if WINDOWS else None
        self.assertEqual(self.links(os.path.join(self.box.home, ".cargo", "bin")), {
            name: expected or f"{self.box.home}/.hcodex/bin/{name}" for name in MacRelease.names
        })

    def test_IN16_sh_unavailable_release_installs_nothing(self):
        """sh: a release that is not there, or an archive published without its checksum, installs nothing."""
        self.unavailable_release()


# ------------------------------------------------------------------ hcodex-install.ps1


@unittest.skipUnless(WINDOWS, "hcodex-install.ps1 installs the Windows build: it runs on Windows only")
class Ps1Installer(Scenarios):
    flavour = WindowsRelease

    def run_installer(self, env: dict) -> tuple[int, str]:
        self.assertEqual(env.get("HCODEX_NO_PATH_UPDATE"), "1")
        return self.launch([POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", PS1], env)

    def test_IN17_ps1_fresh_install(self):
        """ps1: a fresh install downloads the archive and its checksum and puts the five executables in HCODEX_INSTALL_DIR; with HCODEX_NO_PATH_UPDATE=1 the user PATH is not written."""
        output = self.fresh_install()
        self.assertNotIn("user PATH", output)
        self.assertEqual(self.home_entries(), [MARKER])

    def test_IN18_ps1_wrong_checksum_installs_nothing(self):
        """ps1: an archive that does not match its .sha256 is refused; nothing is installed and an existing install stays as it is."""
        self.wrong_checksum()

    def test_IN19_ps1_existing_install_is_backed_up(self):
        """ps1: the executables being replaced are first copied to HCODEX_BACKUP_DIR."""
        self.existing_install_is_backed_up()

    def test_IN20_ps1_no_backup_switch(self):
        """ps1: HCODEX_NO_BACKUP=1 replaces the executables without keeping a copy."""
        self.no_backup()

    def test_IN21_ps1_release_maps_to_the_github_url(self):
        """ps1: no HCODEX_RELEASE means `latest/download`; 0.1.0, v0.1.0 and hcodex-v0.2.0 mean `download/hcodex-v<version>` (read with HCODEX_DRY_RUN=1, which downloads nothing)."""
        self.release_maps_to_url()

    def test_IN22_ps1_base_url_is_used_as_given(self):
        """ps1: with HCODEX_BASE_URL the archive and checksum come from `<that URL>/<asset>`, whatever HCODEX_RELEASE says."""
        self.base_url_is_used_as_given()

    def test_IN23_ps1_incomplete_archive_is_refused(self):
        """ps1: an archive without one of the five executables is refused and the existing install stays as it is."""
        self.incomplete_archive()

    def test_IN24_ps1_program_that_does_not_run_is_refused(self):
        """ps1: a downloaded hcodex.exe that does not answer `--version` is not installed over a working one."""
        self.program_that_does_not_run()

    def test_IN25_ps1_default_locations_are_in_the_profile(self):
        """ps1: without overrides the executables go to %USERPROFILE%\\.hcodex\\bin, the old ones to .hcodex\\backup, the model cache is cleared and `.old` leftovers of an earlier update are removed."""
        self.default_locations(stale=("hcodex.exe.old", "codex-command-runner.exe.old"))
        self.assertEqual(self.home_entries(), sorted([MARKER, ".hcodex"]))

    def test_IN26_ps1_unavailable_release_installs_nothing(self):
        """ps1: a release that is not there, or an archive published without its checksum, installs nothing."""
        self.unavailable_release()

    def hold(self):
        """Leave the installed hcodex.exe running, as an open session does."""
        process = subprocess.Popen([os.path.join(self.box.install, "hcodex.exe"), "hold"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        return process

    def test_IN27_ps1_updates_while_older_sessions_are_open(self):
        """ps1: an update goes through while hcodex.exe is running, and so does the next one while that first session is still open; the leftovers go once nothing runs them."""
        self.existing(self.box.install)
        server, files = self.release()
        open_sessions = []
        for update in ("first", "second"):
            with self.subTest(update=update):
                open_sessions.append(self.hold())
                code, output = self.install(server)
                self.assertEqual(code, 0, output)
                for name, data in files.items():
                    self.assertEqual(read(os.path.join(self.box.install, name)), data)
                self.assertTrue(all(session.poll() is None for session in open_sessions), "an open session was ended")
        for session in open_sessions:
            session.kill()
            session.wait()
        code, output = self.install(server)
        self.assertEqual(code, 0, output)
        self.assert_folder(self.box.install, files)

    def test_IN28_ps1_a_replacement_that_fails_half_way_is_undone(self):
        """ps1: when one of the five executables cannot be replaced, the ones already replaced are put back: no mix of two versions."""
        old = self.existing(self.box.install)
        server, _files = self.release()
        # Python opens files without FILE_SHARE_DELETE, so this one can be read but not renamed.
        with open(os.path.join(self.box.install, WindowsRelease.names[-1]), "rb"):
            self.assert_failed(self.install(server))
        self.assert_folder(self.box.install, old)
        self.assertEqual(self.leftovers(), [])

    def test_IN29_ps1_a_warning_on_stderr_does_not_stop_the_install(self):
        """ps1: an hcodex.exe that prints a warning on stderr before its version (PATH aliases it cannot create) installs, and is updated, all the same."""
        noisy = WindowsRelease.program(self, NEW, noise="WARNING: proceeding, even though we could not update PATH")
        files = {name: noisy if name == "hcodex.exe" else f"new {name}\n".encode() for name in WindowsRelease.names}
        archive = WindowsRelease.archive(files)
        asset = WindowsRelease.asset
        server = self.serve({f"/{asset}": archive, f"/{asset}.sha256": f"{hashlib.sha256(archive).hexdigest()}  {asset}\n".encode()})
        for run in ("install", "update"):
            with self.subTest(run=run):
                code, output = self.install(server)
                self.assertEqual(code, 0, output)
                self.assertIn(f"==> installed hcodex {NEW}\n", output)
                self.assert_folder(self.box.install, files)
        self.assertIn(f"==> backup current (hcodex {NEW}) -> ", output)

    def test_IN30_ps1_downloads_without_the_progress_bar(self):
        """ps1: the progress bar is off before the first download (in PowerShell 5.1 it makes a 60 MB download take minutes) and is put back at the end, because `irm | iex` runs in the user's session."""
        script = read(PS1).decode("ascii")
        off, download, back = (script.index(text) for text in ('$ProgressPreference = "SilentlyContinue"', "Invoke-WebRequest -", "$ProgressPreference = $OldProgress"))
        self.assertLess(off, download)
        self.assertLess(script.index("} finally {"), back)

    def test_IN31_ps1_leaves_the_session_it_ran_in_as_it_was(self):
        """ps1: run the way `irm | iex` runs it, inside a session, the script leaves that session's $ErrorActionPreference as it was and none of its variables or functions behind (a dry run: nothing is downloaded)."""
        command = (
            "$ErrorActionPreference = 'Continue'; "
            "Invoke-Expression (Get-Content -LiteralPath $env:IN31_SCRIPT -Raw); "
            "Write-Output ('after: ' + $ErrorActionPreference + ' ' + [bool](Get-Variable Repo -ErrorAction SilentlyContinue) + ' ' + [bool](Get-Command Step -ErrorAction SilentlyContinue))"
        )
        self.run_installer = lambda env: self.launch([POWERSHELL, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], dict(env, IN31_SCRIPT=PS1))
        code, output = self.install(None, HCODEX_DRY_RUN="1")
        self.assertEqual(code, 0, output)
        lines = output.strip().splitlines()
        self.assertTrue(lines[0].startswith("==> dry run: would download "), output)
        self.assertEqual(lines[-1], "after: Continue False False", "the script left its error preference, a variable or a function in the session")
        self.assert_nothing_installed()
