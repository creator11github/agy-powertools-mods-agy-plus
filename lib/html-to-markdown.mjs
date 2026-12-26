// Zero-dependency HTML -> Markdown converter.
// Uses native DOMParser in browser contexts, and a lightweight built-in HTML parser in Node.js (for unit tests).

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'head', 'title', 'meta', 'link', 'svg']);
const SEMANTIC_RICH_TAG_RE = /<(?:h[1-6]|strong|b|em|i|del|s|strike|code|pre|a|ul|ol|li|blockquote|table|thead|tbody|tr|th|td|hr)\b/i;

const NAMED_ENTITIES = Object.freeze({
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
});

function decodeEntities(str) {
  return String(str || '').replace(/&(?:(nbsp|amp|lt|gt|quot|apos)|#(\d+)|#x([0-9a-f]+));/gi, (match, named, dec, hex) => {
    if (named) return NAMED_ENTITIES[named.toLowerCase()] ?? match;
    if (dec !== undefined) {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    if (hex !== undefined) {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return match;
  });
}

function isUnsafeHref(href) {
  return /^(?:javascript|vbscript):/i.test(String(href || '').replace(/[\x00-\x20]+/g, ''));
}

function isDataUrl(src) {
  return /^data:/i.test(String(src || '').replace(/[\x00-\x20]+/g, ''));
}

// Minimal pure-JS HTML parser fallback (used in Node tests when DOMParser is unavailable)
function parseHtmlLite(html) {
  const root = { nodeType: 1, tagName: 'BODY', attrs: {}, childNodes: [] };
  const stack = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>|<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+|<)/g;
  let match;
  while ((match = tokenRe.exec(html)) !== null) {
    const [, closeTag, openTag, rawAttrs, selfClosing, text] = match;
    if (text !== undefined) {
      stack[stack.length - 1].childNodes.push({ nodeType: 3, nodeValue: decodeEntities(text) });
      continue;
    }
    if (closeTag) {
      const target = closeTag.toUpperCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === target) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    if (openTag) {
      const tagLower = openTag.toLowerCase();
      const attrs = {};
      if (rawAttrs) {
        const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
        let am;
        while ((am = attrRe.exec(rawAttrs)) !== null) {
          attrs[am[1].toLowerCase()] = decodeEntities(am[2] ?? am[3] ?? am[4] ?? '');
        }
      }
      const el = {
        nodeType: 1,
        tagName: tagLower.toUpperCase(),
        attrs,
        childNodes: [],
        getAttribute(name) {
          return Object.prototype.hasOwnProperty.call(this.attrs, name.toLowerCase())
            ? this.attrs[name.toLowerCase()]
            : null;
        }
      };
      stack[stack.length - 1].childNodes.push(el);
      if (!selfClosing && !VOID_TAGS.has(tagLower)) {
        stack.push(el);
      }
    }
  }
  return root;
}

function parseToBody(html) {
  // Strip Windows CF_HTML fragment comment wrappers if present
  const fragMatch = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i.exec(html);
  const cleanHtml = fragMatch ? fragMatch[1] : html;
  if (typeof globalThis.DOMParser === 'function') {
    try {
      const doc = new globalThis.DOMParser().parseFromString(cleanHtml, 'text/html');
      if (doc?.body) return doc.body;
    } catch {}
  }
  return parseHtmlLite(cleanHtml);
}

function getAttr(el, name) {
  if (!el) return '';
  if (typeof el.getAttribute === 'function') return el.getAttribute(name) || '';
  return el.attrs?.[name.toLowerCase()] || '';
}

function getChildren(node) {
  return node?.childNodes ? Array.from(node.childNodes) : [];
}

function getPlainText(node) {
  if (!node) return '';
  if (node.nodeType === 3) return node.nodeValue || '';
  if (node.nodeType !== 1) return '';
  const tag = (node.tagName || '').toLowerCase();
  if (SKIP_TAGS.has(tag)) return '';
  if (tag === 'br') return '\n';
  return getChildren(node).map(getPlainText).join('');
}

function extractCodeLang(el) {
  const candidates = [getAttr(el, 'class'), getAttr(el, 'data-language'), getAttr(el, 'data-lang')].join(' ');
  const m = /(?:language|lang)-([a-z0-9_+#.-]+)/i.exec(candidates);
  if (m) return m[1].toLowerCase();
  const direct = getAttr(el, 'data-language') || getAttr(el, 'data-lang');
  return direct ? direct.trim().toLowerCase() : '';
}

function wrapInlineCode(text) {
  const runs = text.match(/`+/g) || [];
  const maxRun = runs.reduce((acc, s) => Math.max(acc, s.length), 0);
  const fence = '`'.repeat(maxRun + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function convertTable(tableNode, ctx) {
  const rows = [];
  const collectRows = node => {
    for (const child of getChildren(node)) {
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      if (tag === 'tr') {
        const cells = [];
        for (const cell of getChildren(child)) {
          if (cell.nodeType !== 1) continue;
          const ct = cell.tagName.toLowerCase();
          if (ct === 'th' || ct === 'td') {
            const cellText = renderChildren(cell, { ...ctx, inTableCell: true })
              .replace(/\r?\n+/g, ' ')
              .replace(/\|/g, '\\|')
              .trim();
            cells.push(cellText);
          }
        }
        if (cells.length) rows.push(cells);
      } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
        collectRows(child);
      }
    }
  };
  collectRows(tableNode);
  if (!rows.length) return '';
  const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const padRow = r => {
    const filled = r.slice();
    while (filled.length < colCount) filled.push('');
    return `| ${filled.join(' | ')} |`;
  };
  const header = padRow(rows[0]);
  const sep = `| ${Array(colCount).fill('---').join(' | ')} |`;
  const body = rows.slice(1).map(padRow);
  return `\n\n${[header, sep, ...body].join('\n')}\n\n`;
}

function convertList(listNode, ordered, ctx) {
  const depth = ctx.listDepth || 0;
  let index = Math.max(1, parseInt(getAttr(listNode, 'start') || '1', 10) || 1);
  const lines = [];

  for (const child of getChildren(listNode)) {
    if (child.nodeType !== 1 || child.tagName.toLowerCase() !== 'li') continue;
    const marker = ordered ? `${index++}. ` : '- ';
    const inner = renderChildren(child, { ...ctx, listDepth: depth + 1 })
      .replace(/^\n+|\n+$/g, '');
    if (!inner) continue;
    const itemLines = inner.split('\n');
    const first = `${marker}${itemLines[0].trimStart()}`;
    const rest = itemLines.slice(1).map(line => (line.trim() ? `  ${line}` : '')).join('\n');
    lines.push(rest ? `${first}\n${rest}` : first);
  }
  if (!lines.length) return '';
  return depth === 0 ? `\n\n${lines.join('\n')}\n\n` : `\n${lines.join('\n')}`;
}

function renderNode(node, ctx) {
  if (!node) return '';
  if (node.nodeType === 3) {
    const val = node.nodeValue || '';
    if (ctx.inPre) return val;
    return val.replace(/[\t\r\n]+/g, ' ').replace(/ {2,}/g, ' ');
  }
  if (node.nodeType !== 1) return '';
  const tag = (node.tagName || '').toLowerCase();
  if (SKIP_TAGS.has(tag)) return '';

  if (tag === 'br') return ctx.inTableCell ? ' ' : '\n';
  if (tag === 'hr') return '\n\n---\n\n';

  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const text = renderChildren(node, ctx).trim().replace(/\n+/g, ' ');
    return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
  }

  if (tag === 'pre') {
    const children = getChildren(node).filter(c => c.nodeType === 1 && c.tagName.toLowerCase() === 'code');
    const codeEl = children[0] || node;
    const lang = extractCodeLang(codeEl) || extractCodeLang(node);
    const raw = getPlainText(codeEl).replace(/^\n+|\n+$/g, '');
    const fenceRuns = raw.match(/`{3,}/g) || [];
    const maxFence = fenceRuns.reduce((m, s) => Math.max(m, s.length), 2);
    const fence = '`'.repeat(maxFence + 1);
    return `\n\n${fence}${lang}\n${raw}\n${fence}\n\n`;
  }

  if (tag === 'code' || tag === 'kbd' || tag === 'samp') {
    const raw = getPlainText(node).replace(/\r?\n/g, ' ');
    return raw ? wrapInlineCode(raw) : '';
  }

  if (tag === 'strong' || tag === 'b') {
    const inner = renderChildren(node, ctx).trim();
    return inner ? `**${inner}**` : '';
  }

  if (tag === 'em' || tag === 'i') {
    const inner = renderChildren(node, ctx).trim();
    return inner ? `*${inner}*` : '';
  }

  if (tag === 'del' || tag === 's' || tag === 'strike') {
    const inner = renderChildren(node, ctx).trim();
    return inner ? `~~${inner}~~` : '';
  }

  if (tag === 'a') {
    const href = getAttr(node, 'href').trim();
    const label = renderChildren(node, ctx).trim().replace(/\n+/g, ' ');
    if (!href || isUnsafeHref(href)) return label;
    if (!label) return href;
    if (label === href) return href;
    return `[${label}](${href})`;
  }

  if (tag === 'img') {
    const alt = getAttr(node, 'alt').trim();
    const src = getAttr(node, 'src').trim();
    if (!src || isDataUrl(src)) return alt;
    return `![${alt}](${src})`;
  }

  if (tag === 'blockquote') {
    const inner = renderChildren(node, ctx).trim();
    if (!inner) return '';
    const quoted = inner.split('\n').map(line => (line.trim() ? `> ${line}` : '>')).join('\n');
    return `\n\n${quoted}\n\n`;
  }

  if (tag === 'ul') return convertList(node, false, ctx);
  if (tag === 'ol') return convertList(node, true, ctx);
  if (tag === 'table') return convertTable(node, ctx);

  if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'header' || tag === 'footer') {
    const inner = renderChildren(node, ctx).trim();
    if (!inner) return '';
    return tag === 'p' ? `\n\n${inner}\n\n` : `\n${inner}\n`;
  }

  return renderChildren(node, ctx);
}

function renderChildren(node, ctx) {
  return getChildren(node).map(child => renderNode(child, ctx)).join('');
}

export function hasRichMarkdownStructure(html) {
  if (typeof html !== 'string' || !html.trim()) return false;
  return SEMANTIC_RICH_TAG_RE.test(html);
}

export function htmlToMarkdown(html) {
  if (typeof html !== 'string' || !html.trim()) return '';
  const body = parseToBody(html);
  const raw = renderChildren(body, { inPre: false, inTableCell: false, listDepth: 0 });
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
