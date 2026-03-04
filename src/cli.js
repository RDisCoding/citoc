#!/usr/bin/env node

'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// ─── Version gate ─────────────────────────────────────────────────────────────
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 14 || (major === 14 && minor < 14)) {
  process.stderr.write('\n❌ citoc: Requires Node.js 14.14 or higher. Please upgrade.\n\n');
  process.exit(1);
}

// ─── Global error safety net ──────────────────────────────────────────────────
process.on('uncaughtException', (err) => {
  fatal(`Unexpected error: ${err.message}`);
});
process.on('unhandledRejection', (reason) => {
  fatal(`Unexpected async error: ${reason}`);
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fatal(msg) {
  console.error(`\n❌ citoc: ${msg}\n`);
  process.exit(1);
}

function warn(msg) {
  console.warn(`⚠️  citoc: ${msg}`);
}

function run(cmd) {
  try {
    return execSync(cmd, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 10000,
    }).trim();
  } catch {
    return null;
  }
}

function safeGetCwd() {
  try {
    return process.cwd();
  } catch {
    fatal('Could not determine the current working directory. It may have been deleted.');
  }
}

function getTimestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
  );
}

// ─── Git state checks ─────────────────────────────────────────────────────────

function checkGitInstalled() {
  if (!run('git --version')) {
    fatal(
      'git is not installed or not available on your PATH.\n' +
      '   Install git from https://git-scm.com and try again.'
    );
  }
}

function isGitRepo() {
  return run('git rev-parse --is-inside-work-tree') === 'true';
}

function isInsideDotGit() {
  return run('git rev-parse --is-inside-git-dir') === 'true';
}

function hasAnyCommits() {
  return run('git rev-parse HEAD') !== null;
}

function getRepoRoot() {
  return run('git rev-parse --show-toplevel');
}

function isDetachedHead() {
  return run('git symbolic-ref -q HEAD') === null;
}

function getInProgressOperation() {
  const root = getRepoRoot();
  if (!root) return null;
  const indicators = [
    { file: 'MERGE_HEAD',       label: 'merge' },
    { file: 'CHERRY_PICK_HEAD', label: 'cherry-pick' },
    { file: 'REVERT_HEAD',      label: 'revert' },
    { file: 'BISECT_LOG',       label: 'bisect' },
  ];
  for (const { file, label } of indicators) {
    if (fs.existsSync(path.join(root, '.git', file))) return label;
  }
  if (
    fs.existsSync(path.join(root, '.git', 'rebase-merge')) ||
    fs.existsSync(path.join(root, '.git', 'rebase-apply'))
  ) return 'rebase';
  return null;
}

function getBranch() {
  if (isDetachedHead()) return '*(detached HEAD)*';
  return run('git rev-parse --abbrev-ref HEAD') || 'unknown';
}

function getRepoName() {
  const remote = run('git remote get-url origin');
  if (remote) {
    // Handles both SSH (git@github.com:user/repo.git) and HTTPS URLs
    const match = remote.match(/[:/]([^/:]+?)(?:\.git)?$/);
    if (match) return match[1];
  }
  const root = getRepoRoot();
  return root ? path.basename(root) : 'unknown';
}

function getLastCommit() {
  return {
    hash:         run('git rev-parse --short HEAD') || 'unknown',
    message:      run('git log -1 --pretty=%s')     || '(no message)',
    relativeTime: run('git log -1 --pretty=%cr')    || 'unknown',
  };
}

// ─── File status ──────────────────────────────────────────────────────────────

function parseLine(line) {
  const parts = line.split('\t');
  const statusCode = parts[0].trim();
  const statusMap = {
    M: 'modified',
    A: 'new file',
    D: 'deleted',
    R: 'renamed',
    C: 'copied',
    U: 'unmerged',
    T: 'type changed',
  };
  const status = statusMap[statusCode[0]] || statusCode;

  // Renamed/copied: "R100\told-name\tnew-name"
  if ((statusCode[0] === 'R' || statusCode[0] === 'C') && parts.length >= 3) {
    return { status, file: parts[2], oldFile: parts[1] };
  }
  return { status, file: parts[1] || parts[0] };
}

function getStagedFiles() {
  // Use --name-status (not -z) for simpler parsing; filenames with tabs are
  // pathological and extremely rare in practice.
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
  // -z for null-delimited output — handles filenames with spaces correctly
  const out = run('git ls-files --others --exclude-standard -z');
  if (!out) return [];
  return out.split('\0').filter(Boolean);
}

