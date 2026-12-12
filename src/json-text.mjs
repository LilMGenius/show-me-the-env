// Edits to the text of a JSON file that keep every byte they do not change. A profile manifest lives in git
// and a person may keep it in their own key order, indentation and line ends, so agenv lists changes one
// list in place: spans() reads where each value sits, and each edit inserts or cuts one span. An item or
// member added after the last one takes that one's indentation and the file's line end; one added to an
// empty array or object opens it onto lines indented one step past the line it starts on, and taking out
// the only one closes it again as [] or {}, so an add and the remove after it give back the same bytes.

// The tree of a JSON text: each value with its start and end offsets, objects with their members (the key,
// where it starts and its value) and arrays with their items. A text JSON.parse refuses throws.
export function spans(text) {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const fail = (what) => { throw new SyntaxError('JSON text: ' + what + ' at offset ' + i); };
  const ws = () => { while (i < text.length && ' \t\r\n'.includes(text[i])) i++; };
  const string = () => {
    const start = i++;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    if (i >= text.length) fail('an unclosed string');
    i++;
    return { type: 'string', start, end: i, value: JSON.parse(text.slice(start, i)) };
  };
  const value = () => {
    ws();
    const start = i;
    const c = text[i];
    if (c === '"') return string();
    if (c === '{' || c === '[') {
      const object = c === '{';
      const close = object ? '}' : ']';
      const node = object ? { type: 'object', start, members: [] } : { type: 'array', start, items: [] };
      i++;
      ws();
      if (text[i] === close) { i++; node.end = i; return node; }
      for (;;) {
        if (object) {
          ws();
          if (text[i] !== '"') fail('a key');
          const key = string();
          ws();
          if (text[i] !== ':') fail('a colon');
          i++;
          node.members.push({ key: key.value, start: key.start, value: value() });
        } else node.items.push(value());
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] !== close) fail('the end of an ' + (object ? 'object' : 'array'));
        i++;
        node.end = i;
        return node;
      }
    }
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64));
    if (!m) fail('a value');
    i += m[0].length;
    return { type: 'literal', start, end: i, value: JSON.parse(m[0]) };
  };
  const root = value();
  ws();
  if (i !== text.length) fail('text after the value');
  return root;
}

// The value at a dotted path of object keys, or null where a key is missing or a value on the way is no object.
export function at(root, dotted) {
  let node = root;
  for (const k of dotted.split('.')) {
    if (node?.type !== 'object') return null;
    node = node.members.find((m) => m.key === k)?.value ?? null;
  }
  return node;
}

const lineIndent = (text, offset) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', offset - 1) + 1))[0];
const splice = (text, from, to, put) => text.slice(0, from) + put + text.slice(to);

// How the file writes a line end and one step of indentation: CRLF when any line ends so, the indentation of
// the root's first member when it sits on its own line, else two spaces.
export function style(text, root) {
  const first = root.type === 'object' ? root.members[0]?.start : root.items?.[0]?.start;
  const own = first !== undefined && text.slice(root.start, first).includes('\n');
  return { eol: text.includes('\r\n') ? '\r\n' : '\n', unit: own ? lineIndent(text, first) || '  ' : '  ' };
}

// A value's JSON as the file writes it at an indentation: one step per level, each line after the first
// starting at indent; null writes it on one line.
const written = (v, indent, { eol, unit }) => (indent === null ? JSON.stringify(v) : JSON.stringify(v, null, unit).split('\n').join(eol + indent));

// The span each entry of a container takes: an array's items, an object's members from the key's quote.
const entries = (node) => (node.type === 'array' ? node.items.map((v) => ({ start: v.start, end: v.end })) : node.members.map((m) => ({ start: m.start, end: m.value.end })));

function append(text, node, entryText, s) {
  const list = entries(node);
  if (!list.length) {
    const outer = lineIndent(text, node.start);
    const inner = outer + s.unit;
    return splice(text, node.start, node.end, text[node.start] + s.eol + inner + entryText(inner) + s.eol + outer + text[node.end - 1]);
  }
  const last = list.at(-1);
  // A container written on one line ([1, 2]) stays on it.
  if (!text.slice(node.start, list[0].start).includes('\n')) return splice(text, last.end, last.end, ', ' + entryText(null));
  const indent = lineIndent(text, last.start);
  return splice(text, last.end, last.end, ',' + s.eol + indent + entryText(indent));
}

function cut(text, node, index) {
  const list = entries(node);
  if (list.length === 1) return splice(text, node.start, node.end, text[node.start] + text[node.end - 1]);
  if (index === list.length - 1) return splice(text, list[index - 1].end, list[index].end, '');
  return splice(text, list[index].start, list[index + 1].start, '');
}

// The text with v added as the last item of the array node.
export const appendItem = (text, node, v, s) => append(text, node, (indent) => written(v, indent, s), s);
// The text with the item at index taken out of the array node.
export const removeItem = (text, node, index) => cut(text, node, index);
// The text with the member key: v added as the last member of the object node.
export const appendMember = (text, node, key, v, s) => append(text, node, (indent) => JSON.stringify(key) + ': ' + written(v, indent, s), s);
// The text with the member at index taken out of the object node.
export const removeMember = (text, node, index) => cut(text, node, index);
