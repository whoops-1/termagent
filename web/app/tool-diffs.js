const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

function inferPath(patch) {
  return patch.match(/^\+\+\+ b\/(.+)$/m)?.[1]
    || patch.match(/^diff --git a\/(.+?) b\/(.+)$/m)?.[2]
    || '';
}

function countChanges(patch) {
  let additions = 0;
  let deletions = 0;
  for (const line of String(patch || '').replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions++;
    if (line.startsWith('-') && !line.startsWith('---')) deletions++;
  }
  return { additions, deletions };
}

function patchLines(patch) {
  return String(patch || '').slice(0, 24_000).split(/\r?\n/).slice(0, 700).map(line => {
    const kind = line.startsWith('+++') || line.startsWith('---') ? 'meta'
      : line.startsWith('+') ? 'add'
        : line.startsWith('-') ? 'del'
          : line.startsWith('@@') ? 'hunk' : 'context';
    return `<span class="diff-line diff-line-${kind}">${escapeHTML(line)}</span>`;
  }).join('');
}

/** Render only diff evidence supplied by the tool result; never infer file contents from a path. */
export function renderToolDiffMarkup(metadata, args = {}) {
  if (!metadata || typeof metadata !== 'object') return '';
  const candidates = Array.isArray(metadata.patch?.files) ? metadata.patch.files : [];
  const files = candidates.map(file => {
    const patch = String(file?.diff || file?.patch || '').slice(0, 24_000);
    const counts = countChanges(patch);
    return {
      path: String(file?.resource || file?.path || inferPath(patch) || 'Changed file'),
      patch,
      additions: Number.isFinite(Number(file?.additions)) ? Number(file.additions) : counts.additions,
      deletions: Number.isFinite(Number(file?.deletions)) ? Number(file.deletions) : counts.deletions,
      status: String(file?.type || file?.status || 'modified'),
    };
  });
  if (!files.length && typeof metadata.diff === 'string' && metadata.diff.trim()) {
    const patch = metadata.diff.slice(0, 24_000);
    const counts = countChanges(patch);
    files.push({
      path: String(metadata.fileDiff?.path || metadata.fileDiff?.file || inferPath(patch) || args.path || 'Changed file'),
      patch,
      additions: Number(metadata.fileDiff?.additions ?? counts.additions),
      deletions: Number(metadata.fileDiff?.deletions ?? counts.deletions),
      status: String(metadata.mutation?.operation || 'modified'),
    });
  }
  if (!files.length && metadata.fileDiff?.path) {
    const created = /create|created|add/i.test(String(metadata.mutation?.operation || ''));
    let patch = '';
    if (created && typeof args.content === 'string' && args.content.length <= 24_000) {
      const path = String(metadata.fileDiff.path);
      patch = [`--- /dev/null`, `+++ b/${path}`, `@@ -0,0 +1,${args.content.split('\n').length} @@`, ...args.content.split('\n').map(line => `+${line}`)].join('\n');
    }
    files.push({
      path: String(metadata.fileDiff.path), patch,
      additions: Number(metadata.fileDiff.additions || 0),
      deletions: Number(metadata.fileDiff.deletions || 0),
      status: created ? 'created' : 'modified',
    });
  }
  if (!files.length) return '';
  return `<div class="tool-diffs"><div class="tool-diffs-title">File changes</div>${files.slice(0, 12).map(file => {
    const lines = file.patch ? patchLines(file.patch) : `<span class="diff-empty">File changed; patch preview unavailable</span>`;
    return `<details class="file-diff"><summary><span class="file-diff-path">${escapeHTML(file.path)}</span><span class="file-diff-count"><b>+${Math.max(0, file.additions)}</b> <i>−${Math.max(0, file.deletions)}</i></span></summary><pre>${lines}</pre></details>`;
  }).join('')}</div>`;
}