// ─── Diff ─────────────────────────────────────────────────────────────────────

const MAX_DIFF_LINES = 500;

function getFileDiff(file, staged = false) {
  const flag = staged ? '--cached' : '';
  // Escape double quotes in filenames
  const safeFile = file.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

  // Detect binary files via --numstat (binary files show "-\t-")
  const numstat = run(`git diff ${flag} --numstat -- "${safeFile}"`);
  if (numstat && numstat.startsWith('-\t-')) {
    return { binary: true };
  }

  const diffText = run(`git diff ${flag} -- "${safeFile}"`);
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
    } else if (
      line.startsWith('@@') ||
      line.startsWith('diff ') ||
      line.startsWith('index ')
    ) {
      diffLines.push(line);
    }
  }

  const truncated = diffLines.length > MAX_DIFF_LINES;
  return {
    added,
    removed,
    diffLines: truncated ? diffLines.slice(0, MAX_DIFF_LINES) : diffLines,
    truncated,
  };
}

// ─── Markdown generation ──────────────────────────────────────────────────────

function formatDiffBlock(diffLines, truncated) {
  if (!diffLines || diffLines.length === 0) return '';
  let block = '\n```diff\n' + diffLines.join('\n') + '\n```\n';
  if (truncated) {
    block += `\n> ⚠️ Diff truncated at ${MAX_DIFF_LINES} lines. Run \`git diff\` to see the full diff.\n`;
  }
  return block;
}

function renderFileSection(title, files, getDiffFn) {
  if (files.length === 0) {
    return `## ${title}\n\n_No changes._\n`;
  }

  let out = `## ${title}\n\n`;
  for (const f of files) {
    out += f.oldFile
      ? `- \`${f.status}\` — ${f.oldFile} → ${f.file}\n`
      : `- \`${f.status}\` — ${f.file}\n`;
  }

  out += `\n---\n\n## Diff Details — ${title}\n\n`;

  for (const f of files) {
    const displayName = f.oldFile ? `${f.oldFile} → ${f.file}` : f.file;

    if (f.status === 'deleted') {
      out += `### ${displayName}\n\n> File was deleted.\n\n`;
      continue;
    }
    if (f.status === 'unmerged') {
      out += `### ${displayName}\n\n> ⚠️ File has merge conflicts. Resolve before committing.\n\n`;
      continue;
    }

    const diff = getDiffFn(f.file);

    if (!diff) {
      out += `### ${displayName}\n\n> No diff available.\n\n`;
      continue;
    }
    if (diff.binary) {
      out += `### ${displayName}\n\n> Binary file — diff not shown.\n\n`;
      continue;
    }

    out += `### ${displayName}\n\n`;
    out += `**+${diff.added} lines added**, **-${diff.removed} lines removed**\n`;
    out += formatDiffBlock(diff.diffLines, diff.truncated);
    out += '\n';
  }

  return out;
}

function generateMarkdown({ noCommits, inProgress }) {
  const timestamp = new Date().toISOString().replace('T', ' ').substring(0, 19);

  let header = `# Changes Since Last Commit\n\n`;
  header += `**Repo:** ${getRepoName()}  \n`;
  header += `**Branch:** ${getBranch()}  \n`;
  header += `**Generated:** ${timestamp}  \n`;

  if (inProgress) {
    header += `\n> ⚠️ A \`${inProgress}\` operation is currently in progress. Output may be incomplete.\n`;
  }

  if (noCommits) {
    header += `**Last Commit:** _None — this is a fresh repository_\n\n---\n\n`;
    header += `> ⚠️ No commits exist yet. Showing all untracked files.\n\n`;
    const untracked = getUntrackedFiles();
    if (untracked.length === 0) {
      return header + `## Untracked Files\n\n_No files found._\n`;
    }
    header += `## Untracked Files\n\n`;
    for (const f of untracked) header += `- ${f}\n`;
    return header;
  }

  const lastCommit = getLastCommit();
  header += `**Last Commit:** \`${lastCommit.hash}\` — "${lastCommit.message}" _(${lastCommit.relativeTime})_\n\n---\n\n`;

  const staged   = getStagedFiles();
  const unstaged = getUnstagedFiles();
  const untracked = getUntrackedFiles();

  if (staged.length + unstaged.length + untracked.length === 0) {
    return header + `> ✅ No changes detected since the last commit. Working tree is clean.\n`;
  }

  let body = '';
  body += renderFileSection('Unstaged Changes', unstaged, (f) => getFileDiff(f, false));
  body += '\n';
  body += renderFileSection('Staged Changes (Ready to Commit)', staged, (f) => getFileDiff(f, true));
  body += '\n';

  body += `## Untracked Files\n\n`;
  if (untracked.length === 0) {
    body += `_No untracked files._\n`;
  } else {
    for (const f of untracked) body += `- ${f}\n`;
  }

  return header + body;
}

