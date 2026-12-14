/**
 * A parser for the YAML subset our hand-written k8s manifests use, so the
 * manifest tests assert on structure (this container's env, that volume's
 * hostPath) instead of on regexes over text. No YAML library is vendored in
 * this repo and the tests run with bare node.
 *
 * The subset: block mappings and block sequences (including `- key: value`
 * items), plain, double-quoted and single-quoted scalars, flow sequences of
 * JSON strings (`["-c", "x"]`), comments and blank lines. Plain `true`,
 * `false`, `null`, `~` and integers take their core-schema types.
 *
 * Anything outside the subset (tabs, anchors, aliases, tags, block scalars,
 * flow mappings, multi-document streams, duplicate keys, a line at an
 * indentation that belongs to nothing) is an error naming its line, never a
 * guess: a test that misread its manifest would pass on the wrong document.
 */

const ok = (value) => ({ ok: true, value });
const err = (error) => ({ ok: false, error });

class SubsetError extends Error {}

const fail = (line, message) => {
  throw new SubsetError(line ? `line ${line.number}: ${message} (${line.text.trim()})` : message);
};

/** The line without its comment: a # at the start or after whitespace,
 *  outside quotes. */
function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i);
    }
  }
  return text;
}

/** Significant lines: { number, indent, content, text }. */
function linesOf(source) {
  return source.split("\n").flatMap((text, index) => {
    const line = { number: index + 1, text };
    if (/^\s*\t/.test(text)) fail(line, "tab indentation is outside the subset");
    const content = stripComment(text).trimEnd();
    if (content.trim() === "") return [];
    if (/^(---|\.\.\.)(\s|$)/.test(content)) fail(line, "multi-document streams are outside the subset");
    if (/^%/.test(content)) fail(line, "directives are outside the subset");
    const indent = content.length - content.trimStart().length;
    return [{ ...line, indent, content: content.trimStart() }];
  });
}

const UNSUPPORTED_START = /^[&*!|>{%@`]/;

function scalar(raw, line) {
  if (UNSUPPORTED_START.test(raw)) fail(line, `"${raw[0]}" (anchor, alias, tag, block scalar or flow mapping) is outside the subset`);
  if (raw.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      fail(line, "a flow sequence must be a JSON array of strings");
    }
    if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string")) {
      fail(line, "a flow sequence must be a JSON array of strings");
    }
    return parsed;
  }
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      fail(line, "a double-quoted scalar must be one complete JSON string");
    }
  }
  if (raw.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(raw)) fail(line, "a single-quoted scalar must be complete on its line");
    return raw.slice(1, -1).replaceAll("''", "'");
  }
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null" || raw === "~") return null;
  if (/^-?(0|[1-9]\d*)$/.test(raw)) return Number(raw);
  if (/:\s|:$|\s#/.test(raw)) fail(line, "a plain scalar may not contain ': ' or ' #'");
  return raw;
}

const KEY = /^([^\s"'#:\-?[\]{},&*!|>%@`][^:]*?|-[^\s:][^:]*?):(?:\s+(.*))?$/;
const isItem = (content) => content === "-" || content.startsWith("- ");

/** The block node starting at lines[i], all of whose lines sit at `indent`. */
function parseNode(lines, i, indent) {
  return isItem(lines[i].content) ? parseSequence(lines, i, indent) : parseMapping(lines, i, indent);
}

/** The value after `key:` / `-`, on the following lines: a deeper node, a
 *  same-indent sequence under a mapping key, or null when nothing follows. */
function nestedValue(lines, i, parentIndent, allowSameIndentSequence) {
  const next = lines[i];
  if (next === undefined) return [null, i];
  if (next.indent > parentIndent) return parseNode(lines, i, next.indent);
  if (allowSameIndentSequence && next.indent === parentIndent && isItem(next.content)) {
    return parseSequence(lines, i, parentIndent);
  }
  return [null, i];
}

function parseSequence(lines, i, indent) {
  const items = [];
  while (i < lines.length && lines[i].indent === indent && isItem(lines[i].content)) {
    const line = lines[i];
    const rest = line.content === "-" ? "" : line.content.slice(2).trimStart();
    if (rest === "") {
      const [value, next] = nestedValue(lines, i + 1, indent, false);
      items.push(value);
      i = next;
    } else if (KEY.test(rest) && !rest.startsWith('"') && !rest.startsWith("'")) {
      // `- key: value`: a mapping whose first entry shares the dash's line,
      // its other entries aligned under that first key.
      const itemIndent = indent + (line.content.length - rest.length);
      const shifted = [...lines.slice(0, i), { ...line, indent: itemIndent, content: rest }, ...lines.slice(i + 1)];
      const [value, next] = parseMapping(shifted, i, itemIndent);
      items.push(value);
      i = next;
    } else {
      items.push(scalar(rest, line));
      i++;
    }
  }
  if (i < lines.length && lines[i].indent > indent) fail(lines[i], "indentation belongs to no node");
  return [items, i];
}

function parseMapping(lines, i, indent) {
  const map = {};
  while (i < lines.length && lines[i].indent === indent && !isItem(lines[i].content)) {
    const line = lines[i];
    const m = line.content.match(KEY);
    if (!m) fail(line, "expected `key: value` or `key:`");
    const key = m[1];
    if (Object.hasOwn(map, key)) fail(line, `duplicate key ${key}`);
    if (m[2] !== undefined && m[2] !== "") {
      map[key] = scalar(m[2], line);
      i++;
    } else {
      const [value, next] = nestedValue(lines, i + 1, indent, true);
      map[key] = value;
      i = next;
    }
  }
  if (i < lines.length && lines[i].indent > indent) fail(lines[i], "indentation belongs to no node");
  return [map, i];
}

/** YAML-subset text → Result<document, string>. */
export function parseYamlSubset(source) {
  try {
    const lines = linesOf(source);
    if (lines.length === 0) return ok(null);
    if (lines[0].indent !== 0) fail(lines[0], "the document must start at column 0");
    const [value, next] = parseNode(lines, 0, 0);
    if (next < lines.length) fail(lines[next], "indentation belongs to no node");
    return ok(value);
  } catch (e) {
    if (e instanceof SubsetError) return err(e.message);
    throw e;
  }
}
