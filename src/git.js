const { execSync } = require('child_process');

function run(cmd, opts = {}) {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts }).trim();
  } catch (e) {
    return null;
  }
}

function isGitRepo() {
  return run('git rev-parse --is-inside-work-tree') === 'true';
}

function hasAnyCommits() {
  return run('git rev-parse HEAD') !== null;
}

function getRepoName() {
  const remote = run('git remote get-url origin');
  if (remote) {
    return remote.split('/').pop().replace('.git', '');
  }
  // fallback: use folder name
  return run('basename $(git rev-parse --show-toplevel)') || 'unknown';
}

function getBranch() {
  return run('git rev-parse --abbrev-ref HEAD') || 'unknown';
}

function getLastCommit() {
  const hash = run('git rev-parse --short HEAD');
  const message = run('git log -1 --pretty=%s');
  const relativeTime = run('git log -1 --pretty=%cr');
  return { hash, message, relativeTime };
}

function getStagedFiles() {
  const out = run('git diff --cached --name-status');
  if (!out) return [];
  return out.split('\n').filter(Boolean).map(parseLine);
}

function getUnstagedFiles() {
  const out = run('git diff --name-status');
  if (!out) return [];
  return out.split('\n').filter(Boolean).map(parseLine);
}

function getUntrackedFiles() {
  const out = run('git ls-files --others --exclude-standard');
  if (!out) return [];
  return out.split('\n').filter(Boolean);
}

function parseLine(line) {
  const parts = line.split('\t');
  const statusCode = parts[0];
  const file = parts[1] || parts[0];
  const statusMap = {
    M: 'modified',
    A: 'new file',
    D: 'deleted',
    R: 'renamed',
    C: 'copied',
    U: 'unmerged',
  };
  return {
    status: statusMap[statusCode[0]] || statusCode,
    file: parts.length > 1 ? file : line,
  };
}

function getFileDiff(file, staged = false) {
  const flag = staged ? '--cached' : '';
  const diffText = run(`git diff ${flag} -- "${file}"`);
  if (!diffText) return null;

  const lines = diffText.split('\n');
  let added = 0;
  let removed = 0;
  const diffLines = [];

  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added++;
      diffLines.push(line);
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed++;
      diffLines.push(line);
    } else if (line.startsWith('@@') || line.startsWith('diff') || line.startsWith('index')) {
      diffLines.push(line);
    }
  }

  return { added, removed, diffLines };
}

function getAllChangedFiles() {
  // Returns unique list of files that have staged or unstaged changes
  const staged = getStagedFiles().map(f => ({ ...f, area: 'staged' }));
  const unstaged = getUnstagedFiles().map(f => ({ ...f, area: 'unstaged' }));
  const seen = new Set();
  const all = [];
  for (const f of [...staged, ...unstaged]) {
    if (!seen.has(f.file)) {
      seen.add(f.file);
      all.push(f);
    }
  }
  return all;
}

function isDetachedHead() {
  return run('git symbolic-ref -q HEAD') === null;
}

module.exports = {
  isGitRepo,
  hasAnyCommits,
  getRepoName,
  getBranch,
  getLastCommit,
  getStagedFiles,
  getUnstagedFiles,
  getUntrackedFiles,
  getFileDiff,
  getAllChangedFiles,
  isDetachedHead,
};