const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

// scripts/fusebox.sh of the repository Fusebox is vendored in, run in a small copy of it.
const script = path.join(__dirname, '../../../scripts/fusebox.sh');
const uname = spawnSync('bash', ['-c', 'uname -s'], { encoding: 'utf8' });
const skip = !fs.existsSync(script) ? 'not vendored here'
  : uname.status !== 0 || (process.platform === 'win32' && !/^(MINGW|MSYS)/.test(uname.stdout)) ? 'no bash here' : false;

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fusebox-script-'));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');
  write('gitconfig', '[user]\n\tname = t\n\temail = t@example.invalid\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
  const env = { ...process.env, HOME: dir, GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', FUSEBOX_UPSTREAM_URL: '../upstream' };
  for (const name of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE)$|^FUSEBOX_(BIN|LABEL|URL|PROVIDER)$/.test(name)) delete env[name];
  const run = (cwd, script) => spawnSync('bash', ['-c', script], { cwd: path.join(dir, cwd), env, encoding: 'utf8' });
  const ok = (cwd, script) => {
    const r = run(cwd, script);
    assert.equal(r.status, 0, `${script}: ${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };
  // Upstream has v0.1.0 and v0.2.0; the repository starts from v0.1.0.
  write('upstream/a.txt', 'one\ntwo\nthree\n');
  ok('upstream', 'git init -q && git add . && git commit -qm 1 && git tag v0.1.0');
  const first = ok('upstream', 'git rev-parse HEAD');
  write('upstream/a.txt', 'one\nTWO\nthree\n');
  write('upstream/b.txt', 'new\n');
  ok('upstream', 'git add . && git commit -qm 2 && git tag v0.2.0');
  const second = ok('upstream', 'git rev-parse HEAD');
  write('repo/scripts/fusebox.sh', fs.readFileSync(script));
  write('repo/proxies/fusebox.upstream', `# kept\nurl=x\nref=v0.1.0\ncommit=${first}\n`);
  write('repo/proxies/fusebox/a.txt', 'one\ntwo\nthree\n');
  write('repo/proxies/fusebox/Cargo.toml', 'version = "0.1.0"\n');
  ok('repo', 'git init -q && git add . && git commit -qm import');
  const commitChange = (text) => {
    write('repo/proxies/fusebox/a.txt', text);
    ok('repo', 'git commit -qam ours');
  };
  return { dir, write, read, run, ok, commitChange, first, second, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('sync applies the new release and records it', { skip }, () => {
  const s = sandbox();
  s.commitChange('one\ntwo\nthree\nours\n');
  assert.match(s.ok('repo', 'bash scripts/fusebox.sh sync --check'), /based on v0\.1\.0, upstream has v0\.2\.0 \(1 commits, 2 files\)/);
  assert.match(s.read('repo/proxies/fusebox.upstream'), /^ref=v0\.1\.0$/m, '--check changes nothing');
  assert.match(s.ok('repo', 'bash scripts/fusebox.sh sync'), /applied cleanly/);
  assert.equal(s.read('repo/proxies/fusebox/a.txt'), 'one\nTWO\nthree\nours\n');
  assert.equal(s.read('repo/proxies/fusebox/b.txt'), 'new\n');
  assert.equal(s.read('repo/proxies/fusebox.upstream'), `# kept\nurl=x\nref=v0.2.0\ncommit=${s.second}\n`);
  assert.equal(s.ok('repo', 'git status --porcelain'), 'M  proxies/fusebox.upstream\nM  proxies/fusebox/a.txt\nA  proxies/fusebox/b.txt', 'staged, nothing left over');
  s.done();
});

test('sync with conflicts leaves them to resolve, on the new release', { skip }, () => {
  const s = sandbox();
  s.commitChange('one\nours\nthree\n');
  const r = s.run('repo', 'bash scripts/fusebox.sh sync');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /conflicts with our own changes[^\n]*\nproxies\/fusebox\/a\.txt/);
  assert.match(s.read('repo/proxies/fusebox/a.txt'), /<<<<<<<[^]*ours[^]*TWO[^]*>>>>>>>/);
  assert.match(s.read('repo/proxies/fusebox.upstream'), /^ref=v0\.2\.0$/m);
  s.done();
});

test('sync that cannot apply the changes keeps the old release on record', { skip }, () => {
  const s = sandbox();
  // The file upstream changed is gone here: there is nothing to merge its change into.
  s.ok('repo', 'git rm -q proxies/fusebox/a.txt && git commit -qm gone');
  const before = s.read('repo/proxies/fusebox.upstream');
  const r = s.run('repo', 'bash scripts/fusebox.sh sync');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /still based on v0\.1\.0/);
  assert.equal(s.read('repo/proxies/fusebox.upstream'), before);
  assert.equal(s.ok('repo', 'git status --porcelain'), '');
  s.done();
});

test('the key reaches curl on stdin, never as an argument', { skip }, () => {
  const s = sandbox();
  s.write('bin/hcodex', '#!/usr/bin/env bash\necho sk-secret\n');
  s.write('bin/launchctl', '#!/usr/bin/env bash\necho "12 0 com.fusebox.proxy"\n');
  s.write('bin/python3', '#!/usr/bin/env bash\necho 2\n');
  s.write('bin/curl', '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$HOME/args.txt"\ncat > "$HOME/stdin.txt"\nprintf 200\n');
  const status = 'chmod +x ../bin/*; PATH="$PWD/../bin:$PATH" HOME="$PWD/.." bash scripts/fusebox.sh status';
  assert.match(s.ok('repo', status), /serves 2 models/);
  assert.equal(s.read('stdin.txt'), 'header = "Authorization: Bearer sk-secret"\n');
  assert.doesNotMatch(s.read('args.txt'), /sk-secret/);
  assert.match(s.read('args.txt'), /^-K\n-$/m);
  s.write('bin/hcodex', '#!/usr/bin/env bash\nexit 1\n');
  assert.match(s.ok('repo', status), /serves 2 models/, 'a proxy without a key is asked without one');
  assert.equal(s.read('stdin.txt'), '');
  s.done();
});
