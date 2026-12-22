const LIMIT = 40_000;
const GENERATED = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|[^/]+-lock\.json|[^/]+\.lock|go\.sum|[^/]+\.min\.(?:js|css)|[^/]+\.map)$/i;

export const isGenerated = file => GENERATED.test(file);

export function splitDiff(diff) {
  return diff.split(/^(?=diff --git )/m).filter(part => part.startsWith('diff --git ')).map(text => ({
    path: text.slice(0, text.indexOf('\n') >>> 0).match(/ "?b\/(.+?)"?$/)?.[1] || 'unknown file', text,
  }));
}

// Small files are shown whole. Large files share what is left, so one file cannot hide the others.
export function fitSections(sections, limit = LIMIT) {
  const shown = sections.map(section => isGenerated(section.path)
    ? { ...section, text: `${section.path} • generated file, ${section.text.split('\n').length} diff lines omitted. Read it directly if it matters.` } : section);
  const allowed = new Map();
  let remaining = limit;
  [...shown].sort((a, b) => a.text.length - b.text.length).forEach((section, index) => {
    const size = Math.min(section.text.length, Math.floor(remaining / (shown.length - index)));
    allowed.set(section, size);
    remaining -= size;
  });
  return shown.map(section => {
    const size = allowed.get(section);
    return size < section.text.length ? `${section.text.slice(0, size)}\n[${section.path} truncated. Read the file for the rest.]` : section.text;
  }).join('\n');
}
