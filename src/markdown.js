const {
  getRepoName,
  getBranch,
  getLastCommit,
  getStagedFiles,
  getUnstagedFiles,
  getUntrackedFiles,
  getFileDiff,
  isDetachedHead,
  hasAnyCommits,
} = require('./git');

function formatDiffBlock(diffLines) {
  if (!diffLines || diffLines.length === 0) return '';
  return '\n```diff\n' + diffLines.join('\n') + '\n```\n';
}

function renderFileSection(title, files, getDiffFn) {
  if (files.length === 0) return `## ${title}\n\n_No changes._\n`;

  let out = `## ${title}\n\n`;
  for (const f of files) {
    out += `- \`${f.status}\` — ${f.file}\n`;
  }

  out += `\n---\n\n## Diff Details — ${title}\n\n`;

  for (const f of files) {
    if (f.status === 'deleted') {
      out += `### ${f.file}\n\n> File was deleted.\n\n`;
      continue;
    }
    const diff = getDiffFn(f.file);
    if (!diff) {
      out += `### ${f.file}\n\n> No diff available (possibly a binary file).\n\n`;
      continue;
    }
    out += `### ${f.file}\n\n`;
    out += `**+${diff.added} lines added**, **-${diff.removed} lines removed**\n`;
    out += formatDiffBlock(diff.diffLines);
    out += '\n';
  }

  return out;
}

function generateMarkdown(noCommits = false) {
  const now = new Date();
  const timestamp = now.toISOString().replace('T', ' ').substring(0, 19);

  const repoName = getRepoName();
  const branch = getBranch();
  const detached = isDetachedHead();

  let header = `# Changes Since Last Commit\n\n`;
  header += `**Repo:** ${repoName}  \n`;
  header += `**Branch:** ${detached ? '*(detached HEAD)*' : branch}  \n`;
  header += `**Generated:** ${timestamp}  \n`;

  if (noCommits) {
    header += `**Last Commit:** _None — this is a fresh repository_\n\n---\n\n`;
    header += `> ⚠️ No commits exist yet. Showing all untracked files.\n\n`;

    const untracked = getUntrackedFiles();
    if (untracked.length === 0) {
      header += `## Untracked Files\n\n_No files found._\n`;
    } else {
      header += `## Untracked Files\n\n`;
      for (const f of untracked) {
        header += `- ${f}\n`;
      }
    }
    return header;
  }

  const lastCommit = getLastCommit();
  header += `**Last Commit:** \`${lastCommit.hash}\` — "${lastCommit.message}" _(${lastCommit.relativeTime})_\n\n---\n\n`;

  const staged = getStagedFiles();
  const unstaged = getUnstagedFiles();
  const untracked = getUntrackedFiles();

  const totalChanges = staged.length + unstaged.length + untracked.length;
  if (totalChanges === 0) {
    return header + `> ✅ No changes detected since the last commit. Working tree is clean.\n`;
  }

  let body = '';

  // Unstaged
  body += renderFileSection(
    'Unstaged Changes',
    unstaged,
    (file) => getFileDiff(file, false)
  );

  body += '\n';

  // Staged
  body += renderFileSection(
    'Staged Changes (Ready to Commit)',
    staged,
    (file) => getFileDiff(file, true)
  );

  body += '\n';

  // Untracked
  body += `## Untracked Files\n\n`;
  if (untracked.length === 0) {
    body += `_No untracked files._\n`;
  } else {
    for (const f of untracked) {
      body += `- ${f}\n`;
    }
  }

  return header + body;
}

module.exports = { generateMarkdown };