// ─── Output directory ─────────────────────────────────────────────────────────

function ensureOutputDir(repoRoot) {
  const outputDir = path.join(repoRoot, 'citoc-logs');

  if (fs.existsSync(outputDir)) {
    const stat = fs.statSync(outputDir);
    if (!stat.isDirectory()) {
      fatal(
        `"citoc-logs" already exists at your repo root but is a file, not a directory.\n` +
        `   Remove or rename it and try again.`
      );
    }
  } else {
    try {
      fs.mkdirSync(outputDir, { recursive: true });
      console.log('📁 Created citoc-logs/ directory');
    } catch (err) {
      fatal(`Could not create citoc-logs/ directory: ${err.message}`);
    }
  }

  // Verify write access
  const probe = path.join(outputDir, '.write-probe');
  try {
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
  } catch {
    fatal(`citoc-logs/ is not writable. Check directory permissions and try again.`);
  }

  return outputDir;
}

function writeOutput(outputDir, filename, content) {
  const filepath = path.join(outputDir, filename);
  try {
    fs.writeFileSync(filepath, content, 'utf8');
  } catch (err) {
    if (err.code === 'ENOSPC') fatal('Not enough disk space to write the output file.');
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      fatal(`Permission denied writing to citoc-logs/${filename}.`);
    }
    fatal(`Failed to write output file: ${err.message}`);
  }
  return filepath;
}

function suggestGitignore(repoRoot) {
  try {
    const gitignorePath = path.join(repoRoot, '.gitignore');
    const content = fs.existsSync(gitignorePath)
      ? fs.readFileSync(gitignorePath, 'utf8')
      : '';
    if (!content.includes('citoc-logs')) {
      console.log('💡 Tip: Add `citoc-logs/` to your .gitignore to keep these files out of version control.');
    }
  } catch {
    // Non-fatal — if .gitignore isn't readable, just skip the tip
  }
}

// ─── CLI flags ────────────────────────────────────────────────────────────────

function handleFlags() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
citoc — Changes In The Old Commit

Usage:
  citoc             Generate a markdown snapshot of all changes since the last commit
  citoc --help      Show this help message
  citoc --version   Show the installed version

Output:
  Creates citoc-logs/CHANGES_<timestamp>.md in your repository root.
  Works from any subdirectory within the repo.
`);
    process.exit(0);
  }

  if (args.includes('--version') || args.includes('-v')) {
    try {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')
      );
      console.log(`citoc v${pkg.version}`);
    } catch {
      console.log('citoc (version unknown)');
    }
    process.exit(0);
  }

  const unknown = args.filter(a => a.startsWith('-'));
  if (unknown.length > 0) {
    fatal(`Unknown flag(s): ${unknown.join(', ')}\n   Run \`citoc --help\` for usage.`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function main() {
  handleFlags();
  checkGitInstalled();

  const cwd = safeGetCwd();

  // Check for .git/ first — git reports is-inside-work-tree as "false" from there,
  // so this must come before the repo check to give a meaningful error message.
  if (isInsideDotGit()) {
    fatal(
      'You are inside the .git/ directory.\n' +
      '   Navigate to your project root and try again.'
    );
  }

  if (!isGitRepo()) {
    fatal('Not a git repository.\n   Run `git init` to initialize one, then try again.');
  }

  const repoRoot = getRepoRoot();
  if (!repoRoot) {
    fatal('Could not determine the repository root.');
  }

  const inProgress = getInProgressOperation();
  if (inProgress) {
    warn(
      `A \`${inProgress}\` operation is currently in progress.\n` +
      `         Output may be incomplete or reflect a partially resolved state.`
    );
  }

  const noCommits = !hasAnyCommits();
  const content   = generateMarkdown({ noCommits, inProgress });
  const outputDir = ensureOutputDir(repoRoot);
  const filename  = `CHANGES_${getTimestamp()}.md`;

  writeOutput(outputDir, filename, content);

  // Show path relative to cwd so it's useful whether run from root or a subdir
  const displayPath = path.relative(cwd, path.join(outputDir, filename));
  console.log(`✅ citoc: Changes written to ${displayPath}`);

  suggestGitignore(repoRoot);
}

main();